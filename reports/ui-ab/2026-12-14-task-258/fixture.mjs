#!/usr/bin/env node
/**
 * 新手引导窄屏几何 A/B 夹具（2026-12-14 · task_1797202187842_18）
 *
 * 一个 **world-sync 服务端**（WS）+ 最小 HTTP（/api 一律 404 —— 读不到后端偏好
 * ⇒ 轻引导退回 localStorage 口径 ⇒ 引导会自己弹出来，正是要测的那条路径）。
 *
 * ★ 为什么自带夹具：A/B 的硬前提是**同数据**（UI-AB-REVIEW §2.2）——
 *   基线与候选两版必须看到逐字节相同的状态快照。快照写死在一处，两版各起一个 vite
 *   （都指这份夹具）⇒ 数据必然同源；A/B 图才有可比性。
 *
 * 用法：node fixture.mjs <port>
 */
import { createRequire } from 'node:module';
import http from 'node:http';

const require = createRequire(import.meta.url);
const { WebSocketServer } = require('ws');

const PORT = Number(process.argv[2] || 7793);
const INSTANCE_ID = 'wsp_sandbox';
/** 固定时刻（epoch ms）—— 两版看到的时间戳必须一样。 */
const NOW = 1796700000000;

const CHARACTERS = [
  { id: 'char_alpha', name: '阿尔法', persona: '严谨的门禁守门人', level: 3, experience: 120, skinId: 'crimson', contextEnabled: true },
  { id: 'char_bravo', name: '布拉沃', persona: '稳扎稳打的交付者', level: 2, experience: 60, skinId: 'forest', contextEnabled: true },
];

const UNITS = [
  { id: 'unit_alpha', name: '阿尔法', status: 'busy', missionId: 'mission_alpha', power: 72, characterId: 'char_alpha', skinId: 'crimson', online: true, instanceId: INSTANCE_ID },
  { id: 'unit_bravo', name: '布拉沃', status: 'idle', missionId: null, power: 55, characterId: 'char_bravo', skinId: 'forest', online: true, instanceId: INSTANCE_ID },
];

const MISSIONS = [
  { id: 'mission_alpha', title: '契约测试与门禁', phase: 'running', unitIds: ['unit_alpha'], createdAt: NOW - 3600_000, instanceId: INSTANCE_ID },
];

const TASKS = [
  { id: 'task_running', characterId: 'char_alpha', prompt: '跑一遍 G1 门禁并回报结果', status: 'running', createdAt: NOW - 900_000, startedAt: NOW - 600_000, endedAt: null, output: '', missionId: 'mission_alpha', instanceId: INSTANCE_ID },
];

const STATE = {
  units: UNITS,
  missions: MISSIONS,
  selection: { unitIds: ['unit_alpha'], previewUnitIds: [], revision: 1 },
  characters: CHARACTERS,
  notices: [],
  links: [],
  messages: [],
  detectedAgents: [],
  tasks: TASKS,
  selectionGroups: [],
  sessions: [],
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

const wss = new WebSocketServer({ noServer: true });
wss.on('connection', (ws) => {
  const send = () => ws.send(JSON.stringify({ type: 'snapshot', seq: 1, state: STATE }));
  ws.on('message', (raw) => {
    let message;
    try {
      message = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (message.type === 'hello') {
      send();
      return;
    }
    if (message.type === 'command.forward') {
      ws.send(JSON.stringify({ type: 'command.ack', commandId: message.commandId, ok: true, seq: 1 }));
    }
  });
});

const server = http.createServer((req, res) => {
  res.writeHead(404, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
  res.end(JSON.stringify({ error: 'tour-fixture: 无后端读面' }));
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
  console.log(`引导窄屏 A/B 夹具：ws://127.0.0.1:${PORT}/ws/world-sync（${UNITS.length} 单位 / ${MISSIONS.length} 地块）`);
});
