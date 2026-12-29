import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createServerPlugin } from "../src/server/index.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function freePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
function health(port) {
  return new Promise((resolve, reject) => {
    const request = http.get({ host: "127.0.0.1", port, path: "/api/health", agent: false }, (response) => {
      response.resume();
      response.once("end", () => resolve(response.statusCode));
    });
    request.once("error", reject);
    request.setTimeout(1000, () => request.destroy(new Error("health timeout")));
  });
}
async function waitForHealth(port, expected = 200) {
  const deadline = Date.now() + 6000;
  while (Date.now() < deadline) {
    try { if (await health(port) === expected) return; } catch { /* not listening yet */ }
    await sleep(25);
  }
  assert.fail(`health did not reach ${expected} on ${port}`);
}
async function stopped(port) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    try { await health(port); } catch { return; }
    await sleep(25);
  }
  assert.fail(`listener remained on ${port}`);
}
function hashes(dir) {
  return fs.readdirSync(dir).filter((name) => /^(usage\.db(?:-.+)?|.*\.wal|.*\.shm)$/.test(name)).sort().map((name) => [name, fs.readFileSync(path.join(dir, name)).toString("base64")]);
}
function childFixture(repoRoot) {
  return `import fs from "node:fs";
import path from "node:path";
import { createServerPlugin } from "${repoRoot}/src/server/index.mjs";
const dir = process.env.PULSE_TEST_DIR;
const port = Number(process.env.PULSE_TEST_PORT);
const mode = process.env.PULSE_TEST_MODE;
let report;
try {
  const cleanup = await createServerPlugin().setup({
    options: { dataDir: dir, dbFile: path.join(dir, "usage.db"), sourceDb: path.join(dir, "fictional.db"), port, projectInsights: false },
    rpc: { register: async (_definition, handlers) => { report = await handlers.diagnosticsReport(); return { dispose() {} }; } },
  });
  if (mode === "owner") {
    process.on("SIGTERM", async () => { await cleanup(); process.exit(0); });
    fs.writeFileSync(path.join(dir, "owner-ready"), String(process.pid));
    setInterval(() => {}, 60000);
  } else {
    process.stdout.write(JSON.stringify({ report, files: fs.readdirSync(dir).sort() }) + "\\n");
    await cleanup();
    process.exit(0);
  }
} catch (error) {
  process.stderr.write(JSON.stringify({ error: String(error?.message || error), report }) + "\\n");
  process.exit(1);
}`;
}

