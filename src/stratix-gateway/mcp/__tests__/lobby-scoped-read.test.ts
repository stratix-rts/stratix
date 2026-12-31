/**
 * 回归单测（task_1798717413810_4 · R3）：**退大厅后的 MCP 按副本读面**。
 *
 * 真机事故（2026-12-31，PR#241 之后的 world-sync 验收）：
 *   enter sandbox → enter world → enter sandbox → exit sandbox
 *   （4 个 ack 全 true、world-snapshot 文件 12 missions / 22 characters 逐 ID 不变、SQLite 无在途任务）
 *   ⇒ **但 `stratix_mission_ready` 从 7 条 pending 变 0**；再次 `project.enter(wsp_sandbox)`
 *   同一 7 条立即恢复 ⇒ 持久事实没丢，是**读面在大厅态绕过了 per-instance 镜像**。
 *
 * 根因（代码级，不是猜的）：
 *   `createCoreMcpHost.getWorldState()` 直接 `store.getState()`（活 store）；
 *   `getWorldStateForInstance` 才走 app 层的 `readInstanceWorldState`（按副本镜像，
 *   活动副本零漂移、别的副本取镜像桶）。
 *   `stratix_mission_ready` / `stratix_mission_status` / `stratix_copilot_status`
 *   三个**读面**工具直读活 store ⇒ 界面一切副本 / 一退大厅，活 store 被整份换空 ⇒ 读数读空。
 *   `stratix_registry` / `stratix_world_snapshot` 早已走 `readWorldState(host)`（缺省沙盒）⇒ 不受影响 ——
 *   这就是「同一个界面、两种读数」的由来。
 *
 * 本文件钉住（R3 的验收口径）：
 *   ① 大厅态（live store 为空）MCP 缺省读面仍返回沙盒那 7 条 pending + 若干 done + 角色；
 *   ② 界面停在别的副本时，MCP **缺省仍读沙盒**（界面视图态不进驾驶面读数）；
 *   ③ 显式 `instance_id` 读目标副本，且**不串**另一本副本；
 *   ④ 重新 enter 沙盒后读数不变（幂等）；
 *   ⑤ 读面不改持久事实（快照文件、库里的任务行原样）；
 *   ⑥ `stratix_mission_status` 的 schema / 错误码回归（instance_id 可选、缺省沙盒、
 *      跨副本查单仍回 mission_not_found）。
 *
 * 真实件：真 SQLite（生产同款 initializeDatabase）+ 真 world-snapshot.json +
 *   真 bootStratixService + 真 core 总线（`project.enter` / `project.exit` 走与 UI 同一条命令路径）
 *   + 真 createCoreMcpHost + 真工具 handler。
 *
 * 禁止事项：不调真 CLI（不 spawn worker —— 本单验的是读面口径，不是执行体本身）；
 *   不碰生产数据目录（夹具全在临时目录里）；不写生产 7724 / owner dev。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  ensureGameSaveTables,
  type SqliteDatabaseLike,
} from '../../../app/services/persistence/game-save-dao';
import { createInMemoryInstanceRegistry } from '../../../app/services/persistence/instance-loader';
import {
  ensureCharacterTasksTable,
  loadTaskById,
  upsertTask,
  type PersistedTaskRecord,
} from '../../../app/services/persistence/task-record-dao';
import { emitCommand, resetBus } from '../../../core/bus';
import { createStore, type CoreStore } from '../../../core/store';
import { DEFAULT_INSTANCE_ID, type ProjectInstanceId } from '../../../core/types';
import { destroyDatabase, initializeDatabase } from '../../../stratix-database';

import { createCoreMcpHost } from '../context';
import type { McpHost } from '../types';
import { copilotStatusTool, missionReadyTool } from '../tools/governance';
import { missionStatusTool } from '../tools/mission';
import { registryTool } from '../tools/registry';
import { worldSnapshotTool } from '../tools/world';

import { bootStratixService } from '../../service/boot';

// ============================================================================
// 夹具
// ============================================================================

const T0 = 1_700_000_000_000;

/** 沙盒（缺省副本 —— 驾驶面缺省读的那本）。 */
const SANDBOX: ProjectInstanceId = DEFAULT_INSTANCE_ID;
/** 另一本副本（有独立实体）。 */
const WORLD: ProjectInstanceId = 'wsp_world';

/** 沙盒的 pending 条数（真机现场：7 条 pending 变 0）。 */
const SANDBOX_PENDING = 7;
/** 沙盒的 done 条数（顺带证明「不是只剩 pending」—— 终态历史也读得到）。 */
const SANDBOX_DONE = 2;
/** 沙盒的角色数。 */
const SANDBOX_CHARACTERS = 3;
/** 另一本副本的 pending 条数。 */
const WORLD_PENDING = 2;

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

