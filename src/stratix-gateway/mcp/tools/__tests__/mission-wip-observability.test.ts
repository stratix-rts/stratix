/**
 * 文件职责：**在制（WIP）占用可观测** —— 计数口径、占用明细、收尾归还三条钉子
 *   （mission_1797008090482_13 / task_1797121255183_7）。
 *
 * ★ 事故链（2026-12-12 00:35–00:50，本单要复测的原始五步）：
 *   ① stratix_mission_ready 报 in_progress:2 / capacity_available:0 / wip_limit:2；
 *   ② task_list view=active 只有 1 条排队 task_1796958702164_4；
 *   ③ 对它 cancel 报 task_not_found；
 *   ④ world snapshot tasks 只有 2 条且均终态；
 *   ⑤ 随后 confirm+assign 直接成功 ⇒ 「守门计数与实际占用不一致、占用者不可见、僵尸不可撤」。
 *
 * ★ 本单在**当前 master** 上重新复测五步（不照抄旧结论）：
 *   ②③ 已被 eea1814f（任务条目幽灵化读口同源：列表副本口径对齐 + 按需收编）改过 ——
 *   本文件用**真 SQLite + 真 boot + 真工具**复演，逐条给出「已修（证伪）/ 残留（真复现）」的证据。
 *
 * ★ 三条钉子：
 *   1. **口径**：明细条数 === `buildMissionQueue` 的 `in_progress`（相位矩阵全扫，纯函数层）；
 *      回执里带 `in_progress_basis`（口径能被一句话说清）。
 *   2. **一致**：排队 + 终态混合场景 ⇒ `in_progress` === 可列出的占用成员数（每个都有 id / 相位 / 理由）。
 *   3. **归还**：按明细给的 settle 通道收尾后，`capacity_available` 立即回来（同会话复测）。
 *
 * 夹具：真 SQLite（生产同款适配器）+ 真 bootStratixService + 真 storage + 真 MCP host
 *   与真工具 handler（不 mock 工具层）—— 验的就是「真库真开机真工具」这条链。
 *
 * 禁止事项：不调真 CLI、不碰运行实例、不 mock 数据库 / boot / storage。
 */

import * as fs from 'fs';
import * as path from 'path';

import { ensureGameSaveTables, type SqliteDatabaseLike } from '../../../../app/services/persistence/game-save-dao';
import { createInMemoryInstanceRegistry } from '../../../../app/services/persistence/instance-loader';
import {
  ensureCharacterTasksTable,
  loadTaskById,
  upsertTask,
  type PersistedTaskRecord,
} from '../../../../app/services/persistence/task-record-dao';
import { createNodeTaskResultService } from '../../../../app/services/task-result-node';
import { buildMissionQueue, buildWipOccupancy } from '../../../../core/mission';
import { createStore, type CoreStore } from '../../../../core/store';
import {
  DEFAULT_INSTANCE_ID,
  PULL_TASK_UNASSIGNED_CHARACTER_ID,
  type CharacterTask,
  type MissionPhase,
  type MissionView,
} from '../../../../core/types';
import { destroyDatabase, getDatabase } from '../../../../stratix-database';

import { createCoreMcpHost } from '../../context';
import type { McpHost } from '../../types';
import { bootStratixService } from '../../../service/boot';
import { createServiceStorage, type ServiceStorage } from '../../../service/storage';

import { copilotStatusTool, missionReadyTool } from '../governance';
import { missionCancelTool, missionConfirmTool, missionHaltTool } from '../mission';
import { taskCancelTool, taskListTool } from '../task';
import { worldSnapshotTool } from '../world';

const T0 = Date.now();
const SYSTEM_TMP_ROOT = '/tmp';
const noopLogger = (): void => { /* 测试里不往控制台喷 */ };

/** 真机样本 id（事故里的那条幽灵排队单）。 */
const ZOMBIE_ID = 'task_1796958702164_4';
/** 另一本副本（用来钉「别的副本不占本副本的名额」）。 */
const OTHER_INSTANCE_ID = 'wsp_other';

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

