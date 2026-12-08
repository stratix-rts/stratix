#!/usr/bin/env node
/**
 * 「历史抽屉送进可视区」A/B 取证（mission_1796734849055_11）：
 *   基线与候选同夹具、同窗口尺寸、**同一版脚本**、同一交互路径：
 *   加载 → 等面板画出会话行 → **真鼠标**点第一行 → 不滚动 → 读数 → 截右栏。
 *
 * why 真鼠标坐标点击（page.mouse.click），不用 locator.click()：
 *   locator.click() 会先把目标「滚进可视区」再点 —— 那一下滚动会把本该由面板代码负责的
 *   滚动混进测量里。坐标点击不滚屏；点之前先验「这个点确实落在行内」。
 *
 * 读什么（每一步都读，顺序固定）：
 *   ① `.drawer` 的 getBoundingClientRect、window.innerHeight；
 *   ② 抽屉竖向三等分的上 / 中 / 下点（1/6、1/2、5/6 高处）—— 在面板 ShadowRoot 上问
 *      `elementsFromPoint`，第一命中是否落在抽屉内；同时记 document 级第一命中（与派单表同口径）；
 *   ③ 各层滚动容器（抽屉往上每一层祖先 + 文档）的 scrollTop / scrollHeight / clientHeight / rect；
 *   ④ 页内 `Element.prototype.scrollIntoView` 记录器：谁调的、调时抽屉多高、入参是什么
 *      —— 「代码滚」与「布局夹紧」靠它分清。
 *   ⑤ scroll 事件记录：哪一层、何时滚到了多少。
 *
 * 步骤：pre →（首行不在首屏内时）点行前对位 preClickAligned → 点行展开 expanded → 广播 broadcast1
 *       → 用户滚走 userScroll → 再广播 broadcast2 → 再点行收起 collapsed → 切筛选 filter。
 *
 * 用法：node ab-capture.mjs <out-dir> <label> <base-url> <fixture-http-base>
 * 环境变量：AB_REDUCED_MOTION=1 ⇒ 该轮按 prefers-reduced-motion: reduce 跑。
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';

const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');

const [OUT, LABEL, BASE, FIXTURE] = process.argv.slice(2);
if (!OUT || !LABEL || !BASE || !FIXTURE) {
  console.error('usage: node ab-capture.mjs <out-dir> <label> <base-url> <fixture-http-base>');
  process.exit(2);
}
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const REDUCED = process.env.AB_REDUCED_MOTION === '1';
const SCRIPT_VERSION = 'r1 (真鼠标点第一行 → 不滚动 → 读数；广播 / 用户滚走 / 收起 / 切筛选四步验不擅自滚)';

/** 镜头：派单点名的两档。缩放 1×（只要右栏裁图，不要全屏 2× 大图）。 */
const LENSES = [
  { key: 'wide', width: 1440, height: 900 },
  { key: 'narrow', width: 640, height: 1200 },
];

const browser = await chromium.launch({
  executablePath: '/usr/bin/chromium',
  headless: true,
  args: ['--no-sandbox'],
});
const report = {
  capturedAt: new Date().toISOString(),
  label: LABEL,
  base: BASE,
  scriptVersion: SCRIPT_VERSION,
  reducedMotion: REDUCED,
  lenses: {},
};

