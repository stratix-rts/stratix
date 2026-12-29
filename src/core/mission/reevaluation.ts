/**
 * 文件职责：**编组任务「交付血统重评」的判据表**（纯逻辑，零 IO）——
 *   回答「这条待复核的编组任务，现在能不能自动关单」。
 *
 * 背景（mission_1797332780639_117，2026-12-15 实证；R3 实现 @since mission_1797347877314_48）：
 *   交付任务 completed 那一刻编组任务落 `awaiting_review` 并记一条「交付不在 master 血统」的检查点；
 *   父会话随后合并 push 进 master —— 但**没有任何时机自动重评** ⇒ 这条单永远停在待复核，
 *   只能人工 `stratix_mission_complete`。
 *
 * 分层（与 lineage.ts 同款纪律）：
 *   - 本文件 = **判据表**：每一道门的判定都是纯函数（输入事实 ⇒ 结论），
 *     manager.ts 只负责**取事实**（读状态、问守门、跑探针）与**执行动作**（留痕、受控推进）；
 *   - 门禁**不被绕过**：自动关单走的是 `completeMission`（与 `stratix_mission_complete` 同一条相位机），
 *     需求门与血统门在里面**再跑一遍** —— 本文件只决定「要不要去跑那两条门」。
 *
 * 禁止事项：
 *   1. 在本文件跑 git / spawn / 读文件 —— 零 IO（core 铁律）；
 *   2. 在本文件改相位词表 —— 「不新增任务相位取值」：关单落点仍是既有的 `done`，
 *     中间态仍是既有的 `awaiting_review`；
 *   3. 把「判不了」说成「过了」—— 探针判不了（unknown）一律不关单（不猜、不误关）。
 *
 * 证据源两路（@since task_1798560256867_5 · mission_1798560228574_3）：
 *   - 守门证据（主路）：onMaster / externalHomes / assetLandings —— 来自服务侧内存台账 + 探针；
 *   - **收割回执证据**（兜底路的追加源）：守门零证据（台账重启失忆 / 任务离场）时，追查
 *     delivery-merges-audit.jsonl 的 merged 回执，合并提交经复核探针判图可达才算证据
 *     （decideMergeReceiptFallback）。两路都没有 ⇒ 维持 no-auditable-merge-evidence。
 *
 * @since mission_1797356576012_7 · R4
 */

import { isTerminalTaskStatus, matchesPathPrefix } from '@stratix-rts/task-engine';

import { DOCS_LINE_LINEAGE_REF } from '../dispatch/target-repo';
import type { CharacterTask } from '../types';

import {
  describeLineageViolation,
  getMissionMergeCommitProbe,
  type MissionLineageOnMaster,
  type MissionLineageProbe,
  type MissionLineageVerdict,
  type MissionLineageViolation,
} from './lineage';
import {
  describeMergeReceiptEvidence,
  type MissionDeliveryMergeReceipt,
  type MissionDeliveryMergeReceiptEvidence,
} from './merge-receipts';
import type { MissionExternalHomeEvidence } from './settlement';

/**
 * **血统重评的结局码**（@since mission_1797347877314_48 · R3；R4 补 `tasks-not-settled`）——
 *   一次重评的结论（机器可判）。
 *
 * why 分这么细：读路径上的重评**大部分时候什么都不做**（没卡在血统上 / 探针还没翻 /
 *   别的门没过）—— 只有一个码能说清「为什么没关」，事后排查才不用猜。
 *
 * 注意：这是**结局码**，不是**任务相位**（相位词表不动 —— 见文件头禁止事项第 2 条）。
 */
