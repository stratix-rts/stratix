/**
 * 单测：goal 爬山的状态机（core/goal/hill-climb.ts，SAC E15）—— 纯函数，零 IO。
 * 覆盖 advanceGoalRound 全决策分支与优先序：
 *   - converged（score = 100）压过一切：不采纳提议，文本与 version 原样；
 *   - stalled（触顶）压过采纳：终局轮不采纳，bestScore 照记；
 *   - accept：有提议 + 严格更优（score > 0 且 > bestScore）才挪 version+1；
 *   - reject-keep：平分 / 更差 / 没提议 / score=0（红门禁）一律保留原文；
 *   - 非 climbing 相位 = 无操作；abortGoalRound 置 aborted 且其余字段原样；
 *   - 轨迹行编解码：round-trip、字段序固定、坏行回 null（读口不抛）。
 * 另含 **取值域门禁测试**：GOAL_PHASES 与任务相位（TaskStatus 的冻结六值）零交集 ——
 * goal.phase 是独立字段，绝不许把 goal 相位值混进任务相位词表（铁律）。
 */

import { GOAL_PHASES, MAX_GOAL_TEXT_LEN, isGoalPhase, type TaskGoal } from '@stratix-rts/task-engine';

import {
  abortGoalRound,
  advanceGoalRound,
  decodeGoalTrailLine,
  encodeGoalTrailLine,
} from '../hill-climb';

/** 挂载时的初始 goal（stratix goal set 的产物形状）。 */
function climbingGoal(overrides: Partial<TaskGoal> = {}): TaskGoal {
  return {
    text: '把登录页改成 OAuth',
    version: 1,
    phase: 'climbing',
    maxRounds: 5,
    round: 0,
    bestScore: null,
    ...overrides,
  };
}

