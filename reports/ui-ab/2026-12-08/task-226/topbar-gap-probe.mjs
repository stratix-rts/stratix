#!/usr/bin/env node
// task_226 强模型看图交叉核对：顶栏动作区按钮间距（宿主盒 / 内层 button 盒）+ 抽屉「添加项目」禁用态的计算样式。只读。
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');
const base = process.argv[2] || 'http://127.0.0.1:7735';
const OUT = process.env.OUT || '/tmp/topbar-gap-facts.json';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const facts = () => {
  const r2 = (o) => o ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v * 100) / 100])) : null;
  const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: r.width, h: r.height }; };
  const cs = (el, props) => { if (!el) return null; const s = getComputedStyle(el); return Object.fromEntries(props.map((p) => [p, s.getPropertyValue(p)])); };
  const items = Array.from(document.querySelectorAll('[data-topbar-item]'));
  const hosts = items.map((el) => {
    const inner = el.shadowRoot?.querySelector('button') ?? el.querySelector('button') ?? el;
    return { item: el.getAttribute('data-topbar-item'), tag: el.tagName.toLowerCase(), host: r2(box(el)), inner: r2(box(inner)), innerDisplay: getComputedStyle(inner).display, hostMargin: cs(el, ['margin-left', 'margin-right']), innerPadding: cs(inner, ['padding-left', 'padding-right']), opacity: cs(inner, ['opacity']) };
  });
  const gaps = [];
  for (let i = 1; i < hosts.length; i += 1) {
    const a = hosts[i - 1], b = hosts[i];
    if (Math.abs(a.host.top - b.host.top) < 2) gaps.push({ pair: `${a.item}->${b.item}`, hostGap: Math.round((b.host.left - a.host.right) * 100) / 100, innerGap: Math.round((b.inner.left - a.inner.right) * 100) / 100 });
    else gaps.push({ pair: `${a.item}->${b.item}`, wrapped: true, rowTopA: a.host.top, rowTopB: b.host.top });
  }
  const actions = document.querySelector('.hud-actions');
  const drawerHost = document.querySelector('strat-project-drawer');
  const drawer = drawerHost?.shadowRoot?.querySelector('.drawer') ?? null;
  const add = drawer?.querySelector('[data-role="project-add"]') ?? null;
  const refresh = drawer?.querySelector('[data-role="project-refresh"]') ?? null;
  return {
    viewport: [innerWidth, innerHeight],
    topbarH: Math.round(document.querySelector('.hud-topbar')?.getBoundingClientRect().height ?? 0),
    actions: actions ? { box: r2(box(actions)), gap: getComputedStyle(actions).gap, justify: getComputedStyle(actions).justifyContent } : null,
    hosts, gaps,
    add: add ? { disabled: add.disabled, title: add.getAttribute('title'), cls: add.className, style: cs(add, ['background-color', 'color', 'border-color', 'opacity', 'cursor']), box: r2(box(add)) } : null,
    refresh: refresh ? { disabled: refresh.disabled, cls: refresh.className, style: cs(refresh, ['background-color', 'color', 'border-color', 'opacity', 'cursor']), box: r2(box(refresh)) } : null,
    tokens: (() => { const s = getComputedStyle(document.documentElement); return Object.fromEntries(['--srf-spacing-sm', '--srf-spacing-xs', '--srf-spacing-xxs', '--srf-text-disabled', '--srf-panel', '--srf-border-strong', '--srf-accent', '--srf-bg', '--srf-text-muted', '--srf-text'].map((t) => [t, s.getPropertyValue(t).trim()])); })(),
  };
};
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
const result = { capturedAt: new Date().toISOString(), base, lenses: {} };
for (const lens of [{ key: '1440x900', width: 1440, height: 900 }, { key: '640x1200', width: 640, height: 1200 }]) {
  const context = await browser.newContext({ viewport: { width: lens.width, height: lens.height }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
  try {
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('[data-role="return-atlas"]')?.disabled === false, null, { timeout: 90000 });
    await sleep(6000);
    await page.locator('[data-role="project-drawer-toggle"]').first().click({ timeout: 8000 });
    await page.locator('strat-project-drawer:not([hidden])').waitFor({ state: 'attached', timeout: 8000 });
    await sleep(2000);
    result.lenses[lens.key] = { errors, facts: await page.evaluate(facts) };
    await page.screenshot({ path: `${OUT.replace(/\.json$/, '')}-${lens.key}-open.png` });
    const drawerHost = await page.locator('strat-project-drawer:not([hidden])').boundingBox();
    const tb = await page.evaluate(() => { const r = document.querySelector('.hud-topbar').getBoundingClientRect(); return { x: r.right - Math.min(520, r.width), y: r.top, width: Math.min(520, r.width), height: r.height }; });
    await page.screenshot({ path: `${OUT.replace(/\.json$/, '')}-${lens.key}-topbar-actions.png`, clip: tb });
    if (drawerHost) await page.screenshot({ path: `${OUT.replace(/\.json$/, '')}-${lens.key}-drawer.png`, clip: { x: Math.max(0, drawerHost.x - 4), y: Math.max(0, drawerHost.y - 44), width: Math.min(lens.width - Math.max(0, drawerHost.x - 4), drawerHost.width + 200), height: Math.min(lens.height - Math.max(0, drawerHost.y - 44), drawerHost.height + 48) } });
  } catch (error) { result.lenses[lens.key] = { errors, failure: String(error).slice(0, 400) }; }
  await context.close();
}
await browser.close();
fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 1));
