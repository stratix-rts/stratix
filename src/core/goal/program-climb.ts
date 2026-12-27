/**
 * 文件职责：**program 级 goal 的聚合状态机**（SAC W4 · 目标治理 v2）—— 叶子任务的状态怎么
 * 聚合成 program 的下一步。E15 把爬山单位放在 task 上；W4 升一层：goal 挂在 program 上，
 * task 只挂 SPEC 合同，program 的收敛 = 其全部叶子任务收敛 + 人审节点通过。
 * 纯模块：输入 program 当前状态 + 叶子任务快照（id / state / 可选 score），输出一个决策
 * （advance / converged / stalled / blocked-human-review）与迁移后的 program 状态。
 * 不写库、不写轨迹文件、不发事件、不读任务表 —— 那些是 app 层 program-service 的活，这里只裁决。
 *
 * 决策的优先序（从上往下第一个命中的生效）：
 *   1. **converged**：全部叶子收敛（state = completed）**且**人审节点已过（humanReview.passed）。
 *      program 的目标达成 = 活儿干完（全叶子 completed）+ 人点头（人审过）—— 两者缺一不可。
 *      收敛不另打分：分数是过程信号（进 scoreHistory），收敛判据只看叶子相位与人审事实。
 *   2. **blocked-human-review**：全部叶子已收敛但人审未过 —— 收敛只差人点头（owner 的
 *      「合并 master 前人审」中台化）。phase **保持 climbing**（不是终态）：人审过后再推进一次
 *      即收敛；轮次与分数照记（聚合事实不丢）。
 *   3. **stalled**：轮次触顶（completedRound >= maxRounds）且未收敛/未卡人审 —— 如实上报，
 *      不假装收敛；触顶轮照记分数（历史事实）。另一覆盖工况：已无在爬叶子（没有非终态叶子）
 *      且又有叶子没收敛（failed / cancelled 收场）—— program 停滞（没人可推、也到不了收敛），
 *      同归 stalled（触顶是主因，无叶可爬是伴随事实；合同词表四个动作，不复述成因）。
 *   4. **advance**：有叶子在爬（存在非终态叶子）且 program 轮可推进 —— 正常爬山步：round+1、
 *      本轮聚合分进 scoreHistory。
 *
 * 聚合分（scoreHistory 每轮一条）：本轮**有分可依**的叶子分数取平均（四舍五入、夹回 0–100）；
 *   没有任何叶子带分数 ⇒ 0（「没有可信分数」的 fail-closed 口径，与 E15 的 normalizeScore 同源）。
 *   分数不参与收敛判据 —— 它是给人看的过程信号。
 *
 * phase 非 climbing 时是**无操作**的照实重报（终态 program 不再聚合 —— 服务层本就不该对终态
 * program 调它，这里兜底保证纯函数全输入有定义）：converged → converged、stalled → stalled、
 * aborted → stalled（aborted 在合同的四动作词表里没有对应项；状态原样返回、绝不变更 ——
 * 标签按「不再推进」的最近项，状态不撒谎）。
 *
 * 禁止事项：
 *   1. 在这里写任何状态 / 文件 —— 纯裁决，副作用归调用方；
 *   2. 新增任务相位 —— program.goalPhase 复用 E15 的 GoalPhase 词表，与任务相位（TaskStatus）
 *      是两套词表；本模块只改 goalPhase，绝不碰 task.status（叶子判定只**读** state）；
 *   3. 接受无界输入 —— goalText 按码点预算截断（MAX_GOAL_TEXT_LEN），scoreHistory 每轮一条、
 *      轮次有 maxRounds ≤ MAX_GOAL_ROUNDS 上限。
 *
 * @since SAC W4（program 级 goal 编组）。
 */

import {
  DEFAULT_GOAL_MAX_ROUNDS,
  MAX_GOAL_ROUNDS,
  type GoalPhase,
} from '@stratix-rts/task-engine';

/** 人审节点（SAC W4）：converged 前必须过 —— owner 的「合并 master 前人审」中台化。 */
export interface ProgramHumanReview {
  /** 人审是否已过（创建时 false；人审证据落到 program 上才翻 true）。 */
  readonly passed: boolean;
  /** 人审通过时刻（毫秒；未通过 = 无）。 */
  readonly at?: number;
}

/**
 * program 的状态（SAC W4）：goal 字段形状复用 E15 的 TaskGoal（text → goalText、version →
 * goalVersion、phase → goalPhase、bestScore → scoreHistory），外加 program 自己的
 * id / createdAt / updatedAt / humanReview。独立实体 —— 不挂在任务上，一 program 多 task。
 */