describe('advanceGoalRound：决策优先序', () => {
  it('converged：满分即收敛 —— 不采纳提议（text / version 原样），轮次与 bestScore 照记', () => {
    const decision = advanceGoalRound({
      goal: climbingGoal({ round: 2, bestScore: 60 }),
      score: 100,
      proposedText: '收敛后还想改写的文本',
    });
    expect(decision.action).toBe('converged');
    expect(decision.next).toEqual({
      text: '把登录页改成 OAuth',
      version: 1,
      phase: 'converged',
      maxRounds: 5,
      round: 3,
      bestScore: 100,
    });
  });

  it('converged 压过触顶：最后一轮才拿满分也算收敛，不算 stalled', () => {
    const decision = advanceGoalRound({ goal: climbingGoal({ round: 4, maxRounds: 5 }), score: 100 });
    expect(decision.action).toBe('converged');
  });

  it('stalled：completedRound 触顶且未收敛 —— 如实上报，不采纳（哪怕提议严格更优）', () => {
    const decision = advanceGoalRound({
      goal: climbingGoal({ round: 4, maxRounds: 5, bestScore: 60 }),
      score: 80,
      proposedText: '触顶轮的改写不被采纳',
    });
    expect(decision.action).toBe('stalled');
    expect(decision.next.text).toBe('把登录页改成 OAuth');
    expect(decision.next.version).toBe(1);
    expect(decision.next.phase).toBe('stalled');
    expect(decision.next.round).toBe(5);
    expect(decision.next.bestScore).toBe(80);
  });

  it('accept：有提议 + 严格更优（首轮 null bestScore 按 0 起算）—— text 换、version+1', () => {
    const decision = advanceGoalRound({
      goal: climbingGoal(),
      score: 60,
      proposedText: '改用 OAuth + 短验证码',
    });
    expect(decision.action).toBe('accept');
    expect(decision.next).toEqual({
      text: '改用 OAuth + 短验证码',
      version: 2,
      phase: 'climbing',
      maxRounds: 5,
      round: 1,
      bestScore: 60,
    });
  });

  it('accept 的采纳线是严格更优：平分与更差都 reject-keep（bestScore 取历史最优）', () => {
    const equal = advanceGoalRound({
      goal: climbingGoal({ round: 1, bestScore: 60 }),
      score: 60,
      proposedText: '平分的改写',
    });
    expect(equal.action).toBe('reject-keep');
    expect(equal.next.bestScore).toBe(60);
    expect(equal.next.round).toBe(2);
    expect(equal.next.version).toBe(1);

    const worse = advanceGoalRound({
      goal: climbingGoal({ round: 1, bestScore: 80 }),
      score: 60,
      proposedText: '更差的改写',
    });
    expect(worse.action).toBe('reject-keep');
    expect(worse.next.bestScore).toBe(80);
  });

  it('score=0（红门禁）永不采纳：哪怕 bestScore 还是 null、提议非空', () => {
    const decision = advanceGoalRound({
      goal: climbingGoal(),
      score: 0,
      proposedText: '红门禁轮的改写',
    });
    expect(decision.action).toBe('reject-keep');
    expect(decision.next.phase).toBe('climbing');
    expect(decision.next.version).toBe(1);
    expect(decision.next.bestScore).toBe(0);
  });

  it('没有提议（缺省 / 空白）：照常记轮次与 bestScore，但不挪文本', () => {
    const missing = advanceGoalRound({ goal: climbingGoal({ bestScore: 40 }), score: 60 });
    expect(missing.action).toBe('reject-keep');
    expect(missing.next.text).toBe('把登录页改成 OAuth');
    expect(missing.next.bestScore).toBe(60);

    const blank = advanceGoalRound({
      goal: climbingGoal({ bestScore: 40 }),
      score: 60,
      proposedText: '   \n\t ',
    });
    expect(blank.action).toBe('reject-keep');
  });

  it('非 climbing 相位是无操作：终态 goal 不再爬（next 与输入同值）', () => {
    for (const phase of ['converged', 'stalled', 'aborted'] as const) {
      const goal = climbingGoal({ phase, round: 2, bestScore: 60 });
      const decision = advanceGoalRound({ goal, score: 100, proposedText: '终态不爬' });
      expect(decision.action).toBe('reject-keep');
      expect(decision.next).toBe(goal);
    }
  });

  it('分数归一：非有限数按 0（红基座口径）；越界夹回 0..100（150 ⇒ 收敛）', () => {
    const nan = advanceGoalRound({ goal: climbingGoal(), score: Number.NaN, proposedText: 'x' });
    expect(nan.action).toBe('reject-keep');
    expect(nan.next.bestScore).toBe(0);

    const negative = advanceGoalRound({ goal: climbingGoal(), score: -5 });
    expect(negative.next.bestScore).toBe(0);

    const over = advanceGoalRound({ goal: climbingGoal(), score: 150 });
    expect(over.action).toBe('converged');
    expect(over.next.bestScore).toBe(100);
  });

  it('提议文本超码点预算按 MAX_GOAL_TEXT_LEN 截尾（不切坏代理对）', () => {
    const proposal = '🄀'.repeat(MAX_GOAL_TEXT_LEN + 10);
    const decision = advanceGoalRound({ goal: climbingGoal(), score: 60, proposedText: proposal });
    expect(decision.action).toBe('accept');
    expect(Array.from(decision.next.text)).toHaveLength(MAX_GOAL_TEXT_LEN);
  });

  it('maxRounds 非法（0 / 非整数）按缺省 5 兜底', () => {
    const decision = advanceGoalRound({
      goal: climbingGoal({ round: 4, maxRounds: 0 }),
      score: 60,
    });
    expect(decision.action).toBe('stalled');
    expect(decision.next.round).toBe(5);
  });

  it('bestScore 跨轮取最大：reject 轮不会把历史最优拉低', () => {
    const decision = advanceGoalRound({ goal: climbingGoal({ round: 3, bestScore: 80 }), score: 60 });
    expect(decision.next.bestScore).toBe(80);
    expect(decision.next.round).toBe(4);
  });

  it('next 恒为新对象：输入 goal 不被原地改', () => {
    const goal = climbingGoal();
    const decision = advanceGoalRound({ goal, score: 60, proposedText: '新文本' });
    expect(decision.next).not.toBe(goal);
    expect(goal.version).toBe(1);
    expect(goal.text).toBe('把登录页改成 OAuth');
  });
});