function mission(
  id: string,
  phase: MissionPhase,
  patch: Partial<MissionView> = {},
): MissionView {
  return {
    id,
    title: `编组任务 ${id}`,
    phase,
    unitIds: ['u-1'],
    createdAt: T0,
    instanceId: DEFAULT_INSTANCE_ID,
    ...patch,
  };
}

function task(id: string, patch: Partial<CharacterTask> = {}): CharacterTask {
  return {
    id,
    characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
    prompt: '干活',
    status: 'queued',
    createdAt: T0,
    startedAt: null,
    endedAt: null,
    output: '',
    instanceId: DEFAULT_INSTANCE_ID,
    // 拉取式任务不归旧泵（src/app/services/task-service.ts 的 pump 显式跳过）——
    //   夹具里它只当「排队单」，不会被执行环抢跑，断言才稳。
    source: 'pull',
    ...patch,
  };
}

interface ToolEnvelope {
  readonly ok: boolean;
  readonly data?: Record<string, unknown>;
  readonly error?: { readonly code: string; readonly message?: string };
}

async function callTool(
  tool: { handler: (args: Record<string, unknown>, host: McpHost) => unknown },
  args: Record<string, unknown>,
  host: McpHost,
): Promise<ToolEnvelope> {
  try {
    const result = (await tool.handler(args, host)) as { structuredContent?: ToolEnvelope };
    return result.structuredContent ?? { ok: false };
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code: unknown }).code)
        : 'unknown';
    const message = error instanceof Error ? error.message : undefined;
    return { ok: false, error: { code, message } };
  }
}

interface OccupantView {
  readonly id: string;
  readonly phase: string;
  readonly reason: string;
  readonly active_task_ids: readonly string[];
  /** 空占未派出告警（@since task_1797942340730_12）：有内容才出键（不成立时这两个键不存在）。 */
  readonly stale_undispatched?: boolean;
  readonly stale_advice?: string;
  readonly settle: {
    readonly task_cancel: readonly string[];
    readonly mission_cancel: boolean;
    readonly mission_halt: boolean;
    readonly note: string;
  };
}

interface ReadyView {
  readonly instance_id: string;
  readonly in_progress: number;
  readonly wip_limit: number;
  readonly capacity_available: number;
  readonly in_progress_basis: {
    readonly entity: string;
    readonly counted_phases: readonly string[];
    readonly source: string;
    readonly note: string;
  };
  readonly wip_occupants: {
    readonly count: number;
    readonly items: readonly OccupantView[];
    readonly read_scope: {
      readonly instance: string;
      readonly missions_source: string;
      readonly tasks_source: string;
      readonly note: string;
    };
  };
}

async function readReady(host: McpHost, args: Record<string, unknown> = {}): Promise<ReadyView> {
  const envelope = await callTool(missionReadyTool as never, args, host);
  expect(envelope.ok).toBe(true);
  return (envelope.data ?? {}) as unknown as ReadyView;
}

// ============================================================================
// 1. 纯函数层：计数口径钉子（明细条数 === in_progress）
// ============================================================================

