#!/usr/bin/env node
/**
 * 小地图 A/B 夹具（2026-12-08「小地图忠实投影当前画布状态与视口」）：
 *   一个 **world-sync 服务端**（WS，协议见 src/stratix-gateway/api/websocket/world-sync/protocol.ts）
 *   + 最小 HTTP（/api 一律 404 —— 这轮 A/B 只看战场与小地图，不碰后端读面）。
 *
 * ★ 为什么自带夹具而不是连真服务：A/B 的硬前提是**同数据**（UI-AB-REVIEW §2.2）——
 *   基线与候选两版必须看到**逐字节相同**的状态快照。夹具把状态写死在一处，
 *   两版各起一个 vite（都指这份夹具）⇒ 数据必然同源。
 *
 * ★ 这份数据专门为「投影是否忠实」造：4 个单位（含离线 / 忙 / 错）、2 块编组任务地块、
 *   4 条角色任务（排队 / 在跑 / 已完成 / 失败各一）、1 个选中单位。
 *   基线版只画单位光点 + 视野框 ⇒ 地块 / 建筑 / 选中环 / 相位环全都看不见；
 *   候选版把主画布上的这几样一一投影到小地图 ⇒ 差异就是「忠实与否」。
 *
 * 用法：node ab-fixture.mjs <port>
 */
import { createRequire } from 'node:module';
import http from 'node:http';

const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { WebSocketServer } = require('ws');

const PORT = Number(process.argv[2] || 7791);
const INSTANCE_ID = 'wsp_sandbox';
/** 固定时刻（epoch ms）—— 两版看到的时间戳必须一样（快照是同一份）。 */
const NOW = 1796700000000;

/** 角色档案（与单位一一对应）。 */
const CHARACTERS = [
  { id: 'char_alpha', name: '阿尔法', persona: '严谨的门禁守门人', level: 3, experience: 120, skinId: 'crimson', contextEnabled: true },
  { id: 'char_bravo', name: '布拉沃', persona: '稳扎稳打的交付者', level: 2, experience: 60, skinId: 'forest', contextEnabled: true },
  { id: 'char_charlie', name: '查理', persona: '爱较真、爱挑刺的复核者', level: 1, experience: 20, skinId: 'steel', contextEnabled: true },
];

/** 战场单位（与主画布同一份清单）。 */
const UNITS = [
  { id: 'unit_alpha', name: '阿尔法', status: 'busy', missionId: 'mission_alpha', power: 72, characterId: 'char_alpha', skinId: 'crimson', online: true, instanceId: INSTANCE_ID },
  { id: 'unit_bravo', name: '布拉沃', status: 'idle', missionId: null, power: 55, characterId: 'char_bravo', skinId: 'forest', online: true, instanceId: INSTANCE_ID },
  { id: 'unit_charlie', name: '查理', status: 'error', missionId: 'mission_alpha', power: 41, characterId: 'char_charlie', skinId: 'steel', online: true, instanceId: INSTANCE_ID },
  { id: 'unit_delta', name: '德尔塔', status: 'idle', missionId: null, power: 30, characterId: null, online: false, instanceId: INSTANCE_ID },
];

/** 编组任务（= 主画布上的任务地块 / 区域）。 */
const MISSIONS = [
  { id: 'mission_alpha', title: '契约测试与门禁', phase: 'running', unitIds: ['unit_alpha', 'unit_charlie'], createdAt: NOW - 3600_000, instanceId: INSTANCE_ID },
  { id: 'mission_bravo', title: '发布验收', phase: 'done', unitIds: ['unit_bravo'], createdAt: NOW - 7200_000, instanceId: INSTANCE_ID },
];

/** 角色任务（= 主画布上的任务建筑；四态各一：小地图要能看出排队 / 在跑 / 完工 / 失败）。 */
const TASKS = [
  { id: 'task_running', characterId: 'char_alpha', prompt: '跑一遍 G1 门禁并回报结果', status: 'running', createdAt: NOW - 900_000, startedAt: NOW - 600_000, endedAt: null, output: '', missionId: 'mission_alpha', instanceId: INSTANCE_ID },
  { id: 'task_queued', characterId: 'char_alpha', prompt: '补齐写范围白名单的验收记录', status: 'queued', createdAt: NOW - 300_000, startedAt: null, endedAt: null, output: '', missionId: 'mission_alpha', instanceId: INSTANCE_ID },
  { id: 'task_done', characterId: 'char_bravo', prompt: '发布验收清单归档', status: 'completed', createdAt: NOW - 7200_000, startedAt: NOW - 7000_000, endedAt: NOW - 3600_000, output: '已归档', missionId: 'mission_bravo', instanceId: INSTANCE_ID },
  { id: 'task_failed', characterId: 'char_charlie', prompt: '复核写范围越界问题', status: 'failed', createdAt: NOW - 5400_000, startedAt: NOW - 5000_000, endedAt: NOW - 4800_000, output: '越界 1 处', missionId: 'mission_alpha', instanceId: INSTANCE_ID },
];

/** 一份完整的世界状态（wire 形态：selectionGroups 已摊平成数组）。 */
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
    // 命令面：这一轮 A/B 不写任何状态 —— 如实回执（ok）但不回灌快照。
    if (message.type === 'command.forward') {
      ws.send(JSON.stringify({ type: 'command.ack', commandId: message.commandId, ok: true, seq: 1 }));
    }
  });
});

const server = http.createServer((req, res) => {
  res.writeHead(404, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
  res.end(JSON.stringify({ error: 'ab-fixture: 无后端读面' }));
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
  console.log(`小地图 A/B 夹具：ws://127.0.0.1:${PORT}/ws/world-sync（${UNITS.length} 单位 / ${MISSIONS.length} 地块 / ${TASKS.length} 任务）`);
});
