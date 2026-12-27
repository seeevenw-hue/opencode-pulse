import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fixture, sentinels } from "./fixture.mjs";
import { createDashboard } from "../../../src/monitor/dashboard.mjs";
import assert from "node:assert/strict";

const f = await fixture();
const configDir = path.join(f.root, "config"); await fs.mkdir(configDir);
const dashboard = createDashboard({ db: f.db, dbFile: ":memory:", sourceDb: path.join(f.root, "no-source.db"), configDir });
// Deliberately do not start synchronization: this preview owns only synthetic data.
const server = http.createServer(dashboard.handle);
await new Promise((resolve) => server.listen(14715, "127.0.0.1", resolve));
console.log(JSON.stringify({ pid: process.pid, url: "http://127.0.0.1:14715", root: f.root, canonical: 8, noReadme: ["p-0", "p-1"], missing: ["missing"] }));
process.on("SIGTERM", async () => {
  await dashboard.stop();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  assert.deepEqual(sentinels(f.db), f.before);
  for (let i = 0; i < f.dirs.length; i++) assert.deepEqual(await fs.readFile(path.join(f.dirs[i], ".git/index")), f.indices[i]);
  await f.close();
  console.log("WP05 preview stopped; manual sentinels and all seven Git indices unchanged");
});
