/**
 * 文件职责：调度策略（DispatchPolicy）的**形状** —— 类型与受控词表。调度策略回答四件事：
 *   哪个池先领（priority）、强池留给谁（reserve）、各池怎么分摊（balance / weights）、预算多少
 *   （budgets），外加认领窗口、无人可领多久叫副驾、各难度够得着的档位。副驾与人商量后经 MCP 改它，
 *   引擎只执行（调度代码化设计 DESIGN.md §6）。本文件只有类型与常量，零运行期逻辑。
 * 输入：无。
 * 输出：DispatchPolicy 及子结构；受控词表（分摊模式 / 难度 / 档位 / 池用途）；策略格式版本号。
 * 禁止事项：
 *   1. 内置任何具体池名 / 模型族 / 任务类别 —— 通用工具不内置池，池由使用者部署时写入（DESIGN §3）；
 *   2. 放运行期逻辑 —— 校验在 validate.ts、缺省值在 defaults.ts、差异清单在 diff.ts；
 *   3. 碰 IO / 时钟 / 随机 —— core 是零 IO 纯逻辑层（架构铁律 LAW-2）。
 */

/**
 * 扇出闸的上限与策略段形状（SAC W1，PLATFORM-DESIGN §3.4）：类型唯一出处是
 * core/dispatch/fanout-gate.ts（契约单一事实源 LAW-5）—— 这里只以 import 引用。
 */
import type { FanoutLimits, FanoutPolicyFanout } from '../dispatch/fanout-gate';

export type { FanoutLimits, FanoutPolicyFanout };

/**
 * 策略的格式版本。文件里的 version 与它对不上（读不了的旧档或未来格式）按坏文件处理，
 * 不猜着往下读 —— 猜出来的策略会在泵里以没人预料的方式生效。
 */
export const DISPATCH_POLICY_VERSION = 1;

/**
 * 分摊模式：
 * - cheapest-first：按 priority 顺序吃满 —— 前一个池的并发位与预算用完才轮到下一个；
 * - weighted：按 weights 给各池分摊（解决「消耗不平均」）；
 * - manual：不自动分摊；具体怎么派由消费策略的调度泵切片定义，本模块只保存与校验取值。
 */
export type DispatchPolicyBalance = 'cheapest-first' | 'weighted' | 'manual';

export const DISPATCH_POLICY_BALANCE_MODES: readonly DispatchPolicyBalance[] = [
  'cheapest-first',
  'weighted',
  'manual',
];

/** 任务难度（入队时由副驾定，DESIGN §5.2）。 */
export type DispatchPolicyDifficulty = 'simple' | 'medium' | 'hard';

export const DISPATCH_POLICY_DIFFICULTIES: readonly DispatchPolicyDifficulty[] = [
  'simple',
  'medium',
  'hard',
];

/** worker 的能力档（DESIGN §4.1）：未知档没评测过，只能领简单任务。 */
export type DispatchPolicyTier = 'simple' | 'medium' | 'hard' | 'unknown';

export const DISPATCH_POLICY_TIERS: readonly DispatchPolicyTier[] = [
  'simple',
  'medium',
  'hard',
  'unknown',
];

/** 池可承接的任务用途：普通任务、仅钉死任务（看图评审例外）、仅看图评审。 */
export type DispatchPolicyUsageClass = 'standard' | 'pinned-only' | 'vision-review';

export const DISPATCH_POLICY_USAGE_CLASSES: readonly DispatchPolicyUsageClass[] = [
  'standard',
  'pinned-only',
  'vision-review',
];

