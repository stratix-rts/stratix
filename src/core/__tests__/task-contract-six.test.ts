/**
 * 单测：**core 契约增补六条**（task-214，mission_1796651148231_8）—— ①②⑤ 落在 core 契约面，
 * ④ 的落盘面另见 task-timeline-dao.test.ts，③ 见 world/objects/__tests__/，⑥ 见 hud/__tests__/。
 *
 * 覆盖：
 *   ① `CharacterTask.kind` —— 词表由项目类型包定义（core 只带过字符串）；缺省按「通用工坊」归一；
 *      **绝不用 prompt 猜类型**（同样的 prompt 不因措辞而变类型）。
 *   ② `approvedAt` / `cancelledAt` —— 批准 / 取消的时刻进契约；awaiting_approval / approved /
 *      cancelled 三条事件照旧发出（事件面在，事件时刻在）。
 *   ⑤ artifacts 升为正式契约 —— 完成时带清单 ⇒ 契约字段有值 + 另发一条「成果清单事件」。
 *   向后兼容：旧数据（缺 kind / approvedAt / cancelledAt / artifacts）读出来不炸、缺省即缺省。
 */

import { onWorldEvent, resetBus } from '../bus';
import { createStore, type CoreStore } from '../store';
import {
  DEFAULT_TASK_KIND,
  resolveTaskKind,
  type CharacterTask,
  type TaskArtifacts,
  type WorldEvent,
} from '../types';
import { createTaskManager, type TaskManager } from '../task';

type TaskEvent = Extract<WorldEvent, { type: `task.${string}` }>;

/** 可拨的时钟：manager 的时刻来源（批准 / 取消 / 完成都取它）。 */
function clock(): { now: () => number; tick: (ms: number) => void } {
  let at = Date.now();
  return { now: () => at, tick: (ms) => { at += ms; } };
}

/** 带一个角色（及其单位）的初始状态。 */
function seedStore(store: CoreStore): void {
  store.setState((state) => ({
    ...state,
    characters: [
      { id: 'ch-1', name: '阿尔法', persona: '冷静', level: 1, experience: 0, agentKind: 'claude-code' },
    ],
    units: [
      { id: 'unit_ch-1', name: '阿尔法', status: 'idle', missionId: null, power: 0, characterId: 'ch-1', skinId: null, appearance: null },
    ],
  }));
}

function makeManager(store: CoreStore, now: () => number): TaskManager {
  return createTaskManager({ store, now });
}

beforeEach(() => {
  resetBus();
});

// ============================================================================
// ① kind：任务类型（词表由项目类型包定义，core 只带过）
// ============================================================================

describe('① CharacterTask.kind：类型由项目类型包给出，core 只带过', () => {
  test('派单带 kind ⇒ 快照原样带上（core 不解释、不校验词表）', () => {
    const store = createStore();
    seedStore(store);
    const manager = makeManager(store, clock().now);
    const task = manager.assignTask({ characterId: 'ch-1', prompt: '写个函数', kind: 'development' });
    expect(task?.kind).toBe('development');
  });

  test('没给 kind ⇒ 快照不带这个键（缺省即缺省；读口按 resolveTaskKind 归一）', () => {
    const store = createStore();
    seedStore(store);
    const manager = makeManager(store, clock().now);
    const task = manager.assignTask({ characterId: 'ch-1', prompt: '写个函数' });
    expect(task).not.toBeNull();
    expect(task && 'kind' in task).toBe(false);
    expect(resolveTaskKind(task?.kind)).toBe(DEFAULT_TASK_KIND);
  });

  test('缺省归一是**固定回落**（通用工坊），不是按 prompt 猜类型', () => {
    // 同一段 prompt、同样的措辞 ⇒ 同一个类型；换措辞也不改类型（没有「猜」这一步）。
    expect(resolveTaskKind(undefined)).toBe(DEFAULT_TASK_KIND);
    expect(resolveTaskKind('')).toBe(DEFAULT_TASK_KIND);
    expect(resolveTaskKind('   ')).toBe(DEFAULT_TASK_KIND);
    expect(resolveTaskKind(null)).toBe(DEFAULT_TASK_KIND);
    expect(resolveTaskKind('teaching')).toBe('teaching');
  });

  test('旧数据（没有 kind 键）读出来不炸：归一即通用工坊', () => {
    const legacy = {
      id: 'task_legacy',
      characterId: 'ch-1',
      prompt: '老任务',
      status: 'queued',
      createdAt: 1,
      startedAt: null,
      endedAt: null,
      output: '',
    } as unknown as CharacterTask;
    expect(resolveTaskKind(legacy.kind)).toBe(DEFAULT_TASK_KIND);
    expect(() => JSON.stringify(legacy)).not.toThrow();
  });
});

// ============================================================================
// ② approvedAt / cancelledAt：批准 / 取消的时刻进契约
// ============================================================================

