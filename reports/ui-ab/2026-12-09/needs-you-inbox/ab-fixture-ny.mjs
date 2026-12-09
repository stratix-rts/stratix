#!/usr/bin/env node
/**
 * Agent 面板 A/B 夹具 · 派任务表单滚入（mission_1796740696927_17）：照抄
 * reports/ui-ab/agent-panel-s2/ab-fixture.mjs 的同一个 **world-sync 服务端**（WS，协议见
 * src/stratix-gateway/api/websocket/world-sync/protocol.ts）与同一批角色 / 读数，一字不改；只多三条读面：
 *
 *   1. 世界状态改成**全局一份**（S2 是按连接各持一份）：取证时另开一条连接发 `unit.select`，
 *      浏览器那条连接要收到同一份新快照才会切到详情态。
 *   2. `POST /__ab/broadcast`（照抄 reports/ui-ab/session-panel-drawer/ab-fixture.mjs 的写法）：
 *      seq +1 并向全部连接回灌一份快照 —— 算一次**状态广播**（选择集 revision 进 Agent 面板签名 ⇒ 重画）。
 *   3. `GET /api/storage/task-stats`：派任务表单打开时异步取的历史统计（app 层 service 读口，见
 *      src/app/services/persistence/task-service-client.ts）。回一批读数、延迟 STATS_DELAY_MS 毫秒 ——
 *      用来量「统计回来那次重画之后」按钮还在不在视口内。
 *
 * ★ 为什么自带夹具：A/B 的硬前提是**同数据**（UI-AB-REVIEW §2.2）—— 基线与候选两版必须看到
 *   逐字节相同的状态快照。夹具把状态写死在一处，两版各起一个 vite（都指这份夹具）⇒ 数据必然同源。
 *
 * 命令面：unit.select 按 core 选择状态机裁决（set = 覆盖；toggle = 命中移出 / 未命中加入）；
 *   character.contextEnabled.update 改角色档案里的开关位。两条都回 command.ack + 一份新 snapshot
 *   （seq +1，发给全部连接）；其它命令只回 ack、不改状态。
 *
 * 用法：node ab-fixture.mjs <port>
 */
import { createRequire } from 'node:module';
import http from 'node:http';

const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { WebSocketServer } = require('ws');

const PORT = Number(process.argv[2] || 7881);
/** 统计读口延迟（ms）：要落在「表单打开」之后、取证脚本读第一次几何之前不回来。 */
const STATS_DELAY_MS = Number(process.env.STATS_DELAY_MS ?? 600);
/** 固定时刻（epoch ms）—— 两版看到的时间戳必须一样（快照是同一份）。 */
const NOW = 1796700000000;

const BASE_CHARACTERS = [
  { id: 'char_alpha', name: '阿尔法', persona: '严谨的门禁守门人', level: 3, experience: 120, contextEnabled: true, agentKind: 'claude-code' },
  { id: 'char_bravo', name: '布拉沃', persona: '稳扎稳打的交付者', level: 2, experience: 60, contextEnabled: true, agentKind: 'claude-code' },
];
/**
 * 加档（可选）：`EXTRA_CHARACTERS=N` 再追加 N 个带 agentKind 的在档角色（没有单位）—— 候选人卡片按在档角色数长，
 * 用来看「角色多到表单比左栏还高」时按钮还够不够得着（缺省 0 = 与 S2 同一批角色）。
 */
