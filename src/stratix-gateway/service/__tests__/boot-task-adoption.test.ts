/**
 * 单测：**三口径一致性 —— 残单收编**（task_1797086285215_18 / mission_1797072108265_46）。
 *
 * 验的是真机现象的完整链路：
 *   `stratix_task_list`（账本口径）看得见一条 queued 行，
 *   而 `stratix_task_status` / `stratix_task_cancel`（世界态口径）报 task_not_found、
 *   `stratix_world_snapshot`（世界态投影）里没有它 —— **既占列表又不可操作**。
 *
 * 修法 = **按需收编**（SPEC 选项 2）：有人问它时把它从账本装进世界态 ⇒ 三口径对齐，
 *   而且它从此**能撤**（撤掉后账本那一行落 cancelled ⇒ 离开在办列表，不再占列表）。
 *
 * 夹具：真 SQLite（生产同款适配器）+ 真 bootStratixService + 真 storage（相位真落库）
 *   + 真 MCP host 与真工具 handler（不 mock 工具层）—— 验的就是「真库真开机真工具」这条链。
 *
 * 禁止事项：
 *   1. mock 掉数据库 / boot / storage —— 这里验的就是这条链；
 *   2. 调真 CLI —— 本组不执行任何任务（收编不碰任务泵）。
 */

import * as fs from 'fs';
import * as path from 'path';

import { createInMemoryInstanceRegistry } from '../../../app/services/persistence/instance-loader';
import { ensureGameSaveTables, type SqliteDatabaseLike } from '../../../app/services/persistence/game-save-dao';
import {
  ensureCharacterTasksTable,
  loadTaskById,
  upsertTask,
  type PersistedTaskRecord,
} from '../../../app/services/persistence/task-record-dao';
import { createNodeTaskResultService } from '../../../app/services/task-result-node';
import { createStore, type CoreStore } from '../../../core/store';
import { DEFAULT_INSTANCE_ID } from '../../../core/types';
import { destroyDatabase, getDatabase } from '../../../stratix-database';

import { createCoreMcpHost } from '../../mcp/context';
import { taskCancelTool, taskListTool, taskResultTool, taskStatusTool } from '../../mcp/tools/task';
import { worldSnapshotTool } from '../../mcp/tools/world';
import type { McpHost } from '../../mcp/types';

import { bootStratixService } from '../boot';
import { createServiceStorage, type ServiceStorage } from '../storage';

const T0 = Date.now();
const SYSTEM_TMP_ROOT = '/tmp';
const noopLogger = (): void => { /* 测试里不往控制台喷 */ };

/** 真机样本的形状：拉取式排队单（占位承接人 / 默认沙盒 / 外部 driver）。 */
const ZOMBIE_ID = 'task_1796958702164_4';

function taskRow(patch: Partial<PersistedTaskRecord> & { id: string }): PersistedTaskRecord {
  return {
    characterId: 'ch-a',
    prompt: '重启前就在排队的活',
    status: 'queued',
    output: '',
    // 合法排队行必须在续接窗口内（task_1797235640313_48：无标记超窗的行会在开机对账收敛成 failed）。
    createdAt: T0 + 1_000,
    startedAt: null,
    endedAt: null,
    ...patch,
  };
}

/** 工具 handler 的回执（envelope）；工具抛错时由调用方兜住。 */
async function callTool(
  tool: { handler: (args: Record<string, unknown>, host: McpHost) => unknown },
  args: Record<string, unknown>,
  host: McpHost,
): Promise<{ ok: boolean; data?: Record<string, unknown>; error?: { code: string } }> {
  try {
    const result = (await tool.handler(args, host)) as {
      structuredContent?: { ok: boolean; data?: Record<string, unknown>; error?: { code: string } };
    };
    const envelope = result.structuredContent;
    return envelope ?? { ok: false };
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code: unknown }).code)
        : 'unknown';
    return { ok: false, error: { code } };
  }
}

