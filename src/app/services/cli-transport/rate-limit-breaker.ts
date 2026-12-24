/**
 * 文件职责：上游限流的**纯策略**（分类 + 恢复时间解析）—— 不含 IO、不含状态机。
 *   契约依据：task_248（MiniMax 5 小时滚动配额的分类与恢复感知）。
 * 输入：一组「证据」（结构化数值码 / 结构化类型码 / 错误语境文本）与一组恢复时间候选。
 * 输出：`RateLimitKind`（transient / quota_exhausted）与 `QuotaRecovery`（冷却时长 + 来源）。
 *   另含**配额分组配置**的纯解析（`parseRateLimitQuotaGroups`）—— 纯函数，不读 env。
 *   另含**数值码采集**（`extractParenthesizedCodes`，@since mission_1796622577507_9 自 adapters/minimax.ts
 *   挪到分类器旁边）—— 纯函数；证据采集器只有这一份，各家 adapter 一处 import。
 * 禁止事项：
 *   1. 在这里 spawn 进程 / 读时钟 —— 本文件是**纯函数**（时钟由调用方注入）；
 *   2. 在这里记状态 —— 状态机在 task-service.ts 的熔断器里（复用 task_246/247 的那一个）；
 *   3. 编造精确的恢复时刻 —— 上游没给就是「未知」，走**可审计的保守默认窗口**。
 *
 * ============ 分类口径（宁窄勿宽）============
 *   `quota_exhausted`（配额耗尽 —— 走长窗口）：
 *     - 厂商配额码 **2056**（MiniMax Token Plan 用量上限）；
 *     - 结构化类型/码语义明确是配额耗尽（quota_exhausted / insufficient_quota / usage_limit_reached …）；
 *     - 错误语境文本里**同时**出现「配额/用量/额度语义」与「耗尽/超限语义」
 *       （例：`429 已达到 Token Plan 用量上限`）—— 只有裸 `quota` / 裸 `429` **不构成**配额信号。
 *   `transient`（普通限流 —— 保留短退避 + Retry-After）：
 *     - 结构化 429 / rate_limit_error / 终局 `API Error: ... (429)` 等**没有**配额语义的上游限流。
 *
 * ============ 恢复时间优先级（高 → 低）============
 *   1. 上游明确的 `resetAt`（绝对时刻）—— 精确到点，最高优先；
 *   2. 上游明确的 `retryAfterMs`（相对等待）；
 *   3. 调用方 / 配置明确给出的恢复时长（`quotaCooldownMs`）；
 *   4. **有界默认策略**（本文件的常量）—— 上游没给 ⇒ 恢复时间**未知**（source=default_unknown），
 *      用保守默认窗口兜底；**不编造**精确 resetAt。
 *
 * ============ owner 事实（唯一可引用的上游事实）============
 *   MiniMax 的 Token Plan 采用 **5 小时滚动窗口**（窗口随用量滚动，不是固定整点重置）。
 *   ⇒ 那是**额度周期**，不是「冷却该等多久」的依据 —— 未知恢复时间时的保守默认窗口
 *     取 **45 分钟**（见 RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS，与组合根 env 口同源）。
 *   ⚠️ 某次事故的「约 10:04 恢复」只是**那一次**的事实，**禁止**写进任何常量或注释当依据。
 *
 * @since task_248
 */

import type { AgentKind } from '../../../core/types';

import type { RateLimitKind } from './transport';

// ============================================================================
// 分类
// ============================================================================

/**
 * MiniMax Token Plan 用量上限的厂商码（2056）。
 *
 * why 只有一个码：配额耗尽与普通限流的**处置完全不同**（长窗口 vs 短退避），
 *   误判会把通道封几小时（普通 429）或放行耗尽额度（误当普通限流只等 60s）。
 *   形状说明：2056 可能出现在 `error.code` / `error.status` / `api_error_status` /
 *   `base_resp.status_code` 等位置（候选字段集合见 adapters/claude.ts）——
 *   **未经真机实证**，属「合同给定的语义 + 保守字段集合」，见交付报告的未验证项。
 */
