/**
 * mission_1797448002675_3 M1：任务看板筛选 chips（项目 / Agent / 状态三维）验收。
 *
 * 口径（与 SPEC 一致）：
 *   · 纯前端投影 —— 筛选不改数据源（信封、model、读口都不动），不发任何写命令；
 *   · 组合筛选取交集 —— 维度内多选是并集，维度之间是交集；
 *   · 清空恢复全量；
 *   · 空结果给诚实空态文案（说清被筛掉多少条，不谎称有任务）。
 *
 * @jest-environment jsdom
 */

import type { HudCommand, WorldState } from '../../core/types';
import type { TaskResultEnvelope } from '../../app/services/task-result';
import { TASK_BOARD_COLUMN_TITLES, resolveTaskBoardFilter } from '../panels/task-board-catalog';
import {
  mountTaskBoard,
  TASK_BOARD_TAG,
  type StratTaskBoardElement,
  type TaskBoardDeps,
} from '../panels/task-board';
import type { TaskBoardReadPort } from '../panels/task-board-catalog';

function envelope(
  taskId: string,
  status: TaskResultEnvelope['status'],
  patch: Partial<TaskResultEnvelope> = {},
): TaskResultEnvelope {
  return {
    taskId,
    characterId: 'ch_neo',
    instanceId: 'wsp_alpha',
    driver: 'ui-test',
    status,
    failureCode: status === 'failed' ? 'task_failed' : null,
    workspace: {
      path: `/tmp/${taskId}`,
      branch: `stratix/${taskId}`,
      baseCommit: 'a'.repeat(40),
      headCommit: null,
      wipCommit: null,
    },
    changes: { files: [], untracked: [] },
    verification: {
      command: 'npm test', exitCode: 0, passed: 1, failed: 0, skipped: null, logPath: null,
    },
    artifacts: {
      reportPath: `/tmp/${taskId}/report.md`,
      rescueDir: `/tmp/${taskId}/rescue`,
      diffPath: `/tmp/${taskId}/workspace.diff`,
      sessionLogPath: `/tmp/${taskId}/session.log`,
    },
    dependsOn: [],
    blockedBy: null,
    segments: [],
    ...patch,
  };
}

