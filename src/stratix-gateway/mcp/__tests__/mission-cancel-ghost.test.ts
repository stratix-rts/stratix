/**
 * 事故回归（task_1798790227799_10 · mission_1798760742899_13）：
 * **pending 编组任务撤单（撤掉）之后，四个读面必须一致 —— 不许复活幽灵项**。
 *
 * 真机事故（autopilot 现场，2026-12-31 之后）：
 *   `stratix_mission_cancel` 回 **removed=true**（写面：活 store 里那条已经没了），
 *   随后 `stratix_mission_status` / `stratix_mission_ready` 仍把这条列成 **pending**（读面：按副本镜像桶），
 *   `stratix_mission_halt` 又回 **mission_not_found**（写面：活 store 里确实没有）——
 *   **三个面互相打脸**；重启之后它还在（落盘件写的是「活 store ⊕ 镜像桶」）。
 *
 * 根因（代码级，不是猜的 —— 见 instance-loader-mirror.ts 的纪律③）：
 *   读面按副本取数（readWorldState → readInstanceWorldState → **各副本镜像桶**），
 *   写面读**活 store**（host.getWorldState）；而镜像桶对**非活动副本**只做「按 id 合并」
 *   （mergeInto **从不删**）—— 活 store 里被 `mission.remove` 删掉的那条编组任务，
 *   **镜像桶里那份副本拷贝删不掉**：读面读桶 ⇒ 幽灵项；落盘件写「活 store ⊕ 镜像桶」
 *   ⇒ 幽灵项被写回 world-snapshot.json ⇒ 重启复活。
 *
 * 本文件钉住（验收不变量）：
 *   ① 撤单回执**逐字不变**（removed / previous_phase / units_released … 一个字段都不动）；
 *   ② 撤单后**同一副本**的四个面一致：world_snapshot / mission_status / mission_ready
 *      都不再列它，`mission_halt` 回既有的 mission_not_found；
 *   ③ 不重新进入就绪队列、不占在制名额（其余 pending 照旧在队列里、其余名册照旧在）；
 *   ④ 别的副本不受牵连（跨副本隔离）；
 *   ⑤ 换副本再切回来，名册不变（幂等）；
 *   ⑥ **重启后不复活**（落盘件里没有它 ⇒ 新进程读不回来）。
 *
 * 真实件：真 SQLite（生产同款 initializeDatabase）+ 真 world-snapshot.json +
 *   真 bootStratixService + 真 core 总线 + 真 createCoreMcpHost + 真工具 handler（不造 stub）。
 *
 * 禁止事项：不调真 CLI（不 spawn worker）；不碰生产数据目录（夹具全在临时目录里）。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  ensureGameSaveTables,
  type SqliteDatabaseLike,
} from '../../../app/services/persistence/game-save-dao';
import { createInMemoryInstanceRegistry } from '../../../app/services/persistence/instance-loader';
import { emitCommand, resetBus } from '../../../core/bus';
import { createStore, type CoreStore } from '../../../core/store';
import { DEFAULT_INSTANCE_ID, type ProjectInstanceId } from '../../../core/types';
import { destroyDatabase, initializeDatabase } from '../../../stratix-database';

import { createCoreMcpHost } from '../context';
import type { McpHost } from '../types';
import { missionReadyTool } from '../tools/governance';
import { missionCancelTool, missionHaltTool, missionStatusTool } from '../tools/mission';
import { worldSnapshotTool } from '../tools/world';

import { bootStratixService } from '../../service/boot';

// ============================================================================
// 夹具
// ============================================================================

const T0 = 1_700_000_000_000;

/** 沙盒（缺省副本 —— 驾驶面缺省读的那本）。 */
const SANDBOX: ProjectInstanceId = DEFAULT_INSTANCE_ID;
/** 另一本副本（有独立实体 —— 跨副本隔离的对照组）。 */
const WORLD: ProjectInstanceId = 'wsp_world';

/** 要撤掉的那条（事故里的幽灵项）。 */
const GHOST = 'mission-ghost-1';
/** 沙盒里其余要留着的 pending（不许被顺手带走）。 */
const KEEP_PENDING = ['mission-keep-1', 'mission-keep-2'] as const;
/** 沙盒的终态历史（终态不许改写）。 */
const DONE_MISSION = 'mission-done-1';
/** 另一本副本的 pending（不许被串改）。 */
const WORLD_PENDING = ['mission-w-1', 'mission-w-2'] as const;

