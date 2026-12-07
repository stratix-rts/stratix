#!/usr/bin/env node
// mission_1796649463041_3（任务看板「待办（编组任务）」区）A/B 夹具：
//  - /ws/world-sync：hello → 立即回同一份全量 snapshot（模板 = 专用实例 7724 的一份只读快照）。
//    场景由 POST /__ctl/scenario {"name":"real"|"empty"|"edge"} 切换（缺省 real）：
//      real  = 快照里的编组任务原样（52 pending + 2 running：在制已满、超过 10 条折叠）；
//      empty = 只留 done / cancelled / running（空态）；
//      edge  = real + 草稿 P0 + 被阻断 P0 + 超长标题 P0（难搞场景）。
//  - command.forward / event.forward：**只记账、不转发、不改状态**（A/B 是只读对比，绝不把命令打到真实实例）；
//    回一条 command.ack { ok: true }，让 HUD 不挂起等待。
//  - /api/tasks*、/api/storage/tasks*：首次请求原样转发到 7724 并缓存，之后回放缓存（A/B 同一份结果信封）。
//  - 其余 HTTP：原样代理到 7724。
// 用法：node ab-backlog-fixture.mjs <port> <template.json> <log.jsonl>
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { WebSocketServer } = require('ws');

const [portArg, templatePath, logPath] = process.argv.slice(2);
const PORT = Number(portArg || 7761);
const UP_HOST = '127.0.0.1';
const UP_PORT = 7724;
const template = JSON.parse(fs.readFileSync(templatePath, 'utf8'));
let scenario = 'real';

function buildState(name) {
  const state = structuredClone(template.state);
  // 实例设为 active：否则 HUD 停在世界视图，截不到任务看板所在的主屏（两版同一份状态）。
  state.projectInstances = (state.projectInstances ?? []).map((item) => ({ ...item, status: 'active' }));
  const base = state.missions ?? [];
  if (name === 'empty') {
    state.missions = base.filter((m) => m.phase !== 'pending' && m.phase !== 'draft');
    return state;
  }
  if (name === 'edge') {
    const sample = base.find((m) => m.priority === 'P0') ?? base[0];
    const mk = (id, title, patch) => ({
      ...sample,
      id,
      title,
      phase: 'pending',
      priority: 'P0',
      dependsOn: [],
      brief: { requirements: 'A/B 夹具', acceptance: '—', deliverables: '—', constraints: '—' },
      ...patch,
    });
    const longTitle = `超长标题压测：${'任务看板待办区在 640 窄屏下必须省略号截断而不是撑破面板，'.repeat(5)}结尾`;
    state.missions = [
      ...base,
      mk('mission_ab_edge_draft', '草稿 P0：还没指派单位的待办（夹具）', { phase: 'draft', unitIds: [], createdAt: 1796653799587 }),
      mk('mission_ab_edge_blocked', '被阻断 P0：等另一条 P0 收尾（夹具）', { createdAt: 1796653799591, dependsOn: ['mission_1796653799590_25'] }),
      mk('mission_ab_edge_long', longTitle, { createdAt: 1796653799592 }),
    ];
    return state;
  }
  state.missions = base;
  return state;
}

let snapshot = { ...template, state: buildState(scenario) };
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
      ws.send(JSON.stringify({ type: 'snapshot', seq: snapshot.seq, state: snapshot.state }));
      note('hello', { clientId: m.clientId, clients: clients.size, scenario, missions: snapshot.state.missions.length });
      return;
    }
    if (m.type === 'command.forward') {
      note('command.forward', { command: m.command, commandId: m.commandId });
      ws.send(JSON.stringify({ type: 'command.ack', commandId: m.commandId, ok: true, seq: snapshot.seq }));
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

const readBody = (req) => new Promise((resolve) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
});

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  if (req.method === 'GET' && url.pathname === '/__ctl/status') {
    res.writeHead(200, { 'content-type': 'application/json', ...CORS });
    res.end(JSON.stringify({ clients: clients.size, scenario, missions: snapshot.state.missions.length, cached: [...cache.keys()] }));
    return;
  }
  if (req.method === 'POST' && url.pathname === '/__ctl/scenario') {
    const body = JSON.parse((await readBody(req)) || '{}');
    if (!['real', 'empty', 'edge'].includes(body.name)) {
      res.writeHead(400, { 'content-type': 'application/json', ...CORS });
      res.end(JSON.stringify({ ok: false, error: 'unknown scenario' }));
      return;
    }
    scenario = body.name;
    snapshot = { ...template, state: buildState(scenario) };
    note('scenario', { scenario });
    res.writeHead(200, { 'content-type': 'application/json', ...CORS });
    res.end(JSON.stringify({ ok: true, scenario, missions: snapshot.state.missions.length }));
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
  console.log(`board-backlog fixture on http://127.0.0.1:${PORT} (upstream ${UP_HOST}:${UP_PORT}; commands are logged, never forwarded)`);
});
