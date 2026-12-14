/**
 * 单测：地图布局的**几何边界**（task_1797208212809_39；承接 task_1797204510339_29 的 R1 现场）。
 *
 * why 要纯几何断言（不依赖浏览器）：布局是纯函数（world/objects/task-building.ts），
 *   坐标对不对可以完全用数字断言 —— 比截图评审更快、更准，也不会被渲染层的巧合掩盖。
 *
 * 覆盖：
 *   - 12 区域 × 每区域 10 任务（合计 120）：任意两栋建筑矩形不相交、全部落在自己区域边界内、
 *     一个不丢（任务 SPEC 要求 ①，断言口径以本文件为准）；
 *   - 非均分 12 区域 / 120 任务（重区域 16 条 ⇒ 旧口径 usedRows 越界）：零重叠、全在界内；
 *   - 单区域 40 / 100 任务（跨页）：零重叠、全在界内（区域底板 = 主格 ∪ 页格）、一个不丢；
 *   - 相机可访问：所有建筑落在战场边界内（相机钳制范围就是 WORLD_BOUNDS）；
 *   - 确定性：同输入两次 sync 坐标逐位一致；同一块板重复 sync 不漂移；
 *   - 首屏（≤ 12 个任务）布局逐位不变（零回归护栏：老场景的坐标一个像素都不许动）。
 *
 * why 只用基线已有的导出：这套断言要在修复前就能编译并跑红（红的必须是几何断言本身，
 *   而不是「新导出不存在导致 suite 编译不过」）。新 API 的单测在 task-building-layout-plan.test.ts。
 *
 * @jest-environment node
 */

import type { CharacterTask, MissionView } from '../../core/types';
import { DEFAULT_WORLD_BOUNDS } from '../camera/camera-math';
import {
  BUILDING_COLUMNS,
  BUILDING_ROWS,
  BUILDING_SIZE,
  MapBoard,
  type MapBuilding,
  type MapRegion,
} from '../objects/task-building';

