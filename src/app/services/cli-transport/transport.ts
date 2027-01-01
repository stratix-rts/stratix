/**
 * 文件职责：本地 CLI agent 的**传输层抽象** —— 把各家 headless CLI（claude / codex / opencode /
 *   kimi / openclaw）的一次调用归一成一条 `AsyncIterable<TransportEvent>`。
 *   契约依据：docs/AGENT-MATRIX.md「集成要点」第 1 / 2 / 4 / 5 条 + .long-run-agent/tasks/task_023.md。
 * 输入：一段 prompt（+ 可选外部会话 id / 取消信号 / 超时）。
 * 输出：TransportEvent 事件流；各家私有格式的翻译在 adapters/ 里，**本文件不认识任何一家 CLI**。
 * 禁止事项：
 *   1. 在本文件里 import child_process —— 子进程一律走注入的 ProcessFactory
 *      （真实实现见 node-process.ts；单测注入假工厂喂样例 JSONL，不必真调外部二进制）；
 *   2. 把「一家 CLI 的字段名」漏进公共事件类型 —— 公共词汇表只认
 *      message / tool_use / tool_result / session / done / error；
 *   3. 在事件流里塞业务状态 —— 本层只搬运字节与事件，状态归 core/agent-link；
 *   4. 引入新依赖 —— 只用 Node 内置能力 + 既有 core 契约。
 *
 * 事件词汇表（AGENT-MATRIX「集成要点」第 1 条）：
 *   - message      ：agent 说的话（文本块）；
 *   - tool_use     ：agent 调了工具（工具名 + 入参）；
 *   - tool_result  ：工具回了什么；
 *   - session      ：外部会话 id（各家语义不同，**原样透传**给 AgentProfile.externalSessionId）；
 *   - done         ：本轮结束（退出码 + 本轮最终文本）；
 *   - error        ：失败（取消 / 超时 / 非 0 退出 / CLI 自报错误）。
 *
 * 运行位置：Node 环境（Electron 主进程 / 纯 Node 皆可跑）。渲染进程没有 child_process，
 *   故本目录不进渲染 bundle：主进程跑 transport，事件经 IPC 交给渲染层。
 */

import type { AgentKind } from '../../../core/types';
import type { TaskExecutionEnvironment } from '../task-execution-environment';

import type { ReapReport } from './proc-reaper';
import type { SandboxPolicy } from './sandbox-whitelist';

/** 本目录支持的 CLI agent 种类（与 core 的 AgentKind 同词表 —— T1 五家）。 */
export type CliTransportKind = AgentKind;

// ============================================================================
// 事件
// ============================================================================

/**
 * 限流分类（@since task_248）：同样是「上游不让用了」，但**处置完全不同**。
 *
 *   - `transient`      ：普通限流（429 / rate_limit）—— 短退避 + 采纳上游 Retry-After；
 *   - `quota_exhausted`：配额耗尽（Token Plan 用量上限 / 厂商码 2056 / 明确 quota 耗尽语义）
 *                        —— **长窗口**（MiniMax 是 5 小时滚动窗口），
 *                        短退避只会每分钟再撞一次、把额度继续烧掉。
 *
 * why 是**可选字段**而不是新错误码：公共事件词汇表只许加「有限可选字段」，
 *   旧 fixture（只带 code/message）**仍然合法** ⇒ 老适配器 / 老日志不受影响。
 */
export type RateLimitKind = 'transient' | 'quota_exhausted';

/**
 * 上游限流**原始证据**的最大长度（字符；@since task_268）。
 *
 * why 有界：证据是「上游原文摘录」，进的是任务失败原因与 session.log ——
 *   不设上限的话，一条超长 stderr / 超大 JSON 就能把失败原因撑爆。
 */
export const RATE_LIMIT_EVIDENCE_MAX_CHARS = 500;

/**
 * 疑似**凭据**的键名后缀（@since task_275，取代 task_268 的固定词表）。
 *
 * why 改成「整词后缀」而不是固定词表：上游各家拼法太杂 ——
 *   `access_token` / `auth_token` / `x-api-token` / `x-api-key` / `sessionKey` / 裸 `token`
 *   都能被固定词表漏掉；中转层一旦把令牌回显进错误体，它就随失败原因落进
 *   session.log 与任务看板 ⇒ 凭据进明文日志。
 *
 * why 必须是「整词」（后缀前只能是开头或 `_`）：
 *   - 收编各种拼法：`api_token` / `x_api_token` / `x-api-key` / `session_key` 都以整词结尾；
 *   - 不误伤**用量计数**：`max_tokens` / `input_tokens` / `output_tokens` / `token_count`
 *     不是以整词 `token` 结尾（`tokens` / `_tokens` / `_count` 都不算），
 *     `key_id` 也不是以整词 `key` 结尾 —— 这些是排查限流必需的证据，必须留着。
 */
const EVIDENCE_SECRET_KEY_SUFFIXES: readonly string[] = [
  'api_key',
  'apikey',
  'key',
  'secret',
  'password',
  'passwd',
  'credential',
  'credentials',
  'authorization',
  'cookie',
  'bearer',
  'token',
  'private_key',
  'session_key',
  'signature',
];

/**
 * 键名归一化（@since task_275）：转小写 + `-` 换成 `_` + **驼峰边界也拆成 `_`**。
 *
 * why：上游键名大小写与连字符各写各的（`X-Api-Key` / `x_api_key` / `apiKey` / `sessionKey`）
 *   —— 归一化之后只剩「下划线整词后缀」一种判据。
 * why 驼峰也要拆：`sessionKey` 若只转小写会变成 `sessionkey`，
 *   既匹配不上整词后缀 `session_key`，也会被整词边界挡下 ⇒ 漏抹。
 */
function normalizeEvidenceKey(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase()
    .replace(/-/g, '_');
}

/**
 * 该键名是否疑似凭据（@since task_275）—— 归一化后按**整词后缀**判。
 *
 * 整词的含义：后缀之前只能是「开头」或 `_`（下划线）——
 *   `token` / `api_token` / `x_api_token` 命中；`tokens` / `max_tokens` / `token_count` 不命中。
 */
function isEvidenceSecretKey(key: string): boolean {
  const normalized = normalizeEvidenceKey(key);
  return EVIDENCE_SECRET_KEY_SUFFIXES.some((suffix) => {
    if (!normalized.endsWith(suffix)) return false;
    const prefix = normalized.slice(0, normalized.length - suffix.length);
    return prefix === '' || prefix.endsWith('_');
  });
}

/** 文本里的疑似凭据（形如 `sk-xxxx` / `Bearer xxxx`）—— @since task_268。 */
const EVIDENCE_SECRET_TEXT_PATTERN = /\b(?:sk-[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._~+/=-]{8,})\b/gi;

/** 证据摘录的最大嵌套深度（@since task_268）—— 防畸形载荷把递归带深。 */
const EVIDENCE_MAX_DEPTH = 4;

/** 证据里最多保留的数组元素数（@since task_268）—— 防超长数组撑爆摘录。 */
const EVIDENCE_MAX_ARRAY_ITEMS = 20;

/**
 * 脱敏遍历的上下文（@since task_275）—— 记「当前祖先链」与「见没见过环」。
 *
 * why 需要：上游载荷是**任意外部输入**，可能自己引用自己。
 *   没有环检测时，`JSON.stringify` 之前的那份拷贝虽然被深度截断切断了环，
 *   产出却是一段**误导性的半截 JSON**（`{"name":"root","self":{"name":"root",…}}`）——
 *   看着像真证据，其实是把畸形载荷当成了上游原话。
 *   口径：**循环引用 ⇒ 没有证据**（空串），与下面 catch 分支同一条纪律（**不编造**）。
 */
interface EvidenceRedactionContext {
  /** 当前递归路径上的对象/数组（进 ⇒ 加，出 ⇒ 删；不是全局 visited 集）。 */
  readonly ancestors: Set<object>;
  /** 见到环 ⇒ 置位（整份证据作废）。 */
  circular: boolean;
}

/**
 * 抹掉疑似凭据的值（@since task_268）—— 递归，只留标量与定长数组。
 *
 * why 递归而不是只抹顶层：上游信封常把凭据藏在二级字段里（`error.headers.authorization`）。
 */
function redactEvidenceValue(
  value: unknown,
  depth: number,
  ctx: EvidenceRedactionContext,
): unknown {
  if (depth > EVIDENCE_MAX_DEPTH) return '[…]';
  if (Array.isArray(value)) {
    if (ctx.ancestors.has(value)) {
      ctx.circular = true;
      return '[…]';
    }
    ctx.ancestors.add(value);
    try {
      return value
        .slice(0, EVIDENCE_MAX_ARRAY_ITEMS)
        .map((item) => redactEvidenceValue(item, depth + 1, ctx));
    } finally {
      ctx.ancestors.delete(value);
    }
  }
  if (value !== null && typeof value === 'object') {
    if (ctx.ancestors.has(value)) {
      ctx.circular = true;
      return '[…]';
    }
    ctx.ancestors.add(value);
    try {
      const out: Record<string, unknown> = {};
      for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
        out[key] = isEvidenceSecretKey(key)
          ? '[redacted]'
          : redactEvidenceValue(raw, depth + 1, ctx);
      }
      return out;
    } finally {
      ctx.ancestors.delete(value);
    }
  }
  return value;
}

/**
 * 造**上游限流原始证据**（@since task_268）—— 触发本次限流判定的上游载荷摘录。
 *
 * why 需要：归一化后的 `上游限流（429）` 把「普通限流」与「配额耗尽」抹平了 ——
 *   事后只剩一句话，分不出该等一分钟还是该等五小时。留一段**上游原文**才追得回。
 *
 * 口径：
 *   - 字符串 ⇒ 原样（脱敏后）当证据；对象 ⇒ JSON 摘录；
 *   - 疑似凭据一律抹掉（键名与文本两路）；
 *   - 长度封顶 {@link RATE_LIMIT_EVIDENCE_MAX_CHARS}（超出截断并标省略号）。
 */
export function buildRateLimitEvidence(value: unknown): string {
  if (value === undefined || value === null) return '';
  let text: string;
  if (typeof value === 'string') {
    text = value;
  } else {
    const ctx: EvidenceRedactionContext = { ancestors: new Set<object>(), circular: false };
    try {
      const json = JSON.stringify(redactEvidenceValue(value, 0, ctx));
      if (json === undefined) return '';
      // 循环引用 ⇒ 没有证据（**不编造**：半截 JSON 会被误当成上游原话）。
      if (ctx.circular) return '';
      text = json;
    } catch {
      return ''; // 循环引用 / 不可序列化 ⇒ 没有证据（**不编造**）
    }
  }
  text = text.replace(EVIDENCE_SECRET_TEXT_PATTERN, '[redacted]');
  if (text.length <= RATE_LIMIT_EVIDENCE_MAX_CHARS) return text;
  return `${text.slice(0, RATE_LIMIT_EVIDENCE_MAX_CHARS - 1)}…`;
}

/** 传输层错误码：区分「为什么失败」，便于上层分类展示与重试决策。 */
export type TransportErrorCode =
  /** 子进程拉不起来（binary 不存在 / 无权限）。 */
  | 'spawn_failed'
  /** 调用方主动取消（AbortSignal）。 */
  | 'aborted'
  /** 超过 timeoutMs。 */
  | 'timeout'
  /** 连续 idleTimeoutMs 没有任何 stdout 活动。 */
  | 'idle_timeout'
  /** 输出事件数超过 maxOutputEvents。 */
  | 'output_budget_exceeded'
  /** 进程非 0 退出（CLI 自己失败）。 */
  | 'nonzero_exit'
  /** CLI 在事件流里自报了错误（如模型不存在）。 */
  | 'cli_error'
  /**
   * 上游限流（429 / rate_limit）—— **可分类、可熔断**（@since task_246）。
   *
   * why 单独一个码：限流不是「CLI 坏了」，而是「这条通道暂时不能用了」。
   *   上层据此做**共享熔断**（同 kind 的后续任务在冷却期内快速失败，不再创建 CLI 进程），
  *   而不是像普通失败那样「换个任务再撞一轮」（2026-12-06 事故：两个任务各撞 10 次 429）。
  */
  | 'rate_limited';

/**
 * 「调用方要了 adapter 给不了的能力」的**结构化标记**（@since task_1797456457006_1 · Agent 兼容 P0-3）。
 *
 * why 不扩 {@link TransportErrorCode}：它的消费面跨层镜像——
 *   `chat-service.ts` 的 ERROR_LABELS（穷举 Record）与 `packages/task-engine` 的
 *   TaskTransportErrorCode 镜像词表（成员逐字相同 + 穷举映射 + 词表钉死断言）。
 *   往联合里加成员会**编译期传导**进本轮禁写的文件（R1 教训：验收命令全绿仍判
 *   write_scope_violation）。因此能力错配语义走 error 事件的**独立可选字段**
 *   `adapterCapability`，code 落在既有成员 `'cli_error'` 上——既有词表逐字不动，
 *   旧消费方零传导；认识新字段的消费方（门禁测试）照样能精确断言。
 * why 单独一个标记而不是塞 message：这不是「CLI 坏了」（nonzero_exit / cli_error 的
 *   一般语境），也不是「拉不起来」（spawn_failed），而是**派单前就能判定**的契约错配
 *   —— 调用方传了 {@link SpawnOptions.responseSchema} / {@link SpawnOptions.responseSchemaPath}，
 *   而目标 adapter 没有声明 {@link CliAdapter.responseSchemaSupport}。runtime 在 prepare
 *   之前就快速失败（无 accepted、工厂不调用、不产出伪造 structured 结果），让
 *   「静默吞掉 schema」不可能发生（口径与 MODEL_FLAG_KINDS 白名单一致：说出来，
 *   而不是假装支持）。结构化字段让上层**不用解析中文文案**就能分类。
 */
