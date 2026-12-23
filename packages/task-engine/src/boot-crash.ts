/**
 * 文件职责：**启动期崩溃（boot crash）的纯判据 + 常量 + 决策件**
 *   （@since task_1797981097760_21）。
 *
 * what：「启动期」= 该轮 transport 事件流**尚未产出任何输出事件**（message / tool_use /
 *   tool_result / session / done 都没出过）就收到失败收尾；「崩溃」= 进程起来了、自己死了
 *   （runtime 的死因分类 `crash_exit`），不是压根没起来（spawn_failed —— 那是既有
 *   `SPAWN_FAILED_FAILURE_CODE` 的档）。「无信号非限流」= 死因链上没有外部信号证据
 *   （无 sig / sig=0）且非限流死因（quota_death）—— 两者都不算「进程自己崩了」。
 *
 * 输入：transport 失败收尾的最小事实面（错误码词 + 死因链 JSON + 是否出过输出事件）。
 *   ⚠️ 事件形状用**最小结构类型**钉住（error 事件的 code / deathChain / message），**不 import
 *   cli-transport** —— 引擎包是纯函数包（零 IO / 零 app 依赖），事件词汇表是运行侧的镜像契约。
 * 输出：判据（isBootCrashFailure）+ 防风暴决策（decideBootCrashRetry）+ 留痕文案单源
 *   （bootCrashStepText）+ 失败码/前缀常量（本文件定义、result.ts 前缀表消费）。
 *
 * 禁止事项：
 *   1. 不在判据里写时钟 / IO / 随机 —— 纯函数（jest 逐例可钉）；
 *   2. 不动任务状态机相位词表 —— 重试发生在置 failed 之前，failed 下游契约一字不改；
 *   3. 不扩 transport 错误码词表（TaskTransportErrorCode 八码不动）—— 新码走「人话前缀 ⇒ 码」
 *      的 marker 设计（先例：WALL_CLOCK_TIMEOUT，见 result.ts 文件头注）。
 *
 * 判定合同（判据只有一份，消费面一律 import 本文件）：
 *   ① `isBootCrashFailure` = code=nonzero_exit ∧ 首个输出事件前 ∧ deathChain cat=crash_exit
 *      （缺链/解析失败：无信号即仍算——失败在启动期、归因「起来又崩」是更宽的兜底，
 *      但**有限流证据时不算**——限流走既有退避环，不属启动期崩溃）；
 *   ② 防风暴：同任务重试合计 ≤ {@link BOOT_CRASH_MAX_RETRIES}（=2：同车道 1 + 改道 1）；
 *   ③ 耗尽 ⇒ 终态失败原因带 {@link BOOT_CRASH_FAILURE_PREFIX} 前缀 ⇒ `taskFailureCode`
 *      反推出 {@link BOOT_CRASH_FAILURE_CODE}（下游分流照既有前缀表消费，无新管线）。
 */

/** transport 错误码词表里「非 0 退出」的成员（与 cli-transport 的词表镜像一致）。 */
const NONZERO_EXIT_CODE = 'nonzero_exit';

/**
 * 死因链 JSON 里「崩溃」的类别值 —— **字符串字面量必须与 runtime 对齐**：
 *   `src/app/services/cli-transport/runtime.ts` 的 `classifyDeathCategory`（唯一判定点）
 *  把「进程起来了、自己死了」收成 `crash_exit`（⑤其余非零退出）。
 */
const CRASH_EXIT_CATEGORY = 'crash_exit';

/** 死因链 JSON 里「拉起失败」的类别值（进程压根没起来 —— 不是启动期**崩溃**）。 */
const SPAWN_FAILED_CATEGORY = 'spawn_failed';

/** 死因链 JSON 里「限流死」的类别值（额度 429 —— 走既有退避环，不属启动期崩溃）。 */
const QUOTA_DEATH_CATEGORY = 'quota_death';

/**
 * 启动期崩溃重试的**次数上限**（同任务重试合计 ≤ 2）。
 *
 * why 2：任务原文「同车道重试至多 1 + 改道 1」⇒ 合计 2（防风暴：连续 boot crash 说明
 *   是系统性问题，重试不是常规路径）。
 */
export const BOOT_CRASH_MAX_RETRIES = 2;

/** 会话留痕的 step 标签 —— 同车道重试这一拍（task_run 会话面，人话）。 */
export const BOOT_CRASH_RETRY_STEP_LABEL = '启动崩溃重试';

/** 会话留痕的 step 标签 —— 改道下一池空闲角色这一拍（task_run 会话面，人话）。 */
export const BOOT_CRASH_REROUTE_STEP_LABEL = '启动崩溃改道';

