import { readConfig } from "./sync.mjs";
import { canonicalProject } from "./projects.mjs";

const SESSION_SORTS = new Set(["updated", "cost", "errors"]);
const SAFE_ERROR_TYPES = new Set([
  "aborted", "timeout", "provider.transport", "provider.invalid-output", "provider.free-limit",
  "provider.rate-limit", "provider.auth", "provider.context-length", "tool.timeout", "tool.exit",
]);

function errorSummary(type) {
  return type ? SAFE_ERROR_TYPES.has(type) ? type : "other" : null;
}

export function validateSessionQuery(input = {}) {
  const integer = (key, fallback, max) => {
    const value = input[key] ?? fallback;
    if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value) < 1 || Number(value) > max) throw new TypeError(`invalid ${key}`);
    return Number(value);
  };
  const sort = input.sort ?? "cost", direction = input.direction ?? "desc", range = input.range ?? "7d";
  if (!SESSION_SORTS.has(sort)) throw new TypeError("invalid session sort");
  if (!["asc", "desc"].includes(direction)) throw new TypeError("invalid session direction");
  if (!["24h", "7d", "30d", "90d"].includes(range)) throw new TypeError("invalid range");
  if (input.query != null && (typeof input.query !== "string" || input.query.length > 200)) throw new TypeError("invalid query");
  const errorsOnly = input.errorsOnly ?? input.error;
  if (errorsOnly != null && ![true, false, "true", "false"].includes(errorsOnly)) throw new TypeError("invalid errorsOnly filter");
  return { range, page: integer("page", 1, 1000000), pageSize: integer("pageSize", 30, 100), query: (input.query || "").trim(), errorsOnly: errorsOnly === true || errorsOnly === "true", sort, direction };
}

export function sessionList(db, { since = 0, until = Date.now(), page = 1, pageSize = 30, query = "", error = false, errorsOnly = error, sort = "cost", direction = "desc" } = {}) {
  const orderBy = sort === "updated" ? "last" : sort;
  if (!SESSION_SORTS.has(sort)) throw new TypeError(`invalid session sort: ${sort}`);
  if (!["asc", "desc"].includes(direction)) throw new TypeError(`invalid session direction: ${direction}`);
  const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
  const safeSize = Math.min(100, Math.max(1, Number.parseInt(pageSize, 10) || 30));
  const needle = String(query || "").trim();
  const sql = `
    SELECT s.id, COALESCE(s.title, '') title, COALESCE(s.agent, '—') agent,
            COALESCE((SELECT COALESCE(sm.provider || '/', '') || sm.model FROM steps sm
                      WHERE sm.session_id=s.id AND sm.kind='assistant' AND sm.ts >= ? AND sm.ts < ?
                      AND sm.model IS NOT NULL ORDER BY sm.ts DESC, sm.id DESC LIMIT 1), s.model, '') model, s.parent_id parent,
            SUM(CASE WHEN st.kind='assistant' THEN 1 ELSE 0 END) steps,
            COALESCE(SUM(CASE WHEN st.kind='assistant' THEN st.cost ELSE 0 END), 0) cost,
            COALESCE(SUM(CASE WHEN st.kind='compaction' THEN st.cost ELSE 0 END), 0) compaction_cost,
            SUM(CASE WHEN st.kind='compaction' THEN 1 ELSE 0 END) compactions,
            COALESCE(SUM(CASE WHEN st.kind='assistant' THEN st.input ELSE 0 END), 0) input,
            COALESCE(SUM(CASE WHEN st.kind='assistant' THEN st.cache_read ELSE 0 END), 0) cache_read,
            COALESCE(SUM(CASE WHEN st.kind='assistant' THEN st.output ELSE 0 END), 0) output,
            COALESCE(SUM(CASE WHEN st.kind='assistant' AND st.finish='error' THEN 1 ELSE 0 END), 0) errors,
           MAX(st.ts) last
    FROM sessions s LEFT JOIN steps st ON st.session_id=s.id AND st.ts >= ? AND st.ts < ?
    WHERE EXISTS (SELECT 1 FROM steps sx WHERE sx.session_id=s.id AND sx.ts >= ? AND sx.ts < ?)
       AND (? = '' OR instr(lower(s.id), lower(?)) > 0 OR instr(lower(COALESCE(s.title,'')), lower(?)) > 0
            OR instr(lower(COALESCE(s.agent,'')), lower(?)) > 0 OR instr(lower(COALESCE(s.model,'')), lower(?)) > 0
            OR EXISTS (SELECT 1 FROM steps sm WHERE sm.session_id=s.id AND sm.kind='assistant'
                       AND sm.ts >= ? AND sm.ts < ?
                       AND instr(lower(COALESCE(sm.provider,'') || '/' || COALESCE(sm.model,'')), lower(?)) > 0))
    GROUP BY s.id
    HAVING (? = 0 OR errors > 0)
  `;
  const args = [since, until, since, until, since, until, needle, needle, needle, needle, needle, since, until, needle, errorsOnly ? 1 : 0];
  const total = db.prepare(`SELECT COUNT(*) total FROM (${sql})`).get(...args).total;
  const pages = Math.max(1, Math.ceil(total / safeSize));
  const current = Math.min(safePage, pages);
  const countTools = db.prepare("SELECT COUNT(*) count FROM tool_calls WHERE session_id=? AND ts >= ? AND ts < ?");
  const latestError = db.prepare(`SELECT error_type FROM steps WHERE session_id=? AND kind='assistant'
    AND finish='error' AND ts >= ? AND ts < ? ORDER BY ts DESC, id DESC LIMIT 1`);
  const items = db.prepare(`${sql} ORDER BY ${orderBy} ${direction === "asc" ? "ASC" : "DESC"}, s.id ASC LIMIT ? OFFSET ?`)
    .all(...args, safeSize, (current - 1) * safeSize)
    .map((row) => ({
      ...row, hit: row.cache_read + row.input > 0 ? +(row.cache_read / (row.cache_read + row.input) * 100).toFixed(1) : null,
      tool_count: countTools.get(row.id, since, until).count,
      latest_error_type: row.errors ? errorSummary(latestError.get(row.id, since, until)?.error_type) : null,
    }));
  return { items, total, page: current, pageSize: safeSize, totalPages: pages, pages, query: needle, errorsOnly: !!errorsOnly, error: !!errorsOnly, sort, direction };
}

