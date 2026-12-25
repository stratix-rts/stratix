/**
 * 测试职责：熔断冷却到期后的**派单前置探针**四条验收钉（@since mission_1798208597515_20 · R1）。
 *
 * 四钉对应 R1 验收口径：
 *   1. 探针成功 ⇒ 放行派单（`proceed`）；
 *   2. 探针失败 ⇒ 留延后档（`defer`）且 deferred 死因带 `probe_failed:<reason>` + 冷却顺延；
 *   3. 冷却期内 ⇒ 不触发探针（`skip_cooldown`），零探针开销；
 *   4. 健康态（心跳成功）⇒ 不触发探针（`skip_healthy`），零探针开销直走既有路径。
 *
 * 纯函数面钉在 ./rate-limit-probe（真调用接线在 task-service 派单受理链，
 *   该文件在另一在途单域，本单只钉决策口径）。
 */

import {
  RATE_LIMIT_PROBE_FAILURE_PREFIX,
  decideRateLimitProbe,
  handleRateLimitProbeOutcome,
  type RateLimitProbeOutcome,
} from '../rate-limit-probe';

const outcome = (overrides: Partial<RateLimitProbeOutcome> = {}): RateLimitProbeOutcome => ({
  attempted: true,
  ok: false,
  elapsedMs: 120,
  reason: '上游 429（2056）',
  ...overrides,
});

describe('冷却到期后的派单前置探针（mission_1798208597515_20 · R1）', () => {
  describe('decideRateLimitProbe —— 前置门（探 / 不探）', () => {
    it('钉三：冷却期内 ⇒ 不触发探针（skip_cooldown）—— 观察态异常也一样', () => {
      const gate = decideRateLimitProbe({
        now: 1_500,
        cooldownUntil: 2_000,
        channel: { observation: 'degraded', lastHeartbeatOk: false },
      });
      expect(gate).toBe('skip_cooldown');
    });

    it('钉四：健康态（心跳成功）⇒ 不触发探针（skip_healthy）—— 零探针开销直走既有路径', () => {
      const gate = decideRateLimitProbe({
        now: 3_000,
        cooldownUntil: 2_000,
        channel: { observation: 'healthy', lastHeartbeatOk: true },
      });
      expect(gate).toBe('skip_healthy');
    });

    it('钉二前置门：冷却到期 + lastHeartbeatOk=false ⇒ 要探（probe_now）', () => {
      const gate = decideRateLimitProbe({
        now: 3_000,
        cooldownUntil: 2_000,
        channel: { observation: 'healthy', lastHeartbeatOk: false },
      });
      expect(gate).toBe('probe_now');
    });

    it('钉二前置门：冷却到期 + 观察态 unavailable（疑似永久不可用标注）⇒ 要探（probe_now）', () => {
      const gate = decideRateLimitProbe({
        now: 3_000,
        cooldownUntil: 2_000,
        channel: { observation: 'unavailable', lastHeartbeatOk: false },
      });
      expect(gate).toBe('probe_now');
    });
  });

  describe('handleRateLimitProbeOutcome —— 探针回执的处置', () => {
    it('钉一：探针成功 ⇒ 放行派单（proceed）', () => {
      const verdict = handleRateLimitProbeOutcome({
        outcome: outcome({ ok: true, reason: undefined }),
        now: 3_000,
        cooldownUntil: 2_000,
        failures: 1,
      });
      expect(verdict.action).toBe('proceed');
    });

    it('钉二：探针失败 ⇒ 留延后档（defer）且死因带 probe_failed:<reason>、冷却顺延', () => {
      const verdict = handleRateLimitProbeOutcome({
        outcome: outcome(),
        now: 3_000,
        cooldownUntil: 2_000,
        failures: 1,
      });
      expect(verdict.action).toBe('defer');
      if (verdict.action !== 'defer') return;
      expect(verdict.failureCode).toBe(`${RATE_LIMIT_PROBE_FAILURE_PREFIX}上游 429（2056）`);
      expect(verdict.failureCode.startsWith('probe_failed:')).toBe(true);
      // 顺延的锚点是此刻（旧冷却点已到期）：60s 基准 × 第 1 次（倍数不抬）。
      expect(verdict.extendCooldownMs).toBe(60_000);
      expect(verdict.cooldownUntil).toBe(63_000);
    });

    it('探针失败顺延沿用既有退避节奏：第 2 次翻倍、受上限封顶（有界）', () => {
      const second = handleRateLimitProbeOutcome({
        outcome: outcome(),
        now: 10_000,
        cooldownUntil: 2_000,
        failures: 2,
      });
      if (second.action !== 'defer') throw new Error('expected defer');
      expect(second.extendCooldownMs).toBe(120_000);
      const capped = handleRateLimitProbeOutcome({
        outcome: outcome(),
        now: 10_000,
        cooldownUntil: 2_000,
        failures: 9,
        baseCooldownMs: 60_000,
        maxCooldownMs: 30 * 60_000,
        backoffMultiplier: 2,
      });
      if (capped.action !== 'defer') throw new Error('expected defer');
      expect(capped.extendCooldownMs).toBe(30 * 60_000);
    });
  });
});
