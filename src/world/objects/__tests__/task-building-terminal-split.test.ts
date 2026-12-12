/**
 * 单测：**表现层把 failed 与 cancelled 拆开**（task-214 契约增补③，mission_1796651148231_8）。
 *
 * why 这条要单独立文件：此前 `MapBuilding.failed` 把「失败」与「取消」并成一个布尔 ——
 *   表现层因此分不出「出了问题」与「不做了」（红的叉 vs 灰的叉不是一回事）。
 *   拆开只动**表现映射**，任务域的终态语义一个字不许改 —— 本文件把这条边界钉住。
 *
 * 覆盖：
 *   1. buildingFailed **只认 failed**；buildingCancelled **只认 cancelled**（两个布尔互斥）。
 *   2. MapBoard.sync 出来的建筑，failed / cancelled 两位各自如实反映任务相位。
 *   3. 窗光四态仍分得清失败（danger）与取消（cancelled）。
 *   4. **任务域终态语义没被动过**：cancelled 仍是终态（不可批准、不可重启），
 *      表现层也不把它映射成「施工中」（仍是地基）。
 *
 * @jest-environment node
 */

import { createStore } from '../../../core/store';
import { createTaskManager } from '../../../core/task';
import type { CharacterTask } from '../../../core/types';
import {
  MapBoard,
  buildingCancelled,
  buildingFailed,
  buildingStateFor,
  windowLightStateFor,
} from '../task-building';

function makeTask(id: string, status: CharacterTask['status']): CharacterTask {
  return {
    id,
    characterId: `char-${id}`,
    prompt: `任务 ${id}`,
    status,
    createdAt: 1,
    startedAt: null,
    endedAt: null,
    output: '',
    missionId: null,
  };
}

describe('③ 表现层：failed 与 cancelled 拆成两个布尔', () => {
  test('failed ⇒ 只有 failed 位翻真', () => {
    const task = makeTask('t-failed', 'failed');
    expect(buildingFailed(task)).toBe(true);
    expect(buildingCancelled(task)).toBe(false);
  });

  test('cancelled ⇒ 只有 cancelled 位翻真（**不是**失败）', () => {
    const task = makeTask('t-cancelled', 'cancelled');
    expect(buildingFailed(task)).toBe(false);
    expect(buildingCancelled(task)).toBe(true);
  });

  test('非终态 ⇒ 两个位都是 false（互斥）', () => {
    for (const status of ['queued', 'running', 'awaiting_approval', 'completed'] as const) {
      const task = makeTask(`t-${status}`, status);
      expect(buildingFailed(task)).toBe(false);
      expect(buildingCancelled(task)).toBe(false);
    }
  });

  test('MapBoard.sync：建筑的两个位各自如实反映相位', () => {
    const board = new MapBoard();
    const result = board.sync(
      [],
      [makeTask('t-failed', 'failed'), makeTask('t-cancelled', 'cancelled'), makeTask('t-running', 'running')],
    );
    const byId = new Map(result.buildings.map((building) => [building.id, building]));

    const failed = byId.get('t-failed');
    expect(failed?.failed).toBe(true);
    expect(failed?.cancelled).toBe(false);
    expect(failed?.state).toBe('foundation');

    const cancelled = byId.get('t-cancelled');
    expect(cancelled?.failed).toBe(false);
    expect(cancelled?.cancelled).toBe(true);
    expect(cancelled?.state).toBe('foundation');

    const running = byId.get('t-running');
    expect(running?.failed).toBe(false);
    expect(running?.cancelled).toBe(false);
    expect(running?.state).toBe('building');
  });

  test('窗光四态仍分得清失败（danger）与取消（cancelled）', () => {
    expect(windowLightStateFor(makeTask('t-failed', 'failed'))).toBe('danger');
    expect(windowLightStateFor(makeTask('t-cancelled', 'cancelled'))).toBe('cancelled');
    expect(windowLightStateFor(makeTask('t-done', 'completed'))).toBe('success');
    expect(windowLightStateFor(makeTask('t-queued', 'queued'))).toBe('progress');
  });

  test('任务域终态语义没被动过：cancelled 仍是终态（不可批准 / 不可重启）', () => {
    const store = createStore();
    store.setState((state) => ({
      ...state,
      characters: [
        { id: 'ch-1', name: '阿尔法', persona: '冷静', level: 1, experience: 0, agentKind: 'claude-code' },
      ],
      units: [
        {
          id: 'unit_ch-1',
          name: '阿尔法',
          status: 'idle',
          missionId: null,
          power: 0,
          characterId: 'ch-1',
          skinId: null,
          appearance: null,
        },
      ],
    }));
    const manager = createTaskManager({ store, now: () => 1_700_000_000_000 });
    const task = manager.assignTask({ characterId: 'ch-1', prompt: '写个函数' });
    expect(task).not.toBeNull();

    const cancelled = manager.cancelTask(task!.id);
    expect(cancelled.ok).toBe(true);

    // 终态：批准被拒、重启被拒（终态规则一个字没改）。
    expect(manager.approveTask(task!.id)).toBeNull();
    expect(manager.startTask(task!.id)).toBeNull();
    const after = store.getState().tasks?.find((item) => item.id === task!.id);
    expect(after?.status).toBe('cancelled');
    // 表现层也不把它映射成「施工中」。
    expect(buildingStateFor(after as CharacterTask)).toBe('foundation');
    expect(buildingCancelled(after as CharacterTask)).toBe(true);
  });
});
