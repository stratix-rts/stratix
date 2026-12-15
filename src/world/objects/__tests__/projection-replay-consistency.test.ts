/**
 * §九-⑥ / §十一：同事件集跨调用时机可复现；实时与回放共用位置投影。
 */

import type {
  CharacterTask,
  ManualPlacementRecord,
  MissionView,
  ReplayBeat,
  TaskTimelineEntry,
} from '../../../core/types';
import {
  baseStandbyPosition,
  unitPoseAt,
  unitPoseForTasks,
} from '../pose-projection';
import { MapBoard, type MapBuilding } from '../task-building';
import {
  buildReplayProjectionInput,
  worldAtFromTimeline,
  type ReplayProjectionInput,
} from '../timeline-replay';

const DAY_ONE = Date.UTC(2026, 11, 13, 23, 59, 58);
const DAY_TWO = Date.UTC(2026, 11, 14, 0, 0, 2);
const CALLER_NOW = Date.UTC(2026, 11, 15, 12, 0, 0);

function makeTask(id: string, status: CharacterTask['status'] = 'running'): CharacterTask {
  return {
    id,
    characterId: 'ch_huilan',
    prompt: `任务 ${id}`,
    status,
    createdAt: DAY_ONE,
    startedAt: status === 'queued' ? null : DAY_ONE + 1_000,
    endedAt: status === 'completed' ? DAY_TWO + 1_000 : null,
    output: '',
    missionId: null,
  };
}

function realBuildings(): readonly MapBuilding[] {
  const mission: MissionView = { id: 'm1', title: '区域 m1', phase: 'running', unitIds: [], createdAt: 1 };
  const board = new MapBoard({ bounds: { x: 0, y: 0, width: 3200, height: 2400 } });
  return board.sync([mission], [makeTask('t1')]).buildings;
}

type CharacterReplayBeat = ReplayBeat & {
  readonly characterId: string;
  readonly taskId: string;
};

const EVENTS: readonly CharacterReplayBeat[] = [
  {
    at: DAY_ONE,
    kind: 'spawn',
    characterId: 'ch_huilan',
    taskId: 't1',
    taskStatus: 'queued',
  },
  {
    at: DAY_ONE + 1_000,
    kind: 'work',
    characterId: 'ch_huilan',
    taskId: 't1',
    taskStatus: 'running',
  },
  {
    at: DAY_TWO,
    kind: 'work',
    characterId: 'ch_huilan',
    taskId: 't1',
    taskStatus: 'awaiting_approval',
  },
  {
    at: DAY_TWO + 1_000,
    kind: 'done',
    characterId: 'ch_huilan',
    taskId: 't1',
    taskStatus: 'completed',
  },
];

const PINNED: readonly ManualPlacementRecord[] = [
  { scope: 'unit', targetId: 'ch_huilan', x: 111, y: 222, pinned: true, at: DAY_ONE + 1_500 },
];

function entryOf(beat: CharacterReplayBeat, day: string): TaskTimelineEntry {
  const type: TaskTimelineEntry['type'] = beat.taskStatus === 'completed'
    ? 'completed'
    : beat.taskStatus === 'awaiting_approval'
      ? 'awaiting_approval'
      : beat.taskStatus === 'running'
        ? 'started'
        : 'queued';
  return {
    at: beat.at,
    day,
    type,
    characterId: beat.characterId,
    taskId: beat.taskId,
  };
}

const ENTRIES: readonly TaskTimelineEntry[] = EVENTS.map((beat) =>
  entryOf(beat, beat.at < DAY_TWO ? '2026-12-13' : '2026-12-14'));

function inputWith(placements: readonly ManualPlacementRecord[] = []): ReplayProjectionInput {
  return buildReplayProjectionInput({ entries: ENTRIES, placements, buildings: realBuildings() });
}

function expectStableAtDifferentCallerTimes<T>(read: () => T): void {
  jest.useFakeTimers({ now: CALLER_NOW });
  try {
    const first = read();
    jest.setSystemTime(CALLER_NOW + 6 * 60 * 60 * 1_000);
    const second = read();
    expect(second).toEqual(first);
  } finally {
    jest.useRealTimers();
  }
}

const cases = [
  {
    name: 'pinned 摆位',
    at: DAY_ONE + 1_500,
    input: () => inputWith(PINNED),
  },
  {
    name: '任务状态事件',
    at: DAY_TWO + 500,
    input: () => inputWith(),
  },
  {
    name: '跨天时刻',
    at: DAY_TWO + 2_000,
    input: () => inputWith(),
  },
];

describe('§九-⑥ 同一事件集在不同调用时机 deep-equal', () => {
  test.each(cases)('unitPoseAt：$name', ({ at, input }) => {
    const projection = input();
    expectStableAtDifferentCallerTimes(() => unitPoseAt(
      'ch_huilan',
      at,
      projection.beats,
      projection.manualPlacements,
      projection.buildings,
    ));
  });

  test.each(cases)('timeline-replay：$name', ({ at, input }) => {
    const projection = input();
    expectStableAtDifferentCallerTimes(() => worldAtFromTimeline(at, projection));
  });
});

describe('§十一 位置即状态：实时与回放共用投影', () => {
  test('running 实时与回放同工位；完成后跨天回固定 idle 落位且不随机漫游', () => {
    const buildings = realBuildings();
    const runningTask = makeTask('t1', 'running');
    const runningAt = runningTask.startedAt!;
    const runningInput = inputWith();
    const liveRunning = unitPoseForTasks('ch_huilan', [runningTask], buildings);
    const replayRunning = worldAtFromTimeline(runningAt, runningInput).units[0];
    expect(liveRunning).toEqual(unitPoseAt('ch_huilan', runningAt, [{
      at: runningAt,
      kind: 'work',
      characterId: 'ch_huilan',
      taskId: 't1',
      taskStatus: 'running',
    }], [], buildings));
    expect(replayRunning).toMatchObject({ ...liveRunning, characterId: 'ch_huilan' });

    const completedTask = makeTask('t1', 'completed');
    const completedAt = completedTask.endedAt!;
    const random = jest.spyOn(Math, 'random');
    try {
      const liveIdle = unitPoseForTasks('ch_huilan', [completedTask], buildings);
      const replayIdle = worldAtFromTimeline(completedAt, runningInput).units[0];
      expect(liveIdle).toEqual({
        ...baseStandbyPosition('ch_huilan'),
        source: 'projected',
        phase: 'completed',
        posture: 'idle',
      });
      expect(replayIdle).toMatchObject({ ...liveIdle, characterId: 'ch_huilan' });
      expect(unitPoseForTasks('ch_huilan', [], buildings)).toMatchObject({
        ...baseStandbyPosition('ch_huilan'),
        posture: 'idle',
      });
      expect(unitPoseAt('ch_huilan', completedAt + 60_000, EVENTS, [], buildings))
        .toEqual(unitPoseAt('ch_huilan', completedAt, EVENTS, [], buildings));
      expect(random).not.toHaveBeenCalled();
    } finally {
      random.mockRestore();
    }
  });
});
