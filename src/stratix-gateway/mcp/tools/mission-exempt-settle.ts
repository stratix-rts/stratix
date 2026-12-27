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
 * 关单裁决收敛（@since task_1798364400389_41 · mission_1798355127252_16）——
 *   事故（mission_1798354271512_4）：名下主仓交付是纯报告（豁免判「已并回」）、附加仓里却有一条
 *   未并回的代码交付。本层只看得见信封（主仓改动面 + 交付 commit）⇒ 判「全部已并回」⇒ 写下
 *   「纯报告豁免交付并回重评自动关单…推进 awaiting_review → done」，随即提交 mission.complete ⇒
 *   core 血统门（看的是台账 + 附加仓）拒绝并写「交付血统越线，关单被拒」。两条**矛盾**检查点
 *   逐读面成对追加，直到血统惰性重评收敛。修法三件事，判据一律不新造：
 *   ① **豁免只救报告**：信封改动面逐条分类——纯报告才豁免；代码型逐条走探针，未并回的进
 *      「未并回清单」（不再命中第一条就静默直返）；
 *   ② **提交前先量 core 那道门**：信封口径全过之后，再问一遍 core 血统守门（`getMissionDeliveryLineageGuard`
 *      —— manager 的 completeMission 缺省问的就是这个登记处；素材落点双落点判定用同一份
 *      `decideAssetLandingRelease`）—— 有越线 ⇒ **不提交** complete（提交必被拒），改写一条
 *      「纯报告豁免交付并回重评未关单」检查点点名未并回交付（任务 id ↔ commit）；
 *   ③ **裁决去重**：关单 / 未关单两种留痕同属一个家族前缀，与**最近一条**同族留痕逐字比对
 *      （触发时机不在比对口径里 —— 同一裁决换个触发面不算状态变化）：相同 ⇒ 不重复写；
 *      未并回清单增减 / 判决翻转 ⇒ 文本必变 ⇒ 写新的一条。why 只跟最近一条比：更早的同族
 *      留痕记的是历史状态，「最近一条」才是这份裁决上次落地的事实。
 *   成功路径（全豁免且均已并回 ⇒ 自动关单）语义不变。
 *
 * 缺端口行为：`taskResults` / `deliveryLineage` 缺任何一个 ⇒ 整路缺席，行为与此前逐字不变
 *   （stdio 等没有工作区通路的宿主不受影响）。
 *
 * @since task_1797884477841_3
 */

