/**
 * 回归单测（@since v3.3，task_210_06 / R8）：**场景装配后主动重放当前 WorldState**。
 *
 * 事故（R7 连续两轮真实 A/B 的第二轮裁决）：
 *   同一候选、同一数据连续跑两轮 —— 第一轮 10 栋建筑全部在中央可读；
 *   第二轮 worldStore 已经是 activeInstanceId=wsp_sandbox / tasks=10，
 *   但场景 mapBuildings=0、syncs=[]、events=[]、replay=[]，相机只有 R6 全景。
 *   根因 = **时序**：远程合同「state 快照先于 world project.changed」
 *   ⇒ 快照在**桥订阅之前**就到了（core/store.ts 的 subscribe 不回放历史）
 *   ⇒ 那份快照对战场永远缺席 ⇒ R3 的延迟重放只是「补发一次」，仍依赖时序运气。
 *
 * R8 的确定性接缝：场景在**全部表现层与相机控制器装配完成后**，
 *   从组合根给的**唯一** worldStore 读口主动重放当前快照（快照早到 / 晚到都覆盖）。
 *
 * 本测分三组（结构与仓库既有口径一致）：
 *   ① 行为组：真桥接层 —— refresh 后端口收到当前副本的实体、跨副本过滤不变、
 *      destroy 后不再转发、没注入读口时是空操作；
 *   ② 装配契约组：场景源码钉桩 —— registry 读口注入、createWorldBridge 接线、
 *      refresh 调用排在建筑层 / 光路层 / 单位层 / 相机控制器 / 副本名牌**之后**；
 *   ③ 取景组（真 FirstRegionFraming + 真 CameraController + 真 MapBoard）：
 *      首批 refresh 触发**一次**区域取景，随后 project.changed / POST_RENDER / 再次 refresh
 *      都不再抢镜头。
 *
 * why 场景级接线用源码钉桩：Phaser 在 node 环境起不来（无 window/document）——
 *   仓库既有先例（battlefield-initial-camera.test.ts / battlefield-scene-reset.test.ts）。
 *
 * @jest-environment node
 */

import * as fs from 'fs';
import * as path from 'path';

import { emitState, resetBus } from '../../core/bus';
import { createInitialState } from '../../core/store';
import {
  DEFAULT_INSTANCE_ID,
  type CharacterTask,
  type MissionView,
  type UnitView,
  type WorldState,
} from '../../core/types';
import { createWorldBridge, type WorldScenePort } from '../bridge/bus-adapter';
import {
  CameraController,
  DEFAULT_WORLD_BOUNDS,
  DEFAULT_ZOOM,
  FirstRegionFraming,
  regionFocusPose,
  sceneInitialPose,
  type Viewport,
} from '../camera';
import { MapBoard } from '../objects/task-building';

// ============================================================================
// 夹具
// ============================================================================

const INSTANCE_A = 'wsp_sandbox';
const INSTANCE_B = 'wsp_other';
const VIEWPORT: Viewport = { width: 1200, height: 750 };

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

/** 9 个编组任务区域（真实数据量级：mission 底下没有角色任务 ⇒ 区域全空）。 */
function nineMissions(instanceId: string): MissionView[] {
  return Array.from({ length: 9 }, (_, index) => ({
    id: `mission_${index + 1}`,
    title: `区域 ${index + 1}`,
    phase: 'running' as MissionView['phase'],
    unitIds: [],
    createdAt: index + 1,
    instanceId,
  }));
}

/** 10 条终态任务（全部未挂 mission ⇒ 10 栋建筑都落在「未归属任务」空地区域）。 */
function terminalTasks(instanceId: string): CharacterTask[] {
  return Array.from({ length: 10 }, (_, index) => ({
    id: `task_${index + 1}`,
    characterId: `char_${index + 1}`,
    prompt: `任务 ${index + 1}`,
    status: (index % 3 === 0 ? 'failed' : 'completed') as CharacterTask['status'],
    createdAt: index + 1,
    startedAt: null,
    endedAt: null,
    output: '',
    missionId: null,
    instanceId,
  }));
}

/** 当前副本的完整快照（真实数据的形状）。 */
function snapshotOf(instanceId: string): WorldState {
  return {
    ...createInitialState(),
    activeInstanceId: instanceId,
    missions: nineMissions(instanceId),
    tasks: terminalTasks(instanceId),
    units: [
      {
        id: 'unit_1',
        name: '单位 1',
        status: 'idle',
        missionId: null,
        power: 1,
        characterId: 'char_1',
        instanceId,
      },
    ],
  };
}

