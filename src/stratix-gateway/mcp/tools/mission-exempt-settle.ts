/**
 * 文件职责：**纯报告豁免交付的并回重 settle**（m30-R2 · gateway 侧通路）——
 *   把「豁免交付的 settle 时机」与「代码型交付的血统重评」对齐：
 *   一条待复核（awaiting_review）的编组任务，名下交付若**全部**满足
 *   「已并回基线血统」（纯报告豁免交付按「已并回」判，`isReportOnlyDelivery` 与 core
 *   守门同一份判据）⇒ 在交付并回成功的回调、或读路径（stratix_mission_status）上
 *   受控关单（awaiting_review → done）。
 *
 * 背景（为什么既有血统重评路走不通）：core 的 `reevaluateDeliveryLineage` 的第②道门
 *   要求「**有**血统检查点」—— 而豁免交付 settle（`noteDeliveryLineageOnSettle`）
 *   verdict.ok=true 时**不留任何检查点**（零噪声口径）⇒ 这类任务永远不是「卡在血统上」，
 *   既有重评路对它们判 `no-lineage-checkpoint` 直返。本文件就是给这类任务补的那条支路。
 *
 * 门禁不被绕过：自动关单落点 = `host.dispatchCommand({ type: 'mission.complete' })` ——
 *   与 `stratix_mission_complete` 同一条命令通路，core 相位机与两道守门（需求门 / 血统门）
 *   在 runtime 转译后**再跑一遍**。本层只做「挑时机」：判不了（信封缺 workspace /
 *   探针 null）⇒ 相位一个字不动；有未结清角色任务 ⇒ 不关单；有别的未过检查点 /
 *   需求门未过 ⇒ completeMission 自己会拒（相位原样不动，core 落 Notice，不静默）。
 *
 * 留痕：关单前先 `mission.checkpoint` 写明「纯报告豁免交付并回重评自动关单 + 触发时机 +
 *   任务 id ↔ commit 证据」—— 与既有血统重评同款审计纪律（光有相位不算数，要能事后追
 *   「谁在什么时候凭什么关的单」）。注意留痕**不撞** `MISSION_LINEAGE_CHECKPOINT_MARKERS`
 *   的任何行首标记（我们特意不用「血统重评自动关单」开头）—— 不然既有重评路会把这条
 *   检查点误认成「卡在血统上」的血统检查点（读侧判据见 core/mission/lineage.ts）。
 *
 * 缺端口行为：`taskResults` / `deliveryLineage` 缺任何一个 ⇒ 整路缺席，行为与此前逐字不变
 *   （stdio 等没有工作区通路的宿主不受影响）。
 *
 * @since task_1797884477841_3
 */

import {
  describeExternalHomeEvidence,
  findUnsettledMissionTasks,
  getMissionExternalHomeReader,
  isReportOnlyDelivery,
  readExternalHomeSafe,
  type MissionExternalHomeEvidence,
  type MissionLineageOnMaster,
} from '../../../core/mission';
import type { CharacterTask, MissionView } from '../../../core/types';
import type { McpHost } from '../types';
import type { TaskResultEnvelope } from '../../../app/services/task-result';

/** 读路径一次最多重 settle 几条（与既有血统惰性重评同一条读路径纪律：读路径不许变成写热点）。 */
const MAX_EXEMPT_SETTLES_PER_STATUS_CALL = 8;

/** 关单检查点的**触发时机**留痕串（merge 回调触发）。 */
const TRIGGER_MERGE_CALLBACK = 'stratix_delivery_merge 并回成功回调';
/** 关单检查点的**触发时机**留痕串（读路径触发）。 */
const TRIGGER_STATUS_READ = 'stratix_mission_status 读面（豁免交付并回重评）';

/** 一条豁免重评的结局（逐单如实返回给调用方；触发方不据它改相位 —— 相位只有 core 能写）。 */
export interface ExemptDeliveryResettleOutcome {
  /** 被重评的编组任务 id。 */
  readonly missionId: string;
  /** 是否已受控关单（相位真的变成了 done）。 */
  readonly closed: boolean;
  /** 人话说明（排查用；关单失败时如实带 core 拒后的相位）。 */
  readonly detail: string;
}

/**
 * 取信封里的交付 commit（workspace.headCommit）；缺 workspace / 缺 commit ⇒ null。
 * null = 这条交付判不了「已并回」（既不算豁免也不跑探针）⇒ 整单不动（不猜）。
 */
