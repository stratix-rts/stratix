// 调试探针：把页面状态（错误、看板 DOM、world-sync 连接）打出来。
// 用法：BOARD_GAP_URL=http://127.0.0.1:7741 node probe.mjs
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const URL_BASE = process.env.BOARD_GAP_URL || 'http://127.0.0.1:7741';
const browser = await chromium.launch({
  executablePath: '/usr/bin/chromium',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=swiftshader', '--enable-unsafe-swiftshader'],
});
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
const page = await ctx.newPage();
const logs = [];
page.on('pageerror', (e) => logs.push(`pageerror: ${e?.message ?? e}`));
page.on('console', (m) => logs.push(`console.${m.type()}: ${m.text()}`));
page.on('requestfailed', (r) => logs.push(`requestfailed: ${r.url()} ${r.failure()?.errorText}`));
await page.goto(`${URL_BASE}/?stratix-remote=1`, { waitUntil: 'commit', timeout: 60000 });
console.log('goto committed');
for (let i = 0; i < 12; i += 1) {
  await new Promise((r) => setTimeout(r, 5000));
  const state = await Promise.race([
    page.evaluate(() => {
      const board = document.querySelector('strat-task-board');
      const shadow = board?.shadowRoot;
      return {
        hasBoard: Boolean(board),
        hasShadow: Boolean(shadow),
        cards: shadow ? shadow.querySelectorAll('.card[data-task-card]').length : -1,
        columns: shadow ? shadow.querySelectorAll('[data-role="column"]').length : -1,
        summary: shadow?.querySelector('[data-role="summary"]')?.textContent ?? null,
        feedback: shadow?.querySelector('[data-role="feedback"]')?.textContent ?? null,
        canvas: Boolean(document.querySelector('#battlefield canvas')),
        readyState: document.readyState,
      };
    }).catch((e) => ({ error: String(e.message ?? e) })),
    new Promise((r) => setTimeout(() => r({ timeout: true }), 8000)),
  ]);
  console.log(i, JSON.stringify(state));
  if (state && state.cards > 0) break;
}
console.log('LOGS:\n' + logs.slice(0, 40).join('\n'));
await browser.close();
