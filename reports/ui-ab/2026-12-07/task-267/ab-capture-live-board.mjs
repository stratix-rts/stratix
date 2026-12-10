#!/usr/bin/env node
// task_267 真机 A/B：同一个专用实例（UI 7723 ↔ Gateway 7724）、同一份任务库，合并前后各拍一次任务看板。
// A = 重启前的旧版本；B = 重启到含 task_267 的新版本。两侧走同一条点击路径、同一组镜头。
// 机器可读事实：每张卡片的短标题（正面）与时间标签 —— 统计「标题退化成 taskId」「套话标题」「时间未记录」的条数。
// 用法：OUT=<dir> LABEL=a URL=http://127.0.0.1:7723/?stratix-remote=1 node ab-capture-live-board.mjs
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');

const OUT = process.env.OUT;
fs.mkdirSync(OUT, { recursive: true });
const LABEL = process.env.LABEL ?? 'a';
const URL = process.env.URL ?? 'http://127.0.0.1:7723/?stratix-remote=1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
await context.addInitScript(() => {
  window.electronAPI = { env: { STRATIX_REMOTE: '1', STRATIX_WORLD_SYNC_URL: 'ws://127.0.0.1:7724/ws/world-sync' } };
  localStorage.setItem('stratix.onboarding.tour.done', '1');
});
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
await sleep(2000);
const skip = async (sel) => { const el = page.locator(sel); if (await el.count()) await el.first().click({ timeout: 3000 }).catch(() => {}); };
for (const sel of ['strat-onboarding-screen [data-action="skip"]', 'strat-onboarding-tour [data-role="skip"]']) await skip(sel);
const entered = await page.evaluate(() => {
  let hit = null;
  const walk = (r) => { if (hit) return; for (const el of r.querySelectorAll('button,[role="button"]')) { if (!(el.textContent || '').includes('进入项目')) continue; const b = el.getBoundingClientRect(); if (b.width > 0 && b.height > 0) { hit = el; return; } } for (const el of r.querySelectorAll('*')) { if (hit) return; if (el.shadowRoot) walk(el.shadowRoot); } };
  walk(document); if (hit) { hit.click(); return true; } return false;
});
await sleep(2500);

const boardReady = () => {
  const board = document.querySelector('strat-task-board');
  const root = board?.shadowRoot;
  if (!root) return false;
  if (root.querySelectorAll('[data-role="column"]').length !== 4) return false;
  if (root.querySelector('[data-role="loading"], [data-role="error"]')) return false;
  return /\d+ 条真实任务结果/.test(root.querySelector('[data-role="summary"]')?.textContent ?? '');
};
await page.waitForFunction(boardReady, null, { timeout: 120000 });
await sleep(4000);
for (const sel of ['strat-onboarding-tour [data-role="skip"]']) await skip(sel);

const collect = () => {
  const board = document.querySelector('strat-task-board');
  const root = board.shadowRoot;
  const cards = [];
  for (const col of root.querySelectorAll('details.column[data-column]')) {
    const column = col.getAttribute('data-column');
    for (const card of col.querySelectorAll('details.card[data-task-card]')) {
      const id = card.getAttribute('data-task-card');
      const goal = card.querySelector('[data-role="card-front"] [data-role="goal"]');
      const time = card.querySelector('[data-role="card-front"] [data-role="time"]');
      const title = (goal?.textContent ?? '').replace(/\s+/g, ' ').trim();
      cards.push({
        taskId: id,
        column,
        compact: card.classList.contains('card--row'),
        title,
        goalAttrChars: Array.from(goal?.getAttribute('title') ?? '').length,
        time: time ? (time.textContent ?? '').trim() : null,
        titleIsTaskId: title === id || /^task_\d+_\d+$/.test(title),
        titleIsBoilerplate: /^你是 Stratix worker/.test(title),
      });
    }
  }
  const panel = root.querySelector('.panel');
  const pr = panel.getBoundingClientRect();
  return {
    summary: root.querySelector('[data-role="summary"]')?.textContent ?? null,
    panel: { x: Math.round(pr.x), y: Math.round(pr.y), w: Math.round(pr.width), h: Math.round(pr.height) },
    columns: [...root.querySelectorAll('details.column[data-column]')].map((col) => ({ id: col.getAttribute('data-column'), open: col.open, count: col.querySelector('[data-role="count"]')?.textContent ?? null })),
    cards,
  };
};

