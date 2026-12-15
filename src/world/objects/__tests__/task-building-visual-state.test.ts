import type { CharacterTask } from '../../../core/types';
import { MapBoard } from '../task-building';

function task(status: CharacterTask['status']): CharacterTask {
  return {
    id: `task-${status}`,
    characterId: 'character-1',
    prompt: '投影任务相位',
    status,
    createdAt: 1,
    startedAt: null,
    endedAt: null,
    output: '',
    missionId: null,
  };
}

describe('任务相位不再进入建筑合成器状态', () => {
  test.each([
    ['queued'], ['running'], ['awaiting_approval'], ['completed'], ['failed'], ['cancelled'],
  ] as const)('%s 不产生任何建筑视觉状态字段', (status) => {
    const result = new MapBoard().sync([], [task(status)]);
    expect(result.facilities).toHaveLength(1);
    expect(result.facilities[0]).toEqual({
      id: 'stratix:region:unassigned:facility:workshop',
      regionId: 'stratix:region:unassigned',
      x: result.buildings[0].x,
      y: result.buildings[0].y,
      facilityType: 'workshop',
    });
  });

  test('历史任务与当前任务混排也只产生去重后的设施', () => {
    const result = new MapBoard().sync([], [task('queued'), task('completed')]);
    expect(result.buildings).toHaveLength(2);
    expect(result.facilities).toHaveLength(1);
    for (const building of result.buildings) expect(building).not.toHaveProperty('visualState');
  });
});
