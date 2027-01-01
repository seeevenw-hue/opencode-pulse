const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const PROJECT_PAGES_DEFAULT = { assessment: 1, repo: 1, plans: 1, checklist: 1, iterations: 1, sessions: 1, models: 1, tools: 1 };
const PROJECT_TABS = [["assessment", "完成度"], ["repo", "仓库"], ["plans", "计划"], ["iterations", "迭代"], ["sessions", "会话"], ["models", "模型渠道"], ["tools", "工具"]];
const RANGES = ["24h", "7d", "30d", "90d"];
const savedRange = localStorage.getItem("pulse.range");

const state = {
  range: RANGES.includes(savedRange) ? savedRange : "7d",
  tab: "overview",
  sev: "all",
  data: null,
  dataRange: null,
  findings: [],
  loading: false,
  chart: {},
  drawerChart: null,
  currentSession: null,
  sessionOrigin: null,
  sessionListSnapshot: null,
  sessionDetail: null,
  toolPage: 1,
  tableSort: {},
  drawerTab: "capabilities",
  drawerPages: { capabilities: 1, tools: 1, children: 1, errors: 1 },
  sessionPage: 1,
  sessionQuery: "",
  sessionRows: [],
  sessionError: false,
  sessionRequest: 0,
  drawerRequest: 0,
  drawerTrigger: null,
  currentProject: null,
  project: null,
  projectTab: "assessment",
  projectPages: { ...PROJECT_PAGES_DEFAULT },
  projectRequest: 0,
  projectEditId: null,
  projectFilter: null,
  projectOrigin: null,
  strategy: null,
  strategyAt: 0,
  strategyScope: null,
  strategyRequest: null,
  strategyDetail: null,
  configRequest: 0,
};

const theme = getComputedStyle(document.documentElement);
const color = (name) => theme.getPropertyValue(`--${name}`).trim();
const COLORS = {
  main: color("accent"),
  sub: color("sub"),
  accent: color("accent"),
  green: color("green"),
  rose: color("rose"),
  amber: color("amber"),
  lime: color("green"),
  grid: color("line-soft"),
  text: color("muted"),
};

/* ------------------------------- format ------------------------------- */

function money(n) {
  if (n == null || Number.isNaN(n)) return "—";
  if (n === 0) return "$0";
  if (n < 0.01) return `$${n.toFixed(4)}`;
  if (n < 1) return `$${n.toFixed(3)}`;
  return `$${n.toFixed(2)}`;
}
function int(n) {
  if (n == null) return "—";
  return new Intl.NumberFormat("en-US").format(Math.round(n));
}
function tok(n) {
  if (n == null) return "—";
  const v = Math.abs(n);
  if (v >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(Math.round(n));
}
function pct(n, digits = 1) {
  if (n == null || Number.isNaN(n)) return "—";
  return `${n.toFixed(digits)}%`;
}
function dur(ms) {
  if (ms == null || Number.isNaN(ms)) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  return `${(ms / 60000).toFixed(1)}m`;
}
function formatTimestamp(ts, missing = "—") {
  if (ts == null || ts === "") return missing;
  const date = new Date(ts);
  if (!Number.isFinite(date.getTime())) return missing;
  const pad = (value) => String(value).padStart(2, "0");
  const day = `${String(date.getFullYear()).padStart(4, "0")}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function shortModel(m) {
  if (!m) return "—";
  return m.replace(/^[^/]+\//, "");
}
function bucketTimestamp(label) {
  return label.includes("T") ? `${label.replace("T", " ")}:00` : `${label} 00:00:00`;
}
function bucketTicks(labels, maxTicksLimit) {
  const hourly = labels[0]?.includes("T");
  return {
    color: COLORS.text, maxRotation: 0, autoSkip: true, maxTicksLimit,
    callback(value) {
      const label = this.getLabelForValue(value);
      return hourly ? label.slice(11, 16) : label.slice(5, 10);
    },
  };
}
function delta(cur, prev, { inverse = false, unit = "pct" } = {}) {
  if (prev == null || cur == null) return { text: "—", cls: "" };
  if (unit === "pp") {
    const d = cur - prev;
    return { text: `${d >= 0 ? "+" : ""}${d.toFixed(1)}%`, cls: d === 0 ? "" : (inverse ? d < 0 : d > 0) ? "good" : "bad" };
  }
  if (!prev) return { text: "—", cls: "" };
  const d = ((cur - prev) / prev) * 100;
  return { text: `${d >= 0 ? "+" : ""}${d.toFixed(0)}%`, cls: d === 0 ? "" : (inverse ? d < 0 : d > 0) ? "good" : "bad" };
}

function sortTable(table, col, type = "number", direction = "desc") {
  const body = table?.tBodies?.[0];
  if (!body) return;
  const rows = [...body.rows];
  const value = (row) => {
    const raw = row.cells[col]?.dataset.sortValue ?? row.cells[col]?.textContent ?? "";
    if (type === "date" || type === "number") return Number(raw.replace(/[^0-9.+-]/g, "")) || 0;
    return raw.trim().toLowerCase();
  };
  rows.sort((a, b) => {
    const av = value(a), bv = value(b);
    const result = type === "text" ? av.localeCompare(bv, "zh-CN") : av - bv;
    return direction === "asc" ? result : -result;
  });
  rows.forEach((row) => body.appendChild(row));
}

function applySavedSort(table) {
  const saved = state.tableSort[table?.id];
  if (!saved) return;
  const head = table.querySelector(`th[data-sort-col="${saved.col}"]`);
  if (head) sortTable(table, saved.col, saved.type, saved.direction);
}

function sortableHeader(label, col, type = "number", direction = "desc", cls = "") {
  return `<th class="sortable ${cls}" data-sort-col="${col}" data-sort-type="${type}" data-sort-direction="${direction}" title="点击排序">${label} ↕</th>`;
}

function cacheWithDelta(hit, previousHit) {
  const change = delta(hit, previousHit, { unit: "pp" });
  return `${pct(hit)}${change.text === "—" ? "" : ` <span class="cache-delta ${change.cls}">· ${change.text}</span>`}`;
}

function compactionShare(o) {
  const total = o.kpis.cost + o.compactions.cost;
  return total > 0 ? o.compactions.cost / total * 100 : null;
}

function sessionCsv(rows, range) {
  const cell = (value) => {
    let text = String(value ?? "");
    if (/^[\s\uFEFF]*[=+\-@]/.test(text) || /^[\t\r\n]/.test(text)) text = "'" + text;
    return `"${text.replace(/"/g, '""')}"`;
  };
  const header = ["时间范围", "会话ID", "标题", "Agent", "最近执行模型", "助手成本_USD", "压缩成本_USD", "合计成本_USD", "助手步数", "缓存命中_%", "助手错误数", "最近活动_ISO"];
  const lines = rows.map((row) => [range, row.id, row.title, row.agent, row.model, row.cost, row.compaction_cost || 0, Number(((row.cost || 0) + (row.compaction_cost || 0)).toFixed(8)), row.steps, row.hit, row.errors, row.last ? new Date(row.last).toISOString() : ""]);
  return "\uFEFF" + [header, ...lines].map((line) => line.map(cell).join(",")).join("\r\n");
}

function sparkline(values, color = COLORS.accent, width = 92, height = 28) {
  const clean = values.map((v) => (v == null ? 0 : v));
  if (!clean.length) return "";
  const max = Math.max(...clean, 0.0001);
  const min = Math.min(...clean, 0);
  const span = max - min || 1;
  const step = width / Math.max(1, clean.length - 1);
  const pts = clean.map((v, i) => [i * step, height - 3 - ((v - min) / span) * (height - 6)]);
  const line = pts.map((p, i) => `${i === 0 ? "M" : "L"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
  const area = `${line} L${width},${height} L0,${height} Z`;
  return `<svg class="spark" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none">
    <path d="${area}" fill="${color}" opacity=".10"></path>
    <path d="${line}" fill="none" stroke="${color}" stroke-width="1.4" stroke-linejoin="round"></path>
  </svg>`;
}

/* ------------------------------- charts ------------------------------- */

Chart.defaults.color = COLORS.text;
Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
Chart.defaults.font.size = 11;
Chart.defaults.borderColor = COLORS.grid;
Chart.defaults.plugins.legend.labels.usePointStyle = true;
Chart.defaults.plugins.legend.labels.boxWidth = 7;
Chart.defaults.plugins.legend.labels.boxHeight = 7;
Chart.defaults.plugins.tooltip.backgroundColor = color("panel");
Chart.defaults.plugins.tooltip.borderColor = color("control-line");
Chart.defaults.plugins.tooltip.borderWidth = 1;
Chart.defaults.plugins.tooltip.titleColor = color("text");
Chart.defaults.plugins.tooltip.bodyColor = COLORS.text;
Chart.defaults.plugins.tooltip.padding = 10;
Chart.defaults.plugins.tooltip.cornerRadius = 8;
Chart.defaults.animation = false;

function destroyChart(id) {
  if (state.chart[id]) { state.chart[id].destroy(); delete state.chart[id]; }
}
function makeChart(id, config) {
  const el = document.getElementById(id);
  if (!el) return null;
  destroyChart(id);
  state.chart[id] = new Chart(el, config);
  return state.chart[id];
}
const moneyTick = (v) => (v === 0 ? "$0" : v < 1 ? `$${v.toFixed(2)}` : `$${Math.round(v)}`);
const axis = (extra = {}) => ({
  grid: { color: COLORS.grid, drawTicks: false },
  border: { display: false },
  ticks: { color: COLORS.text, padding: 8 },
  ...extra,
});

function renderCostChart(o) {
  const labels = o.series.labels.map(bucketTimestamp);
  makeChart("costChart", {
    type: "bar",
    data: {
      labels,
      datasets: [
        { type: "bar", label: "主会话", data: o.series.mainCost, backgroundColor: COLORS.main, borderRadius: 3, stack: "cost", barPercentage: .74 },
        { type: "bar", label: "子代理", data: o.series.subCost, backgroundColor: COLORS.sub, borderRadius: 3, stack: "cost", barPercentage: .74 },
        { type: "line", label: "总量", data: o.series.cost, borderColor: color("text"), borderWidth: 1.6, pointRadius: 0, tension: .3 },
      ],
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      scales: {
        x: axis({ stacked: true, ticks: bucketTicks(o.series.labels, 12) }),
        y: axis({ stacked: true, ticks: { color: COLORS.text, callback: moneyTick } }),
      },
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${money(c.parsed.y)}` } },
      },
    },
  });
}

function renderCacheChart(o) {
  makeChart("cacheChart", {
    type: "line",
    data: {
      labels: o.series.labels.map(bucketTimestamp),
      datasets: [
        {
          label: "缓存命中", data: o.series.hit, borderColor: COLORS.accent, borderWidth: 2,
          pointRadius: 0, pointHoverRadius: 3, tension: .32, spanGaps: true,
          fill: true, backgroundColor: (ctx) => {
            const { chart } = ctx; const { ctx: c, chartArea } = chart;
            if (!chartArea) return "rgba(125,211,252,.08)";
            const g = c.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
            g.addColorStop(0, "rgba(125,211,252,.22)"); g.addColorStop(1, "rgba(125,211,252,0)");
            return g;
          },
        },
        { label: "目标", data: o.series.hit.map(() => 80), borderColor: COLORS.amber, borderWidth: 1, borderDash: [4, 4], pointRadius: 0 },
      ],
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      scales: {
        x: axis({ ticks: bucketTicks(o.series.labels, 10) }),
        y: axis({ min: 0, max: 100, ticks: { color: COLORS.text, callback: (v) => `${v}%` } }),
      },
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { label: (c) => (c.dataset.label === "目标" ? "目标 80%" : `命中 ${c.parsed.y?.toFixed(1)}%`) } },
      },
    },
  });
}

