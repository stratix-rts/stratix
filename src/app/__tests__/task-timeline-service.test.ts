/**
 * 集成测试：**任务生命周期 ⇒ 时间线落盘**（task-214 契约增补④，mission_1796651148231_8）。
 *
 * DAO 层（task-timeline-dao.test.ts）测的是「表本身」；本文件测的是**接线**：
 *   一条生命周期事件 ⇒ 一条时间线条目（类型与事件同名）。
 *
 * 覆盖：
 *   1. queued / awaiting_approval / approved / completed / failed / cancelled / artifacts
 *      七种相位各落一条，且时刻取事件里的契约时刻（不是落库那一刻）。
 *   2. **拉取式任务也落**（终态早退不许把终态那一拍吃掉 —— 时间线少了终态就查不出「这单怎么没的」）。
 *   3. **抛错不绑架任务回路**：时间线口抛错 ⇒ 只记日志，任务快照照落（与 persistTask 同一纪律）。
 *   4. 没注入 persistTimeline ⇒ 服务照跑（缺省 = 不记时间线，不炸）。
 *
 * 总线隔离靠 resetBus()（service 直连 core/bus 单例，与 task-service.test.ts 同一手法）。
 */

import { emitWorldEvent, resetBus } from '../../core/bus';
import { createTaskManager } from '../../core/task';
import { createStore } from '../../core/store';
import type { CharacterTask, CharacterView, DetectedAgent } from '../../core/types';
import { createTaskService } from '../services/task-service';
import type { TaskPersistRecord } from '../services/task-service';
import type { TaskTimelineEntry } from '@stratix-rts/task-engine';

const character: CharacterView = {
  id: 'ch-1',
  name: '阿尔法',
  persona: '冷静的战术分析师。',
  level: 1,
  experience: 0,
  agentKind: 'claude-code',
  skinId: null,
  externalSessionId: null,
};

const detectedClaude: DetectedAgent = {
  kind: 'claude-code',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '2.1.0',
  path: '/usr/local/bin/claude',
};

interface Harness {
  readonly entries: TaskTimelineEntry[];
  readonly persisted: TaskPersistRecord[];
  readonly logs: string[];
  readonly stop: () => void;
}

let idSeq = 0;

/**
 * 起一个只关心「时间线有没有记」的最小服务。
 *
 * @param options.timelineThrows 时间线口是否抛错（模拟落库失败）。
 */
function makeHarness(options: { readonly timelineThrows?: boolean } = {}): Harness {
  resetBus();
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [character],
    detectedAgents: [detectedClaude],
    units: [],
  }));
  const manager = createTaskManager({
    store,
    now: () => 1_700_000_000_000,
    createId: (prefix) => `${prefix}_${++idSeq}`,
  });
  const entries: TaskTimelineEntry[] = [];
  const persisted: TaskPersistRecord[] = [];
  const logs: string[] = [];
  const service = createTaskService({
    getState: () => store.getState(),
    createTransport: () => ({
      spawn: () => ({
        [Symbol.asyncIterator]: async function* (): AsyncGenerator<never> {
          // 永不产出：任务留在 running（不打扰本文件要验的相位）。
        },
      }),
    }),
    taskManager: manager,
    persistTask: (record) => persisted.push(record),
    persistTimeline: (entry) => {
      if (options.timelineThrows) throw new Error('时间线库炸了');
      entries.push(entry);
    },
    logger: (line) => logs.push(line),
  });
  const stop = service.start();
  return { entries, persisted, logs, stop };
}

/** 一条拉取式任务（拉取式 = 不进角色 FIFO ⇒ 事件只落盘不执行，夹具干净）。 */
function pullTask(patch: Partial<CharacterTask> = {}): CharacterTask {
  return {
    id: 'task-1',
    characterId: 'ch-1',
    prompt: '干点活',
    status: 'queued',
    output: '',
    createdAt: 1_700_000_000_000,
    source: 'pull',
    ...patch,
  } as CharacterTask;
}

