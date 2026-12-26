/**
 * 文件职责：**Claude Code** 的 CLI adapter —— 把 `claude -p` 的 stream-json 事件流
 *   翻译成公共 TransportEvent。
 *   契约依据：docs/AGENT-MATRIX.md T1 行（`claude -p "<prompt>" --permission-mode bypassPermissions`
 *   / `--resume <session-id>` / `--output-format stream-json`）。
 * 输入：一行 stream-json 文本（runtime 切好行）。
 * 输出：TransportEvent[]（可能是空数组 —— 这一行没有值得上送的内容）。
 * 禁止事项：
 *   1. 在这里 spawn 进程 —— 本文件是**纯函数**（拼参数 + 解析一行），进程生命周期归 runtime.ts；
 *   2. 把 claude 私有字段名漏进公共事件类型 —— 只上送 message / tool_use / tool_result / session / error；
 *   3. 在 adapter 里记状态 —— 解析是纯函数，状态在 runtime；
 *   4. 自己做文件 IO —— 取证读的是 Claude Code 的会话转写，IO 只在 cli-transport/claude-transcript.ts 这一个读口里，
 *      本文件只经 diagnoseRetry 钩子在它背后调用（@since mission_1796622577507_9；口径同 kimi 的 kimi-session-log.ts）。
 *
 * stream-json 事件形状（claude --print --output-format stream-json）：
 *   {"type":"system","subtype":"init","session_id":"<uuid>",...}
 *   {"type":"system","subtype":"api_retry","attempt":1,"max_retries":10,"error_status":429,"error":"rate_limit",...}
 *     ↑ **重试通知，不是终局失败**（@since task_278）：不上送任何事件，CLI 自己重试（见 isApiRetryPending）；
 *       **但会触发一次补充取证**（@since mission_1796622577507_9）：运行时先问 isRetryNotice、再调 diagnoseRetry，
 *       去 Claude Code 的会话转写里取最近一条 system/api_error（配额文案只在那里）——
 *       配额耗尽 ⇒ 头一两条重试通知内即终局 error{rate_limited, quota_exhausted}；瞬态 / 取不到 ⇒ 照旧让 CLI 重试。
 *   {"type":"assistant","message":{"content":[{"type":"text","text":"..."},{"type":"tool_use","id":"t1","name":"Bash","input":{...}}]}}
 *   {"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"..."}]}}
 *   {"type":"result","subtype":"success","is_error":false,"result":"...","session_id":"<uuid>"}
 *
 * schema 面（@since task_1797914438765_3 · S3）：调用方给了 `--json-schema <JSON>` 时，
 *   成功回合的 result 信封**多带一个 `structured_output` 字段**（对象，最终 JSON 的结构化形态）：
 *   {"type":"result","subtype":"success","is_error":false,"result":"<JSON 串>","structured_output":{...}}
 *   真机证据：adapters/__fixtures__/task-1797914438765_3/claude-code-2.1.354-json-schema-reviewer-turn.jsonl
 *   （claude 2.1.354 · exit 0 · subtype=success · is_error=false）。
 *
 * @since v3.8（task_023）
 */

import { statSync } from 'fs';
import path from 'path';

import {
  CLAUDE_MCP_CONFIG_FILE,
  type ClaudeMcpClientConfig,
} from '../claude-mcp-client';
import { ensureClaudeMcpConfig } from '../claude-mcp-client-node';
import {
  readLatestClaudeApiError,
  resolveClaudeConfigDir,
  type ClaudeApiErrorRecord,
} from '../claude-transcript';
import {
  classifyRateLimitKind,
  hasQuotaStructuredEvidence,
} from '../rate-limit-breaker';
import { checkExtraWritablePath, resolveExtraWritableGitDirs } from '../sandbox-whitelist';
import {
  asArray,
  asRecord,
  asString,
  buildRateLimitEvidence,
  tryParseJson,
  type CliAdapter,
  type CliRetryContext,
  type RateLimitKind,
  type SpawnOptions,
  type TransportEvent,
} from '../transport';

import {
  compatFixture,
  legacyFixture,
  type AdapterCapabilityDeclaration,
} from './capability';

/** 权限模式。默认 bypassPermissions（headless 无 TTY，交互式确认必然失败）。 */
export type ClaudePermissionMode = 'bypassPermissions' | 'acceptEdits' | 'default';

// ============================================================================
// 限流（429 / rate_limit）识别（@since task_246）
// ============================================================================

/**
 * 文本里的限流信号（**宁窄勿宽**）。
 *
 * why 这么挑：事故里出现过普通正文里的「429 suites」（测试计数），把它误判成限流
 *   会白白熔断整条通道 ⇒ 判据必须同时含「限流语义」与「429」，
 *   单独的 `429` 数字**不构成**限流信号，单单独的限流词也不构成。
 *
 * 覆盖的三种真机形状（2026-12-06 事故）：
 *   - `429 已达到 Token Plan 用量上限`（system/api_error 的 formatted）
 *   - `429 ... rate_limit_error ...`（system/api_error 的 message）
 *   - `API Error: Request rejected (429)`（终局 assistant 的正文）
 */
const RATE_LIMIT_TEXT_PATTERNS: readonly RegExp[] = [
  /rate_limit_error/i, // 明确的错误码（snake_case，不会撞普通正文）
  /\b429\b[^\n]{0,60}(rate[\s-]?limit|too\s+many\s+requests|用量上限|token\s*plan|quota|api\s*error)/i,
  /(rate[\s-]?limit|too\s+many\s+requests|用量上限|token\s*plan|quota|api\s*error)[^\n]{0,60}\b429\b/i,
];

