#!/usr/bin/env node
/**
 * task-257 A/B 夹具：确定性 world-sync 假服务（快照路专用）。
 *
 * 目的：让**两个真实浏览器页**（A = 基线 / B = 本任务候选）在**同一时刻**收到**同一份**快照
 *   ⇒ 「同数据」是夹具保证的硬事实，不是碰巧。
 *
 * 机制：
 *   · /ws/world-sync：客户端 hello → 立即回一份**全量 snapshot**（协议 v3，见
 *     src/stratix-gateway/api/websocket/world-sync/protocol.ts 的 WORLD_SYNC_PROTOCOL_VERSION）。
 *   · POST /__ctl/snapshot {tasks}：把任务清单换成给定的那些 → 同一时刻广播给**全部**已连接客户端。
 *   · 其余 HTTP：原样代理到真实 service（127.0.0.1:7724），不改任何数据。
 *
 * 为什么需要它：**事件路在正式形态下是空的**（gateway 下行白名单 PUSHABLE_WORLD_EVENT_TYPES
 *   里没有 task.*）⇒ 视图壳拿到的只有快照 ⇒ A/B 必须跑在「只有快照」的数据面上，
 *   否则测的就不是这个缺陷了。
 *
 * 模板（characters / units）：启动时从真实 service 连一次 world-sync 取它的首帧快照
 *   ⇒ 角色名册是真的（气泡浮在真人形的头顶上），但**任务清单由本夹具掌控**（同一份 ⇒ 同数据）。
 *
 * 用法：node ab-world-sync-fixture.mjs <port> <template.json>
 *   （template.json 省略时自动从 UPSTREAM 取首帧快照）
 */
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { WebSocketServer, WebSocket } = require('ws');

const PORT = Number(process.argv[2] || 7761);
const TEMPLATE_PATH = process.argv[3] || '';
const UP_HOST = '127.0.0.1';
const UP_PORT = Number(process.env.AB_UPSTREAM_PORT || 7724);
const PROTOCOL_VERSION = 3;

const log = (...args) => console.log('[fixture]', ...args);

/** 本夹具掌控的角色（按名字取；名字来自真实 service 的名册）。 */
const ACTORS = {
  // 开工气泡的主角
  shixin: { name: '拾薪', characterId: 'character_1796478825287_2' },
  // 完成气泡的主角
  zhiju: { name: '执矩', characterId: 'character_1796478825289_3' },
  // 报错气泡的主角
  guanlan: { name: '观澜', characterId: 'character_1796484736671_1' },
  // 存量完成态的主角（首帧不补说的证据：它一上来就在「已完成」）
  hengyu: { name: '衡宇', characterId: 'character_1796484736672_2' },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 从真实 service 取首帧快照当模板（角色名册 / 单位站位 / 人设）。 */
async function fetchTemplateFromUpstream() {
  return await new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://${UP_HOST}:${UP_PORT}/ws/world-sync`);
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error('upstream world-sync 首帧超时'));
    }, 15000);
    ws.on('open', () => {
      ws.send(JSON.stringify({ type: 'hello', protocolVersion: PROTOCOL_VERSION, clientId: 'ab-fixture-template' }));
    });
    ws.on('message', (data) => {
      let msg;
      try {
        msg = JSON.parse(String(data));
      } catch {
        return;
      }
      if (msg.type !== 'snapshot') return;
      clearTimeout(timer);
      ws.close();
      resolve(msg.state);
    });
    ws.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

const template = TEMPLATE_PATH
  ? JSON.parse(fs.readFileSync(TEMPLATE_PATH, 'utf8'))
  : await fetchTemplateFromUpstream();
log('模板就绪：characters', (template.characters || []).length, 'units', (template.units || []).length);

/** 任务清单（夹具掌控）→ 一条完整的角色任务（wire 形态）。 */
function makeTask(id, characterId, status, createdAt, startedAt = null, endedAt = null) {
  return {
    id,
    characterId,
    missionId: null,
    prompt: `A/B 夹具任务 ${id}`,
    status,
    priority: 'P2',
    createdAt,
    startedAt,
    endedAt,
    output: '',
    summary: '',
    resultSummary: '',
    error: null,
    instanceId: 'wsp_sandbox',
  };
}

