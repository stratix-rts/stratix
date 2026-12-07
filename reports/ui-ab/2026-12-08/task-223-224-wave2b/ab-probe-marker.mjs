#!/usr/bin/env node
// task_223 S4b A/B 探针：总览态项目标记 2.0 的**场景事实**（不是自称）。
//  读场景里项目标记层的排版结果：每张卡的屏幕矩形（世界坐标 × 相机 zoom）、文字最小字号、纹理 resolution；
//  与 HUD 各面板（顶栏 / 左右栏 / 底栏 / 小地图）的屏幕矩形求重叠面积；统计进总览的镜头补间期间重建了多少次卡片容器。
// 用法：OUT=<dir> FIXTURE=http://127.0.0.1:7751 node ab-probe-marker.mjs a-master=<url> b-candidate=<url>
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');

const OUT = process.env.OUT;
const FIXTURE = process.env.FIXTURE ?? 'http://127.0.0.1:7751';
const sides = Object.fromEntries(process.argv.slice(2).map((pair) => pair.split('=')));
if (!OUT || Object.keys(sides).length === 0) { console.error('usage: OUT=<dir> node ab-probe-marker.mjs a-master=<url> b-candidate=<url>'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const setScenario = (name) => fetch(`${FIXTURE}/__ctl/scenario`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scenario: name }) });

const LENSES = [
  { key: 'overview-few', scenario: 'few', width: 1440, height: 900 },
  { key: 'overview-many', scenario: 'many', width: 1440, height: 900 },
  { key: 'overview-few', scenario: 'few', width: 640, height: 1200, narrow: true },
  { key: 'overview-many', scenario: 'many', width: 640, height: 1200, narrow: true },
];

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

/** 给场景的 add.container 装计数器（只读观测：数进总览期间重建了多少个卡片容器）。 */
const ARM_COUNTER = `(() => {
  const scene = window.__sxSM.getScenes(false).find((x) => x && typeof x.syncTasks === 'function');
  if (scene.add.__abCounted) return;
  const orig = scene.add.container.bind(scene.add);
  scene.add.__abCount = 0;
  scene.add.container = (...a) => { scene.add.__abCount += 1; return orig(...a); };
  scene.add.__abCounted = true;
})()`;

const SCENE = `(() => {
  const scene = window.__sxSM.getScenes(false).find((x) => x && typeof x.syncTasks === 'function');
  const cam = scene.cameras.main;
  const layer = scene.projectOverviewLayer;
  if (!layer) return { error: 'no projectOverviewLayer' };
  const r = (n) => Math.round(n * 100) / 100;
  // 世界 → 视口：以相机实际看到的左上角 worldView 为准（scrollX/scrollY 是相机原点处的世界坐标，本场景原点不在左上角）。
  const vx = (wx) => (wx - cam.worldView.x) * cam.zoom;
  const vy = (wy) => (wy - cam.worldView.y) * cam.zoom;
  const camScroll = [cam.scrollX, cam.scrollY];
  const cards = (layer.layouts || []).map((l) => {
    const sx = vx(l.x);
    const sy = vy(l.y);
    return { id: l.item.instanceId, name: l.item.projectName, current: l.item.current === true, screen: { x: r(sx), y: r(sy), w: r(l.width * cam.zoom), h: r(l.height * cam.zoom) }, layoutScale: r(l.scale) };
  });
  const texts = [];
  let containers = 0;
  for (const obj of layer.objects || []) {
    const list = obj.list || [obj];
    if (obj.list) containers += 1;
    for (const child of list) {
      if (typeof child.text === 'string' && typeof child.setStyle === 'function') {
        const m = child.getWorldTransformMatrix();
        texts.push({ text: child.text, fontSize: child.style.fontSize, resolution: child.style.resolution, sx: r(vx(m.tx)), sy: r(vy(m.ty)), card: cards.find((c) => { const x = vx(m.tx); const y = vy(m.ty); return x >= c.screen.x - 1 && x <= c.screen.x + c.screen.w + 1 && y >= c.screen.y - 1 && y <= c.screen.y + c.screen.h + 1; })?.id ?? null });
      }
    }
  }
  const fontSizes = texts.map((t) => parseFloat(String(t.fontSize)));
  return { zoom: r(cam.zoom), scroll: camScroll.map(r), worldView: [r(cam.worldView.x), r(cam.worldView.y), r(cam.worldView.width), r(cam.worldView.height)], viewport: [cam.width, cam.height], visible: layer.visible === true, containersCreated: scene.add.__abCount ?? null, cardCount: cards.length, containers, minFont: fontSizes.length ? Math.min(...fontSizes) : null, textResolution: texts[0] ? texts[0].resolution : null, cards, texts, empty: layer.empty === true };
})()`;

