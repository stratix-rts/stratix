/**
 * 文件职责：调度泵服务（SAC B05）—— 「有可领任务、有能力对得上的空位、池可用」三者同时满足时，
 *   由代码自动安排唤醒一个 worker（不再依赖副驾）。
 *   每拍：取 / 续 leader 租约 → 读队列与在办 → 写范围合同预检（坏条目记审计、不派）→
 *   `decide`（core/dispatch/pump.ts，纯函数）→
 *   对每条唤醒计划签一张唤醒票（A1 的 `issueWakeTicket`：首选 + 两条备选、90 秒软预留）→
 *   经端口 `wake(plan, ticket)` 叫醒 worker。
 * 输入：数据目录（leader 租约文件落在这里；策略与能力登记表缺省也从这里读）+ 端口（世界态读口、签票口、
 *   限流熔断器读口……全部可注入）。
 * 输出：DispatchPumpService —— start / stop / tick（手动触发一拍）/ snapshot（读口 `GET /api/dispatch/pump`
 *   的数据面）/ httpResponse（与框架无关的响应）。
 *   副驾侧：每拍把这一拍的「派单失配」清单整份写进进程内收件箱（core/needs-you/unmatched-inbox.ts），
 *   「需要你」投影从那儿读出、画成收件箱条目（@since task_1797204510300_27；needs-you 保持纯读投影）。
 * 禁止事项：
 *   1. 重复起 worker 进程 / 起不该起的 —— 缺省 wake 端口是**真唤醒 adapter**（SAC FIX4b · R3-01 起
 *      `STRATIX_DISPATCH_WAKE` 缺省开，SAC B05b 接的 src/app/services/wake-adapter.ts：openclaw 通道
 *      嵌入式 exec 形态、票的 secret 进 prompt；其它通道 adapter 如实回 channel_not_supported）；
 *      显式 `STRATIX_DISPATCH_WAKE=0`（或注入 `wake`）才回退成只打日志的日志实现；
 *   2. 不持有 leader 租约就泵 —— 每拍先取 / 续租约，**写完回读确认**才算持有；stop 时释放；
 *   3. 改任务相位 / 改票台 —— 泵只签票与叫人，认领的裁决在 A1 的引擎（`claimPullTask`）；
 *   4. 定时器泄漏 —— stop 清定时器、释放租约；幂等；拍没跑完时下一拍跳过（不重入）。
 *
 * 节拍：缺省 10 秒一拍（`intervalMs` 可配）；首拍在启动后一个节拍。每拍各读一次策略与登记表（不缓存，
 *   与 A0 / A2 的落盘件同一口径：免得缓存与磁盘漂移）。
 */

import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';

import {
  DEFAULT_CLAIM_LEASE_MS,
  deriveGoalTitle,
  isPullTask,
  matchesPathPrefix,
  pendingBlockingQuestionOfTask,
  pipelineAfterQuestion,
  pipelineAfterSteerAnswer,
  type TaskPipeline,
} from '@stratix-rts/task-engine';

import type { CapabilityRecord } from '../../core/capability';
import {
  DEFAULT_PUMP_TUNING,
  LEADER_LEASE_FILE,
  MAX_PUMP_EVENTS,
  decide,
  findTaskDeliveryPathViolation,
  judgeLeaderLease,
  leaderLeaseTtlMs,
  nextLeaderLease,
  parseLeaderLease,
  prepareTaskPools,
  workerGroupsOf,
  type DecisionSummary,
  type DispatchPumpEvent,
  type LeaderLease,
  type LeaderLeaseFile,
  type PoolView,
  type PumpBreakerSnapshot,
  type PumpState,
  type PumpTicket,
  type PumpTuning,
  type UnmatchedTask,
  type WakePlan,
} from '../../core/dispatch';
import {
  DEFAULT_PULL_RESERVE_SLOTS,
  defaultPolicy,
  pullReserveSlotsOf,
  type DispatchPolicy,
  type DispatchPolicyPool,
} from '../../core/dispatch-policy';
import {
  appendCopilotEventPacket,
  buildEventPacket,
  COPILOT_EVENTS_ARCHIVE_MAX,
  COPILOT_EVENTS_DEFAULT_LIMIT,
  COPILOT_EVENTS_FILE,
  encodeCopilotEventPacket,
  latestCopilotEventPackets,
  parseCopilotEventPackets,
  processUnmatchedInbox,
  type CopilotEventPacket,
  type UnmatchedInbox,
} from '../../core/needs-you';
import { MAX_WAKE_TICKETS, type IssuedWakeTicket } from '../../core/task';
import type { CharacterTask, MissionView, TaskLinkRecord } from '../../core/types';

import { createNodeProcessFactory, type ProcessFactory } from './cli-transport';
import { type ContractQuestion } from './dispatch-contract-question';
import {
  appendContractQuestionAudit,
  archiveContractQuestion,
  readContractQuestion,
  writeContractAnswer,
} from './dispatch-contract-question-node';
import { createDispatchPolicyService } from './dispatch-policy-service';
import { createNodeCapabilityStore } from './persistence/capability-store';
import {
  readTaskWorkspaceRegistry,
  type TaskWorkspaceRegistryEntry,
} from './task-workspace-lifecycle-node';
import { createUsageLedger } from './usage-ledger-node';
import { createWakeAdapter, type WakeProcessExitInfo } from './wake-adapter';

/**
 * 一条提问抬升失败后的**最大重试次数**（@since task_1797742123403_1 · 合同修订回路）。
 *
 * why 有界：抬升被拒（没人持有 / epoch 对不上）多是**这一拍的状态问题**，下一拍可能就好了 ⇒ 给重试；
 * 但无限重试就是每 10 秒刷一次同样的告警（把真告警淹掉）⇒ 到顶就停，靠审计留痕说清「问过、被拒过」。
 */
export const MAX_CONTRACT_QUESTION_ATTEMPTS = 3;

/** 缺省节拍（SPEC：10 秒一拍）。 */
export const DEFAULT_PUMP_INTERVAL_MS = 10_000;
/**
 * 泵签发的唤醒票的有效期（SAC FIX2 · F-23「寿命同寿」）：≥ 首个租约（15 分钟）+ 10 分钟。
 * 票是 worker 认领与报结局的凭据 —— worker 被叫醒、启动会话、读任务、再调认领，全程都要带着它；
 * 缺省的 10 分钟（DESIGN §9.3）比一份租约还短，worker 按时来认领会因为「票刚过期」白跑一趟。
 * A1 票台自己的缺省值不动（10 分钟），泵签票时显式给这个值。
 */
export const PUMP_WAKE_TICKET_TTL_MS = DEFAULT_CLAIM_LEASE_MS + 10 * 60_000;
/**
 * unmatched 去重表的条数上限。正常情况下它跟着「排队中的任务数」收放（任务不在队列里了就删），
 * 这里只是兜底 —— 世界态再大也最多记这么多条。
 */
export const MAX_UNMATCHED_SEEN = 1000;

/**
 * 真唤醒的开关环境变量名（SAC B05b；SAC FIX4b · R3-01 起缺省改「开」）：值为 `0` 才显式关
 * （回退成只打日志的日志实现）；不设 / 留空 / `1` 都接真唤醒 adapter；其它取值不猜 ⇒ 按关跑并告警。
 */
export const DISPATCH_WAKE_ENV_VAR = 'STRATIX_DISPATCH_WAKE';

/**
 * 池唤醒（拉取式运营件 · ①）：**车道空着且拉取池非空 ⇒ 点名一次**。
 *
 * why 有这一件：泵原先只在 `decide()` 产出唤醒计划时才叫人（计划 = 任务 × 车道的一次配对）。
 * 池里还有活、车道也空着，但这一拍没配上（能力对不上 / 池门挡下 / 拍内名额用尽）时，
 * **没有人被叫** ⇒ 池单在池里干等（2026-12-20 试点实证：池单挂 2.6h 零认领、journal 4h 零 wake 事件）。
 * 本件在**服务层**补这一次点名：走同一套票务（同签票口、同唤醒端口、同票据日志），
 * 票面提示带上该池可领的排队任务 —— 认领的裁决仍在 A1（claimPullTask），票不越权。
 *
 * 语义有界（逐条钉死）：
 *   ① **只在「这一拍一个人都没被叫」时补**（decide 产出过计划就不补 —— 池唤醒补的是
 *      「池里还有活、这一拍却零 wake 事件」那种空转，不是给正常派单再加一道叫醒）；
 *   ② 一拍最多 `maxPerTick` 张（缺省 {@link DEFAULT_POOL_WAKE_MAX_PER_TICK}）——
 *      防止一拍把整池叫醒（池级唤醒节流 `poolWakeIntervalMs` 之外的第二道保险）；
 *   ③ 只点名**有空闲车道**的池（车道全忙不叫 —— 叫了也没人接）；
 *   ④ 票面提示只带该池的候选任务；worker 领不到那条就按 A1 的 next_candidate 走。
 */
export const DEFAULT_POOL_WAKE_MAX_PER_TICK = 1;

/**
 * 拉取保留槽（拉取式运营件 · ②）：每个池给**拉取式**保底留的并发位。
 *
 * **R4 起这一件落在 core 的池容量门里**（`src/core/dispatch/match.ts` 的 `poolCapacityLimitFor`）：
 *   C = 池的总容量（策略 `pools.*.concurrency`，口径不变）、N = 保留槽数（缺省 1，可配 0 关闭）；
 *   **派单式（push）只能用 C−N**（份额让位给保留槽），**拉取式（pull）用满 C**。
 * 服务层只**读**出 N 递给 core（纯读口）—— 不再改策略。
 *
 * why 服务层不再改策略（R4 相对上一单的关键改动）：上一单的 `withPullReserveSlots`
 *   一边读一边**兼写**策略（把 N 加进每个池的 concurrency）⇒ 那不是「保留」，是「扩容」：
 *   池的总容量口径被悄悄改掉（派单式与拉取式都能用到那 N 个位），而且它放松了既有
 *   「池满 ⇒ 这一拍不派」的判据（core 的 `pool_full` 硬门）⇒ 保留槽只能做成显式开。
 *   改成 core 自己按「C−N」判之后：拉取式那一侧的尺子**逐字不变**（既有断言照旧成立），
 *   保留槽才敢**缺省 1**。
 *
 * 读口与缺省值的唯一出处：`core/dispatch-policy/pull-reserve.ts`（`pullReserveSlotsOf` /
 *   `DEFAULT_PULL_RESERVE_SLOTS`）—— 判据只有一处（LAW-5 契约单一事实源）。
 */
export { DEFAULT_PULL_RESERVE_SLOTS, pullReserveSlotsOf };

/** {@link parseWakeSwitch} 的结果（形状照 openclaw exec 开关的解析）。 */
export type WakeSwitchParseResult =
  | { readonly ok: true; readonly enabled: boolean }
  | { readonly ok: false; readonly error: string };

