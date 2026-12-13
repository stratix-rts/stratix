#!/usr/bin/env node
// A 侧既有渲染问题探针（task_1797153002718_14 / mission_1796679059484_7）。
//
// 用途：对**只读专用实例** http://127.0.0.1:7723 用全新浏览器上下文取「四条视觉缺陷」的**场景事实**，
//   并把每条的可视证据（截图）落盘，供修前 / 修后成对比对。
//
// 四条：
//   ① 顶栏右上「态势 N」红色角标被屏幕右边缘切掉一半
//   ② 战场态单位精灵压在底栏（控制岛）的文字之上（画布在 HUD 之下 ⇒ 只能靠底色透出��压上来）
//   ③ 右栏会话面板右侧贴边一条细竖条
//   ④ 会话列表末行时间被下方日志面板上缘裁切
//
// 只读承诺：
//   - 不点任何会写数据的控件（不新建任务 / 不派活 / 不改配置 / 不发命令）；
//   - 唯一的行为改动是**浏览器上下文内的只读取证桩**：把 UnitLayer 的 LRU 淘汰打桩成空操作
//     （master 的纹理抖动死循环会让渲染进程 100% 占核、主线程再也无法执行 evaluate ——
//      见 reports/weak-model/task_1797153002718_14.md 的「取证环境」一节）。
//     该桩只改本浏览器进程内的内存，**不写实例的任何数据 / 配置**，也**不改仓库源码**。
//   - 相机平移只改视图（不落库），且仅用于把单位挪到底栏下方复现 ②。
//
// 用法：
//   OUT=<dir> node probe-a-side.mjs [baseUrl] [--tag before|after] [--no-patch]
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(path.join(process.cwd(), 'package.json'));
const { chromium } = require('playwright');

const OUT = process.env.OUT ?? path.join(process.cwd(), 'reports/ui-ab/2026-12-13/a-side-cleanup');
const args = process.argv.slice(2);
const base = args.find((a) => !a.startsWith('--')) ?? 'http://127.0.0.1:7723';
const tagIdx = args.indexOf('--tag');
const TAG = tagIdx >= 0 ? args[tagIdx + 1] : 'before';
const PATCH = !args.includes('--no-patch');
const widthIdx = args.indexOf('--width');
const heightIdx = args.indexOf('--height');
const VW = widthIdx >= 0 ? Number(args[widthIdx + 1]) : 1440;
const VH = heightIdx >= 0 ? Number(args[heightIdx + 1]) : 900;

fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const r2 = (n) => (typeof n === 'number' ? Math.round(n * 100) / 100 : null);

/** 装上 Phaser 场景管理器钩子 +（可选）纹理淘汰只读取证桩。 */
const installHook = async (page, patch) => {
  await page.waitForFunction(
    () => performance.getEntriesByType('resource').some((e) => /\/phaser\.js(\?|$)/.test(e.name)),
    null,
    { timeout: 30000 },
  );
  await page.evaluate(async () => {
    const urls = performance
      .getEntriesByType('resource')
      .map((e) => e.name)
      .filter((n) => /\/phaser\.js(\?|$)/.test(n));
    const mod = await import(urls[urls.length - 1]);
    const Phaser = mod.Scenes ? mod : mod.default;
    const proto = Phaser.Scenes.SceneManager.prototype;
    if (!proto.__sxp) {
      const orig = proto.update;
      proto.update = function (...a) {
        window.__sxSM = this;
        return orig.apply(this, a);
      };
      proto.__sxp = true;
    }
  });
  if (!patch) return { patched: false };
  // 轮询到 unitLayer 出现为止（通常 < 100ms），把 LRU 淘汰打桩成空操作。
  for (let i = 0; i < 100; i += 1) {
    try {
      const ok = await page.evaluate(() => {
        const sm = window.__sxSM;
        if (!sm) return false;
        const scene = sm.getScenes(false).find((s) => s && s.unitLayer);
        if (!scene) return false;
        const proto = Object.getPrototypeOf(scene.unitLayer);
        if (!proto || !proto.evictOldestSheet) return false;
        proto.evictOldestSheet = function () {
          /* 只读取证桩：跳过纹理 LRU 淘汰（master 的淘汰→重合成→再淘汰死循环会把主线程焊死） */
        };
        return true;
      });
      if (ok) return { patched: true };
    } catch {
      /* 页面正忙：下一轮再试 */
    }
    await sleep(150);
  }
  return { patched: false };
};

