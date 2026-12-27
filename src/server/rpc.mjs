import { MIGRATED_FEATURES, page } from "../core/contracts.mjs";
import { validateSessionQuery } from "../monitor/session.mjs";

function integer(value, fallback, max) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(1, n)) : fallback;
}

export function validateQuery(input = {}) {
  return {
    range: ["24h", "7d", "30d", "90d"].includes(input.range) ? input.range : "7d",
    page: integer(input.page, 1, 1000000),
         pageSize: integer(input.pageSize, 50, 200),
    toolPage: integer(input.toolPage, 1, 1000000),
  };
}

export function createPulseRpc({ overview, strategy, session, sessions, diagnostics, projects } = {}) {
  return {
    async health() { return diagnostics?.health?.() || { ok: true }; },
    async diagnosticsReport() { return diagnostics?.report?.() || { capabilities: [] }; },
    async overview(input) { return overview(input?.range || "7d"); },
    async strategy() { return strategy(); },
    async session(input) {
      const query = validateQuery(input);
      return session(input?.id, query.range, query.toolPage, query.pageSize);
    },
    async sessions(input) {
      return sessions(validateSessionQuery(input));
    },
    async projects(input) {
      const query = validateQuery(input);
      const result = await projects(query.range);
      if (Array.isArray(result?.projects)) result.projects = page(result.projects, query);
      return result;
    },
    async features() { return { features: MIGRATED_FEATURES }; },
  };
}

const emptyObject = { type: "object", additionalProperties: false };
const jsonValue = {};
const rangeInput = {
  type: "object",
  properties: {
    range: { type: "string", enum: ["24h", "7d", "30d", "90d"] },
    page: { type: "integer", minimum: 1, maximum: 1000000 },
     pageSize: { type: "integer", minimum: 1, maximum: 200 },
  },
  additionalProperties: false,
};

export const pulseRpcDefinition = {
  id: "opencode-pulse",
  methods: {
    health: { input: emptyObject, output: jsonValue },
    diagnosticsReport: { input: emptyObject, output: jsonValue },
    overview: { input: rangeInput, output: jsonValue },
    strategy: { input: emptyObject, output: jsonValue },
    session: {
      input: {
        type: "object",
        properties: {
          id: { type: "string", minLength: 1, maxLength: 512 },
          range: { type: "string", enum: ["24h", "7d", "30d", "90d"] },
          toolPage: { type: "integer", minimum: 1, maximum: 1000000 },
          pageSize: { type: "integer", minimum: 1, maximum: 200 },
        },
        required: ["id"],
        additionalProperties: false,
      },
      output: jsonValue,
    },
    sessions: {
      input: { type: "object", properties: {
         range: { type: "string", enum: ["24h", "7d", "30d", "90d"] },
         page: { type: "integer", minimum: 1, maximum: 1000000 }, pageSize: { type: "integer", minimum: 1, maximum: 100 },
         query: { type: "string", maxLength: 200 }, errorsOnly: { type: "boolean" },
         sort: { type: "string", enum: ["updated", "cost", "errors"] }, direction: { type: "string", enum: ["asc", "desc"] },
      }, additionalProperties: false }, output: jsonValue,
    },
    projects: { input: rangeInput, output: jsonValue },
    features: { input: emptyObject, output: jsonValue },
  },
  events: { updated: { schema: { type: "object", additionalProperties: true } } },
};
