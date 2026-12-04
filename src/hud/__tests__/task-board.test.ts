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
  taskBoardChangesLabel,
  taskBoardColumn,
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

function stateWith(results: readonly TaskResultEnvelope[]): WorldState {
  return {
    units: [{ id: 'u-neo', characterId: 'ch_neo', name: 'Neo', status: 'idle', missionId: null, power: 1 }],
    missions: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [{ id: 'ch_neo', name: 'Neo', persona: '', level: 1, experience: 0 }],
    notices: [], links: [], messages: [],
    tasks: results.map((result) => taskOf(result)),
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

async function mountHarness(results: readonly TaskResultEnvelope[]): Promise<Harness> {
  const commands: HudCommand[] = [];
  const subscribers = new Set<(state: WorldState) => void>();
  const port = fakePort(results);
  const deps: TaskBoardDeps = {
    port,
    dispatch: (command) => { commands.push(command); },
    subscribe: (handler) => {
      subscribers.add(handler);
      handler(stateWith(results));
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
    const results = [envelope('q', 'queued'), envelope('r', 'running'), envelope('done', 'completed'), envelope('bad', 'failed')];
    harness = await mountHarness(results);
    const root = harness.panel.shadowRoot!;
    expect(root.querySelectorAll('[data-role="column"]')).toHaveLength(4);
    expect(root.querySelector<HTMLDetailsElement>('[data-column="running"]')?.open).toBe(true);
    for (const id of ['queued', 'completed', 'failed']) {
      expect(root.querySelector<HTMLDetailsElement>(`[data-column="${id}"]`)?.open).toBe(false);
    }
    const front = root.querySelector('[data-task-card="done"] [data-role="card-front"]')!;
    for (const role of ['goal', 'owner', 'status', 'changes', 'verification', 'delivery']) {
      expect(front.querySelector(`[data-role="${role}"]`)).not.toBeNull();
    }
    expect(front.textContent).toContain('目标 done');
    expect(front.textContent).toContain('Neo · ch_neo');
    expect(front.textContent).toContain('Alpha 工作区 · wsp_alpha');
    expect(front.textContent).toContain('+12/-3');
    expect(front.textContent).toContain('4 passed / 0 failed');
    expect(front.textContent).toContain('stratix/done');
    expect(front.textContent).toContain('bbbbbbbbbbbb');
    expect(front.querySelectorAll('[draggable="true"]')).toHaveLength(0);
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