describe('在制计数口径：占用明细与 in_progress 同一个集合', () => {
  const phases: readonly MissionPhase[] = [
    'draft',
    'pending',
    'confirmed',
    'running',
    'awaiting_review',
    'done',
    'cancelled',
  ];

  it('相位矩阵全扫：明细条数 === buildMissionQueue 的 in_progress', () => {
    for (const phase of phases) {
      const missions = [mission('m-1', phase)];
      const queue = buildMissionQueue(missions, DEFAULT_INSTANCE_ID, 2);
      const occupancy = buildWipOccupancy({
        missions,
        tasks: [],
        instanceId: DEFAULT_INSTANCE_ID,
      });
      expect({ phase, occupancy: occupancy.count, inProgress: queue.inProgress }).toEqual({
        phase,
        occupancy: occupancy.count,
        inProgress: queue.inProgress,
      });
      // 只有 confirmed / running 占名额 —— 口径一句话说得清。
      const counted = phase === 'confirmed' || phase === 'running';
      expect(occupancy.count).toBe(counted ? 1 : 0);
      expect(queue.inProgress).toBe(counted ? 1 : 0);
    }
  });

  it('混合相位 + 别的副本：两边数的是同一批', () => {
    const missions = [
      mission('m-confirmed', 'confirmed'),
      mission('m-running', 'running'),
      mission('m-awaiting', 'awaiting_review'),
      mission('m-done', 'done'),
      mission('m-other', 'running', { instanceId: OTHER_INSTANCE_ID }),
    ];
    const queue = buildMissionQueue(missions, DEFAULT_INSTANCE_ID, 2);
    const occupancy = buildWipOccupancy({
      missions,
      tasks: [],
      instanceId: DEFAULT_INSTANCE_ID,
    });
    expect(queue.inProgress).toBe(2);
    expect(occupancy.count).toBe(2);
    expect(occupancy.occupants.map((item) => item.id)).toEqual(['m-confirmed', 'm-running']);
  });
});

// ============================================================================
// 2. 真环境：真 SQLite + 真 boot + 真工具
// ============================================================================