const slotClip = () => {
  const host = document.querySelector('strat-task-board').parentElement;
  const r = host.getBoundingClientRect();
  return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.max(0, Math.round(Math.min(r.bottom, window.innerHeight) - r.top)) };
};
const record = { label: LABEL, url: URL, entered, shots: [], clips: {} };
const shotSlot = async (name) => {
  const clip = await page.evaluate(slotClip);
  const file = `${LABEL}-${name}.png`;
  await page.screenshot({ path: `${OUT}/${file}`, clip });
  record.shots.push(file);
  record.clips[name] = clip;
};
const shotFull = async (name) => {
  const file = `${LABEL}-${name}.png`;
  await page.screenshot({ path: `${OUT}/${file}` });
  record.shots.push(file);
};

// 镜头 1：进入项目后的默认状态（不展开任何列）
record.default = await page.evaluate(collect);
await shotFull('full-default-1440x900');
await shotSlot('board-default-slot-1440x900');

// 镜头 2：展开「已完成」列与其历史折叠，视口拉高看更多行
const clickSummary = async (selector) => { await page.locator(`strat-task-board ${selector}`).first().click(); await sleep(700); };
if (record.default.columns.find((c) => c.id === 'completed')?.open !== true) await clickSummary('details.column[data-column="completed"] > summary');
const historyCount = await page.locator('strat-task-board [data-role="completed-history"]:not([open]) > summary').count();
for (let i = 0; i < historyCount; i += 1) { await page.locator('strat-task-board [data-role="completed-history"]:not([open]) > summary').first().click(); await sleep(500); }
await page.setViewportSize({ width: 1440, height: 2000 });
await sleep(1500);
record.completedOpen = await page.evaluate(collect);
await shotSlot('board-completed-open-slot-1440x2000');
await page.setViewportSize({ width: 1440, height: 900 });
await sleep(800);
await shotSlot('board-completed-open-slot-1440x900');