export const QUOTA_EXHAUSTED_ERROR_CODE = 2056;

/**
 * 结构化类型/码里的「配额耗尽」语义（snake_case / kebab-case 归一后比较）。
 *
 * why 收这一组：`quota_exceeded` / `insufficient_quota` / `usage_limit_reached` 这类
 *   **厂商已经明说**是配额问题的码 —— 它们比任何文本推断都可信。
 *   注意：**不含** `rate_limit`（那是普通限流 ⇒ transient）。
 */
export const QUOTA_EXHAUSTED_TYPE_CODES: readonly string[] = [
  'quota_exhausted',
  'quota_exceeded',
  'insufficient_quota',
  'usage_limit_reached',
  'usage_limit_exceeded',
  'plan_quota_exceeded',
  'token_plan_limit',
];

/**
 * 配额耗尽的**文本**判据（宁窄勿宽）。
 *
 * why 要求「配额语义 + 耗尽语义」同时在场：
 *   - `Token Plan 用量上限`（真实事故文案）⇒ 配额 ✓；
 *   - `quota exhausted` / `exceeded your quota` ⇒ 配额 ✓；
 *   - 裸 `quota`、裸 `429`、**suite 名**里的 quota（如 `quota suites`）⇒ **不构成**配额信号。
 *
 * ⚠️ 文本判据只在**错误语境**（错误信封文案 / 终局错误正文）里生效 —— agent 正文里
 *   提到 quota 不算（那是汇报，不是上游拒绝）。
 */
export const QUOTA_EXHAUSTED_TEXT_PATTERNS: readonly RegExp[] = [
  // Token Plan（MiniMax 的付费套餐）用量上限 —— 真实事故文案。
  /token\s*plan[^\n]{0,40}(?:用量上限|上限|限额|超限|quota|limit)/i,
  // 中文配额语义 + 耗尽语义。
  /(?:用量|额度|配额)[^\n]{0,16}(?:已达上限|已达到上限|已超上限|用尽|耗尽|超限|超出上限|已超出|已用完|不够)/,
  // 「使用上限」+ 耗尽动作（@since task_1796765158931_4，2026-12-09 真机原文：new-api 的 5 小时额度
  // 「已达到 5 小时的使用上限」）。只认文案、不认厂商数字类型码（1308 / 1310 的语义没有文档可查）。
  // 光有「使用上限」字样、没有耗尽动作（例：本套餐的使用上限为每小时 1000 次）不构成配额信号。
  /(?:已达|已达到|超过|超出)[^\n]{0,16}使用上限/,
  // 英文：quota + 耗尽动作。
  /quota[^\n]{0,24}(?:exhausted|exceeded|used\s*up|reached|depleted|run\s*out)/i,
  /(?:exceeded|exhausted|out\s+of)[^\n]{0,20}quota/i,
  /insufficient[_\s-]*quota/i,
  /usage[_\s-]*limit[^\n]{0,24}(?:reached|exceeded|exhausted)/i,
  // 英文：耗尽动作 + usage limit（@since task_1796765158931_4，2026-12-09 真机原文：kimi 的周额度
  // 「You've reached your weekly (7-day) usage limit」—— 上面那条的语序反过来就漏了）。
  /(?:reached|hit|exceeded)[^\n]{0,40}usage[_\s-]*limit/i,
  /(?:超出|超过)[^\n]{0,12}(?:配额|额度|用量)/,
];

/** 归一化类型码（去分隔符 + 小写）—— `Usage-Limit_Reached` 与 `usage_limit_reached` 同义。 */
export function normalizeTypeCode(value: string): string {
  return value.toLowerCase().replace(/[\s-]+/g, '_');
}

/**
 * 一组限流证据（由 adapter 采集，形状各不相同，故用「集合」而不是「单个字段」）。
 *
 * why 分三栏而不是给一个字符串：结构化数值码（2056）比类型码可信，
 *   类型码比正文文本可信 —— 分栏后各判据可以独立收紧。
 */
