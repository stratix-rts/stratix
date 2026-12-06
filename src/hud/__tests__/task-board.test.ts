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
    expect(taskBoardTitle('## [STRATIX_TEAM_PLAN] 目标：补齐看板单测')).toBe('目标：补齐看板单测');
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
    expect(detail.querySelector('[data-role="prompt-missing"]')?.textContent).toBe('需求原文不在当前快照，未记录');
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
    expect(bareDetail.querySelector('[data-role="prompt-missing"]')?.textContent).toBe('需求原文不在当前快照，未记录');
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
