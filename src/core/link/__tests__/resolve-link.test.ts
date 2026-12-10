/**
 * 单测：工作链判定器（SAC E16 · core/link/resolve-link.ts，纯函数全分支 + 边界）。
 * 合同：designs-2026-12-09/sac/specs/E16-session-linkage.md「链判定（纯函数）」——
 *   判定顺序：找 taskId 匹配 open 链 → 无则 fresh；有且指纹相同 → 终止判据
 *   （尾部连续 killRounds 轮无提升且本轮 score 不高于前高 → reapproach(stalled)，否则 continue；
 *   无 sessionId 链按 fresh 处理并注明）；指纹不同 → reapproach(angle-change)。
 * 覆盖：continue / stalled / angle-change / fresh / 无 sessionId 链 / 分数持平 / 首轮无分数 /
 *   killRounds=1 / 史长不足不判 / 多链并存取最新 / 非法 killRounds 归一 / 指纹稳定性 /
 *   advanceLinkRound 的分数追加 / 无分数轮不追加。
 */

import {
  DEFAULT_KILL_ROUNDS,
  LINK_STATES,
  advanceLinkRound,
  approachFingerprintOf,
  isLinkState,
  resolveLink,
  type OpenLink,
  type TaskLinkRecord,
} from '../resolve-link';

/** 在档链夹具：默认同思路（fp_same）、有凭证、两轮两分。 */
function linkOf(patch: Partial<OpenLink> = {}): OpenLink {
  return {
    linkId: 'lnk_a',
    taskId: 'task_1',
    approachFingerprint: 'fp_same',
    sessionId: 'sess_1',
    scoreHistory: [40, 40],
    rounds: 2,
    state: 'open',
    ...patch,
  };
}

/** 本单动作夹具：默认同任务同思路、无分数。 */
function actionOf(patch: Partial<{ taskId: string; approachFingerprint: string; score: number }> = {}) {
  return {
    taskId: 'task_1',
    approachFingerprint: 'fp_same',
    ...patch,
  };
}

describe('resolveLink 三分支（合同判定顺序）', () => {
  it('continue：同任务同思路、尾部还有提升 ⇒ 沿用链上的 sessionId', () => {
    const decision = resolveLink([linkOf({ scoreHistory: [40, 61] })], actionOf({ score: 70 }), {
      killRounds: DEFAULT_KILL_ROUNDS,
    });
    expect(decision).toEqual({ action: 'continue', linkId: 'lnk_a', sessionId: 'sess_1' });
  });

  it('reapproach(stalled)：本轮 score 不高于前高，凑满连续 2 轮无提升 ⇒ 关链', () => {
    // 史 [40, 61]，本轮 60：60 ≤ 61 且 61 ≤ 40？否 —— 尾部是 [61, 60]：61 > 40（有提升）⇒ 不 stalled。
    const notYet = resolveLink([linkOf({ scoreHistory: [40, 61] })], actionOf({ score: 60 }), {
      killRounds: 2,
    });
    expect(notYet.action).toBe('continue');
    // 史 [40, 61, 60]，本轮 59：尾部 [60, 59] 都 ≤ 前高 61 ⇒ 连续 2 轮无提升 ⇒ stalled。
    const stalled = resolveLink([linkOf({ scoreHistory: [40, 61, 60] })], actionOf({ score: 59 }), {
      killRounds: 2,
    });
    expect(stalled).toEqual({ action: 'reapproach', closedLinkId: 'lnk_a', reason: 'stalled' });
  });

  it('分数持平算无提升（爬山语义：严格更优才算提升）', () => {
    // 史 [10, 61] + 本轮 61 ⇒ combined [10, 61, 61]，尾部 [61, 61]，前高 max([10]) = 10：
    // 61 > 10 ⇒ 尾部里有提升 ⇒ 不杀（持平发生在已高于前高的窗口内，不推翻提升）。
    const stillRiding = resolveLink([linkOf({ scoreHistory: [10, 61] })], actionOf({ score: 61 }), {
      killRounds: 2,
    });
    expect(stillRiding.action).toBe('continue');
    // 真·持平杀：史 [10, 61, 61, 61] + 本轮 61 ⇒ 尾部 [61, 61]，前高 max([10, 61, 61]) = 61：
    // 61 ≤ 61（严格更优才算提升）⇒ 连续 2 轮无提升 ⇒ stalled。
    const flatline = resolveLink(
      [linkOf({ scoreHistory: [10, 61, 61, 61] })],
      actionOf({ score: 61 }),
      { killRounds: 2 }
    );
    expect(flatline).toEqual({ action: 'reapproach', closedLinkId: 'lnk_a', reason: 'stalled' });
  });

  it('reapproach(angle-change)：指纹不同 ⇒ 关旧链换新思路（调用方显式声明，模型不猜）', () => {
    const decision = resolveLink(
      [linkOf({ scoreHistory: [90, 95] })],
      actionOf({ approachFingerprint: 'fp_other' }),
      { killRounds: DEFAULT_KILL_ROUNDS }
    );
    expect(decision).toEqual({ action: 'reapproach', closedLinkId: 'lnk_a', reason: 'angle-change' });
  });

  it('fresh：没有 taskId 匹配的 open 链（含只有已关链 / 完全无链）', () => {
    expect(resolveLink([], actionOf(), { killRounds: DEFAULT_KILL_ROUNDS }).action).toBe('fresh');
    const closedOnly = resolveLink([linkOf({ state: 'closed' })], actionOf(), {
      killRounds: DEFAULT_KILL_ROUNDS,
    });
    expect(closedOnly.action).toBe('fresh');
    const stalledOnly = resolveLink([linkOf({ state: 'stalled' })], actionOf(), {
      killRounds: DEFAULT_KILL_ROUNDS,
    });
    expect(stalledOnly.action).toBe('fresh');
  });

  it('其它任务的链不算数：taskId 不匹配 ⇒ fresh', () => {
    const decision = resolveLink([linkOf({ taskId: 'task_2' })], actionOf(), {
      killRounds: DEFAULT_KILL_ROUNDS,
    });
    expect(decision.action).toBe('fresh');
  });
});