export type MissionLineageReevaluationCode =
  /** 已并回 ⇒ 受控推进 awaiting_review → done（自动关单成功）。 */
  | 'auto-closed'
  /** 编组任务不存在。 */
  | 'not-found'
  /** 不在待复核相位（其它相位一律不碰）。 */
  | 'not-awaiting-review'
  /** 没有血统检查点 —— 这条任务不是卡在血统上（不该自动推进）。 */
  | 'no-lineage-checkpoint'
  /**
   * **名下还有角色任务没结算**（@since mission_1797356576012_7 · R4）——
   *   「编组任务名下全部任务终态」是自动关单的第一条判据（SPEC 口径）。
   *
   * why 要单列一个码：R3 只认「相位是 awaiting_review」，而 `settle` 迁移**不看名下任务** ——
   *   每有一个角色任务 completed 就会落一次 awaiting_review（见 task-service 的
   *   `settleMissionFromTaskReport`）⇒ 名下还有兄弟任务在跑时，相位也已经是 awaiting_review。
   *   那时自动关单 = 把还在跑的那批活一起关掉 ⇒ 必须挡住。
   */
  | 'tasks-not-settled'
  /** 有别的未过检查点（需求门 / 人工评审 / 角色任务失败……）—— 行为完全不变。 */
  | 'other-checkpoint-open'
  /** 本进程没有血统守门（无探针 / 判不了）—— 判不了就不判。 */
  | 'no-lineage-guard'
  /** 重评过了，但交付**仍未并回** master 血统 —— 维持待复核。 */
  | 'still-off-master'
  /** 探针判不了（unknown）—— 维持待复核（不猜）。 */
  | 'probe-unknown'
  /**
   * **无可审计的并回证据**（@since task_1798213226396_23 · mission_1798087854415_7 误判修正）——
   *   三态口径判「全过」（没有越线、没有判不了），但守门**没有点名任何一条**
   *   「交付 commit 已在 master 祖先链上」的证据（onMaster 空）也没有外部归宿落点
   *   ⇒ 「已并回 master 血统」这个结论**没有证据支撑**，不许关单。
   *
   * why 要这道兜底：台账空 / 证据串档 / 进程重启失忆都会落出「三态全过 + 零证据」的形状 ——
   *   判据按三态放行就是把「没判」当「判过」（真机 mission_7：交付 `61c904d0` 实际不在
   *   master 血统，重评却判「已并回」假关单）。图可达性（merge-base --is-ancestor）的
   *   **正结论必须落到证据上**：每条已并回交付的「任务 id ↔ commit」就是可复算的证据链
   *   —— 一条都没有 ⇒ 这轮判定根本没判过任何交付。
   *
   * @since task_1798560256867_5：这道门之后还会**追加**查一路收割回执（守门零证据不等于宇宙里
   *   没证据 —— stratix_delivery_merge 的 merged 回执持久在账本里，合并提交图可达即算证据，
   *   见 decideMergeReceiptFallback）；回执也没有 ⇒ 才维持本码。
   */
  | 'no-auditable-merge-evidence'
  /** 血统过了，但关单那一刻被守门拒了（相位原样不动）。 */
  | 'close-rejected'
  /** 冷却期内，本轮不重评（读路径节流）。 */
  | 'throttled';

/** 一次血统重评的结果（读路径触发方据此判断要不要继续看板上其它任务）。 */
export interface MissionLineageReevaluationResult {
  /** 被重评的编组任务 id。 */
  readonly missionId: string;
  /** 结局码（见 MissionLineageReevaluationCode）。 */
  readonly code: MissionLineageReevaluationCode;
  /** 是否已自动关单（true ⇒ 相位已被受控推进到 done）。 */
  readonly closed: boolean;
  /** 触发时机（留痕用：写进检查点，事后能追「谁在什么时候关的单」）。 */
  readonly trigger: string;
  /** 这一轮**真的跑过探针**吗（false = 便宜的判定或被冷却挡下，没碰 git）。 */
  readonly evaluated: boolean;
  /** 人话说明（留痕 / 排查用；没有就 null）。 */
  readonly detail: string | null;
}

/**
 * 名下**还没结算**的角色任务 id（@since mission_1797356576012_7 · R4）。
 *
 * why 判据单源 `isTerminalTaskStatus`：终态词表（completed / failed / cancelled）
 *   在 `@stratix-rts/task-engine` 里是**唯一事实源**（与「已结算」口径同源，见
 *   docs/UBIQUITOUS-LANGUAGE.md 的「收尾」「聚合验收门」）—— 本文件不再另抄一份。
 *
 * why 名下零任务按「没有未结算任务」处理（空集）：真实链路上**有**血统检查点
 *   ⇒ 必然有过一次带 commit 的完成交付 ⇒ 名下必有任务记录；零任务只可能出现在
 *   注入了假守门的测试夹具里（判据链上更前面那道门已经拦住了真实场景）。
 *
 * @returns 未结算的任务 id（空数组 = 名下已全部结算 / 名下没有任务）。
 */