describe('在制占用可观测（真库真开机真工具）', () => {
  let root: string;
  let storage: ServiceStorage;

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-mission-wip-'));
    storage = await createServiceStorage({ dataDir: root, logger: noopLogger });
    ensureGameSaveTables(getDatabase().getDatabase());
    ensureCharacterTasksTable(getDatabase().getDatabase());
  });

  afterAll(() => {
    destroyDatabase();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const dbHandle = (): SqliteDatabaseLike =>
    getDatabase().getDatabase() as unknown as SqliteDatabaseLike;

  function boot(store: CoreStore): ReturnType<typeof bootStratixService> {
    return bootStratixService({
      store,
      db: getDatabase().getDatabase(),
      storage,
      dataDir: root,
      detectAgents: false,
      logger: noopLogger,
      instanceRegistry: createInMemoryInstanceRegistry([
        {
          instanceId: DEFAULT_INSTANCE_ID,
          projectId: 'spx_sandbox',
          path: root,
          title: '默认沙盒',
          lastOpenedAt: T0,
          pinned: false,
          archived: false,
          status: 'idle',
          sandbox: true,
        },
        {
          instanceId: OTHER_INSTANCE_ID,
          projectId: 'spx_other',
          path: root,
          title: '另一本副本',
          lastOpenedAt: T0,
          pinned: false,
          archived: false,
          status: 'idle',
          sandbox: false,
        },
      ]),
    });
  }

  function hostOf(store: CoreStore, booted: ReturnType<typeof bootStratixService>): McpHost {
    return createCoreMcpHost({
      store,
      taskResults: createNodeTaskResultService({ db: dbHandle(), dataDir: root, store }),
      adoptResidualTask: booted.adoptResidualTask,
    });
  }

  /** 把编组任务与角色任务种进世界态（开机之后种 —— 开机是**大厅态**，任务不进内存态）。 */
  function seed(store: CoreStore, missions: MissionView[], tasks: CharacterTask[]): void {
    store.patch({ missions, tasks });
  }

  /** 事故形状的库行：拉取式排队单（占位承接人 / 外部 driver / 本端点的那本副本）。 */
  function upsertZombie(id: string, instanceId: string): void {
    const row: PersistedTaskRecord = {
      id,
      characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
      prompt: '重启前就在排队的活',
      status: 'queued',
      output: '',
      createdAt: T0 + 1_000,
      startedAt: null,
      endedAt: null,
      source: 'pull',
      driver: 'external:xunji',
      instanceId,
      pipeline: { stage: 'queued', attempts: 0 },
    };
    upsertTask(dbHandle(), row);
  }

  test('① 计数：mission_ready 如实报 in_progress / capacity_available / wip_limit', async () => {
    const store = createStore();
    const booted = boot(store);
    try {
      seed(store, [mission('m-a', 'running'), mission('m-b', 'confirmed')], []);
      const host = hostOf(store, booted);

      const ready = await readReady(host);
      expect(ready).toMatchObject({
        instance_id: DEFAULT_INSTANCE_ID,
        in_progress: 2,
        wip_limit: 2,
        capacity_available: 0,
      });
      // 口径可解释：回执里说清数的是什么集合。
      expect(ready.in_progress_basis).toMatchObject({
        entity: 'mission',
        counted_phases: ['confirmed', 'running'],
        source: 'world_state.missions',
      });
      expect(ready.in_progress_basis.note).toContain('编组任务');
    } finally {
      booted.stop();
    }
  });

  test('②③ 事故链复测：列表给出僵尸排队单，且它**撤得掉**（eea1814f 已修 ⇒ 旧结论证伪）', async () => {
    upsertZombie(ZOMBIE_ID, DEFAULT_INSTANCE_ID);

    const store = createStore();
    const booted = boot(store);
    try {
      const host = hostOf(store, booted);

      // 开机是大厅态：在办行不进世界态（这条铁律不被打破）。
      expect(store.getState().tasks ?? []).toEqual([]);

      // ② 列表：僵尸排队单**在列表里**（账本口径，与本端点副本对齐）。
      const list = await callTool(taskListTool as never, { view: 'active', limit: 50 }, host);
      const listed = ((list.data?.tasks ?? []) as Array<{ taskId: string }>).map((item) => item.taskId);
      expect(listed).toContain(ZOMBIE_ID);

      // ③ 撤单：按需收编后撤得掉 —— 旧事故（task_not_found）**不再复现**。
      const cancel = await callTool(taskCancelTool as never, { task_id: ZOMBIE_ID }, host);
      expect(cancel).toMatchObject({ ok: true, data: { task_id: ZOMBIE_ID, status: 'cancelled' } });
      expect(loadTaskById(dbHandle(), ZOMBIE_ID)?.status).toBe('cancelled');
    } finally {
      booted.stop();
    }
  });

  test('④ 事故链复测：世界态里看不到它（大厅态口径，**不是**回归）', async () => {
    upsertZombie(ZOMBIE_ID, DEFAULT_INSTANCE_ID);

    const store = createStore();
    const booted = boot(store);
    try {
      const host = hostOf(store, booted);

      const snapshot = await callTool(
        worldSnapshotTool as never,
        { filters: { domains: ['tasks'] } },
        host,
      );
      const ids = (((snapshot.data?.tasks ?? {}) as { items?: Array<{ id: string }> }).items ?? []).map(
        (item) => item.id,
      );
      expect(ids).not.toContain(ZOMBIE_ID);
      // 终态历史也不在世界里（既有口径：历史在账本里，用 stratix_task_list view=done 读）。
      expect(store.getState().tasks ?? []).toEqual([]);
    } finally {
      booted.stop();
    }
  });

  test('⑤ 事故链复测：**在制上限成了受理守门** —— 在制已满（恰好等于上限）⇒ confirm 被拒（零副作用）', async () => {
    const store = createStore();
    const booted = boot(store);
    try {
      // 在制已满（2/2，capacity_available=0；上限取调度策略，这台没接策略 ⇒ 缺省 2）。
      seed(store, [mission('m-a', 'running'), mission('m-b', 'running'), mission('m-pending', 'pending')], []);
      const host = hostOf(store, booted);

      const ready = await readReady(host);
      expect(ready.capacity_available).toBe(0);
      expect(ready.in_progress).toBe(2);
      expect(ready.wip_limit).toBe(2);

      // 确认一条 pending 的编组任务：在制闸拒收（>= 上限即满 —— **恰好等于也拒**）。
      const confirmed = await callTool(
        missionConfirmTool as never,
        { mission_id: 'm-pending' },
        host,
      );
      expect(confirmed.ok).toBe(false);
      expect(confirmed.error?.code).toBe('invalid_arguments');
      // 错误带当前占用明细（occupant id + 相位 + 占用理由）。
      expect(confirmed.error?.message).toContain('m-a');
      expect(confirmed.error?.message).toContain('m-b');
      expect(confirmed.error?.message).toContain('running');
      expect(confirmed.error?.message).toContain('wip_limit=2');

      // 零副作用：状态机一步不动（在制数没变、pending 那条还在 pending、名册里不多一条）。
      const after = await readReady(host);
      expect(after.in_progress).toBe(2);
      expect(after.wip_occupants.count).toBe(2);
      expect(after.wip_occupants.items.map((item) => item.id)).toEqual(['m-a', 'm-b']);
      const still = (host.getWorldState().missions ?? []).find((item) => item.id === 'm-pending');
      expect(still?.phase).toBe('pending');
    } finally {
      booted.stop();
    }
  });

  test('⑤′ 在制未满（1/2）⇒ confirm 照常成功（闸只拦满的，不拦正常的）', async () => {
    const store = createStore();
    const booted = boot(store);
    try {
      seed(store, [mission('m-a', 'running'), mission('m-pending', 'pending')], []);
      const host = hostOf(store, booted);

      const ready = await readReady(host);
      expect(ready.capacity_available).toBe(1);

      const confirmed = await callTool(
        missionConfirmTool as never,
        { mission_id: 'm-pending' },
        host,
      );
      expect(confirmed.ok).toBe(true);
      expect(confirmed.data).toMatchObject({ mission_id: 'm-pending', phase: 'running' });
    } finally {
      booted.stop();
    }
  });

  test('⑤″ 在制已满时，confirmed 相位那条的二次确认**不被在制闸误拒**（自己的名额不重复计数）', async () => {
    const store = createStore();
    const booted = boot(store);
    try {
      // 在制已满（2/2）：m-a 在跑、m-b 已确认（token 预算闸那一步），另有一条 pending。
      seed(store, [mission('m-a', 'running'), mission('m-b', 'confirmed'), mission('m-pending', 'pending')], []);
      const host = hostOf(store, booted);

      const ready = await readReady(host);
      expect(ready.in_progress).toBe(2);
      expect(ready.capacity_available).toBe(0);

      // ① 已占名额的那条（confirmed → running）：**不新增**在制名额 ⇒ 闸不该拿它开刀
      //    （否则在制满时 token 预算闸的第二步永远放不出来 —— 那就是活锁）。
      const released = await callTool(missionConfirmTool as never, { mission_id: 'm-b' }, host);
      expect(released.ok).toBe(false);
      expect(released.error?.message).not.toContain('在制名额已满');

      // ② 还没占名额的那条（pending → running）：新增一个名额 ⇒ 在制已满时被拒。
      const blocked = await callTool(missionConfirmTool as never, { mission_id: 'm-pending' }, host);
      expect(blocked.ok).toBe(false);
      expect(blocked.error?.message).toContain('在制名额已满');
    } finally {
      booted.stop();
    }
  });

  test('空占未派出告警：confirmed + 名下 0 挂载 + 超过 2 小时 ⇒ 明细里点名（stale_undispatched）', async () => {
    const store = createStore();
    const booted = boot(store);
    try {
      const threeHoursAgo = Date.now() - 3 * 60 * 60 * 1000;
      seed(
        store,
        [
          mission('m-stale', 'confirmed', { createdAt: threeHoursAgo }),
          mission('m-fresh', 'confirmed'),
        ],
        [],
      );
      const host = hostOf(store, booted);

      const ready = await readReady(host);
      const stale = ready.wip_occupants.items.find((item) => item.id === 'm-stale');
      const fresh = ready.wip_occupants.items.find((item) => item.id === 'm-fresh');

      // 超时的：显式标记 + 建议处置文案（引用 stratix_mission_cancel 收口通道）。
      expect(stale?.stale_undispatched).toBe(true);
      expect(stale?.stale_advice).toContain('stratix_mission_cancel');
      expect(stale?.stale_advice).toContain('stratix_mission_withdraw');

      // 没超时的：这两把键**不存在**（有内容才出键 —— 键集不变，不打扰老调用方）。
      expect(fresh).toBeDefined();
      expect(Object.keys(fresh as object)).not.toContain('stale_undispatched');
      expect(Object.keys(fresh as object)).not.toContain('stale_advice');
      // 非空占条目的键集与既有形状逐字一致（新增告警键不进老键集）。
      expect(Object.keys(fresh as object).sort()).toEqual([
        'active_task_ids',
        'created_at',
        'id',
        'phase',
        'priority',
        'reason',
        'reason_text',
        'roles',
        'settle',
        'tasks',
        'title',
        'units',
      ]);
      // 超时条目的键集 = 老键集 + 两把告警键。
      expect(Object.keys(stale as object).sort()).toEqual([
        'active_task_ids',
        'created_at',
        'id',
        'phase',
        'priority',
        'reason',
        'reason_text',
        'roles',
        'settle',
        'stale_advice',
        'stale_undispatched',
        'tasks',
        'title',
        'units',
      ]);
    } finally {
      booted.stop();
    }
  });

  test('空占未派出告警只认「confirmed + 0 挂载」：在跑的、挂载没撤干净的都不点名', async () => {
    const store = createStore();
    const booted = boot(store);
    try {
      const threeHoursAgo = Date.now() - 3 * 60 * 60 * 1000;
      seed(
        store,
        [
          mission('m-running-old', 'running', { createdAt: threeHoursAgo }),
          mission('m-confirmed-mounted', 'confirmed', { createdAt: threeHoursAgo }),
        ],
        [task('t-queued', { missionId: 'm-confirmed-mounted', status: 'queued' })],
      );
      const host = hostOf(store, booted);

      const ready = await readReady(host);
      for (const id of ['m-running-old', 'm-confirmed-mounted']) {
        const item = ready.wip_occupants.items.find((entry) => entry.id === id);
        expect(item).toBeDefined();
        expect(Object.keys(item as object)).not.toContain('stale_undispatched');
        expect(Object.keys(item as object)).not.toContain('stale_advice');
      }
    } finally {
      booted.stop();
    }
  });

  test('一致性钉子：排队 + 终态混合 ⇒ in_progress === 可列出的占用成员数', async () => {
    const store = createStore();
    const booted = boot(store);
    try {
      seed(
        store,
        [
          mission('m-queued', 'running'),
          mission('m-settled', 'running'),
          mission('m-awaiting', 'awaiting_review'),
          mission('m-pending', 'pending'),
          mission('m-other', 'running', { instanceId: OTHER_INSTANCE_ID }),
        ],
        [
          task('t-queued', { missionId: 'm-queued', status: 'queued' }),
          task('t-done', { missionId: 'm-settled', status: 'completed', endedAt: T0 + 10 }),
        ],
      );
      const host = hostOf(store, booted);

      const ready = await readReady(host);
      // 计数：只有本副本 confirmed / running（awaiting_review / pending / 别的副本都不占）。
      expect(ready.in_progress).toBe(2);
      // 明细：条数与计数一致，每条都有 id / 相位 / 占用理由。
      expect(ready.wip_occupants.count).toBe(ready.in_progress);
      expect(ready.wip_occupants.items).toHaveLength(2);
      const byId = new Map(ready.wip_occupants.items.map((item) => [item.id, item]));
      expect([...byId.keys()].sort()).toEqual(['m-queued', 'm-settled']);
      // 排队僵尸（活儿在排队、没人开跑，名额却占着）。
      expect(byId.get('m-queued')?.reason).toBe('queued_only');
      expect(byId.get('m-queued')?.active_task_ids).toEqual(['t-queued']);
      // 挂载任务全终态、编组没收尾（僵尸占用：活儿干完了，名额还占着）。
      expect(byId.get('m-settled')?.reason).toBe('settled_not_closed');
      expect(byId.get('m-settled')?.active_task_ids).toEqual([]);

      // 口径声明（不静默）：与 task_list 的账本口径之差写明。
      expect(ready.wip_occupants.read_scope).toMatchObject({
        instance: DEFAULT_INSTANCE_ID,
        missions_source: 'world_state.missions',
        tasks_source: 'world_state.tasks',
      });

      // 副驾看板同口径（同一份投影）。
      const status = await callTool(copilotStatusTool as never, {}, host);
      const statusOccupants = (status.data?.wip_occupants ?? {}) as { count: number };
      expect(statusOccupants.count).toBe(ready.in_progress);
    } finally {
      booted.stop();
    }
  });

  test('收尾归还：按明细给的通道收掉占用者 ⇒ capacity_available 立即回来', async () => {
    const store = createStore();
    const booted = boot(store);
    try {
      seed(
        store,
        [mission('m-queued', 'running'), mission('m-settled', 'running')],
        [
          task('t-queued', { missionId: 'm-queued', status: 'queued' }),
          task('t-done', { missionId: 'm-settled', status: 'completed', endedAt: T0 + 10 }),
        ],
      );
      const host = hostOf(store, booted);

      const before = await readReady(host);
      expect(before.in_progress).toBe(2);
      expect(before.capacity_available).toBe(0);

      // ① 先按明细的 task_cancel 收掉排队僵尸。
      const queuedOccupant = before.wip_occupants.items.find((item) => item.id === 'm-queued');
      expect(queuedOccupant?.settle.task_cancel).toEqual(['t-queued']);
      const taskCancel = await callTool(taskCancelTool as never, { task_id: 't-queued' }, host);
      expect(taskCancel).toMatchObject({ ok: true, data: { task_id: 't-queued', status: 'cancelled' } });

      // ② 挂载结清后，编组任务就能撤了（受控释放口）—— 明细里 mission_cancel 此时才为 true。
      const midOccupant = (await readReady(host)).wip_occupants.items.find(
        (item) => item.id === 'm-queued',
      );
      expect(midOccupant?.reason).toBe('settled_not_closed');
      expect(midOccupant?.settle.mission_cancel).toBe(true);
      const missionCancel = await callTool(
        missionCancelTool as never,
        { mission_id: 'm-queued' },
        host,
      );
      expect(missionCancel.ok).toBe(true);

      // ③ 容量立即归还（同一个会话里复测）。
      const mid = await readReady(host);
      expect(mid.in_progress).toBe(1);
      expect(mid.capacity_available).toBe(1);

      // ④ 另一条（挂载全终态）同样能撤。
      const settledOccupant = mid.wip_occupants.items.find((item) => item.id === 'm-settled');
      expect(settledOccupant?.settle.mission_cancel).toBe(true);
      const cancelSettled = await callTool(
        missionCancelTool as never,
        { mission_id: 'm-settled' },
        host,
      );
      expect(cancelSettled.ok).toBe(true);

      const after = await readReady(host);
      expect(after.in_progress).toBe(0);
      expect(after.capacity_available).toBe(2);
      expect(after.wip_occupants.count).toBe(0);
    } finally {
      booted.stop();
    }
  });

  test('列出的每个占用者都能被收掉：confirmed 相位走 mission_halt（mission_cancel 撤不掉它）', async () => {
    const store = createStore();
    const booted = boot(store);
    try {
      seed(store, [mission('m-confirmed', 'confirmed')], []);
      const host = hostOf(store, booted);

      const ready = await readReady(host);
      const occupant = ready.wip_occupants.items[0];
      expect(occupant.reason).toBe('not_dispatched');
      // confirmed：撤不掉（撤只认从未开工），只能叫停 —— 明细要说真话。
      expect(occupant.settle.mission_cancel).toBe(false);
      expect(occupant.settle.mission_halt).toBe(true);

      const cancel = await callTool(missionCancelTool as never, { mission_id: 'm-confirmed' }, host);
      expect(cancel.ok).toBe(false);
      expect(cancel.error?.code).toBe('illegal_transition');

      const halt = await callTool(missionHaltTool as never, { mission_id: 'm-confirmed' }, host);
      expect(halt.ok).toBe(true);

      const after = await readReady(host);
      expect(after.in_progress).toBe(0);
      expect(after.capacity_available).toBe(2);
    } finally {
      booted.stop();
    }
  });
});
