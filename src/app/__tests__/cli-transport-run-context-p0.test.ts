/**
 * 守卫测试（task_1797448002479_1 · Agent 兼容 P0-4）：transport 上层的
 * **runId / seq / accepted receipt / 错误 phase** 四样事实。
 *
 * 依据：docs/AGENT-COMPAT.md §8 P0 第 4 条（§7.3 receipt / §7.4 事件信封 / §7.6 相位词表）。
 *
 * 口径钉点（实现合同）：
 *   1. run 上下文是 **opt-in**：调用方经 `SpawnOptions.runId` 注入非空 id ⇒ 流首多一条
 *      `accepted` 受理事件、出流事件统一盖 `runId` + `seq`（严格从 1 递增）、失败 error 带
 *      `phase`；**不注入 ⇒ 流形状与旧合同逐字节一致**（增强缺席 = 零行为变更，
 *      与 `workspace` / `onIdleCheck` 同一条先例）——第①例钉的就是「缺席零影响」。
 *   2. 受理 ≠ 完成：`accepted` 只表示「进程已拉起、本轮受理」，`done` / `error` 才是 settle
 *      （AGENT-COMPAT §7.3）——accepted 与 done 在同一条成功流里并存（第②例钉住）。
 *   3. prepare / 工厂拉起失败 ⇒ 进程没拉起，**没有受理** ⇒ 无 accepted，直接 error
 *      （第④⑤例钉住）。
 *   4. 相位词表（§7.6 传输层子集）：prepare=拉起前准备失败 / launch=进程工厂失败 /
 *      running=运行途中判死（abort 杀树）/ settling=退出码落地后的结算判死（非 0 退出）。
 *
 * 禁止事项：不放宽既有超时 / 输出预算 / 杀树语义；不动 adapter 解析合同与 fixtures；
 *   未启用 run 上下文时不许给既有事件加任何新键。
 */

import {
  createCliTransport,
  type CliAdapter,
  type ProcessFactory,
  type TransportAcceptedEvent,
  type TransportEvent,
  type TransportRunContext,
} from '../services/cli-transport';
import { collect, createFakeProcessFactory } from './helpers/fake-process';

/** 造一行让桩 adapter 出 message 的 stdout 行。 */
const msgLine = (text: string): string => JSON.stringify({ msg: text });

/** 内联桩 adapter：jsonl 模式，一行 `{"msg":"..."}` 翻一条 message（不认识任何真 CLI 的字段）。 */
function stubAdapter(overrides: Partial<CliAdapter> = {}): CliAdapter {
  return {
    kind: 'dsh',
    binary: 'stub-bin',
    outputMode: 'jsonl',
    buildArgs: (prompt) => [prompt],
    parseLine: (line) => {
      try {
        const parsed: unknown = JSON.parse(line);
        const text =
          typeof parsed === 'object' && parsed !== null && 'msg' in parsed
            ? String((parsed as { msg: unknown }).msg)
            : null;
        return text === null ? [] : [{ type: 'message', text }];
      } catch {
        return [];
      }
    },
    ...overrides,
  };
}

