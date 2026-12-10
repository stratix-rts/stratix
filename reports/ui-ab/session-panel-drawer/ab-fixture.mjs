#!/usr/bin/env node
/**
 * 「历史抽屉送进可视区」A/B 夹具（mission_1796734849055_11）：
 *   照抄 ../session-panel/ab-fixture.mjs（world-sync 假服务 + 事件流读口，同一批 6 条会话、
 *   同一条 40 条事件的长会话）—— 同数据是 A/B 的硬前提（UI-AB-REVIEW §2.2）。
 *
 * ★ 本轮多一条读面：`POST /__ab/broadcast` —— 回灌一份 seq+1 的快照（首条会话 eventCount+1、
 *   lastEventAt 前移）。用途：验「状态广播触发的 refresh() 不许擅自滚动」。
 *   路径带 `__ab` 前缀，不与真读口混。
 *
 * 用法：node ab-fixture.mjs <port>
 */
import { createRequire } from 'node:module';
import http from 'node:http';

const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { WebSocketServer } = require('ws');

const PORT = Number(process.argv[2] || 7841);
const INSTANCE_ID = 'wsp_sandbox';
/** 固定时刻（epoch ms）—— 两版看到的时间戳必须一样（快照是同一份）。 */
const NOW = 1796700000000;

/** 角色档案。 */
const CHARACTERS = [
  { id: 'char_alpha', name: '阿尔法', persona: '严谨的门禁守门人', level: 3, experience: 120, skinId: 'crimson', contextEnabled: true },
  { id: 'char_bravo', name: '布拉沃', persona: '稳扎稳打的交付者', level: 2, experience: 60, skinId: 'forest', contextEnabled: true },
];

/** 会话列表（面板读数的唯一来源 = core 广播的 WorldState.sessions）。 */
const SESSIONS = [
  {
    id: 'session_peer_long',
    kind: 'peer_chat',
    title: '互聊：阿尔法 × 布拉沃 —— 门禁契约与失败重跑策略的逐条对齐',
    participants: ['char_alpha', 'char_bravo'],
    status: 'active',
    createdAt: NOW - 7_200_000,
    lastEventAt: NOW - 120_000,
    closedAt: null,
    eventCount: 40,
    instanceId: INSTANCE_ID,
  },
  {
    id: 'session_peer_idle',
    kind: 'peer_chat',
    title: '互聊：布拉沃 × 阿尔法',
    participants: ['char_bravo', 'char_alpha'],
    status: 'interrupted',
    createdAt: NOW - 9_000_000,
    lastEventAt: NOW - 3_600_000,
    closedAt: null,
    eventCount: 12,
    instanceId: INSTANCE_ID,
  },
  {
    id: 'session_chat',
    kind: 'character_chat',
    title: '聊天：阿尔法',
    participants: ['char_alpha'],
    status: 'active',
    createdAt: NOW - 5_400_000,
    lastEventAt: NOW - 900_000,
    closedAt: null,
    eventCount: 8,
    instanceId: INSTANCE_ID,
  },
  {
    id: 'session_task',
    kind: 'task_run',
    title: '任务：跑一遍 G1 门禁并回报结果',
    participants: ['char_bravo'],
    status: 'closed',
    createdAt: NOW - 20_000_000,
    lastEventAt: NOW - 14_400_000,
    closedAt: NOW - 14_400_000,
    eventCount: 5,
    instanceId: INSTANCE_ID,
  },
  {
    id: 'session_mission',
    kind: 'mission_run',
    title: '编队：契约测试与门禁',
    participants: [],
    status: 'closed',
    createdAt: NOW - 30_000_000,
    lastEventAt: NOW - 25_200_000,
    closedAt: NOW - 25_200_000,
    eventCount: 3,
    refId: 'mission_alpha',
    instanceId: INSTANCE_ID,
  },
  {
    id: 'session_shell',
    kind: 'shell_link',
    title: '连接：本地网关（agent-link）',
    participants: ['link_local'],
    status: 'idle',
    createdAt: NOW - 40_000_000,
    lastEventAt: NOW - 6_000_000,
    closedAt: null,
    eventCount: 6,
    refId: 'link_local',
    instanceId: INSTANCE_ID,
  },
];

/** 编组任务（mission_run 那一路的 WorldState 投影）。 */
const MISSIONS = [
  { id: 'mission_alpha', title: '契约测试与门禁', phase: 'done', unitIds: ['unit_alpha'], createdAt: NOW - 3_600_000, instanceId: INSTANCE_ID },
];

/** 命令行消息（shell_link 那一路的 WorldState 投影）。 */
const MESSAGES = [
  { id: 'msg_1', linkId: 'link_local', author: '网关', text: '连接已建立（agent-link 本地网关）。', at: NOW - 6_000_000 },
  { id: 'msg_2', linkId: 'link_local', author: '网关', text: '握手完成，等待指令。', at: NOW - 5_400_000 },
];

