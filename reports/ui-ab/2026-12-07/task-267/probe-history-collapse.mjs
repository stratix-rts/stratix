#!/usr/bin/env node
// 探针：展开旧卡片详情后，把看板滚动容器（div.hud-mission-slot）滚到卡片处，读卡片在视口里的位置。
import { createRequire } from 'node:module';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const H = Number(process.env.H ?? 900);
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
await context.addInitScript(() => {
  window.electronAPI = { env: { STRATIX_REMOTE: '1', STRATIX_WORLD_SYNC_URL: 'ws://127.0.0.1:7724/ws/world-sync' } };
  localStorage.setItem('stratix.onboarding.tour.done', '1');
});
const page = await context.newPage();
await page.goto('http://127.0.0.1:7723/?stratix-remote=1', { waitUntil: 'domcontentloaded', timeout: 90000 });
await sleep(2000);
const skip = async (sel) => { const el = page.locator(sel); if (await el.count()) await el.first().click({ timeout: 3000 }).catch(() => {}); };
for (const sel of ['strat-onboarding-screen [data-action="skip"]', 'strat-onboarding-tour [data-role="skip"]']) await skip(sel);
const boardReady = () => {
  const root = document.querySelector('strat-task-board')?.shadowRoot;
  return !!root && root.querySelectorAll('[data-role="column"]').length === 4 && root.querySelectorAll('details.card[data-task-card]').length > 0;
};
await page.waitForFunction(boardReady, null, { timeout: 120000 });
await sleep(3000);
await page.setViewportSize({ width: 1440, height: H });
await sleep(1200);
const ensureOpen = async (selector) => {
  const closed = page.locator(`strat-task-board ${selector}:not([open]) > summary`);
  const n = await closed.count();
  for (let i = 0; i < n; i += 1) { await closed.first().click({ timeout: 5000 }).catch(() => {}); await sleep(400); }
};
await ensureOpen('details.column[data-column="completed"]');
await ensureOpen('[data-role="completed-history"]');
const pick = 'task_1796382571303_1';
await page.evaluate((taskId) => {
  const root = document.querySelector('strat-task-board').shadowRoot;
  root.querySelector(`details.card[data-task-card="${taskId}"] summary`).click();
}, pick);
await sleep(2500);
const pos = (label) => page.evaluate((label) => {
  const root = document.querySelector('strat-task-board').shadowRoot;
  const card = root.querySelector(`details.card[data-task-card="${label.id}"]`);
  const slot = document.querySelector('strat-task-board').parentElement;
  const r = card.getBoundingClientRect();
  return { step: label.step, open: card.open, cardTop: Math.round(r.top), cardH: Math.round(r.height), slotScrollTop: slot.scrollTop, slotSH: slot.scrollHeight, slotCH: slot.clientHeight, slotTop: Math.round(slot.getBoundingClientRect().top), colOpen: root.querySelector('details.column[data-column="completed"]').open, histOpen: root.querySelector('[data-role="completed-history"]')?.open, vh: window.innerHeight };
}, { step: label, id: pick }).then((x) => console.log(JSON.stringify(x)));
await pos('before-scroll');
await page.evaluate((taskId) => {
  const root = document.querySelector('strat-task-board').shadowRoot;
  const card = root.querySelector(`details.card[data-task-card="${taskId}"]`);
  const slot = document.querySelector('strat-task-board').parentElement;
  slot.scrollTop = slot.scrollTop + card.getBoundingClientRect().top - slot.getBoundingClientRect().top - 8;
}, pick);
await sleep(300);
await pos('after-scroll-300ms');
await sleep(3000);
await pos('after-scroll-3300ms');
await sleep(5000);
await pos('after-scroll-8300ms');
await browser.close();
