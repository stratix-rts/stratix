/**
 * D1 后 failed / cancelled 仍是 core 的不同终态，但不再进入建筑表现模型。
 * 本文件保留任务域终态回归，并逐相位钉住静态设施输出。
 *
 * @jest-environment node
 */

import { createStore } from '../../../core/store';
import { createTaskManager } from '../../../core/task';
import type { CharacterTask } from '../../../core/types';
import { MapBoard } from '../task-building';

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

describe('表现层：终态语义留在 core，建筑保持静态', () => {
  test('failed 任务保留工位锚点，但建筑模型没有 failed 位', () => {
    const result = new MapBoard().sync([], [makeTask('t-failed', 'failed')]);
    expect(result.buildings[0]).toMatchObject({ id: 't-failed', facilityType: 'workshop' });
    expect(result.buildings[0]).not.toHaveProperty('failed');
    expect(result.facilities[0]).not.toHaveProperty('failed');
  });

  test('cancelled 任务保留工位锚点，但建筑模型没有 cancelled 位', () => {
    const result = new MapBoard().sync([], [makeTask('t-cancelled', 'cancelled')]);
    expect(result.buildings[0]).toMatchObject({ id: 't-cancelled', facilityType: 'workshop' });
    expect(result.buildings[0]).not.toHaveProperty('cancelled');
    expect(result.facilities[0]).not.toHaveProperty('cancelled');
  });

  test('四种非失败相位与两种终态共用同一套建筑字段', () => {
    const statuses = ['queued', 'running', 'awaiting_approval', 'completed'] as const;
    const allStatuses: readonly CharacterTask['status'][] = [...statuses, 'failed', 'cancelled'];
    const results = allStatuses.map((status) =>
      new MapBoard().sync([], [makeTask(`t-${status}`, status)])
    );
    for (const result of results) {
      expect(Object.keys(result.buildings[0]).sort()).toEqual([
        'facilityType', 'id', 'regionId', 'stationLit', 'x', 'y',
      ]);
      expect(Object.keys(result.facilities[0]).sort()).toEqual([
        'facilityType', 'id', 'regionId', 'x', 'y',
      ]);
    }
  });

  test('MapBoard.sync：失败、取消、运行混排只产生一栋去重设施', () => {
    const result = new MapBoard().sync(
      [],
      [makeTask('t-failed', 'failed'), makeTask('t-cancelled', 'cancelled'), makeTask('t-running', 'running')],
    );
    expect(result.buildings.map((building) => building.id)).toEqual([
      't-cancelled', 't-failed', 't-running',
    ]);
    expect(result.facilities).toHaveLength(1);
    expect(result.facilities[0].facilityType).toBe('workshop');
  });

  test('失败、取消、完成、排队的设施输出不含四色窗光字段', () => {
    for (const status of ['failed', 'cancelled', 'completed', 'queued'] as const) {
      const result = new MapBoard().sync([], [makeTask(`t-${status}`, status)]);
      expect(result.buildings[0]).not.toHaveProperty('windowLight');
      expect(result.facilities[0]).not.toHaveProperty('windowLight');
    }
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
          id: 'unit_ch-1', name: '阿尔法', status: 'idle', missionId: null, power: 0,
          characterId: 'ch-1', skinId: null, appearance: null,
        },
      ],
    }));
    const manager = createTaskManager({ store, now: () => 1_700_000_000_000 });
    const task = manager.assignTask({ characterId: 'ch-1', prompt: '写个函数' });
    expect(task).not.toBeNull();
    expect(manager.cancelTask(task!.id).ok).toBe(true);
    expect(manager.approveTask(task!.id)).toBeNull();
    expect(manager.startTask(task!.id)).toBeNull();
    const after = store.getState().tasks?.find((item) => item.id === task!.id);
    expect(after?.status).toBe('cancelled');
    const result = new MapBoard().sync([], [after as CharacterTask]);
    expect(result.buildings[0]).not.toHaveProperty('state');
    expect(result.buildings[0]).not.toHaveProperty('cancelled');
    expect(result.facilities[0].facilityType).toBe('workshop');
  });
});
