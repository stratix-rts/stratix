/**
 * 文件职责：**任务读口同源** —— `stratix_task_list`（账本口径）与 `stratix_task_status` /
 *   `stratix_task_cancel`（世界态口径）必须读到**同一批在办条目**（mission_1797024263953_1）。
 *
 * ★ 事故（2026-12-12 05:12–05:18，自动驾驶实例）：
 *   `stratix_task_list` 返回 task_1796958702164_4（status=queued，12-11 创建），
 *   而 `stratix_task_status` / `stratix_task_cancel` 对同一 id 均报 task_not_found，
 *   `stratix_world_snapshot` 的 tasks.total=2 也不含它 ——
 *   一条「可见但不可管理」的僵尸条目占着列表位。
 *
 * ★ 两条来路（本文件逐条钉住）：
 *   ① **在办行不在世界态**（service 开机是**大厅态**，任务不进内存态；进副本才读库）
 *      ⇒ 已由**按需收编**（adoptResidualTask）修掉：有人问它时把它从账本装进世界态。
 *      本文件钉住这一条**仍然成立**（防回归）：列表含 ⇒ status 查得到 ⇒ cancel 撤得掉。
 *   ② **副本口径不一致**（本单修的就是这一条）：账本读口缺省**不过滤副本**（读全表），
 *      世界态读口只认**本端点服务的那本副本** ⇒ 别的副本的在办行**占列表位却查不到、撤不掉**。
 *      ⇒ 列表的副本口径对齐世界态口径（缺省 = 本端点的那本副本），且口径**在回执里说明**
 *      （`data.read_scope`），不静默。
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
import { createStore, type CoreStore } from '../../../../core/store';
import { DEFAULT_INSTANCE_ID } from '../../../../core/types';
import { destroyDatabase, getDatabase } from '../../../../stratix-database';

import { createCoreMcpHost } from '../../context';
import type { McpHost } from '../../types';
import { bootStratixService } from '../../../service/boot';
import { createServiceStorage, type ServiceStorage } from '../../../service/storage';

import { taskCancelTool, taskListTool, taskResultTool, taskStatusTool } from '../task';
import { worldSnapshotTool } from '../world';

const T0 = 1_700_000_000_000;
const SYSTEM_TMP_ROOT = '/tmp';
const noopLogger = (): void => { /* 测试里不往控制台喷 */ };

/** 真机样本 id（事故里的那条幽灵排队单）。 */
const ZOMBIE_ID = 'task_1796958702164_4';
/** 另一本副本（存在 ⇒ 开机孤儿对账不误杀它 ⇒ 它是一条真在办、只是**不在本端点**的在办行）。 */
const OTHER_INSTANCE_ID = 'wsp_other';

function taskRow(patch: Partial<PersistedTaskRecord> & { id: string }): PersistedTaskRecord {
  return {
    characterId: 'pool:unclaimed',
    prompt: '重启前就在排队的活',
    status: 'queued',
    output: '',
    createdAt: T0 + 1_000,
    startedAt: null,
    endedAt: null,
    ...patch,
  };
}

interface ToolEnvelope {
  readonly ok: boolean;
  readonly data?: Record<string, unknown>;
  readonly error?: { readonly code: string; readonly message?: string };
}

/** 工具 handler 的回执（envelope）；工具抛错时由调用方兜住。 */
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

interface ReadScope {
  readonly instance: string;
  readonly status_reachable: boolean;
  readonly cancel_reachable: boolean;
}

interface TaskResultProjection {
  readonly taskId: string;
  readonly status: string;
  readonly failureCode: string | null;
  readonly createdAt: number;
  readonly startedAt: number | null;
  readonly endedAt: number | null;
}

interface ListResult {
  readonly ids: string[];
  readonly scope: ReadScope;
  readonly tasks: TaskResultProjection[];
}

