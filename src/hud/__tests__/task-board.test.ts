/**
 * task_185：四列看板纯投影与交互命令验收。
 * @jest-environment jsdom
 */

import type { CharacterTask, HudCommand, WorldState } from '../../core/types';
import type { TaskResultEnvelope } from '../../app/services/task-result';
import {
  localFileHref,
  RECENT_COMPLETED_LIMIT,
  resolveTaskBoard,
  TASK_BOARD_TITLE_MAX,
  taskBoardChangesLabel,
  taskBoardColumn,
  taskBoardTimeLabel,
  taskBoardTitle,
  taskBoardVerificationLabel,
} from '../panels/task-board-catalog';
import {
  mountTaskBoard,
  TASK_BOARD_TAG,
  type StratTaskBoardElement,
  type TaskBoardDeps,
} from '../panels/task-board';
import type { TaskBoardReadPort } from '../panels/task-board-catalog';
import { applyMissionAction, createMission, shortMissionId, type MissionAction, type MissionView } from '@stratix/task-engine';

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
    failureCode: status === 'failed' ? 'task_failed' : status === 'cancelled' ? 'cancelled' : null,
    workspace: {
      path: `/tmp/${taskId}`,
      branch: `stratix/${taskId}`,
      baseCommit: 'a'.repeat(40),
      headCommit: status === 'completed' ? 'b'.repeat(40) : null,
      wipCommit: status === 'failed' ? 'c'.repeat(40) : null,
    },
    changes: { files: [{ path: 'src/a.ts', added: 12, removed: 3 }], untracked: [] },
    verification: { command: 'npm test', exitCode: status === 'failed' ? 1 : 0, passed: 4, failed: status === 'failed' ? 1 : 0, skipped: null, logPath: `/tmp/${taskId}/test.log` },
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

function evaluation(
  status: 'running' | 'needs_driver' | 'needs_human',
): NonNullable<TaskResultEnvelope['evaluation']> {
  return {
    loopId: 'eval_board', status, currentAttempt: 1, maxAttempts: 3,
    implementerId: 'worker', reviewerId: 'reviewer',
    budget: {
      timeoutMs: 1000, deadlineAt: 2000, maxOutputEvents: 8, usedOutputEvents: 2,
      maxCostUnits: null, usedCostUnits: 0,
    },
    attempts: [{
      attempt: 1, status: status === 'running' ? 'running' : 'rework', startedAt: 1, endedAt: null,
      implementation: { summary: '实施摘要', claimedCompleted: true, usage: { outputEvents: 1 } },
      verification: [{ command: 'npm test', status: 'failed', exitCode: 1, timedOut: false, durationMs: 5, stdout: '', stderr: '1 failed' }],
      diff: null,
      review: {
        reviewerId: 'reviewer', decision: 'rework', effectiveDecision: 'rework', summary: '需返修',
        differences: [{ path: 'src/a.ts', expected: 'fixed', actual: 'broken' }], usage: { outputEvents: 1 },
      },
      failureReason: '真实验证失败：npm test', reworkPrompt: null,
    }],
    humanAction: status === 'needs_human'
      ? { kind: 'intervention', reason: 'max_attempts', summary: '达到轮次上限，转人工' }
      : null,
    instanceId: 'wsp_alpha',
    driverAction: status === 'needs_driver'
      ? { driverId: 'ui-copilot', reason: 'max_attempts', summary: '达到轮次上限，待副驾确认', requestedAt: 2, automatic: false }
      : null,
    confirmations: [],
  };
}

function taskOf(result: TaskResultEnvelope, prompt = `目标 ${result.taskId}`): CharacterTask {
  return {
    id: result.taskId,
    characterId: result.characterId,
    prompt,
    status: result.status,
    createdAt: 1,
    startedAt: null,
    endedAt: null,
    output: '',
    instanceId: result.instanceId,
  };
}

function stateWith(
  results: readonly TaskResultEnvelope[],
  prompts: Readonly<Record<string, string>> = {},
  omitTasks: readonly string[] = [],
): WorldState {
  return {
    units: [{ id: 'u-neo', characterId: 'ch_neo', name: 'Neo', status: 'idle', missionId: null, power: 1 }],
    missions: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [{ id: 'ch_neo', name: 'Neo', persona: '', level: 1, experience: 0 }],
    notices: [], links: [], messages: [],
    tasks: results
      .filter((result) => !omitTasks.includes(result.taskId))
      .map((result) => taskOf(result, prompts[result.taskId] ?? `目标 ${result.taskId}`)),
    projects: [{ id: 'spx_alpha', name: 'Alpha', description: '', formatVersion: 1 }],
    projectInstances: [{
      instanceId: 'wsp_alpha', projectId: 'spx_alpha', path: '/tmp/alpha', title: 'Alpha 工作区',
      lastOpenedAt: 1, pinned: false, archived: false, status: 'active',
    }],
  };
}

