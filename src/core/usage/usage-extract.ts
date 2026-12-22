/**
 * 文件职责：**L2 usage 事件的抽取与聚合纯模型**（SAC L2，PLATFORM-DESIGN §6.2 上下文经济域
 *   第二步）—— 四件事：
 *   ① `extractUsageFromResult`：从班次结果对象抽取一份 token 用量事件（UsageEvent）——
 *      字段名 tolerant（openclaw exec 信封的 `usage.input / output / cacheRead` 驼峰形与
 *      CC 的 `input_tokens / cache_read_input_tokens / output_tokens` 下划线形都认）；
 *      读不到必需字段回 null 不报错（采集在引擎侧读班次结果，不要求 worker 改任何行为）；
 *   ② `summarizeUsage`：按池 / 模型 / 天聚合的只读读口（纯函数）——
 *      totalInput / totalCached / totalOutput / cachedRatio + 分组明细；
 *   ③ `usageDayKey`：班次时刻 → 账目文件名的一天键（`YYYY-MM-DD`，本地时区）——
 *      落账方（usage-ledger-node）与 byDay 聚合共用同一份，日期边界才不会两把尺；
 *   ④ `coerceUsageEvent`：jsonl 行读回的 tolerant 校验（读口与救场 CLI 共用，读口不抛）。
 * 输入：班次结果对象（现有解析处拿到的形状）/ UsageEvent 列表 / 时刻戳。
 * 输出：UsageEvent / 聚合摘要 / 日期键。
 * 禁止事项：
 *   1. **任何 import** —— 本文件是 core 纯模块（LAW-2 零 IO），同时也是救场 CLI
 *      （scripts/stratix-usage.mjs）经 node 类型剥离直接加载的唯一聚合真相：
 *      加一条相对 import（无扩展名）CLI 就挂，加一条 node 内置依赖 CLI 就不再是纯映射；
 *   2. 在这里做 IO / 摸时钟 / 生成随机数 —— `at` 由调用方给，这里只消费；
 *   3. 编造缺字段 —— 读不到就是 null / 省略可选字段，不拿 0 冒充「读到了零」；
 *   4. 把缓存写入当缓存命中 —— cachedTokens 只收 cache read / cache hit 一族，
 *      `cache_creation_*` / `cacheWrite` 是写入，混进来会把 E14 的命中率做假。
 *
 * @since SAC L2（usage 事件：班次 usage 抽取落账 + 汇总读口；合同
 *        designs-2026-12-09/sac/specs/L2-usage-events.md）。
 */

// ============================================================================
// 事件（合同面）
// ============================================================================

/**
 * 一条班次 token 用量事件（SPEC 合同形状；`pool` 是本仓补的可选字段，见下）。
 * 计数全部来自 CLI 自报（引擎只搬运不估算）：
 *   - `inputTokens`：未命中缓存的输入 token（openclaw `usage.input` / CC `input_tokens`）；
 *   - `cachedTokens`：缓存命中部分（E14 经济的核心指标；openclaw `usage.cacheRead` /
 *     CC `cache_read_input_tokens`）；读不到省略；
 *   - `outputTokens`：输出 token。
 * `pool`（本仓补充，SPEC 未列）：worker 池名 —— SPEC 的聚合读口带 `byPool`，事件上没有池就没法按池聚；
 *   挂接点（wake 路径）手里现成有 `plan.worker.pool`，可选带上，读不到省略（旧账目行没有也能读）。
 */
