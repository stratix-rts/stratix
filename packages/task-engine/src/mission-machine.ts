import {
  MISSION_REPORT_MISSING_FAILURE_CODE,
  UNTRACKED_NOT_COMMITTED_FAILURE_CODE,
  VERIFICATION_ENVIRONMENT_UNAVAILABLE_FAILURE_CODE,
} from './delivery-gates';
import { filterInstanceScope, scopeOf } from './entity-scope';
import {
  missionDeferralDecision,
  OUTPUT_BUDGET_EXCEEDED_FAILURE_CODE,
  TIMEOUT_FAILURE_CODE,
  type MissionDeferralDecisionInput,
  type MissionDeferralResultOutcome,
} from './mission-deferral';
import {
  ORPHAN_EXECUTION_FAILURE_CODE,
  SPAWN_FAILED_FAILURE_CODE,
  WORKSPACE_UNAVAILABLE_FAILURE_CODE,
  ZERO_CHANGE_FAILURE_CODE,
} from './result';
import {
  DEFAULT_MISSION_AUTOMATIC_REASSIGN_LIMIT,
  MAX_MISSION_CHECKPOINTS,
  MAX_MISSION_DEPENDENCIES,
  MAX_MISSION_LABELS,
  MAX_SELECTION_SIZE,
  type ConfirmDecision,
  type MissionBrief,
  type MissionPhase,
  type MissionPriority,
  type MissionTokenBudget,
  type MissionTokenEstimate,
  type MissionView,
  type ProjectInstanceId,
} from './types';

export type MissionErrorCode = 'illegal-transition';

export interface MissionTransition {
  readonly next: MissionView;
  readonly changed: boolean;
  readonly error?: MissionErrorCode;
}

export type MissionAction =
  | { type: 'assign'; unitIds: readonly string[] }
  | { type: 'decide'; decision: ConfirmDecision }
  | { type: 'retry-automatic'; limit: number }
  | { type: 'retry-limit'; limit: number }
  | { type: 'release-manual-review' }
  | { type: 'start' }
  /**
   * `settle` —— running → awaiting_review（@since task_1797009318241_10）。
   * why 单独一个动作：任务完成回报**不等于**关单 —— 父会话还要复核（合并 / 发版验证）。
   * 真机证据（**旧口径下的观测**）：2026-12-07 观测到「角色任务 completed 的同一拍编组任务就 done」，
   * 复核与发版都发生在 done 之后 ⇒ 板上 done 不代表已落地 ⇒ 拆成 settle / complete 两拍。
   */
  | { type: 'settle' }
  /**
   * `reopen` —— awaiting_review → running（@since task_1797009318241_10）。
   * why：返修回路。同一条编组任务继续派返修任务时拉回 running，**不取消不重建**
   * （取消会留墓碑、重建会断掉检查点与子任务链）。
   */
  | { type: 'reopen' }
  /** `revive` —— cancelled → pending（受控复活；done 仍不可逆）。 */
  | { type: 'revive' }
  /**
   * `settle-channel-reassign` —— running / awaiting_review → awaiting_review
   * （@since task_1797464840163_27）。
   *
   * why 是机内动作而不是上层补丁：通道病改道要动 `automaticReassignCount` 并在达限那拍
   * 落 `manualReviewReason`（转人工），这两笔账都归相位机管（与 retry-automatic / retry-limit
   * 同一份账本）；上层（manager.settleMissionForChannelFailure）只管留痕与通知，不自己改字段。
   *
   * why 目标相位是 awaiting_review 而不是 running：通道病（执行体判死零产出）后**没有新任务
   * 在手**，不能假装「已在制」；下一轮派单时 core/runtime 的既有 reopen 路径会把编组拉回
   * running（不走本动作、不动计数）—— 回 running 那一拍是派单语义，不是结算语义。
   *
   * why 允许从 awaiting_review 发起：同一拍内同编组下另一任务先落了待复核时，编组已在
   * awaiting_review —— 此时追加一次改道记账仍合法（仍是「待复核」这一个相位，不倒退）；
   * 但 `manualReviewReason` 已在位（已达限待人工）⇒ 拒绝，改道账不许盖过转人工的章。
   */
  | { type: 'settle-channel-reassign'; limit: number }
  | { type: 'complete' }
  | { type: 'cancel' }
  /**
   * `defer` —— running → pending（@since mission_1797729295653_32）。
   *
   * why：运营死因（车道拉起失败 / 输出预算耗尽 / 墙钟截断）不该把整条编组烧成墓碑 ——
   *   编组**退回 `pending`**（待确认），保留 brief / units / labels，
   *   父会话可再次 `stratix_mission_confirm` 重派（同一份需求、同一批人）。
   *
   * why 不是新相位：`pending` 是既有相位词（`MISSION_PHASES`），语义现成 —— 待确认、
   *   可再次 confirm；造一个 `deferred` 相位会让相位词表多一格、读回面多一态。
   *
   * why 只认 `running`：改道的前提是「这条编组已经开跑、且这一单死因不是它做砸了」；
   *   其它相位的改道要么无意义（`done` / `cancelled` 是终态），要么该走别的路
   *   （`confirmed` 还没派活；`awaiting_review` 是待复核，父会话正在看它）。
   *
   * 判据（哪些失败分类码算「运营死因」）不在本动作里 —— 在
   *   `mission-deferral.ts` 的 `missionDeferralDecision`（单一真相源）；本动作只管相位合法性。
   */
  | { type: 'defer' }
  /**
   * `withdraw-confirm` —— confirmed → pending（@since mission_1797317009199_101）。
   * why 是受控回退而不是新相位：confirmed 与 pending 都是**既有**相位词，本动作
   *   不往词表里加任何字 —— 只是把「已确认、还没开工」的决定收回去。
   * why confirmed 才收得回（@since task_1797796910300_1 收窄为「confirmed **或**
   *   running 且零挂载」）：「名下有没有未结算的挂载任务」属于任务账，相位机不知道
   *   tasks —— 这道守门由 core/mission/manager.ts（findUnsettledMissionTasks）喂事实
   *   （mountedTaskCount），裁决表单一出处 = missionWithdrawDecision。
   * why 不与 cancel 混：cancel 是叫停（→ cancelled 留墓碑，不可逆），本动作在
   *   confirmed / running 上是**可逆**回退（回 pending 可再次 confirm，不产生终态历史）。
   *
   * pending 分支（@since task_1798201273578_35）：**建单后未派工**的编组单也能撤 ——
   *   pending + 零挂载 ⇒ 撤单留墓碑（pending → cancelled，既有终态词，词表不加字）。
   *   why pending 也要能撤：pending 相位上「父会话代跑」的纯报告类单没有任何挂载凭据
   *   （口径 B：pending 的编组任务不可被挂 mission_id 角色 ⇒ 零挂载 = 从未派工），
   *   而 complete 只认 awaiting_review ⇒ 这条单既关不掉、也撤不回，是**死路**；旧口径
   *   逼父会话「confirm 占 WIP 再 withdraw」两步绕（两步回原地，等于没走）。
   *   why 落 cancelled 而非 pending：pending 上没有「决定」可收（确认都没发生过）⇒
   *   撤回它 = 撤单本身；相位不动（pending → pending）等于什么都没发生（complete 仍拒、
   *   工具仍拒）⇒ 死路照旧。cancelled 是既有终态词（墓碑：这条单建了但从未派工、被撤了）。
   *   why 不动 confirmed / running / awaiting_review 的既有语义：两处落点各自既有，
   *   本分支只给「pending 且零挂载」多开一个口。
   */
  | { type: 'withdraw-confirm'; /** 名下未结算挂载任务数（running / pending 相位要事实才裁决；缺省 0 —— confirmed 用例零改动）。 */
      mountedTaskCount?: number }
  /**
   * `harvest-complete` —— pending → done（@since task_1797829722931_18 收割收尾）。
   * why 是终态而不是新相位：done 与 cancelled 都是**既有**终态词，本动作不往词表里加任何字
   *   —— 只是把「名下任务全部收尾、交付事实已并回基线血统」的编组任务直接关单。
   * why 只开 pending 这一条边（形状对齐 withdraw 的单源判据）：running 背后可能有活儿在跑，
   *   收割叫停工作属于 cancel 的领地（判不了照旧 cancel）；awaiting_review / 终态各有各的
   *   收口（complete / 已关）。判据单源 = missionHarvestDecision —— 相位机不知道 tasks / git，
   *   交付证据与血统探针由 core/mission/manager.ts 喂事实（mergedDeliveryCount = 已并回
   *   基线血统的交付 commit 数）。
   */
  | { type: 'harvest-complete'; /** 已并回基线血统的交付 commit 数（count > 0 才算有收割事实；缺省 0 = 没喂事实，fail-closed）。 */
      mergedDeliveryCount?: number }
  /**
   * `suspend` —— 编组**可逆挂起**（§6 连坐表口径），confirmed / running / awaiting_review → halted
   * （@since task_1798476695694_22，S3 T4 · §6 组 5）。
   *
   * why 是新动作而不是复用 cancel：既有 `stratix_mission_halt` 的语义是「非终态 → cancelled
   *   留终态墓碑」（不可逆），动作词也是 `cancel` —— 逐字不动（旧回执形状 = 提示词缓存的一部分）。
   *   挂起是另一件事：**可逆**（halted 非终态，resume 回原相位），所以另开动作、落新相位词
   *   `halted`，两件事在相位机上分得开（isTerminalPhase 不认 halted ⇒ 检查点照常可追加）。
   *
   * why 不开 draft / pending 这两条边：没开工的单没有「现场」可保（§6 连坐表 halt 行冻结的
   *   是「在跑 task」）；想撤掉它们走既有 cancel / remove 出口。
   *
   * `haltPolicy` 给了就原样带上（§2.2 halt{maxWaitSec?,onTimeout?}）；形状校验（maxWaitSec
   *   正整数 / onTimeout ∈ 词表）在工具入参层，相位机只认「给了就带、没给不带」。
   */
  | { type: 'suspend'; at: number; reason?: string; haltPolicy?: MissionView['haltPolicy'] }
  /**
   * `resume` —— halted → haltedFrom 记下的原相位（halt 配对动作）。halted 之外的相位一律拒
   *   （非法迁移）—— resume 只认自己配对的挂起相位，与 reopen 只认 awaiting_review 同款窄边。
   */
  | { type: 'resume'; at: number };

/** 终态只有 done / cancelled —— `awaiting_review` 是**在办**相位（等父会话复核，不是 worker 的活在制）。 */
const TERMINAL_PHASES: readonly MissionPhase[] = ['done', 'cancelled'];
/** halt 的合法源相位（可逆挂起只认这三格：draft/pending 没有「现场」可保，终态不可动）。 */
const SUSPENDABLE_PHASES: readonly MissionPhase[] = ['confirmed', 'running', 'awaiting_review'];
const COMPLETED_STATUSES: readonly string[] = ['completed', 'success', 'finalized', 'done'];

export function isTerminalPhase(phase: MissionPhase): boolean {
  return TERMINAL_PHASES.includes(phase);
}

export function isDependencyStatusSatisfied(status: string): boolean {
  return COMPLETED_STATUSES.includes(status) || status === 'cancelled';
}

