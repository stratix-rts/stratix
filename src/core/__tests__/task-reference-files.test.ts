/**
 * 单测：**参考图（referenceFiles）**在 core 契约与任务快照上的落法（mission_1796617749404_46 · S1）。
 *
 * 本单（S1）只做「入参面」：core 契约声明字段、任务快照声明字段、manager 把字段**原样带过**。
 *   派单命令 → 任务快照的**运行时那一跳**（core/runtime.ts 的 task.assign 分支）属于 S2 的透传链，
 *   本单不碰（见 reports/weak-model/mission_46_reference_files_s1.md 的「偏差」一节）。
 *
 * 输入：真 store + 真 task manager（不打桩 —— 落库形状得是真的）。
 * 输出：jest 断言。
 * 禁止事项：不校验路径合法性（那是宿主端口那一侧的事，core 零 IO —— LAW-2）。
 */

import { resetBus } from '../bus';
import { createTaskManager } from '../task';
import { createQueuedTask } from '../task/machine';
import { createStore, type CoreStore } from '../store';

let seq = 0;

beforeEach(() => {
  seq = 0;
  resetBus();
});

function seedStore(store: CoreStore): void {
  store.setState((state) => ({
    ...state,
    characters: [
      { id: 'ch-1', name: '阿尔法', persona: '冷静', level: 1, experience: 0, agentKind: 'claude-code', skinId: null, externalSessionId: null },
    ],
    units: [
      { id: 'unit_ch-1', name: '阿尔法', status: 'idle', missionId: null, power: 0, characterId: 'ch-1', skinId: null, appearance: null },
    ],
  }));
}

function makeManager(): { manager: ReturnType<typeof createTaskManager>; store: CoreStore } {
  const store = createStore();
  seedStore(store);
  const manager = createTaskManager({ store, createId: (p) => `${p}_${++seq}`, maxTasks: 100 });
  return { manager, store };
}

describe('createQueuedTask：参考图字段（缺省即缺省）', () => {
  test('给了 → 快照上带 referenceFiles（逐条原样）', () => {
    const files = ['/data/textures/a.png', '/data/task-artifacts/b.webp'];
    const task = createQueuedTask({
      id: 'task_x', characterId: 'ch-1', prompt: '干活', createdAt: 5, referenceFiles: files,
    });
    expect(task.referenceFiles).toEqual(files);
  });

  test('不给 → 快照上**没有**这个键（不是 undefined 值 —— 键本身不存在）', () => {
    const task = createQueuedTask({ id: 'task_x', characterId: 'ch-1', prompt: '干活', createdAt: 5 });
    expect('referenceFiles' in task).toBe(false);
  });
});

describe('assignTask：参考图原样带过（core 不解释、不校验）', () => {
  test('给了 → 落进任务快照', () => {
    const { manager, store } = makeManager();
    const files = ['/data/textures/a.png'];

    const task = manager.assignTask({ characterId: 'ch-1', prompt: '干活', referenceFiles: files });

    expect(task?.referenceFiles).toEqual(files);
    expect(store.getState().tasks?.find((t) => t.id === task?.id)?.referenceFiles).toEqual(files);
  });

  test('不给 → 快照上**没有**这个键（旧调用方逐字不变）', () => {
    const { manager, store } = makeManager();

    const task = manager.assignTask({ characterId: 'ch-1', prompt: '干活' });

    expect(task && 'referenceFiles' in task).toBe(false);
    expect(store.getState().tasks?.find((t) => t.id === task?.id)).not.toHaveProperty('referenceFiles');
  });

  test('空数组也原样带过（core 不裁形状 —— 形状由派单前的工具层裁）', () => {
    const { manager } = makeManager();
    const task = manager.assignTask({ characterId: 'ch-1', prompt: '干活', referenceFiles: [] });
    expect(task?.referenceFiles).toEqual([]);
  });

  test('拉取式入队（source = pull）分支同样带过（两处 createQueuedTask 透传口径一致）', () => {
    const { manager } = makeManager();
    const files = ['/data/textures/a.png'];

    const task = manager.assignTask({
      characterId: 'ch-1', prompt: '干活', source: 'pull', referenceFiles: files,
    });

    expect(task?.referenceFiles).toEqual(files);
  });
});