/** 页面内公用：读抽屉几何 + 三点命中 + 各层滚动容器 + 记录器快照。 */
const readOut = (page, step) =>
  page.evaluate((stepName) => {
    const host = document.querySelector('strat-session-panel');
    const root = host?.shadowRoot ?? null;
    const drawer = root?.querySelector('[data-role="drawer"]') ?? null;
    const round = (n) => Math.round(n * 10) / 10;
    const rectOf = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { top: round(r.top), bottom: round(r.bottom), height: round(r.height), left: round(r.left), right: round(r.right) };
    };
    const describe = (el) => {
      const role = el.getAttribute?.('data-role');
      const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).join('.') : '';
      return `${el.tagName.toLowerCase()}${role ? `[${role}]` : ''}${cls ? `.${cls}` : ''}`;
    };
    const ih = window.innerHeight;
    let thirds = null;
    if (drawer) {
      const r = drawer.getBoundingClientRect();
      const x = round((r.left + r.right) / 2);
      thirds = [
        ['上', 1 / 6],
        ['中', 1 / 2],
        ['下', 5 / 6],
      ].map(([name, frac]) => {
        const y = r.top + r.height * frac;
        const shadowHit = root.elementsFromPoint(x, y)[0] ?? null;
        const docHit = document.elementsFromPoint(x, y)[0] ?? null;
        return {
          name,
          x,
          y: round(y),
          inDrawer: !!shadowHit && drawer.contains(shadowHit),
          shadowFirstHit: shadowHit ? describe(shadowHit) : null,
          docFirstHit: docHit ? describe(docHit) : null,
        };
      });
    }
    // 抽屉往上的每一层祖先（穿过 Shadow 边界）+ 文档滚动元：谁滚了、滚了多少。
    const chain = [];
    let node = drawer;
    while (node) {
      if (node.nodeType === 1) {
        const cs = getComputedStyle(node);
        const r = node.getBoundingClientRect();
        chain.push({
          el: describe(node),
          scrollTop: round(node.scrollTop),
          scrollHeight: node.scrollHeight,
          clientHeight: node.clientHeight,
          overflowY: cs.overflowY,
          rectTop: round(r.top),
          rectBottom: round(r.bottom),
        });
      }
      node = node.parentElement ?? (node.getRootNode?.()?.host ?? null);
    }
    const docEl = document.scrollingElement ?? document.documentElement;
    chain.push({
      el: 'document',
      scrollTop: round(docEl.scrollTop),
      scrollHeight: docEl.scrollHeight,
      clientHeight: docEl.clientHeight,
      overflowY: getComputedStyle(docEl).overflowY,
      rectTop: 0,
      rectBottom: ih,
    });
    const rec = window.__siv ?? { calls: [], scrollEvents: [] };
    const dRect = drawer ? drawer.getBoundingClientRect() : null;
    return {
      step: stepName,
      innerHeight: ih,
      drawer: drawer
        ? {
            ...rectOf(drawer),
            session: drawer.getAttribute('data-session'),
            entryCount: root.querySelectorAll('[data-role="entry"]').length,
            fullyInViewport: dRect.top >= 0 && dRect.bottom <= ih && dRect.height > 0,
          }
        : null,
      thirds,
      allThirdsInDrawer: thirds ? thirds.every((t) => t.inDrawer) : false,
      scrollChain: chain,
      scrollIntoViewCalls: rec.calls.length,
      sivCalls: rec.calls,
      scrollEvents: rec.scrollEvents,
      expandedRow: root?.querySelector('[data-role="row"][data-expanded="true"]')?.getAttribute('data-session') ?? null,
      firstRowSession: root?.querySelector('[data-role="row"]')?.getAttribute('data-session') ?? null,
      firstRowMeta: root?.querySelector('[data-role="row"] [data-role="row-meta"]')?.textContent ?? null,
      drawerNote: root?.querySelector('[data-role="drawer-note"]')?.textContent ?? null,
    };
  }, step);

