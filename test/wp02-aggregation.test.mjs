import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openUsageDb } from "../src/monitor/sync.mjs";
import { buildOverview } from "../src/monitor/report.mjs";

test("tool aggregation includes every row beyond the legacy 10,000-row cap", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-wp02-aggregate-"));
  const db = openUsageDb(path.join(dir, "derived.db"));
  const now = Date.now();
  const insert = db.prepare(`
    INSERT INTO tool_calls(session_id, call_id, message_id, ts, tool, target, status, duration_ms)
    VALUES(?,?,?,?,?,?,?,?)
  `);
  db.exec("BEGIN");
  for (let i = 0; i < 26_226; i++) {
    insert.run("session-1", `call-${i}`, `message-${i}`, now - 1, "shell", null, "ok", i % 101);
  }
  db.exec("COMMIT");

  const overview = buildOverview(db, "24h", now);
  const shell = overview.tools.find((tool) => tool.tool === "shell");
  assert.ok(shell);
  assert.equal(shell.calls, 26_226);
  assert.equal(shell.errors, 0);
  assert.equal(shell.p50, 50);
  assert.equal(shell.p95, 95);
  assert.equal(shell.max, 100);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("daily overview buckets stay aligned to local midnight across DST", () => {
  const previousTimezone = process.env.TZ;
  process.env.TZ = "America/New_York";
  try {
    const db = openUsageDb(":memory:");
    const now = Date.parse("2026-03-10T12:00:00-04:00");
    const timestamp = Date.parse("2026-03-10T11:00:00-04:00");
    db.prepare("INSERT INTO sessions(id, title, created_at, updated_at) VALUES(?,?,?,?)")
      .run("dst-session", "DST regression", timestamp, timestamp);
    db.prepare("INSERT INTO steps(id, session_id, kind, ts, cost) VALUES(?,?,?,?,?)")
      .run("dst-step", "dst-session", "assistant", timestamp, 3);

    const overview = buildOverview(db, "7d", now);
    assert.deepEqual(overview.series.labels, [
      "2026-03-03", "2026-03-04", "2026-03-05", "2026-03-06",
      "2026-03-07", "2026-03-08", "2026-03-09", "2026-03-10",
    ]);
    assert.equal(overview.kpis.cost, 3);
    assert.equal(overview.series.cost.at(-1), 3);
    db.close();
  } finally {
    if (previousTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = previousTimezone;
  }
});
