/**
 * 文件职责：**调度泵的决策**（SAC B05，DESIGN §5.3 / §9.3 / §9.4 / §9.7）—— 纯函数：
 *   这一拍叫醒哪些 worker、叫它们去领哪条任务（首选 + 两条备选）、哪些任务等太久仍无人可领、
 *   各池的退避 / 半开 / 节流状态怎么往前走。
 * 输入：当前副本的任务与编组任务、能力登记表（A0）、现在生效的策略（A2）、泵自己签过的唤醒票、
 *   限流熔断器的读口快照、各池上一拍的运行态、现在时刻。
 * 输出：`Decision` —— 唤醒计划（`WakePlan[]`）+ 决策摘要 + 无人可领清单 + 各池 / 各并发位下一拍的运行态。
 * 禁止事项：
 *   1. IO / 时钟 / 随机 —— `now` 由调用方传入（core 零 IO；同一份输入永远同一份输出）；
 *   2. 签票、叫人、发事件、读写租约 —— 那是 app/services/dispatch-pump-service.ts 的事，
 *      本文件只算「该怎么做」，一件也不做；
 *   3. 另写一份「可领」—— 原样调 match.ts（它再原样调 A1 的排除判法）：泵点的名必须是
 *      worker 去认领那一刻能领到的，否则叫醒了也白叫；
 *   4. 内置任何具体池名 / 模型族 / 任务类别 —— 池由策略给（DESIGN §3）。
 *
 * ============ 一拍的算法 ============
 *   1. 票据日志：泵自己签过、没过期、没被消费的票 =「已点名等认领」。票面第一条（首选）在签发后
 *      90 秒内是软预留（与 A1 票台同一句判法，`holdsOfPumpTickets`）—— 被软预留的任务本拍不再派；
 *      持票人那个并发位算占着（否则同一个 worker 会被叫第二次，而 A1 的认领口径是
 *      「同一 worker 同时只有一条在办」）。
 *   2. 并发位：一条能力记录的每个位置是一个 worker（`${记录键}#${序号}`）。占位 = 认领持有中的在办
 *      任务（认领记录没过期的）+ 没消费的票；两个都没有 = 有空位。
 *   3. 各池运行态往前走一格（`advancePoolRuntime`，见下）。
 *   4. 第一遍：排队任务按（优先级，入队时间，id）逐条看 ——
 *        A1 排除（依赖未满足 / 与在办互斥）⇒ 挡下；
 *        与**已点名的任务**（本拍已选的、软预留还在的）写范围重叠 ⇒ 本拍先不派（一拍里挑出的
 *        任务必须互不互斥）；
 *        没有一个可领的 worker ⇒ 挡下，记是哪一条规则；
 *        成交 ⇒ 排序第一的 worker，并立刻应用拍内副作用（并发位占上、池在办 +1、池唤醒节流、
 *        探活名额占上、分摊计数 +1）—— 后面的任务看到的是这个拍内的新状态。
 *      一拍最多 `maxPlansPerTick` 条（SPEC 的 K）。
 *   5. 第二遍：给每个计划配至多两条备选 —— 对同一个 worker 可领、且与本拍全部已点名的任务互不互斥
 *      的任务，按排队次序取前面的。
 *   6. 无人可领：入队超过策略的 `unmatchedTimeoutMs`、这一拍没有任何 worker 可领、也没被点作备选的
 *      任务 ⇒ `unmatched`（原因写明是哪一条不满足：档位 / 模态 / 标签 / 池 / 没空位 / 互斥）。
 *      **只认持续性的原因**（SAC FIX2 · F-22）：挡下这条任务的原因里只要有一条是瞬态门
 *      （`TRANSIENT_MATCH_BLOCKS`：在办占着、刚叫醒过、退避 / 熔断冷却、优先认领窗口、并发位忙、
 *      通道此刻不通）就不算 —— 那是「有人能领，只是此刻不行」，过一会儿自己会清；
 *      把它报成「无人可领」是假警报，还会把真问题淹没。
 *
 * ============ 池的退避与半开（DESIGN §9.7）============
 *   池的通道 = 熔断器读口里落着这个池任一 worker 的 runtime（= agent kind）的那些通道。
 *   某条通道是 `open` 且它的世代号没见过 ⇒ 这个池的上游又报错了一次 ⇒ 退避档位 +1，
 *   退避 `min(60 秒 × 2^(档位-1), 10 分钟)`（`backoffMsFor`）；探活名额收回。
 *   退避期满 ⇒ 半开：只放一个探活名额（计划带 `probe: true`），名额被占期间其余的等
 *   （match.ts 的 pool_half_open）。探活放出去后熔断器通道全部回到 closed、或过了探活窗口
 *   （90 秒）没再报错 ⇒ 恢复（档位留着：再报错接着往上加）；连续 10 分钟没报错 ⇒ 档位清零。
 *   熔断器自己还在冷却的通道照拦（pool_breaker_open）；冷却已过只是没人去试的「陈旧 open」不拦
 *   —— 那正是半开探活要去试的。
 *   首次看到一条 open 的通道也算一次报错（不知道它什么时候开的，保守按「现在在报错」处理）。
 *
 * ============ leader 租约的判法 ============
 *   数据目录上只有一个泵在泵：租约文件的读结果（不存在 / 有主 / 读不出来）+ 自己的身份 + 现在
 *   ⇒ 该抢、该续、还是别人持有（`judgeLeaderLease`）。IO 与「写完回读确认」在服务文件里。
 *
 * @since SAC B05（调度泵）。
 */

import { MAX_CONCURRENCY, type CapabilityRecord } from '../capability';
import type { DispatchPolicy } from '../dispatch-policy';
import {
  WAKE_TICKET_HOLD_MS,
  PIPELINE_STAGE_NEEDS_COPILOT,
  isInFlightTask,
  isPullTask,
  normalizeTaskDriver,
  pullCandidateExclusion,
  pullCandidateContextOf,
  pullWriteScopesOverlap,
  rankPullTasks,
  type PullCandidateExclusion,
  type WakeTicketHold,
} from '../task';
import type { CharacterTask, MissionView } from '../types';

import {
  matchTaskWorker,
  prepareTaskPools,
  rankWorkersForTask,
  universalBlock,
  type DispatchPoolState,
  type DispatchWorker,
  type MatchBlock,
  type MatchContext,
  type TaskPools,
} from './match';

// ============================================================================
// 常量与可调项
// ============================================================================

/** 一拍最多派几条唤醒计划（SPEC 的 K）。 */
export const MAX_PLANS_PER_TICK = 8;
/** 一张票最多带几条备选（SPEC：首选加两条备选）。 */
export const MAX_ALTERNATIVES = 2;
/** 一拍最多看多少条排队任务（按优先级 / 入队时间取前面的；其余下一拍再看）。 */
export const MAX_TICK_TASKS = 200;
/** 给每个计划找备选时最多往后看多少条任务。 */
export const MAX_ALTERNATIVE_SCAN = 60;
/** 等太久无人可领的任务，一拍最多上报几条（等得最久的在前）。 */
export const MAX_UNMATCHED_REPORT = 50;
/** 退避档位上限（60 秒 × 2^4 = 960 秒，已过 10 分钟的封顶）。 */
export const MAX_BACKOFF_LEVEL = 5;
/** 读口里保留多少条最近的事件。 */
export const MAX_PUMP_EVENTS = 50;

