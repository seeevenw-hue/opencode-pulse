import assert from "node:assert/strict";
import test from "node:test";
import { openUsageDb } from "../src/monitor/sync.mjs";
import { sessionList, sessionDetail, validateSessionQuery } from "../src/monitor/session.mjs";
import { createPulseRpc, validateQuery } from "../src/server/rpc.mjs";

function fixtureDb() {
  const db = openUsageDb(":memory:");
  const session = db.prepare("INSERT INTO sessions (id,title,agent,model,updated_at) VALUES (?,?,?,?,?)");
  const step = db.prepare("INSERT INTO steps (id,session_id,kind,ts,cost,input,cache_read,finish) VALUES (?,?,?,?,?,?,?,?)");
  for (let i = 0; i < 65; i += 1) {
    const id = `session-${String(i).padStart(2, "0")}`;
    session.run(id, i === 64 ? "low-cost failure" : `session ${i}`, "main", "provider/model", i + 1);
    step.run(`step-${i}`, id, "assistant", i + 1, i === 64 ? 0.001 : i + 1, 10, 5, i === 64 ? "error" : "stop");
  }
  return db;
}

test("session list searches metadata, filters errors, and returns stable pages", () => {
  const db = fixtureDb();
  const first = sessionList(db, { since: 0, until: 100, page: 1, pageSize: 30, sort: "updated" });
  assert.equal(first.total, 65);
  assert.equal(first.totalPages, 3);
  assert.equal(first.items.length, 30);
  assert.equal(sessionList(db, { since: 0, until: 100, page: 3, pageSize: 30, sort: "updated" }).items.length, 5);
  const failure = sessionList(db, { since: 0, until: 100, pageSize: 30, query: "low-cost", errorsOnly: true, sort: "errors" });
  assert.equal(failure.total, 1);
  assert.equal(failure.items[0].id, "session-64");
  assert.throws(() => sessionList(db, { sort: "body" }), /invalid session sort/);
  assert.throws(() => validateSessionQuery({ pageSize: 101 }), /invalid pageSize/);
  db.close();
});

test("sessions RPC preserves legacy query validation and exposes paged metadata", async () => {
  assert.deepEqual(validateQuery({ page: 0, pageSize: 999, toolPage: 2 }), { range: "7d", page: 1, pageSize: 200, toolPage: 2 });
  const rpc = createPulseRpc({ sessions: (input) => input });
  const result = await rpc.sessions({ page: 2, pageSize: 30, query: "failure", errorsOnly: true, sort: "updated", direction: "asc" });
  assert.deepEqual(result, { range: "7d", page: 2, pageSize: 30, query: "failure", errorsOnly: true, sort: "updated", direction: "asc" });
});

test("sessions RPC keeps errorsOnly for the runtime handler", async () => {
  const rpc = createPulseRpc({ sessions: (input) => input });
  const result = await rpc.sessions({ errorsOnly: true });
  assert.equal(result.errorsOnly, true);
});

test("tool detail reports server total and page 19", () => {
  const db = fixtureDb();
  db.prepare("INSERT INTO tool_calls (session_id,call_id,ts,tool,status,metadata) VALUES (?,?,?,?,?,?)").run("session-00", "tool-181", 1, "execute", "completed", JSON.stringify({ codemode_calls: Array.from({ length: 309 }, (_, i) => ({ server: "docs", tool: `search_${i}` })) }));
  for (let i = 0; i < 180; i += 1) db.prepare("INSERT INTO tool_calls (session_id,call_id,ts,tool,status) VALUES (?,?,?,?,?)").run("session-00", `tool-${i}`, i + 2, "execute", "completed");
  const detail = sessionDetail(db, "session-00", 0, 19, 10, "");
  assert.equal(detail.toolCount, 181);
  assert.equal(detail.toolPage, 19);
  assert.equal(detail.tools.length, 1);
  assert.equal(detail.pluginTools.filter((tool) => tool.estimated).length, 309);
  db.close();
});

test("改版会话安全字段与详情半开窗口、同时间工具稳定分页", () => {
  const db = fixtureDb();
  try {
    const tool = db.prepare("INSERT INTO tool_calls(session_id,call_id,ts,tool,status,error_type,duration_ms) VALUES(?,?,?,?,?,?,?)");
    for (let i = 0; i < 181; i++) tool.run("session-00", `same-${String(i).padStart(3, "0")}`, 10, "execute", "error", i === 180 ? "secret-token" : "tool.exit", i === 0 ? 0 : null);
    tool.run("session-00", "outside", 20, "execute", "error", "tool.timeout", 0);
    db.prepare("INSERT INTO steps(id,session_id,kind,ts,finish,error_type,cost) VALUES('latest','session-00','assistant',11,'error',NULL,0)").run();
    db.prepare("INSERT INTO steps(id,session_id,kind,ts,finish,error_type,cost) VALUES('future','session-00','assistant',20,'error','provider.auth',99)").run();
    const list = sessionList(db, { since: 0, until: 20 });
    const row = list.items.find((x) => x.id === "session-00") || sessionList(db, { since: 0, until: 20, query: "session-00" }).items[0];
    assert.equal(row.tool_count, 181);
    assert.equal(row.latest_error_type, null, "最新错误缺类型，不回退到历史值");
    const pages = [1, 10, 19].map((page) => sessionDetail(db, "session-00", 0, page, 10, "/missing", 20));
    assert.deepEqual(pages.map((d) => d.tools.length), [10, 10, 1]);
    assert.equal(pages[0].toolCount, 181);
    assert.equal(pages[0].tools[0].call_id, "same-180");
    assert.equal(pages[0].tools[0].error_summary, "other");
    assert.equal(pages[2].tools[0].duration_ms, 0);
    assert.equal(pages[0].totals.cost, 1);
    assert.equal(pages[0].steps.some((x) => x.id === "future"), false);
    assert.equal(pages[0].errorSteps.some((x) => x.id === "future"), false);
    assert.equal(sessionDetail(db, "not-found"), null);
    for (const query of ["session-00", "session 0", "main", "provider/model"]) {
      assert.ok(sessionList(db, { since: 0, until: 100, query }).total > 0, query);
    }
    for (const sort of ["cost", "updated", "errors"]) {
      const first = sessionList(db, { since: 0, until: 100, sort, pageSize: 1 });
      const second = sessionList(db, { since: 0, until: 100, sort, pageSize: 1, page: 2 });
      assert.notEqual(first.items[0].id, second.items[0].id);
    }
  } finally { db.close(); }
});