describe('任务读口同源：list 与 status / cancel 读到同一批在办条目', () => {
  let root: string;
  let storage: ServiceStorage;

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-task-same-source-'));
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

  /** 真 host：挂了收编口（世界态口径的残单收编）与真账本读口。 */
  function hostOf(store: CoreStore, adopt?: (taskId: string) => unknown): McpHost {
    return createCoreMcpHost({
      store,
      taskResults: createNodeTaskResultService({ db: dbHandle(), dataDir: root, store }),
      ...(adopt ? { adoptResidualTask: adopt as never } : {}),
    });
  }

  async function list(host: McpHost, args: Record<string, unknown> = {}): Promise<ListResult> {
    const envelope = await callTool(
      taskListTool as never,
      { view: 'active', limit: 50, ...args },
      host,
    );
    const tasks = (envelope.data?.tasks ?? []) as TaskResultProjection[];
    const scope = (envelope.data?.read_scope ?? {}) as ReadScope;
    return { ids: tasks.map((item) => item.taskId), scope, tasks };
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

  /** 事故形状的库行：拉取式排队单（占位承接人 / 外部 driver / 本端点的那本副本）。 */
  function upsertZombie(id: string, instanceId: string): void {
    upsertTask(
      dbHandle(),
      taskRow({
        id,
        characterId: 'pool:unclaimed',
        status: 'queued',
        source: 'pull',
        driver: 'external:xunji',
        instanceId,
        pipeline: { stage: 'queued', attempts: 0 },
      }),
    );
  }

  test('① 事故形状：列表含 ⇒ status 查得到、cancel 撤得掉、world_snapshot 也看得见（防回归）', async () => {
    upsertZombie(ZOMBIE_ID, DEFAULT_INSTANCE_ID);

    const store = createStore();
    const booted = boot(store);
    try {
      const host = hostOf(store, booted.adoptResidualTask);

      // 开机是**大厅态**：在办行不进世界态（大厅态铁律不被打破）。
      expect(store.getState().tasks ?? []).toEqual([]);

      const listed = await list(host);
      expect(listed.ids).toContain(ZOMBIE_ID);

      const status = await callTool(taskStatusTool as never, { task_id: ZOMBIE_ID }, host);
      expect(status).toMatchObject({
        ok: true,
        data: { task_id: ZOMBIE_ID, status: 'queued', from_store: true, failureCode: null },
      });

      const cancel = await callTool(taskCancelTool as never, { task_id: ZOMBIE_ID }, host);
      expect(cancel).toMatchObject({ ok: true, data: { task_id: ZOMBIE_ID, status: 'cancelled' } });

      // 收编不改账本相位以外的东西：撤完才落 cancelled（经 task-service 的事件回环）。
      expect(loadTaskById(dbHandle(), ZOMBIE_ID)?.status).toBe('cancelled');
      expect(await snapshotTaskIds(host)).toContain(ZOMBIE_ID);
    } finally {
      booted.stop();
    }
  });

  test('② 副本口径一致：别的副本的在办行不再占本端点的列表位（可见即同源）', async () => {
    upsertZombie(ZOMBIE_ID, DEFAULT_INSTANCE_ID);
    upsertZombie('task-other-instance', OTHER_INSTANCE_ID);

    const store = createStore();
    const booted = boot(store);
    try {
      const host = hostOf(store, booted.adoptResidualTask);

      // 缺省口径 = 本端点服务的那本副本 ⇒ 别的副本的在办行**不占**列表位。
      const listed = await list(host);
      expect(listed.ids).toContain(ZOMBIE_ID);
      expect(listed.ids).not.toContain('task-other-instance');

      // 显式点名那本副本时它仍然读得到 —— 但**如实标**本端点管不了它
      // （那本副本的在办行由那本副本自己的端点收尾）⇒ 不静默、不装作能管。
      const foreign = await list(host, { instance: OTHER_INSTANCE_ID });
      expect(foreign.ids).toContain('task-other-instance');
    } finally {
      booted.stop();
    }
  });

  test('③ 验收口径：list(active) 给出的每个 id 都能被 status 查、被 cancel 收', async () => {
    upsertZombie(ZOMBIE_ID, DEFAULT_INSTANCE_ID);
    upsertZombie('task-other-instance', OTHER_INSTANCE_ID);

    const store = createStore();
    const booted = boot(store);
    try {
      const host = hostOf(store, booted.adoptResidualTask);

      const listed = await list(host);
      expect(listed.ids.length).toBeGreaterThan(0);
      for (const taskId of listed.ids) {
        const status = await callTool(taskStatusTool as never, { task_id: taskId }, host);
        expect(status.ok).toBe(true);
        const cancel = await callTool(taskCancelTool as never, { task_id: taskId }, host);
        expect(cancel.ok).toBe(true);
      }
    } finally {
      booted.stop();
    }
  });

  test('④ 大厅态历史口径：failed 行回库投影，status 与 list / result 同源', async () => {
    const taskId = 'task-restart-failed';
    const output = '重启中断：服务重启导致执行中断\n现场已保存';
    upsertTask(
      dbHandle(),
      taskRow({
        id: taskId,
        characterId: 'ch-a',
        status: 'failed',
        output,
        missionId: 'mission-lobby-fallback',
        endedAt: T0 + 60_000,
        instanceId: DEFAULT_INSTANCE_ID,
      }),
    );

    const store = createStore();
    const booted = boot(store);
    try {
      const host = hostOf(store, booted.adoptResidualTask);

      const listed = await list(host, { view: 'failed' });
      const listedTask = listed.tasks.find((item) => item.taskId === taskId);
      expect(listedTask).toBeDefined();
      expect(store.getState().tasks ?? []).toEqual([]);

      const result = await callTool(taskResultTool as never, { task_id: taskId }, host);
      const status = await callTool(taskStatusTool as never, { task_id: taskId }, host);
      expect(status).toMatchObject({
        ok: true,
        data: {
          task_id: taskId,
          status: 'failed',
          failureCode: 'restart_interrupted',
          from_store: false,
          mission_id: 'mission-lobby-fallback',
          output,
        },
      });
      const statusData = status.data!;
      for (const projection of [listedTask, result.data]) {
        expect(projection).toMatchObject({
          taskId: statusData.task_id,
          status: statusData.status,
          failureCode: statusData.failureCode,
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

  test('⑤ 口径在回执里说明（不静默）：副本口径 + 本端点能不能查 / 收', async () => {
    upsertZombie(ZOMBIE_ID, DEFAULT_INSTANCE_ID);
    upsertZombie('task-other-instance', OTHER_INSTANCE_ID);

    const store = createStore();
    const booted = boot(store);
    try {
      const host = hostOf(store, booted.adoptResidualTask);

      // 在办视图 + 本端点那本副本 + 挂了收编口 ⇒ 查得到、撤得掉。
      const listed = await list(host);
      expect(listed.scope).toEqual({
        instance: DEFAULT_INSTANCE_ID,
        status_reachable: true,
        cancel_reachable: true,
      });

      // 显式点名别的副本 ⇒ status 仍可按 id 回库读；cancel 必须由那本副本自己的端点收尾。
      const foreign = await list(host, { instance: OTHER_INSTANCE_ID });
      expect(foreign.scope).toEqual({
        instance: OTHER_INSTANCE_ID,
        status_reachable: true,
        cancel_reachable: false,
      });

      // 历史视图同样可读库行；终态不装载、不可取消。
      const done = await list(host, { view: 'done' });
      expect(done.scope).toEqual({
        instance: DEFAULT_INSTANCE_ID,
        status_reachable: true,
        cancel_reachable: false,
      });
    } finally {
      booted.stop();
    }
  });

  test('⑥ store 与库都没有该 id：维持 task_not_found', async () => {
    const taskId = 'task-never-existed';
    expect(loadTaskById(dbHandle(), taskId)).toBeNull();

    const store = createStore();
    const booted = boot(store);
    try {
      const host = hostOf(store, booted.adoptResidualTask);
      const status = await callTool(taskStatusTool as never, { task_id: taskId }, host);
      expect(status).toMatchObject({ ok: false, error: { code: 'task_not_found' } });
      expect(store.getState().tasks ?? []).toEqual([]);
    } finally {
      booted.stop();
    }
  });

  test('⑦ GC 已删除库行：status 回 task_not_found，列表也不再出现', async () => {
    const taskId = 'task-gc-deleted';
    upsertTask(
      dbHandle(),
      taskRow({
        id: taskId,
        status: 'completed',
        output: '已被 GC 清理的历史任务',
        endedAt: T0 + 60_000,
        instanceId: DEFAULT_INSTANCE_ID,
      }),
    );

    const store = createStore();
    const booted = boot(store);
    try {
      const host = hostOf(store, booted.adoptResidualTask);
      expect((await list(host, { view: 'done' })).ids).toContain(taskId);

      dbHandle().prepare('DELETE FROM character_tasks WHERE id = ?').run(taskId);
      expect(loadTaskById(dbHandle(), taskId)).toBeNull();

      const status = await callTool(taskStatusTool as never, { task_id: taskId }, host);
      expect(status).toMatchObject({ ok: false, error: { code: 'task_not_found' } });
      expect((await list(host, { view: 'done' })).ids).not.toContain(taskId);
      expect(store.getState().tasks ?? []).toEqual([]);
    } finally {
      booted.stop();
    }
  });
});