/**
 * 泵侧的**零产出判死均衡排除阈值**（@since task_1798549269842_121）。
 *
 * why 不 import app 层常量：core 不 import app（铁律）；阈值 3 与 app 层
 *   `LANE_ZERO_OUTPUT_UNAVAILABLE_THRESHOLD` 同源同值（同一口径的双镜像 ——
 *   app 层记的账按这条阈值消费，gateway 均衡排除同值）。改缺省要两边一起改，
 *   已在两边注释互相点名。
 */
export const PUMP_LANE_ZERO_OUTPUT_THRESHOLD = 3;

/** 不随策略走的可调项（策略 A2 的形状里没有这些；服务可覆盖）。 */
export interface PumpTuning {
  /** 一拍最多派几条唤醒计划。 */
  readonly maxPlansPerTick: number;
  /**
   * 池级唤醒间隔的全局回落值：池自己没写 `pools.*.wakeIntervalMs`（A2，SAC FIX3 · A2-5）时用这个。
   * 同一个池两次唤醒之间至少隔多久（防一拍里把整池叫醒）。0 = 不节流。
   */
  readonly poolWakeIntervalMs: number;
  /** 退避起步时长（SPEC：缺省 60 秒）。 */
  readonly backoffBaseMs: number;
  /** 退避上限（SPEC：涨到 10 分钟为止）。 */
  readonly backoffMaxMs: number;
  /** 多久没再报错就把退避档位清零。 */
  readonly backoffResetMs: number;
  /** 半开探活窗口：放出一个名额后等多久没再报错算恢复。 */
  readonly probeWindowMs: number;
  /** 一拍最多看多少条排队任务。 */
  readonly maxTasksPerTick: number;
}

/** 缺省可调项（池唤醒间隔由服务按节拍填）。 */
export const DEFAULT_PUMP_TUNING: PumpTuning = {
  maxPlansPerTick: MAX_PLANS_PER_TICK,
  poolWakeIntervalMs: 0,
  backoffBaseMs: 60_000,
  backoffMaxMs: 10 * 60_000,
  backoffResetMs: 10 * 60_000,
  probeWindowMs: WAKE_TICKET_HOLD_MS,
  maxTasksPerTick: MAX_TICK_TASKS,
};

/** 第 level 档的退避时长：起步时长 × 2^(level-1)，封顶 backoffMaxMs。 */
export function backoffMsFor(level: number, tuning: PumpTuning = DEFAULT_PUMP_TUNING): number {
  if (!(level > 0)) return 0;
  return Math.min(tuning.backoffBaseMs * 2 ** (Math.min(level, MAX_BACKOFF_LEVEL) - 1), tuning.backoffMaxMs);
}

// ============================================================================
// 入参的形状
// ============================================================================

/**
 * 泵自己签过的票（日志）。A1 的票台只在 TaskService 实例内部，读口没有暴露出来 ⇒ 泵自己记一份，
 * 用来推「哪个并发位已点名」「哪条任务还在软预留里」。字段与 A1 的 `WakeTicketRecord` 同义。
 */
export interface PumpTicket {
  readonly id: string;
  readonly workerId: string;
  /** 任务提示：第一条是首选，其后是备选。 */
  readonly taskHints: readonly string[];
  readonly issuedAt: number;
  readonly expiresAt: number;
  /**
   * 票绑定的任务（SAC FIX5 · R4-01）：计划点名的那条首选任务。泵每拍按它校验回执 ——
   * 票被别的任务换走 ⇒ `task.wake_receipt_mismatch` + 撤票重排。
   */
  readonly bindTaskId?: string;
}

/**
 * 限流熔断器的通道读口（结构上兼容 task-service 的 RateLimitChannelSummary —— core 不 import app 层，
 * 这里只声明泵用到的那几个字段；服务把 `rateLimitSnapshot()` 原样递进来）。
 */
export interface PumpBreakerChannel {
  readonly key: string;
  readonly kinds: readonly string[];
  readonly view: {
    readonly status: 'closed' | 'open' | 'half_open';
    readonly cooldownUntil: number;
    readonly failures: number;
    readonly generation: number;
    /**
     * 连续**零产出判死**次数（@since task_1798549269842_121；可选 —— 旧快照/桩没有它 = 0）。
     *
     * why 进读口：这是「lane_unhealthy（零产出判死）」的**均衡排除**判据 ——
     *   熔断器拒绝时给 retryAfterMs，泵不能无限等（下一拍要能派**别的**池）；
     *   所以这里只做**排除**（本拍别往这条车道派），不做**阻塞**（不挂起、不重试等它）。
     */
    readonly zeroOutputDeaths?: number;
  };
}

export interface PumpBreakerSnapshot {
  readonly channels: readonly PumpBreakerChannel[];
  readonly now: number;
}

/** 池此刻的状态：正常 / 上游报错后的退避中 / 退避期满的半开（只剩一个探活名额）。 */
export type PoolPhase = 'closed' | 'backoff' | 'half_open';

/** 一个池跨拍 carry 的运行态（`decide` 每拍进出一次）。 */
export interface PoolRuntime {
  /** 上一次唤醒的时刻（池级唤醒节流）；从没唤醒过 = null。 */
  readonly lastWakeAt: number | null;
  /** 现在处在哪一段。 */
  readonly phase: PoolPhase;
  /** 退避档位（0 = 没报错过）。 */
  readonly backoffLevel: number;
  /** 退避到什么时候（0 = 没在退避）。 */
  readonly backoffUntil: number;
  /** 半开探活名额放出去的时刻（null = 名额空着，或已恢复）。 */
  readonly probeStartedAt: number | null;
  /** 最近一次见到报错的时刻。 */
  readonly lastErrorAt: number | null;
  /** 每条熔断通道最近一次见到的世代号（key = 通道键）。 */
  readonly generations: Readonly<Record<string, number>>;
  /** weighted 分摊下这个池累计派出去的单数。 */
  readonly dispatched: number;
}

const FRESH_POOL: PoolRuntime = {
  lastWakeAt: null,
  phase: 'closed',
  backoffLevel: 0,
  backoffUntil: 0,
  probeStartedAt: null,
  lastErrorAt: null,
  generations: {},
  dispatched: 0,
};

export interface PumpState {
  /** 当前副本内的全部任务（排队 + 在办）。 */
  readonly tasks: readonly CharacterTask[];
  /** 当前副本内的编组任务（判依赖用）。 */
  readonly missions?: readonly MissionView[];
  /** 能力登记表（A0）。 */
  readonly registry: readonly CapabilityRecord[];
  /** 现在生效的策略（A2）。 */
  readonly policy: DispatchPolicy;
  /** 泵自己签过的票（过期的会被忽略）。 */
  readonly tickets?: readonly PumpTicket[];
  /** 限流熔断器的读口快照（没给 = 没有通道在报错）。 */
  readonly breaker?: PumpBreakerSnapshot;
  /** 各池本小时已花（没有数据的池 = 不限）。 */
  readonly spend?: Readonly<Record<string, number>>;
  /** 各池上一拍的运行态（第一拍不给）。 */
  readonly pools?: Readonly<Record<string, PoolRuntime>>;
  /** 各并发位最近一次被唤醒的时刻（没在里面 = 从没唤醒过）。 */
  readonly workerWakeAt?: Readonly<Record<string, number>>;
  /**
   * 拉取保留槽数的**运行期覆盖值**（R4「派单式 C−N」口径；没给 = 读策略里的
   * `pullReserveSlots`，策略里也没写 = 缺省 1）。
   * 池容量门按它判：派单式只能用 C−N，拉取式用满 C（见 core/dispatch/match.ts 的
   * `poolCapacityLimitFor`）。
   */
  readonly pullReserveSlots?: number;
}

