#!/usr/bin/env node
// task_226 项目抽屉 A/B 取证：A = 线上实例（master），B = 候选（集成分支）。真实后端（7724），只读操作
// （开抽屉 / Esc / 点外部；不点添加 / 归档 / 进入）。每个镜头全新浏览器上下文；事实取自 DOM 几何，截图同窗口同数据。
// 用法：OUT=<dir> node ab-probe-drawer.mjs a-master=http://127.0.0.1:7723 b-candidate=http://127.0.0.1:7734
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');

const OUT = process.env.OUT;
const sides = Object.fromEntries(process.argv.slice(2).map((pair) => pair.split('=')));
if (!OUT || Object.keys(sides).length === 0) { console.error('usage: OUT=<dir> node ab-probe-drawer.mjs a-master=<url> b-candidate=<url>'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LENSES = [
  { key: '1440x900', width: 1440, height: 900 },
  { key: '640x1200', width: 640, height: 1200 },
];

const facts = () => {
  const box = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height) };
  };
  const topbar = document.querySelector('.hud-topbar');
  const toggle = document.querySelector('[data-role="project-drawer-toggle"]');
  const drawerHost = document.querySelector('strat-project-drawer');
  const drawer = drawerHost?.shadowRoot?.querySelector('.drawer') ?? null;
  const rows = drawer ? Array.from(drawer.querySelectorAll('[data-role="project-list"] [data-role="project-row"]')) : [];
  const brand = document.querySelector('[data-role="return-atlas"]');
  const brandBox = brand?.getBoundingClientRect();
  const hit = brandBox ? document.elementFromPoint(brandBox.left + brandBox.width / 2, brandBox.top + brandBox.height / 2) : null;
  const active = document.activeElement;
  return {
    viewport: [innerWidth, innerHeight],
    topbarItems: Array.from(document.querySelectorAll('[data-topbar-item]')).map((el) => el.getAttribute('data-topbar-item')),
    topbar: box(topbar),
    toggle: toggle ? { box: box(toggle), label: toggle.getAttribute('aria-label'), expanded: toggle.getAttribute('aria-expanded') } : null,
    atlasPage: !!document.querySelector('strat-atlas-screen'),
    drawerHost: drawerHost ? { hidden: drawerHost.hidden, box: box(drawerHost), pointerEvents: getComputedStyle(drawerHost).pointerEvents } : null,
    drawer: drawer ? { box: box(drawer), pointerEvents: getComputedStyle(drawer).pointerEvents, top: getComputedStyle(drawerHost).top, rows: rows.length, firstName: rows[0]?.querySelector('[data-role="project-name"]')?.textContent ?? null, status: drawer.querySelector('[data-role="project-status"]')?.textContent ?? null, addDisabled: drawer.querySelector('[data-role="project-add"]')?.disabled ?? null } : null,
    brandHit: hit === brand || (brand && brand.contains(hit)) ? 'brand' : hit ? `${hit.tagName.toLowerCase()}.${String(hit.className).slice(0, 30)}` : null,
    activeIsToggle: !!toggle && (active === toggle || active?.shadowRoot?.activeElement != null && active === toggle),
    canvas: !!document.querySelector('canvas'),
    docScrollWidth: document.scrollingElement?.scrollWidth,
  };
};

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
const result = { capturedAt: new Date().toISOString(), sides: {} };
for (const [name, base] of Object.entries(sides)) {
  result.sides[name] = {};
  for (const lens of LENSES) {
    const context = await browser.newContext({ viewport: { width: lens.width, height: lens.height }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
    const entry = { errors };
    try {
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => document.querySelector('[data-role="return-atlas"]')?.disabled === false, null, { timeout: 90000 });
      await sleep(9000);
      entry.boot = await page.evaluate(facts);
      await page.screenshot({ path: `${OUT}/${name}-${lens.key}-closed.png` });
      if (entry.boot.toggle) {
        await page.locator('[data-role="project-drawer-toggle"]').first().click({ timeout: 8000 });
        await page.locator('strat-project-drawer:not([hidden])').waitFor({ state: 'attached', timeout: 8000 });
        await sleep(2500);
        entry.open = await page.evaluate(facts);
        await page.screenshot({ path: `${OUT}/${name}-${lens.key}-open.png` });
        await page.keyboard.press('Escape');
        await sleep(600);
        entry.afterEsc = await page.evaluate(facts);
        await page.locator('[data-role="project-drawer-toggle"]').first().click({ timeout: 8000 });
        await page.locator('strat-project-drawer:not([hidden])').waitFor({ state: 'attached', timeout: 8000 });
        await sleep(1200);
        entry.reopened = await page.evaluate(facts);
        // 再点一次顶栏按钮：应该关（豁免「点外部关闭」，不被 click 再次打开）。
        await page.locator('[data-role="project-drawer-toggle"]').first().click({ timeout: 8000 });
        await sleep(600);
        entry.afterToggleAgain = await page.evaluate(facts);
        await page.locator('[data-role="project-drawer-toggle"]').first().click({ timeout: 8000 });
        await page.locator('strat-project-drawer:not([hidden])').waitFor({ state: 'attached', timeout: 8000 });
        await sleep(1200);
        // 点外部：画布右下（远离抽屉）。
        await page.mouse.click(Math.round(lens.width * 0.8), Math.round(lens.height * 0.85));
        await sleep(600);
        entry.afterOutside = await page.evaluate(facts);
      }
    } catch (error) {
      entry.failure = String(error).slice(0, 400);
    }
    await context.close();
    result.sides[name][lens.key] = entry;
    console.log(`${name} ${lens.key}: ${JSON.stringify({ toggle: entry.boot?.toggle, drawer: entry.open?.drawer, topbar: entry.boot?.topbar, afterEscHidden: entry.afterEsc?.drawerHost?.hidden, activeIsToggle: entry.afterEsc?.activeIsToggle, afterOutsideHidden: entry.afterOutside?.drawerHost?.hidden, afterToggleAgainHidden: entry.afterToggleAgain?.drawerHost?.hidden, reopenedHidden: entry.reopened?.drawerHost?.hidden, brandHit: entry.open?.brandHit, failure: entry.failure, errors: entry.errors?.length })}`);
  }
}
await browser.close();
fs.writeFileSync(`${OUT}/drawer-facts.json`, JSON.stringify(result, null, 2));
console.log(`written ${OUT}/drawer-facts.json`);
