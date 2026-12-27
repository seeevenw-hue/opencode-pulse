import http from "node:http";

function loopback(host) {
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

export function createSidecar({ host = "127.0.0.1", port = 4711, health = () => ({ ok: true }), dashboard = null } = {}) {
  if (!loopback(host)) throw new Error("Pulse sidecar requires a loopback host");
  let server = null;
  return {
    async start() {
      if (server) return { host, port: server.address()?.port ?? port, running: true };
      server = http.createServer((req, res) => {
        if (req.url === "/health") {
          const body = JSON.stringify(health());
          res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
          res.end(body);
          return;
        }
        if (!dashboard) {
          res.writeHead(404);
          res.end("not found");
          return;
        }
        void dashboard.handle(req, res);
      });
      try {
        await new Promise((resolve, reject) => {
          server.once("error", reject);
          server.listen(port, host, resolve);
        });
        dashboard?.start();
      } catch (error) {
        server = null;
        throw error;
      }
      return { host, port: server.address()?.port ?? port, running: true };
    },
    async stop() {
      if (!server) return;
      await dashboard?.stop();
      await new Promise((resolve) => server.close(resolve));
      server = null;
    },
    status() { return { host, port: server?.address()?.port ?? port, running: !!server }; },
  };
}
