import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { CURRENT_SCHEMA_VERSION, ensureSchema } from "../core/schema.mjs";
import { CONFIG_DIR as ADAPTER_CONFIG_DIR, installedAgents, installedSkills, mcpServers, providerBaseUrls, readConfig } from "../adapters/config.mjs";

const HOME = os.homedir();
export const OPENCODE_DB = process.env.OPENCODE_DB || path.join(HOME, ".local/share/opencode/opencode.db");
export const CONFIG_DIR = ADAPTER_CONFIG_DIR;
export const WARMING_LOG = path.join(HOME, ".opencode-mem/cache-probe/warming-execution.jsonl");
export const MEM_LOG_DIR = path.join(HOME, ".opencode-mem");
export const LOG_FILE = path.join(HOME, ".local/share/opencode/log/opencode.log");

const DAY = 86400000;

function parseJson(text) {
  if (!text) return {};
  try { return JSON.parse(text); } catch { return {}; }
}

function num(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function truncate(s, n = 240) {
  if (!s) return null;
  const str = String(s);
  return str.length > n ? str.slice(0, n) + "…" : str;
}

export function openUsageDb(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  const current = db.prepare("PRAGMA user_version").get().user_version || 0;
  if (current > CURRENT_SCHEMA_VERSION) {
    db.close();
    throw new Error(`unsupported Pulse schema version: ${current}`);
  }
  db.exec("PRAGMA journal_mode=WAL");
  db.exec("PRAGMA synchronous=NORMAL");
  ensureSchema(db);
  return db;
}

function getMeta(db, key) {
  const row = db.prepare("SELECT value FROM meta WHERE key=?").get(key);
  return row ? row.value : null;
}

function setMeta(db, key, value) {
  db.prepare("INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key, String(value));
}

/**
 * Incremental sync from the live OpenCode SQLite database.
 * Only reads; never writes to the source.
 */
export function syncUsage(db, { backfillDays = 90, overlapMs = 30 * 60 * 1000, sourceDb = OPENCODE_DB } = {}) {
  if (!fs.existsSync(sourceDb)) throw new Error(`OpenCode DB not found: ${sourceDb}`);
  const now = Date.now();
  const started = Date.now();
  const last = Number(getMeta(db, "last_sync_ms") || 0);
  const since = Math.max(last ? last - overlapMs : now - backfillDays * DAY, now - backfillDays * DAY);
  const messageCursor = parseCursor(getMeta(db, "cursor:session_message"));
  const partCursor = parseCursor(getMeta(db, "cursor:session_part"));

  const upsertStep = db.prepare(`
    INSERT INTO steps (id,session_id,kind,ts,agent,provider,model,variant,input,output,reasoning,cache_read,cache_write,cost,finish,error_type,error_msg,retry_count,ttft_ms,duration_ms)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET
      ts=excluded.ts, agent=excluded.agent, provider=excluded.provider, model=excluded.model, variant=excluded.variant,
      input=excluded.input, output=excluded.output, reasoning=excluded.reasoning, cache_read=excluded.cache_read,
      cache_write=excluded.cache_write, cost=excluded.cost, finish=excluded.finish, error_type=excluded.error_type,
      error_msg=excluded.error_msg, retry_count=excluded.retry_count, ttft_ms=excluded.ttft_ms, duration_ms=excluded.duration_ms
  `);
  const upsertPrompt = db.prepare("INSERT OR IGNORE INTO prompts(id,session_id,ts) VALUES(?,?,?)");
  const upsertTool = db.prepare(`
    INSERT INTO tool_calls (session_id,call_id,message_id,ts,tool,target,status,error_type,error_msg,duration_ms,input_bytes,output_bytes,metadata)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(session_id,call_id) DO UPDATE SET
      status=excluded.status, error_type=excluded.error_type, error_msg=excluded.error_msg,
      duration_ms=excluded.duration_ms, input_bytes=excluded.input_bytes, output_bytes=excluded.output_bytes, metadata=excluded.metadata
  `);
  const upsertSession = db.prepare(`
    INSERT INTO sessions (id,parent_id,project_id,agent,model,cost,input,output,cache_read,cache_write,steps,created_at,updated_at,title,time_idle,idle_outcome,time_busy,time_suspended)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET
      parent_id=excluded.parent_id, project_id=excluded.project_id, agent=excluded.agent, model=excluded.model,
      cost=excluded.cost, input=excluded.input, output=excluded.output, cache_read=excluded.cache_read,
      cache_write=excluded.cache_write, steps=excluded.steps, updated_at=excluded.updated_at, title=excluded.title,
      time_idle=excluded.time_idle, idle_outcome=excluded.idle_outcome, time_busy=excluded.time_busy,
      time_suspended=excluded.time_suspended
  `);

  let added = 0;
  // Messages are written once but finalised a little later, so re-scan a bounded tail.
  const messageSince = last ? Math.max(since, last - 2 * 60 * 60 * 1000) : since;
  const countRows = () => {
    const a = db.prepare("SELECT COUNT(*) c FROM steps").get().c;
    const b = db.prepare("SELECT COUNT(*) c FROM tool_calls").get().c;
    const c = db.prepare("SELECT COUNT(*) c FROM prompts").get().c;
    return a + b + c;
  };
  const before = countRows();
  const src = new DatabaseSync(sourceDb, { readOnly: true });
  try {
    db.exec("BEGIN");
    const messageStart = messageCursor.ts ? Math.max(messageSince, messageCursor.ts - overlapMs) : messageSince;
    const msgs = src.prepare(`
      SELECT m.id, m.session_id, m.type, m.data, m.time_created
      FROM session_message m
        WHERE m.type IN ('assistant','compaction','user')
        AND m.time_created >= ?
      ORDER BY m.time_created, m.id
    `).all(messageStart);
    let newestMessage = messageCursor;
    for (const m of msgs) {
      newestMessage = cursorOf(m.time_created, m.id);
      if (m.type === "user") {
        upsertPrompt.run(m.id, m.session_id, m.time_created);
        added++;
        continue;
      }
      const d = parseJson(m.data);
      const t = d.time || {};
      const tokens = d.tokens || {};
      const cache = tokens.cache || {};
      const model = d.model || {};
      const created = num(t.created) || m.time_created;
      const completed = num(t.completed);
      const firstToken = num(t.firstToken);
      upsertStep.run(
        m.id, m.session_id, m.type, created,
        d.agent || null, model.providerID || null, model.id || null, model.variant || null,
        num(tokens.input), num(tokens.output), num(tokens.reasoning),
        num(cache.read), num(cache.write), num(d.cost),
        d.finish || null,
        d.error?.type || null,
        truncate(d.error?.message),
        d.retry?.attempt ? Math.max(0, num(d.retry.attempt) - 1) : 0,
        firstToken && created ? Math.max(0, firstToken - created) : null,
        completed && created ? Math.max(0, completed - created) : null
      );
      added++;
    }

    // Tool parts mutate in place while streaming, so use time_updated (not time_created).
    const partSince = last ? Math.max(since, last - 30 * 60 * 1000) : since;
    const partStart = partCursor.ts ? Math.max(partSince, partCursor.ts - overlapMs) : partSince;
    const parts = src.prepare(`
      SELECT p.session_id, p.message_id, p.ordinal, p.data, p.time_created, p.time_updated
      FROM session_part p
        WHERE p.type='tool'
        AND (p.time_updated >= ? OR (json_extract(p.data, '$.name')='execute' AND p.time_updated >= ?))
      ORDER BY p.time_updated, p.session_id, p.message_id, p.ordinal
    `).all(partStart, now - backfillDays * DAY);
    let newestPart = partCursor;
    for (const p of parts) {
      newestPart = cursorOf(p.time_updated, `${p.session_id}:${p.message_id}:${p.ordinal}`);
      const d = parseJson(p.data);
      const st = d.state || {};
      const tt = d.time || {};
      const callId = d.id || d.callID || p.call_id || `${p.message_id}:${p.ordinal}`;
      const status = st.status || null;
      const input = st.input || {};
      const codemodeSource = d.name === "execute"
        ? [input.code, input.script, input.expression, st.output, JSON.stringify(st.content || "")].filter(Boolean).join("\n")
        : "";
      const codemodeCalls = d.name === "execute"
        ? [...new Set(codemodeSource.match(/tools\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)/g) || [])]
            .map((name) => name.slice("tools.".length).split("."))
            .map(([server, tool]) => ({ server, tool }))
        : [];
      const metadata = ["skill", "subagent"].includes(d.name) || codemodeCalls.length
        ? JSON.stringify({
          agent: input.agent || null,
          skill: input.id || null,
          description: truncate(input.description, 500),
          child_session_id: input.sessionID || null,
          child_count: input.sessionID ? 1 : 0,
          codemode_calls: codemodeCalls,
        })
        : null;
      let outBytes = 0;
      if (Array.isArray(st.content)) {
        for (const c of st.content) if (typeof c?.text === "string") outBytes += Buffer.byteLength(c.text);
      } else if (typeof st.output === "string") {
        outBytes = Buffer.byteLength(st.output);
      }
      upsertTool.run(
        p.session_id, callId, p.message_id, p.time_created,
        d.name || "unknown",
        d.name === "skill" ? (st.input?.id || null) : null,
        status,
        st.error?.type || null,
        truncate(st.error?.message),
        tt.ran && tt.completed ? Math.max(0, tt.completed - tt.ran) : null,
        Buffer.byteLength(JSON.stringify(input)),
        outBytes,
        metadata
      );
    }

    const sessions = src.prepare(`
      SELECT id,parent_id,project_id,agent,model,cost,tokens_input,tokens_output,tokens_cache_read,tokens_cache_write,time_created,time_updated,title,time_idle,idle_outcome,time_busy,time_suspended
      FROM session_v2
    `).all();
    const stepCounts = new Map(db.prepare("SELECT session_id, COUNT(*) c FROM steps GROUP BY session_id").all().map((r) => [r.session_id, r.c]));
    for (const s of sessions) {
      upsertSession.run(
        s.id, s.parent_id || null, s.project_id || null, s.agent || null, s.model || null,
        num(s.cost), num(s.tokens_input), num(s.tokens_output), num(s.tokens_cache_read), num(s.tokens_cache_write),
        stepCounts.get(s.id) || 0,
        s.time_created, s.time_updated, s.title || null, s.time_idle || null, s.idle_outcome || null,
        s.time_busy || null, s.time_suspended || null
      );
    }

    let projects = [];
    try {
      projects = src.prepare(`
        SELECT id, worktree, vcs, name, time_created, time_updated, time_initialized, time_active, time_archived
        FROM project
      `).all();
    } catch {
      projects = src.prepare(`
        SELECT id, worktree, vcs, name, time_created, time_updated, time_initialized, time_active
        FROM project
      `).all().map((p) => ({ ...p, time_archived: null }));
    }
    const upsertProjectRow = db.prepare(`
      INSERT INTO projects (id,name,worktree,vcs,created_at,updated_at,initialized_at,active_at,archived_at)
      VALUES (?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET
        name=excluded.name, worktree=excluded.worktree, vcs=excluded.vcs, created_at=excluded.created_at,
        updated_at=excluded.updated_at, initialized_at=excluded.initialized_at,
        active_at=excluded.active_at, archived_at=excluded.archived_at
    `);
    for (const p of projects) {
      upsertProjectRow.run(
        p.id, p.name || null, p.worktree || "", p.vcs || null,
        p.time_created ?? null, p.time_updated ?? null, p.time_initialized ?? null,
        p.time_active ?? null, p.time_archived ?? null
      );
    }

    const extLast = Number(getMeta(db, "extensions_synced_at") || 0);
    if (now - extLast > 30_000) {
      syncExtensions(db);
      setMeta(db, "extensions_synced_at", now);
    }
    setMeta(db, "last_sync_ms", now);
    if (newestMessage.ts) setMeta(db, "cursor:session_message", JSON.stringify(newestMessage));
    if (newestPart.ts) setMeta(db, "cursor:session_part", JSON.stringify(newestPart));
    setMeta(db, "source_mtime", fs.statSync(sourceDb).mtimeMs);
    setMeta(db, "synced_at", now);
    db.exec("COMMIT");
  } catch (err) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw err;
  } finally {
    src.close();
  }

  return { added: Math.max(0, countRows() - before), scanned: added, ms: Date.now() - started, since, at: now };
}