// ============================================================================
// 输出的形状
// ============================================================================

/** 一条唤醒计划：叫这个 worker 去领这条任务，领不到就按备选依次试。 */
export interface WakePlan {
  readonly taskId: string;
  /** 备选（至多两条）。 */
  readonly alternatives: readonly string[];
  /** 票面提示 = [首选, ...备选]（签票时原样给 `issueWakeTicket` 的 taskHints）。 */
  readonly hints: readonly string[];
  readonly worker: {
    readonly id: string;
    readonly capabilityKey: string;
    readonly pool: string;
  };
  /** 这是退避期满后的半开探活名额（这个池此刻只放它一条）。 */
  readonly probe: boolean;
  /** worker 是未知档 ⇒ 它领的活必须过评审（A0 的口径）。 */
  readonly requireReview: boolean;
  /** 匹配得分（见 match.ts）。 */
  readonly score: number;
}

/**
 * 无人可领的原因（SPEC：档位、模态、池、互斥；另加标签、同族评审与没空位三条）。
 * `busy`（没空位）自 SAC FIX2 · F-22 起不再产生：并发位忙是瞬态门，不计 unmatched
 * （取值留在联合里 —— 读口与事件的形状不变，旧数据还读得出来）。
 * `family`（同族评审，SAC FIX3 · F-11）：评审任务的实现者与候选池同模型族 —— 由任务与策略决定，
 * 不会自己清，照报。
 */
export type UnmatchedReason = 'tier' | 'modality' | 'label' | 'pool' | 'busy' | 'mutex' | 'family';

export interface UnmatchedTask {
  readonly taskId: string;
  /** 已经等了多久。 */
  readonly queuedMs: number;
  readonly reason: UnmatchedReason;
  /** 这道门上实际出现的全部原因（match.ts 的 MatchBlock）。 */
  readonly blocks: readonly MatchBlock[];
  /** 一句话说明。 */
  readonly detail: string;
}

/** 一条排队任务在这一拍的结局里「被挡下」的那一条规则。 */
export type DecisionBlock = MatchBlock | 'ticket_pending' | 'mutual_exclusion' | 'plan_cap';

export interface DecisionSummary {
  /** 排队中的拉取式任务总数。 */
  readonly queued: number;
  /** 本拍实际看的任务数（按优先级 / 入队时间取前面的，上限 maxTasksPerTick）。 */
  readonly considered: number;
  /** 登记表里的 worker 并发位总数。 */
  readonly workers: number;
  /** 此刻有空位的并发位数。 */
  readonly freeWorkers: number;
  /** 至少有一个可领 worker 的任务数（成交的 + 本拍被互斥 / 上限挡下的）。 */
  readonly candidates: number;
  /** 唤醒计划数（= 互不互斥的那 K 条）。 */
  readonly plans: number;
  /** 被点作备选的任务数（去重）。 */
  readonly alternatives: number;
  /** 已点名、等 worker 来认领的任务数（活的唤醒票的首选，软预留还在）。 */
  readonly ticketed: number;
  /** 被各条规则挡下的任务数（规则 → 条数；只列不为 0 的）。 */
  readonly blocked: Readonly<Record<string, number>>;
  /** 等太久仍无人可领的任务数（上报之前、截断之前的总数）。 */
  readonly unmatched: number;
  /** 拼不出合法 worker 身份、派不了的并发位数（记录键超过 100 字或含空白）。 */
  readonly invalidWorkers: number;
}

/** 一个池这一拍的视图（读口用）。 */
export interface PoolView {
  readonly pool: string;
  readonly status: PoolPhase;
  /** 在办上限（0 = 这个池没有 worker）。 */
  readonly capacity: number;
  /** 这一拍结束时在办数（含没消费的唤醒票）。 */
  readonly inFlight: number;
  readonly backoffLevel: number;
  readonly backoffUntil: number;
  /** 半开探活名额已被占。 */
  readonly probeBusy: boolean;
  /** 熔断器那边冷却到什么时候（0 = 没在冷却）。 */
  readonly breakerUntil: number;
  /** 下一次允许唤醒的最早时刻（0 = 不节流）。 */
  readonly throttledUntil: number;
  /** 本小时已花。 */
  readonly spent: number;
  /** 本小时预算（null = 没设）。 */
  readonly perHour: number | null;
  /** 这一拍派给这个池的计划数。 */
  readonly planned: number;
  /** weighted 分摊下累计派出去的单数。 */
  readonly dispatched: number;
}

/** 泵外送的事件（WorldEvent 是封闭联合，这些事件经服务的端口外送，不进世界总线）。 */
export type DispatchPumpEvent =
  | {
      readonly type: 'task.wake_planned';
      readonly at: number;
      readonly taskId: string;
      readonly workerId: string;
      readonly capabilityKey: string;
      readonly pool: string;
      readonly alternatives: readonly string[];
      readonly probe: boolean;
      /** 唤醒票的 id（幂等键，不是秘密；secret 只回给被叫的 worker）。 */
      readonly wakeTicketId: string;
    }
  | {
      readonly type: 'task.unmatched';
      readonly at: number;
      readonly taskId: string;
      readonly queuedMs: number;
      readonly reason: UnmatchedReason;
      readonly blocks: readonly MatchBlock[];
      readonly detail: string;
    }
  | {
      readonly type: 'task.delivery_contract_invalid';
      readonly at: number;
      readonly taskId: string;
      readonly field: 'allowedPaths' | 'forbiddenPaths';
      readonly index: number;
      readonly entry: string;
      readonly reason: 'whitespace';
      readonly detail: string;
    }
  /**
   * 真唤醒 adapter 成功起了 worker 进程（SAC B05b）：由 pump-service 在 wake 端口成功返回后记入
   * 同一条事件环（只读投影；不是世界总线事件）。缺省日志实现（wake 开关关）不产生这一条。
   */
  | {
      readonly type: 'task.wake_spawned';
      readonly at: number;
      readonly taskId: string;
      readonly workerId: string;
      /** 唤醒通道（能力登记表记录的 runtime；B05b 只接 openclaw）。 */
      readonly channel: string;
      readonly wakeTicketId: string;
    }
  /**
   * 真唤醒 adapter 重试一次后仍失败（SAC B05b）：pump-service 记入事件环并照旧撤票 ——
   * 任务下一拍重排（票已撤，软预留随票回收）。detail 是面向日志的一句话，不含 prompt 原文。
   */
  | {
      readonly type: 'task.wake_failed';
      readonly at: number;
      readonly taskId: string;
      readonly workerId: string;
      readonly wakeTicketId: string;
      readonly detail: string;
    }
  /**
   * 回执唯一绑定被破坏（SAC FIX5 · R4-01）：绑定票被换成了绑定之外的任务 —— 泵每拍按票据日志
   * 校验，认领记录挂着这张票的任务 ≠ bindTaskId ⇒ 记告警事件并把票从票据日志撤掉（绑定任务
   * 当拍即可重排；worker 不受罚 —— 票是泵签的，错配多半在票侧）。taskId = 绑定的任务，
   * claimedTaskId = 实际换走这张票的任务。
   */
  | {
      readonly type: 'task.wake_receipt_mismatch';
      readonly at: number;
      readonly taskId: string;
      readonly claimedTaskId: string;
      readonly workerId: string;
      readonly wakeTicketId: string;
    }
  /**
   * worker 的**合同修订提问**被抬升（@since task_1797742123403_1 · mission_1797734977554_72）。
   *
   * why 有这一条：worker 会话工具集里没有 stratix_task_question（网关 MCP 协议工具，worker 侧
   * 没有 MCP 客户端接线）⇒ SPEC 里「落点越出写域先问父会话」对 worker 是死信。泵每拍从工作区
   * 的提问文件里拾取，抬成一条**真提问**（走 worker 协议同一条记账路径：task.question_asked
   * 事件 + pipeline.question + 阻塞的 stage=needs_copilot）⇒ 父会话在「需要你」里看得到。
   *
   * requestedPaths = worker 报上来的「合同漏列的落点」（空 = 只问事不指名路径，那种靠父会话
   * 追加指令回话，不靠扩域）。blocking=false 的提问只记事件、不进「需要你」。
   */
  | {
      readonly type: 'task.contract_question_raised';
      readonly at: number;
      readonly taskId: string;
      readonly blocking: boolean;
      readonly requestedPaths: readonly string[];
    };