describe('② approvedAt / cancelledAt：批准 / 取消的时刻落在契约里', () => {
  test('批准 → approvedAt = 批准那一刻；事件照旧发 task.approved', () => {
    const store = createStore();
    seedStore(store);
    const time = clock();
    const manager = makeManager(store, time.now);
    const events: TaskEvent[] = [];
    onWorldEvent((event) => {
      if (event.type.startsWith('task.')) events.push(event as TaskEvent);
    });

    const task = manager.assignTask({ characterId: 'ch-1', prompt: '写个函数' });
    expect(task).not.toBeNull();
    manager.startTask(task!.id);
    manager.requestApproval(task!.id, '计划：先写测试');
    time.tick(500);
    const approved = manager.approveTask(task!.id);

    expect(approved?.approvedAt).toBe(time.now());
    expect(approved?.status).toBe('running');
    expect(events.map((event) => event.type)).toContain('task.approved');
    expect(events.map((event) => event.type)).toContain('task.awaiting_approval');
  });

  test('取消 → cancelledAt = 取消那一刻；事件照旧发 task.cancelled', () => {
    const store = createStore();
    seedStore(store);
    const time = clock();
    const manager = makeManager(store, time.now);
    const events: TaskEvent[] = [];
    onWorldEvent((event) => {
      if (event.type.startsWith('task.')) events.push(event as TaskEvent);
    });

    const task = manager.assignTask({ characterId: 'ch-1', prompt: '写个函数' });
    time.tick(300);
    const outcome = manager.cancelTask(task!.id);

    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.task.cancelledAt).toBe(time.now());
      expect(outcome.task.status).toBe('cancelled');
    }
    expect(events.map((event) => event.type)).toContain('task.cancelled');
  });

  test('没批准 / 没取消过的任务 ⇒ 两个时刻都是 undefined（老数据按缺省，不炸）', () => {
    const store = createStore();
    seedStore(store);
    const manager = makeManager(store, clock().now);
    const task = manager.assignTask({ characterId: 'ch-1', prompt: '写个函数' });
    expect(task?.approvedAt).toBeUndefined();
    expect(task?.cancelledAt).toBeUndefined();
  });
});

// ============================================================================
// ⑤ artifacts：升为正式契约 + 成果清单事件
// ============================================================================

describe('⑤ artifacts：正式契约字段 + 成果清单事件', () => {
  const artifacts: TaskArtifacts = {
    files: [{ path: 'src/a.ts', added: 12, removed: 3 }],
    summary: '写了一个函数',
  };

  test('完成时带成果物 ⇒ 契约字段有值 + 另发一条 task.artifacts 事件', () => {
    const store = createStore();
    seedStore(store);
    const manager = makeManager(store, clock().now);
    const events: TaskEvent[] = [];
    onWorldEvent((event) => {
      if (event.type.startsWith('task.')) events.push(event as TaskEvent);
    });

    const task = manager.assignTask({ characterId: 'ch-1', prompt: '写个函数' });
    manager.startTask(task!.id);
    const finished = manager.completeTask(task!.id, '干完了', artifacts);

    expect(finished?.artifacts).toEqual(artifacts);
    const artifactEvents = events.filter((event) => event.type === 'task.artifacts');
    expect(artifactEvents).toHaveLength(1);
    const payload = artifactEvents[0] as Extract<WorldEvent, { type: 'task.artifacts' }>;
    expect(payload.artifacts).toEqual(artifacts);
    expect(payload.task.artifacts).toEqual(artifacts);
    // 完成事件仍在（成果清单是**另加**的一拍，不是替身）。
    expect(events.map((event) => event.type)).toContain('task.completed');
  });

  test('不带成果物 ⇒ 不发成果清单事件（没东西可宣布就不造一拍）', () => {
    const store = createStore();
    seedStore(store);
    const manager = makeManager(store, clock().now);
    const events: TaskEvent[] = [];
    onWorldEvent((event) => {
      if (event.type.startsWith('task.')) events.push(event as TaskEvent);
    });

    const task = manager.assignTask({ characterId: 'ch-1', prompt: '写个函数' });
    manager.startTask(task!.id);
    const finished = manager.completeTask(task!.id, '干完了');

    expect(finished?.artifacts).toBeUndefined();
    expect(events.map((event) => event.type)).not.toContain('task.artifacts');
  });

  test('旧数据（没有 artifacts 键）⇒ 契约字段缺省即无成果物，不炸', () => {
    const legacy = {
      id: 'task_legacy',
      characterId: 'ch-1',
      prompt: '老任务',
      status: 'completed',
      createdAt: 1,
      startedAt: 2,
      endedAt: 3,
      output: '干完了',
    } as unknown as CharacterTask;
    expect(legacy.artifacts).toBeUndefined();
  });
});

// ============================================================================
// 命令面回归：契约增补不动状态机终态规则
// ============================================================================

describe('回归：终态规则与门禁未被契约增补放宽', () => {
  test('running 不可排队取消（非终态规则未动）', () => {
    const store = createStore();
    seedStore(store);
    const manager = makeManager(store, clock().now);
    const task = manager.assignTask({ characterId: 'ch-1', prompt: '写个函数' });
    manager.startTask(task!.id);
    const outcome = manager.cancelTask(task!.id);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.code).toBe('not-queued');
  });

  test('approve 命令仍只在 awaiting_approval 相位生效', () => {
    const store = createStore();
    seedStore(store);
    const manager = makeManager(store, clock().now);
    const task = manager.assignTask({ characterId: 'ch-1', prompt: '写个函数' });
    expect(manager.approveTask(task!.id)).toBeNull();
    // 未挂起 ⇒ 批准被拒 ⇒ 相位与时刻都没被写脏。
    const after = store.getState().tasks?.find((item) => item.id === task!.id);
    expect(after?.status).toBe('queued');
    expect(after?.approvedAt).toBeUndefined();
  });
});