describe('任务看板纯投影', () => {
  test('四列覆盖六态与依赖阻断；列内保留批量视图的最近活动顺序', () => {
    const results = [
      envelope('q1', 'queued'),
      envelope('r1', 'running'),
      envelope('a1', 'awaiting_approval'),
      envelope('done', 'completed'),
      envelope('failed', 'failed'),
      envelope('cancelled', 'cancelled'),
      envelope('blocked', 'queued', {
        blockedBy: { taskId: 'failed', status: 'failed', summary: '前置失败' },
      }),
    ];
    const model = resolveTaskBoard(results, stateWith(results));
    expect(model.columns.queued.cards.map((card) => card.result.taskId)).toEqual(['q1']);
    expect(model.columns.running.cards.map((card) => card.result.taskId)).toEqual(['r1', 'a1']);
    expect(model.columns.completed.cards.map((card) => card.result.taskId)).toEqual(['done']);
    expect(model.columns.failed.cards.map((card) => card.result.taskId)).toEqual(['failed', 'cancelled', 'blocked']);
    expect(model.columns.failed.cards[2]?.statusLabel).toBe('依赖阻断');
    expect(taskBoardColumn(results[6]!)).toBe('failed');
    expect(model.columns.running.defaultOpen).toBe(true);
    expect(model.columns.queued.defaultOpen).toBe(false);
  });

  test('六字段只取信封事实；core 仅补目标原文与显示名', () => {
    const result = envelope('task_six', 'completed');
    const model = resolveTaskBoard([result], stateWith([result]));
    const card = model.columns.completed.cards[0]!;
    expect(card.goal).toBe('目标 task_six');
    expect(card.agentLabel).toBe('Neo · ch_neo');
    expect(card.projectLabel).toBe('Alpha 工作区 · wsp_alpha');
    expect(card.statusLabel).toBe('已完成');
    expect(card.changesLabel).toBe('+12/-3');
    expect(card.verificationLabel).toBe('4 passed / 0 failed · exit 0');
    expect(card.result.workspace?.branch).toBe('stratix/task_six');
    expect(card.result.artifacts.reportPath).toBe('/tmp/task_six/report.md');
  });

  test('卡片正面标签只含显示名；需求全文仍原样保留在 goal', () => {
    const result = envelope('task_six', 'completed');
    const card = resolveTaskBoard([result], stateWith([result])).columns.completed.cards[0]!;
    // 正向标签不含任何 ID —— ID 只在详情里出现。
    expect(card.ownerLabel).toBe('Neo · Alpha 工作区');
    expect(card.ownerLabel).not.toContain('ch_neo');
    expect(card.ownerLabel).not.toContain('wsp_alpha');
    // 短标题是机械推导出来的，全文一个字都没改。
    expect(card.title).toBe('目标 task_six');
    expect(card.goal).toBe('目标 task_six');
  });

  test('短标题按渐进披露规则从需求全文推导，不编造', () => {
    expect(TASK_BOARD_TITLE_MAX).toBe(80);
    expect(taskBoardTitle('你是 Stratix worker，执行 task_264（R1）。只允许在当前独立 worktree 工作；禁止 push。'))
      .toBe('你是 Stratix worker，执行 task_264（R1）');
    expect(taskBoardTitle('## 目标：补齐看板单测\n正文另起一行')).toBe('目标：补齐看板单测');
    expect(taskBoardTitle('- 1、先修再测。后续不计')).toBe('先修再测');
    expect(taskBoardTitle('字'.repeat(100))).toBe(`${'字'.repeat(80)}…`);
    expect(taskBoardTitle('')).toBe('');
  });

  test('短标题剥掉行首的方括号全大写机器标记', () => {
    expect(taskBoardTitle('[STRATIX_TEAM_PLAN] 目标：在隔离 worktree 只写 reports/weak-model 目录下的报告。其余不动。'))
      .toBe('目标：在隔离 worktree 只写 reports/weak-model 目录下的报告');
    // 记号可以叠在结构记号后面，循环剥到行首不再是记号为止。
    expect(taskBoardTitle('- [STRATIX_TEAM_PLAN] 目标：补齐看板单测')).toBe('目标：补齐看板单测');
    // 行首是 Markdown 标题时走逐字分支（owner 2026-12-07 拍板口径 A）：只剥行首 #，
    // 不再剥行内/行首记号，方括号大写标签原样保留。
    expect(taskBoardTitle('## [STRATIX_TEAM_PLAN] 目标：补齐看板单测。')).toBe(
      '[STRATIX_TEAM_PLAN] 目标：补齐看板单测。',
    );
    // 不是全大写形态的方括号正文不动（不误伤）。
    expect(taskBoardTitle('[note] 目标：补齐看板单测')).toBe('[note] 目标：补齐看板单测');
  });

  test('信封带目标标题时用它当短标题；信封没有或只有空白才回退推导', () => {
    const titled = envelope('titled', 'completed', { goalTitle: '派单时给的目标标题' });
    const state = stateWith([titled], { titled: '需求全文的首句其实是别的内容。' });
    const card = resolveTaskBoard([titled], state).columns.completed.cards[0]!;
    expect(card.title).toBe('派单时给的目标标题');
    // 需求全文本身一个字都不改。
    expect(card.goal).toBe('需求全文的首句其实是别的内容。');

    const blank = envelope('blank', 'completed', { goalTitle: '   ' });
    const blankCard = resolveTaskBoard([blank], stateWith([blank], { blank: '## 目标：补齐看板单测' }))
      .columns.completed.cards[0]!;
    expect(blankCard.title).toBe('目标：补齐看板单测');

    const nulled = envelope('nulled', 'completed', { goalTitle: null });
    const nulledCard = resolveTaskBoard([nulled], stateWith([nulled], { nulled: '## 目标：补齐看板单测' }))
      .columns.completed.cards[0]!;
    expect(nulledCard.title).toBe('目标：补齐看板单测');
  });

  test('卡片时间优先取信封的起止时间；快照里没有这条任务也不丢时间', () => {
    const at = new Date(2026, 11, 6, 23, 5).getTime();
    const stamped = envelope('stamped', 'completed', { endedAt: at });
    const stampedCard = resolveTaskBoard([stamped], stateWith([stamped], {}, ['stamped']))
      .columns.completed.cards[0]!;
    expect(stampedCard.timeLabel).toBe('2026-12-06 23:05');
    // 信封与快照都没有时间才是「未记录」。
    const bare = envelope('bare_time', 'completed');
    const bareCard = resolveTaskBoard([bare], stateWith([bare], {}, ['bare_time']))
      .columns.completed.cards[0]!;
    expect(bareCard.timeLabel).toBe('未记录');
  });

  test('时间标签取 endedAt ?? startedAt ?? createdAt；快照里没有这条任务就是未记录', () => {
    expect(taskBoardTimeLabel(null)).toBe('未记录');
    expect(taskBoardTimeLabel(new Date(2026, 11, 6, 23, 5).getTime())).toBe('2026-12-06 23:05');
    const result = envelope('timed', 'completed');
    const base = stateWith([result]);
    const at = new Date(2026, 11, 6, 23, 5).getTime();
    const withTask = (patch: Partial<CharacterTask>): WorldState => ({
      ...base,
      tasks: [{ ...base.tasks![0]!, ...patch }],
    });
    expect(resolveTaskBoard([result], withTask({ endedAt: at })).columns.completed.cards[0]?.timeLabel)
      .toBe('2026-12-06 23:05');
    expect(resolveTaskBoard([result], withTask({ startedAt: at })).columns.completed.cards[0]?.timeLabel)
      .toBe('2026-12-06 23:05');
    expect(resolveTaskBoard([result], withTask({ createdAt: at })).columns.completed.cards[0]?.timeLabel)
      .toBe('2026-12-06 23:05');
    expect(resolveTaskBoard([result], null).columns.completed.cards[0]?.timeLabel).toBe('未记录');
  });

  test('没有 core 元数据时目标回退到编排段摘要，再回退 taskId', () => {
    const segment = envelope('orphan', 'queued', {
      segments: [{
        source: 'atlas_dispatch', requestId: 'r', segmentId: 's', instanceId: null,
        characterId: null, taskId: 'orphan', status: 'queued', summary: '信封里的目标', dependsOnTaskId: null,
      }],
    });
    expect(resolveTaskBoard([segment], null).columns.queued.cards[0]?.goal).toBe('信封里的目标');
    expect(resolveTaskBoard([envelope('bare', 'queued')], null).columns.queued.cards[0]?.goal).toBe('bare');
  });

  test('已完成默认 20 条，更早全部进历史且计数不丢', () => {
    const done = Array.from({ length: RECENT_COMPLETED_LIMIT + 3 }, (_, index) => envelope(`done_${index}`, 'completed'));
    const model = resolveTaskBoard(done, null);
    expect(model.columns.completed.cards).toHaveLength(RECENT_COMPLETED_LIMIT);
    expect(model.columns.completed.history.map((card) => card.result.taskId)).toEqual(['done_20', 'done_21', 'done_22']);
    expect(model.columns.completed.count).toBe(RECENT_COMPLETED_LIMIT + 3);
  });

  test('验证无证据才是未运行；有命令但没计数绝不伪报零', () => {
    expect(taskBoardVerificationLabel(envelope('none', 'queued', {
      verification: { command: null, exitCode: null, passed: null, failed: null, skipped: null, logPath: null },
    }))).toBe('未运行');
    expect(taskBoardVerificationLabel(envelope('unknown', 'running', {
      verification: { command: 'custom check', exitCode: 2, passed: null, failed: null, skipped: null, logPath: null },
    }))).toBe('已运行 · 计数未记录 · exit 2');
    expect(taskBoardChangesLabel(envelope('binary', 'completed', {
      changes: { files: [{ path: 'image.png', added: null, removed: null }], untracked: ['new.txt'] },
    }))).toBe('+0/-0 · 1 未跟踪 · 1 项未计行');
  });

  test('本地交付物 URL 逐段转义', () => {
    expect(localFileHref('/tmp/a b/#c?.diff')).toBe('file:///tmp/a%20b/%23c%3F.diff');
  });
});

interface Harness {
  readonly panel: StratTaskBoardElement;
  readonly commands: HudCommand[];
  readonly port: TaskBoardReadPort;
  readonly subscribers: Set<(state: WorldState) => void>;
  unmount(): void;
}

function fakePort(results: readonly TaskResultEnvelope[]): TaskBoardReadPort & {
  get: jest.Mock<Promise<TaskResultEnvelope>, [string]>;
  readOutput: jest.Mock<Promise<string | null>, [string]>;
} {
  return {
    list: jest.fn(async (view: 'active' | 'done' | 'failed', cursor?: string, _limit?: number) => {
      const tasks = results.filter((result) => view === 'active'
        ? ['queued', 'running', 'awaiting_approval'].includes(result.status)
        : view === 'done' ? result.status === 'completed' : ['failed', 'cancelled'].includes(result.status));
      if (view === 'done' && tasks.length > 100) {
        return { tasks: cursor ? tasks.slice(100) : tasks.slice(0, 100), nextCursor: cursor ? null : 'done-page-2' };
      }
      return { tasks, nextCursor: null };
    }),
    get: jest.fn(async (taskId: string) => {
      const result = results.find((item) => item.taskId === taskId);
      if (!result) throw new Error('not found');
      return result;
    }),
    readOutput: jest.fn(async (taskId: string) => `RAW ${taskId}\nTests: 4 passed`),
  };
}

async function mountHarness(
  results: readonly TaskResultEnvelope[],
  prompts: Readonly<Record<string, string>> = {},
  omitTasks: readonly string[] = [],
): Promise<Harness> {
  const commands: HudCommand[] = [];
  const subscribers = new Set<(state: WorldState) => void>();
  const port = fakePort(results);
  const deps: TaskBoardDeps = {
    port,
    dispatch: (command) => { commands.push(command); },
    subscribe: (handler) => {
      subscribers.add(handler);
      handler(stateWith(results, prompts, omitTasks));
      return () => { subscribers.delete(handler); };
    },
  };
  const host = document.createElement('div');
  document.body.appendChild(host);
  const unmount = mountTaskBoard(deps, host);
  const panel = host.querySelector(TASK_BOARD_TAG) as StratTaskBoardElement;
  await panel.refresh();
  return {
    panel, commands, port, subscribers,
    unmount: () => { unmount(); host.remove(); },
  };
}

async function expand(panel: StratTaskBoardElement, taskId: string): Promise<HTMLElement> {
  const card = panel.shadowRoot?.querySelector<HTMLDetailsElement>(`[data-task-card="${taskId}"]`);
  if (!card) throw new Error(`卡片不存在: ${taskId}`);
  card.querySelector('summary')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  for (let attempt = 0; attempt < 30; attempt += 1) {
    await Promise.resolve();
    const current = panel.shadowRoot?.querySelector<HTMLElement>(`[data-task-card="${taskId}"] [data-role="detail"]`);
    if (current) return current;
  }
  throw new Error(`卡片详情未加载: ${taskId}; expanded=${panel.expandedTaskIds.join(',')}; html=${panel.shadowRoot?.innerHTML.slice(-1000)}`);
}

