/**
 * 文件职责：车道（lane）的**预热探针**（@since task_1797483518554_3 · mission_1797470201593_128）。
 *
 * ============ 背景（千问车道）============
 *   本地千问模型闲置 1h 后自动卸载，重新挂载要 30–40s 才出首 token。
 *   此前「连续判死」全是**冷启动被误读为死亡**：挂载期间进程没输出，
 *   看门狗按「输出静默」把它当挂死收尸。
 *   本模块解决**派单侧**那一半：车道闲置超过阈值后，**首单派前**先发一个
 *   1-token ping 把挂载等回来（有界等待），再放正式 spawn。
 *
 * ============ 三条铁则 ============
 *   1. **有界**：ping 的等待有上限（{@link LaneWarmupProfile.pingTimeoutMs}）——
 *      到点就降级，**绝不无限等**；
 *   2. **如实**：成功就是成功，失败/超时都**如实记一行**（不编造「挂载完成」）；
 *   3. **不干预会话**：ping 只发一句 1-token 提示，不写工作区、不碰会话内容。
 *
 * ============ 失败后的处置口径 ============
 *   ping 超时 / 失败 ⇒ **缺省拒派**（任务落 failed，注明车道名与失败原因）——
 *   预热已经报败还继续派 ⇒ 这次派单注定浪费（实证基线 task_1797749894989_3：
 *   预热失败后降级放行继续派单，worker 全程零输出却因子进程存活连续顺延 4 次、
 *   烧满 40 分钟墙钟）。
 *   **降级放行改显式 opt-in**：派单参数 / dispatch-policy 配置**任一层**为 true 才放行
 *   （两层缺省关 ⇒ 拒派生效）。放行时仍如实记一行，挂载等待由**看门狗侧**的宽限窗兜底
 *   （见 runtime.ts 的 coldStartGraceMs）。处置口径的纯函数见本文件末
 *   {@link decideLaneWarmupDisposition}。
 *
 * 禁止事项：
 *   1. 在这里 spawn 真实进程 —— 本模块只经**注入的 transport 口**发起（进程归 runtime.ts）；
 *   2. 无限等待 —— 任何等待都必须有上限；
 *   3. 把 ping 的输出当成任务输出 —— ping 的事件流**只用于判成败**，不落任务面。
 *
 * @since task_1797483518554_3
 * @since task_1797807603173_21（失败处置口径：缺省拒派 + 两层 opt-in 放行）
 */

import type { AgentKind } from '../../../core/types';

import type { SpawnOptions, TransportEvent } from './transport';

// ============================================================================
// 配置面（车道规则的形状）
// ============================================================================

/**
 * **预热档案**（@since task_1797483518554_3）—— 一条车道的预热参数。
 *
 * 口径：
 *   - `idleThresholdMs`：车道闲置**超过**这么久，首单派前才预热（千问 = 1h）；
 *   - `pingTimeoutMs`：ping 的**有界等待上限**（千问 = 40s）；
 *   - `pingPrompt`：ping 提示词（1-token 级，别让它干活）。
 */
export interface LaneWarmupProfile {
  readonly idleThresholdMs: number;
  readonly pingTimeoutMs: number;
  readonly pingPrompt: string;
}

/**
 * **车道规则**（@since task_1797483518554_3）—— 配置化池容量表的一行。
 *
 * 口径（**键缺省不设 = 行为不变**）：
 *   - 表里没有这条车道 ⇒ 该角色不受任何车道约束（不预热、不限并发、不放宽看门狗）；
 *   - 表里有但 `capacity` 缺省 ⇒ 只预热/宽限，不限并发；
 *   - 成员判定三选一命中即算本车道成员：`agentKinds` / `modelKeywords` / `characterIds`。
 *
 * why 用「规则 + 表」而不是散落的 if：**键缺省 = 不设 = 零行为变更**这条纪律要求
 *   「没配就当没有」是一等公民 —— 散落的 if 会让「没配」与「配成 0」分不开。
 */
