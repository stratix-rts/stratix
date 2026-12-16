/**
 * 演示模式 P2 · A/B 取证脚本（@since task_1797438685619_1）。
 *
 * 基线：reports/ui-ab/2026-12-16-demo-mode-m0/capture-demo-mode-ab.mjs（逐字沿用其剧本：
 *   开演示态 → 手输 task id 或点「⚡ 一键演示」→ 等状态行落定 → 拍整页 + 拍面板）。
 *
 * 三处改动（都是**取证环境**的，不是被测行为）：
 *   ① 掐掉 `/spritesheets/**` 请求 —— 活机 UnitLayer 有「精灵表超过 12 张就淘汰最久未用的」
 *      的 LRU 驱逐；本机活实例有 18 个角色 ⇒ 13 张一满就开始「淘汰→重载→再淘汰」，
 *      渲染进程被这条活锁钉死 ⇒ Playwright 的 evaluate / screenshot 全部饿死（实测：
 *      页面 300s 起不来）。掐掉素材请求后同一台实例 1.6s 就绪。
 *      why 可以这么干：两侧（A 基线 / B 候选）**同样**掐，画面差异只来自代码。
 *      代价：战场上看不到角色立绘（面板与 HUD 不受影响）—— 已在 verdict 里如实写明。
 *   ② 顶栏点选用 force —— 活机顶栏在高频重绘下 playwright 的 actionability 判定会超时；
 *      force 只跳过「可见/稳定」等待，不改变点的目标。
 *   ③ 超时放宽（等世界态 / 截图 90~180s）—— 活机数据量大，冷启动慢。
 *
 * 用法：node capture-demo-mode-ab.mjs <baseUrl> <outPrefix> <manual|oneclick> [taskId]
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
// ① 掐掉精灵表请求（绕开活机 UnitLayer 的 LRU 驱逐活锁，见文件头）。
await page.route('**/spritesheets/**', (route) => route.abort());

await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForSelector('[data-role="overflow"]', { timeout: 180000 });
await page.waitForTimeout(4000);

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
await page.click('[data-role="overflow"]', { force: true });
await page.waitForSelector('[data-role="demo"]', { state: 'visible', timeout: 30000 });
await page.click('[data-role="demo"]', { force: true });
await page.waitForSelector(PANEL, { timeout: 60000 });
await page.waitForTimeout(3000);

const before = await readPanel();

if (mode === 'manual') {
  await page.fill(`${PANEL} [data-role="task-id"]`, taskId ?? '');
  await page.click(`${PANEL} [data-role="load"]`, { force: true });
} else {
  await page.click(`${PANEL} [data-role="one-click"]`, { force: true });
}

// 等状态行落定：播放态 / 已载入 / 已结束 / 错误态 都算取证成功。
const settled = await page.waitForFunction(() => {
  const root = document.querySelector('strat-demo-playback')?.shadowRoot;
  const status = root?.querySelector('[data-role="status"]');
  const text = status?.textContent ?? '';
  const tone = status?.dataset?.tone ?? '';
  if (tone === 'error') return true;
  return text.includes('播放中') || text.includes('已载入') || text.includes('已结束') || text.includes('已暂停');
}, { timeout: 90000 }).then(() => true).catch(() => false);

await page.waitForTimeout(4000);
// 战报卡只在**最后一拍**出现（面板语义：终态拍才发卡）⇒ 提速播完再拍，否则拍不到卡。
// why 选速度而不是改等待：1× 播完 26 拍要 ~36s，两侧各等一遍太慢；4× 是面板自带的控件，
//   不改任何被测语义。
await page.selectOption(`${PANEL} [data-role="speed"]`, '4').catch(() => {});
const reported = await page
  .waitForFunction(() => {
    const card = document.querySelector('strat-demo-playback')?.shadowRoot
      ?.querySelector('[data-role="battle-report"]');
    return card ? !card.hidden : false;
  }, { timeout: 150000 })
  .then(() => true)
  .catch(() => false);
await page.waitForTimeout(2000);
await page.screenshot({ path: `${outPrefix}-page.png`, timeout: 120000 });

const panelBox = await page.locator(PANEL).boundingBox();
if (panelBox) {
  await page.screenshot({
    path: `${outPrefix}-panel.png`,
    timeout: 120000,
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
  reported,
  before,
  after,
  pageErrors,
  failedRequests,
}, null, 2));

await browser.close();
