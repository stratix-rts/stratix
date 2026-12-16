/**
 * A/B 取证页（task_1797450530609_11 · 看板 M1 后半刀一：异常卡恢复动作审计与补齐）。
 *
 * 口径：**只换代码版本** —— 同一份夹具（同一批任务信封、同一份世界状态快照）、
 *   同一视口（1440×900）、同一交互路径；
 *   「前」= HEAD 的 task-board.ts + task-board-catalog.ts 副本（reports/ui-ab/2026-12-17-recovery/baseline/，
 *   只改 import 路径），「后」= 仓内当前实现（多了原因展示与重派入口）。
 *
 * why 用动态 import：两份 task-board 注册的是**同一个自定义元素名**（strat-task-board）——
 *   同一页面里只能有一份，所以按 variant 二选一加载。
 *
 * 夹具覆盖的难搞场景（UI-AB-REVIEW §3 红线）：
 *   · 异常阻断列的三种卡：failed（有失败死因）/ cancelled（后端不给死因）/ blocked（被谁挡住）；
 *   · 降级态：既没有副本现场（instanceId = null）又没有原始指令 ⇒ 恢复动作一个都没有；
 *   · 长文本：一条失败死因写得很长，测原因行会不会把卡面撑破。
 *
 * 数据说明：看板读口与世界状态都是**假数据**（取证页不连后端）—— 两版用**同一份**夹具，
 *   差异只来自代码版本。
 */

import { installLayerTokens } from '/src/hud/theme/layer-tokens';

type Variant = 'before' | 'after';

const params = new URLSearchParams(globalThis.location.search);
const variant = (params.get('variant') === 'before' ? 'before' : 'after') as Variant;

installLayerTokens(document);

/* ── 夹具：任务信封（两版同源） ───────────────────────────────────────────── */

interface FixtureSpec {
  readonly taskId: string;
  readonly status: 'queued' | 'running' | 'awaiting_approval' | 'completed' | 'failed' | 'cancelled';
  readonly characterId: string;
  readonly instanceId: string | null;
  readonly title: string;
  /** 失败死因（信封 reason）：后端只给 failed 投影这一条。 */
  readonly reason?: string;
  /** 需求全文（信封 goalPrompt）：批量视图不带，单条读口才带。 */
  readonly goalPrompt?: string;
  /** 世界状态里的原始指令；空串 = 快照里没有这条任务的指令。 */
  readonly statePrompt?: string;
  readonly blockedBy?: { readonly taskId: string; readonly status: string; readonly summary: string };
}

const FIXTURE: readonly FixtureSpec[] = [
  {
    taskId: 't_running_neo_alpha',
    status: 'running',
    characterId: 'ch_neo',
    instanceId: 'wsp_alpha',
    title: '任务看板 · 异常卡恢复动作补齐',
    statePrompt: '## 目标：任务看板 · 异常卡恢复动作补齐\n（取证夹具）',
  },
  {
    taskId: 't_failed_neo_alpha',
    status: 'failed',
    characterId: 'ch_neo',
    instanceId: 'wsp_alpha',
    title: '异常阻断 · 验证失败',
    reason: '执行超时：120s 无任何输出，这次的死因写得刻意很长很长很长很长，用来测原因行会不会把卡面撑破或者把别的位挤掉',
    goalPrompt: '## 目标：异常阻断 · 验证失败\n这条需求的全文在信封里（单条读口才带）。',
    statePrompt: '## 目标：异常阻断 · 验证失败\n这条需求的全文在信封里（单条读口才带）。',
  },
  {
    taskId: 't_cancelled_pick_beta',
    status: 'cancelled',
    characterId: 'ch_pick',
    instanceId: 'wsp_beta',
    title: '异常阻断 · 被取消',
    goalPrompt: '## 目标：异常阻断 · 被取消\n（cancelled 的后端不投影失败死因）',
    statePrompt: '## 目标：异常阻断 · 被取消\n（cancelled 的后端不投影失败死因）',
  },
  {
    taskId: 't_blocked_heng_alpha',
    status: 'queued',
    characterId: 'ch_heng',
    instanceId: 'wsp_alpha',
    title: '异常阻断 · 被前置挡住',
    goalPrompt: '## 目标：异常阻断 · 被前置挡住\n（重派载荷）',
    statePrompt: '## 目标：异常阻断 · 被前置挡住\n（重派载荷）',
    blockedBy: { taskId: 't_failed_neo_alpha', status: 'failed', summary: '前置失败：写范围越界' },
  },
  {
    taskId: 't_failed_degraded',
    status: 'failed',
    characterId: 'ch_heng',
    instanceId: null,
    title: '异常阻断 · 既没有现场也没有原始指令',
    reason: 'CLI 异常退出：exit 1',
    statePrompt: '',
  },
  {
    taskId: 't_done_pick_alpha',
    status: 'completed',
    characterId: 'ch_pick',
    instanceId: 'wsp_alpha',
    title: '已完成 · 上下文',
    statePrompt: '## 目标：已完成 · 上下文',
  },
];