const HUD = `(() => {
  const deep = (root, sel, out) => { for (const el of root.querySelectorAll(sel)) out.push(el); for (const el of root.querySelectorAll('*')) if (el.shadowRoot) deep(el.shadowRoot, sel, out); };
  const rr = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0 ? { x: Math.round(b.left), y: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height) } : null; };
  const pick = (sel) => { const all = []; deep(document, sel, all); return all; };
  const first = (sel) => { const all = pick(sel); return rr(all.find((el) => rr(el))); };
  return {
    viewport: [innerWidth, innerHeight],
    topbar: first('.hud-topbar'), railLeft: first('.hud-rail-left'), railRight: first('.hud-rail-right'),
    commandPanel: first('[data-role="command-panel"]'), minimap: first('strat-minimap'), replay: first('[data-role="replay"]'),
  };
})()`;

const overlap = (a, b) => {
  if (!a || !b) return 0;
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? Math.round(w * h) : 0;
};

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
const result = { capturedAt: new Date().toISOString(), fixture: FIXTURE, sides: {} };
for (const [name, base] of Object.entries(sides)) {
  result.sides[name] = {};
  for (const lens of LENSES) {
    await setScenario(lens.scenario);
    const context = await browser.newContext({ viewport: { width: lens.width, height: lens.height }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
    await page.goto(`${base}/?stratix-remote=1`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('[data-role="overflow"]') !== null, null, { timeout: 120000 });
    await page.waitForFunction(() => document.querySelector('[data-role="return-atlas"]')?.disabled === false, null, { timeout: 60000 }).catch(() => undefined);
    await sleep(8000);
    await installHook(page);
    await page.evaluate(ARM_COUNTER);
    await page.locator('[data-role="return-atlas"]').first().click({ timeout: 8000 });
    await sleep(3500);
    const scene = await page.evaluate(SCENE);
    const hud = await page.evaluate(HUD);
    const suffix = `${lens.key}-${lens.width}x${lens.height}`;
    await page.screenshot({ path: `${OUT}/${name}-${suffix}.png` });
    const overlaps = (scene.cards ?? []).map((card) => ({
      id: card.id, screen: card.screen,
      topbar: overlap(card.screen, hud.topbar), railLeft: overlap(card.screen, hud.railLeft), railRight: overlap(card.screen, hud.railRight),
      commandPanel: overlap(card.screen, hud.commandPanel), minimap: overlap(card.screen, hud.minimap),
      insideViewport: card.screen.x >= 0 && card.screen.y >= 0 && card.screen.x + card.screen.w <= lens.width && card.screen.y + card.screen.h <= lens.height,
    }));
    // 卡与卡之间的重叠面积
    let cardCard = 0;
    const cs = scene.cards ?? [];
    for (let i = 0; i < cs.length; i += 1) for (let j = i + 1; j < cs.length; j += 1) cardCard += overlap(cs[i].screen, cs[j].screen);
    result.sides[name][suffix] = { scene, hud, overlaps, cardCardOverlap: cardCard, pageErrors: errors.slice(0, 8) };
    const sizes = [...new Set((scene.cards ?? []).map((c) => `${c.screen.w}x${c.screen.h}`))].join(',');
    const hidden = overlaps.filter((o) => o.topbar + o.railLeft + o.railRight + o.commandPanel + o.minimap > 0 || !o.insideViewport).length;
    console.log(`[${name} · ${suffix}] zoom=${scene.zoom} cards=${scene.cardCount} sizes=[${sizes}] minFont=${scene.minFont} res=${scene.textResolution} rebuilt=${scene.containersCreated} cardCard=${cardCard} underHUD=${hidden} errors=${errors.length}`);
    await context.close();
  }
}
fs.writeFileSync(`${OUT}/ab-probe-marker.json`, JSON.stringify(result, null, 1));
await browser.close();
