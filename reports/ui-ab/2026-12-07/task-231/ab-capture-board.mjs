#!/usr/bin/env node
// task_231 A/B 截图：同一份任务数据（夹具 7751）在两版任务看板（<strat-task-board>）上的同一组镜头
// + 机器可读事实（卡片高度、正面字数、正面是否含 ID）+ 横向溢出的几何断言。
// 镜头 2–5 截的是看板所在槽位（.hud-mission-slot）在**当前视口内**的真实可见区（视口内裁剪，
// 不做超出视口的拼接截图 —— R1 评审时超长元素的整元素截图出现过大片空白，不可信）。
// 用法：OUT=<dir> [SIDES=a-master:7731,b-candidate:7732] node ab-capture-board.mjs
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');

const OUT = process.env.OUT;
fs.mkdirSync(OUT, { recursive: true });
const SIDES = (process.env.SIDES ?? 'a-master:7731,b-candidate:7732').split(',').map((s) => {
  const [label, port] = s.split(':');
  return { label, port: Number(port) };
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const boardReady = () => {
  const board = document.querySelector('strat-task-board');
  const root = board?.shadowRoot;
  if (!root) return false;
  if (root.querySelectorAll('[data-role="column"]').length !== 4) return false;
  if (root.querySelector('[data-role="loading"], [data-role="error"]')) return false;
  return /\d+ 条真实任务结果/.test(root.querySelector('[data-role="summary"]')?.textContent ?? '');
};

const collectFacts = () => {
  const board = document.querySelector('strat-task-board');
  const root = board.shadowRoot;
  const rect = board.getBoundingClientRect();
  const describeCard = (card) => {
    const front = card.querySelector('[data-role="card-front"]');
    const goal = front.querySelector('[data-role="goal"]');
    const text = (front.textContent ?? '').replace(/\s+/g, ' ').trim();
    const id = card.getAttribute('data-task-card');
    return {
      taskId: id,
      compact: card.classList.contains('card--row'),
      heightPx: Math.round(card.getBoundingClientRect().height),
      widthPx: Math.round(card.getBoundingClientRect().width),
      goalText: goal?.textContent ?? null,
      goalTextChars: Array.from(goal?.textContent ?? '').length,
      titleAttrChars: (goal?.getAttribute('title') ?? '').length,
      frontChars: Array.from(text).length,
      frontRoles: [...front.querySelectorAll('[data-role]')].map((el) => el.getAttribute('data-role')),
      frontHasCharacterId: /character_\d+_\d+/.test(text),
      frontHasTaskId: text.includes(id),
      open: card.open,
    };
  };
  const columns = {};
  for (const col of root.querySelectorAll('details.column[data-column]')) {
    const id = col.getAttribute('data-column');
    const cards = [...col.querySelectorAll('details.card[data-task-card]')].map(describeCard);
    columns[id] = {
      open: col.open,
      count: col.querySelector('[data-role="count"]')?.textContent ?? null,
      rendered: cards.length,
      firstCards: cards.slice(0, 6),
      scrollW: col.scrollWidth,
      clientW: col.clientWidth,
    };
  }
  return {
    board: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) },
    summary: root.querySelector('[data-role="summary"]')?.textContent ?? null,
    columns,
  };
};

