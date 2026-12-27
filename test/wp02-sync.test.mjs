import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { openUsageDb, syncUsage } from "../src/monitor/sync.mjs";

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-wp02-sync-"));
  const sourceFile = path.join(dir, "source.db");
  const source = new DatabaseSync(sourceFile);
  source.exec(`
    CREATE TABLE session_message(id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, data TEXT, time_created INTEGER NOT NULL);
    CREATE TABLE session_part(session_id TEXT NOT NULL, message_id TEXT NOT NULL, ordinal INTEGER NOT NULL, type TEXT NOT NULL, data TEXT, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL);
    CREATE TABLE session_v2(id TEXT PRIMARY KEY, parent_id TEXT, project_id TEXT, agent TEXT, model TEXT, cost REAL, tokens_input INTEGER, tokens_output INTEGER, tokens_cache_read INTEGER, tokens_cache_write INTEGER, time_created INTEGER, time_updated INTEGER, title TEXT, time_idle INTEGER, idle_outcome TEXT, time_busy INTEGER, time_suspended INTEGER);
    CREATE TABLE project(id TEXT PRIMARY KEY, worktree TEXT, vcs TEXT, name TEXT, time_created INTEGER, time_updated INTEGER, time_initialized INTEGER, time_active INTEGER, time_archived INTEGER);
  `);
  return { dir, sourceFile, source };
}

function message(source, id, ts, cost = 1) {
  source.prepare("INSERT INTO session_message VALUES (?, ?, 'assistant', ?, ?)").run(id, "s1", JSON.stringify({ time: { created: ts, completed: ts + 2 }, tokens: { input: 10, output: 4 }, cost, model: { providerID: "fixture", id: "model" } }), ts);
}

test("sync uses idempotent overlap cursors and keeps source read-only", () => {
  const { dir, sourceFile, source } = fixture();
  const ts = Date.now() - 1000;
  message(source, "m1", ts, 1);
  message(source, "m2", ts, 2);
  source.prepare("INSERT INTO session_v2 VALUES (?,NULL,NULL,'agent','model',3,10,4,0,0,?,?,NULL,NULL,NULL,NULL,NULL)").run("s1", ts, ts);
  source.prepare("INSERT INTO session_part VALUES (?,?,?,?,?,?,?)").run("s1", "msg1", 0, "tool", JSON.stringify({ id: "call1", name: "search", state: { status: "running", input: { q: "x" } }, time: { ran: ts } }), ts, ts);
  const sourceBefore = source.prepare("SELECT * FROM session_message ORDER BY id").all().map((row) => JSON.stringify({ ...row }));
  source.close();

  const derivedFile = path.join(dir, "derived.db");
  const derived = openUsageDb(derivedFile);
  const first = syncUsage(derived, { sourceDb: sourceFile, backfillDays: 1, overlapMs: 1000 });
  assert.equal(first.scanned >= 2, true);
  assert.equal(derived.prepare("SELECT COUNT(*) c FROM steps").get().c, 2);
  assert.equal(derived.prepare("SELECT COUNT(*) c FROM tool_calls").get().c, 1);
  assert.match(derived.prepare("SELECT value FROM meta WHERE key='cursor:session_message'").get().value, /m2/);

  const mutable = new DatabaseSync(sourceFile);
  mutable.prepare("UPDATE session_message SET data=? WHERE id='m2'").run(JSON.stringify({ time: { created: ts, completed: ts + 9 }, tokens: { input: 99, output: 4 }, cost: 9, model: { providerID: "fixture", id: "model" } }));
  mutable.prepare("UPDATE session_part SET data=?, time_updated=? WHERE session_id='s1' AND message_id='msg1'").run(JSON.stringify({ id: "call1", name: "search", state: { status: "completed", input: { q: "x" } }, time: { ran: ts, completed: ts + 4 } }), ts + 1);
  message(mutable, "m3", ts, 4);
  mutable.close();

  syncUsage(derived, { sourceDb: sourceFile, backfillDays: 1, overlapMs: 5000 });
  assert.equal(derived.prepare("SELECT COUNT(*) c FROM steps").get().c, 3);
  assert.equal(derived.prepare("SELECT cost FROM steps WHERE id='m2'").get().cost, 9);
  assert.equal(derived.prepare("SELECT status FROM tool_calls WHERE call_id='call1'").get().status, "completed");
  syncUsage(derived, { sourceDb: sourceFile, backfillDays: 1, overlapMs: 5000 });
  assert.equal(derived.prepare("SELECT COUNT(*) c FROM steps").get().c, 3);
  derived.close();

  const sourceCheck = new DatabaseSync(sourceFile, { readOnly: true });
  const sourceAfter = sourceCheck.prepare("SELECT * FROM session_message ORDER BY id").all().map((row) => JSON.stringify({ ...row }));
  assert.equal(sourceAfter.length, 3);
  assert.equal(sourceAfter[0], sourceBefore[0]);
  assert.equal(sourceCheck.prepare("SELECT json_extract(data, '$.cost') cost FROM session_message WHERE id='m2'").get().cost, 9);
  sourceCheck.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