export const ADAPTER_CAPABILITY_UNSUPPORTED_CODE = 'capability_unsupported' as const;
/** {@link ADAPTER_CAPABILITY_UNSUPPORTED_CODE} 的类型面（当前只有一个成员，扩成员只动这里）。 */
export type TransportCapabilityCode = typeof ADAPTER_CAPABILITY_UNSUPPORTED_CODE;

/**
 * 「CLI 上游调用超时」的**结构化标记**（@since task_1797796927240_3）。
 *
 * what：adapter / 上游**自报**的调用超时（dsh 的「调用超时:120000ms 无输出」、
 *   openclaw exec 的退出码 2 超时信封 / status=timeout）落本标记；`code` 恒为 `'timeout'`。
 * why 不扩 {@link TransportErrorCode}：它与 {@link ADAPTER_CAPABILITY_UNSUPPORTED_CODE}
 *   同一处境 —— 词表被 chat-service ERROR_LABELS（穷举 Record）与 task-engine 镜像词表
 *   （穷举映射 + 词表钉死断言）跨层消费，加成员会编译期传导进本轮改动面之外（R1 教训）。
 *   marker-field 让认识新字段的消费方精确分类（任务结算改前缀「墙钟超时：」等为墙钟专属，
 *   上游超时保留 timeout 口径），不认识的旧消费方零影响（code 仍是 timeout，文案仍是上游原话）。
 * why 上游超时与 driver 墙钟是两个死因：上游超时说明**上游不干活**（换通道重试才有意义），
 *   墙钟到点说明**预算用完**（活儿干了一半被截断）—— 上层分类与重试决策需要分得开。
 */
export const CALL_TIMEOUT_CODE = 'call_timeout' as const;
/** {@link CALL_TIMEOUT_CODE} 的类型面（当前只有一个成员，扩成员只动这里）。 */
export type TransportCallTimeoutCode = typeof CALL_TIMEOUT_CODE;

/**
 * **死亡来源链**在会话 step 事件里的标签（@since task_1797332800898_54 · R5）。
 *
 * why 放词汇表（transport.ts）而不是 runtime.ts：消费方（task-service 的埋点、
 *   death-source-replay 的回放查询）都只认「纯类型 + 纯函数」的词汇表层 ——
 *   上层不许 import 传输实现文件（task-service 文件头纪律①）。runtime 从这里转口，
 *   单一来源、零漂移。
 * why 是常量而不是散字符串：埋点侧与回放侧必须认**同一个**标签（两边各写一份字面量
 *   必然漂移 —— 漂移了回放就查无此单，跟没留证一个样）。
 */
export const DEATH_SOURCE_CHAIN_LABEL = '死亡来源链';

/**
 * 一轮对话的 token 用量（@since B06a，mission_sac）。
 * 三个计数都来自 CLI 自报（`openclaw agent exec --json` 信封顶层的 `usage`）——
 * 传输层**只搬运不估算**：CLI 没给、或给得不完整，事件上就没有这个字段。
 */
export interface TransportUsage {
  /** 输入 token 数。 */
  readonly input: number;
  /** 输出 token 数。 */
  readonly output: number;
  /** 合计 token 数。 */
  readonly total: number;
  /**
   * 缓存命中部分（@since task_1798833566736_16）—— **只收 cache read / hit 一族**
   * （openclaw `usage.cacheRead`）；cache **写入**（`cacheWrite` / `cache_creation_*`）不算命中、不收。
   * 上游缺席 ⇒ **键不存在**（不拿 0 冒充「读到了零命中」——「没报」与「报了 0」是两个事实；
   * 与 core/usage/usage-extract.ts 文件头禁止事项 4 同一口径）。
   */
  readonly cached?: number;
}

/**
 * 可选的**用量字段**（@since B06a）—— 挂在 message / error / done 三种事件上，CLI 给了才带。
 *
 * why 是可选字段而不是新事件种类：用量是「这一轮的附属读数」，跟着它所属的那条事件走最自然；
 *   上层不认识这几个键时原样忽略，行为逐字不变（旧适配器 / 旧 fixture 都不带 ⇒ 事件形状零变化）。
 * why done 也带：runtime 把本轮**最后见到**的用量带到收尾事件上 —— 只看 done 的调用方
 *   （统计 / 落库）不必再逐条翻 message / error。
 */
export interface TransportUsageFields {
  /** token 用量；CLI 没给（或三个计数不全）⇒ 没有这个字段。 */
  readonly usage?: TransportUsage;
  /** 折算费用（美元，CLI 自报）；CLI 没给 ⇒ 没有这个字段。 */
  readonly costUsd?: number;
  /**
   * **实跑模型**（@since task_1797910368377_15）—— 本条事件所属那一轮**实际跑的**模型
   *   （CLI 自报；如 `openclaw agent exec --json` 信封顶层的 `model`）。
   *
   * why 是可选字段：**只有 CLI 自报了才有** —— 没报就是没报（上层记「实跑未回报」，
   *   绝不拿「请求的模型」或「CLI 默认模型」冒充实跑）。
   * why 走事件而不是新事件种类：它是「这一轮的附属读数」，与用量同族；
   *   上层（任务面）拿它与**名义模型**（请求的）比对 ⇒ 两者不一致就是一次模型切换
   *   （见 `src/core/usage/model-switch.ts` 的 `resolveModelSwitch`）。
   * ⚠️ 词表纪律：**只上送 CLI 自报的**（解析处负责取值；本层不解释、不校验、不兜底）。
   */
  readonly model?: string;
}

/**
 * 运行相位词表（@since task_1797448002479_1，Agent 兼容 P0-4 / AGENT-COMPAT §7.6）——
 *   一轮 spawn 从受理到收尾经过的**阶段**。error 事件带 phase ⇒ 上层分类时
 *   能说出「死在哪儿」，不再只靠错误码反推。
 *
 * 口径：
 *   - `prepare`：adapter.prepare / spawn env 预检等**拉起前准备**失败；
 *   - `launch`：进程工厂拉起子进程这一步失败；
 *   - `running`：进程已拉起、运行途中判死（终止 / 限流杀树 / CLI 自报错误）；
 *   - `settling`：退出码已落地后的**结算判死**（非 0 退出 / stdio 排干超时 /
 *     stderr 限流采纳 / 失败诊断采纳）；
 *   - `cleanup`：收尾清理阶段的失败（当前 runtime 没有独立失败源，词表占位——
 *     远端执行体中止未确认等证据只进 message，不强行编造成 cleanup 失败）。
 *
 * why 没有 `probe`：探测（版本 / 安装 / auth）归 detector 层（AGENT-COMPAT §7.6 词表
 *   里的 probe 是 detector 的相位），传输层不越界代答。
 */
export type TransportPhase = 'prepare' | 'launch' | 'running' | 'settling' | 'cleanup';

/**
 * **受理回执**（@since task_1797448002479_1，Agent 兼容 P0-4 / AGENT-COMPAT §7.3）——
 *   spawn 受理这一事实的**收据**：进程已拉起、本轮开始跑。
 *
 * 语义钉点：`status: 'accepted'` **只表示受理**，不表示执行完成 ——
 *   `done` 事件才表示本轮成功 settle，`error` 事件才表示本轮失败 settle。
 *   上层不许把 accepted 当成完成态（那是撒谎）。
 */
export interface TransportRunReceipt {
  /** 恒为 'accepted'：受理 ≠ 完成。 */
  readonly status: 'accepted';
  /** 本轮运行 id（调用方经 SpawnOptions.runId 注入，传输层原样回执）。 */
  readonly runId: string;
  /** agent 种类（受理时的 adapter）。 */
  readonly kind: CliTransportKind;
  /** 二进制名（受理时的 adapter）。 */
  readonly binary: string;
  /** 受理时刻（ms 时间戳；取自拉起前那一刻的 startedAt）。 */
  readonly startedAt: number;
}

/**
 * **run 上下文字段**（@since task_1797448002479_1，Agent 兼容 P0-4 / AGENT-COMPAT §7.4）——
 *   `runId` + `seq`，挂在本轮产出的每条事件上。
 *
 * why 可选字段而不是新事件种类：与 usage / deathChain 同一条既有先例 ——
 *   **调用方没经 `SpawnOptions.runId` 启用 run 上下文时，事件上就没有这两个键**，
 *   旧消费方 / 旧断言看到的形状逐字节不变（增强缺席 = 零行为变更）。
 * `seq` 口径：本轮流内**严格从 1 递增**（accepted receipt 是第 1 条，其后每条 +1），
 *   单一计数器统一编号 ⇒ 无重复、无乱序（重复 / 乱序防御在测试钉死）。
 */
export interface TransportRunContext {
  /** 本轮运行 id（仅调用方经 SpawnOptions.runId 启用时出现）。 */
  readonly runId?: string;
  /** 流内序号，严格从 1 递增（仅启用 run 上下文时出现）。 */
  readonly seq?: number;
}

/**
 * **受理事件**（@since task_1797448002479_1，Agent 兼容 P0-4）——
 *   流首的受理事实：进程已拉起，receipt 随事件上送。
 *
 * why 是独立事件类型而不是「首条 message 上带 receipt」：受理可能发生在任何
 *   输出之前（CLI 冷启动可以很久不吐字）—— 受理这件事不该等第一句话才能作证。
 * 只在调用方经 `SpawnOptions.runId` 启用 run 上下文时产出（否则流首无此事件，
 *   旧断言零影响）。`seq` 口径与其它事件一致（accepted 本身也是流内一条编号事件）。
 */
export interface TransportAcceptedEvent extends TransportRunContext {
  readonly type: 'accepted';
  /** 受理回执本体（status 恒 'accepted' —— 受理 ≠ 完成）。 */
  readonly receipt: TransportRunReceipt;
}

