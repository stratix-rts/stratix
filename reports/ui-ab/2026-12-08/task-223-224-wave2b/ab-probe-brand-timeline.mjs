#!/usr/bin/env node
// M4 wave-2 探针：品牌位文案时间线（从页面加载起每 100ms 采样，记录每一次变化）。
// 目的：确认候选版在冷启动期间有没有「先闪成 / 返回战场、再回到 / 返回全局」的瞬态，以及读屏播报区在开屏阶段被写了什么。
// 用法：OUT=<dir> node ab-probe-brand-timeline.mjs a-master=<url> b-candidate=<url>
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');

const OUT = process.env.OUT;
const sides = Object.fromEntries(process.argv.slice(2).map((pair) => pair.split('=')));
if (!OUT || Object.keys(sides).length === 0) { console.error('usage: OUT=<dir> node ab-probe-brand-timeline.mjs a-master=<url> b-candidate=<url>'); process.exit(2); }
const WATCH_MS = Number(process.env.WATCH_MS ?? 20000);

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
const result = { capturedAt: new Date().toISOString(), watchMs: WATCH_MS, sides: {} };
for (const [name, base] of Object.entries(sides)) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await context.newPage();
  // 在任何应用脚本之前装采样器：只读 DOM，不改应用状态。
  await context.addInitScript((watchMs) => {
    window.__brandTimeline = [];
    const t0 = performance.now();
    const read = () => {
      const brand = document.querySelector('[data-role="return-atlas"]');
      const announce = document.querySelector('[data-role="view-announce"]');
      const b = brand ? brand.getBoundingClientRect() : null;
      return {
        text: brand ? (brand.innerText ?? '').replace(/\s+/g, ' ').trim() : null,
        state: brand ? brand.getAttribute('data-return-state') : null,
        disabled: brand ? brand.disabled === true : null,
        visible: b ? b.width > 0 && b.height > 0 : false,
        color: brand && b && b.width > 0 ? getComputedStyle(brand).color : null,
        announce: announce ? announce.textContent : null,
      };
    };
    let last = null;
    const tick = () => {
      const now = read();
      const key = JSON.stringify(now);
      if (key !== last) { window.__brandTimeline.push({ at: Math.round(performance.now() - t0), ...now }); last = key; }
      if (performance.now() - t0 < watchMs) setTimeout(tick, 100);
    };
    setTimeout(tick, 0);
  }, WATCH_MS);
  await page.goto(`${base}/?stratix-remote=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('[data-role="overflow"]') !== null, null, { timeout: 120000 });
  await page.waitForTimeout(WATCH_MS + 2500);
  const timeline = await page.evaluate(() => window.__brandTimeline);
  result.sides[name] = timeline;
  console.log(`[${name}] ${timeline.length} states:`);
  for (const row of timeline) console.log(`   +${String(row.at).padStart(6)}ms  brand="${row.text}" state=${row.state} disabled=${row.disabled} visible=${row.visible} color=${row.color} announce="${row.announce}"`);
  await context.close();
}
fs.writeFileSync(`${OUT}/ab-probe-brand-timeline.json`, JSON.stringify(result, null, 1));
await browser.close();