/**
 * 终局 assistant 的正文形状（唯一允许「只凭文本」判限流的 assistant 形态）。
 *
 * why 单独一条：agent 在正文里**汇报**「刚才撞了 429 Too Many Requests」是常态 ——
 *   那不是「本次运行被限流」。只有 CLI 自己吐出的这行终局文案才算信号。
 */
const TERMINAL_RATE_LIMIT_TEXT = /api\s*error[^\n]{0,60}\(?\b429\b\)?/i;

/**
 * 结构化数值码的候选字段（错误信封 + 事件根）。
 *
 * why 一组而不是一个：MiniMax 的配额码 2056 可能落在 `code` / `error_code` /
 *   `status_code` / `api_error_status` 任一处（各家信封字段名不统一）。
 *   ⚠️ 这些字段名属**候选集合**，未经真机实证（见交付报告「未验证项」）。
 */
const NUMERIC_CODE_FIELDS: readonly string[] = [
  'status',
  'code',
  'error_code',
  'err_code',
  'status_code',
  'quota_code',
];

/** 结构化类型码的候选字段（error 信封 + message.error 信封）。 */
const TYPE_CODE_FIELDS: readonly string[] = ['type', 'code', 'subtype', 'error_type'];

/**
 * 上游「明确的恢复时刻」字段名（候选集合）。
 *
 * why 需要它：配额耗尽与普通限流的**恢复时间**差一个数量级 —— 上游若给出确切恢复时刻，
 *   用它最准（优先级最高）；上游没给就**不知道**，此时走可审计的保守默认窗口。
 *   ⚠️ 字段名属候选集合，未经真机实证；解析不到就当「没有恢复时间」，**绝不编造**。
 */
const RESET_AT_FIELDS: readonly string[] = [
  'reset_at',
  'resetAt',
  'resets_at',
  'resetsAt',
  'quota_reset_at',
  'next_reset_at',
  'reset_after_at',
];

/** 限流信号：文案 + 可选的上游建议等待时间 + 是否由结构化字段判定 + 分类 + 恢复时刻。 */
interface RateLimitSignal {
  readonly message: string;
  readonly retryAfterMs?: number;
  /** true = 结构化字段命中（error.status=429 / error=rate_limit / api_error_status=429 / 配额码）。 */
  readonly structured: boolean;
  /** 命中的文本（文本兜底时才有）。 */
  readonly text?: string;
  /** 分类：普通限流（transient）还是配额耗尽（quota_exhausted）。 */
  readonly kind: RateLimitKind;
  /** 上游明确的恢复时刻（ms 时间戳）；上游没给就没有这个字段。 */
  readonly resetAt?: number;
  /**
   * **上游原始证据**（@since task_268）—— 触发本次判定的上游载荷摘录。
   *
   * why 要留：归一化后的文案把「普通限流」与「配额耗尽」抹平了，
   *   事后只留一句话就分不出该等一分钟还是五小时。
   */
  readonly evidence?: string;
}

/** 取数字字段（非有限数不算）。 */
function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** 取「限流类型」标记：error 可能是字符串（'rate_limit'）也可能是对象（{type/code/subtype}）。 */
function rateLimitType(value: unknown): string | null {
  const record = asRecord(value);
  if (!record) return asString(value);
  return asString(record.type) ?? asString(record.code) ?? asString(record.subtype);
}

/**
 * `system/api_retry` 是不是一条「重试还没耗尽」的重试通知（@since task_278）。
 *
 * why 单独判：Claude Code CLI 在自动重试前会发这样一条通知（2026-12-07 07:50–07:55 真机原文）——
 *   `{"type":"system","subtype":"api_retry","attempt":1,"max_retries":10,"retry_delay_ms":620,
 *     "error_status":429,"error":"rate_limit","session_id":"…"}`
 *   约 0.6 秒后它自己重试、最多 10 次，多数时候下一次就成功 —— **重试通知 ≠ 终局失败**。
 *   但形状里带着 `error:"rate_limit"`，既有的结构化判据会命中 ⇒ 产 error{rate_limited}
 *   ⇒ runtime「首个结构化 429 即杀树」当场杀掉进程：本可自愈的任务被判死，
 *   熔断通道同时误开闸（退避越滚越长，同组的通道跟着停派）。
 *
 * 口径：
 *   - 只认 `type=system` + `subtype=api_retry`；其它形状（api_error / 终局 assistant / result）不走这里；
 *   - `attempt` 与 `max_retries` **都是有限正数**才比较：`attempt >= max_retries` = 重试已耗尽
 *     ⇒ 返回 false（交给既有判据判 rate_limited，分类也走既有逻辑）；
 *   - 任一缺失 / 非正 / 不是 JSON 数字 ⇒ 按「没耗尽」处理（返回 true）。宁可放过：真到终局时 CLI 收尾
 *     仍会吐终局形状（api_error / result），既有判据接得住；误杀却没有第二次机会。
 */
function isApiRetryPending(event: Record<string, unknown>): boolean {
  if (asString(event.type) !== 'system' || asString(event.subtype) !== 'api_retry') return false;
  const attempt = asNumber(event.attempt);
  const maxRetries = asNumber(event.max_retries);
  if (attempt === undefined || maxRetries === undefined) return true;
  if (attempt <= 0 || maxRetries <= 0) return true;
  return attempt < maxRetries;
}

