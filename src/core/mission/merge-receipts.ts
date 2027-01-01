/**
 * 文件职责：**交付收割回执**（`delivery-merges-audit.jsonl`）作为血统重评**并回证据源**的
 *   读口形状 + 登记处 + 纯拼装（@since task_1798560256867_5 · mission_1798560228574_3）——
 *   **只读消费**；「回执能不能放行」的判定在 ./reevaluation.ts 的 decideMergeReceiptFallback。
 *
 * 背景（父会话真机四连实证，2026-12-29 晚：mission_1798555954543_11 / _15 / _19 / _22）：
 *   编组挂 mission_id 的交付经 stratix_delivery_merge 正常收割（回执 outcome=merged + mergeCommit
 *   落 delivery-merges-audit.jsonl，含 task_id ↔ merge_commit）之后，编组却永远卡在待复核，
 *   父会话被迫逐条 stratix_mission_complete 人工收尾。
 *   断点在守门的**证据源**，不在「没并回」：四条交付的 settle head 实测都在 master 祖先链上。
 *   守门吃的是服务侧**内存台账**（task-service 的 MissionDeliveryLineageLedger，进程重启即失忆
 *   —— 网关 23:59 干净重启，把 23:47–23:58 四笔并回的证据全抹了）；任务离开世界态后
 *   findMountedMissionTasks 也点名不出任何任务 ⇒ 守门回**空结论**（violations / skipped / onMaster
 *   全空）⇒ 兜底证据门（R5，task_1798213226396_23）判 no-auditable-merge-evidence ⇒ 永不自动关单。
 *   R5 的「判不了 ≠ 判过」是对的 —— 缺的是**第二条持久的证据源**：收割回执本身
 *   （append-only 账本、任务 id ↔ 合并提交、跨重启活着）。收割回执就是可审计的并回证据，
 *   重评却不消费它 —— 这是收割自动化断点。
 *
 * 纪律：
 *   1. core 零 IO：账本在 dataDir（网关 / 服务侧），本文件只定义**同步读口**与登记处
 *      （与 ./settlement.ts 的外部归宿读口同款理由：重评是同步命令总线上的判定，读口必须同步；
 *      异步读账由读口供给方自己预热缓存）。读口缺席 / 抛错 / 给不出形状 ⇒ **没有证据**（fail closed）；
 *   2. **只读消费**：不改 delivery-merges-audit.jsonl 的写入格式（写侧 = stratix-gateway/mcp/tools/
 *      orchestration.ts 的 recordMergeAudit）。账本按**任务 id** 记、**不带 mission id** ⇒ 归属经
 *      任务→编组归属台账（delivery-mission-bindings.jsonl）拼装；拼不出归属的回执不归任何编组
 *      （不猜归属 —— 归错编组等于替别的单作证）；
 *   3. **回执 ≠ 放行**：回执是「人写的账」，放行要「账 + 图可达」双证（合并提交经基线探针判祖先；
 *      本地合并提交不在基线时，追加复核其第二父交付 head）—— 与未并回清单 / failed 救援对同一本账的
 *      纪律同一把尺；判定见 ./reevaluation.ts。
 */

/**
 * 一条**收割回执**（读口给 core 的形状；与账本读口的 DeliveryMergeLedgerEntry 同构）。
 *
 * why 只认 merged / already_merged：failed / dirty_tree 是「没并成」的现场，不是并回证据
 *   （账本读口已在读侧滤掉；core 再判一次是因为读口是端口 —— 端口给什么都要能自证形状）。
 */
export interface MissionDeliveryMergeReceipt {
  /** 交付这条的角色任务 id（审计要能从编组追到具体那笔交付）。 */
  readonly taskId: string;
  /** 真正落到基线上的并回提交（stratix_delivery_merge 记下的 mergeCommit）。 */
  readonly mergeCommit: string;
  /** 记账时刻（毫秒时间戳；同任务多行取最新的一条）。 */
  readonly at: number;
  /** 并回结局：merged = 这次并成了；already_merged = 同树幂等（之前已并）。 */
  readonly outcome: 'merged' | 'already_merged';
  /**
   * **假红裁决收编**的留痕（@since task_1798573317412_3）：这笔回执是父会话经
   * `stratix_delivery_merge` 的 review_override 强开资格门并回的（台账行的 reviewOverride 附加键）。
   * 缺席 = 普通收割回执（R7 第四桶的形状逐字不变）；在场的判定见 ./reevaluation.ts 的 decideAdoptionEvidence。
   */
  readonly reviewOverride?: MissionReviewOverrideReceipt;
}

/**
 * review_override 的留痕形状（与写侧 orchestration.ts 的 reviewOverrideLedgerKeys 投影同构：内部键驼峰）。
 *
 * why 形状自判住 core：读口是端口（账本读口 / 拼装体都可能给什么），收编证据只认**形状完整**的
 * 留痕 —— 缺复核人 / 抽查范围 / 理由任一项的「半截留痕」不算收编证据（fail closed）。
 */
