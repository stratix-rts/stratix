/**
 * 文件职责：**Kimi CLI** 的 adapter —— `kimi --prompt "<prompt>" --output-format stream-json`
 *   的输出翻译。
 *   契约依据：docs/AGENT-MATRIX.md T1 行（headless: `kimi --prompt` / 会话恢复 `--session <id>`）。
 * 输入：kimi 的 stdout（**逐行 JSONL**，runtime 切好行）；stderr 的收尾提示行（会话 id，见下）。
 * 输出：TransportEvent[]。
 * 禁止事项：
 *   1. 在这里 spawn 进程 —— 纯函数，进程生命周期归 runtime.ts；
 *   2. 把纯文本硬说成「结构化输出」—— text 兼容面只吐文本，那是显式降级路径。
 *
 * ============ Kimi Code 2.9.0 真机调研（task_063 / task_217_01，2026-10-26 / 2026-12-05）============
 *   - `--yolo` 与 `--prompt` 互斥；prompt 模式自带工具执行，不再传 `--yolo`；
 *   - `--work-dir` 已废弃；runtime 将 `SpawnOptions.cwd` 传给进程 spawn，无需额外旗标；
 *   - stderr 尾行仍是 `To resume this session: kimi -r <id>`，id 为 `session_<uuid>`；
 *   - `--session <id>` resume 正常，id 原样透传。
 *
 * ============ 2.9.0 stream-json 契约（task_217_01 K2 实测，固定 fixture）============
 *   stdout 三行（真实形状，见 __fixtures__/task-217-01/kimi-stream-json-2.9.0.jsonl）：
 *     {"role":"meta","type":"system.version","version":"2.9.0"}
 *     {"role":"assistant","content":"<回答文本>"}
 *     {"role":"meta","type":"session.resume_hint","session_id":"session_<uuid>",
 *      "command":"kimi -r session_<uuid>","content":"To resume this session: kimi -r session_<uuid>"}
 *   归一口径（**按实测形状，不按 claude 事件猜**）：
 *     - `role=meta,type=system.version` → 忽略（只作版本诊断；不伪造 message / session）；
 *     - `role=assistant,content=<字符串>` → 一条 message；
 *     - `role=meta,type=session.resume_hint,session_id=<id>` → 一条 session（id 原样透传）；
 *     - 非 JSON 行 / 未知形状 → 静默跳过（协议演进留口）。
 *   why 特别小心 resume_hint 行：它**自带 content 字段**（"To resume this session: …"），
 *     那是续接提示、不是 agent 说的话 —— 把它当对话文本上送就是撒谎（也会重复上送）。
 *
 * ============ 1.52 时代考古：会话 id 从哪里拿（task_055，2026-10-25，kimi 1.48.0）============
 *   当时 stream-json 不带会话 id，会话 id 只在 stderr 收尾提示行里；
 *   2.9.0 起会话 id 也进了 stdout 事件（session.resume_hint.session_id）。
 *   故：stderr 收尾提示行的解析**保留**（text 兼容面与旧版本仍靠它），
 *   stdout 侧另认 2.9.0 的 resume_hint 事件。
 *
 * ============ 失败后诊断（@since task_253）============
 *   kimi 配额耗尽时，CLI 的 stdout / stderr **一个字都没提 429 / 配额** ——
 *   真原因（`errorName=quota_exhausted` / `statusCode=429`）只写在**它自己的会话日志**里。
 *   ⇒ 纯解析钩子看不到 ⇒ 这里额外提供 `diagnoseFailure`（**唯一的文件 IO 口**，
 *   读口见 cli-transport/kimi-session-log.ts），把会话日志翻译成 `error{rate_limited}`，
 *   让配额耗尽能进既有熔断。
 *
 * ============ 普通 worker 的默认档位（task_217_02_02）============
 *   普通 `createKimiAdapter()` **默认**走真实 2.9.0 的 `--output-format stream-json`
 *   （此前是整段纯文本）：文本模式只能拿最终一段文字，机器事件/会话 id 都在 stream-json 里。
 *   旧 text 兼容面（`parseKimiOutput` + `streamJson: false`）保留，
 *   但**默认执行面必须 jsonl** —— 兼容函数留着，不当默认。
 *
 * @since v3.8（task_023）；v3.31（task_055）stderr 收割会话 id；
 * task_217_02_02 普通 worker 默认升级为 stream-json。
 */

