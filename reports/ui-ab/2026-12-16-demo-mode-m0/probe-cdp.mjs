import { chromium } from 'playwright';
const cdp = process.argv[2];
const b = await chromium.connectOverCDP(cdp, { timeout: 120000 });
const ctx = b.contexts()[0];
const pages = ctx.pages();
console.log('pages:', pages.length, pages.map((p) => p.url()));
const p = pages.find((x) => x.url().startsWith('http'));
p.on('close', () => console.log('PAGE CLOSE'));
const info = await p.evaluate(() => {
  const ids = Array.from(document.querySelectorAll('[data-role]')).map((n) => n.getAttribute('data-role'));
  return { count: ids.length, ids, canvases: document.querySelectorAll('canvas').length };
});
console.log(JSON.stringify(info));
try { await p.screenshot({ path: '/tmp/probe-cdp.png', timeout: 120000 }); console.log('shot ok'); }
catch (e) { console.log('shot fail ' + e.message.slice(0,120)); }
await b.close();
