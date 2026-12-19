/**
 * 真机看板 / 项目抽屉取证截图（task_1797684978433_28 · R4）。
 *
 * 口径：同视口、同真机数据（world-sync 快照 + REST 读口）、真组件；截图前等
 *   「生成的队伍成员名」真的出现在看板/抽屉的 DOM 里再按快门（不然拍到空态）。
 *
 * 用法：node reports/live/2026-12-19-team-wizard-r4/capture-board.mjs
 */
import { spawn } from 'child_process';
import { mkdirSync, copyFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';
import { chromium } from '@playwright/test';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const outDir = resolve(here);
const tmpDir = '/tmp/live-board-r4';
const PORT = 7733;
const BASE = `http://127.0.0.1:${PORT}/reports/live/2026-12-19-team-wizard-r4/board-evidence.html`;
const VIEWPORT = { width: 1440, height: 900 };

/** 真机上一句话建队生成的成员名（真机走查里的原名，见 reports/live 同目录的 registry JSON）。 */
const TEAM_MEMBER = '把搜索页也顺手做工人一';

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
  const vite = spawn('npx', ['vite', '--config', resolve(here, 'vite.live.mjs')], {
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
    const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(`console.error: ${message.text()}`);
    });

    await page.goto(BASE, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => globalThis.__boardReady === true, null, { timeout: 20000 });
    // 等生成的队伍成员名真的进到 DOM（看板卡 / 抽屉单位行）。
    await page.waitForFunction(
      (name) => document.body.innerText.includes(name),
      TEAM_MEMBER,
      { timeout: 20000 },
    );
    // 展开默认折叠的段落（看板「已完成」列、抽屉的「N 个 Agent」明细）——
    //   不展开的话图上只有计数，看不见生成的角色名。
    const expand = () => page.evaluate(() => {
      const board = document.querySelector('strat-task-board')?.shadowRoot;
      board?.querySelector('details[data-column="completed"]')?.setAttribute('open', '');
      const drawer = document.querySelector('strat-project-drawer')?.shadowRoot;
      drawer?.querySelectorAll('details').forEach((detail) => detail.setAttribute('open', ''));
    });
    await expand();
    await sleep(800);
    await expand();
    await sleep(800);
    await page.screenshot({ path: `${tmpDir}/board-and-drawer.png`, fullPage: false });

    const text = await page.evaluate(() => document.body.innerText);
    const found = text.includes(TEAM_MEMBER);
    copyFileSync(`${tmpDir}/board-and-drawer.png`, resolve(outDir, 'board-and-drawer.png'));
    console.log(`截图完成：board-and-drawer.png（DOM 里出现「${TEAM_MEMBER}」：${found ? '是' : '否'}）`);
    if (errors.length > 0) {
      console.log('--- 页面错误 ---');
      console.log(errors.slice(0, 10).join('\n'));
    }
    if (!found) throw new Error('生成的队伍成员名没出现在 DOM 里 —— 截图不算数');
    await context.close();
  } finally {
    await browser?.close();
    vite.kill('SIGTERM');
  }
  if (viteLog.length > 0) {
    console.log('--- vite 日志尾 ---');
    console.log(viteLog.slice(-1500));
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