export interface UsageEvent {
  readonly taskId: string;
  readonly round: number;
  /** 模型（从班次结果读，读不到省略；挂接点可给配置侧的模型兜底）。 */
  readonly model?: string;
  /** worker 池名（挂接点补给 byPool 用；读不到省略）。 */
  readonly pool?: string;
  readonly inputTokens: number;
  /** 缓存命中部分（只收 cache read 一族；cache 写入不算 —— 见文件头禁止事项 4）。 */
  readonly cachedTokens?: number;
  readonly outputTokens: number;
  readonly at: number;
  /**
   * **扇出前成本预估**（受理面在派单受理前算的那份；@since task_1797908333930_10）。
   *
   * why 挂在事件上而不是另开一本账：账本已经是用量事实源（「同一事实源」纪律）——
   *   预估与实耗落**同一行族**（同 taskId、同一天键），读口才能直接回答
   *   「当时预估 vs 后续实耗」。带这个键的事件是**预估记录**，不是消耗记录：
   *   聚合实耗时跳过它（见 summarizeUsage / summarizeUsageByDimensions）——
   *   否则「事件条数」会被预估记录撑大（那条数是班次数，不是派单次数）。
   */
  readonly estimate?: UsageEstimate;
}

/**
 * 一份扇出前成本预估（两档单价 × 扇出条数）。
 *
 * 口径（受理面定死、落库、回执回显 —— 与输出预算同一哲学）：
 *   - **两档单价**：cachedHitUnitTokens（缓存命中）/ cacheMissUnitTokens（缓存未命中）；
 *     缺省 7k / 98k token（依据见 tools/fanout-cost-preflight.ts 的缺省值注释）；
 *   - **扇出条数**：subagentCount（1 = 不扇出）；countSource 记这条数从哪来
 *     （explicit = 派单方显式声明；prompt_scan = 提示词里扫到的显式扇出声明；
 *     default = 没有声明，按 1 记）—— 不猜、不把「没声明」说成「声明了 1 个」；
 *   - **两档合计**：estimatedCachedHitTokens（全命中档）与 estimatedCacheMissTokens
 *     （全未命中档）；estimatedTotalTokens = 保守口径（取未命中档）。
 *
 * token-only：不折算金额（与 usage 域既有红线一致）。
 */
export interface UsageEstimate {
  readonly subagentCount: number;
  readonly countSource: 'explicit' | 'prompt_scan' | 'default';
  readonly cachedHitUnitTokens: number;
  readonly cacheMissUnitTokens: number;
  readonly estimatedCachedHitTokens: number;
  readonly estimatedCacheMissTokens: number;
  readonly estimatedTotalTokens: number;
}

/** 抽取上下文（SPEC：taskId / round / at 必给；model / pool 是本仓补的可选兜底）。 */
export interface UsageExtractContext {
  readonly taskId: string;
  readonly round: number;
  readonly at: number;
  /** 配置侧模型兜底（班次结果里没有 model 时用它；两处都没有 ⇒ 事件省略 model）。 */
  readonly model?: string;
  /** worker 池名（写进事件，byPool 聚合用；不给 ⇒ 事件省略 pool）。 */
  readonly pool?: string;
}

// ============================================================================
// 抽取（tolerant 字段映射）
// ============================================================================

/** inputTokens 认的字段名（驼峰 / 下划线 / 别名，按序取第一个合法值）。 */
const INPUT_KEYS = ['inputTokens', 'input_tokens', 'input', 'promptTokens', 'prompt_tokens'] as const;

/** outputTokens 认的字段名。 */
const OUTPUT_KEYS = ['outputTokens', 'output_tokens', 'output', 'completionTokens', 'completion_tokens'] as const;

/**
 * cachedTokens 认的字段名 —— **只收缓存命中一族**（cache read / cache hit / cached）；
 * `cache_creation_*` / `cacheWrite` 是写入，故意不在表里（文件头禁止事项 4）。
 */
const CACHED_KEYS = [
  'cachedTokens',
  'cached_tokens',
  'cacheReadInputTokens',
  'cache_read_input_tokens',
  'cacheRead',
  'cache_read',
  'cacheReadTokens',
  'cache_read_tokens',
] as const;

/** 结果对象里的 usage 挂点：信封是 `usage`，个别形状直接把计数摊在顶层 —— 两处都试。 */
const USAGE_RECORD_KEYS = ['usage', 'tokens'] as const;