export function canRemoveMission(mission: MissionView): boolean {
  return mission.phase === 'draft' || mission.phase === 'pending';
}

export function isActivePhase(phase: MissionPhase): boolean {
  return !isTerminalPhase(phase);
}

/** withdraw-confirm 的裁决取值：`yes` 放行回 pending；`no` 非法迁移（illegal-transition）。 */
export type MissionWithdrawDecision = 'yes' | 'no';

/**
 * withdraw-confirm 的裁决表（@since task_1797796910300_1，任务 mission_1797749888134_19）。
 *
 * 缺口：confirm 是 decide+start 合并迁移 —— start 被车道熔断拒后 decide 已生效，编组任务
 *   停在 running 且名下零挂载；旧口径「撤回只认 confirmed」让这单既派不出（名下零挂载，
 *   没有可重派的对象）又撤不回（相位不对），白占在制名额。裁决表收窄为：
 *
 * - `confirmed` → `yes`（既有口径，与挂载无关 —— manager 的挂载守门另行拦截）；
 * - `pending` 且 `mountedTaskCount === 0` → `yes`（@since task_1798201273578_35：建单后
 *   未派工 —— 口径 B 下 pending 的编组任务不可被挂 mission_id 角色 ⇒ 零挂载 = 从未派工；
 *   这类单 complete 只认 awaiting_review ⇒ 撤不回就是死路，撤单是它唯一的出口）；
 * - `running` 且 `mountedTaskCount === 0` → `yes`（既有口径：派单从未落地：没有活儿在跑，
 *   回退不叫停任何工作 —— 与 defer 的 running→pending 同一条既有回退边）；
 * - `running` 且有挂载 → `no`（已开工的活儿不跟着回退，归 halt / 孤儿级联收尾的领地）；
 * - `pending` 且有挂载 → `no`（@since task_1798201273578_35：与 running 同一条纪律 ——
 *   名下有活儿就不许撤，挂载守门在 manager（拒绝码 withdraw-mount-not-settled））；
 * - 其余相位 → `no`（draft 没确认过可撤；awaiting_review / 终态各有各的收口）。
 *
 * why 判据进相位机而事实由 manager 喂：相位机不知道 tasks，但**迁移规则**（running 什么时候
 *   可回退）必须单一出处 —— manager 只喂数字不另写规则，工具层一条命令不改。
 * why 缺事实按 `no`：running / pending 上「没喂 mountedTaskCount」按账未结算处理 ——
 *   宁拒不放（fail-closed），与「受控放行必须有意喂事实」同一纪律；confirmed 不看事实，
 *   既有调用点零改动。
 */
export function missionWithdrawDecision(input: {
  readonly phase: MissionPhase;
  readonly mountedTaskCount?: number;
}): MissionWithdrawDecision {
  if (input.phase === 'confirmed') return 'yes';
  if (input.phase === 'pending') return (input.mountedTaskCount ?? -1) === 0 ? 'yes' : 'no';
  if (input.phase === 'running') return (input.mountedTaskCount ?? -1) === 0 ? 'yes' : 'no';
  return 'no';
}

/** withdraw-confirm 的**落点**相位（@since task_1798373071742_3）。 */
export type MissionWithdrawLanding = 'pending' | 'cancelled';

/**
 * withdraw-confirm 的**落点**（@since task_1798373071742_3 · mission_1798359647229_41）——
 * 判据（放不放行）与落点（落到哪）合成**一份**口径，调用方不许各抄一半。
 *
 * why 要落点单源（真机实证 mission_1798359647229_41）：派单失败回退把编组任务退到 `pending`
 *   之后，账上最后一条检查点写着「→ pending」，相位却读出 `cancelled`（终态）——
 *   **相位与账本打架**：回退写相位的路径与检查点记录不一致。根因是「撤单」语义与
 *   「撤回确认」语义共用同一条 `withdraw-confirm` 边：
 *     · `confirmed` / `running` 起点 ⇒ 撤回确认 ⇒ 落 `pending`（可逆，可再次 confirm）；
 *     · `pending` 起点 ⇒ 撤单（建了但从未派工）⇒ 落既有终态 `cancelled` 留墓碑。
 *   两义同一条命令 ⇒ **落点必须由相位机一处说了算**：谁在 pending 上落 cancelled，
 *   谁就得在账上留一笔说清「这是撤单，不是回退」—— 落点与留痕都从这里派生，
 *   core / 工具层不再各写一份「pending 起点落什么」的规则。
 *
 * 落点与判据同源（同一份 mountedTaskCount 事实喂两处）：`missionWithdrawDecision` 说
 *   「放不放行」，本函数说「放行后落到哪」—— 两者都由 `missionWithdrawDecision` 派生，
 *   不可能各说各话（判据 yes 但落点为空 = 不可能）。
 */
export function missionWithdrawLanding(input: {
  readonly phase: MissionPhase;
  readonly mountedTaskCount?: number;
}): MissionWithdrawLanding | null {
  if (missionWithdrawDecision(input) !== 'yes') return null;
  // pending 起点 = 撤单（@since task_1798201273578_35：建单后未派工 ⇒ 撤掉它就是撤单本身，
  //   落既有终态 cancelled 留墓碑，相位词表不加字）；confirmed / running 起点 = 撤回确认
  //   （可逆回退 ⇒ 回 pending 可再次 confirm，不产生终态历史）。
  return input.phase === 'pending' ? 'cancelled' : 'pending';
}

/** 进待复核的任务凭据裁决取值：`yes` 有任务凭据；`no` 没有（调用方须把这份事实写进履历）。 */
export type MissionSettleDecision = 'yes' | 'no';

/**
 * 进待复核的**任务凭据裁决**（@since mission_1798134155778_25）—— 判据单源。
 *
 * 缺口（真机双例：mission_1798065268677_3 / mission_1798087854245_4）：编组任务落
 *   `awaiting_review` 时**名下没有任何任务凭据**（零挂载任务记录、履历上零检查点）——
 *   板上看不出它凭什么进待复核；而 `decide`（confirm）只认 pending ⇒ 父会话没法走
 *   「重新确认 → 重新派单」的正常回路，只能走「父会话外部落账 → 显式关单」的兜底。
 *
 * 裁决表（形状对齐 missionWithdrawDecision / missionHarvestDecision）：
 *
 * - 名下**有挂载任务记录**（> 0，任何状态都算 —— 终态任务也是这次回报的凭据）→ `yes`：
 *   角色任务完成 / 失败回报落待复核的常规路径逐字不变；
 * - 带**聚合放行证据**（`aggregateSettled`）→ `yes`：decompose 拆出的父单名下**本来就没有
 *   角色任务**（那是它的形态，不是缺口），它的凭据是**子单已全部结算**
 *   （core 的聚合验收门判 allowed）；
 * - 其余（零挂载且无聚合证据）→ `no`：**没有任务凭据** —— 「这条编组任务凭什么在待复核」
 *   无从自证 ⇒ 调用方必须**把这份事实写进编组履历**（检查点），不许静默躺在待复核里。
 *
 * why 判据进 task-engine 而事实由 core 喂：相位机不知道 tasks，但「进待复核要有任务凭据」
 *   这条**规则**必须单一出处 —— core 只喂数字不另写口径（形状与 `withdraw-confirm` 的
 *   mountedTaskCount 逐字同型）。
 *
 * why 不在相位机里收紧放行口径：`settle` 的放行口径（running → awaiting_review 只认相位）
 *   被既有相位机测试与既有编组生命周期契约钉住 —— 收紧即打死「零挂载 running 编组可落待复核」
 *   这条既有语义（返修回路 / 收尾回路都踩它）。本单改的是**语义**（进待复核必带凭据留痕），
 *   不是放行口径；口径是否要收紧留给「既有语义改动」单独立项（须连带改既有夹具）。
 */
export function missionSettleDecision(input: {
  /** 当前相位；只认 running（settle 的唯一出发相位）。 */
  readonly phase: MissionPhase;
  /** 名下挂载任务记录数（> 0 = 有任务凭据）；缺省 = 没喂事实 = 无凭据。 */
  readonly mountedTaskCount?: number;
  /** 聚合放行证据（decompose 父单：子单已全部结算）；缺省 false = 没有这份凭据。 */
  readonly aggregateSettled?: boolean;
}): MissionSettleDecision {
  if (input.phase !== 'running') return 'no';
  if ((input.mountedTaskCount ?? 0) > 0) return 'yes';
  if (input.aggregateSettled === true) return 'yes';
  return 'no';
}

/**
 * 进待复核的**凭据留痕文案**（@since mission_1798134155778_25）—— 与 {@link missionSettleDecision}
 * 同一份判据的同款文案源（放在一处，免得同一件事两种说法）。
 *
 * @param input.mountedTaskIds 名下挂载任务记录 id（**凭据本体** —— 进待复核后任务记录可能被
 *   清理，履历上这一行就是它留下的凭据）。
 * @param input.aggregateSettled 聚合放行证据（decompose 父单：子单已全部结算）。
 */
export function missionSettleEvidenceNote(input: {
  /** 凭据裁决（同一份判据，见 {@link missionSettleDecision}）。 */
  readonly decision: MissionSettleDecision;
  /** 名下挂载任务记录 id（凭据本体）。 */
  readonly mountedTaskIds: readonly string[];
}): string {
  if (input.decision === 'yes' && input.mountedTaskIds.length > 0) {
    return `落待复核（awaiting_review）：任务凭据 = 名下挂载任务记录 ${input.mountedTaskIds.join('、')}` +
      '（凭据随本条留痕存档；任务记录事后被清理也不影响本单可自证）';
  }
  if (input.decision === 'yes') {
    return '落待复核（awaiting_review）：聚合放行 —— 本单由 decompose 拆出、名下没有角色任务，' +
      '凭据 = 子单已全部结算（聚合验收门全绿，无挡门子单）；待父会话复核后显式关单';
  }
  return '落待复核（awaiting_review）：**零挂载** —— 名下没有挂载任务记录，本单无任务凭据' +
    '（父会话须自行确认这次收尾的依据；如需重派请走「撤回确认（→ pending）→ 重新确认」）';
}

/** harvest-complete 的裁决取值：`yes` 放行关单（pending → done）；`no` 非法迁移（illegal-transition）。 */
export type MissionHarvestDecision = 'yes' | 'no';

/**
 * harvest-complete 的裁决表（@since task_1797829722931_18 收割收尾，形状对齐 missionWithdrawDecision）。
 *
 * - `pending` 且 `mergedDeliveryCount > 0` → `yes`：名下任务已全部收尾、交付已并回基线血统，
 *   编组任务可以不经过 awaiting_review 直接关单 —— 交付事实强于归因不足的疑点；
 * - 其余（含 pending 但没喂事实 / count = 0）→ `no`：相位不对交给 manager 的动作判据挡，
 *   相位对但没喂事实按「没证据」处理 —— 宁关不了不空关（fail-closed），与 withdraw
 *   「受控放行必须有意喂事实」同一纪律。
 *
 * why 判据进相位机而事实由 manager 喂：相位机不知道 tasks / git，但**迁移规则**（收割
 *   什么时候可关单）必须单一出处 —— manager 只喂数字不另写规则。
 */