export interface RateLimitEvidence {
  /** 结构化数值码（HTTP 状态 / 厂商码 / base_resp.status_code 等）。 */
  readonly numericCodes: readonly number[];
  /** 结构化类型/码字符串（error.type / error.code / subtype 等）。 */
  readonly typeCodes: readonly string[];
  /** **错误语境**下的文本（错误信封文案、终局错误正文）。 */
  readonly texts: readonly string[];
}

/** 证据里是否有「配额耗尽」的硬信号（数值码 2056 或结构化类型码）。 */
export function hasQuotaStructuredEvidence(evidence: RateLimitEvidence): boolean {
  if (evidence.numericCodes.includes(QUOTA_EXHAUSTED_ERROR_CODE)) return true;
  return evidence.typeCodes.some((code) => QUOTA_EXHAUSTED_TYPE_CODES.includes(normalizeTypeCode(code)));
}

/** 证据文本里是否有「配额耗尽」语义（要求配额语义 + 耗尽语义同时在场）。 */
export function hasQuotaTextEvidence(evidence: RateLimitEvidence): boolean {
  return evidence.texts.some((text) => QUOTA_EXHAUSTED_TEXT_PATTERNS.some((pattern) => pattern.test(text)));
}

/**
 * 限流分类：配额耗尽 vs 普通限流。
 *
 * 口径：
 *   - 有配额硬信号（2056 / 结构化配额码）⇒ `quota_exhausted`；
 *   - 否则文本命中配额语义 ⇒ `quota_exhausted`；
 *   - 都没有 ⇒ `transient`（普通 429，保留短退避 + Retry-After 行为）。
 *
 * why 文本只是**兜底**且要求双语义：误判成配额会把通道封 45 分钟起步（缺省窗口），
 *   误判成 transient 则会在额度耗尽时每 60s 撞一次 —— 两边都要宁窄勿宽。
 */
export function classifyRateLimitKind(evidence: RateLimitEvidence): RateLimitKind {
  if (hasQuotaStructuredEvidence(evidence)) return 'quota_exhausted';
  if (hasQuotaTextEvidence(evidence)) return 'quota_exhausted';
  return 'transient';
}

/**
 * 抽出行文本里括号内的数字码（形如 `(2056)`）—— 厂商码的载体。
 *
 * why 只认 3–5 位：厂商码（2056）与 HTTP 状态码（429）都在这个量级；
 *   更长的数字（时间戳、请求 id）不是配额信号。
 *
 * @since mission_1796622577507_9：自 adapters/minimax.ts **原样挪来**（实现与正则逐字不变）。
 *   why 挪：dsh 的错误文案用同一种载体（`429: {… (2056)}`），采证与分类必须贴在一起 ——
 *   分类器只有 `classifyRateLimitKind` 一个，证据采集器也只留这一个，不许各家再抄。
 */
export function extractParenthesizedCodes(text: string): number[] {
  const codes: number[] = [];
  for (const match of text.matchAll(/\((\d{3,5})\)/g)) {
    const value = Number(match[1]);
    if (Number.isFinite(value)) codes.push(value);
  }
  return codes;
}

// ============================================================================
// 恢复时间（有界默认策略）
// ============================================================================

