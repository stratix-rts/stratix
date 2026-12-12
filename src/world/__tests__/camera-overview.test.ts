/**
 * @jest-environment node
 */

import * as fs from 'fs';
import * as path from 'path';

import { emitCommand, resetBus } from '../../core/bus';
import type { Point, WorldEvent } from '../../core/types';
import { createCoreRuntime } from '../../core/runtime';
import { createStore } from '../../core/store';
import { createWorldBridge, type WorldScenePort } from '../bridge/bus-adapter';
// task_224 / S2a 追加的导入（上方既有 import 行一字未动）。
import { emitWorldEvent, onWorldEvent } from '../../core/bus';
import { DEFAULT_WORLD_BOUNDS } from '../camera';
import type { MapBuilding } from '../objects/task-building';
import { BattlefieldScene } from '../scenes/BattlefieldScene';
import { CAMERA_METRICS } from '../theme';
// task_223 / S5 追加的导入（上方既有 import 行一字未动）。
import type Phaser from 'phaser';
import type { AtlasUnitSummary } from '../../core/project/atlas-projection';
import type { ProjectOverviewItem } from '../bridge/bus-adapter';
import { TaskFxBoard } from '../objects/task-fx';
import { TaskFxLayer } from '../objects/task-fx-layer';
import type { UnitRegistry } from '../objects/unit-registry';

// Phaser 在 node 下起不来：桩只够 new BattlefieldScene()（同 keyboard-priority.test.ts 的口径），
// 镜头相关的成员在夹具里逐个打桩，被测的是场景里真实的 onEscape / syncCameraExitOverview。
jest.mock('phaser', () => {
  class Scene {
    settings: unknown;
    constructor(config?: unknown) {
      this.settings = config ?? {};
    }
  }
  return {
    __esModule: true,
    default: { Scene, Scenes: { Events: { SHUTDOWN: 'shutdown' } } },
  };
});

afterEach(() => {
  resetBus();
});

test('命令经真实 runtime 与 bridge 到达场景，任务和活跃副本保持不变', () => {
  const store = createStore({
    activeInstanceId: 'wsp_alpha',
    missions: [{ id: 'm1', title: '保留任务', phase: 'running', unitIds: [], createdAt: 1 }],
    tasks: [{
      id: 't1',
      characterId: 'c1',
      prompt: '仍在执行',
      status: 'running',
      output: '',
      createdAt: 1,
      startedAt: 2,
      endedAt: null,
    }],
  });
  const before = store.getState();
  const runtime = createCoreRuntime({ store });
  const stop = runtime.start();
  let overviewCalls = 0;
  const port: WorldScenePort = {
    syncUnits: () => undefined,
    syncSelection: () => undefined,
    syncCameraOverview: () => { overviewCalls += 1; },
  };
  const bridge = createWorldBridge(port);

  emitCommand({ type: 'camera.overview' });

  expect(overviewCalls).toBe(1);
  expect(store.getState()).toBe(before);
  expect(store.getState().activeInstanceId).toBe('wsp_alpha');
  expect(store.getState().missions).toBe(before.missions);
  expect(store.getState().tasks).toBe(before.tasks);

  bridge.destroy();
  stop();
});

describe('BattlefieldScene 全景接线', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'scenes', 'BattlefieldScene.ts'), 'utf8');
  const overviewMethod = extractMethod(source, 'syncCameraOverview(): void {');
  const homeMethod = extractMethod(source, 'private cameraHome(durationMs: number): void {');
  const escapeMethod = extractMethod(source, 'private onEscape(): void {');

  test('顶栏入口与 ESC 都复用 cameraHome；cameraHome 仍走 overviewPose', () => {
    expect(overviewMethod).toContain('this.cameraHome(CAMERA_METRICS.moveDurationMs)');
    expect(homeMethod).toContain('overviewPose(this.viewport(), DEFAULT_WORLD_BOUNDS)');
    expect(escapeMethod).toContain('this.syncCameraOverview()');
    expect(overviewMethod).not.toMatch(/syncTasks|syncUnits|mapBoard|units\.destroy|project\./);
    expect(overviewMethod).not.toMatch(/overviewPose\(/);
  });
});

function extractMethod(source: string, signature: string): string {
  const start = source.indexOf(signature);
  if (start < 0) throw new Error(`方法签名未找到：${signature}`);
  let depth = 0;
  for (let index = source.indexOf('{', start); index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    else if (source[index] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, index + 1);
    }
  }
  throw new Error(`方法体括号不配对：${signature}`);
}

// ============================================================================
// task_224 / S2a：离开总览（camera.exit-overview）+ 视图态广播（camera.viewmode）
// ============================================================================

