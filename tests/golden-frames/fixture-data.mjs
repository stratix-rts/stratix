/**
 * golden frames 的**夹具数据**（拆仓前 UI 视觉基线）。
 *
 * 口径（why 是夹具而不是活实例）：
 *   视觉基线要在**任何机器、任何时刻**采出同一张图 ⇒ 数据必须自带、且时刻固定。
 *   活实例（真 service）做不到这两条：它的任务信封按到达时刻排序、相对时间随钟走。
 *   所以这里给一份**脚本生成的夹具**，但**形状一字不改地照抄真契约**：
 *     · 世界态 = world-sync 的 WorldState 线上形态（wire 形态：编组摊平成数组）；
 *     · 任务信封 = TaskResultEnvelope（src/app/services/task-result.ts 的契约形状）；
 *     · 会话事件 = REST 事件行（session-event-dao 的 PersistedSessionEvent 形状）。
 *   渲染这些数据的**组件全部是生产代码**（HUD 的看板 / 会话面板 / 角色屏），
 *   数据只经**生产读口**（HTTP 客户端 → port → 组件）进来 —— 没有影子组件、没有 mock 组件。
 *
 * 时刻固定：所有时间戳都相对 FIXED_NOW（采集时用 page.clock 把浏览器时钟钉在同一刻），
 *   ⇒ 「3 分钟前」「HH:MM」这类相对时间在每次采集里都是同一个字符串。
 */

/** 夹具的基准时刻（2026-12-17 10:00:00 +08:00）。采集时浏览器时钟钉在这一刻。 */
export const FIXED_NOW = Date.parse('2026-12-17T02:00:00.000Z');

const minute = 60_000;
const hour = 60 * minute;

/** 角色档案（WorldState.characters）。 */
const CHARACTERS = [
  {
    id: 'ch_yanqing',
    name: '砚青',
    persona: '复盘位 · 只读不改，观察机制变更并留证',
    level: 5,
    experience: 990,
    agentKind: 'claude-code',
    skinId: 'default',
    externalSessionId: null,
    appearance: null,
    contextEnabled: true,
  },
  {
    id: 'ch_shixin',
    name: '拾薪',
    persona: '主力实现位 · 派单落地与返修收口',
    level: 7,
    experience: 3120,
    agentKind: 'claude-code',
    skinId: 'default',
    externalSessionId: null,
    appearance: null,
    contextEnabled: true,
  },
  {
    id: 'ch_zhiju',
    name: '执矩',
    persona: '规约位 · 契约与门禁口径的守门人',
    level: 6,
    experience: 2410,
    agentKind: 'claude-code',
    skinId: 'default',
    externalSessionId: null,
    appearance: null,
    contextEnabled: true,
  },
  {
    id: 'ch_guanlan',
    name: '观澜',
    persona: '看板位 · 进度盘点与阻塞定位',
    level: 7,
    experience: 3580,
    agentKind: 'kimi',
    skinId: 'default',
    externalSessionId: null,
    appearance: null,
    contextEnabled: true,
  },
  {
    id: 'ch_heiyu',
    name: '衡宇',
    persona: '外部接入位 · 第三方 CLI 通道',
    level: 3,
    experience: 420,
    agentKind: 'codex',
    skinId: 'default',
    externalSessionId: null,
    appearance: null,
    contextEnabled: false,
  },
];

