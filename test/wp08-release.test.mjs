import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { migrateDerivedStore } from "../src/core/migrations.mjs";

const root = path.resolve(import.meta.dirname, "..");
const evidence = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-wp08-evidence-"));

test("A08.1 package verifier produces a real tarball without workspace coupling", () => {
  const output = execFileSync(process.execPath, [path.join(root, "scripts/verify-package.mjs"), evidence], { cwd: root, encoding: "utf8" });
  const result = JSON.parse(output.trim().split("\n").at(-1));
  assert.equal(result.requiredPresent, true);
  assert.equal(result.workspaceCoupling, false);
  assert.ok(result.sha512.startsWith("sha512-"));
  assert.deepEqual(result.testFiles, [], "test fixtures and evidence must not be packed");
  assert.equal(result.publicReleaseReady, result.releaseBlockers.length === 0);
  assert.ok(!result.releaseBlockers.includes("test-files"));
  assert.ok(!result.releaseBlockers.includes("workspace-coupling"));
  if (!result.packageLicense || !result.licenseFiles.length) {
    assert.ok(result.releaseBlockers.includes("license"), "missing license is an explicit public-release blocker");
  }
});

test("A08.2 migration backup and recovery preserve hand-written data", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-wp08-recovery-"));
  const file = path.join(dir, "usage.db");
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE manual_plans(id TEXT PRIMARY KEY, note TEXT NOT NULL); CREATE TABLE manual_flags(id TEXT PRIMARY KEY, enabled INTEGER NOT NULL);");
  db.prepare("INSERT INTO manual_plans VALUES (?, ?)").run("keep", "do not lose");
  db.prepare("INSERT INTO manual_flags VALUES (?, ?)").run("flag", 1);
  const migration = migrateDerivedStore(db, file);
  assert.equal(migration.to, 1);
  db.close();
  const backup = new DatabaseSync(`${file}.v0.bak`, { readOnly: true });
  assert.equal(backup.prepare("PRAGMA quick_check").get().quick_check, "ok");
  assert.deepEqual(backup.prepare("SELECT * FROM manual_plans").all().map((row) => ({ ...row })), [{ id: "keep", note: "do not lose" }]);
  assert.deepEqual(backup.prepare("SELECT * FROM manual_flags").all().map((row) => ({ ...row })), [{ id: "flag", enabled: 1 }]);
  backup.close();
  fs.copyFileSync(`${file}.v0.bak`, path.join(dir, "recovered.db"));
  const recovered = new DatabaseSync(path.join(dir, "recovered.db"), { readOnly: true });
  assert.equal(recovered.prepare("PRAGMA quick_check").get().quick_check, "ok");
  recovered.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("A08.3 soak harness completes a three-client isolated smoke window", () => {
  const output = execFileSync(process.execPath, [path.join(root, "scripts/soak-pulse.mjs"), "--minutes", "0.0017", "--clients", "3", "--interval-ms", "100", "--out", evidence], { cwd: root, encoding: "utf8" });
  const result = JSON.parse(output.trim().split("\n").at(-1));
  assert.equal(result.failures.length, 0);
  assert.equal(result.clients, 3);
  assert.ok(result.requests >= 3);
  assert.equal(result.samples.maxActive, 3);
});