/** 传输层事件：公共词汇表。 */
export type TransportEvent =
  /** 本轮受理回执（仅启用 run 上下文时产出；见 {@link TransportAcceptedEvent}）。 */
  | TransportAcceptedEvent
  /** agent 说的一段话。 */
  | ({ readonly type: 'message'; readonly text: string } & TransportUsageFields & TransportRunContext)
  /** agent 调工具。 */
  | ({ readonly type: 'tool_use'; readonly tool: string; readonly input?: unknown; readonly id?: string } & TransportRunContext)
  /** 工具返回。 */
  | ({ readonly type: 'tool_result'; readonly tool?: string; readonly text?: string; readonly id?: string } & TransportRunContext)
  /** 外部会话 id（**原样透传**，不解释、不改写）。 */
  | ({ readonly type: 'session'; readonly sessionId: string } & TransportRunContext)
  /** 本轮结束：退出码 + 本轮最终文本（最后一条 message）+ 会话 id（若有）。 */
  | ({
      readonly type: 'done';
      readonly exitCode: number;
      readonly text: string | null;
      readonly sessionId: string | null;
      /** dsh exit 0 且 stdout/stderr 都为零字节时的进程证据；其它完成事件不带。 */
      readonly silentExit?: {
        readonly cwd: string | null;
        readonly pathValue: string;
        readonly lifetimeMs: number;
      };
      /**
       * 终局证据 —— **只在「CLI 有输出却一条运行事件都没产出、也没投递过一条 message」这一异常形态上出现**
       * （@since task_1798051043267_16 · R2 引入；@since task_1798054656838_27 · R3 收窄触发条件）。
       *
       * 背景（真机事故 2026-12-24 01:32-01:46，dsh 车道三单）：transport 一条运行事件都没解析出来
       *   （CLI 压根没跑起来 / 输出全被解析异常吞掉），但终局仍按「done（成功）」上送 ⇒ 任务面把它
       *   当「跑完了」⇒ 交付面只看到「没有 diff」⇒ 门禁只落 zero_change / verification_failed **泛码**，
       *   真正的死因（退出码 / stderr / 被吞的解析异常）**无人知晓** —— 值班的人只能回头猜。
       *
       * 本字段把那三样事实带上来，让上层能把终局落成**带具体死因**的失败。
       *
       * **触发条件（R3 收窄后的唯一口径）** —— 三个条件**同时**成立才挂：
       *   ① 有输出（stdout 或 stderr 有字节）—— 「exit 0 且双零字节」那一档**早就有** dsh 专属的
       *      {@link silentExit} 判据管着，既有 done 形状是既有契约（既有用例逐字断言它）⇒ 不许动；
       *   ② 零运行事件（stdout 解析出的 + stderr 侧捞到的会话事件，合计 0 条）；
       *   ③ 零 message 投递 —— text 模式「整段收」会合成一条 message 事件，那是**合法完结路径**
       *      （有字节、零运行事件、message 已投递）⇒ 不是异常形态 ⇒ 不挂。
       *
       * why 走**独立可选字段**而不是新错误码（与 usage / silentExit / budgetGracefulComplete
       *   同一扩展纪律）：正常轮**不带此字段** ⇒ 既有行为逐字不变；不认识本字段的旧消费方
       *   照旧按 exit 0 收尾 complete。
       */
      readonly terminalEvidence?: {
        /** 上送出去的运行事件数（= 0 ⇒ 这一形态）。 */
        readonly parsedEventCount: number;
        /** 进程退出码。 */
        readonly exitCode: number;
        /** stderr 尾巴（有界；空串 = stderr 零字节）。 */
        readonly stderrTail: string;
        /** 本轮存活时长（ms）。 */
        readonly lifetimeMs: number;
        /** 本轮 cwd。 */
        readonly cwd: string | null;
        /** 被解析异常吞掉的行数（>0 ⇒ 输出到了但一行都没解析出来）。 */
        readonly swallowedParseCount?: number;
        /** 被吞掉的首条解析异常原因。 */
        readonly swallowedParseFirst?: string | null;
      };
      /**
       * 输出预算**优雅收尾**标记（@since task_1797817991848_18 · mission_1797817978810_17）。
       *
       * 背景：同日三单被 `output_budget_exceeded` 击杀，其中两单交付 commit 已完整成形
       *   （击杀发生在交付之后的过程刷屏阶段）⇒ 父会话只能走 failed 收割手工并回。
       * 本字段只在「交付已成形后再超预算」的优雅收尾上出现：
       *   - 交付未成形 + 超预算 ⇒ 既有击杀语义逐字不变（error{output_budget_exceeded}）；
       *   - 成形 + 未超预算 ⇒ 普通 done（无此字段，行为零变化）。
       *
       * 走**独立可选字段**而不是新错误码：done 的顶层形状是既有消费方的读取契约
       *   （与 usage / silentExit / runId 同一扩展纪律）—— 不认识本字段的旧消费方
       *   照旧按 exit 0 收尾 complete，行为零变化；认识的消费方（任务面 / 回执面）
       *   据此把「这笔交付是超预算收尾的」露出来。
       */
      readonly budgetGracefulComplete?: {
        /** 超预算时已见到的事件数（= 生效预算值；留证用）。 */
        readonly eventsSeen: number;
        /** 生效的事件数预算（派单合同原值，本通道不回显抬升面）。 */
        readonly budget: number;
        /** 成形判据：此刻工作区 HEAD 相对派单基点**已有新提交**。 */
        readonly deliveryEvidence: 'workspace-head-advanced';
      };
    } & TransportUsageFields & TransportRunContext)
  /**
   * 失败。
   *
   * retryAfterMs（@since task_246）：上游建议的**重试等待**（毫秒）。
   *   只在 `code === 'rate_limited'` 时可能有值（CLI 自报的 Retry-After / retry_after）。
   *   上层（熔断器）用它决定冷却时长 —— 缺省则用本地退避值。
   *
   * rateLimitKind / resetAt（@since task_248）：限流的**分类**与**恢复时刻**（都是可选）。
   *   - `rateLimitKind`：普通限流（transient）还是配额耗尽（quota_exhausted）——
   *     两者冷却策略完全不同（短退避 vs 长窗口），判定口径见 cli-transport/rate-limit-breaker.ts；
   *   - `resetAt`：上游明确给出的**绝对恢复时刻**（ms 时间戳）—— 上游没给就**没有**这个字段，
   *     上层改用可审计的保守默认窗口；**绝不编造精确 resetAt**。
   *   两者都只在 `code === 'rate_limited'` 时可能有值。
   *
   * evidence（@since task_268）：**上游原始限流证据**（触发本次判定的上游载荷摘录）。
   *   - 可选：上游没给可留的内容就没有这个字段（旧适配器 / 旧 fixture 逐字不变）；
   *   - 只在 `code === 'rate_limited'` 时有意义；
   *   - 长度封顶 {@link RATE_LIMIT_EVIDENCE_MAX_CHARS}，且**不含凭据**（见 buildRateLimitEvidence）。
   *
   * deathChain（@since task_1797332800898_54 · R5）：**死亡来源链**的结构化留证
   *   （一行 JSON ≤ 200 码点，形状见 runtime 的 `formatDeathSourceChain`）。
   *   - 只在**进程死亡的失败终局**上可能有值（非零退出 / 信号死亡 / 终止路径 /
   *     结构化限流杀树）；成功、spawn 失败（进程没起来）等不带这个字段；
   *   - 走**独立通道**：失败原因正文（message）逐字不变，上层不认识这个字段时
   *     原样忽略（旧消费方零影响）—— 认识的消费方把它记成会话 step
   *     （标签 = {@link DEATH_SOURCE_CHAIN_LABEL}），死因按 task id 可回放；
   *   - 与 evidence 分开两个字段：evidence 是「上游说了什么」（限流语境），
   *     deathChain 是「谁杀的 / 怎么死的」（死亡语境）—— 限流终局两者可以并存。
   *
   * phase（@since task_1797448002479_1，Agent 兼容 P0-4 / AGENT-COMPAT §7.6）：
   *   失败发生的**运行相位**（词表见 {@link TransportPhase}）—— 上层分类时能说出
   *   「死在哪儿」。可选：仅启用 run 上下文（SpawnOptions.runId）时盖上；
   *   未启用时没有这个键，旧消费方零影响。
   *
   * adapterCapability（@since task_1797456457006_1，Agent 兼容 P0-3）：
   *   「调用方要了 adapter 给不了的能力」的**结构化标记**（词表见
   *   {@link ADAPTER_CAPABILITY_UNSUPPORTED_CODE}）。可选：只有能力门禁拒收的失败
   *   带这个字段（code 恒为 `'cli_error'`）；其余失败没有这个键，旧消费方零影响。
   */
  | ({
      readonly type: 'error';
      readonly message: string;
      readonly code: TransportErrorCode;
      readonly retryAfterMs?: number;
      readonly rateLimitKind?: RateLimitKind;
      readonly resetAt?: number;
      readonly evidence?: string;
      readonly deathChain?: string;
      /** 失败发生的运行相位（仅启用 run 上下文时出现；见 {@link TransportPhase}）。 */
      readonly phase?: TransportPhase;
      /** 能力错配的结构化标记（仅门禁拒收时出现；见 {@link ADAPTER_CAPABILITY_UNSUPPORTED_CODE}）。 */
      readonly adapterCapability?: TransportCapabilityCode;
      /** CLI 上游调用超时的结构化标记（仅上游自报超时的失败出现；见 {@link CALL_TIMEOUT_CODE}）。 */
      readonly callTimeout?: TransportCallTimeoutCode;
    } & TransportUsageFields & TransportRunContext);

// ============================================================================
// 调用参数
// ============================================================================

/**
 * **会把 `model` 映射成 CLI 旗标**的 agent 种类**白名单**（@since task_254_02）。
 *
 * 口径（与 task_254_01 交付的 `CharacterView.model` 配套）：
 *   - 表内的种类：adapter 的 `buildArgs` 会消费 {@link SpawnOptions.model}，映射成各自的旗标
 *     （claude/kimi/codex = `--model <model>`；minimax/opencode = `--model provider/model`；
 *     openclaw = `--model <model>`）；
 *   - 表外的种类：**一律按「不支持指定模型」处理** —— 任务照常执行（不失败、不改入参），
 *     但派单侧会记一条「模型绑定未生效」会话埋点把这件事**说出来**（见 task-service.ts）。
 *
 * why 是**白名单**而不是黑名单：以后新增 adapter 若忘了登记，
 *   默认行为是「**说出来**」而不是「**静默吞掉绑定**」——
 *   静默吞掉会让「绑了模型却用默认模型跑」这件事看起来像一切正常（那是**撒谎**）。
 *   登记进来 = 明确承诺该 adapter 的 `buildArgs` 会消费这个字段。
 *
 * ⚠️ 这张表**不在** `manifest.ts` 里：manifest 是「各家 CLI 能力清单」（键形有逐键断言），
 *   本表是「派单侧的绑定落地口径」—— 两件事，不混在一处。
 */
export const MODEL_FLAG_KINDS: readonly AgentKind[] = [
  'claude-code',
  'kimi',
  'codex',
  'minimax',
  'opencode',
  'openclaw',
];

/**
 * 会把 `referenceFiles` 映射成 CLI 图像输入旗标的 agent 种类白名单。
 *
 * 当前只有 minimax：mcode 的 `exec --file <path>` 可重复，且仓内有真实看图记录。
 * 其它种类的 vision 能力均为 unknown，派单入口必须在建单前拒收，不能让 adapter 静默忽略。
 */
export const REFERENCE_FILE_FLAG_KINDS: readonly AgentKind[] = ['minimax'];

