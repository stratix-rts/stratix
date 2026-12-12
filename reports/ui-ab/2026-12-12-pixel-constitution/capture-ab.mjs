/**
 * 文件职责：像素宪法 A/B 证据的**采集脚本**（Playwright + 系统 chromium）。
 *
 * 用法：
 *   node reports/ui-ab/2026-12-12-pixel-constitution/capture-ab.mjs <输出目录>
 *   （前置：vite dev server 已在 127.0.0.1:7523 起好）
 *
 * 采什么：
 *   1. 六相位角色一屏（units）；
 *   2. 六相位建筑一屏（buildings）；
 *   3. 每个相位角色一张特写（unit:<id>）；
 *   4. 行军对（静止 vs 移动）的连续帧 + **帧名序列**（frames.json）——
 *      帧名序列是「静止单位有没有播走路帧」的硬证据（像素之外的第二份证据）。
 *
 * why 帧名序列要单独落盘：截图只说明「看起来像」，帧名说明「渲染层此刻贴的是哪一帧」。
 *
 * why 用系统 chromium：playwright 自带的 chromium 没下载（~/.cache/ms-playwright 不存在），
 *   本机有 /usr/bin/chromium（pacman chromium）⇒ 直接指过去。
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const OUT_DIR = process.argv[2] ?? 'reports/ui-ab/2026-12-12-pixel-constitution/shots';
const URL = process.env.AB_URL ?? 'http://127.0.0.1:7523/reports/ui-ab/2026-12-12-pixel-constitution/capture.html';
const EXECUTABLE = process.env.AB_CHROMIUM ?? '/usr/bin/chromium';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  const browser = await chromium.launch({
    executablePath: EXECUTABLE,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--force-device-scale-factor=1'],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on('console', (message) => {
    console.log(`[page:${message.type()}]`, message.text());
  });
  page.on('pageerror', (error) => console.log('[pageerror]', error.message));

  await page.goto(URL, { waitUntil: 'load', timeout: 60_000 });
  await page.waitForFunction(() => window.__ab !== undefined, null, { timeout: 60_000 });
  await page.evaluate(() => window.__ab.ready);

  const constitution = await page.evaluate(() => window.__ab.constitution);
  console.log('[capture] 采样开关 =', JSON.stringify(constitution));

  // ★ 等入场走位走完（800ms）再拍：单位有「从战场外沿走进格位」的入场演出，
  //   走位期间容器坐标 ≠ 真相坐标 ⇒ 拍到的是半路（布局会错位）。
  await page.waitForFunction(
    () => {
      const api = window.__ab.api;
      const truth = api.positions();
      const shown = api.containers();
      return truth.every((item, index) => {
        const other = shown[index];
        return other && Math.abs(other.x - item.x) < 2 && Math.abs(other.y - item.y) < 2;
      });
    },
    null,
    { timeout: 30_000 }
  );
  console.log('[capture] 入场走位结束，落位 =', JSON.stringify(await page.evaluate(() => window.__ab.api.positions())));

  const shot = async (name) => {
    const path = `${OUT_DIR}/${name}.png`;
    await page.locator('#battlefield').screenshot({ path });
    console.log('[capture] 截图', path);
  };

  // ① 六相位角色一屏
  await page.evaluate(() => window.__ab.api.focus('units'));
  await sleep(400);
  await shot('01-phase-units');

  // ② 六相位建筑一屏
  await page.evaluate(() => window.__ab.api.focus('buildings'));
  await sleep(400);
  await shot('02-phase-buildings');

  // ③ 每个相位角色特写
  const phases = await page.evaluate(() => window.__ab.api.phases);
  for (const item of phases) {
    await page.evaluate((id) => window.__ab.api.focus(`unit:${id}`), item.id);
    await sleep(300);
    await shot(`03-unit-${item.phase}`);
  }

  // ④ 行军对：静止 vs 移动（连续帧 + 帧名序列）
  await page.evaluate(() => window.__ab.api.focus('march'));
  await sleep(300);
  await page.evaluate(() => window.__ab.api.startMarch());
  const samples = [];
  for (let index = 0; index < 10; index += 1) {
    await sleep(125);
    const snapshot = await page.evaluate(() => window.__ab.api.snapshot());
    samples.push(snapshot);
    if (index % 2 === 0) await shot(`04-march-${String(index).padStart(2, '0')}`);
  }
  await page.evaluate(() => window.__ab.api.stopMarch());

  // 帧名序列：按单位 id 归拢（去掉连续重复，保留首见顺序 ⇒ 看得出循环）
  const sequences = {};
  for (const snapshot of samples) {
    for (const entry of snapshot) {
      if (!entry.frame) continue;
      const list = (sequences[entry.id] ??= []);
      if (list[list.length - 1] !== entry.frame) list.push(entry.frame);
    }
  }
  const frames = {
    capturedAt: new Date().toISOString(),
    constitution,
    framesPerSample: 10,
    sequences,
    raw: samples,
  };
  await writeFile(`${OUT_DIR}/frames.json`, `${JSON.stringify(frames, null, 2)}\n`, 'utf8');
  console.log('[capture] 帧名序列 =', JSON.stringify(sequences, null, 2));

  await browser.close();
}

main().catch((error) => {
  console.error('[capture] 失败：', error);
  process.exitCode = 1;
});
