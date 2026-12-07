#!/usr/bin/env node
// task_224 S1 A/B 夹具：确定性 world-sync 假服务 —— 「大厅态」启动回落链（A = master，B = 候选，各自独立的连接态）。
//  - /ws/world-sync：hello → 回一份**大厅态**快照（activeInstanceId = null，实例清单里有默认沙盒）。
//    每条连接持有自己的一份状态副本：某一侧派 project.enter 只切它自己那份（B 自动进沙盒不会把 A 一起带进去）。
//  - command.forward：project.enter ⇒ 该连接的 activeInstanceId 切过去并回新快照；其余命令只回 ack。全部记进 <log.jsonl>。
//  - GET /api/*：首次转发 7724 并缓存，之后回放缓存 —— A、B 两页读到同一份数据（同数据的硬保证）；其余 HTTP 原样代理。
//  - POST /__ctl/instances {"archivedAlpha":bool}：切换后续新连接看到的实例清单（lens「上次项目已归档」用）。
// 用法：node ab-boot-fixture.mjs <port> <template.json> <log.jsonl>
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { WebSocketServer } = require('ws');

const [portArg, templatePath, logPath] = process.argv.slice(2);
const PORT = Number(portArg || 7751);
const UP_HOST = '127.0.0.1';
const UP_PORT = 7724;
const template = JSON.parse(fs.readFileSync(templatePath, 'utf8'));
const DEFAULT_INSTANCE_ID = 'wsp_sandbox';

/** 实例清单：模板里的默认沙盒 + 一个合成的普通副本 wsp_alpha（archivedAlpha=true 时它是已归档态）。 */
function buildInstances({ archivedAlpha }) {
  const sandbox = template.state.projectInstances.find((item) => item.instanceId === DEFAULT_INSTANCE_ID);
  if (!sandbox) throw new Error(`模板里没有默认沙盒 ${DEFAULT_INSTANCE_ID}`);
  const alpha = {
    instanceId: 'wsp_alpha',
    projectId: 'spx_alpha',
    title: '示例项目 Alpha',
    status: archivedAlpha ? 'archived' : 'idle',
    archived: archivedAlpha === true,
    missing: false,
    sandbox: false,
    overview: null,
  };
  return [{ ...sandbox, status: 'idle' }, alpha];
}

let ctl = { archivedAlpha: false };
let seq = template.seq;
const log = fs.createWriteStream(logPath, { flags: 'a' });
const note = (type, data) => log.write(JSON.stringify({ at: Date.now(), type, ...data }) + '\n');
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,PUT,OPTIONS', 'access-control-allow-headers': '*' };

const wss = new WebSocketServer({ noServer: true });
const clients = new Set();
wss.on('connection', (ws) => {
  clients.add(ws);
  const state = structuredClone(template.state);
  state.activeInstanceId = null;
  state.projectInstances = buildInstances(ctl);
  const send = () => ws.send(JSON.stringify({ type: 'snapshot', seq, state }));
  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(String(raw)); } catch { return; }
    if (m.type === 'hello') {
      send();
      note('hello', { clientId: m.clientId, instances: state.projectInstances.map((item) => `${item.instanceId}:${item.status}`) });
      return;
    }
    if (m.type === 'command.forward') {
      seq += 1;
      const command = m.command ?? {};
      note('command.forward', { type: command.type, instanceId: command.instanceId ?? null, ok: true });
      if (command.type === 'project.enter') {
        const target = state.projectInstances.find((item) => item.instanceId === command.instanceId);
        if (!target || target.archived || target.status === 'archived' || target.missing === true) {
          ws.send(JSON.stringify({ type: 'command.ack', commandId: m.commandId, ok: false, error: 'not_enterable', seq }));
          return;
        }
        state.activeInstanceId = command.instanceId;
        state.projectInstances = state.projectInstances.map((item) => (item.instanceId === command.instanceId ? { ...item, status: 'active' } : item));
      }
      ws.send(JSON.stringify({ type: 'command.ack', commandId: m.commandId, ok: true, seq }));
      send();
      return;
    }
    note('upstream-ignored', { type: m.type });
  });
  ws.on('close', () => clients.delete(ws));
});

const cache = new Map();
function proxy(req, res, url) {
  const key = `${req.method} ${url.pathname}${url.search}`;
  if (req.method === 'GET' && cache.has(key)) {
    const hit = cache.get(key);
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
      if (req.method === 'GET') cache.set(key, { status: ur.statusCode ?? 502, headers: ur.headers, body });
      res.writeHead(ur.statusCode ?? 502, { ...ur.headers, ...CORS });
      res.end(body);
    });
  });
  up.on('error', (e) => { res.writeHead(502, { 'content-type': 'text/plain' }); res.end(`fixture upstream error: ${e.message}`); });
  req.pipe(up);
}

const readBody = (req) => new Promise((resolve) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
});

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); res.end(); return; }
  if (url.pathname === '/__ctl/instances' && req.method === 'POST') {
    ctl = { ...ctl, ...JSON.parse((await readBody(req)) || '{}') };
    res.writeHead(200, { 'content-type': 'application/json', ...CORS });
    res.end(JSON.stringify(ctl));
    note('ctl', { ctl });
    return;
  }
  proxy(req, res, url);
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
  console.log(`task_224 S1 boot fixture on http://127.0.0.1:${PORT} (upstream ${UP_HOST}:${UP_PORT}; per-connection lobby state)`);
});
