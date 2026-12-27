import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";

function jsonValue(value) {
  try { return JSON.parse(value); } catch { return {}; }
}

function count(db, table) {
  return db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count;
}

export function reconcileDerived({ derivedDb, sourceDb, repair = false, since = 0 } = {}) {
  if (!derivedDb || !sourceDb) throw new Error("--db and --source are required");
  if (!fs.existsSync(derivedDb) || !fs.existsSync(sourceDb)) throw new Error("database file not found");
  const derived = new DatabaseSync(derivedDb, repair ? {} : { readOnly: true });
  const source = new DatabaseSync(sourceDb, { readOnly: true });
  try {
    const sourceRows = source.prepare("SELECT id, session_id, type, data, time_created FROM session_message WHERE time_created >= ?").all(Number(since) || 0);
    const expected = { steps: 0, prompts: 0, cost: 0, input: 0, output: 0 };
    const stepRows = [];
    const promptRows = [];
    for (const row of sourceRows) {
      if (row.type === "user") { expected.prompts++; promptRows.push(row); continue; }
      const data = jsonValue(row.data);
      const tokens = data.tokens || {};
      expected.steps++;
      expected.cost += Number(data.cost) || 0;
      expected.input += Number(tokens.input) || 0;
      expected.output += Number(tokens.output) || 0;
      stepRows.push({ row, data, tokens });
    }
    const actual = {
      steps: 0,
      prompts: 0,
      cost: 0,
      input: 0,
      output: 0,
    };
    const mismatched = [];
    const allRows = source.prepare("SELECT id, session_id, type, data, time_created FROM session_message").all();
    const repairSteps = [];
    const repairPrompts = [];
    for (const row of allRows) {
      if (row.type === "user") { repairPrompts.push(row); continue; }
      const data = jsonValue(row.data);
      repairSteps.push({ row, data, tokens: data.tokens || {} });
    }
    for (const { row, data, tokens } of stepRows) {
      const current = derived.prepare("SELECT cost,input,output FROM steps WHERE id=?").get(row.id);
      if (!current || Math.abs(Number(current.cost || 0) - (Number(data.cost) || 0)) > 1e-8 || current.input !== (Number(tokens.input) || 0) || current.output !== (Number(tokens.output) || 0)) mismatched.push({ row, data, tokens });
      if (current) {
        actual.steps++;
        actual.cost += Number(current.cost) || 0;
        actual.input += Number(current.input) || 0;
        actual.output += Number(current.output) || 0;
      }
    }
    for (const row of promptRows) if (derived.prepare("SELECT 1 FROM prompts WHERE id=?").get(row.id)) actual.prompts++;
    const differences = {};
    for (const key of Object.keys(expected)) {
      if (key === "cost" ? Math.abs(expected[key] - actual[key]) > 1e-8 : expected[key] !== actual[key]) {
        differences[key] = { expected: expected[key], actual: actual[key] };
      }
    }
    if (repair && Object.keys(differences).length) {
      derived.exec("BEGIN");
      try {
        const upsert = derived.prepare(`
          INSERT INTO steps(id,session_id,kind,ts,agent,provider,model,variant,input,output,reasoning,cache_read,cache_write,cost,finish,error_type,error_msg,retry_count,ttft_ms,duration_ms)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET ts=excluded.ts,agent=excluded.agent,provider=excluded.provider,model=excluded.model,variant=excluded.variant,input=excluded.input,output=excluded.output,reasoning=excluded.reasoning,cache_read=excluded.cache_read,cache_write=excluded.cache_write,cost=excluded.cost,finish=excluded.finish,error_type=excluded.error_type,error_msg=excluded.error_msg,retry_count=excluded.retry_count,ttft_ms=excluded.ttft_ms,duration_ms=excluded.duration_ms
        `);
        for (const { row, data, tokens } of repairSteps) {
          const created = Number(data.time?.created) || row.time_created;
          upsert.run(row.id, row.session_id, row.type, created, data.agent || null, data.model?.providerID || null, data.model?.id || null, data.model?.variant || null,
            Number(tokens.input) || 0, Number(tokens.output) || 0, Number(tokens.reasoning) || 0, Number(tokens.cache?.read) || 0, Number(tokens.cache?.write) || 0,
            Number(data.cost) || 0, data.finish || null, data.error?.type || null, null, Number(data.retry?.attempt) || 0, null, null);
        }
        for (const row of repairPrompts) derived.prepare("INSERT OR IGNORE INTO prompts(id,session_id,ts) VALUES(?,?,?)").run(row.id, row.session_id, row.time_created);
        derived.exec("COMMIT");
      } catch (error) {
        if (derived.isTransaction) derived.exec("ROLLBACK");
        throw error;
      }
    }
    const final = repair ? { ...expected } : actual;
    return { consistent: Object.keys(differences).length === 0, repaired: repair && Object.keys(differences).length > 0, differences, source: { steps: expected.steps, prompts: expected.prompts }, derived: final };
  } finally {
    source.close();
    derived.close();
  }
}

