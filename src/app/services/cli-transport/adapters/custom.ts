/**
 * 文件职责：**自定义 agent 注册**的 CliAdapter（task_056）—— 按注册表的 runCmdTemplate
 *   渲染执行命令、按 outputParser 解析输出。契约同内置五家（CliAdapter，transport.ts）：
 *   纯函数、不碰进程（进程生命周期归 runtime.ts）。
 *
 * ============ 执行模型与安全边界（task_056 规格②，接 core/custom-agent.ts 的第一道门）============
 * 1. **argv 直拼不经 shell**：模板过白名单后按空白切 token，`{prompt}` 占位符所在位置
 *    把 **prompt 原样作为单个 argv 元素**插入（binary = 模板首 token）。spawn 走
 *    ProcessFactory 的 execFile 语义（node-process.ts，不经 sh -c）—— shell 注入在构造上
 *    不存在：prompt 里的 `;` `&` `$( )` 引号换行全部只是一个参数字符串的字面内容，
 *    永远不会被 shell 解释。**这就是"防命令注入"的最终防线**（白名单是第一道门）。
 * 2. **单引号包裹（quoteSingle）只用于预览串**：`renderCustomRunCommandPreview` 产出
 *    人可读的命令串（向导弹窗 / 日志展示），POSIX sh 语义下单引号内的内容零解释 ——
 *    预览串里 prompt 的任何字符都逃不出引号（`'` 转义成 `'\''`）。为什么不在执行路径上
 *    用它：执行路径没有 shell，单引号会变成 prompt 的字面内容污染对话。
 * 3. **渲染时重校验**：renderCustomRunArgv 对模板再跑一遍白名单（注册后库被手改 /
 *    DAO 直写的脏数据），非法模板直接抛错（runtime 会把 prepare/spawn 异常转成
 *    error 事件，用户看到的是一轮失败对话而不是注入事故 —— fail closed）。
 * 4. **无 session 语义**：buildArgs 忽略 spawnOptions.sessionId —— 每轮新会话
 *    （task_055 之前 kimi 的同一口径：没有会话恢复就没有 id 透传）。
 *
 * 输出解析两种（outputParser）：
 *   - 'plain'：整段 stdout 就是一条回答（outputMode 'text'，parseLine 恒返 [] ——
 *     runtime 的 text 兑底把整段当一条 message 上送，与 kimi adapter 同款口径）；
 *   - 'json'：整段 stdout 当一个 JSON 文档，提取 .text / .content / .output 首个非空字符串；
 *     解析不出 JSON / 字段全空 → 返 [] 降级 plain（整段当文本 —— 「容错降级」规格）。
 *     why 不用 outputMode 'json'（解析失败报错）：自定义 CLI 的输出没有契约保证，
 *     混杂文本是常态，报错会把可用的回答变成失败轮。
 *
 * @since v3.32（task_056）。
 */

import {
  isAllowedCustomAgentCmd,
  clampCustomWatchdogTimeoutMs,
  CUSTOM_AGENT_WATCHDOG_DEFAULT_MS,
  CUSTOM_AGENT_WATCHDOG_MAX_MS,
  CUSTOM_AGENT_PROMPT_PLACEHOLDER,
  type CustomAgentOutputParser,
} from '../../../../core/custom-agent';
import { buildCustomAgentKind, type CustomAgentKind } from '../../../../core/types';
import {
  asRecord,
  asString,
  tryParseJson,
  type CliAdapter,
  type SpawnOptions,
  type TransportEvent,
} from '../transport';
import {
  type CustomAdapterCapability,
} from './capability';

// ============================================================================
// 渲染（执行 argv + 预览串）
// ============================================================================

/** 渲染产物：可执行文件 + 参数表（ProcessFactory 的直接输入形状）。 */
export interface RenderedCustomRun {
  readonly binary: string;
  readonly args: readonly string[];
  /**
   * stdin 载荷（@since task_1797536868062_19 · P1-4）—— 仅注册行声明
   * `stdinPayload: true` 时存在：prompt 不再进 argv，改导出到本字段，
   * 由泵侧（ProcessFactory / runtime —— 本任务不许动）在 spawn 时写入 stdin。
   * 未声明 ⇒ 字段不存在，产物与旧版逐字同形。
   */
  readonly stdinPayload?: string;
}

/**
 * 模板 + prompt → 执行 argv（安全核心，见文件头）。
 * 白名单外字符一律抛错（fail closed）；`{prompt}` 位置插入**原样 prompt**（单元素）。
 */
