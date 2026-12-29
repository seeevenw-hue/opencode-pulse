import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import test from "node:test";
import { openUsageDb } from "../src/monitor/sync.mjs";
import { buildOverview, analyze } from "../src/monitor/report.mjs";
import { sessionList } from "../src/monitor/session.mjs";

const source = fs.readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const context = vm.createContext({ Intl });
for (const [start, end] of [["function money(", "function sortTable("], ["function compactionShare(", "function sparkline("], ["function configRecommendations(", "function renderErrorAnalysis("]]) {
  vm.runInContext(source.slice(source.indexOf(start), source.indexOf(end)), context);
}

test("比率差值简写为百分号且保留原计算，压缩占比不超过100%", () => {
  assert.equal(vm.runInContext('delta(74.1, 72.7, { unit: "pp" }).text', context), "+1.4%");
  assert.equal(vm.runInContext('delta(66.3, 0, { unit: "pp" }).text', context), "+66.3%");
  assert.equal(vm.runInContext('delta(64, 92, { unit: "pp" }).text', context), "-28.0%");
  assert.equal(vm.runInContext('delta(64, 64, { unit: "pp" }).text', context), "+0.0%");
  assert.equal(vm.runInContext('delta(null, 64, { unit: "pp" }).text', context), "—");
  assert.equal(vm.runInContext('delta(5, 10, { unit: "pp", inverse: true }).cls', context), "good");
  assert.equal(vm.runInContext('compactionShare({kpis:{cost:8},compactions:{cost:2}})', context), 20);
  assert.equal(vm.runInContext('compactionShare({kpis:{cost:0},compactions:{cost:2}})', context), 100);
});

test("空窗口命中率未知，不生成缓存改善建议", () => {
  const db = openUsageDb(":memory:");
  try {
    const overview = buildOverview(db, "24h");
    assert.equal(overview.kpis.cacheHit, null);
    context.overview = overview;
    assert.equal(vm.runInContext("configRecommendations(overview)[0].title", context), "当前窗口暂无模型记录");
  } finally { db.close(); }
});

test("压缩洞察明确合计成本分母", () => {
  const db = openUsageDb(":memory:");
  const now = Date.now();
  try {
    db.prepare("INSERT INTO sessions(id,title) VALUES(?,?)").run("ux", "测试");
    const insert = db.prepare("INSERT INTO steps(id,session_id,kind,ts,cost,input,cache_read) VALUES(?,?,?,?,?,?,?)");
    insert.run("a", "ux", "assistant", now - 1000, 8, 10, 90);
    insert.run("c", "ux", "compaction", now - 1000, 2, 10, 90);
    const result = analyze(db, now);
    const finding = result.findings.find((item) => item.id === "R4");
    assert.match(finding.summary, /合计成本 20\.0%/);
    assert.match(finding.recent.value, /20\.0%/);
  } finally { db.close(); }
});

test("最近活动在全部45条会话中排序而不是当前30条", () => {
  const db = openUsageDb(":memory:");
  try {
    for (let i = 1; i <= 45; i++) {
      db.prepare("INSERT INTO sessions(id,title) VALUES(?,?)").run(`ux-${i}`, `会话${i}`);
      db.prepare("INSERT INTO steps(id,session_id,kind,ts,cost) VALUES(?,?,?,?,?)").run(`step-${i}`, `ux-${i}`, "assistant", i, 46 - i);
    }
    assert.equal(sessionList(db, { until: 100, sort: "cost" }).items[0].id, "ux-1");
    assert.equal(sessionList(db, { until: 100, sort: "updated" }).items[0].id, "ux-45");
    assert.equal(sessionList(db, { until: 100, sort: "updated", page: 2 }).items.length, 15);
  } finally { db.close(); }
});
