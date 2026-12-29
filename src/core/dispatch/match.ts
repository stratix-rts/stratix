/**
 * 文件职责：**调度泵的匹配**（SAC B05，DESIGN §5.3）—— 纯函数：一条任务此刻能不能派给这个 worker
 *   （不能的话是哪一条不满足），以及能派的话派给谁更合适（得分与排序）。
 * 输入：一条拉取式任务、worker 并发位（能力记录 A0 + 在办数 + 最近唤醒时刻）、当前副本的任务与编组任务、
 *   仍生效的软预留、现在生效的策略（A2）、各池此刻的运行态事实（退避 / 熔断 / 在办 / 预算，由 pump.ts 算好）。
 * 输出：`MatchVerdict`（可领 + 得分，或被哪条规则挡下）；一条任务的全部候选排序（`rankWorkersForTask`）。
 * 禁止事项：
 *   1. IO / 时钟 —— `now` 由调用方传入（core 零 IO；同一份输入永远同一份输出）；
 *   2. 另写一份互斥 / 依赖 / 软预留的判法 —— 原样调 A1 的 `pullCandidateExclusion`（core/task/claim.ts）：
 *      泵说的「可领」必须与 worker 去认领那一刻的裁决是同一把尺子，否则泵点了名、worker 去领却被拒；
 *   3. 另写一份档位 / 模态的判法 —— 档位取 A0 的 `competence`、下限取 A2 的 `tierFloor`，
 *      模态用 A0 的 `hasModality` / `isModalityAvailable`；
 *   4. 内置任何具体池名 / 模型族 / 任务类别 —— 池由策略给（DESIGN §3）；
 *   5. 在这里决定「一拍派几条」—— 那是 pump.ts 的事，本文件只回答「这一对行不行、谁更合适」。
 *
 * ============ 可领（DESIGN §5.3）============
 *   能力档够（tierFloor 取自策略）∧ 模型族不冲突（评审任务，SAC FIX3 · F-11）∧ 模态全覆盖 ∧
 *   标签要求满足 ∧ 不互斥 ∧ worker 有空位 ∧ 池可用。
 *   六道门按这个次序判，报**第一条**不满足的（`MatchBlock`）：
 *   ① 不互斥 —— A1 的三条排除原样复用：dependency_unmet / scope_conflict / held_for_other；
 *   ② 档位与族 —— 任务的 family × difficulty 对得上 worker 的 competence，且这个档在策略的 tierFloor 里
 *      （登记表里一个 worker 都没有 ⇒ no_worker，也归这道门）；
 *      评审任务（kind = review）记了实现者（`reviewOf`）⇒ 评审 worker 所在池的模型族
 *      （策略 `pools.*.modelFamilies`）不得与实现者同族 ⇒ family_conflict（自己不评审自己）；
 *      没标 family 或 difficulty 的任务不过档位门（入队工具的口径是「缺省不标」，没有依据替它定档）；
 *   ③ 模态 —— needs 逐项：worker 没声明具备 ⇒ modality_missing；具备但它依赖的通道此刻不通
 *      （所在的池在退避或熔断中，DESIGN §4.2）⇒ modality_unavailable；
 *   ④ 标签 —— requires 是 worker 标签的子集、excludes 与 worker 标签不相交；
 *   ⑤ 池 —— 见下面的池门；
 *   ⑥ 空位 —— 这个并发位此刻没有在办任务、也没有没消费的唤醒票。
 *
 * ============ 池门（按次序）============
 *   pool_hint            respectPoolHint（或 balance = manual）下，poolHint 是硬约束；
 *                        显式点到 pinned-only 池时也视为钉死，池满只在原池排队；
 *   pool_reserved        策略的 reserve 把这个池只留给 onlyFor 点名的活（任务类别名或难度名），
 *                        或 pools.*.usageClass 不允许它承接这条任务；
 *   claim_grace          入队起 claimGraceMs 内只有**首选池**能领（首选池 = 结构上对这条任务开放、
 *                        且有能力对得上的第一个池）；窗口内首选池这会儿不可用 ⇒ 等，不给低优先池；
 *                        weighted 分摊下各池是平级，没有「高优先池」，不设这道门；
 *   pool_throttled       池级唤醒节流：离上一次唤醒不够久（防一拍里把整池叫醒）；
 *   pool_backoff         上游报错后的短退避还没到期（DESIGN §9.7）；
 *   pool_breaker_open    限流熔断器那边这条通道还在冷却（复用它的读口）；
 *   pool_half_open       退避期满的半开态：只放一个探活名额，名额已被占；
 *   pool_lane_unhealthy  零产出判死账达熔断阈值的车道（@since task_1798549269842_121）——
 *                        排除（本拍别派它），不是挂起；心跳/复位清账 ⇒ 自动回岗；
 *   pool_full            池的在办数（含没消费的唤醒票）到了策略的 concurrency；
 *                        口径（R4「派单式 C−N」）：C = 池的总容量（concurrency），
 *                        N = 拉取保留槽数（缺省 1，可配 0 关闭）——
 *                        **拉取式（pull）用满 C，派单式（push）只能用 C−N**（份额让位给保留槽）；
 *   pool_budget          本小时预算用尽 ⇒ 停派；
 *   pool_budget_reserved  只剩保留份额（四分之一）⇒ 只放 reserveFor 点名的活。
 *
 * ============ 得分（DESIGN §5.3）============
 *   得分 = 池优先级 + 标签契合 + 档位刚好够 + 负载最低 + 最久没用 —— 五个分项各归一到 [0, 1]，
 *   按固定权重加权（`MATCH_WEIGHTS`）。策略里的 `weights` 是**池的分摊权重**（A2），不是分项权重；
 *   它进的是「池优先级」这一项，怎么进看 balance：
 *   - cheapest-first / manual：池次序是**主键**（先比 poolRank，再比得分）—— 「前一个池的并发位与预算
 *     用完才轮到下一个」是字典序，加权和会让负载更低的后位池反超，与策略语义相悖；
 *   - weighted：按 weights 给各池分摊 —— 取「已派单数 / 权重」最小的池先轮到（光滑加权轮转，
 *     长期份额恰等于权重比），同池内再比得分。
 *   分项口径：标签契合 = worker 的标签里有 `kind:<任务类别>`；档位刚好够 = 档位恰是下限里最低的那一档
 *   （高出一档扣一半、两档扣光 —— 强池留给更难的活）；负载最低 = 所在池的空闲率；最久没用 =
 *   离上次唤醒的时长封顶一分钟（从没唤醒过算最久）。
 *   排序兜底：（能力记录键，并发位序号）—— 同一份输入永远同一个次序。
 *
 * @since SAC B05（调度泵）。
 */