describe('P0-4 守卫：runId / seq / accepted receipt / 错误 phase（task_1797448002479_1）', () => {
  test('① 未注入 runId ⇒ 流形状与旧合同一致：无 accepted、无 runId/seq/phase 键（增强缺席=零行为变更）', async () => {
    const fake = createFakeProcessFactory({ stdout: [msgLine('m1')] });
    const transport = createCliTransport(stubAdapter(), { factory: fake.factory });

    const events = await collect(transport.spawn('hi'));

    expect(events.map((event) => event.type)).toEqual(['message', 'done']);
    for (const event of events) {
      expect('runId' in event).toBe(false);
      expect('seq' in event).toBe(false);
      expect('phase' in event).toBe(false);
    }
  });

  test('② 注入 runId ⇒ 流首 accepted，receipt={status,runId,kind,binary,startedAt}；受理≠完成（done 同流并存）', async () => {
    const fake = createFakeProcessFactory({ stdout: [msgLine('m1')] });
    const transport = createCliTransport(stubAdapter(), { factory: fake.factory });

    const events = await collect(transport.spawn('hi', { runId: 'run-t1' }));

    expect(events[0].type).toBe('accepted');
    const accepted = events[0] as TransportAcceptedEvent;
    // 受理回执五件套：status 恒 'accepted'（受理 ≠ 完成），runId 与注入一致，kind/binary 来自 adapter。
    expect(accepted.receipt).toEqual({
      status: 'accepted',
      runId: 'run-t1',
      kind: 'dsh',
      binary: 'stub-bin',
      startedAt: expect.any(Number),
    });
    // 受理 ≠ 完成：本轮正常 settle，done 仍是流尾（拿到 accepted 不许当成执行完成）。
    expect(events[events.length - 1]).toMatchObject({ type: 'done', exitCode: 0 });
  });

  test('③ runId 贯穿：全事件同 runId；seq 严格 1..N 递增（accepted 是第 1 条，无重复无乱序）', async () => {
    const fake = createFakeProcessFactory({ stdout: [msgLine('m1'), msgLine('m2')] });
    const transport = createCliTransport(stubAdapter(), { factory: fake.factory });

    const events = await collect(transport.spawn('hi', { runId: 'run-t2' }));

    expect(events.map((event) => event.type)).toEqual(['accepted', 'message', 'message', 'done']);
    const seqs = events.map((event) => (event as TransportRunContext).seq);
    expect(seqs).toEqual([1, 2, 3, 4]);
    for (const event of events) {
      expect((event as TransportRunContext).runId).toBe('run-t2');
    }
  });

  test('④ adapter.prepare 抛错 ⇒ phase=prepare；进程没拉起 ⇒ 无 accepted（受理无从谈起）', async () => {
    const fake = createFakeProcessFactory({});
    const transport = createCliTransport(
      stubAdapter({
        prepare: async () => {
          throw new Error('端口被占');
        },
      }),
      { factory: fake.factory }
    );

    const events = await collect(transport.spawn('hi', { runId: 'run-t3' }));

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'error',
      code: 'spawn_failed',
      phase: 'prepare',
      runId: 'run-t3',
    });
    expect('receipt' in events[0]).toBe(false);
  });

  test('⑤ 进程工厂抛错 ⇒ phase=launch，同样无 accepted', async () => {
    const throwing: ProcessFactory = () => {
      throw new Error('spawn stub-bin ENOENT');
    };
    const transport = createCliTransport(stubAdapter(), { factory: throwing });

    const events = await collect(transport.spawn('hi', { runId: 'run-t4' }));

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'error',
      code: 'spawn_failed',
      phase: 'launch',
      runId: 'run-t4',
    });
  });

  test('⑥ 非 0 退出 ⇒ phase=settling（结算判死）；终局 error 也带 runId/seq', async () => {
    const fake = createFakeProcessFactory({ stdout: [], stderr: ['boom'], exitCode: 1 });
    const transport = createCliTransport(stubAdapter(), { factory: fake.factory });

    const events = await collect(transport.spawn('hi', { runId: 'run-t5' }));

    // accepted（受理了）→ 终局 error（结算判死）；不补 done。
    expect(events.map((event) => event.type)).toEqual(['accepted', 'error']);
    expect(events[1]).toMatchObject({
      type: 'error',
      code: 'nonzero_exit',
      phase: 'settling',
      runId: 'run-t5',
    });
    expect((events[1] as TransportRunContext).seq).toBe(2);
    expect(events.some((event) => event.type === 'done')).toBe(false);
  });

  test('⑦ abort 杀树 ⇒ phase=running（运行途中判死）；accepted 已出（进程拉起过）', async () => {
    const fake = createFakeProcessFactory({ autoClose: false });
    const transport = createCliTransport(stubAdapter(), { factory: fake.factory });
    const controller = new AbortController();

    // 时序：先把泵订阅起来（idle watchdog 在首个 next() 时才挂 abort 监听器），
    //   再 abort —— 确保监听器在场，事件能出得来。
    const iterator = transport.spawn('hi', { runId: 'run-t6', signal: controller.signal })[Symbol.asyncIterator]();
    const first = await iterator.next();
    expect(first.done ?? false).toBe(false);
    expect((first.value as TransportEvent).type).toBe('accepted');

    const pending = iterator.next();
    controller.abort();
    const failureResult = await pending;

    expect(failureResult.done ?? false).toBe(false);
    const failure = failureResult.value as Extract<TransportEvent, { type: 'error' }>;
    expect(failure).toMatchObject({ type: 'error', code: 'aborted', phase: 'running', runId: 'run-t6' });
    expect((failure as TransportRunContext).seq).toBe(2);
    await iterator.return?.();
  });
});