export interface MissionReviewOverrideReceipt {
  /** 来源标记（写侧恒为 review_override）。 */
  readonly source: 'review_override';
  /** 复核人。 */
  readonly reviewer: string;
  /** 抽查范围。 */
  readonly sampledScope: string;
  /** 理由。 */
  readonly reason: string;
  /** 被强开的失败码（写侧恒为 verification_failed）。 */
  readonly overrideFailureCode: string;
}

/** review_override 留痕的形状自判（合格 ⇒ 归一化后的留痕；不合格 ⇒ null = 当没有这个键）。 */
export function toMissionReviewOverrideReceipt(value: unknown): MissionReviewOverrideReceipt | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.source !== 'review_override') return null;
  const reviewer = typeof record.reviewer === 'string' ? record.reviewer.trim() : '';
  const sampledScope = typeof record.sampledScope === 'string' ? record.sampledScope.trim() : '';
  const reason = typeof record.reason === 'string' ? record.reason.trim() : '';
  const overrideFailureCode = typeof record.overrideFailureCode === 'string' ? record.overrideFailureCode.trim() : '';
  if (reviewer.length === 0 || sampledScope.length === 0 || reason.length === 0 || overrideFailureCode.length === 0) {
    return null;
  }
  return { source: 'review_override', reviewer, sampledScope, reason, overrideFailureCode };
}

/**
 * 收割回执**读口**（同步）：问「这条编组任务名下有哪些任务有 merged 回执」。
 *
 * 返回 null = **读不到账**（读口未就绪 / 账本读不动 degraded）—— 不是「没有回执」；
 * 返回空数组 = 账读了、这条编组名下**没有**任何 merged 回执。
 * why 分开：两者都不放行（fail closed），但留痕要说清是「没查到账」还是「查了没有」——
 *   前者该去看读口 / 账本状态，后者该去看这笔交付到底收没收。
 */
export type MissionDeliveryMergeReceiptReader = (
  missionId: string
) => readonly MissionDeliveryMergeReceipt[] | null;

/**
 * 一条**经复核成立的**收割回执证据（放行后进检查点留痕的形状）。
 *
 * why 与 MissionLineageOnMaster 分开装而不是混进 onMaster：onMaster 的锚点是**交付自己的末端提交**
 *   （守门探针判它是基线祖先），这里保留账本记的并回提交；若它是不在基线上的本地 merge，则另记
 *   经复核成立的第二父交付 head —— 审计要能一眼分清「这条是守门证据还是回执证据」
 *   （与 externalHomes / assetLandings 并列的理由同款：合在一起就分不清证据从哪来）。
 */
export interface MissionDeliveryMergeReceiptEvidence {
  /** 交付这条的角色任务 id。 */
  readonly taskId: string;
  /** 并回提交（账本原值保留；直达复核成立，或作为本地合并提交与 deliveryCommit 对账）。 */
  readonly mergeCommit: string;
  /**
   * 实际交付 head（仅本地 mergeCommit 不在基线、其第二父经复核成立时在场）。
   * 值为 `<mergeCommit>^2` 修订表达式：可复算第二父，且不把它冒充 GitHub 的 merge_commit。
   */
  readonly deliveryCommit?: string;
  /** 账本记的并回结局。 */
  readonly outcome: 'merged' | 'already_merged';
  /** 记账时刻。 */
  readonly at: number;
  /**
   * 复核成立的那条**线**的基线引用：缺席 = 主仓 origin/master；docs 线 = origin/docs/product-atlas。
   * 审计串据此点名，不把 docs 线并回说成「在 master 上」。
   */
  readonly lineageRef?: string;
}

/** 回执形状自判（读口是端口：给什么都要能自证；不合格的条目按「没有这条账」处理）。 */
function isMergeReceipt(value: unknown): value is MissionDeliveryMergeReceipt {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as { taskId?: unknown; mergeCommit?: unknown; at?: unknown; outcome?: unknown };
  if (typeof record.taskId !== 'string' || record.taskId.trim().length === 0) return false;
  if (typeof record.mergeCommit !== 'string' || record.mergeCommit.trim().length === 0) return false;
  if (typeof record.at !== 'number' || !Number.isFinite(record.at)) return false;
  return record.outcome === 'merged' || record.outcome === 'already_merged';
}

/** 回执归一化（去空白；reviewOverride 只在**合格**时带上 —— 半截留痕按「没有收编留痕」处理，回执本身仍是回执）。 */
function normalizeMergeReceipt(item: MissionDeliveryMergeReceipt): MissionDeliveryMergeReceipt {
  const reviewOverride = item.reviewOverride === undefined
    ? null
    : toMissionReviewOverrideReceipt(item.reviewOverride);
  return {
    taskId: item.taskId.trim(),
    mergeCommit: item.mergeCommit.trim(),
    at: item.at,
    outcome: item.outcome,
    ...(reviewOverride ? { reviewOverride } : {}),
  };
}

/**
 * 读口的**安全取值**：读口抛错 / 返回值不是数组 ⇒ null（读不到账，fail closed）；
 *   数组里形状不合格的条目剔除（一条坏账不掀翻整本账，也不拿坏账当证据）。
 */
