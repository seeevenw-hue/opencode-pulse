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
