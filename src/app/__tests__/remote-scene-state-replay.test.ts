/**
 * 回归单测（task_210_06 R3）：**remote project.changed 后的场景态重放 + 副本守卫**。
 *
 * R2 真机探针的裁决：战场建筑间歇消失不是 MapBoard / scope / 渲染问题，是时序竞态 ——
 *   远程合同「state 快照先于 world project.changed」（core/types.ts 的 project.changed 注释）
 *   ⇒ 进副本的那份快照在旧桥退订后、新桥订阅前就到了；scene.start 重建场景
 *   （init() 清 mapBuildings，create() 里 createWorldBridge 只订阅**未来**的 onState）
 *   ⇒ 那份快照对战场永远缺席，建筑出不出来取决于之后是否恰好还有别的快照。
 * R3 的修复：stopSceneSwitch 的远程分支不再「完全不回发」，改为**延迟重放**
 *   （scheduleRemoteSceneStateReplay —— main-entry.ts 导出的注入式 helper；
 *   本机 `if (!remote) emitState(...)` 同步补发行为不变）。
 *
 * 结构（BattlefieldScene 在 node 里起不来 —— Phaser 要 window，与 R2 同一口径）：
 *   ① 行为组：装载 main-entry.ts 的**真实** helper + 真实 core/bus + 真实
 *      createWorldBridge（scope 过滤）+ 真实 MapBoard。时序与真机一致：
 *      快照已入 worldStore → 旧桥退订 → project.changed → 新桥晚一拍订阅 →
 *      延迟重放 → MapBoard 得 7 栋；再模拟回调前切到另一副本 / 大厅，旧状态不得重放。
 *      why 不直接 import 组合根：main-entry 是 vite 装配脚本 —— 顶层 import 图含
 *      Phaser / lit 组件 / css?inline，node 测试环境没有对应映射，整图 import 必炸；
 *      helper 本体全注入、零模块依赖，单文件 CJS 转译（ts-jest 同一条转译路径）+
 *      桩 require 装载 —— 跑的就是生产那份源码，不是复刻。
 *   ② 装配契约组：main-entry.ts 源码文本钉住 —— R2 临时调试句柄已删（交付禁令）、
 *      stopSceneSwitch 的远程接线与本机同步补发原样保留、pagehide 撤挂起回调。
 *
 * @since task_210_06 R3。
 */

import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';
import * as vm from 'vm';

import { emitState, onState, resetBus, type Unsubscribe } from '../../core/bus';
import { createInitialState, worldStore } from '../../core/store';
import type { CharacterTask, MissionView, UnitView, WorldState } from '../../core/types';
import { createWorldBridge, type WorldScenePort } from '../../world/bridge/bus-adapter';
import { FREE_REGION_ID, MapBoard, type MapBuilding } from '../../world/objects/task-building';

// ============================================================================
// 装载 main-entry.ts 的真实 helper（见文件头「结构①」的 why）
// ============================================================================

const MAIN_ENTRY = path.join(__dirname, '..', 'main', 'main-entry.ts');
const MAIN_ENTRY_SOURCE = fs.readFileSync(MAIN_ENTRY, 'utf8');

/** helper 的结构签名（组合根的类型不能 import —— 与生产定义逐字同形，漂移由 typecheck 守门）。 */
type ReplayHelper = (
  instanceId: string,
  ports: {
    readonly getState: () => WorldState;
    readonly emitState: (state: WorldState) => void;
    readonly schedule: (callback: () => void) => () => void;
  },
) => () => void;

function loadReplayHelper(): ReplayHelper {
  // ts-jest 同款的单文件 CJS 转译（不做类型检查 —— 类型由仓库三向 typecheck 守门）。
  const { outputText } = ts.transpileModule(MAIN_ENTRY_SOURCE, {
    fileName: MAIN_ENTRY,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  });
  const sandboxModule = { exports: {} as Record<string, unknown> };
  vm.runInNewContext(outputText, {
    // 全桩：helper 零模块依赖，顶层 import 的运行时对象在本测无人触碰。
    require: () => ({}),
    module: sandboxModule,
    exports: sandboxModule.exports,
    // 文件尾的装配入口读 document.readyState —— 给「尚未加载」桩，safeBoot 不会跑。
    document: { readyState: 'loading', addEventListener: () => undefined },
  });
  const helper = sandboxModule.exports.scheduleRemoteSceneStateReplay;
  if (typeof helper !== 'function') {
    throw new Error('main-entry.ts 未导出 scheduleRemoteSceneStateReplay —— R3 装配契约被破坏');
  }
  return helper as ReplayHelper;
}

