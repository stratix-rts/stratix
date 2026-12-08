#!/usr/bin/env node
/**
 * 小地图 A/B 取证（2026-12-08）：基线与候选**同数据**（同一个夹具）、同窗口尺寸、
 * 同一屏、同一交互路径（都停在 RTS 画布），各截一张整屏 + 一张小地图特写。
 *
 * why 要特写：整屏 1440×900 里小地图只有 200×120 —— 像素级差异（地块 / 建筑 / 环）在整屏图上
 *   几乎看不出来。特写用 deviceScaleFactor=2 放大（400×240），评审才看得见「有没有投影」。
 *
 * 用法：node ab-capture.mjs <out-dir> a=<url> b=<url>
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';

const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');

const OUT = process.argv[2];
const sides = Object.fromEntries(process.argv.slice(3).map((pair) => pair.split('=')));
if (!OUT || Object.keys(sides).length === 0) {
  console.error('usage: node ab-capture.mjs <out-dir> a=<url> b=<url>');
  process.exit(2);
}
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 镜头档位：宽屏 + 窄屏（窄屏看小地图在 640px 下是否仍完整可读）。 */
const LENSES = [
  { key: 'wide', width: 1440, height: 900, scale: 1 },
  { key: 'narrow', width: 640, height: 1200, scale: 1 },
];

const browser = await chromium.launch({
  executablePath: '/usr/bin/chromium',
  headless: true,
  args: ['--no-sandbox'],
});
const report = { capturedAt: new Date().toISOString(), sides: {} };

for (const [name, base] of Object.entries(sides)) {
  report.sides[name] = {};
  for (const lens of LENSES) {
    const context = await browser.newContext({
      viewport: { width: lens.width, height: lens.height },
      deviceScaleFactor: lens.scale,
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
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    // 小地图挂上（组合根装配完成）
    await page.waitForFunction(
      () => document.querySelector('strat-minimap') !== null,
      null,
      { timeout: 120000 }
    );
    // 战场就位：Phaser 画布挂进 #battlefield
    await page.waitForFunction(
      () => {
        const host = document.querySelector('#battlefield');
        return !!host && !!host.querySelector('canvas');
      },
      null,
      { timeout: 120000 }
    );
    // 等场景把快照落位（unit.position 事件回流 → 小地图拿到坐标）
    await sleep(9000);

    const facts = await page.evaluate(() => {
      const minimap = document.querySelector('strat-minimap');
      const canvas = minimap?.shadowRoot?.querySelector('canvas');
      const rect = minimap?.getBoundingClientRect();
      const box = canvas?.getBoundingClientRect();
      return {
        minimap: rect
          ? {
              host: [Math.round(rect.left), Math.round(rect.top), Math.round(rect.width), Math.round(rect.height)],
              canvas: box
                ? [Math.round(box.left), Math.round(box.top), Math.round(box.width), Math.round(box.height)]
                : null,
            }
          : null,
        unitCount: minimap?.unitCount ?? null,
        buildingCount: minimap?.buildingCount ?? null,
        regionCount: minimap?.regionCount ?? null,
        viewport: minimap?.viewport ?? null,
        battlefieldCanvas: (() => {
          const c = document.querySelector('#battlefield canvas');
          if (!c) return null;
          const r = c.getBoundingClientRect();
          return [Math.round(r.width), Math.round(r.height)];
        })(),
      };
    });

    const suffix = `${lens.key}-${lens.width}x${lens.height}`;
    await page.screenshot({ path: `${OUT}/${name}-${suffix}-full.png` });
    // 小地图特写（裁剪元素本身）
    const minimapLocator = page.locator('strat-minimap');
    await minimapLocator.screenshot({ path: `${OUT}/${name}-${suffix}-minimap.png` });

    report.sides[name][suffix] = { facts, pageErrors: errors.slice(0, 8) };
    console.log(
      `[${name} · ${suffix}] unit=${facts.unitCount} building=${facts.buildingCount} region=${facts.regionCount} ` +
        `viewport=${JSON.stringify(facts.viewport)} errors=${errors.length}`
    );
    await context.close();
  }
}

await browser.close();
fs.writeFileSync(`${OUT}/ab-capture.json`, JSON.stringify(report, null, 2));
console.log(`取证完成：${OUT}`);
