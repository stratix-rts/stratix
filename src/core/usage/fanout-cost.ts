/**
 * 文件职责：**扇出前成本预估**与**两道扇出闸**的纯判定（@since task_1797908333930_10）。
 *
 * 背景（需求监测第 6 期 · claude-code#119320）：一次 deep research 自主拆 47 个子 agent、
 *   2571 次调用，烧掉周额度 98%，**全程没有人工干预口**；民间已自制同构方案
 *   （spawn 前预估 / 累计达 80% 询问 / 单 prompt 超 5 子 agent 询问）。
 *   即：受理面（派单之前）既没有「这一扇出大约要花多少」的预估，也没有「烧到多少该问人」的闸。
 *
 * why 落在受理面（与输出预算 output-budget.ts 同一哲学）：预算是派单合同的一部分 ——
 *   受理时定死、落库、回执回显，执行面原样强制；进执行面再判就成了「回执说的」与「跑的」
 *   对不上。**本文件不进执行面**（spawn 那侧由 cli-transport 管，不在本单边界内）。
 *
 * 纯函数、零 IO（core 纯模块 LAW-2）：不读文件、不碰时钟、不发事件 ——
 *   「现在」与「账本快照」都由调用方给进来。
 *
 * 禁止事项：
 *   1. import 任何有运行时副作用的东西（只允许 type-only import）—— 本文件要能被纯函数层直测；
 *   2. 在这里读账本 / 投递提问 —— 那是受理面（mcp/tools/fanout-cost-preflight.ts）的事；
 *   3. 折算金额 —— token-only（不碰 costUsd，与 usage 域既有红线一致）。
 */

import type { UsageEstimate, UsageEvent } from './usage-extract';

/* ------------------------------------------------------------------ *
 * 两档单价（可配置；缺省值见下）
 * ------------------------------------------------------------------ */

/**
 * 扇出的两档单价（token / 子 agent 一次启动）。
 *
 * 缺省值 **7k（缓存命中）/ 98k（缓存未命中）** —— 量级参照需求监测第 6 期 §5 实测：
 *   3951 次子 agent 启动里 426 个字节级相同，**缓存命中只读回 7k、未命中新写 98k**。
 * why 直接取 7k / 98k 而不按 4 bytes/token 折算（1.8k / 24.5k）：
 *   §5 记的是**字节**量级，本仓账本是**token**口径；两档的**比值（98k / 7k ≈ 14×）**
 *   才是可迁移的事实，绝对值折算只是量级近似 —— 取同量级整数（保守偏高：宁可高估烧量，
 *   不可低估）能同时保住比值与量级，且两档都可配置（派单合同里逐项覆盖）。
 */
export interface FanoutUnitPrices {
  /** 缓存命中档单价（token / 子 agent 一次启动）。 */
  readonly cachedHitTokens: number;
  /** 缓存未命中档单价（token / 子 agent 一次启动）。 */
  readonly cacheMissTokens: number;
}

/** 缺省两档单价（依据见 FanoutUnitPrices 的注释）。 */
export const DEFAULT_FANOUT_UNIT_PRICES: FanoutUnitPrices = Object.freeze({
  cachedHitTokens: 7_000,
  cacheMissTokens: 98_000,
});

/* ------------------------------------------------------------------ *
 * 扇出条数（显式声明 > 提示词扫描 > 缺省 1）
 * ------------------------------------------------------------------ */

/** 扇出条数的来源（不猜来源：没声明就说「没声明」）。 */
export type FanoutCountSource = 'explicit' | 'prompt_scan' | 'default';

/** 不扇出时的条数（一条任务 = 一次 CLI 启动 = 一个「子 agent」位）。 */
export const DEFAULT_FANOUT_SUBAGENT_COUNT = 1;

/**
 * 提示词里的**显式扇出声明**扫描（窄口径、保守）。
 *
 * why 要扫：受理面拿不到 worker 内部真正会拆几个（那是执行面才知道的事），
 *   但提示词里写明的「拆 8 个子 agent」是**声明**（不是猜测）—— 扫出来就能当口径用。
 * why 窄：每条规则都要求出现**子 agent 词**（子 agent / subagent / 子代理）或 spawn 动词，
 *   「分 3 档」「跑 5 个测试」这类普通数字不会命中（宁可少扫，不要凭空造扇出）。
 * why 取最大值：提示词里多处提到条数时，最大值是最保守的那次声明。
 */
