/**
 * 回归单测（task_1798705582170_1）：**跨副本导航不得清看板、不得把在途任务判死**。
 *
 * 真实事故（2026-12-31 14:05，授权 `wsp_world` 契约时）：
 *   world-sync 的 `project.enter` 切到 `wsp_world`、再切回 `wsp_sandbox` ⇒
 *   ① 在途任务 `task_1798690588748_82` 被写成 `reconciled_after_restart`（判死）；
 *   ② 生产 `world-snapshot.json` 的 missions 被覆盖成 `[]`（ready / mission_status 同步丢单）。
 *
 * 三个接缝（本文件逐条钉住，都是真件复现，不 mock 库 / 不 mock store / 不 mock 快照）：
 *   A. **导航被当成进程重启**：`project.enter` 的读口（instance-loader-node 的 read）里挂着
 *      「开机孤儿对账」⇒ 每切一次副本就把该副本的 running 行判成「服务重启导致中断」。
 *      开机对账的唯一受控通道是 boot（进程换代那一刻）—— 导航不是换代。
 *   B. **provider 只读活动 store**：副本装载的 mission / 角色来源按副本过滤**当前 store**，
 *      而 store 一次只装一本副本 ⇒ 切走再切回，目标副本读到的是**空集合**（看板被清）。
 *   C. **快照只写活动投影**：落盘件序列化的是活动 store 的 missions / characters
 *      ⇒ 切副本就把别的副本从**持久事实**里抹掉（快照 missions 变成 []）。
 *
 * 真实件：真 SQLite（生产同款 initializeDatabase）+ 真 world-snapshot.json +
 *   真 bootStratixService + 真 core 总线（`project.enter` 走与 UI 同一条命令路径）。
 *
 * 禁止事项：不调真 CLI（不 spawn worker —— 本单验的是「导航不误判」这条裁决链，
 *   不是执行体本身）；不碰生产数据目录（夹具全在临时目录里）。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { RESTART_RECONCILED_FAILURE_PREFIX } from '@stratix-rts/task-engine';

import {
  ensureGameSaveTables,
  type SqliteDatabaseLike,
} from '../../../app/services/persistence/game-save-dao';
import { createInMemoryInstanceRegistry } from '../../../app/services/persistence/instance-loader';
import { readInstanceWorldState } from '../../../app/services/persistence/instance-loader-mirror';
import {
  CHARACTER_TASKS_TABLE,
  ensureCharacterTasksTable,
  loadTaskById,
  upsertTask,
  type PersistedTaskRecord,
} from '../../../app/services/persistence/task-record-dao';
import { emitCommand, resetBus } from '../../../core/bus';
import { createStore, type CoreStore } from '../../../core/store';
import { createTaskManager } from '../../../core/task';
import { DEFAULT_INSTANCE_ID, type ProjectInstanceId } from '../../../core/types';
import { destroyDatabase, initializeDatabase } from '../../../stratix-database';

import { bootStratixService } from '../boot';

// ============================================================================
// 夹具
// ============================================================================

const T0 = 1_700_000_000_000;

/** 沙盒（缺省副本）。 */
const SANDBOX: ProjectInstanceId = DEFAULT_INSTANCE_ID;
/** 另一本副本（有数据）。 */
const WORLD: ProjectInstanceId = 'wsp_world';
/** 第三本副本（**一条数据都没有**：注册表里有、路径在、库与档里都是空的）。 */
const EMPTY: ProjectInstanceId = 'wsp_empty';

/** 沙盒的编组任务条数（事故现场是 9 条）。 */
const SANDBOX_MISSION_COUNT = 9;

/** 一条角色**持久化行**（world-snapshot.json 里的形状 —— buildWorldSnapshot 的产物同构）。 */
function snapshotCharacter(
  id: string,
  name: string,
  createdAt: number,
  instanceId?: ProjectInstanceId
): Record<string, unknown> {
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
    ...(instanceId ? { instanceId } : {}),
  };
}

/** 沙盒的 9 条编组任务（pending / running / done 都有 —— 看板不是只有终态）。 */
function sandboxMissions(): readonly unknown[] {
  return Array.from({ length: SANDBOX_MISSION_COUNT }, (_, index) => ({
    id: `mission-s-${index + 1}`,
    title: `沙盒编组任务 ${index + 1}`,
    phase: index < 5 ? 'pending' : index < 8 ? 'running' : 'done',
    unitIds: [],
    createdAt: T0 + index,
  }));
}