/** 严判「非负有限数」：负数 / NaN / Infinity / 字符串数字一律不算（不猜、不换算）。 */
function asNonNegativeFinite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/** 判「素对象」（数组 / null / 标量都不算 —— 抽取只认键值形）。 */
function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** 按字段名清单取第一个合法的非负有限数；都不合法 ⇒ null。 */
function pickNumber(record: Record<string, unknown>, keys: readonly string[]): number | null {
  for (const key of keys) {
    const value = asNonNegativeFinite(record[key]);
    if (value !== null) return value;
  }
  return null;
}

/** 取第一个非空字符串（trim 后仍有内容才算）。 */
function pickString(source: readonly (Record<string, unknown> | null)[], keys: readonly string[]): string | null {
  for (const record of source) {
    if (record === null) continue;
    for (const key of keys) {
      const value = record[key];
      if (typeof value === 'string' && value.trim().length > 0) return value.trim();
    }
  }
  return null;
}

/**
 * 从班次结果对象抽取一份 usage 事件（**纯函数**；读不到必需字段回 null 不报错）。
 *
 * 口径（SPEC「具体以现场为准」的落法 —— 现场两处形状都认）：
 *   - openclaw exec 信封（wake 路径的班次结果）：顶层 `usage` 是
 *     `{ input, output, cacheRead, cacheWrite, totalTokens, … }` 驼峰形（2026-12-11 对着已装
 *     openclaw 2026.12.1 的 dist 核过），模型在信封顶层 `model`；
 *   - CC 形状：`usage.input_tokens / cache_read_input_tokens / output_tokens` 下划线形。
 * 必需字段 = inputTokens + outputTokens（缺 / 负 / NaN ⇒ 整个 null —— 不拿半个事件冒充一份用量）；
 * cachedTokens 是可选字段：读不到就省略（负 / NaN 同样当没给）。
 */
export const extractUsageFromResult = (
  result: unknown,
  ctx: UsageExtractContext
): UsageEvent | null => {
  const resultRecord = asRecord(result);
  if (resultRecord === null) return null;
  // usage 挂点：信封形的 `usage` / `tokens` 子对象优先；都没有再把结果本身当计数字面试一遍。
  let usageRecord: Record<string, unknown> | null = null;
  for (const key of USAGE_RECORD_KEYS) {
    const candidate = asRecord(resultRecord[key]);
    if (candidate !== null) {
      usageRecord = candidate;
      break;
    }
  }
  // 计数字段的取法：usage 子对象优先，子对象里没有该字段再退回结果顶层（信封形与摊平形都认）。
  const pickToken = (keys: readonly string[]): number | null =>
    pickNumber(usageRecord ?? resultRecord, keys) ??
    (usageRecord !== null ? pickNumber(resultRecord, keys) : null);
  const inputTokens = pickToken(INPUT_KEYS);
  const outputTokens = pickToken(OUTPUT_KEYS);
  if (inputTokens === null || outputTokens === null) return null;
  const cachedTokens = pickToken(CACHED_KEYS);
  const model = pickString([resultRecord, usageRecord], ['model']);
  return {
    taskId: ctx.taskId,
    round: ctx.round,
    ...(model !== null ? { model } : ctx.model !== undefined ? { model: ctx.model } : {}),
    ...(ctx.pool !== undefined ? { pool: ctx.pool } : {}),
    inputTokens,
    ...(cachedTokens !== null ? { cachedTokens } : {}),
    outputTokens,
    at: ctx.at,
  };
};

// ============================================================================
// 聚合读口（纯函数）
// ============================================================================

/** 聚合选项（SPEC：byModel / byDay / byPool；都不开 ⇒ 只有总计没有分组）。 */
export interface UsageSummaryOptions {
  readonly byModel?: boolean;
  readonly byDay?: boolean;
  readonly byPool?: boolean;
}

/** 分组种类（groups 里每条带 kind，多种分组并存时顺序 = model → day → pool，键名升序）。 */
export type UsageGroupKind = 'model' | 'day' | 'pool';

/** 一组聚合（kind + 键 + 该组的计数与命中率）。 */
export interface UsageSummaryGroup {
  readonly kind: UsageGroupKind;
  readonly key: string;
  /** 该组的事件条数（≈ 班次数）。 */
  readonly count: number;
  readonly totalInput: number;
  readonly totalCached: number;
  readonly totalOutput: number;
  readonly cachedRatio: number;
}