/** 场景事实：单位世界坐标 → 视口坐标（相机换算）。 */
const SCENE_FACTS = `(() => {
  const scene = window.__sxSM.getScenes(false).find((x) => x && typeof x.syncTasks === 'function');
  if (!scene) return { error: 'scene not found' };
  const units = scene.units ? scene.units.list() : [];
  const cam = scene.cameras.main;
  const view = cam.worldView;
  const r = (n) => (typeof n === 'number' ? Math.round(n * 100) / 100 : null);
  const unitNodes = scene.unitLayer && scene.unitLayer.nodes ? scene.unitLayer.nodes : null;
  const toScreen = (wx, wy) => ({ x: r((wx - view.x) * cam.zoom), y: r((wy - view.y) * cam.zoom) });
  return {
    zoom: r(cam.zoom),
    camWidth: cam.width, camHeight: cam.height,
    worldView: { x: r(view.x), y: r(view.y), w: r(view.width), h: r(view.height) },
    unitCount: units.length,
    sheetCount: scene.unitLayer && scene.unitLayer.sheets ? scene.unitLayer.sheets.size : null,
    units: units.map((u) => {
      const node = unitNodes ? unitNodes.get(u.id) : null;
      const p = u.position ?? (node && node.position) ?? null;
      const container = node && (node.container ?? node);
      const size = container && container.getSize ? container.getSize() : null;
      const scr = p ? toScreen(p.x, p.y) : null;
      return {
        id: u.id,
        name: u.name ?? null,
        world: p ? { x: r(p.x), y: r(p.y) } : null,
        screen: scr,
        hasSprite: !!(node && node.sprite),
        box: scr && size ? {
          x: r(scr.x - (size.width * cam.zoom) / 2),
          y: r(scr.y - (size.height * cam.zoom) / 2),
          w: r(size.width * cam.zoom),
          h: r(size.height * cam.zoom),
        } : null,
      };
    }),
  };
})()`;

