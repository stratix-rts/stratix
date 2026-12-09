/**
 * 文件职责：**OpenClaw** 的 adapter —— `openclaw agent --message "<prompt>" --json` 的输出翻译。
 *   契约依据：docs/AGENT-MATRIX.md T1 行（headless 走「sessions API（本机 gateway）」，
 *   本实现落在 CLI 侧：openclaw 的 CLI 会打到同一个 gateway，会话体系原生）。
 * 输入：openclaw 的 stdout（**一个 pretty-print 的 JSON 文档**，runtime 整段收下）。
 * 输出：TransportEvent[]。
 * 禁止事项：
 *   1. 在这里 spawn 进程 —— 纯函数，进程生命周期归 runtime.ts；
 *   2. 把输出当 JSONL 逐行解 —— openclaw 的 `--json` 是 **pretty-print**（缩进换行），
 *      逐行解会每行都解析失败（这是 openclaw 独有的坑，故它是 json 模式而不是 jsonl）。
 *
 * 输出信封（两代形状都认）：
 *   ① gateway 实测形状（2026-10-25，openclaw 2026.4.2 真机两轮验证）：
 *      {"runId":"...","status":"ok","summary":"completed",
 *       "result":{"payloads":[{"text":"..."}],"meta":{"durationMs":...,
 *       "agentMeta":{"sessionId":"...","provider":"...","model":"..."},"aborted":false}}}
 *      —— 文本在 result.payloads[].text，会话 id 在 result.meta.agentMeta.sessionId。
 *      （task_035 时只认顶层扁平信封，两处都解析不到 —— 实证 bug，task_055 修。）
 *   ② 扁平简形（历史兼容）：{"payloads":[{"text":"..."}],"meta":{...},"delivery":{...}}
 *      与 {"result":"...","sessionId":"..."}。
 *
 * 会话策略（task_055 真机实测）：`--session-id <id>` 支持调用方自选 id ——
 *   首发生成 uuid 传入即建立同名 session，续发同 id 命中同一会话且上下文保留
 *   （实测两轮同 id + 暗号记忆命中）；并且自选 id 避免「无路由参数时落到 gateway
 *   主会话」的副作用。故 prepare 在「无 sessionId 且无 agentId」时生成 uuid。
 *
 * @since v3.8（task_023）；v3.31（task_055）result 信封解析 + uuid 会话种子。
 * @since mission_openclaw_model_passthrough 角色级模型绑定：本通道**支持指定模型**（在 MODEL_FLAG_KINDS
 *   白名单里）—— buildArgs 把 spawnOptions.model 原样映射成 `--model <model>`，
 *   模型 id 形如 `newapi/qwen4-35b-a3b`（provider/model）。
 *
 * ============ 上游限流（@since task_1796765158931_4，2026-12-09 真机取证）============
 *   - 以前上游 429 的终局错误信封只落 `error{code:'cli_error'}` ⇒ 任务落「CLI 报错」、**不进熔断**
 *     ⇒ 额度没了还「换个任务再撞一轮」；
 *   - 现在 `doc.error` / `result.error` 两处都经 `openclawErrorEvent` 归一（口径照 adapters/dsh.ts 的
 *     `dshErrorEvent`）：限流语境 ⇒ `error{code:'rate_limited', rateLimitKind, evidence}`；
 *     分类**只用** rate-limit-breaker.ts 的 `classifyRateLimitKind`（唯一分类器，不另写正则）——
 *     配额耗尽（2056 / 配额文案）走长窗口熔断，裸 429 只是 transient；
 *   - 真机原文（任务归档 session.log）：
 *       All models failed (4): newapi/glm-5.4: 429: {"error":{"message":"…","type":"1310"},"type":"error"} (rate_limit) | kimi/k3.1-pro: 429: {…
 *       API Error: Request rejected (429) · 已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056)
 *   - 证据采集与 dsh 有一处不同：dsh 只认「第一个 `{` 到最后一个 `}` 能整体解析」的那一段，而 openclaw 的
 *     `All models failed (N): … | …` 一行里嵌着**多个** JSON 对象、整段解析不了 ⇒ 这里直接用正则把文案里
 *     所有 `"type":"<字符串>"` 的值刨出来当类型码（见 extractOpenclawTypeCodes）。
 *
 * ============ 本地进程只是网关的客户端（@since task_1796765158931_4）============
 *   - `openclaw agent --session-id <uuid> --message … --json` 跑的**本地进程只是网关的客户端**：
 *     真正干活的是网关侧的 agent run（工具调用、往 worktree 写文件、提交都在那边）；
 *   - 所以取消 / 超时后 killTree 只杀得掉这个客户端，**必须显式中止网关侧 run**：
 *       `openclaw gateway call chat.abort --params '{"sessionKey":"agent:<agentId>:explicit:<uuid>"}' --json --timeout 6000`
 *     真机实测（2026-12-09）：判死后 worker 起的进程在判死后 +3 / +10 / +20 秒都还在，执行上面这条
 *     3 秒内消失，会话 status=killed；
 *   - 会话键的事实：`--session-id <uuid>`（不带 `--agent`）落在 `agent:main:explicit:<uuid>`；
 *     `--agent <id>` 模式落的是那个 agent 的**主会话**、不是本任务独占的 ⇒ **不能去中止它**
 *     （runtime 在没有独占会话 id 时不执行任何命令，只在结果里如实标注）；
 *   - 两个钩子都是纯函数（拼 argv / 翻回执），进程只在 runtime.ts 里起。
 */

