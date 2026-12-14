/**
 * 真机取样 v2：绕开 Page.captureScreenshot 在 Phaser WebGL 上挂死的问题。
 *
 * 上轮现场（2026-12-14 本机实测）：
 *   - probe-state.mjs（headless=new + --disable-gpu）能成功 evaluate 读到 HUD 快照
 *     ⇒ 页面逻辑与 CDP 求值链路是好的；
 *   - capture.mjs / capture-x11.mjs / _shot-variants.mjs 全部卡死在
 *     Page.captureScreenshot ⇒ 瓶颈是「合成器要出一帧 Phaser WebGL 场景」。
 *
 * 本脚本对策（按优先级逐个试，每个 35s 超时，命中即止）：
 *   S1 fromSurface:false        —— 不经合成器表面，直接取渲染器输出
 *   S2 HeadlessExperimental.beginFrame —— 强制出一帧并带截图返回（headless 专用）
 *   S3 hideCanvas + capture     —— 把 Phaser 画布 display:none（WebGL 不再占合成器），
 *                                   HUD 是 DOM 覆盖层，徽标照旧是真实渲染像素
 *   S4 quiesce + hideCanvas + beginFrame —— 再叠加暂停 Phaser 主循环
 *   S5 screencast               —— 逐帧事件流取帧
 *   S6 fromSurface:false（hideCanvas 后再试一次）
 *
 * 纪律：对运行中实例只读——只发 unit.select / unit.focus 两条 HUD 自带的瞬态命令；
 *       Never 立单 / 取消 / 确认任何任务；Never 改网关配置。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import WebSocket from 'ws';

const URL = process.argv[2] || 'http://127.0.0.1:7723/';
const OUT = path.resolve('reports/ui-evidence/unit-todo-badge');
const TARGET_NAME = process.argv[3] || '试锋';
const PORT = Number(process.argv[4] || 9333);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (...a) => {
  const line = `[${((Date.now() - t0) / 1000).toFixed(1)}s] ${a.join(' ')}`;
  console.log(line);
  fs.appendFileSync('/tmp/capture2.log', line + '\n');
};
fs.writeFileSync('/tmp/capture2.log', '');
fs.mkdirSync(OUT, { recursive: true });

/* ---------- 启动 chromium（沿用 probe-state 已验证可用的 flag 组合） ---------- */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdp2-prof-'));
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
  } catch { /* 端口还没起来 */ }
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
  pending.set(i, { res: res, rej: rej });
  ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) }));
});
const withTimeout = (p, ms, label) => Promise.race([
  p,
  new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} 超时 ${ms}ms`)), ms)),
]);
const evaluate = async (expression, sessionId) => {
  const r = await send('Runtime.evaluate', {
    expression, returnByValue: true, awaitPromise: true, userGesture: true,
  }, sessionId);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result?.value;
};

const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
await send('Page.enable', {}, sessionId);
await send('Runtime.enable', {}, sessionId);
await send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false }, sessionId);
await send('Page.navigate', { url: URL }, sessionId);
log('navigated:', URL);

await evaluate(`(() => { try { localStorage.setItem('stratix.onboarding.tour.done','1'); } catch (e) {} return true; })()`, sessionId);

/* ---------- 等 HUD 应用起来 ---------- */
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
log('HUD 起来了，units=', state.units.length, 'tasks=', state.tasks.length);

const unit = state.units.find((u) => u.name === TARGET_NAME);
if (!unit) { proc.kill('SIGKILL'); throw new Error(`现场没有单位「${TARGET_NAME}」`); }
log('目标单位:', JSON.stringify(unit));

/* ---------- 选中 + 聚焦（HUD 自带命令；不动任何任务） ---------- */
await evaluate(`(() => {
  const a = window.__srfApp;
  a.emitCommand({ type: 'unit.select', unitIds: [${JSON.stringify(unit.id)}], mode: 'set' });
  a.emitCommand({ type: 'unit.focus', unitId: ${JSON.stringify(unit.id)} });
  return true;
})()`, sessionId);
log('已发 unit.select + unit.focus');

/* ---------- 等徽标渲染出来 ---------- */
let badge = null;
for (let i = 0; i < 25; i += 1) {
  await sleep(700);
  badge = await evaluate(`(() => {
    const find = (root) => {
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) { const h = find(el.shadowRoot); if (h) return h; }
        if (el.dataset && el.dataset.role === 'queue-badge') return el;
      }
      return null;
    };
    const el = find(document);
    if (!el) return null;
    const detail = el.closest('[data-role="detail"]') || el.parentElement;
    const body = detail.closest('[data-role="body"]') || detail;
    const r = el.getBoundingClientRect(), dr = detail.getBoundingClientRect(), br = body.getBoundingClientRect();
    return {
      badgeText: el.textContent,
      badgeRect: { x: r.x, y: r.y, w: r.width, h: r.height },
      detailRect: { x: dr.x, y: dr.y, w: dr.width, h: dr.height },
      bodyRect: { x: br.x, y: br.y, w: br.width, h: br.height },
      detailText: (detail.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 500),
      bodyText: (body.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 1200),
    };
  })()`, sessionId);
  if (badge) break;
}
if (!badge) { proc.kill('SIGKILL'); throw new Error('面板没渲染出 queue-badge'); }
log('徽标读数:', JSON.stringify(badge.badgeText), 'rect=', JSON.stringify(badge.badgeRect));
log('detail 文本:', badge.detailText);
await sleep(1200);

/* ---------- 截图策略（逐个试，命中即止） ---------- */
const writePng = (name, b64) => {
  const p = path.join(OUT, name);
  fs.writeFileSync(p, Buffer.from(b64, 'base64'));
  log('已落盘', name, fs.statSync(p).size, 'bytes');
  return p;
};

const HIDDEN_CANVAS = `(() => {
  let n = 0;
  for (const c of document.querySelectorAll('canvas')) { c.style.display = 'none'; n += 1; }
  const bf = document.getElementById('battlefield');
  if (bf) bf.style.display = 'none';
  return n;
})()`;

const QUIESCE = `(() => {
  const g = (window.game || (window.__srfApp && window.__srfApp.game) || (window.__srfApp && window.__srfApp._game));
  if (g && g.loop) { try { g.loop.sleep(); } catch (e) {} }
  if (g && g.scene) { try { g.scene.pause(); } catch (e) {} }
  return !!g;
})()`;

const strategies = [
  {
    name: 'S1-fromSurfaceFalse',
    run: async () => {
      const r = await withTimeout(send('Page.captureScreenshot', { format: 'png', fromSurface: false, captureBeyondViewport: false }, sessionId), 35000, 'captureScreenshot');
      return writePng('hud-full-1920x1080.png', r.data);
    },
  },
  {
    name: 'S2-beginFrame',
    run: async () => {
      const r = await withTimeout(send('HeadlessExperimental.beginFrame', { screenshot: { format: 'png' } }, sessionId), 35000, 'beginFrame');
      return writePng('hud-full-1920x1080.png', r.screenshotData);
    },
  },
  {
    name: 'S3-hideCanvas-capture',
    run: async () => {
      const hidden = await evaluate(HIDDEN_CANVAS, sessionId);
      log('  隐藏 canvas 数=', hidden);
      await sleep(1500);
      const r = await withTimeout(send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false }, sessionId), 35000, 'captureScreenshot');
      return writePng('hud-full-1920x1080.png', r.data);
    },
  },
  {
    name: 'S4-quiesce-beginFrame',
    run: async () => {
      await evaluate(HIDDEN_CANVAS, sessionId);
      const q = await evaluate(QUIESCE, sessionId);
      log('  quiesce 命中 game =', q);
      await sleep(1500);
      const r = await withTimeout(send('HeadlessExperimental.beginFrame', { screenshot: { format: 'png' } }, sessionId), 35000, 'beginFrame');
      return writePng('hud-full-1920x1080.png', r.screenshotData);
    },
  },
  {
    name: 'S5-screencast',
    run: async () => {
      await send('Page.startScreencast', { format: 'png', maxWidth: 1920, maxHeight: 1080, everyNthFrame: 1 }, sessionId);
      const st = Date.now();
      while (Date.now() - st < 25000) {
        await sleep(400);
        const f = events.find((e) => e.method === 'Page.screencastFrame');
        if (f) { await send('Page.stopScreencast', {}, sessionId); return writePng('hud-full-1920x1080.png', f.params.data); }
      }
      throw new Error('25s 内没等到 screencastFrame');
    },
  },
  {
    name: 'S6-fromSurfaceFalse-afterHide',
    run: async () => {
      await evaluate(HIDDEN_CANVAS, sessionId);
      await sleep(1200);
      const r = await withTimeout(send('Page.captureScreenshot', { format: 'png', fromSurface: false, captureBeyondViewport: false }, sessionId), 35000, 'captureScreenshot');
      return writePng('hud-full-1920x1080.png', r.data);
    },
  },
];

let done = null;
for (const s of strategies) {
  try {
    const p = await s.run();
    log('策略命中:', s.name);
    done = { strategy: s.name, file: path.basename(p) };
    break;
  } catch (e) {
    log('策略失败:', s.name, '—', e.message);
  }
}

if (!done) { proc.kill('SIGKILL'); throw new Error('所有截图策略都失败'); }

/* ---------- 局部放大图（徽标清晰可辨） ---------- */
const pad = (r, p = 14) => ({
  x: Math.max(0, r.x - p), y: Math.max(0, r.y - p),
  width: Math.min(1920, r.w + p * 2), height: Math.min(1080, r.h + p * 2),
});
const clips = [
  ['unit-card-shifeng-queue-badge.png', badge.detailRect],
  ['agent-panel-shifeng.png', badge.bodyRect],
  ['badge-closeup.png', badge.badgeRect],
];
for (const [name, rect] of clips) {
  try {
    const r = await withTimeout(
      send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false, clip: { ...pad(rect), scale: 1 } }, sessionId),
      30000, 'clip-capture',
    );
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
})()`, sessionId);

const meta = {
  capturedAt: new Date().toISOString(),
  hudUrl: URL,
  chromium: version['User-Agent'],
  viewport: { width: 1920, height: 1080 },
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