test("A01.2 shared listener cleanup, lock safety, timers, and rebind", async () => {
  const activeTimers = new Set();
  const original = { setInterval, setTimeout, clearInterval, clearTimeout };
  globalThis.setInterval = (callback, ...args) => { const id = original.setInterval(callback, ...args); activeTimers.add(id); return id; };
  globalThis.setTimeout = (callback, ...args) => {
    let id;
    id = original.setTimeout(() => { activeTimers.delete(id); callback(); }, ...args);
    activeTimers.add(id);
    return id;
  };
  globalThis.clearInterval = (id) => { activeTimers.delete(id); return original.clearInterval(id); };
  globalThis.clearTimeout = (id) => { activeTimers.delete(id); return original.clearTimeout(id); };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-wp01-a012-"));
  const port = await freePort();
  const options = { dataDir: dir, dbFile: path.join(dir, "usage.db"), sourceDb: path.join(dir, "fictional.db"), port, projectInsights: false, webDashboard: true, host: "127.0.0.1" };
  let first;
  let second;
  try {
    const reports = [];
    const rpc = { register: async (_definition, handlers) => { reports.push(await handlers.diagnosticsReport()); return { dispose() {} }; } };
    [first, second] = await Promise.all([
      createServerPlugin().setup({ options, rpc }),
      createServerPlugin().setup({ options, rpc }),
    ]);
    assert.equal(reports.length, 2);
    assert.equal(reports[0].ownership.state, "owned");
    assert.equal(reports[1].ownership.state, "owned");
    assert.equal(reports[1].ownership.references, 2);
    await waitForHealth(port);
    assert.equal(fs.readdirSync(dir).filter((name) => name === "usage.db.pulse-owner.json").length, 1);

    await first();
    first = null;
    await waitForHealth(port);
    assert.equal(activeTimers.size > 0, true);

    await second();
    second = null;
    await stopped(port);
    assert.equal(fs.existsSync(path.join(dir, "usage.db.pulse-owner.json")), false);
    assert.equal(activeTimers.size, 0);

    for (let cycle = 0; cycle < 20; cycle++) {
      const cleanup = await createServerPlugin().setup({ options });
      await waitForHealth(port);
      await cleanup();
      await stopped(port);
      assert.equal(fs.existsSync(path.join(dir, "usage.db.pulse-owner.json")), false);
      assert.equal(activeTimers.size, 0);
    }
    const fresh = net.createServer();
    await new Promise((resolve, reject) => {
      fresh.once("error", reject);
      fresh.listen(port, "127.0.0.1", resolve);
    });
    await new Promise((resolve, reject) => {
      fresh.close((error) => error ? reject(error) : resolve());
    });

    const ownerDir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-wp01-a012-child-"));
    const childPath = path.join(ownerDir, "owner-child.mjs");
    fs.writeFileSync(childPath, childFixture(path.resolve(fileURLToPath(new URL("../", import.meta.url)))));
    const childEnv = { ...process.env, HOME: ownerDir, XDG_CONFIG_HOME: path.join(ownerDir, "config"), PULSE_TEST_DIR: ownerDir, PULSE_TEST_PORT: String(await freePort()), PULSE_TEST_MODE: "owner" };
    const owner = spawn(process.execPath, [childPath], { cwd: ownerDir, env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
    for (let i = 0; i < 120 && !fs.existsSync(path.join(ownerDir, "owner-ready")); i++) await sleep(25);
    assert.equal(fs.existsSync(path.join(ownerDir, "owner-ready")), true);
    const childLock = path.join(ownerDir, "usage.db.pulse-owner.json");
    const beforeFiles = hashes(ownerDir);
    const loser = spawn(process.execPath, [childPath], { cwd: ownerDir, env: { ...childEnv, PULSE_TEST_MODE: "loser" }, stdio: ["ignore", "pipe", "pipe"] });
    let loserOutput = "";
    loser.stdout.on("data", (chunk) => { loserOutput += chunk; });
    const loserCode = await new Promise((resolve) => loser.once("close", resolve));
    assert.equal(loserCode, 0);
    const loserReport = JSON.parse(loserOutput.trim());
    assert.equal(loserReport.report.ownership.state, "conflict");
    assert.deepEqual(hashes(ownerDir), beforeFiles);
    assert.equal(fs.existsSync(path.join(ownerDir, "loser-ready")), false);
    process.kill(owner.pid, "SIGKILL");
    await new Promise((resolve) => owner.once("close", resolve));
    assert.equal(fs.existsSync(childLock), true);
    fs.rmSync(path.join(ownerDir, "owner-ready"), { force: true });
    const recovered = spawn(process.execPath, [childPath], { cwd: ownerDir, env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
    for (let i = 0; i < 120 && !fs.existsSync(path.join(ownerDir, "owner-ready")); i++) await sleep(25);
    assert.equal(fs.existsSync(path.join(ownerDir, "owner-ready")), true);
    process.kill(recovered.pid, "SIGTERM");
    const recoveredCode = await new Promise((resolve) => recovered.once("close", resolve));
    assert.equal(recoveredCode, 0, "就绪信号必须在优雅退出处理器安装后发出");
    assert.equal(fs.existsSync(childLock), false);
    fs.rmSync(ownerDir, { recursive: true, force: true });
  } finally {
    await first?.();
    await second?.();
    globalThis.setInterval = original.setInterval;
    globalThis.setTimeout = original.setTimeout;
    globalThis.clearInterval = original.clearInterval;
    globalThis.clearTimeout = original.clearTimeout;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