function deliveryHeadCommitOf(envelope: TaskResultEnvelope): string | null {
  const workspace = envelope.workspace;
  const commit = workspace?.headCommit?.trim();
  return commit ? commit : null;
}

/**
 * 信封改动集是不是**纯报告豁免交付** —— 与 core 守门（evaluateMissionDeliveryLineage 对
 *   `off-master` 证据的豁免判据）同一份函数 `isReportOnlyDelivery`：改动全在 reports/ 下，
 *   或空改动集（含 untracked-only：判据只吃 files，untracked 不进豁免口径 —— 与守门同宽）。
 */
function isExemptDelivery(envelope: TaskResultEnvelope): boolean {
  return isReportOnlyDelivery(envelope.changes.files.map((file) => file.path));
}

/**
 * 单条交付的「已并回」判定：豁免交付恒 true（设计事实：报告分支从不合并）；
 *   代码型交付问探针 —— true = 已并回；false / null（判不了）⇒ false（不猜、不误关）。
 */
function isMergedDelivery(
  host: McpHost,
  envelope: TaskResultEnvelope
): { merged: boolean; exempt: boolean; commit: string | null } {
  const commit = deliveryHeadCommitOf(envelope);
  if (commit === null) return { merged: false, exempt: false, commit: null };
  if (isExemptDelivery(envelope)) return { merged: true, exempt: true, commit };
  const merged = host.deliveryLineage?.(commit, envelope.workspace?.baseCommit ?? '') === true;
  return { merged, exempt: false, commit };
}

/**
 * 对**一条**编组任务跑豁免重 settle：判定链 → 留痕 → 受控关单 → 回读核对。
 *
 * 判定链（任一条不满足 ⇒ 原样返回 closed=false，相位一个字不动）：
 *   ① 相位门：只评待复核（其它相位与既有重评同一口径：一个字都不碰）；
 *   ② 结算门：名下全部角色任务已结算（`findUnsettledMissionTasks` 判据单源）；
 *   ③ 证据门：名下**至少一条**带交付 commit 的 completed 交付（全是无信封的空壳 ⇒ 判不了，
 *      不凭空关单）；
 *   ④ 血统门：名下 completed 交付**逐条**「已并回」（豁免判 / 探针判）—— 有一条判不了
 *      或未并回 ⇒ 整单不动。
 */
