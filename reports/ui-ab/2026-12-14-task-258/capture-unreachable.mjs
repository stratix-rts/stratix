#!/usr/bin/env node
/**
 * 新手引导窄屏几何 · 「目标不可达」分支取证（2026-12-14 · task_1797203120291_23）
 *
 * 干什么：capture.mjs 覆盖的是「目标能滚进视口」这一支（窄屏下命令行面板在文档流下方，
 *   页面可滚 ⇒ 引导能把它滚进来）。本脚本覆盖**另一支**：目标**滚不动**（已折叠 / 固定定位 /
 *   overflow:hidden 的容器）⇒ 按 SPEC 要求① 退成既有跳步口径：
 *   **不开遮罩（不整屏压暗）+ 不挖洞 + 气泡居中 + 流程不中断**。
 *
 * 怎么模拟「滚不动」：在页面任何脚本跑之前把 `Element.prototype.scrollIntoView` 换成空实现
 *   （addInitScript）—— 引导的「滚进视口」这一步实际不产生任何滚动，
 *   等价于目标被固定定位 / 折叠住的情形。
 *
 * 用法：node capture-unreachable.mjs <out-dir> <side-label> <base-url>
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const [OUT, SIDE, BASE] = process.argv.slice(2);
if (!OUT || !SIDE || !BASE) {
  console.error('usage: node capture-unreachable.mjs <out-dir> <side-label> <base-url>');
  process.exit(2);
}
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const browser = await chromium.launch({
  executablePath: '/usr/bin/chromium',
  headless: true,
  args: ['--no-sandbox'],
});
const context = await browser.newContext({
  viewport: { width: 640, height: 900 },
  deviceScaleFactor: 1,
  reducedMotion: 'reduce',
});
// ★ 模拟「目标滚不动」：scrollIntoView 变成空实现（引导滚不动 ⇒ 目标仍在视口外）。
await context.addInitScript(() => {
  Element.prototype.scrollIntoView = function scrollIntoView() {
    /* 故意不动：模拟固定定位 / 折叠 / overflow:hidden 的容器。 */
  };
});

const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(
  () => {
    const tour = document.querySelector('strat-onboarding-tour');
    if (!tour || tour.hidden) return false;
    const bubble = tour.shadowRoot?.querySelector('[data-role="bubble"]');
    return !!bubble && getComputedStyle(bubble).display !== 'none';
  },
  null,
  { timeout: 120000 }
);
await sleep(2500);

const facts = await page.evaluate(() => {
  const round = (n) => Math.round(n * 100) / 100;
  const tour = document.querySelector('strat-onboarding-tour');
  const root = tour?.shadowRoot ?? null;
  const step = tour?.steps?.[tour?._index ?? 0];
  const target = step?.target() ?? null;
  const targetRect = target?.getBoundingClientRect() ?? null;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const role = (name) => root?.querySelector(`[data-role="${name}"]`) ?? null;
  const rectOf = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      x: round(r.left),
      y: round(r.top),
      w: round(r.width),
      h: round(r.height),
      right: round(r.right),
      bottom: round(r.bottom),
      display: getComputedStyle(el).display,
    };
  };
  let covered = 0;
  for (const name of ['veil-t', 'veil-b', 'veil-l', 'veil-r']) {
    const el = role(name);
    if (!el || getComputedStyle(el).display === 'none') continue;
    const r = el.getBoundingClientRect();
    covered +=
      Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0)) *
      Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
  }
  const bubble = role('bubble');
  return {
    index: tour?._index ?? -1,
    stepId: step?.id ?? null,
    title: root?.querySelector('[data-role="title"]')?.textContent ?? null,
    count: root?.querySelector('[data-role="count"]')?.textContent ?? null,
    viewport: { vw, vh, scrollY: round(window.scrollY), docHeight: document.documentElement.scrollHeight },
    target: targetRect
      ? {
          ...rectOf(target),
          inViewport: targetRect.bottom > 0 && targetRect.right > 0 && targetRect.top < vh && targetRect.left < vw,
          fullyInViewport:
            targetRect.top >= 0 && targetRect.left >= 0 && targetRect.bottom <= vh && targetRect.right <= vw,
        }
      : null,
    rects: {
      'veil-t': rectOf(role('veil-t')),
      'veil-b': rectOf(role('veil-b')),
      'veil-l': rectOf(role('veil-l')),
      'veil-r': rectOf(role('veil-r')),
      ring: rectOf(role('ring')),
      bubble: rectOf(bubble),
    },
    bubbleTransform: bubble ? bubble.style.transform : null,
    veilArea: {
      coveredPx: round(covered),
      viewportPx: vw * vh,
      ratio: round(covered / (vw * vh)),
    },
  };
});

const shot = path.join(OUT, `${SIDE}-640x900-step1.png`);
await page.screenshot({ path: shot });
fs.writeFileSync(
  path.join(OUT, `capture-${SIDE}.json`),
  JSON.stringify({ capturedAt: new Date().toISOString(), side: SIDE, base: BASE, unreachable: facts, pageErrors: errors.slice(0, 8) }, null, 2)
);
console.log(
  `[${SIDE} · 不可达分支] 目标=${JSON.stringify(facts.target && { y: facts.target.y, inViewport: facts.target.inViewport, fullyInViewport: facts.target.fullyInViewport })}` +
    ` 遮罩覆盖=${facts.veilArea.ratio} 环=${JSON.stringify(facts.rects.ring)} 气泡=${JSON.stringify(facts.rects.bubble)}`
);
console.log(`取证完成：${shot}`);

await browser.close();