describe('任务时间线：生命周期事件 ⇒ 一条事件落一条时间线', () => {
  let harness: Harness;

  beforeEach(() => {
    harness = makeHarness();
  });

  afterEach(() => {
    harness.stop();
  });

  test('七种相位各落一条，类型与事件同名', () => {
    const task = pullTask();
    emitWorldEvent({ type: 'task.queued', task });
    emitWorldEvent({ type: 'task.awaiting_approval', task: { ...task, status: 'awaiting_approval' } });
    emitWorldEvent({ type: 'task.approved', task: { ...task, status: 'running', approvedAt: 1_700_000_000_500 } });
    emitWorldEvent({ type: 'task.completed', task: { ...task, status: 'completed', endedAt: 1_700_000_000_900 } });
    emitWorldEvent({
      type: 'task.artifacts',
      task: { ...task, status: 'completed' },
      artifacts: { files: [{ path: 'out.md', added: 3 }], summary: '干完了' },
      at: 1_700_000_001_000,
    });

    expect(harness.entries.map((entry) => entry.type)).toEqual([
      'queued',
      'awaiting_approval',
      'approved',
      'completed',
      'artifacts',
    ]);
    // 任务 id / 角色 id 一路带着（时间线按 task_id 查得到）。
    expect(harness.entries.every((entry) => entry.taskId === 'task-1')).toBe(true);
    expect(harness.entries.every((entry) => entry.characterId === 'ch-1')).toBe(true);
  });

  test('rejected / resubmitted 各落一拍，重提计数进 payload，快照保持待批', () => {
    const task = pullTask({ status: 'awaiting_approval', plan: '第一版' });
    emitWorldEvent({
      type: 'task.rejected',
      task: { ...task, rejectedAt: 1_700_000_000_400 },
    });
    emitWorldEvent({
      type: 'task.resubmitted',
      task: { ...task, plan: '修订版', rejectedAt: 1_700_000_000_400, resubmissionCount: 1 },
    });

    expect(harness.entries.map((entry) => entry.type)).toEqual(['rejected', 'resubmitted']);
    expect(harness.entries[0]?.at).toBe(1_700_000_000_400);
    expect(harness.entries[1]?.payload).toBe('{"resubmissionCount":1}');
    expect(harness.persisted.map((record) => record.status)).toEqual([
      'awaiting_approval',
      'awaiting_approval',
    ]);
    expect(harness.persisted[1]).toMatchObject({
      rejectedAt: 1_700_000_000_400,
      resubmissionCount: 1,
      plan: '修订版',
    });
  });

  test('时刻取事件里的契约时刻（不是落库那一刻）', () => {
    const task = pullTask();
    emitWorldEvent({ type: 'task.queued', task });
    emitWorldEvent({ type: 'task.approved', task: { ...task, status: 'running', approvedAt: 1_700_000_000_500 } });
    emitWorldEvent({ type: 'task.completed', task: { ...task, status: 'completed', endedAt: 1_700_000_000_900 } });

    const byType = new Map(harness.entries.map((entry) => [entry.type, entry.at]));
    expect(byType.get('queued')).toBe(1_700_000_000_000);
    expect(byType.get('approved')).toBe(1_700_000_000_500);
    expect(byType.get('completed')).toBe(1_700_000_000_900);
  });

  test('终态（failed / cancelled）对拉取式任务也落（早退不许吃掉终态那一拍）', () => {
    const task = pullTask();
    emitWorldEvent({ type: 'task.failed', task: { ...task, status: 'failed', endedAt: 1_700_000_000_700 } });
    emitWorldEvent({
      type: 'task.cancelled',
      task: { ...task, status: 'cancelled', cancelledAt: 1_700_000_000_800 },
    });

    expect(harness.entries.map((entry) => entry.type)).toEqual(['failed', 'cancelled']);
    const byType = new Map(harness.entries.map((entry) => [entry.type, entry.at]));
    expect(byType.get('failed')).toBe(1_700_000_000_700);
    expect(byType.get('cancelled')).toBe(1_700_000_000_800);
  });

  test('成果清单事件带载荷（成果清单 = 事件流里的一拍）', () => {
    const task = pullTask();
    emitWorldEvent({
      type: 'task.artifacts',
      task: { ...task, status: 'completed' },
      artifacts: { files: [{ path: 'out.md', added: 3 }], summary: '干完了' },
      at: 1_700_000_001_000,
    });

    expect(harness.entries).toHaveLength(1);
    const entry = harness.entries[0];
    expect(entry?.type).toBe('artifacts');
    expect(entry?.at).toBe(1_700_000_001_000);
    expect(entry?.payload).toContain('out.md');
  });

  test('时间线口抛错 ⇒ 只记日志，任务快照照落（不绑架任务回路）', () => {
    const broken = makeHarness({ timelineThrows: true });
    try {
      const task = pullTask();
      emitWorldEvent({ type: 'task.queued', task });
      // 抛错没有冒到总线（否则整条事件链断掉）。
      expect(broken.logs.some((line) => line.includes('时间线追加抛错'))).toBe(true);
      // 任务快照照落 —— 时间线是附加品，不是任务的前置条件。
      expect(broken.persisted.length).toBeGreaterThan(0);
    } finally {
      broken.stop();
    }
  });

  test('没注入 persistTimeline ⇒ 服务照跑（缺省 = 不记时间线，不炸）', () => {
    resetBus();
    const store = createStore();
    store.setState((state) => ({
      ...state,
      characters: [character],
      detectedAgents: [detectedClaude],
      units: [],
    }));
    const manager = createTaskManager({
      store,
      now: () => 1_700_000_000_000,
      createId: (prefix) => `${prefix}_${++idSeq}`,
    });
    const service = createTaskService({
      getState: () => store.getState(),
      createTransport: () => ({
        spawn: () => ({
          [Symbol.asyncIterator]: async function* (): AsyncGenerator<never> {
            // 不产出
          },
        }),
      }),
      taskManager: manager,
    });
    const stop = service.start();
    try {
      expect(() => emitWorldEvent({ type: 'task.queued', task: pullTask() })).not.toThrow();
    } finally {
      stop();
    }
  });
});
