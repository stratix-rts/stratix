/**
 * R4 取证截图脚本（task_1798293693153_11 · 看板 M1 R4 收紧）。
 *
 * 机制照抄主仓 reports/ui-ab/2026-12-17-recovery/ 先例（vite dev server + 系统 chromium +
 * playwright 穿透 shadow DOM），适配三点：
 *   · vite 走 **JS API**（createServer 内联配置）而不是 CLI + 配置文件 —— worktree 的
 *     node_modules 是只读卷，CLI 加载配置要往 node_modules/.vite-temp 写时间戳文件会 EROFS；
 *   · vite / playwright 都从会话工作区的 node_modules 解析（本脚本所在仓）；
 *   · watch.ignored 盖住 reports 与 src（往 reports/ 写 PNG 会触发整页 reload）。
 * 截图先落 /tmp 再拷回（同先例）。
 *
 * 拍两屏：
 *   r4-preset-ongoing.png    「全部进行中」一键后的板面（筛选条 + 状态档 + 卡片分布）
 *   r4-failed-rescue.png     failed 卡展开详情（现场目录 + 查看现场入口都在）
 *
 * 用法（在会话工作区仓根，@playwright/test 与 vite 从这里解析）：
 *   cd /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1798293693153_11/worktree
 *   env PATH="$(mise where node@23.11.1)/bin:$PATH" node reports/ui/task_1798293693153_11/capture.mjs
 */
import { mkdirSync, copyFileSync, readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join, resolve } from 'path';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
const WORLD = '/home/hotjp/Work/stratix-world/worktrees/r4-board-m1';
const REPORTS = '/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1798293693153_11/worktree/reports';
const outDir = resolve(here);
const tmpDir = '/tmp/r4-board-capture';
const PORT = 7741;
const BASE = `http://127.0.0.1:${PORT}/reports/ui/task_1798293693153_11/evidence.html`;
const URL_PREFIX = '/reports/ui/task_1798293693153_11/';
const VIEWPORT = { width: 1440, height: 900 };

/**
 * 取证资产在会话工作区、vite root 在 world worktree ⇒ 两条路接起来：
 *   · .html 直接回源（readFileSync；裸 HTML 就够用，模块请求在下面被重写）；
 *   · 其余（.ts / .css）把 URL 重写成 /@fs/<绝对路径>，交给 vite 正常转译。
 */
const evidencePlugin = {
  name: 'r4-evidence-bridge',
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const url = (req.url ?? '').split('?')[0];
      if (!url.startsWith(URL_PREFIX)) return next();
      // url 形如 /reports/ui/task_…/evidence.html，REPORTS 已含 /reports 段 ⇒ 剥掉前缀段再接。
      const rel = url.slice('/reports'.length);
      if (url.endsWith('.html')) {
        res.setHeader('content-type', 'text/html; charset=utf-8');
        res.end(readFileSync(join(REPORTS, rel)));
        return;
      }
      req.url = `/@fs${join(REPORTS, rel)}${(req.url ?? '').slice(url.length)}`;
      next();
    });
  },
};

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

async function openAllColumns(page) {
  await page.evaluate(() => {
    const root = document.querySelector('strat-task-board')?.shadowRoot;
    if (!root) return;
    for (const column of root.querySelectorAll('details.column')) column.open = true;
  });
  await sleep(250);
}