export function findUnsettledMissionTasks(
  tasks: readonly CharacterTask[],
  missionId: string
): readonly string[] {
  const unsettled: string[] = [];
  for (const task of tasks) {
    if ((task.missionId ?? null) !== missionId) continue;
    if (isTerminalTaskStatus(task.status)) continue;
    unsettled.push(task.id);
  }
  return unsettled;
}

/**
 * 名下**挂载任务记录**（@since mission_1798134155778_25 · 零挂载守卫）。
 *
 * what：名下**任何状态**的角色任务都算「挂载记录」—— 与 {@link findUnsettledMissionTasks}
 *   （只算**未结算**的）是一对：那条判「活儿还在跑没」，这条判「名下有没有任务凭据」。
 *
 * why 要这一条：进 `awaiting_review` 必须带**任务证据**（挂载任务记录）——
 *   零挂载编组进待复核 ⇒ 父会话没法走「重新确认 → 重新派单」的正常回路
 *   （真机双例：mission_1798065268677_3 / mission_1798087854245_4）。
 *   终态任务**也算**记录：任务 failed / completed 的那一刻它就是这次回报的凭据，
 *   正是它让编组任务有理由落待复核。
 *
 * why 与 {@link findUnsettledMissionTasks} 同文件：两条「名下任务」口径住一处，
 *   免得各抄一份（判据只有一份）。
 *
 * @returns 挂载任务 id（空数组 = 名下**零**挂载任务记录）。
 */
export function findMountedMissionTasks(
  tasks: readonly CharacterTask[],
  missionId: string
): readonly string[] {
  const mounted: string[] = [];
  for (const task of tasks) {
    if ((task.missionId ?? null) !== missionId) continue;
    mounted.push(task.id);
  }
  return mounted;
}

/**
 * 重评的**冷却**判定（@since mission_1797347877314_48 · R3 抽出；R4 留判据表）。
 *
 * why 冷却：重评要真跑 git 探针（每条交付一次 `merge-base`），而触发点是**读路径**
 *   （有人看板）—— 不节流的话，父会话每 10 秒查一次板就是每 10 秒重跑一遍探针
 *   （读路径不许变成 IO 热点，docs/PERFORMANCE_GUIDELINES.md）。
 *
 * @param lastEvaluatedAt 上一次重评的时刻（没有 ⇒ 不在冷却期）。
 */
export function isLineageReevaluationThrottled(
  now: number,
  lastEvaluatedAt: number | undefined,
  cooldownMs: number
): boolean {
  if (lastEvaluatedAt === undefined) return false;
  if (cooldownMs <= 0) return false;
  return now - lastEvaluatedAt < cooldownMs;
}

/**
 * 探针结论 → 重评的终局（@since mission_1797347877314_48 · R3 抽出；R4 补 onMaster 证据）。
 *
 * 三态口径（与 lineage.ts 的探针同款）：**只有「没有越线、也没有判不了」才放行** ——
 *   越线（still-off-master）⇒ 交付还没进 master 血统，维持待复核；
 *   判不了（probe-unknown）⇒ 不猜，维持待复核；
 *   都没有 ⇒ 已并回，可受控关单。
 *
 * why 把「已并回的交付清单」一起带出来：自动关单那刻要把它写进检查点 ——
 *   「missionId ↔ merge commit」得落在审计里（SPEC 口径），光有一句「复核通过」不算数。
 */
