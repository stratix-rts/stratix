/**
 * 单测：**执行体能力枚举 + 问进度的分派口径**
 *   （@since task_1798252386551_8 · mission_1798252243929_3）。
 *
 * 钉住两件事：
 *   1. 能力表逐格照抄 reports/design/executor-capability-matrix.md §2.1（六执行体 × 三能力 = 18 格）；
 *   2. 分派口径（§2.3）：活体 + canSteer=yes ⇒ 投喂；活体 + 其余 ⇒ 只读尾；死体 ⇒ 验尸读尾；
 *      其余相位 ⇒ 兜底。
 */

import {
  EXECUTOR_CAPABILITIES,
  EXECUTOR_CAPABILITY_KINDS,
  planAskProgress,
  resolveExecutorCapabilities,
  type ExecutorCapabilities,
} from '../executor-capabilities';

describe('执行体能力枚举（§2.1 逐格）', () => {
  test('六个执行体都在表里（不多不少）', () => {
    expect([...EXECUTOR_CAPABILITY_KINDS].sort()).toEqual(
      ['claude-code', 'dsh', 'kimi', 'minimax', 'openclaw', 'opencode'].sort()
    );
  });

  test('18 格判定逐格照抄设计文档', () => {
    expect(EXECUTOR_CAPABILITIES).toEqual({
      kimi: { canSteer: 'yes', canReadSession: 'yes', canProbe: 'yes' },
      openclaw: { canSteer: 'yes', canReadSession: 'yes', canProbe: 'partial' },
      'claude-code': { canSteer: 'no', canReadSession: 'yes', canProbe: 'yes' },
      minimax: { canSteer: 'partial', canReadSession: 'yes', canProbe: 'yes' },
      dsh: { canSteer: 'no', canReadSession: 'yes', canProbe: 'yes' },
      opencode: { canSteer: 'yes', canReadSession: 'yes', canProbe: 'yes' },
    });
  });

  test('认得的执行体 ⇒ known=true，判定照表', () => {
    const resolution = resolveExecutorCapabilities('kimi');
    expect(resolution.known).toBe(true);
    expect(resolution.executor).toBe('kimi');
    expect(resolution.capabilities).toEqual(EXECUTOR_CAPABILITIES.kimi);
  });

  test('认不得的执行体 ⇒ known=false + 兜底判定（不按「大概率能」处理）', () => {
    const resolution = resolveExecutorCapabilities('codex');
    expect(resolution.known).toBe(false);
    expect(resolution.executor).toBe('codex');
    expect(resolution.capabilities.canSteer).toBe('no');
    expect(resolution.capabilities.canReadSession).toBe('no');
  });

  test('空 / 缺省 ⇒ executor=null、known=false', () => {
    expect(resolveExecutorCapabilities(undefined).executor).toBeNull();
    expect(resolveExecutorCapabilities(null).known).toBe(false);
    expect(resolveExecutorCapabilities('  ').known).toBe(false);
  });
});

describe('问进度的分派口径（§2.3）', () => {
  const yes: ExecutorCapabilities = { canSteer: 'yes', canReadSession: 'yes', canProbe: 'yes' };
  const no: ExecutorCapabilities = { canSteer: 'no', canReadSession: 'yes', canProbe: 'yes' };
  const partial: ExecutorCapabilities = { canSteer: 'partial', canReadSession: 'yes', canProbe: 'yes' };

  test('活体 + canSteer=yes ⇒ 投喂支路', () => {
    expect(planAskProgress('running', yes)).toBe('steer');
  });

  test('活体 + canSteer=no ⇒ 只读尾（不打扰）', () => {
    expect(planAskProgress('running', no)).toBe('read_tail');
  });

  test('活体 + canSteer=partial ⇒ 只读尾（通道面投不进去就别投）', () => {
    expect(planAskProgress('running', partial)).toBe('read_tail');
  });

  test('死体（completed / failed / cancelled）⇒ 验尸读尾（不论能力）', () => {
    expect(planAskProgress('completed', yes)).toBe('autopsy');
    expect(planAskProgress('failed', yes)).toBe('autopsy');
    expect(planAskProgress('cancelled', no)).toBe('autopsy');
  });

  test('其余相位（queued / awaiting_approval）⇒ 兜底（还没开跑，没什么可问）', () => {
    expect(planAskProgress('queued', yes)).toBe('fallback');
    expect(planAskProgress('awaiting_approval', yes)).toBe('fallback');
  });
});