import {
  decideAssetLandingRelease,
  describeExternalHomeEvidence,
  describeLineageViolation,
  findUnsettledMissionTasks,
  getMissionDeliveryLineageGuard,
  getMissionExternalHomeReader,
  isReportOnlyDelivery,
  isReportOnlyPath,
  readExternalHomeSafe,
  type MissionAssetLandingDeclaration,
  type MissionDeliveryLineageGuard,
  type MissionExternalHomeEvidence,
  type MissionLineageOnMaster,
  type MissionLineageViolation,
  type MissionLineageVerdict,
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
/** 触发时机全集 —— 裁决去重按它逐个重建留痕文本（同一裁决换触发面不算状态变化）。 */
const TRIGGERS: readonly string[] = [TRIGGER_MERGE_CALLBACK, TRIGGER_STATUS_READ];

/**
 * 豁免重评留痕的**家族前缀**（关单 / 未关单两种裁决共用）。
 * why 单独一个常量：去重要认「上一条同族留痕」，写侧与读侧必须共用一份前缀 ——
 *   改了写侧忘了读侧 ⇒ 去重静默失效（core/mission/lineage.ts 文件头警告的正是这一类）。
 * 行首**不撞** `MISSION_LINEAGE_CHECKPOINT_MARKERS` 的四条前缀，也不撞「交付血统未判：」。
 */
const RESETTLE_NOTE_PREFIX = '纯报告豁免交付并回重评';

/** 一条豁免重评的结局（逐单如实返回给调用方；触发方不据它改相位 —— 相位只有 core 能写）。 */
export interface ExemptDeliveryResettleOutcome {
  /** 被重评的编组任务 id。 */
  readonly missionId: string;
  /** 是否已受控关单（相位真的变成了 done）。 */
  readonly closed: boolean;
  /** 人话说明（排查用；关单失败时如实带 core 拒后的相位）。 */
  readonly detail: string;
  /** 本轮裁决是否已留痕（true = 这次写了一条检查点；false = 同类裁决已留痕 / 判不了不留痕 / 关单被 core 拒）。 */
  readonly noted: boolean;
}

/**
 * 一次豁免重评的**裁决事实**（判定链跑完之后的那一份 —— 留痕文本与去重都只认它）。
 *
 * why 把「事实」与「留痕文本」分开：去重要拿同一份事实重建上一轮的文本逐字比对，
 *   文本若散在各个分支里拼，比对口径就会漂（漂了 = 去重静默失效 = 本单要修的病症换个样子回来）。
 */
interface ResettleRuling {
  /** 未并回的**非报告**交付（信封探针判 false，或 core 守门点名）—— 拦关单的清单，与 core 越线条目同形。 */
  readonly unmerged: readonly MissionLineageViolation[];
  /** 纯报告豁免交付的任务 id（按「已并回」判 —— 豁免判，不是探针判）。 */
  readonly exemptIds: readonly string[];
  /** 外部归宿放行的交付落点（跨仓收割型：未并回基线但已在外部仓落地）。 */
  readonly externalHomes: readonly MissionExternalHomeEvidence[];
  /** 已判「已并回」的交付（任务 id ↔ commit：豁免 + 探针 + 外部归宿三类都在）。 */
  readonly settled: readonly MissionLineageOnMaster[];
  /**
   * 判不了的交付说明（读不到信封 / 缺交付 commit / 探针 null / 没接探针）—— 不是「未并回」，是「没判成」。
   * 不进未关单留痕（那是「拦关单的清单」），只在回执 detail 里如实带出来。
   */
  readonly undecidable: readonly string[];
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

/** 信封改动面里的**非报告**文件（越线点名用；与 core 的 `codeFiles` 同一口径：剔除 reports/ 路径）。 */
function nonReportFilesOf(envelope: TaskResultEnvelope): readonly string[] {
  return envelope.changes.files.map((file) => file.path).filter((file) => !isReportOnlyPath(file));
}

/**
 * 单条交付的信封口径判定：豁免交付恒 true（设计事实：报告分支从不合并）；
 *   代码型交付问探针 —— true = 已并回；false = **未并回**；null = **判不了**（没接探针 / 探针给不出结论）。
 *   后两者都不放行（不猜、不误关），但语义不同：只有「未并回」进未关单留痕的清单。
 */
function isMergedDelivery(
  host: McpHost,
  envelope: TaskResultEnvelope
): { merged: boolean | null; exempt: boolean; commit: string | null } {
  const commit = deliveryHeadCommitOf(envelope);
  if (commit === null) return { merged: false, exempt: false, commit: null };
  if (isExemptDelivery(envelope)) return { merged: true, exempt: true, commit };
  if (!host.deliveryLineage) return { merged: null, exempt: false, commit };
  const probe = host.deliveryLineage(commit, envelope.workspace?.baseCommit ?? '');
  return { merged: probe === true ? true : probe === false ? false : null, exempt: false, commit };
}

/**
 * 名下角色任务声明的**素材落点**（@since task_1798364400389_41）—— 与 core manager 的
 *   `readAssetLandingDeclarations`（private）同一份取数：任务契约 `workspace.delivery.assetLanding`。
 * why 在本层重走一遍取数而不另立判据：core 那道关单门 = 守门结论 + `decideAssetLandingRelease`
 *   （素材侧已登记落点的交付不算越线）；本层预判若只看守门原始结论，素材类交付会被误判成
 *   「未并回」⇒ 本可自动关单的单被本层拦下（假拦）。判据仍只有 core 那一份，本层只喂同一份输入。
 */
function assetLandingDeclarationsOf(
  tasks: readonly CharacterTask[],
  missionId: string
): readonly MissionAssetLandingDeclaration[] {
  const declarations: MissionAssetLandingDeclaration[] = [];
  for (const task of tasks) {
    if ((task.missionId ?? null) !== missionId) continue;
    const landing = task.workspace?.delivery?.assetLanding;
    if (!landing) continue;
    declarations.push({
      taskId: task.id,
      repo: landing.repo,
      ...(landing.commit ? { commit: landing.commit } : {}),
      ...(landing.branch ? { branch: landing.branch } : {}),
      ...(landing.paths ? { paths: landing.paths } : {}),
    });
  }
  return declarations;
}

/**
 * **读面预判 core 血统门**（@since task_1798364400389_41）—— 提交 mission.complete 之前先问一遍
 *   core 关单那一刻会问的同一道门：有越线 ⇒ 提交必被拒 ⇒ 本层就不提交（省一次 core 拒单的
 *   Notice / 缺口账本，更不许再写「推进 done」那条假话）。
 *
 * 判据单源：守门 = `getMissionDeliveryLineageGuard()`（core manager 的 `evaluateDeliveryLineage`
 *   缺省问的就是这个登记处；生产组合根 stratix-service 构造 manager 时不传构造参数守门 ⇒
 *   completeMission 走的正是它）；素材落点双落点判定 = `decideAssetLandingRelease`
 *   （与 manager 的 `evaluateDeliveryLineageWithAssetLanding` 同一份纯函数）。
 *
 * @returns 越线清单（空数组 = core 那道门不会因血统拒）；null = 判不了（没有守门 / 守门抛错）⇒
 *   不预判、照旧提交 core 裁决（core 那边守门抛错同样按「本次不判」放行，两边同一口径）。
 */
function preflightCoreLineageGate(
  mission: MissionView,
  tasks: readonly CharacterTask[]
): readonly MissionLineageViolation[] | null {
  const guard: MissionDeliveryLineageGuard | null = getMissionDeliveryLineageGuard();
  if (!guard) return null;
  let verdict: MissionLineageVerdict | null = null;
  try {
    verdict = guard(mission);
  } catch {
    return null;
  }
  if (!verdict) return null;
  const released = decideAssetLandingRelease({
    verdict,
    declarations: assetLandingDeclarationsOf(tasks, mission.id),
  });
  return released.verdict.ok ? [] : released.verdict.violations;
}

/** 豁免判据句（关单 / 未关单留痕共用）：有豁免交付才写「按「已并回」判」，没有就不提。 */
function exemptClauseOf(ruling: ResettleRuling): string | null {
  if (ruling.exemptIds.length === 0) return null;
  return `纯报告豁免交付按「已并回」判（${ruling.exemptIds.map((id) => `任务 ${id}`).join('、')}）`;
}

/** 关单留痕（文本即裁决指纹 —— 去重靠它逐字比对；三支判据措辞见下方注释）。 */
function formatCloseNote(ruling: ResettleRuling, trigger: string): string {
  // 留痕措辞三支（@since task_1798133169370_36 · mission_1798121691476_131 H1 返修）：
  //   ① 有纯报告豁免交付 ⇒「按「已并回」判」（豁免判，不是探针判）；
  //   ② 有外部归宿落点 ⇒「未并回基线，按外部归宿放行」（**不得**出现「在基线血统上」「探针证实」
  //      —— 那条分支的前提恰是探针判「未并回」，写成假证词会让审计读者照着去复算扑空）；
  //   ③ 两者皆无 ⇒ 探针逐条判已并回 ⇒「已在基线血统上（探针证实）」。
  //   ①② 可同时成立（一条单里既有纯报告豁免交付、又有跨仓收割交付）⇒ 两句都写，不互相吞。
  const exemptClauses: string[] = [];
  const exemptClause = exemptClauseOf(ruling);
  if (exemptClause) exemptClauses.push(exemptClause);
  if (ruling.externalHomes.length > 0) exemptClauses.push('外部归宿交付未并回基线，按外部归宿放行');
  if (exemptClauses.length === 0) exemptClauses.push('交付已在基线血统上（探针证实）');
  const evidenceText = ruling.settled
    .map((item) => `任务 ${item.taskId} 的交付 commit ${item.commit}`)
    .join('；');
  const externalHomeText = describeExternalHomeEvidence(ruling.externalHomes);
  return (
    `${RESETTLE_NOTE_PREFIX}自动关单（触发时机：${trigger}）：交付血统复核通过` +
    `（${exemptClauses.join('；')}；${evidenceText}` +
    (externalHomeText.length > 0 ? `；外部归宿：${externalHomeText}` : '') +
    '），推进 awaiting_review → done'
  );
}

/**
 * 未关单留痕（@since task_1798364400389_41）：点名未并回交付清单（任务 id ↔ commit ↔ 改动面，
 *   渲染与 core 的「关单被拒」同一份 `describeLineageViolation`），并写明「豁免只救报告」——
 *   同单里的豁免交付照旧按「已并回」判，但不连带放行非报告交付。
 */
function formatHoldNote(ruling: ResettleRuling, trigger: string): string {
  const unmergedText = ruling.unmerged.map(describeLineageViolation).join('；');
  const clauses: string[] = [];
  const exemptClause = exemptClauseOf(ruling);
  if (exemptClause) clauses.push(exemptClause);
  if (ruling.externalHomes.length > 0) clauses.push('外部归宿交付未并回基线，按外部归宿放行');
  clauses.push('非报告交付逐条走血统判据，未并回不放行');
  return (
    `${RESETTLE_NOTE_PREFIX}未关单（触发时机：${trigger}）：名下还有 ${ruling.unmerged.length} 条未并回的非报告交付——` +
    `${unmergedText}⇒ 维持 awaiting_review（${clauses.join('；')}）`
  );
}

/** 最近一条同族留痕（没有 ⇒ null）—— 去重只跟它比（它记的是这份裁决上次落地的事实）。 */
function lastResettleNote(mission: MissionView): string | null {
  const checkpoints = mission.checkpoints ?? [];
  for (let index = checkpoints.length - 1; index >= 0; index -= 1) {
    const note = checkpoints[index].note.trim();
    if (note.startsWith(RESETTLE_NOTE_PREFIX)) return note;
  }
  return null;
}

/**
 * 裁决去重（@since task_1798364400389_41）：本轮裁决文本（两种触发时机各重建一次）与最近一条
 *   同族留痕**逐字**相同 ⇒ 已留痕，不重复写。
 * why 触发时机不进比对口径：同一裁决经 merge 回调与读面两个触发面落地，裁决没变、只是谁来问的变了。
 * why 逐字比对而不是另存指纹字段：检查点形状只有 `{ at, note }`（core 契约不扩字段），
 *   留痕正文本身就是裁决的可审计指纹 —— 清单增减 / 判决翻转 / 落点变化都会改文本。
 */
function isRepeatRuling(mission: MissionView, noteOf: (trigger: string) => string): boolean {
  const last = lastResettleNote(mission);
  if (last === null) return false;
  return TRIGGERS.some((trigger) => last === noteOf(trigger));
}

/**
 * 对**一条**编组任务跑豁免重 settle：判定链 → 留痕 → 受控关单 → 回读核对。
 *
 * 判定链（任一条不满足 ⇒ 原样返回 closed=false，相位一个字不动）：
 *   ① 相位门：只评待复核（其它相位与既有重评同一口径：一个字都不碰）；
 *   ② 结算门：名下全部角色任务已结算（`findUnsettledMissionTasks` 判据单源）；
 *   ③ 证据门：名下**至少一条**带交付 commit 的 completed 交付（读不到信封 / 缺 commit ⇒ 判不了，
 *      不凭空关单）；
 *   ④ 血统门（信封口径，逐条）：纯报告豁免按「已并回」判；代码型问探针，未并回的进清单
 *      （@since task_1798364400389_41：不再命中第一条就静默直返 —— 清点全名单后一条留痕点名）；
 *   ⑤ 血统门（core 口径预判，@since task_1798364400389_41）：信封口径全过之后再问 core 守门
 *      （台账 + 附加仓 + 素材落点放行，与 completeMission 同一份判据）—— 有越线 ⇒ 不提交 complete。
 *   ④/⑤ 任一有未并回 ⇒ 写一条「未关单」留痕（去重）；有判不了 ⇒ 不留痕不动（不猜）。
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
    return { ...base, closed: false, detail: `当前相位是 ${mission.phase}（只重评待复核态）`, noted: false };
  }
  // ② 结算门：名下还有活儿在跑就不关单（判据单源：core 重评同一份 `findUnsettledMissionTasks`）。
  const unsettled = findUnsettledMissionTasks(tasks, mission.id);
  if (unsettled.length > 0) {
    return {
      ...base,
      closed: false,
      detail: `名下还有 ${unsettled.length} 条角色任务没结算（${unsettled.join('、')}）—— 活儿没干完不许关单`,
      noted: false,
    };
  }
  // ③+④ 证据门 + 血统门（信封口径）：逐条 completed 交付判「已并回」，**清点全名单**再裁决。
  const taskResults = host.taskResults;
  if (!taskResults) return { ...base, closed: false, detail: '本宿主没有任务结果读口（整路缺席）', noted: false };
  const unmerged: MissionLineageViolation[] = [];
  const exemptIds: string[] = [];
  // 外部归宿（@since task_1798116805342_53）：跨仓收割型交付的落点证据 ——
  //   交付不在基线血统上，但它落在外部仓（已收割）⇒ 与「已并回」同口径放行（关单留痕带落点）。
  const externalHomes: MissionExternalHomeEvidence[] = [];
  const settled: MissionLineageOnMaster[] = [];
  const undecidable: string[] = [];
  const externalHomeReader = getMissionExternalHomeReader();
  let evidenceCount = 0;
  for (const task of tasks) {
    if ((task.missionId ?? null) !== mission.id) continue;
    // 信封口径只看 completed：failed 但留下交付快照的兄弟（settleMissionForDeliveryReview 落待复核
    //   的形态）信封面不判 —— 它的快照 commit 由服务侧照记进血统台账（recordDeliveryEvidence 对
    //   failed 也记），拦关单全靠下面 ⑤ 的 core 守门预判；这里跳过它不等于放行它。
    if (task.status !== 'completed') continue;
    const envelope = await taskResults.get(task.id).catch(() => null);
    // 读不到信封 = 这条交付判不了（@since task_1798364400389_41：与「缺交付 commit」同一类，
    //   不再静默跳过 —— 同单里有豁免交付不许连带把判不了的兄弟当「已并回」）。
    if (!envelope) {
      undecidable.push(`任务 ${task.id} 读不到交付信封`);
      continue;
    }
    const head = deliveryHeadCommitOf(envelope);
    if (head === null) {
      undecidable.push(`任务 ${task.id} 的信封没有交付 commit`);
      continue;
    }
    evidenceCount += 1;
    const verdict = isMergedDelivery(host, envelope);
    if (verdict.merged === true) {
      settled.push({ taskId: task.id, commit: verdict.commit ?? head });
      if (verdict.exempt) exemptIds.push(task.id);
      continue;
    }
    // 走到这 = 代码型交付探针没判「已并回」（豁免交付恒 merged=true，进不了这个分支）。
    // 外部归宿出口（@since task_1798116805342_53）：交付不在基线血统上，但有外部归宿落点
    //   （废弃台账 + 外部归宿检查点双证）⇒ 不判「未并回」，改记落点（留痕带外部仓 + 外部提交）。
    const home = externalHomeReader ? readExternalHomeSafe(externalHomeReader, task.id) : null;
    if (home) {
      externalHomes.push(home);
      settled.push({ taskId: task.id, commit: verdict.commit ?? head });
      continue;
    }
    if (verdict.merged === false) {
      // 探针判 false = **未并回**（@since task_1798364400389_41：进清单、一条留痕点名，不再静默直返）。
      unmerged.push({ taskId: task.id, commit: head, changedFiles: nonReportFilesOf(envelope) });
      continue;
    }
    // 判不了（没接探针 / 探针 null）= 不是「未并回」⇒ 不进清单、不留痕、整单不动（不猜）。
    undecidable.push(
      `任务 ${task.id} 的交付 commit ${head} 判不了（${host.deliveryLineage ? '探针给不出结论' : '本宿主没有血统探针'}）`
    );
  }
  // 证据门：名下没有任何「可判已并回」的交付 ⇒ 凭空关单就是误关。
  if (evidenceCount === 0) {
    return { ...base, closed: false, detail: '名下没有带交付 commit 的已结算交付（判不了 ⇒ 不动）', noted: false };
  }
  // ⑤ 血统门（core 口径预判）：信封口径一条未并回都没有，才值得问 core 那道门
  //   （信封口径已有未并回 ⇒ 提交必被拒是已知的，不必再多跑一遍守门）。
  //   判不了（信封面）同样不问：整单本就不动。
  if (unmerged.length === 0 && undecidable.length === 0) {
    const coreViolations = preflightCoreLineageGate(mission, tasks);
    if (coreViolations && coreViolations.length > 0) unmerged.push(...coreViolations);
  }
  const ruling: ResettleRuling = { unmerged, exemptIds, externalHomes, settled, undecidable };
  // —— 未关单裁决：有未并回 ⇒ 一条留痕点名清单（去重），不提交 complete（提交必被 core 血统门拒）。
  if (ruling.unmerged.length > 0) {
    const unmergedText = ruling.unmerged.map(describeLineageViolation).join('；');
    const noted = !isRepeatRuling(mission, (triggerOf) => formatHoldNote(ruling, triggerOf));
    if (noted) {
      host.dispatchCommand({
        type: 'mission.checkpoint',
        missionId: mission.id,
        note: formatHoldNote(ruling, trigger),
      });
    }
    return {
      ...base,
      closed: false,
      noted,
      detail:
        `名下还有 ${ruling.unmerged.length} 条未并回的非报告交付（${unmergedText}）⇒ 维持 awaiting_review（相位不动）` +
        (undecidable.length > 0 ? `；另有判不了的交付：${undecidable.join('；')}` : '') +
        (noted ? '' : '（同类裁决已留痕，不重复写）'),
    };
  }
  // —— 判不了（没有未并回、但有交付没判成）⇒ 不留痕不动（与「不猜、不误关」同一纪律）。
  if (ruling.undecidable.length > 0) {
    return {
      ...base,
      closed: false,
      noted: false,
      detail: `${ruling.undecidable.join('；')} ⇒ 维持 awaiting_review（判不了不猜，相位不动）`,
    };
  }
  // —— 全过：留痕（先于关单；终态拒追加检查点，倒过来就写不上了）+ 受控关单。
  //   留痕去重：同一裁决已留痕（上一轮提交被 core 别的门拒了、相位仍在待复核）⇒ 不重复写；
  //   **仍提交** complete —— 本层看不见需求门（那是 core 的 completionGuard，无读口），
  //   需求门事后过了不会在检查点上留任何痕，拿「上次被拒」当「这次也会被拒」就是把单打死。
  //   注意行首**不用**任何血统标记（MISSION_LINEAGE_CHECKPOINT_MARKERS 的四条前缀）：
  //   这类任务不是「卡在血统上」，撞了标记会被既有重评路误认成血统检查点。
  const noted = !isRepeatRuling(mission, (triggerOf) => formatCloseNote(ruling, triggerOf));
  if (noted) {
    host.dispatchCommand({
      type: 'mission.checkpoint',
      missionId: mission.id,
      note: formatCloseNote(ruling, trigger),
    });
  }
  // —— 受控关单：与 stratix_mission_complete 同一条命令通路 ——
  //   相位机、需求门、血统守门都在 core 再跑一遍；门没过 ⇒ core 拒（Notice + 缺口账本，不静默）。
  host.dispatchCommand({ type: 'mission.complete', missionId: mission.id });
  // 回读核对：相位真的动了才叫关上（如实，不假装）。
  const closedMission = host.getWorldState().missions.find((item) => item.id === mission.id);
  const closed = closedMission?.phase === 'done';
  // 判据短标签（回执口径，@since task_1798133169370_36：与留痕同一套判据，不自说另一套）。
  const basisLabels: string[] = [];
  if (ruling.exemptIds.length > 0) basisLabels.push('纯报告豁免按「已并回」判');
  if (ruling.externalHomes.length > 0) basisLabels.push('外部归宿放行');
  if (basisLabels.length === 0) basisLabels.push('探针判已并回基线血统');
  return {
    ...base,
    closed,
    noted,
    detail: closed
      ? `交付血统复核通过（${basisLabels.join('、')}），已受控关单（awaiting_review → done）`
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
 *   「真的关了单」的结局计数 —— 判定本身是便宜的读面 + 每条代码型交付至多一次 git 探针，
 *   信封口径全过时再多一次 core 守门预判（与 completeMission 同一道门，@since task_1798364400389_41）、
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
