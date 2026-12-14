/**
 * 真机取样 v5（R3）：针对 v4 的两处失败做定点修正。
 *
 * v4（capture4.mjs）的实测失败点（2026-12-15 本机）：
 *   ① FIND_BADGE 用 `document.querySelectorAll('*')` 全量走查 + shadow 递归
 *      —— HUD 里 Phaser canvas + 大量组件元素叠在一起，这个表达式在渲染进程
 *      被真机事件流压死后必然超时（实测 20 次查找全超时，每次 6–8s）。
 *      v5 改走**定点路径**：strat-agent-panel.shadowRoot → [data-role="detail"]
 *      → .queue-badge。不做全量走查。
 *   ② 顺序问题：v4 先查 DOM 再截图，DOM 卡死 ⇒ 整轮连图都没拍到。
 *      v5 改成**先图后问**：选中 → 等 1.2s → 立刻截图（保住 R2 测到的 0–3.5s 窗口），
 *      截图落盘后再去问 DOM 拿徽标读数与 rect；问不到就纯靠图像判读并如实标注。
 *
 * 纪律：对运行中实例只读 ——
 *   · 只发两条 HUD 自带的瞬态命令：unit.select（选中单位）、末尾 unit.select 还原
 *     采样前的全局选择集（净状态零变化）。
 *   · Never 立单 / 取消 / 确认任何任务；Never 改网关配置；Never 改业务代码。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';

const URL_ = process.argv[2] || 'http://127.0.0.1:7723/';
const TARGET_NAME = process.argv[3] || '';
const PORT = Number(process.argv[4] || 9333);
const FPS_MS = Number(process.env.FPS_MS || 140);
const OUT = path.resolve('reports/ui-evidence/unit-todo-badge');
const STAMP = process.env.STAMP || new Date().toISOString().replace(/[:.]/g, '-');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (...a) => console.log(`[+${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);
fs.mkdirSync(OUT, { recursive: true });

/* ── 拉 chromium（headless）────────────────────────────────────────── */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdp5-prof-'));
const proc = spawn('/usr/bin/chromium', [
  '--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu',
  '--enable-unsafe-swiftshader', '--hide-scrollbars', '--mute-audio',
  '--no-first-run', '--no-default-browser-check', '--disable-extensions',
  `--user-data-dir=${dir}`, `--remote-debugging-port=${PORT}`,
  '--window-size=1440,900', 'about:blank',
], { stdio: ['ignore', 'pipe', 'pipe'] });
proc.stderr.on('data', () => {});
const cleanup = () => { try { proc.kill('SIGKILL'); } catch { /* ignore */ } };
process.on('exit', cleanup);
process.on('SIGINT', () => { cleanup(); process.exit(130); });

let version = null;
for (let i = 0; i < 60; i += 1) {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/json/version`);
    if (r.ok) { version = await r.json(); break; }
  } catch { /* 等端口 */ }
  await sleep(250);
}
if (!version) { cleanup(); throw new Error('chromium 未在 15s 内起来'); }
log('chromium up:', version['User-Agent']);

/* ── 裸 CDP 客户端 ───────────────────────────────────────────────── */
const ws = new WebSocket(version.webSocketDebuggerUrl, {
  perMessageDeflate: false, maxPayload: 268 * 1024 * 1024,
});
await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
let msgId = 0;
const pending = new Map();
const events = [];
ws.on('message', (raw) => {
  const m = JSON.parse(raw.toString());
  if (m.id !== undefined) {
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.error) p.rej(new Error(m.error.message)); else p.res(m.result);
    return;
  }
  events.push(m);
});
const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
  const i = ++msgId;
  pending.set(i, { res, rej });
  ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) }));
});
const withTimeout = (p, ms, label) => Promise.race([
  p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} 超时 ${ms}ms`)), ms)),
]);
const evaluate = async (expression, sessionId, ms = 6000) => {
  const r = await withTimeout(send('Runtime.evaluate', {
    expression, returnByValue: true, awaitPromise: true, userGesture: true,
  }, sessionId), ms, 'evaluate');
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result?.value;
};

const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
await send('Page.enable', {}, sessionId);
await send('Runtime.enable', {}, sessionId);

/* ① 导航前注入 rAF 节流 —— 让 HUD 活着把徽标渲染出来（v3/v4 验证有效） */
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `(() => {
    const MIN = ${FPS_MS};
    let last = 0, seq = 0;
    const timers = new Map();
    window.__rafStop = false;
    window.requestAnimationFrame = (cb) => {
      if (window.__rafStop) return ++seq;
      const id = ++seq;
      const wait = Math.max(0, MIN - (performance.now() - last));
      const h = setTimeout(() => {
        timers.delete(id);
        if (window.__rafStop) return;
        last = performance.now();
        try { cb(last); } catch (e) {}
      }, wait);
      timers.set(id, h);
      return id;
    };
    window.cancelAnimationFrame = (id) => { const h = timers.get(id); if (h) { clearTimeout(h); timers.delete(id); } };
    window.__rafThrottleMs = MIN;
  })();`,
}, sessionId);
log(`rAF 节流注入（${FPS_MS}ms ≈ ${(1000 / FPS_MS).toFixed(1)}Hz）`);

