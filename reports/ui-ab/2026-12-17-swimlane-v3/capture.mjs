// A/B 取证：真实浏览器截图（基线侧泳道 / 候选侧泳道），同一份夹具数据、同一视口。
//
// 用法：node reports/ui-ab/2026-12-17-swimlane-v3/capture.mjs <标签> <页面>
//   标签：before / after（决定文件名 `<标签>-<页面>.png`）
//   页面：baseline（第一刀实现，源码副本在 baseline/） / swimlane（仓内当前实现） / board（任务看板）
// 例：node capture.mjs before baseline && node capture.mjs after swimlane
// 前置：本 worktree 起独立 vite —— npx vite --config reports/ui-ab/2026-12-17-swimlane-v3/vite.swimlane.mjs
//   （端口 7758，可用 SWIMLANE_AB_PORT 改）
//
// why 等标记而不是等固定毫秒：等 body[data-*-ready] ⇒ 截图不靠猜时间。

import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(HERE, 'capture');
const BASE = `http://127.0.0.1:${process.env.SWIMLANE_AB_PORT || 7758}/reports/ui-ab/2026-12-17-swimlane-v3`;
// 视口：1440×1300（第三刀比二刀多一行列头 ⇒ 内容更高；两侧同视口，别名截断候选侧）。
const VIEWPORT = { width: 1440, height: 1300 };
/** 前后两轮只换文件名（代码版本由页面决定）⇒ 拼图能一一对上。 */
const LABEL = (process.argv[2] || 'before').replace(/[^a-z0-9_-]/gi, '');
const PAGE = (process.argv[3] || 'swimlane').replace(/[^a-z0-9_-]/gi, '');

const PAGES = {
  baseline: { url: `${BASE}/evidence-baseline.html`, ready: '[data-swimlane-ready="1"]' },
  swimlane: { url: `${BASE}/evidence-swimlane.html`, ready: '[data-swimlane-ready="1"]' },
  board: { url: `${BASE}/evidence-board.html`, ready: '[data-board-ready="1"]' },
  empty: { url: `${BASE}/evidence-empty.html`, ready: '[data-swimlane-ready="1"]' },
  expanded: { url: `${BASE}/evidence-expanded.html`, ready: '[data-swimlane-ready="1"]' },
};

mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({
  executablePath: '/usr/bin/chromium',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

const target = PAGES[PAGE];
if (!target) throw new Error(`未知页面：${PAGE}（可用：${Object.keys(PAGES).join(' / ')}）`);

{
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
  await page.goto(target.url, { waitUntil: 'load' });
  // 等标记**出现**（不要求可见 —— body 无内容时 playwright 判它 hidden）。
  await page.waitForFunction((sel) => document.querySelector(sel) !== null, target.ready, { timeout: 15000 });
  // 让一帧渲染落定（阴影/字体），再拍。
  await page.waitForTimeout(400);
  const file = `${LABEL}-${PAGE}.png`;
  await page.screenshot({ path: resolve(OUT, file) });
  console.log(`${file} <- ${target.url} errors=${JSON.stringify(errors)}`);
  await page.close();
}

await browser.close();
console.log(`captures -> ${OUT}`);
