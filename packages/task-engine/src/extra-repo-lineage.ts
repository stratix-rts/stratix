/**
 * 文件职责：**附加仓交付进入统一交付血统事实**的纯判据
 *   （@since task_1798317732446_1 · mission_1798297965352_38）。
 *
 * 事故（2026-12-26 23:41:51，mission_1798297965352_38）：主仓 task_1798298000718_31 只交报告，
 *   纯报告豁免把编组自动置 done —— 但 world 附加仓的交付 commit 0f9eac3 当时**不在该仓 master**
 *   （直到父会话后来合并 029af48 才落地）。附加仓的真实代码交付逃脱了血统门禁，编组提前关单。
 *
 * 根因（判据链实证）：交付血统判据（core/mission/lineage.ts 的 evaluateMissionDeliveryLineage）
 *   只看**主仓**交付快照（信封 changes + workspace.headCommit）—— 纯报告豁免按「已并回」判
 *   ⇒ 名下交付「全部已并回」⇒ 受控推进 awaiting_review → done。附加仓差量虽已在交付审计里
 *   留痕（TaskDeliveryExtraRwChange：基点 / 交付头 / 提交面），但**没有任何收尾判据消费它**；
 *   主仓探针在主仓里跑 `merge-base`，对附加仓的提交天然判不出（这就是「基线血统探针判不出已并回」）。
 *
 * 口径（本文件只定义判据，零 IO —— 探针与台账由调用方注入）：
 *   一条**附加仓交付** = 该仓交付时 HEAD 相对**登记基点**有新 commit（known 且 attributable）。
 *   问探针「交付头在不在**该仓**主链血统上」：
 *     - `ancestor` ⇒ 已并回（记 onMaster 证据，带「任务 id ↔ 附加仓 ↔ 提交」可复算锚点）；
 *     - `off-master` ⇒ 先问合并台账有没有这条任务**补录**的并回提交（rescue 补录进台账道），
 *       且该提交也在该仓主链上 ⇒ 已并回；否则 ⇒ **越线**（编组不得因主仓纯报告豁免提前置 done）；
 *     - `unknown` ⇒ 判不了 ⇒ 不判（skipped 留痕）—— 与主仓守门同一纪律：判不了的代价是把整条
 *       编组卡死（父会话再也关不掉），不误杀。
 *   没有新 commit / 差量不可归属 ⇒ 不是一条附加仓交付，不判 —— 真零代码报告单的豁免行为不变。
 *
 * 不做什么：
 *   - 不判脏污面（本单口径是「有新 commit 且未并回」；工作树脏路径另有零改动门管）；
 *   - 不改主仓判据一字 —— 两份 verdict 由服务侧守门闭包（task-service.ts）合并，判据各自单源；
 *   - 不自己跑 git —— 探针是注入的端口（与 MissionLineageProbe 同一条分层纪律）。
 */

import type { TaskDeliveryExtraRwChange } from './delivery-gates';

/** 附加仓血统探针的结论（三态与主仓探针同语义，只是问的是**另一个仓**的主链）。 */
export type ExtraRepoLineageProbeResult =
  /** 该 commit 已是该仓主链（origin/master，缺远端时退本地 master）的祖先。 */
  | 'ancestor'
  /** 该 commit 不在该仓主链血统上。 */
  | 'off-master'
  /** 判不了（仓不存在 / 主链缺失 / git 不可用）⇒ 跳过，不误杀。 */
  | 'unknown';

/**
 * 附加仓血统探针端口（同步）：给定仓与 commit 给出结论。
 *
 * why 同步：关单走的是命令总线（同步语义），守门不能是异步的 —— 与主仓探针同一理由。
 */
export type ExtraRepoLineageProbe = (repo: string, commit: string) => ExtraRepoLineageProbeResult;

/**
 * 一条附加仓交付（由服务侧从交付审计的 `extraRwChanges` 搬来，加任务号）。
 *
 * why 形状与 TaskDeliveryExtraRwChange 同源：审计里的差量条目直接可赋值（不另造一份取数口径）；
 *   这里只点名判据**真吃**的字段 —— dirtyPaths / detail 不进判据（见文件头「不做什么」）。
 */
export interface MissionExtraRepoDelivery {
  /** 交付这条的角色任务 id（关单被拒时要点名它）。 */
  readonly taskId: string;
  /** 附加仓绝对路径。 */
  readonly repo: string;
  /** 派单时该仓的 HEAD（登记基点）；null = 派单时判不出来。 */
  readonly headCommitFrom: string | null;
  /** 交付时该仓的 HEAD（附加仓交付头）；null = 交付时判不出来。 */
  readonly headCommitTo: string | null;
  /** 本单在该仓**新提交**动过的路径（仓内相对路径）。 */
  readonly committedPaths: readonly string[];
  /** 差量是否可信（提交面与脏污面都判得出来）；false ⇒ 只留痕，不判。 */
  readonly known: boolean;
  /** 差量能不能归属到本单（有没有基线可减）；false ⇒ 只留痕，不判。 */
  readonly attributable: boolean;
  /**
   * 这条事实从哪来的（可选，留痕用）：如「合同验收命令声明的工作位 <路径>」——
   * 同一个附加仓可能有两条事实（审计扫主检出 HEAD 的那条 + 按合同声明工作位发现的那条），
   * 越线 / 判不了的文案带上它，审计读者才知道该去哪个工作位复算。
   */
  readonly detail?: string;
}

