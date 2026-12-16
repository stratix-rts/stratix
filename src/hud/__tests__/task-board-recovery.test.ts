/**
 * task_1797450530609_11 M1：异常卡（failed / cancelled / blocked）的**原因展示**与**恢复动作**守卫。
 *
 * 口径（PRODUCT-task-cards §4 / §6.4）：
 *   · 异常阻断列 = failed / cancelled / blocked —— 每张卡必须给「原因」与「恢复入口」；
 *   · 可执行动作只有既有的四个：取消（queued）/ 重派 / 查看现场 / 去审批；
 *   · 铁律：卡上每个字段都得从后端已有数据推出 —— 原因来自信封（reason / blockedBy），
 *     重派载荷来自同一份原始需求全文（WorldState.prompt → 信封 goalPrompt），面板不另造展示状态。
 * @jest-environment jsdom
 */

import type { HudCommand, WorldState } from '../../core/types';
import type { TaskResultEnvelope } from '../../app/services/task-result';
import {
  resolveTaskBoard,
  taskBoardReason,
  taskBoardReassignPrompt,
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
      headCommit: null,
      wipCommit: status === 'failed' ? 'c'.repeat(40) : null,
    },
    changes: { files: [{ path: 'src/a.ts', added: 12, removed: 3 }], untracked: [] },
    verification: {
      command: 'npm test', exitCode: status === 'failed' ? 1 : 0,
      passed: 4, failed: status === 'failed' ? 1 : 0, skipped: null, logPath: `/tmp/${taskId}/test.log`,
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
      .map((result) => ({
        id: result.taskId,
        characterId: result.characterId,
        prompt: prompts[result.taskId] ?? `目标 ${result.taskId}`,
        status: result.status,
        createdAt: 1,
        startedAt: null,
        endedAt: null,
        output: '',
        instanceId: result.instanceId,
      })),
    projects: [{ id: 'spx_alpha', name: 'Alpha', description: '', formatVersion: 1 }],
    projectInstances: [{
      instanceId: 'wsp_alpha', projectId: 'spx_alpha', path: '/tmp/alpha', title: 'Alpha 工作区',
      lastOpenedAt: 1, pinned: false, archived: false, status: 'active',
    }],
  };
}

interface Harness {
  readonly panel: StratTaskBoardElement;
  readonly commands: HudCommand[];
  unmount(): void;
}

/**
 * 假读口：批量视图**不带 goalPrompt**（真机契约：只有单条读口带需求全文），
 * 单条读口才带 —— 这样「快照里没有这条任务也能重派」验的是真路径，不是夹具送巧。
 */
function fakePort(results: readonly TaskResultEnvelope[]): TaskBoardReadPort {
  return {
    list: jest.fn(async (view: 'active' | 'done' | 'failed') => {
      const tasks = results.filter((result) => view === 'active'
        ? ['queued', 'running', 'awaiting_approval'].includes(result.status)
        : view === 'done' ? result.status === 'completed' : ['failed', 'cancelled'].includes(result.status));
      return {
        tasks: tasks.map(({ goalPrompt: _goalPrompt, ...rest }) => rest as TaskResultEnvelope),
        nextCursor: null,
      };
    }),
    get: jest.fn(async (taskId: string) => {
      const result = results.find((item) => item.taskId === taskId);
      if (!result) throw new Error('not found');
      return result;
    }),
    readOutput: jest.fn(async (taskId: string) => `RAW ${taskId}`),
  };
}

async function mountHarness(
  results: readonly TaskResultEnvelope[],
  prompts: Readonly<Record<string, string>> = {},
  omitTasks: readonly string[] = [],
): Promise<Harness> {
  const commands: HudCommand[] = [];
  const port = fakePort(results);
  const deps: TaskBoardDeps = {
    port,
    dispatch: (command) => { commands.push(command); },
    subscribe: (handler) => {
      handler(stateWith(results, prompts, omitTasks));
      return () => undefined;
    },
  };
  const host = document.createElement('div');
  document.body.appendChild(host);
  const unmount = mountTaskBoard(deps, host);
  const panel = host.querySelector(TASK_BOARD_TAG) as StratTaskBoardElement;
  await panel.refresh();
  return { panel, commands, unmount: () => { unmount(); host.remove(); } };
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
  throw new Error(`卡片详情未加载: ${taskId}`);
}

