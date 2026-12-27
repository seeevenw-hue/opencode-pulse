import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { openUsageDb } from "../../../src/monitor/sync.mjs";
import { scanRepositories } from "../../../src/monitor/projects.mjs";

const exec = promisify(execFile);
export const git = (cwd, ...args) => exec("git", ["-C", cwd, ...args], { env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
export const tables = ["project_plans", "project_merges", "project_merge_skips"];
export const sentinels = (db) => Object.fromEntries(tables.map((table) => [table, db.prepare(`SELECT * FROM ${table} ORDER BY 1,2`).all()]));

export async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pulse-wp05-"));
  const db = openUsageDb(":memory:");
  const dirs = [];
  for (let i = 0; i < 7; i++) {
    const dir = path.join(root, `repo-${i}`);
    await fs.mkdir(dir);
    await git(dir, "init", "-q");
    await fs.writeFile(path.join(dir, "main.js"), "export const fixture = true;\n");
    if (i > 1) await fs.writeFile(path.join(dir, "README.md"), `# fixture ${i}\n`);
    await git(dir, "add", ".");
    await git(dir, "-c", "user.name=fixture", "-c", "user.email=fixture@example.test", "commit", "-qm", "fixture");
    db.prepare("INSERT INTO projects(id,name,worktree,vcs) VALUES(?,?,?,'git')").run(`p-${i}`, `fixture-${i}`, dir);
    dirs.push(dir);
  }
  db.prepare("INSERT INTO projects(id,name,worktree,vcs) VALUES('merged-source','merged fixture',?,'git')").run(dirs[0]);
  db.prepare("INSERT INTO projects(id,name,worktree,vcs) VALUES('missing','missing fixture',?,'git')").run(path.join(root, "missing"));
  db.prepare("INSERT INTO project_merges VALUES('merged-source','p-0','sentinel merge 中文',123456)").run();
  db.prepare("INSERT INTO project_merge_skips VALUES('p-5','p-6','sentinel split 中文',654321)").run();
  const plan = db.prepare("INSERT INTO project_plans VALUES(?,?,?,?,?,?,?,?,?,?)");
  plan.run(91, "p-0", "sentinel plan", "keep note 中文", "blocked", "P0", "2027-01-02", 111, 222, null);
  plan.run(92, "merged-source", "done sentinel", null, "done", "P2", null, 333, 444, 444);
  const indices = await Promise.all(dirs.map((dir) => fs.readFile(path.join(dir, ".git/index"))));
  const before = sentinels(db);
  await scanRepositories(db);
  return { root, db, dirs, indices, before, close: async () => { db.close(); await fs.rm(root, { recursive: true, force: true }); } };
}
