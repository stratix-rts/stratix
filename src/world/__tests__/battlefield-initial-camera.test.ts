/**
 * 单测：BattlefieldScene **首屏**相机的初始位姿（@since v3.3，task_210_06 / R6）。
 *
 * 事故（真实服务 + 真实 UI 探针 `/tmp/task210-r5/shots/clean3-probe.json` 实证）：
 *   建筑节点 visible=true / alpha=1、地图 10 栋建筑全部建出来，但**首屏一栋都看不见** ——
 *   未归属任务建筑的世界坐标 x=532..887 / y=96..384，而相机是 scrollX=1000 / scrollY=825 /
 *   zoom=1 / 视口 1200x750 ⇒ 建筑的屏幕坐标为负（全在视口外）。
 *   根因不是数据、不是渲染隐藏，是**初始位姿**：CameraController 的默认初态是
 *   「世界正中 + zoom=1」，那不是全景 —— 战场（3200×2400）远大于视口。
 *   而「进副本仪式」的相机归位救不了首屏：开机直接进战场时 scene data 为空 ⇒
 *   instanceId=null ⇒ 仪式不演 ⇒ 首屏位姿只能由**初始装配**决定。
 *
 * 本测覆盖三层（纯函数 + 真实控制器接缝 + 源码钉桩）：
 *   1. 纯函数：`sceneInitialPose` / `overviewPose` 在 1200x750 下的位姿（zoom<1、中心在战场正中）；
 *   2. 真实接缝：把该初态喂进**真** CameraController，按 Phaser 的 worldView 公式核对
 *      「任务建筑 (532,96) 落在相机世界视口内」，并与修复前口径（zoom=1）对照（先红后绿）；
 *   3. 源码钉桩：场景确实在**初始装配**处设这个初态，且 syncTasks / 每帧不抢用户相机，
 *      初始位姿仍照旧上报给小地图与单位层，仪式 / ESC 归位语义不变。
 *
 * why 不用截图断言：Phaser 在 node 环境起不来（无 window/document）——
 *   场景级接线用仓库既有的「源码钉桩 + 纯函数」口径（见 battlefield-scene-reset.test.ts）。
 *
 * @jest-environment node
 */

import * as fs from 'fs';
import * as path from 'path';

import type { CharacterTask, MissionView } from '../../core/types';
import {
  CameraController,
  DEFAULT_WORLD_BOUNDS,
  DEFAULT_ZOOM,
  FirstRegionFraming,
  firstPopulatedRegion,
  overviewPose,
  regionFocusPose,
  sceneInitialPose,
  type Viewport,
} from '../camera';
import { FREE_REGION_ID, MapBoard } from '../objects/task-building';

/** R5 探针里的首屏视口（真实 UI 尺寸）。 */
const VIEWPORT: Viewport = { width: 1200, height: 750 };

/** R5 探针里未归属任务建筑的世界坐标范围（取代表点）。 */
const BUILDING_TOP_LEFT = { x: 532, y: 96 };
const BUILDING_BOTTOM_RIGHT = { x: 887, y: 384 };

/** Phaser 相机的最小替身（结构类型，node 下可写）。 */
interface FakeCamera {
  scrollX: number;
  scrollY: number;
  width: number;
  height: number;
  zoom: number;
}

function fakeCamera(viewport: Viewport): FakeCamera {
  return { scrollX: 0, scrollY: 0, width: viewport.width, height: viewport.height, zoom: 1 };
}

/**
 * Phaser 相机的世界视口（worldView）—— 与 node_modules/phaser/src/cameras/2d/Camera.js
 * 的 preRender 同款公式：
 *   midPoint = scroll + size/2；显示宽高 = size/zoom；worldView 原点 = midPoint − 显示宽高/2。
 * 由此「世界点 p 落在屏幕 s」⇔ s = (p − scroll)·zoom + origin·(1 − zoom)。
 */
function worldViewOf(camera: FakeCamera): { x: number; y: number; width: number; height: number } {
  const midX = camera.scrollX + camera.width * 0.5;
  const midY = camera.scrollY + camera.height * 0.5;
  const displayWidth = camera.width / camera.zoom;
  const displayHeight = camera.height / camera.zoom;
  return {
    x: midX - displayWidth / 2,
    y: midY - displayHeight / 2,
    width: displayWidth,
    height: displayHeight,
  };
}