// ============================================================================
// 夹具（R2 同款量级：9 missions / 7 终态任务 / 3 单位，全部归属进入的副本）
// ============================================================================

const T0 = 1_700_000_000_000;
const INSTANCE_A = 'wsp_enter';
const INSTANCE_B = 'wsp_other';
/** 与生产 REMOTE_SCENE_STATE_REPLAY_DELAY_MS 同值（生产行为由装配契约组钉住）。 */
const REPLAY_DELAY_MS = 50;
const WORLD_BOUNDS = { x: 0, y: 0, width: 3200, height: 2400 };

/** 9 条编组任务（事故现场同量级；全部归属 INSTANCE_A）。 */
function nineMissions(): MissionView[] {
  return Array.from({ length: 9 }, (_, index) => ({
    id: `mission-${index + 1}`,
    title: `编组任务 ${index + 1}`,
    phase: 'done' as const,
    unitIds: [],
    createdAt: T0 + index,
    instanceId: INSTANCE_A,
  }));
}

/** 事故现场的任务形状：3 完成 + 4 失败 = 7 条全终态（R2 的同款分布）。 */
function terminalTasks(): CharacterTask[] {
  const tasks: CharacterTask[] = [];
  for (let index = 0; index < 7; index += 1) {
    const failed = index >= 3;
    tasks.push({
      id: `task-${index + 1}`,
      characterId: index % 2 === 0 ? 'ch-a' : 'ch-b',
      prompt: '把基地东侧的补给线修好',
      status: failed ? 'failed' : 'completed',
      output: failed ? '超时' : '补给线已修复。',
      createdAt: T0 + 1_000 + index * 10,
      startedAt: T0 + 2_000 + index * 10,
      endedAt: T0 + 60_000 + index * 10,
      instanceId: INSTANCE_A,
    });
  }
  return tasks;
}

/** 事故现场的 3 个角色单位（真机锚点：3 个角色在场上）。 */
function threeUnits(): UnitView[] {
  return ['ch-a', 'ch-b', 'ch-c'].map((characterId, index) => ({
    id: `unit_${characterId}`,
    name: `单位 ${index + 1}`,
    status: 'idle' as const,
    missionId: null,
    power: 1,
    characterId,
    instanceId: INSTANCE_A,
  }));
}

/** 进副本那一刻的快照（remote feed 两行 `setState(() => state)` 覆盖后的投影形状）。 */
function accidentSnapshot(): WorldState {
  return {
    ...createInitialState(),
    activeInstanceId: INSTANCE_A,
    missions: nineMissions(),
    tasks: terminalTasks(),
    units: threeUnits(),
  };
}

/** 只换活跃副本、实体为空的投影（切到别副本的半途 / 大厅态）。 */
function emptySnapshot(instanceId: string | null): WorldState {
  return {
    ...createInitialState(),
    activeInstanceId: instanceId,
  };
}

// ============================================================================
// 渲染侧装配（与 R2 同款：真实桥 + 记录端口 + 真实 MapBoard）
// ============================================================================

/** 端口记录器：桥转发什么，这里原样留底（WorldScenePort 的最小实现）。 */
interface PortRecord {
  units: UnitView[][];
  tasks: CharacterTask[][];
  missions: MissionView[][];
}

function emptyRecord(): PortRecord {
  return { units: [], tasks: [], missions: [] };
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
  };
}

// ============================================================================
// 行为组：真实 helper × 真实总线 × 真实桥 × 真实 MapBoard
// ============================================================================