/** 横向溢出几何：任何卡片 / 卡片正面上的 role 都不许越过面板内容盒右边界；列不许横向滚动。 */
const collectGeometry = () => {
  const board = document.querySelector('strat-task-board');
  const root = board.shadowRoot;
  const panel = root.querySelector('.panel');
  const cs = getComputedStyle(panel);
  const pr = panel.getBoundingClientRect();
  const contentRight = pr.right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth);
  const contentLeft = pr.left + parseFloat(cs.paddingLeft) + parseFloat(cs.borderLeftWidth);
  const out = { contentLeft: Math.round(contentLeft), contentRight: Math.round(contentRight), columnOverflow: [], cardOverflow: [], roleOverflow: [], sampledCards: 0, sampledRoles: 0 };
  for (const col of root.querySelectorAll('details.column[data-column]')) {
    const id = col.getAttribute('data-column');
    if (col.scrollWidth > col.clientWidth + 1) out.columnOverflow.push({ id, scrollW: col.scrollWidth, clientW: col.clientWidth });
    for (const card of col.querySelectorAll('details.card[data-task-card]')) {
      const r = card.getBoundingClientRect();
      out.sampledCards += 1;
      if (r.right > contentRight + 1 || r.left < contentLeft - 1) out.cardOverflow.push({ id: card.getAttribute('data-task-card'), left: Math.round(r.left), right: Math.round(r.right), w: Math.round(r.width) });
      for (const el of card.querySelectorAll('[data-role="card-front"] [data-role], [data-role="detail"] [data-role]')) {
        const er = el.getBoundingClientRect();
        if (er.width === 0) continue;
        out.sampledRoles += 1;
        if (er.right > contentRight + 1) out.roleOverflow.push({ id: card.getAttribute('data-task-card'), role: el.getAttribute('data-role'), left: Math.round(er.left), right: Math.round(er.right) });
      }
    }
  }
  out.ok = out.columnOverflow.length === 0 && out.cardOverflow.length === 0 && out.roleOverflow.length === 0;
  return out;
};

const detailFacts = (taskId) => {
  const root = document.querySelector('strat-task-board').shadowRoot;
  const card = root.querySelector(`details.card[data-task-card="${taskId}"]`);
  const detail = card?.querySelector('[data-role="detail"]');
  if (!detail) return { loaded: false };
  const promptText = detail.querySelector('[data-role="prompt-text"]')?.textContent ?? null;
  return {
    loaded: !detail.querySelector('[data-role="detail-loading"]'),
    roles: [...new Set([...detail.querySelectorAll('[data-role]')].map((el) => el.getAttribute('data-role')))],
    hasFacts: !!detail.querySelector('[data-role="detail-facts"]'),
    hasIdentity: !!detail.querySelector('[data-role="detail-identity"]'),
    hasPromptFull: !!detail.querySelector('[data-role="prompt-full"]'),
    promptChars: promptText === null ? null : Array.from(promptText).length,
    detailChars: Array.from(detail.textContent ?? '').length,
  };
};

/** 看板槽位在当前视口内的可见矩形。 */
const slotClip = () => {
  const host = document.querySelector('strat-task-board').parentElement;
  const r = host.getBoundingClientRect();
  return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.max(0, Math.round(Math.min(r.bottom, window.innerHeight) - r.top)) };
};