export interface SpawnOptions {
  /**
   * 外部会话 id（上一轮拿到的 session 事件里的值）。
   * **原样透传**给各家 CLI —— 各家语义不同（claude uuid / codex thread / kimi session），
   * 传输层不解释、不归一（见 AGENT-MATRIX「集成要点」第 4 条）。
   */
  readonly sessionId?: string | null;
  /**
   * **本轮实际用的独占会话 id 回执**（@since task_1798275970352_96）——
   *   runtime 在 `prepare` **之后**把**生效的那份**独占会话 id 交给这个钩子。
   *
   * ============ 为什么需要这个钩子（真机事故实证）============
   *   「本轮实际用的会话 id」常常**不是调用方给的那个**：
   *   openclaw adapter 的 `prepare` 在「无 sessionId 且无 agentId」时**自己种一个 uuid**
   *   （task_055 的会话隔离策略：避免裸 `agent` 命令落到 gateway 主会话）⇒
   *   调用方手里的 `sessionId` 是 `null`，而真正跑起来的那条会话是
   *   `--session-id <prepare 种的那个 uuid>`。
   *   谁站在传输层**之上**看（请求级超时护栏这类包装层），手里只有调用方给的那份
   *   ⇒ 拿到 `null` ⇒ 「本轮独占会话 id」这条活性证据**整条断链**：
   *   护栏在传输层之上拿不到 id ⇒ 会话事件流那一级**整级缺席**（连 unknown 都不是）
   *   ⇒ 一个正在读文件、事件流持续推进的健康 openclaw worker 被判死
   *   （真机事故 task_1798268852485_80：两轮尝试各被 180s 零产出误杀）。
   *   ⇒ 回执是这条链的**唯一补法**：生效的那份 id 只有 runtime（prepare 之后）知道。
   *
   * ============ 口径 ============
   *   - runtime 在 `prepare` 之后、拉起进程之前调用**一次**；
   *   - 参数 = **生效的**独占会话 id；**没有**独占会话（按 agent 路由的形态 /
   *     openclaw 的 exec 形态）⇒ `null`
   *     （`null` 是「本轮确定没有独占会话」的答复，**不是**「还没知道」——
   *      两者要分得开：前者是「这一级无流可查」，后者是「等一会儿再说」）；
   *   - 钩子抛错 ⇒ runtime 吞掉（只记日志）—— 钩子坏了不许把 spawn 链带崩；
   *   - 钩子缺席 ⇒ 调用方拿不到这个事实（**增强缺席 = 零行为变更**，
   *     与 `workspace` / `onIdleCheck` 同一条既有先例）。
   */
  readonly onLaunchSessionId?: (sessionId: string | null) => void;
  /**
   * 本轮运行 id（@since task_1797448002479_1，Agent 兼容 P0-4 / AGENT-COMPAT §7.4）——
   *   调用方注入的本轮标识，贯穿该轮全部事件（`runId` 字段）与受理回执。
   *
   * 口径：非空字符串 = **启用 run 上下文** —— 流首多一条 `accepted` 受理事件、
   *   每条事件盖 `runId` + `seq`、error 事件带 `phase`；
   *   缺省 / 空 = **不启用** —— 流形状与本字段引入前逐字节一致（增强缺席 = 零行为变更，
   *   与 `workspace` / `onIdleCheck` 同一条既有先例）。
   * 传输层**原样透传**，不生成、不改写 —— runId 的分配权在派单侧（上层），
   *   传输层只负责「说到哪条事件都认得出是哪一轮」。
   */
  readonly runId?: string;
  /** 取消信号：置为 aborted 后必须终止**整个进程树**（见「集成要点」第 5 条）。 */
  readonly signal?: AbortSignal;
  /** 超时（ms）：缺省不限。超时按 abort 路径处理，只是错误码不同。 */
  readonly timeoutMs?: number;
  /**
   * 硬超时的**绝对到期时刻**（epoch ms，@since task_1797517762540_100 · B-2）——
   *   与派单侧的兜底巡检（task-service 的 `reapTimedOutTasks`）共用**同一个**到期时刻。
   *
   * why 要绝对时刻而不是又一个相对时长：`timeoutMs` 是「本轮 spawn 起算的时长」，
   *   兜底巡检的 deadline 是「task.startedAt 起算的时长」⇒ 两个计时器的锚点不同（开工间隙几秒），
   *   到期时刻永远差那几秒 ⇒ **早到的那个**把死因记错（墙钟杀被记成取消，探针 §4.3 的 t76 实测）。
   *   传绝对时刻 ⇒ 两边到点同一拍，谁先动都判 timeout。
   *
   * 口径：
   *   - 缺省 / 非正数 / 非有限 = **不启用** ⇒ 墙钟仍按「spawn 时刻 + timeoutMs」计
   *     （增强缺席 = 零行为变更，与 `workspace` / `onIdleCheck` 同一条既有先例）；
   *   - 启用后：本轮墙钟到期时刻 = 本字段（**不再**从 spawn 时刻另起算）。
   */
  readonly timeoutDeadlineAt?: number;
  /**
   * 墙钟**续期**钩子（steer 延时模式，@since task_1797841281754_3）——
   *   本轮墙钟武装完成后，runtime 把「把到期时刻往后推」的句柄递给派单侧
   *   （`extendDeadlineAt(at)`：受理成功返回 true、拒收返回 false）。
   *   派单侧在追加授权受理后调用它 ⇒ 本进程的墙钟计时器与外层兜底巡检**继续共用同一到期时刻**
   *   （B-2 的锚点合一教训在这里的延伸：续期后两边也必须同一拍）。
   *
   * 口径：
   *   - 缺省 = 不注 ⇒ 零行为变更（增强缺席 = 零行为变更，与 `workspace` / `onIdleCheck` 同一条既有先例）；
   *   - 只延不缩：`at` 不比当前到期时刻更晚 ⇒ 句柄拒收（返回 false）；
   *   - 已触发 / 未武装 ⇒ 拒收（返回 false）：事后回填没有意义，也不许复活已到点的墙钟；
   *   - 钩子本身抛错由 runtime 捕获只记日志（不影响本轮 spawn 的既有行为）。
   */
  readonly onWallClockArmed?: (api: {
    /** 把墙钟到期时刻推进到 `at`（epoch ms）。返回是否受理（false = 拒收，调用方只记日志）。 */
    readonly extendDeadlineAt: (at: number) => boolean;
  }) => void;
  /**
   * 空闲超时（ms）：连续这么久没有非空 stdout 活动即终止；缺省 / 非正数 = 不启用。
   * 与 timeoutMs 正交：前者看「是否还在产出」，后者看「总耗时」。
   */
  readonly idleTimeoutMs?: number;
  /**
   * openclaw 型执行体的**受理段（provision）快速失败窗口**（ms，可选，
   * @since task_1798591680085_7）—— 任务合同显式给了 `provision_timeout_ms` 时的 per-task 窗口。
   *
   * why 走 spawn options 而不是 wrap 工厂参数：受理段护栏是**工厂级**包装
   *   （`wrapProvisionTimeoutTransport` 在 transport 工厂里每 kind 包一次，包装点拿不到任务），
   *   per-task 值只有逐轮的 spawn options 才带得进来（mrt 车道画像经 options0 取窗口同款风格）。
   * 消费方只有 provision-timeout.ts 的包装层：本键 > 服务级缺省（`PROVISION_TIMEOUT_DEFAULT_MS`
   * = 120000ms）。缺省（不带键）= 服务级缺省 ⇒ 判死窗口、日志、死因文案逐字不变。
   */
  readonly provisionTimeoutMs?: number;
  /**
   * **冷启动宽限**（ms，@since task_1797483518554_3）—— 首 token 还没出来的冷启动窗内，
   * 空闲看门狗**不判死**（「挂载中 ≠ 死亡」）。
   *
   * 口径：
   *   - 缺省 / 非正数 = **不启用** ⇒ 看门狗判死口径与本字段引入前**逐字一致**
   *     （增强缺席 = 零行为变更，与 `workspace` / `onIdleCheck` 同一条既有先例）；
   *   - 启用后：**首 token 之前**的静默不判死；窗口是**绝对有界**的
   *     （从 spawn 时刻算起），窗口一过 ⇒ 看门狗口径原样恢复（豁免上限照常生效）；
   *   - 只放宽「冷启动这一段」，**不放宽**「真挂死」—— 窗口内也不许无限续。
   *
   * why 放传输层：宽限是**这一轮 spawn** 的事实（谁在派、派给谁），
   *   判死裁决归 runtime 的空闲看门狗（见 runtime.ts 的冷启动宽限段）。
   */
  readonly coldStartGraceMs?: number;
  /**
   * **静默思考期宽限**（ms，@since task_1798216534317_33）—— 首个输出事件**之前**的那段
   * 静默（模型在读源码摸底、还没吐流式输出）**不计入 idle**。
   *
   * 口径（「idle 计时从首个输出事件起算」的落地）：
   *   - 缺省 / 非正数 = **不启用** ⇒ 看门狗判死口径与本字段引入前**逐字一致**
   *     （与 `coldStartGraceMs` 同一条既有先例：增强缺席 = 零行为变更）；
   *   - 启用后：首个输出事件到达之前，idle 看门狗**不计时**（那段静默不算 idle）；
   *     首个输出一到 ⇒ idle 窗口从**那一刻**起算（摸底期的静默不占产出后的静默预算）；
   *   - 思考期**绝对有界**（从 spawn 时刻算起）：上限到点仍无输出 ⇒ 按既有口径**立即裁决**
   *     （零产出硬顶 / 探活双条件 ⇒ 真挂死照旧收尸 —— 判死能力从不让渡）。
   *
   * why 与 `coldStartGraceMs` 分开配：冷启动宽限管的是「**挂载中**」（本地端点没起来，
   *   一个字节都不吐）；静默思考期管的是「**模型在想**」（端点活着，模型在长时间推理，
   *   还没到第一个 token）。两段静默的成因与判据不同 ⇒ 混成一个键就说不清是谁在宽限谁。
   *
   * why 放传输层：宽限是**这一轮 spawn** 的事实，判死裁决归 runtime 的空闲看门狗
   *   （见 runtime.ts 的静默思考期段）。
   */
  readonly thinkingGraceMs?: number;
  /**
   * 输出事件预算：最多上送多少条非终态 TransportEvent；缺省 / 非正数 = 不限。
   * 采用事件数而不是 token 数，七家 CLI 无需各自估算 token，语义可测且一致。
   *
   * 与 timeout 的关系（@since task_1798366434405_50 · mission_1798359647229_41）：预算是**绝对事件数**，
   *   **不随 timeoutMs 自动缩放** —— 墙钟续期（steer 延时）只推迟 timeout，不抬预算；
   *   要按任务时长配预算就显式配（派单参数 `max_output_events` > 车道画像 `LaneRule.maxOutputEvents`
   *   > 服务级 deps，见 task-service 的 executionOptionsFor）。不配 ⇒ 维持现值，行为不变。
   */
  readonly maxOutputEvents?: number;
  /**
   * **输出预算的未成形宽限窗**（ms，@since task_1798366434405_50 · mission_1798359647229_41）——
   *   预算到顶、且交付成形探针**明确回答未成形**（HEAD 未相对派单基点前移）时，**不即刻击杀**：
   *   停输入（超额后产出类事件不再上送，与成形豁免同款）+ 停 idle 判死，给一个**有限**窗口
   *   让 worker 落盘收尾（写战报 / 状态文件）；窗内自然退出 ⇒ 照常走回执链；窗满仍在跑且 HEAD
   *   仍未前移 ⇒ 照旧 `output_budget_exceeded` 收尸。窗内 HEAD 前移 ⇒ 转既有成形豁免同款优雅 complete。
   *
   * 口径（fail-closed 边界，三条硬）：
   *   - 缺省 / 非正数 = **不启用** ⇒ 未成形的击杀语义与本字段引入前**逐字一致**（即刻 SIGTERM）；
   *   - 只对「探针明确交 false」生效；判不了（探针缺席 / null / 抛错 / 无挂载工作区）⇒ 仍即刻击杀
   *     （宽限窗是放宽面，探针坏了绝不把击杀语义放跑）；
   *   - 墙钟 / abort **不让渡**：窗内到点照旧按首因收尸（timeout / aborted），宽限窗不延长任务硬超时。
   *
   * why 放传输层：宽限是**这一轮 spawn** 的事实；缺省值由派单面（task-service 的服务级派单参数）给 ——
   *   与 `thinkingGraceMs` 同一条既有先例（传输层缺省不启用 = 零行为变更）。
   */
  readonly budgetOverflowGraceMs?: number;
  /**
   * 空闲看门狗**到点时的取证回执**（@since task_1797232279463_33）。
   *
   * why 需要它：看门狗的裁决此前只落在传输层的日志行里（`logger`）——
   *   任务会话（task_run session）**看不到**它 ⇒ 运维在会话面只看得到「零会话事件」，
   *   分不清「worker 在等子代理」与「worker 挂死」⇒ 干着活看起来像挂死（事故
   *   task_1797229384787_24：resume 续轮 27 分钟零会话事件）。
   *   把裁决回执上送，上层就能把它记成会话事件 ⇒ 静默期可观测。
   *
   * 口径：**只报事实，不改裁决** —— 钩子抛错被 runtime 吞掉（绝不因观测把看门狗带崩）。
   */
  readonly onIdleCheck?: (info: IdleCheckInfo) => void;
  /**
   * 工作目录（缺省 = 继承当前进程 cwd）。
   *
   * @since v3.44，task_165：工作目录的**供给方**已抽成端口 `CwdProvider` ——
   *   注入的 provider 给出值时以它为准；缺省 provider（返回 undefined）⇒ 本字段照旧生效，
   *   行为与今天一致（见 runtime 的 resolveCwd）。
   */
  readonly cwd?: string;
  /** 追加的环境变量（不覆盖既有环境）。 */
  readonly env?: Readonly<Record<string, string>>;
  /** 任务进程的最终环境边界；普通聊天缺省不启用。 */
  readonly executionEnvironment?: TaskExecutionEnvironment;
  /**
   * **附加可写仓路径**（@since task_1797877158370_79）—— 任务合同点名的、任务 worktree 之外的
   * 那些仓（world 仓 / LPC 素材仓）；沙箱给它们各开一个可写洞（bwrap `--bind <仓> <仓>`），
   * worker 在里面 `git switch -c` / `git commit` 写 .git/refs 不再撞只读根。
   *
   * 来源字段 = 派单入参 `workspace.extra_rw_paths` → `TaskWorkspaceSpec.extraRwPaths`
   *   → app/services/task-service.ts 的 executionOptionsFor（任务 → worker spec 的唯一拼装点）
   *   → 本字段 → runtime.ts 的 resolveSandboxPolicy → sandbox-whitelist.ts 的清单。
   *
   * 缺省 = 不带 ⇒ 键**不出现** ⇒ 沙箱 bind 清单与本字段引入前**逐字相同**（零回归）。
   * 校验依据 = sandbox-whitelist.ts 的 `checkExtraWritablePath`（绝对路径 / 禁 .. / 禁 .git /
   *   禁 / / 禁 /proc·/dev 之下）—— 传输层**只带不判**，判在派单面 + 白名单构造处。
   */
  readonly extraWritableDirs?: readonly string[];
  /** opencode 专用：探测到本地 serve 端口时带上 --attach（否则走 run 降级）。 */
  readonly attachUrl?: string | null;
  /**
   * 角色级模型绑定（@since task_254_02）—— 来自角色档案的 `model`（**trim 后的模型标识**）。
   *
   * 口径：
   *   - `null` / 缺省 = **不指定**：CLI 用自己的默认模型（一个旗标都不加）；
   *   - 传输层**不解释、不校验**（core 入档时已裁过形状：`resolveCharacterModelBinding`
   *     保证它要么是 null、要么是 trim 后的非空字符串）—— **原样**交给 adapter 映射成各自的旗标；
   *   - 哪些 agent 种类支持指定模型见 {@link MODEL_FLAG_KINDS}（白名单；不在表里 = 不支持）。
   *
   * why 放传输层而不是 adapter 工厂配置：绑定是**每次派单**的（角色档案随时可改），
   *   工厂配置是**进程级**的 —— 前者随任务走，后者随通道走，两者不许混。
   */
  readonly model?: string | null;
  /**
   * 参考图（归一后的本地图片绝对路径），按数组顺序逐个透传为 CLI 图像输入。
   *
   * 路径形状与安全性已在派单前由 referenceFiles 宿主端口校验；传输层不做文件 IO，
   * 不改写路径，也不把图片降级成 prompt 文本。支持映射的种类见 REFERENCE_FILE_FLAG_KINDS。
   */
  readonly referenceFiles?: readonly string[];
  /**
   * 挂载任务的工作区段（@since task_1797277180972_7）——
   *   任务 worktree 的绝对路径 / 分支 / **派单基点提交**。
   *
   * why 需要它：空闲看门狗此前只统计**输出事件** ⇒ worker 在静默窗里
   *   **正常提交了成果**（git log 可证）也会被按「真静默」判死 idle_timeout
   *   （事故 task_1797262065908_56 / task_1797267488127_85 两单实证）。
   *   有了基点提交，看门狗才能在判死**之前**问一句 git：
   *   「HEAD 是不是已经不是派单时的那个提交了？」—— 是 ⇒ 它在干活，不是在挂死。
   *
   * 口径：缺省 / null = **没有挂载工作区**（普通聊天）⇒ 看门狗不读 git，
   *   行为与本字段引入前**逐字一致**（增强缺席 = 零行为变更）。
   *   本段由上层从**挂载任务的工作区租约**（TaskWorkspaceLease）原样带下来 ——
   *   传输层不猜路径、不自己解析基点。
   */
  readonly workspace?: TaskWorkspaceSegment | null;
  /**
   * 进程树**收割回执**钩子（@since task_1797427668153_26）——
   *   判死路径收完进程树后，把收割结果（收了多少、是否零残留、是否升级 KILL）交给上层。
   *
   * why 不进 error 事件的顶层：**判死回执的顶层形状是冻结契约**（失败码词表 /
   *   顶层字段都不许动）⇒ 收割计数只能走**旁路钩子 + 日志行**。
   * why 可选：钩子坏了绝不能改裁决（runtime 会吞掉它的异常）。
   */
  readonly onProcessReaped?: (report: ReapReport) => void;
  /**
   * 最终结果的 JSON Schema（@since task_1797456457006_1 · Agent 兼容 P0-3）——
   *   调用方声明的「最终输出必须长什么样」。
   *
   * 口径：
   *   - 缺省 / 不传 = 不约束（本轮行为与本字段引入前**逐字一致**，增强缺席 = 零行为变更）；
   *   - 传输层**不解释、不校验内容**：原样交给 adapter 映射成各家 CLI 自己的旗标
   *     （claude = `--json-schema <schema>` 内联 JSON；调用方负责在入 transport 前裁好形状）；
   *   - adapter 没有声明 {@link CliAdapter.responseSchemaSupport} 时给了它 ⇒ runtime
   *     以 `error{code:'cli_error', adapterCapability:'capability_unsupported'}` 快速失败
   *     （**不静默吞掉、不伪造 structured 结果**）；
   *   - 只许传 {@link SpawnOptions.responseSchema}（内联对象）**或**
   *     {@link SpawnOptions.responseSchemaPath}（文件路径）**之一**：两者同传是调用方 bug，
   *     runtime 同样按能力错配拒收（不许猜调用方想要哪个）。
   */
  readonly responseSchema?: Record<string, unknown>;
  /**
   * 最终结果 JSON Schema 的**文件路径**（@since task_1797456457006_1 · Agent 兼容 P0-3）——
   *   {@link SpawnOptions.responseSchema} 的路径孪生，供「旗标吃文件」的 CLI
   *   （codex = `--output-schema <FILE>`，help 实读；与 review 模式互斥）。
   *
   * 口径：传输层与 adapter **零文件 IO** —— 落盘由调用方负责（把 schema 写到
   *   它自己管得住的临时区，再把路径带下来）；adapter 只把路径原样拼进 argv。
   */
  readonly responseSchemaPath?: string;
  /**
   * 本轮写进子进程 **stdin** 的载荷（@since task_1797539918077_27 · P1-4）——
   *   「prompt 不走 argv，改走 stdin」这条能力线的**唯一载体**。
   *
   * 口径：
   *   - 缺省 / 不传 = **不启用** ⇒ 工厂按缺省形态开 stdin（ignore），既有行为逐字不变；
   *   - 传了 ⇒ 工厂开 stdin 管道，把载荷**完整写进去再 end**（CLI 读到 EOF 才算收齐）；
   *   - 载荷**原样**送达（不转义、不进环境变量、不经 shell —— 与 argv 直拼同一防线）。
   *
   * who 填：runtime（依据 adapter 的 {@link CliAdapter.stdinPayloadSource} 声明）——
   *   调用方不必自己拼（注册行是唯一 spec 来源，调用方不该另造一份配置副本）。
   */
  readonly stdinPayload?: string;
}

