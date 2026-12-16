/**
 * 演示模式 M0 第一刀 · A/B 取证脚本（2026-12-16 · task_1797429806506_3）
 *
 * 口径（照 docs/UI-AB-REVIEW.md §2）：
 *   · 两版同源：A = master 基线（自动驾驶实例自带的 7723 前端），B = 本 worktree 自起端口；
 *   · 同数据：两边都连同一个网关（7724 / 7725），同一条真实终态任务；
 *   · 同视角：同一视口 1440×900，同一交互路径（开演示态 → 回放同一条任务 → 播到最后一拍）。
 *
 * 用法：node capture-demo-mode.mjs <baseUrl> <outPrefix> <mode: manual|oneclick> <taskId>
 *   · manual   —— 基线侧：面板里手输 task id → 「读取并回放」；
 *   · oneclick —— 候选侧：点「⚡ 一键演示」（它自己挑候选）。
 *
 * 浏览器：系统 chromium（playwright 自带的 chromium 本机没下载）。
 */
import { chromium } from 'playwright';

const [, , baseUrl, outPrefix, mode, taskId] = process.argv;
if (!baseUrl || !outPrefix || !mode) {
  console.error('用法：node capture-demo-mode.mjs <baseUrl> <outPrefix> <manual|oneclick> [taskId]');
  process.exit(2);
}

const VIEWPORT = { width: 1440, height: 900 };
const PANEL = 'strat-demo-playback';

const browser = await chromium.launch({
  executablePath: '/usr/bin/chromium',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 1 });
page.on('console', (msg) => {
  if (msg.type() === 'error') console.log('[page error]', msg.text());
});

await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
// 顶栏出现 = 组合根装配完（战斗场地 + HUD 都起来了）
await page.waitForSelector('[data-role="overflow"]', { timeout: 60000 });
await page.waitForTimeout(1500);

// 开演示态：顶栏 ⋯ 菜单 → 演示模式
await page.click('[data-role="overflow"]');
await page.waitForSelector('[data-role="demo"]', { state: 'visible', timeout: 15000 });
await page.click('[data-role="demo"]');
await page.waitForSelector(PANEL, { timeout: 30000 });
await page.waitForTimeout(1200);

if (mode === 'manual') {
  await page.fill(`${PANEL} [data-role="task-id"]`, taskId ?? '');
  await page.click(`${PANEL} [data-role="load"]`);
} else {
  await page.click(`${PANEL} [data-role="one-click"]`);
}

// 等回放起来（控制条出现 + 状态行进入播放态）
await page.waitForFunction(
  () => {
    const panel = document.querySelector('strat-demo-playback');
    if (!panel?.shadowRoot) return false;
    const status = panel.shadowRoot.querySelector('[data-role="status"]');
    const text = status?.textContent ?? '';
    return text.includes('播放中') || text.includes('已载入') || text.includes('已结束');
  },
  { timeout: 60000 },
);
await page.waitForTimeout(2500);
await page.screenshot({ path: `${outPrefix}-replay.png` });

// 4 倍速播到最后一拍 ⇒ 战报卡出现（两侧同一拍 ⇒ 同数据可比）
await page.selectOption(`${PANEL} [data-role="speed"]`, '4');
await page.waitForFunction(
  () => {
    const panel = document.querySelector('strat-demo-playback');
    const report = panel?.shadowRoot?.querySelector('[data-role="battle-report"]');
    return report !== null && report !== undefined && !report.hidden;
  },
  { timeout: 120000 },
);
await page.waitForTimeout(800);
await page.screenshot({ path: `${outPrefix}-battle-report.png` });

// 面板自身的三行（候选 / 队伍 / 流程）—— 单独裁一张，便于逐字比对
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

const reportText = await page.evaluate(() => {
  const panel = document.querySelector('strat-demo-playback');
  const root = panel?.shadowRoot;
  if (!root) return null;
  const read = (role) => root.querySelector(`[data-role="${role}"]`)?.textContent?.trim() ?? null;
  return {
    candidate: read('candidate'),
    team: read('team'),
    flow: read('flow'),
    status: read('status'),
    report: read('battle-report'),
  };
});
console.log(JSON.stringify({ outPrefix, mode, taskId: taskId ?? null, reportText }, null, 2));

await browser.close();
