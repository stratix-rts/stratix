// 探针：任务看板「已完成」行的几何 —— 每个 role 的矩形是否落在看板内容盒内（是否被裁掉）。
import { createRequire } from 'node:module';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ready = () => { const b = document.querySelector('strat-task-board'); const r = b?.shadowRoot; return !!r && r.querySelectorAll('[data-role="column"]').length === 4 && !r.querySelector('[data-role="loading"], [data-role="error"]'); };
for (const [label, port] of [['a-master', 7731], ['b-candidate', 7732]]) {
  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 2200 }, deviceScaleFactor: 1 });
  await context.addInitScript(() => { try { localStorage.setItem('stratix.onboarding.tour.done', '1'); } catch {} });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${port}/?stratix-remote=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(ready, null, { timeout: 120000 });
  await sleep(3000);
  const isOpen = await page.evaluate(() => document.querySelector('strat-task-board').shadowRoot.querySelector('details.column[data-column="completed"]').open);
  if (!isOpen) { await page.locator('strat-task-board details.column[data-column="completed"] > summary').first().click(); await sleep(600); }
  const out = await page.evaluate(() => {
    const board = document.querySelector('strat-task-board');
    const root = board.shadowRoot;
    const panel = root.querySelector('.panel');
    const cs = getComputedStyle(panel);
    const pr = panel.getBoundingClientRect();
    const contentRight = pr.right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth);
    const contentLeft = pr.left + parseFloat(cs.paddingLeft) + parseFloat(cs.borderLeftWidth);
    const host = board.parentElement;
    const hr = host.getBoundingClientRect();
    const hs = getComputedStyle(host);
    const rect = (el) => { const r = el.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), w: Math.round(r.width), h: Math.round(r.height) }; };
    const rows = [...root.querySelectorAll('details.column[data-column="completed"] details.card[data-task-card]')].slice(0, 6).map((card) => {
      const front = card.querySelector('[data-role="card-front"]');
      const fr = front.getBoundingClientRect();
      const roles = {};
      for (const el of front.querySelectorAll('[data-role]')) roles[el.getAttribute('data-role')] = { ...rect(el), clipped: el.scrollWidth > el.clientWidth + 1, text: (el.textContent ?? '').slice(0, 30) };
      return { id: card.getAttribute('data-task-card'), cls: card.className, front: { ...rect(front), scrollW: front.scrollWidth, clientW: front.clientWidth, overflowX: getComputedStyle(front).overflowX }, roles };
    });
    const slot = { tag: host.className, l: Math.round(hr.left), r: Math.round(hr.right), t: Math.round(hr.top), b: Math.round(hr.bottom), h: Math.round(hr.height), overflowY: hs.overflowY, scrollH: host.scrollHeight, clientH: host.clientHeight };
    return { panel: { l: Math.round(pr.left), r: Math.round(pr.right), w: Math.round(pr.width), h: Math.round(pr.height) }, contentLeft: Math.round(contentLeft), contentRight: Math.round(contentRight), font: cs.fontSize, slot, rows };
  });
  console.log(JSON.stringify({ label, ...out }, null, 1));
  await browser.close();
}