describe('abortGoalRound：外部取消', () => {
  it('置 aborted，其余字段原样保留', () => {
    const goal = climbingGoal({ round: 2, bestScore: 60, version: 3 });
    const decision = abortGoalRound(goal);
    expect(decision.action).toBe('aborted');
    expect(decision.next.phase).toBe('aborted');
    expect(decision.next.version).toBe(3);
    expect(decision.next.round).toBe(2);
    expect(decision.next.bestScore).toBe(60);
    expect(decision.next).not.toBe(goal);
  });
});

describe('GoalTrailLine 编解码', () => {
  const line = {
    round: 3,
    goalVersion: 2,
    score: 60,
    verdict: 'approve',
    accepted: true,
    at: 1_700_000_000_000,
  };

  it('round-trip：编码后能原样解回', () => {
    expect(decodeGoalTrailLine(encodeGoalTrailLine(line))).toEqual(line);
  });

  it('字段序固定（round / goalVersion / score / verdict / accepted / at），消费方可按位读', () => {
    expect(encodeGoalTrailLine(line)).toBe(
      '{"round":3,"goalVersion":2,"score":60,"verdict":"approve","accepted":true,"at":1700000000000}',
    );
  });

  it('坏行回 null（读口不抛）：非 JSON / 数组 / 缺字段 / 类型不符', () => {
    expect(decodeGoalTrailLine('not json')).toBeNull();
    expect(decodeGoalTrailLine('[]')).toBeNull();
    expect(decodeGoalTrailLine('{"round":3}')).toBeNull();
    expect(
      decodeGoalTrailLine(
        '{"round":"3","goalVersion":2,"score":60,"verdict":null,"accepted":true,"at":1}',
      ),
    ).toBeNull();
    expect(
      decodeGoalTrailLine(
        '{"round":3,"goalVersion":2,"score":60,"verdict":"x","accepted":"yes","at":1}',
      ),
    ).toBeNull();
  });

  it('verdict=null（本轮没有评审结论）是合法行', () => {
    const raw = encodeGoalTrailLine({ ...line, verdict: null, accepted: false });
    expect(decodeGoalTrailLine(raw)).toEqual({ ...line, verdict: null, accepted: false });
  });
});

describe('取值域门禁：goal.phase 是独立字段，与任务相位零交集', () => {
  /** 任务相位的冻结六值（TaskStatus；types.ts 里的 type union，运行时词表在此钉住）。 */
  const TASK_STATUS_VALUES = [
    'queued',
    'running',
    'awaiting_approval',
    'completed',
    'failed',
    'cancelled',
  ] as const;

  it('GOAL_PHASES 的每个取值都不在任务相位词表里，反之亦然', () => {
    expect(GOAL_PHASES).toHaveLength(4);
    for (const phase of GOAL_PHASES) {
      expect(TASK_STATUS_VALUES).not.toContain(phase);
    }
    for (const status of TASK_STATUS_VALUES) {
      expect(GOAL_PHASES).not.toContain(status);
    }
  });

  it('isGoalPhase：只认四个 goal 相位值，拒任务相位值与其它输入', () => {
    for (const phase of GOAL_PHASES) {
      expect(isGoalPhase(phase)).toBe(true);
    }
    for (const status of TASK_STATUS_VALUES) {
      expect(isGoalPhase(status)).toBe(false);
    }
    expect(isGoalPhase(null)).toBe(false);
    expect(isGoalPhase(42)).toBe(false);
    expect(isGoalPhase('CLIMBING')).toBe(false);
  });
});