/** 战场单位（WorldState.units）—— 角色单位带上 characterId / 等级投影。 */
const UNITS = [
  {
    id: 'u_yanqing',
    name: '砚青',
    status: 'idle',
    missionId: null,
    power: 3,
    characterId: 'ch_yanqing',
    skinId: 'default',
    online: true,
    level: 5,
    exp: 990,
    instanceId: 'wsp_alpha',
  },
  {
    id: 'u_shixin',
    name: '拾薪',
    status: 'busy',
    missionId: null,
    power: 5,
    characterId: 'ch_shixin',
    skinId: 'default',
    online: true,
    level: 7,
    exp: 3120,
    instanceId: 'wsp_alpha',
  },
  {
    id: 'u_zhiju',
    name: '执矩',
    status: 'idle',
    missionId: null,
    power: 4,
    characterId: 'ch_zhiju',
    skinId: 'default',
    online: true,
    level: 6,
    exp: 2410,
    instanceId: 'wsp_alpha',
  },
  {
    id: 'u_guanlan',
    name: '观澜',
    status: 'busy',
    missionId: null,
    power: 4,
    characterId: 'ch_guanlan',
    skinId: 'default',
    online: true,
    level: 7,
    exp: 3580,
    instanceId: 'wsp_alpha',
  },
  {
    id: 'u_heiyu',
    name: '衡宇',
    status: 'offline',
    missionId: null,
    power: 2,
    characterId: 'ch_heiyu',
    skinId: null,
    online: false,
    instanceId: 'wsp_alpha',
  },
];

/** 角色任务队列（WorldState.tasks）—— 顶栏「当前任务」与 agent 侧栏读它。 */
const TASKS = [
  {
    id: 'task_1797503812780_14',
    characterId: 'ch_shixin',
    prompt: 'M0-3 golden frames：拆仓前 UI 视觉基线采集与对比',
    status: 'running',
    createdAt: FIXED_NOW - 40 * minute,
    startedAt: FIXED_NOW - 39 * minute,
    endedAt: null,
    output: '',
    instanceId: 'wsp_alpha',
    driver: 'claude-code',
  },
  {
    id: 'task_1797500646940_13',
    characterId: 'ch_guanlan',
    prompt: '车道空闲画像装配接线',
    status: 'completed',
    createdAt: FIXED_NOW - 3 * hour,
    startedAt: FIXED_NOW - 3 * hour + minute,
    endedAt: FIXED_NOW - 3 * hour + 26 * minute,
    output: '装配接线已合并上线（9cdb6560）。',
    instanceId: 'wsp_alpha',
    driver: 'kimi',
  },
  {
    id: 'task_1797502000000_21',
    characterId: 'ch_zhiju',
    prompt: '评审契约字段与调用方是否一致',
    status: 'running',
    createdAt: FIXED_NOW - 18 * minute,
    startedAt: FIXED_NOW - 17 * minute,
    endedAt: null,
    output: '',
    instanceId: 'wsp_alpha',
    driver: 'claude-code',
  },
];

/** 会话摘要（WorldState.sessions）—— 会话面板列表读它。 */
const SESSIONS = [
  {
    id: 'ses_review_001',
    kind: 'task_run',
    title: '评审：M0-3 golden frames 视觉基线',
    participants: ['ch_shixin', 'ch_zhiju'],
    status: 'closed',
    refId: 'task_1797503812780_14',
    createdAt: FIXED_NOW - 35 * minute,
    lastEventAt: FIXED_NOW - 26 * minute,
    closedAt: FIXED_NOW - 26 * minute,
    eventCount: 6,
    instanceId: 'wsp_alpha',
  },
  {
    id: 'ses_chat_yanqing',
    kind: 'character_chat',
    title: '砚青 · 机制变更复盘',
    participants: ['ch_yanqing'],
    status: 'idle',
    createdAt: FIXED_NOW - 2 * hour,
    lastEventAt: FIXED_NOW - 95 * minute,
    closedAt: null,
    eventCount: 4,
    instanceId: 'wsp_alpha',
  },
  {
    id: 'ses_chat_guanlan',
    kind: 'character_chat',
    title: '观澜 · 车道盘点',
    participants: ['ch_guanlan'],
    status: 'active',
    createdAt: FIXED_NOW - 50 * minute,
    lastEventAt: FIXED_NOW - 4 * minute,
    closedAt: null,
    eventCount: 3,
    instanceId: 'wsp_alpha',
  },
];