import { defaultKimiSessionsDir, findKimiSessionLog } from '../kimi-session-log';
import {
  QUOTA_EXHAUSTED_TYPE_CODES,
  classifyRateLimitKind,
  normalizeTypeCode,
} from '../rate-limit-breaker';
import {
  asArray,
  asRecord,
  asString,
  buildRateLimitEvidence,
  tryParseJson,
  type CliAdapter,
  type CliFailureContext,
  type SpawnOptions,
  type TransportEvent,
} from '../transport';

import {
  compatFixture,
  legacyFixture,
  type AdapterCapabilityDeclaration,
} from './capability';

/**
 * 解析 kimi 的**旧 text / 整段 JSON** 输出（兼容面；默认执行面已不用它）。
 * why 还认 JSON：kimi 在某些配置下会吐 JSON（结构化弱但不是没有）——
 *   认得就按 JSON 解，解不出就交回 runtime 的「整段当文本」兜底。
 */
export function parseKimiOutput(text: string): readonly TransportEvent[] {
  const doc = tryParseJson(text);
  if (!doc) return [];

  const events: TransportEvent[] = [];

  // 会话 id（各版本字段名不一样，都认一遍）。
  const sessionId =
    asString(doc.session_id) ?? asString(doc.sessionId) ?? asString(doc.session) ?? null;
  if (sessionId) events.push({ type: 'session', sessionId });

  // 文本：常见的几种字段名。
  const direct =
    asString(doc.text) ??
    asString(doc.output) ??
    asString(doc.response) ??
    asString(doc.result) ??
    asString(doc.message);
  if (direct) {
    events.push({ type: 'message', text: direct });
    return events;
  }

  // 消息数组形态。
  for (const raw of asArray(doc.messages)) {
    const item = asRecord(raw);
    if (!item) continue;
    const itemText = asString(item.text) ?? asString(item.content);
    if (itemText) events.push({ type: 'message', text: itemText });
  }

  return events;
}

/** kimi stderr 收尾提示行的会话 id（2.x 带 session_ 前缀，1.52 时代为裸 uuid）。 */
const KIMI_RESUME_HINT_RE =
  /To resume this session:\s*kimi\s+\S+\s+((?:session_)?[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})/;

/**
 * 解析 kimi 的 stderr 行：只认收尾提示行里的会话 id，其余（日志噪声）静默跳过。
 * 契约：只产出 session 事件（stderr 不是对话内容，runtime 也只收 session —— 双保险）。
 */
export function parseKimiStderrLine(line: string): readonly TransportEvent[] {
  const match = KIMI_RESUME_HINT_RE.exec(line);
  return match ? [{ type: 'session', sessionId: match[1] }] : [];
}

/**
 * 解析一行 kimi stream-json（2.9.0 实测形状 + 旧版 Atlas 副驾的 content block 形态）。
 *
 * 口径（逐条对应真实 fixture）：
 *   - 会话 id：`session_id` / `sessionId` 原样透传（2.9.0 在 meta/session.resume_hint 里给）；
 *   - `role=assistant` 的字符串 content → 一条 message；
 *   - `role=assistant` 的 content 数组 → text 块产 message，工具块产 tool_use / tool_result；
 *   - 顶层 `type=tool_call|tool_use|tool_result` 的事件 → 按实际字段归一（不仿造别家私有字段）；
 *   - `role=meta`（system.version / session.resume_hint 等）→ **只**可能产出 session，
 *     绝不把它的 content（续接提示文本）当对话文本上送；
 *   - 非 JSON 行 / 未知形状 → 静默跳过。
 */