export function missionHarvestDecision(input: {
  readonly phase: MissionPhase;
  readonly mergedDeliveryCount?: number;
}): MissionHarvestDecision {
  if (input.phase === 'pending' && (input.mergedDeliveryCount ?? 0) > 0) return 'yes';
  return 'no';
}

export function normalizeUnitIds(unitIds: readonly string[]): string[] {
  return Array.from(new Set(unitIds.filter((id) => id.length > 0))).slice(0, MAX_SELECTION_SIZE);
}

function sameMembers(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(b);
  return a.every((id) => set.has(id));
}

function reject(current: MissionView): MissionTransition {
  return { next: current, changed: false, error: 'illegal-transition' };
}

function move(
  current: MissionView,
  phase: MissionPhase,
  patch: Partial<MissionView> = {},
): MissionTransition {
  return { next: { ...current, ...patch, phase }, changed: true };
}

export const MISSION_BRIEF_FIELDS = ['requirements', 'acceptance', 'deliverables', 'constraints'] as const;

/**
 * 任务失败 → 编组任务的**处置**（@since task_1797096446632_29）。
 *
 * - `abort` —— **既有口径**（逐字不变）：任务 failed ⇒ 编组任务 cancelled（中止语义）。
 *   判据 = 失败分类码不在 hold 名单里；worker 干砸了（含交付门不过、CLI 报错、超时…）都走这条。
 * - `hold` —— **可重派失败**：任务如实落 failed，但**不**把编组任务打成 cancelled ——
 *   编组任务留在原相位（可重派 / 等上层重试）。工作区建不出来不是 worker 干砸了；
 *   零改动交付则没有可复核的交付物，两者都不能推动编组收尾。连带 cancel 还会把同编组下**已完成待复核**的
 *   任务一并打死（真机事故 2026-12-12 22:5x：任务因 `git worktree add -b` 失败即落 failed，
 *   编组任务 mission_1797084794236_11 被连带打成 cancelled，而它下面的 R5 任务已完成待复核）。
 *
 * @since mission_1797729295653_32 **运营死因**（车道拉起失败 / 输出预算耗尽 / 墙钟截断）
 *   **不进本函数**：那三类归因在环境与预算，不在「这单做砸了」⇒ 由上层的**改道**判据
 *   先拦下（`mission-deferral.ts` 的 `isOperationalFailureCode` + `missionDeferralDecision`），
 *   编组回 `pending`（可再次 confirm 重派）。本函数的**取值逐字不变** ——
 *   它答的是「**编组回报面**（gateway 那条路）怎么处置这次失败」，是改道判据之外的兜底口径：
 *   认不认识运营死因的宿主，行为与此前一字不差（缺省 = 老规矩）。
 * - `awaiting_review` —— **崩溃改判**（@since task_1797268131392_88）：仅在执行环已核对
 *   「CLI/transport 崩溃类 + 验尸真门禁绿 + 交付非空」并写下受信标注 `cli_crash_but_gates_green`
 *   时命中。任务**仍**如实落 failed（failed 取值不动），编组改落既有 `awaiting_review` 相位
 *   等父会话复核裁决 —— 不由系统替父会话拍板中止，也不新增相位。
 * - `reassign` —— **通道病档**（@since task_1797464840163_27）：失败分类码是
 *   `idle_timeout`（执行体判死零产出：空闲看门狗到点，执行体半路彻底哑了）⇒ 那不是
 *   「这单做砸了」，是**通道**死了。与崩溃改判的差别：崩溃改判**不计数**（交付是真的，
 *   等复核就行），通道病档**计数**（同一通道连死三次就该人来看了）。崩溃改判优先：标注在位
 *   且码属崩溃类时仍判 `awaiting_review`；`idle_timeout` 不在崩溃类枚举里，两者天然不重叠。
 *
 *   @since task_1798308183915_58（mission_32）**相位落点改了**：这一档此前落 `awaiting_review`
 *   （通道病自动改道 + 计数 / 达限转人工）⇒ 父会话收不了场，只能手工 `stratix_mission_cancel`
 *   （真机实证 mission_11 / task_1798294802113_16：idle_timeout failed 落地后编组落
 *   `awaiting_review`，父会话 23:11 手工 cancel 收场）。新口径「角色任务 failed ⇒ 编组任务
 *   cancelled」（返修纪律依赖它）⇒ 通道病档也**连坐中止**。
 *   本函数仍只答「这次失败是什么性质」（分类码维，单一出处）；**相位怎么落**由 app 侧的
 *   终态接线定（`src/app/services/task-service.ts` 的编组处置分流：新接线把这一档直接
 *   落 `cancelled`，写面走编组域窄口 `cancelMission` ⇒ 取消审计链正文仍取本包的
 *   `missionCancelAuditNote` 一份）。本包的 `settle-channel-reassign` 机内动作与
 *   `automaticReassignCount` 账本**保留不动**（改道扫描面仍读它），只是任务终态那一拍
 *   不再走它 —— 口径变更只落终态接线这一处。
 *
 * why 分类码由 result.ts 的前缀表给出（人话前缀 → 机器码）：本函数**只读分类码**，
 * 不自己认人话、不自己判前缀 —— 判据只有一份（`taskFailureCode`）。
 *
 * why 相位词表不变：`hold` 不是新相位 —— 编组任务**不动**（留在原相位），只是**不**触发
 * 那条 failed → cancelled 的转移。`awaiting_review` 也不是新相位 —— 它是编组相位机**既有**的
 * 相位（正常完成回报也落它）。检查点 / 审计由上层写（写明「基础设施相位失败，不连带 cancel」）。
 */
export type MissionTaskFailureDisposition = 'abort' | 'hold' | 'awaiting_review' | 'reassign';

/**
 * 触发 `hold` 的失败分类码名单。
 *
 * why 是名单不是单条 if：可重派失败不止工作区基础设施故障，挂单零改动也没有交付物可复核；
 * 名单是它们的唯一登记处 —— 判据仍然只有 `taskFailureCode` 一份。
 *
 */
const HOLD_ON_TASK_FAILURE_CODES: ReadonlySet<string> = new Set([
  WORKSPACE_UNAVAILABLE_FAILURE_CODE,
  // 挂单任务没有交付物：任务 failed，但编组留在原相位等重派，不得收尾。
  ZERO_CHANGE_FAILURE_CODE,
  // CLI 压根没起来（@since task_1797691693486_44）：binary 缺失 / 无权限 / 车道环境起不来 /
  //   native-preflight 在拉起前拦下 ⇒ worker 一步没跑 ⇒ 归因是**车道**不是这单做砸了
  //   ⇒ 编组任务不连带 cancel（留在原相位，可对同一编组任务重派）。
  //   真机实证：R2 task_1797679298001_10（native-preflight 拉起前拦下 better-sqlite3 ABI 失配，
  //   死亡来源链 cat=spawn_failed）连坐烧掉一条编组任务；R1 task_1797679168747_7（同一 ABI 失配，
  //   探针落地前 CLI 起来才崩 ⇒ 分类码是 nonzero_exit）也连坐烧掉一条 —— 探针把这形状前移到
  //   spawn_failed 之后，本条判据才接得住它。
  SPAWN_FAILED_FAILURE_CODE,
  // 执行体没了（@since task_1797792082052_2）：worker 进程死亡后任务由对账 / 受控取消落 failed
  //   ⇒ 归因是**执行体**（活儿干到一半，执行的那一方没了），不是这单做砸了 ⇒ 编组任务
  //   不连带 cancel（留在原相位，可对同一编组任务重派）。
  //   真机实证：task_1797783332028_44（minimax CLI 僵死 4h+）—— 执行体没了的挂载任务
  //   若按默认档连坐 abort，会把整条编组任务一起烧掉（与 spawn_failed 同一类事故形状）。
  ORPHAN_EXECUTION_FAILURE_CODE,
  // 验收环境不可用（@since task_1798239073346_14 · 单 A · mission_1798238390079_5）：
  //   G2 交付门禁跑验收命令的**现场没备齐**（world 路径探不到 + dev 回退物化补不上）
  //   ⇒ 门禁落**判不了**分类码 `verification_environment_unavailable`（**不**落 verification_failed
  //   —— 环境缺口不是 worker 的错，落红就是误杀健康交付）⇒ 归因在**车道/环境**，
  //   不在「这单做砸了」⇒ 编组任务**不连带 cancel**（留在原相位，可对同一编组任务重派）。
  //   真机证据（S3 · docs/designs/known-red-baseline.md §2.2）：任务 worktree 天生没有
  //   dev 回退物化的 World 面（`src/{world,hud}` 已物理出树，物化只挂 npm pre-hook）
  //   ⇒ 裸 `npx jest tests/asset-pipeline` 三套件 11 例红（TS2307 ×3 / vite Could not resolve），
  //   红因与 worker 改动集**零交集** ⇒ 这就是「环境缺料」的形状，不是「做砸了」。
  VERIFICATION_ENVIRONMENT_UNAVAILABLE_FAILURE_CODE,
  // 编组战报缺失（@since task_1798366969699_57 · 交付门禁治本）：编组合同 deliverables
  //   声明了战报（reports/weak-model/task_<本任务id>.md 形态，占位或实例化都算）而 G2
  //   审计改动清单里没有它 ⇒ 任务 failed 不落 complete。why 归 hold：战报缺失**≠ 这单
  //   做砸了** —— 活儿可能干完了，只是没把战报写出来（真机三案：写在声明路径之外 /
  //   根本没写 / 写了但没进交付改动）⇒ 补交战报后即可重派，与 zero_change 同档语义
  //   （都是「没有可复核的东西，补上再派」）⇒ 编组任务不连带 cancel（留在原相位，可重派）。
  MISSION_REPORT_MISSING_FAILURE_CODE,
]);

/**
 * 通道病（执行体判死零产出）的失败分类码（@since task_1797464840163_27）。
 *
 * why 常量落在本文件而不是 result.ts：`packages/task-engine/src/result.ts` 是禁改区
 * （本单红线，一个字都不能动），而判据常量要能被守卫测试与三处接线共用 ——
 * 就地新造一份具名常量（值与 result.ts 前缀表里「空闲超时：」对应的机器码逐字一致），
 * 并附本注释说明来历。`taskFailureCode` 的前缀判据仍只有 result.ts 一份，本常量不重复判前缀。
 */
export const IDLE_TIMEOUT_FAILURE_CODE = 'idle_timeout' as const;
/**
 * 崩溃类失败的**受信改判标注**（@since task_1797268131392_88）。
 *
 * what 这个标注是什么：CLI/transport 崩溃 ⇒ 任务如实落 failed，但**交付门禁全绿且交付非空**
 *   —— 也就是「崩溃发生在收尾环节，货是真的」。这种失败不该由系统替父会话拍板中止编组，
 *   标注一记，编组改落 awaiting_review，等父会话复核裁决。
 *
 * why 标注走**任务记录**而不是派给上层：判据（崩溃分类 + 绿验尸 + 非空交付）在结算那一刻
 *   才齐备，结算发生在执行环内部；上层只拿结论，不自己重算。
 */
export const CLI_CRASH_BUT_GATES_GREEN = 'cli_crash_but_gates_green' as const;
export type CliCrashButGatesGreen = typeof CLI_CRASH_BUT_GATES_GREEN;

