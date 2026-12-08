#!/usr/bin/env node
/**
 * mission_34 S3「Agent 面板 ④ 聚焦」真浏览器取证 · 临时 world-sync 网关（2026-12-08）。
 *
 * what：**真** WorldSyncEndpoint + **真** core runtime + **真** core 总线（本 worktree 源码，tsx 直跑），
 *   core store 用 reports/ui-ab/minimap/ab-fixture.mjs 的同款夹具数据种子（3 个角色 / 3 个在线单位）。
 *   `/api` 一律 404 —— 这轮只看聚焦链路（HUD 命令 → service 侧 core 转发 → 下行 event.push → 场景），
 *   不碰后端读面。
 * why 不直接起完整网关（src/stratix-gateway/index.ts）：空数据目录里没有角色 / 单位，Agent 面板
 *   没有「聚焦」可点；给完整网关的库播种不在本单 30 分钟预算内。差的那一截（HTTP 读面 / 落库）
 *   不在聚焦链路上 —— 父会话合并后会在专用实例上再验一次完整的。
 * 日志：每条**真的**被端点广播出去的 event.push 都打一行 `[event.push]`（白名单外的不会出现）。
 *
 * 用法（在 worktree 根目录）：
 *   npx tsx reports/ui-ab/agent-focus/focus-gateway.mjs <port>
 */
import http from 'node:http';

// why 默认导入再解构：本文件是 .mjs，而 src/ 下的 TS 模块经 tsx 按 CommonJS 转译，
//   具名导入在 ESM 侧静态拿不到（Node 报「does not provide an export named」）。
import bus from '../../../src/core/bus';
import runtimeModule from '../../../src/core/runtime';
import storeModule from '../../../src/core/store';
import endpointModule from '../../../src/stratix-gateway/api/websocket/world-sync/endpoint';
import protocolModule from '../../../src/stratix-gateway/api/websocket/world-sync/protocol';

const { emitCommand, emitWorldEvent, onWorldEvent } = bus;
const { createCoreRuntime } = runtimeModule;
const { createStore } = storeModule;
const { attachWorldSyncEndpoint } = endpointModule;
const { fromWireState } = protocolModule;

const PORT = Number(process.argv[2] || 7791);
const INSTANCE_ID = 'wsp_sandbox';
const NOW = 1796700000000;

/** 与 ab-fixture.mjs 同款：角色 + 单位 + 一个激活的沙盒副本（主屏直接就位）。 */
const CHARACTERS = [
  { id: 'char_alpha', name: '阿尔法', persona: '严谨的门禁守门人', level: 3, experience: 120, skinId: 'crimson', contextEnabled: true },
  { id: 'char_bravo', name: '布拉沃', persona: '稳扎稳打的交付者', level: 2, experience: 60, skinId: 'forest', contextEnabled: true },
  { id: 'char_charlie', name: '查理', persona: '爱较真、爱挑刺的复核者', level: 1, experience: 20, skinId: 'steel', contextEnabled: true },
];
const UNITS = [
  { id: 'unit_alpha', name: '阿尔法', status: 'busy', missionId: null, power: 72, characterId: 'char_alpha', skinId: 'crimson', online: true, instanceId: INSTANCE_ID },
  { id: 'unit_bravo', name: '布拉沃', status: 'idle', missionId: null, power: 55, characterId: 'char_bravo', skinId: 'forest', online: true, instanceId: INSTANCE_ID },
  { id: 'unit_charlie', name: '查理', status: 'error', missionId: null, power: 41, characterId: 'char_charlie', skinId: 'steel', online: true, instanceId: INSTANCE_ID },
];
/** wire 形态的世界态（selectionGroups 已摊平成数组）—— 与 ab-fixture 同一份口径。 */
const STATE = {
  units: UNITS,
  missions: [],
  // Agent 面板只列**已选单位**（行里的「聚焦」按钮跟着行渲染）⇒ 夹具先把三个单位都选上。
  selection: { unitIds: ['unit_alpha', 'unit_bravo', 'unit_charlie'], previewUnitIds: [], revision: 1 },
  characters: CHARACTERS,
  notices: [],
  links: [],
  messages: [],
  detectedAgents: [],
  tasks: [],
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

const store = createStore(fromWireState(STATE));
const stopRuntime = createCoreRuntime({ store }).start();

const server = http.createServer((req, res) => {
  res.writeHead(404, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
  res.end(JSON.stringify({ error: 'focus-gateway: 无后端读面（只验 world-sync 聚焦链路）' }));
});

const endpoint = attachWorldSyncEndpoint(server, {
  store,
  dispatch: emitCommand,
  dispatchEvent: emitWorldEvent,
  subscribeWorldEvents: onWorldEvent,
  logger: (line) => console.log(`[endpoint] ${line}`),
});
// 只记**真的广播出去**的下行事件（pushWorldEvent 返回 true = 已广播）。
const pushWorldEvent = endpoint.pushWorldEvent.bind(endpoint);
endpoint.pushWorldEvent = (event) => {
  const pushed = pushWorldEvent(event);
  if (pushed) console.log(`[event.push] ${JSON.stringify(event)}`);
  return pushed;
};

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[focus-gateway] world-sync ready on ws://127.0.0.1:${PORT}/ws/world-sync`);
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    endpoint.close();
    server.close();
    stopRuntime();
    process.exit(0);
  });
}