/** 端口记录器（WorldScenePort 的最小实现 + 任务转发留底）。 */
interface PortRecord {
  units: UnitView[][];
  tasks: CharacterTask[][];
  missions: MissionView[][];
  instanceViews: Array<{ title: string } | null>;
}

function emptyRecord(): PortRecord {
  return { units: [], tasks: [], missions: [], instanceViews: [] };
}

function recordingPort(record: PortRecord): WorldScenePort {
  return {
    syncUnits(units) {
      record.units.push([...units]);
    },
    syncSelection() {
      // 选择集与本测无关。
    },
    syncTasks(missions, tasks) {
      record.missions.push([...missions]);
      record.tasks.push([...tasks]);
    },
    syncInstanceView(view) {
      record.instanceViews.push(view);
    },
  };
}

// ============================================================================
// ① 行为组：真桥接层的 refresh 语义
// ============================================================================

describe('桥接层主动重放（task_210_06 / R8）', () => {
  beforeEach(() => {
    resetBus();
  });

  afterEach(() => {
    resetBus();
  });

  test('没有任何新 emit 的情况下，refresh 也能把当前快照推给场景', () => {
    const state = snapshotOf(INSTANCE_A);
    const record = emptyRecord();
    const bridge = createWorldBridge(recordingPort(record), { readState: () => state });

    expect(record.units).toHaveLength(0);
    expect(record.tasks).toHaveLength(0);

    bridge.refresh?.();

    expect(record.units).toHaveLength(1);
    expect(record.units[0].map((unit) => unit.id)).toEqual(['unit_1']);
    expect(record.tasks[0]).toHaveLength(10);
    expect(record.missions[0]).toHaveLength(9);
    // 副本视图也走同一份投影（名牌的数据源）
    expect(record.instanceViews).toHaveLength(1);
    bridge.destroy();
  });

  test('跨副本过滤不变：别的副本的实体不会被 refresh 带进来', () => {
    const state = snapshotOf(INSTANCE_A);
    const polluted: WorldState = {
      ...state,
      units: [
        ...state.units,
        {
          id: 'unit_foreign',
          name: '别的副本',
          status: 'idle',
          missionId: null,
          power: 1,
          characterId: 'char_x',
          instanceId: INSTANCE_B,
        },
      ],
      tasks: [
        ...(state.tasks ?? []),
        {
          id: 'task_foreign',
          characterId: 'char_x',
          prompt: '别的副本的任务',
          status: 'completed',
          createdAt: 1,
          startedAt: null,
          endedAt: null,
          output: '',
          missionId: null,
          instanceId: INSTANCE_B,
        },
      ],
    };
    const record = emptyRecord();
    const bridge = createWorldBridge(recordingPort(record), { readState: () => polluted });

    bridge.refresh?.();

    expect(record.units[0].map((unit) => unit.id)).toEqual(['unit_1']);
    expect(record.tasks[0].map((task) => task.id)).not.toContain('task_foreign');
    expect(record.tasks[0]).toHaveLength(10);
    bridge.destroy();
  });

  test('refresh 之后 scope 口径与总线下行一致（同一份投影，不是第二份逻辑）', () => {
    const state = snapshotOf(INSTANCE_B);
    const record = emptyRecord();
    const bridge = createWorldBridge(recordingPort(record), { readState: () => state });

    expect(bridge.scope()).toBe(DEFAULT_INSTANCE_ID);
    bridge.refresh?.();
    expect(bridge.scope()).toBe(INSTANCE_B);
    bridge.destroy();
  });

  test('destroy 之后 refresh 不再转发（不为已死场景驱动表现）', () => {
    const state = snapshotOf(INSTANCE_A);
    const record = emptyRecord();
    const bridge = createWorldBridge(recordingPort(record), { readState: () => state });

    bridge.destroy();
    bridge.refresh?.();

    expect(record.units).toHaveLength(0);
    expect(record.tasks).toHaveLength(0);
  });

  test('没注入读口时 refresh 是空操作（dev / 老夹具行为一字不变）', () => {
    const record = emptyRecord();
    const bridge = createWorldBridge(recordingPort(record));

    expect(() => bridge.refresh?.()).not.toThrow();
    expect(record.units).toHaveLength(0);
    expect(record.tasks).toHaveLength(0);
    bridge.destroy();
  });

  test('refresh 不新建状态：转发出去的就是读口此刻的那份快照', () => {
    const state = snapshotOf(INSTANCE_A);
    const record = emptyRecord();
    const bridge = createWorldBridge(recordingPort(record), { readState: () => state });

    bridge.refresh?.();

    expect(record.units[0][0]).toBe(state.units[0]);
    bridge.destroy();
  });
});