export function parseKimiStreamJsonLine(line: string): readonly TransportEvent[] {
  const doc = tryParseJson(line);
  if (!doc) return [];
  const events: TransportEvent[] = [];

  // 会话 id 原样透传（不解释、不改写 —— 各家 session id 语义不同，传输层不归一）。
  const sessionId = asString(doc.session_id) ?? asString(doc.sessionId) ?? null;
  if (sessionId) events.push({ type: 'session', sessionId });

  const role = asString(doc.role);
  const type = asString(doc.type) ?? '';

  // 顶层工具事件（2.9.0 与旧版 Atlas 副驾都可能出现）。
  events.push(...parseKimiToolEvent(doc, type));

  // 对话正文：只有 assistant 角色才产出 message。
  // why 严格按 role 判：meta 行的 content 是「续接提示」这类元信息，不是 agent 说的话。
  const content = doc.content;
  if (role === 'assistant') {
    if (typeof content === 'string') {
      if (content.length > 0) events.push({ type: 'message', text: content });
    } else {
      for (const raw of asArray(content)) {
        const item = asRecord(raw);
        if (!item) continue;
        const itemType = asString(item.type) ?? '';
        if (itemType === 'text') {
          const text = asString(item.text);
          if (text) events.push({ type: 'message', text });
        } else {
          events.push(...parseKimiToolEvent(item, itemType));
        }
      }
    }
  } else if (role === null) {
    // role 缺失（旧版容错）：沿用旧口径 —— 字符串 content 不上送，数组块照旧归一。
    for (const raw of asArray(content)) {
      const item = asRecord(raw);
      if (!item) continue;
      const itemType = asString(item.type) ?? '';
      if (itemType === 'text') {
        const text = asString(item.text);
        if (text) events.push({ type: 'message', text });
      } else {
        events.push(...parseKimiToolEvent(item, itemType));
      }
    }
  }

  return events;
}

/**
 * 把一条（顶层或 content 块）事件归一成工具事件。
 * why 认两种输出：content block 形态与顶层 `tool_*` 形态，统一进公共 TransportEvent 词表。
 */
function parseKimiToolEvent(item: Record<string, unknown>, fallbackType: string): readonly TransportEvent[] {
  const events: TransportEvent[] = [];
  const itemType = asString(item.type) ?? fallbackType;
  const name = asString(item.tool_name) ?? asString(item.toolName) ?? asString(item.tool) ?? asString(item.name);
  const id = asString(item.tool_call_id) ?? asString(item.toolUseId) ?? asString(item.id) ?? undefined;
  if (name && /tool[_-]?(?:call|use)/i.test(itemType)) {
    events.push({ type: 'tool_use', tool: name, input: item.arguments ?? item.input, ...(id ? { id } : {}) });
    return events;
  }
  if (/tool[_-]?result/i.test(itemType) || asString(item.role) === 'tool') {
    const text = asString(item.text) ?? asString(item.content)
      ?? (item.content === undefined ? undefined : JSON.stringify(item.content));
    events.push({ type: 'tool_result', ...(name ? { tool: name } : {}), ...(text ? { text } : {}), ...(id ? { id } : {}) });
  }
  return events;
}

// ============================================================================
// 失败后诊断（@since task_253）：会话日志 → 限流事件
// ============================================================================
//
// 事故（2026-12-06 21:02，task_1796562178525_4）：kimi 配额耗尽时 CLI 的
// stdout / stderr **一个字都没提 429 / 配额** —— 真原因只写在 kimi 自己的会话日志里：
//
//   2026-12-06T13:03:00.461Z WARN  llm request failed  turnStep=0.1 model=kimi-code/k3.1-pro
//     errorName=quota_exhausted
//     errorMessage="You've reached your weekly (7-day) usage limit. …"
//     statusCode=429
//
// ⇒ 纯解析钩子（parseLine / parseStderrLine）永远看不到它 —— 必须**失败后**去读会话日志。

/**
 * 从一行 kimi 会话日志里解析出的**失败信号**（@since task_253）。
 *
 * why 单独成型：日志行是「日志格式」，公共事件词汇表是「事件格式」——
 *   两者的桥就是这两个纯函数（判定口径全在这一处，便于单测钉住）。
 */
export interface KimiFailureLogEntry {
  /** 行首 ISO 时间戳 → ms（行首没有合法时间戳 ⇒ null）。 */
  readonly atMs: number | null;
  /** `errorName=<token>`（必抽 —— 抽不出就不是这类行）。 */
  readonly errorName: string;
  /** `statusCode=<整数>`（没有 ⇒ null）。 */
  readonly statusCode: number | null;
  /** `errorMessage="…"`（双引号串；没有 ⇒ null）。 */
  readonly errorMessage: string | null;
}