/** 越线的一条附加仓交付（关单被拒时逐条点名）。 */
export interface MissionExtraRepoLineageViolation {
  readonly taskId: string;
  readonly repo: string;
  /** 附加仓交付头（交付时该仓 HEAD）。 */
  readonly commit: string;
  /** 登记基点（派单时该仓 HEAD）—— 「相对基点有新 commit」的另一半证据。 */
  readonly baseCommit: string;
  /** 本单在该仓新提交动过的路径。 */
  readonly committedPaths: readonly string[];
  /** 事实来源（可选，与 MissionExtraRepoDelivery.detail 同义）。 */
  readonly detail?: string;
}

/** 一条**已并回该仓主链**的附加仓交付 —— 审计证据源（任务 id ↔ 附加仓 ↔ 提交，事后可复算）。 */
export interface MissionExtraRepoOnMaster {
  readonly taskId: string;
  readonly repo: string;
  /** 判定为祖先的那个提交（直判 = 交付头；台账补录 = 台账里的并回提交）。 */
  readonly commit: string;
  /** 附加仓交付头本身（与 commit 不同 ⇒ 是经合并台账补录认出的并回）。 */
  readonly deliveryCommit: string;
}

/** 附加仓血统判定的结论。 */
export interface MissionExtraRepoLineageVerdict {
  /** true = 没有越线的附加仓交付（附加仓这一维不挡关单）。 */
  readonly ok: boolean;
  /** 越线清单（ok=false 时非空）。 */
  readonly violations: readonly MissionExtraRepoLineageViolation[];
  /** 跳过原因（差量判不了 / 探针判不了）—— 留痕用。 */
  readonly skipped: readonly string[];
  /** 已并回该仓主链的交付清单。 */
  readonly onMaster: readonly MissionExtraRepoOnMaster[];
}

/**
 * 与主仓越线条目**结构兼容**的最小形状（taskId / commit / changedFiles）——
 * 服务侧守门闭包把附加仓越线翻成这个形状并进 MissionLineageVerdict.violations，
 * core 的留痕 / 拒绝 / allow_off_master 逃生门一行不改就认得。
 */
export interface LineageViolationShape {
  readonly taskId: string;
  readonly commit: string;
  readonly changedFiles: readonly string[];
}

function isCommit(value: string | null | undefined): value is string {
  return typeof value === 'string' && /^[0-9a-f]{7,64}$/i.test(value.trim());
}

/**
 * 判定一批附加仓交付的血统（纯函数 —— 探针与合并台账由调用方注入，本函数不碰 git、不碰盘）。
 *
 * @param deliveries 编组任务内各角色任务的附加仓差量条目（交付审计 extraRwChanges + 任务号）。
 * @param probe 附加仓血统探针（在该仓里问主链）。
 * @param mergedLedger 合并台账的「任务 id → 并回提交」视图（rescue 补录道）；缺省 / null = 不问台账。
 */
