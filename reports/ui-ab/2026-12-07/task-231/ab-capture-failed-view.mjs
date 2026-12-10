#!/usr/bin/env node
// task_231 A/B 补充镜头：把看板槽位滚到「异常阻断」列的列头处，截槽位在 1440×900 视口内的可见区
//（用户滚到这一列时真实看到的东西），两版同一滚动位置。另对 B 的第一张异常卡片做 2 倍元素截图
//（小元素，可靠；A 的同类卡片高达数千像素，整元素截图不可信，不截）。
// 用法：OUT=<dir> [SIDES=a-master:7731,b-candidate:7732] node ab-capture-failed-view.mjs
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');
const OUT = process.env.OUT;
fs.mkdirSync(OUT, { recursive: true });
const SIDES = (process.env.SIDES ?? 'a-master:7731,b-candidate:7732').split(',').map((s) => {
  const [label, port] = s.split(':');
  return { label, port: Number(port) };
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ready = () => {
  const root = document.querySelector('strat-task-board')?.shadowRoot;
  return !!root && root.querySelectorAll('[data-role="column"]').length === 4 && !root.querySelector('[data-role="loading"], [data-role="error"]');
};
for (const side of SIDES) {
  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  await context.addInitScript(() => { try { localStorage.setItem('stratix.onboarding.tour.done', '1'); } catch { /* 隐私模式 */ } });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${side.port}/?stratix-remote=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(ready, null, { timeout: 120000 });
  await sleep(3500);
  const isOpen = await page.evaluate(() => document.querySelector('strat-task-board').shadowRoot.querySelector('details.column[data-column="failed"]').open);
  if (!isOpen) { await page.locator('strat-task-board details.column[data-column="failed"] > summary').first().click(); await sleep(600); }
  const facts = await page.evaluate(() => {
    const board = document.querySelector('strat-task-board');
    const root = board.shadowRoot;
    const host = board.parentElement;
    const col = root.querySelector('details.column[data-column="failed"]');
    const top = col.getBoundingClientRect().top - host.getBoundingClientRect().top + host.scrollTop;
    host.scrollTop = Math.max(0, top - 2);
    const first = col.querySelector('details.card[data-task-card]');
    const r = first.getBoundingClientRect();
    const pr = root.querySelector('.panel').getBoundingClientRect();
    const cs = getComputedStyle(root.querySelector('.panel'));
    const text = (first.querySelector('[data-role="card-front"]')?.textContent ?? '').replace(/\s+/g, ' ').trim();
    return {
      scrolledTo: Math.round(host.scrollTop), hostScrollTop: Math.round(host.scrollTop),
      firstFailed: { id: first.getAttribute('data-task-card'), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), panelContentRight: Math.round(pr.right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth)), frontChars: Array.from(text).length },
      columnScrollW: col.scrollWidth, columnClientW: col.clientWidth,
    };
  });
  await sleep(400);
  const clip = await page.evaluate(() => {
    const r = document.querySelector('strat-task-board').parentElement.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.max(0, Math.round(Math.min(r.bottom, innerHeight) - r.top)) };
  });
  const file = `${side.label}-board-failed-scrolled-slot-1440x900.png`;
  await page.screenshot({ path: `${OUT}/${file}`, clip });
  let card2x = null;
  if (facts.firstFailed.h < 600) {
    card2x = `${side.label}-first-failed-card-x2.png`;
    // 2 倍元素截图：另开一个 DPR=2 的页面，滚到同一位置后只截这张卡。
    const context2 = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
    await context2.addInitScript(() => { try { localStorage.setItem('stratix.onboarding.tour.done', '1'); } catch { /* 隐私模式 */ } });
    const page2 = await context2.newPage();
    await page2.goto(`http://127.0.0.1:${side.port}/?stratix-remote=1`, { waitUntil: 'domcontentloaded' });
    await page2.waitForFunction(ready, null, { timeout: 120000 });
    await sleep(3000);
    const open2 = await page2.evaluate(() => document.querySelector('strat-task-board').shadowRoot.querySelector('details.column[data-column="failed"]').open);
    if (!open2) { await page2.locator('strat-task-board details.column[data-column="failed"] > summary').first().click(); await sleep(500); }
    await page2.locator('strat-task-board details.column[data-column="failed"] details.card[data-task-card]').first().scrollIntoViewIfNeeded();
    await sleep(300);
    await page2.locator('strat-task-board details.column[data-column="failed"] details.card[data-task-card]').first().screenshot({ path: `${OUT}/${card2x}` });
    await context2.close();
  }
  console.log(JSON.stringify({ label: side.label, file, card2x, ...facts }));
  await browser.close();
}
