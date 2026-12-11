/**
 * 单测：program 级 goal 的聚合状态机（core/goal/program-climb.ts，SAC W4）。
 * 覆盖：
 *   ① 四个动作分支：advance（有叶子在爬且轮可推进）/ converged（全叶子收敛 + 人审过）/
 *      blocked-human-review（全叶子收敛但人审未过 —— phase 保持 climbing）/ stalled
 *      （轮次触顶；以及无叶可爬且未收敛的伴随工况）。
 *   ② 优先序：converged / blocked 在 stalled 之前（触顶前只差人审不冤枉轮次）。
 *   ③ 聚合分：有分叶子取平均（四舍五入、夹界）；没分 ⇒ 0；分数不参与收敛判据。
 *   ④ 全输入有定义：终态 program 照实重报（状态原样不变）；空叶子表也是合法输入。
 *   ⑤ 轨迹行编解码：字段面冻结；坏行回 null。
 *   ⑥ 词表钉子：goalPhase 是 GoalPhase（E15 词表），不是任务相位 —— 两套词表零交集。
 * 禁止事项：纯函数测试不碰 fs / 时钟 / store —— 那是 program-service 测试的活。
 */

import type { ProgramLeafTask, ProgramState } from '../program-climb';
import {
  abortProgram,
  advanceProgramRound,
  aggregateProgramScore,
  decodeProgramTrailLine,
  encodeProgramTrailLine,
  isProgramLeafClimbing,
  isProgramLeafConverged,
  normalizeProgramGoalText,
  normalizeProgramMaxRounds,
  normalizeProgramPhase,
} from '../program-climb';

/** program 夹具：climbing 起点（round 0、无分数历史、人审未过）。 */
function programOf(patch: Partial<ProgramState> = {}): ProgramState {
  return {
    id: 'program_1',
    goalText: '把 W4 的目标治理 v2 落地',
    goalVersion: 1,
    goalPhase: 'climbing',
    maxRounds: 3,
    round: 0,
    scoreHistory: [],
    humanReview: { passed: false },
    createdAt: 1_000,
    updatedAt: 1_000,
    ...patch,
  };
}

/** 叶子夹具：state 是任务相位原文（TaskStatus 词表）。 */
function leafOf(id: string, state: string, score?: number): ProgramLeafTask {
  return { id, state, ...(score !== undefined ? { score } : {}) };
}

