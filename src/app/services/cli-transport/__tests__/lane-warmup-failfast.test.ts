/**
 * 守卫测试：**车道预热失败后的处置口径**（@since task_1797807603173_21 ·
 * mission_1797807517607_21）。
 *
 * ============ 钉住的（验收 §1 / §3）============
 *   ① **探针成功 ⇒ 放行**（proceed）：预热没失败就不存在拒派这回事；
 *   ② **探针如实报败 + 两层缺省 ⇒ 拒派**（reject）：缺省语义 = 拒派
 *      （R2 验收口径，覆盖 R1 §1 的「缺省关」提案）；
 *   ③ **两层 opt-in 任一为 true ⇒ 降级放行**（degrade-allow）：
 *      派单参数层 / dispatch-policy 配置层；
 *   ④ **只认 `=== true`**：配置面里的其它取值（字符串 / 数字 / null）一律当「没给」
 *      ⇒ 拒派（宁可拒派也不猜：猜错的代价是放行一条注定空转的派单）；
 *   ⑤ **拒派原因指名道姓**：车道名 + 探针给的失败原因（`outcome.detail`）。
 *   ⑥ **探针见 error ⇒ ok 撤销为 false**（@since task_1798047479085_7）：
 *      事件序「先 message 后 error」（实证形态）⇒ 此前回执 ok=true 而 detail 报败 ⇒
 *      派单侧只看 ok ⇒ 放行带病执行；
 *   ⑦ **error 先到、message 后到 ⇒ 仍报败**：message 不再翻回成功（口径：见过 error ⇒ 报败）。
 *
 * 手法：处置口径用纯函数直接调（不碰进程、不碰时钟）；探针两例用**假 transport**
 *   （脚本化事件序列 + 真时钟，不起进程）—— 验的是探针自己怎么判成败。
 */

import {
  decideLaneWarmupDisposition,
  laneWarmupRejectReason,
  resolveLaneWarmupDegradeAllowed,
  runLaneWarmup,
  type LaneWarmupOutcome,
  type LaneWarmupProfile,
} from '../lane-warmup';
import type { SpawnOptions, TransportEvent } from '../transport';

/** 一份探针回执（成功 / 失败各一份）。 */
function outcome(ok: boolean, detail = '预热 ping 失败：连接被拒绝'): LaneWarmupOutcome {
  return { attempted: true, ok, elapsedMs: 12, detail };
}

/** 一条千问档案（与生产车道表同形：上限 40s；复探窗口按调参表 = 30s）。 */
const qwenProfile: LaneWarmupProfile = {
  idleThresholdMs: 3_600_000,
  pingTimeoutMs: 40_000,
  pingPrompt: '只回一个字「好」，不要做任何别的事。',
};

