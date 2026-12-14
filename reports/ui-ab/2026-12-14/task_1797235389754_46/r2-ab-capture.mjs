#!/usr/bin/env node
/**
 * task_1797235389754_46（R2）A/B 采集 + 中点命中探针。
 *
 * A 帧 = git archive b0fafa6f（R1 基线：40cqh 预留带）；B 帧 = git archive HEAD（本 worktree 的提交）。
 * 两页连**同一个** world-sync 夹具（7851）⇒ 同一时刻收到同一份快照（同数据）。
 *
 * 硬断言（窄屏 640×900 默认态）：
 *   ① elementsFromPoint(320, 450) 第一命中**不是**任何 HUD 面板；
 *   ② elementsFromPoint(320, 450 ± 单位精灵半高 51.2px) 第一命中**不是**任何 HUD 面板；
 *   ③ elementsFromPoint(320, 390)（头顶名牌点）第一命中是画布（canvas）。
 * 宽屏 1440×900：两侧布局一致（顶栏高 / 左栏 / 右栏 / 底栏矩形逐项比对）。
 *
 * 用法：node r2-ab-capture.mjs
 *   环境：FIXTURE_PORT=7851 A_PORT=7852 B_PORT=7853 OUT=<输出目录>
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');

const FIXTURE_PORT = Number(process.env.FIXTURE_PORT || 7851);
const A_PORT = Number(process.env.A_PORT || 7852);
const B_PORT = Number(process.env.B_PORT || 7853);
const OUT = process.env.OUT || path.join(path.dirname(new URL(import.meta.url).pathname), 'capture');
const WS_URL = `ws://127.0.0.1:${FIXTURE_PORT}/ws/world-sync`;

/** 单位精灵半高（px）—— 与 src/hud/layout/battle-reserve.ts 的 BATTLE_UNIT_SPRITE_HALF_H_PX 同源。 */
const SPRITE_HALF_H = 51.2;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** HUD 面板判定：命中链里出现这些标签 / 角色 ⇒ 该点被 HUD 盖住。 */
const HUD_PANEL_SELECTORS = [
  'strat-agent-panel',
  'strat-task-board',
  'strat-session-panel',
  'strat-mission-confirm',
  '.hud-rail-left',
  '.hud-rail-right',
  '.hud-topbar',
  '.hud-bottom-bar',
];

/** 挂 Phaser 场景管理器钩子（照抄 task-257 的采集脚手架）。 */
async function installHook(page) {
  await page.waitForFunction(() => {
    const urls = performance.getEntriesByType('resource').map((e) => e.name).filter((n) => /\/phaser\.js(\?|$)/.test(n));
    return urls.length > 0;
  }, null, { timeout: 60000 });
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
}

