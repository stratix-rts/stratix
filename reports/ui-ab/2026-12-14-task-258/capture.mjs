#!/usr/bin/env node
/**
 * 新手引导窄屏几何取证（2026-12-14 · task_1797202187842_18）
 *
 * 两档视口（640×900 窄屏 / 1440×900 桌面），同数据（同夹具）、同路径（都停在轻引导三步的每一步）：
 *   · 每一步量 `.veil-t / .veil-b / .veil-l / .veil-r / .ring / .bubble` 的 getBoundingClientRect；
 *   · 量目标元素自己的 rect + 它与视口的相交情况（目标在不在视口内）；
 *   · 量气泡的 scrollWidth/clientWidth（文本有没有被横向裁）；
 *   · 每一步截一张整屏图。
 *
 * why 要量「目标 vs 视口」：SPEC 的核心缺陷是「目标在视口外仍开遮罩」——
 *   只看遮罩矩形看不出根因，得同时看目标自己。
 *
 * 用法：node capture.mjs <out-dir> <side-label> <base-url>
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const [OUT, SIDE, BASE] = process.argv.slice(2);
if (!OUT || !SIDE || !BASE) {
  console.error('usage: node capture.mjs <out-dir> <side-label> <base-url>');
  process.exit(2);
}
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 两档视口：窄屏（SPEC 报告的那一档）与桌面（行为必须逐项不变的那一档）。 */
const LENSES = [
  { key: 'narrow', width: 640, height: 900 },
  { key: 'wide', width: 1440, height: 900 },
];

const browser = await chromium.launch({
  executablePath: '/usr/bin/chromium',
  headless: true,
  args: ['--no-sandbox'],
});
const report = { capturedAt: new Date().toISOString(), side: SIDE, base: BASE, lenses: {} };

for (const lens of LENSES) {
  const context = await browser.newContext({
    viewport: { width: lens.width, height: lens.height },
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) {
      errors.push(`console: ${m.text().slice(0, 200)}`);
    }
  });
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  // 轻引导浮层挂上并出现（三步走完才拆 ⇒ 取证期间它一直在）。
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
  // 布局稳定（字体与面板都落位后再量）。
  await sleep(2500);

  const steps = [];
  for (let index = 0; index < 3; index += 1) {
    const facts = await page.evaluate(() => {
      const round = (n) => Math.round(n * 100) / 100;
      const tour = document.querySelector('strat-onboarding-tour');
      const root = tour?.shadowRoot ?? null;
      const idx = tour?._index ?? -1;
      const step = tour?.steps?.[idx];
      const target = step?.target() ?? null;
      const targetRect = target?.getBoundingClientRect() ?? null;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const rectOf = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return {
          x: round(r.left),
          y: round(r.top),
          w: round(r.width),
          h: round(r.height),
          right: round(r.right),
          bottom: round(r.bottom),
          display: style.display,
          opacity: style.opacity,
        };
      };
      const role = (name) => root?.querySelector(`[data-role="${name}"]`) ?? null;
      const bubble = role('bubble');
      const bubbleText = root?.querySelector('[data-role="text"]');
      const textRect = bubbleText?.getBoundingClientRect() ?? null;
      // 遮罩覆盖面积（占视口百分比）——「整屏压暗」一眼可见。
      const veilArea = (() => {
        let covered = 0;
        for (const name of ['veil-t', 'veil-b', 'veil-l', 'veil-r']) {
          const el = role(name);
          if (!el || getComputedStyle(el).display === 'none') continue;
          const r = el.getBoundingClientRect();
          const w = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0));
          const h = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
          covered += w * h;
        }
        return { coveredPx: round(covered), viewportPx: vw * vh, ratio: round(covered / (vw * vh)) };
      })();
      const targetVisible = targetRect
        ? {
            ...rectOf(target),
            inViewport: targetRect.bottom > 0 && targetRect.right > 0 && targetRect.top < vh && targetRect.left < vw,
            fullyInViewport: targetRect.top >= 0 && targetRect.left >= 0 && targetRect.bottom <= vh && targetRect.right <= vw,
            tag: target?.tagName?.toLowerCase() ?? null,
            hiddenAttr: target?.hasAttribute?.('hidden') ?? null,
            computedDisplay: target ? getComputedStyle(target).display : null,
            computedVisibility: target ? getComputedStyle(target).visibility : null,
          }
        : null;
      return {
        index: idx,
        stepId: step?.id ?? null,
        title: root?.querySelector('[data-role="title"]')?.textContent ?? null,
        count: root?.querySelector('[data-role="count"]')?.textContent ?? null,
        viewport: { vw, vh, scrollY: round(window.scrollY), docHeight: document.documentElement.scrollHeight },
        target: targetVisible,
        rects: {
          'veil-t': rectOf(role('veil-t')),
          'veil-b': rectOf(role('veil-b')),
          'veil-l': rectOf(role('veil-l')),
          'veil-r': rectOf(role('veil-r')),
          ring: rectOf(role('ring')),
          bubble: rectOf(bubble),
        },
        bubbleClip: bubble
          ? {
              clientWidth: bubble.clientWidth,
              scrollWidth: bubble.scrollWidth,
              clientHeight: bubble.clientHeight,
              scrollHeight: bubble.scrollHeight,
              textClientWidth: bubbleText?.clientWidth ?? null,
              textScrollWidth: bubbleText?.scrollWidth ?? null,
              textRect: textRect
                ? { x: round(textRect.left), y: round(textRect.top), w: round(textRect.width), h: round(textRect.height) }
                : null,
            }
          : null,
        veilArea,
      };
    });
    const suffix = `${lens.key}-${lens.width}x${lens.height}-step${index + 1}`;
    await page.screenshot({ path: path.join(OUT, `${SIDE}-${suffix}.png`) });
    steps.push({ ...facts, screenshot: `${SIDE}-${suffix}.png` });
    console.log(
      `[${SIDE} · ${lens.key} · step${index + 1}] target=${JSON.stringify(facts.target && {
        tag: facts.target.tag,
        y: facts.target.y,
        h: facts.target.h,
        inViewport: facts.target.inViewport,
        fullyInViewport: facts.target.fullyInViewport,
      })} veilRatio=${facts.veilArea.ratio} ring=${JSON.stringify(facts.rects.ring && {
        x: facts.rects.ring.x,
        y: facts.rects.ring.y,
        w: facts.rects.ring.w,
        h: facts.rects.ring.h,
      })} bubble=${JSON.stringify(facts.rects.bubble && {
        x: facts.rects.bubble.x,
        y: facts.rects.bubble.y,
        w: facts.rects.bubble.w,
        h: facts.rects.bubble.h,
      })} clip=${JSON.stringify(facts.bubbleClip && {
        cw: facts.bubbleClip.clientWidth,
        sw: facts.bubbleClip.scrollWidth,
      })}`
    );
    // 下一步（最后一步点「完成」会拆浮层 ⇒ 只在还有下一步时点）。
    if (index < 2) {
      await page.evaluate(() => {
        const tour = document.querySelector('strat-onboarding-tour');
        (tour?.shadowRoot?.querySelector('[data-role="next"]'))?.click();
      });
      await sleep(400);
    }
  }
  report.lenses[`${lens.key}-${lens.width}x${lens.height}`] = { steps, pageErrors: errors.slice(0, 8) };
  await context.close();
}

await browser.close();
const reportPath = path.join(OUT, `capture-${SIDE}.json`);
fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
console.log(`取证完成：${reportPath}`);