const FANOUT_DECLARATION_PATTERNS: readonly RegExp[] = [
  // 「拆 8 个子 agent」「派 6 个 subagent」「起 12 个子代理」
  /(\d+)\s*(?:个|路|批|条)\s*(?:子\s*agents?|sub-?agents?|子代理)/gi,
  // 「拆成 8 路并行」「分成 12 个子 agent」
  /(?:拆成|拆为|分成|分为)\s*(\d+)\s*(?:个|路|批|条)\s*(?:并行|子\s*agents?|sub-?agents?|子代理)/gi,
  // 「spawn 12 subagents」「fanout 30」「parallelize 8」
  /(?:spawn|fan[\s-]?out|parallel(?:ize|ise)?)\s*(\d+)/gi,
  // 「并行 8 个 agent」
  /并行\s*(\d+)\s*(?:个|路|批|条)?\s*(?:子\s*agents?|sub-?agents?|子代理|agents?)/gi,
];

/**
 * 提示词里扫到的显式扇出条数（没扫到 ⇒ null = 「没声明」，不是「声明了 0 个」）。
 *
 * @param prompt 任务指令原文（受理面拿到的第一手形状）
 */
export function detectDeclaredFanoutCount(prompt: string): number | null {
  let max: number | null = null;
  for (const pattern of FANOUT_DECLARATION_PATTERNS) {
    // 正则带 g 标志 ⇒ 复用前先归零（lastIndex 残留会让第二次扫描少扫一段）。
    pattern.lastIndex = 0;
    let match = pattern.exec(prompt);
    while (match !== null) {
      const count = Number(match[1]);
      if (Number.isInteger(count) && count > 0 && (max === null || count > max)) max = count;
      match = pattern.exec(prompt);
    }
  }
  return max;
};

/* ------------------------------------------------------------------ *
 * 预估（两档计价）
 * ------------------------------------------------------------------ */

/** 一份扇出前成本预估（受理面算出来、随回执回显、落进 usage 账本）。 */
export interface FanoutCostEstimate {
  /** 本次预计拉起的子 agent 条数（1 = 不扇出）。 */
  readonly subagentCount: number;
  /** 条数来源（explicit / prompt_scan / default）。 */
  readonly countSource: FanoutCountSource;
  /** 两档单价（token / 子 agent）。 */
  readonly unitPrices: FanoutUnitPrices;
  /** 命中档合计预估（条数 × 命中档单价）。 */
  readonly estimatedCachedHitTokens: number;
  /** 未命中档合计预估（条数 × 未命中档单价）。 */
  readonly estimatedCacheMissTokens: number;
  /** 保守口径的预估总量（= 未命中档合计）。 */
  readonly estimatedTotalTokens: number;
}

/** 预估入参（纯函数：同样的入参必得同样的结论）。 */
export interface FanoutCostEstimateInput {
  /** 扇出条数（≥ 0 的整数；0 视作 1 —— 「派 0 个」不是合同形状）。 */
  readonly subagentCount: number;
  /** 条数来源（调用方判的：显式声明 / 提示词扫描 / 缺省）。 */
  readonly countSource: FanoutCountSource;
  /** 两档单价（不给 ⇒ 缺省值）。 */
  readonly unitPrices?: FanoutUnitPrices;
}

/**
 * 扇出前成本预估（两档分别计价 —— 纯函数、零 IO）。
 *
 * why 两档都给而不是给一个数：缓存命中与否在受理面**不可知**（那是执行面才知道的事），
 *   给一个数就等于替它猜。给两档 = 把「可能花多少」的两条边说清楚，
 *   其中「总数」取未命中档（保守上限：宁可高估烧量）。
 */
