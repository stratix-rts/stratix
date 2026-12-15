/**
 * §九-⑥ / §十一：同事件集跨调用时机可复现；实时与回放共用位置投影。
 *
 * @since task_1797298183459_10（R4）：§九-② 三档优先级各档纳入「同事件集两次回放一致」
 *   断言 —— 事件档 / 快照兜底档 / 双缺省底各有专属夹具（扩展本文件，不另立重复守卫）：
 *   ① 事件档：既有三例（pinned / 状态事件 / 跨天）+ 事件覆盖板相位的表驱动例；
 *   ② 快照兜底档：建筑板相位在**零事件 / 事件不相干**两种情况下都要兜得住且两次一致
 *      （六相位 × 两情形表驱动 —— R3 误标 phaseSource 的回归钉子在此）；
 *   ③ 双缺省底：板相位与事件都缺 ⇒ 「排队中」且两次一致。
 */

import type { TaskPhaseKey } from '../../appearance/phase-animation';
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

/**
 * 手工工位夹具：保留六相位输入作对照，建筑模型本身不再保存相位。
 */
function boardBuilding(id: string, _phase: TaskPhaseKey): MapBuilding {
  return {
    id,
    regionId: 'r_fixed',
    x: 800,
    y: 600,
  };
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

describe('D1 静态设施：不同历史相位与事件集均保持一致', () => {
  const BOARD_PHASES = ['queued', 'running', 'awaiting_approval', 'completed', 'failed', 'cancelled'] as const;
  const TAIL_AT = DAY_TWO + 2_000;

  interface TierCase {
    readonly name: string;
    readonly boardPhase: TaskPhaseKey;
    readonly withEntries: boolean;
    readonly at: number;
  }

  const tierCases: readonly TierCase[] = [
    ...BOARD_PHASES.flatMap((boardPhase): readonly TierCase[] => [
      {
        name: `历史相位 ${boardPhase}、零事件 ⇒ 静态设施一致`,
        boardPhase,
        withEntries: false,
        at: TAIL_AT,
      },
      {
        name: `历史相位 ${boardPhase}、事件不相干 ⇒ 静态设施一致`,
        boardPhase,
        withEntries: true,
        at: TAIL_AT,
      },
    ]),
    ...BOARD_PHASES.map((boardPhase): TierCase => ({
      name: `历史相位 ${boardPhase} 叠加完工事件 ⇒ 建筑仍不含相位`,
      boardPhase,
      withEntries: true,
      at: DAY_TWO + 1_000,
    })),
  ];

  test.each(tierCases)('$name：两次回放 deep-equal', (c) => {
    const buildings = [boardBuilding('t1', c.boardPhase)];
    const input = buildReplayProjectionInput({
      entries: c.withEntries ? ENTRIES : [],
      buildings,
    });
    const snapshot = () => worldAtFromTimeline(c.at, input);
    expectStableAtDifferentCallerTimes(snapshot);
    const pose = snapshot().buildings[0];
    expect(pose).toMatchObject({
      id: 'r_fixed:facility:workshop',
      x: 800,
      y: 600,
      facilityType: 'workshop',
    });
    expect(pose).not.toHaveProperty('phaseSource');
    expect(pose).not.toHaveProperty('phase');
    expect(pose).not.toHaveProperty('state');
  });

  test('事件档两次回放逐字节一致（含版本旁路字段）', () => {
    const input = inputWith();
    const at = DAY_TWO + 500;
    expectStableAtDifferentCallerTimes(() => worldAtFromTimeline(at, input));
  });

  test('角色相位三档可见性：事件档按事件、零事件回「排队中」底（快照兜底档无角色快照面）', () => {
    const projection = inputWith();
    // 事件档：≤t 的最后一条状态事件生效。
    expect(unitPoseAt('ch_huilan', DAY_TWO + 500, projection.beats).phase).toBe('awaiting_approval');
    // 双缺省底：无事件无快照 ⇒ 「排队中」。
    expect(unitPoseAt('ch_huilan', DAY_TWO + 2_000, []).phase).toBe('queued');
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
