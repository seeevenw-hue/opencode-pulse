async (page) => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const out = process.env.PULSE_EVIDENCE_DIR || path.join(os.tmpdir(), "pulse-wp05-evidence");
  fs.mkdirSync(out, { recursive: true });
  const results = [], errors = [], failedRequests = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => { if (r.status() >= 400 && new URL(r.url()).pathname !== "/favicon.ico") failedRequests.push({ url: r.url(), status: r.status() }); });
  for (const width of [390, 554, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("http://127.0.0.1:14715/");
    await page.locator('#tabs button[data-tab="projects"]').click();
    await page.locator("#repositoryHealthPanel .repo-health-item").first().waitFor();
    for (const [title, expected, key] of [["补齐仓库入口文档", ["p-0", "p-1"], "no-readme"], ["清理失效项目记录", ["missing"], "missing"]]) {
      await page.locator(".repo-health-item").filter({ hasText: title }).locator("button").click();
      const rows = () => page.locator("#projectTable tr[data-project]").evaluateAll((rs) => rs.map((r) => r.dataset.project).sort());
      const actual = await rows();
      const same = (value) => { if (JSON.stringify(value) !== JSON.stringify(expected)) throw Error(`Set mismatch ${width} ${title}: ${value}`); };
      same(actual);
      if (await page.locator("#onlyActiveProjects").isChecked()) throw Error("active filter remained");
      await page.evaluate(() => { document.documentElement.style.scrollBehavior = "auto"; window.scrollTo(0, 0); });
      await page.screenshot({ path: `${out}/${width}-${key}.png`, fullPage: true });
      await page.locator("#scanProjectsBtn").click();
      await page.waitForFunction(() => !document.querySelector("#scanProjectsBtn").disabled);
      same(await rows());
      await page.locator("#projectTable tr[data-project]").first().click();
      await page.locator("#projectDetail").getByText(/启发式信号/).waitFor();
      await page.locator('#tabs button[data-tab="projects"]').click();
      same(await rows());
      // Browser reload resets in-memory filters; reselect the same suggestion and compare.
      await page.reload();
      await page.locator('#tabs button[data-tab="projects"]').click();
      await page.locator(".repo-health-item").filter({ hasText: title }).locator("button").click();
      const reloaded = await rows(); same(reloaded);
      const api = await page.evaluate(async () => (await fetch("/api/projects")).json());
      const apiIds = api.repositoryHealth.suggestions.find((s) => s.title === title).project_ids.sort(); same(apiIds);
      const canonical = api.projects.map((p) => p.id).sort();
      if (canonical.length !== 8 || canonical.includes("merged-source")) throw Error("canonical mismatch");
      results.push({ width, title, expected, actual, reloaded, apiIds, canonical, totals: api.repositoryHealth.totals, scanRefresh: "passed", fullReloadAndReclick: "passed" });
    }
  }
  if (errors.length || failedRequests.length) throw Error(JSON.stringify({ errors, failedRequests }));
  return { results, errors, failedRequests };
}