function contains(view: { x: number; y: number; width: number; height: number }, point: { x: number; y: number }): boolean {
  return (
    point.x >= view.x &&
    point.x <= view.x + view.width &&
    point.y >= view.y &&
    point.y <= view.y + view.height
  );
}

describe('首屏初始位姿 = 全景（task_210_06 / R6）', () => {
  test('1200x750 首屏：全景缩放 < 1，中心落在战场正中', () => {
    const pose = sceneInitialPose(VIEWPORT, DEFAULT_WORLD_BOUNDS);
    expect(pose).not.toBeNull();
    // min(1200/3200, 750/2400) = 0.3125 —— 整个战场装进视口
    expect(pose?.zoom).toBeCloseTo(0.3125, 6);
    expect(pose?.zoom).toBeLessThan(1);
    expect(pose?.center.x).toBeCloseTo(1600, 6);
    expect(pose?.center.y).toBeCloseTo(1200, 6);
  });

  test('sceneInitialPose 与 overviewPose 同源（不另写一套缩放/钳制公式）', () => {
    expect(sceneInitialPose(VIEWPORT, DEFAULT_WORLD_BOUNDS)).toEqual(overviewPose(VIEWPORT, DEFAULT_WORLD_BOUNDS));
  });

  test('退化视口不写坏缩放（交给 CameraController 的默认位姿兜底）', () => {
    expect(sceneInitialPose({ width: 0, height: 0 }, DEFAULT_WORLD_BOUNDS)).toBeNull();
    expect(sceneInitialPose({ width: -100, height: 750 }, DEFAULT_WORLD_BOUNDS)).toBeNull();
    expect(
      sceneInitialPose({ width: Number.NaN, height: 750 }, DEFAULT_WORLD_BOUNDS)
    ).toBeNull();
  });

  test('接缝：初态喂进真 CameraController ⇒ zoom/scroll 与 overviewPose 一致', () => {
    const camera = fakeCamera(VIEWPORT);
    const initial = sceneInitialPose(VIEWPORT, DEFAULT_WORLD_BOUNDS);
    const controller = new CameraController(camera, {
      viewport: () => VIEWPORT,
      worldBounds: DEFAULT_WORLD_BOUNDS,
      initial: initial ?? undefined,
    });

    expect(controller.current.zoom).toBeCloseTo(0.3125, 6);
    expect(camera.zoom).toBeCloseTo(0.3125, 6);
    // scroll = 中心 − 视口一半（CameraController 的位姿写入口，Phaser 口径）
    expect(camera.scrollX).toBeCloseTo(1600 - VIEWPORT.width / 2, 6);
    expect(camera.scrollY).toBeCloseTo(1200 - VIEWPORT.height / 2, 6);
  });

  test('回归主诉：首屏视口里看得见任务建筑 (532,96) 与 (887,384)', () => {
    const camera = fakeCamera(VIEWPORT);
    const controller = new CameraController(camera, {
      viewport: () => VIEWPORT,
      worldBounds: DEFAULT_WORLD_BOUNDS,
      initial: sceneInitialPose(VIEWPORT, DEFAULT_WORLD_BOUNDS) ?? undefined,
    });
    expect(controller.current.zoom).toBeLessThan(1);

    const view = worldViewOf(camera);
    expect(contains(view, BUILDING_TOP_LEFT)).toBe(true);
    expect(contains(view, BUILDING_BOTTOM_RIGHT)).toBe(true);
  });

  test('对照：修复前口径（默认初态 = 世界正中 + zoom=1）看不见那些建筑（先红后绿对照）', () => {
    const camera = fakeCamera(VIEWPORT);
    // 不传 initial ⇒ CameraController 用默认初态（这正是 R5 事故现场的首屏口径）
    const controller = new CameraController(camera, {
      viewport: () => VIEWPORT,
      worldBounds: DEFAULT_WORLD_BOUNDS,
    });
    expect(controller.current.zoom).toBe(1);

    const view = worldViewOf(camera);
    expect(contains(view, BUILDING_TOP_LEFT)).toBe(false);
    expect(contains(view, BUILDING_BOTTOM_RIGHT)).toBe(false);
  });

  test('退化视口时控制器仍落在合法默认位姿（不产生 NaN 缩放）', () => {
    const camera = fakeCamera(VIEWPORT);
    const controller = new CameraController(camera, {
      viewport: () => VIEWPORT,
      worldBounds: DEFAULT_WORLD_BOUNDS,
      initial: sceneInitialPose({ width: 0, height: 0 }, DEFAULT_WORLD_BOUNDS) ?? undefined,
    });
    expect(controller.current.zoom).toBe(1);
    expect(Number.isFinite(camera.scrollX)).toBe(true);
    expect(Number.isFinite(camera.scrollY)).toBe(true);
  });
});

