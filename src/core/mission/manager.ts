/**
 * 文件职责：**任务域的写入面** —— 把 HudCommand（mission.create / assign / confirm / cancel）
 *   与程序化调用翻译成状态机动作，并把结果**投影进 store**（WorldState.missions + units 的占用字段）。
 *   相位裁决全在 machine.ts（纯函数），本文件只做三件事：找对象 → 跑动作 → 写库 + 上报。
 *   来源：docs/REFACTOR_PLAN_V3.md §2「mission/ 任务分解 / 指派 / 回报状态机」。
 * 输入：core/store 的 CoreStore；core/runtime 转译好的 mission.* 命令参数（title/unitIds/decision…）。
 * 输出：WorldState.missions 与 WorldState.units[].missionId 的写入；失败时的 Notice。
 * 禁止事项：
 *   1. 自己订阅总线 / 自己 emitState —— 状态广播的唯一出口是 core/runtime.ts 的 store 订阅
 *      （与 agent-link 同一铁律，否则一次变更广播两遍，两侧白重渲染一次）；
 *   2. 在这里判定相位合法性 —— 那是 machine.ts 的职责，两处判定必然漂移；
 *      （@since v3.6 task_120「撤掉未开工的任务」也一样：判据在 machine.ts 的 canRemoveMission）
 *   3. 在命令里抛异常 —— 命令总线是同步的，抛异常会打断整轮广播；一切失败都转成 Notice；
 *   4. 让 missions 无限增长 —— 超过 MAX_MISSIONS 先丢终态历史（见 pruneMissions）；
 *   5. 改单位忙闲（UnitView.status）—— 那份真相由 world / agent-link 投影，本模块只碰 missionId。
 *
 * 为什么本文件不自己订阅命令通道（与 agent-link 的做法不同）：agent-link 持有长驻连接（外部资源，
 * 必须随 runtime 起停），而任务域是纯内存投影，没有资源可清理；让 core/runtime.ts 像调用选择状态机
 * 那样直接调用本模块，少一次总线订阅、少一层"这条命令归谁"的判定，代价只是四行 case。
 *
 * 广播次数（perf）：一次命令通常只写一次 store（状态迁移 + 单位占用同步合并成同一次 setState），
 * 另加 store.pushNotice 自带的一次广播（与 agent-link 同一口径；通知队列本身受 MAX_NOTICES 约束）。
 *
 * @since v3.38（task_077）检查点（checkpoint）命令是**唯一的例外**：它**不发 Notice**
 * （成功与失败都不发）—— 记账是高频后台动作，逐条通知会冲垮通知队列并盖掉该让人看见的消息。
 * @since v3.39（task_078）**依赖解锁调度**：本文件多管两件事（都不新增相位、不改状态机）：
 *   1. 终态迁移（done / cancelled）时算一遍"刚刚解锁"的下游任务（collectNewlyUnlocked），
 *      并通过**既有** store 投影 + Notice 出口报出去 —— 解锁状态是**派生状态**（真相在相位上），
 *      因此"广播"就是那一次状态广播本身（不另开广播口，避免一次变更广播两遍，见本文件铁律 1）；
 *   2. confirm 守门：依赖未满足的任务**拒绝确认**，并报出还差哪几个（findMissingDependencies）。
 *      ★ 只守 accept：**拒绝 / 叫停永远允许** —— 前置没满足时用户最需要的就是能把任务撤掉。
 *
 * @since task_1797182697845_38 **终态历史按「收尾先后」排队**：进终态（done / cancelled）的那条
 *   编组任务**移到名册末尾** —— 名册上限（MAX_MISSIONS，广播体积铁律）不变，腾位子时丢的仍是
 *   「最靠前的终态条」，但名册的终态段从此按**收尾先后**排队 ⇒ 被挤掉的是**最早收尾**的那条。
 *   why 要改：名册原本是**创建序** ⇒ 「创建得早、今天才关单」的旧单排在最前，
 *   **下一个建单就把它挤掉**，关单回执里的 poll 建议当场自打脸
 *   （真机证据 2026-12-14 00:54，mission_1796617749605_97 / mission_1796696777398_10：
 *   关单成功后 stratix_mission_status 立刻回 mission_not_found）。
 *   保留期语义（文档化在 docs/MCP-SPEC.md §3.2）：名册每副本 100 条，
 *   **在办的一条不丢**，终态历史按收尾先后排队、最早收尾的先被挤出；
 *   刚关的单可查（直到本副本再收尾 100 条编组任务为止）。
 * @since v3.3（task_204 / M2-07）**按副本裁剪**：missions 的上限是**每副本**的
 *   （design §1.4 B4a「副本配额不互相挤」）—— 裁剪只吃**当前副本**的任务，
 *   别的副本的任务既不占本副本的位子，也不被本副本的裁剪顺手丢掉。
 *   归属口径（缺省 ⇒ 默认沙盒）见 core/project/entity-scope.ts（唯一出处）。
 * @since task_201_02 **动态拆解接入**：decomposeMission 一次原子拆解（父子树 + 单位占用
 *   同一次 setState 落库，合同/DAG/物化规则全在 @stratix-rts/task-engine，本文件只做接线）；
 *   completeMission 前置父聚合验收门（@since task_1797194520324_7 起吃 machine.ts 的已结算
 *   裁决版）—— 子任务未全部收尾拒绝 done（未终态的在办子任务 / 审计记录声明但缺失的 child），
 *   **cancelled 算已结算**（合法终态，叫停 ≠ 还在办），新增 children-incomplete 拒绝码。
 *   @since task_1797652285353_5 收敛语义下沉回 `@stratix-rts/task-engine`（cancelled 结算 +
 *   supersededBy 回挂链，判据单源）；machine.ts 裁决版只剩收尾台账兜底，本文件的门不变。
 * @since mission_1796617749310_16 R1 **关单守门端口**：completeMission 在相位守门之前先问
 *   options.completionGuard（由组合根注入；缺省 = 不设守门，行为与此前完全一致）——
 *   挂着需求门而门还没有通过的裁定的任务不许关单（requirement-gate-not-passed）。
 *   守门判定不在这里做：core 不读账本，本文件只认端口给的结论。
 * @since mission_1797133068050_9 **交付血统守门**：关单前再问一道门 ——
 *   编组任务里**含代码改动的交付**若其 commit 不在 master 血统（`git merge-base --is-ancestor`
 *   不成立）⇒ 拒绝关单（delivery-off-master），并逐条点名任务 id ↔ commit；
 *   `completeMission(id, { allowOffMaster: true })` 是显式逃生门（放行但留审计痕迹）。
 *   判据在 lineage.ts（纯函数）；守门由服务侧注入（core 不跑 git、不读仓库）。
 *   自动收尾路径（角色任务 completed → settleMission）只**留痕**（检查点点名），
 *   **不挡相位** —— 挡住会把编组任务永远卡在 running，等于打死正常流（见该方法注释）。
 */

import { DEFAULT_MISSION_AUTOMATIC_REASSIGN_LIMIT } from '@stratix-rts/task-engine';

/**
 * 血统重评的默认冷却（@since mission_1797347877314_48 · R3）：同一条编组任务两次重评的最小间隔。
 *
 * why 30 秒：读路径（有人看板）可能高频触发，而重评要真跑 git 探针 ——
 *   30 秒足够让「父会话推完 master 后查板」这一轮命中，也把重复探针的次数压到最低。
 */
const DEFAULT_LINEAGE_REEVALUATION_COOLDOWN_MS = 30_000;

/**
 * 血统重评节流表的容量上限（@since mission_1797347877314_48 · R3）。
 * why 有界：条目是历史 missionId —— 名册挤位后 id 不再出现，但表里还留着 ⇒ 超出按最旧淘汰。
 */
const MAX_LINEAGE_REEVALUATION_ENTRIES = 256;

import type { CommandRejectionPort } from '../command-rejection';
import { filterInstanceScope, mergeScopedTrim, scopeOf } from '../project/entity-scope';
import { worldStore, type CoreStore } from '../store';
import {
  MAX_MISSIONS,
  MAX_SELECTION_SIZE,
  MISSION_TITLE_PENDING,
  NOTICE_TTL_MS,
  type ConfirmDecision,
  type MissionBrief,
  type MissionPriority,
  type MissionView,
  type NoticeLevel,
  type UnitView,
} from '../types';

import {
  buildMissionArchiveEntry,
  getMissionArchive,
  type MissionArchiveEntry,
} from './archive';
import {
  buildDualTrackBrief,
  getDualTrackRecord,
  pairTwinTaskIds,
  registerDualTrackRecord,
  validateDualTrackBrief,
  validateDualTrackTracks,
  type DualTrackIssue,
  type DualTrackTrackSpec,
  type MissionDualTrackRecord,
} from './dualtrack';
// @since task_1798220727984_47：有序管线的域判据与模块级登记处（判据表单源在 ./mission-pipeline.ts，
//   本层只取事实跑动作 —— 与 reevaluation 同款分层）。
import {
  getPipelineChangeListener,
  getPipelineWipLimitReader,
  MAX_PIPELINES,
  MAX_PIPELINE_SEGMENTS,
  missionPipelineAdvance,
  missionPipelineCreateDecision,
  type MissionPipeline,
  type MissionPipelineCreateOutcome,
  type MissionPipelineCreateInput,
} from './mission-pipeline';
// @since task_1797854573942_16：零交付改道的留痕文案（判据在 ./failed-delivery-disposition.ts，
//   本层只写相位；文案与判据同源，免得同一死因两种说法）。
import {
  failedEmptyDeliveryDeferNote,
  failedEmptyDeliveryKeptRunningNote,
  failedSnapshotReviewNote,
  // @since task_1797879747092_6：第四类运营死因（上游限流 rate_limited）的判据与留痕文案
  //   —— 名单只有一份（./failed-delivery-disposition.ts），本层只写相位。
  operationalFailureCauseLabel,
  operationalFailureDeferNote,
  operationalFailureKeptRunningNote,
} from './failed-delivery-disposition';
import {
  decideSupersedeRelease,
  describeLineageViolation,
  describeMissionLineageReleases,
  findBlockingCheckpointNote,
  getMissionDeliveryLineageGuard,
  getMissionMergeCommitProbe,
  isMissionLineageCheckpointNote,
  MISSION_LINEAGE_CHECKPOINT_PREFIX,
  MISSION_LINEAGE_UNDECIDED_CHECKPOINT_PREFIX,
  type MissionDeliveryLineageGuard,
  type MissionLineageOnMaster,
  type MissionLineageRelease,
  type MissionLineageVerdict,
} from './lineage';
import {
  appendMissionCheckpoint,
  applyMissionAction,
  canRemoveMission,
  collectNewlyUnlocked,
  createMission as createMissionView,
  dropSettledMissions,
  evaluateParentMissionCompletionWithSettlementRuling,
  findMissingDependencies,
  isTerminalPhase,
  materializeMissionDecomposition,
  noteMissionTaskFailure,
  renameMission,
  shortMissionId,
  validateMissionDecomposition,
  // @since mission_1797729295653_32：运营死因改道的判据与留痕文案（包函数，原样转发）。
  //   @since task_1797879747092_6：留痕文案改走 src 侧的 operationalFailure*（第四类上游限流
  //   要指名死因）⇒ 包内那两份文案在本层不再直接引用（判据仍由 applyMissionDeferral 原样转发）。
  DEFERRAL_BLOCKING_TASK_STATUSES,
  applyMissionDeferral,
  // @since task_1797796910300_1：撤回判据单源（相位合法性一份出处，manager 只喂挂载计数）。
  missionWithdrawDecision,
  // @since task_1798373071742_3：撤回**落点**单源（判据 + 落点合成一份；留痕与相位迁移同源）。
  missionWithdrawLanding,
  // @since mission_1798134155778_25：进待复核的**凭据判据单源** + 凭据留痕文案
  //   （manager 只喂事实，不另写口径）。
  missionSettleDecision,
  missionSettleEvidenceNote,
  // @since task_1797829722931_18：收割判据单源（相位合法性一份出处，manager 只喂并回计数）。
  missionHarvestDecision,
  type MissionAction,
  type MissionDecompositionIssue,
  type MissionDecompositionSpec,
  type MissionDeferralResult,
} from './machine';
import {
  describeMergeReceiptEvidence,
  getMissionDeliveryMergeReceiptReader,
  readMissionDeliveryMergeReceiptsSafe,
  type MissionDeliveryMergeReceiptReader,
} from './merge-receipts';
import {
  decideAdoptionEvidence,
  decideAssetLandingRelease,
  decideLineageProbeOutcome,
  decideMergeReceiptFallback,
  describeAdoptionEvidence,
  describeAssetLandingEvidence,
  describeExternalHomeEvidence,
  describeMergedLineageCommits,
  findLatestMissionCancelAudit,
  findMountedMissionTasks,
  findUnsettledMissionTasks,
  isLineageReevaluationThrottled,
  type LineageProbeOutcome,
  type MissionAssetLandingDeclaration,
  type MissionAssetLandingEvidence,
  type MissionLineageReevaluationCode,
  type MissionLineageReevaluationResult,
} from './reevaluation';
import type {
  MissionExternalHomeEvidence,
  MissionSettlementLedgerPort,
  MissionSettlementRecord,
} from './settlement';
import { getMissionExternalHomeReader, getMissionSettlementLedger, readExternalHomeSafe } from './settlement';
import {
  getMissionWipLimitReader,
  missionWipCapacityDecision,
  type MissionWipLimitReader,
} from './wip-gate';

/** 命令/调用被拒的机器可读原因。 */
export type MissionRejectionCode =
  | 'not-found'
  | 'empty-title'
  | 'limit-exceeded'
  | 'illegal-transition'
  /**
   * @since v3.39（task_078）依赖未满足：这条任务的前置还没收尾，**不允许确认**。
   * 与 illegal-transition 分开的原因：两类拒绝要给人不同的说法 —— 非法迁移是"这一步本来就不该做"，
   * 依赖未满足是"再等一下就能做"，后者还得报出**还差哪几个**（缺了信息用户就只能干瞪眼）。
   */
  | 'dependencies-unmet'
  /**
   * @since task_201_02 父任务聚合验收未过：complete 时存在未收尾的子任务
   * （未终态的在办子任务 / 审计记录声明但缺失的 child；@since task_1797194520324_7 起
   * cancelled 算已结算、不再挡门 —— 已结算口径与 §2.57 双轨合成前提同一份）。
   * 附 incompleteChildIds 证据（**原样证据口径**：可能含 cancelled —— 读回要如实，见 machine.ts）。
   */
  | 'children-incomplete'
  /**
   * @since mission_1796617749310_16 R1 关单守门未过：这条任务挂着需求门，而门还没有通过的裁定
   * （需求澄清仍有待答问题 / 需求对照被打回 / 交付无法解析）。守门判定由组合根注入，core 不读账本。
   */
  | 'requirement-gate-not-passed'
  /**
   * @since mission_1797133068050_9 关单血统守门未过：编组任务里**含代码改动的交付**其 commit
   * 不在 master 血统（`git merge-base --is-ancestor <headCommit> origin/master` 不成立）。
   *
   * why 是独立码（不是 illegal-transition）：这是「交付没落地」而不是「这一步不可执行」——
   *   两句话要给人不同的说法（前者有补救动作：先合并再关单）。
   * 越线清单（任务 id ↔ commit）随 Notice 一起给到人（关单被拒时一条通知列全，不留半句）。
   */
  | 'delivery-off-master'
  /**
   * @since task_201_02 拆解被拒：父终态 / 重复拆解 / 非法合同 / DAG / id 冲突 ——
   * 结构化 issue 列表随 Notice 一起给到人。
   */
  | 'decompose-rejected'
  /**
   * @since task_1797187170991_66 **双轨派生被拒**：轨道数越界 / 标签重复 / 角色不在册 /
   * agentKind 相同（同模型族不算双轨）/ 共享 brief 四段不全 / 父任务终态 / 已双轨过 /
   * 子任务 id 冲突 —— 结构化 issue 列表（形状照 decompose-rejected）。
   */
  | 'dualtrack-rejected'
  /**
   * @since mission_1797317009199_101 确认撤回被拒：编组任务名下还有未结算的挂载任务
   * （running / queued 等非终态角色任务）—— 决定可以收回，**已开工的活儿不跟着回退**。
   * why 是独立码（不是 illegal-transition）：illegal-transition 说的是「相位不对，这一步
   *   本来就不该做」；这里是「相位对，但名下有活儿」—— 两句话给人的下一步不同：
   *   前者去看相位，后者先把挂载任务逐条收尾（或叫停）再回来撤。
   * 未结算清单（任务 id + 状态）随 Notice 一起给到人，一条通知列全，不留半句。
   */
  | 'withdraw-mount-not-settled'
  /**
   * @since task_1798217040044_35 确认被在制容量门拦下：该副本的编组在制（confirmed / running）
   *   落地后会超出调度策略的 missionWip 上限（与 `stratix_mission_ready` 同一配置源）。
   *   why 是独立码：illegal-transition 说「相位不对」、limit-exceeded 说「名册满了」，
   *   这里说的是「在制车道满了」—— 下一步是收尾 / 叫停一条**在办**任务，不是删历史也不是等相位。
   *   占用事实（当前占用 / 上限 / 占用者短码）随 Notice 一起给到人。
   */
  | 'mission-wip-limit-reached'
  /**
   * @since task_1798220727984_47 建管线被拒：mission_ids 为空 / 超过单管线上限 /
   *   任一 missionId 不在册 —— 结构化 issue 列表随 Notice 一起给到人
   *   （照 decompose-rejected / dualtrack-rejected 的「多原因逐条说清」先例）。
   */
  | 'pipeline-rejected'
  /**
   * @since task_1798220727984_47 管线查无此单：query / advance 的管线 id 不存在。
   * why 是独立码（不是 not-found）：not-found 在本词表里说的是「编组任务不存在」
   *   （读回面按 mission_not_found 翻译）；管线的「没有这条管线」是另一件事，混用会误导。
   */
  | 'pipeline-not-found';

type CommitResult =
  | {
      readonly ok: true;
      readonly mission: MissionView;
      readonly droppedUnits: number;
      /** @since v3.39（task_078）本次终态迁移顺带解锁的下游任务（可能为空）。 */
      readonly unlocked: readonly MissionView[];
    }
  | {
      readonly ok: false;
      readonly code: MissionRejectionCode;
      /** @since v3.39（task_078）依赖未满足时，缺哪几个依赖 id（仅 dependencies-unmet 非空）。 */
      readonly missing?: readonly string[];
      /**
       * @since task_201_02 聚合验收未过时，全部未收尾子任务 id（仅 children-incomplete 非空；
       * 含审计记录声明但 missions 里缺失的 child id）。@since task_1797194520324_7 起
       * 关单裁决认 cancelled 为已结算，但这里的证据列表保持**原样口径**（可能含 cancelled
       * —— 读回面要如实，与 machine.ts 的说明一致）。
       */
      readonly incomplete?: readonly string[];
      /** @since task_201_02 拆解被拒时的结构化 issue 列表（仅 decompose-rejected 非空）。 */
      readonly issues?: readonly MissionDecompositionIssue[];
    };

/**
 * 双轨派生的结论（判别联合 —— 失败时**带结构化 issue**，不只回一句人话）。
 *
 * why 不复用 decomposeMission 的 `| null` 形状：双轨的拒绝理由是多条的
 *   （轨道数、标签重复、角色不在册、agentKind 撞车……），调用方要能逐条说清「哪一条轨道、
 *   因为什么」—— 拆解那套「null + Notice」的口径在这里信息量不够。
 */
export type DualTrackMissionOutcome =
  | {
      readonly ok: true;
      /** 父编组任务（带双轨检查点）。 */
      readonly parent: MissionView;
      /** N 条轨道子任务（按轨道输入顺序）。 */
      readonly children: readonly MissionView[];
      /** 双轨元数据（轨道 + 互为 twin 的子任务 id 对）。 */
      readonly record: MissionDualTrackRecord;
    }
  | {
      readonly ok: false;
      readonly code: MissionRejectionCode;
      /** 结构化拒绝事实（仅 dualtrack-rejected 非空）。 */
      readonly issues?: readonly DualTrackIssue[];
    };

export interface MissionManagerOptions {
  /** 状态持有者；默认 worldStore 单例。单测用 createStore() 隔离。 */
  readonly store?: CoreStore;
  readonly now?: () => number;
  readonly createId?: (prefix: string) => string;
  /** 任务条数上限；默认契约常量 MAX_MISSIONS。 */
  readonly maxMissions?: number;
  /**
   * 拒绝上报端口（mission_1796653799589_22 K3）：命令被 core 拒绝时发一条结构化事实（零 IO，落盘由组合根决定）。
   * 缺省 = 不上报。
   */
  readonly onRejection?: CommandRejectionPort;
  /**
   * 关单守门端口（mission_1796617749310_16 R1）：completeMission 在相位守门之前先问它。
   * 返回 ok=false 时关单被拒（结构化上报 requirement-gate-not-passed），任务原样不动。
   * 缺省 = 不设守门，行为与此前完全一致。
   */
  readonly completionGuard?: MissionCompletionGuard;
  /**
   * 关单血统守门端口（mission_1797133068050_9）：completeMission 在相位守门之后、落库之前先问它。
   *
   * 判据：编组任务内**含代码改动的交付**，其 commit 若不在 master 血统 ⇒ 关单被拒。
   * 纯报告交付（改动全在 reports/ 下）与 allowEmptyDelivery 豁免；探针判不了（origin/master 缺失）
   * 跳过校验 —— 不误杀。
   *
   * 缺省 = 不设守门；若构造参数也没给，则问模块级登记处（服务侧注入，见 lineage.ts）；
   * 两处都没有 ⇒ 行为与此前完全一致。
   */
  readonly deliveryLineageGuard?: MissionDeliveryLineageGuard;
  /**
   * 收割回执读口（@since task_1798560256867_5）：血统重评在守门**零证据**（兜底证据门落下）时
   * 追加查 delivery-merges-audit.jsonl 的 merged 回执 —— 问它要「这条编组名下有哪些任务有回执」。
   *
   * why 同步读口：重评是同步命令总线上的判定；账本异步读由读口供给方自己预热缓存
   *   （网关工具层在读状态前刷新），core 不读盘。
   *
   * 缺省 = 问模块级登记处（网关工具层注入，见 merge-receipts.ts）；两处都没有 ⇒ 回执证据源
   * 整路缺席，重评判定与此前逐字一致（fail closed）。
   */
  readonly deliveryMergeReceiptReader?: MissionDeliveryMergeReceiptReader;
  /**
   * 收尾台账端口（@since task_1797631872009_1）：终态迁移（done / cancelled）落地时经写口上报
   * 一条收尾记录 —— 聚合关单门据此放行**已被名册挤出**的子任务（missions 数组上限 100）。
   * 缺省 = 问模块级登记处（服务侧注入，见 settlement.ts）；两处都没有 = 不记账，行为与此前一致。
   */
  readonly settlementLedger?: MissionSettlementLedgerPort;
  /**
   * 在制上限读口（@since task_1798217040044_35）：confirm 进计数相位（confirmed / running）之前，
   * 用它解析该副本生效的上限（与 `stratix_mission_ready` 同一配置源 —— 调度策略 missionWip 段）。
   * 返回 null = 解析不了（策略缺席）⇒ 闸休眠，行为与此前逐字一致。
   * 缺省 = 问模块级登记处（服务侧组合根注入，见 wip-gate.ts）；两处都没有 = 闸休眠。
   */
  readonly wipLimitReader?: MissionWipLimitReader | null;
  /**
   * **有序管线的容量上限读口**（@since task_1798220727984_47）：段激活（decideMission accept）
   *   **之前**，用它解析该副本生效的在制上限；解析不了（null）= 闸休眠。
   * 缺省 = 问模块级登记处（./mission-pipeline.ts）；两处都没有 = 闸休眠（激活照常）。
   * why 管线要再读一次：管线自己**不设闸、不预检** —— 激活动作就是 decideMission(accept)，
   *   WIP 闸在那条路上自然生效；这里再读一次只是为了**在拒绝 Notice 里点名管线身份**
   *   （「管线 X 的第 N 段没激活」而不是一句无主的 confirm 拒绝），判据本身零重复。
   */
  readonly pipelineWipLimitReader?: MissionWipLimitReader | null;
  /** 同一编组任务的自动重派上限；缺省 3。手动父会话 reopen 不读这个配置。 */
  readonly maxAutomaticReassignments?: number;
  /**
   * **血统重评的冷却毫秒**（@since mission_1797347877314_48 · R3）：同一条编组任务两次重评的最小间隔。
   *
   * why 要冷却：重评要真跑 git 探针（`git merge-base --is-ancestor`，每条交付一次），
   *   而重评的触发点是**读路径**（有人看板）—— 不节流的话，父会话每 10 秒查一次板
   *   就是每 10 秒重跑一遍探针（读路径不许变成 IO 热点，docs/PERFORMANCE_GUIDELINES.md）。
   *
   * 缺省 30_000（30 秒）；0 = 不节流（单测与「刚推完就查板」的快路径用）。
   */
  readonly lineageReevaluationCooldownMs?: number;
}