export function estimateFanoutCost(input: FanoutCostEstimateInput): FanoutCostEstimate {
  const prices = input.unitPrices ?? DEFAULT_FANOUT_UNIT_PRICES;
  const count =
    Number.isInteger(input.subagentCount) && input.subagentCount > 0
      ? input.subagentCount
      : DEFAULT_FANOUT_SUBAGENT_COUNT;
  const estimatedCachedHitTokens = count * prices.cachedHitTokens;
  const estimatedCacheMissTokens = count * prices.cacheMissTokens;
  return {
    subagentCount: count,
    countSource: input.countSource,
    unitPrices: prices,
    estimatedCachedHitTokens,
    estimatedCacheMissTokens,
    estimatedTotalTokens: estimatedCacheMissTokens,
  };
}

/* ------------------------------------------------------------------ *
 * 闸一：累计消耗达预算阈值（80%）
 * ------------------------------------------------------------------ */

/** 缺省阈值百分比（80% —— owner 拍板口径：达 80% 即请示，不再继续烧）。 */
export const DEFAULT_FANOUT_BUDGET_THRESHOLD_PERCENT = 80;

/**
 * 累计消耗口径（**显式声明**：本实例近 N 天的 token 累计消耗）。
 *
 * 口径三句话（受理面显式声明，不含糊）：
 *   1. **实例口径**（不是项目口径）：受理面握得住的是副本（显式 instance / 角色归属副本），
 *      项目 id 要经 workspaces.json 第二跳 —— 缺维就归 (unknown)，闸会算不准；
 *   2. **滚动窗口**（近 N 天，缺省 7 天 = 一个周额度周期）：账本是天键文件，窗口只是
 *      按同一天键过滤 —— 不新造数据源；
 *   3. **token-only**：消耗 = inputTokens + cachedTokens + outputTokens 之和（不折算金额）。
 */
export interface FanoutConsumptionScope {
  /** 口径名（固定 instance —— 口径要显式声明，不含糊）。 */
  readonly scope: 'instance';
  /** 归属副本 id。 */
  readonly instanceId: string;
  /** 滚动窗口天数（近 N 天，含今天）。 */
  readonly windowDays: number;
}

/** 累计消耗快照（闸的输入；读数来自既有 usage 账本）。 */
export interface FanoutConsumptionSnapshot {
  readonly scope: FanoutConsumptionScope;
  /** 窗口内累计 token 消耗（input + cached + output）。 */
  readonly consumedTokens: number;
  /** 预算 token 数（0 = 闸关闭）。 */
  readonly budgetTokens: number;
  /** 阈值百分比（1..100）。 */
  readonly thresholdPercent: number;
  /** 读数是否可用（false = 本进程没有账目读口 ⇒ 按「读不到 = 没发生过」放行）。 */
  readonly available: boolean;
}

/** 闸的判定结论。 */
export type FanoutBudgetGateDecision =
  | { readonly action: 'allow'; readonly reason: 'within_budget' | 'gate_disabled' | 'usage_unavailable' }
  | {
      readonly action: 'block';
      readonly reason: 'budget_threshold_reached';
      readonly consumedTokens: number;
      readonly budgetTokens: number;
      readonly thresholdPercent: number;
      /** 消耗占预算的比例（预算为 0 时为 0）。 */
      readonly ratio: number;
    };

/**
 * 预算阈值闸判定（纯函数）：达阈值 ⇒ 阻断（受理面再经既有询问通道请示 owner）。
 *
 * 边界：
 *   - 闸关闭（budgetTokens = 0）⇒ 放行（阈值**可关**）；
 *   - 读不到账目（available = false）⇒ 放行（fail-open：读口坏掉不该把派单链打死 ——
 *     与既有读口纪律同款；真实消耗照样进账、照样在 stratix_usage_list 里查得到）；
 *   - 达阈值用 **≥**（恰在 80% 也算达阈 —— 阈值是「到」不是「过」）。
 */
