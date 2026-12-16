import { chromium } from 'playwright';
const base = process.argv[2];
const log = (m) => { process.stdout.write(m + '\n'); };
const b = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox','--disable-dev-shm-usage','--disable-gpu'] });
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
const errs = [];
p.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0,200)); });
p.on('pageerror', (e) => errs.push('PAGEERROR ' + e.message.slice(0,200)));
log('goto...');
try { await p.goto(base, { waitUntil: 'domcontentloaded', timeout: 45000 }); log('goto ok'); }
catch (e) { log('goto failed: ' + e.message.slice(0,150)); }
log('wait...');
await p.waitForTimeout(10000);
log('evaluate...');
try {
  const info = await p.evaluate(() => {
    const ids = Array.from(document.querySelectorAll('[data-role]')).map((n) => n.getAttribute('data-role'));
    return { count: ids.length, ids, canvases: document.querySelectorAll('canvas').length, title: document.title };
  }, { timeout: 20000 });
  log(JSON.stringify(info));
} catch (e) { log('evaluate failed: ' + e.message.slice(0,150)); }
log('errors: ' + JSON.stringify(errs.slice(0,5)));
try { await p.screenshot({ path: '/tmp/probe.png', timeout: 60000 }); log('shot ok'); }
catch (e) { log('shot failed: ' + e.message.slice(0,150)); }
await b.close();
log('done');
