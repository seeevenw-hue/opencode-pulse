# WP-04 isolated acceptance fixture

From the package root:

```sh
node test/fixtures/wp04/serve.mjs
```

Uses localhost14714 only. Creates a synthetic temporary SQLite database with 65 sessions, 181 tools, 309 metadata references and one independent direct tool. Does not start sync/scans or use production databases. Stop only the PID printed by this server with SIGTERM.

`browser.cjs` is an async `(page) => ...` Playwright tool function, not a standalone Node CLI. Load it with `browser_run_code_unsafe({filename: ...})`. It performs actual HTTP, actual runtime RPC via a test-only HTTP transport, and UI interactions. It writes PNGs under the browser workspace `.playwright-mcp` and exposes `{checks, network, console}` as `window.wp04Evidence`; export this object before navigating away. No extra dependency is needed with the provided Playwright tool.

Screenshots are written under the Playwright workspace `.playwright-mcp` and are not part of the repository. Keep acceptance summaries free of local paths, usernames, and real session data.
