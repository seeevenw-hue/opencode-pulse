const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const PROJECT_PAGES_DEFAULT = { assessment: 1, repo: 1, plans: 1, checklist: 1, iterations: 1, sessions: 1, models: 1, tools: 1 };

const state = {
  range: localStorage.getItem("pulse.range") || "7d",
  tab: "overview",
  sev: "all",
  data: null,
  findings: [],
  loading: false,
  chart: {},
  drawerChart: null,
  currentSession: null,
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
  strategy: null,
  strategyAt: 0,
  strategyLoading: false,
  strategyDetail: null,
  configDoc: null,
};

const COLORS = {
  main: "#38bdf8",
  sub: "#a78bfa",
  accent: "#7dd3fc",
  green: "#34d399",
  rose: "#fb7185",
  amber: "#fbbf24",
  lime: "#a3e635",
  grid: "rgba(148,163,184,.09)",
  text: "#8b98ab",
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
function dateShort(ts) {
  if (!ts) return "—";
  return new Date(ts).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
}
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function shortModel(m) {
  if (!m) return "—";
  return m.replace(/^[^/]+\//, "");
}
function bucketLabel(label) {
  if (!label) return "";
  if (label.includes("T")) return label.slice(11, 16);
  return label.slice(5);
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
Chart.defaults.plugins.tooltip.backgroundColor = "rgba(9,13,20,.96)";
Chart.defaults.plugins.tooltip.borderColor = "rgba(148,163,184,.22)";
Chart.defaults.plugins.tooltip.borderWidth = 1;
Chart.defaults.plugins.tooltip.titleColor = "#e6edf7";
Chart.defaults.plugins.tooltip.bodyColor = "#b9c4d4";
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
  const labels = o.series.labels.map(bucketLabel);
  makeChart("costChart", {
    type: "bar",
    data: {
      labels,
      datasets: [
        { type: "bar", label: "主会话", data: o.series.mainCost, backgroundColor: "rgba(56,189,248,.62)", borderRadius: 3, stack: "cost", barPercentage: .74 },
        { type: "bar", label: "子代理", data: o.series.subCost, backgroundColor: "rgba(167,139,250,.66)", borderRadius: 3, stack: "cost", barPercentage: .74 },
        { type: "line", label: "总量", data: o.series.cost, borderColor: "rgba(226,232,240,.55)", borderWidth: 1.2, pointRadius: 0, tension: .3 },
      ],
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      scales: {
        x: axis({ stacked: true, ticks: { color: COLORS.text, maxRotation: 0, autoSkip: true, maxTicksLimit: 12 } }),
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
      labels: o.series.labels.map(bucketLabel),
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
        { label: "目标", data: o.series.hit.map(() => 80), borderColor: "rgba(251,191,36,.30)", borderWidth: 1, borderDash: [4, 4], pointRadius: 0 },
      ],
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      scales: {
        x: axis({ ticks: { color: COLORS.text, maxRotation: 0, autoSkip: true, maxTicksLimit: 10 } }),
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
      labels: o.series.labels.map(bucketLabel),
      datasets: [
        { type: "bar", label: "缓存复用", data: o.series.cacheRead, backgroundColor: "rgba(125,211,252,.38)", stack: "tok", borderRadius: 3, barPercentage: .72 },
        { type: "bar", label: "全额输入", data: o.series.input, backgroundColor: "rgba(251,191,36,.55)", stack: "tok", borderRadius: 3, barPercentage: .72 },
        { type: "line", label: "输出", data: o.series.output, borderColor: COLORS.lime, borderWidth: 1.6, pointRadius: 0, tension: .3, yAxisID: "y1" },
      ],
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      scales: {
        x: axis({ stacked: true, ticks: { color: COLORS.text, maxRotation: 0, autoSkip: true, maxTicksLimit: 10 } }),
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
    { label: "模型步成本", value: money(k.cost), sub: `${money(k.avgStepCost)} / step`, d: delta(k.cost, p.cost, { inverse: true }), spark: sparkline(o.series.cost, COLORS.accent) },
    { label: "缓存命中", value: pct(k.cacheHit), sub: `${tok(k.cacheRead)} cache.read`, d: delta(k.cacheHit, p.cacheHit, { unit: "pp" }), spark: sparkline(o.series.hit.map((v) => v ?? 0), COLORS.lime) },
    { label: "模型步", value: int(k.steps), sub: `${int(k.prompts)} prompts · ${int(k.sessions)} sessions`, d: delta(k.steps, p.steps), spark: sparkline(o.series.steps, "#c4b5fd") },
    { label: "错误率", value: pct(k.errorRate), sub: `${k.errors} errors · ${k.retries} retries`, d: delta(k.errorRate, p.errorRate, { inverse: true, unit: "pp" }), spark: sparkline(errorPerBucket, COLORS.rose) },
  ];
  $("#kpiGrid").innerHTML = cards.map((c) => `
    <div class="kpi">
      <div class="label"><span>${c.label}</span><span class="mono">${c.sub}</span></div>
      <div class="value">${c.value}</div>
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
    { k: "错误率最高工具", s: worstTool ? `${worstTool.errors}/${worstTool.calls} 失败 · P95 ${dur(worstTool.p95)}` : "—", v: worstTool ? pct(worstTool.errorPct) : "—", cls: worstTool && worstTool.errorPct >= 10 ? "bad" : "warn" },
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

function lifecycleHtml(f) {
  const lc = f.lifecycle;
  if (!lc) return "";
  const meta = LIFE_LABEL[lc.status] || { label: lc.status, cls: "", hint: "" };
  const days = (lc.days || []).map((d) => {
    const st = d.unknown ? "unknown" : d.active ? "on" : "off";
    const tip = `${d.day}：${d.unknown ? "无日志数据（未知）" : d.active ? "触发且近期指标仍异常" : d.triggered ? "历史触发，但近期指标已回落" : "未触发"}${d.live ? "（今日实时）" : ""}`;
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
  if (!full) {
    return `<div class="mini-insight ${sev}" data-goto="insights" tabindex="0" role="button" aria-label="查看洞察：${esc(f.title)}">
      <span class="bar"></span>
      <div><div class="t">${esc(f.title)} ${life ? `<span class="mini-life ${esc(f.lifecycle.status)}">${esc(life.label)}</span>` : ""}</div><div class="d">${esc(f.summary)}</div></div>
      <span class="sev">${sevLabel}</span>
    </div>`;
  }
  const conf = f.confidence || { level: "low", reason: "" };
  const v = f.validation || {};
  return `<article class="finding ${sev}">
    <div class="finding-top">
      <h3>${esc(f.title)} <span class="sev ${sev}">${sevLabel}</span></h3>
      <span class="conf ${esc(conf.level)}" title="${esc(conf.reason || "")}">${esc(CONF_LABEL[conf.level] || conf.level)}</span>
    </div>
    <p class="summary">${esc(f.summary)}</p>
    ${lifecycleHtml(f)}
    ${f.lifecycle && !f.live ? `<div class="finding-stale">当前 30 天窗口内未再触发；以下为最近一次触发日（${esc(f.lifecycle.lastTriggeredDay || "—")}）的快照记录，保留用于持续观察。</div>` : ""}
    <div class="evidence">${f.evidence.map((e) => `<div class="ev"><div class="k">${esc(e.label)}</div><div class="v">${esc(e.value)}</div></div>`).join("")}</div>
    <div class="finding-foot">
      <div class="box"><div class="k">优化方向 · 未验证</div><div class="v">${esc(f.direction || "")}</div></div>
      <div class="box check"><div class="k">验证方案</div><div class="v">
        ${v.hypothesis ? `<div class="vr"><span>假设</span>${esc(v.hypothesis)}</div>` : ""}
        ${v.method ? `<div class="vr"><span>做法</span>${esc(v.method)}</div>` : ""}
        ${v.metric ? `<div class="vr"><span>指标</span>${esc(v.metric)}</div>` : ""}
        ${v.window ? `<div class="vr"><span>周期</span>${esc(v.window)}</div>` : ""}
        ${v.rollback ? `<div class="vr"><span>回滚</span>${esc(v.rollback)}</div>` : ""}
      </div></div>
    </div>
    <div class="conf-note">证据强度：${esc(CONF_LABEL[conf.level] || conf.level)}${conf.reason ? " · " + esc(conf.reason) : ""}${f.arithmetic ? " · " + esc(f.arithmetic) : ""}</div>
  </article>`;
}

function renderInsightPreview() {
  $("#insightPreview").innerHTML = state.findings.slice(0, 3).map((f) => findingCard(f)).join("") || `<div class="empty">暂无洞察</div>`;
}

function renderOverview(o) {
  renderKpis(o);
  renderCostChart(o);
  renderCacheChart(o);
  renderTokenChart(o);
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
  const sources = Array.isArray(o.errors) ? [] : (o.errors?.sources || []);
  const total = errors.reduce((sum, item) => sum + (item.c || 0), 0);
  $("#errorSummary").innerHTML = errors.map((e) => {
    const samples = sources.filter((s) => (s.error_category || s.error_type) === e.type || s.error_type === e.type).slice(0, 2);
    const typeSamples = samples.map((s) => s.error_msg).filter(Boolean);
    const text = `${e.type} ${e.sample || ""}`;
    const cause = /invalid-output/i.test(text) || /finish_reason/i.test(text) ? "样本显示 provider 流结束时缺少 finish_reason，符合响应流被截断或 provider 兼容层未正确传递结束标记的特征；聚合记录无法区分两者。" : /rate|429/i.test(text) ? "错误类型或样本指向限流，可能与并发 / 配额有关，需对照 provider 请求日志确认。" : /timeout|network|unavailable|overload|transport/i.test(text) ? "样本指向传输中断、超时或服务暂不可用，需对照同一时间的 provider 状态与网络日志。" : /context|token|length/i.test(text) ? "错误可能与上下文或 token 限制有关，需从完整响应和请求大小核实。" : "当前分类与样本不足以确认根因；需要结合对应会话、完整 provider 响应和服务日志判断。";
    const recommendation = /invalid-output/i.test(text) || /finish_reason/i.test(text) ? "检查对应 provider 的流式响应完整性与兼容层日志；对比同模型其他渠道。若确认偶发截断，评估有限重试或备用渠道，并监控重试后的成功率与重复成本。" : /rate|429/i.test(text) ? "检查限流与并发；仅对可重试错误采用带抖动的退避，并确认预算上限。" : /timeout|network|unavailable|overload|transport/i.test(text) ? "核对 provider 状态与网络日志；验证 timeout、有限重试及备用渠道。" : /context|token|length/i.test(text) ? "检查上下文 / token 限制，减少大工具输出并验证压缩策略。" : "从样本消息和对应会话核实请求参数、provider 日志与上下文；确认根因后再调整配置。";
    return `<article class="error-analysis-card"><div class="error-analysis-top"><h3 class="mono">${esc(e.type)}</h3><strong>${int(e.c)} 次</strong><span class="pill err">${total ? pct(e.c / total * 100) : "0%"}</span></div><div class="error-track"><i style="width:${total ? e.c / total * 100 : 0}%"></i></div><div class="error-analysis-body"><div><b>初步分析 · 待日志确认</b><p>${esc(cause)}</p></div><div><b>优化 / 修复建议</b><p>${esc(recommendation)}</p></div>${typeSamples.length ? `<div><b>错误样本</b>${typeSamples.map((m) => `<p class="mono">${esc(m)}</p>`).join("")}</div>` : `<div><b>错误样本</b><p>${esc(e.sample || "暂无样本消息")}</p></div>`}</div></article>`;
  }).join("") || `<div class="empty">当前窗口没有模型错误</div>`;
  $("#configRecommendations").innerHTML = configRecommendations(o).map((r) => `<article class="recommendation-card"><h3>${esc(r.title)}</h3><div class="recommendation-signal">${esc(r.signal)}</div><p><b>可能原因</b>${esc(r.cause)}</p><p><b>建议动作</b>${esc(r.action)}</p><p><b>可检查配置</b>${esc(r.config)}</p></article>`).join("");
}

/* ------------------------------- cost ------------------------------- */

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
        const hit = p.cache_read + p.input ? (p.cache_read / (p.cache_read + p.input)) * 100 : 0;
        return `<tr>
          ${i === 0 ? `<td rowspan="${ps.length}"><div class="mono">${esc(shortModel(r.model))}</div><div class="dim" style="font-size:10px">${ps.length} 个渠道</div></td>` : ""}
          <td><span class="pill ${p.provider.includes("subagent") ? "sub" : "main"}">${esc(p.provider)}</span></td>
          <td class="mono base-url">${esc(p.base_url || "未配置")}</td>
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
        <td><span class="mono">${esc(shortModel(m.model))}</span> <span class="dim">${esc(m.provider)}${m.variant ? " · " + esc(m.variant) : ""}</span>${m.base_url ? `<div class="mono base-url" title="当前配置 Base URL">${esc(m.base_url)}</div>` : ""}</td>
        <td><span class="pill ${m.is_sub ? "sub" : "main"}">${m.is_sub ? "子代理" : "主会话"}</span></td>
        <td class="num">${int(m.steps)}</td>
        <td class="num">${money(m.cost)}</td>
        <td class="num">${money(m.steps ? m.cost / m.steps : 0)}</td>
        <td class="num">${cacheWithDelta(m.hit, m.previous_hit)}</td>
        <td class="num">${m.errors}</td>
        <td><div class="mix-track" style="min-width:90px"><i class="${m.is_sub ? "sub" : ""}" style="width:${Math.max(2, (m.cost / maxCost) * 100)}%"></i></div></td>
      </tr>`).join("")}</tbody>`;
  renderProviderCompare(o);

  const maxAgent = Math.max(...o.agents.map((a) => a.cost), 0.0001);
  $("#agentTable").innerHTML = `
    <thead><tr><th>Agent</th><th class="num">步数</th><th class="num">成本</th><th class="num">命中</th><th class="num">错误</th><th>占比</th></tr></thead>
    <tbody>${o.agents.map((a) => `
      <tr>
        <td class="mono">${esc(a.agent)}</td>
        <td class="num">${int(a.steps)}</td>
        <td class="num">${money(a.cost)}</td>
        <td class="num">${pct(a.hit)}</td>
        <td class="num">${a.errors}</td>
        <td><div class="mix-track" style="min-width:90px"><i style="width:${Math.max(2, (a.cost / maxAgent) * 100)}%"></i></div></td>
      </tr>`).join("")}</tbody>`;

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
  const errTypes = o.errors?.types || o.errors;  // 兼容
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
    }).join("")}</tbody>`;

  const errTotal = errTypes.reduce((a, e) => a + e.c, 0);
  const maxErr = Math.max(...errTypes.map((e) => e.c), 1);
  $("#errorList").innerHTML = errTypes.map((e, i) => {
    // 找出该错误类型的典型来源
    const sourcesForType = errSources.filter(s => s.error_type === e.type || (e.type === 'unknown' && !s.error_type));
    const topSource = sourcesForType[0];
    return `<div class="bar-row err">
      <div class="top">
        <span class="name">${esc(e.type)}</span>
        <span class="val">${e.c} · ${pct((e.c / errTotal) * 100, 0)}</span>
      </div>
      <div class="track"><i style="width:${(e.c / maxErr) * 100}%"></i></div>
      <div class="sub" title="${esc(e.sample || "")}" style="font-size:10.5px">
        ${topSource ? `来源：${esc(shortModel(topSource.model))} [${esc(topSource.agent || "—")}] ${esc((topSource.error_msg || "").slice(0, 48))}` : esc((e.sample || "").slice(0, 48))}
      </div>
    </div>`;
  }).join("") || `<div class="empty">窗口内没有模型错误</div>`;

  const failing = o.tools.filter((t) => t.errors > 0).sort((a, b) => b.errors - a.errors).slice(0, 6);
  $("#toolErrors").innerHTML = failing.map((t) => {
    const errTypesMap = t.errorTypes || {};
    // 获取错误样本的来源
    const src = t.sampleSource || {};
    const modelLabel = src.model ? shortModel(src.model) : null;
    const agentLabel = src.agent || "—";
    return `<div class="error-card">
      <h3><span class="mono">${esc(t.tool)}</span><span>${t.errors} err · ${pct(t.errorPct)}</span></h3>
      <div class="types">${Object.keys(errTypesMap).length ? Object.entries(errTypesMap).map(([k, v]) => `<span class="pill err">${esc(k)} × ${v}</span>`).join("") : `<span class="pill">no type</span>`}</div>
      <p style="font-size:10.5px;color:var(--faint);margin:4px 0">${esc(t.sample || "—")}</p>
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
       <div class="gateway-events">${gatewayErrors.slice(0, 6).map(s => `<div class="gateway-event"><span class="mono">${esc(shortModel(s.model))}</span><span>${esc(s.provider || "—")}</span><span>耗时 ${dur(s.duration_ms)}</span><span>TTFT ${dur(s.ttft_ms)}</span><span title="${esc(s.error_msg || "")}">${esc((s.error_msg || "").slice(0, 100))}</span></div>`).join("")}</div></div>`
    : "";
  const errorRootCauses = errSources.slice(0, 6).map(s => ({
    type: s.error_type,
    model: shortModel(s.model),
    session: s.session_id?.slice(0, 22) || "未知",
    agent: s.agent || "—",
    msg: s.error_msg?.slice(0, 80) || "—"
  }));
  $("#rootCauseSection").innerHTML = gatewayPanel + (errorRootCauses.length
    ? `<h4 style="margin:12px 0 8px;font-weight:600">问题根因分析</h4>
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
        <span class="val">${u.calls} 次 · ${dateShort(u.last)}</span>
      </div>
      <div class="track"><i style="width:${(u.calls / maxCalls) * 100}%"></i></div>
      ${u.sample ? `<div class="sub">${esc(u.sample)}</div>` : ""}
    </div>`).join("") || `<div class="empty">窗口内没有 skill 调用</div>`;

  $("#unusedSkills").innerHTML = s.unused.length
    ? s.unused.slice(0, 40).map((x) => `<span class="chip">${esc(x)}</span>`).join("") + (s.unused.length > 40 ? `<span class="chip more">+${s.unused.length - 40}</span>` : "")
    : `<div class="empty">所有已安装 skill 都有调用</div>`;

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
    <div class="stat full"><div class="k">来源分组</div><div class="health-sources">${Object.entries(h.bySource || {}).sort((a,b) => (b[1].error + b[1].warn) - (a[1].error + a[1].warn)).map(([name, v]) => `<div class="health-source"><span>${esc(name)}</span><b class="${v.error ? "bad" : "warn"}">ERROR ${v.error} · WARN ${v.warn}</b></div>`).join("") || `<span class="dim">暂无分组数据（重启/下一次同步后生成）</span>`}</div></div>
    <div class="stat full"><div class="k">如何判断</div><div class="health-help">WARN 主要表示连接或配置尝试失败；只有在你实际使用对应插件、并出现功能失败或会话变慢时才需要处理。ERROR 优先处理。这里扫描的是 OpenCode 日志最近 ${h.scannedMb || 0}MB，不是当前时间窗口。</div></div>
    ${(h.samples || []).slice(0, 2).map((x) => `<div class="stat full"><div class="k">样本</div><div class="v" style="font-size:10.5px;font-family:var(--mono);color:var(--muted);word-break:break-all">${esc(x)}</div></div>`).join("")}`
    : `<div class="empty">暂无插件健康数据</div>`;
}

/* ------------------------------- sessions ------------------------------- */

function renderSessions(o) {
  const sessions = Array.isArray(o) ? o : (o?.sessions || []);
  $("#sessionTable").innerHTML = `
    <thead><tr><th>会话</th><th>Agent</th><th>模型</th><th class="num">成本</th><th class="num">步数</th><th class="num">缓存</th><th class="num">错误</th><th class="num">最近活动</th></tr></thead>
    <tbody>${sessions.map((s) => `
      <tr data-session="${esc(s.id)}" tabindex="0" role="button" aria-label="打开会话 ${esc(s.title || s.id)}" style="cursor:pointer">
        <td><div style="max-width:440px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(s.title || s.id)}</div><div class="dim mono" style="font-size:10px">${esc(s.id.slice(0, 22))}${s.parent ? " · sub" : ""}</div></td>
        <td><span class="pill ${s.parent ? "sub" : "main"}">${esc(s.agent)}</span></td>
        <td class="mono dim">${esc(shortModel(s.model))}</td>
        <td class="num">${money(s.cost)}${s.compactions ? `<div class="dim" style="font-size:10px">压缩另计 ${money(s.compaction_cost)}</div>` : ""}</td>
        <td class="num">${int(s.steps)}</td>
        <td class="num">${pct(s.hit)}</td>
        <td class="num" style="color:${s.errors ? "var(--rose)" : "var(--faint)"}">${s.errors}</td>
        <td class="num dim" data-sort-value="${s.last || 0}">${dateShort(s.last)}</td>
      </tr>`).join("") || `<tr><td colspan="8" class="empty">没有匹配的会话，请清空筛选或扩大时间范围。</td></tr>`}</tbody>`;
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
    if (d.error) throw new Error(d.error);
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

function dateFull(ts) {
  if (!ts) return "—";
  return new Date(ts).toLocaleString("zh-CN", {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  });
}

function projectStatus(p) {
  if (!p.scanned_at) return { label: "待扫描", cls: "" };
  if (!p.path_exists) return { label: "目录缺失", cls: "err" };
  if (p.repo_error) return { label: "扫描异常", cls: "err" };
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
  el.textContent = `仓库扫描于 ${dateFull(s.at || s.scanned_at)} · ${int(s.scanned)} 个项目 · ${int(s.gitProjects)} 个 Git 项目${s.errors ? ` · ${int(s.errors)} 个异常` : ""}${scan.scanning ? " · 扫描中…" : ""}`;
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
  if (!el || !d) return;
  const groups = d.groups || [];
  const errors = (d.errors || []).map((x) => `<div class="config-error"><b>${esc(x.scope)} 配置解析失败</b><span class="mono">${esc(x.path || "未知路径")}</span><span>${esc(x.error)}</span></div>`).join("");
  el.innerHTML = `<article class="card config-intro"><header class="card-head"><div><h2>OpenCode 配置说明</h2><p>按能力维度解释当前版本可配置项、可选值和影响范围</p></div><span class="target">${d.configured.filter((x) => x.configured).length} 项已配置</span></header><div class="config-note">${esc(d.note)} · Schema：<a href="${esc(d.schema)}" target="_blank" rel="noreferrer">opencode.ai/config.json</a> · 配置目录：<span class="mono">${esc(d.configDir)}</span></div>${errors}</article>
    ${groups.map((group) => `<article class="card config-group"><header class="card-head"><div><h2>${esc(group)}</h2><p>${group === "缓存与 Provider" ? "优先关注缓存键、Provider 兼容性、缓存 TTL 与请求路由" : "配置项的作用、可接受值、默认值与对运行行为的影响"}</p></div></header><div class="config-table-wrap"><table class="config-table"><thead><tr><th>配置路径</th><th>类型</th><th>可选值 / 示例</th><th>默认值</th><th>默认来源</th><th>当前状态</th><th>影响</th></tr></thead><tbody>${d.configured.filter((x) => x.group === group).map((x) => `<tr><td><code>${esc(x.key)}</code><div class="dim">${esc(x.title)}</div></td><td class="mono dim">${esc(x.type)}</td><td>${esc(x.values)}</td><td class="wrap-cell">${esc(x.defaultValue || "未声明")}</td><td class="wrap-cell mono dim">${esc(x.defaultSource || "unknown")}</td><td>${x.configured ? `<span class="pill ok">已配置</span><pre>${esc(JSON.stringify(x.current, null, 2))}</pre>` : `<span class="pill">默认</span>`}</td><td class="wrap-cell">${esc(x.impact)}</td></tr>`).join("")}</tbody></table></div></article>`).join("")}`;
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
  const list = projects || [];
  const total = list.length;
  const active = list.filter((p) => p.sessions > 0).length;
  const cost = list.reduce((a, p) => a + p.cost, 0);
  const missing = list.filter((p) => p.scanned_at && !p.path_exists).length;
  const dirty = list.filter((p) => p.is_git && p.dirty_total > 0).length;
  const archived = list.filter((p) => p.archived_at).length;
  const attention = list.filter((p) => (p.scanned_at && !p.path_exists) || (p.is_git && p.dirty_total > 0) || p.archived_at).length;
  const cards = [
    { label: "项目总数", value: int(total), sub: `窗口活跃 ${int(active)}` },
    { label: "窗口项目成本", value: money(cost), sub: `范围 ${state.data?.overview?.rangeLabel || state.range}` },
    { label: "活跃项目", value: int(active), sub: "窗口内有模型步" },
    { label: "仓库待关注", value: int(attention), sub: `缺失 ${missing} · 未提交 ${dirty} · 归档 ${archived}` },
  ];
  $("#projectKpis").innerHTML = cards.map((c) => `
    <div class="kpi">
      <div class="label"><span>${c.label}</span><span class="mono">${esc(c.sub)}</span></div>
      <div class="value">${c.value}</div>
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
    }).join("") || `<tr><td colspan="5"><div class="empty">没有符合条件的项目${onlyActive ? "，取消勾选“仅有会话”查看全部" : ""}</div></td></tr>`}</tbody>`;
  renderMergeCandidates(candidates);
  renderProjectScanMeta(scan);
  renderRepositoryHealth(state.data?.repositoryHealth);
}

async function loadConfigDoc() {
  try {
    const r = await fetch("/api/config-doc", { cache: "no-store" });
    const d = await r.json();
    if (d.error) throw new Error(d.error);
    state.configDoc = d;
    if (state.tab === "config") renderConfigDoc(d);
  } catch (err) {
    const el = $("#configDocBody");
    if (el) el.innerHTML = `<article class="card"><div class="empty">配置说明加载失败：${esc(err.message)}</div></article>`;
  }
}

async function openProject(id) {
  state.currentProject = id;
  state.projectEditId = null;
  state.projectTab = "assessment";
  state.projectPages = { ...PROJECT_PAGES_DEFAULT };
  $$("#projectTable tr[data-project]").forEach((tr) => tr.classList.toggle("selected", tr.dataset.project === id));
  $("#projectDetail").innerHTML = `<article class="card"><div class="empty">读取项目数据…</div></article>`;
  await refreshProject(true);
}

async function refreshProject(scrollToTop = false) {
  const id = state.currentProject;
  if (!id) return;
  const request = ++state.projectRequest;
  const pages = state.projectPages;
  try {
    const r = await fetch(`/api/project/${encodeURIComponent(id)}?range=${state.range}&pageSize=10&sessionPage=${pages.sessions || 1}&iterationPage=${pages.iterations || 1}`, { cache: "no-store" });
    const d = await r.json();
    if (d.error) throw new Error(d.error);
    if (request !== state.projectRequest || state.currentProject !== id) return;
    state.project = d;
    if (d.project?.id && d.project.id !== state.currentProject) {
      state.currentProject = d.project.id;
      $$("#projectTable tr[data-project]").forEach((tr) => tr.classList.toggle("selected", tr.dataset.project === d.project.id));
    }
    renderProjectDetail(d);
    if (scrollToTop) {
      const el = $("#projectDetail");
      if (el && el.scrollIntoView) el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  } catch (err) {
    if (request !== state.projectRequest || state.currentProject !== id) return;
    $("#projectDetail").innerHTML = `<article class="card"><div class="empty">项目加载失败：${esc(err.message)}</div></article>`;
  }
}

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
      <select class="plan-status" data-plan-status="${pl.id}" aria-label="计划状态">
        ${Object.entries(PLAN_STATUS_LABEL).map(([k, v]) => `<option value="${k}" ${pl.status === k ? "selected" : ""}>${v}</option>`).join("")}
      </select>
      <div class="plan-main">
        <div class="plan-title ${pl.status === "done" ? "done" : ""}">${esc(pl.title)}</div>
        ${pl.note ? `<div class="plan-note dim">${esc(pl.note)}</div>` : ""}
        <div class="plan-meta dim mono">${pl.due_date ? `截止 ${esc(pl.due_date)} · ` : ""}更新 ${dateShort(pl.updated_at)}</div>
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
    ["最近提交", `${p.head_subject ? esc(p.head_subject) : "—"}<small class="dim mono">${p.head_time ? " " + dateShort(p.head_time) : ""}</small>`],
    ["工作区", p.is_git ? `未提交 ${int(p.dirty_total)}（暂存 ${int(p.staged)} · 修改 ${int(p.modified)} · 未跟踪 ${int(p.untracked)}）` : esc(p.repo_error || "非 Git 目录")],
    ["提交数", `<span class="mono">累计 ${int(p.commits_total)} · 近 30 天 ${int(p.commits_30d)}</span>`],
    ["跟踪文件", `<span class="mono">${int(p.tracked_files)} 个 · 源 ${int(p.source_files)} · 测试 ${int(p.test_files)} · 文档 ${int(p.doc_files)}</span>`],
    ["文档信号", `<span class="mono">${p.has_readme ? "README" : "无 README"} · ${p.has_agents ? "AGENTS.md" : "无 AGENTS.md"} · 清单 ${int(p.checklist_done)}/${int(p.checklist_total)}</span>`],
    ["目录", `<span class="mono" style="word-break:break-all">${esc(p.worktree)}</span>`],
  ];
  const repoPage = page("repo", repoItems);
  const repoGrid = repoPage.rows.map(([k, v]) => `<div class="repo-kv"><span class="k">${k}</span><span class="v">${v}</span></div>`).join("");

  const iterationRows = iterPage.rows.map((it) => `
    <div class="iter-row">
      <span class="mono iter-date">${dateShort(it.ts)}</span>
      <span class="mono iter-hash">${esc(String(it.hash || "").slice(0, 7))}</span>
      <span class="iter-subject">${esc(it.subject || "")}<small class="dim mono">${esc(it.author || "")} · ${it.files} files · +${it.insertions} / -${it.deletions}</small></span>
    </div>`).join("") || `<div class="empty">${p.is_git ? "暂无提交记录" : "非 Git 项目，暂无提交迭代"}</div>`;

  const sessionRows = sessPage.rows.map((s) => `
    <tr data-session="${esc(s.id)}" style="cursor:pointer">
      <td><div style="max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(s.title || s.id)}</div><div class="dim mono" style="font-size:10px">${esc(s.id.slice(0, 22))}${s.parent ? " · sub" : ""}</div></td>
      <td><span class="pill ${s.parent ? "sub" : "main"}">${esc(s.agent)}</span></td>
      <td class="mono dim">${esc(shortModel(s.model))}</td>
      <td class="num">${money(s.cost)}</td>
      <td class="num">${int(s.steps)}</td>
      <td class="num">${pct(s.hit)}</td>
      <td class="num" style="color:${s.errors ? "var(--rose)" : "var(--faint)"}">${s.errors}</td>
      <td class="num dim">${dateShort(s.last)}</td>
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
  const tabs = [
    ["assessment", "完成度"],
    ["repo", "仓库"],
    ["plans", "计划"],
    ["iterations", "迭代"],
    ["sessions", "会话"],
    ["models", "模型渠道"],
    ["tools", "工具"],
  ];
  if (!tabs.some(([key]) => key === state.projectTab)) state.projectTab = "assessment";
  const tabsHtml = `<div class="drawer-tabs project-tabs" role="tablist" aria-label="项目详情模块">${tabs.map(([key, label]) => {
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
        <div><span>窗口成本</span><b>${money(w.cost)}</b></div>
        <div><span>窗口会话</span><b>${int(w.sessions)}</b></div>
        <div><span>模型步</span><b>${int(w.steps)}</b></div>
        <div><span>缓存命中</span><b>${w.steps ? pct(w.hit) : "—"}</b></div>
        <div><span>fresh / 步</span><b>${w.steps ? tok(w.fresh_per_step) : "—"}</b></div>
        <div><span>错误 / 压缩</span><b>${w.errors} / ${w.compactions}</b></div>
      </div>
      <div class="lifecycle">
        <div><span class="k">创建</span><span class="v mono">${dateFull(p.created_at)}</span></div>
        <div><span class="k">首次会话</span><span class="v mono">${dateFull(l.first_at)}</span></div>
        <div><span class="k">最近会话</span><span class="v mono">${dateFull(l.last_at)}</span></div>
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
            <div><h2>仓库现状</h2><p>只读 Git 扫描快照 · ${p.scanned_at ? dateFull(p.scanned_at) : "尚未扫描"}</p></div>
          </header>
          <div class="drawer-section-count">仓库字段 · 共 ${int(repoPage.total)} 项</div>
          ${repoGrid ? `<div class="repo-grid">${repoGrid}</div>` : `<div class="empty">暂无仓库字段</div>`}
          ${p.repo_error ? `<div class="repo-warn">${esc(p.repo_error)}</div>` : ""}
          ${pager("repo", repoPage)}
        `)}
        ${panel("plans", `
          <header class="card-head">
            <div><h2>后续计划</h2><p>规划并记录后续迭代；已完成项会计入完成度信号</p></div>
            <span class="target">${d.plans.filter((x) => x.status === "done").length}/${d.plans.length} 已完成</span>
          </header>
          <form id="planForm" class="plan-form">
            <div class="plan-form-row">
              <input id="planTitle" type="text" maxlength="200" placeholder="计划标题（必填）" value="${esc(editing?.title || "")}" />
              <select id="planPriority" aria-label="优先级">
                ${["P0", "P1", "P2"].map((x) => `<option value="${x}" ${(editing?.priority || "P2") === x ? "selected" : ""}>${x}</option>`).join("")}
              </select>
              <input id="planDue" type="date" aria-label="截止日期" value="${esc(editing?.due_date || "")}" />
            </div>
            <div class="plan-form-row">
              <input id="planNote" type="text" maxlength="2000" placeholder="备注（可选）" value="${esc(editing?.note || "")}" />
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
  if (!confirm(`合并「${btn.dataset.mergeSourceLabel}」到「${btn.dataset.mergeTargetLabel}」？\n合并后会话、成本、计划与迭代会合并统计，可在项目详情中拆分。`)) return;
  btn.disabled = true;
  try {
    await mutatePlan(`/api/project/${encodeURIComponent(target)}/merge`, "POST", { source_id: source, reason: "同一 worktree 路径" });
    if (state.currentProject === source) state.currentProject = target;
    await load();
    if (state.currentProject === target) await refreshProject();
    else if (state.currentProject) await refreshProject();
  } catch (err) {
    alert(`合并失败：${err.message}`);
    btn.disabled = false;
  }
});

$("#scanProjectsBtn").addEventListener("click", async () => {
  const btn = $("#scanProjectsBtn");
  const prev = btn.textContent;
  btn.disabled = true;
  btn.textContent = "扫描中…";
  try {
    const r = await fetch("/api/projects/scan", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.error || d.ok === false) throw new Error(d.error || d.scan?.error || `HTTP ${r.status}`);
    await load();
    if (state.currentProject) await refreshProject();
  } catch (err) {
    alert(`扫描失败：${err.message}`);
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
}

$("#projectDetail").addEventListener("click", async (e) => {
  const el = e.target;
  const projectTabBtn = el.closest("[data-project-tab]");
  if (projectTabBtn) { activateProjectTab(projectTabBtn.dataset.projectTab); return; }
  const projectPageBtn = el.closest("[data-project-page]");
  if (projectPageBtn && !projectPageBtn.disabled) {
    const [key, page] = projectPageBtn.dataset.projectPage.split(":");
    state.projectPages[key] = Number(page);
    if (key === "sessions" || key === "iterations") refreshProject();
    else if (state.project) renderProjectDetail(state.project);
    return;
  }
  if (el.closest("#refreshProjectBtn")) { refreshProject(); return; }
  if (el.closest("#planCancel")) { resetPlanForm(); return; }
  const unmergeBtn = el.closest("[data-unmerge-project]");
  if (unmergeBtn) {
    const canonical = state.project?.project?.id || state.currentProject;
    if (!confirm(`拆出「${unmergeBtn.dataset.unmergeLabel}」？\n拆分后其会话、成本与计划恢复为独立项目。`)) return;
    try {
      await mutatePlan(`/api/project/${encodeURIComponent(canonical)}/unmerge`, "POST", { source_id: unmergeBtn.dataset.unmergeProject });
      await load();
      await refreshProject();
    } catch (err) { alert(`拆分失败：${err.message}`); }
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
    if (!confirm("删除这条计划？")) return;
    try {
      await mutatePlan(`/api/plan/${encodeURIComponent(delBtn.dataset.delPlan)}`, "DELETE");
      if (String(state.projectEditId) === String(delBtn.dataset.delPlan)) resetPlanForm();
      await refreshProjectAndList();
    } catch (err) { alert(`删除失败：${err.message}`); }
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
  try {
    await mutatePlan(`/api/plan/${encodeURIComponent(sel.dataset.planStatus)}`, "PATCH", { status: sel.value });
    await refreshProjectAndList();
  } catch (err) {
    alert(`更新失败：${err.message}`);
    refreshProject();
  }
});

$("#projectDetail").addEventListener("submit", async (e) => {
  const form = e.target.closest("#planForm");
  if (!form) return;
  e.preventDefault();
  const title = ($("#planTitle").value || "").trim();
  if (!title) { alert("请填写计划标题"); $("#planTitle").focus(); return; }
  const payload = {
    title,
    note: ($("#planNote").value || "").trim(),
    priority: $("#planPriority").value,
    due_date: $("#planDue").value || null,
  };
  try {
    if (state.projectEditId) {
      await mutatePlan(`/api/plan/${encodeURIComponent(state.projectEditId)}`, "PATCH", payload);
    } else {
      await mutatePlan(`/api/project/${encodeURIComponent(state.project.project.id)}/plans`, "POST", payload);
    }
    resetPlanForm();
    await refreshProjectAndList();
  } catch (err) {
    alert(`保存失败：${err.message}`);
  }
});

/* ------------------------------- drawer ------------------------------- */

async function openSession(id) {
  const request = ++state.drawerRequest;
  state.drawerTrigger = document.activeElement;
  state.currentSession = id;
  state.toolPage = 1;
  state.drawerTab = "capabilities";
  state.drawerPages = { capabilities: 1, tools: 1, children: 1, errors: 1 };
  $("#drawer").classList.add("open");
  $("#drawer").setAttribute("aria-hidden", "false");
  $("#drawerOverlay").classList.add("open");
  $("#drawerClose").focus();
    writeRoute();
  $("#drawerTitle").textContent = "加载中…";
  $("#drawerSub").textContent = id;
  $("#drawerBody").innerHTML = `<div class="empty">读取会话数据…</div>`;
  try {
    const r = await fetch(`/api/session/${encodeURIComponent(id)}?range=${state.range}&toolPage=${state.toolPage}`);
    const d = await r.json();
    if (request !== state.drawerRequest) return;
    if (d.error) throw new Error(d.error);
    state.sessionDetail = d;
    renderDrawer(d);
  } catch (err) {
    if (request === state.drawerRequest) $("#drawerBody").innerHTML = `<div class="empty">加载失败：${esc(err.message)}</div>`;
  }
}

function closeDrawer() {
  ++state.drawerRequest;
  const trigger = state.drawerTrigger;
  state.currentSession = null;
  state.sessionDetail = null;
  $("#drawer").classList.remove("open");
  $("#drawer").setAttribute("aria-hidden", "true");
  $("#drawerOverlay").classList.remove("open");
  writeRoute();
  if (trigger && document.contains(trigger)) trigger.focus();
}

function renderDrawer(d) {
  const s = d.session, t = d.totals;
  $("#drawerTitle").textContent = s.title || s.id;
  $("#drawerSub").textContent = `${s.agent || "—"} · ${s.id}`;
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
    ? `<div class="capability-card"><div class="capability-head"><span class="pill ok">插件 / 扩展</span><strong>${esc(x.extension || "unknown")}</strong><span class="dim">${dateShort(x.ts)}</span></div><div class="capability-copy"><b>事件</b>${esc(x.event || "unknown")}</div></div>`
    : x.kind === "plugin"
      ? `<div class="capability-card"><div class="capability-head"><span class="pill ${x.estimated ? "warn" : "ok"}">${x.estimated ? "估算 · metadata" : "直接调用 · direct"}</span><strong>${esc(x.plugin || x.tool)}</strong><span class="dim">${dateShort(x.ts)}</span></div><div class="capability-copy"><b>调用</b>${esc(x.tool)}</div></div>`
      : `<div class="capability-card"><div class="capability-head"><span class="pill ${x.kind === "subagent" ? "sub" : "main"}">${x.kind === "subagent" ? "子 Agent" : "Skill"}</span><strong>${esc(x.skill || x.agent || x.target || x.kind)}</strong><span class="dim">${dateShort(x.ts)}</span></div>${x.description ? `<div class="capability-label">${esc(x.description)}</div>` : ""}${x.prompt ? `<div class="capability-copy"><b>任务</b>${esc(x.prompt)}</div>` : ""}${x.output ? `<div class="capability-copy"><b>结果</b>${esc(x.output)}</div>` : ""}${x.child_session_id ? `<div class="capability-label mono">子会话：${esc(x.child_session_id)}</div>` : ""}</div>`).join("") || `<div class="empty">没有能力或协作记录</div>`;
  const toolsHtml = toolPage.rows.map((x) => `<div class="tool-row"><div class="l"><span class="pill ${x.status === "error" ? "err" : x.status === "completed" ? "ok" : "warn"}">${esc(x.status || "?")}</span><span class="name">${esc(x.tool)}${x.target ? " · " + esc(x.target) : ""}</span></div><div class="r"><span>${dur(x.duration_ms)}</span><span>${x.output_bytes ? tok(x.output_bytes) + "B" : ""}</span></div></div>`).join("") || `<div class="empty">没有工具调用</div>`;
  const childrenHtml = childPage.rows.map((c) => `<div class="tool-row" data-session="${esc(c.id)}" style="cursor:pointer"><div class="l"><span class="pill sub">sub</span><span class="name">${esc(c.title || c.id)}</span></div><div class="r"><span>${money(c.cost)}</span><span>${c.steps} steps</span></div></div>`).join("") || `<div class="empty">没有子会话</div>`;
  const errorsHtml = errorPage.rows.map((x) => `<div class="tool-row"><div class="l"><span class="pill err">${esc(x.error_type || "error")}</span><span class="name" style="white-space:normal">${esc(x.error_msg || "")}</span></div><div class="r">${dateShort(x.ts)}</div></div>`).join("") || `<div class="empty">没有错误步</div>`;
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
        <div class="route-url mono">${esc(x.base_url || "未在当前配置中找到 baseURL")}</div>
      </div>`).join("") || `<div class="empty">窗口内没有可识别的 provider</div>`}</div>
    <h3>Token 轨迹</h3>
    <div class="drawer-chart"><canvas id="sessionChart"></canvas></div>
     <div class="drawer-tabs" role="tablist"><button class="ghost mini ${state.drawerTab === "capabilities" ? "active" : ""}" data-drawer-tab="capabilities">能力与协作轨迹</button><button class="ghost mini ${state.drawerTab === "tools" ? "active" : ""}" data-drawer-tab="tools">工具调用</button><button class="ghost mini ${state.drawerTab === "children" ? "active" : ""}" data-drawer-tab="children">子会话</button><button class="ghost mini ${state.drawerTab === "errors" ? "active" : ""}" data-drawer-tab="errors">错误步</button></div>
     <div class="drawer-tab-content">${drawerSection("capabilities", "能力与协作轨迹", `<div class="capability-list">${capabilityHtml}</div>`, capabilityPage)}${drawerSection("tools", "工具调用", `<div>${toolsHtml}</div>`, toolPage)}${drawerSection("children", "子会话", `<div>${childrenHtml}</div>`, childPage)}${drawerSection("errors", "错误步", `<div>${errorsHtml}</div>`, errorPage)}</div>
  `;
  applySavedSort($("#sessionTable"));
  $("#drawerBody").innerHTML = body;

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
          { type: "line", label: "Prompt tokens", data: d.steps.map((x) => (x.input || 0) + (x.cache_read || 0)), borderColor: COLORS.lime, borderWidth: 1.3, pointRadius: 0, tension: .25, yAxisID: "y1" },
        ],
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        scales: {
          x: axis({ ticks: { display: false } }),
          y: axis({ ticks: { color: COLORS.text, callback: moneyTick } }),
          y1: { position: "right", grid: { display: false }, border: { display: false }, ticks: { color: COLORS.lime, callback: tok } },
        },
        plugins: { legend: { display: true, position: "bottom" }, tooltip: { callbacks: { label: (c) => c.dataset.label === "成本" ? `成本 ${money(c.parsed.y)}` : `Prompt ${tok(c.parsed.y)}` } } },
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
    ${t.messages?.length ? `<div class="err-msgs">${t.messages.map((m) => `<div class="err-msg"><span class="dim">消息样本 ×${int(m.count)}：</span><span class="mono">${esc(m.msg)}</span></div>`).join("")}</div>` : ""}
    <div class="err-meta">涉及 ${int(t.sessions)} 个会话 · 首次 ${dateShort(t.first_ts)} · 最近 ${dateShort(t.last_ts)}${showTop ? ` · 最大单会话「${esc(t.top_session.title)}」${int(t.top_session.count)} 次（${pct(t.top_session.share_pct)}）` : ""}</div>
    <div class="err-grid">
      <div class="err-box verified">
        <div class="k">已验证 · 数据 / 消息直接可见</div>
        <ul>${t.verified.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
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
  if (!d) return "";
  const provider = d.channels[selectedProvider] ? selectedProvider : d.providers[0];
  const ch = d.channels[provider];
  const tabs = d.providers.map((pid) => {
    const c = d.channels[pid];
    const active = pid === provider;
    const sub = c.steps
      ? `${int(c.steps)} 步 · 命中 ${pct(c.hit)}${c.errors ? ` · ${int(c.errors)} 错` : ""}${c.steps < 10 ? " · 极小样本" : ""}`
      : "已配置 · 无调用";
    return `<button type="button" class="channel-tab${active ? " active" : ""}" data-channel-tab="${esc(pid)}" data-channel-model="${esc(d.model)}" role="tab" aria-selected="${active}">
      <span class="channel-tab-name mono">${esc(pid)}</span>
      <span class="channel-tab-sub">${esc(sub)}</span>
    </button>`;
  }).join("");

  let body = "";
  if (!ch.steps) {
    body = `<div class="md-empty">该渠道在当前 opencode 配置中声明了此模型${ch.base_url ? `（Base URL：<span class="mono">${esc(ch.base_url)}</span>）` : ""}，但本次统计范围内没有调用记录，暂无法给出缓存或报错指标。配置存在不等于历史一直在用。</div>`;
  } else {
    const kpis = [
      { k: "步数 / 会话", v: `${int(ch.steps)} / ${int(ch.sessions)}`, s: `零成本步 ${pct(ch.zero_cost_step_pct)}` },
      { k: "记录成本", v: money(ch.cost), s: `$${ch.cost_per_step == null ? "—" : ch.cost_per_step} / 步` },
      { k: "缓存命中", v: pct(ch.hit), s: `cache_read ${tok(ch.cache_read)}` },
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
      <td class="num">${pct(v.hit)}</td>
      <td class="num">${tok(v.fresh_per_step)}</td>
      <td class="num">${tok(v.cache_read_per_step)}</td>
      <td class="num">${int(v.errors)} · ${pct(v.error_pct, 2)}</td>
    </tr>`).join("");
    const trendRows = ch.daily.map((x) => `<tr${x.steps ? "" : ' class="dim"'}>
      <td class="mono">${esc(x.day.slice(5))}</td>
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
        <span>${ch.configured ? `Base URL（当前配置）：<span class="mono">${esc(ch.base_url || "—")}</span>` : "当前 opencode 配置中未找到该 provider（可能已改名或移除）；以下是历史调用记录"}</span>
        <span>记录区间 ${dateShort(ch.first_ts)} ~ ${dateShort(ch.last_ts)}</span>
      </div>
      <div class="md-kpis">${kpis.map((x) => `<div class="md-kpi"><div class="k">${esc(x.k)}</div><div class="v">${x.v}</div><div class="s">${esc(x.s)}</div></div>`).join("")}</div>
      <div class="md-note">缓存命中 = cache_read / (cache_read + fresh input)。${ch.cache_write ? `cache_write 合计 ${tok(ch.cache_write)}。` : "数据源全量未上报 cache_write（0），命中率只反映读取侧复用。"} 同一模型不同渠道的上下文与任务不同，命中差异是观察值，不是渠道优劣的因果结论。</div>

      <h4 class="md-h">缓存 · 按 variant 分解</h4>
      <div class="table-wrap"><table class="md-table">
        <thead><tr><th>variant</th><th class="num">步数</th><th class="num">会话</th><th class="num">成本</th><th class="num">命中</th><th class="num">fresh/步</th><th class="num">cache_read/步</th><th class="num">错误</th></tr></thead>
        <tbody>${variantRows}</tbody>
      </table></div>

      <h4 class="md-h">缓存与错误趋势 · 最近 14 个本地日（${esc(ch.daily[0]?.day?.slice(5) || "—")} ~ ${esc(ch.daily[ch.daily.length - 1]?.day?.slice(5) || "—")}）</h4>
      <div class="table-wrap"><table class="md-table">
        <thead><tr><th>日期</th><th class="num">步数</th><th class="num">命中</th><th class="num">fresh/步</th><th class="num">cache_read/步</th><th class="num">成本</th><th class="num">错误</th></tr></thead>
        <tbody>${trendRows}</tbody>
      </table></div>

      <h4 class="md-h">报错分析 · 按错误类型分类（共 ${int(ch.errors)} 次，${pct(ch.error_pct, 2)} 的步骤以错误结束）</h4>
      ${errs.length ? errs.map(errorCatHtml).join("") : `<div class="md-empty">该渠道在该模型上没有错误记录。</div>`}
    `;
  }

  return `<section class="model-detail" aria-label="模型渠道详情">
    <div class="md-head">
      <div><b class="mono md-title">${esc(d.model)}</b><span class="dim"> · ${int(d.totals.channels)} 个渠道（${int(d.totals.observed_channels)} 个有调用）· 按渠道分 tab，不混算</span></div>
      <button type="button" class="md-close" data-detail-close>收起 ×</button>
    </div>
    <div class="channel-tabs" role="tablist">${tabs}</div>
    <div class="md-body">${body}</div>
  </section>`;
}

function renderStrategy(s) {
  const el = $("#strategyBody");
  if (!el || !s) return;
  const detailState = state.strategyDetail && s.modelDetails && s.modelDetails[state.strategyDetail.model] ? state.strategyDetail : null;
  if (state.strategyDetail && !detailState) state.strategyDetail = null;
  const t = s.totals, p = s.period;
  const scope = state.strategyWindow ? `当前窗口 ${state.range}` : "全量历史";
  const from = p.from ? new Date(p.from).toLocaleDateString("zh-CN") : "—";
  const to = p.to ? new Date(p.to).toLocaleDateString("zh-CN") : "—";
  const paidMain = s.models.find((m) => !m.zero_cost);
  const kpis = [
    { label: `${scope}助手步`, value: int(t.steps), sub: `零记录成本 ${pct(t.zero_cost_step_pct)}` },
    { label: `${scope}助手成本`, value: money(t.cost), sub: `压缩另计 ${money(t.compaction_cost)} · 占合计 ${pct(t.compaction_cost_share, 2)}` },
    { label: "根会话 / 子会话", value: `${int(t.root_sessions)} / ${int(t.sub_sessions)}`, sub: `已评分会话 ${int(t.scored_sessions)}` },
    { label: "主力付费模型", value: paidMain ? esc(shortModel(paidMain.model)) : "—", sub: paidMain ? `${paidMain.provider}${paidMain.variant ? " · " + paidMain.variant : ""}` : "无记录成本" },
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
    const selected = !!detailState && (detailState.key ? detailState.key === m.key : (detailState.model === m.model && detailState.provider === m.provider));
    const channelCount = s.modelDetails?.[m.model]?.providers?.length || 0;
    return `
    <tr class="model-row${selected ? " selected" : ""}" data-model-row="${esc(m.model)}" data-model-provider="${esc(m.provider)}" data-model-key="${esc(m.key)}" tabindex="0" role="button" aria-expanded="${selected}">
      <td><span class="row-caret">${selected ? "▾" : "▸"}</span><span class="pill ${m.provider.includes("subagent") ? "sub" : m.zero_cost ? "ok" : "main"}">${m.zero_cost ? "零成本" : "付费"}</span>
        <div class="mono" style="margin-top:3px">${esc(shortModel(m.model))}${m.variant ? `<span class="dim"> · ${esc(m.variant)}</span>` : ""}</div>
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
    <div class="kpi-grid">${kpis.map((c) => `<div class="kpi"><div class="label"><span>${c.label}</span></div><div class="value" style="font-size:22px">${c.value}</div><div class="foot"><span class="dim mono" style="font-size:10.5px">${c.sub}</span></div></div>`).join("")}</div>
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
        <header class="card-head"><div><h2>根会话上下文策略：单会话多压缩 vs 多会话短上下文</h2><p>仅根会话（不含子代理），按会话内压缩次数与用户提示数分桶；成本为会话内 assistant 步成本（压缩成本单列说明）</p></div></header>
        ${contextHtml}
        <p class="strategy-note">怎么读：按当前样本比较不同上下文分桶的成本与缓存；分桶受任务规模影响，这是相关性而非因果，不能据此断言拆分会话更省或质量相同。压缩成本单独列出，不与普通助手步成本混算。</p>
      </article>

      <article class="card span-12">
        <header class="card-head"><div><h2>模型画像</h2><p>步骤级归属：每个 assistant 步按实际执行的 provider / model / variant 记账；点击任意行展开该模型的缓存趋势与报错分析，同一模型多渠道用 tab 分开展示</p></div><span class="target">${s.models.length} 个模型 · 点击行展开</span></header>
        <div class="table-wrap"><table>
          <thead><tr><th>模型 / 渠道</th><th class="num">步数</th><th class="num">主导会话</th><th class="num">成本</th><th class="num">成本占比</th><th class="num">命中</th><th class="num">fresh/步</th><th class="num">输出/步</th><th class="num">错误</th><th class="num">延迟</th><th class="num">主要任务</th><th>观察与建议</th></tr></thead>
          <tbody>${modelRows}</tbody>
        </table></div>
        ${detailState ? renderModelDetail(s.modelDetails[detailState.model], detailState.provider) : ""}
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

async function loadStrategy(force = false) {
  if (!force && state.strategy && Date.now() - state.strategyAt < 25000) {
    if (state.tab === "strategy") renderStrategy(state.strategy);
    return;
  }
  if (state.strategyLoading) { state.strategyReload = true; return; }
  state.strategyLoading = true;
  const scope = `${!!state.strategyWindow}:${state.range}`;
  try {
    const r = await fetch(state.strategyWindow ? `/api/strategy?range=${state.range}` : "/api/strategy", { cache: "no-store" });
    const d = await r.json();
    if (d.error) throw new Error(d.error);
    if (scope !== `${!!state.strategyWindow}:${state.range}`) { state.strategyReload = true; return; }
    state.strategy = d;
    state.strategyAt = Date.now();
    if (state.tab === "strategy") renderStrategy(d);
  } catch (err) {
    if (state.tab === "strategy" && scope === `${!!state.strategyWindow}:${state.range}`) {
      const el = $("#strategyBody");
      if (el) el.innerHTML = `<article class="card"><div class="empty">策略数据加载失败：${esc(err.message)}</div></article>`;
    }
  } finally {
    state.strategyLoading = false;
    if (state.strategyReload) { state.strategyReload = false; if (state.tab === "strategy") loadStrategy(true); }
  }
}

/* ------------------------------- findings ------------------------------- */

function renderFindings() {
  const list = state.sev === "all" ? state.findings : state.findings.filter((f) => f.severity === state.sev);
  $("#findings").innerHTML = list.map((f) => findingCard(f, true)).join("") || `<div class="empty">该等级下暂无洞察</div>`;
  const daily = state.data?.insightDaily;
  $("#analysisMeta").textContent = state.data
    ? `分析窗口 30d · 生成于 ${dateShort(state.data.analysisAt)} · 每日评估：今日 ${daily?.today || "—"} / 最新完成日 ${daily?.latestCompletedDay || "—"}（已存 ${daily?.snapshotDays ?? 0} 天快照）· 数据源 ${state.data.meta.source}`
    : "";
}

/* ------------------------------- load / render ------------------------------- */

function render() {
  const d = state.data;
  if (!d) return;
  const o = d.overview;
  if (state.tab === "overview") renderOverview(o);
  else if (state.tab === "cost") renderCost(o);
  else if (state.tab === "strategy") { if (state.strategy) renderStrategy(state.strategy); else { const el = $("#strategyBody"); if (el && !state.strategyLoading) el.innerHTML = `<article class="card"><div class="empty">正在读取全量策略数据…</div></article>`; } }
  else if (state.tab === "tools") renderTools(o);
  else if (state.tab === "extensions") renderExtensions(o);
  else if (state.tab === "sessions") loadSessions(state.sessionPage);
  else if (state.tab === "errors") renderErrorAnalysis(o);
  else if (state.tab === "projects") renderProjects(d.projects || [], d.scan, d.mergeCandidates || []);
  else if (state.tab === "config") { if (state.configDoc) renderConfigDoc(state.configDoc); }
  else if (state.tab === "insights") renderFindings();
}

async function load() {
  if (state.loading) { reloadPending = true; return; }
  clearTimeout(pending);
  pending = null;
  state.loading = true;
  const range = state.range;
  try {
    const r = await fetch(`/api/overview?range=${range}`, { cache: "no-store" });
    const d = await r.json();
    if (d.error) throw new Error(d.error);
    if (range !== state.range) { reloadPending = true; return; }
    state.data = d;
    state.findings = d.findings || [];
    $("#errorBanner").classList.add("hidden");
    const status = d.meta.sync?.status || "unavailable";
    $("#syncText").textContent = ({ ok: "采集正常", stale: "采集陈旧", degraded: "采集降级", unavailable: "尚未同步" })[status] || "状态未知";
    $("#liveState").classList.toggle("err", status !== "ok");
    $("#liveState").classList.toggle("ok", status === "ok");
    const t = d.meta.syncedAt ? new Date(d.meta.syncedAt) : null;
    $("#updatedAt").textContent = t ? `同步于 ${t.toLocaleTimeString("zh-CN", { hour12: false })} · ${state.range}` : "";
    render();
    if (state.tab === "strategy") loadStrategy();
    if (state.tab === "config" && !state.configDoc) loadConfigDoc();
    if (state.currentSession) {
      // keep drawer data fresh when it is open
      const id = state.currentSession;
      const rr = await fetch(`/api/session/${encodeURIComponent(id)}?range=${state.range}&toolPage=${state.toolPage}`);
      const dd = await rr.json();
       if (!dd.error && state.currentSession === id && range === state.range) { state.sessionDetail = dd; renderDrawer(dd); }
    }
  } catch (err) {
    $("#errorBanner").classList.remove("hidden");
    $("#errorBanner").innerHTML = `数据加载失败：${esc(err.message)}。保留上次数据。<button id="retryLoad" class="ghost">重试</button>`;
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
  if (state.tab === "insights") return { disabled: true, note: "优化洞察固定使用 30d 评估窗口，不随右上角时间段切换" };
  if (state.tab === "strategy") return state.strategyWindow
    ? { disabled: false, note: `模型策略：当前窗口 ${state.range}` }
    : { disabled: true, note: "模型策略：全历史；点“切到当前窗口”后可切换时间段" };
  return { disabled: false, note: `当前窗口 ${state.range}` };
}

function syncRangeControls() {
  const { disabled, note } = rangeControlState();
  $$(".range button").forEach((button) => {
    button.disabled = disabled;
    button.setAttribute("aria-selected", button.classList.contains("active") ? "true" : "false");
    button.title = disabled ? note : `切换到 ${button.dataset.range}`;
  });
  $(".range").title = note;
  $("#rangeNote").textContent = note;
}

$$(".range button").forEach((b) => b.addEventListener("click", () => {
  if (b.disabled) return;
  state.range = b.dataset.range;
  state.sessionPage = 1;
  state.projectPages = { ...PROJECT_PAGES_DEFAULT };
  ++state.sessionRequest;
  localStorage.setItem("pulse.range", state.range);
  $$(".range button").forEach((x) => x.classList.toggle("active", x === b));
  state.strategy = null;
  syncRangeControls();
  writeRoute();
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

function navigate(tab, updateHash = true) {
  const group = Object.keys(navigation).find((key) => navigation[key].some(([id]) => id === tab)) || "overview";
  state.tab = navigation[group].some(([id]) => id === tab) ? tab : navigation[group][0][0];
  $$("#tabs button").forEach((x) => {
    x.classList.toggle("active", x.dataset.group === group);
    x.setAttribute("aria-current", x.dataset.group === group ? "page" : "false");
  });
  $("#subtabs").innerHTML = navigation[group].map(([id, label]) => `<button data-tab="${id}" class="${id === state.tab ? "active" : ""}" aria-current="${id === state.tab ? "page" : "false"}">${id === "strategy" && state.strategyWindow ? "模型策略 · 当前窗口" : label}</button>`).join("");
  $("#subtabs").hidden = navigation[group].length === 1;
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${state.tab}`));
  syncRangeControls();
  $("#strategyWindow").hidden = state.tab !== "strategy";
  if (state.tab === "strategy") $("#strategyWindow").textContent = state.strategyWindow ? "切到全历史" : "切到当前窗口";
  if (updateHash) writeRoute();
  render();
  if (state.tab === "strategy") loadStrategy();
  if (state.tab === "config") loadConfigDoc();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function writeRoute() {
  const group = Object.keys(navigation).find((key) => navigation[key].some(([id]) => id === state.tab)) || "overview";
  const params = new URLSearchParams({ view: group, tab: state.tab, range: state.range });
  if (state.currentSession) params.set("session", state.currentSession);
  if (state.strategyWindow) params.set("strategy", "window");
  history.replaceState(null, "", `#${params}`);
}
$("#strategyWindow").addEventListener("click", () => {
  state.strategyWindow = !state.strategyWindow;
  state.strategy = null;
  $("#strategyWindow").textContent = state.strategyWindow ? "切到全历史" : "切到当前窗口";
  navigate("strategy");
});

$("#tabs").addEventListener("click", (e) => {
  const button = e.target.closest("[data-group]");
  if (button) navigate(navigation[button.dataset.group][0][0]);
});
$("#subtabs").addEventListener("click", (e) => {
  const button = e.target.closest("[data-tab]");
  if (button) navigate(button.dataset.tab);
});

$$("#severityFilter button").forEach((b) => b.addEventListener("click", () => {
  state.sev = b.dataset.sev;
  $$("#severityFilter button").forEach((x) => x.classList.toggle("active", x === b));
  renderFindings();
}));

const strategyEl = $("#strategyBody");
if (strategyEl) {
  const rerenderStrategy = () => { if (state.strategy) renderStrategy(state.strategy); };
  strategyEl.addEventListener("click", (e) => {
    if (e.target.closest("[data-session]")) return;
    if (e.target.closest("[data-detail-close]")) { state.strategyDetail = null; rerenderStrategy(); return; }
    const tab = e.target.closest("[data-channel-tab]");
    if (tab) {
      const model = tab.dataset.channelModel;
      const provider = tab.dataset.channelTab;
      const topRow = state.strategy?.models?.find((m) => m.model === model && m.provider === provider);
      state.strategyDetail = { model, provider, key: topRow?.key || null };
      rerenderStrategy();
      return;
    }
    const row = e.target.closest("[data-model-row]");
    if (row) {
      const next = { model: row.dataset.modelRow, provider: row.dataset.modelProvider, key: row.dataset.modelKey || null };
      const cur = state.strategyDetail;
      const same = cur && cur.model === next.model && cur.provider === next.provider && (cur.key || null) === next.key;
      state.strategyDetail = same ? null : next;
      rerenderStrategy();
    }
  });
  strategyEl.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const row = e.target.closest("[data-model-row]");
    if (!row) return;
    e.preventDefault();
    row.click();
  });
}

document.addEventListener("click", (e) => {
  if (e.target.closest("#resetProjectFilter")) { state.projectFilter = null; renderProjects(state.data?.projects || [], state.data?.scan, state.data?.mergeCandidates || []); return; }
  const sessionPage = e.target.closest("[data-session-page]");
  if (sessionPage && !sessionPage.disabled) { loadSessions(Number(sessionPage.dataset.sessionPage)); return; }
  const drawerTab = e.target.closest("[data-drawer-tab]");
  if (drawerTab && state.currentSession && state.sessionDetail) {
    state.drawerTab = drawerTab.dataset.drawerTab;
    renderDrawer(state.sessionDetail);
    return;
  }
  const drawerPage = e.target.closest("[data-drawer-page]");
  if (drawerPage && !drawerPage.disabled && state.currentSession && state.sessionDetail) {
    const [key, page] = drawerPage.dataset.drawerPage.split(":");
    if (key === "tools") { state.toolPage = Number(page); openSessionPage(state.currentSession, state.toolPage); return; }
    state.drawerPages[key] = Number(page);
    renderDrawer(state.sessionDetail);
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
    closeDrawer();
    navigate("projects");
    openProject(openProj.dataset.openProject);
  }
  const row = e.target.closest("[data-session]");
  if (row) openSession(row.dataset.session);
});

async function openSessionPage(id, page) {
  const request = ++state.drawerRequest;
  try {
    const r = await fetch(`/api/session/${encodeURIComponent(id)}?range=${state.range}&toolPage=${page}`, { cache: "no-store" });
    const d = await r.json();
    if (d.error) throw new Error(d.error);
    if (state.currentSession === id && request === state.drawerRequest) { state.sessionDetail = d; renderDrawer(d); }
  } catch (err) {
    if (state.currentSession === id && request === state.drawerRequest) $("#drawerBody").innerHTML = `<div class="empty">工具调用加载失败：${esc(err.message)}<button class="ghost" data-session="${esc(id)}">重试</button></div>`;
  }
}

$("#drawerClose").addEventListener("click", closeDrawer);
$("#drawerOverlay").addEventListener("click", closeDrawer);
document.addEventListener("keydown", (e) => {
  const action = e.target.closest("tr[data-project], .mini-insight[data-goto]");
  if (action && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); action.click(); return; }
  const sessionRow = e.target.closest("tr[data-session]");
  if (sessionRow && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); openSession(sessionRow.dataset.session); return; }
  if (e.key === "Escape") { closeDrawer(); return; }
  if (e.key !== "Tab" || !$("#drawer").classList.contains("open")) return;
  const focusable = $$("button, input, select, textarea, [href], [tabindex]:not([tabindex=\"-1\"])", $("#drawer")).filter((x) => !x.disabled && x.offsetParent !== null);
  if (!focusable.length) return;
  const first = focusable[0], last = focusable.at(-1);
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});

function restoreSessionDeepLink() {
  const params = new URLSearchParams(location.hash.slice(1));
  if (["24h", "7d", "30d", "90d"].includes(params.get("range"))) state.range = params.get("range");
  state.strategyWindow = params.get("strategy") === "window";
  $$(".range button").forEach((button) => button.classList.toggle("active", button.dataset.range === state.range));
  const view = params.get("view") || "overview";
  navigate(params.get("tab") || navigation[view]?.[0][0] || view, false);
  const match = location.hash.match(/session=([^&]+)/);
  if (match) {
    const id = decodeURIComponent(match[1]);
    if (state.currentSession !== id) openSession(id);
  }
}
window.addEventListener("hashchange", () => { restoreSessionDeepLink(); load(); });

$("#sessionSearchBtn")?.addEventListener("click", () => {
  state.sessionQuery = $("#sessionSearch").value.trim(); state.sessionError = $("#sessionErrors").checked; loadSessions(1);
});
$("#sessionSearch")?.addEventListener("keydown", (e) => { if (e.key === "Enter") $("#sessionSearchBtn").click(); });
$("#sessionErrors")?.addEventListener("change", () => { state.sessionError = $("#sessionErrors").checked; loadSessions(1); });
$("#sessionSort").addEventListener("change", () => loadSessions(1));
$("#sessionReset").addEventListener("click", () => {
  $("#sessionSearch").value = ""; $("#sessionErrors").checked = false;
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
es.addEventListener("tick", () => scheduleLoad());
es.onerror = () => {
  $("#syncText").textContent = "重连中";
  $("#liveState").classList.remove("ok");
  $("#liveState").classList.add("err");
};

setInterval(() => scheduleLoad(), 8000);
restoreSessionDeepLink();
load();
