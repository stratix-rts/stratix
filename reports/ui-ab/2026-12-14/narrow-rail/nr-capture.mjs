#!/usr/bin/env node
/**
 * 窄屏左栏高度约束复测 · 真浏览器取证（mission_1796754020384_1 / R2 返修）。
 *
 * 对照真实 service（7724）跑：非共享态夹具 ⇒ 选择集是**全局一份** —— 脚本对它的全部扰动只有
 *   「选中单位阿尔法 → 详情态」这一步，跑完立刻把选择集**设回首帧原值**（command.forward,
 *   unit.select set = 首帧 selection.unitIds），把对共享 service 的写入压到最小。
 *
 * 量什么（SPEC ②）：
 *   - .hud-rail-left 的 clientHeight / scrollHeight / scrollTop / 可滚余量 / overflowY / position；
 *   - 视口与外层滚动容器（document / .hud-root / .hud-mission-slot）的可滚余量；
 *   - 「派发 / 取消」在三种滚动位下的 rect、是否在视口内、**合成树命中**（elementsFromPoint
 *     逐层穿 shadowRoot，看到的顶层元素就是按钮本身才算命中）；
 *   - 看板首行（strat-task-board 影子里的 details.card--row > summary.row）同样量；
 *   - 1440×900 宽屏同量（回归对照，读数应与修复前一致）。
 *
 * R2 返修要点（上轮探针两处失效，这里修掉）：
 *   ① 上轮命中判定用 `document.elementsFromPoint` 取光 DOM 栈后逐个找 shadowRoot 穿，
 *      但 **ShadowRoot 没有 elementsFromPoint**（只有 elementFromPoint）⇒ shadowTop 恒 null
 *      ⇒ hit 恒 false。改成：document.elementFromPoint → 逐层 shadowRoot.elementFromPoint 下钻，
 *      拿到的**最深层**元素就是命中目标。
 *   ② 上轮看板首行选择器 `.hud-mission-confirm .row[data-mission-row]` 与真实 DOM 不符
 *      （真实结构：.hud-mission-slot > strat-task-board > shadow > details.card--row > summary.row）
 *      ⇒ boardRow 全程 NULL。改成真实选择器 + 兜底 details.card > summary。
 *
 * 用法：node nr-capture.mjs <out-dir> <label> <base-url>
 *   例：node nr-capture.mjs /tmp/nr-out after http://127.0.0.1:7745
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// 仓库根 = capture/ 上溯四层（reports/ui-ab/2026-12-14/narrow-rail/capture → 根）。
const REPO_ROOT = path.resolve(HERE, '../../../../..');
const require = createRequire(path.join(REPO_ROOT, 'package.json'));
const { chromium } = require('playwright');
const { WebSocket } = require('ws');

const [OUT, LABEL, BASE] = process.argv.slice(2);
if (!OUT || !LABEL || !BASE) {
  console.error('usage: node nr-capture.mjs <out-dir> <label> <base-url>');
  process.exit(2);
}
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const LENSES = [
  { key: 'wide', width: 1440, height: 900, scale: 1 },
  { key: 'narrow', width: 640, height: 1200, scale: 1 },
];

const browser = await chromium.launch({
  executablePath: '/usr/bin/chromium',
  headless: true,
  args: ['--no-sandbox'],
});

/** 另开一条 world-sync 连接：读首帧、发命令。返回首帧快照（用于还原）。 */
async function withControlWs(fn) {
  const ws = new WebSocket(BASE.replace(/^http/, 'ws') + '/ws/world-sync');
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
    setTimeout(() => reject(new Error('ws connect timeout')), 10000);
  });
  let first = null;
  ws.on('message', (m) => {
    const d = JSON.parse(String(m));
    if (!first && d.type === 'snapshot') first = d;
  });
  // 先握手再等快照：service **收 hello 才回全量快照**（协议 §重连语义），顺序不能反。
  ws.send(JSON.stringify({ type: 'hello', protocolVersion: 3, clientId: `nr-capture-${LABEL}` }));
  for (let i = 0; i < 100; i += 1) {
    if (first) break;
    await sleep(100);
  }
  if (!first) { ws.close(); throw new Error('ws 首帧快照没等到'); }
  const firstSelection = JSON.parse(JSON.stringify(first.state.selection?.unitIds ?? []));
  const firstUnitId = first.state.units?.[0]?.id ?? null;
  try {
    return await fn({
      firstUnitId,
      select: async (unitIds) => {
        ws.send(JSON.stringify({ type: 'command.forward', commandId: `nr-${Date.now()}`, command: { type: 'unit.select', mode: 'set', unitIds } }));
        await sleep(1500);
      },
      firstSelection,
    });
  } finally {
    // 还原：把选择集设回首帧原值（共享 service 是全局一份 —— 扰动最小化）。
    ws.send(JSON.stringify({ type: 'command.forward', commandId: `nr-restore-${Date.now()}`, command: { type: 'unit.select', mode: 'set', unitIds: firstSelection } }));
    await sleep(400);
    ws.close();
  }
}

