/**
 * 回归单测（task_210_06 R2）：**真实 remote 状态 → BattlefieldScene 端口的接缝**——
 *   remote store 里有 7 条终态任务、MapBoard 纯函数能生成 7 栋建筑，
 *   但父会话真机评审里战场画布一栋都看不见。本测试把「快照 → 渲染进程」的每一环
 *   用**真实件**串起来（不 mock 库、不 mock 协议、不 mock 桥接）：
 *
 *     真实 SQLite + 真实 instance-loader（R1 恢复链的读侧）
 *       → 真实 WorldSyncEndpoint.issueSnapshot()（wire 形态，与真机同一份 JSON）
 *       → 真实 createRemoteStore（内存 socket 收**真实文本帧**，全量覆盖）
 *       → 真实 main-entry 的 remote feed（worldStore.setState + emitState 原样两行，
 *          main-entry.ts:494-497 —— 渲染进程里唯一的总线 state 出口）
 *       → 真实 createWorldBridge（scope 过滤 + syncTasks 转发）
 *       → 记录端口（WorldScenePort 形状；BattlefieldScene 在 node 里起不来 —— Phaser 要 window）
 *       → 真实 MapBoard（与 BattlefieldScene 同一构造：WORLD_BOUNDS）→ 建筑清单。
 *
 * 时序与真机一致：大厅快照先到（此时场景还没 create、桥还没订阅）→ 建桥 → 进副本快照到达
 *   → 端口收到。断言：终态任务**一条不被 scope 过滤丢掉**、BuildingLayer 的输入=7 栋、
 *   另一副本不串入。服务侧语义（boot 恢复 / 孤儿对账 / 裁决写 activeInstanceId）由
 *   restart-recovery-enter.test.ts 覆盖 —— 本测不重复跑 core runtime（runtime 会把自家
 *   store 订阅到全局总线，与渲染侧同进程会污染桥的输入；真机里两者是**两个进程**，
 *   这里 patch activeInstanceId = core 裁决落点的等价物，R1 测试已锁该裁决）。
 *
 * @since task_210_06 R2。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  ensureGameSaveTables,
  upsertCharacters,
  type PersistedCharacterRecord,
  type SqliteDatabaseLike,
} from '../../../services/persistence/game-save-dao';
import {
  createInMemoryInstanceRegistry,
  createInstanceLoader,
  createStoreCharactersProvider,
  createStoreMissionsProvider,
} from '../../../services/persistence/instance-loader';
import { createSqliteInstanceDataSource } from '../../../services/persistence/instance-loader-node';
import {
  ensureCharacterTasksTable,
  upsertTask,
  type PersistedTaskRecord,
} from '../../../services/persistence/task-record-dao';
import { emitState, resetBus } from '../../../../core/bus';
import { createStore, type CoreStore, worldStore } from '../../../../core/store';
import {
  DEFAULT_INSTANCE_ID,
  type CharacterTask,
  type CharacterView,
  type MissionView,
  type ProjectInstanceView,
  type UnitView,
} from '../../../../core/types';
import { destroyDatabase, initializeDatabase } from '../../../../stratix-database';
import { WorldSyncEndpoint } from '../../../../stratix-gateway/api/websocket/world-sync/endpoint';
import { FREE_REGION_ID, MapBoard, type MapBuilding } from '../../../../world/objects/task-building';
import { createWorldBridge, type WorldBridge } from '../../../../world/bridge/bus-adapter';
import { createRemoteStore, type RemoteSocket, type RemoteStore } from '../remote-store';

// ============================================================================
// 夹具（事故现场 B 的形状：7 条终态任务全在库、角色只活在快照档、9 条编组任务）
// ============================================================================

const T0 = 1_700_000_000_000;

/** 一条角色快照档（world-snapshot.json 形状 —— service 拓扑里角色的唯一跨重启事实源）。 */
function snapshotCharacter(id: string, name: string, createdAt: number): PersistedCharacterRecord {
  return {
    id,
    name,
    agentKind: 'claude-code',
    persona: '干活的',
    level: 2,
    exp: 30,
    appearanceJson: null,
    bodyType: null,
    skinId: 'skin-default',
    externalSessionId: null,
    contextEnabled: true,
    createdAt,
  };
}

