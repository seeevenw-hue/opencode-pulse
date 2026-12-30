import { sessionDetail, sessionList, validateSessionQuery } from "./session.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { syncUsage, meta, OPENCODE_DB, CONFIG_DIR } from "./sync.mjs";
import { buildOverview, insightReport, parseRange, RANGES } from "./report.mjs";
import { scanRepositories, projectList, projectDetail, repositoryHealth, createPlan, updatePlan, deletePlan, mergeCandidates, mergeProject, unmergeProject, autoMergeSameWorktree } from "./projects.mjs";
import { configDocumentation } from "./config-doc.mjs";
import { buildStrategy } from "./strategy.mjs";
import { assertLocalRequest } from "../server/ownership.mjs";

const PUBLIC = fileURLToPath(new URL("../../public", import.meta.url));

export function createDashboard({ db, dbFile, sourceDb = OPENCODE_DB, configDir = CONFIG_DIR,
  syncMs = 3000, scanMs = 300000, projectInsights = true, backfillDays = 90 } = {}) {
  let lastSync = null;
  let lastError = null;
  let syncing = false;
  let lastScan = null;
  let scanPromise = null;
  const clients = new Set();
  let started = false;

  function log(...args) {
    console.log(new Date().toISOString(), ...args);
  }

  function runSync() {
    if (syncing) return;
    syncing = true;
    try {
      const r = syncUsage(db, { sourceDb, backfillDays });
      lastSync = { ...r, at: Date.now() };
      lastError = null;
      const merged = projectInsights ? autoMergeSameWorktree(db) : [];
      if (merged.length) broadcast("tick", { projects: true, merged: merged.length, at: Date.now() });
      if (r.added > 0) broadcast("tick", { added: r.added, at: lastSync.at });
    } catch (err) {
      lastError = { message: String(err?.message || err), at: Date.now() };
      log("sync failed:", lastError.message);
    } finally {
      syncing = false;
    }
  }

  function broadcast(event, data) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of clients) {
      try { res.write(payload); } catch { clients.delete(res); }
    }
  }

  function syncCoverage() {
    const m = meta(db);
    const syncedAt = Number(m.synced_at || 0);
    const age = syncedAt ? Math.max(0, Date.now() - syncedAt) : null;
    const hasError = !!lastError;
    const syncAgeMs = age;
    const status = hasError ? "degraded" : !syncedAt ? "unavailable" : age > Math.max(syncMs * 3, 15000) ? "stale" : "ok";
    return { status, syncAgeMs, coverage: m.coverage_status || "unknown", lastSuccessAt: syncedAt || null, ownership: "local-derived" };
  }

  function runScan() {
    if (scanPromise) return scanPromise;
    scanPromise = (async () => {
      try {
        const r = await scanRepositories(db);
        lastScan = { ...r, at: Date.now() };
        broadcast("tick", { scan: true, at: lastScan.at });
        return lastScan;
      } catch (err) {
        lastScan = { ...(lastScan || {}), error: String(err?.message || err), at: Date.now() };
        log("project scan failed:", lastScan.error);
        return lastScan;
      } finally {
        scanPromise = null;
      }
    })();
    return scanPromise;
  }

  function readJsonBody(req, limit = 64 * 1024) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on("data", (c) => {
        size += c.length;
        if (size > limit) { reject(new Error("body too large")); req.destroy(); return; }
        chunks.push(c);
      });
      req.on("end", () => {
        if (!chunks.length) return resolve({});
        try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
        catch { reject(new Error("invalid JSON")); }
      });
      req.on("error", reject);
    });
  }

  const overviewCache = new Map();
  function revision() {
    return `${db.prepare("PRAGMA data_version").get().data_version}:${db.prepare("SELECT total_changes() AS n").get().n}`;
  }
  function overview(range) {
    const key = `${range}:${revision()}`;
    const hit = overviewCache.get(key);
    if (hit && Date.now() - hit.at < 1500) return hit.value;
    const value = buildOverview(db, range);
    if (overviewCache.size > 12) overviewCache.clear();
    overviewCache.set(key, { at: Date.now(), value });
    return value;
  }

  const analysisCache = { at: 0, value: null };
  function analysis() {
    const key = revision();
    if (analysisCache.value && analysisCache.key === key && Date.now() - analysisCache.at < 30_000) return analysisCache.value;
    const value = insightReport(db);
    analysisCache.at = Date.now();
    analysisCache.value = value;
    analysisCache.key = revision();
    return value;
  }

  const strategyCache = { at: 0, value: null };
  function strategy(range = null) {
    const configSource = JSON.stringify(configDocumentation(configDir));
    const key = `${range || 'all'}:${revision()}:${configSource}`;
    if (strategyCache.value && strategyCache.key === key && Date.now() - strategyCache.at < 1500) return strategyCache.value;
    const now = Date.now();
    const value = buildStrategy(db, { now, since: range ? now - RANGES[range].ms : 0, configDir });
    strategyCache.at = Date.now();
    strategyCache.value = value;
    strategyCache.key = key;
    return value;
  }

  function json(res, body, status = 200) {
    const data = JSON.stringify(body);
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Length": Buffer.byteLength(data),
    });
    res.end(data);
  }

  function serveStatic(req, res, urlPath) {
    let rel;
    try { rel = decodeURIComponent(urlPath.split("?")[0]); }
    catch { res.writeHead(400, { "Content-Type": "text/plain" }); res.end("bad request"); return; }
    if (rel === "/") rel = "/index.html";
    const file = path.normalize(path.join(PUBLIC, rel));
    if (path.relative(PUBLIC, file).startsWith("..")) { res.writeHead(403); res.end("forbidden"); return; }
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("not found");
      return;
    }
    const ext = path.extname(file);
    const types = {
      ".html": "text/html; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".svg": "image/svg+xml",
      ".json": "application/json; charset=utf-8",
      ".md": "text/markdown; charset=utf-8",
    };
    res.writeHead(200, { "Content-Type": types[ext] || "application/octet-stream", "Cache-Control": "no-store" });
    fs.createReadStream(file).pipe(res);
  }

  async function handle(req, res) {
    const guard = assertLocalRequest(req, { port: req.socket.localPort });
    if (guard) return json(res, { error: guard.error }, guard.status);
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/api/overview") {
      try {
        const range = parseRange(url.searchParams.get("range"));
        const now = Date.now();
        const since = now - RANGES[range].ms;
        const o = overview(range);
        const a = analysis();
        const projects = projectList(db, since, now);
        json(res, {
          overview: o,
          projects,
          mergeCandidates: mergeCandidates(db),
          repositoryHealth: repositoryHealth(projects),
          scan: { lastScan, scanning: !!scanPromise },
          findings: a.findings,
          analysisAt: a.generatedAt,
          insightDaily: a.daily,
          meta: {
            ...meta(db),
            source: sourceDb,
            configDir,
            lastSync,
            lastError,
            sync: syncCoverage(),
            syncedAt: lastSync?.at || null,
            dbBytes: (() => { try { return fs.statSync(dbFile).size; } catch { return null; } })(),
            sourceBytes: (() => { try { return fs.statSync(sourceDb).size; } catch { return null; } })(),
          },
        });
      } catch (err) {
        json(res, { error: String(err?.message || err) }, 500);
      }
      return;
    }
    if (url.pathname === "/api/strategy") {
      try {
        json(res, strategy(url.searchParams.has("range") ? parseRange(url.searchParams.get("range")) : null));
      } catch (err) {
        json(res, { error: String(err?.message || err) }, 500);
      }
      return;
    }
    if (url.pathname === "/api/projects") {
      try {
        const range = parseRange(url.searchParams.get("range"));
        const now = Date.now();
        const projects = projectList(db, now - RANGES[range].ms, now);
        json(res, {
          projects,
          mergeCandidates: mergeCandidates(db),
          repositoryHealth: repositoryHealth(projects),
          scan: { lastScan, scanning: !!scanPromise },
        });
      } catch (err) {
        json(res, { error: String(err?.message || err) }, 500);
      }
      return;
    }
    if (url.pathname === "/api/config-doc") {
      return json(res, configDocumentation(configDir));
    }
    if (url.pathname === "/api/projects/scan") {
      if (req.method !== "POST") return json(res, { error: "method not allowed" }, 405);
      const r = await runScan();
      if (r?.error) return json(res, { ok: false, scan: r }, 500);
      return json(res, { ok: true, scan: r });
    }
    if (url.pathname.startsWith("/api/project/")) {
      const rest = url.pathname.slice("/api/project/".length);
      try {
        if (rest.endsWith("/plans")) {
          if (req.method !== "POST") return json(res, { error: "method not allowed" }, 405);
          const id = decodeURIComponent(rest.slice(0, -"/plans".length));
          const body = await readJsonBody(req);
          const plan = createPlan(db, id, body);
          broadcast("tick", { plans: true, at: Date.now() });
          return json(res, { plan });
        }
        if (rest.endsWith("/merge") || rest.endsWith("/unmerge")) {
          if (req.method !== "POST") return json(res, { error: "method not allowed" }, 405);
          const action = rest.endsWith("/merge") ? "merge" : "unmerge";
          const id = decodeURIComponent(rest.slice(0, -(action.length + 1)));
          const body = await readJsonBody(req);
          const result = action === "merge"
            ? mergeProject(db, id, body.source_id, { reason: body.reason || "手动合并" })
            : unmergeProject(db, id, body.source_id);
          broadcast("tick", { projects: true, at: Date.now() });
          return json(res, { ok: true, ...result });
        }
        if (req.method !== "GET") return json(res, { error: "method not allowed" }, 405);
        const id = decodeURIComponent(rest);
        const range = parseRange(url.searchParams.get("range"));
        const now = Date.now();
        const pageSize = Math.min(100, Math.max(1, Number.parseInt(url.searchParams.get("pageSize") || "10", 10) || 10));
        const sessionPage = Math.max(1, Number.parseInt(url.searchParams.get("sessionPage") || "1", 10) || 1);
        const iterationPage = Math.max(1, Number.parseInt(url.searchParams.get("iterationPage") || "1", 10) || 1);
        const detail = projectDetail(db, id, {
          since: now - RANGES[range].ms, now, bucket: RANGES[range].bucket, rangeKey: range,
          pageSize, sessionPage, iterationPage,
        });
        if (!detail) return json(res, { error: "not found" }, 404);
        detail.scan = { lastScan, scanning: !!scanPromise };
        return json(res, detail);
      } catch (err) {
        return json(res, { error: String(err?.message || err) }, 400);
      }
    }
    if (url.pathname.startsWith("/api/plan/")) {
      const id = decodeURIComponent(url.pathname.slice("/api/plan/".length));
      try {
        if (req.method === "PATCH") {
          const body = await readJsonBody(req);
          const plan = updatePlan(db, id, body);
          broadcast("tick", { plans: true, at: Date.now() });
          return json(res, { plan });
        }
        if (req.method === "DELETE") {
          if (!deletePlan(db, id)) return json(res, { error: "not found" }, 404);
          broadcast("tick", { plans: true, at: Date.now() });
          return json(res, { ok: true });
        }
        return json(res, { error: "method not allowed" }, 405);
      } catch (err) {
        return json(res, { error: String(err?.message || err) }, 400);
      }
    }
    if (url.pathname.startsWith("/api/session/")) {
      try {
        const id = decodeURIComponent(url.pathname.slice("/api/session/".length));
        const range = parseRange(url.searchParams.get("range"));
        const toolPage = Math.max(1, Number.parseInt(url.searchParams.get("toolPage") || "1", 10) || 1);
        const detail = sessionDetail(db, id, Date.now() - RANGES[range].ms, toolPage, 10, configDir);
        if (!detail) return json(res, { error: "not found" }, 404);
        detail.range = range;
        json(res, detail);
      } catch (err) {
        json(res, { error: String(err?.message || err) }, 500);
      }
      return;
    }
    if (url.pathname === "/api/sessions") {
      try {
        if (req.method !== "GET") return json(res, { error: "method not allowed" }, 405);
        const query = validateSessionQuery(Object.fromEntries(url.searchParams));
        const now = Date.now();
        return json(res, sessionList(db, { ...query, since: now - RANGES[query.range].ms, until: now }));
      } catch (err) { return json(res, { error: String(err?.message || err) }, 400); }
    }
    if (url.pathname === "/api/stream") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      res.write(`retry: 2000\n\n`);
      res.write(`event: hello\ndata: ${JSON.stringify({ at: Date.now(), lastSync })}\n\n`);
      clients.add(res);
      const hb = setInterval(() => { try { res.write(": ping\n\n"); } catch { /* noop */ } }, 15000);
      req.on("close", () => { clearInterval(hb); clients.delete(res); });
      return;
    }
    if (url.pathname === "/api/health") {
      return json(res, { ok: !lastError, lastSync, lastScan, scanning: !!scanPromise, lastError, clients: clients.size, ...syncCoverage() });
    }
    serveStatic(req, res, url.pathname);
  }

  const timers = [];
  return {
    handle,
    sync: runSync,
    scan: runScan,
    health: () => ({ ok: !lastError, lastSync, lastScan, scanning: !!scanPromise, lastError, clients: clients.size, ...syncCoverage() }),
    start() {
      if (started) return;
      started = true;
      runSync();
      timers.push(setInterval(runSync, syncMs));
      if (projectInsights) timers.push(setTimeout(runScan, 1200), setInterval(runScan, scanMs));
    },
    async stop() {
      for (const timer of timers.splice(0)) clearTimeout(timer);
      for (const client of clients) client.end();
      await scanPromise;
      started = false;
    },
  };
}