/** 收集结构化数值码（错误信封 + 事件根 + base_resp 内嵌）。 */
function collectNumericCodes(
  event: Record<string, unknown>,
  errorRecord: Record<string, unknown> | null
): number[] {
  const codes: number[] = [];
  const push = (value: unknown): void => {
    const num = asNumber(value);
    if (num !== undefined) codes.push(num);
  };
  if (errorRecord) {
    for (const field of NUMERIC_CODE_FIELDS) push(errorRecord[field]);
    // MiniMax 风格的内嵌信封（{base_resp:{status_code:…}}）—— 候选形状。
    const baseResp = asRecord(errorRecord.base_resp);
    if (baseResp) push(baseResp.status_code);
  }
  push(event.api_error_status);
  push(event.api_error_code);
  push(event.error_code);
  return codes;
}

/** 收集结构化类型码（error 信封 + message.error 信封 + 顶层字符串 error）。 */
function collectTypeCodes(
  event: Record<string, unknown>,
  errorRecord: Record<string, unknown> | null,
  messageError: Record<string, unknown> | null | undefined
): string[] {
  const codes: string[] = [];
  const push = (value: unknown): void => {
    const text = asString(value);
    if (text) codes.push(text);
  };
  if (errorRecord) {
    for (const field of TYPE_CODE_FIELDS) push(errorRecord[field]);
  }
  if (messageError) {
    for (const field of TYPE_CODE_FIELDS) push(messageError[field]);
  }
  push(event.error); // 顶层 error 可能是字符串（'rate_limit'）
  return codes;
}

/**
 * 提取上游明确的恢复时刻（ms 时间戳）。
 *
 * 口径：
 *   - 数字：小于 1e11 视为**秒**（epoch 秒），否则视为**毫秒**（epoch 毫秒）；
 *   - 字符串：先试 ISO-8601（`Date.parse`），再试纯数字（走上面的秒/毫秒口径）。
 *   解析不出来 ⇒ 返回 undefined（**没有**恢复时间）—— 上层改用保守默认窗口，不编造。
 */
function extractResetAt(record: Record<string, unknown> | null): number | undefined {
  if (!record) return undefined;
  for (const field of RESET_AT_FIELDS) {
    const raw = record[field];
    if (raw === undefined || raw === null) continue;
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      return raw < 1e11 ? raw * 1000 : raw;
    }
    const text = asString(raw);
    if (!text) continue;
    if (/^\d+(\.\d+)?$/.test(text)) {
      const num = Number(text);
      if (Number.isFinite(num)) return num < 1e11 ? num * 1000 : num;
    }
    const parsed = Date.parse(text);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return undefined;
}

/**
 * 从事件里挖限流信号：**结构化优先，文本兜底**。
 *
 * 结构化判据（任一命中即判定）：
 *   - `error.status === 429`（system/api_error 的真机形状）
 *   - `api_error_status === 429`（result 的真机形状）
 *   - `error` / `message.error` 的 type/code/subtype 是 rate_limit（终局 assistant 的真机形状）
 *   - **配额硬信号**（2056 / quota_exhausted 一类类型码）—— 上游明说配额没了，
 *     那就是配额耗尽（哪怕状态码不是 429）。
 *   - ⚠️ **重试通知不算**（@since task_278）：还没耗尽的 `system/api_retry` 直接返回 null ——
 *     它长得像限流（`error:"rate_limit"`），但只是 CLI「我准备重试」的通知，不是终局失败（见 isApiRetryPending）。
 *
 * 分类（transient vs quota_exhausted）见 cli-transport/rate-limit-breaker.ts 的纯策略。
 */
function detectRateLimit(event: Record<string, unknown>): RateLimitSignal | null {
  // 重试通知 ≠ 终局失败（@since task_278）：还没耗尽的 api_retry 不是限流事件 —— 交还给 CLI 自己重试。
  if (isApiRetryPending(event)) return null;

  const errorValue = event.error;
  const errorRecord = asRecord(errorValue);
  const messageRecord = asRecord(event.message);
  const messageError = messageRecord ? asRecord(messageRecord.error) : undefined;

  const status = errorRecord ? asNumber(errorRecord.status) : undefined;
  const apiStatus = asNumber(event.api_error_status);
  const errorType = rateLimitType(errorValue);
  const messageErrorType = rateLimitType(messageError);

  const numericCodes = collectNumericCodes(event, errorRecord);
  const typeCodes = collectTypeCodes(event, errorRecord, messageError);

  // 配额硬信号：厂商码 2056 或「quota_exhausted / insufficient_quota / usage_limit_reached」类类型码。
  const quotaStructured = hasQuotaStructuredEvidence({ numericCodes, typeCodes, texts: [] });

  const structured =
    status === 429 ||
    apiStatus === 429 ||
    errorType === 'rate_limit' ||
    errorType === 'rate_limit_error' ||
    messageErrorType === 'rate_limit' ||
    messageErrorType === 'rate_limit_error' ||
    quotaStructured;

  // 文本兜底：把事件里可能承载人话的字段都扫一遍（正文块 / result 文本 / error 文案）。
  const texts = collectTexts(event);
  const textHit = texts.find((text) =>
    RATE_LIMIT_TEXT_PATTERNS.some((pattern) => pattern.test(text))
  );

  if (!structured && textHit === undefined) return null;

  const message =
    asString(errorRecord?.formatted) ??
    asString(errorRecord?.message) ??
    textHit ??
    '上游限流（429）';
  const retryAfterMs =
    extractRetryAfterMs(errorRecord) ?? extractRetryAfterMs(event) ?? extractRetryAfterMs(messageRecord);
  const resetAt = extractResetAt(errorRecord) ?? extractResetAt(event) ?? extractResetAt(messageRecord);

  // 分类证据只取**错误语境**的文本（错误信封文案 + 命中的限流文案）——
  //   agent 正文里提到 quota 不是上游拒绝（负例见 adapter 单测）。
  const kind = classifyRateLimitKind({
    numericCodes,
    typeCodes,
    texts: [
      asString(errorRecord?.formatted),
      asString(errorRecord?.message),
      textHit,
    ].filter((text): text is string => text !== undefined),
  });

  // 上游原始证据（@since task_268）：**错误信封优先**（那里才有 429 的原话与厂商码），
  //   没有信封就退到整个事件（终局 assistant / result 的形状）。
  //   why 要留：归一化文案把「普通限流」与「配额耗尽」抹平了，事后追不回。
  const evidence = buildRateLimitEvidence(errorRecord ?? messageError ?? event);

  return {
    message,
    structured,
    kind,
    ...(textHit !== undefined ? { text: textHit } : {}),
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    ...(resetAt !== undefined ? { resetAt } : {}),
    ...(evidence !== '' ? { evidence } : {}),
  };
}

