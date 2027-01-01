import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { configDocumentation } from "../src/monitor/config-doc.mjs";
import { readConfigDetailed } from "../src/adapters/config.mjs";
import { buildStrategy } from "../src/monitor/strategy.mjs";

function write(file, contents) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
}

test("config adapter reads JSONC layers, preserves false, and reports invalid files", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-wp03-config-"));
  const project = path.join(dir, "project");
  write(path.join(dir, "opencode.jsonc"), `{
    // global provider
    "model": "global/model",
    "compaction": { "auto": false },
    "providers": { "global": { "models": { "one": {} } } },
    "mcp": { "servers": { "safe": { "type": "local" } } }
  }`);
  write(path.join(project, "opencode.json"), JSON.stringify({
    model: "project/model",
    providers: { project: { models: { two: {} } } },
  }));
  const details = readConfigDetailed({ configDir: dir, projectDir: project });
  assert.equal(details.config.model, "project/model");
  assert.equal(details.config.compaction.auto, false);
  assert.deepEqual(Object.keys(details.config.providers).sort(), ["global", "project"]);
  assert.equal(details.errors.length, 0);

  fs.writeFileSync(path.join(project, "opencode.json"), "{ invalid");
  const invalid = readConfigDetailed({ configDir: dir, projectDir: project });
  assert.equal(invalid.errors.length, 1);
  assert.equal(invalid.errors[0].scope, "project");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("configuration documentation records sources and redacts URL credentials/query values", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-wp03-doc-"));
  write(path.join(dir, "opencode.json"), JSON.stringify({
    providers: {
      acme: { settings: { baseURL: "https://user:password@example.test/v1?token=SECRET_QUERY" } },
    },
    compaction: { auto: false, keep: { tokens: 8000 } },
    plugins: ["plugin-arbitrary-string"],
  }));
  const doc = configDocumentation(dir);
  const serialized = JSON.stringify(doc);
  assert.equal(serialized.includes("password"), false);
  assert.equal(serialized.includes("SECRET_QUERY"), false);
  assert.equal(serialized.includes("plugin-arbitrary-string"), true);
  assert.equal(doc.configured.every((item) => item.defaultSource), true);
  assert.equal(doc.configured.find((item) => item.key === "compaction.auto").current, false);
  assert.equal(doc.configured.find((item) => item.key === "compaction.keep.tokens").current, 8000);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("strategy consumes the explicit config directory used by the runtime", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-wp03-strategy-"));
  write(path.join(dir, "opencode.json"), JSON.stringify({
    model: "local/model",
    agents: { explore: { model: "local/cheap", mode: "subagent" } },
  }));
  const fakeDb = { prepare() { return { all() { return []; }, get() { return { c: 0 }; } }; } };
  const strategy = buildStrategy(fakeDb, { configDir: dir });
  assert.equal(strategy.config.roles.find((role) => role.agent === "explore").model, "local/cheap");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("configuration documentation distinguishes missing scalars, empty group payloads and invalid layers", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-wp06-config-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "opencode.json");
  write(file, JSON.stringify({ agents: {}, experimental: { fixture: false }, compaction: { auto: false } }));
  const doc = configDocumentation(dir);
  const item = (key) => doc.configured.find((entry) => entry.key === key);
  assert.deepEqual([item("model").configured, item("model").current], [false, null]);
  assert.deepEqual([item("agents.*").configured, item("agents.*").current], [true, []]);
  assert.deepEqual(item("experimental.*").current, ["fixture"]);
  assert.equal(item("compaction.auto").current, false);
  assert.match(item("compaction.buffer").defaultValue, /未声明/);
  write(file, '{"fixture": INVALID_FIXTURE}');
  const invalid = configDocumentation(dir);
  assert.equal(invalid.layers[0].state, "invalid");
  assert.equal(invalid.errors[0].scope, "global");
});