/** 沙盒的编组任务：7 条 pending + 2 条 done（归属缺省 ⇒ 沙盒）。 */
function sandboxMissions(): readonly unknown[] {
  return [
    ...Array.from({ length: SANDBOX_PENDING }, (_, index) => ({
      id: `mission-s-${index + 1}`,
      title: `沙盒待确认 ${index + 1}`,
      phase: 'pending',
      unitIds: [],
      createdAt: T0 + index,
    })),
    ...Array.from({ length: SANDBOX_DONE }, (_, index) => ({
      id: `mission-s-done-${index + 1}`,
      title: `沙盒已收尾 ${index + 1}`,
      phase: 'done',
      unitIds: [],
      createdAt: T0 + 100 + index,
    })),
  ];
}

/** 另一本副本的编组任务（带归属 —— 不许与沙盒串）。 */
function worldMissions(): readonly unknown[] {
  return Array.from({ length: WORLD_PENDING }, (_, index) => ({
    id: `mission-w-${index + 1}`,
    title: `世界副本待确认 ${index + 1}`,
    phase: 'pending',
    unitIds: [],
    createdAt: T0 + 200 + index,
    instanceId: WORLD,
  }));
}

/** 一条任务行（character_tasks 表 —— 用来钉「读面不改库里的任务行」）。 */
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