/** 页面内：装记录器（scrollIntoView 包一层 + 捕获 scroll 事件），只观测、不改行为。 */
const installRecorder = (page) =>
  page.evaluate(() => {
    const original = Element.prototype.scrollIntoView;
    const describe = (el) => {
      const role = el.getAttribute?.('data-role');
      const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).join('.') : '';
      return `${el.tagName.toLowerCase()}${role ? `[${role}]` : ''}${cls ? `.${cls}` : ''}`;
    };
    const rec = { calls: [], scrollEvents: [] };
    window.__siv = rec;
    Element.prototype.scrollIntoView = function (arg) {
      const r = this.getBoundingClientRect();
      rec.calls.push({
        target: describe(this),
        arg: arg === undefined ? '(none)' : arg === true ? true : { ...(arg ?? {}) },
        targetHeight: Math.round(r.height * 10) / 10,
        targetTop: Math.round(r.top * 10) / 10,
        targetBottom: Math.round(r.bottom * 10) / 10,
        innerHeight: window.innerHeight,
      });
      return original.call(this, arg);
    };
    const onScroll = (ev) => {
      const t = ev.target;
      const el = t?.nodeType === 1 ? t : t?.scrollingElement ?? null;
      rec.scrollEvents.push({
        at: Math.round(performance.now()),
        who: ev.target === document ? 'document' : describe(ev.target),
        scrollTop: Math.round((el ?? ev.target)?.scrollTop ?? 0),
      });
    };
    document.addEventListener('scroll', onScroll, true);
    const root = document.querySelector('strat-session-panel')?.shadowRoot;
    if (root) root.addEventListener('scroll', onScroll, true);
  });

const shootRail = async (page, lens, tag) => {
  // 只截右栏落在视口内的那一块（不滚屏；裁剪框出视口 playwright 会抛错）。
  const clip = await page.evaluate(() => {
    const host = document.querySelector('strat-session-panel');
    const rail = host?.closest('.hud-rail-right') ?? host;
    const r = rail.getBoundingClientRect();
    const x = Math.max(0, r.left - 4);
    const y = Math.max(0, r.top - 4);
    return {
      x,
      y,
      width: Math.max(1, Math.min(r.right + 4, window.innerWidth) - x),
      height: Math.max(1, Math.min(r.bottom + 4, window.innerHeight) - y),
    };
  });
  await page.screenshot({ path: `${OUT}/${LABEL}-${lens.key}-${tag}.png`, clip });
};

const waitCount = async (page, selector, timeout) => {
  try {
    await page.waitForFunction(
      (sel) => (document.querySelector('strat-session-panel')?.shadowRoot?.querySelectorAll(sel).length ?? 0) > 0,
      selector,
      { timeout },
    );
    return true;
  } catch {
    return false;
  }
};

const broadcast = async () => {
  const res = await fetch(`${FIXTURE}/__ab/broadcast`, { method: 'POST' });
  return res.json();
};