// ============================================================================
// ③ 取景组：真 FirstRegionFraming + 真 CameraController + 真 MapBoard
// ============================================================================

/**
 * 场景取景接缝的最小替身：真 MapBoard（真区域 / 真建筑）+ 真 FirstRegionFraming（一次性闸门）
 *   + 真 CameraController（唯一的位姿写入口）。
 *
 * why 可以这样替：场景的取景逻辑只有三步 —— 对账 → 问闸门 → 算位姿并写相机，
 *   三步用的都是仓库里的**真件**（camera/camera-nav.ts + objects/task-building.ts），
 *   替身只负责把这三步按场景的顺序串起来 ⇒ 断言的是生产行为，不是复刻。
 */
class FramingHarness {
  readonly board = new MapBoard({ bounds: DEFAULT_WORLD_BOUNDS });
  readonly gate = new FirstRegionFraming();
  readonly controller: CameraController;
  /** 相机被写入的次数（取景只有第一次会写 ⇒ 断言「不重复抢镜头」）。 */
  writes = 0;
  /** 场景侧任务投影被驱动的次数（0 = 战场没收到任何任务 ⇒ 建筑一栋都不出）。 */
  taskSyncs = 0;

  constructor() {
    this.controller = new CameraController(fakeCamera(VIEWPORT), {
      viewport: () => VIEWPORT,
      worldBounds: DEFAULT_WORLD_BOUNDS,
      initial: sceneInitialPose(VIEWPORT, DEFAULT_WORLD_BOUNDS) ?? undefined,
    });
  }

  /** 场景的 syncTasks 同步路径（对账 → 表现层投影 → 一次性取景）。 */
  syncTasks(missions: readonly MissionView[], tasks: readonly CharacterTask[]): void {
    this.taskSyncs += 1;
    const result = this.board.sync(missions, tasks);
    const region = this.gate.peek(result.regions, result.buildings.length);
    if (!region) return;
    const pose = regionFocusPose(VIEWPORT, {
      x: region.x,
      y: region.y,
      width: region.width,
      height: region.height,
    });
    if (!pose) return;
    this.gate.commit();
    this.writes += 1;
    this.controller.apply(pose);
  }
}

describe('首批 refresh 触发一次区域取景，之后不再抢镜头（task_210_06 / R8 × R7）', () => {
  beforeEach(() => {
    resetBus();
  });

  afterEach(() => {
    resetBus();
  });

  test('refresh → 取景一次；project.changed 补发 / 再次 refresh 都不再动相机', () => {
    const state = snapshotOf(INSTANCE_A);
    const harness = new FramingHarness();
    const record = emptyRecord();
    const bridge = createWorldBridge(
      {
        syncUnits: () => undefined,
        syncSelection: () => undefined,
        syncTasks: (missions, tasks) => harness.syncTasks(missions, tasks),
      },
      { readState: () => state },
    );

    // R6 首屏全景先落在那儿（zoom=0.3125）
    expect(harness.controller.current.zoom).toBeCloseTo(0.3125, 6);

    // ① 首批 refresh（快照早于桥订阅到达的确定性补丁）⇒ 取景一次
    bridge.refresh?.();
    expect(harness.writes).toBe(1);
    expect(harness.controller.current.zoom).toBeCloseTo(DEFAULT_ZOOM, 6);
    const framedCenter = harness.controller.current.center;

    // ② project.changed 的补发（R3 的延迟重放）再来一份同样的快照 ⇒ 不再取景
    emitState(state);
    expect(harness.writes).toBe(1);
    expect(harness.controller.current.center).toEqual(framedCenter);

    // ③ 再次 refresh（POST_RENDER / 其它触发点）⇒ 依然不取景
    bridge.refresh?.();
    expect(harness.writes).toBe(1);
    expect(harness.controller.current.center).toEqual(framedCenter);
    expect(harness.controller.current.zoom).toBeCloseTo(DEFAULT_ZOOM, 6);

    bridge.destroy();
  });

  test('负对照：没有 refresh 时，那份早到的快照对战场永远缺席（R8 的存在性依据）', () => {
    const state = snapshotOf(INSTANCE_A);
    const harness = new FramingHarness();
    const bridge = createWorldBridge({
      syncUnits: () => undefined,
      syncSelection: () => undefined,
      syncTasks: (missions, tasks) => harness.syncTasks(missions, tasks),
    });

    // 快照在桥订阅之前就到了（订阅不回放历史）⇒ 端口一次都没被驱动
    expect(harness.taskSyncs).toBe(0);
    expect(harness.writes).toBe(0);
    expect(harness.controller.current.zoom).toBeCloseTo(0.3125, 6);

    // 之后没有任何新广播 ⇒ 战场永远拿不到任务 ⇒ 建筑永远出不来（这正是 R7 第二轮的现象）
    expect(harness.taskSyncs).toBe(0);
    bridge.destroy();
  });
});