/**
 * 场景接线（源码钉桩）：Phaser 在 node 下起不来 ⇒ 用仓库既有的 extractMethod 口径
 * 把 create() / syncTasks() / 归位方法的源码抠出来断言。
 */
describe('场景接线：初态只在初始装配设一次，其余地方不抢相机', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'scenes', 'BattlefieldScene.ts'), 'utf-8');
  const createMethod = extractMethod(source, 'create(): void {');
  const syncTasksMethod = extractMethod(
    source,
    'syncTasks(missions: readonly MissionView[], tasks: readonly CharacterTask[]): void {'
  );
  const onEscapeMethod = extractMethod(source, 'private onEscape(): void {');
  const cameraHomeMethod = extractMethod(source, 'private cameraHome(durationMs: number): void {');
  const cameraHomeNowMethod = extractMethod(source, 'private cameraHomeNow(): void {');

  test('create() 用 overviewPose 口径的初态装配相机', () => {
    expect(createMethod).toMatch(/initial: sceneInitialPose\(this\.viewport\(\), DEFAULT_WORLD_BOUNDS\)/);
    // 相机控制器仍是唯一的位姿写入口（不另起一套相机）
    expect(createMethod).toMatch(/new CameraController\(this\.cameras\.main, \{/);
    // 全仓只有这一处构造相机控制器
    expect(source.match(/new CameraController\(/g)).toHaveLength(1);
  });

  test('初始位姿仍照旧补报：小地图（camera.moved）与单位层（zoom）都拿到初值', () => {
    expect(createMethod).toMatch(
      /this\.bridge\.cameraMoved\(this\.view\.current\.center, this\.view\.current\.zoom\)/
    );
    expect(createMethod).toMatch(/this\.unitLayer\.setCameraZoom\(this\.view\.current\.zoom\)/);
  });

  test('syncTasks 不直接写相机（任务数据到达不得把用户镜头拉回初态）', () => {
    expect(syncTasksMethod).not.toMatch(/this\.view\./);
    expect(syncTasksMethod).not.toMatch(/overviewPose|sceneInitialPose/);
  });

  test('仪式 / ESC 归位语义保留（仍回 overviewPose）', () => {
    expect(onEscapeMethod).toMatch(/overviewPose\(this\.viewport\(\), DEFAULT_WORLD_BOUNDS\)/);
    expect(cameraHomeMethod).toMatch(/overviewPose\(this\.viewport\(\), DEFAULT_WORLD_BOUNDS\)/);
    expect(cameraHomeNowMethod).toMatch(/overviewPose\(this\.viewport\(\), DEFAULT_WORLD_BOUNDS\)/);
  });
});

/** 按大括号配对截出某个方法的源码块（避免用固定长度切片猜边界）。 */
function extractMethod(source: string, signature: string): string {
  const start = source.indexOf(signature);
  if (start < 0) throw new Error(`方法签名未找到：${signature}`);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`方法体括号不配对：${signature}`);
}

// ============================================================================
// R7：首个非空任务区域的一次性取景（task_210_06 / R7）
// ============================================================================

/**
 * 真实快照的任务构成（父会话同数据 A/B 探针实测口径：9 missions / 10 终态任务，
 * 10 条任务**全部未挂 mission** ⇒ 10 栋建筑全落在「未归属任务」空地区域里）。
 * why 用真数据形状：本单的验收点就是「当前真实数据下第一个且唯一非空区域是未归属区」。
 */