/** 会话日志里「请求失败」那一行的固定标记。 */
const KIMI_FAILURE_MARKER = 'llm request failed';

/** 行首 ISO 时间戳（`2026-12-06T13:03:00.461Z`）。 */
const KIMI_LOG_TIMESTAMP_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?)/;

/** `errorName=<token>`（token = 一串非空白字符）。 */
const KIMI_ERROR_NAME_RE = /\berrorName=(\S+)/;

/** `statusCode=<整数>`。 */
const KIMI_STATUS_CODE_RE = /\bstatusCode=(\d+)/;

/** `errorMessage="…"`（双引号串；引号内不再转义 —— 上游原话里没有双引号）。 */
const KIMI_ERROR_MESSAGE_RE = /\berrorMessage="([^"]*)"/;

/**
 * 解析一行 kimi 会话日志里的**失败信号**（@since task_253）—— **纯函数**。
 *
 * 口径：
 *   - 只认**含 `llm request failed`** 的行（那才是上游拒绝的那一行；
 *     同一份日志里还有 `llm config` / `llm request` 等普通行 —— 一律不认）；
 *   - 抽四样东西：行首 ISO 时间戳（→ ms）、`errorName` / `statusCode` / `errorMessage`；
 *   - **抽不出 `errorName` ⇒ null**（不是这类行就别硬编一个）。
 */
export function parseKimiFailureLogLine(line: string): KimiFailureLogEntry | null {
  if (!line.includes(KIMI_FAILURE_MARKER)) return null;
  const errorNameMatch = KIMI_ERROR_NAME_RE.exec(line);
  if (!errorNameMatch) return null;

  const timestampMatch = KIMI_LOG_TIMESTAMP_RE.exec(line.trim());
  const atMs = timestampMatch ? Date.parse(timestampMatch[1]) : Number.NaN;
  const statusCodeMatch = KIMI_STATUS_CODE_RE.exec(line);
  const messageMatch = KIMI_ERROR_MESSAGE_RE.exec(line);

  return {
    atMs: Number.isFinite(atMs) ? atMs : null,
    errorName: errorNameMatch[1],
    statusCode: statusCodeMatch ? Number(statusCodeMatch[1]) : null,
    errorMessage: messageMatch ? messageMatch[1] : null,
  };
}

/**
 * kimi 自己的「普通限流」类型码（@since task_253）—— 归一化后比较。
 *
 * why 与配额族**分开列**：配额族（{@link QUOTA_EXHAUSTED_TYPE_CODES}）走**长窗口**冷却，
 *   普通限流走**短退避** —— 混在一起会把通道封过头（宁窄勿宽）。
 */
const KIMI_RATE_LIMIT_TYPE_CODES: readonly string[] = [
  'rate_limit',
  'rate_limited',
  'rate_limit_error',
  'rate_limit_exceeded',
  'too_many_requests',
];

/**
 * 把一条失败信号翻译成**限流事件**（@since task_253）—— **纯函数**。
 *
 * ============ 判据（宁窄勿宽）============
 *   满足其一才算限流家族：
 *     - `statusCode === 429`；
 *     - `errorName` 归一化后落在配额族 ∪ 普通限流族。
 *   不满足 ⇒ `null`（`network_error` / `500` / `502` / `401` 这类**仍是 `nonzero_exit`**）。
 *
 * ============ 时效 ============
 *   该行时间戳 `< sinceMs - 5000` ⇒ `null`（续接会话里**上一轮**的旧失败不许冒领）。
 *
 * ============ 分类 ============
 *   复用既有分类器 {@link classifyRateLimitKind}（**不另写一套正则**）——
 *   证据 = 数值码（statusCode）+ 类型码（errorName）+ 错误语境文本（errorMessage）。
 *
 * ============ 恢复时间：不编造 ============
 *   **不带 `resetAt`、不带 `retryAfterMs`** —— kimi 只说「7 天窗口结束时重置」，没给确切时刻
 *   （宁可让上层走可审计的保守默认窗口，也不编一个精确的 resetAt）。
 *
 * @param sinceMs 本轮的起始时刻（= `CliFailureContext.startedAt`）。
 */