// ============================================================================
// S4 生产接线（@since task_1797896411455_20）：派单侧生成 runId + 任务面回执
// ============================================================================
//
// 上面①②③钉的是**传输层**的合同；这里钉的是**生产接线**：
//   ⑧ 派单侧（task-service）生成 runId 并注入 `SpawnOptions.runId` ⇒ 本轮事件带 runId + seq；
//      任务面回执（进程内 + 落库快照）拿到该轮 runId 与 seq 跨度。
//   ⑨ 受理 ≠ 完成在**回执面**可辨：只受理没完成的一轮回执 state='accepted'（不是 'done'）。
//   ⑩ 幂等键 → runId 可回查（AGENT-COMPAT §7.6「受理结果未知时查原 run」）：进程内读口 +
//      落库读口（DAO）两处都能指回那一轮。
//   ⑪ 零回退：不带 run 回执的快照落库 ⇒ **连表都不建**（老库结构逐字不变）。

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { resetBus } from '../../core/bus';
import { createStore, type CoreStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import type { AgentKind, CharacterTask, CharacterView, DetectedAgent } from '../../core/types';
import { Database } from '@/stratix-database/sqlite-adapter';

import type { SpawnOptions } from '../services/cli-transport/transport';
import {
  createTaskService,
  type TaskPersistRecord,
  type TaskRunReceipt,
  type TaskTransportFactory,
} from '../services/task-service';
import {
  ensureCharacterTasksTable,
  loadRunReceiptByIdempotencyKey,
  loadRunReceiptByTaskId,
  upsertTask,
  type PersistedTaskRecord,
} from '../services/persistence/task-record-dao';

const CHEN: CharacterView = {
  id: 'ch-chen',
  name: '沉舟',
  persona: '测试用角色。',
  level: 1,
  experience: 0,
  agentKind: 'claude-code',
  model: null,
  skinId: null,
  externalSessionId: null,
};

const DETECTED: DetectedAgent = {
  kind: 'claude-code',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '2.1.0',
  path: '/usr/local/bin/claude',
};

/**
 * 打桩 transport：**照传输层真实口径**回放 run 上下文 ——
 *   注入了 runId ⇒ 流首 accepted + 每条事件盖 runId + seq（严格从 1）；
 *   没注入 ⇒ 旧形状（无 runId / seq / accepted）。
 */
function stubTransport(
  options: SpawnOptions | undefined,
  settle: 'done' | 'accepted-only',
): AsyncGenerator<TransportEvent> {
  const runId = options?.runId;
  if (runId === undefined || runId === '') {
    return (async function* legacy(): AsyncGenerator<TransportEvent> {
      yield { type: 'message', text: 'ok' };
      yield { type: 'done', exitCode: 0, text: 'ok', sessionId: null };
    })();
  }
  return (async function* withRunContext(): AsyncGenerator<TransportEvent> {
    yield {
      type: 'accepted',
      receipt: { status: 'accepted', runId, kind: 'claude-code', binary: 'claude', startedAt: Date.now() },
      runId,
      seq: 1,
    };
    yield { type: 'message', text: 'ok', runId, seq: 2 };
    if (settle === 'done') {
      yield { type: 'done', exitCode: 0, text: 'ok', sessionId: null, runId, seq: 3 };
    }
  })();
}

interface Harness {
  readonly service: ReturnType<typeof createTaskService>;
  readonly manager: ReturnType<typeof createTaskManager>;
  readonly store: CoreStore;
  readonly spawnOptions: SpawnOptions[];
  readonly persisted: TaskPersistRecord[];
  start(): void;
  seed(prompt: string, idempotencyKey?: string): CharacterTask;
  statusOf(taskId: string): CharacterTask['status'] | undefined;
}

const harnessStops: Array<() => void> = [];

function makeHarness(settle: 'done' | 'accepted-only'): Harness {
  resetBus();
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [CHEN],
    detectedAgents: [DETECTED],
    units: [],
  }));
  const manager = createTaskManager({ store, now: () => 0 });
  const spawnOptions: SpawnOptions[] = [];
  const persisted: TaskPersistRecord[] = [];
  const factory: TaskTransportFactory = (kind: AgentKind) => ({
    spawn: (prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> => {
      spawnOptions.push(options ?? {});
      const run = stubTransport(options, settle);
      return { [Symbol.asyncIterator]: () => run };
    },
  });
  const service = createTaskService({
    getState: () => store.getState(),
    createTransport: factory,
    taskManager: manager,
    persistTask: (record) => {
      persisted.push(record);
    },
    logger: () => { /* 测试不收日志 */ },
  });
  return {
    service,
    manager,
    store,
    spawnOptions,
    persisted,
    start: () => {
      harnessStops.push(service.start());
    },
    seed: (prompt: string, idempotencyKey?: string) => {
      const task = manager.assignTask(
        idempotencyKey === undefined ? { characterId: CHEN.id, prompt } : { characterId: CHEN.id, prompt, idempotencyKey },
      );
      if (!task) throw new Error(`派发失败：${prompt}`);
      return task;
    },
    statusOf: (taskId) => store.getState().tasks?.find((task) => task.id === taskId)?.status,
  };
}

