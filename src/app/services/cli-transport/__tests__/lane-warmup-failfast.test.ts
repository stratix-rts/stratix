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
 *
 * 手法：纯函数直接调（不碰进程、不碰时钟）—— 判据全在这两个纯函数里。
 */

import {
  decideLaneWarmupDisposition,
  laneWarmupRejectReason,
  resolveLaneWarmupDegradeAllowed,
  type LaneWarmupOutcome,
} from '../lane-warmup';

/** 一份探针回执（成功 / 失败各一份）。 */
function outcome(ok: boolean, detail = '预热 ping 失败：连接被拒绝'): LaneWarmupOutcome {
  return { attempted: true, ok, elapsedMs: 12, detail };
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
});