/** 点「全部进行中」预设键（穿透 shadow DOM）。 */
async function clickPresetOngoing(page) {
  await page.evaluate(() => {
    const root = document.querySelector('strat-task-board')?.shadowRoot;
    const preset = root?.querySelector('[data-action="filter-preset"][data-value="ongoing"]');
    if (!preset) throw new Error('「全部进行中」预设键不存在');
    preset.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await sleep(300);
}

/** 展开一张卡（点它的 summary ⇒ 走看板自己的详情加载路径）。 */
async function expandCard(page, taskId) {
  await page.evaluate((id) => {
    const root = document.querySelector('strat-task-board')?.shadowRoot;
    const card = root?.querySelector(`[data-task-card="${id}"]`);
    if (!card) throw new Error(`卡片不存在: ${id}`);
    card.querySelector('summary')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  }, taskId);
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await sleep(150);
    const ready = await page.evaluate((id) => {
      const root = document.querySelector('strat-task-board')?.shadowRoot;
      return Boolean(root?.querySelector(`[data-task-card="${id}"] [data-role="detail"]`));
    }, taskId);
    if (ready) return;
  }
  throw new Error(`卡片详情没加载出来: ${taskId}`);
}

async function shotElement(page, selector, file) {
  const locator = page.locator(selector);
  await locator.scrollIntoViewIfNeeded();
  await sleep(150);
  await locator.screenshot({ path: `${tmpDir}/${file}` });
}

async function main() {
  // vite JS API：root = world worktree（真源实现），取证资产在会话工作区 reports/ ⇒ /@fs/ 装载。
  // cacheDir 指到 /tmp：worktree 的 node_modules 是只读卷，vite 默认往 node_modules/.vite 写
  // 预打包缓存会 ENOENT；取证页全是 /@fs/ 绝对路径导入，没有裸模块，索性关掉依赖发现。
  const vite = await createServer({
    root: WORLD,
    cacheDir: '/tmp/vite-r4-cache',
    optimizeDeps: { noDiscovery: true },
    plugins: [evidencePlugin],
    server: {
      host: '127.0.0.1',
      port: PORT,
      strictPort: true,
      fs: { allow: [WORLD, REPORTS] },
      watch: { ignored: ['**/reports/**', '**/src/**', '**/node_modules/**'] },
    },
    logLevel: 'error',
  });
  await vite.listen();

  let browser;
  let facts;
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
    await page.goto(BASE, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => globalThis.__r4Ready === true, null, { timeout: 15000 });
    await sleep(600);
    await openAllColumns(page);

    // 图①：点「全部进行中」后拍整块看板（筛选条亮键 + 只剩进行中列的两张卡）。
    await clickPresetOngoing(page);
    // 点亮瞬间的板面事实：预设键亮起 + 可见卡只剩进行中列（running + awaiting_approval）。
    const presetFacts = await page.evaluate(() => {
      const root = document.querySelector('strat-task-board')?.shadowRoot;
      return {
        pressed: root?.querySelector('[data-action="filter-preset"]')?.getAttribute('aria-pressed') ?? null,
        visibleIds: Array.from(root?.querySelectorAll('[data-task-card]') ?? [])
          .map((node) => node.getAttribute('data-task-card')),
      };
    });
    await shotElement(page, 'strat-task-board', 'r4-preset-ongoing.png');

    // 图②：清空筛选回全量，展开 failed 卡，拍详情（现场目录 + 查看现场入口）。
    await page.evaluate(() => {
      const root = document.querySelector('strat-task-board')?.shadowRoot;
      const clear = root?.querySelector('[data-action="filter-clear"]');
      if (!clear) throw new Error('清空筛选按钮不存在');
      clear.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await sleep(300);
    await expandCard(page, 't_failed_heng');
    await shotElement(page, '[data-task-card="t_failed_heng"]', 'r4-failed-rescue.png');

    // 事实采集前先把 completed / awaiting_approval 两张卡也展开（「查看现场」在详情层，不展开查不到）。
    await expandCard(page, 't_done_neo');
    await expandCard(page, 't_approval_pick');

    // 取证自检：把本单声称的事实读出来（不靠肉眼猜）。
    facts = await page.evaluate(() => {
      const root = document.querySelector('strat-task-board')?.shadowRoot;
      return {
        presetVisible: Boolean(root?.querySelector('[data-action="filter-preset"][data-value="ongoing"]')),
        presetPressed: root?.querySelector('[data-action="filter-preset"]')?.getAttribute('aria-pressed') ?? null,
        completedNoWorkspace: !root?.querySelector('[data-task-card="t_done_neo"] [data-action="workspace"]'),
        approvalHasWorkspace: Boolean(root?.querySelector('[data-task-card="t_approval_pick"] [data-action="workspace"]')),
        failedHasWorkspace: Boolean(root?.querySelector('[data-task-card="t_failed_heng"] [data-action="workspace"]')),
        failedWorkspacePath: root?.querySelector('[data-task-card="t_failed_heng"] [data-role="workspace-path"]')?.textContent ?? null,
      };
    });
    if (errors.length > 0) throw new Error(`页面有错误:\n${errors.join('\n')}`);
    await context.close();
    console.log(JSON.stringify({ presetFacts, facts }, null, 2));
  } finally {
    await browser?.close();
    await vite.close();
  }

  const files = ['r4-preset-ongoing.png', 'r4-failed-rescue.png'];
  for (const file of files) copyFileSync(`${tmpDir}/${file}`, resolve(outDir, file));
  console.log('截图完成：', files.join(', '));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