/** 让微任务跑几拍（执行环是 fire-and-forget 的异步链路）。 */
async function flush(times = 40): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

/** 等条件成立（带超时 —— 条件不成立时给一句人话，不挂死）。 */
async function waitFor(predicate: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error(`等待超时：${label}`);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

describe('S4 生产接线：派单侧 runId + 任务面回执（task_1797896411455_20）', () => {
  afterEach(() => {
    harnessStops.splice(0).forEach((stop) => stop());
    resetBus();
  });

  test('⑧ 派单侧生成 runId 并注入 SpawnOptions.runId；回执带该轮 runId 与 seq 跨度', async () => {
    const h = makeHarness('done');
    h.start();

    const task = h.seed('跑一轮');
    await waitFor(() => h.statusOf(task.id) === 'completed', '任务收尾');

    // 派单装配处确实注入了 runId（非空串）。
    expect(h.spawnOptions).toHaveLength(1);
    const injected = h.spawnOptions[0]?.runId;
    expect(typeof injected).toBe('string');
    expect((injected ?? '').length).toBeGreaterThan(0);

    // 任务面回执：拿到**那一轮**的 runId + seq 跨度（accepted=1 / message=2 / done=3）。
    const receipt = h.service.runReceipt?.(task.id) as TaskRunReceipt;
    expect(receipt).not.toBeNull();
    expect(receipt.runId).toBe(injected);
    expect(receipt.firstRunId).toBe(injected);
    expect(receipt.state).toBe('done');
    expect(receipt.seqMax).toBe(3);
    expect(receipt.eventCount).toBe(3);
    expect(receipt.acceptedAt).toEqual(expect.any(Number));

    // 落库快照上也带着同一份回执（受理那一刻就落 ⇒ 任务在跑时也能查原 run）。
    const withReceipt = h.persisted.filter((record) => record.runReceipt !== undefined);
    expect(withReceipt.length).toBeGreaterThan(0);
    expect(withReceipt[withReceipt.length - 1]?.runReceipt?.runId).toBe(injected);
  });

  test('⑨ 受理 ≠ 完成：只受理没完成的一轮，回执 state=accepted（**不是** done）', async () => {
    const h = makeHarness('accepted-only');
    h.start();

    const task = h.seed('只受理');
    // 流自然结束却没有 done ⇒ 任务既有失败收尾（不是完成）。
    await waitFor(() => h.statusOf(task.id) === 'failed', '任务失败收尾');

    const receipt = h.service.runReceipt?.(task.id) as TaskRunReceipt;
    expect(receipt).not.toBeNull();
    expect(receipt.state).toBe('accepted');
    expect(receipt.state).not.toBe('done');
    // 受理事件到了（seq 1）、完成事件没来 ⇒ seq 跨度停在 2。
    expect(receipt.seqMax).toBe(2);
  });

  test('⑩ 幂等键 → runId 可回查（进程内读口 + 落库读口）：受理结果未知时查原 run', async () => {
    const h = makeHarness('done');
    h.start();

    const key = 'idem-s4-1';
    const task = h.seed('幂等派单', key);
    await waitFor(() => h.statusOf(task.id) === 'completed', '任务收尾');

    const injected = h.spawnOptions[0]?.runId ?? '';

    // 进程内读口：按幂等键能指回那一轮（原 run = firstRunId）。
    const byKey = h.service.runReceiptByIdempotencyKey?.(key) as TaskRunReceipt;
    expect(byKey).not.toBeNull();
    expect(byKey.firstRunId).toBe(injected);
    expect(byKey.idempotencyKey).toBe(key);

    // 落库读口：同一口径（跨重启可查）—— 用真实 sql.js 适配器落一遍再读。
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-run-receipt-'));
    const db = new Database(path.join(dir, 'receipt.sqlite'));
    try {
      await db.initialize();
      ensureCharacterTasksTable(db);
      const record: PersistedTaskRecord = {
        id: task.id,
        characterId: CHEN.id,
        prompt: '幂等派单',
        status: 'completed',
        output: 'ok',
        createdAt: 1,
        startedAt: 2,
        endedAt: 3,
        idempotencyKey: key,
        runReceipt: byKey,
      };
      upsertTask(db, record);

      const loaded = loadRunReceiptByIdempotencyKey(db, key);
      expect(loaded).not.toBeNull();
      expect(loaded?.runId).toBe(injected);
      expect(loaded?.firstRunId).toBe(injected);
      expect(loaded?.state).toBe('done');
      expect(loaded?.seqMax).toBe(3);
      expect(loaded?.taskId).toBe(task.id);
      // 按任务 id 也读得到同一行。
      expect(loadRunReceiptByTaskId(db, task.id)?.runId).toBe(injected);
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('⑪ 零回退：不带 run 回执的快照落库 ⇒ 连回执表都不建（老库结构逐字不变）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-run-receipt-zero-'));
    const db = new Database(path.join(dir, 'zero.sqlite'));
    try {
      await db.initialize();
      ensureCharacterTasksTable(db);
      const record: PersistedTaskRecord = {
        id: 'task_legacy',
        characterId: CHEN.id,
        prompt: '没有 run 上下文的老快照',
        status: 'completed',
        output: 'ok',
        createdAt: 1,
        startedAt: 2,
        endedAt: 3,
      };
      upsertTask(db, record);

      expect(
        db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'task_run_receipts'")
          .all(),
      ).toEqual([]);
      // 读口在表不存在时如实回 null（不抛）。
      expect(loadRunReceiptByIdempotencyKey(db, 'idem-none')).toBeNull();
      expect(loadRunReceiptByTaskId(db, 'task_legacy')).toBeNull();
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
