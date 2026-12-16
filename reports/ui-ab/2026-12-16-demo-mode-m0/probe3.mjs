import { chromium } from 'playwright';
const base = process.argv[2];
const dir = process.argv[3];
const ctx = await chromium.launchPersistentContext(dir, {
  executablePath: '/usr/bin/chromium',
  args: ['--no-sandbox','--disable-dev-shm-usage','--enable-unsafe-swiftshader','--disable-gpu'],
  viewport: { width: 1440, height: 900 },
});
const p = await ctx.newPage();
p.on('crash', () => console.log('PAGE CRASH'));
p.on('close', () => console.log('PAGE CLOSE'));
await p.goto(base, { waitUntil: 'domcontentloaded', timeout: 60000 });
console.log('goto ok');
await p.waitForTimeout(8000);
const info = await p.evaluate(() => {
  const ids = Array.from(document.querySelectorAll('[data-role]')).map((n) => n.getAttribute('data-role'));
  return { count: ids.length, ids, canvases: document.querySelectorAll('canvas').length };
});
console.log(JSON.stringify(info));
try { await p.screenshot({ path: '/tmp/probe3.png', timeout: 120000 }); console.log('shot ok'); }
catch (e) { console.log('shot fail ' + e.message.slice(0,120)); }
await ctx.close();