const evidence = { capturedAt: new Date().toISOString(), sides: {} };
for (const side of SIDES) {
  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  await context.addInitScript(() => { try { localStorage.setItem('stratix.onboarding.tour.done', '1'); } catch { /* 隐私模式：忽略 */ } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    // 素材 404（A/B 检出没挂 spritesheets 符号链接）与看板无关，单独计数、不进 errors。
    if (/Failed to load resource/.test(text)) return;
    errors.push(`console: ${text.slice(0, 200)}`);
  });
  await page.goto(`http://127.0.0.1:${side.port}/?stratix-remote=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(boardReady, null, { timeout: 120000 });
  await sleep(4000);
  const record = { shots: [], clips: {}, errors: [], asset404: 0 };
  evidence.sides[side.label] = record;

  const shotFull = async (name) => {
    const file = `${side.label}-${name}.png`;
    await page.screenshot({ path: `${OUT}/${file}` });
    record.shots.push(file);
  };
  const shotSlot = async (name) => {
    const clip = await page.evaluate(slotClip);
    const file = `${side.label}-${name}.png`;
    await page.screenshot({ path: `${OUT}/${file}`, clip });
    record.shots.push(file);
    record.clips[name] = clip;
  };
  const clickSummary = async (selector) => {
    await page.locator(`strat-task-board ${selector}`).first().click();
    await sleep(600);
  };

  // 镜头 1：默认状态（真实默认视口 1440×900）
  record.default = await page.evaluate(collectFacts);
  record.defaultGeometry = await page.evaluate(collectGeometry);
  await shotFull('full-default-1440x900');
  await shotSlot('board-default-slot-1440x900');

  // 镜头 2：展开「已完成」列（两版走同一条点击路径），仍在 1440×900
  if (record.default.columns.completed?.open !== true) await clickSummary('details.column[data-column="completed"] > summary');
  record.completedOpen900 = await page.evaluate(collectFacts);
  record.completedOpen900Geometry = await page.evaluate(collectGeometry);
  await shotSlot('board-completed-open-slot-1440x900');

  // 镜头 3：视口拉高到 1440×2000（看更多行；仍是视口内裁剪）
  await page.setViewportSize({ width: 1440, height: 2000 });
  await sleep(1000);
  record.completedOpenTall = await page.evaluate(collectFacts);
  record.completedOpenTallGeometry = await page.evaluate(collectGeometry);
  await shotSlot('board-completed-open-slot-1440x2000');

  // 镜头 4：点开「已完成」第一条 → 详情
  const firstId = record.completedOpenTall.columns.completed?.firstCards[0]?.taskId ?? null;
  if (firstId) {
    await clickSummary(`details.card[data-task-card="${firstId}"] > summary`);
    await page.waitForFunction(detailFacts, firstId, { timeout: 30000 }).catch((error) => { errors.push(`detail wait: ${String(error).slice(0, 160)}`); });
    await sleep(600);
    record.firstCompletedDetail = { taskId: firstId, ...(await page.evaluate(detailFacts, firstId)) };
    record.detailGeometry = await page.evaluate(collectGeometry);
    await shotSlot('board-detail-first-completed-slot-1440x2000');
    await clickSummary(`details.card[data-task-card="${firstId}"] > summary`);
  }

  // 镜头 5：展开「异常阻断」列（全字段卡片）
  if (record.completedOpenTall.columns.failed?.open !== true) await clickSummary('details.column[data-column="failed"] > summary');
  record.failedOpenTall = await page.evaluate(collectFacts);
  record.failedOpenTallGeometry = await page.evaluate(collectGeometry);
  await shotSlot('board-failed-open-slot-1440x2000');

  record.errors = errors.slice(0, 8);
  await browser.close();
}
fs.writeFileSync(`${OUT}/ab-capture-board.json`, JSON.stringify(evidence, null, 1));
for (const [label, r] of Object.entries(evidence.sides)) {
  const c = r.completedOpenTall?.columns?.completed;
  const f = r.failedOpenTall?.columns?.failed;
  console.log(JSON.stringify({
    label,
    completed: { rendered: c?.rendered, firstHeights: c?.firstCards.map((x) => x.heightPx), firstWidths: c?.firstCards.map((x) => x.widthPx), firstGoalChars: c?.firstCards.map((x) => x.goalTextChars), frontChars: c?.firstCards.map((x) => x.frontChars), withCharacterId: c?.firstCards.filter((x) => x.frontHasCharacterId).length, compact: c?.firstCards.filter((x) => x.compact).length },
    failed: { rendered: f?.rendered, firstHeights: f?.firstCards.map((x) => x.heightPx), firstWidths: f?.firstCards.map((x) => x.widthPx), firstGoalChars: f?.firstCards.map((x) => x.goalTextChars), frontChars: f?.firstCards.map((x) => x.frontChars), withCharacterId: f?.firstCards.filter((x) => x.frontHasCharacterId).length },
    geometry: { default: r.defaultGeometry?.ok, completed900: r.completedOpen900Geometry?.ok, completedTall: r.completedOpenTallGeometry?.ok, detail: r.detailGeometry?.ok, failedTall: r.failedOpenTallGeometry?.ok, columnOverflow: r.failedOpenTallGeometry?.columnOverflow, cardOverflowSample: r.failedOpenTallGeometry?.cardOverflow.slice(0, 2), roleOverflowSample: r.failedOpenTallGeometry?.roleOverflow.slice(0, 3) },
    detail: r.firstCompletedDetail ? { loaded: r.firstCompletedDetail.loaded, hasFacts: r.firstCompletedDetail.hasFacts, hasIdentity: r.firstCompletedDetail.hasIdentity, hasPromptFull: r.firstCompletedDetail.hasPromptFull, promptChars: r.firstCompletedDetail.promptChars } : null,
    clips: r.clips,
    errors: r.errors,
  }));
}
