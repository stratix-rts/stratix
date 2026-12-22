/**
 * 文件职责：**扇出前成本预估**与**两道扇出闸**的受理面实现（@since task_1797908333930_10）。
 *
 * 背景（需求监测第 6 期 · claude-code#119320）：一次 deep research 自主拆 47 个子 agent、
 *   2571 次调用烧掉周额度 98%，**全程没有人工干预口**；民间已自制同构方案
 *   （spawn 前预估 / 累计达 80% 询问 / 单 prompt 超 5 子 agent 询问）。
 *
 * 三件事（都在**受理面**，都在执行面之外 —— spawn 那侧是 cli-transport 的活，不在本单边界）：
 *   1. **预估**：按「缓存命中 / 未命中」两档单价计价，回执回显；
 *   2. **80% 预算阈值闸**：本实例滚动窗口内累计消耗达预算 80% ⇒ 阻断并**经既有询问通道**
 *      请示 owner（副驾事件档案的 question 包 —— 升级链二级投递同一形状）；
 *   3. **超扇出闸**：单 prompt 扇出的子 agent 数超上限（缺省 5）⇒ 同一通道询问 owner。
 *
 * why 受理面定死（与 output-budget.ts 同一哲学）：预算是派单合同的一部分 —— 受理时算、
 *   落库、回执回显；进执行面再算就成了「回执说的」与「跑的」对不上。
 *
 * 禁止事项：
 *   1. **自开询问通道** —— 询问走既有副驾事件档案口（host.copilotEvents），与升级链二级
 *      投递同一条路；通道缺席时如实报 channel_unavailable，绝不假装问过了；
 *   2. **造第二本账** —— 累计消耗只经既有 usage 账本读口（host.readUsageLedger）读，
 *      预估落进同一本账（app/services/usage-ledger-node）；
 *   3. **碰任务相位语义** —— 本模块只在受理前判「派不派」，不建单、不改编组相位；
 *   4. **折算金额** —— token-only（与 usage 域既有红线一致）。
 */

import { buildEventPacket } from '../../../core/needs-you/event-packet';
import { scopeOf } from '../../../core/project/entity-scope';
import {
  buildFanoutEstimateEvent,
  DEFAULT_FANOUT_BUDGET_THRESHOLD_PERCENT,
  DEFAULT_FANOUT_MAX_SUBAGENTS,
  DEFAULT_FANOUT_UNIT_PRICES,
  detectDeclaredFanoutCount,
  estimateFanoutCost,
  evaluateFanoutBudgetGate,
  evaluateFanoutCountGate,
  type FanoutConsumptionScope,
  type FanoutConsumptionSnapshot,
  type FanoutCostEstimate,
  type FanoutCountGateDecision,
  type FanoutCountSource,
  type FanoutBudgetGateDecision,
  type FanoutUnitPrices,
} from '../../../core/usage/fanout-cost';
import type { UsageEvent } from '../../../core/usage/usage-extract';
import { createUsageLedger } from '../../../app/services/usage-ledger-node';
import { McpToolError } from '../envelope';
import { optionalBoolean, optionalInteger, optionalObject } from '../args';
import type { McpHost } from '../types';

/* ------------------------------------------------------------------ *
 * 缺省值与配置
 * ------------------------------------------------------------------ */

/**
 * 缺省预算（token）：本实例近 7 天的消耗预算。
 *
 * why 是 2.5e8：需求监测第 6 期 §5 实测「一次 deep research 拆 47 个子 agent / 2571 次调用
 *   就烧掉周额度 98%」⇒ 单个周额度的量级 ≈ 2571 次调用 × 未命中档 98k ≈ 2.5e8 token。
 *   取这个数当缺省预算 ⇒ 那个量级的一次深研**恰好**撞 80% 阈值（先请示，而不是烧穿）。
 * why 乘的是「调用次数 × 未命中档」而不是「子 agent 数 × 未命中档」：§5 的 2571 是**模型调用**
 *   次数（子 agent 内部还要调多次），是那次深研真实烧量的量级依据。
 */
export const DEFAULT_FANOUT_BUDGET_TOKENS = 250_000_000;

/**
 * 缺省滚动窗口（天）：7 天 = 一个周额度周期。
 *
 * why 是滚动窗口而不是「累计至今」：§5 的证据是**周额度**；账本按天分文件，窗口只是
 *   按同一天键过滤（不新造数据源）。累计至今会让老账把后来的单永远挡在门外。
 */
