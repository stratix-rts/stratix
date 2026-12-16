/**
 * 演示模式 M0 · A/B 取证脚本（R2 版 · @since task_1797434528762_10）
 *
 * 与首版（capture-demo-mode.mjs）的差别：**不预设「一定演得起来」**。
 *   首版只等「播放中 / 已载入 / 已结束」，失败就超时抛错 ⇒ 抓不到失败现场。
 *   本版把「失败态」也当合法取证结果：等到状态行落定（播放态 / 错误态）就截图，
 *   并把**失败请求的 URL 与状态码**一并打印（排障要看的就是它）。
 *
 * 用法：node capture-demo-mode-ab.mjs <baseUrl> <outPrefix> <manual|oneclick> [taskId]
 *   · manual   —— 基线侧：面板里手输 task id → 「读取并回放」；
 *   · oneclick —— 候选侧：点「⚡ 一键演示」（它自己挑候选）。
 *
 * 浏览器：系统 chromium（playwright 自带的 chromium 本机没下载）。
 */
import { chromium } from 'playwright';

const [, , baseUrl, outPrefix, mode, taskId] = process.argv;
if (!baseUrl || !outPrefix || !mode) {
  console.error('用法：node capture-demo-mode-ab.mjs <baseUrl> <outPrefix> <manual|oneclick> [taskId]');
  process.exit(2);
}

const VIEWPORT = { width: 1440, height: 900 };
const PANEL = 'strat-demo-playback';

const browser = await chromium.launch({
  executablePath: '/usr/bin/chromium',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 1 });
const pageErrors = [];
const failedRequests = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') pageErrors.push(msg.text().slice(0, 200));
});
page.on('pageerror', (error) => pageErrors.push(`PAGEERROR ${String(error).slice(0, 200)}`));
page.on('response', (response) => {
  if (response.status() >= 400) {
    failedRequests.push(`${response.status()} ${response.url().slice(0, 160)}`);
  }
});

await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForSelector('[data-role="overflow"]', { timeout: 60000 });
await page.waitForTimeout(2000);

const readPanel = async () => page.evaluate(() => {
  const panel = document.querySelector('strat-demo-playback');
  const root = panel?.shadowRoot;
  if (!root) return null;
  const read = (role) => root.querySelector(`[data-role="${role}"]`)?.textContent?.trim() ?? null;
  const status = root.querySelector('[data-role="status"]');
  return {
    candidate: read('candidate'),
    team: read('team'),
    flow: read('flow'),
    status: read('status'),
    statusTone: status?.dataset?.tone ?? null,
    oneClickDisabled: root.querySelector('[data-role="one-click"]')?.disabled ?? null,
    reportVisible: !(root.querySelector('[data-role="battle-report"]')?.hidden ?? true),
  };
});

// 开演示态：顶栏 ⋯ 菜单 → 演示模式
await page.click('[data-role="overflow"]');
await page.waitForSelector('[data-role="demo"]', { state: 'visible', timeout: 15000 });
await page.click('[data-role="demo"]');
await page.waitForSelector(PANEL, { timeout: 30000 });
await page.waitForTimeout(1500);

const before = await readPanel();

if (mode === 'manual') {
  await page.fill(`${PANEL} [data-role="task-id"]`, taskId ?? '');
  await page.click(`${PANEL} [data-role="load"]`);
} else {
  await page.click(`${PANEL} [data-role="one-click"]`);
}

// 等状态行落定：播放态 / 已载入 / 已结束 / 错误态 都算取证成功。
const settled = await page.waitForFunction(() => {
  const root = document.querySelector('strat-demo-playback')?.shadowRoot;
  const status = root?.querySelector('[data-role="status"]');
  const text = status?.textContent ?? '';
  const tone = status?.dataset?.tone ?? '';
  if (tone === 'error') return true;
  return text.includes('播放中') || text.includes('已载入') || text.includes('已结束') || text.includes('已暂停');
}, { timeout: 45000 }).then(() => true).catch(() => false);

await page.waitForTimeout(2500);
await page.screenshot({ path: `${outPrefix}-page.png` });

const panelBox = await page.locator(PANEL).boundingBox();
if (panelBox) {
  await page.screenshot({
    path: `${outPrefix}-panel.png`,
    clip: {
      x: Math.max(0, panelBox.x - 8),
      y: Math.max(0, panelBox.y - 8),
      width: Math.min(VIEWPORT.width, panelBox.width + 16),
      height: Math.min(VIEWPORT.height, panelBox.height + 16),
    },
  });
}

const after = await readPanel();
console.log(JSON.stringify({
  baseUrl,
  outPrefix,
  mode,
  taskId: taskId ?? null,
  settled,
  before,
  after,
  pageErrors,
  failedRequests,
}, null, 2));

await browser.close();
