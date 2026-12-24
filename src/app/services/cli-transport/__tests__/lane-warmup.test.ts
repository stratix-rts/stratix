/**
 * 守卫测试：**车道预热探针**（@since task_1797483518554_3 · mission_1797470201593_128）。
 *
 * ============ 钉住的几条（brief §2 D1）============
 *   ① 车道判定（成员口径）：模型关键字 / agent 种类 / 角色 id 任一命中即算本车道成员；
 *      都不命中 ⇒ null（= 不属任何车道 ⇒ 零行为变更）；
 *   ② ping 拿到回复 ⇒ 预热成功（挂载已就绪）；
 *   ③ ping 超时 ⇒ **有界**返回（如实报「超时」），**绝不无限等**；
 *   ④ ping 失败 / 抛错 ⇒ 如实报失败（降级放行，不编造「挂载完成」）；
 *   ⑤ ping **不碰工作区**（不带 cwd / 工作区段 / 执行环境）。
 *
 * 手法：假 transport（脚本化）+ fake timers（确定性时序，不真起进程）。
 */

import { laneOf, runLaneWarmup, type LaneRule } from '../lane-warmup';
import type { SpawnOptions, TransportEvent } from '../transport';

afterEach(() => {
  jest.useRealTimers();
});

/** 一条千问车道（与 task-service 的表同形）。 */
const qwenLane: LaneRule = {
  lane: 'qwen',
  agentKinds: ['openclaw'],
  modelKeywords: ['qwen'],
  capacity: 1,
  warmup: { idleThresholdMs: 3_600_000, pingTimeoutMs: 40_000, pingPrompt: 'ping' },
  coldStartGraceMs: 120_000,
};

/** 记录一次 spawn 的参数（断言 ping 不碰工作区）。 */
interface Recorded {
  readonly prompt: string;
  readonly options: SpawnOptions | undefined;
}

/** 造一个脚本化 transport（吐固定事件序列）。 */
function scriptedTransport(events: readonly TransportEvent[]): {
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
            for (const event of events) yield event;
          },
        };
      },
    },
  };
}

// ============================================================================
// ① 车道判定（成员口径）
// ============================================================================

describe('laneOf：车道成员判定', () => {
  test('模型关键字命中（且 agent 种类对得上）⇒ 算本车道成员（大小写不敏感）', () => {
    expect(
      laneOf(
        { agentKind: 'openclaw', model: 'newapi/Qwen4-35b-a3b', characterId: 'ch-1' },
        [qwenLane]
      )?.lane
    ).toBe('qwen');
  });

  test('模型关键字命中但 agent 种类对不上 ⇒ **不算**成员（不是同一条车道）', () => {
    // 同一条千问车道 = 同一个 CLI 形态 + 同一个端点：claude-code 的千问端点不是它。
    expect(
      laneOf(
        { agentKind: 'claude-code', model: 'newapi/qwen4-35b-a3b', characterId: 'ch-1' },
        [qwenLane]
      )
    ).toBeNull();
    // 反过来：openclaw 绑别的模型 ⇒ 也不是千问车道（端点不同）。
    expect(
      laneOf({ agentKind: 'openclaw', model: 'newapi/glm-5.4', characterId: 'ch-2' }, [qwenLane])
    ).toBeNull();
  });

  test('只配了 agent 种类的车道 ⇒ 按种类认成员', () => {
    const rule: LaneRule = { lane: 'openclaw-all', agentKinds: ['openclaw'] };
    expect(
      laneOf({ agentKind: 'openclaw', model: 'newapi/glm-5.4', characterId: 'ch-1' }, [rule])?.lane
    ).toBe('openclaw-all');
  });

  test('角色 id 在册 ⇒ 算本车道成员', () => {
    const rule: LaneRule = { lane: 'qimo', characterIds: ['ch-qimo'] };
    expect(laneOf({ agentKind: 'claude-code', model: null, characterId: 'ch-qimo' }, [rule])?.lane).toBe(
      'qimo'
    );
  });

  test('都不命中 ⇒ null（不属任何车道 ⇒ 零行为变更）', () => {
    expect(
      laneOf({ agentKind: 'claude-code', model: 'newapi/glm-5.4', characterId: 'ch-2' }, [qwenLane])
    ).toBeNull();
    expect(laneOf({ agentKind: null, model: null, characterId: 'ch-3' }, [])).toBeNull();
  });
});

// ============================================================================
// ②③④⑤ 预热探针本体
// ============================================================================

describe('runLaneWarmup：1-token ping 的有界与如实', () => {
  test('② ping 拿到回复 ⇒ 预热成功', async () => {
    const { transport, recorded } = scriptedTransport([
      { type: 'message', text: '好' },
      { type: 'done', exitCode: 0, text: '好', sessionId: null },
    ]);
    const outcome = await runLaneWarmup({
      lane: 'qwen',
      profile: qwenLane.warmup!,
      transport,
      spawnOptions: { model: 'newapi/qwen4-35b-a3b' },
    });
    expect(outcome.attempted).toBe(true);
    expect(outcome.ok).toBe(true);
    expect(outcome.detail).toContain('挂载已就绪');
    expect(recorded[0]?.prompt).toBe('ping');
  });

  test('③ ping 超时 ⇒ 有界返回（如实报超时），绝不无限等', async () => {
    jest.useFakeTimers();
    // 永不收尾的 transport（模拟「挂载一直没回话」）。
    const transport = {
      spawn(): AsyncIterable<TransportEvent> {
        return {
          async *[Symbol.asyncIterator](): AsyncIterator<TransportEvent> {
            await new Promise<void>(() => { /* 永远不 settle */ });
          },
        };
      },
    };
    const pending = runLaneWarmup({
      lane: 'no-tuning',
      profile: { idleThresholdMs: 1, pingTimeoutMs: 50, pingPrompt: 'ping' },
      transport,
    });
    // 预算到点（50ms）+ 收尾余量（1s）之后必定返回。
    await jest.advanceTimersByTimeAsync(50);
    await jest.advanceTimersByTimeAsync(1_000);
    const outcome = await pending;
    expect(outcome.attempted).toBe(true);
    expect(outcome.ok).toBe(false);
    expect(outcome.detail).toContain('50ms');
  });

  test('④ ping 报错 ⇒ 如实报失败（降级放行，不编造「挂载完成」）', async () => {
    const { transport } = scriptedTransport([
      { type: 'error', message: '上游 429：额度用完了', code: 'rate_limited' },
    ]);
    const outcome = await runLaneWarmup({
      lane: 'qwen',
      profile: qwenLane.warmup!,
      transport,
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.detail).toContain('429');
  });

  test('⑤ ping 不碰工作区（不带 cwd / 工作区段 / 执行环境）', async () => {
    const { transport, recorded } = scriptedTransport([{ type: 'message', text: '好' }]);
    await runLaneWarmup({
      lane: 'qwen',
      profile: qwenLane.warmup!,
      transport,
      spawnOptions: { model: 'newapi/qwen4-35b-a3b' },
    });
    const options = recorded[0]?.options;
    expect(options?.model).toBe('newapi/qwen4-35b-a3b');
    expect(options?.cwd).toBeUndefined();
    expect(options?.workspace).toBeUndefined();
    expect(options?.executionEnvironment).toBeUndefined();
    // 有界：等待上限一定交给传输层（传输层到点自己收手）。
    expect(options?.timeoutMs).toBe(90_000);
  });
});
