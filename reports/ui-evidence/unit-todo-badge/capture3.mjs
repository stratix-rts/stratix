/**
 * 真机取样 v3：先把 rAF 掐到 ~7Hz，再截图。
 *
 * 病根（2026-12-14 本机实测，见 capture2.log）：
 *   HUD 加载后 Phaser 主循环以 rAF 满速跑软件 WebGL 渲染，渲染进程 CPU 打到 68%，
 *   合成器迟迟产不出新帧 ⇒ Page.captureScreenshot 无限挂；渲染线程被占满 ⇒
 *   Runtime.evaluate 也跟着饿死（capture2 卡在等徽标那一步）。
 *   ⇒ 截图前必须先把「渲染节流」这件事做掉，而不是换截图 API。
 *
 * 手法：Page.addScriptToEvaluateOnNewDocument 在页面脚本之前把 window.requestAnimationFrame
 *   换成「最小间隔 140ms（约 7Hz）」的 setTimeout 版本，Phaser 主循环随之降到 7 帧/秒，
 *   渲染进程 CPU 掉下来，evaluate 与 captureScreenshot 都恢复响应。
 *   HUD 是 DOM 覆盖层，徽标本就是 DOM 节点（src/hud/panels/agent-panel.ts:1237），
 *   节流不影响徽标的真实渲染像素。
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
  fs.appendFileSync('/tmp/capture3.log', line + '\n');
};
fs.writeFileSync('/tmp/capture3.log', '');
fs.mkdirSync(OUT, { recursive: true });

/* ---------- 启动 chromium ---------- */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdp3-prof-'));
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
const evaluate = async (expression, sessionId) => {
  const r = await withTimeout(send('Runtime.evaluate', {
    expression, returnByValue: true, awaitPromise: true, userGesture: true,
  }, sessionId), 12000, 'evaluate');
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result?.value;
};

const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
await send('Page.enable', {}, sessionId);
await send('Runtime.enable', {}, sessionId);

/* ---------- 关键：在页面脚本之前把 rAF 掐到 ~7Hz ---------- */
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `(() => {
    const MIN = ${FPS_MS};
    const orig = window.requestAnimationFrame ? window.requestAnimationFrame.bind(window) : null;
    let last = 0;
    let seq = 0;
    const timers = new Map();
    window.requestAnimationFrame = (cb) => {
      const id = ++seq;
      const wait = Math.max(0, MIN - (performance.now() - last));
      const h = setTimeout(() => { timers.delete(id); last = performance.now(); try { cb(last); } catch (e) {} }, wait);
      timers.set(id, h);
      return id;
    };
    window.cancelAnimationFrame = (id) => { const h = timers.get(id); if (h) { clearTimeout(h); timers.delete(id); } };
    window.__rafThrottled = MIN;
  })();`,
}, sessionId);
log(`rAF 节流已注入（最小间隔 ${FPS_MS}ms ≈ ${(1000 / FPS_MS).toFixed(1)}Hz）`);

await send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false }, sessionId);
await send('Page.navigate', { url: URL_ }, sessionId);
log('navigated:', URL_);

await evaluate(`(() => { try { localStorage.setItem('stratix.onboarding.tour.done','1'); } catch (e) {} return true; })()`, sessionId);

/* ---------- 等 HUD 起来 ---------- */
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

/* ---------- DOM 探针：列出全部 data-role 节点 + 徽标定位 ---------- */
const DUMP = `(() => {
  const out = { roles: [], badge: null, panels: [] };
  const walk = (root, depth) => {
    if (depth > 30) return;
    for (const el of root.querySelectorAll('*')) {
      const role = el.dataset && el.dataset.role;
      if (role) {
        const r = el.getBoundingClientRect();
        out.roles.push({
          role, tag: el.tagName,
          text: (el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 120),
          rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
        });
      }
      if (el.shadowRoot) walk(el.shadowRoot, depth + 1);
    }
  };
  walk(document, 0);
  const find = (root) => {
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) { const h = find(el.shadowRoot); if (h) return h; }
      if (el.dataset && el.dataset.role === 'queue-badge') return el;
      if (el.classList && el.classList.contains('queue-badge')) return el;
    }
    return null;
  };
  const el = find(document);
  if (el) {
    const r = el.getBoundingClientRect();
    const detail = el.closest('[data-role="detail"]') || el.parentElement;
    const body = detail.closest('[data-role="body"]') || detail;
    const dr = detail.getBoundingClientRect(), br = body.getBoundingClientRect();
    out.badge = {
      badgeText: el.textContent,
      badgeRect: { x: r.x, y: r.y, w: r.width, h: r.height },
      detailRect: { x: dr.x, y: dr.y, w: dr.width, h: dr.height },
      bodyRect: { x: br.x, y: br.y, w: br.width, h: br.height },
      detailText: (detail.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 600),
      bodyText: (body.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 1500),
    };
  }
  return out;
})()`;

