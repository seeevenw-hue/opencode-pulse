import { installedSkills, mcpServers, providerBaseUrls } from "./sync.mjs";

const DAY = 86400000;

export const RANGES = {
  "24h": { ms: DAY, bucket: "hour", label: "24 小时" },
  "7d": { ms: 7 * DAY, bucket: "day", label: "7 天" },
  "30d": { ms: 30 * DAY, bucket: "day", label: "30 天" },
  "90d": { ms: 90 * DAY, bucket: "day", label: "90 天" },
};

export function parseRange(value) {
  return RANGES[value] ? value : "7d";
}

function pct(part, total) {
  return total > 0 ? (part / total) * 100 : 0;
}

function shortModel(m) {
  if (!m) return "—";
  return m.replace(/^[^/]+\//, "");
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function dayKey(ts) {
  const d = new Date(ts);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

function hourKey(ts) {
  const d = new Date(ts);
  return `${dayKey(ts)}T${String(d.getHours()).padStart(2, "0")}:00`;
}

function addDayKey(day, delta) {
  const [y, m, d] = day.split("-").map(Number);
  return dayKey(new Date(y, m - 1, d + delta, 12).getTime());
}

function dayStartMs(day) {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
}

function bucketList(since, now, bucket) {
  const out = [];
  if (bucket === "hour") {
    const start = new Date(since);
    start.setMinutes(0, 0, 0);
    for (let t = start.getTime(); t <= now; t += 3600000) out.push(hourKey(t));
    return out;
  }
  const start = new Date(since);
  start.setHours(0, 0, 0, 0);
  for (let t = start.getTime(); t <= now; t += DAY) {
    if (new Date(t).getHours() !== 0 && out.length) break;
    out.push(dayKey(t));
    // guard DST drift
    if (out.length > 400) break;
  }
  return out;
}

function totals(db, since, until) {
  const row = db.prepare(`
    SELECT COUNT(*) steps,
           COALESCE(SUM(st.cost),0) cost,
           COALESCE(SUM(CASE WHEN s.parent_id IS NOT NULL THEN st.cost ELSE 0 END),0) sub_cost,
           COALESCE(SUM(st.input),0) input,
           COALESCE(SUM(st.output),0) output,
           COALESCE(SUM(st.reasoning),0) reasoning,
           COALESCE(SUM(st.cache_read),0) cache_read,
           COALESCE(SUM(st.cache_write),0) cache_write,
           COALESCE(SUM(CASE WHEN st.finish='error' THEN 1 ELSE 0 END),0) errors,
           COALESCE(SUM(st.retry_count),0) retries,
           COUNT(DISTINCT st.session_id) sessions,
           AVG(CASE WHEN st.ttft_ms IS NOT NULL THEN st.ttft_ms END) ttft,
           SUM(CASE WHEN st.ttft_ms IS NOT NULL THEN st.ttft_ms ELSE 0 END) ttft_sum,
           SUM(CASE WHEN st.ttft_ms IS NOT NULL THEN 1 ELSE 0 END) ttft_n
    FROM steps st LEFT JOIN sessions s ON s.id=st.session_id
    WHERE st.ts >= ? AND st.ts < ? AND st.kind='assistant'
  `).get(since, until);
  const promptRow = db.prepare("SELECT COUNT(*) c FROM prompts WHERE ts >= ? AND ts < ?").get(since, until);
  const toolRow = db.prepare("SELECT COUNT(*) calls, COALESCE(SUM(CASE WHEN status='error' THEN 1 ELSE 0 END),0) errors FROM tool_calls WHERE ts >= ? AND ts < ?").get(since, until);
  const hit = row.cache_read + row.input > 0 ? pct(row.cache_read, row.cache_read + row.input) : null;
  return {
    steps: row.steps,
    cost: row.cost,
    subCost: row.sub_cost,
    input: row.input,
    output: row.output,
    reasoning: row.reasoning,
    cacheRead: row.cache_read,
    cacheWrite: row.cache_write,
    errors: row.errors,
    retries: row.retries,
    sessions: row.sessions,
    prompts: promptRow.c,
    toolCalls: toolRow.calls,
    toolErrors: toolRow.errors,
    cacheHit: hit,
    errorRate: pct(row.errors, row.steps),
    subShare: pct(row.sub_cost, row.cost),
    avgStepCost: row.steps ? row.cost / row.steps : 0,
    avgTtft: row.ttft_n ? row.ttft_sum / row.ttft_n : null,
  };
}

function series(db, since, now, bucket) {
    const expr = bucket === "hour"
    ? "strftime('%Y-%m-%dT%H:00', st.ts/1000, 'unixepoch', 'localtime')"
    : "strftime('%Y-%m-%d', st.ts/1000, 'unixepoch', 'localtime')";
  const rows = db.prepare(`
    SELECT ${expr} b,
           COUNT(*) steps,
           COALESCE(SUM(st.cost),0) cost,
           COALESCE(SUM(CASE WHEN s.parent_id IS NULL THEN st.cost ELSE 0 END),0) main_cost,
           COALESCE(SUM(CASE WHEN s.parent_id IS NOT NULL THEN st.cost ELSE 0 END),0) sub_cost,
           COALESCE(SUM(st.input),0) input,
           COALESCE(SUM(st.cache_read),0) cache_read,
           COALESCE(SUM(st.output),0) output,
           COALESCE(SUM(CASE WHEN st.finish='error' THEN 1 ELSE 0 END),0) errors
    FROM steps st LEFT JOIN sessions s ON s.id=st.session_id
    WHERE st.ts >= ? AND st.ts < ? AND st.kind='assistant'
    GROUP BY b ORDER BY b
  `).all(since, now);
  const map = new Map(rows.map((r) => [r.b, r]));
  const labels = bucketList(since, now, bucket);
  const get = (k) => map.get(k) || {};
  return {
    labels,
    cost: labels.map((k) => +(get(k).cost || 0).toFixed(4)),
    mainCost: labels.map((k) => +(get(k).main_cost || 0).toFixed(4)),
    subCost: labels.map((k) => +(get(k).sub_cost || 0).toFixed(4)),
    steps: labels.map((k) => get(k).steps || 0),
    input: labels.map((k) => get(k).input || 0),
    cacheRead: labels.map((k) => get(k).cache_read || 0),
    output: labels.map((k) => get(k).output || 0),
    errors: labels.map((k) => get(k).errors || 0),
    hit: labels.map((k) => {
      const r = get(k);
      return r.cache_read || r.input ? +pct(r.cache_read || 0, (r.cache_read || 0) + (r.input || 0)).toFixed(1) : null;
    }),
  };
}

function models(db, since, now, prevSince = null) {
  const baseUrls = providerBaseUrls();
  const rows = db.prepare(`
    SELECT COALESCE(st.provider,'—') provider, COALESCE(st.model,'—') model,
           COALESCE(st.variant,'') variant,
           CASE WHEN s.parent_id IS NULL THEN 0 ELSE 1 END is_sub,
           COUNT(*) steps, COALESCE(SUM(st.cost),0) cost,
           COALESCE(SUM(st.input),0) input, COALESCE(SUM(st.cache_read),0) cache_read,
           COALESCE(SUM(st.output),0) output,
           COALESCE(SUM(CASE WHEN st.finish='error' THEN 1 ELSE 0 END),0) errors
    FROM steps st LEFT JOIN sessions s ON s.id=st.session_id
    WHERE st.ts >= ? AND st.ts < ? AND st.kind='assistant'
    GROUP BY 1,2,3,4
    ORDER BY cost DESC
  `).all(since, now).map((r) => ({
    ...r,
    hit: +pct(r.cache_read, r.cache_read + r.input).toFixed(1),
    fresh_per_step: r.steps ? Math.round(r.input / r.steps) : 0,
    base_url: baseUrls[r.provider] || null,
  }));

  if (prevSince == null) return rows;
  const previous = db.prepare(`
    SELECT COALESCE(st.provider,'—') provider, COALESCE(st.model,'—') model,
           COALESCE(st.variant,'') variant,
           CASE WHEN s.parent_id IS NULL THEN 0 ELSE 1 END is_sub,
           COALESCE(SUM(st.input),0) input, COALESCE(SUM(st.cache_read),0) cache_read
    FROM steps st LEFT JOIN sessions s ON s.id=st.session_id
    WHERE st.ts >= ? AND st.ts < ? AND st.kind='assistant'
    GROUP BY 1,2,3,4
  `).all(prevSince, since);
  const previousByKey = new Map(previous.map((r) => [
    `${r.provider}\u0000${r.model}\u0000${r.variant}\u0000${r.is_sub}`,
    +pct(r.cache_read, r.cache_read + r.input).toFixed(1),
  ]));
  return rows.map((r) => ({
    ...r,
    previous_hit: previousByKey.get(`${r.provider}\u0000${r.model}\u0000${r.variant}\u0000${r.is_sub}`) ?? null,
  }));
}

function agents(db, since, now) {
  return db.prepare(`
    SELECT COALESCE(st.agent,'—') agent, COUNT(*) steps, COALESCE(SUM(st.cost),0) cost,
           COALESCE(SUM(st.input),0) input, COALESCE(SUM(st.cache_read),0) cache_read,
           COALESCE(SUM(CASE WHEN st.finish='error' THEN 1 ELSE 0 END),0) errors
    FROM steps st WHERE st.ts >= ? AND st.ts < ? AND st.kind='assistant'
    GROUP BY 1 ORDER BY cost DESC
  `).all(since, now).map((r) => ({ ...r, hit: +pct(r.cache_read, r.cache_read + r.input).toFixed(1) }));
}

function tools(db, since, now) {
  // 先获取调用次数和错误类型汇总（轻量级查询，不 join，避免行膨胀导致 OOM）
  const statsRows = db.prepare(`
    SELECT tool, status, duration_ms, target, error_type, substr(error_msg, 1, 80) error_msg, session_id
    FROM tool_calls WHERE ts >= ? AND ts < ?
  `).all(since, now);

  // 对每个有错误的 tool，单独取该 tool 的第一条错误来源（按时间倒序），避免统一 LIMIT 50 被高频工具占满
  const toolsWithErr = new Set();
  for (const r of statsRows) {
    if (r.status === "error") toolsWithErr.add(r.tool);
  }
  const sampleSourceByTool = new Map();
  const errSourceStmt = db.prepare(`
    SELECT s.agent, st.provider, st.model, tc.session_id, tc.error_msg
    FROM tool_calls tc
    LEFT JOIN sessions s ON s.id = tc.session_id
    LEFT JOIN steps st ON st.session_id = tc.session_id
    WHERE tc.ts >= ? AND tc.ts < ? AND tc.status = 'error' AND tc.tool = ?
    ORDER BY tc.ts DESC LIMIT 1
  `);
  for (const tool of toolsWithErr) {
    const row = errSourceStmt.get(since, now, tool);
    if (row && row.error_msg) {
      sampleSourceByTool.set(tool, {
        model: row.model,
        provider: row.provider,
        agent: row.agent,
        session: row.session_id?.slice(0, 22),
      });
    }
  }

  const map = new Map();
  for (const r of statsRows) {
    if (!map.has(r.tool)) {
      map.set(r.tool, { tool: r.tool, calls: 0, errors: 0, durations: [], errorTypes: {}, targets: {}, sample: null, sampleSource: null });
    }
    const t = map.get(r.tool);
    t.calls++;
    if (r.status === "error") {
      t.errors++;
      if (!t.sample && r.error_msg) {
        t.sample = r.error_msg;
        if (!t.sampleSource) t.sampleSource = sampleSourceByTool.get(r.tool) || null;
      }
      if (r.error_type) t.errorTypes[r.error_type] = (t.errorTypes[r.error_type] || 0) + 1;
    }
    if (r.duration_ms != null && r.tool !== "question") t.durations.push(r.duration_ms);
    if (r.tool === "skill" && r.target) t.targets[r.target] = (t.targets[r.target] || 0) + 1;
  }

  return [...map.values()].map((t) => {
    t.durations.sort((a, b) => a - b);
    return {
      tool: t.tool,
      calls: t.calls,
      errors: t.errors,
      errorPct: +pct(t.errors, t.calls).toFixed(1),
      p50: percentile(t.durations, 50),
      p95: percentile(t.durations, 95),
      max: t.durations.length ? t.durations[t.durations.length - 1] : null,
      errorTypes: t.errorTypes,
      targets: t.targets,
      sample: t.sample,
      sampleSource: t.sampleSource,
    };
  }).sort((a, b) => b.calls - a.calls);
}

function skills(db, since, now) {
  const rows = db.prepare(`
    SELECT target id, status, COUNT(*) c, MAX(ts) last, MIN(error_msg) sample
    FROM tool_calls WHERE tool='skill' AND ts >= ? AND ts < ? AND target IS NOT NULL
    GROUP BY target, status
  `).all(since, now);
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.id)) map.set(r.id, { id: r.id, calls: 0, errors: 0, last: r.last, sample: null });
    const s = map.get(r.id);
    s.calls += r.c;
    if (r.status === "error") { s.errors += r.c; s.sample = r.sample; }
    s.last = Math.max(s.last || 0, r.last || 0);
  }
  const installed = installedSkills();
  const used = new Set(map.keys());
  return {
    installed,
    used: [...map.values()].sort((a, b) => b.calls - a.calls),
    unused: installed.filter((s) => !used.has(s)),
  };
}