/** 另一本副本的 2 条编组任务（带归属）。 */
function worldMissions(): readonly unknown[] {
  return [
    {
      id: 'mission-w-1',
      title: '世界副本编组任务 1',
      phase: 'pending',
      unitIds: [],
      createdAt: T0 + 100,
      instanceId: WORLD,
    },
    {
      id: 'mission-w-2',
      title: '世界副本编组任务 2',
      phase: 'running',
      unitIds: [],
      createdAt: T0 + 101,
      instanceId: WORLD,
    },
  ];
}

/** 一条任务行（character_tasks 表 —— service 专用拓扑里**真实有写入**的那张表）。 */
function taskRow(
  patch: Partial<PersistedTaskRecord> & { id: string; characterId: string }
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 轮询等 core 裁决落地（adjudicateProjectEnter 是异步链：inspect → load → 写状态）。 */
async function waitForState(
  check: () => boolean,
  timeoutMs = 3_000
): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('等待 core 裁决落点超时');
    await sleep(10);
  }
}

/** 经 core 总线进副本（与真实 UI / world-sync 同一条命令路径）。 */
async function enter(store: CoreStore, instanceId: ProjectInstanceId): Promise<void> {
  emitCommand({ type: 'project.enter', instanceId });
  await waitForState(() => store.getState().activeInstanceId === instanceId);
}

/** 按副本归属取档里的编组任务（缺省 = 默认沙盒，COALESCE 同款口径）。 */
function missionsOf(
  missions: readonly { readonly id: string; readonly instanceId?: string | null }[],
  instanceId: ProjectInstanceId
): string[] {
  return missions
    .filter((mission) => (mission.instanceId ?? DEFAULT_INSTANCE_ID) === instanceId)
    .map((mission) => mission.id);
}

// ============================================================================
// 用例
// ============================================================================