/** 一份完整的世界状态（wire 形态：selectionGroups 已摊平成数组）。 */
const STATE = {
  units: [],
  missions: MISSIONS,
  selection: { unitIds: [], previewUnitIds: [], revision: 0 },
  characters: CHARACTERS,
  notices: [],
  links: [],
  messages: MESSAGES,
  detectedAgents: [],
  tasks: [],
  selectionGroups: [],
  sessions: SESSIONS,
  activeInstanceId: INSTANCE_ID,
  currentScreen: 'main',
  directorEnabled: false,
  infoLayer: 'L1',
  layerBase: 'L1',
  projectInstances: [
    {
      instanceId: INSTANCE_ID,
      projectId: 'spx_sandbox',
      path: '/tmp/stratix-ab-sandbox',
      title: '沙盒副本',
      lastOpenedAt: NOW,
      pinned: false,
      archived: false,
      status: 'active',
      sandbox: true,
    },
  ],
};

/**
 * 会话事件流（真读口那一路：`/api/storage/sessions/:id/events`）。
 * 40 条 ⇒ 抽屉里是**长会话内容**（长正文 + 长 URL + 长标识符 —— 逼出换行与溢出问题）。
 */
function buildEvents(sessionId) {
  const events = [];
  for (let seq = 1; seq <= 40; seq += 1) {
    events.push({
      sessionId,
      seq,
      type: seq % 5 === 0 ? 'session.forked' : 'session.message',
      payload: {
        author: seq % 2 === 0 ? '阿尔法' : '布拉沃',
        text:
          seq % 3 === 0
            ? `第 ${seq} 条：门禁契约的失败重跑策略要覆盖超时、脏数据与半途断连三种情形 —— 参考 https://example.invalid/contracts/gate/retry-policy?case=${seq}&trace=abcdef0123456789`
            : `第 ${seq} 条：确认重跑策略的口径一致，继续下一条。`,
      },
      createdAt: NOW - (40 - seq) * 60_000,
    });
  }
  return events;
}

let seq = 1;
const wss = new WebSocketServer({ noServer: true });
wss.on('connection', (ws) => {
  const send = () => ws.send(JSON.stringify({ type: 'snapshot', seq, state: STATE }));
  ws.on('message', (raw) => {
    let message;
    try {
      message = JSON.parse(String(raw));
    } catch {
      return;
    }
    // 协议是「客户端 hello → 服务端回快照」：首份快照在 hello 之后回（与原夹具一致）。
    if (message.type === 'hello') {
      send();
      return;
    }
    // 命令面：这一轮 A/B 不写任何状态 —— 如实回执（ok）但不回灌快照。
    if (message.type === 'command.forward') {
      ws.send(JSON.stringify({ type: 'command.ack', commandId: message.commandId, ok: true, seq }));
    }
  });
});

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const eventsMatch = /^\/api\/storage\/sessions\/([^/]+)\/events$/.exec(url.pathname);
  if (eventsMatch) {
    const sessionId = decodeURIComponent(eventsMatch[1]);
    const body = JSON.stringify({ success: true, data: { events: buildEvents(sessionId) } });
    res.writeHead(200, { 'content-type': 'application/json', ...CORS });
    res.end(body);
    return;
  }
  if (url.pathname === '/__ab/broadcast' && req.method === 'POST') {
    req.resume();
    // 首条会话多一条事件 ⇒ 渲染签名变 ⇒ 面板因**状态广播**重画（不是用户动作）。
    SESSIONS[0].eventCount += 1;
    SESSIONS[0].lastEventAt = NOW - 60_000;
    seq += 1;
    const frame = JSON.stringify({ type: 'snapshot', seq, state: STATE });
    let receivers = 0;
    for (const client of wss.clients) {
      if (client.readyState === 1) {
        client.send(frame);
        receivers += 1;
      }
    }
    const body = JSON.stringify({ ok: true, seq, eventCount: SESSIONS[0].eventCount, receivers });
    res.writeHead(200, { 'content-type': 'application/json', ...CORS });
    res.end(body);
    return;
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS);
    res.end();
    return;
  }
  res.writeHead(404, { 'content-type': 'application/json', ...CORS });
  res.end(JSON.stringify({ error: 'ab-fixture: 无其它后端读面' }));
});

server.on('upgrade', (req, socket, head) => {
  const { pathname } = new URL(req.url, `http://127.0.0.1:${PORT}`);
  if (pathname === '/ws/world-sync') {
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
    return;
  }
  socket.destroy();
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`抽屉 A/B 夹具：ws://127.0.0.1:${PORT}/ws/world-sync（${SESSIONS.length} 条会话）`);
});