/**
 * 解析 `STRATIX_DISPATCH_WAKE`（**纯函数**，不读环境 —— 取值由调用方传进来）：
 * 缺省 / 空白 / `1` ⇒ 开（FIX4b · R3-01：真唤醒是缺省产品路径，openclaw 通道真起进程；
 * 其它通道在 adapter 里如实回 channel_not_supported）；`0`（首尾空白不计）⇒ 显式关（日志实现）；
 * 其它 ⇒ 失败（错误文案只说规则，**不回显取值**），按关跑。
 * why 写歪的取值仍然按关：这是「起不起真 worker 进程」的形态开关，`true` / `yes` 这类写法各人理解不一；
 * 认错了就是把长跑进程悄悄放出来。拿不准的取值一律不当「开」并告警 —— 缺省开扩大的是「没表态」的情形，
 * 不是「表了态但写歪」的情形。
 */
export function parseWakeSwitch(value: string | undefined): WakeSwitchParseResult {
  if (value === undefined || value.trim().length === 0) return { ok: true, enabled: true };
  const trimmed = value.trim();
  if (trimmed === '1') return { ok: true, enabled: true };
  if (trimmed === '0') return { ok: true, enabled: false };
  return {
    ok: false,
    error: '开关取值非法 —— 只许 1（开）/ 0（关）；不设或留空 = 开（缺省真唤醒）',
  };
}

/**
 * 池唤醒计划的入参（纯计算用；IO 全在外面）。
 */
export interface PoolWakeInput {
  /** 当前副本的全部任务（排队 + 在办）。 */
  readonly tasks: readonly CharacterTask[];
  /** 能力登记表（A0）—— 车道（并发位）与池归属的唯一出处。 */
  readonly registry: readonly CapabilityRecord[];
  /** 此刻生效的策略（A2；含拉取保留槽的那份）。 */
  readonly policy: DispatchPolicy;
  /** 已知池名（策略与登记表里出现过的那些）。 */
  readonly knownPools: readonly string[];
  /** 这一拍已经有唤醒计划的池（这些池不再补 —— 已有计划的车道不重复叫）。 */
  readonly plannedPools: ReadonlySet<string>;
  /** 占着车道的并发位（认领持有中的拉取活 + 没消费的唤醒票）。 */
  readonly busyWorkers: ReadonlySet<string>;
  /**
   * 各池此刻的容量与占用（容量 = 策略容量 + 拉取保留槽；占用 = 在办的拉取活 + 没消费的票）。
   * 池满（占用 ≥ 容量）⇒ 不补池唤醒 —— 池唤醒与 decide() 的池容量门**同一把尺**，
   * 免得叫醒一个位都进不去的车道。保底位（保留槽）让「池满」这件事往后挪一位。
   */
  readonly poolLoad?: ReadonlyMap<
    string,
    { readonly capacity: number; readonly inFlight: number; readonly throttledUntil: number }
  >;
  /** 一拍最多补几张（≤0 = 不补）。 */
  readonly maxCount: number;
  /** 现在时刻（判池级唤醒节流用；调用方传进来 ⇒ 本函数零时钟）。 */
  readonly now: number;
}

/**
 * 池唤醒的计划（**纯函数**：同一输入同一份输出；零 IO、零时钟）。
 *
 * 触发条件（逐条）：① 拉取池非空（有一条 queued 的拉取式任务）；
 * ② 该池**这一拍没有唤醒计划**；③ 该池有**空闲车道**（没有占着的并发位）；
 * ④ 该池**还有容量**（占用 < 容量 —— 与 decide() 的池容量门同一把尺）、且**没被池级唤醒节流**
 *     （刚叫醒过的池这一拍不再叫 —— 与 decide() 的池节流同一把尺）；
 * ⑤ 有一条排队拉取任务的池次序里含这个池（点名得是它真能领的池）。
 *
 * 调用方（服务层）另外钉了一道：**这一拍已经点过名（decide 产出过计划）就不补** ——
 * 池唤醒补的是「零 wake 事件」那种空转，不是给正常派单再加一道。
 *
 * why 在服务层而不是 core：池唤醒是**运营件**（票务与叫人都归服务层），
 * core 那侧只管「谁配谁」（decide）—— 本件补的是「配上了但没人被叫」的那一段。
 */
export function planPoolWakes(input: PoolWakeInput): WakePlan[] {
  if (input.maxCount <= 0) return [];
  const queued = input.tasks.filter((task) => isPullTask(task) && task.status === 'queued');
  if (queued.length === 0) return [];
  const { groups } = workerGroupsOf(input.registry);
  const plans: WakePlan[] = [];
  for (const group of groups) {
    if (plans.length >= input.maxCount) break;
    if (input.plannedPools.has(group.pool)) continue;
    const load = input.poolLoad?.get(group.pool);
    if (load && load.capacity > 0 && load.inFlight >= load.capacity) continue;
    // 池级唤醒节流（与 decide() 同一把尺）：这个池刚叫醒过 ⇒ 这一拍不再叫。
    if (load && load.throttledUntil > input.now) continue;
    const slot = group.slots.find((item) => !input.busyWorkers.has(item.id));
    if (!slot) continue;
    const candidate = queued.find((task) => {
      const pools = prepareTaskPools(task, input.registry, {
        policy: input.policy,
        knownPools: input.knownPools,
      });
      return pools.order.includes(group.pool);
    });
    if (!candidate) continue;
    plans.push({
      taskId: candidate.id,
      alternatives: [],
      hints: [candidate.id],
      worker: { id: slot.id, capabilityKey: group.capabilityKey, pool: group.pool },
      probe: false,
      requireReview: false,
      score: 0,
    });
  }
  return plans;
}

/**
 * 真正叫醒 worker 的端口（缺省实现见文件头）。返回 `{ channel }` = 真的起了 worker（B05b 的
 * 真唤醒 adapter）；返回 void = 日志实现。泵只按「有没有 channel」决定要不要记 `task.wake_spawned`。
 */
export type DispatchPumpWake = (
  plan: WakePlan,
  ticket: IssuedWakeTicket
) => void | { readonly channel: string } | Promise<void | { readonly channel: string }>;

/**
 * 任务流水线写口（@since task_1798725039410_7 · 跨副本合同修订回路）——
 *   「把这份 pipeline 落到这条任务上」（哪本副本由写口自己按任务归属判）。
 */
export type PipelineWriter = (task: CharacterTask, pipeline: TaskPipeline) => void;

/** 泵依赖的外部读口 / 写口（都可注入；带缺省的三项由数据目录推出来）。 */
export interface DispatchPumpPorts {
  /** 世界态里的任务（排队 + 在办）与编组任务。 */
  readonly getState: () => {
    readonly tasks?: readonly CharacterTask[];
    readonly missions?: readonly MissionView[];
  };
  /** A1 的签票口（组合根递 taskService.issueWakeTicket —— 与认领入口是同一个票台）。 */
  readonly issueWakeTicket: (input: {
    readonly workerId: string;
    readonly taskHints: readonly string[];
    readonly ttlMs?: number;
    /** 票绑定的任务（SAC FIX5 · R4-01）：计划点名的那条首选任务；认领入口按它校验回执。 */
    readonly bindTaskId?: string;
  }) => IssuedWakeTicket;
  /** 限流熔断器的只读快照（taskService.rateLimitSnapshot）。缺省 = 没有通道在报错。 */
  readonly rateLimitSnapshot?: () => PumpBreakerSnapshot;
  /** 现在生效的策略（A2）。缺省 = `<dataDir>/dispatch-policy.json`（每拍读一次，不缓存）。 */
  readonly readPolicy?: () => DispatchPolicy;
  /** 能力登记表（A0）。缺省 = `<dataDir>/capability-registry.json`（每拍读一次，不缓存）。 */
  readonly readRegistry?: () => readonly CapabilityRecord[];
  /**
   * 回合收尾裁决口（SAC FIX4b · R3-02）：真唤醒起的 worker 进程退出且没留显式结局时，
   * 泵代它调这一口（taskService.endPullTaskRound ⇒ failed + worker_exited_without_result）。
   * 结构化类型（不 import task-service）：组合根递 `executionLoop.endPullTaskRound` 即可。
   * `claimEpoch` 必带（SAC FIX5 · R4-03，fencing 必选）：从 {@link recallConsumedWakeTicket} 召回的
   * 认领 epoch —— 上一轮被重新认领过的，按过期轮归档（kept / stale_round），不误伤新 worker 的在办。
   * 不给这一口 ⇒ 退出上报退化为只移除在跑登记（B05b 的旧行为）。
   */
  readonly endPullTaskRound?: (request: {
    readonly taskId: string;
    readonly outputTail: string;
    readonly claimEpoch: number;
  }) => unknown;
  /**
   * 票据召回口（SAC FIX5 · R4-03）：按票 secret 找回已消费的唤醒票（含换过任务后留档的），
   * 退出上报据此拿回这一轮起跑时的认领 epoch（票消费时记下的 `consumedEpoch`）与
   * **票实际换来的那条任务**（`consumedForTaskId`，SAC FIX6 · N1）—— 泵签的票默认带备选，
   * 首选领不到时认领入口合法换成备选，退出上报必须绑定换来的那条（epoch 也是它的），
   * 不能拿计划点名的首选张冠李戴（MCP 结果路径同一把尺，task-service.resolvePullResultHolder）。
   * 结构化类型：组合根递 `executionLoop.recallConsumedWakeTicket`。
   * 召不回（票没消费过 / 票台上没这张）⇒ null：没有起跑过的回合，退出上报不代收尾（记日志跳过）。
   */
  readonly recallConsumedWakeTicket?:
    | ((secret: string) => {
        readonly consumedEpoch?: number;
        readonly consumedForTaskId?: string;
      } | null)
    | undefined;
  /**
   * 链读口（SAC E16 · 会话衔接）：任务的在档链记录（没有链 ⇒ undefined）。
   * 结构化类型（不 import 任务服务）：组合根递「读 store 世界态里那条任务的 link 字段」。
   * 与 {@link setTaskLink} **成对**：两口齐备 adapter 才启用链层（判定 + 结算落账）；
   * 缺省 = 不接，adapter 退回 E14 的纯池级决策（既有测试与不接链的部署不受扰）。
   */
  readonly getTaskLink?: (taskId: string) => TaskLinkRecord | undefined;
  /** 链写口（SAC E16）：结算位的链推进（轮数 / 分数 / 凭证）与关链；组合根负责 store + 落库 + 投影同步。 */
  readonly setTaskLink?: (taskId: string, link: TaskLinkRecord) => void;
  /**
   * 分数信号读口（SAC E16）：goal 轨迹的最新一行（分数 + 行时刻指纹 `at`）。
   * 组合根递 goal-service 的 readLatestGoalTrailLine；缺省 = 无分数信号（链终止判据 1 永不触发）。
   */
  readonly readTaskScore?: (taskId: string) => { readonly score: number; readonly at: number } | null;
  /**
   * 提问抬升口（@since task_1797742123403_1 · 合同修订回路）：泵把工作区里的提问文件抬成一条
   * **真提问** —— 走 worker 协议里同一条记账路径（askPullTaskQuestion：记 task.question_asked
   * 事件、pipeline.question、阻塞的 stage = needs_copilot）⇒ 父会话在「需要你」里看得到，
   * 与 worker 直接调 stratix_task_question 的可见面**逐字同款**。
   *
   * 结构化类型（不 import task-service）：组合根递 `executionLoop.askPullTaskQuestion` 即可。
   * workerId / claimEpoch 由泵从**任务当下的认领记录**里取（提问文件落在该任务自己的工作区里
   * ⇒ 提问人就是当前持有者；没有认领记录 ⇒ 不抬升，见泵内处置）。
   *
   * 不给这一口 ⇒ 合同修订回路**不启用**（提问文件照旧被读，但只记日志不抬升 —— 绝不假装有人看见了）。
   */
  readonly askPullTaskQuestion?: (request: {
    readonly taskId: string;
    readonly workerId: string;
    readonly claimEpoch: number;
    readonly question: string;
    readonly blocking: boolean;
    readonly assumption?: string;
  }) =>
    | { readonly ok: true; readonly task_id: string }
    | { readonly ok: false; readonly code: string; readonly message: string };
  /**
   * 任务流水线写口（@since task_1797742123403_1 · 合同修订回路）：把提问挂到 pipeline 上。
   *
   * why 需要这一口：**派单式**任务（CC / DSH / minimax 通道现在真正走的那条路）没有认领 /
   *   持有概念，worker 协议那条记账路（askPullTaskQuestion）的持有校验只认 pull 任务
   *   （adjudicatePullTaskHolder 的 not_pull）⇒ 派单式任务走那条路只会被拒。
   *   而「父会话在需要你里看得到」这件事，投影读的就是 pipeline.stage = needs_copilot +
   *   pipeline.question ⇒ 派单式任务把同样形状的 pipeline 挂上去，可见面与 worker 协议那条路
   *   **逐字同款**（纯函数 pipelineAfterQuestion 共用，不另抄一份口径）。
   *
   * 结构化类型（不 import task-service）：组合根递「写 store 世界态 + 落库」那一步即可。
   */
  readonly patchTaskPipeline?: (taskId: string, pipeline: TaskPipeline) => void;
}