export interface Decision {
  /** 唤醒计划（互不互斥的 K 条，按排队次序）。 */
  readonly plans: readonly WakePlan[];
  readonly summary: DecisionSummary;
  /** 等太久仍无人可领的任务（等得最久的在前，最多 MAX_UNMATCHED_REPORT 条）。 */
  readonly unmatched: readonly UnmatchedTask[];
  /** 各池下一拍的运行态（原样递回下一拍的 `PumpState.pools`）。 */
  readonly pools: Readonly<Record<string, PoolRuntime>>;
  /** 各池这一拍的视图。 */
  readonly poolViews: readonly PoolView[];
  /** 各并发位最近一次被唤醒的时刻（原样递回下一拍的 `PumpState.workerWakeAt`）。 */
  readonly workerWakeAt: Readonly<Record<string, number>>;
}

// ============================================================================
// worker 并发位
// ============================================================================

export interface WorkerSlot {
  readonly id: string;
  readonly capabilityKey: string;
  readonly pool: string;
  /** 同一条记录里的第几个位置（0 起）。 */
  readonly index: number;
}

/** 一条能力记录与它的全部并发位。 */
export interface WorkerGroup {
  readonly capabilityKey: string;
  readonly record: CapabilityRecord;
  readonly pool: string;
  readonly slots: readonly WorkerSlot[];
}

/**
 * 登记表 → 并发位：每条记录 `concurrency`（缺省 1）个位置，身份 `${记录键}#${序号}`，
 * 按（记录键，序号）排。拼不出合法身份（超过 100 字或含空白 / 控制字符 —— 与 MCP 的 worker_id
 * 同一把尺子）的位置不派，计入 `invalid`。
 * pool 必填（FIX4b · R3-08）：没写 pool 的记录**不在任何池** ⇒ 整条不派并发位（计入 `invalid`，
 * 不再回退「记录键当隐式池」—— 策略对隐式池没有任何约束，回填归登记表读口的迁移做）。
 */
export function workerGroupsOf(registry: readonly CapabilityRecord[]): {
  readonly groups: readonly WorkerGroup[];
  readonly invalid: number;
} {
  const byKey = new Map<string, { record: CapabilityRecord; pool: string; slots: WorkerSlot[] }>();
  let invalid = 0;
  for (const record of registry) {
    const key = record.key;
    const pool = record.pool;
    if (pool === undefined || pool.length === 0) {
      invalid += 1;
      continue;
    }
    let entry = byKey.get(key);
    if (!entry) {
      entry = { record, pool, slots: [] };
      byKey.set(key, entry);
    }
    const concurrency =
      record.concurrency !== undefined && record.concurrency >= 1
        ? Math.min(record.concurrency, MAX_CONCURRENCY)
        : 1;
    for (let index = 0; index < concurrency; index += 1) {
      const id = `${key}#${index}`;
      if (normalizeTaskDriver(id) === null) {
        invalid += 1;
        continue;
      }
      entry.slots.push({ id, capabilityKey: key, pool, index });
    }
  }
  const groups: WorkerGroup[] = [];
  for (const key of [...byKey.keys()].sort(compareStrings)) {
    const entry = byKey.get(key);
    // 上面刚放进去的键，取出来不会是 undefined；真取不到就跳过（不编一个空的）。
    if (entry) groups.push({ capabilityKey: key, record: entry.record, pool: entry.pool, slots: entry.slots });
  }
  return { groups, invalid };
}

// ============================================================================
// 票据日志 → 软预留
// ============================================================================

/** 任务上记的「这条任务是拿哪张票领走的」。 */
function consumedTicketIds(tasks: readonly CharacterTask[]): Set<string> {
  const consumed = new Set<string>();
  for (const task of tasks) {
    const id = task.claim?.wakeTicketId;
    if (id !== undefined) consumed.add(id);
  }
  return consumed;
}

/**
 * 票据日志里仍生效的软预留（任务 id → 持有人）。与 A1 票台的 `listWakeTicketHolds` 是同一句话：
 * 活票、没消费、票面第一条是首选、`min(签发 + 90 秒, 过期)` 之前生效；同一条任务被多张票点作首选时，
 * 先签发的说了算。`tickets` 要按签发次序给（服务是按签发次序追加的，与 A1 票台的插入序一致）。
 * `consumed` = 已换成任务（或作废）的票 id。
 */
export function holdsOfPumpTickets(
  tickets: readonly PumpTicket[],
  now: number,
  consumed: ReadonlySet<string> = new Set()
): Map<string, WakeTicketHold> {
  const holds = new Map<string, WakeTicketHold>();
  for (const ticket of tickets) {
    if (ticket.expiresAt <= now || consumed.has(ticket.id)) continue;
    const taskId = ticket.taskHints[0];
    if (taskId === undefined || holds.has(taskId)) continue;
    const holdUntil = Math.min(ticket.issuedAt + WAKE_TICKET_HOLD_MS, ticket.expiresAt);
    if (holdUntil <= now) continue;
    holds.set(taskId, { taskId, heldFor: ticket.workerId, holdUntil });
  }
  return holds;
}

// ============================================================================
// 池的退避 / 半开
// ============================================================================

/**
 * 池的熔断通道：读口里落着这个池任一 worker 的 runtime（= agent kind）的那些通道，按通道键排。
 */
