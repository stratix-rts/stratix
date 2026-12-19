/**
 * 文件职责：**任务状态行的终态保真**（@since task_1797645446676_17）——
 *   看板卡与 agent list 的状态行，在有**残留孤儿 shell** 的情况下**仍显示终态**，
 *   残留只进附注（不改写相位）。
 *
 * 覆盖 SPEC A2 的三条断言：
 *   ① 注入残留活动读数后，状态行**不回退**成等待/进行中；
 *   ② 终态任务的状态行显示 finished / failed；
 *   ③ 附注文案把「收掉了」与「没收掉」分开说。
 *
 * @jest-environment jsdom
 */

import type { CharacterTask, WorldState } from '../../core/types';
import type { TaskResultEnvelope } from '../../app/services/task-result';
import { resolveTaskBoard, taskBoardColumn } from '../panels/task-board-catalog';
import { resolveCharacterTaskQueue } from '../panels/agent-catalog';
import { isTerminalTaskStatus, resolveTaskStatusLine } from '../panels/task-status-line';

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
    verification: {
      command: 'npm test',
      exitCode: status === 'failed' ? 1 : 0,
      passed: 4,
      failed: status === 'failed' ? 1 : 0,
      skipped: null,
      logPath: `/tmp/${taskId}/test.log`,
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

function task(id: string, status: CharacterTask['status'], characterId = 'ch_neo'): CharacterTask {
  return {
    id,
    characterId,
    prompt: `任务 ${id} 的指令`,
    status,
    missionId: null,
    createdAt: 1,
    startedAt: 2,
    endedAt: status === 'completed' || status === 'failed' ? 3 : null,
  } as unknown as CharacterTask;
}

describe('task-status-line · 相位只由 status 决定', () => {
  it('终态 + 残留活动 ⇒ 状态行仍是终态标签（不回退成等待/进行中）', () => {
    const line = resolveTaskStatusLine({
      status: 'completed',
      label: '已完成',
      shells: { reclaimed: 0, nonTaskActivity: 2 },
    });
    expect(line.terminal).toBe(true);
    expect(line.baseLabel).toBe('已完成');
    expect(line.label.startsWith('已完成')).toBe(true);
    expect(line.label).not.toContain('进行中');
    expect(line.label).not.toContain('待完成');
    // 残留只进附注，不改写相位。
    expect(line.note).toBe('非任务活动 ×2');
  });

  it('failed 终态同样不被残留活动改写', () => {
    const line = resolveTaskStatusLine({
      status: 'failed',
      label: '已失败',
      shells: { reclaimed: 0, nonTaskActivity: 2 },
    });
    expect(line.terminal).toBe(true);
    expect(line.label.startsWith('已失败')).toBe(true);
  });

  it('在办相位就是非终态（没有被附注带偏）', () => {
    const line = resolveTaskStatusLine({
      status: 'running',
      label: '进行中',
      shells: { reclaimed: 0, nonTaskActivity: 1 },
    });
    expect(line.terminal).toBe(false);
    expect(line.baseLabel).toBe('进行中');
  });

  it('附注把「收掉了」与「没收掉」分开说', () => {
    expect(resolveTaskStatusLine({
      status: 'completed',
      label: '已完成',
      shells: { reclaimed: 2, nonTaskActivity: 0 },
    }).note).toBe('已回收残留进程 ×2');

    expect(resolveTaskStatusLine({
      status: 'completed',
      label: '已完成',
      shells: { reclaimed: 1, nonTaskActivity: 2 },
    }).note).toBe('非任务活动 ×2');

    expect(resolveTaskStatusLine({
      status: 'completed',
      label: '已完成',
      shells: null,
    }).note).toBeNull();
  });

  it('终态判定单源：completed / failed / cancelled', () => {
    expect(isTerminalTaskStatus('completed')).toBe(true);
    expect(isTerminalTaskStatus('failed')).toBe(true);
    expect(isTerminalTaskStatus('cancelled')).toBe(true);
    expect(isTerminalTaskStatus('running')).toBe(false);
    expect(isTerminalTaskStatus('queued')).toBe(false);
    expect(isTerminalTaskStatus('awaiting_approval')).toBe(false);
  });
});

describe('看板卡 · 终态保真', () => {
  it('completed 卡带残留附注时，列归属与状态标签都还是终态', () => {
    const result = envelope('task_done', 'completed', {
      shells: { reclaimed: 0, nonTaskActivity: 2 },
    });
    const model = resolveTaskBoard([result], null);
    const card = model.columns.completed.cards.find((item) => item.result.taskId === 'task_done');
    expect(card).toBeDefined();
    expect(card?.facet.status).toBe('completed');
    expect(card?.statusLabel.startsWith('已完成')).toBe(true);
    expect(card?.statusLabel).toContain('非任务活动 ×2');
    // 关键断言：残留活动**没有**把卡挪回「进行中」列。
    expect(model.columns.running.cards).toHaveLength(0);
  });

  it('failed 卡带残留附注时同样留在异常阻断列', () => {
    const result = envelope('task_bad', 'failed', {
      shells: { reclaimed: 0, nonTaskActivity: 2 },
    });
    const model = resolveTaskBoard([result], null);
    const card = model.columns.failed.cards.find((item) => item.result.taskId === 'task_bad');
    expect(card).toBeDefined();
    expect(card?.statusLabel.startsWith('已失败')).toBe(true);
    expect(model.columns.running.cards).toHaveLength(0);
    expect(taskBoardColumn(result)).toBe('failed');
  });

  it('没有残留读数时，状态标签逐字不变（既有行为零回归）', () => {
    const model = resolveTaskBoard([envelope('task_plain', 'completed')], null);
    const card = model.columns.completed.cards.find((item) => item.result.taskId === 'task_plain');
    expect(card?.statusLabel).toBe('已完成');
  });
});

describe('agent list · 终态保真', () => {
  it('终态任务行标 terminal=true，标签是终态标签', () => {
    const tasks = [task('t_done', 'completed'), task('t_bad', 'failed'), task('t_run', 'running')];
    const state = { tasks } as unknown as WorldState;
    const queue = resolveCharacterTaskQueue(tasks, 'ch_neo');
    expect(queue).toBeDefined();
    const byId = new Map(queue.items.map((item) => [item.id, item]));
    expect(byId.get('t_done')).toMatchObject({ statusLabel: '已完成', terminal: true });
    expect(byId.get('t_bad')).toMatchObject({ statusLabel: '已失败', terminal: true });
    expect(byId.get('t_run')).toMatchObject({ statusLabel: '执行中', terminal: false });
    // 终态任务不进「在办」读数（排队数不被终态撑大）。
    expect(queue.waiting).toBe(0);
    expect(state.tasks).toHaveLength(3);
  });
});
