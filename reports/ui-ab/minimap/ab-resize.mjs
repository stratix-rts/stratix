#!/usr/bin/env node
/**
 * 小地图 A/B · 视口跟随探针（2026-12-08）
 *
 * why 要单独探针：基线版的视口矩形只在 `camera.moved` 事件里算一次，而
 *   `CameraController.syncViewport()` **位姿没变就不发 camera.moved** ⇒ 容器改尺寸时
 *   基线小地图的视野框还是旧尺寸（旧框留在旧比例上）。
 *   候选版记住位姿 + 监听 resize/ResizeObserver 重算 ⇒ 框跟容器走。
 *
 * 探针步骤：同一页面先把窗口改成 1440×900，记一次小地图视口矩形；再改成 1000×700，
 *   等一拍，再记一次。判定：**第二次的宽高比应当等于新容器宽高比**，而不是旧比。
 *
 * 用法：node ab-resize.mjs <out-dir> a=<url> b=<url>
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';

const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');

const OUT = process.argv[2];
const sides = Object.fromEntries(process.argv.slice(3).map((pair) => pair.split('=')));
if (!OUT || Object.keys(sides).length === 0) {
  console.error('usage: node ab-resize.mjs <out-dir> a=<url> b=<url>');
  process.exit(2);
}
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 视口框读数（世界坐标）+ 战场容器实际尺寸（像素）。 */
const READ = () => {
  const minimap = document.querySelector('strat-minimap');
  const c = document.querySelector('#battlefield canvas');
  const r = c?.getBoundingClientRect();
  return {
    minimapViewport: minimap?.viewport ?? null,
    battlefield: r ? [Math.round(r.width), Math.round(r.height)] : null,
  };
};

const browser = await chromium.launch({
  executablePath: '/usr/bin/chromium',
  headless: true,
  args: ['--no-sandbox'],
});
const report = { capturedAt: new Date().toISOString(), steps: {}, sides: {} };

for (const [name, base] of Object.entries(sides)) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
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
  await page.setViewportSize({ width: 1000, height: 700 });
  await sleep(2500);
  const after = await page.evaluate(READ);

  report.sides[name] = { before, after, pageErrors: errors.slice(0, 5) };

  const ratio = (v) => (v ? +(v.width / v.height).toFixed(4) : null);
  const fieldRatio = (s) => (s ? +(s[0] / s[1]).toFixed(4) : null);
  console.log(
    `[${name}] 容器 ${JSON.stringify(before.battlefield)}→${JSON.stringify(after.battlefield)} ` +
      `视口框 ${JSON.stringify(before.minimapViewport)}→${JSON.stringify(after.minimapViewport)} ` +
      `框宽高比 ${ratio(before.minimapViewport)}→${ratio(after.minimapViewport)} ` +
      `容器宽高比 ${fieldRatio(before.battlefield)}→${fieldRatio(after.battlefield)}`
  );

  // 留存 resize 之后的整屏与小地图特写（评审看的是图，不是读数）
  await page.screenshot({ path: `${OUT}/${name}-after-resize-full.png` });
  await page.locator('strat-minimap').screenshot({ path: `${OUT}/${name}-after-resize-minimap.png` });

  await context.close();
}

await browser.close();
fs.writeFileSync(`${OUT}/ab-resize.json`, JSON.stringify(report, null, 2));
console.log(`resize 探针完成：${OUT}`);