export interface LaneRule {
  /** 车道键（表里的键；日志与台账都用它）。 */
  readonly lane: string;
  /**
   * **agent 种类过滤**（缺省 = 不按种类筛）。
   *
   * 口径：配了 `modelKeywords` 时它是**过滤器**（模型命中 **且** 种类命中才算成员）；
   *   没配 `modelKeywords` 时它是**独立判据**（只按种类认成员）。
   */
  readonly agentKinds?: readonly AgentKind[];
  /** **模型关键字**（主判据）：角色绑定的模型标识含其一（**大小写不敏感**）即命中。 */
  readonly modelKeywords?: readonly string[];
  /** **显式名单**：角色 id 在册即算本车道成员（缺省 = 不按 id 判）。 */
  readonly characterIds?: readonly string[];
  /** 池容量：同一车道同时在办的任务上限（缺省 = 不限）。 */
  readonly capacity?: number;
  /** 预热档案（缺省 = 不预热）。 */
  readonly warmup?: LaneWarmupProfile;
  /**
   * 冷启动宽限（ms，@since task_1797483518554_3）—— 首 token 还没出来的冷启动窗内，
   * 空闲看门狗**不判死**（挂载中 ≠ 死亡）。缺省 = 不放宽（看门狗口径逐字不变）。
   */
  readonly coldStartGraceMs?: number;
  /**
   * 车道级 **idle 看门狗窗口**（ms，@since task_1797493732943_7 · 车道画像）。
   *
   * why 需要它（六连死实证，reports/weak-model/metrics-2026-12-17.md）：千问 CLI
   *   **缓冲 stdout 到退出才吐** —— 全程没有输出活动拍，靠三级探活豁免；但豁免顺延
   *   预算按窗口 ×2 封顶，180s 窗 ⇒ 最长 540s，而本地 35B 单任务真实耗时 10–30 分钟
   *   ⇒ 预算到顶被误杀（R4 task_1797489265182_7，540s 判死，WIP d2bea292）。
   *   车道画像把窗口放宽到盖住真实耗时（千问 = 360s，与现行人工缓解
   *   `--idle-timeout-ms 360000` 对齐），误杀窗随之整体后移。
   *
   * **配置来源与优先级**（谁赢按这个顺序，逐层回落）：
   *   1. **任务显式值** `task.idleTimeoutMs`（派单面按任务点名，最高优先）；
   *   2. **车道画像** `LaneRule.idleTimeoutMs`（本字段 —— 本车道共享端点的画像口径）；
   *   3. **服务级 deps** `deps.idleTimeoutMs`（整个服务的缺省，当前不设 = 不启用）；
   *   4. **缺省不启用**（spawn 不带 idleTimeoutMs ⇒ 看门狗不武装，现行行为）。
   * 缺省（本字段不设）= 车道层不干预，回落 3/4 —— **键缺省不设 = 行为不变**。
   */
  readonly idleTimeoutMs?: number;
  /**
   * 车道级 **豁免顺延总时长预算**（ms，@since task_1797493732943_7 · 车道画像）。
   *
   * 语义：空闲看门狗的**累计豁免顺延时长**超过这个预算 ⇒ 强制判死（`idle_timeout`）。
   *   命中车道画像的 spawn 走**车道体制**：唯一封顶就是本预算 —— 连豁次数
   *   （`IDLE_EXEMPTION_MAX_CONSECUTIVE`）与静默预算是**缺省体制**的封顶，不在车道体制
   *   内叠加（否则旧帽先到，本预算永远轮不到 —— 六连死正是死在那里：探活判 dead 时
   *   第 3 拍强收先于任何时长预算）。
   *   **红线不松**的三条依据：① 预算到顶**必杀**（判死只推迟不取消，杀的能力从不让渡）；
   *   ② 只有命中车道画像的 spawn 才进车道体制 —— 流式通道键缺省，缺省体制
   *   （连豁上限 + 静默预算 + 探活分级口径）逐字节不变；③ 探活分级判定、双条件判死、
   *   冷启动宽限记账全部逐字不动。
   *
   * why 与 idleTimeoutMs 分开配：窗口决定「一拍静默多久才检查」，预算决定「总共容忍
   *   多久」。缓冲型通道两者都要盖住真实耗时；流式通道不配这两个键，走常量缺省。
   *
   * **配置来源与优先级**：任务面**没有**对应字段（豁免预算是通道画像口径，不是逐单口径）
   *   ⇒ 顺序只有两层 —— 车道画像（本字段）> runtime 常量缺省体制。经
   *   `CliTransportDeps.laneIdleProfileFor` 注入 runtime，spawn 时取一次钉死。
   * 缺省（本字段不设）= 常量缺省体制，**逐字节不变**。
   */
  readonly idleExemptionBudgetMs?: number;
}