describe('无 sessionId 链与 fresh 注明', () => {
  it('链上还没有 sessionId ⇒ 按 fresh 处理并注明（note 非空，链记录保留由调用方负责）', () => {
    const decision = resolveLink([linkOf({ sessionId: undefined })], actionOf({ score: 99 }), {
      killRounds: DEFAULT_KILL_ROUNDS,
    });
    expect(decision.action).toBe('fresh');
    expect(decision.action === 'fresh' && decision.note).toBeTruthy();
  });

  it('注明分支在 continue 之后：stall 判据先于无凭证检查（合同原文顺序）', () => {
    // 史 [40, 61, 60] + 本轮 59：若无凭证，先判 stalled（reapproach），轮不到 fresh 注明。
    const decision = resolveLink(
      [linkOf({ scoreHistory: [40, 61, 60], sessionId: undefined })],
      actionOf({ score: 59 }),
      { killRounds: 2 }
    );
    expect(decision).toEqual({ action: 'reapproach', closedLinkId: 'lnk_a', reason: 'stalled' });
  });
});

describe('killRounds 边界（REWORK_KILL_ROUNDS）', () => {
  it('killRounds=1：一轮无提升即杀', () => {
    const decision = resolveLink([linkOf({ scoreHistory: [61] })], actionOf({ score: 60 }), {
      killRounds: 1,
    });
    expect(decision).toEqual({ action: 'reapproach', closedLinkId: 'lnk_a', reason: 'stalled' });
  });

  it('史长不足 killRounds+1（连一个前高都凑不齐）⇒ 不 stalled', () => {
    // killRounds=2、史 [40] + 本轮 61：总长 2 < 3 ⇒ continue。
    const decision = resolveLink([linkOf({ scoreHistory: [40] })], actionOf({ score: 61 }), {
      killRounds: 2,
    });
    expect(decision.action).toBe('continue');
    // 史 [40] + 本轮 30（跌了）但长度仍不足 ⇒ 也不杀（判据要的是「连续」轮数）。
    const drop = resolveLink([linkOf({ scoreHistory: [40] })], actionOf({ score: 30 }), {
      killRounds: 2,
    });
    expect(drop.action).toBe('continue');
  });

  it('killRounds 非法值归一：0 / 负数 / 非有限 ⇒ 按缺省 2 跑', () => {
    // 按缺省 2：史 [40, 61, 60] + 59 ⇒ stalled；若真按 0/负数跑会永不杀。
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const decision = resolveLink([linkOf({ scoreHistory: [40, 61, 60] })], actionOf({ score: 59 }), {
        killRounds: bad,
      });
      expect(decision).toEqual({ action: 'reapproach', closedLinkId: 'lnk_a', reason: 'stalled' });
    }
  });

  it('killRounds=3：连续 3 轮才杀（两轮无提升不够）', () => {
    const two = resolveLink([linkOf({ scoreHistory: [50, 61, 60] })], actionOf({ score: 59 }), {
      killRounds: 3,
    });
    expect(two.action).toBe('continue');
    const three = resolveLink([linkOf({ scoreHistory: [50, 61, 60, 59] })], actionOf({ score: 58 }), {
      killRounds: 3,
    });
    expect(three).toEqual({ action: 'reapproach', closedLinkId: 'lnk_a', reason: 'stalled' });
  });
});

