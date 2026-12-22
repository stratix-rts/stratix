/**
 * 文件职责：run 回执的**读面接线**守卫（@since task_1797970004686_6 · Agent 兼容 S4 读面接线）。
 *
 * 本文件钉住四件事：
 *   ① 进程内腿 —— 宿主挂的 `runReceipt` / `runReceiptByIdempotencyKey` 读口（app 层
 *      TaskService 的进程内台账）⇒ 幂等命中回放与查单都带回那一轮的受理事实
 *      （runId / 首次 runId / 受理-完成两态 / seq 跨度）；
 *   ② 跨重启腿 —— 进程重启后进程内台账空了，只剩持久层的 `task_run_receipts` 表：
 *      命中幂等键**仍能带回原 run**（AGENT-COMPAT §7.6「受理结果未知时查原 run，
 *      不能新建一单碰运气」）；
 *   ③ 优先级 —— 进程内那份**新于**库里那份时，以进程内为准（受理那一刻就落库，
 *      库里的行可能停在受理那一刻）；
 *   ④ 零回退 —— 没有回执的任务，回执面 / 事件形状**逐字节不变**（连 `run_receipt`
 *      这个键都不出现）。
 *
 * 夹具：真 SQLite（生产同款适配器）+ 真 core store + 真 MCP host + 真工具 handler
 *   —— 验的就是「真库真工具」这条链。
 * 禁止事项：不 mock 数据库 / 不 mock 工具层；不新增 MCP 工具（注册表件数守恒）。
 */

import * as fs from 'fs';
import * as path from 'path';

import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { SqliteDatabaseLike } from '../../../app/services/persistence/game-save-dao';
import {
  ensureCharacterTasksTable,
  upsertTask,
  upsertTaskRunReceipt,
  type PersistedTaskRecord,
  type PersistedTaskRunReceipt,
} from '../../../app/services/persistence/task-record-dao';
import type { TaskResultService } from '../../../app/services/task-result';
import { destroyDatabase, getDatabase } from '../../../stratix-database';

import { createCoreMcpHost, type CoreMcpHostOptions } from '../context';
import { taskAssignTool, taskStatusTool } from '../tools/task';
import type { McpHost } from '../types';
import { createServiceStorage } from '../../service/storage';

const T0 = 1_700_000_000_000;
const SYSTEM_TMP_ROOT = '/tmp';
const noopLogger = (): void => { /* 测试里不往控制台喷 */ };

/** run 回执的对外投影形状（工具层那一段的键名口径）。 */
interface RunReceiptView {
  run_id: string;
  first_run_id: string;
  state: string;
  kind: string;
  seq_max: number;
  event_count: number;
  accepted_at?: number;
  settled_at?: number;
  updated_at: number;
}

interface AssignData {
  task_id: string;
  idempotent_replay: boolean;
  run_receipt?: RunReceiptView;
  [key: string]: unknown;
}

interface StatusData {
  task_id: string;
  from_store: boolean;
  run_receipt?: RunReceiptView;
  [key: string]: unknown;
}

/** 一条「已受理」（本轮在跑）的回执 —— accepted ≠ done 的口径钉子。 */
const ACCEPTED_RECEIPT: PersistedTaskRunReceipt = {
  taskId: 'task_run_accepted',
  runId: 'run_now_accepted',
  firstRunId: 'run_first_accepted',
  idempotencyKey: 'req-run-accepted',
  kind: 'kimi',
  state: 'accepted',
  seqMax: 7,
  eventCount: 3,
  acceptedAt: T0 + 100,
  updatedAt: T0 + 200,
};

/** 一条「已完成」的回执 —— done 态带收尾时刻。 */
const DONE_RECEIPT: PersistedTaskRunReceipt = {
  taskId: 'task_run_done',
  runId: 'run_now_done',
  firstRunId: 'run_first_done',
  idempotencyKey: 'req-run-done',
  kind: 'kimi',
  state: 'done',
  seqMax: 42,
  eventCount: 17,
  acceptedAt: T0 + 100,
  settledAt: T0 + 900,
  updatedAt: T0 + 900,
};

