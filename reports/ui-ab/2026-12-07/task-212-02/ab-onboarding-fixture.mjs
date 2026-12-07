#!/usr/bin/env node
// task_212_02 A/B 夹具：确定性 world-sync 假服务（同一份快照喂 A、B 两版）+ 可控的「后端偏好 / 轻引导」假后端。
//  - /ws/world-sync：hello → 立即回同一份全量 snapshot（落在主屏）。
//  - GET/PUT /api/preferences/onboarding：**不碰专用实例的真实偏好**，由本夹具应答；
//    假后端状态经 POST /__ctl/onboarding {"mode":"ok"|"unreachable","tourDone":bool,"historyTasks":n|null,"delayMs":n} 切换，
//    每次 PUT 记进 <log.jsonl>（断言「finish() / 老用户落 true / 一次性迁移」真的发了 PUT { tourDone: true }）。
//  - /api/agents*：首读转发 7724 并缓存回放；其余 HTTP 原样代理到 7724。
// 用法：node ab-onboarding-fixture.mjs <port> <template.json> <log.jsonl>
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { WebSocketServer } = require('ws');

const [portArg, templatePath, logPath] = process.argv.slice(2);
const PORT = Number(portArg || 7751);
const UP_HOST = '127.0.0.1';
const UP_PORT = 7724;
const snapshot = JSON.parse(fs.readFileSync(templatePath, 'utf8'));
const state = snapshot.state;
const only = state.projectInstances?.[0];
if (only) {
  state.activeInstanceId = only.instanceId;
  state.projectInstances = [{ ...only, status: 'active' }];
}
state.currentScreen = 'main';

let backend = { mode: 'ok', tourDone: true, historyTasks: 99, delayMs: 0 };

const log = fs.createWriteStream(logPath, { flags: 'a' });
const note = (type, data) => log.write(JSON.stringify({ at: Date.now(), type, ...data }) + '\n');
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,PUT,OPTIONS', 'access-control-allow-headers': '*' };

const wss = new WebSocketServer({ noServer: true });
const clients = new Set();
wss.on('connection', (ws) => {
  clients.add(ws);
  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(String(raw)); } catch { return; }
    if (m.type === 'hello') {
      ws.send(JSON.stringify({ type: 'snapshot', seq: snapshot.seq, state }));
      note('hello', { clientId: m.clientId });
      return;
    }
    if (m.type === 'command.forward') {
      snapshot.seq += 1;
      ws.send(JSON.stringify({ type: 'command.ack', commandId: m.commandId, ok: true, seq: snapshot.seq }));
      for (const c of clients) c.send(JSON.stringify({ type: 'snapshot', seq: snapshot.seq, state }));
      note('command.forward', { type: m.command?.type });
      return;
    }
    note('upstream-ignored', { type: m.type });
  });
  ws.on('close', () => clients.delete(ws));
});

const cache = new Map();
function replay(req, res, url) {
  const key = `${req.method} ${url.pathname}${url.search}`;
  const hit = cache.get(key);
  if (hit) { res.writeHead(hit.status, { ...hit.headers, ...CORS }); res.end(hit.body); return; }
  const headers = { ...req.headers, host: `${UP_HOST}:${UP_PORT}` };
  const up = http.request({ host: UP_HOST, port: UP_PORT, method: req.method, path: req.url, headers }, (ur) => {
    const chunks = [];
    ur.on('data', (c) => chunks.push(c));
    ur.on('end', () => {
      const body = Buffer.concat(chunks);
      cache.set(key, { status: ur.statusCode ?? 502, headers: { 'content-type': ur.headers['content-type'] ?? 'application/json' }, body });
      res.writeHead(ur.statusCode ?? 502, { ...cache.get(key).headers, ...CORS });
      res.end(body);
    });
  });
  up.on('error', (e) => { res.writeHead(502, { 'content-type': 'text/plain' }); res.end(`fixture upstream error: ${e.message}`); });
  req.pipe(up);
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const p = url.pathname;
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); res.end(); return; }
  if (p === '/__ctl/onboarding' && req.method === 'POST') {
    backend = { ...backend, ...JSON.parse((await readBody(req)) || '{}') };
    res.writeHead(200, { 'content-type': 'application/json', ...CORS });
    res.end(JSON.stringify(backend));
    note('ctl', { backend });
    return;
  }
  if (p === '/api/preferences/onboarding' && (req.method === 'GET' || req.method === 'PUT')) {
    const body = req.method === 'PUT' ? await readBody(req) : null;
    note(req.method === 'PUT' ? 'put-onboarding' : 'get-onboarding', { body, backend });
    const respond = () => {
      if (backend.mode === 'unreachable') {
        res.writeHead(503, { 'content-type': 'application/json', ...CORS });
        res.end(JSON.stringify({ success: false, error: { code: 'fixture_unreachable' } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json', ...CORS });
      res.end(JSON.stringify({ success: true, data: { tourDone: backend.tourDone, historyTasks: backend.historyTasks } }));
    };
    if (backend.delayMs > 0) setTimeout(respond, backend.delayMs); else respond();
    return;
  }
  if (p.startsWith('/api/agents')) { replay(req, res, url); return; }
  const headers = { ...req.headers, host: `${UP_HOST}:${UP_PORT}` };
  const up = http.request({ host: UP_HOST, port: UP_PORT, method: req.method, path: req.url, headers }, (ur) => {
    res.writeHead(ur.statusCode || 502, ur.headers);
    ur.pipe(res);
  });
  up.on('error', (e) => { res.writeHead(502, { 'content-type': 'text/plain' }); res.end(`fixture upstream error: ${e.message}`); });
  req.pipe(up);
});

server.on('upgrade', (req, ws, head) => {
  const { pathname } = new URL(req.url, `http://127.0.0.1:${PORT}`);
  if (pathname === '/ws/world-sync') {
    wss.handleUpgrade(req, ws, head, (socket) => wss.emit('connection', socket, req));
    return;
  }
  ws.destroy();
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`task_212_02 fixture on http://127.0.0.1:${PORT} (upstream ${UP_HOST}:${UP_PORT}; onboarding preferences faked here)`);
});