import { randomUUID } from 'crypto';

import {
  classifyRateLimitKind,
  extractParenthesizedCodes,
  type RateLimitEvidence,
} from '../rate-limit-breaker';
import {
  asArray,
  asRecord,
  asString,
  buildRateLimitEvidence,
  tryParseJson,
  type CliAdapter,
  type RemoteStopEvidence,
  type SpawnOptions,
  type TransportEvent,
} from '../transport';

// ============================================================================
// 上游限流归一（@since task_1796765158931_4）—— 纯函数，分类只交给 rate-limit-breaker.ts
// ============================================================================

/** 文案里最多刨出几个类型码（有界：文案是上游给的，不许它决定这里的开销）。 */
const TYPE_CODE_MAX = 20;

/** 没有信息量的类型码（外层信封的 `"type":"error"` 人人都有，区分不了限流类别）。 */
const UNINFORMATIVE_TYPE_CODES: readonly string[] = ['error'];

/**
 * openclaw 错误文案是不是「上游限流」语境（宁窄勿宽）：
 *   - 以 HTTP 状态 429 **起头**（`429: {…}` / `429 Too Many Requests`）；
 *   - 含 `rate_limit` / `rate limit` / `too many requests` 字样（不分大小写）；
 *   - 含 `All models failed` **且带** `429`（终局汇总行：多个模型逐个 429）；
 *   - 带**括号码** `(429)`（终局错误 `API Error: Request rejected (429) · …` 的载体 —— 与分类器读厂商码用的是
 *     同一个采集器 `extractParenthesizedCodes`，2026-12-09 真机原文 2 就是这个形状）。
 * 其它一切（缺凭据 / 模型不存在 / 普通句子 / 光有裸数字 `4290`）⇒ **不是**限流语境。
 *
 * why 这么窄：它只决定「要不要交给限流分类器」—— 认错了会把普通失败记成限流、让熔断器凭空封通道；
 * 认漏了只是维持今天的 cli_error（不会更坏）。
 */
export function isOpenclawRateLimitMessage(message: string): boolean {
  return (
    /^\s*429\b/.test(message) ||
    /rate[_\s]limit|too\s+many\s+requests/i.test(message) ||
    (/all\s+models\s+failed/i.test(message) && /\b429\b/.test(message)) ||
    extractParenthesizedCodes(message).includes(429)
  );
}

/**
 * 从文案里刨出所有 `"type":"<字符串>"` 的值当结构化类型码（去重；丢掉 `error` 这种没有信息量的）。
 *
 * why 不用 dsh 的 extractEmbeddedTypeCodes：openclaw 的 `All models failed (N): … | …` 一行里嵌着**多个**
 *   JSON 对象，整段解析不了 ⇒ 那套只能得到空数组。这里按字面刨（允许 `:` 两侧有空白），
 *   解析不出 ⇒ 空数组（**不编造**）。
 */
export function extractOpenclawTypeCodes(message: string): readonly string[] {
  const codes: string[] = [];
  for (const match of message.matchAll(/"type"\s*:\s*"([^"]+)"/g)) {
    const value = match[1];
    if (UNINFORMATIVE_TYPE_CODES.includes(value) || codes.includes(value)) continue;
    codes.push(value);
    if (codes.length >= TYPE_CODE_MAX) break;
  }
  return codes;
}

/**
 * 把一条 openclaw 错误文案翻成事件（口径照 dsh 的 `dshErrorEvent`）：
 *   - 限流语境（{@link isOpenclawRateLimitMessage}）⇒ `error{code:'rate_limited', rateLimitKind, evidence}`；
 *   - 否则 ⇒ `error{code:'cli_error'}`（与归一化之前逐字相同）。
 *
 * 证据：`numericCodes` = 括号内的数字码（`(2056)` / `(429)`）；`typeCodes` = 文案里所有 `"type":"…"}` 的值；
 * `texts` = [整条文案]。分类**只**交给 `classifyRateLimitKind`（唯一分类器）。
 *
 * @param message 错误信封里的文案（`error.data.message` / `error.message`；兜底文案由调用方先折好再传进来）。
 */
