/**
 * 单测：**站位纯投影与整图快照**（mission_1796651148231_9）。
 *
 * 覆盖 SPEC 的五条验收点：
 *   ① pinned 优先 —— 用户手动摆位压过投影；
 *   ② 投影随事件变化 —— 派发前 / 派发后 / 完工后，站位与相位都跟着事件走；
 *   ③ 刷新幂等 —— 同输入必同输出（重算不会漂）；
 *   ④ 60s 采样压缩 —— 60 秒网格取帧，跳过与前一帧全同的帧；
 *   ⑤ pinned 列迁移 —— 老库补列、存量行归「非手动」、标记写入可读回。
 *
 * why 建筑锚点用真 MapBoard 造（而不是手搓坐标）：
 *   投影必须复用**同一套**建筑落位（禁止发明第二份布局）——
 *   用真板子跑一遍，锚点对不上就是回归。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { CharacterTask, MissionView, Point, ReplayBeat } from '../../../core/types';
import { PHASE_SPECS } from '../../appearance/phase-animation';
import { BUILDING_SIZE, MapBoard, type FacilityType, type MapBuilding } from '../task-building';
import {
  POSE_SAMPLE_GRID_MS,
  baseStandbyPosition,
  facilityStationPosition,
  sample60s,
  unitPoseAt,
  unitPoseForTasks,
  worldAt,
  type FacilityGeometry,
  type FacilityOrientation,
  type ManualPlacement,
} from '../pose-projection';
import { StratixDatabase } from '../../../stratix-database/StratixDatabase';
import { Database } from '../../../stratix-database/sqlite-adapter';

// ============================================================================
// 夹具
// ============================================================================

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

const EVENTS: readonly ReplayBeat[] = [
  { at: 1_000, kind: 'spawn', characterId: 'ch_a', taskId: 't1' },
  { at: 2_000, kind: 'work', characterId: 'ch_a', taskId: 't1' },
  { at: 3_000, kind: 'done', characterId: 'ch_a', taskId: 't1' },
];

const PINNED: readonly ManualPlacement[] = [
  { characterId: 'ch_a', x: 111, y: 222, pinned: true },
];

describe('unitPoseAt：pinned 优先 + 投影随事件变化', () => {
  const buildings = realBuildings();
  const anchor = buildings.find((item) => item.id === 't1');

  test('事件缺省 ⇒ 基地待命位（投影来源，相位待命）', () => {
    const pose = unitPoseAt('ch_a', 0, EVENTS, [], buildings);
    expect(pose.source).toBe('projected');
    expect(pose.phase).toBe('queued');
    expect(pose).toEqual({
      x: baseStandbyPosition('ch_a').x,
      y: baseStandbyPosition('ch_a').y,
      source: 'projected',
      phase: 'queued',
      posture: 'idle',
    });
  });

  test('派发之后 ⇒ 站到那座设施的锚点（复用真板子的建筑坐标）', () => {
    expect(anchor).toBeDefined();
    const pose = unitPoseAt('ch_a', 1_500, EVENTS, [], buildings);
    expect(pose.source).toBe('projected');
    expect(pose.phase).toBe('running');
    expect(pose.x).toBe(anchor?.x);
    expect(pose.y).toBe(anchor?.y);
  });

  test('完工之后 ⇒ 回固定待命位并保持 idle 姿态（位置即状态，不随机漫游）', () => {
    const pose = unitPoseAt('ch_a', 3_500, EVENTS, [], buildings);
    expect(pose.phase).toBe('completed');
    expect(pose.posture).toBe('idle');
    expect(pose).toMatchObject({
      x: baseStandbyPosition('ch_a').x,
      y: baseStandbyPosition('ch_a').y,
    });
  });

  test('出错之后 ⇒ 相位走 failed', () => {
    const events: ReplayBeat[] = [
      { at: 1_000, kind: 'spawn', characterId: 'ch_a', taskId: 't1' },
      { at: 2_000, kind: 'error', characterId: 'ch_a', taskId: 't1' },
    ];
    expect(unitPoseAt('ch_a', 2_500, events, [], buildings).phase).toBe('failed');
  });

  test('pinned 优先：手动摆位压过投影（位置取手动那份，相位仍按事件走）', () => {
    const pose = unitPoseAt('ch_a', 1_500, EVENTS, PINNED, buildings);
    expect(pose.source).toBe('pinned');
    expect(pose.x).toBe(111);
    expect(pose.y).toBe(222);
    // 相位是「在干什么」—— 手动摆位不改变它。
    expect(pose.phase).toBe('running');
  });

  test('pinned=false 的行不压投影（只有真手动摆位才优先）', () => {
    const loose: ManualPlacement[] = [{ characterId: 'ch_a', x: 111, y: 222, pinned: false }];
    const pose = unitPoseAt('ch_a', 1_500, EVENTS, loose, buildings);
    expect(pose.source).toBe('projected');
    expect(pose.x).toBe(anchor?.x);
  });

  test('刷新幂等：同输入两次调用逐字相同（重算不漂）', () => {
    const first = unitPoseAt('ch_a', 1_500, EVENTS, PINNED, buildings);
    const second = unitPoseAt('ch_a', 1_500, EVENTS, PINNED, buildings);
    expect(second).toEqual(first);
    // 整图快照同样幂等。
    expect(worldAt(1_500, EVENTS, PINNED, buildings)).toEqual(worldAt(1_500, EVENTS, PINNED, buildings));
  });

  test('worldAt：整图快照给出去重静态设施，相位只属于单位', () => {
    const snapshot = worldAt(2_500, EVENTS, [], buildings);
    expect(snapshot.at).toBe(2_500);
    expect(snapshot.units.map((unit) => unit.characterId)).toEqual(['ch_a']);
    expect(snapshot.units[0].phase).toBe('running');
    expect(snapshot.buildings).toHaveLength(1);
    expect(snapshot.buildings[0]).toMatchObject({
      id: 'stratix:region:unassigned:facility:workshop',
      facilityType: 'workshop',
    });
    expect(snapshot.buildings[0]).not.toHaveProperty('phase');
    expect(snapshot.buildings[0]).not.toHaveProperty('state');
    const later = worldAt(3_500, EVENTS, [], buildings);
    expect(later.buildings).toEqual(snapshot.buildings);
    expect(later.units[0].phase).toBe('completed');
  });

  test('控制拍与 reset 不参与投影（它们是控制流，不是内容）', () => {
    const events: ReplayBeat[] = [
      { at: 500, kind: 'reset' },
      { at: 600, kind: 'work', characterId: 'ch_a', taskId: 't1', control: 'pause' },
      { at: 1_000, kind: 'spawn', characterId: 'ch_a', taskId: 't1' },
    ];
    const pose = unitPoseAt('ch_a', 700, events, [], buildings);
    expect(pose.phase).toBe('queued');
  });
});

describe('空闲视觉语言：禁随机漫游（mission_94）', () => {
  const buildings = realBuildings();

  test('无任务与完工空闲跨时刻逐字同位，保持 idle，且不消费随机源', () => {
    const random = jest.spyOn(Math, 'random');
    try {
      const emptyAt = (at: number) => unitPoseAt('ch_idle', at, [], [], buildings);
      expect(emptyAt(60_000)).toEqual(emptyAt(0));
      expect(emptyAt(60_000)).toMatchObject({
        ...baseStandbyPosition('ch_idle'),
        source: 'projected',
        phase: 'queued',
        posture: 'idle',
      });

      const completedAt = (at: number) => unitPoseAt('ch_a', at, EVENTS, [], buildings);
      expect(completedAt(120_000)).toEqual(completedAt(3_500));
      expect(completedAt(3_500)).toMatchObject({
        ...baseStandbyPosition('ch_a'),
        source: 'projected',
        phase: 'completed',
        posture: 'idle',
      });
      expect(random).not.toHaveBeenCalled();
    } finally {
      random.mockRestore();
    }
  });

  test('「在路上」只由设施转移驱动：新派发把同一角色从旧工位投到新工位', () => {
    const first = buildings.find((item) => item.id === 't1');
    const second = buildings.find((item) => item.id === 't2');
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    const events: readonly ReplayBeat[] = [
      { at: 1_000, kind: 'work', characterId: 'ch_a', taskId: 't1', taskStatus: 'running' },
      { at: 2_000, kind: 'work', characterId: 'ch_a', taskId: 't2', taskStatus: 'running' },
    ];
    const before = unitPoseAt('ch_a', 1_500, events, [], buildings);
    const after = unitPoseAt('ch_a', 2_500, events, [], buildings);

    expect(before).toMatchObject({ x: first?.x, y: first?.y, phase: 'running', posture: 'work' });
    expect(after).toMatchObject({ x: second?.x, y: second?.y, phase: 'running', posture: 'work' });
    expect(after).not.toMatchObject({ x: before.x, y: before.y });
    expect(unitPoseAt('ch_a', 2_500, events, [], buildings)).toEqual(after);
  });
});

describe('failed / 异常单位：固定待命位与既有异常姿态', () => {
  const buildings = realBuildings();

  test('旧回放 error 异常拍回同一待命位，保持 hurt 姿态且不消费随机源', () => {
    const events: readonly ReplayBeat[] = [
      { at: 1_000, kind: 'work', characterId: 'ch_a', taskId: 't1', taskStatus: 'running' },
      { at: 2_000, kind: 'error', characterId: 'ch_a', taskId: 't1' },
    ];
    const random = jest.spyOn(Math, 'random');
    try {
      const pose = unitPoseAt('ch_a', 2_500, events, [], buildings);
      expect(PHASE_SPECS.failed.lpcRow).toBe('hurt');
      expect(pose).toEqual({
        ...baseStandbyPosition('ch_a'),
        source: 'projected',
        phase: 'failed',
        posture: PHASE_SPECS.failed.lpcRow,
      });
      expect(unitPoseAt('ch_a', 2_500, events, [], buildings)).toEqual(pose);
      expect(unitPoseAt('ch_a', 60_000, events, [], buildings)).toEqual(pose);
      expect(random).not.toHaveBeenCalled();
    } finally {
      random.mockRestore();
    }
  });

  test('实时 failed 任务与异常拍落同一固定待命位', () => {
    const failedTask: CharacterTask = {
      ...makeTask('t1', 'failed'),
      characterId: 'ch_a',
      startedAt: 1_000,
      endedAt: 2_000,
    };
    const live = unitPoseForTasks('ch_a', [failedTask], buildings);
    const replay = unitPoseAt('ch_a', 2_000, [{
      at: 2_000,
      kind: 'error',
      characterId: 'ch_a',
      taskId: 't1',
      taskStatus: 'failed',
    }], [], buildings);

    expect(live).toEqual({
      ...baseStandbyPosition('ch_a'),
      source: 'projected',
      phase: 'failed',
      posture: 'hurt',
    });
    expect(replay).toEqual(live);
    expect(unitPoseForTasks('ch_a', [failedTask], buildings)).toEqual(live);
  });

  test('worldAt 历史回放直接复用 unitPoseAt 的 failed 落位', () => {
    const events: readonly ReplayBeat[] = [
      { at: 1_000, kind: 'work', characterId: 'ch_a', taskId: 't1', taskStatus: 'running' },
      { at: 2_000, kind: 'error', characterId: 'ch_a', taskId: 't1', taskStatus: 'failed' },
    ];
    const projected = unitPoseAt('ch_a', 2_500, events, [], buildings);
    const snapshot = worldAt(2_500, events, [], buildings);

    expect(snapshot.units).toEqual([{ characterId: 'ch_a', ...projected }]);
    expect(worldAt(60_000, events, [], buildings).units).toEqual(snapshot.units);
  });

  test('空闲与 completed 正常终态仍回固定待命位并保持 idle', () => {
    expect(unitPoseForTasks('ch_idle', [], buildings)).toEqual({
      ...baseStandbyPosition('ch_idle'),
      source: 'projected',
      phase: 'queued',
      posture: 'idle',
    });
    expect(unitPoseForTasks('ch_a', [{
      ...makeTask('t1', 'completed'),
      characterId: 'ch_a',
      endedAt: 2_000,
    }], buildings)).toEqual({
      ...baseStandbyPosition('ch_a'),
      source: 'projected',
      phase: 'completed',
      posture: 'idle',
    });
  });
});

describe('facilityStationPosition：设施内工位纯投影', () => {
  const geometry: FacilityGeometry = { x: 100, y: 200, width: 80, height: 40 };
  const cases: readonly (readonly [FacilityType, string, Point])[] = [
    ['workshop', 'general', { x: 100, y: 200 }],
    ['library', 'research', { x: 80, y: 190 }],
    ['library', 'writing', { x: 100, y: 190 }],
    ['library', 'teaching', { x: 120, y: 190 }],
    ['laboratory', 'test', { x: 80, y: 210 }],
    ['laboratory', 'testing', { x: 80, y: 210 }],
    ['laboratory', 'review', { x: 100, y: 210 }],
    ['studio', 'design', { x: 120, y: 210 }],
    ['studio', 'art', { x: 120, y: 200 }],
  ];

  test.each(cases)('%s × %s 逐例钉死坐标且重复调用一致', (facilityType, kind, expected) => {
    const first = facilityStationPosition(geometry, facilityType, kind);
    expect(first).toEqual(expected);
    expect(facilityStationPosition(geometry, facilityType, kind)).toEqual(first);
    expect(geometry).toEqual({ x: 100, y: 200, width: 80, height: 40 });
  });

  test.each([
    [0, { x: 80, y: 190 }],
    [90, { x: 110, y: 180 }],
    [180, { x: 120, y: 210 }],
    [270, { x: 90, y: 220 }],
  ] as readonly (readonly [FacilityOrientation, Point])[])(
    '朝向 %i° 旋转同一个局部工位',
    (orientation, expected) => {
      expect(facilityStationPosition({ ...geometry, orientation }, 'library', 'research'))
        .toEqual(expected);
    }
  );

  test.each([
    ['library', 'not-a-kind'],
    ['workshop', 'research'],
    ['castle', 'research'],
    [undefined, 'research'],
    [undefined, undefined],
  ])('非法或缺省组合 %s × %s 回设施中心', (facilityType, kind) => {
    expect(() => facilityStationPosition(geometry, facilityType, kind)).not.toThrow();
    expect(facilityStationPosition(geometry, facilityType, kind)).toEqual({ x: 100, y: 200 });
  });

  test('unitPoseAt、worldAt 与回放采样消费同一个工位函数', () => {
    const anchor = realBuildings().find((item) => item.id === 't1')!;
    const building: MapBuilding = { ...anchor, kind: 'research', facilityType: 'library' };
    const expected = facilityStationPosition(
      { x: building.x, y: building.y, width: BUILDING_SIZE, height: BUILDING_SIZE },
      'library',
      'research'
    );
    const pose = unitPoseAt('ch_a', 1_500, EVENTS, [], [building]);
    expect(pose).toMatchObject(expected);
    expect(worldAt(1_500, EVENTS, [], [building]).units[0]).toMatchObject(expected);
    const frames = sample60s(EVENTS, { from: 0, to: 1_000 }, { buildings: [building] });
    expect(frames[0].beats[0].pose).toMatchObject(expected);
  });

  test('awaiting_approval 保持建筑坐标，实时与回放都不落工位', () => {
    const anchor = realBuildings().find((item) => item.id === 't1')!;
    const building: MapBuilding = { ...anchor, kind: 'research', facilityType: 'library' };
    const events: readonly ReplayBeat[] = [
      { at: 1_000, kind: 'spawn', characterId: 'ch_a', taskId: 't1' },
      {
        at: 2_000,
        kind: 'work',
        characterId: 'ch_a',
        taskId: 't1',
        taskStatus: 'awaiting_approval',
      },
    ];
    const expected = {
      x: building.x,
      y: building.y,
      source: 'projected',
      phase: 'awaiting_approval',
      posture: 'awaiting',
    } as const;

    const pose = unitPoseAt('ch_a', 2_500, events, [], [building]);
    expect(pose).toEqual(expected);
    expect(unitPoseAt('ch_a', 2_500, events, [], [building])).toEqual(pose);
    expect(worldAt(2_500, events, [], [building]).units[0]).toMatchObject(expected);
    const frames = sample60s(events, { from: 0, to: 2_000 }, { buildings: [building] });
    expect(frames[0].beats[1].pose).toEqual(expected);
  });
});

describe('unitPoseForTasks：实时快照复用同一站位投影', () => {
  const buildings = realBuildings();

  test('无任务与终态空闲落广场 idle；运行中落既有设施工位', () => {
    const idle = unitPoseForTasks('ch_idle', [], buildings);
    expect(idle).toEqual({
      ...baseStandbyPosition('ch_idle'),
      source: 'projected',
      phase: 'queued',
      posture: 'idle',
    });

    const completed = unitPoseForTasks(
      'ch_a',
      [{ ...makeTask('t1', 'completed'), characterId: 'ch_a', endedAt: 2_000 }],
      buildings,
    );
    expect(completed).toMatchObject({ ...baseStandbyPosition('ch_a'), phase: 'completed', posture: 'idle' });

    const running = unitPoseForTasks(
      'ch_a',
      [{ ...makeTask('t1'), characterId: 'ch_a', startedAt: 1_000 }],
      buildings,
    );
    const building = buildings.find((item) => item.id === 't1')!;
    expect(running).toEqual({
      ...facilityStationPosition(
        { x: building.x, y: building.y, width: BUILDING_SIZE, height: BUILDING_SIZE },
        building.facilityType,
        building.kind,
      ),
      source: 'projected',
      phase: 'running',
      posture: 'work',
    });
    expect(unitPoseForTasks('ch_a', [{ ...makeTask('t1'), characterId: 'ch_a', startedAt: 1_000 }], buildings))
      .toEqual(running);
  });

  test('当前任务从 t1 转到 t2 时，实时落位也只从旧设施转到新设施', () => {
    const tasks: CharacterTask[] = [
      { ...makeTask('t1', 'completed'), characterId: 'ch_a', startedAt: 1_000, endedAt: 2_000 },
      { ...makeTask('t2'), characterId: 'ch_a', createdAt: 2_100, startedAt: 2_200 },
    ];
    const pose = unitPoseForTasks('ch_a', tasks, buildings);
    const second = buildings.find((item) => item.id === 't2')!;
    expect(pose).toMatchObject({ x: second.x, y: second.y, phase: 'running', posture: 'work' });
    expect(pose).not.toMatchObject({
      x: buildings.find((item) => item.id === 't1')!.x,
      y: buildings.find((item) => item.id === 't1')!.y,
    });
  });
});

describe('sample60s：60 秒网格采样 + 压缩规则', () => {
  const base = 1_700_000_000_000;

  test('跳过与前一帧全同的帧（画面不变的时段被压掉）', () => {
    const events: ReplayBeat[] = [
      { at: base + 1_000, kind: 'spawn', characterId: 'ch_a', taskId: 't1' },
      { at: base + 2_000, kind: 'work', characterId: 'ch_a', taskId: 't1' },
    ];
    const window = { from: base, to: base + 10 * POSE_SAMPLE_GRID_MS };
    const frames = sample60s(events, window);
    // 第一格（开工）留；后面九格画面不变 ⇒ 全被跳过。
    expect(frames).toHaveLength(1);
    expect(frames[0].beats).toHaveLength(2);
  });

  test('状态变了 ⇒ 该帧留下（换单子也算变）', () => {
    const events: ReplayBeat[] = [
      { at: base + 1_000, kind: 'spawn', characterId: 'ch_a', taskId: 't1' },
      { at: base + 2 * POSE_SAMPLE_GRID_MS + 1_000, kind: 'spawn', characterId: 'ch_a', taskId: 't2' },
    ];
    const window = { from: base, to: base + 10 * POSE_SAMPLE_GRID_MS };
    const frames = sample60s(events, window);
    expect(frames).toHaveLength(2);
    expect(frames[1].beats[0].taskId).toBe('t2');
  });

  test('帧里的节拍带站位投影（化身站到投影位置）', () => {
    const buildings = realBuildings();
    const events: ReplayBeat[] = [
      { at: base + 1_000, kind: 'spawn', characterId: 'ch_a', taskId: 't1' },
    ];
    const frames = sample60s(events, { from: base, to: base + POSE_SAMPLE_GRID_MS }, { buildings });
    const pose = frames[0].beats[0].pose;
    const anchor = buildings.find((item) => item.id === 't1');
    expect(pose?.source).toBe('projected');
    expect(pose?.x).toBe(anchor?.x);
  });

  test('采样是幂等的（同输入同输出）', () => {
    const events: ReplayBeat[] = [
      { at: base + 1_000, kind: 'spawn', characterId: 'ch_a', taskId: 't1' },
      { at: base + 3 * POSE_SAMPLE_GRID_MS, kind: 'done', characterId: 'ch_a', taskId: 't1' },
    ];
    const window = { from: base, to: base + 6 * POSE_SAMPLE_GRID_MS };
    expect(sample60s(events, window)).toEqual(sample60s(events, window));
  });
});

describe('unit_positions 的 pinned 列（建表 + 老库迁移 + 标记读写）', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pose-projection-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /**
   * 造一个开了自动保存的库。
   * why 关自动保存：sql.js 的自动保存是 100ms 防抖落盘 —— 测试跑完就把临时目录删了，
   *   那个定时器再落地盘就是「往已删目录里写」⇒ 进程崩（与被测逻辑无关的噪声）。
   */
  async function openDb(filename: string): Promise<StratixDatabase> {
    const db = new StratixDatabase({ dataDir: dir, filename });
    await db.init();
    db.getDatabase().setAutoSaveEnabled(false);
    return db;
  }

  function columnsOf(db: StratixDatabase): string[] {
    const rows = db.getDatabase()
      .prepare('PRAGMA table_info(unit_positions)')
      .all() as Array<{ name: string }>;
    return rows.map((row) => row.name);
  }

  test('新库建表就带 pinned 列', async () => {
    const db = await openDb('fresh');
    db.initialize();
    expect(columnsOf(db)).toContain('pinned');
  });

  test('老库（无 pinned 列）迁移后补上，存量行归「非手动」', async () => {
    // 先造一个「老口径」的库：unit_positions 没有 pinned 列，且有一行老站位。
    const legacyPath = path.join(dir, 'legacy.sqlite');
    const legacy = new Database(legacyPath);
    await legacy.initialize();
    legacy.setAutoSaveEnabled(false);
    legacy.exec(`
      CREATE TABLE IF NOT EXISTS unit_positions (
        character_id TEXT PRIMARY KEY,
        x REAL NOT NULL,
        y REAL NOT NULL,
        updated_at INTEGER NOT NULL,
        instance_id TEXT
      )
    `);
    legacy.exec(
      "INSERT INTO unit_positions (character_id, x, y, updated_at) VALUES ('ch_old', 1, 2, 3)"
    );
    legacy.save();

    const db = await openDb('legacy');
    db.initialize();
    expect(columnsOf(db)).toContain('pinned');
    // 存量行是老口径的自动站位 ⇒ 归「非手动」（不压投影）。
    expect(db.loadManualUnitPositions()).toEqual([]);
  });

  test('标记手动摆位后可读回（pinned=1 的行才在手动摆位里）', async () => {
    const db = await openDb('manual');
    db.initialize();
    db.getDatabase().exec(
      "INSERT INTO unit_positions (character_id, x, y, updated_at) VALUES ('ch_a', 10, 20, 1)"
    );
    db.getDatabase().exec(
      "INSERT INTO unit_positions (character_id, x, y, updated_at) VALUES ('ch_b', 30, 40, 1)"
    );
    db.markManualUnitPositions([{ characterId: 'ch_a' }]);
    const manual = db.loadManualUnitPositions();
    expect(manual).toHaveLength(1);
    expect(manual[0].characterId).toBe('ch_a');
    expect(manual[0].x).toBe(10);
    expect(manual[0].y).toBe(20);
  });
});