export interface LineageProbeOutcome {
  /** 结局码（只可能是这五个 —— 准入那道门已经过了）。 */
  readonly code: Extract<
    MissionLineageReevaluationCode,
    'auto-closed' | 'no-lineage-guard' | 'still-off-master' | 'probe-unknown' | 'no-auditable-merge-evidence'
  >;
  /** 可否自动关单（true ⇒ 相位可被受控推进到 done）。 */
  readonly closable: boolean;
  /** 人话说明（留痕 / 排查用）。 */
  readonly detail: string;
  /** 已并回 master 血统的交付清单（审计证据源；判不了 / 越线时可能为空）。 */
  readonly mergedCommits: readonly MissionLineageOnMaster[];
  /**
   * 外部归宿的交付清单（@since task_1798116805342_53）——
   *   「落在外部仓的哪个提交上」的落点证据（跨仓收割型交付）。
   *
   * why 与 mergedCommits 并列而不是合进去：两者的语义互斥（一条交付只落在一处），
   *   合在一起就分不清「在 master 上」与「在外部仓上」—— 审计要能一眼分清。
   */
  readonly externalHomes: readonly MissionExternalHomeEvidence[];
  /**
   * 素材落点的**落点证据**（@since mission_1798260743354_41）—— 双落点判定里素材侧那半。
   *
   * why 与 mergedCommits / externalHomes 并列：三者语义互斥（一条交付只落在一处），
   *   合在一起就分不清「在 master 上」「在外部归宿仓」「在素材登记仓」—— 审计要能一眼分清。
   */
  readonly assetLandings: readonly MissionAssetLandingEvidence[];
  /**
   * **收割回执**的并回证据（@since task_1798560256867_5）—— 兜底路追加的第四个证据桶：
   *   守门零证据时，delivery-merges-audit.jsonl 的 merged 回执里合并提交经复核探针判图可达的那些。
   *
   * why 与前三个桶并列：锚点不同（并回提交 vs 交付末端提交 vs 外部仓提交 vs 素材仓提交），
   *   合在一起就分不清「这条证据从哪来」—— 审计要能一眼分清。
   */
  readonly mergeReceipts: readonly MissionDeliveryMergeReceiptEvidence[];
}

/**
 * 判一次探针结论（纯函数 —— 探针本身由调用方注入并已经跑过）。
 *
 * @param verdict 血统守门结论；null = 本进程没有守门（判不了就不判）。
 */
export function decideLineageProbeOutcome(
  verdict: MissionLineageVerdict | null,
  assetLandings: readonly MissionAssetLandingEvidence[] = []
): LineageProbeOutcome {
  if (!verdict) {
    return {
      code: 'no-lineage-guard',
      closable: false,
      detail: '本进程没有交付血统守门（判不了就不判）',
      mergedCommits: [],
      externalHomes: [],
      assetLandings: [],
      mergeReceipts: [],
    };
  }
  const externalHomes = verdict.onExternalHome ?? [];
  if (verdict.violations.length > 0) {
    return {
      code: 'still-off-master',
      closable: false,
      detail: verdict.violations.map(describeLineageViolation).join('；'),
      mergedCommits: verdict.onMaster,
      externalHomes,
      assetLandings,
      mergeReceipts: [],
    };
  }
  if (verdict.skipped.length > 0) {
    return {
      code: 'probe-unknown',
      closable: false,
      detail: verdict.skipped.join('；'),
      mergedCommits: verdict.onMaster,
      externalHomes,
      assetLandings,
      mergeReceipts: [],
    };
  }
  // 兜底证据门（@since task_1798213226396_23）：三态判「全过」却零并回证据 ⇒ 不许判「已并回」。
  //   onMaster 每条都是一次「merge-base --is-ancestor 成立」的可复算锚点（任务 id ↔ commit）；
  //   一条都没有 ⇒ 这轮守门没有对任何交付证得「在目标基线祖先链上」—— 判不了 ≠ 判过了，
  //   外部归宿放行（externalHomes 非空）不受此门影响（跨仓收割型交付本就不落本仓 master 血统）；
  //   素材落点放行（assetLandings 非空）同理（@since mission_1798260743354_41：素材类交付
  //   按资源落点纪律**不进主仓**，它本就不该在 master 血统上 —— 双落点判定里素材侧那半
  //   由合同登记的落点承担，见 decideAssetLandingRelease）。
  //   docs 线交付（lineageRef 在场）算证据（@since task_1798415991026_31）：它的锚点是
  //   origin/docs/product-atlas 的祖先链，可复算性与 master 那条同宽。
  if (verdict.onMaster.length === 0 && externalHomes.length === 0 && assetLandings.length === 0) {
    return {
      code: 'no-auditable-merge-evidence',
      closable: false,
      detail:
        '守门三态判「全过」，但没有任何一条「交付 commit 已并回 master 血统」的可审计证据' +
        '（血统台账为空 / 证据串档 / 进程重启失忆都可能落出这个形状）—— ' +
        '图可达性正结论必须落到证据上，判不了 ≠ 判过了，不关单',
      mergedCommits: [],
      externalHomes,
      assetLandings,
      mergeReceipts: [],
    };
  }
  const docsLineCommits = verdict.onMaster.filter((item) => item.lineageRef !== undefined);
  return {
    code: 'auto-closed',
    closable: true,
    detail: assetLandings.length > 0
      ? '血统重评通过，已受控关单（awaiting_review → done；素材侧按合同登记的素材落点放行，双落点判定成立）'
      : externalHomes.length > 0
        ? '血统重评通过，已受控关单（awaiting_review → done；交付落在外部仓，按外部归宿放行）'
        : docsLineCommits.length > 0
          ? `血统重评通过，已受控关单（awaiting_review → done；其中 ${docsLineCommits.length} 条按 docs 线血统放行：${docsLineCommits.map((item) => item.lineageRef).join('、')}）`
          : '血统重评通过，已受控关单（awaiting_review → done）',
    mergedCommits: verdict.onMaster,
    externalHomes,
    assetLandings,
    mergeReceipts: [],
  };
}

