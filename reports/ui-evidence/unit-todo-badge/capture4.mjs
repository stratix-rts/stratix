/**
 * 真机取样 v4：rAF 先节流 → 让 HUD 把徽标渲染出来 → 再把 rAF 彻底停掉 → 截图。
 *
 * 迭代史（本机 2026-12-14 真实日志）：
 *   v1 capture.mjs / capture-x11.mjs / _shot-variants.mjs —— Page.captureScreenshot 挂死。
 *   v2 capture2.mjs —— 注入 rAF 节流前就发 unit.select，渲染进程 68% CPU，
 *      evaluate 被饿死（12s 超时），截图根本没轮到。
 *   v3 capture3.mjs —— rAF 节流有效（1.1s 就拿到快照），但「全 DOM 走查 + 取 rect」的
 *      dump 表达式太重，evaluate 又超时；且节流后 Phaser 仍会补帧，CPU 再上 100%。
 *   v4（本脚本）—— ① rAF 节流 140ms 只用于「让 HUD 活着把徽标渲染出来」；
 *      ② 徽标查找用**早退**遍历（找到即停），不做全量 role 走查；
 *      ③ 徽标到位后把 rAF **彻底停掉**（window.__rafStop），渲染进程空闲下来，
 *         合成器才能产出新帧 ⇒ Page.captureScreenshot 返回。
 *
 * 纪律：对运行中实例只读——只发 unit.select / unit.focus 两条 HUD 自带瞬态命令；
 *       Never 立单 / 取消 / 确认任何任务；Never 改网关配置。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import WebSocket from 'ws';

const URL_ = process.argv[2] || 'http://127.0.0.1:7723/';
const OUT = path.resolve('reports/ui-evidence/unit-todo-badge');
const TARGET_NAME = process.argv[3] || '试锋';
const PORT = Number(process.argv[4] || 9333);
const FPS_MS = Number(process.argv[5] || 140);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (...a) => {
  const line = `[${((Date.now() - t0) / 1000).toFixed(1)}s] ${a.join(' ')}`;
  console.log(line);
  fs.appendFileSync('/tmp/capture4.log', line + '\n');
};
fs.writeFileSync('/tmp/capture4.log', '');
fs.mkdirSync(OUT, { recursive: true });

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdp4-prof-'));
const proc = spawn('/usr/bin/chromium', [
  '--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu',
  '--enable-unsafe-swiftshader', '--hide-scrollbars', '--mute-audio',
  '--no-first-run', '--no-default-browser-check', '--disable-extensions',
  `--user-data-dir=${dir}`, `--remote-debugging-port=${PORT}`,
  '--window-size=1920,1080', 'about:blank',
], { stdio: ['ignore', 'pipe', 'pipe'] });
proc.stderr.on('data', () => {});

let version = null;
for (let i = 0; i < 60; i += 1) {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/json/version`);
    if (r.ok) { version = await r.json(); break; }
  } catch { /* 等端口 */ }
  await sleep(250);
}
if (!version) { proc.kill('SIGKILL'); throw new Error('chromium 未在 15s 内起来'); }
log('chromium up:', version['User-Agent']);

