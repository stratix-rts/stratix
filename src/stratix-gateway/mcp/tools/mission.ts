/**
 * 文件职责：`stratix_mission_create`（建编组任务）、`stratix_mission_decompose`（一次拆解成子任务树）、
 *   `stratix_mission_status`（查编组任务）、`stratix_mission_checkpoint`（记检查点）、
 *   `stratix_mission_confirm`（确认并开工）、`stratix_mission_withdraw`（确认撤回 confirmed → pending）、
 *   `stratix_mission_cancel`（撤掉没开工的编组任务；
 *   需求门卡住的 running 任务经它放弃）、`stratix_mission_complete`（复核后显式关单）、
 *   `stratix_mission_reopen`（受控重开 awaiting_review → running；cancelled → pending 受控复活）、
 *   `stratix_mission_halt`（通用叫停）—— 战场编组域的十个工具。
 * 输入：create = title / units / auto_confirm / brief / depends_on；
 *      decompose = mission_id / children（key / title / units / priority / instance_id / brief / depends_on_keys）；
 *      status = mission_id（缺省即列表）/ limit；checkpoint = mission_id / note；
 *      confirm / withdraw / cancel / complete / halt = mission_id；reopen = mission_id / reason / task_id?。
 * 输出：受理回执（标识 + 相位 + 查法 poll）或编组任务与其名下角色任务的摘要。
 * 禁止事项：
 *   1. 绕过 core 总线直接写状态 —— 建任务只发 HudCommand.mission.*，由 core 状态机裁决；
 *   2. 自己判"能不能确认" —— confirm 只认 pending 相位是 core 的裁决，工具不另写一套；
 *      依赖是否满足也**调用 core 的判定**（findMissingDependencies），不在这里另写一份；
 *   3. 在工具里"直接置完成" —— 编组任务只能由 awaiting_review 走到 done，MCP 不提供这种后门
 *      （docs/MCP-SPEC.md §3.2）；想推进就派一条带 mission_id 的角色任务；
 *   4. 回灌任务输出全文 —— 只回状态与摘要。
 * @since task_201_03 新增 `stratix_mission_decompose`（task_201_02 已在 core 交付原子拆解命令
 *   mission.decompose，本单把它接进 MCP 工具面）：实际写入**只发一条**
 *   `host.dispatchCommand({ type: 'mission.decompose', ... })`，合同 / DAG / 物化 / 父聚合规则
 *   全部在 core 与 `@stratix-rts/task-engine`（dispatch 前的领域预校验也只调**同一份**包纯函数，
 *   不在 MCP 复制规则）；同时 mission_status 单条模式补齐父子关系的**审计读回面**
 *   （parent_id / instance_id / decomposition / children / aggregation）。
 * @since v3.6（task_120）补上编组任务的**生命周期收尾**（确认 / 撤掉）：
 *   此前 auto_confirm=false 造出的 pending / draft 编组任务在 MCP 内是**死路** ——
 *   没有确认工具（创建工具的描述自认「第一期不提供确认工具」），也没有撤掉工具，
 *   外部 agent 造出来的悬空任务永久挂起、无法清理（评估报告 §4-2 / 困惑点 #6）。
 * @since v3.7（task_126）**创建失败零副作用**：mission_create 的失败路径原先会**先建档再失败** ——
 *   auto_confirm=true 但有效名单为空（units 为空 / 单位 id 全不存在）时，core 拒绝确认，
 *   已建好的 draft 却留在名册里（孤儿），而错误回执不带 mission_id —— 调用方既不知道自己留下了什么，
 *   更谈不上清理（评估报告 N2）。现在改成**先验后建**：这类失败在建档**之前**就判掉，
 *   零副作用（名册里一条都不多）；万一还有建档后才暴露的失败，一律**回滚撤下**并把 mission_id 报出来。
 * @since mission_1796617749310_16 R2 需求门接进 MCP：`stratix_mission_decompose` 的 children 条目可带
 *   `gate`（需求澄清 / 需求对照），拆解落地后把子任务登记成需求门（经 host.requirementGates）；
 *   `stratix_mission_complete` 对门没过的编组任务直接拒绝（任务完成 ≠ 门通过）。
 * @since mission_1796698998842_32 R1 需求门放弃出口：`stratix_mission_cancel` 对 **running 且挂着未通过的需求门** 的编组任务
 *   改派 core 既有的 `mission.cancel`（叫停：running → cancelled，留墓碑）。没挂门 / 门已 passed 的任务行为逐字不变
 *   （仍派 `mission.remove`，running 照旧被拒 `illegal_transition`）；通用叫停现由 `stratix_mission_halt` 提供。
 * @since task_1797009318241_10 **done 只认复核后的显式关闭**：编组任务新增 awaiting_review（待复核）相位 ——
 *   角色任务 completed 只把它带到待复核（settle），父会话复核（合并 / 发版验证）过了再用
 *   `stratix_mission_complete` 显式关单（awaiting_review → done）；running 上直接关单是非法迁移。
 *   返修回路：给待复核的编组任务继续派带 mission_id 的角色任务 ⇒ 拉回 running 并记一条含新任务 id 的检查点。
 *   待复核不占在制名额（mission-queue 的 inProgress 口径不变）、不进就绪队列、不可撤（只能放弃留墓碑）。
 * @since mission_1796734901982_9 容量守门与 core 同口径（照 task_277 在任务侧的修法）：
 *   `stratix_mission_create` 的前置守门原先数 `state.missions` 的**全量长度**（终态历史也算），到上限就直接拒
 *   —— 命令根本发不到 core；而 core 的 createMission 是先丢终态历史腾位、全是非终态才拒。
 *   现在判定积木与 core 逐条同源：按当前副本过滤 → dropSettledMissions → kept.length >= MAX_MISSIONS 才算真满。`stratix_mission_decompose` 不受影响（它没有前置容量守门，容量一直由 core 裁决）。
 * @since mission_1797317009199_101 **确认撤回**：新增 `stratix_mission_withdraw` ——
 *   confirmed → pending 的**受控回退**（与 cancel「撤掉」/ halt「叫停」都不同：它是可逆的相位回退，
 *   不留墓碑、不消失，回到 pending 可再次 confirm）。零挂载才放行：名下有未结算挂载任务时
 *   core 拒绝（withdraw-mount-not-settled）—— 已开工的活儿不跟着回退。
 * @since task_1798516859291_87 **pending 相位撤回陷阱闸**：`stratix_mission_withdraw` 对 pending 相位
 *   在**派发前**拒绝（illegal_transition，指向 stratix_mission_cancel）—— 相位机把 pending 起点的
 *   withdraw-confirm 解释成**撤单**（missionWithdrawLanding 落既有终态 cancelled 留墓碑），
 *   不是「撤回这次派单」。真机事故 mission_1798509009035_108（2026-12-29）：派单失败回退已把编组
 *   退回 pending，父会话再 withdraw 一次 ⇒ 编组无声落墓碑。confirmed / 零挂载 running 起点逐字不变。
 * @since task_1797182697845_38 **终态历史的淘汰顺序纠正 + 保留期文档化**：真机证据（2026-12-14 00:54）
 *   —— `stratix_mission_complete` 关单成功后按回执建议调 `stratix_mission_status`，
 *   mission_1796617749605_97（创建于 12-07 12:29）与 mission_1796696777398_10（创建于 12-08 10:26）
 *   均回 mission_not_found。根因：名册上限 MAX_MISSIONS=100（每副本），腾位子时丢的是**最靠前的终态条**
 *   （core/mission/manager.ts 的 dropSettledMissions 从头扫），而名册原本是**创建序** ⇒
 *   「创建得早、今天才关单」的旧单排在最前，**下一个建单就把它挤掉** ⇒ 关单回执里的 poll 建议自打脸。
 *   修法（core 侧）：进终态的那条编组任务**移到名册末尾** ⇒ 终态段按收尾先后排队，
 *   被挤掉的是**最早收尾**的那条，刚关的单留到最后一格（poll 建议成立）。
 *   本工具侧的语义（已写进工具描述 + docs/MCP-SPEC.md §3.2）：
 *   在办的一条不丢、终态历史按收尾先后排队；刚关的单立刻可查，
 *   早于保留期的历史被挤出后回 mission_not_found（错误文案与 hint 说清这一条，不再让调用方猜）。
 * @since task_1798562094611_11 **lineage 回执读口网关接线**（mission_1798560228574_3 第二棒 R2）：core 的血统重评
 *   已有第四证据桶 mergeReceipts（守门零证据时追加查 delivery-merges-audit 的 merged 回执，合并提交经复核
 *   探针判图可达才算证据），但 core 零 IO —— 读口没人登记 ⇒ 生产行为与旧版逐字一致（真机四连的断点
 *   原样保留）。`stratix_mission_status` 现在在血统惰性重评**之前**：板上有待复核候选 ⇒ 读两本账（合并台账 +
 *   归属台账）→ core 的 indexDeliveryMergeReceiptsByMission 拼装 → setMissionDeliveryMergeReceiptReader
 *   登记同步读口；无候选不读盘；账本 missing ⇒ 空集、读不到 / degraded / 没有 dataDir ⇒ null（fail closed，不猜）。
 */

// 任务域「什么算终态」只有 @stratix-rts/task-engine 那一份（isTerminalTaskStatus）—— 与 task.ts 取
//   dropSettledTasks 同一个源头：受控释放口（R1d）要判「挂载任务结清没」，工具层抄一份必然漂移
//   （core 丢终态、工具不丢 ⇒ 明明收尾的活儿被当成在跑，释放口永远不放行）。
// 需求门依赖的判定口径（task_1797091811197_5）：「门依赖只有 done 才算满足」这条判据在
//   @stratix-rts/task-engine 的 mission-machine 里（可选参数，缺省 = 旧行为一字不变），
//   「哪些依赖是门」只有需求门账本知道 —— 工具层从账本读出门依赖的 id / kind 喂进去。
import {
  applyMissionMetadata,
  DEFAULT_MISSION_AUTOMATIC_REASSIGN_LIMIT,
  DEFAULT_MISSION_DUPLICATE_THRESHOLD,
  DEFAULT_MISSION_TOKEN_BUDGET_TOKENS,
  findMissionDuplicates,
  GATE_DEPENDENCY_NOT_PASSED,
  isTerminalTaskStatus,
  MAX_MISSION_LABELS,
  PIPELINE_STAGE_NEEDS_COPILOT,
  missionCancelAuditNote,
  type MissionDuplicateDeliveredTask,
  type MissionGateDependencyOptions,
  type MissionTokenBudget,
  type MissionTokenEstimate,
  type TaskStatus,
} from '@stratix-rts/task-engine';

// 需求门（mission_1796617749310_16 R2）：gate 的取值词表与合法性判定用账本模块的同一份 ——
//   不在 MCP 复制第二份词表（两处词表一漂移，工具收下的 gate 就会被账本拒）。
import {
  REQUIREMENT_GATE_KINDS,
  isRequirementGateKind,
  type RequirementGateKind,
  type RequirementGateLedger,
  type RequirementGateStatus,
} from '../../../app/services/requirement-gate';
// 标签词表校验（@since mission_1797126419047_14 R2）：任务级标签必须在受控词表里 ——
//   用词表模块的**同一份** validateLabels（与 stratix_worker_profile_set / stratix_task_enqueue 同口径）。
import {
  estimateMissionTokens,
  missionTokenTier,
  unknownMissionTokenEstimate,
  type MissionTokenHistoryPort,
  type MissionTokenHistorySample,
} from '../../../app/services/worker-record';
import { validateLabels } from '../../../core/labels';
// 血统探针的基线引用单源（@since task_1798415991026_31）：origin/master 与 origin/docs/product-atlas
//   （同仓分支线）—— 与 task-service 的 createGitDeliveryLineageProbe 同一张表，不另抄一份清单。
import { DELIVERY_LINEAGE_BASELINE_REFS, DELIVERY_LINEAGE_MASTER_REF } from '../../../core/dispatch/target-repo';
// ★ 从 core/mission 的**统一出口**取（core/mission/index.ts 的铁律：上层只认出口，不跨层 import 子文件）。
//   reconcileAssignedUnits 是 core 建档时的**名单对账口径**（去重、剔未知单位、截断）——
//   先验后建要用**同一份**口径判"有效名单是不是空的"，另写一份必然漂移。
// ★ dropSettledMissions 同样从这个出口取（与 task.ts 取 dropSettledTasks 同一个源头）：编组域「什么算终态」
//   只有 @stratix-rts/task-engine 那一份定义，core/mission 的 machine.ts 原样转出 —— 容量守门与 core 的
//   createMission 用**同一个函数**腾位子，不在这里另写一份终态判定（抄一份必然漂移：core 丢终态、工具不丢）。
import {
  buildWipOccupancy,
  checkDualTrackSynthesisReady,
  DUALTRACK_LABEL_MAX_CODE_POINTS,
  dropSettledMissions,
  evaluateParentMissionCompletionWithSettlementRuling,
  findMissingDependencies,
  getDualTrackRecord,
  indexDeliveryMergeReceiptsByMission,
  MISSION_SUPERSEDE_CHECKPOINT_PREFIX,
  formatSupersedeCheckpointNote,
  parseSupersedeCheckpointNote,
  setMissionDeliveryMergeReceiptReader,
  setMissionMergeCommitProbe,
  setMissionPatchIdProbe,
  setMissionWorldMissionsReader,
  isTerminalPhase,
  missionPriorityOf,
  reconcileAssignedUnits,
  resolveMissionDependencies,
  validateMissionDecomposition,
  type DualTrackTrackSpec,
  type MissionDecompositionIssue,
  type MissionDualTrackRecord,
  type MissionLineageReevaluationResult,
} from '../../../core/mission';
// 血统门 SPEC 放行道的探针类型（core 只认结论，本文件只接探针供给 —— 分层见 lineage.ts 文件头）。
import type { MissionDeliveryMergeReceipt, MissionLineageProbe, MissionPatchIdProbe } from '../../../core/mission';
// ★ worldStore：本模块顶层的放行道登记读的是**本进程的世界态单例**（生产 gateway 与 service
//   同进程 ⇒ 就是 service 那份；stdio 独立进程 ⇒ 它自己的单例）。与 context.ts 的缺省同源。
import { worldStore } from '../../../core/store';
// patch-id 等价探针的 git 口（@since task_1798540112980_117）：与 task.ts 的
//   runGitForIgnoreCheck 同款 spawnSync 形态（同步 + 超时 + 判不了给 null，不猜）。
import { spawnSync } from 'child_process';
// 操作者身份常量（@since task_1797384993509_29 · stratix_mission_reopen）：与 dispatch-policy /
//   orchestration / governance 同一出处 —— 端点缺省 driver，公共端点 external:mcp。
import { filterInstanceScope, scopeOf } from '../../../core/project/entity-scope';
import { DEFAULT_EXTERNAL_TASK_DRIVER } from '../../../core/task';
// 实体副本归属的唯一出处（core 建单与裁剪用的是同一份）：容量上限是每副本的，先按当前副本过滤。
import {
  MAX_DECOMPOSITION_CHILDREN,
  MAX_MISSIONS,
  MAX_MISSION_CHECKPOINTS,
  MAX_MISSION_DEPENDENCIES,
  MAX_SELECTION_SIZE,
  MISSION_PRIORITIES,
  DEFAULT_MISSION_PRIORITY,
  type MissionBrief,
  type MissionDecompositionSpec,
  type MissionPhase,
  type MissionPriority,
  type MissionView,
  type WorldState,
  type CharacterTask,
} from '../../../core/types';
import {
  countCodePoints,
  optionalBoolean,
  optionalEnum,
  optionalInteger,
  optionalObject,
  optionalString,
  optionalStringArray,
  optionalStringOrNull,
  requireString,
} from '../args';
import {
  appendDualTrackAudit,
  checkDualTrackMissionId,
  DUALTRACK_MISSION_ID_PATTERN,
  writeDualTrackSynthesis,
  type DualTrackSynthesisSection,
  type DualTrackSynthesisTrack,
} from '../dualtrack-store';
import { McpToolError, toToolResult } from '../envelope';
// 收割回执读口接线的两本账读口（@since task_1798562094611_11 · R2）：合并台账（delivery-merges-audit.jsonl）
//   与任务→编组归属台账（delivery-mission-bindings.jsonl）—— 与未并回清单 / failed 救援同一份只读读口，
//   不在这里另写一份 jsonl 解析（抄一份必然漂）。
import { readMissionBindingLedger } from './delivery-convergence';
import { readDeliveryMergeLedger } from './delivery-merge-ledger';
// 纯报告豁免交付的并回重 settle（m30-R2 · task_1797884477841_3）：读路径触发面在本文件旁的
//   mission-exempt-settle.ts —— 判据与留痕口径只此一份，status 工具只管「什么时候评」。
import { settleExemptDeliveriesOnStatusRead } from './mission-exempt-settle';
import { appendMissionReopen } from './mission-reopen-ledger';
import type { McpHost, ToolSpec } from '../types';

import { characterName, readScopeInstanceId, readWorldState } from './common';
// 编组任务元数据账本（@since mission_1797126419047_14 R2）：priority / labels 的唯一落点
//   （文件面，不进 WorldState、不走状态机 —— 见 mission-metadata-store.ts 的文件头）。
import {
  mergeMissionBrief,
  mergeMissionMetadata,
  readMissionMetadataLedger,
  requireDataDir,
  writeMissionMetadata,
  type MissionBriefPatch,
  type MissionMetadataEntry,
} from './mission-metadata-store';
// 孤儿挂载任务的级联收尾（@since task_1797792082052_2 · mission_103 SPEC P1）：
//   worker 进程死亡 ⇒ 挂载任务永远 running ⇒ 编组任务撤不掉（死锁）。
//   判据在 @stratix-rts/task-engine（planMissionCancelCascade）；本模块只喂事实与收尾动作。
import { settleOrphanMountedTasks } from './orphan-settle';
// units 入参解析（mission_1797351184284_76）：角色 id → 战场单位 id 的确定性映射 + 明确拒绝。
import { resolveUnitsArgument, type ResolvedUnits } from './unit-roster';
// 在制事实源（@since task_1797942340730_12）：在制上限与在制占用投影 —— 与治理读口同一份实现，
//   看板与闸读的是同一个集合 / 同一个上限（抄两份必然漂移）。
import { missionWipOccupancy, readPolicyMissionWipLimit } from './wip-facts';

/* ── 血统门 SPEC 放行道的 git 接线（@since task_1798540112980_117 · R4）────────────
 *
 * 判据（什么算「patch-id 等价」/「取代放行」）只有 core/mission/lineage.ts 一份；
 *   本文件接的是**探针供给**：两条放行道都要真跑 git（patch-id 道的 `git cherry`、
 *   supersede 道的合并提交图可达复核）。生产 gateway 里 mission 工具面与 service 同进程
 *   （worldStore 单例 —— boot.ts `options.store ?? worldStore`，context.ts 缺省同源），
 *   stdio 独立进程（mcp/bin/stratix-mcp.ts）不 boot service，但同样加载本模块，
 *   同一份数据源（它自己的 worldStore 单例）⇒ 在此登记两条道都成立。
 *
 * fail-closed 纪律：git 判不了（引用缺失 / git 不可用 / 超时）⇒ 探针回 null / 'unknown'
 *   ⇒ 放行道不生效，照旧拒 —— 绝不因「查不了」开门。
 */
/** 一次同步 git 调用的超时上限（毫秒）—— 与 task.ts 的 gitignore 预检同一量级。 */
const LINEAGE_RELEASE_GIT_TIMEOUT_MS = 10_000;

/**
 * 跑一次只读 git（spawnSync 同步形态，先例 = task.ts 的 runGitForIgnoreCheck）：
 *   error / 超时 / spawn 失败 ⇒ null（判不了）；stdout / status 原样带出。
 */
function runGitForLineageRelease(
  args: readonly string[],
  cwd: string
): { status: number | null; stdout: string } | null {
  try {
    const result = spawnSync('git', [...args], {
      cwd,
      timeout: LINEAGE_RELEASE_GIT_TIMEOUT_MS,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      encoding: 'utf8',
    });
    if (result.error) return null;
    return { status: result.status ?? null, stdout: result.stdout ?? '' };
  } catch {
    return null;
  }
}

/** 探针仓库根的模块级缓存（每进程解析一次；探不到 ⇒ 放行道整路缺席，判定照旧）。 */
let lineageProbeRepoRoot: string | null | undefined;

/** 解析探针的仓库根：git 可用且本进程 cwd 在一个仓里 ⇒ cwd；否则 null（判不了，不猜）。 */
function resolveLineageProbeRepoRoot(): string | null {
  const cwd = process.cwd();
  const probe = runGitForLineageRelease(['rev-parse', '--show-toplevel'], cwd);
  if (!probe || probe.status !== 0) return null;
  return cwd;
}

/** 取探针仓库根（懒解析 + 缓存；null 也缓存 —— 每次 complete 都去 spawn git 没必要）。 */
function lineageRepoRoot(): string | null {
  if (lineageProbeRepoRoot === undefined) lineageProbeRepoRoot = resolveLineageProbeRepoRoot();
  return lineageProbeRepoRoot;
}

/**
 * patch-id 等价探针：`git cherry <基线> <commit>` 输出里没有以 `+` 开头的行 ⇒ 等价（true）；
 *   有 `+` 行 = 基线上确实没有这笔补丁的内容 ⇒ false；git 判不了 ⇒ null（fail closed）。
 *   基线引用与守门探针同一份常量表（DELIVERY_LINEAGE_BASELINE_REFS）。
 */
const gitPatchIdProbe: MissionPatchIdProbe = (commit) => {
  const key = commit.trim();
  if (key.length === 0) return null;
  const cwd = lineageRepoRoot();
  if (!cwd) return null;
  for (const baseRef of DELIVERY_LINEAGE_BASELINE_REFS) {
    const cherry = runGitForLineageRelease(['cherry', baseRef, key], cwd);
    if (!cherry) return null;
    if (cherry.status !== 0) continue; // 这条基线引用解不出来（本机没这条线）⇒ 问下一条。
    // 基线成功的那一条已给出结论（首条成功基线定裁决），不需要问更多基线。
    const hasUnmerged = cherry.stdout.split('\n').some((line) => line.startsWith('+'));
    return hasUnmerged ? false : true;
  }
  return null;
};

/**
 * 合并提交复核探针（supersede 道的 git 事实锚）：三态与 task-service 的
 *   createGitDeliveryLineageProbe 同宽（ancestor / ancestor-docs-line / off-master / unknown），
 *   基线表同源（core/dispatch/target-repo.ts 的 DELIVERY_LINEAGE_BASELINE_REFS）。
 */
const gitMergeCommitProbe: MissionLineageProbe = (commit) => {
  const key = commit.trim();
  if (key.length === 0) return 'unknown';
  const cwd = lineageRepoRoot();
  if (!cwd) return 'unknown';
  for (const ref of DELIVERY_LINEAGE_BASELINE_REFS) {
    if (runGitForLineageRelease(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], cwd)?.status !== 0) {
      continue; // 本机没有这条基线 ⇒ 不参与（没有这条线 ≠ 判不了）。
    }
    const mergeBase = runGitForLineageRelease(['merge-base', '--is-ancestor', key, ref], cwd);
    if (!mergeBase) return 'unknown';
    if (mergeBase.status === 0) {
      return ref === DELIVERY_LINEAGE_MASTER_REF ? 'ancestor' : 'ancestor-docs-line';
    }
    if (mergeBase.status === 1) return 'off-master';
    return 'unknown';
  }
  return 'unknown';
};

// 三台登记在模块加载时执行一次（import 副作用）：生产 gateway 进程（HTTP /mcp 端点）
//   与 stdio 独立进程（mcp/bin/stratix-mcp.ts）都加载本模块 ⇒ 两形态都接上。
setMissionPatchIdProbe(gitPatchIdProbe);
setMissionWorldMissionsReader(() => worldStore.getState().missions ?? []);
setMissionMergeCommitProbe(gitMergeCommitProbe);

/**
 * 任务标题的码点上限（MCP 侧自设）。
 * why core 只校验非空、超长上限是 MCP 侧自设的：防超长标题进状态广播（WorldState 全量广播，
 * 每个字段都得有界）。200 码点足够写清一件事，又不至于把广播体积撑起来。
 */
const MAX_MISSION_TITLE_LEN = 200;

/**
 * brief 单段的码点上限（MCP 侧自设）。
 * why 需要上限：brief 随 MissionView 进 WorldState 全量广播，而编组任务上限 100 条 ——
 * 四段无界的正文能把一次广播撑爆。每段 500 码点足够写清一条需求或一条验收标准。
 */
const MAX_BRIEF_FIELD_LEN = 500;

/**
 * 检查点 note 的码点上限（MCP 侧自设）。
 * why 需要上限：同上 —— checkpoints 随状态广播，core 只限条数（MAX_MISSION_CHECKPOINTS）不限字数，
 * 单条无界的 note 就能把广播体积撑起来。500 码点足够记一句"这一刻发生了什么"。
 */
const MAX_CHECKPOINT_NOTE_LEN = 500;

/**
 * 拆解子任务数量的下限（MCP 侧自设，与 schema 描述及包常量 MIN_DECOMPOSITION_CHILDREN 同值；
 * 上限直接用 core/types 再导出的 MAX_DECOMPOSITION_CHILDREN）。
 * why 下限不上 core 出口再导：core/types 只再导出 MAX（容量估算消费），MIN 未过统一出口 ——
 *   这里按「schema 字面量镜像」处理（与 DEFAULT_LIMIT / MAX_LIMIT 同款：schema 里写一次，
 *   代码侧兜底同值）；真正的数量裁决权仍在包纯函数 validateMissionDecomposition，
 *   两处字面量若漂移会被预校验与 core 裁决的不一致当场暴露。
 */
const MIN_DECOMPOSE_CHILDREN = 2;

/**
 * 拆解子任务 key 的码点上限（MCP 侧自设）。key 进 decomposition 审计记录并随父任务
 * 进状态广播，必须像标题一样有界；64 码点足够表达一个稳定的客户端键。
 */
const MAX_DECOMPOSE_KEY_LEN = 64;

/**
 * 拆解子任务 instance_id 的码点上限（MCP 侧自设）。instanceId 随 MissionView 进状态广播，
 * 无界字符串会撑广播体积；128 码点远超真实副本 id（如 wsp_sandbox）的长度。
 */
const MAX_DECOMPOSE_INSTANCE_LEN = 128;

/**
 * 单个子任务 depends_on_keys 的条数上限 = 兄弟数上限 - 1。
 * why 是数学上限而不是拍脑袋：依赖只能引用本次拆解内的其他 key，兄弟最多 5 个，
 * 超过 5 条的依赖列表必然含未知 / 重复 / 自依赖（core 侧必拒）—— 在这里提前拒绝
 * 不可能合法的入参，不掩盖任何合法合同（合法计划至多 5 条依赖）。
 */
const MAX_DECOMPOSE_DEPS_PER_CHILD = MAX_DECOMPOSITION_CHILDREN - 1;

/**
 * brief 的四段（契约词表见 core/types.ts 的 MissionBrief）—— 顺序即展示顺序。
 * why 仍需要这份常量：readBrief / readRequiredBrief 按它**逐段读取**入参；"未知段拒绝"则由
 *   统一运行期 schema 门（task_201_06，brief 的 additionalProperties: false 递归执行）把关，
 *   这里不再复制一份字段词表来拒未知键。
 */
const BRIEF_FIELDS = ['requirements', 'acceptance', 'deliverables', 'constraints'] as const;

/** 列表模式默认返回条数 / 上限（与 schema 同值；此处是代码侧兜底）。 */
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const RECENT_DUPLICATE_TASKS_PER_VIEW = 20;
const RECENT_DUPLICATE_TASK_LIMIT = 20;

