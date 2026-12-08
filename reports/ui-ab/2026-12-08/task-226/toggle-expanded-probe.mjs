#!/usr/bin/env node
// task_226：顶栏「项目」「态势」两个 strat-button 开关在 aria-expanded=true / false 时的计算样式（鼠标移开，排除 hover）。只读。
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');
const base = process.argv[2] || 'http://127.0.0.1:7735';
const OUT = process.env.OUT || '/tmp/toggle-expanded.json';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
const result = { capturedAt: new Date().toISOString(), base, lenses: {} };
for (const lens of [{ key: '1440x900', width: 1440, height: 900 }, { key: '640x1200', width: 640, height: 1200 }]) {
  const context = await browser.newContext({ viewport: { width: lens.width, height: lens.height }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
  const read = (role) => page.evaluate((r) => {
    const host = document.querySelector(`[data-role="${r}"]`);
    const inner = host?.shadowRoot?.querySelector('button');
    if (!inner) return null;
    const s = getComputedStyle(inner);
    return { expanded: host.getAttribute('aria-expanded'), borderColor: s.borderColor, backgroundColor: s.backgroundColor, color: s.color };
  }, role);
  const entry = { errors };
  try {
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('[data-role="return-atlas"]')?.disabled === false, null, { timeout: 90000 });
    await sleep(6000);
    await page.mouse.move(Math.round(lens.width / 2), Math.round(lens.height / 2));
    entry.closed = { projects: await read('project-drawer-toggle'), status: await read('status-toggle') };
    await page.locator('[data-role="project-drawer-toggle"]').first().click({ timeout: 8000 });
    await page.locator('strat-project-drawer:not([hidden])').waitFor({ state: 'attached', timeout: 8000 });
    await page.mouse.move(Math.round(lens.width / 2), Math.round(lens.height * 0.6));
    await sleep(1200);
    entry.open = { projects: await read('project-drawer-toggle'), status: await read('status-toggle') };
    const tb = await page.evaluate(() => { const r = document.querySelector('.hud-topbar').getBoundingClientRect(); return { x: r.right - 200, y: r.top, width: 200, height: r.height }; });
    await page.screenshot({ path: `${OUT.replace(/\.json$/, '')}-${lens.key}-topbar-open.png`, clip: tb });
    await page.keyboard.press('Escape');
    await page.mouse.move(Math.round(lens.width / 2), Math.round(lens.height * 0.6));
    await sleep(800);
    entry.afterEsc = { projects: await read('project-drawer-toggle') };
    // 态势开关：打开后同样应有展开态样式
    await page.locator('[data-role="status-toggle"]').first().click({ timeout: 8000 });
    await page.mouse.move(Math.round(lens.width / 2), Math.round(lens.height * 0.6));
    await sleep(800);
    entry.statusOpen = { status: await read('status-toggle') };
    await page.screenshot({ path: `${OUT.replace(/\.json$/, '')}-${lens.key}-status-open.png`, clip: tb });
    await page.locator('[data-role="status-toggle"]').first().click({ timeout: 8000 });
  } catch (error) { entry.failure = String(error).slice(0, 400); }
  await context.close();
  result.lenses[lens.key] = entry;
}
await browser.close();
fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 1));
