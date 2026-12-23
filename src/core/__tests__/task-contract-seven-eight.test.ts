import { emitCommand, onWorldEvent, resetBus } from '../bus';
import { createCoreRuntime } from '../runtime';
import { createStore, type CoreStore } from '../store';
import { createTaskManager } from '../task';
import type { WorldEvent } from '../types';
// 拆仓段三c（task_1798043183987_34）：MapBoard 契约提包 → 从 @stratix/contracts 取（拷贝语义快照交付）。
import { MapBoard } from '@stratix/contracts';

function seed(store: CoreStore): void {
  store.setState((state) => ({
    ...state,
    characters: [
      { id: 'ch-1', name: '阿尔法', persona: '', level: 1, experience: 0, agentKind: 'kimi' },
    ],
    units: [
      { id: 'unit_ch-1', name: '阿尔法', status: 'idle', missionId: null, power: 0, characterId: 'ch-1' },
    ],
  }));
}

describe('契约增补⑦：驳回、重提、再完成', () => {
  beforeEach(() => resetBus());

  test('全链保留 rejectedAt 与重提计数，驳回不再发 task.failed', () => {
    const store = createStore();
    seed(store);
    let at = 1_000;
    const manager = createTaskManager({ store, now: () => at });
    const events: WorldEvent[] = [];
    onWorldEvent((event) => {
      if (event.type.startsWith('task.')) events.push(event);
    });

    const task = manager.assignTask({ characterId: 'ch-1', prompt: '实现审批链' })!;
    manager.startTask(task.id);
    manager.requestApproval(task.id, '第一版计划');
    at = 2_000;
    const rejected = manager.rejectTask(task.id);

    expect(rejected).toMatchObject({
      status: 'awaiting_approval',
      rejectedAt: 2_000,
      endedAt: null,
      plan: '第一版计划',
    });
    expect(events.map((event) => event.type)).not.toContain('task.failed');

    at = 3_000;
    const resubmitted = manager.resubmitTask(task.id, '修订后的计划');
    expect(resubmitted).toMatchObject({
      status: 'awaiting_approval',
      plan: '修订后的计划',
      rejectedAt: 2_000,
      resubmissionCount: 1,
    });

    at = 4_000;
    manager.approveTask(task.id);
    at = 5_000;
    const completed = manager.completeTask(task.id, '完成');
    expect(completed).toMatchObject({
      status: 'completed',
      endedAt: 5_000,
      approvedAt: 4_000,
      rejectedAt: 2_000,
      resubmissionCount: 1,
    });
    expect(events.map((event) => event.type)).toEqual([
      'task.queued',
      'task.started',
      'task.awaiting_approval',
      'task.rejected',
      'task.resubmitted',
      'task.approved',
      'task.completed',
    ]);
  });

  test('未驳回的待批任务不能重提，重提不新增任务相位', () => {
    const store = createStore();
    seed(store);
    const manager = createTaskManager({ store });
    const task = manager.assignTask({ characterId: 'ch-1', prompt: '计划' })!;
    manager.startTask(task.id);
    manager.requestApproval(task.id, '第一版');

    expect(manager.resubmitTask(task.id, '直接改写')).toBeNull();
    expect(store.getState().tasks?.[0]).toMatchObject({
      status: 'awaiting_approval',
      plan: '第一版',
    });
    expect(store.getState().tasks?.[0]).not.toHaveProperty('resubmissionCount');
  });
});

describe('契约增补⑧：真实依赖进入任务与工位投影', () => {
  beforeEach(() => resetBus());

  test('task.assign 经 runtime 保留 kind 与归一后的 dependsOn', () => {
    const store = createStore();
    seed(store);
    const task = createTaskManager({ store, createId: (prefix) => `${prefix}_dependent` });
    const stop = createCoreRuntime({ store, task }).start();

    emitCommand({
      type: 'task.assign',
      characterId: 'ch-1',
      prompt: '下游',
      kind: 'development',
      dependsOn: ['upstream', 'upstream', ''],
    });

    expect(store.getState().tasks?.[0]).toMatchObject({
      kind: 'development',
      dependsOn: ['upstream'],
    });
    stop();
  });

  test('依赖归一并进入 MapBoard；上游未完成时下游不亮，完成后点亮', () => {
    const store = createStore();
    seed(store);
    let sequence = 0;
    const manager = createTaskManager({ store, createId: (prefix) => `${prefix}_${++sequence}` });
    const upstream = manager.assignTask({ characterId: 'ch-1', prompt: '上游', kind: 'research' })!;
    const downstream = manager.assignTask({
      characterId: 'ch-1',
      prompt: '下游',
      dependsOn: [upstream.id, upstream.id, ''],
    })!;

    expect(downstream.dependsOn).toEqual([upstream.id]);
    const board = new MapBoard();
    const blocked = board.sync([], [upstream, downstream]).buildings;
    expect(blocked.find((item) => item.id === downstream.id)).toMatchObject({
      dependsOn: [upstream.id],
      stationLit: false,
    });
    expect(blocked.find((item) => item.id === upstream.id)?.stationLit).toBe(true);

    manager.startTask(upstream.id);
    const completed = manager.completeTask(upstream.id, '上游完成')!;
    const currentDownstream = store.getState().tasks?.find((task) => task.id === downstream.id)!;
    const unblocked = board.sync([], [completed, currentDownstream]).buildings;
    expect(unblocked.find((item) => item.id === downstream.id)?.stationLit).toBe(true);
  });
});
