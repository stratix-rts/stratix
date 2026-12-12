/**
 * 单测：core 任务状态 → 地图建筑 / 区域的纯映射与布局（world/objects/task-building.ts，task_078）。
 * 覆盖：
 *   - buildingStateFor：六种任务状态 → 三态（地基 / 施工 / 完工）；
 *   - MapBoard：区域（= 编组任务 mission）与建筑（= 角色任务 task）的归属、位次、坐标；
 *   - 跳变识别：建筑「刚完工」只报一次、区域「刚点亮」只报一次（点亮是一次性过渡）；
 *   - 区域点亮口径：区域内全部完工 或 mission 收工（phase='done'）；
 *   - 未挂 mission 的普通派发落进「未归属任务」空地，不冒充某个区域；
 *   - 区域位置稳定：新增任务不漂移既有区域（占格不回收）；
 *   - 失败工地的标志与恢复：failed/cancelled 的 failed=true，恢复回
 *     queued/building/done 后标志与状态正确、无假完成事件（task_210_01）。
 *
 * @jest-environment node
 */

import type { CharacterTask, MissionView } from '../../core/types';
import {
  BUILDING_COLUMNS,
  FREE_REGION_ID,
  FREE_REGION_NAME,
  MapBoard,
  buildingCancelled,
  buildingFailed,
  buildingStateFor,
  regionCellCenters,
  type BuildingState,
} from '../objects/task-building';

/**
 * 测试窥探：MapBoard 的私有表现态。
 * why 需要窥探：reset 的验收点是「nextSlot 归零 / regionSlots 清空」——
 *   这两个状态没有公开读口（表现态对宿主不可见），只能从内部断言。
 */
interface MapBoardInternals {
  nextSlot: number;
  regionSlots: Map<string, number>;
  lastStates: Map<string, BuildingState>;
  clearedRegions: Set<string>;
  slotFor(regionId: string): number;
}

function internals(board: MapBoard): MapBoardInternals {
  return board as unknown as MapBoardInternals;
}

function makeTask(
  id: string,
  status: CharacterTask['status'],
  missionId: string | null = null,
  createdAt = 1
): CharacterTask {
  return {
    id,
    characterId: `char-${id}`,
    prompt: `任务 ${id}`,
    status,
    createdAt,
    startedAt: null,
    endedAt: null,
    output: '',
    missionId,
  };
}

function makeMission(id: string, phase: MissionView['phase'] = 'running', title = `区域 ${id}`): MissionView {
  return {
    id,
    title,
    phase,
    unitIds: [],
    createdAt: 1,
  };
}

describe('buildingStateFor：任务相位 → 建筑三态', () => {
  test('queued → 地基；running / awaiting_approval → 施工；completed → 完工', () => {
    expect(buildingStateFor(makeTask('t1', 'queued'))).toBe('foundation');
    expect(buildingStateFor(makeTask('t2', 'running'))).toBe('building');
    expect(buildingStateFor(makeTask('t3', 'awaiting_approval'))).toBe('building');
    expect(buildingStateFor(makeTask('t4', 'completed'))).toBe('done');
  });

  test('failed / cancelled → 仍是地基，但两个结局各带各的标记（task-214 契约增补③拆开）', () => {
    expect(buildingStateFor(makeTask('t5', 'failed'))).toBe('foundation');
    expect(buildingFailed(makeTask('t5', 'failed'))).toBe(true);
    expect(buildingCancelled(makeTask('t5', 'failed'))).toBe(false);
    // 取消**不是**失败：表现层要分得出「出了问题」与「不做了」。
    expect(buildingFailed(makeTask('t6', 'cancelled'))).toBe(false);
    expect(buildingCancelled(makeTask('t6', 'cancelled'))).toBe(true);
    expect(buildingFailed(makeTask('t7', 'running'))).toBe(false);
    expect(buildingCancelled(makeTask('t7', 'running'))).toBe(false);
  });
});