/** 组合根可给的泵设置（StratixServiceOptions.dispatchPump 与这里同一个形状）。 */
export interface DispatchPumpSettings {
  /** 节拍间隔（毫秒；缺省 10 秒）。 */
  readonly intervalMs?: number;
  /** 泵的可调项（缺省见 core/dispatch/pump.ts 的 DEFAULT_PUMP_TUNING；池唤醒间隔缺省 = 节拍的九成）。 */
  readonly tuning?: Partial<PumpTuning>;
  /**
   * 池唤醒的配置面（**缺省关，显式开**；拉取式运营件 ①）：车道空着且拉取池非空、
   * 而这一拍一个人都没被叫时，泵**额外**点名一次（发唤醒票 + 叫人）——
   * 补的是「池里还有活、这一拍却零 wake 事件」的那种空转。
   * `enabled = true` 才开（默认关是为了既有泵行为逐字不变）；`maxPerTick` 限一拍最多几张
   * 池唤醒票（缺省 {@link DEFAULT_POOL_WAKE_MAX_PER_TICK}）。
   */
  readonly poolWake?: {
    readonly enabled?: boolean;
    readonly maxPerTick?: number;
  };
  /**
   * 拉取保留槽（拉取式运营件 ②；**缺省 1**，可配 0 关闭）：
   * 每个池给拉取式保底留的并发位 —— 池容量门按「派单式 C−N」判（core/dispatch/match.ts 的
   * `poolCapacityLimitFor`）：派单式（push）只能用 C−N，拉取式（pull）用满 C。
   * **没给 = 读策略里的 `pullReserveSlots`（策略里也没写 = 缺省 1）**；显式给 0 = 关闭保留
   * （派单式与拉取式同用 C，逐字回到旧口径）。
   */
  readonly pullReserveSlots?: number;
  /** 唤醒 worker 的实现（缺省按 `STRATIX_DISPATCH_WAKE` 开关切：关 = 只打日志并记事件；开 = 真唤醒 adapter）。 */
  readonly wake?: DispatchPumpWake;
  /**
   * 环境读口（SAC B05b；缺省 process.env）—— 开关 `STRATIX_DISPATCH_WAKE` 从这里读，
   * 注入它是为了让单测不碰进程级环境变量（同 wiring 测试的 withPumpSwitch 先例）。
   */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /**
   * **跨副本任务读口**（@since task_1798725039410_7 · 合同修订回路的跨副本闭环）——
   *   按各副本镜像聚合取任务（live store 之外的那条任务只在这里）。
   *
   * why 需要它：泵的合同修订回路要处理「worker 在**world 工作区**里提问」这件事，
   *   而 world 那条任务不在活动副本的 live store 里（store 一次只装一本副本的实体）
   *   ⇒ 泵只读 live store 就永远看不见这条提问（worker 等回执等到超时）。
   *
   * why 放在**设置**而不是端口：端口那组是组合根在 service 侧现搭的（那张单子里
   *   组合根文件不在合同内）；设置这一组由 boot 侧递进来，跨副本读口在这里接得上。
   *   缺省 = 不挂 ⇒ 泵只看 live store（既有行为逐字不变）。
   */
  readonly readInstanceTasks?: () => readonly CharacterTask[];
  /**
   * **跨副本任务流水线写口**（@since task_1798725039410_7）：那条任务不在活动副本的
   *   live store 里时，把 pipeline（提问位 / 清位）写到**它所属副本的镜像桶**。
   *
   * why 必须有：提问位（needs_copilot + question）是「父会话看没看见提问」「裁决过没有」
   *   两处判据的**唯一**事实源（pendingBlockingQuestionOfTask）—— 写不进它所属副本，
   *   跨副本的提问就永远挂着、回执也永远收不了口。
   */
  readonly writeInstanceTaskPipeline?: (taskId: string, pipeline: TaskPipeline) => void;
  /**
   * 真唤醒用的子进程工厂（SAC B05b；缺省 = Linux bwrap PID namespace 包裹的直接 spawn，
   * 非 Linux 可见降级直跑 —— 与执行环同一回收边界）。开关关或显式给了 `wake` 时不起作用。
   */
  readonly wakeProcessFactory?: ProcessFactory;
  /** 真唤醒的启动确认窗口毫秒（SAC B05b；缺省 1000）。 */
  readonly wakeStartupConfirmMs?: number;
  /** 事件外送口（缺省只进泵自己的事件环）。 */
  readonly onEvent?: (event: DispatchPumpEvent) => void;
  /**
   * 派单失配（unmatched）清单的进程内收件箱（@since task_1797204510300_27）——
   * 缺省 = 进程内那一份（core/needs-you/unmatched-inbox.ts；needs-you 的「需要你」投影从那儿读）。
   * 注入是为了让单测不碰进程内那份（产品路径走缺省）。
   */
  readonly unmatchedInbox?: UnmatchedInbox;
  /**
   * 各池本小时已花（键 = 池名；缺省不给数据 = 预算不设限）。
   * why 是端口：A2 的预算只有 `perHour` 上限，仓库里没有「谁花了多少」的记账 ⇒ 谁记账谁递进来。
   */
  readonly readSpend?: () => Readonly<Record<string, number>>;
  /** 时钟（缺省 Date.now）。 */
  readonly now?: () => number;
  /** 日志口。 */
  readonly logger?: (line: string) => void;
  /** 告警口。 */
  readonly warn?: (line: string) => void;
}

export interface DispatchPumpOptions extends DispatchPumpSettings {
  /** 数据目录：leader 租约文件 `<dataDir>/dispatch-pump-leader.json` 落在这里。 */
  readonly dataDir: string;
  readonly ports: DispatchPumpPorts;
  /** 持有者身份（缺省随机；单测注入固定值）。 */
  readonly holderId?: string;
  /** 节拍源（缺省 setInterval + unref；返回清除函数）。 */
  readonly setTimer?: (callback: () => void, intervalMs: number) => () => void;
  /** leader 租约的落盘件（缺省 = `<dataDir>/dispatch-pump-leader.json`）。 */
  readonly leaseStore?: DispatchPumpLeaseStore;
  /** 副驾事件包存档（SAC D11 ③；缺省 = `<dataDir>/copilot-events.jsonl` 的 jsonl 落盘件）。 */
  readonly copilotEvents?: CopilotEventArchive;
}

/** 一拍里签出去的唤醒计划（读口用；票的 secret 不在这里）。 */
export interface WakePlanRecord {
  readonly plan: WakePlan;
  readonly wakeTicketId: string;
  readonly wakeTicketExpiresAt: number;
  /** 唤醒端口抛错了（票已从泵的票据日志撤掉，下一拍重排）。 */
  readonly wakeFailed: boolean;
}

/** 一拍的结果。 */
export interface PumpTickReport {
  readonly at: number;
  /** 这一拍是不是 leader（持有租约才泵）。 */
  readonly leader: boolean;
  /** 租约这一拍的动作：create 建 / renew 续 / takeover 接管 / standby 等别人到期。 */
  readonly lease: 'create' | 'renew' | 'takeover' | 'standby';
  /** 不是 leader 时：对方的租约到什么时候。 */
  readonly retryAt: number | null;
  /** 这一拍的决策摘要（候选数、计划数、被各条规则挡下的计数……）；不是 leader = null。 */
  readonly decision: DecisionSummary | null;
  /** 签了票的唤醒计划（按排队次序）。 */
  readonly plans: readonly WakePlanRecord[];
  /** 这一拍等太久仍无人可领的任务。 */
  readonly unmatched: readonly UnmatchedTask[];
  /** 本拍新记的 unmatched 条数（同一任务同一原因只记一次）。 */
  readonly unmatchedNew: number;
  /** 唤醒端口抛错的次数。 */
  readonly wakeFailed: number;
  /** 各池这一拍的视图。 */
  readonly pools: readonly PoolView[];
  /** 这一拍中途出错的说明（读口 / 签票口抛了）；没出错 = null。出错不影响下一拍。 */
  readonly problem: string | null;
}

/** 读口 `GET /api/dispatch/pump` 的数据面。 */
export interface DispatchPumpSnapshot {
  readonly running: boolean;
  /** 此刻是不是 leader（上一拍持有租约）。 */
  readonly leader: boolean;
  readonly holderId: string;
  readonly intervalMs: number;
  /** 跑过的拍数（被跳过的不算）。 */
  readonly ticks: number;
  /** 因上一拍没跑完而跳过的拍数。 */
  readonly skippedTicks: number;
  /** 最近一拍；一拍没跑 = null。 */
  readonly last: PumpTickReport | null;
  /** 最近的事件（最多 MAX_PUMP_EVENTS 条，旧在前）。 */
  readonly events: readonly DispatchPumpEvent[];
}