export function openclawErrorEvent(message: string): TransportEvent {
  if (!isOpenclawRateLimitMessage(message)) {
    return { type: 'error', message, code: 'cli_error' };
  }

  const evidence: RateLimitEvidence = {
    numericCodes: extractParenthesizedCodes(message),
    typeCodes: extractOpenclawTypeCodes(message),
    texts: [message],
  };
  // 上游原始证据（@since task_268 的口径）：厂商码 / 配额文案就在原文里 —— 归一化文案分不出
  // 「配额耗尽」与「普通限流」，原文能分。
  const evidenceText = buildRateLimitEvidence(message);

  return {
    type: 'error',
    message,
    code: 'rate_limited',
    rateLimitKind: classifyRateLimitKind(evidence),
    ...(evidenceText !== '' ? { evidence: evidenceText } : {}),
  };
}

/** 解析 openclaw 的 JSON 输出（两代信封形状，见文件头）。 */
export function parseOpenclawOutput(text: string): readonly TransportEvent[] {
  const doc = tryParseJson(text);
  if (!doc) return [];

  const events: TransportEvent[] = [];

  // —— gateway 实测形状：文本与会话 id 都包在 result 里（task_055）——
  const result = asRecord(doc.result);
  const resultMeta = asRecord(result?.meta);
  const agentMeta = asRecord(resultMeta?.agentMeta);

  // —— 会话 id：信封各处都可能出现，都认一遍（哪处有就用哪处；新旧两代全覆盖）——
  const meta = asRecord(doc.meta);
  const delivery = asRecord(doc.delivery);
  const sessionId =
    asString(agentMeta?.sessionId) ??
    asString(agentMeta?.session_id) ??
    asString(doc.sessionId) ??
    asString(doc.session_id) ??
    asString(result?.sessionId) ??
    asString(meta?.sessionId) ??
    asString(meta?.session_id) ??
    asString(meta?.sessionKey) ??
    asString(delivery?.sessionId) ??
    asString(delivery?.sessionKey);
  if (sessionId) events.push({ type: 'session', sessionId });

  // —— 回答文本 ——
  let text2: string | null = null;
  for (const raw of asArray(result?.payloads)) {
    const payload = asRecord(raw);
    if (!payload) continue;
    const value = asString(payload.text) ?? asString(payload.body) ?? asString(payload.message);
    if (value) {
      text2 = text2 ? `${text2}\n${value}` : value;
    }
  }
  if (!text2) {
    for (const raw of asArray(doc.payloads)) {
      const payload = asRecord(raw);
      if (!payload) continue;
      const value = asString(payload.text) ?? asString(payload.body) ?? asString(payload.message);
      if (value) {
        text2 = text2 ? `${text2}\n${value}` : value;
      }
    }
  }
  if (!text2) {
    text2 = asString(doc.result) ?? asString(doc.text) ?? asString(doc.reply) ?? asString(doc.output);
  }
  if (!text2) {
    for (const raw of asArray(doc.messages)) {
      const item = asRecord(raw);
      if (!item) continue;
      const value = asString(item.text) ?? asString(item.content);
      if (value) text2 = text2 ? `${text2}\n${value}` : value;
    }
  }
  if (text2) events.push({ type: 'message', text: text2 });

  // —— 失败：aborted / 错误信封（两代形状的 aborted 都认）——
  if (meta?.aborted === true || resultMeta?.aborted === true) {
    events.push({ type: 'error', message: 'openclaw 运行被中止', code: 'cli_error' });
    return events;
  }
  const error = asRecord(doc.error) ?? asRecord(result?.error);
  if (error) {
    const data = asRecord(error.data);
    const message = asString(data?.message) ?? asString(error.message) ?? 'openclaw 报错';
    // 上游 429 也走这条路（openclawErrorEvent：限流语境 ⇒ rate_limited，否则照旧 cli_error）。
    events.push(openclawErrorEvent(message));
  }

  return events;
}

// ============================================================================
// 终止后中止网关侧 run（@since task_1796765158931_4）—— 纯函数，进程只在 runtime.ts 里起
// ============================================================================

/** 中止命令给网关调用的 `--timeout`（ms）：必须短于 runtime 的有界等待（8000），留出回执落地的余量。 */
export const OPENCLAW_STOP_CALL_TIMEOUT_MS = 6000;