/** 一个池：包含哪些模型族、同时能跑几个、可选的池级唤醒间隔与用途。 */
export interface DispatchPolicyPool {
  /**
   * 模型族（按提供方分族，如 qwen / minimax / glm）：这个池收哪些族的模型。
   * 消费者是评审任务的实现者族排除（`core/dispatch/match.ts`，SAC FIX3 · F-11）——
   * 池归属仍由 worker 画像上的 `pool` 标注逐字决定（A2-4 的口径），不看模型落在哪一族。
   */
  readonly modelFamilies: readonly string[];
  /** 这个池同时最多在跑几个任务（正整数）。 */
  readonly concurrency: number;
  /**
   * 这个池两次唤醒之间的最小间隔（毫秒，正数；SAC FIX3 · A2-5，B05 第 4 条「每个池的唤醒间隔
   * 来自策略」）。不写 = 用泵的全局可调项（`tuning.poolWakeIntervalMs`，服务按节拍填）。
   */
  readonly wakeIntervalMs?: number;
  /** 不写 = kimi 池为 pinned-only，其余池为 standard（读口见 usage-class.ts）。 */
  readonly usageClass?: DispatchPolicyUsageClass;
}

/** 谁先领。 */
export interface DispatchPolicyPriority {
  /** 缺省的池顺序：排在前面的先领。 */
  readonly default: readonly string[];
  /** 按任务类别（kind）单独排的池顺序；没列的类别走 default。 */
  readonly byKind: Readonly<Record<string, readonly string[]>>;
}

/** 强池只留给哪些活（主次）：列在 onlyFor 之外的活不给这个池。 */
export interface DispatchPolicyReserve {
  /** 活的类别（任务类别名或难度名，如 review / hard / integration）。 */
  readonly onlyFor: readonly string[];
}

/** 一个池的预算。 */
export interface DispatchPolicyBudget {
  /** 每小时最多花多少 token（正数）；不写 = 不限。 */
  readonly perHour?: number;
  /** 这些活（类别名或难度名）留一份预算（什么时候只放它们由调度泵切片定）；不写 = 不保留。 */
  readonly reserveFor?: readonly string[];
}

/** 难度 → 够得着的档位：这个难度的任务，哪些档位的 worker 可以领。 */
export type DispatchPolicyTierFloor = Readonly<
  Record<DispatchPolicyDifficulty, readonly DispatchPolicyTier[]>
>;

/**
 * 在制（mission WIP）上限段（task_1797184030939_47，**可选段**）：同一时刻一个项目实例里
 * 允许多少条编组任务在制（confirmed / running 各占一个名额；pending / awaiting_review 不占）。
 *
 * why 落在调度策略里而不是代码里：调度泵决定「还有没有位置派活」只认在制上限这一份 ——
 *   上限写死在代码里，副驾改不动，泵只能看着就绪队列里的活排队干等（活等在队列里，
 *   不会自己变少）。落在策略里，改策略不用改代码、不用重启。
 * why 逐实例：策略其余部分是「整个部署共用一份」，而在制名额是**每个项目实例各算各的**
 *   （A 实例在制满了，不该把 B 实例也堵住）—— 于是这一段是策略里唯一按实例分列的地方。
 */
export interface DispatchPolicyMissionWip {
  /**
   * 全实例缺省的在制上限（正整数 1..MAX_MISSION_WIP_LIMIT）。
   * 逐实例覆盖没提到的实例走它。
   */
  readonly limit: number;
  /**
   * 逐实例覆盖：项目实例 id → 该实例的在制上限（正整数 1..MAX_MISSION_WIP_LIMIT）。
   * 键是项目实例 id（如 wsp_sandbox / wsp_1a2b3c4d）。
   */
  readonly byInstance?: Readonly<Record<string, number>>;
}