// ============================================================================
// ② 装配契约组：场景源码钉桩（Phaser 在 node 下起不来）
// ============================================================================

const SCENE_SOURCE = fs.readFileSync(
  path.join(__dirname, '..', 'scenes', 'BattlefieldScene.ts'),
  'utf-8'
);
const MAIN_ENTRY_SOURCE = fs.readFileSync(
  path.join(__dirname, '..', '..', 'app', 'main', 'main-entry.ts'),
  'utf-8'
);

describe('场景装配契约：读口注入 + 桥接线 + 重放时机（task_210_06 / R8）', () => {
  const createMethod = extractMethod(SCENE_SOURCE, 'create(): void {');

  test('create() 从 registry 取读口并交给 createWorldBridge', () => {
    expect(createMethod).toMatch(/this\.registry\.get\(WORLD_STATE_READ_KEY\)/);
    expect(createMethod).toMatch(/createWorldBridge\(this, \{ readState \}\)/);
  });

  test('重放排在全部表现层与相机控制器**之后**（否则第一批数据打在空引用上）', () => {
    const refreshIndex = createMethod.indexOf('this.bridge.refresh?.()');
    expect(refreshIndex).toBeGreaterThanOrEqual(0);
    // 单位层
    expect(refreshIndex).toBeGreaterThan(createMethod.indexOf('new UnitLayer('));
    // 建筑层
    expect(refreshIndex).toBeGreaterThan(createMethod.indexOf('new BuildingLayer('));
    // 依赖光路层
    expect(refreshIndex).toBeGreaterThan(createMethod.indexOf('new DependencyFlowLayer('));
    // 相机控制器（R6 的首屏全景初态也在这之前落位）
    expect(refreshIndex).toBeGreaterThan(createMethod.indexOf('new CameraController('));
    // 进副本名牌（仪式与名牌都是表现层的一部分）
    expect(refreshIndex).toBeGreaterThan(createMethod.indexOf('new InstanceNameplate('));
  });

  test('桥构造时不立刻重放（那时建筑层还不存在）', () => {
    const bridgeIndex = createMethod.indexOf('createWorldBridge(this, { readState })');
    const refreshIndex = createMethod.indexOf('this.bridge.refresh?.()');
    expect(bridgeIndex).toBeGreaterThanOrEqual(0);
    expect(refreshIndex).toBeGreaterThan(bridgeIndex);
    // 桥构造那一行里不得夹带 refresh
    expect(createMethod.slice(bridgeIndex, bridgeIndex + 120)).not.toMatch(/refresh/);
  });

  test('组合根把**唯一**的 worldStore 读口注入 registry（真相只有一份）', () => {
    expect(MAIN_ENTRY_SOURCE).toMatch(
      /booting\.registry\.set\(WORLD_STATE_READ_KEY, \(\) => worldStore\.getState\(\)\)/
    );
    // 不许在组合根另造第二份状态（读口现取，不缓存快照）
    expect(MAIN_ENTRY_SOURCE).not.toMatch(/WORLD_STATE_READ_KEY, \(\) => createInitialState/);
  });

  test('world 层不 import core/store（铁律：只有组合根认识 store）', () => {
    expect(SCENE_SOURCE).not.toMatch(/from '\.\.\/\.\.\/core\/store'/);
    expect(SCENE_SOURCE).not.toMatch(/worldStore/);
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
