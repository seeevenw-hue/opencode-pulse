import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import test from "node:test";
import { openUsageDb } from "../src/monitor/sync.mjs";
import { buildStrategy } from "../src/monitor/strategy.mjs";
import { createDashboard } from "../src/monitor/dashboard.mjs";
import { sessionList, sessionDetail } from "../src/monitor/session.mjs";
import { projectDetail } from "../src/monitor/projects.mjs";
import vm from "node:vm";
import { createRuntime } from "../src/server/runtime.mjs";
import { assertLocalRequest } from "../src/server/ownership.mjs";

test("全历史HTTP包含30天前数据，低额付费不被标为零成本", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-ux-data-"));
  const db = openUsageDb(":memory:");
  const now = Date.now();
  db.prepare("INSERT INTO sessions(id,title) VALUES('ux','历史测试')").run();
  const step = db.prepare("INSERT INTO steps(id,session_id,kind,ts,cost,provider,model) VALUES(?,?,?,?,?,?,?)");
  step.run("old", "ux", "assistant", now - 40 * 86400000, 8, "p", "old");
  step.run("tiny", "ux", "assistant", now - 1000, .001, "p", "tiny");
  step.run("free", "ux", "assistant", now - 1000, 0, "p", "tiny");
  step.run("comp", "ux", "compaction", now - 1000, 2, "p", "old");
  const dashboard = createDashboard({ db, configDir: dir, projectInsights: false });
  const server = http.createServer((req, res) => dashboard.handle(req, res));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}/api/strategy`;
    const full = await (await fetch(url)).json();
    const recent = await (await fetch(`${url}?range=7d`)).json();
    assert.equal(full.window.since, 0);
    assert.equal(full.totals.steps, 3);
    assert.equal(recent.totals.steps, 2);
    assert.equal(full.models.find((m) => m.model === "tiny").zero_cost, false);
    assert.equal(full.modelDetails.tiny.channels.p.zero_cost, false);
    assert.equal(full.totals.zero_cost_steps, 1);
    assert.equal(full.totals.compaction_cost_share, 20);
    const text = JSON.stringify(full.recommendations);
    assert.doesNotMatch(text, /\$null|保留 null|继续用高能力/);
    assert.doesNotMatch(full.findings.join(""), /自身成本很低/);
    assert.equal(buildStrategy(db, { now, configDir: dir }).totals.steps, 2);
    step.run("micro", "ux", "assistant", now - 1000, .000001, "p", "micro");
    const micro = buildStrategy(db, { now, since: 0, configDir: dir }).models.find((m) => m.model === "micro");
    assert.equal(micro.zero_cost, false);
    assert.doesNotMatch(micro.fit, /零记录成本/);
  } finally {
    await dashboard.stop(); server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve)); db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("RPC策略与HTTP一致使用全历史", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-ux-rpc-"));
  const runtime = createRuntime({ dbFile: path.join(dir, "usage.db"), sourceDb: path.join(dir, "missing.db"), configDir: dir, projectInsights: false });
  try {
    runtime.db.prepare("INSERT INTO sessions(id) VALUES('old')").run();
    runtime.db.prepare("INSERT INTO steps(id,session_id,kind,ts,cost) VALUES('old','old','assistant',?,1)").run(Date.now() - 40 * 86400000);
    const data = await runtime.rpc.strategy();
    assert.equal(data.window.since, 0); assert.equal(data.totals.steps, 1);
  } finally { await runtime.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("会话助手成本与压缩分开，搜索覆盖窗口内实际模型且按字面匹配", () => {
  const db = openUsageDb(":memory:");
  try {
    db.prepare("INSERT INTO sessions(id,title,model) VALUES('ux','100%任务','legacy')").run();
    const step = db.prepare("INSERT INTO steps(id,session_id,kind,ts,cost,provider,model) VALUES(?,'ux',?,?,?,?,?)");
    step.run("a", "assistant", 2, 8, "p", "actual");
    step.run("b", "assistant", 3, 0, "p", "latest");
    step.run("c", "compaction", 4, 2, "p", "summary");
    step.run("old", "assistant", 0, 99, "p", "outside");
    const row = sessionList(db, { since: 1, until: 10, query: "p/actual" }).items[0];
    assert.equal(row.cost, 8); assert.equal(row.compaction_cost, 2); assert.equal(row.steps, 2);
    assert.equal(row.model, "p/latest"); assert.equal(row.hit, null);
    assert.equal(sessionList(db, { since: 1, until: 10, query: "outside" }).total, 0);
    assert.equal(sessionList(db, { since: 1, until: 10, query: "_" }).total, 0);
    assert.equal(sessionList(db, { since: 1, until: 10, query: "%" }).total, 1);
  } finally { db.close(); }
});

test("超过600步仍保留全量错误，工具翻页不影响最近活动与运行状态", () => {
  const db = openUsageDb(":memory:");
  const now = Date.now();
  try {
    db.prepare("INSERT INTO sessions(id,title,time_idle,time_busy) VALUES('ux','长会话',?,?)").run(now - 2000, now - 1000);
    const step = db.prepare("INSERT INTO steps(id,session_id,kind,ts,finish) VALUES(?,'ux','assistant',?,?)");
    for (let i = 0; i < 650; i++) step.run(`a${i}`, now - 10000 + i, i === 0 ? "error" : "stop");
    const tool = db.prepare("INSERT INTO tool_calls(session_id,call_id,ts,tool,status) VALUES('ux',?,?,'read','completed')");
    for (let i = 0; i < 30; i++) tool.run(`t${i}`, now - 1000 + i);
    const first = sessionDetail(db, "ux", 0, 1, 10, "/missing");
    const last = sessionDetail(db, "ux", 0, 3, 10, "/missing");
    assert.equal(first.stepsTruncated, true); assert.equal(first.stepCount, 650);
    assert.equal(first.steps.length, 600); assert.equal(first.errorSteps.length, 1);
    assert.equal(first.errorSteps[0].id, "a0"); assert.equal(first.state.value, "running");
    assert.ok(Math.abs(first.state.age_ms - last.state.age_ms) < 100);
    db.prepare("UPDATE sessions SET time_idle=? WHERE id='ux'").run(now);
    assert.equal(sessionDetail(db, "ux", 0, 1, 10, "/missing").state.value, "completed");
  } finally { db.close(); }
});

test("项目详情会话与迭代默认每页10条、支持跨页与页码钳制", () => {
  const db = openUsageDb(":memory:");
  const now = Date.now();
  try {
    db.prepare("INSERT INTO projects(id,name,worktree) VALUES('p','P','/tmp/p')").run();
    const insSession = db.prepare("INSERT INTO sessions(id,project_id,created_at,updated_at) VALUES(?, 'p', ?, ?)");
    const insStep = db.prepare("INSERT INTO steps(id,session_id,kind,ts,cost,provider,model) VALUES(?,?,'assistant',?,?,'p','m')");
    for (let i = 0; i < 25; i++) {
      insSession.run(`s${i}`, now - 2000 - i, now - 2000 - i);
      insStep.run(`st${i}`, `s${i}`, now - 500, i + 1);
    }
    const insIter = db.prepare("INSERT INTO project_iterations(project_id,hash,ts,subject) VALUES('p',?,?,?)");
    for (let i = 0; i < 25; i++) insIter.run(`h${i}`, now - 1000 - i, `commit ${i}`);
    const args = { since: 0, now: now + 1000, pageSize: 10 };
    const p1 = projectDetail(db, "p", { ...args, sessionPage: 1, iterationPage: 1 });
    assert.equal(p1.sessions_total, 25); assert.equal(p1.session_pages, 3); assert.equal(p1.sessions.length, 10);
    assert.equal(p1.sessions[0].id, "s24");
    assert.equal(p1.iterations_total, 25); assert.equal(p1.iteration_pages, 3); assert.equal(p1.iterations.length, 10);
    assert.equal(p1.iterations[0].hash, "h0");
    const p3 = projectDetail(db, "p", { ...args, sessionPage: 3, iterationPage: 3 });
    assert.equal(p3.session_page, 3); assert.equal(p3.sessions.length, 5); assert.equal(p3.sessions[0].id, "s4");
    assert.equal(p3.iteration_page, 3); assert.equal(p3.iterations.length, 5); assert.equal(p3.iterations[0].hash, "h20");
    const clamped = projectDetail(db, "p", { ...args, sessionPage: 99, iterationPage: 0 });
    assert.equal(clamped.session_page, 3); assert.equal(clamped.iteration_page, 1);
    assert.equal(clamped.sessions.length, 5); assert.equal(clamped.iterations.length, 10);
  } finally { db.close(); }
});

test("CSV使用UTF-8标记、完整精度、引号转义并防止公式注入", () => {
  const source = fs.readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const context = vm.createContext({});
  vm.runInContext(source.slice(source.indexOf("function sessionCsv("), source.indexOf("function sparkline(")), context);
  context.rows = [{ id: "ux", title: '=HYPERLINK("bad")', agent: "\t=1", model: "p/m", cost: .001, compaction_cost: .002, steps: 2 }];
  const csv = vm.runInContext('sessionCsv(rows,"7d")', context);
  assert.ok(csv.startsWith("\uFEFF")); assert.match(csv, /助手成本_USD/);
  assert.ok(csv.includes('"\'=HYPERLINK(""bad"")"'));
  assert.ok(csv.includes('"\'\t=1"')); assert.ok(csv.includes('"0.003"'));
  assert.equal(csv.split("\r\n").length, 2);
});

test("删除计划在无参数时仍发送JSON请求，不放宽本地写保护", async () => {
  const source = fs.readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const host = { port: 14713 };
  assert.equal(assertLocalRequest({ method: "DELETE", headers: { host: "127.0.0.1:14713" } }, host).status, 415);
  let request;
  const context = vm.createContext({ fetch: async (_url, options) => {
    request = options;
    const denied = assertLocalRequest({ method: options.method, headers: { host: "127.0.0.1:14713", "content-type": options.headers?.["Content-Type"] } }, host);
    return { ok: !denied, status: denied?.status || 200, json: async () => denied || { ok: true } };
  } });
  vm.runInContext(source.slice(source.indexOf("async function mutatePlan("), source.indexOf("async function refreshProjectAndList(")), context);
  const result = await vm.runInContext('mutatePlan("/api/plan/1", "DELETE")', context);
  assert.equal(result.ok, true); assert.equal(request.body, "{}");
});
