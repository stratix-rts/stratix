#!/usr/bin/env node
// mission_1796649463041_3（任务看板「待办（编组任务）」区）A/B 截图 + 机器事实。
// 同一份数据（夹具 7761，场景 real / empty / edge）在两版任务看板（<strat-task-board>）上的同一组镜头：
//   1400×900（默认视口）、640×1200（窄屏）、1400×2000（看全待办区）—— 都截视口内的真实可见区，
//   不做超出视口的整元素拼接（超长元素的整元素截图会出空白，不可信）。
// 另起 2 倍像素密度的一轮，只对待办区做元素截图（给评审读小字）。
// 机器事实：每行的几何 / 字号 / 颜色 / 省略号、横向溢出断言、四列被推下去的距离、按钮清单；
// 交互：点「确认」「撤掉」后夹具记到的 command.forward（夹具只记账、不转发）。
// 用法：OUT=<dir> [SIDES=a-master:7741,b-candidate:7742] [SCENARIOS=real,empty,edge] [FIXTURE=7761] node ab-capture-backlog.mjs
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
      actions: [...row.querySelectorAll('button[data-action]')].map((b) => b.getAttribute('data-action')),
      rect: round(r),
      insideContentBox: r.right <= contentRight + 1 && r.left >= contentLeft - 1,
      rowScrollW: row.scrollWidth,
      rowClientW: row.clientWidth,
      titleEllipsis: title ? title.scrollWidth > title.clientWidth + 1 : null,
      statusEllipsis: status ? status.scrollWidth > status.clientWidth + 1 : null,
      minFontPx: Math.min(...textEls.map((el) => px(getComputedStyle(el).fontSize))),
      chip: chip ? { color: getComputedStyle(chip).color, border: getComputedStyle(chip).borderColor, rect: round(chip.getBoundingClientRect()) } : null,
      statusColor: status ? getComputedStyle(status).color : null,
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
    // 展开全部（只在有折叠、且当前是 real / edge 场景时有按钮）
    if (record.hasBacklog && scenario !== 'empty') {
      await page.setViewportSize({ width: 1400, height: 2000 });
      await sleep(800);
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
      // 折叠态的待办区：把 details 收起再量四列位置（用户可以自己收起）
      const summary = page.locator('strat-task-board [data-role="backlog"] > summary');
      if (await summary.count()) {
        await summary.first().click();
        await sleep(700);
        sc.collapsedDetails = await page.evaluate(collectFacts);
        await shot('slot-1400x2000-details-closed', false);
      }
    }
    record.errors.push(...errors.slice(0, 6));
    await context.close();
  }

  // 2 倍像素密度：有待办区的一侧对待办区做元素截图；没有的一侧（A）对整块看板面板做，视口 1400×2000，元素完全在视口内。
  if (!record.hasBacklog && process.env.ZOOM !== '0') {
    await setScenario('real');
    const context = await browser.newContext({ viewport: { width: 1400, height: 2000 }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
    await context.addInitScript(() => { try { localStorage.setItem('stratix.onboarding.tour.done', '1'); } catch { /* 隐私模式 */ } });
    const { page, errors } = await openPage(context, side.port, false);
    const sc = record.scenarios.real;
    const file = `${side.label}-real-board-x2.png`;
    await page.locator('strat-task-board .panel').first().screenshot({ path: `${OUT}/${file}` });
    sc.shots.push(file);
    record.errors.push(...errors.slice(0, 4));
    await context.close();
  }
  if (record.hasBacklog && process.env.ZOOM !== '0') {
    for (const scenario of SCENARIOS) {
      if (scenario === 'empty') continue;
      await setScenario(scenario);
      const context = await browser.newContext({ viewport: { width: 1400, height: 2000 }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
      await context.addInitScript(() => { try { localStorage.setItem('stratix.onboarding.tour.done', '1'); } catch { /* 隐私模式 */ } });
      const { page, errors } = await openPage(context, side.port, true);
      const sc = record.scenarios[scenario];
      const region = page.locator('strat-task-board [data-role="backlog"]');
      const file = `${side.label}-${scenario}-backlog-x2.png`;
      await region.first().screenshot({ path: `${OUT}/${file}` });
      sc.shots.push(file);
      const expand = page.locator('strat-task-board [data-role="backlog-expand"]');
      if (await expand.count()) {
        await expand.first().click();
        await sleep(900);
        const file2 = `${side.label}-${scenario}-backlog-expanded-x2.png`;
        // 展开后 50+ 行远超视口：只截视口内能看到的头部（视口内裁剪）。
        const clip = await page.evaluate(slotClip);
        if (clip) { await page.screenshot({ path: `${OUT}/${file2}`, clip }); sc.shots.push(file2); sc.clips['backlog-expanded-x2'] = clip; }
      }
      record.errors.push(...errors.slice(0, 4));
      await context.close();
    }
  }
  await browser.close();
}
fs.writeFileSync(`${OUT}/ab-capture-backlog.json`, JSON.stringify(evidence, null, 1));
for (const [label, r] of Object.entries(evidence.sides)) {
  const line = { label, hasBacklog: r.hasBacklog, errors: r.errors };
  for (const [name, sc] of Object.entries(r.scenarios)) {
    const b = sc['1400x900']?.backlog;
    const b640 = sc['640x1200']?.backlog;
    line[name] = {
      backlogOpen: b?.open ?? null,
      count: b?.count ?? null,
      note: b?.note ?? null,
      emptyText: b?.emptyText ?? null,
      rendered1400: b?.rendered ?? null,
      expand: b?.expand?.text ?? null,
      firstRow: b?.rows[0] ? { priority: b.rows[0].priority, title: b.rows[0].title.slice(0, 24), status: b.rows[0].status, h: b.rows[0].rect.h } : null,
      minFont: b?.minFontPx ?? null,
      chipColors: b?.chipColors ?? null,
      rowsOutside: b?.rowsOutsideContentBox ?? null,
      ok1400: sc['1400x900']?.ok ?? null,
      ok640: sc['640x1200']?.ok ?? null,
      okTall: sc['1400x2000']?.ok ?? null,
      rendered640: b640?.rendered ?? null,
      host640: sc['640x1200']?.host,
      columnsAfterBoardTop: { 900: sc['1400x900']?.columnsAfterBoardTop ?? null, tall: sc['1400x2000']?.columnsAfterBoardTop ?? null, detailsClosed: sc.collapsedDetails?.columnsAfterBoardTop ?? null },
      expandedRows: sc.expanded?.backlog?.rendered ?? null,
      rowsBox: b ? { scrollH: b.rowsBoxScrollH, clientH: b.rowsBoxClientH, overflowY: b.rowsBoxOverflowY, maxHeight: b.rowsBoxMaxHeight, backlogH: b.rect.h, foot: b.foot } : null,
      interaction: sc.interaction ?? null,
      shots: sc.shots.length,
    };
  }
  console.log(JSON.stringify(line));
}