function cursorOf(ts, id) {
  return { ts: Number(ts) || 0, id: String(id || "") };
}

function parseCursor(value) {
  if (!value) return { ts: 0, id: "" };
  try {
    const cursor = JSON.parse(value);
    return cursorOf(cursor.ts, cursor.id);
  } catch {
    return { ts: 0, id: "" };
  }
}

export { installedAgents, installedSkills, mcpServers, providerBaseUrls, readConfig };

export function syncExtensions(db) {
  const events = [];

  if (fs.existsSync(WARMING_LOG)) {
    const lines = fs.readFileSync(WARMING_LOG, "utf8").split("\n");
    for (const line of lines) {
      if (!line.trim()) continue;
      let e;
      try { e = JSON.parse(line); } catch { continue; }
      const ts = Date.parse(e.timestamp);
      const key = `warming:${e.timestamp}:${e.sessionID}:${e.attempt}:${e.windowID || ""}`;
      events.push([key, Number.isFinite(ts) ? ts : Date.now(), "warming", e.outcome || "unknown", e.sessionID || null,
        JSON.stringify({ cacheRead: e.cacheRead ?? null, consecutiveMisses: e.consecutiveMisses ?? null, config: e.config ?? null })]);
    }
  }

  const insert = db.prepare(`
    INSERT INTO extension_events(event_key,ts,extension,event,session_id,detail) VALUES(?,?,?,?,?,?)
    ON CONFLICT(event_key) DO UPDATE SET event=excluded.event, detail=excluded.detail
  `);
  db.exec("DELETE FROM extension_events WHERE extension='warming'");
  for (const e of events) insert.run(...e);

  // Plugin health: tail of the OpenCode log, cheap bounded read.
  try {
    if (fs.existsSync(LOG_FILE)) {
      const size = fs.statSync(LOG_FILE).size;
      const start = Math.max(0, size - 1_500_000);
      const fd = fs.openSync(LOG_FILE, "r");
      const buf = Buffer.alloc(size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      fs.closeSync(fd);
      const lines = buf.toString("utf8").split("\n");
      let pluginErrors = 0, pluginWarns = 0;
      const samples = [];
      const bySource = {};
      const sourceSamples = {};
      for (const line of lines) {
        if (!/level=(ERROR|WARN)/.test(line)) continue;
        if (!/plugin|mcp|memory|opencode-mem|warming/i.test(line)) continue;
        const level = /level=ERROR/.test(line) ? "error" : "warn";
        if (level === "error") pluginErrors++; else pluginWarns++;
        const server = line.match(/\bserver=([^\s]+)/i)?.[1]?.replace(/^"|"$/g, "");
        const source = server ? `MCP: ${server}` : /warming/i.test(line) ? "warming" : /memory|opencode-mem/i.test(line) ? "memory" : "plugin/other";
        bySource[source] = bySource[source] || { error: 0, warn: 0 };
        bySource[source][level]++;
        sourceSamples[source] ||= truncate(line.replace(/^timestamp=\S+\s*/, ""), 300);
        if (samples.length < 3) samples.push(truncate(line.replace(/^timestamp=\S+\s*/, ""), 300));
      }
      db.prepare("DELETE FROM extension_events WHERE extension='plugin-health'").run();
      db.prepare("INSERT INTO extension_events(event_key,ts,extension,event,session_id,detail) VALUES(?,?,?,?,?,?)")
        .run("plugin-health:tail", Date.now(), "plugin-health", pluginErrors > 0 ? "error" : pluginWarns > 0 ? "warn" : "ok", null,
          JSON.stringify({ pluginErrors, pluginWarns, scannedMb: +(buf.length / 1048576).toFixed(1), samples, bySource, sourceSamples }));
    }
  } catch { /* log is optional */ }
}

export function meta(db) {
  const rows = db.prepare("SELECT key,value FROM meta").all();
  const out = {};
  for (const r of rows) out[r.key] = r.value;
  return out;
}