import {
  hasModality,
  isModalityAvailable,
  type CapabilityRecord,
  type CompetenceTier,
  type Modality,
} from '../capability';
import {
  DEFAULT_TIER_FLOOR,
  poolUsageClassOf,
  pullReserveSlotsOf,
  type DispatchPolicy,
  type DispatchPolicyDifficulty,
  type DispatchPolicyUsageClass,
} from '../dispatch-policy';
import {
  isPullTask,
  pullCandidateExclusion,
  type PullCandidateExclusion,
  type WakeTicketHold,
} from '../task';
import type { CharacterTask, MissionView } from '../types';

// ============================================================================
// 入参的形状
// ============================================================================

/** 一个 worker 并发位：一条能力记录（A0）的一个位置。 */
export interface DispatchWorker {
  /** worker 身份：票面与认领记录里的 workerId（一个并发位一个身份 —— A1 的认领口径是「同一 worker 同时只有一条在办」）。 */
  readonly id: string;
  /** 能力记录的键（`<通道>+<模型>`）。 */
  readonly capabilityKey: string;
  readonly record: CapabilityRecord;
  /** 所在的池：能力记录的 pool（FIX4b · R3-08 起**必填** —— 缺 pool 的记录不在任何池，不进调度）。 */
  readonly pool: string;
  /** 这个并发位此刻占着几条在办任务（含没消费的唤醒票）：大于 0 = 没空位。 */
  readonly load: number;
  /** 最近一次被唤醒的时刻；从没唤醒过 = null。 */
  readonly lastWakeAt: number | null;
}

/** 一个池此刻的运行态事实（pump.ts 按在办、唤醒票、熔断读口算好；匹配只认入参）。 */
export interface DispatchPoolState {
  /** 在办上限：策略的 concurrency；策略里没有这个池 ⇒ 池内各记录 concurrency 之和。 */
  readonly capacity: number;
  /** 在办数（含没消费的唤醒票）。 */
  readonly inFlight: number;
  /** 退避到什么时候（0 = 没在退避）。 */
  readonly backoffUntil: number;
  /** 熔断器那边冷却到什么时候（0 = 没在冷却）。 */
  readonly breakerUntil: number;
  /** 半开态的探活名额已被占。 */
  readonly probeBusy: boolean;
  /**
   * 零产出判死账达阈值 ⇒ 这条车道**排除**（@since task_1798549269842_121）——
   * 泵按熔断读口的 `view.zeroOutputDeaths` 算好（匹配只认入参，判据在 pump.ts）。
   * why 用布尔而不是计数：匹配面只回答「这个池此刻能不能接」，阈值判据单源在泵。
   * why 可选：`DispatchPoolState` 是跨面契约，旧桩没带它 = 没出过事（缺省不排除）。
   */
  readonly laneUnhealthy?: boolean;
  /** 本小时已花（token）。 */
  readonly spent: number;
  /** 下一次允许唤醒的最早时刻（池级唤醒节流；0 = 不节流）。 */
  readonly throttledUntil: number;
}

/** 池门里被哪一条挡下。 */
export type PoolBlock =
  | 'pool_hint'
  | 'pool_reserved'
  | 'claim_grace'
  | 'pool_throttled'
  | 'pool_backoff'
  | 'pool_breaker_open'
  | 'pool_half_open'
  | 'pool_lane_unhealthy'
  | 'pool_full'
  | 'pool_budget'
  | 'pool_budget_reserved';

