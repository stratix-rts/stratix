/** 最小 CDP 客户端：自己拉 chromium（headless）→ attach → 求值 / 截图。
 *  why 不用 playwright：本机 playwright 1.58 对系统 Chromium 158 的 CDP 不合，
 *  screenshot 与 evaluate 都会超时挂死（2026-12-14 实测）。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launchChromium({ port = 9333, width = 1920, height = 1080, profileDir } = {}) {
  const dir = profileDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'cdp-prof-'));
  const args = [
    '--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu',
    '--enable-unsafe-swiftshader', '--hide-scrollbars', '--mute-audio',
    '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    `--user-data-dir=${dir}`, `--remote-debugging-port=${port}`,
    `--window-size=${width},${height}`, 'about:blank',
  ];
  const proc = spawn('/usr/bin/chromium', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  proc.stderr.on('data', () => {});
  let version = null;
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (res.ok) { version = await res.json(); break; }
    } catch { /* 端口还没起来 */ }
    await sleep(250);
  }
  if (!version) { proc.kill('SIGKILL'); throw new Error('chromium 未在 15s 内给出 /json/version'); }
  return { proc, port, dir, version };
}

export class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(`${msg.error.message} (${JSON.stringify(msg.error.data ?? '')})`));
        else p.resolve(msg.result);
        return;
      }
      const key = msg.sessionId ? `${msg.sessionId}:${msg.method}` : msg.method;
      for (const fn of this.listeners.get(key) ?? []) fn(msg.params);
    });
  }

  static async connect(url) {
    const ws = new WebSocket(url, { perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 });
    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    return new Cdp(ws);
  }

  on(method, fn, sessionId) {
    const key = sessionId ? `${sessionId}:${method}` : method;
    if (!this.listeners.has(key)) this.listeners.set(key, []);
    this.listeners.get(key).push(fn);
  }

  send(method, params = {}, sessionId) {
    const id = ++this.id;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
    });
  }

  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

export async function openPage(cdp, url, { width = 1920, height = 1080 } = {}) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
  const loaded = new Promise((resolve) => cdp.on('Page.loadEventFired', () => resolve(), sessionId));
  await cdp.send('Page.navigate', { url }, sessionId);
  await Promise.race([loaded, sleep(20000)]);
  return { targetId, sessionId };
}

export async function evaluate(cdp, sessionId, expression, { awaitPromise = true } = {}) {
  const res = await cdp.send('Runtime.evaluate', {
    expression, returnByValue: true, awaitPromise, userGesture: true,
  }, sessionId);
  if (res.exceptionDetails) {
    throw new Error(`页面求值异常：${res.exceptionDetails.exception?.description ?? res.exceptionDetails.text}`);
  }
  return res.result?.value;
}

export async function screenshot(cdp, sessionId, outPath, { clip } = {}) {
  const params = { format: 'png', captureBeyondViewport: false, fromSurface: true };
  if (clip) params.clip = { ...clip, scale: 1 };
  const res = await cdp.send('Page.captureScreenshot', params, sessionId);
  fs.writeFileSync(outPath, Buffer.from(res.data, 'base64'));
  return outPath;
}