/**
 * 配额耗尽且**上游没给恢复时间**时的保守默认窗口（45 分钟）。
 *
 * why 45 分钟（@since task_1798081982201_33 · mission_1798080407494_30）：
 *   上游没给恢复时刻时，冷却终点**是猜测** —— 猜测的上界不该是 5 小时
 *   （真机 2026-12-24 09:31 实证：上游 429 的 payload 里 `rateLimits=null`，
 *   真实窗口 ≈10 分钟就恢复，盲等 5 小时白丢整条车道）。45 分钟是
 *   「够长到不像在撞额度、又短到一次事故不至于丢掉大半天车道」的折中。
 *
 * why 与**组合根 env 口同源**（45 分钟）：生产组合根的缺省窗口
 *   （`STRATIX_QUOTA_COOLDOWN_MS` 未配时）也是 45 分钟（见 task-service.ts 的
 *   `quotaCooldownMsFromEnv`）⇒ **两处缺省不再漂移** —— 不经 env 口的程序化
 *   `createRateLimitBreaker()` 路径与生产 env 口拿到的窗口长度一致。
 *
 * why **env 仍优先**：部署侧配了 `STRATIX_QUOTA_COOLDOWN_MS` 时走「配置」那一档
 *   （优先级高于本缺省档）；上游给了 `resetAt` / `retryAfterMs` 时**更优先**。
 *   本常量只做兜底：上游没给恢复时刻、也没配 env 时的那一档。
 *
 * ⚠️ owner 事实（MiniMax Token Plan 是 5 小时滚动窗口）说的是**额度周期**，
 *   不是「冷却该等多久」的依据 —— 缺省窗口取 45 分钟是**部署侧的猜测**。
 * ⚠️ 禁止把某次事故的具体恢复时刻（例如「约 10:04」）写成常量或注释依据 ——
 *   那是一次事故的事实，不是策略。
 */
export const RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS = 45 * 60 * 1000;

/** 配额冷却的**上限**（24 小时）—— 任何来源的恢复时长都受它封顶（数据不许无限增长）。 */
export const RATE_LIMIT_QUOTA_MAX_COOLDOWN_MS = 24 * 60 * 60 * 1000;

/** 配额连续耗尽时的退避倍数（默认 2）—— 再次耗尽要更久，但受上限封顶（有界）。 */
export const RATE_LIMIT_QUOTA_BACKOFF_MULTIPLIER = 2;

/** 恢复时间的来源（可审计）：哪一级决定了冷却时长。 */
export type QuotaRecoverySource =
  /** 上游明确的绝对恢复时刻（`resetAt`）。 */
  | 'upstream_reset_at'
  /** 上游明确的相对等待（`retryAfterMs`）。 */
  | 'upstream_retry_after'
  /** 调用方 / 配置明确给出的恢复时长。 */
  | 'configured'
  /** **恢复时间未知** ⇒ 走有界默认策略（兜底窗口，不是上游给的事实）。 */
  | 'default_unknown';

export interface QuotaRecoveryRequest {
  /** 当前时刻（ms 时间戳；由调用方注入的单测时钟给出）。 */
  readonly now: number;
  /** 上游明确的绝对恢复时刻（ms 时间戳）；缺省 = 上游没给。 */
  readonly resetAt?: number;
  /** 上游明确的相对等待（ms）。 */
  readonly retryAfterMs?: number;
  /** 调用方 / 配置明确给出的恢复时长（ms）；缺省 = 没配置。 */
  readonly configuredCooldownMs?: number;
  /** 默认窗口基准（ms）；缺省 = {@link RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS}。 */
  readonly defaultCooldownMs?: number;
  /** 冷却上限（ms）；缺省 = {@link RATE_LIMIT_QUOTA_MAX_COOLDOWN_MS}。 */
  readonly maxCooldownMs?: number;
  /** 连续耗尽的退避倍数；缺省 = {@link RATE_LIMIT_QUOTA_BACKOFF_MULTIPLIER}。 */
  readonly backoffMultiplier?: number;
  /** 连续耗尽次数（≥ 1；第 1 次 = 刚耗尽）。 */
  readonly failures: number;
}

export interface QuotaRecovery {
  /** 冷却时长（ms；≥ 0）。 */
  readonly cooldownMs: number;
  /** 这一时长来自哪一级（可审计）。 */
  readonly source: QuotaRecoverySource;
}

/**
 * 解析配额耗尽的冷却时长（优先级：高 → 低）。
 *
 *   1. `upstream_reset_at`   —— 上游明确的绝对时刻（取 `resetAt - now`）；
 *   2. `upstream_retry_after`—— 上游明确的相对等待；
 *   3. `configured`          —— 调用方 / 配置明确给出；
 *   4. `default_unknown`     —— **恢复时间未知** ⇒ 有界默认窗口（× 退避倍数，受上限封顶）。
 *
 * why `resetAt` 优先于 `retryAfterMs`：绝对时刻比相对等待更精确（不必猜「从哪一刻起算」）。
 * why `resetAt` 落在过去就当未知：过期时刻**不是**恢复时刻 —— 拿它当冷却只会立刻放行去再撞一次。
 */