/** 一条任务派给一个 worker 被挡下的原因（六道门，按判的次序）。 */
export type MatchBlock =
  | 'no_worker'
  | 'dependency_unmet'
  | 'scope_conflict'
  | 'held_for_other'
  | 'tier_insufficient'
  | 'family_conflict'
  | 'modality_missing'
  | 'modality_unavailable'
  | 'label_unmet'
  | 'label_excluded'
  | PoolBlock
  | 'worker_busy';

/** 六道门的次序（`MatchBlock` 按它归到第几道）。 */
const MATCH_STAGES: readonly (readonly MatchBlock[])[] = [
  ['dependency_unmet', 'scope_conflict', 'held_for_other'],
  ['no_worker', 'tier_insufficient', 'family_conflict'],
  ['modality_missing', 'modality_unavailable'],
  ['label_unmet', 'label_excluded'],
  [
    'pool_hint',
    'pool_reserved',
    'claim_grace',
    'pool_throttled',
    'pool_backoff',
    'pool_breaker_open',
    'pool_half_open',
    'pool_lane_unhealthy',
    'pool_full',
    'pool_budget',
    'pool_budget_reserved',
  ],
  ['worker_busy'],
];

/** 这条规则是第几道门（0 起；不认识的键按最后一道）。 */
export function matchStage(block: MatchBlock): number {
  const index = MATCH_STAGES.findIndex((stage) => stage.includes(block));
  return index < 0 ? MATCH_STAGES.length - 1 : index;
}

export interface MatchContext {
  readonly now: number;
  /** 现在生效的策略（A2）。 */
  readonly policy: DispatchPolicy;
  /** 当前副本内的全部任务（排队 + 在办；判互斥用）。 */
  readonly tasks: readonly CharacterTask[];
  /** 当前副本内的编组任务（判依赖用）。 */
  readonly missions: readonly MissionView[];
  /** 仍生效的软预留（任务 id → 持有人）。 */
  readonly holds: ReadonlyMap<string, WakeTicketHold>;
  /** 各池此刻的运行态事实。 */
  readonly pools: Readonly<Record<string, DispatchPoolState>>;
  /** 出现过的全部池名（策略里的 ∪ worker 所在的；已去重排序）。 */
  readonly knownPools: readonly string[];
  /** 各池累计派出去的单数（weighted 分摊用）。 */
  readonly served: Readonly<Record<string, number>>;
  /**
   * 拉取保留槽数的**运行期覆盖值**（R4「派单式 C−N」口径；没给 = 读策略里的
   * `pullReserveSlots`，策略里也没写 = 缺省 1）。
   * why 是覆盖值而不是直接写进策略：策略是落盘的快照，服务层的配置面（泵设置）不改它 ——
   *   保留槽是**读口**（core/dispatch-policy/pull-reserve.ts 的 `pullReserveSlotsOf`）。
   */
  readonly pullReserveSlots?: number;
  /**
   * 调用方已经算过的 A1 排除结论（任务 id → 原因，或 null = 没被排除）。给了就不再重算 ——
   * 泵一条任务要对全部 worker 各判一次，依赖 / 互斥那部分与 worker 无关，算一次就够。
   * （它比逐 worker 重算更严：不带身份算 ⇒ 任何软预留都拦；对有空位的 worker 两者结论相同 ——
   *   自己的软预留来自自己没消费的票、自己的在办任务，有其中一样就不是空位。）
   */
  readonly exclusions?: ReadonlyMap<string, PullCandidateExclusion | null>;
}

/** 一条任务的有效池次序与首选池（每条任务每拍算一次）。 */
export interface TaskPools {
  /**
   * 有效池次序：poolHint 点名的池排最前（硬约束或钉到 pinned-only 池时只有它们），接策略的 priority（byKind 没列的类别走 default），
   * 没被排到的池按名字码位序垫底。
   */
  readonly order: readonly string[];
  /** 首选池：结构上对这条任务开放、且有能力对得上的 worker 的第一个池；一个都没有 = undefined。 */
  readonly firstChoice: string | undefined;
}

/** 匹配结论：可领（带得分）或被哪条规则挡下。 */
export type MatchVerdict =
  | {
      readonly ok: true;
      readonly score: MatchScore;
      /** worker 是未知档（A0：未知档领的活必须过评审）。 */
      readonly requireReview: boolean;
    }
  | { readonly ok: false; readonly block: MatchBlock; readonly detail: string };

export type MatchFactor = 'pool' | 'label' | 'fit' | 'load' | 'idle';

export interface MatchScore {
  /** 池优先级。 */
  readonly pool: number;
  /** 标签契合。 */
  readonly label: number;
  /** 档位刚好够。 */
  readonly fit: number;
  /** 负载最低（所在池的空闲率）。 */
  readonly load: number;
  /** 最久没用。 */
  readonly idle: number;
  /** 加权和。 */
  readonly total: number;
  /** 池在有效次序里的位次（越小越先；不在次序里 = -1）。 */
  readonly poolRank: number;
  /** weighted 分摊下这个池的「已派 / 权重」比（越小越该轮到它）。 */
  readonly servedRatio: number;
}

