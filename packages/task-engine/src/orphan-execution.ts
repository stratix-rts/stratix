/**
 * 文件职责：**「执行体」的在场判据与孤儿任务收尾语义**（@since task_1797792082052_2）——
 *   外部 worker 进程死亡后任务没有受控停法的那个治理缺口（mission_103 SPEC · P1）。
 *
 * 事故形状（2026-12-21 02:2x，task_1797783332028_44）：worker（minimax CLI）的执行体死了，
 *   任务永远停在 `running` ⇒ 占死车道、编组任务撤不掉：
 *   - `stratix_task_cancel` → `task_not_cancellable`「本进程没有执行现场」；
 *   - `stratix_mission_cancel` → `illegal_transition`「先收尾挂载任务」；
 *   - `stratix_session_interrupt` → `unsupported_kind`（只支持 peer_chat）。
 *   ⇒ 两条入口互相堵死，孤儿任务没有出口。
 *
 * 本模块给出**三件东西**（都是纯函数 / 纯判据，宿主只负责喂事实与执行动作）：
 *   ① **执行体在场判据**（`classifyExecutionSite`）：一条 running 任务的执行体
 *      此刻还在不在 ⇒ `alive` / `gone` / `unknown`（判不了就 unknown，绝不猜成死）。
 *   ② **孤儿收尾判据**（`isOrphanSettlementEligible` / `orphanExecutionFailureText`）：
 *      「执行体没了」的任务可以落 failed，失败文案与失败码是**契约**（见下）。
 *   ③ **编组级联判据**（`planMissionCancelCascade`）：名下挂载任务里哪些是孤儿
 *      （可级联收尾）、哪些还活着 / 判不了（挡着撤编组）。
 *
 * 禁止事项：
 *   1. IO / 时钟 / 进程探针 —— 事实由宿主喂进来（本模块只判）；
 *   2. 新造任务相位 —— 孤儿收尾落**既有**的 `failed`（不新增第七态）；
 *   3. 新造「判死」口径 —— 事实只有三条来源（本进程执行现场 / 认领租约 / task_run 会话），
 *      逐条写死在本文件，宿主不得自创第四种；
 *   4. 越权收尾 —— 本模块只出「可不可以收尾」的判据，收尾动作由宿主的权威写面执行。
 *
 * @since task_1797792082052_2（mission_103 SPEC · P1 治理缺口：孤儿任务受控终止）。
 */

import { isPullTask } from './pull-task';
import { ORPHAN_EXECUTION_FAILURE_PREFIX } from './result';
import { isTerminalTaskStatus } from './task-machine';
import type { CharacterTask, TaskStatus } from './types';

/**
 * 执行体（worker 进程 / 执行现场）的在场状态。
 *
 * - `alive`   —— 执行体确定还活着（不许收尾）；
 * - `gone`    —— 执行体确定没了（可以按孤儿收尾）；
 * - `unknown` —— 判不了（**不许**收尾：宁可漏收，不可误杀正在跑的活儿）。
 */
export type ExecutionSiteState = 'alive' | 'gone' | 'unknown';

/**
 * 认领租约的状态（拉取式任务的口径）。
 *
 * - `live`    —— 租约未过期（外部 worker 名下有活儿，可能还活着）；
 * - `expired` —— 租约已过期（worker 心跳断了：现场没了）；
 * - `none`    —— 这条任务不是拉取式认领的（派单式，或压根没认领）。
 */
export type ClaimLeaseState = 'live' | 'expired' | 'none';

/**
 * task_run 会话的状态（执行现场在会话面的投影）。
 *
 * - `closed` / `interrupted` —— 会话已经收尾（执行那一轮结束了，任务却还写着 running ⇒ 孤儿形状）；
 * - `active` —— 会话还开着（**判不了**：进程可能还在跑，也可能是收尾没收干净）；
 * - `missing` —— 没有会话（读不到 / 从没建过 ⇒ 判不了）。
 */
