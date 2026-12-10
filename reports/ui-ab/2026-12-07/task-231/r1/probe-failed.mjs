import { createRequire } from 'node:module';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');
const sleep = (ms) => new Promise((ms2) => setTimeout(ms2, ms));
const ready = () => { const b = document.querySelector('strat-task-board'); const r = b?.shadowRoot; return !!r && r.querySelectorAll('[data-role="column"]').length === 4 && !r.querySelector('[data-role="loading"], [data-role="error"]'); };
const port = Number(process.argv[2] || 7732);
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
const context = await browser.newContext({ viewport: { width: 1440, height: 2200 }, deviceScaleFactor: 1 });
await context.addInitScript(() => { try { localStorage.setItem('stratix.onboarding.tour.done', '1'); } catch {} });
const page = await context.newPage();
await page.goto(`http://127.0.0.1:${port}/?stratix-remote=1`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(ready, null, { timeout: 120000 });
await sleep(3000);
for (const col of ['completed', 'failed']) {
  const isOpen = await page.evaluate((c) => document.querySelector('strat-task-board').shadowRoot.querySelector(`details.column[data-column="${c}"]`).open, col);
  if (!isOpen) { await page.locator(`strat-task-board details.column[data-column="${col}"] > summary`).first().click(); await sleep(500); }
}
const out = await page.evaluate(() => {
  const root = document.querySelector('strat-task-board').shadowRoot;
  const panel = root.querySelector('.panel');
  const cs = getComputedStyle(panel); const pr = panel.getBoundingClientRect();
  const contentRight = Math.round(pr.right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth));
  const res = { contentRight, columns: {} };
  for (const id of ['queued', 'running', 'completed', 'failed']) {
    const col = root.querySelector(`details.column[data-column="${id}"]`);
    const cards = [...col.querySelectorAll('details.card[data-task-card]')];
    const widths = cards.map((c) => Math.round(c.getBoundingClientRect().width));
    const frontWidths = cards.map((c) => Math.round(c.querySelector('[data-role="card-front"]').getBoundingClientRect().width));
    const cardsBox = col.querySelector('.cards');
    res.columns[id] = { count: cards.length, cardW: [...new Set(widths)].slice(0, 5), frontW: [...new Set(frontWidths)].slice(0, 5), cardsBoxW: cardsBox ? Math.round(cardsBox.getBoundingClientRect().width) : null, colW: Math.round(col.getBoundingClientRect().width), colScrollW: col.scrollWidth, colClientW: col.clientWidth };
  }
  return res;
});
console.log(JSON.stringify(out, null, 1));
await browser.close();
