/**
 * A/B 取证用的**同一份**任务结果信封夹具（第三刀：基线侧泳道二刀 / 候选侧本单读的是同一个数组对象）。
 *
 * why 用夹具而不是活实例：本机活实例（service 7724）里 202 条任务结果信封**没有一条**
 *   带 segments / dependsOn / blockedBy（实测：GET /api/tasks?view=active|done|failed 全量扫描，
 *   segments=0、dependsOn=0、blockedBy=0）⇒ 泳道在活数据上只能是诚实的空态。
 *   UI-AB-REVIEW §2.2 允许「同一验收脚本生成」数据源 ⇒ 这里用一份脚本生成的夹具，
 *   A / B 两侧读**同一个数组**，数据严格同源。
 *   夹具形状照抄真实信封契约（TaskResultEnvelope），不新增字段、不编造验证结果。
 *
 * 第三刀对夹具的改动（两侧同时生效，如实写明）：
 *   给两段加了**长标题**（其余字段一字未改）—— 第三刀要验的是「列头长名截断 + 逐字全文可取」，
 *   没有长标题就验不到那条纪律。基线侧（泳道二刀）不画列头段名 ⇒ 这处改动对基线**无影响**
 *   （它只影响基线卡面上的段序链文字，基线本来就显示段标题）。
 */

import type { TaskResultEnvelope } from '../../../src/app/services/task-result';
import type { WorldState } from '../../../src/core/types';

function envelope(
  taskId: string,
  status: TaskResultEnvelope['status'],
  patch: Partial<TaskResultEnvelope> = {},
): TaskResultEnvelope {
  return {
    taskId,
    characterId: 'ch_neo',
    instanceId: 'wsp_alpha',
    driver: 'copilot:atlas',
    status,
    failureCode: status === 'failed' ? 'verification_failed' : null,
    reason: null,
    changedFileCount: 1,
    allowEmptyDelivery: false,
    timing: {
      queuedAt: 1797430000000,
      startedAt: 1797430005000,
      completedAt: status === 'completed' || status === 'failed' ? 1797430030000 : null,
      durationMs: status === 'completed' || status === 'failed' ? 25000 : null,
    },
    workspace: {
      path: `/tmp/stratix/${taskId}`,
      branch: `stratix/${taskId}`,
      baseCommit: 'a'.repeat(40),
      headCommit: status === 'completed' ? 'b'.repeat(40) : null,
      wipCommit: status === 'failed' ? 'c'.repeat(40) : null,
    },
    changes: {
      files: [{ path: 'src/app/services/task-result.ts', added: 42, removed: 8 }],
      untracked: [],
    },
    verification: {
      command: 'npm run test',
      exitCode: status === 'failed' ? 1 : 0,
      passed: 12,
      failed: status === 'failed' ? 3 : 0,
      skipped: null,
      logPath: `/tmp/stratix/${taskId}/test.log`,
    },
    writeScope: null,
    g2: null,
    postMortem: null,
    artifacts: {
      reportPath: `/tmp/stratix/${taskId}/report.md`,
      rescueDir: `/tmp/stratix/${taskId}/rescue`,
      diffPath: `/tmp/stratix/${taskId}/workspace.diff`,
      sessionLogPath: `/tmp/stratix/${taskId}/session.log`,
    },
    dependsOn: [],
    blockedBy: null,
    segments: [],
    goalTitle: null,
    createdAt: 1797430000000,
    startedAt: 1797430005000,
    endedAt: status === 'completed' || status === 'failed' ? 1797430030000 : null,
    ...patch,
  };
}

function segment(
  taskId: string,
  status: string,
  summary: string,
  instanceId: string,
  characterId: string,
  dependsOnTaskId: string | null,
): NonNullable<TaskResultEnvelope['segments']>[number] {
  return {
    source: 'joint_debug',
    requestId: 'orch_contract_1',
    segmentId: `seg_${taskId}`,
    instanceId,
    characterId,
    taskId,
    status,
    summary,
    dependsOnTaskId,
  };
}

/** 编排一：跨项目契约联调（三段 ⇒ 三条泳道：B 项目等 A 完成，集成段等 B 自测通过）。 */
const CONTRACT_A = envelope('task_contract_api', 'completed', {
  instanceId: 'wsp_alpha',
  characterId: 'ch_neo',
  goalTitle: '接口与契约定义',
  segments: [segment('task_contract_api', 'completed', '接口与契约定义', 'wsp_alpha', 'ch_neo', null)],
});

const CONTRACT_B = envelope('task_contract_client', 'running', {
  instanceId: 'wsp_beta',
  characterId: 'ch_trinity',
  goalTitle: '按契约改调用方',
  changes: { files: [{ path: 'src/app/services/task-result.ts', added: 18, removed: 2 }], untracked: [] },
  verification: {
    command: 'npm run test', exitCode: null, passed: 5, failed: null, skipped: null, logPath: null,
  },
  segments: [segment(
    'task_contract_client', 'running', '按契约改调用方', 'wsp_beta', 'ch_trinity', 'task_contract_api',
  )],
});