export const missionCreateTool: ToolSpec = {
  name: 'stratix_mission_create',
  domain: 'mission',
  verb: 'create',
  order: 5,
  description: [
    '新建一条编组任务（mission）并指派给一组战场单位；默认一次性完成"建任务 → 指派 → 接单开工"，直接进入 running。',
    '何时用：需要多个角色协同完成一件事（一个写代码、一个审阅、一个出文档）。',
    '何时不用：只派一个人 —— 用 stratix_task_assign；只想查现有编组任务 —— 用 stratix_mission_status；',
    '任务已经建好、只是卡在待确认 —— 用 stratix_mission_confirm 放行；建错了要撤掉 —— 用 stratix_mission_cancel。',
    '边界：units 是战场单位 id 列表（可空；空 = 草稿任务，不会自己开工）。战场单位 id 是 unit_character_ 前缀',
    '（用 stratix_registry 查 units 段）；传**角色 id**（character_ 前缀）也能建 —— 名册里唯一命中就自动映射成',
    '它的战场单位（回执的 units_mapped 记下这次映射），解析不到或匹配到多个则**明确拒绝**并列出候选 id',
    '（不再静默落一条没人能确认的草稿）。形状既不像单位 id 也不像角色 id ⇒ invalid_arguments。',
    '单位 id 不存在时**静默剔除**并在',
    'dropped_units 里报数（不猜、不报错）。auto_confirm=false 时任务停在 pending 待确认 —— 用',
    'stratix_mission_confirm 放行开工、用 stratix_mission_cancel 撤掉（core 口径：confirm 只认 pending）。',
    'auto_confirm=true 时若有效名单为空（units 为空或单位 id 全不存在），任务接不了单 —— **不建档**（零副作用：',
    '名册里不会留下孤儿草稿），返回 illegal_transition 并说明为什么没建成；只想立一条待指派的草稿就传',
    'auto_confirm=false。编组任务上限 100 条，超限拒绝新建。',
    'depends_on 指到需求门那条编组任务时：门只有显式关单（done）才算通过 —— 门没过的任务**不会**自动开工，',
    '停在 pending，回执的 blocked_by_gates 报出门那条的 id / 门种类 / 当前相位（此时 auto_confirm_applied=false）。',
    'priority 为 P0/P1/P2/P3，P0 最高、缺省 P2；就绪队列用 stratix_mission_ready 查询。',
    'brief 是这条任务的结构化正文契约：requirements 需求 / acceptance 验收标准 / deliverables 交付物 / constraints 约束，',
    '四段都可省，只记不校验。depends_on 是前置编组任务 id 列表（上限 32）：**带依赖的编组会在依赖满足前拒绝 confirm** ——',
    '任务停在 pending，回执的 blocked_by_dependencies 报出还差哪几个前置。',
    '建单前查重：对照本副本的在途编组任务与 taskResults 最近终态任务；命中时回执带 duplicate_suspect.candidates',
    '（id / title / phase / 命中词组依据），只提示、不拦截，创建照常成功。duplicate_check_threshold 缺省 4，',
    '标题词组每个 2 分、需求词组每个 1 分；传 null 关闭查重。taskResults 未挂或读取失败时只对照在途编组任务。',
    'labels 是可选的任务级标签（受控词表里的 <命名空间>:<名字>，四个命名空间 kind / lang / domain / skill；上限 ' + MAX_MISSION_LABELS + ' 个）：',
    '不在词表里 ⇒ unknown_label（先 stratix_label_define action=list 看有哪些）；标签让 UI 能按标签聚合任务，不用再 grep 标题。',
    '错误：invalid_arguments（title 为空或超长 / brief 段名非法或超长 / depends_on 超 32 条 / labels 不是数组或超上限）/',
    'unknown_label（标签不在受控词表里）/ mission_capacity_exceeded（可重试）/ illegal_transition。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      title: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_MISSION_TITLE_LEN,
        description: '任务标题。core 只校验非空，200 码点上限是 MCP 侧自设（防超长标题进状态广播）。',
      },
      units: {
        type: 'array',
        items: { type: 'string' },
        maxItems: MAX_SELECTION_SIZE,
        description:
          '指派的战场单位 id 列表（unit_character_ 前缀；用 stratix_registry 查 units 段）。' +
          '上限 256（MAX_SELECTION_SIZE）。传 character_ 前缀的**角色 id**也行：名册里唯一命中就自动映射成它的战场单位。',
      },
      auto_confirm: {
        type: 'boolean',
        default: true,
        description:
          'true = 内部完成建任务→指派→接单开工（落到 running）；false = 停在 pending 待确认（用 stratix_mission_confirm 放行）。',
      },
      priority: {
        type: 'string',
        enum: [...MISSION_PRIORITIES],
        default: DEFAULT_MISSION_PRIORITY,
        description: '任务优先级：P0 最高、P3 最低；缺省 P2。用于 stratix_mission_ready 排序。',
      },
      brief: {
        type: 'object',
        properties: {
          requirements: {
            type: 'string',
            maxLength: MAX_BRIEF_FIELD_LEN,
            description: '需求：要做什么（做什么算满足需求）。',
          },
          acceptance: {
            type: 'string',
            maxLength: MAX_BRIEF_FIELD_LEN,
            description: '验收标准：怎样算做完 —— 这条任务"算不算做完"的判据。',
          },
          deliverables: {
            type: 'string',
            maxLength: MAX_BRIEF_FIELD_LEN,
            description: '交付物：交什么出来（文件 / 报告 / 结论）。',
          },
          constraints: {
            type: 'string',
            maxLength: MAX_BRIEF_FIELD_LEN,
            description: '约束：不能碰什么 / 必须怎么做。',
          },
        },
        additionalProperties: false,
        description: '任务本身的结构化正文契约（四段皆可选；只记不校验，不会自动写进派单 prompt）。',
      },
      depends_on: {
        type: 'array',
        items: { type: 'string' },
        maxItems: MAX_MISSION_DEPENDENCIES,
        description:
          '前置编组任务 id 列表（上限 32）。前置未收尾时本任务不被允许确认（core 守门）。',
      },
      labels: {
        type: 'array',
        items: { type: 'string', minLength: 1, maxLength: 100 },
        maxItems: MAX_MISSION_LABELS,
        description:
          `任务级标签（可选）：受控词表里的 <命名空间>:<名字>（kind / lang / domain / skill 四种命名空间）。上限 ${MAX_MISSION_LABELS} 个；不在词表里 ⇒ unknown_label。`,
      },
      duplicate_check_threshold: {
        type: ['integer', 'null'],
        minimum: 1,
        default: DEFAULT_MISSION_DUPLICATE_THRESHOLD,
        description: '查重命中阈值，缺省 4；标题共享词组每个 2 分、需求共享词组每个 1 分。null = 不提示。',
      },
    },
    required: ['title'],
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'mission_capacity_exceeded', 'illegal_transition', 'internal_error'],
  readOnly: false,
  // 逐参数提示（mission_1797351184284_76）：units 传了对象数组这类**形状错**在 schema 门就被拒
  //   （到不了 handler），hint 里必须自带"该传什么"——否则派单方只看到"必须是字符串"，再烧一轮。
  argumentHints: {
    units:
      'units 的每一项都须为 unit_character_ 前缀的战场单位 id，可用 stratix_registry 查（查 units 段）；' +
      '传 character_ 前缀的角色 id 也会自动映射成它的战场单位',
  },
  handler: async (args, host) => {
    const title = requireString(args, 'title');
    if (countCodePoints(title) > MAX_MISSION_TITLE_LEN) {
      throw new McpToolError(
        'invalid_arguments',
        `title 超过 ${MAX_MISSION_TITLE_LEN} 码点上限`,
        { hint: '把标题写短一点（只写这件事是什么）' }
      );
    }
    const requestedUnits = optionalStringArray(args, 'units') ?? [];
    if (requestedUnits.length > MAX_SELECTION_SIZE) {
      throw new McpToolError(
        'invalid_arguments',
        `units 超过 ${MAX_SELECTION_SIZE} 条上限`,
        { hint: '拆成多条编组任务，或先收窄指派范围' }
      );
    }
    const autoConfirm = optionalBoolean(args, 'auto_confirm', true);
    const priority = optionalEnum(args, 'priority', MISSION_PRIORITIES) ?? DEFAULT_MISSION_PRIORITY;
    const brief = readBrief(args);
    const dependsOn = readDependsOn(args);
    // 标签在建档**之前**校验：不在词表里 ⇒ 直接拒收（这次调用一条编组任务都不建 —— 零副作用）。
    const labels = readMissionLabels(args, host);
    const duplicateCheckThreshold = args.duplicate_check_threshold === null
      ? null
      : optionalInteger(args, 'duplicate_check_threshold', { min: 1 })
        ?? DEFAULT_MISSION_DUPLICATE_THRESHOLD;

    const state = host.getWorldState();
    // ── units 入参解析（mission_1797351184284_76）──
    //   why 放在容量守门**之前**：形状/映射错是"入参不对"，比"名册满了"更该先说；
    //   两条都是**建档之前**的判定 ⇒ 失败零副作用（名册里一条都不多）。
    //   解析口径见 tools/unit-roster.ts：角色 id（character_ 前缀）唯一命中 ⇒ 映射成它的战场单位；
    //   解析不到 / 匹配到多个 ⇒ 明确拒绝并列出候选 id（不再静默落一条没人能确认的草稿）。
    const resolvedUnits = resolveUnitsArgument(state, requestedUnits);
    const assignedUnitIds = resolvedUnits.unitIds.slice();
    // ── 容量守门：与 core 的 createMission **同一把尺子**（照 task.ts 的 task_277 修法）──
    // why 口径必须与 core 一致（事故：2026-12-08 20:59，自动驾驶专用实例立不了单）：
    //   容量是「**在办编组任务**」的上限，不是「历史条数」的上限。终态历史由 core 在建单时
    //   腾位子（dropSettledMissions 只丢终态 done / cancelled，在办任务一条不丢）；
    //   前置守门若把终态历史也算进去，mission.create 命令根本发不到 core —— 而同一条命令
    //   经 world-sync 命令面发给 core 却能建成（core 丢掉最旧的终态历史腾位）
    //   ⇒ 自动驾驶发现缺口立不了单、板空也补不了单。
    //   判定积木与 core 逐条同源（scopeOf(state.activeInstanceId) → filterInstanceScope →
    //   dropSettledMissions(scoped, MAX_MISSIONS - 1) → kept.length >= MAX_MISSIONS 才算真满了），
    //   「什么算终态」不在这里另写一份（那份定义在 @stratix-rts/task-engine，经 core/mission 出口转出）。
    //   副本口径：上限是**每副本**的 —— 别的副本的编组任务不占本副本的位子（design §1.4 B4a）。
    const capacityScope = scopeOf(state.activeInstanceId);
    const scopedMissions = filterInstanceScope(state.missions ?? [], capacityScope);
    const keptMissions = dropSettledMissions(scopedMissions, MAX_MISSIONS - 1);
    if (keptMissions.length >= MAX_MISSIONS) {
      // lane_busy holder（@since task_1798470703170_16 · S3 T3 组 9）：拒收带 occupants ——
      //   谁占着编组执行位。occupants 形状取 core/mission 的 buildWipOccupancy（口径只有一份，
      //   governance.ts 看板同一份读数）：occupants[].id + 先行 mounted 摘要。
      const occupancy = buildWipOccupancy({
        missions: state.missions ?? [],
        tasks: state.tasks ?? [],
        instanceId: capacityScope,
      });
      throw new McpToolError(
        'mission_capacity_exceeded',
        `编组任务数已满（上限 ${MAX_MISSIONS}），全是在办任务，腾不出位置`,
        {
          hint: '等在办编组任务收尾后重试',
          details: {
            occupants: occupancy.occupants.slice(0, 20).map((occupant) => ({
              id: occupant.id,
              phase: occupant.phase,
              mounted_total: occupant.tasks.length,
              active_tasks: occupant.active_task_ids.length,
            })),
          },
        }
      );
    }

    // ⓪ 先验后建（@since v3.7，task_126）：能判失败的判定全部前置到**建档之前** ——
    //    "auto_confirm=true 但有效名单为空"在建档前就能判：core 建档时会剔掉不存在的单位 id
    //    （reconcileAssignedUnits），名单被剔空 → 任务只会停在 draft → 确认必被 core 拒绝。
    //    此前这条失败发生在建档**之后**：draft 已经落在名册里（孤儿），而错误回执又不带
    //    mission_id —— 调用方既不知道自己留下了什么，更谈不上清理（评估报告 N2）。
    //    前置到建档前 → 失败**零副作用**：名册里一条都不多。
    if (autoConfirm) {
      const effectiveUnits = reconcileAssignedUnits(
        assignedUnitIds,
        state.units.map((unit) => unit.id)
      );
      if (effectiveUnits.length === 0) {
        throw new McpToolError(
          'illegal_transition',
          `编组任务「${title}」没能建成：${describeEmptyRoster(assignedUnitIds)} —— ` +
            `建了也接不了单（本次调用没有建出任何编组任务）`,
          {
            hint:
              '用 stratix_registry 查战场单位 id 后重试；只想先立一条待指派的草稿就传 auto_confirm=false',
          }
        );
      }
    }

    const recentDelivered = duplicateCheckThreshold === null
      ? []
      : await readRecentDuplicateTasks(host, state.activeInstanceId);
    const duplicateCandidates = duplicateCheckThreshold === null ? [] : findMissionDuplicates({
      title,
      requirementText: briefRequirementText(brief),
      missions: scopedMissions.map((item) => ({
        id: item.id,
        title: item.title,
        phase: item.phase,
        requirementText: briefRequirementText(item.brief),
      })),
      recentDelivered,
      threshold: duplicateCheckThreshold,
    });

    // ① 建任务 —— 只发命令，落库与相位由 core 裁决（core 会自行对账名单：去重、剔未知单位）。
    //    brief / dependsOn 原样透传：归一（trim / 丢空段 / 去重 / 丢自依赖）在 core 的 machine.ts 里做，
    //    MCP 不另写一份规则。
    //    ★ 认领纪律（task_1797429837692_5 · 事故 2026-12-16 21:58）：「认领自己建的那条」的差集
    //      基准必须是**派发前一刻现读**的世界态，且这次现读 → 派发 → 认领的再读之间**不得插入
    //      任何 await**。旧实现拿 handler 开头那份 state 做基准，而上面 readRecentDuplicateTasks
    //      是真实异步 IO —— 并发的多条 create 共享同一份旧快照，每一路都把别人先落地的那条
    //      认成自己建的：多条回执同一个 mission_id、其余被静默吞掉。
    //      why 现读即安全：dispatchCommand 是同步直调（mitt 总线 → runtime 同步消费 → manager
    //      在同一调用栈里落库），「现读 → 派发 → 再读」全程无 await ⇒ 原子窗口，别的请求
    //      插不进这个窗口。
    const beforeIds = new Set((host.getWorldState().missions ?? []).map((mission) => mission.id));
    host.dispatchCommand({
      type: 'mission.create',
      title,
      unitIds: assignedUnitIds,
      priority,
      ...(brief ? { brief } : {}),
      ...(dependsOn ? { dependsOn } : {}),
    });

    // 认领的再读同样现读、同步（与上面 beforeIds 之间只有同步派发，无 await —— 见认领纪律）。
    const created = (host.getWorldState().missions ?? []).find(
      (mission) => !beforeIds.has(mission.id)
    );
    if (!created) {
      throw new McpToolError(
        'internal_error',
        '编组任务未落地：本进程没有 core 运行时接管这条命令',
        { hint: '确认 Stratix 运行时在本进程已启动后再建任务' }
      );
    }

    // ② 指派 —— 用 core 对账后的名单再指一次（同一批人 = 无实质变更，不产生多余广播）。
    //    名单为空时这一步是空转（草稿任务本来就没有编组），仍然发出来是为了走同一条命令路径。
    host.dispatchCommand({
      type: 'mission.assign',
      missionId: created.id,
      unitIds: [...created.unitIds],
    });

    // ③ 接单开工 —— accept 在 core 内部合并 decide + start，落点即 running。
    //    需求门依赖（task_1797091811197_5）：门没过 ⇒ **不派 confirm**（零副作用地停在 pending）。
    //    why 工具层自己判：core 的 confirm 守门只认普通依赖（cancelled 算满足），
    //    不认识需求门（门真相在账本里）—— 真机证据 2026-12-08 10:41：门那条被 core 打成 cancelled 后，
    //    依赖它的实施子任务立刻可确认（confirmed=true / phase=running / blocked_by=None），G0 形同虚设。
    const gateOptions = gateDependencyOptions(host, [created]);
    const gateBlockers = autoConfirm
      ? unsatisfiedGateDependencies(created, host.getWorldState().missions ?? [], gateOptions)
      : [];
    if (autoConfirm && gateBlockers.length === 0) {
      host.dispatchCommand({
        type: 'mission.confirm',
        missionId: created.id,
        decision: 'accept',
      });
    }

    const finalState = host.getWorldState();
    const mission = (finalState.missions ?? []).find((item) => item.id === created.id);
    if (!mission) {
      throw new McpToolError('internal_error', '编组任务在操作过程中消失了（不应发生）', {
        hint: '查服务端日志确认 core 运行时是否异常',
      });
    }

    // 依赖未满足时 core 会拒绝 confirm（任务停在 pending）—— 这**不是失败**：任务已建成，
    // 只是还不能开工。判定用 core 的同一份函数（findMissingDependencies），不在这里另写依赖规则
    // （core 守门与 HUD 展示共用一份口径，MCP 抄第三份必然漂移）。
    // 需求门依赖按门判据算（门没过 ⇒ 不算满足）：门依赖 id / kind 从账本读（gateDependencyOptions）。
    const missingDependencies =
      autoConfirm && mission.phase === 'pending'
        ? findMissingDependencies(mission, finalState.missions ?? [], gateOptions)
        : [];

    if (autoConfirm && mission.phase !== 'running' && missingDependencies.length === 0) {
      // 建档之后才发现没能开工 —— **回滚**（@since v3.7，task_126）：把刚建的这条撤下，
      //   不在名册里留孤儿（评估报告 N2）。撤不掉（已开工 / 终态）时把 mission_id 报出去 ——
      //   调用方据此自己收尾，不用猜自己留下了什么。
      const rolledBack = rollbackMission(host, mission.id);
      throw new McpToolError(
        'illegal_transition',
        `编组任务「${title}」没能进入 running（当前 ${mission.phase} 相位）；` +
          (rolledBack
            ? `已回滚撤下这条任务（mission_id=${mission.id}），名册里不留孤儿`
            : `这条任务仍在名册里（mission_id=${mission.id}），请用 stratix_mission_cancel 撤掉`),
        {
          hint:
            '有效名单为空（单位 id 不存在）时无法接单开工 —— 用 stratix_registry 查战场单位 id 后重试，' +
            '或改传 auto_confirm=false 先立一条待指派的草稿任务',
        }
      );
    }

    // 标签落元数据账本（@since mission_1797126419047_14 R2）：编组任务的标签**没有 core 侧通道**
    //   （mission.create 命令只带 priority / brief / dependsOn），所以走工具层的文件面账本。
    //   why 不碰相位：标签是**非相位**字段，改它不该惊动状态机。
    if (labels && labels.length > 0) {
      writeMissionMetadata(requireDataDir(host), { [mission.id]: { labels: [...labels] } });
    }

    // dropped_units：请求的去重名单 − core 实际采纳的名单（core 静默剔除了不存在的单位）。
    const droppedUnits = countUnique(assignedUnitIds) - mission.unitIds.length;

    return toToolResult({
      ok: true,
      data: {
        mission_id: mission.id,
        title: mission.title,
        phase: mission.phase,
        priority: missionPriorityOf(mission),
        // auto_confirm **是否真的生效**（落到 running 才算生效）：依赖未满足时 core 拒绝了 confirm，
        // 这时它是 false —— 不糊报"已自动开工"。
        auto_confirm_applied: autoConfirm && mission.phase === 'running',
        units: mission.unitIds.map((unitId) => ({
          id: unitId,
          name: unitName(finalState, unitId),
        })),
        dropped_units: droppedUnits,
        // 映射说明（审计面，mission_1797351184284_76）：传了角色 id、工具把它映射成战场单位时，
        //   逐条记下"给了什么 → 映射成什么 → 对应哪个角色"—— 事后查"这条单到底派给了谁"不用猜。
        //   没发生映射就不出这个键（与既有回执同款口径：没发生的事不占位）。
        ...(resolvedUnits.mapped.length > 0 ? {
          units_mapped: resolvedUnits.mapped.map((mapping) => ({
            from: mapping.from,
            to: mapping.to,
            character_id: mapping.character_id,
            character_name: mapping.character_name,
          })),
        } : {}),
        created_at: mission.createdAt,
        // 标签回显（建单带了就回 —— 与 status 的读回面一致）。
        ...(labels && labels.length > 0 ? { labels: [...labels] } : {}),
        // brief 只回"记了哪几段"（段名列表）—— 正文是调用方刚发来的，原样回灌是浪费上下文（§1.4）。
        ...(mission.brief ? { brief_fields: Object.keys(mission.brief) } : {}),
        // depends_on 回**core 实际记下的**那一份（归一后：去重 / 丢自依赖 / 截断到 32）。
        ...(mission.dependsOn ? { depends_on: [...mission.dependsOn] } : {}),
        // 还差哪几个前置（只在 confirm 被依赖守门拒绝时出现）。
        ...(missingDependencies.length > 0 ? { blocked_by_dependencies: missingDependencies } : {}),
        // 门没过时另报门的事实（门 id / 种类 / 当前相位）—— 前置清单里只有一个 id，
        //   光看 id 不知道"卡在门上"还是"卡在普通前置上"。
        ...(gateBlockers.length > 0 ? { blocked_by_gates: gateBlockers.map(gateBlockerOut) } : {}),
        ...(duplicateCandidates.length > 0 ? {
          duplicate_suspect: {
            candidates: duplicateCandidates.map((candidate) => ({
              mission_id: candidate.id,
              title: candidate.title,
              phase: candidate.phase,
              evidence: candidate.evidence,
            })),
          },
        } : {}),
        next:
          missingDependencies.length > 0
            ? {
                tool: 'stratix_mission_status',
                args: { mission_id: mission.id },
                hint:
                  gateBlockers.length > 0
                    ? `需求门没过（${gateBlockers.map((blocker) => `${blocker.id} 当前相位 ${blocker.phase ?? 'unknown'}`).join('；')}）：` +
                      '重派问初任务或新建门任务，门收尾（done）后再用 stratix_mission_confirm 放行这条'
                    : '前置任务收尾后用 stratix_mission_confirm 放行这条（依赖未满足时确认会被 core 拒绝）',
              }
            : {
                tool: 'stratix_task_assign',
                args: { mission_id: mission.id },
                hint: '派具体任务时带上 mission_id，任务终态会自动回报到这条编组任务',
              },
        poll: {
          tool: 'stratix_mission_status',
          args: { mission_id: mission.id },
        },
      },
    });
  },
};

/**
 * `stratix_mission_decompose` —— 把一条既有编组任务一次拆解成 2–6 个带完整 brief 与依赖 DAG
 *   的子任务（task_201_03；core 侧的原子拆解命令由 task_201_02 交付）。
 *
 * why 只发一条命令：拆解的合同校验、DAG 判定、物化、每副本容量与原子写入**全部**在 core
 *   （manager.decomposeMission → @stratix-rts/task-engine 的 validate / materialize 纯函数）——
 *   MCP 在这里重写任何一条规则都会造出第二份真相（§3.1 投影而非新功能层）。
 *   dispatch 前的领域预校验调的是**同一份**包纯函数（validateMissionDecomposition），
 *   只为把"不可能合法"的合同挡在零副作用处，规则本身没有第二份。
 */
export const missionDecomposeTool: ToolSpec = {
  name: 'stratix_mission_decompose',
  domain: 'mission',
  verb: 'decompose',
  // 清单位次：mission 域聚拢，排在 create（5）与 status（6）之间。
  order: 5.5,
  description: [
    '把一条既有编组任务（mission）一次拆解成 2–6 个带完整 brief 与依赖关系（DAG）的子任务 —— 父子树一次原子落库，不产生半棵树。',
    '何时用：父任务太大、要拆成几个先后相依的小任务分头去做（先研究、再实现、再验收）。',
    '何时不用：任务还没建 —— 用 stratix_mission_create；只想看已有子任务与聚合进度 —— 用 stratix_mission_status（单条模式回 parent / children / decomposition / aggregation）；一条独立小任务直接 stratix_mission_create 即可，不必拆。',
    '边界：mission_id 必须指向既存、未收尾、且没拆解过的编组任务（终态拒绝、拆过拒绝）；children 2–6 条，每条 key（≤64 码点、本次拆解内唯一）/ title（≤200 码点）/ brief 四段（requirements / acceptance / deliverables / constraints，每段必填、≤500 码点）必填，units（不传 = 继承父任务的单位；传 [] = 待指派草稿）/ priority（P0–P3，缺省继承父任务）/ instance_id（缺省继承父任务）/ depends_on_keys（≤5 条，只能引用本次拆解内的其他 key，禁止自依赖 / 重复 / 成环）可选；未知字段一律拒绝（不在 MCP 静默去重或截断依赖）。',
    '需求门：children[i].gate 把子任务登记成需求门（requirement-clarify 需求澄清 / requirement-match 需求对照），由需求守门角色把关；门没过时这条编组任务不会被角色任务 completed 自动推进到待复核（awaiting_review），也不能用 stratix_mission_complete 人工关单。本进程没有需求门账本（stdio 等宿主）时带 gate 的拆解在派发前被拒。',
    '合同与 DAG 在派发命令前用 core 同一份纯函数预校验（不合法回 invalid_arguments，零副作用）；实际落库只经 mission.decompose 命令由 core 原子裁决 —— 子任务**没传 units ⇒ 继承父任务的 units 并落 pending**（与 priority / instance_id 的缺省继承同一口径；父任务自己没有单位时仍是 draft），显式 units: [] ⇒ 待指派草稿（draft），留给确实想先拆后点的调用方；**不擅自 confirm**，用 stratix_mission_confirm 放行、stratix_mission_cancel 撤掉。',
    '拆解后父任务带上拆解审计记录（decomposition），它的收尾要等全部子任务 done（父聚合验收门）；已拆解的父任务不再出现在 stratix_mission_ready 的就绪队列里（活已分给子任务，它只做聚合验收）。回执的 dependency_edges 方向：from = 依赖方子任务（被阻塞的一方），to = 它的前置子任务（要先完成的一方）。',
    '每个子任务回执带 tokenEstimate（历史同类编组 token 中位数档、样本数与来源 mission_id；无读口或无同类样本为 unknown）。token_budget_threshold 缺省 200000，预估总量超阈值时首次 confirm 停在 confirmed 并返回确认指引，父会话再次显式 confirm 才开工；传 null 关闭确认闸。',
    '错误：mission_not_found（父任务不存在）/ mission_terminal（父任务已收尾）/ illegal_transition（父任务已拆解过，或 core 拒绝了这次拆解）/',
    'mission_capacity_exceeded（子任务归属副本的编组任务数已满，可重试）/ invalid_arguments（children 数量、key / title / brief / depends_on_keys / gate 的形状长度或取值非法，或依赖 DAG 不合法）/ internal_error（命令没人接管，未落地；或有子任务要挂需求门而本进程没有需求门账本）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      mission_id: {
        type: 'string',
        minLength: 1,
        description: '要拆解的既有父编组任务 id（见 stratix_mission_status）。',
      },
      children: {
        type: 'array',
        minItems: MIN_DECOMPOSE_CHILDREN,
        items: {
          type: 'object',
          properties: {
            key: {
              type: 'string',
              minLength: 1,
              maxLength: MAX_DECOMPOSE_KEY_LEN,
              description:
                '客户端 key：本次拆解内稳定且唯一（≤64 码点），依赖用它互相引用，落库后进父任务的 decomposition 审计记录。',
            },
            title: {
              type: 'string',
              minLength: 1,
              maxLength: MAX_MISSION_TITLE_LEN,
              description: '子任务标题（≤200 码点，与 stratix_mission_create 同一上限）。',
            },
            units: {
              type: 'array',
              items: { type: 'string' },
              maxItems: MAX_SELECTION_SIZE,
              description:
                '指派的战场单位 id 列表（可选，上限 256）。不传 = 继承父任务的 units，子任务落在 pending 待确认；传 [] = 待指派草稿（draft）。不存在的单位 id 由 core 按既有口径静默剔除并在 dropped_units 里报数。',
            },
            priority: {
              type: 'string',
              enum: [...MISSION_PRIORITIES],
              description: '子任务优先级 P0–P3；缺省继承父任务的 priority。',
            },
            instance_id: {
              type: 'string',
              maxLength: MAX_DECOMPOSE_INSTANCE_LEN,
              description: '子任务归属副本 id（可选，≤128 码点）；缺省继承父任务的副本归属。',
            },
            brief: {
              type: 'object',
              properties: {
                requirements: {
                  type: 'string',
                  minLength: 1,
                  maxLength: MAX_BRIEF_FIELD_LEN,
                  description: '需求：要做什么（必填，≤500 码点）。',
                },
                acceptance: {
                  type: 'string',
                  minLength: 1,
                  maxLength: MAX_BRIEF_FIELD_LEN,
                  description: '验收标准：怎样算做完（必填，≤500 码点）。',
                },
                deliverables: {
                  type: 'string',
                  minLength: 1,
                  maxLength: MAX_BRIEF_FIELD_LEN,
                  description: '交付物：交什么出来（必填，≤500 码点）。',
                },
                constraints: {
                  type: 'string',
                  minLength: 1,
                  maxLength: MAX_BRIEF_FIELD_LEN,
                  description: '约束：不能碰什么 / 必须怎么做（必填，≤500 码点）。',
                },
              },
              required: ['requirements', 'acceptance', 'deliverables', 'constraints'],
              additionalProperties: false,
              description:
                '子任务的结构化正文契约 —— 四段**全部必填**（拆出来的子任务必须自带完整合同，空段拒绝）。',
            },
            depends_on_keys: {
              type: 'array',
              items: { type: 'string', minLength: 1, maxLength: MAX_DECOMPOSE_KEY_LEN },
              maxItems: MAX_DECOMPOSE_DEPS_PER_CHILD,
              description:
                '前置兄弟任务的 key 列表（可选，≤5 条）。只能引用本次拆解内的其他 key；自依赖 / 重复 / 引用拆解外的 key / 成环一律拒绝。落库时映射成真实子任务 mission id 写进 dependsOn。',
            },
            gate: {
              type: 'string',
              enum: [...REQUIREMENT_GATE_KINDS],
              description:
                '把这条子任务登记成需求门（可选）：requirement-clarify 需求澄清（开工前）/ requirement-match 需求对照（交付后），由需求守门角色把关。门没过时这条编组任务不会被角色任务 completed 自动推进到待复核（awaiting_review）。',
            },
          },
          required: ['key', 'title', 'brief'],
          additionalProperties: false,
        },
        maxItems: MAX_DECOMPOSITION_CHILDREN,
        description:
          '子任务计划（2–6 条，按输入顺序落库与返回；schema 声明 minItems/maxItems 与运行期同一把尺 —— 非法即 invalid_arguments，零副作用）。',
      },
      token_budget_threshold: {
        type: ['integer', 'null'],
        minimum: 1,
        default: DEFAULT_MISSION_TOKEN_BUDGET_TOKENS,
        description: '编组预估总 token 的确认阈值，缺省 200000；null = 不启用确认闸。',
      },
    },
    required: ['mission_id', 'children'],
    additionalProperties: false,
  },
  errors: [
    'mission_not_found',
    'mission_terminal',
    'illegal_transition',
    'mission_capacity_exceeded',
    'invalid_arguments',
    'internal_error',
  ],
  readOnly: false,
  handler: async (args, host) => {
    // 顶层 / 嵌套未知字段拒绝（task_201_03 引入局部词表、task_201_06 收敛）：统一 schema 门
    //    （mcp/validation.ts，registry.ts 注册时包装）按本工具 inputSchema 递归执行
    //    additionalProperties: false —— 顶层、children 条目、children[i].brief 三层的未知字段
    //    都在 handler 之前拒收（invalid_arguments、零副作用），这里不再保留第二份词表。
    const missionId = requireString(args, 'mission_id');
    const tokenBudgetThreshold = args.token_budget_threshold === null
      ? null
      : optionalInteger(args, 'token_budget_threshold', { min: 1 })
        ?? DEFAULT_MISSION_TOKEN_BUDGET_TOKENS;
    // ① 入参形状：key / title / brief / 依赖列表的形状与长度在这里判，非法即
    //    invalid_arguments —— 此时一条命令都没发（零副作用），名册里不会多出任何东西。
    const children = readDecomposeChildren(args);

    // ② 父任务的存在性与状态：存在性是查出来的（不在状态里就是 not-found）；
    //    终态与"已拆解过"是 core 口径的快筛（isTerminalPhase / decomposition 记录，
    //    与 core 的 materializeMissionDecomposition 同一判据的字面读数，不是第二套规则）。
    const state = host.getWorldState();
    const parent = (state.missions ?? []).find((item) => item.id === missionId);
    if (!parent) {
      throw new McpToolError('mission_not_found', `编组任务「${missionId}」不存在`, {
        hint: '用 stratix_mission_status 列出编组任务，确认要拆解的父任务 id',
      });
    }
    if (isTerminalPhase(parent.phase)) {
      throw new McpToolError(
        'mission_terminal',
        `编组任务「${parent.title}」已收尾（${parent.phase} 相位），不能再拆解`,
        { hint: '终态任务不改写历史；要继续就把这些活建成新的编组任务（stratix_mission_create）' }
      );
    }
    if (parent.decomposition) {
      throw new McpToolError(
        'illegal_transition',
        `编组任务「${parent.title}」已拆解过（${parent.decomposition.children.length} 个子任务），不能重复拆解`,
        {
          hint:
            '一次拆解不可重复；用 stratix_mission_status 查看这条父任务的 decomposition 与 children 段，在既有子任务上继续推进',
        }
      );
    }

    // ③ 领域预校验 —— 调包/core 统一出口的**同一份**纯函数（validateMissionDecomposition，
    //    core 落库前跑的也是它）：key 唯一性、依赖引用、成环等规则不在这里重写。
    //    不合法 → invalid_arguments，仍然是零副作用（一条命令都没发）。
    const validation = validateMissionDecomposition(children.map((child) => child.spec));
    if (!validation.ok) {
      throw new McpToolError(
        'invalid_arguments',
        `拆解计划不合法：${validation.issues.map(describeDecomposeIssue).join('；')}`,
        {
          hint:
            '按上面逐条修正 children 后重试：key 本次拆解内唯一、brief 四段齐全、依赖只能引用本次拆解内的其他 key 且不能成环',
        }
      );
    }

    const historyPort = host as McpHost & MissionTokenHistoryPort;
    let history: readonly MissionTokenHistorySample[] = [];
    let historyUnavailableReason: string | null = null;
    if (!historyPort.readMissionTokenHistory) {
      historyUnavailableReason = 'token-history-reader-unavailable';
    } else {
      try {
        history = await historyPort.readMissionTokenHistory();
      } catch {
        historyUnavailableReason = 'token-history-read-failed';
      }
    }
    const estimateByKey = new Map<string, MissionTokenEstimate>(
      children.map((child) => [
        child.spec.key,
        historyUnavailableReason
          ? unknownMissionTokenEstimate(child.spec.title, historyUnavailableReason)
          : estimateMissionTokens(child.spec.title, history),
      ])
    );
    const estimatedTotalTokens = children.reduce(
      (sum, child) => sum + (estimateByKey.get(child.spec.key)?.medianTokens ?? 0),
      0
    );
    const unknownEstimates = children.filter(
      (child) => estimateByKey.get(child.spec.key)?.tier === 'unknown'
    ).length;
    const tokenBudget: MissionTokenBudget | undefined = tokenBudgetThreshold === null
      ? undefined
      : {
          estimatedTotalTokens,
          thresholdTokens: tokenBudgetThreshold,
          unknownEstimates,
        };

    // ③½ 需求门可用性（mission_1796617749310_16 R2）：有子任务要挂门而本进程没有需求门账本 ⇒ 派发前拒绝。
    //    why 必须在派发之前：拆解由 core 原子落库、登记门是另一步 —— 等拆完才发现没地方登记，
    //    留下的就是一棵挂不上门的树（门没登记 = 这条子任务完成后会照常推进到待复核，守门形同虚设）。
    const gateByKey = new Map<string, RequirementGateKind>(
      children.flatMap((child) => (child.gate ? [[child.spec.key, child.gate] as const] : []))
    );
    const requirementGates = host.requirementGates;
    if (gateByKey.size > 0 && !requirementGates) {
      // 错误码的自裁（R2）：合同点名的专用码 requirement_gate_unavailable 还没进错误码目录
      //   （src/stratix-gateway/mcp/envelope.ts 的 MCP_ERROR_CATALOG，不在本单写范围；目录缺项时
      //   McpToolError 构造会直接崩成 -32603）。先按「数据面端口未接」的既有口径报 internal_error，
      //   与 contextFile / sendChatRound / readSessions 未接同一报法；详见 reports/weak-model/mission_wenchu_r2.md。
      throw new McpToolError(
        'internal_error',
        '本进程没有需求门账本（未接 dataDir 的宿主），登记不了 children[i].gate；拆解未执行',
        {
          hint: '去掉 children 条目里的 gate，或改走与 service 同进程的 HTTP /mcp 端点（那里有需求门账本）',
        }
      );
    }

    // ④ 拆解 —— 只发一条 mission.decompose 命令，落库、容量与原子性由 core 裁决。
    //    派发前记下既有通知的 id：core 的拒绝走 Notice（同步落库），回执据此分辨
    //    "命令没人接管"与"core 拒绝"，绝不把"命令后状态没变"当成功。
    const noticeIdsBefore = new Set((state.notices ?? []).map((notice) => notice.id));
    host.dispatchCommand({
      type: 'mission.decompose',
      missionId,
      specs: children.map((child) => ({
        ...child.spec,
        tokenEstimate: estimateByKey.get(child.spec.key),
        ...(tokenBudget ? { tokenBudget } : {}),
      })),
    });

    const afterState = host.getWorldState();
    const after = (afterState.missions ?? []).find((item) => item.id === missionId);
    if (!after) {
      throw new McpToolError('internal_error', '编组任务在拆解过程中消失了（不应发生）', {
        hint: '查服务端日志确认 core 运行时是否异常',
      });
    }
    if (!after.decomposition) {
      // 命令之后父任务没有拆解审计记录 = 没落成。区分两种情况：
      //   a) core 拒绝（容量 / 撞 id 等 —— 同步落了一条 warn Notice）→ 把真实文案报出去；
      //   b) 一条新 Notice 都没有 = 命令没人接管 → 与 stratix_mission_create 同一口径的
      //      internal_error（明说"没落地"，绝不假装拆成功）。
      const rejection = (afterState.notices ?? []).find(
        (notice) => !noticeIdsBefore.has(notice.id) && notice.level === 'warn'
      );
      if (!rejection) {
        throw new McpToolError('internal_error', '拆解未落地：本进程没有 core 运行时接管这条命令', {
          hint: '确认 Stratix 运行时在本进程已启动后再拆解',
        });
      }
      if (rejection.text.includes('任务数已达上限')) {
        throw new McpToolError('mission_capacity_exceeded', rejection.text, {
          retryable: true,
          hint: '子任务归属副本的在办编组任务收尾（或撤掉悬空任务）后重试',
        });
      }
      throw new McpToolError('illegal_transition', `拆解被 core 拒绝：${rejection.text}`, {
        hint: '用 stratix_mission_status 查看父任务当前状态，修正拆解计划后再试',
      });
    }

    // ⑤ 成功投影：按审计记录顺序（= 输入顺序）回子任务，依赖边由 core 实际落库的
    //    dependsOn（真实 mission id）投影 —— 不从入参反推，状态里有什么才回什么。
    const record = after.decomposition;
    const childById = new Map((afterState.missions ?? []).map((item) => [item.id, item]));
    const resolved = record.children.map((childRecord) => {
      const child = childById.get(childRecord.missionId);
      if (!child) {
        throw new McpToolError(
          'internal_error',
          `拆解声明的子任务「${childRecord.missionId}」没有落地（不应发生）`,
          { hint: '查服务端日志确认 core 运行时是否异常' }
        );
      }
      return { childRecord, child };
    });

    // ⑤½ 需求门登记（mission_1796617749310_16 R2）：拆解已落地，带 gate 的子任务按**真实 id** 登记进账本
    //    （parent = 父任务，副本 = core 实际落库的归属）。登记是拆解之后的另一步、不回滚拆解：
    //    冲突 ⇒ internal_error，如实说清「树已落地、门没挂上」。
    const gates = resolved.flatMap(({ childRecord, child }) => {
      const kind = gateByKey.get(childRecord.key);
      if (!kind) return [];
      const registered = requirementGates?.register({
        missionId: child.id,
        kind,
        parentMissionId: after.id,
        instanceId: child.instanceId ?? null,
      });
      if (!registered) {
        throw new McpToolError(
          'internal_error',
          `需求门登记冲突：子任务「${child.title}」（${child.id}）没能登记成 ${kind} 的需求门 —— 拆解已落地，门没挂上`,
          {
            hint:
              '用 stratix_copilot_status 的 requirement_gates 段核对这条编组任务现有的门；门没挂上的子任务完成后会照常推进到待复核',
          }
        );
      }
      return [{ key: childRecord.key, mission_id: child.id, kind }];
    });

    const childrenOut = resolved.map(({ childRecord, child }) => ({
      key: childRecord.key,
      mission_id: child.id,
      title: child.title,
      phase: child.phase,
      depends_on: [...(child.dependsOn ?? [])],
      unit_ids: [...child.unitIds],
      instance_id: child.instanceId ?? null,
      tokenEstimate: child.tokenEstimate ?? unknownMissionTokenEstimate(
        child.title,
        'token-estimate-not-materialized'
      ),
      // 带门的条目多一个 gate 字段（没挂门的条目不出现这个键）。
      ...requirementGateField(gateByKey.get(childRecord.key)),
    }));
    // 依赖边：from = 依赖方（被阻塞的子任务），to = 它的前置（要先完成的子任务）。
    const dependencyEdges = childrenOut.flatMap((child) =>
      child.depends_on.map((to) => ({ from: child.mission_id, to }))
    );
    // 请求名单 − core 实际采纳名单（core 对账剔除了不存在的单位 id），与 create 的 dropped 同口径。
    // 没传 units 的子任务按继承来源（拆解前父任务的名单）对账 —— core 的 dropped 也是按这份名单算的。
    const droppedUnits = children.reduce((sum, child, index) => {
      const requested = child.requestedUnits ?? parent.unitIds;
      return sum + Math.max(0, countUnique(requested) - resolved[index].child.unitIds.length);
    }, 0);

    return toToolResult({
      ok: true,
      data: {
        parent_id: after.id,
        parent_phase: after.phase,
        children: childrenOut,
        decomposition: {
          at: record.at,
          children: record.children.map((childRecord) => ({
            key: childRecord.key,
            mission_id: childRecord.missionId,
          })),
        },
        dependency_edges: dependencyEdges,
        dropped_units: droppedUnits,
        token_budget: {
          tier: unknownEstimates > 0 ? 'unknown' : missionTokenTier(estimatedTotalTokens),
          estimated_total_tokens: estimatedTotalTokens,
          threshold_tokens: tokenBudgetThreshold,
          unknown_estimates: unknownEstimates,
        },
        // 需求门（R2）：本次登记成需求门的子任务（没有门时为空数组）。
        gates,
        poll: {
          tool: 'stratix_mission_status',
          args: { mission_id: after.id },
        },
      },
    });
  },
};


