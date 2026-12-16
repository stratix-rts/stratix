// A/B 取证：真实浏览器截图（A 侧看板 / B 侧泳道），同一份夹具数据、同一视口。
//
// 用法：node reports/ui-ab/2026-12-16-swimlane/capture.mjs
// 前置：本 worktree 起独立 vite —— node reports/ui-ab/2026-12-16-swimlane/vite.swimlane.mjs
//   （端口 7746，可用 SWIMLANE_AB_PORT 改）
//
// why 等标记而不是等固定毫秒：等 body[data-*-ready] ⇒ 截图不靠猜时间。

import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(HERE, 'capture');
const BASE = `http://127.0.0.1:${process.env.SWIMLANE_AB_PORT || 7746}/reports/ui-ab/2026-12-16-swimlane`;
const VIEWPORT = { width: 1440, height: 900 };

mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({
  executablePath: '/usr/bin/chromium',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

const shots = [
  { file: 'a-board.png', url: `${BASE}/evidence-board.html`, ready: '[data-board-ready="1"]' },
  { file: 'b-swimlane.png', url: `${BASE}/evidence-swimlane.html`, ready: '[data-swimlane-ready="1"]' },
];

for (const shot of shots) {
  const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('requestfailed', (request) => errors.push(`requestfailed ${request.url()}`));
  page.on('response', (response) => {
    if (response.status() >= 400) errors.push(`http ${response.status()} ${response.url()}`);
  });
  await page.goto(shot.url, { waitUntil: 'load' });
  // 等标记**出现**（不要求可见 —— body 无内容时 playwright 判它 hidden）。
  await page.waitForFunction((sel) => document.querySelector(sel) !== null, shot.ready, { timeout: 15000 });
  // 让一帧渲染落定（阴影/字体），再拍。
  await page.waitForTimeout(400);
  await page.screenshot({ path: resolve(OUT, shot.file) });
  console.log(`${shot.file} <- ${shot.url} errors=${JSON.stringify(errors)}`);
  await page.close();
}

await browser.close();
console.log(`captures -> ${OUT}`);