/**
 * 角色 → 车道判定（**纯函数**；@since task_1797483518554_3）。
 *
 * 口径（**判据是「与」，不是「或」**）：
 *   ① **显式名单**（`characterIds`）命中 ⇒ 本车道成员；
 *   ② 否则看**模型关键字**（`modelKeywords`）命中 —— 这是主判据（车道 = 一份共享端点，
 *      认的是**模型**不是 CLI）；若该车道还配了 `agentKinds`，则**两者都要命中**
 *      （同一条车道 = 同一种 CLI 形态 + 同一个端点：openclaw 的千问端点与别的 CLI 的
 *      千问端点不是同一份资源）；
 *   ③ 只有 `agentKinds`、没有 `modelKeywords` 的车道 ⇒ 按 agent 种类判。
 *   都不命中 ⇒ null（= 不属任何车道 ⇒ **零行为变更**）。
 *
 * why 判据要「与」：早期版本把 agent 种类当成独立的入选条件，结果
 *   「openclaw + 别的模型」的角色被误判进千问车道 ⇒ 它平白吃了预热与容量约束
 *   （既有守卫 task-service.test.ts 的「openclaw 绑 glm-5.4」用例当场变红）。
 */
export function laneOf(
  input: {
    readonly agentKind: AgentKind | null | undefined;
    readonly model: string | null | undefined;
    readonly characterId: string | null | undefined;
  },
  rules: readonly LaneRule[]
): LaneRule | null {
  const model = input.model ?? '';
  const modelLower = model.toLowerCase();
  const kind = input.agentKind ?? null;
  for (const rule of rules) {
    // ① 显式名单
    if (
      rule.characterIds !== undefined &&
      input.characterId !== undefined &&
      input.characterId !== null &&
      rule.characterIds.includes(input.characterId)
    ) {
      return rule;
    }
    // ② 模型关键字（主判据）+ agent 种类过滤（可选）
    if (rule.modelKeywords !== undefined && modelLower !== '') {
      const modelHit = rule.modelKeywords.some((keyword) =>
        modelLower.includes(keyword.toLowerCase())
      );
      if (!modelHit) continue;
      if (rule.agentKinds === undefined) return rule;
      if (kind !== null && rule.agentKinds.includes(kind)) return rule;
      continue;
    }
    // ③ 只按 agent 种类判的车道
    if (rule.modelKeywords === undefined && rule.agentKinds !== undefined && kind !== null) {
      if (rule.agentKinds.includes(kind)) return rule;
    }
  }
  return null;
}

// ============================================================================
// 预热探针（机制面）
// ============================================================================

