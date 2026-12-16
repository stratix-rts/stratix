/**
 * A/B 取证截图脚本（mission_1797444818877_8 · 一句话建队向导 UI）。
 *
 * 口径：
 *   · 同视口（1440×900）、同夹具（假看板读口 + 假世界状态，两版同源）；
 *   · 只换代码版本：「前」= HEAD 的 task-board.ts 副本（只改 import 路径），
 *     「后」= 仓内当前实现；
 *   · 浏览器用系统 chromium（playwright 自带的浏览器本机没下载）。
 *
 * 用法：node reports/ui-ab/2026-12-17-team-wizard/capture.mjs
 */
import { spawn } from 'child_process';
import { mkdirSync, copyFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';
import { chromium } from '@playwright/test';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const outDir = resolve(here);
const tmpDir = '/tmp/ab-team-wizard';
const PORT = 7731;
const BASE = `http://127.0.0.1:${PORT}/reports/ui-ab/2026-12-17-team-wizard/evidence.html`;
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

async function main() {
  const vite = spawn('npx', ['vite', '--config', resolve(here, 'vite.ab.mjs')], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let viteLog = '';
  vite.stdout.on('data', (chunk) => { viteLog += String(chunk); });
  vite.stderr.on('data', (chunk) => { viteLog += String(chunk); });

  let browser;
  try {
    await waitForPort(BASE);
    browser = await chromium.launch({
      executablePath: '/usr/bin/chromium',
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });

    const shots = [];

    // ---- A · 基线（HEAD 的 task-board 副本）----
    {
      const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(String(error)));
      await page.goto(`${BASE}?variant=before`, { waitUntil: 'networkidle' });
      await page.waitForFunction(() => globalThis.__abReady === true, null, { timeout: 15000 });
      await sleep(600);
      const header = await page.locator('#board-host').boundingBox();
      await page.screenshot({ path: `${tmpDir}/before-board.png` });
      await page.screenshot({
        path: `${tmpDir}/before-header.png`,
        clip: { x: 350, y: 12, width: 1085, height: 44 },
      });
      shots.push({ name: 'before-board.png', errors, header });
      await context.close();
    }

    // ---- B · 候选（当前实现）：先拍头栏（多了『建队』入口），再拍向导屏 ----
    {
      const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(String(error)));
      await page.goto(`${BASE}?variant=after`, { waitUntil: 'networkidle' });
      await page.waitForFunction(() => globalThis.__abReady === true, null, { timeout: 15000 });
      await sleep(600);
      await page.screenshot({ path: `${tmpDir}/after-board.png` });
      await page.screenshot({
        path: `${tmpDir}/after-header.png`,
        clip: { x: 350, y: 12, width: 1085, height: 44 },
      });

      // 点『建队』→ 写一句人话 → 生成预览（预览零写）。
      await page.evaluate(() => {
        const board = document.querySelector('strat-task-board');
        const entry = board?.shadowRoot?.querySelector('button[data-action="team-wizard"]');
        entry?.click();
      });
      await sleep(400);
      await page.evaluate(() => {
        const wizard = document.querySelector('strat-team-wizard');
        const input = wizard?.shadowRoot?.querySelector('[data-role="team-wizard-goal"]');
        if (input) {
          input.value = '做完自己改到通过';
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
      });
      await sleep(200);
      await page.evaluate(() => {
        const wizard = document.querySelector('strat-team-wizard');
        wizard?.shadowRoot?.querySelector('[data-action="team-wizard-preview"]')?.click();
      });
      await page.waitForFunction(() => {
        const wizard = document.querySelector('strat-team-wizard');
        return Boolean(wizard?.shadowRoot?.querySelector('[data-role="team-wizard-preview"]'));
      }, null, { timeout: 15000 });
      await sleep(400);
      await page.screenshot({ path: `${tmpDir}/after-wizard.png` });

      shots.push({ name: 'after-board.png', errors });
      await context.close();
    }

    // ---- B-2 · 候选：失败态（歧义兜底，message + suggestion 原样透出）----
    {
      const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(String(error)));
      await page.goto(`${BASE}?variant=after&case=fallback`, { waitUntil: 'networkidle' });
      await page.waitForFunction(() => globalThis.__abReady === true, null, { timeout: 15000 });
      await sleep(400);
      await page.evaluate(() => {
        const board = document.querySelector('strat-task-board');
        board?.shadowRoot?.querySelector('button[data-action="team-wizard"]')?.click();
      });
      await sleep(400);
      await page.evaluate(() => {
        const wizard = document.querySelector('strat-team-wizard');
        const input = wizard?.shadowRoot?.querySelector('[data-role="team-wizard-goal"]');
        if (input) {
          input.value = '按步骤来也要几件事一起干';
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
      });
      await sleep(200);
      await page.evaluate(() => {
        const wizard = document.querySelector('strat-team-wizard');
        wizard?.shadowRoot?.querySelector('[data-action="team-wizard-preview"]')?.click();
      });
      await page.waitForFunction(() => {
        const wizard = document.querySelector('strat-team-wizard');
        return Boolean(wizard?.shadowRoot?.querySelector('[data-role="team-wizard-error"]'));
      }, null, { timeout: 15000 });
      await sleep(300);
      await page.screenshot({ path: `${tmpDir}/after-wizard-fallback.png` });
      shots.push({ name: 'after-wizard-fallback.png', errors });
      await context.close();
    }

    for (const shot of shots) {
      if (shot.errors.length > 0) {
        throw new Error(`${shot.name} 有页面错误:\n${shot.errors.join('\n')}`);
      }
    }
  } finally {
    await browser?.close();
    vite.kill('SIGTERM');
  }

  // 截图先落在 /tmp（写进 reports/ 会触发 dev server 整页 reload），收工后再拷回来。
  for (const file of [
    'before-board.png', 'before-header.png',
    'after-board.png', 'after-header.png', 'after-wizard.png', 'after-wizard-fallback.png',
  ]) {
    copyFileSync(`${tmpDir}/${file}`, resolve(outDir, file));
  }
  console.log('截图完成：', ['before-board.png', 'before-header.png', 'after-board.png', 'after-header.png', 'after-wizard.png', 'after-wizard-fallback.png'].join(', '));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
