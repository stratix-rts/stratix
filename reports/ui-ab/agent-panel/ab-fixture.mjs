#!/usr/bin/env node
/**
 * Agent 面板 A/B 夹具（mission_1796731602908_4 S1 R2，task_1796731727998_3）：
 *   一个 **world-sync 服务端**（WS，协议见 src/stratix-gateway/api/websocket/world-sync/protocol.ts）。
 *
 * ★ 为什么自带夹具：A/B 的硬前提是**同数据**（UI-AB-REVIEW §2.2）—— 基线与候选两版必须看到
 *   逐字节相同的状态快照。夹具把状态写死在一处，两版各起一个 vite（都指这份夹具）⇒ 数据必然同源。
 *
 * ★ 这份数据为「Agent 侧栏读数」造：
 *   4 个单位 —— 1 个关联角色且忙碌（在办任务 + 队列）、1 个关联角色且空闲、1 个未关联角色、
 *   1 个异常态；能力数据（capabilities）全部缺省 = 真实运行时的样子（没有任何路径写它）；
 *   power 一律 0 = 真实运行时的样子（src/core/character/unit-projection.ts 的 toCharacterUnit 恒写 0）。
 *
 * ★ 命令面：unit.select 按 core 选择状态机裁决（set = 覆盖；toggle = 命中移出 / 未命中加入），
 *   落点后回 command.ack + 一份新 snapshot（seq +1）—— 侧栏的「查看详情 / 取消选择」闭环走这条路。
 *
 * 用法：node ab-fixture.mjs <port>
 */
import { createRequire } from 'node:module';
import http from 'node:http';

const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { WebSocketServer } = require('ws');

const PORT = Number(process.argv[2] || 7841);
/** 固定时刻（epoch ms）—— 两版看到的时间戳必须一样（快照是同一份）。 */
const NOW = 1796700000000;

const CHARACTERS = [
  { id: 'char_alpha', name: '阿尔法', persona: '严谨的门禁守门人', level: 3, experience: 120, contextEnabled: true, agentKind: 'claude-code' },
  { id: 'char_bravo', name: '布拉沃', persona: '稳扎稳打的交付者', level: 2, experience: 60, contextEnabled: true, agentKind: 'claude-code' },
];

const MISSIONS = [
  { id: 'mission_alpha', title: '契约测试与门禁', phase: 'running', unitIds: ['unit_alpha'], createdAt: NOW - 3_600_000 },
];

const TASKS = [
  {
    id: 'task_1', characterId: 'char_alpha', prompt: '跑一遍 G1 门禁并回报结果', status: 'running',
    createdAt: NOW - 600_000, startedAt: NOW - 600_000, endedAt: null, output: '',
  },
  {
    id: 'task_2', characterId: 'char_alpha', prompt: '整理契约测试清单', status: 'queued',
    createdAt: NOW - 300_000, startedAt: null, endedAt: null, output: '',
  },
];

/** 单位：power 恒 0、不带 capabilities —— 与真实运行时一致（两版都不许拿别的东西顶替）。 */
const UNITS = [
  { id: 'unit_alpha', name: '阿尔法', status: 'busy', missionId: 'mission_alpha', power: 0, characterId: 'char_alpha', level: 3 },
  { id: 'unit_bravo', name: '布拉沃', status: 'idle', missionId: null, power: 0, characterId: 'char_bravo', level: 2 },
  { id: 'unit_gamma', name: '伽马', status: 'offline', missionId: null, power: 0 },
  { id: 'unit_delta', name: '德尔塔', status: 'error', missionId: null, power: 0 },
];

/** 一份完整的世界状态（wire 形态：selectionGroups 已摊平成数组）。首帧 = 编组列表态（选中 3 个）。 */
const makeState = (unitIds) => ({
  units: UNITS,
  missions: MISSIONS,
  selection: { unitIds, previewUnitIds: [], revision: 1 },
  characters: CHARACTERS,
  notices: [],
  links: [],
  messages: [],
  detectedAgents: [],
  tasks: TASKS,
  selectionGroups: [],
  sessions: [],
  activeInstanceId: 'wsp_sandbox',
  currentScreen: 'main',
  directorEnabled: false,
  infoLayer: 'L1',
  layerBase: 'L1',
  projectInstances: [
    {
      instanceId: 'wsp_sandbox',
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
});

/** 首帧选择集：1 个关联角色且忙碌 + 1 个关联角色且空闲 + 1 个未关联角色（状态各不同）。 */
const INITIAL_SELECTION = ['unit_alpha', 'unit_bravo', 'unit_gamma'];

/**
 * core 选择状态机的最小等价实现（src/core/unit/selection.ts 的 set / toggle 两条分支）。
 * 选择集**按连接**持有：每次取证新开一条连接都从同一首帧开始 —— 基线与候选的交互路径逐字相同。
 */
function createSelection() {
  let selected = [...INITIAL_SELECTION];
  let revision = 1;
  return {
    state: () => makeState(selected),
    revision: () => revision,
    apply(command) {
      if (command.mode === 'set') {
        selected = [...command.unitIds];
      } else {
        // toggle 逐个生效：命中则移出，未命中则加入（顺序保持，新加入的排在末尾）
        const next = [...selected];
        for (const id of command.unitIds) {
          const index = next.indexOf(id);
          if (index >= 0) next.splice(index, 1);
          else next.push(id);
        }
        selected = next;
      }
      revision += 1;
    },
  };
}

const wss = new WebSocketServer({ noServer: true });
wss.on('connection', (ws) => {
  const selection = createSelection();
  ws.send(JSON.stringify({ type: 'snapshot', seq: selection.revision(), state: selection.state() }));
  ws.on('message', (raw) => {
    let message;
    try {
      message = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (message.type === 'hello') {
      ws.send(JSON.stringify({ type: 'snapshot', seq: selection.revision(), state: selection.state() }));
      return;
    }
    if (message.type === 'command.forward') {
      const { commandId, command } = message;
      if (command.type !== 'unit.select') {
        ws.send(JSON.stringify({ type: 'command.ack', commandId, ok: true, seq: selection.revision() }));
        return;
      }
      selection.apply(command);
      ws.send(JSON.stringify({ type: 'command.ack', commandId, ok: true, seq: selection.revision() }));
      ws.send(JSON.stringify({ type: 'snapshot', seq: selection.revision(), state: selection.state() }));
    }
  });
});

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
};

const server = http.createServer((req, res) => {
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
  console.log(`Agent 面板 A/B 夹具：ws://127.0.0.1:${PORT}/ws/world-sync（${UNITS.length} 个单位，首帧选中 ${INITIAL_SELECTION.length} 个）`);
});
