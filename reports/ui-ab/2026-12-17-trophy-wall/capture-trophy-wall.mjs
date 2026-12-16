/**
 * 战果墙取证脚本（@since task_1797441293405_14 · mission_1797440649578_20）。
 *
 * 拍三张：
 *   before-page.png  —— 打开战果墙**之前**的整页（战果墙还不存在）
 *   after-panel.png  —— 战果墙面板（**真实数据**：连 7724 真实实例的真实任务结果信封）
 *   after-page.png   —— 打开之后的整页
 *   empty-panel.png  —— 空态 / 无记录态（同一个组件 + port=null 的证据页）
 *
 * 为什么掐掉 /spritesheets/**：活机 UnitLayer 的精灵表 LRU（上限 12 张）在 18 个角色下
 *   会「淘汰→重载→再淘汰」把渲染进程活锁钉死（实测页面 300s 起不来）。本次拍的面板是
 *   HUD 侧，完全不吃角色立绘 ⇒ 掐掉素材请求，画面差异只来自代码（两侧同样掐）。
 *
 * 用法：node capture-trophy-wall.mjs <baseUrl> <outDir>
 */
import { chromium } from 'playwright';
import { mkdir } from 'fs/promises';

const [, , baseUrl = 'http://127.0.0.1:7740', outDir = 'reports/ui-ab/2026-12-17-trophy-wall'] = process.argv;

await mkdir(outDir, { recursive: true });

const VIEWPORT = { width: 1440, height: 900 };

const browser = await chromium.launch({
  executablePath: '/usr/bin/chromium',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 1 });
const pageErrors = [];
page.on('console', (msg) => { if (msg.type() === 'error') pageErrors.push(msg.text().slice(0, 200)); });
page.on('pageerror', (error) => pageErrors.push(`PAGEERROR ${String(error).slice(0, 200)}`));
await page.route('**/spritesheets/**', (route) => route.abort());

// —— 真实实例：打开战果墙 ——
await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForSelector('strat-task-board', { timeout: 180000 });
await page.waitForTimeout(3000);

const boardBox = await page.locator('strat-task-board').boundingBox();
if (boardBox) {
  await page.screenshot({
    path: `${outDir}/before-board.png`,
    timeout: 120000,
    clip: {
      x: Math.max(0, boardBox.x),
      y: Math.max(0, boardBox.y),
      width: Math.min(VIEWPORT.width, boardBox.width),
      height: Math.min(220, Math.max(80, boardBox.height)),
    },
  });
}
await page.screenshot({ path: `${outDir}/before-page.png`, timeout: 120000 });

// 点『战果』：直接调 DOM click（不靠坐标 —— 看板可能在视口外，坐标点击会落空）。
await page.evaluate(() => {
  const board = document.querySelector('strat-task-board');
  const button = board?.shadowRoot?.querySelector('button[data-action="trophy"]');
  if (!button) throw new Error('任务看板头栏没有『战果』按钮');
  button.click();
});
await page.waitForFunction(() => {
  const host = document.querySelector('strat-trophy-wall');
  return !!host && host.hasAttribute('open');
}, { timeout: 60000 });
// 等读数落定：批量视图两个视图各 2 页 × 20 条（真机单条信封 ~35KB）⇒ 要等它读完。
await page.waitForFunction(() => {
  const root = document.querySelector('strat-trophy-wall')?.shadowRoot;
  const summary = root?.querySelector('[data-role="summary"]')?.textContent ?? '';
  return !summary.includes('正在读取');
}, { timeout: 240000 }).catch(() => {});
await page.waitForTimeout(2000);

const readWall = async () => page.evaluate(() => {
  const root = document.querySelector('strat-trophy-wall')?.shadowRoot;
  if (!root) return null;
  const medals = Array.from(root.querySelectorAll('[data-role="medal"]')).map((node) => ({
    id: node.getAttribute('data-medal'),
    recorded: node.getAttribute('data-recorded'),
    label: node.querySelector('[data-role="medal-label"]')?.textContent?.trim() ?? '',
    value: node.querySelector('[data-role="medal-value"]')?.textContent?.trim() ?? '',
    note: node.querySelector('[data-role="medal-note"]')?.textContent?.trim() ?? '',
    rects: node.querySelectorAll('rect').length,
  }));
  return {
    summary: root.querySelector('[data-role="summary"]')?.textContent?.trim() ?? '',
    foot: root.querySelector('[data-role="foot"]')?.textContent?.trim() ?? '',
    error: root.querySelector('[data-role="error"]')?.textContent?.trim() ?? '',
    medals,
  };
});

const wall = await readWall();
const panelRect = await page.evaluate(() => {
  const root = document.querySelector('strat-trophy-wall')?.shadowRoot;
  const panel = root?.querySelector('.panel');
  if (!panel) return null;
  const rect = panel.getBoundingClientRect();
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
});
if (panelRect) {
  await page.screenshot({
    path: `${outDir}/after-panel.png`,
    timeout: 120000,
    clip: {
      x: Math.max(0, panelRect.x - 8),
      y: Math.max(0, panelRect.y - 8),
      width: Math.min(VIEWPORT.width, panelRect.width + 16),
      height: Math.min(VIEWPORT.height, panelRect.height + 16),
    },
  });
}
await page.screenshot({ path: `${outDir}/after-page.png`, timeout: 120000 });

// —— 空态 / 无记录态：同一个组件，port = null ——
const emptyPage = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 1 });
await emptyPage.route('**/spritesheets/**', (route) => route.abort());
await emptyPage.goto(`${baseUrl}/reports/ui-ab/2026-12-17-trophy-wall/empty-state.html`, {
  waitUntil: 'domcontentloaded', timeout: 60000,
});
await emptyPage.waitForSelector('strat-trophy-wall[open]', { timeout: 60000 });
await emptyPage.waitForTimeout(2000);
const emptyWall = await emptyPage.evaluate(() => {
  const root = document.querySelector('strat-trophy-wall')?.shadowRoot;
  const medals = Array.from(root?.querySelectorAll('[data-role="medal"]') ?? []).map((node) => ({
    id: node.getAttribute('data-medal'),
    recorded: node.getAttribute('data-recorded'),
    value: node.querySelector('[data-role="medal-value"]')?.textContent?.trim() ?? '',
  }));
  return {
    summary: root?.querySelector('[data-role="summary"]')?.textContent?.trim() ?? '',
    error: root?.querySelector('[data-role="error"]')?.textContent?.trim() ?? '',
    medals,
  };
});
const emptyRect = await emptyPage.evaluate(() => {
  const panel = document.querySelector('strat-trophy-wall')?.shadowRoot?.querySelector('.panel');
  if (!panel) return null;
  const rect = panel.getBoundingClientRect();
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
});
if (emptyRect) {
  await emptyPage.screenshot({
    path: `${outDir}/empty-panel.png`,
    timeout: 120000,
    clip: {
      x: Math.max(0, emptyRect.x - 8),
      y: Math.max(0, emptyRect.y - 8),
      width: Math.min(VIEWPORT.width, emptyRect.width + 16),
      height: Math.min(VIEWPORT.height, emptyRect.height + 16),
    },
  });
}

console.log(JSON.stringify({ baseUrl, wall, emptyWall, pageErrors }, null, 2));

await browser.close();