// 镜头 3：点开「已完成」里最旧的一条「标题退化成 taskId」的任务（不在 WorldState 范围内）→ 详情里的需求全文
// 看板会随 world-sync 重渲染（折叠态可能被重置）⇒ 点之前先把列与历史折叠重新打开；
// 旧卡片在视口外 ⇒ 用元素自己的 click()（不依赖可见性 / 稳定性检查），再把卡片滚到视口顶部截图。
const ensureOpen = async (selector) => {
  const closed = page.locator(`strat-task-board ${selector}:not([open]) > summary`);
  const n = await closed.count();
  for (let i = 0; i < n; i += 1) {
    await closed.first().click({ timeout: 5000 }).catch(() => {});
    await sleep(400);
  }
};
await ensureOpen('details.column[data-column="completed"]');
await ensureOpen('[data-role="completed-history"]');
const oldOnes = record.completedOpen.cards.filter((c) => c.column === 'completed' && c.titleIsTaskId);
// PICK=<taskId>：两侧拍同一张「旧卡」的详情（B 侧标题已不再是 taskId，按 taskId 标题挑不到它）。
const pick = process.env.PICK ?? oldOnes[oldOnes.length - 1]?.taskId ?? record.completedOpen.cards.find((c) => c.column === 'completed')?.taskId ?? null;
record.detailPick = { taskId: pick, fromTaskIdTitled: oldOnes.length > 0 };
if (pick) {
  await page.evaluate((taskId) => {
    const root = document.querySelector('strat-task-board').shadowRoot;
    const card = root.querySelector(`details.card[data-task-card="${taskId}"]`);
    card.querySelector('summary').click();
  }, pick);
  await page.waitForFunction((taskId) => {
    const root = document.querySelector('strat-task-board').shadowRoot;
    const detail = root.querySelector(`details.card[data-task-card="${taskId}"] [data-role="detail"]`);
    return !!detail && !detail.querySelector('[data-role="detail-loading"]');
  }, pick, { timeout: 30000 }).catch((error) => { errors.push(`detail wait: ${String(error).slice(0, 160)}`); });
  await sleep(800);
  // 已知缺陷（已另立任务）：点开「历史」里的卡片会触发详情加载 → 看板整块重渲染 →
  // 「历史」折叠被重置为收起（展开态没进 _openColumns），刚点开的卡片随之间接不可见。
  // 这里在详情加载完之后**重新展开**历史与列，紧接着滚动并截图（不等 world-sync 下一次重渲染）。
  await ensureOpen('details.column[data-column="completed"]');
  await ensureOpen('[data-role="completed-history"]');
  // 旧卡片在很深的嵌套滚动容器里（看板 shadowRoot 里的列 / 历史折叠）：逐层向上找可滚动祖先，
  // 手动把卡片滚进各自的可视区（跨 shadowRoot 沿 host 往上走），再按「卡片矩形 ∩ 视口」裁剪截图。
  await page.evaluate((taskId) => {
    const root = document.querySelector('strat-task-board').shadowRoot;
    const card = root.querySelector(`details.card[data-task-card="${taskId}"]`);
    let el = card;
    while (el) {
      if (el.scrollHeight > el.clientHeight + 1) {
        const er = el.getBoundingClientRect();
        const cr = card.getBoundingClientRect();
        el.scrollTop += cr.top - er.top - 8;
      }
      const node = el.getRootNode();
      el = node instanceof ShadowRoot ? node.host : el.parentElement;
    }
  }, pick);
  await sleep(250);
  record.detail = await page.evaluate((taskId) => {
    const root = document.querySelector('strat-task-board').shadowRoot;
    const card = root.querySelector(`details.card[data-task-card="${taskId}"]`);
    const detail = card?.querySelector('[data-role="detail"]');
    if (!detail) return { taskId, loaded: false };
    const promptText = detail.querySelector('[data-role="prompt-text"]')?.textContent ?? null;
    return {
      taskId,
      loaded: !detail.querySelector('[data-role="detail-loading"]'),
      hasPromptFull: !!detail.querySelector('[data-role="prompt-full"]'),
      promptMissing: !!detail.querySelector('[data-role="prompt-missing"]'),
      promptChars: promptText === null ? null : Array.from(promptText).length,
      promptHead: promptText === null ? null : Array.from(promptText).slice(0, 60).join(''),
      time: card.querySelector('[data-role="card-front"] [data-role="time"]')?.textContent?.trim() ?? null,
      title: card.querySelector('[data-role="card-front"] [data-role="goal"]')?.textContent?.replace(/\s+/g, ' ').trim() ?? null,
      cardTop: Math.round(card.getBoundingClientRect().top),
      cardHeight: Math.round(card.getBoundingClientRect().height),
    };
  }, pick);
  const detailClip = await page.evaluate((taskId) => {
    const root = document.querySelector('strat-task-board').shadowRoot;
    const r = root.querySelector(`details.card[data-task-card="${taskId}"]`).getBoundingClientRect();
    const x = Math.max(0, Math.round(r.left));
    const y = Math.max(0, Math.round(r.top));
    return { x, y, width: Math.round(Math.min(r.right, window.innerWidth) - x), height: Math.max(0, Math.round(Math.min(r.bottom, window.innerHeight) - y)), cardTop: Math.round(r.top), cardHeight: Math.round(r.height) };
  }, pick);
  const detailFile = `${LABEL}-board-detail-old-completed-card-1440x900.png`;
  if (detailClip.width > 0 && detailClip.height > 0) { await page.screenshot({ path: `${OUT}/${detailFile}`, clip: { x: detailClip.x, y: detailClip.y, width: detailClip.width, height: detailClip.height } }); record.shots.push(detailFile); }
  record.detailClip = detailClip;
  record.detail.cardTop = detailClip.cardTop;
  record.detail.historyOpenAtShot = await page.evaluate(() => document.querySelector('strat-task-board').shadowRoot.querySelector('[data-role="completed-history"]')?.open ?? null);
  if (detailClip.height > 0) await shotSlot('board-detail-old-completed-slot-1440x900');
  await page.evaluate((taskId) => {
    const root = document.querySelector('strat-task-board').shadowRoot;
    const card = root.querySelector(`details.card[data-task-card="${taskId}"]`);
    if (card.open) card.querySelector('summary').click();
  }, pick);
}

// 镜头 4：展开「异常阻断」列
if (record.default.columns.find((c) => c.id === 'failed')?.open !== true) await clickSummary('details.column[data-column="failed"] > summary');
record.failedOpen = await page.evaluate(collect);
await shotSlot('board-failed-open-slot-1440x900');

record.errors = errors.slice(0, 8);
const cards = [...record.completedOpen.cards, ...record.failedOpen.cards.filter((c) => c.column === 'failed')];
const uniq = new Map(cards.map((c) => [c.taskId, c]));
const all = [...uniq.values()];
const stats = {
  total: all.length,
  titleIsTaskId: all.filter((c) => c.titleIsTaskId).length,
  titleIsBoilerplate: all.filter((c) => c.titleIsBoilerplate).length,
  timeUnrecorded: all.filter((c) => c.time === '未记录').length,
  noGoalAttr: all.filter((c) => c.goalAttrChars === 0).length,
  byColumn: Object.fromEntries(['completed', 'failed', 'running', 'queued'].map((col) => [col, all.filter((c) => c.column === col).length])),
};
record.stats = stats;
record.cards = all;
fs.writeFileSync(`${OUT}/${LABEL}-live-board.json`, JSON.stringify(record, null, 1));
console.log(JSON.stringify({ label: LABEL, entered, summary: record.default.summary, stats, detail: record.detail ?? null, shots: record.shots, errors: record.errors }));
await browser.close();