export interface DispatchPumpService {
  /** 持有者身份（写在租约里）。 */
  readonly holderId: string;
  /** 启动定时器（幂等；停了之后不能再起）。返回这次有没有真的起。 */
  start(): boolean;
  /** 清定时器、释放租约。幂等。 */
  stop(): void;
  /** 手动触发一拍（不等定时器）。上一拍没跑完 / 已停 ⇒ 回 null。永不 reject。 */
  tick(at?: number): Promise<PumpTickReport | null>;
  /** 读口数据面。 */
  snapshot(): DispatchPumpSnapshot;
  /** 读口响应（与框架无关）：200 + `{ success: true, data }`。 */
  httpResponse(): { readonly status: 200; readonly body: { readonly success: true; readonly data: DispatchPumpSnapshot } };
}

/** 没接泵时的读口响应（与 needs-you / rate-limit 读口未附着时同一口径）。 */
export function dispatchPumpUnavailableResponse(): {
  readonly status: 503;
  readonly body: { readonly success: false; readonly error: string; readonly code: 'unavailable' };
} {
  return { status: 503, body: { success: false, error: 'dispatch pump not attached', code: 'unavailable' } };
}

const EMPTY_TASKS: readonly CharacterTask[] = [];
const PROBLEM_CODE_POINTS = 300;

function describeError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return [...text].slice(0, PROBLEM_CODE_POINTS).join('');
}

function isErrno(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === code;
}

// ============================================================================
// leader 租约的落盘件（缺省 = 数据目录上一个带到期时间的租约文件）
// ============================================================================

/** 租约怎么存（缺省是数据目录上的文件；单测可换成带夹子的）。 */
export interface DispatchPumpLeaseStore {
  read(): LeaderLeaseFile;
  /** 写一份租约。失败回 false（不抛）。 */
  write(lease: LeaderLease, action: 'create' | 'renew' | 'takeover'): boolean;
  /** 释放：只有租约是 holderId 的才删。 */
  release(holderId: string): void;
}

function readLeaseFile(target: string): LeaderLeaseFile {
  let text: string;
  try {
    text = fs.readFileSync(target, 'utf8');
  } catch (error) {
    return isErrno(error, 'ENOENT') ? { state: 'absent' } : { state: 'corrupt' };
  }
  try {
    const lease = parseLeaderLease(JSON.parse(text));
    return lease === null ? { state: 'corrupt' } : { state: 'held', lease };
  } catch {
    return { state: 'corrupt' };
  }
}

/**
 * 数据目录上的租约文件 `<dataDir>/dispatch-pump-leader.json`。
 * 建（create）用 `wx`（已存在就失败 —— 两个进程同一瞬间都看到「没主」时只有一个建得成）；
 * 续与接管用同目录临时文件 + rename（不留半截 JSON）。读不出来按「坏了」报（接管前先回读确认）。
 */
export function createFileLeaseStore(dataDir: string): DispatchPumpLeaseStore {
  const target = path.join(dataDir, LEADER_LEASE_FILE);
  return {
    read: () => readLeaseFile(target),
    write(lease, action) {
      const body = `${JSON.stringify(lease)}\n`;
      const temporary = `${target}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
      try {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        if (action === 'create') {
          fs.writeFileSync(target, body, { flag: 'wx' });
        } else {
          fs.writeFileSync(temporary, body, { flag: 'wx' });
          fs.renameSync(temporary, target);
        }
        return true;
      } catch {
        try {
          fs.unlinkSync(temporary);
        } catch {
          // 临时文件本来就没写出来（或已经 rename 走了）：没什么可清的。
        }
        return false;
      }
    },
    release(holderId) {
      const file = readLeaseFile(target);
      if (file.state !== 'held' || file.lease.holderId !== holderId) return;
      try {
        fs.unlinkSync(target);
      } catch {
        // 删不掉也没关系：租约会自己过期（TTL 到了别的进程照常接管）。
      }
    },
  };
}

// ============================================================================
// 副驾事件包存档（SAC D11 ③）
// ============================================================================

/** 副驾事件包存档的读 / 追加口（jsonl 落盘件的内存投影；组合根与测试都可注入替身）。 */
export interface CopilotEventArchive {
  /** 追加一份事件包（超容量滚动丢弃最旧；落盘失败只告警，不影响调用方）。 */
  append(packet: CopilotEventPacket): void;
  /** 取最近的 N 条，最新的在前（limit 缺省 50，收幅到容量上限）。 */
  list(options?: { readonly limit?: number }): readonly CopilotEventPacket[];
}

/**
 * 数据目录上的副驾事件包存档 `<dataDir>/copilot-events.jsonl`（SAC D11 ③）：
 * 一行一份包（JSON），**只追加**；容量上限 COPILOT_EVENTS_ARCHIVE_MAX = 500 条，超限滚动丢弃最旧
 * （未到上限走追加，到上限才整档重写 —— 事件被去重与兜底后很少发生，重写有界）。
 *
 * 懒加载：构造不碰磁盘，第一次 append / list 才读档（每拍一次的 tick 不为空档付 IO）；
 * 读档的坏行跳过（parseCopilotEventPackets 计数），落盘失败只告警 —— 存档是旁路观测面，
 * 不让任务调度为一本记不上的账停下来。
 */
export function createNodeCopilotEventArchive(options: {
  readonly dataDir: string;
  readonly logger?: (line: string) => void;
}): CopilotEventArchive {
  const warn = options.logger ?? ((line: string) => console.warn(line));
  const target = path.join(options.dataDir, COPILOT_EVENTS_FILE);
  let packets: CopilotEventPacket[] | null = null;

  const ensureLoaded = (): void => {
    if (packets !== null) return;
    let content: string | null = null;
    try {
      content = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null;
    } catch (error) {
      warn(`[copilot-events] 存档读不了（按空档起）：${error instanceof Error ? error.message : String(error)}`);
    }
    packets = [...parseCopilotEventPackets(content).packets];
  };

  return {
    append(packet) {
      ensureLoaded();
      const before = packets?.length ?? 0;
      const rolled = appendCopilotEventPacket(packets ?? [], packet);
      packets = [...rolled];
      // 只有真的挤掉了旧条目（档已满还追加）才整档重写；未满上限一律走追加。
      const droppedOldest = before >= COPILOT_EVENTS_ARCHIVE_MAX;
      try {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        if (droppedOldest) {
          const body = `${rolled.map(encodeCopilotEventPacket).join('\n')}\n`;
          const temporary = `${target}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
          try {
            fs.writeFileSync(temporary, body, { flag: 'wx' });
            fs.renameSync(temporary, target);
          } catch (error) {
            try {
              fs.unlinkSync(temporary);
            } catch {
              // 临时文件本来就没写出来（或已经 rename 走了）：没什么可清的。
            }
            throw error;
          }
        } else {
          fs.appendFileSync(target, `${encodeCopilotEventPacket(packet)}\n`);
        }
      } catch (error) {
        warn(`[copilot-events] 存档落盘失败（内存里已记）：${error instanceof Error ? error.message : String(error)}`);
      }
    },
    list(reading) {
      ensureLoaded();
      return latestCopilotEventPackets(packets ?? [], reading?.limit ?? COPILOT_EVENTS_DEFAULT_LIMIT);
    },
  };
}

// ============================================================================
// 服务
// ============================================================================