export function evaluateFanoutBudgetGate(
  snapshot: FanoutConsumptionSnapshot,
): FanoutBudgetGateDecision {
  if (snapshot.budgetTokens <= 0) return { action: 'allow', reason: 'gate_disabled' };
  if (!snapshot.available) return { action: 'allow', reason: 'usage_unavailable' };
  const ratio = snapshot.consumedTokens / snapshot.budgetTokens;
  const threshold = snapshot.thresholdPercent / 100;
  if (ratio >= threshold) {
    return {
      action: 'block',
      reason: 'budget_threshold_reached',
      consumedTokens: snapshot.consumedTokens,
      budgetTokens: snapshot.budgetTokens,
      thresholdPercent: snapshot.thresholdPercent,
      ratio,
    };
  }
  return { action: 'allow', reason: 'within_budget' };
}

/* ------------------------------------------------------------------ *
 * 闸二：单 prompt 扇出子 agent 数超限
 * ------------------------------------------------------------------ */

/**
 * 缺省超扇出上限（5）—— 参照民间方案「单 prompt 超 5 子 agent 询问」（需求监测第 6 期 §5）。
 * why 5 而不是更大：民间方案是**已被真实烧量事故逼出来的**阈值，不是拍的；
 *   它可配置（派单合同里逐单覆盖，0 = 闸关闭）。
 */
export const DEFAULT_FANOUT_MAX_SUBAGENTS = 5;

/** 超扇出闸的判定结论。 */
export type FanoutCountGateDecision =
  | { readonly action: 'allow'; readonly reason: 'within_limit' | 'gate_disabled' }
  | {
      readonly action: 'block';
      readonly reason: 'fanout_limit_exceeded';
      readonly subagentCount: number;
      readonly limit: number;
    };

/**
 * 超扇出闸判定（纯函数）：扇出条数 **>** 上限 ⇒ 询问 owner（与预算闸同一通道）。
 * why 是「>」不是「≥」：上限 5 意味着「5 个子 agent 照放、6 个才问」——
 *   与民间方案「超 5 子 agent 询问」逐字一致。
 */
export function evaluateFanoutCountGate(
  subagentCount: number,
  limit: number,
): FanoutCountGateDecision {
  if (limit <= 0) return { action: 'allow', reason: 'gate_disabled' };
  if (subagentCount > limit) {
    return { action: 'block', reason: 'fanout_limit_exceeded', subagentCount, limit };
  }
  return { action: 'allow', reason: 'within_limit' };
}

/* ------------------------------------------------------------------ *
 * 预估事件（落 usage 账本 —— 与实耗同一本账、同一族行）
 * ------------------------------------------------------------------ */

/** 预估事件的入参。 */
export interface FanoutEstimateEventInput {
  /** 预估所属的任务号（派单建单后才有 —— 预估随那张单落账）。 */
  readonly taskId: string;
  /** 预估本体。 */
  readonly estimate: FanoutCostEstimate;
  /** 落账时刻（毫秒；调用方给 —— core 不碰时钟）。 */
  readonly at: number;
}

/**
 * 造一条**预估记录**事件（落 usage 账本）。
 *
 * why token 数是 0：这条事件记的是**预估**，不是消耗 —— 消耗由班次收尾那条真事件记；
 *   两者的关系靠**同一个 taskId** 串起来（读口据此回答「当时预估 vs 后续实耗」）。
 * why round = 0：班次轮次从 1 起（真事件），0 是「还没开跑」的占位 —— 不占班次号。
 */
export function buildFanoutEstimateEvent(input: FanoutEstimateEventInput): UsageEvent {
  const estimate: UsageEstimate = {
    subagentCount: input.estimate.subagentCount,
    countSource: input.estimate.countSource,
    cachedHitUnitTokens: input.estimate.unitPrices.cachedHitTokens,
    cacheMissUnitTokens: input.estimate.unitPrices.cacheMissTokens,
    estimatedCachedHitTokens: input.estimate.estimatedCachedHitTokens,
    estimatedCacheMissTokens: input.estimate.estimatedCacheMissTokens,
    estimatedTotalTokens: input.estimate.estimatedTotalTokens,
  };
  return {
    taskId: input.taskId,
    round: 0,
    inputTokens: 0,
    outputTokens: 0,
    at: input.at,
    estimate,
  };
}