export function kimiFailureToRateLimitEvent(
  failure: KimiFailureLogEntry,
  sinceMs: number
): TransportEvent | null {
  const normalized = normalizeTypeCode(failure.errorName);
  const isRateLimitFamily =
    failure.statusCode === 429 ||
    QUOTA_EXHAUSTED_TYPE_CODES.includes(normalized) ||
    KIMI_RATE_LIMIT_TYPE_CODES.includes(normalized);
  if (!isRateLimitFamily) return null;

  // 时效：上一轮的旧失败不许冒领（没有时间戳 ⇒ 无法判定旧 ⇒ 不据此拒绝）。
  if (failure.atMs !== null && failure.atMs < sinceMs - 5000) return null;

  const kind = classifyRateLimitKind({
    numericCodes: failure.statusCode === null ? [] : [failure.statusCode],
    typeCodes: [failure.errorName],
    texts: failure.errorMessage === null ? [] : [failure.errorMessage],
  });

  const detail = [failure.errorName, failure.statusCode === null ? null : String(failure.statusCode)]
    .filter((part): part is string => part !== null)
    .join(' / ');
  const upstream = failure.errorMessage ?? '';
  const evidence = buildRateLimitEvidence({
    source: 'kimi-code session log',
    errorName: failure.errorName,
    statusCode: failure.statusCode,
    errorMessage: failure.errorMessage,
  });

  return {
    type: 'error',
    message: `Kimi 上游限流（${detail}）：${upstream}`,
    code: 'rate_limited',
    rateLimitKind: kind,
    ...(evidence !== '' ? { evidence } : {}),
  };
}

/**
 * **失败后诊断**（@since task_253）：读 kimi 自己的会话日志 → 限流事件。
 *
 * 口径：
 *   1. 按「子进程实际工作目录 + 本轮起始时刻（或 --session <id>）」找到这次会话；
 *   2. 取日志里**最后一条**能被 {@link parseKimiFailureLogLine} 认出的行；
 *   3. 交给 {@link kimiFailureToRateLimitEvent} 翻译；
 *   4. 找不到 / 抛错 ⇒ `null`（**自己不抛** —— 诊断失败不该让整轮任务失败）。
 */
export async function diagnoseKimiFailure(
  context: CliFailureContext,
  sessionsDir: string
): Promise<TransportEvent | null> {
  try {
    const sessionId = context.spawnOptions.sessionId;
    const hit = findKimiSessionLog(sessionsDir, {
      // cwd 为 undefined = 子进程继承了本进程 cwd ⇒ 用本进程 cwd 去认会话。
      cwd: context.cwd ?? process.cwd(),
      sinceMs: context.startedAt,
      ...(typeof sessionId === 'string' && sessionId.length > 0 ? { sessionId } : {}),
    });
    if (!hit) return null;

    let last: KimiFailureLogEntry | null = null;
    for (const line of hit.logText.split('\n')) {
      const parsed = parseKimiFailureLogLine(line);
      if (parsed) last = parsed;
    }
    if (!last) return null;

    return kimiFailureToRateLimitEvent(last, context.startedAt);
  } catch {
    return null;
  }
}

export interface KimiAdapterOptions {
  /** 旧配置兼容：2.x prompt 模式不可与 --yolo 同用，adapter 忽略此值。 */
  readonly yolo?: boolean;
  /** 旧配置兼容：工作目录由 SpawnOptions.cwd 传递，此值不再生成 CLI 参数。 */
  readonly workDir?: string;
  /** 追加的环境变量。 */
  readonly env?: Readonly<Record<string, string>>;
  /** Atlas 副驾首发使用工具白名单 agent；续发时 CLI 会话已保存该 profile。 */
  readonly agentFile?: string;
  /**
   * 输出档位（@since task_217_02_02）：
   *   - 缺省 / true → 真实 2.9.0 stream-json（`--output-format stream-json`，jsonl 逐行解析）；
   *   - 显式 false   → 旧 text 兼容面（整段纯文本，jsonl 解析不适用）。
   */
  readonly streamJson?: boolean;
  /**
   * Kimi 会话根目录（@since task_253）—— 失败后诊断时读它的会话日志。
   * 缺省 {@link defaultKimiSessionsDir}（`~/.kimi-code/sessions`）；单测注入临时目录。
   */
  readonly sessionsDir?: string;
}

