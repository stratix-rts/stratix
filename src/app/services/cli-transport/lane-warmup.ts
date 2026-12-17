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
 * ============ 降级口径 ============
 *   ping 超时 / 失败 ⇒ **直接放行**正式 spawn（如实记一行日志）——
 *   挂载慢不该拖死派单；正式 spawn 之后的冷启动等待由**看门狗侧**的宽限窗兜底
 *   （见 runtime.ts 的 coldStartGraceMs）。
 *
 * 禁止事项：
 *   1. 在这里 spawn 真实进程 —— 本模块只经**注入的 transport 口**发起（进程归 runtime.ts）；
 *   2. 无限等待 —— 任何等待都必须有上限；
 *   3. 把 ping 的输出当成任务输出 —— ping 的事件流**只用于判成败**，不落任务面。
 *
 * @since task_1797483518554_3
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
