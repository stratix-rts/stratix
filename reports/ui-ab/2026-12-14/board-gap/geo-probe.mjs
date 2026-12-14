// 一次性诊断探针（不是取证脚本）：把看板区段的几何、背景与滚动关系打出来，
// 用来定「缝隙探针点落在哪、能不能落进视口」。
// 用法：node geo-probe.mjs   （环境：BOARD_GAP_URL）

import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const URL_BASE = process.env.BOARD_GAP_URL || 'http://127.0.0.1:7741';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({
  executablePath: '/usr/bin/chromium',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=swiftshader', '--enable-unsafe-swiftshader'],
});
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
const page = await ctx.newPage();
await page.goto(`${URL_BASE}/?stratix-remote=1`, { waitUntil: 'commit', timeout: 90000 });
await page.waitForFunction(() => {
  const root = document.querySelector('strat-task-board')?.shadowRoot;
  return (root?.querySelectorAll('.card[data-task-card]').length ?? 0) > 0;
}, null, { timeout: 180000, polling: 2000 });
await sleep(3000);

const dump = await page.evaluate(() => {
  const board = document.querySelector('strat-task-board');
  const root = board?.shadowRoot;
  if (!root) return { error: 'no shadow' };
  const host = board.getBoundingClientRect();
  const hostCs = getComputedStyle(board);
  const panel = root.querySelector('.panel');
  const pr = panel.getBoundingClientRect();
  const pcs = getComputedStyle(panel);
  const caption = root.querySelector('[data-role="columns-caption"]');
  const columns = root.querySelector('[data-role="columns"]');
  const cols = [...root.querySelectorAll('[data-role="column"]')];
  const cards = [...root.querySelectorAll('.card[data-task-card]')];
  const scrollables = [];
  for (const el of document.querySelectorAll('*')) {
    const cs = getComputedStyle(el);
    if (/(auto|scroll)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 50) {
      scrollables.push({
        tag: el.tagName,
        cls: el.className?.toString?.().slice(0, 60),
        role: el.getAttribute('data-role'),
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
      });
    }
  }
  return {
    hostRect: { x: host.x, y: host.y, w: host.width, h: host.height },
    hostSrfPanel: hostCs.getPropertyValue('--srf-panel'),
    hostSrfPanelOverlay: hostCs.getPropertyValue('--srf-panel-overlay'),
    panelRect: { x: pr.x, y: pr.y, w: pr.width, h: pr.height },
    panelBg: pcs.backgroundColor,
    panelBgImage: pcs.backgroundImage,
    panelOverflow: pcs.overflow,
    panelScrollH: panel.scrollHeight,
    panelClientH: panel.clientHeight,
    captionRect: (() => { const r = caption.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })(),
    captionBg: getComputedStyle(caption).backgroundColor,
    columnsRect: (() => { const r = columns.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })(),
    columnsBg: getComputedStyle(columns).backgroundColor,
    columnsGap: getComputedStyle(columns).gap,
    columnCount: cols.length,
    columnInfos: cols.map((c) => {
      const r = c.getBoundingClientRect();
      const cs = getComputedStyle(c);
      return {
        column: c.getAttribute('data-column'),
        open: c.hasAttribute('open'),
        y: Math.round(r.y), h: Math.round(r.height),
        bg: cs.backgroundColor,
        cards: c.querySelectorAll('.card[data-task-card]').length,
      };
    }),
    cardCount: cards.length,
    firstCards: cards.slice(0, 4).map((c) => {
      const r = c.getBoundingClientRect();
      return { column: c.getAttribute('data-column'), y: Math.round(r.y), h: Math.round(r.height), bg: getComputedStyle(c).backgroundColor };
    }),
    winScrollY: window.scrollY,
    docHeight: document.documentElement.scrollHeight,
    scrollables: scrollables.slice(0, 12),
  };
});
console.log(JSON.stringify(dump, null, 2));

// 试滚：把 caption 滚到视口中间，看各段相对位置
const after = await page.evaluate(() => {
  const root = document.querySelector('strat-task-board')?.shadowRoot;
  const caption = root?.querySelector('[data-role="columns-caption"]');
  caption?.scrollIntoView({ block: 'center' });
  const panel = root.querySelector('.panel');
  const cols = [...root.querySelectorAll('[data-role="column"]')];
  return {
    winScrollY: window.scrollY,
    panelScrollTop: panel.scrollTop,
    panelScrollH: panel.scrollHeight,
    panelClientH: panel.clientHeight,
    captionY: Math.round(caption.getBoundingClientRect().y),
    colYs: cols.map((c) => ({ column: c.getAttribute('data-column'), y: Math.round(c.getBoundingClientRect().y), h: Math.round(c.getBoundingClientRect().height) })),
    innerH: window.innerHeight,
  };
});
console.log('AFTER-SCROLL', JSON.stringify(after, null, 2));
await browser.close();