describe('异常卡的原因投影（纯函数，不动状态）', () => {
  test('失败死因来自信封的 reason；依赖阻断优先于死因', () => {
    const failed = envelope('bad', 'failed', { reason: '执行超时：120s 无输出' });
    expect(taskBoardReason(failed)).toEqual({ text: '执行超时：120s 无输出', source: 'death-reason' });
    // 依赖阻断时，原因说的是「被谁挡住」——挡住的那条卡自己就在异常阻断列里。
    const blocked = envelope('blocked', 'queued', {
      reason: '不该出现',
      blockedBy: { taskId: 'bad', status: 'failed', summary: '前置失败' },
    });
    expect(taskBoardReason(blocked)).toEqual({ text: '被 bad 挡住', source: 'blocked-by' });
  });

  test('信封没有原因就返回 null —— 不编原因', () => {
    // cancelled：后端只给 failed 投影 reason（task-result-node.ts）⇒ 没有可展示的原因。
    expect(taskBoardReason(envelope('cancelled', 'cancelled'))).toBeNull();
    expect(taskBoardReason(envelope('bare', 'failed'))).toBeNull();
    // 空白也不算数。
    expect(taskBoardReason(envelope('blank', 'failed', { reason: '   ' }))).toBeNull();
  });

  test('重派载荷 = 原始需求全文：先快照后信封，两处都没有就是 null', () => {
    const result = envelope('t', 'failed', { goalPrompt: '信封里的原始需求。' });
    const state = stateWith([result], { t: '快照里的原始需求。' });
    expect(taskBoardReassignPrompt(result, state)).toBe('快照里的原始需求。');
    // 快照（有界）里没有这条任务 ⇒ 回落信封单条读口带的 goalPrompt。
    expect(taskBoardReassignPrompt(result, stateWith([result], {}, ['t']))).toBe('信封里的原始需求。');
    // 两处都没有 ⇒ null（不给不安全的重派按钮）。
    expect(taskBoardReassignPrompt(envelope('none', 'failed'), null)).toBeNull();
  });
});

