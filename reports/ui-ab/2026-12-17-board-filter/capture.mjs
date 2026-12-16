/**
 * A/B 取证截图脚本（mission_1797448002675_3 · 任务看板筛选 chips）。
 *
 * 口径：
 *   · 同视口（1440×900）、同夹具（同一批 14 条任务信封 + 同一份世界状态，两版同源）；
 *   · 只换代码版本：「前」= HEAD 的 task-board.ts 副本（只改 import 路径），
 *     「后」= 仓内当前实现；
 *   · 浏览器用系统 chromium（playwright 自带的浏览器本机没下载）。
 *
 * 拍四张：
 *   before-board.png    基线整屏（14 条全看，没有筛选条）
 *   before-filterbar.png 基线顶部（头栏一行 —— 头栏下什么都没有）
 *   after-filterbar.png 候选顶部（头栏下多了筛选条：项目 / Agent / 状态三维 chips）
 *   after-filtered.png  候选筛选中（点「Alpha 工作区」⇒ 7 条）
 *   after-empty.png     候选空态（三维交集筛空 ⇒ 诚实空态文案）
 *
 * 用法：node reports/ui-ab/2026-12-17-board-filter/capture.mjs
 */
import { spawn } from 'child_process';
import { mkdirSync, copyFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';
import { chromium } from '@playwright/test';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const outDir = resolve(here);
const tmpDir = '/tmp/ab-board-filter';
const PORT = 7732;
const BASE = `http://127.0.0.1:${PORT}/reports/ui-ab/2026-12-17-board-filter/evidence.html`;
const VIEWPORT = { width: 1440, height: 900 };
/** 顶部裁剪区（头栏 + 筛选条 + 计数行）：取证页左栏 340px + 12px 内边距 ⇒ 看板从 x=352 起。 */
const TOP_CLIP = { x: 352, y: 12, width: 1076, height: 150 };

mkdirSync(tmpDir, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForPort(url, timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) return true;
    } catch { /* 还没起来 */ }
    await sleep(400);
  }
  throw new Error(`vite dev server 没在 ${timeoutMs}ms 内就绪: ${url}`);
}

/** 把四列都展开（两版同一交互路径）。 */
async function openAllColumns(page) {
  await page.evaluate(() => {
    const board = document.querySelector('strat-task-board');
    const root = board?.shadowRoot;
    if (!root) return;
    for (const column of root.querySelectorAll('details.column')) column.open = true;
  });
  await sleep(200);
}

/** 点一枚筛选 chip（维度 + 取值）。 */
async function clickChip(page, dimension, value) {
  await page.evaluate(({ dimension, value }) => {
    const board = document.querySelector('strat-task-board');
    const chip = board?.shadowRoot?.querySelector(
      `[data-action="filter-chip"][data-dimension="${dimension}"][data-value="${value}"]`,
    );
    if (!chip) throw new Error(`chip 不存在: ${dimension}=${value}`);
    chip.click();
  }, { dimension, value });
  await sleep(250);
}

/** 当前画出来的任务 id 数量（用来核对筛选真的生效了）。 */
async function visibleCount(page) {
  return page.evaluate(() => document.querySelector('strat-task-board')
    ?.shadowRoot?.querySelectorAll('[data-task-card]').length ?? 0);
}

async function main() {
  const vite = spawn('npx', ['vite', '--config', resolve(here, 'vite.ab.mjs')], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let viteLog = '';
  vite.stdout.on('data', (chunk) => { viteLog += String(chunk); });
  vite.stderr.on('data', (chunk) => { viteLog += String(chunk); });

  let browser;
  const shots = [];
  try {
    await waitForPort(BASE);
    browser = await chromium.launch({
      executablePath: '/usr/bin/chromium',
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });

    // ---- A · 基线（HEAD 的 task-board 副本）：整屏 + 顶部 ----
    {
      const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(String(error)));
      await page.goto(`${BASE}?variant=before`, { waitUntil: 'networkidle' });
      await page.waitForFunction(() => globalThis.__abReady === true, null, { timeout: 15000 });
      await sleep(600);
      await openAllColumns(page);
      await page.screenshot({ path: `${tmpDir}/before-board.png` });
      await page.screenshot({ path: `${tmpDir}/before-filterbar.png`, clip: TOP_CLIP });
      const visible = await visibleCount(page);
      shots.push({ name: 'before-board.png', errors, visible });
      await context.close();
    }

    // ---- B · 候选（当前实现）：顶部（筛选条）→ 筛选中 → 空态 ----
    {
      const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(String(error)));
      await page.goto(`${BASE}?variant=after`, { waitUntil: 'networkidle' });
      await page.waitForFunction(() => globalThis.__abReady === true, null, { timeout: 15000 });
      await sleep(600);
      await openAllColumns(page);
      await page.screenshot({ path: `${tmpDir}/after-filterbar.png`, clip: TOP_CLIP });

      // 筛选中：点「Alpha 工作区」。
      await clickChip(page, 'project', 'Alpha 工作区');
      await openAllColumns(page);
      await page.screenshot({ path: `${tmpDir}/after-filtered.png` });
      const filtered = await visibleCount(page);

      // 空态：Beta 工作区 × 衡宇 × 已完成 ⇒ 交集为空。
      await page.goto(`${BASE}?variant=after`, { waitUntil: 'networkidle' });
      await page.waitForFunction(() => globalThis.__abReady === true, null, { timeout: 15000 });
      await sleep(600);
      await openAllColumns(page);
      await clickChip(page, 'project', 'Beta 工作区');
      await clickChip(page, 'agent', '衡宇');
      await clickChip(page, 'status', 'completed');
      await openAllColumns(page);
      await page.screenshot({ path: `${tmpDir}/after-empty.png` });
      const empty = await page.evaluate(() => document.querySelector('strat-task-board')
        ?.shadowRoot?.querySelector('[data-role="filter-empty"]')?.textContent ?? '');

      shots.push({ name: 'after-*.png', errors, filtered, empty });
      await context.close();
    }

    for (const shot of shots) {
      if (shot.errors.length > 0) {
        throw new Error(`${shot.name} 有页面错误:\n${shot.errors.join('\n')}`);
      }
    }
    console.log('基线可见卡片数:', shots[0].visible);
    console.log('筛选后可见卡片数:', shots[1].filtered);
    console.log('空态文案:', shots[1].empty);
  } finally {
    await browser?.close();
    vite.kill('SIGTERM');
  }

  // 截图先落在 /tmp（写进 reports/ 会触发 dev server 整页 reload），收工后再拷回来。
  const files = [
    'before-board.png', 'before-filterbar.png',
    'after-filterbar.png', 'after-filtered.png', 'after-empty.png',
  ];
  for (const file of files) copyFileSync(`${tmpDir}/${file}`, resolve(outDir, file));
  console.log('截图完成：', files.join(', '));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
