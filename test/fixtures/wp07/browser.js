async (page) => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const out = process.env.PULSE_EVIDENCE_DIR || path.join(os.tmpdir(), 'pulse-wp07-evidence');
  fs.mkdirSync(out, { recursive: true });
  const results = [], errors = [];
  page.on('pageerror', e => errors.push(e.message));
  for (const width of [390, 554, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('http://127.0.0.1:14711/');
    await page.locator('#kpiGrid .kpi').first().waitFor();
    const mapping = await page.evaluate(() => {
      const rows = [];
      for (const button of document.querySelectorAll('#tabs button')) {
        button.click();
        for (const tab of document.querySelectorAll('#subtabs button')) {
          tab.click();
          rows.push({ group: button.dataset.group, tab: tab.dataset.tab, active: document.querySelector('.view.active').id, overflow: document.documentElement.scrollWidth > innerWidth });
        }
      }
      document.querySelector('#tabs button').click();
      return rows;
    });
    if (mapping.length !== 10 || mapping.some(x => x.overflow || x.active !== `view-${x.tab}`)) throw Error(JSON.stringify({ width, mapping }));
    await page.screenshot({ path: `${out}/${width}-overview.png`, fullPage: false });
    results.push({ width, mapping });
  }
  await page.goto('http://127.0.0.1:14711/#view=sessions&range=30d&session=wp07-session-1');
  await page.locator('#drawerTitle').filter({ hasText: '隔离演示会话' }).waitFor();
  await page.reload();
  await page.locator('#drawerTitle').filter({ hasText: '隔离演示会话' }).waitFor();
  if (!page.url().includes('range=30d')) throw Error('range lost on reload');
  await page.keyboard.press('Escape');
  await page.locator('[data-group="settings"]').click();
  if (await page.locator('.range button:disabled').count() !== 4) throw Error('configuration range not disabled');
  await page.locator('[data-group="cost"]').click();
  await page.locator('#subtabs [data-tab="strategy"]').click();
  await Promise.all([page.waitForResponse(r => r.url().includes('/api/strategy?range=30d')), page.locator('#strategyWindow').click()]);
  if (await page.locator('.range button:disabled').count()) throw Error('window range disabled');
  const sync = await page.locator('#syncText').textContent();
  if (sync === '实时' || await page.locator('#liveState.ok').count()) throw Error('unavailable fixture shown healthy');
  if (errors.length) throw Error(JSON.stringify(errors));
  return { results, errors, sync, deepLinkReload: true, configurationScope: true, strategyScope: true };
}
