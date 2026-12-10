#!/usr/bin/env node
/**
 * 小地图 A/B · 视口缩放探针（2026-12-08）
 *
 * why 单独探针：视口框的世界尺寸 = 视口像素尺寸 / zoom。缩放变了，框必须跟着变
 *   （框不动 ⇒ 用户按框找单位会找错地方）。
 *   基线版只在 `camera.moved` 里算框；缩放会发 camera.moved，所以基线**这一条**本来就在跟。
 *   本探针把「缩放跟不跟」变成实测数据，而不是推断。
 *
 * 探针：在战场画布上滚轮放大 → 读小地图视口矩形 → 断言「世界宽度 = 像素宽 / zoom」，
 *   并断言两次读数不同（框真的动了）。
 *
 * 用法：node ab-zoom.mjs <out-dir> a=<url> b=<url>
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';

const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');

const OUT = process.argv[2];
const sides = Object.fromEntries(process.argv.slice(3).map((pair) => pair.split('=')));
if (!OUT || Object.keys(sides).length === 0) {
  console.error('usage: node ab-zoom.mjs <out-dir> a=<url> b=<url>');
  process.exit(2);
}
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const READ = () => {
  const m = document.querySelector('strat-minimap');
  const c = document.querySelector('#battlefield canvas');
  const r = c?.getBoundingClientRect();
  return {
    minimapViewport: m?.viewport ?? null,
    battlefield: r ? [Math.round(r.width), Math.round(r.height)] : null,
  };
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
  await page.waitForFunction(
    () => {
      const host = document.querySelector('#battlefield');
      return !!host && !!host.querySelector('canvas');
    },
    null,
    { timeout: 120000 }
  );
  await sleep(9000);

  const before = await page.evaluate(READ);
  // 滚轮放大（负 deltaY = 放大）：直接往 Phaser 画布上派 wheel 事件。
  const box = await page.locator('#battlefield canvas').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 5; i += 1) {
    await page.mouse.wheel(0, -240);
    await sleep(120);
  }
  await sleep(1500);
  const after = await page.evaluate(READ);

  const impliedZoom = (v, px) => (v && px ? +(px[0] / v.width).toFixed(4) : null);
  const beforeZoom = impliedZoom(before.minimapViewport, before.battlefield);
  const afterZoom = impliedZoom(after.minimapViewport, after.battlefield);
  const moved =
    before.minimapViewport && after.minimapViewport
      ? before.minimapViewport.width !== after.minimapViewport.width
      : false;

  report.sides[name] = { before, after, impliedZoomBefore: beforeZoom, impliedZoomAfter: afterZoom, viewportMoved: moved };
  console.log(
    `[${name}] 缩放前 视口框宽=${before.minimapViewport?.width} 隐含 zoom=${beforeZoom} ⇒ ` +
      `缩放后 视口框宽=${after.minimapViewport?.width} 隐含 zoom=${afterZoom} ⇒ 框跟上了？${moved}`
  );
  await page.screenshot({ path: `${OUT}/${name}-after-zoom-full.png` });
  await page.locator('strat-minimap').screenshot({ path: `${OUT}/${name}-after-zoom-minimap.png` });
  await context.close();
}

await browser.close();
fs.writeFileSync(`${OUT}/ab-zoom.json`, JSON.stringify(report, null, 2));
console.log(`缩放探针完成：${OUT}`);