/**
 * store 初始水合用的角色视图（= 快照档经真实解析后的运行态形状；
 * 档里的 `exp` 对应视图的 `experience` —— 与 parseCharacterRecord 的翻译同构）。
 */
function storeCharacter(id: string, name: string): CharacterView {
  return {
    id,
    name,
    persona: '干活的',
    level: 2,
    experience: 30,
    agentKind: 'claude-code',
    skinId: 'skin-default',
    externalSessionId: null,
    contextEnabled: true,
    appearance: null,
  };
}

/** 一条任务行（character_tasks 表 —— service 真写的那张表；老口径不带 instance_id）。 */
function taskRow(
  patch: Partial<PersistedTaskRecord> & { id: string; characterId: string },
): PersistedTaskRecord {
  return {
    prompt: '把基地东侧的补给线修好',
    status: 'completed',
    output: '补给线已修复。',
    createdAt: T0 + 1_000,
    startedAt: T0 + 2_000,
    endedAt: T0 + 60_000,
    ...patch,
  };
}

/** 9 条编组任务（内存态 —— 与事故现场 missions=9 同量级；无依赖边）。 */
function nineMissions(): readonly MissionView[] {
  return Array.from({ length: 9 }, (_, index) => ({
    id: `mission-${index + 1}`,
    title: `编组任务 ${index + 1}`,
    phase: 'done' as const,
    unitIds: [],
    createdAt: T0 + index,
  }));
}

/** 事故现场的任务清单形状：3 完成 + 4 失败 = 7 条全终态、全都不挂 mission（未归属空地）。 */
const TERMINAL_TASK_ROWS: readonly PersistedTaskRecord[] = [
  taskRow({ id: 'task-done-1', characterId: 'ch-a' }),
  taskRow({ id: 'task-done-2', characterId: 'ch-a', output: '完成二' }),
  taskRow({ id: 'task-done-3', characterId: 'ch-b', createdAt: T0 + 3_000 }),
  taskRow({ id: 'task-fail-1', characterId: 'ch-a', status: 'failed', output: '超时', endedAt: T0 + 61_000 }),
  taskRow({ id: 'task-fail-2', characterId: 'ch-a', status: 'failed', output: '报错', endedAt: T0 + 62_000, createdAt: T0 + 4_000 }),
  taskRow({ id: 'task-fail-3', characterId: 'ch-b', status: 'failed', output: '中断', endedAt: T0 + 63_000, createdAt: T0 + 5_000 }),
  taskRow({ id: 'task-fail-4', characterId: 'ch-c', status: 'failed', output: '失败', endedAt: T0 + 64_000, createdAt: T0 + 6_000 }),
];

/** 别副本的角色行（副本隔离对照物 —— characters 表里真实存在的那条）。 */
const OTHER_INSTANCE_ID = 'wsp_other';

function instanceView(
  instanceId: ProjectInstanceView['instanceId'],
  projectRoot: string,
  sandbox = false,
): ProjectInstanceView {
  return {
    instanceId,
    projectId: sandbox ? 'spx_sandbox' : 'spx_other',
    path: projectRoot,
    title: sandbox ? '默认沙盒' : '副本 B',
    lastOpenedAt: T0,
    pinned: false,
    archived: false,
    status: 'idle',
    ...(sandbox ? { sandbox: true } : {}),
  };
}

// ============================================================================
// 渲染侧夹具：内存 WebSocket 替身（与 remote-store.test.ts 同款 —— 不起真端口）
// ============================================================================