const REAL_MISSIONS: readonly MissionView[] = Array.from({ length: 9 }, (_, index) => ({
  id: `mission_${index + 1}`,
  title: `区域 ${index + 1}`,
  phase: 'running' as MissionView['phase'],
  unitIds: [],
  createdAt: index + 1,
}));

const REAL_TASKS: readonly CharacterTask[] = Array.from({ length: 10 }, (_, index) => ({
  id: `task_${index + 1}`,
  characterId: `char_${index + 1}`,
  prompt: `任务 ${index + 1}`,
  status: (index % 3 === 0 ? 'failed' : 'completed') as CharacterTask['status'],
  createdAt: index + 1,
  startedAt: null,
  endedAt: null,
  output: '',
  missionId: null,
}));

/** 真实数据的一次对账（真 MapBoard ⇒ 真区域 / 真建筑坐标）。 */
function syncRealData(): ReturnType<MapBoard['sync']> {
  return new MapBoard({ bounds: DEFAULT_WORLD_BOUNDS }).sync(REAL_MISSIONS, REAL_TASKS);
}

describe('首个非空任务区域的选择（纯函数）', () => {
  test('取数组顺序里第一个 buildingCount > 0 的区域（跳过前面的空区域）', () => {
    const regions = [
      { x: 0, y: 0, width: 100, height: 100, buildingCount: 0 },
      { x: 10, y: 10, width: 100, height: 100, buildingCount: 3 },
      { x: 20, y: 20, width: 100, height: 100, buildingCount: 9 },
    ];
    expect(firstPopulatedRegion(regions)?.buildingCount).toBe(3);
  });

  test('全是空区域 ⇒ null（空态不取景）', () => {
    expect(firstPopulatedRegion([{ x: 0, y: 0, width: 100, height: 100, buildingCount: 0 }])).toBeNull();
    expect(firstPopulatedRegion([])).toBeNull();
  });

  test('真实数据：9 个 mission 区域都空，第一个（也是唯一）非空区域是未归属区', () => {
    const result = syncRealData();
    expect(result.regions).toHaveLength(10);
    const region = firstPopulatedRegion(result.regions);
    expect(region?.id).toBe(FREE_REGION_ID);
    expect(region?.buildingCount).toBe(10);
    // 9 个 mission 区域都空（真实数据里没有任务挂到 mission 上）
    expect(result.regions.filter((item) => item.buildingCount > 0)).toHaveLength(1);
  });
});

describe('区域取景位姿（纯函数）', () => {
  test('缩放上限 cap 到 DEFAULT_ZOOM(1)，中心落在区域中心', () => {
    const pose = regionFocusPose(VIEWPORT, { x: 481, y: 24, width: 409, height: 432 });
    expect(pose).not.toBeNull();
    // overviewPose 的「装满视口」缩放 = min(1200/409, 750/432) = 1.736 ⇒ cap 到 1
    expect(pose?.zoom).toBeLessThanOrEqual(DEFAULT_ZOOM);
    expect(pose?.zoom).toBeCloseTo(DEFAULT_ZOOM, 6);
    expect(pose?.center.x).toBeCloseTo(481 + 409 / 2, 6);
    expect(pose?.center.y).toBeCloseTo(24 + 432 / 2, 6);
  });

  test('小区域也不放大过 1（不许把区域撑到 HUD 面板后面）', () => {
    const pose = regionFocusPose(VIEWPORT, { x: 100, y: 100, width: 60, height: 60 });
    expect(pose?.zoom).toBeCloseTo(DEFAULT_ZOOM, 6);
  });

  test('退化视口 / 退化区域 ⇒ null（不写坏缩放）', () => {
    expect(regionFocusPose({ width: 0, height: 0 }, { x: 0, y: 0, width: 10, height: 10 })).toBeNull();
    expect(regionFocusPose(VIEWPORT, { x: 0, y: 0, width: 0, height: 10 })).toBeNull();
    expect(
      regionFocusPose({ width: Number.NaN, height: 750 }, { x: 0, y: 0, width: 10, height: 10 })
    ).toBeNull();
  });
});