export function sessionDetail(db, id, since = 0, toolPage = 1, toolPageSize = 10, configDir, until = Date.now()) {
  const session = db.prepare("SELECT * FROM sessions WHERE id=?").get(id);
  if (!session) return null;
  const providerModels = db.prepare(`
    SELECT DISTINCT provider, model, variant
    FROM steps WHERE session_id=? AND ts >= ? AND provider IS NOT NULL
    ORDER BY provider, model, variant
  `).all(id, since);
  const providers = readConfig(configDir).providers || {};
  const routes = providerModels.map((item) => ({
    ...item,
    base_url: providers[item.provider]?.settings?.baseURL || null,
  }));
  const steps = db.prepare(`
    SELECT id, ts, kind, agent, provider, model, variant, input, output, reasoning,
           cache_read, cost, finish, error_type, error_msg, retry_count, ttft_ms, duration_ms
    FROM steps WHERE session_id=? AND ts >= ? AND ts < ? ORDER BY ts DESC,id DESC LIMIT 600
  `).all(id, since, until).reverse();
  const toolCount = db.prepare("SELECT COUNT(*) AS count FROM tool_calls WHERE session_id=? AND ts >= ? AND ts < ?").get(id, since, until).count;
  const toolPages = Math.max(1, Math.ceil(toolCount / toolPageSize));
  const currentToolPage = Math.min(Math.max(1, toolPage), toolPages);
  const tools = db.prepare(`
    SELECT call_id, ts, tool, target, status, error_type, error_msg, duration_ms, output_bytes, metadata
    FROM tool_calls WHERE session_id=? AND ts >= ? AND ts < ? ORDER BY ts DESC, call_id DESC LIMIT ? OFFSET ?
  `).all(id, since, until, toolPageSize, (currentToolPage - 1) * toolPageSize)
    .map((tool) => ({ ...tool, error_summary: errorSummary(tool.error_type) }));
  const capabilityRows = db.prepare(`
    SELECT call_id, ts, tool, target, status, error_type, error_msg, duration_ms, output_bytes, metadata
    FROM tool_calls WHERE session_id=? AND ts >= ? AND tool IN ('skill', 'subagent')
    ORDER BY ts DESC, call_id DESC
  `).all(id, since);
  const capabilities = capabilityRows.map((tool) => {
    let detail = {};
    try { detail = JSON.parse(tool.metadata || "{}"); } catch { /* preserve the call without enrichment */ }
    return { ...tool, ...detail, kind: tool.tool };
  });
  const mcpServers = Object.keys(readConfig(configDir).mcp?.servers || {});
  const pluginTools = db.prepare(`
    SELECT call_id, ts, tool, target, status, error_type, error_msg, duration_ms, output_bytes, metadata
    FROM tool_calls WHERE session_id=? AND ts >= ? ORDER BY ts DESC, call_id DESC
  `).all(id, since).filter((tool) => mcpServers.some((server) => tool.tool.startsWith(`${server}_`)) || (() => { try { return (JSON.parse(tool.metadata || "{}").codemode_calls || []).length > 0; } catch { return false; } })())
    .flatMap((tool) => {
      let calls = [];
      try { calls = JSON.parse(tool.metadata || "{}").codemode_calls || []; } catch { /* preserve direct tool */ }
      const direct = mcpServers.some((server) => tool.tool.startsWith(`${server}_`))
        ? [{ ...tool, kind: "plugin", source: "direct", estimated: false, plugin: mcpServers.find((server) => tool.tool.startsWith(`${server}_`)) }]
        : [];
      return direct.concat(calls.map((call) => ({ ...tool, kind: "plugin", source: "metadata", estimated: true, plugin: call.server, tool: `execute → tools.${call.server}.${call.tool}` })));
    });
  const extensions = db.prepare(`
    SELECT ts, extension, event, detail
    FROM extension_events WHERE session_id=? AND ts >= ? ORDER BY ts DESC
  `).all(id, since).map((event) => {
    let detail = {};
    try { detail = JSON.parse(event.detail || "{}"); } catch { /* keep raw event */ }
    return { ...event, detail };
  });
  const children = db.prepare("SELECT id,title,agent,model,cost,steps,created_at FROM sessions WHERE parent_id=? ORDER BY cost DESC").all(id);
  const totals = db.prepare(`
    SELECT COUNT(*) steps, COALESCE(SUM(cost),0) cost, COALESCE(SUM(input),0) input,
           COALESCE(SUM(cache_read),0) cache_read, COALESCE(SUM(output),0) output,
           COALESCE(SUM(CASE WHEN finish='error' THEN 1 ELSE 0 END),0) errors,
           COALESCE(SUM(CASE WHEN kind='compaction' THEN 1 ELSE 0 END),0) compactions
    FROM steps WHERE session_id=? AND ts >= ? AND ts < ?
  `).get(id, since, until);
  const project = session.project_id ? canonicalProject(db, session.project_id) : null;
  const lastStep = steps.at(-1);
  const lastTool = db.prepare("SELECT MAX(ts) ts FROM tool_calls WHERE session_id=? AND ts >= ?").get(id, since);
  const errorSteps = db.prepare("SELECT id,ts,error_type,error_msg FROM steps WHERE session_id=? AND ts >= ? AND ts < ? AND finish='error' ORDER BY ts DESC,id DESC")
    .all(id, since, until).map((step) => ({ ...step, error_summary: errorSummary(step.error_type) }));
  const age = Date.now() - Math.max(session.updated_at || 0, lastStep?.ts || 0, lastTool?.ts || 0);
  const busy = session.time_busy || 0, idle = session.time_idle || 0;
  const state = session.time_suspended > Math.max(busy, idle) ? "suspended"
    : busy > idle ? "running"
    : lastStep?.finish === "error" ? "error"
    : idle || lastStep?.finish === "stop" ? "completed"
    : age > 10 * 60 * 1000 ? "stale"
    : "completed";
  return { session, project, steps, stepCount: totals.steps, stepsTruncated: totals.steps > steps.length, errorSteps, tools, capabilities, pluginTools, extensions, toolCount, toolPage: currentToolPage, toolPageSize, toolPages, children, totals, routes, state: { value: state, age_ms: Math.max(0, age), last_step: lastStep ? { ts: lastStep.ts, finish: lastStep.finish, duration_ms: lastStep.duration_ms } : null }, since };
}
