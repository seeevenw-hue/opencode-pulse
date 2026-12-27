import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import http from "node:http";
import { createServerPlugin } from "../src/server/index.mjs";

const panelSource = fs.readFileSync(new URL("../gui/panel.js", import.meta.url), "utf8");
const url = "http://127.0.0.1:14711/";
const tick = () => new Promise((resolve) => setImmediate(resolve));
async function freePort() {
  const listener = http.createServer();
  await new Promise((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", resolve);
  });
  const port = listener.address().port;
  await new Promise((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  return port;
}

function panelHarness({ legacyWebApis = false, configureServices, missingSystem = false } = {}) {
  const state = { current: "fixture-local", sameMachine: true, live: true,
    diagnostics: { ownership: { state: "owned" }, dashboardUrl: url }, calls: [], opened: [] };
  const signals = [];
  let panel;
  const signal = () => {
    const callbacks = [];
    const value = { Connect: (fn) => callbacks.push(fn), Fire: () => callbacks.forEach((fn) => fn()), Version: () => 1 };
    signals.push(value);
    return value;
  };
  const changed = signal();
  const disposing = signal();
  const serverService = { IsLive: () => state.live, RpcAsync: async (_id, method, _input, options) => {
      state.calls.push({ method, options });
      if (state.pending) return state.pending(method);
      return { ok: true, json: method === "health" ? { ok: true } : state.diagnostics };
    } };
  const services = {
    Server: legacyWebApis ? { RpcAsync: serverService.RpcAsync } : serverService,
    Servers: { Current: () => state.current, ...(legacyWebApis ? {} : { Endpoint: () => ({ sameMachine: state.sameMachine }) }), Changed: changed },
    System: legacyWebApis ? {} : { OpenExternal: (value) => {
      if (state.openError) throw new Error(state.openError);
      state.opened.push(value);
    } },
  };
  configureServices?.(services);
  const ui = Object.fromEntries(["row", "col", "text", "button"].map((type) => [type, (...args) => ({ type, args })]));
  const context = { module: { exports: null }, require: (id) => id === "@opencode/ui" ? ui : { defineWindow: (fn) => fn } };
  vm.runInNewContext(panelSource, context);
  context.module.exports({ GetService: (name) => {
    if (missingSystem && name === "System") throw new Error("System service unavailable");
    return services[name];
  }, CreateSignal: signal,
    AddPanel: (value) => { panel = value; return { Withdraw() {} }; }, Disposing: disposing });
  const render = () => panel.render({ Memo: (_key, _version, fn) => fn() });
  const button = (text) => {
    const walk = (node) => {
      if (!node || typeof node !== "object") return null;
      if (node.type === "button" && node.args[0].text === text) return node.args[0];
      for (const value of Object.values(node)) {
        const found = Array.isArray(value) ? value.map(walk).find(Boolean) : walk(value);
        if (found) return found;
      }
      return null;
    };
    return walk(render());
  };
  return { state, button, changed, disposing };
}

test("A01.3 GUI refresh targets the selected server and Web rechecks locality at click time", async () => {
  const h = panelHarness();
  await tick();
  assert.equal(h.state.calls.length, 2);
  assert.ok(h.state.calls.every((call) => call.options.server === "fixture-local"));
  const web = h.button("Web");
  assert.equal(web.disabled, false);
  web.onPress();
  assert.deepEqual(h.state.opened, [url]);
  h.state.sameMachine = false;
  web.onPress();
  assert.equal(h.button("Web").disabled, true);
  assert.equal(h.state.opened.length, 1);
  h.state.sameMachine = true;
  h.state.live = false;
  web.onPress();
  assert.equal(h.state.opened.length, 1);
  h.state.live = true;
  h.state.current = "fixture-other";
  web.onPress();
  assert.equal(h.state.opened.length, 1);
  h.button("Refresh").onPress();
  assert.equal(h.button("Web").disabled, true);
  await tick();
  assert.equal(h.state.calls.at(-1).options.server, "fixture-other");
  h.disposing.Fire();
  h.button("Web").onPress();
  assert.equal(h.state.opened.length, 1);
});

test("A01.3 legacy GUI mocks still render and Refresh when optional Web APIs are absent", async () => {
  const h = panelHarness({ legacyWebApis: true });
  await tick();
  assert.equal(h.button("Refresh").disabled, undefined);
  assert.equal(h.button("Web").disabled, true);
  h.button("Web").onPress();
  assert.equal(h.state.opened.length, 0);
  h.button("Refresh").onPress();
  await tick();
  assert.equal(h.state.calls.length, 4);
  assert.equal(h.button("Web").disabled, true);
});

test("A01.3 Web fails closed individually for missing or invalid liveness, locality and opener support", async () => {
  const cases = [
    (services) => { delete services.Server.IsLive; },
    (services) => { services.Server.IsLive = "not callable"; },
    (services) => { services.Server.IsLive = () => undefined; },
    (services) => { services.Server.IsLive = () => "true"; },
    (services) => { services.Server.IsLive = () => { throw new Error("liveness unavailable"); }; },
    (services) => { delete services.Servers.Endpoint; },
    (services) => { services.Servers.Endpoint = "not callable"; },
    (services) => { services.Servers.Endpoint = () => null; },
    (services) => { services.Servers.Endpoint = () => ({}); },
    (services) => { services.Servers.Endpoint = () => ({ sameMachine: "true" }); },
    (services) => { services.Servers.Endpoint = () => { throw new Error("endpoint unavailable"); }; },
    (services) => { services.System = null; },
    (services) => { delete services.System.OpenExternal; },
    (services) => { services.System.OpenExternal = "not callable"; },
  ];
  for (const configureServices of cases) {
    const h = panelHarness({ configureServices });
    await tick();
    assert.equal(h.button("Web").disabled, true, String(configureServices));
    assert.doesNotThrow(() => h.button("Web").onPress());
    h.button("Refresh").onPress();
    await tick();
    assert.equal(h.state.calls.length, 4);
    assert.equal(h.button("Web").disabled, true);
    assert.equal(h.state.opened.length, 0);
  }
  const h = panelHarness({ missingSystem: true });
  await tick();
  assert.equal(h.button("Web").disabled, true);
  h.button("Refresh").onPress();
  await tick();
  assert.equal(h.state.calls.length, 4);
  assert.equal(h.state.opened.length, 0);
});

test("A01.3 GUI rejects unowned, absent and malformed dashboard targets", async () => {
  const h = panelHarness();
  await tick();
  for (const target of [null, "https://example.test/", "http://127.0.0.1:14711/evil", "http://127.0.0.1:0/", "http://127.0.0.1:65536/", "http://user@127.0.0.1:14711/", "http://127.0.0.1:14711/?x=1"]) {
    h.state.diagnostics = { ownership: { state: "owned" }, dashboardUrl: target };
    h.button("Refresh").onPress();
    await tick();
    assert.equal(h.button("Web").disabled, true, String(target));
    h.button("Web").onPress();
  }
  h.state.diagnostics = { ownership: { state: "conflict" }, dashboardUrl: url };
  h.button("Refresh").onPress();
  await tick();
  h.button("Web").onPress();
  assert.equal(h.state.opened.length, 0);
});

test("A01.3 GUI discards stale Refresh results after a server switch", async () => {
  const h = panelHarness();
  await tick();
  const pending = [];
  h.state.pending = () => new Promise((resolve) => pending.push(resolve));
  h.button("Refresh").onPress();
  h.state.current = "fixture-remote";
  h.state.sameMachine = false;
  h.state.pending = null;
  h.changed.Fire();
  await tick();
  pending.forEach((resolve) => resolve({ ok: true, json: h.state.diagnostics }));
  await tick();
  assert.equal(h.button("Web").disabled, true);
  h.button("Web").onPress();
  assert.equal(h.state.opened.length, 0);
});

test("A01.3 GUI fails closed on RPC, health and browser-opening errors and recovers on Refresh", async () => {
  const h = panelHarness();
  await tick();
  h.state.pending = async () => ({ ok: false, error: "fictional RPC failure" });
  h.button("Refresh").onPress();
  await tick();
  assert.equal(h.button("Web").disabled, true);
  h.state.pending = async (method) => ({ ok: true, json: method === "health" ? { ok: false } : h.state.diagnostics });
  h.button("Refresh").onPress();
  await tick();
  assert.equal(h.button("Web").disabled, true);
  h.state.pending = null;
  h.button("Refresh").onPress();
  await tick();
  h.state.openError = "fictional browser failure";
  assert.doesNotThrow(() => h.button("Web").onPress());
  assert.equal(h.button("Web").disabled, true);
  h.state.openError = null;
  h.button("Refresh").onPress();
  await tick();
  h.button("Web").onPress();
  assert.deepEqual(h.state.opened, [url]);
});

test("A01.3 diagnostics never advertises another listener when its dashboard bind fails", async () => {
  const port = await freePort();
  const fixtureUrl = `http://127.0.0.1:${port}/`;
  const listener = http.createServer((_req, res) => res.end("fictional unrelated listener"));
  await new Promise((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(port, "127.0.0.1", resolve);
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-wp01-bind-"));
  let cleanup;
  let handlers;
  try {
    cleanup = await createServerPlugin().setup({
      options: { dataDir: dir, sourceDb: path.join(dir, "fictional-missing.db"), port,
        projectInsights: false, webDashboard: true },
      rpc: { register: async (_definition, value) => { handlers = value; return { dispose() {} }; } },
    });
    const report = await handlers.diagnosticsReport();
    assert.equal(report.dashboardUrl, null);
    assert.ok(report.startupCapabilities.some((item) => item.id === "web.dashboard" && item.state === "error"));
    assert.equal(await (await fetch(fixtureUrl)).text(), "fictional unrelated listener");
  } finally {
    await cleanup?.();
    await new Promise((resolve) => listener.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("A01.3 diagnostics advertises only its successfully listening dashboard and clears it on disposal", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-wp01-entry-"));
  const port = await freePort();
  let cleanup;
  let handlers;
  const plugin = createServerPlugin();
  const options = { dataDir: dir, sourceDb: path.join(dir, "fictional-missing.db"), port, projectInsights: false };
  const rpc = { register: async (_definition, value) => { handlers = value; return { dispose() {} }; } };
  try {
    cleanup = await plugin.setup({ options, rpc });
    assert.equal((await handlers.diagnosticsReport()).dashboardUrl, null);
    await cleanup();
    cleanup = await plugin.setup({ options: { ...options, webDashboard: true }, rpc });
    const report = await handlers.diagnosticsReport();
    assert.equal(report.ownership.state, "owned");
    const fixtureUrl = `http://127.0.0.1:${port}/`;
    assert.equal(report.dashboardUrl, fixtureUrl);
    const response = await fetch(fixtureUrl);
    assert.equal(response.status, 200);
    await cleanup();
    assert.equal((await handlers.diagnosticsReport()).dashboardUrl, null);
  } finally {
    await cleanup?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