const ws = new WebSocket(version.webSocketDebuggerUrl, { perMessageDeflate: false, maxPayload: 268 * 1024 * 1024 });
await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
let id = 0;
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
  const i = ++id;
  pending.set(i, { res, rej });
  ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) }));
});
const withTimeout = (p, ms, label) => Promise.race([
  p,
  new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} 超时 ${ms}ms`)), ms)),
]);
const evaluate = async (expression, sessionId, ms = 10000) => {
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

/* ① 页面脚本之前注入 rAF 节流 + 停机开关 */
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `(() => {
    const MIN = ${FPS_MS};
    const orig = window.requestAnimationFrame ? window.requestAnimationFrame.bind(window) : null;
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

await send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false }, sessionId);
await send('Page.navigate', { url: URL_ }, sessionId);
log('navigated:', URL_);

await evaluate(`(() => { try { localStorage.setItem('stratix.onboarding.tour.done','1'); } catch (e) {} return true; })()`, sessionId);

let state = null;
for (let i = 0; i < 40; i += 1) {
  await sleep(1000);
  state = await evaluate(`(() => {
    const a = window.__srfApp; if (!a) return null;
    const s = a.snapshot();
    return {
      units: (s.units || []).map((u) => ({ id: u.id, name: u.name, characterId: u.characterId, status: u.status })),
      selection: s.selection,
      tasks: (s.tasks || []).map((t) => ({ id: t.id, characterId: t.characterId, status: t.status })),
    };
  })()`, sessionId);
  if (state) break;
}
if (!state) { proc.kill('SIGKILL'); throw new Error('HUD 没起来（__srfApp 缺失）'); }
log('HUD 起来了：units=', state.units.length, 'tasks=', state.tasks.length);

const unit = state.units.find((u) => u.name === TARGET_NAME);
if (!unit) { proc.kill('SIGKILL'); throw new Error(`现场没有单位「${TARGET_NAME}」`); }
log('目标单位:', JSON.stringify(unit));

/* ② 选中单位（HUD 自带命令；不动任何任务） */
await evaluate(`(() => {
  const a = window.__srfApp;
  a.emitCommand({ type: 'unit.select', unitIds: [${JSON.stringify(unit.id)}], mode: 'set' });
  return true;
})()`, sessionId);
log('已发 unit.select');

/* ③ 早退式徽标查找（找到即停，不做全量走查） */
const FIND_BADGE = `(() => {
  const find = (root, depth) => {
    if (depth > 12) return null;
    const list = root.querySelectorAll('*');
    for (let i = 0; i < list.length; i += 1) {
      const el = list[i];
      const role = el.dataset && el.dataset.role;
      if (role === 'queue-badge') return el;
      if (el.classList && el.classList.contains('queue-badge')) return el;
    }
    for (let i = 0; i < list.length; i += 1) {
      if (list[i].shadowRoot) { const h = find(list[i].shadowRoot, depth + 1); if (h) return h; }
    }
    return null;
  };
  const el = find(document, 0);
  if (!el) return null;
  const detail = el.closest('[data-role="detail"]') || el.parentElement;
  const body = detail.closest('[data-role="body"]') || detail;
  const r = el.getBoundingClientRect(), dr = detail.getBoundingClientRect(), br = body.getBoundingClientRect();
  return {
    badgeText: el.textContent,
    badgeRect: { x: r.x, y: r.y, w: r.width, h: r.height },
    detailRect: { x: dr.x, y: dr.y, w: dr.width, h: dr.height },
    bodyRect: { x: br.x, y: br.y, w: br.width, h: br.height },
    detailText: (detail.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 600),
    bodyText: (body.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 1500),
  };
})()`;

let badge = null;
for (let i = 0; i < 20; i += 1) {
  await sleep(800);
  try {
    badge = await evaluate(FIND_BADGE, sessionId, 6000);
  } catch (e) {
    log('  第', i, '次查找超时（渲染进程忙）');
    continue;
  }
  if (badge) { log('徽标在第', i, '次查找出现'); break; }
}
if (!badge) {
  log('未找到 queue-badge，尝试点开单位行');
  try {
    await evaluate(`(() => {
      const want = ${JSON.stringify(TARGET_NAME)};
      const walk = (root) => {
        for (const el of root.querySelectorAll('*')) {
          if (el.shadowRoot) walk(el.shadowRoot);
          if ((el.textContent || '').trim() === want && el.getBoundingClientRect().width > 0) {
            for (const ev of ['pointerdown','mousedown','mouseup','click']) {
              el.dispatchEvent(new MouseEvent(ev, { bubbles: true, composed: true, cancelable: true, view: window }));
            }
          }
        }
      };
      walk(document);
      return true;
    })()`, sessionId, 8000);
    await sleep(2500);
    badge = await evaluate(FIND_BADGE, sessionId, 8000);
  } catch (e) { log('点开失败:', e.message); }
}
if (!badge) { proc.kill('SIGKILL'); throw new Error('页面里找不到 queue-badge'); }

log('徽标读数:', JSON.stringify(badge.badgeText), 'rect=', JSON.stringify(badge.badgeRect));
log('detail 文本:', badge.detailText);
log('body 文本:', (badge.bodyText || '').slice(0, 400));

/* ④ 停掉 rAF —— 渲染进程空闲下来，合成器才能出帧 */
await evaluate(`(() => { window.__rafStop = true; return true; })()`, sessionId, 5000).catch(() => {});
log('rAF 已停');
await sleep(1500);

/* ⑤ 截图 */
const writePng = (name, b64) => {
  const p = path.join(OUT, name);
  fs.writeFileSync(p, Buffer.from(b64, 'base64'));
  log('已落盘', name, fs.statSync(p).size, 'bytes');
  return p;
};

const strategies = [
  ['S1-captureSurface', async () => {
    const r = await withTimeout(send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false }, sessionId), 30000, 'capture');
    return writePng('hud-full-1920x1080.png', r.data);
  }],
  ['S2-captureNoSurface', async () => {
    const r = await withTimeout(send('Page.captureScreenshot', { format: 'png', fromSurface: false, captureBeyondViewport: false }, sessionId), 30000, 'capture');
    return writePng('hud-full-1920x1080.png', r.data);
  }],
  ['S3-beginFrame', async () => {
    const r = await withTimeout(send('HeadlessExperimental.beginFrame', { screenshot: { format: 'png' } }, sessionId), 30000, 'beginFrame');
    return writePng('hud-full-1920x1080.png', r.screenshotData);
  }],
  ['S4-screencast', async () => {
    await send('Page.startScreencast', { format: 'png', maxWidth: 1920, maxHeight: 1080, everyNthFrame: 1 }, sessionId);
    const st = Date.now();
    while (Date.now() - st < 20000) {
      await sleep(400);
      const f = events.find((e) => e.method === 'Page.screencastFrame');
      if (f) { await send('Page.stopScreencast', {}, sessionId); return writePng('hud-full-1920x1080.png', f.params.data); }
    }
    throw new Error('20s 内没等到 screencastFrame');
  }],
];