async function resettleOne(
  host: McpHost,
  mission: MissionView,
  tasks: readonly CharacterTask[],
  trigger: string
): Promise<ExemptDeliveryResettleOutcome> {
  const base = { missionId: mission.id };
  // ① 相位门
  if (mission.phase !== 'awaiting_review') {
    return { ...base, closed: false, detail: `当前相位是 ${mission.phase}（只重评待复核态）` };
  }
  // ② 结算门：名下还有活儿在跑就不关单（判据单源：core 重评同一份 `findUnsettledMissionTasks`）。
  const unsettled = findUnsettledMissionTasks(tasks, mission.id);
  if (unsettled.length > 0) {
    return {
      ...base,
      closed: false,
      detail: `名下还有 ${unsettled.length} 条角色任务没结算（${unsettled.join('、')}）—— 活儿没干完不许关单`,
    };
  }
  // ③+④ 证据门 + 血统门：逐条 completed 交付判「已并回」。
  const taskResults = host.taskResults;
  if (!taskResults) return { ...base, closed: false, detail: '本宿主没有任务结果读口（整路缺席）' };
  const evidence: MissionLineageOnMaster[] = [];
  const exemptIds: string[] = [];
  // 外部归宿（@since task_1798116805342_53）：跨仓收割型交付的落点证据 ——
  //   交付不在基线血统上，但它落在外部仓（已收割）⇒ 与「已并回」同口径放行（关单留痕带落点）。
  const externalHomes: MissionExternalHomeEvidence[] = [];
  const externalHomeReader = getMissionExternalHomeReader();
  let evidenceCount = 0;
  for (const task of tasks) {
    if ((task.missionId ?? null) !== mission.id) continue;
    if (task.status !== 'completed') continue;
    const envelope = await taskResults.get(task.id).catch(() => null);
    if (!envelope) continue;
    const head = deliveryHeadCommitOf(envelope);
    if (head === null) return { ...base, closed: false, detail: `任务 ${task.id} 的信封没有交付 commit（判不了 ⇒ 不动）` };
    evidenceCount += 1;
    const verdict = isMergedDelivery(host, envelope);
    // 走到这 = 代码型交付探针判 false / null（豁免交付恒 merged=true，进不了这个分支）。
    if (!verdict.merged) {
      // 外部归宿出口（@since task_1798116805342_53）：交付不在基线血统上，但有外部归宿落点
      //   （废弃台账 + 外部归宿检查点双证）⇒ 不判「未并回」，改记落点（留痕带外部仓 + 外部提交）。
      const home = externalHomeReader ? readExternalHomeSafe(externalHomeReader, task.id) : null;
      if (home) {
        externalHomes.push(home);
        evidence.push({ taskId: task.id, commit: verdict.commit ?? head });
        continue;
      }
      return {
        ...base,
        closed: false,
        detail: `任务 ${task.id} 的交付 commit ${head} ${
          host.deliveryLineage ? '未并回基线血统' : '判不了（本宿主没有血统探针）'
        } ⇒ 维持待复核`,
      };
    }
    evidence.push({ taskId: task.id, commit: verdict.commit ?? head });
    if (verdict.exempt) exemptIds.push(task.id);
  }
  // 证据门：名下没有任何「可判已并回」的交付 ⇒ 凭空关单就是误关。
  if (evidenceCount === 0) {
    return { ...base, closed: false, detail: '名下没有带交付 commit 的已结算交付（判不了 ⇒ 不动）' };
  }
  // —— 留痕（先于关单；终态拒追加检查点，倒过来就写不上了）——
  // 注意行首**不用**任何血统标记（MISSION_LINEAGE_CHECKPOINT_MARKERS 的四条前缀）：
  //   这类任务不是「卡在血统上」，撞了标记会被既有重评路误认成血统检查点。
  const evidenceText = evidence
    .map((item) => `任务 ${item.taskId} 的交付 commit ${item.commit}`)
    .join('；');
  // 留痕措辞三支（@since task_1798133169370_36 · mission_1798121691476_131 H1 返修）：
  //   ① 有纯报告豁免交付 ⇒「按「已并回」判」（豁免判，不是探针判）；
  //   ② 有外部归宿落点 ⇒「未并回基线，按外部归宿放行」（**不得**出现「在基线血统上」「探针证实」
  //      —— 那条分支的前提恰是探针判「未并回」，写成假证词会让审计读者照着去复算扑空）；
  //   ③ 两者皆无 ⇒ 探针逐条判已并回 ⇒「已在基线血统上（探针证实）」。
  //   ①② 可同时成立（一条单里既有纯报告豁免交付、又有跨仓收割交付）⇒ 两句都写，不互相吞。
  // 判据短标签与留痕长句同一口径（回执不许自说另一套判据 —— @since task_1798133169370_36）：
  //   外部归宿放行的交付**没**被判「已并回」，回执里再自称「纯报告豁免按「已并回」判」
  //   就是同一类假证词（核查者照着这句话去复算 master 血统 ⇒ 必然扑空）。
  const exemptClauses: string[] = [];
  const basisLabels: string[] = [];
  if (exemptIds.length > 0) {
    exemptClauses.push(
      `纯报告豁免交付按「已并回」判（${exemptIds.map((id) => `任务 ${id}`).join('、')}）`
    );
    basisLabels.push('纯报告豁免按「已并回」判');
  }
  if (externalHomes.length > 0) {
    exemptClauses.push('外部归宿交付未并回基线，按外部归宿放行');
    basisLabels.push('外部归宿放行');
  }
  if (exemptClauses.length === 0) {
    exemptClauses.push('交付已在基线血统上（探针证实）');
    basisLabels.push('探针判已并回基线血统');
  }
  const exemptText = exemptClauses.join('；');
  const basisLabel = basisLabels.join('、');
  const externalHomeText = describeExternalHomeEvidence(externalHomes);
  host.dispatchCommand({
    type: 'mission.checkpoint',
    missionId: mission.id,
    note:
      `纯报告豁免交付并回重评自动关单（触发时机：${trigger}）：交付血统复核通过` +
      `（${exemptText}；${evidenceText}` +
      (externalHomeText.length > 0 ? `；外部归宿：${externalHomeText}` : '') +
      '），推进 awaiting_review → done',
  });
  // —— 受控关单：与 stratix_mission_complete 同一条命令通路 ——
  //   相位机、需求门、血统守门都在 core 再跑一遍；门没过 ⇒ core 拒（Notice + 缺口账本，不静默）。
  host.dispatchCommand({ type: 'mission.complete', missionId: mission.id });
  // 回读核对：相位真的动了才叫关上（如实，不假装）。
  const closedMission = host.getWorldState().missions.find((item) => item.id === mission.id);
  const closed = closedMission?.phase === 'done';
  return {
    ...base,
    closed,
    detail: closed
      ? `交付血统复核通过（${basisLabel}），已受控关单（awaiting_review → done）`
      : '关单被 core 守门拒绝，相位仍为 awaiting_review（core 已落 Notice，不静默）',
  };
}