/** 网关默认 agent id —— `--session-id <uuid>`（不带 `--agent`）的会话就落在这个 agent 的 `explicit` 段下。 */
const DEFAULT_STOP_AGENT_ID = 'main';

/** 中止命令的回执 / 错误文案进 detail 时的封顶（字符）—— 终局 error 会落进任务 output，必须有界。 */
const STOP_DETAIL_MAX_CHARS = 200;

/** 拼中止远端 run 用的会话键：`agent:<agentId>:explicit:<sessionId>`。 */
function sessionKeyOf(agentId: string, sessionId: string): string {
  return `agent:${agentId}:explicit:${sessionId}`;
}

/** 文案尾巴封顶（超出保留末尾）。 */
function clipDetail(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= STOP_DETAIL_MAX_CHARS) return trimmed;
  return `…${trimmed.slice(trimmed.length - STOP_DETAIL_MAX_CHARS)}`;
}

/** 退出码的人话（null = 没有退出码可报）。 */
function describeExitCode(exitCode: number | null): string {
  return exitCode === null ? 'null' : String(exitCode);
}

/** 取 stdout 里的 JSON 文档：先认整段，再认「第一个 `{` 到最后一个 `}`」（前后混了提示行时兜一下）。 */
function parseStopDocument(stdout: string): Record<string, unknown> | null {
  const whole = tryParseJson(stdout);
  if (whole) return whole;
  const end = stdout.lastIndexOf('}');
  const start = stdout.indexOf('{');
  if (start === -1 || end <= start) return null;
  return tryParseJson(stdout.slice(start, end + 1));
}

/**
 * 把中止命令的回执翻成证据（**纯函数**）：
 *   - `{"ok":true,"aborted":true,"runIds":[…]}` 且退出码 0 ⇒ `confirmed: true`，
 *     detail `网关侧执行体已确认中止（run N 个）`（runIds 不是数组就不报个数 —— 不编造数字）；
 *   - `{"ok":true,"aborted":false,…}` ⇒ 未确认「中止命令没有命中在跑的 run」；
 *   - `ok:false` 且带 `error.message` ⇒ 未确认，detail 带上那条错误文案；
 *   - 解析不出 JSON / 退出码非 0（含 null）⇒ 未确认，detail 带退出码与 stderr 尾巴（封顶 200 字符）。
 *
 * why 退出码非 0 一律不采信「已中止」：命令自己都没正常结束，回执可能是半截的（宁窄勿宽）。
 */
export function parseOpenclawStopOutput(
  stdout: string,
  stderr: string,
  exitCode: number | null
): RemoteStopEvidence {
  const doc = parseStopDocument(stdout);
  const tail = clipDetail(stderr);
  // 退出码 0 以外（含 null = 没有退出码可报）都要在 detail 里说出来；stderr 尾巴非空才带。
  const exitNote = exitCode === 0 ? '' : `；退出码 ${describeExitCode(exitCode)}`;
  const tailNote = tail === '' ? '' : `；stderr：${tail}`;

  if (doc?.ok === false) {
    const message = asString(asRecord(doc.error)?.message);
    if (message) return { confirmed: false, detail: `中止命令报错：${clipDetail(message)}${exitNote}` };
  }
  if (doc?.ok === true && doc.aborted === false) {
    return {
      confirmed: false,
      detail: `中止命令没有命中在跑的 run（aborted=false：可能已自行结束，也可能没找对会话）${exitNote}${tailNote}`,
    };
  }
  if (doc?.ok === true && doc.aborted === true) {
    if (exitCode === 0) {
      // runIds 不是数组就不报个数（**不编造**数字）：回执只说了「已中止」。
      const runIds = doc.runIds;
      const count = Array.isArray(runIds) ? runIds.length : null;
      return {
        confirmed: true,
        detail: count === null ? '网关侧执行体已确认中止' : `网关侧执行体已确认中止（run ${count} 个）`,
      };
    }
    return {
      confirmed: false,
      detail: `中止命令回执说已中止，但退出码是 ${describeExitCode(exitCode)}，不采信${tailNote}`,
    };
  }
  return {
    confirmed: false,
    detail: `中止命令没有给出可解析的结果（退出码 ${describeExitCode(exitCode)}）${tailNote}`,
  };
}

