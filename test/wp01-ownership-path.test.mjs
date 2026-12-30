import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createServerPlugin } from "../src/server/index.mjs";

function tempDir(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }

test("ownership lock follows resolved data paths, not process cwd", async () => {
  const base = tempDir("pulse-wp01-paths-");
  const dataDir = path.join(base, "data");
  const cwdDir = path.join(base, "cwd");
  const configHome = path.join(base, "config");
  fs.mkdirSync(cwdDir, { recursive: true });
  fs.mkdirSync(path.join(configHome, "opencode"), { recursive: true });
  const saved = {
    cwd: process.cwd(),
    HOME: process.env.HOME,
    XDG_DATA_HOME: process.env.XDG_DATA_HOME,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    PULSE_DATA_DIR: process.env.PULSE_DATA_DIR,
    OPENCODE_DB: process.env.OPENCODE_DB,
  };
  let cleanup;
  try {
    process.chdir(cwdDir);
    process.env.HOME = base;
    process.env.XDG_DATA_HOME = path.join(base, "xdg-data");
    process.env.XDG_CONFIG_HOME = configHome;
    process.env.PULSE_DATA_DIR = dataDir;
    delete process.env.OPENCODE_DB;

    let report;
    cleanup = await createServerPlugin().setup({
      options: { projectInsights: false },
      rpc: { register: async (_definition, handlers) => { report = await handlers.diagnosticsReport(); return { dispose() {} }; } },
    });
    assert.equal(report.ownership.state, "owned");
    const lock = path.join(dataDir, "usage.db.pulse-owner.json");
    assert.equal(fs.existsSync(lock), true);
    assert.equal(fs.existsSync(path.join(cwdDir, "usage.db.pulse-owner.json")), false);
    assert.equal(fs.existsSync(path.join(dataDir, "usage.db")), true);
    const written = JSON.parse(fs.readFileSync(lock, "utf8"));
    assert.equal(written.dbFile, path.join(dataDir, "usage.db"));
    assert.equal(written.sourceDb, path.join(base, "xdg-data", "opencode", "opencode.db"));
    await cleanup();
    cleanup = null;
    assert.equal(fs.existsSync(lock), false);
  } finally {
    await cleanup?.();
    process.chdir(saved.cwd);
    for (const [name, value] of Object.entries(saved)) {
      if (name === "cwd") continue;
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("fresh ownership module evaluations in one process share one runtime and lock reference", async () => {
  const dir = tempDir("pulse-wp01-eval-");
  const options = { dataDir: dir, sourceDb: path.join(dir, "missing.db"), port: 14759 };
  const lock = path.join(dir, "usage.db.pulse-owner.json");
  let firstEval;
  let secondEval;
  try {
    const first = await import("../src/server/ownership.mjs?evaluation=first");
    const second = await import("../src/server/ownership.mjs?evaluation=second");
    let created = 0;
    const makeRuntime = () => ({ id: ++created, closed: 0, async close() { this.closed++; } });
    firstEval = first.acquireOwnership(options, makeRuntime);
    secondEval = second.acquireOwnership(options, makeRuntime);
    assert.equal(firstEval.ownership.state, "owned");
    assert.equal(secondEval.ownership.state, "owned");
    assert.equal(created, 1);
    assert.equal(firstEval.runtime, secondEval.runtime);
    assert.equal(secondEval.ownership.references, 2);
    assert.equal(fs.readdirSync(dir).filter((name) => name.endsWith(".pulse-owner.json")).length, 1);

    await firstEval.release();
    assert.equal(firstEval.runtime.closed, 0);
    assert.equal(fs.existsSync(lock), true);
    await secondEval.release();
    assert.equal(firstEval.runtime.closed, 1);
    assert.equal(fs.existsSync(lock), false);
    firstEval = null;
    secondEval = null;

    const again = first.acquireOwnership(options, makeRuntime);
    assert.equal(again.ownership.state, "owned");
    assert.equal(again.ownership.references, 1);
    await again.release();
    assert.equal(fs.existsSync(lock), false);
  } finally {
    await firstEval?.release();
    await secondEval?.release();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
