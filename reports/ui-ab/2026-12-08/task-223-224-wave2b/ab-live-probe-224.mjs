#!/usr/bin/env node
// 发版验证真机探针（task_224 收尾）：对**线上实例**（7723 ↔ 7724，真实后端）用全新浏览器上下文走一遍用户路径。
//  ① 开屏：品牌位从 disabled 变为可用时文案必须是「/ 返回全局」（首屏落 RTS 画布，S1）；读屏播报区开屏阶段必须保持为空（S2c）；
//  ② 点品牌位：文案变「/ 返回战场」、data-return-state=overview、aria-pressed=true，播报「已进入全局总览…」（S2b）；
//  ③ 再点一次：回「/ 返回全局」，播报「已返回 … 战场」（S2b + S2a 的 camera.exit-overview 通路）。
// 用法：OUT=<dir> node ab-live-probe-224.mjs http://127.0.0.1:7723
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');

const OUT = process.env.OUT;
const base = process.argv[2];
if (!OUT || !base) { console.error('usage: OUT=<dir> node ab-live-probe-224.mjs <live-url>'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const health = await (await fetch('http://127.0.0.1:7724/health')).json();

const read = () => {
  const brand = document.querySelector('[data-role="return-atlas"]');
  const announce = document.querySelector('[data-role="view-announce"]');
  let atlas = false;
  const deep = (node) => { for (const child of node.children ?? []) { if (child.tagName.toLowerCase() === 'strat-atlas-screen') atlas = true; if (child.shadowRoot) deep(child.shadowRoot); deep(child); } };
  deep(document.body);
  return {
    text: brand ? (brand.innerText ?? '').replace(/\s+/g, ' ').trim() : null,
    disabled: brand ? brand.disabled === true : null,
    state: brand ? brand.getAttribute('data-return-state') : null,
    pressed: brand ? brand.getAttribute('aria-pressed') : null,
    color: brand ? getComputedStyle(brand).color : null,
    announce: announce ? announce.textContent : null,
    announceRole: announce ? announce.getAttribute('role') : null,
    atlasPage: atlas,
    canvas: !!document.querySelector('canvas'),
  };
};

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
await page.addInitScript(() => {
  window.__brandTimeline = [];
  const t0 = performance.now();
  let last = null;
  const tick = () => {
    const brand = document.querySelector('[data-role="return-atlas"]');
    const announce = document.querySelector('[data-role="view-announce"]');
    const row = { at: Math.round(performance.now() - t0), text: brand ? (brand.innerText ?? '').replace(/\s+/g, ' ').trim() : null, disabled: brand ? brand.disabled === true : null, announce: announce ? announce.textContent : null };
    const key = JSON.stringify([row.text, row.disabled, row.announce]);
    if (key !== last) { window.__brandTimeline.push(row); last = key; }
    if (performance.now() - t0 < 15000) setTimeout(tick, 100);
  };
  setTimeout(tick, 0);
});
await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => document.querySelector('[data-role="return-atlas"]')?.disabled === false, null, { timeout: 90000 }).catch(() => undefined);
await sleep(12000);
const timeline = await page.evaluate(() => window.__brandTimeline);
const boot = await page.evaluate(read);
await page.screenshot({ path: `${OUT}/live-boot-1440x900.png` });
await page.locator('[data-role="return-atlas"]').first().click({ timeout: 8000 });
await sleep(3500);
const overview = await page.evaluate(read);
await page.screenshot({ path: `${OUT}/live-overview-1440x900.png` });
await page.locator('[data-role="return-atlas"]').first().click({ timeout: 8000 });
await sleep(3500);
const battlefield = await page.evaluate(read);
await page.screenshot({ path: `${OUT}/live-back-to-battlefield-1440x900.png` });
const checks = {
  healthCommitMatches: health.commit.startsWith(process.env.EXPECT_COMMIT ?? '91d6e94d'),
  bootIsBattlefield: boot.text === 'Stratix / 返回全局' && boot.disabled === false && boot.atlasPage === false && boot.canvas === true,
  bootAnnounceSilent: boot.announce === '' && timeline.every((row) => (row.announce ?? '') === ''),
  overviewAfterClick: overview.text === 'Stratix / 返回战场' && overview.state === 'overview' && overview.pressed === 'true',
  overviewAnnounced: /已进入全局总览，共 \d+ 个项目，\d+ 个活跃/.test(overview.announce ?? ''),
  backAfterSecondClick: battlefield.text === 'Stratix / 返回全局' && battlefield.state === 'battlefield' && battlefield.pressed === 'false',
  backAnnounced: /已返回 .+战场/.test(battlefield.announce ?? ''),
  noPageErrors: errors.length === 0,
};
const result = { capturedAt: new Date().toISOString(), live: base, health: { commit: health.commit, taskEngine: health.build?.taskEngine?.status }, timeline, boot, overview, battlefield, checks, pageErrors: errors };
fs.writeFileSync(`${OUT}/live-probe-224.json`, JSON.stringify(result, null, 1));
console.log(JSON.stringify({ commit: health.commit.slice(0, 8), checks, boot: boot.text, overview: overview.text, overviewAnnounce: overview.announce, back: battlefield.text, backAnnounce: battlefield.announce, timelineStates: timeline.length }, null, 1));
await browser.close();
if (Object.values(checks).every(Boolean)) process.exit(0);
process.exit(1);