/** 带上下文的断言：本仓 jest 的 expect 不收第二参消息，失败信息自备。 */
function assert(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function makeTask(
  id: string,
  status: CharacterTask['status'],
  missionId: string | null,
  createdAt: number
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

function makeMission(id: string, title = `区域 ${id}`): MissionView {
  return { id, title, phase: 'running', unitIds: [], createdAt: 1 };
}

/** 建筑矩形（世界坐标；边长 = BUILDING_SIZE，中心即 x/y）。 */
interface Box {
  readonly id: string;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

function buildingBox(building: MapBuilding): Box {
  const half = BUILDING_SIZE / 2;
  return {
    id: building.id,
    left: building.x - half,
    right: building.x + half,
    top: building.y - half,
    bottom: building.y + half,
  };
}

/** 两矩形是否相交（贴边不算重叠 —— 分离 ⇔ 至少一个轴向有间隙）。 */
function overlaps(a: Box, b: Box): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

/** 均匀压力输入：regionCount 个区域，每区域 tasksPerRegion 条任务。 */
function makeEvenInput(regionCount: number, tasksPerRegion: number): {
  missions: MissionView[];
  tasks: CharacterTask[];
} {
  const missions = Array.from({ length: regionCount }, (_, index) =>
    makeMission(`stress-m${index + 1}`, `压力区域 ${index + 1}`)
  );
  const tasks: CharacterTask[] = [];
  let createdAt = 1;
  for (let regionIndex = 0; regionIndex < regionCount; regionIndex += 1) {
    for (let taskIndex = 0; taskIndex < tasksPerRegion; taskIndex += 1) {
      tasks.push(
        makeTask(
          `stress-m${regionIndex + 1}-t${taskIndex + 1}`,
          'running',
          `stress-m${regionIndex + 1}`,
          createdAt
        )
      );
      createdAt += 1;
    }
  }
  return { missions, tasks };
}

/** 非均分压力输入：countsByRegion[i] = 第 i 个区域的任务数。 */
function makeUnevenInput(countsByRegion: readonly number[]): {
  missions: MissionView[];
  tasks: CharacterTask[];
} {
  const missions = countsByRegion.map((_, index) =>
    makeMission(`uneven-m${index + 1}`, `非均分区域 ${index + 1}`)
  );
  const tasks: CharacterTask[] = [];
  let createdAt = 1;
  countsByRegion.forEach((count, regionIndex) => {
    for (let taskIndex = 0; taskIndex < count; taskIndex += 1) {
      tasks.push(
        makeTask(
          `uneven-m${regionIndex + 1}-t${taskIndex + 1}`,
          'running',
          `uneven-m${regionIndex + 1}`,
          createdAt
        )
      );
      createdAt += 1;
    }
  });
  return { missions, tasks };
}

/** 断言一：所有建筑都落在**自己区域**的边界内（含建筑自身占地 BUILDING_SIZE）。 */
function assertInsideOwnRegion(buildings: readonly MapBuilding[], regions: readonly MapRegion[]): void {
  const regionById = new Map(regions.map((region) => [region.id, region]));
  for (const building of buildings) {
    const region = regionById.get(building.regionId);
    assert(region !== undefined, `建筑 ${building.id} 必须有归属区域`);
    const box = buildingBox(building);
    assert(
      box.left >= region.x &&
        box.right <= region.x + region.width &&
        box.top >= region.y &&
        box.bottom <= region.y + region.height,
      `建筑 ${building.id} 越出区域 [${region.x.toFixed(1)},${region.y.toFixed(1)},` +
        `${region.width.toFixed(1)}×${region.height.toFixed(1)}]：box=[${box.left.toFixed(1)},` +
        `${box.top.toFixed(1)},${box.right.toFixed(1)},${box.bottom.toFixed(1)}]`
    );
  }
}

/** 断言二：任意两栋建筑矩形不相交（含跨区域）。 */
function assertNoOverlap(buildings: readonly MapBuilding[]): void {
  const boxes = buildings.map(buildingBox);
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      assert(
        !overlaps(boxes[i]!, boxes[j]!),
        `建筑 ${boxes[i]!.id} 与 ${boxes[j]!.id} 矩形相交：` +
          `[${boxes[i]!.left.toFixed(1)},${boxes[i]!.top.toFixed(1)}]与` +
          `[${boxes[j]!.left.toFixed(1)},${boxes[j]!.top.toFixed(1)}]`
      );
    }
  }
}

/** 断言三：相机可访问 —— 所有建筑落在战场边界内（相机钳制范围 = WORLD_BOUNDS）。 */
function assertReachableByCamera(buildings: readonly MapBuilding[]): void {
  const bounds = DEFAULT_WORLD_BOUNDS;
  for (const building of buildings) {
    const box = buildingBox(building);
    assert(
      box.left >= bounds.x &&
        box.right <= bounds.x + bounds.width &&
        box.top >= bounds.y &&
        box.bottom <= bounds.y + bounds.height,
      `建筑 ${building.id} 落在战场边界外，相机开不到`
    );
  }
}

describe('MapBoard：压力布局的几何边界（task_1797208212809_39）', () => {
  test('12 区域 × 每区域 10 任务（120 栋）：零重叠 + 全在自己区域内 + 一个不丢', () => {
    const { missions, tasks } = makeEvenInput(12, 10);
    const board = new MapBoard({ bounds: DEFAULT_WORLD_BOUNDS });
    const result = board.sync(missions, tasks);

    // ① 一个不丢：120 条任务 → 120 栋建筑、12 个区域。
    expect(result.buildings).toHaveLength(tasks.length);
    expect(result.regions).toHaveLength(missions.length);
    expect(result.regions.reduce((sum, region) => sum + region.buildingCount, 0)).toBe(tasks.length);

    // ② 全部落在自己区域边界内。
    assertInsideOwnRegion(result.buildings, result.regions);

    // ③ 任意两栋建筑矩形不相交。
    assertNoOverlap(result.buildings);

    // ④ 相机开得到。
    assertReachableByCamera(result.buildings);
  });

  test('非均分 12 区域 / 120 任务（重区域 16 条 ⇒ 旧口径第 4 行越界）：零重叠 + 全在界内', () => {
    const counts = [16, 12, 12, 10, 10, 10, 10, 10, 10, 10, 5, 5];
    assert(
      counts.reduce((sum, value) => sum + value, 0) === 120,
      '测试输入合计应为 120'
    );
    const { missions, tasks } = makeUnevenInput(counts);
    const board = new MapBoard({ bounds: DEFAULT_WORLD_BOUNDS });
    const result = board.sync(missions, tasks);

    expect(result.buildings).toHaveLength(120);
    expect(result.regions).toHaveLength(12);
    assertInsideOwnRegion(result.buildings, result.regions);
    assertNoOverlap(result.buildings);
    assertReachableByCamera(result.buildings);
  });

  test('单区域 40 任务：零重叠 + 全在界内 + 一个不丢（单页收敛档）', () => {
    const { missions, tasks } = makeEvenInput(1, 40);
    const board = new MapBoard({ bounds: DEFAULT_WORLD_BOUNDS });
    const result = board.sync(missions, tasks);

    expect(result.buildings).toHaveLength(40);
    assertInsideOwnRegion(result.buildings, result.regions);
    assertNoOverlap(result.buildings);
  });

  test('单区域 100 任务（跨页）：零重叠 + 全在界内 + 一个不丢 + 相机开得到（分页档）', () => {
    const { missions, tasks } = makeEvenInput(1, 100);
    const board = new MapBoard({ bounds: DEFAULT_WORLD_BOUNDS });
    const result = board.sync(missions, tasks);

    expect(result.buildings).toHaveLength(100);
    assertInsideOwnRegion(result.buildings, result.regions);
    assertNoOverlap(result.buildings);
    assertReachableByCamera(result.buildings);
  });

  test('任务数回落时页归还原主（不占着空地，区域底板回到主格）', () => {
    const board = new MapBoard({ bounds: DEFAULT_WORLD_BOUNDS });
    const heavy = makeEvenInput(1, 100);
    const grown = board.sync(heavy.missions, heavy.tasks);
    const grownRegion = grown.regions[0]!;
    const baseRegion = board.sync(heavy.missions, []).regions[0]!;
    assert(
      grownRegion.height > baseRegion.height,
      '100 个任务时应摊到多页（区域底板比空区域高）'
    );

    const shrunk = board.sync(heavy.missions, []);
    expect(shrunk.regions[0]!.height).toBeCloseTo(baseRegion.height, 6);
    expect(shrunk.buildings).toHaveLength(0);
  });

  test('确定性：两块新板同输入 → 坐标逐位一致；同一块板重复 sync 不漂移', () => {
    const { missions, tasks } = makeUnevenInput([16, 12, 12, 10, 10, 10, 10, 10, 10, 10, 5, 5]);
    const first = new MapBoard({ bounds: DEFAULT_WORLD_BOUNDS }).sync(missions, tasks);
    const second = new MapBoard({ bounds: DEFAULT_WORLD_BOUNDS }).sync(missions, tasks);
    expect(second.buildings.map((b) => [b.id, b.x, b.y])).toEqual(
      first.buildings.map((b) => [b.id, b.x, b.y])
    );
    expect(second.regions.map((r) => [r.id, r.x, r.y, r.width, r.height])).toEqual(
      first.regions.map((r) => [r.id, r.x, r.y, r.width, r.height])
    );

    const board = new MapBoard({ bounds: DEFAULT_WORLD_BOUNDS });
    const one = board.sync(missions, tasks);
    const two = board.sync(missions, tasks);
    expect(two.buildings.map((b) => [b.id, b.x, b.y])).toEqual(
      one.buildings.map((b) => [b.id, b.x, b.y])
    );
  });

  test('首屏（≤ 12 个任务）布局逐位不变：老场景坐标一个像素都不许动', () => {
    const { missions, tasks } = makeEvenInput(1, 5);
    const board = new MapBoard({ bounds: DEFAULT_WORLD_BOUNDS });
    const result = board.sync(missions, tasks);
    const region = result.regions[0]!;
    const buildings = result.buildings;

    // 旧口径：4 列 × 3 行切分页高，用到的 2 行纵向居中。
    const spacingX = region.width / BUILDING_COLUMNS;
    const spacingY = region.height / BUILDING_ROWS;
    const usedRows = Math.ceil(5 / BUILDING_COLUMNS);
    const blockTop = region.y + (region.height - usedRows * spacingY) / 2;
    expect(buildings[0]!.x).toBeCloseTo(region.x + spacingX * 0.5, 6);
    expect(buildings[3]!.x).toBeCloseTo(region.x + spacingX * 3.5, 6);
    expect(buildings[0]!.y).toBeCloseTo(blockTop + spacingY * 0.5, 6);
    expect(buildings[4]!.y).toBeCloseTo(blockTop + spacingY * 1.5, 6);
    expect(buildings[4]!.x).toBeCloseTo(region.x + spacingX * 0.5, 6);
  });
});
