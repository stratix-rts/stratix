import type { CharacterTask } from '../../../core/types';
import { MapBoard, buildingVisualStateFor } from '../task-building';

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

describe('任务相位 → 建筑合成器六态纯投影', () => {
  test.each([
    ['queued', 'foundation'],
    ['running', 'construction'],
    ['awaiting_approval', 'construction'],
    ['completed', 'complete'],
    ['failed', 'damaged'],
    ['cancelled', 'abandoned'],
  ] as const)('%s ⇒ %s', (status, visualState) => {
    expect(buildingVisualStateFor(task(status))).toBe(visualState);
  });

  test('MapBoard 只携带投影字段，不为 hidden 编造任务状态', () => {
    const result = new MapBoard().sync([], [task('queued'), task('completed')]);
    const byId = new Map(result.buildings.map((building) => [building.id, building]));
    expect(byId.get('task-queued')?.visualState).toBe('foundation');
    expect(byId.get('task-completed')?.visualState).toBe('complete');
  });
});
