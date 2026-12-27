import { discoverPaths } from "../adapters/paths.mjs";
import { MIGRATED_FEATURES } from "../core/contracts.mjs";
import { createRuntime } from "./runtime.mjs";
import { Rpc } from "@opencode/plugin/rpc";
import { pulseRpcDefinition } from "./rpc.mjs";
import { createSidecar } from "../sidecar/index.mjs";
import { acquireOwnership } from "./ownership.mjs";

const PulseRpc = Rpc.define(pulseRpcDefinition);

export function createDiagnostics(options = {}) {
  const paths = discoverPaths(options, options.env || process.env, options.platform);
  return {
    paths,
    health: () => ({ ok: true, capabilities: paths.capabilities }),
    report: () => ({ capabilities: paths.capabilities, features: MIGRATED_FEATURES }),
  };
}

export function createServerPlugin({ onStart, onStop } = {}) {
  return {
    id: "opencode-pulse",
    async setup(ctx = {}) {
      const diagnostics = createDiagnostics(ctx.options || {});
      let runtime = null;
      let releaseOwnership = null;
      let acquireResource = null;
      let ownership = { state: "unavailable", references: 0 };
      try {
        const acquired = acquireOwnership(ctx.options || {}, () => createRuntime(ctx.options || {}));
        runtime = acquired.runtime;
        ownership = acquired.ownership;
        releaseOwnership = acquired.release;
        acquireResource = acquired.acquireResource;
      } catch (error) {
        ownership = { state: "conflict", references: 0 };
        diagnostics.paths.capabilities.push({ id: "runtime.ownership", state: "error", message: String(error?.message || error) });
      }
      let sidecar = null;
      let stopping = false;
      const dashboardUrl = () => {
        const status = sidecar?.status();
        if (stopping || ownership.state !== "owned" || !status?.running) return null;
        const host = status.host === "::1" ? "[::1]" : status.host;
        return `http://${host}:${status.port}/`;
      };
      const registrations = [];
      const report = () => ({
        ...(runtime ? runtime.diagnostics.report() : diagnostics.report()),
        startupCapabilities: diagnostics.paths.capabilities,
        ownership,
        dashboardUrl: dashboardUrl(),
      });
      let cleanupPromise;
      const cleanup = () => {
        cleanupPromise ||= (async () => {
          stopping = true;
          const errors = [];
          const stages = [
            ...registrations.reverse().map((registration) => () => registration?.dispose?.()),
            () => releaseOwnership?.(),
            () => onStop?.({ ctx, diagnostics }),
          ];
          for (const stage of stages) {
            try { await stage(); }
            catch (error) { errors.push(error); }
          }
          if (errors.length) throw new AggregateError(errors, "Pulse registration cleanup failed");
        })();
        return cleanupPromise;
      };
      try {
        runtime?.start();
        if (runtime && (ctx.options?.webDashboard === true || ctx.options?.webDashboard === "enabled")) {
          try {
            sidecar = await acquireResource("web.dashboard", async () => {
              const shared = createSidecar({
                host: ctx.options?.host || "127.0.0.1",
                port: Number(ctx.options?.port ?? 4711),
                ownership,
                health: () => runtime.diagnostics.health(),
                dashboard: runtime.dashboard,
              });
              await shared.start();
              return shared;
            });
          }
          catch (error) {
            diagnostics.paths.capabilities.push({ id: "web.dashboard", state: "error", message: String(error?.message || error) });
          }
        }
        if (ctx.rpc?.register) {
          const unavailable = async () => ({ available: false, diagnostics: report() });
          const handlers = runtime?.rpc || Object.fromEntries(
            Object.keys(PulseRpc.methods).map((name) => [name, unavailable]),
          );
          registrations.push(await ctx.rpc.register(PulseRpc, {
            ...handlers,
            health: async () => runtime ? runtime.diagnostics.health() : { ok: false, capabilities: diagnostics.paths.capabilities },
            diagnosticsReport: async () => report(),
          }));
        }
        if (typeof onStart === "function") await onStart({ ctx, diagnostics });
        if (ctx.command?.transform) registrations.push(await ctx.command.transform((editor) => {
          editor.add({
            name: "pulse-status",
            description: "Show OpenCode Pulse capability status",
            execute: async ({ sessionID, delivery = "steer" } = {}) => {
              if (!sessionID || !ctx.session?.prompt) throw new Error("pulse-status requires an active session");
              const result = report();
              const text = `OpenCode Pulse\nRuntime: ${result.ownership?.state || "unavailable"}\nCapabilities: ${(result.capabilities || []).map((item) => `${item.id}=${item.state}`).join(", ") || "unavailable"}`;
              await ctx.session.prompt({ sessionID, text, delivery });
            },
          });
        }));
        return cleanup;
      } catch (error) {
        try { await cleanup(); }
        catch (cleanupError) {
          throw new AggregateError([error, cleanupError], "Pulse setup and cleanup failed", { cause: error });
        }
        throw error;
      }
    },
  };
}

export default createServerPlugin();
