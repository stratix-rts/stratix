import { chromium } from 'playwright';
const base = process.argv[2];
const b = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox','--disable-dev-shm-usage'], });
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
p.on('crash', () => console.log('PAGE CRASH'));
p.on('close', () => console.log('PAGE CLOSE'));
await p.goto(base, { waitUntil: 'domcontentloaded', timeout: 45000 });
console.log('goto ok');
for (let i = 0; i < 6; i++) {
  await p.waitForTimeout(2000);
  try {
    const t = await p.evaluate(() => document.querySelectorAll('[data-role]').length, { timeout: 5000 });
    console.log(i, 'roles=', t);
  } catch (e) { console.log(i, 'eval err', e.message.slice(0,80)); break; }
}
await b.close();