test('task_224 / S2a：camera.exit-overview 经真实 runtime 与 bridge 到达场景，状态与活跃副本不变', () => {
  const store = createStore({
    activeInstanceId: 'wsp_alpha',
    missions: [{ id: 'm1', title: '保留任务', phase: 'running', unitIds: [], createdAt: 1 }],
    tasks: [{
      id: 't1',
      characterId: 'c1',
      prompt: '仍在执行',
      status: 'running',
      output: '',
      createdAt: 1,
      startedAt: 2,
      endedAt: null,
    }],
  });
  const before = store.getState();
  const runtime = createCoreRuntime({ store });
  const stop = runtime.start();
  let exitCalls = 0;
  let overviewCalls = 0;
  const port: WorldScenePort = {
    syncUnits: () => undefined,
    syncSelection: () => undefined,
    syncCameraOverview: () => { overviewCalls += 1; },
    syncCameraExitOverview: () => { exitCalls += 1; },
  };
  const bridge = createWorldBridge(port);

  emitCommand({ type: 'camera.exit-overview' });

  // 恰好一次，且不会顺手触发「回全景」那条
  expect(exitCalls).toBe(1);
  expect(overviewCalls).toBe(0);
  expect(store.getState()).toBe(before);
  expect(store.getState().activeInstanceId).toBe('wsp_alpha');
  expect(store.getState().missions).toBe(before.missions);
  expect(store.getState().tasks).toBe(before.tasks);

  bridge.destroy();
  stop();
});

test('task_224 / S2a：bridge.cameraViewMode 直接发 camera.viewmode 到 world 总线，不走 cameraMoved 的合并窗口', () => {
  const seen: WorldEvent[] = [];
  const unsubscribe = onWorldEvent((event) => seen.push(event));
  // 时钟冻住：两次 cameraMoved 落在同一毫秒 ⇒ 第二次被合并窗口扣下（既有的节流行为，对照组）。
  const bridge = createWorldBridge(
    { syncUnits: () => undefined, syncSelection: () => undefined },
    { now: () => 1000 },
  );

  bridge.cameraMoved({ x: 1, y: 2 }, 1);
  bridge.cameraMoved({ x: 3, y: 4 }, 1);
  bridge.cameraViewMode('overview');
  bridge.cameraViewMode('battlefield');

  // 翻转是低频离散事件：两条都当场到达（吞掉一次 HUD 就会停在错的态上）。
  expect(seen).toEqual([
    { type: 'camera.moved', center: { x: 1, y: 2 }, zoom: 1 },
    { type: 'camera.viewmode', mode: 'overview' },
    { type: 'camera.viewmode', mode: 'battlefield' },
  ]);

  bridge.destroy();
  unsubscribe();
});

