/**
 * A/B 取证截图脚本（task_1797450530609_11 · 看板异常卡恢复动作审计与补齐）。
 *
 * 口径：
 *   · 同视口（1440×900）、同夹具（同一批 6 条任务信封 + 同一份世界状态，两版同源）；
 *   · 只换代码版本：「前」= HEAD 的 task-board.ts + task-board-catalog.ts 副本（只改 import 路径），
 *     「后」= 仓内当前实现；
 *   · 浏览器用系统 chromium（playwright 自带的浏览器本机没下载）。
 *
 * 拍三屏（UI-AB-REVIEW §2「逐屏截图」+ 本单要求的入口 / 异常卡详情 / 降级态）：
 *   before-entry.png / after-entry.png     异常阻断列整列（卡正面有没有「原因」）
 *   before-detail.png / after-detail.png   展开 failed 卡后的详情（原因段 + 恢复动作）
 *   before-degraded.png / after-degraded.png  降级态卡详情（一个恢复动作都没有时如实说明）
 *
 * 用法：node reports/ui-ab/2026-12-17-recovery/capture.mjs
 */
import { spawn } from 'child_process';
import { mkdirSync, copyFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';
import { chromium } from '@playwright/test';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const outDir = resolve(here);
const tmpDir = '/tmp/ab-board-recovery';
const PORT = 7733;
const BASE = `http://127.0.0.1:${PORT}/reports/ui-ab/2026-12-17-recovery/evidence.html`;
const VIEWPORT = { width: 1440, height: 900 };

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
  await sleep(250);
}

/** 展开一张卡（点它的 summary ⇒ 走看板自己的详情加载路径）。 */
async function expandCard(page, taskId) {
  await page.evaluate((id) => {
    const board = document.querySelector('strat-task-board');
    const card = board?.shadowRoot?.querySelector(`[data-task-card="${id}"]`);
    if (!card) throw new Error(`卡片不存在: ${id}`);
    card.querySelector('summary')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  }, taskId);
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await sleep(150);
    const ready = await page.evaluate((id) => {
      const board = document.querySelector('strat-task-board');
      return Boolean(board?.shadowRoot?.querySelector(`[data-task-card="${id}"] [data-role="detail"]`));
    }, taskId);
    if (ready) return;
  }
  throw new Error(`卡片详情没加载出来: ${taskId}`);
}

/** 拍一个元素（playwright 的 CSS 引擎会穿透 open shadow root）。 */
async function shotElement(page, selector, file) {
  const locator = page.locator(selector);
  await locator.scrollIntoViewIfNeeded();
  await sleep(150);
  await locator.screenshot({ path: `${tmpDir}/${file}` });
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

    for (const variant of ['before', 'after']) {
      const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(String(error)));
      await page.goto(`${BASE}?variant=${variant}`, { waitUntil: 'networkidle' });
      await page.waitForFunction(() => globalThis.__abReady === true, null, { timeout: 15000 });
      await sleep(600);
      await openAllColumns(page);

      // 入口屏：异常阻断列整列。
      await shotElement(page, 'details.column[data-column="failed"]', `${variant}-entry.png`);

      // 异常卡详情：failed 卡展开。
      await expandCard(page, 't_failed_neo_alpha');
      await shotElement(page, '[data-task-card="t_failed_neo_alpha"]', `${variant}-detail.png`);

      // 降级态：既没有现场也没有原始指令的 failed 卡展开。
      await expandCard(page, 't_failed_degraded');
      await shotElement(page, '[data-task-card="t_failed_degraded"]', `${variant}-degraded.png`);

      // 第四屏：cancelled 卡的详情（异常阻断列里它以前一个恢复动作都没有）。
      await expandCard(page, 't_cancelled_pick_beta');
      await shotElement(page, '[data-task-card="t_cancelled_pick_beta"]', `${variant}-cancelled.png`);

      // 取证自检：把两版各自声称的事实读出来，落到证据里（不靠肉眼猜）。
      const facts = await page.evaluate(() => {
        const root = document.querySelector('strat-task-board')?.shadowRoot;
        const front = root?.querySelector('[data-task-card="t_failed_neo_alpha"] [data-role="reason"]');
        const degraded = root?.querySelector('[data-task-card="t_failed_degraded"]');
        return {
          frontReason: front?.textContent ?? null,
          hasReasonSection: Boolean(root?.querySelector('[data-role="reason-text"]')),
          cancelledHasReassign: Boolean(root?.querySelector('[data-task-card="t_cancelled_pick_beta"] [data-action="reassign"]')),
          degradedNoRecovery: degraded?.querySelector('[data-role="no-recovery"]')?.textContent ?? null,
        };
      });
      shots.push({ variant, errors, facts });
      await context.close();
    }

    for (const shot of shots) {
      if (shot.errors.length > 0) {
        throw new Error(`${shot.variant} 有页面错误:\n${shot.errors.join('\n')}`);
      }
    }
    console.log(JSON.stringify(shots, null, 2));
  } finally {
    await browser?.close();
    vite.kill('SIGTERM');
  }

  // 截图先落在 /tmp（写进 reports/ 会触发 dev server 整页 reload），收工后再拷回来。
  const files = [
    'before-entry.png', 'after-entry.png',
    'before-detail.png', 'after-detail.png',
    'before-degraded.png', 'after-degraded.png',
    'before-cancelled.png', 'after-cancelled.png',
  ];
  for (const file of files) copyFileSync(`${tmpDir}/${file}`, resolve(outDir, file));
  console.log('截图完成：', files.join(', '));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