/**
 * **CLI/transport 崩溃类**失败分类码枚举（@since task_1797268131392_88）。
 *
 * 逐个列明依据（合同要求「枚举逐个列明写依据」）：
 *
 * - `nonzero_exit` —— CLI 进程**异常退出**（人话前缀「CLI 异常退出：」）。依据：进程非零退出是
 *   进程层事件，**不是**交付门禁的结论；崩溃可能发生在 worker 提交与现场保存**之后**，
 *   所以「崩了」与「门禁红」是两件独立的事，必须分别取证。
 * - `cli_error` —— transport / 适配器**报错**（人话前缀「CLI 报错：」）。依据：同上 —— 适配器
 *   侧异常与交付门禁无因果关系；同样可能在交付完成后才发生。
 *
 * 两者共有的入选理由：**它们正是既有 postMortem 触发面**（只有这两类失败才会跑验尸），
 * 所以「崩溃类」与「可验尸」是同一集合 —— 枚举不必另造判据。
 *
 * **门禁语义类 failureCode 一律不进枚举**（合同硬要求）：
 * `verification_failed` / `write_scope_violation` / `delivery_evidence_incomplete` /
 * `node_modules_real_directory` 是**门禁红**，本身就是「不通过」的结论，再让「崩溃改判」
 * 去覆盖它们等于绕过门禁；`zero_change` 是「没有交付物」；`spawn_failed` 是 CLI **没起来**
 * （无进程可崩，且现场多半还没成形 —— @since task_1797691693486_44 起它归**基础设施相位**
 * ⇒ 走 hold 档，编组任务不连带 cancel）；`timeout` / `idle_timeout` / `output_budget_exceeded`
 * 是预算与时序语义，不是进程崩溃；`aborted` / `restart_interrupted` 是**人为/编排**中断；
 * `rate_limited` 是上游限流；`workspace_unavailable` 是基础设施相位。
 * 上述一律走既有处置，不进崩溃改判。
 */
export const CLI_CRASH_FAILURE_CODES: ReadonlySet<string> = new Set([
  'nonzero_exit',
  'cli_error',
]);

/**
 * **门禁语义类**失败分类码（@since task_1797268131392_88）—— 崩溃改判**禁止**触碰的那一组。
 *
 * why 单列一份而不是只写在注释里：合同要求「门禁语义类 failureCode 一律不进枚举」，
 * 而「一律不进」得**可验证** —— 单列成具名集合后，守卫测试能直接断言两组**互斥**，
 * 将来有人往崩溃枚举里加码时，这条互斥断言会先红。
 */
export const GATE_SEMANTIC_FAILURE_CODES: ReadonlySet<string> = new Set([
  'verification_failed',
  'write_scope_violation',
  'delivery_evidence_incomplete',
  'node_modules_real_directory',
  // 「交付存在未提交实现」（@since task_1798636931699_8 · 事故 task_1798591671078_5）：
  //   交付工作区里还有**没进任何提交**的合同内文件 ⇒ 门禁判「货没进交付」。
  //   它是**门禁红**（不通过）的结论，不是进程崩溃 ⇒ 崩溃改判不许覆盖它
  //   （覆盖即绕过门禁 —— 与同族门禁码同一把尺）。
  UNTRACKED_NOT_COMMITTED_FAILURE_CODE,
]);

/**
 * 崩溃改判的**验尸证据**形状（@since task_1797268131392_88）。
 *
 * why 收窄成这三个字段：判据只需要「验尸结论 + 门禁码 + 改动清单」，
 * 不需要 worker 自述、不需要读文本、更不需要第二份任务状态。
 */
export interface CliCrashPostMortemEvidence {
  /** 验尸门禁结论：`passed` 才是「真门禁绿」。 */
  readonly status: 'passed' | 'failed';
  /** 门禁失败码；真门禁绿时恒为 null（防御性要求，见 `cliCrashReviewReason`）。 */
  readonly failureCode?: string | null;
  /** 改动清单（非空 ⇒ 交付非空）。 */
  readonly changes: readonly string[];
  /**
   * 豁免剔除**前**的原始改动清单（@since task_1798358468023_17）：仅在确有豁免命中时出现，
   * 老审计 / 零命中没有这个键 ⇒ 判据 ③ 退回只看 `changes`（既有口径逐字不变）。
   */
  readonly preExemptionChanges?: readonly string[];
}

/**
 * 崩溃类失败 → 受信改判标注（@since task_1797268131392_88）。
 *
 * 三条判据**同时**成立才给标注：
 *  ① failureCode 属 CLI/transport 崩溃类枚举；
 *  ② postMortem 真门禁绿（`status === 'passed'` **且** `failureCode` 为空）；
 *  ③ 交付非空（`changes.length > 0`）。
 *
 * why 要显式要求 `failureCode` 为空：`status` 与 `failureCode` 在类型上并不互相约束，
 * 真门禁绿的定义应当显式写全，不靠「审计构造时恰好一致」的下游不变量兜底。
 *
 * @since task_1798358468023_17（事故 task_1798357579116_14）：判据 ③ 的「交付非空」改看
 *   **豁免剔除前原始清单**（`preExemptionChanges`，缺省退回 `changes`）—— 与 task-service 的
 *   `deliveryZeroChange` 同一把尺：合同把唯一交付路径误登记进 sideEffectExemptPaths 时，
 *   G2 枚举点把它剔出 `changes` ⇒ 验尸门禁绿却因 `changes` 见空不给标注（同一族误杀）。
 *   写范围 / 门禁口径一字不动，只是「有没有内容」不再被豁免吞掉。
 *
 * @param failureCode 失败分类码（`taskFailureCode(...)` 的结果）。
 * @param postMortem 验尸证据；null / 缺省 ⇒ 无标注（保守：没证据不改判）。
 */
export function cliCrashReviewReason(
  failureCode: string | null,
  postMortem: CliCrashPostMortemEvidence | null,
): CliCrashButGatesGreen | null {
  if (failureCode === null) return null;
  if (!CLI_CRASH_FAILURE_CODES.has(failureCode)) return null;
  if (!postMortem || postMortem.status !== 'passed') return null;
  if (postMortem.failureCode !== null && postMortem.failureCode !== undefined) return null;
  // 判据 ③：豁免前原始清单优先（确有豁免命中时才有键），否则看剔除后清单。
  const contentChanges = postMortem.preExemptionChanges ?? postMortem.changes;
  if (contentChanges.length === 0) return null;
  return CLI_CRASH_BUT_GATES_GREEN;
}

/**
 * 编组任务对一次任务失败的处置（@since task_1797096446632_29）。
 *
 * @param failureCode 失败分类码（`taskFailureCode(...)` 的结果）；null / 未知码 ⇒ `abort`（既有口径）。
 * @param failureReviewReason 执行环核对验尸审计后给出的受信标注；缺省保持旧行为。
 */
export function missionDispositionForTaskFailure(
  failureCode: string | null,
  failureReviewReason: string | null = null,
): MissionTaskFailureDisposition {
  // 崩溃改判要**双重**确认：标注在位（执行环核过绿验尸 + 非空交付），
  //   且这里独立复核分类码仍属崩溃类 —— 标注不该单方面决定编组相位。
  if (failureReviewReason === CLI_CRASH_BUT_GATES_GREEN
    && failureCode !== null
    && CLI_CRASH_FAILURE_CODES.has(failureCode)) return 'awaiting_review';
  if (failureCode === null) return 'abort';
  // 通道病档（@since task_1797464840163_27）：`idle_timeout`（执行体判死零产出）
  //   ⇒ `reassign`（本函数只认码；**相位落点**由 app 侧终态接线定 —— @since
  //   task_1798308183915_58（mission_32）：这一档落 `cancelled`（连坐中止），不再落
  //   `awaiting_review`；改道计数与上限仍由相位机动作 settle-channel-reassign 管）。
  //   放在 null 判据之后、hold 名单之前：idle_timeout 不在 hold 名单里，先后顺序只影响可读性。
  if (failureCode === IDLE_TIMEOUT_FAILURE_CODE) return 'reassign';
  // 任务被撤单（`cancelled`，@since task_1798237110467_6 · mission_1798089710171_23）⇒ **不连坐**：
  //   父会话撤单是「这单不要了」，不是「这单做砸了」⇒ 编组保持原相位（可原地重派）。
  //   why 此前没单独判：这个码落兜底 'abort' 也**没出事** —— 只因调用面都只在 failed 回报时
  //   调它（cancelled 的任务压根不回报编组）。本单把它显式钉住：判据单源，别让下一个
  //   调用面靠「调用顺序恰好对」兜底（治理文档「取消审计链口径」表已写明 cancelled 不连坐）。
  //   既有失败码的处置一个字不动（worker 真失败仍 'abort' ⇒ 连坐 cancelled）。
  if (failureCode === 'cancelled') return 'hold';
  return HOLD_ON_TASK_FAILURE_CODES.has(failureCode) ? 'hold' : 'abort';
}

/**
 * 可重派失败（hold 档）的**留痕文案**入参（@since task_1797691693486_44）。
 *
 * why 单列一份文案源：三处消费面（service 侧 mission-report / app 侧 task-service /
 *   组合根 main-entry）都要给 hold 档写同一条留痕 —— 文案各写一份就会漂（同一个码
 *   三种说法），而「哪些码算 hold」的**判据**只有 `missionDispositionForTaskFailure` 一份。
 */
export interface MissionHoldNoteInput {
  /** 失败分类码（`taskFailureCode(...)` 的结果）。 */
  readonly code: string;
  /** 任务 id（留痕要指明是哪一单）。 */
  readonly taskId: string;
  /** 编组任务 id。 */
  readonly missionId: string;
}

/**
 * 可重派失败（hold 档）的**留痕文案**（@since task_1797691693486_44）。
 *
 * what 三档文案（判据仍是分类码，不是这里的 if）：
 *  - `zero_change`：没有交付物可复核 ⇒ 编组**不收尾**，补交非空交付物后重派；
 *  - `spawn_failed`：**车道拉起失败**（CLI 压根没起来）⇒ 编组**不连带中止**，
 *    可对**同一编组任务**重派；
 *  - 其余 hold 码（`workspace_unavailable`）：工作区没腾出来 ⇒ 同上。
 *
 * @since mission_1797729295653_32：另补两档**运营死因**文案（`timeout` 墙钟截断 /
 *   `output_budget_exceeded` 输出预算耗尽）—— 这两码的死因**不在干活之前**（工作区起来了、
 *   CLI 也起来了），兜底文案「失败发生在干活之前」对它们是**假话** ⇒ 各自给一句实话。
 *   这两码在生产路径上的留痕由改道档出（`missionDeferNote`），本函数这两档服务的是
 *   「编组回报面直接收到这类失败、只走 hold 留痕」的路径。
 *
 * why 基础设施两档都保留「基础设施相位失败」这五个字：core 的血统重评守卫
 *   （`src/core/mission/lineage.ts` 的 BLOCKING_CHECKPOINT_RULES）靠这条字样认
 *   「还没过门」⇒ 挡自动关单。换词会让 spawn_failed 的留痕绕过那道门禁（比照
 *   `workspace_unavailable` 逐字对齐 ⇒ 两档的守门行为一致）。
 */