describe('task_210_06 R3：remote 场景态重放（延迟 + 副本守卫）', () => {
  let replayHelper: ReplayHelper;
  let stops: Unsubscribe[];
  /** 总线 state 通道的补发计数（断言「只补发一次 / 未补发」的依据）。 */
  let emitted: WorldState[];

  beforeAll(() => {
    replayHelper = loadReplayHelper();
  });

  beforeEach(() => {
    resetBus();
    jest.useFakeTimers();
    stops = [];
    emitted = [];
    stops.push(onState((state) => emitted.push(state)));
    // 投影缓存里已站着事故现场（进副本快照已到 —— 远程合同的时序前提）。
    worldStore.setState(() => accidentSnapshot());
  });

  afterEach(() => {
    jest.useRealTimers();
    stops.forEach((stop) => stop());
    stops = [];
    resetBus();
  });

  /** 生产 stopSceneSwitch 远程分支的原样接线（emitState = core/bus 同一个）。 */
  function scheduleReplay(instanceId: string): () => void {
    return replayHelper(instanceId, {
      getState: () => worldStore.getState(),
      emitState,
      schedule: (callback) => {
        const timer = setTimeout(callback, REPLAY_DELAY_MS);
        return () => clearTimeout(timer);
      },
    });
  }

  test('竞态回归：快照已入 worldStore → project.changed → 新桥晚一拍订阅 → 延迟重放 → MapBoard 7 栋', () => {
    // ① 进副本快照已广播一次（feed 两行）——「旧场景的桥」还订阅着（project.changed 之前）。
    const oldRecord = emptyRecord();
    const oldBridge = createWorldBridge(recordingPort(oldRecord));
    emitState(worldStore.getState());
    expect(oldRecord.tasks.at(-1)).toHaveLength(7); // 旧桥看得到（合同：state 先于 project.changed）

    // ② project.changed → scene.start：旧桥随 shutdown 退订（它再也不会转发）。
    oldBridge.destroy();

    // ③ 生产装配原样：stopSceneSwitch 的远程分支调 helper（调度前守卫此刻通过）。
    const cancel = scheduleReplay(INSTANCE_A);

    // ④ 新桥晚一拍订阅（Phaser create 里 createWorldBridge 的时点）。
    const newRecord = emptyRecord();
    const newBridge = createWorldBridge(recordingPort(newRecord));
    expect(newRecord.tasks).toHaveLength(0); // 订阅不回放历史（core/store.ts）—— 不补发就永远收不到

    // ⑤ 延迟重放触发。
    const mark = emitted.length;
    jest.advanceTimersByTime(REPLAY_DELAY_MS);

    // ⑥ 新桥端口拿到当前态（scope 过滤后 9 missions / 7 终态任务 / 3 units 全到）。
    const tasks = newRecord.tasks.at(-1) ?? [];
    const missions = newRecord.missions.at(-1) ?? [];
    expect(tasks).toHaveLength(7);
    expect(tasks.every((task) => ['completed', 'failed'].includes(task.status))).toBe(true);
    expect(tasks.every((task) => task.instanceId === INSTANCE_A)).toBe(true);
    expect(missions).toHaveLength(9);
    expect(newRecord.units.at(-1)).toHaveLength(3);

    // ⑦ 真实 MapBoard（与 BattlefieldScene 同一构造口径，R2 同款断言）：7 栋。
    const result = new MapBoard({ bounds: WORLD_BOUNDS }).sync(missions, tasks);
    const buildings: readonly MapBuilding[] = result.buildings;
    expect(buildings).toHaveLength(7);
    const projectedTaskIds = new Set(buildings.map((building) => building.id));
    expect(tasks.filter((task) => projectedTaskIds.has(task.id) && task.status === 'completed')).toHaveLength(3);
    expect(tasks.filter((task) => projectedTaskIds.has(task.id) && task.status === 'failed')).toHaveLength(4);
    expect(buildings.every((building) => building.regionId === FREE_REGION_ID)).toBe(true);

    // ⑧ 补发语义：只发一次、发的就是 worldStore 现读态（不新建数据 —— 同一引用）。
    expect(emitted.length - mark).toBe(1);
    expect(emitted.at(-1)).toBe(worldStore.getState());

    newBridge.destroy();
    cancel();
  });

  test('负对照（R3 之前的「远程完全不回发」）：新桥永远看不到那份快照 —— 0 栋', () => {
    // 与主回归同一时序，唯独不调 helper —— 这就是 R2 真机探针抓到的间歇现象：
    // 之后恰好没有别的快照时，建筑一栋都出不来（修复的存在性依据）。
    const oldBridge = createWorldBridge(recordingPort(emptyRecord()));
    emitState(worldStore.getState());
    oldBridge.destroy();

    const newRecord = emptyRecord();
    const newBridge = createWorldBridge(recordingPort(newRecord));
    jest.advanceTimersByTime(REPLAY_DELAY_MS * 4); // 等再久也没有下一份快照
    expect(newRecord.tasks).toHaveLength(0);
    const result = new MapBoard({ bounds: WORLD_BOUNDS }).sync(
      newRecord.missions.at(-1) ?? [],
      newRecord.tasks.at(-1) ?? [],
    );
    expect(result.buildings).toHaveLength(0);
    newBridge.destroy();
  });

  test('守卫·跨副本：回调触发前切到另一副本，旧副本的状态不得重放', () => {
    const cancel = scheduleReplay(INSTANCE_A); // A 的重放已挂起
    // 延迟期间用户切到副本 B（真实链：core 裁决 → 快照全量覆盖投影，feed 两行同口径）。
    worldStore.setState(() => emptySnapshot(INSTANCE_B));
    const newRecord = emptyRecord();
    const newBridge = createWorldBridge(recordingPort(newRecord)); // B 场景的新桥

    const mark = emitted.length;
    jest.advanceTimersByTime(REPLAY_DELAY_MS);

    // 触发时守卫拦截：一次都不补发；B 的端口里没有 A 的任何实体。
    expect(emitted.length - mark).toBe(0);
    expect(newRecord.tasks).toHaveLength(0);
    expect(newRecord.units).toHaveLength(0);
    newBridge.destroy();
    cancel();
  });

  test('守卫·大厅：回调触发前回到大厅（activeInstanceId=null），迟到回调不得发', () => {
    const cancel = scheduleReplay(INSTANCE_A);
    worldStore.setState(() => emptySnapshot(null)); // 退出副本 → 大厅态

    const mark = emitted.length;
    jest.advanceTimersByTime(REPLAY_DELAY_MS);

    expect(emitted.length - mark).toBe(0); // active=null 一律不发（战场的桥此刻也不存在）
    cancel();
  });

  test('守卫·调度前：project.changed 到达时 worldStore 还没站上该副本 → 不排程不发', () => {
    // 合同破例的半途（断连恢复等）：事件先到、快照未到 —— activeInstanceId 还是大厅。
    worldStore.setState(() => emptySnapshot(null));
    const cancel = scheduleReplay(INSTANCE_A);

    jest.advanceTimersByTime(REPLAY_DELAY_MS * 4);

    expect(emitted).toHaveLength(0); // 从头到尾一次补发都没有（不把旧世界说成新副本的现状）
    cancel();
  });

  test('取消：撤掉挂起回调（双保险），重新排程后重放照常工作', () => {
    const cancel = scheduleReplay(INSTANCE_A);
    cancel(); // 生产在下一个 project.changed / pagehide 调它

    const mark = emitted.length;
    jest.advanceTimersByTime(REPLAY_DELAY_MS);
    expect(emitted.length - mark).toBe(0); // 取消后不补发

    // 同一副本再次进入 → 重新排程 → 守卫照常通过、回调照常触发。
    const record = emptyRecord();
    const bridge = createWorldBridge(recordingPort(record));
    scheduleReplay(INSTANCE_A);
    jest.advanceTimersByTime(REPLAY_DELAY_MS);
    expect(record.tasks.at(-1)).toHaveLength(7);
    expect(emitted.length - mark).toBe(1);
    bridge.destroy();
  });

  test('取消：scheduler 的取消函数被真正调用（R4），定时器撤销后回调不再 emit', () => {
    // R4 之前的缺陷：helper 丢弃 ports.schedule 返回的取消函数，cancel 只置位标志 ——
    // 定时器本体仍挂在事件环里直到到期（窗口里白等一拍）。这里钉住「真撤销」语义。
    let schedulerCancelCalls = 0;
    const cancel = replayHelper(INSTANCE_A, {
      getState: () => worldStore.getState(),
      emitState,
      schedule: (callback) => {
        const timer = setTimeout(callback, REPLAY_DELAY_MS);
        return () => {
          schedulerCancelCalls += 1;
          clearTimeout(timer);
        };
      },
    });

    const mark = emitted.length;
    cancel();
    expect(schedulerCancelCalls).toBe(1); // helper 的 cancel 必须调用 scheduler 的取消函数

    jest.advanceTimersByTime(REPLAY_DELAY_MS);
    expect(emitted.length - mark).toBe(0); // 定时器已真撤 —— 到点也不触发、不 emit
  });

  test('补发读的是触发那一刻的 worldStore：延迟期间来了更新快照 → 发新的那份', () => {
    const cancel = scheduleReplay(INSTANCE_A);
    // 延迟期间同一副本来了更新快照（feed 两行原样覆盖投影并广播）。
    const fresher: WorldState = {
      ...accidentSnapshot(),
      tasks: terminalTasks().slice(0, 6),
    };
    worldStore.setState(() => fresher);
    emitState(fresher);

    const mark = emitted.length;
    jest.advanceTimersByTime(REPLAY_DELAY_MS);

    // 重放不回放调度时的旧引用 —— 触发时现读：补发的仍是「当前态」。
    expect(emitted.length - mark).toBe(1);
    expect(emitted.at(-1)).toBe(fresher);
    cancel();
  });
});

