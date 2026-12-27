export const CAPABILITY_STATES = [
  "ready", "partial", "missing", "unsupported", "permission-required", "disabled", "error",
];

export function capability(id, state, message, details = {}) {
  if (!CAPABILITY_STATES.includes(state)) throw new TypeError(`invalid capability state: ${state}`);
  return { id, state, message, checkedAt: Date.now(), details };
}

export function page(items, { page = 1, pageSize = 50, total = items.length } = {}) {
  const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
  const safeSize = Math.min(200, Math.max(1, Number.parseInt(pageSize, 10) || 50));
  const start = (safePage - 1) * safeSize;
  return {
    items: items.slice(start, start + safeSize),
    page: safePage,
    pageSize: safeSize,
    total,
    pages: Math.max(1, Math.ceil(total / safeSize)),
  };
}

export const MIGRATED_FEATURES = [
  "overview.kpis-and-series",
  "overview.models-and-cache-delta",
  "overview.errors-summary-and-drilldown",
  "overview.low-cache-configuration-advice",
  "sessions.error-summary",
  "sessions.detail-and-tool-pagination",
  "strategy.model-details-and-error-analysis",
  "projects.scan-merge-plans",
  "extensions.skills-mcp-warming-health",
  "insights.lifecycle",
];