describe('program-climb 四个动作分支（SAC W4）', () => {
  it('advance：有叶子在爬且轮可推进 —— round+1、聚合分进 scoreHistory、phase 保持 climbing', () => {
    const decision = advanceProgramRound({
      program: programOf(),
      leafTasks: [leafOf('t1', 'running', 60), leafOf('t2', 'completed', 80)],
    });
    expect(decision.action).toBe('advance');
    expect(decision.next.round).toBe(1);
    expect(decision.next.goalPhase).toBe('climbing');
    expect(decision.next.scoreHistory).toEqual([70]); // (60 + 80) / 2 = 70
    // 纯函数：next 是新对象，输入原样保留。
    expect(decision.next).not.toBe(decision);
  });

  it('converged：全叶子 completed 且人审已过 —— phase 置 converged', () => {
    const decision = advanceProgramRound({
      program: programOf({ humanReview: { passed: true, at: 5_000 } }),
      leafTasks: [leafOf('t1', 'completed', 90), leafOf('t2', 'completed')],
    });
    expect(decision.action).toBe('converged');
    expect(decision.next.goalPhase).toBe('converged');
    expect(decision.next.round).toBe(1);
    expect(decision.next.scoreHistory).toEqual([90]); // 有分的叶子只有 t1
  });

  it('blocked-human-review：全叶子已收敛但人审未过 —— phase 保持 climbing（人审过后再推进即收敛）', () => {
    const decision = advanceProgramRound({
      program: programOf(),
      leafTasks: [leafOf('t1', 'completed'), leafOf('t2', 'completed')],
    });
    expect(decision.action).toBe('blocked-human-review');
    expect(decision.next.goalPhase).toBe('climbing'); // 不是终态：等人审
    expect(decision.next.round).toBe(1);
    expect(decision.next.humanReview).toEqual({ passed: false }); // 纯状态机不消费人审证据
  });

  it('人审过后，同一批叶子再聚合一次即 converged（blocked → converged 的通路）', () => {
    const blocked = advanceProgramRound({
      program: programOf(),
      leafTasks: [leafOf('t1', 'completed')],
    });
    expect(blocked.action).toBe('blocked-human-review');
    const passed = advanceProgramRound({
      program: { ...blocked.next, humanReview: { passed: true, at: 9_000 } },
      leafTasks: [leafOf('t1', 'completed')],
    });
    expect(passed.action).toBe('converged');
    expect(passed.next.goalPhase).toBe('converged');
    expect(passed.next.scoreHistory).toEqual([0, 0]); // 叶子没带分数 ⇒ 每轮 0（没有可信分数信号）
  });

  it('stalled（轮次触顶）：叶子还在爬但 maxRounds 用尽 —— 如实上报不假装收敛', () => {
    const decision = advanceProgramRound({
      program: programOf({ maxRounds: 2, round: 1, scoreHistory: [50] }),
      leafTasks: [leafOf('t1', 'running', 55)],
    });
    expect(decision.action).toBe('stalled');
    expect(decision.next.goalPhase).toBe('stalled');
    expect(decision.next.round).toBe(2);
    expect(decision.next.scoreHistory).toEqual([50, 55]); // 触顶轮照记分数（历史事实）
  });

  it('stalled（无叶可爬）：叶子全收场但有 failed —— 没人可推也到不了收敛，如实 stalled', () => {
    const decision = advanceProgramRound({
      program: programOf({ maxRounds: 5 }),
      leafTasks: [leafOf('t1', 'failed'), leafOf('t2', 'cancelled')],
    });
    expect(decision.action).toBe('stalled');
    expect(decision.next.goalPhase).toBe('stalled');
  });

  it('优先序：触顶前只差人审 ⇒ blocked-human-review 胜过 stalled（不冤枉轮次）', () => {
    const decision = advanceProgramRound({
      program: programOf({ maxRounds: 1, round: 0 }), // 本轮就是触顶轮
      leafTasks: [leafOf('t1', 'completed')],
    });
    expect(decision.action).toBe('blocked-human-review');
    expect(decision.next.goalPhase).toBe('climbing'); // 收敛仍可达成（只差人审），不落终态
  });

  it('优先序：触顶轮全收敛 + 人审已过 ⇒ converged（两个条件齐了就该收敛，不看轮次）', () => {
    const decision = advanceProgramRound({
      program: programOf({ maxRounds: 1, round: 0, humanReview: { passed: true } }),
      leafTasks: [leafOf('t1', 'completed')],
    });
    expect(decision.action).toBe('converged');
  });

  it('空叶子表是合法输入：全收敛判不过（length > 0 守卫）⇒ 走 stalled（没东西可聚）', () => {
    const decision = advanceProgramRound({ program: programOf(), leafTasks: [] });
    // 没有叶子 ⇒ anyClimbing=false 且 allConverged=false ⇒ stalled（无叶可爬且未收敛）。
    expect(decision.action).toBe('stalled');
  });
});