const report = { capturedAt: new Date().toISOString(), label: LABEL, base: BASE, service: 'shared-7724', lenses: {} };

/** 页内探针（整段跑在页面上下文里）。 */
const PROBE = () => {
  const vp = { w: window.innerWidth, h: window.innerHeight };
  const rectOf = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      x: Math.round(r.x * 10) / 10, y: Math.round(r.y * 10) / 10,
      width: Math.round(r.width * 10) / 10, height: Math.round(r.height * 10) / 10,
      top: Math.round(r.top * 10) / 10, bottom: Math.round(r.bottom * 10) / 10,
      left: Math.round(r.left * 10) / 10, right: Math.round(r.right * 10) / 10,
    };
  };
  /** 合成树最深命中：document.elementFromPoint → 逐层 shadowRoot.elementFromPoint 下钻。 */
  const deepestAt = (x, y) => {
    let el = document.elementFromPoint(x, y);
    if (!el) return null;
    let guard = 0;
    while (el.shadowRoot && guard < 12) {
      const inner = el.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
      guard += 1;
    }
    return el;
  };
  const describe = (el) => (el ? `${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/)[0] : ''}` : null);

  const rail = document.querySelector('.hud-rail-left');
  const railBox = rectOf(rail);
  const railMetrics = rail
    ? {
        clientHeight: rail.clientHeight,
        scrollHeight: rail.scrollHeight,
        scrollTop: rail.scrollTop,
        maxScroll: rail.scrollHeight - rail.clientHeight,
        overflowY: getComputedStyle(rail).overflowY,
        position: getComputedStyle(rail).position,
      }
    : null;
  const doc = document.documentElement;
  const root = document.querySelector('.hud-root');
  const slot = document.querySelector('.hud-mission-slot');
  const island = document.querySelector('.hud-bottom-bar');

  const readBtn = (el, label) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const vis = visibleRect(el);
    // 命中点取**可见交集**的中心：元素可能被祖先裁切（几何中心落在裁切线外 ⇒ 那不是用户能点的地方）。
    const cx = vis ? (vis.left + vis.right) / 2 : r.x + r.width / 2;
    const cy = vis ? (vis.top + vis.bottom) / 2 : r.y + r.height / 2;
    const inViewport = vis
      ? vis.top >= 0 && vis.bottom <= vp.h && vis.left >= 0 && vis.right <= vp.w
      : (r.top >= 0 && r.bottom <= vp.h && r.left >= 0 && r.right <= vp.w);
    const hitEl = (vis && vis.right > vis.left && vis.bottom > vis.top) ? deepestAt(cx, cy) : null;
    const hit = !!hitEl && (hitEl === el || el.contains(hitEl) || hitEl.contains(el));
    return {
      label,
      rect: rectOf(el),
      visibleRect: vis ? { top: Math.round(vis.top * 10) / 10, bottom: Math.round(vis.bottom * 10) / 10, left: Math.round(vis.left * 10) / 10, right: Math.round(vis.right * 10) / 10 } : null,
      clipped: vis ? (vis.bottom - vis.top < r.height - 0.5 || vis.right - vis.left < r.width - 0.5) : false,
      inViewport,
      center: { cx: Math.round(cx * 10) / 10, cy: Math.round(cy * 10) / 10 },
      hit,
      hitEl: describe(hitEl),
      hitText: hitEl ? (hitEl.textContent || '').trim().slice(0, 12) : null,
    };
  };

  const panelSr = document.querySelector('strat-agent-panel')?.shadowRoot ?? null;
  const submit = panelSr?.querySelector('button[data-action="task-submit"]') ?? null;
  const cancel = panelSr?.querySelector('button[data-action="task-cancel"]') ?? null;

  // 看板首行：真实结构 .hud-mission-slot > strat-task-board > shadow。
  //   候选行 = 任务卡正面（details.card--row > summary.row / details.card > summary）、
  //            栏目标题（details.column > summary）、待办折叠区标题（details.backlog > summary）。
  //   why 要挑「视口内真正可见」的那一行：上轮探针直接取 DOM 里第一个 .card.backlog-row，
  //   但它躺在 **closed 的 details.backlog** 里（overflow:hidden）⇒ 盒子有高、像素被裁掉 ⇒
  //   命中点落在看板自己的 caption 上（div.small / div.head）。那不是行不可达，是行没露脸。
  //   口径：候选按 DOM 序逐个算它与所有裁剪祖先的**可见交集**，取第一个交集非空的行。
  const boardHost = document.querySelector('.hud-mission-slot strat-task-board');
  const boardSr = boardHost?.shadowRoot ?? null;
  const boardCandidates = boardSr
    ? [...boardSr.querySelectorAll('details.card--row > summary.row, details.card > summary, details.column > summary, details.backlog > summary')]
    : [];
  /** 元素可见交集：与所有裁剪祖先（overflow != visible）的矩形求交。
   *  why 要跨 shadow 边界：祖先链在影子根处断掉（parentElement 为 null），
   *  得用 getRootNode().host 接着往上走（影子宿主 .hud-mission-slot 才是真正裁切的那一层）。 */
  const visibleRect = (el) => {
    const r = el.getBoundingClientRect();
    let box = { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
    for (let a = el.parentElement ?? el.getRootNode()?.host ?? null; a; a = a.parentElement ?? a.getRootNode()?.host ?? null) {
      const cs = getComputedStyle(a);
      if (cs.overflowY === 'visible' && cs.overflowX === 'visible') continue;
      const ar = a.getBoundingClientRect();
      box = {
        top: Math.max(box.top, ar.top), bottom: Math.min(box.bottom, ar.bottom),
        left: Math.max(box.left, ar.left), right: Math.min(box.right, ar.right),
      };
    }
    return (box.bottom > box.top && box.right > box.left) ? box : null;
  };
  const boardPick = boardCandidates
    .map((el) => ({ el, vis: visibleRect(el) }))
    .find((x) => x.vis !== null);
  const boardRow = boardPick?.el ?? null;
  const boardRowKind = boardRow
    ? (boardRow.classList.contains('row') ? 'card--row'
      : boardRow.closest('details.column') ? 'column-summary'
      : boardRow.closest('details.backlog') ? 'backlog-summary'
      : 'card-summary')
    : null;
  const boardVis = boardPick?.vis ?? null;

  return {
    viewport: vp,
    railBox,
    rail: railMetrics,
    document: { scrollTop: doc.scrollTop, scrollHeight: doc.scrollHeight, clientHeight: doc.clientHeight, overflowY: getComputedStyle(doc).overflowY },
    root: root ? { scrollTop: root.scrollTop, scrollHeight: root.scrollHeight, clientHeight: root.clientHeight, maxScroll: root.scrollHeight - root.clientHeight, overflowY: getComputedStyle(root).overflowY } : null,
    slot: slot ? { scrollTop: slot.scrollTop, scrollHeight: slot.scrollHeight, clientHeight: slot.clientHeight, maxScroll: slot.scrollHeight - slot.clientHeight, overflowY: getComputedStyle(slot).overflowY, rect: rectOf(slot) } : null,
    island: island ? { rect: rectOf(island) } : null,
    submit: readBtn(submit, '派发'),
    cancel: readBtn(cancel, '取消'),
    boardRow: readBtn(boardRow, '看板首行'),
    boardRowKind,
    boardRowCount: boardCandidates.length,
    boardVisibleRect: boardVis
      ? { top: Math.round(boardVis.top * 10) / 10, bottom: Math.round(boardVis.bottom * 10) / 10, left: Math.round(boardVis.left * 10) / 10, right: Math.round(boardVis.right * 10) / 10 }
      : null,
    boardDiag: {
      hasBoardHost: !!boardHost,
      cards: boardSr ? boardSr.querySelectorAll('[data-task-card]').length : -1,
      backlogRows: boardSr ? boardSr.querySelectorAll('.card.backlog-row').length : -1,
      slotChildren: document.querySelector('.hud-mission-slot')?.children.length ?? -1,
    },
    formHidden: !submit || submit.getBoundingClientRect().height === 0,
  };
};