export function poolChannelsOf(
  pool: string,
  groups: readonly WorkerGroup[],
  channels: readonly PumpBreakerChannel[]
): PumpBreakerChannel[] {
  const runtimes = new Set<string>();
  for (const group of groups) {
    if (group.pool === pool) runtimes.add(group.record.runtime);
  }
  return channels
    .filter((channel) => channel.kinds.some((kind) => runtimes.has(kind)))
    .sort((left, right) => compareStrings(left.key, right.key));
}

/** 池的在办上限：策略的 concurrency；策略里没写这个池 ⇒ 池内各记录 concurrency（缺省 1）之和。 */
export function poolCapacityOf(pool: string, policy: DispatchPolicy, groups: readonly WorkerGroup[]): number {
  const configured = policy.pools?.[pool]?.concurrency;
  if (configured !== undefined && configured >= 0) return configured;
  let total = 0;
  for (const group of groups) {
    if (group.pool === pool) total += group.slots.length;
  }
  return total;
}

/**
 * 池的唤醒间隔：策略的 `pools.*.wakeIntervalMs`（SAC FIX3 · A2-5，B05 第 4 条）；
 * 策略里没写这个池或池里没写这一项 ⇒ 回落全局可调项（服务按节拍填）。
 */
export function poolWakeIntervalMsOf(pool: string, policy: DispatchPolicy, tuning: PumpTuning): number {
  return policy.pools?.[pool]?.wakeIntervalMs ?? tuning.poolWakeIntervalMs;
}

/**
 * 把一个池的运行态往前走一格（纯函数：返回下一拍的状态，不改入参）。规则见文件头。
 *
 * @param previous 上一拍的运行态（第一拍 = undefined）。
 * @param channels 这个池此刻的熔断通道。
 */
export function advancePoolRuntime(
  previous: PoolRuntime | undefined,
  channels: readonly PumpBreakerChannel[],
  now: number,
  tuning: PumpTuning = DEFAULT_PUMP_TUNING
): PoolRuntime {
  const base = previous ?? FRESH_POOL;
  const generations: Record<string, number> = {};
  let tripped = false;
  for (const channel of channels) {
    generations[channel.key] = channel.view.generation;
    if (channel.view.status === 'open' && channel.view.generation !== base.generations[channel.key]) {
      tripped = true;
    }
  }
  let phase = base.phase;
  let backoffLevel = base.backoffLevel;
  let backoffUntil = base.backoffUntil;
  let probeStartedAt = base.probeStartedAt;
  let lastErrorAt = base.lastErrorAt;
  if (tripped) {
    // 又报错了一次（退避中、半开探活失败都算）：档位 +1，重新退避，探活名额收回。
    backoffLevel = Math.min(backoffLevel + 1, MAX_BACKOFF_LEVEL);
    phase = 'backoff';
    backoffUntil = now + backoffMsFor(backoffLevel, tuning);
    probeStartedAt = null;
    lastErrorAt = now;
  } else if (phase === 'backoff' && now >= backoffUntil) {
    // 退避期满 ⇒ 半开：放出一个探活名额。
    phase = 'half_open';
    probeStartedAt = null;
  } else if (
    phase === 'half_open' &&
    probeStartedAt !== null &&
    (channels.every((channel) => channel.view.status === 'closed') || now - probeStartedAt >= tuning.probeWindowMs)
  ) {
    // 探活放出后熔断器通道全部回到 closed、或过了探活窗口没再报错 ⇒ 恢复（档位留着）。
    phase = 'closed';
    probeStartedAt = null;
  }
  if (
    phase !== 'backoff' &&
    backoffLevel > 0 &&
    lastErrorAt !== null &&
    now - lastErrorAt >= tuning.backoffResetMs
  ) {
    // 连续 backoffResetMs 没再报错 ⇒ 档位清零。
    backoffLevel = 0;
    backoffUntil = 0;
    phase = 'closed';
    probeStartedAt = null;
  }
  if (
    phase === base.phase &&
    backoffLevel === base.backoffLevel &&
    backoffUntil === base.backoffUntil &&
    probeStartedAt === base.probeStartedAt &&
    lastErrorAt === base.lastErrorAt
  ) {
    return { ...base, generations };
  }
  return {
    lastWakeAt: base.lastWakeAt,
    phase,
    backoffLevel,
    backoffUntil,
    probeStartedAt,
    lastErrorAt,
    generations,
    dispatched: base.dispatched,
  };
}

/** 池此刻的状态（就是运行态里的那一段）。 */
export function poolStatusOf(runtime: PoolRuntime): PoolPhase {
  return runtime.phase;
}

// ============================================================================
// leader 租约的判法
// ============================================================================

/** leader 租约文件名（数据目录下）。 */
export const LEADER_LEASE_FILE = 'dispatch-pump-leader.json';

export interface LeaderLease {
  readonly version: 1;
  readonly holderId: string;
  readonly acquiredAt: number;
  readonly renewedAt: number;
  readonly expiresAt: number;
}

/** 租约文件的读结果。 */
export type LeaderLeaseFile =
  | { readonly state: 'absent' }
  | { readonly state: 'held'; readonly lease: LeaderLease }
  /** 有文件但读不出来 / 不是合法的租约。 */
  | { readonly state: 'corrupt' };

export type LeaderLeaseVerdict =
  | { readonly owned: true; readonly action: 'create' | 'renew' | 'takeover' }
  | { readonly owned: false; readonly retryAt: number };

/** 租约有效期：至少 30 秒，且是三个节拍（一拍漏了续不上也还有两拍余地）。 */
export function leaderLeaseTtlMs(intervalMs: number): number {
  return Math.max(30_000, 3 * Math.max(0, intervalMs));
}

function isFiniteTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** 把未知 JSON 校验成一份租约（落盘读回用；纯函数）。不合法 = null。 */
export function parseLeaderLease(raw: unknown): LeaderLease | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (record.version !== 1) return null;
  if (typeof record.holderId !== 'string' || normalizeTaskDriver(record.holderId) === null) return null;
  if (!isFiniteTimestamp(record.acquiredAt) || !isFiniteTimestamp(record.renewedAt)) return null;
  if (!isFiniteTimestamp(record.expiresAt)) return null;
  return {
    version: 1,
    holderId: record.holderId,
    acquiredAt: record.acquiredAt,
    renewedAt: record.renewedAt,
    expiresAt: record.expiresAt,
  };
}

/**
 * 这一刻轮不轮得到自己泵：没有租约 ⇒ 建；是自己的 ⇒ 续；别人的、没过期 ⇒ 不泵（等它到期）；
 * 别人的、已过期（或文件坏了、说不清有主）⇒ 接管。接管与新建之后都要**写完回读确认**才算数
 * （两个进程同一瞬间都看到「没主」时，后写的赢 —— 回读读到自己才是持有者）。
 */
export function judgeLeaderLease(file: LeaderLeaseFile, holderId: string, now: number): LeaderLeaseVerdict {
  if (file.state === 'absent') return { owned: true, action: 'create' };
  if (file.state === 'corrupt') return { owned: true, action: 'takeover' };
  const { lease } = file;
  if (lease.holderId === holderId) return { owned: true, action: 'renew' };
  if (lease.expiresAt > now) return { owned: false, retryAt: lease.expiresAt };
  return { owned: true, action: 'takeover' };
}