/* 血统重评的结局码与结果类型住在 ./reevaluation（判据表模块）——
 *   R4 起判据表是**纯函数单源**：manager 只取事实、跑动作，判定口径不写在动作里。 */

/** 关单守门的结论：ok=true 放行；ok=false 连同给人看的 detail 一起拒绝（码目前只有需求门一种）。 */
export type MissionCompletionGuardResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: 'requirement-gate-not-passed'; readonly detail: string };

/** 关单守门端口：由组合根注入（生产 = 查需求门账本）；core 只认结论，不读账本。 */
export type MissionCompletionGuard = (mission: MissionView) => MissionCompletionGuardResult;

export interface MissionManager {
  readonly store: CoreStore;
  /**
   * 立一条任务（指派名单非空即直接进入 pending 待确认）。失败返回 null 并上报 Notice。
   * @since v3.38（task_077）brief（结构化正文）与 dependsOn（前置任务 id）为可选透传。
   */
  createMission(input: {
    readonly title: string;
    readonly unitIds: readonly string[];
    readonly brief?: MissionBrief;
    readonly dependsOn?: readonly string[];
    readonly priority?: MissionPriority;
  }): MissionView | null;
  /** 编组指派 / 改指派（unitIds 为空 = 收回指派，退回 draft）。 */
  assignMission(missionId: string, unitIds: readonly string[]): MissionView | null;
  /** 接收决策：accept 接单、reject 拒单（= cancelled）。 */
  decideMission(missionId: string, decision: ConfirmDecision): MissionView | null;
  /** 叫停在办任务。 */
  cancelMission(missionId: string): MissionView | null;
  /**
   * 撤掉一条**从未开工**的编组任务（draft / pending）—— 从世界态里移除，不留终态墓碑。
   * @since v3.6（task_120）
   *
   * why 与 cancelMission 分开：cancel 是「叫停」（留终态历史，UI 的停止任务走这条），
   *   remove 是「撤掉」—— 还没确认、还没开工的任务什么都没发生，不必在世界态里留墓碑
   *   （外部 agent 用它清理自己造的悬空 / 探针任务）。
   * 返回 null = 没撤掉（任务不存在 / 已确认 / 在跑 / 终态 —— 判据见 machine.ts 的 canRemoveMission）。
   */
  removeMission(missionId: string): MissionView | null;
  /**
   * 确认撤回（@since mission_1797317009199_101）：confirmed → pending 的受控回退 ——
   *   收回「已确认、还没开工」的决定，任务回到待确认（可再次 confirm）。
   *
   * 相位合法性（@since task_1797796910300_1，判据单源 missionWithdrawDecision）：
   *   confirmed 一律可撤；running 且**零挂载**可撤 —— confirm 是 decide+start 合并迁移，
   *   start 被车道熔断拒后 decide 已生效，编组任务停在 running 且名下零挂载，旧口径
   *   「撤回只认 confirmed」让这单既派不出（零挂载没有可重派的对象）又撤不回，白占在制名额；
   *   其余相位回 illegal-transition。挂载守门：名下有未结算的挂载角色任务
   *   （running / queued / awaiting_approval 等非终态）时拒绝（withdraw-mount-not-settled）——
   *   决定可以收回，已开工的活儿不跟着回退。
   *
   * why 与 cancelMission / removeMission 分开：cancel 是叫停（→ cancelled 留墓碑，不可逆）、
   *   remove 是撤掉（从世界态消失），本动作是**可逆**回退 —— 任务不消失、不进终态、
   *   回到 pending 等下一次确认。迁移后的挂载守门在 manager 层做：相位机不知道 tasks。
   *
   * @returns 撤回后的 MissionView（pending 相位）；null = 没撤成（任务不存在 / 相位不对 /
   *   名下有未结算挂载 —— 拒绝原因已播 Notice 并上报结构化拒绝）。
   */
  withdrawMissionConfirmation(missionId: string): MissionView | null;
  /**
   * **收割收尾**（@since task_1797829722931_18）：pending 相位的编组任务在名下任务**全部
   * 收尾**、交付**已并回基线血统**时，跳过 awaiting_review 直接关单（pending → done）。
   *
   * 触发面：failed 回报通道（mission-report.ts 的收割档）—— 交付事实已并回基线时，
   *   归因不足的失败疑点不挡关单（交付事实强于疑点）。
   *
   * 门序（任一门拒 ⇒ 返 null + Notice + 结构化拒绝，**不写拒绝检查点**）：
   *   ① 任务存在（not-found）② 名下任务全部结算（withdraw-mount-not-settled —— 挂载
   *   未结清就别谈收割）③ 挡门检查点扫描（other-checkpoint-open —— 排除**触发任务自身**
   *   的失败检查点：那正是本次收割要收掉的疑点）④ manualReviewReason ⑤ 关单守门
   *   completionGuard（fail closed，pending 相位不会跑 completeMission 的守门 —— 在此自跑）
   *   ⑥ 交付血统探针（ harvesting 判据：verdict 非空 + violations 空 + onMaster 非空；
   *   判不了 ⇒ 不收割，走现行 cancel 语义）⑦ 相位闸 pending（illegal-transition）。
   *
   * 记账顺序（@since task_1797829722931_18）：**先检查点后 commit** —— 终态拒追加检查点
   *   （appendMissionCheckpoint 对终态拒写），倒过来检查点就写不上了；与血统重评自动关单
   *   同序（withdraw 先 commit 后检查点是因为它落 pending 非终态，不可照抄）。检查点
   *   前缀「收割收尾：」—— 不撞 findBlockingCheckpointRules 的任何行首标记。
   *
   * @param opts.trigger 留痕用触发时机（进收割检查点正文）；缺省 = 未注明。
   * @param opts.sourceTaskId 触发本次收割的角色任务 id —— 其失败检查点在挡门扫描中豁免。
   * @returns 关单后的 MissionView（done 相位）；null = 没收割成（拒绝原因已播 Notice 并上报）。
   */
  harvestMission(
    missionId: string,
    opts?: { readonly trigger?: string; readonly sourceTaskId?: string }
  ): MissionView | null;
  /**
   * running → done：任务回报完成。
   * 回报链路已落地（初版注释「没有命令能到达它」已成历史）：挂 mission_id 的角色任务
   * completed 后自动把编组任务推到 awaiting_review，父会话复核后经
   * stratix_mission_complete（→ mission.complete 命令 → runtime → 本入口）显式关单；
   * world 侧上报完成事件仍直调本入口。迁移规则写在 machine.ts 并有单测兜着。
   *
   * @since task_1797009318241_10 相位守门改为**只认 awaiting_review**：done 只认复核后的显式关闭，
   *   running 上直接 complete 是非法迁移（空收尾关单的闸门）。
   *
   * @since mission_1797133068050_9 **交付血统守门**：关单前先问守门 ——
   *   编组任务里**含代码改动的交付**若其 commit 不在 master 血统 ⇒ 拒绝关单
   *   （返回 null + 一条点名全部越线 commit 的 Notice + 结构化拒绝码 delivery-off-master）。
   *   `options.allowOffMaster = true` 是**显式逃生门**：强制关单，但留审计痕迹
   *   （检查点 + 通知写明「带 allow_off_master 关单」与越线清单）。
   */
  completeMission(
    missionId: string,
    options?: { readonly allowOffMaster?: boolean }
  ): MissionView | null;
  /**
   * running → awaiting_review：任务完成回报**只到待复核**（@since task_1797009318241_10）。
   * why：真机观测（2026-12-07）—— 角色任务 completed 的同一拍编组任务就 done，
   * 而父会话的复核 / 合并 / 发版验证都发生在 done 之后 ⇒ 板上 done 不等于已落地。
   * 关单只走 completeMission（显式）。
   */
  settleMission(missionId: string): MissionView | null;
  /**
   * **血统重评**（@since mission_1797347877314_48 · R3）—— 待复核态的编组任务若「唯一未过的检查点」
   * 是「交付不在 master 血统」，就在一个可观测时机（读路径惰性重评）**重新跑一遍血统探针**：
   *   探针说已并回 ⇒ 受控推进 awaiting_review → done（等价一次 stratix_mission_complete：
   *   同一条相位机、同一道需求门、同一道血统门）。
   *
   * why 需要它（实证 mission_1797332780639_117，2026-12-15，砌墨 R3）：交付任务 completed 那一刻
   *   编组任务落 awaiting_review 并记一条「交付不在 master 血统」的检查点；父会话随后合并 push
   *   进 master，但**没有任何时机自动重评** ⇒ 这条单永远停在待复核，只能人工 stratix_mission_complete。
   *
   * why 只认「唯一未过检查点是血统」：别的门没过（需求门 / 人工评审 / 角色任务失败）时自动关单
   *   就是绕过门禁 —— 那些情形本方法**一个字节都不改**（closed=false，相位原样不动）。
   *
   * @since mission_1797356576012_7 · R4 补两道门与审计：
   *   ① **结算门**：名下全部角色任务已结算（进终态）才谈得上自动关单 ——
   *      `settle` 迁移不看名下任务（第一个角色任务 completed 就落 awaiting_review），
   *      那时兄弟任务可能还在跑 ⇒ 自动关单会把在跑的活一起关掉；
   *   ② **审计**：自动关单那次的检查点写明「任务 id ↔ commit」（哪笔合并关掉了哪条编组，
   *      可审计、可查询）；判据表（哪道门挡、给哪个结局码）在 ./reevaluation（纯函数）。
   *
   * @param trigger 触发时机（如 'mission_status 读面'）—— 原样写进关单那次的检查点留痕。
   */
  reevaluateDeliveryLineage(
    missionId: string,
    options?: { readonly trigger?: string }
  ): MissionLineageReevaluationResult;
  /**
   * **收编转正**（@since task_1798573317412_3 · mission_1798494485314_30 实证）：task-failed 连坐的
   * cancelled 编组，交付经 review_override 收编（父会话复核假红后强开并回）且合并提交经复核探针
   * 判图可达 ⇒ 受控推进 cancelled → pending（revive）→ done（harvest-complete），检查点留痕
   * 「任务 id ↔ 合并提交 ↔ 复核人 ↔ 理由」。
   *
   * why 转正而不是留墓碑：账本说收编、板上永远墓碑 = 相位与账本打架（见 ./reevaluation 的收编转正段）。
   * why 复用既有边：不加相位词、不加相位机动作；取消审计链原样保留；done 仍不可逆。
   * why 经过 pending：终态拒追加检查点 —— 收编证据只有在非终态窗口才写得上（先复活 → 留痕 → 关单）。
   *
   * 门序与结局码：判据表在 ./reevaluation（纯函数），本方法只取事实、跑动作、留痕；任一门不过 ⇒
   * 相位原样不动（closed=false）。只认 task-failed 连坐的墓碑，且证据必须覆盖取消审计链点名的触发任务。
   *
   * @param trigger 触发时机（如 'mission_status 读面'）—— 原样写进转正那次的检查点留痕。
   */
  reevaluateCancelledAdoption(
    missionId: string,
    options?: { readonly trigger?: string }
  ): MissionLineageReevaluationResult;
  /**
   * 角色任务失败检查点（@since mission_1796617843257_126）：仅 running 编组任务可记账，
   * 追加含角色任务 id 与失败原因的检查点，编组任务保持 running。
   * 返回 null = 编组任务不存在或不在 running；拒绝通过 onRejection 上报并发出 warn Notice，不抛异常。
   */
  noteTaskFailure(missionId: string, taskId: string, reason: string): MissionView | null;
  /**
   * awaiting_review → running：返修回路（@since task_1797009318241_10）——
   * 同一条编组任务继续派返修任务时拉回在办，**不取消不重建**。
   * cancelled → pending：手动受控复活（S3a · C 方案），原检查点保留；done 仍拒绝。
   * `taskId` 有值时顺带记一条检查点（内容含新任务 id），供父会话复核时回看返修链。
   * `automatic=true` 走独立计数与上限；缺省手动返修不计数、不受自动上限限制。
   */
  reopenMission(
    missionId: string,
    taskId?: string,
    options?: { readonly automatic?: boolean }
  ): MissionView | null;
  /**
   * **通道病自动改道**（@since task_1797464840163_27）：角色任务 failed 且失败分类码是
   * `idle_timeout`（执行体判死零产出）时，编组任务**不整单 cancelled** ——
   * 落 `awaiting_review` 并记一次自动改道（`automaticReassignCount` +1）；达上限转人工
   * （`manualReviewReason='automatic-reassign-limit'`），**不是 cancelled**。
   *
   * @param taskId 触发改道的角色任务 id（写进检查点留痕）。
   * @returns 改道后的编组任务；编组不存在 / 已终态 / 已达限待人工（重复改道）⇒ null（静默，
   *   不发 Notice —— 与 reopenMission 的「高频路径不噪音」同一口径）。
   */
  settleMissionForChannelFailure(missionId: string, taskId: string): MissionView | null;
  /**
   * **运营死因改道**（@since mission_1797729295653_32）：角色任务 failed 且失败分类码 ∈
   * 运营死因名单（`spawn_failed` 车道拉起失败 / `output_budget_exceeded` 输出预算耗尽 /
   * `timeout` 墙钟截断 / **`rate_limited` 上游限流**（第四类，@since task_1797879747092_6））时，
   * 编组任务**不连坐 cancelled** ——
   * 落回 `pending`（待确认，可再次 `stratix_mission_confirm` 重派），保留 brief / units / labels。
   *
   * why 归在这一层：编组账的真相源只有本 manager（相位写入权唯一），
   *   而「还有没有别的在办挂载任务」这件事只有**任务账**知道（`state.tasks`）——
   *   判据在包函数（`missionDeferralDecision`，单一真相源），取数与写入在本层。
   *
   * why 第四类走同一个方法（不另起炉灶）：第四类是**同一种归因**（环境 / 上游容量，不是工作质量）
   *   ⇒ 相位写入路径、留痕纪律、通知口径全部同路复用；包内名单认不了它（包是本单红线），
   *   判据落在 src 侧的扩展名单（`./failed-delivery-disposition.ts` —— 名单只有一份）。
   *
   * @param taskId 触发改道的角色任务 id（写进检查点留痕；也是「其他挂载任务」的排除项）。
   * @param options.failureCode 失败分类码（`taskFailureCode(...)` 的结果）；不在运营死因名单
   *   （含 src 侧扩展名单）⇒ 判 `not-operational`、相位一个字不动。
   * @returns 改道回执：`deferred`（相位已回 pending）/ `kept-running`（还有在办兄弟任务，
   *   相位不动）/ `not-operational`（不是运营死因）/ `rejected`（编组不存在或不在 running）。
   */
  deferMission(
    missionId: string,
    taskId: string,
    options?: { readonly failureCode?: string | null }
  ): MissionDeferralResult;
  /**
   * **零交付失败的改道**（@since task_1797854573942_16）：角色任务 failed 且**这次失败没留下
   *   任何交付物**（零改动零快照）⇒ 编组任务**不连坐 `cancelled`** ⇒ 相位回 `pending`
   *   （待确认，可再次 `stratix_mission_confirm` 重派），保留 brief / units / labels。
   *
   * why 与 `deferMission`（运营死因改道）分两个方法：判据不同（分类码名单 vs 交付状态维），
   *   相位写入路径相同 —— 判据只有一份（`./failed-delivery-disposition.ts` 的
   *   `missionDispositionForFailedTask`），调用方判好后传进来，本层只写相位。
   *
   * @param taskId 触发改道的角色任务 id（留痕 + 「其他挂载任务」的排除项）。
   * @returns 改道回执：`deferred`（相位已回 pending）/ `kept-running`（还有在办兄弟任务，
   *   相位不动）/ `rejected`（编组不存在或不在 running）。
   */
  deferMissionForEmptyDelivery(
    missionId: string,
    taskId: string,
    options?: { readonly failureCode?: string | null }
  ): MissionDeferralResult;
  /**
   * **快照已成形失败的落待复核**（@since task_1797854573942_16）：角色任务 failed 且这次失败
   *   **留下了交付快照**（工作区分支长出过提交）⇒ 编组任务**不连坐 `cancelled`** ——
   *   落 `awaiting_review`（待复核），交付可经 `stratix_delivery_merge` 原生并回。
   *
   * why 落待复核而不是回 `pending`：有交付物就**不是**「这单没干活」—— 父会话要复核的是
   *   那份交付（并回 / 废弃），不是重派同一单（重派会把已交付的东西再做一遍）。
   *
   * @param taskId 触发落相位的角色任务 id（写进检查点留痕）。
   * @param options.failureCode 失败分类码（留痕用）；options.headCommit 交付快照的 head 提交
   *   （留痕指名哪一笔交付；缺省写「未知提交」）。
   * @returns 落相位后的编组任务；编组不存在 / 当前相位不接受 ⇒ null（静默，由调用方留痕）。
   */
  settleMissionForDeliveryReview(
    missionId: string,
    taskId: string,
    options?: { readonly failureCode?: string | null; readonly headCommit?: string | null }
  ): MissionView | null;
  /**
   * **一次原子拆解**（@since task_201_02）：把父任务拆成 2..6 个子任务，父子树一次落库。
   *
   * 单次 setState 内完成：找父 → 未知单位对账 → 包里 validateMissionDecomposition 校验
   * → createId 生成子任务真实 id 注入 materializeMissionDecomposition 物化 → 各相关副本
   * 容量检查 → 原子写 parent + 全量 children + 单位占用投影。
   * 任一失败（父不存在 / 终态 / 重复拆解 / 非法合同 / DAG / id 冲突 / 容量不足）返回原 state
   * —— 零半棵树、零部分单位占用，失败原因转成 Notice。
   *
   * specs 复用 `@stratix-rts/task-engine` 的 `MissionDecompositionSpec`；成功返回更新后的
   * parent（带 decomposition 审计记录）+ 全量 children，失败返回 null。
   *
   * @since task_1796772010500_5 子任务**没传** `units`（spec.unitIds 为 undefined）⇒ 继承父任务的单位
   * 再对账，因此落 `pending`（与 priority / instanceId 的「缺省取父任务」同一口径）；显式 `[]`
   * 仍是待指派草稿（`draft`）。父任务没有可继承的单位时子任务仍是 `draft`，并播报一条 info 通知。
   * 拆解后父任务名单上的单位仍挂在父任务名下（`unit.missionId` 指向父任务，不被子任务抢走）。
   */
  decomposeMission(
    parentId: string,
    specs: readonly MissionDecompositionSpec[]
  ): { readonly parent: MissionView; readonly children: readonly MissionView[] } | null;
  /**
   * **方案双轨派生**（@since task_1797187170991_66）：把**同一份方案需求**同时派给
   *   2–3 个**不同 agentKind** 的角色，各解各的（每条解法线 = 一条**轨道**）。
   *
   * 行为（单次 setState 内完成，零半棵树）：
   *   找父 → 校验轨道（条数 / 标签唯一 / 角色在册 / **agentKind 两两互异**）/ 校验共享 brief 四段
   *   → 生成子任务真实 id → 物化 N 条子任务（brief 的 requirements 头部加 `【双轨·<label>】`，
   *     constraints 尾部加「独立解题：禁止读取另一轨道的分支/工作区/结果」铁条）
   *   → 每副本容量检查 → 原子写父任务（带双轨检查点）+ 全量子任务 + 单位占用投影。
   *
   * 返回的是**判别联合**（不是 null）：失败时带结构化 issue 列表（形状照 decompose-rejected），
   *   供调用方（MCP 工具面）逐条报给调用方，而不是只留一条人话。
   */
  dualTrackMission(
    missionId: string,
    tracks: readonly DualTrackTrackSpec[],
    brief: MissionBrief
  ): DualTrackMissionOutcome;
  /**
   * 追加一条检查点（@since v3.38，task_077）—— 静默记账：**不发 Notice**（成功与失败都不发）。
   * why 静默：记账是高频后台动作，逐条通知会把通知队列冲垮、盖掉真正该让人看见的消息。
   * 代价：调用方拿不到"记上了没有"的即时回执 —— 读方看 mission.checkpoints 即可。
   * 返回 null = 没记上（任务不存在 / 已终态 / note 为空）。
   */
  checkpointMission(missionId: string, note: string): MissionView | null;
  /**
   * **标题回写**（@since v3.11，task_155）—— 把占位标题「生成中…」换成 Agent 生成的标题。
   *
   * 用途：任务发起时标题是占位（用户不再提供标题），
   *   Agent 第一轮工作回报生成标题后经 app 层 task-service 的回报通道回写到这里。
   * why 走**程序化调用**而不是新增一条 HudCommand：写回发生在**跑任务的那个进程**里
   *   （渲染进程 / service 进程），那里本来就持有 mission 写入面 —— 直接调它最省事，
   *   也不会让「谁有权改标题」这件事多出一条总线通道（总线铁律：真相唯一）。
   * **静默**（不发 Notice，与 checkpoint 同一纪律）：标题变了状态里就看得见，
   *   再弹一条通知只会盖掉真正该让人看见的消息。
  * 返回 null = 没改（任务不存在 / 已终态 / 标题为空 / **标题已经不是占位**）。
  */
 applyGeneratedTitle(missionId: string, title: string): MissionView | null;
  /**
   * **建一条有序任务管线**（@since task_1798220727984_47）：mission_ids 依序成段（全 pending 起步）。
   * 校验 fail-closed（空表 / 超长 / missionId 不在册任一命中 ⇒ 整体拒绝，零部分建档）；
   * 段激活不走这里 —— 建档只是排计划，第一段等第一次推进（终态扫描或显式 advance）才激活。
   *
   * @returns 建好的管线；null = 被拒（拒绝码 pipeline-rejected，结构化 issue 随 Notice 给到人）。
   */
  createPipeline(input: MissionPipelineCreateInput): MissionPipelineCreateOutcome;
  /** 管线只读投影（全量，按建序 —— 有界集合，不分页）。 */
  listPipelines(): readonly MissionPipeline[];
  /** 单条管线读（不存在 = null）。 */
  getPipeline(pipelineId: string): MissionPipeline | null;
  /**
   * **推进一条管线**（幂等可重入）：跑归约 → 段收尾 / 激活下一段（decideMission accept 正常
   *   confirm 路径，WIP 闸自然生效）→ 写回管线集合。
   *
   * @param pipelineId 目标管线；mission_not_found 形状的拒绝（pipeline_not_found）走 Notice。
   * @param options.runActivation 激活动作的执行点（**缺省 = this.decideMission**）——
   *   依赖门 / WIP 闸 / 超预算停显确认都在那条路上，管线永不绕闸；测试可注入替身只验归约。
   * @returns 推进后的管线（stalled 幂等重入返回原样）；null = 管线不存在。
   */
  advancePipeline(
    pipelineId: string,
    options?: {
      readonly runActivation?: (missionId: string) => MissionView | null;
      /** 推进留痕写在哪条编组任务的检查点上（缺省 = 本轮激活的那一段；无激活不写）。 */
    }
  ): MissionPipeline | null;
  /**
   * **管线快照读写口**（持久化用，@since task_1798220727984_47）——
   * 管线集合不在 WorldState 里（广播面零变化），落盘件经这两个口读写它：
   *   - `exportPipelines()`：落盘前取全量（纯读）；
   *   - `importPipelines(list, now)`：恢复时整份替换（沿用档案里的 updatedAt；
   *     管线 id 冲突的档案段整条丢弃 —— 宽容解析纪律，单条脏数据不拖垮整档）。
   */
  exportPipelines(): readonly MissionPipeline[];
  importPipelines(pipelines: readonly MissionPipeline[]): number;
}

