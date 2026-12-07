#!/usr/bin/env node
// task_224 S1 A/B 取证：冷启动首屏落点（A = master 停在全局地图，B = 候选自动进默认沙盒战场）。
// 每个镜头都是**全新浏览器上下文**（没有上次项目）；lens「stale」用 addInitScript 预置一条已归档的上次项目。
// 用法：OUT=<dir> FIXTURE=http://127.0.0.1:7751 node ab-capture-boot.mjs a-master=http://127.0.0.1:7731 b-candidate=http://127.0.0.1:7732
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');

const OUT = process.env.OUT;
const FIXTURE = process.env.FIXTURE ?? 'http://127.0.0.1:7751';
const sides = Object.fromEntries(process.argv.slice(2).map((pair) => pair.split('=')));
if (!OUT || Object.keys(sides).length === 0) { console.error('usage: OUT=<dir> node ab-capture-boot.mjs a-master=<url> b-candidate=<url>'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HELPERS = `
window.__abDeep = (sel) => {
  const walk = (root) => { const el = root.querySelector(sel); if (el) return el; for (const e of root.querySelectorAll('*')) { if (e.shadowRoot) { const f = walk(e.shadowRoot); if (f) return f; } } return null; };
  return walk(document);
};`;

/** 首屏事实：品牌位文案与可用性、画布几何、在场自定义元素、空态层、引导层。 */
const facts = () => {
  const rr = (r) => (r ? { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) } : null);
  const box = (el) => (el ? rr(el.getBoundingClientRect()) : null);
  const text = (el) => (el?.innerText ?? el?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);
  const tags = {};
  const deep = (node, visit) => {
    for (const child of node.children ?? []) {
      visit(child);
      if (child.shadowRoot) deep(child.shadowRoot, visit);
      deep(child, visit);
    }
  };
  deep(document.body, (el) => {
    const tag = el.tagName.toLowerCase();
    if (tag.startsWith('strat-')) {
      const r = el.getBoundingClientRect();
      const visible = r.width > 0 && r.height > 0;
      if (visible) tags[tag] = (tags[tag] ?? 0) + 1;
    }
  });
  const brand = document.querySelector('[data-role="return-atlas"]');
  const brandLabel = document.querySelector('[data-role="return-atlas-label"]');
  const canvas = document.querySelector('canvas');
  const empty = window.__abDeep('strat-battlefield-empty');
  const emptyAction = empty?.shadowRoot?.querySelector('[data-role="action-create"]') ?? empty?.shadowRoot?.querySelector('[data-role="action-enter"]') ?? null;
  return {
    viewport: [innerWidth, innerHeight],
    brand: brand ? { box: box(brand), text: text(brand), labelText: text(brandLabel), disabled: brand.disabled === true || brand.getAttribute('aria-disabled') === 'true', ariaLabel: brand.getAttribute('aria-label'), returnState: brand.getAttribute('data-return-state') } : null,
    canvas: canvas ? { ...box(canvas), count: document.querySelectorAll('canvas').length } : null,
    overflow: !!document.querySelector('[data-role="overflow"]'),
    commandPanel: !!document.querySelector('[data-role="command-panel"]'),
    visibleCustomTags: tags,
    battlefieldEmpty: empty ? { box: box(empty), text: text(empty), action: emptyAction ? text(emptyAction) : null } : null,
    onboardingTour: !!window.__abDeep('strat-onboarding-tour'),
    dialogs: document.querySelectorAll('[role="dialog"]').length,
    docScrollWidth: document.scrollingElement?.scrollWidth,
  };
};

const LENSES = [
  { key: 'fresh', title: '冷启动 · 没有上次项目', width: 1440, height: 900, stale: false },
  { key: 'stale', title: '冷启动 · 上次项目已归档', width: 1440, height: 900, stale: true },
  { key: 'fresh', title: '冷启动 · 没有上次项目', width: 640, height: 1200, stale: false, narrow: true },
];

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
const result = { capturedAt: new Date().toISOString(), fixture: FIXTURE, sides: {} };
for (const [name, base] of Object.entries(sides)) {
  result.sides[name] = {};
  for (const lens of LENSES) {
    await fetch(`${FIXTURE}/__ctl/instances`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ archivedAlpha: lens.stale }) });
    const context = await browser.newContext({ viewport: { width: lens.width, height: lens.height }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    await context.addInitScript(HELPERS);
    if (lens.stale) {
      await context.addInitScript(() => { try { localStorage.setItem('stratix.world-navigation.last-project', JSON.stringify('wsp_alpha')); } catch { /* 隐私模式 */ } });
    }
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`console: ${m.text().slice(0, 200)}`); });
    const mark = Date.now();
    await page.goto(`${base}/?stratix-remote=1`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('[data-role="overflow"]') !== null, null, { timeout: 120000 });
    await sleep(7000);
    const suffix = `${lens.key}-${lens.width}x${lens.height}`;
    await page.screenshot({ path: `${OUT}/${name}-${suffix}.png` });
    const data = await page.evaluate(facts);
    result.sides[name][suffix] = { lens: lens.title, ...data, pageErrors: errors.slice(0, 8), since: mark };
    console.log(`[${name} · ${suffix}] brand=${JSON.stringify(data.brand)} canvas=${JSON.stringify(data.canvas)} empty=${JSON.stringify(data.battlefieldEmpty)} tags=${JSON.stringify(data.visibleCustomTags)} tour=${data.onboardingTour} dialogs=${data.dialogs} errors=${errors.length}`);
    await context.close();
  }
}
fs.writeFileSync(`${OUT}/ab-capture-boot.json`, JSON.stringify(result, null, 1));
await browser.close();