/* ═══════════════════════════════════════════════════════════════════════════
 * 方案双轨（mission_1797187170991_66）
 *
 * 「方案双轨」= 派单方把**同一份方案需求**同时派给 ≥2 个**不同 agentKind** 的角色独立解题，
 * 副驾对比两份交付做语义合成，逐条记录采纳了谁的、没采纳谁的、为什么，全程可审计可回放。
 *
 * 本单交付**机制**：双轨派生（写）、合成记录落盘与审计（写）。
 * **语义合成本身是模型活** —— 两件工具只做确定性的事：校验入参、落库、落盘、留痕。
 * ═══════════════════════════════════════════════════════════════════════════ */

/** 双轨派生的轨道数下限 / 上限（MCP 侧自设，与 core 的 dualtrack.ts 同值）。 */
const DUALTRACK_MIN_TRACKS = 2;
const DUALTRACK_MAX_TRACKS = 3;
/** 合成结论条数上限（合成记录随文件落盘，条数要有界）。 */
const MAX_DUALTRACK_SECTIONS = 64;
/** 议题标题的码点上限。 */
const MAX_DUALTRACK_TOPIC_LEN = 200;
/** 总裁决 / 异议文本的码点上限。 */
const MAX_DUALTRACK_TEXT_LEN = 2000;

/**
 * 双轨派生的入参读取（形状与长度；领域规则归 core 的纯函数）。
 *
 * why 不在这里判「agentKind 是否互异」：那是**领域规则**，唯一权威在 core 的
 * `validateDualTrackTracks`（同一份纯函数，core 落库前跑的也是它）——
 * 工具层再写一份必然漂移（拆解工具的同一纪律）。
 */
function readDualTrackTracks(args: Readonly<Record<string, unknown>>): DualTrackTrackSpec[] {
  const raw = args['tracks'];
  if (!Array.isArray(raw)) {
    throw new McpToolError('invalid_arguments', '参数 tracks 必须是数组', {
      hint: `tracks 传 ${DUALTRACK_MIN_TRACKS}–${DUALTRACK_MAX_TRACKS} 条轨道，每条含 character_id 与 label`,
    });
  }
  if (raw.length < DUALTRACK_MIN_TRACKS || raw.length > DUALTRACK_MAX_TRACKS) {
    throw new McpToolError(
      'invalid_arguments',
      `tracks 需要 ${DUALTRACK_MIN_TRACKS}–${DUALTRACK_MAX_TRACKS} 条轨道（收到 ${raw.length} 条）`,
      {
        hint: '双轨至少两条、至多三条；两条必须是**不同模型族**（agentKind 互异），否则合成没有可比性',
      }
    );
  }
  return raw.map((item, index) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new McpToolError('invalid_arguments', `参数 tracks[${index}] 必须是对象`);
    }
    const entry = item as Readonly<Record<string, unknown>>;
    const characterId = requireStringAt(entry, 'character_id', `tracks[${index}].character_id`);
    const label = requireStringAt(entry, 'label', `tracks[${index}].label`);
    if (countCodePoints(label) > DUALTRACK_LABEL_MAX_CODE_POINTS) {
      throw new McpToolError(
        'invalid_arguments',
        `参数 tracks[${index}].label 超过 ${DUALTRACK_LABEL_MAX_CODE_POINTS} 码点上限`,
        { hint: '标签是短名（如 架构师 / 实现者），写短一点' }
      );
    }
    return { characterId, label };
  });
}

/**
 * `stratix_mission_dualtrack` —— 把**同一份方案需求**同时派给 2–3 个不同模型族的角色独立解题。
 *
 * why 走 core 的写面端口而不是自己写状态：原子性（任一轨道建不出来就整体回滚、不留半棵树）、
 * 单位占用纪律与 Notice 口径全在 core 的 mission manager 里 —— 工具层重写一遍就是第二份真相。
 */
export const missionDualTrackTool: ToolSpec = {
  name: 'stratix_mission_dualtrack',
  domain: 'mission',
  verb: 'dualtrack',
  // 清单位次：mission 域聚拢，排序位紧跟 stratix_mission_decompose（5.5），在 mission_status（6）之前。
  order: 5.6,
  description: [
    '把**同一份方案需求**同时派给 2–3 个**不同 agentKind** 的角色独立解题（每条解法线 = 一条轨道）—— 一次原子落库，N 条轨道子任务要么全建出来、要么一条都不建。',
    '何时用：一份方案有两种以上值得比的解法（架构 vs 实现、不同模型族的两种思路）—— 双轨拿两份独立交付，副驾对比后合成一份总裁决，全程留痕可回放。',
    '何时不用：一条独立小任务 —— 用 stratix_mission_create；把一条大任务拆成有先后依赖的小任务 —— 用 stratix_mission_decompose（拆解有依赖、双轨无依赖且必须互不同族）；只是查已有双轨的状态 —— 用 stratix_mission_status。',
    '边界：mission_id 必须指向既存、未收尾、且还没被双轨派生过的编组任务；tracks 2–3 条，每条 character_id（角色必须在册、且已绑定 agent 种类）+ label（本次派生内唯一，≤32 码点）；brief 是**共享**方案的四段合同（requirements / acceptance / deliverables / constraints，每段必填、≤500 码点）—— 四段是两条轨道的同一份需求，缺一段就不可比对。',
    '**硬要求：不同轨道必须是不同 agentKind**（不同模型族）—— 同族两条轨道不是双轨，合成退化成「确认」而不是「对比」，一律拒（dualtrack_rejected）。角色没绑定 agent 种类同样拒（无从判互异）。',
    '每条轨道的 brief 会被 core 自动加上轨道标注（requirements 头部 `【双轨·<label>】`）与独立解题铁条（constraints 尾部「独立解题：禁止读取另一轨道的分支/工作区/结果」）—— 双轨的全部价值在于两份真独立的解法，铁条随合同派下去。',
    '轨道子任务落在 pending（待确认）—— **不擅自 confirm**；用 stratix_mission_confirm 分别放行。轨道角色没有战场单位时停在 draft 待指派。父任务的收尾要等全部轨道 done（聚合验收门）。',
    '错误：mission_not_found（编组任务不存在）/ invalid_arguments（tracks 条数、字段形状、brief 四段不合法）/ dualtrack_rejected（轨道数越界、标签重复、角色不在册、agentKind 撞车、共享 brief 不全、父任务已收尾或已双轨过 —— 逐条理由见 details.issues）/ mission_capacity_exceeded（本副本编组任务数已满，可重试）/ internal_error（本进程没有编组任务写入面）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      mission_id: {
        type: 'string',
        minLength: 1,
        maxLength: 128,
        pattern: DUALTRACK_MISSION_ID_PATTERN.source,
        description: '要派生双轨的既有编组任务 id（见 stratix_mission_status）。',
      },
      tracks: {
        type: 'array',
        minItems: DUALTRACK_MIN_TRACKS,
        maxItems: DUALTRACK_MAX_TRACKS,
        items: {
          type: 'object',
          properties: {
            character_id: {
              type: 'string',
              minLength: 1,
              maxLength: 64,
              description: '承接这条轨道的角色 id；角色必须在册且已绑定 agent 种类（双轨要求不同模型族）。',
            },
            label: {
              type: 'string',
              minLength: 1,
              maxLength: 32,
              description: '轨道标签（本次派生内唯一，≤32 码点）：进子任务标题、brief 标注与合成记录。',
            },
          },
          required: ['character_id', 'label'],
          additionalProperties: false,
        },
        description: '轨道清单（2–3 条，按输入顺序落库与返回）。两条轨道的 agentKind 必须互异。',
      },
      brief: {
        type: 'object',
        properties: {
          requirements: {
            type: 'string',
            minLength: 1,
            maxLength: MAX_BRIEF_FIELD_LEN,
            description: '需求（两条轨道共享的同一份方案要做什么；必填，≤500 码点）。',
          },
          acceptance: {
            type: 'string',
            minLength: 1,
            maxLength: MAX_BRIEF_FIELD_LEN,
            description: '验收标准（怎样算做完；必填，≤500 码点）。',
          },
          deliverables: {
            type: 'string',
            minLength: 1,
            maxLength: MAX_BRIEF_FIELD_LEN,
            description: '交付物（交什么出来；必填，≤500 码点）。',
          },
          constraints: {
            type: 'string',
            minLength: 1,
            maxLength: MAX_BRIEF_FIELD_LEN,
            description: '约束（不能碰什么 / 必须怎么做；必填，≤500 码点）。core 会在其后追加独立解题铁条。',
          },
        },
        required: ['requirements', 'acceptance', 'deliverables', 'constraints'],
        additionalProperties: false,
        description: '**共享**方案的结构化正文契约 —— 四段全部必填（两条轨道解的必须是同一件事）。',
      },
    },
    required: ['mission_id', 'tracks', 'brief'],
    additionalProperties: false,
  },
  errors: [
    'mission_not_found',
    'invalid_arguments',
    'dualtrack_rejected',
    'mission_capacity_exceeded',
    'internal_error',
  ],
  readOnly: false,
  handler: async (args, host) => {
    const missionId = requireString(args, 'mission_id');
    const idIssue = checkDualTrackMissionId(missionId);
    if (idIssue !== null) {
      throw new McpToolError('invalid_arguments', `参数 mission_id 非法：${idIssue}`, {
        hint: 'mission_id 用工具回执里给的原值（形如 mission_1760000000000_1）',
      });
    }
    const writer = host.missionWriter;
    if (!writer) {
      throw new McpToolError('internal_error', '本进程没有编组任务写入面（未接 core 运行时的宿主），双轨派生未执行', {
        hint: '改走与 service 同进程的 HTTP /mcp 端点（那里挂着 core 写入面）',
      });
    }
    // 入参形状（零副作用）：轨道清单与共享 brief 的四段。
    const tracks = readDualTrackTracks(args);
    const brief = readRequiredBrief(args, 'brief');

    // 落库：原子创建 N 条轨道子任务（写入语义、容量与单位占用纪律全在 core）。
    const outcome = writer.dualTrackMission(missionId, tracks, brief);
    if (!outcome.ok) {
      if (outcome.code === 'not-found') {
        throw new McpToolError('mission_not_found', `编组任务「${missionId}」不存在`, {
          hint: '用 stratix_mission_status 列出编组任务，确认要派生双轨的任务 id',
        });
      }
      if (outcome.code === 'limit-exceeded') {
        throw new McpToolError('mission_capacity_exceeded', '本副本的编组任务数已满，双轨派生未执行', {
          retryable: true,
          hint: '本副本的在办编组任务收尾（或撤掉悬空任务）后重试',
        });
      }
      const issues = outcome.issues ?? [];
      throw new McpToolError(
        'dualtrack_rejected',
        `双轨派生被拒：${issues.map((issue) => issue.detail).join('；') || '轨道计划不合法'}`,
        {
          details: { reason: 'dualtrack-rejected', issues },
          hint: '按上面逐条修正：换不同模型族的角色（或给角色绑定 agent 种类）、改轨道标签、补齐共享 brief 四段；同族两条轨道不算双轨',
        }
      );
    }

    const phaseById = new Map((host.getWorldState().missions ?? []).map((mission) => [mission.id, mission.phase]));
    return toToolResult({
      ok: true,
      data: {
        mission_id: missionId,
        parent: {
          id: outcome.parent.id,
          title: outcome.parent.title,
          phase: outcome.parent.phase,
        },
        tracks: outcome.record.tracks.map((track) => ({
          label: track.label,
          character_id: track.characterId,
          character_name: track.characterName,
          agent_kind: track.agentKind,
          task_id: track.taskId,
          unit_ids: [...track.unitIds],
          phase: phaseById.get(track.taskId) ?? 'unknown',
        })),
        // 互为 twin 的子任务 id 对（两条轨道 = 1 对；三条轨道 = 3 对）。
        twins: outcome.record.twins.map((pair) => [pair[0], pair[1]]),
        next: {
          tool: 'stratix_mission_confirm',
          args: { mission_id: outcome.children[0]?.id ?? missionId },
          hint: '分别确认每条轨道子任务（stratix_mission_confirm），它们各自独立开工',
        },
        poll: {
          tool: 'stratix_mission_status',
          args: { mission_id: missionId },
        },
      },
    });
  },
};

/**
 * 合成结论的入参读取（形状；领域规则 —— source_track 必须是真实轨道标签 —— 归下一步）。
 */
function readDualTrackSections(
  args: Readonly<Record<string, unknown>>
): DualTrackSynthesisSection[] {
  const raw = args['sections'];
  if (!Array.isArray(raw)) {
    throw new McpToolError('invalid_arguments', '参数 sections 必须是数组', {
      hint: 'sections 逐条给：这个议题采纳了谁、没采纳谁、为什么',
    });
  }
  if (raw.length === 0) {
    throw new McpToolError('invalid_arguments', '参数 sections 不能为空', {
      hint: '合成记录至少要有一条逐条结论（采纳了谁 / 为什么）',
    });
  }
  if (raw.length > MAX_DUALTRACK_SECTIONS) {
    throw new McpToolError('invalid_arguments', `参数 sections 超过 ${MAX_DUALTRACK_SECTIONS} 条上限`, {
      hint: '把相近的议题合并成一条，或分多次合成（每次调用都是新版本，审计账本逐行留痕）',
    });
  }
  return raw.map((item, index) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new McpToolError('invalid_arguments', `参数 sections[${index}] 必须是对象`);
    }
    const entry = item as Readonly<Record<string, unknown>>;
    const topic = requireStringAt(entry, 'topic', `sections[${index}].topic`);
    const reason = requireStringAt(entry, 'reason', `sections[${index}].reason`);
    if (countCodePoints(topic) > MAX_DUALTRACK_TOPIC_LEN) {
      throw new McpToolError('invalid_arguments', `参数 sections[${index}].topic 超过 ${MAX_DUALTRACK_TOPIC_LEN} 码点上限`);
    }
    if (countCodePoints(reason) > MAX_BRIEF_FIELD_LEN) {
      throw new McpToolError('invalid_arguments', `参数 sections[${index}].reason 超过 ${MAX_BRIEF_FIELD_LEN} 码点上限`);
    }
    const adoptedRaw = entry['adopted'];
    if (typeof adoptedRaw !== 'boolean') {
      throw new McpToolError('invalid_arguments', `参数 sections[${index}].adopted 必须是布尔值`, {
        hint: 'adopted=true 表示采纳了 source_track 那侧的做法；false 表示两侧都没采纳',
      });
    }
    const sourceTrack = optionalStringAt(entry, 'source_track', `sections[${index}].source_track`);
    if (adoptedRaw && sourceTrack === undefined) {
      throw new McpToolError('invalid_arguments', `参数 sections[${index}].source_track 缺失`, {
        hint: 'adopted=true 时必须点名采纳自哪条轨道；adopted=false 时可以不填',
      });
    }
    return {
      topic,
      adopted: adoptedRaw,
      sourceTrack: sourceTrack ?? null,
      reason,
    };
  });
}

/**
 * 读每条轨道的交付证据（分支 / 基线）—— 读口是**任务结果信封**（app/services/task-result-node.ts）。
 *
 * why 读不到就报 null 而不是编：分支与基线是合成记录里唯一「可核」的两项 ——
 *   编一个等于给审计账本塞假事实。
 */
async function collectDualTrackDeliveries(
  host: McpHost,
  state: WorldState,
  record: MissionDualTrackRecord
): Promise<DualTrackSynthesisTrack[]> {
  const tasks = state.tasks ?? [];
  const out: DualTrackSynthesisTrack[] = [];
  for (const track of record.tracks) {
    const candidates = tasks
      .filter((task) => task.missionId === track.taskId)
      .sort((left, right) => (right.endedAt ?? right.startedAt ?? right.createdAt) - (left.endedAt ?? left.startedAt ?? left.createdAt));
    let branch: string | null = null;
    let baseCommit: string | null = null;
    let headCommit: string | null = null;
    const taskId = candidates[0]?.id;
    if (taskId && host.taskResults) {
      try {
        const envelope = await host.taskResults.get(taskId);
        branch = envelope?.workspace?.branch ?? null;
        baseCommit = envelope?.workspace?.baseCommit ?? null;
        headCommit = envelope?.workspace?.headCommit ?? null;
      } catch {
        branch = null;
        baseCommit = null;
        headCommit = null;
      }
    }
    out.push({
      label: track.label,
      characterId: track.characterId,
      agentKind: track.agentKind,
      taskId: track.taskId,
      branch,
      baseCommit,
      headCommit,
    });
  }
  return out;
}

/**
 * `stratix_dualtrack_synthesize` —— 把两条轨道的交付对比结论**落盘并留痕**。
 *
 * what it does NOT do：**不做语义合成**。合成是模型活；本工具只做确定性的事 ——
 *   校验前提（这是双轨吗？轨道都跑完了吗？）、把裁好的结论落成一份合成记录、追加一行审计。
 */
export const dualTrackSynthesizeTool: ToolSpec = {
  name: 'stratix_dualtrack_synthesize',
  domain: 'dualtrack',
  verb: 'synthesize',
  // 排序位紧跟 stratix_mission_dualtrack（5.6），在 mission_status（6）之前。
  order: 5.7,
  description: [
    '把双轨两条轨道的对比结论**落盘并留痕**：逐条记录这个议题采纳了谁、没采纳谁、为什么，外加总裁决与双方异议。',
    '何时用：两条轨道都跑完、副驾对比完两份交付之后 —— 把结论固化下来（可回放、可审计）。',
    '何时不用：还没派双轨 —— 用 stratix_mission_dualtrack；轨道还没跑完（工具会拒）；只是想读已有的合成记录 —— 读 `<dataDir>/dualtrack/<mission_id>/synthesis.json`。',
    '**本工具不做语义合成**：sections / decision / dissent 是调用方（副驾）裁好的结论，工具只负责校验前提、落盘与留痕。',
    '边界：mission_id 必须是**双轨派生**的编组任务，且**每条轨道都已进终态**（done / cancelled）—— 否则拒（dualtrack_rejected）；sections 1–64 条，每条 topic（≤200 码点）/ adopted（布尔）/ source_track（adopted=true 时必填，须是真实轨道标签）/ reason（≤500 码点）；decision 必填（≤2000 码点）；dissent 选填（≤2000 码点）；made_by 选填（署名，缺省 unspecified —— 不编造是谁合成的）。',
    '落盘：合成记录写 `<dataDir>/dualtrack/<mission_id>/synthesis.json`（覆盖写，**version 每次递增**）；审计账本 `<dataDir>/dualtrack/<mission_id>/audit.jsonl` **append-only**，每次调用追加一行（入参摘要 + 那一稿合成文件的 sha256）—— 事后能核对「审计里那一行对应的是哪一稿文件」。重复调用 = 新版本，历史全在审计账本里。',
    '错误：mission_not_found（编组任务不存在）/ invalid_arguments（sections / decision 的形状长度、source_track 不是真实轨道标签）/ dualtrack_rejected（不是双轨派生的任务，或还有轨道没收尾）/ internal_error（本进程没有落盘目录，或写盘失败）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      mission_id: {
        type: 'string',
        minLength: 1,
        maxLength: 128,
        pattern: DUALTRACK_MISSION_ID_PATTERN.source,
        description: '双轨派生过的那条编组任务 id（见 stratix_mission_status）。',
      },
      sections: {
        type: 'array',
        minItems: 1,
        maxItems: MAX_DUALTRACK_SECTIONS,
        items: {
          type: 'object',
          properties: {
            topic: {
              type: 'string',
              minLength: 1,
              maxLength: 200,
              description: '这个议题在比什么（≤200 码点）。',
            },
            adopted: {
              type: 'boolean',
              description: 'true = 采纳了 source_track 那侧的做法；false = 两侧都没采纳。',
            },
            source_track: {
              type: 'string',
              minLength: 1,
              maxLength: 32,
              description: '采纳自哪条轨道（adopted=true 时必填；必须是真实轨道标签）。',
            },
            reason: {
              type: 'string',
              minLength: 1,
              maxLength: MAX_BRIEF_FIELD_LEN,
              description: '为什么这样裁（≤500 码点）—— 审计账本里的依据。',
            },
          },
          required: ['topic', 'adopted', 'reason'],
          additionalProperties: false,
        },
        description: '逐条合成结论（1–64 条，按输入顺序落盘）。',
      },
      decision: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_DUALTRACK_TEXT_LEN,
        description: '总裁决（采纳了谁的总说法；≤2000 码点）。',
      },
      dissent: {
        type: 'string',
        maxLength: MAX_DUALTRACK_TEXT_LEN,
        description: '双方异议（没被采纳的那一方的意见；选填，≤2000 码点）。',
      },
      made_by: {
        type: 'string',
        maxLength: 64,
        description: '谁做的合成（署名；缺省 unspecified —— 工具不替调用方编造署名）。',
      },
    },
    required: ['mission_id', 'sections', 'decision'],
    additionalProperties: false,
  },
  errors: ['mission_not_found', 'invalid_arguments', 'dualtrack_rejected', 'internal_error'],
  readOnly: false,
  handler: async (args, host) => {
    const missionId = requireString(args, 'mission_id');
    const idIssue = checkDualTrackMissionId(missionId);
    if (idIssue !== null) {
      throw new McpToolError('invalid_arguments', `参数 mission_id 非法：${idIssue}`, {
        hint: 'mission_id 用工具回执里给的原值（形如 mission_1760000000000_1）',
      });
    }
    const dataDir = host.dataDir;
    if (!dataDir) {
      throw new McpToolError('internal_error', '本进程没有落盘目录（未接 dataDir 的宿主），合成记录无处落盘', {
        hint: '改走与 service 同进程的 HTTP /mcp 端点（那里有 dataDir）',
      });
    }
    const sections = readDualTrackSections(args);
    const decision = requireString(args, 'decision');
    if (countCodePoints(decision) > MAX_DUALTRACK_TEXT_LEN) {
      throw new McpToolError('invalid_arguments', `参数 decision 超过 ${MAX_DUALTRACK_TEXT_LEN} 码点上限`);
    }
    const dissent = optionalStringAt(args, 'dissent', 'dissent') ?? '';
    if (countCodePoints(dissent) > MAX_DUALTRACK_TEXT_LEN) {
      throw new McpToolError('invalid_arguments', `参数 dissent 超过 ${MAX_DUALTRACK_TEXT_LEN} 码点上限`);
    }
    const madeBy = optionalStringAt(args, 'made_by', 'made_by') ?? 'unspecified';

    // 前提校验（core 的同一份判定 —— 与任何别的读口同口径）：是双轨吗？轨道都终态了吗？
    const state = host.getWorldState();
    const record = getDualTrackRecord(missionId);
    const check = checkDualTrackSynthesisReady(state.missions ?? [], record);
    if (!check.ok) {
      throw new McpToolError('dualtrack_rejected', `不能合成：${check.detail}`, {
        details: {
          reason: check.code,
          ...(check.pending
            ? {
                pending: check.pending.map((pending) => ({
                  label: pending.label,
                  task_id: pending.taskId,
                  phase: pending.phase,
                })),
              }
            : {}),
        },
        hint:
          check.code === 'not-dualtrack'
            ? '先用 stratix_mission_dualtrack 把这份需求派成双轨，再来合成'
            : '等这些轨道都收尾（done / cancelled）后再合成 —— 交付没到手就合成等于凭空裁',
      });
    }

    // source_track 必须是真实轨道标签（否则合成记录里的「采纳自谁」是编的）。
    const labels = new Set(check.record.tracks.map((track) => track.label));
    for (const [index, section] of sections.entries()) {
      if (section.sourceTrack !== null && !labels.has(section.sourceTrack)) {
        throw new McpToolError(
          'invalid_arguments',
          `参数 sections[${index}].source_track 不是这条双轨的真实轨道标签`,
          {
            details: { reason: 'unknown-track-label', known: [...labels] },
            hint: `source_track 只能是这些轨道标签之一：${[...labels].join('、')}`,
          }
        );
      }
    }

    // 交付证据（分支 / 基线）—— 读口是任务结果信封；读不到就如实留 null，不编。
    const tracks = await collectDualTrackDeliveries(host, state, check.record);

    // 落盘 + 审计（版本递增；审计 append-only；哈希对得上）。
    const madeAt = Date.now();
    let written;
    try {
      written = writeDualTrackSynthesis(dataDir, missionId, {
        missionId,
        tracks,
        sections,
        decision,
        dissent,
        madeBy,
        madeAt,
        madeAtIso: new Date(madeAt).toISOString(),
      });
    } catch (error) {
      throw new McpToolError(
        'internal_error',
        `合成记录落盘失败：${error instanceof Error ? error.message : String(error)}`,
        { hint: '查 service 进程日志确认 dataDir 是否可写；本次合成没有落盘，审计账本也没记' }
      );
    }
    let audit;
    try {
      audit = appendDualTrackAudit(dataDir, missionId, {
        at: new Date(madeAt).toISOString(),
        version: written.version,
        missionId,
        inputSummary: {
          sections: sections.length,
          adopted: sections.filter((section) => section.adopted).length,
          rejected: sections.filter((section) => !section.adopted).length,
          decision,
          dissent,
          madeBy,
        },
        synthesisSha256: written.sha256,
      });
    } catch (error) {
      throw new McpToolError(
        'internal_error',
        `审计账本追加失败：${error instanceof Error ? error.message : String(error)}`,
        {
          hint: '查 service 进程日志确认 dataDir 是否可写；合成记录已落盘，但这一稿没有进审计账本',
        }
      );
    }

    return toToolResult({
      ok: true,
      data: {
        mission_id: missionId,
        version: written.version,
        synthesis_path: written.path,
        synthesis_sha256: written.sha256,
        synthesis_bytes: written.bytes,
        audit_path: audit.path,
        audit_entries: audit.entries,
        tracks: tracks.map((track) => ({
          label: track.label,
          character_id: track.characterId,
          agent_kind: track.agentKind,
          task_id: track.taskId,
          branch: track.branch,
          base_commit: track.baseCommit,
          head_commit: track.headCommit,
        })),
        sections_count: sections.length,
        adopted_count: sections.filter((section) => section.adopted).length,
        poll: {
          tool: 'stratix_mission_status',
          args: { mission_id: missionId },
        },
      },
    });
  },
};

/**
 * **血统惰性重评**（@since mission_1797347877314_48 · R3）—— 在「有人看板」这一刻，
 * 给待复核态里**卡在血统检查点上**的编组任务重新问一遍交付血统：
 *   已并回 master ⇒ 受控推进 awaiting_review → done（等价一次 stratix_mission_complete ——
 *   判定口径、四道门与留痕全在 core 的 mission manager 里，工具层只负责挑时机）。
 *
 * why 挑「读状态」这一刻（而不是 stratix_delivery_merge 的回调）：血统探针的基线是
 *   `origin/master` —— 交付**推上远端**之后结论才会翻；而 stratix_delivery_merge 只做
 *   **本地**合并（不 push）⇒ 回调那一刻探针仍判「未并回」（判据没翻，白跑一趟）。
 *   推完之后第一个可观测的动作就是父会话查状态（手动关单原本也发生在这一刻）——
 *   所以重评放在这里，时机正好落在「该关单」的那个点上。
 *
 * why 有条数上限：重评要真跑 git 探针（每条交付一次 merge-base）——
 *   一次看板调用最多重评 N 条（其余留给下一次看板），不许把读路径变成 IO 热点。
 */
const MAX_LINEAGE_REEVALUATIONS_PER_STATUS_CALL = 8;

/** 触发时机的留痕串（写进关单那次的检查点 —— 事后能追「谁在什么时候关的单」）。 */
const LINEAGE_REEVALUATION_TRIGGER = 'stratix_mission_status 读面（血统惰性重评）';

/* ── 收割回执读口接线（@since task_1798562094611_11 · mission_1798560228574_3 第二棒 R2）────────
 *
 * 缺口（上一棒 task_1798560256867_5 已把判据与拼装落 core；core 零 IO ⇒ 读口没人登记）：
 *   血统重评的第四证据桶 mergeReceipts 只能经 setMissionDeliveryMergeReceiptReader 登记的**同步**读口
 *   取数（重评是同步命令总线上的判定，读口必须同步 —— 与 settlement.ts 的外部归宿读口同款理由）。
 *   不登记 ⇒ 读口缺席 ⇒ decideMergeReceiptFallback 一律按「读不到账」处理 ⇒ 生产行为与旧版逐字一致
 *   （真机四连的断点原样保留）。本函数就是那个「网关侧在重评前登记」。
 *
 * what（候选口径与 reevaluateLineageOnStatusRead 同一份）：板上有待复核（awaiting_review）候选，
 *   或有**收编转正候选**（cancelled 墓碑 · @since task_1798573317412_3：同一个读口连 reviewOverride 附加键
 *   一起供给 core 的收编证据桶）⇒ await 读两本账（合并台账：任务 id ↔ 并回提交；归属台账：任务 id → 编组 id）
 *   → core 的 indexDeliveryMergeReceiptsByMission 拼装（归属规则只有 core 那一份，网关不抄）
 *   → 登记一个**同步**读口（闭包持这次读到的快照；下一次有候选的看板调用重读重登记）。
 *
 * fail closed（读口是端口 —— 给什么都要能自证）：
 *   - 没有 dataDir（stdio 等宿主）/ 任一本账 degraded（读不动 / 整档没有一行有效 —— 含整档都是没并成的账，
 *     这是账本读口自己的口径：账本坏了要人来看，不冒充「没并过」）/ 读账抛错 ⇒ 读口回 null
 *     （**读不到账** ≠ 没有账，不猜）；
 *   - 账 missing（还没并过账 / 没记过归属）⇒ 按空集拼装 ⇒ 读口回空（查了、这条编组名下没有）；
 *   - 无待复核 / 收编转正候选 / 宿主没挂重评口 ⇒ 不读盘、登记处原样不动（读路径不许变成 IO 热点）。
 *
 * why 有候选就重读重登记、不缓存到底：合并台账是 append-only 滚动的（stratix_delivery_merge 每并回
 *   一笔就追加一行）—— 缓存「第一次看板时的账」会把后并回的交付挡在外面；两本账各 ≤ 500 / 2000 行、
 *   只在有候选时读，代价可接受。
 */
async function installMergeReceiptReaderOnStatusRead(
  host: McpHost,
  missions: readonly MissionView[],
  missionId: string | null
): Promise<void> {
  // 宿主没挂重评口 ⇒ 重评整路缺席（读口不会被问）⇒ 不读盘。
  if (!host.missionLineageReevaluator) return;
  // 候选口径与 reevaluateLineageOnStatusRead 同款：单条模式只看被点名的那条，列模式看全板。
  const candidates = missionId ? missions.filter((mission) => mission.id === missionId) : missions;
  if (!candidates.some((mission) => mission.phase === 'awaiting_review' || mission.phase === 'cancelled')) return;
  const dataDir = host.dataDir;
  if (!dataDir) {
    lastMergeReceiptIndex = null;
    setMissionDeliveryMergeReceiptReader(() => null);
    return;
  }
  try {
    const [mergeLedger, bindings] = await Promise.all([
      readDeliveryMergeLedger(dataDir),
      readMissionBindingLedger(dataDir),
    ]);
    // 任一本账读不动 ⇒ 整路按「读不到账」处理：回执读得到但归属读不到，同样证不了「这条编组名下有没有」。
    if (mergeLedger.state === 'degraded' || bindings.state === 'degraded') {
      lastMergeReceiptIndex = null;
      setMissionDeliveryMergeReceiptReader(() => null);
      return;
    }
    const index = indexDeliveryMergeReceiptsByMission(
      [...mergeLedger.records.values()],
      bindings.bindings
    );
    lastMergeReceiptIndex = index;
    setMissionDeliveryMergeReceiptReader((id) => index.get(id) ?? []);
  } catch {
    // 读账炸了 ⇒ 读口回 null（读不到账，fail closed）；读面不许因为接线失败而失败 —— 看板照常出。
    lastMergeReceiptIndex = null;
    setMissionDeliveryMergeReceiptReader(() => null);
  }
}

/**
 * 最近一次读面拼装的回执索引（编组 id → 名下回执；与登记的读口**同一份快照**）——
 * 只给收编转正做**零 IO 预滤**：名下账本里一条带 reviewOverride 的回执都没有的墓碑，core 必判
 * `no-adoption-evidence`，读面就不必为它花一次探针预算。
 *
 * why 要预滤：墓碑是名册里最常见的一类相位（最多 100 条），不预滤时列模式按 createdAt 倒序每次都是
 *   **同一批前 8 条**吃掉探针预算 ⇒ 更早的、真被收编的墓碑永远轮不到（饿死）。预滤后候选 = 名下有
 *   override 回执的墓碑（极少数），预算才轮得动。
 * why 预滤不改结局（只省预算）：索引为 null（无 dataDir / degraded / 读账炸）⇒ 读口也回 null ⇒ core 判
 *   「读不到账」；索引里没有 override 回执 ⇒ core 判「查了没有」—— 两种情形 core 都不放行，跳过它们零损失；
 *   而预滤放行的一条 core 仍独立判图可达（fail closed 不变）。
 */
let lastMergeReceiptIndex: ReadonlyMap<string, readonly MissionDeliveryMergeReceipt[]> | null = null;