/** 造 Kimi adapter。 */
export function createKimiAdapter(options: KimiAdapterOptions = {}): CliAdapter {
  // 缺省即 stream-json（task_217_02_02：普通 worker 已升级为真实 2.9.0 机器事件面）。
  const useStreamJson = options.streamJson !== false;
  return {
    kind: 'kimi',
    binary: 'kimi',
    outputMode: useStreamJson ? 'jsonl' : 'text',
    buildArgs(prompt: string, spawnOptions: SpawnOptions = {}): readonly string[] {
      const args: string[] = [];
      // 角色级模型绑定（@since task_254_02）：kimi 的模型旗标是 `--model <model>`（短旗标 `-m`）。
      // 位置：**旗标先于位置参数**（prompt / session 参数之前）—— 与各家既有参数顺序一致。
      // 没有绑定（null / 缺省）⇒ **一个旗标都不加**，argv 与绑定功能落地前逐字相同。
      const model = spawnOptions.model;
      if (model) args.push('--model', model);
      // 会话 id 原样透传：kimi 的语义是「resume 那个 session」。
      const sessionId = spawnOptions.sessionId;
      if (sessionId) args.push('--session', sessionId);
      else if (options.agentFile) args.push('--agent-file', options.agentFile);
      if (useStreamJson) args.push('--output-format', 'stream-json');
      args.push('--prompt', prompt);
      return args;
    },
    parseLine: useStreamJson ? parseKimiStreamJsonLine : parseKimiOutput,
    parseStderrLine: parseKimiStderrLine,
    /**
     * 失败后诊断（@since task_253）：kimi 的失败原因**只在它自己的会话日志里**
     * （stdout / stderr 一个字都不提 429 / 配额）⇒ 这里去读会话日志取证。
     * 运行时只采纳它返回的 `error{code:'rate_limited'}`；找不到 / 读不动 ⇒ null（回落 nonzero_exit）。
     */
    diagnoseFailure: (context: CliFailureContext): Promise<TransportEvent | null> =>
      diagnoseKimiFailure(context, options.sessionsDir ?? defaultKimiSessionsDir()),
    async prepare(spawnOptions: SpawnOptions): Promise<SpawnOptions> {
      if (!options.env) return spawnOptions;
      return { ...spawnOptions, env: { ...options.env, ...(spawnOptions.env ?? {}) } };
    },
  };
}

/**
 * **能力声明**（@since task_1797400632662_18）—— 本文件这一版 adapter 的能力等级。
 *
 * 口径（逐条对应上面的实现，不是愿望）：
 *   - 流式：普通 worker 缺省即 `--output-format stream-json` ⇒ 逐行机器事件
 *     （text 兼容面还在，但不再是默认执行面）；
 *   - schema：kimi 2.10.1 的 `--help` 里**没有** JSON Schema 旗标 ⇒ unsupported；
 *   - resume：buildArgs 把 sessionId 透传给 `--session <id>`；
 *   - cancel：只有本地杀进程树；
 *   - steer：没有这个钩子。
 */
export const KIMI_ADAPTER_CAPABILITY: AdapterCapabilityDeclaration = {
  kind: 'kimi',
  binary: 'kimi',
  streaming: 'line-events',
  schema: 'unsupported',
  resume: 'session-id-flag',
  resumeFlag: '--session',
  cancel: 'local-kill',
  steer: 'none',
  cliVersion: '2.10.1',
  evidence: [
    compatFixture('kimi-2.10.1-version.txt'),
    compatFixture('kimi-2.10.1-help.txt'),
    legacyFixture('kimi-stream-json-2.9.0.jsonl'),
    'src/app/__tests__/cli-transport-adapters.test.ts',
  ],
  notes: [
    '流式=逐行 JSONL（普通 worker 缺省 stream-json；text 兼容面保留但非默认）。',
    'schema=unsupported：kimi 2.10.1 --help 无 JSON Schema 旗标（help 实读）。',
    'resume=--session <id>（session id 原样透传）。',
    'cancel=本地 killTree；无远端执行体可收。',
    'steer=无（CliAdapter 契约里没有 steer 钩子）。',
  ],
  docAnchor: 'Kimi CLI',
};
