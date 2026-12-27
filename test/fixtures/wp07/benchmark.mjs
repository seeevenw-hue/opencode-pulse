import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { openUsageDb } from '../../../src/monitor/sync.mjs';
import { createDashboard } from '../../../src/monitor/dashboard.mjs';

const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || '.', 'pulse-wp07-bench-'));
fs.writeFileSync(path.join(dir, 'opencode.json'), '{}');
const dbFile = path.join(dir, 'usage.db');
const db = openUsageDb(dbFile);
const now = Date.now();
db.exec('BEGIN');
const session = db.prepare('INSERT INTO sessions(id,title,agent,model,created_at,updated_at) VALUES(?,?,?,?,?,?)');
for (let i = 0; i < 100; i++) session.run(`s${i}`, `fixture ${i}`, 'main', 'm', now - 60000, now - 1000);
const step = db.prepare('INSERT INTO steps(id,session_id,kind,ts,cost,input,cache_read,finish) VALUES(?,?,?,?,?,?,?,?)');
for (let i = 0; i < 30000; i++) step.run(`step${i}`, `s${i % 100}`, 'assistant', now - 10000, .01, 100, 400, 'stop');
const tool = db.prepare('INSERT INTO tool_calls(session_id,call_id,ts,tool,status) VALUES(?,?,?,?,?)');
for (let i = 0; i < 26000; i++) tool.run(`s${i % 100}`, `call${i}`, now - 10000, 'read', 'completed');
db.exec('COMMIT');
let sql = 0;
const counted = new Proxy(db, { get(target, key) { if (key === 'prepare') return (...args) => { sql++; return target.prepare(...args); }; const value = target[key]; return typeof value === 'function' ? value.bind(target) : value; } });
const dashboard = createDashboard({ db: counted, dbFile, sourceDb: path.join(dir, 'absent.db'), configDir: dir, projectInsights: false });
async function request() {
  let body;
  await dashboard.handle({ url: '/api/overview?range=7d', method: 'GET', headers: { host: '127.0.0.1:14711' }, socket: { localPort: 14711, remoteAddress: '127.0.0.1' } }, { writeHead() {}, end(value) { body = JSON.parse(value); } });
  if (body.error) throw new Error(body.error);
  return body;
}
await request();
const samples = [];
for (let i = 0; i < 60; i++) {
  const start = performance.now(), cpu = process.cpuUsage(), before = sql;
  const body = await request();
  samples.push({ ms: performance.now() - start, cpu: process.cpuUsage(cpu), sql: sql - before, kpis: body.overview.kpis });
}
const output = { environment: { node: process.version, platform: os.platform(), arch: os.arch(), cpu: os.cpus()[0].model }, fixture: { steps: 30000, tools: 26000, sessions: 100 }, samples };
const file = process.argv[2];
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, JSON.stringify(output, null, 2));
console.log(JSON.stringify({ file, p95: samples.map(x => x.ms).sort((a,b) => a-b)[56], sql: samples.reduce((n,x) => n+x.sql,0) }));
db.close();