export function createDispatchPumpService(options: DispatchPumpOptions): DispatchPumpService {
  const now = options.now ?? ((): number => Date.now());
  const logger = options.logger ?? ((): void => {});
  const warn = options.warn ?? ((line: string): void => console.warn(line));
  const holderId = options.holderId ?? `pump-${process.pid}-${randomUUID().slice(0, 8)}`;
  const intervalMs =
    options.intervalMs !== undefined && Number.isFinite(options.intervalMs) && options.intervalMs > 0
      ? options.intervalMs
      : DEFAULT_PUMP_INTERVAL_MS;
  if (options.intervalMs !== undefined && intervalMs !== options.intervalMs) {
    warn(`[dispatch-pump] 节拍间隔不合法（${String(options.intervalMs)}），改用缺省 ${DEFAULT_PUMP_INTERVAL_MS} 毫秒`);
  }
  const tuning: PumpTuning = {
    ...DEFAULT_PUMP_TUNING,
    ...options.tuning,
    poolWakeIntervalMs:
      options.tuning?.poolWakeIntervalMs ?? Math.max(1, Math.floor(intervalMs * 0.9)),
  };
  // ---- 拉取式运营件（①池唤醒 / ②拉取保留槽）的配置面（缺省见上面两个常量）——
  // 缺省**关**：池唤醒是补「零 wake 事件」那种空转的运营件，默认打开会让正常派单路径
  //   多叫醒车道（既有泵行为逐字不变是硬要求）⇒ 显式 `poolWake.enabled = true` 才开。
  const poolWakeEnabled = options.poolWake?.enabled === true;
  const poolWakeMaxPerTick = Math.max(
    0,
    Math.floor(options.poolWake?.maxPerTick ?? DEFAULT_POOL_WAKE_MAX_PER_TICK),
  );
  // 拉取保留槽（R4「派单式 C−N」口径）：**缺省 1**，可配 0 关闭。
  //   缺省 1 现在是安全的 —— 保留槽不再改池容量（上一单那个「兼写」已退成纯读口）：
  //   它只让**派单式**少用 N 个位（份额让位给保留槽），拉取式那一侧的尺子逐字不变
  //   ⇒ 既有「池满 ⇒ 这一拍不派」的判据（core 的 pool_full 硬门）照旧成立。
  //   覆盖值留 undefined 时读策略里的 `pullReserveSlots`（策略里也没写 = 缺省 1）；
  //   解析在 core/dispatch-policy/pull-reserve.ts（纯读口，唯一出处）。
  const pullReserveSlots = options.pullReserveSlots;
  const ttlMs = leaderLeaseTtlMs(intervalMs);
  const leaseStore = options.leaseStore ?? createFileLeaseStore(options.dataDir);
  // ---- 缺省 wake 的开关（SAC B05b）：显式注入优先；没注入按 STRATIX_DISPATCH_WAKE 切 ----
  const env = options.env ?? process.env;
  const parsedWake = parseWakeSwitch(env[DISPATCH_WAKE_ENV_VAR]);
  if (!parsedWake.ok) {
    warn(`[dispatch-pump] ${DISPATCH_WAKE_ENV_VAR} 配置无效，唤醒按缺省日志实现运行：${parsedWake.error}`);
  }
  const wakeEnabled = parsedWake.ok && parsedWake.enabled;
  const logOnlyWake: DispatchPumpWake = (plan) => {
    logger(
      `[dispatch-pump] 唤醒 worker=${plan.worker.id} 任务=${plan.taskId}` +
        `（备选 ${plan.alternatives.length > 0 ? plan.alternatives.join('、') : '无'}）` +
        `${plan.probe ? '【半开探活】' : ''}`
    );
  };
  const wake: DispatchPumpWake = options.wake ?? (wakeEnabled ? createWakeAdapter({
    dataDir: options.dataDir,
    factory: options.wakeProcessFactory ?? createNodeProcessFactory({ pidNamespace: true }),
    getTask: (taskId) => options.ports.getState().tasks?.find((task) => task.id === taskId),
    // usage 账（SAC L2）：班次收尾的 usage 事件落 `<dataDir>/usage/YYYY-MM-DD.jsonl`。
    // append 内部自吞错误只 warn —— 记账失败不绑架唤醒主路径。
    onShiftUsage: createUsageLedger({ dataDir: options.dataDir, warn }).append,
    // 链层三口（SAC E16）：两口齐备才传（adapter 的链层按「读 + 写都在」启用）；
    // 分数口独立可选（没有 = 无分数信号，链只按换思路关链）。
    ...(options.ports.getTaskLink !== undefined && options.ports.setTaskLink !== undefined
      ? { getTaskLink: options.ports.getTaskLink, setTaskLink: options.ports.setTaskLink }
      : {}),
    ...(options.ports.readTaskScore !== undefined
      ? { readTaskScore: options.ports.readTaskScore }
      : {}),
    ...(options.wakeStartupConfirmMs !== undefined
      ? { startupConfirmMs: options.wakeStartupConfirmMs }
      : {}),
    ...(options.logger ? { logger: options.logger } : {}),
    ...(options.ports.endPullTaskRound !== undefined
      ? {
          // 进程退出有人管（SAC FIX4b · R3-02）：worker 没留显式结局就退出 ⇒ 泵代它收尾。
          // 已显式 complete/fail / 提问挂起 / 被重新认领的，裁决口自己会回 kept（不误伤）。
          // fencing 必选（SAC FIX5 · R4-03）：claimEpoch 从票里召回（票消费时记下的认领 epoch）——
          // 召不回（worker 压根没认领）⇒ 没有起跑过的回合可收尾，跳过并记日志（任务下一拍自然重排）。
          // secret 只作召回的键，不进日志。
          onProcessExit: (info: WakeProcessExitInfo): void => {
            const recalled = options.ports.recallConsumedWakeTicket?.(info.wakeTicketSecret) ?? null;
            const claimEpoch = recalled?.consumedEpoch;
            if (claimEpoch === undefined) {
              logger(
                `[dispatch-pump] worker 进程退出 任务=${info.taskId} worker=${info.workerId} exit=${info.exitCode}` +
                  ` 无已消费的唤醒票（worker 没认领过）：没有可收尾的回合，跳过`
              );
              return;
            }
            // 退出上报绑定「票实际换来的那条任务」（SAC FIX6 · N1）：泵签的票默认带备选，
            // 首选领不到时认领入口合法换成备选并消费票 —— epoch 与 consumedForTaskId 都是
            // 票消费时记下的（同一条任务的），而 info.taskId 只是计划点名的**首选**。
            // 拿首选上报会认错任务：首选若已被别人认领，别人在办的任务会被误判
            // worker_exited_without_result；真正在办的备选反而永远没人收尾（租约过期挂在 running）。
            // 与 MCP 结果路径同一把尺（resolvePullResultHolder：这张票换来了哪条，就只对哪条生效）。
            const endedTaskId = recalled?.consumedForTaskId ?? info.taskId;
            const outcome = options.ports.endPullTaskRound?.({
              taskId: endedTaskId,
              outputTail: info.outputTail,
              claimEpoch,
            }) as { readonly action?: string } | undefined;
            logger(
              `[dispatch-pump] worker 进程退出 任务=${endedTaskId} worker=${info.workerId} exit=${info.exitCode}` +
                ` epoch=${claimEpoch}` +
                ` 收尾=${outcome && typeof outcome === 'object' && outcome.action === 'failed' ? 'failed(无结局)' : 'kept(已有结局/提问挂起/过期轮)'}` +
                `${endedTaskId !== info.taskId ? `（票由首选 ${info.taskId} 合法换成备选，上报绑定实际认领的备选）` : ''}`
            );
          },
        }
      : {}),
  }) : logOnlyWake);
  const onEvent = options.onEvent;

  const policyService =
    options.ports.readPolicy === undefined ? createDispatchPolicyService({ dataDir: options.dataDir, warn }) : null;
  const readPolicy = options.ports.readPolicy ?? ((): DispatchPolicy => policyService?.get().policy ?? defaultPolicy());
  const capabilityStore =
    options.ports.readRegistry === undefined
      ? createNodeCapabilityStore({
          dataDir: options.dataDir,
          logger: warn,
          // pool 必填（SAC FIX4b · R3-08）：缺 pool 的存量记录按策略的第一个池回填（迁移），读口告警带 pool_required。
          defaultPool: () => {
            const pools = readPolicy().pools;
            return pools === undefined ? undefined : Object.keys(pools)[0];
          },
        })
      : null;
  // 副驾事件包存档（SAC D11 ③）：懒加载落盘件 —— 构造与每拍都不碰磁盘，第一条包写入时才读档。
  const copilotEvents =
    options.copilotEvents ?? createNodeCopilotEventArchive({ dataDir: options.dataDir, logger: warn });
  // 派单失配清单的进程内收件箱（@since task_1797204510300_27）：写入方在泵侧，
  // 读方是 needs-you 的「需要你」投影（core/needs-you/unmatched-inbox.ts）。
  const unmatchedInbox = options.unmatchedInbox ?? processUnmatchedInbox();
  const readRegistry =
    options.ports.readRegistry ?? ((): readonly CapabilityRecord[] => capabilityStore?.load().records ?? []);
  const readBreaker = options.ports.rateLimitSnapshot ?? ((): PumpBreakerSnapshot => ({ channels: [], now: now() }));

  // ---- 跨拍的状态（全部有界）----
  /** 泵自己签过的票（按签发次序；过期的每拍清；上限 MAX_WAKE_TICKETS）。 */
  let tickets: PumpTicket[] = [];
  let pools: PumpState['pools'];
  let workerWakeAt: PumpState['workerWakeAt'];
  /** unmatched 去重：任务 id → 已记过的原因签名。 */
  const unmatchedSeen = new Map<string, Set<string>>();
  const events: DispatchPumpEvent[] = [];

  let clearTimer: (() => void) | null = null;
  let stopped = false;
  let ticking = false;
  let leader = false;
  let ticks = 0;
  let skippedTicks = 0;
  let last: PumpTickReport | null = null;

  const pushEvent = (event: DispatchPumpEvent): void => {
    events.push(event);
    if (events.length > MAX_PUMP_EVENTS) events.splice(0, events.length - MAX_PUMP_EVENTS);
    if (onEvent === undefined) return;
    try {
      onEvent(event);
    } catch (error) {
      warn(`[dispatch-pump] 事件外送口抛错（不影响泵）：${describeError(error)}`);
    }
  };

  const unmatchedSignature = (item: UnmatchedTask): string => `${item.reason}|${[...item.blocks].sort().join(',')}`;

  // —— 合同修订回路（@since task_1797742123403_1 · mission_1797734977554_72）——
  //   提问的进程内状态：键 = 任务号，值 = 这条提问抬到哪一步了。
  //   why 进程内而不是落盘：泵重启后从「任务事件」那份权威事实恢复状态不现实；而重复抬升的代价
  //   只是多一条事件（幂等口径），漏抬的代价是 worker 干等 ⇒ 宁重不漏。
  const contractQuestions = new Map<
    string,
    { readonly signature: string; attempts: number; raised: boolean }
  >();

  /**
   * **非法提问**的留痕预算（R2 返修补 · @since task_1797744577259_7）：键 = 任务号 + 拒绝码。
   *
   * why 要单独一份（不并进上面那份抬升状态）：两份状态管的不是一回事 —— 上面那份记「这条提问抬到
   *   哪一步了」（去重 + 有界重试），这份记「这个非法提问被拒了几次」（留痕预算）。并成一份会让
   *   「提问被拒 → worker 修好 → 同一提问重新抬升」丢上去重状态（同一提问被抬两次）。
   *
   * why 必须有界：提问文件是 **worker 写的**，泵不替人删证据（文件留着不动）⇒ 一个写坏的文件会
   *   一直躺在盘上 ⇒ 若每拍都写一行留痕 + 报一次警，这条 jsonl 与告警流就是**无界增长**
   *   （10 秒一拍 ⇒ 一天 8,640 行/条任务）⇒ 真告警被淹掉、审计文件撑大（性能硬约束：数据不许无限长）。
   *
   * 口径与「抬升被拒」那条路同款：同一个拒绝码最多留 MAX_CONTRACT_QUESTION_ATTEMPTS 段，到顶就
   *   静默（审计里已经查得到「问过、被拒过」）；换一个拒绝码 = 新的一段，重新计预算。
   */
  const contractQuestionRejections = new Map<string, number>();

  /** 一条提问的去重签名（问题原文 + 所请路径：同一条问题改一次路径就是新的一条）。 */
  const contractQuestionSignature = (question: ContractQuestion): string =>
    `${question.question}\u0000${question.requestedPaths.join(',')}`;

  /**
   * 合同修订回路的轮询（@since task_1797742123403_1）：工作区里有提问文件 ⇒ 抬升 + 等裁决。
   *
   * 三段：
   *   ① 拾取：读 `<工作区>/.stratix-scratch/contract-question.json`（提问人 = 当前认领持有者）；
   *   ② 抬升：走 askPullTaskQuestion（worker 协议同一条记账路径）⇒ 父会话在「需要你」里看得到；
   *   ③ 回执：合同此刻的写范围已覆盖所请路径 ⇒ 写 `contract-answer.json`（worker 读到就继续干）。
   *
   * 失败处置一律**不打断这一拍**（旁路口径，与副驾事件包落盘同款）：读不到登记册 / 文件读不出来 /
   * 抬升被拒 ⇒ 告警 + 留痕，下一拍再来。
   */
  /**
   * 合同修订回路的**任务读面**（跨副本 @since task_1798725039410_7）：
   *   live store 的任务 + 各副本镜像桶里的任务（**live 赢** —— 活动副本零漂移）。
   *
   * why 需要它：world 工作区里那条任务不在活动副本的 live store 里 ⇒ 泵只读 live store
   *   就看不见那条提问（worker 等回执等到超时）。跨副本取数**不切副本**（不用 project.enter）。
   */
  const readContractTasks = (): readonly CharacterTask[] => {
    const live = options.ports.getState().tasks ?? [];
    const extra = options.readInstanceTasks?.() ?? [];
    if (extra.length === 0) return live;
    const liveIds = new Set(live.map((task) => task.id));
    return [...live, ...extra.filter((task) => !liveIds.has(task.id))];
  };

  const pollContractQuestions = async (at: number): Promise<void> => {
    const ask = options.ports.askPullTaskQuestion;
    const patchPipeline = options.ports.patchTaskPipeline;
    // 回路没接线（三个口都没有）⇒ 一拍都不多做（零行为变更：不读盘、不抬升、不告警）。
    // why 看三个口而不是一个：拉取式任务走 worker 协议那条口，派单式任务走 pipeline 写口，
    //   跨副本任务走「按副本写 pipeline」那条口 —— 只接了一个也照样能服务对应形态的任务。
    if (ask === undefined && patchPipeline === undefined && options.writeInstanceTaskPipeline === undefined) {
      return;
    }
    /**
     * 任务流水线写口（跨副本 @since task_1798725039410_7）：
     *   任务在活动副本的 live store 里 ⇒ 走既有端口（落库同源）；
     *   不在（别的副本那条）⇒ 写**它所属副本的镜像桶**（组合根接的跨副本写口）。
     */
    const writePipeline: PipelineWriter | undefined =
      patchPipeline === undefined && options.writeInstanceTaskPipeline === undefined
        ? undefined
        : (task, pipeline) => {
            const live = options.ports.getState().tasks?.some((item) => item.id === task.id) ?? false;
            if (!live && options.writeInstanceTaskPipeline !== undefined) {
              options.writeInstanceTaskPipeline(task.id, pipeline);
              return;
            }
            patchPipeline?.(task.id, pipeline);
          };
    const tasks = readContractTasks();
    if (tasks.length === 0) return;
    const byId = new Map(tasks.map((task) => [task.id, task]));
    let entries: readonly TaskWorkspaceRegistryEntry[];
    try {
      entries = await readTaskWorkspaceRegistry(options.dataDir);
    } catch (error) {
      warn(`[dispatch-pump] 读工作区登记册失败（合同修订回路本拍跳过）：${describeError(error)}`);
      return;
    }
    for (const entry of entries) {
      // 只有「活着的」工作区才可能有提问（retained / recycled / reclaimed 的工作区不再接活）。
      if (entry.state !== 'active') continue;
      const task = byId.get(entry.taskId);
      if (task === undefined || task.status !== 'running') continue;
      await pollOneContractQuestion(entry, task, ask, writePipeline, at);
    }
  };

  /**
   * 把一条提问抬进任务记录（@since task_1797742123403_1 · 合同修订回路）。
   *
   * 两条路，按任务形态分：
   *   · 拉取式任务（source = pull）⇒ 走 worker 协议那条记账路径（askPullTaskQuestion）：
   *     持有校验（只有当前认领持有者能问）+ 会话事件（task.question_asked）+ pipeline；
   *   · 派单式任务（source ≠ pull）⇒ 直接把提问挂到 pipeline（pipelineAfterQuestion）。
   *
   * why 派单式任务不走 worker 协议那条路：那条路的持有校验只认 pull 任务
   *   （adjudicatePullTaskHolder 的 not_pull）⇒ 硬走只会拿到「不是拉取式任务」的拒。
   *   而派单式任务恰恰是 CC / DSH / minimax 通道现在真正走的那条路 —— 那正是本单要救的现场。
   *
   * why 两条路的父会话可见面一致：「需要你」投影读的就是 pipeline.stage = needs_copilot +
   *   pipeline.question（core/needs-you/needs-you-summary.ts 的 questionDrafts，**不看** source）
   *   ⇒ 挂上同样形状的 pipeline，父会话看到的条目逐字同款（同一个 kind：task_question）。
   */
  const raiseContractQuestion = (
    task: CharacterTask,
    question: ContractQuestion,
    ask: DispatchPumpPorts['askPullTaskQuestion'],
    writePipeline: PipelineWriter | undefined,
    at: number,
  ): { readonly ok: true } | { readonly ok: false; readonly code: string; readonly message: string } => {
    if (isPullTask(task)) {
      if (ask === undefined) {
        return {
          ok: false,
          code: 'internal_error',
          message: '本进程没有 worker 协议提问口（合同修订回路没接线）',
        };
      }
      const claim = task.claim;
      if (claim === undefined) {
        // 没有认领记录 ⇒ 这条任务当下没人持有 ⇒ 不抬升（worker 协议那把尺：持有才生效）。
        return {
          ok: false,
          code: 'task_not_held',
          message: '拉取式任务没有认领记录：没人持有，这条提问不成立',
        };
      }
      return ask({
        taskId: task.id,
        workerId: claim.workerId,
        claimEpoch: claim.epoch,
        question: question.question,
        blocking: question.blocking,
        ...(question.assumption !== undefined ? { assumption: question.assumption } : {}),
      });
    }
    if (writePipeline === undefined) {
      return {
        ok: false,
        code: 'internal_error',
        message: '本进程没有任务流水线写口（合同修订回路没接线）',
      };
    }
    writePipeline(
      task,
      pipelineAfterQuestion(
        task.pipeline,
        {
          text: question.question,
          ...(question.assumption !== undefined ? { assumption: question.assumption } : {}),
          askedAt: at,
        },
        question.blocking,
      ),
    );
    return { ok: true };
  };

  /** 一条工作区里的提问：抬升 + 等裁决回执。 */
  const pollOneContractQuestion = async (
    entry: TaskWorkspaceRegistryEntry,
    task: CharacterTask,
    ask: DispatchPumpPorts['askPullTaskQuestion'],
    writePipeline: PipelineWriter | undefined,
    at: number,
  ): Promise<void> => {
    const read = await readContractQuestion(entry.directory, task.id);
    if (!read.ok) {
      if (read.code === 'absent') {
        // 没有提问文件：提问收口了（或还没人问）⇒ 这条状态不留（下一条新提问能重新抬升）。
        contractQuestions.delete(task.id);
        // 非法提问的留痕预算也一并清掉（同一个任务号下的每一段都清）⇒ 状态表只留「活着的」任务。
        for (const key of [...contractQuestionRejections.keys()]) {
          if (key.startsWith(`${task.id}\u0000`)) contractQuestionRejections.delete(key);
        }
        return;
      }
      // 非法提问：不抬升、留痕、告警（文件留着不动 —— 留给人看，别替人删证据）。
      //
      // why 留痕与告警都有界（R2 返修补的真 bug）：文件留着不动 ⇒ 写坏的文件会一直躺在盘上 ⇒
      //   每拍都写一行留痕 + 报一次警就是无界增长（一天 8,640 行/条任务）⇒ 真告警被淹掉。
      //   口径与「抬升被拒」同款：同一个拒绝码最多留 MAX_CONTRACT_QUESTION_ATTEMPTS 段，到顶静默。
      const rejectKey = `${task.id}\u0000${read.code}`;
      const attempts = (contractQuestionRejections.get(rejectKey) ?? 0) + 1;
      if (attempts > MAX_CONTRACT_QUESTION_ATTEMPTS) return;
      contractQuestionRejections.set(rejectKey, attempts);
      warn(`[dispatch-pump] 合同提问不合法（任务=${task.id}）：${read.code} —— ${read.message}`);
      await appendContractQuestionAudit(options.dataDir, task.id, {
        version: 1,
        taskId: task.id,
        at,
        outcome: 'rejected',
        code: read.code,
        detail: read.message,
        attempts,
      });
      return;
    }

    const question = read.question;
    const signature = contractQuestionSignature(question);
    const known = contractQuestions.get(task.id);
    const sameQuestion = known !== undefined && known.signature === signature;
    const alreadyRaised = sameQuestion && known.raised;
    const exhausted = sameQuestion && !known.raised && known.attempts >= MAX_CONTRACT_QUESTION_ATTEMPTS;

    // ② 抬升（新提问，或同一条还没抬成功）。
    if (!alreadyRaised && !exhausted) {
      const outcome = raiseContractQuestion(task, question, ask, writePipeline, at);
      if (outcome.ok) {
        contractQuestions.set(task.id, {
          signature,
          attempts: (sameQuestion ? known.attempts : 0) + 1,
          raised: true,
        });
        pushEvent({
          type: 'task.contract_question_raised',
          at,
          taskId: task.id,
          blocking: question.blocking,
          requestedPaths: question.requestedPaths,
        });
      } else {
        // 被拒（没人持有 / epoch 对不上 / 任务不在办）⇒ 留痕 + 有界重试（不无限刷屏）。
        const attempts = (sameQuestion ? known.attempts : 0) + 1;
        contractQuestions.set(task.id, { signature, attempts, raised: false });
        warn(
          `[dispatch-pump] 合同提问抬升被拒（任务=${task.id}）：${outcome.code} —— ${outcome.message}`,
        );
        await appendContractQuestionAudit(options.dataDir, task.id, {
          version: 1,
          taskId: task.id,
          at,
          outcome: 'not_raised',
          code: outcome.code,
          detail: outcome.message,
          attempts,
        });
        return;
      }
    }

    // ③ 回执：父会话裁决（stratix_task_steer 的补授权模式）已把写范围扩开 ⇒ 回执给 worker。
    //   空 requestedPaths 的 blocking 提问也走同一道裁决门：普通 instruction 清位后写 granted，
    //   grantedPaths / missingPaths 皆空，allowedPaths 只回显当前合同，不扩任何路径。
    const allowedPaths =
      entry.delivery?.allowedPaths ?? task.workspace?.delivery?.allowedPaths ?? [];
    const granted = question.requestedPaths.filter((candidate) =>
      allowedPaths.some((prefix) => matchesPathPrefix(candidate, prefix)),
    );
    const missing = question.requestedPaths.filter((candidate) => !granted.includes(candidate));
    // 时序守门（@since task_1798521783946_102 · R5 时序缺陷）：blocking 且合同还没全覆盖时，
    //   「缺路径」不等于「裁决完毕」。实证 task_1798510930750_72：泵在父会话裁决前落了 partial
    //   且被 worker 读走 ⇒ worker 顺着「只写覆盖到的那几条」走必红降级路；十分钟后父会话才
    //   steer 补授权 ⇒ granted 回执又被「文件已存在」的读法吞掉。挂起期间的真相是「还没裁决」。
    //
    //   判据单源：pendingBlockingQuestionOfTask（治理文档钦定的唯一位判据）。位被清 =
    //   父会话已经裁决过 —— stratix_task_steer 的两条受理分路（无现场的「回答」分路与
    //   有现场的续轮前清标记）都会 pipelineAfterSteerAnswer 清位；allowed_paths 补授权不清位
    //   （合同当场扩开，由下面的 granted 全覆盖路收口）。两道防误报的合取与取数口径：
    //   ① 位必须**曾被置上**（这条提问抬升成功过）——没抬成功的提问父会话根本没见过，
    //     「位不在」只是没置过，不是裁决过；
    //   ② 读**任务表的本拍现值**而非开拍快照 —— 抬升刚把位写上去（ask / pipeline 写口都落
    //     任务表），开拍抓的 task 引用是旧的，判据要对准父会话看到的那份事实。
    //   alreadyRaised 本身就含「这条提问抬升成功过」⇒ 没抬成功的提问位从没置上，
    //   「位不在」只是没置过，不造 rejected（守门③的双保险长在 positionRuled 的前提里）。
    // 跨副本（@since task_1798725039410_7）：判据读**任务表的本拍现值** —— 跨副本那条任务
    //   不在 live store 里 ⇒ 从各副本镜像聚合面取（live 赢）。读不到 ⇒ 判据按「位不在」处理
    //   （= 没置过 / 不是这条任务），不编「裁决过」。
    const raisedTask = readContractTasks().find((item) => item.id === task.id);
    const positionRuled = alreadyRaised ? pendingBlockingQuestionOfTask(raisedTask) === null : false;
    // 守门①：blocking + 缺路径 + 还没裁决 ⇒ 整段 no-op：回执不写、提问不归档、pipeline 不动
    //   （提问保持挂起、stage 停 needs_copilot，「需要你」继续看得到），下一拍再看。
    if (question.blocking && missing.length > 0 && !positionRuled) return;
    // 守门②：一条都没覆盖 ⇒ 不写（既有语义：什么都没批就落「全被拒」的回执是误报）；
    //   例外：裁决已落 + blocking —— 那条 steer 没批任何路径就是**显式拒绝**，要给终局回执。
    if (granted.length === 0 && !(positionRuled && question.blocking)) return;
    await writeContractAnswer(entry.directory, {
      taskId: task.id,
      verdict: missing.length === 0 ? 'granted' : question.blocking ? 'rejected' : 'partial',
      allowedPaths,
      grantedPaths: granted,
      missingPaths: missing,
      at,
    });
    if (missing.length === 0 || question.blocking) {
      // granted 全覆盖 / rejected 显式拒绝 ⇒ 收口：提问文件归档，下一拍不会重复抬升这一条。
      //   rejected 不 patchPipeline：位是 steer 受理时清的（裁决即回答），泵不再动一次
      //   （重复 patch 会把 attempts 再抬一位，还会把清位后的阶段再写一遍）。
      await archiveContractQuestion(entry.directory);
      contractQuestions.delete(task.id);
      // 收口同时把 pipeline 上的阻塞提问挪出去（stage 回 implementing、question 键剔除）——
      //   补授权是经 stratix_task_steer 落的，裁决即回答：worker 读到回执就继续原 run，
      //   父会话的「需要你」不该再挂这条（mission_status 的 pending_question 同口径）。
      //   流水线写口可能没接（回路只接了 ask 那条口）⇒ 防空，接线了才写。
      if (missing.length === 0 && writePipeline !== undefined) {
        writePipeline(task, pipelineAfterSteerAnswer(task.pipeline));
      }
    }
  };

  /**
   * 回执唯一绑定校验（SAC FIX5 · R4-01）：绑定票被换成了绑定之外的任务 ⇒ 回执作废。
   * 判据是事实，不是推测：任务表里有认领记录挂着这张票（claim.wakeTicketId = 票 id），而那条任务
   * ≠ bindTaskId —— 说明这张票换来的回执不是票面点名的任务。处置：告警事件
   * （task.wake_receipt_mismatch）+ 票从泵的票据日志撤掉（不再占并发位 / 软预留，绑定任务当拍重排）。
   * 认领入口（claimPullTask）在提交前就拦住同一件事；这里兜的是绕过了那道口的账（旧认领 / 异常路径），
   * 以及把「已经发生的错配」如实告警出来。票的 secret 从不在事件与日志里出现。
   */
  const reconcileBoundTickets = (tasks: readonly CharacterTask[], at: number): PumpTicket[] => {
    if (tickets.length === 0) return tickets;
    const holderByTicketId = new Map<string, string>();
    for (const task of tasks) {
      const ticketId = task.claim?.wakeTicketId;
      if (ticketId !== undefined) holderByTicketId.set(ticketId, task.id);
    }
    let next = tickets;
    for (const ticket of next) {
      if (ticket.bindTaskId === undefined) continue;
      const claimedTaskId = holderByTicketId.get(ticket.id);
      if (claimedTaskId === undefined || claimedTaskId === ticket.bindTaskId) continue;
      warn(
        `[dispatch-pump] 回执绑定不符：票 ${ticket.id} 绑定任务 ${ticket.bindTaskId}，`
          + `实际被任务 ${claimedTaskId}（worker=${ticket.workerId}）换走 —— 回执作废，绑定任务重排`
      );
      pushEvent({
        type: 'task.wake_receipt_mismatch',
        at,
        taskId: ticket.bindTaskId,
        claimedTaskId,
        workerId: ticket.workerId,
        wakeTicketId: ticket.id,
      });
      next = next.filter((entry) => entry.id !== ticket.id);
    }
    return next;
  };

  const standbyReport = (at: number, retryAt: number): PumpTickReport => ({
    at,
    leader: false,
    lease: 'standby',
    retryAt,
    decision: null,
    plans: [],
    unmatched: [],
    unmatchedNew: 0,
    wakeFailed: 0,
    pools: [],
    problem: null,
  });

  const releaseLease = (): void => {
    if (leader) leaseStore.release(holderId);
    leader = false;
  };

  /**
   * 一拍。签到第一张票之前全是同步的（取租约 + 读口 + decide）⇒ 两个进程同一瞬间各跑一拍时，
   * 谁先写到租约谁持有；之后的唤醒是异步的（逐条，不并发）。
   */
  const runTick = async (at: number): Promise<PumpTickReport> => {
    // 1. leader 租约：取 / 续；写完回读确认才算持有。
    const before = leaseStore.read();
    const verdict = judgeLeaderLease(before, holderId, at);
    let owned = false;
    let retryAt: number | null = null;
    let lease: PumpTickReport['lease'] = 'standby';
    if (verdict.owned) {
      lease = verdict.action;
      const next = nextLeaderLease(before.state === 'held' ? before.lease : null, holderId, at, ttlMs);
      leaseStore.write(next, verdict.action);
      const after = leaseStore.read();
      owned = after.state === 'held' && after.lease.holderId === holderId;
      if (!owned) retryAt = after.state === 'held' ? after.lease.expiresAt : at + intervalMs;
    } else {
      retryAt = verdict.retryAt;
    }
    leader = owned;
    if (!owned) {
      // 不是持有者：这一拍不泵。上一拍还是 leader、这一拍不是 ⇒ 说明租约被别人接走了，说一声。
      const previous = last;
      if (previous?.leader) warn(`[dispatch-pump] 租约已被别的进程接走：${holderId} 转为待命`);
      return standbyReport(at, retryAt ?? at + intervalMs);
    }

    // 2. 读队列与在办 → decide。
    let applied: Pick<PumpTickReport, 'decision' | 'plans' | 'unmatched' | 'unmatchedNew' | 'wakeFailed' | 'pools'> = {
      decision: null,
      plans: [],
      unmatched: [],
      unmatchedNew: 0,
      wakeFailed: 0,
      pools: [],
    };
    let problem: string | null = null;
    try {
      const world = options.ports.getState();
      const tasks = world.tasks ?? EMPTY_TASKS;
      // 任务表按 id 索引（派单失配条目要带任务上下文：标题 / 编组 / 入队时刻）。
      const taskById = new Map<string, CharacterTask>(tasks.map((task) => [task.id, task]));
      const dispatchableTasks = tasks.filter((task) => {
        const delivery = task.workspace?.delivery;
        if (task.status !== 'queued' || !delivery) return true;
        const violation = findTaskDeliveryPathViolation(delivery);
        if (violation === null) return true;
        const location = `delivery.${violation.field}[${violation.index}]`;
        const detail = `${location}「${violation.entry}」含空白字符；每条路径必须单独作为数组一项，本拍不派单`;
        pushEvent({
          type: 'task.delivery_contract_invalid',
          at,
          taskId: task.id,
          field: violation.field,
          index: violation.index,
          entry: violation.entry,
          reason: violation.reason,
          detail,
        });
        warn(`[dispatch-pump] 交付合同无效：任务=${task.id} ${detail}`);
        return false;
      });
      // 回执唯一绑定（SAC FIX5 · R4-01）：泵每拍先校验绑定票的回执，再看这一拍派什么 ——
      // 校验掉的票不再占并发位 / 软预留，绑定任务当拍就能重排。
      tickets = reconcileBoundTickets(tasks, at);
      // ② 拉取保留槽（R4「派单式 C−N」口径）：**策略原样递给 core**（不再改池容量 ——
      //   上一单那个「加保底位」的兼写已退成纯读口）；保留槽数作为覆盖值递给 core，
      //   core 的池容量门按「派单式 C−N / 拉取式满 C」判。
      const pumpPolicy = readPolicy();
      const registry = readRegistry();
      const decision = decide(
        {
          tasks: dispatchableTasks,
          missions: world.missions,
          registry,
          policy: pumpPolicy,
          tickets,
          breaker: readBreaker(),
          spend: options.readSpend?.(),
          pools,
          workerWakeAt,
          ...(pullReserveSlots === undefined ? {} : { pullReserveSlots }),
        },
        at,
        tuning
      );
      const records: WakePlanRecord[] = [];
      let wakeFailed = 0;

      // 3.0 池唤醒（①）：车道空着 + 拉取池非空 + 这一拍该池没有唤醒计划 ⇒ 补一次点名。
      //     占着车道的两类：认领持有中的拉取活 + 没消费的唤醒票（票在票据日志里）。
      const busyWorkers = new Set<string>();
      for (const task of tasks) {
        const claim = task.claim;
        if (!claim || claim.expiredAt !== undefined) continue;
        if (task.status !== 'running' && task.status !== 'awaiting_approval') continue;
        if (!isPullTask(task)) continue;
        busyWorkers.add(claim.workerId);
      }
      for (const ticket of tickets) {
        if (ticket.expiresAt > at) busyWorkers.add(ticket.workerId);
      }
      const knownPools = [
        ...new Set([
          ...Object.keys(pumpPolicy.pools ?? {}),
          ...Object.keys(pumpPolicy.reserve ?? {}),
          ...Object.keys(pumpPolicy.budgets ?? {}),
          ...Object.keys(pumpPolicy.weights ?? {}),
          ...registry
            .map((record) => record.pool)
            .filter((pool): pool is string => pool !== undefined && pool.length > 0),
        ]),
      ].sort();
      //     收窄口径：**只在「这一拍一个人都没被叫」时补** —— 这一拍已经点过名，就不再加叫。
      //     why 这么窄：正常派单路径（decide 配出计划）已经把人叫到位了；池唤醒补的是
      //     「池里还有活、这一拍却零 wake 事件」的那种空转（2026-12-20 试点实证）。
      //     宽一点（每个没计划的池都补）会把每个空闲车道都叫起来 —— 那是另一样东西，
      //     得另有一把尺（池级唤醒节流），不在本件里。
      const poolWakePlans = poolWakeEnabled && decision.plans.length === 0
        ? planPoolWakes({
            tasks,
            registry,
            policy: pumpPolicy,
            knownPools,
            plannedPools: new Set(decision.plans.map((plan) => plan.worker.pool)),
            busyWorkers,
            poolLoad: new Map(
              decision.poolViews.map((view) => [
                view.pool,
                {
                  capacity: view.capacity,
                  inFlight: view.inFlight,
                  throttledUntil: view.throttledUntil,
                },
              ]),
            ),
            maxCount: poolWakeMaxPerTick,
            now: at,
          })
        : [];
      const plansToIssue = [...decision.plans, ...poolWakePlans];

      // 3. 对每条唤醒计划签票（首选 + 两条备选；软预留 90 秒由 A1 的票台裁定）→ 唤醒。
      for (const plan of plansToIssue) {
        if (stopped) break;
        let ticket: IssuedWakeTicket;
        try {
          ticket = options.ports.issueWakeTicket({
            workerId: plan.worker.id,
            taskHints: plan.hints,
            ttlMs: PUMP_WAKE_TICKET_TTL_MS,
            // 回执唯一绑定（SAC FIX5 · R4-01）：票绑定点名的那条首选任务，认领入口按它校验回执。
            bindTaskId: plan.taskId,
          });
        } catch (error) {
          // 签票口抛了：这一拍剩下的计划不再签（多半是票台的问题，连签只会连着抛）。
          problem = `签唤醒票失败：${describeError(error)}`;
          warn(`[dispatch-pump] ${problem}`);
          break;
        }
        tickets.push({
          id: ticket.id,
          workerId: plan.worker.id,
          taskHints: [...plan.hints],
          issuedAt: at,
          expiresAt: ticket.expiresAt,
          bindTaskId: plan.taskId,
        });
        pushEvent({
          type: 'task.wake_planned',
          at,
          taskId: plan.taskId,
          workerId: plan.worker.id,
          capabilityKey: plan.worker.capabilityKey,
          pool: plan.worker.pool,
          alternatives: plan.alternatives,
          probe: plan.probe,
          wakeTicketId: ticket.id,
        });
        let failed = false;
        try {
          const receipt = await wake(plan, ticket);
          // 真唤醒成功（SAC B05b）：记 `task.wake_spawned`（channel 是能力登记表的通道段）。
          // 日志实现回 void ⇒ 不产生这条事件（开关关时事件环与 B05b 之前逐字一致）。
          if (receipt !== undefined && receipt !== null && typeof receipt === 'object' && 'channel' in receipt) {
            pushEvent({
              type: 'task.wake_spawned',
              at,
              taskId: plan.taskId,
              workerId: plan.worker.id,
              channel: receipt.channel,
              wakeTicketId: ticket.id,
            });
          }
        } catch (error) {
          // 没叫醒 ⇒ 这张票在泵的票据日志里撤掉（不然那个并发位会被占满一整个票期）；下一拍重排。
          // 票台里那张票没人持有 secret，到期自然作废；真有人拿着它来领，认领仍由引擎裁决。
          failed = true;
          wakeFailed += 1;
          tickets = tickets.filter((entry) => entry.id !== ticket.id);
          const detail = describeError(error);
          // 真唤醒重试一次仍失败（SAC B05b）：记 `task.wake_failed`（detail 有界，不含票密钥）。
          pushEvent({
            type: 'task.wake_failed',
            at,
            taskId: plan.taskId,
            workerId: plan.worker.id,
            wakeTicketId: ticket.id,
            detail: detail.length > 200 ? `…${detail.slice(detail.length - 200)}` : detail,
          });
          warn(`[dispatch-pump] 唤醒 worker 失败（worker=${plan.worker.id} 任务=${plan.taskId}）：${detail}`);
        }
        records.push({ plan, wakeTicketId: ticket.id, wakeTicketExpiresAt: ticket.expiresAt, wakeFailed: failed });
      }

      // 4. unmatched：同一任务同一原因只记一次事件。
      //    TODO(B05 → 集成者)：把这份清单接进「需要你」的投影（core/needs-you 是纯读投影，没有入队入口）。
      let unmatchedNew = 0;
      for (const item of decision.unmatched) {
        const signature = unmatchedSignature(item);
        let seen = unmatchedSeen.get(item.taskId);
        if (seen === undefined) {
          seen = new Set<string>();
          unmatchedSeen.set(item.taskId, seen);
        }
        if (seen.has(signature)) continue;
        seen.add(signature);
        unmatchedNew += 1;
        pushEvent({
          type: 'task.unmatched',
          at,
          taskId: item.taskId,
          queuedMs: item.queuedMs,
          reason: item.reason,
          blocks: item.blocks,
          detail: item.detail,
        });
        // 副驾事件包（SAC D11 ③）：与事件同一份去重口径 —— 只在新记一条时追加一份包
        // （瓶颈观察面：追加是旁路，落盘失败只告警，不影响这一拍）。
        copilotEvents.append(
          buildEventPacket(
            {
              kind: 'unmatched',
              taskId: item.taskId,
              unmatchedReason: item.reason,
              detail: item.detail,
            },
            at,
          ),
        );
      }
      // 去重表跟着队列收：不在排队里的任务把它的记录删掉（上限兜底）。
      const queuedIds = new Set<string>();
      for (const task of tasks) {
        if (task.status === 'queued') queuedIds.add(task.id);
      }
      for (const taskId of unmatchedSeen.keys()) {
        if (!queuedIds.has(taskId)) unmatchedSeen.delete(taskId);
      }
      if (unmatchedSeen.size > MAX_UNMATCHED_SEEN) unmatchedSeen.clear();

      // 4.5 派单失配清单进「需要你」收件箱（@since task_1797204510300_27）：
      //     写入方在泵侧（needs-you 保持纯读投影，不写 store、不改状态机）—— 每拍把这一拍的
      //     unmatched 清单**整份**写进进程内收件箱，投影从那儿读出、画成收件箱条目。
      //     整份替换 = 清单就是「当前」的事实：被领走的任务下一拍就不再出现；
      //     同任务号重复产出不堆叠（一个任务一拍一条，投影那边再按 id 去重，与既有条目同一口径）。
      unmatchedInbox.publish(
        decision.unmatched.map((item) => {
          const entity = taskById.get(item.taskId);
          const prompt = entity?.prompt ?? '';
          const title = prompt.trim() === '' ? undefined : `${deriveGoalTitle(prompt)}（${item.taskId}）`;
          const missionId = entity?.missionId ?? undefined;
          return {
            id: item.taskId,
            reason: item.reason,
            ...(title === undefined ? {} : { title }),
            ...(missionId === undefined ? {} : { missionId }),
            blocks: [...item.blocks],
            detail: item.detail,
            queuedMs: item.queuedMs,
            // 排队起始时刻 = 任务的 createdAt（实体上已有的时间戳，不编造）；
            // 任务读不到时用「本拍时刻 − 排队时长」——同一个值的另一种写法。
            since: entity?.createdAt ?? at - item.queuedMs,
          };
        }),
        at,
      );

      // 4.6 合同修订回路（@since task_1797742123403_1 · mission_1797734977554_72）：
      //     worker 在自己的工作区写下提问文件 ⇒ 泵每拍拾取 ⇒ 抬成一条真提问（父会话在「需要你」
      //     里看得到）⇒ 等父会话扩域后写回执给 worker。**旁路口径**：这一段出错只告警，
      //     绝不让整拍作废（与副驾事件包落盘同款纪律）。
      try {
        await pollContractQuestions(at);
      } catch (error) {
        warn(`[dispatch-pump] 合同修订回路本拍出错（下一拍照常）：${describeError(error)}`);
      }

      // 5. 各池的运行态带进下一拍；票据日志：过期的清掉，超上限时最老的让位（与 A1 票台满时的做法一致）。
      pools = decision.pools;
      workerWakeAt = decision.workerWakeAt;
      tickets = tickets.filter((entry) => entry.expiresAt > at);
      if (tickets.length > MAX_WAKE_TICKETS) tickets = tickets.slice(tickets.length - MAX_WAKE_TICKETS);
      applied = { decision: decision.summary, plans: records, unmatched: decision.unmatched, unmatchedNew, wakeFailed, pools: decision.poolViews };
    } catch (error) {
      // 读口 / decide 抛了：这一拍作废（已签的票与已记的事件都作数），下一拍照常。
      problem = `这一拍出错：${describeError(error)}`;
      warn(`[dispatch-pump] ${problem}（下一拍照常）`);
    }
    return {
      at,
      leader: true,
      lease,
      retryAt: null,
      ...applied,
      problem,
    };
  };

  /** 跑一拍的壳：上一拍没跑完 ⇒ 跳过（回 undefined）；一拍里出的错都接住（永不 reject）。 */
  const guardedTick = async (at: number): Promise<PumpTickReport | undefined> => {
    if (stopped) return undefined;
    if (ticking) {
      skippedTicks += 1;
      return undefined;
    }
    ticking = true;
    try {
      const report = await runTick(at);
      last = report;
      if (report.leader) ticks += 1;
      return report;
    } catch (error) {
      // 兜代码缺陷：读口抛错在 runTick 里已经接住并写进报告，正常走不到这里。
      warn(`[dispatch-pump] 一拍没跑完就出错（下一拍照常）：${describeError(error)}`);
      last = {
        ...standbyReport(at, at + intervalMs),
        leader,
        lease: leader ? 'renew' : 'standby',
        problem: describeError(error),
      };
      return last;
    } finally {
      ticking = false;
      if (stopped) releaseLease();
    }
  };

  const snapshot = (): DispatchPumpSnapshot => ({
    running: clearTimer !== null,
    leader,
    holderId,
    intervalMs,
    ticks,
    skippedTicks,
    last,
    events: [...events],
  });

  return {
    holderId,
    start(): boolean {
      if (stopped || clearTimer !== null) return false;
      const setTimer = options.setTimer ?? defaultSetTimer;
      clearTimer = setTimer((): void => {
        // 这条路径只兜代码缺陷：一拍里出的错在 guardedTick 里已经接住，正常走不到失败分支。
        guardedTick(now()).catch((error: unknown) => {
          warn(`[dispatch-pump] 一拍没跑完就出错（下一拍照常）：${describeError(error)}`);
        });
      }, intervalMs);
      return true;
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      clearTimer?.();
      clearTimer = null;
      // 泵停了 ⇒ 不再产出新的事实 ⇒ 进程内那份失配清单清空（不让人对着上一拍的旧清单做决定）。
      unmatchedInbox.clear();
      // 有拍在跑：等它收尾再放租约（tick 的 finally 里放）。
      if (!ticking) releaseLease();
    },
    async tick(at = now()): Promise<PumpTickReport | null> {
      const report = await guardedTick(at);
      return report === undefined ? null : report;
    },
    snapshot,
    httpResponse(): { readonly status: 200; readonly body: { readonly success: true; readonly data: DispatchPumpSnapshot } } {
      return { status: 200, body: { success: true, data: snapshot() } };
    },
  };
}

/** 缺省节拍源：setInterval + unref（不让泵一个人把进程拖住）；返回清除函数。 */
function defaultSetTimer(callback: () => void, intervalMs: number): () => void {
  const timer = setInterval(callback, intervalMs);
  const handle = timer as unknown as { unref?: () => void };
  if (typeof handle.unref === 'function') handle.unref();
  return (): void => clearInterval(timer);
}
