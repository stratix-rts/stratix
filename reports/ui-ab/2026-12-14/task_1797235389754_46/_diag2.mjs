import { createRequire } from 'node:module';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');
const WS_URL = 'ws://127.0.0.1:7851/ws/world-sync';
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox','--disable-gpu'] });
const ctx = await browser.newContext({ viewport: { width: 640, height: 900 } });
await ctx.addInitScript((u) => { window.electronAPI = { env: { STRATIX_WORLD_SYNC_URL: u } }; }, WS_URL);
const page = await ctx.newPage();
await page.goto('http://127.0.0.1:7853/?stratix-remote=1', { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForTimeout(6000);
const state = async (tag) => {
  const s = await page.evaluate(() => {
    const rl = document.querySelector('.hud-rail-left');
    const r = rl ? rl.getBoundingClientRect() : null;
    return { ov: document.documentElement.getAttribute('data-rts-overview'), railH: r ? Math.round(r.height) : -1, railTop: r ? Math.round(r.top) : -1, disp: rl ? getComputedStyle(rl).display : 'none-el' };
  });
  console.log(tag, JSON.stringify(s));
  return s;
};
await state('init');
// ① ESC
await page.keyboard.press('Escape');
await page.waitForTimeout(2500);
await state('after-ESC');
// ② 品牌按钮
const brand = page.locator('button:has-text("返回战场")').first();
console.log('brand count', await brand.count());
if (await brand.count()) { await brand.click({ timeout: 4000 }).catch(e => console.log('clickErr', String(e).slice(0,120))); }
await page.waitForTimeout(2500);
await state('after-brand');
// ③ 直接调 world 的 setProjectOverviewVisible(false)
const direct = await page.evaluate(() => {
  try {
    const urls = performance.getEntriesByType('resource').map(e => e.name).filter(n => /\/phaser\.js(\?|$)/.test(n));
    if (!urls.length) return 'no-phaser';
    return import(urls[urls.length-1]).then(mod => {
      const Phaser = mod.Scenes ? mod : mod.default;
      const proto = Phaser.Scenes.SceneManager.prototype;
      if (!proto.__diag) { const orig = proto.update; proto.update = function (...a) { window.__sxSM = this; return orig.apply(this, a); }; proto.__diag = true; }
      window.__sxSM.getScenes(false).forEach(s => { if (s && typeof s.setProjectOverviewVisible === 'function') s.setProjectOverviewVisible(false); });
      return 'called';
    });
  } catch (e) { return 'err ' + String(e).slice(0, 120); }
});
console.log('direct', direct);
await page.waitForTimeout(3000);
await state('after-direct');
await browser.close();
