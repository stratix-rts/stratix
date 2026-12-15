/**
 * 文件职责：**跨实例聚合视图**（`stratix_task_list` 的 `view=aggregate`）的单测
 *   （@since task_1797322410195_8 · mission_1797235013353_49）。
 *
 * 本文件钉住：
 *   ① 两本副本各一条在办单 ⇒ 聚合视图按副本分组给三档计数（在办 / 就绪 / 终态）与任务摘要；
 *   ② 给 instance ⇒ 只看那一本；不给 ⇒ 全部副本（末尾给合计）；
 *   ③ 给 driver ⇒ 只数该来源发起的任务；
 *   ④ 聚合视图不翻页（带 cursor ⇒ invalid_arguments）；
 *   ⑤ 宿主没有聚合读口 ⇒ 如实报 internal_error（不装作有）。
 *
 * 夹具：真 SQLite（生产同款适配器）+ 真 bootStratixService + 真 storage + 真 MCP host
 *   与真工具 handler —— 验的就是「真库真开机真工具」这条链。
 *   why 走真库：跨副本的任务面**只存在于库里**（世界态一次只装一本副本的实体）。
 *
 * 禁止事项：不调真 CLI、不碰运行实例、不 mock 数据库 / boot / storage。
 */

import * as fs from 'fs';
import * as path from 'path';

import { ensureGameSaveTables, type SqliteDatabaseLike } from '../../../app/services/persistence/game-save-dao';
import { createInMemoryInstanceRegistry } from '../../../app/services/persistence/instance-loader';
import {
  ensureCharacterTasksTable,
  upsertTask,
  type PersistedTaskRecord,
} from '../../../app/services/persistence/task-record-dao';
import { createNodeTaskResultService } from '../../../app/services/task-result-node';
import { createStore, type CoreStore } from '../../../core/store';
import { DEFAULT_INSTANCE_ID, type ProjectInstanceId } from '../../../core/types';
import { destroyDatabase, getDatabase } from '../../../stratix-database';

import { createCoreMcpHost } from '../context';
import { McpToolError } from '../envelope';
import type { McpHost } from '../types';
import { bootStratixService } from '../../service/boot';
import { createServiceStorage, type ServiceStorage } from '../../service/storage';

import { taskListTool } from '../tools/task';

const T0 = Date.now();
const SYSTEM_TMP_ROOT = '/tmp';
const noopLogger = (): void => { /* 测试里不往控制台喷 */ };

const SANDBOX: ProjectInstanceId = DEFAULT_INSTANCE_ID;
const OTHER: ProjectInstanceId = 'wsp_uc_other';

interface AggregateInstance {
  readonly instance_id: string;
  readonly title: string | null;
  readonly in_flight: number;
  readonly ready: number;
  readonly terminal: number;
  readonly tasks: ReadonlyArray<{
    readonly task_id: string;
    readonly character_id: string;
    readonly status: string;
    readonly mission_id: string | null;
    readonly title: string | null;
    readonly created_at: number | null;
  }>;
}

interface AggregateData {
  readonly view: string;
  readonly instances: readonly AggregateInstance[];
  readonly totals: { instances: number; in_flight: number; ready: number; terminal: number };
  readonly read_scope: { instance: string | null; status_reachable: boolean; cancel_reachable: boolean };
}

function taskRow(patch: Partial<PersistedTaskRecord> & { id: string }): PersistedTaskRecord {
  return {
    characterId: 'ch-a',
    prompt: '# 聚合视图这条活\n\n正文',
    status: 'queued',
    output: '',
    createdAt: T0 + 1_000,
    startedAt: null,
    endedAt: null,
    ...patch,
  };
}