describe('MapBoard：区域与建筑的归属 / 布局', () => {
  test('mission = 区域；挂上 missionId 的任务 = 该区域里的建筑', () => {
    const board = new MapBoard();
    const result = board.sync(
      [makeMission('m1')],
      [makeTask('t1', 'running', 'm1'), makeTask('t2', 'queued', 'm1')]
    );

    expect(result.regions).toHaveLength(1);
    expect(result.regions[0].id).toBe('m1');
    expect(result.regions[0].name).toBe('区域 m1');
    expect(result.regions[0].buildingCount).toBe(2);
    expect(result.buildings).toHaveLength(2);
    expect(result.buildings.every((building) => building.regionId === 'm1')).toBe(true);
  });

  test('建筑态随任务状态流转（地基 → 施工 → 完工）', () => {
    const board = new MapBoard();
    board.sync([makeMission('m1')], [makeTask('t1', 'queued', 'm1')]);
    expect(board.sync([makeMission('m1')], [makeTask('t1', 'running', 'm1')]).buildings[0].state).toBe('building');
    expect(board.sync([makeMission('m1')], [makeTask('t1', 'completed', 'm1')]).buildings[0].state).toBe('done');
  });

  test('同一区域内多栋建筑按位次排开（不重叠）', () => {
    const board = new MapBoard();
    const tasks = Array.from({ length: 5 }, (_, index) =>
      makeTask(`t${index}`, 'queued', 'm1', index + 1)
    );
    const result = board.sync([makeMission('m1')], tasks);
    const positions = result.buildings.map((building) => `${building.x},${building.y}`);
    expect(new Set(positions).size).toBe(5);

    const region = result.regions[0];
    for (const building of result.buildings) {
      expect(building.x).toBeGreaterThanOrEqual(region.x);
      expect(building.x).toBeLessThanOrEqual(region.x + region.width);
      expect(building.y).toBeGreaterThanOrEqual(region.y);
      expect(building.y).toBeLessThanOrEqual(region.y + region.height);
    }
    // 前 BUILDING_COLUMNS 栋在同一行（列位次推进）。
    expect(result.buildings[0].y).toBe(result.buildings[BUILDING_COLUMNS - 1].y);
    expect(result.buildings[0].x).not.toBe(result.buildings[1].x);
  });

  test('未挂 mission 的普通派发落进「未归属任务」空地，不冒充某个区域', () => {
    const board = new MapBoard();
    const result = board.sync([makeMission('m1')], [makeTask('free', 'running', null)]);
    expect(result.regions.map((region) => region.id)).toEqual(['m1', FREE_REGION_ID]);
    const free = result.regions.find((region) => region.id === FREE_REGION_ID);
    expect(free?.name).toBe(FREE_REGION_NAME);
    expect(free?.buildingCount).toBe(1);
    expect(result.buildings[0].regionId).toBe(FREE_REGION_ID);
  });

  test('区域位置稳定：新增区域/任务不漂移既有区域', () => {
    const board = new MapBoard();
    const first = board.sync([makeMission('m1')], [makeTask('t1', 'queued', 'm1')]);
    const second = board.sync(
      [makeMission('m1'), makeMission('m2')],
      [makeTask('t1', 'queued', 'm1'), makeTask('t2', 'queued', 'm2')]
    );
    const before = first.regions[0];
    const after = second.regions.find((region) => region.id === 'm1');
    expect(after).toBeDefined();
    expect(after?.x).toBe(before.x);
    expect(after?.y).toBe(before.y);
  });

  test('地块格顺序从中心向外（第一个区域正好落在战场中心）', () => {
    const centers = regionCellCenters({ x: 0, y: 0, width: 3200, height: 2400 });
    expect(centers).toHaveLength(35);
    expect(centers[0].x).toBeCloseTo(1600, 5);
    expect(centers[0].y).toBeCloseTo(1200, 5);
  });
});