let done = null;
for (const [name, run] of strategies) {
  try {
    const p = await run();
    log('策略命中:', name);
    done = { strategy: name, file: path.basename(p) };
    break;
  } catch (e) {
    log('策略失败:', name, '—', e.message);
  }
}
if (!done) { proc.kill('SIGKILL'); throw new Error('所有截图策略都失败'); }

/* ⑥ 局部放大 */
const pad = (r, p = 14) => ({
  x: Math.max(0, r.x - p), y: Math.max(0, r.y - p),
  width: Math.min(1920, r.w + p * 2), height: Math.min(1080, r.h + p * 2),
});
for (const [name, rect] of [
  ['unit-card-shifeng-queue-badge.png', badge.detailRect],
  ['agent-panel-shifeng.png', badge.bodyRect],
  ['badge-closeup.png', badge.badgeRect],
]) {
  try {
    const r = await withTimeout(send('Page.captureScreenshot', {
      format: 'png', fromSurface: true, captureBeyondViewport: false, clip: { ...pad(rect), scale: 1 },
    }, sessionId), 25000, 'clip');
    writePng(name, r.data);
  } catch (e) {
    log('局部图失败:', name, '—', e.message);
  }
}

const finalState = await evaluate(`(() => {
  const s = window.__srfApp.snapshot();
  return {
    selection: s.selection,
    tasks: (s.tasks || []).map((t) => ({ id: t.id, characterId: t.characterId, status: t.status })),
  };
})()`, sessionId, 8000).catch((e) => ({ error: e.message }));

const meta = {
  capturedAt: new Date().toISOString(),
  hudUrl: URL_,
  chromium: version['User-Agent'],
  viewport: { width: 1920, height: 1080 },
  rafThrottleMs: FPS_MS,
  screenshotStrategy: done,
  unit,
  badge,
  selectionBefore: state.selection,
  selectionAfter: finalState.selection,
  tasksAfter: finalState.tasks,
};
fs.writeFileSync(path.join(OUT, 'capture-meta.json'), JSON.stringify(meta, null, 2));
log('meta 已写 capture-meta.json');
ws.close();
proc.kill('SIGKILL');
log('完成');