export function renderCustomRunArgv(
  template: string,
  prompt: string,
  options?: { readonly stdinPayload?: boolean }
): RenderedCustomRun {
  const segments = template.split(CUSTOM_AGENT_PROMPT_PLACEHOLDER);
  if (segments.length !== 2) {
    throw new Error(`自定义 agent 模板非法（占位符数量不对）：${template}`);
  }
  for (const segment of segments) {
    if (!isAllowedCustomAgentCmd(segment) && segment.length > 0) {
      // 空段合法（占位符在首/尾）；非空段必须过白名单（注册后库被手改的脏数据在这拦下）。
      throw new Error(`自定义 agent 模板含白名单外字符：${template}`);
    }
  }
  // 白名单含空格不含引号/反斜杠 → 按空白切分是忠实的 token 化（没有 shell 的引号语义要还原）。
  const head = segments[0]?.split(/\s+/).filter((token) => token.length > 0) ?? [];
  const tail = segments[1]?.split(/\s+/).filter((token) => token.length > 0) ?? [];
  const binary = head[0];
  if (!binary) throw new Error(`自定义 agent 模板缺少可执行文件名：${template}`);
  if (options?.stdinPayload === true) {
    // 声明 stdin 载荷：prompt **从 argv 移除**，导出到 stdinPayload 字段（真 stdin 注入
    // 的泵侧接线留待后续任务）。argv 不再出现 prompt 字面量 ⇒ 不经 shell / 白名单复验
    // 的既有安全边界原样保持（stdin 内容没有 shell 语义，与 argv 直拼同一防线）。
    return { binary, args: [...head.slice(1), ...tail], stdinPayload: prompt };
  }
  return { binary, args: [...head.slice(1), prompt, ...tail] };
}

/**
 * POSIX sh 语义的单引号包裹：`it's` → `'it'\''s'`。
 * 只用于预览串（文件头第 2 条）：引号内零解释，`'` 用 `'\''` 逃出再进。
 */