/* ── 收割回执兜底（@since task_1798560256867_5 · mission_1798560228574_3）────────────
 *
 * 事故（父会话真机四连，2026-12-29 晚）：mission_1798555954543_11 / _15 / _19 / _22 的交付都经
 *   stratix_delivery_merge 正常收割（merged + mergeCommit 落 delivery-merges-audit.jsonl），
 *   settle head 实测也都在 master 祖先链上 —— 编组却永不自动关单。断点：守门证据来自服务侧
 *   内存台账（重启即失忆）+ 任务离开世界态 ⇒ 守门回空结论 ⇒ 上面的兜底证据门判
 *   no-auditable-merge-evidence ⇒ 卡死，父会话被迫逐条人工关单。
 *
 * 口径（**追加**一路证据源，不放宽任何门）：
 *   - 只在兜底证据门落下时追查（其它结局码一律原样返回 —— 越线 / 判不了 / 已有守门证据的单
 *     一字不动；本函数不是「回执能救越线」的道，越线交付仍须守门证据或显式关单道）；
 *   - 回执 = 「账」，**双证才算证据**：合并提交必须经复核探针（与 supersede 道同一台
 *     getMissionMergeCommitProbe，基线表同源）判「是基线祖先」⇒ 进 mergeReceipts 证据桶；
 *     不在基线上（本地并了没推？）/ 判不了 / 探针缺席 ⇒ 这条回执不算证据（fail closed）；
 *   - 一条经复核的回执都没有 ⇒ 维持 no-auditable-merge-evidence（「判不了 ≠ 判过」不破坏），
 *     detail 如实写明是哪一态（读不到账 / 查了没有 / 探针缺席 / 回执在案但提交不在基线上）；
 *   - 有经复核的回执 ⇒ closable，证据进检查点（「任务 id ↔ 并回提交」可复算）。
 *
 * why 双证而不是光信账：与未并回清单 / failed 救援对同一本账的纪律同一把尺 ——
 *   「台账是人写的账，账上写了不等于仓里真有」；且治理口径明文「内容级等价不得单独作为
 *   通过依据」—— 回执单独只是补充信号，锚定到图可达的提交上才够格进放行判据。
 */

/** 收割回执兜底的输入（纯函数：读口与探针都已由调用方取好 / 注入）。 */
export interface MergeReceiptFallbackInput {
  /** 兜底证据门的结论 —— 只有 code === 'no-auditable-merge-evidence' 才会追查。 */
  readonly outcome: LineageProbeOutcome;
  /** 读口给**这条编组名下**的收割回执；null = 读不到账（读口缺席 / 账本 degraded）。 */
  readonly receipts: readonly MissionDeliveryMergeReceipt[] | null;
  /** 合并提交复核探针（基线图可达）；null / 缺省 = 问 ./lineage.ts 的登记处，没登记 = 判不了。 */
  readonly probe?: MissionLineageProbe | null;
}

/** 回执复核的一条中间结论（审计串 / detail 用）。 */
interface ReceiptVerification {
  readonly receipt: MissionDeliveryMergeReceipt;
  readonly probe: ReturnType<MissionLineageProbe>;
}

/**
 * 收割回执兜底判定（纯函数）—— 对兜底证据门的「零证据」结论**追加**查账本回执。
 *
 * @returns 新的探针结局：有经复核的回执 ⇒ auto-closed + closable + mergeReceipts 非空；
 *   否则原结局码不变，detail 追加「查过了、为什么不算证据」的那一句。
 */