describe('task_224 / S2a：BattlefieldScene 视图态接线', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'scenes', 'BattlefieldScene.ts'), 'utf8');
  const escapeMethod = extractMethod(source, 'private onEscape(): void {');
  const exitMethod = extractMethod(source, 'syncCameraExitOverview(): void {');
  const overviewMethod = extractMethod(source, 'syncCameraOverview(): void {');
  const writePortMethod = extractMethod(source, 'private setProjectOverviewVisible(visible: boolean): void {');
  const emitMethod = extractMethod(source, 'private emitCameraViewMode(): void {');
  const syncMethod = extractMethod(
    source,
    'syncProjectOverview(items: readonly ProjectOverviewItem[]): void {',
  );

  test('离开总览：隐藏项目标记 + 补间到 demoFocusZoom；不高亮建筑、不碰项目 / 任务', () => {
    expect(exitMethod).toContain('this.setProjectOverviewVisible(false)');
    expect(exitMethod).toContain('CAMERA_METRICS.demoFocusZoom');
    expect(exitMethod).toContain('this.scheduleCameraFlush()');
    expect(exitMethod).not.toContain('highlight(');
    // 收尾与 syncCameraOverview 同一组（解除跟随 / 导演让位 / 清橡皮筋）
    for (const line of [
      'this.releaseFollow();',
      'this.releaseDirector();',
      'this.view.clearOvershoot();',
      'this.rubberOffset = { x: 0, y: 0 };',
    ]) {
      expect(overviewMethod).toContain(line);
      expect(exitMethod).toContain(line);
    }
    expect(exitMethod).not.toMatch(/syncTasks|syncUnits|mapBoard|units\.destroy|project\./);
    // 不高亮也不清高亮（高亮归 syncDemoFocus 管）
    expect(exitMethod).not.toContain('this.buildingLayer');
  });

  test('落点回退链与 syncDemoFocus 同源：任务建筑区第一栋 → 第一个单位 → 世界中心', () => {
    expect(exitMethod).toContain('this.mapBuildings[0]');
    expect(exitMethod).toContain('this.units.list()[0]?.position');
    expect(exitMethod).toContain('DEFAULT_WORLD_BOUNDS.x + DEFAULT_WORLD_BOUNDS.width / 2');
    expect(exitMethod).toContain('DEFAULT_WORLD_BOUNDS.y + DEFAULT_WORLD_BOUNDS.height / 2');
  });

  test('ESC 在两态之间切换：总览态回战场，战场态回全景；仪式与输入焦点两条分支在前', () => {
    expect(escapeMethod).toContain('this.syncCameraExitOverview()');
    expect(escapeMethod).toContain('this.syncCameraOverview()');
    expect(escapeMethod.indexOf("if (owner === 'ceremony')")).toBeLessThan(
      escapeMethod.indexOf('this.syncCameraExitOverview()'),
    );
    expect(escapeMethod.indexOf("if (owner === 'input') return;")).toBeLessThan(
      escapeMethod.indexOf('this.syncCameraExitOverview()'),
    );
    // 回战场排在回全景之前（否则永远走不到）
    expect(escapeMethod.indexOf('this.syncCameraExitOverview()')).toBeLessThan(
      escapeMethod.indexOf('this.syncCameraOverview();'),
    );
    expect(escapeMethod).not.toMatch(/taskRegionFraming/);
  });

  test('项目标记可见性只有一个写口，且写口必对账视图态', () => {
    expect(source.match(/projectOverviewLayer\.setVisible\(/g)).toHaveLength(1);
    expect(writePortMethod).toContain('this.projectOverviewLayer.setVisible(visible)');
    expect(writePortMethod).toContain('this.emitCameraViewMode()');
    // 没翻转什么都不发：态 = 标记层可不可见，与上次广播过的态不同才发
    expect(emitMethod).toContain("this.projectOverviewLayer?.visible === true ? 'overview' : 'battlefield'");
    expect(emitMethod).toContain('if (mode === this.lastViewMode) return;');
    expect(emitMethod).toContain('this.bridge.cameraViewMode(mode)');
    // 标记清单同步的末尾补一次对账
    expect(syncMethod).toContain('this.projectOverviewLayer.sync(items)');
    expect(syncMethod.indexOf('this.projectOverviewLayer.sync(items)')).toBeLessThan(
      syncMethod.indexOf('this.emitCameraViewMode()'),
    );
  });

  describe('真实场景方法（Phaser 桩 + 真实桥接层）', () => {
    /** 夹具里的项目标记层：只要 visible / setVisible / sync 三个面。 */
    interface FakeOverviewLayer {
      visible: boolean;
      setVisible(visible: boolean): void;
      sync(items: unknown): void;
    }

    /** 场景内部形状（只取本单要碰的那些成员）。 */
    interface SceneInternals {
      registry: { get(key: string): unknown };
      nameplate: unknown;
      bridge: ReturnType<typeof createWorldBridge>;
      projectOverviewLayer: FakeOverviewLayer | null;
      view: { clearOvershoot: jest.Mock; apply: jest.Mock; current: { center: Point; zoom: number } };
      viewport: () => { width: number; height: number };
      releaseFollow: jest.Mock;
      releaseDirector: jest.Mock;
      tweenCameraTo: jest.Mock;
      /** Phaser 的补间器（真实 tweenCameraTo 只用到 addCounter）。 */
      tweens: { addCounter: jest.Mock };
      scheduleCameraFlush: jest.Mock;
      mapBuildings: readonly MapBuilding[];
      units: { list(): Array<{ position: Point }> };
      onEscape(): void;
      syncCameraOverview(): void;
      syncCameraExitOverview(): void;
      syncCameraCenter(x: number, y: number): void;
      syncProjectOverview(items: unknown[]): void;
    }

    function building(id: string, x: number, y: number): MapBuilding {
      return {
        id,
        regionId: 'r1',
        x,
        y,
        state: 'foundation',
        phase: 'queued',
        failed: false,
        cancelled: false,
        windowLight: 'progress',
      };
    }

    /** 真实 new 出来的场景 + 真实桥接层（port 就是场景自己）；镜头相关成员打桩。 */
    function makeScene(options: {
      layerVisible: boolean;
      buildings?: readonly MapBuilding[];
      unitPositions?: readonly Point[];
    }): { internals: SceneInternals; layer: FakeOverviewLayer; realTweenCameraTo: (pose: { center: Point; zoom: number }) => void } {
      const scene = new BattlefieldScene();
      const internals = scene as unknown as SceneInternals;
      // 打桩之前先留住真实的 tweenCameraTo（个别用例要走它的真实实现）。
      const realTweenCameraTo = (
        scene as unknown as { tweenCameraTo(pose: { center: Point; zoom: number }): void }
      ).tweenCameraTo.bind(scene);
      const layer: FakeOverviewLayer = {
        visible: options.layerVisible,
        setVisible: (visible) => {
          layer.visible = visible;
        },
        sync: () => undefined,
      };
      const unitPositions = options.unitPositions ?? [];
      internals.registry = { get: () => undefined };
      internals.nameplate = null;
      internals.projectOverviewLayer = layer;
      internals.bridge = createWorldBridge(scene);
      internals.view = { clearOvershoot: jest.fn(), apply: jest.fn(), current: { center: { x: 0, y: 0 }, zoom: 1 } };
      internals.viewport = () => ({ width: 1280, height: 720 });
      internals.releaseFollow = jest.fn();
      internals.releaseDirector = jest.fn();
      internals.tweenCameraTo = jest.fn();
      internals.tweens = { addCounter: jest.fn(() => ({ remove: jest.fn(), getValue: () => 1 })) };
      internals.scheduleCameraFlush = jest.fn();
      internals.mapBuildings = options.buildings ?? [];
      internals.units = { list: () => unitPositions.map((position) => ({ position })) };
      return { internals, layer, realTweenCameraTo };
    }

    function viewModeEvents(seen: readonly WorldEvent[]): WorldEvent[] {
      return seen.filter((event) => event.type === 'camera.viewmode');
    }

    test('ESC 是开关：战场态回全景（广播 overview）⇒ 再按回战场（广播 battlefield）⇒ 再按又回全景', () => {
      const seen: WorldEvent[] = [];
      const unsubscribe = onWorldEvent((event) => seen.push(event));
      const { internals, layer } = makeScene({
        layerVisible: false,
        buildings: [building('t1', 532, 96), building('t2', 887, 384)],
        unitPositions: [{ x: 100, y: 200 }],
      });
      const overview: WorldEvent = { type: 'camera.viewmode', mode: 'overview' };
      const battlefield: WorldEvent = { type: 'camera.viewmode', mode: 'battlefield' };

      // 初始 = 战场态（标记不可见）：还没广播过任何视图态
      expect(viewModeEvents(seen)).toEqual([]);

      // 第 1 次：战场态 ⇒ 回全景（既有行为），标记重新可见 ⇒ 广播 overview
      internals.onEscape();
      expect(layer.visible).toBe(true);
      expect(viewModeEvents(seen)).toEqual([overview]);

      // 第 2 次：总览态 ⇒ 回战场：隐藏标记 ⇒ 广播 battlefield 一次
      internals.onEscape();
      expect(layer.visible).toBe(false);
      expect(viewModeEvents(seen)).toEqual([overview, battlefield]);
      // 收尾与回全景同一组（两次 ESC 各做了一次）
      expect(internals.releaseFollow).toHaveBeenCalledTimes(2);
      expect(internals.releaseDirector).toHaveBeenCalledTimes(2);
      expect(internals.view.clearOvershoot).toHaveBeenCalledTimes(2);
      // 回战场那一手：补间一次、落点是任务建筑区的第一栋（不是第一个单位）、缩放 = demoFocusZoom
      expect(internals.tweenCameraTo).toHaveBeenCalledTimes(2);
      const pose = internals.tweenCameraTo.mock.calls[1][0] as { center: Point; zoom: number };
      expect(pose.center).toMatchObject({ x: 532, y: 96 });
      expect(pose.zoom).toBe(CAMERA_METRICS.demoFocusZoom);
      // 只有回战场补排了一次位姿 flush（回全景走的是 cameraHome，不经 scheduleCameraFlush）
      expect(internals.scheduleCameraFlush).toHaveBeenCalledTimes(1);

      // 第 3 次：又回全景 ⇒ 又是 overview（每翻一次只广播一次）
      internals.onEscape();
      expect(layer.visible).toBe(true);
      expect(viewModeEvents(seen)).toEqual([overview, battlefield, overview]);
      unsubscribe();
    });

    test('camera.exit-overview 经真实桥接层到达场景 ⇒ 标记隐藏 + 视图态回到 battlefield', () => {
      const seen: WorldEvent[] = [];
      const unsubscribe = onWorldEvent((event) => seen.push(event));
      const { internals, layer } = makeScene({ layerVisible: false, buildings: [building('t1', 532, 96)] });

      // 先进总览（既有入口）：标记可见，广播 overview
      internals.syncCameraOverview();
      expect(layer.visible).toBe(true);

      // 顶栏品牌位的「返回战场」：world 通道上的事件 → 桥接层 → 场景
      emitWorldEvent({ type: 'camera.exit-overview' });

      expect(layer.visible).toBe(false);
      expect(internals.tweenCameraTo).toHaveBeenCalledTimes(2);
      expect(viewModeEvents(seen)).toEqual([
        { type: 'camera.viewmode', mode: 'overview' },
        { type: 'camera.viewmode', mode: 'battlefield' },
      ]);
      unsubscribe();
    });

    test('态以标记层的实际可见性为准：标记清单同步的末尾对账一次，之后 ESC 才认得出「在总览」', () => {
      const seen: WorldEvent[] = [];
      const unsubscribe = onWorldEvent((event) => seen.push(event));
      // 标记层构造即 visible（project-overview-layer.ts 的 shown 初值），但还没人对账过。
      const { internals, layer } = makeScene({ layerVisible: true, buildings: [building('t1', 532, 96)] });
      expect(viewModeEvents(seen)).toEqual([]);

      // state 通道把项目清单推到场景：sync(items) 之后补一次对账 ⇒ 如实广播 overview
      internals.syncProjectOverview([]);
      expect(viewModeEvents(seen)).toEqual([{ type: 'camera.viewmode', mode: 'overview' }]);

      // 对账之后 ESC 认得出总览态 ⇒ 回战场 ⇒ 广播 battlefield
      internals.onEscape();
      expect(layer.visible).toBe(false);
      expect(viewModeEvents(seen)).toEqual([
        { type: 'camera.viewmode', mode: 'overview' },
        { type: 'camera.viewmode', mode: 'battlefield' },
      ]);
      // 清单再同步、态没变 ⇒ 不再广播
      internals.syncProjectOverview([]);
      expect(viewModeEvents(seen)).toHaveLength(2);
      unsubscribe();
    });

    test('总览态下任何一次细节镜头补间 ⇒ 标记隐藏、广播 battlefield（真实的 tweenCameraTo 也只走唯一写口）', () => {
      const seen: WorldEvent[] = [];
      const unsubscribe = onWorldEvent((event) => seen.push(event));
      const { internals, layer, realTweenCameraTo } = makeScene({ layerVisible: false });
      const overview: WorldEvent = { type: 'camera.viewmode', mode: 'overview' };
      const battlefield: WorldEvent = { type: 'camera.viewmode', mode: 'battlefield' };

      internals.syncCameraOverview();
      expect(viewModeEvents(seen)).toEqual([overview]);

      // 真实的 tweenCameraTo（拖拽 / 小地图 / 导演 / 演示聚焦都经它动镜头）：第一手就是隐藏标记
      realTweenCameraTo({ center: { x: 100, y: 200 }, zoom: 1 });

      expect(internals.tweens.addCounter).toHaveBeenCalledTimes(1);
      expect(layer.visible).toBe(false);
      expect(viewModeEvents(seen)).toEqual([overview, battlefield]);
      unsubscribe();
    });

    test('已在总览态时再点「返回全局」：终态仍是总览（标记可见、最后广播的是 overview）', () => {
      const seen: WorldEvent[] = [];
      const unsubscribe = onWorldEvent((event) => seen.push(event));
      const { internals, layer } = makeScene({ layerVisible: false });

      internals.syncCameraOverview();
      internals.syncCameraOverview();

      expect(layer.visible).toBe(true);
      const events = viewModeEvents(seen);
      expect(events[events.length - 1]).toEqual({ type: 'camera.viewmode', mode: 'overview' });
      unsubscribe();
    });

    test('没翻转什么都不发：标记本就不可见时，重复隐藏 / 跳转 / 同步清单都不广播视图态', () => {
      const seen: WorldEvent[] = [];
      const unsubscribe = onWorldEvent((event) => seen.push(event));
      const { internals, layer } = makeScene({ layerVisible: false, buildings: [building('t1', 532, 96)] });

      internals.syncCameraCenter(11, 22);
      internals.syncCameraCenter(33, 44);
      internals.syncCameraExitOverview();
      internals.syncProjectOverview([]);

      expect(layer.visible).toBe(false);
      expect(viewModeEvents(seen)).toEqual([]);
      unsubscribe();
    });
  });
});


