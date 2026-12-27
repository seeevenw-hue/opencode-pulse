import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRuntime } from "../src/server/runtime.mjs";
import { createSidecar } from "../src/sidecar/index.mjs";

const args = new Map(process.argv.slice(2).map((value, index, all) => value.startsWith("--") ? [value, all[index + 1]] : null).filter(Boolean));
const minutes = Number(args.get("--minutes") || 1);
const clients = Number(args.get("--clients") || 3);
const intervalMs = Number(args.get("--interval-ms") || 5000);
const durationMs = Math.max(100, minutes * 60_000);
const outDir = path.resolve(args.get("--out") || fs.mkdtempSync(path.join(os.tmpdir(), "pulse-wp08-evidence-")));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-wp08-soak-"));
const runtime = createRuntime({ dbFile: path.join(dir, "usage.db"), sourceDb: path.join(dir, "absent.db"), configDir: dir, projectInsights: false });
const sidecar = createSidecar({ host: "127.0.0.1", port: Number(args.get("--port") || 0), health: () => runtime.diagnostics.health(), dashboard: runtime.dashboard });
const status = await sidecar.start();
const base = `http://${status.host}:${status.port}`;
const started = Date.now();
const samples = [];
const failures = [];
let requests = 0;
let active = 0;
function get(pathname) {
  return new Promise((resolve, reject) => {
    const req = http.get(`${base}${pathname}`, { headers: { host: `127.0.0.1:${status.port}` } }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { body += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    req.on("error", reject);
  });
}
async function clientLoop(id) {
  while (Date.now() - started < durationMs) {
    active++;
    const t = Date.now();
    try {
      const response = await get("/api/overview?range=7d");
      requests++;
      if (response.status !== 200) failures.push({ id, type: "http", status: response.status });
      else JSON.parse(response.body);
      samples.push({ at: Date.now(), client: id, ms: Date.now() - t, rss: process.memoryUsage().rss, active });
    } catch (error) { failures.push({ id, type: "error", message: String(error.message || error) }); }
    finally { active--; }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}
await Promise.all(Array.from({ length: clients }, (_, id) => clientLoop(id)));
await sidecar.stop();
await runtime.close();
const rss = samples.map((sample) => sample.rss);
const result = {
  environment: { node: process.version, platform: os.platform(), arch: os.arch(), cpu: os.cpus()[0]?.model },
  durationMs, clients, intervalMs, requests, failures,
  samples: { count: samples.length, firstRss: rss[0] || null, lastRss: rss.at(-1) || null, maxRss: rss.length ? Math.max(...rss) : null, maxActive: samples.length ? Math.max(...samples.map((sample) => sample.active)) : 0 },
  url: base,
};
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, "soak-smoke.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result));
if (failures.length) process.exitCode = 1;