export function decideMergeReceiptFallback(input: MergeReceiptFallbackInput): LineageProbeOutcome {
  const { outcome, receipts } = input;
  // 只在兜底证据门落下时追查：其它结局码（越线 / 判不了 / 没守门 / 已有证据放行）原样返回。
  if (outcome.code !== 'no-auditable-merge-evidence') return outcome;
  const keep = (note: string): LineageProbeOutcome => ({
    ...outcome,
    detail: `${outcome.detail}；${note}`,
  });
  if (receipts === null) {
    return keep('已追查收割回执：本进程没有收割回执读口，或账本读不动（读不到账 ≠ 没有账，不猜）');
  }
  if (receipts.length === 0) {
    return keep('已追查收割回执：delivery-merges-audit 账本里没有这条编组名下任何任务的 merged 回执');
  }
  const probe = input.probe === undefined ? getMissionMergeCommitProbe() : input.probe;
  if (!probe) {
    return keep(
      `收割回执在案（${receipts.map((item) => `任务 ${item.taskId} → 合并提交 ${item.mergeCommit}`).join('、')}），` +
        '但本进程没有合并提交复核探针，证不了图可达 ⇒ 不算证据（判不了就不判）'
    );
  }
  const verified: MissionDeliveryMergeReceiptEvidence[] = [];
  const rejected: string[] = [];
  for (const receipt of receipts) {
    const check: ReceiptVerification = { receipt, probe: askProbeSafe(probe, receipt.mergeCommit) };
    if (check.probe === 'ancestor' || check.probe === 'ancestor-docs-line') {
      verified.push({
        taskId: receipt.taskId,
        mergeCommit: receipt.mergeCommit,
        outcome: receipt.outcome,
        at: receipt.at,
        ...(check.probe === 'ancestor-docs-line' ? { lineageRef: DOCS_LINE_LINEAGE_REF } : {}),
      });
      continue;
    }
    rejected.push(
      check.probe === 'off-master'
        ? `任务 ${receipt.taskId} 的合并提交 ${receipt.mergeCommit} 不在基线血统上（本地已并、未推上远端？）`
        : `任务 ${receipt.taskId} 的合并提交 ${receipt.mergeCommit} 判不了（基线缺失 / git 不可用）`
    );
  }
  if (verified.length === 0) {
    return keep(
      `收割回执在案但合并提交经复核探针证不了图可达，不算证据：${rejected.join('；')}`
    );
  }
  const receiptsLine = describeMergeReceiptEvidence(verified);
  return {
    code: 'auto-closed',
    closable: true,
    detail:
      '血统重评通过，已受控关单（awaiting_review → done；按收割回执放行：delivery-merges-audit 台账 ' +
      `+ 合并提交基线图可达双证 —— ${receiptsLine}` +
      (rejected.length > 0 ? `；另有不算证据的回执：${rejected.join('；')}` : '') +
      '）',
    mergedCommits: [],
    externalHomes: outcome.externalHomes,
    assetLandings: outcome.assetLandings,
    mergeReceipts: verified,
  };
}

/** 复核探针的安全问值：抛错按「判不了」处理（⇒ 该回执不算证据，fail closed）。 */
function askProbeSafe(probe: MissionLineageProbe, commit: string): ReturnType<MissionLineageProbe> {
  try {
    return probe(commit);
  } catch {
    return 'unknown';
  }
}


/* ── 素材落点双落点判定（@since mission_1798260743354_41）──────────────────────────────
 *
 * 事故（mission_1798259005997_33 / hunyuan R3）：素材类交付按**资源落点纪律**不进主仓
 *   （判例 7f1804e5：sprites 树不得进主仓），实物落在素材仓 stratix-sprites ⇒ 交付 commit
 *   天然不在主仓 master 血统上 ⇒ 血统闸恒判越线 ⇒ 关单被拒 ⇒ 父会话被迫
 *   'git merge -s ours' 空吸收血统才关单（绕过式 workaround）。
 *
 * 口径：合同声明了素材落点 ⇒ 血统闸按「**战报入主仓 + 素材入登记仓**」双落点判定：
 *   - 素材侧：该条交付的改动全部落在合同登记的素材落点范围内 ⇒ 按登记放行（不算越线），
 *     落点（素材仓 + 提交/分支）进留痕，可审计；
 *   - 主仓侧：落在素材范围之外的改动**仍**是主仓侧代码改动 ⇒ 照旧要求并回 master
 *     （纯代码交付的现有闸一点不放宽）；
 *   - 未声明素材落点 ⇒ 判据逐字不变（既有行为零变更）。
 *
 * why 判据落在 core（判据只有一份）：core 只判事实、不碰 IO —— 合同登记是**派单面**写下的
 *   事实（与血统台账里的 headCommit 同级），血统闸据此判定；core 不自己去素材仓验 commit
 *   （那是 IO，住在服务侧）。
 */