/** 这一拍要落盘的租约：自己持有、从上一份的 acquiredAt 起、现在续到 now + ttl。 */
export function nextLeaderLease(
  previous: LeaderLease | null,
  holderId: string,
  now: number,
  ttlMs: number
): LeaderLease {
  return {
    version: 1,
    holderId,
    acquiredAt: previous !== null && previous.holderId === holderId ? previous.acquiredAt : now,
    renewedAt: now,
    expiresAt: now + ttlMs,
  };
}

// ============================================================================
// decide
// ============================================================================

interface PoolEffect {
  wokeAt: number | null;
  dispatched: number;
  probeStartedAt: number | null;
  planned: number;
}

const UNMATCHED_REASON: Readonly<Record<MatchBlock, UnmatchedReason>> = {
  dependency_unmet: 'mutex',
  scope_conflict: 'mutex',
  held_for_other: 'mutex',
  no_worker: 'tier',
  tier_insufficient: 'tier',
  family_conflict: 'family',
  modality_missing: 'modality',
  modality_unavailable: 'modality',
  label_unmet: 'label',
  label_excluded: 'label',
  pool_hint: 'pool',
  pool_reserved: 'pool',
  claim_grace: 'pool',
  pool_throttled: 'pool',
  pool_backoff: 'pool',
  pool_breaker_open: 'pool',
  pool_half_open: 'pool',
  pool_lane_unhealthy: 'pool',
  pool_full: 'pool',
  pool_budget: 'pool',
  pool_budget_reserved: 'pool',
  worker_busy: 'busy',
};

/**
 * 瞬态门（SAC FIX2 · F-22）：这些门挡下一条任务，是因为**此刻**的状态 —— 在办占着（`pool_full`）、
 * 这个池刚叫醒过（`pool_throttled`）、上游报错在退避 / 熔断冷却（`pool_backoff` / `pool_breaker_open` /
 * `modality_unavailable`）、半开探活名额被占（`pool_half_open`）、入队不久还在优先认领窗口（`claim_grace`）、
 * 并发位忙（`worker_busy`）。它们都会自己清，清了就有人能领 —— 不是「无人可领」。
 * 所以**只要原因里有一条瞬态门，就不计 unmatched**：只报「没有合格 worker 画像 / 需求无法满足 /
 * 容量（预算）用尽」这类由登记表、策略与任务需求决定的持续性原因。
 * why：泵接进组合根之后，池级唤醒节流让一个池一拍只放一条，其余的落在 `pool_throttled`；
 * 若把它算成无人可领，入队一过 `unmatchedTimeoutMs` 整批任务都会被报成「没人能领」，而 worker 空着。
 */
export const TRANSIENT_MATCH_BLOCKS: ReadonlySet<MatchBlock> = new Set<MatchBlock>([
  'claim_grace',
  'pool_throttled',
  'pool_backoff',
  'pool_breaker_open',
  'pool_half_open',
  // 零产出判死排除（@since task_1798549269842_121）算**瞬态**：成功心跳 / 人工复位会清账
  //   ⇒ 车道能自己回岗（它是「坏着」不是「没了」）—— 不计 unmatched（不把整批任务报成无人可领）。
  'pool_lane_unhealthy',
  'pool_full',
  'worker_busy',
  'modality_unavailable',
]);

/** 这条原因是不是瞬态门（瞬态门不计 unmatched）。 */
export function isTransientMatchBlock(block: MatchBlock): boolean {
  return TRANSIENT_MATCH_BLOCKS.has(block);
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort(compareStrings);
}

/** a 是不是比 b 更久没用过（从没叫过 = 最久）。 */
function wokeEarlier(a: number | undefined, b: number | undefined): boolean {
  if (a === undefined) return b !== undefined;
  return b !== undefined && a < b;
}

/** 任务的写范围重叠判「已点名」：与任何一条已点名的任务写范围前缀重叠（A1 的同一把尺子）。 */
function overlapsAny(task: CharacterTask, named: readonly CharacterTask[]): boolean {
  const delivery = task.workspace?.delivery;
  if (!delivery) return false;
  for (const other of named) {
    const otherDelivery = other.workspace?.delivery;
    if (otherDelivery && pullWriteScopesOverlap(delivery, otherDelivery)) return true;
  }
  return false;
}

/** 没有可领 worker 时的一句话说明。 */
function describeUnmatched(blocks: readonly MatchBlock[]): string {
  return `没有任何 worker 可领：${blocks.join(' / ')}`;
}

/**
 * 这一拍的决策（纯函数）。算法见文件头。
 *
 * @param state 当前副本的任务、登记表、策略、票据日志、熔断读口、各池上一拍的运行态。
 * @param now 现在时刻（毫秒）。
 * @param tuning 可调项（缺省 `DEFAULT_PUMP_TUNING`）。
 */