/** 造一个「按次序发脚本」的 transport（每次 spawn 记一笔 —— 用来数「发了几次 ping」）。 */
function scriptedTransport(
  scripts: readonly (readonly TransportEvent[])[]
): {
  readonly transport: {
    spawn(prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent>;
  };
  readonly recorded: Array<{ readonly prompt: string; readonly options: SpawnOptions | undefined }>;
} {
  const recorded: Array<{ readonly prompt: string; readonly options: SpawnOptions | undefined }> = [];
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

describe('车道预热失败处置口径（缺省拒派 + 两层 opt-in 放行）', () => {
  test('① 探针成功 ⇒ 放行（proceed）—— 没有失败就没有拒派', () => {
    expect(decideLaneWarmupDisposition(outcome(true))).toBe('proceed');
    // 有 opt-in 也一样是 proceed（opt-in 只管失败时的处置）。
    expect(decideLaneWarmupDisposition(outcome(true), { dispatchParameter: true })).toBe('proceed');
  });

  test('② 探针失败 + 两层缺省 ⇒ 拒派（reject）', () => {
    expect(decideLaneWarmupDisposition(outcome(false))).toBe('reject');
    expect(decideLaneWarmupDisposition(outcome(false), {})).toBe('reject');
    expect(decideLaneWarmupDisposition(outcome(false), null)).toBe('reject');
    expect(resolveLaneWarmupDegradeAllowed(undefined)).toBe(false);
  });

  test('③ 派单参数层为 true ⇒ 降级放行', () => {
    expect(resolveLaneWarmupDegradeAllowed({ dispatchParameter: true })).toBe(true);
    expect(decideLaneWarmupDisposition(outcome(false), { dispatchParameter: true })).toBe(
      'degrade-allow'
    );
  });

  test('③ dispatch-policy 配置层为 true ⇒ 降级放行', () => {
    expect(resolveLaneWarmupDegradeAllowed({ dispatchPolicy: true })).toBe(true);
    expect(decideLaneWarmupDisposition(outcome(false), { dispatchPolicy: true })).toBe(
      'degrade-allow'
    );
  });

  test('③ 两层都开 ⇒ 放行（任一层为 true 即放行）', () => {
    expect(
      resolveLaneWarmupDegradeAllowed({ dispatchParameter: true, dispatchPolicy: true })
    ).toBe(true);
  });

  test('④ 只认布尔 true：字符串 / 数字 / null 一律当「没给」⇒ 拒派', () => {
    const optIn = {
      dispatchParameter: 'true',
      dispatchPolicy: 1,
    } as unknown as { dispatchParameter?: boolean; dispatchPolicy?: boolean };
    expect(resolveLaneWarmupDegradeAllowed(optIn)).toBe(false);
    expect(decideLaneWarmupDisposition(outcome(false), optIn)).toBe('reject');
  });

  test('⑤ 拒派原因：指名道姓（车道名 + 探针给的失败原因）', () => {
    const reason = laneWarmupRejectReason('qwen', outcome(false));
    expect(reason).toContain('qwen');
    expect(reason).toContain('连接被拒绝');
  });

  test('⑥ 探针见 error ⇒ ok 撤销为 false（先 message 后 error：实证形态）', async () => {
    const { transport, recorded } = scriptedTransport([
      [
        { type: 'message', text: '好' },
        { type: 'error', message: 'openclaw 退出码 1', code: 'cli_error' },
      ],
    ]);
    const outcome = await runLaneWarmup({ lane: 'qwen', profile: qwenProfile, transport });

    // 见过 error ⇒ 报败（此前 message 先到把 ok 置 true、error 只改 detail ⇒ ok=true 而 detail 报败）。
    expect(outcome.ok).toBe(false);
    expect(outcome.detail).toContain('退出码 1');
    // 缺省两层 opt-in ⇒ 拒派（带病执行被挡住）。
    expect(decideLaneWarmupDisposition(outcome)).toBe('reject');
    // 硬失败 ⇒ 不复探（只发一次 ping，复探只是白等）。
    expect(recorded).toHaveLength(1);
    expect(outcome.retried).toBeUndefined();
    // 拒派原因带上「预热失败:」标记（半角冒号 ⇒ 机器 grep 一眼命中）。
    expect(laneWarmupRejectReason('qwen', outcome)).toContain('预热失败:');
  });

  test('⑦ error 先到、message 后到 ⇒ 仍报败（message 不再翻回成功）', async () => {
    const { transport, recorded } = scriptedTransport([
      [
        { type: 'error', message: '端点挂载失败：连接被拒绝', code: 'cli_error' },
        { type: 'message', text: '好' },
      ],
    ]);
    const outcome = await runLaneWarmup({ lane: 'qwen', profile: qwenProfile, transport });

    expect(outcome.ok).toBe(false);
    // detail 写的是**失败原因**（不被后来的 message 改成「拿到回复」—— 那会造出自相矛盾的回执）。
    expect(outcome.detail).toContain('连接被拒绝');
    expect(outcome.detail).not.toContain('挂载已就绪');
    expect(decideLaneWarmupDisposition(outcome)).toBe('reject');
    expect(recorded).toHaveLength(1);
  });
});