/** 聚合摘要：总计 + 分组明细（cachedRatio 零事件时定义为 0，不产 NaN）。 */
export interface UsageSummary {
  readonly count: number;
  readonly totalInput: number;
  readonly totalCached: number;
  readonly totalOutput: number;
  readonly cachedRatio: number;
  readonly groups: readonly UsageSummaryGroup[];
}

/**
 * 缓存命中率（cachedRatio 的唯一定义）：命中 /（未命中输入 + 命中）。
 * 分母 0（零事件或两计数全 0）⇒ 0 —— 不产 NaN（SPEC 点名的零除边界）。
 */
export function cachedRatioOf(totalInput: number, totalCached: number): number {
  const prompt = totalInput + totalCached;
  return prompt > 0 ? totalCached / prompt : 0;
}

/** 班次时刻 → 账目文件名的一天键（本地时区 `YYYY-MM-DD`；落账与 byDay 聚合共用）。 */
export function usageDayKey(at: number): string {
  const date = new Date(at);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

/** 无分组键的占位（model / pool 没带的事件聚进它 —— 不丢数，也不编一个模型名）。 */
export const USAGE_UNGROUPED_KEY = '(unknown)';

/**
 * 聚合（**纯函数**）：总计恒给；分组按选项开（不开 ⇒ groups 空）。
 * 事件顺序不影响结果：组内数字是加总，组间按键名升序 —— 同输入同输出（快照测试的前提）。
 */
export function summarizeUsage(
  events: readonly UsageEvent[],
  options: UsageSummaryOptions = {}
): UsageSummary {
  let totalInput = 0;
  let totalCached = 0;
  let totalOutput = 0;
  const byKind = new Map<UsageGroupKind, Map<string, UsageSummaryGroup>>();
  const groupFor = (kind: UsageGroupKind): Map<string, UsageSummaryGroup> => {
    let groups = byKind.get(kind);
    if (groups === undefined) {
      groups = new Map<string, UsageSummaryGroup>();
      byKind.set(kind, groups);
    }
    return groups;
  };
  const wantModel = options.byModel === true;
  const wantDay = options.byDay === true;
  const wantPool = options.byPool === true;
  for (const event of events) {
    // 预估记录不是消耗（@since task_1797908333930_10）：带 estimate 键的事件跳过 ——
    //   否则「事件条数」会被预估撑大（那条数是班次数，不是派单次数）。
    if (event.estimate !== undefined) continue;
    totalInput += event.inputTokens;
    totalCached += event.cachedTokens ?? 0;
    totalOutput += event.outputTokens;
    const entries: readonly (readonly [UsageGroupKind, string])[] = [
      ...(wantModel ? [['model', event.model ?? USAGE_UNGROUPED_KEY] as const] : []),
      ...(wantDay ? [['day', usageDayKey(event.at)] as const] : []),
      ...(wantPool ? [['pool', event.pool ?? USAGE_UNGROUPED_KEY] as const] : []),
    ];
    for (const [kind, key] of entries) {
      const groups = groupFor(kind);
      const existing = groups.get(key);
      if (existing === undefined) {
        groups.set(key, {
          kind,
          key,
          count: 1,
          totalInput: event.inputTokens,
          totalCached: event.cachedTokens ?? 0,
          totalOutput: event.outputTokens,
          cachedRatio: cachedRatioOf(event.inputTokens, event.cachedTokens ?? 0),
        });
        continue;
      }
      const totalInputNext = existing.totalInput + event.inputTokens;
      const totalCachedNext = existing.totalCached + (event.cachedTokens ?? 0);
      groups.set(key, {
        ...existing,
        count: existing.count + 1,
        totalInput: totalInputNext,
        totalCached: totalCachedNext,
        totalOutput: existing.totalOutput + event.outputTokens,
        cachedRatio: cachedRatioOf(totalInputNext, totalCachedNext),
      });
    }
  }
  const kindOrder: readonly UsageGroupKind[] = ['model', 'day', 'pool'];
  const groups: UsageSummaryGroup[] = [];
  for (const kind of kindOrder) {
    const map = byKind.get(kind);
    if (map === undefined) continue;
    for (const key of [...map.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
      groups.push(map.get(key) as UsageSummaryGroup);
    }
  }
  return {
    count: events.length,
    totalInput,
    totalCached,
    totalOutput,
    cachedRatio: cachedRatioOf(totalInput, totalCached),
    groups,
  };
}

// ============================================================================
// 账目行读回（tolerant coerce —— 读口与救场 CLI 共用，读口不抛）
// ============================================================================

/**
 * jsonl 行 parse 出来的值 → UsageEvent（写入口径的反向校验；不合法 ⇒ null，调用方跳行）。
 * 必需字段 = taskId（非空串）/ round / inputTokens / outputTokens / at（全是非负有限数）；
 * model / pool / cachedTokens 可选（有就带，非法就丢 —— 旧行 / 半行都不炸读口）。
 */
/** 预估段的 countSource 词表（读回只认这三个取值；别的按 default 记 —— 不猜来源）。 */
const ESTIMATE_COUNT_SOURCES = ['explicit', 'prompt_scan', 'default'] as const;

/**
 * 预估段读回（tolerant）：形状不对 ⇒ 整段当没给（不因为预估坏了一行就丢掉那条用量）。
 * why 这么-tolerant：预估段是**旁挂**在用量事件上的补充事实 —— 它坏了，那条用量还是用量。
 */
function coerceUsageEstimate(value: unknown): UsageEstimate | null {
  const record = asRecord(value);
  if (record === null) return null;
  const subagentCount = asNonNegativeFinite(record.subagentCount);
  const cachedHitUnitTokens = asNonNegativeFinite(record.cachedHitUnitTokens);
  const cacheMissUnitTokens = asNonNegativeFinite(record.cacheMissUnitTokens);
  const estimatedCachedHitTokens = asNonNegativeFinite(record.estimatedCachedHitTokens);
  const estimatedCacheMissTokens = asNonNegativeFinite(record.estimatedCacheMissTokens);
  const estimatedTotalTokens = asNonNegativeFinite(record.estimatedTotalTokens);
  if (
    subagentCount === null ||
    cachedHitUnitTokens === null ||
    cacheMissUnitTokens === null ||
    estimatedCachedHitTokens === null ||
    estimatedCacheMissTokens === null ||
    estimatedTotalTokens === null
  ) return null;
  const countSource =
    ESTIMATE_COUNT_SOURCES.find((item) => item === record.countSource) ?? 'default';
  return {
    subagentCount,
    countSource,
    cachedHitUnitTokens,
    cacheMissUnitTokens,
    estimatedCachedHitTokens,
    estimatedCacheMissTokens,
    estimatedTotalTokens,
  };
}

export function coerceUsageEvent(value: unknown): UsageEvent | null {
  const record = asRecord(value);
  if (record === null) return null;
  const taskId = record.taskId;
  if (typeof taskId !== 'string' || taskId.length === 0) return null;
  const round = asNonNegativeFinite(record.round);
  const inputTokens = asNonNegativeFinite(record.inputTokens);
  const outputTokens = asNonNegativeFinite(record.outputTokens);
  const at = asNonNegativeFinite(record.at);
  if (round === null || inputTokens === null || outputTokens === null || at === null) return null;
  const model = typeof record.model === 'string' && record.model.length > 0 ? record.model : undefined;
  const pool = typeof record.pool === 'string' && record.pool.length > 0 ? record.pool : undefined;
  const cachedTokens = asNonNegativeFinite(record.cachedTokens);
  const estimate = coerceUsageEstimate(record.estimate);
  return {
    taskId,
    round,
    ...(model !== undefined ? { model } : {}),
    ...(pool !== undefined ? { pool } : {}),
    inputTokens,
    ...(cachedTokens !== null ? { cachedTokens } : {}),
    outputTokens,
    at,
    ...(estimate !== null ? { estimate } : {}),
  };
}
