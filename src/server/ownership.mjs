import fs from "node:fs";
import path from "node:path";
import { resolveDataPaths } from "../adapters/paths.mjs";

const localHosts = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
// OpenCode may evaluate the plugin entry once per location; keep ownership state on the
// process global so every evaluated copy shares one runtime, listener, and lock reference.
const registryKey = Symbol.for("opencode-pulse.ownership.registry");
const shared = globalThis[registryKey] ||= { registries: new Map(), ports: new Map() };
const { registries, ports } = shared;

function keyFor(options) {
  const { dbFile, sourceDb } = resolveDataPaths(options);
  return { key: `${dbFile}\0${sourceDb}`, dbFile, sourceDb };
}

function hostMatches(req, host) {
  const authority = req.headers.host;
  if (!authority) return false;
  try {
    const parsed = new URL(`http://${authority}`);
    return localHosts.has(parsed.hostname.toLowerCase()) && parsed.port === String(host.port);
  } catch { return false; }
}

export function assertLocalRequest(req, host) {
  if (!hostMatches(req, host)) return { status: 403, error: "host not allowed" };
  const origin = req.headers.origin;
  if (origin) {
    try {
      const parsed = new URL(origin);
      if (!localHosts.has(parsed.hostname.toLowerCase()) || parsed.port !== String(host.port)) {
        return { status: 403, error: "origin not allowed" };
      }
    } catch { return { status: 403, error: "origin not allowed" }; }
  }
  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
    const mediaType = String(req.headers["content-type"] || "").split(";", 1)[0].trim().toLowerCase();
    if (mediaType !== "application/json") return { status: 415, error: "application/json required" };
  }
  return null;
}

export function acquireOwnership(options, create) {
  const identity = keyFor(options);
  const existing = registries.get(identity.key);
  if (existing) {
    if (existing.closing) throw new Error("Pulse ownership is still closing");
    existing.references++;
    return handle(identity.key, existing, { state: "owned", references: existing.references, key: identity.key });
  }

  const port = Number(options.port ?? 4711);
  const portOwner = ports.get(port);
  if (portOwner && portOwner !== identity.key) throw new Error(`Pulse port ${port} is owned by another source/database key`);

  const lockPath = `${identity.dbFile}.pulse-owner.json`;
  fs.mkdirSync(path.dirname(lockPath), { recursive: true, mode: 0o700 });
  const lock = { pid: process.pid, startedAt: Date.now(), identity: `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`, dbFile: identity.dbFile, sourceDb: identity.sourceDb };
  let lockFd;
  try { lockFd = fs.openSync(lockPath, "wx", 0o600); }
  catch (error) {
    if (error.code !== "EEXIST") throw error;
    let current;
    try { current = JSON.parse(fs.readFileSync(lockPath, "utf8")); } catch { current = null; }
    let alive = true;
    if (Number.isInteger(current?.pid)) {
      try { process.kill(current.pid, 0); } catch (probeError) { if (probeError.code === "ESRCH") alive = false; }
    }
    if (alive || !current?.identity) throw new Error("Pulse ownership is held or cannot be proven stale");
    try { fs.unlinkSync(lockPath); } catch (unlinkError) { throw new Error(`Pulse stale ownership recovery failed: ${unlinkError.message}`); }
    lockFd = fs.openSync(lockPath, "wx", 0o600);
  }

  try {
    fs.writeFileSync(lockFd, JSON.stringify(lock), { encoding: "utf8" });
    fs.fsyncSync(lockFd);
  } finally { fs.closeSync(lockFd); }
  let runtime;
  try { runtime = create(); }
  catch (error) { try { fs.unlinkSync(lockPath); } catch {} throw error; }
  const record = { runtime, references: 1, lockPath, identity: lock.identity, resources: new Map() };
  registries.set(identity.key, record);
  ports.set(port, identity.key);
  record.port = port;
  return handle(identity.key, record, { state: "owned", references: 1, key: identity.key, port });
}

function handle(key, record, ownership) {
  return {
    runtime: record.runtime,
    ownership,
    acquireResource(name, create) {
      if (registries.get(key) !== record || record.references <= 0) throw new Error("Pulse ownership is no longer active");
      let entry = record.resources.get(name);
      if (!entry) {
        entry = { promise: null };
        entry.promise = Promise.resolve().then(create).then((value) => {
          return value;
        }, (error) => {
          if (record.resources.get(name) === entry) record.resources.delete(name);
          throw error;
        });
        record.resources.set(name, entry);
      }
      return entry.promise;
    },
    release: () => release(key, record),
  };
}

async function release(key, record) {
  if (registries.get(key) !== record || record.references <= 0) return;
  record.references--;
  if (record.references) return;
  record.closing = true;
  const errors = [];
  for (const entry of [...record.resources.values()].reverse()) {
    try {
      const resource = await entry.promise;
      await resource?.stop?.();
    } catch (error) { errors.push(error); }
  }
  record.resources.clear();
  try { await record.runtime.close(); }
  catch (error) { errors.push(error); }
  if (!errors.length) {
    registries.delete(key);
    if (ports.get(record.port) === key) ports.delete(record.port);
    try {
      const current = JSON.parse(fs.readFileSync(record.lockPath, "utf8"));
      if (current.identity === record.identity && current.pid === process.pid) fs.unlinkSync(record.lockPath);
    } catch { /* Never remove a lock whose ownership cannot be verified. */ }
  }
  if (errors.length) throw new AggregateError(errors, "Pulse ownership cleanup failed");
}