describe('跨实例聚合视图：stratix_task_list view=aggregate', () => {
  let root: string;
  let storage: ServiceStorage;

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-multi-instance-aggregate-'));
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
          instanceId: SANDBOX,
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
          instanceId: OTHER,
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

  function hostOf(store: CoreStore): McpHost {
    return createCoreMcpHost({
      store,
      taskResults: createNodeTaskResultService({ db: dbHandle(), dataDir: root, store }),
    });
  }

  async function aggregate(host: McpHost, args: Record<string, unknown> = {}): Promise<AggregateData> {
    const result = await taskListTool.handler({ view: 'aggregate', ...args }, host);
    const envelope = result.structuredContent as { ok: boolean; data: AggregateData };
    expect(envelope.ok).toBe(true);
    return envelope.data;
  }

  test('① 两本副本各一条在办单 ⇒ 按副本分组给三档计数与任务摘要', async () => {
    const store = createStore();
    const booted = boot(store);
    try {
      // why 开机**之后**再落库：开机对账会把「重启前还在 running 的行」判成执行中断
      //   （failed / restart_interrupted）—— 那是真机事实，不是本用例要测的东西。
      upsertTask(
        dbHandle(),
        taskRow({
          id: 'task-agg-sandbox-running',
          characterId: 'ch-sandbox',
          status: 'running',
          source: 'pull',
          driver: 'external:mcp',
          instanceId: SANDBOX,
          startedAt: T0 + 2_000,
        })
      );
      upsertTask(
        dbHandle(),
        taskRow({
          id: 'task-agg-other-running',
          characterId: 'ch-other',
          status: 'running',
          source: 'pull',
          driver: 'external:mcp',
          instanceId: OTHER,
          startedAt: T0 + 3_000,
        })
      );

      const data = await aggregate(hostOf(store));
      const sandbox = data.instances.find((item) => item.instance_id === SANDBOX);
      const other = data.instances.find((item) => item.instance_id === OTHER);
      expect(sandbox?.in_flight).toBe(1);
      expect(other?.in_flight).toBe(1);
      // 摘要带任务标识、角色、状态与标题（副驾据此知道「谁在忙」）。
      expect(sandbox?.tasks.map((item) => item.task_id)).toContain('task-agg-sandbox-running');
      expect(other?.tasks.map((item) => item.task_id)).toContain('task-agg-other-running');
      expect(sandbox?.tasks[0]).toMatchObject({ character_id: 'ch-sandbox', status: 'running' });
      expect(sandbox?.tasks[0]?.title).toBe('聚合视图这条活');
      // 合计：两本副本各一条在办。
      expect(data.totals.in_flight).toBe(2);
      expect(data.totals.instances).toBeGreaterThanOrEqual(2);
      // 跨副本视图 ⇒ 没有「本次读的那本副本」这一格。
      expect(data.read_scope.instance).toBeNull();
    } finally {
      booted.stop();
    }
  });

  test('② 给 instance ⇒ 只看那一本；末尾合计随之只算那一本', async () => {
    const store = createStore();
    const booted = boot(store);
    try {
      // 同 ①：开机之后再落库（开机对账会把重启前在跑的行判成执行中断）。
      upsertTask(
        dbHandle(),
        taskRow({
          id: 'task-agg-other-running-2',
          characterId: 'ch-other',
          status: 'running',
          source: 'pull',
          driver: 'external:mcp',
          instanceId: OTHER,
          startedAt: T0 + 4_000,
        })
      );

      const data = await aggregate(hostOf(store), { instance: OTHER });
      expect(data.instances.map((item) => item.instance_id)).toEqual([OTHER]);
      expect(data.totals.instances).toBe(1);
      expect(data.totals.in_flight).toBe(1);
      // 明细只带那一本副本的任务。
      expect(data.instances[0].tasks.map((item) => item.task_id)).toEqual(['task-agg-other-running-2']);
    } finally {
      booted.stop();
    }
  });

  test('③ 给 driver ⇒ 只数该来源发起的任务', async () => {
    const store = createStore();
    const booted = boot(store);
    try {
      upsertTask(
        dbHandle(),
        taskRow({
          id: 'task-agg-other-driver',
          characterId: 'ch-other',
          status: 'queued',
          source: 'pull',
          driver: 'external:other',
          instanceId: OTHER,
        })
      );

      const data = await aggregate(hostOf(store), { driver: 'external:other' });
      const other = data.instances.find((item) => item.instance_id === OTHER);
      expect(other?.ready).toBe(1);
      // 另一个来源的任务不在这份视图里。
      const sandbox = data.instances.find((item) => item.instance_id === SANDBOX);
      expect(sandbox?.ready ?? 0).toBe(0);
    } finally {
      booted.stop();
    }
  });

  test('④ 聚合视图不翻页：带 cursor ⇒ invalid_arguments（它是一张分组表，不是一页信封）', async () => {
    const store = createStore();
    const booted = boot(store);
    try {
      await expect(aggregate(hostOf(store), { cursor: 'whatever' })).rejects.toBeInstanceOf(McpToolError);
      await expect(aggregate(hostOf(store), { cursor: 'whatever' })).rejects.toMatchObject({
        code: 'invalid_arguments',
      });
    } finally {
      booted.stop();
    }
  });

  test('⑤ 宿主没有聚合读口 ⇒ 如实报 internal_error（不装作有跨副本的读面）', async () => {
    const store = createStore();
    const booted = boot(store);
    try {
      const host = createCoreMcpHost({ store });
      await expect(aggregate(host)).rejects.toMatchObject({ code: 'internal_error' });
    } finally {
      booted.stop();
    }
  });
});