/**
 * 启动期崩溃的失败分类码（@since task_1797981097760_21）。
 *
 * what：进程起来了、但在**首个输出事件前**自己死了（非限流、无外部信号）。
 * why 不进 `OPERATIONAL_FAILURE_CODES`（编组不连坐名单）：任务口径是「重试发生在置 failed
 *   **之前**；重试仍 crash 才置 failed」⇒ 连坐语义（运营死因 → 编组回 pending 不连坐）是
 *   **置 failed 之后**的编组处置语义，本单边界「不动任务状态机语义」⇒ 名单一字不改；
 *   与既有 spawn_failed（编组 hold 档）的区分由 `BOOT_CRASH_FAILURE_PREFIX` 前缀判据保证。
 */
export const BOOT_CRASH_FAILURE_CODE = 'boot_crash';

/**
 * {@link BOOT_CRASH_FAILURE_CODE} 的人话前缀（**契约**：首句前缀 ⇒ `taskFailureCode` 反推出码）。
 *
 * why 「CLI 启动崩溃」：与既有「CLI 拉起失败」（spawn_failed：压根没起来）形成人话对照 ——
 *   「拉起失败」说**车道没把进程生出来**，「启动崩溃」说**进程生出来又自己死了**。
 * why 与既有前缀互不为前缀：前缀表按串首匹配（`startsWith(`${label}：`)`），
 *   表内任一前缀都不是另一个的前缀 ⇒ 判定不受表内次序影响（result.ts 文件头注的口径）；
 *   「CLI 启动崩溃」与其余「CLI 拉起失败 / CLI 异常退出 / CLI 报错 / CLI 触发上游限流」
 *   第五个字即分岔（启/拉/异/报/触），互不为前缀。
 */
export const BOOT_CRASH_FAILURE_PREFIX = 'CLI 启动崩溃';

/**
 * 「启动期崩溃」判据的入参（**最小事实面**）。
 *
 * why 字段可缺省：事件没带 deathChain（旧 transport / 简单 fake）、带了解析不动
 *   （链被 200 码点预算截断成非法 JSON）都要有明确结论 —— 判据不因证据不足而抛错。
 */
export interface BootCrashFailureInput {
  /** transport 错误码（只认 `nonzero_exit` —— 非零退出的镜像词成员）。 */
  readonly code?: string;
  /** 死因来源链 JSON（一行，形状见 runtime 的 formatDeathSourceChain；可缺省 = 证据不足）。 */
  readonly deathChain?: string;
  /** 该轮事件流是否已经产出过**输出事件**（message / tool_use / tool_result / session / done）。 */
  readonly producedOutputEvent: boolean;
  /** 失败原因原文（可选；「限流」人话证据的兜底窗口 —— 结构化判据之外的防线）。 */
  readonly message?: string;
}

/** 死因链 JSON 的判据面（只取判据要读的两个键；其余键原样不识）。 */
interface DeathChainFacts {
  readonly cat: string | null;
  /** 信号证据（`sig` 数字 > 0 或非空 `name`）；无 = null。 */
  readonly signal: string | null;
}

/**
 * 解析死因链 JSON 的判据面（cat + 信号）。
 *
 * why 一次解析而不是两遍 JSON.parse：链 ≤ 200 码点，成本无所谓，但一份解析口
 *   是「链上证据怎么读」的唯一出处 —— 后面加判据键只改这一处。
 *
 * @returns 判据面；链缺失 / 解析失败 / 不是对象 ⇒ 全 null（= 结构化证据不可判）。
 */
function parseDeathChainFacts(deathChain: string | undefined): DeathChainFacts {
  if (!deathChain) return { cat: null, signal: null };
  try {
    const parsed: unknown = JSON.parse(deathChain);
    if (typeof parsed !== 'object' || parsed === null) return { cat: null, signal: null };
    const record = parsed as {
      readonly cat?: unknown;
      readonly sig?: unknown;
      readonly name?: unknown;
    };
    const cat = typeof record.cat === 'string' ? record.cat : null;
    const signal =
      typeof record.name === 'string' && record.name !== ''
        ? record.name
        : typeof record.sig === 'number' && record.sig > 0
          ? String(record.sig)
          : null;
    return { cat, signal };
  } catch {
    return { cat: null, signal: null };
  }
}

/**
 * 失败原因人话里的限流证据（结构化判据缺失时的兜底）。
 *
 * why 保守：人话兜底只在失败原因里找「限流 / 429 / rate_limit」——
 *   限流走既有瞬时过载退避环，不是「进程自己崩了」，不能烧 boot 重试预算。
 */
function messageLooksRateLimited(message: string | undefined): boolean {
  if (!message) return false;
  return message.includes('限流') || message.includes('429') || message.includes('rate_limit');
}

/**
 * 该失败是否「启动期崩溃」—— 判据唯一出处（消费面：app 侧重试环 / gateway 包装层）。
 *
 * @returns true = 进程起来了、在首个输出事件前自己死了（非限流、无外部信号证据）。
 */