function reevaluateLineageOnStatusRead(
  host: McpHost,
  missions: readonly MissionView[],
  missionId: string | null
): Map<string, MissionLineageReevaluationResult> {
  // 没有这个口 ⇒ 整路缺席（行为与此前逐字不变：不自动关单，也不报错）。
  const port = host.missionLineageReevaluator;
  const outcomes = new Map<string, MissionLineageReevaluationResult>();
  if (!port) return outcomes;
  const ordered = missionId
    ? missions.filter((mission) => mission.id === missionId)
    : [...missions].sort((a, b) => b.createdAt - a.createdAt);
  const budget = { evaluated: 0 };
  for (const mission of ordered) {
    if (budget.evaluated >= MAX_LINEAGE_REEVALUATIONS_PER_STATUS_CALL) break;
    if (mission.phase !== 'awaiting_review') continue;
    let outcome: MissionLineageReevaluationResult;
    try {
      outcome = port.reevaluateDeliveryLineage(mission.id, { trigger: LINEAGE_REEVALUATION_TRIGGER });
    } catch {
      // 重评炸了 ⇒ 跳过这一条（读面不许因为重评失败而失败 —— 看板照常出）。
      continue;
    }
    outcomes.set(mission.id, outcome);
    if (outcome.evaluated) budget.evaluated += 1;
  }
  // 收编转正（@since task_1798573317412_3）：与血统重评**同一个探针预算**（budget 在两类之间传递）。
  reevaluateCancelledAdoptionOnStatusRead(host, missions, missionId, outcomes, budget);
  return outcomes;
}

/** 收编转正的触发时机留痕串（写进转正那次的检查点）。 */
const ADOPTION_REINSTATEMENT_TRIGGER = 'stratix_mission_status 读面（收编转正）';

/**
 * **收编转正**的读面惰性接线（@since task_1798573317412_3）：给 cancelled 墓碑跑 core 的
 * `reevaluateCancelledAdoption` —— task-failed 连坐 + 交付经 review_override 收编且合并提交图可达
 * ⇒ 受控推进 cancelled → pending → done（判据、门序与留痕全在 core，工具层只挑时机）。
 *
 * why 挑读状态这一刻：与血统重评同一条理由 —— 合并提交**推上远端**之后探针结论才翻，推完之后第一个
 *   可观测动作就是父会话查状态。条数上限与血统重评**共用同一个预算**（同一轮看板里两类惰性判定
 *   加起来不超过 N 条探针）：读路径不许变成 IO 热点。
 * 老宿主只挂了 reevaluateDeliveryLineage（没有这一口）⇒ 整路缺席，行为与此前逐字一致。
 */
function reevaluateCancelledAdoptionOnStatusRead(
  host: McpHost,
  missions: readonly MissionView[],
  missionId: string | null,
  lineageOutcomes: Map<string, MissionLineageReevaluationResult>,
  budget: { evaluated: number }
): void {
  const port = host.missionLineageReevaluator?.reevaluateCancelledAdoption;
  if (!port) return;
  const ordered = missionId
    ? missions.filter((mission) => mission.id === missionId)
    : [...missions].sort((a, b) => b.createdAt - a.createdAt);
  for (const mission of ordered) {
    if (budget.evaluated >= MAX_LINEAGE_REEVALUATIONS_PER_STATUS_CALL) break;
    if (mission.phase !== 'cancelled') continue;
    // 零 IO 预滤（见 lastMergeReceiptIndex）：名下没有 override 回执的墓碑不花探针预算（core 必判无证据）。
    const receipts = lastMergeReceiptIndex?.get(mission.id) ?? [];
    if (!receipts.some((receipt) => receipt.reviewOverride !== undefined)) continue;
    let outcome: MissionLineageReevaluationResult;
    try {
      outcome = port(mission.id, { trigger: ADOPTION_REINSTATEMENT_TRIGGER });
    } catch {
      // 转正炸了 ⇒ 跳过这一条（读面不许因为转正失败而失败 —— 看板照常出）。
      continue;
    }
    if (outcome.evaluated) budget.evaluated += 1;
    // 同一条编组任务上血统重评已报了结局 ⇒ 不覆盖（它只在待复核相位上跑，与墓碑互斥；这里是防御）。
    if (!lineageOutcomes.has(mission.id)) lineageOutcomes.set(mission.id, outcome);
  }
}

/**
 * **聚合放行结算**（@since task_1797656063636_3）—— 在「有人看板」这一刻，给 decompose
 * 拆出的**无角色任务的父单**（带 `decomposition` 审计记录、名下没有任何角色任务）
 * 跑一遍 core 的聚合验收门（与 completeMission 的守门同一个函数）：
 *   allowed=true（无挡门子单）⇒ 受控推进 running → awaiting_review
 *   （core 的 settleMission —— 与角色任务完成回报同一落点、同一条相位机；关单仍只认
 *   显式 stratix_mission_complete，不改「复核后显式关单」的收口惯例）。
 *
 * why 挑「读状态」这一刻（而不是子单终态回报的回调）：父单名下没有挂 mission_id 的
 *   角色任务，子单的完成回报落在**别的**编组任务上 —— 没有任何既有通路替父单搬家；
 *   子单关单/叫停后第一个可观测的动作就是父会话查状态，所以放行放在这里，
 *   时机正好落在「该复核了」的那个点上（与血统惰性重评同款纪律：读路径写相位是显式声明的例外）。
 *
 * why 有条数上限：判定是纯函数（便宜），但 settle 要真走相位机写相位 ——
 *   一次看板调用最多放行 N 条（其余留给下一次看板），读路径不许变成写入热点。
 *
 * 留痕口径：放行走的就是 core 的 settleMission 本体（含交付血统守门在场时的越线留痕）——
 *   本函数**不再另写**触发检查点：放行本身可观测（相位 + aggregation 读回如实翻绿），
 *   读路径不为每次放行追加写盘。
 */
const MAX_AGGREGATE_SETTLES_PER_STATUS_CALL = 8;

function settleParentsOnAggregation(
  host: McpHost,
  missions: readonly MissionView[],
  missionId: string | null
): void {
  // 没有这个口 ⇒ 整路缺席（行为与此前逐字不变：不自动放行，也不报错）。
  const port = host.missionAggregateSettler;
  if (!port) return;
  // 单条模式只看被点名的那一条；列表模式按创建时间倒序（与回执列表同一顺序 ——
  // 看得到的前几条先轮到）。上限内跑满即停，其余留给下一次看板。
  const ordered = missionId
    ? missions.filter((mission) => mission.id === missionId)
    : [...missions].sort((a, b) => b.createdAt - a.createdAt);
  let settled = 0;
  for (const mission of ordered) {
    if (settled >= MAX_AGGREGATE_SETTLES_PER_STATUS_CALL) break;
    // 只认「decompose 拆出的无角色任务父单」：带拆解记录 + 名下没有角色任务 +
    // 相位还在 running（终态 / 待复核的不碰 —— settleMission 的幂等语义留给既有通路）。
    if (mission.phase !== 'running') continue;
    if (!mission.decomposition) continue;
    if ((host.getWorldState().tasks ?? []).some((task) => task.missionId === mission.id)) continue;
    // 判定吃 core 的裁决版（与 completeMission 的守门同一个函数 —— 读回与放行同源）。
    const aggregation = evaluateParentMissionCompletionWithSettlementRuling(mission, missions);
    if (!aggregation.allowed) continue;
    let settledMission: MissionView | null;
    try {
      settledMission = port.settleMission(mission.id);
    } catch {
      // 放行炸了 ⇒ 跳过这一条（读面不许因为放行失败而失败 —— 看板照常出）。
      continue;
    }
    if (settledMission) settled += 1;
  }
}

/* ------------------------------------------------------------------ *
 * 挂起的阻塞提问（@since mission_1797807522734_24 · 质询可见）
 * ------------------------------------------------------------------ */

/** mission_status 的 pending_question 回执形状（任务号 + 问题摘要 + 等待时长，无则不出现该键）。 */
export interface MissionPendingQuestion {
  readonly task_id: string;
  readonly question: string;
  /** 提问时刻（任务域时钟的毫秒时间戳，实体上的 askedAt 原样回）。 */
  readonly asked_at: number;
  /** 等待时长（ms，从提问时刻到读面时刻）。 */
  readonly waiting_ms: number;
}

/**
 * 挂起的阻塞提问投影（判据与 needs-you 的 questionDrafts 同源：running + stage needs_copilot +
 * question.text 非空 —— **不**判 source：泵的派单式抬升路径同样把提问挂到 pipeline 上，
 * needs-you 有意不区分形态，读面保持同一口径）。空白提问不编造（与 questionDrafts 同款）。
 */
export function pendingQuestionOf(task: CharacterTask): MissionPendingQuestion | null {
  const question = task.pipeline?.question;
  if (task.status !== 'running' || task.pipeline?.stage !== PIPELINE_STAGE_NEEDS_COPILOT || !question) return null;
  const text = question.text?.trim();
  if (!text) return null;
  return {
    task_id: task.id,
    question: text,
    asked_at: question.askedAt,
    waiting_ms: Math.max(0, Date.now() - question.askedAt),
  };
}

/**
 * 一条编组任务名下挂起的最早提问（按 askedAt 早 → 晚，同刻按任务 id 兜底保稳定序）。
 * 没有任何挂载任务挂着提问 ⇒ null（读面缺省即无键）。
 */
export function earliestPendingQuestionOfMission(
  tasks: readonly CharacterTask[],
  missionId: string,
): MissionPendingQuestion | null {
  let earliest: CharacterTask | null = null;
  for (const task of tasks) {
    if (task.missionId !== missionId) continue;
    if (pendingQuestionOf(task) === null) continue;
    if (
      earliest === null
      || (task.pipeline?.question?.askedAt ?? Number.MAX_SAFE_INTEGER)
        < (earliest.pipeline?.question?.askedAt ?? Number.MAX_SAFE_INTEGER)
      || ((task.pipeline?.question?.askedAt ?? 0) === (earliest.pipeline?.question?.askedAt ?? 0)
        && task.id < earliest.id)
    ) earliest = task;
  }
  return earliest === null ? null : pendingQuestionOf(earliest);
}

export const missionStatusTool: ToolSpec = {
  name: 'stratix_mission_status',
  domain: 'mission',
  verb: 'status',
  order: 6,
  description: [
    '读取编组任务（mission）的状态；带 mission_id 读单条，不带则列出最近的编组任务。',
    '何时用：查一条编组任务的进展与它下面的角色任务；回话前确认"这件事推进到哪了"。',
    '何时不用：查单个角色的任务 —— 用 stratix_task_status；查全场忙闲 —— 用 stratix_world_snapshot。',
    '边界：只读 —— 例外之一是**血统惰性重评**（@since mission_1797347877314_48，触发时机 = 本次查询读状态之前）：待复核态里「唯一未过检查点是交付不在 master 血统」的编组任务，会在这次查询里重新问一遍血统；已并回 master 就受控关单（等价一次 stratix_mission_complete，检查点留痕）。其它门没过（需求门 / 人工评审）或血统仍未并回 ⇒ 行为完全不变。',
    '边界补记（@since task_1797656063636_3）：第二个例外是**聚合放行** —— decompose 拆出的无角色任务父单（带 decomposition 记录、名下没有角色任务），聚合门全绿（无挡门子单）时在这次查询里受控推进 running → awaiting_review（走的与角色任务完成回报是同一个 core settleMission 通路）；关单仍只认显式 stratix_mission_complete。有挡门子单 / 相位不在 running ⇒ 行为完全不变。',
    '边界补记（@since task_1798364400389_41）：第三个例外是**纯报告豁免交付的并回重评**（m30-R2）—— 待复核态里名下交付逐条「已并回」（纯报告按豁免判、代码型问血统探针、外部归宿按落点放行）且 core 血统门预判无越线时，在这次查询里受控关单（awaiting_review → done，与 stratix_mission_complete 同一条命令通路，检查点留痕）。名下仍有未并回的非报告交付（含附加仓 / core 守门点名）⇒ **不提交关单**，只落一条「纯报告豁免交付并回重评未关单」检查点点名未并回交付（任务 id ↔ commit）；同类裁决已留痕则不重复写（清单增减 / 判决翻转才写新的一条）。除这几处例外（含下一条的收编转正），本工具零写入。',
    'R4 起两处口径：① 自动关单的前提是「编组任务名下**全部角色任务已结算**」—— 名下还有活儿在跑就不关单；② 单条模式的回执带 lineage_reevaluation（重评结局码）—— 证据不足（分支未合并 / push 未知）时如实报中间态，相位仍是 awaiting_review（不新造相位）。',
    '边界补记（@since task_1798562094611_11 · R7）：血统重评的第四路证据是**收割回执** —— 守门零证据（内存台账重启失忆 / 任务离场）时追查 delivery-merges-audit.jsonl 的 merged 回执，合并提交经复核探针判基线图可达才算证据（账 + 图双证）；本次查询在重评前读两本账登记读口（无待复核候选不读盘），账本 missing / 读不到一律按「查了没有 / 读不到账」处理、不关单。回执不救越线、不绕其它门；回执也没有 ⇒ 仍报 no-auditable-merge-evidence。',
    '边界补记（@since task_1798573317412_3）：第四个例外是**收编转正** —— task-failed 连坐停在 cancelled 的编组，取消审计链点名的触发任务经 review_override 收编（delivery-merges-audit 台账行带 reviewOverride）且合并提交经复核探针判图可达 ⇒ 在这次查询里受控推进 cancelled → pending → done（复用相位机既有 revive / harvest-complete 两条边；检查点留痕「任务 id ↔ 合并提交 ↔ 复核人 ↔ 理由」，取消审计链原样保留）。人工放弃 / 叫停的单、无收编证据 / 提交不可达 / 有其它未过检查点 ⇒ 相位原样不动，回执 lineage_reevaluation 如实报结局码。待复核与墓碑两类候选共用同一份读口与探针预算。',
    '读哪本副本（@since task_1798717413810_4）：缺省读**驾驶面沙盒**（wsp_sandbox）—— 界面切副本 / 退大厅不再改这份读数；显式给 instance_id 才读别的副本。',
    '列模式默认返回最近 20 条（limit 可调，上限 100），按创建时间倒序；被截断时 truncated=true。',
    '相位词表：draft / pending / confirmed（含 token 超阈值的显式等待确认）/ running / awaiting_review（待复核；manual_review_required=true 时为自动重派超限人工评审）/ done / cancelled。',
    '单条与列表都返回 priority（P0 最高，旧数据缺省 P2）与 depends_on（前置编组任务 id，完整保序；无依赖时为空数组）。',
    'labels（任务级标签，受控词表里的 <命名空间>:<名字>）也一并回显 —— 建单带过的、后来用 stratix_mission_update 改过的都读得回来；没挂标签时是空数组。',
    '单条模式附带该任务下的角色任务摘要（任务 id、承接角色、状态），并读回 brief（结构化正文 —— 读回的是**有效值**：世界态建单值 ⊕ stratix_mission_update 改过的那几段）与 checkpoints（append-only 记账行，全量，上限 64 条）——',
    '写进去的契约、依赖与记账都读得回来，不必只靠 create 回执里那句"记了哪几段"猜正文。',
    '单条模式同时是父子关系的**审计读回面**（task_201_03）：拆解过的父任务回 parent_id（作为子任务时）/',
    'instance_id（有才出现）/ decomposition（core 原样审计记录）/ children（按记录顺序投影 key / id / title / phase / depends_on / instance_id；',
    '记录声明但名册里缺失的子任务以 missing:true 标出，不静默消失）/ aggregation（父聚合验收门的实时判定：allowed 与完整 incomplete_child_ids，',
    '含 cancelled、缺失与跨副本子任务；无子任务的旧任务恒 allowed=true、空数组）。列表模式每条可附 parent_id / child_count。',
    '保留期：名册每副本 100 条 —— **在办的一条不丢**，终态历史按**收尾先后**排队、最早收尾的先被挤出（挤位发生在建单 / 拆解时）。',
    '所以刚关单（done）的编组任务**立刻可查**，关单回执里的 poll 建议成立；被挤掉的是早已收尾的历史（查不到时回 mission_not_found）。',
    'stratix_world_snapshot 的 missions 段与本工具读的是同一份名册 ⇒ 可见集合一致（排序口径不同：本工具列表模式按创建时间倒序，snapshot 按名册序）。',
    'pending（待确认）的编组任务接不了任务终态回报：相位机没有 pending ← completed 的迁移边 —— stratix_task_assign 对 pending 的 mission_id 直接拒收（illegal_transition / 零副作用），板上不会出现「挂过的任务 completed 了、编组还停在 pending」的挂单（治理口径见 docs/MISSION-GOVERNANCE.md §pending 编组任务不可被挂 mission_id 角色）。',
    '错误：mission_not_found / invalid_arguments。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      mission_id: {
        type: ['string', 'null'],
        description: '缺省 = 列出最近若干条编组任务。',
      },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: MAX_LIMIT,
        default: DEFAULT_LIMIT,
        description: '列模式最多返回几条（按创建时间倒序）。',
      },
      instance_id: {
        type: 'string',
        description:
          '项目实例 id；缺省为驾驶面沙盒（wsp_sandbox）—— 不随界面当前所在副本 / 大厅态变（@since task_1798717413810_4）。',
      },
    },
    additionalProperties: false,
  },
  errors: ['mission_not_found', 'invalid_arguments'],
  readOnly: true,
  handler: async (args, host) => {
    const missionId = optionalStringOrNull(args, 'mission_id') ?? null;
    const limit = optionalInteger(args, 'limit', { min: 1, max: MAX_LIMIT }) ?? DEFAULT_LIMIT;
    // 读面按副本取数（@since task_1798717413810_4 · R3）：缺省沙盒、显式 instance 才读别的副本 ——
    //   界面切副本 / 退大厅不再把名册读空（2026-12-31 真机事故：退大厅后同一 7 条 pending 读成 0）。
    const instanceId = readScopeInstanceId(args);

    // ★ 写面（血统惰性重评 / 聚合放行 / 豁免并回重评 —— 这三件事都会**改相位**）仍读**活 store**：
    //   它们落到 core 的相位机上，而相位机只认活 store 当前装的那本副本 ⇒ 若改读别的副本的镜像，
    //   就会出现「读的是沙盒、改的是 world」这种串副本。写哪本看哪本；读面另走上面那句按副本取数。
    // 收割回执读口接线（@since task_1798562094611_11 · R2）：在血统惰性重评**之前**登记 ——
    //   重评是同步命令总线上的判定，读口必须同步 ⇒ 异步读账在这里做、预热成快照再登记；
    //   没有待复核候选 ⇒ 不读盘（读路径不许变成 IO 热点）。读不到账 ⇒ 读口回 null，一律 fail closed。
    await installMergeReceiptReaderOnStatusRead(host, host.getWorldState().missions ?? [], missionId);
    // 血统惰性重评（@since mission_1797347877314_48 · R3）：先重评再读状态 ——
    //   回执要反映重评后的相位（自动关单的那条任务在这里就是 done 了）。
    const lineageOutcomes = reevaluateLineageOnStatusRead(
      host,
      host.getWorldState().missions ?? [],
      missionId
    );
    // 聚合放行结算（@since task_1797656063636_3）：同样在读状态快照**之前**触发 ——
    //   回执要反映放行后的相位（被放行的父单在这里就是 awaiting_review 了）。
    settleParentsOnAggregation(
      host,
      host.getWorldState().missions ?? [],
      missionId
    );
    // 纯报告豁免交付的并回重 settle（m30-R2 · task_1797884477841_3）：同样在读快照**之前**——
    //   回执要反映关单后的相位（被自动关掉的豁免单在这里就是 done 了）。
    //   与既有血统惰性重评互补：那条路只救「卡在血统检查点上」的单（豁免交付 settle 时
    //   verdict.ok=true 不留检查点 ⇒ 判 no-lineage-checkpoint 直返）—— 这里补支路。
    //   （handler 转 async：ToolHandler 允许返回 Promise，全部调用面本就 await。）
    await settleExemptDeliveriesOnStatusRead(
      host,
      host.getWorldState().missions ?? [],
      missionId
    );

    // 读面按副本取数（@since task_1798717413810_4 · R3）：回执读**本次请求的那本副本** ——
    //   缺省沙盒（不随界面当前所在副本 / 大厅态变），显式 instance 才读别的副本。
    //   上面三段写面（会改相位的）读的是活 store —— 写面归活 store，读面归本次请求的副本，两者分开。
    const state = readWorldState(host, instanceId);
    // **审计面**（跨副本父子树 + 聚合门）读**活 store 的名册** —— 与放行侧（settleParentsOnAggregation）
    //   同一份：聚合门按设计就要看**跨副本子单**（本工具的 description：「含 cancelled、缺失与跨副本子单」），
    //   放行侧也按活 store 判 ⇒ 读回与放行同源（不因读面改成按副本取数而漂移）。
    //   大厅态（活 store 为空）时审计面看到的就是空 —— 与放行侧此刻看到的一样，两边不打架。
    const auditRoster = host.getWorldState().missions ?? [];
    // 有效值 = 世界态 ⊕ 元数据账本（@since mission_1797126419047_14 R2）：
    //   改过的 priority 与挂上的 labels 在账本里 —— 读面**先合账本再回**，
    //   否则 status 会把改过的优先级报成建单时的旧值（调用方据此判断就绪顺序会被带偏）。
    //   名册本身取**本次请求的那本副本**（读面口径），审计面另用上面那份活 store 名册。
    const effective = mergeMissionMetadata(state.missions ?? [], readMissionMetadataLedger(host));

    if (missionId) {
      const mission = effective.find((item) => item.id === missionId);
      if (!mission) {
        throw new McpToolError('mission_not_found', `编组任务「${missionId}」不在名册里`, {
          hint:
            '名册每副本只留 100 条：在办的一条不丢，终态历史按收尾先后排队、最早收尾的先被挤出（刚关的单仍可查）。' +
            '确认 id 可用 stratix_mission_status 的列表模式（按创建时间倒序）或 stratix_world_snapshot 的 missions 段 —— ' +
            '两处读的是同一份名册，可见集合一致。',
        });
      }
      const tasks = (state.tasks ?? []).filter((task) => task.missionId === mission.id);
      // 本轮血统重评的结局（R4）：读路径如实报中间态用的那一份。
      const lineageOutcome = lineageOutcomes.get(mission.id);
      // checkpoints 全量（core 上限 64 条、超限丢最旧）—— 这里再兜一层尾截断，
      // why：读面是"给人看的那一份"，万一状态里出现了超量条目，只回最新的 64 条，
      // 不把一份无界的数组塞进模型上下文（状态广播的体积纪律，docs/PERFORMANCE_GUIDELINES.md）。
      const checkpoints = (mission.checkpoints ?? []).slice(-MAX_MISSION_CHECKPOINTS);
      // 父子关系审计读回（task_201_03）：children 按 core 的 decomposition 审计记录顺序投影
      //（记录声明但名册里缺失的子任务以 missing:true 标出 —— 不能"看不见就当没有"，
      // 否则父任务卡在聚合验收门时调用方无从知道是谁挡的）；aggregation 调 core 的**同一份**
      // evaluateParentMissionCompletionWithSettlementRuling（@since task_1797654725403_13：
      // 与 completeMission 落库前的守门是同一个函数 —— 读回与放行完全同源，修掉
      // 「读回说挡门、关单却放行」的真机死角；cancelled 子单已结算单列
      // aggregation.cancelled_child_ids，回挂子单按替代单链收敛，不在 MCP 另写一套口径）。
      const missionById = new Map(auditRoster.map((item) => [item.id, item]));
      const recordChildren = mission.decomposition?.children;
      const childrenProjection = recordChildren?.map((childRecord) => {
        const child = missionById.get(childRecord.missionId);
        return child
          ? {
              key: childRecord.key,
              id: child.id,
              title: child.title,
              phase: child.phase,
              depends_on: [...(child.dependsOn ?? [])],
              instance_id: child.instanceId ?? null,
              // 返修回挂标注（@since task_1797654725403_13）：本单 cancelled 后接替它的
              // 新编组任务 id；缺省即无键（与 parent_id / instance_id 同一口径）。
              ...(child.supersededBy ? { superseded_by: child.supersededBy } : {}),
            }
          : { key: childRecord.key, id: childRecord.missionId, missing: true };
      });
      const aggregation = evaluateParentMissionCompletionWithSettlementRuling(mission, auditRoster);
      return toToolResult({
        ok: true,
        data: {
          mission: {
            id: mission.id,
            title: mission.title,
            phase: mission.phase,
            priority: missionPriorityOf(mission),
            // 任务级标签（@since mission_1797126419047_14 R2）：建单带过的、后来改过的都读得回来；
            //   没挂标签时是空数组（缺省即无键，不缺席 —— 调用方不必判存在性）。
            labels: [...(mission.labels ?? [])],
            unit_count: mission.unitIds.length,
            created_at: mission.createdAt,
            depends_on: [...(mission.dependsOn ?? [])],
            ...(mission.tokenEstimate ? { tokenEstimate: mission.tokenEstimate } : {}),
            ...(mission.tokenBudget ? { token_budget: mission.tokenBudget } : {}),
            automatic_reassign_count: mission.automaticReassignCount ?? 0,
            automatic_reassign_limit: mission.automaticReassignLimit
              ?? DEFAULT_MISSION_AUTOMATIC_REASSIGN_LIMIT,
            manual_review_required: mission.phase === 'awaiting_review'
              && mission.manualReviewReason === 'automatic-reassign-limit',
            manual_review_reason: mission.manualReviewReason ?? null,
            units: mission.unitIds.map((unitId) => ({
              id: unitId,
              name: unitName(state, unitId),
            })),
            // 父子关系（有才出现）：作为子任务时回父 id；归属副本照原样回（旧数据无该字段则不出现）。
            ...(mission.parentId ? { parent_id: mission.parentId } : {}),
            ...(mission.instanceId !== undefined ? { instance_id: mission.instanceId } : {}),
            // brief 正文（create 的回执只报段名 —— 那是给"刚发来的人"看的；
            // status 是**读回面**，读者可能是另一个 agent，正文必须给全）。
            ...(mission.brief ? { brief: { ...mission.brief } } : {}),
            // 拆解审计记录（core 原样，key → mission_id 映射保序）。
            ...(mission.decomposition
              ? {
                  decomposition: {
                    at: mission.decomposition.at,
                    children: mission.decomposition.children.map((childRecord) => ({
                      key: childRecord.key,
                      mission_id: childRecord.missionId,
                    })),
                  },
                }
              : {}),
            ...(childrenProjection ? { children: childrenProjection } : {}),
            // 记账行全量（append-only，顺序即记账顺序：旧 → 新）。
            checkpoints: checkpoints.map((checkpoint) => ({
              at: checkpoint.at,
              note: checkpoint.note,
            })),
            checkpoint_count: checkpoints.length,
            checkpoint_limit: MAX_MISSION_CHECKPOINTS,
            // 父聚合验收门的实时判定（与 core completeMission 的守门同一份函数、同一时刻的状态）。
            aggregation: {
              allowed: aggregation.allowed,
              reason: aggregation.reason,
              incomplete_child_ids: [...aggregation.incompleteChildIds],
              // 已结算但非 done 的 cancelled 子单显式分账（@since task_1797654725403_13）：
              // 结算只摘挡门资格，不与 done 混算 —— 审计读回看得见「谁是被叫停的」。
              cancelled_child_ids: [...aggregation.cancelledChildIds],
            },
            // 血统惰性重评的结局（R4）—— 读路径**如实报中间态**：证据不足（分支未合并 / push 未知）
            //   时不关单，这里报出重评结局码（沿用 core 的既有取值，不新造相位），
            //   调用方据此知道「还差一次合并」而不是「这条单没人管」。
            //   取值见 core/mission/reevaluation.ts 的 MissionLineageReevaluationCode；
            //   本轮没跑重评（无重评口 / 相位既不是待复核也不是 cancelled 墓碑）⇒ 不出现这个键（缺省即无键）。
            //   @since task_1798573317412_3：cancelled 墓碑上跑的是**收编转正**，结局码沿用同一份词表
            //   （adopted-reinstated / not-task-failed-cancel / no-adoption-evidence …），closed=true ⇒ 相位已是 done。
            ...(lineageOutcome
              ? {
                  lineage_reevaluation: {
                    code: lineageOutcome.code,
                    closed: lineageOutcome.closed,
                    evaluated: lineageOutcome.evaluated,
                    detail: lineageOutcome.detail,
                  },
                }
              : {}),
            // 挂起的阻塞提问（mission_1797807522734_24）：名下挂载任务里最早 askedAt 的一条
            //   （任务号 + 问题摘要 + 等待时长）。没有 ⇒ 缺省即无键（与 parent_id 同一口径）。
            //   回答走 stratix_task_steer（对挂着提问的任务，指令即回答）。
            ...((() => {
              const pending = earliestPendingQuestionOfMission(state.tasks ?? [], mission.id);
              return pending ? { pending_question: pending } : {};
            })()),
          },
          tasks: tasks.map((task) => ({
            id: task.id,
            character: { id: task.characterId, name: characterName(state, task.characterId) },
            status: task.status,
            // 挂着阻塞提问的任务带 pending_question（有才出现）：问题摘要 + 等待时长，
            //   与 mission 块的 pending_question 同一份投影 —— 派单方不必点开单条就知道谁在问。
            ...((() => {
              const pending = pendingQuestionOf(task);
              return pending ? { pending_question: pending } : {};
            })()),
          })),
          task_totals: {
            total: tasks.length,
            completed: tasks.filter((task) => task.status === 'completed').length,
            running: tasks.filter((task) => task.status === 'running').length,
            failed: tasks.filter((task) => task.status === 'failed').length,
          },
        },
      });
    }

    // 列模式：按创建时间倒序（同一毫秒内保持既有顺序 —— 排序稳定，不让同刻条目乱跳）。
    const ordered = [...effective].sort((a, b) => b.createdAt - a.createdAt);
    // 挂起提问计数（mission_1797807522734_24）：mission id → 名下挂着阻塞提问的条数。
    //   先扫一遍 tasks 建索引，避免列表投影里对每条 mission 全量扫 tasks（O(m×t) → O(m+t)）。
    const pendingQuestionCounts = new Map<string, number>();
    for (const task of state.tasks ?? []) {
      const pending = pendingQuestionOf(task);
      if (pending === null || !task.missionId) continue;
      pendingQuestionCounts.set(task.missionId, (pendingQuestionCounts.get(task.missionId) ?? 0) + 1);
    }
    const total = ordered.length;
    const items = ordered.slice(0, limit);
    return toToolResult({
      ok: true,
      data: {
        missions: {
          returned: items.length,
          total,
          truncated: total > items.length,
          items: items.map((mission) => {
            // 父子关系（有才出现）：作为子任务时回父 id；拆解过的父任务回声明的子任务数
            //（记录权威），legacy 父任务回名册里 parentId 指向它的条数 —— 都是单值，无界输出零风险。
            const childCount = mission.decomposition
              ? mission.decomposition.children.length
              : auditRoster.filter((item) => item.parentId === mission.id).length;
            return {
              id: mission.id,
              title: mission.title,
              phase: mission.phase,
              priority: missionPriorityOf(mission),
              // 任务级标签（与单条模式同一口径；没挂标签时是空数组）。
              labels: [...(mission.labels ?? [])],
              unit_count: mission.unitIds.length,
              created_at: mission.createdAt,
              depends_on: [...(mission.dependsOn ?? [])],
              ...(mission.parentId ? { parent_id: mission.parentId } : {}),
              ...(childCount > 0 ? { child_count: childCount } : {}),
              // 挂起的阻塞提问条数（mission_1797807522734_24，有才出现）：>0 时派单方知道
              //   这条编组名下有 worker 在等人回话；详情用单条模式（带任务号与问题原文）。
              ...((pendingQuestionCounts.get(mission.id) ?? 0) > 0
                ? { pending_question_count: pendingQuestionCounts.get(mission.id) }
                : {}),
            };
          }),
        },
        limit,
      },
    });
  },
};

/**
 * 批量改编组任务的条数上限（@since mission_1797126419047_14 R2）。
 * why 要有上限：一次改几十条时回执与写盘成本都上去了，且一次调用把几十条单子一起改容易误伤。
 */
const MAX_MISSION_UPDATE_BATCH = 64;

/**
 * 读任务级标签（形状 → 词表**两段**校验）。
 *
 * why 先形状后词表：形状不对是入参问题（invalid_arguments），不在词表里是词表问题（unknown_label）——
 *   与 stratix_task_enqueue / stratix_worker_profile_set 同一口径（两件事，两个错误码，别混）。
 * why 不 trim 标签本体：带空白的标签是「形式不合法」，洗白它会把拼错的标签变成另一个标签。
 */
function readMissionLabels(args: Readonly<Record<string, unknown>>, host: McpHost): string[] | undefined {
  const value = args.labels;
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) {
    throw new McpToolError('invalid_arguments', '参数 labels 必须是字符串数组');
  }
  if (value.length > MAX_MISSION_LABELS) {
    throw new McpToolError('invalid_arguments', `参数 labels 超过 ${MAX_MISSION_LABELS} 条上限`, {
      hint: '标签挂在任务上是为了聚合 —— 挑最贴切的那几个',
    });
  }
  const labels = value.map((item: unknown, index: number) => {
    if (typeof item !== 'string' || item.trim().length === 0) {
      throw new McpToolError('invalid_arguments', `参数 labels[${index}] 必须是非空字符串`);
    }
    return item;
  });
  const store = host.labelStore;
  if (!store) {
    throw new McpToolError('internal_error', '本进程没有标签词表存储（未接 dataDir 的宿主）', {
      hint: '标签必须在受控词表里；改走与 service 同进程的 HTTP /mcp 端点',
    });
  }
  const validation = validateLabels(store.load(), labels);
  if (!validation.valid) {
    throw new McpToolError('unknown_label', `标签不在受控词表里：${validation.unknown.join('、')}`, {
      details: { unknown: [...validation.unknown] },
      hint: '先 stratix_label_define（action=list）看现有标签；要用的标签不在词表里就先 add（action=add）',
    });
  }
  return labels;
}

/**
 * 读要改的编组任务 id 列表（单条 `mission_id` 或批量 `mission_ids`；去重、保序；形状不对直接拒）。
 * why 去重：同一个 id 传两次不该改两次（回执里也不该出现两条同一条的单子）。
 *
 * why 单条与批量都收（@since mcp-interface-layering-r1）：**能力与 stratix_mission_create 对齐** ——
 *   建单是单条寻址（给一条 mission_id），改单条却得把 id 包进数组（"同一件事两种写法"）。
 *   现在两条都给：改一条给 mission_id，批量给 mission_ids（两个都给 = 合并去重）。
 */
function readMissionIds(args: Readonly<Record<string, unknown>>): string[] {
  const single = optionalString(args, 'mission_id');
  const value = args.mission_ids;
  if (value === undefined || value === null) {
    if (single === undefined) {
      throw new McpToolError('invalid_arguments', '参数 mission_id / mission_ids 缺失', {
        hint: `补齐 mission_id（改一条）或 mission_ids（批量改；上限 ${MAX_MISSION_UPDATE_BATCH} 条）`,
      });
    }
    return [single];
  }
  if (!Array.isArray(value)) {
    throw new McpToolError('invalid_arguments', '参数 mission_ids 必须是字符串数组');
  }
  if (value.length === 0) {
    throw new McpToolError('invalid_arguments', '参数 mission_ids 不能为空', {
      hint: '要改哪几条就传哪几条的 id；不传 = 不知道改谁',
    });
  }
  if (value.length > MAX_MISSION_UPDATE_BATCH) {
    throw new McpToolError('invalid_arguments', `参数 mission_ids 超过 ${MAX_MISSION_UPDATE_BATCH} 条上限`, {
      hint: '分批改 —— 一次改太多回执也超出上下文预算',
    });
  }
  const ids: string[] = [];
  const push = (id: string): void => {
    if (!ids.includes(id)) ids.push(id);
  };
  if (single !== undefined) push(single);
  for (const [index, item] of value.entries()) {
    if (typeof item !== 'string' || item.trim().length === 0) {
      throw new McpToolError('invalid_arguments', `参数 mission_ids[${index}] 必须是非空字符串`);
    }
    push(item.trim());
  }
  return ids;
}