export function evaluateMissionExtraRepoLineage(
  deliveries: readonly MissionExtraRepoDelivery[],
  probe: ExtraRepoLineageProbe,
  mergedLedger?: ReadonlyMap<string, string> | null,
): MissionExtraRepoLineageVerdict {
  const violations: MissionExtraRepoLineageViolation[] = [];
  const skipped: string[] = [];
  const onMaster: MissionExtraRepoOnMaster[] = [];

  for (const delivery of deliveries) {
    const taskId = delivery.taskId.trim();
    const repo = delivery.repo.trim();
    if (repo.length === 0) {
      skipped.push(`任务 ${taskId}：附加仓路径为空（判不了 ⇒ 不判）`);
      continue;
    }
    // 差量不可信 / 不可归属 ⇒ 只留痕不判（与零改动门对 extraRw 的「判不了不参与判定」同宽）。
    if (delivery.known !== true || delivery.attributable !== true) {
      skipped.push(`任务 ${taskId}：附加仓 ${repo} 的差量判不了（known=${String(delivery.known)} / attributable=${String(delivery.attributable)}）${detailSuffix(delivery.detail)}⇒ 不判`);
      continue;
    }
    const headTo = delivery.headCommitTo?.trim() ?? '';
    const headFrom = delivery.headCommitFrom?.trim() ?? '';
    if (!isCommit(headTo)) {
      skipped.push(`任务 ${taskId}：附加仓 ${repo} 交付时的 HEAD 判不了${detailSuffix(delivery.detail)}⇒ 不判`);
      continue;
    }
    if (!isCommit(headFrom)) {
      skipped.push(`任务 ${taskId}：附加仓 ${repo} 的登记基点判不了${detailSuffix(delivery.detail)}⇒ 改动无法归属，不判`);
      continue;
    }
    // 相对登记基点没有新 commit ⇒ 不是一条附加仓交付（零噪声：不进任何清单）。
    if (headTo === headFrom) continue;

    let result: ExtraRepoLineageProbeResult;
    try {
      result = probe(repo, headTo);
    } catch {
      // 探针炸了 = 判不了 ⇒ 跳过（不误杀）。与主仓 evaluateMissionDeliveryLineage 同款处理。
      result = 'unknown';
    }
    if (result === 'ancestor') {
      onMaster.push({ taskId, repo, commit: headTo, deliveryCommit: headTo });
      continue;
    }
    if (result === 'unknown') {
      skipped.push(`任务 ${taskId}：附加仓 ${repo} 的交付 commit ${headTo} 判不了（该仓主链缺失或 git 不可用，跳过）${detailSuffix(delivery.detail)}`);
      continue;
    }
    // off-master：先问合并台账有没有补录的并回提交（rescue 补录进台账道）——
    //   台账提交也在该仓主链上 ⇒ 这份交付真落了该仓基线（cherry-pick / 手工合并后补录都认得出）；
    //   没有台账 / 台账提交不在该仓主链上 ⇒ 照判越线（不假绿）。
    const ledgerCommit = mergedLedger?.get(taskId)?.trim() ?? '';
    if (isCommit(ledgerCommit)) {
      let ledgerResult: ExtraRepoLineageProbeResult;
      try {
        ledgerResult = probe(repo, ledgerCommit);
      } catch {
        ledgerResult = 'unknown';
      }
      if (ledgerResult === 'ancestor') {
        onMaster.push({ taskId, repo, commit: ledgerCommit, deliveryCommit: headTo });
        continue;
      }
    }
    violations.push({
      taskId,
      repo,
      commit: headTo,
      baseCommit: headFrom,
      committedPaths: [...delivery.committedPaths],
      ...(delivery.detail ? { detail: delivery.detail } : {}),
    });
  }

  return { ok: violations.length === 0, violations, skipped, onMaster };
}

/** 来源标注的后缀（有则带括号，无则空串）—— 文案拼装的唯一出处。 */
function detailSuffix(detail: string | undefined): string {
  const value = detail?.trim() ?? '';
  return value.length > 0 ? `（${value}）` : '';
}

/** 空结论（没有要判的附加仓交付 ⇒ 这一维放行）。 */
export const EMPTY_EXTRA_REPO_LINEAGE_VERDICT: MissionExtraRepoLineageVerdict = {
  ok: true,
  violations: [],
  skipped: [],
  onMaster: [],
};

/** 附加仓越线的展示串（点名：任务 id ↔ 附加仓 ↔ 交付头 ↔ 登记基点 ↔ 来源）。 */
export function describeExtraRepoLineageViolation(violation: MissionExtraRepoLineageViolation): string {
  return `任务 ${violation.taskId} 在附加仓 ${violation.repo} 的交付 commit ${violation.commit}` +
    `（基点 ${violation.baseCommit}）不在该仓 master 血统`;
}

/**
 * 把附加仓越线翻成与主仓越线**结构兼容**的形状：`changedFiles` 里放一条带仓路径的标记串
 * （`附加仓 <repo>（基点 <from>）：<路径…>`）—— core 的 describeLineageViolation 原样渲染，
 * 审计读者一眼看出「这条越线在哪个仓」（不然「不在 master 血统」会被当成主仓，去复算必扑空）。
 */
export function toLineageViolationShape(violation: MissionExtraRepoLineageViolation): LineageViolationShape {
  const paths = violation.committedPaths.length > 0
    ? violation.committedPaths.join('、')
    : '未记录提交路径';
  const detail = violation.detail?.trim() ?? '';
  return {
    taskId: violation.taskId,
    commit: violation.commit,
    changedFiles: [
      `附加仓 ${violation.repo}（基点 ${violation.baseCommit}）：${paths}` +
        (detail.length > 0 ? `；来源：${detail}` : ''),
    ],
  };
}

/** 从交付审计的差量条目搬成判据输入（加任务号；不变形、不筛 —— 筛是判据的事）。 */
export function extraRepoDeliveryOf(
  taskId: string,
  change: TaskDeliveryExtraRwChange,
): MissionExtraRepoDelivery {
  return {
    taskId,
    repo: change.repo,
    headCommitFrom: change.headCommitFrom,
    headCommitTo: change.headCommitTo,
    committedPaths: [...change.committedPaths],
    known: change.known,
    attributable: change.attributable,
  };
}