/** DOM 事实：四条缺陷各自的元素矩形 / 溢出量 / 滚动余量。 */
const DOM_FACTS = `(() => {
  const r = (n) => (typeof n === 'number' ? Math.round(n * 100) / 100 : null);
  const box = (el) => {
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { x: r(b.x), y: r(b.y), w: r(b.width), h: r(b.height), right: r(b.right), bottom: r(b.bottom) };
  };
  const overflowOf = (el) => (el ? { scrollW: el.scrollWidth, clientW: el.clientWidth, scrollH: el.scrollHeight, clientH: el.clientHeight } : null);
  const style = (el, prop) => (el ? getComputedStyle(el)[prop] : null);
  /** 递归取到第一个能命中选择器的元素（含 shadow DOM）。 */
  const deep = (root, sel) => {
    const hit = root.querySelector(sel);
    if (hit) return hit;
    for (const node of root.querySelectorAll('*')) {
      if (node.shadowRoot) {
        const found = deep(node.shadowRoot, sel);
        if (found) return found;
      }
    }
    return null;
  };
  /** 递归取文本（含 shadow DOM）—— innerText 不穿影子树。 */
  const deepText = (root) => {
    let out = root.innerText ?? '';
    for (const node of root.querySelectorAll('*')) {
      if (node.shadowRoot) out += ' ' + deepText(node.shadowRoot);
    }
    return out.replace(/\\s+/g, ' ').trim();
  };

  // ① 态势角标
  const entry = document.querySelector('.hud-status-entry');
  const badge = entry ? entry.querySelector('.hud-notice-badge') : null;
  const badgeHidden = badge ? badge.hasAttribute('hidden') : null;
  const bar = document.querySelector('.hud-disclosure-bar');

  // ② 底栏（控制岛）
  const bottomBar = document.querySelector('.hud-bottom-bar');
  const bottomBody = document.querySelector('.hud-bottom-bar-body');
  const replaySlot = document.querySelector('.hud-replay-slot');

  // ③ / ④ 会话面板 + 日志抽屉
  const sessionSlot = document.querySelector('[data-role="session-panel"]');
  const sessionEl = sessionSlot ? sessionSlot.querySelector('strat-session-panel') : null;
  const rows = sessionEl && sessionEl.shadowRoot ? sessionEl.shadowRoot.querySelector('[data-role="rows"]') : null;
  const panel = sessionEl && sessionEl.shadowRoot ? sessionEl.shadowRoot.querySelector('.panel') : null;
  const rowEls = rows ? Array.from(rows.querySelectorAll('[data-role="row"]')) : [];
  const lastRow = rowEls.length ? rowEls[rowEls.length - 1] : null;
  const lastMeta = lastRow ? lastRow.querySelector('[data-role="row-meta"]') : null;
  const drawerSlot = document.querySelector('[data-role="log-drawer"]');
  const drawerEl = drawerSlot ? drawerSlot.querySelector('strat-log-drawer') : null;

  // ④ 折叠线上的行：末行元素在 DOM 里通常远在容器下方（可滚动），
  //    真正会被切半的是**折叠线上那一行**（底缘越过容器下缘的那一行）。
  const rowsBoxAll = rows ? rows.getBoundingClientRect() : null;
  const foldRow = rowsBoxAll
    ? rowEls
        .filter((r) => r.getBoundingClientRect().bottom > rowsBoxAll.bottom + 0.5)
        .sort((a, b) => a.getBoundingClientRect().bottom - b.getBoundingClientRect().bottom)[0] ?? null
    : null;
  const foldMeta = foldRow ? foldRow.querySelector('[data-role="row-meta"]') : null;
  // ② 岛身：底色画在岛身上（内容按内容长），回放条必须落在岛身的底色盒里。
  const bodyBox = bottomBody ? bottomBody.getBoundingClientRect() : null;
  const replayBox = replaySlot ? replaySlot.getBoundingClientRect() : null;

  return {
    viewport: { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio },
    item1_statusBadge: {
      entry: box(entry),
      bar: box(bar),
      badge: box(badge),
      badgeHidden: badgeHidden,
      badgeText: badge ? (badge.innerText ?? '').trim() : null,
      // >0 ⇒ 角标越过视口右缘（被屏幕边缘切掉）。
      badgeRightOverflow: badge && !badgeHidden ? r(badge.getBoundingClientRect().right - window.innerWidth) : null,
      badgeTopOverflow: badge && !badgeHidden ? r(-badge.getBoundingClientRect().top) : null,
      railRight: box(document.querySelector('.hud-rail-right')),
    },
    item2_bottomBar: {
      bottomBar: box(bottomBar),
      background: style(bottomBar, 'backgroundColor'),
      bottomBody: box(bottomBody),
      bottomBodyBackground: style(bottomBody, 'backgroundColor'),
      // 回放条顶缘是否在岛身（底色盒）之内（false ⇒ 条子画在裸画布上 ⇒ 精灵能压住它）。
      replayInsideBody: bodyBox && replayBox ? replayBox.top >= bodyBox.top - 0.5 : null,
      // 回放条顶缘高出岛框顶缘的像素数（>0 ⇒ 内容溢出岛框，画在岛框之外）。
      replayAboveIslandTop:
        bottomBar && replaySlot ? r(bottomBar.getBoundingClientRect().top - replaySlot.getBoundingClientRect().top) : null,
      replaySlot: box(replaySlot),
      replayText: replaySlot ? deepText(replaySlot).slice(0, 200) : null,
      text: bottomBar ? deepText(bottomBar).slice(0, 400) : null,
    },
    item3_sessionScrollbar: {
      sessionSlot: box(sessionSlot),
      panel: box(panel),
      rows: box(rows),
      rowsOverflow: overflowOf(rows),
      // 滚动条占宽 = offsetWidth - clientWidth（>0 ⇒ 有原生滚动条画在右边）。
      rowsScrollbarWidth: rows ? r(rows.offsetWidth - rows.clientWidth) : null,
      // 外层槽位的原生滚动条：内容溢出（scrollH > clientH）就会在槽位右缘画一条竖条。
      slotScrollbarWidth: sessionSlot ? r(sessionSlot.offsetWidth - sessionSlot.clientWidth) : null,
      slotOverflow: overflowOf(sessionSlot),
      // 外层槽位内容溢出的像素数（>0 ⇒ 槽位右缘有滚动条 ⇒ 看着像误画的一条竖线）。
      slotOverflowY: sessionSlot ? r(sessionSlot.scrollHeight - sessionSlot.clientHeight) : null,
      drawerSlot: box(drawerSlot),
      railRight: box(document.querySelector('.hud-rail-right')),
    },
    item4_lastRowClipped: {
      rowCount: rowEls.length,
      lastRow: box(lastRow),
      lastMeta: box(lastMeta),
      lastMetaText: lastMeta ? (lastMeta.innerText ?? '').trim() : null,
      rows: box(rows),
      // 末行下缘超出滚动容器下缘的像素数（>0 ⇒ 末行被容器下缘裁掉一半）。
      lastRowClippedBy: lastRow && rows ? r(lastRow.getBoundingClientRect().bottom - rows.getBoundingClientRect().bottom) : null,
      // 末行下缘越过日志槽位上缘的像素数（>0 ⇒ 被日志面板上缘裁切）。
      lastRowPastDrawerTop: lastRow && drawerSlot ? r(lastRow.getBoundingClientRect().bottom - drawerSlot.getBoundingClientRect().top) : null,
      // 折叠线上的行（底缘越过容器下缘 ⇒ 被切半）：none ⇒ 折叠线落在整行边界上。
      foldRow: box(foldRow),
      foldMeta: box(foldMeta),
      foldMetaText: foldMeta ? (foldMeta.innerText ?? '').trim() : null,
      // 折叠行被切掉的像素数（>0 ⇒ 该行被切半；0/none ⇒ 整行边界）。
      foldClippedBy: foldRow && rows ? r(foldRow.getBoundingClientRect().bottom - rows.getBoundingClientRect().bottom) : null,
      // 该行是否**骑在折叠线上**（行顶 < 容器下缘 < 行底）—— 骑上去就是被切半的那一行。
      // 整行都在折叠线以下 ⇒ 根本没露出来（不是「被切」，是「没显示」）。
      foldRowStraddles:
        foldRow && rows
          ? foldRow.getBoundingClientRect().top < rows.getBoundingClientRect().bottom - 0.5
          : false,
      // 骑线时露在折叠线下方的行高（= 被切掉的部分）。
      foldVisibleBelowFoldPx:
        foldRow && rows
          ? r(Math.max(0, foldRow.getBoundingClientRect().bottom - rows.getBoundingClientRect().bottom))
          : null,
      // 折叠线上最后一行**整行可见**的下缘 vs 容器下缘（差 ≈0 ⇒ 折叠线落在整行边界上）。
      foldWholeRowBottomDelta:
        rows && rowEls.length
          ? r(
              (rowEls.filter((x) => x.getBoundingClientRect().bottom <= rows.getBoundingClientRect().bottom + 0.5).pop()
                ?.getBoundingClientRect().bottom ?? rows.getBoundingClientRect().bottom) -
                rows.getBoundingClientRect().bottom,
            )
          : null,
      foldRowPastDrawerTop: foldRow && drawerSlot ? r(foldRow.getBoundingClientRect().bottom - drawerSlot.getBoundingClientRect().top) : null,
    },
  };
})()`;