/** 事件里所有「可能承载人话」的文本字段（限流文案通常在这些地方）。 */
function collectTexts(event: Record<string, unknown>): string[] {
  const texts: string[] = [];
  const push = (value: unknown): void => {
    const text = asString(value);
    if (text) texts.push(text);
  };
  const errorRecord = asRecord(event.error);
  push(errorRecord?.formatted);
  push(errorRecord?.message);
  push(event.result);
  push(event.error);
  const messageRecord = asRecord(event.message);
  for (const raw of asArray(messageRecord?.content)) {
    const block = asRecord(raw);
    if (!block) continue;
    push(block.text);
  }
  return texts;
}

/**
 * 上游建议的重试等待（毫秒）。
 *
 * 字段口径：`retryAfterMs` / `retry_after_ms` = 毫秒；`retryAfter` / `retry_after` = 秒
 *   （HTTP Retry-After 的通用口径）。取不到就没有 —— 上层用本地退避值。
 */
function extractRetryAfterMs(record: Record<string, unknown> | null): number | undefined {
  if (!record) return undefined;
  const ms = asNumber(record.retryAfterMs) ?? asNumber(record.retry_after_ms);
  if (ms !== undefined && ms >= 0) return ms;
  const seconds = asNumber(record.retryAfter) ?? asNumber(record.retry_after);
  if (seconds !== undefined && seconds >= 0) return seconds * 1000;
  return undefined;
}

/**
 * 造限流 error 事件（公共词汇表里的 rate_limited 码）。
 *
 * @since task_248：带上**分类**（rateLimitKind）与上游明确的**恢复时刻**（resetAt）。
 *   两者都是可选字段 —— 上游没给恢复时刻就**没有** resetAt（上层改用保守默认窗口）。
 * @since task_268：再带上**上游原始证据**（evidence）—— 事后要能分出普通限流与配额耗尽。
 */
function rateLimitEvent(signal: RateLimitSignal): TransportEvent {
  return {
    type: 'error',
    message: signal.message,
    code: 'rate_limited',
    rateLimitKind: signal.kind,
    ...(signal.retryAfterMs !== undefined ? { retryAfterMs: signal.retryAfterMs } : {}),
    ...(signal.resetAt !== undefined ? { resetAt: signal.resetAt } : {}),
    ...(signal.evidence !== undefined ? { evidence: signal.evidence } : {}),
  };
}

// ============================================================================
// 重试通知的补充取证（@since mission_1796622577507_9）
// ============================================================================

/**
 * stdout 行是不是 Claude Code 的上游重试通知（`system/api_retry`）—— **纯函数、同步、零 IO**。
 *
 * 口径：快路径 `line.includes('"api_retry"')`，再 JSON 解析判 `type === 'system' && subtype === 'api_retry'`；
 *   解析不了 / 形状不符 ⇒ false。
 * **不看重试是否耗尽**：每条重试通知都取一次证 —— 耗尽的那条按既有口径只判得出 transient，
 *   转写里的原文若说是配额耗尽，以原文为准（更准）。
 */
export function isClaudeRetryNotice(line: string): boolean {
  if (!line.includes('"api_retry"')) return false;
  const event = tryParseJson(line);
  if (!event) return false;
  return asString(event.type) === 'system' && asString(event.subtype) === 'api_retry';
}

/**
 * 把「重试通知 + 转写里最近一条 api_error」翻译成事件（@since mission_1796622577507_9）—— **纯函数**。
 *
 * ============ 判据（宁窄勿宽）============
 *   - 两条必须说的是**同一个会话**（通知的 `session_id` === api_error 行的 `sessionId`），否则 null；
 *   - api_error 行交给**唯一入口** {@link detectRateLimit}：不是限流（null）⇒ null；
 *   - 分类 ≠ `quota_exhausted`（瞬态）⇒ null —— 瞬态照旧让 CLI 自己重试（task_278），不拦。
 *   只有配额耗尽才产 {@link rateLimitEvent} —— 与终局 api_error 同一个事件形状（message / evidence / rateLimitKind），
 *   分类仍只走 `classifyRateLimitKind`（不另写一套正则）。
 */
