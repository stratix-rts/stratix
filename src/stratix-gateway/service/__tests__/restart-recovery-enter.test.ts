/**
 * 回归单测（task_210_06）：**演示 M1 重启恢复 —— 真实副本实体与 RTS 画布一致**。
 *
 * 真实事故（基点 45114a78 专用服务实机复验）：
 *   重启后 `stratix_registry` / `stratix_world_snapshot` 有 3 characters / 3 units，
 *   但 UI 在 activeInstanceId=`wsp_sandbox` 时 `__srfApp.snapshot` 只有 missions=9，
 *   units=0、characters=0、tasks=0 —— RTS 画布 0 单位，已合并的基地四态和依赖光路没有现场。
 *
 * 根因（本测试锁定的接缝）：
 *   service 专用服务拓扑里 **characters 表没有写入点**（渲染侧落库被 `!remote` 拦住，
 *   service storage 只写 tasks / chat / exp / sessions）—— 角色跨重启的唯一事实源是
 *   world-snapshot.json（boot 时水合进 core store，MCP 读的就是这份 store）。
 *   而 `project.enter` 的读侧（instance-loader-node 的 SQLite 数据源）只从 characters 表
 *   读角色 ⇒ 读到 0 行 ⇒ units / tasks（按角色循环读）一起归零，
 *   `replaceEntities` 整份替换把活着的实体擦掉 —— 事故现场。
 *
 * 复现口径（全部真实件，不 mock 库、不 mock store）：
 *   ① 真 SQLite（生产同款 initializeDatabase）+ 真实 world-snapshot.json（角色只活在快照文件里）；
 *   ② 真实 bootStratixService（开机大厅态 → 快照/库恢复）；
 *   ③ 经 core 总线发 `project.enter`（core 裁决 → loader 读 → replaceEntities）；
 *   ④ world-sync 端点 issueSnapshot —— 远程 UI 读侧拿到的就是这份快照（remote-store 全量覆盖）。
 *
 * 验收（SPEC §5）：
 *   - 重启 → 进默认沙盒 → store 与 world-sync 快照里角色 / 单位 / 任务同源一致；
 *   - 已完成 / 失败（孤儿对账）任务读回（终态任务的基地地图投影不消失）；
 *   - 另一副本的实体不串入（副本隔离不回归）；missions 照旧全量保留。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  ensureGameSaveTables,
  upsertCharacters,
  type PersistedCharacterRecord,
  type SqliteDatabaseLike,
} from '../../../app/services/persistence/game-save-dao';
import { createInMemoryInstanceRegistry } from '../../../app/services/persistence/instance-loader';
import {
  ensureCharacterTasksTable,
  upsertTask,
  type PersistedTaskRecord,
} from '../../../app/services/persistence/task-record-dao';
import { emitCommand, resetBus } from '../../../core/bus';
import { createStore } from '../../../core/store';
import { DEFAULT_INSTANCE_ID } from '../../../core/types';
import { destroyDatabase, initializeDatabase } from '../../../stratix-database';
import { WorldSyncEndpoint } from '../../api/websocket/world-sync/endpoint';

import { bootStratixService } from '../boot';

// ============================================================================
// 夹具
// ============================================================================

const T0 = 1_700_000_000_000;

/** 一条角色**持久化行**（world-snapshot.json 里的形状 —— buildWorldSnapshot 的产物同构）。 */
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