function sessionsTop(db, since, now, limit = 30) {
  return db.prepare(`
    SELECT st.session_id id, COALESCE(s.title,'') title, COALESCE(s.agent,'—') agent,
           COALESCE((SELECT st2.provider || '/' || st2.model FROM steps st2
                     WHERE st2.session_id = st.session_id AND st2.kind='assistant'
                     ORDER BY st2.ts DESC LIMIT 1), '') model,
           s.parent_id parent,
           COUNT(*) steps, COALESCE(SUM(st.cost),0) cost,
           COALESCE(SUM(st.input),0) input, COALESCE(SUM(st.cache_read),0) cache_read,
           COALESCE(SUM(st.output),0) output,
           COALESCE(SUM(CASE WHEN st.finish='error' THEN 1 ELSE 0 END),0) errors,
           MAX(st.ts) last
    FROM steps st LEFT JOIN sessions s ON s.id=st.session_id
    WHERE st.ts >= ? AND st.ts < ? AND st.kind='assistant'
    GROUP BY st.session_id ORDER BY cost DESC LIMIT ?
  `).all(since, now, limit).map((r) => ({ ...r, hit: +pct(r.cache_read, r.cache_read + r.input).toFixed(1) }));
}

function errors(db, since, now) {
  // OpenCode 会把部分网关 response.failed 转译成 provider.invalid-output，
  // 所以这里同时保留原始类型，并给监控使用一个可读的归一化类型。
  const classify = `CASE
    WHEN error_type='provider.invalid-output' OR error_msg LIKE '%stream ended without finish_reason%' THEN 'response.incomplete'
    WHEN error_type='provider.transport' THEN 'transport'
    WHEN error_msg LIKE '%status_code=500%' OR error_msg LIKE '%response.failed%' THEN 'http.server-error'
    ELSE COALESCE(error_type,'unknown') END`;
  const types = db.prepare(`
    SELECT ${classify} type, COUNT(*) c, MAX(error_msg) sample,
           ROUND(AVG(duration_ms)) avg_duration_ms, MAX(duration_ms) max_duration_ms
    FROM steps WHERE ts >= ? AND ts < ? AND finish='error'
    GROUP BY type ORDER BY c DESC
  `).all(since, now);

  // 错误根因来源：按 session_id、model、provider 拆解，找出集中问题的具体会话
  // 只取前 20 条，字段裁剪 error_msg 前 100 字符
  const sources = db.prepare(`
    SELECT s.id session_id, s.agent, st.provider, st.model, st.ts, st.error_type,
           ${classify.replaceAll('error_', 'st.error_')} error_category,
           st.duration_ms, st.ttft_ms, substr(st.error_msg, 1, 240) error_msg
    FROM steps st JOIN sessions s ON s.id=st.session_id
    WHERE st.ts >= ? AND st.ts < ? AND st.finish='error'
    ORDER BY st.ts DESC LIMIT 20
  `).all(since, now);

  const gateway = sources.filter((s) => s.error_category === 'gateway.stream-failure');
  return { types, sources, gateway };
}