export interface OpenclawAdapterOptions {
  /**
   * agent id。
   * why 需要它：openclaw CLI 要求「会话选择三选一」—— --to <E.164> / --session-id / --agent。
   *   首发时若没给 agentId，adapter 会自生成 uuid 传 --session-id（task_055，见文件头
   *   「会话策略」）—— agentId 是调用方的显式路由选择，给了就尊重（不种 uuid）。
   */
  readonly agentId?: string;
  /** 走本地内嵌 agent（--local）而不是 gateway；缺省 false（走 gateway，与矩阵一致）。 */
  readonly local?: boolean;
  /**
   * 中止网关侧 run 时拼会话键用的**网关默认 agent id**（@since task_1796765158931_4）；缺省 `main`。
   *
   * 与 `--session-id` 那条路径配套：会话键是 `agent:<stopAgentId>:explicit:<--session-id 的 uuid>`
   * （真机事实：不带 `--agent` 的 `--session-id <uuid>` 落在 `agent:main:explicit:<uuid>`）。
   * why 与 `agentId` 分开：`agentId` 是「用 `--agent` 选会话」的路由选择（那种模式没有独占会话，不中止）；
   * 这里的 id 只是网关侧的命名空间前缀。网关的默认 agent 不叫 main 时才需要配它。
   */
  readonly stopAgentId?: string;
  /** 追加的环境变量。 */
  readonly env?: Readonly<Record<string, string>>;
}

/** 造 OpenClaw adapter。 */
export function createOpenclawAdapter(options: OpenclawAdapterOptions = {}): CliAdapter {
  return {
    kind: 'openclaw',
    binary: 'openclaw',
    outputMode: 'json',
    buildArgs(prompt: string, spawnOptions: SpawnOptions = {}): readonly string[] {
      const args: string[] = ['agent'];
      if (options.local) args.push('--local');
      // 角色级模型绑定（见文件头 @since）：openclaw 的模型旗标是 `--model <id>`
      //（CLI 自述：Model override for this run (provider/model or model id)）。
      // **原样透传、不解释、不校验** —— 与 claude adapter 的写法一致；位置在 --message 之前。
      // 没有绑定（null / 缺省）⇒ **一个旗标都不加**，argv 与绑定落地前逐字相同。
      const model = spawnOptions.model;
      if (model) args.push('--model', model);
      // 会话 id 原样透传：openclaw 的语义就是「用这个 session id 接着聊」
      //（首发时 prepare 已种入 uuid，见文件头「会话策略」）。
      const sessionId = spawnOptions.sessionId;
      if (sessionId) {
        args.push('--session-id', sessionId);
      } else if (options.agentId) {
        // 调用方显式给了 agentId：尊重具体路由（不生成 uuid，会话由 agent 路由决定）。
        args.push('--agent', options.agentId);
      }
      args.push('--message', prompt, '--json');
      return args;
    },
    parseLine: parseOpenclawOutput,
    async prepare(spawnOptions: SpawnOptions): Promise<SpawnOptions> {
      // task_055：无 sessionId 且无 agentId 时生成 uuid 作为会话 id ——
      // ①避免裸 agent 命令落到 gateway 主会话（副作用隔离）；②下一轮同 id 续接。
      // 放 prepare 而不是 buildArgs：runtime 会用 prepare 后的 options 种入内存 sessionId，
      // 即使输出信封解析失败，done.sessionId 也能兜底带回生成的 id。
      // （实测依据：gateway 路径两轮验证命中；--local 路径未实测，旗标被 CLI 接受，
      //  最坏情况是被内嵌 agent 忽略 —— 退化为每轮新会话，不劣于现状。）
      if (!spawnOptions.sessionId && !options.agentId) {
        return { ...spawnOptions, sessionId: randomUUID() };
      }
      if (!options.env) return spawnOptions;
      return { ...spawnOptions, env: { ...options.env, ...(spawnOptions.env ?? {}) } };
    },
    // —— 终止后收掉网关侧 run（@since task_1796765158931_4，见文件头）——
    // `--local` 模式跑的是 CLI 内嵌 agent、没有网关侧 run ⇒ 不提供钩子（终止文案保持原样，
    // 也不去打一条注定没命中的中止命令）。两个钩子都是纯函数：这里只拼 argv、只翻回执，进程在 runtime 起。
    ...(options.local
      ? {}
      : {
          buildStopArgs(sessionId: string): readonly string[] {
            const agentId = options.stopAgentId ?? DEFAULT_STOP_AGENT_ID;
            return [
              'gateway',
              'call',
              'chat.abort',
              '--params',
              JSON.stringify({ sessionKey: sessionKeyOf(agentId, sessionId) }),
              '--json',
              '--timeout',
              String(OPENCLAW_STOP_CALL_TIMEOUT_MS),
            ];
          },
          parseStopOutput: parseOpenclawStopOutput,
        }),
  };
}
