#!/usr/bin/env node
// M4 wave-2 探针：总览态画布上「?」小标记的世界坐标（M4 看图报 B 侧低 1px，需定性是代码引入还是动画相位）。
// 做法：进总览后隔 700ms 采两次样，列出场景里所有 text === '?' 的文字对象世界坐标与相机位姿。
// 同一页内两次采样位置在变 ⇒ 是随时间动的表现（相位差），不是布局位移。
// 用法：OUT=<dir> node ab-probe-qmarks.mjs a-master=<url> b-candidate=<url>
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');

const OUT = process.env.OUT;
const sides = Object.fromEntries(process.argv.slice(2).map((pair) => pair.split('=')));
if (!OUT || Object.keys(sides).length === 0) { console.error('usage: OUT=<dir> node ab-probe-qmarks.mjs a-master=<url> b-candidate=<url>'); process.exit(2); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const installHook = async (page) => {
  await page.waitForFunction(() => performance.getEntriesByType('resource').some((e) => /\/phaser\.js(\?|$)/.test(e.name)), null, { timeout: 60000 });
  await page.evaluate(async () => {
    const urls = performance.getEntriesByType('resource').map((e) => e.name).filter((n) => /\/phaser\.js(\?|$)/.test(n));
    const mod = await import(urls[urls.length - 1]);
    const Phaser = mod.Scenes ? mod : mod.default;
    const proto = Phaser.Scenes.SceneManager.prototype;
    if (!proto.__sxp) {
      const orig = proto.update;
      proto.update = function (...a) { window.__sxSM = this; return orig.apply(this, a); };
      proto.__sxp = true;
    }
  });
  await page.waitForFunction(() => !!window.__sxSM, null, { timeout: 30000 });
};

const SAMPLE = `(() => {
  const scene = window.__sxSM.getScenes(false).find((x) => x && typeof x.syncTasks === 'function');
  const cam = scene.cameras.main;
  const out = [];
  const walk = (obj, depth) => {
    if (!obj || depth > 6) return;
    const isText = typeof obj.text === 'string' && typeof obj.setStyle === 'function';
    if (isText && obj.text === '?') {
      const m = obj.getWorldTransformMatrix();
      out.push({ x: Math.round(m.tx * 100) / 100, y: Math.round(m.ty * 100) / 100, local: [Math.round(obj.x * 100) / 100, Math.round(obj.y * 100) / 100], depth: obj.depth, parent: obj.parentContainer ? obj.parentContainer.name || 'container' : null, alpha: obj.alpha, visible: obj.visible });
    }
    const kids = obj.list;
    if (Array.isArray(kids)) for (const k of kids) walk(k, depth + 1);
  };
  for (const child of scene.children.list) walk(child, 0);
  out.sort((a, b) => a.x - b.x || a.y - b.y);
  return { now: scene.time.now, zoom: cam.zoom, scroll: [cam.scrollX, cam.scrollY], count: out.length, marks: out.slice(0, 40) };
})()`;

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
const result = { capturedAt: new Date().toISOString(), sides: {} };
for (const [name, base] of Object.entries(sides)) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.goto(`${base}/?stratix-remote=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('[data-role="overflow"]') !== null, null, { timeout: 120000 });
  await page.waitForFunction(() => document.querySelector('[data-role="return-atlas"]')?.disabled === false, null, { timeout: 60000 }).catch(() => undefined);
  await sleep(8000);
  await installHook(page);
  await page.locator('[data-role="return-atlas"]').first().click({ timeout: 8000 });
  await sleep(3500);
  const s1 = await page.evaluate(SAMPLE);
  await sleep(700);
  const s2 = await page.evaluate(SAMPLE);
  const moved = s1.marks.filter((m, i) => s2.marks[i] && (s2.marks[i].y !== m.y || s2.marks[i].x !== m.x)).length;
  result.sides[name] = { first: s1, second: s2, movedBetweenSamples: moved };
  console.log(`[${name}] zoom=${s1.zoom} scroll=${JSON.stringify(s1.scroll.map((v) => Math.round(v * 100) / 100))} qmarks=${s1.count} movedBetweenSamples=${moved}`);
  for (const m of s1.marks.slice(0, 12)) console.log(`    x=${m.x} y=${m.y} local=${JSON.stringify(m.local)} parent=${m.parent} depth=${m.depth}`);
  await context.close();
}
fs.writeFileSync(`${OUT}/ab-probe-qmarks.json`, JSON.stringify(result, null, 1));
await browser.close();