export function claudeRetryNoticeToRateLimitEvent(
  notice: Record<string, unknown>,
  apiError: ClaudeApiErrorRecord
): TransportEvent | null {
  const noticeSessionId = asString(notice.session_id);
  if (noticeSessionId === null || noticeSessionId !== apiError.record.sessionId) return null;
  const signal = detectRateLimit(apiError.record);
  if (signal === null || signal.kind !== 'quota_exhausted') return null;
  return rateLimitEvent(signal);
}

/**
 * **重试通知诊断**（@since mission_1796622577507_9）：读 Claude Code 自己的会话转写 → 配额耗尽事件。
 *
 * 口径：
 *   1. 从通知行取 `session_id`（缺失 / 不是 JSON ⇒ null —— 没有会话 id 就定位不到转写）；
 *   2. 去 `claude-transcript.ts` 的读口取**本会话、本轮内**最近一条 `system/api_error`（取不到 ⇒ null）；
 *      配置根 = 显式入参（单测）> 子进程环境 `CLAUDE_CONFIG_DIR` > 主进程环境 > `~/.claude`；
 *   3. 交给 {@link claudeRetryNoticeToRateLimitEvent}：只有 `quota_exhausted` 才成事件；
 *   4. 整个函数**不抛**（try/catch ⇒ null）—— 取证失败 ⇒ 照旧让 CLI 自己重试，不许把整轮任务带崩。
 */
export async function diagnoseClaudeRetry(
  line: string,
  context: CliRetryContext,
  claudeConfigDir?: string
): Promise<TransportEvent | null> {
  try {
    const notice = tryParseJson(line);
    const sessionId = notice === null ? null : asString(notice.session_id);
    if (notice === null || sessionId === null) return null;
    const apiError = readLatestClaudeApiError({
      configDir: resolveClaudeConfigDir({ explicit: claudeConfigDir, env: context.spawnOptions.env }),
      cwd: context.cwd,
      sessionId,
      sinceMs: context.startedAt,
    });
    if (apiError === null) return null;
    return claudeRetryNoticeToRateLimitEvent(notice, apiError);
  } catch {
    return null; // 取证是锦上添花：读不到 / 解析不了 ⇒ 照旧让 CLI 自己重试。
  }
}

export interface ClaudeAdapterOptions {
  /** 权限模式；缺省 bypassPermissions（见上）。 */
  readonly permissionMode?: ClaudePermissionMode;
  /**
   * 追加的环境变量。
   * 默认带 `CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT=1`
   * （AGENT-MATRIX T1 备注：规避代理模型下的窗口长度告警）。
   */
  readonly env?: Readonly<Record<string, string>>;
  /**
   * Claude Code 配置根目录（@since mission_1796622577507_9）—— 重试通知诊断时去
   * `<配置根>/projects/<项目目录>/<session_id>.jsonl` 取证。
   * **只给单测注入临时目录用**；缺省走 `resolveClaudeConfigDir`
   * （子进程环境 `CLAUDE_CONFIG_DIR` > 主进程环境 > `~/.claude`）。
   */
  readonly claudeConfigDir?: string;
  /**
   * worker 面 MCP client 配置（@since task_1797781999698_38；mission_1797776848820_17 ③）——
   *   配了 ⇒ argv 追加 `--mcp-config <覆盖层文件>`：CC 的 worker 才有 worker 工具入口
   *   （认领 `stratix_task_claim` 等；工具可见面由服务端 `WORKER_MCP_TOOL_NAMES` 裁决，
   *   本层不设白名单）。**缺省 = 不配 ⇒ argv 与今天逐字相同**。
   */
  readonly claudeMcpClient?: ClaudeMcpClientConfig;
  /**
   * 覆盖层目录（那份 JSON 落在这里）。缺省 = 不落盘 ⇒ 装配前必配（配了 client 却没给目录 ⇒
   *   不推 `--mcp-config`，如实不加旗标，不假装接上了）。
   */
  readonly claudeMcpConfigDir?: string;
}

/** 解析一行 stream-json。 */
export function parseClaudeLine(line: string): readonly TransportEvent[] {
  const event = tryParseJson(line);
  if (!event) return []; // 非 JSON 行（banner / 警告）—— 跳过，不当错误。

  const type = asString(event.type);
  switch (type) {
    case 'system':
      return parseSystem(event);
    case 'assistant':
      return parseAssistant(event);
    case 'user':
      return parseUser(event);
    case 'result':
      return parseResult(event);
    default:
      return []; // 不认识的事件类型 —— 跳过（协议演进留口：不能因为不认识的类型就崩）。
  }
}

/**
 * system/init：带 session_id —— 原样透传给 AgentProfile.externalSessionId。
 *
 * task_246：system 也可能是 **api_error 信封**（真机形状
 *   `{"type":"system","subtype":"api_error","error":{"status":429,...}}`）——
 *   命中限流就产 error{rate_limited}（session 照旧上送：会话确实建立过）。
 *
 * task_278：还没耗尽的 **api_retry 重试通知** ⇒ 整行不上送（`[]`）——
 *   既不产 error{rate_limited}（否则 runtime 会立刻杀树），也不拿它捎带的 session_id 当「会话建立」上送
 *   （会话 id 由 init 那一行报，这里只会是重复）。重试已耗尽的通知不走这条早退，照上面的既有口径处理。
 */