/** 通知（WorldState.notices）—— 事件轨 / toast 读它。 */
const NOTICES = [
  {
    id: 'ntc_001',
    level: 'info',
    text: '装配接线已合并上线（9cdb6560）',
    createdAt: FIXED_NOW - 12 * minute,
    expiresAt: FIXED_NOW + 48 * minute,
    source: 'core/mission',
  },
  {
    id: 'ntc_002',
    level: 'warn',
    text: '衡宇 的 CLI 进程失联（连续探测失败）',
    createdAt: FIXED_NOW - 8 * minute,
    expiresAt: FIXED_NOW + 52 * minute,
    source: 'core/agent-link',
  },
];

/**
 * 夹具世界态（world-sync 的 wire 形态）。
 *
 * why `selectionGroups: []`：wire 形态里编组是摊平的数组（见 protocol.ts 的 toWireState），
 *   空数组 = 无编组（客户端还原成空 Map）。
 */
export function fixtureWorldState() {
  return {
    units: UNITS,
    missions: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: CHARACTERS,
    notices: NOTICES,
    links: [],
    messages: [],
    tasks: TASKS,
    sessions: SESSIONS,
    selectionGroups: [],
    directorEnabled: false,
    infoLayer: 'L1',
    activeInstanceId: 'wsp_alpha',
    projects: [
      {
        id: 'proj_alpha',
        name: 'Alpha 工作区',
        description: '拆仓前 UI 视觉基线的采集副本',
        formatVersion: 1,
      },
    ],
    projectInstances: [
      {
        instanceId: 'wsp_alpha',
        projectId: 'proj_alpha',
        path: '/tmp/stratix/alpha-workspace',
        title: 'Alpha 工作区',
        lastOpenedAt: FIXED_NOW - 30 * minute,
        pinned: true,
        archived: false,
        status: 'active',
      },
    ],
  };
}

/**
 * 任务结果信封（TaskResultEnvelope 形状）—— 任务看板读它。
 *
 * 三条：一条进行中（跑契约改调用方）、一条已完成、一条被前置挡住（异常阻断列）。
 */
