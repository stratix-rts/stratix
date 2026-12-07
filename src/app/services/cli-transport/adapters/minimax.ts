/**
 * 文件职责：**MiniMax 官方编码 agent（mcode）** 的 CLI adapter ——
 *   `mise exec node@26.14.0 -- npx -y -p @minimax-ai/code@0.8.3 mcode exec <prompt> --output-format stream-json`
 *   的输出翻译。
 *   契约依据：docs/AGENT-MATRIX.md T1 行（task_217_02_02 新增）+ 归档探测
 *   （reports/agent-compat/task-217-01/probe.json#vendors.minimax）。
 * 输入：mcode 的 stdout（逐行 JSONL，runtime 切好行）/ stderr（缺登录态的恢复提示）。
 * 输出：TransportEvent[]。
 * 禁止事项：
 *   1. 在这里 spawn 进程 —— 纯函数，进程生命周期归 runtime.ts；
 *   2. 仿造别家 CLI 的私有字段（claude 的 result 信封等）—— 只按 mcode 的 stream-json 合同归一；
 *   3. 读取 / 打印任何凭据 —— 认证阻塞如实报成 error，不去翻主 agent 的 auth store；
 *   4. 把「文档里写着」当成「实测过」—— 无真实成功样例的能力只能是 documented / unknown。
 *
 * ============ 真机实证约束（task_217_01 MCODE0-MCODE5，2026-12-05）============
 *   1. **双 bin**：包内有两个 bin（mcode / mcode-tools）⇒ `npx -y @minimax-ai/code@x --version`
 *      会以 `could not determine executable to run` 失败（MCODE0, exit 1）。
 *      必须是 `npx -y -p @minimax-ai/code@x mcode …`（`-p <pkg>` + 显式 bin 名）。
 *   2. **node 门槛**：包声明 engines `>=22.19 <23 || >=24 <27`；本机默认 node 23.11.1 被排除，
 *      进程**静默失败**（stdout 空、stderr 只有 EBADENGINE，MCODE1/MCODE1b exit 1）。
 *      经 `mise exec node@26.14.0 --` 后 `--version` / `--help` / `exec --help` 全部 exit 0（MCODE2-MCODE4）。
 *      ⇒ adapter 默认走 mise + 固定 node 版本；版本可配置。
 *   3. **执行子命令**：`mcode exec <prompt> --output-format stream-json`（headless one-shot）。
 *      `--session <id>` 续接、`--model provider/model`、`--permission smart|full|off`（缺省 smart）、
 *      `--output-schema <schema>`（**JSON Schema 文件路径或内联 JSON 对象** —— 按 help 原文
 *      "JSON Schema file or inline object for the final answer"）、`--timeout <duration>`、
 *      `--max-steps <count>`。旗标面出自 `mcode exec --help`（MCODE4，documented 级证据）。
 *   4. **认证阻塞**：本机 mcode 无登录态 ⇒ `mcode exec` 真实调用 exit 3，stderr 一行
 *      `mcode exec failed: Sign in to MiniMax to use Agent features. Run 'mcode login', then retry.`
 *      （MCODE5）。⇒ adapter 必须把这句话认成明确的 cli_error 并给出恢复路径，
 *      不产 message / session、不产成功 done。
 *   5. **配额耗尽**（@since task_260，2026-12-06 23:53 真机事故）：stderr 一行
 *      `mcode exec failed: The run failed: 已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056). Retry after the connection recovers.`
 *      ⇒ 必须归一成 `error{code:'rate_limited', rateLimitKind:'quota_exhausted'}`，
 *      否则任务只落 `nonzero_exit`、**不进熔断**（额度没了还继续撞）。
 *
 * ============ 证据边界（诚实口径）============
 *   本轮**没有** mcode 成功执行的样例（MCODE5 被凭据挡住）：
 *     - 机器事件（stream-json 的具体字段形状）只能按合同**保守归一** ⇒ documented；
 *     - 终局结构化输出（result 信封 / --output-schema 的真实生效）⇒ documented；
 *     - session 续接、模型归属、视觉 ⇒ 无成功样例 ⇒ documented / unknown。
 *   真实成功样例一到，Manifest 的这几项才能升 verified（见 manifest.ts 的 minimax 条目）。
 *
 * @since task_217_02_02
 */

import { classifyRateLimitKind } from '../rate-limit-breaker';
import {
  asArray,
  asRecord,
  asString,
  buildRateLimitEvidence,
  tryParseJson,
  type CliAdapter,
  type SpawnOptions,
  type TransportEvent,
} from '../transport';