/** 从世界态挑出本轮要评的编组任务：单条模式只看被点名的；列表模式按创建时间倒序（最新先轮到）。 */
function orderedMissions(
  missions: readonly MissionView[],
  missionId: string | null
): readonly MissionView[] {
  return missionId
    ? missions.filter((mission) => mission.id === missionId)
    : [...missions].sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * 触发点①：`stratix_delivery_merge` **并回成功**（merged / already_merged，回执发出后）回调。
 *
 * why 只按 taskId 精确触发：合并是一对一动作 —— 找到这条交付挂的 missionId，只评那一单
 *   （零放大）。信封读不到 / 没挂 missionId ⇒ 静默返回（该任务不在豁免重评的口径里）。
 *
 * 边界（回应 mission.ts 旧注释「为何不把血统重评挂在 merge 回调」）：既有**代码型**重评
 *   仍留在读路径 —— 探针基线是 origin/master，本地合并那一刻结论没翻；而**豁免**重评的
 *   判据是「信封改动集 + 交付 commit 在**本地**基线血统上」，不依赖远端翻绿 ⇒ 回调那一刻
 *   就是该关单的时点。两路并存不矛盾。
 */
export async function settleExemptDeliveriesOnMerge(
  host: McpHost,
  taskId: string
): Promise<ExemptDeliveryResettleOutcome | null> {
  const taskResults = host.taskResults;
  if (!taskResults) return null;
  // missionId 的取法：**任务镜像**（WorldState.tasks 有界快照）。信封（TaskResultEnvelope）
  //   不带 missionId（任务契约面不扩字段）—— 归属只认任务记录本身。
  //   镜像里查不到（有界快照挤掉了旧任务）⇒ 静默返回：这一单等读路径的批量触发面兜底。
  const missionId = host.getWorldState().tasks?.find((task) => task.id === taskId)?.missionId ?? null;
  if (!missionId) return null;
  const mission = host.getWorldState().missions.find((item) => item.id === missionId);
  if (!mission) return null;
  return resettleOne(host, mission, host.getWorldState().tasks ?? [], TRIGGER_MERGE_CALLBACK);
}

/**
 * 触发点②：读路径（stratix_mission_status）。与既有血统惰性重评同款纪律：
 *   在读快照**之前**触发（回执如实反映关单后的相位）、有**条数上限**（本函数只对
 *   「真的关了单」的结局计数 —— 判定本身是便宜的读面 + 至多一次 git 探针）、
 *   任何一条炸了都跳过（看板照常出，读面不许因为重评失败而失败）。
 */
export async function settleExemptDeliveriesOnStatusRead(
  host: McpHost,
  missions: readonly MissionView[],
  missionId: string | null
): Promise<readonly ExemptDeliveryResettleOutcome[]> {
  const outcomes: ExemptDeliveryResettleOutcome[] = [];
  if (!host.taskResults) return outcomes;
  let closed = 0;
  for (const mission of orderedMissions(missions, missionId)) {
    if (closed >= MAX_EXEMPT_SETTLES_PER_STATUS_CALL) break;
    // 便宜前置：不是待复核的直接跳过（resettleOne 的相位门会拒，这里省一次函数调用）。
    if (mission.phase !== 'awaiting_review') continue;
    try {
      const outcome = await resettleOne(
        host,
        mission,
        host.getWorldState().tasks ?? [],
        TRIGGER_STATUS_READ
      );
      outcomes.push(outcome);
      if (outcome.closed) closed += 1;
    } catch {
      // 重评炸了 ⇒ 跳过这一条（与既有重评同款：读面不许因为重评失败而失败）。
      continue;
    }
  }
  return outcomes;
}