/* ---------- 选中单位（HUD 自带命令；不动任何任务） ---------- */
await evaluate(`(() => {
  const a = window.__srfApp;
  a.emitCommand({ type: 'unit.select', unitIds: [${JSON.stringify(unit.id)}], mode: 'set' });
  return true;
})()`, sessionId);
log('已发 unit.select（尚未 focus）');
await sleep(2500);

let dump = await evaluate(DUMP, sessionId);
fs.writeFileSync('/tmp/dom-dump-after-select.json', JSON.stringify(dump, null, 2));
log('data-role 节点数:', dump.roles.length);
log('可见 role 摘要:', dump.roles.filter((r) => r.rect.w > 0 && r.rect.h > 0).map((r) => `${r.role}@${r.rect.x},${r.rect.y} "${r.text.slice(0, 30)}"`).slice(0, 40).join(' | '));

/* ---------- 若详情面还没开，试着点开单位行 ---------- */
if (!dump.badge) {
  log('还没徽标，尝试点开单位（找文本含单位名的可点元素）');
  const clicked = await evaluate(`(() => {
    const want = ${JSON.stringify(TARGET_NAME)};
    const hits = [];
    const walk = (root) => {
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) walk(el.shadowRoot);
        const t = (el.textContent || '').trim();
        if (t === want && el.getBoundingClientRect().width > 0) hits.push(el);
      }
    };
    walk(document);
    for (const el of hits) {
      for (const ev of ['pointerdown', 'mousedown', 'mouseup', 'click']) {
        el.dispatchEvent(new MouseEvent(ev, { bubbles: true, composed: true, cancelable: true, view: window }));
      }
    }
    return hits.length;
  })()`, sessionId);
  log('点到的同名元素数:', clicked);
  await sleep(2500);
  dump = await evaluate(DUMP, sessionId);
  fs.writeFileSync('/tmp/dom-dump-after-click.json', JSON.stringify(dump, null, 2));
}

if (!dump.badge) {
  log('仍无徽标；role 清单落盘 /tmp/dom-dump-after-select.json');
  log('可见 role:', dump.roles.filter((r) => r.rect.w > 0).map((r) => r.role).join(','));
  proc.kill('SIGKILL');
  throw new Error('页面里找不到 queue-badge');
}
log('徽标读数:', JSON.stringify(dump.badge.badgeText), 'rect=', JSON.stringify(dump.badge.badgeRect));
log('detail 文本:', dump.badge.detailText);

await sleep(1200);

/* ---------- 截图 ---------- */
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

/* ---------- 局部放大 ---------- */
const pad = (r, p = 14) => ({
  x: Math.max(0, r.x - p), y: Math.max(0, r.y - p),
  width: Math.min(1920, r.w + p * 2), height: Math.min(1080, r.h + p * 2),
});
for (const [name, rect] of [
  ['unit-card-shifeng-queue-badge.png', dump.badge.detailRect],
  ['agent-panel-shifeng.png', dump.badge.bodyRect],
  ['badge-closeup.png', dump.badge.badgeRect],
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
})()`, sessionId);

const meta = {
  capturedAt: new Date().toISOString(),
  hudUrl: URL_,
  chromium: version['User-Agent'],
  viewport: { width: 1920, height: 1080 },
  rafThrottleMs: FPS_MS,
  screenshotStrategy: done,
  unit,
  badge: dump.badge,
  selectionBefore: state.selection,
  selectionAfter: finalState.selection,
  tasksAfter: finalState.tasks,
};
fs.writeFileSync(path.join(OUT, 'capture-meta.json'), JSON.stringify(meta, null, 2));
log('meta 已写 capture-meta.json');
ws.close();
proc.kill('SIGKILL');
log('完成');
