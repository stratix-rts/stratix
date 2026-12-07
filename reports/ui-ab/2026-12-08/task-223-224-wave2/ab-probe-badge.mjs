#!/usr/bin/env node
// M4 wave-2 A/B 探针：单位身旁待办徽标（task_223 S5）的**场景事实**（不是自称）。
//  读 Phaser 场景里的徽标记账表：谁有徽标、文案、落点相对单位锚点的偏移；与名签 / 头顶相位浮标的竖直分区；
//  进总览后徽标是否全部收起；并把镜头对到有徽标的单位上各裁一张 ×3 的图（给强视觉模型看）。
// 用法：OUT=<dir> FIXTURE=http://127.0.0.1:7751 node ab-probe-badge.mjs a-master=<url> b-candidate=<url>
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');

const OUT = process.env.OUT;
const FIXTURE = process.env.FIXTURE ?? 'http://127.0.0.1:7751';
const sides = Object.fromEntries(process.argv.slice(2).map((pair) => pair.split('=')));
if (!OUT || Object.keys(sides).length === 0) { console.error('usage: OUT=<dir> node ab-probe-badge.mjs a-master=<url> b-candidate=<url>'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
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

/** 场景事实：单位清单、徽标记账、名签 / 相位浮标节点的位置（全部是世界坐标，相对单位锚点）。 */
const SCENE_FACTS = `(() => {
  const scene = window.__sxSM.getScenes(false).find((x) => x && typeof x.syncTasks === 'function');
  if (!scene) return { error: 'scene not found' };
  const units = scene.units ? scene.units.list() : [];
  const badges = scene.taskFxLayer && scene.taskFxLayer.queuedBadges ? scene.taskFxLayer.queuedBadges : null;
  const fxNodes = scene.taskFxLayer && scene.taskFxLayer.nodes ? scene.taskFxLayer.nodes : null;
  const unitNodes = scene.unitLayer && scene.unitLayer.nodes ? scene.unitLayer.nodes : null;
  const cam = scene.cameras.main;
  const r = (n) => (typeof n === 'number' ? Math.round(n * 100) / 100 : null);
  return {
    zoom: r(cam.zoom),
    scroll: [r(cam.scrollX), r(cam.scrollY)],
    overviewVisible: scene.projectOverviewLayer ? scene.projectOverviewLayer.visible === true : null,
    unitCount: units.length,
    units: units.map((u) => {
      const p = u.position ?? (scene.unitLayer.registry.get(u.id)?.position);
      const badge = badges ? badges.get(u.id) : null;
      const un = unitNodes ? unitNodes.get(u.id) : null;
      const fx = fxNodes ? fxNodes.get(u.id) : null;
      const box = (c, extra) => {
        if (!c) return null;
        const b = c.getBounds ? c.getBounds() : null;
        return b ? { x: r(b.x - p.x), y: r(b.y - p.y), w: r(b.width), h: r(b.height), ...extra } : { x: r(c.x - p.x), y: r(c.y - p.y), ...extra };
      };
      return {
        id: u.id, name: u.name ?? null, x: r(p?.x), y: r(p?.y),
        badge: badge ? { text: badge.text.text, dx: r(badge.container.x - p.x), dy: r(badge.container.y - p.y), depth: badge.container.depth, visible: badge.container.visible, radius: 7, ...box(badge.container, {}) } : null,
        unitNode: box(un?.container ?? un, { kind: 'unit' }),
        fxNode: box(fx?.container ?? fx, { kind: 'phase-flag' }),
      };
    }),
    badgeCount: badges ? badges.size : null,
    hasBadgeApi: !!(scene.taskFxLayer && typeof scene.taskFxLayer.syncQueuedBadges === 'function'),
  };
})()`;

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
const result = { capturedAt: new Date().toISOString(), fixture: FIXTURE, sides: {} };
for (const [name, base] of Object.entries(sides)) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
  await page.goto(`${base}/?stratix-remote=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('[data-role="overflow"]') !== null, null, { timeout: 120000 });
  await page.waitForFunction(() => document.querySelector('[data-role="return-atlas"]')?.disabled === false, null, { timeout: 60000 }).catch(() => undefined);
  await sleep(8000);
  await installHook(page);
  await sleep(500);
  const battlefield = await page.evaluate(SCENE_FACTS);
  // 镜头对到每个有徽标的单位（×3），裁画布可见区中间 420×300 的一块。
  const shots = [];
  // 镜头目标按名字定（夹具给当前副本前三个单位挂了 2 / 12 / 1 条 queued）：A、B 两侧同一批单位、同一镜头，才可比。
  const TARGETS = ['拾薪', '执矩', '观澜'];
  const byName = new Map((battlefield.units ?? []).map((u) => [u.name, u]));
  const badged = TARGETS.map((n) => byName.get(n)).filter(Boolean);
  for (const [index, unit] of badged.entries()) {
    await page.evaluate(({ x, y }) => {
      const scene = window.__sxSM.getScenes(false).find((s) => s && typeof s.syncTasks === 'function');
      const cam = scene.cameras.main;
      cam.setZoom(3);
      cam.centerOn(x + 6, y - 28);
    }, { x: unit.x, y: unit.y });
    await sleep(1200);
    const file = `${OUT}/${name}-badge-${index}-${unit.badge ? unit.badge.text.replace('+', 'plus') : 'none'}-zoom3.png`;
    await page.screenshot({ path: file, clip: { x: 495, y: 270, width: 450, height: 360 } });
    shots.push(file);
  }
  // 群像：三个带徽标的单位 + 旁边一个没有徽标的单位（衡宇），看徽标在成组单位里是不是噪点。
  if (badged.length >= 2) {
    // 四个单位世界坐标 x 1408–1696、y 1200–1296：取中心 (1552, 1248)，裁 960×420 px（= 320×140 世界像素）。
    const cx = 1552;
    const cy = 1248;
    await page.evaluate(({ x, y }) => {
      const scene = window.__sxSM.getScenes(false).find((s) => s && typeof s.syncTasks === 'function');
      const cam = scene.cameras.main;
      cam.setZoom(3);
      cam.centerOn(x, y);
    }, { x: cx, y: cy });
    await sleep(1200);
    const file = `${OUT}/${name}-badge-group-zoom3.png`;
    await page.screenshot({ path: file, clip: { x: 240, y: 240, width: 960, height: 420 } });
    shots.push(file);
  }
  // 进总览：徽标必须全部收起。
  await page.locator('[data-role="return-atlas"]').first().click({ timeout: 8000 });
  await sleep(3500);
  const overview = await page.evaluate(SCENE_FACTS);
  await page.screenshot({ path: `${OUT}/${name}-overview-after-badge-zoom.png` });
  result.sides[name] = { battlefield, overview: { badgeCount: overview.badgeCount, overviewVisible: overview.overviewVisible, zoom: overview.zoom }, shots, pageErrors: errors.slice(0, 8) };
  console.log(`[${name}] api=${battlefield.hasBadgeApi} units=${battlefield.unitCount} badges=${battlefield.badgeCount} -> ${JSON.stringify((battlefield.units ?? []).filter((u) => u.badge).map((u) => [u.name, u.badge.text, u.badge.dx, u.badge.dy]))} | after overview badges=${overview.badgeCount} overviewVisible=${overview.overviewVisible} errors=${errors.length}`);
  await context.close();
}
fs.writeFileSync(`${OUT}/ab-probe-badge.json`, JSON.stringify(result, null, 1));
await browser.close();
