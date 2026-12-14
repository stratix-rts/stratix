/** 真机取样（续 WIP）：HUD 单位「试锋」的待办徽标 —— 裸 CDP 驱动，分步打点 + 单步超时。
 *  纪律（红线 2）：只读。发的两条命令都是 HUD 自带的瞬态命令（unit.select / unit.focus），
 *  不立单 / 不取消 / 不确认任何任务；不改网关配置。
 *  与上轮 capture.mjs 的差别：每步带毫秒打点与硬超时，避免某一步挂死导致整轮空转。
 */
import fs from 'node:fs';
import { launchChromium, Cdp, openPage, evaluate, screenshot } from './cdp.mjs';

const t0 = Date.now();
const log = (...a) => console.log(`[+${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);
const capped = (p, ms, tag) => Promise.race([
  p,
  new Promise((_, rej) => setTimeout(() => rej(new Error(`步骤超时：${tag}（${ms}ms）`)), ms)),
]);

const URL = process.argv[2] || 'http://127.0.0.1:7723/';
const OUT = 'reports/ui-evidence/unit-todo-badge';
const TARGET_NAME = process.argv[3] || '试锋';
const PORT = Number(process.argv[4] || 9333);
const STAMP = process.env.STAMP || new Date().toISOString().replace(/[:.]/g, '-');

const { proc, port, version } = await launchChromium({ port: PORT });
log('chromium 就绪', version.Browser, 'port', port);
const cdp = await capped(Cdp.connect(version.webSocketDebuggerUrl), 15000, 'Cdp.connect');
const { sessionId } = await capped(openPage(cdp, URL, { width: 1920, height: 1080 }), 30000, 'openPage');
log('页面打开', URL);

// 关掉首启向导（只改本次浏览器 profile 的 localStorage，不动服务端）
await capped(evaluate(cdp, sessionId, `(() => { try { localStorage.setItem('stratix.onboarding.tour.done','1'); } catch (e) {} return true; })()`), 10000, 'localStorage');
log('首启向导标记已置');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ① 等应用起来 + 抓现场
let state = null;
for (let i = 0; i < 30; i += 1) {
  await sleep(1000);
  state = await capped(evaluate(cdp, sessionId, `(() => {
    const app = window.__srfApp; if (!app) return null;
    const s = app.snapshot();
    return {
      units: (s.units || []).map((u) => ({ id: u.id, name: u.name, characterId: u.characterId, status: u.status })),
      selection: s.selection,
      tasks: (s.tasks || []).map((t) => ({ id: t.id, characterId: t.characterId, status: t.status, prompt: (t.prompt||'').slice(0,60) })),
    };
  })()`), 10000, 'snapshot');
  if (state) break;
}
if (!state) throw new Error('__srfApp 没出现：HUD 没起来');
const unit = state.units.find((u) => u.name === TARGET_NAME);
if (!unit) throw new Error(`现场没有单位「${TARGET_NAME}」`);
const ownTasks = state.tasks.filter((t) => t.characterId === unit.characterId);
log(`现场：单位 ${state.units.length} 个 / 任务 ${state.tasks.length} 条；「${TARGET_NAME}」名下 ${ownTasks.length} 条`);
log('「试锋」任务：', JSON.stringify(ownTasks));

// ② 选中 + 聚焦（HUD 自带命令，不动任务）
log('发 unit.select / unit.focus …');
await capped(evaluate(cdp, sessionId, `(() => {
  const app = window.__srfApp;
  try { app.emitCommand({ type: 'unit.select', unitIds: [${JSON.stringify(unit.id)}], mode: 'set' }); } catch (e) { return 'select-fail:' + e.message; }
  try { app.emitCommand({ type: 'unit.focus', unitId: ${JSON.stringify(unit.id)} }); } catch (e) { return 'focus-fail:' + e.message; }
  return 'ok';
})()`, { awaitPromise: false }), 15000, 'emitCommand');
log('命令已发');

await sleep(2500);

// ③ 找徽标（页面主线程可能已被 HUD 的世界同步压死 → 求值可能超时；超时也要先把图拍下来）
const FIND = `(() => {
  const find = (root) => {
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) { const hit = find(el.shadowRoot); if (hit) return hit; }
      if (el.dataset && el.dataset.role === 'queue-badge') return el;
    }
    return null;
  };
  const el = find(document);
  if (!el) return null;
  const detail = el.closest('[data-role="detail"]') || el.parentElement;
  const panel = (detail.closest('[data-role="body"]') || detail);
  const r = el.getBoundingClientRect();
  const dr = detail.getBoundingClientRect();
  const pr = panel.getBoundingClientRect();
  return {
    badgeText: el.textContent,
    badgeRect: { x: r.x, y: r.y, w: r.width, h: r.height },
    detailRect: { x: dr.x, y: dr.y, w: dr.width, h: dr.height },
    panelRect: { x: pr.x, y: pr.y, w: pr.width, h: pr.height },
    detailText: (detail.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 400),
    panelText: (panel.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 900),
  };
})()`;

let badge = null;
for (let i = 0; i < 6; i += 1) {
  await sleep(900);
  try {
    badge = await capped(evaluate(cdp, sessionId, FIND), 6000, 'find-badge');
  } catch (e) {
    log(`第 ${(i + 1) * 0.9}s 求值失败（主线程疑似被压死）：`, e.message);
    break;
  }
  if (badge) { log(`第 ${((i + 1) * 0.9).toFixed(1)}s：徽标出现 →`, badge.badgeText); break; }
}
if (!badge) log('未取到徽标读数（求值挂死）；改为直接拍全屏，靠图上肉眼取证');

await sleep(1200);

// ④ 截图（先全屏 —— 主线程再死也能拍到）
const clipOf = (r, pad = 14) => ({
  x: Math.max(0, r.x - pad), y: Math.max(0, r.y - pad),
  width: Math.min(1920 - Math.max(0, r.x - pad), r.w + pad * 2),
  height: Math.min(1080 - Math.max(0, r.y - pad), r.h + pad * 2),
});
const shots = [
  [`${OUT}/hud-full-${STAMP}.png`, null],
  [`${OUT}/unit-card-queue-badge-${STAMP}.png`, badge ? clipOf(badge.detailRect) : null],
  [`${OUT}/agent-panel-${STAMP}.png`, badge ? clipOf(badge.panelRect) : null],
];
for (const [path, clip] of shots) {
  if (path.includes('queue-badge') && !badge) continue;
  if (path.includes('agent-panel') && !badge) continue;
  try {
    await capped(screenshot(cdp, sessionId, path, clip ? { clip } : {}), 25000, `screenshot ${path}`);
    log('落盘 →', path, fs.statSync(path).size, 'bytes');
  } catch (e) {
    log('截图失败', path, e.message);
  }
}

let finalState = null;
try {
  finalState = await capped(evaluate(cdp, sessionId, `(() => {
  const s = window.__srfApp.snapshot();
  return { selection: s.selection, tasks: (s.tasks||[]).map(t => ({id:t.id,characterId:t.characterId,status:t.status})) };
})()`), 8000, 'final-snapshot');
} catch (e) {
  log('收尾快照失败（主线程疑似已压死）：', e.message);
}

const meta = {
  capturedAt: new Date().toISOString(),
  hudUrl: URL,
  chromium: version['User-Agent'],
  unit,
  badge,
  selectionAfter: finalState.selection,
  unitOwnTasks: ownTasks,
  allTaskCount: state.tasks.length,
  shots: shots.map(([p]) => p),
};
fs.writeFileSync(`${OUT}/capture-meta-${STAMP}.json`, JSON.stringify(meta, null, 2));
log('meta →', `${OUT}/capture-meta-${STAMP}.json`);
console.log(JSON.stringify({ badgeText: badge.badgeText, unitOwnTasks: ownTasks }, null, 2));
cdp.close();
proc.kill('SIGKILL');
log('结束');