// ============================================================================
// task_223 / S5：单位身旁待办徽标的场景接线
// （清单同步 syncProjectOverview + 项目标记显隐唯一写口 setProjectOverviewVisible → syncQueuedBadges）
// ============================================================================

describe('task_223 / S5：BattlefieldScene 待办徽标接线（源码钉桩）', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'scenes', 'BattlefieldScene.ts'), 'utf8');
  const syncMethod = extractMethod(
    source,
    'syncProjectOverview(items: readonly ProjectOverviewItem[]): void {',
  );
  const writePortMethod = extractMethod(
    source,
    'private setProjectOverviewVisible(visible: boolean): void {',
  );
  const badgeMethod = extractMethod(source, 'private syncQueuedBadges(): void {');

  test('清单同步与显隐写口都对账一次徽标；对账读的是本次的清单', () => {
    expect(syncMethod).toContain('this.syncQueuedBadges();');
    expect(syncMethod).toContain('this.lastProjectOverviewItems = items;');
    expect(syncMethod.indexOf('this.lastProjectOverviewItems = items;')).toBeLessThan(
      syncMethod.indexOf('this.syncQueuedBadges();'),
    );
    expect(syncMethod.indexOf('this.projectOverviewLayer.sync(items)')).toBeLessThan(
      syncMethod.indexOf('this.syncQueuedBadges();'),
    );
    expect(writePortMethod).toContain('this.syncQueuedBadges();');
    // 写口原有的两步原位不动：先改可见性，再对账视图态
    expect(writePortMethod).toContain('this.projectOverviewLayer.setVisible(visible)');
    expect(writePortMethod).toContain('this.emitCameraViewMode()');
  });

  test('徽标输入只认当前副本的 units，并把总览态一并递给任务表现层', () => {
    expect(badgeMethod).toContain('this.taskFxLayer?.syncQueuedBadges?.(');
    expect(badgeMethod).toContain('.units');
    expect(badgeMethod).toContain('item.current');
    expect(badgeMethod).toContain("this.projectOverviewLayer?.visible === true");
    // 只做字段翻译：不另数一份任务（条数来自 S3 的 queuedTaskCount）
    expect(badgeMethod).toContain('queuedCount: unit.queuedTaskCount');
    expect(badgeMethod).not.toMatch(/state\.tasks|countQueued|\.tasks\b/);
  });
});