export interface ProgramState {
  /** program id（`program_` 前缀，创建时生成）。 */
  readonly id: string;
  /** 当前 goal 文本（program 级的目标描述）。 */
  readonly goalText: string;
  /** goal 版本（W4 的 goal 不改写 —— 版本号从 1 起恒定，保留字段与 E15 形状对齐）。 */
  readonly goalVersion: number;
  /** program 自己的相位（复用 E15 的 GoalPhase 词表；**不是**任务相位）。 */
  readonly goalPhase: GoalPhase;
  /** 触顶上限（聚合轮数的上限）。 */
  readonly maxRounds: number;
  /** 当前轮次：已完成的聚合轮数（创建时 0，每次聚合推进 +1）。 */
  readonly round: number;
  /** 每轮的聚合分（0–100；与轮次一一对应，最多 maxRounds 条 —— 有界）。 */
  readonly scoreHistory: readonly number[];
  /** 人审节点：converged 前必须过。 */
  readonly humanReview: ProgramHumanReview;
  /** 创建时刻（毫秒）。 */
  readonly createdAt: number;
  /** 最近一次状态变更时刻（毫秒）。 */
  readonly updatedAt: number;
}

/** 一条叶子任务的快照：id + 任务相位词（TaskStatus 原文）+ 可选的本轮分数信号。 */
export interface ProgramLeafTask {
  /** 任务 id。 */
  readonly id: string;
  /** 任务相位词（TaskStatus：queued / running / awaiting_approval / completed / failed / cancelled）。 */
  readonly state: string;
  /** 本轮分数信号（叶子的 goal 轨迹最新分；叶子没有 goal = 没有）。 */
  readonly score?: number;
}

/** 一次聚合的输入：program 当前状态 + 它全部叶子任务的快照。 */
export interface ProgramClimbInput {
  /** program 当前状态。 */
  readonly program: ProgramState;
  /** 叶子任务快照（服务层按 program_id 从任务面捞全）。 */
  readonly leafTasks: readonly ProgramLeafTask[];
}

/** 一次聚合的决策：动作 + 迁移后的 program 状态（next 恒为新对象，绝不原地改）。 */
export type ProgramDecision =
  | { readonly action: 'advance'; readonly next: ProgramState }
  | { readonly action: 'converged'; readonly next: ProgramState }
  | { readonly action: 'stalled'; readonly next: ProgramState }
  | { readonly action: 'blocked-human-review'; readonly next: ProgramState };

/** 一次聚合的动作词（轨迹行 / 日志里的 action 字段）。 */
export type ProgramAction = ProgramDecision['action'];

/** 叶子收敛的判据：任务走到 completed（SPEC 合同兑现）。failed / cancelled 是收场不是收敛。 */
export function isProgramLeafConverged(leaf: ProgramLeafTask): boolean {
  return leaf.state === 'completed';
}

/** 叶子「在爬」的判据：还没收场（queued / running / awaiting_approval —— 泵还在推它）。 */
export function isProgramLeafClimbing(leaf: ProgramLeafTask): boolean {
  return leaf.state === 'queued' || leaf.state === 'running' || leaf.state === 'awaiting_approval';
}

/**
 * 一轮的聚合分：有分可依的叶子取平均（四舍五入、夹回 0–100）；没有任何分数 ⇒ 0
 * （没有可信分数 = fail-closed，与 E15 的分数口径同源；分数不参与收敛判据）。
 */
export function aggregateProgramScore(leafTasks: readonly ProgramLeafTask[]): number {
  const scores = leafTasks
    .map((leaf) => leaf.score)
    .filter((score): score is number => typeof score === 'number' && Number.isFinite(score));
  if (scores.length === 0) return 0;
  const mean = scores.reduce((sum, score) => sum + score, 0) / scores.length;
  if (mean < 0) return 0;
  if (mean > 100) return 100;
  return Math.round(mean);
}

/** program 相位的合法化（读口 / 建档共用的小面）：词表外的值 ⇒ climbing（fail-closed 回到可推进态）。 */
export function normalizeProgramPhase(value: unknown): GoalPhase {
  return value === 'converged' || value === 'stalled' || value === 'aborted' ? value : 'climbing';
}

/** 触顶上限的合法化：非正整数 ⇒ 缺省，超上限夹回 MAX_GOAL_ROUNDS。 */
export function normalizeProgramMaxRounds(value: number | null | undefined): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) return DEFAULT_GOAL_MAX_ROUNDS;
  return Math.min(value, MAX_GOAL_ROUNDS);
}

/** goal 文本的归一：非字符串 / trim 后为空 ⇒ 拒建（返回 null）；超预算按码点截尾（不切坏代理对）。 */
export function normalizeProgramGoalText(goalText: unknown): string | null {
  if (typeof goalText !== 'string') return null;
  const trimmed = goalText.trim();
  if (trimmed.length === 0) return null;
  return trimmed;
}

/**
 * 聚合推进一轮（见文件头的优先序）。**不消费人审证据** —— 人审证据的装载与落档归服务层
 * （advance 前把 humanReview 更新进 program，这里只读它）。
 */
