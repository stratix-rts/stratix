#!/usr/bin/env node
// mission_1796649463041_3 K4（待办区默认折叠 + 分层 + 被阻断行行级标识）A/B 截图 + 机器事实。
// 由 ab-capture-backlog.mjs（K2 / K3 版）改写：B 侧待办区现在**默认折叠**，所以每个场景多量三态 ——
//   默认（折叠）、点标题行展开、点「展开全部」；并多截「看板顶部 2 倍」看分层（待办区 /「角色任务」标题 / 第一列）。
// 镜头：1400×900、640×1200、1400×2000（都截视口内可见区，不做超长元素的整元素拼接）。
// 用法：OUT=<dir> [SIDES=a-master:7741,b-candidate:7742] [SCENARIOS=real,empty,edge] [FIXTURE=7761] node ab-capture-backlog-k4.mjs
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');

const OUT = process.env.OUT;
fs.mkdirSync(OUT, { recursive: true });
const SIDES = (process.env.SIDES ?? 'a-master:7741,b-candidate:7742').split(',').map((s) => {
  const [label, port] = s.split(':');
  return { label, port: Number(port) };
});
const SCENARIOS = (process.env.SCENARIOS ?? 'real,empty,edge').split(',');
const FIXTURE = Number(process.env.FIXTURE ?? 7761);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const boardReady = () => {
  const board = document.querySelector('strat-task-board');
  const root = board?.shadowRoot;
  if (!root) return false;
  if (root.querySelectorAll('[data-role="column"]').length !== 4) return false;
  if (root.querySelector('[data-role="loading"], [data-role="error"]')) return false;
  return /\d+ 条真实任务结果/.test(root.querySelector('[data-role="summary"]')?.textContent ?? '');
};