// ============================================================================
// 装配契约组：main-entry.ts 源码文本钉住生产接线（组合根不可 import 的钉法，
// 仓库既有先例：main-layout / pipeline-stamp-wiring / v34-main-entry-buttons）
// ============================================================================

describe('task_210_06 R3：main-entry.ts 装配契约（源码钉住）', () => {
  test('R2 临时调试句柄 __srfWorldDebug 已删除（交付禁令）', () => {
    expect(MAIN_ENTRY_SOURCE.includes('__srfWorldDebug')).toBe(false);
    expect(MAIN_ENTRY_SOURCE.includes('FIXME(task_210_06')).toBe(false);
  });

  test('stopSceneSwitch：本机同步补发保留 + 远程延迟重放接线 + 换场景即撤旧回调', () => {
    const start = MAIN_ENTRY_SOURCE.indexOf('const stopSceneSwitch = onWorldEvent(');
    expect(start).toBeGreaterThanOrEqual(0);
    const end = MAIN_ENTRY_SOURCE.indexOf('// ===== core 侧', start);
    expect(end).toBeGreaterThan(start);
    const block = MAIN_ENTRY_SOURCE.slice(start, end);
    // 场景切换本体没被动过。
    expect(block).toContain('switchToBattlefield(game.scene, event.instanceId)');
    expect(block).toContain('switchToLobby(game.scene)');
    // 本机既有同步补发（零回归红线）。
    expect(block).toContain('if (!remote)');
    expect(block).toContain('emitState(worldStore.getState())');
    // 远程分支：守卫 helper 接线 + 每次切换先撤上一份挂起回调。
    expect(block).toContain('scheduleRemoteSceneStateReplay(event.instanceId');
    expect(block).toContain('cancelPendingSceneStateReplay?.()');
  });

  test('pagehide：撤挂起的延迟补发（资源清理纪律）', () => {
    const hide = MAIN_ENTRY_SOURCE.indexOf("'pagehide'");
    expect(hide).toBeGreaterThanOrEqual(0);
    const block = MAIN_ENTRY_SOURCE.slice(hide, hide + 4000);
    expect(block).toContain('stopSceneSwitch();');
    expect(block).toContain('cancelPendingSceneStateReplay?.()');
  });
});