/** 预热探针用到的 transport 窄口（只要求能 spawn；结构上与 TaskTransportPort 同形）。 */
export interface LaneWarmupTransport {
  spawn(prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent>;
}

/**
 * 预热探针的**回执**（@since task_1797483518554_3）—— 如实报事实，不报愿望。
 *
 *   - `attempted`：这一轮**有没有真的发过** ping（没发 ⇒ 车道不算闲置）；
 *   - `ok`：ping 是否拿到回复（拿到首 token / 正常收尾）；
 *   - `elapsedMs`：实耗（ms）；
 *   - `detail`：一行人话（成功与失败都写清楚，不含糊）。
 */
export interface LaneWarmupOutcome {
  readonly attempted: boolean;
  readonly ok: boolean;
  readonly elapsedMs: number;
  readonly detail: string;
}

/** 预热探针的输入。 */
export interface LaneWarmupRequest {
  /** 车道键（写进回执与日志）。 */
  readonly lane: string;
  /** 预热档案（阈值与有界等待上限）。 */
  readonly profile: LaneWarmupProfile;
  /** 发起 ping 的 transport 口（注入；进程归 runtime.ts）。 */
  readonly transport: LaneWarmupTransport;
  /** ping 的 spawn 参数（模型等；**不带工作区** —— ping 不许碰任务工作区）。 */
  readonly spawnOptions?: SpawnOptions;
  /** 时钟（默认 `Date.now`；单测可注入）。 */
  readonly now?: () => number;
}

/** 取一段文本的末尾一行非空内容（没有 ⇒ null）。 */
function lastNonEmptyLine(text: string): string | null {
  const lines = text.split('\n').filter((line) => line.trim().length > 0);
  return lines.length > 0 ? lines[lines.length - 1].trim() : null;
}

/**
 * 给「已经放弃的迭代」留的**收尾余量**（ms）—— 中止之后给传输层一点时间自己收手。
 *
 * why 要有：中止信号发出去之后，真实 runtime 还要走 killTree + 收割那一小段 ——
 *   不等它就返回，下一条正式 spawn 可能与残留的 ping 进程重叠。
 */
const WARMUP_SETTLE_GRACE_MS = 1000;

/**
 * 发一次 **1-token ping** 并等它回话（@since task_1797483518554_3）。
 *
 * 口径：
 *   - **有界**：等待上限 = `profile.pingTimeoutMs`；到点 ⇒ 中止 + 如实报「超时」；
 *   - **双保险**：`timeoutMs` 交给传输层（真实 runtime 到点杀进程树）+ 本模块的
 *     `AbortController`（传输层不认 timeoutMs 时也能收手）；
 *   - **如实**：拿到 `message` 事件才算成功；`error` 事件 / 抛错 / 超时都算失败并写清原因；
 *   - **不落任务面**：事件流只用来判成败，文本不进任务输出。
 *
 * @returns 预热回执（永远 resolve —— 探针失败**不许**把派单带崩）。
 */
export async function runLaneWarmup(request: LaneWarmupRequest): Promise<LaneWarmupOutcome> {
  const now = request.now ?? Date.now;
  const startedAt = now();
  const budgetMs = Math.max(1, Math.floor(request.profile.pingTimeoutMs));
  const controller = new AbortController();
  /** 上游取消信号（任务被中止时，ping 也该收手）。 */
  const upstream = request.spawnOptions?.signal ?? null;
  const onUpstreamAbort = (): void => controller.abort();
  if (upstream !== null) {
    if (upstream.aborted) controller.abort();
    else upstream.addEventListener('abort', onUpstreamAbort, { once: true });
  }
  const budgetTimer = setTimeout(() => controller.abort(), budgetMs);

  let ok = false;
  let detail = '预热 ping 没有给出可判定的结果';
  /** 迭代体永远不抛 —— 探针的异常由本函数收口（不让它炸掉派单链）。 */
  const iteration = (async (): Promise<void> => {
    try {
      for await (const event of request.transport.spawn(request.profile.pingPrompt, {
        ...(request.spawnOptions ?? {}),
        timeoutMs: budgetMs,
        signal: controller.signal,
      })) {
        if (event.type === 'message') {
          ok = true;
          detail = '预热 ping 拿到回复（挂载已就绪）';
          continue;
        }
        if (event.type === 'error') {
          detail = '预热 ping 失败：' + (lastNonEmptyLine(event.message) ?? event.code);
        }
      }
    } catch (error) {
      detail = '预热 ping 抛错：' + describeError(error);
    }
  })();

  /** 竞速用的超时计时器（**必须清理** —— 留着会吊住事件循环）。 */
  let raceTimer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = await Promise.race([
    iteration.then(() => false),
    new Promise<boolean>((resolve) => {
      raceTimer = setTimeout(() => resolve(true), budgetMs);
    }),
  ]);
  if (raceTimer !== undefined) clearTimeout(raceTimer);

  if (timedOut) {
    // 到点没收尾 ⇒ 中止（真实 runtime 会杀进程树），再给一次**有界**的收尾机会。
    controller.abort();
    detail = `预热 ping 超过 ${budgetMs}ms 未收尾（已中止）`;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      iteration,
      new Promise<void>((resolve) => {
        settleTimer = setTimeout(resolve, WARMUP_SETTLE_GRACE_MS);
      }),
    ]);
    if (settleTimer !== undefined) clearTimeout(settleTimer);
    clearTimeout(budgetTimer);
    upstream?.removeEventListener('abort', onUpstreamAbort);
    return { attempted: true, ok: false, elapsedMs: Math.max(0, now() - startedAt), detail };
  }

  clearTimeout(budgetTimer);
  upstream?.removeEventListener('abort', onUpstreamAbort);
  return { attempted: true, ok, elapsedMs: Math.max(0, now() - startedAt), detail };
}

/** 把异常翻成一行人话（不编造）。 */
function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

// ============================================================================
// 预热失败后的处置（fail-fast 语义面 · @since task_1797807603173_21）
// ============================================================================

