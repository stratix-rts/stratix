/**
 * A/B 取证页（mission_1797448002675_3 · 任务看板筛选 chips）。
 *
 * 口径：**只换代码版本** —— 同一份夹具（同一批任务信封、同一份世界状态快照）、
 *   同一视口（1440×900）、同一交互路径；「前」= HEAD 的 task-board.ts 副本
 *   （reports/ui-ab/2026-12-17-board-filter/baseline/task-board.ts，只改 import 路径），
 *   「后」= 仓内当前实现（多了筛选条）。
 *
 * why 用动态 import：两份 task-board 注册的是**同一个自定义元素名**（strat-task-board）——
 *   同一页面里只能有一份，所以按 variant 二选一加载。
 *
 * 夹具覆盖的难搞场景（UI-AB-REVIEW §3 红线）：
 *   · 长文本：一张已完成的卡标题极长；
 *   · 大数据量：14 条任务、3 个项目、3 个 Agent；
 *   · 空态：切到「Beta 工作区 × 已完成」必然筛空（Beta 里没有已完成的卡）。
 *
 * 数据说明：看板读口与世界状态都是**假数据**（取证页不连后端）—— 两版用**同一份**夹具，
 *   差异只来自代码版本。
 */

import { createMission } from '@stratix-rts/task-engine';

import { installLayerTokens } from '/src/hud/theme/layer-tokens';

type Variant = 'before' | 'after';

const params = new URLSearchParams(globalThis.location.search);
const variant = (params.get('variant') === 'before' ? 'before' : 'after') as Variant;

installLayerTokens(document);

/* ── 夹具：任务信封（两版同源） ───────────────────────────────────────────── */

interface FixtureSpec {
  readonly taskId: string;
  readonly status: 'queued' | 'running' | 'awaiting_approval' | 'completed' | 'failed';
  readonly characterId: string;
  readonly instanceId: string | null;
  readonly title: string;
  readonly passed: number;
  readonly failed: number;
}

const FIXTURE: readonly FixtureSpec[] = [
  { taskId: 't_running_neo_alpha', status: 'running', characterId: 'ch_neo', instanceId: 'wsp_alpha', title: '任务看板筛选 chips · 三维投影', passed: 12, failed: 0 },
  { taskId: 't_running_pick_beta', status: 'running', characterId: 'ch_pick', instanceId: 'wsp_beta', title: '泳道视图的依赖箭头', passed: 8, failed: 0 },
  { taskId: 't_queued_neo_beta', status: 'queued', characterId: 'ch_neo', instanceId: 'wsp_beta', title: '待完成 · Beta 副本', passed: 0, failed: 0 },
  { taskId: 't_queued_heng_alpha', status: 'queued', characterId: 'ch_heng', instanceId: 'wsp_alpha', title: '待完成 · 衡宇的活', passed: 0, failed: 0 },
  {
    taskId: 't_done_neo_alpha',
    status: 'completed',
    characterId: 'ch_neo',
    instanceId: 'wsp_alpha',
    title: '已完成 · 这一条标题故意写得很长很长很长很长很长很长很长很长，用来测长文本会不会把紧凑行撑破或者把计数挤掉',
    passed: 236,
    failed: 0,
  },
  { taskId: 't_done_pick_alpha', status: 'completed', characterId: 'ch_pick', instanceId: 'wsp_alpha', title: '已完成 · 拾薪的活', passed: 41, failed: 0 },
  { taskId: 't_failed_heng_beta', status: 'failed', characterId: 'ch_heng', instanceId: 'wsp_beta', title: '异常阻断 · 验证失败', passed: 0, failed: 3 },
  { taskId: 't_failed_neo_none', status: 'failed', characterId: 'ch_neo', instanceId: null, title: '异常阻断 · 没有副本归属', passed: 0, failed: 1 },
  { taskId: 't_queued_pick_alpha', status: 'queued', characterId: 'ch_pick', instanceId: 'wsp_alpha', title: '待完成 · 拾薪排队中', passed: 0, failed: 0 },
  { taskId: 't_queued_heng_beta', status: 'queued', characterId: 'ch_heng', instanceId: 'wsp_beta', title: '待完成 · 衡宇排队中', passed: 0, failed: 0 },
  { taskId: 't_running_neo_beta', status: 'running', characterId: 'ch_neo', instanceId: 'wsp_beta', title: '进行中 · 第二条 Beta', passed: 5, failed: 0 },
  { taskId: 't_await_heng_alpha', status: 'awaiting_approval', characterId: 'ch_heng', instanceId: 'wsp_alpha', title: '待审批 · 副驾确认合并', passed: 9, failed: 0 },
  { taskId: 't_done_heng_alpha', status: 'completed', characterId: 'ch_heng', instanceId: 'wsp_alpha', title: '已完成 · 衡宇的活', passed: 17, failed: 0 },
  { taskId: 't_done_pick_beta', status: 'completed', characterId: 'ch_pick', instanceId: 'wsp_beta', title: '已完成 · 拾薪在 Beta 的活', passed: 3, failed: 0 },
];

function envelope(spec: FixtureSpec): Record<string, unknown> {
  const failed = spec.failed > 0;
  return {
    taskId: spec.taskId,
    characterId: spec.characterId,
    instanceId: spec.instanceId,
    driver: 'ui-test',
    status: spec.status,
    failureCode: failed ? 'verification_failed' : null,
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
      passed: spec.passed,
      failed: spec.failed,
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
    goalPrompt: `## 目标：${spec.title}\n正文另起一行（取证页的长文本场景）。`,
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
  missions: Array.from({ length: 3 }, (_, index) => createMission({
    id: `ms_${index + 1}`,
    title: `待办编组任务 · 第 ${index + 1} 条（不属于本次筛选范围）`,
    unitIds: ['u-neo'],
    instanceId: 'wsp_alpha',
    createdAt: 1755000000000 + index,
  })),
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
    prompt: `## 目标：${spec.title}\n（取证夹具：需求全文不在正面铺开）`,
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
  ? await import('/reports/ui-ab/2026-12-17-board-filter/baseline/task-board.ts')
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

/** 两版都把四列展开（同一交互路径：不然只有「进行中」列是开的，比的就不是筛选而是折叠态）。 */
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
    ? '基线：看板头栏下没有任何筛选条 —— 14 条任务只能全看，没有按项目 / Agent / 状态筛选这回事。'
    : '候选：头栏下多了筛选条（项目 / Agent / 状态三维 chips）；点 chip 即时筛、维度间取交集、清空可回全量。';
}

/** 给取证脚本的稳定钩子。 */
(globalThis as unknown as { __abReady?: boolean }).__abReady = true;
(globalThis as unknown as { __abVariant?: Variant }).__abVariant = variant;
