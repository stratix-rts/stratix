/**
 * 文件职责：**openclaw 执行体输出事件断流修复**的三根钉子
 *   （task_1798397883456_16 · 落点经合同 partial 裁决：`src/__tests__/`）。
 *
 * ============ 断流根因（修复前）============
 *   openclaw 是缓冲通道（adapter `outputMode: 'json'` ⇒ runtime 非 jsonl 模式整段收 stdout、
 *   进程退出后才解析）⇒ Stratix 侧的 run 事件流**整轮恒静默**（只有流首 accepted）；
 *   失联探测（probe-dispatch）判据链的①级 activityFeed 生产上建了但没人喂 mark、
 *   ②级 task_run 会话 lastEventAt 只被 Stratix 自己的埋点推进 ⇒ 恒走③ startedAt 基线
 *   ⇒ 一直在干活的 worker 被 idle_timeout 误杀（task_1798397072645_9：写了 628 行 WIP
 *   仍被 658s idle_timeout 判死）。
 *
 * ============ 修复形状（三根钉各钉一环）============
 *   ① 缓冲通道的事件在受理后真的会上报（钉 accepted(seq=1) → message(seq=2)，
 *      证明「整轮零事件」不是通道天性，事件面真实存在）；
 *   ② probe 判据链吃①级台账：feed 有新鲜 mark ⇒ 不出 timeout；mark 停滞、时钟过阈 ⇒
 *      deliver 收到 timeout（失联不再静默误杀，也不再漏报真失联）；
 *   ③ ①级台账的信号源 = 独占会话回执的旁路观测包装层（wrapTransportWithLaunchSessionWatch）：
 *      经 `SpawnOptions.onLaunchSessionId` 回执拿到「生效的独占会话 id」（唯一不越域的信号源，
 *      task_1798275970352_96 先例），合成 (taskId, sessionId, startedAt) 上报；上游钩子照常转发。
 *
 * 禁止事项：不真拉 openclaw（打桩 ProcessFactory）；不碰真状态库（读口注入 fake）。
 */

import { collect, createFakeProcessFactory } from '../app/__tests__/helpers/fake-process';
import { createOpenclawAdapter } from '../app/services/cli-transport/adapters/openclaw';
import { createCliTransport } from '../app/services/cli-transport/runtime';
import type { SpawnOptions, TransportEvent } from '../app/services/cli-transport/transport';
import {
  createLostContactProbe,
  createProbeActivityFeed,
} from '../stratix-gateway/service/probe-dispatch';
import {
  launchSessionRecordOf,
  launchSessionTaskIdOf,
  wrapTransportWithLaunchSessionWatch,
  type LaunchSessionRecord,
} from '../stratix-gateway/service/task-execution';