describe('任务看板组件', () => {
  let harness: Harness | null = null;
  afterEach(() => { harness?.unmount(); harness = null; });

  test('真实信封形状渲染四列，进行中默认展开，其余折叠计数', async () => {
    const longPrompt = '目标 q。这是需求全文的第二句，不应铺在卡片正面。';
    const results = [envelope('q', 'queued'), envelope('r', 'running'), envelope('done', 'completed'), envelope('bad', 'failed')];
    harness = await mountHarness(results, { q: longPrompt });
    const root = harness.panel.shadowRoot!;
    expect(root.querySelectorAll('[data-role="column"]')).toHaveLength(4);
    expect(root.querySelector<HTMLDetailsElement>('[data-column="running"]')?.open).toBe(true);
    for (const id of ['queued', 'completed', 'failed']) {
      expect(root.querySelector<HTMLDetailsElement>(`[data-column="${id}"]`)?.open).toBe(false);
    }
    // 全字段卡片正面：六个事实位齐备，但只有短标题，没有需求全文，也没有 ID。
    const front = root.querySelector('[data-task-card="q"] [data-role="card-front"]')!;
    for (const role of ['goal', 'owner', 'status', 'changes', 'verification', 'delivery']) {
      expect(front.querySelector(`[data-role="${role}"]`)).not.toBeNull();
    }
    expect(front.querySelector('[data-role="goal"]')?.textContent).toBe('目标 q');
    expect(front.querySelector('[data-role="goal"]')?.getAttribute('title')).toBe(longPrompt);
    expect(front.textContent).not.toContain('这是需求全文的第二句');
    expect(front.textContent).not.toContain('ch_neo');
    expect(front.textContent).not.toContain('wsp_alpha');
    expect(front.querySelector('[data-role="owner"]')?.textContent).toContain('Neo · Alpha 工作区');
    expect(front.textContent).toContain('+12/-3');
    expect(front.textContent).toContain('4 passed / 0 failed');
    expect(front.querySelectorAll('[draggable="true"]')).toHaveLength(0);
  });

  test('全字段卡片正面：状态独占第一行、标题独占第二行，不再有 card-head 包裹', async () => {
    // 「异常阻断」列的全字段卡片：状态胶囊最长（「已失败 · task_failed」），最容易被挤扁。
    const results = [envelope('bad', 'failed')];
    harness = await mountHarness(results);
    const root = harness.panel.shadowRoot!;
    const front = root.querySelector('[data-task-card="bad"] [data-role="card-front"]')!;
    // 正面的直接子元素按顺序就是六个事实位（状态在前、标题次之）。
    const roles = Array.from(front.children)
      .map((node) => node.getAttribute('data-role'))
      .filter((role): role is string => role !== null);
    expect(roles).toEqual(['status', 'goal', 'owner', 'changes', 'verification', 'delivery']);
    // 标题与状态不再被 card-head 并排包在一起。
    expect(front.querySelector('.card-head')).toBeNull();
    expect(front.children[0]?.getAttribute('data-role')).toBe('status');
    expect(front.children[1]?.getAttribute('data-role')).toBe('goal');
    expect(front.querySelector('[data-role="status"]')?.textContent).toBe('已失败 · task_failed');
    expect(front.querySelector('[data-role="goal"]')?.textContent).toBe('目标 bad');
    expect(front.querySelector('[data-role="goal"]')?.getAttribute('title')).toBe('目标 bad');
  });

  test('「已完成」列默认紧凑行：正面只有状态 / 标题 / 验证 / 时间四个事实位', async () => {
    const results = [envelope('done', 'completed')];
    harness = await mountHarness(results);
    const root = harness.panel.shadowRoot!;
    expect(root.querySelector('[data-task-card="done"]')?.classList.contains('card--row')).toBe(true);
    const front = root.querySelector('[data-task-card="done"] [data-role="card-front"]')!;
    const roles = Array.from(front.querySelectorAll('[data-role]'))
      .map((node) => node.getAttribute('data-role'))
      .sort();
    expect(roles).toEqual(['goal', 'status', 'time', 'verification']);
    expect(front.querySelector('[data-role="status"]')?.textContent).toBe('已完成');
    expect(front.querySelector('[data-role="goal"]')?.textContent).toBe('目标 done');
    expect(front.querySelector('[data-role="verification"]')?.textContent).toBe('4 passed / 0 failed · exit 0');
    expect(front.querySelector('[data-role="time"]')?.textContent).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    expect(front.textContent).not.toContain('ch_neo');
    expect(front.textContent).not.toContain('wsp_alpha');
  });

  test('紧凑行改成两行式：四个事实位不变，验证与时间同属 meta 行，状态 title 给全文', async () => {
    // 状态够长的卡片，验证「title 放全文、正文可截断」这条契约真的生效。
    const results = [envelope('limited', 'completed', { evaluation: evaluation('needs_human') })];
    harness = await mountHarness(results);
    const root = harness.panel.shadowRoot!;
    const front = root.querySelector('[data-task-card="limited"] [data-role="card-front"]')!;
    // 正面仍然只有四个 data-role；row-meta 是没有 data-role 的包裹层。
    const roles = Array.from(front.querySelectorAll('[data-role]'))
      .map((node) => node.getAttribute('data-role'))
      .sort();
    expect(roles).toEqual(['goal', 'status', 'time', 'verification']);
    const status = front.querySelector('[data-role="status"]')!;
    expect(status.textContent).toBe('待人工 · 已达轮次上限（无活跃副驾）');
    expect(status.getAttribute('title')).toBe('待人工 · 已达轮次上限（无活跃副驾）');
    const verification = front.querySelector('[data-role="verification"]')!;
    const time = front.querySelector('[data-role="time"]')!;
    expect(verification.parentElement).toBe(time.parentElement);
    expect(verification.parentElement?.classList.contains('row-meta')).toBe(true);
    expect(verification.getAttribute('title')).toBe('4 passed / 0 failed · exit 0');
    expect(front.querySelector('[data-role="goal"]')?.getAttribute('title')).toBe('目标 limited');
  });

  test('样式合同：收缩链写死、紧凑行两行式，不再留单行 flex 残留', async () => {
    harness = await mountHarness([envelope('done', 'completed')]);
    const css = harness.panel.shadowRoot!.querySelector('style')?.textContent ?? '';
    // 收缩链：grid 轨道可收缩、卡片可收缩、卡片正面单列可收缩。
    expect(css).toContain('grid-template-columns: minmax(0, 1fr); gap: var(--srf-spacing-xs); padding: var(--srf-spacing-xs);');
    expect(css).toContain('min-width: 0; max-width: 100%;');
    expect(css).toContain('grid-template-areas: "status goal" "meta meta";');
    // 紧凑行的状态胶囊上限放宽到 8em（不再是 6em，评估状态「副驾已确认合并」不再被截断）。
    expect(css).toContain('max-width: 8em; overflow: hidden; text-overflow: ellipsis;');
    // 全字段卡片的状态胶囊独占一行：可换行、不横向溢出。
    expect(css).toContain('justify-self: start; max-width: 100%; white-space: normal; overflow-wrap: anywhere;');
    expect(css).toContain('.card > summary > .status { justify-self: start; max-width: 100%; white-space: normal; overflow-wrap: anywhere; }');
    // Diff 列表的行数（+100 / -0）不拆行。
    expect(css).toContain('flex: none; white-space: nowrap;');
    expect(css).toContain('.files li > span { flex: none; white-space: nowrap; }');
    // R1/R2 的 card-head 包裹已删干净，不允许两套并存。
    expect(css).not.toContain('.card-head');
    // R1 的单行 flex 版本已经删干净，不允许两套并存。
    expect(css).not.toContain('flex-wrap: nowrap');
  });

  test('样式合同（R2 mission_1797217185263_4）：面板底下不透明——区段缝隙不得透出战场画布', async () => {
    harness = await mountHarness([envelope('done', 'completed')]);
    const css = harness.panel.shadowRoot!.querySelector('style')?.textContent ?? '';
    const panelRule = (() => {
      const match = /\.panel\s*\{([\s\S]*?)\}/.exec(css);
      return match?.[1] ?? '';
    })();
    expect(panelRule).not.toBe('');
    // 主屏里 --srf-panel 是 overlay 版（main-screen-style.ts 把 .hud-surface 的 --srf-panel
    // 改写成 --srf-panel-overlay = rgba(24,28,37,0.88)）⇒ 单层只有 88% 不透明，
    // 区段之间的 grid 缝会混进 12% 的战场画布颜色（真机实测见 reports/ui-ab/2026-12-14/board-gap）。
    // 口径：两层同色 + 一层不透明底（--srf-bg）⇒ 等效 100% 不透明，颜色仍等于面板底色。
    expect(panelRule).toMatch(/background-color:\s*var\(--srf-bg\)/);
    expect(panelRule.match(/linear-gradient\(\s*var\(--srf-panel\)\s*,\s*var\(--srf-panel\)\s*\)/g) ?? []).toHaveLength(2);
    // 不许留下单层 shorthand：它会把 background-image 一起清掉，退回 88% 透底。
    expect(panelRule).not.toMatch(/background:\s*var\(--srf-panel\)/);
    // 底色必须是**不透明** token，不能拿带透明度的面板色当底（--srf-bg 在 8 套皮肤里都是不透明 hex）。
    expect(panelRule).not.toMatch(/background-color:[^;]*var\(--srf-panel\)/);
  });

  test('展开已完成卡片：详情补齐事实段、标识段与需求全文', async () => {
    const results = [envelope('done', 'completed')];
    harness = await mountHarness(results);
    const detail = await expand(harness.panel, 'done');
    const facts = detail.querySelector('[data-role="detail-facts"]')!;
    expect(facts.textContent).toContain('+12/-3');
    expect(facts.textContent).toContain('Neo · ch_neo');
    expect(facts.textContent).toContain('Alpha 工作区 · wsp_alpha');
    expect(facts.querySelector('[data-role="branch-link"]')?.textContent).toBe('stratix/done');
    expect(facts.querySelector('[data-role="commit-link"]')?.getAttribute('title')).toBe('b'.repeat(40));
    const identity = detail.querySelector('[data-role="detail-identity"]')!;
    expect(identity.querySelector('[data-role="task-id"]')?.textContent).toBe('done');
    expect(identity.textContent).toContain('ch_neo');
    expect(identity.textContent).toContain('wsp_alpha');
    expect(detail.querySelector('[data-role="prompt-full"]')).not.toBeNull();
    expect(detail.querySelector('[data-role="prompt-text"]')?.textContent).toBe('目标 done');
  });

  test('复制 Task ID：成功写「已复制」，缺剪贴板与失败都如实写「复制失败」', async () => {
    const results = [envelope('done', 'completed')];
    harness = await mountHarness(results);
    const detail = await expand(harness.panel, 'done');
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    try {
      detail.querySelector<HTMLButtonElement>('[data-action="copy-id"]')?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(writeText).toHaveBeenCalledWith('done');
      expect(detail.querySelector('[data-role="copy-result"]')?.textContent).toBe('已复制');

      // 剪贴板接口不存在时如实报失败，绝不谎称已复制。
      Reflect.deleteProperty(navigator, 'clipboard');
      detail.querySelector<HTMLButtonElement>('[data-action="copy-id"]')?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(detail.querySelector('[data-role="copy-result"]')?.textContent).toMatch(/^复制失败/);

      // 剪贴板拒绝时也要如实报失败原因。
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: jest.fn().mockRejectedValue(new Error('剪贴板被拒绝')) },
        configurable: true,
      });
      detail.querySelector<HTMLButtonElement>('[data-action="copy-id"]')?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(detail.querySelector('[data-role="copy-result"]')?.textContent).toBe('复制失败：剪贴板被拒绝');
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  test('快照里没有这条任务的 prompt 时只说未记录，不拿段摘要冒充需求全文', async () => {
    const results = [envelope('orphan', 'completed', {
      segments: [{
        source: 'atlas_dispatch', requestId: 'r', segmentId: 's', instanceId: null,
        characterId: null, taskId: 'orphan', status: 'completed', summary: '信封里的目标', dependsOnTaskId: null,
      }],
    })];
    harness = await mountHarness(results, {}, ['orphan']);
    const detail = await expand(harness.panel, 'orphan');
    expect(detail.querySelector('[data-role="prompt-full"]')).toBeNull();
    expect(detail.querySelector('[data-role="prompt-missing"]')?.textContent).toBe('需求原文不在当前快照或信封里，未记录');
    // 正面标题仍然是从需求全文机械推导的，不编造。
    expect(harness.panel.shadowRoot?.querySelector('[data-task-card="orphan"] [data-role="goal"]')?.textContent)
      .toBe('信封里的目标');
  });

  test('详情里的需求全文来自信封 goalPrompt；信封也没有才说未记录', async () => {
    const withPrompt = envelope('orphan', 'completed', { goalPrompt: '信封里的需求全文。第二句也在里面。' });
    harness = await mountHarness([withPrompt], {}, ['orphan']);
    const detail = await expand(harness.panel, 'orphan');
    expect(detail.querySelector('[data-role="prompt-text"]')?.textContent).toBe('信封里的需求全文。第二句也在里面。');
    expect(detail.querySelector('[data-role="prompt-missing"]')).toBeNull();
    harness.unmount();
    harness = null;

    const bare = envelope('bare', 'completed');
    harness = await mountHarness([bare], {}, ['bare']);
    const bareDetail = await expand(harness.panel, 'bare');
    expect(bareDetail.querySelector('[data-role="prompt-text"]')).toBeNull();
    expect(bareDetail.querySelector('[data-role="prompt-missing"]')?.textContent).toBe('需求原文不在当前快照或信封里，未记录');
  });

  test('完成视图游标翻页后，第 21 条起进历史而不是被批量上限截掉', async () => {
    const results = Array.from({ length: 101 }, (_, index) => envelope(`done_${index}`, 'completed'));
    harness = await mountHarness(results);
    expect(harness.panel.model.columns.completed.count).toBe(101);
    expect(harness.panel.model.columns.completed.cards).toHaveLength(20);
    expect(harness.panel.model.columns.completed.history).toHaveLength(81);
    expect(harness.port.list).toHaveBeenCalledWith('done', 'done-page-2', 100);
  });

  test('点卡片补拉单条信封和原始输出，展开 diff/现场/交付物路径', async () => {
    const results = [envelope('done', 'completed')];
    harness = await mountHarness(results);
    const detail = await expand(harness.panel, 'done');
    expect(harness.port.get).toHaveBeenCalledWith('done');
    expect(harness.port.readOutput).toHaveBeenCalledWith('done');
    expect(detail.querySelector('[data-role="test-output"]')?.textContent).toBe('RAW done\nTests: 4 passed');
    expect(detail.querySelector('[data-role="diff-files"]')?.textContent).toContain('src/a.ts');
    // 行数（+12 / -3）落在一个 span 里，靠 CSS 的 nowrap 不被拆成两行。
    const diffItem = detail.querySelector('[data-role="diff-files"] li')!;
    expect(diffItem.querySelectorAll('span')).toHaveLength(1);
    expect(diffItem.querySelector('span')?.textContent).toBe('+12 / -3');
    expect(detail.querySelector('[data-role="workspace-path"]')?.textContent).toBe('/tmp/done');
    expect(detail.querySelector('[data-role="diff-link"]')?.getAttribute('title')).toBe('/tmp/done/workspace.diff');
    expect(harness.panel.expandedTaskIds).toEqual(['done']);
  });

  test('取消/重派/去审批/查看现场全部发既有命令，不修改本地相位', async () => {
    const results = [
      envelope('q', 'queued'),
      envelope('bad', 'failed'),
      envelope('approval', 'awaiting_approval'),
    ];
    harness = await mountHarness(results);
    const before = harness.panel.results.map((result) => [result.taskId, result.status]);
    const failed = await expand(harness.panel, 'bad');
    failed.querySelector<HTMLButtonElement>('[data-action="reassign"]')?.click();
    const approval = await expand(harness.panel, 'approval');
    approval.querySelector<HTMLButtonElement>('[data-action="approval"]')?.click();
    approval.querySelector<HTMLButtonElement>('[data-action="workspace"]')?.click();
    const queued = await expand(harness.panel, 'q');
    queued.querySelector<HTMLButtonElement>('[data-action="cancel"]')?.click();
    expect(harness.commands).toEqual([
      { type: 'task.assign', characterId: 'ch_neo', prompt: '目标 bad' },
      { type: 'unit.select', unitIds: ['u-neo'], mode: 'set' },
      { type: 'project.enter', instanceId: 'wsp_alpha' },
      { type: 'task.cancel', taskId: 'q' },
    ]);
    expect(harness.panel.results.map((result) => [result.taskId, result.status])).toEqual(before);
  });

  test('自循环每轮差异/共享预算可见，Halt 只调用专用端口且不改 core 相位', async () => {
    const running = envelope('loop', 'running', { evaluation: evaluation('running') });
    harness = await mountHarness([running]);
    const halt = jest.fn(async (_taskId: string) => ({ status: 'halted' }));
    (harness.port as TaskBoardReadPort & { haltEvaluation: typeof halt }).haltEvaluation = halt;
    const detail = await expand(harness.panel, 'loop');
    expect(detail.querySelector('[data-role="evaluation-budget"]')?.textContent).toContain('2/8');
    expect(detail.querySelector('[data-role="evaluation-round"]')?.textContent).toContain('真实验证失败');
    expect(detail.querySelector('[data-role="evaluation-differences"]')?.textContent).toContain('fixed');
    detail.querySelector<HTMLButtonElement>('[data-action="halt-loop"]')?.click();
    for (let index = 0; index < 10 && halt.mock.calls.length === 0; index += 1) await Promise.resolve();
    expect(halt).toHaveBeenCalledWith('loop');
    expect(harness.commands).toEqual([]);
    expect(harness.panel.results[0]?.status).toBe('running');
  });

  test('活跃副驾确认点默认展示待副驾，而不是转人工', async () => {
    const stopped = envelope('driver-confirm', 'running', { evaluation: evaluation('needs_driver') });
    harness = await mountHarness([stopped]);
    expect(harness.panel.shadowRoot?.querySelector('[data-task-card="driver-confirm"] [data-role="status"]')?.textContent)
      .toContain('待副驾确认');
    const detail = await expand(harness.panel, 'driver-confirm');
    expect(detail.querySelector('[data-role="evaluation-driver"]')?.textContent).toContain('ui-copilot');
    expect(detail.querySelector('[data-role="evaluation-human"]')).toBeNull();
  });

  test('轮次上限在看板状态与人工摘要中如实显示', async () => {
    const stopped = envelope('limited', 'completed', { evaluation: evaluation('needs_human') });
    harness = await mountHarness([stopped]);
    expect(harness.panel.shadowRoot?.querySelector('[data-task-card="limited"] [data-role="status"]')?.textContent)
      .toContain('已达轮次上限');
    const detail = await expand(harness.panel, 'limited');
    expect(detail.querySelector('[data-role="evaluation-human"]')?.textContent).toBe('达到轮次上限，转人工');
  });

  test('卸载退订；读取口缺省是明确错误而非假日志', async () => {
    harness = await mountHarness([]);
    expect(harness.subscribers.size).toBe(1);
    harness.unmount();
    expect(harness.subscribers.size).toBe(0);
    harness = null;

    const host = document.createElement('div');
    document.body.appendChild(host);
    const unmount = mountTaskBoard({ port: null, dispatch: () => {}, subscribe: () => () => {} }, host);
    const panel = host.querySelector(TASK_BOARD_TAG) as StratTaskBoardElement;
    await panel.refresh();
    expect(panel.shadowRoot?.querySelector('[data-role="error"]')?.textContent).toContain('未附着');
    unmount();
    host.remove();
  });
});

