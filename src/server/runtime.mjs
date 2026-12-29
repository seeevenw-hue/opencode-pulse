import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { openUsageDb } from "../monitor/sync.mjs";
import { buildOverview, parseRange, RANGES } from "../monitor/report.mjs";
import { buildStrategy } from "../monitor/strategy.mjs";
import { projectList, mergeCandidates } from "../monitor/projects.mjs";
import { sessionDetail, sessionList } from "../monitor/session.mjs";
import { discoverPaths } from "../adapters/paths.mjs";
import { createDashboard } from "../monitor/dashboard.mjs";
import { createPulseRpc } from "./rpc.mjs";
import { migrateDerivedStore } from "../core/migrations.mjs";

export function createRuntime(options = {}) {
  const paths = discoverPaths(options);
  const sourceDb = paths.candidates.sourceDb[0];
  const configDir = paths.candidates.configDir[0];
  const dataRoot = options.dataDir || process.env.PULSE_DATA_DIR || (
    process.platform === "win32"
      ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "opencode", "pulse")
      : path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), "opencode", "pulse")
  );
  const dbFile = options.dbFile || path.join(dataRoot, "usage.db");
  fs.mkdirSync(path.dirname(dbFile), { recursive: true, mode: 0o700 });
  const db = openUsageDb(dbFile);
  try { fs.chmodSync(dbFile, 0o600); } catch { /* Filesystem may not support POSIX modes. */ }
  let migration;
  try { migration = migrateDerivedStore(db, dbFile); }
  catch (error) { db.close(); throw error; }
  const dashboard = createDashboard({
    db,
    dbFile,
    sourceDb,
    configDir,
    projectInsights: options.projectInsights !== false,
    ...(options.backfillDays == null ? {} : { backfillDays: options.backfillDays }),
  });
  const overview = (rangeKey = "7d") => buildOverview(db, parseRange(rangeKey));
  const diagnostics = {
    health: dashboard.health,
    report: () => ({
      capabilities: [...paths.capabilities,
        { id: "projects.git", state: "partial", message: "Git repository scan requires an accessible local worktree" },
      ],
    }),
  };
  const rpc = createPulseRpc({
    overview,
    strategy: () => buildStrategy(db, { since: 0, configDir }),
    session: (id, range, toolPage, toolPageSize) => sessionDetail(
      db, id, Date.now() - RANGES[parseRange(range)].ms, toolPage, toolPageSize, configDir,
    ),
    sessions: ({ range, page, pageSize, query, error, errorsOnly = error, sort = "cost", direction = "desc" }) => {
      const key = parseRange(range);
      const now = Date.now();
      return sessionList(db, { since: now - RANGES[key].ms, until: now, page, pageSize, query, errorsOnly, sort, direction });
    },
    diagnostics,
    projects: async (range) => {
      const key = parseRange(range);
      const now = Date.now();
      return { projects: projectList(db, now - RANGES[key].ms, now), mergeCandidates: mergeCandidates(db), scan: { lastScan: dashboard.health().lastScan } };
    },
  });
  return {
    db,
    migration,
    rpc,
    diagnostics,
    sync: dashboard.sync,
    start() {
      dashboard.start();
    },
    scan: dashboard.scan,
    async close() {
      await dashboard.stop();
      if (db.isOpen) db.close();
    },
    dashboard,
  };
}