describe('残单收编：三口径一致性（task_1797086285215_18）', () => {
  let root: string;
  let storage: ServiceStorage;

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-task-adoption-'));
    storage = await createServiceStorage({ dataDir: root, logger: noopLogger });
    ensureGameSaveTables(getDatabase().getDatabase());
  });

  afterAll(() => {
    // 用完即清：删的是 mkdtemp 出来的**真实路径**（不是字面前缀 —— 前缀对不上随机后缀，
    // rmSync 删不存在的路径静默成功，等于没删）。先销毁单例库再删目录；销毁抛错也
    // 不能跳过删目录（try/finally），否则一棵 stratix-task-adoption-* 就留在 /tmp 里。
    try {
      destroyDatabase();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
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
      ]),
    });
  }

  /** 装一个真 host：按需收编口由用例显式接入。 */
  function hostOf(
    store: CoreStore,
    adoptResidualTask?: (taskId: string) => unknown,
  ): McpHost {
    return createCoreMcpHost({
      store,
      taskResults: createNodeTaskResultService({ db: dbHandle(), dataDir: root, store }),
      ...(adoptResidualTask
        ? { adoptResidualTask: adoptResidualTask as never }
        : {}),
    });
  }

  const snapshotTaskIds = async (host: McpHost): Promise<string[]> => {
    const snapshot = await callTool(
      worldSnapshotTool as never,
      { filters: { domains: ['tasks'] } },
      host,
    );
    const tasks = (snapshot.data?.tasks ?? {}) as { items?: Array<{ id: string }> };
    return (tasks.items ?? []).map((item) => item.id);
  };

  const listedTaskIds = async (host: McpHost, view: string): Promise<string[]> => {
    const list = await callTool(taskListTool as never, { view, limit: 50 }, host);
    const tasks = (list.data?.tasks ?? []) as Array<{ taskId: string }>;
    return tasks.map((item) => item.taskId);
  };

  test('新口径：同一 boot 任务 list / status / result 三读口一致', async () => {
    const db = dbHandle();
    upsertTask(
      db,
      taskRow({
        id: ZOMBIE_ID,
        characterId: 'pool:unclaimed',
        status: 'queued',
        source: 'pull',
        driver: 'external:xunji',
        instanceId: 'wsp_sandbox',
        pipeline: { stage: 'queued', attempts: 0 },
      }),
    );

    const store = createStore();
    const booted = boot(store);
    try {
      const host = hostOf(store, booted.adoptResidualTask);

      const list = await callTool(taskListTool as never, { view: 'active', limit: 50 }, host);
      const listedTask = ((list.data?.tasks ?? []) as Array<{ taskId: string }>)
        .find((item) => item.taskId === ZOMBIE_ID);
      expect(listedTask).toBeDefined();

      const status = await callTool(taskStatusTool as never, { task_id: ZOMBIE_ID }, host);
      expect(status).toMatchObject({
        ok: true,
        data: { task_id: ZOMBIE_ID, status: 'queued', from_store: true },
      });
      const result = await callTool(taskResultTool as never, { task_id: ZOMBIE_ID }, host);
      const statusData = status.data!;
      for (const projection of [listedTask, result.data]) {
        expect(projection).toMatchObject({
          taskId: statusData.task_id,
          status: statusData.status,
          createdAt: statusData.created_at,
          startedAt: statusData.started_at,
          endedAt: statusData.ended_at,
        });
      }
    } finally {
      booted.stop();
    }
  });

  test('修后：status 收编残单 ⇒ 三口径对齐（list / status / world_snapshot 都看得见）', async () => {
    const db = dbHandle();
    upsertTask(
      db,
      taskRow({
        id: ZOMBIE_ID,
        characterId: 'pool:unclaimed',
        status: 'queued',
        source: 'pull',
        driver: 'external:xunji',
        instanceId: 'wsp_sandbox',
        pipeline: { stage: 'queued', attempts: 0 },
      }),
    );

    const store = createStore();
    const booted = boot(store);
    try {
      const host = hostOf(store, booted.adoptResidualTask);

      // 收编前：世界态里没有它（大厅态铁律不被打破 —— 开机没有主动水合）。
      expect(store.getState().tasks ?? []).toEqual([]);
      expect(await snapshotTaskIds(host)).not.toContain(ZOMBIE_ID);

      // 有人问它 ⇒ 收编（账本那一行一个字都没改）。
      const status = await callTool(taskStatusTool as never, { task_id: ZOMBIE_ID }, host);
      expect(status.ok).toBe(true);
      expect(status.data).toMatchObject({ task_id: ZOMBIE_ID, status: 'queued' });
      expect(loadTaskById(db, ZOMBIE_ID)?.status).toBe('queued');

      // 收编后：世界态口径与账本口径读到同一批任务。
      expect(store.getState().tasks?.find((task) => task.id === ZOMBIE_ID)).toMatchObject({
        status: 'queued',
        source: 'pull',
        characterId: 'pool:unclaimed',
      });
      expect(await snapshotTaskIds(host)).toContain(ZOMBIE_ID);
      expect(await listedTaskIds(host, 'active')).toContain(ZOMBIE_ID);
    } finally {
      booted.stop();
    }
  });

  test('修后：cancel 能撤残单 ⇒ 账本那一行落 cancelled，离开在办列表（不再既占列表又不可操作）', async () => {
    const db = dbHandle();
    upsertTask(
      db,
      taskRow({
        id: ZOMBIE_ID,
        characterId: 'pool:unclaimed',
        status: 'queued',
        source: 'pull',
        driver: 'external:xunji',
        instanceId: 'wsp_sandbox',
        pipeline: { stage: 'queued', attempts: 0 },
      }),
    );

    const store = createStore();
    const booted = boot(store);
    try {
      const host = hostOf(store, booted.adoptResidualTask);

      const cancel = await callTool(taskCancelTool as never, { task_id: ZOMBIE_ID }, host);
      expect(cancel.ok).toBe(true);
      expect(cancel.data).toMatchObject({
        task_id: ZOMBIE_ID,
        status: 'cancelled',
        previous_status: 'queued',
      });

      // 账本那一行真的落 cancelled（经 task-service 的事件回环，不是工具侧另写一套）。
      expect(loadTaskById(db, ZOMBIE_ID)?.status).toBe('cancelled');

      // 不再占在办列表；进了终态视图。
      expect(await listedTaskIds(host, 'active')).not.toContain(ZOMBIE_ID);
      expect(await listedTaskIds(host, 'failed')).toContain(ZOMBIE_ID);

      // 世界态口径也看得见它的终态。
      expect(await snapshotTaskIds(host)).toContain(ZOMBIE_ID);
      expect(store.getState().tasks?.find((task) => task.id === ZOMBIE_ID)?.status).toBe('cancelled');
    } finally {
      booted.stop();
    }
  });

  test('终态行不是残单：大厅态 status 回库投影，与 list / result 同口径且不装载', async () => {
    const db = dbHandle();
    upsertTask(
      db,
      taskRow({
        id: 'task-old-done',
        status: 'completed',
        output: '早就收工了',
        endedAt: T0 + 60_000,
        instanceId: DEFAULT_INSTANCE_ID,
      }),
    );

    const store = createStore();
    const booted = boot(store);
    try {
      const host = hostOf(store, booted.adoptResidualTask);

      const list = await callTool(taskListTool as never, { view: 'done', limit: 50 }, host);
      const listedTask = ((list.data?.tasks ?? []) as Array<{ taskId: string }>)
        .find((item) => item.taskId === 'task-old-done');
      expect(listedTask).toBeDefined();
      const result = await callTool(taskResultTool as never, { task_id: 'task-old-done' }, host);
      const status = await callTool(taskStatusTool as never, { task_id: 'task-old-done' }, host);
      expect(status).toMatchObject({
        ok: true,
        data: {
          task_id: 'task-old-done',
          status: 'completed',
          from_store: false,
          output: '早就收工了',
        },
      });
      const statusData = status.data!;
      for (const projection of [listedTask, result.data]) {
        expect(projection).toMatchObject({
          taskId: statusData.task_id,
          status: statusData.status,
          createdAt: statusData.created_at,
          startedAt: statusData.started_at,
          endedAt: statusData.ended_at,
        });
      }
      expect(store.getState().tasks ?? []).toEqual([]);
    } finally {
      booted.stop();
    }
  });

  test('负路径：store 与库都查无此行 ⇒ status 仍报 task_not_found', async () => {
    const store = createStore();
    const booted = boot(store);
    try {
      const host = hostOf(store, booted.adoptResidualTask);

      const status = await callTool(taskStatusTool as never, { task_id: 'task-does-not-exist' }, host);
      expect(status).toMatchObject({ ok: false, error: { code: 'task_not_found' } });
      expect(store.getState().tasks ?? []).toEqual([]);
    } finally {
      booted.stop();
    }
  });
});