/** 当前这份任务清单（空 = 没有任务）。 */
let currentTasks = [];

/** 任务清单 → 全量状态（wire 形态）。 */
function makeState(tasks) {
  const busy = new Set(tasks.filter((t) => t.status === 'running').map((t) => t.characterId));
  return {
    ...template,
    units: (template.units || []).map((unit) => ({
      ...unit,
      status: busy.has(unit.characterId) ? 'busy' : 'idle',
    })),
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
const clients = new Set();
let seq = 1000;
let current = makeState(currentTasks);

function send(ws, message) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
}

wss.on('connection', (ws) => {
  clients.add(ws);
  log('client connected, total', clients.size);
  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (msg.type === 'hello') {
      // 快照就是对 hello 的回答（协议 §1.3）。
      send(ws, { type: 'snapshot', seq, state: current });
      return;
    }
    if (msg.type === 'command.forward') {
      // 透传给真实 service 拿回执（只带回 command.ack，不带回真实快照 ——
      //   真实快照会破坏「同一份数据」的硬保证）。
      const upstream = new WebSocket(`ws://${UP_HOST}:${UP_PORT}/ws/world-sync`);
      upstream.on('open', () =>
        upstream.send(JSON.stringify({ type: 'hello', protocolVersion: PROTOCOL_VERSION, clientId: `ab-fixture-${Math.random().toString(36).slice(2)}` })),
      );
      upstream.on('open', () => upstream.send(JSON.stringify(msg)));
      upstream.on('message', (data) => {
        let r;
        try {
          r = JSON.parse(String(data));
        } catch {
          return;
        }
        if (r.type === 'command.ack') send(ws, r);
      });
      return;
    }
    // 其它上行（event.forward 等）：夹具不转发（保持单位站位静止，数据面完全受控）。
  });
  ws.on('close', () => {
    clients.delete(ws);
    log('client closed, total', clients.size);
  });
});

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  if (req.method === 'POST' && url.pathname === '/__ctl/snapshot') {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      const now = Date.now();
      currentTasks = Array.isArray(body.tasks)
        ? body.tasks.map((t) =>
            makeTask(
              t.id,
              t.characterId,
              t.status,
              t.createdAt ?? now - 600_000,
              t.startedAt ?? (t.status === 'running' ? now - 5_000 : null),
              t.endedAt ?? (t.status === 'completed' || t.status === 'failed' ? now : null),
            ),
          )
        : [];
      current = makeState(currentTasks);
      seq += 1;
      for (const ws of clients) send(ws, { type: 'snapshot', seq, state: current });
      log('snapshot seq', seq, 'tasks', currentTasks.map((t) => `${t.id}:${t.status}`).join(','), 'clients', clients.size);
      res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
      res.end(JSON.stringify({ ok: true, seq, clients: clients.size, tasks: currentTasks.length }));
    });
    return;
  }
  if (req.method === 'GET' && url.pathname === '/__ctl/status') {
    res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
    res.end(JSON.stringify({ clients: clients.size, seq, tasks: currentTasks.map((t) => `${t.id}:${t.status}`) }));
    return;
  }
  // 其余 HTTP：原样代理到真实 service。
  const headers = { ...req.headers, host: `${UP_HOST}:${UP_PORT}` };
  const upstream = http.request({ host: UP_HOST, port: UP_PORT, method: req.method, path: req.url, headers }, (ur) => {
    res.writeHead(ur.statusCode || 502, ur.headers);
    ur.pipe(res);
  });
  upstream.on('error', (error) => {
    res.writeHead(502, { 'content-type': 'text/plain' });
    res.end(`fixture upstream error: ${error.message}`);
  });
  req.pipe(upstream);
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
  log(`world-sync 夹具就绪：http://127.0.0.1:${PORT}/ws/world-sync (上游 ${UP_HOST}:${UP_PORT})`);
});

// 角色表落到同目录（采集脚本按名字找单位 ⇒ 名字与 id 的对应必须有一份可查的落盘件）。
fs.writeFileSync(
  path.join(path.dirname(new URL(import.meta.url).pathname), 'fixture-actors.json'),
  JSON.stringify(ACTORS, null, 1),
);

await sleep(0);
