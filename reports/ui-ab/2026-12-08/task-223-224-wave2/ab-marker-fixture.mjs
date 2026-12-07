#!/usr/bin/env node
// M4 设计线 wave-2 A/B 夹具：在 ab-boot-fixture（task_224 S1）的基础上加三样 ——
//  ① 镜头命令回声：command.forward 的 camera.overview / camera.exit-overview 除 ack 外，再给**这一条连接**回一帧
//     event.push（与真实 service 的下行白名单同一形状），场景才会进 / 出总览态；
//  ② 场景开关 POST /__ctl/scenario {"instances":"few"|"many"}：few = 默认沙盒 + 2 个副本；many = + 5 个副本（活跃 > 4 ⇒ 轻量形态）；
//     其中固定含：已归档一枚、目录丢失一枚、带服务异常的活跃副本两枚；
//  ③ 排队任务注入：给当前副本的三个单位分别挂 2 / 12 / 1 条 queued（给「待办」胶囊与单位身旁徽标造数据）。
// HTTP：GET /api/* 首读转发 7724 并缓存回放（A、B 同数据）；其余原样代理。
// 用法：node ab-marker-fixture.mjs <port> <template.json> <log.jsonl>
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
const CAMERA_COMMANDS = new Set(['camera.overview', 'camera.exit-overview', 'camera.center']);

function cached(title, patch) {
  return {
    instanceId: patch.instanceId,
    projectId: `spx_${patch.instanceId}`,
    title,
    status: patch.status ?? 'idle',
    archived: patch.archived === true,
    missing: patch.missing === true,
    sandbox: false,
    overview: patch.overview ?? null,
  };
}

/** few：当前副本 + 活跃一枚 + 已归档一枚；many：再叠 4 枚（活跃合计 > 4）。 */
function buildInstances(scenario) {
  const sandbox = template.state.projectInstances.find((item) => item.instanceId === DEFAULT_INSTANCE_ID);
  if (!sandbox) throw new Error(`模板里没有默认沙盒 ${DEFAULT_INSTANCE_ID}`);
  const few = [
    cached('wsp_alpha', {
      instanceId: 'wsp_alpha', title: '契约测试与门禁',
      overview: { active: true, activeTaskCount: 3, hasAnomaly: false, directoryMissing: false },
    }),
    cached('wsp_archived', {
      instanceId: 'wsp_archived', title: '旧版原型（已归档）', status: 'archived', archived: true,
      overview: { active: false, activeTaskCount: 0, hasAnomaly: false, directoryMissing: false },
    }),
  ];
  const many = [
    cached('wsp_beta', {
      instanceId: 'wsp_beta', title: '会话面板重排',
      overview: { active: true, activeTaskCount: 1, hasAnomaly: false, directoryMissing: false },
    }),
    cached('wsp_gamma', {
      instanceId: 'wsp_gamma', title: '目录丢失的副本', missing: true, status: 'missing',
      overview: { active: false, activeTaskCount: 0, hasAnomaly: true, directoryMissing: true },
    }),
    cached('wsp_delta', {
      instanceId: 'wsp_delta', title: '服务异常的副本',
      overview: { active: true, activeTaskCount: 2, hasAnomaly: true, directoryMissing: false },
    }),
    cached('wsp_epsilon', {
      instanceId: 'wsp_epsilon', title: '一个名字特别特别长的项目名称用来测截断',
      overview: { active: true, activeTaskCount: 5, hasAnomaly: false, directoryMissing: false },
    }),
  ];
  return [{ ...sandbox, status: 'idle' }, ...few, ...(scenario === 'many' ? many : [])];
}

/** 给当前副本的前三个单位挂排队任务（2 / 12 / 1 条），其余任务保持模板原样。 */
function buildTasks() {
  const units = template.state.units.filter((unit) => unit.instanceId === DEFAULT_INSTANCE_ID).slice(0, 3);
  const counts = [2, 12, 1];
  const injected = [];
  units.forEach((unit, index) => {
    for (let n = 1; n <= counts[index]; n += 1) {
      injected.push({
        id: `ab_queued_${index}_${n}`,
        characterId: unit.characterId,
        prompt: `A/B 夹具排队任务 ${index + 1}-${n}`,
        status: 'queued',
        createdAt: 1796600000000 + index * 100 + n,
        startedAt: null,
        endedAt: null,
        output: '',
        instanceId: DEFAULT_INSTANCE_ID,
      });
    }
  });
  return [...(template.state.tasks ?? []), ...injected];
}

let ctl = { scenario: 'few' };
let seq = template.seq;
const log = fs.createWriteStream(logPath, { flags: 'a' });
const note = (type, data) => log.write(JSON.stringify({ at: Date.now(), type, ...data }) + '\n');
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,PUT,OPTIONS', 'access-control-allow-headers': '*' };

const wss = new WebSocketServer({ noServer: true });
wss.on('connection', (ws) => {
  const state = structuredClone(template.state);
  state.projectInstances = buildInstances(ctl.scenario);
  state.tasks = buildTasks();
  const send = () => ws.send(JSON.stringify({ type: 'snapshot', seq, state }));
  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(String(raw)); } catch { return; }
    if (m.type === 'hello') {
      send();
      note('hello', { clientId: m.clientId, scenario: ctl.scenario, instances: state.projectInstances.length });
      return;
    }
    if (m.type === 'command.forward') {
      seq += 1;
      const command = m.command ?? {};
      note('command.forward', { type: command.type, instanceId: command.instanceId ?? null, scenario: ctl.scenario });
      if (CAMERA_COMMANDS.has(command.type)) {
        ws.send(JSON.stringify({ type: 'command.ack', commandId: m.commandId, ok: true, seq }));
        if (command.type !== 'camera.center') {
          ws.send(JSON.stringify({ type: 'event.push', event: { type: command.type } }));
        }
        return;
      }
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
});

const cache = new Map();
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); res.end(); return; }
  if (url.pathname === '/__ctl/scenario' && req.method === 'POST') {
    const body = JSON.parse((await new Promise((resolve) => { const chunks = []; req.on('data', (c) => chunks.push(c)); req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8'))); })) || '{}');
    ctl = { ...ctl, ...body };
    res.writeHead(200, { 'content-type': 'application/json', ...CORS });
    res.end(JSON.stringify(ctl));
    note('ctl', { ctl });
    return;
  }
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
  console.log(`M4 wave-2 marker fixture on http://127.0.0.1:${PORT} (upstream ${UP_HOST}:${UP_PORT})`);
});