export function quoteSingle(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

/** 人可读的命令预览串（向导「将执行」展示 / 日志）：argv 拼回一串，prompt 段单引号包裹。 */
export function renderCustomRunCommandPreview(template: string, prompt: string): string {
  const rendered = renderCustomRunArgv(template, prompt);
  // 预览与执行同源（同一份 renderCustomRunArgv）—— 展示的就是会跑的，不会两边漂移。
  // prompt 换成单引号包裹版：预览串可能进 shell 语义的上下文（文档 / 终端复制粘贴）。
  const quotedPrompt = quoteSingle(prompt);
  return [rendered.binary, ...rendered.args.map((arg) => (arg === prompt ? quotedPrompt : arg))].join(' ');
}

// ============================================================================
// 输出解析
// ============================================================================

/** json 解析器的提取字段（首个非空命中）：与 kimi 的宽容口径同族，覆盖最常见的三种命名。 */
const JSON_TEXT_FIELDS = ['text', 'content', 'output'] as const;

/**
 * 解析 json 模式的整段输出：JSON 文档 → .text / .content / .output 首个非空字符串；
 * 不是 JSON / 字段全空 → 返 []（runtime 的 text 兑底会把整段当一条 message —— 容错降级 plain）。
 */
export function parseCustomJsonOutput(text: string): readonly TransportEvent[] {
  const doc = tryParseJson(text);
  if (!doc) return [];
  const record = asRecord(doc);
  if (!record) return [];
  for (const field of JSON_TEXT_FIELDS) {
    const value = asString(record[field]);
    if (value && value.trim().length > 0) return [{ type: 'message', text: value }];
  }
  return [];
}

// ============================================================================
// adapter 工厂
// ============================================================================

/** 自定义 agent 的注册行（adapter 视角的最小形状；持久化全量形状见 custom-agent-dao）。 */
export interface CustomAgentAdapterSpec {
  /** 注册 id（拼 kind 用）。 */
  readonly id: string;
  /** 执行模板（已过白名单；渲染时再校验一次）。 */
  readonly runCmdTemplate: string;
  /** 输出解析器。 */
  readonly outputParser: CustomAgentOutputParser;
  /**
   * P1-4 三个可选能力声明（@since task_1797536868062_19；**未声明 = 现行为逐字不变**）：
   *   - stdinPayload：prompt 不走 argv（导出到 {@link RenderedCustomRun.stdinPayload}）；
   *   - responseSchema：整段输出先过 schema 校验（失败 → error 事件），再走既有解析；
   *   - watchdogTimeoutMs：墙钟看门狗声明（clamp 后口径记进 capability notes）。
   */
  readonly stdinPayload?: boolean;
  readonly responseSchema?: Record<string, unknown>;
  readonly watchdogTimeoutMs?: number;
}

/** 看门狗生效口径（clamp 后）：注册行未声明 → 默认 5000。看板 / 报告与未来泵侧接线共用。 */
export function resolveCustomWatchdogTimeoutMs(spec: CustomAgentAdapterSpec): number {
  return clampCustomWatchdogTimeoutMs(spec.watchdogTimeoutMs);
}

/**
 * 纯 JSON-schema 校验子集执行器（支持 type / properties / required / enum / items /
 * additionalProperties，深度限 8 —— 口径与 core 的 isCustomAgentResponseSchema 同一份）。
 * 返回 null = 过校验；返回一句人话 = 第一处违例（error 事件 message 的材料）。
 */
function describeSchemaViolation(text: string, schema: Record<string, unknown>): string | null {
  const parsed = tryParseJson(text);
  if (!parsed) return '整段输出不是合法 JSON 文档';
  return checkSchemaNode(parsed, schema, 0, '$');
}

function checkSchemaNode(value: unknown, schema: unknown, depth: number, path: string): string | null {
  // 深度限 8（根算第 1 层）—— 与注册侧 isCustomAgentResponseSchema 同一口径。
  if (depth >= 8) return `${path} 嵌套超过 8 层`;
  if (typeof schema !== 'object' || schema === null) return null;
  const record = schema as Record<string, unknown>;
  const type = record['type'];
  if (typeof type === 'string' && !matchesSchemaType(value, type)) {
    return `${path} 应为 ${type}（实际 ${describeJsonType(value)}）`;
  }
  if (Array.isArray(type) && !type.some((t) => typeof t === 'string' && matchesSchemaType(value, t))) {
    return `${path} 应为 ${type.join(' | ')}（实际 ${describeJsonType(value)}）`;
  }
  const enums = record['enum'];
  if (Array.isArray(enums) && !enums.some((entry) => JSON.stringify(entry) === JSON.stringify(value))) {
    return `${path} 不在 enum 内`;
  }
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    const required = record['required'];
    if (Array.isArray(required)) {
      for (const key of required) {
        if (typeof key === 'string' && !(key in obj)) return `${path}.${key} 缺失（required）`;
      }
    }
    const properties = record['properties'];
    if (typeof properties === 'object' && properties !== null && !Array.isArray(properties)) {
      for (const [key, sub] of Object.entries(properties as Record<string, unknown>)) {
        if (key in obj) {
          const failure = checkSchemaNode(obj[key], sub, depth + 1, `${path}.${key}`);
          if (failure !== null) return failure;
        }
      }
      const additional = record['additionalProperties'];
      if (additional === false) {
        const known = new Set(Object.keys(properties as Record<string, unknown>));
        const extra = Object.keys(obj).find((key) => !known.has(key));
        if (extra !== undefined) {
          return `${path}.${extra} 不在 properties 白名单内（additionalProperties=false）`;
        }
      }
    }
  }
  if (Array.isArray(value) && typeof record['items'] !== 'undefined') {
    for (const [index, entry] of value.entries()) {
      const failure = checkSchemaNode(entry, record['items'], depth + 1, `${path}[${index}]`);
      if (failure !== null) return failure;
    }
  }
  return null;
}

function matchesSchemaType(value: unknown, type: string): boolean {
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'object':
      return typeof value === 'object' && value !== null && !Array.isArray(value);
    case 'array':
      return Array.isArray(value);
    case 'null':
      return value === null;
    default:
      return false;
  }
}

function describeJsonType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  switch (typeof value) {
    case 'string':
      return 'string';
    case 'number':
      return 'number';
    case 'boolean':
      return 'boolean';
    default:
      return 'object';
  }
}

/**
 * 造一个自定义 agent 的 adapter。
 * 契约完全同内置五家（prepare 可选缺省 / parseStderrLine 缺省）：无 prepare（没有端口探测
 * 这类前置步骤）、无 stderr 钩子（没有会话 id 可收割 —— 无 session 语义）。
 */