/**
 * 挂载任务的工作区段（@since task_1797277180972_7）——
 *   worktree 绝对路径 + 分支 + **派单基点提交**。
 *
 * why 是**结构**而不是两个散字段：路径与基点必须**同源**（都出自同一份租约）——
 *   配错的「路径 A + 基点 B」会让看门狗拿别处的基点比 A 的 HEAD ⇒ 误判活性。
 *   合成一段传递 ⇒ 配不错。
 */
export interface TaskWorkspaceSegment {
  /** 任务 worktree 的绝对路径。 */
  readonly path: string;
  /** worktree 当前分支。 */
  readonly branch: string;
  /** 派单基点提交（worktree 建出时的 HEAD）。 */
  readonly baseCommit: string;
}

// ============================================================================
// 空闲看门狗的取证回执（@since task_1797232279463_33）
// ============================================================================

/**
 * 空闲看门狗到点时的一次**取证快照**（@since task_1797232279463_33）。
 *
 * 字段口径：
 *   - `pid`：被看的主进程 pid（拉起即失败 / 桩句柄没带 ⇒ undefined）；
 *   - `silenceMs`：距最近一次输出活动的静默时长（ms）—— **看门狗的计时基准**；
 *   - `rootAlive`：主进程此刻是否还活着；
 *   - `activeChildren`：主进程名下**活的直接子进程**数（沙箱形态下 = 真 worker 名下的子代理）；
 *   - `action`：看门狗的裁决 —— `exempt` = 有活子代理 ⇒ 豁免顺延；`kill` = 真静默 ⇒ 判死。
 */
export interface IdleCheckInfo {
  readonly pid: number | undefined;
  readonly silenceMs: number;
  readonly rootAlive: boolean;
  readonly activeChildren: number;
  readonly action: 'exempt' | 'kill';
  /**
   * 探活结论（@since task_1797480027087_12）—— **可选字段**（老消费方零影响）。
   *
   * why 需要它：判死改双条件之后，「为什么没杀」有两类理由（R2 的活子进程 / 探活判活）——
   *   没有这一段，运维在会话面只看到 `exempt`，分不清是哪一类免的。
   */
  readonly liveness?: LivenessReceipt;
  /**
   * **冷启动中**（@since task_1797483518554_3）—— 这一拍不判死是因为**还在挂载**
   * （首 token 还没出来），不是因为「探活判活」。
   *
   * 口径：**可选字段**（老消费方零影响）；只在冷启动宽限窗内为 true。
   * why 需要它：`exempt` 有两类原因（R2 的活子进程 / 探活判活 / 冷启动挂载中）——
   *   没有这一段，运维在会话面分不清「它在挂载」与「它在干活」。
   *
   * ⚠️ 「warming」**只是显示语义**（日志 / 事件字段）—— **不新增任务相位取值**。
   */
  readonly warming?: boolean;
  /**
   * 冷启动宽限窗的**剩余时长**（ms，@since task_1797483518554_3）—— 仅在 `warming` 为 true 时带。
   */
  readonly coldStartRemainingMs?: number;
}

// ============================================================================
// 失败后诊断（@since task_253）
// ============================================================================

/**
 * 失败后诊断的**上下文**（@since task_253）—— 传给 adapter 的可选诊断钩子。
 *
 * why 需要它（真机事实，task_253 事故 2026-12-06 21:02）：
 *   有些 CLI 的失败原因**只**写进自己的会话日志里 —— stdout / stderr 一个字都不露。
 *   kimi 配额耗尽时：stdout 只有一行 `{"role":"meta","type":"system.version",…}`，
 *   stderr 只有两行 `error: failed to run prompt: …` / `See log: …`，
 *   **429 与配额字样一个字都没有** ⇒ 只靠 `parseLine` / `parseStderrLine` 这两个纯解析钩子
 *   永远看不到证据（失败只落 `nonzero_exit` ⇒ 不进熔断 ⇒ 额度没了还继续撞）。
 *
 * 口径：这是**诊断**上下文，不是「又一份 spawn 入参」——
 *   `cwd` 是子进程**实际**拿到的工作目录（已解析成绝对路径形态），
 *   `spawnOptions` 是 prepare **之后**那份生效的入参（诊断方据此知道「这次跑的是哪条命令」）。
 */
export interface CliFailureContext {
  /** 进程退出码（走到诊断时一定是非 0）。 */
  readonly exitCode: number;
  /** stderr 尾巴（已按 MAX_STDERR_TAIL 截断、压成一行）。 */
  readonly stderrTail: string;
  /** 子进程实际拿到的工作目录（undefined = 继承了本进程 cwd）。 */
  readonly cwd: string | undefined;
  /** 生效后的 spawn 参数（prepare 之后）。 */
  readonly spawnOptions: SpawnOptions;
  /** 拉起子进程前一刻的时间戳（ms，Date.now()）。 */
  readonly startedAt: number;
}

// ============================================================================
// 重试通知诊断（@since mission_1796622577507_9）
// ============================================================================

/**
 * 重试通知诊断的**上下文**（@since mission_1796622577507_9）—— 传给 adapter 可选钩子 `diagnoseRetry`。
 *
 * why 需要它（真机事实，2026-12-07 13:39–13:42 事故 task_1796621977875_10）：
 *   Claude Code 的 stdout `system/api_retry` 重试通知只带 `error_status:429` + `error:"rate_limit"`，
 *   **配额文案只在它自己的会话转写里** ⇒ 诊断方要知道「子进程实际在哪儿跑」（定位项目目录）、
 *   「这次跑的是哪条命令 / 什么环境」（`CLAUDE_CONFIG_DIR`）与「这一轮何时开始」（不冒领上一轮的旧失败）。
 *
 * 口径：与 {@link CliFailureContext} 同一形态的**诊断**上下文，不是「又一份 spawn 入参」——
 *   `cwd` 是子进程**实际**拿到的工作目录，`spawnOptions` 是 prepare **之后**那份生效的入参。
 */
export interface CliRetryContext {
  /** 子进程实际工作目录（undefined = 继承了本进程 cwd）。 */
  readonly cwd: string | undefined;
  /** prepare 之后生效的入参。 */
  readonly spawnOptions: SpawnOptions;
  /** 拉起子进程前一刻的时间戳（ms，Date.now()）。 */
  readonly startedAt: number;
}

// ============================================================================
// 子进程端口（注入点）
// ============================================================================

/**
 * 子进程退出的**细节**（@since task_1797237493981_51）—— 退出码 + **信号名**。
 *
 * why 需要它：既有句柄只交退出码（`exit: Promise<number>`）—— 信号死亡被折成
 *   `128 + signum`（143 = SIGTERM）⇒ **信号名在端口边界就丢了**，
 *   死因信封只能写「exit=143」，事后完全查不出「谁杀的、是不是被杀」。
 *   本单把 exit 事件的原始 (code, signal) 带回来，死因取证才有信号名可用。
 */
export interface CliExitDetail {
  /** 退出码（被信号杀死时为 null）。 */
  readonly code: number | null;
  /** 杀死它的信号名（正常退出时为 null）。 */
  readonly signal: NodeJS.Signals | null;
}

/**
 * 一次子进程运行的句柄。
 * why 抽象成「行」而不是「字节流」：各 adapter 关心的是**逐行**的 JSONL / 文本，
 *   在这里切行一次，各家就不用各写一遍切行（含半行缓冲的处理）。
 */
export interface CliProcessHandle {
  /** stdout 逐行（已切好行，行尾不带换行符）。 */
  readonly stdout: AsyncIterable<string>;
  /** stderr 逐行。 */
  readonly stderr: AsyncIterable<string>;
  /** 主进程退出码（在进程 exit 时 settle，不等待后代继承的 stdio 关闭）。 */
  readonly exit: Promise<number>;
  /**
   * 主进程退出的**细节**（@since task_1797237493981_51）：退出码 + **信号名**。
   *
   * why 可选：拿它是**增强**不是**依赖** —— 假工厂 / 拉起即失败的句柄没有它 ⇒ undefined，
   *   死亡取证回落到「按退出码 128+N 反查信号名」（POSIX 惯例），查不到就写 unknown（**不编造**）。
   */
  readonly exitDetail?: Promise<CliExitDetail>;
  /**
   * 本轮 CLI **主进程**的 pid（@since task_1797063003098_3）。
   *
   * why 可选而不必选：拿 pid 是**增强**不是**依赖** —— 真实工厂（node-process.ts）从
   *   `child.pid` 带上它；假工厂 / 拉起即失败的路径没有 pid ⇒ `undefined`。
   *   缺它时空闲看门狗的「子进程活跃豁免」自动退化为「只看 stdout」——
   *   行为与本单之前逐字一致（**绝不让增强把既有路径弄坏**）。
   * 用途只有一条：空闲到点时向**进程树快照口**报名「看这棵树的根在哪」——
   *   见 {@link ChildProcessActivityProbe}。
   */
  readonly pid?: number;
  /**
   * 终止**整个进程树**（子进程自己拉的孙进程也要死）。
   * why 必须杀树：claude / codex / kimi 都会再拉自己的子进程（bash / 工具），
   *   只 kill 直接子进程会留下孤儿进程继续跑（perf 硬约束：资源必须可回收）。
   */
  killTree(signal?: NodeJS.Signals): void;
  /**
   * **收割整棵进程树并确认零残留**（@since task_1797427668153_26）。
   *
   * why 需要它（真机证据：G2 canary task_1797417852282_1 —— 判死后 `sleep 600`
   *   残留 pid 2620262，只能靠父会话手工 kill）：`kill(-pgid)` 只打得到**同一个**
   *   进程组；派单走 bwrap + 独立 PID namespace 时，命名空间里的 worker 自成组 ⇒
   *   组信号打不到它的后代。本口按 /proc 的 ppid 树**逐个点名**收割，并轮询确认。
   *
   * why 可选：拿它是**增强**不是**依赖** —— 假工厂 / 拉起即失败的句柄没有它 ⇒
   *   收割缺席时结算口径与改动前逐字一致。
   *
   * 调用契约（**顺序有讲究**）：必须在**任何 kill 之前**调用 —— 根进程一死，
   *   它的子孙会被 init 收养（ppid 变 1），名单就抓不到了。
   */
  reapTree?(): Promise<ReapReport>;
}

/** 子进程工厂：真实实现走 child_process，单测注入假工厂。 */
export type ProcessFactory = (
  command: string,
  args: readonly string[],
  options: {
    readonly cwd?: string;
    readonly env?: Readonly<Record<string, string>>;
    readonly executionEnvironment?: TaskExecutionEnvironment;
    /**
     * 只读收口策略（@since task_1797095522556_21）：可写洞清单。
     *   给了 ⇒ 工厂把子进程关进**只读根**（根只读 + 白名单开洞）；
     *   不给 ⇒ 行为与本单之前逐字一致。
     */
    readonly sandbox?: SandboxPolicy;
    /**
     * stdin 载荷（@since task_1797539918077_27 · P1-4）——
     *   给了 ⇒ 工厂开 stdin 管道并把载荷**完整写进去再 end**（读到 EOF 才算收齐）；
     *   不给 ⇒ 键缺席（stdin 保持 ignore，既有行为逐字不变）。
     *
     * why 由 runtime 统一转交而不是让调用方各写各的：注册行是唯一 spec 来源，
     *   谁该走 stdin 是**注册行的事实**，不该在每个调用点重述一遍（重述必然漂）。
     */
    readonly stdinPayload?: string;
  }
) => CliProcessHandle;

// ============================================================================
// 子进程活跃探测口（注入点 —— @since task_1797063003098_3）
// ============================================================================

/**
 * 一次进程树快照：**指定进程还活着吗** + 它名下有没有**活的直接子进程**。
 *
 * why 分开两个字段（task_1797063003098_3）：
 *   - `rootAlive` 回答「这条 CLI 主进程还在吗」—— 快照过期时（进程刚退出）它是 false，
 *     豁免**立即失效**，绝不给一条已经死掉的进程续命；
 *   - `activeChildren` 回答「它名下还有没有干活的直接子进程」—— 这才是「委派后静默等待」
 *     与「挂死」的分界线（runtimes 里子代理 CLI 进程就是主进程的直接子进程）。
 */