describe('分数信号边界', () => {
  it('首轮无分数（score 缺省 / 非有限数）⇒ 判据 1 跳过，不因没分数杀链', () => {
    for (const score of [undefined, Number.NaN]) {
      const decision = resolveLink(
        [linkOf({ scoreHistory: [40, 61, 60, 59] })],
        actionOf({ score: score as number | undefined }),
        { killRounds: 2 }
      );
      // 史本身尾部 [60, 59] 都 ≤ 61 —— 但合同判据是「史 + 本轮」；本轮无信号 ⇒ 跳过判据 1。
      expect(decision.action).toBe('continue');
    }
  });

  it('score = Infinity / NaN 视为无信号（normalizeScore fail-silent）', () => {
    const decision = resolveLink([linkOf({ scoreHistory: [61, 61] })], actionOf({ score: Number.NaN }), {
      killRounds: 1,
    });
    expect(decision.action).toBe('continue');
  });
});

describe('多链并存取最新', () => {
  it('两条同任务 open 链 ⇒ 取数组序最后一条（调用方按创建次序追加）', () => {
    const decision = resolveLink(
      [
        linkOf({ linkId: 'lnk_old', approachFingerprint: 'fp_old' }),
        linkOf({ linkId: 'lnk_new', scoreHistory: [61] }),
      ],
      actionOf({ score: 60 }),
      { killRounds: 1 }
    );
    // 取最新的 lnk_new：同指纹，killRounds=1，60 ≤ 61 ⇒ stalled 关的是 lnk_new。
    expect(decision).toEqual({ action: 'reapproach', closedLinkId: 'lnk_new', reason: 'stalled' });
  });
});

describe('链记录形状与词表', () => {
  it('落账记录（TaskLinkRecord）可直接当判定输入：多出的 createdAt / closedAt 不影响判定', () => {
    const record: TaskLinkRecord = {
      linkId: 'lnk_rec',
      taskId: 'task_1',
      approachFingerprint: 'fp_same',
      sessionId: 'sess_r',
      scoreHistory: [70],
      rounds: 1,
      state: 'open',
      createdAt: 1000,
    };
    const decision = resolveLink([record], actionOf({ score: 80 }), { killRounds: 2 });
    expect(decision).toEqual({ action: 'continue', linkId: 'lnk_rec', sessionId: 'sess_r' });
  });

  it('LINK_STATES 三值词表 + isLinkState 守卫（链状态不是任务相位）', () => {
    expect(LINK_STATES).toEqual(['open', 'stalled', 'closed']);
    expect(isLinkState('open')).toBe(true);
    expect(isLinkState('stalled')).toBe(true);
    expect(isLinkState('closed')).toBe(true);
    expect(isLinkState('running')).toBe(false); // 任务相位词表混不进来
    expect(isLinkState('climbing')).toBe(false); // goal 相位词表也混不进来
    expect(isLinkState(42)).toBe(false);
  });
});

describe('advanceLinkRound（结算位推进）', () => {
  const base: TaskLinkRecord = {
    linkId: 'lnk_a',
    taskId: 'task_1',
    approachFingerprint: 'fp_same',
    sessionId: 'sess_1',
    scoreHistory: [40],
    rounds: 1,
    state: 'open',
    createdAt: 1000,
  };

  it('有有限分数：轮数 +1 且追加进分数史（纯函数，不改原记录）', () => {
    const next = advanceLinkRound(base, 61);
    expect(next.rounds).toBe(2);
    expect(next.scoreHistory).toEqual([40, 61]);
    expect(base.scoreHistory).toEqual([40]); // 原记录不动
    expect(next.state).toBe('open');
    expect(next.createdAt).toBe(1000);
  });

  it('无分数 / 非有限分数：轮数仍 +1，分数史不追加（判据只在有分数时看，史与轮数不必等长）', () => {
    const noScore = advanceLinkRound(base, undefined);
    expect(noScore.rounds).toBe(2);
    expect(noScore.scoreHistory).toEqual([40]);
    const nan = advanceLinkRound(base, Number.NaN);
    expect(nan.rounds).toBe(2);
    expect(nan.scoreHistory).toEqual([40]);
    const inf = advanceLinkRound(base, Number.POSITIVE_INFINITY);
    expect(inf.scoreHistory).toEqual([40]);
  });
});

describe('approachFingerprintOf（思路指纹）', () => {
  it('同文本同值、异文本异值；定长 8 位 hex', () => {
    const a = approachFingerprintOf('先修类型再跑门禁');
    expect(a).toBe(approachFingerprintOf('先修类型再跑门禁'));
    expect(a).not.toBe(approachFingerprintOf('换个思路：直接重写模块'));
    expect(a).toMatch(/^[0-9a-f]{8}$/);
  });

  it('区分大小写与前后缀（指纹是比对键，不是截断摘要）', () => {
    expect(approachFingerprintOf('abc')).not.toBe(approachFingerprintOf('ABC'));
    expect(approachFingerprintOf('abc')).not.toBe(approachFingerprintOf('abcd'));
    expect(approachFingerprintOf('')).toBe('811c9dc5'); // FNV-1a 空串 = 偏移基 0x811c9dc5
  });
});