export const DEFAULT_FANOUT_BUDGET_WINDOW_DAYS = 7;

/** 部署级配置的环境变量名（派单合同之外的第二层配置面）。 */
export const FANOUT_ENV_KEYS = {
  cachedHitUnitTokens: 'STRATIX_FANOUT_UNIT_PRICE_CACHED_HIT_TOKENS',
  cacheMissUnitTokens: 'STRATIX_FANOUT_UNIT_PRICE_CACHE_MISS_TOKENS',
  budgetTokens: 'STRATIX_FANOUT_BUDGET_TOKENS',
  budgetThresholdPercent: 'STRATIX_FANOUT_BUDGET_THRESHOLD_PERCENT',
  budgetWindowDays: 'STRATIX_FANOUT_BUDGET_WINDOW_DAYS',
  maxSubagents: 'STRATIX_FANOUT_MAX_SUBAGENTS',
} as const;

/** 生效配置（受理面算闸时用的那一份）。 */
export interface FanoutCostConfig {
  /** 派单方**显式声明**的扇出条数（不给 = 由提示词扫描 / 缺省 1 决定）。 */
  readonly declaredSubagentCount: number | null;
  /** 两档单价（token / 子 agent）。 */
  readonly unitPrices: FanoutUnitPrices;
  /** 预算 token 数（0 = 80% 闸关闭）。 */
  readonly budgetTokens: number;
  /** 阈值百分比（1..100）。 */
  readonly budgetThresholdPercent: number;
  /** 滚动窗口天数。 */
  readonly budgetWindowDays: number;
  /** 超扇出上限（0 = 该闸关闭）。 */
  readonly maxSubagents: number;
  /** 逃生门：显式 true 时两道闸都放行（但留痕：warn + 回执键）。 */
  readonly allowOverrun: boolean;
}

/** 读环境变量里的整数（非法/缺省 ⇒ 回落缺省值，并留一行 warn —— 不让坏配置把派单链打死）。 */
function readEnvInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw.trim());
  if (!Number.isInteger(parsed) || parsed < 0) {
    console.warn(`[stratix_task_assign] 扇出成本配置项 ${name} 不是非负整数（${raw}）—— 按缺省值 ${fallback} 处理`);
    return fallback;
  }
  return parsed;
}

/** 派单合同里 fanout 段的合法键（未知键拒收 —— 与顶层未知字段同一纪律）。 */
const FANOUT_ARG_KEYS = [
  'subagent_count',
  'unit_price_cached_hit_tokens',
  'unit_price_cache_miss_tokens',
  'budget_tokens',
  'budget_threshold_percent',
  'budget_window_days',
  'max_subagents',
  'allow_overrun',
] as const;

/**
 * 解析派单合同里的 fanout 段（形状校验 —— 非法即 invalid_arguments 零副作用拒收）。
 *
 * why 逐项手校而不靠 schema 门：运行期 schema 门对**嵌套对象**的深度校验不保证，
 *   而「给了但形状不对」必须报错（悄悄当缺省 = 派单方以为配了、其实没生效）。
 */
export function parseFanoutArgs(
  args: Readonly<Record<string, unknown>>,
): Partial<FanoutCostConfig> {
  const raw = optionalObject(args, 'fanout');
  if (raw === undefined) return {};
  for (const key of Object.keys(raw)) {
    if (!(FANOUT_ARG_KEYS as readonly string[]).includes(key)) {
      throw new McpToolError(
        'invalid_arguments',
        `fanout 段有未知字段「${key}」—— 合法字段：${FANOUT_ARG_KEYS.join('、')}`,
        { hint: '删掉这个字段再派单；未知字段不静默忽略（配了没生效比没配更糟）' },
      );
    }
  }
  const subagentCount = optionalInteger(raw, 'subagent_count', { min: 0, max: 100_000 });
  const cachedHit = optionalInteger(raw, 'unit_price_cached_hit_tokens', { min: 0 });
  const cacheMiss = optionalInteger(raw, 'unit_price_cache_miss_tokens', { min: 0 });
  const budgetTokens = optionalInteger(raw, 'budget_tokens', { min: 0 });
  const thresholdPercent = optionalInteger(raw, 'budget_threshold_percent', { min: 1, max: 100 });
  const windowDays = optionalInteger(raw, 'budget_window_days', { min: 1, max: 365 });
  const maxSubagents = optionalInteger(raw, 'max_subagents', { min: 0, max: 100_000 });
  const allowOverrun = optionalBoolean(raw, 'allow_overrun', false);
  return {
    ...(subagentCount !== undefined ? { declaredSubagentCount: subagentCount } : {}),
    ...(cachedHit !== undefined || cacheMiss !== undefined
      ? {
          unitPrices: {
            cachedHitTokens: cachedHit ?? DEFAULT_FANOUT_UNIT_PRICES.cachedHitTokens,
            cacheMissTokens: cacheMiss ?? DEFAULT_FANOUT_UNIT_PRICES.cacheMissTokens,
          },
        }
      : {}),
    ...(budgetTokens !== undefined ? { budgetTokens } : {}),
    ...(thresholdPercent !== undefined ? { budgetThresholdPercent: thresholdPercent } : {}),
    ...(windowDays !== undefined ? { budgetWindowDays: windowDays } : {}),
    ...(maxSubagents !== undefined ? { maxSubagents } : {}),
    ...(allowOverrun ? { allowOverrun } : {}),
  };
}

