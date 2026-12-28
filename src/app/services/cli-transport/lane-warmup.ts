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
 * ============ 冷启动慢 ≠ 上游死（@since task_1797921089825_27）============
 *   - **冷启动慢**（超时）：按车道配置做有界复探，窗口内拿到回复就照常放行；
 *   - **端点不可达**（硬失败：报错 / 抛错）：不复探，失败码 `endpoint_unreachable`；
 *   - 所有窗口耗尽仍无首 token：失败码 `cold_start_timeout`，不再混写两种可能。
 *   复探预算 = min(复探窗口, 首 ping 预算)，每轮中止后只留有界收尾余量。
 *   **红线未松**：缺省仍是「预热报败即拒派」；复探成功才放行，复探仍败照旧拒派。
 *
 * ============ R2 返修：探针见 error ⇒ 撤销 ok（@since task_1798047479085_7）============
 *   实证（R1 task_1798039897456_25 定位，file:line）：探针收到 `error` 事件时**只改 detail、
 *   不把 ok 拉回 false**；而 openclaw 的 exec 信封里 `final` 与 `error` **同时存在**，
 *   按数组序**先 yield message 再 yield error** ⇒ 探针先见 message（ok=true）再见 error
 *   （detail 换成失败原因）⇒ 回执 **ok=true 而 detail 报败** ⇒ 派单侧只看 ok ⇒
 *   **放行一条注定空转的派单**（实证形态：预热报败后仍记「执行开始」，随后 crash_exit）。
 *   本次返修把口径钉成一条：**这一轮见过 error ⇒ 报败**（error 先到 / 后到都算）——
 *   端点在 ping 窗口内报过错，就不再算「挂载已就绪」；`message` 在 error 之后到达
 *   **不再翻回成功**（否则又造出「ok=true 而 detail 报败」的同一个洞）。
 *   **红线未松**：缺省仍是「预热报败即拒派」；成功路径（纯成功流没有 error）逐字不变；
 *   两层 opt-in 的降级放行分支语义不变（显式运维意图照旧）。
 *
 * 禁止事项：
 *   1. 在这里 spawn 真实进程 —— 本模块只经**注入的 transport 口**发起（进程归 runtime.ts）；
 *   2. 无限等待 —— 任何等待都必须有上限；
 *   3. 把 ping 的输出当成任务输出 —— ping 的事件流**只用于判成败**，不落任务面。
 *
 * @since task_1797483518554_3
 * @since task_1797807603173_21（失败处置口径：缺省拒派 + 两层 opt-in 放行）
 * @since task_1797921089825_27（冷启动 vs 上游死：ping 超时 ⇒ 一次有界复探；上限按车道可配）
 * @since task_1798047479085_7（探针见 error ⇒ 撤销 ok；拒派原因口径「预热失败:」）
 * @since task_1798142277240_17（qwen 长窗与多次复探；预热失败死因两态）
 * @since task_1798430768293_14（预热失败 = 池级故障：改道留痕 / 死因聚合的纯函数）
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
 *   - `pingTimeoutMs`：ping 的**有界等待上限**（档案缺省 40s；qwen 调参覆盖为 90s）；
 *   - `pingPrompt`：ping 提示词（1-token 级，别让它干活）。
 */