/**
 * 合同声明的**素材落点**（core 侧判据形状 · @since mission_1798260743354_41）。
 *
 * why 不是合同类型本身直接进判据：core 的判据面只认「任务 id ↔ 落点」这一层事实，
 *   合同类型住在 @stratix-rts/task-engine（契约面），判据面住在 core（判定面）——
 *   两层各守其职，判定不直接吃合同类型。
 */
export interface MissionAssetLandingDeclaration {
  /** 声明这条素材落点的角色任务 id（关单留痕要逐条点名）。 */
  readonly taskId: string;
  /** 素材的归属仓标识（例：stratix-sprites）。 */
  readonly repo: string;
  /** 素材仓上的归属提交（外部仓里可复算的锚点）。 */
  readonly commit?: string;
  /** 素材仓上的归属分支（commit 缺省时的另一把锚点）。 */
  readonly branch?: string;
  /** 素材路径前缀（仓内相对；段前缀匹配）—— 缺省 = 整条交付都是素材。 */
  readonly paths?: readonly string[];
}

/**
 * 素材侧的**落点证据**（@since mission_1798260743354_41）—— 双落点判定里素材侧那半。
 *
 * why 带 files：落点要能复算「哪些实物算在这次落点上」—— 只有仓名 + 提交没有清单，
 *   事后对不上账（哪几个文件进了素材仓说不清）。
 */
export interface MissionAssetLandingEvidence {
  /** 交付这条的角色任务 id（留痕要逐条点名）。 */
  readonly taskId: string;
  /** 素材的归属仓标识。 */
  readonly repo: string;
  /** 素材仓上的归属提交。 */
  readonly commit?: string;
  /** 素材仓上的归属分支。 */
  readonly branch?: string;
  /** 落在该素材落点上的改动文件（仓内相对）。 */
  readonly files: readonly string[];
}

/** 素材落点判定的结论（调整后的守门结论 + 素材侧落点证据）。 */
export interface MissionAssetLandingDecision {
  /** 调整后的守门结论（素材侧越线已摘除；其余字段逐字不变）。 */
  readonly verdict: MissionLineageVerdict;
  /** 素材侧落点证据（双落点判定的素材那半）。 */
  readonly landings: readonly MissionAssetLandingEvidence[];
}

/**
 * 这份登记**能不能给出口**（纯判据 · @since mission_1798260743354_41）。
 *
 * why 要再判一次（合同归一已经判过）：core 的判据面**不假设**入参来自合同归一 ——
 *   登记不完整（没有仓名 / 没有锚点）时宁可不放行（fail closed）：
 *   「只有仓名没有锚点」= 「听说收割过」，不可审计。
 */
function isUsableAssetLanding(declaration: MissionAssetLandingDeclaration): boolean {
  if (declaration.repo.trim().length === 0) return false;
  const commit = declaration.commit?.trim() ?? '';
  const branch = declaration.branch?.trim() ?? '';
  return commit.length > 0 || branch.length > 0;
}

/**
 * 素材落点的**双落点判定**（纯函数 · @since mission_1798260743354_41）。
 *
 * what：把「素材侧已登记落点」的交付从越线清单里摘出来 —— 摘出来的那半进 landings（留痕用），
 *   留在清单里的**照旧越线**（纯代码交付一点不放宽）。
 *
 * @param verdict 血统守门的原始结论（越线清单 = 不在 master 血统且含非报告改动的交付）。
 * @param declarations 名下角色任务声明的素材落点（派单面写进合同的那一份）。
 */