/** 轮询等 core 裁决落地（adjudicateProjectEnter / Exit 是异步链）。 */
async function waitForState(
  check: () => boolean,
  timeoutMs = 5_000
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

/** 经 core 总线退大厅（与真实 UI 同一条命令路径 —— 活 store 被整份换空）。 */
async function exitToLobby(store: CoreStore): Promise<void> {
  emitCommand({ type: 'project.exit' });
  await waitForState(
    () => store.getState().activeInstanceId === null && store.getState().missions.length === 0
  );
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
// 工具回执的读法（真工具 handler 的 structuredContent）
// ============================================================================

interface ReadyData {
  readonly instance_id: string;
  readonly returned: number;
  readonly in_progress: number;
  readonly wip_limit: number;
  readonly items: readonly { readonly id: string }[];
  readonly awaiting_review: { readonly count: number };
}

interface StatusData {
  readonly instance_id: string;
  readonly ready: { readonly count: number; readonly items: readonly { readonly id: string }[] };
  readonly running: { readonly count: number };
  readonly done: { readonly count: number; readonly items: readonly { readonly id: string }[] };
  readonly in_progress: number;
  readonly wip_limit: number;
}

interface MissionStatusData {
  readonly missions: {
    readonly returned: number;
    readonly total: number;
    readonly truncated: boolean;
    readonly items: readonly { readonly id: string; readonly phase: string }[];
  };
}

/** 单条模式（带 mission_id）的回执形状 —— 与列模式不同的一份。 */
interface MissionOneData {
  readonly mission: { readonly id: string; readonly phase: string };
}

interface RegistryData {
  readonly characters: readonly { readonly id: string }[];
  readonly active_instance_id: string | null;
}

interface SnapshotData {
  readonly missions: { readonly total: number };
  readonly characters: { readonly total: number };
}

async function ready(host: McpHost, args: Record<string, unknown> = {}): Promise<ReadyData> {
  const result = await missionReadyTool.handler(args, host);
  return (result.structuredContent as { ok: boolean; data: ReadyData }).data;
}

async function copilot(host: McpHost, args: Record<string, unknown> = {}): Promise<StatusData> {
  const result = await copilotStatusTool.handler(args, host);
  return (result.structuredContent as { ok: boolean; data: StatusData }).data;
}

async function missions(host: McpHost, args: Record<string, unknown> = {}): Promise<MissionStatusData> {
  const result = await missionStatusTool.handler(args, host);
  return (result.structuredContent as { ok: boolean; data: MissionStatusData }).data;
}

/** 单条模式（带 mission_id）—— 回执形状与列模式不同。 */
async function missionOne(host: McpHost, missionId: string): Promise<MissionOneData> {
  const result = await missionStatusTool.handler({ mission_id: missionId }, host);
  return (result.structuredContent as { ok: boolean; data: MissionOneData }).data;
}

async function registry(host: McpHost): Promise<RegistryData> {
  const result = await registryTool.handler({}, host);
  const envelope = result.structuredContent as { ok: boolean; data: RegistryData };
  return envelope.data;
}

async function snapshot(host: McpHost): Promise<SnapshotData> {
  const result = await worldSnapshotTool.handler({ filters: { domains: ['missions', 'characters'] } }, host);
  return (result.structuredContent as { ok: boolean; data: SnapshotData }).data;
}

// ============================================================================
// 用例
// ============================================================================

describe('大厅态 MCP 按副本读面（R3 · task_1798717413810_4）', () => {
  let dir: string;
  let worldDir: string;
  let db: SqliteDatabaseLike;
  let snapshotPath: string;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-lobby-read-'));
    worldDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-lobby-read-world-'));
    const database = await initializeDatabase({ dataDir: dir });
    db = database.getDatabase() as unknown as SqliteDatabaseLike;
    ensureGameSaveTables(db);
    ensureCharacterTasksTable(db);

    snapshotPath = path.join(dir, 'world-snapshot.json');
    writeFixtureSnapshot();

    upsertTask(db, taskRow({ id: 'task-done', characterId: 'ch-s1' }));
  });

  afterAll(() => {
    destroyDatabase();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(worldDir, { recursive: true, force: true });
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

  test('主路径：退大厅后 MCP 缺省读面仍返回沙盒那 7 条 pending（真机事故正面）', async () => {
    const store = createStore();
    const booted = bootService(store);
    try {
      await booted.orphanReconcile;
      // 驾驶面宿主（真装配 —— 按副本取数的读口就挂在这儿）。
      const host = createCoreMcpHost({ store });

      // ===== 事故路径：A→B→A→exit =====
      await enter(store, SANDBOX);
      await enter(store, WORLD);
      await enter(store, SANDBOX);
      await exitToLobby(store);

      // 界面侧：活 store 被整份换空（大厅态的 UI 投影）—— 读数空的是**投影**，不是持久事实。
      expect(store.getState().activeInstanceId).toBeNull();
      expect(store.getState().missions).toHaveLength(0);

      // ===== MCP 缺省读面：仍是沙盒那 7 条 pending =====
      const readyData = await ready(host);
      expect(readyData.instance_id).toBe(SANDBOX);
      expect(readyData.returned).toBe(SANDBOX_PENDING);
      expect(readyData.items.map((item) => item.id).sort()).toEqual(
        Array.from({ length: SANDBOX_PENDING }, (_, index) => `mission-s-${index + 1}`).sort()
      );

      // 副驾摘要与就绪队列同源：ready 7 条、done 2 条、在制 0。
      const statusData = await copilot(host);
      expect(statusData.instance_id).toBe(SANDBOX);
      expect(statusData.ready.count).toBe(SANDBOX_PENDING);
      expect(statusData.done.count).toBe(SANDBOX_DONE);
      expect(statusData.in_progress).toBe(0);

      // 单条名册读得到（列模式按副本取数）：沙盒 9 条（7 pending + 2 done）。
      const statusList = await missions(host);
      expect(statusList.missions.total).toBe(SANDBOX_PENDING + SANDBOX_DONE);
      expect(statusList.missions.items.map((item) => item.id)).not.toContain('mission-w-1');

      // 名册与战场快照**同源**（此前这两件已走按副本读数，本单要求那三件与它们一致）。
      const registryData = await registry(host);
      expect(registryData.characters.map((item) => item.id).sort()).toEqual([
        'ch-s1',
        'ch-s2',
        'ch-s3',
      ]);
      expect(registryData.active_instance_id).toBeNull();
      const snapshotData = await snapshot(host);
      expect(snapshotData.missions.total).toBe(SANDBOX_PENDING + SANDBOX_DONE);
      expect(snapshotData.characters.total).toBe(SANDBOX_CHARACTERS);
    } finally {
      await booted.orphanReconcile;
      booted.stop();
    }
  });

  test('显式 instance 读目标副本且不串另一本；界面停在 world 时缺省仍读沙盒', async () => {
    const store = createStore();
    const booted = bootService(store);
    try {
      await booted.orphanReconcile;
      const host = createCoreMcpHost({ store });

      // ===== 界面停在另一本副本 =====
      await enter(store, WORLD);
      expect(store.getState().activeInstanceId).toBe(WORLD);

      // 缺省仍是沙盒（界面视图态不进驾驶面读数）。
      const defaultReady = await ready(host);
      expect(defaultReady.instance_id).toBe(SANDBOX);
      expect(defaultReady.returned).toBe(SANDBOX_PENDING);

      // 显式 world ⇒ 只读 world，不串沙盒。
      const worldReady = await ready(host, { instance_id: WORLD });
      expect(worldReady.instance_id).toBe(WORLD);
      expect(worldReady.returned).toBe(WORLD_PENDING);
      expect(worldReady.items.map((item) => item.id).sort()).toEqual([
        'mission-w-1',
        'mission-w-2',
      ]);

      const worldMissionsData = await missions(host, { instance_id: WORLD });
      expect(worldMissionsData.missions.total).toBe(WORLD_PENDING);

      // 显式沙盒 ⇒ 只读沙盒。
      const sandboxReady = await ready(host, { instance_id: SANDBOX });
      expect(sandboxReady.returned).toBe(SANDBOX_PENDING);
      expect(sandboxReady.items.some((item) => item.id.startsWith('mission-w-'))).toBe(false);

      // ===== 重新进沙盒 ⇒ 读数不变（幂等）=====
      await enter(store, SANDBOX);
      const afterReturn = await ready(host);
      expect(afterReturn.instance_id).toBe(SANDBOX);
      expect(afterReturn.returned).toBe(SANDBOX_PENDING);
      expect(afterReturn.items.map((item) => item.id)).toEqual(
        defaultReady.items.map((item) => item.id)
      );
    } finally {
      await booted.orphanReconcile;
      booted.stop();
    }
  });

  test('读面不改持久事实：快照文件与库里的任务行原样', async () => {
    const store = createStore();
    const booted = bootService(store);
    try {
      await booted.orphanReconcile;
      const host = createCoreMcpHost({ store });

      await enter(store, SANDBOX);
      await enter(store, WORLD);
      await enter(store, SANDBOX);
      await exitToLobby(store);
      // 落盘件有 500ms 防抖 ⇒ 等它落盘一次，再取「读面之前」的那一份。
      await sleep(900);

      const before = JSON.parse(fs.readFileSync(snapshotPath, 'utf8')) as {
        missions?: { id: string; instanceId?: string }[];
        characters?: { id: string; instanceId?: string }[];
      };
      const beforeTask = loadTaskById(db, 'task-done');

      // 跑一遍全部读面（就绪队列 / 副驾 / 名册 / 战场快照 / 单条名册）。
      await ready(host);
      await copilot(host);
      await missions(host);
      await registry(host);
      await snapshot(host);

      const after = JSON.parse(fs.readFileSync(snapshotPath, 'utf8')) as {
        missions?: { id: string; instanceId?: string }[];
        characters?: { id: string; instanceId?: string }[];
      };
      expect(missionsOf(after.missions ?? [], SANDBOX)).toHaveLength(
        SANDBOX_PENDING + SANDBOX_DONE
      );
      expect(missionsOf(after.missions ?? [], WORLD)).toHaveLength(WORLD_PENDING);
      expect((after.characters ?? []).map((c) => c.id).sort()).toEqual(
        (before.characters ?? []).map((c) => c.id).sort()
      );
      // 库里的任务行原样（读面不许改任务状态）。
      const afterTask = loadTaskById(db, 'task-done');
      expect(afterTask?.status).toBe(beforeTask?.status);
      expect(afterTask?.endedAt).toBe(beforeTask?.endedAt);
      expect(afterTask?.output).toBe(beforeTask?.output);
    } finally {
      await booted.orphanReconcile;
      booted.stop();
    }
  });

  test('stratix_mission_status 的 schema / 错误码回归（instance_id 可选、缺省沙盒）', async () => {
    const store = createStore();
    const booted = bootService(store);
    try {
      await booted.orphanReconcile;
      const host = createCoreMcpHost({ store });
      await enter(store, SANDBOX);

      // schema：instance_id 是可选串、不在 required 里、其余入参照旧。
      const schema = missionStatusTool.inputSchema as {
        properties?: Record<string, { type?: unknown }>;
        required?: readonly string[];
        additionalProperties?: boolean;
      };
      expect(schema.properties?.instance_id).toBeDefined();
      expect(schema.properties?.instance_id?.type).toBe('string');
      expect(schema.required ?? []).not.toContain('instance_id');
      expect(schema.additionalProperties).toBe(false);
      // 既有入参没被挤掉。
      expect(schema.properties?.mission_id).toBeDefined();
      expect(schema.properties?.limit).toBeDefined();

      // 缺省 ⇒ 沙盒（显式与缺省读到的同一批）。
      const byDefault = await missions(host);
      const bySandbox = await missions(host, { instance_id: SANDBOX });
      expect(byDefault.missions.items.map((item) => item.id)).toEqual(
        bySandbox.missions.items.map((item) => item.id)
      );

      // 跨副本查单：沙盒视角查另一本副本的单 ⇒ mission_not_found（错误码不变）。
      await expect(missions(host, { mission_id: 'mission-w-1' })).rejects.toMatchObject({
        code: 'mission_not_found',
      });
      // 本副本的单读得到（相位如实回）。
      const single = await missionOne(host, 'mission-s-1');
      expect(single.mission.id).toBe('mission-s-1');
      expect(single.mission.phase).toBe('pending');
    } finally {
      await booted.orphanReconcile;
      booted.stop();
    }
  });
});