const browser = await chromium.launch({
  executablePath: '/usr/bin/chromium',
  headless: true,
  args: ['--no-sandbox'],
});
const context = await browser.newContext({
  viewport: { width: VW, height: VH },
  deviceScaleFactor: 1,
  reducedMotion: 'reduce',
});
const page = await context.newPage();
const errors = [];
let evictions = 0;
page.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 300)}`));
page.on('console', (m) => {
  if (m.text().includes('淘汰最久未用')) evictions += 1;
});

await page.goto(`${base}/?stratix-remote=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => document.querySelector('[data-role="overflow"]') !== null, null, { timeout: 60000 });
const hook = await installHook(page, PATCH);
await sleep(7000);

const dom = await page.evaluate(DOM_FACTS);
const scene = await page.evaluate(SCENE_FACTS);

const shots = [];
const shot = async (file, opts = {}) => {
  const p = path.join(OUT, file);
  await page.screenshot({ path: p, ...opts });
  shots.push(path.basename(p));
};

/** 两个矩形相交面积（px²）。 */
const intersect = (a, b) => {
  if (!a || !b) return null;
  const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return { x: r2(ox), y: r2(oy), area: r2(Math.max(0, ox) * Math.max(0, oy)) };
};

/** 单位精灵盒 × 底栏盒 的相交。 */
const unitIslandOverlaps = (sc, island) => {
  const out = [];
  for (const u of sc.units ?? []) {
    if (!u.box || !island) continue;
    const inter = intersect(u.box, island);
    if (inter && inter.area > 0) out.push({ id: u.id, name: u.name, unit: u.box, island, inter });
  }
  return out;
};