// ============================================================================
// 启动常量（adapter 与 detector 共用同一份 —— 禁止两处漂移）
// ============================================================================

/** npm 包名（官方编码 agent；仓库未公开，仅 npm 分发）。 */
export const MINIMAX_PACKAGE_NAME = '@minimax-ai/code';
/** 实测版本（task_217_01 MCODE2：`mcode --version` → 0.8.3）。 */
export const MINIMAX_PACKAGE_VERSION = '0.8.3';
/** 包规格（npx `-p` 参数用）：`@minimax-ai/code@0.8.3`。 */
export const MINIMAX_PACKAGE_SPEC = `${MINIMAX_PACKAGE_NAME}@${MINIMAX_PACKAGE_VERSION}`;
/** 包内 bin 名（双 bin ⇒ 必须显式点名，否则 npx 报「could not determine executable」）。 */
export const MINIMAX_BIN_NAME = 'mcode';
/** 包运行器（npx）。 */
export const MINIMAX_RUNNER_BINARY = 'npx';
/** 启动器（mise）：只负责挑 node 版本，不直接跑 mcode。 */
export const MINIMAX_LAUNCHER_BINARY = 'mise';
/** 默认 node 版本门槛（实测：23.11.1 被 engines 排除，26.14.0 可用）。 */
export const MINIMAX_NODE_VERSION = '26.14.0';

/**
 * mcode 之后的 argv（`-y -p <pkg> <bin> …`）。
 * why 固定 `-p <pkg>` + 显式 bin：包内双 bin，不点名就选不出可执行文件（MCODE0 实测）。
 */
export function minimaxMcodeArgv(
  tail: readonly string[] = [],
  packageSpec: string = MINIMAX_PACKAGE_SPEC
): readonly string[] {
  return ['-y', '-p', packageSpec, MINIMAX_BIN_NAME, ...tail];
}

/**
 * 完整启动链的 argv（不含 binary 本身）：
 *   - 给了 node 版本 → `exec node@<ver> -- npx -y -p <pkg> mcode …`（经 mise 选 node）；
 *   - 给空串 → `npx -y -p <pkg> mcode …`（直接用环境里的 node；调用方自担 engines 风险）。
 *
 * why 把 node 门槛显式化：engines 不含 node 23 时进程**静默失败**（无报错、exit 1），
 *   那种失败最难排查 —— 宁可把版本钉死。
 */
export function minimaxLaunchArgv(
  nodeVersion: string,
  tail: readonly string[] = [],
  packageSpec: string = MINIMAX_PACKAGE_SPEC
): readonly string[] {
  const mcode = minimaxMcodeArgv(tail, packageSpec);
  if (nodeVersion.length === 0) return [MINIMAX_RUNNER_BINARY, ...mcode];
  // mise 选好 node 之后，由 npx 去拉包执行 mcode（npx 在 `--` 之后，是被 mise 执行的那个程序）。
  return ['exec', `node@${nodeVersion}`, '--', MINIMAX_RUNNER_BINARY, ...mcode];
}

/**
 * 版本探测用的 argv（detector 复用同一份常量 —— 探测到的必须是 **mcode 的版本**，
 * 而不是 npx / mise 的版本）。
 */
export function minimaxVersionArgv(nodeVersion: string = MINIMAX_NODE_VERSION): readonly string[] {
  return minimaxLaunchArgv(nodeVersion, ['--version']);
}

// ============================================================================
// 权限策略
// ============================================================================

/** mcode 的权限策略（`--permission`）：help 明示只有三档。 */
export type MinimaxPermissionPolicy = 'smart' | 'full' | 'off';

/** 缺省权限策略：smart（help 的默认值）。
 * why 不用 full/off：full 放开全部工具调用、off 拒绝全部 —— 都不该是缺省。 */
export const MINIMAX_DEFAULT_PERMISSION: MinimaxPermissionPolicy = 'smart';

const MINIMAX_PERMISSIONS: readonly MinimaxPermissionPolicy[] = ['smart', 'full', 'off'];

/** 校验权限策略：只认 smart / full / off，其它值直接抛（不静默降级成 smart —— 那是撒谎）。 */
export function assertMinimaxPermission(value: MinimaxPermissionPolicy): MinimaxPermissionPolicy {
  if (!MINIMAX_PERMISSIONS.includes(value)) {
    throw new Error(`mcode 权限策略只能是 smart / full / off，收到：${String(value)}`);
  }
  return value;
}

