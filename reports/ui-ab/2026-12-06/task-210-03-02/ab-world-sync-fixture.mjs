#!/usr/bin/env node
/**
 * task_210_03_02 A/B 夹具：确定性 world-sync 假服务。
 *  - /ws/world-sync：hello → 立即回全量 snapshot；POST /__ctl/snapshot {tasks} → 向**全部**已连接客户端
 *    同一时刻广播同一份快照（A/B 同数据的硬保证）；command.forward 透传给真实服务并把 command.ack 带回。
 *  - 其余 HTTP：原样代理到 127.0.0.1:7724（专用实例），不改任何数据。
 * 用法：node mock-ws.mjs <port> <template.json> <log.jsonl>
 */
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { WebSocketServer, WebSocket } = require('ws');

const [portArg, templatePath, logPath] = process.argv.slice(2);
const PORT = Number(portArg || 7751);
const UP_HOST = '127.0.0.1';
const UP_PORT = 7724;
const template = JSON.parse(fs.readFileSync(templatePath, 'utf8')).state;
const log = fs.createWriteStream(logPath, { flags: 'a' });
const note = (type, data) => log.write(JSON.stringify({ at: Date.now(), type, ...data }) + '\n');

const C = {
  zhiju: 'character_1796478825289_3', // 执矩：转圈 + 口头禅
  shixin: 'character_1796478825287_2', // 拾薪：敬礼 + 口头禅
  hengyu: 'character_1796484736672_2', // 衡宇：挠头
  guanlan: 'character_1796484736671_1', // 观澜：未声明人设（对照）
  zhiyun: 'character_1796484736674_4', // 织云：超长口头禅 + 转圈
  yanqing: 'character_1796484736673_3', // 砚青：敬礼 + 口头禅
};
const PERSONA = {
  [C.zhiju]: '口径稳，收尾快。\n口头禅：收工，下一单。\n个性动作：转圈',
  [C.shixin]: '先读源码再动手。\n口头禅：搞定了。\n个性动作：敬礼',
  [C.hengyu]: '复核从严。\n个性动作：挠头',
  [C.guanlan]: '只看不动。', // 对照：没有口头禅 / 个性动作行
  [C.zhiyun]: '话多。\n口头禅：这是一句特别长的口头禅专门用来看气泡截断效果\n个性动作：转圈',
  [C.yanqing]: '慢慢来。\n个性动作：敬礼\n口头禅:好了。',
};
const baseChar = (id) => template.characters.find((c) => c.id === id);
const baseUnit = (id) => template.units.find((u) => u.characterId === id) ?? template.units.find((u) => u.id === `unit_${id}`);
const ORDER = [C.zhiju, C.shixin, C.hengyu, C.guanlan, C.zhiyun, C.yanqing];
const PRESETS = JSON.parse(fs.readFileSync('/tmp/ab2100302/brand-presets.json', 'utf8'));
/** 给夹具单位配真实的 LPC 人形形象（不同品牌预设 ⇒ 外观各异；默认的程序化圆球形象看不出倾斜）。 */
const LOOK = { [C.zhiju]: 'claude-code', [C.shixin]: 'kimi', [C.hengyu]: 'codex', [C.guanlan]: 'openclaw', [C.zhiyun]: 'minimax', [C.yanqing]: 'opencode' };
const characters = ORDER.map((id) => ({ ...baseChar(id), persona: PERSONA[id], level: 3, appearance: PRESETS[LOOK[id]] }));
const units = ORDER.map((id) => ({
  ...baseUnit(id),
  status: 'idle',
  appearance: PRESETS[LOOK[id]],
  level: 3,
}));

function task(id, characterId, status, createdAt, startedAt = null, endedAt = null, summary = '') {
  return {
    id,
    characterId,
    missionId: null,
    prompt: `演示夹具任务 ${id}`,
    status,
    priority: 'P2',
    createdAt,
    startedAt,
    endedAt,
    output: summary,
    summary,
    resultSummary: summary,
    error: null,
    instanceId: 'wsp_sandbox',
  };
}

const T0 = Date.now() - 3600_000; // 一小时前的旧任务（首屏就有建筑 ⇒ 一次性取景在加载时消耗掉）
const OLD = [
  task('fx_old_1', C.guanlan, 'completed', T0 - 9000, T0 - 8000, T0 - 7000, '旧任务，仅用于取景'),
  task('fx_old_2', C.zhiyun, 'completed', T0 - 6000, T0 - 5000, T0 - 4000, '旧任务，仅用于取景'),
  task('fx_old_3', C.yanqing, 'completed', T0 - 3000, T0 - 2000, T0 - 1000, '旧任务，仅用于取景'),
];