export function createCustomAdapter(spec: CustomAgentAdapterSpec): CliAdapter {
  const kind: CustomAgentKind = buildCustomAgentKind(spec.id);
  // 模板首 token（binary）在工厂期解析一次：注册行坏（渲染抛错）在工厂期就炸，
  // 别等第一轮对话才失败（用户注册完立刻能看到错误，而不是攒到聊天时）。
  const probeRender = renderCustomRunArgv(spec.runCmdTemplate, '');
  // P1-4：注册行声明了 responseSchema ⇒ 整段输出先过 schema 校验再走既有解析路径；
  //   校验失败**返回** error 事件（runtime 的 safeParse 吞抛错 —— 抛是没用的，必须返回）；
  //   error 事件进 pumpEvents 置 failed ⇒ 结算处不再补 done —— 失败轮语义天然成立。
  //   未声明 ⇒ 与旧版完全同路（plain 返 []、json 走 parseCustomJsonOutput）。
  const parseLine = (line: string): readonly TransportEvent[] => {
    if (spec.responseSchema !== undefined) {
      const violation = describeSchemaViolation(line, spec.responseSchema);
      if (violation !== null) {
        return [
          {
            type: 'error',
            code: 'cli_error',
            message: `自定义 agent 输出不符合 response schema：${violation}`,
          },
        ];
      }
    }
    if (spec.outputParser === 'json') return parseCustomJsonOutput(line);
    if (spec.responseSchema !== undefined) {
      // plain + schema：整段过校验后就是回答本体（与 runtime 的 text 兑底同款形状）。
      return [{ type: 'message', text: line }];
    }
    return [];
  };
  return {
    kind,
    binary: probeRender.binary,
    outputMode: 'text', // 两种解析器都走「整段收下」路径（见文件头输出解析说明）
    // —— P1-4（@since task_1797539918077_27）：**不声明 responseSchemaSupport** ——
    //   R3 曾在这里挂过一个假的 `{ flag: '--output-schema' }`，但 argv 里并没有那个旗标
    //   （校验是在 parseLine 侧做的**本地**校验）⇒ 声明即代码事实的铁律被破了：
    //   transport 的 schema 门禁把「声明 = 该 CLI 真吃这个旗标」当前提，
    //   假声明会让调用方以为「传 SpawnOptions.responseSchema 就能约束输出」——实际不会。
    //   本单走**本地校验**路线（注册行声明 → parseLine 校验 → error 事件），
    //   因此不声明 CLI 旗标能力；调用方另传 SpawnOptions.responseSchema 时，
    //   runtime 的既有 capability_unsupported 快速失败照旧成立。
    // —— P1-4：注册行声明了 stdin 载荷 ⇒ 本轮 prompt **不进 argv**，改由 stdin 送达
    //   （runtime 依据这个声明把 prompt 作为 SpawnOptions.stdinPayload 交给进程工厂）。
    //   未声明 ⇒ 字段缺席（prompt 照旧进 argv，既有行为逐字不变）。
    ...(spec.stdinPayload === true ? { stdinPayloadSource: 'prompt' as const } : {}),
    // —— P1-4：注册行声明了看门狗 ⇒ runtime 复用**既有 wall-clock 通道**武装它
    //   （同一套 terminate('timeout') → killTree → 收割链，不另建计时器体系）；
    //   clamp 后口径：默认 5000、上限 60000（声明值已过 clamp）。
    //   未声明 ⇒ 字段缺席（不武装 custom 看门狗，旧行为不变）。
    ...(spec.watchdogTimeoutMs !== undefined
      ? { watchdogTimeoutMs: resolveCustomWatchdogTimeoutMs(spec) }
      : {}),
    parseLine,
    buildArgs(prompt: string, _options?: SpawnOptions): readonly string[] {
      // 该 adapter **不映射 model**（见 MODEL_FLAG_KINDS）——
      //   自定义 agent 的命令行由注册方自己的模板决定，本仓不替它猜「模型旗标叫什么」。
      //   绑了模型也不静默吞掉：派单侧（task-service）会记一条「模型绑定未生效」埋点把这件事说出来。
      // 渲染时重跑（而不是复用工厂期 argv）：prompt 才是本轮的真输入；sessionId 忽略（无 session 语义）。
      // stdin 声明 ⇒ prompt 从 argv 移除（进 RenderedCustomRun.stdinPayload）；未声明 ⇒ 与旧版逐字同形。
      return renderCustomRunArgv(spec.runCmdTemplate, prompt, {
        stdinPayload: spec.stdinPayload === true,
      }).args;
    },
  };
}

