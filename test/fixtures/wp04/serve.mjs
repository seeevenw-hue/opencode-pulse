// Synthetic, isolated acceptance server. Never starts sync or scans user repositories.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRuntime } from '../../../src/server/runtime.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-wp04-browser-'));
fs.writeFileSync(path.join(dir, 'opencode.json'), JSON.stringify({ mcp: { servers: { docs: { type: 'local' } } } }));
const runtime = createRuntime({ dbFile: path.join(dir, 'usage.db'), sourceDb: path.join(dir, 'absent.db'), configDir: dir, projectInsights: false });
const now = Date.now() - 100000;
for (let i = 0; i < 65; i++) {
  const id = `session-${String(i).padStart(2, '0')}`;
  runtime.db.prepare('INSERT INTO sessions (id,title,agent,model,updated_at) VALUES (?,?,?,?,?)').run(id, i === 64 ? 'low-cost failure' : `session ${i}`, 'main', 'fixture/model', now + i * 100);
  runtime.db.prepare('INSERT INTO steps (id,session_id,kind,ts,cost,input,cache_read,finish) VALUES (?,?,?,?,?,?,?,?)').run(`step-${i}`, id, 'assistant', now + i * 100, i === 64 ? .001 : i + 1, 10, 5, i === 64 ? 'error' : 'stop');
}
for (let i = 0; i < 181; i++) {
  runtime.db.prepare('INSERT INTO tool_calls (session_id,call_id,ts,tool,status,metadata) VALUES (?,?,?,?,?,?)').run('session-00', `tool-${String(i).padStart(3,'0')}`, now + i, i === 180 ? 'docs_direct' : 'execute', 'completed', i === 179 ? JSON.stringify({ codemode_calls: Array.from({length:309}, (_,n) => ({server:'docs',tool:`search_${n}`})) }) : null);
}
const server = http.createServer(async (req, res) => {
  // Test-only transport exposes the actual runtime RPC handlers, not a substitute implementation.
  if (req.url.startsWith('/fixture/rpc?')) {
    const p = new URL(req.url, 'http://localhost').searchParams;
    try { const result = await runtime.rpc[p.get('method')](JSON.parse(p.get('input'))); res.writeHead(200, {'content-type':'application/json'}); res.end(JSON.stringify(result)); }
    catch (e) { res.writeHead(400, {'content-type':'application/json'}); res.end(JSON.stringify({error:e.message})); }
    return;
  }
  await runtime.dashboard.handle(req,res);
});
server.listen(14714, '127.0.0.1', () => console.log(JSON.stringify({pid:process.pid, port:14714, dir, sessions:65, tools:181, metadata:309})));
process.on('SIGTERM', async () => { await runtime.close(); server.closeAllConnections(); server.close(() => process.exit(0)); });
