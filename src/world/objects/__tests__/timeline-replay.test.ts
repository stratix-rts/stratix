/**
 * 单测：**时间线 + 手动摆位 → worldAt(t) 的投影输入**（mission_102「worldAt(t) 读取口：
 * timeline + pinned」）。
 *
 * 覆盖：
 *   ① **timeline 全量并入**：跨天跨任务的事件都进节拍集（圈小会漏画面 —— 这里钉住「全量」）；
 *   ② **pinned 摆位并入**：角色手动摆位压过投影（source='pinned'）；
 *   ③ **建筑手动摆位并入**：手动摆过的建筑用手动坐标（没摆过的照旧用锚点）；
 *   ④ **确定性**：同输入两次 ⇒ 逐字节一致（回放可复现）；
 *   ⑤ **口径不变**：投影仲裁仍只有 pose-projection 一份（实时与回放同函数）。
 *
 * why 建筑锚点用真 MapBoard 造：投影必须复用同一套建筑落位（禁止发明第二份布局）。
 */

import type {
  CharacterTask,
  ManualPlacementRecord,
  MissionView,
  TaskTimelineEntry,
} from '../../../core/types';
import { MapBoard, type MapBuilding } from '../task-building';
import {
  buildReplayProjectionInput,
  taskTimelineToReplayBeats,
  worldAtFromTimeline,
} from '../timeline-replay';

function makeTask(id: string, status: CharacterTask['status'] = 'running'): CharacterTask {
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

function makeMission(id: string): MissionView {
  return { id, title: `区域 ${id}`, phase: 'running', unitIds: [], createdAt: 1 };
}

/** 真板子算出的建筑（投影的锚点来源）。 */
function realBuildings(): readonly MapBuilding[] {
  const board = new MapBoard({ bounds: { x: 0, y: 0, width: 3200, height: 2400 } });
  return board.sync([makeMission('m1')], [makeTask('t1', 'running'), makeTask('t2', 'running')])
    .buildings;
}

/** 时间线条目夹具（core 契约形状）。 */
function entryOf(
  patch: Partial<TaskTimelineEntry> & Pick<TaskTimelineEntry, 'taskId'>
): TaskTimelineEntry {
  const at = patch.at ?? 1_000;
  return {
    characterId: 'ch_a',
    type: 'queued',
    at,
    day: '2023-11-14',
    ...patch,
  };
}

const ENTRIES: readonly TaskTimelineEntry[] = [
  entryOf({ taskId: 't1', type: 'queued', at: 1_000 }),
  entryOf({ taskId: 't1', type: 'started', at: 2_000 }),
  entryOf({ taskId: 't2', type: 'completed', at: 3_000, characterId: 'ch_b' }),
];

const PLACEMENTS: readonly ManualPlacementRecord[] = [
  { scope: 'unit', targetId: 'ch_a', x: 111, y: 222, pinned: true, at: 2_500 },
];

describe('timeline-replay：投影输入的组装', () => {
  test('timeline 全量并入 ⇒ 跨天跨任务的事件都在节拍集里', () => {
    const input = buildReplayProjectionInput({ entries: ENTRIES });
    expect(input.beats).toHaveLength(3);
    expect(input.beats.map((beat) => beat.taskId)).toEqual(['t1', 't1', 't2']);
    // 与既有转换口径一致（同一份转换函数 ⇒ 不另写一套）。
    expect(input.beats).toEqual(taskTimelineToReplayBeats(ENTRIES));
  });

  test('手动摆位并入 ⇒ 角色摆位进手动摆位表（pinned 标记原样带过去）', () => {
    const input = buildReplayProjectionInput({ entries: ENTRIES, placements: PLACEMENTS });
    expect(input.manualPlacements).toEqual([
      { characterId: 'ch_a', x: 111, y: 222, pinned: true },
    ]);
  });

  test('建筑手动摆位并入 ⇒ 覆盖同名建筑的锚点；没摆过的照旧用锚点', () => {
    const buildings = realBuildings();
    const anchor = buildings.find((item) => item.id === 't1');
    const input = buildReplayProjectionInput({
      entries: ENTRIES,
      buildings,
      placements: [
        { scope: 'building', targetId: 't1', x: 999, y: 888, pinned: true, at: 2_500 },
      ],
    });
    const moved = input.buildings.find((item) => item.id === 't1');
    const untouched = input.buildings.find((item) => item.id === 't2');
    expect(moved).toMatchObject({ x: 999, y: 888 });
    expect(untouched?.x).toBe(buildings.find((item) => item.id === 't2')?.x);
    expect(anchor).toBeDefined();
  });
});

describe('timeline-replay：worldAt(t) 的确定性', () => {
  const buildings = realBuildings();

  test('同输入两次 ⇒ 快照逐字节一致（回放可复现）', () => {
    const input = buildReplayProjectionInput({
      entries: ENTRIES,
      placements: PLACEMENTS,
      buildings,
    });
    const first = worldAtFromTimeline(2_500, input);
    const second = worldAtFromTimeline(2_500, input);
    expect(Buffer.from(JSON.stringify(second))).toEqual(Buffer.from(JSON.stringify(first)));
  });

  test('手动摆位压过投影（pinned 优先，相位仍按事件走）', () => {
    const input = buildReplayProjectionInput({
      entries: ENTRIES,
      placements: PLACEMENTS,
      buildings,
    });
    const snapshot = worldAtFromTimeline(2_500, input);
    const actor = snapshot.units.find((unit) => unit.characterId === 'ch_a');
    expect(actor).toMatchObject({ x: 111, y: 222, source: 'pinned', phase: 'running' });
  });

  test('没手动摆位 ⇒ 照旧走投影（设施锚点）；口径仍是 pose-projection 那一份', () => {
    const input = buildReplayProjectionInput({ entries: ENTRIES, buildings });
    const snapshot = worldAtFromTimeline(2_500, input);
    const actor = snapshot.units.find((unit) => unit.characterId === 'ch_a');
    expect(actor?.source).toBe('projected');
    const anchor = buildings.find((item) => item.id === 't1');
    expect(actor?.x).toBe(anchor?.x);
  });

  test('timeline 全量并入后 ⇒ 另一条任务的事件也进画面（漏一拍 = 少一段）', () => {
    const input = buildReplayProjectionInput({ entries: ENTRIES, buildings });
    const snapshot = worldAtFromTimeline(3_500, input);
    expect(snapshot.units.map((unit) => unit.characterId)).toEqual(['ch_a', 'ch_b']);
    const other = snapshot.units.find((unit) => unit.characterId === 'ch_b');
    expect(other?.phase).toBe('completed');
  });
});