/**
 * 读 `units` 覆盖段（改指派名单）—— 形状校验 + 角色 id 映射 + **存在性校验**。
 *
 * why 存在性要在这里判（core 的对账口径是「静默剔除」）：
 *   建单时剔掉不存在的单位还能报 dropped_units（建单人看得见名单缩水了几个人）；
 *   改名单是**合同动作**（这单必须落在这些单位上 —— 派单面按名单钉车道，名单里少一个人
 *   就是这单没人接）⇒ 不存在的单位 id 直接拒收（invalid_arguments），不静默剔。
 *
 * @returns 缺省（没传 units）= undefined（不改名单）；否则是解析后的战场单位 id 名单 + 映射说明。
 */
function readUnitsPatch(
  args: Readonly<Record<string, unknown>>,
  state: WorldState
): { readonly unitIds: readonly string[]; readonly mapped: ResolvedUnits['mapped'] } | undefined {
  const requested = optionalStringArray(args, 'units');
  if (requested === undefined) return undefined;
  if (requested.length > MAX_SELECTION_SIZE) {
    throw new McpToolError('invalid_arguments', `units 超过 ${MAX_SELECTION_SIZE} 条上限`, {
      hint: '拆成多条编组任务，或先收窄指派范围',
    });
  }
  let resolved: ResolvedUnits;
  try {
    resolved = resolveUnitsArgument(state, requested);
  } catch (error) {
    // 解析器（unit-roster.ts）的文案是**建单**口径（"本次没有建出任何编组任务"）——
    //   改名单时同一件事的说法不一样，这里换成本次动作的说法，机器细节（details）原样带走。
    if (error instanceof McpToolError) {
      throw new McpToolError('invalid_arguments', `改名单失败：${error.message}`, {
        hint:
          'units 的每一项都须为 unit_character_ 前缀的战场单位 id，可用 stratix_registry 查 units 段；'
          + '传 character_ 前缀的角色 id 时必须是名册里真实存在的那个（本次没有改动任何编组任务）',
        details: error.details,
      });
    }
    throw error;
  }
  // 存在性校验：解析后的每一个单位 id 都必须在战场上真实存在（改名单**不静默剔除**）。
  const known = new Set(state.units.map((unit) => unit.id));
  const missing = resolved.unitIds.filter((unitId) => !known.has(unitId));
  if (missing.length > 0) {
    throw new McpToolError(
      'invalid_arguments',
      `units 里的战场单位 id「${missing[0]}」在战场上不存在（本次没有改动任何编组任务）`,
      {
        hint:
          '改名单的单位 id 必须真实存在（改名单**不静默剔除**不存在的单位）；'
          + '用 stratix_registry 查 units 段里真实存在的战场单位 id（unit_character_ 前缀）',
        details: { unit_ids: missing },
      }
    );
  }
  // 去重（保持顺序）—— core 的 normalizeUnitIds 也去重，两边口径一致。
  return { unitIds: Array.from(new Set(resolved.unitIds)), mapped: resolved.mapped };
}

/**
 * 名单落地（@since task_1798080315930_23）—— 只发 core 的 `mission.assign` 命令。
 *
 * why 走 core 而不是工具层账本：名单的真相在 core 世界态（mission.unitIds）——
 *   派单面的「units 钉死点名角色」判定、status / confirm 的读回面都读那一份；
 *   账本那份只管 priority / labels / brief（三个非相位字段）。
 *
 * why 要回读核对：core 拒收时**不抛错**（命令照发、状态机静默不动）——
 *   不回读就会把「没换成」当成「换成了」（调用方据此以为车道已经换好）。
 *
 * why 要回滚：整批要么全成要么全不成 —— 中途失败时把已改的那几条恢复成原名单，
 *   不留「改了一半」的现场（半改的名单比不改更坏：派单面会按半份名单钉车道）。
 */
function applyUnitsRoster(
  host: McpHost,
  targets: readonly MissionView[],
  unitIds: readonly string[]
): void {
  const applied: Array<{ readonly id: string; readonly previous: readonly string[] }> = [];
  try {
    for (const mission of targets) {
      const previous = [...mission.unitIds];
      host.dispatchCommand({
        type: 'mission.assign',
        missionId: mission.id,
        unitIds: [...unitIds],
      });
      const now = (host.getWorldState().missions ?? []).find((item) => item.id === mission.id);
      if (!now || !sameRoster(now.unitIds, unitIds)) {
        throw new McpToolError(
          'invalid_arguments',
          `编组任务「${mission.title}」的指派名单没换成（core 未受理这次改名单，本次没有改动任何编组任务）`,
          {
            details: {
              code: 'mission_units_not_applied',
              mission_id: mission.id,
              phase: now?.phase ?? null,
            },
            hint:
              '名单只在 draft / pending 相位可改；要给在跑的编组任务换车道，'
              + '先用 stratix_mission_withdraw 撤回确认（running 且名下零挂载）退回 pending，再改 units',
          }
        );
      }
      applied.push({ id: mission.id, previous });
    }
  } catch (error) {
    // 回滚：已改的那几条恢复原名单（core 的 assign 同样管回滚 —— 相位随名单回到原处）。
    for (const entry of applied) {
      host.dispatchCommand({
        type: 'mission.assign',
        missionId: entry.id,
        unitIds: [...entry.previous],
      });
    }
    throw error;
  }
}

/** 两份名单是不是同一批人（顺序不计 —— 名单是集合语义）。 */
function sameRoster(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const left = new Set(a);
  return b.every((unitId) => left.has(unitId));
}

/**
 * `stratix_mission_update` —— 改既有编组任务（mission）的**四个字段**：
 *   priority（P0–P3）、labels（受控词表里的 <命名空间>:<名字>）、units（战场单位名单）
 *   与 brief 四段正文，支持一次改多条（批量）。
 *
 * why 独立成工具（而不是塞进 status / create）：状态机铁律是「一个工具只对应一个状态迁移或一个只读查询」
 *   （MCP-SPEC §1.1）—— 这里是第三个动作：改元数据（**不动收尾相位**），既不是查询也不是建单。
 *
 * why 落文件面账本而不是改世界态：编组任务的 priority / labels **没有 core 侧通道**
 *   （`mission.create` 命令只带 priority / brief / dependsOn；core 的任务域写入面在本单写范围之外）
 *   —— 工具层另开一条文件面（与标签词表、能力登记表、双轨合成记录同一类，见 §2.29 / §2.57）。
 *   相位一个字都不动：改优先级与标签**不是**相位迁移（相位仍由 core 的状态机裁决）。
 *
 * why units 不走账本（@since task_1798080315930_23）：名单**有** core 侧通道（`mission.assign`
 *   命令）—— 名单的真相本来就住在 core 世界态（mission.unitIds）：派单面的「units 钉死点名角色」
 *   判定、status / confirm 的读回面都读那一份。改名单若另开文件面，两份真相必然漂移
 *   （账本说派给 A、core 说派给 B ⇒ 派单按谁算？）。所以 units 走 core、其余三项走账本，
 *   各自单一出处。代价是名单改动会带着相位在 draft ⇄ pending 之间动（core 的指派口径），
 *   confirmed / running / 终态一律改不了（拒收，零副作用）。
 *
 * why 整批要么全成要么全不成：批量调优先级最怕「改了一半」—— 调用方拿到回执会以为全改成了。
 */
export const missionUpdateTool: ToolSpec = {
  name: 'stratix_mission_update',
  domain: 'mission',
  verb: 'update',
  order: 6.5,
  description: [
    '改既有编组任务（mission）的优先级、任务级标签、指派名单（units）与/或 brief 四段正文（requirements / acceptance / deliverables / constraints），支持一次改多条（批量）。',
    '何时用：某几条编组任务的优先级定错了（要批量提上来 / 压下去）；要给任务打标签，让 UI 能按标签聚合任务（不用再 grep 标题）；**指派名单派错了车道**（上游限流 / 车道故障后要换人重派）—— 改 units，不必撤单重建；**brief 写错了**（路径写漏、验收判据写歪、交付物清单写坏）—— 改这一段，不必将整条任务撤掉重建。',
    '何时不用：建单时就想定好 —— 用 stratix_mission_create 的 priority / labels / units / brief 参数；只查 —— 用 stratix_mission_status；**放行**待确认的编组任务 —— 用 stratix_mission_confirm（它只放行，不改名单）。',
    '边界：只碰四个字段（priority / labels / units / brief）—— **终态一个字都不改**（收尾照旧走 stratix_mission_complete / stratix_mission_cancel）；',
    `priority 只能是 P0/P1/P2/P3（P0 最高）；labels 是**替换**语义（传什么就是什么，传空数组 = 清空标签），标签必须在受控词表里（上限 ${MAX_MISSION_LABELS} 个）；`,
    'brief 是**逐段覆盖**（部分更新）：只传要改的那几段，没传的段一个字都不动；某段传空串 = 该段清空（读回时那一段消失）。',
    `units 是**替换**语义（传什么就是什么；传空数组 = 清空名单，任务退回待指派草稿 draft）：每一项都须为名册里**真实存在**的战场单位 id（unit_character_ 前缀；用 stratix_registry 查 units 段），上限 ${MAX_SELECTION_SIZE} 条；传 character_ 前缀的**角色 id**也行（名册里唯一命中就自动映射成它的战场单位，回执 units_mapped 记下这次映射）。**不存在的单位 id ⇒ invalid_arguments**（改名单**不静默剔除** —— 与建单口径不同：建单剔未知单位并在 dropped_units 里报数，改名单是「这单必须落在这些单位上」的合同动作，静默剔人等于派错车道）。改名单只在 **draft / pending** 相位可做（confirmed / running 的名单**已经生效** ⇒ 拒收，details.code=mission_units_locked）：要给在跑的编组任务换车道，先用 stratix_mission_withdraw 撤回确认（running 且名下零挂载）退回 pending，再改 units。`,
    '整批要么全成要么全不成（有一条不在名册 / 已收尾 / 标签不合法 / 名单里有不存在的单位 / 相位不允许改名单 ⇒ 一条都不改，账本一个字都不动）。',
    '落点：priority / labels / brief 落 <dataDir>/mission-metadata.json（不进 WorldState、不走状态机）；**units 落 core 世界态**（mission.assign 命令）—— 与建单时同一份真相（派单面按名单钉车道、stratix_mission_status 与 stratix_mission_confirm 都按这份名单读回）。改完用 stratix_mission_status 读回，用 stratix_mission_ready 看新的就绪排序。',
    '寻址：改一条给 mission_id，批量给 mission_ids（与 stratix_mission_create 的单条寻址对齐；两个都给 = 合并去重）。',
    '错误：invalid_arguments（mission_id 与 mission_ids 都缺失 / mission_ids 为空 / priority 不在 P0–P3 / labels 不是数组或超上限 / units 不是数组或超上限 / units 里的单位 id 在战场上不存在 / 相位不允许改名单 / brief 段不是字符串或超长 / 四个都没给）/ mission_not_found（id 不在名册里）/ mission_terminal（已收尾，终态不改写）/ unknown_label（标签不在受控词表里）/ internal_error（本进程没有数据目录，或账本读不出来）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      mission_id: {
        type: 'string',
        minLength: 1,
        description:
          '要改的那**一条**编组任务 id（与 stratix_mission_create 的寻址方式对齐：建单给一条，改单条也给一条）；'
          + '要一次改多条就用 mission_ids。',
      },
      mission_ids: {
        type: 'array',
        items: { type: 'string', minLength: 1 },
        minItems: 1,
        maxItems: MAX_MISSION_UPDATE_BATCH,
        description: `要改的编组任务 id 列表（批量；上限 ${MAX_MISSION_UPDATE_BATCH} 条；重复的 id 只算一条）。`,
      },
      priority: {
        type: 'string',
        enum: [...MISSION_PRIORITIES],
        description: '新的优先级：P0 最高、P3 最低。**不传 = 不改优先级**。',
      },
      labels: {
        type: 'array',
        items: { type: 'string', minLength: 1, maxLength: 100 },
        maxItems: MAX_MISSION_LABELS,
        description:
          `新的标签清单（**替换**语义：传什么就是什么；传空数组 = 清空标签）。`
          + `与 stratix_mission_create 的 labels 同一词表：受控词表里的 <命名空间>:<名字>（kind / lang / domain / skill 四种命名空间）；`
          + `上限 ${MAX_MISSION_LABELS} 个；不在词表里 ⇒ unknown_label。`,
      },
      brief: {
        type: 'object',
        properties: {
          requirements: {
            type: 'string',
            maxLength: MAX_BRIEF_FIELD_LEN,
            description: '需求正文（要做什么）。**不传 = 不动这一段**；传空串 = 清空这一段。',
          },
          acceptance: {
            type: 'string',
            maxLength: MAX_BRIEF_FIELD_LEN,
            description: '验收标准（怎样算做完）。**不传 = 不动这一段**；传空串 = 清空这一段。',
          },
          deliverables: {
            type: 'string',
            maxLength: MAX_BRIEF_FIELD_LEN,
            description:
              '交付物清单（交什么出来）。**不传 = 不动这一段**；传空串 = 清空这一段。'
              + '只读参考路径写成「先读 xxx」「参考 xxx」或单列 readPaths 段 —— 派单预检只判写语义路径，'
              + '读语义路径不判写授权。',
          },
          constraints: {
            type: 'string',
            maxLength: MAX_BRIEF_FIELD_LEN,
            description: '约束（不能碰什么 / 必须怎么做）。**不传 = 不动这一段**；传空串 = 清空这一段。',
          },
        },
        additionalProperties: false,
        description:
          '要改的 brief 四段（逐段覆盖 —— 只传改的那几段，没传的段沿用原值）。'
          + '改完用 stratix_mission_status 读回；派单预检判的也是改过之后的 brief。',
      },
      units: {
        type: 'array',
        items: { type: 'string', minLength: 1 },
        maxItems: MAX_SELECTION_SIZE,
        description:
          `新的指派名单（**替换**语义：传什么就是什么；传空数组 = 清空名单，任务退回待指派草稿 draft）。`
          + `每一项都须为名册里**真实存在**的战场单位 id（unit_character_ 前缀；用 stratix_registry 查 units 段），`
          + `上限 ${MAX_SELECTION_SIZE} 条；传 character_ 前缀的**角色 id**也行（名册里唯一命中就自动映射成它的战场单位，`
          + `回执 units_mapped 记下这次映射）。`
          + `**不传 = 不改名单**；不存在的单位 id ⇒ invalid_arguments（不静默剔除）；只在 draft / pending 相位可改。`,
      },
    },
    required: [],
    additionalProperties: false,
  },
  errors: [
    'invalid_arguments',
    'mission_not_found',
    'mission_terminal',
    'unknown_label',
    'internal_error',
  ],
  readOnly: false,
  handler: (args, host) => {
    const missionIds = readMissionIds(args);
    const priority = optionalEnum(args, 'priority', MISSION_PRIORITIES);
    const labels = readMissionLabels(args, host);
    // brief 覆盖（@since task_1797386391433_32 · mission_1797384301306_34）：逐段覆盖，
    //   不传的段沿用原值 —— 部分更新语义（brief 写错只改错的那段，不必撤掉重建整条任务）。
    const briefPatch = readBriefPatch(args);
    const state = host.getWorldState();
    // units 覆盖（@since task_1798080315930_23）：改指派名单 —— 运营死因（上游限流 / 车道故障）
    //   重派换车道的正路（名单钉死了点名角色时改道一律不许，见 docs/MISSION-GOVERNANCE.md 的
    //   「units 记名判据」一节）。形状 / 映射 / 存在性都在这里判（解析与 stratix_mission_create
    //   同一份口径），差别只在「不存在的单位」：建单剔未知单位并在 dropped_units 里报数，
    //   改名单**直接拒收** —— 改名单是「这单必须落在这些单位上」的合同动作，静默剔人等于派错车道。
    const unitsPatch = readUnitsPatch(args, state);
    if (
      priority === undefined &&
      labels === undefined &&
      briefPatch === undefined &&
      unitsPatch === undefined
    ) {
      throw new McpToolError(
        'invalid_arguments',
        'priority、labels、units 与 brief 至少给一个（都不给 = 没有要改的字段）',
        { hint: '改优先级传 priority（P0/P1/P2/P3）；改标签传 labels（词表内的 <命名空间>:<名字>）；改指派名单传 units（真实存在的战场单位 id）；改 brief 传 brief（只传改的那几段）' }
      );
    }
    // 账本（priority / labels / brief）只在真要改账本字段时才需要 dataDir ——
    //   只改名单的那次调用不碰账本（名单的真相在 core 世界态，不在文件面）。
    const needsLedger = priority !== undefined || labels !== undefined || briefPatch !== undefined;
    const dataDir = needsLedger ? requireDataDir(host) : null;
    const missions = state.missions ?? [];
    const byId = new Map(missions.map((mission) => [mission.id, mission]));
    const ledger = readMissionMetadataLedger(host);

    // 整批先全判一遍：任何一条不合法 ⇒ 整批不落盘（账本一个字都不动）。
    const targets = missionIds.map((id) => {
      const mission = byId.get(id);
      if (!mission) {
        throw new McpToolError('mission_not_found', `编组任务「${id}」不在名册里`, {
          hint:
            '用 stratix_mission_status 的列表模式确认 id；名册每副本只留 100 条 —— 在办的一条不丢，终态历史按收尾先后排队、最早收尾的先被挤出',
        });
      }
      return mission;
    });

    const updates: Record<string, Omit<MissionMetadataEntry, 'updatedAt'>> = {};
    const effective = new Map<
      string,
      { readonly priority: string; readonly labels: readonly string[]; readonly brief?: MissionBrief }
    >();
    for (const mission of targets) {
      const patch = {
        ...(priority !== undefined ? { priority } : {}),
        ...(labels !== undefined ? { labels } : {}),
      };
      // 域规则仍由包纯函数裁决（只碰非相位字段；终态拒收）——
      //   brief 也是非相位字段，同一条「终态不改写」纪律由这一道门兜住。
      const step = applyMissionMetadata(mission, patch);
      if (step.error) {
        throw new McpToolError(
          'mission_terminal',
          `编组任务「${mission.id}」已收尾（${mission.phase}），终态不改写`,
          { hint: '终态历史不重写（与改名同一纪律）—— 要改的是还在办的那几条' }
        );
      }
      // 改名单的相位闸（@since task_1798080315930_23）：名单只在 draft / pending 可改 ——
      //   confirmed / running 的名单**已经生效**（派单面按名单钉车道），要换车道先撤回确认退回 pending。
      if (unitsPatch !== undefined && mission.phase !== 'draft' && mission.phase !== 'pending') {
        throw new McpToolError(
          'invalid_arguments',
          `编组任务「${mission.title}」当前是 ${mission.phase} 相位，指派名单已生效不能改（本次没有改动任何编组任务）`,
          {
            details: { code: 'mission_units_locked', mission_id: mission.id, phase: mission.phase },
            hint:
              '改名单只在 draft / pending 相位可做；要给在跑的编组任务换车道，'
              + '先用 stratix_mission_withdraw 撤回确认（running 且名下零挂载）退回 pending，再改 units',
          }
        );
      }
      const previous = ledger.missions[mission.id];
      const effectivePriority = priority ?? previous?.priority ?? mission.priority;
      const effectiveLabels = labels ?? previous?.labels ?? mission.labels ?? [];
      // brief 覆盖是**累加**的补丁：这次的段盖上次的段，没传的段沿用上次盖过的值。
      const briefPatchNext = briefPatch
        ? { ...(previous?.brief ?? {}), ...briefPatch }
        : previous?.brief;
      // 合成后的有效 brief（世界态建单值 ⊕ 账本覆盖 ⊕ 本次覆盖）—— 回执里回的是**有效值**。
      const effectiveBrief = mergeMissionBrief(
        mergeMissionBrief(mission.brief, previous?.brief),
        briefPatch,
      );
      const entry: Omit<MissionMetadataEntry, 'updatedAt'> = {
        // 确认时刻锚点原样带上（@since task_1798037696563_18）：账本写入是**整条覆盖**语义，
        //   不带过去就会把 confirm 记下的时刻抹掉 —— 改个标签不该抹掉「什么时候确认的」这个事实。
        ...(previous?.confirmedAt !== undefined ? { confirmedAt: previous.confirmedAt } : {}),
        ...(effectivePriority !== undefined ? { priority: effectivePriority } : {}),
        ...(labels !== undefined || effectiveLabels.length > 0
          ? { labels: [...effectiveLabels] }
          : {}),
        ...(briefPatchNext ? { brief: briefPatchNext } : {}),
      };
      updates[mission.id] = entry;
      effective.set(mission.id, {
        priority: effectivePriority ?? DEFAULT_MISSION_PRIORITY,
        labels: [...effectiveLabels],
        ...(effectiveBrief ? { brief: effectiveBrief } : {}),
      });
    }

    // 名单落地（@since task_1798080315930_23）：只发 core 的 mission.assign 命令 ——
    //   名单的真相在 core 世界态（派单面按名单钉车道、status / confirm 都按这份名单读回），
    //   不走工具层的账本。整批要么全成要么全不成：中途失败 ⇒ 已改的那几条回滚成原名单。
    if (unitsPatch !== undefined) {
      applyUnitsRoster(host, targets, unitsPatch.unitIds);
    }

    // 账本落地（priority / labels / brief 才有账本字段；只改名单的那次调用一个字都不落）。
    if (dataDir !== null) {
      writeMissionMetadata(dataDir, updates);
    }

    // 回执的相位与名单读**改完之后**的世界态（补名单会带着相位从 draft 走到 pending，反之亦然）。
    const afterState = host.getWorldState();
    const updated = targets.map((mission) => {
      const after = (afterState.missions ?? []).find((item) => item.id === mission.id) ?? mission;
      const eff = effective.get(mission.id);
      return {
        id: after.id,
        title: after.title,
        phase: after.phase,
        priority: eff?.priority ?? DEFAULT_MISSION_PRIORITY,
        labels: [...(eff?.labels ?? [])],
        // 名单与 stratix_mission_confirm 的回执同一形状（id + 名字）—— 两入口不许各说各话。
        units: after.unitIds.map((unitId) => ({
          id: unitId,
          name: unitName(afterState, unitId),
        })),
        ...(eff?.brief ? { brief: { ...eff.brief } } : {}),
      };
    });

    return toToolResult({
      ok: true,
      data: {
        updated_count: updated.length,
        updated,
        priority: priority ?? null,
        labels: labels ?? null,
        brief: briefPatch ?? null,
        // 名单回执（与 confirm / status 同一形状：[{ id, name }]）；没改名单时是 null。
        units:
          unitsPatch !== undefined
            ? (unitsPatch.unitIds.map((unitId) => ({
                id: unitId,
                name: unitName(afterState, unitId),
              })))
            : null,
        // 映射说明（审计面，与建单同款口径）：传了角色 id、工具把它映射成战场单位时逐条记下。
        ...(unitsPatch !== undefined && unitsPatch.mapped.length > 0
          ? {
              units_mapped: unitsPatch.mapped.map((mapping) => ({
                from: mapping.from,
                to: mapping.to,
                character_id: mapping.character_id,
                character_name: mapping.character_name,
              })),
            }
          : {}),
        poll: {
          tool: 'stratix_mission_status',
          args: { mission_id: updated[0]?.id ?? missionIds[0] },
        },
        next: {
          tool: 'stratix_mission_ready',
          args: {},
          hint: '优先级改了之后用就绪队列看新的排序（改过的优先级真的进排序）',
        },
      },
    });
  },
};

/**
 * `stratix_mission_checkpoint` —— 往一条编组任务上记一条检查点（append-only 记账行）。
 *
 * why 独立成工具而不是塞进 mission_status：状态机铁律是"一个工具只对应一个状态迁移或一个只读查询"
 * （MCP-SPEC §1.1）；记账是**写**动作、状态查询是**读**动作，混在一起就得加万能参数。
 * 也不并进 mission_create：记账发生在任务推进途中，创建早已发生（合并发生在工具内部是原则二，
 * 但合并的是"一次业务动作里的既有迁移"，不是"把不同动作压进一个工具"）。
 */
export const missionCheckpointTool: ToolSpec = {
  name: 'stratix_mission_checkpoint',
  domain: 'mission',
  verb: 'checkpoint',
  // 清单位次：mission 域聚在一起（§2 的条目号只作文档锚点，见 docs/MCP-SPEC.md §2.0）。
  order: 7,
  description: [
    '往一条编组任务上记一条检查点 —— append-only 的一行记账（这一刻发生了什么）。',
    '何时用：长任务推进过程中留下可追溯的痕迹 —— 派了谁、卡在哪一步、阶段性结论是什么。',
    '何时不用：想写任务本身的契约（需求 / 验收标准 / 交付物）—— 那是 brief（stratix_mission_create 的 brief 段），不是记账；',
    '只想看任务当前相位 —— 用 stratix_mission_status。',
    '边界：记账**不改相位**（draft / pending / confirmed / running 都能记）；终态（done / cancelled）拒绝，',
    '回 mission_terminal（终态不改写历史，与 core 的终态铁律同口径）。note 上限 500 码点（MCP 侧自设，',
    '防超长文本进状态广播）；每条任务最多留 64 条（core 的 MAX_MISSION_CHECKPOINTS，超限丢最旧）。',
    '记账是**静默**的（成功与否都不发通知 —— 记账是高频后台动作，逐条通知会冲垮通知队列）。',
    '取代证据（@since task_1798540112980_117 · R4）：以「交付取代证据：」开头的检查行是血统门 supersede',
    '放行道的证据行 —— 格式：交付取代证据：本单交付被返修编组任务 <替代单id> 取代，返修交付并回基线的合并提交为 <merge-commit>',
    '（工具会把字段改写成 canonical 句式再记账；字段残缺当场拒 invalid_arguments，不让证据静默失效）。',
    '错误：mission_not_found（任务不存在）/ mission_terminal（任务已收尾）/ invalid_arguments（note 为空或超长）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      mission_id: {
        type: 'string',
        minLength: 1,
        description: '编组任务 id（见 stratix_mission_status）。',
      },
      note: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_CHECKPOINT_NOTE_LEN,
        description: '这一刻发生了什么（一行记账）。上限 500 码点（MCP 侧自设）。',
      },
    },
    required: ['mission_id', 'note'],
    additionalProperties: false,
  },
  errors: ['mission_not_found', 'mission_terminal', 'invalid_arguments', 'internal_error'],
  readOnly: false,
  handler: (args, host) => {
    const missionId = requireString(args, 'mission_id');
    const note = requireString(args, 'note');
    // canonical 文案槽（取代证据行会被改写成 formatSupersedeCheckpointNote 的句式；其余照原样）。
    let canonicalNote = note;
    if (countCodePoints(note) > MAX_CHECKPOINT_NOTE_LEN) {
      throw new McpToolError(
        'invalid_arguments',
        `note 超过 ${MAX_CHECKPOINT_NOTE_LEN} 码点上限`,
        { hint: '把这次记账写短一点（只写这一刻发生了什么）' }
      );
    }
    // 取代证据行的写侧校验（@since task_1798540112980_117 · R4）：以「交付取代证据：」开头的
    //   检查点是**血统门 supersede 放行道的证据行**（关单守门按它裁决，格式契约见
    //   core/mission/lineage.ts 的 formatSupersedeCheckpointNote / parseSupersedeCheckpointNote）。
    //   写歪了（字段残缺）守门读不出来 ⇒ 放行道静默失效 —— 当场拒掉比事后救强；
    //   结构合法 ⇒ 改写成 canonical 文案再记账。非证据行（绝大多数记账）零影响。
    if (note.trimStart().startsWith(MISSION_SUPERSEDE_CHECKPOINT_PREFIX)) {
      const evidence = parseSupersedeCheckpointNote(note);
      if (!evidence) {
        throw new McpToolError(
          'invalid_arguments',
          '取代证据行格式不合法（本单交付被返修编组任务 <替代单id> 取代，返修交付并回基线的合并提交为 <merge-commit>）',
          {
            hint:
              '按「交付取代证据：本单交付被返修编组任务 <替代单id> 取代，' +
              '返修交付并回基线的合并提交为 <merge-commit>」句式重写；两个字段都不可缺',
          }
        );
      }
      canonicalNote = formatSupersedeCheckpointNote(evidence);
    }
    const noteToRecord = canonicalNote;

    const state = host.getWorldState();
    const mission = (state.missions ?? []).find((item) => item.id === missionId);
    if (!mission) {
      throw new McpToolError('mission_not_found', `编组任务「${missionId}」不存在`, {
        hint: '用 stratix_mission_status 或 stratix_world_snapshot 确认 mission id',
      });
    }
    // 终态拒绝：core 侧同样是静默拒绝（不改写历史），MCP 侧必须把"为什么没记上"说出来 ——
    // 静默失败会让调用方以为记上了。
    if (isTerminalPhase(mission.phase)) {
      throw new McpToolError(
        'mission_terminal',
        `编组任务「${mission.title}」已收尾（${mission.phase} 相位），不再接受记账`,
        { hint: '终态任务不改写历史；要继续就新建一条编组任务' }
      );
    }

    // 记账 —— 只发命令，落库由 core 裁决（append-only，超限丢最旧）。
    host.dispatchCommand({ type: 'mission.checkpoint', missionId, note: noteToRecord });

    // 回读核对：core 的记账是**静默**的（成功与否都不发通知），所以回执必须自己核实 ——
    // 没记上就如实报错，绝不假装成功。
    const after = (host.getWorldState().missions ?? []).find((item) => item.id === missionId);
    if (!after) {
      throw new McpToolError('internal_error', '编组任务在记账过程中消失了（不应发生）', {
        hint: '查服务端日志确认 core 运行时是否异常',
      });
    }
    const checkpoints = after.checkpoints ?? [];
    const last = checkpoints[checkpoints.length - 1];
    if (!last || last.note !== noteToRecord) {
      throw new McpToolError('internal_error', '检查点没有记上（core 未落地这条记账）', {
        hint: '确认 Stratix 运行时在本进程已启动后再记',
      });
    }

    return toToolResult({
      ok: true,
      data: {
        mission_id: after.id,
        title: after.title,
        phase: after.phase,
        note: last.note,
        at: last.at,
        // 计数即"这条任务记了多少条"（core 上限 64，超限丢最旧）。
        checkpoint_count: checkpoints.length,
        checkpoint_limit: MAX_MISSION_CHECKPOINTS,
        next: {
          tool: 'stratix_task_assign',
          args: { mission_id: after.id },
          hint: '派具体任务时带上 mission_id，任务终态会自动回报到这条编组任务',
        },
        poll: {
          tool: 'stratix_mission_status',
          args: { mission_id: after.id },
        },
      },
    });
  },
};

/**
 * **在制闸**（@since task_1797942340730_12）：确认**受理前**先看在制名额 —— 满了就零副作用拒收。
 *
 * why 有这道闸（真机事故 2026-12-22）：`stratix_mission_ready` 如实报
 *   `in_progress: 8 / wip_limit: 4 / capacity_available: 0`，六条 P1 编组任务照样 confirm 成功 ——
 *   在制上限此前只是**展示口径**，不是**受理守门**（死条文）。本闸把同一份上限接回受理路径。
 *
 * 口径（与 `stratix_mission_ready` 同一份实现，见 `wip-facts.ts`）：
 *   - 上限 = 调度策略里的在制上限段（missionWip：逐实例覆盖优先于全局 limit），没策略 ⇒ 缺省 2；
 *   - 在制 = 本副本 confirmed / running 的编组任务条数（`buildWipOccupancy`，与 in_progress 同集合）；
 *   - 判据 = 在制 >= 上限 ⇒ 拒（**恰好等于上限也拒** —— 那意味着「再来一条就超了」）；
 *   - 本次要确认的这条自己若已占名额（confirmed 相位的二次确认 —— token 预算闸那一步），
 *     **不重复计数**：confirmed → running 不新增在制名额（它已经在占），算两次会把「放行」
 *     误判成超限 —— 那会让 token 预算闸的第二步永远放不出来。
 *
 * 零副作用：判定在 `host.dispatchCommand` **之前**做 —— 拒了就不发命令，名册里不多一条、
 *   任务里不多一张、状态机一步不动（回读前后逐字相同）。
 */
interface WipGateBlock {
  /** 在制上限（读到的那个数）。 */
  readonly wip_limit: number;
  /** 在制条数（口径与 in_progress 一致 —— 含本次要确认的这条自己时也含）。 */
  readonly in_progress: number;
  /** 判定用的在制条数（不含本次这条自己占的名额）。 */
  readonly counted: number;
  /** 当前占用明细（occupant id + 相位 + 占用理由）—— 回执要能点名「谁占着」。 */
  readonly occupants: ReadonlyArray<{
    readonly id: string;
    readonly phase: string;
    readonly reason: string;
  }>;
}

function wipGateBlock(
  state: WorldState,
  mission: MissionView,
  host: McpHost
): WipGateBlock | null {
  const instanceId = scopeOf(mission.instanceId ?? null);
  const occupancy = missionWipOccupancy(state, instanceId);
  const wipLimit = readPolicyMissionWipLimit(host, instanceId);
  const selfCounted = occupancy.occupants.some((item) => item.id === mission.id);
  const counted = occupancy.count - (selfCounted ? 1 : 0);
  if (counted < wipLimit) return null;
  return {
    wip_limit: wipLimit,
    in_progress: occupancy.count,
    counted,
    occupants: occupancy.occupants.map((item) => ({
      id: item.id,
      phase: item.phase,
      reason: item.reason,
    })),
  };
}

/**
 * `stratix_mission_confirm` —— 确认一条待确认的编组任务（pending）并让它开工。
 *
 * why 独立成工具（@since v3.6，task_120）：此前 auto_confirm=false 造出的 pending 编组任务在 MCP 内是**死路** ——
 * 创建工具的描述自认「第一期 MCP 不提供确认工具」，确认权只在 UI 面板（docs/MCP-SPEC.md §4.2 的预留位）。
 * 外部 agent 造出 pending 任务后既不能放行、也不能撤 —— 评估报告 §4-2 / 困惑点 #6 记的就是这个缺口。
 *
 * 走**既有确认链**：只发 HudCommand.mission.confirm，accepted 由 core 状态机裁决
 * （decide + start 在 core 内部合并 → running；依赖未满足时守门拒绝，任务停在 pending）。
 * 工具侧不另写一套"能不能确认"的规则（§3.2：MCP 没有更宽松的通道）。
 */