describe('一次性取景闸门（纯函数）', () => {
  test('第一次问要给区域，commit 之后不再给（一次性）', () => {
    const result = syncRealData();
    const gate = new FirstRegionFraming();
    expect(gate.done).toBe(false);
    expect(gate.peek(result.regions, result.buildings.length)?.id).toBe(FREE_REGION_ID);

    gate.commit();
    expect(gate.done).toBe(true);
    expect(gate.peek(result.regions, result.buildings.length)).toBeNull();
    // 后续每次状态同步 / 任务完成 / 单位同步都只是再问一次 ⇒ 永远拿不到新区域
    for (let i = 0; i < 5; i += 1) {
      expect(gate.peek(result.regions, result.buildings.length)).toBeNull();
    }
  });

  test('空态不触发取景（没有建筑 ⇒ 没有区域可取景，也不锁定闸门）', () => {
    const result = syncRealData();
    const gate = new FirstRegionFraming();
    expect(gate.peek(result.regions, 0)).toBeNull();
    expect(gate.peek(result.regions, Number.NaN)).toBeNull();
    expect(gate.done).toBe(false);
  });

  test('init 复位后可以再来一次（场景实例被 Phaser 复用 ⇒ 新场景重新取景）', () => {
    const result = syncRealData();
    const gate = new FirstRegionFraming();
    gate.peek(result.regions, result.buildings.length);
    gate.commit();
    expect(gate.peek(result.regions, result.buildings.length)).toBeNull();

    gate.reset();
    expect(gate.done).toBe(false);
    expect(gate.peek(result.regions, result.buildings.length)?.id).toBe(FREE_REGION_ID);
  });
});

describe('真接缝：真实 CameraController + 真实数据 ⇒ 建筑进入世界视口', () => {
  test('首个非空区域取景后，10 栋建筑全部落在世界视口内（可读尺度）', () => {
    const result = syncRealData();
    const region = firstPopulatedRegion(result.regions);
    expect(region).not.toBeNull();

    const camera = fakeCamera(VIEWPORT);
    const controller = new CameraController(camera, {
      viewport: () => VIEWPORT,
      worldBounds: DEFAULT_WORLD_BOUNDS,
      initial: sceneInitialPose(VIEWPORT, DEFAULT_WORLD_BOUNDS) ?? undefined,
    });
    // R6 的首屏全景先落在那儿（zoom=0.3125）
    expect(controller.current.zoom).toBeCloseTo(0.3125, 6);

    // R7：首批真实数据到达 ⇒ 对第一个非空区域取景一次
    const pose = regionFocusPose(VIEWPORT, {
      x: region?.x ?? 0,
      y: region?.y ?? 0,
      width: region?.width ?? 0,
      height: region?.height ?? 0,
    });
    expect(pose).not.toBeNull();
    controller.apply(pose!);

    expect(controller.current.zoom).toBeCloseTo(DEFAULT_ZOOM, 6);
    const view = worldViewOf(camera);
    for (const building of result.buildings) {
      expect(contains(view, { x: building.x, y: building.y })).toBe(true);
    }
    // 整块区域也在视口内（不是只露几栋）
    expect(contains(view, { x: region?.x ?? 0, y: region?.y ?? 0 })).toBe(true);
    expect(
      contains(view, { x: (region?.x ?? 0) + (region?.width ?? 0), y: (region?.y ?? 0) + (region?.height ?? 0) })
    ).toBe(true);
  });

  test('取景后的建筑尺度 = 1:1，比 R6 全景（0.3125）大 3.2 倍（这才叫可读）', () => {
    const result = syncRealData();
    const region = firstPopulatedRegion(result.regions);
    const camera = fakeCamera(VIEWPORT);
    const controller = new CameraController(camera, {
      viewport: () => VIEWPORT,
      worldBounds: DEFAULT_WORLD_BOUNDS,
      initial: sceneInitialPose(VIEWPORT, DEFAULT_WORLD_BOUNDS) ?? undefined,
    });
    const pose = regionFocusPose(VIEWPORT, {
      x: region?.x ?? 0,
      y: region?.y ?? 0,
      width: region?.width ?? 0,
      height: region?.height ?? 0,
    });
    controller.apply(pose!);

    const overview = overviewPose(VIEWPORT, DEFAULT_WORLD_BOUNDS);
    expect(controller.current.zoom / overview.zoom).toBeCloseTo(3.2, 6);
    // 建筑在屏幕上的边长：全景下 48*0.3125 = 15px（只剩小点）⇒ 取景后 48px
    expect(48 * overview.zoom).toBeLessThan(20);
    expect(48 * controller.current.zoom).toBeCloseTo(48, 6);
  });
});