export type TaskRunSessionState = 'closed' | 'interrupted' | 'active' | 'missing';

/** 一条任务的「执行体在场」事实包（宿主喂进来的全部事实，就这些）。 */
export interface ExecutionSiteFacts {
  /** 任务相位（只有 `running` 才谈得上执行体在场与否）。 */
  readonly status: TaskStatus;
  /**
   * **本进程**是否有这条任务的执行现场。
   *
   * - `true`  —— 有（执行体活着）；
   * - `false` —— 没有（本进程是唯一能执行它的地方 ⇒ 执行体没了）；
   * - `null`  —— 判不了（宿主没有这个探针 / 探针读不到）。
   */
  readonly inProcessSite: boolean | null;
  /** 认领租约状态（拉取式任务才有意义）。 */
  readonly claimState: ClaimLeaseState;
  /** task_run 会话状态。 */
  readonly sessionState: TaskRunSessionState;
}

/**
 * 判「执行体此刻在不在」（**唯一判据**）。
 *
 * 口径（逐条，顺序即优先级）：
 *   1. 任务不是 `running` ⇒ `unknown`（不适用：排队 / 待批准 / 终态都不谈执行体）；
 *   2. 本进程有执行现场 ⇒ `alive`（铁证：这一轮就在这儿跑着）；
 *   3. 拉取式认领的租约还活着 ⇒ `alive`（外部 worker 名下有活儿 ——
 *      **本进程没有现场不等于 worker 死了**，这是最容易误杀的一档，必须先排除）；
 *   4. 本进程明确没有执行现场 ⇒ `gone`（本进程是派单式任务的唯一执行处 ⇒ 现场没了就是没了）；
 *   5. 租约已过期 ⇒ `gone`（外部 worker 的心跳断了：现场没了）；
 *   6. task_run 会话已收尾（closed / interrupted）而任务还写着 running ⇒ `gone`
 *      （会话收尾是执行那一轮结束的坐实证据）；
 *   7. 其余 ⇒ `unknown`（判不了就不判 —— 绝不猜成死）。
 *
 * why 第 4 条放在第 5/6 条之前：判据强度上「本进程明确没有现场」比「租约过期」强
 *   （后者可能是 worker 忙于长推理没来得及续心跳）；但第 3 条必须先于第 4 条 ——
 *   拉取式任务的执行体**从来就不在本进程**，不先排除就会把还在跑的 worker 误判成死的。
 */
export function classifyExecutionSite(facts: ExecutionSiteFacts): ExecutionSiteState {
  if (facts.status !== 'running') return 'unknown';
  if (facts.inProcessSite === true) return 'alive';
  if (facts.claimState === 'live') return 'alive';
  if (facts.inProcessSite === false) return 'gone';
  if (facts.claimState === 'expired') return 'gone';
  if (facts.sessionState === 'closed' || facts.sessionState === 'interrupted') return 'gone';
  return 'unknown';
}

/**
 * 孤儿收尾的失败分类码与前缀（**契约**：`taskFailureCode` 靠人话前缀反推它）。
 *
 * why 单列一码：worker 进程死亡**不是**「这单做砸了」（那是 `task_failed` 之类），
 *   也不是「车道压根没起来」（那是 `spawn_failed`）—— 它是「活儿干到一半，执行体没了」。
 *   归因不同 ⇒ 下游分流不同（编组任务不连带烧掉，见 `missionDispositionForTaskFailure`）。
 *
 * where：常量本体住在 `result.ts`（失败码词表的唯一出处）；本模块只 import 使用，
 *   **不再导出**（`export *` 同名两处来源 ⇒ TS2308 歧义；消费面从 result.ts 取即可）。
 */

/** 孤儿收尾的失败原因全文（落 failed.output；首句带契约前缀）。 */
export function orphanExecutionFailureText(detail: string): string {
  return `${ORPHAN_EXECUTION_FAILURE_PREFIX}：${detail}`;
}