/**
 * 记一条编组任务的**确认时刻锚点**（@since task_1798037696563_18 · mission_1797999789279_35）。
 *
 * why 落在**非相位账本**（mission-metadata.json）而不是 core：MissionView 没有 confirmedAt 字段，
 *   而 core 的写通道契约（HudCommand）不在本单写范围 ⇒ 锚点走既有的账本文件面（与 priority / labels 同款）。
 *   相位一个字都不动（core 仍是相位真相唯一）。
 *
 * @returns 锚点时刻（毫秒）；null = 本进程没有 dataDir 或账本写不上（调用方如实报 null，不假装有）。
 */
function recordMissionConfirmedAt(host: McpHost, missionId: string, at: number): number | null {
  const dataDir = host.dataDir;
  if (!dataDir) return null;
  try {
    const ledger = readMissionMetadataLedger(host);
    const previous = ledger.missions[missionId];
    // 账本写入是**整条覆盖**语义 ⇒ 必须把既有的 priority / labels / brief 一并带回，
    //   只写 confirmedAt 会把别的字段抹掉。
    writeMissionMetadata(dataDir, {
      [missionId]: {
        ...(previous?.priority !== undefined ? { priority: previous.priority } : {}),
        ...(previous?.labels !== undefined ? { labels: [...previous.labels] } : {}),
        ...(previous?.brief !== undefined ? { brief: previous.brief } : {}),
        confirmedAt: at,
      },
    });
    return at;
  } catch {
    return null;
  }
}

export const missionConfirmTool: ToolSpec = {
  name: 'stratix_mission_confirm',
  domain: 'mission',
  verb: 'confirm',
  order: 8,
  description: [
    '确认一条待确认的编组任务（mission，pending 相位）并让它开工 —— 直接落到 running。',
    '何时用：stratix_mission_create 用了 auto_confirm=false（或前置依赖当时没满足）造出停在 pending 的编组任务，',
    '现在条件具备了，放它开工。',
    '何时不用：任务还没指派任何人（draft 相位）—— 没有可确认的编组，调用会被拒并说明；',
    '任务已经确认过或在跑 —— 重复确认会被拒（回 illegal_transition）；',
    '任务已收尾（done / cancelled）—— 回 mission_terminal；',
    '想放行一条**角色任务** —— 用 stratix_task_assign。',
    '边界：只认 pending 相位（core 的 decide 口径，工具不另写一套）；确认 = 接单并开工（core 内部合并 decide + start），',
    '不产生终态墓碑。前置依赖未满足时 core 拒绝确认 —— 这**不是失败**：任务还在 pending，回执的',
    'blocked_by_dependencies 报出还差哪几个前置，等前置收尾后再确认一次即可。',
    '需求门依赖（前置是需求门那条编组任务时）：门只有显式关单（done）才算通过 —— 门被取消 / 没收尾时',
    '本条**不放行**，确认被拒（回 illegal_transition，message 点名门那条的 id / 门种类 / 当前相位，',
    'details.gates 给结构化事实，hint 给出路：重派问初任务或新建门任务）。原样重试没用（retryable=false）。',
    '确认不派活：确认只是让编组任务开工，具体做什么仍要派带 mission_id 的角色任务。',
    'token 确认闸：拆单预估总量超阈值时首次调用不停在 pending，而停在 confirmed，错误 details.code=token_budget_confirmation_required 并带预估总量、阈值与确认入口；父会话再次调用本工具才放行。未超阈值或拆单传 token_budget_threshold=null 时行为不变。',
    '在制闸：确认**之前**先看在制名额（与 stratix_mission_ready 同一份口径 —— 上限取调度策略里的在制上限段 missionWip，缺省 2；本副本 confirmed / running 的编组任务各占一个名额）—— 在制达到上限时本次确认被拒（invalid_arguments，details.code=wip_limit_reached，带当前占用明细：id / 相位 / 占用理由），**零副作用**（不发命令、不改状态）；腾出名额后再确认一次即可。',
    '错误：mission_not_found（任务不存在）/ illegal_transition（相位不对：draft 无编组可确认 / 已确认过 / token 超阈值待显式确认）/',
    'mission_terminal（任务已收尾）/ invalid_arguments（mission_id 为空 / 在制名额已满）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      mission_id: {
        type: 'string',
        minLength: 1,
        description: '编组任务 id（见 stratix_mission_status）。',
      },
    },
    required: ['mission_id'],
    additionalProperties: false,
  },
  errors: [
    'mission_not_found',
    'illegal_transition',
    'mission_terminal',
    'invalid_arguments',
    'internal_error',
  ],
  readOnly: false,
  handler: (args, host) => {
    const missionId = requireString(args, 'mission_id');

    // 存在性是**查**出来的（不是判出来的）：不在状态里就是 not-found。
    const before = (host.getWorldState().missions ?? []).find((item) => item.id === missionId);
    if (!before) {
      throw new McpToolError('mission_not_found', `编组任务「${missionId}」不存在`, {
        hint: '用 stratix_mission_status 列出编组任务，确认 id',
      });
    }
    // 终态拒绝：历史不改写（core 的终态铁律）。
    if (isTerminalPhase(before.phase)) {
      throw new McpToolError(
        'mission_terminal',
        `编组任务「${before.title}」已收尾（${before.phase} 相位），不能再确认`,
        { hint: '终态任务不改写历史；要继续就新建一条编组任务' }
      );
    }

    // 需求门依赖（task_1797091811197_5）：门没过 ⇒ 下游**不放行**，在派发前拦（零副作用：
    //   不发 confirm ⇒ 相位留在 pending、不建任务、不改门那条）。
    //   why 工具层自己判：core 的 confirm 守门只认普通依赖（cancelled 算满足），不认识需求门
    //   （门真相在需求门账本里，core 不读账本）—— 真机证据 2026-12-08 10:41（master 5e8fe523）：
    //   G0 需求门编组任务被 core 打成 cancelled 后，依赖它的实施子任务立刻可确认
    //   （confirmed=true / phase=running / blocked_by=None），G0 形同虚设。
    //   门判据：只有 phase='done' 才算门通过（cancelled / awaiting_review / running / pending 一律不算）。
    const gateOptions = gateDependencyOptions(host, [before]);
    const gateBlockers =
      before.phase === 'pending'
        ? unsatisfiedGateDependencies(before, host.getWorldState().missions ?? [], gateOptions)
        : [];
    if (gateBlockers.length > 0) {
      throw gateBlockError(before, gateBlockers);
    }

    // 在制闸（@since task_1797942340730_12）：受理前预检 —— 名额满了 ⇒ **零副作用拒收**
    //   （不发命令：名册不多一条、状态机一步不动）。
    //   why 只对 pending / confirmed 判：draft / running 本来就会被 core 拒（illegal_transition），
    //   抢在前面报「名额满」会把死因说错（那两条相位与在制名额无关）。
    if (before.phase === 'pending' || before.phase === 'confirmed') {
      const wipBlocked = wipGateBlock(host.getWorldState(), before, host);
      if (wipBlocked) {
        // 明细点名（occupant id + 相位 + 理由），消息里带前 10 条、details 里带全量。
        const listed = wipBlocked.occupants
          .slice(0, 10)
          .map((item) => `${item.id}（${item.phase} / ${item.reason}）`)
          .join('、');
        throw new McpToolError(
          'invalid_arguments',
          `在制名额已满（in_progress=${wipBlocked.in_progress} / wip_limit=${wipBlocked.wip_limit}）：` +
            `本副本 confirmed / running 的编组任务已占满在制上限，确认「${before.title}」被拒（零副作用）。` +
            `当前占用明细：${listed}${wipBlocked.occupants.length > 10 ? ' 等' : ''}`,
          {
            retryable: true,
            hint:
              '用 stratix_mission_ready 看在制占用明细（wip_occupants），先收掉腾位再确认；' +
              '要临时放宽用 stratix_dispatch_policy_set 调在制上限（missionWip）。',
            details: {
              code: 'wip_limit_reached',
              wip_limit: wipBlocked.wip_limit,
              in_progress: wipBlocked.in_progress,
              counted_excluding_self: wipBlocked.counted,
              occupants: wipBlocked.occupants,
            },
          },
        );
      }
    }

    // 确认 —— 只发命令，落相位由 core 裁决（decide + start 在 core 内部合并 → running；
    // 前置依赖未满足时守门拒绝，任务留在 pending）。
    host.dispatchCommand({ type: 'mission.confirm', missionId, decision: 'accept' });

    const state = host.getWorldState();
    const after = (state.missions ?? []).find((item) => item.id === missionId);
    if (!after) {
      throw new McpToolError('internal_error', '编组任务在确认过程中消失了（不应发生）', {
        hint: '查服务端日志确认 core 运行时是否异常',
      });
    }

    // 确认生效 = 相位**从 pending 走到了 running**（比对前后两份状态，不靠猜）：
    // 若确认前后都是 running（任务本来就在跑），core 拒绝了这次 decide —— 那不是成功。
    if (
      (before.phase === 'pending' || before.phase === 'confirmed')
      && after.phase === 'running'
    ) {
      // 确认时刻锚点（@since task_1798037696563_18 · mission_1797999789279_35）：
      //   core 的 MissionView 不持久化确认时刻，而在制占用明细要按确认时刻分档 ⇒ 锚点落非相位账本。
      //   记不上只 warn（锚点是可见性，不是确认本身的成败 —— 确认已经生效，不因记账失败被翻案）。
      const confirmedAt = recordMissionConfirmedAt(host, after.id, Date.now());
      if (confirmedAt === null) {
        console.warn(
          `[stratix_mission_confirm] 确认时刻锚点记不上（${after.id}）：本进程没有 dataDir 或账本不可写`,
        );
      }
      return toToolResult({
        ok: true,
        data: {
          mission_id: after.id,
          title: after.title,
          phase: after.phase,
          confirmed: true,
          ...(confirmedAt !== null ? { confirmed_at: confirmedAt } : {}),
          units: after.unitIds.map((unitId) => ({
            id: unitId,
            name: unitName(state, unitId),
          })),
          next: {
            tool: 'stratix_task_assign',
            args: { mission_id: after.id },
            hint: '派具体任务时带上 mission_id，任务终态会自动回报到这条编组任务',
          },
          poll: {
            tool: 'stratix_mission_status',
            args: { mission_id: after.id },
          },
        },
      });
    }

    if (after.phase === 'confirmed' && after.tokenBudget) {
      const budget = after.tokenBudget;
      throw new McpToolError(
        'illegal_transition',
        `编组任务「${after.title}」预估总 token ${budget?.estimatedTotalTokens ?? 0} 超过确认阈值 ${budget?.thresholdTokens ?? 0}，需要父会话显式确认`,
        {
          retryable: false,
          hint: '父会话确认接受该 token 档后，用同一 mission_id 再调一次 stratix_mission_confirm 放行',
          details: {
            code: 'token_budget_confirmation_required',
            mission_id: after.id,
            phase: after.phase,
            estimated_total_tokens: budget?.estimatedTotalTokens ?? 0,
            threshold_tokens: budget?.thresholdTokens ?? 0,
            unknown_estimates: budget?.unknownEstimates ?? 0,
            confirm: {
              tool: 'stratix_mission_confirm',
              args: { mission_id: after.id },
            },
          },
        }
      );
    }

    // 没到 running：两种可能 —— ① 前置依赖未满足，core 守门拒绝（任务还在 pending，**不是失败**）；
    // ② 相位本来就不对（draft 没编组可确认 / 已确认过）。
    if (after.phase === 'pending') {
      const missing = findMissingDependencies(after, state.missions ?? [], gateOptions);
      if (missing.length > 0) {
        return toToolResult({
          ok: true,
          data: {
            mission_id: after.id,
            title: after.title,
            phase: after.phase,
            confirmed: false,
            blocked_by_dependencies: missing,
            next: {
              tool: 'stratix_mission_status',
              args: { mission_id: after.id },
              hint: '前置任务收尾后再调一次 stratix_mission_confirm（依赖未满足时确认会被 core 拒绝）',
            },
            poll: {
              tool: 'stratix_mission_status',
              args: { mission_id: after.id },
            },
          },
        });
      }
    }

    throw new McpToolError(
      'illegal_transition',
      `编组任务「${after.title}」当前是 ${after.phase} 相位，只有待确认（pending）的编组任务能确认开工`,
      { hint: confirmRejectionHint(after.phase) }
    );
  },
};

/**
 * `stratix_mission_cancel` —— 撤掉一条**还没开工**的编组任务（draft / pending）；
 * 另外是**需求门卡住时的放弃出口**（mission_1796698998842_32 R1）。
 *
 * why 与 core 的 mission.cancel 分开（@since v3.6，task_120）：cancel 是「叫停」（任意非终态 →
 * cancelled，留终态墓碑，UI 的「停止任务」走这条）；本工具是「**撤掉**」—— 一条还没确认、还没开工的
 * 编组任务什么都没发生，世界态里不必留墓碑，外部 agent 清理自己造的悬空 / 探针任务走这条
 * （评估报告 §4-2：探针任务在 MCP 内「无法清理」）。
 *
 * 守卫在 core（machine.ts 的 canRemoveMission）：已确认 / 在跑 / 终态一律拒绝 —— 撤任务不等于撤活儿
 * （角色任务还在跑），终态则是历史不改写。工具侧只把"为什么没撤成"说出来，不另写一套相位规则。
 *
 * 放弃出口（R1）为什么可以开：门把一条 running 的任务拦下之后，MCP 面此前没有出口 —— mission.remove 只认
 * draft / pending，stratix_mission_complete 又被同一道门拦；没人回答问题时这道门永远关不掉，任务一直占着在制名额。
 * core 早就有 mission.cancel（叫停：任意非终态 → cancelled，留墓碑），界面一直有 —— 本单只是让 MCP 对
 * 「需求门卡住」这一类任务也能走它。**不放宽**「撤掉只限未开工」：没挂门、或门已 passed 的 running 任务
 * 进不了放弃分支，mission.remove 路径一个字不变（照旧 illegal_transition）。
 *
 * @since mission_1797038335850_21 R1d **受控释放口**：running / awaiting_review 且**挂载任务已结清**
 *   （名下没有任何非终态的角色任务）的编组任务也能被本工具叫停 —— 派 core 既有的 mission.cancel
 *   （转 cancelled 留墓碑，在制名额随终态归还）。
 *   why 要这个口子：WIP 死锁实证（2026-12-12 01:14 与 05:52-05:57 两轮，专用实例）——
 *   mission_1797017875280_20 / mission_1797025774403_2 等相位 running、挂载任务为 0（确认后从未派出）
 *   或全终态，撤不掉（mission.remove 只认 draft / pending）、关不掉（mission_complete 只认
 *   awaiting_review → done 且要求聚合验收），父会话只能手动假关单才能腾出在制名额。
 *   判据放在工具层（host.getWorldState() 自查）：core 只判相位，不认识「挂载任务」这件事。
 *   **不放宽**「撤任务不等于撤活儿」：名下还有在跑 / 待批准的挂载任务时仍然拒（illegal_transition）。
 */

/**
 * 挂载任务结清判定（受控释放口 R1d 的唯一判据）。
 *
 * 「挂载」= 角色任务带 mission_id 派发（那条 id 是终态回报链的钥匙）；「结清」= 名下**没有任何非终态**
 * 的挂载任务（终态口径取 @stratix-rts/task-engine 的 isTerminalTaskStatus —— 任务域只有那一份定义）。
 * why 在工具层判：core 的相位机只认 mission 自己的相位，不认识挂载任务（core 零 IO 铁律）；
 *   而「这条单还有没有活儿在跑」正是释放口该不该放行的唯一问题。
 */
function mountedTaskState(
  world: WorldState,
  missionId: string
): {
  readonly total: number;
  readonly active: ReadonlyArray<{ readonly id: string; readonly status: TaskStatus }>;
} {
  const mounted = mergeWithInFlightPlacements(
    missionId,
    (world.tasks ?? []).filter((task) => (task.missionId ?? null) === missionId)
  );
  const active = mounted
    .filter((task) => !isTerminalTaskStatus(task.status))
    .map((task) => ({ id: task.id, status: task.status }));
  return { total: mounted.length, active };
}

/* ── 派单在途挂载占位（task_1797043642850_4）──────────────────────────────────────
 * 受控释放口的结清判据读的是 WorldState 里**已经物化**的挂载任务；而 `stratix_task_assign`
 * 的受理路径里有一段真实的 await 间隙（幂等键回查：task.ts 的 `await host.findTaskByIdempotencyKey`）。
 * Node 单线程事件循环下，一个并发的 `stratix_mission_cancel` 可以完整跑完这段间隙：
 * 它读到的 WorldState 里那条派单还没物化 ⇒ active=0 ⇒ 受控释放口误判「结清」放行叫停 ——
 * 刚派下去的活儿被连坐取消（这就是本单要封的竞态窗口）。
 * 封法（取舍方案 a 的工具层等价物）：**受理即占位** —— assign 在进入 await 间隙**之前**先把
 * (missionId, idempotencyKey) 记成「在途挂载」，mountedTaskState 把它计入 mounted 统计（它天然
 * 非终态，active 必然 > 0 ⇒ 必拒）；等 WorldState 里能看到这条派单（物化成功）或这次受理结束
 * （try/finally 兜底，任何拒收 / 异常都清掉）时解除。占位只在**进程内存**里，core 状态机一个字不动。
 * 为什么是模块级 Map 而不是 WeakMap<store>：McpHost 不暴露 store 实例（types.ts 只有 getWorldState
 * 闭包），而生产接线里 public / copilot 两个 host 共享**同一个** store —— 占位必须跨 host 可见才能堵住
 * 窗口；用 store 分桶反而会把 public host 登记的占位对 copilot host 藏起来。生命周期由 try/finally
 * 严格保证（泄漏 = 误拒结清，不会发生：每次登记必有解除），key 上带 missionId，跨编组互不可见。
 */
type InFlightPlacement = { readonly missionId: string; readonly idempotencyKey: string };

const inFlightPlacements = new Set<InFlightPlacement>();

function mergeWithInFlightPlacements(
  missionId: string,
  mounted: ReadonlyArray<{
    readonly id: string;
    readonly status: TaskStatus;
    readonly missionId?: string | null;
    readonly idempotencyKey?: string | null;
  }>
): Array<{
  readonly id: string;
  readonly status: TaskStatus;
  readonly missionId?: string | null;
  readonly idempotencyKey?: string | null;
}> {
  const merged = [...mounted];
  for (const placement of inFlightPlacements) {
    if (placement.missionId !== missionId) continue;
    // 已物化的派单以 WorldState 为准（占位只是窗口期的影子，不覆盖真态）。
    if (merged.some((task) => task.idempotencyKey === placement.idempotencyKey)) continue;
    merged.push({ id: `in-flight:${placement.idempotencyKey}`, status: 'queued', missionId });
  }
  return merged;
}

/**
 * 登记一条「派单在途」的挂载占位（仅 stratix_task_assign 受理路径调用；幂等：同键重复登记只记一条）。
 * mission_id 为 null 的派单不挂任何编组，与释放口无关 —— 直接 no-op。
 */
export function beginInFlightPlacement(missionId: string | null, idempotencyKey: string): void {
  if (missionId === null) return;
  inFlightPlacements.add({ missionId, idempotencyKey });
}

/**
 * 解除挂载占位 —— **必须在 finally 里调**：物化成功（WorldState 已能看到这条派单）后解除是收尾；
 * 任何拒收 / 异常路径上解除是兜底（占位泄漏 = 该编组的释放口被永久堵死，比误放行更糟）。
 */
export function endInFlightPlacement(missionId: string | null, idempotencyKey: string): void {
  if (missionId === null) return;
  for (const placement of inFlightPlacements) {
    if (placement.missionId === missionId && placement.idempotencyKey === idempotencyKey) {
      inFlightPlacements.delete(placement);
    }
  }
}

/**
 * 非终态挂载任务的现状摘要（说人话：还差什么才结清）。
 */
function describeActiveMountedTasks(
  active: ReadonlyArray<{ readonly id: string; readonly status: TaskStatus }>
): string {
  const labels: Record<TaskStatus, string> = {
    queued: '排队中',
    running: '在跑',
    awaiting_approval: '待批准',
    completed: '已完成',
    failed: '已失败',
    cancelled: '已取消',
  };
  const counts = new Map<TaskStatus, number>();
  for (const task of active) counts.set(task.status, (counts.get(task.status) ?? 0) + 1);
  return Array.from(counts.entries())
    .map(([status, count]) => `${labels[status]} ${count} 条`)
    .join('、');
}

export const missionCancelTool: ToolSpec = {
  name: 'stratix_mission_cancel',
  domain: 'mission',
  verb: 'cancel',
  order: 9,
  description: [
    '撤掉一条**还没开工**的编组任务（mission，draft / pending 相位）—— 它从战场移除，world_snapshot 里不再出现；',
    '挂着需求门、门卡住了的 running 任务，以及**待复核**（awaiting_review）的编组任务，走这条工具的**放弃出口**（任务转 cancelled，留墓碑）。',
    '何时用：自己建的任务不要了 —— 建错了、只是探针、前置依赖永远等不到的悬空任务；清理掉，别让它挂在战场上。',
    '何时用（放弃出口）：running 的编组任务挂着需求门且门没过 —— 待答问题没人能回答、对照被打回又没法返修；放弃后任务转 cancelled 留墓碑，门仍在账本里。',
    '何时用（放弃出口 · @since task_1797009318241_10）：awaiting_review 的编组任务复核没过、这条单不再要了 —— 放弃后转 cancelled 留墓碑；否则它会一直停在待复核（不可撤：撤掉只认从未开工的相位）。',
    '何时用（受控释放口 · @since mission_1797038335850_21 R1d）：running / awaiting_review 的编组任务**名下挂载的角色任务已全部收尾**（挂载任务为 0，或全是终态）—— 这条单没有活儿在跑，撤不掉也关不掉（撤掉只认未开工、关单只认待复核），却一直占着在制名额：取消它，任务转 cancelled 留墓碑，在制名额立即归还。',
    '何时不用：任务已经开工（confirmed / running）且名下**还有在跑 / 待批准的挂载任务** —— 撤任务不等于撤活儿（角色任务还在跑），调用会被拒并说清还差哪几条挂载任务；',
    '任务已收尾（done / cancelled）—— 终态不改写历史（回 mission_terminal）；',
    '想放行一条待确认的任务 —— 用 stratix_mission_confirm；只想查 —— 用 stratix_mission_status。',
    '边界：撤掉只认**从未开工**的相位（draft / pending，core 的 canRemoveMission 守门，工具不另写一套）；',
    '放弃出口认 running + 挂着未通过的需求门（按需求门账本查）与 awaiting_review，派的是 core 既有的 mission.cancel；',
    '受控释放口认 running / awaiting_review + 挂载任务已结清（工具层用 world state 自查：名下没有任何非终态挂载任务），同样派 core 既有的 mission.cancel；',
    '撤掉的是任务本身 —— 它占用的单位一并释放，它身上的检查点记账也随任务一起消失',
    '（需要留痕就派一条带 mission_id 的角色任务，别指望编组任务的记账行当历史）。',
    '错误：mission_not_found（任务不存在）/ illegal_transition（已开工且名下还有在跑 / 待批准的挂载任务，撤不掉；或叫停没被 core 落地）/ mission_terminal（任务已收尾）/',
    'invalid_arguments（mission_id 为空）。',
    '取消原因走 reason 入参（一句话，回执带出 ⇒ 审计可见）；编组任务本体没有失败原因字段（core 契约不动）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      mission_id: {
        type: 'string',
        minLength: 1,
        description: '编组任务 id（见 stratix_mission_status）。',
      },
      reason: {
        type: 'string',
        minLength: 1,
        maxLength: 200,
        description:
          '取消原因（一句话）：回执带出 ⇒ 审计可见；缺省 = 不带原因。'
          + '编组任务本体没有失败原因字段（core 契约不变），要留痕用 stratix_mission_checkpoint 记一行。',
      },
    },
    required: ['mission_id'],
    additionalProperties: false,
  },
  errors: [
    'mission_not_found',
    'illegal_transition',
    'mission_terminal',
    'invalid_arguments',
    'internal_error',
  ],
  readOnly: false,
  handler: async (args, host) => {
    const missionId = requireString(args, 'mission_id');
    // 取消原因：审计可见的一行事实（回执带出）。core 的 mission.cancel / mission.remove 不带原因字段
    //   （core 契约不动），要留痕得另记一行 checkpoint —— 这里只保证"回执里看得见为什么撤"。
    const reason = optionalString(args, 'reason');

    // 一次快照读两样：名册（存在性 / 相位）与挂载任务（受控释放口的结清判据）。
    // 存在性是**查**出来的（不是判出来的）：不在状态里就是 not-found。
    const world = host.getWorldState();
    const before = (world.missions ?? []).find((item) => item.id === missionId);
    if (!before) {
      throw new McpToolError('mission_not_found', `编组任务「${missionId}」不存在`, {
        hint: '用 stratix_mission_status 列出编组任务，确认 id',
      });
    }
    // 终态拒绝：历史不改写（core 的终态铁律）。
    if (isTerminalPhase(before.phase)) {
      throw new McpToolError(
        'mission_terminal',
        `编组任务「${before.title}」已收尾（${before.phase} 相位），不能再撤`,
        { hint: '终态任务不改写历史；要继续就新建一条编组任务' }
      );
    }

    // 需求门放弃出口（mission_1796698998842_32 R1）：running + 挂着未通过的门 ⇒ 改派 core 既有的 mission.cancel。
    // 为什么可以开这个口子：门把 running 的任务拦下后，MCP 面此前没有出口 —— mission.remove 只认 draft / pending
    //   （core 的 canRemoveMission），stratix_mission_complete 又被同一道门拦；没人回答问题时这道门永远关不掉，
    //   任务一直占着在制名额。core 早就有 mission.cancel（叫停：任意非终态 → cancelled，留墓碑），界面一直有；
    //   本单只是让 MCP 对「需求门卡住」这一类任务也能走它。
    // 不放宽「撤掉只限未开工」：只在 running 相位查账本，没挂门 / 门已 passed 的进不了放弃分支，
    //   下面的 mission.remove 路径一个字不变。
    // @since task_1797009318241_10 新增**待复核放弃出口**：awaiting_review 的编组任务也允许放弃
    //   （cancelled 留墓碑）—— 复核没过、这条单不再要了，父会话需要明确的收尾出口；
    //   否则它一直停在 awaiting_review（不可撤：canRemoveMission 只认 draft / pending）。
    const gate = before.phase === 'running' ? host.requirementGates?.get(missionId) ?? null : null;
    const gateBlocked = gate !== null && gate.status !== 'passed';

    // ── 受控释放口（R1d）───────────────────────────────────────────────────────
    // running / awaiting_review 且**挂载任务已结清**（名下没有任何非终态的角色任务）⇒ 放行叫停。
    // why 要它：WIP 死锁实证（2026-12-12 01:14 / 05:52-05:57）—— 相位 running、挂载任务为 0（确认后
    //   从未派出）或全终态的编组任务，撤不掉（mission.remove 只认 draft / pending）、关不掉
    //   （mission_complete 只认 awaiting_review → done），父会话只能手动假关单才能腾出在制名额。
    // 需求门放弃出口**优先**于它：门卡住时不能因为「还有活儿在跑」就把出口堵死 —— 那是 R1 的现状，
    //   本单一个字不动（回归保护）；下面的挂载检查只管「没挂门 / 门已过」这一路。
    const releasable = before.phase === 'running' || before.phase === 'awaiting_review';
    let mounted = mountedTaskState(world, missionId);

    // ── 孤儿级联收尾（@since task_1797792082052_2 · mission_103 SPEC P1）─────────────
    // 名下挂载任务的执行体死了（worker 进程死亡）⇒ 那条挂载任务永远 running ⇒
    // 「撤任务不等于撤活儿」那道守门永远堵着 ⇒ 编组任务也撤不掉 ⇒ 两条入口互相堵死。
    // 这里先把**判死了**的挂载任务收掉（落 failed，既有终态），再走既有的撤编组任务口径。
    // 不放宽守门：判不了的（执行体在不在读不出来）照旧挡着 —— 宁可如实说「还差哪几条」，
    //   不可把还活着的活儿连坐掉。
    const cascadeSettledTaskIds: string[] = [];
    if (releasable && mounted.active.length > 0) {
      const mountedTasks = (host.getWorldState().tasks ?? []).filter(
        (task) => (task.missionId ?? null) === missionId,
      );
      const cascade = await settleOrphanMountedTasks(host, missionId, mountedTasks);
      cascadeSettledTaskIds.push(...cascade.settledTaskIds);
      if (cascade.settledTaskIds.length > 0) {
        // 收完重读一次挂载态（收尾是同步落状态的 ⇒ 这一读就是收尾后的真态）。
        mounted = mountedTaskState(host.getWorldState(), missionId);
      }
    }
    const abandoning = gateBlocked || (releasable && mounted.active.length === 0);

    // 挂载任务没收尾 ⇒ 维持现行拒绝（撤任务不等于撤活儿），并且**一条命令都不发**。
    // why 零派发：旧路径发的是 mission.remove，在 running / awaiting_review 上**注定**被 core 的
    //   canRemoveMission 拒（它只认 draft / pending）—— 白跑一趟，还多出一条「已开工或已收尾」的
    //   噪音 Notice（说的还不是真因：真因是有活儿在跑）。真正的拒因只有工具层说得出来。
    if (releasable && !abandoning) {
      throw new McpToolError(
        'illegal_transition',
        `编组任务「${before.title}」当前是 ${before.phase} 相位，名下还有 ${mounted.active.length} 条挂载任务没收尾（${describeActiveMountedTasks(mounted.active)}）—— 撤任务不等于撤活儿`
          + (cascadeSettledTaskIds.length > 0
            ? `（其中 ${cascadeSettledTaskIds.length} 条执行体已没了的挂载任务已按孤儿收尾）`
            : ''),
        {
          hint: '撤任务不等于撤活儿 —— 先让挂载任务收尾：用 stratix_task_cancel 停掉在跑的 / 撤掉排队的挂载任务；它们全部收尾后再取消这条编组任务（挂载结清时本工具会放行，任务转 cancelled 留墓碑）',
        }
      );
    }

    // 取消审计链（@since task_1797480260230_14）：放弃出口（mission.cancel）取消前先落一条
    //   检查点 —— 来源 + 原因 + 时间戳（检查点本体携带）+ 操作者，事后能追「谁为什么叫停」。
    //   缺省原因口径：调用方没带 reason ⇒ 补默认来源标注（不拒绝 —— 入口硬拒打死不了连坐链，
    //   但会把放弃出口堵死；治理文档口径 B）。撤掉路径（mission.remove）不产生 cancelled 相位，
    //   不在取消审计链的范围里。dispatch 与回执共用同一行文案（口径只有一份）。
    const auditNote = abandoning ? missionCancelAuditNote({ source: 'mission-cancel', reason }) : null;
    if (auditNote) host.dispatchCommand({ type: 'mission.checkpoint', missionId, note: auditNote });

    // 只发命令，能不能成由 core 裁决（撤掉 = canRemoveMission；放弃 = mission.cancel 的相位迁移）。
    host.dispatchCommand(
      abandoning ? { type: 'mission.cancel', missionId } : { type: 'mission.remove', missionId }
    );

    const after = (host.getWorldState().missions ?? []).find((item) => item.id === missionId);
    if (!abandoning && !after) {
      // 撤掉了：任务已从世界态移除（world_snapshot 里不再出现），占用的单位一并释放。
      return toToolResult({
        ok: true,
        data: {
          mission_id: before.id,
          title: before.title,
          previous_phase: before.phase,
          removed: true,
          ...(reason !== undefined ? { reason } : {}),
          units_released: before.unitIds.length,
          note: '这条编组任务已从战场移除（world_snapshot 里不再出现），它占用的单位已释放。',
          poll: {
            tool: 'stratix_world_snapshot',
            args: { filters: { domains: ['missions'] } },
          },
        },
      });
    }

    if (abandoning && after?.phase === 'cancelled') {
      // 放弃成功：任务转 cancelled 留墓碑（还在名册里），门仍在账本里 —— 账本只追加，本工具不动它。
      if (gate && gateBlocked) {
        // 需求门放弃出口（R1）：回执逐字不变（回归保护 —— R1 的既有契约，一个字段都不动）。
        return toToolResult({
          ok: true,
          data: {
            mission_id: after.id,
            title: after.title,
            previous_phase: before.phase,
            abandoned: true,
            ...(reason !== undefined ? { reason } : {}),
            gate: { kind: gate.kind, status: gate.status },
            note: '这是需求门卡住时的放弃出口：编组任务已叫停（running → cancelled，留墓碑），门仍在需求门账本里。',
            poll: {
              tool: 'stratix_mission_status',
              args: { mission_id: after.id },
            },
          },
        });
      }
      // 受控释放口（R1d）：挂载任务已结清 ⇒ 放行叫停。回执多报「结清依据」（挂了几条、还差几条）。
      return toToolResult({
        ok: true,
        data: {
          mission_id: after.id,
          title: after.title,
          previous_phase: before.phase,
          abandoned: true,
          released: true,
          ...(reason !== undefined ? { reason } : {}),
          mounted_tasks: { total: mounted.total, active: 0 },
          // 孤儿级联收尾（@since task_1797792082052_2 · mission_103 SPEC P1）：
          //   撤编组任务前按「执行体没了」收尾的挂载任务（空数组 = 本次没有级联收尾）。
          ...(cascadeSettledTaskIds.length > 0 ? { orphan_settled_tasks: cascadeSettledTaskIds } : {}),
          ...(gate ? { gate: { kind: gate.kind, status: gate.status } } : {}),
          note:
            before.phase === 'awaiting_review'
              ? '复核没过、这条单不再要了：编组任务已放弃（awaiting_review → cancelled，留墓碑）；挂载任务已结清，在制名额立即归还。'
              : '挂载任务已结清（名下没有在跑 / 待批准的活儿）：编组任务已叫停（running → cancelled，留墓碑），在制名额立即归还。',
          poll: {
            tool: 'stratix_mission_status',
            args: { mission_id: after.id },
          },
        },
      });
    }

    // 没成：core 拒绝了撤掉（已确认 / 在跑），或叫停没落地。如实回当前相位并说清为什么。
    const title = after?.title ?? before.title;
    const phase = after?.phase ?? before.phase;
    throw new McpToolError(
      'illegal_transition',
      abandoning
        ? `编组任务「${title}」没能放弃：core 没有把它转成 cancelled（当前 ${after?.phase ?? '已不在名册'}）`
        : `编组任务「${title}」当前是 ${phase} 相位，只有还没开工的任务（draft / pending）能撤掉`,
      { hint: cancelRejectionHint(phase) }
    );
  },
};

