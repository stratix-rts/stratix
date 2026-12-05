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

import {
  CameraController,
  DEFAULT_WORLD_BOUNDS,
  overviewPose,
  sceneInitialPose,
  type Viewport,
} from '../camera';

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

  test('syncTasks 不碰相机（任务数据到达不得把用户镜头拉回初态）', () => {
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