/**
 * 判「这条任务现在可以按孤儿收尾吗」（`running` + 执行体确定没了）。
 *
 * why 只认 `running`：排队中的任务有自己的撤销口（`task.cancel`），待批准的任务走
 *   审批续段的既有收尾（`stopTask` 的 awaiting_approval 分支），终态不改写历史 ——
 *   三条都不归本判据管（不越权收尾）。
 */
export function isOrphanSettlementEligible(facts: ExecutionSiteFacts): boolean {
  return facts.status === 'running' && classifyExecutionSite(facts) === 'gone';
}

/**
 * 从任务本身抽出「认领租约状态」（宿主喂事实时用；口径在本文件，不散落各处）。
 *
 * @param now 当前时刻（毫秒）；宿主注入 ⇒ 本模块零时钟。
 */
export function claimLeaseStateOf(
  task: Pick<CharacterTask, 'source' | 'claim'>,
  now: number,
): ClaimLeaseState {
  if (!isPullTask(task)) return 'none';
  const claim = task.claim;
  if (!claim) return 'none';
  if (claim.expiredAt !== undefined) return 'expired';
  return claim.leaseUntil > now ? 'live' : 'expired';
}

/**
 * 「执行体没了」的时刻（毫秒；判不出 ⇒ null）。
 *
 * 口径：**只有认领记录能给出这个时刻** —— 拉取式任务的执行体在外部 worker 那边，
 *   租约到期那一刻就是「现场没了」的时刻（`claim.expiredAt`）。
 * 派单式任务判不出（执行现场是进程内的 in-memory 事实，没有时间戳）⇒ null
 *   （⇒ 自动对账不碰它；显式 cancel 路径不受此限）。
 */
export function orphanGoneSinceOf(
  task: Pick<CharacterTask, 'source' | 'claim'>,
  now: number,
): number | null {
  if (!isPullTask(task)) return null;
  const claim = task.claim;
  if (!claim) return null;
  if (claim.expiredAt !== undefined) return claim.expiredAt;
  // 租约已过点但巡检还没标过期（巡检与对账之间的时间差）⇒ 用租约到期时刻当「没了」的起点。
  return claim.leaseUntil <= now ? claim.leaseUntil : null;
}

/**
 * 孤儿收尾的**宽限期**（毫秒）—— 执行体没了之后至少再等这么久才判死（**自动对账**用）。
 *
 * why 要宽限期：租约到期只说明「此刻没心跳」，不等于「worker 一定死了」
 *   （心跳迟到 / 网络抖动 / 巡检与对账之间的时间差都可能）⇒ 立刻判死会误杀还在跑的外 worker。
 *   宽限期取**一个租约周期**（缺省租约 15 分钟 —— 见 app 层 DEFAULT_CLAIM_LEASE_MS）：
 *   再过一个完整租约周期仍没人续租 / 重新认领 ⇒ 现场确实没了（epoch 已递增，
 *   旧 worker 本来也已交不回交付 —— 不收它，这条任务只会永远 running）。
 *
 * why 不影响显式路径：`stratix_task_cancel` / 编组级联是**有人明确要求收尾**，
 *   那条路不等宽限期（人已经说「它没了，收掉」）。
 */
export const ORPHAN_SETTLE_GRACE_MS = 15 * 60_000;

/**
 * 判「现在该不该把这条孤儿收掉」（**自动对账**用；显式 cancel / 编组级联不等宽限期）。
 *
 * 三条全中才收：
 *   ① 执行体确实没了（`isOrphanSettlementEligible`）；
 *   ② 「没了多久」判得出来（`goneSince` 不为 null —— 判不出就不自动收）；
 *   ③ 没了至少 `graceMs`（缺省 `ORPHAN_SETTLE_GRACE_MS`）。
 */