function renderTokenChart(o) {
  makeChart("tokenChart", {
    type: "bar",
    data: {
      labels: o.series.labels.map(bucketTimestamp),
      datasets: [
        { type: "bar", label: "缓存复用", data: o.series.cacheRead, backgroundColor: COLORS.main, stack: "tok", borderRadius: 3, barPercentage: .72 },
        { type: "bar", label: "全额输入", data: o.series.input, backgroundColor: COLORS.amber, stack: "tok", borderRadius: 3, barPercentage: .72 },
        { type: "line", label: "输出", data: o.series.output, borderColor: COLORS.lime, borderWidth: 1.6, pointRadius: 0, tension: .3, yAxisID: "y1" },
      ],
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      scales: {
        x: axis({ stacked: true, ticks: bucketTicks(o.series.labels, 10) }),
        y: axis({ stacked: true, ticks: { color: COLORS.text, callback: (v) => tok(v) } }),
        y1: { position: "right", grid: { display: false }, border: { display: false }, ticks: { color: COLORS.lime, callback: (v) => tok(v) } },
      },
      plugins: {
        legend: { position: "bottom", labels: { color: COLORS.text, padding: 12 } },
        tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${tok(c.parsed.y)}` } },
      },
    },
  });
}

/* ------------------------------- overview ------------------------------- */

function renderKpis(o) {
  const k = o.kpis, p = o.prev;
  const errorPerBucket = o.series.errors.map((e, i) => (o.series.steps[i] ? (e / o.series.steps[i]) * 100 : 0));
  const cards = [
    { label: "模型步成本", value: money(k.cost), sub: `${money(k.avgStepCost)} / 步`, d: delta(k.cost, p.cost, { inverse: true }), spark: sparkline(o.series.cost, COLORS.accent) },
    { label: "缓存命中", value: pct(k.cacheHit), sub: `${tok(k.cacheRead)} cache.read`, d: delta(k.cacheHit, p.cacheHit, { unit: "pp" }), spark: sparkline(o.series.hit.map((v) => v ?? 0), COLORS.lime) },
    { label: "模型步", value: int(k.steps), sub: `${int(k.prompts)} 次提示 · ${int(k.sessions)} 个会话`, d: delta(k.steps, p.steps), spark: sparkline(o.series.steps, COLORS.sub) },
    { label: "错误率", value: pct(k.errorRate), sub: `${int(k.errors)} 次错误 · ${int(k.retries)} 次重试`, d: delta(k.errorRate, p.errorRate, { inverse: true, unit: "pp" }), spark: sparkline(errorPerBucket, COLORS.rose) },
  ];
  $("#kpiGrid").innerHTML = cards.map((c) => `
    <div class="kpi">
      <div class="label">${c.label}</div>
      <div class="value">${c.value}</div>
      <div class="kpi-meta">${c.sub}</div>
      <div class="foot">
        <span class="delta ${c.d.cls}">${c.d.text} <span style="color:var(--faint)">vs 上期</span></span>
        ${c.spark}
      </div>
    </div>`).join("");
}

function renderModelMix(o) {
  const rows = [...o.models].sort((a, b) => b.cost - a.cost).slice(0, 7);
  const max = Math.max(...rows.map((r) => r.cost), 0.0001);
  $("#modelMix").innerHTML = rows.map((r) => `
    <div class="mix-row">
      <div class="top">
        <span class="name" title="${esc(r.provider + "/" + r.model)}">${esc(shortModel(r.model))}<small>${esc(r.provider)}${r.variant ? " · " + esc(r.variant) : ""}</small></span>
        <span class="money">${money(r.cost)}</span>
      </div>
      <div class="mix-track"><i class="${r.is_sub ? "sub" : ""}" style="width:${Math.max(2, (r.cost / max) * 100)}%"></i></div>
      <div class="meta"><span>${int(r.steps)} steps · ${r.is_sub ? "子代理" : "主会话"}</span><span>hit ${pct(r.hit)} · err ${r.errors}</span></div>
    </div>`).join("") || `<div class="empty">窗口内没有模型调用</div>`;
}

function renderSignals(o) {
  const topSession = o.sessions[0];
  const worstTool = [...o.tools].filter((t) => t.calls >= 20).sort((a, b) => b.errorPct - a.errorPct)[0];
  const compShare = compactionShare(o);
  const w = o.extensions.warming;
  const wRate = w.hit + w.miss ? (w.hit / (w.hit + w.miss)) * 100 : null;
  const rows = [
    { k: "成本最高会话", s: topSession ? `${topSession.agent} · ${topSession.steps} steps` : "—", v: topSession ? money(topSession.cost) : "—", cls: "warn" },
    { k: "错误率最高工具", s: worstTool ? `${worstTool.tool} · ${worstTool.errors}/${worstTool.calls} 失败 · P95 ${dur(worstTool.p95)}` : "—", v: worstTool ? pct(worstTool.errorPct) : "—", cls: worstTool && worstTool.errorPct >= 10 ? "bad" : "warn" },
    { k: "压缩成本占比", s: `${o.compactions.c} 次 · 分母含助手与压缩成本`, v: pct(compShare), cls: compShare == null ? "" : compShare > 3 ? "bad" : "good" },
    { k: "缓存预热命中", s: `${w.hit} hit / ${w.miss} miss / ${w.stopped} 停止`, v: wRate == null ? "—" : pct(wRate), cls: wRate == null ? "" : wRate >= 70 ? "good" : wRate >= 50 ? "warn" : "bad" },
  ];
  $("#signals").innerHTML = rows.map((r) => `
    <div class="signal"><div class="k">${r.k}<small>${esc(r.s)}</small></div><div class="v ${r.cls}">${r.v}</div></div>`).join("");
}

const CONF_LABEL = { high: "证据强", medium: "证据中", low: "证据弱" };
const LIFE_LABEL = {
  new: { label: "新发现", cls: "new", hint: "最近一次评估首次触发" },
  recurring: { label: "复发", cls: "recurring", hint: "恢复后再次触发" },
  active: { label: "持续中", cls: "active", hint: "今日实时检查与近期指标仍然触发" },
  resolved: { label: "已恢复 · 持续观察", cls: "resolved", hint: "近 1–2 个评估日未再触发；数据无法区分人为修复与自愈" },
  observing: { label: "观察中", cls: "observing", hint: "连续多日未触发，保留记录持续观察" },
};

const SAFE_ERROR_TYPES = new Set([
  "aborted", "timeout", "provider.transport", "provider.invalid-output", "provider.free-limit",
  "provider.rate-limit", "provider.auth", "provider.context-length", "tool.timeout", "tool.exit",
  "unknown", "transport", "response.incomplete", "http.server-error", "gateway.stream-failure",
]);
const safeErrorType = (type) => SAFE_ERROR_TYPES.has(type) ? type : type ? "其他" : "未记录";

function lifecycleHtml(f) {
  const lc = f.lifecycle;
  if (!lc) return `<p class="life-meta">暂无足够的每日快照，不能判断生命周期。</p>`;
  const meta = LIFE_LABEL[lc.status] || { label: lc.status, cls: "", hint: "" };
  const days = (lc.days || []).map((d) => {
    const st = d.unknown ? "unknown" : d.active ? "on" : "off";
    const tip = `${d.day}：${d.unknown ? "无快照（未知）" : d.active ? "触发且近期指标仍异常" : d.triggered ? "历史触发，但近期指标已回落" : "未触发"}${d.live ? "（今日实时）" : ""}`;
    return `<span class="life-day ${st}${d.live ? " live" : ""}" title="${esc(tip)}"></span>`;
  }).join("");
  const progress = lc.activeNow
    ? `已连续 ${lc.activeStreak} 个评估日活跃`
    : `已连续 ${lc.clearStreak} 个评估日未触发`;
  return `<div class="finding-life">
    <div class="finding-life-top">
      <span class="life-badge ${meta.cls}" title="${esc(meta.hint)}">${esc(meta.label)}</span>
      ${lc.recent ? `<span class="life-recent">${esc(lc.recent.label)}：<b>${esc(lc.recent.value)}</b></span>` : ""}
    </div>
    <div class="life-days" aria-label="近 14 个评估日状态">${days}</div>
    <div class="life-meta">每日评估 · 首次 ${esc(lc.firstSeenDay || "—")} · 最近异常活跃 ${esc(lc.lastActiveDay || "—")} · ${progress}${lc.rollingResidual ? " · 30 天滚动窗口仍有残影，以近期指标为准" : ""}</div>
  </div>`;
}

function findingCard(f, full = false) {
  const sev = f.severity;
  const sevLabel = sev === "high" ? "高" : sev === "medium" ? "中" : "低";
  const life = f.lifecycle ? (LIFE_LABEL[f.lifecycle.status] || { label: f.lifecycle.status }) : null;
  const modelErrors = f.id === "R6";
  const skillErrors = f.id === "R7";
  const pluginErrors = f.id === "R9";
  const errorCounts = (f.summary || "").match(/ 出现 \d+ 次，占全部模型错误的 \d+%；30 天共 \d+ 次错误、\d+ 次重试。$/)?.[0];
  const summary = modelErrors ? (errorCounts ? safeErrorType(f.summary.slice(0, -errorCounts.length)) + errorCounts : "错误计数见下方证据。") : f.summary;
  const evidence = pluginErrors ? [{ label: "日志证据", value: "原始日志正文已隐藏；计数见摘要。" }]
    : modelErrors ? f.evidence.filter((e) => /^\d+ 次$/.test(e.value)).map((e) => ({ ...e, label: safeErrorType(e.label) }))
    : skillErrors ? f.evidence.map((e) => ({ ...e, value: e.value.replace(/^(\d+\/\d+ 失败)[：:][\s\S]*$/, "$1") })) : f.evidence;
  if (!full) {
    return `<div class="mini-insight ${sev}" data-goto="insights" tabindex="0" role="button" aria-label="查看洞察：${esc(f.title)}">
      <span class="bar"></span>
      <div><div class="t">${esc(f.title)} ${life ? `<span class="mini-life ${esc(f.lifecycle.status)}">${esc(life.label)}</span>` : ""}</div><div class="d">${esc(summary)}</div></div>
      <span class="sev">${sevLabel}</span>
    </div>`;
  }
  const conf = skillErrors ? { level: "low", reason: "调用失败次数为实测；原因待验证。" } : f.confidence || { level: "low", reason: "" };
  const v = f.validation || {};
  return `<article class="finding ${sev}">
    <div class="finding-top">
      <h3>${esc(f.title)} <span class="sev ${sev}">${sevLabel}</span></h3>
      <span class="conf ${esc(conf.level)}" title="${esc(conf.reason || "")}">${esc(CONF_LABEL[conf.level] || conf.level)}</span>
    </div>
    <p class="summary">${esc(summary)}</p>
    ${lifecycleHtml(f)}
    ${f.lifecycle && !f.live ? `<div class="finding-stale">当前 30 天窗口内未再触发；以下为最近一次触发日（${esc(f.lifecycle.lastTriggeredDay || "—")}）的快照记录，保留用于持续观察。</div>` : ""}
    <div class="evidence">${evidence.map((e) => `<div class="ev"><div class="k">${esc(e.label)}</div><div class="v">${esc(e.value)}</div></div>`).join("")}</div>
    <div class="finding-foot">
      <div class="box"><div class="k">优化方向 · 未验证</div><div class="v">${esc(skillErrors ? "先核对 Skill 安装与调用名称，再结合失败记录验证原因；闲置不等于存在成本。" : f.direction || "")}</div></div>
      <div class="box check"><div class="k">验证方案</div><div class="v">
        ${v.hypothesis ? `<div class="vr"><span>假设</span>${esc(v.hypothesis)}</div>` : ""}
        ${v.method ? `<div class="vr"><span>做法</span>${esc(v.method)}</div>` : ""}
        ${v.metric ? `<div class="vr"><span>指标</span>${esc(v.metric)}</div>` : ""}
        ${v.window ? `<div class="vr"><span>周期</span>${esc(v.window)}</div>` : ""}
        ${v.rollback ? `<div class="vr"><span>回滚</span>${esc(v.rollback)}</div>` : ""}
      </div></div>
    </div>
    <div class="conf-note">${skillErrors ? "调用失败次数为实测；原因待验证。" : `证据强度：${esc(CONF_LABEL[conf.level] || conf.level)}${conf.reason ? " · " + esc(conf.reason) : ""}${f.arithmetic ? " · " + esc(f.arithmetic) : ""}`}</div>
  </article>`;
}

function renderInsightPreview() {
  $("#insightPreview").innerHTML = state.findings.slice(0, 3).map((f) => findingCard(f)).join("") || `<div class="empty">暂无洞察</div>`;
}

function renderOverview(o) {
  $("#overviewStatus").hidden = o.kpis.steps > 0;
  $("#overviewStatus").textContent = "当前窗口没有模型步记录。";
  renderKpis(o);
  renderCostChart(o);
  renderCacheChart(o);
  renderTokenChart(o);
  for (const [id, label, format] of [["costChart", "成本趋势（USD）", money], ["cacheChart", "缓存命中（%）", pct], ["tokenChart", "上下文输入结构（token）", int]]) {
    const details = document.getElementById(`${id}Data`);
    const { labels, datasets } = state.chart[id].data;
    if (details.childElementCount === 0) details.innerHTML = `<summary>查看${label}数据</summary><div class="table-wrap"><table aria-label="${label}"></table></div>`;
    details.querySelector("table").innerHTML = `<thead><tr><th scope="col">时间</th>${datasets.map((d) => `<th scope="col">${esc(d.label)}</th>`).join("")}</tr></thead><tbody>${labels.map((time, i) => `<tr><th scope="row">${esc(time)}</th>${datasets.map((d) => `<td class="num">${d.data[i] == null ? "未记录" : format(d.data[i])}</td>`).join("")}</tr>`).join("")}</tbody>`;
    details.hidden = false;
  }
  renderModelMix(o);
  renderSignals(o);
  renderInsightPreview();
  const errors = Array.isArray(o.errors) ? o.errors : (o.errors?.types || []);
  const totalErrors = errors.reduce((sum, item) => sum + (item.c || 0), 0);
  const summary = $("#overviewErrorSummary");
  if (summary) summary.innerHTML = `<div class="error-summary-head"><strong>${int(totalErrors)} 次模型错误</strong><span>占当前窗口模型步 ${pct(o.kpis.errorRate)}</span><button class="ghost" data-goto="errors">查看错误分析 →</button></div>${errors.slice(0, 4).map((e) => `<div class="error-summary-row"><span class="mono">${esc(e.type)}</span><span>${int(e.c)} 次</span><span>${totalErrors ? pct(e.c / totalErrors * 100) : "0%"}</span></div>`).join("") || `<div class="empty">当前窗口没有模型错误</div>`}`;
  const rec = $("#overviewRecommendations");
  if (rec) rec.innerHTML = configRecommendations(o).slice(0, 2).map((r) => `<article class="recommendation-card"><h3>${esc(r.title)}</h3><div class="recommendation-signal">${esc(r.signal)}</div><p>${esc(r.action)}</p></article>`).join("");
}

function configRecommendations(o) {
  const hit = o.kpis.cacheHit;
  const errors = Array.isArray(o.errors) ? o.errors : (o.errors?.types || []);
  const totalErrors = errors.reduce((sum, item) => sum + (item.c || 0), 0);
  const retryErrors = errors.filter((e) => /rate|429|timeout|overload|unavailable|network/i.test(`${e.type} ${e.sample || ""}`)).reduce((sum, e) => sum + e.c, 0);
  const items = [];
  if (!o.kpis.steps && !o.compactions.c) return [{ title: "当前窗口暂无模型记录", signal: "没有样本，暂不判断缓存与可靠性", cause: "可能尚未使用模型，或采集窗口未覆盖历史数据。", action: "先扩大时间范围，或确认右上角的采集状态；完成一次正常会话后再观察。", config: "请在设置与口径中核对数据来源；没有记录不等于没有费用。" }];
  if (hit != null && hit < 80) items.push({ title: "提升缓存命中", signal: `当前命中率 ${pct(hit)}，低于 80% 参考目标`, cause: "常见可验证因素包括动态内容导致前缀不稳定、请求间上下文差异，或模型 / provider 缓存策略差异。", action: "核对模型是否支持 prompt caching；保持 system prompt、工具定义与稳定上下文前缀一致，把动态内容放到后部。若使用支持缓存预热的扩展，可对高频固定前缀配置预热，并观察 cache.read 与 fresh input 的变化。", config: "优先检查 OpenCode provider/model 配置和已安装 warming 插件的规则；缓存键通常由稳定前缀/请求内容决定，避免把时间戳、随机 ID 等放进可缓存前缀。" });
  if (totalErrors) items.push({ title: "降低模型调用错误", signal: `${int(totalErrors)} 次错误 · ${retryErrors ? `${int(retryErrors)} 次疑似限流 / 超时 / 瞬时故障` : "按错误类型检查"}`, cause: "错误分类与消息样本用于定位线索；不能仅凭聚合数据确认服务端根因。", action: "先按类型核对 provider 状态、请求体 / 上下文限制与网络日志。对 429、超时或临时不可用，评估有上限的指数退避与抖动；对认证、参数错误避免自动重试。", config: "检查 provider 的 timeout、重试次数 / backoff、备用渠道 failover 设置；仅对幂等请求启用重试，并设置总耗时上限。" });
  const share = compactionShare(o);
  if (share > 3) items.push({ title: "优化上下文压缩", signal: `压缩占助手与压缩合计成本 ${pct(share)}，高于 3% 观察线`, cause: "长会话与大工具输出可能增加压缩频率；相关性不代表压缩本身造成成本。", action: "检查高输出工具调用，优先限制无关 stdout、日志与大文件内容；按任务拆分上下文，并验证压缩触发时机对质量的影响。", config: "查看 compaction / context 限制相关配置（若当前 OpenCode 版本或扩展提供），调整前记录基线并小范围验证。" });
  if (!items.length) items.push({ title: "维持当前策略并持续观察", signal: "当前未触发明显的缓存、错误或压缩异常", cause: "数据窗口内指标处于参考范围，仍需结合任务质量与 provider 侧指标评估。", action: "保持配置并观察命中率、错误率、延迟与成本趋势；新增加模型或 provider 后重新建立基线。", config: "可在 OpenCode 配置中核对 provider/model、环境变量与扩展配置；不同 provider 支持的缓存、重试和压缩参数不同，避免直接照搬。" });
  return items;
}

function renderErrorAnalysis(o) {
  const errors = Array.isArray(o.errors) ? o.errors : (o.errors?.types || []);
  const total = errors.reduce((sum, item) => sum + (item.c || 0), 0);
  $("#errorSummary").innerHTML = errors.map((e) => {
    const text = safeErrorType(e.type);
    const cause = /invalid-output|response\.incomplete/i.test(text) ? "记录提示响应流不完整，可能是流被截断或兼容层未正确传递结束标记；需核对日志。" : /rate-limit/i.test(text) ? "错误类型指向限流，可能与并发或配额有关，需对照请求日志确认。" : /timeout|transport/i.test(text) ? "错误类型提示传输中断或超时，需对照同一时间的服务状态与网络日志。" : /context-length/i.test(text) ? "错误可能与上下文或 token 限制有关，需核对请求大小。" : "当前分类不足以确认根因，需结合对应会话和服务日志判断。";
    const recommendation = /invalid-output/i.test(text) || /finish_reason/i.test(text) ? "检查对应 provider 的流式响应完整性与兼容层日志；对比同模型其他渠道。若确认偶发截断，评估有限重试或备用渠道，并监控重试后的成功率与重复成本。" : /rate|429/i.test(text) ? "检查限流与并发；仅对可重试错误采用带抖动的退避，并确认预算上限。" : /timeout|network|unavailable|overload|transport/i.test(text) ? "核对 provider 状态与网络日志；验证 timeout、有限重试及备用渠道。" : /context|token|length/i.test(text) ? "检查上下文 / token 限制，减少大工具输出并验证压缩策略。" : "从样本消息和对应会话核实请求参数、provider 日志与上下文；确认根因后再调整配置。";
    return `<article class="error-analysis-card"><div class="error-analysis-top"><h3 class="mono">${esc(text)}</h3><strong>${int(e.c)} 次</strong><span class="pill err">${total ? pct(e.c / total * 100) : "0%"}</span></div><div class="error-track"><i style="width:${total ? e.c / total * 100 : 0}%"></i></div><div class="error-analysis-body"><div><b>初步分析 · 待日志确认</b><p>${esc(cause)}</p></div><div><b>优化 / 修复建议</b><p>${esc(recommendation)}</p></div><div><b>错误样本</b><p>原始错误正文已隐藏；可按安全分类和关联会话进一步核对。</p></div></div></article>`;
  }).join("") || `<div class="empty">当前窗口没有模型错误</div>`;
  $("#configRecommendations").innerHTML = configRecommendations(o).map((r) => `<article class="recommendation-card"><h3>${esc(r.title)}</h3><div class="recommendation-signal">${esc(r.signal)}</div><p><b>可能原因</b>${esc(r.cause)}</p><p><b>建议动作</b>${esc(r.action)}</p><p><b>可检查配置</b>${esc(r.config)}</p></article>`).join("");
}

/* ------------------------------- cost ------------------------------- */

function displayBaseUrl(value) {
  try {
    const url = new URL(value);
    if (!["https:", "http:"].includes(url.protocol)) return null;
    return `${url.origin}${url.pathname}`;
  } catch { return null; }
}

function renderProviderCompare(o) {
  const byModel = new Map();
  for (const m of o.models) {
    if (!byModel.has(m.model)) byModel.set(m.model, { model: m.model, providers: new Map(), steps: 0 });
    const g = byModel.get(m.model);
    g.steps += m.steps;
    if (!g.providers.has(m.provider)) g.providers.set(m.provider, { provider: m.provider, base_url: m.base_url, steps: 0, cost: 0, input: 0, cache_read: 0, errors: 0 });
    const p = g.providers.get(m.provider);
    p.steps += m.steps; p.cost += m.cost; p.input += m.input; p.cache_read += m.cache_read; p.errors += m.errors;
    if (!p.base_url && m.base_url) p.base_url = m.base_url;
  }
  const rows = [...byModel.values()]
    .filter((r) => r.steps > 0)
    .sort((a, b) => (b.providers.size - a.providers.size) || (b.steps - a.steps))
    .slice(0, 10);
  const table = $("#providerCompare");
  if (!table) return;
  if (!rows.length) {
    table.innerHTML = `<tbody><tr><td><div class="empty">窗口内没有模型调用</div></td></tr></tbody>`;
    return;
  }
  table.innerHTML = `
    <thead><tr><th>模型</th><th>Provider</th><th>当前配置 Base URL</th><th class="num">步数</th><th class="num">成本</th><th class="num">缓存命中</th><th class="num">fresh/步</th><th class="num">$/步</th><th class="num">错误</th></tr></thead>
    <tbody>${rows.map((r) => {
      const ps = [...r.providers.values()].sort((a, b) => b.steps - a.steps);
      return ps.map((p, i) => {
        const hit = p.cache_read + p.input ? (p.cache_read / (p.cache_read + p.input)) * 100 : null;
        return `<tr>
          ${i === 0 ? `<td rowspan="${ps.length}"><div class="mono">${esc(shortModel(r.model))}</div><div class="dim" style="font-size:10px">${ps.length} 个渠道</div></td>` : ""}
          <td><span class="pill ${p.provider.includes("subagent") ? "sub" : "main"}">${esc(p.provider)}</span></td>
          <td class="mono base-url">${esc(displayBaseUrl(p.base_url) || "—")}${p.steps < 10 ? '<div class="dim">极小样本</div>' : ""}</td>
          <td class="num">${int(p.steps)}</td>
          <td class="num">${money(p.cost)}</td>
          <td class="num">${p.steps ? pct(hit) : "—"}</td>
          <td class="num">${p.steps ? tok(Math.round(p.input / p.steps)) : "—"}</td>
          <td class="num">${p.steps ? money(p.cost / p.steps) : "—"}</td>
          <td class="num">${p.errors}</td>
        </tr>`;
      }).join("");
    }).join("")}</tbody>`;
}

function renderCost(o) {
  const maxCost = Math.max(...o.models.map((m) => m.cost), 0.0001);
  $("#modelTable").innerHTML = `
    <thead><tr><th>渠道 / 模型</th><th>层级</th><th class="num">步数</th><th class="num">成本</th><th class="num">$/步</th><th class="num">缓存</th><th class="num">错误</th><th>占比</th></tr></thead>
    <tbody>${o.models.map((m) => `
      <tr>
        <td><span class="mono">${esc(shortModel(m.model))}</span> <span class="dim">${esc(m.provider)}${m.variant ? " · " + esc(m.variant) : ""}</span>${displayBaseUrl(m.base_url) ? `<div class="mono base-url" title="当前配置 Base URL">${esc(displayBaseUrl(m.base_url))}</div>` : ""}</td>
        <td><span class="pill ${m.is_sub ? "sub" : "main"}">${m.is_sub ? "子代理" : "主会话"}</span></td>
        <td class="num">${int(m.steps)}</td>
        <td class="num">${money(m.cost)}</td>
        <td class="num">${money(m.steps ? m.cost / m.steps : null)}</td>
        <td class="num">${m.input + m.cache_read ? cacheWithDelta(m.hit, m.previous_hit) : "—"}</td>
        <td class="num">${m.errors}</td>
        <td><div class="mix-track" style="min-width:90px"><i class="${m.is_sub ? "sub" : ""}" style="width:${Math.max(2, (m.cost / maxCost) * 100)}%"></i></div></td>
      </tr>`).join("") || '<tr><td colspan="8"><div class="empty">窗口内没有模型调用</div></td></tr>'}</tbody>`;
  renderProviderCompare(o);

  const maxAgent = Math.max(...o.agents.map((a) => a.cost), 0.0001);
  $("#agentTable").innerHTML = `
    <thead><tr><th>Agent</th><th class="num">步数</th><th class="num">成本</th><th class="num">命中</th><th class="num">错误</th><th>占比</th></tr></thead>
    <tbody>${o.agents.map((a) => `
      <tr>
        <td class="mono">${esc(a.agent)}</td>
        <td class="num">${int(a.steps)}</td>
        <td class="num">${money(a.cost)}</td>
        <td class="num">${pct(a.input + a.cache_read ? a.hit : null)}</td>
        <td class="num">${a.errors}</td>
        <td><div class="mix-track" style="min-width:90px"><i style="width:${Math.max(2, (a.cost / maxAgent) * 100)}%"></i></div></td>
      </tr>`).join("") || '<tr><td colspan="6"><div class="empty">窗口内没有 Agent 调用</div></td></tr>'}</tbody>`;

  const c = o.compactions;
  const share = compactionShare(o);
  $("#compactionPanel").innerHTML = `
    <div class="stat"><div class="k">压缩次数</div><div class="v">${int(c.c)}</div></div>
    <div class="stat"><div class="k">压缩成本</div><div class="v">${money(c.cost)}</div></div>
    <div class="stat"><div class="k">占助手与压缩合计成本</div><div class="v">${pct(share)}</div></div>
    <div class="stat"><div class="k">缓存命中</div><div class="v">${c.input + c.cache_read ? pct(c.hit) : "—"}</div></div>
    <div class="stat"><div class="k">输入 token</div><div class="v">${tok(c.input)}</div></div>
    <div class="stat"><div class="k">输出 token</div><div class="v">${tok(c.output)}</div></div>
    <div class="stat full"><div class="k">解读</div><div class="v" style="font-size:12px;font-family:var(--sans);color:var(--muted);line-height:1.5">压缩是独立于普通模型步的成本项。若占比持续高于 3%，优先治理单条工具输出与长会话，而不是换模型。</div></div>`;
}

/* ------------------------------- tools ------------------------------- */

function renderTools(o) {
  const errTypes = o.errors?.types || o.errors || [];
  const errSources = o.errors?.sources || [];
  const gatewayErrors = o.errors?.gateway || [];

  $("#toolTable").innerHTML = `
    <thead><tr><th>工具</th><th class="num">调用</th><th>错误率</th><th class="num">P50</th><th class="num">P95</th><th class="num">最大</th></tr></thead>
    <tbody>${o.tools.map((t) => {
      const cls = t.errorPct >= 10 ? "high" : t.errorPct >= 4 ? "med" : "low";
      return `<tr>
        <td class="mono">${esc(t.tool)}</td>
        <td class="num">${int(t.calls)}</td>
        <td><span class="err-rate ${cls}"><span class="track"><i style="width:${Math.min(100, t.errorPct * 4)}%"></i></span><span class="mono">${pct(t.errorPct)}</span></span></td>
        <td class="num">${dur(t.p50)}</td>
        <td class="num">${dur(t.p95)}</td>
        <td class="num">${dur(t.max)}</td>
      </tr>`;
    }).join("") || '<tr><td colspan="6"><div class="empty">当前窗口没有工具调用</div></td></tr>'}</tbody>`;

  const errTotal = errTypes.reduce((a, e) => a + e.c, 0);
  const maxErr = Math.max(...errTypes.map((e) => e.c), 1);
  $("#errorList").innerHTML = errTypes.map((e, i) => {
    // 找出该错误类型的典型来源
    const sourcesForType = errSources.filter(s => (s.error_category || s.error_type || 'unknown') === e.type);
    const topSource = sourcesForType[0];
    return `<div class="bar-row err">
      <div class="top">
        <span class="name">${esc(safeErrorType(e.type))}</span>
        <span class="val">${e.c} · ${pct((e.c / errTotal) * 100, 0)}</span>
      </div>
      <div class="track"><i style="width:${(e.c / maxErr) * 100}%"></i></div>
      <div class="sub" style="font-size:10.5px">
        ${topSource ? `来源：${esc(shortModel(topSource.model))} · ${esc(topSource.agent || "—")}` : "原始错误正文已隐藏"}
      </div>
    </div>`;
  }).join("") || `<div class="empty">窗口内没有模型错误</div>`;

  const failing = o.tools.filter((t) => t.errors > 0).sort((a, b) => b.errors - a.errors).slice(0, 6);
  $("#toolErrors").innerHTML = failing.map((t) => {
    const errTypesMap = new Map();
    for (const [type, count] of Object.entries(t.errorTypes || {})) {
      const label = safeErrorType(type);
      errTypesMap.set(label, (errTypesMap.get(label) || 0) + count);
    }
    // 获取错误样本的来源
    const src = t.sampleSource || {};
    const modelLabel = src.model ? shortModel(src.model) : null;
    const agentLabel = src.agent || "—";
    return `<div class="error-card">
      <h3><span class="mono">${esc(t.tool)}</span><span>${t.errors} err · ${pct(t.errorPct)}</span></h3>
      <div class="types">${errTypesMap.size ? [...errTypesMap].map(([label, count]) => `<span class="pill err">${esc(label)} × ${count}</span>`).join("") : `<span class="pill">未记录分类</span>`}</div>
      <p style="font-size:10.5px;color:var(--faint);margin:4px 0">原始错误正文已隐藏</p>
      ${modelLabel ? `<div style="font-size:10px;color:var(--muted);margin-top:6px">
        来源：${esc(modelLabel)} · Agent: ${esc(agentLabel)}
      </div>` : ""}
      ${t.targets && Object.keys(t.targets).length ? `<div class="targets" style="font-size:10px;color:var(--muted);margin-top:6px">目标数: ${Object.keys(t.targets).length}</div>` : ""}
    </div>`;
  }).join("") || `<div class="empty">窗口内没有工具失败</div>`;

  // 问题根因分析区域
  const gatewayPanel = gatewayErrors.length
    ? `<div class="error-card gateway-alert"><h3><span>网关流式失败</span><span>${gatewayErrors.length} 次</span></h3>
       <p>这些请求在 OpenCode 中通常被转译为 <span class="mono">provider.invalid-output</span> 或 <span class="mono">provider.transport</span>，原始网关日志可能显示 <span class="mono">status_code=500 / response.failed</span>。</p>
       <div class="gateway-events">${gatewayErrors.slice(0, 6).map(s => `<div class="gateway-event"><span class="mono">${esc(shortModel(s.model))}</span><span>${esc(s.provider || "—")}</span><span>耗时 ${dur(s.duration_ms)}</span><span>TTFT ${dur(s.ttft_ms)}</span><span>原始错误正文已隐藏</span></div>`).join("")}</div></div>`
    : "";
  const errorRootCauses = errSources.slice(0, 6).map(s => ({
    type: safeErrorType(s.error_category || s.error_type),
    model: shortModel(s.model),
    agent: s.agent || "—",
    msg: "原始错误正文已隐藏"
  }));
  $("#rootCauseSection").innerHTML = gatewayPanel + (errorRootCauses.length
    ? `<h4 style="margin:12px 0 8px;font-weight:600">错误来源 · 根因待验证</h4>
       <div class="error-card" style="font-size:13px">
         <p style="color:var(--faint);margin:0 0 8px">最近 6 条错误的具体来源：</p>
         <ul style="margin:0 0 8px 20px;color:var(--text)">
           ${errorRootCauses.map(c => `<li><span class="mono">${esc(c.type)}</span> · <span class="pill">${esc(c.model)}</span> · ${esc(c.agent)} · ${esc(c.msg)}</li>`).join("")}
         </ul>
         <div style="color:var(--muted);font-size:11px">建议：按上述模式定位具体会话，检查网络/配置/上下文问题。</div>
       </div>`
     : `<div class="empty">暂无错误详情</div>`);
}

/* ------------------------------- extensions ------------------------------- */

function renderExtensions(o) {
  const s = o.skills;
  const used = [...s.used].sort((a, b) => (b.calls - a.calls) || ((b.last || 0) - (a.last || 0)));
  const maxCalls = Math.max(...used.map((u) => u.calls), 1);
  $("#skillSummary").textContent = `${used.length} / ${s.installed.length} 已使用 · 闲置 ${s.unused.length}`;
  $("#skillList").innerHTML = used.map((u) => `
    <div class="bar-row ${u.errors ? "err" : ""}">
      <div class="top">
        <span class="name">${esc(u.id)}<small>${u.errors ? `${u.errors} 失败` : "ok"}</small></span>
        <span class="val">${u.calls} 次 · ${formatTimestamp(u.last)}</span>
      </div>
      <div class="track"><i style="width:${(u.calls / maxCalls) * 100}%"></i></div>
    </div>`).join("") || `<div class="empty">窗口内没有 skill 调用</div>`;

  $("#unusedSkills").innerHTML = s.unused.length
    ? s.unused.slice(0, 40).map((x) => `<span class="chip">${esc(x)}</span>`).join("") + (s.unused.length > 40 ? `<span class="chip more">+${s.unused.length - 40}</span>` : "")
    : `<div class="empty">${s.installed.length ? "所有已安装 skill 都有调用" : "未记录已安装 Skill"}</div>`;

  $("#mcpList").innerHTML = o.extensions.mcp.length
    ? [...o.extensions.mcp].sort((a, b) => b.calls - a.calls).map((m) => `<div class="signal"><div class="k">${esc(m.name)}<small>server</small></div><div class="v ${m.calls ? "" : "warn"}">${m.calls} 次</div></div>`).join("")
      + (o.extensions.mcp.every((m) => !m.calls) ? `<div class="sub" style="margin-top:8px;color:var(--faint);font-size:10.5px">窗口内未观察到 MCP 工具调用，确认是否启用或命名规则不同。</div>` : "")
    : `<div class="empty">配置中没有 MCP server</div>`;

  const w = o.extensions.warming;
  const rate = w.hit + w.miss ? (w.hit / (w.hit + w.miss)) * 100 : null;
  $("#warmingPanel").innerHTML = `
    <div class="stat"><div class="k">命中</div><div class="v">${int(w.hit)}</div></div>
    <div class="stat"><div class="k">未命中</div><div class="v">${int(w.miss)}</div></div>
    <div class="stat"><div class="k">连续 miss 停止</div><div class="v">${int(w.stopped)}</div></div>
    <div class="stat"><div class="k">命中率</div><div class="v">${rate == null ? "—" : pct(rate)}</div></div>`;

  const h = o.extensions.health;
  $("#pluginHealth").innerHTML = h ? `
    <div class="health-explain"><strong>${h.pluginErrors ? "需要排查 ERROR" : h.pluginWarns ? "有 WARN，但不等于插件故障" : "未发现插件日志问题"}</strong><span>${h.pluginErrors ? "可能影响功能或会话" : h.pluginWarns ? "先看来源和实际使用情况" : "当前日志尾部正常"}</span></div>
    <div class="stat"><div class="k">ERROR / WARN</div><div class="v">${h.pluginErrors || 0} / ${h.pluginWarns || 0}</div></div>
    <div class="stat"><div class="k">扫描范围</div><div class="v">${h.scannedMb || 0}MB</div></div>
    <div class="stat"><div class="k">最近日志采集</div><div class="v">${formatTimestamp(h.ts)}</div></div>
    <div class="stat full"><div class="k">来源分组</div><div class="health-sources">${Object.entries(h.bySource || {}).sort((a,b) => (b[1].error + b[1].warn) - (a[1].error + a[1].warn)).map(([name, v]) => `<div class="health-source"><span>${esc(name)}</span><b class="${v.error ? "bad" : "warn"}">ERROR ${v.error} · WARN ${v.warn}</b></div>`).join("") || `<span class="dim">暂无分组数据（重启/下一次同步后生成）</span>`}</div></div>
    <div class="stat full"><div class="k">如何判断</div><div class="health-help">WARN 主要表示连接或配置尝试失败；只有在你实际使用对应插件、并出现功能失败或会话变慢时才需要处理。ERROR 优先处理。这里扫描的是 OpenCode 日志最近 ${h.scannedMb || 0}MB，不是当前时间窗口。</div></div>
    <div class="stat full"><div class="k">日志样本</div><div class="v">原始日志正文可能含敏感内容，已隐藏；仅展示 ERROR/WARN 计数与来源分组。</div></div>`
    : `<div class="empty">暂无插件健康数据</div>`;
}

/* ------------------------------- sessions ------------------------------- */

function renderSessions(o) {
  const sessions = Array.isArray(o) ? o : (o?.sessions || []);
  $("#sessionTable").innerHTML = `
    <thead><tr><th>会话</th><th>Agent</th><th>模型</th><th class="num">成本</th><th class="num">步数</th><th class="num">工具</th><th class="num">缓存</th><th class="num">错误</th><th class="num">最近活动</th></tr></thead>
    <tbody>${sessions.map((s) => `
      <tr data-session="${esc(s.id)}" tabindex="0" role="button" aria-label="打开会话 ${esc(s.title || s.id)}" style="cursor:pointer">
        <td><div style="max-width:440px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(s.title || s.id)}</div><div class="dim mono" style="font-size:10px">${esc(s.id.slice(0, 22))}${s.parent ? " · sub" : ""}</div></td>
        <td><span class="pill ${s.parent ? "sub" : "main"}">${esc(s.agent)}</span></td>
        <td class="mono dim">${esc(shortModel(s.model))}</td>
        <td class="num">${money(s.cost)}${s.compactions ? `<div class="dim" style="font-size:10px">压缩另计 ${money(s.compaction_cost)}</div>` : ""}</td>
        <td class="num">${int(s.steps)}</td>
        <td class="num">${s.tool_count == null ? "未记录" : int(s.tool_count)}</td>
        <td class="num">${pct(s.hit)}</td>
        <td class="num" style="color:${s.errors ? "var(--rose)" : "var(--faint)"}">${s.errors}${s.errors ? `<div class="dim">${esc(s.latest_error_type || "未记录")}</div>` : ""}</td>
        <td class="num dim" data-sort-value="${s.last || 0}">${formatTimestamp(s.last)}</td>
      </tr>`).join("") || `<tr><td colspan="9" class="empty">没有匹配的会话，请清空筛选或扩大时间范围。</td></tr>`}</tbody>`;
  applySavedSort($("#sessionTable"));
}

async function loadSessions(page = state.sessionPage) {
  const request = ++state.sessionRequest;
  state.sessionPage = page;
  const params = new URLSearchParams({ range: state.range, page: String(page), pageSize: "30", query: state.sessionQuery, errorsOnly: String(state.sessionError), sort: $("#sessionSort").value, direction: "desc" });
  $("#sessionTable").setAttribute("aria-busy", "true");
  $("#sessionExport").disabled = true;
  $("#sessionPagination").textContent = "正在查询…";
  try {
    const r = await fetch(`/api/sessions?${params}`, { cache: "no-store" });
    const d = await r.json();
    if (request !== state.sessionRequest) return;
    if (!r.ok || typeof d.error === "string") throw new Error(r.status === 403 ? "无权读取会话，请从本机入口重新打开" : "暂时无法查询会话");
    state.sessionPage = d.page;
    state.sessionRows = d.items || [];
    state.sessionExportRange = params.get("range");
    $("#sessionExport").disabled = !state.sessionRows.length;
    renderSessions(d.items || []);
    const el = $("#sessionPagination");
    if (el) el.innerHTML = `<button class="ghost mini" data-session-page="${d.page - 1}" ${d.page <= 1 ? "disabled" : ""}>← 上一页</button><span>第 ${d.page} / ${d.totalPages} 页 · 共 ${int(d.total)} 条</span><button class="ghost mini" data-session-page="${d.page + 1}" ${d.page >= d.totalPages ? "disabled" : ""}>下一页 →</button>`;
  } catch (err) { if (request === state.sessionRequest) { $("#sessionTable").innerHTML = `<tbody><tr><td colspan="8" class="empty">会话加载失败：${esc(err.message)}，请点击搜索重试。</td></tr></tbody>`; $("#sessionPagination").textContent = ""; } }
  finally { if (request === state.sessionRequest) $("#sessionTable").setAttribute("aria-busy", "false"); }
}

/* ------------------------------- projects ------------------------------- */

const PLAN_STATUS_LABEL = { todo: "待办", doing: "进行中", blocked: "阻塞", done: "已完成" };

function completionCls(s) {
  if (s == null) return "muted";
  if (s >= 80) return "good";
  if (s >= 60) return "ok";
  if (s >= 40) return "warn";
  return "bad";
}

function shortPath(p) {
  if (!p) return "—";
  const s = String(p).replace(/^\/Users\/[^/]+/, "~");
  const parts = s.split("/").filter(Boolean);
  if (parts.length <= 3) return s;
  return "…/" + parts.slice(-2).join("/");
}

function projectStatus(p) {
  if (!p.scanned_at) return { label: "待扫描", cls: "" };
  if (p.path_exists === 0) return { label: "目录缺失", cls: "err" };
  if (p.repo_error || p.path_exists == null || p.is_git == null || (p.is_git && p.dirty_total == null)) return { label: "仓库不可读", cls: "err" };
  if (p.archived_at) return { label: "已归档", cls: "" };
  if (p.is_git && p.dirty_total > 0) return { label: `未提交 ${p.dirty_total}`, cls: "warn" };
  if (p.is_git) return { label: "Git · 干净", cls: "ok" };
  return { label: "非 Git 目录", cls: "" };
}

function renderProjectScanMeta(scan) {
  const el = $("#projectScanMeta");
  if (!el) return;
  const s = scan?.lastScan;
  if (!s) { el.textContent = scan?.scanning ? "正在扫描仓库…" : "尚未扫描仓库"; return; }
  el.textContent = `仓库扫描于 ${formatTimestamp(s.at || s.scanned_at)} · ${int(s.scanned)} 个项目 · ${int(s.gitProjects)} 个 Git 项目${s.errors ? ` · ${int(s.errors)} 个异常` : ""}${scan.scanning ? " · 扫描中…" : ""}`;
}

function renderRepositoryHealth(health) {
  const el = $("#repositoryHealthPanel");
  if (!el) return;
  if (!health) { el.innerHTML = `<header class="card-head"><div><h2>项目仓库健康</h2><p>等待仓库扫描数据</p></div></header>`; return; }
  const t = health.totals || {};
  el.innerHTML = `<header class="card-head"><div><h2>项目仓库健康</h2><p>${esc(health.source)}。${esc(health.confidence)}</p></div><span class="target">${int(t.projects)} 个项目</span></header>
    <div class="repo-health-summary"><span>失效路径 <b class="${t.missing ? "bad" : "good"}">${int(t.missing)}</b></span><span>未提交 <b class="${t.dirty ? "warn" : "good"}">${int(t.dirty)}</b></span><span>非 Git <b>${int(t.nonGit)}</b></span><span>未使用 <b>${int(t.inactive)}</b></span><span>无 README <b>${int(t.noDocs)}</b></span><span>未知 <b class="${t.unknown ? "warn" : "good"}">${int(t.unknown)}</b></span></div>
    <div class="repo-health-list">${(health.suggestions || []).map((x) => `<div class="repo-health-item"><span class="pill ${x.level === "bad" ? "err" : x.level === "warn" ? "warn" : ""}">${x.level === "bad" ? "优先" : x.level === "warn" ? "建议" : "提示"}</span><div><strong>${esc(x.title)}</strong><p>${esc(x.detail)}</p></div><button class="ghost mini" data-health-projects='${esc(JSON.stringify(x.project_ids || []))}'>定位 ${int(x.count)}</button></div>`).join("") || `<div class="empty">当前没有仓库整理建议</div>`}</div>`;
}

function renderConfigDoc(d) {
  const el = $("#configDocBody");
  const hasErrors = Boolean(d.errors?.length);
  const scopeLabel = { global: "全局", project: "项目" };
  const layers = (d.layers || []).filter((layer) => Object.hasOwn(scopeLabel, layer.scope));
  const layerStatus = { ready: "已读取", missing: "未找到配置", invalid: "配置解析失败" };
  const schema = d.schema === "https://opencode.ai/config.json"
    ? '<a href="https://opencode.ai/config.json" target="_blank" rel="noreferrer">opencode.ai/config.json</a>'
    : "来源未确认";
  const items = d.configured.map((item) => {
    const emptyChildren = item.key.endsWith(".*") && Array.isArray(item.current) && item.current.length === 0;
    const configured = item.configured && !emptyChildren;
    let status = "未配置";
    if (configured) status = "已配置";
    else if (hasErrors) status = "无法确认（配置解析失败）";
    else if (emptyChildren) status = "无子项";
    // Free-form values can contain local paths or secrets even after key-based redaction.
    const value = item.current;
    const summary = typeof value === "boolean" || typeof value === "number" ? String(value)
      : Array.isArray(value) ? `${value.length} 项` : "值已隐藏";
    return { ...item, configured, status, summary };
  });
  const rows = (group) => items.filter((item) => item.group === group).map((item) => `<tr>
    <td><code>${esc(item.key)}</code><div class="dim">${esc(item.title)}</div></td>
    <td class="mono dim">${esc(item.type)}</td><td>${esc(item.values)}</td>
    <td class="wrap-cell">${esc(item.defaultValue ?? "未声明")}</td>
    <td class="wrap-cell mono dim">${esc(item.defaultSource || "来源未确认")}</td>
    <td><span class="pill${item.configured ? " ok" : ""}">${esc(item.status)}</span>${item.configured ? `<div class="dim">${esc(item.summary)}</div>` : ""}</td>
    <td class="wrap-cell">${esc(item.impact)}</td></tr>`).join("");
  el.innerHTML = `<article class="card config-intro"><header class="card-head"><div><h2 tabindex="-1">OpenCode 配置说明</h2><p>只读说明，不适用统计时间范围</p></div><span class="target">${items.filter((item) => item.configured).length} 项已读取到配置</span></header>
    <div class="config-note">${esc(d.note)} · Schema：${schema}。配置正文、自由文本值和本机路径不在此展示。</div>
    ${layers.map((layer) => `<div class="config-note">${scopeLabel[layer.scope]}：${esc(layerStatus[layer.state] || "状态未知")}</div>`).join("")}</article>
    ${d.groups.map((group) => `<article class="card config-group"><header class="card-head"><div><h2>${esc(group)}</h2><p>配置项的作用、可选值、默认值与来源</p></div></header>
    <div class="config-table-wrap" tabindex="0" role="region" aria-label="${esc(group)}配置表"><table class="config-table"><thead><tr><th>配置路径</th><th>类型</th><th>可选值 / 示例</th><th>默认值</th><th>默认来源</th><th>当前状态</th><th>影响</th></tr></thead><tbody>${rows(group)}</tbody></table></div></article>`).join("")}`;
}

function renderMergeCandidates(cands) {
  const el = $("#mergeCandidates");
  if (!el) return;
  const list = cands || [];
  el.innerHTML = list.map((g) => g.sources.map((src) => `
    <div class="merge-candidate">
      <div class="merge-candidate-text">
        <span class="pill warn">重复候选</span>
        <span>同一路径发现 ${g.sources.length + 1} 个 project_id：<b>${esc(src.label)}</b> 可并入 <b>${esc(g.target.label)}</b></span>
        <span class="mono dim">${esc(shortPath(g.worktree))} · ${int(src.sessions)} 会话</span>
      </div>
      <button class="ghost mini" data-merge-target="${esc(g.target.id)}" data-merge-source="${esc(src.id)}" data-merge-target-label="${esc(g.target.label)}" data-merge-source-label="${esc(src.label)}">合并 → ${esc(g.target.label)}</button>
    </div>`).join("")).join("");
}

function renderProjects(projects, scan, candidates = []) {
  const focusedProject = document.activeElement?.closest("[data-project]")?.dataset.project;
  const list = projects || [];
  const total = list.length;
  const active = list.filter((p) => p.sessions > 0).length;
  const cost = list.reduce((a, p) => a + p.cost, 0);
  const missing = list.filter((p) => p.scanned_at && p.path_exists === 0).length;
  const dirty = list.filter((p) => p.is_git && p.dirty_total > 0).length;
  const archived = list.filter((p) => p.archived_at).length;
  const unreadable = list.filter((p) => projectStatus(p).label === "仓库不可读").length;
  const attention = list.filter((p) => ["warn", "err"].includes(projectStatus(p).cls) || p.archived_at).length;
  const cards = [
    { label: "项目总数", value: int(total), sub: "包括窗口内未活跃项目" },
    { label: "项目成本", value: money(cost), sub: `统计窗口：${state.data?.overview?.rangeLabel || state.range}` },
    { label: "活跃项目", value: int(active), sub: "窗口内有模型步" },
    { label: "仓库待关注", value: int(attention), breakdown: [["缺失", missing], ["不可读", unreadable], ["未提交", dirty], ["归档", archived]] },
  ];
  $("#projectKpis").innerHTML = cards.map((c) => `
    <div class="kpi">
      <div class="label">${c.label}</div>
      <div class="value">${c.value}</div>
      ${c.breakdown
        ? `<ul class="kpi-meta kpi-breakdown">${c.breakdown.map(([label, count]) => `<li>${label} <span class="mono">${int(count)}</span></li>`).join("")}</ul>`
        : `<div class="kpi-meta">${esc(c.sub)}</div>`}
    </div>`).join("");

  const onlyActive = $("#onlyActiveProjects")?.checked;
  const scoped = state.projectFilter ? list.filter((p) => state.projectFilter.includes(p.id)) : list;
  const filtered = [...(onlyActive ? scoped.filter((p) => p.lifetime_sessions > 0 || p.sessions > 0) : scoped)]
    .sort((a, b) => (b.sessions - a.sessions) || (b.cost - a.cost) || ((b.last_at || 0) - (a.last_at || 0)));
  $("#projectFilterNote").innerHTML = state.projectFilter ? `<div class="project-filter-note">仓库健康定位：当前显示 ${filtered.length} 个项目 <button class="ghost mini" id="resetProjectFilter">清除定位筛选</button></div>` : "";
  $("#projectTable").innerHTML = `
    <thead><tr><th>项目</th><th>状态</th><th class="num">成本</th><th class="num">命中</th><th class="num">完成度</th></tr></thead>
    <tbody>${filtered.map((p) => {
      const st = projectStatus(p);
      return `<tr data-project="${esc(p.id)}" tabindex="0" role="button" aria-label="查看项目 ${esc(p.label)}" class="${p.id === state.currentProject ? "selected" : ""}" style="cursor:pointer">
        <td><div class="project-name"><span>${esc(p.label)}</span>${p.member_count > 1 ? `<span class="pill merge-pill">合并 ${p.member_count}</span>` : ""}</div><div class="dim mono project-path" title="${esc(p.worktree)}">${esc(shortPath(p.worktree))}${p.branch ? " · " + esc(p.branch) : ""}</div></td>
        <td><span class="pill ${st.cls}">${esc(st.label)}</span></td>
        <td class="num" data-sort-value="${p.cost || 0}">${money(p.cost)}</td>
        <td class="num">${p.steps ? pct(p.hit) : "—"}</td>
        <td class="num"><span class="completion-badge ${completionCls(p.completion)}">${p.completion == null ? "—" : p.completion}<small>${esc(p.completion_level)}</small></span></td>
      </tr>`;
    }).join("") || `<tr><td colspan="5"><div class="empty">没有符合条件的项目${onlyActive ? "，取消勾选“仅显示有会话的项目”可扩大范围" : ""}</div></td></tr>`}</tbody>`;
  renderMergeCandidates(candidates);
  renderProjectScanMeta(scan);
  renderRepositoryHealth(state.data?.repositoryHealth);
  if (focusedProject) $(`#projectTable [data-project="${CSS.escape(focusedProject)}"]`)?.focus({ preventScroll: true });
}

async function loadConfigDoc(restoreFocus = false) {
  const request = ++state.configRequest;
  const el = $("#configDocBody");
  const isCurrent = () => state.tab === "config" && state.configRequest === request;
  el.innerHTML = `<article class="card"><div class="empty" role="status">正在读取 OpenCode 配置说明…</div></article>`;
  let status;
  try {
    const r = await fetch("/api/config-doc", { cache: "no-store" });
    status = r.status;
    if (!r.ok) throw new Error();
    const d = await r.json();
    if (!isCurrent()) return;
    if (!Array.isArray(d.configured) || !Array.isArray(d.groups)) throw new Error();
    renderConfigDoc(d);
    if (restoreFocus && document.activeElement === document.body) $("h2", el)?.focus();
  } catch {
    if (!isCurrent()) return;
    const message = status === 403 ? "无权读取配置说明，请从本机入口重新打开。" : "配置说明暂时无法加载。";
    el.innerHTML = `<article class="card"><div class="empty"><p role="alert">${message}</p><button class="ghost" type="button">重试</button></div></article>`;
    const retry = $("button", el);
    retry.onclick = () => loadConfigDoc(true);
    if (restoreFocus && document.activeElement === document.body) retry.focus();
  }
}

function hideProject() {
  ++state.projectRequest;
  state.currentProject = null;
  state.project = null;
  $("#projectDetail").replaceChildren();
  $("#projectDetailPage").hidden = true;
  $("#projectListPage").hidden = false;
}

function restoreProjectListPosition() {
  const origin = state.projectOrigin;
  if (!origin) return;
  window.scrollTo({ top: origin.scrollTop, behavior: "instant" });
  $(`#projectTable [data-project="${CSS.escape(origin.id)}"]`)?.focus({ preventScroll: true });
}

async function openProject(id, route = null, scopeContext = null) {
  if (state.currentSession) {
    ++state.drawerRequest;
    state.currentSession = null;
    state.sessionDetail = null;
    if (state.drawerChart) { state.drawerChart.destroy(); state.drawerChart = null; }
    $("#sessionDetailPage").hidden = true;
    $("#sessionListPage").hidden = false;
  }
  if (!route) {
    state.projectOrigin = state.tab === "projects" && !state.currentProject ? { id, scrollTop: window.scrollY } : null;
    markRangeRoute();
    const params = routeParams("projects", "projects", { project: id, projectTab: "assessment" });
    history.pushState({ pulseRangeRoute: true, pulseProjectDetail: Boolean(state.projectOrigin) }, "", `#${params}`);
  }
  state.currentProject = id;
  state.project = null;
  state.projectEditId = null;
  const tab = route?.get("projectTab");
  state.projectTab = PROJECT_TABS.some(([key]) => key === tab) ? tab : "assessment";
  const projectPages = history.state?.pulseProjectPages;
  state.projectPages = { ...PROJECT_PAGES_DEFAULT, ...(route && projectPages?.range === state.range ? projectPages.pages : null) };
  $("#projectListPage").hidden = true;
  $("#projectDetailPage").hidden = false;
  $("#projectDetail").innerHTML = `<article class="card"><div class="empty" role="status">读取项目数据…</div></article>`;
  navigate("projects", false, Boolean(scopeContext));
  if (!scopeContext) $("#projectBack").focus({ preventScroll: true });
  return refreshProject();
}

async function refreshProject() {
  const id = state.currentProject;
  if (!id) return;
  const request = ++state.projectRequest;
  const pages = state.projectPages;
  const range = state.range;
  let status;
  try {
    const r = await fetch(`/api/project/${encodeURIComponent(id)}?range=${range}&pageSize=10&sessionPage=${pages.sessions || 1}&iterationPage=${pages.iterations || 1}`, { cache: "no-store" });
    status = r.status;
    const d = await r.json();
    if (!r.ok || d.error || !d.project) throw new Error();
    if (request !== state.projectRequest || state.currentProject !== id || range !== state.range) return;
    state.project = d;
    state.currentProject = d.canonical_id || d.project.id;
    renderProjectDetail(d);
    writeRoute();
  } catch {
    if (request !== state.projectRequest || state.currentProject !== id || range !== state.range) return;
    const message = status === 404 ? "项目不存在或已不可用" : status === 403 ? "无权读取项目，请从本机入口重新打开" : "暂时无法读取项目";
    if (status === 403 || status === 404) state.project = null;
    if (!state.project) $("#projectDetail").innerHTML = `<article class="card"><div class="empty" role="alert">${message} <button class="ghost" data-project-retry>重试</button></div></article>`;
    else projectNotice(`${message}，已保留上次数据。`);
  }
}

$("#projectBack").addEventListener("click", () => {
  if (history.state?.pulseProjectDetail) { history.back(); return; }
  hideProject();
  navigate("projects");
  $("#onlyActiveProjects").focus();
});

function renderProjectDetail(d) {
  const p = d.project, a = d.assessment, w = d.window, l = d.lifetime;
  const members = d.members || [];
  const memberBlock = members.length > 1 ? `
    <div class="merge-members">
      <div class="merge-members-head">
        <span>合并来源 · ${members.length} 个 project_id</span>
        <span class="dim">会话、成本、计划与迭代已合并统计</span>
      </div>
      ${members.map((m) => `
        <div class="merge-member">
          <div class="merge-member-info">
            <div class="merge-member-main">
              <span class="pill ${m.is_canonical ? "main" : "sub"}">${m.is_canonical ? "主记录" : "并入"}</span>
              <span class="merge-member-name">${esc(m.label)}</span>
              <span class="mono dim">${esc(m.id.slice(0, 10))} · ${int(m.lifetime_sessions)} 会话 · ${money(m.lifetime_cost)}</span>
              <span class="mono dim merge-member-path" title="${esc(m.worktree)}">${esc(shortPath(m.worktree))}</span>
            </div>
            ${m.reason ? `<div class="dim merge-member-reason">${esc(m.reason)}</div>` : ""}
          </div>
          ${m.is_canonical ? "" : `<button class="ghost mini" data-unmerge-project="${esc(m.id)}" data-unmerge-label="${esc(m.label)}">拆分</button>`}
        </div>`).join("")}
    </div>` : "";
  const st = projectStatus(p);
  const editing = state.projectEditId ? d.plans.find((x) => String(x.id) === String(state.projectEditId)) : null;
  const pageSize = 10;
  const page = (key, rows) => {
    const pages = Math.max(1, Math.ceil(rows.length / pageSize));
    const current = Math.min(Math.max(1, state.projectPages[key] || 1), pages);
    state.projectPages[key] = current;
    return { rows: rows.slice((current - 1) * pageSize, current * pageSize), pages, current, total: rows.length };
  };
  const pager = (key, info) => {
    const size = info.size || pageSize;
    return info.pages > 1
      ? `<div class="pagination drawer-pagination"><button type="button" class="ghost mini" data-project-page="${key}:${info.current - 1}" ${info.current <= 1 ? "disabled" : ""}>← 上一页</button><span>第 ${info.current} / ${info.pages} 页 · 每页 ${size} 条</span><button type="button" class="ghost mini" data-project-page="${key}:${info.current + 1}" ${info.current >= info.pages ? "disabled" : ""}>下一页 →</button></div>`
      : `<div class="drawer-pagination-note">共 ${int(info.total)} 条 · 每页 ${size} 条</div>`;
  };
  const dimPage = page("assessment", a.dimensions || []);
  const plansPage = page("plans", d.plans || []);
  const checklistAll = p.checklist_open || [];
  const checkPage = page("checklist", checklistAll);
  const localIter = page("iterations", d.iterations || []);
  const localSess = page("sessions", d.sessions || []);
  const serverIterPaged = d.iteration_pages != null && d.iteration_page != null;
  const serverSessPaged = d.session_pages != null && d.session_page != null;
  const iterPage = serverIterPaged ? {
    rows: d.iterations || [],
    pages: d.iteration_pages,
    current: d.iteration_page,
    size: d.iteration_page_size || pageSize,
    total: d.iterations_total ?? (d.iterations || []).length,
  } : {
    rows: localIter.rows,
    pages: localIter.pages,
    current: localIter.current,
    size: pageSize,
    total: d.iterations_total ?? (d.iterations || []).length,
  };
  const sessPage = serverSessPaged ? {
    rows: d.sessions || [],
    pages: d.session_pages,
    current: d.session_page,
    size: d.session_page_size || pageSize,
    total: d.sessions_total ?? d.window?.sessions ?? (d.sessions || []).length,
  } : {
    rows: localSess.rows,
    pages: localSess.pages,
    current: localSess.current,
    size: pageSize,
    total: d.window?.sessions ?? (d.sessions || []).length,
  };
  if (serverIterPaged) state.projectPages.iterations = iterPage.current;
  if (serverSessPaged) state.projectPages.sessions = sessPage.current;
  const modelPage = page("models", d.models || []);
  const toolPageInfo = page("tools", d.tools || []);
  const dimBars = dimPage.rows.map((x) => `
    <div class="dim-row">
      <div class="dim-top"><span>${esc(x.label)}</span><span class="mono">${x.score == null ? "—" : x.score + "%"}</span></div>
      <div class="dim-track"><i class="${completionCls(x.score)}" style="width:${x.score == null ? 0 : Math.max(2, x.score)}%"></i></div>
      <div class="dim-detail dim">${esc(x.detail)}</div>
    </div>`).join("");

  const plansHtml = plansPage.rows.map((pl) => `
    <div class="plan-row ${esc(pl.status)}">
      <select class="pulse-select plan-status" data-plan-status="${pl.id}" aria-label="计划状态">
        ${Object.entries(PLAN_STATUS_LABEL).map(([k, v]) => `<option value="${k}" ${pl.status === k ? "selected" : ""}>${v}</option>`).join("")}
      </select>
      <div class="plan-main">
        <div class="plan-title ${pl.status === "done" ? "done" : ""}">${esc(pl.title)}</div>
        ${pl.note ? `<div class="plan-note dim">${esc(pl.note)}</div>` : ""}
        <div class="plan-meta dim mono">${pl.due_date ? `截止 ${esc(pl.due_date)} · ` : ""}更新 ${formatTimestamp(pl.updated_at)}</div>
      </div>
      <span class="pill ${pl.priority === "P0" ? "err" : pl.priority === "P1" ? "warn" : ""}">${esc(pl.priority)}</span>
      <button class="ghost mini" data-edit-plan="${pl.id}">编辑</button>
      <button class="ghost mini" data-del-plan="${pl.id}">删除</button>
    </div>`).join("") || `<div class="empty">暂无后续计划。可在上方添加，或点选下方文档待办快速填入。</div>`;

  const checklistHtml = checkPage.rows.map((x) => `
    <div class="check-item">
      <span class="check-text">${esc(x.text)}</span>
      <span class="mono dim check-file">${esc(x.file)}</span>
      <button class="ghost mini" data-add-plan="${esc(x.text)}" data-add-plan-note="${esc(x.file)}">→ 计划</button>
    </div>`).join("");

  const repoItems = [
    ["分支", `<span class="mono">${esc(p.branch || "—")}</span>`],
    ["HEAD", `<span class="mono">${p.head_hash ? esc(p.head_hash.slice(0, 8)) : "—"}</span>`],
    ["最近提交", `${p.head_subject ? esc(p.head_subject) : "—"}<small class="dim mono">${p.head_time ? " " + formatTimestamp(p.head_time) : ""}</small>`],
    ["工作区", p.is_git && p.dirty_total != null ? `未提交 ${int(p.dirty_total)}（暂存 ${int(p.staged)} · 修改 ${int(p.modified)} · 未跟踪 ${int(p.untracked)}）` : esc(st.label)],
    ["提交数", `<span class="mono">累计 ${int(p.commits_total)} · 近 30 天 ${int(p.commits_30d)}</span>`],
    ["跟踪文件", `<span class="mono">${int(p.tracked_files)} 个 · 源 ${int(p.source_files)} · 测试 ${int(p.test_files)} · 文档 ${int(p.doc_files)}</span>`],
    ["文档信号", `<span class="mono">${p.has_readme ? "README" : "无 README"} · ${p.has_agents ? "AGENTS.md" : "无 AGENTS.md"} · 清单 ${int(p.checklist_done)}/${int(p.checklist_total)}</span>`],
    ["目录", `<span class="mono" style="word-break:break-all">${esc(p.worktree)}</span>`],
  ];
  const repoPage = page("repo", repoItems);
  const repoGrid = repoPage.rows.map(([k, v]) => `<div class="repo-kv"><span class="k">${k}</span><span class="v">${v}</span></div>`).join("");

  const iterationRows = iterPage.rows.map((it) => `
    <div class="iter-row">
      <span class="mono iter-date">${formatTimestamp(it.ts)}</span>
      <span class="mono iter-hash">${esc(String(it.hash || "").slice(0, 7))}</span>
      <span class="iter-subject">${esc(it.subject || "")}<small class="dim mono">${esc(it.author || "")} · ${it.files} files · +${it.insertions} / -${it.deletions}</small></span>
    </div>`).join("") || `<div class="empty">${p.is_git ? "暂无提交记录" : "非 Git 项目，暂无提交迭代"}</div>`;

  const sessionRows = sessPage.rows.map((s) => `
    <tr data-session="${esc(s.id)}" tabindex="0" role="button" aria-label="查看会话 ${esc(s.title || s.id)}" style="cursor:pointer">
      <td><div style="max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(s.title || s.id)}</div><div class="dim mono" style="font-size:10px">${esc(s.id.slice(0, 22))}${s.parent ? " · sub" : ""}</div></td>
      <td><span class="pill ${s.parent ? "sub" : "main"}">${esc(s.agent)}</span></td>
      <td class="mono dim">${esc(shortModel(s.model))}</td>
      <td class="num">${money(s.cost)}</td>
      <td class="num">${int(s.steps)}</td>
      <td class="num">${pct(s.hit)}</td>
      <td class="num" style="color:${s.errors ? "var(--rose)" : "var(--faint)"}">${s.errors}</td>
      <td class="num dim">${formatTimestamp(s.last)}</td>
    </tr>`).join("") || `<tr><td colspan="8"><div class="empty">窗口内没有会话</div></td></tr>`;

  const modelRows = modelPage.rows.map((m) => `
    <tr>
      <td><span class="mono">${esc(shortModel(m.model))}</span> <span class="dim">${esc(m.provider)}${m.variant ? " · " + esc(m.variant) : ""}${m.is_sub ? " · sub" : ""}</span>${m.base_url ? `<div class="mono base-url">${esc(m.base_url)}</div>` : ""}</td>
      <td class="num">${int(m.steps)}</td>
      <td class="num">${money(m.cost)}</td>
      <td class="num">${pct(m.hit)}</td>
      <td class="num">${tok(m.fresh_per_step)}</td>
      <td class="num">${m.errors}</td>
    </tr>`).join("") || `<tr><td colspan="6"><div class="empty">窗口内没有模型调用</div></td></tr>`;

  const toolRows = toolPageInfo.rows.map((t) => `
    <tr>
      <td class="mono">${esc(t.tool)}</td>
      <td class="num">${int(t.calls)}</td>
      <td class="num" style="color:${t.errors ? "var(--rose)" : "var(--faint)"}">${t.errors} (${pct(t.errorPct)})</td>
      <td class="num">${dur(t.p50)}</td>
      <td class="num">${dur(t.p95)}</td>
    </tr>`).join("") || `<tr><td colspan="5"><div class="empty">窗口内没有工具调用</div></td></tr>`;

  const sessionsTotal = sessPage.total;
  const tabsHtml = `<div class="drawer-tabs project-tabs" role="tablist" aria-label="项目详情模块">${PROJECT_TABS.map(([key, label]) => {
    const active = state.projectTab === key;
    return `<button type="button" class="ghost mini ${active ? "active" : ""}" id="project-tab-${key}" data-project-tab="${key}" role="tab" aria-selected="${active}" aria-controls="project-panel-${key}" tabindex="${active ? "0" : "-1"}">${label}</button>`;
  }).join("")}</div>`;
  const panel = (key, content) => `<section class="drawer-tab-panel project-tab-panel ${state.projectTab === key ? "active" : ""}" id="project-panel-${key}" data-project-panel="${key}" role="tabpanel" aria-labelledby="project-tab-${key}">${content}</section>`;

  $("#projectDetail").innerHTML = `
    <article class="card project-card">
      <div class="project-head">
        <div style="min-width:0">
          <div class="project-title-row">
            <h2>${esc(p.label)}</h2>
            <span class="pill ${st.cls}">${esc(st.label)}</span>
            <span class="pill">${esc(p.vcs || "无 vcs")}</span>
            ${members.length > 1 ? `<span class="pill merge-pill">已合并 ${members.length} 个 ID</span>` : ""}
          </div>
          <div class="mono dim project-fullpath">${esc(p.worktree)}</div>
        </div>
        <div class="project-score">
          <div class="score-num ${completionCls(a.score)}">${a.score == null ? "—" : a.score}</div>
          <div class="score-label">完成度信号<small>${esc(a.level)}</small></div>
        </div>
      </div>
      <div class="project-window-bar">
        <span class="mono dim">窗口 ${esc(d.range || state.range)}</span>
        <button class="ghost mini" id="refreshProjectBtn">刷新项目</button>
      </div>
      <div class="project-kpis">
        <div><span>窗口成本 · USD 记录值</span><b>${money(w.cost)}</b></div>
        <div><span>窗口会话</span><b>${int(w.sessions)}</b></div>
        <div><span>模型步</span><b>${int(w.steps)}</b></div>
        <div><span>缓存命中</span><b>${w.steps ? pct(w.hit) : "—"}</b></div>
        <div><span>fresh / 步</span><b>${w.steps ? tok(w.fresh_per_step) : "—"}</b></div>
        <div><span>错误 / 压缩</span><b>${w.errors} / ${w.compactions}</b></div>
      </div>
      <div class="lifecycle">
        <div><span class="k">创建</span><span class="v mono">${formatTimestamp(p.created_at)}</span></div>
        <div><span class="k">首次会话</span><span class="v mono">${formatTimestamp(l.first_at)}</span></div>
        <div><span class="k">最近会话</span><span class="v mono">${formatTimestamp(l.last_at)}</span></div>
        <div><span class="k">累计会话 / 成本</span><span class="v mono">${int(l.sessions)} · ${money(l.cost)}</span></div>
      </div>
      ${memberBlock}
      <div class="project-spark">
        <div class="project-spark-label"><span>窗口成本走势</span><span class="mono dim">${money(w.cost)} total · 峰值 ${tok(Math.max(...d.trend.cost, 0))}</span></div>
        ${sparkline(d.trend.cost, COLORS.accent, 420, 46)}
      </div>
      ${tabsHtml}
      <div class="drawer-tab-content">
        ${panel("assessment", `
          <header class="card-head">
            <div><h2>多维度完成度信号</h2><p>${esc(a.note)}</p></div>
            <span class="target">${esc(a.level)} · ${a.score == null ? "—" : a.score + "/100"}</span>
          </header>
          <div class="drawer-section-count">完成度信号 · 共 ${int(dimPage.total)} 项</div>
          ${dimBars ? `<div class="dim-grid">${dimBars}</div>` : `<div class="empty">暂无完成度信号</div>`}
          ${pager("assessment", dimPage)}
        `)}
        ${panel("repo", `
          <header class="card-head">
            <div><h2>仓库现状</h2><p>只读 Git 扫描快照 · ${p.scanned_at ? formatTimestamp(p.scanned_at) : "尚未扫描"}</p></div>
          </header>
          <div class="drawer-section-count">仓库字段 · 共 ${int(repoPage.total)} 项</div>
          ${repoGrid ? `<div class="repo-grid">${repoGrid}</div>` : `<div class="empty">暂无仓库字段</div>`}
          ${p.repo_error ? `<div class="repo-warn">仓库扫描未能读取全部信息，请检查目录后重试。</div>` : ""}
          ${pager("repo", repoPage)}
        `)}
        ${panel("plans", `
          <header class="card-head">
            <div><h2>后续计划</h2><p>规划并记录后续迭代；已完成项会计入完成度信号</p></div>
            <span class="target">${d.plans.filter((x) => x.status === "done").length}/${d.plans.length} 已完成</span>
          </header>
          <form id="planForm" class="plan-form">
            <div class="plan-form-row">
              <input id="planTitle" type="text" maxlength="200" aria-label="计划标题" placeholder="计划标题（必填）" value="${esc(editing?.title || "")}" />
              <select class="pulse-select" id="planPriority" aria-label="优先级">
                ${["P0", "P1", "P2"].map((x) => `<option value="${x}" ${(editing?.priority || "P2") === x ? "selected" : ""}>${x}</option>`).join("")}
              </select>
              <input id="planDue" type="date" aria-label="截止日期" value="${esc(editing?.due_date || "")}" />
            </div>
            <div class="plan-form-row">
              <input id="planNote" type="text" maxlength="2000" aria-label="计划备注" placeholder="备注（可选）" value="${esc(editing?.note || "")}" />
              <button type="submit" class="ghost" id="planSubmit">${editing ? "保存修改" : "添加计划"}</button>
              <button type="button" class="ghost ${editing ? "" : "hidden"}" id="planCancel">取消</button>
            </div>
          </form>
          <div class="drawer-section-count">后续计划 · 共 ${int(plansPage.total)} 条</div>
          <div class="plan-list">${plansHtml}</div>
          ${pager("plans", plansPage)}
          ${checklistAll.length ? `<h3 class="sub-head">文档中的未勾选待办 · ${checklistAll.length}</h3>
          <div class="drawer-section-count">文档待办 · 共 ${int(checkPage.total)} 条</div>
          <div class="check-list">${checklistHtml}</div>
          ${pager("checklist", checkPage)}` : ""}
        `)}
        ${panel("iterations", `
          <header class="card-head">
            <div><h2>迭代记录</h2><p>仓库提交历史快照（每次扫描保留最近 200 条）</p></div>
            <span class="target">${int(d.iterations_total)} 条</span>
          </header>
          <div class="drawer-section-count">迭代记录 · 共 ${int(d.iterations_total)} 条${serverIterPaged || (d.iterations || []).length >= (d.iterations_total || 0) ? "" : ` · 当前加载最近 ${int((d.iterations || []).length)} 条`}</div>
          <div class="iter-list">${iterationRows}</div>
          ${pager("iterations", iterPage)}
        `)}
        ${panel("sessions", `
          <header class="card-head">
            <div><h2>会话</h2><p>窗口内按成本排序，点击打开会话详情</p></div>
            <span class="target">${int(sessionsTotal)} 条</span>
          </header>
          <div class="drawer-section-count">会话 · 共 ${int(sessionsTotal)} 条${serverSessPaged || (d.sessions || []).length >= sessionsTotal ? "" : ` · 当前加载成本前 ${int((d.sessions || []).length)} 条`}</div>
          <div class="table-wrap"><table>
            <thead><tr><th>会话</th><th>Agent</th><th>模型</th><th class="num">成本</th><th class="num">步数</th><th class="num">命中</th><th class="num">错误</th><th class="num">最近</th></tr></thead>
            <tbody>${sessionRows}</tbody>
          </table></div>
          ${pager("sessions", sessPage)}
        `)}
        ${panel("models", `
          <header class="card-head"><div><h2>模型与渠道</h2><p>窗口内该项目的 provider / Base URL 对照</p></div></header>
          <div class="drawer-section-count">模型渠道 · 共 ${int(modelPage.total)} 条</div>
          <div class="table-wrap"><table>
            <thead><tr><th>渠道 / 模型</th><th class="num">步数</th><th class="num">成本</th><th class="num">命中</th><th class="num">fresh/步</th><th class="num">错误</th></tr></thead>
            <tbody>${modelRows}</tbody>
          </table></div>
          ${pager("models", modelPage)}
        `)}
        ${panel("tools", `
          <header class="card-head"><div><h2>工具</h2><p>窗口内调用量、错误率与耗时</p></div></header>
          <div class="drawer-section-count">工具 · 共 ${int(toolPageInfo.total)} 条</div>
          <div class="table-wrap"><table>
            <thead><tr><th>工具</th><th class="num">调用</th><th class="num">错误</th><th class="num">P50</th><th class="num">P95</th></tr></thead>
            <tbody>${toolRows}</tbody>
          </table></div>
          ${pager("tools", toolPageInfo)}
        `)}
      </div>
    </article>`;
  renderProjectScanMeta(d.scan);
}

$("#repositoryHealthPanel").addEventListener("click", (e) => {
  const button = e.target.closest("[data-health-projects]");
  if (!button) return;
  try { state.projectFilter = JSON.parse(button.dataset.healthProjects); } catch { state.projectFilter = null; }
  $("#onlyActiveProjects").checked = false;
  renderProjects(state.data?.projects || [], state.data?.scan, state.data?.mergeCandidates || []);
  $("#projectTable")?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
});

function resetPlanForm() {
  state.projectEditId = null;
  const title = $("#planTitle");
  if (!title) return;
  title.value = "";
  $("#planNote") && ($("#planNote").value = "");
  $("#planPriority") && ($("#planPriority").value = "P2");
  $("#planDue") && ($("#planDue").value = "");
  $("#planSubmit") && ($("#planSubmit").textContent = "添加计划");
  $("#planCancel") && $("#planCancel").classList.add("hidden");
}

async function mutatePlan(url, method, body) {
  const r = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.error) throw new Error(d.error || `HTTP ${r.status}`);
  return d;
}

function confirmPulse(message, trigger, confirmLabel = "确认") {
  const dialog = $("#pulseDialog");
  if (dialog.open) return Promise.resolve(false);
  $("#pulseDialogMessage").textContent = message;
  $("#pulseDialogConfirm").textContent = confirmLabel;
  return new Promise((resolve) => {
    const listeners = new AbortController();
    const finish = (confirmed) => {
      listeners.abort();
      if (dialog.open) dialog.close();
      if (trigger.isConnected) trigger.focus({ preventScroll: true });
      resolve(confirmed);
    };
    const options = { signal: listeners.signal };
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      finish(false);
    }, options);
    dialog.querySelector("form").addEventListener("submit", (event) => {
      event.preventDefault();
      finish(event.submitter?.value === "confirm");
    }, options);
    dialog.showModal();
  });
}

if (typeof document !== "undefined") document.querySelector("#pulseDialog")?.addEventListener("keydown", (e) => {
  if (e.key !== "Tab") return;
  e.preventDefault();
  const cancel = $("#pulseDialogCancel"), confirm = $("#pulseDialogConfirm");
  (document.activeElement === cancel ? confirm : cancel).focus();
});

function projectNotice(message = "") { $("#projectNotice").textContent = message; }

async function refreshProjectAndList() {
  await refreshProject();
  load();
}

$("#projectTable").addEventListener("click", (e) => {
  const tr = e.target.closest("tr[data-project]");
  if (tr) openProject(tr.dataset.project);
});

$("#onlyActiveProjects").addEventListener("change", () => {
  renderProjects(state.data?.projects || [], state.data?.scan, state.data?.mergeCandidates || []);
});

$("#mergeCandidates").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-merge-source]");
  if (!btn) return;
  const target = btn.dataset.mergeTarget, source = btn.dataset.mergeSource;
  if (!await confirmPulse(`合并「${btn.dataset.mergeSourceLabel}」到「${btn.dataset.mergeTargetLabel}」？仅调整 Pulse 归属，不修改 Git 仓库。可在项目详情中解除合并。`, btn, "合并")) return;
  projectNotice();
  btn.disabled = true;
  try {
    await mutatePlan(`/api/project/${encodeURIComponent(target)}/merge`, "POST", { source_id: source, reason: "同一 worktree 路径" });
    await load();
  } catch {
    projectNotice("合并失败，请稍后重试。");
  } finally {
    btn.disabled = false;
    if (document.activeElement === document.body) (btn.isConnected ? btn : $("#onlyActiveProjects")).focus();
  }
});