// ============================================================================
// 输出解析
// ============================================================================

/**
 * 解析一行 mcode stream-json。
 *
 * 保守归一口径（**按 stream-json 合同，不按 claude 私有字段猜**）：
 *   - system / session 类事件 → 只产 session（会话 id 原样透传）；
 *   - assistant 事件 → 文本产 message；
 *   - tool_use / tool_call / tool_result → 按实际字段归一（工具名 / 入参 / 回执文本）；
 *   - result 事件且 `is_error=true` → 产 error{code:'cli_error'}；
 *   - 未知形状 → 跳过（协议演进留口，不因为不认识就崩）。
 *
 * why 不认「像 claude 的字段」：mcode 的真实事件形状本轮**没有成功样例**（凭据被挡），
 *   认错字段就是伪造能力 —— 只认语义明确的通用形状，并在 Manifest 标 documented。
 */
export function parseMinimaxLine(line: string): readonly TransportEvent[] {
  const doc = tryParseJson(line);
  if (!doc) return [];

  const type = asString(doc.type) ?? '';
  const events: TransportEvent[] = [];

  // 会话类事件：只产 session。
  if (isSessionEvent(type)) {
    const sessionId = asString(doc.session_id) ?? asString(doc.sessionId) ?? null;
    if (sessionId) events.push({ type: 'session', sessionId });
    return events;
  }

  switch (type) {
    case 'assistant':
    case 'message':
    case 'text':
      events.push(...parseMinimaxText(doc));
      events.push(...parseMinimaxToolEvent(doc, type));
      return events;
    case 'tool_use':
    case 'tool_call':
      return parseMinimaxToolEvent(doc, type);
    case 'tool_result':
      return parseMinimaxToolResult(doc);
    case 'result':
      return parseMinimaxResult(doc);
    default:
      // 未知形状：静默跳过（不臆造事件）。
      return events;
  }
}

/** 会话类事件名（system / session 家族）—— 这类事件**只**产 session。 */
function isSessionEvent(type: string): boolean {
  return type === 'system' || type === 'session' || type.startsWith('session.');
}

/** assistant 类事件的文本抽取（顶层 text / content 字符串 / content 文本块）。 */
function parseMinimaxText(doc: Record<string, unknown>): readonly TransportEvent[] {
  const events: TransportEvent[] = [];
  const direct = asString(doc.text);
  if (direct) {
    events.push({ type: 'message', text: direct });
    return events;
  }
  const content = doc.content;
  if (typeof content === 'string') {
    if (content.length > 0) events.push({ type: 'message', text: content });
    return events;
  }
  for (const raw of asArray(content)) {
    const block = asRecord(raw);
    if (!block) continue;
    if (asString(block.type) !== 'text') continue;
    const text = asString(block.text);
    if (text) events.push({ type: 'message', text });
  }
  return events;
}

/** 工具调用事件归一（工具名 + 入参 + 调用 id）。 */
function parseMinimaxToolEvent(doc: Record<string, unknown>, fallbackType: string): readonly TransportEvent[] {
  const itemType = asString(doc.type) ?? fallbackType;
  // why 只认明确是工具调用的事件类型：assistant 事件也可能带 name 字段（作者名之类），
  //   不按类型过滤就会把 assistant 当成工具调用 —— 那是编造。
  if (!/tool[_-]?(?:use|call)/i.test(itemType)) return [];
  const tool =
    asString(doc.tool_name) ??
    asString(doc.toolName) ??
    asString(doc.name) ??
    asString(doc.tool) ??
    null;
  if (!tool) return [];
  const id = asString(doc.tool_call_id) ?? asString(doc.id) ?? asString(doc.callId) ?? undefined;
  return [{ type: 'tool_use', tool, input: doc.input ?? doc.arguments ?? doc.parameters, ...(id ? { id } : {}) }];
}

/** 工具回执事件归一（回执文本 + 调用 id）。 */
function parseMinimaxToolResult(doc: Record<string, unknown>): readonly TransportEvent[] {
  const text = asString(doc.text) ?? asString(doc.content) ?? asString(doc.result) ?? undefined;
  const id = asString(doc.tool_call_id) ?? asString(doc.id) ?? asString(doc.callId) ?? undefined;
  const tool = asString(doc.tool_name) ?? asString(doc.toolName) ?? asString(doc.name) ?? undefined;
  return [{ type: 'tool_result', ...(tool ? { tool } : {}), ...(text ? { text } : {}), ...(id ? { id } : {}) }];
}