/**
 * **预热失败后的处置口径**（@since task_1797807603173_21 · mission_1797807517607_21）。
 *
 *   - `proceed`：探针报成功（`outcome.ok === true`）⇒ 照常派单；
 *   - `degrade-allow`：探针**如实报败**，但**显式 opt-in** 放行 ⇒ 降级放行
 *     （2026-12-20 之前的既有语义：挂载慢不拖死派单，由看门狗冷启动宽限窗兜底）；
 *   - `reject`：探针**如实报败**且**没有**任何一层 opt-in ⇒ **拒派**
 *     （任务落 failed，错误注明车道名与 `outcome.detail`）。
 *
 * why 缺省是「拒派」而不是「放行」（R2 验收口径，覆盖 R1 §1 的「缺省关」提案）：
 *   实证基线 task_1797749894989_3 —— 预热 1-token ping 失败后**降级放行继续派单**，
 *   worker 全程零输出却因子进程存活连续顺延 4 次、烧满 40 分钟墙钟：
 *   预热已经报败（端点挂载没成）还继续派 ⇒ 这次派单注定浪费 ⇒ 应当**当场拒派**，
 *   让编组照常走通道病改道 / 人工复核（fail-fast 不是 fail-silent：单据不丢）。
 *
 * **对误杀的防护**：只对探针**如实报败**（`ok === false`）拒派 ——
 *   「没发 ping」「探测口交 null」等无法取证的形态不产生新的拒派依据；
 *   fail-fast 换掉的是「预热已报败还放行烧满超时」这一种浪费，
 *   不是「挂载等待」本身（冷启动宽限窗与看门狗照常武装）。
 */
export type LaneWarmupDisposition = 'proceed' | 'degrade-allow' | 'reject';

/**
 * **降级放行的两层 opt-in**（@since task_1797807603173_21）。
 *
 *   - `dispatchParameter`：**派单参数**层（本次派单显式要求降级放行）；
 *   - `dispatchPolicy`：**dispatch-policy 配置**层（调度策略里显式允许降级放行）。
 *
 * 口径：**两层任一为 true 才放行**；两层缺省（都没有 / 都是 false）⇒ 拒派生效。
 * why 是「或」而不是「与」：两层都是**显式意图**（人明确说了「这条车道预热失败也放行」），
 *   任一层给了就够了；反过来要求两层同时给 ⇒ 想放行的人得改两处配置，
 *   少改一处就变成拒派（配置面变成迷宫）。
 */
export interface LaneWarmupDegradeOptIn {
  /** 层一：派单参数（缺省 = 关）。 */
  readonly dispatchParameter?: boolean;
  /** 层二：dispatch-policy 配置（缺省 = 关）。 */
  readonly dispatchPolicy?: boolean;
}

/**
 * 两层 opt-in 合成（**纯函数**）：任一层为 true ⇒ 允许降级放行。
 *
 * why 只认 `=== true`：配置面里出现的其它取值（字符串、数字、null）一律当「没给」——
 *   宁可拒派（缺省语义）也不猜；猜错的代价是**放行一条注定浪费的派单**。
 */
export function resolveLaneWarmupDegradeAllowed(
  optIn: LaneWarmupDegradeOptIn | null | undefined
): boolean {
  if (optIn === null || optIn === undefined) return false;
  return optIn.dispatchParameter === true || optIn.dispatchPolicy === true;
}

/**
 * 预热回执 ⇒ 处置口径（**纯函数**，@since task_1797807603173_21）。
 *
 * 探针成功 ⇒ `proceed`；探针失败 ⇒ 看两层 opt-in（放行 / 拒派）。
 */
export function decideLaneWarmupDisposition(
  outcome: LaneWarmupOutcome,
  optIn?: LaneWarmupDegradeOptIn | null
): LaneWarmupDisposition {
  if (outcome.ok) return 'proceed';
  return resolveLaneWarmupDegradeAllowed(optIn) ? 'degrade-allow' : 'reject';
}

/**
 * 拒派时写进任务失败原因的那一行（**纯函数**）。
 *
 * 口径：必须**指名道姓** —— 车道名（哪条车道坏了）+ 探针给的 `outcome.detail`
 *   （为什么坏：ping 超时 / 抛错 / 拿到什么失败答复）。不指名 ⇒ 值班的人看不懂这条 failed。
 */
export function laneWarmupRejectReason(lane: string, outcome: LaneWarmupOutcome): string {
  return `车道预热失败（车道 ${lane}）：${outcome.detail}`;
}
