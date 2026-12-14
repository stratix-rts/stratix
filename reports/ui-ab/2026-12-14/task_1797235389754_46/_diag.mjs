import { createRequire } from 'node:module';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');
const WS_URL = 'ws://127.0.0.1:7851/ws/world-sync';
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox','--disable-gpu'] });
const ctx = await browser.newContext({ viewport: { width: 640, height: 900 } });
await ctx.addInitScript((u) => { window.electronAPI = { env: { STRATIX_WORLD_SYNC_URL: u } }; }, WS_URL);
const page = await ctx.newPage();
await page.goto('http://127.0.0.1:7853/?stratix-remote=1', { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForTimeout(3000);
for (let i = 0; i < 12; i++) {
  const info = await page.evaluate(() => {
    const out = { htmlAttrs: [...document.documentElement.attributes].map(a => a.name + '=' + a.value).join(' '), buttons: [], rail: null, agent: null };
    const walk = (r, depth) => {
      for (const el of r.querySelectorAll('button,[role="button"]')) {
        const t = (el.textContent || '').trim().slice(0, 18);
        const b = el.getBoundingClientRect();
        if (t && b.width > 0 && b.height > 0) out.buttons.push(t);
      }
      if (depth < 4) for (const el of r.querySelectorAll('*')) if (el.shadowRoot) walk(el.shadowRoot, depth + 1);
    };
    walk(document, 0);
    const rl = document.querySelector('.hud-rail-left');
    if (rl) { const r = rl.getBoundingClientRect(); out.rail = { h: Math.round(r.height), top: Math.round(r.top), display: getComputedStyle(rl).display }; }
    const ap = document.querySelector('strat-agent-panel');
    if (ap) { const r = ap.getBoundingClientRect(); out.agent = { h: Math.round(r.height), top: Math.round(r.top), w: Math.round(r.width) }; }
    return out;
  });
  console.log('poll', i, JSON.stringify(info));
  const btn = page.locator('text=进入项目').first();
  if (await btn.count()) { await btn.click({ timeout: 3000 }).catch(e => console.log('clickfail', String(e).slice(0,80))); console.log('clicked 进入项目'); }
  await page.waitForTimeout(2500);
}
await browser.close();