class MockSocket implements RemoteSocket {
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { readonly data: unknown }) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  closed = false;

  send(_data: string): void {
    // 渲染侧上行帧（hello / command.forward）—— 本测只关心下行快照，记录不必要。
  }

  close(): void {
    this.closed = true;
  }

  open(): void {
    this.onopen?.({});
  }

  /** 模拟收到一帧真实文本帧（载荷 = 协议消息的 JSON 文本 —— 与真机 wire 同形状）。 */
  deliver(message: unknown): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

/** 端口记录器：桥转发什么，这里原样留底（WorldScenePort 的最小实现）。 */
interface PortRecord {
  units: UnitView[][];
  tasks: CharacterTask[][];
  missions: MissionView[][];
}

function recordingPort(record: PortRecord): Parameters<typeof createWorldBridge>[0] {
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
// 被测接缝
// ============================================================================

describe('task_210_06 R2：真实 remote 快照 → world 桥的终态任务接缝', () => {
  let dir: string;
  let otherDir: string;
  let db: SqliteDatabaseLike;
  let snapshotPath: string;

  /** service 侧（每个用例一份：真实 loader + 真实 endpoint；库行跨用例共享）。 */
  let serviceStore: CoreStore;
  let loader: ReturnType<typeof createInstanceLoader>;
  let endpoint: WorldSyncEndpoint;

  /** 渲染侧（每个用例一份：真实 remote-store + 真实 feed 两行 + 真实桥）。 */
  let remoteStore: RemoteStore;
  let socket: MockSocket;
  let bridge: WorldBridge;
  let record: PortRecord;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-remote-seam-'));
    otherDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-remote-seam-other-'));
    const database = await initializeDatabase({ dataDir: dir });
    db = database.getDatabase() as unknown as SqliteDatabaseLike;
    ensureGameSaveTables(db);
    ensureCharacterTasksTable(db);

    // 角色只活在快照档（service 拓扑没有角色写库点 —— 事故第一现场）。
    snapshotPath = path.join(dir, 'world-snapshot.json');
    fs.writeFileSync(
      snapshotPath,
      JSON.stringify({
        version: 1,
        savedAt: T0,
        missions: nineMissions(),
        characters: [
          snapshotCharacter('ch-a', '拾薪', T0),
          snapshotCharacter('ch-b', '执矩', T0 + 1),
          snapshotCharacter('ch-c', '明镜', T0 + 2),
        ],
      }),
      'utf8',
    );

    // 7 条终态任务全在库里（service storage 真写这张表；NULL instance_id = 归默认沙盒）。
    for (const row of TERMINAL_TASK_ROWS) upsertTask(db, row);

    // 沙盒角色行 = 真机 R1 修复后 boot 的 writeBackRestoredCharacters 产物
    //   （快照档角色开机回写进库 —— 切副本再切回后任务按角色循环还能读回，就是靠它）。
    upsertCharacters(db, [
      snapshotCharacter('ch-a', '拾薪', T0),
      snapshotCharacter('ch-b', '执矩', T0 + 1),
      snapshotCharacter('ch-c', '明镜', T0 + 2),
      // 别副本的角色行（characters 表里的副本隔离对照物）。
      { ...snapshotCharacter('ch-other', '别副本的人', T0), instanceId: OTHER_INSTANCE_ID },
    ]);
  });

  afterAll(() => {
    resetBus();
    destroyDatabase();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(otherDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    // ===== service 侧（无 runtime：boot/裁决语义由 restart-recovery-enter.test.ts 覆盖）=====
    //   开机水合的等价物 = store 初始就带着快照档里的 missions + characters（R1 已验 boot 段）。
    const hydrated = JSON.parse(fs.readFileSync(snapshotPath, 'utf8')) as {
      missions: readonly MissionView[];
      characters: PersistedCharacterRecord[];
    };
    serviceStore = createStore({
      missions: [...hydrated.missions],
      // 快照档老格式不带 instanceId（COALESCE 口径缺省归默认沙盒）—— 与真机档案一致。
      //   档里的 exp → 视图的 experience（真实 boot 解析的同款翻译，见 storeCharacter 注）。
      characters: hydrated.characters.map((record) => storeCharacter(record.id, record.name)),
    });
    const registry = createInMemoryInstanceRegistry([
      instanceView(DEFAULT_INSTANCE_ID, dir, true),
      instanceView(OTHER_INSTANCE_ID, otherDir),
    ]);
    // 与 boot.ts ① 段同一条接线：missions / characters 都从 store 运行态取（按副本过滤）。
    loader = createInstanceLoader({
      store: serviceStore,
      registry,
      source: createSqliteInstanceDataSource(db, {
        missions: createStoreMissionsProvider(serviceStore),
        characters: createStoreCharactersProvider(serviceStore),
        now: () => T0 + 120_000,
      }),
      pathExists: () => true,
    });
    endpoint = new WorldSyncEndpoint({
      store: serviceStore,
      dispatch: () => undefined,
      heartbeatIntervalMs: 0,
    });

    // ===== 渲染侧（真实 remote-store + 真实 feed 两行 + 真实桥）=====
    remoteStore = createRemoteStore('ws://127.0.0.1:0/ws/world-sync', {
      createSocket: () => {
        socket = new MockSocket();
        return socket;
      },
    });
    socket.open();

    // main-entry.ts:494-497 的原样两行（远程模式下渲染进程唯一的总线 state 出口）。
    remoteStore.subscribe((state) => {
      worldStore.setState(() => state);
      emitState(state);
    });

    record = { units: [], tasks: [], missions: [] };
    bridge = createWorldBridge(recordingPort(record));
  });

  afterEach(() => {
    bridge.destroy();
    remoteStore.dispose();
    endpoint.close();
    resetBus();
  });

  test('大厅快照先到（场景未建）→ 进沙盒后：7 条终态任务穿到端口，MapBoard 收齐 7 栋', async () => {
    // 大厅快照先到（此刻桥还没订阅 —— 桥在 beforeEach 建好了，改成大厅先于进副本到达即可）。
    const lobbySnapshot = endpoint.issueSnapshot();
    if (!lobbySnapshot) throw new Error('endpoint 未附着 store：夹具装配坏了');
    socket.deliver(lobbySnapshot);
    expect(remoteStore.getSeq()).toBe(lobbySnapshot.seq);

    // ===== 进默认沙盒（真实 loader 读侧 + core 裁决的落点等价物：activeInstanceId 归位）=====
    expect(await loader.load(DEFAULT_INSTANCE_ID)).toEqual({ ok: true });
    serviceStore.patch({ activeInstanceId: DEFAULT_INSTANCE_ID });

    const postEnter = endpoint.issueSnapshot();
    expect(postEnter).not.toBeNull();
    socket.deliver(postEnter);

    // ---- ① remote store（wire 全量覆盖的产物）----
    const remoteState = remoteStore.getState();
    expect(remoteState.activeInstanceId).toBe(DEFAULT_INSTANCE_ID);
    expect(remoteState.units).toHaveLength(3);
    expect(remoteState.missions).toHaveLength(9);
    const remoteTasks = remoteState.tasks ?? [];
    expect(remoteTasks).toHaveLength(7);
    expect(remoteTasks.every((task) => ['completed', 'failed'].includes(task.status))).toBe(true);
    expect(remoteTasks.every((task) => task.instanceId === DEFAULT_INSTANCE_ID)).toBe(true);

    // ---- ② worldStore 投影（= 父会话真机 __srfApp.snapshot 的读数）----
    expect((worldStore.getState().tasks ?? []).map((task) => task.id).sort()).toEqual(
      remoteTasks.map((task) => task.id).sort(),
    );

    // ---- ③ 桥的端口（真实 scope 过滤后的转发产物）----
    expect(record.units.at(-1)).toHaveLength(3); // 单位可见（真机锚点：3 个角色在场上）
    const forwardedMissions = record.missions.at(-1) ?? [];
    const forwardedTasks = record.tasks.at(-1) ?? [];
    expect(forwardedMissions).toHaveLength(9);
    expect(forwardedTasks).toHaveLength(7); // ★ 终态任务一条不被过滤
    expect(forwardedTasks.filter((task) => task.status === 'completed')).toHaveLength(3);
    expect(forwardedTasks.filter((task) => task.status === 'failed')).toHaveLength(4);

    // ---- ④ 真实 MapBoard（与 BattlefieldScene 同一构造：WORLD_BOUNDS）----
    const board = new MapBoard({ bounds: { x: 0, y: 0, width: 3200, height: 2400 } });
    const result = board.sync(forwardedMissions, forwardedTasks);
    const buildings: readonly MapBuilding[] = result.buildings;
    expect(buildings).toHaveLength(7);
    const projectedTaskIds = new Set(buildings.map((building) => building.id));
    expect(
      forwardedTasks.filter((task) => projectedTaskIds.has(task.id) && task.status === 'completed'),
    ).toHaveLength(3);
    expect(
      forwardedTasks.filter((task) => projectedTaskIds.has(task.id) && task.status === 'failed'),
    ).toHaveLength(4);
    expect(buildings.every((building) => building.regionId === FREE_REGION_ID)).toBe(true);
    // 建筑在世界内、且落在未归属空地的地块格里（父会话真机实验的同款坐标带）。
    expect(buildings.every((building) => building.x >= 0 && building.x <= 3200)).toBe(true);
    expect(buildings.every((building) => building.y >= 0 && building.y <= 2400)).toBe(true);
    const xs = buildings.map((building) => building.x);
    const ys = buildings.map((building) => building.y);
    expect(Math.min(...xs)).toBeGreaterThan(400);
    expect(Math.max(...xs)).toBeLessThan(1000);
    expect(Math.min(...ys)).toBeGreaterThan(100);
    expect(Math.max(...ys)).toBeLessThan(400);
  });

  test('副本隔离：切到别副本，沙盒的终态任务不串入；切回后 7 条照常可达', async () => {
    // ---- 进沙盒：7 条终态任务照常转发 ----
    expect(await loader.load(DEFAULT_INSTANCE_ID)).toEqual({ ok: true });
    serviceStore.patch({ activeInstanceId: DEFAULT_INSTANCE_ID });
    socket.deliver(endpoint.issueSnapshot());
    expect(record.tasks.at(-1)).toHaveLength(7);

    // ---- 切别副本：沙盒的任务 / 编组 / 单位一个不串 ----
    expect(await loader.load(OTHER_INSTANCE_ID)).toEqual({ ok: true });
    serviceStore.patch({ activeInstanceId: OTHER_INSTANCE_ID });
    socket.deliver(endpoint.issueSnapshot());
    expect(record.tasks.at(-1)).toHaveLength(0);
    expect(record.missions.at(-1)).toHaveLength(0);
    expect((record.units.at(-1) ?? []).map((unit) => unit.id)).toEqual(['unit_ch-other']);

    // ---- 切回沙盒：7 条终态任务照常可达（DB 是事实源，不靠内存侥幸）----
    //   注：切副本后 missions（纯内存态）按既有设计不可恢复（R1 已知边界 #2，
    //   R1 的同款用例也只断言 characters/tasks）—— 本测锁的是**任务**不丢。
    expect(await loader.load(DEFAULT_INSTANCE_ID)).toEqual({ ok: true });
    serviceStore.patch({ activeInstanceId: DEFAULT_INSTANCE_ID });
    socket.deliver(endpoint.issueSnapshot());
    expect(record.tasks.at(-1)).toHaveLength(7);
    expect(record.missions.at(-1)).toHaveLength(0); // 既有口径：纯内存 missions 切走即失，不在本单范围
  });
});