describe('跨副本导航：不清看板、不判在途任务死活（task_1798705582170_1）', () => {
  let dir: string;
  let worldDir: string;
  let emptyDir: string;
  let db: SqliteDatabaseLike;
  let snapshotPath: string;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-cross-instance-'));
    worldDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-cross-instance-world-'));
    emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-cross-instance-empty-'));
    const database = await initializeDatabase({ dataDir: dir });
    db = database.getDatabase() as unknown as SqliteDatabaseLike;
    ensureGameSaveTables(db);
    ensureCharacterTasksTable(db);

    // ===== 快照档（跨副本恢复事实）：两本副本的编组任务与角色都在里面 =====
    snapshotPath = path.join(dir, 'world-snapshot.json');
    writeFixtureSnapshot();

    // ===== character_tasks 表里有真行 =====
    //   ① 终态任务（基地地图投影的数据源）；
    //   ② **开机孤儿** running 行：开机那一刻没有执行体 ⇒ 开机对账（唯一受控通道）判它 failed。
    upsertTask(db, taskRow({ id: 'task-done', characterId: 'ch-s1' }));
    upsertTask(
      db,
      taskRow({
        id: 'task-boot-orphan',
        characterId: 'ch-s1',
        status: 'running',
        output: '',
        endedAt: null,
      })
    );
  });

  afterAll(() => {
    destroyDatabase();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(worldDir, { recursive: true, force: true });
    fs.rmSync(emptyDir, { recursive: true, force: true });
  });

  afterEach(() => {
    resetBus();
  });

  /** 写出夹具档（两本副本的编组任务与角色）。 */
  function writeFixtureSnapshot(): void {
    fs.writeFileSync(
      snapshotPath,
      JSON.stringify({
        version: 1,
        savedAt: T0,
        missions: [...sandboxMissions(), ...worldMissions()],
        characters: [
          snapshotCharacter('ch-s1', '拾薪', T0),
          snapshotCharacter('ch-s2', '执矩', T0 + 1),
          snapshotCharacter('ch-s3', '望舒', T0 + 2),
          snapshotCharacter('ch-w1', '别副本的人', T0 + 3, WORLD),
        ],
      }),
      'utf8'
    );
  }

  /** 起一个真服务（真 boot：快照恢复 / 库恢复 / 开机对账 / 落盘件全是真的）。 */
  function bootService(store: CoreStore) {
    return bootStratixService({
      store,
      db,
      snapshotPath,
      dataDir: dir,
      detectAgents: false,
      instanceRegistry: createInMemoryInstanceRegistry([
        {
          instanceId: SANDBOX,
          projectId: 'spx_sandbox',
          path: dir,
          title: '默认沙盒',
          lastOpenedAt: T0,
          pinned: false,
          archived: false,
          status: 'idle',
          sandbox: true,
        },
        {
          instanceId: WORLD,
          projectId: 'spx_world',
          path: worldDir,
          title: '副本 B',
          lastOpenedAt: T0,
          pinned: false,
          archived: false,
          status: 'idle',
        },
        {
          instanceId: EMPTY,
          projectId: 'spx_empty',
          path: emptyDir,
          title: '空副本',
          lastOpenedAt: T0,
          pinned: false,
          archived: false,
          status: 'idle',
        },
      ]),
    });
  }

  test('事故主路径 A：切副本再切回，看板与落盘档都不许被清', async () => {
    const store = createStore();
    const booted = bootService(store);
    try {
      // 开机孤儿对账是异步的（现场保存是 IO）⇒ 等它**收完**再断言、收摊（task_243 R4）。
      await booted.orphanReconcile;

      // ===== 开机大厅态：两本副本的单位按**原副本**读回 =====
      //   单位是角色的投影 ⇒ 归属跟角色走（角色在档里带了归属，单位也得带）。
      expect(
        readInstanceWorldState(store, SANDBOX).units.map((u) => u.id).sort()
      ).toEqual(['unit_ch-s1', 'unit_ch-s2', 'unit_ch-s3']);
      expect(readInstanceWorldState(store, WORLD).units.map((u) => u.id)).toEqual([
        'unit_ch-w1',
      ]);

      // ===== ① 进沙盒 =====
      await enter(store, SANDBOX);
      const sandboxState = store.getState();
      expect(sandboxState.missions).toHaveLength(SANDBOX_MISSION_COUNT);
      expect(sandboxState.characters.map((c) => c.id)).toEqual([
        'ch-s1',
        'ch-s2',
        'ch-s3',
      ]);
      expect(sandboxState.units.map((u) => u.id)).toEqual([
        'unit_ch-s1',
        'unit_ch-s2',
        'unit_ch-s3',
      ]);
      // 单位的归属跟角色走（角色是单位的投影）—— 别副本的单位不许算成沙盒的。
      expect(sandboxState.units.every((u) => u.instanceId === SANDBOX)).toBe(true);

      // ===== ② 切到另一本副本（world-sync 的 project.enter 就是这条命令）=====
      await enter(store, WORLD);
      const worldState = store.getState();
      expect(missionsOf(worldState.missions, WORLD)).toEqual([
        'mission-w-1',
        'mission-w-2',
      ]);
      expect(worldState.characters.map((c) => c.id)).toEqual(['ch-w1']);
      expect(worldState.units.map((u) => u.id)).toEqual(['unit_ch-w1']);
      expect(worldState.units.every((u) => u.instanceId === WORLD)).toBe(true);
      expect(worldState.characters.some((c) => c.id === 'ch-s1')).toBe(false);
      expect(worldState.missions.some((m) => m.id === 'mission-s-1')).toBe(false);

      // 驾驶面按副本读数（缺省沙盒）：界面停在别副本时，沙盒的编组任务仍读得到
      //   —— 这就是「ready 队列丢单」的那一面（MCP 读数不随界面切副本而空）。
      expect(readInstanceWorldState(store, SANDBOX).missions).toHaveLength(
        SANDBOX_MISSION_COUNT
      );
      // 单位的归属跟角色走（角色是单位的投影）—— 驾驶面读沙盒时，别副本的单位不许混进来。
      expect(
        readInstanceWorldState(store, SANDBOX).units.map((u) => u.id).sort()
      ).toEqual(['unit_ch-s1', 'unit_ch-s2', 'unit_ch-s3']);

      // ===== ③ 切回沙盒 —— 事故主路径 =====
      await enter(store, SANDBOX);
      const backState = store.getState();
      // ★ 看板不许被清：沙盒的 9 条编组任务一条不少。
      expect(backState.missions).toHaveLength(SANDBOX_MISSION_COUNT);
      expect(missionsOf(backState.missions, SANDBOX)).toContain('mission-s-1');
      expect(backState.characters.map((c) => c.id)).toEqual([
        'ch-s1',
        'ch-s2',
        'ch-s3',
      ]);

      // ===== ④ 落盘档：切副本不许把别的副本从持久事实里抹掉 =====
      //   写侧有 500ms 防抖 ⇒ 等它落盘（stop() 也会强制落一次，这里等的是过程中的那一拍）。
      await sleep(900);
      const written = JSON.parse(fs.readFileSync(snapshotPath, 'utf8')) as {
        missions?: { id: string; instanceId?: string }[];
        characters?: { id: string; instanceId?: string }[];
      };
      expect(missionsOf(written.missions ?? [], SANDBOX)).toHaveLength(
        SANDBOX_MISSION_COUNT
      );
      expect(missionsOf(written.missions ?? [], WORLD)).toHaveLength(2);
      expect((written.characters ?? []).map((c) => c.id).sort()).toEqual([
        'ch-s1',
        'ch-s2',
        'ch-s3',
        'ch-w1',
      ]);
    } finally {
      // ★ 收摊前也等一次：断言中途失败时，对账的收尾（现场保存 / 日志）同样收完。
      await booted.orphanReconcile;
      booted.stop();
    }
  });

  test('事故主路径 B：在途任务跨副本往返不被判死（对照：开机孤儿仍按既有口径判死）', async () => {
    const store = createStore();
    const booted = bootService(store);
    try {
      await booted.orphanReconcile;

      // ===== 对照组：真正「开机换代」留下的孤儿 running 行，仍按既有口径判死 =====
      //   （这一条是**开机**通道的义务，不是导航的 —— 导航不许碰它，导航也不许放过它）
      const bootOrphan = loadTaskById(db, 'task-boot-orphan');
      expect(bootOrphan?.status).toBe('failed');
      expect(bootOrphan?.output).toContain(RESTART_RECONCILED_FAILURE_PREFIX);

      // ===== 站在沙盒时派出一条在途任务（真实事故的形状）=====
      //   真机现场：任务正在跑 ⇒ 世界态里它在办 + 库里写着 running ⇒ 界面切了个副本 ⇒ 它被判死。
      //   两份事实都摆出来：① 世界态（core 的写入面：assignTask → startTask）；
      //   ② 库行（app 层落库那一份）。
      await enter(store, SANDBOX);
      const taskManager = createTaskManager({ store });
      const assigned = taskManager.assignTask({
        characterId: 'ch-s2',
        prompt: '把基地北侧的补给线修好',
      });
      expect(assigned).not.toBeNull();
      const liveTaskId = assigned!.id;
      expect(taskManager.startTask(liveTaskId)).not.toBeNull();
      expect(
        (store.getState().tasks ?? []).find((t) => t.id === liveTaskId)?.status
      ).toBe('running');
      upsertTask(
        db,
        taskRow({
          id: liveTaskId,
          characterId: 'ch-s2',
          status: 'running',
          output: '',
          endedAt: null,
          startedAt: T0 + 2_000,
        })
      );

      // ===== 切到别副本，再切回来（跨副本往返）=====
      await enter(store, WORLD);
      await enter(store, SANDBOX);

      // ★ 在途任务不许被判死：状态、收尾时刻、输出、判死留痕（meta）逐项原样。
      const backState = store.getState();
      const liveInStore = (backState.tasks ?? []).find((t) => t.id === liveTaskId);
      expect(liveInStore?.status).toBe('running');
      expect(liveInStore?.endedAt).toBeNull();
      const liveRow = loadTaskById(db, liveTaskId);
      expect(liveRow?.status).toBe('running');
      expect(liveRow?.endedAt).toBeNull();
      expect(liveRow?.output).not.toContain(RESTART_RECONCILED_FAILURE_PREFIX);
      const liveMeta = db
        .prepare(
          `SELECT task_meta FROM ${CHARACTER_TASKS_TABLE} WHERE id = ? LIMIT 1`
        )
        .get(liveTaskId) as { task_meta: string | null } | undefined;
      expect(liveMeta?.task_meta ?? '').not.toContain('restartEvidenceGap');
      expect(liveMeta?.task_meta ?? '').not.toContain('restartResume');
      // 不得重派：它还在办 ⇒ 没被转成 queued（转 queued = 重派的前一步）。
      expect(liveRow?.status).not.toBe('queued');
    } finally {
      await booted.orphanReconcile;
      booted.stop();
    }
  });

  test('落盘档是跨副本恢复事实：第二个真实服务从同一份档重启，两本副本都读得回', async () => {
    // 依赖上一条用例写出的那一份档（同一个文件，按文件内顺序执行）。
    const written = JSON.parse(fs.readFileSync(snapshotPath, 'utf8')) as {
      missions?: { id: string; instanceId?: string }[];
    };
    expect(missionsOf(written.missions ?? [], SANDBOX)).toHaveLength(
      SANDBOX_MISSION_COUNT
    );

    const store = createStore();
    const booted = bootService(store);
    try {
      await booted.orphanReconcile;

      // 开机大厅态：快照水合进 store ⇒ 两本副本的编组任务与角色都在。
      const bootedState = store.getState();
      expect(missionsOf(bootedState.missions, SANDBOX)).toHaveLength(
        SANDBOX_MISSION_COUNT
      );
      expect(missionsOf(bootedState.missions, WORLD)).toHaveLength(2);
      expect(bootedState.characters.map((c) => c.id).sort()).toEqual([
        'ch-s1',
        'ch-s2',
        'ch-s3',
        'ch-w1',
      ]);

      // 进沙盒 ⇒ 9 条；进另一本 ⇒ 2 条；再切回 ⇒ 9 条（跨副本往返不丢）。
      await enter(store, SANDBOX);
      expect(store.getState().missions).toHaveLength(SANDBOX_MISSION_COUNT);
      await enter(store, WORLD);
      expect(store.getState().missions).toHaveLength(2);
      await enter(store, SANDBOX);
      expect(store.getState().missions).toHaveLength(SANDBOX_MISSION_COUNT);
      expect(store.getState().characters.map((c) => c.id)).toEqual([
        'ch-s1',
        'ch-s2',
        'ch-s3',
      ]);
    } finally {
      await booted.orphanReconcile;
      booted.stop();
    }
  });

  test('空副本不抹掉沙盒；重复进入 / 快切 / 非法副本保持既有语义', async () => {
    // 本用例独立：先把夹具档写回去（上一条用例跑完时档已被落盘件改写过 ——
    //   那正是被钉住的行为，不该让本用例的结论依赖上一条用例的成败）。
    writeFixtureSnapshot();
    const store = createStore();
    const booted = bootService(store);
    try {
      await booted.orphanReconcile;

      await enter(store, SANDBOX);
      expect(store.getState().missions).toHaveLength(SANDBOX_MISSION_COUNT);

      // ===== 空副本（注册表里有、路径在、但一条数据都没有）=====
      await enter(store, EMPTY);
      expect(store.getState().missions).toHaveLength(0);
      expect(store.getState().characters).toHaveLength(0);
      expect(store.getState().tasks).toHaveLength(0);

      // 空副本不许抹掉沙盒（镜像层）：驾驶面按副本读数仍读得到沙盒的 9 条。
      expect(readInstanceWorldState(store, SANDBOX).missions).toHaveLength(
        SANDBOX_MISSION_COUNT
      );
      // 单位的归属跟角色走（角色是单位的投影）—— 驾驶面读沙盒时，别副本的单位不许混进来。
      expect(
        readInstanceWorldState(store, SANDBOX).units.map((u) => u.id).sort()
      ).toEqual(['unit_ch-s1', 'unit_ch-s2', 'unit_ch-s3']);
      expect(readInstanceWorldState(store, SANDBOX).characters).toHaveLength(3);

      // ===== 重复进入同一副本（幂等，不许把内容搅乱）=====
      await enter(store, EMPTY);
      expect(store.getState().activeInstanceId).toBe(EMPTY);
      expect(store.getState().missions).toHaveLength(0);

      // ===== 快切 A→B→A =====
      await enter(store, SANDBOX);
      expect(store.getState().missions).toHaveLength(SANDBOX_MISSION_COUNT);
      await enter(store, WORLD);
      expect(store.getState().missions).toHaveLength(2);
      await enter(store, SANDBOX);
      expect(store.getState().missions).toHaveLength(SANDBOX_MISSION_COUNT);
      expect(store.getState().characters.map((c) => c.id)).toEqual([
        'ch-s1',
        'ch-s2',
        'ch-s3',
      ]);

      // ===== 非法副本：拒绝语义不变（状态不动，仍站在原处）=====
      emitCommand({ type: 'project.enter', instanceId: 'wsp_missing' });
      await sleep(300);
      expect(store.getState().activeInstanceId).toBe(SANDBOX);
      expect(store.getState().missions).toHaveLength(SANDBOX_MISSION_COUNT);
    } finally {
      await booted.orphanReconcile;
      booted.stop();
    }
  });
});
