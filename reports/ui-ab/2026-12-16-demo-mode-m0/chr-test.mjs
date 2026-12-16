import { chromium } from 'playwright';
const b = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox','--disable-dev-shm-usage','--disable-gpu'] });
const p = await b.newPage({ viewport: { width: 800, height: 600 } });
console.log('launched');
await p.setContent('<h1>hello</h1>');
await p.screenshot({ path: '/tmp/chr-test.png', timeout: 30000 });
console.log('shot ok');
await b.close();