export function resolveQuotaRecovery(request: QuotaRecoveryRequest): QuotaRecovery {
  const maxCooldownMs = Math.max(0, request.maxCooldownMs ?? RATE_LIMIT_QUOTA_MAX_COOLDOWN_MS);

  if (request.resetAt !== undefined && Number.isFinite(request.resetAt)) {
    const delta = request.resetAt - request.now;
    if (delta > 0) {
      return { cooldownMs: Math.min(delta, maxCooldownMs), source: 'upstream_reset_at' };
    }
    // resetAt 已过期 ⇒ 视为未知（不编造），落到下一优先级。
  }

  if (request.retryAfterMs !== undefined && Number.isFinite(request.retryAfterMs) && request.retryAfterMs > 0) {
    return { cooldownMs: Math.min(request.retryAfterMs, maxCooldownMs), source: 'upstream_retry_after' };
  }

  if (
    request.configuredCooldownMs !== undefined &&
    Number.isFinite(request.configuredCooldownMs) &&
    request.configuredCooldownMs > 0
  ) {
    return { cooldownMs: Math.min(request.configuredCooldownMs, maxCooldownMs), source: 'configured' };
  }

  const base = Math.max(0, request.defaultCooldownMs ?? RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS);
  const multiplier = Math.max(1, request.backoffMultiplier ?? RATE_LIMIT_QUOTA_BACKOFF_MULTIPLIER);
  const grown = base * multiplier ** Math.max(0, request.failures - 1);
  return { cooldownMs: Math.min(grown, maxCooldownMs), source: 'default_unknown' };
}

// ============================================================================
// 瞬时过载（503）语境（@since task_1797546021157_1 · 2026-12-18 事故）
// ============================================================================

/**
 * 过载语义的**强标记**（@since task_1797546021157_1）—— 文案里出现即算「过载语义在场」。
 *
 * why 单独一组：这两句是 2026-12-18 事故的**真机原文**，上游自己把「暂时过载」说清楚了 ——
 *   不需要再靠 503 佐证（上游有时只回 `system_cpu_overloaded`、不带状态码）。
 */
export const TRANSIENT_OVERLOAD_STRONG_PATTERNS: readonly RegExp[] = [
  /temporarily\s+overloaded/i,
  /system_cpu_overloaded/i,
];

/**
 * 过载语义的**弱标记**（@since task_1797546021157_1）—— 只在「503 同时在场」时才算数。
 *
 * why 弱：光一个 `overloaded`（不带状态码）可能是进程内 CPU 打满、也可能是别的语境 ——
 *   宁窄勿宽 ⇒ 它单独出现**不**判限流语境。
 */
export const TRANSIENT_OVERLOAD_WEAK_PATTERNS: readonly RegExp[] = [/\boverload(?:ed|ing)?\b/i];

/**
 * 过载语义的**状态码标记**（@since task_1797546021157_1）—— 文案里有独立的 `503`。
 *
 * why 要独立成一条：`5031` / `1503` / `5030` 都不是 HTTP 503 ⇒ 用 `\b503\b` 卡住。
 */
export const TRANSIENT_OVERLOAD_STATUS_PATTERN = /\b503\b/;

