#!/usr/bin/env node
/**
 * mission_34 S3「Agent 面板 ④ 聚焦」真浏览器取证探针（2026-12-08）。
 *
 * 步骤：远程模式页面（vite + STRATIX_REMOTE=1，world-sync 指向 focus-gateway.mjs）
 *   → 等主屏战场画布就位 → 读一次相机（strat-minimap 的 viewport，世界坐标）
 *   → 点 Agent 面板里离当前镜头中心**最远**的那个单位的「聚焦」→ 等一拍 → 再读一次
 *   → 判定：镜头中心必须落到该单位附近（远度应大幅下降）。
 * 截图：before.png / after.png（整屏 1440×900）；读数写 focus-probe.json。
 *
 * 用法：node focus-probe.mjs <out-dir> <base-url>
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';

const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');

const [OUT, base] = process.argv.slice(2);
if (!OUT || !base) {
  console.error('usage: node focus-probe.mjs <out-dir> <base-url>');
  process.exit(2);
}
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 相机读数：小地图视口矩形（世界坐标）+ 小地图手里的单位世界坐标。 */
const READ = () => {
  const minimap = document.querySelector('strat-minimap');
  const viewport = minimap?.viewport ?? null;
  const units = (minimap?.scene?.units ?? []).map((u) => ({ id: u.id, x: u.x, y: u.y }));
  return { viewport, units };
};

const browser = await chromium.launch({
  executablePath: '/usr/bin/chromium',
  headless: true,
  args: ['--no-sandbox'],
});
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
page.on('console', (m) => {
  if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`console: ${m.text().slice(0, 200)}`);
});

const report = { capturedAt: new Date().toISOString(), base, steps: {} };
try {
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('strat-minimap') !== null, null, { timeout: 120000 });
  // 进主屏：判据 #battlefield canvas 存在；不在就点一次「进入项目」再等。
  const canvasReady = () => {
    const host = document.querySelector('#battlefield');
    return !!host && !!host.querySelector('canvas');
  };
  try {
    await page.waitForFunction(canvasReady, null, { timeout: 20000 });
    report.steps.enterProject = '无需点「进入项目」（快照自带激活副本，主屏直接就位）';
  } catch {
    const enter = page.getByRole('button', { name: '进入项目' }).first();
    await enter.click({ timeout: 5000 });
    await page.waitForFunction(canvasReady, null, { timeout: 60000 });
    report.steps.enterProject = '点了「进入项目」后主屏就位';
  }
  // 等场景把快照落位（单位坐标回流到小地图），再等镜头静止。
  await sleep(9000);
  /** 等镜头静止且小地图手里有单位坐标；返回最后一次读数。 */
  const waitStable = async () => {
    let stable = null;
    for (let i = 0; i < 12; i += 1) {
      const a = await page.evaluate(READ);
      await sleep(1000);
      const b = await page.evaluate(READ);
      if (JSON.stringify(a.viewport) === JSON.stringify(b.viewport) && b.units.length > 0) {
        stable = b;
        break;
      }
    }
    return stable;
  };
  const initial = await waitStable();
  report.initialViewport = initial?.viewport ?? null;
  // 初始镜头是「整个世界一屏」的缩放档（视口比世界还大）⇒ 相机被世界边界钳死、怎么聚焦都动不了。
  //   用户真要用「聚焦」时是拉近之后看的 ⇒ 先在画布中心滚几格拉近，再读镜头。
  const canvas = page.locator('#battlefield canvas').first();
  const box = await canvas.boundingBox();
  if (box) {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 6; i += 1) {
      await page.mouse.wheel(0, -300);
      await sleep(120);
    }
    await sleep(1500);
  }
  report.steps.zoomIn = box ? '画布中心 mouse.wheel(0,-300) × 6' : '画布没找到，未拉近';
  const stable = await waitStable();
  report.steps.cameraReadout = 'strat-minimap.viewport（世界坐标矩形）+ strat-minimap.scene.units（单位世界坐标）';
  report.before = stable;

  const center = (vp) => (vp ? { x: vp.x + vp.width / 2, y: vp.y + vp.height / 2 } : null);
  const dist = (a, b) => (a && b ? Math.hypot(a.x - b.x, a.y - b.y) : null);
  const beforeCenter = center(stable?.viewport ?? null);

  // 选离镜头中心最远的那个有「聚焦」按钮的单位（移动才看得出来）。
  const buttons = page.locator('button[data-action="focus"]');
  const count = await buttons.count();
  report.steps.focusButtonCount = count;
  if (count === 0) throw new Error('Agent 面板上没有 button[data-action="focus"]');
  let pick = null;
  for (let i = 0; i < count; i += 1) {
    const unitId = await buttons.nth(i).getAttribute('data-unit');
    const unit = (stable?.units ?? []).find((u) => u.id === unitId);
    if (!unit || !beforeCenter) continue;
    const d = dist(beforeCenter, unit);
    if (!pick || d > pick.d) pick = { i, unitId, unit, d };
  }
  if (!pick) throw new Error('读不到单位世界坐标（strat-minimap.scene.units 为空或对不上 data-unit）');
  report.target = { buttonIndex: pick.i, unitId: pick.unitId, unitWorld: pick.unit };

  await page.screenshot({ path: `${OUT}/before.png` });
  await buttons.nth(pick.i).click();
  await sleep(2500);
  const after = await page.evaluate(READ);
  report.after = after;
  await page.screenshot({ path: `${OUT}/after.png` });

  const afterCenter = center(after.viewport);
  report.verdict = {
    beforeCenter,
    afterCenter,
    targetWorld: pick.unit,
    distanceBefore: dist(beforeCenter, pick.unit),
    distanceAfter: dist(afterCenter, pick.unit),
    centerMoved: dist(beforeCenter, afterCenter),
  };
  report.pageErrors = errors.slice(0, 8);
} catch (error) {
  report.blocker = String(error?.message ?? error);
  try {
    await page.screenshot({ path: `${OUT}/blocked.png` });
  } catch {
    // 截不到就算了
  }
} finally {
  fs.writeFileSync(`${OUT}/focus-probe.json`, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ verdict: report.verdict ?? null, blocker: report.blocker ?? null, steps: report.steps }, null, 2));
  await browser.close();
}