function parseSystem(event: Record<string, unknown>): readonly TransportEvent[] {
  if (isApiRetryPending(event)) return [];

  const events: TransportEvent[] = [];
  const sessionId = asString(event.session_id);
  if (sessionId) events.push({ type: 'session', sessionId });
  const rateLimit = detectRateLimit(event);
  if (rateLimit) events.push(rateLimitEvent(rateLimit));
  return events;
}

/**
 * assistant：content 里的 text → message；tool_use → tool_use。
 *
 * task_246：**终局 assistant** 带 `error=rate_limit` 与正文 `API Error: Request rejected (429)`
 *   —— 那是限流的终局信号，产 error{rate_limited}（不再把这段正文当正常回复上送）。
 *
 * 判据：结构化标记（`error=rate_limit`）**或**正文命中终局文案形状。
 *   为什么正文只认这一种形状：agent 在正文里**汇报**「撞了 429」是常态 ——
 *   那种汇报不是「本次运行被限流」，误判会把正常任务打成失败并白白熔断通道。
 */
function parseAssistant(event: Record<string, unknown>): readonly TransportEvent[] {
  const rateLimit = detectRateLimit(event);
  if (rateLimit && (rateLimit.structured || (rateLimit.text !== undefined && TERMINAL_RATE_LIMIT_TEXT.test(rateLimit.text)))) {
    return [rateLimitEvent(rateLimit)];
  }
  const message = asRecord(event.message);
  const blocks = asArray(message?.content);
  const events: TransportEvent[] = [];
  for (const raw of blocks) {
    const block = asRecord(raw);
    if (!block) continue;
    const blockType = asString(block.type);
    if (blockType === 'text') {
      const text = asString(block.text);
      if (text) events.push({ type: 'message', text });
    } else if (blockType === 'tool_use') {
      const tool = asString(block.name);
      if (!tool) continue;
      events.push({
        type: 'tool_use',
        tool,
        input: block.input,
        id: asString(block.id) ?? undefined,
      });
    }
  }
  return events;
}

/** user：content 里的 tool_result → tool_result（工具回执，不是 agent 说的话）。 */
function parseUser(event: Record<string, unknown>): readonly TransportEvent[] {
  const message = asRecord(event.message);
  const blocks = asArray(message?.content);
  const events: TransportEvent[] = [];
  for (const raw of blocks) {
    const block = asRecord(raw);
    if (!block || asString(block.type) !== 'tool_result') continue;
    events.push({
      type: 'tool_result',
      id: asString(block.tool_use_id) ?? undefined,
      text: stringifyContent(block.content),
    });
  }
  return events;
}

/**
 * result：本轮的收尾事件。
 * why 不把 result 的文本再上送成 message：assistant 事件里已经有同一段文本，
 *   重复上送会让聊天记录里同一句话出现两次。收尾信息由 runtime 的 done 事件带（text = 最后一条 message）。
 * 但 is_error 为真时必须报错 —— 那一轮其实是失败的。
 *
 * task_246：result 可能带 `api_error_status=429`（真机形状）—— **先判限流**：
 *   限流是「通道不可用」，与普通 cli_error 的处置不同（要熔断，不只是失败一次）。
 *   判据：结构化标记，**或**这一轮本身就是失败轮（is_error）且正文命中限流形状 ——
 *   成功的 result 只凭正文提到 429 不翻脸（那多半是任务内容本身）。
 */
function parseResult(event: Record<string, unknown>): readonly TransportEvent[] {
  const rateLimit = detectRateLimit(event);
  if (rateLimit && (rateLimit.structured || event.is_error === true)) {
    return [rateLimitEvent(rateLimit)];
  }
  if (event.is_error === true) {
    const message = asString(event.result) ?? asString(event.subtype) ?? 'claude 执行失败';
    return [{ type: 'error', message, code: 'cli_error' }];
  }
  // schema 面（@since task_1797914438765_3 · S3）：调用方给了 `--json-schema` ⇒ 成功回合的
  //   result 信封带 `structured_output`（对象）。**必须上送** —— 真机（claude 2.1.354）显示
  //   assistant **未必**把 JSON 写进正文（模型可以只调 StructuredOutput 工具就收尾），
  //   不上送就没有「最终结构化结果」可取，调用方只能拿到空正文。
  //   上送成 message（不新造事件类型）：公共事件面零扩词，调用方拿到的就是 CLI 的终局 JSON 文本。
  //   why 允许与 assistant 正文重复：正文与 structured_output 同值时会有两条 message ——
  //   取「最后一条 message」的调用方（reviewer 的 schema 面）天然拿到终局那份；
  //   不传 schema 的调用方（implementer）行为逐字不变（CLI 不会回 structured_output）。
  const structured = asRecord(event.structured_output);
  if (structured && Object.keys(structured).length > 0) {
    return [{ type: 'message', text: JSON.stringify(structured) }];
  }
  return [];
}

/** tool_result 的 content 可能是字符串，也可能是内容块数组。 */
function stringifyContent(content: unknown): string | undefined {
  const direct = asString(content);
  if (direct) return direct;
  const blocks = asArray(content);
  const texts: string[] = [];
  for (const raw of blocks) {
    const block = asRecord(raw);
    if (!block) continue;
    const text = asString(block.text);
    if (text) texts.push(text);
  }
  return texts.length > 0 ? texts.join('\n') : undefined;
}

/**
 * 造 Claude adapter。
 * @param options 权限模式 / 追加环境变量 / 配置根目录（仅单测注入）
 */