function envelope(spec: FixtureSpec): Record<string, unknown> {
  const failed = spec.status === 'failed';
  const cancelled = spec.status === 'cancelled';
  return {
    taskId: spec.taskId,
    characterId: spec.characterId,
    instanceId: spec.instanceId,
    driver: 'ui-test',
    status: spec.status,
    failureCode: failed ? 'verification_failed' : cancelled ? 'cancelled' : null,
    reason: spec.reason ?? null,
    workspace: {
      path: `/tmp/stratix/${spec.taskId}`,
      branch: `stratix/${spec.taskId}`,
      baseCommit: 'a'.repeat(40),
      headCommit: spec.status === 'completed' ? 'b'.repeat(40) : null,
      wipCommit: failed ? 'c'.repeat(40) : null,
    },
    changes: { files: [{ path: 'src/hud/panels/task-board.ts', added: 128, removed: 12 }], untracked: [] },
    verification: {
      command: 'npm run -s typecheck && npx jest src/hud',
      exitCode: failed ? 1 : 0,
      passed: failed ? 0 : 12,
      failed: failed ? 3 : 0,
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
    blockedBy: spec.blockedBy ?? null,
    segments: [],
    goalTitle: spec.title,
    goalPrompt: spec.goalPrompt ?? null,
  };
}

const ENVELOPES = FIXTURE.map(envelope);

/* ── 夹具：世界状态（两版同源） ───────────────────────────────────────────── */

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
    prompt: spec.statePrompt ?? '',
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

/** 假看板读口（两版同源：同一批信封，按视图切）。 */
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

const boardModule = variant === 'before'
  ? await import('/reports/ui-ab/2026-12-17-recovery/baseline/task-board.ts')
  : await import('/src/hud/panels/task-board.ts');

const host = document.getElementById('board-host');
if (!host) throw new Error('取证页缺少 #board-host');

boardModule.mountTaskBoard({
  dispatch: () => undefined,
  subscribe: (handler: (state: unknown) => void) => {
    handler(STATE);
    return () => undefined;
  },
  port: boardPort,
} as never, host);

/** 两版都把四列展开（同一交互路径：不然只有「进行中」列是开的，比的就不是异常卡而是折叠态）。 */
function openAllColumns(): void {
  const board = document.querySelector('strat-task-board');
  const root = board?.shadowRoot;
  if (!root) return;
  for (const column of root.querySelectorAll<HTMLDetailsElement>('details.column')) column.open = true;
}
openAllColumns();
globalThis.setTimeout(openAllColumns, 400);

const title = document.getElementById('stage-title');
const note = document.getElementById('stage-note');
if (title) {
  title.textContent = variant === 'before' ? 'A · 基线（HEAD）' : 'B · 候选（当前实现）';
}
if (note) {
  note.textContent = variant === 'before'
    ? '基线：异常阻断列的卡正面只有状态胶囊（机器码），详情里也没有「原因」段；cancelled 卡没有重派入口。'
    : '候选：异常阻断列的卡正面给一行人话原因，详情给「原因」段；cancelled 卡也有重派入口；真的一个恢复动作都没有时如实说明。';
}

/** 给取证脚本的稳定钩子。 */
(globalThis as unknown as { __abReady?: boolean }).__abReady = true;
(globalThis as unknown as { __abVariant?: Variant }).__abVariant = variant;