/**
 * 得分各分项的权重（和为 1）。
 * why 是固定值：策略里的 `weights` 是池的分摊权重（A2），策略里没有分项权重这一项。
 */
export const MATCH_WEIGHTS: Readonly<Record<MatchFactor, number>> = {
  pool: 0.3,
  label: 0.2,
  fit: 0.2,
  load: 0.15,
  idle: 0.15,
};

/** 「最久没用」封顶多久：离上次唤醒超过一分钟就算满。 */
export const IDLE_FULL_MS = 60_000;

/** 预算保留份额：只剩这么多（占 perHour 的比例）时，池只放 reserveFor 点名的活。 */
export const BUDGET_RESERVE_FRACTION = 0.25;

/** 没标 family / difficulty 的任务的「档位刚好够」取中性值（人人一样，不影响排序）。 */
const NEUTRAL_FIT = 0.5;

/** 档位由低到高（unknown 没评过，按最低算 —— 它只能领简单任务）。 */
const TIER_ORDER: Readonly<Record<CompetenceTier, number>> = { unknown: 0, simple: 0, medium: 1, hard: 2 };

const EXCLUSION_DETAIL: Readonly<Record<Exclude<PullCandidateExclusion, never>, string>> = {
  dependency_unmet: '任务挂的编组任务有未满足的依赖',
  scope_conflict: '写范围与某条在办任务重叠（互斥）',
  held_for_other: '别的 worker 的唤醒票把这条任务点作首选，软预留还没过',
};

/** 能力门的几条（没人登记 / 档位 / 同族评审 / 模态缺 / 标签）。 */
type CapabilityBlock =
  | 'no_worker'
  | 'tier_insufficient'
  | 'family_conflict'
  | 'modality_missing'
  | 'label_unmet'
  | 'label_excluded';

