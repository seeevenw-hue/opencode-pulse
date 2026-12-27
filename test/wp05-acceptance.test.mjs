import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fixture, sentinels } from "./fixtures/wp05/fixture.mjs";
import { scanProject, scanRepositories, projectList, repositoryHealth, assessProject, projectDetail } from "../src/monitor/projects.mjs";

const ids = (rows) => rows.map((p) => p.id).sort();
test("A05.2 canonical health sets and every manual table field survive scans and projections", async (t) => {
  const f = await fixture();
  t.after(f.close);
  for (let pass = 0; pass < 2; pass++) {
    await scanRepositories(f.db);
    const list = projectList(f.db, 0, Date.now());
    assert.deepEqual(ids(list), ["missing", ...Array.from({ length: 7 }, (_, i) => `p-${i}`)].sort());
    assert.equal(list.find((p) => p.id === "p-0").member_count, 2);
    const health = repositoryHealth(list);
    assert.equal(health.totals.projects, 8);
    assert.equal(health.totals.noDocs, 2);
    assert.deepEqual(health.suggestions.find((s) => s.title === "补齐仓库入口文档").project_ids.sort(), ["p-0", "p-1"]);
    assert.deepEqual(health.suggestions.find((s) => s.title === "清理失效项目记录").project_ids, ["missing"]);
    for (const suggestion of health.suggestions) {
      assert.equal(suggestion.count, suggestion.project_ids.length);
      assert.deepEqual(ids(list.filter((p) => suggestion.project_ids.includes(p.id))), [...suggestion.project_ids].sort());
      assert.ok(!suggestion.project_ids.includes("merged-source"));
    }
    const detail = projectDetail(f.db, "p-0", { since: 0, now: Date.now() });
    assert.match(JSON.stringify(detail), /启发式/);
    assert.deepEqual(sentinels(f.db), f.before);
  }
  for (let i = 0; i < f.dirs.length; i++) assert.deepEqual(await fs.readFile(path.join(f.dirs[i], ".git/index")), f.indices[i]);
});

test("A05.1 README follows worktree files, including untracked and deleted index entries", async (t) => {
  const f = await fixture(); t.after(f.close);
  await fs.writeFile(path.join(f.dirs[0], "readme.TXT"), "untracked README");
  await fs.unlink(path.join(f.dirs[2], "README.md"));
  assert.equal((await scanProject({ worktree: f.dirs[0], vcs: "git" }, Date.now())).has_readme, 1);
  assert.equal((await scanProject({ worktree: f.dirs[2], vcs: "git" }, Date.now())).has_readme, 0);
  assert.deepEqual(await fs.readFile(path.join(f.dirs[2], ".git/index")), f.indices[2]);
});

test("A05.1 real status subprocess exit/timeout, persisted unknown, retry recovery and unchanged index", async (t) => {
  const f = await fixture(); t.after(f.close);
  const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  const bin = path.join(f.root, "bin"); await fs.mkdir(bin);
  const modeFile = path.join(f.root, "mode");
  const audit = path.join(f.root, "audit");
  const wrapper = `#!${process.execPath}\nconst fs = require('node:fs');
const args = process.argv.slice(2);
if (process.env.GIT_OPTIONAL_LOCKS !== '0') process.exit(99);
if (args[2] === 'status') {
  const mode = fs.readFileSync(${JSON.stringify(modeFile)}, 'utf8');
  fs.appendFileSync(${JSON.stringify(audit)}, mode + ':locks=' + process.env.GIT_OPTIONAL_LOCKS + '\\n');
  if (mode === 'fail') { process.stderr.write('fixture status denied'); process.exit(73); }
  if (mode === 'timeout') { setInterval(() => {}, 1000); return; }
}
const r = require('node:child_process').spawnSync(${JSON.stringify(realGit)}, args, {stdio:'inherit'});
process.exit(r.status ?? 1);\n`;
  await fs.writeFile(path.join(bin, "git"), wrapper, { mode: 0o755 });
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}:${oldPath}`;
  t.after(() => { process.env.PATH = oldPath; });
  // Keep the slow timeout case to one isolated repository, never a real user repository.
  f.db.prepare("DELETE FROM projects WHERE id != 'p-2'").run();
  for (const mode of ["fail", "timeout", "recover"]) {
    await fs.writeFile(modeFile, mode);
    await scanRepositories(f.db);
    const raw = f.db.prepare("SELECT * FROM projects").get();
    const projected = projectList(f.db, 0, Date.now())[0];
    if (mode !== "recover") {
      for (const field of ["dirty_total", "staged", "modified", "untracked", "branch"]) assert.equal(raw[field], null, `${mode}:${field}`);
      assert.equal(projected.scanStatus, "unknown");
      assert.ok(projected.unknownFields.includes("dirty_total"));
      assert.match(raw.repo_error, mode === "fail" ? /status: exit 73.*fixture status denied/ : /status: timeout/);
      assert.equal(assessProject(raw).dimensions.find((d) => d.key === "repo").score, null);
      assert.equal(repositoryHealth([projected]).totals.unknown, 1);
    } else {
      assert.equal(raw.repo_error, null);
      assert.equal(raw.dirty_total, 0);
      assert.ok(raw.branch);
      assert.equal(projected.scanStatus, "ok");
      assert.deepEqual(projected.unknownFields, []);
      assert.equal(repositoryHealth([projected]).totals.unknown, 0);
    }
    assert.deepEqual(await fs.readFile(path.join(f.dirs[2], ".git/index")), f.indices[2]);
    assert.deepEqual(sentinels(f.db), f.before);
  }
  assert.equal(await fs.readFile(audit, "utf8"), "fail:locks=0\ntimeout:locks=0\nrecover:locks=0\n");
});