/**
 * 错误文案是不是「瞬时过载」语境（@since task_1797546021157_1 · 2026-12-18 事故）。
 *
 * ============ 口径（宁窄勿宽）============
 *   - **强过载标记在场**（`temporarily overloaded` / `system_cpu_overloaded`）⇒ 是；
 *   - **弱过载标记 + 503 同时在场**（例 `503 overloaded`）⇒ 是；
 *   - 其它（裸 `503`、`503 Service Unavailable`、`overloaded` 单独出现）⇒ **不是**。
 *
 * ============ 为什么放在这里 ============
 *   dsh 与 openclaw 两个通道的限流语境判定都要用它 ⇒ **口径只有这一份**
 *   （同一份正则 ⇒ 「同口径、同宽严」由构造保证，不靠两份正则人工对齐）。
 *   本函数只判「是不是限流语境」，**不判分类** —— 分类仍只交给 {@link classifyRateLimitKind}。
 *
 * why 裸 503 不算：503 可能是网关故障、后端下线、路由抖动 —— 认成限流会让熔断器凭空封通道；
 *   认漏只是维持今天的 cli_error（不会更坏）。
 */
export function isTransientOverloadMessage(message: string): boolean {
  if (TRANSIENT_OVERLOAD_STRONG_PATTERNS.some((pattern) => pattern.test(message))) return true;
  if (!TRANSIENT_OVERLOAD_STATUS_PATTERN.test(message)) return false;
  return TRANSIENT_OVERLOAD_WEAK_PATTERNS.some((pattern) => pattern.test(message));
}

// ============================================================================
// 配额分组（配置解析 —— @since task_260）
// ============================================================================

/**
 * 解析「配额分组」配置串 → 分组列表（每组是若干 kind）。
 *
 * 格式：`claude-code+minimax`（`+` 连成员）`,` 分多组 —— 例：`claude-code+minimax, kimi+dsh`。
 * why 需要它（@since task_260）：`claude-code` 与 `minimax` 在本机**共用同一个 MiniMax
 *   Token Plan** —— 配额耗尽是**同一份额度**，所以两条路必须**共用一条熔断通道**
 *   （一条耗尽 ⇒ 另一条也该停），而不是各封各的。
 *
 * 口径（**宁窄勿宽，不许静默降级**）：
 *   - 未设置 / 空串 / 全空白 → `[]`（= 不分组 ⇒ 行为与今天逐字一致）；
 *   - 未知 kind / 单成员组 / 成员重复 ⇒ **抛 Error**（消息里列出可用 kind）。
 *     why 抛而不忽略：配额分组配错 = 「额度其实已经没了却还以为通道是通的」——
 *       静默忽略会让真实事故重演（两条路各撞一轮额度）。
 *
 * @param raw 配置串（环境变量 STRATIX_RATE_LIMIT_QUOTA_GROUPS 的值）。
 * @param validKinds 合法的 kind 词表（内置 AGENT_KINDS）。
 */
export function parseRateLimitQuotaGroups(
  raw: string | undefined,
  validKinds: readonly AgentKind[]
): AgentKind[][] {
  const text = (raw ?? '').trim();
  if (text.length === 0) return [];

  const available = validKinds.join(' / ');
  const known = new Set<string>(validKinds);
  const groups: AgentKind[][] = [];
  /** 已入组的 kind（同一个 kind 只能出现在一个组里）。 */
  const assigned = new Set<string>();

  for (const rawGroup of text.split(',')) {
    const members = rawGroup
      .split('+')
      .map((member) => member.trim())
      .filter((member) => member.length > 0);

    if (members.length === 0) {
      throw new Error(`限流配额分组配置非法：存在空分组（${text}）。可用 kind：${available}`);
    }
    for (const member of members) {
      if (!known.has(member)) {
        throw new Error(`限流配额分组配置非法：未知 kind「${member}」。可用 kind：${available}`);
      }
    }
    if (new Set(members).size !== members.length) {
      throw new Error(
        `限流配额分组配置非法：分组内成员重复（${members.join('+')}）。可用 kind：${available}`
      );
    }
    if (members.length < 2) {
      throw new Error(
        `限流配额分组配置非法：分组至少要有两个成员（${members.join('+')}）。可用 kind：${available}`
      );
    }
    for (const member of members) {
      if (assigned.has(member)) {
        throw new Error(
          `限流配额分组配置非法：kind「${member}」出现在多个分组里。可用 kind：${available}`
        );
      }
      assigned.add(member);
    }
    groups.push(members as AgentKind[]);
  }

  return groups;
}