function makeStore(): CoreStore {
  return createStore({
    characters: [
      { id: 'ch_kimi', name: 'Kimi', persona: '你是 Kimi', level: 7, experience: 120, agentKind: 'kimi' },
    ],
    detectedAgents: [
      {
        kind: 'kimi',
        tier: 'T1',
        installed: true,
        status: 'installed',
        version: '1.0.0',
        path: '/usr/local/bin/kimi',
      },
    ],
    units: [],
    tasks: [],
    missions: [],
  });
}

/** 任务账本行（真库那条）—— 重启前的现场。 */
function taskRow(patch: Partial<PersistedTaskRecord> & { id: string }): PersistedTaskRecord {
  return {
    characterId: 'ch_kimi',
    prompt: '# 回执守卫\n\n查一下这一轮',
    status: 'running',
    output: '',
    createdAt: T0,
    startedAt: T0 + 1,
    endedAt: null,
    ...patch,
  };
}

/**
 * 任务结果读口替身 —— 只需要「宿主有账本通路」这个事实（回执行读口与持久读口同一条闸）。
 */
const taskResults = {
  get: async () => null,
  list: async () => ({ tasks: [], nextCursor: null }),
  wait: async () => null,
} as unknown as TaskResultService;

async function callAssign(host: McpHost, args: Record<string, unknown>): Promise<AssignData> {
  // 缺省合同与既有 task.test.ts 同款（workspace / allowedPaths / verificationCommands）。
  const result = await taskAssignTool.handler({
    workspace: {}, allowedPaths: ['src'], verificationCommands: ['npm test'], ...args,
  }, host);
  const envelope = result.structuredContent as { ok: boolean; data: AssignData };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

async function callStatus(host: McpHost, args: Record<string, unknown>): Promise<StatusData> {
  const result = await taskStatusTool.handler(args, host);
  const envelope = result.structuredContent as { ok: boolean; data: StatusData };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

describe('run 回执读面接线（@since task_1797970004686_6 · S4 读面）', () => {
  let root: string;
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-run-receipt-wiring-'));
    // 真库：回执表与任务账本同库（tasks.sqlite）—— 生产同款适配器，不 mock。
    await createServiceStorage({ dataDir: root, logger: noopLogger });
    ensureCharacterTasksTable(getDatabase().getDatabase());
  });

  afterAll(() => {
    destroyDatabase();
    fs.rmSync(root, { recursive: true, force: true });
  });

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
  });

  afterEach(() => {
    stopRuntime();
  });

  const dbHandle = (): SqliteDatabaseLike =>
    getDatabase().getDatabase() as unknown as SqliteDatabaseLike;

  const makeHost = (overrides: Partial<CoreMcpHostOptions> = {}): McpHost =>
    createCoreMcpHost({ store, dispatch: emitCommand, taskResults, ...overrides });

  it('进程内腿：幂等命中回放带回那一轮的受理事实（runId / 首次 runId / 两态 / seq 跨度）', async () => {
    // 库里的任务行（重启前派的单）；**不**落回执行 ⇒ 回执只能来自进程内那份台账。
    upsertTask(dbHandle(), taskRow({
      id: ACCEPTED_RECEIPT.taskId,
      idempotencyKey: ACCEPTED_RECEIPT.idempotencyKey,
    }));
    const host = {
      ...makeHost(),
      runReceiptByIdempotencyKey: (key: string) =>
        key === ACCEPTED_RECEIPT.idempotencyKey ? ACCEPTED_RECEIPT : null,
    } as McpHost;

    const data = await callAssign(host, {
      character: 'ch_kimi',
      prompt: '幂等重放：查原 run',
      idempotencyKey: ACCEPTED_RECEIPT.idempotencyKey,
    });

    expect(data.idempotent_replay).toBe(true);
    expect(data.task_id).toBe(ACCEPTED_RECEIPT.taskId);
    expect(data.run_receipt).toEqual({
      run_id: 'run_now_accepted',
      first_run_id: 'run_first_accepted',
      state: 'accepted',
      kind: 'kimi',
      seq_max: 7,
      event_count: 3,
      accepted_at: T0 + 100,
      updated_at: T0 + 200,
    });
  });

  it('跨重启腿：进程重启后命中幂等键仍能带回原 run（done 态 + 收尾时刻）', async () => {
    // 夹具 = 重启后的现场：任务行与回执行都在库里，进程内那份台账**空**（宿主不挂读口）。
    upsertTask(dbHandle(), taskRow({
      id: DONE_RECEIPT.taskId,
      idempotencyKey: DONE_RECEIPT.idempotencyKey,
      status: 'completed',
      endedAt: T0 + 900,
    }));
    upsertTaskRunReceipt(dbHandle(), DONE_RECEIPT);
    const host = makeHost();

    const data = await callAssign(host, {
      character: 'ch_kimi',
      prompt: '重启后幂等重放：查原 run',
      idempotencyKey: DONE_RECEIPT.idempotencyKey,
    });

    expect(data.idempotent_replay).toBe(true);
    expect(data.run_receipt).toEqual({
      run_id: 'run_now_done',
      first_run_id: 'run_first_done',
      state: 'done',
      kind: 'kimi',
      seq_max: 42,
      event_count: 17,
      accepted_at: T0 + 100,
      settled_at: T0 + 900,
      updated_at: T0 + 900,
    });
  });

  it('跨重启腿：查单面从库里带回回执（restart 之后仍查得到那一轮）', async () => {
    upsertTask(dbHandle(), taskRow({
      id: DONE_RECEIPT.taskId,
      idempotencyKey: DONE_RECEIPT.idempotencyKey,
      status: 'completed',
      endedAt: T0 + 900,
    }));
    upsertTaskRunReceipt(dbHandle(), DONE_RECEIPT);
    const host = makeHost();

    const data = await callStatus(host, { task_id: DONE_RECEIPT.taskId });

    expect(data.from_store).toBe(false);
    expect(data.run_receipt).toEqual({
      run_id: 'run_now_done',
      first_run_id: 'run_first_done',
      state: 'done',
      kind: 'kimi',
      seq_max: 42,
      event_count: 17,
      accepted_at: T0 + 100,
      settled_at: T0 + 900,
      updated_at: T0 + 900,
    });
  });

  it('进程内腿优先：进程内那份比库里那份新时以进程内为准（受理态 vs 库里的完成态）', async () => {
    // 库里那条是**旧快照**（done）；进程内那份是**当下**（还在跑 ⇒ accepted）。
    upsertTask(dbHandle(), taskRow({
      id: DONE_RECEIPT.taskId,
      idempotencyKey: DONE_RECEIPT.idempotencyKey,
    }));
    upsertTaskRunReceipt(dbHandle(), DONE_RECEIPT);
    const host = {
      ...makeHost(),
      runReceipt: (taskId: string) => (taskId === DONE_RECEIPT.taskId ? ACCEPTED_RECEIPT : null),
    } as McpHost;

    const data = await callStatus(host, { task_id: DONE_RECEIPT.taskId });

    expect(data.run_receipt?.state).toBe('accepted');
    expect(data.run_receipt?.run_id).toBe('run_now_accepted');
  });

  it('零回退：没有回执的任务，幂等重放的回执形状逐字节不变（连键都不出现）', async () => {
    upsertTask(dbHandle(), taskRow({
      id: 'task_run_none',
      idempotencyKey: 'req-run-none',
    }));
    const host = makeHost();

    const data = await callAssign(host, {
      character: 'ch_kimi',
      prompt: '没跑过 run 的单',
      idempotencyKey: 'req-run-none',
    });

    expect(data.idempotent_replay).toBe(true);
    expect(Object.keys(data)).not.toContain('run_receipt');
    expect(JSON.stringify(data)).not.toContain('run_receipt');
  });

  it('零回退：首派（还没跑 run）的受理回执不带回执段', async () => {
    const host = makeHost();

    const data = await callAssign(host, {
      character: 'ch_kimi',
      prompt: '首派一条',
      workspace: { base_ref: 'HEAD' },
      allowedPaths: ['src/app'],
      forbiddenPaths: [],
      verificationCommands: ['npm test'],
      baselinePreflight: 'off',
    });

    expect(data.idempotent_replay).toBe(false);
    expect(Object.keys(data)).not.toContain('run_receipt');
  });

  it('零回退：查单面没有回执时，详情形状逐字节不变（连键都不出现）', async () => {
    upsertTask(dbHandle(), taskRow({ id: 'task_run_none_status' }));
    const host = makeHost();

    const data = await callStatus(host, { task_id: 'task_run_none_status' });

    expect(Object.keys(data)).not.toContain('run_receipt');
    expect(JSON.stringify(data)).not.toContain('run_receipt');
  });
});