// ============================================================================
// R8：组合根注入**唯一**的世界状态读口（task_210_06 / R8）
//
// R3 的延迟重放只是「补发一次」—— 仍依赖时序运气（R7 连续两轮真实 A/B 的第二轮实测：
// worldStore 已有 10 条任务，场景 mapBuildings 仍为 0）。R8 的确定性补丁 =
// 组合根把 worldStore 的读口交给战场（registry 注入），战场在装配完成后主动重放一次。
// ============================================================================

describe('task_210_06 R8：世界状态读口的组合根接线', () => {
  test('preBoot 注册表注入 worldStore 读口（真相唯一，world 不 import store）', () => {
    expect(MAIN_ENTRY_SOURCE).toMatch(
      /booting\.registry\.set\(WORLD_STATE_READ_KEY, \(\) => worldStore\.getState\(\)\)/
    );
    // 读的是**现读**的 worldStore（不缓存快照 ⇒ 不会过期成第二份真相）
    expect(MAIN_ENTRY_SOURCE).not.toMatch(/WORLD_STATE_READ_KEY,\s*\(\)\s*=>\s*createInitialState/);
  });

  test('读口只接一次（不重复注入 ⇒ 不会有两个来源各说各话）', () => {
    const matches = MAIN_ENTRY_SOURCE.match(/booting\.registry\.set\(WORLD_STATE_READ_KEY/g);
    expect(matches).toHaveLength(1);
  });

  test('R3 的延迟重放接线原样保留（两套机制并存，互不替代）', () => {
    expect(MAIN_ENTRY_SOURCE).toContain('scheduleRemoteSceneStateReplay(event.instanceId');
    expect(MAIN_ENTRY_SOURCE).toContain('if (!remote)');
    expect(MAIN_ENTRY_SOURCE).toContain('emitState(worldStore.getState())');
  });
});
