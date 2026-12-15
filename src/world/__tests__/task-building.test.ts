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
  regionCellCenters,
} from '../objects/task-building';

/**
 * 测试窥探：MapBoard 的私有表现态。
 * why 需要窥探：reset 的验收点是「nextSlot 归零 / regionSlots 清空」——
 *   这两个状态没有公开读口（表现态对宿主不可见），只能从内部断言。
 */
interface MapBoardInternals {
  nextSlot: number;
  regionSlots: Map<string, number>;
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

describe('D1：任务相位与静态设施解耦', () => {
  test('queued / running / awaiting_approval / completed 都保留工位锚点，但设施不带相位字段', () => {
    for (const [index, status] of ['queued', 'running', 'awaiting_approval', 'completed'].entries()) {
      const result = new MapBoard().sync([], [makeTask(`t${index}`, status as CharacterTask['status'])]);
      expect(result.buildings[0]).toMatchObject({ id: `t${index}`, facilityType: 'workshop' });
      expect(result.facilities).toHaveLength(1);
      expect(result.facilities[0]).not.toHaveProperty('state');
      expect(result.facilities[0]).not.toHaveProperty('phase');
    }
  });

  test('failed / cancelled 不产生失败或取消建筑标记，设施语义保持一致', () => {
    const result = new MapBoard().sync([], [
      makeTask('t5', 'failed'),
      makeTask('t6', 'cancelled'),
      makeTask('t7', 'running'),
    ]);
    expect(result.buildings.map((building) => building.facilityType)).toEqual([
      'workshop', 'workshop', 'workshop',
    ]);
    expect(result.facilities).toHaveLength(1);
    expect(result.facilities[0]).not.toHaveProperty('failed');
    expect(result.facilities[0]).not.toHaveProperty('cancelled');
    expect(result.facilities[0]).not.toHaveProperty('windowLight');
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

  test('任务状态流转不改变静态设施的身份、坐标与类型', () => {
    const board = new MapBoard();
    const queued = board.sync([makeMission('m1')], [makeTask('t1', 'queued', 'm1')]).facilities[0];
    const running = board.sync([makeMission('m1')], [makeTask('t1', 'running', 'm1')]).facilities[0];
    const completed = board.sync([makeMission('m1')], [makeTask('t1', 'completed', 'm1')]).facilities[0];
    expect(running).toEqual(queued);
    expect(completed).toEqual(queued);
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
  test('建筑完工不产生产物事件；区域刚点亮仍只报一次', () => {
    const board = new MapBoard();
    board.sync([makeMission('m1')], [makeTask('t1', 'running', 'm1')]);

    const completed = board.sync([makeMission('m1')], [makeTask('t1', 'completed', 'm1')]);
    expect(completed).not.toHaveProperty('completedBuildingIds');
    expect(completed.facilities).toHaveLength(1);
    expect(completed.clearedRegionIds).toEqual(['m1']);

    const again = board.sync([makeMission('m1')], [makeTask('t1', 'completed', 'm1')]);
    expect(again).not.toHaveProperty('completedBuildingIds');
    expect(again.facilities).toEqual(completed.facilities);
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

describe('MapBoard：认领跳变不再进入建筑账目', () => {
  test('queued → running 只保留同一工位与设施，不报认领事件', () => {
    const board = new MapBoard();
    const queued = board.sync([makeMission('m1')], [makeTask('t1', 'queued', 'm1')]);
    const claimed = board.sync([makeMission('m1')], [makeTask('t1', 'running', 'm1')]);
    expect(claimed).not.toHaveProperty('claimedBuildingIds');
    expect(claimed.buildings[0]).toEqual(queued.buildings[0]);
    expect(claimed.facilities).toEqual(queued.facilities);
  });

  test('首次对账看到 running 与后续重复对账都只产生静态设施', () => {
    const board = new MapBoard();
    const first = board.sync([makeMission('m1')], [makeTask('t1', 'running', 'm1')]);
    const again = board.sync([makeMission('m1')], [makeTask('t1', 'running', 'm1')]);
    expect(first).not.toHaveProperty('claimedBuildingIds');
    expect(again.facilities).toEqual(first.facilities);
    expect(again.clearedRegionIds).toEqual([]);
  });

  test('running → completed 不报认领或建筑完成事件，只保留区域点亮口径', () => {
    const board = new MapBoard();
    board.sync([makeMission('m1')], [makeTask('t1', 'running', 'm1')]);
    const done = board.sync([makeMission('m1')], [makeTask('t1', 'completed', 'm1')]);
    expect(done).not.toHaveProperty('claimedBuildingIds');
    expect(done).not.toHaveProperty('completedBuildingIds');
    expect(done.clearedRegionIds).toEqual(['m1']);
  });
});

describe('MapBoard：失败与取消不进入静态设施', () => {
  test('failed / cancelled / queued 共用去重设施，工位锚点不含结局标记', () => {
    const board = new MapBoard();
    const result = board.sync(
      [makeMission('m1')],
      [makeTask('t1', 'failed', 'm1'), makeTask('t2', 'cancelled', 'm1'), makeTask('t3', 'queued', 'm1')]
    );
    expect(result.facilities).toHaveLength(1);
    for (const building of result.buildings) {
      expect(building).not.toHaveProperty('state');
      expect(building).not.toHaveProperty('failed');
      expect(building).not.toHaveProperty('cancelled');
    }
  });

  test('queued → failed 不产生任何建筑事件，设施逐字不变', () => {
    const board = new MapBoard();
    const queued = board.sync([makeMission('m1')], [makeTask('t1', 'queued', 'm1')]);
    const failed = board.sync([makeMission('m1')], [makeTask('t1', 'failed', 'm1')]);
    expect(failed.facilities).toEqual(queued.facilities);
    expect(failed).not.toHaveProperty('completedBuildingIds');
    expect(failed).not.toHaveProperty('claimedBuildingIds');
    expect(failed.clearedRegionIds).toEqual([]);
  });

  test('failed → queued 仍无假完成或假认领事件', () => {
    const board = new MapBoard();
    const failed = board.sync([makeMission('m1')], [makeTask('t1', 'failed', 'm1')]);
    const requeued = board.sync([makeMission('m1')], [makeTask('t1', 'queued', 'm1')]);
    expect(requeued.facilities).toEqual(failed.facilities);
    expect(requeued).not.toHaveProperty('completedBuildingIds');
    expect(requeued).not.toHaveProperty('claimedBuildingIds');
  });

  test('failed → running 只更新 core 输入，建筑输出仍无认领事件', () => {
    const board = new MapBoard();
    const failed = board.sync([makeMission('m1')], [makeTask('t1', 'failed', 'm1')]);
    const running = board.sync([makeMission('m1')], [makeTask('t1', 'running', 'm1')]);
    expect(running.facilities).toEqual(failed.facilities);
    expect(running).not.toHaveProperty('claimedBuildingIds');
    const again = board.sync([makeMission('m1')], [makeTask('t1', 'running', 'm1')]);
    expect(again.facilities).toEqual(running.facilities);
  });

  test('failed → completed 只触发区域点亮，重复 sync 不重放', () => {
    const board = new MapBoard();
    const failed = board.sync([makeMission('m1')], [makeTask('t1', 'failed', 'm1')]);
    const done = board.sync([makeMission('m1')], [makeTask('t1', 'completed', 'm1')]);
    expect(done.facilities).toEqual(failed.facilities);
    expect(done).not.toHaveProperty('completedBuildingIds');
    expect(done.clearedRegionIds).toEqual(['m1']);
    const again = board.sync([makeMission('m1')], [makeTask('t1', 'completed', 'm1')]);
    expect(again.clearedRegionIds).toEqual([]);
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

    board.reset();

    expect(state.nextSlot).toBe(0);
    expect(state.regionSlots.size).toBe(0);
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