export function missionHoldNote(input: MissionHoldNoteInput): string {
  if (input.code === ZERO_CHANGE_FAILURE_CODE) {
    return `零改动交付（${input.code}）：任务「${input.taskId}」相对基线没有非空合并 diff` +
      `—— 编组任务「${input.missionId}」**不收尾**（留在原相位；报告落在 reports/ 且至少一个非空提交后重派）`;
  }
  if (input.code === SPAWN_FAILED_FAILURE_CODE) {
    return `基础设施相位失败（${input.code}）：车道拉起失败 —— 任务「${input.taskId}」的 CLI 压根没起来` +
      `（失败发生在干活之前，worker 一步没跑）—— 编组任务「${input.missionId}」**不连带中止**` +
      `（留在原相位，可对同一编组任务重派）`;
  }
  if (input.code === WORKSPACE_UNAVAILABLE_FAILURE_CODE) {
    return `基础设施相位失败（${input.code}）：任务「${input.taskId}」的工作区未建出来（失败发生在干活之前）` +
      `—— 编组任务「${input.missionId}」**不连带中止**（留在原相位，可重派）`;
  }
  if (input.code === VERIFICATION_ENVIRONMENT_UNAVAILABLE_FAILURE_CODE) {
    // why 单独一档：兜底文案「失败发生在干活之前」对这一码是**假话** —— worker 明明干了活儿，
    //   死在**门禁的现场**上（验收环境没备齐 ⇒ 门禁判不了）⇒ 各自给一句实话。
    return `验收环境不可用（${input.code}）：任务「${input.taskId}」的交付门禁现场没备齐`
      + `（world 路径未命中 / dev 回退物化补不上 ⇒ 门禁判不了，不是这单做砸了）`
      + `—— 编组任务「${input.missionId}」**不连带中止**（留在原相位，可重派）`;
  }
  if (input.code === ORPHAN_EXECUTION_FAILURE_CODE) {
    return `基础设施相位失败（${input.code}）：任务「${input.taskId}」的 worker 执行体没了` +
      `（进程死亡 / 执行现场消失；活儿可能只干了一半）—— 编组任务「${input.missionId}」**不连带中止**` +
      `（留在原相位，可重派）`;
  }
  if (input.code === MISSION_REPORT_MISSING_FAILURE_CODE) {
    // why 单独一档且**不带**「基础设施相位失败」字样：这一档死在收尾内容上（战报没写出来），
    //   不是车道 / 工作区 / 执行体那类环境故障 —— 文案与死因必须对上（审计链不许说假话）。
    //   why 不说「补交后自动重派」之外的承诺：写战报这活儿归 worker，重派决策归父会话，
    //   留痕只写事实与补救方向。
    return `缺战报（${input.code}）：任务「${input.taskId}」的编组合同声明了战报`
      + `（reports/weak-model/task_<任务id>.md），但交付改动里没有它`
      + ` —— 编组任务「${input.missionId}」**不连带中止**（留在原相位；补交战报后可重派）`;
  }
  if (input.code === IDLE_TIMEOUT_FAILURE_CODE) {
    // why 单独一档（@since task_1798398900664_22 · 失联探测 timeout 判死纳入可重派失败名单）：
    //   兜底文案「失败发生在干活之前」对这一码是**假话** —— worker 明明干了活儿
    //   （登记处还留着非空 WIP 快照）⇒ 死因在**通道**（执行体失联被探测判死），不在工作质量。
    //   why 不带「基础设施相位失败」字样：那一档指车道 / 工作区 / 执行体没了那类基础设施故障，
    //   这一档是**通道病**（既有 `reassign` 档的同一归因），用词得跟死因对上。
    //   注：这一档只在「登记处有非空 WIP 快照」时才会走到（判据在 src 侧
    //   `failed-delivery-disposition.ts` —— 判据单源）；零 WIP 的 timeout 仍走既有通道病改道。
    return `失联探测超时（${input.code}）：任务「${input.taskId}」被失联探测判死`
      + `（执行体失联，死因在通道，不在工作质量；登记处留有非空 WIP 快照）`
      + `—— 编组任务「${input.missionId}」**不连带中止**（留在原相位，可重派）`;
  }
  // 运营死因两档（@since mission_1797729295653_32）：死因**不在干活之前** ——
  //   兜底文案「失败发生在干活之前」对它们是假话 ⇒ 各自给一句实话。
  if (input.code === TIMEOUT_FAILURE_CODE) {
    return `执行超时（${input.code}）：任务「${input.taskId}」被墙钟截断（死因在时序预算，不在工作质量）` +
      `—— 编组任务「${input.missionId}」**不连带中止**（可重派）`;
  }
  if (input.code === OUTPUT_BUDGET_EXCEEDED_FAILURE_CODE) {
    return `输出预算耗尽（${input.code}）：任务「${input.taskId}」的输出预算被打满（死因在预算配置，不在工作质量）` +
      `—— 编组任务「${input.missionId}」**不连带中止**（可重派）`;
  }
  // 兜底：名单里的码将来增加时，先按「基础设施相位失败」通用措辞留痕（不丢门禁字样）。
  return `基础设施相位失败（${input.code}）：任务「${input.taskId}」失败发生在干活之前` +
    `—— 编组任务「${input.missionId}」**不连带中止**（留在原相位，可重派）`;
}

/**
 * 运营死因改道的**编排**（纯函数，@since mission_1797729295653_32）。
 *
 * what：把「失败分类码 + 同编组下其他挂载任务的相位」变成「编组视图要不要动、往哪动」。
 *   —— 判据来自 `mission-deferral.ts`（单一真相源），相位迁移走本文件既有的 `defer` 动作。
 *
 * why 单独一个编排函数（而不是让调用方自己 if）：调用方（core 的编组写入面）需要
 *   **同一个答案**去做两件事 —— 判「该不该改道」和「写成什么相位」；
 *   分成两处判就迟早漂（判据一份、迁移一份，中间那步手写）。
 *
 * @param current 当前编组视图。
 * @param input 失败分类码 + 同编组下**其他**挂载任务的相位。
 * @returns `next` = 改道后的视图（未改道时逐字等于 `current`）；`outcome` 见
 *   {@link MissionDeferralResultOutcome}；`changed` = 相位有没有动。
 */
export function applyMissionDeferral(
  current: MissionView,
  input: MissionDeferralDecisionInput,
): {
  readonly next: MissionView;
  readonly outcome: MissionDeferralResultOutcome;
  readonly changed: boolean;
} {
  const decision = missionDeferralDecision(input);
  if (decision === 'not-operational') {
    return { next: current, outcome: 'not-operational', changed: false };
  }
  if (decision === 'kept-running') {
    return { next: current, outcome: 'kept-running', changed: false };
  }
  const step = applyMissionAction(current, { type: 'defer' });
  if (step.error || !step.changed) {
    // 相位不认这一跳（只有 running 能改道）⇒ 什么都没动，如实回「被拒」。
    return { next: current, outcome: 'rejected', changed: false };
  }
  return { next: step.next, outcome: 'deferred', changed: true };
}

/**
 * pending 编组任务的**角色任务挂载闸**（mission_1796755167290_8，治理口径 B）。
 *
 * why 挂不上去：相位机没有 pending ← 任务终态回报 的迁移边 ——
 *   未确认（pending）的编组任务被挂了带 mission_id 的角色任务后，该任务跑完 completed，
 *   回报无处可落（`settle` 只认 running）⇒ 板上永远停在 pending
 *   （真机事故 2026-12-09 02:38，专用实例 master 1363a9c3：mission_1796739446230_10 未 confirm
 *   就被挂了收尾任务 task_1796754678899_10；任务 completed 后 phase 仍 pending）。
 *   治理口径按 docs/MISSION-GOVERNANCE.md §「两条路径」判 B：口径 A 要给 `applyMissionAction`
 *   新增 pending → done / pending → awaiting_review 的迁移边（契约禁止）⇒ B（校验前移、零副作用拒收）。
 *
 * why 判 pending 而不判「非 running」：确认即开工（confirm accept ⇒ running），
 *   awaiting_review 上的挂载是**返修回路**（reopen，MCP 工具说明与治理文档都认它）——
 *   那条合法路径不能被这道闸误伤；draft 同理可挂（`stratix_mission_assign` 先给名单再挂单）。
 *   所以这道闸**只**拦 pending —— 其余相位照旧。
 *
 * 纯函数：只读相位词表，不写状态；写入面（闸门的接线）在 stratix-gateway 的 stratix_task_assign。
 */
export function missionBlocksTaskMount(phase: MissionPhase): boolean {
  return phase === 'pending';
}

/**
 * 编组任务**终态的展示名**（含时间用的口径小节名，docs/MISSION-GOVERNANCE.md 对齐）。
 *
 * why 单独一张表而不就地写字面量：终态挂载守卫的拒收文案（stratix_task_assign）
 * 与契约测试要对「终态相位怎么说」有一份共识 —— 相位词表将来若增删，
 * 文案与测试同源改一处（isTerminalPhase 同文件，真相源不分家）。
 */
const TERMINAL_PHASE_LABELS = {
  done: '已收尾（done）',
  cancelled: '已中止（cancelled）',
} as const;

/** 终态相位的展示名；非终态相位不在本函数职责内（调用方只在 isTerminalPhase 之后用）。 */
export function missionTerminalPhaseLabel(phase: MissionPhase): string {
  return TERMINAL_PHASE_LABELS[phase as 'done' | 'cancelled'] ?? phase;
}

/**
 * 编组任务**终态挂载守卫**的裁决（task_1797877176498_81，方案①）。
 *
 * 事故（task_1797861844521_48，2026-12-21）：phase=cancelled 的**终态**编组任务
 * （mission_1797861351400_68，22:37 因 t44 aborted 被连坐取消）在 22:45 仍被
 * `stratix_task_assign` 受理挂载 —— 终态没有「任务终态回报」的迁移边
 * （`settle` 只认 running；`appendMissionCheckpoint` 对终态拒写 ⇒ 回报连检查点
 * 都留不下），交付与回报**无处可落**：交付或成孤儿，收割要手工补账。
 *
 * why 方案①（拒收）而不是方案②（要求显式 reopen）：
 *  - 本守卫建立时相位机没有终态 → 非终态迁移边，方案② 当时会扩大改动面；
 *  - S3a 起仅 `revive` 给 cancelled 开了受控复活边；调用方须显式 mission.reopen，
 *    挂载守卫仍在原地拒绝，绝不靠新任务挂载偷偷复活；done 仍只能新建编组任务；
 *  - 口径 B 的先例（missionBlocksTaskMount）：校验前移、受理前零副作用拒收 ——
 *    本守卫同形状，工具侧不另写相位判定。
 *
 * 纯函数：只读相位词表，不写状态；写入面（闸门的接线）在 stratix-gateway 的 stratix_task_assign。
 */
export function missionTerminalMountRejection(phase: MissionPhase): MissionTerminalMountRejection | null {
  if (!isTerminalPhase(phase)) return null;
  return {
    code: phase === 'cancelled' ? 'mission_terminal_cancelled' : 'mission_terminal_done',
    label: missionTerminalPhaseLabel(phase),
    hint: phase === 'cancelled'
      ? '已取消编组不接受新任务挂载；先显式 stratix_mission_reopen 回 pending 再 confirm，或用 stratix_mission_create 新建后挂 mission_id 派单'
      : 'done 不可逆；要继续就新建一条编组任务（stratix_mission_create + stratix_mission_confirm）后挂 mission_id 派单',
  };
}