function extensions(db, since, now) {
  const warmingRows = db.prepare(`
    SELECT event, COUNT(*) c, MAX(ts) last FROM extension_events
    WHERE extension='warming' AND ts >= ? AND ts < ? GROUP BY event
  `).all(since, now);
  const warming = { hit: 0, miss: 0, stopped: 0, error: 0, last: null };
  for (const r of warmingRows) {
    if (r.event === "stopped_after_consecutive_misses") warming.stopped = r.c;
    else if (r.event in warming) warming[r.event] = r.c;
    warming.last = Math.max(warming.last || 0, r.last || 0);
  }
  const healthRow = db.prepare("SELECT event, detail, ts FROM extension_events WHERE extension='plugin-health' ORDER BY ts DESC LIMIT 1").get();
  let health = null;
  if (healthRow) {
    try { health = { status: healthRow.event, ...JSON.parse(healthRow.detail), ts: healthRow.ts }; } catch { health = { status: healthRow.event, ts: healthRow.ts }; }
  }
  const servers = mcpServers();
  const mcp = servers.map((name) => {
    const direct = db.prepare("SELECT COUNT(*) c FROM tool_calls WHERE ts >= ? AND ts < ? AND (tool = ? OR tool LIKE ?)").get(since, now, name, `${name}_%`).c;
    const codemodeRows = db.prepare("SELECT metadata FROM tool_calls WHERE ts >= ? AND ts < ? AND tool='execute' AND metadata IS NOT NULL").all(since, now);
    let codemode = 0;
    for (const row of codemodeRows) {
      try { codemode += (JSON.parse(row.metadata).codemode_calls || []).filter((x) => x.server === name).length; } catch { /* ignore malformed metadata */ }
    }
    return { name, calls: direct + codemode, directCalls: direct, codemodeCalls: codemode };
  });
  const known = new Set(["shell","read","patch","edit","write","grep","glob","execute","subagent","webfetch","websearch","question","skill","tail","ls"]);
  const otherTools = db.prepare(`
    SELECT tool, COUNT(*) c FROM tool_calls WHERE ts >= ? AND ts < ?
    GROUP BY tool ORDER BY c DESC
  `).all(since, now).filter((r) => !known.has(r.tool) && !servers.some((s) => r.tool.startsWith(s + "_")));
  return { warming, health, mcp, otherTools };
}

function compactions(db, since, now) {
  const row = db.prepare(`
    SELECT COUNT(*) c, COALESCE(SUM(cost),0) cost, COALESCE(SUM(input),0) input,
           COALESCE(SUM(cache_read),0) cache_read, COALESCE(SUM(output),0) output
    FROM steps WHERE ts >= ? AND ts < ? AND kind='compaction'
  `).get(since, now);
  return { ...row, hit: +pct(row.cache_read, row.cache_read + row.input).toFixed(1) };
}

export function buildOverview(db, rangeKey, now = Date.now()) {
  const range = RANGES[rangeKey];
  const since = now - range.ms;
  const prevSince = since - range.ms;
  const cur = totals(db, since, now);
  const prev = totals(db, prevSince, since);
  return {
    range: rangeKey,
    rangeLabel: range.label,
    since,
    now,
    kpis: cur,
    prev,
    series: series(db, since, now, range.bucket),
    models: models(db, since, now, prevSince),
    agents: agents(db, since, now),
    tools: tools(db, since, now),
    skills: skills(db, since, now),
    sessions: sessionsTop(db, since, now),
    errors: errors(db, since, now),
    extensions: extensions(db, since, now),
    compactions: compactions(db, since, now),
  };
}

/* ----------------------------- insights ----------------------------- */

/**
 * Every finding separates three things so nothing is passed off as proven:
 *  - evidence: what the data actually shows (measured, windowed)
 *  - direction: a candidate change, explicitly unverified
 *  - validation: how to test it before believing it
 * `arithmetic` is only a conditional estimate with stated assumptions.
 */
export const INSIGHT_RULES = [
  { id: "R1", title: "子代理成本占比与缓存命中差", severity: "medium" },
  { id: "R2", title: "单日输入量偏离历史区间", severity: "medium" },
  { id: "R3", title: "高价模型上的短输出步", severity: "low" },
  { id: "R4", title: "上下文压缩的频次与成本", severity: "medium" },
  { id: "R5", title: "工具失败集中在少数工具", severity: "high" },
  { id: "R6", title: "模型错误集中在单一类型", severity: "medium" },
  { id: "R7", title: "Skill 使用与失败", severity: "high" },
  { id: "R8", title: "缓存预热插件的命中与成本", severity: "medium" },
  { id: "R9", title: "插件/服务日志存在错误", severity: "medium" },
  { id: "R10", title: "免费额度错误", severity: "low" },
];

function finding({ id, severity, title, summary, evidence, direction, validation, confidence, arithmetic, recent }) {
  return { id, ruleVersion: "3", severity, title, summary, evidence, source: evidence || [], responsibility: "unknown", direction, validation, confidence, arithmetic: arithmetic || null, recent: recent || null };
}

