#!/usr/bin/env node
// task_224 S1 A/B 回归探针：两版**都进入默认沙盒之后**的主屏几何必须一致（S1 只改启动落点，不改主屏）。
//  - A = master：停在 Atlas 页 ⇒ 点卡片上的「进入项目」（data-role="enter"）进默认沙盒；
//  - B = 候选：自动进入（不点任何东西）。
//  量：品牌位、底栏输入面板、小地图、会话面板、态势按钮的盒子与两两重叠面积；1440×900 与 640×1200 各一枪。
// 用法：OUT=<dir> node ab-probe-entered.mjs a-master=http://127.0.0.1:7731 b-candidate=http://127.0.0.1:7732
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');

const OUT = process.env.OUT;
const sides = Object.fromEntries(process.argv.slice(2).map((pair) => pair.split('=')));
if (!OUT || Object.keys(sides).length === 0) { console.error('usage: OUT=<dir> node ab-probe-entered.mjs a-master=<url> b-candidate=<url>'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HELPERS = `
window.__abDeep = (sel) => {
  const walk = (root) => { const el = root.querySelector(sel); if (el) return el; for (const e of root.querySelectorAll('*')) { if (e.shadowRoot) { const f = walk(e.shadowRoot); if (f) return f; } } return null; };
  return walk(document);
};`;

const facts = () => {
  const rr = (r) => (r ? [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)] : null);
  const box = (el) => (el ? rr(el.getBoundingClientRect()) : null);
  const inter = (a, b) => (a && b ? Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1])) : null);
  const area = (a) => (a ? Math.max(0, a[2] - a[0]) * Math.max(0, a[3] - a[1]) : null);
  const els = {
    brand: document.querySelector('[data-role="return-atlas"]'),
    commandPanel: document.querySelector('[data-role="command-panel"]'),
    minimap: document.querySelector('strat-minimap'),
    sessionPanel: document.querySelector('strat-session-panel'),
    taskBoard: document.querySelector('strat-task-board'),
    agentPanel: document.querySelector('strat-agent-panel'),
    replay: document.querySelector('strat-day-replay'),
    atlas: window.__abDeep('strat-atlas-screen'),
  };
  const boxes = Object.fromEntries(Object.entries(els).map(([k, el]) => [k, box(el)]));
  const visible = (b) => b && b[2] - b[0] > 0 && b[3] - b[1] > 0;
  return {
    viewport: [innerWidth, innerHeight],
    boxes,
    overlaps: {
      minimap_commandPanel: inter(boxes.minimap, boxes.commandPanel),
      replay_commandPanel: inter(boxes.replay, boxes.commandPanel),
      minimap_sessionPanel: inter(boxes.minimap, boxes.sessionPanel),
      minimap_replay: inter(boxes.minimap, boxes.replay),
    },
    areas: { minimap: area(boxes.minimap), commandPanel: area(boxes.commandPanel) },
    atlasVisible: visible(boxes.atlas),
    brandDisabled: els.brand ? els.brand.disabled === true || els.brand.getAttribute('aria-disabled') === 'true' : null,
  };
};

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
const result = { capturedAt: new Date().toISOString(), sides: {} };
for (const [name, base] of Object.entries(sides)) {
  result.sides[name] = {};
  for (const [w, h] of [[1440, 900], [640, 1200]]) {
    const context = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    await context.addInitScript(HELPERS);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
    await page.goto(`${base}/?stratix-remote=1`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('[data-role="overflow"]') !== null, null, { timeout: 120000 });
    await sleep(3000);
    let clicked = false;
    const enter = page.locator('strat-atlas-screen [data-role="enter"]').first();
    if (await enter.count()) { await enter.click({ timeout: 8000 }); clicked = true; await sleep(5000); }
    await page.screenshot({ path: `${OUT}/${name}-entered-${w}x${h}.png` });
    const data = await page.evaluate(facts);
    result.sides[name][`${w}x${h}`] = { ...data, clickedEnter: clicked, pageErrors: errors.slice(0, 8) };
    console.log(`[${name} ${w}x${h}] clickedEnter=${clicked} atlasVisible=${data.atlasVisible} brandDisabled=${data.brandDisabled} brand=${JSON.stringify(data.boxes.brand)} commandPanel=${JSON.stringify(data.boxes.commandPanel)} minimap=${JSON.stringify(data.boxes.minimap)} overlaps=${JSON.stringify(data.overlaps)}`);
    await context.close();
  }
}
fs.writeFileSync(`${OUT}/ab-probe-entered.json`, JSON.stringify(result, null, 1));
await browser.close();