/**
 * `stratix_mission_withdraw` —— **确认撤回**：confirmed → pending 的受控回退
 * （mission_1797317009199_101；core 新增 HudCommand `mission.withdraw-confirm`）。
 *
 * why 另起一件工具、不并进 cancel / halt：三个动作各说各的事 ——
 *   - stratix_mission_cancel = **撤掉**（core 的 mission.remove，只认从未开工的 draft / pending，
 *     撤掉后任务从世界态消失、不留墓碑）；
 *   - stratix_mission_halt = **叫停**（任意非终态 → cancelled，留终态墓碑，不可逆）；
 *   - stratix_mission_withdraw = **撤回确认**（confirmed → pending；task_1797796910300_1 起
 *     放行「running 且零挂载」—— 派单从未落地的编组可退回待确认）—— 它是**可逆的相位回退**：
 *     决定收回去，但任务还在名册里、不进终态，想开工再 stratix_mission_confirm 一次即可。
 *   混进任何一件都会让「撤掉 / 叫停 / 撤回」在模型侧分不清（回执形状也各不相同）。
 *
 * why 零挂载才放行：confirmed 相位上「已确认」只是决定，名下不该有活儿在跑；真有未结算的
 *   挂载任务（running / queued / awaiting_approval 等非终态角色任务）说明活儿已开工 ——
 *   决定可以收回，**活儿不跟着回退**。running 相位同理：零挂载 = 派单从未落地（回退不叫停
 *   任何工作），有挂载 = 活儿在跑（挡门）。这两道裁决在 core 的 manager 与引擎判据
 *   （missionWithdrawDecision，task_1797796910300_1）里，
 *   （findUnsettledMissionTasks，判据单源 isTerminalTaskStatus），工具不另写一套；
 *   相位合法性（只认 confirmed）在 @stratix-rts/task-engine 的相位机 —— 同样不另写一套。
 *
 * why pending 起点在工具层**派发前**拒绝（@since task_1798516859291_87 · mission_1798516190513_131）：
 *   相位机的 withdraw-confirm 是**两义**的 —— confirmed / 零挂载 running 起点落 pending（撤回确认，
 *   可逆），pending 起点落 cancelled（撤单留墓碑，不可逆；task_1798201273578_35 给纯报告单开的出口）。
 *   工具面若原样透传，调用方说「撤回这次派单」却得到一座墓碑：真机事故 mission_1798509009035_108
 *   （2026-12-29）—— 派单失败回退已把编组退回 pending，父会话再 withdraw 一次（脚本 stdout 空、
 *   误判失败后重试）⇒ 编组无声落 cancelled。撤单在 MCP 面已有两件**具名**工具（cancel 撤掉 /
 *   halt 叫停留墓碑），withdraw 不再开第三个撤单入口（开显式撤单参数 = 三件事又混回一件，
 *   且没有具名消费者）⇒ pending 一律拒绝、一条命令都不发、相位与账本零变动，错误指向 cancel。
 *   拒绝码沿用 illegal_transition（相位不对本就是它，不新增错误码）；core 侧 pending → cancelled
 *   的撤单语义一个字不动（派单失败回退等直接发 core 命令的路径不受影响）。
 *
 * why 不设 driver 闸：与 mission 域既有工具（create / confirm / cancel / complete / halt）同一口径。
 */
export const missionWithdrawTool: ToolSpec = {
  name: 'stratix_mission_withdraw',
  domain: 'mission',
  verb: 'withdraw',
  // 排序位 8.5：紧挨 confirm（8）之后、cancel（9）之前 —— 「确认 → 撤回确认 → 撤掉 → 叫停」
  //   的生命周期动作按语义距离聚拢（tools/list 位次 = 提示词缓存的一部分，别乱挪）。
  order: 8.5,
  description: [
    '**撤回确认**一条编组任务（mission）：confirmed → pending 的受控回退 —— 收回「已确认、还没开工」的决定，任务回到待确认（可再次确认）。',
    '何时用：确认之后反悔了、条件还没备齐、想先把这条退回待确认清单 —— 但还不想把它从名册里撤掉或叫停。',
    '何时不用：还没确认过（draft / pending）—— 没有可撤回的确认（回 illegal_transition）；',
    '**pending 相位一律拒绝、一条命令都不发**（details.code=mission_pending_no_confirmation_to_withdraw）：派单失败回退已经把它退回 pending 的编组，再撤一次会被 core 解释成**撤单**（cancelled 终态墓碑，不可逆）—— 要撤掉这条待确认的单用 stratix_mission_cancel（撤掉，从名册消失）/ stratix_mission_halt（叫停，留墓碑），要继续派单先 stratix_mission_confirm 放行；',
    '名下还有未结算的挂载任务（running / queued 等非终态角色任务）—— 已开工的活儿不跟着回退，core 拒绝并报清单（回 illegal_transition，details.mounted_tasks 列出还差哪几条）；',
    '想让它从名册里消失 —— 用 stratix_mission_cancel（撤掉）；想留痕收尾 —— 用 stratix_mission_halt（叫停）。',
    '边界：只认 confirmed 或「running 且名下零挂载」（零挂载 running = 派单从未落地，可退回待确认；有挂载的 running 已开工，活儿不跟着回退）；回退**可逆** —— 任务不消失、不进终态、不释放单位占用，回到 pending 后用 stratix_mission_confirm 可再次确认；',
    '回执里的 mounted_tasks 是撤回那一刻名下挂载任务的快照（零挂载时全为 0）；',
    '本工具只发 core 的 mission.withdraw-confirm 命令，**不**另写一套相位或守门规则。',
    '错误：mission_not_found（任务不存在）/ mission_terminal（任务已收尾）/',
    'illegal_transition（相位不对 —— 含 pending 相位的派发前拒绝，details.code=mission_pending_no_confirmation_to_withdraw；或名下有未结算挂载，core 没有落地撤回）/ invalid_arguments（mission_id 为空）/',
    'internal_error（撤回过程中编组任务从名册消失）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      mission_id: {
        type: 'string',
        minLength: 1,
        description: '编组任务 id（见 stratix_mission_status）。',
      },
    },
    required: ['mission_id'],
    additionalProperties: false,
  },
  errors: [
    'mission_not_found',
    'mission_terminal',
    'illegal_transition',
    'invalid_arguments',
    'internal_error',
  ],
  readOnly: false,
  handler: async (args, host) => {
    const missionId = requireString(args, 'mission_id');

    // 一次快照读两样：名册（存在性 / 相位）与挂载任务（回执如实报「撤回那一刻名下有什么」）。
    const world = host.getWorldState();
    const before = (world.missions ?? []).find((item) => item.id === missionId);
    if (!before) {
      throw new McpToolError('mission_not_found', `编组任务「${missionId}」不存在`, {
        hint: '用 stratix_mission_status 列出编组任务，确认 id',
      });
    }
    // 终态拒绝：历史不改写（core 的终态铁律）。
    if (isTerminalPhase(before.phase)) {
      throw new McpToolError(
        'mission_terminal',
        `编组任务「${before.title}」已收尾（${before.phase} 相位），不能撤回确认`,
        { hint: '终态任务不改写历史；要继续就新建一条编组任务' }
      );
    }

    // ── pending 相位陷阱闸（@since task_1798516859291_87 · mission_1798516190513_131）──────────────
    // pending 上没有「确认」可撤：相位机的 withdraw-confirm 是两义的 —— pending 起点落既有终态
    //   cancelled（撤单留墓碑，missionWithdrawLanding 单源），不是「撤回这次派单」。真机事故
    //   mission_1798509009035_108（2026-12-29）：派单失败回退已把编组退回 pending，父会话再
    //   withdraw 一次 ⇒ 编组无声落墓碑。
    // 这里在**派发前**拒绝：一条命令都不发、相位与账本零变动（不假装成功、也不制造「工具报失败、
    //   状态却已改」的分裂拍）；错误明确指向 stratix_mission_cancel（撤掉）/ stratix_mission_halt（留墓碑）。
    // why 不开显式撤单参数：撤单在 MCP 面已有两件具名工具，再开一个入口 = 三件事又混回一件；
    //   拒绝码沿用 illegal_transition（不新增错误码），机器码在 details.code。
    if (before.phase === 'pending') {
      throw new McpToolError(
        'illegal_transition',
        `编组任务「${before.title}」当前是 pending 相位 —— 没有可撤回的确认（确认从未发生，或派单失败回退已经把它退回 pending）。pending 上撤回会被 core 解释成撤单（cancelled 终态墓碑，不可逆），本工具拒绝执行、本次没有改动任何编组任务；要撤掉这条待确认的单用 stratix_mission_cancel`,
        {
          hint: '要撤掉这条待确认的单 —— 用 stratix_mission_cancel（draft / pending 撤掉，从名册消失）；要留墓碑叫停 —— 用 stratix_mission_halt；要继续派单 —— 先 stratix_mission_confirm 放行（pending → running）',
          details: {
            code: 'mission_pending_no_confirmation_to_withdraw',
            mission_id: before.id,
            phase: 'pending',
            use_tool: 'stratix_mission_cancel',
            alternatives: ['stratix_mission_halt', 'stratix_mission_confirm'],
          },
        }
      );
    }

    // 挂载快照（撤回前取 —— 回执报的是「撤回那一刻」的名下状态，不是撤回之后）。
    const mounted = mountedTaskState(world, missionId);

    // 只发命令：能不能成由 core 裁决（相位判据只认 confirmed / 零挂载 running；挂载守门在 manager）。
    host.dispatchCommand({ type: 'mission.withdraw-confirm', missionId });

    const after = (host.getWorldState().missions ?? []).find((item) => item.id === missionId);
    if (!after) {
      throw new McpToolError('internal_error', '编组任务在撤回过程中从名册里消失了（不应发生）', {
        hint: '查服务端日志确认 core 运行时是否异常',
      });
    }
    if (after.phase !== 'pending' || (before.phase !== 'confirmed' && before.phase !== 'running')) {
      // core 静默拒绝了（相位不对 / 名下有未结算挂载）：不假装成功，如实报相位没动。
      // why 连 before 一起核对：输入停在 pending 时 core 拒绝后相位仍是 pending ——
      // 只看「after 是不是 pending」会把这次拒绝误报成撤回成功（回读核对要**比对前后**，
      // 与 stratix_mission_confirm 的「pending → running 才算生效」同一纪律）。
      // 挂载驱动的拒绝（confirmed / running 上名下还有未结算挂载）单独说清，报清单与指引；
      // 其余相位不变才是「相位不对」—— 文案与指引按真实死因分流。
      const mountDriven = after.phase === 'confirmed' || after.phase === 'running';
      throw new McpToolError(
        'illegal_transition',
        mountDriven
          ? `编组任务「${after.title}」没能撤回：core 没有落地这次撤回（仍为 ${after.phase} —— 名下还有未结算的挂载任务，先收尾或叫停它们再撤）`
          : `编组任务「${after.title}」没能撤回：相位是 ${after.phase}，撤回只认 confirmed（或零挂载的 running）`,
        {
          hint: mountDriven
            ? '先用 stratix_task_list 或 stratix_mission_status 看名下挂载任务，收尾或逐条叫停后再撤'
            : '先查 stratix_mission_status 看当前相位',
          details: {
            mounted_tasks: {
              total: mounted.total,
              active: mounted.active.map((item) => ({ id: item.id, status: item.status })),
            },
          },
        }
      );
    }
    return toToolResult({
      ok: true,
      data: {
        mission_id: after.id,
        title: after.title,
        previous_phase: before.phase,
        phase: after.phase,
        withdrawn: true,
        mounted_tasks: {
          total: mounted.total,
          active: mounted.active.map((item) => ({ id: item.id, status: item.status })),
        },
        note: mounted.active.length > 0
          ? `确认已撤回（${before.phase} → pending）；名下还有 ${mounted.active.length} 条挂载任务没撤成（${describeActiveMountedTasks(mounted.active)}）—— 已开工的活儿不跟着回退。`
          : before.phase === 'running'
            ? '确认已撤回（running → pending）：派单从未落地（名下零挂载），可用 stratix_mission_confirm 重新确认派单。'
            : '确认已撤回（confirmed → pending）；名下挂载任务已全部收尾，可用 stratix_mission_confirm 再次确认。',
        poll: {
          tool: 'stratix_mission_status',
          args: { mission_id: after.id },
        },
      },
    });
  },
};

/**
 * `stratix_mission_halt` —— **通用叫停**：任意**非终态**的编组任务 → cancelled 并留终态墓碑
 * （mission_1796679285548_11；core 既有 HudCommand `mission.cancel`）。
 *
 * why 另起一件工具、不改 `stratix_mission_cancel` 的语义：那一件是「**撤掉**」（core 的
 *   mission.remove，只认从未开工的 draft / pending，撤掉后任务从世界态消失、不留墓碑），
 *   外加两条窄口（需求门卡住时的放弃出口 / 挂载任务已结清时的受控释放口）。
 *   「通用叫停」是第三件事：**任何**非终态相位（draft / pending / confirmed / running / awaiting_review）
 *   都直接转 cancelled 留墓碑 —— 与界面顶栏「停止任务」是同一个动作（core 的 mission.cancel）。
 *   两条语义混在一件工具里，模型分不清「撤掉」与「叫停」的差别（一个从名册消失、一个留墓碑）。
 * why 叫停不改挂载任务：core 的 mission.cancel 只迁移**编组任务自己**的相位
 *   （在制名额随终态归还），名下挂载的角色任务**照跑**（撤任务不等于撤活儿 —— 同 core 口径）。
 *   工具如实把还在跑的挂载任务报出来（mounted_tasks），让调用方知道还要逐条停。
 * why 不设 driver 闸：mission 域的既有 MCP 工具（create / confirm / cancel / complete）都不设
 *   driver 闸（编排权在项目级 driver，由 stratix_driver_claim 显式接管，不由每条工具各设一遍），
 *   且 core 的 mission.cancel 不区分发起人、界面的「停止任务」按钮也不区分 —— 与界面等价是本单的目标。
 */
export const missionHaltTool: ToolSpec = {
  name: 'stratix_mission_halt',
  domain: 'mission',
  verb: 'halt',
  order: 9.2,
  description: [
    '**叫停**一条编组任务（mission）：任何非终态相位（draft / pending / confirmed / running / awaiting_review）'
      + '→ cancelled 并留终态墓碑 —— 与界面顶栏「停止任务」是同一个动作。',
    '**halt = 取消墓碑、不可恢复**：任务被打成终态 cancelled（回执的 previous_phase 只记被打成终态前的那一相位）；'
      + 'halt 没有配对的 resume —— 原相位不保留、任务不进 halted 挂起态、挂起账（haltedAt / haltedFrom）不写；'
      + '要接着干是另一条独立动作（stratix_mission_reopen 的 cancelled → pending 受控复活，回 pending 后重新确认）。',
    '何时用：这条编组任务不要了，但已经发生过什么、需要留痕（撤掉会让它从名册消失、不留墓碑）；'
      + '任务卡在某个相位上、占着在制名额又没法收尾。',
    '何时不用：**想暂停一条在办的编组任务、保留现场等下接着跑** —— 用 stratix_mission { action: "suspend" }'
      + '（可逆挂起：confirmed / running / awaiting_review → halted，带 haltedFrom 恢复落点，配对 resume 回原相位）；',
    '任务还没开工、想让它**从名册里消失**（不留痕）—— 用 stratix_mission_cancel（撤掉）；',
    '任务已收尾（done / cancelled）—— 终态不改写历史（回 mission_terminal）；',
    '要放行一条待确认的任务 —— 用 stratix_mission_confirm；要人工关单收尾 —— 用 stratix_mission_complete。',
    '边界：只认**非终态**（终态任务回 mission_terminal）；叫停 = 转 cancelled 留墓碑（在制名额随终态归还）；',
    '叫停**不停挂载的角色任务** —— 名下还在跑 / 待批准的角色任务照跑（core 的 mission.cancel 只改编组任务相位）；',
    '回执里的 mounted_tasks 报出还没收尾的挂载任务（要停它们逐条用 stratix_task_cancel）；',
    '本工具只发 core 既有的 mission.cancel 命令，**不**另写一套相位规则。',
    '错误：mission_not_found（任务不存在）/ mission_terminal（任务已收尾）/',
    'illegal_transition（叫停没被 core 落地）/ invalid_arguments（mission_id 为空）/',
    'internal_error（叫停过程中编组任务从名册消失）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      mission_id: {
        type: 'string',
        minLength: 1,
        description: '编组任务 id（见 stratix_mission_status）。',
      },
      reason: {
        type: 'string',
        minLength: 1,
        maxLength: 200,
        description:
          '叫停原因（一句话）：落进取消审计链（检查点），回执带出 ⇒ 事后可追「谁为什么叫停」；'
          + '缺省按默认来源标注留痕（不拒绝 —— 叫停是治理出口，不能因为没写原因就关掉）。',
      },
    },
    required: ['mission_id'],
    additionalProperties: false,
  },
  errors: [
    'mission_not_found',
    'mission_terminal',
    'illegal_transition',
    'invalid_arguments',
    'internal_error',
  ],
  readOnly: false,
  handler: async (args, host) => {
    const missionId = requireString(args, 'mission_id');

    // 一次快照读两样：名册（存在性 / 相位）与挂载任务（回执要如实报「还在跑的活儿」）。
    // 存在性是**查**出来的（不是判出来的）：不在状态里就是 not-found。
    const world = host.getWorldState();
    const before = (world.missions ?? []).find((item) => item.id === missionId);
    if (!before) {
      throw new McpToolError('mission_not_found', `编组任务「${missionId}」不存在`, {
        hint: '用 stratix_mission_status 列出编组任务，确认 id',
      });
    }
    // 终态拒绝：历史不改写（core 的终态铁律）。
    if (isTerminalPhase(before.phase)) {
      throw new McpToolError(
        'mission_terminal',
        `编组任务「${before.title}」已收尾（${before.phase} 相位），不能叫停`,
        { hint: '终态任务不改写历史；要继续就新建一条编组任务' }
      );
    }

    // 挂载任务快照（叫停**不停**它们 —— 事实要说出来，别让调用方以为整棵树都停了）。
    const mounted = mountedTaskState(world, missionId);

    // 叫停原因：审计链与回执共用（口径只有一份）。缺省 = 默认来源标注（治理口径 B）。
    const reason = optionalString(args, 'reason');
    // 取消审计链（@since task_1797480260230_14）：叫停取消前先落一条检查点 ——
    //   来源 + 原因 + 时间戳（检查点本体携带）+ 操作者。先记后取消：检查点只在非终态可追加
    //   （appendMissionCheckpoint 对终态静默拒），上面已用 mission_terminal 把终态挡在前面，
    //   记上 ⇒ 编组必是非终态 ⇒ 随后的 cancel 必然落地，不留孤账。
    const auditNote = missionCancelAuditNote({ source: 'mission-halt', reason });
    host.dispatchCommand({ type: 'mission.checkpoint', missionId, note: auditNote });

    // 只发命令：能不能成由 core 裁决（mission.cancel 的相位迁移）。
    host.dispatchCommand({ type: 'mission.cancel', missionId });

    const after = (host.getWorldState().missions ?? []).find((item) => item.id === missionId);
    if (!after) {
      throw new McpToolError('internal_error', '编组任务在叫停过程中从名册里消失了（不应发生）', {
        hint: '查服务端日志确认 core 运行时是否异常',
      });
    }
    if (after.phase !== 'cancelled') {
      throw new McpToolError(
        'illegal_transition',
        `编组任务「${after.title}」没能叫停：core 没有把它转成 cancelled（当前 ${after.phase} 相位）`,
        { hint: '先查 stratix_mission_status 看当前相位；叫停只对非终态生效' }
      );
    }
    return toToolResult({
      ok: true,
      data: {
        mission_id: after.id,
        title: after.title,
        previous_phase: before.phase,
        phase: after.phase,
        halted: true,
        audit: auditNote,
        mounted_tasks: {
          total: mounted.total,
          active: mounted.active.map((item) => ({ id: item.id, status: item.status })),
        },
        note: mounted.active.length > 0
          ? `编组任务已叫停（${before.phase} → cancelled，留终态墓碑）；`
            + `名下还有 ${mounted.active.length} 条挂载任务没收尾（${describeActiveMountedTasks(mounted.active)}）—— `
            + '叫停不停挂载任务（撤任务不等于撤活儿），要停它们逐条用 stratix_task_cancel。'
          : `编组任务已叫停（${before.phase} → cancelled，留终态墓碑）；名下挂载任务已全部收尾。`,
        poll: {
          tool: 'stratix_mission_status',
          args: { mission_id: after.id },
        },
      },
    });
  },
};

/**
 * `stratix_mission_complete` —— 把一条**待复核**（awaiting_review）的编组任务人工关单（awaiting_review → done）。
 *
 * why（mission_1796653799586_19 K2）：编组任务此前只能靠「挂了 mission_id 的角色任务 completed」自动收尾（@since task_1797009318241_10 起是「自动推进到待复核」，关单一律显式）；
 * 没有挂角色任务的编组任务（纯文档单、人工推进的单）在 MCP 面没有出口。本工具只发命令、回读状态 ——
 * 相位守门与父任务聚合验收门（有未 done 的子任务拒绝）都在 core 的 completeMission 里，工具不另写一套。
 *
 * @since task_1797009318241_10 相位守门从「只认 running」改成「**只认 awaiting_review**」：
 *   done 只认复核后的**显式关闭** —— 角色任务 completed 只把编组任务带到待复核，
 *   复核（合并 / 发版验证）过了再由父会话调本工具关单。running 上直接关单是非法迁移。
 */
export const missionCompleteTool: ToolSpec = {
  name: 'stratix_mission_complete',
  domain: 'mission',
  verb: 'complete',
  order: 9.1,
  description: [
    '把一条**待复核**（awaiting_review）的编组任务（mission）显式关单 —— 相位变成 done。',
    '何时用：这条编组任务的活儿已经做完，父会话复核（合并 / 发版验证）也过了 —— done 只认这一次显式关闭。',
    '何时不用：还在跑的（running）—— 挂了 mission_id 的角色任务完成时会把它带到 awaiting_review，那时再来关；还在待确认 / 已接单的（draft / pending / confirmed）—— 没得关；已收尾（done / cancelled）—— 终态不改写历史（回 mission_terminal）。',
    '边界：只认 awaiting_review；父任务还有未 done 的子任务时聚合验收不过，core 会拒绝并回一条说明（illegal_transition，文案带 core 的原话）。',
    '需求门：挂了需求门的编组任务，门没过就不放行 —— 需求澄清还有待答问题 / 需求对照被打回 / 裁定无法解析时拒绝关单，并说明差在哪、下一步怎么办（任务完成 ≠ 门通过）。',
    '常规路径：给角色任务带上 mission_id，任务 completed 时编组任务落到 awaiting_review（待复核，不占在制名额），复核通过后用本工具显式关单。',
    '关单后：这条编组任务**留在名册里可查**（done 相位）—— 名册容量挤位时丢的是**最早收尾**的终态单（不是刚关的这条），',
    '所以回执里的 poll 建议（stratix_mission_status）当场成立；它被挤出名册后（本副本再收尾 100 条编组任务）才回 mission_not_found。',
    '错误：mission_not_found（任务不存在）/ illegal_transition（不在待复核相位，聚合验收未过，或需求门未过）/ mission_terminal（任务已收尾）/ invalid_arguments（mission_id 为空）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      mission_id: {
        type: 'string',
        minLength: 1,
        description: '编组任务 id（见 stratix_mission_status）。',
      },
    },
    required: ['mission_id'],
    additionalProperties: false,
  },
  errors: [
    'mission_not_found',
    'illegal_transition',
    'mission_terminal',
    'invalid_arguments',
    'internal_error',
  ],
  readOnly: false,
  handler: (args, host) => {
    const missionId = requireString(args, 'mission_id');

    // 存在性是**查**出来的（不是判出来的）：不在状态里就是 not-found。
    const state = host.getWorldState();
    const before = (state.missions ?? []).find((item) => item.id === missionId);
    if (!before) {
      throw new McpToolError('mission_not_found', `编组任务「${missionId}」不存在`, {
        hint: '用 stratix_mission_status 列出编组任务，确认 id',
      });
    }
    // 终态拒绝：历史不改写（core 的终态铁律）。
    if (isTerminalPhase(before.phase)) {
      throw new McpToolError(
        'mission_terminal',
        `编组任务「${before.title}」已收尾（${before.phase} 相位），不能再关`,
        { hint: '终态任务不改写历史；要继续就新建一条编组任务' }
      );
    }

    // 需求门（mission_1796617749310_16 R2）：挂了门且门没过的编组任务不能人工关单 —— 任务完成 ≠ 门通过。
    //    在派发前拦（零副作用）：core 的关单守门端口是同一道门的兜底，但守门由组合根注入、不保证在位
    //    （没注入时命令会被 core 放行），所以工具自己先按账本判一次。
    //    错误码的自裁（R2）：合同点名的专用码 requirement_gate_not_passed 还没进错误码目录
    //    （src/stratix-gateway/mcp/envelope.ts 的 MCP_ERROR_CATALOG，不在本单写范围；目录缺项时 McpToolError
    //    构造会直接崩成 -32603）。先按「关单被守门拒绝」的既有口径报 illegal_transition，与本工具对 core
    //    聚合验收门拒绝的报法同一口径；详见 reports/weak-model/mission_wenchu_r2.md。
    const gate = host.requirementGates?.get(missionId) ?? null;
    if (gate && gate.status !== 'passed') {
      throw new McpToolError(
        'illegal_transition',
        `编组任务「${before.title}」不能关单：需求门（${gate.kind}）未通过，当前状态 ${gate.status}`,
        { hint: requirementGateHoldHint(gate.status, gate.questions, gate.gaps) }
      );
    }

    // 派发前记下既有通知的 id：core 的拒绝走 Notice（同步落库），回执据此分辨
    // 「core 拒绝」与「命令没人接管」，绝不把「命令后状态没变」当成功。
    const noticeIdsBefore = new Set((state.notices ?? []).map((notice) => notice.id));
    host.dispatchCommand({ type: 'mission.complete', missionId });

    const afterState = host.getWorldState();
    const after = (afterState.missions ?? []).find((item) => item.id === missionId);
    if (!after) {
      throw new McpToolError('internal_error', '编组任务在关单过程中消失了（不应发生）', {
        hint: '查服务端日志确认 core 运行时是否异常',
      });
    }
    if (after.phase === 'done') {
      return toToolResult({
        ok: true,
        data: {
          mission_id: after.id,
          title: after.title,
          previous_phase: before.phase,
          phase: after.phase,
          closed: true,
          note: '这条编组任务已关单（awaiting_review → done）。',
          poll: {
            tool: 'stratix_mission_status',
            args: { mission_id: after.id },
          },
        },
      });
    }

    // 没走到 done：把 core 的拒绝原话带出去（不在待复核相位 / 聚合验收未过）。
    const rejection = (afterState.notices ?? []).find(
      (notice) => !noticeIdsBefore.has(notice.id) && notice.level === 'warn'
    );
    // 缺项清单（@since task_1798470703170_16 · S3 T3 组 9「complete 报缺项」）：挂在关不上的
    //   编组上的**未终态**任务逐条点名（id + 相位；终态口径取 @stratix-rts/task-engine 那一份）——
    //   details.tasks 是 string[] 的 id 列（收 v3 失败信封的 blockingTasks 通道：键名 tasks 对不上，
    //   那一通道只认 details.blockingTasks；这里给结构化明细的**人读键**），明细逐条给相位。
    const unfinished = (afterState.tasks ?? [])
      .filter((task) => (task.missionId ?? null) === missionId && !isTerminalTaskStatus(task.status));
    throw new McpToolError(
      'illegal_transition',
      `编组任务「${after.title}」没能关单（仍是 ${after.phase} 相位）${rejection ? `：${rejection.text}` : '：只有待复核（awaiting_review）的编组任务能关单'}`,
      {
        hint: after.phase === 'running'
          ? '还在跑：角色任务完成会把它带到 awaiting_review（待复核），复核过了再来关单'
          : after.phase === 'awaiting_review'
            ? `父任务还有未 done 的子任务时聚合验收不过；先让子任务收尾再关单${unfinished.length > 0 ? `（${unfinished.map((task) => task.id).join('、')}）` : ''}`
            : '只有待复核（awaiting_review）的编组任务能关单；待确认的先用 stratix_mission_confirm 放行',
        details: {
          blocking_tasks: unfinished.map((task) => task.id),
          tasks: unfinished.map((task) => ({ task_id: task.id, state: task.status })),
        },
      }
    );
  },
};

/**
 * 确认被拒时的下一步建议（按当前相位说人话）。
 * why 分相位说：draft 是"没编组可确认"、running 是"已经确认过" —— 一句"相位不对"等于没说。
 */
function confirmRejectionHint(phase: MissionPhase): string {
  switch (phase) {
    case 'draft':
      return '这条编组任务还没指派任何单位（draft 相位），没有可确认的编组 —— 用 stratix_registry 查战场单位 id，重新建一条并带上 units';
    case 'confirmed':
    case 'running':
      return '已经确认过了（core 的确认只认 pending）—— 直接派活：stratix_task_assign 带上 mission_id';
    default:
      return '用 stratix_mission_status 看当前相位';
  }
}

/** 门没过的四种状态（passed 之外）。 */
type RequirementGateHoldStatus = Exclude<RequirementGateStatus, 'passed'>;

/**
 * 需求门未过时给模型的下一步（按门的状态说人话），连同门的事实（待答问题 / 差距）。
 * why 按状态分说：待答要的是「回答」，被打回要的是「返修」，解析不了要的是「按协议重交」——
 *   一句"门没过"等于没说。
 * why 事实写在 hint 里而不是结构化字段：失败信封只有 code / message / retryable / hint 四元组
 *   （src/stratix-gateway/mcp/envelope.ts，不在本单写范围）—— 门 / 状态进 message，问题 / 差距进 hint。
 */
function requirementGateHoldHint(
  status: RequirementGateHoldStatus,
  questions: readonly string[],
  gaps: readonly string[]
): string {
  switch (status) {
    case 'awaiting_answers':
      return `需求澄清还有 ${questions.length} 个问题待答：${questions.join('；')}。回答后让需求守门角色重新交澄清单（交付里带 requirement-clarify 代码块），门过了再关单`;
    case 'rejected':
      return `需求对照被打回，差距：${gaps.join('；')}。按差距返修后让需求守门角色重新交对照单（requirement-match 代码块），门过了再关单`;
    case 'malformed':
      return '交付里没有可解析的裁定代码块：让需求守门角色在交付里带上 requirement-clarify / requirement-match 围栏代码块重新裁定，门过了再关单';
    case 'open':
      return '需求门还没有裁定：让需求守门角色交一份澄清单 / 对照单，门过了再关单';
  }
}

/**
 * 需求门依赖的判定信息 —— 从**需求门账本**读（引擎不认识账本）。
 *
 * why 从账本读：「哪些依赖是门」只有 requirement-gates.jsonl 知道（门挂在编组任务上，
 *   拆解时登记、裁定时更新）—— **不给编组任务加第二份门状态字段**。
 * why 只看这些任务的前置边：判据只对「依赖边上的门」有意义；没挂门的依赖边一律走普通判据
 *   （cancelled 依旧算满足）。
 */
export function gateDependencyOptions(
  host: { readonly requirementGates?: RequirementGateLedger },
  missions: readonly MissionView[]
): MissionGateDependencyOptions {
  const ledger = host.requirementGates;
  if (!ledger) return EMPTY_GATE_DEPENDENCY_OPTIONS;
  const gateDependencyIds = new Set<string>();
  const gateKinds = new Map<string, string>();
  const seen = new Set<string>();
  for (const mission of missions) {
    for (const depId of mission.dependsOn ?? []) {
      if (seen.has(depId)) continue;
      seen.add(depId);
      // 账本里查得到 ⇒ 这条依赖是门（哪怕门那条编组任务已经被撤下 / 不在名册里 —— 那也还是门没过）。
      const gate = ledger.get(depId);
      if (!gate) continue;
      gateDependencyIds.add(depId);
      gateKinds.set(depId, gate.kind);
    }
  }
  if (gateDependencyIds.size === 0) return EMPTY_GATE_DEPENDENCY_OPTIONS;
  return { gateDependencyIds, gateKinds };
}

/** 没挂门时的空判定信息（共享一份，省得每次造新 Set / Map）。 */
const EMPTY_GATE_DEPENDENCY_OPTIONS: MissionGateDependencyOptions = {
  gateDependencyIds: new Set<string>(),
  gateKinds: new Map<string, string>(),
};

/** 没通过的门依赖（机器可读的事实：门 id / 种类 / 当前相位）。 */
interface GateBlocker {
  readonly id: string;
  readonly kind: string;
  readonly phase: MissionPhase | null;
  readonly title: string | null;
}

/**
 * 未通过的门依赖（用引擎的同一份判定：reason='gate-not-passed'）。
 * why 按 reason 挑而不按 id 挑：门判据与普通判据在引擎里分开，普通依赖未满足时**没有** reason。
 */
function unsatisfiedGateDependencies(
  mission: MissionView,
  allMissions: readonly MissionView[],
  options: MissionGateDependencyOptions
): GateBlocker[] {
  return resolveMissionDependencies(mission, allMissions, options)
    .filter((dep) => !dep.satisfied && dep.reason === GATE_DEPENDENCY_NOT_PASSED)
    .map((dep) => ({
      id: dep.id,
      kind: dep.gateKind ?? 'requirement-gate',
      phase: dep.phase,
      title: dep.title,
    }));
}

/** 门种类的中文说法（机器可读的 kind 旁边补一句人话）。 */
function gateKindLabel(kind: string): string {
  if (kind === 'requirement-clarify') return '需求澄清（requirement-clarify）';
  if (kind === 'requirement-match') return '需求对照（requirement-match）';
  return kind;
}

/** 门没过时回执里的门事实（结构化字段：调用方要拿 id 去重派问初任务）。 */
function gateBlockerOut(blocker: GateBlocker): Record<string, unknown> {
  return {
    mission_id: blocker.id,
    kind: blocker.kind,
    phase: blocker.phase,
    reason: GATE_DEPENDENCY_NOT_PASSED,
  };
}

/**
 * 门没过 ⇒ 下游不能确认开工：失败信封（**可操作**：点名门的那条编组任务、门种类、当前相位，
 * 并给出出路 —— 重派问初任务或新建门任务）。
 *
 * why 用 illegal_transition 而不是新错误码：错误码目录（envelope.ts 的 MCP_ERROR_CATALOG）里
 *   没有「门没过」这一码，而 docs/MCP-SPEC.md 在本单写范围外（不能加码）——
 *   与本文件既有的两处门拒绝（关单被拦、放弃出口）同一口径：illegal_transition + 说人话的 message。
 * why retryable=false：原样重试不可能成功（门没过就是没过），出路是**换动作**（重派 / 新建门）。
 */
function gateBlockError(mission: MissionView, blockers: readonly GateBlocker[]): McpToolError {
  const facts = blockers
    .map((blocker) => `${blocker.id}（${gateKindLabel(blocker.kind)}，当前相位 ${blocker.phase ?? 'unknown'}）`)
    .join('；');
  return new McpToolError(
    'illegal_transition',
    `编组任务「${mission.title}」不能确认开工：需求门未通过 —— ${facts}`,
    {
      retryable: false,
      hint: gateBlockHint(blockers),
      details: {
        reason: GATE_DEPENDENCY_NOT_PASSED,
        gates: blockers.map(gateBlockerOut),
      },
    }
  );
}

