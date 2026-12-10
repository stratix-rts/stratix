#!/usr/bin/env node
/**
 * 小地图 A/B · 重绘预算探针（2026-12-08）
 *
 * why 单独探针：小地图跟着 state 通道广播刷新（广播很频繁）。合同要回答
 *   「动效预算有没有回退」—— 关键不是「画了多少次」而是「**状态没变时会不会反复重画**」。
 *   组件用 `sameMinimapScene` 做重绘闸门（内容没变不重绘）。
 *
 * 探针：页面加载后静置 N 秒，采样 `strat-minimap.drawCount`；
 *   静置期间**不改任何状态** ⇒ 画布内容不变 ⇒ 候选版重绘数应当停住（闸门生效）。
 *
 * 用法：node ab-perf.mjs <out-dir> a=<url> b=<url>
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';

const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');

const OUT = process.argv[2];
const sides = Object.fromEntries(process.argv.slice(3).map((pair) => pair.split('=')));
if (!OUT || Object.keys(sides).length === 0) {
  console.error('usage: node ab-perf.mjs <out-dir> a=<url> b=<url>');
  process.exit(2);
}
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const READ = () => {
  const m = document.querySelector('strat-minimap');
  return { drawCount: m?.drawCount ?? null, unitCount: m?.unitCount ?? null };
};

const browser = await chromium.launch({
  executablePath: '/usr/bin/chromium',
  headless: true,
  args: ['--no-sandbox'],
});
const report = { capturedAt: new Date().toISOString(), sides: {} };

for (const [name, base] of Object.entries(sides)) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('strat-minimap') !== null, null, {
    timeout: 120000,
  });
  await sleep(9000);
  const t0 = await page.evaluate(READ);
  // 静置 10 秒：期间什么都不做（无状态变化）
  await sleep(10000);
  const t1 = await page.evaluate(READ);
  report.sides[name] = { atLoad: t0, after10sIdle: t1, idleRedraws: (t1.drawCount ?? 0) - (t0.drawCount ?? 0) };
  console.log(
    `[${name}] 加载后 drawCount=${t0.drawCount}（unit=${t0.unitCount}） → 静置 10s 后 drawCount=${t1.drawCount} ` +
      `⇒ 静置期间重绘 ${report.sides[name].idleRedraws} 次`
  );
  await context.close();
}

await browser.close();
fs.writeFileSync(`${OUT}/ab-perf.json`, JSON.stringify(report, null, 2));
console.log(`重绘预算探针完成：${OUT}`);
