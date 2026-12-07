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
      return { id, regionId: 'r1', x, y, state: 'foundation', failed: false };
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