/** 一条任务行（character_tasks 表 —— service 专用拓扑里**真实有写入**的那张表）。 */
function taskRow(patch: Partial<PersistedTaskRecord> & { id: string; characterId: string }): PersistedTaskRecord {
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

/**
 * 9 条编组任务（MissionView）—— 事故现场里 missions=9 是快照文件恢复出来的内存态
 * （instanceId 缺省 = 归默认沙盒，COALESCE 口径）。
 */
function nineMissions(): readonly unknown[] {
  return Array.from({ length: 9 }, (_, index) => ({
    id: `mission-${index + 1}`,
    title: `编组任务 ${index + 1}`,
    phase: 'done',
    unitIds: [],
    createdAt: T0 + index,
  }));
}

/** 轮询等 core 裁决落地（adjudicateProjectEnter 是异步链：inspect → load → 写状态）。 */
async function waitForState(check: () => boolean, timeoutMs = 2_000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('等待 core 裁决落点超时');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('重启恢复：进入副本不擦掉水合进 store 的真实实体（task_210_06）', () => {
  let dir: string;
  let otherDir: string;
  let db: SqliteDatabaseLike;
  let snapshotPath: string;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-restart-recovery-'));
    otherDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-restart-recovery-other-'));
    const database = await initializeDatabase({ dataDir: dir });
    db = database.getDatabase() as unknown as SqliteDatabaseLike;
    ensureGameSaveTables(db);
    ensureCharacterTasksTable(db);

    // ===== 专用服务拓扑的事实（事故第一现场）=====
    // characters 表对默认沙盒**没有行**（service 拓扑没有角色写库点）——
    // 角色跨重启的唯一事实源是 world-snapshot.json。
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
          snapshotCharacter('ch-c', '望舒', T0 + 2),
        ],
      }),
      'utf8'
    );

    // character_tasks 表**有真实行**（service storage 真写这张表）：
    // 一条已完成（终态任务的基地地图投影）+ 一条重启孤儿 running（应被对账成 failed）。
    // 两行都不带 instance_id（老口径 NULL = 归默认沙盒，COALESCE 命中）。
    upsertTask(db, taskRow({ id: 'task-done', characterId: 'ch-a' }));
    upsertTask(
      db,
      taskRow({
        id: 'task-orphan',
        characterId: 'ch-a',
        status: 'running',
        output: '',
        endedAt: null,
      })
    );

    // 另一副本的角色行（characters 表里唯一的一行 —— 副本隔离的对照物）。
    upsertCharacters(db, [
      { ...snapshotCharacter('ch-other', '别副本的人', T0), instanceId: 'wsp_other' },
    ]);
  });

  afterAll(() => {
    destroyDatabase();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(otherDir, { recursive: true, force: true });
  });

  afterEach(() => {
    resetBus();
  });

  test('重启 → 进默认沙盒：角色 / 单位 / 终态任务与快照同源一致，副本隔离不回归', async () => {
    const store = createStore();
    const booted = bootStratixService({
      store,
      db,
      snapshotPath,
      dataDir: dir,
      detectAgents: false,
      instanceRegistry: createInMemoryInstanceRegistry([
        {
          instanceId: DEFAULT_INSTANCE_ID,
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
          instanceId: 'wsp_other',
          projectId: 'spx_other',
          path: otherDir,
          title: '副本 B',
          lastOpenedAt: T0,
          pinned: false,
          archived: false,
          status: 'idle',
        },
      ]),
    });

    try {
      // ★ 开机孤儿对账是异步的（现场保存是 IO）⇒ 等它**收完**再断言、收摊（task_243 R4）。
      //   本库里有真 running 孤儿（task-orphan）⇒ 对账确实会跑；
      //   不等它 ⇒ 收尾（最终 upsert + 日志）落在用例结束之后 ⇒
      //   Jest 在收尾期打日志 ⇒ `Cannot log after tests are done` ⇒ 退出码 1。
      await booted.orphanReconcile;

      // ===== 开机后（MCP 的 registry / world_snapshot 读的就是这份 store）=====
      // 快照文件恢复 3 角色（+DB 全局恢复把别副本的 ch-other 也带进来 —— 既有口径）。
      const bootedState = store.getState();
      expect(bootedState.characters.map((c) => c.id)).toEqual(
        expect.arrayContaining(['ch-a', 'ch-b', 'ch-c'])
      );
      expect(bootedState.units.some((u) => u.id === 'unit_ch-a')).toBe(true);
      expect(bootedState.missions).toHaveLength(9);
      expect(bootedState.activeInstanceId).toBeNull(); // 开机大厅态

      // ===== 经 core 总线进默认沙盒（与真实 UI 同一条命令路径）=====
      emitCommand({ type: 'project.enter', instanceId: DEFAULT_INSTANCE_ID });
      await waitForState(() => store.getState().activeInstanceId === DEFAULT_INSTANCE_ID);

      const state = store.getState();

      // ★ 事故主诉：角色 / 单位不能被 project.enter 擦掉。
      expect(state.characters.map((c) => c.id)).toEqual(['ch-a', 'ch-b', 'ch-c']);
      expect(state.units.map((u) => u.id)).toEqual(['unit_ch-a', 'unit_ch-b', 'unit_ch-c']);

      // ★ 终态任务读回（基地四态 / 依赖光路的地图投影数据源）；
      //   重启孤儿 running 按既有语义对账成 failed（不重跑、不丢历史）。
      const tasks = state.tasks ?? [];
      const done = tasks.find((t) => t.id === 'task-done');
      expect(done?.status).toBe('completed');
      expect(done?.output).toBe('补给线已修复。');
      const orphan = tasks.find((t) => t.id === 'task-orphan');
      expect(orphan?.status).toBe('failed');
      expect(orphan?.endedAt).not.toBeNull();

      // missions 照旧全量保留（内存态 provider 既有口径，不许回归掉）。
      expect(state.missions).toHaveLength(9);

      // 本副本实体带归属（M1-10 桥接层过滤的依据）。
      expect(state.characters.every((c) => c.instanceId === DEFAULT_INSTANCE_ID)).toBe(true);

      // ===== world-sync 远程读侧：UI 拿到的就是这份快照（remote-store 全量覆盖）=====
      const endpoint = new WorldSyncEndpoint({
        store,
        dispatch: () => undefined,
        heartbeatIntervalMs: 0,
      });
      const snapshot = endpoint.issueSnapshot();
      expect(snapshot).not.toBeNull();
      expect(snapshot!.state.characters.map((c) => c.id)).toEqual(['ch-a', 'ch-b', 'ch-c']);
      expect(snapshot!.state.units.map((u) => u.id)).toEqual([
        'unit_ch-a',
        'unit_ch-b',
        'unit_ch-c',
      ]);
      expect((snapshot!.state.tasks ?? []).map((t) => t.id)).toEqual(
        expect.arrayContaining(['task-done', 'task-orphan'])
      );
      expect(snapshot!.state.missions).toHaveLength(9);
      endpoint.close();

      // ===== 副本隔离：切到别副本，沙盒实体不串入 =====
      emitCommand({ type: 'project.enter', instanceId: 'wsp_other' });
      await waitForState(() => store.getState().activeInstanceId === 'wsp_other');

      const otherState = store.getState();
      expect(otherState.characters.map((c) => c.id)).toEqual(['ch-other']);
      expect(otherState.units.map((u) => u.id)).toEqual(['unit_ch-other']);
      expect(otherState.characters.some((c) => c.id === 'ch-a')).toBe(false);
      // 沙盒的编组任务（内存态）不串进别副本。
      expect(otherState.missions).toHaveLength(0);

      // 回沙盒：实体照常可达（第二次进入也不丢）。
      emitCommand({ type: 'project.enter', instanceId: DEFAULT_INSTANCE_ID });
      await waitForState(() => store.getState().activeInstanceId === DEFAULT_INSTANCE_ID);
      expect(store.getState().characters.map((c) => c.id)).toEqual(['ch-a', 'ch-b', 'ch-c']);
    } finally {
      // ★ 收摊前也等一次：断言中途失败时，对账的收尾（现场保存 / 日志）同样收完，
      //   不把收尾动作漏到用例之外（task_243 R4）。
      await booted.orphanReconcile;
      booted.stop();
    }
  });

  test('角色归属随档：快照里带 instanceId 的角色重启后进对的副本，不串沙盒', async () => {
    // 独立的库与快照档（防御式 destroy：不赌 jest 的 afterAll 与下一个用例的先后 ——
    // initializeDatabase 是进程单例，旧实例还活着时新 dataDir 会被无视）。
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-restart-attribution-'));
    try {
      destroyDatabase();
      const database = await initializeDatabase({ dataDir: dir2 });
      const db2 = database.getDatabase() as unknown as SqliteDatabaseLike;
      ensureGameSaveTables(db2);
      // 快照档：一个带归属（wsp_x）的角色 + 一个未归属（归沙盒）的角色 —— 老格式 + 新键共存。
      const snapshotPath2 = path.join(dir2, 'world-snapshot.json');
      fs.writeFileSync(
        snapshotPath2,
        JSON.stringify({
          version: 1,
          savedAt: T0,
          missions: [],
          characters: [
            { ...snapshotCharacter('ch-owned-x', '副本X的人', T0), instanceId: 'wsp_x' },
            snapshotCharacter('ch-sandbox-native', '沙盒原住民', T0 + 1),
          ],
        }),
        'utf8'
      );

      const store = createStore();
      const booted = bootStratixService({
        store,
        db: db2,
        snapshotPath: snapshotPath2,
        dataDir: dir2,
        detectAgents: false,
        instanceRegistry: createInMemoryInstanceRegistry([
          {
            instanceId: DEFAULT_INSTANCE_ID,
            projectId: 'spx_sandbox',
            path: dir2,
            title: '默认沙盒',
            lastOpenedAt: T0,
            pinned: false,
            archived: false,
            status: 'idle',
            sandbox: true,
          },
          {
            instanceId: 'wsp_x',
            projectId: 'spx_x',
            path: dir2,
            title: '副本 X',
            lastOpenedAt: T0,
            pinned: false,
            archived: false,
            status: 'idle',
          },
        ]),
      });

      try {
        // 进沙盒：只有未归属（= 沙盒）的角色；带归属的不串进来。
        emitCommand({ type: 'project.enter', instanceId: DEFAULT_INSTANCE_ID });
        await waitForState(() => store.getState().activeInstanceId === DEFAULT_INSTANCE_ID);
        expect(store.getState().characters.map((c) => c.id)).toEqual(['ch-sandbox-native']);

        // 进副本 X：归属随档的角色读回（经回写后的 characters 表），沙盒角色不串入。
        emitCommand({ type: 'project.enter', instanceId: 'wsp_x' });
        await waitForState(() => store.getState().activeInstanceId === 'wsp_x');
        expect(store.getState().characters.map((c) => c.id)).toEqual(['ch-owned-x']);
        expect(store.getState().characters[0].instanceId).toBe('wsp_x');
      } finally {
        booted.stop();
      }
    } finally {
      destroyDatabase();
      fs.rmSync(dir2, { recursive: true, force: true });
    }
  });
});