describe('openclaw 断流修复（task_1798397883456_16）', () => {
  // ==========================================================================
  // 钉①：受理后模拟输出到达 ⇒ run 事件流 seq 真的增长（缓冲通道不是天生零事件）
  // ==========================================================================
  it('钉①：缓冲通道受理后输出到达 ⇒ accepted(seq=1) 后跟上 message(seq=2)', async () => {
    // gateway 形状的 pretty JSON 信封（多行推入 —— 非 jsonl 模式整段收，退出后统一解析）。
    const envelope = JSON.stringify(
      {
        runId: 'run_nail_1',
        status: 'success',
        summary: '干完了',
        result: { payloads: [{ text: '第一段产出\n第二段产出' }] },
      },
      null,
      2,
    );
    // autoClose=false：进程先活着（受理已出、stdout 不关），模拟「受理后 worker 静默干活」。
    const fake = createFakeProcessFactory({ stdout: [], autoClose: false });
    const transport = createCliTransport(createOpenclawAdapter(), { factory: fake.factory });

    // 受理已经发生（accepted 已出），进程还在跑 —— 模拟「受理后 worker 静默干活」。
    const collected = collect(transport.spawn('干活', { runId: 'run_nail_1' }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    for (const line of envelope.split('\n')) fake.pushStdout(line);
    fake.close(0);
    const events = await collected;

    const accepted = events.find((event) => event.type === 'accepted');
    expect(accepted).toBeDefined();
    expect(accepted?.seq).toBe(1);
    const message = events.find((event) => event.type === 'message');
    expect(message).toBeDefined();
    // 关键断言：受理**之后**的输出真的变成了 seq 更大的事件 ——
    //   ①级/②级信号缺席时，这条 message 就是唯一能证明 worker 产出过的事实。
    expect(message?.seq).toBe(2);
    // 收尾 done 也带 seq（本轮共 3 条带序事件）—— 关键在「受理后事件序号在增长」。
    expect(events.filter((event) => event.seq !== undefined).map((event) => event.seq)).toEqual([1, 2, 3]);
  });

  // ==========================================================================
  // 钉②：事件停滞可检出 —— ①级台账（activityFeed）接通后的 timeout 判定形状
  // ==========================================================================
  it('钉②：feed 有新鲜 mark ⇒ 不出 timeout；mark 停滞过阈 ⇒ deliver 收到 timeout', async () => {
    const feed = createProbeActivityFeed();
    const delivered: Array<{ readonly type: string; readonly task_id: string }> = [];
    let clock = 1_000_000;
    const probe = createLostContactProbe({
      getState: () => ({
        tasks: [
          {
            id: 'task_marked',
            characterId: 'char_a',
            status: 'running',
            startedAt: clock - 10_000,
          },
        ],
      }),
      // 手动拍（sweepIntervalMs<=0 = 不起定时器；判定时刻全由注入时钟驱动）。
      sweepIntervalMs: 0,
      // ①级接通：判定吃的正是 boot 里接进 deps 的同一份台账读口。
      activityFeed: { read: () => feed.read() },
      deliver: (event) => delivered.push({ type: event.type, task_id: event.task_id }),
      now: () => clock,
    });

    // —— 第一拍：基线登记（不出事件）——
    clock += 10_000;
    await probe.sweep();
    // —— 第二拍：worker 产出 ⇒ 台账 mark（①级信号源接通后的真实形状）——
    feed.mark('task_marked', clock);
    clock += 30_000;
    await probe.sweep();
    // 新鲜 mark（30s 前的活动，阈 600s）⇒ 不判死：
    expect(delivered).toEqual([]);

    // —— mark 停滞：时钟推过阈（600s）再拍 ⇒ timeout 必到（失联不再静默）——
    clock += 600_000;
    await probe.sweep();
    expect(delivered).toEqual([{ type: 'timeout', task_id: 'task_marked' }]);
    probe.stop();
  });

  it('钉②-补：无 mark 时恒 startedAt 基线 ⇒ 到点必判（误杀形状，由①级信号救回）', async () => {
    const delivered: Array<{ readonly type: string; readonly task_id: string }> = [];
    let clock = 2_000_000;
    const startedAt = clock - 10_000;
    const probe = createLostContactProbe({
      getState: () => ({
        tasks: [{ id: 'task_bare', characterId: 'char_b', status: 'running', startedAt }],
      }),
      sweepIntervalMs: 0,
      deliver: (event) => delivered.push({ type: event.type, task_id: event.task_id }),
      now: () => clock,
      // 不给 activityFeed = 修复前的生产形状（①级整级悬空 ⇒ 恒走③ startedAt 基线）。
    });
    clock += 10_000;
    await probe.sweep(); // 首拍：基线登记
    clock += 600_000;
    await probe.sweep(); // startedAt 距今 610s ≥ 600s ⇒ 判死（哪怕 worker 一直在干活）
    expect(delivered).toEqual([{ type: 'timeout', task_id: 'task_bare' }]);
    probe.stop();
  });

  // ==========================================================================
  // 钉③：旁路观测包装层 —— 回执 ⇒ LaunchSessionRecord；上游钩子照常转发；无身份不记录
  // ==========================================================================
  describe('钉③：wrapTransportWithLaunchSessionWatch（独占会话回执旁路观测）', () => {
    const WORKSPACE = '/data/task-workspaces/task_1798397883456_16/worktree';

    /** fake 内层 transport：模拟 runtime 在 prepare 后回调 `options.onLaunchSessionId`。 */
    function fakeInnerTransport(receipts: Array<string | null>): {
      readonly spawn: (prompt: string, options?: SpawnOptions) => AsyncIterable<TransportEvent>;
    } {
      return {
        spawn: (_prompt, options) =>
          (async function* (): AsyncGenerator<TransportEvent> {
            // runtime 契约（transport.ts）：prepare 之后调用**一次**；null = 本轮确定无独占会话。
            options?.onLaunchSessionId?.(receipts.shift() ?? null);
            yield { type: 'message', text: '透传' };
          })(),
      };
    }

    it('回执 uuid ⇒ onLaunchSessionSignal 收到 {taskId, sessionId, startedAt}；上游钩子照常转发', async () => {
      const records: LaunchSessionRecord[] = [];
      const upstreamReceipts: Array<string | null> = [];
      const startedBefore = Date.now();
      const SESSION_ID = '0d9a5f7e-1111-4222-8333-444455556666';
      const wrapped = wrapTransportWithLaunchSessionWatch(
        fakeInnerTransport([SESSION_ID]),
        (record) => records.push(record),
      );

      const events = await collect(
        wrapped.spawn('干活', {
          workspace: { path: WORKSPACE, branch: 'b', baseCommit: 'c' },
          onLaunchSessionId: (sessionId) => upstreamReceipts.push(sessionId),
        }),
      );

      expect(events.map((event) => event.type)).toEqual(['message']); // 事件流逐字节透传
      expect(records).toHaveLength(1);
      expect(records[0]?.taskId).toBe('task_1798397883456_16');
      expect(records[0]?.sessionId).toBe(SESSION_ID);
      expect(records[0]?.startedAt).toBeGreaterThanOrEqual(startedBefore);
      // 上游已有的钩子被照常转发（mrt / provision 的桥接一环不少）。
      expect(upstreamReceipts).toEqual([SESSION_ID]);
    });

    it('回执 null（无独占会话）⇒ 不记录；上游钩子仍收到 null', async () => {
      const records: LaunchSessionRecord[] = [];
      const upstreamReceipts: Array<string | null> = [];
      const wrapped = wrapTransportWithLaunchSessionWatch(
        fakeInnerTransport([null]),
        (record) => records.push(record),
      );

      await collect(
        wrapped.spawn('干活', {
          workspace: { path: WORKSPACE, branch: 'b', baseCommit: 'c' },
          onLaunchSessionId: (sessionId) => upstreamReceipts.push(sessionId),
        }),
      );
      expect(records).toEqual([]);
      expect(upstreamReceipts).toEqual([null]);
    });

    it('无任务工作区（预热 ping 等）⇒ 不记录（天然豁免）', async () => {
      const records: LaunchSessionRecord[] = [];
      const wrapped = wrapTransportWithLaunchSessionWatch(
        fakeInnerTransport(['some-uuid']),
        (record) => records.push(record),
      );

      await collect(wrapped.spawn('ping', { onLaunchSessionId: () => undefined }));
      expect(records).toEqual([]);
    });

    it('纯函数面：launchSessionTaskIdOf / launchSessionRecordOf 的反解与豁免口径', () => {
      expect(launchSessionTaskIdOf(WORKSPACE)).toBe('task_1798397883456_16');
      expect(launchSessionTaskIdOf('/data/task-workspaces/t_1/worktree')).toBe('t_1');
      expect(launchSessionTaskIdOf('/home/hotjp/some-project')).toBe(null);
      expect(launchSessionTaskIdOf(null)).toBe(null);
      expect(launchSessionTaskIdOf(undefined)).toBe(null);
      expect(
        launchSessionRecordOf({ workspacePath: WORKSPACE, launchSessionId: 'uuid-1', startedAt: 123 }),
      ).toEqual({ taskId: 'task_1798397883456_16', sessionId: 'uuid-1', startedAt: 123 });
      expect(
        launchSessionRecordOf({ workspacePath: WORKSPACE, launchSessionId: null, startedAt: 123 }),
      ).toBe(null);
      expect(
        launchSessionRecordOf({ workspacePath: '/no/task/segment', launchSessionId: 'uuid-1', startedAt: 123 }),
      ).toBe(null);
    });
  });
});