const EXTRA = Number(process.env.EXTRA_CHARACTERS ?? 0);
const CHARACTERS = [
  ...BASE_CHARACTERS,
  ...Array.from({ length: EXTRA }, (_, index) => ({
    id: `char_extra_${index + 1}`,
    name: `加档${index + 1}`,
    persona: '加档角色',
    level: 1,
    experience: 0,
    contextEnabled: true,
    agentKind: 'claude-code',
  })),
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

/**
 * 历史任务统计（character_tasks 表聚合行的 wire 形态：characterId × status 的条数与组均耗时）。
 * 两个角色都有成败两组 ⇒ 候选人卡片从「暂无历史」换成成功率 / 平均耗时读数。
 */
const STAT_ROWS = [
  { characterId: 'char_alpha', status: 'completed', count: 12, avgDurationMs: 1_260_000 },
  { characterId: 'char_alpha', status: 'failed', count: 5, avgDurationMs: 2_400_000 },
  { characterId: 'char_bravo', status: 'completed', count: 7, avgDurationMs: 930_000 },
  { characterId: 'char_bravo', status: 'failed', count: 2, avgDurationMs: 1_100_000 },
];

/** 首帧选择集（S2 同款）：1 个关联角色且忙碌 + 1 个关联角色且空闲 + 1 个未关联角色。 */
const INITIAL_SELECTION = ['unit_alpha', 'unit_bravo', 'unit_gamma'];

/** 一份完整的世界状态（wire 形态：selectionGroups 已摊平成数组）。revision = seq。 */
let selected = [...INITIAL_SELECTION];
let characters = CHARACTERS.map((character) => ({ ...character }));
let seq = 1;
const makeState = () => ({
  units: UNITS,
  missions: MISSIONS,
  selection: { unitIds: selected, previewUnitIds: [], revision: seq },
  characters,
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

const wss = new WebSocketServer({ noServer: true });
/** 向全部连接回灌一份快照（发完的条数一并返回）。 */
function broadcast() {
  const frame = JSON.stringify({ type: 'snapshot', seq, state: makeState() });
  let receivers = 0;
  for (const client of wss.clients) {
    if (client.readyState === 1) {
      client.send(frame);
      receivers += 1;
    }
  }
  return receivers;
}

/** 返回 true = 状态变了（seq +1、要回新快照）；false = 不认识的命令（只回 ack）。 */
function apply(command) {
  if (command.type === 'unit.select') {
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
  } else if (command.type === 'character.contextEnabled.update') {
    characters = characters.map((character) =>
      character.id === command.characterId ? { ...character, contextEnabled: command.enabled } : character
    );
  } else {
    return false;
  }
  seq += 1;
  return true;
}

wss.on('connection', (ws) => {
  ws.send(JSON.stringify({ type: 'snapshot', seq, state: makeState() }));
  ws.on('message', (raw) => {
    let message;
    try {
      message = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (message.type === 'hello') {
      ws.send(JSON.stringify({ type: 'snapshot', seq, state: makeState() }));
      return;
    }
    if (message.type === 'command.forward') {
      const { commandId, command } = message;
      const changed = apply(command);
      ws.send(JSON.stringify({ type: 'command.ack', commandId, ok: true, seq }));
      if (changed) broadcast();
    }
  });
});

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
};


// ===== 收件箱固定数据（S3b-2 A/B）：与真实读口同一形状 =====
let needsYouMode = 'ready';
const NY_SECOND = 1000, NY_MINUTE = 60 * NY_SECOND, NY_HOUR = 60 * NY_MINUTE;
function needsYouPayload() {
  const now = Date.now();
  const avail = { status: 'available' };
  if (needsYouMode === 'empty' || needsYouMode === 'degraded') {
    return {
      items: [], counts: { task_approval: 0, mission_confirm: 0, requirement_gate: 0, eval_loop: 0, atlas_block: 0 },
      oldestWaitingMs: null, generatedAt: now,
      sources: { world_state: avail, requirement_gates: needsYouMode === 'degraded' ? { status: 'unavailable', reason: '自循环账本第 3 行不是合法 JSON' } : avail, eval_loops: avail, atlas_segments: { status: 'not_available', reason: 'Atlas 段没有列出端口' } },
    };
  }
  const item = (kind, id, blockedKind, title, since, detail, tool, args, extra = {}) => ({
    id: `${kind}:${id}`, kind, blockedKind, title, since, waitingMs: since === null ? null : now - since, ageUnknown: since === null,
    action: { tool, args }, detail, ...extra,
  });
  const items = [
    item('mission_confirm', 'mission_demo_01', 'decision', '登录页补「记住我」并写用例', now - 26 * NY_HOUR, '被依赖挡住：会话抽屉收尾', 'stratix_mission_confirm', { mission_id: 'mission_demo_01' }, { missionId: 'mission_demo_01' }),
    item('requirement_gate', 'mission_demo_02:requirement-clarify', 'question', '把任务看板改成按角色分组', now - 3 * NY_HOUR - 12 * NY_MINUTE, '需求澄清门等回答：2 个问题待答：分组后已完成放哪？、异常阻断要不要单独一列？', 'stratix_mission_status', { mission_id: 'mission_demo_02' }, { missionId: 'mission_demo_02' }),
    item('eval_loop', 'loop_demo_01', 'decision', '评估-优化自循环（任务 task_demo_01）', now - 47 * NY_MINUTE, '自循环等活跃副驾确认（needs_driver）：两轮验证都过了，等你决定合不合', 'stratix_driver_claim', { instance_id: 'wsp_sandbox' }),
    item('mission_confirm', 'mission_demo_03', 'decision', '给 world-sync 端点补一条断线重连的 e2e', now - 6 * NY_MINUTE, '待确认开工：确认或拒绝走 stratix_mission_confirm', 'stratix_mission_confirm', { mission_id: 'mission_demo_03' }, { missionId: 'mission_demo_03' }),
    item('task_approval', 'task_demo_02', 'approval', '重构 needs-you-summary 的排序比较器（task_demo_02）', null, '计划待批准：批准走 task.approve，驳回走 task.reject', 'task.approve', { task_id: 'task_demo_02' }, { characterId: 'character_demo_02', taskId: 'task_demo_02' }),
    item('task_approval', 'task_demo_03', 'approval', '给 /api/needs-you 补一条 503 的用例（task_demo_03）', null, '计划待批准：批准走 task.approve，驳回走 task.reject', 'task.approve', { task_id: 'task_demo_03' }, { characterId: 'character_demo_01', taskId: 'task_demo_03' }),
  ];
  return {
    items, counts: { task_approval: 2, mission_confirm: 76, requirement_gate: 1, eval_loop: 1, atlas_block: 0 },
    oldestWaitingMs: now - (now - 46 * NY_HOUR), generatedAt: now,
    sources: { world_state: avail, requirement_gates: avail, eval_loops: avail, atlas_segments: { status: 'not_available', reason: 'Atlas 段没有列出端口（AtlasMcpHost 只有按 requestId 的 dispatchStatus），本路恒为空，不表示没有被挡的段' } },
  };
}

const server = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS);
    res.end();
    return;
  }
  const { pathname } = new URL(req.url, `http://127.0.0.1:${PORT}`);
  if (pathname === '/api/storage/task-stats' && req.method === 'GET') {
    // 延迟回：统计在表单打开之后才到 —— 「统计回来那次重画」是一个独立的可量阶段。
    setTimeout(() => {
      res.writeHead(200, { 'content-type': 'application/json', ...CORS });
      res.end(JSON.stringify({ success: true, data: { rows: STAT_ROWS } }));
    }, STATS_DELAY_MS);
    return;
  }
  if (pathname === '/__ab/broadcast' && req.method === 'POST') {
    req.resume();
    // seq +1 ⇒ selection.revision 变 ⇒ Agent 面板签名变 ⇒ 面板因**状态广播**重画（不是用户动作）。
    seq += 1;
    res.writeHead(200, { 'content-type': 'application/json', ...CORS });
    res.end(JSON.stringify({ ok: true, seq, receivers: broadcast() }));
    return;
  }
  // 收件箱读口（S3b-2 A/B）：/api/needs-you 回一份固定的收件箱；POST /__ab/needs-you 可整体换掉（body = { mode: 'ready' | 'empty' | 'degraded' | 'error' }）。
  if (pathname === '/api/needs-you' && req.method === 'GET') {
    if (needsYouMode === 'error') {
      res.writeHead(503, { 'content-type': 'application/json', ...CORS });
      res.end(JSON.stringify({ success: false, error: 'needs-you host not attached', code: 'unavailable' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json', ...CORS });
    res.end(JSON.stringify({ success: true, data: needsYouPayload() }));
    return;
  }
  if (pathname === '/__ab/needs-you' && req.method === 'POST') {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      try { const body = JSON.parse(raw || '{}'); if (['ready', 'empty', 'degraded', 'error'].includes(body.mode)) needsYouMode = body.mode; } catch { /* 保持原样 */ }
      res.writeHead(200, { 'content-type': 'application/json', ...CORS });
      res.end(JSON.stringify({ ok: true, mode: needsYouMode }));
    });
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
  console.log(`Agent 面板 A/B 夹具（派任务表单滚入）：ws://127.0.0.1:${PORT}/ws/world-sync（${UNITS.length} 个单位，${CHARACTERS.length} 个在档角色，首帧选中 ${INITIAL_SELECTION.length} 个）`);
});