/** 门没过时给模型的下一步（按门那条的当前相位说人话）。 */
function gateBlockHint(blockers: readonly GateBlocker[]): string {
  return blockers
    .map((blocker) => {
      const where = `需求门 ${blocker.id}（${gateKindLabel(blocker.kind)}）`;
      switch (blocker.phase) {
        case 'cancelled':
          return `${where}已被取消 —— 门没过就放行下游等于没有门：给这条门任务重派一条带 mission_id 的问初任务（需求守门角色重新交澄清单 / 对照单），或新建门任务（一条新的门编组任务）并把它作为本条的前置`;
        case 'running':
        case 'confirmed':
          return `${where}还在办：等它收尾（显式关单到 done）后再确认本条；若最终失败 / 被取消，重派问初任务或新建门任务`;
        case 'awaiting_review':
          return `${where}待复核：父会话复核后显式关单（done）再确认本条；复核不通过就重派问初任务或新建门任务`;
        case 'pending':
          return `${where}还没开工：先确认门任务并派问初任务，门收尾（done）后再确认本条`;
        default:
          return `${where}未通过（当前相位 ${blocker.phase ?? 'unknown'}）：重派问初任务或新建门任务，门收尾（done）后再确认本条`;
      }
    })
    .join('；');
}

/**
 * `stratix_mission_reopen` —— **受控重开**（@since task_1797384993509_29）：把一条**待复核**
 * （awaiting_review）的编组任务拉回在办（running）—— 返修回路（R2 返修单续派 / 复核未完待续验）。
 * S3a · C 方案追加 cancelled → pending 受控复活；done 仍不可逆，复活事实落 append-only 台账。
 *
 * why 走 `host.missionWriter` 窄口而不是 HudCommand 总线：总线没有 mission.reopen 命令
 *   （core 只在 task.assign 之后自动拉回），新增一条总线命令要改 core 契约文件并动 runtime
 *   接线 —— 超出本单写范围。与双轨同一先例（DualTrackMissionWriter）：missionWriter 是
 *   createCoreMcpHost 用同一份 store 构造的 manager（生产宿主一定挂着），写入语义全在 core。
 *
 * why MCP 层必须**显式拒绝**、不吃 core 的静默 null：core 的 reopenMission 对不支持的相位
 *   静默返回 null（派单路径上高频、静默才不冲垮通知队列）—— 但本工具是**父会话显式点名**
 *   「我要重开这条」的入口：调用方需要的是「成了 / 没成 + 为什么」，静默成功等于吞错误。
 *   所以工具先读当前相位（非法相位当场给 illegal_transition，写清当前相位与下一步）、
 *   发写之后回读核对（core 真的落了目标相位才报成功，与 confirm/withdraw/halt 同一纪律）。
 */
export const missionReopenTool: ToolSpec = {
  name: 'stratix_mission_reopen',
  domain: 'mission',
  verb: 'reopen',
  // 排序位 9.15：complete（9.1）之后、halt（9.2）之前 —— 「关单 / 叫停」是复核的两种结局，
  //   重开是复核的第三种结局（还没验完、继续干），生命周期动作按语义距离聚拢
  //   （tools/list 位次 = 提示词缓存的一部分，别乱挪）。
  order: 9.15,
  description: [
    '**受控重开**一条编组任务（mission）：awaiting_review（待复核）→ running（在办）的返修回路；cancelled（已取消）→ pending（待确认）的受控复活。',
    '何时用：复核未完待续验 / 返修单续派；或取消后决定恢复原编组 —— 返修重开后续派用 stratix_task_assign 带 mission_id；取消复活后用 stratix_mission_confirm 再放行。',
    '何时不用：任务还没确认（draft / pending）—— 用 stratix_mission_confirm 放行（回 illegal_transition）；',
    '还在跑的（running）—— 本来就在办，没有重开一说（回 illegal_transition）；',
    '想让它从名册里消失 —— 用 stratix_mission_cancel（撤掉）；想留痕收尾 —— 用 stratix_mission_halt（叫停）。',
    '边界：只认 awaiting_review / cancelled，其余相位一律显式拒绝；done 回 mission_terminal（completed 不可逆）；',
    'cancelled 复活不改原检查点，另追加 mission_reopen 事件到 mission-reopens.jsonl（append-only），原终态事实留痕可查；',
    '自动重派达上限（automatic-reassign-limit）转人工评审的任务，手动重开即显式放行（core 既有 release-manual-review 路径，回 running 并清除人工评审标记）—— 这正是父会话「显式放行」的入口；',
    '重开会留一条检查点（含操作者身份与 reason 原文），reason 上限 500 码点。',
    '错误：mission_not_found（任务不存在）/ mission_terminal（任务已收尾）/',
    'illegal_transition（相位不对或 core 没有落地这次重开）/ invalid_arguments（mission_id / reason 缺失为空或超长）/',
    'internal_error（本进程没有编组任务写入面）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      mission_id: {
        type: 'string',
        minLength: 1,
        description: '编组任务 id（见 stratix_mission_status）。',
      },
      reason: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_CHECKPOINT_NOTE_LEN,
        description: '为什么要重开（一行原话，进检查点留痕，可审计）。上限 500 码点。',
      },
      task_id: {
        type: 'string',
        minLength: 1,
        description: '可选：本次返修对应的角色任务 id —— 有值时 core 顺带记一条含该 id 的返修检查点（复核时可回看返修链）。',
      },
    },
    required: ['mission_id', 'reason'],
    additionalProperties: false,
  },
  errors: [
    'mission_not_found',
    'mission_terminal',
    'illegal_transition',
    'invalid_arguments',
    'internal_error',
  ],
  readOnly: false,
  handler: async (args, host) => {
    const missionId = requireString(args, 'mission_id');
    const reason = requireString(args, 'reason');
    if (countCodePoints(reason) > MAX_CHECKPOINT_NOTE_LEN) {
      throw new McpToolError(
        'invalid_arguments',
        `reason 超过 ${MAX_CHECKPOINT_NOTE_LEN} 码点上限`,
        { hint: '把重开原因写短一点（一行原话，进检查点留痕）' }
      );
    }
    const taskId = optionalString(args, 'task_id');

    // 存在性是**查**出来的（不是判出来的）：不在状态里就是 not-found。
    const before = (host.getWorldState().missions ?? []).find((item) => item.id === missionId);
    if (!before) {
      throw new McpToolError('mission_not_found', `编组任务「${missionId}」不存在`, {
        hint: '用 stratix_mission_status 列出编组任务，确认 id',
      });
    }
    // done 是唯一不可逆终态；cancelled 只走本工具的受控复活边。
    if (before.phase === 'done') {
      throw new McpToolError(
        'mission_terminal',
        `编组任务「${before.title}」已收尾（done 相位），不能重开`,
        { hint: 'done 不可逆；要继续就新建一条编组任务' }
      );
    }
    if (before.phase !== 'awaiting_review' && before.phase !== 'cancelled') {
      throw new McpToolError(
        'illegal_transition',
        `编组任务「${before.title}」不能重开：当前相位是 ${before.phase}，重开只认待复核（awaiting_review）或已取消（cancelled）`,
        {
          hint: before.phase === 'pending'
            ? '待确认的任务用 stratix_mission_confirm 放行'
            : before.phase === 'running'
              ? '还在跑：没有重开一说；等角色任务完成把它带到待复核后再来'
              : '先查 stratix_mission_status 看当前相位',
        }
      );
    }

    // 写入面窄口（与双轨同一先例）：生产宿主由 createCoreMcpHost 组装（同一份 store 的 manager）；
    // 缺席 = 本进程没接 core 运行时 —— 如实报错，绝不「自己在 MCP 层写状态」。
    const writer = host.missionWriter;
    if (!writer) {
      throw new McpToolError('internal_error', '本进程没有编组任务写入面（未接 core 运行时的宿主），重开未执行', {
        hint: '改走与 service 同进程的 HTTP /mcp 端点（那里挂着 core 写入面）',
      });
    }
    if (before.phase === 'cancelled' && !host.dataDir) {
      throw new McpToolError('internal_error', '本进程没有落盘目录，取消复活的事件链无处可写，重开未执行', {
        hint: '改走与 service 同进程的 HTTP /mcp 端点；没有 append-only 台账就不复活',
      });
    }

    // 操作者身份：与调度策略 / 编排域同一口径（端点的缺省 driver；公共端点 external:mcp）。
    // mission 域工具不设 driver 闸（create / confirm / cancel / complete 同口径），身份只进留痕文本。
    const driver = host.defaultDriver ?? DEFAULT_EXTERNAL_TASK_DRIVER;
    const at = new Date().toISOString();

    // 落库：不传 automatic ⇒ core 走手动重开（automatic-reassign-limit 的编组任务顺带
    //   release-manual-review 放行）；taskId 有值时 core 顺带记返修检查点。语义全在 core。
    const reopened = writer.reopenMission(missionId, taskId);
    if (!reopened) {
      // core 静默拒绝了（相位在读后被并发的写改掉了等竞态）：不假装成功。
      throw new McpToolError(
        'illegal_transition',
        `编组任务「${before.title}」没能重开：core 没有落地这次重开（当前 ${before.phase} 相位）`,
        { hint: '先查 stratix_mission_status 看当前相位，再重试' }
      );
    }

    // 留痕：谁、什么时候、为什么重开（reason 原文）—— 走既有检查点路径（checkpoint 命令
    //   + 回读核实，与 stratix_mission_checkpoint 同一纪律：静默记账 ⇒ 回执自己核实）。
    //   MissionCheckpoint 仍只有 { at, note }；cancelled 复活另用 append-only 台账记迁移事件。
    let checkpointNote = `重开（${before.phase} → ${reopened.phase}）：${reason}（操作者 ${driver}，${at}）`;
    if (countCodePoints(checkpointNote) > MAX_CHECKPOINT_NOTE_LEN) {
      // reason 已限 500，前缀仍可能把 note 顶过界（reason 贴着上限时）：
      // 按检查点同款保头截尾加省略号，不因留痕溢出而回滚重开（重开已经落库，相位是事实）。
      const points = [...checkpointNote];
      checkpointNote = `${points.slice(0, MAX_CHECKPOINT_NOTE_LEN - 1).join('')}…`;
    }
    host.dispatchCommand({ type: 'mission.checkpoint', missionId, note: checkpointNote });
    const after = (host.getWorldState().missions ?? []).find((item) => item.id === missionId);
    if (!after) {
      throw new McpToolError('internal_error', '编组任务在重开过程中从名册里消失了（不应发生）', {
        hint: '查服务端日志确认 core 运行时是否异常',
      });
    }
    const checkpoints = after.checkpoints ?? [];
    const last = checkpoints[checkpoints.length - 1];
    if (!last || last.note !== checkpointNote) {
      // 重开已生效但留痕没记上：如实报错（调用方知道相位已动、留痕缺失，可补记）。
      throw new McpToolError(
        'internal_error',
        `编组任务已重开（${after.phase}）但操作留痕没有记上（core 未落地这条检查点）`,
        { hint: '用 stratix_mission_checkpoint 手工补一条重开留痕' }
      );
    }

    if (before.phase === 'cancelled') {
      try {
        await appendMissionReopen(host.dataDir as string, {
          kind: 'mission_reopen',
          mission_id: missionId,
          from_phase: 'cancelled',
          to_phase: 'pending',
          task_id: taskId ?? null,
          reason,
          by: driver,
          at: Date.now(),
        });
      } catch (error) {
        throw new McpToolError(
          'internal_error',
          `编组任务已复活（cancelled → pending）但 mission_reopen 事件落盘失败：${error instanceof Error ? error.message : String(error)}`,
          { hint: '检查 dataDir 是否可写；相位已变，不要重复复活，先补齐台账审计' },
        );
      }
    }

    return toToolResult({
      ok: true,
      data: {
        mission_id: after.id,
        title: after.title,
        previous_phase: before.phase,
        phase: after.phase,
        reopened: true,
        manual_review_cleared: before.manualReviewReason === 'automatic-reassign-limit'
          && after.manualReviewReason === undefined,
        checkpoint: {
          note: last.note,
          at: last.at,
          count: checkpoints.length,
          limit: MAX_MISSION_CHECKPOINTS,
        },
        note: before.phase === 'cancelled'
          ? `已复活（cancelled → pending）：${reason} —— 原检查点保留，mission_reopen 事件已追加；用 stratix_mission_confirm 再放行。`
          : `已重开（awaiting_review → running）：${reason} —— 续派用 stratix_task_assign 带 mission_id，任务完成会把它再次带到待复核。`,
        poll: {
          tool: 'stratix_mission_status',
          args: { mission_id: after.id },
        },
      },
    });
  },
};

/**
 * 撤掉被拒时的下一步建议（按当前相位说人话）。
 */
function cancelRejectionHint(phase: MissionPhase): string {
  switch (phase) {
    case 'confirmed':
      return '已开工的任务撤不掉（撤任务不等于撤活儿）—— 等它跑完，或先把它自己收尾';
    case 'running':
      return '已开工的任务撤不掉（撤任务不等于撤活儿）—— 名下还有在跑 / 待批准的挂载任务；等它们收尾后（挂载结清）本工具会放行；挂着需求门且门没过的可以放弃（仍用本工具，任务转 cancelled 留墓碑）';
    default:
      return '用 stratix_mission_status 看当前相位';
  }
}

async function readRecentDuplicateTasks(
  host: McpHost,
  instanceId: WorldState['activeInstanceId'],
): Promise<readonly MissionDuplicateDeliveredTask[]> {
  const taskResults = host.taskResults;
  if (!taskResults) return [];
  try {
    const pages = await Promise.all((['done', 'failed'] as const).map((view) => taskResults.list({
      view,
      limit: RECENT_DUPLICATE_TASKS_PER_VIEW,
      ...(instanceId ? { instanceId } : {}),
    })));
    return pages
      .flatMap((page) => page.tasks)
      .sort((left, right) => (right.endedAt ?? right.timing?.completedAt ?? 0)
        - (left.endedAt ?? left.timing?.completedAt ?? 0))
      .slice(0, RECENT_DUPLICATE_TASK_LIMIT)
      .map((task) => ({
        id: task.taskId,
        title: task.goalTitle?.trim() || task.taskId,
        phase: task.status,
        requirementText: task.goalPrompt ?? '',
      }));
  } catch {
    return [];
  }
}

function briefRequirementText(brief: MissionBrief | undefined): string {
  return BRIEF_FIELDS.map((field) => brief?.[field] ?? '').join('\n');
}

/**
 * 读 brief **覆盖**入参（@since task_1797386391433_32 · mission_1797384301306_34）
 *   —— 部分更新语义：只传改的那几段，没传的段沿用原值（一个字都不动）。
 *
 * why 与建单那套 readBrief 不同：建单是「四段皆可选、空段 = 无内容」；
 *   这里是**覆盖**：缺省（不传）= 不动这一段；传空串 = 该段清空（合成后这一段消失）。
 *
 * why 要能清空：brief 写错时最常见的两种修法是「改写」与「删掉那一段」——
 *   只有「改写」没有「清空」的话，调用方得写一句占位文字去顶掉它（正文越写越脏）。
 */
function readBriefPatch(args: Readonly<Record<string, unknown>>): MissionBriefPatch | undefined {
  const raw = optionalObject(args, 'brief');
  if (!raw) return undefined;

  const patch: { -readonly [K in keyof MissionBriefPatch]?: string } = {};
  let found = false;
  for (const field of BRIEF_FIELDS) {
    const value = raw[field];
    if (value === undefined) continue;
    if (typeof value !== 'string') {
      throw new McpToolError('invalid_arguments', `brief.${field} 必须是字符串`);
    }
    if (countCodePoints(value) > MAX_BRIEF_FIELD_LEN) {
      throw new McpToolError(
        'invalid_arguments',
        `brief.${field} 超过 ${MAX_BRIEF_FIELD_LEN} 码点上限`,
        { hint: '把这段写短一点（只写这件事的关键约束与判据）' }
      );
    }
    patch[field] = value;
    found = true;
  }
  return found ? patch : undefined;
}

/**
 * 读 brief 入参 —— 形状与长度校验在此，归一（trim / 丢空段）在 core 的 normalizeBrief 里。
 * why 形状校验仍在这里兜底：统一 schema 门（task_201_06）已按 inputSchema 拒掉未知段与
 * 非字符串值（brief 的 additionalProperties: false 递归执行），本函数是 handler 内的
 * 同口径读取器 —— 未知段检查不在这里复制第二份词表。
 */
function readBrief(args: Readonly<Record<string, unknown>>): MissionBrief | undefined {
  const raw = optionalObject(args, 'brief');
  if (!raw) return undefined;

  const next: { -readonly [K in keyof MissionBrief]?: string } = {};
  for (const field of BRIEF_FIELDS) {
    const value = raw[field];
    if (value === undefined) continue;
    if (typeof value !== 'string') {
      throw new McpToolError('invalid_arguments', `brief.${field} 必须是字符串`);
    }
    const trimmed = value.trim();
    if (trimmed.length === 0) continue; // 空段 = 该段无内容（与 core 的 normalizeBrief 同口径）
    if (countCodePoints(trimmed) > MAX_BRIEF_FIELD_LEN) {
      throw new McpToolError(
        'invalid_arguments',
        `brief.${field} 超过 ${MAX_BRIEF_FIELD_LEN} 码点上限`,
        { hint: '把这段写短一点（只写这件事的关键约束与判据）' }
      );
    }
    next[field] = trimmed;
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

/**
 * 读 depends_on 入参 —— 只判形状与条数上限；去重 / 丢自依赖 / 截断在 core 的 normalizeDependsOn 里。
 * why 不静默截断：args.ts 的铁律是"字段给了但形状不对必须报错，不能悄悄当缺省处理"——
 * 悄悄丢一半依赖比报错危险得多（模型会以为依赖都在）。
 */
function readDependsOn(args: Readonly<Record<string, unknown>>): string[] | undefined {
  const dependsOn = optionalStringArray(args, 'depends_on');
  if (!dependsOn) return undefined;
  if (dependsOn.length > MAX_MISSION_DEPENDENCIES) {
    throw new McpToolError(
      'invalid_arguments',
      `depends_on 超过 ${MAX_MISSION_DEPENDENCIES} 条上限`,
      { hint: '拆成多条编组任务，或先收窄依赖链' }
    );
  }
  return dependsOn;
}

/**
 * 一条拆解子任务的解析产物：core 命令载荷（spec）+ 请求原始名单（算 dropped_units 用）
 * + 可选的需求门登记（gate —— **不进 spec**：core 的 MissionDecompositionSpec 没有这个字段）。
 */
interface DecomposeChildInput {
  readonly spec: MissionDecompositionSpec;
  /**
   * 调用方请求的原始单位名单（算 dropped_units 用）；**没传 units 时为 undefined**（= 继承父任务 units）。
   */
  readonly requestedUnits: readonly string[] | undefined;
  /** 把这条子任务登记成需求门（mission_1796617749310_16 R2）；缺省 = 不挂门。 */
  readonly gate?: RequirementGateKind;
}

/** 带门的拆解子任务条目在回执里多一个 gate 字段（没挂门的条目不出现这个键）。 */
function requirementGateField(kind: RequirementGateKind | undefined): { readonly gate?: RequirementGateKind } {
  return kind ? { gate: kind } : {};
}

/**
 * 带路径的必填字符串（args.requireString 的路径化变体）。why 不直接用 requireString(entry, path)：
 *   它按第二个参数**查找字段**，传路径会把查找键变成 "children[0].key"（永远读不到）；
 *   而条目级报错又必须能定位到第几条 —— args.ts 是共用读取器（不在本单写范围），
 *   这里在工具内做路径化变体，语义与 requireString 逐行同款（缺失 / 类型错 / 空白三分）。
 */
function requireStringAt(
  source: Readonly<Record<string, unknown>>,
  name: string,
  path: string
): string {
  const value = source[name];
  if (value === undefined || value === null) {
    throw new McpToolError('invalid_arguments', `参数 ${path} 缺失`, {
      hint: `补齐必填参数 ${path} 后重试`,
    });
  }
  if (typeof value !== 'string') {
    throw new McpToolError('invalid_arguments', `参数 ${path} 必须是字符串`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new McpToolError('invalid_arguments', `参数 ${path} 不能为空`);
  }
  return trimmed;
}

/** 带路径的选填字符串（args.optionalString 的路径化变体，同款语义：空串按缺省）。 */
function optionalStringAt(
  source: Readonly<Record<string, unknown>>,
  name: string,
  path: string
): string | undefined {
  const value = source[name];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    throw new McpToolError('invalid_arguments', `参数 ${path} 必须是字符串`);
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

/** 带路径的字符串数组（args.optionalStringArray 的路径化变体；缺省 = undefined）。 */
function optionalStringArrayAt(
  source: Readonly<Record<string, unknown>>,
  name: string,
  path: string
): string[] | undefined {
  const value = source[name];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) {
    throw new McpToolError('invalid_arguments', `参数 ${path} 必须是字符串数组`);
  }
  return value.map((item, index) => {
    if (typeof item !== 'string' || item.trim().length === 0) {
      throw new McpToolError('invalid_arguments', `参数 ${path}[${index}] 必须是非空字符串`);
    }
    return item.trim();
  });
}

/**
 * 读拆解的 children 入参 —— 只判**形状与长度**（数量、字段词表、key / title / brief 段 /
 * 依赖列表的类型与上限）；key 唯一性、依赖引用与成环等**领域规则**归下一步的包纯函数预校验，
 * 未知单位剔除归 core 对账 —— 这里都不做，也不静默去重 / 截断任何东西。
 * why 路径化报错（children[0].brief.acceptance）：一次拆解最多 6×(1+4+5) 个入参位，
 *   只说"children 不合法"等于让调用方盲猜是哪一条哪一段。
 */
function readDecomposeChildren(args: Readonly<Record<string, unknown>>): DecomposeChildInput[] {
  const raw = args['children'];
  if (!Array.isArray(raw)) {
    throw new McpToolError('invalid_arguments', '参数 children 必须是数组', {
      hint: `children 传 ${MIN_DECOMPOSE_CHILDREN}–${MAX_DECOMPOSITION_CHILDREN} 条子任务计划，每条含 key / title / brief（四段）`,
    });
  }
  if (raw.length < MIN_DECOMPOSE_CHILDREN || raw.length > MAX_DECOMPOSITION_CHILDREN) {
    throw new McpToolError(
      'invalid_arguments',
      `children 需要 ${MIN_DECOMPOSE_CHILDREN}–${MAX_DECOMPOSITION_CHILDREN} 条（收到 ${raw.length} 条）`,
      { hint: '一次拆解至少 2 个子任务、至多 6 个；更小的活直接用 stratix_mission_create 建' }
    );
  }
  return raw.map((item, index) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new McpToolError('invalid_arguments', `children[${index}] 必须是对象`);
    }
    const entry = item as Readonly<Record<string, unknown>>;
    // 条目未知字段由统一 schema 门按 inputSchema 拒（children 的 items.additionalProperties:
    // false 递归执行），这里不再复制第二份条目词表。
    const field = (name: string): string => `children[${index}].${name}`;

    const key = requireStringAt(entry, 'key', field('key'));
    if (countCodePoints(key) > MAX_DECOMPOSE_KEY_LEN) {
      throw new McpToolError(
        'invalid_arguments',
        `${field('key')} 超过 ${MAX_DECOMPOSE_KEY_LEN} 码点上限`,
        { hint: 'key 是本次拆解内的稳定短键（如 research / implement），写短一点' }
      );
    }
    const title = requireStringAt(entry, 'title', field('title'));
    if (countCodePoints(title) > MAX_MISSION_TITLE_LEN) {
      throw new McpToolError(
        'invalid_arguments',
        `${field('title')} 超过 ${MAX_MISSION_TITLE_LEN} 码点上限`,
        { hint: '把标题写短一点（只写这件事是什么）' }
      );
    }
    // 没传 = undefined（要原样保留到 spec：core 据「unitIds 键不在」继承父任务的单位）；显式 [] 是空数组。
    const units = optionalStringArrayAt(entry, 'units', field('units'));
    if (units && units.length > MAX_SELECTION_SIZE) {
      throw new McpToolError(
        'invalid_arguments',
        `${field('units')} 超过 ${MAX_SELECTION_SIZE} 条上限`,
        { hint: '拆成多条子任务，或先收窄指派范围' }
      );
    }
    const priorityRaw = entry['priority'];
    let priority: MissionPriority | undefined;
    if (priorityRaw !== undefined && priorityRaw !== null) {
      if (
        typeof priorityRaw !== 'string' ||
        !MISSION_PRIORITIES.includes(priorityRaw as MissionPriority)
      ) {
        throw new McpToolError(
          'invalid_arguments',
          `参数 ${field('priority')} 只能是：${MISSION_PRIORITIES.join(' / ')}`
        );
      }
      priority = priorityRaw as MissionPriority;
    }
    const instanceId = optionalStringAt(entry, 'instance_id', field('instance_id'));
    if (instanceId !== undefined && countCodePoints(instanceId) > MAX_DECOMPOSE_INSTANCE_LEN) {
      throw new McpToolError(
        'invalid_arguments',
        `${field('instance_id')} 超过 ${MAX_DECOMPOSE_INSTANCE_LEN} 码点上限`,
        { hint: 'instance_id 是副本 id（如 wsp_sandbox），写完整的真实 id' }
      );
    }
    const brief = readRequiredBrief(entry, field('brief'));
    const dependsOnKeys = readDependsOnKeys(entry, 'depends_on_keys', field('depends_on_keys'));
    const gate = readGate(entry, field('gate'));

    return {
      requestedUnits: units,
      ...(gate ? { gate } : {}),
      spec: {
        key,
        title,
        // 没传 units 就不放 unitIds 键 —— core 据「键不在」继承父任务的单位并让子任务落 pending；
        // 显式 [] 照旧放空数组（待指派草稿 draft）。此前 ?? [] 把「没传」折成空数组，两种意图被搅成同一种
        //（拆出来的全是 draft，MCP 面又没有给 draft 指派单位的工具 ⇒ 经 MCP 拆完开不了工）。
        ...(units ? { unitIds: units } : {}),
        brief,
        ...(dependsOnKeys ? { dependsOnKeys } : {}),
        ...(priority ? { priority } : {}),
        ...(instanceId !== undefined ? { instanceId } : {}),
      },
    };
  });
}

/**
 * 读拆解子任务的需求门标记（mission_1796617749310_16 R2）—— 可选枚举，合法性用账本模块的**同一份**词表判
 * （统一 schema 门的 enum 在 handler 之前拒一道；这里是 handler 内的同口径读取器，直接调 handler 时也拦得住）。
 * why 报错带路径（children[0].gate）：一次拆解最多 6 条，只说"gate 非法"等于让调用方盲猜是哪一条。
 */
function readGate(entry: Readonly<Record<string, unknown>>, path: string): RequirementGateKind | undefined {
  const value = entry['gate'];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || !isRequirementGateKind(value)) {
    throw new McpToolError(
      'invalid_arguments',
      `参数 ${path} 只能是：${REQUIREMENT_GATE_KINDS.join(' / ')}（不写 = 不挂需求门）`,
      { hint: 'gate 把这条子任务登记成需求门：requirement-clarify 需求澄清 / requirement-match 需求对照' }
    );
  }
  return value;
}

/**
 * 读拆解子任务的 brief —— 与 stratix_mission_create 的 readBrief 两个关键差异：
 *   ① **必填**（拆出来的子任务必须自带完整合同，缺段 / 空段直接拒绝，不做"空段 = 没写"的宽松处理）；
 *   ② 报错带路径（children[N].brief.xxx），一次拆解的入参位多，报错必须能定位。
 * 归一（trim）在这里做完再透传 —— 与 core 的 normalizeBrief 同口径，不产生第二份语义。
 */
function readRequiredBrief(
  entry: Readonly<Record<string, unknown>>,
  path: string
): MissionBrief {
  const raw = entry['brief'];
  if (raw === undefined || raw === null) {
    throw new McpToolError('invalid_arguments', `参数 ${path} 缺失`, {
      hint: '拆解出的子任务必须自带完整合同：brief 四段（requirements / acceptance / deliverables / constraints）缺一不可',
    });
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new McpToolError('invalid_arguments', `参数 ${path} 必须是对象`);
  }
  const segments = raw as Readonly<Record<string, unknown>>;
  // 未知段由统一 schema 门按 inputSchema 拒（children[i].brief 的 additionalProperties: false），
  // 这里按 BRIEF_FIELDS 逐段读取必填四段。
  const next: { -readonly [K in keyof MissionBrief]: string } = {
    requirements: '',
    acceptance: '',
    deliverables: '',
    constraints: '',
  };
  for (const briefField of BRIEF_FIELDS) {
    const value = segments[briefField];
    if (value === undefined || value === null) {
      throw new McpToolError('invalid_arguments', `${path}.${briefField} 缺失`, {
        hint: '拆解出的子任务必须自带完整合同：brief 四段缺一不可（这里与 stratix_mission_create 的可选 brief 不同）',
      });
    }
    if (typeof value !== 'string') {
      throw new McpToolError('invalid_arguments', `${path}.${briefField} 必须是字符串`);
    }
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      throw new McpToolError('invalid_arguments', `${path}.${briefField} 不能为空`, {
        hint: '空段拒绝：子任务合同必须四段齐全，没有内容就不要拆这一条',
      });
    }
    if (countCodePoints(trimmed) > MAX_BRIEF_FIELD_LEN) {
      throw new McpToolError(
        'invalid_arguments',
        `${path}.${briefField} 超过 ${MAX_BRIEF_FIELD_LEN} 码点上限`,
        { hint: '把这段写短一点（只写这件事的关键约束与判据）' }
      );
    }
    next[briefField] = trimmed;
  }
  return next;
}

/**
 * 读拆解子任务的 depends_on_keys —— 只判形状与上限（≤5 条、每条 ≤64 码点、非空字符串）。
 * why 不在 MCP 去重 / 丢未知依赖：重复依赖、未知引用、自依赖、成环是**领域规则**，
 *   由包纯函数（预校验）与 core（落库裁决）执行 —— 悄悄丢一半依赖比报错危险得多
 *   （模型会以为依赖都在）。条数上限 5 是数学上限：兄弟最多 5 个，超过必含非法引用。
 */
function readDependsOnKeys(
  entry: Readonly<Record<string, unknown>>,
  name: string,
  path: string
): string[] | undefined {
  const dependsOnKeys = optionalStringArrayAt(entry, name, path);
  if (!dependsOnKeys) return undefined;
  if (dependsOnKeys.length > MAX_DECOMPOSE_DEPS_PER_CHILD) {
    throw new McpToolError(
      'invalid_arguments',
      `${path} 超过 ${MAX_DECOMPOSE_DEPS_PER_CHILD} 条上限（一次拆解最多 ${MAX_DECOMPOSITION_CHILDREN} 个兄弟）`,
      { hint: '检查是否把同一个依赖写了多次；依赖只能引用本次拆解内的其他 key' }
    );
  }
  const oversized = dependsOnKeys.find((dep) => countCodePoints(dep) > MAX_DECOMPOSE_KEY_LEN);
  if (oversized) {
    throw new McpToolError(
      'invalid_arguments',
      `${path} 里有超过 ${MAX_DECOMPOSE_KEY_LEN} 码点的 key`,
      { hint: '依赖引用的 key 必须与某个子任务条目的 key 一致（≤64 码点）' }
    );
  }
  return dependsOnKeys;
}

/**
 * 拆解结构化 issue → MCP 错误文案。**只是文案**：判"合不合法"的规则只有包纯函数一份
 * （core/mission/manager.ts 里另有一份给 Notice 用的同源文案，那是 core 的播报面；
 * 这里是 MCP 错误信封的播报面 —— 两处各说各的话，规则本身没有第二份）。
 */
function describeDecomposeIssue(issue: MissionDecompositionIssue): string {
  const key = issue.key ? `（${issue.key}）` : '';
  const detail = issue.detail ? `：${issue.detail}` : '';
  switch (issue.code) {
    case 'children-count':
      return `子任务数量不在允许区间 ${issue.detail ?? ''}`;
    case 'missing-key':
      return `子任务缺少 key ${issue.detail ?? ''}`;
    case 'duplicate-key':
      return `子任务 key 重复${key}`;
    case 'missing-title':
      return `子任务缺少标题${key}`;
    case 'missing-brief':
      return `子任务 brief 四段合同不全${key}${detail}`;
    case 'self-dependency':
      return `子任务依赖自己${key}`;
    case 'unknown-dependency':
      return `子任务引用了拆解外的依赖${key}${detail}`;
    case 'duplicate-dependency':
      return `子任务重复依赖同一项${key}${detail}`;
    case 'circular-dependency':
      return `子任务依赖成环${detail}`;
    case 'parent-terminal':
      return `父任务已收尾（${issue.detail ?? ''}），不能再拆`;
    case 'parent-already-decomposed':
      return '任务已拆解过，不能重复拆解';
    case 'missing-mission-id':
      return `内部错误：子任务 id 缺失${key}`;
    case 'unknown-mission-id-key':
      return `内部错误：id 映射包含计划外 key${key}`;
    case 'duplicate-mission-id':
      return `子任务 id 冲突${detail}`;
    case 'parent-id-in-mapping':
      return `内部错误：id 映射包含父任务自身 id${detail}`;
  }
}

/** 去重后的名单长度（core 的 dropped 口径：按去重后的入参个数算）。 */
function countUnique(unitIds: readonly string[]): number {
  return new Set(unitIds.filter((id) => id.length > 0)).size;
}

/**
 * "有效名单为空"的成因（说人话：到底是没传，还是传了但战场上一个都没有）。
 * why 要分两种说法：调用方看到"没指派任何人"会以为是自己漏传了 units，
 * 看到"id 都不存在"才会去查战场单位 id —— 两者的下一步完全不同。
 */
function describeEmptyRoster(requestedUnits: readonly string[]): string {
  if (requestedUnits.length === 0) return 'units 为空，没有可指派的单位';
  return `units 里的 ${requestedUnits.length} 个单位 id 在战场上一个都不存在`;
}

/**
 * 回滚：把刚建出来、却没能开工的编组任务撤下（@since v3.7，task_126）。
 *
 * why 需要它：先验后建能挡掉**已知**的失败，但"建档之后才发现失败"这条路一旦发生，
 * 留在名册里的就是一条**没人认领的孤儿**（draft / pending）—— 调用方拿到的错误里若没有
 * mission_id，它连自己留下了什么都无从得知（评估报告 N2）。
 * 撤得掉（core 的 canRemoveMission：draft / pending 都可撤）就撤，撤不掉就如实把
 * mission_id 报出去，交给调用方用 stratix_mission_cancel 收尾。
 *
 * @returns 是否撤掉了（true = 名册里已经没这条了）。
 */
function rollbackMission(host: McpHost, missionId: string): boolean {
  host.dispatchCommand({ type: 'mission.remove', missionId });
  return !(host.getWorldState().missions ?? []).some((item) => item.id === missionId);
}

/** 战场单位名（查不到就是 null —— 不编造）。 */
function unitName(state: WorldState, unitId: string): string | null {
  const unit = state.units.find((item) => item.id === unitId);
  return unit?.name ?? null;
}