/** 看板 + 待办区的机器事实（在页面里跑）。A 没有待办区 ⇒ backlog = null。 */
const collectFacts = () => {
  const round = (r) => ({ x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) });
  const px = (v) => Math.round(parseFloat(v) * 100) / 100;
  const board = document.querySelector('strat-task-board');
  const root = board.shadowRoot;
  const host = board.parentElement;
  const panel = root.querySelector('.panel');
  const cs = getComputedStyle(panel);
  const pr = panel.getBoundingClientRect();
  const contentLeft = pr.left + parseFloat(cs.paddingLeft) + parseFloat(cs.borderLeftWidth);
  const contentRight = pr.right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth);
  const columns = root.querySelector('[data-role="columns"]');
  const backlog = root.querySelector('[data-role="backlog"]');
  const rowsBox = root.querySelector('[data-role="backlog-rows"]');
  const out = {
    viewport: { w: window.innerWidth, h: window.innerHeight },
    host: { rect: round(host.getBoundingClientRect()), scrollW: host.scrollWidth, clientW: host.clientWidth, scrollH: host.scrollHeight, clientH: host.clientHeight },
    board: round(board.getBoundingClientRect()),
    panel: { rect: round(pr), contentLeft: Math.round(contentLeft), contentRight: Math.round(contentRight), scrollW: panel.scrollWidth, clientW: panel.clientWidth },
    summary: root.querySelector('[data-role="summary"]')?.textContent ?? null,
    columns: columns ? round(columns.getBoundingClientRect()) : null,
    columnsAfterBoardTop: columns ? Math.round(columns.getBoundingClientRect().top - board.getBoundingClientRect().top) : null,
    backlog: null,
  };
  // 四个列标题在槽位内看不看得全（M4 上一轮：待办区展开后「已完成 / 异常阻断」标题掉出看板可视区）。
  const hostRect = host.getBoundingClientRect();
  out.columnHeaders = [...root.querySelectorAll('[data-role="column"]')].map((col) => {
    const header = col.querySelector('summary');
    const r = header.getBoundingClientRect();
    return {
      title: (header.textContent ?? '').replace(/\s+/g, ' ').trim(),
      top: Math.round(r.top),
      bottom: Math.round(r.bottom),
      fullyVisible: r.top >= hostRect.top - 1 && r.bottom <= hostRect.bottom + 1,
      cut: r.top < hostRect.bottom && r.bottom > hostRect.bottom,
    };
  });
  if (!backlog) return out;
  const describeRow = (row) => {
    const r = row.getBoundingClientRect();
    const title = row.querySelector('[data-role="backlog-title"]');
    const status = row.querySelector('[data-role="backlog-status"]');
    const chip = row.querySelector('[data-role="backlog-priority"]');
    const time = row.querySelector('[data-role="backlog-time"]');
    const textEls = [chip, title, status, time, ...row.querySelectorAll('button')].filter(Boolean);
    return {
      missionId: row.getAttribute('data-mission-id'),
      priority: row.getAttribute('data-priority'),
      blocked: row.getAttribute('data-blocked'),
      title: title?.textContent ?? null,
      status: status?.textContent ?? null,
      statusTitle: status?.getAttribute('title') ?? null,
      time: time?.textContent ?? null,
      actions: [...row.querySelectorAll('button[data-action]')].map((b) => `${b.getAttribute('data-action')}${b.disabled ? ':disabled' : ''}`),
      rect: round(r),
      insideContentBox: r.right <= contentRight + 1 && r.left >= contentLeft - 1,
      rowScrollW: row.scrollWidth,
      rowClientW: row.clientWidth,
      titleEllipsis: title ? title.scrollWidth > title.clientWidth + 1 : null,
      statusEllipsis: status ? status.scrollWidth > status.clientWidth + 1 : null,
      minFontPx: Math.min(...textEls.map((el) => px(getComputedStyle(el).fontSize))),
      chip: chip ? { color: getComputedStyle(chip).color, border: getComputedStyle(chip).borderColor, rect: round(chip.getBoundingClientRect()) } : null,
      statusColor: status ? getComputedStyle(status).color : null,
      titleColor: title ? getComputedStyle(title).color : null,
      rowBoxShadow: getComputedStyle(row).boxShadow,
      rowBorderLeft: getComputedStyle(row).borderLeftColor,
      titleRect: title ? round(title.getBoundingClientRect()) : null,
      statusRect: status ? round(status.getBoundingClientRect()) : null,
      actionsRect: (() => { const a = row.querySelector('.backlog-actions'); return a ? round(a.getBoundingClientRect()) : null; })(),
    };
  };
  const rows = [...root.querySelectorAll('[data-role="backlog-row"]')];
  out.backlog = {
    open: backlog.open,
    rect: round(backlog.getBoundingClientRect()),
    count: root.querySelector('[data-role="backlog-count"]')?.textContent ?? null,
    note: root.querySelector('[data-role="backlog-note"]')?.textContent ?? null,
    emptyText: rowsBox?.querySelector('[data-role="backlog-empty"]')?.textContent ?? null,
    rendered: rows.length,
    expand: (() => { const b = root.querySelector('[data-role="backlog-expand"]'); return b ? { text: b.textContent, rect: round(b.getBoundingClientRect()) } : null; })(),
    beforeColumns: !!(backlog.compareDocumentPosition(columns) & Node.DOCUMENT_POSITION_FOLLOWING),
    rowsBoxScrollW: rowsBox?.scrollWidth ?? null,
    rowsBoxClientW: rowsBox?.clientWidth ?? null,
    rowsBoxScrollH: rowsBox?.scrollHeight ?? null,
    rowsBoxClientH: rowsBox?.clientHeight ?? null,
    rowsBoxOverflowY: rowsBox ? getComputedStyle(rowsBox).overflowY : null,
    rowsBoxMaxHeight: rowsBox ? getComputedStyle(rowsBox).maxHeight : null,
    foot: (() => { const f = root.querySelector('[data-role="backlog-foot"]'); return f ? { html: f.innerHTML, rect: round(f.getBoundingClientRect()), children: f.children.length } : null; })(),
    rows: rows.map(describeRow),
    summaryRect: (() => { const s = backlog.querySelector('summary'); return s ? round(s.getBoundingClientRect()) : null; })(),
    summaryText: backlog.querySelector('summary')?.textContent ?? null,
    caret: (() => { const c = root.querySelector('[data-role="backlog-caret"]'); return c ? getComputedStyle(c, '::before').content : null; })(),
    noteRect: (() => { const n = root.querySelector('[data-role="backlog-note"]'); return n ? round(n.getBoundingClientRect()) : null; })(),
    noteVisible: (() => { const n = root.querySelector('[data-role="backlog-note"]'); return n ? n.getBoundingClientRect().height > 0 : null; })(),
    caption: (() => { const c = root.querySelector('[data-role="columns-caption"]'); return c ? { text: c.textContent, rect: round(c.getBoundingClientRect()), insideBacklog: backlog.contains(c) } : null; })(),
    borderLeft: `${getComputedStyle(backlog).borderLeftWidth} ${getComputedStyle(backlog).borderLeftColor}`,
    rowsOutsideContentBox: rows.filter((row) => !(row.getBoundingClientRect().right <= contentRight + 1 && row.getBoundingClientRect().left >= contentLeft - 1)).length,
    minFontPx: rows.length ? Math.min(...rows.map((row) => describeRow(row).minFontPx)) : null,
    chipColors: Object.fromEntries(['P0', 'P1', 'P2', 'P3'].map((p) => {
      const el = root.querySelector(`[data-role="backlog-priority"][data-priority="${p}"]`);
      return [p, el ? getComputedStyle(el).color : null];
    })),
  };
  out.ok = out.backlog.rowsOutsideContentBox === 0
    && (out.backlog.rowsBoxScrollW ?? 0) <= (out.backlog.rowsBoxClientW ?? 0) + 1
    && out.host.scrollW <= out.host.clientW + 1
    && out.panel.scrollW <= out.panel.clientW + 1;
  return out;
};

