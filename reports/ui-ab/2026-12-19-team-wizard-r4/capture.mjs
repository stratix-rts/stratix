/**
 * A/B 取证截图脚本（task_1797684978433_28 · R4 · 一句话建队向导的护栏卡）。
 *
 * 口径：
 *   · 同视口（1440×900）、同夹具（同一份假预览回执，两版同源）、同交互路径；
 *   · 只换代码版本：「前」= HEAD 的 team-wizard.ts 副本（只改 import 路径），
 *     「后」= 仓内当前实现；
 *   · 浏览器用系统 chromium（playwright 自带的浏览器本机没下载）。
 *
 * 用法：node reports/ui-ab/2026-12-19-team-wizard-r4/capture.mjs
 */
import { spawn } from 'child_process';
import { mkdirSync, copyFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';
import { chromium } from '@playwright/test';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const outDir = resolve(here);
const tmpDir = '/tmp/ab-team-wizard-r4';
const PORT = 7732;
const BASE = `http://127.0.0.1:${PORT}/reports/ui-ab/2026-12-19-team-wizard-r4/evidence.html`;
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

    // ---- A · 基线（HEAD 的 team-wizard 副本）----
    {
      const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(String(error)));
      await page.goto(`${BASE}?variant=before`, { waitUntil: 'networkidle' });
      await page.waitForFunction(() => globalThis.__abReady === true, null, { timeout: 20000 });
      await page.waitForFunction(() => Boolean(
        document.querySelector('strat-team-wizard')?.shadowRoot?.querySelector('[data-role="team-wizard-preview"]'),
      ), null, { timeout: 20000 });
      await sleep(600);
      await page.screenshot({ path: `${tmpDir}/before-wizard.png` });
      shots.push({ name: 'before-wizard.png', errors });
      await context.close();
    }

    // ---- B · 候选（当前实现）----
    {
      const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(String(error)));
      await page.goto(`${BASE}?variant=after`, { waitUntil: 'networkidle' });
      await page.waitForFunction(() => globalThis.__abReady === true, null, { timeout: 20000 });
      await page.waitForFunction(() => Boolean(
        document.querySelector('strat-team-wizard')?.shadowRoot?.querySelector('[data-role="team-wizard-preview"]'),
      ), null, { timeout: 20000 });
      await sleep(600);
      await page.screenshot({ path: `${tmpDir}/after-wizard.png` });
      shots.push({ name: 'after-wizard.png', errors });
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
  for (const file of ['before-wizard.png', 'after-wizard.png']) {
    copyFileSync(`${tmpDir}/${file}`, resolve(outDir, file));
  }
  console.log('截图完成：before-wizard.png, after-wizard.png');
  if (viteLog.length > 0) {
    console.log('--- vite 日志尾 ---');
    console.log(viteLog.slice(-2000));
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