export function isOrphanSettlementDue(
  facts: ExecutionSiteFacts,
  goneSince: number | null,
  now: number,
  graceMs: number = ORPHAN_SETTLE_GRACE_MS,
): boolean {
  if (!isOrphanSettlementEligible(facts)) return false;
  if (goneSince === null) return false;
  return now - goneSince >= graceMs;
}

/**
 * task_run 会话的**最小投影**（结构化类型 —— 本模块不依赖 core 的 WorldState 契约）。
 *
 * why 用结构类型：会话面住在 core 契约里，而本模块是**零依赖**的领域判据
 *   （不得 import core 契约面）⇒ 只认它要的三个字段。
 */
export interface TaskRunSessionLike {
  readonly kind: string;
  readonly refId?: string;
  readonly status: string;
}

/**
 * 某任务的 task_run 会话相位（会话面 → 事实包的第四个输入）。
 *
 * why 会话是独立证据：执行那一轮结束时会话收尾（closed / interrupted），
 *   而任务还写着 running ⇒ 孤儿形状（会话面坐实「执行体没了」）。
 *   会话**缺失 / 还开着** ⇒ 判不了（会话开着不代表进程还活着 —— 收尾没收干净也会这样）。
 */
export function taskRunSessionStateOf(
  sessions: readonly TaskRunSessionLike[] | undefined,
  taskId: string,
): TaskRunSessionState {
  const found = (sessions ?? []).find(
    (session) => session.kind === 'task_run' && session.refId === taskId,
  );
  if (!found) return 'missing';
  if (found.status === 'closed') return 'closed';
  if (found.status === 'interrupted') return 'interrupted';
  return 'active';
}

/**
 * 一条挂载任务在编组级联里的位置（最小投影；宿主不必把整条任务交进来）。
 */
export interface MissionCascadeTaskView {
  readonly id: string;
  readonly status: TaskStatus;
}

/** 编组级联的判据入参。 */
export interface MissionCancelCascadeInput {
  /** 名下**非终态**的挂载任务（宿主自己筛好终态；本模块不重复判终态）。 */
  readonly mountedTasks: readonly MissionCascadeTaskView[];
  /**
   * 事实取用口（**同步**）：宿主先把事实收齐（探针多半是异步的），再用它喂判据。
   * 缺这条任务的 fact ⇒ 判不了（挡着，不收尾）。
   */
  readonly factsOf: (taskId: string) => ExecutionSiteFacts | null;
}

/** 编组级联的判据结果。 */
export interface MissionCancelCascadePlan {
  /** 可级联收尾的孤儿任务 id（执行体确定没了）。 */
  readonly orphanTaskIds: readonly string[];
  /** 挡着撤编组的任务 id（还活着 / 判不了）。 */
  readonly blockingTaskIds: readonly string[];
  /** 收尾完孤儿之后，这条编组**能不能**撤（= 没有挡着的了）。 */
  readonly canCancel: boolean;
}

/**
 * 判「这条编组名下哪些挂载任务是孤儿」（编组级联收尾的判据）。
 *
 * 口径：逐条挂载任务过 `isOrphanSettlementEligible` ——
 *   能收的进 `orphanTaskIds`，收不了的（活着 / 判不了）进 `blockingTaskIds`。
 *   **判不了的也算挡着**：宁可让调用方如实说「还差哪几条」，不可把活儿连坐掉。
 */
export function planMissionCancelCascade(
  input: MissionCancelCascadeInput,
): MissionCancelCascadePlan {
  const orphanTaskIds: string[] = [];
  const blockingTaskIds: string[] = [];
  for (const task of input.mountedTasks) {
    if (isTerminalTaskStatus(task.status)) continue;
    const facts = input.factsOf(task.id);
    if (facts && isOrphanSettlementEligible(facts)) orphanTaskIds.push(task.id);
    else blockingTaskIds.push(task.id);
  }
  return {
    orphanTaskIds,
    blockingTaskIds,
    canCancel: blockingTaskIds.length === 0,
  };
}