export function decide(state: PumpState, now: number, tuning: PumpTuning = DEFAULT_PUMP_TUNING): Decision {
  const { policy } = state;
  // 副本口径：候选、在办、互斥都是每副本的（与 A1 认领同一句）。
  const scope = pullCandidateContextOf(state, { now });
  const tasks = scope.tasks;
  const missions = scope.missions ?? [];

  // ---- 1. 票据日志：活票、软预留、各并发位的未决票数
  const consumed = consumedTicketIds(tasks);
  const liveTickets: PumpTicket[] = [];
  for (const ticket of state.tickets ?? []) {
    if (ticket.expiresAt > now && !consumed.has(ticket.id)) liveTickets.push(ticket);
  }
  const holds = holdsOfPumpTickets(liveTickets, now);
  const pendingByWorker = new Map<string, number>();
  for (const ticket of liveTickets) {
    pendingByWorker.set(ticket.workerId, (pendingByWorker.get(ticket.workerId) ?? 0) + 1);
  }

  // ---- 2. 并发位与占位
  const { groups, invalid } = workerGroupsOf(state.registry);
  const claimedByWorker = new Map<string, number>();
  for (const task of tasks) {
    const claim = task.claim;
    // 与 A1 认领入口同一句：认领持有中 = 在办、有认领记录、认领记录没过期。
    if (!isPullTask(task) || !isInFlightTask(task) || !claim || claim.expiredAt !== undefined) continue;
    // 等副驾的不占位（SAC FIX4b · R3-10）：阻塞提问挂起（needs_copilot）的任务不在 worker 手里
    // 干活，它在「需要你」队列里等回答 —— 继续算它占并发位 / 池位，worker 就被一条没人干的活占死了。
    if (task.pipeline?.stage === PIPELINE_STAGE_NEEDS_COPILOT) continue;
    claimedByWorker.set(claim.workerId, (claimedByWorker.get(claim.workerId) ?? 0) + 1);
  }
  const loads = new Map<string, number>();
  for (const group of groups) {
    for (const slot of group.slots) {
      loads.set(slot.id, (claimedByWorker.get(slot.id) ?? 0) + (pendingByWorker.get(slot.id) ?? 0));
    }
  }
  // 各并发位最近一次被唤醒的时刻（没记 = 从没叫过）。
  const wakeMap = new Map<string, number>(Object.entries(state.workerWakeAt ?? {}));

  // ---- 3. 各池运行态往前走一格
  const channels = state.breaker?.channels ?? [];
  const poolNames = uniqueSorted([
    ...Object.keys(policy.pools ?? {}),
    ...Object.keys(policy.reserve ?? {}),
    ...Object.keys(policy.budgets ?? {}),
    ...Object.keys(policy.weights ?? {}),
    ...groups.map((group) => group.pool),
  ]);
  const previousPools = state.pools ?? {};
  const runtimes: Record<string, PoolRuntime> = {};
  const effects: Record<string, PoolEffect> = {};
  const breakerUntilOf: Record<string, number> = {};
  const laneUnhealthyOf: Record<string, boolean> = {};
  const basePools: Record<string, DispatchPoolState> = {};
  const capacityOf: Record<string, number> = {};
  for (const pool of poolNames) {
    const poolChannels = poolChannelsOf(pool, groups, channels);
    const runtime = advancePoolRuntime(previousPools[pool], poolChannels, now, tuning);
    runtimes[pool] = runtime;
    effects[pool] = {
      wokeAt: runtime.lastWakeAt,
      dispatched: runtime.dispatched,
      probeStartedAt: runtime.probeStartedAt,
      planned: 0,
    };
    let breakerUntil = 0;
    let laneUnhealthy = false;
    for (const channel of poolChannels) {
      if (channel.view.status === 'open' && channel.view.cooldownUntil > breakerUntil) {
        breakerUntil = channel.view.cooldownUntil;
      }
      // 零产出判死账达阈值 ⇒ 这条车道**排除**（@since task_1798549269842_121）——
      //   不并进 breakerUntil（那会挂起派单等它恢复；零产出账的正确处置是
      //   「本拍别派它，别的池照常」，恢复靠心跳/人工复位，不靠泵等）。
      if ((channel.view.zeroOutputDeaths ?? 0) >= PUMP_LANE_ZERO_OUTPUT_THRESHOLD) {
        laneUnhealthy = true;
      }
    }
    breakerUntilOf[pool] = breakerUntil;
    laneUnhealthyOf[pool] = laneUnhealthy;
    const capacity = poolCapacityOf(pool, policy, groups);
    capacityOf[pool] = capacity;
    let inFlight = 0;
    for (const group of groups) {
      if (group.pool !== pool) continue;
      for (const slot of group.slots) inFlight += loads.get(slot.id) ?? 0;
    }
    basePools[pool] = {
      capacity,
      inFlight,
      backoffUntil: runtime.backoffUntil,
      breakerUntil,
      probeBusy: runtime.probeStartedAt !== null,
      ...(laneUnhealthyOf[pool] === true ? { laneUnhealthy: true } : {}),
      spent: state.spend?.[pool] ?? 0,
      throttledUntil:
        runtime.lastWakeAt === null
          ? 0
          : runtime.lastWakeAt + poolWakeIntervalMsOf(pool, policy, tuning),
    };
  }
  // 拍内的工作副本：每成交一条就改这里（后面的任务看到的是拍内的新状态）。
  const livePools: Record<string, DispatchPoolState> = { ...basePools };
  const served: Record<string, number> = {};
  for (const pool of poolNames) served[pool] = runtimes[pool].dispatched;
  const baseServed: Record<string, number> = { ...served };

  // ---- 4. 第一遍：按排队次序逐条挑首选
  const queued = rankPullTasks(tasks);
  const considered = queued.slice(0, Math.max(1, tuning.maxTasksPerTick));
  const byId = new Map(tasks.map((task) => [task.id, task] as const));
  const exclusions = new Map<string, PullCandidateExclusion | null>();
  const liveContext: MatchContext = {
    now,
    policy,
    tasks,
    missions,
    holds,
    pools: livePools,
    knownPools: poolNames,
    served,
    exclusions,
    ...(state.pullReserveSlots === undefined ? {} : { pullReserveSlots: state.pullReserveSlots }),
  };
  const baseContext: MatchContext = {
    now,
    policy,
    tasks,
    missions,
    holds,
    pools: basePools,
    knownPools: poolNames,
    served: baseServed,
    exclusions,
    ...(state.pullReserveSlots === undefined ? {} : { pullReserveSlots: state.pullReserveSlots }),
  };

  /** 已点名：本拍已选的首选、已点作备选的任务、软预留还没过的活票首选。 */
  const named: CharacterTask[] = [];
  const namedIds = new Set<string>();
  for (const taskId of holds.keys()) {
    const task = byId.get(taskId);
    if (task) {
      named.push(task);
      namedIds.add(taskId);
    }
  }
  const blockedCounts: Record<string, number> = {};
  const outcomeOf = new Map<string, DecisionBlock>();
  /** 没有可领 worker 的任务 → 这道门上的全部原因（第二遍之后还在的才算 unmatched）。 */
  const stuck = new Map<string, readonly MatchBlock[]>();
  const count = (taskId: string, block: DecisionBlock): void => {
    blockedCounts[block] = (blockedCounts[block] ?? 0) + 1;
    outcomeOf.set(taskId, block);
  };

  const plans: WakePlan[] = [];
  /** 每个计划选中的 worker（备选匹配时按「空位」看它）。 */
  const planWorkers: DispatchWorker[] = [];
  const poolsByTask = new Map<string, TaskPools>();
  const poolsOf = (task: CharacterTask): TaskPools => {
    let pools = poolsByTask.get(task.id);
    if (!pools) {
      pools = prepareTaskPools(task, state.registry, { policy, knownPools: poolNames });
      poolsByTask.set(task.id, pools);
    }
    return pools;
  };
  /** 每条记录出一个代表：有空位 = 空位里最久没叫的那个（load 0），全忙 = load 1。 */
  const representatives = (): DispatchWorker[] =>
    groups.map((group) => {
      let chosen: WorkerSlot | null = null;
      for (const slot of group.slots) {
        if ((loads.get(slot.id) ?? 0) > 0) continue;
        if (chosen === null || wokeEarlier(wakeMap.get(slot.id), wakeMap.get(chosen.id))) chosen = slot;
      }
      return {
        id: chosen?.id ?? '',
        capabilityKey: group.capabilityKey,
        record: group.record,
        pool: group.pool,
        load: chosen === null ? 1 : 0,
        lastWakeAt: chosen === null ? null : wakeMap.get(chosen.id) ?? null,
      };
    });

  let ticketed = 0;
  let candidates = 0;
  for (const task of considered) {
    const exclusion = pullCandidateExclusion(task, { tasks, missions, now, holds });
    exclusions.set(task.id, exclusion);
    if (exclusion === 'held_for_other') {
      // 已点名、软预留还在 ⇒ 等那个 worker 来领，本拍不派也不算「无人可领」。
      ticketed += 1;
      outcomeOf.set(task.id, 'ticket_pending');
      continue;
    }
    if (exclusion) {
      count(task.id, exclusion);
      stuck.set(task.id, [exclusion]);
      continue;
    }
    if (overlapsAny(task, named)) {
      count(task.id, 'mutual_exclusion');
      continue;
    }
    const { eligible, verdicts } = rankWorkersForTask(task, representatives(), liveContext, poolsOf(task));
    if (eligible.length === 0) {
      const universal = universalBlock(verdicts);
      count(task.id, universal.block);
      stuck.set(task.id, universal.blocks);
      continue;
    }
    candidates += 1;
    if (plans.length >= tuning.maxPlansPerTick) {
      count(task.id, 'plan_cap');
      continue;
    }
    // 成交：排序第一的那条记录里序号最小的空位（同一条记录的空位得分相同）。
    const best = eligible[0];
    const group = groups.find((item) => item.capabilityKey === best.worker.capabilityKey);
    const slot = group?.slots.find((item) => item.id === best.worker.id) ?? null;
    if (!group || !slot) {
      // 走不到（代表一定来自某条记录的空位）；真到了如实记成没空位，不让这条任务从账上消失。
      count(task.id, 'worker_busy');
      continue;
    }
    const pool = group.pool;
    // 半开态的第一个计划就是那个探活名额（名额被占的池在池门那里已经拦下了）。
    const probing = runtimes[pool].phase === 'half_open';
    plans.push({
      taskId: task.id,
      alternatives: [],
      hints: [task.id],
      worker: { id: slot.id, capabilityKey: group.capabilityKey, pool },
      probe: probing,
      requireReview: best.requireReview,
      score: best.score.total,
    });
    planWorkers.push({ ...best.worker, id: slot.id, load: 0 });
    named.push(task);
    namedIds.add(task.id);
    // 拍内副作用：并发位占上；池在办 +1、唤醒节流、探活名额、分摊计数。
    loads.set(slot.id, 1);
    wakeMap.set(slot.id, now);
    const effect = effects[pool];
    effect.wokeAt = now;
    effect.dispatched += 1;
    effect.planned += 1;
    if (probing) effect.probeStartedAt = now;
    served[pool] = effect.dispatched;
    livePools[pool] = {
      ...livePools[pool],
      inFlight: livePools[pool].inFlight + 1,
      probeBusy: effect.probeStartedAt !== null,
      throttledUntil: now + poolWakeIntervalMsOf(pool, policy, tuning),
    };
  }

  // ---- 5. 第二遍：给每个计划配备选（同一个 worker 可领、与本拍全部已点名的任务互不互斥）
  const alternativePool = considered.filter(
    (task) => !namedIds.has(task.id) && outcomeOf.get(task.id) !== 'ticket_pending'
  );
  for (let index = 0; index < plans.length; index += 1) {
    const plan = plans[index];
    const worker = planWorkers[index];
    const alternatives: string[] = [];
    let scanned = 0;
    for (const task of alternativePool) {
      if (alternatives.length >= MAX_ALTERNATIVES || scanned >= MAX_ALTERNATIVE_SCAN) break;
      if (namedIds.has(task.id)) continue;
      scanned += 1;
      if (overlapsAny(task, named)) continue;
      const verdict = matchTaskWorker(task, worker, baseContext, poolsOf(task));
      if (!verdict.ok) continue;
      alternatives.push(task.id);
      named.push(task);
      namedIds.add(task.id);
    }
    // 成交后补上备选：票面 = [首选, ...备选]。
    plans[index] = { ...plan, alternatives, hints: [plan.taskId, ...alternatives] };
    for (const taskId of alternatives) {
      // 被点作备选的任务不算被挡下：第一遍记下的那条规则撤回。
      const earlier = outcomeOf.get(taskId);
      if (earlier !== undefined) blockedCounts[earlier] = Math.max(0, (blockedCounts[earlier] ?? 0) - 1);
      outcomeOf.delete(taskId);
    }
  }
  // 一条任务一拍只点一次 ⇒ 各计划的备选互不重复，直接相加。
  let alternatives = 0;
  for (const plan of plans) alternatives += plan.alternatives.length;

  // ---- 6. 无人可领：等超过 unmatchedTimeoutMs、这一拍没有任何 worker 可领、也没被点作备选
  //       且挡下它的是持续性原因（瞬态门不算，SAC FIX2 · F-22，见 TRANSIENT_MATCH_BLOCKS）。
  //       `blocked` 摘要照旧记全：这一拍谁被哪条规则挡下是事实；这里只决定要不要把它报成「无人可领」。
  const unmatchedAll: UnmatchedTask[] = [];
  for (const task of considered) {
    if (namedIds.has(task.id)) continue;
    const blocks = stuck.get(task.id);
    if (!blocks || blocks.length === 0) continue;
    // 同一道门上有工人只是被瞬态条件挡着 ⇒ 清了就有人能领 ⇒ 不报。
    if (blocks.some(isTransientMatchBlock)) continue;
    const queuedMs = now - task.createdAt;
    if (queuedMs <= policy.unmatchedTimeoutMs) continue;
    const first = blocks[0];
    unmatchedAll.push({
      taskId: task.id,
      queuedMs,
      reason: UNMATCHED_REASON[first],
      blocks,
      detail: describeUnmatched(blocks),
    });
  }
  unmatchedAll.sort((left, right) => right.queuedMs - left.queuedMs || compareStrings(left.taskId, right.taskId));

  // ---- 汇总
  const blocked: Record<string, number> = {};
  for (const key of Object.keys(blockedCounts).sort(compareStrings)) {
    const total = blockedCounts[key] ?? 0;
    if (total > 0) blocked[key] = total;
  }
  let freeWorkers = 0;
  let workerCount = 0;
  for (const group of groups) {
    for (const slot of group.slots) {
      workerCount += 1;
      if ((loads.get(slot.id) ?? 0) === 0) freeWorkers += 1;
    }
  }
  const summary: DecisionSummary = {
    queued: queued.length,
    considered: considered.length,
    workers: workerCount,
    freeWorkers,
    candidates,
    plans: plans.length,
    alternatives,
    ticketed,
    blocked,
    unmatched: unmatchedAll.length,
    invalidWorkers: invalid,
  };

  const nextPools: Record<string, PoolRuntime> = {};
  const poolViews: PoolView[] = [];
  for (const pool of poolNames) {
    const runtime = runtimes[pool];
    const effect = effects[pool];
    const next: PoolRuntime = {
      lastWakeAt: effect.wokeAt,
      phase: runtime.phase,
      backoffLevel: runtime.backoffLevel,
      backoffUntil: runtime.backoffUntil,
      probeStartedAt: effect.probeStartedAt,
      lastErrorAt: runtime.lastErrorAt,
      generations: runtime.generations,
      dispatched: effect.dispatched,
    };
    nextPools[pool] = next;
    poolViews.push({
      pool,
      status: next.phase,
      capacity: capacityOf[pool] ?? 0,
      inFlight: livePools[pool]?.inFlight ?? 0,
      backoffLevel: next.backoffLevel,
      backoffUntil: next.backoffUntil,
      probeBusy: next.probeStartedAt !== null,
      breakerUntil: breakerUntilOf[pool] ?? 0,
      throttledUntil: livePools[pool]?.throttledUntil ?? 0,
      spent: basePools[pool]?.spent ?? 0,
      perHour: policy.budgets?.[pool]?.perHour ?? null,
      planned: effect.planned,
      dispatched: next.dispatched,
    });
  }
  // 只带叫过的并发位（没叫过的不占位）。
  const workerWakeAt: Record<string, number> = {};
  for (const [slotId, at] of wakeMap) workerWakeAt[slotId] = at;
  return {
    plans,
    summary,
    unmatched: unmatchedAll.slice(0, MAX_UNMATCHED_REPORT),
    pools: nextPools,
    poolViews,
    workerWakeAt,
  };
}