/** result 事件：is_error 为真 → 明确的 cli_error（不产成功 done）。 */
function parseMinimaxResult(doc: Record<string, unknown>): readonly TransportEvent[] {
  if (doc.is_error === true) {
    const message = asString(doc.result) ?? asString(doc.error) ?? asString(doc.message) ?? 'mcode 执行失败';
    return [{ type: 'error', message, code: 'cli_error' }];
  }
  return [];
}

/**
 * mcode stderr 的两行「失败语境」：**缺登录态提示**与**配额耗尽**。
 *
 * ============ 形状①：缺登录态（MCODE5 实测）============
 *   `mcode exec failed: Sign in to MiniMax to use Agent features. Run 'mcode login', then retry.`
 *
 * why 必须认：这是**明确**的认证阻塞（带恢复路径），比「进程非 0 退出 + 一坨 stderr」可读得多。
 * 契约：只产 error（不产 message / session —— stderr 不是对话内容）。
 *
 * ============ 形状②：配额耗尽（@since task_260，2026-12-06 23:53 真机事故）============
 *   `mcode exec failed: The run failed: 已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056). Retry after the connection recovers.`
 *
 * why 必须认：这条以前只落 `nonzero_exit`（CLI 异常退出），**不进熔断** ——
 *   于是配额没了，任务还「换个任务再撞一轮」（额度继续烧）。
 *   归一成 `error{code:'rate_limited', rateLimitKind:'quota_exhausted'}` 后
 *   才能进既有熔断的**长窗口冷却**（MiniMax Token Plan 是 5 小时滚动窗口）。
 *
 * 口径（**宁窄勿宽**）：
 *   - 只在 **mcode 的 stderr 失败语境**下生效（本函数只解析 stderr，且本行的
 *     `mcode exec failed:` 前缀即失败语境）；agent 正文里提到额度**不算**；
 *   - 分类**复用** `classifyRateLimitKind`（纯策略，不另写一套正则）：
 *     证据 = 该行里括号内的数字码（`(2056)` 等）+ 该行文本；
 *   - 只有裸 `(429)` 没有配额文案的行、普通日志噪声、泛化失败（退出码 1 之类）
 *     **一律返回 `[]`** —— 不构成配额信号就不许翻成限流。
 *
 * 判定顺序：`mcode login`（认证阻塞）在**最前** —— 它也带 `mcode exec failed:` 前缀，
 *   但那是「没登录」而不是「额度没了」，两者处置完全不同。
 */
export function parseMinimaxStderrLine(line: string): readonly TransportEvent[] {
  const text = line.trim();
  if (text.length === 0) return [];

  // ① 认证阻塞（判定顺序在最前）：明确的 cli_error，不产限流。
  if (/mcode\s+login/i.test(text)) {
    return [{ type: 'error', message: text, code: 'cli_error' }];
  }

  // ② 配额耗尽：证据 = 括号内的数字码 + 该行文本 → 交给纯分类器裁决。
  const numericCodes = extractParenthesizedCodes(text);
  const kind = classifyRateLimitKind({ numericCodes, typeCodes: [], texts: [text] });
  if (kind !== 'quota_exhausted') return [];

  // 上游原始证据（@since task_268）：这行 stderr 原文（厂商码 `(2056)` 就在里面 ——
  //   事后要能分出「配额耗尽」与「普通限流」，光看归一化文案是分不出的）。
  const evidence = buildRateLimitEvidence(text);

  return [
    {
      type: 'error',
      message: text,
      code: 'rate_limited',
      rateLimitKind: 'quota_exhausted',
      ...(evidence !== '' ? { evidence } : {}),
    },
  ];
}

/**
 * 抽出行文本里括号内的数字码（形如 `(2056)`）—— 厂商码的载体。
 *
 * why 只认 3–5 位：厂商码（2056）与 HTTP 状态码（429）都在这个量级；
 *   更长的数字（时间戳、请求 id）不是配额信号。
 */
function extractParenthesizedCodes(text: string): number[] {
  const codes: number[] = [];
  for (const match of text.matchAll(/\((\d{3,5})\)/g)) {
    const value = Number(match[1]);
    if (Number.isFinite(value)) codes.push(value);
  }
  return codes;
}

// ============================================================================
// Adapter
// ============================================================================

