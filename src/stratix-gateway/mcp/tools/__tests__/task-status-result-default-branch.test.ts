/**
 * 文件职责：`stratix_task_status` / `stratix_task_result` 的**空参缺省分支**钉子 ——
 *   不带任务键调用 = 列出结果信封（按本端点副本收窄、view=active 口径），不是报参数缺失
 *   （task_1798504449100_56 · S8 参数歧义收尾：「缺省=列表」语义）。
 *
 * ★ 修前行为（对照）：空参调用撞 handler 的 `requireString(args, 'task_id')` ⇒
 *   `invalid_arguments`（「参数 task_id 缺失」）—— 与「缺省=列表」的对外语义不符。
 *
 * 夹具：真 SQLite（生产同款适配器）+ 真 bootStratixService + 真 storage + 真 MCP host
 *   与真工具 handler（不 mock 工具层）—— 与 task-list-status-same-source.test.ts 同一条链。
 *
 * 禁止事项：不调真 CLI、不碰运行实例、不 mock 数据库 / boot / storage。
 */

import * as fs from 'fs';
import * as path from 'path';

import { ensureGameSaveTables, type SqliteDatabaseLike } from '../../../../app/services/persistence/game-save-dao';
import { createInMemoryInstanceRegistry } from '../../../../app/services/persistence/instance-loader';
import {
  ensureCharacterTasksTable,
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
import { createServiceStorage } from '../../../service/storage';

import { taskResultTool, taskStatusTool } from '../task';

const T0 = Date.now();
const SYSTEM_TMP_ROOT = '/tmp';
const noopLogger = (): void => { /* 测试里不往控制台喷 */ };

function taskRow(patch: Partial<PersistedTaskRecord> & { id: string }): PersistedTaskRecord {
  return {
    characterId: 'pool:unclaimed',
    prompt: 'S8 缺省分支的拉取式在办行',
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

describe('status / result 空参缺省分支（缺省=列表）', () => {
  let root: string;
  let storage: Awaited<ReturnType<typeof createServiceStorage>>;

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-task-default-branch-'));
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
      ]),
    });
  }

  function hostOf(store: CoreStore): McpHost {
    return createCoreMcpHost({
      store,
      taskResults: createNodeTaskResultService({ db: dbHandle(), dataDir: root, store }),
    });
  }

  /** 事故前形状的库行：拉取式排队单（本端点的那本副本）。 */
  function upsertLocal(id: string): void {
    upsertTask(
      dbHandle(),
      taskRow({
        id,
        characterId: 'pool:unclaimed',
        status: 'queued',
        source: 'pull',
        driver: 'external:xunji',
        instanceId: DEFAULT_INSTANCE_ID,
        pipeline: { stage: 'queued', attempts: 0 },
      }),
    );
  }

  test('stratix_task_status 空参 ⇒ 返回列表（default_view=active + tasks[]），不再报参数缺失', async () => {
    upsertLocal('task_default_status_a');

    const store = createStore();
    const booted = boot(store);
    try {
      const host = hostOf(store);
      const envelope = await callTool(taskStatusTool as never, {}, host);
      expect(envelope.ok).toBe(true);
      const data = envelope.data as {
        default_view: string;
        tasks: Array<{ task_id: string; status: string; failureCode: string | null }>;
        next_cursor: string | null;
        poll: { tool: string; args: Record<string, unknown> };
        hint: string;
      };
      expect(data.default_view).toBe('active');
      expect(data.tasks.map((item) => item.task_id)).toContain('task_default_status_a');
      expect(data.tasks[0]).toMatchObject({ status: 'queued', failureCode: null });
      expect(data.next_cursor).toBeNull();
      expect(data.poll).toEqual({
        tool: 'stratix_task_status',
        args: { task_id: 'task_default_status_a' },
      });
      expect(data.hint).toContain('列出状态信封');
    } finally {
      booted.stop();
    }
  });

  test('stratix_task_result 空参 ⇒ 返回结果信封列表，不再报参数缺失', async () => {
    upsertLocal('task_default_result_b');

    const store = createStore();
    const booted = boot(store);
    try {
      const host = hostOf(store);
      const envelope = await callTool(taskResultTool as never, {}, host);
      expect(envelope.ok).toBe(true);
      const data = envelope.data as {
        default_view: string;
        tasks: Array<{ taskId: string; status: string }>;
        next_cursor: string | null;
        poll: { tool: string };
        hint: string;
      };
      expect(data.default_view).toBe('active');
      expect(data.tasks.map((item) => item.taskId)).toContain('task_default_result_b');
      expect(data.next_cursor).toBeNull();
      expect(data.poll.tool).toBe('stratix_task_result');
      expect(data.hint).toContain('列出结果信封');
    } finally {
      booted.stop();
    }
  });

  test('带 task_id 的单条读法不回归：status 查得到、result 读得到；task_not_found 照旧', async () => {
    upsertLocal('task_default_single_c');

    const store = createStore();
    const booted = boot(store);
    try {
      const host = hostOf(store);
      const status = await callTool(taskStatusTool as never, { task_id: 'task_default_single_c' }, host);
      expect(status).toMatchObject({
        ok: true,
        // 本测试没有挂收编口：这条 queued 在办行是**库兜底**读到的（from_store=false），语义不变。
        data: { task_id: 'task_default_single_c', status: 'queued', from_store: false },
      });
      const result = await callTool(taskResultTool as never, { task_id: 'task_default_single_c' }, host);
      expect(result).toMatchObject({ ok: true, data: { taskId: 'task_default_single_c' } });

      const missing = await callTool(taskStatusTool as never, { task_id: 'task_ghost' }, host);
      expect(missing).toMatchObject({ ok: false, error: { code: 'task_not_found' } });
    } finally {
      booted.stop();
    }
  });

  test('schema 门：两件工具 required 仍为空（空参进得了门）、task_id 带 minLength=1（显式空串仍拒）', () => {
    expect(taskStatusTool.inputSchema.required).toEqual([]);
    expect(taskResultTool.inputSchema.required).toEqual([]);
    const statusTaskId = taskStatusTool.inputSchema.properties?.task_id as
      | { minLength?: number }
      | undefined;
    const resultTaskId = taskResultTool.inputSchema.properties?.task_id as
      | { minLength?: number }
      | undefined;
    expect(statusTaskId?.minLength).toBe(1);
    expect(resultTaskId?.minLength).toBe(1);
  });
});