export function advanceProgramRound(input: ProgramClimbInput): ProgramDecision {
  const program = input.program;
  // 终态 program 不再聚合：照实重报当前相位（状态原样，绝不迁移 —— 见文件头）。
  if (program.goalPhase !== 'climbing') {
    if (program.goalPhase === 'converged') return { action: 'converged', next: program };
    return { action: 'stalled', next: program };
  }

  const leaves = input.leafTasks;
  const allConverged = leaves.length > 0 && leaves.every(isProgramLeafConverged);
  const anyClimbing = leaves.some(isProgramLeafClimbing);
  const completedRound = program.round + 1;
  const score = aggregateProgramScore(leaves);
  const reviewPassed = program.humanReview.passed === true;

  // 1. 全叶子收敛 + 人审过：program 达成（两要素缺一不可）。
  if (allConverged && reviewPassed) {
    return {
      action: 'converged',
      next: {
        ...program,
        goalPhase: 'converged',
        round: completedRound,
        scoreHistory: [...program.scoreHistory, score],
        updatedAt: program.updatedAt,
      },
    };
  }
  // 2. 全叶子收敛但人审未过：只差人点头 —— 卡在人审（phase 保持 climbing，人审过后再推进即收敛）。
  if (allConverged && !reviewPassed) {
    return {
      action: 'blocked-human-review',
      next: {
        ...program,
        round: completedRound,
        scoreHistory: [...program.scoreHistory, score],
        updatedAt: program.updatedAt,
      },
    };
  }
  // 3. 停滞：轮次触顶仍未收敛 / 未卡人审；或已无在爬叶子且又有叶子没收敛（failed / cancelled
  //    收场没人可推）—— 如实上报，不假装收敛也不空转轮次。
  const maxRounds = normalizeProgramMaxRounds(program.maxRounds);
  if (completedRound >= maxRounds || (!anyClimbing && !allConverged)) {
    return {
      action: 'stalled',
      next: {
        ...program,
        goalPhase: 'stalled',
        round: completedRound,
        scoreHistory: [...program.scoreHistory, score],
        updatedAt: program.updatedAt,
      },
    };
  }
  // 4. 正常爬山步：有叶子在爬且轮可推进。
  return {
    action: 'advance',
    next: {
      ...program,
      round: completedRound,
      scoreHistory: [...program.scoreHistory, score],
      updatedAt: program.updatedAt,
    },
  };
}

/** 外部取消（program 被人撤掉）：置 aborted，其余字段原样保留。 */
export function abortProgram(program: ProgramState): ProgramState {
  return { ...program, goalPhase: 'aborted' satisfies GoalPhase };
}

/** 一轮聚合的轨迹行（jsonl 一行一份）：round / goalVersion / score / action / leaves / converged / at。 */
export interface ProgramTrailLine {
  /** 本轮完成后的聚合轮次（从 1 起）。 */
  readonly round: number;
  /** 本轮结束时 program 的 goal 版本（W4 恒 1 —— goal 不改写；字段保留与 E15 轨迹同构）。 */
  readonly goalVersion: number;
  /** 本轮聚合分（0–100）。 */
  readonly score: number;
  /** 本轮裁决动作（advance / converged / stalled / blocked-human-review）。 */
  readonly action: string;
  /** 本轮聚合看到的叶子数。 */
  readonly leaves: number;
  /** 本轮聚合时已收敛的叶子数。 */
  readonly converged: number;
  /** 本轮聚合时刻（毫秒）。 */
  readonly at: number;
}

/** 轨迹行 → jsonl 一行（不含换行符；字段按 ProgramTrailLine 声明序固定，消费方可按位读）。 */
export function encodeProgramTrailLine(line: ProgramTrailLine): string {
  return JSON.stringify({
    round: line.round,
    goalVersion: line.goalVersion,
    score: line.score,
    action: line.action,
    leaves: line.leaves,
    converged: line.converged,
    at: line.at,
  });
}

/** jsonl 一行 → 轨迹行；形状不对（缺字段 / 类型不符）回 null，读口不抛。 */
export function decodeProgramTrailLine(raw: string): ProgramTrailLine | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const source = parsed as Record<string, unknown>;
  if (typeof source.round !== 'number' || !Number.isInteger(source.round)) return null;
  if (typeof source.goalVersion !== 'number' || !Number.isInteger(source.goalVersion)) return null;
  if (typeof source.score !== 'number' || !Number.isFinite(source.score)) return null;
  if (typeof source.action !== 'string') return null;
  if (typeof source.leaves !== 'number' || !Number.isInteger(source.leaves)) return null;
  if (typeof source.converged !== 'number' || !Number.isInteger(source.converged)) return null;
  if (typeof source.at !== 'number' || !Number.isFinite(source.at)) return null;
  return {
    round: source.round,
    goalVersion: source.goalVersion,
    score: source.score,
    action: source.action,
    leaves: source.leaves,
    converged: source.converged,
    at: source.at,
  };
}
