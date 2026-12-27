import assert from "node:assert/strict";
import test from "node:test";
import { page } from "../src/core/contracts.mjs";
import { validateQuery } from "../src/server/rpc.mjs";
import { createSidecar } from "../src/sidecar/index.mjs";
import { createDashboard } from "../src/monitor/dashboard.mjs";
import { openUsageDb } from "../src/monitor/sync.mjs";
import { pulseRpcDefinition } from "../src/server/rpc.mjs";
import { discoverPaths } from "../src/adapters/paths.mjs";
import { createServerPlugin } from "../src/server/index.mjs";
import { createRuntime } from "../src/server/runtime.mjs";
import { migrateDerivedStore } from "../src/core/migrations.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import vm from "node:vm";

test("query validation clamps server pagination", () => {
  assert.deepEqual(validateQuery({ page: 0, pageSize: 999, toolPage: "2" }), { range: "7d", page: 1, pageSize: 200, toolPage: 2 });
  assert.deepEqual(page([1, 2, 3], { page: 2, pageSize: 2 }), { items: [3], page: 2, pageSize: 2, total: 3, pages: 2 });
});

test("path discovery prefers explicit candidates and reports missing resources", () => {
  const result = discoverPaths({ sourceDb: "/missing/pulse.db", configDir: "/missing/config" }, {}, "linux", "/tmp");
  assert.equal(result.sourceDb, null);
  assert.equal(result.capabilities[0].state, "missing");
});

test("Windows discovery supplies missing environment defaults", () => {
  const result = discoverPaths({}, {}, "win32", "/tmp/pulse-home");
  assert.match(result.candidates.sourceDb[0], /AppData\/Local\/opencode\/opencode.db$/);
});

test("GUI manifest matches the installed SDK schema", () => {
  const manifestText = fs.readFileSync(new URL("../gui/plugin.toml", import.meta.url), "utf8");
  const sdkSchema = JSON.parse(fs.readFileSync(new URL("../node_modules/@opencode/plugin/gui-experimental/plugin.schema.json", import.meta.url), "utf8"));
  const fields = Object.fromEntries(manifestText.split(/\r?\n/).filter(Boolean).map((line) => {
    const match = line.match(/^([a-z]+)\s*=\s*(.+)$/);
    assert.ok(match, `invalid manifest line: ${line}`);
    return [match[1], JSON.parse(match[2])];
  }));

  for (const required of sdkSchema.required) assert.ok(required in fields, `missing ${required}`);
  for (const [key, value] of Object.entries(fields)) {
    const property = sdkSchema.properties[key];
    assert.ok(property, `unknown manifest field ${key}`);
    const actualType = Array.isArray(value) ? "array" : typeof value;
    assert.equal(actualType, property.type, `invalid type for ${key}`);
    if (property.pattern) assert.match(value, new RegExp(property.pattern));
    if (key === "capabilities") {
      assert.ok(value.every((capability) => property.items.enum.includes(capability)));
    }
  }
  assert.equal(fs.existsSync(new URL(`../gui/${fields.entry}`, import.meta.url)), true);
});

test("GUI panel registers, refreshes RPC diagnostics, and renders SDK nodes", async () => {
  const panelSource = fs.readFileSync(new URL("../gui/panel.js", import.meta.url), "utf8");
  const nodes = [];
  const ui = Object.fromEntries(["col", "row", "text", "button"].map((type) => [type, (props, children) => {
    const node = { type, props, children };
    nodes.push(node);
    return node;
  }]));
  const rpcCalls = [];
  const currentServer = { value: "local" };
  let panel;
  let withdrawn = false;
  const signal = () => ({
    version: 0,
    Connect(callback) { this.callback = callback; return { Disconnect: () => { this.disconnected = true; } }; },
    Fire() { this.version++; },
    Version() { return this.version; },
  });
  const services = {
    Server: { RpcAsync: async (id, method, input, options) => {
      rpcCalls.push({ id, method, input, options });
      return method === "health"
        ? { ok: true, status: 200, json: { ok: true } }
        : { ok: true, status: 200, json: { capabilities: [{ id: "history.sqlite", state: "ready", message: "Database available" }] } };
    } },
    Servers: { Current: () => currentServer.value, Changed: signal() },
  };
  const context = {
    GetService: (name) => services[name],
    CreateSignal: signal,
    AddPanel: (definition) => { panel = definition; return { Withdraw: () => { withdrawn = true; } }; },
    Disposing: signal(),
  };
  const plugin = { defineWindow: (setup) => ({ setup }) };
  const module = { exports: null };
  vm.runInNewContext(panelSource, {
    module,
    require: (name) => name === "@opencode/plugin" ? plugin : name === "@opencode/ui" ? ui : undefined,
    Promise,
    String,
  });

  module.exports.setup(context);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(panel.id, "status");
  assert.deepEqual(rpcCalls.map((call) => call.method), ["health", "diagnosticsReport"]);
  assert.ok(rpcCalls.every((call) => call.options.server === "local"));
  const rendered = panel.render({ Memo: (_key, _version, build) => build() }, {});
  assert.equal(rendered.type, "col");
  assert.ok(nodes.some((node) => node.type === "text" && node.props === "history.sqlite"));
  assert.ok(nodes.some((node) => node.type === "text" && node.props === "Database available"));
  context.Disposing.callback();
  assert.equal(withdrawn, true);
});

