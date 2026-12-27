import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createServerPlugin } from "../src/server/index.mjs";
import { createDashboard } from "../src/monitor/dashboard.mjs";
import { openUsageDb } from "../src/monitor/sync.mjs";
import { createSidecar } from "../src/sidecar/index.mjs";

function tempDir(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }
async function rawRequest(port, pathname, headers = {}, method = "GET", body = "") {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: "127.0.0.1", port, path: pathname, method, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
    });
    request.on("error", reject);
    if (body) request.write(body);
    request.end();
  });
}

test("A01.2 same-key locations share ownership until the last cleanup", async () => {
  const dir = tempDir("pulse-wp01-owner-");
  const options = { dataDir: dir, sourceDb: path.join(dir, "missing.db") };
  let first;
  let second;
  try {
    const plugin = createServerPlugin();
    first = await plugin.setup({ options, rpc: { register: async (_definition, handlers) => ({ handlers, dispose() {} }) } });
    const firstReport = await (await plugin.setup({ options, rpc: { register: async (_definition, handlers) => ({ handlers, dispose() {} }) } }));
    assert.equal(typeof firstReport, "function");
    second = firstReport;
    await second();
    await first();
    assert.equal(fs.existsSync(`${path.join(dir, "usage.db")}.pulse-owner.json`), false);
  } finally {
    await first?.();
    await second?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("A01.2 different ownership keys fail closed on one port", async () => {
  const firstDir = tempDir("pulse-wp01-port-a-");
  const secondDir = tempDir("pulse-wp01-port-b-");
  let first;
  try {
    first = await createServerPlugin().setup({
      options: { dataDir: firstDir, sourceDb: path.join(firstDir, "missing.db"), port: 14711 },
    });
    let report;
    const second = await createServerPlugin().setup({
      options: { dataDir: secondDir, sourceDb: path.join(secondDir, "missing.db"), port: 14711 },
      rpc: { register: async (_definition, handlers) => { report = handlers.diagnosticsReport; return { dispose() {} }; } },
    });
    assert.equal((await report()).ownership.state, "conflict");
    await second();
  } finally {
    await first?.();
    fs.rmSync(firstDir, { recursive: true, force: true });
    fs.rmSync(secondDir, { recursive: true, force: true });
  }
});

test("A01.3 command delivery awaits the supported session prompt API", async () => {
  const dir = tempDir("pulse-wp01-command-");
  let definition;
  let delivered;
  try {
    const plugin = createServerPlugin();
    const cleanup = await plugin.setup({
      options: { dataDir: dir, sourceDb: path.join(dir, "missing.db") },
      session: { prompt: async (input) => { delivered = input; return { id: "inbox-1" }; } },
      command: { transform: async (callback) => callback({ add: (value) => { definition = value; } }) },
    });
    await definition.execute({ sessionID: "session-1", delivery: "queue" });
    assert.equal(delivered.sessionID, "session-1");
    assert.equal(delivered.delivery, "queue");
    assert.match(delivered.text, /OpenCode Pulse/);
    await cleanup();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("A01.4 sidecar rejects unsafe request metadata and malformed paths", async () => {
  const dir = tempDir("pulse-wp01-http-");
  const dbFile = path.join(dir, "usage.db");
  const db = openUsageDb(dbFile);
  const dashboard = createDashboard({ db, dbFile, projectInsights: false });
  const sidecar = createSidecar({ port: 0, dashboard });
  try {
    const { port } = await sidecar.start();
    const wrongHost = await rawRequest(port, "/api/health", { Host: `127.0.0.1:${port + 1}` });
    assert.equal(wrongHost.status, 403);
    const wrongOrigin = await rawRequest(port, "/api/health", { Origin: `http://127.0.0.1:${port + 1}` });
    assert.equal(wrongOrigin.status, 403);
    const wrongType = await rawRequest(port, "/api/projects/scan", { "Content-Type": "text/plain" }, "POST", "{}");
    assert.equal(wrongType.status, 415);
    const malformed = await rawRequest(port, "/%E0%A4%A");
    assert.equal(malformed.status, 400);
    const valid = await rawRequest(port, "/api/health", { Origin: `http://127.0.0.1:${port}` });
    assert.equal(valid.status, 200);
  } finally {
    await sidecar.stop();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