/** 端到端用例里的假 Phaser 场景（只实现 TaskFxLayer 建徽标用得到的那几个面）。 */
class BadgeFakeGraphics {
  destroyed = false;
  fillStyle(): this { return this; }
  fillCircle(): this { return this; }
  fillRoundedRect(): this { return this; }
  clear(): this { return this; }
  destroy(): void { this.destroyed = true; }
}

class BadgeFakeText {
  destroyed = false;
  constructor(public text: string) {}
  setOrigin(): this { return this; }
  setText(text: string): this { this.text = text; return this; }
  destroy(): void { this.destroyed = true; }
}

class BadgeFakeContainer {
  name = '';
  destroyed = false;
  constructor(public x: number, public y: number, readonly children: Array<BadgeFakeGraphics | BadgeFakeText>) {}
  setName(name: string): this { this.name = name; return this; }
  setDepth(): this { return this; }
  setPosition(x: number, y: number): this { this.x = x; this.y = y; return this; }
  destroy(): void {
    this.destroyed = true;
    for (const child of this.children) child.destroy();
  }
}

function makeBadgeFakeScene(): {
  scene: Phaser.Scene;
  containers: BadgeFakeContainer[];
  texts: BadgeFakeText[];
} {
  const containers: BadgeFakeContainer[] = [];
  const texts: BadgeFakeText[] = [];
  const scene = {
    add: {
      graphics: () => new BadgeFakeGraphics(),
      text: (_x: number, _y: number, text: string) => {
        const object = new BadgeFakeText(text);
        texts.push(object);
        return object;
      },
      container: (x: number, y: number, children: Array<BadgeFakeGraphics | BadgeFakeText>) => {
        const object = new BadgeFakeContainer(x, y, children);
        containers.push(object);
        return object;
      },
    },
    time: { addEvent: () => ({ remove: jest.fn() }) },
  };
  return { scene: scene as unknown as Phaser.Scene, containers, texts };
}