export interface ProcessTreeSnapshot {
  /** 探测目标的主进程此刻是否仍活着（false = 已退出 / 快照过期）。 */
  readonly rootAlive: boolean;
  /**
   * 活着的**直接子进程**个数（排除僵尸与已收割的）。
   * 大于 0 = 主进程还有正在干活的子进程（如子代理 CLI）⇒ 静默不算真静默。
   */
  readonly activeChildren: number;
  /**
   * **产出型**子进程个数（@since task_1797427668153_26 · 活性分级）。
   *
   * 与 `activeChildren` 的差别：挂起型子进程（`sleep` / `wait` / `pause` 一类，
   *   或零 CPU 时间的纯延时进程）**不算活性证据** —— 它们只是「主进程还醒着而已」，
   *   不代表「有人在干活」。本字段 = 扣掉挂起型之后的活跃子进程数，
   *   **空闲看门狗的豁免判据用它**。
   *
   * why 可选（而不是必填）：分级是**增强** —— 拿不到分级信息的老探测口 / 老夹具
   *   交 `undefined` ⇒ 看门狗沿用既有口径（`activeChildren`），既有守卫逐字不变。
   * 生产探测口（proc-activity.ts）恒产出本字段。
   */
  readonly productiveChildren?: number;
  /**
   * **挂起型**子进程个数（@since task_1797427668153_26 · 活性分级）。
   * 仅作留证 / 运维可见（「为什么这次没豁免」），不参与裁决。
   */
  readonly suspendedChildren?: number;
  /**
   * **正在烧 CPU** 的后代进程个数（@since task_1797678972802_5）。
   *
   * 与前两个字段的差别：那两个只数**直接**子进程；本字段数 worker 子树里
   * **任意深度**、且**两拍 CPU 时间有增长**的进程 ⇒ 「此刻真在干活」。
   *
   * why 需要它（CLI 的真实工作形状是三层）：
   *   `CLI`（claude）→ `bash -c '…'`（Bash 工具的包装壳）→ `node …/tsc`（真在干活的那一层）。
   *   包装壳自己**一个 tick 都不烧**（本机实测 utime=0 / stime=0）⇒ 被分级判成「挂起型」
   *   ⇒ 不算活性证据；而真正在烧 CPU 的那一层**不在直接子进程的考察范围里**
   *   ⇒ 「静默但真在干活」被当成「真静默」（事故 task_1797667133850_3 的近失形态）。
   *
   * 口径（红线不松）：**只加证据，不加窗口** ——
   *   挂起型进程不烧 CPU ⇒ 增量恒 0 ⇒ 真静默照旧判死；
   *   空闲看门狗的豁免封顶（连豁次数 / 顺延总时长）不动 ⇒ 判死只推迟、不取消。
   *
   * why 可选：老探测口 / 伪 /proc 夹具交 `undefined` ⇒ 沿用既有口径（既有守卫逐字不变）。
   */
  readonly busyDescendants?: number;
}

/**
 * 活性探测的**上下文**（@since task_1797427668153_26）——
 *   探测口据此把「零 CPU 时间的纯延时进程」判出来（判据需要「这进程已经静置多久」）。
 * 可选 ⇒ 拿不到上下文时探测口只按「可执行名 / cmdline 词表」分级。
 */
export interface ActivityProbeContext {
  /**
   * 当前空闲窗口（ms）—— 零 CPU 时间的子进程「已静置 ≥ 一个空闲窗口」才判为纯延时。
   */
  readonly idleWindowMs?: number;
}

/**
 * 子进程活跃探测口：对「以 {@link CliProcessHandle.pid} 为根的进程树」拍一次快照。
 *
 * why 是本单的**唯一豁免依据口**：空闲看门狗到点时先问这里一次 ——
 *   `rootAlive && activeChildren > 0` 才顺延，其余一律照杀（**真静默必须按时杀**，这是门禁）。
 * 端口化（而不是在 runtime 里直接读 `/proc`）与 cwd 供给口同一理由：
 *   「怎么数进程」是**供给问题**，runtime 只做裁决 —— 单测注入假快照，不用真起进程树。
 *
 * 缺省实现 = {@link defaultChildProcessActivityProbe}（恒「无子进程」）⇒
 *   不装这个依赖时空闲判定与之前逐字一致 —— **增强缺席不改变任何既有行为**。
 * 生产实现见 {@link ./proc-activity.ts}（Linux 本机部署，读 `/proc`，不引第三方包）。
 */
export type ChildProcessActivityProbe = (
  pid: number,
  context?: ActivityProbeContext
) => ProcessTreeSnapshot | null;

/**
 * 缺省子进程活跃探测实现：恒交回「无子进程」的快照（= 不豁免）。
 * why 单独导出而不是「没传就不调」：让「缺省行为」有**唯一一份真相**，可被单测钉住
 *   （与 {@link defaultCwdProvider} 同款纪律）—— 没有探测口时，静默就是真静默。
 */
export const defaultChildProcessActivityProbe: ChildProcessActivityProbe = (): ProcessTreeSnapshot => ({
  rootAlive: false,
  activeChildren: 0,
});

// ============================================================================
// 工作区 git 提交活性探测口（@since task_1797277180972_7）
// ============================================================================

/**
 * 工作区 git 的一次**活性事实**（@since task_1797277180972_7）。
 *
 * 字段口径：
 *   - workspacePath：被读的那个 worktree（绝对路径）；
 *   - head：此刻的 HEAD 提交（git rev-parse HEAD 的输出）；
 *   - baseline：派单基点提交（建 worktree 时的那一个）；
 *   - hasNewCommit：head 与 baseline **不是同一个提交** ⇒ 静默期里 worker 交付过成果。
 */
export interface WorkspaceGitActivity {
  readonly workspacePath: string;
  readonly head: string;
  readonly baseline: string;
  readonly hasNewCommit: boolean;
}

/**
 * 工作区 git 运行口的一次结果（status = null ⇒ 没跑成 / 被杀 / git 不可用）。
 * 形状与 gateway 侧 WipGitRunner 同族（真实现用 spawnSync）。
 */
export interface WorkspaceGitRunResult {
  readonly status: number | null;
  readonly stdout: string;
}

/**
 * 工作区 git 提交活性探测口（@since task_1797277180972_7）：
 *   给定工作区路径与派单基点，回答「HEAD 是不是已经不是基点了」。
 *
 * 口径（**只报事实，不改裁决**）：
 *   - 探测不了（非仓库 / git 缺失 / 超时 / 目录不存在）⇒ **null**（= 没有活性证据）；
 *   - hasNewCommit = true ⇒ worker 在静默期里**提交过东西** ⇒ 它在干活。
 *
 * 缺省实现 = {@link defaultWorkspaceGitActivityProbe}（恒 null）⇒
 *   不装这个依赖时看门狗**照旧判死**（增强缺席 = 零行为变更，门禁绝不放宽）。
 * 生产实现见 {@link ./workspace-git-activity.ts}（只读 rev-parse，不写工作区）。
 */
export type WorkspaceGitActivityProbe = (input: {
  readonly workspacePath: string;
  readonly baseline: string;
}) => WorkspaceGitActivity | null;

/**
 * 缺省工作区 git 活性探测实现：恒交回 null（= 探测不到 = 没有活性证据）。
 * why 单独导出：让「缺省行为」有**唯一一份真相**（与 {@link defaultChildProcessActivityProbe} 同款纪律）。
 */
export const defaultWorkspaceGitActivityProbe: WorkspaceGitActivityProbe = () => null;

// ============================================================================
// 交付成形探针（注入点 —— @since task_1797817991848_18 · mission_1797817978810_17）
// ============================================================================

/**
 * **交付成形事实**（@since task_1797817991848_18）—— 只报事实，不做裁决。
 *
 * 口径取 runtime 现状（与空闲看门狗的 git 提交活性同一判据）：
 *   挂载任务工作区的 HEAD 相对**派单基点**（`workspace.baseCommit`）有前移
 *   ⇒ worker 已提交过交付（交付 commit 成形）。
 * 报告落盘**不做独立判定**：交付 commit 由收尾的 WIP 快照自动把报告一并裹进去
 *   （本通道的收尾契约），commit 前移已覆盖「报告落盘」这一半。
 *
 * 三态与缺省（同 {@link WorkspaceGitActivityProbe} 的纪律）：
 *   - `true` / `false`：拿到了事实；
 *   - `null`：判不了（无挂载工作区 / 基点缺失 / 探测失败）⇒ 裁决按「未成形」处理
 *     （fail closed：优雅收尾是放宽面，探针坏了绝不把击杀语义放跑）。
 *
 * 缺省实现 = 恒 null（= 判不了）⇒ 不注入时预算击杀语义与今日逐字一致。
 */
export type DeliveryFormProbe = (input: {
  readonly workspacePath: string;
  readonly baseline: string;
}) => Promise<boolean | null>;

/** 缺省交付成形探针：恒 null（= 判不了 ⇒ 按未成形 ⇒ 击杀语义照旧）。 */
export const defaultDeliveryFormProbe: DeliveryFormProbe = async () => null;

// ============================================================================
// 看门狗探活口（注入点 —— @since task_1797480027087_12 · mission_1797470197963_122）
// ============================================================================

/**
 * **探活**的一级判定（@since task_1797480027087_12）—— 「这个会话此刻还活着吗」。
 *
 * 口径是**三态**（不是二态）：`alive` = 这一级拿到了活性证据；`dead` = 这一级查到了
 *   「没有活性」；`unknown` = 这一级**判不了**（探不到 / 读不动 / 布局不认识）。
 * why 三态：二态会把「探不到」谎报成「死了」—— 探活是判死的**旁证**，
 *   谎报会直接放宽门禁（真挂死被当成「活着」就永远不杀）。
 *
 * 判死口径（**fail closed**）：只有 `alive` 才算「探活成功」。
 *   其余（`dead` / `unknown`）一律算探活失败 ⇒ 静默且探活失败 ⇒ 判死。
 */
export type LivenessVerdict = 'alive' | 'dead' | 'unknown';

/**
 * 探活的**级别**（三级，互不替代 —— @since task_1797480027087_12）。
 *
 * ① 进程树存活检查：复用看门狗 R2 的活性分级快照（proc-activity.ts）；
 * ② 会话事件流最近事件时间：CLI 自己写的会话事件流（转写 / 会话状态）；
 * ③ CLI 状态查询：CLI 进程自身状态（可选 —— 没有状态源的通道降级为 unknown）。
 */
export type LivenessTierId =
  | 'process-tree'
  | 'session-event'
  | 'cli-status';

/** 一级探活的结果。 */
export interface LivenessTierResult {
  /** 级别。 */
  readonly tier: LivenessTierId;
  /** 本级判定。 */
  readonly verdict: LivenessVerdict;
  /** 一行人话（留证：为什么判活 / 为什么判死 / 为什么判不了）。 */
  readonly detail: string;
}

/** 三级探活的**汇总**（@since task_1797480027087_12）。 */
export interface LivenessAssessment {
  /**
   * 汇总判定：任一级判活 ⇒ 活（探活成功）；否则任一级判死 ⇒ 死；
   *   全都判不了 ⇒ unknown（**仍然算探活失败** —— fail closed）。
   */
  readonly verdict: LivenessVerdict;
  /** 逐级结果（留证）。 */
  readonly tiers: readonly LivenessTierResult[];
  /** 判它「活」的那一级（null = 没有一级判活）。 */
  readonly aliveBy: LivenessTierId | null;
}

/**
 * 探活结论的**留证段**（@since task_1797480027087_12）—— 挂进空闲看门狗的回执里，
 * 让「为什么没杀」在会话面可见（与 onIdleCheck 的既有动机同款）。
 */
export interface LivenessReceipt {
  readonly verdict: LivenessVerdict;
  readonly aliveBy: LivenessTierId | null;
  readonly tiers: readonly LivenessTierResult[];
}

// ============================================================================
// 会话事件流探活口（②级 —— @since task_1797480027087_12）
// ============================================================================

/** 会话事件流探活的**入参**。 */
export interface SessionEventLivenessQuery {
  /** CLI 通道（claude-code / kimi / …）—— 决定用哪个会话事件流读口。 */
  readonly kind: string;
  /** 子进程实际工作目录（绝对路径）；undefined ⇒ 定位不了流文件。 */
  readonly cwd: string | undefined;
  /** CLI 会话 id（从会话事件里学到的那一个）；null = 还没学到。 */
  readonly sessionId: string | null;
  /**
   * 本轮**拉起时**用的会话 id（@since task_1797507367720_33）。
   *
   * why 与 `sessionId` 分开：`sessionId` 会被 CLI **回报**的会话标识改写（各家命名空间不同：
   *   uuid / sessionKey 都可能），而 openclaw 的读口要按**本任务独占**的显式会话 uuid 查
   *   （回报值可能是 agent 的主会话 ⇒ 拿它查会串味）。没有独占会话 id ⇒ 这一级不查
   *   （unknown，fail closed）。
   */
  readonly launchSessionId?: string | null;
  /** 本轮拉起时刻（epoch ms）—— 更早的事件不算本轮的活性证据。 */
  readonly sinceMs: number;
  /** 「活」的时效上限（ms）：最近事件距今超过它就不算活。 */
  readonly freshnessWindowMs: number;
  /** 当前时刻（epoch ms）。 */
  readonly nowMs: number;
}

/**
 * 会话事件流的一次**活性事实**（@since task_1797480027087_12）。
 *
 * 口径：`lastEventAtMs` = **最近一条事件的时间**（epoch ms）；
 *   null = 流里没有可用时间戳（不编造）。
 */