export function fixtureTaskEnvelopes() {
  const base = {
    characterId: 'ch_shixin',
    instanceId: 'wsp_alpha',
    driver: 'claude-code:shixin',
    failureCode: null,
    reason: null,
    changedFileCount: 1,
    allowEmptyDelivery: false,
    timing: {
      queuedAt: FIXED_NOW - 40 * minute,
      startedAt: FIXED_NOW - 39 * minute,
      completedAt: null,
      durationMs: null,
    },
    workspace: {
      path: '/tmp/stratix/golden-frames',
      branch: 'stratix/golden-frames',
      baseCommit: 'a'.repeat(40),
      headCommit: null,
      wipCommit: null,
    },
    changes: { files: [{ path: 'tests/golden-frames/capture.mjs', added: 210, removed: 0 }], untracked: [] },
    verification: {
      command: 'npm run -s typecheck',
      exitCode: null,
      passed: null,
      failed: null,
      skipped: null,
      logPath: null,
    },
    writeScope: null,
    g2: null,
    postMortem: null,
    artifacts: {
      reportPath: '/tmp/stratix/golden-frames/report.md',
      rescueDir: '/tmp/stratix/golden-frames/rescue',
      diffPath: '/tmp/stratix/golden-frames/workspace.diff',
      sessionLogPath: '/tmp/stratix/golden-frames/session.log',
    },
    dependsOn: [],
    blockedBy: null,
    segments: [],
    goalTitle: null,
    createdAt: FIXED_NOW - 40 * minute,
    startedAt: FIXED_NOW - 39 * minute,
    endedAt: null,
  };

  const running = {
    ...base,
    taskId: 'task_1797503812780_14',
    status: 'running',
    goalTitle: 'M0-3 golden frames：拆仓前 UI 视觉基线',
    goalPrompt: 'M0-3 golden frames 视觉基线采集与对比（拆仓前冻结一份 UI 基线）',
    // 多段编排（三段链：采集 → 评审 → 入库）—— 泳道视图的数据源就是信封的 segments。
    // why 要有依赖边：泳道按依赖图的连通分组，「组内至少一条依赖边」才算编排。
    segments: [
      {
        source: 'joint_debug',
        requestId: 'req_golden_frames_01',
        segmentId: 'seg_01',
        instanceId: 'wsp_alpha',
        characterId: 'ch_shixin',
        taskId: 'task_1797503812780_14',
        status: 'running',
        summary: '采集：起 vite dev server，逐屏位截六张图',
        dependsOnTaskId: null,
      },
      {
        source: 'joint_debug',
        requestId: 'req_golden_frames_01',
        segmentId: 'seg_02',
        instanceId: 'wsp_alpha',
        characterId: 'ch_zhiju',
        taskId: 'task_1797502000000_21',
        status: 'running',
        summary: '评审：屏位清单与对比口径校对',
        dependsOnTaskId: 'task_1797503812780_14',
      },
      {
        source: 'joint_debug',
        requestId: 'req_golden_frames_01',
        segmentId: 'seg_03',
        instanceId: 'wsp_alpha',
        characterId: 'ch_guanlan',
        taskId: 'task_1797504000000_40',
        status: 'queued',
        summary: '入库：基线入库并写重跑说明',
        dependsOnTaskId: 'task_1797502000000_21',
      },
    ],
  };

  const reviewing = {
    ...base,
    taskId: 'task_1797502000000_21',
    characterId: 'ch_zhiju',
    driver: 'claude-code:zhiju',
    status: 'running',
    goalTitle: '评审契约字段与调用方是否一致',
    goalPrompt: '评审契约字段与调用方是否一致（拆仓前的口径校对）',
    changedFileCount: 0,
    timing: {
      queuedAt: FIXED_NOW - 18 * minute,
      startedAt: FIXED_NOW - 17 * minute,
      completedAt: null,
      durationMs: null,
    },
  };

  const completed = {
    ...base,
    taskId: 'task_1797500646940_13',
    characterId: 'ch_guanlan',
    driver: 'kimi:guanlan',
    status: 'completed',
    goalTitle: '车道空闲画像装配接线',
    goalPrompt: '把车道空闲画像接到装配接线（合并上线）',
    changedFileCount: 4,
    timing: {
      queuedAt: FIXED_NOW - 3 * hour,
      startedAt: FIXED_NOW - 3 * hour + minute,
      completedAt: FIXED_NOW - 3 * hour + 26 * minute,
      durationMs: 25 * minute,
    },
    endedAt: FIXED_NOW - 3 * hour + 26 * minute,
    workspace: {
      path: '/tmp/stratix/wiring',
      branch: 'stratix/wiring',
      baseCommit: 'b'.repeat(40),
      headCommit: 'c'.repeat(40),
      wipCommit: null,
    },
    verification: {
      command: 'npm run -s typecheck',
      exitCode: 0,
      passed: 12,
      failed: 0,
      skipped: null,
      logPath: '/tmp/stratix/wiring/test.log',
    },
  };

  const blocked = {
    ...base,
    taskId: 'task_1797490000000_9',
    characterId: 'ch_zhiju',
    driver: 'claude-code:zhiju',
    status: 'failed',
    failureCode: 'verification_failed',
    reason: '门禁红：类型检查未通过（契约字段名与调用方不一致）',
    goalTitle: '按契约改调用方',
    goalPrompt: '按新契约改调用方（接口与契约定义已完成）',
    blockedBy: { taskId: 'task_1797480000000_1', reason: '前置任务失败' },
    timing: {
      queuedAt: FIXED_NOW - 5 * hour,
      startedAt: FIXED_NOW - 5 * hour + 2 * minute,
      completedAt: FIXED_NOW - 5 * hour + 9 * minute,
      durationMs: 7 * minute,
    },
    endedAt: FIXED_NOW - 5 * hour + 9 * minute,
  };

  return { running, reviewing, completed, blocked };
}

