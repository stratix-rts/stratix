/**
 * R4 取证页（task_1798293693153_11 · 看板 M1 R4 收紧）—— 不是 A/B，单版「after」实拍。
 *
 * 口径：夹具真渲染。假读口 + 假世界状态 + world worktree 的当前实现（/src/hud/panels/task-board.ts），
 *   视口 1440×900，看板按真机窄面板摆（360px）。
 * 夹具覆盖本单三件口径：
 *   · 「全部进行中」一键预设：状态档切到进行中列（含待审批），默认仍全量；
 *   · 每档空态实话：待完成栏本就是空档，圈范围筛到零条时说清「空的是哪一栏/被谁圈走」；
 *   · 恢复入口收敛：completed 卡详情不再有现场目录与「查看现场」；failed / awaiting_approval 卡两样都在。
 * 数据说明：取证页不连后端（ui-ab 先例同法）。
 *
 * 落点说明：原计划落主仓 reports/ui/task_1798293693153_11/，但主仓整仓只读挂载（OS 层），
 *   故落会话工作区同构路径，由收尾自动快照归位。
 */

import { installLayerTokens } from '/@fs/home/hotjp/Work/stratix-world/worktrees/r4-board-m1/src/hud/theme/layer-tokens.ts';
import { mountTaskBoard } from '/@fs/home/hotjp/Work/stratix-world/worktrees/r4-board-m1/src/hud/panels/task-board.ts';

installLayerTokens(document);

interface FixtureSpec {
  readonly taskId: string;
  readonly status: 'queued' | 'running' | 'awaiting_approval' | 'completed' | 'failed';
  readonly characterId: string;
  readonly instanceId: string | null;
  readonly title: string;
  readonly reason?: string;
}

const FIXTURE: readonly FixtureSpec[] = [
  { taskId: 't_queued_heng', status: 'queued', characterId: 'ch_heng', instanceId: 'wsp_beta', title: '待完成 · 排队中' },
  { taskId: 't_running_neo_alpha', status: 'running', characterId: 'ch_neo', instanceId: 'wsp_alpha', title: '进行中 · 取证夹具' },
  { taskId: 't_approval_pick', status: 'awaiting_approval', characterId: 'ch_pick', instanceId: 'wsp_alpha', title: 'needs-you · 等审批' },
  { taskId: 't_done_neo', status: 'completed', characterId: 'ch_neo', instanceId: 'wsp_alpha', title: '已完成 · 收尾活' },
  {
    taskId: 't_failed_heng', status: 'failed', characterId: 'ch_heng', instanceId: 'wsp_beta',
    title: '异常阻断 · 验证失败', reason: '验证失败：exit 1（取证夹具）',
  },
];

function envelope(spec: FixtureSpec): Record<string, unknown> {
  const failed = spec.status === 'failed';
  return {
    taskId: spec.taskId,
    characterId: spec.characterId,
    instanceId: spec.instanceId,
    driver: 'ui-test',
    status: spec.status,
    failureCode: failed ? 'verification_failed' : null,
    reason: spec.reason ?? null,
    workspace: {
      path: `/tmp/stratix/${spec.taskId}`,
      branch: `stratix/${spec.taskId}`,
      baseCommit: 'a'.repeat(40),
      headCommit: spec.status === 'completed' ? 'b'.repeat(40) : null,
      wipCommit: null,
    },
    changes: { files: [{ path: 'src/hud/panels/task-board.ts', added: 73, removed: 6 }], untracked: [] },
    verification: {
      command: 'npx jest src/hud/__tests__/task-board-r4.test.ts',
      exitCode: failed ? 1 : 0,
      passed: failed ? 0 : 68,
      failed: failed ? 1 : 0,
      skipped: null,
      logPath: `/tmp/stratix/${spec.taskId}/test.log`,
    },
    artifacts: {
      reportPath: `/tmp/stratix/${spec.taskId}/report.md`,
      rescueDir: `/tmp/stratix/${spec.taskId}/rescue`,
      diffPath: `/tmp/stratix/${spec.taskId}/workspace.diff`,
      sessionLogPath: `/tmp/stratix/${spec.taskId}/session.log`,
    },
    dependsOn: [],
    blockedBy: null,
    segments: [],
    goalTitle: spec.title,
    goalPrompt: `## 目标：${spec.title}\n（取证夹具）`,
  };
}