const island = dom.item2_bottomBar.bottomBar;
const overlaps = unitIslandOverlaps(scene, island);

// —— 整屏 + 逐条取证 ——
await shot(`00-full-${TAG}-${VW}x${VH}.png`);

// ① 态势角标
// why 纵向起点取入口自己的 y（不写死 0）：窄屏布局里披露条不在顶栏同一行（y≈590），
//   写死 0 会截到顶栏、根本看不到角标。
const entryBox = dom.item1_statusBadge.entry;
if (entryBox) {
  const top = Math.max(0, entryBox.y - 24);
  await shot(`01-badge-${TAG}-topright.png`, {
    clip: { x: Math.max(0, entryBox.x - 40), y: top, width: Math.min(VW, entryBox.right - entryBox.x + 80), height: 110 },
  });
  await shot(`01-badge-${TAG}-topright-zoom4.png`, {
    clip: { x: Math.max(0, entryBox.x - 16), y: top, width: Math.min(VW, 96), height: 72 },
    scale: 'css',
  });
}

// ③ 会话面板右缘
const rowsBox = dom.item3_sessionScrollbar.rows;
if (rowsBox) {
  await shot(`03-session-${TAG}-rightedge.png`, {
    clip: { x: Math.max(0, rowsBox.right - 60), y: Math.max(0, rowsBox.y), width: 60, height: Math.min(900, rowsBox.h) },
  });
  await shot(`03-session-${TAG}-rightedge-zoom4.png`, {
    clip: { x: Math.max(0, rowsBox.right - 24), y: Math.max(0, rowsBox.y), width: 24, height: Math.min(900, Math.min(360, rowsBox.h)) },
    scale: 'css',
  });
}

// ④ 会话列表末行 + 日志面板上缘
// 截**折叠线上那一行**（被切半的就是它），不是 DOM 里最后一个行元素（那行远在容器下方，截不到）。
const foldRowBox = dom.item4_lastRowClipped.foldRow;
const lr = foldRowBox ?? dom.item4_lastRowClipped.lastRow;
const drawer = dom.item3_sessionScrollbar.drawerSlot;
if (lr && drawer) {
  const top = Math.max(0, Math.min(lr.y - 70, drawer.y - 40));
  await shot(`04-lastrow-${TAG}-clip.png`, {
    clip: { x: Math.max(0, lr.x - 24), y: top, width: Math.min(1440, lr.w + 48), height: Math.min(900, 200) },
  });
}
// ③ 会话面板**槽位右缘**（外层滚动条画在这条边上，不在 rows 右缘）
const slotBox = dom.item3_sessionScrollbar.sessionSlot;
if (slotBox) {
  await shot(`03-slot-${TAG}-rightedge.png`, {
    clip: { x: Math.max(0, slotBox.right - 40), y: Math.max(0, slotBox.y), width: 40, height: Math.min(900, slotBox.h) },
  });
}