/** 终态挂载守卫的裁决形状：code 进 details.reason，label 进人话文案。 */
export interface MissionTerminalMountRejection {
  /** 拒收细分码：done / cancelled 各一档（派单方一眼看出「这单是怎么终的」）。 */
  readonly code: 'mission_terminal_done' | 'mission_terminal_cancelled';
  /** 终态相位的展示名（「已收尾（done）」/「已中止（cancelled）」）。 */
  readonly label: string;
  /** 给人话的下一步（与 stratix_mission_reopen 对终态的既有口径同一句）。 */
  readonly hint: string;
}

// ============================================================================
// 取消审计链（@since task_1797480260230_14）
// ============================================================================

/** 取消审计链的来源词表（与 docs/MISSION-GOVERNANCE.md「取消审计链口径」小节对齐）。 */
export type MissionCancelAuditSource = 'task-failed' | 'mission-cancel' | 'mission-halt';

/** 取消审计正文的最小输入：来源必带；原因 / 任务 id 缺省按默认标注落痕。 */
export interface MissionCancelAuditNoteInput {
  /** 取消来源：连坐自动中止 / 放弃出口 / 叫停出口。 */
  readonly source: MissionCancelAuditSource;
  /** 人类可读原因；缺省（或空白）⇒ 默认来源标注（不拒绝 —— 见治理文档口径）。 */
  readonly reason?: string;
  /** 触发取消的角色任务 id（连坐路径点名它）；无 ⇒ `-`。 */
  readonly taskId?: string;
}

/**
 * 编组任务**取消审计链**的检查点正文 —— 口径只有一份。
 *
 * why 进 task-engine：取消审计链有三个入口（failed 连坐 / stratix_mission_cancel 放弃 /
 * stratix_mission_halt 叫停），落痕正文必须逐字同构；放在相位机同一文件，
 * 让「取消怎么记账」与「取消是什么相位」共享一份真相源。调用方在**取消前**把它
 * 写进 checkpoints 账（appendMissionCheckpoint 对终态静默拒 ⇒ 次序不可颠倒）。
 *
 * 时间戳不进正文：检查点本体是 `{at, note}`，core 盖章 —— 正文再写一遍就是第二个真相源。
 * 操作者恒为 `driver`：本仓系统侧唯一操作者（与 Notice source 同口径）。
 *
 * 缺省原因口径（「补默认来源标注」）：调用方没带原因**不拒绝** —— 入口硬拒会把
 * failed 连坐这条自动中止链打死，也会堵死放弃 / 叫停出口；落默认标注留痕。
 */
export function missionCancelAuditNote(input: MissionCancelAuditNoteInput): string {
  const reason = input.reason?.trim();
  const taskId = input.taskId?.trim();
  return `取消（cancelled）：来源=${input.source}；`
    + `原因=${reason ? reason : '未提供原因（默认标注：调用方未携带）'}；`
    + `任务=${taskId ? taskId : '-'}；操作者=driver`;
}

/** 编组**挂起**（可逆 halt）审计正文的最小输入：与取消审计链同构 —— 来源必带，原因 / 任务 id 缺省落默认标注。 */
export interface MissionHaltedAuditNoteInput {
  /** 挂起来源：`mission-suspend`（父会话经 stratix_mission suspend 显式挂起）/ `session-interrupt`（会话中断连动）。 */
  readonly source: 'mission-suspend' | 'session-interrupt';
  /** 人类可读原因；缺省（或空白）⇒ 默认标注（不拒绝 —— 与取消审计链同一口径）。 */
  readonly reason?: string;
  /** 级联挂起时被 interrupt 的角色任务 id（§6 连坐表：halt → 在跑 task interrupt → held）；无 ⇒ `-`。 */
  readonly taskId?: string;
}

/**
 * 编组**挂起审计链**的检查点正文 —— 与 {@link missionCancelAuditNote} 逐字同构（词差只在
 * 「取消（cancelled）」→「叫停（halted）」，来源 / 原因 / 任务 / 操作者四段同序同标点）。
 *
 * why 与取消链分开一份：挂起是**可逆**事件（resume 回原相位），取消是终态 —— 审计链的
 *   「相位词」要如实区分（事后看履历才能分清「这单被叫停过又复活」与「这单死在了叫停上」）。
 *   同构不等于共用：共用一份正文就得拿来源词表区分可逆与不可逆，读账的人要靠备注脑补相位。
 *
 * why 进 task-engine：与取消审计正文同一理由 —— 叫停（工具）/ 会话中断（编排面级联）两个
 *   入口的落痕正文必须逐字同构，判据只有这一份。
 *
 * 时间戳不进正文（检查点本体 `{at, note}`，core 盖章）；操作者恒为 `driver` —— 与取消链同款纪律。
 */
export function missionHaltedAuditNote(input: MissionHaltedAuditNoteInput): string {
  const reason = input.reason?.trim();
  const taskId = input.taskId?.trim();
  return `叫停（halted）：来源=${input.source}；`
    + `原因=${reason ? reason : '未提供原因（默认标注：调用方未携带）'}；`
    + `任务=${taskId ? taskId : '-'}；操作者=driver`;
}

/**
 * halt 超时策略的**裁决纯函数**（§2.2 halt{maxWaitSec?,onTimeout?} 的「自动恢复」半边）：
 * 挂起时长超过 maxWaitSec ⇒ 按策略裁决；没挂策略 / 还没到点 ⇒ `wait`（继续等人）。
 *
 * why 是纯函数：裁决只有一份 —— 编排面（工具层 / 泵）都从这里拿同一个答案，不各写一份
 *   「到点没到点」的判断（两处判迟早漂）。写面仍归 resume 动作（相位机），本函数只答「该不该」。
 *
 * 缺省口径（保守）：没挂 haltPolicy = 永远 `wait` —— 治理文档没有「到点自动取消」的拍板，
 *   onTimeout:'cancel' 本批不裁决（进则如实报 unsupported，不假装自动取消过）。
 */
export function missionHaltTimeoutDecision(
  mission: Pick<MissionView, 'phase' | 'haltedAt' | 'haltPolicy'>,
  now: number,
): 'wait' | 'resume' {
  if (mission.phase !== 'halted' || mission.haltedAt === undefined || mission.haltPolicy === undefined) {
    return 'wait';
  }
  const { maxWaitSec, onTimeout } = mission.haltPolicy;
  if (onTimeout !== 'resume' || !Number.isFinite(maxWaitSec) || maxWaitSec <= 0) return 'wait';
  return now - mission.haltedAt >= maxWaitSec * 1000 ? 'resume' : 'wait';
}

/** 父会话撤单的**编组检查点正文**入参（@since task_1798237110467_6）。 */
export interface MissionParentCancelNoteInput {
  /** 被撤的任务 id（撤单链点名它）；无 ⇒ `-`。 */
  readonly taskId?: string;
  /** 人类可读原因（父会话撤单的原因）；缺省（或空白）⇒ 默认标注（不拒绝）。 */
  readonly reason?: string;
}

/**
 * 父会话撤单的**编组检查点正文** —— 「任务撤了，但编组不动」这件事要留痕。
 *
 * why 不进 `missionCancelAuditNote` 的来源词表：那个 builder 是**编组被取消**的审计链
 *   （三个既有入口 task-failed / mission-cancel / mission-halt，语义一个字不动）；
 *   父会话撤单**不取消编组**（编组保持原相位，可原地重派）⇒ 它不是取消审计链的一环，
 *   硬塞进去会把「谁取消了编组」这条账写歪。
 *
 * why 要留痕：编组不动的理由若只存在于任务自己的 output 里，编组履历上就看不出
 *   「这一单为什么没回话」—— 父会话下一步要么重派、要么放弃，都需要这条事实。
 *
 * 时间戳不进正文（检查点本体是 `{at, note}`，core 盖章）—— 与取消审计链同款纪律。
 */
export function missionParentCancelNote(input: MissionParentCancelNoteInput): string {
  const reason = input.reason?.trim();
  const taskId = input.taskId?.trim();
  return '父会话撤单（任务 cancelled）：'
    + `原因=${reason ? reason : '未提供原因（默认标注：调用方未携带）'}；`
    + `任务=${taskId ? taskId : '-'}；操作者=driver；`
    + '编组任务保持原相位（父会话撤单不连坐中止）';
}

export function normalizeBrief(brief: MissionBrief | undefined): MissionBrief | undefined {
  if (!brief) return undefined;
  const next: { -readonly [K in keyof MissionBrief]?: string } = {};
  for (const field of MISSION_BRIEF_FIELDS) {
    const raw = brief[field];
    if (raw === undefined) continue;
    const value = raw.trim();
    if (value.length > 0) next[field] = value;
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

export function normalizeDependsOn(
  dependsOn: readonly string[] | undefined,
  selfId: string,
): string[] | undefined {
  if (!dependsOn || dependsOn.length === 0) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of dependsOn) {
    if (id.length === 0 || id === selfId || seen.has(id)) continue;
    if (out.length >= MAX_MISSION_DEPENDENCIES) break;
    seen.add(id);
    out.push(id);
  }
  return out.length > 0 ? out : undefined;
}

export function createMission(input: {
  readonly id: string;
  readonly title: string;
  readonly unitIds: readonly string[];
  readonly createdAt: number;
  readonly brief?: MissionBrief;
  readonly dependsOn?: readonly string[];
  readonly priority?: MissionPriority;
  readonly labels?: readonly string[];
  readonly instanceId?: ProjectInstanceId | null;
  readonly parentId?: string | null;
  readonly tokenEstimate?: MissionTokenEstimate;
  readonly tokenBudget?: MissionTokenBudget;
}): MissionView {
  const unitIds = normalizeUnitIds(input.unitIds);
  const brief = normalizeBrief(input.brief);
  const dependsOn = normalizeDependsOn(input.dependsOn, input.id);
  const labels = normalizeLabels(input.labels);
  return {
    id: input.id,
    title: input.title,
    unitIds,
    createdAt: input.createdAt,
    phase: unitIds.length > 0 ? 'pending' : 'draft',
    ...(input.priority ? { priority: input.priority } : {}),
    ...(labels ? { labels } : {}),
    ...(brief ? { brief } : {}),
    ...(dependsOn ? { dependsOn } : {}),
    ...(input.instanceId !== undefined && input.instanceId !== null
      ? { instanceId: input.instanceId }
      : {}),
    ...(input.parentId !== undefined && input.parentId !== null
      ? { parentId: input.parentId }
      : {}),
    ...(input.tokenEstimate ? { tokenEstimate: input.tokenEstimate } : {}),
    ...(input.tokenBudget ? { tokenBudget: input.tokenBudget } : {}),
  };
}

/**
 * 任务级标签的归一（@since mission_1797126419047_14 R2）。
 *
 * why **不 trim 标签本体**：词表那一侧（core/labels 的 validateLabels）把「带空白的标签」
 *   判成**不在词表里**（形式不合法），悄悄 trim 会把拼错的标签洗成另一个标签 ——
 *   与 stratix_label_define / stratix_worker_profile_set 同一口径（labels 原样读入）。
 * 这里只做三件不改变语义的事：丢空串、去重、截断到上限（上限有界：标签随任务进状态广播）。
 */
export function normalizeLabels(labels: readonly string[] | undefined): string[] | undefined {
  if (!labels || labels.length === 0) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const label of labels) {
    if (label.trim().length === 0) continue;
    if (seen.has(label)) continue;
    if (out.length >= MAX_MISSION_LABELS) break;
    seen.add(label);
    out.push(label);
  }
  return out.length > 0 ? out : undefined;
}

