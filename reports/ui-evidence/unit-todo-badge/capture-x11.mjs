/** 真机取样（X11 显示口方案）：在真实显示上开无头化 chromium（--app 窗口），
 *  用 CDP 发 HUD 自带的两条命令（unit.select / unit.focus），再用 CDP 截图。
 *  why 走 X11：headless=new 下 Phaser 的 WebGL 帧在软件光栅里慢到合成器迟迟不出帧，
 *  Page.captureScreenshot 45s+ 不返回（2026-12-14 实测）；真实显示口有真合成器，出帧正常。
 *  纪律：只发选择与镜头两条瞬态命令，不立单/不取消/不确认任何任务，不改网关配置。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import WebSocket from 'ws';

const URL = process.argv[2] || 'http://127.0.0.1:7723/';
const OUT = 'reports/ui-evidence/unit-todo-badge';
const TARGET_NAME = process.argv[3] || '试锋';
const PORT = Number(process.argv[4] || 9451);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (...a) => { console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a); fs.appendFileSync('/tmp/capture-x11.log', a.join(' ') + '\n'); };

fs.writeFileSync('/tmp/capture-x11.log', '');
const dir = `/tmp/cdp-x11-${PORT}`;
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });

const proc = spawn('/usr/bin/chromium', [
  '--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
  '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--mute-audio',
  '--disable-features=Translate,MediaRouter', '--hide-scrollbars',
  `--user-data-dir=${dir}`, `--remote-debugging-port=${PORT}`,
  '--window-position=0,0', '--window-size=1920,1080', `--app=${URL}`,
], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, DISPLAY: process.env.DISPLAY || ':0' } });
proc.stderr.on('data', () => {});

let version = null;
for (let i = 0; i < 60; i += 1) {
  try { const r = await fetch(`http://127.0.0.1:${PORT}/json/version`); if (r.ok) { version = await r.json(); break; } } catch { /* 等端口 */ }
  await sleep(250);
}
if (!version) { proc.kill('SIGKILL'); throw new Error('chromium 没起来'); }
log('chromium up', version['User-Agent']);

const ws = new WebSocket(version.webSocketDebuggerUrl, { perMessageDeflate: false, maxPayload: 268435456 });
await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
let id = 0; const pending = new Map();
ws.on('message', (raw) => { const m = JSON.parse(raw.toString()); if (m.id !== undefined) { const p = pending.get(m.id); if (!p) return; pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); } });
const send = (method, params = {}, sessionId) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) })); });
const evaluate = async (expression, sessionId) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true }, sessionId);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result?.value;
};

const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
await send('Page.enable', {}, sessionId);
await send('Runtime.enable', {}, sessionId);
await send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false }, sessionId);
await send('Page.navigate', { url: URL }, sessionId);
log('navigated');
await sleep(4000);

let state = null;
for (let i = 0; i < 40; i += 1) {
  state = await evaluate(`(() => { const a = window.__srfApp; if (!a) return null; const s = a.snapshot();
    return { units: (s.units||[]).map(u => ({ id: u.id, name: u.name, characterId: u.characterId, status: u.status })),
             selection: s.selection,
             tasks: (s.tasks||[]).map(t => ({ id: t.id, characterId: t.characterId, status: t.status })) }; })()`, sessionId);
  if (state) break;
  await sleep(1000);
}
if (!state) { proc.kill('SIGKILL'); throw new Error('HUD 没起来'); }
const unit = state.units.find((u) => u.name === TARGET_NAME);
log('unit found', JSON.stringify(unit));
if (!unit) { proc.kill('SIGKILL'); throw new Error(`现场没有单位「${TARGET_NAME}」`); }

await evaluate(`(() => { const a = window.__srfApp;
  a.emitCommand({ type: 'unit.select', unitIds: [${JSON.stringify(unit.id)}], mode: 'set' });
  a.emitCommand({ type: 'unit.focus', unitId: ${JSON.stringify(unit.id)} });
  return true; })()`, sessionId);
log('selected + focused');

let badge = null;
for (let i = 0; i < 25; i += 1) {
  await sleep(700);
  badge = await evaluate(`(() => {
    const find = (root) => { for (const el of root.querySelectorAll('*')) { if (el.shadowRoot) { const h = find(el.shadowRoot); if (h) return h; } if (el.dataset && el.dataset.role === 'queue-badge') return el; } return null; };
    const el = find(document); if (!el) return null;
    const detail = el.closest('[data-role="detail"]') || el.parentElement;
    const body = detail.closest('[data-role="body"]') || detail;
    const r = el.getBoundingClientRect(), dr = detail.getBoundingClientRect(), br = body.getBoundingClientRect();
    return { badgeText: el.textContent, badgeRect: { x: r.x, y: r.y, w: r.width, h: r.height },
      detailRect: { x: dr.x, y: dr.y, w: dr.width, h: dr.height }, bodyRect: { x: br.x, y: br.y, w: br.width, h: br.height },
      detailText: (detail.textContent||'').replace(/\\s+/g,' ').trim().slice(0,500),
      bodyText: (body.textContent||'').replace(/\\s+/g,' ').trim().slice(0,1200) }; })()`, sessionId);
  if (badge) break;
}
if (!badge) { proc.kill('SIGKILL'); throw new Error('面板没渲染出 queue-badge'); }
log('badge', JSON.stringify(badge.badgeText), JSON.stringify(badge.badgeRect));
await sleep(1200);

const shot = async (name, clip) => {
  const params = { format: 'png', captureBeyondViewport: false, fromSurface: true };
  if (clip) params.clip = { ...clip, scale: 1 };
  try {
    const r = await Promise.race([send('Page.captureScreenshot', params, sessionId), new Promise((_, j) => setTimeout(() => j(new Error('capture 超时 30s')), 30000))]);
    fs.writeFileSync(`${OUT}/${name}`, Buffer.from(r.data, 'base64'));
    log('saved', name);
    return true;
  } catch (e) { log('shot FAIL', name, e.message); return false; }
};
const pad = (r, p = 14) => ({ x: Math.max(0, r.x - p), y: Math.max(0, r.y - p), width: Math.min(1920, r.w + p * 2), height: Math.min(1080, r.h + p * 2) });
await shot('hud-full-1920x1080.png');
await shot('unit-card-shifeng-queue-badge.png', pad(badge.detailRect));
await shot('agent-panel-shifeng.png', pad(badge.bodyRect));
await shot('battlefield-center-unit-badge.png', { x: 660, y: 300, width: 600, height: 480 });

const finalState = await evaluate(`(() => { const s = window.__srfApp.snapshot();
  return { selection: s.selection, tasks: (s.tasks||[]).map(t => ({ id: t.id, characterId: t.characterId, status: t.status })) }; })()`, sessionId);
const meta = { capturedAt: new Date().toISOString(), hudUrl: URL, chromium: version['User-Agent'], unit, badge, selectionAfter: finalState.selection, tasksAfter: finalState.tasks };
fs.writeFileSync(`${OUT}/capture-meta.json`, JSON.stringify(meta, null, 2));
log('meta written');
ws.close(); proc.kill('SIGKILL');