// ② 底栏（控制岛）+ 左下角
if (island) {
  await shot(`02-bottom-${TAG}-island.png`, {
    clip: { x: Math.max(0, island.x - 60), y: Math.max(0, island.y - 60), width: Math.min(1440, island.w + 120), height: Math.min(900, island.h + 120) },
  });
}
await shot(`02-bottom-${TAG}-leftcorner.png`, { clip: { x: 0, y: 600, width: 720, height: 300 } });

// ② 复现口径：把一个单位挪到底栏正下方（只改视图，不落库），再取相交事实 + 截图。
let forced = null;
if (PATCH && scene.units && scene.units.length) {
  const target = scene.units
    .filter((u) => u.world && u.box)
    .sort((a, b) => (b.box.y + b.box.h) - (a.box.y + a.box.h))[0];
  if (target) {
    await page.evaluate(({ wx, wy }) => {
      const scene = window.__sxSM.getScenes(false).find((s) => s && typeof s.syncTasks === 'function');
      const cam = scene.cameras.main;
      const z = cam.zoom || 1;
      // 让单位落到屏幕 (island 中心 x, 底栏上沿 + 20px) 处。
      const targetX = window.innerWidth / 2;
      const targetY = window.innerHeight - 60;
      cam.centerOn(wx + (cam.width / 2 - targetX) / z, wy + (cam.height / 2 - targetY) / z);
    }, { wx: target.world.x, wy: target.world.y });
    await sleep(1500);
    const scene2 = await page.evaluate(SCENE_FACTS);
    const island2 = await page.evaluate(
      `(() => { const b = document.querySelector('.hud-bottom-bar'); const r = b.getBoundingClientRect(); return { x: Math.round(r.x*100)/100, y: Math.round(r.y*100)/100, w: Math.round(r.width*100)/100, h: Math.round(r.height*100)/100, right: Math.round(r.right*100)/100, bottom: Math.round(r.bottom*100)/100 }; })()`,
    );
    forced = { unit: target, overlaps: unitIslandOverlaps(scene2, island2), island: island2 };
    await shot(`02-bottom-${TAG}-forced-overlap.png`, {
      clip: { x: Math.max(0, island2.x - 80), y: Math.max(0, island2.y - 200), width: Math.min(1440, island2.w + 160), height: Math.min(900, island2.h + 220) },
    });
    await shot(`02-bottom-${TAG}-forced-overlap-zoom2.png`, {
      clip: { x: Math.max(0, island2.x), y: Math.max(0, island2.y - 40), width: Math.min(1440, island2.w), height: Math.min(900, island2.h + 40) },
      scale: 'css',
    });
  }
}

const result = {
  capturedAt: new Date().toISOString(),
  tag: TAG,
  base,
  viewport: { width: VW, height: VH },
  readOnlyMitigation: {
    evictionStubInstalled: hook.patched,
    evictionsSeen: evictions,
    note: '浏览器上下文内的只读取证桩（不改实例数据 / 配置、不改仓库源码）',
  },
  dom,
  scene,
  unitIslandOverlaps: overlaps,
  forcedOverlap: forced,
  shots,
  pageErrors: errors.slice(0, 10),
};
fs.writeFileSync(path.join(OUT, `probe-a-side-${TAG}.json`), JSON.stringify(result, null, 1));

console.log(JSON.stringify({
  tag: TAG,
  mitigation: result.readOnlyMitigation,
  badge: dom.item1_statusBadge,
  bottomBar: dom.item2_bottomBar,
  session: dom.item3_sessionScrollbar,
  lastRow: dom.item4_lastRowClipped,
  overlaps,
  forced: forced ? { unit: forced.unit.name, overlaps: forced.overlaps } : null,
  errors: errors.slice(0, 5),
}, null, 1));

await browser.close();