describe('MapBoard：跳变事件（点亮是一次性过渡）', () => {
  test('建筑刚完工只报一次；区域刚点亮只报一次', () => {
    const board = new MapBoard();
    board.sync([makeMission('m1')], [makeTask('t1', 'running', 'm1')]);

    const completed = board.sync([makeMission('m1')], [makeTask('t1', 'completed', 'm1')]);
    expect(completed.completedBuildingIds).toEqual(['t1']);
    expect(completed.clearedRegionIds).toEqual(['m1']);

    // 再同步一次同样的状态：不重复报（否则动画会重放）。
    const again = board.sync([makeMission('m1')], [makeTask('t1', 'completed', 'm1')]);
    expect(again.completedBuildingIds).toEqual([]);
    expect(again.clearedRegionIds).toEqual([]);
  });

  test('区域内全部建筑完工 → 区域点亮', () => {
    const board = new MapBoard();
    const tasks = [makeTask('t1', 'completed', 'm1', 1), makeTask('t2', 'completed', 'm1', 2)];
    const result = board.sync([makeMission('m1')], tasks);
    expect(result.regions[0].cleared).toBe(true);
    expect(result.clearedRegionIds).toEqual(['m1']);
  });

  test('还有没完工的建筑 → 区域不点亮', () => {
    const board = new MapBoard();
    const tasks = [makeTask('t1', 'completed', 'm1', 1), makeTask('t2', 'running', 'm1', 2)];
    const result = board.sync([makeMission('m1')], tasks);
    expect(result.regions[0].cleared).toBe(false);
    expect(result.clearedRegionIds).toEqual([]);
  });

  test('mission 收工（phase=done）→ 区域点亮', () => {
    const board = new MapBoard();
    const result = board.sync([makeMission('m1', 'done')], []);
    expect(result.regions[0].cleared).toBe(true);
    expect(result.clearedRegionIds).toEqual(['m1']);
  });

  test('区域从点亮退回未点亮（任务被重开）→ 下次再点亮会重新报', () => {
    const board = new MapBoard();
    board.sync([makeMission('m1')], [makeTask('t1', 'completed', 'm1')]);
    const reopened = board.sync([makeMission('m1', 'running')], [makeTask('t1', 'running', 'm1')]);
    expect(reopened.clearedRegionIds).toEqual([]);
    const clearedAgain = board.sync([makeMission('m1')], [makeTask('t1', 'completed', 'm1')]);
    expect(clearedAgain.clearedRegionIds).toEqual(['m1']);
  });
});

describe('MapBoard：任务被认领的跳变（task_077 翻卡）', () => {
  test('地基 → 施工 = 刚被认领（只报一次）', () => {
    const board = new MapBoard();
    board.sync([makeMission('m1')], [makeTask('t1', 'queued', 'm1')]);

    const claimed = board.sync([makeMission('m1')], [makeTask('t1', 'running', 'm1')]);
    expect(claimed.claimedBuildingIds).toEqual(['t1']);

    // 再同步一次同样的状态：不重复报（否则翻卡动画会重放）。
    const again = board.sync([makeMission('m1')], [makeTask('t1', 'running', 'm1')]);
    expect(again.claimedBuildingIds).toEqual([]);
  });

  test('首次对账看到的就是施工中 → 不算「刚被认领」（进场不翻卡）', () => {
    const board = new MapBoard();
    const first = board.sync([makeMission('m1')], [makeTask('t1', 'running', 'm1')]);
    expect(first.claimedBuildingIds).toEqual([]);
  });

  test('施工 → 完工不报认领（那是完成跳变，插旗不翻卡）', () => {
    const board = new MapBoard();
    board.sync([makeMission('m1')], [makeTask('t1', 'running', 'm1')]);
    const done = board.sync([makeMission('m1')], [makeTask('t1', 'completed', 'm1')]);
    expect(done.claimedBuildingIds).toEqual([]);
    expect(done.completedBuildingIds).toEqual(['t1']);
  });
});