/** 编组任务的元数据补丁（只碰两个**非相位**字段：priority / labels）。 */
export interface MissionMetadataPatch {
  readonly priority?: MissionPriority;
  readonly labels?: readonly string[];
}

/** 标签清单逐字比对（顺序也算 —— 标签是有序清单，不是集合）。 */
function sameLabelList(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (a.length !== b.length) return false;
  return a.every((label, index) => label === b[index]);
}

/**
 * 改编组任务的**非相位字段**（@since mission_1797126419047_14 R2）—— priority / labels。
 *
 * why 与相位机分开：相位迁移由 applyMissionAction 裁决（唯一出处），这里**只**改两个
 *   不参与相位判定的字段 —— 不新增相位、不改任何迁移规则（交付口径：只碰 priority / labels）。
 * 终态（done / cancelled）不改写：与 renameMission 同一纪律 —— 终态历史不重写。
 *
 * @param patch.labels 给空数组 = 清空标签；不给 = 保持原样。
 */
export function applyMissionMetadata<
  T extends {
    readonly phase: MissionPhase;
    readonly priority?: MissionPriority;
    readonly labels?: readonly string[];
  },
>(
  current: T,
  patch: MissionMetadataPatch,
): { readonly next: T; readonly changed: boolean; readonly error?: MissionErrorCode } {
  if (isTerminalPhase(current.phase)) return { next: current, changed: false, error: 'illegal-transition' };
  const priority = patch.priority ?? current.priority;
  const nextLabels =
    patch.labels === undefined
      ? current.labels === undefined
        ? undefined
        : [...current.labels]
      : [...(normalizeLabels(patch.labels) ?? [])];
  const changed = priority !== current.priority || !sameLabelList(nextLabels, current.labels);
  if (!changed) return { next: current, changed: false };
  return {
    next: {
      ...current,
      ...(priority !== undefined ? { priority } : {}),
      ...(nextLabels !== undefined ? { labels: nextLabels } : {}),
    },
    changed: true,
  };
}

export function applyMissionAction(current: MissionView, action: MissionAction): MissionTransition {
  if (isTerminalPhase(current.phase) && !(action.type === 'revive' && current.phase === 'cancelled')) {
    return reject(current);
  }

  switch (action.type) {
    case 'assign': {
      if (current.phase !== 'draft' && current.phase !== 'pending') return reject(current);
      const unitIds = normalizeUnitIds(action.unitIds);
      const phase: MissionPhase = unitIds.length > 0 ? 'pending' : 'draft';
      if (sameMembers(current.unitIds, unitIds) && current.phase === phase) {
        return { next: current, changed: false };
      }
      return move(current, phase, { unitIds });
    }
    case 'decide': {
      if (current.phase !== 'pending') return reject(current);
      return action.decision === 'accept'
        ? move(current, 'confirmed')
        : move(current, 'cancelled');
    }
    case 'start': {
      if (current.phase !== 'confirmed') return reject(current);
      return move(current, 'running');
    }
    case 'retry-automatic': {
      if (current.phase !== 'awaiting_review' || current.manualReviewReason) return reject(current);
      return move(current, 'running', {
        automaticReassignCount: (current.automaticReassignCount ?? 0) + 1,
        automaticReassignLimit: action.limit,
      });
    }
    case 'retry-limit': {
      if (current.phase !== 'awaiting_review') return reject(current);
      return move(current, 'awaiting_review', {
        automaticReassignLimit: action.limit,
        manualReviewReason: 'automatic-reassign-limit',
      });
    }
    // 通道病自动改道（@since task_1797464840163_27）：running / awaiting_review → awaiting_review，
    //   记一次自动改道；达上限那拍同时落 manualReviewReason（转人工，不是 cancelled）。
    //   why 达限判据用 count >= limit：与 reopenMission（core）既有口径同型 —— 第 limit 次
    //   那一拍就地落章，不再等下一拍。manualReviewReason 已在位（已达限待人工）⇒ 拒绝 ——
    //   改道账不许盖过转人工的章。
    case 'settle-channel-reassign': {
      if ((current.phase !== 'running' && current.phase !== 'awaiting_review')
        || current.manualReviewReason) return reject(current);
      const count = (current.automaticReassignCount ?? 0) + 1;
      if (count >= action.limit) {
        return move(current, 'awaiting_review', {
          automaticReassignCount: count,
          automaticReassignLimit: action.limit,
          manualReviewReason: 'automatic-reassign-limit',
        });
      }
      return move(current, 'awaiting_review', {
        automaticReassignCount: count,
        automaticReassignLimit: action.limit,
      });
    }
    case 'release-manual-review': {
      if (current.phase !== 'awaiting_review'
        || current.manualReviewReason !== 'automatic-reassign-limit') return reject(current);
      return move(current, 'running', { manualReviewReason: undefined });
    }
    // running → awaiting_review（@since task_1797009318241_10）：任务完成回报只到「待复核」，
    // 关单留给父会话显式做（complete）。running 上直接 complete 是非法迁移 —— 空收尾关单的闸门。
    case 'settle': {
      if (current.phase !== 'running') return reject(current);
      return move(current, 'awaiting_review');
    }
    // awaiting_review → running（@since task_1797009318241_10）：返修回路 —— 继续派返修任务。
    case 'reopen': {
      if (current.phase !== 'awaiting_review') return reject(current);
      return move(current, 'running');
    }
    // cancelled → pending（S3a · C 方案）：只开这一条受控复活边，其余字段与原检查点保留。
    case 'revive': {
      if (current.phase !== 'cancelled') return reject(current);
      return move(current, 'pending');
    }
    case 'complete': {
      // 只认 awaiting_review（@since task_1797009318241_10）：done 只认**复核后的显式关闭**。
      if (current.phase !== 'awaiting_review') return reject(current);
      return move(current, 'done');
    }
    // confirmed / running（零挂载）→ pending（@since mission_1797317009199_101）：受控回退 ——
    //   收回「已确认」的决定，任务回到待确认（可再次 confirm，不产生终态）。裁决表单一出处
    //   missionWithdrawDecision（@since task_1797796910300_1）：confirmed 一律可撤；
    //   running 且零挂载可撤（confirm 是 decide+start 合并迁移 —— start 被车道熔断拒后
    //   decide 已生效，编组任务停在 running 且名下零挂载，旧口径既派不出又撤不回）；
    //   其余一律非法迁移（running 背后有活儿，回退属于叫停 / 撤掉的领地）。挂载事实由
    //   manager 喂（findUnsettledMissionTasks 的计数）——相位机不知道 tasks，manager 不另写
    //   相位规则。
    //
    // pending（零挂载）→ cancelled（@since task_1798201273578_35）：建单后未派工的编组单
    //   直接撤单 —— 这条单没有「决定」可收（确认都没发生过），撤回它就是撤单本身 ⇒ 落在
    //   既有 cancelled 相位（墓碑：建了但从未派工、被撤了），相位词表不加字。
    //   why 不是 pending → pending：相位不动 = 什么都没发生（complete 仍 illegal-transition、
    //   工具仍拒）⇒ 死路照旧；撤单要有落点。
    //   why 不是 done：done 认「复核后的显式关单」（complete 动作 + 关单守门：需求门 /
    //   交付血统门）—— 撤回不该绕开那套门。
    //   why 不动 confirmed / running / awaiting_review 的既有语义：两处落点各自既有，
    //   本分支只给「pending 且零挂载」多开一个口。
    case 'withdraw-confirm': {
      // 落点单源 = missionWithdrawLanding（@since task_1798373071742_3）：本分支不再自己写
      //   「pending 起点落什么」的规则 —— 判据与落点同出一处，core 侧派生留痕时也吃同一份。
      const landing = missionWithdrawLanding({
        phase: current.phase,
        mountedTaskCount: action.mountedTaskCount,
      });
      if (!landing) return reject(current);
      return move(current, landing);
    }
    // pending → done（@since task_1797829722931_18 收割收尾）：交付已并回基线血统的
    //   编组任务直接关单 —— 与 withdraw-confirm 同一形状（受控动作 + 单源判据喂事实）。
    //   只开 pending 这一条边：running 背后可能有活儿在跑，叫停工作属于 cancel 的领地；
    //   awaiting_review / 终态各有各的收口（complete / 已关）。
    case 'harvest-complete': {
      if (missionHarvestDecision({ phase: current.phase, mergedDeliveryCount: action.mergedDeliveryCount }) !== 'yes') {
        return reject(current);
      }
      return move(current, 'done');
    }
    case 'cancel': {
      return move(current, 'cancelled');
    }
    // running → pending（@since mission_1797729295653_32）：运营死因改道。
    //   只改相位（`move` 不带补丁 ⇒ brief / units / labels / checkpoints 全部原样保留）——
    //   退回待确认后父会话可再次 confirm 重派。
    case 'defer': {
      if (current.phase !== 'running') return reject(current);
      return move(current, 'pending');
    }
    // 编组可逆挂起（§6 连坐表 halt 行）：confirmed / running / awaiting_review → halted。
    //   先记后迁的次序由调用方保证（审计检查点对终态拒写，而 halted 非终态 ⇒ 挂起后再补记
    //   也写得进；写面统一「先检查点后迁移」与取消审计链同款纪律）。
    case 'suspend': {
      if (!SUSPENDABLE_PHASES.includes(current.phase)) return reject(current);
      return move(current, 'halted', {
        haltedAt: action.at,
        haltedFrom: current.phase,
        ...(action.haltPolicy !== undefined ? { haltPolicy: action.haltPolicy } : {}),
      });
    }
    // 挂起恢复（halt 配对）：halted → haltedFrom（原相位原样回退；haltPolicy / haltedAt
    //   随 move 的补丁清场 —— 挂起是一场已收口的插曲，不留残键）。
    case 'resume': {
      if (current.phase !== 'halted') return reject(current);
      const target = current.haltedFrom ?? 'running';
      return move(current, target, {
        haltedAt: undefined,
        haltedFrom: undefined,
        haltPolicy: undefined,
      });
    }
  }
}

export function appendMissionCheckpoint(
  current: MissionView,
  note: string,
  at: number,
): MissionTransition {
  if (isTerminalPhase(current.phase)) return reject(current);
  const checkpoints = [...(current.checkpoints ?? []), { at, note }];
  const trimmed = checkpoints.length > MAX_MISSION_CHECKPOINTS
    ? checkpoints.slice(checkpoints.length - MAX_MISSION_CHECKPOINTS)
    : checkpoints;
  return { next: { ...current, checkpoints: trimmed }, changed: true };
}

