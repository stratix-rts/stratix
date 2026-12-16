/**
 * 探针：掐掉精灵表请求后页面能不能快起来（活机 UnitLayer 精灵表驱逐活锁的绕行验证）。
 */
import { chromium } from 'playwright';

const [, , baseUrl] = process.argv;
const browser = await chromium.launch({
  executablePath: '/usr/bin/chromium',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const started = Date.now();
await page.route('**/spritesheets/**', (route) => route.abort());
await page.goto(baseUrl, { waitUntil: 'commit', timeout: 60000 });
await page.waitForSelector('[data-role="overflow"]', { timeout: 120000 }).catch(() => console.log('overflow timeout'));
console.log(`overflow ready in ${Date.now() - started}ms`);
await page.waitForTimeout(3000);
const t0 = Date.now();
const state = await page.evaluate(() => {
  const demo = document.querySelector('[data-role="demo"]');
  const menu = document.querySelector('[data-role="overflow-menu"]');
  return { demoFound: Boolean(demo), menuHidden: menu?.hidden ?? null, bodyLen: document.body.innerText.length };
}).catch((error) => ({ error: String(error).slice(0, 120) }));
console.log(`evaluate in ${Date.now() - t0}ms ${JSON.stringify(state)}`);
const t1 = Date.now();
await page.click('[data-role="overflow"]', { force: true, timeout: 20000 })
  .then(() => console.log(`click ok in ${Date.now() - t1}ms`))
  .catch((error) => console.log(`click failed ${error.message.slice(0, 120)}`));
await page.waitForTimeout(1000);
const t2 = Date.now();
const menuState = await page.evaluate(() => {
  const menu = document.querySelector('[data-role="overflow-menu"]');
  const demo = document.querySelector('[data-role="demo"]');
  return { menuHidden: menu?.hidden ?? null, demoHidden: demo?.hidden ?? null };
}).catch((error) => ({ error: String(error).slice(0, 120) }));
console.log(`menu state in ${Date.now() - t2}ms ${JSON.stringify(menuState)}`);
const t3 = Date.now();
await page.screenshot({ path: 'reports/ui-ab/2026-12-17-demo-mode-p2/probe-boot.png', timeout: 60000 })
  .then(() => console.log(`screenshot ok in ${Date.now() - t3}ms`))
  .catch((error) => console.log(`screenshot failed ${error.message.slice(0, 120)}`));
await browser.close();