export function createClaudeAdapter(options: ClaudeAdapterOptions = {}): CliAdapter {
  const permissionMode = options.permissionMode ?? 'bypassPermissions';
  const extraEnv: Record<string, string> = {
    CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT: '1',
    ...(options.env ?? {}),
  };
  /**
   * 附加可写目录（@since task_1798285010139_126）—— prepare 里过滤好的那份，buildArgs 只渲染。
   *
   * why 在 prepare 过滤而不是 buildArgs：adapter 契约是 buildArgs 纯函数（拼参不许碰文件系统），
   *   而过滤要做 `statSync`（判 isDirectory）—— IO 只能落在 prepare 这个唯一的 IO 口子里
   *   （与 dsh adapter 同一条纪律，task_1797964724440_7 的先例）。
   * 缺省 = spawnOptions 不带 `extraWritableDirs` ⇒ 列表恒空 ⇒ argv 与本单之前**逐字相同**（零回归）。
   */
  let extraDirsForArgs: readonly string[] = [];

  return {
    kind: 'claude-code',
    binary: 'claude',
    outputMode: 'jsonl',
    buildArgs(prompt: string, spawnOptions: SpawnOptions = {}): readonly string[] {
      const args: string[] = [];
      // 角色级模型绑定（@since task_254_02）：claude 的模型旗标是 `--model <model>`。
      // 位置：**旗标先于位置参数**（prompt / session 参数之前）—— 与各家既有参数顺序一致
      //   （旗标在前、位置参数在后，人读命令时一眼能看见模型选择）。
      // 没有绑定（null / 缺省）⇒ **一个旗标都不加**，argv 与绑定功能落地前逐字相同。
      const model = spawnOptions.model;
      if (model) args.push('--model', model);
      args.push(
        '-p',
        prompt,
        '--output-format',
        'stream-json',
        // stream-json 在 print 模式下需要 --verbose 才会吐事件流。
        '--verbose',
        '--permission-mode',
        permissionMode
      );
      // 会话 id **原样透传**：claude 的语义是 uuid，传什么就是什么。
      const sessionId = spawnOptions.sessionId;
      if (sessionId) args.push('--resume', sessionId);
      // 最终结果 schema（@since task_1797456457006_1 · Agent 兼容 P0-3）：
      //   调用方给了 `responseSchema` ⇒ push `--json-schema <JSON串>`（help 原文 `--json-schema <schema>`，
      //   内联形态）；**没给 ⇒ 一个旗标都不加**，argv 与接线前逐字相同（增强缺席 = 零行为变更）。
      //   位置：会话旗标之后、流尾 —— schema 旗标不与 session 语义抢位置，紧挨调用方意图最直观。
      const schema = spawnOptions.responseSchema;
      if (schema) args.push('--json-schema', JSON.stringify(schema));
      // worker 面 MCP client（@since task_1797781999698_38）：CC 认得的形态是 `--mcp-config <JSON 文件>`；
      //   覆盖层文件由 prepare 落盘（这里只拼路径）。**没配 ⇒ 一个旗标都不加**（argv 与今天逐字相同）。
      if (options.claudeMcpClient && options.claudeMcpConfigDir) {
        args.push('--mcp-config', path.join(options.claudeMcpConfigDir, CLAUDE_MCP_CONFIG_FILE));
      }
      // —— 附加可写仓的**工具权限面**接线（@since task_1798285010139_126）——
      //   断链史：合同的 `workspace.extraRwPaths`（→ SpawnOptions.extraWritableDirs）此前只走到
      //   两层 FS 沙箱与审计留痕（bwrap `--bind` 白名单 + 交付审计 extraRwChanges / G2
      //   extra-repo-audit），**CC 的 argv 从来没拿到** `--add-dir` ⇒ bwrap 给了文件系统洞、
      //   CC 自己的许可门仍把 working 目录之外的落点全拦（真机实证 task_1798277139428_99 §7.1：
      //   三次连报 PERMISSION_CONFIRMATION_UNAVAILABLE，extra-rw 落点一个都写不了）。
      //   修法与 dsh 通道同一范式（task_1797964724440_7）：prepare 过滤（唯一 IO 口子）、这里纯渲染
      //   N 对 `--add-dir <dir>`（help 原文 `--add-dir <directories...>  More directories Claude can
      //   access`，2.1.348 fixtures 实读 + 2.1.358 本机实采同文，可重复）。位置在旗标区流尾
      //   （mcp-config 之后）—— 纯追加，不带时 argv 与接线前逐字相同（零回归）。
      for (const dir of extraDirsForArgs) args.push('--add-dir', dir);
      return args;
    },
    /**
     * 最终结果 schema 接线声明（@since task_1797456457006_1 · P0-3）——
     *   与 buildArgs 里的 `--json-schema` 装配一一对应（声明有、装配无 ⇒ 契约测试红）。
     */
    responseSchemaSupport: { flag: '--json-schema', form: 'inline-schema' },
    parseLine: parseClaudeLine,
    /**
     * 重试通知诊断（@since mission_1796622577507_9）：`api_retry` 通知的配额文案只在 Claude Code 的会话转写里
     * ⇒ 这里去读转写取证。运行时只采纳 `error{rate_limited, quota_exhausted}`；瞬态 / 取不到 ⇒ null（CLI 照旧重试）。
     */
    isRetryNotice: isClaudeRetryNotice,
    diagnoseRetry: (line, context) => diagnoseClaudeRetry(line, context, options.claudeConfigDir),
    async prepare(spawnOptions: SpawnOptions): Promise<SpawnOptions> {
      // —— 附加可写仓：把合同点名目录过滤成可安全交给 `--add-dir` 的列表（@since task_1798285010139_126）——
      //   同一把尺两道滤网：`checkExtraWritablePath`（绝对路径 / 禁 .. / 禁 .git / 禁 / / 禁 /proc·/dev，
      //   与派单面 / 白名单面同一把尺，纵深防御）与 `statSync().isDirectory()` 再剔掉不存在 /
      //   非目录的路径 —— 按白名单「宁可少给一个洞，也不让启动失败」的既有口径只剔不加旗标。
      //   IO 落在 prepare（唯一的 IO 口子），buildArgs 只消费结果 ⇒ 纯函数契约不破。
      extraDirsForArgs = (spawnOptions.extraWritableDirs ?? []).flatMap((dir) => {
        const checked = checkExtraWritablePath(dir);
        if (!checked.ok) return [];
        try {
          return statSync(checked.path).isDirectory() ? [checked.path] : [];
        } catch {
          return [];
        }
      });
      // —— 链接 worktree 的 git 目录也要进 CC 的许可面（@since task_1798297993019_29）——
      //   外层 bwrap 给了洞，CC 自己的许可门没拿到 `--add-dir` 就照样拦（与 task_1798285010139_126
      //   同一类断链，只是这次落在 git 目录上）。派生路径追加在滤网**之后**（那把尺拒 `.git` 段）；
      //   普通仓 / 主检出 ⇒ 空数组 ⇒ argv 逐字不变（零回归）。
      extraDirsForArgs = [...extraDirsForArgs, ...resolveExtraWritableGitDirs(extraDirsForArgs)];
      // 覆盖层落盘放在 prepare（adapter 契约：拼参是纯函数，IO 只走 prepare 钩子）；
      //   写失败 ⇒ 抛 ⇒ runtime 报 error{code:'spawn_failed'}（绝不吞错、绝不假成功）。
      const mcpClient = options.claudeMcpClient;
      if (mcpClient && options.claudeMcpConfigDir) {
        await ensureClaudeMcpConfig({ configDir: options.claudeMcpConfigDir, config: mcpClient });
      }
      return { ...spawnOptions, env: { ...extraEnv, ...(spawnOptions.env ?? {}) } };
    },
  };
}