/**
 * 生效配置 = 派单合同 > 环境变量 > 缺省值（三层，后层只补前层没给的）。
 */
export function resolveFanoutConfig(overrides: Partial<FanoutCostConfig>): FanoutCostConfig {
  const envPrices: FanoutUnitPrices = {
    cachedHitTokens: readEnvInt(FANOUT_ENV_KEYS.cachedHitUnitTokens, DEFAULT_FANOUT_UNIT_PRICES.cachedHitTokens),
    cacheMissTokens: readEnvInt(FANOUT_ENV_KEYS.cacheMissUnitTokens, DEFAULT_FANOUT_UNIT_PRICES.cacheMissTokens),
  };
  const unitPrices: FanoutUnitPrices = overrides.unitPrices ?? envPrices;
  return {
    declaredSubagentCount: overrides.declaredSubagentCount ?? null,
    unitPrices,
    budgetTokens:
      overrides.budgetTokens ?? readEnvInt(FANOUT_ENV_KEYS.budgetTokens, DEFAULT_FANOUT_BUDGET_TOKENS),
    budgetThresholdPercent:
      overrides.budgetThresholdPercent ??
      readEnvInt(FANOUT_ENV_KEYS.budgetThresholdPercent, DEFAULT_FANOUT_BUDGET_THRESHOLD_PERCENT),
    budgetWindowDays:
      overrides.budgetWindowDays ?? readEnvInt(FANOUT_ENV_KEYS.budgetWindowDays, DEFAULT_FANOUT_BUDGET_WINDOW_DAYS),
    maxSubagents:
      overrides.maxSubagents ?? readEnvInt(FANOUT_ENV_KEYS.maxSubagents, DEFAULT_FANOUT_MAX_SUBAGENTS),
    allowOverrun: overrides.allowOverrun ?? false,
  };
}
/* ------------------------------------------------------------------ *
 * 累计消耗读数（既有 usage 账本 —— 不新造数据源）
 * ------------------------------------------------------------------ */

/**
 * 窗口起点的**本地日零点**（毫秒）—— 与账目的天键同一把尺（本地时区 YYYY-MM-DD）。
 *
 * why 用日零点的时间戳而不是逐事件算天键：受理路径每次派单都要过一遍账本，
 *   逐事件格式化日期是纯浪费（窗口边界只算一次即可）—— 判定结果与按天键过滤**逐字等价**
 *   （事件落在哪一天由它自己的时刻决定，零点边界是同一条线）。
 * why 用日历加减日（setDate）而不是减 24h：跨夏令时后者会偏一小时，前者不会。
 */