export function renameMission(current: MissionView, title: string): MissionTransition {
  if (isTerminalPhase(current.phase)) return reject(current);
  const next = title.trim();
  if (next.length === 0) return reject(current);
  if (next === current.title) return { next: current, changed: false };
  return { next: { ...current, title: next }, changed: true };
}

export function isMissionUnlocked(
  mission: MissionView,
  allMissions: readonly MissionView[],
  options?: MissionGateDependencyOptions,
): boolean {
  return findMissingDependencies(mission, allMissions, options).length === 0;
}

/**
 * 编组单位 id 的前缀（ battlefield 单位的稳定 id 形如 `unit_<角色 id>`）。
 *
 * why 就地写死而不从 core 引：core 的 `CHARACTER_UNIT_ID_PREFIX`（src/core/character/unit-projection.ts）
 *   在 app 层，task-engine 是 app 层**之下**的包（app → task-engine，反向依赖不允许）。
 *   两处字面量必须一致 —— 不一致的后果是「名单里的单位认不出角色 ⇒ 改道选不到人」，
 *   故本常量与 core 的同名字面量逐字相同，并由本包的守卫测试钉住。
 */
const MISSION_UNIT_ID_PREFIX = 'unit_';

/** 通道病自动改道的选人结果（承接角色 + 它在编组名单里的 unit id）。 */
export interface AutoReassignUnitChoice {
  /** 承接角色 id（= unit id 去掉 `unit_` 前缀）。 */
  readonly characterId: string;
  /** 编组名单里的 unit id（原样，用于审计措辞「unit X」）。 */
  readonly unitId: string;
}

/**
 * 通道病自动改道（@since task_1797474456779_50）的**选人纯函数** —— 派单入口的「下一拍派谁」。
 *
 * 判据（缺一不可，全在编组自己身上，零探测）：
 * ① `phase === 'awaiting_review'` —— 通道病结算（settle-channel-reassign）落下的待复核相位；
 * ② `automaticReassignCount > 0` —— 这一拍待复核确实是通道病改道记的账（普通复核是 0）；
 * ③ `count < limit` —— 没到上限（达限那拍相位机已落 `manualReviewReason`，转人工）；
 * ④ `manualReviewReason` 不在位 —— 转人工的章已盖 ⇒ 只等人，不许再自动派。
 *
 * 选人：`unitIds` **顺序**第一个「角色可接且不是刚失败那个角色」的 unit
 * （跳过刚失败角色 = 跳过刚死的通道；下一 unit 不可用 ⇒ null，**保持待复核，不硬派**）。
 * 角色可接与否由调用方以既有口径喂进来（`isCharacterAvailable`）—— 本函数不做通道健康探测，
 * 也不认任何失败分类码（判据只有相位机那份账）。
 *
 * why 计数口径不动：本函数**只读** `automaticReassignCount`，不写 —— 计数与达限落章归相位机
 *   （settle-channel-reassign）与 core 的 reopen 路径（不动计数的既有 reopen）。
 *
 * @returns 选中的承接角色；不改道 / 没有可接的 unit ⇒ null。
 */
export function nextAutoReassignUnit(
  mission: MissionView,
  options: {
    /** 刚因通道病落 failed 的任务的承接角色：选人时跳过（同一通道再死一次没有意义）。 */
    readonly failedCharacterId: string | null;
    /** 角色可用性判据（调用方喂，既有在线口径）：true = 可接。 */
    readonly isCharacterAvailable: (characterId: string) => boolean;
  },
): AutoReassignUnitChoice | null {
  const { failedCharacterId, isCharacterAvailable } = options;
  if (mission.phase !== 'awaiting_review') return null;
  const count = mission.automaticReassignCount ?? 0;
  if (count <= 0) return null;
  const limit = mission.automaticReassignLimit ?? DEFAULT_MISSION_AUTOMATIC_REASSIGN_LIMIT;
  if (count >= limit) return null;
  if (mission.manualReviewReason !== undefined) return null;
  for (const unitId of mission.unitIds) {
    // unit id 形如 `unit_<角色 id>`（core 的 CHARACTER_UNIT_ID_PREFIX）；没有该前缀的
    // unit 不映射到角色，跳过 —— 不硬派给一个认不出承接人的单位。
    if (!unitId.startsWith(MISSION_UNIT_ID_PREFIX)) continue;
    const characterId = unitId.slice(MISSION_UNIT_ID_PREFIX.length);
    if (characterId.length === 0) continue;
    if (characterId === failedCharacterId) continue;
    if (!isCharacterAvailable(characterId)) continue;
    return { characterId, unitId };
  }
  return null;
}

/**
 * 门依赖（需求门）的判定信息 —— **可选参数**，缺省 = 现有行为一字不变。
 *
 * why 需要它：需求门（requirement-clarify 需求澄清 / requirement-match 需求对照）挂在**编组任务**上，
 *   门没过（门那条 cancelled / 没收尾）时下游**不许**自动解锁。但「哪些依赖是门」只有需求门账本
 *   （requirement-gates.jsonl）知道 —— 引擎不认识账本、也不该认识 ⇒ 由调用方把门依赖的 id 与种类
 *   喂进来，引擎只管按门判据判满足与否（**不给编组任务加第二份门状态字段**）。
 *
 * why 门判据只认 'done'：普通依赖「cancelled 算满足」（撤了就不挡路），门依赖不一样 ——
 *   门被取消 = 门没过（真机证据 2026-12-08：G0 需求门编组任务被 core 打成 cancelled 后，
 *   依赖它的实施子任务立刻可确认，G0 形同虚设）。所以门依赖 cancelled / awaiting_review /
 *   running / pending 一律不满足，只有显式关单的 'done' 才算门通过。
 */
export interface MissionGateDependencyOptions {
  /** 门依赖的编组任务 id 集合：这些依赖只有 phase='done' 才算满足。 */
  readonly gateDependencyIds?: ReadonlySet<string>;
  /** 门依赖的种类（requirement-clarify / requirement-match）—— 只作机器可读原因用。 */
  readonly gateKinds?: ReadonlyMap<string, string>;
}

/** 门依赖未满足时的机器可读原因（写在依赖明细的 reason 上）。 */
export const GATE_DEPENDENCY_NOT_PASSED = 'gate-not-passed';

export interface MissionDependencyStatus {
  readonly id: string;
  readonly shortId: string;
  readonly title: string | null;
  readonly phase: MissionPhase | null;
  readonly satisfied: boolean;
  /**
   * 未满足的机器可读原因。
   * 门依赖没通过 = 'gate-not-passed'（见 GATE_DEPENDENCY_NOT_PASSED）；
   * 普通依赖**不出现**这个键（它的语义没变，不给它安一个新原因）。
   */
  readonly reason?: string;
  /** 门依赖的种类（门依赖才有这个键；普通依赖不出现）。 */
  readonly gateKind?: string;
}

// @since task-engine-extract-s2：副本归属口径（scopeOf / filterInstanceScope）统一到
//   ./entity-scope（自 core/project/entity-scope.ts 原样迁入）—— 本文件原先私有的那份
//   同名实现已删除，避免包内出现第二处定义。scopeOf 仍由本模块对外再导出（导出面不变）。
export { scopeOf };

/**
 * 门依赖的满足判据：**只有 'done' 才算门通过**。
 *
 * why 门判据与普通依赖不同：普通依赖「cancelled 算满足」（前置撤了就不挡路），
 *   门依赖撤了 / 失败了 = **门没过**（真机证据 2026-12-08 10:41，master 5e8fe523：
 *   G0 需求门编组任务被 core 打成 cancelled 后，依赖它的实施子任务立刻可确认）。
 *   门那条编组任务没有 'failed' 相位（任务 failed ⇒ 编组任务 cancelled），
 *   所以「失败来源」与「直接取消来源」在判定层都到达 phase='cancelled' —— 判据只有一条。
 * why 找不到门任务也不算过：门那条被撤下 / 删了 ≠ 门过了，账本里的门还在，只是没人收尾。
 */
export function isGateDependencySatisfied(phase: MissionPhase | null): boolean {
  return phase === 'done';
}

export function resolveMissionDependencies(
  mission: MissionView,
  allMissions: readonly MissionView[],
  options?: MissionGateDependencyOptions,
): MissionDependencyStatus[] {
  const dependsOn = mission.dependsOn ?? [];
  if (dependsOn.length === 0) return [];
  const byId = new Map(
    filterInstanceScope(allMissions, scopeOf(mission.instanceId)).map((item) => [item.id, item]),
  );
  const gateIds = options?.gateDependencyIds;
  const gateKinds = options?.gateKinds;
  return dependsOn.map((depId) => {
    const dep = byId.get(depId);
    const isGate = gateIds?.has(depId) === true;
    const satisfied = depId === mission.id
      ? false
      : isGate
        ? isGateDependencySatisfied(dep?.phase ?? null)
        : dep
          ? isDependencyStatusSatisfied(dep.phase)
          : true;
    const gateKind = isGate ? gateKinds?.get(depId) : undefined;
    return {
      id: depId,
      shortId: shortMissionId(depId),
      title: dep?.title ?? null,
      phase: dep?.phase ?? null,
      satisfied,
      // 普通依赖的形状逐字不变（不给它安新原因、不给它加门字段）。
      ...(isGate && gateKind !== undefined ? { gateKind } : {}),
      ...(isGate && !satisfied ? { reason: GATE_DEPENDENCY_NOT_PASSED } : {}),
    };
  });
}

export function findMissingDependencies(
  mission: MissionView,
  allMissions: readonly MissionView[],
  options?: MissionGateDependencyOptions,
): string[] {
  return resolveMissionDependencies(mission, allMissions, options)
    .filter((dep) => !dep.satisfied)
    .map((dep) => dep.id);
}

export function shortMissionId(id: string): string {
  const trimmed = id.trim();
  const parts = trimmed.split('_');
  if (parts.length < 2) return trimmed;
  const head = parts[0];
  const tail = parts[parts.length - 1];
  if (!head || !tail) return trimmed;
  return `${head}_${tail}`;
}

export function collectNewlyUnlocked(
  before: readonly MissionView[],
  after: readonly MissionView[],
  finishedId: string,
  options?: MissionGateDependencyOptions,
): MissionView[] {
  const beforeById = new Map(before.map((mission) => [mission.id, mission]));
  const unlocked: MissionView[] = [];
  for (const mission of after) {
    if (mission.id === finishedId) continue;
    if (!(mission.dependsOn ?? []).includes(finishedId)) continue;
    const previous = beforeById.get(mission.id);
    const wasUnlocked = previous ? isMissionUnlocked(previous, before, options) : false;
    if (wasUnlocked) continue;
    if (isMissionUnlocked(mission, after, options)) unlocked.push(mission);
  }
  return unlocked;
}

export function dropSettledMissions(
  missions: readonly MissionView[],
  keep: number,
): MissionView[] {
  const drop = new Set<number>();
  let remaining = missions.length;
  for (let i = 0; i < missions.length && remaining > keep; i += 1) {
    if (isTerminalPhase(missions[i].phase)) {
      drop.add(i);
      remaining -= 1;
    }
  }
  return drop.size === 0 ? missions.slice() : missions.filter((_, i) => !drop.has(i));
}
