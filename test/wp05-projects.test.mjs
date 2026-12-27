import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { openUsageDb } from "../src/monitor/sync.mjs";
import { projectList, repositoryHealth, scanProject } from "../src/monitor/projects.mjs";

const exec = promisify(execFile);
const git = (cwd, ...args) => exec("git", ["-C", cwd, ...args], { env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });

async function repo(root, name, readme = true) {
  const dir = path.join(root, name);
  await fs.mkdir(dir, { recursive: true });
  await git(dir, "init", "-q");
  await fs.writeFile(path.join(dir, "main.js"), "export const fixture = true;\n");
  if (readme) await fs.writeFile(path.join(dir, "README.md"), `# ${name}\n`);
  await git(dir, "add", ".");
  await git(dir, "-c", "user.name=fixture", "-c", "user.email=fixture@example.test", "commit", "-qm", "fixture");
  return dir;
}

test("scans seven canonical repositories and reports README truth without writing the index", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pulse-wp05-"));
  const dirs = await Promise.all(Array.from({ length: 7 }, (_, i) => repo(root, `repo-${i}`, i > 1)));
  const db = openUsageDb(":memory:");
  const insert = db.prepare("INSERT INTO projects (id,name,worktree,vcs) VALUES (?,?,?,'git')");
  dirs.forEach((dir, i) => insert.run(`p-${i}`, `project-${i}`, dir));
  const before = (await fs.readFile(path.join(dirs[0], ".git", "index"))).toString("hex");
  const result = await import("../src/monitor/projects.mjs").then(({ scanRepositories }) => scanRepositories(db, { now: 1000 }));
  assert.equal(result.scanned, 7);
  const projects = projectList(db, 0, 2000);
  assert.equal(projects.length, 7);
  assert.equal(projects.filter((p) => p.has_readme === 0).length, 2);
  assert.equal(projects.filter((p) => p.scanStatus === "ok").length, 7);
  assert.equal((await fs.readFile(path.join(dirs[0], ".git", "index"))).toString("hex"), before);
  db.close();
  await fs.rm(root, { recursive: true, force: true });
});

test("missing and non-Git repositories remain unknown and are never clean", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pulse-wp05-fail-"));
  const plain = path.join(root, "plain");
  await fs.mkdir(plain);
  const missing = path.join(root, "missing");
  const now = Date.now();
  const plainResult = await scanProject({ worktree: plain, vcs: "git" }, now);
  const missingResult = await scanProject({ worktree: missing, vcs: "git" }, now);
  assert.equal(plainResult.is_git, 0);
  assert.equal(plainResult.scan_status, "unknown");
  assert.ok(plainResult.unknown_fields.includes("repository"));
  assert.equal(missingResult.scan_status, "unknown");
  assert.ok(missingResult.unknown_fields.includes("repository"));
  const health = repositoryHealth([
    { id: "plain", path_exists: 1, is_git: 0, scanned_at: now, repo_error: plainResult.repo_error, sessions: 0, lifetime_sessions: 0 },
    { id: "missing", path_exists: 0, is_git: 0, scanned_at: now, repo_error: missingResult.repo_error, sessions: 0, lifetime_sessions: 0 },
  ]);
  assert.equal(health.totals.unknown, 2);
  assert.ok(health.suggestions.some((x) => x.project_ids?.length === 2));
  await fs.rm(root, { recursive: true, force: true });
});