function startOfLocalDay(now: number, daysBack: number): number {
  const date = new Date(now);
  date.setDate(date.getDate() - daysBack);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/**
 * 本实例滚动窗口内的累计 token 消耗（读既有 usage 账本）。
 *
 * 口径（与 FanoutConsumptionScope 的声明逐字一致）：
 *   - **实例归属**：事件经任务索引拿到 instanceId，与本单归属副本**双边归一**后比对
 *     （scopeOf 的 COALESCE 口径 —— 缺省 / null ⇒ 默认沙盒，与 stratix_usage_list 同尺）；
 *   - **窗口**：按本地日键过滤（近 N 天，含今天）—— 日键是 YYYY-MM-DD，字典序即时间序；
 *   - **消耗**：inputTokens + cachedTokens + outputTokens（token-only）；
 *   - **预估记录不算消耗**（带 estimate 键的事件跳过）。
 *
 * 读不到（没有读口 / 读抛错）⇒ available=false（闸按 fail-open 放行，理由见
 * evaluateFanoutBudgetGate）：坏掉的读口不该把派单链打死，真实消耗照样进账、照样查得到。
 */
export async function readInstanceConsumption(
  host: McpHost,
  instanceId: string,
  windowDays: number,
  now: number,
): Promise<{ readonly consumedTokens: number; readonly available: boolean }> {
  const readUsageLedger = host.readUsageLedger;
  if (!readUsageLedger) return { consumedTokens: 0, available: false };
  let joined: Awaited<ReturnType<NonNullable<McpHost['readUsageLedger']>>>;
  try {
    joined = await readUsageLedger();
  } catch {
    return { consumedTokens: 0, available: false };
  }
  const cutoffMs = startOfLocalDay(now, Math.max(0, windowDays - 1));
  const target = scopeOf(instanceId);
  let consumedTokens = 0;
  for (const event of joined.events) {
    if (event.estimate !== undefined) continue;
    if (event.at < cutoffMs) continue;
    const eventInstance = scopeOf(joined.taskIndex.get(event.taskId)?.instanceId ?? null);
    if (eventInstance !== target) continue;
    consumedTokens += event.inputTokens + (event.cachedTokens ?? 0) + event.outputTokens;
  }
  return { consumedTokens, available: true };
}

/* ------------------------------------------------------------------ *
 * 询问通道（既有副驾事件档案 —— 升级链二级投递同一条路）
 * ------------------------------------------------------------------ */

/** 一次询问投递的结果（回执 / 错误 details 里如实带出去）。 */
export interface FanoutInquiryResult {
  readonly delivered: boolean;
  /** 投递面结局（delivered / channel_unavailable / delivery_failed + 原因）。 */
  readonly detail: string;
}

/**
 * 经既有询问通道请示 owner（副驾事件档案的 question 包）。
 *
 * why 走这一条：询问通道是既有的 —— 副驾事件档案（host.copilotEvents）+ 升级链二级投递
 *   用的同一个口（task_question 事件包）。不自开通道、不碰任务相位、不造第二份状态。
 * why 通道缺席也**照拦**：闸的语义是「请示 owner 才放行」—— 问不出去不等于可以放行；
 *   但如实报 channel_unavailable（failed_is_truth），让调用方知道问题没送达到。
 */
export async function deliverFanoutInquiry(
  host: McpHost,
  input: {
    readonly title: string;
    readonly reason: string;
    readonly question: string;
    readonly assumption: string;
    readonly spec?: string;
    readonly now: number;
  },
): Promise<FanoutInquiryResult> {
  const port = host.copilotEvents;
  if (!port) {
    return {
      delivered: false,
      detail: 'channel_unavailable：本进程没有副驾事件档案口（host.copilotEvents 缺席），这次请示没送出去',
    };
  }
  const packet = buildEventPacket(
    {
      kind: 'task_question',
      taskId: null,
      title: input.title,
      detail: input.reason,
      question: { text: input.question, assumption: input.assumption },
      ...(input.spec !== undefined ? { spec: input.spec } : {}),
    },
    input.now,
  );
  try {
    await port.append(packet);
    return { delivered: true, detail: 'delivered：副驾事件档案（task_question 包）' };
  } catch (error) {
    return {
      delivered: false,
      detail: `delivery_failed：${error instanceof Error ? error.message : String(error)}`,
    };
  }
}/* ------------------------------------------------------------------ *
 * 闸（受理面：先问后派）
 * ------------------------------------------------------------------ */

/** 预检结论（受理面拿到的那一份；闸撞了但逃生门放行时 blockedGate 非空、overridden=true）。 */
export interface FanoutPreflightOutcome {
  /** 两档计价的那份预估。 */
  readonly estimate: FanoutCostEstimate;
  /** 扇出条数来源。 */
  readonly countSource: FanoutCountSource;
  /** 累计消耗快照（预算闸的输入）。 */
  readonly snapshot: FanoutConsumptionSnapshot;
  /** 预算闸判定。 */
  readonly budgetDecision: FanoutBudgetGateDecision;
  /** 超扇出闸判定。 */
  readonly countDecision: FanoutCountGateDecision;
  /** 生效配置。 */
  readonly config: FanoutCostConfig;
  /** 撞了哪道闸（没撞 = null）。 */
  readonly blockedGate: 'budget_threshold' | 'fanout_count' | null;
  /** 闸撞了但逃生门放行（留痕用）。 */
  readonly overridden: boolean;
}

/** 预检入参。 */
export interface FanoutPreflightInput {
  readonly host: McpHost;
  /** 任务指令原文（扇出条数扫描 + 请示时的规格摘录）。 */
  readonly prompt: string;
  /** 本单归属副本（累计消耗口径的归属方）。 */
  readonly instanceId: string;
  readonly config: FanoutCostConfig;
  /** 当前时刻（毫秒；调用方给 —— 口径统一走这一处）。 */
  readonly now: number;
}

/**
 * 扇出前成本预检（受理面）：算预估 → 撞闸就**经既有询问通道请示 owner**并阻断。
 *
 * 顺序：先超扇出闸（纯判定、零 IO）→ 再预算闸（要读账本）—— 便宜的先判，
 *   已经撞死的合同不必再读账。
 *
 * 逃生门（allow_overrun）：显式 true 时两道闸都放行，但**必须留痕** ——
 *   console.warn + 回执 fanout_gate 键（与 allowContractMismatch / allowForeign 同款纪律）。
 */
export async function runFanoutCostPreflight(
  input: FanoutPreflightInput,
): Promise<FanoutPreflightOutcome> {
  const { host, prompt, instanceId, config, now } = input;
  const declared = config.declaredSubagentCount;
  const detected = declared === null ? detectDeclaredFanoutCount(prompt) : null;
  const subagentCount = declared ?? detected ?? 1;
  const countSource: FanoutCountSource =
    declared !== null ? 'explicit' : detected !== null ? 'prompt_scan' : 'default';
  const estimate = estimateFanoutCost({
    subagentCount,
    countSource,
    unitPrices: config.unitPrices,
  });

  // ── 闸一：超扇出（纯判定、零 IO）──
  const countDecision = evaluateFanoutCountGate(subagentCount, config.maxSubagents);
  if (countDecision.action === 'block' && !config.allowOverrun) {
    const inquiry = await deliverFanoutInquiry(host, {
      title: '扇出前成本闸：单 prompt 扇出子 agent 数超上限，请示 owner',
      reason:
        `本次派单预计扇出 ${countDecision.subagentCount} 个子 agent（上限 ${countDecision.limit}）—— ` +
        `受理面阻断，请示是否放行。预估（未命中档）≈ ${estimate.estimatedCacheMissTokens} token。`,
      question:
        `本次派单预计拉起 ${countDecision.subagentCount} 个子 agent，超过上限 ${countDecision.limit} —— 是否放行？`,
      assumption:
        `若不调整：把子 agent 数压到 ${countDecision.limit} 个以内，或由派单方显式声明 allow_overrun 放行（会留痕）。`,
      spec: prompt,
      now,
    });
    throw new McpToolError(
      'invalid_arguments',
      `本次派单预计扇出 ${countDecision.subagentCount} 个子 agent（上限 ${countDecision.limit}）—— 受理面阻断，已经询问通道请示 owner`,
      {
        retryable: false,
        hint:
          `把子 agent 数压到 ${countDecision.limit} 个以内重派；或拿到 owner 裁决后带 fanout.allow_overrun=true 重派（放行会留痕）。`,
        details: {
          reason: 'fanout_limit_exceeded',
          subagentCount: countDecision.subagentCount,
          limit: countDecision.limit,
          estimate,
          inquiry,
        },
      },
    );
  }

  // ── 闸二：80% 预算阈值（要读既有 usage 账本）──
  const scope: FanoutConsumptionScope = {
    scope: 'instance',
    instanceId,
    windowDays: config.budgetWindowDays,
  };
  const consumption =
    config.budgetTokens > 0
      ? await readInstanceConsumption(host, instanceId, config.budgetWindowDays, now)
      : { consumedTokens: 0, available: false };
  const snapshot: FanoutConsumptionSnapshot = {
    scope,
    consumedTokens: consumption.consumedTokens,
    budgetTokens: config.budgetTokens,
    thresholdPercent: config.budgetThresholdPercent,
    available: consumption.available,
  };
  const budgetDecision = evaluateFanoutBudgetGate(snapshot);
  if (budgetDecision.action === 'block' && !config.allowOverrun) {
    const inquiry = await deliverFanoutInquiry(host, {
      title: '扇出前成本闸：累计消耗已达预算阈值，请示 owner',
      reason:
        `本实例近 ${config.budgetWindowDays} 天累计消耗 ${budgetDecision.consumedTokens} token ` +
        `= 预算 ${budgetDecision.budgetTokens} 的 ${(budgetDecision.ratio * 100).toFixed(1)}% ` +
        `（阈值 ${budgetDecision.thresholdPercent}%）—— 受理面阻断，请示是否放行。`,
      question:
        `本实例近 ${config.budgetWindowDays} 天已消耗 ${budgetDecision.consumedTokens} token，` +
        `达预算 ${budgetDecision.budgetTokens} 的 ${(budgetDecision.ratio * 100).toFixed(1)}% —— 是否放行本次派单？`,
      assumption:
        `若不调整：下次派单同样会被拦；可提高预算（fanout.budget_tokens）或带 fanout.allow_overrun=true 放行（会留痕）。`,
      spec: prompt,
      now,
    });
    throw new McpToolError(
      'invalid_arguments',
      `本实例近 ${config.budgetWindowDays} 天累计消耗 ${budgetDecision.consumedTokens} token，` +
        `已达预算 ${budgetDecision.budgetTokens} 的 ${(budgetDecision.ratio * 100).toFixed(1)}%` +
        `（阈值 ${budgetDecision.thresholdPercent}%）—— 受理面阻断，已经询问通道请示 owner`,
      {
        retryable: false,
        hint:
          '提高预算（fanout.budget_tokens）或拿到 owner 裁决后带 fanout.allow_overrun=true 重派（放行会留痕）；不想再用这道闸就把预算设为 0（闸关闭）。',
        details: {
          reason: 'fanout_budget_threshold_reached',
          consumedTokens: budgetDecision.consumedTokens,
          budgetTokens: budgetDecision.budgetTokens,
          thresholdPercent: budgetDecision.thresholdPercent,
          ratio: budgetDecision.ratio,
          windowDays: config.budgetWindowDays,
          estimate,
          inquiry,
        },
      },
    );
  }

  // ── 逃生门放行：留痕（warn + 回执键），但**不**再重复投递提问 ──
  //   why 不重复问：带 allow_overrun 重派这件事本身就是「派单方已拿到 owner 裁决」的动作；
  //   再投一次只会把副驾档案刷满（同一件事问两遍 = 第二份状态）。
  const blockedGate =
    countDecision.action === 'block'
      ? ('fanout_count' as const)
      : budgetDecision.action === 'block'
        ? ('budget_threshold' as const)
        : null;
  if (blockedGate !== null) {
    console.warn(
      `[stratix_task_assign] 扇出成本闸被逃生门放行（${blockedGate}）：` +
      `子 agent ${subagentCount}（上限 ${config.maxSubagents}）、` +
      `消耗 ${snapshot.consumedTokens}/${snapshot.budgetTokens} token（阈值 ${config.budgetThresholdPercent}%）—— 放行留痕`,
    );
  }
  return {
    estimate,
    countSource,
    snapshot,
    budgetDecision,
    countDecision,
    config,
    blockedGate,
    overridden: blockedGate !== null,
  };
}/* ------------------------------------------------------------------ *
 * 回执段（受理面回显：预估数字 + 累计消耗口径）
 * ------------------------------------------------------------------ */

/** 受理回执里的扇出成本段（键名用回执既有的下划线口径）。 */
export interface FanoutReceiptSection {
  readonly fanout_cost_estimate: {
    readonly subagent_count: number;
    readonly count_source: FanoutCountSource;
    readonly unit_prices: {
      readonly cached_hit_tokens: number;
      readonly cache_miss_tokens: number;
    };
    readonly estimated_cached_hit_tokens: number;
    readonly estimated_cache_miss_tokens: number;
    readonly estimated_total_tokens: number;
  };
  readonly fanout_budget: {
    readonly scope: 'instance';
    readonly instance_id: string;
    readonly window_days: number;
    readonly consumed_tokens: number;
    readonly budget_tokens: number;
    readonly threshold_percent: number;
    readonly ratio: number;
    readonly status: 'within_budget' | 'over_threshold' | 'disabled' | 'usage_unavailable';
  };
  /** 闸被逃生门放行时才带这个键（没撞闸时连键都不带）。 */
  readonly fanout_gate?: {
    readonly status: 'overridden';
    readonly gate: 'budget_threshold' | 'fanout_count';
    readonly detail: string;
  };
}

/** 预算闸状态（显式声明累计消耗口径 —— 回执里看得到「按什么口径算的」）。 */
function budgetStatus(outcome: FanoutPreflightOutcome): FanoutReceiptSection['fanout_budget']['status'] {
  if (outcome.config.budgetTokens <= 0) return 'disabled';
  if (!outcome.snapshot.available) return 'usage_unavailable';
  return outcome.budgetDecision.action === 'block' ? 'over_threshold' : 'within_budget';
}

/**
 * 受理回执的扇出成本段（预估数字**恒在** —— 派单方从回执就能看出这次大约要花多少）。
 *
 * why 恒在而不做「零命中不带键」：这一段的职责就是「把当时的预估说出口」，
 *   没有预估的回执 = 受理面什么都没说（那正是本单要补的缺口）。
 */
export function fanoutReceiptSection(outcome: FanoutPreflightOutcome): FanoutReceiptSection {
  const ratio =
    outcome.snapshot.budgetTokens > 0
      ? outcome.snapshot.consumedTokens / outcome.snapshot.budgetTokens
      : 0;
  return {
    fanout_cost_estimate: {
      subagent_count: outcome.estimate.subagentCount,
      count_source: outcome.estimate.countSource,
      unit_prices: {
        cached_hit_tokens: outcome.estimate.unitPrices.cachedHitTokens,
        cache_miss_tokens: outcome.estimate.unitPrices.cacheMissTokens,
      },
      estimated_cached_hit_tokens: outcome.estimate.estimatedCachedHitTokens,
      estimated_cache_miss_tokens: outcome.estimate.estimatedCacheMissTokens,
      estimated_total_tokens: outcome.estimate.estimatedTotalTokens,
    },
    fanout_budget: {
      scope: 'instance',
      instance_id: outcome.snapshot.scope.instanceId,
      window_days: outcome.snapshot.scope.windowDays,
      consumed_tokens: outcome.snapshot.consumedTokens,
      budget_tokens: outcome.snapshot.budgetTokens,
      threshold_percent: outcome.snapshot.thresholdPercent,
      ratio,
      status: budgetStatus(outcome),
    },
    ...(outcome.blockedGate !== null
      ? {
          fanout_gate: {
            status: 'overridden' as const,
            gate: outcome.blockedGate,
            detail:
              `闸已撞（${outcome.blockedGate}），由派单方显式 allow_overrun 放行 —— 放行留痕，账目可回查。`,
          },
        }
      : {}),
  };
}

/* ------------------------------------------------------------------ *
 * 预估落账（与实耗同一本 usage 账 —— 同一事实源）
 * ------------------------------------------------------------------ */

/**
 * 把预估记进 usage 账本（受理面落账；**失败只 warn**，绝不绑架派单主路径）。
 *
 * why 与实耗同账：读口要能回答「当时预估 vs 后续实耗」，靠的是**同一个 taskId** ——
 *   预估与实耗落同一族行（同一本账、同一个任务号），不新造第二本账。
 * why 落账失败不拦派单：落账是旁路记账（与 usage-ledger-node 同款纪律）——
 *   账写不进去不该让一条已经审过的合同派不出去（真丢了预估，回执里还写着数字）。
 */
export function appendFanoutEstimate(host: McpHost, event: UsageEvent): boolean {
  const dataDir = host.dataDir;
  if (dataDir === undefined || dataDir === '') {
    console.warn(
      '[stratix_task_assign] 扇出成本预估没落账：本进程没有落盘目录（host.dataDir 缺席）—— 回执里的预估数字仍然有效',
    );
    return false;
  }
  try {
    createUsageLedger({ dataDir }).append(event);
    return true;
  } catch (error) {
    console.warn(
      `[stratix_task_assign] 扇出成本预估落账失败（不影响主路径）：${error instanceof Error ? error.message : String(error)}`,
    );
    return false;
  }
}
/**
 * 造这次派单的**预估记录**事件（落 usage 账本；与实耗同一 taskId 串起来）。
 */
export function buildEstimateEvent(
  taskId: string,
  outcome: FanoutPreflightOutcome,
  at: number,
): UsageEvent {
  return buildFanoutEstimateEvent({ taskId, estimate: outcome.estimate, at });
}
