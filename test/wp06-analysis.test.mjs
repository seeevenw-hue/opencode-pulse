import assert from "node:assert/strict";
import test from "node:test";
import { openUsageDb } from "../src/monitor/sync.mjs";
import { analyze } from "../src/monitor/report.mjs";
import { buildStrategy } from "../src/monitor/strategy.mjs";
import { normalizeError } from "../src/monitor/findings.mjs";

function dbFixture() {
  const db = openUsageDb(":memory:");
  const session = db.prepare("INSERT INTO sessions (id,parent_id,agent,model,created_at,updated_at) VALUES (?,?,?,?,?,?)");
  session.run("root", null, "build", "m", 1000, 3000);
  session.run("sub", "root", "explore", "m", 1000, 3000);
  const step = db.prepare(`INSERT INTO steps
    (id,session_id,kind,ts,agent,provider,model,variant,input,output,cache_read,cost,finish,error_type,error_msg)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  step.run("old", "root", "assistant", 100, "build", "p", "m", "v1", 100, 20, 0, 1, "stop", null, null);
  step.run("root-new", "root", "assistant", 2000, "build", "p", "m", "v1", 100, 20, 50, 2, "error", "provider.transport", "ECONNRESET");
  step.run("sub-new", "sub", "assistant", 2000, "explore", "p", "m", "v1", 100, 20, 50, 3, "stop", null, null);
  return db;
}

test("WP06 analysis and strategy use the same half-open evidence window", () => {
  const db = dbFixture();
  const report = analyze(db, 3000, { since: 1000 });
  assert.deepEqual(report.window, { since: 1000, asOf: 3000 });
  assert.equal(report.overview.kpis.steps, 2);
  assert.equal(report.overview.models.reduce((sum, row) => sum + row.steps, 0), 2);
  assert.ok(report.findings.every((finding) => finding.ruleVersion));
  const strategy = buildStrategy(db, { now: 3000, since: 1000, configDir: "/path/that/does/not/exist" });
  assert.deepEqual(strategy.window, { since: 1000, asOf: 3000 });
  assert.equal(strategy.totals.steps, 2);
  assert.match(strategy.caveats[0], /1000|1970/);
  db.close();
});

test("WP06 error normalization preserves symptoms without assigning responsibility", () => {
  const result = normalizeError("provider.transport", "ECONNRESET");
  assert.equal(result.symptom, "transport");
  assert.equal(result.responsibility, "unknown");
  assert.equal(normalizeError("provider.invalid-output", "stream ended without finish_reason").symptom, "invalid-output");
});

test("WP06 strategy prompt counts are windowed", () => {
  const db = dbFixture();
  db.prepare("INSERT INTO prompts (id,session_id,ts) VALUES (?,?,?)").run("old-prompt", "root", 100);
  db.prepare("INSERT INTO prompts (id,session_id,ts) VALUES (?,?,?)").run("new-prompt", "root", 2000);
  const strategy = buildStrategy(db, { now: 3000, since: 1000, configDir: "/path/that/does/not/exist" });
  assert.equal(strategy.totals.steps, 2);
  assert.equal(strategy.context.groups[0].total.prompts, 1);
  db.close();
});

test("WP06 keeps old daily snapshots and labels their stored findings as legacy", async () => {
  const { insightReport } = await import("../src/monitor/report.mjs");
  const db = dbFixture();
  db.prepare(`INSERT INTO insight_daily (day,finding_id,triggered,recent_active,severity,summary,finding_json,evaluated_at)
    VALUES ('2026-12-23','R1',1,1,'low','legacy fixture',?,1000)`)
    .run(JSON.stringify({ id: "R1", title: "legacy fixture", evidence: [] }));
  db.prepare("INSERT INTO meta(key,value) VALUES('insight_daily_version','2')").run();
  const before = db.prepare("SELECT finding_json FROM insight_daily WHERE day='2026-12-23'").get().finding_json;
  const report = insightReport(db, Date.UTC(2026, 11, 25, 12));
  assert.equal(db.prepare("SELECT finding_json FROM insight_daily WHERE day='2026-12-23'").get().finding_json, before);
  assert.equal(report.findings.find((f) => f.id === "R1")?.legacy, true);
  db.close();
});