describe('场景接线（R7）：一次性取景 + ESC 全景不变', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'scenes', 'BattlefieldScene.ts'), 'utf-8');
  const initMethod = extractMethod(source, 'init(data?: unknown): void {');
  const syncTasksMethod = extractMethod(
    source,
    'syncTasks(missions: readonly MissionView[], tasks: readonly CharacterTask[]): void {'
  );
  const frameMethod = extractMethod(
    source,
    'private frameFirstTaskRegion(result: MapSyncResult): void {'
  );
  const onEscapeMethod = extractMethod(source, 'private onEscape(): void {');

  test('init() 复位取景闸门（场景实例复用 ⇒ 新场景可再取景一次）', () => {
    expect(initMethod).toMatch(/this\.taskRegionFraming\.reset\(\)/);
  });

  test('syncTasks 仍先做同一份 mapBoard.sync 与全部表现层投影，再谈取景', () => {
    const syncIndex = syncTasksMethod.indexOf('this.mapBoard.sync(');
    const buildingIndex = syncTasksMethod.indexOf('this.buildingLayer.sync(result)');
    const flowIndex = syncTasksMethod.indexOf('this.dependencyFlowLayer.sync(');
    const frameIndex = syncTasksMethod.indexOf('this.frameFirstTaskRegion(result)');
    expect(syncIndex).toBeGreaterThanOrEqual(0);
    expect(buildingIndex).toBeGreaterThan(syncIndex);
    expect(flowIndex).toBeGreaterThan(buildingIndex);
    // 取景排在全部投影之后
    expect(frameIndex).toBeGreaterThan(flowIndex);
  });

  test('syncTasks 不直接写相机（相机写入只走一次性取景入口）', () => {
    expect(syncTasksMethod).not.toMatch(/this\.view\./);
    expect(syncTasksMethod).not.toMatch(/panBy|zoomBy|tweenCameraTo/);
  });

  test('取景入口：peek → regionFocusPose → apply → commit（一次性，且不另写钳制公式）', () => {
    expect(frameMethod).toMatch(/this\.taskRegionFraming\.peek\(result\.regions, result\.buildings\.length\)/);
    expect(frameMethod).toMatch(/regionFocusPose\(this\.viewport\(\)/);
    expect(frameMethod).toMatch(/this\.view\.apply\(pose\)/);
    expect(frameMethod).toMatch(/this\.taskRegionFraming\.commit\(\)/);
    // 顺序：先算位姿（算不出来就不消耗机会）⇒ 再 commit ⇒ 最后 apply
    expect(frameMethod.indexOf('regionFocusPose(')).toBeLessThan(frameMethod.indexOf('commit()'));
    expect(frameMethod.indexOf('commit()')).toBeLessThan(frameMethod.indexOf('this.view.apply(pose)'));
    // 不许出现第二套钳制 / 平移缩放公式
    expect(frameMethod).not.toMatch(/clampCameraCenter|panBy|zoomBy|scrollX|scrollY/);
  });

  test('取景后补报位姿（小地图视口框要跟上这次取景）', () => {
    expect(frameMethod).toMatch(/this\.scheduleCameraFlush\(\)/);
  });

  test('全仓只有一处取景闸门（不会多处抢镜头）', () => {
    expect(source.match(/new FirstRegionFraming\(/g)).toHaveLength(1);
  });

  test('ESC 仍回 R6 全景（取景不改变归位语义）', () => {
    expect(onEscapeMethod).toMatch(/overviewPose\(this\.viewport\(\), DEFAULT_WORLD_BOUNDS\)/);
    // ESC 不重置取景闸门 ⇒ 回全景之后 syncTasks 也不会再把镜头抢回区域
    expect(onEscapeMethod).not.toMatch(/taskRegionFraming/);
  });
});
