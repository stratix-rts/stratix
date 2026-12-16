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