/** 调度策略全文（一份配置，整个部署共用；不按项目实例隔离）。 */
export interface DispatchPolicy {
  /** 格式版本，现只有 1。 */
  readonly version: typeof DISPATCH_POLICY_VERSION;
  /** 池名 → 池。池名是其余各字段引用的键。 */
  readonly pools: Readonly<Record<string, DispatchPolicyPool>>;
  /** 谁先领。 */
  readonly priority: DispatchPolicyPriority;
  /** 池名 → 这个池只留给哪些活。 */
  readonly reserve: Readonly<Record<string, DispatchPolicyReserve>>;
  /** 高优先池的优先认领窗口（毫秒，正数）：窗口内它的首选别的池不抢。 */
  readonly claimGraceMs: number;
  /** 分摊模式。 */
  readonly balance: DispatchPolicyBalance;
  /** 池名 → 分摊权重（正数）；balance 为 weighted 时用。 */
  readonly weights: Readonly<Record<string, number>>;
  /** 池名 → 预算。 */
  readonly budgets: Readonly<Record<string, DispatchPolicyBudget>>;
  /** 有任务这么久（毫秒，正数）没人能领 → 叫副驾。 */
  readonly unmatchedTimeoutMs: number;
  /** 任务自带的 poolHint 是硬约束（true）还是只是建议（false）。 */
  readonly respectPoolHint: boolean;
  /** 难度 → 够得着的档位。 */
  readonly tierFloor: DispatchPolicyTierFloor;
  /**
   * 扇出闸（SAC W1，PLATFORM-DESIGN §3.4；**可选段**）：任务树深度上限与每层并发上限 ——
   * 超限的入队被拦（fanout_blocked），副驾裁决砍枝或提额。不写 = 用 core/dispatch 的
   * DEFAULT_FANOUT_LIMITS（缺省深度 3 / 每层 8）；byPool 逐池整组覆盖（哪个池烧得起钱，
   * 哪个池的闸就可以松 / 紧 —— 池名必须是 pools 里已定义的）。
   * why 可选而其它段必填：fanout 是 v1 格式的**后加段**，写 fanout 之前落盘的策略文件必须仍然合法
   * （缺字段不补缺省的纪律只对「写了的段」生效 —— 不写的段走代码里的缺省上限）。
   */
  readonly fanout?: FanoutPolicyFanout;
  /**
   * 在制上限段（task_1797184030939_47，**可选段**）：全局 limit + 逐实例覆盖 byInstance。
   * 不写 = 用缺省上限（DEFAULT_MISSION_WIP_LIMIT = 2，现行为不变）——
   *   调度泵与 stratix_mission_ready 读的都是这一份，改它不用改代码、不用重启。
   * why 可选而其余段必填：同 fanout —— 写这一段之前落盘的策略文件必须仍然合法
   *   （缺字段不补缺省的纪律只对「写了的段」生效：不写的段走代码里的缺省上限）。
   */
  readonly missionWip?: DispatchPolicyMissionWip;
  /**
   * 拉取保留槽（**可选段**，R4「派单式 C−N」口径）：每个池给**拉取式**保底留的并发位
   * （非负整数；不写 = 缺省 1（core/dispatch-policy/pull-reserve.ts 的 DEFAULT_PULL_RESERVE_SLOTS）；
   *   写 0 = 关闭保留 ⇒ 派单式与拉取式同用 C，逐字回到旧口径）。
   *
   * 池容量门（core/dispatch/match.ts 的 poolGate）按这把尺判：
   *   C = 池的总容量（`pools.*.concurrency`，口径不变）；
   *   N = 本段的值（保留槽数）；
   *   **派单式（push）请求只能用 C−N**（份额让位给保留槽）；
   *   **拉取式（pull）请求用满 C**（保留槽就是给它留的）。
   *
   * why 派单式让位：池的并发额度是**一池总账**。派单式（push，角色直派）把在办占满时，
   *   拉取式（pull，待领池）结构性饿死（2026-12-20 试点实证：WIP 4/4 全被 push 占满）⇒
   *   保留槽是给拉取式保底的位。拉取式那一侧的口径**逐字不变**（满 C 才挡）——
   *   既有「池满 ⇒ 这一拍不派」的判据不受保留槽影响。
   */
  readonly pullReserveSlots?: number;
}