describe('task_223 / S5：真实场景方法 —— 徽标输入的翻译与总览态（Phaser 桩）', () => {
  /** 夹具里的项目标记层：只要 visible / setVisible / sync 三个面。 */
  interface BadgeOverviewLayer {
    visible: boolean;
    setVisible(visible: boolean): void;
    sync(items: unknown): void;
  }

  /** 场景内部形状（只取本单要碰的那些成员；镜头相关成员的桩法同上方 S2a 夹具）。 */
  interface BadgeSceneInternals {
    registry: { get(key: string): unknown };
    nameplate: unknown;
    bridge: ReturnType<typeof createWorldBridge>;
    projectOverviewLayer: BadgeOverviewLayer | null;
    taskFxLayer: { syncQueuedBadges: jest.Mock };
    view: { clearOvershoot: jest.Mock; current: { center: Point; zoom: number } };
    viewport: () => { width: number; height: number };
    releaseFollow: jest.Mock;
    releaseDirector: jest.Mock;
    tweenCameraTo: jest.Mock;
    scheduleCameraFlush: jest.Mock;
    syncCameraOverview(): void;
    syncCameraExitOverview(): void;
    syncProjectOverview(items: readonly ProjectOverviewItem[]): void;
  }

  function unit(id: string, status: AtlasUnitSummary['status'], queuedTaskCount: number): AtlasUnitSummary {
    return { id, name: id, status, statusColor: 'gray', queuedTaskCount };
  }

  function item(patch: Partial<ProjectOverviewItem> = {}): ProjectOverviewItem {
    // 缺省 = 非当前副本（读缓存摘要那条路）：units 恒 null（S4a 的口径）
    return {
      instanceId: 'wsp_alpha',
      projectName: 'Alpha',
      current: false,
      archived: false,
      active: null,
      activeTaskCount: null,
      queuedTaskCount: null,
      unitStatusCounts: null,
      units: null,
      anomalyLabels: null,
      hasAnomaly: null,
      directoryMissing: false,
      ...patch,
    };
  }

  /** 当前副本的三个单位：闲着有 2 条 / 在跑 0 条 / 离线 3 条。 */
  const CURRENT_UNITS: readonly AtlasUnitSummary[] = [
    unit('u-a', 'idle', 2),
    unit('u-b', 'executing', 0),
    unit('u-c', 'offline', 3),
  ];

  function currentItem(): ProjectOverviewItem {
    return item({ current: true, units: CURRENT_UNITS });
  }

  /** 场景期望递给表现层的徽标输入：三条原样翻译，场景不筛不判。 */
  const TRANSLATED = [
    { unitId: 'u-a', status: 'idle', queuedCount: 2 },
    { unitId: 'u-b', status: 'executing', queuedCount: 0 },
    { unitId: 'u-c', status: 'offline', queuedCount: 3 },
  ];

  /** 真实 new 出来的场景；任务表现层换成一个记录器（只看场景递了什么）。 */
  function makeBadgeScene(layerVisible: boolean): {
    internals: BadgeSceneInternals;
    layer: BadgeOverviewLayer;
    syncQueuedBadges: jest.Mock;
  } {
    const scene = new BattlefieldScene();
    const internals = scene as unknown as BadgeSceneInternals;
    const layer: BadgeOverviewLayer = {
      visible: layerVisible,
      setVisible: (visible: boolean) => {
        layer.visible = visible;
      },
      sync: () => undefined,
    };
    const syncQueuedBadges = jest.fn();
    internals.registry = { get: () => undefined };
    internals.nameplate = null;
    internals.projectOverviewLayer = layer;
    internals.taskFxLayer = { syncQueuedBadges };
    internals.bridge = createWorldBridge(scene);
    internals.view = { clearOvershoot: jest.fn(), current: { center: { x: 0, y: 0 }, zoom: 1 } };
    internals.viewport = () => ({ width: 1280, height: 720 });
    internals.releaseFollow = jest.fn();
    internals.releaseDirector = jest.fn();
    internals.tweenCameraTo = jest.fn();
    internals.scheduleCameraFlush = jest.fn();
    return { internals, layer, syncQueuedBadges };
  }

  test('清单同步：只认当前副本那一条的单位摘要（哪怕它排在后面），原样翻译成徽标输入', () => {
    const { internals, syncQueuedBadges } = makeBadgeScene(false);

    // 非当前副本排在前面：它的 units 是 null，不许被当成「没有单位」，也不许抢在当前副本前面
    internals.syncProjectOverview([
      item({ instanceId: 'wsp_beta', projectName: 'Beta' }),
      currentItem(),
      item({ instanceId: 'wsp_gamma', projectName: 'Gamma' }),
    ]);

    expect(syncQueuedBadges).toHaveBeenCalledTimes(1);
    // 0 条与离线也原样递：画不画由表现层的 shouldShowQueuedBadge 裁决，场景不另判一份
    expect(syncQueuedBadges.mock.calls[0]).toEqual([TRANSLATED, { overview: false }]);
    internals.bridge.destroy();
  });

  test('没有当前副本的 units（非当前副本恒 null）/ 还没收到过清单 ⇒ 递空数组，不编造', () => {
    const { internals, syncQueuedBadges } = makeBadgeScene(false);

    internals.syncProjectOverview([]);
    internals.syncProjectOverview([item({ instanceId: 'wsp_beta', projectName: 'Beta' })]);

    expect(syncQueuedBadges).toHaveBeenCalledTimes(2);
    expect(syncQueuedBadges.mock.calls[0]).toEqual([[], { overview: false }]);
    expect(syncQueuedBadges.mock.calls[1]).toEqual([[], { overview: false }]);
    internals.bridge.destroy();
  });

  test('进总览 ⇒ 带着总览态对账（徽标全收）；回战场 ⇒ 用最近一份清单重新对账', () => {
    const { internals, layer, syncQueuedBadges } = makeBadgeScene(false);

    internals.syncProjectOverview([currentItem()]);
    expect(layer.visible).toBe(false);
    expect(syncQueuedBadges.mock.calls[0]).toEqual([TRANSLATED, { overview: false }]);

    // 回全景（ESC / 顶栏「返回全局」）：标记可见 = 总览态
    internals.syncCameraOverview();
    expect(layer.visible).toBe(true);
    expect(syncQueuedBadges.mock.calls[1]).toEqual([TRANSLATED, { overview: true }]);

    // 回战场（总览态下 ESC / 顶栏「返回战场」）：标记隐藏，按最近一份清单重新对账
    internals.syncCameraExitOverview();
    expect(layer.visible).toBe(false);
    expect(syncQueuedBadges.mock.calls[2]).toEqual([TRANSLATED, { overview: false }]);
    expect(syncQueuedBadges).toHaveBeenCalledTimes(3);
    internals.bridge.destroy();
  });

  test('标记层本就可见时，清单同步带着总览态对账', () => {
    const { internals, syncQueuedBadges } = makeBadgeScene(true);

    internals.syncProjectOverview([currentItem()]);

    expect(syncQueuedBadges.mock.calls[0]).toEqual([TRANSLATED, { overview: true }]);
    internals.bridge.destroy();
  });

  test('端到端：真实场景方法 × 真实 TaskFxLayer ⇒ 徽标真的建在单位右下方，进总览收起、回战场重现', () => {
    const fake = makeBadgeFakeScene();
    const scene = new BattlefieldScene();
    const internals = scene as unknown as BadgeSceneInternals & { units: UnitRegistry };
    const layer: BadgeOverviewLayer = {
      visible: false,
      setVisible: (visible: boolean) => {
        layer.visible = visible;
      },
      sync: () => undefined,
    };
    internals.registry = { get: () => undefined };
    internals.nameplate = null;
    internals.projectOverviewLayer = layer;
    internals.bridge = createWorldBridge(scene);
    internals.view = { clearOvershoot: jest.fn(), current: { center: { x: 0, y: 0 }, zoom: 1 } };
    internals.viewport = () => ({ width: 1280, height: 720 });
    internals.releaseFollow = jest.fn();
    internals.releaseDirector = jest.fn();
    internals.tweenCameraTo = jest.fn();
    internals.scheduleCameraFlush = jest.fn();
    // 单位先在场：场景自己的注册表（位置真相在这里），表现层与它共用同一份
    internals.units.sync([
      { id: 'u-a', name: '甲', status: 'busy', missionId: null, power: 1 },
      { id: 'u-b', name: '乙', status: 'idle', missionId: null, power: 1 },
    ]);
    const anchorA = internals.units.get('u-a')?.position;
    expect(anchorA).toBeDefined();
    const taskFx = new TaskFxLayer(fake.scene, internals.units, new TaskFxBoard({ now: () => 0 }));
    internals.taskFxLayer = taskFx as unknown as BadgeSceneInternals['taskFxLayer'];

    // state 通道把项目清单推到场景
    internals.syncProjectOverview([currentItem()]);

    const built = fake.containers.filter((container) => container.name === 'task-queued-badge');
    // 只有「闲着但排着 2 条」的甲有徽标；在跑 0 条的乙没有
    expect(built).toHaveLength(1);
    expect([built[0].x, built[0].y]).toEqual([anchorA!.x + 14, anchorA!.y + 18]);
    expect(fake.texts.map((text) => text.text)).toEqual(['2']);

    // 进总览：徽标收起
    internals.syncCameraOverview();
    expect(layer.visible).toBe(true);
    expect(built[0].destroyed).toBe(true);
    expect(fake.containers.filter((container) => !container.destroyed)).toHaveLength(0);

    // 回战场：按最近一份清单重新建出来
    internals.syncCameraExitOverview();
    const revived = fake.containers.filter((container) => !container.destroyed);
    expect(revived).toHaveLength(1);
    expect([revived[0].x, revived[0].y]).toEqual([anchorA!.x + 14, anchorA!.y + 18]);
    expect(fake.texts.map((text) => text.text)).toEqual(['2', '2']);

    taskFx.destroy();
    expect(revived[0].destroyed).toBe(true);
    internals.bridge.destroy();
  });
});