for (const lens of LENSES) {
  const context = await browser.newContext({
    viewport: { width: lens.width, height: lens.height },
    deviceScaleFactor: 1,
    ...(REDUCED ? { reducedMotion: 'reduce' } : {}),
  });
  const lensReport = { width: lens.width, height: lens.height, reducedMotion: REDUCED, steps: {}, errors: [] };
  const errors = lensReport.errors;
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) {
      errors.push(`console: ${m.text().slice(0, 200)}`);
    }
  });
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () => document.querySelector('strat-session-panel') !== null,
    null,
    { timeout: 120000 },
  );
  await page.waitForFunction(
    () => {
      const el = document.querySelector('strat-session-panel');
      const rows = el?.shadowRoot?.querySelectorAll('[data-role="row"]');
      return !!rows && rows.length > 0;
    },
    null,
    { timeout: 120000 },
  );
  await sleep(800);
  // 与原夹具同一处理：相机停在全景时 HTML 挂 data-rts-overview —— 窄屏那条媒体查询会把整条右栏藏掉。
  // 两版都摘掉（条件对称；摘属性不改数据、不改面板自身布局）。
  await page.evaluate(() => {
    document.documentElement.removeAttribute('data-rts-overview');
  });
  await sleep(400);
  await installRecorder(page);

  lensReport.steps.pre = await readOut(page, 'pre');

  // —— 点行前的对位（只对首行不在首屏内的镜头生效）——
  // 夹具的右栏上方比专用实例多几块面板：窄屏下首行整行在首屏折叠线之下，不滚一下根本点不到。
  // 这一步是「用户先把会话列表滚到眼前」的前置动作（脚本直接设 scrollTop，不调 scrollIntoView），
  // 两侧同条件；之后的「点行 → 不滚动 → 读」才是测量段。目标位 = 首行顶落在首屏 62.5% 高处
  // （专用实例 640×1200 实测首行就在这个位置附近）。
  lensReport.preclickScroll = await page.evaluate(() => {
    const name = (el) =>
      `${el.tagName.toLowerCase()}${typeof el.className === 'string' && el.className.trim() ? `.${el.className.trim().split(/\s+/).join('.')}` : ''}`;
    const root = document.querySelector('strat-session-panel')?.shadowRoot;
    const trigger = root?.querySelector('[data-role="row"] [data-action="expand"]');
    if (!trigger) return null;
    const targetTop = window.innerHeight * 0.625;
    if (trigger.getBoundingClientRect().top - targetTop <= 0) return { moved: [], note: '首行已在目标位之上，未滚' };
    // 由外到内收集可滚祖先（先动外层：内层 .rows 自己滚改变不了它在首屏里的位置）。
    const scrollables = [];
    let node = trigger;
    while (node) {
      if (node.nodeType === 1 && node.scrollHeight > node.clientHeight) scrollables.unshift(node);
      node = node.parentElement ?? (node.getRootNode?.()?.host ?? null);
    }
    const docEl = document.scrollingElement;
    if (docEl && docEl.scrollHeight > docEl.clientHeight) scrollables.unshift(docEl);
    const moved = [];
    for (const el of scrollables) {
      const delta = trigger.getBoundingClientRect().top - targetTop;
      if (delta <= 0) break;
      const from = el.scrollTop;
      el.scrollTop = from + delta;
      moved.push({ el: name(el), from, to: el.scrollTop });
    }
    window.__siv.scrollEvents.push({ at: Math.round(performance.now()), who: '(marker) preClickAligned', scrollTop: null });
    return { moved };
  });
  await sleep(500);
  lensReport.steps.preClickAligned = await readOut(page, 'preClickAligned');

  // —— 点第一行（真鼠标坐标；不滚屏）——
  const point = await page.evaluate(() => {
    const root = document.querySelector('strat-session-panel')?.shadowRoot;
    const trigger = root?.querySelector('[data-role="row"] [data-action="expand"]');
    if (!trigger) return null;
    const r = trigger.getBoundingClientRect();
    // 点标题列靠左的位置（避开行内「中断 / 恢复」钮所在的右侧第二列）；
    // 行骑在首屏折叠线上时，点它落在视口内的那一段（仍不滚屏）。
    const x = r.left + Math.min(14, r.width / 2);
    const y = Math.max(r.top + 2, Math.min(r.top + r.height / 2, r.bottom - 2, window.innerHeight - 3));
    const hit = root.elementsFromPoint(x, y)[0] ?? null;
    return {
      x,
      y,
      session: trigger.getAttribute('data-session'),
      rowRect: { top: Math.round(r.top * 10) / 10, bottom: Math.round(r.bottom * 10) / 10 },
      pointInViewport: x >= 0 && x < window.innerWidth && y >= 0 && y < window.innerHeight,
      hitInsideTrigger: !!hit && trigger.contains(hit),
    };
  });
  lensReport.click = point;
  if (!point || !point.pointInViewport || !point.hitInsideTrigger) {
    errors.push(`click point unusable: ${JSON.stringify(point)}`);
  } else {
    await page.mouse.click(point.x, point.y);
  }
  const entriesReady = await waitCount(page, '[data-role="entry"]', 30000);
  await sleep(900);
  lensReport.steps.expanded = await readOut(page, 'expanded');
  lensReport.steps.expanded.entriesReady = entriesReady;
  await shootRail(page, lens, 'expanded');

  // —— 状态广播（不是用户动作）→ 不许擅自滚动 ——
  lensReport.broadcast1 = await broadcast();
  await sleep(700);
  lensReport.steps.broadcast1 = await readOut(page, 'broadcast1');

  // —— 用户自己滚走（脚本代用户把「被代码滚过的层」拨回 0）→ 再广播 → 必须停在用户放的位置 ——
  lensReport.userScroll = await page.evaluate(() => {
    const rec = window.__siv;
    const host = document.querySelector('strat-session-panel');
    const root = host.shadowRoot;
    const drawer = root.querySelector('[data-role="drawer"]');
    const moved = [];
    let node = drawer;
    while (node) {
      if (node.nodeType === 1 && node.scrollTop > 0) {
        moved.push({ el: node.className || node.tagName.toLowerCase(), from: node.scrollTop });
        node.scrollTop = 0;
      }
      node = node.parentElement ?? (node.getRootNode?.()?.host ?? null);
    }
    const docEl = document.scrollingElement ?? document.documentElement;
    if (docEl.scrollTop > 0) {
      moved.push({ el: 'document', from: docEl.scrollTop });
      docEl.scrollTop = 0;
    }
    // 不截断 scroll 记录（展开那几跳是证据）—— 只打一个分隔标记。
    rec.scrollEvents.push({ at: Math.round(performance.now()), who: '(marker) userScroll-begin', scrollTop: null });
    return moved;
  });
  await sleep(500);
  lensReport.steps.userScroll = await readOut(page, 'userScroll');
  lensReport.broadcast2 = await broadcast();
  await sleep(700);
  lensReport.steps.broadcast2 = await readOut(page, 'broadcast2');

  // —— 再点同一行 = 收起（不滚屏的 DOM 点击；行此时可能已被用户滚出视口）——
  await page.evaluate((sessionId) => {
    document.querySelector('strat-session-panel')?.shadowRoot
      ?.querySelector(`[data-role="row"][data-session="${sessionId}"] [data-action="expand"]`)
      ?.click();
  }, point?.session ?? '');
  await sleep(600);
  lensReport.steps.collapsed = await readOut(page, 'collapsed');
  await shootRail(page, lens, 'collapsed');

  // —— 切筛选（不是展开动作）——
  await page.evaluate(() => {
    document.querySelector('strat-session-panel')?.shadowRoot
      ?.querySelector('button[data-action="filter"][data-kind="peer_chat"]')
      ?.click();
  });
  await sleep(600);
  lensReport.steps.filter = await readOut(page, 'filter');

  report.lenses[lens.key] = lensReport;
  await context.close();
}