const CONTRACT_C = envelope('task_contract_smoke', 'queued', {
  instanceId: 'wsp_gamma',
  characterId: 'ch_trinity',
  goalTitle: '跨项目冒烟',
  // 长验证命令（第二刀要验的「验证命令长串折叠」）：这一条故意写长。
  // why 不给每段都写长串：夹具要能分辨「普通命令」与「长命令」两种形态。
  verification: {
    command: 'npm run test -- --coverage --reporter=verbose --runInBand src/hud/__tests__',
    exitCode: null, passed: 12, failed: null, skipped: null, logPath: null,
  },
  segments: [segment(
    // 长段名（第三刀）：列头要能截断显示、又能逐字取回全文。
    'task_contract_smoke', 'queued',
    '跨项目冒烟与契约一致性回归验证（含集成工作区全量回归）',
    'wsp_gamma', 'ch_trinity', 'task_contract_client',
  )],
});

/** 编排二：上游失败 ⇒ 下游阻断（阻断必须画在图上）。 */
const CHAIN_A = envelope('task_chain_impl', 'failed', {
  instanceId: 'wsp_alpha',
  characterId: 'ch_neo',
  goalTitle: '依赖修复',
  segments: [segment(
    // 长段名（第三刀）：失败段自己就是返修对象 ⇒ 卡面与列头都要能读全。
    'task_chain_impl', 'failed',
    '依赖修复与跨项目契约一致性回归验证',
    'wsp_alpha', 'ch_neo', null,
  )],
});

const CHAIN_B = envelope('task_chain_follow', 'queued', {
  instanceId: 'wsp_beta',
  characterId: 'ch_trinity',
  goalTitle: '下游返修',
  segments: [segment(
    'task_chain_follow', 'queued', '下游返修', 'wsp_beta', 'ch_trinity', 'task_chain_impl',
  )],
});

/** A / B 两侧共用的同一份信封数组（顺序即服务端「最近活动优先」的顺序）。 */
export const FIXTURE_ENVELOPES: readonly TaskResultEnvelope[] = [
  CONTRACT_A,
  CONTRACT_B,
  CONTRACT_C,
  CHAIN_A,
  CHAIN_B,
];

/** 泳道显示名（角色 / 项目）来自这一份世界状态 —— 与信封同源，不另编名字。 */
export const FIXTURE_STATE: WorldState = {
  units: [
    { id: 'u_neo', characterId: 'ch_neo', name: '拾薪', status: 'busy', missionId: null, power: 1 },
    { id: 'u_trinity', characterId: 'ch_trinity', name: '执矩', status: 'busy', missionId: null, power: 1 },
  ],
  missions: [],
  selection: { unitIds: [], previewUnitIds: [], revision: 0 },
  characters: [
    { id: 'ch_neo', name: '拾薪', persona: '', level: 7, experience: 480 },
    { id: 'ch_trinity', name: '执矩', persona: '', level: 6, experience: 320 },
  ],
  notices: [],
  links: [],
  messages: [],
  tasks: [],
  projects: [
    { id: 'spx_alpha', name: 'long-run-agent', description: '', formatVersion: 1 },
    { id: 'spx_beta', name: 'consume-side', description: '', formatVersion: 1 },
    { id: 'spx_gamma', name: 'integration-zone', description: '', formatVersion: 1 },
  ],
  projectInstances: [
    {
      instanceId: 'wsp_alpha', projectId: 'spx_alpha', path: '/tmp/alpha', title: 'A 项目',
      lastOpenedAt: 1, pinned: false, archived: false, status: 'active',
    },
    {
      instanceId: 'wsp_beta', projectId: 'spx_beta', path: '/tmp/beta', title: 'B 项目',
      lastOpenedAt: 1, pinned: false, archived: false, status: 'active',
    },
    {
      instanceId: 'wsp_gamma', projectId: 'spx_gamma', path: '/tmp/gamma', title: '独立集成工作区',
      lastOpenedAt: 1, pinned: false, archived: false, status: 'active',
    },
  ],
};

/** 夹具读口：列表视图按信封状态分流（active = 未终态，done = 完成，failed = 失败/取消）。 */
export function fixtureList(view: 'active' | 'done' | 'failed'): TaskResultEnvelope[] {
  if (view === 'done') return FIXTURE_ENVELOPES.filter((item) => item.status === 'completed');
  if (view === 'failed') return FIXTURE_ENVELOPES.filter((item) => item.status === 'failed' || item.status === 'cancelled');
  return FIXTURE_ENVELOPES.filter((item) => item.status !== 'completed' && item.status !== 'failed' && item.status !== 'cancelled');
}