describe('待办（编组任务）区（mission_1796649463041_3 K2）', () => {
  const CONFIRM: MissionAction = { type: 'decide', decision: 'accept' };
  const REJECT: MissionAction = { type: 'decide', decision: 'reject' };
  const START: MissionAction = { type: 'start' };
  // @since task_1797009318241_10：任务完成回报只落待复核（settle），done 只认复核后的显式关闭（complete）。
  const SETTLE: MissionAction = { type: 'settle' };
  const COMPLETE: MissionAction = { type: 'complete' };

  /** 沿状态机走零步或多步；任何一步没生效（非法迁移）当场红（同 K1 测试的 act）。 */
  function act(source: MissionView, ...actions: readonly MissionAction[]): MissionView {
    return actions.reduce((current, action) => {
      const transition = applyMissionAction(current, action);
      expect(transition.changed).toBe(true);
      return transition.next;
    }, source);
  }

  /** 造一条编组任务：默认已指派一个单位 ⇒ pending；传 unitIds: [] 即 draft（还没指派单位）。 */
  function mission(id: string, patch: Partial<Parameters<typeof createMission>[0]> = {}): MissionView {
    return createMission({ id, title: `任务 ${id}`, unitIds: ['u-neo'], createdAt: 1, ...patch });
  }

  /** 用状态机把一条 pending 推到 running（占一个在制名额；在制上限是 2）。 */
  function running(id: string): MissionView {
    return act(mission(id), CONFIRM, START);
  }

  /** 推一份快照给看板：harness.subscribers 里每个 handler 各推一份 WorldState。 */
  function push(target: Harness, missions: readonly MissionView[], patch: Partial<WorldState> = {}): void {
    const state = { ...stateWith([]), missions: [...missions], ...patch };
    for (const subscriber of target.subscribers) subscriber(state);
  }

  function shadow(panel: StratTaskBoardElement): ShadowRoot {
    const root = panel.shadowRoot;
    if (!root) throw new Error('看板没有 shadowRoot');
    return root;
  }

  const rows = (panel: StratTaskBoardElement): HTMLElement[] =>
    Array.from(shadow(panel).querySelectorAll<HTMLElement>('[data-role="backlog-row"]'));

  const rowIds = (panel: StratTaskBoardElement): (string | null)[] =>
    rows(panel).map((row) => row.getAttribute('data-mission-id'));

  function rowOf(panel: StratTaskBoardElement, missionId: string): HTMLElement {
    const row = rows(panel).find((item) => item.getAttribute('data-mission-id') === missionId);
    if (!row) throw new Error(`待办区没有 ${missionId}`);
    return row;
  }

  const countOf = (panel: StratTaskBoardElement): string | null | undefined =>
    shadow(panel).querySelector('[data-role="backlog-count"]')?.textContent;

  const noteOf = (panel: StratTaskBoardElement): string | null | undefined =>
    shadow(panel).querySelector('[data-role="backlog-note"]')?.textContent;

  const statusOf = (row: HTMLElement): string | null | undefined =>
    row.querySelector('[data-role="backlog-status"]')?.textContent;

  const expandButton = (panel: StratTaskBoardElement): HTMLButtonElement | null =>
    shadow(panel).querySelector<HTMLButtonElement>('[data-action="backlog-expand"]');

  /** K3：滚动盒 backlog-rows 与它下面的 backlog-foot（「展开全部」按钮的新住处）。 */
  const boxOf = (panel: StratTaskBoardElement): HTMLElement => {
    const box = shadow(panel).querySelector<HTMLElement>('[data-role="backlog-rows"]');
    if (!box) throw new Error('待办区没有 backlog-rows');
    return box;
  };

  const footOf = (panel: StratTaskBoardElement): HTMLElement => {
    const foot = shadow(panel).querySelector<HTMLElement>('[data-role="backlog-foot"]');
    if (!foot) throw new Error('待办区没有 backlog-foot');
    return foot;
  };

  const actionButton = (row: HTMLElement, action: string): HTMLButtonElement | null =>
    row.querySelector<HTMLButtonElement>(`[data-action="${action}"]`);

  /**
   * 给这个元素实例的 innerHTML setter 打桩并计数（setter 里仍调原型链上的原 setter）。
   * 返回读取累计写入次数的函数。
   */
  function countInnerHtmlWrites(element: HTMLElement): () => number {
    let proto: object | null = element;
    let descriptor: PropertyDescriptor | undefined;
    while (proto && !descriptor) {
      proto = Object.getPrototypeOf(proto) as object | null;
      descriptor = proto ? Object.getOwnPropertyDescriptor(proto, 'innerHTML') : undefined;
    }
    if (!descriptor?.get || !descriptor?.set) throw new Error('当前环境没有 innerHTML 访问器');
    const read = descriptor.get;
    const write = descriptor.set;
    let writes = 0;
    Object.defineProperty(element, 'innerHTML', {
      configurable: true,
      get() { return read.call(element); },
      set(value: string) { writes += 1; write.call(element, value); },
    });
    return () => writes;
  }

  /** 与 mountHarness 同构，只是订阅时不替面板推快照 —— 重连用例要自己控制「重连后看到哪份状态」。 */
  async function mountQuiet(): Promise<Harness> {
    const commands: HudCommand[] = [];
    const subscribers = new Set<(state: WorldState) => void>();
    const port = fakePort([]);
    const host = document.createElement('div');
    document.body.appendChild(host);
    const unmount = mountTaskBoard({
      port,
      dispatch: (command) => { commands.push(command); },
      subscribe: (handler) => {
        subscribers.add(handler);
        return () => { subscribers.delete(handler); };
      },
    }, host);
    const panel = host.querySelector(TASK_BOARD_TAG) as StratTaskBoardElement;
    await panel.refresh();
    return { panel, commands, port, subscribers, unmount: () => { unmount(); host.remove(); } };
  }

  let harness: Harness | null = null;
  afterEach(() => { harness?.unmount(); harness = null; });

  test('结构契约：待办区是默认折叠的 details、排在四列之前且不在列里，计数等于待办总数', async () => {
    harness = await mountHarness([]);
    const root = shadow(harness.panel);
    const backlog = root.querySelector<HTMLDetailsElement>('[data-role="backlog"]');
    const columns = root.querySelector('[data-role="columns"]');
    expect(backlog).not.toBeNull();
    expect(columns).not.toBeNull();
    expect(backlog!.tagName).toBe('DETAILS');
    expect(backlog!.open).toBe(false);
    expect(backlog!.compareDocumentPosition(columns!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(columns!.compareDocumentPosition(backlog!) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    expect(backlog!.closest('[data-role="columns"]')).toBeNull();
    expect(root.querySelectorAll('[data-role="column"]')).toHaveLength(4);
    expect(backlog!.textContent).toContain('待办（编组任务）');
    expect(backlog!.querySelector('[data-role="backlog-note"]')).not.toBeNull();
    expect(backlog!.querySelector('[data-role="backlog-rows"]')).not.toBeNull();
    // K4：默认折叠；箭头与说明行都住在 summary 里；四列上方有「角色任务」标题，夹在待办区与四列之间。
    const summary = backlog!.querySelector('summary');
    expect(summary!.classList.contains('backlog-summary')).toBe(true);
    expect(summary!.querySelector('[data-role="backlog-caret"]')).not.toBeNull();
    expect(summary!.querySelector('[data-role="backlog-note"]')).not.toBeNull();
    const caption = root.querySelector('[data-role="columns-caption"]');
    expect(caption).not.toBeNull();
    expect(caption!.textContent).toBe('角色任务');
    expect(backlog!.contains(caption!)).toBe(false);
    expect(backlog!.compareDocumentPosition(caption!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(caption!.compareDocumentPosition(columns!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // 待办区自己的 summary 不被看板的卡片 / 列开合托管接管（不 preventDefault ⇒ 浏览器照常开合）。
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    backlog!.querySelector('summary')!.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(false);
    push(harness, [mission('mission_k2_shape_a'), mission('mission_k2_shape_b', { unitIds: [] })]);
    expect(countOf(harness.panel)).toBe('2');
    // 待办行不带 card--row：那条规则的 grid-area 是钉给 <summary class="row"> 结构的。
    for (const row of rows(harness.panel)) {
      expect(row.classList.contains('card--row')).toBe(false);
      expect(row.querySelector('summary')).toBeNull();
      expect(row.getAttribute('draggable')).toBe('false');
    }
  });

  test('K4 默认折叠：details 不带 open，说明行住在 summary 里并照常更新', async () => {
    harness = await mountHarness([]);
    const root = shadow(harness.panel);
    const backlog = root.querySelector<HTMLDetailsElement>('[data-role="backlog"]');
    expect(backlog!.open).toBe(false);
    const ready = mission('mission_k4_ready');
    push(harness, [running('mission_k4_run_1'), running('mission_k4_run_2'), ready]);
    expect(backlog!.open).toBe(false);
    const note = backlog!.querySelector('[data-role="backlog-note"]');
    expect(note).not.toBeNull();
    expect(note!.closest('summary')).not.toBeNull();
    expect(note!.textContent).toBe('在制已满 2/2：就绪的单子排在上限之外，等在制的收尾');
    expect(countOf(harness.panel)).toBe('1');
  });

  test('空态：没有 pending / draft 时计数 0、写「没有待办的编组任务」、说明行写『没有待办的编组任务』、没有行 / 展开按钮', async () => {
    harness = await mountHarness([]);
    const panel = harness.panel;
    const expectEmpty = (): void => {
      expect(countOf(panel)).toBe('0');
      expect(shadow(panel).querySelector('[data-role="backlog-empty"]')?.textContent).toBe('没有待办的编组任务');
      expect(rows(panel)).toHaveLength(0);
      expect(expandButton(panel)).toBeNull();
      expect(noteOf(panel)).toBe('没有待办的编组任务');
      expect(footOf(panel).innerHTML).toBe('');
    };
    expectEmpty();
    // 在制与终态的编组任务不是待办：照样是空态。
    push(harness, [running('mission_k2_running'), act(act(running('mission_k2_done'), SETTLE), COMPLETE), act(mission('mission_k2_rejected'), REJECT)]);
    expectEmpty();
    // 有过行之后再清空：行要收干净，不留上一份快照的行。
    push(harness, [mission('mission_k2_once')]);
    expect(rows(panel)).toHaveLength(1);
    push(harness, []);
    expectEmpty();
    // K3：有过「展开全部」按钮之后再清空：foot 也要收干净，不在空态下面留一个展开按钮。
    push(harness, Array.from({ length: 11 }, (_, index) => mission(`mission_k2_empty_fold_${String(index).padStart(2, '0')}`)));
    expect(expandButton(panel)).not.toBeNull();
    push(harness, []);
    expectEmpty();
  });

  test('排序与内容：P0 / P1 / P2 依序，每行带优先级、标题、时间与「确认」「撤掉」，就绪时状态是「可开工」', async () => {
    harness = await mountHarness([]);
    const panel = harness.panel;
    const p0 = mission('mission_k2_p0_late', { priority: 'P0', createdAt: 300, title: '修 P0' });
    const p1 = mission('mission_k2_p1_mid', { priority: 'P1', createdAt: 200, title: '补 P1' });
    const p2 = mission('mission_k2_p2_early', { priority: 'P2', createdAt: 100, title: '做 P2' });
    push(harness, [p2, p1, p0]);
    const ordered = rows(panel);
    expect(rowIds(panel)).toEqual(['mission_k2_p0_late', 'mission_k2_p1_mid', 'mission_k2_p2_early']);
    expect(ordered.map((row) => row.getAttribute('data-priority'))).toEqual(['P0', 'P1', 'P2']);
    expect(ordered.map((row) => row.querySelector('[data-role="backlog-priority"]')?.getAttribute('data-priority')))
      .toEqual(['P0', 'P1', 'P2']);
    expect(ordered.map((row) => row.querySelector('[data-role="backlog-priority"]')?.textContent)).toEqual(['P0', 'P1', 'P2']);
    expect(ordered.map((row) => row.querySelector('[data-role="backlog-title"]')?.textContent)).toEqual(['修 P0', '补 P1', '做 P2']);
    expect(ordered.map((row) => row.querySelector('[data-role="backlog-title"]')?.getAttribute('title')))
      .toEqual(['修 P0', '补 P1', '做 P2']);
    for (const row of ordered) {
      expect(row.getAttribute('data-blocked')).toBe('false');
      expect(statusOf(row)).toBe('可开工');
      expect(row.querySelector('[data-role="backlog-status"]')?.getAttribute('title')).toBe('可开工');
      expect(row.querySelectorAll('[data-action="backlog-confirm"]')).toHaveLength(1);
      expect(row.querySelectorAll('[data-action="backlog-cancel"]')).toHaveLength(1);
      expect(actionButton(row, 'backlog-confirm')?.getAttribute('data-mission-id')).toBe(row.getAttribute('data-mission-id'));
      expect(actionButton(row, 'backlog-cancel')?.getAttribute('data-mission-id')).toBe(row.getAttribute('data-mission-id'));
      expect(row.querySelectorAll('button')).toHaveLength(2);
    }
    expect(ordered.map((row) => row.querySelector('[data-role="backlog-time"]')?.textContent))
      .toEqual([taskBoardTimeLabel(300), taskBoardTimeLabel(200), taskBoardTimeLabel(100)]);
    expect(countOf(panel)).toBe('3');
    expect(noteOf(panel)).toBe('');
    expect(expandButton(panel)).toBeNull();
  });

  test('被阻断：行标 data-blocked、状态写「被阻断：缺 <前置短码>」，「确认」禁用、「撤掉」照渲染（能不能确认由 core 裁决）', async () => {
    harness = await mountHarness([]);
    const panel = harness.panel;
    const gateB = mission('mission_k2_dep_b');
    const gateC = mission('mission_k2_dep_c');
    const waitsB = mission('mission_k2_wait_a', { dependsOn: [gateB.id] });
    const waitsBoth = mission('mission_k2_wait_ab', { dependsOn: [gateB.id, gateC.id] });
    push(harness, [waitsB, gateB, waitsBoth, gateC]);
    const row = rowOf(panel, waitsB.id);
    expect(row.getAttribute('data-blocked')).toBe('true');
    expect(statusOf(row)).toBe(`被阻断：缺 ${shortMissionId(gateB.id)}`);
    expect(statusOf(row)).toContain('被阻断');
    expect(statusOf(row)).toContain(shortMissionId(gateB.id));
    expect(row.querySelector('[data-role="backlog-status"]')?.getAttribute('title')).toBe(statusOf(row));
    expect(actionButton(row, 'backlog-confirm')).not.toBeNull();
    expect(actionButton(row, 'backlog-cancel')).not.toBeNull();
    expect(actionButton(row, 'backlog-confirm')!.disabled).toBe(true);
    expect(rowOf(panel, gateB.id).getAttribute('data-blocked')).toBe('false');
    expect(statusOf(rowOf(panel, gateB.id))).toBe('可开工');
    // 多个未满足的前置用「、」连接。
    expect(statusOf(rowOf(panel, waitsBoth.id)))
      .toBe(`被阻断：缺 ${shortMissionId(gateB.id)}、${shortMissionId(gateC.id)}`);
    expect(noteOf(panel)).toBe('');
    // K6：被阻断行的「确认」是禁用态 —— 点了不派命令（能不能确认仍由 core 裁决，面板只如实画出 core 判的「前置未满足」）。
    actionButton(row, 'backlog-confirm')!.click();
    expect(harness.commands).toEqual([]);
  });

  test('在制已满：说明行写「在制已满 2/2」，就绪的 pending 行状态同文且仍有「确认」', async () => {
    harness = await mountHarness([]);
    const panel = harness.panel;
    const ready = mission('mission_k2_ready');
    push(harness, [running('mission_k2_run_1'), running('mission_k2_run_2'), ready]);
    expect(noteOf(panel)).toContain('在制已满 2/2');
    expect(noteOf(panel)).toBe('在制已满 2/2：就绪的单子排在上限之外，等在制的收尾');
    const row = rowOf(panel, ready.id);
    expect(statusOf(row)).toBe('在制已满 2/2');
    expect(row.getAttribute('data-blocked')).toBe('false');
    expect(actionButton(row, 'backlog-confirm')).not.toBeNull();
    expect(actionButton(row, 'backlog-cancel')).not.toBeNull();
    // 在制的两条不进待办区：计数只数 pending + draft。
    expect(rowIds(panel)).toEqual([ready.id]);
    expect(countOf(panel)).toBe('1');
    // 在制降回上限之内：说明行清空，状态回到「可开工」。
    push(harness, [running('mission_k2_run_1'), ready]);
    expect(noteOf(panel)).toBe('');
    expect(statusOf(rowOf(panel, ready.id))).toBe('可开工');
  });

  test('草稿：状态写「草稿 · 未指派」，没有「确认」但有「撤掉」；状态说明按 草稿 → 被阻断 → 在制已满 取第一条', async () => {
    harness = await mountHarness([]);
    const panel = harness.panel;
    const plain = mission('mission_k2_draft', { unitIds: [] });
    const gate = mission('mission_k2_draft_gate');
    const blockedDraft = mission('mission_k2_draft_blocked', { unitIds: [], dependsOn: [gate.id] });
    const wait = mission('mission_k2_draft_wait', { dependsOn: [gate.id] });
    push(harness, [plain, blockedDraft, gate, wait, running('mission_k2_run_1'), running('mission_k2_run_2')]);
    expect(noteOf(panel)).toContain('在制已满 2/2');
    expect(countOf(panel)).toBe('4');
    const row = rowOf(panel, plain.id);
    expect(statusOf(row)).toContain('草稿');
    expect(statusOf(row)).toBe('草稿 · 未指派');
    expect(actionButton(row, 'backlog-confirm')).toBeNull();
    expect(actionButton(row, 'backlog-cancel')).not.toBeNull();
    expect(row.querySelectorAll('button')).toHaveLength(1);
    // 草稿优先于「被阻断」（行仍标 data-blocked，颜色照警示色）。
    const blockedRow = rowOf(panel, blockedDraft.id);
    expect(blockedRow.getAttribute('data-blocked')).toBe('true');
    expect(statusOf(blockedRow)).toBe('草稿 · 未指派');
    expect(actionButton(blockedRow, 'backlog-confirm')).toBeNull();
    // pending 被阻断优先于「在制已满」；没被阻断的 pending 才写「在制已满」。
    expect(statusOf(rowOf(panel, wait.id))).toBe(`被阻断：缺 ${shortMissionId(gate.id)}`);
    // K6：被阻断的 pending 行照常渲染「确认」但禁用（能不能确认由 core 裁决；禁用态如实画出「前置未满足」）。
    const blockedConfirm = actionButton(rowOf(panel, wait.id), 'backlog-confirm');
    expect(blockedConfirm).not.toBeNull();
    expect(blockedConfirm!.disabled).toBe(true);
    // 没被阻断的 pending 行（在制已满）仍是可点的。
    expect(actionButton(rowOf(panel, gate.id), 'backlog-confirm')!.disabled).toBe(false);
    expect(statusOf(rowOf(panel, gate.id))).toBe('在制已满 2/2');
  });

  test('命令：点「确认」只派 mission.confirm，点「撤掉」只派 mission.remove，全程没有别的命令', async () => {
    harness = await mountHarness([]);
    const ready = mission('mission_k2_cmd');
    const draft = mission('mission_k2_cmd_draft', { unitIds: [] });
    push(harness, [ready, draft]);
    const list = harness.port.list as jest.Mock;
    const listCalls = list.mock.calls.length;
    actionButton(rowOf(harness.panel, ready.id), 'backlog-confirm')!.click();
    expect(harness.commands).toEqual([{ type: 'mission.confirm', missionId: ready.id, decision: 'accept' }]);
    actionButton(rowOf(harness.panel, ready.id), 'backlog-cancel')!.click();
    actionButton(rowOf(harness.panel, draft.id), 'backlog-cancel')!.click();
    expect(harness.commands).toEqual([
      { type: 'mission.confirm', missionId: ready.id, decision: 'accept' },
      { type: 'mission.remove', missionId: ready.id },
      { type: 'mission.remove', missionId: draft.id },
    ]);
    // 没有叫停（mission.cancel）、进现场（project.exit）、重派之类的别的命令。
    expect(harness.commands.map((command) => command.type)).toEqual(['mission.confirm', 'mission.remove', 'mission.remove']);
    // 面板不改本地相位：两行都还在（撤没撤掉由 core 说了算，下一份快照才变）。
    expect(rowIds(harness.panel)).toEqual([ready.id, draft.id]);
    // 待办按钮不触发信封重取（没有掉进 refresh / runAction）。
    expect(list.mock.calls.length).toBe(listCalls);
    // data-mission-id 缺失 / 空串：不派命令，也不抛。
    const confirm = actionButton(rowOf(harness.panel, ready.id), 'backlog-confirm')!;
    confirm.removeAttribute('data-mission-id');
    confirm.click();
    const cancel = actionButton(rowOf(harness.panel, draft.id), 'backlog-cancel')!;
    cancel.setAttribute('data-mission-id', '');
    cancel.click();
    // 未知的 backlog-* 动作什么都不派。
    const stray = document.createElement('button');
    stray.setAttribute('data-action', 'backlog-nope');
    stray.setAttribute('data-mission-id', ready.id);
    shadow(harness.panel).querySelector('[data-role="backlog-rows"]')!.appendChild(stray);
    stray.click();
    expect(harness.commands).toHaveLength(3);
  });

  test('折叠：11 条只画 10 行 + 「展开全部（11）」；点开后保持展开，待办集合变了重新折叠', async () => {
    harness = await mountHarness([]);
    const panel = harness.panel;
    // 两位补零：同优先级、同创建时间时按 id 字典序排，前 10 条才是 00–09。
    const ten = Array.from({ length: 10 }, (_, index) => mission(`mission_k2_fold_${String(index).padStart(2, '0')}`));
    push(harness, ten);
    expect(countOf(panel)).toBe('10');
    expect(rowIds(panel)).toEqual(ten.map((item) => item.id));
    expect(expandButton(panel)).toBeNull();

    const eleven = [...ten, mission('mission_k2_fold_10')];
    push(harness, eleven);
    expect(countOf(panel)).toBe('11');
    expect(rowIds(panel)).toEqual(ten.map((item) => item.id));
    const expand = expandButton(panel);
    expect(expand).not.toBeNull();
    // K3：按钮住在滚动盒外面的 backlog-foot 里；滚动盒里只有行（10 个子元素，没有别的节点）。
    expect(expand!.closest('[data-role="backlog-rows"]')).toBeNull();
    expect(expand!.parentElement?.getAttribute('data-role')).toBe('backlog-foot');
    expect(boxOf(panel).children).toHaveLength(10);
    expect(expand!.textContent).toContain('展开全部（11）');
    expand!.click();
    expect(rowIds(panel)).toEqual(eleven.map((item) => item.id));
    expect(expandButton(panel)).toBeNull();
    expect(footOf(panel).innerHTML).toBe('');

    // 再推同一份状态：仍是 11 行（展开态保持，不因重渲染而丢）。
    push(harness, eleven);
    expect(rowIds(panel)).toEqual(eleven.map((item) => item.id));
    expect(countOf(panel)).toBe('11');

    // 改一条的优先级 = 待办集合变了：重新折叠成 10 行。
    const promoted = { ...eleven[10]!, priority: 'P0' as const };
    push(harness, [...ten, promoted]);
    expect(rows(panel)).toHaveLength(10);
    expect(expandButton(panel)?.textContent).toContain('展开全部（11）');
    expect(countOf(panel)).toBe('11');
    // 提到 P0 的那条排到最前，折叠时也露出来。
    expect(rowIds(panel)[0]).toBe('mission_k2_fold_10');
  });

  test('展开全部按钮不在滚动盒里：盒里只有行、按钮在盒下的 backlog-foot；点开后 foot 清空，展开态保持', async () => {
    harness = await mountHarness([]);
    const panel = harness.panel;
    const eleven = Array.from({ length: 11 }, (_, index) => mission(`mission_k3_fold_${String(index).padStart(2, '0')}`));
    push(harness, eleven);
    // 模板：backlog-foot 在同一个 <details class="backlog"> 里、排在 backlog-rows 之后（盒的下方）。
    const box = boxOf(panel);
    const foot = footOf(panel);
    expect(foot.closest('details.backlog[data-role="backlog"]')).not.toBeNull();
    expect(box.compareDocumentPosition(foot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // 滚动盒里恰好 10 行，没有第 11 个节点（按钮不在盒里）。
    expect(box.querySelectorAll('[data-role="backlog-row"]')).toHaveLength(10);
    expect(box.children).toHaveLength(10);
    expect(box.querySelector('button[data-action="backlog-expand"]')).toBeNull();
    // 盒下恰好一个「展开全部（11）」。
    expect(foot.querySelectorAll('button[data-action="backlog-expand"]')).toHaveLength(1);
    expect(foot.children).toHaveLength(1);
    expect(expandButton(panel)?.textContent).toContain('展开全部（11）');
    expandButton(panel)!.click();
    expect(rowIds(panel)).toEqual(eleven.map((item) => item.id));
    expect(footOf(panel).innerHTML).toBe('');
    expect(expandButton(panel)).toBeNull();
    // 再推同一份状态：仍是 11 行（展开态保持）。
    push(harness, eleven);
    expect(rowIds(panel)).toEqual(eleven.map((item) => item.id));
    expect(footOf(panel).innerHTML).toBe('');
  });

  test('闸门：签名没变的快照不重写 backlog-rows（0 次），待办变了才重写（1 次）', async () => {
    harness = await mountHarness([]);
    const panel = harness.panel;
    const pending = mission('mission_k2_signature');
    const notices = [{ id: 'notice_k2', level: 'info' as const, text: '无关通知', createdAt: 1, expiresAt: 2 }];
    push(harness, [pending]);
    expect(rowIds(panel)).toEqual([pending.id]);
    const target = shadow(panel).querySelector<HTMLElement>('[data-role="backlog-rows"]')!;
    const writes = countInnerHtmlWrites(target);

    push(harness, [pending], { notices });
    // 快照确实送达了（不是没推），只是待办区的签名没变。
    expect(panel.lastState?.notices).toHaveLength(1);
    expect(writes()).toBe(0);
    expect(shadow(panel).querySelector('[data-role="backlog-rows"]')).toBe(target);
    expect(rowIds(panel)).toEqual([pending.id]);

    push(harness, [{ ...pending, priority: 'P1' as const }], { notices });
    expect(writes()).toBe(1);
    expect(rowOf(panel, pending.id).getAttribute('data-priority')).toBe('P1');
  });

  test('转义：标题里的 <script> 不会变成元素，title 属性与 aria-label 是原文', async () => {
    harness = await mountHarness([]);
    const panel = harness.panel;
    const hostile = `<script>alert(1)</script> "双引号" & '单引号' <img src=x onerror=alert(2)>`;
    push(harness, [mission('mission_k2_escape', { title: hostile })]);
    const row = rowOf(panel, 'mission_k2_escape');
    expect(shadow(panel).querySelectorAll('script')).toHaveLength(0);
    expect(shadow(panel).querySelectorAll('img')).toHaveLength(0);
    const title = row.querySelector('[data-role="backlog-title"]')!;
    expect(title.textContent).toBe(hostile);
    expect(title.getAttribute('title')).toBe(hostile);
    expect(actionButton(row, 'backlog-confirm')?.getAttribute('aria-label')).toBe(`确认 ${hostile}`);
    expect(actionButton(row, 'backlog-cancel')?.getAttribute('aria-label')).toBe(`撤掉 ${hostile}`);
    expect(actionButton(row, 'backlog-confirm')?.getAttribute('data-mission-id')).toBe('mission_k2_escape');
    // 被阻断说明里的短码来自任务 id，同样只当文本（不会变成 <b> 元素）。
    const gate = mission('miss<b>ion_k2_gate');
    push(harness, [gate, mission('mission_k2_escape_wait', { dependsOn: [gate.id] })]);
    const status = rowOf(panel, 'mission_k2_escape_wait').querySelector('[data-role="backlog-status"]')!;
    expect(status.textContent).toBe(`被阻断：缺 ${shortMissionId(gate.id)}`);
    expect(status.textContent).toContain('<b>');
    expect(status.querySelectorAll('b')).toHaveLength(0);
    expect(shadow(panel).querySelectorAll('b')).toHaveLength(0);
    expect(status.getAttribute('title')).toBe(status.textContent);
  });

  test('样式约束：.backlog 相关规则没有裸十六进制颜色与 z-index，用到的 --srf-* 都在默认皮肤里有定义', async () => {
    harness = await mountHarness([]);
    const css = shadow(harness.panel).querySelector('style')?.textContent ?? '';
    const emptyAt = css.indexOf('.empty {');
    const appendedAt = css.indexOf('.backlog {');
    // 新规则追加在既有最后一条规则 .empty 之后（只追加）。
    expect(emptyAt).toBeGreaterThan(-1);
    expect(appendedAt).toBeGreaterThan(emptyAt);
    const appended = css.slice(appendedAt);
    // 粗切规则（本文件的 <style> 没有嵌套块）：每条 = 选择器 + 花括号体。
    const backlogRules = css
      .split('}')
      .filter((chunk) => chunk.includes('backlog'))
      .map((chunk) => chunk.slice(chunk.lastIndexOf('{') + 1));
    // 26 → 27：mission_1796617749565_88 追加了「折叠态隐藏待办区」这一条（:host([collapsed]) .backlog）。
    expect(backlogRules).toHaveLength(27);
    expect(appended).toContain('.action[data-action="backlog-confirm"]:disabled { color: var(--srf-text-disabled); border-color: var(--srf-border); cursor: not-allowed; }');
    // K3：待办行限高内滚 —— 盒最高 240px，超出在盒内滚（同 .detail pre, .files 的口径）。
    const rowsAt = appended.indexOf('.backlog-rows {');
    expect(rowsAt).toBeGreaterThan(-1);
    const rowsBody = appended.slice(rowsAt, appended.indexOf('}', rowsAt));
    expect(rowsBody).toContain('max-height: 240px;');
    expect(rowsBody).toContain('overflow: auto;');
    // K3：「展开全部」移到滚动盒下方的 .backlog-foot；说明行 / foot 为空时整体不占位。
    expect(appended).toContain('.backlog-foot:empty { display: none; }');
    expect(appended).toContain('.backlog-foot { padding: var(--srf-spacing-xs); border-top: var(--srf-border-width) solid var(--srf-border); }');
    // K4：默认折叠 + 与四列分层 + 被阻断行的行级标识 + 四列标题。
    expect(appended).toContain('.backlog { border: var(--srf-border-width) solid var(--srf-border-strong); border-left: 2px solid var(--srf-accent); border-radius: var(--srf-radius); overflow: hidden; margin-bottom: var(--srf-spacing-sm); }');
    expect(appended).toContain('.backlog-summary { list-style: none;');
    expect(appended).toContain('.backlog-caret::before { content: "▶"; }');
    expect(appended).toContain('.backlog[open] .backlog-caret::before { content: "▼"; }');
    expect(appended).toContain(".backlog-row[data-blocked='true'] { box-shadow: inset 2px 0 0 var(--srf-warn); }");
    expect(appended).toContain(".backlog-row[data-blocked='true'] .backlog-title { color: var(--srf-warn); }");
    expect(appended).toContain('.columns-caption { padding: 0 var(--srf-spacing-xxs); }');
    expect(appended).toContain('.backlog-note:empty { display: none; }');
    expect(appended).not.toContain('.backlog-expand {');
    for (const body of backlogRules) {
      expect(body).not.toMatch(/#(?:[0-9a-fA-F]{3,8})\b/);
      expect(body).not.toContain('z-index');
    }
    expect(appended).not.toMatch(/#(?:[0-9a-fA-F]{3,8})\b/);
    expect(appended).not.toContain('z-index');
    // 优先级 chip 只用本文件已在用的 token（--srf-warn 才是真名，--srf-warning 不是）。
    expect(appended).not.toContain('--srf-warning');
    expect(appended).toContain(".backlog-row .priority[data-priority='P0'] { color: var(--srf-danger); border-color: var(--srf-danger); }");
    expect(appended).toContain(".backlog-row .priority[data-priority='P1'] { color: var(--srf-warn); border-color: var(--srf-warn); }");
    expect(appended).toContain('grid-template-areas: "priority title time" "status status actions";');
    expect(appended).toContain(".backlog-row[data-blocked='true'] .backlog-status { color: var(--srf-warn); }");
    expect(appended).toContain('.action[data-action="backlog-cancel"] { color: var(--srf-warn); }');
    // 用到的每个 token 都在默认皮肤里有定义（拼错名字 = 画出来没有颜色 / 间距）。
    const used = Array.from(new Set(Array.from(appended.matchAll(/var\((--srf-[a-z0-9-]+)/g), (match) => match[1])));
    expect(used.length).toBeGreaterThan(10);
    // 合同限定本文件顶部只追加一条 import：node:fs 在用例内取，只读主题 token 文件。
    const { readFileSync } = require('node:fs') as typeof import('node:fs');
    const tokens = readFileSync(`${__dirname}/../theme/tokens-default.css`, 'utf8');
    for (const token of used) expect(tokens).toContain(`${token}:`);
  });

  test('重连：chrome 重建后待办区按当前快照重画（不留空），展开态保留', async () => {
    harness = await mountQuiet();
    const { panel } = harness;
    const eleven = Array.from({ length: 11 }, (_, index) => mission(`mission_k2_reconnect_${String(index).padStart(2, '0')}`));
    push(harness, eleven);
    expect(rows(panel)).toHaveLength(10);
    expandButton(panel)!.click();
    expect(rows(panel)).toHaveLength(11);
    // 摘下再挂回同一个宿主：connectedCallback 会 renderChrome() 重建整棵 chrome。
    const host = panel.parentElement!;
    panel.remove();
    expect(harness.subscribers.size).toBe(0);
    host.appendChild(panel);
    expect(harness.subscribers.size).toBe(1);
    expect(countOf(panel)).toBe('11');
    expect(rowIds(panel)).toEqual(eleven.map((item) => item.id));
    expect(expandButton(panel)).toBeNull();
    // 重连后的闸门照常：同一份快照再推不重画，变了才重画。
    const target = shadow(panel).querySelector<HTMLElement>('[data-role="backlog-rows"]')!;
    const writes = countInnerHtmlWrites(target);
    push(harness, eleven);
    expect(writes()).toBe(0);
    push(harness, eleven.slice(0, 1));
    expect(writes()).toBe(1);
    expect(rowIds(panel)).toEqual([eleven[0]!.id]);
  });

  test('K5 四列分组标题：自绘箭头（aria-hidden）与标题同一行，不再用浏览器自带的折叠标记', async () => {
    harness = await mountHarness([]);
    const root = shadow(harness.panel);
    const columns = Array.from(root.querySelectorAll('[data-role="column"]'));
    expect(columns).toHaveLength(4);
    for (const column of columns) {
      const caret = column.querySelector('summary > .column-caret');
      expect(caret).not.toBeNull();
      expect(caret!.getAttribute('aria-hidden')).toBe('true');
      expect(caret!.nextElementSibling?.classList.contains('column-summary')).toBe(true);
      expect(caret!.textContent).toBe('');
    }
    const css = root.querySelector('style')?.textContent ?? '';
    expect(css).toContain('.column > summary { list-style: none; display: flex; align-items: center; gap: var(--srf-spacing-xs);');
    expect(css).toContain('.column-caret::before { content: "▶"; }');
    expect(css).toContain('.column[open] .column-caret::before { content: "▼"; }');
    expect(css).toContain('.column-summary { flex: 1 1 auto; min-width: 0; justify-content: space-between;');
  });
});