$("#scanProjectsBtn").addEventListener("click", async () => {
  const btn = $("#scanProjectsBtn");
  const prev = btn.textContent;
  projectNotice();
  btn.disabled = true;
  btn.textContent = "扫描中…";
  try {
    const r = await fetch("/api/projects/scan", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.error || d.ok === false) throw new Error(d.error || d.scan?.error || `HTTP ${r.status}`);
    await load();
    if (state.currentProject) await refreshProject();
  } catch {
    projectNotice("扫描失败，已保留上次仓库信息。请稍后重试。");
  } finally {
    btn.disabled = false;
    btn.textContent = prev;
  }
});

function activateProjectTab(key) {
  if (!$(`#project-panel-${key}`)) return;
  state.projectTab = key;
  $$("#projectDetail [data-project-tab]").forEach((btn) => {
    const active = btn.dataset.projectTab === key;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
    btn.tabIndex = active ? 0 : -1;
  });
  $$("#projectDetail [data-project-panel]").forEach((panel) => panel.classList.toggle("active", panel.dataset.projectPanel === key));
  writeRoute();
}

$("#projectDetail").addEventListener("keydown", (e) => {
  const tab = e.target.closest("[data-project-tab]");
  if (!tab || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
  const tabs = $$("[data-project-tab]", e.currentTarget);
  const index = tabs.indexOf(tab);
  const next = e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : (index + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
  e.preventDefault();
  tabs[next].click();
  tabs[next].focus();
});

$("#projectDetail").addEventListener("click", async (e) => {
  const el = e.target;
  const projectTabBtn = el.closest("[data-project-tab]");
  if (projectTabBtn) { activateProjectTab(projectTabBtn.dataset.projectTab); return; }
  const projectPageBtn = el.closest("[data-project-page]");
  if (projectPageBtn && !projectPageBtn.disabled) {
    const [key, page] = projectPageBtn.dataset.projectPage.split(":");
    state.projectPages[key] = Number(page);
    if (key === "sessions" || key === "iterations") refreshProject();
    else if (state.project) { renderProjectDetail(state.project); writeRoute(); }
    return;
  }
  if (el.closest("#refreshProjectBtn, [data-project-retry]")) { refreshProject(); return; }
  if (el.closest("#planCancel")) { resetPlanForm(); return; }
  const unmergeBtn = el.closest("[data-unmerge-project]");
  if (unmergeBtn) {
    const canonical = state.project?.project?.id || state.currentProject;
    if (!await confirmPulse(`拆出「${unmergeBtn.dataset.unmergeLabel}」？拆分后其会话、成本与计划恢复为独立项目。`, unmergeBtn, "拆分")) return;
    projectNotice();
    unmergeBtn.disabled = true;
    try {
      await mutatePlan(`/api/project/${encodeURIComponent(canonical)}/unmerge`, "POST", { source_id: unmergeBtn.dataset.unmergeProject });
      await load();
      await refreshProject();
    } catch { projectNotice("拆分失败，请稍后重试。"); }
    finally {
      unmergeBtn.disabled = false;
      if (document.activeElement === document.body) (unmergeBtn.isConnected ? unmergeBtn : $("#projectBack")).focus();
    }
    return;
  }
  const editBtn = el.closest("[data-edit-plan]");
  if (editBtn) {
    const p = state.project && state.project.plans.find((x) => String(x.id) === String(editBtn.dataset.editPlan));
    if (!p) return;
    state.projectEditId = p.id;
    $("#planTitle").value = p.title || "";
    $("#planNote").value = p.note || "";
    $("#planPriority").value = p.priority || "P2";
    $("#planDue").value = p.due_date || "";
    $("#planSubmit").textContent = "保存修改";
    $("#planCancel").classList.remove("hidden");
    $("#planTitle").focus();
    return;
  }
  const delBtn = el.closest("[data-del-plan]");
  if (delBtn) {
    const plan = state.project?.plans.find((item) => String(item.id) === delBtn.dataset.delPlan);
    if (!plan || !await confirmPulse(`删除计划「${plan.title}」？`, delBtn, "删除")) return;
    projectNotice();
    delBtn.disabled = true;
    try {
      await mutatePlan(`/api/plan/${encodeURIComponent(delBtn.dataset.delPlan)}`, "DELETE");
      if (String(state.projectEditId) === String(delBtn.dataset.delPlan)) resetPlanForm();
      await refreshProjectAndList();
    } catch { projectNotice("删除失败，请稍后重试。"); }
    finally {
      delBtn.disabled = false;
      if (document.activeElement === document.body) (delBtn.isConnected ? delBtn : $("#planTitle") || $("#projectBack")).focus();
    }
    return;
  }
  const addBtn = el.closest("[data-add-plan]");
  if (addBtn) {
    state.projectEditId = null;
    $("#planTitle").value = addBtn.dataset.addPlan || "";
    $("#planNote").value = addBtn.dataset.addPlanNote ? `来自 ${addBtn.dataset.addPlanNote}` : "";
    $("#planPriority").value = "P2";
    $("#planSubmit").textContent = "添加计划";
    $("#planCancel").classList.add("hidden");
    const form = $("#planForm");
    if (form && form.scrollIntoView) form.scrollIntoView({ behavior: "smooth", block: "center" });
    $("#planTitle").focus();
  }
});

$("#projectDetail").addEventListener("change", async (e) => {
  const sel = e.target.closest("select[data-plan-status]");
  if (!sel) return;
  const previous = state.project?.plans.find((item) => String(item.id) === sel.dataset.planStatus)?.status;
  sel.disabled = true;
  try {
    await mutatePlan(`/api/plan/${encodeURIComponent(sel.dataset.planStatus)}`, "PATCH", { status: sel.value });
    await refreshProjectAndList();
  } catch {
    if (previous) sel.value = previous;
    projectNotice("更新失败，已恢复原状态。");
  } finally { sel.disabled = false; }
});

$("#projectDetail").addEventListener("submit", async (e) => {
  const form = e.target.closest("#planForm");
  if (!form) return;
  e.preventDefault();
  const submit = $("#planSubmit", form);
  if (submit.disabled) return;
  const title = ($("#planTitle").value || "").trim();
  projectNotice();
  if (!title) { projectNotice("请填写计划标题"); $("#planTitle").focus(); return; }
  const payload = {
    title,
    note: ($("#planNote").value || "").trim(),
    priority: $("#planPriority").value,
    due_date: $("#planDue").value || null,
  };
  submit.disabled = true;
  try {
    if (state.projectEditId) {
      await mutatePlan(`/api/plan/${encodeURIComponent(state.projectEditId)}`, "PATCH", payload);
    } else {
      await mutatePlan(`/api/project/${encodeURIComponent(state.project.project.id)}/plans`, "POST", payload);
    }
    if (form.isConnected) resetPlanForm();
    await refreshProjectAndList();
  } catch {
    projectNotice("保存失败，已保留输入。请检查内容后重试。");
  } finally { submit.disabled = false; }
});

/* ------------------------------- drawer ------------------------------- */

async function openSession(id, scopeContext = null) {
  const params = new URLSearchParams(location.hash.slice(1));
  const currentId = params.get("session");
  if (!currentId) {
    const active = document.activeElement?.closest?.("[data-session]");
    state.sessionOrigin = { hash: location.hash, scrollTop: window.scrollY, focusedId: active?.dataset.session || id };
    state.sessionListSnapshot = {
      range: state.range, query: state.sessionQuery, errorsOnly: state.sessionError,
      sort: $("#sessionSort")?.value || "cost", page: state.sessionPage,
      scrollTop: window.scrollY, focusedId: state.sessionOrigin.focusedId,
    };
  }
  const request = ++state.drawerRequest;
  const range = state.range;
  if (state.drawerChart) { state.drawerChart.destroy(); state.drawerChart = null; }
  state.currentSession = id;
  state.sessionDetail = null;
  state.toolPage = scopeContext?.toolPage || 1;
  state.drawerTab = scopeContext?.drawerTab || "capabilities";
  state.drawerPages = { capabilities: 1, tools: 1, children: 1, errors: 1, ...scopeContext?.drawerPages };
  $("#sessionListPage").hidden = true;
  $("#sessionDetailPage").hidden = false;
  $("#sessionDetailPage").innerHTML = `<div class="session-detail-toolbar">${sessionBackButton()}</div><section class="card session-detail-loading"><h2>正在读取会话…</h2><p class="mono">${esc(id)}</p><div class="empty">读取会话数据…</div></section>`;
  const sessionRoute = `#${routeParams("sessions", "sessions", { session: id })}`;
  if (!currentId) {
    markRangeRoute();
    history.pushState({ pulseRangeRoute: true, pulseSessionDetail: id }, "", sessionRoute);
  } else if (currentId !== id) {
    history.replaceState({ ...history.state, pulseRangeRoute: true }, "", sessionRoute);
  }
  navigate("sessions", false, Boolean(scopeContext));
  if (!scopeContext) $("#sessionDetailPage [data-session-back]")?.focus({ preventScroll: true });
  try {
    const r = await fetch(`/api/session/${encodeURIComponent(id)}?range=${state.range}&toolPage=${state.toolPage}`, { cache: "no-store" });
    const d = await r.json();
    if (request !== state.drawerRequest || range !== state.range || state.currentSession !== id) return;
    if (r.status === 403) state.sessionDetail = null;
    if (!r.ok || d.error) throw new Error(r.status === 404 ? "找不到此会话" : "暂时无法读取会话详情");
    state.sessionDetail = d;
    renderSessionDetail(d);
  } catch (err) {
    if (request === state.drawerRequest && range === state.range && state.currentSession === id) $("#sessionDetailPage").innerHTML = `<div class="session-detail-toolbar">${sessionBackButton()}</div><section class="card session-detail-error"><h2>${err.message === "找不到此会话" ? "会话不可用" : "暂时无法加载会话"}</h2><p>${err.message === "找不到此会话" ? "该会话可能已不存在。" : "请稍后重试；原筛选与位置会保留。"}</p><button class="primary" data-session-retry="${esc(id)}">重试</button></section>`;
  }
}

function sessionBackButton() {
  const fromProject = new URLSearchParams((state.sessionOrigin?.hash || "").slice(1)).has("project");
  return `<button class="ghost" data-session-back>← ${fromProject ? "返回项目详情" : "返回会话列表"}</button>`;
}

function closeDrawer() {
  if (state.sessionOrigin && history.state?.pulseSessionDetail && new URLSearchParams(location.hash.slice(1)).has("session")) history.back();
  else {
    state.sessionOrigin = null;
    history.replaceState({ pulseRangeRoute: true }, "", `#${routeParams("sessions", "sessions")}`);
    restoreSessionList();
  }
}

async function restoreSessionList() {
  ++state.drawerRequest;
  state.currentSession = null;
  state.sessionDetail = null;
  if (state.drawerChart) { state.drawerChart.destroy(); state.drawerChart = null; }
  $("#sessionDetailPage").hidden = true;
  $("#sessionListPage").hidden = false;
  const snapshot = state.sessionListSnapshot;
  const origin = state.sessionOrigin;
  const originParams = new URLSearchParams((origin?.hash || "").slice(1));
  const originTab = originParams.get("tab");
  if (originTab && originTab !== "sessions") {
    const project = originTab === "projects" && originParams.get("project");
    if (project) await openProject(project, originParams);
    else navigate(originTab, false);
    requestAnimationFrame(() => {
      if (state.tab !== originTab || state.currentSession) return;
      window.scrollTo({ top: origin.scrollTop || 0, behavior: "instant" });
      $(originTab === "projects" ? `#projectDetail [data-session="${CSS.escape(origin.focusedId)}"]` : `[data-session="${CSS.escape(origin.focusedId)}"]`)?.focus({ preventScroll: true });
    });
    return;
  }
  if (snapshot) {
    state.sessionQuery = snapshot.query;
    state.sessionError = snapshot.errorsOnly;
    state.sessionPage = snapshot.range === state.range ? snapshot.page : 1;
    if ($("#sessionSearch")) $("#sessionSearch").value = snapshot.query;
    if ($("#sessionErrors")) $("#sessionErrors").checked = snapshot.errorsOnly;
    if ($("#sessionSort")) $("#sessionSort").value = snapshot.sort;
  }
  syncRangeControls();
  navigate("sessions", false);
  await loadSessions(state.sessionPage);
  if (state.currentSession || state.tab !== "sessions") return;
  requestAnimationFrame(() => {
    window.scrollTo({ top: snapshot?.scrollTop || 0, behavior: "instant" });
    const row = snapshot?.focusedId && document.querySelector(`[data-session="${CSS.escape(snapshot.focusedId)}"]`);
    (row || $("#sessionSearch"))?.focus({ preventScroll: true });
  });
}

function renderSessionDetail(d) {
  const s = d.session, t = d.totals;
  const safeErrorType = (value) => {
    const allowed = new Set(["aborted", "timeout", "provider.transport", "provider.invalid-output", "provider.free-limit", "provider.rate-limit", "provider.auth", "provider.context-length", "tool.timeout", "tool.exit"]);
    return allowed.has(value) ? value : value ? "other" : "错误类型未记录";
  };
  const safeBaseUrl = (value) => {
    if (!value) return "未在当前配置中找到 baseURL";
    try {
      const url = new URL(value);
      if (!["http:", "https:"].includes(url.protocol)) return "地址不可用";
      url.username = ""; url.password = ""; url.search = ""; url.hash = "";
      return url.toString();
    } catch { return "地址不可用"; }
  };
  const hit = t.cache_read + t.input ? (t.cache_read / (t.cache_read + t.input)) * 100 : null;
  const capabilities = [...(d.capabilities || []), ...(d.extensions || []).map((x) => ({ ...x, kind: "extension" })), ...(d.pluginTools || [])];
  const errors = d.errorSteps || d.steps.filter((x) => x.finish === "error").slice().reverse();
  const page = (key, rows) => {
    const size = 10;
    const pages = Math.max(1, Math.ceil(rows.length / size));
    const current = Math.min(Math.max(1, state.drawerPages[key] || 1), pages);
    state.drawerPages[key] = current;
    return { rows: rows.slice((current - 1) * size, current * size), pages, current };
  };
  const capabilityPage = page("capabilities", capabilities);
  const toolPage = { rows: d.tools || [], pages: d.toolPages || 1, current: d.toolPage || 1 };
  const childPage = page("children", d.children || []);
  const errorPage = page("errors", errors);
  const pagination = (key, info) => info.pages > 1 ? `<div class="pagination drawer-pagination"><button class="ghost mini" data-drawer-page="${key}:${info.current - 1}" ${info.current <= 1 ? "disabled" : ""}>← 上一页</button><span>第 ${info.current} / ${info.pages} 页 · 每页 10 条</span><button class="ghost mini" data-drawer-page="${key}:${info.current + 1}" ${info.current >= info.pages ? "disabled" : ""}>下一页 →</button></div>` : `<div class="drawer-pagination-note">共 ${info.rows.length ? (key === "capabilities" ? capabilities.length : key === "tools" ? d.tools.length : key === "children" ? d.children.length : errors.length) : 0} 条 · 每页 10 条</div>`;
  const capabilityHtml = capabilityPage.rows.map((x) => x.kind === "extension"
    ? `<div class="capability-card"><div class="capability-head"><span class="pill ok">插件 / 扩展</span><strong>${esc(x.extension || "unknown")}</strong><span class="dim">${formatTimestamp(x.ts)}</span></div><div class="capability-copy"><b>事件</b>${esc(x.event || "unknown")}</div></div>`
    : x.kind === "plugin"
      ? `<div class="capability-card"><div class="capability-head"><span class="pill ${x.estimated ? "warn" : "ok"}">${x.estimated ? "估算 · metadata" : "直接调用 · direct"}</span><strong>${esc(x.plugin || x.tool)}</strong><span class="dim">${formatTimestamp(x.ts)}</span></div><div class="capability-copy"><b>调用</b>${esc(x.tool)}</div></div>`
      : `<div class="capability-card"><div class="capability-head"><span class="pill ${x.kind === "subagent" ? "sub" : "main"}">${x.kind === "subagent" ? "子 Agent" : "Skill"}</span><strong>${esc(x.skill || x.agent || x.kind || "协作记录")}</strong><span class="dim">${formatTimestamp(x.ts)}</span></div>${x.child_session_id ? `<div class="capability-label mono">子会话：${esc(x.child_session_id)}</div>` : ""}</div>`).join("") || `<div class="empty">没有能力或协作记录</div>`;
  const toolsHtml = toolPage.rows.map((x) => `<div class="tool-row triage-tool-row ${x.status === "error" ? "triage-tool-failed" : ""}"><time>${Number.isFinite(x.ts) ? formatTimestamp(x.ts) : "时间未记录"}</time><strong>${esc(x.tool || "工具未记录")}</strong><span>${x.status === "error" ? esc(safeErrorType(x.error_type)) : ""}</span><span class="pill ${x.status === "error" ? "err" : x.status === "completed" ? "ok" : "warn"}">${esc(x.status || "状态未记录")} · ${Number.isFinite(x.duration_ms) ? dur(x.duration_ms) : "耗时未记录"}</span></div>`).join("") || `<div class="empty">没有工具调用</div>`;
  const childrenHtml = childPage.rows.map((c) => `<button class="tool-row" data-session="${esc(c.id)}"><span class="l"><span class="pill sub">sub</span><span class="name">${esc(c.title || c.id)}</span></span><span class="r"><span>${money(c.cost)}</span><span>${c.steps} steps · 累计</span></span></button>`).join("") || `<div class="empty">没有子会话</div>`;
  const errorsHtml = errorPage.rows.map((x) => `<div class="tool-row"><div class="l"><span class="pill err">${esc(safeErrorType(x.error_type))}</span></div><div class="r">${formatTimestamp(x.ts)}</div></div>`).join("") || `<div class="empty">没有错误步</div>`;
  const drawerSection = (key, label, content, info) => `<section class="drawer-tab-panel ${state.drawerTab === key ? "active" : ""}" data-drawer-panel="${key}"><div class="drawer-section-count">${label} · 共 ${key === "capabilities" ? capabilities.length : key === "tools" ? d.toolCount : key === "children" ? d.children.length : errors.length} 条</div>${content}${pagination(key, info)}</section>`;
  const body = `
    <div class="drawer-kpis">
      <div class="drawer-kpi"><div class="k">成本 · 含压缩</div><div class="v">${money(t.cost)}</div></div>
      <div class="drawer-kpi"><div class="k">步数</div><div class="v">${int(t.steps)}</div></div>
      <div class="drawer-kpi"><div class="k">缓存命中</div><div class="v">${pct(hit)}</div></div>
      <div class="drawer-kpi"><div class="k">错误 / 压缩</div><div class="v">${t.errors} / ${t.compactions}</div></div>
    </div>
    <div class="session-state ${d.state?.value === "error" ? "error" : d.state?.value === "running" ? "running" : ""}">
      <strong>会话状态：${esc(({ running: "模型/工具运行中", error: "错误结束", suspended: "已挂起", stale: "可能停滞", completed: "已完成" })[d.state?.value] || d.state?.value || "未知")}</strong>
      <span>最近活动 ${d.state?.age_ms != null ? dur(d.state.age_ms) + " 前" : "—"}</span>
      ${d.session.idle_outcome ? `<span>idle outcome：${esc(d.session.idle_outcome)}</span>` : ""}
    </div>
    <div class="drawer-note">窗口 ${d.range || "all"} · 成本含压缩（表内成本仅 assistant 步）${d.stepsTruncated ? ` · 轨迹仅展示最近 ${d.steps.length} / ${d.stepCount} 步；汇总与错误列表为窗口全量` : ""}</div>
    ${d.project ? `<div class="drawer-project">
      <span class="k">项目</span>
      <span class="mono project-inline-name">${esc(d.project.label || d.project.name || String(d.project.worktree || "").split("/").filter(Boolean).pop() || d.project.id)}</span>
      <button class="ghost mini" data-open-project="${esc(d.project.id)}">查看项目 →</button>
    </div>` : ""}
    <h3>请求渠道 · ${d.routes.length} 个</h3>
    <div class="route-list">${d.routes.map((x) => `
      <div class="route-row">
        <div class="route-meta"><span class="pill main">${esc(x.provider)}</span><span class="mono dim">${esc(x.model || "—")}${x.variant ? ` · ${esc(x.variant)}` : ""}</span></div>
        <div class="route-url mono">${esc(safeBaseUrl(x.base_url))}</div>
      </div>`).join("") || `<div class="empty">窗口内没有可识别的 provider</div>`}</div>
    <h3>Token 轨迹</h3>
    <div class="drawer-chart"><canvas id="sessionChart"></canvas></div>
     <div class="drawer-tabs" role="tablist"><button class="ghost mini ${state.drawerTab === "capabilities" ? "active" : ""}" data-drawer-tab="capabilities">能力与协作轨迹</button><button class="ghost mini ${state.drawerTab === "tools" ? "active" : ""}" data-drawer-tab="tools">工具调用</button><button class="ghost mini ${state.drawerTab === "children" ? "active" : ""}" data-drawer-tab="children">子会话</button><button class="ghost mini ${state.drawerTab === "errors" ? "active" : ""}" data-drawer-tab="errors">错误步</button></div>
     <div class="drawer-tab-content">${drawerSection("capabilities", "能力与协作轨迹", `<div class="capability-list">${capabilityHtml}</div>`, capabilityPage)}${drawerSection("tools", "工具调用", `<div>${toolsHtml}</div>`, toolPage)}${drawerSection("children", "子会话", `<div>${childrenHtml}</div>`, childPage)}${drawerSection("errors", "错误步", `<div>${errorsHtml}</div>`, errorPage)}</div>
  `;
  $("#sessionDetailPage").innerHTML = `<div class="session-detail-toolbar">${sessionBackButton()}<span class="scope-note">${esc(rangeControlState().note)}</span></div><header class="session-detail-heading"><p class="eyebrow">会话详情</p><h2>${esc(s.title || s.id)}</h2><p>${esc(s.agent || "—")} · <span class="mono">${esc(s.id)}</span></p></header><div class="session-detail-content">${body}</div>`;

  const labels = d.steps.map((_, i) => `#${(d.stepCount || d.steps.length) - d.steps.length + i + 1}`);
  if (state.drawerChart) { state.drawerChart.destroy(); state.drawerChart = null; }
  const el = document.getElementById("sessionChart");
  if (el && d.steps.length) {
    state.drawerChart = new Chart(el, {
      type: "bar",
      data: {
        labels,
        datasets: [
          { type: "bar", label: "成本", data: d.steps.map((x) => x.cost || 0), backgroundColor: d.steps.map((x) => x.finish === "error" ? "rgba(251,113,133,.75)" : "rgba(56,189,248,.55)"), borderRadius: 2, barPercentage: .8 },
          { type: "line", label: "Prompt tokens", data: d.steps.map((x) => (x.input || 0) + (x.cache_read || 0)), borderColor: "#26724f", borderWidth: 1.8, pointRadius: 0, tension: .25, yAxisID: "y1" },
        ],
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        scales: {
          x: axis({ ticks: { display: false } }),
          y: axis({ ticks: { color: "#52636a", callback: moneyTick } }),
          y1: { position: "right", grid: { display: false }, border: { display: false }, ticks: { color: "#26724f", callback: tok } },
        },
        plugins: { legend: { display: true, position: "bottom", labels: { color: "#52636a" } }, tooltip: { callbacks: { label: (c) => c.dataset.label === "成本" ? `成本 ${money(c.parsed.y)}` : `Prompt ${tok(c.parsed.y)}` } } },
      },
    });
  }
}

/* ------------------------------- strategy ------------------------------- */

function errorCatHtml(t) {
  const lvl = t.root_cause_level === "verified" ? "ok" : t.root_cause_level === "partial" ? "warn" : "err";
  const showTop = t.top_session && (t.top_session.count >= 3 || t.top_session.share_pct >= 30);
  return `<div class="err-cat ${esc(t.root_cause_level)}">
    <div class="err-head">
      <span class="mono err-type">${esc(t.type)}</span>
      <span class="pill ${lvl}">${esc(t.root_cause_status)}</span>
      <span class="pill">${int(t.count)} 次 · 占本渠道错误 ${pct(t.share_pct)} · 占步数 ${pct(t.step_pct, 2)}</span>
      ${t.recent7 ? `<span class="pill warn">近 7 天 ${int(t.recent7)} 次</span>` : ""}
    </div>
    <div class="err-concl">${esc(t.conclusion)}</div>
    <div class="err-meta">涉及 ${int(t.sessions)} 个会话 · 首次 ${formatTimestamp(t.first_ts)} · 最近 ${formatTimestamp(t.last_ts)}${showTop ? ` · 最大单会话「${esc(t.top_session.title)}」${int(t.top_session.count)} 次（${pct(t.top_session.share_pct)}）` : ""}</div>
    <div class="err-grid">
      <div class="err-box verified">
        <div class="k">已验证 · 数据 / 消息直接可见</div>
        <ul>${t.verified.filter((x) => !x.startsWith("消息样本：")).map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
      </div>
      <div class="err-box unverified">
        <div class="k">未验证假设 · 需日志 / 请求级 / A·B</div>
        <ul>${t.unverified.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
      </div>
    </div>
    <div class="err-next"><b>下一步核实</b>${t.next_steps.map((x) => `<div>· ${esc(x)}</div>`).join("")}</div>
  </div>`;
}

function renderModelDetail(d, selectedProvider) {
  const ch = d.channels[selectedProvider];
  const tabs = d.providers.map((pid) => {
    const c = d.channels[pid];
    const active = pid === selectedProvider;
    const sub = c.steps
      ? `${int(c.steps)} 步${c.steps < 10 ? " · 极小样本" : ""}`
      : "已配置 · 无调用";
    return `<button type="button" class="channel-tab${active ? " active" : ""}" data-channel-tab="${esc(pid)}" role="tab" aria-controls="modelChannelPanel" aria-selected="${active}" tabindex="${active ? 0 : -1}">
      <span class="channel-tab-name mono">${esc(pid)}</span>
      <span class="channel-tab-sub">${esc(sub)}</span>
    </button>`;
  }).join("");

  let body = "";
  if (!ch.steps) {
    body = `<div class="md-empty">该渠道在当前 OpenCode 配置中声明了此模型，但本次统计范围内没有调用记录。配置存在不等于历史一直在用。</div>`;
  } else {
    const kpis = [
      { k: "步数 / 会话", v: `${int(ch.steps)} / ${int(ch.sessions)}`, s: `零成本步 ${pct(ch.zero_cost_step_pct)}` },
      { k: "记录成本", v: money(ch.cost), s: `${money(ch.cost_per_step)} / 步` },
      { k: "缓存命中", v: pct(ch.cache_read + ch.fresh ? ch.hit : null), s: `cache_read ${tok(ch.cache_read)}` },
      { k: "fresh / 步", v: tok(ch.fresh_per_step), s: `fresh 合计 ${tok(ch.fresh)}` },
      { k: "cache_read / 步", v: tok(ch.cache_read_per_step), s: `cache_write ${tok(ch.cache_write)}` },
      { k: "输出 / 步", v: tok(ch.output_per_step), s: `输出合计 ${tok(ch.output)}` },
      { k: "错误", v: `${int(ch.errors)} · ${pct(ch.error_pct, 2)}`, s: `重试率 ${pct(ch.retry_pct, 2)}` },
      { k: "延迟 P50 / P90", v: `${ch.p50_ms == null ? "—" : dur(ch.p50_ms)} / ${ch.p90_ms == null ? "—" : dur(ch.p90_ms)}`, s: `TTFT P50 ${ch.ttft_p50_ms == null ? "—" : dur(ch.ttft_p50_ms)}` },
    ];
    const variantRows = ch.variants.map((v) => `<tr>
      <td><span class="mono">${esc(v.label)}</span></td>
      <td class="num">${int(v.steps)}</td>
      <td class="num">${int(v.sessions)}</td>
      <td class="num">${money(v.cost)}</td>
      <td class="num">${pct(ch.cache_read + ch.fresh ? v.hit : null)}</td>
      <td class="num">${tok(v.fresh_per_step)}</td>
      <td class="num">${tok(v.cache_read_per_step)}</td>
      <td class="num">${int(v.errors)} · ${pct(v.error_pct, 2)}</td>
    </tr>`).join("");
    const trendRows = ch.daily.map((x) => `<tr${x.steps ? "" : ' class="dim"'}>
      <td class="mono">${esc(x.day)}</td>
      <td class="num">${x.steps ? int(x.steps) : "0"}</td>
      <td class="num">${x.hit == null ? "—" : pct(x.hit)}</td>
      <td class="num">${x.fresh_per_step == null ? "—" : tok(x.fresh_per_step)}</td>
      <td class="num">${x.cache_read_per_step == null ? "—" : tok(x.cache_read_per_step)}</td>
      <td class="num">${x.steps ? money(x.cost) : "—"}</td>
      <td class="num">${x.steps ? int(x.errors) : "—"}</td>
    </tr>`).join("");
    const errs = ch.errors_analysis.types;
    body = `
      ${ch.sample_note ? `<div class="md-warn">${esc(ch.sample_note)}</div>` : ""}
      <div class="md-meta">
        <span>渠道 <b class="mono">${esc(ch.provider)}</b>${ch.name && ch.name !== ch.provider ? `（${esc(ch.name)}）` : ""}</span>
        <span>${ch.configured ? `Base URL（当前配置）：<span class="mono">${esc(displayBaseUrl(ch.base_url) || "—")}</span>` : "当前 OpenCode 配置中未找到该渠道；以下是观测记录"}</span>
        <span>记录区间 ${formatTimestamp(ch.first_ts)} ~ ${formatTimestamp(ch.last_ts)}</span>
      </div>
      <div class="md-kpis">${kpis.map((x) => `<div class="md-kpi"><div class="k">${esc(x.k)}</div><div class="v">${x.v}</div><div class="s">${esc(x.s)}</div></div>`).join("")}</div>
      <div class="md-note">缓存命中 = cache_read / (cache_read + fresh input)。${ch.cache_write ? `cache_write 合计 ${tok(ch.cache_write)}。` : "数据源全量未上报 cache_write（0），命中率只反映读取侧复用。"} 同一模型不同渠道的上下文与任务不同，命中差异是观察值，不是渠道优劣的因果结论。</div>

      <h4 class="md-h">缓存 · 按 variant 分解</h4>
      <div class="table-wrap"><table class="md-table">
        <thead><tr><th>variant</th><th class="num">步数</th><th class="num">会话</th><th class="num">成本</th><th class="num">命中</th><th class="num">fresh/步</th><th class="num">cache_read/步</th><th class="num">错误</th></tr></thead>
        <tbody>${variantRows}</tbody>
      </table></div>

      <h4 class="md-h">缓存与错误趋势 · 最近 14 个本地日（${esc(ch.daily[0]?.day || "—")} ~ ${esc(ch.daily.at(-1)?.day || "—")}）</h4>
      <div class="table-wrap"><table class="md-table">
        <thead><tr><th>日期</th><th class="num">步数</th><th class="num">命中</th><th class="num">fresh/步</th><th class="num">cache_read/步</th><th class="num">成本</th><th class="num">错误</th></tr></thead>
        <tbody>${trendRows}</tbody>
      </table></div>

      <h4 class="md-h">报错分析 · 按错误类型分类（共 ${int(ch.errors)} 次，${pct(ch.error_pct, 2)} 的步骤以错误结束）</h4>
      ${errs.length ? errs.map(errorCatHtml).join("") : `<div class="md-empty">该渠道在该模型上没有错误记录。</div>`}
    `;
  }

  return `<section class="model-detail" aria-label="模型渠道详情">
    <header class="session-detail-heading"><p class="eyebrow">模型渠道详情</p><h2 class="mono">${esc(d.model)}</h2><p>${int(d.totals.channels)} 个渠道（${int(d.totals.observed_channels)} 个有调用）· 以下指标仅对应所选渠道</p></header>
    <div class="channel-tabs" role="tablist" aria-label="渠道">${tabs}</div>
    <div class="md-body" id="modelChannelPanel" role="tabpanel" aria-label="${esc(selectedProvider)}">${body}</div>
  </section>`;
}

function renderStrategy(s) {
  const el = $("#strategyBody");
  if (!el || !s) return;
  const t = s.totals, p = s.period;
  const scope = state.strategyWindow ? `当前窗口 ${state.range}` : "全量历史";
  const from = formatTimestamp(p.from);
  const to = formatTimestamp(p.to);
  const paidMain = s.models.find((m) => !m.zero_cost);
  const kpis = [
    { label: "助手步数", value: int(t.steps), sub: `零成本记录 ${pct(t.zero_cost_step_pct)}` },
    { label: "助手成本", value: money(t.cost), sub: `压缩另计 ${money(t.compaction_cost)} · 占合计 ${pct(t.compaction_cost_share, 2)}` },
    { label: "根会话 / 子会话", value: `${int(t.root_sessions)} / ${int(t.sub_sessions)}`, sub: `已评分会话 ${int(t.scored_sessions)}` },
    { label: "主力付费模型", value: paidMain ? esc(shortModel(paidMain.model)) : "—", sub: paidMain ? esc(`${paidMain.provider}${paidMain.variant ? " · " + paidMain.variant : ""}`) : "无记录成本" },
  ];
  const contextHtml = s.context.groups.map((g) => `
    <div class="context-group">
      <div class="context-head">
        <b>${esc(g.label)}</b>
        <span>${int(g.sessions)} 个根会话 · ${int(g.total.steps)} 步 · ${money(g.total.cost)}</span>
      </div>
      <div class="table-wrap"><table>
        <thead><tr><th>策略桶</th><th class="num">会话</th><th class="num">提示</th><th class="num">步数</th><th class="num">成本</th><th class="num">$/提示</th><th class="num">$/步</th><th class="num">fresh/步</th><th class="num">命中</th><th class="num">中位步数</th><th class="num">成本占比</th></tr></thead>
        <tbody>${g.buckets.map((b) => `<tr>
          <td><span>${esc(b.label)}</span> <span class="dim" style="font-size:10px">${esc(b.desc)}</span></td>
          <td class="num">${int(b.sessions)}</td>
          <td class="num">${int(b.prompts)}</td>
          <td class="num">${int(b.steps)}</td>
          <td class="num">${money(b.cost)}</td>
          <td class="num">${b.cost_per_prompt == null ? "—" : money(b.cost_per_prompt)}</td>
          <td class="num">${b.cost_per_step == null ? "—" : money(b.cost_per_step)}</td>
          <td class="num">${b.fresh_per_step == null ? "—" : tok(b.fresh_per_step)}</td>
          <td class="num">${b.steps ? pct(b.hit) : "—"}</td>
          <td class="num">${b.median_steps == null ? "—" : int(b.median_steps)}</td>
          <td class="num">${pct(b.cost_share)}</td>
        </tr>`).join("")}</tbody>
      </table></div>
      <div class="context-compare">
        <div><div class="k">无压缩会话</div><div class="v">${int(g.compare.no_comp.sessions)} 会话 (${pct(g.compare.no_comp.session_share)})<br>${money(g.compare.no_comp.cost)} · 占成本 ${pct(g.compare.no_comp.cost_share)}<br>$/提示 ${g.compare.no_comp.cost_per_prompt == null ? "—" : money(g.compare.no_comp.cost_per_prompt)} · 命中 ${pct(g.compare.no_comp.hit)}</div></div>
        <div><div class="k">有压缩会话</div><div class="v">${int(g.compare.with_comp.sessions)} 会话 (${pct(g.compare.with_comp.session_share)})<br>${money(g.compare.with_comp.cost)} · 占成本 <b>${pct(g.compare.with_comp.cost_share)}</b><br>$/提示 ${g.compare.with_comp.cost_per_prompt == null ? "—" : money(g.compare.with_comp.cost_per_prompt)} · 命中 ${pct(g.compare.with_comp.hit)}</div></div>
        <div><div class="k">其中重度压缩（≥4 次）</div><div class="v">${g.compare.heavy ? `${int(g.compare.heavy.sessions)} 会话 (${pct(g.compare.heavy.session_share)})<br>占成本 <b>${pct(g.compare.heavy.cost_share)}</b> · 中位 ${g.compare.heavy.median_steps == null ? "—" : int(g.compare.heavy.median_steps)} 步<br>$/提示 ${g.compare.heavy.cost_per_prompt == null ? "—" : money(g.compare.heavy.cost_per_prompt)}` : "无样本"}</div></div>
      </div>
    </div>`).join("");

  const modelRows = s.models.map((m) => {
    const channelCount = s.modelDetails?.[m.model]?.providers?.length || 0;
    return `
    <tr class="model-row">
      <td><span class="row-caret">↗</span><span class="pill ${m.provider.includes("subagent") ? "sub" : m.zero_cost ? "ok" : "main"}">${m.zero_cost ? "零成本" : "付费"}</span>
        <div class="mono" style="margin-top:3px"><button type="button" class="ghost mini" data-model-row="${esc(m.model)}" data-model-provider="${esc(m.provider)}" data-model-key="${esc(m.key)}">${esc(shortModel(m.model))}${m.variant ? ` · ${esc(m.variant)}` : ""}</button></div>
        <div class="model-sub">${esc(m.provider)}${channelCount > 1 ? ` · 多渠道（${channelCount}）` : ""} · 点击查看缓存与报错</div></td>
      <td class="num">${int(m.steps)}</td>
      <td class="num">${int(m.sessions_dominant)}<div class="model-sub">出现 ${int(m.sessions_any)}</div></td>
      <td class="num">${money(m.cost)}</td>
      <td class="num">${pct(m.cost_share)}</td>
      <td class="num">${pct(m.hit)}</td>
      <td class="num">${tok(m.fresh_per_step)}</td>
      <td class="num">${tok(m.output_per_step)}</td>
      <td class="num">${pct(m.error_pct, 2)}<div class="model-sub">重试 ${pct(m.retry_pct, 2)}</div></td>
      <td class="num">${m.p50_ms == null ? "—" : dur(m.p50_ms)}<div class="model-sub">P90 ${m.p90_ms == null ? "—" : dur(m.p90_ms)}</div></td>
      <td class="num">${m.tasks.slice(0, 3).map((x) => `<div class="model-sub">${esc(x.task)} · ${int(x.steps)} 步</div>`).join("")}</td>
      <td class="wrap-cell" style="min-width:240px;max-width:340px;font-size:11px;line-height:1.5;color:var(--muted)">${esc(m.fit)}</td>
    </tr>`;
  }).join("");

  const taskRows = s.tasks.map((task) => `
    <tr>
      <td><b>${esc(task.task)}</b></td>
      <td class="num">${int(task.sessions)}</td>
      <td class="num">${int(task.steps)}</td>
      <td class="num">${money(task.cost)}</td>
      <td class="num">${task.cost_per_prompt == null ? "—" : money(task.cost_per_prompt)}</td>
      <td class="num">${pct(task.hit)}</td>
      <td class="wrap-cell" style="min-width:300px">${task.models.map((m) => `<div class="task-model"><span class="mono">${esc(shortModel(m.model))}${m.variant ? ":" + esc(m.variant) : ""}</span> <span class="dim mono">${int(m.sessions)} 会话 · ${int(m.steps)} 步 · ${money(m.cost)} · 命中 ${pct(m.hit)}</span></div>`).join("") || `<span class="dim">无步骤级归属</span>`}</td>
    </tr>`).join("");

  const rolesHtml = s.config.roles.map((r) => {
    const ts = r.target_stats;
    const obs = r.observed.slice(0, 4).map((o) => `${o.provider}/${o.model}${o.variant ? ":" + o.variant : ""} ${int(o.steps)} 步 ${money(o.cost)}`).join(" · ") || "实际调用：无";
    return `<div class="role-row">
      <div class="role-top">
        <b>${esc(r.name)}</b>
        <span class="pill">${esc(r.mode)}</span>
        <span class="pill ${r.explicit ? "main" : "warn"}">${r.explicit ? "显式模型" : "继承默认"}</span>
        ${r.key === "default" ? `<span class="pill ok">默认模型</span>` : ""}
      </div>
      <div class="role-model">${r.model ? esc(r.model) : "未配置（继承默认）"}</div>
      ${ts ? `<div class="role-obs">该模型历史：${int(ts.steps)} 步 · ${money(ts.cost)} · 命中 ${pct(ts.hit)} · fresh/步 ${tok(ts.fresh_per_step)} · 错误 ${pct(ts.error_pct, 2)}${ts.steps ? "" : "（无调用记录）"}</div>` : ""}
      <div class="role-obs">按 agent 名观察（${esc(r.agent)}）：${esc(obs)}</div>
    </div>`;
  }).join("");

  const unused = s.config.unused_configured || [];
  const recsHtml = s.recommendations.map((r) => `
    <div class="rec">
      <div class="rec-head"><span class="pill warn">${esc(r.priority)}</span><h3>${esc(r.title)}</h3><span class="pill">${esc(r.confidence)}</span><span class="pill">${r.trigger ? "有证据触发" : "未触发"}</span></div>
      <div class="rec-meta">
        <span class="k">配置位置</span><span class="v">${esc(r.target)}</span>
        <span class="k">当前</span><span class="v current">${esc(r.current)}</span>
        <span class="k">建议</span><span class="v">${esc(r.proposal)}</span>
      </div>
      <div class="rec-evidence"><b>数据证据</b><br>${r.evidence.map((x) => `• ${esc(x)}`).join("<br>")}<br><span class="dim">规则 ${esc(r.ruleVersion || "—")} · 责任归属：${esc(r.responsibility || "unknown")}</span></div>
      <div class="rec-verify"><b class="dim">验证方法：</b>${esc(r.verification)}</div>
    </div>`).join("");

  el.innerHTML = `
    <div class="kpi-grid">${kpis.map((c) => `
      <div class="kpi">
        <div class="label">${c.label}</div>
        <div class="value">${c.value}</div>
        <div class="kpi-meta">${c.sub}</div>
      </div>`).join("")}</div>
    <div class="grid grid-12">
      <article class="card span-12">
        <header class="card-head"><div><h2>策略结论摘要</h2><p>${esc(scope)} ${esc(from)} ~ ${esc(to)}（${int(p.days)} 天）· 仅统计已记录步骤；启发式与因果边界见末尾</p></div><span class="target">数据口径：${esc(scope)}</span></header>
        <ul class="strategy-findings">${s.findings.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>
      </article>

      <article class="card span-12">
        <header class="card-head"><div><h2>配置调整建议</h2><p>每条包含当前配置、建议、数据证据与验证方法；均未经过改动后实测，不要直接当验收结论</p></div><span class="target">${s.recommendations.length} 条</span></header>
        <div class="rec-list">${recsHtml || `<div class="empty">暂无可生成建议的样本</div>`}</div>
      </article>

      <article class="card span-12">
        <header class="card-head"><div><h2>根会话上下文对照</h2><p>对照单会话多次压缩与多会话短上下文。仅统计根会话，按压缩次数和用户提示数分组；展示助手步成本，压缩成本另列。</p></div></header>
        ${contextHtml}
        <p class="strategy-note">怎么读：按当前样本比较不同上下文分桶的成本与缓存；分桶受任务规模影响，这是相关性而非因果，不能据此断言拆分会话更省或质量相同。压缩成本单独列出，不与普通助手步成本混算。</p>
      </article>

      <article class="card span-12">
        <header class="card-head"><div><h2>模型画像</h2><p>助手步按实际执行的渠道、模型和变体归属。选择模型查看渠道详情。</p></div><span class="target">${s.models.length} 条模型记录</span></header>
        <div class="table-wrap"><table>
          <thead><tr><th>模型 / 渠道</th><th class="num">步数</th><th class="num">主导会话</th><th class="num">成本</th><th class="num">成本占比</th><th class="num">命中</th><th class="num">fresh/步</th><th class="num">输出/步</th><th class="num">错误</th><th class="num">延迟</th><th class="num">主要任务</th><th>观察与建议</th></tr></thead>
          <tbody>${modelRows}</tbody>
        </table></div>
      </article>

      <article class="card span-8">
        <header class="card-head"><div><h2>任务 × 模型适配</h2><p>任务类型由 agent、会话标题关键词与工具调用占比启发式判断；仅用于分布观察，不是质量评测</p></div></header>
        <div class="table-wrap"><table>
          <thead><tr><th>任务类型</th><th class="num">会话</th><th class="num">步数</th><th class="num">成本</th><th class="num">$/提示</th><th class="num">命中</th><th>实际承载模型（会话级任务归属）</th></tr></thead>
          <tbody>${taskRows}</tbody>
        </table></div>
      </article>

      <article class="card span-4">
        <header class="card-head"><div><h2>当前配置与模型覆盖</h2><p>读取当前 opencode.jsonc；配置不等于历史一直如此</p></div></header>
        <div class="role-list">${rolesHtml}</div>
        <h3 class="sub-head">已配置但无调用记录（${unused.length}/${s.config.configured_count}）</h3>
        <div class="status-line dim mono" style="font-size:10px;line-height:1.6">${unused.length ? unused.map((u) => `${esc(u.provider)}/${esc(u.model)}`).join(" · ") : "无"}</div>
      </article>

      <article class="card span-12">
        <header class="card-head"><div><h2>口径与边界</h2><p>在把结论用于改配置前请先读完</p></div></header>
        <ol class="caveat-list">${s.caveats.map((c) => `<li>${esc(c)}</li>`).join("")}</ol>
      </article>
    </div>`;
}

function renderModelDetailPage() {
  const el = $("#modelDetailPage");
  if (!el) return;
  const s = state.strategy;
  const detailState = state.strategyDetail;
  const details = s?.modelDetails || {};
  const detail = Object.hasOwn(details, detailState.model) ? details[detailState.model] : null;
  const provider = detail?.providers.includes(detailState.provider) ? detailState.provider : detail?.providers[0];
  if (!provider || !Object.hasOwn(detail.channels, provider)) {
    el.innerHTML = `<div class="session-detail-toolbar"><button class="ghost" data-model-back>← 返回模型策略</button></div><article class="card session-detail-error"><h2>模型详情不可用</h2><p>该模型不存在于当前策略数据中，或深链参数已失效。</p></article>`;
    return;
  }
  const focused = document.activeElement?.closest("#modelDetailPage");
  const focusedTab = document.activeElement?.hasAttribute("data-channel-tab");
  const fallback = detailState.provider && provider !== detailState.provider;
  if (provider !== detailState.provider) {
    detailState.provider = provider;
    writeRoute();
  }
  el.innerHTML = `${modelBackToolbar()}${fallback ? '<p class="md-warn" role="status">指定渠道不可用，已显示同一模型的首个可用渠道。</p>' : ""}${renderModelDetail(detail, provider)}`;
  if (focused) $(focusedTab ? '[aria-selected="true"][data-channel-tab]' : '[data-model-back]', el)?.focus({ preventScroll: true });
}

function modelBackToolbar() {
  return `<div class="session-detail-toolbar"><button class="ghost" data-model-back>← 返回模型策略</button><span class="scope-note">${esc(rangeControlState().note)}</span></div>`;
}

function showModelDetail(button) {
  const { modelRow: model, modelProvider: provider, modelKey: key } = button.dataset;
  writeRoute();
  history.replaceState({ ...history.state, pulseModelReturn: { key, scrollTop: window.scrollY, tableLeft: button.closest(".table-wrap").scrollLeft } }, "");
  history.pushState({ pulseModelDetail: true }, "");
  setModelRoute(model, provider);
  writeRoute();
  $("#navPageLabel").textContent = "模型渠道详情";
  renderModelDetailPage();
  window.scrollTo({ top: 0, behavior: "instant" });
  $("#modelDetailPage [data-model-back]")?.focus({ preventScroll: true });
}

function setModelRoute(model, provider) {
  state.strategyDetail = model ? { model, provider } : null;
  $("#modelDetailPage").hidden = !model;
  $("#strategyBody").hidden = Boolean(model);
  $("#modelDetailPage").replaceChildren();
}

const strategyScope = () => state.strategyWindow ? state.range : "all";

function renderStrategyRoute(data) {
  if (state.strategyDetail) renderModelDetailPage();
  else {
    const focusedKey = document.activeElement?.dataset.modelKey;
    renderStrategy(data);
    const origin = history.state?.pulseModelReturn;
    if (origin) {
      const button = $(`[data-model-key="${CSS.escape(origin.key)}"]`);
      if (button) button.closest(".table-wrap").scrollLeft = origin.tableLeft;
      (button || $("#strategyWindow")).focus({ preventScroll: true });
      window.scrollTo({ top: origin.scrollTop, behavior: "instant" });
      const { pulseModelReturn, ...rest } = history.state;
      history.replaceState(rest, "");
    } else if (focusedKey) $(`[data-model-key="${CSS.escape(focusedKey)}"]`)?.focus({ preventScroll: true });
  }
}

async function loadStrategy(force = false) {
  const scope = strategyScope();
  if (!force && state.strategyScope === scope && state.strategy && Date.now() - state.strategyAt < 25000) {
    return;
  }
  if (state.strategyRequest?.scope === scope) return;
  const request = { scope };
  state.strategyRequest = request;
  const active = () => state.tab === "strategy" && state.strategyRequest === request && strategyScope() === scope;
  if (!state.strategy || state.strategyScope !== scope) renderStrategyStatus("正在读取策略数据…");
  try {
    const r = await fetch(scope === "all" ? "/api/strategy" : `/api/strategy?range=${scope}`, { cache: "no-store" });
    if (!r.ok) {
      if (active() && r.status === 403) {
        state.strategy = null;
        $("#strategyBody").replaceChildren();
        renderStrategyStatus("无权读取策略，请从本机入口重新打开。", true);
        return;
      }
      throw new Error();
    }
    const d = await r.json();
    if (!active()) return;
    if (d.error || !d.totals) throw new Error();
    state.strategy = d;
    state.strategyScope = scope;
    state.strategyAt = Date.now();
    renderStrategyRoute(d);
  } catch {
    if (active()) {
      state.strategy = null;
      renderStrategyStatus("暂时无法读取策略数据。", true);
    }
  } finally {
    if (state.strategyRequest === request) state.strategyRequest = null;
  }
}

function renderStrategyStatus(message, retry = false) {
  const el = $(state.strategyDetail ? "#modelDetailPage" : "#strategyBody");
  const hadFocus = el.contains(document.activeElement);
  el.innerHTML = `${state.strategyDetail ? modelBackToolbar() : ""}<article class="card"><div class="empty" role="${retry ? "alert" : "status"}">${message}${retry ? ' <button class="ghost" data-strategy-retry>重试</button>' : ""}</div></article>`;
  if (hadFocus) $("[data-model-back], [data-strategy-retry]", el)?.focus({ preventScroll: true });
}

/* ------------------------------- findings ------------------------------- */

function renderFindings() {
  const list = state.sev === "all" ? state.findings : state.findings.filter((f) => f.severity === state.sev);
  $("#findings").innerHTML = list.map((f) => findingCard(f, true)).join("") || `<div class="empty">该等级下暂无洞察</div>`;
  const daily = state.data?.insightDaily;
  $("#analysisMeta").textContent = state.data
    ? `分析窗口 30d · 生成于 ${formatTimestamp(state.data.analysisAt)} · 每日评估：今日 ${daily?.today || "—"} / 最新完成日 ${daily?.latestCompletedDay || "—"}（已存 ${daily?.snapshotDays ?? 0} 天快照）· 数据源 ${state.data.meta.source}`
    : "";
}

/* ------------------------------- load / render ------------------------------- */

function render() {
  if (state.tab === "sessions" && !state.currentSession) { loadSessions(state.sessionPage); return; }
  const d = state.data;
  if (!d || state.dataRange !== state.range) return;
  const o = d.overview;
  if (state.tab === "overview") renderOverview(o);
  else if (state.tab === "cost") renderCost(o);
  else if (state.tab === "tools") renderTools(o);
  else if (state.tab === "extensions") renderExtensions(o);
  else if (state.tab === "errors") renderErrorAnalysis(o);
  else if (state.tab === "projects") renderProjects(d.projects || [], d.scan, d.mergeCandidates || []);
  else if (state.tab === "insights") renderFindings();
}

async function load() {
  if (state.loading) { reloadPending = true; return; }
  clearTimeout(pending);
  pending = null;
  state.loading = true;
  const range = state.range;
  if (!state.data) {
    $("#overviewStatus").textContent = "正在读取总览…";
    $("#overviewStatus").hidden = false;
  }
  let accessError = false;
  try {
    const r = await fetch(`/api/overview?range=${range}`, { cache: "no-store" });
    if (range !== state.range) { reloadPending = true; return; }
    accessError = r.status === 403;
    if (!r.ok) {
      if (accessError) {
        state.data = null;
        state.dataRange = null;
        state.findings = [];
        for (const id of ["costChart", "cacheChart", "tokenChart"]) {
          destroyChart(id);
          const details = document.getElementById(`${id}Data`);
          details.replaceChildren();
          details.hidden = true;
        }
        $("#updatedAt").textContent = "";
        ["#kpiGrid", "#modelMix", "#signals", "#overviewErrorSummary", "#overviewRecommendations", "#insightPreview"].forEach((selector) => {
          const element = $(selector);
          if (element) element.replaceChildren();
        });
      }
      throw new Error("暂时无法读取数据");
    }
    const d = await r.json();
    if (typeof d.error === "string") throw new Error("暂时无法读取数据");
    if (range !== state.range) { reloadPending = true; return; }
    state.data = d;
    state.dataRange = range;
    state.findings = d.findings || [];
    $("#errorBanner").classList.add("hidden");
    const status = d.meta.sync?.status || "unavailable";
    $("#syncText").textContent = ({ ok: "采集正常", stale: "采集陈旧", degraded: "采集降级", unavailable: "尚未同步" })[status] || "状态未知";
    $("#liveState").classList.toggle("err", status !== "ok");
    $("#liveState").classList.toggle("ok", status === "ok");
    const lastSuccessAt = d.meta.sync?.lastSuccessAt ?? d.meta.syncedAt;
    const syncedAt = formatTimestamp(lastSuccessAt, "");
    $("#updatedAt").textContent = syncedAt ? `同步于 ${syncedAt} · ${range}` : "";
    render();
    if (document.activeElement === $("#scope-notes")) focusScopeNotes();
    if (state.tab === "strategy") loadStrategy();
    if (state.currentSession) {
      // keep drawer data fresh when it is open
      const id = state.currentSession;
      const request = state.drawerRequest;
      const rr = await fetch(`/api/session/${encodeURIComponent(id)}?range=${state.range}&toolPage=${state.toolPage}`);
      const dd = await rr.json();
       if (state.currentSession === id && range === state.range && request === state.drawerRequest) {
         if (rr.status === 403) {
           state.sessionDetail = null;
           if (state.drawerChart) { state.drawerChart.destroy(); state.drawerChart = null; }
           $("#sessionDetailPage").innerHTML = `<section class="card session-detail-error"><h2>无权读取会话</h2><p>请从本机入口重新打开。</p><button class="ghost" data-session-back>返回列表</button></section>`;
         } else if (rr.ok && !dd.error) { state.sessionDetail = dd; renderSessionDetail(dd); }
       }
    }
  } catch {
    if (range !== state.range) { reloadPending = true; return; }
    $("#overviewStatus").hidden = true;
    $("#errorBanner").classList.remove("hidden");
    const message = accessError ? "无权读取数据，请从本机入口重新打开。" :
      state.data ? "数据加载失败，请稍后重试。保留上次数据。" : "数据加载失败，请稍后重试。";
    $("#errorBanner").innerHTML = `${message}<button id="retryLoad" class="ghost">重试</button>`;
    $("#retryLoad").onclick = () => load();
    $("#syncText").textContent = "断线";
    $("#liveState").classList.remove("ok");
    $("#liveState").classList.add("err");
  } finally {
    state.loading = false;
    if (reloadPending) { reloadPending = false; scheduleLoad(1500); }
  }
}

let pending = null;
let reloadPending = false;
function scheduleLoad(delay = 1500) {
  if (pending) return;
  pending = setTimeout(load, delay);
}

/* ------------------------------- events ------------------------------- */

function rangeControlState() {
  if (state.tab === "config") return { disabled: true, note: "配置说明与数据口径不适用时间范围" };
  if (state.tab === "insights") return { disabled: true, note: "优化洞察固定使用 30d 评估窗口，不随全站时间范围切换" };
  if (state.tab === "strategy") return state.strategyWindow
    ? { disabled: false, note: `模型策略：当前窗口 ${state.range}` }
    : { disabled: true, note: "模型策略：全历史；点“切到当前窗口”后可切换时间段" };
  return { disabled: false, note: `当前窗口 ${state.range}` };
}

function syncRangeControls() {
  const { disabled, note } = rangeControlState();
  const config = state.tab === "config";
  const scope = $("#scopeLink");
  $(".range").hidden = config;
  $("#recordedUsd").hidden = config;
  scope.hidden = config;
  $(".pulse-brand").href = `#${routeParams("overview", "overview")}`;
  scope.href = `#${routeParams("overview", "overview", { section: "scope-notes" })}`;
  $$(".range button").forEach((button) => {
    const active = button.dataset.range === state.range;
    button.disabled = disabled;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  $("#rangeNote").textContent = note;
}

function setRange(range) {
  if (!RANGES.includes(range) || range === state.range) return false;
  state.range = range;
  state.sessionPage = 1;
  state.projectPages = { ...PROJECT_PAGES_DEFAULT };
  ++state.sessionRequest;
  $("#sessionExport").disabled = true;
  return true;
}

function focusScopeNotes() {
  const notes = $("#scope-notes");
  notes.focus({ preventScroll: true });
  notes.scrollIntoView({ block: "start", behavior: "instant" });
}

$("#scopeLink").addEventListener("click", (event) => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  if (location.hash === event.currentTarget.hash) { focusScopeNotes(); return; }
  writeRoute();
  history.replaceState({ ...history.state, pulseScopeReturn: {
    scrollTop: window.scrollY,
    ...(state.currentSession && { toolPage: state.toolPage, drawerTab: state.drawerTab, drawerPages: { ...state.drawerPages } }),
  } }, "");
  history.pushState({ pulseRangeRoute: true }, "", event.currentTarget.hash);
  restoreSessionDeepLink();
});

$$(".range button").forEach((b) => b.addEventListener("click", () => {
  if (b.disabled || !setRange(b.dataset.range)) return;
  localStorage.setItem("pulse.range", state.range);
  syncRangeControls();
  writeRoute();
  if (state.tab === "strategy") loadStrategy();
  if (state.currentSession) openSession(state.currentSession, { drawerTab: state.drawerTab });
  else if (state.tab === "sessions") loadSessions();
  load();
  if (state.currentProject) refreshProject();
}));

const navigation = {
  overview: [["overview", "使用概况"], ["insights", "优化洞察"]],
  projects: [["projects", "项目与仓库"]],
  sessions: [["sessions", "会话查询"]],
  cost: [["cost", "成本与模型"], ["strategy", "模型策略 · 全历史"]],
  reliability: [["tools", "工具可靠性"], ["errors", "错误与建议"], ["extensions", "扩展健康"]],
  settings: [["config", "配置说明与数据口径"]],
};

const navigationMeta = {
  overview: { group: "观察", labels: { overview: "使用概况", insights: "优化洞察" } },
  projects: { group: "工作区", labels: { projects: "项目与仓库" } },
  sessions: { group: "工作区", labels: { sessions: "会话查询" } },
  cost: { group: "用量与策略", labels: { cost: "成本与缓存", strategy: "模型策略" } },
  reliability: { group: "可靠性", labels: { tools: "工具可靠性", errors: "错误与建议", extensions: "扩展健康" } },
  settings: { group: "设置", labels: { config: "配置说明" } },
};

function navigate(tab, updateHash = true, preserveScroll = false) {
  const group = Object.keys(navigation).find((key) => navigation[key].some(([id]) => id === tab)) || "overview";
  state.tab = navigation[group].some(([id]) => id === tab) ? tab : navigation[group][0][0];
  if (state.tab !== "config") {
    ++state.configRequest;
    $("#configDocBody").replaceChildren();
  }
  if (state.currentProject && (state.tab !== "projects" || updateHash)) hideProject();
  if (state.tab !== "strategy") state.strategyRequest = null;
  if (state.strategyDetail && (state.tab !== "strategy" || updateHash)) setModelRoute(null);
  if ((state.tab !== "sessions" || updateHash) && state.currentSession) {
    ++state.drawerRequest;
    state.currentSession = null;
    state.sessionDetail = null;
    $("#sessionDetailPage").hidden = true;
    $("#sessionListPage").hidden = false;
    if (state.drawerChart) { state.drawerChart.destroy(); state.drawerChart = null; }
  }
  $$("#tabs button").forEach((x) => {
    x.classList.toggle("active", x.dataset.group === group);
    x.setAttribute("aria-current", x.dataset.group === group ? "page" : "false");
  });
  $$(".pulse-nav [data-tab]").forEach((x) => {
    const active = x.dataset.tab === state.tab;
    x.classList.toggle("active", active);
    x.setAttribute("aria-current", active ? "page" : "false");
  });
  $$(".pulse-nav [data-group]").forEach((x) => {
    const active = navigation[x.dataset.group]?.[0][0] === state.tab;
    x.classList.toggle("active", active);
    x.setAttribute("aria-current", active ? "page" : "false");
  });
  const meta = navigationMeta[group] || navigationMeta.overview;
  $("#navGroupLabel").textContent = meta.group;
  $("#navPageLabel").textContent = state.strategyDetail ? "模型渠道详情" : (meta.labels[state.tab] || "使用概况");
  $("#subtabs").innerHTML = navigation[group].map(([id, label]) => `<button data-tab="${id}" class="${id === state.tab ? "active" : ""}" aria-current="${id === state.tab ? "page" : "false"}">${id === "strategy" && state.strategyWindow ? "模型策略 · 当前窗口" : label}</button>`).join("");
  $("#subtabs").hidden = navigation[group].length === 1;
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${state.tab}`));
  syncRangeControls();
  $("#strategyWindow").hidden = state.tab !== "strategy";
  if (state.tab === "strategy") $("#strategyWindow").textContent = state.strategyWindow ? "切到全历史" : "切到当前窗口";
  if (updateHash) writeRoute();
  render();
  if (state.tab === "strategy") {
    if (state.strategy && state.strategyScope === strategyScope()) renderStrategyRoute(state.strategy);
    else renderStrategyStatus("正在读取策略数据…");
    loadStrategy();
  }
  if (state.tab === "config") loadConfigDoc();
  if (preserveScroll || (!updateHash && state.tab === "strategy")) return;
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function routeParams(view, tab, extra = {}) {
  const params = new URLSearchParams({ view, tab, range: state.range, ...extra });
  if (state.strategyWindow) params.set("strategy", "window");
  return params;
}

function markRangeRoute() {
  history.replaceState({ ...history.state, pulseRangeRoute: true }, "");
}

function writeRoute() {
  const group = Object.keys(navigation).find((key) => navigation[key].some(([id]) => id === state.tab)) || "overview";
  const params = routeParams(group, state.tab);
  if (state.currentSession) params.set("session", state.currentSession);
  if (state.currentProject) {
    params.set("project", state.currentProject);
    params.set("projectTab", state.projectTab);
  }
  if (state.strategyDetail) {
    params.set("model", state.strategyDetail.model);
    if (state.strategyDetail.provider) params.set("provider", state.strategyDetail.provider);
  }
  const routeState = { ...history.state, pulseRangeRoute: true };
  if (state.currentProject) routeState.pulseProjectPages = { range: state.range, pages: { ...state.projectPages } };
  else { delete routeState.pulseProjectDetail; delete routeState.pulseProjectPages; }
  if (!state.strategyDetail) delete routeState.pulseModelDetail;
  if (state.tab !== "strategy") delete routeState.pulseModelReturn;
  if (!state.currentSession) delete routeState.pulseSessionDetail;
  history.replaceState(routeState, "", `#${params}`);
}
$("#strategyWindow").addEventListener("click", () => {
  state.strategyWindow = !state.strategyWindow;
  state.strategy = null;
  writeRoute();
  navigate("strategy", false);
});

$(".pulse-brand").addEventListener("click", (event) => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  const target = event.currentTarget.hash;
  if (target !== location.hash) {
    markRangeRoute();
    history.pushState({ pulseRangeRoute: true }, "", target);
  }
  navigate("overview");
  if (state.dataRange !== state.range) load();
});

$(".pulse-nav").addEventListener("click", (e) => {
  const button = e.target.closest("[data-tab], [data-group]");
  if (!button) return;
  if (button.dataset.tab) navigate(button.dataset.tab);
  else if (navigation[button.dataset.group]) navigate(navigation[button.dataset.group][0][0]);
});
$("#subtabs").addEventListener("click", (e) => {
  const button = e.target.closest("[data-tab]");
  if (button) navigate(button.dataset.tab);
});

$$("#severityFilter button").forEach((b) => b.addEventListener("click", () => {
  state.sev = b.dataset.sev;
  $$("#severityFilter button").forEach((x) => {
    x.classList.toggle("active", x === b);
    x.setAttribute("aria-pressed", String(x === b));
  });
  renderFindings();
}));

$("#strategyBody").addEventListener("click", (e) => {
  const row = e.target.closest(".model-row");
  const button = row && $("[data-model-row]", row);
  if (button) showModelDetail(button);
});

$("#modelDetailPage")?.addEventListener("click", (e) => {
  if (e.target.closest("[data-model-back]")) {
    if (history.state?.pulseModelDetail) history.back();
    else { navigate("strategy"); $("#strategyWindow").focus(); }
    return;
  }
  const tab = e.target.closest("[data-channel-tab]");
  if (tab && state.strategyDetail) {
    state.strategyDetail.provider = tab.dataset.channelTab;
    writeRoute();
    renderModelDetailPage();
    $('[data-channel-tab][aria-selected="true"]')?.focus();
  }
});

$("#modelDetailPage").addEventListener("keydown", (e) => {
  const tab = e.target.closest("[data-channel-tab]");
  if (!tab || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
  e.preventDefault();
  const tabs = $$("[data-channel-tab]", tab.parentElement);
  const index = tabs.indexOf(tab);
  const next = e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : (index + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
  tabs[next].click();
});

document.addEventListener("click", (e) => {
  if (e.target.closest("[data-strategy-retry]")) { loadStrategy(true); return; }
  if (e.target.closest("#resetProjectFilter")) { state.projectFilter = null; renderProjects(state.data?.projects || [], state.data?.scan, state.data?.mergeCandidates || []); return; }
  const sessionPage = e.target.closest("[data-session-page]");
  if (sessionPage && !sessionPage.disabled) { loadSessions(Number(sessionPage.dataset.sessionPage)); return; }
  if (e.target.closest("[data-session-back]")) { closeDrawer(); return; }
  const retrySession = e.target.closest("[data-session-retry]");
  if (retrySession) { openSession(retrySession.dataset.sessionRetry); return; }
  const drawerTab = e.target.closest("[data-drawer-tab]");
  if (drawerTab && state.currentSession && state.sessionDetail) {
    state.drawerTab = drawerTab.dataset.drawerTab;
    renderSessionDetail(state.sessionDetail);
    return;
  }
  const drawerPage = e.target.closest("[data-drawer-page]");
  if (drawerPage && !drawerPage.disabled && state.currentSession && state.sessionDetail) {
    const [key, page] = drawerPage.dataset.drawerPage.split(":");
    if (key === "tools") { state.toolPage = Number(page); openSessionPage(state.currentSession, state.toolPage); return; }
    state.drawerPages[key] = Number(page);
    renderSessionDetail(state.sessionDetail);
    return;
  }
  const sortHead = e.target.closest("th[data-sort-col]");
  if (sortHead) {
    const table = sortHead.closest("table");
    const current = sortHead.dataset.sortDirection || "desc";
    const direction = current === "desc" ? "asc" : "desc";
    sortTable(table, Number(sortHead.dataset.sortCol), sortHead.dataset.sortType || "text", direction);
    state.tableSort[table.id] = { col: Number(sortHead.dataset.sortCol), type: sortHead.dataset.sortType || "text", direction };
    table.querySelectorAll("th[data-sort-col]").forEach((th) => {
      th.dataset.sortDirection = th === sortHead ? direction : "desc";
      th.textContent = `${th.textContent.replace(/\s+↕|\s+↑|\s+↓/g, "")} ${th === sortHead ? (direction === "asc" ? "↑" : "↓") : "↕"}`;
    });
    return;
  }
  const pageButton = e.target.closest("[data-tool-page]");
  if (pageButton && !pageButton.disabled && state.currentSession) {
    state.toolPage = Number(pageButton.dataset.toolPage);
    openSessionPage(state.currentSession, state.toolPage);
    return;
  }
  const goto = e.target.closest("[data-goto]");
  if (goto) {
    const tab = goto.dataset.goto;
    navigate(tab);
  }
  const openProj = e.target.closest("[data-open-project]");
  if (openProj) {
    openProject(openProj.dataset.openProject);
    return;
  }
  const row = e.target.closest("[data-session]");
  if (row) openSession(row.dataset.session);
});

async function openSessionPage(id, page) {
  const request = ++state.drawerRequest;
  const range = state.range;
  try {
    const r = await fetch(`/api/session/${encodeURIComponent(id)}?range=${state.range}&toolPage=${page}`, { cache: "no-store" });
    const d = await r.json();
    if (state.currentSession !== id || request !== state.drawerRequest || range !== state.range) return;
    if (r.status === 403) state.sessionDetail = null;
    if (!r.ok || d.error) throw new Error("暂时无法读取会话详情");
    state.sessionDetail = d; renderSessionDetail(d);
  } catch (err) {
    if (state.currentSession === id && request === state.drawerRequest && range === state.range) $("#sessionDetailPage").innerHTML = `<div class="session-detail-toolbar"><button class="ghost" data-session-back>← 返回会话列表</button></div><section class="card session-detail-error"><h2>工具调用暂时无法加载</h2><p>当前详情数据未能更新。</p><button class="primary" data-session-retry="${esc(id)}">重试</button></section>`;
  }
}

document.addEventListener("keydown", (e) => {
  if ($("#pulseDialog").open) return;
  const action = e.target.closest("tr[data-project], .mini-insight[data-goto]");
  if (action && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); action.click(); return; }
  const sessionRow = e.target.closest("tr[data-session]");
  if (sessionRow && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); openSession(sessionRow.dataset.session); return; }
  if (e.key === "Escape" && state.currentSession) { closeDrawer(); return; }
});

function restoreSessionDeepLink(fromHistory = false) {
  const params = new URLSearchParams(location.hash.slice(1));
  // App-created history entries restore the page, while explicit deep links can select a range.
  const keepRange = fromHistory && history.state?.pulseRangeRoute;
  const rangeChanged = !keepRange && setRange(params.get("range"));
  if (keepRange) {
    params.set("range", state.range);
    if (state.strategyWindow) params.set("strategy", "window");
    else params.delete("strategy");
    if (`#${params}` !== location.hash) history.replaceState(history.state, "", `#${params}`);
  }
  const scopeReturn = history.state?.pulseScopeReturn;
  if (scopeReturn) {
    const { pulseScopeReturn, ...rest } = history.state;
    history.replaceState(rest, "");
  }
  if (!scopeReturn && params.has("session") && !history.state?.pulseSessionDetail && params.get("session") !== state.currentSession) {
    state.sessionOrigin = null;
    state.sessionListSnapshot = null;
  }
  state.strategyWindow = params.get("strategy") === "window";
  const view = params.get("view") || "overview";
  if (!params.has("session") && state.currentSession) {
    const targetTab = params.get("tab") || navigation[view]?.[0][0] || view;
    const originTab = new URLSearchParams((state.sessionOrigin?.hash || "").slice(1)).get("tab") || "sessions";
    if (targetTab === originTab) { restoreSessionList(); return; }
    ++state.drawerRequest;
    state.currentSession = null;
    state.sessionDetail = null;
    $("#sessionDetailPage").hidden = true;
    $("#sessionListPage").hidden = false;
    if (state.drawerChart) { state.drawerChart.destroy(); state.drawerChart = null; }
  }
  const tab = params.get("tab") || navigation[view]?.[0][0] || view;
  const scopeNotes = tab === "overview" && params.get("section") === "scope-notes";
  const model = tab === "strategy" && !params.has("session") ? params.get("model") : null;
  const project = tab === "projects" && !params.has("session") && params.get("project");
  if (project) {
    const ready = openProject(project, params, scopeReturn);
    if (scopeReturn) restoreScopeLink(scopeReturn, ready);
    return;
  }
  const leavingProject = Boolean(state.currentProject && tab === "projects");
  if (leavingProject) hideProject();
  setModelRoute(model, params.get("provider") || "");
  navigate(tab, false, Boolean(scopeNotes || scopeReturn));
  if (scopeNotes) focusScopeNotes();
  if (model && !scopeReturn) $("[data-model-back]", $("#modelDetailPage"))?.focus({ preventScroll: true });
  if (leavingProject) requestAnimationFrame(restoreProjectListPosition);
  const id = params.get("session");
  let ready;
  if (id) {
    if (!state.sessionListSnapshot) state.sessionListSnapshot = {
      range: state.range, query: state.sessionQuery, errorsOnly: state.sessionError,
      sort: $("#sessionSort")?.value || "cost", page: state.sessionPage,
      scrollTop: 0, focusedId: id,
    };
    if (state.currentSession !== id || rangeChanged) ready = openSession(id, scopeReturn);
  } else if (state.currentSession) restoreSessionList();
  if (scopeReturn) restoreScopeLink(scopeReturn, ready);
}

function restoreScopeLink({ scrollTop }, ready) {
  const link = $("#scopeLink");
  link.focus({ preventScroll: true });
  const restoreScroll = () => {
    if (document.activeElement === link) window.scrollTo({ top: scrollTop, behavior: "instant" });
  };
  restoreScroll();
  if (ready) void ready.then(restoreScroll);
}
window.addEventListener("hashchange", () => {
  restoreSessionDeepLink(true);
  if (state.dataRange !== state.range || (!state.currentSession && state.tab !== "sessions")) load();
});

$("#sessionFilters").addEventListener("submit", (event) => {
  event.preventDefault();
  state.sessionQuery = $("#sessionSearch").value.trim(); state.sessionError = $("#sessionErrors").checked; loadSessions(1);
});
$("#sessionErrors")?.addEventListener("change", () => { state.sessionError = $("#sessionErrors").checked; loadSessions(1); });
$("#sessionSort").addEventListener("change", () => loadSessions(1));
$("#sessionReset").addEventListener("click", () => {
  $("#sessionFilters").reset();
  state.sessionQuery = ""; state.sessionError = false; loadSessions(1);
});
$("#sessionExport").addEventListener("click", () => {
  if (!state.sessionRows.length || $("#sessionExport").disabled) return;
  const url = URL.createObjectURL(new Blob([sessionCsv(state.sessionRows, state.sessionExportRange)], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url; link.download = `pulse-sessions-${state.sessionExportRange}-page${state.sessionPage}.csv`;
  document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

const es = new EventSource("/api/stream");
es.addEventListener("hello", () => {
  scheduleLoad();
});
es.onopen = () => { $("#streamStatus").hidden = true; };
es.addEventListener("tick", () => scheduleLoad());
es.onerror = () => {
  $("#streamStatus").hidden = false;
};

setInterval(() => scheduleLoad(), 8000);
restoreSessionDeepLink();
load();
