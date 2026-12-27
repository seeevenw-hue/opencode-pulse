// CP07 synthetic preview: no collection, production database or repository scans.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRuntime } from '../../../src/server/runtime.mjs';

const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || '.', 'pulse-wp07-'));
fs.writeFileSync(path.join(dir, 'opencode.json'), '{}');
const runtime = createRuntime({ dbFile: path.join(dir, 'usage.db'), sourceDb: path.join(dir, 'absent.db'), configDir: dir, projectInsights: false });
const now = Date.now() - 60000;
for (let i = 0; i < 12; i++) {
  const id = `wp07-session-${i}`;
  runtime.db.prepare('INSERT INTO sessions (id,title,agent,model,updated_at) VALUES (?,?,?,?,?)').run(id, `隔离演示会话 ${i + 1}`, 'main', 'fixture/model', now + i);
  runtime.db.prepare('INSERT INTO steps (id,session_id,kind,ts,cost,input,cache_read,finish) VALUES (?,?,?,?,?,?,?,?)').run(`wp07-step-${i}`, id, 'assistant', now + i, .02 * (i + 1), 100, 400, 'stop');
}
const server = http.createServer((req, res) => runtime.dashboard.handle(req, res));
server.listen(14711, '127.0.0.1', () => console.log('WP07 CP07 synthetic preview http://127.0.0.1:14711 (no sync/scans)'));
process.on('SIGTERM', async () => { await runtime.close(); server.closeAllConnections(); server.close(() => process.exit(0)); });
