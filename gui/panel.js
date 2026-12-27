const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

module.exports = plugin.defineWindow((ctx) => {
  const server = ctx.GetService("Server");
  const servers = ctx.GetService("Servers");
  let system = null;
  try { system = ctx.GetService("System"); }
  catch { /* Older hosts can still render and refresh without browser support. */ }
  const changed = ctx.CreateSignal();
  const cache = { serverId: null, health: null, diagnostics: null, loading: false, error: null };
  let disposed = false;
  let requestId = 0;

  function dashboardUrl() {
    if (disposed || cache.loading || cache.error || cache.health?.ok !== true) return null;
    if (typeof system?.OpenExternal !== "function") return null;
    if (typeof server?.IsLive !== "function" || typeof servers?.Current !== "function" || typeof servers?.Endpoint !== "function") return null;
    let live = false;
    let current = null;
    let endpoint = null;
    try {
      live = server.IsLive();
      current = servers.Current();
      if (current) endpoint = servers.Endpoint(current);
    } catch {
      return null;
    }
    if (live !== true || !cache.serverId || cache.serverId !== current || endpoint?.sameMachine !== true) return null;
    if (cache.diagnostics?.ownership?.state !== "owned") return null;
    const url = cache.diagnostics?.dashboardUrl;
    // Only the server-owned, exact loopback root is an eligible browser target.
    const match = typeof url === "string" && /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):([0-9]{1,5})\/$/.exec(url);
    return match && Number(match[2]) >= 1 && Number(match[2]) <= 65535 ? url : null;
  }

  function openWeb() {
    const url = dashboardUrl();
    if (!url || typeof system?.OpenExternal !== "function") return;
    try { system.OpenExternal(url); }
    catch (error) {
      cache.error = String(error?.message || error);
      changed.Fire();
    }
  }

  async function refresh() {
    if (disposed) return;
    const serverId = servers.Current();
    const request = ++requestId;
    cache.serverId = serverId;
    cache.health = null;
    cache.diagnostics = null;
    cache.error = null;
    cache.loading = true;
    changed.Fire();

    try {
      if (!serverId) throw new Error("No active OpenCode server is selected.");
      const [health, diagnostics] = await Promise.all([
        server.RpcAsync("opencode-pulse", "health", {}, { server: serverId }),
        server.RpcAsync("opencode-pulse", "diagnosticsReport", {}, { server: serverId }),
      ]);
      if (!health.ok) throw new Error(health.error || `Health request failed (${health.status}).`);
      if (!diagnostics.ok) throw new Error(diagnostics.error || `Diagnostics request failed (${diagnostics.status}).`);
      if (disposed || request !== requestId || serverId !== servers.Current()) return;
      cache.health = health.json;
      cache.diagnostics = diagnostics.json;
    } catch (error) {
      if (!disposed && request === requestId) cache.error = String(error?.message || error);
    } finally {
      if (request === requestId) {
        cache.loading = false;
        if (!disposed) changed.Fire();
      }
    }
  }

  servers.Changed.Connect(() => { void refresh(); });
  const contribution = ctx.AddPanel({
    id: "status",
    title: "Pulse",
    description: "Usage monitor and capability status",
    icon: "activity",
    order: 80,
    render(view) {
      const url = dashboardUrl();
      return view.Memo("pulse-panel", `${changed.Version()}:${url || "unavailable"}`, () => {
        const capabilities = cache.diagnostics?.capabilities || [];
        const status = cache.loading
          ? "Checking server…"
          : cache.error || (cache.health?.ok ? "Server connected" : "Server unavailable");
        const rows = capabilities.map((item) => ui.row({ key: item.id, gap: 8, align: "start" }, [
          ui.text(item.id, { weight: "medium", w: 170 }),
          ui.text(item.state, { w: 90 }),
          ui.text(item.message || "", { grow: 1, wrap: true }),
        ]));

        return ui.col({ gap: 10, pad: 12 }, [
          ui.row({ align: "center", gap: 8 }, [
            ui.text("OpenCode Pulse", { weight: "bold", grow: 1 }),
            ui.button({ text: "Refresh", loading: cache.loading, onPress: () => { void refresh(); } }),
            ui.button({ text: "Web", disabled: !url, onPress: openWeb }),
          ]),
          ui.text(status, { weight: cache.error || cache.health?.ok === false ? "semibold" : "regular" }),
          cache.serverId && ui.text(`Server: ${cache.serverId}`, { wrap: true }),
          ui.text(url || "Web unavailable: select a live local server with a verified Pulse dashboard, then Refresh.", { wrap: true }),
          ui.text("Capabilities", { weight: "medium" }),
          ...rows,
          !rows.length && ui.text("No capability details are available."),
        ]);
      });
    },
  });

  void refresh();
  ctx.Disposing.Connect(() => {
    disposed = true;
    requestId++;
    contribution.Withdraw();
  });
});
