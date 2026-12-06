import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');
const T = JSON.parse(fs.readFileSync('/tmp/ab25401/targets.json', 'utf8'));
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
const context = await browser.newContext({ viewport: { width: 640, height: 900 } });
await context.addInitScript(() => { try { localStorage.setItem('stratix.onboarding.tour.done', '1'); } catch {} });
const page = await context.newPage();
await page.goto('http://127.0.0.1:7732/?stratix-remote=1', { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => document.querySelector('[data-role="overflow"]') !== null, null, { timeout: 120000 });
await new Promise((r) => setTimeout(r, 3000));
await page.locator('[data-role="overflow"]').first().click();
await new Promise((r) => setTimeout(r, 500));
await page.locator('[data-role="character"]').first().click();
await page.waitForFunction(() => (document.querySelector('strat-character-screen')?.shadowRoot?.querySelectorAll('[data-role="card"]').length ?? 0) > 0, null, { timeout: 60000 });
await new Promise((r) => setTimeout(r, 1200));
await page.locator(`strat-character-screen [data-role="card"][data-character-id="${T.long}"]`).first().click();
await new Promise((r) => setTimeout(r, 500));
await page.locator('strat-character-screen [data-role="editor-tab"][data-tab="capabilities"]').first().click();
await new Promise((r) => setTimeout(r, 1500));
const facts = await page.evaluate(() => {
  const body = document.querySelector('strat-character-screen').shadowRoot.querySelector('[data-tab-body="capabilities"]');
  const el = body.querySelector('[data-role="capabilities-model"]');
  const cs = getComputedStyle(el);
  const bcs = getComputedStyle(body);
  const er = el.getBoundingClientRect();
  const br = body.getBoundingClientRect();
  const node = el.firstChild;
  const range = document.createRange();
  const lines = [];
  for (let i = 0; i < node.textContent.length; i += 1) {
    range.setStart(node, i); range.setEnd(node, i + 1);
    const r = range.getBoundingClientRect();
    if (r.width === 0) continue;
    const last = lines[lines.length - 1];
    if (!last || Math.abs(r.top - last.top) > 2) lines.push({ top: r.top, left: r.left, right: r.right, chars: 1, first: node.textContent[i] });
    else { last.right = r.right; last.chars += 1; last.last = node.textContent[i]; }
  }
  return {
    bodyContentLeft: br.left + parseFloat(bcs.paddingLeft), bodyContentRight: br.right - parseFloat(bcs.paddingRight),
    elLeft: er.left, elRight: er.right, elWidth: er.width, elHeight: er.height,
    fontSize: cs.fontSize, lineHeight: cs.lineHeight, overflowWrap: cs.overflowWrap, wordBreak: cs.wordBreak,
    paddingLeft: cs.paddingLeft, whiteSpace: cs.whiteSpace,
    lines: lines.map((l) => ({ topPx: Math.round(l.top * 10) / 10, leftPx: Math.round(l.left * 10) / 10, rightPx: Math.round(l.right * 10) / 10, chars: l.chars, first: l.first, last: l.last })),
    totalChars: Array.from(node.textContent).length,
  };
});
console.log(JSON.stringify(facts, null, 1));
await browser.close();