const CAPABILITY_DETAIL: Readonly<Record<CapabilityBlock, (task: CharacterTask) => string>> = {
  no_worker: () => '能力登记表里没有任何 worker',
  tier_insufficient: (task) => `没有档位够得着 ${task.family ?? '?'}/${task.difficulty ?? '?'} 的 worker`,
  family_conflict: (task) =>
    `评审任务 ${task.id} 的实现者与候选 worker 所在池同模型族（评审必须异族，自己不评审自己）`,
  modality_missing: (task) => `没有 worker 具备模态 ${(task.needs ?? []).join(' / ')}`,
  label_unmet: (task) => `没有 worker 带全要求的标签 ${(task.labels?.requires ?? []).join(' / ')}`,
  label_excluded: (task) => `worker 带着任务排除的标签 ${(task.labels?.excludes ?? []).join(' / ')}`,
};

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function unique<T extends string>(values: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

function clamp01(value: number): number {
  if (!(value > 0)) return 0;
  return value > 1 ? 1 : value;
}

/** 这个难度的档位下限：策略的 tierFloor（空着就用 A2 的缺省表）。 */
function tierFloorFor(difficulty: DispatchPolicyDifficulty, policy: DispatchPolicy): readonly CompetenceTier[] {
  const floor = policy.tierFloor?.[difficulty];
  return floor && floor.length > 0 ? floor : DEFAULT_TIER_FLOOR[difficulty];
}

/** 这条任务是不是带看图模态的评审任务。 */
export function taskIsVisionReview(task: Pick<CharacterTask, 'labels' | 'needs'>): boolean {
  return task.labels?.kind === 'review' && (task.needs ?? []).includes('vision');
}

/** 池用途是否允许它承接这条任务；pinned-only 的显式 poolHint 由 poolHintIsHard 收紧成硬约束。 */
function poolUsageAllows(task: CharacterTask, pool: string, policy: DispatchPolicy): boolean {
  const usageClass: DispatchPolicyUsageClass = poolUsageClassOf(pool, policy);
  if (usageClass === 'standard') return true;
  if (taskIsVisionReview(task)) return true;
  return usageClass === 'pinned-only' && (task.poolHint ?? []).includes(pool);
}

/** 这条任务的 poolHint 是不是硬约束；显式钉到 pinned-only 池时不受 respectPoolHint 缺省影响。 */
export function poolHintIsHard(task: Pick<CharacterTask, 'poolHint'>, policy: DispatchPolicy): boolean {
  const hint = task.poolHint ?? [];
  return hint.length > 0 && (
    policy.respectPoolHint ||
    policy.balance === 'manual' ||
    hint.some((pool) => poolUsageClassOf(pool, policy) === 'pinned-only')
  );
}

/** 这条任务算不算 onlyFor / reserveFor 点名的那类活（任务类别名或难度名）。 */
export function taskIsNamedFor(
  task: Pick<CharacterTask, 'labels' | 'difficulty'>,
  names: readonly string[]
): boolean {
  const kind = task.labels?.kind;
  return (
    (kind !== undefined && names.includes(kind)) ||
    (task.difficulty !== undefined && names.includes(task.difficulty))
  );
}

/** 这个池结构上对这条任务开不开（硬 poolHint 与保留池两条 —— 它们不会因为等一等就变）。 */
function poolStructurallyOpen(task: CharacterTask, pool: string, policy: DispatchPolicy): boolean {
  if (poolHintIsHard(task, policy) && !(task.poolHint ?? []).includes(pool)) return false;
  if (!poolUsageAllows(task, pool, policy)) return false;
  const reserve = policy.reserve?.[pool];
  return !(reserve && reserve.onlyFor.length > 0 && !taskIsNamedFor(task, reserve.onlyFor));
}

/**
 * 池容量门该用哪把尺（R4「派单式 C−N」口径）—— **池满判据的唯一出处**。
 *
 *   C = 池的总容量（`state.capacity` = 策略里的 `pools.*.concurrency`；口径不变）；
 *   N = 拉取保留槽数（`pullReserveSlotsOf` 读出来；缺省 1，可配 0 关闭）；
 *   **派单式（push）请求只能用 C−N**（份额让位给保留槽）；
 *   **拉取式（pull）请求用满 C**（保留槽就是给它留的）。
 *
 * why 派单式让位：池的并发额度是**一池总账**。派单式（push，角色直派）把在办占满时，
 *   拉取式（pull，待领池）结构性饿死（2026-12-20 试点实证：WIP 4/4 全被 push 占满）⇒
 *   保留槽是给拉取式保底的位。
 * why 拉取式那一侧逐字不变：既有「池满 ⇒ 这一拍不派」的判据（core 的 `pool_full` 硬门，
 *   泵服务与 core 的单测都钉着它）判的是**拉取式**的活 —— 保留槽不得放松它。
 *   ⇒ 保留槽缺省 1 之所以敢开，是因为它根本不动拉取式这一侧的尺子。
 * why 保留槽是 N 个「位」而不是一份额度：它只让**派单式**少用 N 个位，池的总容量 C 不变
 *   （在办数是同一个计数器 ⇒ 两边的门都对着它判 ⇒ 池的在办永远不超过 C）。
 *
 * 返回值 = 这条请求此刻能占的上限（在办数达到它就挡）：
 *   0 = 一个位都没有（派单式被保留槽挤没了 ⇒ 恒挡）；
 *   capacity ≤ 0 = 不限（池不在策略里 / 没配上限 —— 沿用既有口径，不拦）。
 */
export function poolCapacityLimitFor(
  task: Pick<CharacterTask, 'source'>,
  capacity: number,
  reserveSlots: number
): number {
  if (capacity <= 0) return capacity; // 0 = 不限（既有口径：池没配上限就不拦）
  if (isPullTask(task)) return capacity; // 拉取式：满 C（保留槽是给它的）
  return Math.max(0, capacity - reserveSlots); // 派单式：C−N
}

/** 这条任务的有效池次序（见 `TaskPools.order`）。 */
export function effectivePoolOrder(
  task: Pick<CharacterTask, 'labels' | 'poolHint'>,
  policy: DispatchPolicy,
  knownPools: readonly string[]
): readonly string[] {
  const hint = task.poolHint ?? [];
  if (poolHintIsHard(task, policy)) return unique(hint);
  const kind = task.labels?.kind;
  const ranked = (kind !== undefined ? policy.priority.byKind[kind] : undefined) ?? policy.priority.default;
  return unique([...hint, ...ranked, ...[...knownPools].sort(compareStrings)]);
}

/**
 * 评审任务的实现者模型族（SAC FIX3 · F-11）：`reviewOf.family` 直接记的，加 `reviewOf.pool`
 * 在策略里的 `modelFamilies`（池不在策略里 / 没写族 ⇒ 判不了，那一份不计入）。
 * 任务不是评审任务（kind ≠ review）或没记实现者 ⇒ null = 不做族排除。
 */
export function implementerFamiliesOf(task: CharacterTask, policy: DispatchPolicy): readonly string[] | null {
  if (task.labels?.kind !== 'review') return null;
  const reviewOf = task.reviewOf;
  if (!reviewOf) return null;
  const families: string[] = [];
  if (reviewOf.family !== undefined && reviewOf.family.length > 0) families.push(reviewOf.family);
  if (reviewOf.pool !== undefined && reviewOf.pool.length > 0) {
    const fromPool = policy.pools?.[reviewOf.pool]?.modelFamilies;
    if (fromPool !== undefined) families.push(...fromPool);
  }
  return families.length > 0 ? families : null;
}

/** 这个 worker 所在池的模型族（策略里没这个池 ⇒ undefined = 判不了）。 */
function reviewerPoolFamilies(pool: string, policy: DispatchPolicy): readonly string[] | undefined {
  return policy.pools?.[pool]?.modelFamilies;
}

/**
 * 一条记录的能力对不对得上这条任务（档位 / 同族评审 / 具备的模态 / 标签；不看此刻的通道通不通）。
 * 对得上返回 null，否则返回第一条不满足的。
 */
function capabilityBlock(
  task: CharacterTask,
  record: CapabilityRecord,
  policy: DispatchPolicy
): CapabilityBlock | null {
  const { family, difficulty } = task;
  if (family && difficulty) {
    // 没评测过的族按 unknown（与 A0 的 canTakeDifficulty 同一句）。
    const tier = record.competence?.[family] ?? 'unknown';
    if (!tierFloorFor(difficulty, policy).includes(tier)) return 'tier_insufficient';
  }
  // 评审任务的实现者族排除（SAC FIX3 · F-11）：候选池的模型族与实现者有交集 ⇒ 挡下。
  // 任何一边判不出族（池不在策略里 / 任务没记实现者）都不排除 —— 没有依据就不硬猜。
  const implementerFamilies = implementerFamiliesOf(task, policy);
  if (implementerFamilies !== null) {
    // pool 必填（FIX4b · R3-08）：缺 pool 的记录不在任何池，判不出评审族（不回退记录键当池名猜）。
    const reviewerFamilies = record.pool === undefined ? undefined : reviewerPoolFamilies(record.pool, policy);
    if (reviewerFamilies !== undefined && implementerFamilies.some((one) => reviewerFamilies.includes(one))) {
      return 'family_conflict';
    }
  }
  for (const need of task.needs ?? []) {
    // 词表外的模态名：没有 worker 声明具备它 ⇒ 同样按「没模态」处理（不猜它是什么）。
    if (!hasModality(record, need as Modality)) return 'modality_missing';
  }
  const labels = task.labels;
  if (labels?.requires?.some((required) => !record.labels.includes(required))) return 'label_unmet';
  if (labels?.excludes?.some((excluded) => record.labels.includes(excluded))) return 'label_excluded';
  return null;
}

/**
 * 算出一条任务的有效池次序与首选池（`TaskPools`）。
 * 首选池只看**结构上**成立的条件（硬 poolHint、保留池、能力对得上）—— 首选池这会儿满着 / 在退避
 * 不改变它是首选这件事，那正是 claimGrace 窗口要等的对象。
 */
export function prepareTaskPools(
  task: CharacterTask,
  records: readonly CapabilityRecord[],
  context: Pick<MatchContext, 'policy' | 'knownPools'>
): TaskPools {
  const order = effectivePoolOrder(task, context.policy, context.knownPools);
  const firstChoice = order.find(
    (pool) =>
      poolStructurallyOpen(task, pool, context.policy) &&
      // pool 必填（FIX4b · R3-08）：缺 pool 的记录不属于任何池 ⇒ 永不入选（不再回退「记录键当隐式池」）。
      records.some((record) => record.pool === pool && capabilityBlock(task, record, context.policy) === null)
  );
  return { order, firstChoice };
}

/** 池在策略里的分摊权重（没写或不是正数 ⇒ 按 1 算）。 */
function poolWeight(pool: string, policy: DispatchPolicy): number {
  const weight = policy.weights?.[pool];
  return weight !== undefined && weight > 0 ? weight : 1;
}

/** 池门：这个池此刻对这条任务开不开（按文件头的次序判，报第一条挡下的）。 */
function poolGate(
  task: CharacterTask,
  pool: string,
  state: DispatchPoolState | undefined,
  context: MatchContext,
  pools: TaskPools
): { readonly block: PoolBlock; readonly detail: string } | null {
  const { policy, now } = context;
  if (poolHintIsHard(task, policy) && !(task.poolHint ?? []).includes(pool)) {
    return { block: 'pool_hint', detail: `poolHint 是硬约束，任务没有点名池 ${pool}` };
  }
  if (!poolUsageAllows(task, pool, policy)) {
    return {
      block: 'pool_reserved',
      detail: `池 ${pool} 的 usageClass=${poolUsageClassOf(pool, policy)} 不承接这条任务`,
    };
  }
  const reserve = policy.reserve?.[pool];
  if (reserve && reserve.onlyFor.length > 0 && !taskIsNamedFor(task, reserve.onlyFor)) {
    return { block: 'pool_reserved', detail: `池 ${pool} 只留给 ${reserve.onlyFor.join(' / ')}` };
  }
  if (policy.balance !== 'weighted' && policy.claimGraceMs > 0 && now - task.createdAt < policy.claimGraceMs) {
    const first = pools.firstChoice;
    if (first !== undefined && first !== pool) {
      return {
        block: 'claim_grace',
        detail: `入队不到 ${policy.claimGraceMs} 毫秒：窗口内只有首选池 ${first} 能领`,
      };
    }
  }
  if (!state) return null;
  if (state.throttledUntil > now) {
    return { block: 'pool_throttled', detail: `池 ${pool} 离上一次唤醒不够久` };
  }
  if (state.backoffUntil > now) {
    return { block: 'pool_backoff', detail: `池 ${pool} 上游报错，退避到 ${state.backoffUntil}` };
  }
  if (state.breakerUntil > now) {
    return { block: 'pool_breaker_open', detail: `池 ${pool} 的通道在限流熔断中，冷却到 ${state.breakerUntil}` };
  }
  if (state.probeBusy) {
    return { block: 'pool_half_open', detail: `池 ${pool} 半开：探活名额已被占` };
  }
  if (state.laneUnhealthy === true) {
    // 零产出判死账达阈值（@since task_1798549269842_121）：这条车道连续零产出判死
    //   达熔断阈值 ⇒ 排除（本拍不派它）——**不是挂起**（别的池照常派）；
    //   账在成功心跳 / 人工复位时清零 ⇒ 车道自动回岗。
    return {
      block: 'pool_lane_unhealthy',
      detail: `池 ${pool} 的通道零产出判死累计达熔断阈值（lane_unhealthy），本拍排除、等心跳/复位回岗`,
    };
  }
  if (state.capacity > 0) {
    // R4「派单式 C−N」口径：拉取式用满 C，派单式只能用 C−N（份额让位给保留槽）。
    const limit = poolCapacityLimitFor(task, state.capacity, pullReserveSlotsOf(context.policy, context.pullReserveSlots));
    if (state.inFlight >= limit) {
      return {
        block: 'pool_full',
        detail: isPullTask(task)
          ? `池 ${pool} 在办已到上限 ${state.capacity}`
          : `池 ${pool} 在办已到上限 ${limit}（总容量 ${state.capacity}，派单式让位保留槽 ${state.capacity - limit}）`,
      };
    }
  }
  const budget = policy.budgets?.[pool];
  if (budget?.perHour !== undefined && budget.perHour > 0) {
    if (state.spent >= budget.perHour) {
      return { block: 'pool_budget', detail: `池 ${pool} 本小时预算已用尽（${budget.perHour}）` };
    }
    const reserveFor = budget.reserveFor ?? [];
    if (
      reserveFor.length > 0 &&
      budget.perHour - state.spent <= budget.perHour * BUDGET_RESERVE_FRACTION &&
      !taskIsNamedFor(task, reserveFor)
    ) {
      return { block: 'pool_budget_reserved', detail: `池 ${pool} 只剩保留份额，只放 ${reserveFor.join(' / ')}` };
    }
  }
  return null;
}

/** 档位刚好够：档位恰是下限里最低的那一档 = 1；高出一档扣一半，两档扣光。 */
function fitScore(task: CharacterTask, record: CapabilityRecord, policy: DispatchPolicy): number {
  const { family, difficulty } = task;
  if (!family || !difficulty) return NEUTRAL_FIT;
  const tier = record.competence?.[family] ?? 'unknown';
  const floorRank = Math.min(...tierFloorFor(difficulty, policy).map((item) => TIER_ORDER[item]));
  return clamp01(1 - (TIER_ORDER[tier] - floorRank) / 2);
}

function scoreMatch(
  task: CharacterTask,
  worker: DispatchWorker,
  state: DispatchPoolState | undefined,
  context: MatchContext,
  pools: TaskPools
): MatchScore {
  const { policy, now } = context;
  const poolRank = pools.order.indexOf(worker.pool);
  let poolScore: number;
  let servedRatio = 0;
  if (policy.balance === 'weighted') {
    const weight = poolWeight(worker.pool, policy);
    const maxWeight = Math.max(1, ...context.knownPools.map((pool) => poolWeight(pool, policy)));
    servedRatio = (context.served[worker.pool] ?? 0) / weight;
    poolScore = clamp01(weight / maxWeight);
  } else {
    poolScore = poolRank < 0 ? 0 : pools.order.length <= 1 ? 1 : clamp01(1 - poolRank / (pools.order.length - 1));
  }
  const kind = task.labels?.kind;
  const label = kind !== undefined && worker.record.labels.includes(`kind:${kind}`) ? 1 : 0;
  const fit = fitScore(task, worker.record, policy);
  const load = state && state.capacity > 0 ? clamp01(1 - state.inFlight / state.capacity) : 0;
  const idle = worker.lastWakeAt === null ? 1 : clamp01((now - worker.lastWakeAt) / IDLE_FULL_MS);
  const weights = MATCH_WEIGHTS;
  const total =
    Math.round(
      (poolScore * weights.pool + label * weights.label + fit * weights.fit + load * weights.load + idle * weights.idle) *
        1e6
    ) / 1e6;
  return { pool: poolScore, label, fit, load, idle, total, poolRank, servedRatio };
}

/**
 * 这条任务此刻能不能派给这个 worker（`MatchVerdict`）。纯函数：六道门按次序判，报第一条不满足的。
 *
 * @param task 排队中的拉取式任务。
 * @param worker 一个 worker 并发位。
 * @param context 副本内的任务、编组任务、软预留、策略、各池运行态。
 * @param pools 这条任务的有效池次序与首选池（`prepareTaskPools`）。
 */
export function matchTaskWorker(
  task: CharacterTask,
  worker: DispatchWorker,
  context: MatchContext,
  pools: TaskPools
): MatchVerdict {
  const { now } = context;
  // ① 不互斥：A1 的三条排除原样复用（依赖 / 与在办互斥 / 别人的软预留）。
  const exclusion = context.exclusions?.has(task.id)
    ? context.exclusions.get(task.id) ?? null
    : pullCandidateExclusion(task, {
        tasks: context.tasks,
        missions: context.missions,
        now,
        workerId: worker.id,
        holds: context.holds,
      });
  if (exclusion) return { ok: false, block: exclusion, detail: EXCLUSION_DETAIL[exclusion] };

  // ② 档位、③ 模态（具备）、④ 标签。
  const capability = capabilityBlock(task, worker.record, context.policy);
  if (capability) return { ok: false, block: capability, detail: CAPABILITY_DETAIL[capability](task) };

  // ③ 模态（此刻可用）：具备 ≠ 可用 —— 它依赖的通道此刻不通（所在的池在退避或熔断中）就用不上。
  const state = context.pools[worker.pool];
  const needs = task.needs ?? [];
  if (needs.length > 0) {
    const routeUp = !state || (state.backoffUntil <= now && state.breakerUntil <= now);
    const down = needs.find((need) => !isModalityAvailable(worker.record, need as Modality, routeUp));
    if (down !== undefined) {
      return { ok: false, block: 'modality_unavailable', detail: `模态 ${down} 具备，但它依赖的通道此刻不通` };
    }
  }

  // ⑤ 池、⑥ 空位。
  const gate = poolGate(task, worker.pool, state, context, pools);
  if (gate) return { ok: false, block: gate.block, detail: gate.detail };
  if (worker.load > 0) return { ok: false, block: 'worker_busy', detail: `worker ${worker.id} 没有空位` };

  const tier = task.family ? worker.record.competence?.[task.family] ?? 'unknown' : 'simple';
  return {
    ok: true,
    score: scoreMatch(task, worker, state, context, pools),
    requireReview: tier === 'unknown',
  };
}

/** 一个 worker 的匹配结论（可领或被挡下），排序前的原料。 */
export interface WorkerVerdict {
  readonly worker: DispatchWorker;
  readonly verdict: MatchVerdict;
}

/** 一个可领的候选（带得分）。 */
export interface ScoredWorker {
  readonly worker: DispatchWorker;
  readonly score: MatchScore;
  readonly requireReview: boolean;
}

/** 候选排序：见文件头「得分」—— 池次序（或分摊比）为主键，得分其次，最后按（记录键，并发位）兜底。 */
function compareWorkers(left: ScoredWorker, right: ScoredWorker, policy: DispatchPolicy): number {
  if (policy.balance === 'weighted') {
    const byServed = left.score.servedRatio - right.score.servedRatio;
    if (byServed !== 0) return byServed;
  } else {
    const byRank = left.score.poolRank - right.score.poolRank;
    if (byRank !== 0) return byRank;
  }
  const byTotal = right.score.total - left.score.total;
  if (byTotal !== 0) return byTotal;
  const byKey = compareStrings(left.worker.capabilityKey, right.worker.capabilityKey);
  return byKey !== 0 ? byKey : compareStrings(left.worker.id, right.worker.id);
}

/**
 * 算出这条任务的全部候选：可领的按得分排好（`eligible`），每个 worker 的结论都留着（`verdicts`）。
 * 同一份输入永远同一个次序。
 */
export function rankWorkersForTask(
  task: CharacterTask,
  workers: readonly DispatchWorker[],
  context: MatchContext,
  pools: TaskPools
): { readonly eligible: readonly ScoredWorker[]; readonly verdicts: readonly WorkerVerdict[] } {
  const verdicts: WorkerVerdict[] = workers.map((worker) => ({
    worker,
    verdict: matchTaskWorker(task, worker, context, pools),
  }));
  const eligible: ScoredWorker[] = [];
  for (const item of verdicts) {
    if (item.verdict.ok) {
      eligible.push({ worker: item.worker, score: item.verdict.score, requireReview: item.verdict.requireReview });
    }
  }
  eligible.sort((left, right) => compareWorkers(left, right, context.policy));
  return { eligible, verdicts };
}

/** 没有一个候选可领时：最靠后的那道**人人都没过得去**的门。 */
export interface UniversalBlock {
  /** 代表原因（同一道门里按判的次序的第一条）。 */
  readonly block: MatchBlock;
  /** 这道门上实际出现的全部原因。 */
  readonly blocks: readonly MatchBlock[];
}

/**
 * 人人都被挡下时，原因记在哪一条：所有 worker 都停在它或它之前的那道**最靠后的**门。
 * 例：worker 甲档位不够、worker 乙过了档位但没模态 ⇒ 记「没模态」（档位够的都没有模态）。
 * 登记表是空的 ⇒ `no_worker`。
 */
export function universalBlock(verdicts: readonly WorkerVerdict[]): UniversalBlock {
  if (verdicts.length === 0) return { block: 'no_worker', blocks: ['no_worker'] };
  let deepest = -1;
  for (const item of verdicts) {
    if (!item.verdict.ok && matchStage(item.verdict.block) > deepest) deepest = matchStage(item.verdict.block);
  }
  if (deepest < 0) return { block: 'no_worker', blocks: ['no_worker'] };
  const blocks = unique(
    verdicts
      .filter((item) => !item.verdict.ok && matchStage(item.verdict.block) === deepest)
      .map((item) => (item.verdict as { block: MatchBlock }).block)
  );
  blocks.sort((left, right) => MATCH_STAGES[deepest].indexOf(left) - MATCH_STAGES[deepest].indexOf(right));
  return { block: blocks[0], blocks };
}