const ENVELOPES = FIXTURE.map(envelope);

const STATE = {
  units: [
    { id: 'u-neo', characterId: 'ch_neo', name: '织云', status: 'idle', missionId: null, power: 1 },
    { id: 'u-pick', characterId: 'ch_pick', name: '拾薪', status: 'idle', missionId: null, power: 1 },
    { id: 'u-heng', characterId: 'ch_heng', name: '衡宇', status: 'idle', missionId: null, power: 1 },
  ],
  missions: [],
  selection: { unitIds: [], previewUnitIds: [], revision: 0 },
  characters: [
    { id: 'ch_neo', name: '织云', persona: '', level: 4, experience: 740 },
    { id: 'ch_pick', name: '拾薪', persona: '', level: 7, experience: 2100 },
    { id: 'ch_heng', name: '衡宇', persona: '', level: 5, experience: 980 },
  ],
  notices: [], links: [], messages: [],
  tasks: FIXTURE.map((spec) => ({
    id: spec.taskId,
    characterId: spec.characterId,
    prompt: `## 目标：${spec.title}\n（取证夹具）`,
    status: spec.status,
    createdAt: 1755000000000,
    startedAt: null,
    endedAt: null,
    output: '',
    instanceId: spec.instanceId,
  })),
  projects: [
    { id: 'spx_alpha', name: 'Alpha', description: '', formatVersion: 1 },
    { id: 'spx_beta', name: 'Beta', description: '', formatVersion: 1 },
  ],
  projectInstances: [
    {
      instanceId: 'wsp_alpha', projectId: 'spx_alpha', path: '/tmp/alpha', title: 'Alpha 工作区',
      lastOpenedAt: 1, pinned: false, archived: false, status: 'active',
    },
    {
      instanceId: 'wsp_beta', projectId: 'spx_beta', path: '/tmp/beta', title: 'Beta 工作区',
      lastOpenedAt: 1, pinned: false, archived: false, status: 'active',
    },
  ],
  activeInstanceId: 'wsp_alpha',
};

const boardPort = {
  list: async (view: 'active' | 'done' | 'failed') => {
    const tasks = ENVELOPES.filter((item) => view === 'active'
      ? ['queued', 'running', 'awaiting_approval'].includes(item.status as string)
      : view === 'done' ? item.status === 'completed'
        : ['failed', 'cancelled'].includes(item.status as string));
    return { tasks, nextCursor: null };
  },
  get: async (taskId: string) => {
    const found = ENVELOPES.find((item) => item.taskId === taskId);
    if (!found) throw new Error('取证页不取单条信封');
    return found;
  },
  readOutput: async () => 'RAW OUTPUT（取证夹具）',
};

const host = document.getElementById('board-host');
if (!host) throw new Error('取证页缺少 #board-host');

mountTaskBoard({
  dispatch: () => undefined,
  subscribe: (handler: (state: unknown) => void) => {
    handler(STATE);
    return () => undefined;
  },
  port: boardPort,
} as never, host);

/** 四列全展开（同一交互路径）。 */
function openAllColumns(): void {
  const board = document.querySelector('strat-task-board');
  const root = board?.shadowRoot;
  if (!root) return;
  for (const column of root.querySelectorAll<HTMLDetailsElement>('details.column')) column.open = true;
}
openAllColumns();
globalThis.setTimeout(openAllColumns, 400);

document.getElementById('stage-title').textContent = 'R4 · 看板 M1 收紧（当前实现实拍）';
document.getElementById('stage-note').textContent
  = '「全部进行中」一键预设生效后的板面：状态档切到进行中列（待审批卡也算进行中），默认仍是全量。';

(globalThis as unknown as { __r4Ready?: boolean }).__r4Ready = true;
