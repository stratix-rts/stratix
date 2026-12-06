#!/usr/bin/env node
// task_231 A/B 夹具：确定性 world-sync 假服务 + 任务结果 API 的「首读缓存回放」。
//  - /ws/world-sync：hello → 立即回同一份全量 snapshot（模板取自专用实例 7724 的一份只读快照；
//    可选第 4 个参数 tasks.json 替换其中的 tasks）。
//  - /api/tasks*、/api/storage/tasks*：**首次**请求原样转发到 7724 并缓存（method + url 为键），
//    之后同一请求回放缓存 —— A、B 两页先后读取到的是同一份结果信封（同数据的硬保证）。
//  - 其余 HTTP：原样代理到 7724。
// 用法：node ab-board-fixture.mjs <port> <template.json> <log.jsonl> [tasks.json]
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { WebSocketServer } = require('ws');

const [portArg, templatePath, logPath, tasksPath] = process.argv.slice(2);
const PORT = Number(portArg || 7751);
const UP_HOST = '127.0.0.1';
const UP_PORT = 7724;
const snapshot = JSON.parse(fs.readFileSync(templatePath, 'utf8'));
const state = snapshot.state;
// 可选：用 ab-tasks-from-db.py 从专用实例的 SQLite（只读）导出的全量任务行替换快照里的 tasks ——
//   service 重启后 core 的有界快照里只剩重启后的任务，历史任务的 prompt / 起止时间得从库里取（同一份数据喂 A/B 两版）。
if (tasksPath) {
  state.tasks = JSON.parse(fs.readFileSync(tasksPath, 'utf8'));
  // service 重启后快照里 activeInstanceId 为空（副本 idle）⇒ HUD 停在世界视图（<strat-atlas-screen> 盖住主屏）；
  //   A/B 要截的是任务看板所在的主屏，所以显式把唯一副本设为当前副本（两版同一份状态）。
  const only = state.projectInstances?.[0];
  if (only) {
    state.activeInstanceId = only.instanceId;
    state.projectInstances = [{ ...only, status: 'active' }];
  }
}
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
      note('hello', { clientId: m.clientId, clients: clients.size, tasks: state.tasks.length });
      return;
    }
    note('upstream-ignored', { type: m.type });
  });
  ws.on('close', () => clients.delete(ws));
});

const cache = new Map();
function replay(req, res, url) {
  const key = `${req.method} ${url.pathname}${url.search}`;
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS);
    res.end();
    return;
  }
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
  up.on('error', (e) => {
    res.writeHead(502, { 'content-type': 'text/plain' });
    res.end(`fixture upstream error: ${e.message}`);
  });
  req.pipe(up);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  if (req.method === 'GET' && url.pathname === '/__ctl/status') {
    res.writeHead(200, { 'content-type': 'application/json', ...CORS });
    res.end(JSON.stringify({ clients: clients.size, cached: [...cache.keys()] }));
    return;
  }
  if (url.pathname.startsWith('/api/tasks') || url.pathname.startsWith('/api/storage/tasks')) {
    replay(req, res, url);
    return;
  }
  const headers = { ...req.headers, host: `${UP_HOST}:${UP_PORT}` };
  const up = http.request({ host: UP_HOST, port: UP_PORT, method: req.method, path: req.url, headers }, (ur) => {
    res.writeHead(ur.statusCode || 502, ur.headers);
    ur.pipe(res);
  });
  up.on('error', (e) => {
    res.writeHead(502, { 'content-type': 'text/plain' });
    res.end(`fixture upstream error: ${e.message}`);
  });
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
  console.log(`task_231 fixture on http://127.0.0.1:${PORT} (upstream ${UP_HOST}:${UP_PORT}; api first-read cached)`);
});