export interface SessionEventLiveness {
  readonly lastEventAtMs: number | null;
  /** 事实来源（留证用，如 `claude-transcript:/path/x.jsonl`）。 */
  readonly source: string;
}

/**
 * 会话事件流探活口：回答「这个会话最近还有事件吗」（②级探活）。
 *
 * 缺省实现 = {@link defaultSessionEventLivenessProbe}（恒 null = 探不到）⇒
 *   不装这个依赖时**判死口径逐字不变**（增强缺席 = 零行为变更）。
 */
export type SessionEventLivenessProbe = (
  query: SessionEventLivenessQuery
) => SessionEventLiveness | null;

/** 缺省会话事件流探活实现：恒 null（探不到 = 没有活性证据）。 */
export const defaultSessionEventLivenessProbe: SessionEventLivenessProbe = () => null;

// ============================================================================
// CLI 状态查询口（③级 —— @since task_1797480027087_12）
// ============================================================================

/** CLI 状态查询的**入参**。 */
export interface CliStatusLivenessQuery {
  /** 被查的 CLI 主进程 pid；undefined ⇒ 查不了（降级）。 */
  readonly pid: number | undefined;
  /** 当前时刻（epoch ms）。 */
  readonly nowMs: number;
}

/**
 * CLI 状态查询的一次**活性事实**（@since task_1797480027087_12）。
 *
 * 口径：进程还在吗（processAlive）+ CPU 时间在长吗（cpuAdvanced）。
 */
export interface CliStatusLiveness {
  /** CLI 进程此刻是否还在（false = 进程没了）。 */
  readonly processAlive: boolean;
  /** CPU 时间是否在长（两次探测之间有增量 ⇒ 它真在干活）。 */
  readonly cpuAdvanced: boolean;
  /** 事实来源（留证用）。 */
  readonly source: string;
}

/**
 * CLI 状态查询口（③级探活；**可选** —— 没有状态源的通道降级为 unknown）。
 *
 * 缺省实现 = {@link defaultCliStatusLivenessProbe}（恒 null）。
 */
export type CliStatusLivenessProbe = (query: CliStatusLivenessQuery) => CliStatusLiveness | null;

/** 缺省 CLI 状态查询实现：恒 null（探不到 = 没有活性证据）。 */
export const defaultCliStatusLivenessProbe: CliStatusLivenessProbe = () => null;

// ============================================================================
// cwd 供给端口（注入点 —— @since v3.44，task_165 / docs/DESIGN-workspace.md §8 M0-01）
// ============================================================================

/**
 * cwd 供给端口：给出**子进程的工作目录**。
 *
 * why 抽成端口：「进程在哪儿跑」是**供给问题**（谁给路径），不是「怎么 spawn」的问题
 *   （后者归 ProcessFactory）⇒ 供给方单独成端口，将来换供给方不必动 spawn 逻辑。
 *
 * 形状对齐 dsh（DESIGN-workspace §8 M0-01 的 A 面）：dsh headless **没有 `--cwd` 选项**，
 *   cwd 只能靠**进程 cwd**（`apps/cli/src/args.ts`）⇒ 本端口返回的就是「进程 cwd 该是什么」。
 *   将来 `ctx.remote.stratix.enterInstance` = 「切 cwdProvider 实现」的薄封装（宿主可见控制面）。
 *
 * 缺省实现（`defaultCwdProvider`）返回 `undefined` ⇒ 子进程继承当前进程 cwd，
 *   与今天**逐字节一致**（本条只铺管道，无行为变更）。
 */
export type CwdProvider = () => string | undefined;

/**
 * 缺省 cwd 供给实现：恒返回 `undefined`（= 继承当前进程 cwd）。
 * why 单独导出而不是「没传就不调」：让「缺省行为」有**唯一一份真相**，可被单测钉住。
 */
export const defaultCwdProvider: CwdProvider = (): string | undefined => undefined;

// ============================================================================
// Adapter 契约（纯函数，无 IO）
// ============================================================================

// ============================================================================
// 终止后收掉远端执行体（注入点 —— @since task_1796765158931_4）
// ============================================================================

/**
 * 终止后「收掉**远端执行体**」的证据（@since task_1796765158931_4）。
 *
 * why 需要：有的 CLI 本地进程只是**网关的客户端**（openclaw：`openclaw agent` 把活交给 gateway 侧的
 *   agent run）—— 取消 / 超时时传输层 `killTree` 杀掉的只是这个客户端，网关侧的 run 会继续跑、
 *   继续往任务 worktree 写文件、提交。所以终止之后必须**显式**去中止它，并且把结果**如实**说出来。
 *
 * 口径（宁窄勿宽）：`confirmed` 只有在执行体自己回了「已中止」才是 true —— 拉不起命令 / 超时 /
 *   回执看不懂 / 回执说没命中，一律是 false（**不编造**「已停下」）。
 */
export interface RemoteStopEvidence {
  /** 远端执行体是否被**明确确认**已中止（只有回执明说才算 true）。 */
  readonly confirmed: boolean;
  /** 人话说明：已确认 = 中止了什么；未确认 = 为什么没能确认。 */
  readonly detail: string;
}

/**
 * adapter **成对提供**的中止钩子（见 {@link CliAdapter.buildStopArgs} / {@link CliAdapter.parseStopOutput}）。
 * 单独成类型：运行时与单测都用它，不必各自再写一遍「两个都在才算」的判断。
 */
export interface RemoteStopHooks {
  /** 拼一条「中止远端执行体」的命令行。 */
  readonly buildStopArgs: (sessionId: string) => readonly string[];
  /** 把中止命令的输出翻成证据。 */
  readonly parseStopOutput: (
    stdout: string,
    stderr: string,
    exitCode: number | null
  ) => RemoteStopEvidence;
}

/**
 * 取 adapter 的中止钩子（@since task_1796765158931_4）—— **两个钩子都在**才算提供，否则 null。
 *
 * why 要求成对：只给了一半（能拼命令却看不懂回执，或反之）时没法得出可信的证据，
 *   按没提供处理 —— 行为与改动之前逐字一致，而不是跑一条谁也解释不了的命令。
 */
export function getRemoteStopHooks(adapter: CliAdapter): RemoteStopHooks | null {
  if (adapter.buildStopArgs === undefined || adapter.parseStopOutput === undefined) return null;
  return { buildStopArgs: adapter.buildStopArgs, parseStopOutput: adapter.parseStopOutput };
}

/**
 * 读 adapter 的最终结果 schema 接线声明（@since task_1797456457006_1 · Agent 兼容 P0-3）——
 *   **纯函数、零 IO**；没声明 ⇒ null（= 未接线）。
 *
 * why 单一来源：runtime 的 {@link CliTransport.spawn} 门禁与能力注册表（capability-registry）
 *   都要从**同一个**声明位反推 schema 是否真的接线 —— 各处各写一份「谁支持 schema」的
 *   白名单必然漂移（先例：MODEL_FLAG_KINDS 的注释口径）。字段存在即声明，本函数就是唯一定读点。
 */
export function adapterResponseSchemaSupport(
  adapter: Pick<CliAdapter, 'responseSchemaSupport'>
): { readonly flag: string; readonly form: 'inline-schema' | 'file-path' } | null {
  return adapter.responseSchemaSupport ?? null;
}

/** adapter 产出的 stdout 形态。 */
export type CliOutputMode =
  /** 逐行 JSON（JSONL）—— claude / codex / opencode。 */
  | 'jsonl'
  /** 整段 JSON（一个文档，可能跨多行）—— openclaw（`--json` 输出是 pretty-print 的）。 */
  | 'json'
  /** 纯文本 —— kimi（非交互模式只吐文本，结构化弱）。 */
  | 'text';

/**
 * CLI 入口的**解析方式**（@since task_1798133227938_40）—— 「这一轮 CLI 是怎么被找到并拉起来的」。
 *
 *   - `shim`：走 PATH 上的启动器（mise lazy shim / npm `.bin` 包装脚本）
 *     ⇒ **它按自己的口径挑运行时**（mise shim 按 cwd 的 `.mise.toml` 自解析 node
 *     ⇒ 任务 worktree 钉版 node 会把调用方垫进 PATH 的候选**架空**）；
 *   - `direct`：**绕开启动器**，用一颗**绝对路径**的可执行文件直接跑
 *     ⇒ cwd 钉版 node 架空不到它（不经 PATH 解析）。
 *
 * why 是公共词表而不是 dsh 私货：spawn_trace 留痕问的是「这一轮走的是哪条腿」，
 *   哪家都可能踩（不止 dsh）⇒ 词表放公共面，各家 adapter 报自己的口径。
 */
export type CliLaunchMode = 'shim' | 'direct';

/**
 * 一家 CLI 的**纯**适配器：只认「怎么拼参数」与「怎么把一行输出翻译成事件」。
 * why 拆这么纯：拼参数与解析都能对着样例 JSONL 单测，
 *   进程生命周期（spawn / 取消 / 杀树）由 runtime 统一管，各家不重复实现。
 */