export function analyze(db, now = Date.now(), opts = {}) {
  const windowDays = Math.max(1, Math.min(3650, Number(opts.windowDays) || 30));
  const since = Number.isFinite(opts.since) ? opts.since : now - windowDays * DAY;
  const nowSince7d = Math.max(since, now - 7 * DAY);
  const recentTotals = totals(db, nowSince7d, now);
  const rangeKey = windowDays <= 7 ? "7d" : windowDays <= 30 ? "30d" : windowDays <= 90 ? "90d" : "365d";
  const base = buildOverview(db, rangeKey, now);
  const o = { ...base, since, kpis: totals(db, since, now), models: models(db, since, now, since - (now - since)), agents: agents(db, since, now), tools: tools(db, since, now), skills: skills(db, since, now), sessions: sessionsTop(db, since, now), errors: errors(db, since, now), extensions: extensions(db, since, now), compactions: compactions(db, since, now), series: series(db, since, now, rangeKey === "7d" ? "day" : "day") };
  const k = o.kpis;
  const out = [];

  const subModels = o.models.filter((m) => m.is_sub);
  const subCost = subModels.reduce((a, m) => a + m.cost, 0);
  const subIn = subModels.reduce((a, m) => a + m.input, 0);
  const subCr = subModels.reduce((a, m) => a + m.cache_read, 0);
  const subHit = pct(subCr, subCr + subIn);
  const subSteps = subModels.reduce((a, m) => a + m.steps, 0);
  const subFreshPerStep = subSteps ? subIn / subSteps : 0;
  const mainModels = o.models.filter((m) => !m.is_sub);
  const mainSteps = mainModels.reduce((a, m) => a + m.steps, 0);
  const mainIn = mainModels.reduce((a, m) => a + m.input, 0);
  const mainHit = pct(mainModels.reduce((a, m) => a + m.cache_read, 0), mainModels.reduce((a, m) => a + m.cache_read, 0) + mainIn);
  const mainFreshPerStep = mainSteps ? mainIn / mainSteps : 0;

  if (k.cost > 0 && pct(subCost, k.cost) > 20) {
    const r7 = db.prepare(`
      SELECT COUNT(*) steps, COALESCE(SUM(st.cost),0) cost,
             COALESCE(SUM(st.input),0) input, COALESCE(SUM(st.cache_read),0) cache_read
      FROM steps st LEFT JOIN sessions s ON s.id=st.session_id
      WHERE st.ts >= ? AND st.ts < ? AND st.kind='assistant' AND s.parent_id IS NOT NULL
    `).get(nowSince7d, now);
    const r7Share = pct(r7.cost, recentTotals.cost);
    out.push(finding({
      id: "R1",
      severity: "medium",
      title: "子代理成本占比与缓存命中差",
      summary: `子代理贡献 ${pct(subCost, k.cost).toFixed(0)}% 的模型步成本，缓存命中 ${subHit.toFixed(1)}%（主会话 ${mainHit.toFixed(1)}%）。每步 fresh input：子代理 ${(subFreshPerStep / 1000).toFixed(1)}K，主会话 ${(mainFreshPerStep / 1000).toFixed(1)}K。`,
      evidence: [
        { label: "子代理成本", value: `$${subCost.toFixed(2)} / $${k.cost.toFixed(2)}` },
        { label: "子代理步数", value: String(subSteps) },
        { label: "缓存命中", value: `子 ${subHit.toFixed(1)}% · 主 ${mainHit.toFixed(1)}%` },
        { label: "每步 fresh input", value: `子 ${(subFreshPerStep / 1000).toFixed(1)}K · 主 ${(mainFreshPerStep / 1000).toFixed(1)}K` },
      ],
      direction:
        "可以尝试的方向（均未验证）：(a) 降低子代理每步的 fresh input——限制 explore 的读取范围、缩小工具输出、把长任务拆成更短子任务；(b) 按子代理类型分别观察缓存命中，而不是直接整体切换渠道。若某些子代理当前运行在独立渠道，把它们合回主渠道可能同时降低主会话命中，需要先用对照验证再调整路由。",
      validation: {
        hypothesis: "子代理命中的瓶颈是每步 fresh input 过大（上下文/工具输出），而不是渠道本身。",
        method: "拆出同类子代理任务做 A/B：A 组限制工具输出与读取范围，B 组保持现状；两组使用相同模型与渠道。",
        metric: "子代理 cache_hit、每步 fresh input、子代理成本/任务完成数；同时观察主会话 cache_hit 是否受影响。",
        window: "至少 2 周或各 30 个同类任务，样本不足时明确标注为不足。",
        rollback: "命中未提升或任务质量下降即回滚，不改动主渠道配置。",
      },
      confidence: { level: "low", reason: "只观察了成本与命中差异，未定位到具体是上下文长度、工具输出还是渠道造成的。" },
      recent: {
        windowDays: 7,
        active: r7.steps > 0 && r7Share > 20,
        label: "近 7 天子代理成本占比",
        value: `${r7Share.toFixed(1)}%（hit ${pct(r7.cache_read, r7.cache_read + r7.input).toFixed(1)}%，${r7.steps} 步）`,
      },
    }));
  }

  const s = o.series;
  // 固定检查“最近一个完整本地日”，而不是跳过零使用日去复用更早的异常日
  const yKey = addDayKey(dayKey(now), -1);
  const dayIdx = new Map(s.labels.map((label, i) => [label, i]));
  const yIdx = dayIdx.has(yKey) ? dayIdx.get(yKey) : -1;
  const dayInput = yIdx >= 0 ? s.input[yIdx] : 0;
  const dayHit = yIdx >= 0 ? s.hit[yIdx] : null;
  const hist = s.labels
    .map((label, i) => ({ label, input: s.input[i] }))
    .filter((d) => d.label < yKey && d.input > 0)
    .map((d) => d.input)
    .sort((a, b) => a - b);
  if (dayInput > 0 && hist.length >= 8) {
    const median = hist[Math.floor(hist.length / 2)] || 0;
    const ratio = median ? dayInput / median : 1;
    if (ratio > 2 || (dayHit != null && dayHit < 70)) {
      const top = o.sessions[0];
      out.push(finding({
        id: "R2",
        severity: "medium",
        title: "单日输入量偏离历史区间",
        summary: `${yKey} 的 fresh input 为 ${(dayInput / 1e6).toFixed(1)}M，是前 ${hist.length} 个有数据日中位数的 ${ratio.toFixed(1)} 倍；当日缓存命中 ${dayHit ?? "—"}%。`,
        evidence: [
          { label: "当日输入", value: `${(dayInput / 1e6).toFixed(1)}M` },
          { label: "历史中位数", value: `${(median / 1e6).toFixed(1)}M` },
          { label: "当日缓存命中", value: `${dayHit ?? "—"}%` },
          { label: "近期成本最高会话（当前窗口）", value: top ? `${top.title || top.id}（$${top.cost.toFixed(2)}）` : "—" },
        ],
        direction:
          "先定位再改：按当日会话、模型、压缩次数拆解，判断是 provider/渠道切换、超长会话、重复上下文注入，还是一次性大任务。只有在定位到可复现原因后再改配置。",
        validation: {
          hypothesis: "该日输入尖峰由单一会话或单次渠道切换造成，可复现。",
          method: "在会话表中按当日筛选，打开成本最高的 1–3 个会话，对照 step 时间线看 fresh input 何时跳变。",
          metric: "该会话每步 prompt token 增量、压缩次数、渠道与模型是否中途变化。",
          window: "单日回溯，不需要长期实验。",
          rollback: "仅诊断，不改配置。",
        },
        confidence: { level: "medium", reason: "日级聚合可靠，但原因尚未定位。" },
        recent: { windowDays: 1, active: true, label: "当日异常信号", value: `${yKey} 输入为中位 ${ratio.toFixed(1)} 倍${dayHit != null ? `，hit ${dayHit}%` : ""}` },
      }));
    }
  }

  const highCost = o.models.filter((m) => m.cost > 0).sort((a, b) => b.cost - a.cost)[0];
  if (highCost) {
    const row = db.prepare(`
      SELECT COUNT(*) c, COALESCE(SUM(st.output),0) out, COALESCE(SUM(st.input),0) inp,
             COALESCE(SUM(st.cost),0) cost
      FROM steps st LEFT JOIN sessions s ON s.id=st.session_id
      WHERE st.ts >= ? AND st.ts < ? AND st.kind='assistant' AND st.provider=? AND st.model=? AND COALESCE(st.variant,'')=COALESCE(?,'')
        AND (s.parent_id IS NULL) = ? AND st.output < 100
    `).get(since, now, highCost.provider, highCost.model, highCost.variant || "", highCost.is_sub ? 0 : 1);
    const share = pct(row.c, highCost.steps);
    if (share > 15 && highCost.cost > k.cost * 0.3) {
      const r7 = db.prepare(`
        SELECT COUNT(*) c, COALESCE(SUM(CASE WHEN st.output < 100 THEN 1 ELSE 0 END),0) short_c,
               COALESCE(SUM(st.cost),0) cost
        FROM steps st LEFT JOIN sessions s ON s.id=st.session_id
        WHERE st.ts >= ? AND st.ts < ? AND st.kind='assistant' AND st.provider=? AND st.model=? AND COALESCE(st.variant,'')=COALESCE(?,'')
          AND (s.parent_id IS NULL) = ? AND st.output < 100
      `).get(nowSince7d, now, highCost.provider, highCost.model, highCost.variant || "", highCost.is_sub ? 0 : 1);
      const r7All = db.prepare(`
        SELECT COUNT(*) c, COALESCE(SUM(st.cost),0) cost
        FROM steps st LEFT JOIN sessions s ON s.id=st.session_id
        WHERE st.ts >= ? AND st.ts < ? AND st.kind='assistant' AND st.provider=? AND st.model=? AND COALESCE(st.variant,'')=COALESCE(?,'')
          AND (s.parent_id IS NULL) = ?
      `).get(nowSince7d, now, highCost.provider, highCost.model, highCost.variant || "", highCost.is_sub ? 0 : 1);
      const r7Share = pct(r7.c, r7All.c);
      out.push(finding({
        id: "R3",
        severity: "low",
        title: "高价模型上的短输出步",
        summary: `${highCost.provider}/${highCost.model}（${highCost.is_sub ? "子代理" : "主会话"}）占 ${pct(highCost.cost, k.cost).toFixed(0)}% 成本，其中 ${share.toFixed(0)}% 的步输出不足 100 token，这些步合计 $${row.cost.toFixed(2)}。`,
        evidence: [
          { label: "模型", value: `${highCost.provider}/${highCost.model}` },
          { label: "成本", value: `$${highCost.cost.toFixed(2)}（${pct(highCost.cost, k.cost).toFixed(0)}%）` },
          { label: "短输出步", value: `${row.c} / ${highCost.steps}` },
          { label: "这些步的成本", value: `$${row.cost.toFixed(2)}` },
        ],
        direction:
          "短输出不等于可路由：先抽样判断这些步是工具调用前的思考步（不可拆）、标题/摘要生成（可拆），还是简单问答。只有确认可拆的部分才考虑下放到低价模型。",
        validation: {
          hypothesis: "存在一批可独立路由到低价模型、且不影响任务质量的短输出步。",
          method: "从这些步中抽样 20 条，按会话打开查看上下文与产出；对可拆类型做单点替换试跑。",
          metric: "替换后同类任务的完成率、重试次数与每任务成本。",
          window: "单点试跑 1 周，样本 ≥ 20 次。",
          rollback: "完成率下降或重试上升即回滚。",
        },
        confidence: { level: "low", reason: "短输出可能来自不可拆分的中间步，尚未抽样确认。" },
        recent: {
          windowDays: 7,
          active: r7All.c > 0 && r7Share > 15 && r7All.cost > recentTotals.cost * 0.3,
          label: "近 7 天短输出步",
          value: `${r7Share.toFixed(0)}%（${r7.c}/${r7All.c} 步）`,
        },
      }));
    }
  }

  if (pct(o.compactions.cost, k.cost + o.compactions.cost) > 2.5) {
    const c7 = db.prepare(`SELECT COUNT(*) c, COALESCE(SUM(cost),0) cost FROM steps WHERE ts >= ? AND ts < ? AND kind='compaction'`).get(nowSince7d, now);
    const c7Share = pct(c7.cost, recentTotals.cost + c7.cost);
    out.push(finding({
      id: "R4",
      severity: "medium",
      title: "上下文压缩的频次与成本",
      summary: `30 天内压缩 ${o.compactions.c} 次，成本 $${o.compactions.cost.toFixed(2)}（占助手与压缩合计成本 ${pct(o.compactions.cost, k.cost + o.compactions.cost).toFixed(1)}%），压缩调用缓存命中 ${o.compactions.hit}%。`,
      evidence: [
        { label: "压缩次数", value: String(o.compactions.c) },
        { label: "压缩成本", value: `$${o.compactions.cost.toFixed(2)}` },
        { label: "压缩输入", value: `${(o.compactions.input / 1e6).toFixed(1)}M` },
        { label: "当前工具输出上限", value: "51,200 bytes / 4,000 lines" },
      ],
      direction:
        "压缩贵不贵取决于它替代了什么：如果没有压缩，会话要么更贵要么无法继续。可先看压缩最频繁的会话里，单条工具输出是否长期顶到上限，再决定是收紧输出还是提前新开会话。",
      validation: {
        hypothesis: "高频压缩来自少数超大工具输出，收紧这些输出能减少压缩次数。",
        method: "按会话统计压缩次数与单步最大工具输出，找出 Top 3 会话；在这些场景改用分页读取或 shell 过滤。",
        metric: "同类会话的压缩次数、压缩成本、总成本与任务完成情况。",
        window: "各 10 个同类会话对比。",
        rollback: "若需要更多轮工具调用导致总成本上升，则恢复原策略。",
      },
      confidence: { level: "medium", reason: "压缩量与成本是实测；但压缩是否可避免未验证。" },
      recent: {
        windowDays: 7,
        active: c7.cost > 0 && c7Share > 2.5,
        label: "近 7 天压缩成本占比",
        value: `${c7Share.toFixed(1)}%（$${c7.cost.toFixed(2)}，${c7.c} 次）`,
      },
    }));
  }

  const badTools = o.tools.filter((t) => t.calls >= 30 && (t.errorPct >= 5));
  if (badTools.length) {
    const names = badTools.map((t) => t.tool);
    const ph = names.map(() => "?").join(",");
    const t7 = db.prepare(`
      SELECT tool, COUNT(*) calls, COALESCE(SUM(CASE WHEN status='error' THEN 1 ELSE 0 END),0) errors
      FROM tool_calls WHERE ts >= ? AND ts < ? AND tool IN (${ph}) GROUP BY tool
    `).all(nowSince7d, now, ...names);
    const activeTools = t7.filter((t) => t.calls >= 3 && pct(t.errors, t.calls) >= 5);
    out.push(finding({
      id: "R5",
      severity: "high",
      title: "工具失败集中在少数工具",
      summary: `${badTools.map((t) => `${t.tool} ${t.errorPct}%`).join("、")} 的错误率高于其他工具，合计 ${badTools.reduce((a, t) => a + t.errors, 0)} 次失败。`,
      evidence: badTools.slice(0, 4).map((t) => ({ label: t.tool, value: `${t.errors}/${t.calls} 失败（P95 ${t.p95 ?? "—"}ms）` })),
      direction:
        "patch 的失败样本显示多为 oldString 不匹配或文件已被改动；可尝试强制“先 read 再 patch、缩小补丁范围”。webfetch/websearch 失败集中在传输与解析，属于外部依赖，优先确认是否有可用的降级路径（例如改用 web-browsing-cli 技能）。",
      validation: {
        hypothesis: "patch 失败主要来自未读取最新文件内容，前置 read 能降低失败率。",
        method: "在 AGENTS 规则中加入 patch 前置约束，连续 1 周记录 patch 失败率；同时保留失败样本用于对照。",
        metric: "patch 错误率、每任务 patch 次数、工具总步数。",
        window: "1 周，失败样本 ≥ 30 次。",
        rollback: "错误率未下降或工具步数明显上升则撤销约束。",
      },
      confidence: { level: "medium", reason: "失败类型与样本可查；但“前置 read 能修好”尚未验证。" },
      recent: {
        windowDays: 7,
        active: activeTools.length > 0,
        label: "近 7 天问题工具失败",
        value: activeTools.length ? activeTools.map((t) => `${t.tool} ${t.errors}/${t.calls}`).join("、") : t7.length ? t7.map((t) => `${t.tool} ${t.errors}/${t.calls}`).join("、") : "无调用",
      },
    }));
  }

  const errTypes = o.errors.types || o.errors;  // 兼容旧数据
  const errSources = o.errors.sources || [];
  const errTotal = errTypes.reduce((a, e) => a + e.c, 0);
  if (errTotal > 0) {
    const e7 = db.prepare(`SELECT COUNT(*) c FROM steps WHERE ts >= ? AND ts < ? AND kind='assistant' AND finish='error'`).get(nowSince7d, now);
    const e7Top = db.prepare(`
      SELECT COALESCE(error_type,'unknown') type, COUNT(*) c FROM steps
      WHERE ts >= ? AND ts < ? AND kind='assistant' AND finish='error'
      GROUP BY 1 ORDER BY c DESC LIMIT 1
    `).get(nowSince7d, now);
    const topErr = errTypes[0];
    // 统计错误来源分布，找出问题根因
    const sourceBySession = new Map();
    for (const src of errSources.slice(0, 20)) {
      if (!sourceBySession.has(src.session_id)) sourceBySession.set(src.session_id, []);
      sourceBySession.get(src.session_id).push(src);
    }
    const topSessionWithErrs = errSources.slice(0, 3).map(s => ({
      session: s.session_id?.slice(0, 22) || "未知",
      agent: s.agent || "—",
      model: shortModel(s.model),
      type: s.error_type,
      reason: s.error_msg?.slice(0, 60) || "—"
    }));
    out.push(finding({
      id: "R6",
      severity: topErr.c > k.steps * 0.01 ? "medium" : "low",
      title: "模型错误集中在单一类型",
      summary: `${topErr.type} 出现 ${topErr.c} 次，占全部模型错误的 ${pct(topErr.c, errTotal).toFixed(0)}%；30 天共 ${errTotal} 次错误、${k.retries} 次重试。`,
      evidence: [
        ...errTypes.slice(0, 4).map((e) => ({ label: e.type, value: `${e.c} 次` })),
        { label: "典型错误源", value: topSessionWithErrs.map(s => `${s.session} [${s.model}] ${s.reason}`).join("； ") }
      ],
      direction:
        "先判断错误发生在哪个渠道与时段：invalid-output 多来自流式响应提前结束，transport 来自连接中断，free-limit 来自免费额度用尽。是否由渠道造成，需要用同一模型在不同渠道的表现对照，而不是直接换 provider。",
      validation: {
        hypothesis: "invalid-output 集中在某一渠道或某类长输出请求。",
        method: "按 provider/渠道与时段拆分错误步，取 10 个失败步查看是否同一 finish 原因；如有第二渠道可用，做同期对照。",
        metric: "错误率（按渠道）、重试次数、失败步的平均输出长度。",
        window: "2 周对照。",
        rollback: "仅诊断；若切换渠道需单独实验。",
      },
      confidence: { level: "medium", reason: "错误类型是实测；归因到渠道尚未验证。" },
      recent: {
        windowDays: 7,
        active: e7.c > 0,
        label: "近 7 天模型错误",
        value: e7.c > 0 ? `${e7.c} 次（${e7Top ? e7Top.type + " " + e7Top.c + " 次" : "—"}）` : "0 次",
      },
    }));
  }

  const badSkills = o.skills.used.filter((s) => s.errors > 0 && s.errors === s.calls);
  const unusedRatio = o.skills.installed.length ? pct(o.skills.unused.length, o.skills.installed.length) : 0;
  if (badSkills.length || unusedRatio > 60) {
    const sk7 = db.prepare(`
      SELECT COUNT(*) calls, COALESCE(SUM(CASE WHEN status='error' THEN 1 ELSE 0 END),0) errors
      FROM tool_calls WHERE tool='skill' AND ts >= ? AND ts < ?
    `).get(nowSince7d, now);
    const used7 = new Set(db.prepare(`
      SELECT DISTINCT target FROM tool_calls WHERE tool='skill' AND target IS NOT NULL AND ts >= ? AND ts < ?
    `).all(nowSince7d, now).map((r) => r.target));
    const unused7 = o.skills.installed.filter((name) => !used7.has(name));
    const unused7Ratio = o.skills.installed.length ? pct(unused7.length, o.skills.installed.length) : 0;
    out.push(finding({
      id: "R7",
      severity: badSkills.length ? "high" : "low",
      title: "Skill 使用与失败",
      summary: `${o.skills.installed.length} 个已安装 skill 中 ${o.skills.used.length} 个在窗口内被调用，闲置 ${o.skills.unused.length} 个；${badSkills.length} 个 skill 调用全部失败。`,
      evidence: [
        ...badSkills.map((s) => ({ label: s.id, value: `${s.errors}/${s.calls} 失败：${(s.sample || "").slice(0, 80)}` })),
        { label: "闲置 skill", value: `${o.skills.unused.length} 个（${unusedRatio.toFixed(0)}%）` },
      ],
      direction:
        "失败项的错误消息直接指出“Unable to load skill”，说明调用方把 agent 名当成了 skill 名；这是可以确认的配置/提示问题。闲置 skill 是否值得清理，取决于它们是否增加了工具描述开销——这一点当前数据无法证明，需要实测上下文 token 变化。",
      validation: {
        hypothesis: "修正 skill/agent 名称边界后，相关失败消失；清理闲置 skill 能降低系统提示 token。",
        method: "先修名称边界并观察 1 周失败数；清理前后各记录一次新会话的首步 prompt token 与系统提示长度。",
        metric: "skill 调用失败数、首步 fresh input、系统提示 token（可从 step 的 input 推断）。",
        window: "名称修复 1 周；清理前后各 5 个新会话。",
        rollback: "若清理后需要频繁重新安装，则恢复。",
      },
      confidence: { level: "high", reason: "失败原因在错误消息中直接可见；闲置成本属于推断。" },
      recent: {
        windowDays: 7,
        active: sk7.errors > 0 || (o.skills.installed.length > 0 && unused7Ratio > 60),
        label: "近 7 天 Skill 使用",
        value: `失败 ${sk7.errors} 次 · 闲置 ${unused7.length}/${o.skills.installed.length}`,
      },
    }));
  }

  const w = o.extensions.warming;
  if (w.stopped > 0 || (w.hit + w.miss > 0 && pct(w.hit, w.hit + w.miss) < 60)) {
    const w7rows = db.prepare(`
      SELECT event, COUNT(*) c FROM extension_events
      WHERE extension='warming' AND ts >= ? AND ts < ? GROUP BY event
    `).all(nowSince7d, now);
    const w7 = { hit: 0, miss: 0, stopped: 0, error: 0 };
    for (const r of w7rows) {
      if (r.event === "stopped_after_consecutive_misses") w7.stopped = r.c;
      else if (r.event in w7) w7[r.event] = r.c;
    }
    const w7Total = w7.hit + w7.miss;
    const w7HitPct = pct(w7.hit, w7Total);
    const w7Active = w7.stopped > 0 || (w7Total > 0 && w7HitPct < 60);
    out.push(finding({
      id: "R8",
      severity: "medium",
      title: "缓存预热插件的命中与成本",
      summary: `预热结果：hit ${w.hit}、miss ${w.miss}、连续 miss 停止 ${w.stopped}、error ${w.error}。`,
      evidence: [
        { label: "命中率", value: `${pct(w.hit, w.hit + w.miss).toFixed(1)}%` },
        { label: "连续 miss 停止", value: String(w.stopped) },
        { label: "记录条数", value: String(w.hit + w.miss + w.stopped + w.error) },
      ],
      direction:
        "预热请求本身也消耗 token。要判断它是否划算，需要把预热请求的 token 成本与它带来的 cache.read 增量放在同一会话里比较；当前 warming 日志只记录命中结果，不记录每次预热的 token，因此还不能下结论。",
      validation: {
        hypothesis: "预热在长会话中净收益为正，在短会话中为负。",
        method: "给 warming 日志补充每次请求的 tokens 与 cost（需要改插件），再按会话时长分组对比。",
        metric: "预热请求 token 成本 / 命中的 cache.read；按会话长度分桶。",
        window: "2 周。",
        rollback: "若净收益为负，降低预热频率或仅对长会话启用。",
      },
      confidence: { level: "low", reason: "缺少预热请求的 token 成本，收益未被量化。" },
      recent: {
        windowDays: 7,
        active: w7Active,
        label: "近 7 天预热结果",
        value: `hit ${w7.hit} · miss ${w7.miss} · 停止 ${w7.stopped} · error ${w7.error}${w7Total ? ` · 命中 ${w7HitPct.toFixed(1)}%` : ""}`,
      },
    }));
  }

  if (!opts.historical && o.extensions.health?.pluginErrors > 0) {
    out.push(finding({
      id: "R9",
      severity: "medium",
      title: "插件/服务日志存在错误",
      summary: `最近的 OpenCode 日志中检测到 ${o.extensions.health.pluginErrors} 条插件/MCP 相关 ERROR、${o.extensions.health.pluginWarns} 条 WARN。`,
      evidence: (o.extensions.health.samples || []).slice(0, 2).map((s, i) => ({ label: `样本 ${i + 1}`, value: s })),
      direction: "按日志中的插件名逐项排查；若是可选插件，先禁用并观察是否复现，再决定修复或移除。",
      validation: {
        hypothesis: "错误可在禁用对应插件后消失，且不影响会话功能。",
        method: "单插件禁用 1 天，对比日志错误数与会话功能。",
        metric: "插件相关 ERROR/WARN 数、会话失败率。",
        window: "1 天 × 单个插件。",
        rollback: "功能受影响即恢复启用。",
      },
      confidence: { level: "medium", reason: "日志证据直接，但错误影响范围未评估。" },
      recent: {
        windowDays: 0,
        active: true,
        label: "当前 OpenCode 日志",
        value: `ERROR ${o.extensions.health.pluginErrors} · WARN ${o.extensions.health.pluginWarns}`,
      },
    }));
  }

  const freeLimit = errTypes.find((e) => e.type === "provider.free-limit");
  if (freeLimit?.c) {
    const f7 = db.prepare(`SELECT COUNT(*) c FROM steps WHERE ts >= ? AND ts < ? AND kind='assistant' AND finish='error' AND error_type='provider.free-limit'`).get(nowSince7d, now);
    out.push(finding({
      id: "R10",
      severity: "low",
      title: "免费额度错误",
      summary: `30 天出现 ${freeLimit.c} 次 provider.free-limit。`,
      evidence: [{ label: "错误次数", value: String(freeLimit.c) }],
      direction:
        "免费额度错误本身说明请求超出了额度，但不一定造成额外成本（失败请求通常不计费）。是否需要调整，取决于这些请求原本用于什么任务：长任务更适合付费渠道，短任务可继续留在免费额度。",
      validation: {
        hypothesis: "free-limit 集中在长任务，改为付费渠道后净成本不升反降（减少重试）。",
        method: "取出现 free-limit 的会话，查看任务时长与重试次数，再做单任务对照。",
        metric: "错误次数、重试次数、相同任务的总成本。",
        window: "单任务对照，样本 ≥ 10。",
        rollback: "若付费成本高于重试成本，则保持现状。",
      },
      confidence: { level: "low", reason: "未区分是免费额度耗尽还是配置错误，也未核算重试成本。" },
      recent: {
        windowDays: 7,
        active: f7.c > 0,
        label: "近 7 天免费额度错误",
        value: `${f7.c} 次`,
      },
    }));
  }

  return { generatedAt: now, window: { since, asOf: now }, findings: out, overview: o };
}