await browser.close();
fs.writeFileSync(`${OUT}/ab-drawer-${LABEL}${REDUCED ? '-reduced' : ''}.json`, JSON.stringify(report, null, 2));

for (const [key, lensReport] of Object.entries(report.lenses)) {
  for (const [step, m] of Object.entries(lensReport.steps)) {
    const d = m.drawer;
    console.log(
      `${LABEL} ${key}(${lensReport.width}x${lensReport.height}) ${step}` +
        ` drawer=${d ? `${d.top}-${d.bottom}/${d.height}` : 'none'}` +
        ` inVp=${d?.fullyInViewport ?? '-'} thirds=${m.thirds?.map((t) => (t.inDrawer ? '✓' : `✗(${t.docFirstHit ?? 'out'})`)).join('') ?? '-'}`
        + ` siv=${m.scrollIntoViewCalls}` +
        ` scroll=[${m.scrollChain.map((c) => `${c.el}:${c.scrollTop}/${c.scrollHeight}/${c.clientHeight}`).join(' ')}]`,
    );
  }
  console.log(`${LABEL} ${key} sivCalls=${JSON.stringify(lensReport.steps.expanded.sivCalls)}`);
  console.log(`${LABEL} ${key} preclickScroll=${JSON.stringify(lensReport.preclickScroll)}`);
  console.log(`${LABEL} ${key} userScroll=${JSON.stringify(lensReport.userScroll)} errors=${lensReport.errors.length}`);
  for (const error of lensReport.errors) console.log(`  ${error}`);
}
