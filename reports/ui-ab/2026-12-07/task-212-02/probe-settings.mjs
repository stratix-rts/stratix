#!/usr/bin/env node
// 调试探针：B（候选）在 640×900 下设置屏的几何 —— 为什么 rows 区域截不到。
import { createRequire } from 'node:module';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');
const [portArg, widthArg] = process.argv.slice(2);
const port = Number(portArg ?? 7732);
const width = Number(widthArg ?? 640);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HELPERS = `
window.__abDeep = (sel) => { const walk = (root) => { const el = root.querySelector(sel); if (el) return el; for (const e of root.querySelectorAll('*')) { if (e.shadowRoot) { const f = walk(e.shadowRoot); if (f) return f; } } return null; }; return walk(document); };`;
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
const context = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
await context.addInitScript(HELPERS);
await context.addInitScript(() => { try { localStorage.setItem('stratix.onboarding.tour.done', '1'); } catch {} });
const page = await context.newPage();
await page.goto(`http://127.0.0.1:${port}/?stratix-remote=1`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => document.querySelector('[data-role="overflow"]') !== null, null, { timeout: 120000 });
await sleep(2500);
await page.locator('[data-role="overflow"]').first().click();
await sleep(500);
await page.locator('[data-role="settings"]').first().click();
await page.waitForFunction(() => !!window.__abDeep('strat-settings-screen')?.shadowRoot?.querySelector('[data-role="body"]'), null, { timeout: 30000 });
await sleep(1200);
const facts = await page.evaluate(() => {
  const screen = window.__abDeep('strat-settings-screen');
  const root = screen.shadowRoot;
  const body = root.querySelector('[data-role="body"]');
  const rr = (r) => ({ left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) });
  const chain = [];
  let el = body;
  while (el && el !== document.documentElement) { chain.push({ tag: el.tagName.toLowerCase(), cls: String(el.className).slice(0, 40), rect: rr(el.getBoundingClientRect()), overflowY: getComputedStyle(el).overflowY, scrollH: el.scrollHeight, clientH: el.clientHeight, scrollTop: el.scrollTop }); el = el.parentElement ?? (el.getRootNode().host ?? null); }
  const rows = [...body.querySelectorAll('.row')].map((row) => ({ label: row.querySelector('.row-label')?.textContent?.trim(), rect: rr(row.getBoundingClientRect()) }));
  return { viewport: { w: window.innerWidth, h: window.innerHeight }, body: rr(body.getBoundingClientRect()), scrollW: body.scrollWidth, clientW: body.clientWidth, scrollH: body.scrollHeight, clientH: body.clientHeight, chain, rows };
});
console.log(JSON.stringify(facts, null, 1));
await page.screenshot({ path: `/tmp/ab21202/probe-${portArg}-${width}.png` });
await browser.close();
