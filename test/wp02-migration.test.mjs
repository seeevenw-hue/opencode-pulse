import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { migrateDerivedStore } from "../src/core/migrations.mjs";
import { openUsageDb } from "../src/monitor/sync.mjs";

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "pulse-wp02-migration-"));
}

test("WAL backup includes committed data and preserves manual tables on recovery", () => {
  const dir = tempDir();
  const file = path.join(dir, "usage.db");
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode=WAL");
  db.exec("CREATE TABLE manual_plans(id TEXT PRIMARY KEY, note TEXT NOT NULL)");
  db.exec("CREATE TABLE cursor_probe(id TEXT PRIMARY KEY, value INTEGER NOT NULL)");
  db.prepare("INSERT INTO manual_plans VALUES (?, ?)").run("sentinel", "keep me");
  db.prepare("INSERT INTO cursor_probe VALUES (?, ?)").run("committed-in-wal", 42);
  assert.equal(db.prepare("PRAGMA wal_checkpoint(PASSIVE)").get().busy, 0);
  db.exec("PRAGMA user_version = 0");

  const result = migrateDerivedStore(db, file);
  assert.equal(result.from, 0);
  assert.equal(result.to, 1);
  assert.equal(fs.existsSync(`${file}.v0.bak`), true);
  db.close();

  const backup = new DatabaseSync(`${file}.v0.bak`, { readOnly: true });
  assert.deepEqual(backup.prepare("SELECT * FROM manual_plans").all().map((row) => ({ ...row })), [{ id: "sentinel", note: "keep me" }]);
  assert.deepEqual(backup.prepare("SELECT * FROM cursor_probe").all().map((row) => ({ ...row })), [{ id: "committed-in-wal", value: 42 }]);
  assert.equal(backup.prepare("PRAGMA quick_check").get().quick_check, "ok");
  backup.close();

  fs.copyFileSync(`${file}.v0.bak`, path.join(dir, "recovered.db"));
  const check = new DatabaseSync(path.join(dir, "recovered.db"), { readOnly: true });
  assert.deepEqual(check.prepare("SELECT * FROM manual_plans").all().map((row) => ({ ...row })), [{ id: "sentinel", note: "keep me" }]);
  assert.equal(check.prepare("PRAGMA quick_check").get().quick_check, "ok");
  check.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("future schema is rejected before Pulse DDL", () => {
  const dir = tempDir();
  const file = path.join(dir, "future.db");
  const db = new DatabaseSync(file);
  db.exec("PRAGMA user_version = 99");
  db.exec("CREATE TABLE untouched(id TEXT PRIMARY KEY, value TEXT)");
  db.prepare("INSERT INTO untouched VALUES (?, ?)").run("sentinel", "unchanged");
  db.close();

  assert.throws(() => openUsageDb(file), /unsupported Pulse schema version: 99/);
  const check = new DatabaseSync(file, { readOnly: true });
  assert.deepEqual(check.prepare("SELECT * FROM untouched").all().map((row) => ({ ...row })), [{ id: "sentinel", value: "unchanged" }]);
  assert.equal(check.prepare("SELECT name FROM sqlite_master WHERE name='steps'").get(), undefined);
  check.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
