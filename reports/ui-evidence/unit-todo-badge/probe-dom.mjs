import { chromium } from 'playwright';
const url = process.argv[2] || 'http://127.0.0.1:7723/';
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] });
const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const logs = [];
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`.slice(0, 300)));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`.slice(0, 300)));
try { await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 }); } catch (e) { console.log('GOTO ERR', e.message); }
await page.waitForTimeout(8000);
const dump = await page.evaluate(() => {
  const out = [];
  const walk = (node, depth) => {
    if (depth > 16) return;
    for (const el of node.querySelectorAll('*')) {
      if (el.shadowRoot) { out.push(`${'  '.repeat(depth)}SHADOW <${el.tagName.toLowerCase()} id=${el.id}>`); walk(el.shadowRoot, depth + 1); }
    }
    for (const el of node.querySelectorAll('[data-role]')) {
      out.push(`${'  '.repeat(depth)}[${el.dataset.role}] <${el.tagName.toLowerCase()}> ${(el.textContent || '').trim().slice(0, 140)}`);
    }
  };
  walk(document, 0);
  return { roles: out, canvases: [...document.querySelectorAll('canvas')].map((c) => ({ w: c.width, h: c.height, cw: c.clientWidth, ch: c.clientHeight })), title: document.title, bodyText: document.body.innerText.slice(0, 2500) };
}).catch((e) => ({ err: e.message }));
console.log('TITLE', dump.title);
console.log('CANVASES', JSON.stringify(dump.canvases));
console.log('--- BODY ---\n' + (dump.bodyText || dump.err));
console.log('--- ROLES ---\n' + (dump.roles || []).join('\n'));
console.log('--- LOGS ---\n' + logs.slice(-50).join('\n'));
await browser.close();
