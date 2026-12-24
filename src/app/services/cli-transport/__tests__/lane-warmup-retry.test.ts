/**
 * 守卫测试：**车道预热探针的有界复 ping 窗口**
 *   （@since task_1797921089825_27 · mission_1797906308236_10）。
 *
 * ============ 钉住的几条（派单验收 §实现要求 1/2 + 门禁三例）============
 *   ① **档案配长通过**：预热档案的 ping 上限按**车道**取值（可配长）——
 *      冷启动 60s（超过旧的 40s 上限）在配长后的档案里拿到回复 ⇒ 照常放行；
 *   ② **复 ping 成功放行**：首 ping **超时** ⇒ 复探窗口内拿到回复 ⇒ proceed；
 *   ③ **慢首 token 超窗**：首窗与两次复探都耗尽 ⇒ `cold_start_timeout`，缺省拒派；
 *   ④ **端点不可达不复探**：`error` 事件 / 抛错 ⇒ `endpoint_unreachable`，不复探；
 *   ⑤ **缺省零行为变更**：没配复探窗口的车道 ⇒ 只发一次 ping；
 *   ⑥ **配置优先级**：窗口与次数都按「调参 > 档案 > 缺省」解析；
 *   ⑦ **qwen 生产调参**：90s 首窗 + 30s 复探窗 + 两次复探，全局 40s 缺省不变。
 *
 * 手法：假 transport（脚本化）+ fake timers（确定性时序，不真起进程）。
 */

import {
  decideLaneWarmupDisposition,
  laneWarmupRejectReason,
  LANE_WARMUP_DEFAULT_PING_TIMEOUT_MS,
  LANE_WARMUP_TUNING,
  resolveLaneWarmupPingRetryCount,
  resolveLaneWarmupPingRetryWindowMs,
  resolveLaneWarmupPingTimeoutMs,
  runLaneWarmup,
  type LaneWarmupProfile,
} from '../lane-warmup';
import { LANE_QWEN_PING_TIMEOUT_MS, LANE_TABLE } from '../../task-service';
import type { SpawnOptions, TransportEvent } from '../transport';

afterEach(() => {
  jest.useRealTimers();
});

/** 一条千问档案（与生产车道表同形：上限 40s）。 */
const qwenProfile: LaneWarmupProfile = {
  idleThresholdMs: 3_600_000,
  pingTimeoutMs: 40_000,
  pingPrompt: '只回一个字「好」，不要做任何别的事。',
};

/** 一次 spawn 的记账。 */
interface Recorded {
  readonly prompt: string;
  readonly options: SpawnOptions | undefined;
}