export function readMissionDeliveryMergeReceiptsSafe(
  reader: MissionDeliveryMergeReceiptReader,
  missionId: string
): readonly MissionDeliveryMergeReceipt[] | null {
  let raw: readonly unknown[] | null;
  try {
    const result = reader(missionId);
    raw = Array.isArray(result) ? (result as readonly unknown[]) : null;
  } catch {
    return null;
  }
  if (raw === null) return null;
  return raw.filter(isMergeReceipt).map(normalizeMergeReceipt);
}

/**
 * 把账本回执按**编组**归并（纯函数，零 IO）—— 读口供给方的拼装体（网关接线处一行调用）。
 *
 * why 拼装落 core 而不是网关各写一份：归属规则只有一条（任务 id → 编组 id，经归属台账；
 * 拼不出归属的不归任何编组），判据只有一份才不会两处漂（本仓口径纪律）。网关只负责
 * 「读两本账 + 调这一份拼装 + 登记读口」。
 *
 * 同任务多条（重复并回 / 幂等 already_merged）取 `at` 最新的一条 —— 台账只往前走，
 * 旧账不冒充最新结局（与账本读口自己的口径一致）。
 *
 * @param receipts 账本里的有效回执（outcome=merged / already_merged 且 mergeCommit 非空）。
 * @param missionBindings 任务 id → 编组 id（归属台账）；null / 缺省 = 没有归属台账 ⇒ 全部不归。
 */
export function indexDeliveryMergeReceiptsByMission(
  receipts: readonly MissionDeliveryMergeReceipt[],
  missionBindings: ReadonlyMap<string, string> | null
): ReadonlyMap<string, readonly MissionDeliveryMergeReceipt[]> {
  const byMission = new Map<string, Map<string, MissionDeliveryMergeReceipt>>();
  for (const receipt of receipts) {
    if (!isMergeReceipt(receipt)) continue;
    const missionId = missionBindings?.get(receipt.taskId)?.trim() ?? '';
    // 归属拼不出 ⇒ 不归任何编组（不猜归属：归错编组 = 替别的单作证）。
    if (missionId.length === 0) continue;
    let tasks = byMission.get(missionId);
    if (!tasks) {
      tasks = new Map<string, MissionDeliveryMergeReceipt>();
      byMission.set(missionId, tasks);
    }
    const previous = tasks.get(receipt.taskId);
    if (!previous || previous.at <= receipt.at) {
      tasks.set(receipt.taskId, normalizeMergeReceipt(receipt));
    }
  }
  return new Map([...byMission.entries()].map(([missionId, tasks]) => [missionId, [...tasks.values()]]));
}

/* ── 读口登记处（组合根 / 网关接线用）──────────────────────────────────────────
 *
 * why 模块级而不是只认构造参数：与 ./lineage.ts 的守门登记处同一款理由 —— mission manager 在
 *   组合根里构造，而账本（dataDir 下的 jsonl）与它的异步读口住在**网关工具层**，两者不在同一条
 *   构造链上。登记处是**单一真相**：manager 优先用自己构造参数上的读口，缺省才问登记处；
 *   两处都没有 ⇒ 回执证据源整路缺席，重评判定与此前逐字一致（fail closed）。
 */

let registeredMergeReceiptReader: MissionDeliveryMergeReceiptReader | null = null;

/** 登记默认收割回执读口（网关工具层接线；传 null = 撤下）。 */
export function setMissionDeliveryMergeReceiptReader(
  reader: MissionDeliveryMergeReceiptReader | null
): void {
  registeredMergeReceiptReader = reader;
}

/** 取默认收割回执读口（没登记 = null = 回执证据源缺席，重评照旧只认守门证据）。 */
export function getMissionDeliveryMergeReceiptReader(): MissionDeliveryMergeReceiptReader | null {
  return registeredMergeReceiptReader;
}

/**
 * 收割回执证据的**审计串**（写进按回执放行那次的检查点）——
 *   「任务 id ↔ 并回提交 ↔ 结局」逐条点名。
 *
 * why 点名到并回提交：直达复核可复算 `git merge-base --is-ancestor <mergeCommit> origin/master`；
 *   GitHub 另生 merge 的形状则点名「本地合并提交 ↔ 交付 head」，复算 `<mergeCommit>^2` 与 head 的祖先关系。
 *   docs 线并回逐条点名是哪条线 —— 审计不冒充「在 master 上」。
 */
export function describeMergeReceiptEvidence(
  receipts: readonly MissionDeliveryMergeReceiptEvidence[]
): string {
  if (receipts.length === 0) return '';
  return receipts
    .map((item) =>
      item.deliveryCommit
        ? `任务 ${item.taskId} 经 stratix_delivery_merge 并回（本地合并提交 ${item.mergeCommit} ↔ ` +
          `交付 head ${item.deliveryCommit}，${item.outcome}${item.lineageRef ? `；${item.lineageRef} 血统` : ''}）`
        : `任务 ${item.taskId} 经 stratix_delivery_merge 并回（合并提交 ${item.mergeCommit}，${item.outcome}` +
          `${item.lineageRef ? `；${item.lineageRef} 血统` : ''}）`
    )
    .join('；');
}