/**
 * **能力声明**（@since task_1797400632662_18）—— 本文件这一版 adapter 的能力等级。
 *
 * 口径（逐条对应上面的实现，不是愿望）：
 *   - 流式：outputMode='jsonl' ⇒ 逐行机器事件；
 *   - schema：CLI 侧**有** `--json-schema`（claude --help 2.1.348 实读），本 adapter 已接线
 *     （@since task_1797456457006_1 · P0-3）：SpawnOptions.responseSchema 存在 ⇒ buildArgs
 *     push `--json-schema <JSON串>`；装配有单测证实，**真实运行样例已入仓**
 *     （@since task_1797914438765_3 · S3）：claude 2.1.354 真机回合的 result 信封带
 *     `structured_output`（对象）⇒ 本 adapter 把它上送成 message（终局结构化结果可取）；
 *     manifest 的 finalStructuredOutput 升档不在本单写域（manifest 只读），另立单；
 *   - resume：buildArgs 把 sessionId 原样透传给 `--resume`（UUID 语义）；
 *   - cancel：只有本地杀进程树（没有远端执行体可收）；
 *   - steer：没有这个钩子。
 *
 * 契约测试会从**代码**反推这些等级（改码不改声明 ⇒ 红；改声明不改码 ⇒ 红）。
 */
export const CLAUDE_ADAPTER_CAPABILITY: AdapterCapabilityDeclaration = {
  kind: 'claude-code',
  binary: 'claude',
  streaming: 'line-events',
  schema: 'wired',
  resume: 'session-id-flag',
  resumeFlag: '--resume',
  cancel: 'local-kill',
  steer: 'none',
  cliVersion: '2.1.348',
  evidence: [
    compatFixture('claude-code-2.1.348-version.txt'),
    compatFixture('claude-code-2.1.348-help.txt'),
    legacyFixture('claude-stream-json-2.1.337-glm-5.3-flash.jsonl'),
    // 真机 schema 面样例（task_1797914438765_3 · S3）：claude 2.1.354 带 `--json-schema` 的成功回合。
    'src/app/services/cli-transport/adapters/__fixtures__/task-1797914438765_3/claude-code-2.1.354-json-schema-reviewer-turn.jsonl',
    'src/app/__tests__/cli-transport-adapters.test.ts',
  ],
  notes: [
    '流式=逐行 JSONL（system/assistant/user/result 四类事件）。',
    'schema=--json-schema <JSON串>（help 实读 + 装配单测证实 + 真机回合样例：result 信封带 structured_output，本 adapter 上送成 message；manifest 升档另立单）。',
    'resume=--resume <uuid>（session id 原样透传）。',
    'cancel=本地 killTree；无远端执行体（claude 进程即执行体）。',
    'steer=无（CliAdapter 契约里没有 steer 钩子）。',
    '沙箱放行接线（@since task_1798285010139_126）：SpawnOptions.extraWritableDirs 经 prepare 过滤（checkExtraWritablePath + isDirectory）后逐条渲染成可重复的 `--add-dir <dir>`；不带字段 ⇒ argv 逐字不变。',
  ],
  docAnchor: 'Claude Code',
};