/** 造一个「按次序发脚本」的 transport（每次 spawn 记一笔）。 */
function scriptedTransport(
  scripts: readonly (readonly TransportEvent[])[]
): {
  readonly transport: { spawn(prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> };
  readonly recorded: Recorded[];
} {
  const recorded: Recorded[] = [];
  return {
    recorded,
    transport: {
      spawn(prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> {
        recorded.push({ prompt, options });
        const index = recorded.length - 1;
        const events = scripts[Math.min(index, scripts.length - 1)] ?? [];
        return {
          async *[Symbol.asyncIterator](): AsyncIterator<TransportEvent> {
            for (const event of events) yield event;
          },
        };
      },
    },
  };
}

/** 造一个「永不收尾」的 transport（模拟端点一直没回话）。 */
function silentTransport(): {
  readonly transport: { spawn(prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> };
  readonly recorded: Recorded[];
} {
  const recorded: Recorded[] = [];
  return {
    recorded,
    transport: {
      spawn(prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> {
        recorded.push({ prompt, options });
        return {
          async *[Symbol.asyncIterator](): AsyncIterator<TransportEvent> {
            await new Promise<void>(() => {
              /* 永远不 settle */
            });
          },
        };
      },
    },
  };
}

describe('车道预热：有界复 ping 窗口（冷启动慢 ≠ 上游死）', () => {
  test('① 档案配长通过：上限按车道档案走，配长后冷启动窗口内拿到回复 ⇒ 放行', async () => {
    jest.useFakeTimers();
    // 档案配长（90s）：冷启动实测 60s（旧的 40s 上限会被判超时）。
    const longProfile: LaneWarmupProfile = { ...qwenProfile, pingTimeoutMs: 90_000 };
    const { transport, recorded } = scriptedTransport([[{ type: 'message', text: '好' }]]);
    const pending = runLaneWarmup({
      lane: 'qwen',
      profile: longProfile,
      transport,
      spawnOptions: { model: 'newapi/qwen4-35b-a3b' },
    });
    // 让传输层在 60s 后回话（fake timers：确定性时序）。
    jest.setSystemTime(Date.now() + 60_000);
    await jest.advanceTimersByTimeAsync(60_000);
    const outcome = await pending;

    expect(outcome.attempted).toBe(true);
    expect(outcome.ok).toBe(true);
    expect(outcome.detail).toContain('挂载已就绪');
    expect(decideLaneWarmupDisposition(outcome)).toBe('proceed');
    // 上限按**档案**走（传输层收到的 timeoutMs = 90s，不是写死的 40s）。
    expect(recorded[0]?.options?.timeoutMs).toBe(90_000);
    // 没到上限就拿到了回复 ⇒ 不该走复探。
    expect(outcome.retried).toBeUndefined();
  });

  test('② 复 ping 成功放行：首 ping 超时 ⇒ 复探窗口内拿到回复 ⇒ 照常放行', async () => {
    jest.useFakeTimers();
    // 首 ping 永不回话（超时）；复探回一句（冷启动热了）。
    const recorded: Recorded[] = [];
    const transport = {
      spawn(prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> {
        recorded.push({ prompt, options });
        const index = recorded.length;
        return {
          async *[Symbol.asyncIterator](): AsyncIterator<TransportEvent> {
            if (index === 1) {
              await new Promise<void>(() => {
                /* 永远不 settle（模拟端点一直没回话） */
              });
            }
            yield { type: 'message', text: '好' };
          },
        };
      },
    };
    const pending = runLaneWarmup({
      lane: 'retry-test',
      profile: { ...qwenProfile, pingTimeoutMs: 100, pingRetryWindowMs: 100 },
      transport,
    });
    await jest.advanceTimersByTimeAsync(100);
    await jest.advanceTimersByTimeAsync(300);
    const outcome = await pending;

    expect(outcome.ok).toBe(true);
    expect(outcome.retried).toBe(true);
    expect(outcome.timedOut).toBe(true);
    expect(outcome.detail).toContain('复探');
    expect(decideLaneWarmupDisposition(outcome)).toBe('proceed');
    // 复探 = 第二次 ping（1-token，不碰工作区）。
    expect(recorded).toHaveLength(2);
    expect(recorded[1]?.prompt).toBe(qwenProfile.pingPrompt);
  });

  test('③ 慢首 token 耗尽首窗与两次复探 ⇒ cold_start_timeout，缺省拒派', async () => {
    jest.useFakeTimers();
    const { transport, recorded } = silentTransport();
    const pending = runLaneWarmup({
      lane: 'retry-test',
      profile: {
        ...qwenProfile,
        pingTimeoutMs: 100,
        pingRetryWindowMs: 100,
        pingRetryCount: 2,
      },
      transport,
    });
    await jest.advanceTimersByTimeAsync(100);
    await jest.advanceTimersByTimeAsync(600);
    const outcome = await pending;

    expect(outcome.ok).toBe(false);
    expect(outcome.retried).toBe(true);
    expect(outcome.timedOut).toBe(true);
    expect(outcome.failureCode).toBe('cold_start_timeout');
    expect(outcome.detail).toContain('第 2 次复探');
    expect(outcome.detail).toContain('冷启动超窗');
    expect(outcome.detail).not.toContain('endpoint_unreachable');
    expect(decideLaneWarmupDisposition(outcome)).toBe('reject');
    const reason = laneWarmupRejectReason('retry-test', outcome);
    expect(reason).toContain('车道预热失败');
    expect(reason).toContain('retry-test');
    expect(reason).toContain('cold_start_timeout');
    expect(reason).toContain('冷启动超窗');
    expect(recorded).toHaveLength(3);
  });

  test('④ 硬失败不复探：ping 报错 ⇒ 如实报败，不发第二次 ping', async () => {
    const { transport, recorded } = scriptedTransport([
      [{ type: 'error', message: '端点挂载失败：连接被拒绝', code: 'cli_error' }],
    ]);
    const outcome = await runLaneWarmup({ lane: 'qwen', profile: qwenProfile, transport });

    expect(outcome.ok).toBe(false);
    expect(outcome.failureCode).toBe('endpoint_unreachable');
    expect(outcome.detail).toContain('连接被拒绝');
    expect(outcome.detail).toContain('端点不可达');
    expect(outcome.detail).not.toContain('cold_start_timeout');
    expect(outcome.retried).toBeUndefined();
    expect(outcome.timedOut).toBeUndefined();
    expect(recorded).toHaveLength(1);
    expect(decideLaneWarmupDisposition(outcome)).toBe('reject');
  });

  test('⑤ 没配复探窗口的车道 ⇒ 只发一次 ping，文案逐字不变（零行为变更）', async () => {
    jest.useFakeTimers();
    const { transport, recorded } = silentTransport();
    const pending = runLaneWarmup({
      lane: 'other-lane',
      profile: { ...qwenProfile, pingTimeoutMs: 100 },
      transport,
    });
    await jest.advanceTimersByTimeAsync(100);
    await jest.advanceTimersByTimeAsync(200);
    const outcome = await pending;

    expect(outcome.ok).toBe(false);
    expect(recorded).toHaveLength(1);
    expect(outcome.retried).toBeUndefined();
    expect(outcome.failureCode).toBe('cold_start_timeout');
    expect(outcome.detail).toBe(
      '预热 ping 超过 100ms 未收尾（已中止）；死因=cold_start_timeout（冷启动超窗）'
    );
  });

  test('⑥ 解析层：调参 > 档案 > 缺省；复探窗口与次数可独立配置', () => {
    expect(LANE_WARMUP_DEFAULT_PING_TIMEOUT_MS).toBe(40_000);
    expect(resolveLaneWarmupPingTimeoutMs('other-lane', qwenProfile)).toBe(40_000);
    expect(resolveLaneWarmupPingTimeoutMs('qwen', qwenProfile)).toBe(90_000);
    expect(
      resolveLaneWarmupPingTimeoutMs('x', qwenProfile, { x: { pingTimeoutMs: 120_000 } })
    ).toBe(120_000);
    expect(
      resolveLaneWarmupPingTimeoutMs('x', { ...qwenProfile, pingTimeoutMs: Number.NaN })
    ).toBe(40_000);
    expect(resolveLaneWarmupPingRetryWindowMs('qwen', qwenProfile)).toBe(30_000);
    expect(resolveLaneWarmupPingRetryWindowMs('other-lane', qwenProfile)).toBe(0);
    expect(
      resolveLaneWarmupPingRetryWindowMs('other-lane', { ...qwenProfile, pingRetryWindowMs: 5_000 })
    ).toBe(5_000);
    expect(
      resolveLaneWarmupPingRetryWindowMs('x', qwenProfile, { x: { pingRetryWindowMs: 0 } })
    ).toBe(0);
    expect(resolveLaneWarmupPingRetryCount('other-lane', qwenProfile)).toBe(1);
    expect(
      resolveLaneWarmupPingRetryCount('other-lane', { ...qwenProfile, pingRetryCount: 3 })
    ).toBe(3);
    expect(
      resolveLaneWarmupPingRetryCount('x', qwenProfile, { x: { pingRetryCount: 0 } })
    ).toBe(0);
    expect(
      resolveLaneWarmupPingRetryCount(
        'x',
        { ...qwenProfile, pingRetryCount: 2 },
        { x: { pingRetryCount: 4 } }
      )
    ).toBe(4);
  });

  test('⑦ 生产口径：qwen 独立配 90s 首窗、30s 复探窗与两次复探；全局缺省不变', () => {
    const qwenRule = LANE_TABLE.find((rule) => rule.lane === 'qwen');
    expect(qwenRule?.warmup).toBeDefined();
    expect(LANE_QWEN_PING_TIMEOUT_MS).toBe(40_000);
    expect(resolveLaneWarmupPingTimeoutMs('qwen', qwenRule!.warmup!)).toBe(90_000);
    expect(LANE_WARMUP_TUNING['qwen']?.pingTimeoutMs).toBe(90_000);
    expect(LANE_WARMUP_TUNING['qwen']?.pingRetryWindowMs).toBe(30_000);
    expect(LANE_WARMUP_TUNING['qwen']?.pingRetryCount).toBe(2);
    expect(resolveLaneWarmupPingTimeoutMs('other-lane', qwenRule!.warmup!)).toBe(40_000);
  });
});