test("invalid sidecar host preserves diagnostic RPC and runtime failure remains observable", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-degraded-"));
  let handlers;
  const rpc = { register: async (_definition, value) => { handlers = value; return { dispose: async () => {} }; } };
  try {
    let cleanup = await createServerPlugin().setup({
      options: { dataDir: dir, sourceDb: path.join(dir, "missing.db"), projectInsights: false, webDashboard: true, host: "0.0.0.0" }, rpc,
    });
    assert.equal((await handlers.diagnosticsReport()).startupCapabilities.at(-1).id, "web.dashboard");
    await cleanup();
    cleanup = await createServerPlugin().setup({ options: { dbFile: dir }, rpc });
    assert.equal((await handlers.health()).ok, false);
    assert.equal((await handlers.overview({})).available, false);
    await cleanup();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("RPC health reflects the dashboard sync failure and explicit source", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-health-"));
  const runtime = createRuntime({ dataDir: dir, sourceDb: path.join(dir, "missing.db"), projectInsights: false });
  try {
    runtime.start();
    const health = await runtime.rpc.health();
    assert.equal(health.ok, false);
    assert.match(health.lastError.message, /missing.db/);
    assert.deepEqual(health, runtime.dashboard.health());
  } finally {
    await runtime.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("setup failure disposes registrations and cleanup is idempotent", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-cleanup-"));
  let disposed = 0;
  let stopped = 0;
  try {
    const plugin = createServerPlugin({ onStop: () => { stopped++; } });
    await assert.rejects(plugin.setup({
      options: { dataDir: dir, sourceDb: path.join(dir, "missing.db"), projectInsights: false },
      rpc: { register: async () => ({ dispose: async () => { disposed++; } }) },
      command: { transform: async () => { throw new Error("command registration failed"); } },
    }), /command registration failed/);
    assert.equal(disposed, 1);
    assert.equal(stopped, 1);
    const cleanup = await plugin.setup({ options: { dataDir: dir, sourceDb: path.join(dir, "missing.db"), projectInsights: false } });
    await Promise.all([cleanup(), cleanup()]);
    assert.equal(stopped, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("setup preserves its original error when disposal fails and runs onStop", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-errors-"));
  const original = new Error("registration failed");
  let stopped = false;
  try {
    await assert.rejects(createServerPlugin({ onStop: () => { stopped = true; } }).setup({
      options: { dataDir: dir, sourceDb: path.join(dir, "missing.db"), projectInsights: false },
      rpc: { register: async () => ({ dispose: async () => { throw new Error("dispose failed"); } }) },
      command: { transform: async () => { throw original; } },
    }), (error) => error instanceof AggregateError && error.cause === original && error.errors[0] === original);
    assert.equal(stopped, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("sidecar is loopback-only and has idempotent lifecycle", async () => {
  assert.throws(() => createSidecar({ host: "0.0.0.0" }), /loopback/);
  const sidecar = createSidecar({ port: 0 });
  const started = await sidecar.start();
  assert.equal(started.running, true);
  await sidecar.start();
  await sidecar.stop();
  assert.equal(sidecar.status().running, false);
});

test("packaged dashboard serves its UI and API through the sidecar", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-dashboard-"));
  const sourceDbFile = path.join(dir, "synthetic-opencode.db");
  const sourceDb = new DatabaseSync(sourceDbFile);
  sourceDb.exec(`
    CREATE TABLE session_message (
      id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL,
      data TEXT, time_created INTEGER NOT NULL
    );
    CREATE TABLE session_part (
      session_id TEXT NOT NULL, message_id TEXT NOT NULL, ordinal INTEGER NOT NULL,
      type TEXT NOT NULL, data TEXT, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL
    );
    CREATE TABLE session_v2 (
      id TEXT PRIMARY KEY, parent_id TEXT, project_id TEXT, agent TEXT, model TEXT,
      cost REAL, tokens_input INTEGER, tokens_output INTEGER, tokens_cache_read INTEGER,
      tokens_cache_write INTEGER, time_created INTEGER, time_updated INTEGER, title TEXT,
      time_idle INTEGER, idle_outcome TEXT, time_busy INTEGER, time_suspended INTEGER
    );
    CREATE TABLE project (
      id TEXT PRIMARY KEY, worktree TEXT, vcs TEXT, name TEXT,
      time_created INTEGER, time_updated INTEGER, time_initialized INTEGER,
      time_active INTEGER, time_archived INTEGER
    );
  `);
  sourceDb.close();
  const db = openUsageDb(path.join(dir, "usage.db"));
  const dashboard = createDashboard({ db, dbFile: path.join(dir, "usage.db"), sourceDb: sourceDbFile, projectInsights: false });
  const sidecar = createSidecar({ port: 0, dashboard });
  try {
    const { port } = await sidecar.start();
    const pageResponse = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(pageResponse.status, 200);
    assert.match(await pageResponse.text(), /OpenCode Pulse/);
    const healthResponse = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(healthResponse.status, 200);
    assert.equal((await healthResponse.json()).ok, true);
  } finally {
    await sidecar.stop();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("derived store migration is versioned and creates a backup", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-migration-"));
  const file = path.join(dir, "usage.db");
  const db = new DatabaseSync(file);
  const result = migrateDerivedStore(db, file);
  assert.equal(result.to, 1);
  assert.equal(fs.existsSync(`${file}.v0.bak`), true);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("server setup returns an idempotent cleanup without a host", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-plugin-"));
  const plugin = createServerPlugin();
  const registrations = [];
  let rpcDefinition;
  const cleanup = await plugin.setup({ options: { dataDir: dir }, command: {
    transform: async (callback) => callback({ add: (definition) => registrations.push(definition) }),
  }, rpc: { register: async (definition, handlers) => {
    rpcDefinition = definition;
    assert.equal(typeof handlers.overview, "function");
    return { dispose() {} };
  } } });
  assert.equal(plugin.id, "opencode-pulse");
  assert.equal(registrations.length, 1);
  assert.equal(rpcDefinition.id, pulseRpcDefinition.id);
  await cleanup();
  await cleanup();
  fs.rmSync(dir, { recursive: true, force: true });
});
