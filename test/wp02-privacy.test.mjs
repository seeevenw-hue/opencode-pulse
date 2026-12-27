import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { openUsageDb, syncUsage } from "../src/monitor/sync.mjs";

test("skill metadata keeps identifiers and counts without prompt/output bodies", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-wp02-privacy-"));
  const sourceFile = path.join(dir, "source.db");
  const source = new DatabaseSync(sourceFile);
  source.exec(`
    CREATE TABLE session_message(id TEXT PRIMARY KEY, session_id TEXT, type TEXT, data TEXT, time_created INTEGER);
    CREATE TABLE session_part(session_id TEXT, message_id TEXT, ordinal INTEGER, type TEXT, data TEXT, time_created INTEGER, time_updated INTEGER);
    CREATE TABLE session_v2(id TEXT PRIMARY KEY, parent_id TEXT, project_id TEXT, agent TEXT, model TEXT, cost REAL, tokens_input INTEGER, tokens_output INTEGER, tokens_cache_read INTEGER, tokens_cache_write INTEGER, time_created INTEGER, time_updated INTEGER, title TEXT, time_idle INTEGER, idle_outcome TEXT, time_busy INTEGER, time_suspended INTEGER);
    CREATE TABLE project(id TEXT PRIMARY KEY, worktree TEXT, vcs TEXT, name TEXT, time_created INTEGER, time_updated INTEGER, time_initialized INTEGER, time_active INTEGER, time_archived INTEGER);
  `);
  const now = Date.now();
  source.prepare("INSERT INTO session_part VALUES(?,?,?,?,?,?,?)").run("s1", "msg", 0, "tool", JSON.stringify({ id: "call", name: "skill", state: { status: "completed", input: { id: "skill-a", description: "safe description", prompt: "SECRET_PROMPT", sessionID: "child" , output: "SECRET_OUTPUT", token: "SECRET_TOKEN" } } }), now, now);
  source.close();
  const dbFile = path.join(dir, "derived.db");
  const db = openUsageDb(dbFile);
  syncUsage(db, { sourceDb: sourceFile, backfillDays: 1 });
  const metadata = db.prepare("SELECT metadata FROM tool_calls").get().metadata;
  assert.equal(metadata.includes("SECRET_PROMPT"), false);
  assert.equal(metadata.includes("SECRET_OUTPUT"), false);
  assert.equal(metadata.includes("SECRET_TOKEN"), false);
  assert.deepEqual(Object.keys(JSON.parse(metadata)).sort(), ["agent", "child_count", "child_session_id", "codemode_calls", "description", "skill"].sort());
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