export function isBootCrashFailure(input: BootCrashFailureInput): boolean {
  // ① 错误码：只认非零退出（错误码词表八码的镜像成员，词表不扩）。
  if (input.code !== NONZERO_EXIT_CODE) return false;
  // ② 启动期：该轮还没产出任何输出事件（第一条 message / tool_use / session 之前）。
  if (input.producedOutputEvent) return false;
  // ③ 限流兜底：失败原因人话带限流证据 ⇒ 不是「进程自己崩了」（走既有退避环）。
  if (messageLooksRateLimited(input.message)) return false;
  // ④ 死因链（结构化判据）：
  //    - 链缺失 / 解析失败 ⇒ 兜底按「起来又崩」算（启动期失败宽兜底；限流已被③挡住）；
  //    - cat=spawn_failed ⇒ 压根没起来 ⇒ 不是崩溃（spawn_failed 既有码的档，不烧 boot 预算）；
  //    - cat=quota_death ⇒ 限流死 ⇒ 不是崩溃（人话兜底可能漏，结构化补挡）；
  //    - cat=crash_exit 且无信号证据 ⇒ 命中；cat 未知值 ⇒ 不命中（证据说不清就不算）。
  const facts = parseDeathChainFacts(input.deathChain);
  if (facts.cat === null) return true;
  if (facts.cat === SPAWN_FAILED_CATEGORY) return false;
  if (facts.cat === QUOTA_DEATH_CATEGORY) return false;
  if (facts.cat !== CRASH_EXIT_CATEGORY) return false;
  return facts.signal === null;
}

/** 重试决策的入参（防风暴纯决策 —— 不碰时钟 / IO）。 */
export interface DecideBootCrashRetryInput {
  /** 这个任务已经做过的启动期崩溃重试次数（同车道 + 改道合计）。 */
  readonly attemptsUsed: 0 | 1 | 2;
  /** 是否已按派单策略序改过道（改道只许一次）。 */
  readonly rerouted: boolean;
  /** 候选空闲角色的有序池（派单策略序）；空 = 无处可改（如实 exhausted）。 */
  readonly candidates: readonly string[];
}

/** 启动期崩溃重试的出路（与既有瞬时过载环的三出路同构：retry / reroute / exhausted）。 */
export type BootCrashRetryDecision =
  | { readonly kind: 'retry' }
  | { readonly kind: 'reroute'; readonly characterId: string }
  | { readonly kind: 'exhausted' };

/**
 * 启动期崩溃重试的**防风暴决策**（纯函数 —— 裁决只有这一份，消费面不许自定口径）。
 *
 * 口径（同任务合计 ≤ {@link BOOT_CRASH_MAX_RETRIES}）：
 *   - attemptsUsed=0 ⇒ 同车道重试（第 1 拍）；
 *   - attemptsUsed=1 且未改道 ⇒ 改道（候选序第一个；候选空 = 无处可改 ⇒ exhausted）；
 *   - attemptsUsed=1 且已改道 ⇒ exhausted（「改道只一次」的硬边界）；
 *   - attemptsUsed≥{@link BOOT_CRASH_MAX_RETRIES} ⇒ exhausted（防风暴上限）。
 */
export function decideBootCrashRetry(input: DecideBootCrashRetryInput): BootCrashRetryDecision {
  if (input.attemptsUsed >= BOOT_CRASH_MAX_RETRIES) return { kind: 'exhausted' };
  if (input.attemptsUsed === 0) return { kind: 'retry' };
  if (input.rerouted) return { kind: 'exhausted' };
  const candidate = input.candidates[0];
  return candidate !== undefined
    ? { kind: 'reroute', characterId: candidate }
    : { kind: 'exhausted' };
}

/** 重试留痕的入参（人话文案单源 —— 消费面拼接时一字不改）。 */
export interface BootCrashStepTextInput {
  /** 这一次是第几次（1 起：1 = 同车道重试、2 = 改道）。 */
  readonly attempt: number;
  /** 崩溃的车道（agent 种类）；改道时另有目标角色 id。 */
  readonly kind: string;
  /** 改道目标角色 id（同车道重试 = undefined）。 */
  readonly rerouteTargetId?: string;
}

/**
 * 重试 / 改道的会话留痕文案（**人话单源**：recorder.step / 服务日志共用这一份）。
 *
 * why 放引擎：留痕 label 与常量都在本文件 ⇒ app 侧接线只是搬运，不另写文案（两处必漂）。
 */
export function bootCrashStepText(input: BootCrashStepTextInput): string {
  if (input.rerouteTargetId !== undefined) {
    return (
      `${BOOT_CRASH_REROUTE_STEP_LABEL}（第 ${input.attempt} 次）：车道 ${input.kind} 启动期崩溃，` +
      `按派单策略序改道角色 ${input.rerouteTargetId}`
    );
  }
  return `${BOOT_CRASH_RETRY_STEP_LABEL}（第 ${input.attempt} 次）：车道 ${input.kind} 启动期崩溃，同车道重拉`;
}