describe('program-climb 聚合分与全输入有定义', () => {
  it('aggregateProgramScore：平均 + 四舍五入 + 夹界；没分 ⇒ 0；非有限数不计入', () => {
    expect(aggregateProgramScore([leafOf('a', 'running', 60), leafOf('b', 'running', 81)])).toBe(71);
    expect(aggregateProgramScore([leafOf('a', 'running', -5), leafOf('b', 'running', 120)])).toBe(58); // (-5+120)/2=57.5 → 58
    expect(aggregateProgramScore([leafOf('a', 'completed')])).toBe(0); // 没有分数信号
    expect(aggregateProgramScore([])).toBe(0);
    expect(aggregateProgramScore([leafOf('a', 'running', Number.NaN)])).toBe(0);
  });

  it('终态 program 照实重报：converged → converged、stalled → stalled、aborted → stalled，状态原样不变', () => {
    const converged = programOf({ goalPhase: 'converged', round: 2, scoreHistory: [60, 90] });
    expect(advanceProgramRound({ program: converged, leafTasks: [leafOf('t1', 'completed')] })).toEqual({
      action: 'converged',
      next: converged,
    });
    const stalled = programOf({ goalPhase: 'stalled' });
    expect(advanceProgramRound({ program: stalled, leafTasks: [leafOf('t1', 'running')] })).toEqual({
      action: 'stalled',
      next: stalled,
    });
    const aborted = programOf({ goalPhase: 'aborted' });
    const decision = advanceProgramRound({ program: aborted, leafTasks: [leafOf('t1', 'running')] });
    expect(decision.action).toBe('stalled'); // aborted 在四动作词表里没有对应项：状态原样、标签取最近项
    expect(decision.next).toEqual(aborted); // 状态不撒谎：一个字段都没动
  });

  it('abortProgram：置 aborted，其余字段原样保留；aborted program 再聚合不再推进', () => {
    const aborted = abortProgram(programOf({ round: 1, scoreHistory: [40] }));
    expect(aborted.goalPhase).toBe('aborted');
    expect(aborted.round).toBe(1);
    expect(aborted.scoreHistory).toEqual([40]);
    expect(advanceProgramRound({ program: aborted, leafTasks: [leafOf('t1', 'running')] }).next).toEqual(aborted);
  });

  it('叶子判据：completed 才算收敛；queued / running / awaiting_approval 在爬；failed / cancelled 都不是', () => {
    expect(isProgramLeafConverged(leafOf('t', 'completed'))).toBe(true);
    expect(isProgramLeafConverged(leafOf('t', 'failed'))).toBe(false);
    expect(isProgramLeafClimbing(leafOf('t', 'queued'))).toBe(true);
    expect(isProgramLeafClimbing(leafOf('t', 'awaiting_approval'))).toBe(true);
    expect(isProgramLeafClimbing(leafOf('t', 'completed'))).toBe(false);
    expect(isProgramLeafClimbing(leafOf('t', 'cancelled'))).toBe(false);
  });

  it('词表钉子：goalPhase 复用 GoalPhase（climbing / converged / stalled / aborted），与任务相位零交集', () => {
    // climbing 是 goal 词表的值但不是任务相位；completed 是任务相位的值但不是 goal 词表 —— 互斥可证。
    expect(normalizeProgramPhase('climbing')).toBe('climbing');
    expect(normalizeProgramPhase('aborted')).toBe('aborted');
    expect(normalizeProgramPhase('completed')).toBe('climbing'); // 任务相位混进来 ⇒ fail-closed 回 climbing
    expect(normalizeProgramPhase('随便')).toBe('climbing');
    expect(normalizeProgramPhase(undefined)).toBe('climbing');
  });

  it('normalizeProgramMaxRounds / normalizeProgramGoalText：非法回落缺省 / 截尾同款口径', () => {
    expect(normalizeProgramMaxRounds(null)).toBe(5);
    expect(normalizeProgramMaxRounds(0)).toBe(5);
    expect(normalizeProgramMaxRounds(2.5)).toBe(5);
    expect(normalizeProgramMaxRounds(3)).toBe(3);
    expect(normalizeProgramMaxRounds(999)).toBe(50); // MAX_GOAL_ROUNDS 夹回
    expect(normalizeProgramGoalText('  把门禁跑绿  ')).toBe('把门禁跑绿');
    expect(normalizeProgramGoalText('   ')).toBeNull();
    expect(normalizeProgramGoalText(42)).toBeNull();
  });
});

describe('program-climb 轨迹行编解码', () => {
  it('encode → decode 往返保形；字段面冻结（round / goalVersion / score / action / leaves / converged / at）', () => {
    const line = {
      round: 2,
      goalVersion: 1,
      score: 70,
      action: 'advance',
      leaves: 3,
      converged: 1,
      at: 1_700_000_000_000,
    };
    const encoded = encodeProgramTrailLine(line);
    expect(JSON.parse(encoded)).toEqual(line); // 字段面按声明序冻结（消费方可按位读）
    expect(decodeProgramTrailLine(encoded)).toEqual(line);
  });

  it('坏行回 null：非 JSON / 非对象 / 缺字段 / 类型不符 —— 读口不抛', () => {
    expect(decodeProgramTrailLine('这不是 json')).toBeNull();
    expect(decodeProgramTrailLine('[]')).toBeNull();
    expect(decodeProgramTrailLine('{"round":1}')).toBeNull(); // 缺一串字段
    expect(decodeProgramTrailLine('{"round":1.5,"goalVersion":1,"score":0,"action":"advance","leaves":1,"converged":0,"at":1}')).toBeNull(); // round 非整数
    expect(
      decodeProgramTrailLine(
        '{"round":1,"goalVersion":1,"score":0,"action":42,"leaves":1,"converged":0,"at":1}'
      )
    ).toBeNull(); // action 非字符串
  });
});