await send('Emulation.setDeviceMetricsOverride', {
  width: 1440, height: 900, deviceScaleFactor: 1, mobile: false,
}, sessionId);
await send('Page.navigate', { url: URL_ }, sessionId);
log('navigated:', URL_);

/* ② HUD 就绪 —— 短超时 + 早退，别把窗口耗在轮询上 */
let state = null;
for (let i = 0; i < 25; i += 1) {
  await sleep(400);
  try {
    state = await evaluate(`(() => {
      const a = window.__srfApp; if (!a) return null;
      const s = a.snapshot();
      return {
        units: (s.units || []).map((u) => ({ id: u.id, name: u.name, characterId: u.characterId, status: u.status })),
        tasks: (s.tasks || []).map((t) => ({ id: t.id, characterId: t.characterId, status: t.status, prompt: (t.prompt || '').slice(0, 60) })),
        selection: s.selection,
      };
    })()`, sessionId, 3000);
  } catch { /* 渲染进程忙，继续等下一轮 */ }
  if (state && state.units.length > 0) break;
}
if (!state) { cleanup(); throw new Error('HUD 没起来（__srfApp 缺失或主线程被压死）'); }
log(`HUD 起来了：units=${state.units.length} tasks=${state.tasks.length}`);
log('采样前的全局选择集：', JSON.stringify(state.selection));

const ACTIVE = new Set(['queued', 'running', 'awaiting_approval']);
const activeByChar = new Map();
for (const t of state.tasks) {
  if (!ACTIVE.has(t.status)) continue;
  if (!activeByChar.has(t.characterId)) activeByChar.set(t.characterId, []);
  activeByChar.get(t.characterId).push(t);
}
const eligible = [...activeByChar.entries()].filter(([, l]) => l.length >= 2);
log('符合「同一角色 ≥2 在办」的角色：',
  eligible.length ? JSON.stringify(eligible.map(([c, l]) => [c, l.length])) : '（无）');

/* 目标单位：显式传名就用那个；否则挑符合条件的第一个 */
let unit = null;
if (TARGET_NAME) {
  unit = state.units.find((u) => u.name === TARGET_NAME) || null;
} else if (eligible.length) {
  const cid = eligible[0][0];
  unit = state.units.find((u) => u.characterId === cid) || null;
}
if (!unit) { cleanup(); throw new Error(`现场没有目标单位「${TARGET_NAME}」（units=${state.units.map((u) => u.name).join(',')}）`); }
log('目标单位：', JSON.stringify(unit));
const ownActive = activeByChar.get(unit.characterId) || [];
log('目标单位名下在办任务：', JSON.stringify(ownActive.map((t) => ({ id: t.id, status: t.status }))));

/* ③ 选中（唯一一条命令；末尾还原） */
let selectSent = false;
try {
  const r = await evaluate(`(() => {
    try {
      window.__srfApp.emitCommand({ type: 'unit.select', unitIds: [${JSON.stringify(unit.id)}], mode: 'set' });
      return 'ok';
    } catch (e) { return 'fail:' + e.message; }
  })()`, sessionId, 4000);
  selectSent = r === 'ok';
  log('unit.select →', r);
} catch (e) { log('unit.select 失败：', e.message); }

await sleep(600);

/* ④ 先问后图 —— 徽标 DOM 读数必须在「主线程还活着」的窗口内取。
 *    v5 初版把徽标查询排在截图策略之后（captureSurface/noSurface/beginFrame 各挂 20s），
 *    等到查询时主线程早已被真机事件流压死 ⇒ 6 次查询全超时。
 *    现在顺序改为：选中 → 0.6s → 立刻问徽标（定点路径，不做全量走查）→ 再截图。
 */
const FIND_BADGE = `(() => {
  const panel = document.querySelector('strat-agent-panel');
  const root = panel && panel.shadowRoot;
  if (!root) return { error: 'no-panel-shadow' };
  const detail = root.querySelector('[data-role="detail"]');
  if (!detail) return { error: 'no-detail' };
  // 定点：徽标在 detail 内的队列行上（agent-panel.ts:1237 的 span.queue-badge）。
  let el = detail.querySelector('.queue-badge') || detail.querySelector('[data-role="queue-badge"]');
  // 兜底：detail 内没找到时，在**面板自己的 shadowRoot** 内早退式找（不扫全文档 ——
  // v4 的 document.querySelectorAll('*') 全量走查正是超时根因）。
  if (!el) {
    const hit = root.querySelector('.queue-badge') || root.querySelector('[data-role="queue-badge"]');
    if (hit) el = hit;
  }
  if (!el) return { error: 'no-badge', detailText: (detail.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 300) };
  const r = el.getBoundingClientRect();
  const body = root.querySelector('[data-role="body"]');
  const br = body ? body.getBoundingClientRect() : r;
  return {
    badgeText: (el.textContent || '').trim(),
    badgeRect: { x: r.x, y: r.y, w: r.width, h: r.height },
    bodyRect: { x: br.x, y: br.y, w: br.width, h: br.height },
    detailText: (detail.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 400),
  };
})()`;
let badge = null;
for (let i = 0; i < 4; i += 1) {
  try {
    badge = await evaluate(FIND_BADGE, sessionId, 2500);
    if (badge && !badge.error) { log('徽标读数 →', badge.badgeText, JSON.stringify(badge.badgeRect)); break; }
    // no-badge 是**语义正确**（waiting=0 ⇒ 徽标不渲染），不是查询失败 ⇒ 不必重试。
    log('徽标查询返回：', JSON.stringify(badge));
    break;
  } catch (e) {
    log(`  第 ${i} 次徽标查询超时：${e.message}`);
    await sleep(400);
  }
}