try {
  for (const lens of LENSES) {
    await withControlWs(async ({ select, firstUnitId }) => {
      const context = await browser.newContext({
        viewport: { width: lens.width, height: lens.height },
        deviceScaleFactor: lens.scale,
        reducedMotion: 'reduce',
      });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
      page.on('console', (m) => {
        if (m.type() === 'error' && !/Failed to load resource|net::ERR_|status of 404|status of 5\d\d/.test(m.text())) {
          errors.push(`console: ${m.text().slice(0, 200)}`);
        }
      });
      await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => document.querySelector('strat-agent-panel') !== null, null, { timeout: 120000 });
      // 真实 service 的首帧选择集往往是**空的**（共享环境）—— 面板此时没有单位行。
      // 不在这里等行：先经控制连接发 unit.select 造出详情态，再等行（见下方 waitDetailRows）。
      await sleep(1000);
      // 相机停在全景时窄屏媒体查询会把左栏藏掉 —— 摘掉属性（两版口径对称）。
      await page.evaluate(() => document.documentElement.removeAttribute('data-rts-overview'));
      await sleep(400);

      const lensReport = { states: {}, errors };
      const probe = () => page.evaluate(PROBE);
      /** 派发/取消/看板首行 的可滚余量：把最近的滚动容器滚到底，看目标是否随之进入视口。 */
      const scrollRailTo = (target) => page.evaluate((which) => {
        const rail = document.querySelector('.hud-rail-left');
        if (!rail) return { ok: false };
        const panelSr = document.querySelector('strat-agent-panel')?.shadowRoot ?? null;
        const boardSr = document.querySelector('.hud-mission-slot strat-task-board')?.shadowRoot ?? null;
        const el =
          which === 'submit' ? panelSr?.querySelector('button[data-action="task-submit"]') :
          which === 'cancel' ? panelSr?.querySelector('button[data-action="task-cancel"]') :
          which === 'board' ? (boardSr?.querySelector('details.card--row > summary.row') ?? boardSr?.querySelector('details.card > summary') ?? boardSr?.querySelector('details.column > summary') ?? boardSr?.querySelector('details.backlog > summary')) :
          null;
        const before = rail.scrollTop;
        const max = rail.scrollHeight - rail.clientHeight;
        if (!el || max <= 0) return { ok: true, before, after: before, max, note: el ? 'no-scroll-room' : 'target-missing' };
        const r = el.getBoundingClientRect();
        // 目标底边贴栏底（往上留 40px 余量）—— 「滚入后」的位置。
        const delta = r.bottom - (rail.getBoundingClientRect().bottom - 40);
        rail.scrollTop = Math.max(0, Math.min(max, before + delta));
        return { ok: true, before, after: rail.scrollTop, max, note: 'scrolled' };
      }, target);

      // 选中单位（控制连接首帧快照里的第一个单位）→ 详情态
      //   why 不读页面：共享 service 首帧选择集常为空，面板此时还没有行可查。
      const target = firstUnitId;
      if (!target) throw new Error('快照里没有可选择的单位');
      await select([target]);
      // 详情态判据是 `.detail`（真实数据下 `.row` 是 roster 行的类，详情态下没有 —— 夹具口径不可移植）。
      await page.waitForFunction(
        () => !!document.querySelector('strat-agent-panel')?.shadowRoot?.querySelector('.detail'),
        null,
        { timeout: 60000 },
      );
      await sleep(500);

      // ── 状态 1：详情态（表单关着）——看板首行基线读数
      lensReport.states.detail = { ...(await probe()) };
      await page.screenshot({ path: `${OUT}/${LABEL}-${lens.key}-detail.png` });
      // ── 状态 2：表单打开（真鼠标点「派任务」，两版交互同路径）
      const clicked = await page.evaluate(() => {
        const sr = document.querySelector('strat-agent-panel')?.shadowRoot ?? null;
        const btn = sr?.querySelector('button[data-action="task-open"]') ?? null;
        if (!btn) return false;
        const r = btn.getBoundingClientRect();
        const cx = r.x + r.width / 2;
        const cy = r.y + r.height / 2;
        if (cy < 0 || cy > window.innerHeight || cx < 0 || cx > window.innerWidth) return false;
        btn.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, clientX: cx, clientY: cy }));
        return true;
      });
      await sleep(600);
      lensReport.states.formOpen = { dispatchClick: clicked, ...(await probe()) };
      // 截屏（formOpen 态：窄屏看派发是否可达，宽屏做对照）
      await page.screenshot({ path: `${OUT}/${LABEL}-${lens.key}-formOpen.png` });

      // ── 状态 3：流水线模式 → 自定义流水线（表单最高的一档；SPEC 蒙太奇要 单任务/自定义流水线 两态）
      const pipClicked = await page.evaluate(() => {
        const sr = document.querySelector('strat-agent-panel')?.shadowRoot ?? null;
        const btn = sr?.querySelector('.mode-toggle[data-action="form-mode-pipeline"]') ?? null;
        if (!btn) return false;
        const r = btn.getBoundingClientRect();
        const cx = r.x + r.width / 2;
        const cy = r.y + r.height / 2;
        if (cy < 0 || cy > window.innerHeight || cx < 0 || cx > window.innerWidth) return false;
        btn.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, clientX: cx, clientY: cy }));
        return true;
      });
      await sleep(500);
      const customClicked = await page.evaluate(() => {
        const sr = document.querySelector('strat-agent-panel')?.shadowRoot ?? null;
        const btn = sr?.querySelector('button[data-action="pipeline-preset"][data-preset="custom"]') ?? null;
        if (!btn) return false;
        const r = btn.getBoundingClientRect();
        const cx = r.x + r.width / 2;
        const cy = r.y + r.height / 2;
        if (cy < 0 || cy > window.innerHeight || cx < 0 || cx > window.innerWidth) return false;
        btn.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, clientX: cx, clientY: cy }));
        return true;
      });
      await sleep(600);
      lensReport.states.pipeline = { dispatchClick: pipClicked, customClicked, ...(await probe()) };
      await page.screenshot({ path: `${OUT}/${LABEL}-${lens.key}-pipeline.png` });

      // ── 状态 4：栏滚到底（「派发 / 取消」若出视口，滚栏对位）—— 只读验证「栏可滚 + 按钮可达」
      const scrolled = await scrollRailTo('submit');
      await sleep(400);
      lensReport.states.scrolled = { railScroll: scrolled, ...(await probe()) };
      await page.screenshot({ path: `${OUT}/${LABEL}-${lens.key}-scrolled.png` });

      // ── 状态 5：看板首行滚入
      const boardScrolled = await scrollRailTo('board');
      await sleep(400);
      lensReport.states.boardScrolled = { railScroll: boardScrolled, ...(await probe()) };
      await page.screenshot({ path: `${OUT}/${LABEL}-${lens.key}-boardScrolled.png` });

      // ── 状态 6：看板首行**滚进槽位可视区**后再测命中。
      //   why 要这一步：看板首行的 getBoundingClientRect 即使被 .hud-mission-slot 裁掉也照样给
      //   布局位置（实测裁掉时命中点落在 canvas / 别的元素上）。要判「可达」得先把槽位滚到它，
      //   再做合成树命中 —— 槽位自己滚（overflow:auto），不依赖外层。
      const slotScrolled = await page.evaluate(() => {
        const slot = document.querySelector('.hud-mission-slot');
        const sr = document.querySelector('.hud-mission-slot strat-task-board')?.shadowRoot ?? null;
        const el = sr?.querySelector('details.card--row > summary.row') ?? sr?.querySelector('details.card > summary') ?? sr?.querySelector('details.column > summary') ?? sr?.querySelector('details.backlog > summary') ?? null;
        if (!slot || !el) return { ok: false, note: el ? 'slot-missing' : 'row-missing' };
        const before = slot.scrollTop;
        const rowRect = el.getBoundingClientRect();
        const slotRect = slot.getBoundingClientRect();
        const delta = rowRect.top - slotRect.top;
        slot.scrollTop = Math.max(0, Math.min(slot.scrollHeight - slot.clientHeight, before + delta));
        return { ok: true, before, after: slot.scrollTop, max: slot.scrollHeight - slot.clientHeight, note: 'slot-scrolled' };
      });
      await sleep(400);
      lensReport.states.boardInView = { slotScroll: slotScrolled, ...(await probe()) };
      await page.screenshot({ path: `${OUT}/${LABEL}-${lens.key}-boardInView.png` });

      // ── 状态 7：收场（选择集还原由 withControlWs 收尾）
      report.lenses[lens.key] = lensReport;
      await context.close();
    });
  }
} catch (err) {
  console.error('capture failed:', String(err).slice(0, 400));
  process.exitCode = 1;
} finally {
  await browser.close();
}
fs.writeFileSync(`${OUT}/nr-capture-${LABEL}.json`, JSON.stringify(report, null, 2));
console.log(`written ${OUT}/nr-capture-${LABEL}.json`);