describe('异常卡的原因展示与恢复动作', () => {
  let harness: Harness | null = null;
  afterEach(() => { harness?.unmount(); harness = null; });

  test('failed 卡：正面给一行人话原因，详情给同一份文字；机器码仍在状态胶囊里', async () => {
    const bad = envelope('bad', 'failed', { reason: '执行超时：120s 无输出' });
    harness = await mountHarness([bad]);
    const root = harness.panel.shadowRoot!;
    const front = root.querySelector('[data-task-card="bad"] [data-role="card-front"]')!;
    expect(front.querySelector('[data-role="reason"]')?.textContent).toBe('原因：执行超时：120s 无输出');
    // 机器失败码仍在状态胶囊里（不因为给了人话就把码丢了）。
    expect(front.querySelector('[data-role="status"]')?.textContent).toBe('已失败 · task_failed');
    const detail = await expand(harness.panel, 'bad');
    expect(detail.querySelector('[data-role="reason-text"]')?.textContent).toBe('执行超时：120s 无输出');
    // 正面与详情是同一份文字，不是两份实现。
    expect(detail.querySelector('[data-role="reason-text"]')?.textContent)
      .toBe(front.querySelector('[data-role="reason"]')?.textContent?.replace('原因：', ''));
  });

  test('blocked 卡：原因说明被谁挡住，详情仍给出前状态与摘要', async () => {
    const blocked = envelope('blocked', 'queued', {
      blockedBy: { taskId: 'bad', status: 'failed', summary: '前置失败：写范围越界' },
    });
    harness = await mountHarness([blocked]);
    const front = harness.panel.shadowRoot!
      .querySelector('[data-task-card="blocked"] [data-role="card-front"]')!;
    expect(front.querySelector('[data-role="reason"]')?.textContent).toBe('原因：被 bad 挡住');
    expect(front.querySelector('[data-role="status"]')?.textContent).toBe('依赖阻断');
    const detail = await expand(harness.panel, 'blocked');
    expect(detail.querySelector('[data-role="reason-text"]')?.textContent).toBe('被 bad 挡住');
    expect(detail.querySelector('[data-role="blocked-by"]')?.textContent).toContain('写范围越界');
  });

  test('cancelled 卡也有重派入口：派的是既有 task.assign，本地相位不动', async () => {
    const cancelled = envelope('cancelled', 'cancelled');
    harness = await mountHarness([cancelled], { cancelled: '取消掉的那条原始需求。' });
    const before = harness.panel.results.map((result) => [result.taskId, result.status]);
    const detail = await expand(harness.panel, 'cancelled');
    const reassign = detail.querySelector<HTMLButtonElement>('[data-action="reassign"]');
    expect(reassign).not.toBeNull();
    reassign!.click();
    expect(harness.commands).toEqual([
      { type: 'task.assign', characterId: 'ch_neo', prompt: '取消掉的那条原始需求。' },
    ]);
    // 面板只是投影：不改本地相位，也不改数据源。
    expect(harness.panel.results.map((result) => [result.taskId, result.status])).toEqual(before);
  });

  test('重派载荷来自信封的 goalPrompt：与详情显示的需求全文逐字一致', async () => {
    const bad = envelope('bad', 'failed', { goalPrompt: '信封里的原始需求。第二句。' });
    // 快照（有界）里没有这条任务 ⇒ 重派载荷只能来自单条信封。
    harness = await mountHarness([bad], {}, ['bad']);
    const detail = await expand(harness.panel, 'bad');
    expect(detail.querySelector('[data-role="prompt-text"]')?.textContent).toBe('信封里的原始需求。第二句。');
    const reassign = detail.querySelector<HTMLButtonElement>('[data-action="reassign"]');
    expect(reassign).not.toBeNull();
    reassign!.click();
    expect(harness.commands).toEqual([
      { type: 'task.assign', characterId: 'ch_neo', prompt: '信封里的原始需求。第二句。' },
    ]);
  });

  test('两处都没有原始指令：不提供不安全的重派按钮，并如实说明', async () => {
    const bad = envelope('bad', 'failed');
    harness = await mountHarness([bad], {}, ['bad']);
    const detail = await expand(harness.panel, 'bad');
    expect(detail.querySelector('[data-action="reassign"]')).toBeNull();
    expect(detail.querySelector('[data-role="no-reassign"]')?.textContent)
      .toContain('未提供不安全的重派按钮');
    // 不拿卡片标题或段摘要冒充原始指令。
    expect(detail.querySelector('[data-role="prompt-full"]')).toBeNull();
    expect(detail.querySelector('[data-role="prompt-missing"]')).not.toBeNull();
  });

  test('异常卡一个可用恢复动作都没有时如实说明，不谎报有入口', async () => {
    // 没有副本现场（instanceId = null）+ 没有原始指令 ⇒ 既无「查看现场」也无「重派」。
    const bad = envelope('bad', 'failed', { instanceId: null });
    harness = await mountHarness([bad], {}, ['bad']);
    const detail = await expand(harness.panel, 'bad');
    expect(detail.querySelector('[data-action="workspace"]')).toBeNull();
    expect(detail.querySelector('[data-action="reassign"]')).toBeNull();
    expect(detail.querySelector('[data-role="no-recovery"]')?.textContent).toContain('没有可用的恢复动作');
    expect(detail.querySelector('[data-role="no-recovery"]')?.textContent).toContain('副本现场');
    // 原因仍然给得出来（与恢复动作有没有无关）。
    expect(detail.querySelector('[data-role="reason-missing"]')).not.toBeNull();
  });

  test('恢复动作的词表不变：取消只给 queued、去审批只给 awaiting_approval、查看现场随副本', async () => {
    const results = [
      envelope('q', 'queued'),
      envelope('approval', 'awaiting_approval'),
      envelope('bad', 'failed'),
      envelope('done', 'completed'),
    ];
    harness = await mountHarness(results);
    const queued = await expand(harness.panel, 'q');
    expect(queued.querySelector('[data-action="cancel"]')).not.toBeNull();
    expect(queued.querySelector('[data-action="reassign"]')).toBeNull();
    expect(queued.querySelector('[data-action="approval"]')).toBeNull();
    const approval = await expand(harness.panel, 'approval');
    expect(approval.querySelector('[data-action="approval"]')).not.toBeNull();
    expect(approval.querySelector('[data-action="cancel"]')).toBeNull();
    expect(approval.querySelector('[data-action="reassign"]')).toBeNull();
    // 查看现场随副本归属走：有副本就有，没有就没有。
    const bad = await expand(harness.panel, 'bad');
    expect(bad.querySelector('[data-action="workspace"]')).not.toBeNull();
    const done = await expand(harness.panel, 'done');
    expect(done.querySelector('[data-action="workspace"]')).not.toBeNull();
  });

  test('纯投影：resolveTaskBoard 不改信封，原因与重派载荷都从既有数据推出', () => {
    const bad = envelope('bad', 'failed', { reason: '执行超时：120s 无输出' });
    const snapshot = JSON.stringify(bad);
    const card = resolveTaskBoard([bad], stateWith([bad])).columns.failed.cards[0]!;
    expect(card.reason).toEqual({ text: '执行超时：120s 无输出', source: 'death-reason' });
    expect(card.reassignPrompt).toBe('目标 bad');
    // 信封一个字节都没动。
    expect(JSON.stringify(bad)).toBe(snapshot);
  });
});