export interface LaneWarmupProfile {
  readonly idleThresholdMs: number;
  readonly pingTimeoutMs: number;
  readonly pingPrompt: string;
  /**
   * **超时后的有界复 ping 窗口**（ms，@since task_1797921089825_27）——
   * 首 ping **超时**后允许再等一次（复探）的上限；复探窗口内拿到回复 ⇒ 照常放行。
   *
   * 缺省 = **不复探**（键缺省不设 = 行为不变 ⇒ 没配的车道逐字不动）。
   * 只有**超时**才复探；硬失败（报错 / 抛错）**不复探**。
   * 生效值还要过一遍按车道调参（{@link LANE_WARMUP_TUNING}）与缺省兜底。
   */
  readonly pingRetryWindowMs?: number;
  /** 超时后的最大复探次数（不含首 ping）。缺省 = 1；0 = 明确不复探。 */
  readonly pingRetryCount?: number;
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
   * **静默思考期宽限**（ms，@since task_1798219418614_44 · R2）—— 首个真实输出**之前**的那段
   * 静默（模型在读源码摸底、还没吐流式输出）**不计入 idle**。
   *
   * 与 {@link LaneRule.coldStartGraceMs} 分开配：冷启动宽限管的是「**挂载中**」（本地端点
   *   没起来，一个字节都不吐）；静默思考期管的是「**模型在想**」（端点活着，模型在长时间推理，
   *   还没到第一个 token）。两段静默的成因与判据不同 ⇒ 混成一个键就说不清是谁在宽限谁。
   *
   * 口径：缺省 = **不设** ⇒ 回落执行体缺省（`DEFAULT_THINKING_GRACE_MS`，900s）；
   *   给 0 / 非正数 = **不启用**（思考期不存在 ⇒ idle 计时从 spawn 时刻起算）。
   *   思考期**绝对有界**（从 spawn 时刻起算）：上限到点仍无输出 ⇒ 按既有口径立即裁决。
   */
  readonly thinkingGraceMs?: number;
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
  /**
   * 车道级 **输出事件预算**（条，@since task_1798366434405_50 · mission_1798359647229_41）——
   * 这条车道上的角色一轮 spawn 最多上送多少条非终态事件（超额 ⇒ 预算裁决：成形豁免 /
   * 未成形宽限窗 / 击杀，见 runtime.ts 的 admitOutputEvent）。
   *
   * **配置来源与优先级**（照 idleTimeoutMs 同一条链，逐层回落）：
   *   1. **任务显式值** `task.maxOutputEvents`（派单合同 `max_output_events`，受理面定死落库）；
   *   2. **车道画像** `LaneRule.maxOutputEvents`（本字段 —— 按 character 命中的车道口径）；
   *   3. **服务级 deps** `deps.maxOutputEvents`（整个服务的缺省）；
   *   4. **缺省不限**（spawn 不带 maxOutputEvents ⇒ 传输层不限预算，现行行为）。
   * 缺省（本字段不设）= 车道层不干预，回落 3/4 —— **键缺省不设 = 行为不变**。
   *
   * 与 timeout 的关系：预算是**绝对事件数**，不随 timeoutMs 自动缩放（墙钟续期不抬预算）；
   * 要按任务时长配预算就显式配。
   */
  readonly maxOutputEvents?: number;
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
// 按车道的预热调参与解析（配置面 · @since task_1797921089825_27）
// ============================================================================

/**
 * **按车道的预热调参**（@since task_1797921089825_27）—— 预热探针的**按车道**配置面。
 *
 * 口径（**没配就往下落**，逐层回落，判据只此一处）：
 *   1. **按车道调参**（{@link LANE_WARMUP_TUNING}）：这条车道的单独覆盖；
 *   2. **预热档案**（{@link LaneWarmupProfile}，车道表那一行自带）；
 *   3. **缺省常量**：ping 上限 = {@link LANE_WARMUP_DEFAULT_PING_TIMEOUT_MS}（40s，不变）；
 *      复探窗口 = **不复探**（键缺省不设 = 行为不变）。
 *
 * why 分「调参 + 档案」两层：档案是**车道表那一行自带**的值，调参是「这条车道单独再调一下」
 *   的覆盖口 —— 两层各写一处最容易「改了档案忘了改调参」（两处判迟早会不一致），
 *   故**优先级写死在本文件**，解析层是唯一判据（调用方不许自己判）。
 */
export interface LaneWarmupTuning {
  /** 覆盖档案的 ping 有界等待上限（ms）。非正数 = 当没配（回落档案）。 */
  readonly pingTimeoutMs?: number;
  /** 覆盖档案的复 ping 窗口（ms）。**0 = 明确关**（不复探）；没配 = 回落档案。 */
  readonly pingRetryWindowMs?: number;
  /** 覆盖档案的复探次数。**0 = 明确关**；没配 = 回落档案，再缺省为 1。 */
  readonly pingRetryCount?: number;
}

/**
 * **按车道调参表**（@since task_1797921089825_27）—— 预热探针的按车道配置。
 *
 * qwen（千问车道：openclaw × 千问模型）是已知的慢冷启动车道：
 *   - 首 ping 独立放宽到 90s，覆盖实证的约 60s GGUF 双分片冷启动；
 *   - 每次复探窗口保持 30s，最多复探 2 次，仍是有界等待；
 *   - 其它车道没有调参行，仍走各自档案与全局 40s 缺省，不受影响。
 */
export const LANE_WARMUP_TUNING: Readonly<Record<string, LaneWarmupTuning>> = Object.freeze({
  qwen: {
    pingTimeoutMs: 90_000,
    pingRetryWindowMs: 30_000,
    pingRetryCount: 2,
  },
});

/**
 * 预热 ping 的**缺省**有界等待上限（ms）—— 档案与调参都没给（或给了非法值）时的兜底。
 *
 * why 是 40s 且**不改**：真机挂载要 30–40s 才出首 token ⇒ 40s 刚好够等完；
 * 本单（task_1797921089825_27）加的是「冷启动慢就复探一次」的有界窗口，
 * **不是**把缺省上限悄悄拉长（那会让所有车道的探针都变慢）。
 */
export const LANE_WARMUP_DEFAULT_PING_TIMEOUT_MS = 40_000;

/**
 * 读一个「毫秒数」配置：**没配 = null**；配了 0 = 0（明确关）；非法值（非数 / 非有限）= 当没配。
 */
function readConfiguredMs(value: number | undefined): number | null {
  if (value === undefined || value === null) return null;
  if (!Number.isFinite(value)) return null;
  return Math.max(0, Math.floor(value));
}

/**
 * **某条车道的有效 ping 上限**（ms，纯函数；@since task_1797921089825_27）。
 *
 * 口径：调参 > 档案 > 缺省 40s（见 {@link LaneWarmupTuning}）。
 * why 兜底 40s 而不是报错：探针失败**不许**把派单带崩（探针永远 resolve），
 *   一个非法配置值不该变成「派单炸掉」，退回缺省即可（如实记一行在 detail 里）。
 */
export function resolveLaneWarmupPingTimeoutMs(
  lane: string,
  profile: LaneWarmupProfile,
  tuning: Readonly<Record<string, LaneWarmupTuning>> = LANE_WARMUP_TUNING
): number {
  const entry: LaneWarmupTuning | undefined = tuning[lane];
  const tuned = readConfiguredMs(entry?.pingTimeoutMs);
  if (tuned !== null && tuned > 0) return tuned;
  const archived = readConfiguredMs(profile.pingTimeoutMs);
  if (archived !== null && archived > 0) return archived;
  return LANE_WARMUP_DEFAULT_PING_TIMEOUT_MS;
}

/**
 * **某条车道的有效复 ping 窗口**（ms，纯函数；@since task_1797921089825_27）。
 *
 * 口径：调参 > 档案 > **0（不复探）**。0 是**明确关**（配了 0 就不复探），
 *   非法值（非数 / 非有限）当没配 ⇒ 回落档案。
 * 缺省 0 的理由：**键缺省不设 = 行为不变** —— 没显式配复探的车道，
 *   探针的行为与本单之前逐字一致（不多发一次 ping）。
 */
export function resolveLaneWarmupPingRetryWindowMs(
  lane: string,
  profile: LaneWarmupProfile,
  tuning: Readonly<Record<string, LaneWarmupTuning>> = LANE_WARMUP_TUNING
): number {
  const entry: LaneWarmupTuning | undefined = tuning[lane];
  const tuned = readConfiguredMs(entry?.pingRetryWindowMs);
  if (tuned !== null) return tuned;
  const archived = readConfiguredMs(profile.pingRetryWindowMs);
  if (archived !== null) return archived;
  return 0;
}

/**
 * **某条车道的最大复探次数**（不含首 ping，纯函数）。
 *
 * 口径：调参 > 档案 > 1。0 是明确关闭；复探窗口为 0 时也不会发起复探。
 */
export function resolveLaneWarmupPingRetryCount(
  lane: string,
  profile: LaneWarmupProfile,
  tuning: Readonly<Record<string, LaneWarmupTuning>> = LANE_WARMUP_TUNING
): number {
  const entry: LaneWarmupTuning | undefined = tuning[lane];
  const tuned = readConfiguredMs(entry?.pingRetryCount);
  if (tuned !== null) return tuned;
  const archived = readConfiguredMs(profile.pingRetryCount);
  if (archived !== null) return archived;
  return 1;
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
export type LaneWarmupFailureCode = 'endpoint_unreachable' | 'cold_start_timeout';

export interface LaneWarmupOutcome {
  readonly attempted: boolean;
  readonly ok: boolean;
  readonly elapsedMs: number;
  readonly detail: string;
  /** 失败死因：端点明确报错 / 抛错，或所有窗口耗尽仍无首 token。成功时不设。 */
  readonly failureCode?: LaneWarmupFailureCode;
  /**
   * 这一轮是不是**超时**（@since task_1797921089825_27）——
   * 超时 ⇒ 走复探口径；硬失败（报错 / 抛错）⇒ 不复探。**缺省 = 不是超时**。
   */
  readonly timedOut?: boolean;
  /**
   * 有没有真的发起过**复探**（第二次或后续 ping）。
   * 缺省 = 没复探（首次即成 / 硬失败 / 该车道没配复探窗口）。
   */
  readonly retried?: boolean;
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
/**
 * **一次 ping 的内部结果**（机制面私有；对外只出 {@link LaneWarmupOutcome}）。
 *
 * `timedOut` 是**超时**事实位：超时 ⇒ 可走复探；硬失败（报错 / 抛错）⇒ 不复探。
 */
interface WarmupAttempt {
  /** 拿到回复（挂载已就绪）？ */
  readonly ok: boolean;
  /** 这一轮是不是**超时**（超时 ⇒ 可复探；硬失败 ⇒ 不复探）。 */
  readonly timedOut: boolean;
  /** 一行人话（如实报事实）。 */
  readonly detail: string;
}

/**
 * **收尾余量按本轮预算封顶**（@since task_1797921089825_27）。
 *
 * why：余量是**收尾零头**（给传输层收手的时间），不是等挂载的窗口 —— 探针的总等待
 *   必须始终有界（每轮等待与收尾都有上限）；预算越小的探针越不该让派单多等。
 *   生产档（ping 预算 ≥ 1s）余量仍是 1s，与本单之前逐字一致。
 */
function warmupSettleGraceMs(budgetMs: number): number {
  return Math.max(0, Math.min(WARMUP_SETTLE_GRACE_MS, Math.floor(budgetMs)));
}

/**
 * 发一次 **1-token ping** 并等它回话（@since task_1797483518554_3）。
 *
 * 口径：
 *   - **有界**：等待上限 = 本轮的 `budgetMs`；到点 ⇒ 中止 + 如实报「超时」；
 *   - **双保险**：`timeoutMs` 交给传输层（真实 runtime 到点杀进程树）+ 本模块的
 *     `AbortController`（传输层不认 timeoutMs 时也能收手）；
 *   - **如实**：拿到 `message` 事件才算成功；`error` 事件 / 抛错 / 超时都算失败并写清原因；
 *   - **不落任务面**：事件流只用来判成败，文本不进任务输出。
 *
 * @returns 这一轮的结果（永远 resolve —— 探针失败**不许**把派单带崩）。
 */
async function runWarmupAttempt(
  request: LaneWarmupRequest,
  budgetMs: number
): Promise<WarmupAttempt> {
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
  /**
   * 这一轮**见过 error 没有**（@since task_1798047479085_7）。
   *
   * why 单独一个事实位（而不只看 ok）：事件序「先 message 后 error」是**实证形态**
   *   （openclaw 的 exec 信封里 final 与 error 同时存在，按数组序先 yield message）⇒
   *   探针先见 message（ok=true）再见 error（detail 换成失败原因）⇒ 回执 ok=true 而
   *   detail 报败 ⇒ 派单侧只看 ok ⇒ 放行一条注定空转的派单。
   *   口径：**见过 error ⇒ 报败**（error 先到、message 后到同样报败）——
   *   端点在 ping 窗口内报过错，就不再算「挂载已就绪」。
   */
  let sawError = false;
  /** 迭代体永远不抛 —— 探针的异常由本函数收口（不让它炸掉派单链）。 */
  const iteration = (async (): Promise<void> => {
    try {
      for await (const event of request.transport.spawn(request.profile.pingPrompt, {
        ...(request.spawnOptions ?? {}),
        timeoutMs: budgetMs,
        signal: controller.signal,
      })) {
        if (event.type === 'message') {
          // error 已经见过 ⇒ 这条消息**不再**翻回成功（口径：见过 error ⇒ 报败）；
          //   detail 也**不**改（它写的是失败原因 —— 改成「拿到回复」就是又造一个自相矛盾的回执）。
          if (sawError) continue;
          ok = true;
          detail = '预热 ping 拿到回复（挂载已就绪）';
          continue;
        }
        if (event.type === 'error') {
          // 如实报败：**撤销 ok**（此前只改 detail ⇒ 回执 ok=true 而 detail 报败 ⇒ 带病执行）。
          sawError = true;
          ok = false;
          detail = '预热 ping 失败：' + (lastNonEmptyLine(event.message) ?? event.code);
        }
      }
    } catch (error) {
      // 抛错同样是「失败记录」⇒ 撤销 ok（否则又是一个 ok=true 而 detail 报败的洞）。
      sawError = true;
      ok = false;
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
    await settleWarmupIteration(iteration, budgetMs);
    clearTimeout(budgetTimer);
    upstream?.removeEventListener('abort', onUpstreamAbort);
    return { ok: false, timedOut: true, detail };
  }

  clearTimeout(budgetTimer);
  upstream?.removeEventListener('abort', onUpstreamAbort);
  return { ok, timedOut: false, detail };
}

/** 等「已经放弃的迭代」自己收手（有界；到点就走 —— 不吊住事件循环）。 */
async function settleWarmupIteration(iteration: Promise<void>, budgetMs: number): Promise<void> {
  const graceMs = warmupSettleGraceMs(budgetMs);
  if (graceMs <= 0) return;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    iteration,
    new Promise<void>((resolve) => {
      settleTimer = setTimeout(resolve, graceMs);
    }),
  ]);
  if (settleTimer !== undefined) clearTimeout(settleTimer);
}

function laneWarmupFailureDetail(detail: string, failureCode: LaneWarmupFailureCode): string {
  const label = failureCode === 'endpoint_unreachable' ? '端点不可达' : '冷启动超窗';
  return `${detail}；死因=${failureCode}（${label}）`;
}

/**
 * 发一次 **1-token ping** 并等它回话；超时后按车道配置做有界复探。
 *
 *   - 首 ping 与复探窗口都按车道解析，复探次数不含首 ping；
 *   - 只有超时才复探，明确 `error` / 抛错立即归为 `endpoint_unreachable`；
 *   - 所有复探仍超时 ⇒ `cold_start_timeout`，任一复探成功 ⇒ 照常放行；
 *   - 复探预算 = min(复探窗口, 首 ping 预算)，每轮中止后仍只留有界收尾余量。
 *
 * @returns 预热回执（永远 resolve —— 探针失败**不许**把派单带崩）。
 */
export async function runLaneWarmup(request: LaneWarmupRequest): Promise<LaneWarmupOutcome> {
  const now = request.now ?? Date.now;
  const startedAt = now();
  const elapsed = (): number => Math.max(0, now() - startedAt);
  const budgetMs = resolveLaneWarmupPingTimeoutMs(request.lane, request.profile);
  const retryWindowMs = resolveLaneWarmupPingRetryWindowMs(request.lane, request.profile);
  const retryCount = resolveLaneWarmupPingRetryCount(request.lane, request.profile);
  const retryBudgetMs = Math.min(retryWindowMs, budgetMs);
  const upstreamAborted = (): boolean => request.spawnOptions?.signal?.aborted === true;

  const failure = (attempt: WarmupAttempt, detail: string, retried = false): LaneWarmupOutcome => {
    const failureCode: LaneWarmupFailureCode = attempt.timedOut
      ? 'cold_start_timeout'
      : 'endpoint_unreachable';
    return {
      attempted: true,
      ok: false,
      elapsedMs: elapsed(),
      detail: laneWarmupFailureDetail(detail, failureCode),
      failureCode,
      ...(attempt.timedOut ? { timedOut: true } : {}),
      ...(retried ? { retried: true } : {}),
    };
  };

  const first = await runWarmupAttempt(request, budgetMs);
  if (first.ok) {
    return { attempted: true, ok: true, elapsedMs: elapsed(), detail: first.detail };
  }
  if (
    !first.timedOut ||
    retryBudgetMs <= 0 ||
    retryCount <= 0 ||
    upstreamAborted()
  ) {
    return failure(first, first.detail);
  }

  const details = [first.detail];
  let lastAttempt = first;
  let completedRetries = 0;
  for (let retryIndex = 1; retryIndex <= retryCount; retryIndex += 1) {
    if (upstreamAborted()) {
      return failure(lastAttempt, details.join('；'), completedRetries > 0);
    }
    const next = await runWarmupAttempt(request, retryBudgetMs);
    lastAttempt = next;
    completedRetries = retryIndex;
    if (next.ok) {
      return {
        attempted: true,
        ok: true,
        elapsedMs: elapsed(),
        detail:
          `${details.join('；')}；` +
          `第 ${retryIndex} 次复探 ${retryBudgetMs}ms 窗口内拿到回复（挂载已就绪）`,
        timedOut: true,
        retried: true,
      };
    }
    if (next.timedOut) {
      details.push(`第 ${retryIndex} 次复探 ${retryBudgetMs}ms 仍未收尾（已中止）`);
    } else {
      details.push(`第 ${retryIndex} 次复探失败：${next.detail}`);
      return failure(next, details.join('；'), true);
    }
  }

  return failure(lastAttempt, details.join('；'), completedRetries > 0);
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
 *
 * 格式（@since task_1798047479085_7）：`车道预热失败:<车道>：<detail>` ——
 *   失败标记用**半角冒号**（`预热失败:`）⇒ 机器按标记 grep 一眼命中；
 *   车道名紧跟其后（哪条车道坏了），detail 原样带上（为什么坏）。
 *   why 保留「车道」二字前缀：既有守卫（`lane-warmup-retry` / `preheat-degrade-wiring` /
 *   `task-service-preheat-failfast`）都按「车道预热失败」这四个字断言 ——
 *   本次口径改的是**冒号那一处**（全角 `：` ⇒ 半角 `:`），不是把既有标记换掉。
 */
export function laneWarmupRejectReason(lane: string, outcome: LaneWarmupOutcome): string {
  return `车道预热失败:${lane}：${outcome.detail}`;
}

// ============================================================================
// 预热失败 = 池级故障：改道留痕与死因聚合（纯函数面 · @since task_1798430768293_14）
// ============================================================================

/**
 * 改道留痕的**步骤名**（@since task_1798430768293_14）—— 会话面按它 grep 就能数出改道几次。
 *
 * why 是机器名而不是中文短语：SPEC 把这条事件钉名 `lane_failover`（与 boot-crash 的
 *   `启动崩溃改道` 不同类：那边是进程起来后死，这边是进程根本没起 —— 端点死了）。
 */
export const LANE_FAILOVER_STEP_LABEL = 'lane_failover';

/**
 * 同任务改道上限（@since task_1798430768293_14，防雪崩）：原池 + 最多 {@link LANE_FAILOVER_MAX} 次改道
 * ⇒ 一条任务最多试 3 个池；三个池的预热全死才落 failed（原因聚合三池死因）。
 */
export const LANE_FAILOVER_MAX = 2;

/** 一池的死因（改道链上的一环）。 */
export interface LaneFailoverDeath {
  /** 死掉的池（车道键）。 */
  readonly lane: string;
  /** 探针给的一行人话（原样，不改写）。 */
  readonly detail: string;
  /** 死因码（`cold_start_timeout` / `endpoint_unreachable`）；探针没给就不设。 */
  readonly failureCode?: LaneWarmupFailureCode;
}

/** 改道目标（留痕用的事实：改给了谁、走什么 CLI、归哪个池 / 车道）。 */
export interface LaneFailoverTarget {
  readonly characterId: string;
  /** 目标承接角色的 CLI 种类（AgentKind；与 CharacterView.agentKind 同型）。 */
  readonly kind: AgentKind;
  /** 目标池（派单策略的池名）；判不出（能力登记表没这条 runtime）就不设。 */
  readonly pool?: string;
  /** 目标车道键（车道表）；目标不属任何车道 = null。 */
  readonly lane: string | null;
}

/** 改道链停止的原因（终态 failed 的原因里点名）。 */
export type LaneFailoverStop =
  /** 同任务改道次数到上限（{@link LANE_FAILOVER_MAX}）。 */
  | 'limit'
  /** 任务被钉死（显式硬池约束）⇒ 不改道。 */
  | 'pinned'
  /** 没有可改道的目标（候选为空 / 全在死掉的池上 / 全试过）。 */
  | 'no-candidate';

/**
 * 一池死因的一行（**纯函数**）：`<池>：<detail>` —— 与既有单池拒派原因
 * {@link laneWarmupRejectReason} 冒号后的那一段**逐字同一格式**。
 */
export function laneFailoverDeathLine(death: LaneFailoverDeath): string {
  return `${death.lane}：${death.detail}`;
}

/**
 * 改道留痕文案（**纯函数**，@since task_1798430768293_14）—— 会话 step 的 detail。
 *
 * 口径：**原池 + 死因码 + 改道目标**三样齐全（SPEC：`lane_failover` 事件记录原池死因与改道目标）；
 *   死因只带**码**不带全文 —— step detail 在 core 侧有 200 码点上限，全文（探针的 detail）
 *   已经由紧邻的上一条「车道预热未完成」步骤如实记下，这里重复全文只会被拦腰截断。
 */
export function laneFailoverStepText(input: {
  readonly from: LaneFailoverDeath;
  readonly to: LaneFailoverTarget;
  /** 第几次改道（从 1 起）。 */
  readonly attempt: number;
  /** 上限（缺省 {@link LANE_FAILOVER_MAX}）。 */
  readonly max?: number;
}): string {
  const death = input.from.failureCode ?? 'unknown';
  const poolText = input.to.pool !== undefined ? `池 ${input.to.pool}` : '池未登记';
  const laneText = input.to.lane !== null ? `车道 ${input.to.lane}` : '无车道';
  return (
    `车道 ${input.from.lane} 预热失败（死因=${death}）⇒ 改道角色 ${input.to.characterId}` +
    `（${input.to.kind}，${poolText}，${laneText}）；第 ${input.attempt}/${input.max ?? LANE_FAILOVER_MAX} 次改道`
  );
}

/**
 * 改道链耗尽的失败原因（**纯函数**，@since task_1798430768293_14）—— 聚合全部死因。
 *
 * 口径：
 *   - **一池**（没改道就停）⇒ 与既有 {@link laneWarmupRejectReason} **逐字相同**
 *     （`车道预热失败:<池>：<detail>`）—— 既有守卫与值班口径（按 `车道预热失败:` 标记 grep）不动；
 *   - **多池** ⇒ `车道预热失败:<池1>：<detail1>；<池2>：<detail2>；…（连续 N 池预热全死，改道 M 次；停止=<原因>）`
 *     —— 失败标记仍是 `车道预热失败:`，值班的人一眼看出是「改到最后一个池才死」还是「第一池就死」。
 */
export function laneFailoverExhaustedReason(
  deaths: readonly LaneFailoverDeath[],
  stop?: { readonly reroutes: number; readonly stop: LaneFailoverStop }
): string {
  if (deaths.length === 0) return '车道预热失败:未知车道：预热探针没有给出回执';
  const body = deaths.map(laneFailoverDeathLine).join('；');
  if (deaths.length === 1) return `车道预热失败:${body}`;
  const stopText = stop === undefined ? '' : `，改道 ${stop.reroutes} 次；停止=${stop.stop}`;
  return `车道预热失败:${body}（连续 ${deaths.length} 池预热全死${stopText}）`;
}
