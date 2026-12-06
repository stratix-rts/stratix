#!/usr/bin/env node
// task_254_01 A/B 夹具：确定性 world-sync 假服务（同一份快照喂 A、B 两版）+ HTTP 首读缓存回放。
//  - /ws/world-sync：hello → 立即回同一份全量 snapshot；快照里三个角色被显式赋上模型绑定
//    （绑定 / 未绑定 / 超长模型名 —— 同数据是 A/B 的硬前提），并直接落在角色屏（currentScreen=character）。
//  - /api/agents*、/api/preferences*：首次请求原样转发到 7724 并缓存，之后回放缓存（A、B 读到同一份）。
//  - 其余 HTTP：原样代理到 7724。
// 用法：node ab-character-fixture.mjs <port> <template.json> <log.jsonl> <targets.json>
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { WebSocketServer } = require('ws');

const [portArg, templatePath, logPath, targetsPath] = process.argv.slice(2);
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
state.currentScreen = 'character';

const LONG_MODEL = `vendor-with-a-long-name/${'model-segment-'.repeat(7)}x`;
const chars = state.characters.slice();
let bound = null; let unbound = null; let longC = null;
const withKind = chars.filter((c) => typeof c.agentKind === 'string' && c.agentKind.length > 0);
bound = withKind[0];
unbound = withKind[1] ?? withKind[0];
longC = withKind[2] ?? withKind[0];
const { model: _u, ...unboundRest } = unbound;
state.characters = chars.map((c) => {
  if (c.id === bound.id) return { ...c, model: 'minimax/MiniMax-M4' };
  if (c.id === unbound.id) return unboundRest;
  if (c.id === longC.id) return { ...c, model: LONG_MODEL };
  return c;
});
const targets = { bound: bound.id, unbound: unbound.id, long: longC.id, longModel: LONG_MODEL, longModelCodePoints: Array.from(LONG_MODEL).length };
if (targetsPath) fs.writeFileSync(targetsPath, JSON.stringify(targets));
console.log(JSON.stringify(targets));

const log = fs.createWriteStream(logPath, { flags: 'a' });
const note = (type, data) => log.write(JSON.stringify({ at: Date.now(), type, ...data }) + '\n');
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': '*' };

const wss = new WebSocketServer({ noServer: true });
const clients = new Set();
wss.on('connection', (ws) => {
  clients.add(ws);
  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(String(raw)); } catch { return; }
    if (m.type === 'hello') {
      ws.send(JSON.stringify({ type: 'snapshot', seq: snapshot.seq, state }));
      note('hello', { clientId: m.clientId, clients: clients.size });
      return;
    }
    if (m.type === 'command.forward') {
      // 远程模式下屏位是客户端本地视图状态（remote-store 的 applyLocalScreen），命令只是照旧转发；
      // 夹具如实回 ack 并再推一份快照 —— 屏位 / 选择集按 core 口径落进 state（A、B 两版走同一条点击路径）。
      const command = m.command ?? {};
      if (command.type === 'ui.navigate' && command.screen !== 'chat') {
        state.currentScreen = command.screen === 'main' ? undefined : command.screen;
      }
      snapshot.seq += 1;
      const ack = { type: 'command.ack', commandId: m.commandId, ok: true, seq: snapshot.seq };
      ws.send(JSON.stringify(ack));
      for (const c of clients) c.send(JSON.stringify({ type: 'snapshot', seq: snapshot.seq, state }));
      note('command.forward', { commandId: m.commandId, type: command.type });
      return;
    }
    note('upstream-ignored', { type: m.type });
  });
  ws.on('close', () => clients.delete(ws));
});

const cache = new Map();
function replay(req, res, url) {
  const key = `${req.method} ${url.pathname}${url.search}`;
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); res.end(); return; }
  const hit = cache.get(key);
  if (hit) {
    note('api-hit', { key, status: hit.status, bytes: hit.body.length });
    res.writeHead(hit.status, { ...hit.headers, ...CORS });
    res.end(hit.body);
    return;
  }
  const headers = { ...req.headers, host: `${UP_HOST}:${UP_PORT}` };
  const up = http.request({ host: UP_HOST, port: UP_PORT, method: req.method, path: req.url, headers }, (ur) => {
    const chunks = [];
    ur.on('data', (c) => chunks.push(c));
    ur.on('end', () => {
      const body = Buffer.concat(chunks);
      const headersOut = { 'content-type': ur.headers['content-type'] ?? 'application/json' };
      cache.set(key, { status: ur.statusCode ?? 502, headers: headersOut, body });
      note('api-miss', { key, status: ur.statusCode, bytes: body.length });
      res.writeHead(ur.statusCode ?? 502, { ...headersOut, ...CORS });
      res.end(body);
    });
  });
  up.on('error', (e) => { res.writeHead(502, { 'content-type': 'text/plain' }); res.end(`fixture upstream error: ${e.message}`); });
  req.pipe(up);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  if (req.method === 'GET' && url.pathname === '/__ctl/status') {
    res.writeHead(200, { 'content-type': 'application/json', ...CORS });
    res.end(JSON.stringify({ clients: clients.size, cached: [...cache.keys()] }));
    return;
  }
  const p = url.pathname;
  if (p.startsWith('/api/agents') || p.startsWith('/api/preferences')) { replay(req, res, url); return; }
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
  console.log(`task_254_01 fixture on http://127.0.0.1:${PORT} (upstream ${UP_HOST}:${UP_PORT}; agents/preferences first-read cached)`);
});