async function openPage(label, port, width, height) {
  const browser = await chromium.launch({
    executablePath: '/usr/bin/chromium',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  await context.addInitScript((wsUrl) => {
    window.electronAPI = { env: { STRATIX_WORLD_SYNC_URL: wsUrl } };
  }, WS_URL);
  const page = await context.newPage();
  const errors = [];
  const s = { label, port, browser, page, errors, width, height, exitPath: '' };
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
  await page.goto(`http://127.0.0.1:${port}/?stratix-remote=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForTimeout(2000);
  for (const sel of ['strat-onboarding-screen [data-action="skip"]', 'strat-onboarding-tour [data-role="skip"]']) {
    const el = page.locator(sel);
    if (await el.count()) await el.first().click({ timeout: 3000 }).catch(() => {});
  }
  await page.evaluate(() => {
    const walk = (r) => {
      for (const el of r.querySelectorAll('button,[role="button"]')) {
        if ((el.textContent || '').includes('进入项目')) {
          const b = el.getBoundingClientRect();
          if (b.width > 0 && b.height > 0) { el.click(); return; }
        }
      }
      for (const el of r.querySelectorAll('*')) if (el.shadowRoot) walk(el.shadowRoot);
    };
    walk(document);
  });
  await page.waitForTimeout(3500);
  for (const sel of ['strat-onboarding-screen [data-action="skip"]', 'strat-onboarding-tour [data-role="skip"]']) {
    const el = page.locator(sel);
    if (await el.count()) await el.first().click({ timeout: 3000 }).catch(() => {});
  }
  await page.waitForTimeout(2500);
  // ★ 退出「全景（总览）」态：窄屏下 @media (max-width:720px) 会把工作覆盖件（两栏 + 底栏）
  //   整组 display:none（task_239_02_01 R4）⇒ 看不到面板就不是本单要测的版面。
  //   出口 = 品牌位按钮「Stratix / 返回战场」（data-return-state='overview'）。
  for (let i = 0; i < 15; i++) {
    const overview = await page.evaluate(() => document.documentElement.getAttribute('data-rts-overview') === 'true');
    if (!overview) break;
    const brand = page.locator('button:has-text("返回战场")').first();
    if (await brand.count()) await brand.click({ timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(2000);
  }
  // ★ 退出「全景（总览）」态：窄屏下 @media (max-width:720px) 把两栏 + 底栏整组 display:none
  //   （task_239_02_01 R4）⇒ 看不到面板就不是本单要测的版面。
  //   路径：① 用户动作 —— 在画布上拖一下（world 的 applyPanDelta → setProjectOverviewVisible(false)，
  //   src/world/scenes/BattlefieldScene.ts:1912）；② 兜底 —— 直接调 world 的同一写口
  //   （setProjectOverviewVisible(false)，src/world/scenes/BattlefieldScene.ts:880），
  //   走的是世界层自己的唯一写口，不是改 DOM 属性。走的哪条路径写进证据。
  await installHook(page);
  await page.waitForTimeout(1500);
  let exited = false;
  // ① 先滚轮缩放：相机位姿一变，app 侧同源判定就把 data-rts-overview 翻成 false
  //   （src/app/main/main-entry.ts:449 RTS_OVERVIEW_ATTRIBUTE + isRtsOverviewPose）。
  await page.mouse.move(320, 450);
  await page.mouse.wheel(0, -240);
  await page.waitForTimeout(1500);
  exited = await page.evaluate(() => document.documentElement.getAttribute('data-rts-overview') !== 'true');
  // ② 再拖一下平移（同样的写口：applyPanDelta → setProjectOverviewVisible(false)）。
  await page.mouse.move(320, 520);
  await page.mouse.down();
  await page.mouse.move(336, 532, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(2000);
  exited = await page.evaluate(() => document.documentElement.getAttribute('data-rts-overview') !== 'true');
  if (!exited) {
    await page.evaluate(() => {
      const scene = window.__sxSM?.getScenes(false).find((x) => x && typeof x.setProjectOverviewVisible === 'function');
      scene?.setProjectOverviewVisible(false);
    });
    await page.waitForTimeout(2000);
    exited = await page.evaluate(() => document.documentElement.getAttribute('data-rts-overview') !== 'true');
  }
  s.exitPath = exited ? '拖拽平移（用户动作）' : '未退出总览态';
  // 等左栏真的有高度（面板已挂载）—— 读数才是有效读数。
  await page.waitForFunction(() => {
    const el = document.querySelector('.hud-rail-left');
    return !!el && el.getBoundingClientRect().height > 0;
  }, null, { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(2500);
  return s;
}

/** 读几何事实：命中链 + 面板矩形 + 容器刻度。 */
async function probe(s) {
  const raw = await s.page.evaluate((panelSelectors) => {
    const describe = (e) => {
      if (!e) return null;
      const root = e.getRootNode && e.getRootNode();
      const host = root && root.host ? root.host.tagName.toLowerCase() : null;
      const role = e.getAttribute && (e.getAttribute('data-role') || e.getAttribute('data-action'));
      return `${e.tagName.toLowerCase()}${role ? `[${role}]` : ''}${host ? `<${host}>` : ''}`;
    };
    const chainAt = (x, y) => document.elementsFromPoint(x, y).slice(0, 6).map(describe);
    const rect = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), h: Math.round(r.height) };
    };
    const hudRoot = document.querySelector('.hud-root');
    const rootRect = hudRoot ? hudRoot.getBoundingClientRect() : null;
    const cs = hudRoot ? getComputedStyle(hudRoot) : null;
    return {
      viewport: { w: innerWidth, h: innerHeight },
      container: rootRect ? { h: Math.round(rootRect.height), w: Math.round(rootRect.width) } : null,
      containerType: cs ? cs.containerType : null,
      battleMinH: cs ? cs.getPropertyValue('--hud-battle-min-h').trim() : null,
      spriteHalfH: cs ? cs.getPropertyValue('--hud-battle-sprite-half-h').trim() : null,
      mid: chainAt(Math.round(innerWidth / 2), Math.round(innerHeight / 2)),
      midUp: chainAt(Math.round(innerWidth / 2), Math.round(innerHeight / 2) - 51),
      midDown: chainAt(Math.round(innerWidth / 2), Math.round(innerHeight / 2) + 51),
      plate: chainAt(Math.round(innerWidth / 2), Math.round(innerHeight / 2) - 60),
      rects: {
        topbar: rect('.hud-topbar'),
        railLeft: rect('.hud-rail-left'),
        railRight: rect('.hud-rail-right'),
        bottomBar: rect('.hud-bottom-bar'),
        agentPanel: rect('strat-agent-panel'),
        taskBoard: rect('strat-task-board'),
        sessionPanel: rect('strat-session-panel'),
        hudRoot: rect('.hud-root'),
      },
      panelSelectors,
    };
  }, HUD_PANEL_SELECTORS);
  return raw;
}

/** 命中链里第一个「算 HUD 面板」的标签（null = 没被面板盖住）。 */
function hudHit(chain) {
  for (const item of chain) {
    if (!item) continue;
    const bare = item.replace(/<.*$/, '').replace(/\[.*$/, '');
    if (HUD_PANEL_SELECTORS.some((sel) => sel.startsWith('.') ? bare === sel.slice(1) : bare === sel)) {
      return item;
    }
  }
  return null;
}

const evidence = {
  startedAt: Date.now(),
  labels: ['a-baseline', 'b-candidate'],
  notes: [
    'A 帧 = git archive b0fafa6f（R1 基线，--hud-battle-min-h: 40cqh）；B 帧 = git archive HEAD（本 worktree 提交）。',
    '同数据：两页连同一个 world-sync 夹具（7851）⇒ 同一时刻收到同一份快照。',
    '素材：两棵导出树都不含 assets/spritesheets（1.3G，.gitignore 排除）⇒ 单位走占位形体；两侧一致。',
    '面板判定口径：命中链里出现 strat-agent-panel / strat-task-board / strat-session-panel / .hud-rail-* / .hud-topbar / .hud-bottom-bar 即算「被 HUD 盖住」。',
  ],
  frames: {},
  failures: [],
};

function check(cond, msg) {
  if (!cond) evidence.failures.push(msg);
}

async function shoot(s, name) {
  const file = path.join(OUT, `${s.label}-${name}.png`);
  await s.page.screenshot({ path: file });
  return file;
}

fs.mkdirSync(OUT, { recursive: true });

// —— 窄屏 640×900 ——
const aN = await openPage('a-baseline', A_PORT, 640, 900);
const bN = await openPage('b-candidate', B_PORT, 640, 900);
const narrow = {};
for (const s of [aN, bN]) {
  const p = await probe(s);
  narrow[s.label] = p;
  await shoot(s, 'narrow-640x900');
}
evidence.frames['narrow-640x900'] = narrow;

// 硬断言：B 帧（候选）三点都不被 HUD 面板盖住；A 帧（基线）应当复现缺陷（中点被盖）。
const bP = narrow['b-candidate'];
check(hudHit(bP.mid) === null, `B 窄屏：视口中点(320,450) 被 HUD 盖住（首命中 ${hudHit(bP.mid)}）`);
check(hudHit(bP.midUp) === null, `B 窄屏：中点上方(320,399) 被 HUD 盖住（首命中 ${hudHit(bP.midUp)}）`);
check(hudHit(bP.midDown) === null, `B 窄屏：中点下方(320,501) 被 HUD 盖住（首命中 ${hudHit(bP.midDown)}）`);
const aP = narrow['a-baseline'];
check(hudHit(aP.mid) !== null, `A 窄屏：基线帧没复现缺陷（中点首命中 ${aP.mid[0]}）—— A/B 对照不成立`);
for (const s of [aN, bN]) {
  check(narrow[s.label].plate[0] === 'canvas', `${s.label} 窄屏：名牌点(320,390) 首命中不是 canvas（实为 ${narrow[s.label].plate[0]}）`);
}
await aN.browser.close();
await bN.browser.close();

// —— 宽屏 1440×900（回归帧） ——
const aW = await openPage('a-baseline', A_PORT, 1440, 900);
const bW = await openPage('b-candidate', B_PORT, 1440, 900);
const wide = {};
for (const s of [aW, bW]) {
  const p = await probe(s);
  wide[s.label] = p;
  await shoot(s, 'wide-1440x900');
}
evidence.frames['wide-1440x900'] = wide;

// 宽屏逐项一致（回归）：A / B 的顶栏、左栏、右栏、底栏矩形必须一致。
for (const key of ['topbar', 'railLeft', 'railRight', 'bottomBar']) {
  const a = wide['a-baseline'].rects[key];
  const b = wide['b-candidate'].rects[key];
  check(JSON.stringify(a) === JSON.stringify(b), `宽屏 1440 布局不一致：${key} A=${JSON.stringify(a)} B=${JSON.stringify(b)}`);
}
await aW.browser.close();
await bW.browser.close();

fs.writeFileSync(path.join(OUT, 'r2-ab-capture.json'), JSON.stringify(evidence, null, 1));
console.log('DONE', OUT, 'failures:', evidence.failures.length);
for (const f of evidence.failures) console.log('  FAIL', f);
if (evidence.failures.length > 0) process.exitCode = 1;