/** 一条角色**持久化行**（world-snapshot.json 里的形状）。 */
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

/** 沙盒的编组任务：待撤的 pending + 其余 pending + 终态历史（归属缺省 ⇒ 沙盒）。 */
function sandboxMissions(): readonly unknown[] {
  return [
    {
      id: GHOST,
      title: '要撤掉的那条',
      phase: 'pending',
      unitIds: [],
      createdAt: T0,
    },
    ...KEEP_PENDING.map((id, index) => ({
      id,
      title: `沙盒待确认 ${index + 1}`,
      phase: 'pending',
      unitIds: [],
      createdAt: T0 + 10 + index,
    })),
    {
      id: DONE_MISSION,
      title: '沙盒已收尾',
      phase: 'done',
      unitIds: [],
      createdAt: T0 + 20,
    },
  ];
}

/** 另一本副本的编组任务（带归属 —— 不许与沙盒串）。 */
function worldMissions(): readonly unknown[] {
  return WORLD_PENDING.map((id, index) => ({
    id,
    title: `世界副本待确认 ${index + 1}`,
    phase: 'pending',
    unitIds: [],
    createdAt: T0 + 200 + index,
    instanceId: WORLD,
  }));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 轮询等 core 裁决落地（adjudicateProjectEnter / Exit 是异步链）。 */
async function waitForState(check: () => boolean, timeoutMs = 5_000): Promise<void> {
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

// ============================================================================
// 工具回执的读法（真工具 handler 的 structuredContent）
// ============================================================================

interface ReadyData {
  readonly instance_id: string;
  readonly returned: number;
  readonly in_progress: number;
  readonly wip_limit: number;
  readonly items: readonly { readonly id: string }[];
}

interface StatusListData {
  readonly instance_id: string;
  readonly missions: {
    readonly returned: number;
    readonly total: number;
    readonly items: readonly { readonly id: string; readonly phase: string }[];
  };
}

interface CancelData {
  readonly mission_id: string;
  readonly title: string;
  readonly previous_phase: string;
  readonly removed: boolean;
  readonly units_released: number;
  readonly note: string;
  readonly poll: { readonly tool: string; readonly args: Record<string, unknown> };
}

interface SnapshotData {
  readonly missions: { readonly total: number; readonly items: readonly { readonly id: string }[] };
}

async function ready(host: McpHost, args: Record<string, unknown> = {}): Promise<ReadyData> {
  const result = await missionReadyTool.handler(args, host);
  return (result.structuredContent as { ok: boolean; data: ReadyData }).data;
}

async function statusList(
  host: McpHost,
  args: Record<string, unknown> = {}
): Promise<StatusListData> {
  const result = await missionStatusTool.handler(args, host);
  return (result.structuredContent as { ok: boolean; data: StatusListData }).data;
}

async function cancel(host: McpHost, missionId: string): Promise<CancelData> {
  const result = await missionCancelTool.handler({ mission_id: missionId }, host);
  return (result.structuredContent as { ok: boolean; data: CancelData }).data;
}

async function snapshot(host: McpHost): Promise<SnapshotData> {
  const result = await worldSnapshotTool.handler(
    { filters: { domains: ['missions', 'characters'] } },
    host
  );
  return (result.structuredContent as { ok: boolean; data: SnapshotData }).data;
}

/** 档里的编组任务 id（按归属）。 */
function missionIdsInFile(
  snapshotFile: { readonly missions?: readonly { readonly id: string; readonly instanceId?: string | null }[] },
  instanceId: ProjectInstanceId
): string[] {
  return (snapshotFile.missions ?? [])
    .filter((mission) => (mission.instanceId ?? DEFAULT_INSTANCE_ID) === instanceId)
    .map((mission) => mission.id);
}

// ============================================================================
// 用例
// ============================================================================

describe('撤单后的读面一致性（task_1798790227799_10 · mission_1798760742899_13）', () => {
  let dir: string;
  let worldDir: string;
  let db: SqliteDatabaseLike;
  let snapshotPath: string;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-cancel-ghost-'));
    worldDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-cancel-ghost-world-'));
    const database = await initializeDatabase({ dataDir: dir });
    db = database.getDatabase() as unknown as SqliteDatabaseLike;
    ensureGameSaveTables(db);
    snapshotPath = path.join(dir, 'world-snapshot.json');
  });

  afterAll(() => {
    destroyDatabase();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(worldDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    // 每条用例都从同一份夹具档起跑（上一条用例的落盘件会改写这个文件 ⇒ 必须重写）。
    writeFixtureSnapshot();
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
      ]),
    });
  }

  test('事故正面：撤单后四个面一致（读面不再列幽灵项）', async () => {
    const store = createStore();
    const booted = bootService(store);
    try {
      await booted.orphanReconcile;
      const host = createCoreMcpHost({ store });

      // ===== 事故现场：开机即大厅态（活 store 装着两本副本的名册）=====
      expect(store.getState().activeInstanceId).toBeNull();
      expect(store.getState().missions.map((mission) => mission.id)).toContain(GHOST);

      // 撤单前：它在就绪队列里（pending）。
      const beforeReady = await ready(host);
      expect(beforeReady.items.map((item) => item.id)).toContain(GHOST);

      // ===== 撤单（写面：活 store）=====
      const receipt = await cancel(host, GHOST);
      // 回执逐字不变：一个字段都不许动。
      expect(receipt).toEqual({
        mission_id: GHOST,
        title: '要撤掉的那条',
        previous_phase: 'pending',
        removed: true,
        units_released: 0,
        note: '这条编组任务已从战场移除（world_snapshot 里不再出现），它占用的单位已释放。',
        poll: { tool: 'stratix_world_snapshot', args: { filters: { domains: ['missions'] } } },
      });

      // ===== 读面（按副本取数：镜像桶）=====
      const statusData = await statusList(host);
      expect(statusData.missions.items.map((item) => item.id)).not.toContain(GHOST);
      expect(statusData.missions.total).toBe(KEEP_PENDING.length + 1); // 其余 pending + 终态历史

      const readyData = await ready(host);
      expect(readyData.items.map((item) => item.id)).not.toContain(GHOST);
      // 不重新进入就绪队列：其余 pending 照旧在队列里（在制名额口径不变）。
      expect(readyData.items.map((item) => item.id).sort()).toEqual([...KEEP_PENDING].sort());
      expect(readyData.in_progress).toBe(0);

      const snapshotData = await snapshot(host);
      expect(snapshotData.missions.items.map((item) => item.id)).not.toContain(GHOST);
      expect(snapshotData.missions.total).toBe(KEEP_PENDING.length + 1);

      // 单条查单：不在名册里 ⇒ 既有的 mission_not_found。
      await expect(missionStatusTool.handler({ mission_id: GHOST }, host)).rejects.toMatchObject({
        code: 'mission_not_found',
      });

      // 写面（活 store）：halt 回既有的 mission_not_found（不是 internal_error）。
      await expect(missionHaltTool.handler({ mission_id: GHOST }, host)).rejects.toMatchObject({
        code: 'mission_not_found',
      });
    } finally {
      await booted.orphanReconcile;
      booted.stop();
    }
  });

  test('落盘件与重启：撤掉的那条不写回档、重启不复活', async () => {
    const store = createStore();
    const booted = bootService(store);
    try {
      await booted.orphanReconcile;
      const host = createCoreMcpHost({ store });

      await cancel(host, GHOST);

      // 落盘件有 500ms 防抖 ⇒ 等它落盘一次。
      await sleep(900);
      const written = JSON.parse(fs.readFileSync(snapshotPath, 'utf8')) as {
        missions?: readonly { id: string; instanceId?: string | null }[];
      };
      // 撤掉的那条不许写回档（否则重启复活）。
      expect(missionIdsInFile(written, SANDBOX)).not.toContain(GHOST);
      // 其余名册照旧写回（不许顺手抹掉别人的）。
      expect(missionIdsInFile(written, SANDBOX).sort()).toEqual(
        [...KEEP_PENDING, DONE_MISSION].sort()
      );
      expect(missionIdsInFile(written, WORLD).sort()).toEqual([...WORLD_PENDING].sort());
    } finally {
      await booted.orphanReconcile;
      booted.stop();
    }

    // ===== 重启：新进程读同一份档 ⇒ 幽灵项不许回来 =====
    const restarted = createStore();
    const rebooted = bootService(restarted);
    try {
      await rebooted.orphanReconcile;
      const host = createCoreMcpHost({ store: restarted });

      const statusData = await statusList(host);
      expect(statusData.missions.items.map((item) => item.id)).not.toContain(GHOST);
      const readyData = await ready(host);
      expect(readyData.items.map((item) => item.id)).not.toContain(GHOST);
      const snapshotData = await snapshot(host);
      expect(snapshotData.missions.items.map((item) => item.id)).not.toContain(GHOST);
    } finally {
      await rebooted.orphanReconcile;
      rebooted.stop();
    }
  });

  test('跨副本隔离与换副本幂等：别的副本与本副本其余名册不受牵连', async () => {
    const store = createStore();
    const booted = bootService(store);
    try {
      await booted.orphanReconcile;
      const host = createCoreMcpHost({ store });

      await cancel(host, GHOST);

      // 另一本副本：一条都不许少、也不许多。
      const worldReady = await ready(host, { instance_id: WORLD });
      expect(worldReady.instance_id).toBe(WORLD);
      expect(worldReady.items.map((item) => item.id).sort()).toEqual([...WORLD_PENDING].sort());

      // 换副本再切回来 ⇒ 本副本名册不变（幂等）。
      await enter(store, WORLD);
      await enter(store, SANDBOX);
      const afterSwitch = await statusList(host);
      expect(afterSwitch.missions.items.map((item) => item.id).sort()).toEqual(
        [...KEEP_PENDING, DONE_MISSION].sort()
      );
    } finally {
      await booted.orphanReconcile;
      booted.stop();
    }
  });

  test('活动副本那一面：界面正站在本副本时撤单，四个面同样一致', async () => {
    const store = createStore();
    const booted = bootService(store);
    try {
      await booted.orphanReconcile;
      const host = createCoreMcpHost({ store });

      // 界面正站在沙盒（活动副本 ⇒ 读面直读活 store）。
      await enter(store, SANDBOX);
      expect(store.getState().activeInstanceId).toBe(SANDBOX);

      const receipt = await cancel(host, GHOST);
      expect(receipt.removed).toBe(true);

      const statusData = await statusList(host);
      expect(statusData.missions.items.map((item) => item.id)).not.toContain(GHOST);
      const readyData = await ready(host);
      expect(readyData.items.map((item) => item.id)).not.toContain(GHOST);
      const snapshotData = await snapshot(host);
      expect(snapshotData.missions.items.map((item) => item.id)).not.toContain(GHOST);
    } finally {
      await booted.orphanReconcile;
      booted.stop();
    }
  });

  test('副本在 store 内容里整本消失的那一拍（只剩这一条）也不许留幽灵项', async () => {
    // 夹具：本副本**只有**那一条待确认的编组任务（撤掉它 ⇒ 副本在 store 内容里整本消失）。
    const loneSnapshotPath = path.join(dir, 'world-snapshot-lone.json');
    fs.writeFileSync(
      loneSnapshotPath,
      JSON.stringify({
        version: 1,
        savedAt: T0,
        missions: [
          {
            id: GHOST,
            title: '要撤掉的那条',
            phase: 'pending',
            unitIds: [],
            createdAt: T0,
          },
        ],
        characters: [],
      }),
      'utf8'
    );

    const store = createStore();
    const booted = bootStratixService({
      store,
      db,
      snapshotPath: loneSnapshotPath,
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
      ]),
    });
    try {
      await booted.orphanReconcile;
      const host = createCoreMcpHost({ store });

      const receipt = await cancel(host, GHOST);
      expect(receipt.removed).toBe(true);

      // 副本整本从 store 内容里消失 ⇒ 桶里也不许留着它。
      const statusData = await statusList(host);
      expect(statusData.missions.items.map((item) => item.id)).not.toContain(GHOST);
      expect(statusData.missions.total).toBe(0);
      const readyData = await ready(host);
      expect(readyData.items.map((item) => item.id)).not.toContain(GHOST);
      expect(readyData.returned).toBe(0);
      const snapshotData = await snapshot(host);
      expect(snapshotData.missions.items.map((item) => item.id)).not.toContain(GHOST);
    } finally {
      await booted.orphanReconcile;
      booted.stop();
    }
  });
});
