#!/usr/bin/env node
// M4 设计线 wave-2 A/B 取证：总览态（项目标记 2.0）、战场态（单位待办徽标）、品牌位双态。
// 每个镜头都是全新浏览器上下文（S1 已让首屏自动进默认沙盒）；总览态靠点顶栏品牌位进入（与用户同一条路径）。
// 用法：OUT=<dir> FIXTURE=http://127.0.0.1:7751 node ab-capture-marker.mjs a-master=<url> b-candidate=<url>
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');

const OUT = process.env.OUT;
const FIXTURE = process.env.FIXTURE ?? 'http://127.0.0.1:7751';
const sides = Object.fromEntries(process.argv.slice(2).map((pair) => pair.split('=')));
if (!OUT || Object.keys(sides).length === 0) { console.error('usage: OUT=<dir> node ab-capture-marker.mjs a-master=<url> b-candidate=<url>'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const setScenario = (name) => fetch(`${FIXTURE}/__ctl/scenario`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scenario: name }) });

const brandFacts = () => {
  const deep = (node, visit) => { for (const child of node.children ?? []) { visit(child); if (child.shadowRoot) deep(child.shadowRoot, visit); deep(child, visit); } };
  const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)]; };
  const brand = document.querySelector('[data-role="return-atlas"]');
  const label = document.querySelector('[data-role="return-atlas-label"]');
  const announce = document.querySelector('[data-role="view-announce"]');
  let atlas = null;
  deep(document.body, (el) => { if (el.tagName.toLowerCase() === 'strat-atlas-screen') atlas = el; });
  const brandStyle = brand ? getComputedStyle(brand) : null;
  const labelStyle = label ? getComputedStyle(label) : null;
  return {
    viewport: [innerWidth, innerHeight],
    brand: brand ? { box: box(brand), text: (brand.innerText ?? '').replace(/\s+/g, ' ').trim(), disabled: brand.disabled === true, returnState: brand.getAttribute('data-return-state'), pressed: brand.getAttribute('aria-pressed'), ariaLabel: brand.getAttribute('aria-label'), title: brand.getAttribute('title'), color: brandStyle.color, labelColor: labelStyle.color } : null,
    announce: announce ? { role: announce.getAttribute('role'), live: announce.getAttribute('aria-live'), text: announce.textContent, box: box(announce) } : null,
    atlasVisible: !!atlas,
    docScrollWidth: document.scrollingElement?.scrollWidth,
  };
};

const LENSES = [
  { key: 'overview-few', scenario: 'few', width: 1440, height: 900, scale: 1, overview: true },
  { key: 'overview-many', scenario: 'many', width: 1440, height: 900, scale: 1, overview: true },
  { key: 'overview-few', scenario: 'few', width: 640, height: 1200, scale: 1, overview: true, narrow: true },
  { key: 'battlefield', scenario: 'few', width: 1440, height: 900, scale: 2, overview: false },
];

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
const result = { capturedAt: new Date().toISOString(), fixture: FIXTURE, sides: {} };
for (const [name, base] of Object.entries(sides)) {
  result.sides[name] = {};
  for (const lens of LENSES) {
    await setScenario(lens.scenario);
    const context = await browser.newContext({ viewport: { width: lens.width, height: lens.height }, deviceScaleFactor: lens.scale, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`console: ${m.text().slice(0, 200)}`); });
    await page.goto(`${base}/?stratix-remote=1`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('[data-role="overflow"]') !== null, null, { timeout: 120000 });
    await page.waitForFunction(() => document.querySelector('[data-role="return-atlas"]')?.disabled === false, null, { timeout: 60000 }).catch(() => undefined);
    await sleep(8000);
    const before = await page.evaluate(brandFacts);
    const suffix = `${lens.key}-${lens.width}x${lens.height}${lens.scale === 2 ? '@2x' : ''}`;
    if (lens.overview) {
      await page.locator('[data-role="return-atlas"]').first().click({ timeout: 8000 });
      await sleep(3500);
    }
    await page.screenshot({ path: `${OUT}/${name}-${suffix}.png` });
    const after = await page.evaluate(brandFacts);
    result.sides[name][suffix] = { overview: lens.overview, before, after, pageErrors: errors.slice(0, 8) };
    console.log(`[${name} · ${suffix}] brand(after)=${JSON.stringify(after.brand)} announce=${JSON.stringify(after.announce)} atlas=${after.atlasVisible} errors=${errors.length}`);
    // 总览态下再点一次品牌位（候选 = 返回战场；基线 = 仍派 camera.overview），记录品牌位回没回战场态
    if (lens.overview) {
      await page.locator('[data-role="return-atlas"]').first().click({ timeout: 8000 });
      await sleep(3500);
      const again = await page.evaluate(brandFacts);
      result.sides[name][suffix].afterSecondClick = again;
      console.log(`[${name} · ${suffix}] after 2nd click brand=${JSON.stringify(again.brand)} announce=${JSON.stringify(again.announce?.text ?? null)}`);
    }
    await context.close();
  }
}
fs.writeFileSync(`${OUT}/ab-capture-marker.json`, JSON.stringify(result, null, 1));
await browser.close();