/* ⑤ 截图 —— 抢 0–3.5s 窗口 */
const writePng = (name, b64) => {
  const p = path.join(OUT, name);
  fs.writeFileSync(p, Buffer.from(b64, 'base64'));
  log('已落盘', name, fs.statSync(p).size, 'bytes');
  return p;
};
const strategies = [
  ['captureSurface', async () => {
    const r = await withTimeout(send('Page.captureScreenshot', {
      format: 'png', fromSurface: true, captureBeyondViewport: false,
    }, sessionId), 20000, 'capture');
    return writePng(`hud-r3-${STAMP}.png`, r.data);
  }],
  ['captureNoSurface', async () => {
    const r = await withTimeout(send('Page.captureScreenshot', {
      format: 'png', fromSurface: false, captureBeyondViewport: false,
    }, sessionId), 20000, 'capture');
    return writePng(`hud-r3-${STAMP}.png`, r.data);
  }],
  ['beginFrame', async () => {
    const r = await withTimeout(send('HeadlessExperimental.beginFrame', {
      screenshot: { format: 'png' },
    }, sessionId), 20000, 'beginFrame');
    return writePng(`hud-r3-${STAMP}.png`, r.screenshotData);
  }],
  ['screencast', async () => {
    await send('Page.startScreencast', {
      format: 'png', maxWidth: 1440, maxHeight: 900, everyNthFrame: 1,
    }, sessionId);
    const st = Date.now();
    while (Date.now() - st < 20000) {
      await sleep(300);
      const f = events.find((e) => e.method === 'Page.screencastFrame');
      if (f) {
        await send('Page.stopScreencast', {}, sessionId);
        return writePng(`hud-r3-${STAMP}.png`, f.params.data);
      }
    }
    throw new Error('20s 内没等到 screencastFrame');
  }],
];
let shot = null;
for (const [name, run] of strategies) {
  try {
    shot = { strategy: name, file: `hud-r3-${STAMP}.png` };
    await run();
    log('截图策略命中：', name);
    break;
  } catch (e) {
    log('截图策略失败：', name, '—', e.message);
  }
}

/* ⑤ 停掉 rAF —— 渲染进程空闲下来，DOM 查询才有戏 */
try { await evaluate(`(() => { window.__rafStop = true; return true; })()`, sessionId, 3000); } catch { /* ignore */ }
await sleep(800);

/* ⑥ 还原全局选择集（净状态零变化）
 *    默认还原成采样前那一组；若传 FORCE_SELECT=<unitId> 则强制选回该单位 ——
 *    用于「本轮调试跑把全局选择集挪走了」时把它归位。
 */
const prevSel = state.selection?.unitIds || [];
const forceSel = process.env.FORCE_SELECT || '';
const restoreTo = forceSel ? [forceSel] : prevSel;
if (selectSent && restoreTo.length && restoreTo[0] !== unit.id) {
  try {
    await evaluate(`(() => {
      window.__srfApp.emitCommand({ type: 'unit.select', unitIds: ${JSON.stringify(restoreTo)}, mode: 'set' });
      return 'ok';
    })()`, sessionId, 4000);
    log('已还原选择集 →', JSON.stringify(restoreTo));
  } catch (e) { log('还原选择集失败：', e.message); }
} else {
  log('选择集无需还原（当前即是目标态）');
}

const meta = {
  capturedAt: new Date().toISOString(),
  hudUrl: URL_,
  chromium: version['User-Agent'],
  viewport: { width: 1440, height: 900 },
  rafThrottleMs: FPS_MS,
  screenshotStrategy: shot,
  selectionBefore: state.selection,
  targetUnit: unit,
  targetUnitActiveTasks: ownActive.map((t) => ({ taskId: t.id, status: t.status, prompt: t.prompt })),
  eligibleChars: eligible.map(([cid, l]) => ({ characterId: cid, active: l.map((t) => ({ id: t.id, status: t.status })) })),
  badge,
  badgeDomReadable: !!(badge && !badge.error),
};
fs.writeFileSync(path.join(OUT, `capture-meta-r3-${STAMP}.json`), JSON.stringify(meta, null, 2));
log(`meta → capture-meta-r3-${STAMP}.json`);
ws.close();
cleanup();
log('结束');