/** 看板槽位在当前视口内的可见矩形（空矩形返回 null）。 */
const slotClip = () => {
  const host = document.querySelector('strat-task-board').parentElement;
  const r = host.getBoundingClientRect();
  const top = Math.max(r.top, 0);
  const bottom = Math.min(r.bottom, window.innerHeight);
  if (bottom <= top || r.width <= 0) return null;
  return { x: Math.round(r.left), y: Math.round(top), width: Math.round(r.width), height: Math.round(bottom - top) };
};

const setScenario = async (name) => {
  const res = await fetch(`http://127.0.0.1:${FIXTURE}/__ctl/scenario`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
  return res.json();
};

const openPage = async (context, port, needBacklog) => {
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    if (/Failed to load resource/.test(text)) return; // 素材 404 与看板无关
    errors.push(`console: ${text.slice(0, 200)}`);
  });
  await page.goto(`http://127.0.0.1:${port}/?stratix-remote=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(boardReady, null, { timeout: 120000 });
  if (needBacklog) {
    await page.waitForFunction(() => !!document.querySelector('strat-task-board')?.shadowRoot?.querySelector('[data-role="backlog"]'), null, { timeout: 15000 });
  }
  await sleep(3500);
  return { page, errors };
};

const evidence = { capturedAt: new Date().toISOString(), sides: {} };
/** 板顶裁片：槽位顶部 460px（看得到待办区、「角色任务」标题与第一列）。 */
const topClip = () => {
  const host = document.querySelector('strat-task-board').parentElement;
  const r = host.getBoundingClientRect();
  const top = Math.max(r.top, 0);
  const bottom = Math.min(r.top + 460, window.innerHeight, r.bottom);
  if (bottom <= top || r.width <= 0) return null;
  return { x: Math.round(r.left), y: Math.round(top), width: Math.round(r.width), height: Math.round(bottom - top) };
};

for (const side of SIDES) {
  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
  const record = { scenarios: {}, errors: [] };
  evidence.sides[side.label] = record;

  // 先探一次：这版有没有待办区（A = master 没有）。
  await setScenario('real');
  {
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    await context.addInitScript(() => { try { localStorage.setItem('stratix.onboarding.tour.done', '1'); } catch { /* 隐私模式 */ } });
    const { page, errors } = await openPage(context, side.port, false);
    record.hasBacklog = await page.evaluate(() => !!document.querySelector('strat-task-board')?.shadowRoot?.querySelector('[data-role="backlog"]'));
    record.errors.push(...errors);
    await context.close();
  }

  for (const scenario of SCENARIOS) {
    await setScenario(scenario);
    const sc = { shots: [], clips: {} };
    record.scenarios[scenario] = sc;
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    await context.addInitScript(() => { try { localStorage.setItem('stratix.onboarding.tour.done', '1'); } catch { /* 隐私模式 */ } });
    const { page, errors } = await openPage(context, side.port, record.hasBacklog);
    const shot = async (name, full) => {
      const file = `${side.label}-${scenario}-${name}.png`;
      if (full) await page.screenshot({ path: `${OUT}/${file}` });
      else {
        const clip = await page.evaluate(slotClip);
        if (!clip) { sc.clips[name] = null; return; }
        await page.screenshot({ path: `${OUT}/${file}`, clip });
        sc.clips[name] = clip;
      }
      sc.shots.push(file);
    };
    const backlogIsOpen = () => page.evaluate(() => document.querySelector('strat-task-board').shadowRoot.querySelector('[data-role="backlog"]').open === true);
    const openBacklog = async () => {
      const summary = page.locator('strat-task-board [data-role="backlog"] > summary');
      if (!record.hasBacklog || !(await summary.count())) return false;
      if (!(await backlogIsOpen())) { await summary.first().click(); await sleep(700); }
      return true;
    };

    // ① 默认态（B 侧折叠）：三档视口各量一次、各截一张。
    const steps = [
      ['1400x900', { width: 1400, height: 900 }],
      ['640x1200', { width: 640, height: 1200 }],
      ['1400x2000', { width: 1400, height: 2000 }],
    ];
    for (const [name, viewport] of steps) {
      await page.setViewportSize(viewport);
      await sleep(name === '1400x900' ? 300 : 1500);
      sc[name] = await page.evaluate(collectFacts);
      await shot(`full-${name}`, true);
      await shot(`slot-${name}`, false);
    }

    if (record.hasBacklog) {
      // ② 点标题行展开待办区（1400×2000，看全）。展开态的各档截图一律在点「展开全部」**之前**拍：
      //    点过「展开全部」之后底栏按钮就没了、行盒也 50+ 行 —— 那是另一个状态，不是「用户刚点开」的样子
      //    （2026-12-08 M4 看图时把「没有底栏按钮 / 行盒顶部残片」当成了缺陷，其实是上一版探针的拍摄顺序问题）。
      await page.setViewportSize({ width: 1400, height: 2000 });
      await sleep(800);
      await openBacklog();
      sc.opened = await page.evaluate(collectFacts);
      await shot('slot-1400x2000-opened', false);
      await page.setViewportSize({ width: 1400, height: 900 });
      await sleep(1200);
      sc['1400x900-opened'] = await page.evaluate(collectFacts);
      await shot('full-1400x900-opened', true);
      await shot('slot-1400x900-opened', false);
      await page.setViewportSize({ width: 640, height: 1200 });
      await sleep(1200);
      sc['640x1200-opened'] = await page.evaluate(collectFacts);
      await shot('full-640x1200-opened', true);
      // ③ 回到 1400×2000：点「展开全部」+ 交互取证（点过之后底栏按钮消失、行盒变成全量）。
      await page.setViewportSize({ width: 1400, height: 2000 });
      await sleep(1200);
      if (scenario !== 'empty') {
        const expand = page.locator('strat-task-board [data-role="backlog-expand"]');
        if (await expand.count()) {
          const logMark = Date.now();
          await expand.first().click();
          await sleep(900);
          sc.expanded = await page.evaluate(collectFacts);
          await shot('slot-1400x2000-expanded', false);
          sc.expandClickedAt = logMark;
        }
        // 交互：第一条可确认行点「确认」、末尾一条点「撤掉」（命令只进夹具日志）。
        const firstConfirm = page.locator('strat-task-board [data-role="backlog-confirm"]').first();
        if (await firstConfirm.count()) {
          sc.interaction = sc.interaction ?? {};
          sc.interaction.confirmClickedAt = Date.now();
          sc.interaction.confirmMissionId = await firstConfirm.getAttribute('data-mission-id');
          await firstConfirm.click();
          await sleep(700);
        }
        const lastCancel = page.locator('strat-task-board [data-role="backlog-cancel"]').last();
        if (await lastCancel.count()) {
          sc.interaction = sc.interaction ?? {};
          sc.interaction.cancelClickedAt = Date.now();
          sc.interaction.cancelMissionId = await lastCancel.getAttribute('data-mission-id');
          await lastCancel.click();
          await sleep(700);
        }
      }
    }
    record.errors.push(...errors.slice(0, 6));
    await context.close();
  }

  // 2 倍像素密度：读小字、看分层。A 侧（没有待办区）截整块看板与板顶；B 侧每个截 默认（折叠）/ 展开 两态。
  if (process.env.ZOOM !== '0') {
    const newContext = async () => {
      const context = await browser.newContext({ viewport: { width: 1400, height: 2000 }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
      await context.addInitScript(() => { try { localStorage.setItem('stratix.onboarding.tour.done', '1'); } catch { /* 隐私模式 */ } });
      return context;
    };
    if (!record.hasBacklog) {
      await setScenario('real');
      const context = await newContext();
      const { page, errors } = await openPage(context, side.port, false);
      const sc = record.scenarios.real;
      const file = `${side.label}-real-board-x2.png`;
      await page.locator('strat-task-board .panel').first().screenshot({ path: `${OUT}/${file}` });
      sc.shots.push(file);
      const clip = await page.evaluate(topClip);
      if (clip) { const f2 = `${side.label}-real-top-x2.png`; await page.screenshot({ path: `${OUT}/${f2}`, clip }); sc.shots.push(f2); sc.clips['top-x2'] = clip; }
      record.errors.push(...errors.slice(0, 4));
      await context.close();
    } else {
      for (const scenario of SCENARIOS) {
        await setScenario(scenario);
        const context = await newContext();
        const { page, errors } = await openPage(context, side.port, true);
        const sc = record.scenarios[scenario];
        const region = page.locator('strat-task-board [data-role="backlog"]');
        let file = `${side.label}-${scenario}-backlog-closed-x2.png`;
        await region.first().screenshot({ path: `${OUT}/${file}` });
        sc.shots.push(file);
        let clip = await page.evaluate(topClip);
        if (clip) { file = `${side.label}-${scenario}-top-closed-x2.png`; await page.screenshot({ path: `${OUT}/${file}`, clip }); sc.shots.push(file); sc.clips['top-closed-x2'] = clip; }
        const summary = page.locator('strat-task-board [data-role="backlog"] > summary');
        await summary.first().click();
        await sleep(900);
        file = `${side.label}-${scenario}-backlog-open-x2.png`;
        await region.first().screenshot({ path: `${OUT}/${file}` });
        sc.shots.push(file);
        sc.openX2 = await page.evaluate(collectFacts);
        // 压测场景：把滚动盒下移一行（行距 52 + 间距 4），让第 5 行（被阻断行）完整露出来 ——
        // 它的状态行与「确认」按钮要能验收（M4：半行被底栏挡住时「按钮观感未验证」）。
        if (scenario === 'edge') {
          await page.evaluate(() => { document.querySelector('strat-task-board').shadowRoot.querySelector('[data-role="backlog-rows"]').scrollTop = 56; });
          await sleep(600);
          file = `${side.label}-${scenario}-backlog-open-scrolled-x2.png`;
          await region.first().screenshot({ path: `${OUT}/${file}` });
          sc.shots.push(file);
          sc.scrolledX2 = await page.evaluate(collectFacts);
        }
        clip = await page.evaluate(topClip);
        if (clip) { file = `${side.label}-${scenario}-top-open-x2.png`; await page.screenshot({ path: `${OUT}/${file}`, clip }); sc.shots.push(file); sc.clips['top-open-x2'] = clip; }
        record.errors.push(...errors.slice(0, 4));
        await context.close();
      }
    }
  }
  await browser.close();
}
fs.writeFileSync(`${OUT}/ab-capture-backlog-k4.json`, JSON.stringify(evidence, null, 1));
for (const [label, r] of Object.entries(evidence.sides)) {
  const line = { label, hasBacklog: r.hasBacklog, errors: r.errors };
  for (const [name, sc] of Object.entries(r.scenarios)) {
    const pick = (k) => sc[k]?.backlog;
    const brief = (b) => (b ? { open: b.open, h: b.rect.h, count: b.count, note: b.note, noteVisible: b.noteVisible, summaryH: b.summaryRect?.h ?? null, caret: b.caret, rendered: b.rendered, expand: b.expand?.text ?? null, caption: b.caption?.text ?? null, borderLeft: b.borderLeft, colsTop: null } : null);
    const d = sc['1400x900'];
    line[name] = {
      '1400x900': { ...brief(d?.backlog), colsTop: d?.columnsAfterBoardTop ?? null, boardH: d?.board?.h ?? null, slotH: d?.host?.rect?.h ?? null, ok: d?.ok ?? null, headersVisible: d?.columnHeaders?.filter((h) => h.fullyVisible).length ?? null, headersCut: d?.columnHeaders?.filter((h) => h.cut).map((h) => h.title) ?? null },
      '640x1200': { ...brief(sc['640x1200']?.backlog), colsTop: sc['640x1200']?.columnsAfterBoardTop ?? null, boardH: sc['640x1200']?.board?.h ?? null, ok: sc['640x1200']?.ok ?? null, headersVisible: sc['640x1200']?.columnHeaders?.filter((h) => h.fullyVisible).length ?? null },
      '1400x900-opened': { ...brief(sc['1400x900-opened']?.backlog), colsTop: sc['1400x900-opened']?.columnsAfterBoardTop ?? null, boardH: sc['1400x900-opened']?.board?.h ?? null, headersVisible: sc['1400x900-opened']?.columnHeaders?.filter((h) => h.fullyVisible).length ?? null, headersCut: sc['1400x900-opened']?.columnHeaders?.filter((h) => h.cut).map((h) => h.title) ?? null },
      '640x1200-opened': { ...brief(sc['640x1200-opened']?.backlog), colsTop: sc['640x1200-opened']?.columnsAfterBoardTop ?? null, boardH: sc['640x1200-opened']?.board?.h ?? null },
      opened: { h: sc.opened?.backlog?.rect.h ?? null, rowsBoxH: sc.opened?.backlog?.rowsBoxClientH ?? null, foot: sc.opened?.backlog?.foot?.rect ?? null, rendered: sc.opened?.backlog?.rendered ?? null, minFont: sc.opened?.backlog?.minFontPx ?? null, ok: sc.opened?.ok ?? null },
      expandedRows: sc.expanded?.backlog?.rendered ?? null,
      blocked: (sc.opened?.backlog?.rows ?? []).filter((row) => row.blocked === 'true').map((row) => ({ title: row.title, status: row.status, titleColor: row.titleColor, boxShadow: row.rowBoxShadow, actions: row.actions })),
      interaction: sc.interaction ?? null,
      shots: sc.shots.length,
    };
  }
  console.log(JSON.stringify(line));
}