/**
 * 推导一个自定义 adapter 的能力口径（@since task_1797400632662_18）。
 *
 * why 要有这一份：自定义段的 kind 是**动态**的（`custom:<id>`），
 *   塞不进七家内置那张静态表 —— 但「这个自定义 agent 能不能流式 / 能不能续接 / 能不能取消」
 *   是运维与看板要问的问题，不许留成空白。
 *
 * 口径全部来自**本文件的实现**：
 *   - 流式：outputMode 恒为 'text'（两种解析器都走「整段收下」路径）⇒ plain-text；
 *   - schema：未声明 responseSchema ⇒ unsupported（模板由注册方自定义，仓内不认任何 schema 旗标）；
 *     声明了 ⇒ wired，**但这是 adapter 本地校验**（整段输出过 schema 子集），
 *     **不是** SpawnOptions.responseSchema 那条 CLI 旗标能力 —— 两条能力不许混用
 *     （custom 不声明 responseSchemaSupport ⇒ 调用方另传 schema 仍按 capability_unsupported 快速失败）；
 *   - resume：buildArgs **忽略** sessionId（文件头第 4 条：无 session 语义）⇒ none；
 *   - cancel：只有本地杀进程树 ⇒ local-kill；
 *   - steer：没有这个钩子 ⇒ none。
 */
export function describeCustomAdapterCapability(
  adapter: CliAdapter,
  spec: CustomAgentAdapterSpec
): CustomAdapterCapability {
  // P1-4：三个声明的「未声明 = 旧逐字」是硬要求 —— 条件展开默认分支逐字保留旧串。
  const schemaDeclared = spec.responseSchema !== undefined;
  const stdinDeclared = spec.stdinPayload === true;
  const watchdogMs = resolveCustomWatchdogTimeoutMs(spec);
  return {
    kind: adapter.kind,
    binary: adapter.binary,
    streaming: 'plain-text',
    // schema：未声明 ⇒ unsupported（旧逐字）；声明 ⇒ wired ——
    //   但这是 **adapter 本地校验**（整段输出过 schema 子集），**不是** CLI 旗标能力：
    //   custom 不声明 responseSchemaSupport（R4 纠偏：R3 那个 `{ flag: '--output-schema' }`
    //   是假声明 —— argv 里并没有那个旗标）⇒ deriveAdapterCapabilityFacts 反推到的
    //   schemaWired 仍是 false，而这里的 wired 指的是「注册行本地校验已接线」。两条能力不许混用。
    schema: schemaDeclared ? 'wired' : 'unsupported',
    resume: 'none',
    cancel: 'local-kill',
    steer: 'none',
    notes: [
      `自定义注册「${spec.id}」：输出解析器 ${spec.outputParser}，整段收下（无逐行事件）。`,
      'resume=none：buildArgs 忽略 sessionId（自定义段无会话语义）。',
      ...(schemaDeclared
        ? [
            'schema=wired（**adapter 本地校验**）：注册行声明了 responseSchema，整段输出先过 schema 校验（失败 → error 事件）再走既有解析。' +
              '注意：这是**注册行本地校验**，**不是** SpawnOptions.responseSchema 那条 CLI 旗标能力（custom 不声明 responseSchemaSupport，调用方另传 schema 仍按 capability_unsupported 快速失败）。',
          ]
        : ['schema=unsupported：模板由注册方自定义，仓内不认任何 schema 旗标。']),
      ...(stdinDeclared
        ? [
            'stdinPayload=on：prompt **不进 argv**，由 runtime 作为 stdin 载荷交给进程工厂（真 stdin 管道：载荷写完即 end，argv 不含 prompt）。',
          ]
        : []),
      ...(spec.watchdogTimeoutMs !== undefined
        ? [
            `watchdog=${watchdogMs}ms（声明 ${spec.watchdogTimeoutMs}ms；clamp 口径：默认 ${CUSTOM_AGENT_WATCHDOG_DEFAULT_MS}、上限 ${CUSTOM_AGENT_WATCHDOG_MAX_MS}；已接线：runtime 复用既有 wall-clock 通道，到点按 timeout 终止（killTree + 收割）；与外层硬超时并存时取更严者）。`,
          ]
        : []),
      'cancel=本地 killTree；steer=无。',
    ],
    // P1-4 新增可选字段：未声明 ⇒ 字段缺席（不加键，消费面零影响）。
    ...(stdinDeclared ? { stdinPayload: true } : {}),
    ...(schemaDeclared ? { responseSchemaDeclared: true } : {}),
    ...(spec.watchdogTimeoutMs !== undefined ? { watchdogTimeoutMs: watchdogMs } : {}),
  };
}