export interface MinimaxAdapterOptions {
  /**
   * node 版本门槛（缺省 {@link MINIMAX_NODE_VERSION} = 26.14.0）。
   * 传空串 = 不用 mise，直接用环境里的 node（调用方自担 engines 风险）。
   */
  readonly nodeVersion?: string;
  /** npm 包版本（缺省 {@link MINIMAX_PACKAGE_VERSION} = 0.8.3，实测版本）。 */
  readonly packageVersion?: string;
  /** 权限策略（缺省 smart；只认 smart / full / off，其它值直接抛）。 */
  readonly permission?: MinimaxPermissionPolicy;
  /** 可选模型（`provider/model` 形态，help 明示）。 */
  readonly model?: string;
  /**
   * 可选终局 JSON Schema：**调用方显式传入**的 JSON Schema 文件路径或内联 JSON 对象文本
   * （help 原文：`--output-schema <schema>` = "JSON Schema file or inline object"）。
   * 本轮**没有**真实成功调用样例（凭据被挡）⇒ 这条能力在 Manifest 里是 documented，不是 verified。
   */
  readonly outputSchema?: string;
  /** 可选单轮超时（ms）；只有**有限正数**才加 `--timeout`（help 格式：`30s` / `2m`）。 */
  readonly timeoutMs?: number;
  /** 可选最大步数；只有**有限正数**才加 `--max-steps`。 */
  readonly maxSteps?: number;
  /** 追加的环境变量。 */
  readonly env?: Readonly<Record<string, string>>;
}

/** 造 MiniMax（mcode）adapter。 */
export function createMinimaxAdapter(options: MinimaxAdapterOptions = {}): CliAdapter {
  const nodeVersion = options.nodeVersion ?? MINIMAX_NODE_VERSION;
  const permission = assertMinimaxPermission(options.permission ?? MINIMAX_DEFAULT_PERMISSION);
  const packageVersion = options.packageVersion ?? MINIMAX_PACKAGE_VERSION;
  const packageSpec = `${MINIMAX_PACKAGE_NAME}@${packageVersion}`;

  return {
    kind: 'minimax',
    // binary = 启动器：node 门槛走 mise（nodeVersion 为空时直接用 npx）。
    binary: nodeVersion.length > 0 ? MINIMAX_LAUNCHER_BINARY : MINIMAX_RUNNER_BINARY,
    outputMode: 'jsonl',
    buildArgs(prompt: string, spawnOptions: SpawnOptions = {}): readonly string[] {
      // mcode 侧的 argv（顺序即 SPEC 口径：`mcode exec <prompt> --output-format stream-json`，
      // 其余可选旗标追加在后 —— 都是同一层的 flag，位置不影响 CLI 解析）。
      const args: string[] = ['exec', prompt, '--output-format', 'stream-json'];
      // 会话 id 原样透传：mcode 的语义是「在这个既有 Session 里跑」。
      const sessionId = spawnOptions.sessionId;
      if (sessionId) args.push('--session', sessionId);
      // 模型（@since task_254_02）：**每次 spawn 的入参优先，adapter 工厂配置兜底**。
      //   角色级绑定是随任务走的（角色档案随时可改），工厂配置是进程级的 —— 入参优先，
      //   没传才回落到工厂配置（**既有行为不变**：没传 spawn 入参时仍用工厂配置那份）。
      const model = spawnOptions.model ?? options.model;
      if (model) args.push('--model', model);
      args.push('--permission', permission);
      if (options.outputSchema) args.push('--output-schema', options.outputSchema);
      if (isPositiveFinite(options.timeoutMs)) {
        args.push('--timeout', `${Math.ceil((options.timeoutMs as number) / 1000)}s`);
      }
      if (isPositiveFinite(options.maxSteps)) {
        args.push('--max-steps', String(Math.floor(options.maxSteps as number)));
      }
      const tail = [...args];
      // 启动链前缀（与 detector 共用同一份常量 —— 两处不许各写一遍）。
      return [...minimaxLaunchArgv(nodeVersion, tail, packageSpec)];
    },
    parseLine: parseMinimaxLine,
    parseStderrLine: parseMinimaxStderrLine,
    async prepare(spawnOptions: SpawnOptions): Promise<SpawnOptions> {
      if (!options.env) return spawnOptions;
      return { ...spawnOptions, env: { ...options.env, ...(spawnOptions.env ?? {}) } };
    },
  };
}

/** 有限正数判定（超时 / 步数：非有限、非正数一律不加旗标 —— 不传垃圾参数给 CLI）。 */
function isPositiveFinite(value: number | undefined): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}
