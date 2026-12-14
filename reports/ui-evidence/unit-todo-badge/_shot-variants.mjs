import fs from 'node:fs';
import { spawn } from 'node:child_process';
import WebSocket from 'ws';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function run(label, { args = [], w = 1920, h = 1080, strategies = [] }) {
  const port = 9400 + Math.floor(Math.random() * 400);
  const dir = `/tmp/cdp-v-${port}`;
  fs.mkdirSync(dir, { recursive: true });
  const proc = spawn('/usr/bin/chromium', ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--hide-scrollbars', '--mute-audio', '--no-first-run', `--user-data-dir=${dir}`, `--remote-debugging-port=${port}`, `--window-size=${w},${h}`, ...args, 'about:blank'], { stdio: ['ignore','pipe','pipe'] });
  proc.stderr.on('data', () => {});
  let version = null;
  for (let i = 0; i < 40; i++) { try { const r = await fetch(`http://127.0.0.1:${port}/json/version`); if (r.ok) { version = await r.json(); break; } } catch {} await sleep(250); }
  if (!version) { proc.kill('SIGKILL'); console.log(label, 'NO CHROME'); return; }
  const ws = new WebSocket(version.webSocketDebuggerUrl, { perMessageDeflate: false, maxPayload: 268435456 });
  await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
  let id = 0; const pending = new Map(); const evs = [];
  ws.on('message', (raw) => { const m = JSON.parse(raw.toString()); if (m.id !== undefined) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); } else evs.push(m); });
  const send = (method, params = {}, sessionId) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) })); });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Page.enable', {}, sessionId);
  await send('Runtime.enable', {}, sessionId);
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }, sessionId);
  await send('Page.navigate', { url: 'http://127.0.0.1:7723/' }, sessionId);
  await sleep(6000);
  for (const s of strategies) {
    const t0 = Date.now();
    try {
      if (s === 'fromSurfaceFalse') {
        const r = await Promise.race([send('Page.captureScreenshot', { format: 'png', fromSurface: false }, sessionId), new Promise((_, j) => setTimeout(() => j(new Error('to')), 20000))]);
        fs.writeFileSync(`/tmp/v-${label}-fromSurfaceFalse.png`, Buffer.from(r.data, 'base64'));
      } else if (s === 'hideCanvas') {
        await send('Runtime.evaluate', { expression: `(()=>{const c=document.getElementById('battlefield'); if(c) c.style.display='none'; return true})()`, returnByValue: true }, sessionId);
        await sleep(1500);
        const r = await Promise.race([send('Page.captureScreenshot', { format: 'png' }, sessionId), new Promise((_, j) => setTimeout(() => j(new Error('to')), 20000))]);
        fs.writeFileSync(`/tmp/v-${label}-hideCanvas.png`, Buffer.from(r.data, 'base64'));
      } else if (s === 'canvasDataUrl') {
        const r = await Promise.race([send('Runtime.evaluate', { expression: `(()=>{const c=document.querySelector('canvas'); if(!c) return null; return c.toDataURL('image/png').length})()`, returnByValue: true }, sessionId), new Promise((_, j) => setTimeout(() => j(new Error('to')), 20000))]);
        console.log(label, 'canvas dataURL length', r.result.value);
      } else if (s === 'screencast') {
        await send('Page.startScreencast', { format: 'png', maxWidth: w, maxHeight: h, everyNthFrame: 1 }, sessionId);
        const t = Date.now();
        while (Date.now() - t < 15000) { await sleep(500); const f = evs.find((e) => e.method === 'Page.screencastFrame'); if (f) { fs.writeFileSync(`/tmp/v-${label}-screencast.png`, Buffer.from(f.params.data, 'base64')); console.log(label, 'screencast frame ok', f.params.metadata.width, f.params.metadata.height); break; } }
      }
      console.log(label, s, 'OK in', Date.now() - t0, 'ms');
      break;
    } catch (e) { console.log(label, s, 'FAIL', e.message, Date.now() - t0, 'ms'); }
  }
  ws.close(); proc.kill('SIGKILL');
}

await run('gpu-sw', { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'], strategies: ['fromSurfaceFalse', 'hideCanvas', 'screencast'] });
await run('nogpu', { args: ['--disable-gpu'], strategies: ['fromSurfaceFalse', 'hideCanvas', 'screencast'] });