export interface CliAdapter {
  /** 种类（与 core 的 AgentKind 同词表）。 */
  readonly kind: CliTransportKind;
  /** 二进制文件名。 */
  readonly binary: string;
  /** stdout 形态。 */
  readonly outputMode: CliOutputMode;
  /**
   * 最终结果 schema 的**接线声明**（@since task_1797456457006_1 · Agent 兼容 P0-3）——
   *   本 adapter 会把 {@link SpawnOptions.responseSchema} / {@link SpawnOptions.responseSchemaPath}
   *   映射成哪个 CLI 旗标。
   *
   * 口径（与能力声明注册表同一原则 —— 声明即代码事实，不是愿望）：
   *   - **字段存在 = 已接线**：`buildArgs` 必须真的会在调用方给了 schema 时产出该旗标
   *     （契约测试从代码反推：声明有、argv 无 ⇒ 红）；
   *   - **字段缺席 = 未接线**：调用方给了 schema ⇒ runtime 以能力错配快速失败
   *     （快速失败在 runtime 统一门禁，adapter 自己不用重复判）。
   *
   * why 放 adapter 而不是逐家硬编码白名单：旗标拼写与形态（内联 JSON / 文件路径）是
   *   **每家 CLI 自己的事实**，只有 adapter 文件是单一来源；注册表与 runtime 都从实例反推。
   */
  readonly responseSchemaSupport?: {
    /** CLI 旗标字面量（如 `--json-schema` / `--output-schema`）。 */
    readonly flag: string;
    /** 旗标吃的值形态：内联 JSON 串 / 文件路径。 */
    readonly form: 'inline-schema' | 'file-path';
  };
  /**
   * **stdin 载荷**接线声明（@since task_1797539918077_27 · P1-4）——
   *   本 adapter 的 **prompt 走 stdin**（不进 argv）。
   *
   * 口径（与 {@link CliAdapter.responseSchemaSupport} 同一原则 —— 声明即代码事实）：
   *   - **字段缺席 = 未接线**：prompt 照旧进 argv（既有行为逐字不变）；
   *   - `'prompt'` = 已接线：runtime 把本轮 prompt 作为 {@link SpawnOptions.stdinPayload}
   *     交给进程工厂，由工厂写进子进程 stdin。
   *
   * why 放 adapter 而不是逐家硬编码白名单：哪家的命令行吃 stdin 是**那家 CLI 自己的事实**，
   *   只有 adapter 文件是单一来源（声明与实现不同源必然漂）。
   */
  readonly stdinPayloadSource?: 'prompt';
  /**
   * **看门狗预算**（ms，@since task_1797539918077_27 · P1-4）——
   *   本 adapter 自带的墙钟上限：runtime **复用既有 wall-clock 通道**
   *   （同一套 `terminate('timeout')` → killTree → 收割链），到点按 timeout 收尾。
   *
   * 口径：
   *   - **字段缺席 = 不武装**（既有行为逐字不变：没有外层 timeout 就没有墙钟）；
   *   - 声明了 ⇒ 与调用方外层硬超时**取更严（更小）**的那一个 ——
   *     绝不用 adapter 声明**放大**外层任务超时（挂死的 CLI 不能吊死一轮对话）。
   */
  readonly watchdogTimeoutMs?: number;
  /** 拼参数：prompt + 会话 id → argv。 */
  buildArgs(prompt: string, options?: SpawnOptions): readonly string[];
  /** 翻译一行 stdout → 事件（可空数组：这一行没有值得上送的内容）。 */
  parseLine(line: string): readonly TransportEvent[];
  /**
   * 翻译一行 stderr → 事件（可空数组）。缺省不解析 —— stderr 只进错误尾巴缓冲。
   *
   * why 需要这个钩子（@since v3.31，task_055）：有的 CLI 把**会话 id 只打在 stderr**
   *   （kimi 的收尾提示行 `To resume this session: kimi -r <uuid>`），stdout 全程拿不到。
   *   契约：这里只该产出 session / error 事件 —— stderr 不是对话内容，message 不许从这里出；
   *   事件在进程退出、stdout 排干之后统一上送（时序见 runtime「stderr 收割」），
   *   保证收尾 done 事件带的 sessionId 已经吸收了 stderr 里的id。
   *
   * @since task_260：stderr 里**限流**事件的采纳口径 ——
   *   `error{code:'rate_limited'}` **只在进程非 0 退出的失败语境**被采纳
   *   （取代 nonzero_exit，让配额耗尽能进熔断）；退出码为 0 时绝不采纳
   *   （成功就是成功，不许翻成限流）。其余 error 事件照旧只在 stderr 尾巴里作说明。
   */
  parseStderrLine?(line: string): readonly TransportEvent[];
  /**
   * **失败后诊断**钩子（@since task_253）—— 失败语境下的**可选**补充取证。
   *
   * ============ 什么时候被调用 ============
   *   只在「进程非 0 退出、且**没有**被结构化限流 / 终止原因 / stderr 限流抢先判定」的
   *   失败语境被调用（runtime 在收尾处调用，见 runtime.ts「失败后诊断」）。
   *   - 退出码为 0 ⇒ **永远不会被调用**（成功就是成功，不许翻成失败）；
   *   - stdout 里已有结构化限流 ⇒ 不会被调用（那条已是终局）；
   *   - 取消 / 超时 / idle / 输出预算终止 ⇒ 不会被调用（终止原因已是终局）；
   *   - stderr 里已有 `error{rate_limited}` ⇒ 不会被调用（那条已被采纳）。
   *
   * ============ 返回值怎么被采纳 ============
   *   运行时**只**采纳 `type:'error'` 且 `code:'rate_limited'` 的返回值 ——
   *   采纳后它就是**终局**（取代 `nonzero_exit`，不再补 `nonzero_exit`、不再补 `done`）。
   *   返回 `null` / 其它事件 / 抛错 / 超时 ⇒ **一律回落到**既有的 `nonzero_exit`。
   *
   * ============ IO 边界（为什么单独开这个口子）============
   *   本文件头写明「Adapter 契约（纯函数，无 IO）」—— **纯解析**仍留在 adapter 的纯函数里
   *   （`parseLine` / `parseStderrLine` / `buildArgs` 一律不许碰文件系统）。
   *   但**文件 IO 只允许出现在这个钩子背后**：诊断方去读 CLI 自己的日志 / 状态文件
   *   （例：kimi 的会话日志读口见 cli-transport/kimi-session-log.ts），
   *   读到的内容在这里被翻译成**公共事件词汇表**里的事件。
   *
   * why 值得单开一个口子：把「读日志」塞进 `parseStderrLine` 会让 adapter 不再是纯函数
   *   （单测得先造文件；且每读一行 stdout/stderr 都可能触发一次 IO）——
   *   而失败诊断是**一次性**、**失败时才发生**的事 ⇒ 单独一个钩子最省。
   */
  diagnoseFailure?(context: CliFailureContext): Promise<TransportEvent | null>;
  /**
   * **退出码翻译**钩子（@since B06a）—— 把「进程非 0 退出」翻译成比 `nonzero_exit` 更准确的事件。**纯函数、同步、零 IO**。
   *
   * ============ 为什么需要 ============
   * 有的 CLI 用退出码表达终局原因（`openclaw agent exec`：2 = 超时）。stdout 信封里通常也有同一件事，
   * 但信封可能拿不到（输出坏了 / 被截断）⇒ 退出码是**独立**的第二条证据。
   *
   * ============ 什么时候被调用 ============
   * 只在「进程非 0 退出、且**没有**被结构化限流 / 终止原因 / stderr 限流 / `diagnoseFailure` 抢先判定」的
   * 失败语境被调用（位置见 runtime.ts「失败后诊断」段：诊断之后、`nonzero_exit` 之前）。
   * 退出码为 0 ⇒ **永远不会被调用**（成功就是成功）。
   *
   * ============ 返回值怎么被采纳 ============
   * 运行时**只**采纳 `type:'error'` 的返回值 —— 采纳后它就是终局（**取代** `nonzero_exit`，不补 done）。
   * 返回 `null` / 其它事件 / 抛错 ⇒ **一律回落到**既有的 `nonzero_exit`（**不编造**结论）。
   *
   * @param exitCode 进程退出码（走到这里一定是非 0）。
   * @param stderrTail stderr 尾巴（已按 MAX_STDERR_TAIL 截断、压成一行；可能为空）。
   */
  parseExitCode?(exitCode: number, stderrTail: string): TransportEvent | null;
  /**
   * 这一行 stdout 是不是「上游重试通知」（@since mission_1796622577507_9）—— **纯函数、同步、零 IO**。
   *
   * ============ 何时被调用 ============
   *   只在 **jsonl 模式**、每个**非空** stdout 行进入 `parseLine` **之前**被调用，且**仅当** adapter 同时提供了
   *   {@link CliAdapter.diagnoseRetry}（没有诊断钩子就不必识别）；**每行至多调用一次**。
   *   非 jsonl 模式（text / json 整段收，没有逐行通知）⇒ **不调用**。
   *
   * ============ 返回值怎么被采纳 ============
   *   `true` ⇒ runtime 就这一行调用一次 {@link CliAdapter.diagnoseRetry}；
   *   `false` ⇒ 这一行照旧**只**走 `parseLine`。
   *   **抛错按 false 处理**（runtime 包住并记一行日志）—— 识别失败不许让整轮对话失败。
   *
   * ============ IO 边界 ============
   *   零 IO：只许看这一行文本本身（快路径 + JSON 解析）；读文件只许出现在 `diagnoseRetry` 背后。
   */
  isRetryNotice?(line: string): boolean;
  /**
   * **重试通知的补充取证**（@since mission_1796622577507_9）—— 与 `diagnoseFailure` 并列的**文件 IO 口**。
   *
   * ============ 何时被调用 ============
   *   只对 {@link CliAdapter.isRetryNotice} 判真的 stdout 行、**每行至多调用一次**，
   *   在该行进入 `parseLine` **之前**；等待**有界**（与 `diagnoseFailure` 同一个上界，默认 2s）。
   *
   * ============ 返回值怎么被采纳 ============
   *   运行时**只**采纳 `type:'error'` 且 `code:'rate_limited'` 且 `rateLimitKind:'quota_exhausted'` 的返回值 ——
   *   采纳后它就是**终局**（runtime 立刻杀树，**取代** `parseLine` 对这一行的结果；不再补 done / 不再补 error）。
   *   返回 `null` / 其它事件 / `transient` / 抛错 / 超时 ⇒ **什么都不做**：该行照旧交给 `parseLine`
   *   （行为逐字不变 —— 本可自愈的重试不许被误杀，见 task_278）。
   *
   * ============ IO 边界（为什么单独开这个口子）============
   *   与 `diagnoseFailure` 同一口径：纯解析留在 `parseLine` / `isRetryNotice`；
   *   **文件 IO 只允许出现在这个钩子背后**（例：Claude Code 会话转写的读口见
   *   cli-transport/claude-transcript.ts），读到的内容在这里被翻译成**公共事件词汇表**里的事件。
   *   why 值得单开一个口子：配额文案不在 stdout 上（只有 `error:"rate_limit"`），
   *   不去转写里取证就只能判成 transient（熔断只冷却 60 秒 ⇒ 额度没了还继续撞）。
   */
  diagnoseRetry?(line: string, context: CliRetryContext): Promise<TransportEvent | null>;
  /**
   * spawn 前的一次性准备（如 opencode 探测 serve 端口，决定要不要 --attach；
   * openclaw 首发生成 uuid 会话 id —— task_055）。
   * 缺省 = 不做准备工作。
   */
  prepare?(options: SpawnOptions): Promise<SpawnOptions>;
  /**
   * **spawn 留痕的补充事实**（@since task_1798078110915_12）—— 本 adapter 本轮解析出的
   * **运行时事实**（目前只有 dsh 的 `nodeBin`：这一轮的 dsh 会用哪颗 node）。
   *
   * why 需要它：spawn_trace 那一行（R3 留痕，见 runtime.ts 的 formatSpawnTrace）
   *   记的是 argv / 退出码 / 存活 / cwd —— 但「这轮 dsh 实际会用哪颗 node 运行时」
   *   **不在 argv 里**（argv 一个字节都不动）⇒ 线上「exit 0 + 秒死 + 零事件」那一档
   *   复盘时，缺这一项就答不出「是不是 node 版本不对」。
   *
   * 口径：
   *   - **键缺席** = 没有补充事实 ⇒ spawn_trace 那行**逐字不变**（其它各家零回退）；
   *   - 返回值里的 `nodeBin` = node 的 **bin 目录**（不是可执行文件全路径 —— 留痕要短）；
   *   - `launchMode`（@since task_1798133227938_40）= 这一轮 CLI 是怎么被找到并拉起来的
   *     （`shim` / `direct`）—— 事故复盘当场可查「走的是哪条腿」；
   *   - `nodePath`（@since task_1798133227938_40）= **真正**被 exec 的那颗 node 的绝对路径
   *     （直启形态下它**不是** PATH 上第一颗 ⇒ 只报目录会骗人）；
   *   - **纯函数、零 IO**（只读本轮已解析好的结果）。
   */
  describeSpawn?(): {
    readonly nodeBin?: string;
    readonly launchMode?: CliLaunchMode;
    readonly nodePath?: string;
  };
  /**
   * 终止后**收掉远端执行体**的两个可选钩子之一（@since task_1796765158931_4）—— **纯函数、零 IO**，
   * 与 {@link CliAdapter.parseStopOutput} **成对提供**才生效（只给一半 = 没提供，见 {@link getRemoteStopHooks}）。
   *
   * ============ 为什么需要 ============
   * 有的 CLI 本地进程只是**网关的客户端**（openclaw：`openclaw agent` 把活交给 gateway 侧的 agent run）。
   * 取消 / 超时时传输层 `killTree` 杀掉的只是这个客户端，远端的 run 会继续跑、继续往任务 worktree
   * 写文件、提交。所以终止之后要**显式**再发一条「中止远端执行体」的命令 —— 这条命令怎么拼归 adapter。
   *
   * ============ 何时被调用 ============
   * 只在**终止路径**上（取消 / 超时 / idle / 输出预算）、进程已退出、stderr 已排干之后，
   * 且**本任务有独占的会话 id**（{@link SpawnOptions.sessionId}，prepare 之后生效的那份）时调用；
   * 没有会话 id ⇒ 不调用、也不执行任何命令（没有独占会话就没法安全中止 —— 绝不去中止别人的会话）。
   * 结构化限流那条路径**不调用**（run 已随错误信封结束）。
   *
   * ============ IO 边界 ============
   * 这里只拼 argv；**进程只在 runtime 里起**（经同一个注入的 {@link ProcessFactory}、同一个 binary）。
   *
   * @param sessionId 本任务独占的远端会话 id（`--session-id` 那个值，原样）。
   */
  buildStopArgs?(sessionId: string): readonly string[];
  /**
   * 把「中止远端执行体」命令的输出翻成证据（@since task_1796765158931_4）—— **纯函数、零 IO**，
   * 与 {@link CliAdapter.buildStopArgs} 成对提供才生效。
   *
   * 口径（宁窄勿宽）：`confirmed: true` 只许在执行体自己**明确回了「已中止」**时给出；
   * 看不懂 / 没命中 / 命令没正常结束 ⇒ `confirmed: false`，`detail` 说清为什么（运行时会把它拼进
   * 终局 error 的文案：`⚠ 执行体可能仍在运行：<detail>`）。
   *
   * @param stdout 中止命令的 stdout（运行时已按行拼回一段文本，封顶 16 KiB）。
   * @param stderr 中止命令的 stderr（同样封顶 16 KiB）。
   * @param exitCode 中止命令的退出码；`null` = 没有退出码可报。
   */
  parseStopOutput?(stdout: string, stderr: string, exitCode: number | null): RemoteStopEvidence;
}

// ============================================================================
// Transport（对外唯一入口）
// ============================================================================

export interface CliTransport {
  /** 种类。 */
  readonly kind: CliTransportKind;
  /** 二进制文件名。 */
  readonly binary: string;
  /** 拼参数（转发给 adapter；供上层预演 / 单测断言）。 */
  buildArgs(prompt: string, options?: SpawnOptions): readonly string[];
  /**
   * 跑一轮对话，产出事件流。
   * 约定：
   *   - 调用方经 {@link SpawnOptions.runId} 启用 run 上下文 ⇒ 流首多一条
   *     accepted 受理事件（{@link TransportRunReceipt.status} = 'accepted'，
   *     **受理 ≠ 完成**：done 才是成功 settle，error 才是失败 settle）；
   *   - 正常结束 → 最后一个事件是 done（exitCode=0）；
   *   - 失败 → 产出 error 事件并结束（不再补 done —— 两者的语义不同，别混）；
   *   - 被取消 → 产出 error{code:'aborted'} 并结束。
   */
  spawn(prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent>;
}

// ============================================================================
// 小工具
// ============================================================================

/** stderr 尾巴长度上限：CLI 报错时可能刷几百行日志，进事件流的部分必须有界（perf：数据不许无界）。 */
export const MAX_STDERR_TAIL = 2000;

/** 取 stderr 尾部（并压成一行，避免事件里塞进大段换行文本）。 */
export function stderrTail(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= MAX_STDERR_TAIL) return trimmed;
  return `…${trimmed.slice(trimmed.length - MAX_STDERR_TAIL)}`;
}

/** 从「可能不是对象」的 JSON 里安全取字段（各家 CLI 的字段类型不稳定，解析不许抛异常）。 */
export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** 安全取字符串字段。 */
export function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * 解析一行 JSON，失败返回 null（**不抛异常**）。
 * why 不抛：各家 CLI 会在 stdout 里混进 banner / 警告行，脏一行不该让整轮对话失败。
 */
export function tryParseJson(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
  try {
    return asRecord(JSON.parse(trimmed));
  } catch {
    return null;
  }
}

/**
 * 取数组字段（各家有时给数组、有时给单个对象）。
 * why 需要这个归一：claude 的 content 有时是数组、有时是单个对象；codex 的 item 同理。
 */
export function asArray(value: unknown): readonly unknown[] {
  if (Array.isArray(value)) return value;
  if (value === undefined || value === null) return [];
  return [value];
}