export function decideAssetLandingRelease(input: {
  readonly verdict: MissionLineageVerdict;
  readonly declarations: readonly MissionAssetLandingDeclaration[];
}): MissionAssetLandingDecision {
  const declarations = new Map<string, MissionAssetLandingDeclaration>();
  for (const declaration of input.declarations ?? []) {
    const taskId = declaration.taskId.trim();
    if (taskId.length === 0) continue;
    if (!isUsableAssetLanding(declaration)) continue;
    if (!declarations.has(taskId)) declarations.set(taskId, declaration);
  }
  // 没有一份可用的登记 ⇒ 判据逐字不变（未声明 = 未登记 = 既有血统闸行为零变更）。
  if (declarations.size === 0) return { verdict: input.verdict, landings: [] };
  const violations: MissionLineageViolation[] = [];
  const landings: MissionAssetLandingEvidence[] = [];
  for (const violation of input.verdict.violations) {
    const declaration = declarations.get(violation.taskId);
    // 这条交付没有登记素材落点 ⇒ 照旧越线（真未收割的交付不许借这条道过门）。
    if (!declaration) {
      violations.push(violation);
      continue;
    }
    // 素材范围（缺省 = 整条交付都是素材）；声明了范围时，落在范围之外的那些仍是主仓侧改动。
    const scope = declaration.paths ?? [];
    const outside = scope.length > 0
      ? violation.changedFiles.filter((file) => !scope.some((prefix) => matchesPathPrefix(file, prefix)))
      : [];
    if (outside.length > 0) {
      violations.push(violation);
      continue;
    }
    landings.push({
      taskId: violation.taskId,
      repo: declaration.repo.trim(),
      ...(declaration.commit ? { commit: declaration.commit.trim() } : {}),
      ...(declaration.branch ? { branch: declaration.branch.trim() } : {}),
      files: [...violation.changedFiles],
    });
  }
  if (landings.length === 0) return { verdict: input.verdict, landings: [] };
  return {
    verdict: { ...input.verdict, ok: violations.length === 0, violations },
    landings,
  };
}

/**
 * 素材落点的**审计串**（@since mission_1798260743354_41）——
 *   「任务 id ↔ 素材仓 ↔ 素材提交」逐条点名，写进关单那次的检查点。
 *
 * why 要点名到任务 id 与**素材提交**：素材不在本仓 master 上 ⇒ 事后只能靠「素材仓 + 那个提交」
 *   去复算（素材仓里 git show <commit> 看得见实物）—— 与外部归宿审计串同一把尺。
 */
export function describeAssetLandingEvidence(
  landings: readonly MissionAssetLandingEvidence[]
): string {
  if (landings.length === 0) return '';
  return landings
    .map((item) => {
      const anchor = item.commit ?? (item.branch ? `分支 ${item.branch}` : '未给锚点');
      return `任务 ${item.taskId} 的素材落在外部仓 ${item.repo}（${anchor}）`;
    })
    .join('；');
}
/**
 * 已并回 commit 的**审计串**（@since mission_1797356576012_7 · R4）——
 *   「任务 id ↔ commit」逐条点名，写进自动关单那次的检查点。
 *
 * why 要点名到任务 id：单看 commit 查不出「是哪条角色任务的交付」—— 审计要能从
 *   编组任务这一头追到具体那笔交付（反查也是：commit → 任务 id）。
 *
 * @param commits 已并回目标基线血统的交付清单；空数组 ⇒ 没有可点名的（纯报告豁免交付）。
 *   docs 线交付（lineageRef 在场 · @since task_1798415991026_31）逐条点名是哪条线 —— 审计不冒充「在 master 上」。
 */
export function describeMergedLineageCommits(
  commits: readonly MissionLineageOnMaster[]
): string {
  if (commits.length === 0) return '';
  return commits
    .map((item) =>
      item.lineageRef
        ? `任务 ${item.taskId} 的交付 commit ${item.commit}（${item.lineageRef} 血统）`
        : `任务 ${item.taskId} 的交付 commit ${item.commit}`
    )
    .join('；');
}

/**
 * 外部归宿的**审计串**（@since task_1798116805342_53）——
 *   「任务 id ↔ 外部仓 ↔ 外部提交」逐条点名，写进关单那次的检查点。
 *
 * why 要点名到任务 id 与**外部提交**：跨仓收割的落点不在本仓 master 上 ⇒
 *   事后只能靠「外部仓 + 那个提交」去复算（外部仓里 `git show <commit>` 看得见实物）。
 *
 * @param homes 外部归宿证据清单；空数组 ⇒ 没有可点名的。
 */
export function describeExternalHomeEvidence(
  homes: readonly MissionExternalHomeEvidence[]
): string {
  if (homes.length === 0) return '';
  return homes
    .map(
      (item) =>
        `任务 ${item.taskId} 的交付落在外部仓 ${item.externalRepo}（提交 ${item.externalCommit}）`
    )
    .join('；');
}