/**
 * 会话事件（REST 事件行形状）—— 会话面板的历史抽屉读它。
 *
 * `ses_review_001` 是一条**评审**会话：开工 → 步骤 → 发言（评审意见）→ 轮次 → 收尾。
 */
export function fixtureSessionEvents(sessionId) {
  if (sessionId === 'ses_review_001') {
    return [
      {
        sessionId,
        seq: 1,
        type: 'created',
        payload: { title: '评审：M0-3 golden frames 视觉基线' },
        createdAt: FIXED_NOW - 35 * minute,
      },
      {
        sessionId,
        seq: 2,
        type: 'task_started',
        payload: { taskId: 'task_1797503812780_14', summary: '任务 task_1797503812780_14 开始执行' },
        createdAt: FIXED_NOW - 34 * minute,
      },
      {
        sessionId,
        seq: 3,
        type: 'step',
        payload: { summary: '起 vite dev server，采集总览 / 看板 / 角色 / 评审 / 画布五张' },
        createdAt: FIXED_NOW - 30 * minute,
      },
      {
        sessionId,
        seq: 4,
        type: 'message',
        payload: {
          author: '执矩',
          text: '评审意见：屏位清单要写进脚本常量，逐位标注进入方式；对比脚本同输入必须报零差异。',
        },
        createdAt: FIXED_NOW - 29 * minute,
      },
      {
        sessionId,
        seq: 5,
        type: 'round',
        payload: { summary: '一轮对话结束（裁决：按 R2 意见修形后重采）' },
        createdAt: FIXED_NOW - 27 * minute,
      },
      {
        sessionId,
        seq: 6,
        type: 'closed',
        payload: { reason: '裁决通过：基线入库' },
        createdAt: FIXED_NOW - 26 * minute,
      },
    ];
  }

  if (sessionId === 'ses_chat_yanqing') {
    return [
      {
        sessionId,
        seq: 1,
        type: 'created',
        payload: { title: '砚青 · 机制变更复盘' },
        createdAt: FIXED_NOW - 2 * hour,
      },
      {
        sessionId,
        seq: 2,
        type: 'message',
        payload: { author: '砚青', text: '本轮复盘：两条合并、一次事故、三处机制变更。' },
        createdAt: FIXED_NOW - 96 * minute,
      },
      {
        sessionId,
        seq: 3,
        type: 'round',
        payload: { summary: '一轮对话结束' },
        createdAt: FIXED_NOW - 95 * minute,
      },
    ];
  }

  if (sessionId === 'ses_chat_guanlan') {
    return [
      {
        sessionId,
        seq: 1,
        type: 'created',
        payload: { title: '观澜 · 车道盘点' },
        createdAt: FIXED_NOW - 50 * minute,
      },
      {
        sessionId,
        seq: 2,
        type: 'message',
        payload: { author: '观澜', text: '四车道满载，两条 R2 返修中。' },
        createdAt: FIXED_NOW - 10 * minute,
      },
      {
        sessionId,
        seq: 3,
        type: 'round',
        payload: { summary: '一轮对话结束' },
        createdAt: FIXED_NOW - 4 * minute,
      },
    ];
  }

  return [];
}

/** 任务原始输出（看板卡片展开后的审计视图读它）。 */
export function fixtureTaskOutput(taskId) {
  if (taskId === 'task_1797503812780_14') {
    return [
      '· 采集：vite dev server（7831）+ 夹具 service（7833）',
      '· 屏位：总览 / 看板 / 角色 / 评审 / 画布',
      '· 对比：同输入报零差异',
    ].join('\n');
  }
  return null;
}