describe('MapBoard：失败工地的标志与恢复（task_210_01）', () => {
  test('failed / cancelled → 仍是地基态；两个结局各带各的标志（task-214 契约增补③拆开）', () => {
    const board = new MapBoard();
    const result = board.sync(
      [makeMission('m1')],
      [makeTask('t1', 'failed', 'm1'), makeTask('t2', 'cancelled', 'm1'), makeTask('t3', 'queued', 'm1')]
    );
    const byId = new Map(result.buildings.map((building) => [building.id, building]));
    expect(byId.get('t1')?.state).toBe('foundation');
    expect(byId.get('t1')?.failed).toBe(true);
    expect(byId.get('t1')?.cancelled).toBe(false);
    expect(byId.get('t2')?.state).toBe('foundation');
    // 取消不是失败：failed 位为假，cancelled 位为真（表现层据此分得出两种结局）。
    expect(byId.get('t2')?.failed).toBe(false);
    expect(byId.get('t2')?.cancelled).toBe(true);
    expect(byId.get('t3')?.state).toBe('foundation');
    expect(byId.get('t3')?.failed).toBe(false);
    expect(byId.get('t3')?.cancelled).toBe(false);
  });

  test('queued → failed：state 不变（都是地基）但 failed 标志翻真，不报任何事件', () => {
    const board = new MapBoard();
    board.sync([makeMission('m1')], [makeTask('t1', 'queued', 'm1')]);
    const failed = board.sync([makeMission('m1')], [makeTask('t1', 'failed', 'm1')]);
    expect(failed.buildings[0].state).toBe('foundation');
    expect(failed.buildings[0].failed).toBe(true);
    expect(failed.completedBuildingIds).toEqual([]);
    expect(failed.claimedBuildingIds).toEqual([]);
  });

  test('failed → queued：标志翻回 false，不报假完成/假认领事件', () => {
    const board = new MapBoard();
    board.sync([makeMission('m1')], [makeTask('t1', 'failed', 'm1')]);
    const requeued = board.sync([makeMission('m1')], [makeTask('t1', 'queued', 'm1')]);
    expect(requeued.buildings[0].state).toBe('foundation');
    expect(requeued.buildings[0].failed).toBe(false);
    expect(requeued.completedBuildingIds).toEqual([]);
    expect(requeued.claimedBuildingIds).toEqual([]);
  });

  test('failed → building：重派后是真认领（报一次 claimed），failed 标志清除', () => {
    const board = new MapBoard();
    board.sync([makeMission('m1')], [makeTask('t1', 'failed', 'm1')]);
    const running = board.sync([makeMission('m1')], [makeTask('t1', 'running', 'm1')]);
    expect(running.buildings[0].state).toBe('building');
    expect(running.buildings[0].failed).toBe(false);
    expect(running.claimedBuildingIds).toEqual(['t1']);
    const again = board.sync([makeMission('m1')], [makeTask('t1', 'running', 'm1')]);
    expect(again.claimedBuildingIds).toEqual([]);
  });

  test('failed → completed：报一次真实完工，failed 标志清除；重复 sync 不再报（无假完成事件）', () => {
    const board = new MapBoard();
    board.sync([makeMission('m1')], [makeTask('t1', 'failed', 'm1')]);
    const done = board.sync([makeMission('m1')], [makeTask('t1', 'completed', 'm1')]);
    expect(done.buildings[0].state).toBe('done');
    expect(done.buildings[0].failed).toBe(false);
    expect(done.completedBuildingIds).toEqual(['t1']);
    const again = board.sync([makeMission('m1')], [makeTask('t1', 'completed', 'm1')]);
    expect(again.completedBuildingIds).toEqual([]);
  });
});

describe('MapBoard：reset() 析构（M1-08）', () => {
  test('reset 后 nextSlot 归零、regionSlots 清空；再取槽拿到槽 0', () => {
    const board = new MapBoard();
    board.sync(
      [makeMission('m1'), makeMission('m2')],
      [makeTask('t1', 'queued', 'm1'), makeTask('t2', 'completed', 'm2')]
    );
    const state = internals(board);
    expect(state.nextSlot).toBe(2);
    expect(state.regionSlots.size).toBe(2);
    expect(state.lastStates.size).toBe(2);

    board.reset();

    expect(state.nextSlot).toBe(0);
    expect(state.regionSlots.size).toBe(0);
    expect(state.lastStates.size).toBe(0);
    expect(state.clearedRegions.size).toBe(0);
    // 再取槽 → 从 0 开始（区域排布从头来过，不接着旧副本的槽位往后排）。
    expect(state.slotFor('m1')).toBe(0);
  });

  test('reset 后新区域落回战场中心格（槽位不残留）', () => {
    const bounds = { x: 0, y: 0, width: 3200, height: 2400 };
    const board = new MapBoard({ bounds });
    board.sync([makeMission('m1')], [makeTask('t1', 'queued', 'm1')]);
    board.reset();

    const result = board.sync([makeMission('m2')], []);
    const center = regionCellCenters(bounds)[0];
    expect(result.regions[0].x + result.regions[0].width / 2).toBeCloseTo(center.x, 5);
    expect(result.regions[0].y + result.regions[0].height / 2).toBeCloseTo(center.y, 5);
  });
});
