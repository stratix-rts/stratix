#!/usr/bin/env node
// task_212_02 R3 复测：设置屏点「重看」⇒ 先回主屏、主屏布局回来后再重走三步 —— 三步的聚光框必须圈到真实目标。
// 前提：夹具 7751 已起；B（候选）在 7732（ab-ui.mjs）。只测 B（A = master 没有「重看」行）。
// 用法：OUT=<dir> [PORT=7732] [FIXTURE=http://127.0.0.1:7751] node ab-capture-replay.mjs
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');

const OUT = process.env.OUT;
const PORT = Number(process.env.PORT ?? 7732);
const FIXTURE = process.env.FIXTURE ?? 'http://127.0.0.1:7751';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HELPERS = `
window.__abDeep = (sel) => {
  const walk = (root) => { const el = root.querySelector(sel); if (el) return el; for (const e of root.querySelectorAll('*')) { if (e.shadowRoot) { const f = walk(e.shadowRoot); if (f) return f; } } return null; };
  return walk(document);
};`;

/** 三步的真实目标（与 onboarding-tour-catalog.ts 同一组解析口）。 */
const stepFacts = () => {
  const rr = (r) => (r ? { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) } : null);
  const tour = window.__abDeep('strat-onboarding-tour');
  const root = tour?.shadowRoot;
  const ring = root?.querySelector('[data-role="ring"]')?.getBoundingClientRect() ?? null;
  const bubble = root?.querySelector('[data-role="bubble"]')?.getBoundingClientRect() ?? null;
  const targets = {
    command: document.querySelector('[data-role="command-panel"]'),
    character: (() => { const create = document.querySelector('strat-battlefield-empty')?.shadowRoot?.querySelector('[data-role="action-create"]'); const cr = create?.getBoundingClientRect(); return cr && cr.width > 0 && cr.height > 0 ? create : document.querySelector('[data-role="overflow"]'); })(),
    situation: document.querySelector('strat-minimap'),
  };
  const id = ['先试试命令行', '建一个角色', '看战场态势'].indexOf(root?.querySelector('[data-role="title"]')?.textContent?.trim() ?? '');
  const key = ['command', 'character', 'situation'][id] ?? null;
  const target = key ? targets[key] : null;
  const tr = target?.getBoundingClientRect() ?? null;
  const inside = ring && tr ? tr.left >= ring.left - 2 && tr.right <= ring.right + 2 && tr.top >= ring.top - 2 && tr.bottom <= ring.bottom + 2 : null;
  return {
    key, title: root?.querySelector('[data-role="title"]')?.textContent?.trim() ?? null,
    count: root?.querySelector('[data-role="count"]')?.textContent?.trim() ?? null,
    ring: rr(ring), bubble: rr(bubble), target: rr(tr),
    ringHasSize: ring ? ring.width > 8 && ring.height > 8 : false,
    targetInsideRing: inside,
    bubbleInViewport: bubble ? bubble.left >= 0 && bubble.right <= window.innerWidth && bubble.top >= 0 && bubble.bottom <= window.innerHeight : null,
    settingsOpen: window.__abDeep('strat-settings-screen') !== null,
    mainLayoutBack: document.querySelector('[data-role="overflow"]') !== null && document.querySelector('[data-role="command-panel"]') !== null,
  };
};

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
await fetch(`${FIXTURE}/__ctl/onboarding`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'ok', tourDone: true, historyTasks: 5, delayMs: 0 }) });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
await context.addInitScript(HELPERS);
await context.addInitScript(() => { try { localStorage.setItem('stratix.onboarding.tour.done', '1'); } catch { /* 隐私模式 */ } });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`console: ${m.text().slice(0, 200)}`); });
await page.goto(`http://127.0.0.1:${PORT}/?stratix-remote=1`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => document.querySelector('[data-role="overflow"]') !== null, null, { timeout: 120000 });
await sleep(2500);
await page.locator('[data-role="overflow"]').first().click();
await sleep(500);
await page.locator('[data-role="settings"]').first().click();
await page.waitForFunction(() => !!window.__abDeep('strat-settings-screen')?.shadowRoot?.querySelector('button[data-role="replay-onboarding-tour"]'), null, { timeout: 30000 });
await sleep(800);
// 把「轻引导」行滚进视口再点（偏好组在首屏折叠线以下）。
await page.evaluate(() => {
  const body = window.__abDeep('strat-settings-screen').shadowRoot.querySelector('[data-role="body"]');
  const row = body.querySelector('[data-role="onboarding-tour-row"]');
  body.scrollTop = body.scrollTop + (row.getBoundingClientRect().top - body.getBoundingClientRect().top) - 200;
});
await sleep(400);
const mark = Date.now();
const t0 = Date.now();
await page.locator('strat-settings-screen button[data-role="replay-onboarding-tour"]').first().click();
// 时间线：设置屏何时下线、引导何时出现。
let settingsGoneAt = null; let tourAt = null; let first = null;
while (Date.now() - t0 < 8000) {
  const f = await page.evaluate(stepFacts);
  if (settingsGoneAt === null && !f.settingsOpen) settingsGoneAt = Date.now() - t0;
  if (tourAt === null && f.title) { tourAt = Date.now() - t0; first = f; }
  if (settingsGoneAt !== null && tourAt !== null) break;
  await sleep(40);
}
await sleep(700);
const steps = [];
for (let i = 0; i < 3; i += 1) {
  const f = await page.evaluate(stepFacts);
  steps.push(f);
  await page.screenshot({ path: `${OUT}/replay-r3-step${i + 1}-1440x900@2x.png` });
  const next = page.locator('strat-onboarding-tour [data-role="next"]').first();
  if (await next.count()) await next.click();
  await sleep(600);
}
const after = await page.evaluate(stepFacts);
const log = fs.readFileSync(process.env.FIXTURE_LOG ?? '/tmp/ab21202/fixture.jsonl', 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const navigates = log.filter((e) => e.at >= mark && ['ui.navigate', 'command.forward'].includes(e.type)).map((e) => e.type);
const puts = log.filter((e) => e.type === 'put-onboarding' && e.at >= mark).map((e) => e.body);
const evidence = {
  capturedAt: new Date().toISOString(), port: PORT,
  timeline: { settingsGoneAfterMs: settingsGoneAt, tourShownAfterMs: tourAt, firstSeen: first },
  steps, afterFinishPresent: !!(after && after.title), putBodies: puts, commandsAfterClick: navigates, errors: errors.slice(0, 8),
};
fs.writeFileSync(`${OUT}/ab-capture-replay.json`, JSON.stringify(evidence, null, 2));
console.log(JSON.stringify({
  timeline: evidence.timeline && { settingsGoneAfterMs: settingsGoneAt, tourShownAfterMs: tourAt },
  steps: steps.map((s) => ({ key: s.key, count: s.count, ring: s.ring, target: s.target, ringHasSize: s.ringHasSize, targetInsideRing: s.targetInsideRing, bubbleInViewport: s.bubbleInViewport, settingsOpen: s.settingsOpen, mainLayoutBack: s.mainLayoutBack })),
  afterFinishPresent: evidence.afterFinishPresent, putBodies: puts, commandsAfterClick: navigates, errors: evidence.errors,
}, null, 1));
await browser.close();