/**
 * 指派名单对账：去重、丢弃未知单位、截断到 MAX_SELECTION_SIZE。
 * why 对账：HUD 的选择集可能带着已经消失的单位（快照与输入天然有时间差），
 * 悬空 id 留在任务上会让面板显示"未知单位"，编组=选择集的等价关系也就断了。
 */
export function reconcileAssignedUnits(
  unitIds: readonly string[],
  knownUnitIds: readonly string[]
): string[] {
  const known = new Set(knownUnitIds);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of unitIds) {
    if (id.length === 0 || seen.has(id) || !known.has(id)) continue;
    if (out.length >= MAX_SELECTION_SIZE) break;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * 把任务的占用关系同步到 units[].missionId（契约字段：单位当前承担的任务，空闲为 null）。
 * why 必须同步：MissionView 与 UnitView 是同一件事的两面，只写 missions 会让"已指派"的任务
 * 在单位侧看不见（agent-panel 会渲染成无任务），WorldState 内部自相矛盾。
 * 释放条件有两个：**任务进终态**，或**单位已不在名单里**（改指派 / 收回指派）。
 * 无变化时返回原数组引用，让 store 的"引用未变即不广播"这条优化对 units 也成立。
 *
 * 已知取舍：同一单位被两个在办任务指派时按"最后指派生效"（UnitView.missionId 是单值）。
 * 要表达"一个单位并行承担多个任务"得等 MissionView 增加占用关系字段，那是后续任务的事，不在这里造。
 */
export function syncUnitMissions(units: readonly UnitView[], mission: MissionView): UnitView[] {
  const releasing = isTerminalPhase(mission.phase);
  let changed = false;
  const next = units.map((unit) => {
    const mine = unit.missionId === mission.id;
    if (releasing) {
      if (!mine) return unit;
      changed = true;
      return { ...unit, missionId: null };
    }
    // 已被本任务占用但已不在名单里 = 被改指派/收回指派 → 释放
    if (mine && !mission.unitIds.includes(unit.id)) {
      changed = true;
      return { ...unit, missionId: null };
    }
    if (mine || !mission.unitIds.includes(unit.id)) return unit;
    changed = true;
    return { ...unit, missionId: mission.id };
  });
  return changed ? next : (units as UnitView[]);
}

/**
 * 收割联动的原单提取（@since task_1797829722931_18）：从编组任务的 brief 里找
 *   `派生自 mission_<ts>_<n>` 的关联单 id，取**第一个 ≠ 自身**的（只联动一条）。
 * why 只认派生句式：联动的前提是「这单是从原单返修来的」—— 派生句式是返修链的
 *   留痕出处；brief 其它字段提到 mission id 不构成派生关系，不联动。
 * 没写派生句式 / 没找到 ≠ 自身的 id ⇒ null（不联动）。
 */
export function pickLinkedOriginMissionId(
  brief: MissionBrief | undefined,
  selfMissionId: string
): string | null {
  const text = [
    brief?.requirements,
    brief?.acceptance,
    brief?.deliverables,
    brief?.constraints,
  ]
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
    .join('\n');
  if (text.length === 0) return null;
  const matches = text.match(/mission_\d+_\d+/g) ?? [];
  for (const candidate of matches) {
    if (candidate !== selfMissionId) return candidate;
  }
  return null;
}

class Manager implements MissionManager {
  readonly store: CoreStore;

  private readonly now: () => number;
  private readonly createId: (prefix: string) => string;
  private readonly maxMissions: number;
  private readonly onRejection?: CommandRejectionPort;
  private readonly completionGuard?: MissionCompletionGuard;
  private readonly deliveryLineageGuard?: MissionDeliveryLineageGuard;
  /** 收割回执读口（构造参数优先，缺省问 ./merge-receipts.ts 的登记处；都没有 = 回执证据源缺席）。 */
  private readonly deliveryMergeReceiptReader?: MissionDeliveryMergeReceiptReader;
  private readonly settlementLedger?: MissionSettlementLedgerPort;
  private readonly wipLimitReader?: MissionWipLimitReader | null;
  /** 管线容量上限读口（构造参数优先，缺省问 ./mission-pipeline.ts 的登记处；都没有 = 休眠）。 */
  private readonly pipelineWipLimitReader: MissionWipLimitReader | null;
  private readonly maxAutomaticReassignments: number;
  private readonly lineageReevaluationCooldownMs: number;
  /**
   * 血统重评的节流表（missionId → 上次重评时刻）。
   *
   * why 有界：条目随编组任务数增长，而名册本身有上限（MAX_MISSIONS）——
   *   但历史 id 会一直留在表里 ⇒ 超过阈值按插入序淘汰最旧的（与台账同一纪律：内存有界）。
   */
  private readonly lineageReevaluationAt = new Map<string, number>();
  /**
   * 收割联动链上的在途原单 id（防派生环递归：互为「派生自」的 brief 会让联动互相触发）。
   * why 有界：进出成对（try/finally），峰值 = 最深派生链长度。
   */
  private readonly harvestLinkChain = new Set<string>();
  /**
   * **管线注册表**（实例内集合，@since task_1798220727984_47）—— 有界（MAX_PIPELINES，
   *   超出拒建不淘汰），跨重启经 export/import 口与世界态快照可选段对账。
   * why 不进 WorldState：广播面零变化（本单红线）；读取方只有管线三件工具与落盘件，
   *   都经本实例窄口拿。集合不可变纪律：每次变更整份换新数组（引用比较的依据）。
   */
  private pipelines: readonly MissionPipeline[] = [];
  private seq = 0;

  constructor(options: MissionManagerOptions = {}) {
    this.store = options.store ?? worldStore;
    this.now = options.now ?? ((): number => Date.now());
    this.createId = options.createId ?? ((prefix: string): string => `${prefix}_${this.now()}_${++this.seq}`);
    this.maxMissions = options.maxMissions ?? MAX_MISSIONS;
    this.onRejection = options.onRejection;
    this.completionGuard = options.completionGuard;
    this.deliveryLineageGuard = options.deliveryLineageGuard;
    this.deliveryMergeReceiptReader = options.deliveryMergeReceiptReader;
    this.settlementLedger = options.settlementLedger;
    this.wipLimitReader = options.wipLimitReader !== undefined
      ? options.wipLimitReader
      : getMissionWipLimitReader();
    this.pipelineWipLimitReader = options.pipelineWipLimitReader !== undefined
      ? options.pipelineWipLimitReader
      : getPipelineWipLimitReader();
    this.maxAutomaticReassignments = options.maxAutomaticReassignments
      ?? DEFAULT_MISSION_AUTOMATIC_REASSIGN_LIMIT;
    this.lineageReevaluationCooldownMs = Math.max(
      0,
      options.lineageReevaluationCooldownMs ?? DEFAULT_LINEAGE_REEVALUATION_COOLDOWN_MS
    );
  }

  createMission(input: {
    readonly title: string;
    readonly unitIds: readonly string[];
    readonly brief?: MissionBrief;
    readonly dependsOn?: readonly string[];
    readonly priority?: MissionPriority;
  }): MissionView | null {
    const title = input.title.trim();
    if (title.length === 0) {
      this.reportRejection('mission.create', 'empty-title', null);
      this.notify('warn', rejectionText('empty-title', this.maxMissions));
      return null;
    }

    const outcome: { mission?: MissionView; code?: MissionRejectionCode; droppedUnits?: number } = {};
    this.store.setState((state) => {
      // 副本口径（@since v3.3，task_204 / M2-07）：上限是**每副本**的 —— 裁剪只吃当前副本的任务
      //   （design §1.4 B4a：副本配额不互相挤）；别的副本的任务不占本副本的位子，
      //   也不被本副本的裁剪顺手丢掉（missions 是纯内存态，丢了不可恢复）。
      const scope = scopeOf(state.activeInstanceId);
      const scoped = filterInstanceScope(state.missions, scope);
      // 先腾位子：新任务要占 1 格，所以裁到 max-1，且**只丢终态历史**；
      // 全是在办任务时腾不出位置 → 拒绝新建并回 Notice，绝不静默挤掉谁（见 dropSettledMissions）。
      const kept = dropSettledMissions(scoped, this.maxMissions - 1);
      if (kept.length >= this.maxMissions) {
        outcome.code = 'limit-exceeded';
        return state;
      }
      const assigned = reconcileAssignedUnits(input.unitIds, state.units.map((unit) => unit.id));
      const mission = createMissionView({
        id: this.createId('mission'),
        title,
        unitIds: assigned,
        createdAt: this.now(),
        // @since v3.38（task_077）：结构化正文与依赖链原样透传（归一在 machine.ts 里做）。
        brief: input.brief,
        dependsOn: input.dependsOn,
        priority: input.priority,
        // 盖上副本归属（@since v3.3，task_204）：新建的实体必须说清自己属于谁 ——
        //   与加载侧同口径（instance-loader 读出来时也盖），否则它落进「默认沙盒」名下。
        instanceId: scope,
      });
      outcome.mission = mission;
      outcome.droppedUnits = countUnique(input.unitIds) - assigned.length;
      const missions = [...mergeScopedTrim(state.missions, scoped, kept), mission];
      return { ...state, missions, units: syncUnitMissions(state.units, mission) };
    });

    const mission = outcome.mission;
    if (!mission) {
      this.reportRejection('mission.create', outcome.code ?? 'limit-exceeded', null);
      this.notify('warn', rejectionText(outcome.code ?? 'limit-exceeded', this.maxMissions));
      return null;
    }
    this.notify(
      'info',
      mission.unitIds.length > 0
        ? `已发起任务「${mission.title}」，指派给 ${mission.unitIds.length} 个单位，待确认`
        : `已新建任务「${mission.title}」，待指派`,
    );
    this.reportDroppedUnits(outcome.droppedUnits ?? 0);
    return mission;
  }

  assignMission(missionId: string, unitIds: readonly string[]): MissionView | null {
    return this.finish(
      this.commit(missionId, [{ type: 'assign', unitIds }]),
      undefined,
      'mission.assign',
      missionId
    );
  }

  decideMission(missionId: string, decision: ConfirmDecision): MissionView | null {
    const current = this.store.getState().missions.find((item) => item.id === missionId);
    // 在制容量守卫（@since task_1798217040044_35）：只守 accept 且读口在位时。
    // why 只在「目标相位会进计数相位」时挡：confirmed → running 的显式二次放行不重复计
    // （名额第一次 confirm 就占了），pending → confirmed 才是真的挤进一个名额。
    // 满载拒绝 = 零部分推进（相位纹丝不动、零 commit），重确认也不重复计自己。
    if (decision === 'accept' && current) {
      const reader = this.wipLimitReader;
      const resolved = reader ? reader(scopeOf(current.instanceId)) : null;
      const limit = typeof resolved === 'number' && Number.isFinite(resolved) && resolved >= 0
        ? resolved
        : null;
      if (limit !== null) {
        const outcome = missionWipCapacityDecision({
          mission: current,
          missions: this.store.getState().missions,
          tasks: this.store.getState().tasks ?? [],
          instanceId: current.instanceId,
          limit,
        });
        if (!outcome.ok) {
          this.reportRejection('mission.confirm', outcome.code, missionId);
          this.notify(
            'warn',
            `任务「${current.title}」确认未过在制容量门：当前在制 ${outcome.count}/${outcome.limit}` +
              `（占用者：${outcome.occupants.join('、') || '无'}）` +
              `，请先收尾或叫停一条在办任务再确认`,
          );
          return null;
        }
      }
    }
    const budget = current?.tokenBudget;
    const overBudget = budget !== undefined && budget.estimatedTotalTokens > budget.thresholdTokens;
    // 接单即开工的既有合并保持不变；超阈值时同一串原子动作停在显式确认相位，
    // 下一次 confirm 从该相位显式放行。依赖守门仍认动作串里的 decide，不会被绕过。
    const actions: MissionAction[] = decision !== 'accept'
      ? [{ type: 'decide', decision }]
      : current?.phase === 'confirmed' && overBudget
        ? [{ type: 'start' }]
        : overBudget
          ? [{ type: 'decide', decision }]
          : [{ type: 'decide', decision }, { type: 'start' }];
    return this.finish(this.commit(missionId, actions), decision, 'mission.confirm', missionId);
  }

  cancelMission(missionId: string): MissionView | null {
    return this.finish(
      this.commit(missionId, [{ type: 'cancel' }]),
      undefined,
      'mission.cancel',
      missionId
    );
  }

  /**
   * 确认撤回（@since mission_1797317009199_101）：confirmed → pending。
   *
   * 守门顺序：不存在 / 相位不对 → 名下挂载（新码 withdraw-mount-not-settled）→ 放行。
   * 挂载判据单源 findUnsettledMissionTasks（isTerminalTaskStatus，与受控释放口同口径）——
   * 不另抄一份「什么算没结清」。
   *
   * why 挂载守门在 manager 不在相位机：相位机不知道 tasks，只管相位合法性；
   * 单一裁决点不变 —— manager 也不另写一套相位规则，放行后只发一条 withdraw-confirm 动作。
   */
  withdrawMissionConfirmation(missionId: string): MissionView | null {
    const current = this.store.getState().missions.find((item) => item.id === missionId);
    if (!current) {
      // 与 removeMission 同一纪律：不存在的不打扰（调用方自己查），在办的把话说清。
      this.reportRejection('mission.withdraw-confirm', 'not-found', missionId);
      return null;
    }
    const tasks = this.store.getState().tasks ?? [];
    const unsettled = findUnsettledMissionTasks(tasks, missionId);
    // 三道闸同闸判定，哪道先拦拒绝码就说是哪道（判据单源 missionWithdrawDecision 喂挂载计数）：
    //   ① 不存在 → not-found；② 挂载未结清 → withdraw-mount-not-settled（已开工的活儿不跟着回退，
    //   confirmed / running 一视同仁）；③ 相位不对（零挂载仍被判据拒）→ illegal-transition。
    if (unsettled.length > 0) {
      // 拒绝并报清单：决定可以收回，但名下还有活儿没收尾 —— 一条通知列全，不留半句。
      const summary = unsettled
        .map((id) => {
          const task = tasks.find((item) => item.id === id);
          return task ? `${task.id}（${task.status}）` : id;
        })
        .join('、');
      this.notify(
        'warn',
        `任务「${current.title}」不能撤回确认：名下还有 ${unsettled.length} 条未结算的挂载任务（${summary}）—— 先收尾或叫停它们再撤`
      );
      this.reportRejection('mission.withdraw-confirm', 'withdraw-mount-not-settled', missionId);
      return null;
    }
    // 相位闸（走到这里挂载必为零）：判据一份出处（引擎 missionWithdrawDecision）——
    // confirmed 放行、零挂载 running 放行、其余相位挡门；manager 不另写一套相位规则。
    // 显式喂事实（缺省按未结算 fail-closed）：放行 running 回退必须有意核过账。
    if (missionWithdrawDecision({ phase: current.phase, mountedTaskCount: unsettled.length }) !== 'yes') {
      this.notify('warn', `任务「${current.title}」不在已确认相位（当前 ${current.phase}），没有可撤回的确认`);
      this.reportRejection('mission.withdraw-confirm', 'illegal-transition', missionId);
      return null;
    }
    // 落点单源（@since task_1798373071742_3 · mission_1798359647229_41）：引擎的
    //   missionWithdrawLanding 一处说了算「放行后落到哪」——
    //     · confirmed / running 起点 ⇒ `pending`（撤回确认，可逆，可再次 confirm）；
    //     · pending 起点 ⇒ `cancelled`（撤单留墓碑，终态不可逆）。
    //   manager 不另写一份落点规则（判据单源纪律：相位规则只在相位机一处）。
    const landing = missionWithdrawLanding({
      phase: current.phase,
      mountedTaskCount: unsettled.length,
    });
    if (!landing) {
      // 理论上到不了（落点由判据派生）：判据 yes ⇒ 落点非空。真到了 = 判据与落点脱节 ⇒ 宁拒不放。
      this.notify('warn', `任务「${current.title}」的撤回落点判不出来（当前 ${current.phase}），没有可撤回的确认`);
      this.reportRejection('mission.withdraw-confirm', 'illegal-transition', missionId);
      return null;
    }
    // 留痕**先于**相位迁移（与收割收尾同序，@since task_1798373071742_3）：
    //   pending 起点落 `cancelled` 是**终态**迁移，而 appendMissionCheckpoint 对终态拒写
    //   ⇒ 留痕写在迁移之后就一点痕迹都不留 ⇒ 账上最后一条检查点还停在「→ pending」，
    //   相位却读出 `cancelled`（终态）—— **相位与账本打架**。
    //   真机实证 mission_1798359647229_41：检查点链停在 1798366343297 / …98（两条
    //   「→ pending」口径），相位却是 cancelled，且**没有任何一条记录**说它是怎么变过去的。
    //   倒序留痕（先记后迁移）是这条账唯一的出路 —— 留痕写不上就不迁移（账要带得上痕迹才算收）。
    //   正文按**实际落点**分流（不写死）：confirmed / running ⇒ 撤回确认（回 pending 可再次确认）；
    //   pending ⇒ 撤单（建单后未派工，撤回确认即撤单留墓碑）—— 两义不再共用一句假话。
    const note = landing === 'cancelled'
      ? '撤单（pending → cancelled：建单后未派工，撤回确认即撤单留墓碑）'
      : `已撤回确认（${current.phase} → pending，可再次确认）`;
    const checkpointed = this.checkpointMission(missionId, note);
    if (!checkpointed) {
      // 检查点没记上 ⇒ 不迁移（账要带得上痕迹才算收）：相位纹丝不动，调用方看到的是拒绝。
      this.notify('warn', `任务「${current.title}」不能撤回确认：检查点未能写入`);
      this.reportRejection('mission.withdraw-confirm', 'illegal-transition', missionId);
      return null;
    }
    return this.finish(
      // 把刚核过的挂载账喂进相位机（判据单源 missionWithdrawDecision）：零挂载 running 放行
      // 靠这条事实 —— commit 时不喂，相位机按 fail-closed 拒（缺事实 = 账未结清）。
      this.commit(missionId, [{ type: 'withdraw-confirm', mountedTaskCount: unsettled.length }]),
      undefined,
      'mission.withdraw-confirm',
      missionId
    );
  }

  /**
   * 收割收尾（@since task_1797829722931_18）：pending 关单的受控入口。
   *
   * why 是**收割**而不是 cancel：任务账上名下任务已全部收尾、血统探针已判到交付并回
   *   基线 —— 「交付已落地」这个事实比「失败回报归因不足」这个疑点更强，按 cancel
   *   留墓碑会把已交付的活儿记成「没成」，账就记歪了。判不了（探针缺位 / 越线 /
   *   名下没并回事实）就**不收**，调用方走现行 cancel —— 宁不收不空收（fail-closed）。
   *
   * 门序对齐血统重评（evaluateLineageReevaluation）： unsettled → 挡门检查点 →
   *   manualReviewReason → completionGuard → 探针，相位置换为 pending。
   */
  harvestMission(
    missionId: string,
    opts?: { readonly trigger?: string; readonly sourceTaskId?: string }
  ): MissionView | null {
    const current = this.store.getState().missions.find((item) => item.id === missionId);
    if (!current) {
      // 与 withdrawMissionConfirmation 同一纪律：不存在的不打扰（调用方自己查），说清码即可。
      this.reportRejection('mission.harvest', 'not-found', missionId);
      return null;
    }
    const tasks = this.store.getState().tasks ?? [];
    const unsettled = findUnsettledMissionTasks(tasks, missionId);
    // ② 结算门：名下还有没收尾的任务 ⇒ 没到收割的时候（与 withdraw 的账同一份）。
    if (unsettled.length > 0) {
      const summary = unsettled
        .map((id) => {
          const task = tasks.find((item) => item.id === id);
          return task ? `${task.id}（${task.status}）` : id;
        })
        .join('、');
      this.notify(
        'warn',
        `任务「${current.title}」不能收割收尾：名下还有 ${unsettled.length} 条未结算的挂载任务（${summary}）—— 先收尾或叫停它们再收割`
      );
      this.reportRejection('mission.harvest', 'withdraw-mount-not-settled', missionId);
      return null;
    }
    // ③ 挡门检查点扫描：唯一豁免 = **触发任务自身**的失败检查点 —— 那正是本次收割要收掉的
    //   疑点（文案精确对齐 noteMissionTaskFailure：`角色任务 ${taskId.trim()} 失败：…`）。
    //   豁免是「跳过该条继续扫」不是「整体放行」：findBlockingCheckpointNote 命中即停，
    //   直接喂全量检查点会漏掉豁免条之后的第二道门 ⇒ 逐条扫，豁免条 continue，其余照判。
    //   其余挡门标记（需求门 / 基础设施 / 零改动 / 人工评审）照旧挡 —— 收割不绕任何门。
    const trigger = opts?.sourceTaskId?.trim() ?? '';
    const triggerFailurePrefix = `角色任务 ${trigger} 失败：`;
    const blocker =
      (current.checkpoints ?? [])
        .map((checkpoint) => checkpoint.note.trim())
        .filter((note) => note.length > 0)
        .filter((note) => !(trigger.length > 0 && note.startsWith(triggerFailurePrefix)))
        .map((note) => findBlockingCheckpointNote([{ at: 0, note }]))
        .find((hit) => hit !== null) ?? null;
    if (blocker) {
      this.notify('warn', `任务「${current.title}」不能收割收尾：${blocker.label}（检查点：${blocker.note}）`);
      this.reportRejection('mission.harvest', 'other-checkpoint-open', missionId);
      return null;
    }
    // ④ 人工评审待办：收割绕不过人（与重评同一立场）。
    if (current.manualReviewReason) {
      this.notify('warn', `任务「${current.title}」不能收割收尾：人工评审待办（${current.manualReviewReason}）`);
      this.reportRejection('mission.harvest', 'other-checkpoint-open', missionId);
      return null;
    }
    // ⑤ 关单守门（fail closed）：pending 关单不会经过 completeMission 的守门（那只问
    //   awaiting_review），收割在此自跑同一道 —— 判不出就是没过，不空关。
    if (this.completionGuard) {
      let guard: MissionCompletionGuardResult;
      try {
        guard = this.completionGuard(current);
      } catch (error) {
        guard = {
          ok: false,
          code: 'requirement-gate-not-passed',
          detail: `守门判定出错：${error instanceof Error ? error.message : String(error)}`,
        };
      }
      if (!guard.ok) {
        this.notify('warn', `任务「${current.title}」不能收割收尾：${guard.detail}`);
        this.reportRejection('mission.harvest', 'requirement-gate-not-passed', missionId);
        return null;
      }
    }
    // ⑥ 交付血统判据：verdict 非空 && violations 空 && onMaster 非空 —— 「已并回基线血统」
    //   要**有交付事实**（onMaster 为空的 ok verdict 不是收割证据）；判不了（verdict null /
    //   guard 抛错已折成 null）一律不收，调用方走现行 cancel。
    const verdict = this.evaluateDeliveryLineage(current);
    if (!verdict || verdict.violations.length > 0 || verdict.onMaster.length === 0) {
      this.notify(
        'warn',
        `任务「${current.title}」不能收割收尾：交付未判到已并回基线血统（无并回事实）—— 走现行收尾语义`
      );
      this.reportRejection('mission.harvest', 'other-checkpoint-open', missionId);
      return null;
    }
    // ⑦ 相位闸（判据单源 missionHarvestDecision，显式喂并回计数）：放在检查点**之前** ——
    //   错相位上写了收割检查点、commit 又拒，检查点就成了孤账；gateway 层另有 pending 门
    //   （非 pending 连探针都不进），这里只是最后一道（commit 里的相位机仍是权威兜底）。
    if (missionHarvestDecision({ phase: current.phase, mergedDeliveryCount: verdict.onMaster.length }) !== 'yes') {
      this.notify('warn', `任务「${current.title}」不在待确认相位（当前 ${current.phase}），不能收割收尾`);
      this.reportRejection('mission.harvest', 'illegal-transition', missionId);
      return null;
    }
    // ⑧ 联动原单收尾（@since task_1797829722931_18；R5 前置重排 task_1797837997190_30）：
    //   门序（①—⑦）已全过、收割已然成立 —— 联动执行在**本单终态迁移之前**：此刻本单还是
    //   pending 非终态、原单也是非终态（pending / awaiting_review），『收割联动：…』检查点
    //   写得上（appendMissionCheckpoint 对终态拒写 —— 旧序在本单落 done **之后**才执行联动
    //   并写痕，痕永远落不上，即 R4 的「联动检查点写不上」根因）。联动被原单门序拒了不回滚
    //   本单：结果照旧记痕（「未能…本单不受影响」）。
    this.harvestLinkChain.add(missionId);
    let linkedNote: string | null = null;
    try {
      linkedNote = this.linkOriginMissionOnHarvest(missionId, current.brief);
    } finally {
      this.harvestLinkChain.delete(missionId);
    }
    if (linkedNote) {
      this.checkpointMission(missionId, linkedNote);
    }
    // 记账顺序：**先检查点后 commit** —— 终态拒追加检查点（appendMissionCheckpoint 对终态
    //   拒写），倒过来检查点就写不上了；与血统重评自动关单同序。正文带 trigger + sourceTaskId
    //   + 交付 commit 点名（「哪笔合并关掉了哪条编组」，R4 同款可审计口径）。
    const merged = describeMergedLineageCommits(verdict.onMaster as readonly MissionLineageOnMaster[]);
    const triggerNote = opts?.trigger ? `（触发时机：${opts.trigger}）` : '';
    const sourceNote = opts?.sourceTaskId ? `（触发任务：${opts.sourceTaskId}）` : '';
    const checkpointed = this.checkpointMission(
      missionId,
      `收割收尾：${triggerNote}${sourceNote}名下任务已全部结算，交付已并回基线血统` +
        (merged.length > 0 ? `（${merged}）` : '') +
        '，跳过复核直接关单（pending → done）'
    );
    // 检查点没记上（终态竞态等）：不收割（账要带得上痕迹才算收）—— 调用方走现行 cancel。
    if (!checkpointed) {
      this.notify('warn', `任务「${current.title}」不能收割收尾：检查点未能写入`);
      this.reportRejection('mission.harvest', 'illegal-transition', missionId);
      return null;
    }
    // 相位闸已过（⑦），commit 里的相位机再兜一道（判据单源 missionHarvestDecision ——
    //   拒了走 finish 的非法迁移拒绝路径，留痕口径与其它命令同一份）。
    // 终态迁移落地（commit 终态记账免费吃到：移册尾 / 解锁下游 / 收尾台账上报）。
    return this.finish(
      this.commit(missionId, [{ type: 'harvest-complete', mergedDeliveryCount: verdict.onMaster.length }]),
      undefined,
      'mission.harvest',
      missionId
    );
  }

  /**
   * 联动原单收尾（@since task_1797829722931_18；R5 抽出并前置 task_1797837997190_30）——
   * 只联动一条（brief 提到的第一个 ≠ 自身的 mission id）：
   *   原单 pending ⇒ 递归收割（trigger = 收割联动，同一套门序兜底）；
   *   原单 awaiting_review ⇒ 既有 completeMission（正常复核路径）；
   *   其余相位不动（人 / 上层各自的收口管辖）。联动失败不回滚本单。
   *
   * why 返回留痕文案而不就地写：调用方（harvestMission）此刻仍在自身非终态窗口内，
   *   由它把『收割联动：…』写在本单上；本助手只管联动执行与结果文案。
   * why 派生环护栏：R5 把联动前置后，递归收割发生在本单终态**之前** —— 互为「派生自」的
   *   brief 会让联动互相触发无限递归（R4 旧序靠终态天然止递归，前置后得自己拦）。
   *   harvestMission 调用前把自身压入在途链 harvestLinkChain（finally 释放）；链上任一 id
   *   都不再被联动 —— 环在第一步即断（无重复收割），链深 ≤ 名册上限，内存峰值 = 链长。
   */
  private linkOriginMissionOnHarvest(
    missionId: string,
    brief: MissionBrief | undefined
  ): string | null {
    const originId = pickLinkedOriginMissionId(brief, missionId);
    if (!originId) return null;
    if (this.harvestLinkChain.has(originId)) return null; // 链上在途（含派生环）：不再联动
    const origin = this.store.getState().missions.find((item) => item.id === originId);
    if (origin?.phase === 'pending') {
      const linked = this.harvestMission(originId, { trigger: '收割联动（交付已并回基线血统）' });
      return linked
        ? `收割联动：原单 ${originId} 已同步收割关单（pending → done）`
        : `收割联动：原单 ${originId} 未能收割关单（按其门序拒绝原因处理），本单不受影响`;
    }
    if (origin?.phase === 'awaiting_review') {
      const closed = this.completeMission(originId);
      return closed
        ? `收割联动：原单 ${originId} 已同步显式关单（awaiting_review → done）`
        : `收割联动：原单 ${originId} 未能关单（按其门序拒绝原因处理），本单不受影响`;
    }
    return null; // 其余相位：人 / 上层各自的收口管辖，不联动不留痕
  }

  /**
   * 撤掉一条从未开工的编组任务（@since v3.6，task_120）—— **不走 commit(actions)**：
   * 撤掉不是相位迁移（不进 'cancelled'，而是从状态里消失），硬塞成一种 MissionAction
   * 会把「叫停」与「撤掉」两个动作搅成一锅（判据也各说各的）。
   *
   * 单独一条写入路径：找任务 → 交给 machine.ts 的 canRemoveMission 裁决（只有 draft / pending 可撤）
   * → 移除 + 释放单位占用。
   *
   * 单位占用必须一起释放：被撤掉的任务不再占用任何单位（units[].missionId 归零）——
   * 只删 missions 不动 units，WorldState 内部就自相矛盾了（agent-panel 会显示"有任务"）。
   */
  removeMission(missionId: string): MissionView | null {
    const outcome: { mission?: MissionView } = {};
    this.store.setState((state) => {
      const index = state.missions.findIndex((mission) => mission.id === missionId);
      if (index < 0) return state; // 任务不存在：静默（不打扰）
      const mission = state.missions[index];
      if (!canRemoveMission(mission)) return state; // 已开工 / 终态：静默拒绝
      const missions = state.missions.slice();
      missions.splice(index, 1);
      outcome.mission = mission;
      const units = state.units.map((unit) =>
        unit.missionId === missionId ? { ...unit, missionId: null } : unit
      );
      return { ...state, missions, units };
    });

    const mission = outcome.mission;
    if (!mission) {
      // 没撤掉：不存在的任务不打扰（调用方自己查），已开工 / 终态的说清楚为什么。
      const current = this.store.getState().missions.find((item) => item.id === missionId);
      this.reportRejection('mission.remove', current ? 'illegal-transition' : 'not-found', missionId);
      if (current) {
        this.notify('warn', `任务「${current.title}」已开工或已收尾，不能撤掉`);
      }
      return null;
    }
    this.notify('info', `已撤掉任务「${mission.title}」（从未开工，不留记录）`);
    return mission;
  }

  completeMission(
    missionId: string,
    options?: { readonly allowOffMaster?: boolean }
  ): MissionView | null {
    // 关单守门端口（mission_1796617749310_16 R1）：在相位守门之前先问，且只问**待复核**的任务 ——
    // 其余相位照旧走原来的非法迁移路径（说「这一步不可执行」比说「门没过」贴切）。
    // @since task_1797009318241_10 相位口径改成 awaiting_review：complete 只从待复核出发，
    //   所以守门也只在待复核时问（否则这道门在新链路上永远不会被问到 —— 门就形同虚设）。
    // 守门自己抛异常按「没放行」处理（fail closed）：本文件的铁律是命令里不抛异常，
    // 而判定出错的门不能被当成通过。
    const target = this.store.getState().missions.find((item) => item.id === missionId);
    if (this.completionGuard) {
      if (target && target.phase === 'awaiting_review') {
        let guard: MissionCompletionGuardResult;
        try {
          guard = this.completionGuard(target);
        } catch (error) {
          guard = {
            ok: false,
            code: 'requirement-gate-not-passed',
            detail: `守门判定出错：${error instanceof Error ? error.message : String(error)}`,
          };
        }
        if (!guard.ok) {
          this.notify('warn', `任务「${target.title}」不能关单：${guard.detail}`);
          this.reportRejection('mission.complete', 'requirement-gate-not-passed', missionId);
          return null;
        }
      }
    }
    // 交付血统守门（mission_1797133068050_9）：关单前问「交付落在 master 血统上了吗」。
    //   越线（且含代码改动）⇒ 拒绝关单并逐条点名；带 allowOffMaster ⇒ 放行但留审计痕迹。
    //   素材落点双落点判定（@since mission_1798260743354_41）：合同声明了素材落点的交付，
    //     素材侧按登记放行（主仓侧仍按既有口径判）⇒ 战报入主仓 + 素材入登记仓，双落点成立。
    let lineageVerdict: MissionLineageVerdict | null = null;
    let assetLandings: readonly MissionAssetLandingEvidence[] = [];
    // 走 SPEC 放行道的交付（@since task_1798540112980_117 · R4）：
    //   patch-id 道的审计记录在守门结论里带出，supersede 道的记录在下面补判时追加。
    let lineageReleases: readonly MissionLineageRelease[] = [];
    if (target && target.phase === 'awaiting_review') {
      const judged = this.evaluateDeliveryLineageWithAssetLanding(target);
      lineageVerdict = judged.verdict;
      assetLandings = judged.landings;
      const verdict = judged.verdict;
      lineageReleases = verdict?.releases ?? [];
      if (verdict && !verdict.ok) {
        const escaped = options?.allowOffMaster === true;
        // supersede 放行道（@since task_1798540112980_117 · R4 SPEC）：旧交付被返修合并取代 ——
        //   取代证据（替代单 id + 合并提交）在案且合并提交经复核探针判「在基线血统上」
        //   ⇒ 放行（旧单落正常终态 done，非 cancelled）。证据读口与复核探针都走
        //   lineage.ts 的模块级登记处：没登记 ⇒ 结论原样返回 ⇒ 照旧拒（fail closed，
        //   「非取代场景照旧红」的回归钉子钉的就是这条缺省路径）。
        //   why 放行道在 noteDeliveryLineage 之前问：放成了就不写「关单被拒」的检查点
        //   （旧单已按取代口径落正常终态，拒单留痕反而污染轨迹）。
        let releasedOk = false;
        if (!escaped) {
          const released = decideSupersedeRelease({ verdict, missionId });
          if (released.verdict.ok) {
            lineageVerdict = released.verdict;
            lineageReleases = [...lineageReleases, ...released.releases];
            releasedOk = true;
          }
        }
        if (!releasedOk) {
          this.noteDeliveryLineage(missionId, target, verdict, escaped);
          if (!escaped) {
            this.reportRejection('mission.complete', 'delivery-off-master', missionId);
            return null;
          }
        }
      }
    }
    // 外部归宿留痕（@since task_1798116805342_53 · mission_1798093192502_34）：
    //   关单那一刻把「落在外部仓的哪笔交付」写进检查点（外部仓 + 外部提交）⇒ 关单可审计
    //   （事后能在外部仓里 `git show <commit>` 复算那笔实物）。
    //   why 写在**关单之前**：终态（done / cancelled）拒追加检查点 —— 倒过来就写不上了。
    //   why 与血统门解耦：外部归宿的证据源是「废弃台账 + 外部归宿检查点」，
    //   不依赖血统台账（它在服务进程里活着、有界）⇒ 落点不会因为台账有界而丢。
    if (target && target.phase === 'awaiting_review') {
      this.noteExternalHomeOnClose(missionId);
    }
    // 放行道留痕（@since task_1798540112980_117 · R4）：走放行道关的单，把「哪条道、凭的是什么」
    //   写进检查点 —— supersede 逐条点名「任务 id ↔ 被哪条返修单取代 ↔ 合并提交」
    //   （SPEC 口径：audit 记替代 mission id 与合并 commit）；patch-id 记「内容补丁与基线等价」。
    //   why 写在关单之前：终态拒追加检查点。零噪声纪律照旧：没走放行道 ⇒ 一条不写。
    if (lineageReleases.length > 0) {
      this.checkpointMission(
        missionId,
        `交付血统放行留痕：${describeMissionLineageReleases(lineageReleases)}` +
          '（按 SPEC 补的放行道放行：supersede = 被返修单取代且合并提交复核成立；' +
          'patch-id = 内容补丁与基线等价。显式关单道专用 —— 血统重评自动关单不适用本道）'
      );
    }
    // 双落点留痕（@since mission_1798260743354_41）：素材侧落点 + 主仓侧事实，
    //   why 写在**关单之前**：终态（done / cancelled）拒追加检查点 —— 倒过来就写不上了。
    if (assetLandings.length > 0) {
      this.noteAssetLandingOnClose(missionId, assetLandings, lineageVerdict);
    }
    return this.finish(
      this.commit(missionId, [{ type: 'complete' }]),
      undefined,
      'mission.complete',
      missionId
    );
  }

  /**
   * 外部归宿留痕（@since task_1798116805342_53）—— 关单那一刻点名外部归宿落点。
   *
   * why 只留痕、不改门：放行裁决在 lineage.ts 的外部归宿读口（判据只有一份），
   *   本方法只负责把落点写进检查点（审计面）。
   */
  private noteExternalHomeOnClose(missionId: string): void {
    const reader = getMissionExternalHomeReader();
    if (!reader) return;
    const homes: MissionExternalHomeEvidence[] = [];
    for (const task of this.store.getState().tasks ?? []) {
      if ((task.missionId ?? null) !== missionId) continue;
      const home = readExternalHomeSafe(reader, task.id);
      if (home) homes.push(home);
    }
    if (homes.length === 0) return;
    this.checkpointMission(
      missionId,
      `外部归宿留痕：${describeExternalHomeEvidence(homes)}` +
        '（跨仓收割型交付：不在本仓 master 血统上，已收割进外部仓；废弃台账 + 外部归宿检查点双证在案）'
    );
  }

  /**
   * 名下角色任务**声明的素材落点**（@since mission_1798260743354_41）。
   *
   * why 从任务记录读（而不是从守门端口问）：素材落点是**派单面写进合同**的那一份事实，
   *   与「交付审计的 headCommit」同级 —— 两者都住在任务的 workspace.delivery 上，
   *   core 只读不解释（判据在 ./reevaluation）。
   *
   * why 零 IO：core 不去素材仓验提交（那是 IO，住在服务侧）—— 判据只认合同登记的事实。
   */
  private readAssetLandingDeclarations(missionId: string): readonly MissionAssetLandingDeclaration[] {
    const declarations: MissionAssetLandingDeclaration[] = [];
    for (const task of this.store.getState().tasks ?? []) {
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
   * 交付血统判定 **+ 素材落点双落点判定**（@since mission_1798260743354_41）。
   *
   * why 是**一处**判定（两条路共用）：关单路与重评路必须同口径 ——
   *   同一件事两条路两种待遇是本仓明确要根除的病症（见 ./reevaluation 的口径纪律）。
   *
   * @returns 调整后的守门结论（素材侧越线已摘除）+ 素材侧落点证据（留痕用）。
   */
  private evaluateDeliveryLineageWithAssetLanding(mission: MissionView): {
    readonly verdict: MissionLineageVerdict | null;
    readonly landings: readonly MissionAssetLandingEvidence[];
  } {
    const verdict = this.evaluateDeliveryLineage(mission);
    if (!verdict) return { verdict: null, landings: [] };
    const decision = decideAssetLandingRelease({
      verdict,
      declarations: this.readAssetLandingDeclarations(mission.id),
    });
    return { verdict: decision.verdict, landings: decision.landings };
  }

  /**
   * **双落点留痕**（@since mission_1798260743354_41）—— 关单那一刻点名素材侧落点 + 主仓侧事实。
   *
   * why 两个半都要写：只写「素材落在外部仓 X」⇒ 事后看不出主仓那半（战报 / 代码）并回没有；
   *   只写主仓那半 ⇒ 看不出素材实物去了哪儿（判例 7f1804e5 之后素材仓才是归宿）。
   *
   * why 只留痕、不改门：放行裁决在 ./reevaluation 的 decideAssetLandingRelease（判据只有一份），
   *   本方法只负责把落点写进检查点（审计面）。
   */
  private noteAssetLandingOnClose(
    missionId: string,
    landings: readonly MissionAssetLandingEvidence[],
    verdict: MissionLineageVerdict | null
  ): void {
    if (landings.length === 0) return;
    const merged = verdict ? describeMergedLineageCommits(verdict.onMaster) : '';
    const mainSide = merged.length > 0
      ? '交付已并回 master 血统'
      : '无待并回的主仓代码改动（战报按既有纯报告豁免口径处理）';
    this.checkpointMission(
      missionId,
      `交付双落点留痕：素材侧 ${describeAssetLandingEvidence(landings)}；主仓侧 ${mainSide}`
    );
  }

  /**
   * 交付血统判定（mission_1797133068050_9）—— 守门端口优先，缺省问模块级登记处。
   *
   * why 守门出错按「放行」处理（fail open，与需求门守门相反）：
   *   血统守门判的是「交付合没合进 master」，判不出来（git 不可用 / 探针炸了）时
   *   **误杀的代价是把整条编组任务卡死**（父会话再也关不掉这一单）——
   *   所以判不了就跳过并留痕（SPEC §1.3「不误杀」）。需求门守门相反是因为它的判定源
   *   在进程内账本里，判不出就是「门没过」，不该放行。
   *
   * @returns 判定结论；没有守门 / 守门出错 ⇒ null（本次不判）。
   */
  private evaluateDeliveryLineage(mission: MissionView): MissionLineageVerdict | null {
    const guard = this.deliveryLineageGuard ?? getMissionDeliveryLineageGuard();
    if (!guard) return null;
    try {
      return guard(mission);
    } catch (error) {
      this.notify(
        'warn',
        `任务「${mission.title}」的交付血统校验出错，本次跳过：${
          error instanceof Error ? error.message : String(error)
        }`
      );
      return null;
    }
  }

  /**
   * 越线清单留痕（mission_1797133068050_9）—— **检查点 + 通知**两处都写全：
   *   检查点进编组任务履历（MCP 可查，事后能追「当时是谁越线」）；
   *   通知给人看（关单被拒的原因就写在通知里，MCP 工具层原话带出去）。
   *
   * @param escaped true = 带 allow_off_master 强行放行（此时是**审计留痕**，不是拒绝）。
   */
  private noteDeliveryLineage(
    missionId: string,
    mission: MissionView,
    verdict: MissionLineageVerdict,
    escaped: boolean
  ): void {
    const summary = verdict.violations.map(describeLineageViolation).join('；');
    const note = escaped
      ? `交付血统越线但按 allow_off_master 放行关单（审计留痕）：${summary}`
      : `交付血统越线，关单被拒：${summary}` +
        '（先把这些交付合并进 master 再关单；确需强关请显式带 allow_off_master）';
    this.checkpointMission(missionId, note);
    this.notify(
      'warn',
      `任务「${mission.title}」${escaped ? '带 allow_off_master 强行关单（已留审计痕迹）' : '不能关单'}：${summary}`
    );
  }

  /**
   * running → awaiting_review（@since task_1797009318241_10）：任务完成回报的落点。
   *
   * why 与 completeMission 分开：任务完成只说明「活干完了」，父会话还要复核
   * （合并 / 发版验证）。真机观测（2026-12-07）：completed 的同一拍就 done，
   * 复核与发版都落在 done 之后 ⇒ 板上 done 不代表已落地。
   *
   * 口径：只从 running 出发（相位裁决在 machine.ts 的 `settle` 动作里，本文件不另判）；
   * 非法相位走 commit 的既有拒绝路径（Notice + 缺口账本），不静默。
   *
   * @since mission_1798134155778_25 **本方法零改动**（源码考证结论 = 设计内行为）：
   *   「进待复核要不要带任务凭据」这条规则的判据已落 `@stratix-rts/task-engine` 的
   *   missionSettleDecision（单一出处），但**放行口径与留痕口径本单逐字不动** ——
   *   既有相位机契约钉住「零挂载 running 编组可落待复核」，既有血统留痕契约钉住
   *   「settle 零噪声留痕」；两条都收紧即打死返修 / 收尾回路。详见
   *   docs/MISSION-GOVERNANCE.md §「进待复核的任务凭据（待立项的语义改动）」。
   */
  settleMission(missionId: string): MissionView | null {
    const current = this.store.getState().missions.find((item) => item.id === missionId);
    if (!current) {
      this.reportRejection('mission.settle', 'not-found', missionId);
      return null;
    }
    // 已在待复核：幂等 —— 同一条编组任务下的第二个任务完成时，回报照样落地（不报错、不改相位）。
    // why：并行任务 / 父会话先派返修再复核的顺序下，这条路径是常态而不是异常。
    if (current.phase === 'awaiting_review') return current;
    const evidence = this.settleEvidence(missionId, current);
    const decision = missionSettleDecision({
      phase: current.phase,
      mountedTaskCount: evidence.mountedTaskIds.length,
      aggregateSettled: evidence.aggregateSettled,
    });
    const settled = this.finish(
      this.commit(missionId, [{ type: 'settle' }]),
      undefined,
      'mission.settle',
      missionId
    );
    if (settled) {
      // **聚合放行**（decompose 拆出的父单）—— 进待复核必须带凭据（@since mission_1798134155778_25）：
      //   这一路父单名下**本来就没有角色任务**（那是它的形态，不是缺口），凭据是
      //   **子单已全部结算**（聚合验收门判 allowed）—— 判据单源 = missionSettleDecision。
      //   为什么只给这一路加凭据留痕：另外两条进待复核的路径（角色任务完成 / 失败回报）
      //   自带「任务 id 记在检查点上」的凭据（血统留痕 / 通道改道留痕），再加一条是**多余噪声**
      //   （既有血统留痕契约钉住「settle 零噪声留痕」）；而「零挂载 running 编组裸 settle」这一路
      //   补凭据留痕会打破既有夹具钉住的零噪声口径 ⇒ 作为**既有语义改动**待立项（见治理文档）。
      if (evidence.aggregateSettled) {
        this.checkpointMission(
          missionId,
          missionSettleEvidenceNote({ decision, mountedTaskIds: evidence.mountedTaskIds })
        );
      }
      this.noteDeliveryLineageOnSettle(missionId, settled);
    }
    return settled;
  }

  /**
   * 进待复核的**凭据事实**（@since mission_1798134155778_25）—— 只喂事实，不判规则。
   *
   * - `mountedTaskIds`：名下挂载任务记录 id（**任何状态**都算 —— 终态任务也是这次回报的凭据）；
   *   口径单源 = `findMountedMissionTasks`（与 `findUnsettledMissionTasks` 同文件）。
   * - `aggregateSettled`：decompose 拆出的父单名下**本来就没有角色任务**（那是它的形态，
   *   不是缺口），它的凭据是**子单已全部结算** —— 聚合验收门判 allowed 即为真
   *   （判据单源 = `evaluateParentMissionCompletionWithSettlementRuling`，
   *   与 completeMission 的关单守门、gateway 的聚合读回同一份）。
   */
  private settleEvidence(missionId: string, mission: MissionView): {
    mountedTaskIds: readonly string[];
    aggregateSettled: boolean;
  } {
    const mountedTaskIds = findMountedMissionTasks(this.store.getState().tasks ?? [], missionId);
    const aggregateSettled = mountedTaskIds.length === 0
      && Boolean(mission.decomposition)
      && evaluateParentMissionCompletionWithSettlementRuling(
        mission,
        this.store.getState().missions,
      ).allowed;
    return { mountedTaskIds, aggregateSettled };
  }

  /**
   * 自动收尾路径的**血统留痕**（mission_1797133068050_9）—— 角色任务 completed 把编组任务
   * 带到待复核（awaiting_review）那一刻，先看一眼交付在不在 master 血统上；
   * 越线就**记一条检查点点名**（哪条任务的哪个 commit 不在血统上）。
   *
   * why 这里**不挡相位**（只留痕，不拦 settle）：
   *   本仓的自动路径止于待复核，**关单只认显式关闭**（completeMission）——
   *   挡住 settle 就等于把编组任务永远卡在 running，父会话连「该复核合并了」的信号都收不到
   *   （那才是真打死正常流：SPEC §「关键设计约束」明说任务级守卫会打死正常流）。
   *   所以自动路径的落点是**留痕 + 关单那一刻挡住**：越线的 commit 会被点名，
   *   关单被守门拒绝（手动路径给结构化错误），父会话合并后重试即通过。
   */
  private noteDeliveryLineageOnSettle(missionId: string, mission: MissionView): void {
    // 素材落点双落点判定（@since mission_1798260743354_41）：素材侧已登记落点的交付**不算越线**
    //   ⇒ 不写「交付血统检查：」那条血统检查点（那一条的语义是「这条单卡在血统上」，
    //   素材侧按合同登记落仓 ≠ 卡住）—— 改写一条素材落点留痕（审计面）。
    //   why 不认成血统检查点：认成 ⇒ 血统重评的 ② 血统门放行 ⇒ 读面惰性重评可能在
    //   **素材还没收割进素材仓**时就自动关单（登记是派单面写下的事实，收割才是收获）。
    const judged = this.evaluateDeliveryLineageWithAssetLanding(mission);
    const verdict = judged.verdict;
    if (judged.landings.length > 0) {
      this.checkpointMission(
        missionId,
        `交付素材落点：${describeAssetLandingEvidence(judged.landings)}` +
          '（素材类交付：按合同登记的素材落点落仓，不进主仓；双落点判定的素材侧成立）'
      );
    }
    if (!verdict) {
      // 兜底留痕（@since task_1797530939138_3）：守门未注入 / 守门抛错 ⇒ verdict 为 null。
      //   why 原来这里是**静默 return**：判不了 ⇒ 不写血统检查点 ⇒ 血统重评的 ② 血统门判
      //   no-lineage-checkpoint ⇒ 自动关单路径永远不适用 ⇒ 编组滞留待复核、只能人工关单
      //   （真机事故：mission_1797528823832_9 / mission_1797528701889_5，2026-12-18 01:47 / 01:58）。
      //   纪律不变：**只留痕，不挡 settle 相位**（挡住会把编组任务永远卡在 running = 打死正常流）。
      this.checkpointMission(
        missionId,
        `${MISSION_LINEAGE_UNDECIDED_CHECKPOINT_PREFIX}收尾（settle）时没有判交付血统：` +
          '本进程没有交付血统守门，或守门抛错（判不了就不判，不误杀）——' +
          '相位照旧落到待复核（awaiting_review）；本次没有血统检查点 ⇒ 自动关单路径不适用，需人工复核后关单'
      );
      return;
    }
    if (!verdict.ok) {
      const summary = verdict.violations.map(describeLineageViolation).join('；');
      this.checkpointMission(
        missionId,
        `${MISSION_LINEAGE_CHECKPOINT_PREFIX}${summary}（关单前须先合并进 master；纯报告交付豁免）`
      );
      return;
    }
    if (verdict.skipped.length > 0) {
      // 判不了（@since task_1797530939138_3）：口径与血统重评的 probe-unknown **同一份**
      //   （见 ./reevaluation 的 decideLineageProbeOutcome：skipped 非空 ⇒ 判不了）——
      //   重评路径显式判「不关单」，settle 路径原来却**无声** ⇒ 同一件事两条路两种待遇。
      //   写一条可查留痕（仍不挡相位）：让人事后查得到「这次收尾没判出血统、为什么」。
      this.checkpointMission(
        missionId,
        `${MISSION_LINEAGE_UNDECIDED_CHECKPOINT_PREFIX}收尾（settle）时有交付没判成` +
          '（在 master 血统上与否未知，或按交付合同豁免）：' +
          `${verdict.skipped.join('；')}——相位照旧落到待复核（awaiting_review），不误杀；` +
          '本次没有「交付不在 master 血统上」的留痕 ⇒ 自动关单路径不适用'
      );
      return;
    }
    // verdict.ok 且 skipped 为空 ⇒ 判过了（要么全在 master 血统上，要么名下没有要判的交付）
    //   ⇒ 与现状逐字一致：不写任何检查点、不发通知（零噪声）。
  }

  /**
   * **血统重评**（@since mission_1797347877314_48 · R3）—— 见 MissionManager 接口上的注释。
   *
   * 实现是五道门 + 一次受控推进（顺序即代价从低到高）：
   *   ① 相位门：只重评待复核（awaiting_review）态的编组任务 —— 其它相位一个字都不碰；
   *   ② 血统门：这条任务得**有**血统检查点（不是卡在血统上的任务不自动推进：
   *      它在等别的东西 —— 人工复核 / 发版验证 —— 自动关单等于替父会话做决定）；
   *   ③ **结算门（R4）**：名下**全部角色任务已结算**（进终态）才谈得上自动关单 ——
   *      `settle` 迁移不看名下任务（每有一个角色任务 completed 就落一次 awaiting_review）
   *      ⇒ 相位已是 awaiting_review 时兄弟任务可能还在跑：那批活儿的交付连证据都还没有；
   *   ④ 其它门：没有别的未过检查点（需求门 / 人工评审 / 角色任务失败 / 基础设施失败……）——
   *      需求门另外问一次关单守门端口（同一道门，fail closed），人工评审看 manualReviewReason；
   *   ⑤ 探针：重新问一遍血统守门 —— 越线（still-off-master）或判不了（probe-unknown）
   *      一律**维持待复核**（不猜、不误关）；「全过」但**零并回证据**（onMaster 空且无外部归宿）
   *      同样维持待复核（no-auditable-merge-evidence，@since task_1798213226396_23：判不了 ≠ 判过）；
   *   ⑤′ **收割回执兜底**（@since task_1798560256867_5）：零并回证据那一刻**追加**查
   *      delivery-merges-audit.jsonl 的 merged 回执（守门证据来自服务侧内存台账，进程重启即失忆；
   *      任务离开世界态后连挂载记录都点名不出 —— 真机四连 m11/m15/m19/m22 就是这个形状）——
   *      回执的合并提交经复核探针判图可达 ⇒ 算并回证据，关单；回执也没有 / 证不了 ⇒ 维持
   *      no-auditable-merge-evidence（判据单源 decideMergeReceiptFallback）。
   *
   * 判定口径（哪一道门挡、给哪个结局码）全在 ./reevaluation 的**判据表**里（纯函数）——
   *   本方法只做三件事：取事实、跑动作、留痕。
   *
   * 全过 ⇒ 先留痕（检查点写明「血统重评自动关单 + 触发时机 + 任务 id ↔ commit」），
   *   再走 completeMission 受控推进 —— 相位机与两道门在里面**再跑一遍**
   *   （守门不被绕过；只是同一道门跑两次）。
   */
  reevaluateDeliveryLineage(
    missionId: string,
    options: { readonly trigger?: string } = {}
  ): MissionLineageReevaluationResult {
    const trigger = options.trigger?.trim() || 'unknown';
    const done = (
      code: MissionLineageReevaluationCode,
      closed: boolean,
      evaluated: boolean,
      detail: string | null
    ): MissionLineageReevaluationResult => ({
      missionId,
      code,
      closed,
      trigger,
      evaluated,
      detail,
    });

    const current = this.store.getState().missions.find((item) => item.id === missionId);
    if (!current) return done('not-found', false, false, '编组任务不存在');
    // ① 相位门
    if (current.phase !== 'awaiting_review') {
      return done('not-awaiting-review', false, false, `当前相位是 ${current.phase}（只重评待复核态）`);
    }
    const checkpoints = current.checkpoints ?? [];
    // ② 血统门：没有血统检查点 ⇒ 这条任务不是卡在血统上。
    if (!checkpoints.some((checkpoint) => isMissionLineageCheckpointNote(checkpoint.note))) {
      return done(
        'no-lineage-checkpoint',
        false,
        false,
        '没有「交付不在 master 血统」的血统检查点（不是卡在血统上的任务）'
      );
    }
    // ③ 结算门（R4）：名下全部角色任务已结算才谈得上自动关单 ——
    //   `settle` 迁移不看名下任务（每有一个角色任务 completed 就落一次 awaiting_review）⇒
    //   相位已是 awaiting_review 时，兄弟任务可能还在跑：那批活儿的交付连证据都还没有。
    const unsettled = findUnsettledMissionTasks(this.store.getState().tasks ?? [], missionId);
    if (unsettled.length > 0) {
      return done(
        'tasks-not-settled',
        false,
        false,
        `名下还有 ${unsettled.length} 条角色任务没结算（${unsettled.join('、')}）—— 活儿没干完不许关单`
      );
    }
    // ④ 其它未过检查点（需求门 / 人工评审 / 角色任务失败 / 基础设施失败……）⇒ 行为完全不变。
    const blocking = findBlockingCheckpointNote(checkpoints);
    if (blocking) {
      return done('other-checkpoint-open', false, false, `${blocking.label}：${blocking.note}`);
    }
    if (current.manualReviewReason) {
      return done(
        'other-checkpoint-open',
        false,
        false,
        `人工评审待办（${current.manualReviewReason}）`
      );
    }
    // 需求门：问**同一道**关单守门端口（fail closed —— 判不出就是没过）。
    if (this.completionGuard) {
      let guard: MissionCompletionGuardResult;
      try {
        guard = this.completionGuard(current);
      } catch (error) {
        guard = {
          ok: false,
          code: 'requirement-gate-not-passed',
          detail: `守门判定出错：${error instanceof Error ? error.message : String(error)}`,
        };
      }
      if (!guard.ok) {
        return done('other-checkpoint-open', false, false, guard.detail);
      }
    }
    // 冷却：读路径高频，重评要真跑 git —— 冷却期内不重跑（不碰 git）。
    const now = this.now();
    const last = this.lineageReevaluationAt.get(missionId);
    if (isLineageReevaluationThrottled(now, last, this.lineageReevaluationCooldownMs)) {
      return done(
        'throttled',
        false,
        false,
        `冷却期内（${now - (last ?? now)}ms < ${this.lineageReevaluationCooldownMs}ms）`
      );
    }
    this.rememberLineageReevaluation(missionId, now);
    // ⑤ 探针：重新问一遍血统（探针不缓存「未并回」的结论 ⇒ 每次重评都是新判）。
    //   素材落点双落点判定（@since mission_1798260743354_41）与关单路**同口径** ——
    //   同一件事两条路两种待遇是本仓明确要根除的病症（见 ./reevaluation 的口径纪律）。
    const judged = this.evaluateDeliveryLineageWithAssetLanding(current);
    const verdict = judged.verdict;
    // 探针结论 → 终局（判据表里的纯函数）：越线 / 判不了 ⇒ 维持待复核（不猜、不误关）；
    //   没有守门（verdict 为 null）同样落在判据表里 —— 判不了就不判。
    //   零并回证据（兜底证据门）⇒ 追加查收割回执（@since task_1798560256867_5）：守门证据重启即失忆，
    //   账本回执跨重启活着 —— 读口与复核探针只在那一刻才问（已有守门证据的单不多付一次 IO / git）。
    const outcome = this.applyMergeReceiptFallback(
      current.id,
      decideLineageProbeOutcome(verdict, judged.landings)
    );
    if (!outcome.closable) {
      return done(outcome.code, false, true, outcome.detail);
    }
    // 全过 ⇒ 留痕 + 受控推进（completeMission 里相位机与两道门会再跑一遍）。
    //
    // 留痕里带「任务 id ↔ commit」（R4）：SPEC 口径要求「哪笔合并关掉了哪条编组」
    // 可审计、可查询 —— 光写一句「复核通过」查不出是哪笔变更关的单。
    // 记的是交付自己的末端提交（已是 origin/master 的祖先）⇒ 事后可复算
    // （`git merge-base --is-ancestor <commit> origin/master` 仍成立）。
    const merged = describeMergedLineageCommits(outcome.mergedCommits);
    const homes = describeExternalHomeEvidence(outcome.externalHomes);
    const assets = describeAssetLandingEvidence(outcome.assetLandings);
    // 收割回执证据（@since task_1798560256867_5）：「任务 id ↔ 并回提交」逐条点名 —— 锚点是账本记的
    //   合并提交（复核探针已判它是基线祖先 ⇒ 事后 `git merge-base --is-ancestor` 可复算）。
    const receipts = describeMergeReceiptEvidence(outcome.mergeReceipts);
    // 判据口径写进留痕：素材侧按登记放行时，说清「双落点」的两半（素材侧 + 主仓侧）——
    //   只写一句「复核通过」查不出这次放行到底靠哪一半（审计要能一眼分清）。
    const basis = assets.length > 0
      ? `双落点：素材侧 ${assets}；主仓侧 ${merged.length > 0
        ? '交付已并回 master 血统'
        : '无待并回的主仓代码改动（战报按既有纯报告豁免口径处理）'}`
      : homes.length > 0
        ? `外部归宿：${homes}`
        : receipts.length > 0
          ? '守门零证据，按收割回执放行（delivery-merges-audit 台账 + 合并提交基线图可达双证）'
          : '已并回 master 血统';
    this.checkpointMission(
      missionId,
      `血统重评自动关单（触发时机：${trigger}）：交付血统复核通过（${basis}）` +
        (merged.length > 0 ? `（${merged}）` : '') +
        (receipts.length > 0 ? `（${receipts}）` : '') +
        '，推进 awaiting_review → done'
    );
    const closed = this.completeMission(missionId);
    if (closed?.phase === 'done') {
      // detail 带上放行依据（@since task_1798560256867_5）：读面回执 lineage_reevaluation.detail
      //   据此能看出「这次是靠守门证据还是靠收割回执关的」—— 不让调用方去翻检查点才知道。
      return done('auto-closed', true, true, outcome.detail);
    }
    // 关单那一刻被守门拒了（相位没变）—— 追一条纠正留痕（此时仍是非终态，检查点写得上去）。
    this.checkpointMission(
      missionId,
      `血统重评未能自动关单（触发时机：${trigger}）：关单被守门拒绝，相位仍为 awaiting_review`
    );
    return done('close-rejected', false, true, '关单被守门拒绝（相位原样不动）');
  }

  /**
   * **收割回执兜底**的取事实 + 判定（@since task_1798560256867_5）—— 只在兜底证据门落下
   * （守门零证据）那一刻问读口与复核探针；其它结局码原样返回（不多付一次 IO / git）。
   *
   * 判据单源 = ./reevaluation 的 decideMergeReceiptFallback（纯函数）；本方法只做两件事：
   *   取事实（读口：构造参数优先、缺省问 ./merge-receipts 的登记处；探针：./lineage 的合并提交
   *   复核探针登记处，与 supersede 放行道同一台）+ 执行动作（把判定的结局交给调用方）。
   * 读口抛错按「读不到账」处理（readMissionDeliveryMergeReceiptsSafe，fail closed）。
   */
  private applyMergeReceiptFallback(missionId: string, outcome: LineageProbeOutcome): LineageProbeOutcome {
    if (outcome.code !== 'no-auditable-merge-evidence') return outcome;
    const reader = this.deliveryMergeReceiptReader ?? getMissionDeliveryMergeReceiptReader();
    return decideMergeReceiptFallback({
      outcome,
      receipts: reader ? readMissionDeliveryMergeReceiptsSafe(reader, missionId) : null,
      probe: getMissionMergeCommitProbe(),
    });
  }

  /**
   * **收编转正**（@since task_1798573317412_3）—— 见 MissionManager 接口上的注释。
   *
   * 门序（代价从低到高；与血统重评 / 收割收尾同序）：
   *   ① 相位门：只认 cancelled（其它相位一个字不碰）；
   *   ② 取消来源门：取消审计链末条 来源=task-failed 且点名触发任务（人工放弃 / 叫停的单不自动转正）；
   *   ③ 结算门（R4 同款）：名下全部角色任务已结算；
   *   ④ 人工评审待办 / 需求门守门（fail closed —— 判不出就是没过）；
   *   ⑤ 冷却：转正也要真跑一次 git 探针 —— 与血统重评共用同一本节流账；
   *   ⑥ 血统门：守门无越线、无判不了（**不放宽**；守门缺席 ⇒ 不判）；
   *   ⑦ 收编证据：decideAdoptionEvidence（账 + 图可达双证），且必须覆盖触发任务；
   *   ⑧ 其它未过检查点：除「已被收编证据覆盖的任务自身的失败检查点」外一律挡（收割收尾同款豁免形状）。
   * 全过 ⇒ revive（cancelled → pending）→ 留痕（证据 + 合并提交）→ harvest-complete（pending → done）。
   */
  reevaluateCancelledAdoption(
    missionId: string,
    options: { readonly trigger?: string } = {}
  ): MissionLineageReevaluationResult {
    const trigger = options.trigger?.trim() || 'unknown';
    const done = (
      code: MissionLineageReevaluationCode,
      closed: boolean,
      evaluated: boolean,
      detail: string | null
    ): MissionLineageReevaluationResult => ({
      missionId,
      code,
      closed,
      trigger,
      evaluated,
      detail,
    });

    const current = this.store.getState().missions.find((item) => item.id === missionId);
    if (!current) return done('not-found', false, false, '编组任务不存在');
    // ① 相位门
    if (current.phase !== 'cancelled') {
      return done('not-cancelled', false, false, `当前相位是 ${current.phase}（收编转正只认 cancelled 墓碑）`);
    }
    const checkpoints = current.checkpoints ?? [];
    // ② 取消来源门：只翻 task-failed 连坐的墓碑；人工放弃 / 叫停是人的显式决定，读路径不替人翻案。
    const cancel = findLatestMissionCancelAudit(checkpoints);
    if (!cancel || cancel.source !== 'task-failed') {
      return done(
        'not-task-failed-cancel',
        false,
        false,
        cancel
          ? `取消来源是 ${cancel.source}（只有 task-failed 连坐的墓碑才谈得上收编转正）`
          : '没有取消审计链（来源与触发任务都无从对账）'
      );
    }
    // ③ 结算门（R4）：名下还有活儿在跑 ⇒ 不翻案（活儿没干完不许关单）。
    const tasks = this.store.getState().tasks ?? [];
    const unsettled = findUnsettledMissionTasks(tasks, missionId);
    if (unsettled.length > 0) {
      return done(
        'tasks-not-settled',
        false,
        false,
        `名下还有 ${unsettled.length} 条角色任务没结算（${unsettled.join('、')}）—— 活儿没干完不许关单`
      );
    }
    // ④ 人工评审待办 + 需求门（同一道关单守门端口，fail closed）。
    if (current.manualReviewReason) {
      return done('other-checkpoint-open', false, false, `人工评审待办（${current.manualReviewReason}）`);
    }
    if (this.completionGuard) {
      let guard: MissionCompletionGuardResult;
      try {
        guard = this.completionGuard(current);
      } catch (error) {
        guard = {
          ok: false,
          code: 'requirement-gate-not-passed',
          detail: `守门判定出错：${error instanceof Error ? error.message : String(error)}`,
        };
      }
      if (!guard.ok) {
        return done('other-checkpoint-open', false, false, guard.detail);
      }
    }
    // ⑤ 冷却：读路径高频，下面要真跑 git —— 冷却期内不重跑（与血统重评共用同一本节流账）。
    const now = this.now();
    const last = this.lineageReevaluationAt.get(missionId);
    if (isLineageReevaluationThrottled(now, last, this.lineageReevaluationCooldownMs)) {
      return done(
        'throttled',
        false,
        false,
        `冷却期内（${now - (last ?? now)}ms < ${this.lineageReevaluationCooldownMs}ms）`
      );
    }
    this.rememberLineageReevaluation(missionId, now);
    // ⑥ 血统门：名下别的交付越线 / 判不了 ⇒ 不翻案（收编证据不是「救越线」的道）；守门缺席 ⇒ 不判。
    const judged = this.evaluateDeliveryLineageWithAssetLanding(current);
    const verdict = judged.verdict;
    if (!verdict) {
      return done('no-lineage-guard', false, true, '本进程没有交付血统守门（判不了就不判）');
    }
    if (verdict.violations.length > 0) {
      return done('still-off-master', false, true, verdict.violations.map(describeLineageViolation).join('；'));
    }
    if (verdict.skipped.length > 0) {
      return done('probe-unknown', false, true, verdict.skipped.join('；'));
    }
    // ⑦ 收编证据：与 R7 第四桶同一个读口（账本回执，含 reviewOverride 附加键）+ 同一台复核探针。
    const reader = this.deliveryMergeReceiptReader ?? getMissionDeliveryMergeReceiptReader();
    const adoption = decideAdoptionEvidence({
      receipts: reader ? readMissionDeliveryMergeReceiptsSafe(reader, missionId) : null,
      probe: getMissionMergeCommitProbe(),
      triggerTaskId: cancel.taskId,
    });
    if (!adoption.triggerCovered) {
      return done('no-adoption-evidence', false, true, adoption.detail);
    }
    // ⑧ 其它未过检查点：唯一豁免 = 已被收编证据覆盖的那些任务自身的失败检查点（文案对齐
    //    noteMissionTaskFailure：`角色任务 <id> 失败：…`）—— 那正是本次收编要收掉的疑点；
    //    其余挡门标记（需求门 / 基础设施 / 零改动 / 别的角色任务失败 / 转人工）照旧挡，一条不绕。
    const adoptedTaskIds = new Set(adoption.evidence.map((item) => item.taskId));
    for (const checkpoint of checkpoints) {
      const note = checkpoint.note.trim();
      if (note.length === 0) continue;
      const failedTaskId = /^角色任务 (\S+) 失败：/.exec(note)?.[1] ?? null;
      if (failedTaskId !== null && adoptedTaskIds.has(failedTaskId)) continue;
      const blocking = findBlockingCheckpointNote([{ at: 0, note }]);
      if (blocking) {
        return done('other-checkpoint-open', false, true, `${blocking.label}：${blocking.note}`);
      }
    }
    // 全过 ⇒ 先受控复活（cancelled → pending：终态拒追加检查点，收编证据只有在非终态窗口才写得上）
    //   → 留痕（证据 + 合并提交，可复算）→ 收割收尾（pending → done，相位机再兜一道）。
    const revived = this.finish(
      this.commit(missionId, [{ type: 'revive' }]),
      undefined,
      'mission.reopen',
      missionId
    );
    if (revived?.phase !== 'pending') {
      return done('close-rejected', false, true, '受控复活被相位机拒绝（cancelled → pending 未落地，相位原样不动）');
    }
    const adopted = describeAdoptionEvidence(adoption.evidence);
    const checkpointed = this.checkpointMission(
      missionId,
      `收编转正（触发时机：${trigger}）：task-failed 连坐的墓碑经复核翻案 —— ${adoption.detail}` +
        `（${adopted}），受控复活 cancelled → pending，随后按收割收尾关单（pending → done：` +
        '交付已并回基线血统，复核已由父会话经 review_override 完成）'
    );
    if (!checkpointed) {
      // 检查点没记上 ⇒ 不关单（账要带得上痕迹才算收）：回落墓碑，不留半截 pending。
      this.finish(this.commit(missionId, [{ type: 'cancel' }]), undefined, 'mission.cancel', missionId);
      return done('close-rejected', false, true, '收编转正的检查点未能写入（相位回落 cancelled，证据在案）');
    }
    const closed = this.finish(
      // 已并回基线血统的交付数 = 经复核探针判图可达的收编证据条数（显式喂事实，fail-closed）。
      this.commit(missionId, [{ type: 'harvest-complete', mergedDeliveryCount: adoption.evidence.length }]),
      undefined,
      'mission.harvest',
      missionId
    );
    if (closed?.phase === 'done') {
      return done('adopted-reinstated', true, true, adoption.detail);
    }
    // 收割收尾被拒（父聚合门 / 竞态）：不留半截 pending —— 留痕 + 回落 cancelled 墓碑；收编证据仍在案，
    //   门过了下一次读面再翻。
    this.checkpointMission(
      missionId,
      `收编转正未能关单（触发时机：${trigger}）：收割收尾被拒，回落 cancelled 墓碑；收编证据在案（${adopted}）`
    );
    this.finish(this.commit(missionId, [{ type: 'cancel' }]), undefined, 'mission.cancel', missionId);
    return done('close-rejected', false, true, '收割收尾被拒（相位回落 cancelled，收编证据在案）');
  }

  /**
   * 血统重评的节流记账（@since mission_1797347877314_48 · R3）：超出容量按最旧淘汰（内存有界）。
   */
  private rememberLineageReevaluation(missionId: string, at: number): void {
    this.lineageReevaluationAt.set(missionId, at);
    while (this.lineageReevaluationAt.size > MAX_LINEAGE_REEVALUATION_ENTRIES) {
      const oldest = this.lineageReevaluationAt.keys().next();
      if (oldest.done) break;
      this.lineageReevaluationAt.delete(oldest.value);
    }
  }

  noteTaskFailure(missionId: string, taskId: string, reason: string): MissionView | null {
    const outcome: { mission?: MissionView } = {};
    this.store.setState((state) => {
      const index = state.missions.findIndex((mission) => mission.id === missionId);
      if (index < 0) return state;
      const step = noteMissionTaskFailure(state.missions[index], taskId, reason, this.now());
      if (step.error || !step.changed) return state;
      const missions = state.missions.slice();
      missions[index] = step.next;
      outcome.mission = step.next;
      return { ...state, missions };
    });
    if (!outcome.mission) {
      const current = this.store.getState().missions.find((mission) => mission.id === missionId);
      this.reportRejection(
        'mission.note-task-failure',
        current ? 'illegal-transition' : 'not-found',
        missionId
      );
      this.notify(
        'warn',
        current
          ? `角色任务 ${taskId} 的失败检查点未记：编组任务「${current.title}」处于 ${current.phase}，仅 running 可记账`
          : `角色任务 ${taskId} 的失败检查点未记：编组任务 ${missionId} 不存在`
      );
    }
    return outcome.mission ?? null;
  }

  /**
   * awaiting_review → running（@since task_1797009318241_10）：返修回路。
   * cancelled → pending（S3a · C 方案）：手动受控复活，自动派单路径不开这条边。
   *
   * why 不取消不重建：取消会留墓碑（父会话复核时看到的是一条被放弃的任务），
   * 重建会断掉检查点 / 子任务链 —— 同一条编组任务继续干才对。
   *
   * `taskId` 有值时记一条检查点（内容含新任务 id）：父会话复核时能回看返修链。
   * 记账走 checkpointMission 的同一条路径（静默记账，不发 Notice）。
   */
  reopenMission(
    missionId: string,
    taskId?: string,
    options: { readonly automatic?: boolean } = {}
  ): MissionView | null {
    const current = this.store.getState().missions.find((item) => item.id === missionId);
    const automatic = options.automatic === true;
    if (current?.phase === 'cancelled') {
      if (automatic) return null;
      return this.finish(
        this.commit(missionId, [{ type: 'revive' }]),
        undefined,
        'mission.reopen',
        missionId
      );
    }
    const awaitingManualReview = current?.manualReviewReason === 'automatic-reassign-limit';
    if (awaitingManualReview && automatic) return null;
    // 非待复核相位：**不是错误**，只是「没有返修要拉回」—— 静默返回 null（不改相位、不发 Notice）。
    // why 静默：派单是高频路径，编组任务多半还在 running —— 每次派单都报一条「非法迁移」warn
    // 就是拿噪音盖住真正的拒绝。
    if (!current || current.phase !== 'awaiting_review') return null;
    const count = current.automaticReassignCount ?? 0;
    const action: MissionAction = awaitingManualReview
      ? { type: 'release-manual-review' }
      : automatic
        ? count >= this.maxAutomaticReassignments
          ? { type: 'retry-limit', limit: this.maxAutomaticReassignments }
          : { type: 'retry-automatic', limit: this.maxAutomaticReassignments }
        : { type: 'reopen' };
    const reopened = this.finish(
      this.commit(missionId, [action]),
      undefined,
      'mission.reopen',
      missionId
    );
    if (!reopened) return null;
    const trimmed = taskId?.trim() ?? '';
    if (reopened.manualReviewReason === 'automatic-reassign-limit'
      && reopened.phase === 'awaiting_review') {
      this.notify(
        'warn',
        `任务「${reopened.title}」自动重派已达上限 ${this.maxAutomaticReassignments} 次，转人工评审`
      );
      this.checkpointMission(
        missionId,
        `自动重派已达上限 ${this.maxAutomaticReassignments} 次，转人工评审，等待父会话显式放行`
      );
      return reopened;
    }
    if (trimmed.length > 0) {
      this.checkpointMission(
        missionId,
        automatic
          ? `自动重派：继续派任务 ${trimmed}（第 ${count + 1} 次），编组任务回到 running`
          : `返修：继续派任务 ${trimmed}，编组任务回到 running`
      );
    }
    return reopened;
  }

  /**
   * 通道病自动改道（@since task_1797464840163_27）—— 实现口径：
   *
   * ① 判据不在本方法（只认已判好的码）：三处接线都先用
   *   `missionDispositionForTaskFailure(...) === 'reassign'` 过一遍才调进来，判据只有一份。
   * ② 计数与达限归相位机：走机内动作 `settle-channel-reassign`（与 retry-automatic /
   *   retry-limit 同一份账本），本方法只管留痕与通知。
   * ③ 目标相位是 awaiting_review（不是 running）：通道病后没有新任务在手，下一轮派单时
   *   core/runtime 的既有 reopen 路径会把编组拉回 running（不动改道计数）—— 那一拍不归本方法。
   * ④ 拒绝面静默：编组不存在 / 已终态 / 相位不支持（draft / pending / confirmed）/
   *   `manualReviewReason` 已在位（已达限待人工，重复改道）⇒ null 且零副作用 ——
   *   改道账不许盖过转人工的章；相位不合也不进 commit（finish 的通用拒绝 Notice 是噪音，
   *   与 reopenMission 的「高频路径静默拒」同一纪律）。
   * ⑤ 留痕双通道：检查点（静默记账）+ Notice（warn）。**达限那拍**复用既有转人工文案
   *   （与 reopenMission 同一句），不再重复发通道 Notice —— 两条文案都过不了
   *   lineage.ts 的 BLOCKING_CHECKPOINT_RULES（含「转人工评审」/「自动重派已达上限」的
   *   不许进检查点），所以检查点里用「已达自动改道上限」措辞避开红线。
   */
  settleMissionForChannelFailure(missionId: string, taskId: string): MissionView | null {
    const current = this.store.getState().missions.find((item) => item.id === missionId);
    // 静默拒绝面：不存在 / 终态 / 相位不支持 / 已达限待人工（重复改道）⇒ null，零副作用、零噪音。
    if (!current || (current.phase !== 'running' && current.phase !== 'awaiting_review')
      || current.manualReviewReason === 'automatic-reassign-limit') return null;
    const settled = this.finish(
      this.commit(missionId, [
        { type: 'settle-channel-reassign', limit: this.maxAutomaticReassignments },
      ]),
      undefined,
      'mission.channel-reassign',
      missionId
    );
    if (!settled) return null;
    const count = settled.automaticReassignCount ?? 0;
    const limit = this.maxAutomaticReassignments;
    const reachedLimit = settled.manualReviewReason === 'automatic-reassign-limit';
    if (reachedLimit) {
      // 达限那拍：复用既有转人工文案（reopenMission 同一句），通道 Notice 不重复发。
      this.notify('warn', `任务「${settled.title}」自动重派已达上限 ${limit} 次，转人工评审`);
      this.checkpointMission(
        missionId,
        `通道病自动改道（idle_timeout）：任务 ${taskId} 执行体判死零产出，` +
          `已达自动改道上限（${limit}/${limit}），待人工复核`
      );
    } else {
      this.notify(
        'warn',
        `任务「${settled.title}」通道病自动改道：第 ${count}/${limit} 次自动改道（任务 ${taskId}：空闲超时）`
      );
      this.checkpointMission(
        missionId,
        `通道病自动改道（idle_timeout）：任务 ${taskId} 执行体判死零产出，` +
          `第 ${count}/${limit} 次自动改道，编组待复核`
      );
    }
    return settled;
  }

  /**
   * **运营死因改道**（@since mission_1797729295653_32）：running → pending。
   *
   * what：角色任务 failed 且失败分类码 ∈ 运营死因名单（`spawn_failed` / `output_budget_exceeded` /
   *   `timeout` / **`rate_limited` 上游限流**，第四类 @since task_1797879747092_6）
   *   ⇒ 归因在车道 / 预算 / 时序 / 上游容量，不在「这单做砸了」⇒ **编组不连坐 cancelled**：
   *   同编组下没有别的在办挂载任务 ⇒ 相位回 `pending`（可再次 confirm 重派）；
   *   还有在跑的兄弟任务 ⇒ 相位不动（那批活儿还得干完）。
   *
   * why 判据在包函数、取数与写入在本层：**相位写入权唯一在 core 的 mission manager**
   *   （编组账真相源），而「还有没有别的在办挂载任务」只有**任务账**知道（`state.tasks`）——
   *   判据本身（哪些码算运营死因、什么算「在办」）由 `@stratix-rts/task-engine` 的
   *   `missionDeferralDecision` 一份给出，本层不另抄一份。
   *
   * why 第四类（`rate_limited`）也归这一档：**同一种归因**（环境 / 上游容量）⇒ 判据结构、
   *   相位写入路径、留痕纪律全部同路复用（不另起炉灶）。第四类已收编进**包内**名单
   *   （@since task_1797882798390_22 ⇒ 单一出处回到 `@stratix-rts/task-engine`），
   *   包内判据原生就认它 ⇒ 本层**不必再补判**。
   *
   * why 不静默：改道成功 / 未改道（还有在跑的兄弟任务）都写一条检查点留痕
   *   （事件名 `mission_deferred`），否则板上看不出「这里本该改道」。
   */
  deferMission(
    missionId: string,
    taskId: string,
    options: { readonly failureCode?: string | null } = {}
  ): MissionDeferralResult {
    const current = this.store.getState().missions.find((item) => item.id === missionId);
    if (!current) {
      this.reportRejection('mission.defer', 'not-found', missionId);
      return { outcome: 'rejected', mission: null };
    }
    if (current.phase !== 'running') {
      this.reportRejection('mission.defer', 'illegal-transition', missionId);
      this.notify(
        'warn',
        `任务「${current.title}」当前是 ${current.phase}，只有在跑的编组任务能因运营死因退回待确认`
      );
      return { outcome: 'rejected', mission: null };
    }
    const code = options.failureCode ?? 'unknown';
    const tasks = this.store.getState().tasks ?? [];
    const siblings = tasks.filter((task) => task.missionId === missionId && task.id !== taskId);
    const blocking = siblings.filter((task) => DEFERRAL_BLOCKING_TASK_STATUSES.has(task.status));
    const otherMountedTaskStatuses = siblings.map((task) => task.status);
    // 判据 + 相位迁移同源（@stratix-rts/task-engine 的 applyMissionDeferral）：本层不另抄一份。
    const applied = applyMissionDeferral(current, {
      failureCode: options.failureCode ?? null,
      otherMountedTaskStatuses,
    });
    // **第四类运营死因**（上游限流 `rate_limited`）已收编进**包内**名单
    //   （@since task_1797882798390_22）⇒ `applyMissionDeferral`（= 包内 `missionDeferralDecision`）
    //   原生就认它 ⇒ 这里**不必再补判**（相位写入路径与包内三类**完全同路**：同一个 defer 动作、
    //   同一条留痕纪律）。行为逐字不变：旧结构下那一支补判对第四类也只是回同样的结论。
    const outcome: 'deferred' | 'kept-running' | 'not-operational' | 'rejected' = applied.outcome;
    if (outcome === 'not-operational') {
      // 不是运营死因 ⇒ 走既有处置（一个字不改），本层不碰相位。
      this.reportRejection('mission.defer', 'illegal-transition', missionId);
      return { outcome: 'not-operational', mission: null };
    }
    if (outcome === 'kept-running') {
      // 还有在办的兄弟任务 ⇒ 相位不动，但**留痕**（绝不静默）。
      this.checkpointMission(
        missionId,
        operationalFailureKeptRunningNote({ code, taskId, missionId, blockingTaskIds: blocking.map((task) => task.id) })
      );
      return { outcome: 'kept-running', mission: current };
    }
    if (outcome === 'rejected') {
      this.reportRejection('mission.defer', 'illegal-transition', missionId);
      this.notify(
        'warn',
        `任务「${current.title}」当前是 ${current.phase}，只有在跑的编组任务能因运营死因退回待确认`
      );
      return { outcome: 'rejected', mission: null };
    }
    const deferred = this.finish(
      this.commit(missionId, [{ type: 'defer' }]),
      undefined,
      'mission.defer',
      missionId
    );
    if (!deferred) return { outcome: 'rejected', mission: null };
    this.checkpointMission(missionId, operationalFailureDeferNote({ code, taskId, missionId }));
    this.notify(
      'info',
      `任务「${deferred.title}」因${operationalFailureCauseLabel(code)}（${code}）退回待确认（pending）—— 可再次确认重派`
    );
    return { outcome: 'deferred', mission: deferred };
  }

  /**
   * **零交付失败的改道**（@since task_1797854573942_16）：running → pending。
   *
   * what：角色任务 failed 且**这次失败没留下任何交付物**（零改动零快照）⇒ 编组任务
   *   **不连坐 `cancelled`**（那是误伤：没有交付物就没有可复核的东西）⇒ 相位回 `pending`
   *   （待确认），保留 brief / units / labels，父会话可再次 `stratix_mission_confirm` 重派。
   *
   * why 与既有 `deferMission`（运营死因改道）**分成两个方法**而不是并成一个：
   *   两者的**判据不同**（运营死因 = 分类码 ∈ 名单；零交付 = 交付状态维），
   *   而**相位写入路径完全相同**（running → pending + 留痕 + 通知）。
   *   本方法只做写入面；判据由调用方（app 侧 `task-service`）用
   *   `missionDispositionForFailedTask`（`./failed-delivery-disposition.ts` —— 交付状态维的
   *   单一出处）判好后传进来 —— **判据不在本方法里**（与既有 deferMission 同一纪律）。
   *
   * why 判据落在 `src/` 而不是包内：`packages/task-engine/**` 是本单红线（禁改）——
   *   交付状态维是新维度，只能在 `src/` 侧落一份（两处各写一份必然漂）。
   *
   * @param taskId 触发改道的角色任务 id（留痕 + 「其他挂载任务」的排除项）。
   * @param options.failureCode 失败分类码（`taskFailureCode(...)` 的结果）；缺省 `unknown`。
   * @returns 改道回执：`deferred`（相位已回 pending）/ `kept-running`（还有在办兄弟任务，
   *   相位不动）/ `rejected`（编组不存在或不在 running）。
   */
  deferMissionForEmptyDelivery(
    missionId: string,
    taskId: string,
    options: { readonly failureCode?: string | null } = {}
  ): MissionDeferralResult {
    const current = this.store.getState().missions.find((item) => item.id === missionId);
    if (!current) {
      this.reportRejection('mission.defer', 'not-found', missionId);
      return { outcome: 'rejected', mission: null };
    }
    if (current.phase !== 'running') {
      this.reportRejection('mission.defer', 'illegal-transition', missionId);
      this.notify(
        'warn',
        `任务「${current.title}」当前是 ${current.phase}，只有在跑的编组任务能因零交付退回待确认`
      );
      return { outcome: 'rejected', mission: null };
    }
    const code = options.failureCode ?? 'unknown';
    const tasks = this.store.getState().tasks ?? [];
    const siblings = tasks.filter((task) => task.missionId === missionId && task.id !== taskId);
    const blocking = siblings.filter((task) => DEFERRAL_BLOCKING_TASK_STATUSES.has(task.status));
    // 还有在办的兄弟任务 ⇒ 相位不动（那批活儿还得干完），但**留痕**（绝不静默）。
    // 与运营死因改道同一把尺（`DEFERRAL_BLOCKING_TASK_STATUSES` 来自包内，判据不另抄）。
    if (blocking.length > 0) {
      this.checkpointMission(
        missionId,
        failedEmptyDeliveryKeptRunningNote({
          code,
          taskId,
          missionId,
          blockingTaskIds: blocking.map((task) => task.id),
        })
      );
      return { outcome: 'kept-running', mission: current };
    }
    const deferred = this.finish(
      this.commit(missionId, [{ type: 'defer' }]),
      undefined,
      'mission.defer',
      missionId
    );
    if (!deferred) return { outcome: 'rejected', mission: null };
    this.checkpointMission(missionId, failedEmptyDeliveryDeferNote({ code, taskId, missionId }));
    this.notify(
      'info',
      `任务「${deferred.title}」因零交付（${code}）退回待确认（pending）—— 可再次确认重派`
    );
    return { outcome: 'deferred', mission: deferred };
  }

  /**
   * **快照已成形失败的落待复核**（@since task_1797854573942_16）：running → awaiting_review。
   *
   * what：角色任务 failed 且这次失败**留下了交付快照**（工作区分支长出过提交）⇒
   *   编组任务**不连坐 `cancelled`**（那是误伤：交付已经成形，父会话要复核的是那份交付）⇒
   *   相位落待复核，等父会话裁决（并回 / 废弃 / 返修）。
   *
   * why 与 `settleMission`（completed 回报的落点）复用同一条相位写入路径（`{type:'settle'}`）：
   *   相位机只有一个 settle 动作，本层不另造动作（相位裁决在 machine.ts，判据单源）。
   *
   * why 判据不在本方法里：判据只有一份（`./failed-delivery-disposition.ts` 的
   *   `missionDispositionForFailedTask` —— 交付状态维），调用方判好后传进来。
   *
   * @param taskId 触发落相位的角色任务 id（写进检查点留痕）。
   * @param options.failureCode 失败分类码（留痕用）；options.headCommit 交付快照的 head 提交
   *   （留痕指名哪一笔交付；缺省写「未知提交」）。
   * @returns 落相位后的编组任务；编组不存在 / 当前相位不接受 ⇒ null（静默，由调用方留痕）。
   */
  settleMissionForDeliveryReview(
    missionId: string,
    taskId: string,
    options: { readonly failureCode?: string | null; readonly headCommit?: string | null } = {}
  ): MissionView | null {
    const current = this.store.getState().missions.find((item) => item.id === missionId);
    if (!current) {
      this.reportRejection('mission.settle', 'not-found', missionId);
      return null;
    }
    // 已在待复核：幂等（同一条编组下的第二个失败任务回报照样落地 —— 与 settleMission 同口径）。
    if (current.phase === 'awaiting_review') return current;
    const settled = this.finish(
      this.commit(missionId, [{ type: 'settle' }]),
      undefined,
      'mission.settle',
      missionId
    );
    if (!settled) return null;
    this.noteDeliveryLineageOnSettle(missionId, settled);
    this.checkpointMission(
      missionId,
      failedSnapshotReviewNote({
        code: options.failureCode ?? 'unknown',
        taskId,
        missionId,
        headCommit: options.headCommit ?? null,
      })
    );
    return settled;
  }

  /**
   * 一次原子拆解（@since task_201_02）—— 与 commit(actions) 分开的**独立写入路径**：
   * 拆解不是相位迁移（硬塞成 MissionAction 会把"拆解"混进"相位机"），它一次要写
   * parent + 全量 children + 单位占用投影三样东西，且任何一步失败都必须整条作废。
   *
   * 为什么合同/DAG/id 规则不在这里重写：那是 @stratix-rts/task-engine 的
   * validateMissionDecomposition / materializeMissionDecomposition 的职责（task_201_01 交付，
   * 语义来源 LRA split_task 的结构化改造版）—— 本方法只做四件事：
   * 找父 → 对账单位 → 用包校验物化（真实 id 由本 manager 的 createId 生成注入）→ 容量检查后原子写入。
   * 副本容量沿用 createMission 的同一口径：每副本上限，先丢终态历史腾位（dropSettledMissions），
   * 腾不出就拒绝 —— 绝不为拆解挤掉任何副本的在办任务。
   */
  decomposeMission(
    parentId: string,
    specs: readonly MissionDecompositionSpec[]
  ): { readonly parent: MissionView; readonly children: readonly MissionView[] } | null {
    const outcome: {
      parent?: MissionView;
      children?: readonly MissionView[];
      code?: MissionRejectionCode;
      issues?: readonly MissionDecompositionIssue[];
      droppedUnits?: number;
      /** 没传 units 且没继承到任何单位的子任务数（它们停在 draft）。 */
      uninheritedChildren?: number;
    } = {};

    this.store.setState((state) => {
      const index = state.missions.findIndex((mission) => mission.id === parentId);
      if (index < 0) {
        outcome.code = 'not-found';
        return state;
      }
      const parent = state.missions[index];
      const at = this.now();

      // ① 未知单位对账（与 createMission 同一口径）：悬空 id 不进子任务，差额播报。
      //    没传 units（spec.unitIds === undefined）⇒ 取父任务的单位再对账（@since task_1796772010500_5）：
      //    名单非空 ⇒ 子任务落 pending，依赖满足后即可 confirm 开工 —— 此前「没传」被折成空名单，
      //    经 MCP 拆出来的任务一律是 draft，MCP 面没有任何工具能给 draft 指派单位，等于拆完开不了工。
      //    显式 [] 照旧是待指派草稿（draft）：「没传」与「传了空」在这里必须分得开，
      //    所以归一后的 spec 一律带上确定的 unitIds（继承值也在这一步对账、计入 dropped）。
      const knownUnitIds = state.units.map((unit) => unit.id);
      let droppedUnits = 0;
      let uninheritedChildren = 0;
      const reconciledSpecs = (specs ?? []).map((spec) => {
        const inherits = spec?.unitIds === undefined;
        const requested = inherits ? parent.unitIds : spec.unitIds;
        const unitIds = reconcileAssignedUnits(requested, knownUnitIds);
        droppedUnits += countUnique(requested) - unitIds.length;
        if (inherits && unitIds.length === 0) uninheritedChildren += 1;
        return { ...spec, unitIds };
      });

      // ② 合同 / DAG 校验（包里的规则只有一份；非法输入一次性聚合 issue，不悄悄丢弃）。
      const validation = validateMissionDecomposition(reconciledSpecs);
      if (!validation.ok) {
        outcome.code = 'decompose-rejected';
        outcome.issues = validation.issues;
        return state;
      }

      // ③ 子任务真实 id 由本 manager 的 createId 生成（注入物化函数 —— 包不认识 id 从哪来）。
      const missionIds: Record<string, string> = {};
      for (const child of validation.plan.children) {
        missionIds[child.key] = this.createId('mission');
      }
      // 生成的 id 与既有任务撞车 = 拒绝（原子性：拆解绝不覆盖任何已存在的任务）。
      const existingIds = new Set(state.missions.map((mission) => mission.id));
      const collided = Object.values(missionIds).filter((id) => existingIds.has(id));
      if (collided.length > 0) {
        outcome.code = 'decompose-rejected';
        outcome.issues = [
          { code: 'duplicate-mission-id', key: null, detail: collided.join(', ') },
        ];
        return state;
      }

      // ④ 物化（纯函数）：终态 / 重复拆解 / id 映射非法都在包里判 —— 任一命中不出半棵树。
      const materialized = materializeMissionDecomposition({ parent, plan: validation.plan, missionIds, at });
      if (!materialized.ok) {
        outcome.code = 'decompose-rejected';
        outcome.issues = materialized.issues;
        return state;
      }

      // ⑤ 容量：按**子任务实际归属的副本**逐个检查（子任务可覆盖 instanceId）。
      //    与 createMission 同一口径：每副本上限、先丢终态历史腾位、在办任务一条不挤。
      const childrenByScope = new Map<string, MissionView[]>();
      for (const child of materialized.children) {
        const scope = scopeOf(child.instanceId);
        const bucket = childrenByScope.get(scope);
        if (bucket) bucket.push(child);
        else childrenByScope.set(scope, [child]);
      }
      let missions = state.missions;
      for (const [scope, children] of childrenByScope) {
        const scoped = filterInstanceScope(missions, scope);
        const kept = dropSettledMissions(scoped, this.maxMissions - children.length);
        if (kept.length + children.length > this.maxMissions) {
          outcome.code = 'limit-exceeded';
          return state;
        }
        missions = mergeScopedTrim(missions, scoped, kept);
      }
      // 父任务换新（带上拆解审计记录）—— 审计记录是父聚合验收门的权威依据，漏写它
      // 等于拆解白做（父门会退回 legacy 口径，跨副本子任务从此看不见）。
      // 父任务非终态（materialize 已拒终态），腾位裁剪不会丢它，按 id 原位替换。
      missions = missions.map((mission) => (mission.id === parent.id ? materialized.parent : mission));
      missions = [...missions, ...materialized.children];

      // ⑥ 单位占用投影：子任务先各占住指派名单里的单位（与指派同一口径 syncUnitMissions），
      //    随后**再用父任务同步一遍**（@since task_1796772010500_5）：父任务名单上的单位仍挂在父任务
      //    名下（unit.missionId 指向父任务）—— 已拆解的父任务只做聚合验收，但角色删除守卫与 HUD
      //    编组行说的是「还挂在这个总任务上」，不能被最后一个子任务抢走（UnitView.missionId 是单值）。
      //    子任务的 unitIds 照常带着这些单位（confirm / 指派读的是它）。
      //    任一步都没失败才走到这里 —— state 一次性换新，零半成品。
      const units = syncUnitMissions(
        materialized.children.reduce(syncUnitMissions, state.units),
        materialized.parent
      );

      outcome.parent = materialized.parent;
      outcome.children = materialized.children;
      outcome.droppedUnits = droppedUnits;
      outcome.uninheritedChildren = uninheritedChildren;
      return { ...state, missions, units };
    });

    const parent = outcome.parent;
    const children = outcome.children;
    if (!parent || !children) {
      this.reportRejection('mission.decompose', outcome.code ?? 'decompose-rejected', parentId);
      if (outcome.code === 'decompose-rejected') {
        this.notify('warn', `拆解被拒：${describeDecompositionIssues(outcome.issues ?? [])}`);
      } else {
        this.notify('warn', rejectionText(outcome.code ?? 'decompose-rejected', this.maxMissions));
      }
      return null;
    }
    this.notify(
      'info',
      `任务「${parent.title}」已拆解为 ${children.length} 个子任务，父任务收尾需全部子任务完成`
    );
    this.reportDroppedUnits(outcome.droppedUnits ?? 0);
    // 没传 units 却没继承到任何单位的子任务停在 draft（父任务自己没有可指派的单位，或它的单位都已不在
    // 战场上）—— 与 dropped_units 同一处播报。info 级：拆解本身成功了，warn 会被命令面当成拒绝证据。
    const uninherited = outcome.uninheritedChildren ?? 0;
    if (uninherited > 0) {
      this.notify(
        'info',
        `${uninherited} 个子任务没继承到单位（父任务没有可指派的单位），停在 draft 待指派`
      );
    }
    return { parent, children };
  }

  /**
   * **方案双轨派生**（@since task_1797187170991_66）—— 与 decomposeMission 同款的**独立写入路径**：
   *   双轨不是相位迁移（硬塞成 MissionAction 会把「派生」混进「相位机」），
   *   它一次要写父任务 + N 条轨道子任务 + 单位占用投影三样东西，且任何一步失败都必须整条作废。
   *
   * 与拆解的分工：拆解把一条任务拆成**有先后依赖**的子任务树；双轨把**同一份需求**派给
   *   **不同模型族**各解一遍（无依赖、要独立）。所以双轨的合同校验更严（agentKind 互异、
   *   铁条进合同），而依赖 DAG 那套用不上。
   *
   * 容量沿用 createMission / decomposeMission 的同一口径：每副本上限，先丢终态历史腾位
   *   （dropSettledMissions），腾不出就拒绝 —— 绝不为双轨挤掉任何副本的在办任务。
   */
  dualTrackMission(
    missionId: string,
    tracks: readonly DualTrackTrackSpec[],
    brief: MissionBrief
  ): DualTrackMissionOutcome {
    const outcome: {
      parent?: MissionView;
      children?: readonly MissionView[];
      record?: MissionDualTrackRecord;
      code?: MissionRejectionCode;
      issues?: readonly DualTrackIssue[];
    } = {};

    this.store.setState((state) => {
      const index = state.missions.findIndex((mission) => mission.id === missionId);
      if (index < 0) {
        outcome.code = 'not-found';
        return state;
      }
      const parent = state.missions[index];

      // ① 父任务状态：终态不改写历史；已经是双轨的不重复派生。
      if (isTerminalPhase(parent.phase)) {
        outcome.code = 'dualtrack-rejected';
        outcome.issues = [
          { code: 'parent-terminal', label: null, detail: `父任务已收尾（${parent.phase} 相位），不能再派生双轨` },
        ];
        return state;
      }
      if (getDualTrackRecord(parent.id)) {
        outcome.code = 'dualtrack-rejected';
        outcome.issues = [
          { code: 'parent-already-dualtracked', label: null, detail: '这条编组任务已经是双轨派生的，不能重复派生' },
        ];
        return state;
      }

      // ② 轨道校验（纯函数在 dualtrack.ts）：条数 / 标签唯一 / 角色在册 / **agentKind 两两互异**。
      const validation = validateDualTrackTracks(
        tracks,
        state.characters.map((character) => ({
          id: character.id,
          name: character.name,
          agentKind: character.agentKind ?? null,
        })),
        state.units.map((unit) => ({ id: unit.id, characterId: unit.characterId ?? null }))
      );
      if (!validation.ok) {
        outcome.code = 'dualtrack-rejected';
        outcome.issues = validation.issues;
        return state;
      }

      // ③ 共享方案 brief 四段必须齐全（双轨的「同一份需求」是可比对的前提）。
      const briefIssue = validateDualTrackBrief(brief);
      if (briefIssue) {
        outcome.code = 'dualtrack-rejected';
        outcome.issues = [briefIssue];
        return state;
      }

      // ④ 子任务真实 id 由本 manager 的 createId 生成；与既有任务撞车就换下一个（原子性：绝不覆盖）。
      const existingIds = new Set(state.missions.map((mission) => mission.id));
      const childIds: string[] = [];
      for (let index2 = 0; index2 < validation.tracks.length; index2 += 1) {
        let candidate = this.createId('mission');
        let attempts = 0;
        while (existingIds.has(candidate) && attempts < 16) {
          candidate = this.createId('mission');
          attempts += 1;
        }
        if (existingIds.has(candidate)) {
          outcome.code = 'dualtrack-rejected';
          outcome.issues = [
            { code: 'duplicate-mission-id', label: null, detail: `子任务 id 生成冲突（${candidate}）` },
          ];
          return state;
        }
        existingIds.add(candidate);
        childIds.push(candidate);
      }

      // ⑤ 容量：与 createMission 同一口径（每副本上限、先丢终态历史腾位、在办的一条不挤）。
      const scope = scopeOf(parent.instanceId);
      const scoped = filterInstanceScope(state.missions, scope);
      const kept = dropSettledMissions(scoped, this.maxMissions - childIds.length);
      if (kept.length + childIds.length > this.maxMissions) {
        outcome.code = 'limit-exceeded';
        return state;
      }

      // ⑥ 物化 N 条轨道子任务（纯函数：brief 标注与铁条在 dualtrack.ts 里加）。
      const at = this.now();
      const children = validation.tracks.map((track, trackIndex) =>
        createMissionView({
          id: childIds[trackIndex],
          title: `${parent.title}·${track.label}`,
          unitIds: track.unitIds,
          createdAt: at,
          brief: buildDualTrackBrief(brief, track.label),
          priority: parent.priority,
          instanceId: parent.instanceId ?? scope,
          // 父子关系挂上：父任务的收尾要等全部轨道进终态（@since task_1797194520324_7
          // 聚合验收门认已结算 = done / cancelled；legacy 口径按 parentId 判）。
          parentId: parent.id,
        })
      );

      // ⑦ 双轨元数据（轨道 + 互为 twin 的子任务 id 对）—— 进程内登记处（dualtrack.ts）。
      const record: MissionDualTrackRecord = {
        missionId: parent.id,
        tracks: validation.tracks.map((track, trackIndex) => ({
          ...track,
          taskId: childIds[trackIndex],
        })),
        twins: pairTwinTaskIds(childIds),
        createdAt: at,
      };

      // ⑧ 父任务留一条双轨检查点（durable 的履历线索：谁在哪条轨道上、跑的是哪个子任务）。
      const checkpoint = appendMissionCheckpoint(
        parent,
        `双轨派生：${record.tracks
          .map((track) => `${track.label}→${track.taskId}（${track.agentKind}）`)
          .join('、')}`,
        at
      );
      const nextParent = checkpoint.changed ? checkpoint.next : parent;

      let missions = mergeScopedTrim(state.missions, scoped, kept);
      missions = missions.map((mission) => (mission.id === nextParent.id ? nextParent : mission));
      missions = [...missions, ...children];

      // ⑨ 单位占用投影：与拆解同一口径 —— 子任务先各占住自己轨道上的单位，
      //    随后**再用父任务同步一遍**（父任务名单上的单位仍挂在父任务名下，
      //    `unit.missionId` 是单值，子任务抢不走父任务已经在管的那几个）。
      const units = syncUnitMissions(
        children.reduce(syncUnitMissions, state.units),
        nextParent
      );

      outcome.parent = nextParent;
      outcome.children = children;
      outcome.record = record;
      return { ...state, missions, units };
    });

    if (!outcome.parent || !outcome.children || !outcome.record) {
      const code = outcome.code ?? 'dualtrack-rejected';
      this.reportRejection('mission.dualtrack', code, missionId);
      if (code === 'dualtrack-rejected') {
        this.notify('warn', `双轨派生被拒：${describeDualTrackIssues(outcome.issues ?? [])}`);
      } else {
        this.notify('warn', rejectionText(code, this.maxMissions));
      }
      return { ok: false, code, ...(outcome.issues ? { issues: outcome.issues } : {}) };
    }

    registerDualTrackRecord(outcome.record);
    this.notify(
      'info',
      `任务「${outcome.parent.title}」已派生 ${outcome.children.length} 条双轨：${outcome.record.tracks
        .map((track) => `${track.label}（${track.agentKind}）`)
        .join('、')}`
    );
    return {
      ok: true,
      parent: outcome.parent,
      children: outcome.children,
      record: outcome.record,
    };
  }

  /**
   * 追加一条检查点（@since v3.38，task_077）—— 与其它命令不同：**全程静默**（不发 Notice）。
   *
   * 为什么不走 commit(actions)：checkpoint 不改相位（既不是迁移也不是回退），
   * 硬塞成一种 MissionAction 会把"记账"混进"相位机"里、把终态拒绝与相位拒绝搅成一锅。
   * 这里单独一条写入路径：找任务 → 交给 machine.ts 的 appendMissionCheckpoint 裁决
   * （终态拒绝在那里判，这一条只管写库）。
   *
   * 只改 missions，不碰 units：相位没变 → 单位占用关系不变（syncUnitMissions 无事可做）。
   */
  checkpointMission(missionId: string, note: string): MissionView | null {
    const trimmed = note.trim();
    if (trimmed.length === 0) {
      this.reportRejection('mission.checkpoint', 'empty-note', missionId);
      return null; // 空 note 不记账（静默丢弃）
    }

    const outcome: { mission?: MissionView } = {};
    this.store.setState((state) => {
      const index = state.missions.findIndex((mission) => mission.id === missionId);
      if (index < 0) return state; // 任务不存在：静默（不打扰）
      const step = appendMissionCheckpoint(state.missions[index], trimmed, this.now());
      if (step.error || !step.changed) return state; // 终态：静默拒绝
      const missions = state.missions.slice();
      missions[index] = step.next;
      outcome.mission = step.next;
      return { ...state, missions };
    });
    if (!outcome.mission) {
      // 没记上：任务不在，或已终态（对人静默 —— 但缺口账本要知道）。
      const existing = this.store.getState().missions.find((mission) => mission.id === missionId);
      this.reportRejection('mission.checkpoint', existing ? 'illegal-transition' : 'not-found', missionId);
    }
    return outcome.mission ?? null;
  }

  /**
   * 标题回写（@since v3.11，task_155）—— 与 checkpoint 同款：**单独一条写入路径**，
   * 不走 commit(actions)（改标题不是相位迁移，硬塞成一种 MissionAction 会把两件事搅成一锅）。
   *
   * 只改 missions，不碰 units：相位没变 → 单位占用关系不变（syncUnitMissions 无事可做）。
   * 终态拒绝与空标题拒绝都在 machine.ts 的 renameMission 里判（相位裁决只有一份）。
   *
   * ★ 只改**占位**标题：标题已经是人给的那条（如外部 agent 用 MCP 建的任务单），
   *   不许被 worker 的首行覆盖 —— 回写是"补上缺的标题"，不是"改标题"。
   */
  applyGeneratedTitle(missionId: string, title: string): MissionView | null {
    const outcome: { mission?: MissionView } = {};
    this.store.setState((state) => {
      const index = state.missions.findIndex((mission) => mission.id === missionId);
      if (index < 0) return state; // 任务不存在：静默（不打扰）
      const current = state.missions[index];
      if (current.title !== MISSION_TITLE_PENDING) return state; // 标题不是占位：不许覆盖
      const step = renameMission(current, title);
      if (step.error || !step.changed) return state; // 终态 / 空标题 / 同值：静默拒绝
      const missions = state.missions.slice();
      missions[index] = step.next;
      outcome.mission = step.next;
      return { ...state, missions };
    });
    return outcome.mission ?? null;
  }

  /* ── 有序任务管线（@since task_1798220727984_47）────────────────────────
   *
   * 分层：判据全在 ./mission-pipeline.ts（纯函数），本层只取事实（mission 相位）
   * 跑动作（decideMission / 写回注册表）。激活走**正常 confirm 路径** ——
   * WIP 闸 / 依赖门 / 超预算停显确认一道不少（管线是编排层，不是旁路）。
   * 触发：终态迁移后（onMissionTerminal 扫描）+ 显式 advance（工具面）。
   */

  createPipeline(input: MissionPipelineCreateInput): MissionPipelineCreateOutcome {
    const known = new Set(this.store.getState().missions.map((mission) => mission.id));
    const decision = missionPipelineCreateDecision({
      missionIds: input.missionIds,
      knownMissionIds: known,
    });
    if (!decision.ok) {
      this.reportRejection('mission.pipeline-create', 'pipeline-rejected', null);
      this.notify(
        'warn',
        `建管线被拒：${decision.issues.join('；')}（单管线上限 ${MAX_PIPELINE_SEGMENTS} 段）`
      );
      return { ok: false, code: 'pipeline-rejected', issues: decision.issues };
    }
    if (this.pipelines.length >= MAX_PIPELINES) {
      this.reportRejection('mission.pipeline-create', 'pipeline-rejected', null);
      this.notify('warn', `建管线被拒：管线总数已达上限 ${MAX_PIPELINES} 条（先收掉旧管线再排新的）`);
      return {
        ok: false,
        code: 'pipeline-limit-reached',
        issues: [`管线总数已达上限 ${MAX_PIPELINES} 条（先收掉旧管线再排新的）`],
      };
    }
    const now = this.now();
    const pipeline: MissionPipeline = {
      id: this.createId('pipeline'),
      ...(input.title !== undefined && input.title.trim().length > 0
        ? { title: input.title.trim() }
        : {}),
      segments: decision.segments,
      createdAt: now,
      updatedAt: now,
    };
    // 不可变纪律：整份换新数组（引用比较是落盘脏检查的依据）。
    this.pipelines = [...this.pipelines, pipeline];
    this.signalPipelineChange();
    return { ok: true, pipeline };
  }

  listPipelines(): readonly MissionPipeline[] {
    return this.pipelines;
  }

  getPipeline(pipelineId: string): MissionPipeline | null {
    return this.pipelines.find((pipeline) => pipeline.id === pipelineId) ?? null;
  }

  advancePipeline(
    pipelineId: string,
    options?: {
      readonly runActivation?: (missionId: string) => MissionView | null;
    }
  ): MissionPipeline | null {
    const pipeline = this.getPipeline(pipelineId);
    if (!pipeline) {
      this.reportRejection('mission.pipeline-advance', 'pipeline-not-found', pipelineId);
      this.notify('warn', `管线 ${pipelineId} 不存在（stratix_pipeline_query 可查现存清单）`);
      return null;
    }
    return this.runPipelineAdvance(pipeline, options?.runActivation);
  }

  exportPipelines(): readonly MissionPipeline[] {
    return this.pipelines;
  }

  importPipelines(pipelines: readonly MissionPipeline[]): number {
    // 整份替换（恢复语义）；档案里的形状已由快照侧宽容解析保证（单条脏数据整条丢弃）。
    this.pipelines = [...pipelines];
    this.signalPipelineChange();
    return this.pipelines.length;
  }

  /**
   * 推进一条管线（归约 → 激活 → 写回）。**幂等可重入**：stalled（无事可做）原样返回，
   * 重复调用不重复 confirm、不重复写 updatedAt。
   *
   * @param runActivation 激活动作的执行点；缺省 = this.decideMission(accept) ——
   *   依赖门 / WIP 闸 / 超预算停显确认全在那条路上（管线永不绕闸）。
   * @param pipelineWip 段激活**之前**的在制闸预读范围（null = 不预读，照常激活）——
   *   只用于拒绝 Notice 里点名管线身份（「管线 X 的第 N 段」），判据零重复。
   */
  private runPipelineAdvance(
    pipeline: MissionPipeline,
    runActivation?: (missionId: string) => MissionView | null,
    pipelineWip: { readonly scope: string } | null = null
  ): MissionPipeline {
    const missions = this.store.getState().missions;
    const phaseOf = (missionId: string): MissionView['phase'] | undefined =>
      missions.find((mission) => mission.id === missionId)?.phase;
    const outcome = missionPipelineAdvance(pipeline, phaseOf);
    if (!outcome.ok) return pipeline;
    const changed = outcome.pipeline !== pipeline;
    const activation =
      runActivation ?? ((missionId: string) => this.decideMission(missionId, 'accept'));

    for (const missionId of outcome.toActivate) {
      // 闸预读只在「闸在位」时算一次（Notice 点名用；判定本身零重复 —— 真闸在 decideMission 里）。
      let wipNote = '';
      if (pipelineWip) {
        const resolved = this.pipelineWipLimitReader?.(pipelineWip.scope) ?? null;
        if (typeof resolved === 'number' && Number.isFinite(resolved) && resolved >= 0) {
          wipNote = `（在制上限 ${resolved}）`;
        }
      }
      const segmentIndex = pipeline.segments.findIndex(
        (segment) => segment.missionId === missionId
      );
      const accepted = activation(missionId);
      if (!accepted) {
        // 激活被拒（WIP 满 / 依赖未满足等）：**不改归约结果** —— 段保持 active（轮到它了），
        // 下一次推进（终态扫描 / 显式 advance）自然重试同一段（SPEC 钉 ③ 的重试语义）。
        this.notify(
          'info',
          `管线「${pipeline.title ?? pipeline.id}」第 ${segmentIndex + 1} 段（${missionId}）暂未激活` +
            `${wipNote}：confirm 被拒（在制满载或依赖未满足），保持待重试 —— 收尾或叫停一条在办任务后重试`
        );
        continue;
      }
      this.notify(
        'info',
        `管线「${pipeline.title ?? pipeline.id}」第 ${segmentIndex + 1} 段（${missionId}）已激活（走正常确认路径）`
      );
    }

    // 写回：段集合实质变化（归约改了段）才换引用 + 盖 updatedAt；幂等重入零写入。
    if (changed) {
      const stamped: MissionPipeline = { ...outcome.pipeline, updatedAt: this.now() };
      this.pipelines = this.pipelines.map((item) => (item.id === stamped.id ? stamped : item));
      this.signalPipelineChange();
      return stamped;
    }
    return outcome.pipeline;
  }

  /**
   * 管线注册表的**变更信号**（旁路，@since task_1798220727984_47）：落盘件靠它把管线段
   *   写进快照 —— 管线不经 store（广播面零变化），store 订阅看不见，必须旁路点名。
   * 回调抛错不影响调用方回执（与台账写口同一纪律：最坏后果是快照晚一轮带上它）。
   */
  private signalPipelineChange(): void {
    try {
      getPipelineChangeListener()?.();
    } catch {
      // 静默：信号是尽力而为，管线事实已在注册表里。
    }
  }

  /**
   * **终态迁移扫描**（@since task_1798220727984_47）：一条编组任务刚进终态时，
   *   扫挂了它的管线跑推进 —— done 段收尾 + 下一段自动激活。
   *
   * why 挂在 commit 的 enteringTerminal 之后（同步、同拍）：管线激活的语义就是
   *   「前段收尾的那一拍接续」，异步队列会丢拍（连续两段瞬间完成时）；
   *   推进本身幂等可重入，读路径再兜底也不冲突。
   * why 传 scope：管线不挂实例（段跨实例合法 —— 排计划的人自己负责），
   *   在制上限按**当时活跃实例**取（与 confirm 闸同一读口口径）。
   */
  private onMissionTerminal(missionId: string): void {
    if (this.pipelines.length === 0) return;
    const scope = scopeOf(this.store.getState().activeInstanceId);
    for (const pipeline of this.pipelines) {
      // 只碰与这条终态单相关的管线（段里挂着它）—— 其余管线零打扰
      // （幂等归约本就无事可做，但省掉无关管线的归约开销是热路径上的实打实的节约）。
      const touches = pipeline.segments.some((segment) => segment.missionId === missionId);
      if (!touches) continue;
      this.runPipelineAdvance(pipeline, undefined, { scope });
    }
  }

  /**
   * 一次写入跑完整串动作：**原子**——中途任一动作非法就整条作废，不留半截状态被广播出去。
   * assign 动作先对账未知单位；实质未变（引用相同）时返回原 state，store 自然跳过广播。
   *
   * @since v3.39（task_078）两处扩展：
   *   - **confirm 守门**：动作串里含 accept 时，先查依赖是否满足（findMissingDependencies）；
   *     不满足则整条作废（不改相位、不写库、不广播），并把"还差哪几个"带出去给 Notice 用。
   *   - **解锁调度**：动作把任务推进终态时，算一遍"刚刚解锁"的下游任务（collectNewlyUnlocked）。
   */
  private commit(missionId: string, actions: readonly MissionAction[]): CommitResult {
    const outcome: {
      mission?: MissionView;
      code?: MissionRejectionCode;
      droppedUnits?: number;
      missing?: string[];
      incomplete?: readonly string[];
      issues?: readonly MissionDecompositionIssue[];
      unlocked?: MissionView[];
      /** 终态迁移落地的事实采集（收尾台账上报用，@since task_1797631872009_1）。 */
      settled?: MissionSettlementRecord;
      /** 终态迁移落地的事实采集（归档追加用，@since task_1798562255951_13）。 */
      archived?: MissionArchiveEntry;
    } = {};

    this.store.setState((state) => {
      const index = state.missions.findIndex((mission) => mission.id === missionId);
      if (index < 0) {
        outcome.code = 'not-found';
        return state;
      }
      const knownUnitIds = state.units.map((unit) => unit.id);
      let droppedUnits = 0;
      let next = state.missions[index];

      for (const raw of actions) {
        let action = raw;
        if (raw.type === 'assign') {
          const unitIds = reconcileAssignedUnits(raw.unitIds, knownUnitIds);
          droppedUnits += countUnique(raw.unitIds) - unitIds.length;
          action = { type: 'assign', unitIds };
        }
        const step = applyMissionAction(next, action);
        if (step.error) {
          outcome.code = step.error;
          return state;
        }
        next = step.next;
      }

      // 依赖守门：只在 accept 上守（reject / cancel 永远允许 —— 前置没满足时用户最需要的是能撤掉）。
      // 放在相位裁决**之后**：相位都不合法时说"这一步不可执行"更贴切，
      // 只有"这一步本来能做、但前置还没收尾"才说依赖未满足（两句话各说各的更让人困惑）。
      if (actions.some((action) => action.type === 'decide' && action.decision === 'accept')) {
        const missing = findMissingDependencies(next, state.missions);
        if (missing.length > 0) {
          outcome.code = 'dependencies-unmet';
          outcome.missing = missing;
          return state;
        }
      }

      // 父任务聚合验收门（@since task_201_02）：complete 把任务推进 done 前，用包里的
      // evaluateParentMissionCompletion 判定子任务是否全部收尾 —— 带拆解审计记录的父任务
      // 按记录权威判定（含跨副本子任务、记录声明但缺失的 child），无记录的 legacy 父任务
      // 按「同 instance + parentId」口径；无子任务的 mission 恒放行（既有行为不变）。
      // @since task_1797194520324_7 换吃 machine.ts 的**已结算裁决版**：子任务进终态
      // （done / cancelled）即视为已结算，不再挡父门 —— cancelled 是合法终态（叫停 ≠ 还在办），
      // 与 §2.57 双轨合成前提同一份口径；此前「只剩 cancelled 挡门」会让已成功合成的双轨父任务
      // 永远卡在 running 收不了尾。审计记录声明但 missions 里**缺失**的 child 仍挡门（不"看不见就放行"）。
      // @since task_1797652285353_5 收敛语义下沉回包函数：cancelled 结算 + supersededBy 回挂链
      // 都由包函数裁决，本裁决版只剩收尾台账兜底；读回面（stratix_mission_status 的 aggregation）
      // 也吃同一个函数 —— 读回与关单完全同源。
      // 放在相位裁决**之后**：非法迁移（draft 上 complete 等）仍按 illegal-transition 说话，
      // 优先级不变；叫停（cancel）不守这道门 —— 收不了尾也得能撤。
      // @since task_1797829722931_18 收割收尾（harvest-complete）同守这道门：收割同样把
      //   编组任务推进 done，子任务没收尾的照样不许空关 —— 与 complete 一份口径。
      if (
        actions.some(
          (action) => action.type === 'complete' || action.type === 'harvest-complete'
        )
      ) {
        const decision = evaluateParentMissionCompletionWithSettlementRuling(
          next,
          state.missions,
          // 构造参数注入的收尾台账优先；缺省（undefined）时裁决版自己问模块级登记处。
          this.settlementLedger
        );
        if (!decision.allowed) {
          outcome.code = 'children-incomplete';
          outcome.incomplete = decision.incompleteChildIds;
          return state;
        }
      }

      if (next === state.missions[index]) return state;

      // ★ 终态迁移 = 这条**移到名册末尾**（终态历史按「收尾先后」排队，不按「创建先后」）。
      // why：名册有上限（MAX_MISSIONS，广播体积铁律），腾位子时丢的是**最靠前的终态条**
      //   （dropSettledMissions 从头扫、丢最靠前的那条）—— 名册原本是创建序，
      //   于是「创建得早、今天才关单」的旧单排在最前，**下一个建单就把它挤掉**：
      //   关单回执里的 poll 建议当场自打脸（真机证据 2026-12-14 00:54，mission_1796617749605_97
      //   / mission_1796696777398_10：关单成功后 stratix_mission_status 立刻回 mission_not_found）。
      //   改成「进终态即移尾」后，终态段按收尾先后排队 ⇒ 被挤掉的是**最早收尾**的那条，
      //   刚关的单留到最后一格 —— poll 建议成立，淘汰语义也从「创建先后」纠正成「收尾先后」。
      //   不影响别的读口：mission_status 列表模式按 createdAt 倒序自己排（src/stratix-gateway/mcp/tools/mission.ts），
      //   HUD 的任务下拉按标题排、命令面板只挑在办相位 —— 都不吃名册原序。
      const enteringTerminal =
        isTerminalPhase(next.phase) && !isTerminalPhase(state.missions[index].phase);
      const missions = enteringTerminal
        ? [...state.missions.slice(0, index), ...state.missions.slice(index + 1), next]
        : (() => {
            const copy = state.missions.slice();
            copy[index] = next;
            return copy;
          })();
      outcome.mission = next;
      outcome.droppedUnits = droppedUnits;
      // 解锁调度：只在"刚刚进终态"这一次迁移上算（重复取消等无实质变更的路径不重复算）。
      if (enteringTerminal) {
        outcome.unlocked = collectNewlyUnlocked(state.missions, missions, missionId);
        // 收尾台账上报的**事实采集**（@since task_1797631872009_1）：终态迁移落地的这一拍记下
        // id / 相位 / 收尾时刻；写口在 setState 返回之后调用（登记的落盘实现可能做 IO，
        // 不许塞进 store 的归并函数里 —— 归并必须保持纯函数纪律）。
        outcome.settled = {
          missionId,
          // enteringTerminal 已保证终态（done / cancelled）—— 词表是 isTerminalPhase 同一份。
          phase: next.phase as MissionSettlementRecord['phase'],
          settledAt: this.now(),
        };
        // 归档事实的**采集**（@since task_1798562255951_13）：与收尾台账**同一拍**把名册条目上
        //   「被挤出后会彻底丢掉的那半」抄成一条归档条目（title / brief 建单值 / unitIds /
        //   dependsOn / parentId / createdAt）—— 写口同样在 setState 返回之后调用（不许塞进
        //   store 的归并函数里：归并必须保持纯函数纪律）。
        // why 与收尾台账同拍：两条留痕记的是**同一次终态迁移** —— 分两拍会留下「台账有、归档没有」
        //   的半截现场（查询面就会出现一条查得到相位、查不到标题的怪条目）。
        outcome.archived = buildMissionArchiveEntry(
          next,
          next.phase as MissionArchiveEntry['phase'],
          outcome.settled.settledAt
        );
      }
      return { ...state, missions, units: syncUnitMissions(state.units, next) };
    });

    // 收尾台账上报（@since task_1797631872009_1）：终态迁移**成功落地**才记（被拒的迁移没有
    // 收尾事实可记）。写口是旁路：core 不 await、不重试、写口抛错不影响本次命令的回执
    // （台账是留痕，不是事务的一部分 —— 与命令总线「失败转 Notice、不抛异常」同一纪律）。
    if (outcome.settled) {
      const settlementLedger = this.settlementLedger ?? getMissionSettlementLedger();
      if (settlementLedger) {
        try {
          settlementLedger.record(outcome.settled);
        } catch {
          // 台账写失败不挡命令结果 —— 收尾事实已在 store 里；台账缺这一条的最坏后果是
          // 「该子任务被挤出后父门不放行」（fail closed），不会产生假放行。
        }
      }
    }

    // 归档追加（@since task_1798562255951_13）：终态迁移落地的**同一拍**把名册条目追加归档
    //   （<dataDir>/mission-archive.jsonl，只追加）—— 补上被名册挤出后彻底丢掉的那半。
    // 纪律与收尾台账同款：旁路留痕 —— 不 await、不重试、写口抛错不挡命令结果。
    // why 绝不进裁决路径：归档面是**纯只读旁路**，读回与关单不同源（关单读的是收尾台账）；
    //   归档写失败的最坏后果只是「这条挤出后查不到标题」，不会产生假放行。
    if (outcome.archived) {
      const archive = getMissionArchive();
      if (archive) {
        try {
          archive.record(outcome.archived);
        } catch {
          // 归档写失败不挡命令结果 —— 相位与收尾事实都已在 store / 台账里。
        }
      }
    }

    // **管线终态扫描**（@since task_1798220727984_47）：enteringTerminal 落地的那一拍同步级联
    //   （挂了这条单的管线：done 段收尾 + 下一段激活）。写回管线注册表（this.pipelines）不经
    //   store —— 广播面零变化；激活走 decideMission 正常 confirm 路径，其自身 setState 在
    //   本次 commit 之后发生（嵌套调用安全：外层归并已返回，不重入同一个归并函数）。
    if (outcome.settled) {
      this.onMissionTerminal(missionId);
    }

    if (!outcome.mission) {
      return {
        ok: false,
        code: outcome.code ?? 'illegal-transition',
        ...(outcome.missing ? { missing: outcome.missing } : {}),
        ...(outcome.incomplete ? { incomplete: outcome.incomplete } : {}),
        ...(outcome.issues ? { issues: outcome.issues } : {}),
      };
    }
    return {
      ok: true,
      mission: outcome.mission,
      droppedUnits: outcome.droppedUnits ?? 0,
      unlocked: outcome.unlocked ?? [],
    };
  }

  /**
   * 统一出口：把 commit 的结果变成"返回值 + Notice"。
   * 用户点了没反应是最伤的一种体验 —— 每种被拒都给出人话原因，绝不静默丢弃。
   */
  private finish(
    result: CommitResult,
    decision?: ConfirmDecision,
    command = 'mission.unknown',
    missionId: string | null = null
  ): MissionView | null {
    if (!result.ok) {
      this.reportRejection(command, result.code, missionId);
      if (result.code === 'dependencies-unmet') {
        this.notify('warn', `依赖未满足：还差 ${this.describeMissing(result.missing ?? [])}`);
        return null;
      }
      if (result.code === 'children-incomplete') {
        // 聚合验收未过：人要看得懂"哪几个还没完"（标题 + 短码，与依赖未满足同一口径）。
        const incomplete = result.incomplete ?? [];
        this.notify(
          'warn',
          `聚合验收未过：还有 ${incomplete.length} 个子任务未完成（${this.describeMissing(incomplete)}）`
        );
        return null;
      }
      if (result.code === 'decompose-rejected') {
        this.notify('warn', `拆解被拒：${describeDecompositionIssues(result.issues ?? [])}`);
        return null;
      }
      this.notify('warn', rejectionText(result.code, this.maxMissions));
      return null;
    }
    const { mission } = result;
    if (decision === 'accept' && mission.phase === 'running') {
      this.notify('info', `已接单「${mission.title}」，开始执行`);
    } else if (decision === 'accept' && mission.phase === 'confirmed') {
      this.notify('warn', `任务「${mission.title}」预估 token 超阈值，等待显式确认后开工`);
    } else if (decision === 'reject') this.notify('warn', `已拒绝任务「${mission.title}」`);
    this.reportDroppedUnits(result.droppedUnits);
    this.reportUnlocked(result.unlocked);
    return mission;
  }

  /**
   * 报出"还差哪几个依赖"（@since v3.39，task_078）—— 标题 + 短码。
   * why 要标题：依赖 id 是机器串，用户看得懂的是"还差加固城墙"；短码兜底对齐。
   */
  private describeMissing(missing: readonly string[]): string {
    if (missing.length === 0) return '前置任务';
    const byId = new Map(this.store.getState().missions.map((m) => [m.id, m]));
    return missing
      .map((id) => {
        const title = byId.get(id)?.title;
        const short = shortMissionId(id);
        return title ? `${title}（${short}）` : short;
      })
      .join('、');
  }

  /**
   * 解锁播报（@since v3.39，task_078）—— 前置收尾后告诉用户"这条现在可以确认了"。
   *
   * 为什么只播报 **pending** 的下游任务：解锁 = 允许确认，而只有 pending 的任务正等着被确认
   * （draft 还没指派人，播报它等于噪音）。**不自动确认** —— 解锁只是"允许"，
   * 人 / agent 仍需显式推进（自动确认会让"谁点的确认"这件事失去意义）。
   *
   * 多条一起解锁时合成**一条** Notice：一次广播里刷 N 条通知会盖掉别的消息（通知队列有上限）。
   */
  private reportUnlocked(unlocked: readonly MissionView[]): void {
    const actionable = unlocked.filter((mission) => mission.phase === 'pending');
    if (actionable.length === 0) return;
    const names = actionable.map((mission) => `「${mission.title}」`).join('、');
    this.notify(
      'info',
      actionable.length === 1
        ? `任务${names}的前置已满足，可确认`
        : `${actionable.length} 条任务的前置已满足：${names}`,
    );
  }

  private reportDroppedUnits(dropped: number): void {
    if (dropped > 0) this.notify('warn', `已忽略 ${dropped} 个不存在的单位（可能刚刚离线）`);
  }

  /**
   * 拒绝上报（mission_1796653799589_22 K3）：只发结构化事实（命令 / 码 / 目标 id / 活跃实例），不发正文；
   * 没注端口 = 不上报。对人的 Notice 照旧走 notify。
   */
  private reportRejection(command: string, code: string, targetId: string | null): void {
    this.onRejection?.({
      command,
      code,
      targetId,
      instanceId: this.store.getState().activeInstanceId ?? null,
    });
  }

  private notify(level: NoticeLevel, text: string): void {
    const at = this.now();
    this.store.pushNotice({
      id: this.createId('notice'),
      level,
      text,
      createdAt: at,
      expiresAt: at + NOTICE_TTL_MS,
    });
  }
}

/** 去重后的入参个数（用于"忽略了几个未知单位"的口径，与是否截断无关）。 */
function countUnique(unitIds: readonly string[]): number {
  return new Set(unitIds.filter((id) => id.length > 0)).size;
}

/**
 * 拆解结构化 issue → 人话（@since task_201_02）。一次拆解可能同时踩多条非法
 * （数量不对 + 依赖成环……），逐条翻出来一次说全，不让人修一条再撞下一条。
 * id 映射类 issue 正常情况下到不了这里（真实 id 由 manager 生成）——留着兜底，
 * 出现即意味着上游 id 注入出了 bug，文案按"内部错误"说话。
 */
function decompositionIssueText(issue: MissionDecompositionIssue): string {
  const key = issue.key ? `（${issue.key}）` : '';
  const detail = issue.detail ? `：${issue.detail}` : '';
  switch (issue.code) {
    case 'parent-terminal':
      return `父任务已收尾（${issue.detail ?? ''}），不能再拆`;
    case 'parent-already-decomposed':
      return '任务已拆解过，不能重复拆解';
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

/** 拆解 issue 列表 → 一条 Notice 文案（列表为空时给兜底说法，绝不静默无解释）。 */
function describeDecompositionIssues(issues: readonly MissionDecompositionIssue[]): string {
  if (issues.length === 0) return '拆解计划不合法';
  return issues.map(decompositionIssueText).join('；');
}

/**
 * 双轨 issue 列表 → 一条 Notice 文案（@since task_1797187170991_66）。
 *
 * why 逐条说清「哪条轨道、因为什么」：双轨的拒绝多半是**某一条轨道**的问题
 *   （角色没绑 agent、agentKind 撞车），笼统说「双轨派生被拒」等于让人自己猜。
 */
function describeDualTrackIssues(issues: readonly DualTrackIssue[]): string {
  if (issues.length === 0) return '双轨派生计划不合法';
  return issues
    .map((issue) => {
      const label = issue.label ? `（轨道「${issue.label}」）` : '';
      return `${issue.label ? label : ''}${issue.detail}`;
    })
    .join('；');
}

/** 被拒原因的人话表述。用户点了没反应是最伤的一种体验 —— 每种被拒都必须有说法。 */
function rejectionText(code: MissionRejectionCode, maxMissions: number): string {
  switch (code) {
    case 'not-found':
      return '任务不存在';
    case 'empty-title':
      return '任务标题不能为空';
    case 'limit-exceeded':
      return `任务数已达上限（${maxMissions}），请先收尾再发起新任务`;
    case 'illegal-transition':
      return '当前状态下这一步不可执行（可能已经确认过或已经收尾）';
    case 'dependencies-unmet':
      // 具体缺哪几个由 finish() 单独播报（要带标题 + 短码），这里只兜底。
      return '依赖未满足：前置任务还没收尾';
    case 'children-incomplete':
      // 具体哪几个由 finish() 单独播报（标题 + 短码），这里只兜底。
      return '聚合验收未过：还有子任务未完成';
    case 'decompose-rejected':
      // 结构化 issue 列表由调用处拼好播报，这里只兜底。
      return '拆解被拒：计划不合法或父任务当前状态不允许';
    case 'dualtrack-rejected':
      // 结构化 issue 列表由调用处拼好播报，这里只兜底。
      return '双轨派生被拒：轨道计划不合法或父任务当前状态不允许';
    case 'requirement-gate-not-passed':
      return '需求门未通过：需求澄清或需求对照还没有通过的裁定，不能关单';
    case 'delivery-off-master':
      // 具体哪几条越线由 noteDeliveryLineage 单独播报（任务 id ↔ commit），这里只兜底。
      return '交付血统未过：编组任务里有含代码改动的交付不在 master 血统上，不能关单';
    case 'withdraw-mount-not-settled':
      // 具体哪几条挂载由 withdrawMissionConfirmation 单独播报（任务 id + 状态），这里只兜底。
      return '确认撤回未过：编组任务名下还有未结算的挂载任务，先收尾或叫停它们再撤';
    case 'mission-wip-limit-reached':
      // 具体占用数字由 decideMission 守卫单独播报（count/limit + 占用者短码），这里只兜底。
      return '在制名额已满：请先收尾或叫停一条在办任务，再确认新任务';
    case 'pipeline-rejected':
      // 结构化 issue 列表由 createPipeline 单独播报（逐条原因），这里只兜底。
      return '建管线被拒：计划不合法（空表 / 超长 / 含不在册的编组任务）';
    case 'pipeline-not-found':
      return '管线不存在（可能已被挤出或 id 有误）';
  }
}

export function createMissionManager(options: MissionManagerOptions = {}): MissionManager {
  return new Manager(options);
}