/** 两个角色、两个项目副本、两个项目 —— 三维筛选各有两个取值可切。 */
function stateWith(results: readonly TaskResultEnvelope[]): WorldState {
  return {
    units: [],
    missions: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [
      { id: 'ch_neo', name: '织云', persona: '', level: 1, experience: 0 },
      { id: 'ch_pick', name: '拾薪', persona: '', level: 1, experience: 0 },
    ],
    notices: [], links: [], messages: [],
    tasks: results.map((result) => ({
      id: result.taskId,
      characterId: result.characterId,
      prompt: `目标 ${result.taskId}`,
      status: result.status,
      createdAt: 1,
      startedAt: null,
      endedAt: null,
      output: '',
      instanceId: result.instanceId,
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
  };
}

interface Harness {
  readonly panel: StratTaskBoardElement;
  readonly commands: HudCommand[];
  readonly listCalls: number;
  unmount(): void;
}

async function mountHarness(results: readonly TaskResultEnvelope[]): Promise<Harness> {
  const commands: HudCommand[] = [];
  let listCalls = 0;
  const port: TaskBoardReadPort = {
    list: jest.fn(async (view: 'active' | 'done' | 'failed') => {
      listCalls += 1;
      const tasks = results.filter((result) => view === 'active'
        ? ['queued', 'running', 'awaiting_approval'].includes(result.status)
        : view === 'done' ? result.status === 'completed' : ['failed', 'cancelled'].includes(result.status));
      return { tasks, nextCursor: null };
    }),
    get: jest.fn(async (taskId: string) => {
      const result = results.find((item) => item.taskId === taskId);
      if (!result) throw new Error('not found');
      return result;
    }),
    readOutput: jest.fn(async () => 'RAW'),
  };
  const deps: TaskBoardDeps = {
    port,
    dispatch: (command) => { commands.push(command); },
    subscribe: (handler) => {
      handler(stateWith(results));
      return () => undefined;
    },
  };
  const host = document.createElement('div');
  document.body.appendChild(host);
  const unmount = mountTaskBoard(deps, host);
  const panel = host.querySelector(TASK_BOARD_TAG) as StratTaskBoardElement;
  await panel.refresh();
  return {
    panel, commands,
    get listCalls(): number { return listCalls; },
    unmount: () => { unmount(); host.remove(); },
  };
}

/** 看板 DOM 里当前画出来的任务 id（按列顺序）。 */
function visibleTaskIds(panel: StratTaskBoardElement): string[] {
  return Array.from(panel.shadowRoot?.querySelectorAll<HTMLElement>('[data-task-card]') ?? [])
    .map((node) => node.getAttribute('data-task-card') ?? '');
}

/** 点一枚 chip（维度 + 取值）。 */
function clickChip(panel: StratTaskBoardElement, dimension: string, value: string): void {
  const chip = panel.shadowRoot?.querySelector<HTMLElement>(
    `[data-action="filter-chip"][data-dimension="${dimension}"][data-value="${value}"]`,
  );
  if (!chip) throw new Error(`chip 不存在: ${dimension}=${value}`);
  chip.dispatchEvent(new MouseEvent('click', { bubbles: true }));
}

function clickClear(panel: StratTaskBoardElement): void {
  const clear = panel.shadowRoot?.querySelector<HTMLElement>('[data-action="filter-clear"]');
  if (!clear) throw new Error('清空筛选按钮不存在');
  clear.dispatchEvent(new MouseEvent('click', { bubbles: true }));
}

describe('任务看板筛选 chips（项目 / Agent / 状态）', () => {
  let harness: Harness | null = null;
  afterEach(() => { harness?.unmount(); harness = null; });

  const fixture = (): TaskResultEnvelope[] => [
    envelope('neo_alpha_running', 'running', { characterId: 'ch_neo', instanceId: 'wsp_alpha' }),
    envelope('pick_alpha_queued', 'queued', { characterId: 'ch_pick', instanceId: 'wsp_alpha' }),
    envelope('neo_beta_done', 'completed', { characterId: 'ch_neo', instanceId: 'wsp_beta' }),
    envelope('pick_beta_failed', 'failed', { characterId: 'ch_pick', instanceId: 'wsp_beta' }),
  ];

  test('筛选入口挂载：三个维度组齐全，状态维度是固定四列且标题与看板列一致', async () => {
    harness = await mountHarness(fixture());
    const root = harness.panel.shadowRoot!;
    const groups = Array.from(root.querySelectorAll<HTMLElement>('[data-role="filter-group"]'));
    expect(groups.map((group) => group.getAttribute('data-dimension'))).toEqual(['project', 'agent', 'status']);
    // 项目 / Agent 两维的候选只来自真实存在的卡片。
    const projectValues = Array.from(root.querySelectorAll<HTMLElement>('[data-dimension="project"][data-role="filter-chip"]'))
      .map((chip) => chip.getAttribute('data-value'));
    expect(projectValues).toEqual(['Alpha 工作区', 'Beta 工作区']);
    const agentValues = Array.from(root.querySelectorAll<HTMLElement>('[data-dimension="agent"][data-role="filter-chip"]'))
      .map((chip) => chip.getAttribute('data-value'));
    expect(agentValues).toEqual(['拾薪', '织云'].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN')));
    // 状态维度恒是四列，文案与看板列标题逐字一致。
    const statusChips = Array.from(root.querySelectorAll<HTMLElement>('[data-dimension="status"][data-role="filter-chip"]'));
    expect(statusChips.map((chip) => chip.getAttribute('data-value'))).toEqual(['queued', 'running', 'completed', 'failed']);
    expect(statusChips.map((chip) => chip.textContent?.replace(/\d+$/, '').trim()))
      .toEqual(['待完成', '进行中', '已完成', '异常阻断']);
    expect(TASK_BOARD_COLUMN_TITLES.queued).toBe('待完成');
    // 范围说明写在脸上：筛选只作用于角色任务四列，不含待办的编组任务。
    expect(root.querySelector('[data-role="filter-note"]')?.textContent).toContain('不含待办的编组任务');
  });

  test('项目维度单独生效：只留下该项目的卡', async () => {
    harness = await mountHarness(fixture());
    expect(visibleTaskIds(harness.panel).sort()).toEqual(
      ['neo_alpha_running', 'neo_beta_done', 'pick_alpha_queued', 'pick_beta_failed'].sort(),
    );
    clickChip(harness.panel, 'project', 'Beta 工作区');
    expect(visibleTaskIds(harness.panel).sort()).toEqual(['neo_beta_done', 'pick_beta_failed']);
    expect(harness.panel.filter.projects).toEqual(['Beta 工作区']);
  });

  test('Agent 维度单独生效：只留下该角色的卡', async () => {
    harness = await mountHarness(fixture());
    clickChip(harness.panel, 'agent', '拾薪');
    expect(visibleTaskIds(harness.panel).sort()).toEqual(['pick_alpha_queued', 'pick_beta_failed']);
    expect(harness.panel.filter.agents).toEqual(['拾薪']);
  });

  test('状态维度单独生效：只剩那一列的卡', async () => {
    harness = await mountHarness(fixture());
    clickChip(harness.panel, 'status', 'failed');
    expect(visibleTaskIds(harness.panel)).toEqual(['pick_beta_failed']);
    clickChip(harness.panel, 'status', 'completed');
    // 同一维度内多选 = 并集（两张卡分属两列）。
    expect(visibleTaskIds(harness.panel).sort()).toEqual(['neo_beta_done', 'pick_beta_failed']);
    expect(harness.panel.filter.statuses).toEqual(['failed', 'completed']);
  });

  test('组合筛选取交集：项目 × 状态 同时选只留同时满足的卡', async () => {
    harness = await mountHarness(fixture());
    clickChip(harness.panel, 'project', 'Alpha 工作区');
    expect(visibleTaskIds(harness.panel).sort()).toEqual(['neo_alpha_running', 'pick_alpha_queued']);
    clickChip(harness.panel, 'status', 'running');
    expect(visibleTaskIds(harness.panel)).toEqual(['neo_alpha_running']);
    expect(harness.panel.filter.projects).toEqual(['Alpha 工作区']);
    expect(harness.panel.filter.statuses).toEqual(['running']);
  });

  test('清空筛选恢复全量：卡片数、筛选态、计数文案都回到筛选前', async () => {
    harness = await mountHarness(fixture());
    const before = visibleTaskIds(harness.panel).sort();
    const summaryBefore = harness.panel.shadowRoot?.querySelector('[data-role="summary"]')?.textContent;
    clickChip(harness.panel, 'project', 'Beta 工作区');
    clickChip(harness.panel, 'agent', '织云');
    expect(visibleTaskIds(harness.panel)).toEqual(['neo_beta_done']);
    expect(harness.panel.shadowRoot?.querySelector('[data-role="summary"]')?.textContent).toContain('筛选中');
    clickClear(harness.panel);
    expect(visibleTaskIds(harness.panel).sort()).toEqual(before);
    expect(harness.panel.filter.projects).toEqual([]);
    expect(harness.panel.filter.agents).toEqual([]);
    expect(harness.panel.filter.statuses).toEqual([]);
    expect(harness.panel.shadowRoot?.querySelector('[data-role="summary"]')?.textContent).toBe(summaryBefore);
    expect(harness.panel.shadowRoot?.querySelector('[data-role="filter-empty"]')).toBeNull();
  });

  test('空态诚实：说清筛选条件与被筛掉的条数，不谎称有任务', async () => {
    harness = await mountHarness(fixture());
    clickChip(harness.panel, 'project', 'Alpha 工作区');
    clickChip(harness.panel, 'status', 'completed');
    // 交集为空：Alpha 工作区里没有已完成的卡。
    expect(visibleTaskIds(harness.panel)).toEqual([]);
    const empty = harness.panel.shadowRoot?.querySelector('[data-role="filter-empty"]');
    expect(empty).not.toBeNull();
    expect(empty?.textContent).toContain('没有任务符合当前筛选');
    expect(empty?.textContent).toContain('项目=Alpha 工作区');
    expect(empty?.textContent).toContain('状态=已完成');
    // 全量 4 条被筛掉 —— 空态必须说清「是筛选藏起来的」，不能让用户以为任务没了。
    expect(empty?.textContent).toContain('全量 4 条任务');
    // 没有编造卡片：DOM 里一张卡都没有。
    expect(harness.panel.shadowRoot?.querySelectorAll('[data-task-card]')).toHaveLength(0);
  });

  test('纯投影：不改数据源、不派写命令、不再读后端', async () => {
    harness = await mountHarness(fixture());
    const modelBefore = harness.panel.model;
    const resultsBefore = harness.panel.results;
    const listCallsBefore = harness.listCalls;
    clickChip(harness.panel, 'project', 'Beta 工作区');
    // 数据源原样：模型仍是全量（total 不变、列计数不变），信封数组没被动过。
    expect(harness.panel.model.total).toBe(modelBefore.total);
    expect(harness.panel.model.total).toBe(4);
    expect(harness.panel.model.columns.queued.count).toBe(1);
    expect(harness.panel.model.columns.running.count).toBe(1);
    expect(harness.panel.model.columns.completed.count).toBe(1);
    expect(harness.panel.model.columns.failed.count).toBe(1);
    expect(harness.panel.results).toBe(resultsBefore);
    expect(harness.panel.results).toHaveLength(4);
    // 筛选不发任何写命令（它不是状态转移），也不再打读口。
    expect(harness.commands).toEqual([]);
    expect(harness.listCalls).toBe(listCallsBefore);
  });

  test('纯投影函数单测：维度内并集、维度间交集、空筛选原样返回', () => {
    const results = fixture();
    const model = {
      columns: {
        queued: { id: 'queued' as const, title: '待完成', cards: [], history: [], count: 0, defaultOpen: false },
        running: { id: 'running' as const, title: '进行中', cards: [], history: [], count: 0, defaultOpen: true },
        completed: { id: 'completed' as const, title: '已完成', cards: [], history: [], count: 0, defaultOpen: false },
        failed: { id: 'failed' as const, title: '异常阻断', cards: [], history: [], count: 0, defaultOpen: false },
      },
      total: 4,
    };
    const cards = results.map((result) => ({
      result,
      goal: result.taskId,
      reason: null,
      reassignPrompt: null,
      title: result.taskId,
      ownerLabel: '',
      timeLabel: '',
      agentLabel: '',
      projectLabel: '',
      statusLabel: '',
      changesLabel: '',
      verificationLabel: '',
      canCancel: false,
      canReassign: false,
      canApprove: false,
      canEnterWorkspace: false,
      facet: {
        project: result.instanceId === 'wsp_alpha' ? 'Alpha 工作区' : 'Beta 工作区',
        agent: result.characterId === 'ch_neo' ? '织云' : '拾薪',
        status: (result.status === 'completed' ? 'completed'
          : result.status === 'failed' ? 'failed'
            : result.status === 'queued' ? 'queued' : 'running') as 'queued' | 'running' | 'completed' | 'failed',
      },
    }));
    const withCards = {
      ...model,
      columns: {
        ...model.columns,
        running: { ...model.columns.running, cards: cards.slice(0, 1) },
        queued: { ...model.columns.queued, cards: cards.slice(1, 2) },
        completed: { ...model.columns.completed, cards: cards.slice(2, 3) },
        failed: { ...model.columns.failed, cards: cards.slice(3, 4) },
      },
    };
    // 空筛选 = 原样返回同一个模型（不多算一份）。
    expect(resolveTaskBoardFilter(withCards, { projects: [], agents: [], statuses: [] })).toBe(withCards);
    // 项目维度：Alpha ⇒ 两条。
    expect(resolveTaskBoardFilter(withCards, { projects: ['Alpha 工作区'], agents: [], statuses: [] }).total).toBe(2);
    // 维度内并集：两个项目都选 ⇒ 四条。
    expect(resolveTaskBoardFilter(withCards, {
      projects: ['Alpha 工作区', 'Beta 工作区'], agents: [], statuses: [],
    }).total).toBe(4);
    // 维度间交集：Alpha × 已完成 ⇒ 空。
    expect(resolveTaskBoardFilter(withCards, {
      projects: ['Alpha 工作区'], agents: [], statuses: ['completed'],
    }).total).toBe(0);
  });
});
