/**
 * 演示模式 M0 第一刀 · A/B 取证（CDP 直连版，2026-12-16 · task_1797429806506_3）
 *
 * 为什么不用 playwright.launch：本机 playwright 拉起系统 chromium 后页面 target 会被立刻掐掉
 * （renderer 握手超时），手工 chromium + 极简 CDP 客户端稳定 ⇒ 走这条路。
 *
 * 用法：node capture-cdp.mjs <cdpPort> <urlMatch> <outPrefix> <manual|oneclick> <taskId>
 *   · manual   —— 基线侧：面板里手输 task id → 「读取并回放」；
 *   · oneclick —— 候选侧：点「⚡ 一键演示」（它自己挑候选）。
 */
import { connectPage, evaluate, shot } from './cdp.mjs';

const [, , cdpPort, urlMatch, outPrefix, mode, taskId] = process.argv;
if (!cdpPort || !outPrefix || !mode) {
  console.error('用法：node capture-cdp.mjs <cdpPort> <urlMatch> <outPrefix> <manual|oneclick> [taskId]');
  process.exit(2);
}

const PANEL = 'strat-demo-playback';
const cdp = await connectPage(Number(cdpPort), urlMatch);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(label, expr, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try {
      last = await evaluate(cdp, `(() => { try { return ${expr}; } catch (e) { return 'ERR ' + e.message; } })()`);
      if (last === true) return true;
    } catch (e) { last = 'CDP ' + e.message.slice(0, 80); }
    await sleep(1000);
  }
  throw new Error(`等待超时：${label}（最后一次读数 ${JSON.stringify(last)}）`);
}

/** 点击（自定义元素要点内部原生 button，否则组件监听收不到）。 */
async function clickIn(label, expr) {
  const r = await evaluate(cdp, `(() => { const el = ${expr}; if (!el) return 'missing'; const btn = el.shadowRoot?.querySelector('button') ?? el; btn.click(); return 'clicked'; })()`);
  if (r !== 'clicked') throw new Error(`点击失败：${label}（${r}）`);
}

const PANEL_EXPR = `document.querySelector('${PANEL}')`;
const SHADOW = `${PANEL_EXPR}?.shadowRoot`;

await waitFor('顶栏 overflow', `!!document.querySelector('[data-role="overflow"]')`);
await sleep(2000);

// 演示开关是「切」：先看 aria-pressed，已开就别再点（否则反而关掉）
const demoOn = await evaluate(cdp, `(() => { const b = document.querySelector('[data-role="demo"]'); if (!b) return null; return b.getAttribute('aria-pressed') === 'true'; })()`);
if (!demoOn) {
  await clickIn('顶栏 ⋯ 菜单', `document.querySelector('[data-role="overflow"]')`);
  await waitFor('溢出菜单展开', `!!document.querySelector('[data-role="overflow-menu"]') && !document.querySelector('[data-role="overflow-menu"]').hidden`, 20000);
  await clickIn('菜单里的演示模式', `document.querySelector('[data-role="demo"]')`);
}
await waitFor('演示回放面板', `!!${PANEL_EXPR}`, 30000);
await sleep(2500);

if (mode === 'manual') {
  await evaluate(cdp, `(() => { const el = ${SHADOW}.querySelector('[data-role="task-id"]'); el.value = ${JSON.stringify(taskId ?? '')}; el.dispatchEvent(new Event('input', { bubbles: true })); return el.value; })()`);
  await clickIn('读取并回放', `${SHADOW}.querySelector('[data-role="load"]')`);
} else {
  await clickIn('一键演示', `${SHADOW}.querySelector('[data-role="one-click"]')`);
}

await waitFor(
  '回放进入播放态',
  `(() => { const s = ${SHADOW}.querySelector('[data-role="status"]'); const t = s?.textContent ?? ''; return t.includes('播放中') || t.includes('已载入') || t.includes('已结束'); })()`,
  90000,
);
await sleep(3000);
await shot(cdp, `${outPrefix}-replay.png`);

// 4 倍速播到最后一拍 ⇒ 战报卡（两侧同拍 ⇒ 同数据可比）
await evaluate(cdp, `(() => { const el = ${SHADOW}.querySelector('[data-role="speed"]'); if (!el) return 'no-speed'; el.value = '4'; el.dispatchEvent(new Event('change', { bubbles: true })); return 'ok'; })()`);
await waitFor(
  '战报卡出现',
  `(() => { const r = ${SHADOW}.querySelector('[data-role="battle-report"]'); return !!r && !r.hidden; })()`,
  240000,
);
await sleep(1200);
await shot(cdp, `${outPrefix}-battle-report.png`);

const rect = await evaluate(cdp, `(() => { const r = ${PANEL_EXPR}.getBoundingClientRect(); return { x: Math.max(0, r.x - 12), y: Math.max(0, r.y - 12), width: Math.min(innerWidth - Math.max(0, r.x - 12), r.width + 24), height: Math.min(innerHeight - Math.max(0, r.y - 12), r.height + 24) }; })()`);
console.log('panel rect', JSON.stringify(rect));

const scenario = await evaluate(cdp, `(() => { const rows = [...${SHADOW}.querySelectorAll('[data-role="scenario-row"]')].map((r) => r.textContent.replace(/\\s+/g, ' ').trim()); return rows; })()`).catch(() => []);
console.log('scenario rows', JSON.stringify(scenario));
const status = await evaluate(cdp, `${SHADOW}.querySelector('[data-role="status"]')?.textContent ?? ''`).catch(() => '');
console.log('status', status.replace(/\s+/g, ' ').trim());
const report = await evaluate(cdp, `${SHADOW}.querySelector('[data-role="battle-report"]')?.textContent ?? ''`).catch(() => '');
console.log('report', report.replace(/\s+/g, ' ').trim().slice(0, 400));

cdp.close();
process.exit(0);