/* --------------------------- daily insight state --------------------------- */

function recentOfRow(r) {
  if (!r || !r.recent_label) return null;
  return { label: r.recent_label, value: r.recent_value || "—" };
}

/**
 * Daily snapshots of the 10 rules, keyed by local completed day.
 * Each completed day D is evaluated as of D+1 00:00:05 local time so R2 ("last completed day")
 * refers to D. Missing days are backfilled once (up to 30 completed days), then each new day
 * only adds one snapshot. Findings are never deleted: resolved items stay in "观察中".
 */
// Bump when rule/recent semantics change so derived daily snapshots are rebuilt instead of mixed.
const SNAPSHOT_VERSION = "3";

export function runInsightDaily(db, now = Date.now()) {
  const ver = db.prepare("SELECT value FROM meta WHERE key='insight_daily_version'").get();
  if (!ver || ver.value !== SNAPSHOT_VERSION) {
    // Keep prior snapshots intact; new rule versions are embedded in finding_json.
    db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('insight_daily_version',?)").run(SNAPSHOT_VERSION);
  }
  const todayKey = dayKey(now);
  const yesterday = addDayKey(todayKey, -1);
  const existing = new Set(db.prepare("SELECT DISTINCT day FROM insight_daily").all().map((r) => r.day));
  const minRow = db.prepare("SELECT MIN(ts) m FROM steps WHERE kind='assistant'").get();
  let startDay = minRow?.m ? dayKey(minRow.m) : yesterday;
  const floor = addDayKey(todayKey, -30);
  if (startDay < floor) startDay = floor;
  if (startDay > yesterday) startDay = yesterday;
  const missing = [];
  for (let d = startDay; d <= yesterday; d = addDayKey(d, 1)) if (!existing.has(d)) missing.push(d);
  if (!missing.length) return { added: 0 };

  const ins = db.prepare(`
    INSERT OR REPLACE INTO insight_daily
      (day, finding_id, triggered, recent_active, severity, summary, recent_label, recent_value, finding_json, evaluated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)
  `);
  db.exec("BEGIN");
  try {
    for (const day of missing) {
      const asOf = dayStartMs(addDayKey(day, 1)) + 5000;
      const snap = analyze(db, asOf, { historical: true });
      const byId = new Map(snap.findings.map((f) => [f.id, f]));
      for (const rule of INSIGHT_RULES) {
        if (rule.id === "R9") {
          // Log tail is current-only; historical days are unknown rather than fabricated.
          ins.run(day, rule.id, null, null, null, null, null, null, null, now);
          continue;
        }
        const f = byId.get(rule.id);
        if (!f) {
          ins.run(day, rule.id, 0, 0, null, null, null, null, null, now);
          continue;
        }
        const recentActive = f.recent ? (f.recent.active ? 1 : 0) : 1;
        ins.run(day, rule.id, 1, recentActive, f.severity || rule.severity, f.summary || null,
          f.recent?.label || null, f.recent?.value || null, JSON.stringify(f), now);
      }
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return { added: missing.length, from: missing[0], to: missing[missing.length - 1] };
}

function lifecycleFor(id, liveF, rows, todayKey) {
  // R2 already reports the last completed day; live evaluation on day D+1 repeats D's snapshot.
  const useLive = id !== "R2";
  const seq = rows.filter((r) => r.day < todayKey).map((r) => ({
    day: r.day,
    triggered: r.triggered == null ? null : r.triggered === 1 ? 1 : 0,
    unknown: r.triggered == null,
    active: r.triggered === 1 && r.recent_active !== 0,
  }));
  if (useLive) {
    const liveTriggered = !!liveF;
    const liveRecent = liveF ? (liveF.recent ? liveF.recent.active !== false : true) : false;
    seq.push({
      day: todayKey, live: true, unknown: false,
      triggered: liveTriggered ? 1 : 0,
      active: liveTriggered && liveRecent,
    });
  }
  if (!seq.length) return null;
  const known = seq.filter((x) => !x.unknown);
  const everTriggered = known.some((x) => x.triggered === 1);
  const everActive = known.some((x) => x.active);
  if (!everTriggered && !everActive && !liveF) return null;

  let activeStreak = 0;
  for (let i = known.length - 1; i >= 0; i--) { if (known[i].active) activeStreak++; else break; }
  let clearStreak = 0;
  for (let i = known.length - 1; i >= 0; i--) { if (!known[i].active) clearStreak++; else break; }
  const activeNow = known.length ? known[known.length - 1].active : false;
  const earlierKnown = seq.slice(0, -1).filter((x) => !x.unknown);
  const earlierTriggered = earlierKnown.some((x) => x.triggered === 1);
  const earlierActive = earlierKnown.some((x) => x.active);

  let status;
  if (activeNow) {
    if (!earlierTriggered) status = "new";
    else if (earlierActive) {
      const lastPrefix = earlierKnown[earlierKnown.length - 1];
      status = lastPrefix && !lastPrefix.active ? "recurring" : "active";
    } else status = "active";
  } else if (everTriggered || everActive || liveF) {
    status = clearStreak <= 2 ? "resolved" : "observing";
  } else {
    return null;
  }

  const firstSeen = known.find((x) => x.triggered === 1);
  let lastActiveDay = null, lastTriggeredDay = null;
  for (let i = seq.length - 1; i >= 0; i--) {
    if (!lastActiveDay && seq[i].active) lastActiveDay = seq[i].day;
    if (!lastTriggeredDay && seq[i].triggered === 1) lastTriggeredDay = seq[i].day;
    if (lastActiveDay && lastTriggeredDay) break;
  }
  const lastHist = rows.length ? rows[rows.length - 1] : null;
  const recent = liveF?.recent || recentOfRow([...rows].reverse().find((r) => r.recent_label));
  return {
    status,
    activeNow,
    firstSeenDay: firstSeen?.day || null,
    lastActiveDay,
    lastTriggeredDay,
    activeStreak,
    clearStreak,
    rollingResidual: !activeNow && !!lastHist && lastHist.triggered === 1 && lastHist.recent_active === 0,
    recent,
    days: seq.slice(-14).map((x) => ({ day: x.day, active: x.active, triggered: x.triggered === 1, live: !!x.live, unknown: x.unknown })),
  };
}

const LIFE_ORDER = { new: 0, recurring: 1, active: 2, resolved: 3, observing: 4 };
const SEV_ORDER = { high: 0, medium: 1, low: 2 };

/**
 * Live 30d analysis merged with persisted daily lifecycle.
 * Active/new/recurring findings come first; resolved/observing findings stay visible for follow-up.
 */
export function insightReport(db, now = Date.now()) {
  runInsightDaily(db, now);
  const live = analyze(db, now);
  const todayKey = dayKey(now);
  const liveById = new Map(live.findings.map((f) => [f.id, f]));
  const allRows = db.prepare("SELECT * FROM insight_daily WHERE day < ? ORDER BY day").all(todayKey);
  const byId = new Map();
  for (const r of allRows) {
    if (!byId.has(r.finding_id)) byId.set(r.finding_id, []);
    byId.get(r.finding_id).push(r);
  }
  const findings = [];
  for (const rule of INSIGHT_RULES) {
    const rows = byId.get(rule.id) || [];
    const liveF = liveById.get(rule.id) || null;
    const lc = lifecycleFor(rule.id, liveF, rows, todayKey);
    if (!lc) continue;
    let base = liveF;
    if (!base) {
      const last = [...rows].reverse().find((r) => r.finding_json);
    if (last) {
      try {
        base = JSON.parse(last.finding_json);
        if (!base.ruleVersion) base = { ...base, legacy: true };
      } catch { base = null; }
    }
    }
    if (!base) base = { id: rule.id, title: rule.title, severity: rule.severity, summary: "", evidence: [], direction: "", validation: {}, confidence: { level: "low", reason: "" } };
    findings.push({ ...base, id: rule.id, title: base.title || rule.title, lifecycle: lc, live: !!liveF, stale: !liveF });
  }
  findings.sort((a, b) =>
    (LIFE_ORDER[a.lifecycle.status] ?? 9) - (LIFE_ORDER[b.lifecycle.status] ?? 9)
    || (SEV_ORDER[a.severity] ?? 9) - (SEV_ORDER[b.severity] ?? 9)
    || String(a.id).localeCompare(String(b.id)));
  const lastDay = allRows.length ? allRows[allRows.length - 1].day : null;
  const daySet = new Set(allRows.map((r) => r.day));
  return {
    generatedAt: live.generatedAt,
    window: live.window,
    findings,
    overview: live.overview,
    daily: { today: todayKey, latestCompletedDay: lastDay, snapshotDays: daySet.size },
  };
}