function makeState(tasks) {
  const busy = new Set(tasks.filter((t) => t.status === 'running').map((t) => t.characterId));
  return {
    ...template,
    units: units.map((u) => ({ ...u, status: busy.has(u.characterId) ? 'busy' : 'idle' })),
    characters,
    tasks: [...tasks],
    missions: [],
    notices: [],
    sessions: [],
    messages: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    selectionGroups: [],
    activeInstanceId: 'wsp_sandbox',
  };
}

const wss = new WebSocketServer({ noServer: true });
const clients = new Map(); // page ws → { backend ws, clientId }
let seq = 100;
let current = null; // 首个 hello 前由下方初始化

function send(ws, message) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
}

wss.on('connection', (ws) => {
  const entry = { backend: null, clientId: null, hello: false };
  clients.set(ws, entry);
  ws.on('message', (raw) => {
    let m;
    try {
      m = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (m.type === 'hello') {
      entry.clientId = m.clientId;
      entry.hello = true;
      note('hello', { clientId: m.clientId, clients: clients.size });
      send(ws, { type: 'snapshot', seq: seq, state: current });
      return;
    }
    if (m.type === 'command.forward') {
      // 透传给真实服务拿回执（只带回 command.ack，不带回真实快照）。
      if (!entry.backend) {
        const b = new WebSocket(`ws://${UP_HOST}:${UP_PORT}/ws/world-sync`);
        entry.backend = b;
        b.on('open', () => b.send(JSON.stringify({ type: 'hello', protocolVersion: 3, clientId: `ab-fixture-${Math.random().toString(36).slice(2)}` })));
        b.on('message', (data) => {
          let r;
          try {
            r = JSON.parse(String(data));
          } catch {
            return;
          }
          if (r.type === 'command.ack') send(ws, r);
        });
      }
      if (entry.backend.readyState === WebSocket.OPEN) entry.backend.send(JSON.stringify(m));
      else {
        entry.backend.once('open', () => entry.backend.send(JSON.stringify(m)));
      }
      return;
    }
    // event.forward 等其它上行：夹具不转发（保持单位站位静止）。
  });
  ws.on('close', () => {
    if (entry.backend) entry.backend.close();
    clients.delete(ws);
    note('close', { clientId: entry.clientId, clients: clients.size });
  });
});

current = makeState(OLD);

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  if (req.method === 'POST' && url.pathname === '/__ctl/snapshot') {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      const tasks = Array.isArray(body.tasks) ? body.tasks.map((t) => ({ ...task(t.id, t.characterId, t.status, t.createdAt ?? Date.now(), t.startedAt ?? null, t.endedAt ?? null, t.summary ?? ''), ...(t.prompt ? { prompt: t.prompt } : {}) })) : current.tasks;
      current = makeState(tasks);
      seq += 1;
      const at = Date.now();
      for (const [ws] of clients) send(ws, { type: 'snapshot', seq, state: current });
      note('snapshot', { seq, at, clients: clients.size, tasks: tasks.filter((t) => !t.id.startsWith('fx_old')).map((t) => `${t.id}:${t.status}`) });
      res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
      res.end(JSON.stringify({ ok: true, seq, at, clients: clients.size }));
    });
    return;
  }
  if (req.method === 'GET' && url.pathname === '/__ctl/status') {
    res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
    res.end(JSON.stringify({ clients: [...clients.values()].map((e) => ({ clientId: e.clientId, hello: e.hello })), seq }));
    return;
  }
  // 其余 HTTP：原样代理到真实专用实例。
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
  // 其它升级请求：原样转给真实服务。
  const up = http.request({ host: UP_HOST, port: UP_PORT, method: 'GET', path: req.url, headers: { ...req.headers, host: `${UP_HOST}:${UP_PORT}` } });
  up.on('upgrade', (ur, usocket, uhead) => {
    ws.write(`HTTP/1.1 101 Switching Protocols\r\n${Object.entries(ur.headers).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`);
    if (uhead?.length) ws.write(uhead);
    usocket.pipe(ws);
    ws.pipe(usocket);
  });
  up.on('error', () => ws.destroy());
  up.end();
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`ab fixture ws+http on http://127.0.0.1:${PORT} (upstream ${UP_HOST}:${UP_PORT})`);
});
