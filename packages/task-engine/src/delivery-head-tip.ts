/**
 * 文件职责：交付**登记头**（信封 `workspace.headCommit`）与交付**分支 tip** 的**一致性纯判定件**
 *   （@since task_1798616313701_50）—— 「并回的那份东西」必须**恰好**是「复核 / 登记过的那份」。
 *
 * why 需要这道闸（实证 task_1798598851410_1）：worker 后续 commit 已落到同一分支、登记头却停在
 *   WIP 时（登记 head=0a334e6a、分支 tip=63e5abc2，tip 独含正式报告与 L0/L3 原始产物），
 *   只看登记头的并回闸会**漏掉正式交付**：`git merge --no-ff <branch>` 并的是 **tip**（多出来的
 *   提交从未过复核 / 门禁 / 写范围审计），而台账与复核证据记的却是**登记头** —— 账面与实物对不上。
 *
 * 本件是**纯判定 + 差异形状**（零 IO / 零 git / 零子进程）：git 探测留在 gateway 组合根
 *   （`src/stratix-gateway/service/delivery-merge-node.ts`），本包不碰 fs / path / 平台 API
 *   （@stratix-rts/task-engine 的架构边界：零 IO）。**判据只有一份** —— dry_run 预检与真合并
 *   共用同一个 verdict（两个入口同尺）。
 *
 * 口径（三态）：
 *   - `consistent`：登记头 == 分支 tip ⇒ 并回的就是登记过的那份，放行；
 *   - `diverged`  ：两者都拿得到但**不相等** ⇒ 分叉。是否**阻断**看「并回是不是空动作」：
 *       tip 已在基线血统上（`alreadyOnBaseline`）或登记头的树与并回点同树（`sameTreeAsMergePoint`）
 *       ⇒ 并回是空动作（既有形态是 already_merged）⇒ **不阻断**（「已并回」形态不得改变）；
 *       否则 ⇒ **阻断**（并回会把没复核过的提交带进主线）；
 *   - `unknown`   ：判不了（信封缺登记头 / 分支引用不在合并根 / 探针崩了）⇒ **不阻断**
 *       （判不了 ≠ 判没了；既有形态不得改变）。
 *
 * 禁止事项：
 *   1. **不猜**：任何一项事实拿不到 ⇒ 落 unknown（不阻断），绝不按「分叉」处理；
 *   2. **不自动采纳未过门的 tip**：本件只判「登记的那份」与「分支 tip」是不是同一份，
 *      处置权在调用方（人 / 父会话）—— 判定件不改引用、不并回、不落账；
 *   3. **不改任何既有口径**：G2 / 写范围 / failed_is_truth 一律不放宽，本件只多一道闸。
 */

/**
 * 交付链上一枚提交的**只读事实**（gateway 只读 git 探针采集；判不了 = null）。
 *
 * @since task_1798621012056_77 · R3
 */
export interface DeliveryChainCommitFact {
  /** 提交号（完整 sha）。 */
  readonly commit: string;
  /**
   * 该提交的 **patch-id**（`git patch-id --stable` 的输出）—— rebase 只改提交 sha、
   * **不改改动内容** ⇒ patch-id 是「同一份改动」跨重写的稳定指纹。
   * null = 拿不到（空改动提交没有 diff / 探针判不了）⇒ 证不了等价（不猜）。
   */
  readonly patchId: string | null;
}

/**
 * **rebase 重写链**窄豁免的事实（两侧的「非基线」提交链；@since task_1798621012056_77 · R3）。
 *
 * 两侧都只取「**不在并回落点基线血统上**」的提交 ——
 *   已经在基线上的提交并回**不引入新内容**（那是基线自己的历史），不算交付内容。
 */
export interface DeliveryRebasedChainFacts {
  /** 登记交付链：信封原始分叉点 → 登记头之间、不在基线血统上的提交（旧 → 新）。 */
  readonly registered: readonly DeliveryChainCommitFact[];
  /** tip 侧：tip 链上不在基线血统上的提交（旧 → 新）—— 并回真正会带进主线的内容。 */
  readonly tip: readonly DeliveryChainCommitFact[];
}

/**
 * rebase 重写链窄豁免的**结论**（父会话据此核对「为什么没被闸拦住」）。
 *
 * @since task_1798621012056_77 · R3
 */
export interface DeliveryRebasedChainVerdict {
  /** true = tip 侧重写链与登记交付链**逐提交 patch 等价**（并回不引入新内容）。 */
  readonly equivalent: boolean;
  /** 登记交付链（非基线提交）的枚数。 */
  readonly registeredCommitCount: number;
  /** tip 侧非基线提交的枚数。 */
  readonly tipCommitCount: number;
}

/** 并回前的一致性事实（由 gateway 组合根的只读 git 探针采集；判不了 = null）。 */
export interface DeliveryHeadTipFacts {
  /** 交付分支（信封 workspace.branch）。 */
  readonly branch: string;
  /** 登记头（信封 workspace.headCommit）；null = 信封没带 / 缺。 */
  readonly registeredHead: string | null;
  /** 交付分支在**合并根**里的 tip（refs/heads/<branch>）；null = 拿不到。 */
  readonly branchTip: string | null;
  /** 分支 tip 相对登记头的**独有提交数**（tip 侧独有、登记头侧没有的提交）；null = 判不了。 */
  readonly uniqueCommitCount: number | null;
  /** 分支 tip 相对登记头的**改动文件清单**；null = 判不了。 */
  readonly changedFiles: readonly string[] | null;
  /** 分支 tip 是否已在基线血统上（并回过 ⇒ 并回是空动作）；null = 判不了。 */
  readonly alreadyOnBaseline: boolean | null;
  /**
   * **登记头**的树是否与并回点（合并根 HEAD）的树一致（门三那把尺：一致 ⇒ 并回是空动作）；
   * null = 判不了。
   */
  readonly sameTreeAsMergePoint: boolean | null;
  /**
   * **rebase 重写链**的窄豁免事实（@since task_1798621012056_77 · R3）：登记交付链与 tip 侧的
   * 重写链**逐提交 patch 等价**、且 tip 侧**不含任何额外未复核提交**。
   * null / 缺省 = 判不了（探针缺席 / 证据不足）⇒ **不豁免**（既有形态不变）。
   */
  readonly rebasedChain?: DeliveryRebasedChainFacts | null;
  /** 探针侧的补充说明（判不了时写明是哪一项拿不到）；可空。 */
  readonly probeNote?: string | null;
}

/**
 * 一致性闸的结论（三态 + 一个「是否阻断」布尔）。
 * `blocking` 只在 `kind === 'diverged'` 且并回不是空动作时为真 —— 调用方据此拒 / 放行。
 */
export interface DeliveryHeadTipVerdict {
  readonly kind: 'consistent' | 'diverged' | 'unknown';
  /** true = **拒绝并回**（并回的不是登记过的那份，且并回不是空动作）。 */
  readonly blocking: boolean;
  readonly branch: string;
  readonly registeredHead: string | null;
  readonly branchTip: string | null;
  readonly uniqueCommitCount: number | null;
  readonly changedFiles: readonly string[] | null;
  /**
   * rebase 重写链窄豁免的结论（@since task_1798621012056_77 · R3）：
   * null = 本次**没问**（登记头 == tip 的快路径 / 判不了的形态）；
   * equivalent=true ⇒ tip 侧重写链与登记交付**逐提交 patch 等价**（并回不引入新内容）。
   */
  readonly rebasedChain?: DeliveryRebasedChainVerdict | null;
  /** 面向人的一句结论（两个完整 sha / 独有提交数 / 改动文件清单 / 修复指引都在这里）。 */
  readonly why: string;
}

/** 分叉闸的**机读死因码**（调用方据此处置；不是 MCP 工具错误码 —— 工具码总表关死，本码只进 details）。 */
export const DELIVERY_HEAD_TIP_DIVERGED_ERROR_CODE = 'delivery_head_tip_diverged';

/**
 * 修复指引（分叉时的唯一处方）：重新包装 / 登记**最终**交付后再试。
 * 口径：并回闸只认「登记的那份」—— 想并回 tip 上的正式交付，就让 worker 把最终 commit 登记成
 *   信封的 workspace.headCommit（重新包装 / 登记最终交付），再重发 stratix_delivery_merge。
 */
export const DELIVERY_HEAD_TIP_REGUIDE =
  '重新包装 / 登记最终交付（把 worker 的最终 commit 落成信封 workspace.headCommit）后重发 stratix_delivery_merge';

/** 改动文件清单的呈现（空清单 ⇒ 「无」；判不了 ⇒ 「判不了」）。 */
function renderChangedFiles(changedFiles: readonly string[] | null): string {
  if (changedFiles === null) return '判不了';
  if (changedFiles.length === 0) return '无';
  return changedFiles.join('、');
}

/**
 * 「同一份交付经 rebase 重写」的**唯一判据**（纯函数、零 IO；@since task_1798621012056_77 · R3）。
 *
 * 判据：两侧提交**枚数相等**且**逐提交 patch-id 全等**。
 *
 * why 这么窄（每一条都对着一个真实的事故形态）：
 *   - **枚数相等** ⇒ tip 侧**没有多出任何提交** —— 多一个 = 多一份没复核过的内容
 *     （实证 task_1798598851410_1 的形状）⇒ 照旧阻断；
 *   - **逐提交 patch-id 全等** ⇒ 每一枚提交都是**同一份改动**（rebase 改 sha，不改内容）；
 *   - **任一枚拿不到 patch-id**（空改动提交 / 探针判不了）⇒ 证不了 ⇒ **不豁免**（不猜）。
 *
 * 明确**不做**的放行（那三条都留着照旧阻断）：按 changed-files 相同、按树相同、
 * 按「tip 是登记头的后代」—— 它们都会把「多一个没复核过的提交」放过去。
 */
export function isRebasedChainEquivalent(facts: DeliveryRebasedChainFacts | null | undefined): boolean {
  if (!facts) return false;
  const registered = facts.registered;
  const tip = facts.tip;
  // 没有可对照的登记交付 ⇒ 证不了（不豁免）。
  if (registered.length === 0) return false;
  // tip 侧多出 / 少出提交 ⇒ 有额外未复核提交（或登记的交付没被带上）⇒ 不豁免。
  if (tip.length !== registered.length) return false;
  for (let index = 0; index < registered.length; index += 1) {
    const registeredPatch = registered[index]?.patchId ?? null;
    const tipPatch = tip[index]?.patchId ?? null;
    // 空改动提交 / 探针判不了 ⇒ 证不了（不猜、不豁免）。
    if (registeredPatch === null || tipPatch === null) return false;
    // 逐提交不等价 ⇒ 不是同一份交付的重写链。
    if (registeredPatch !== tipPatch) return false;
  }
  return true;
}

/**
 * 一致性闸的**唯一判据**（纯函数、零 IO）。
 *
 * 判序：登记头缺 ⇒ unknown（不阻断）→ 分支 tip 缺 ⇒ unknown（不阻断）→ 相等 ⇒ consistent
 *   → 不等 ⇒ diverged（阻断与否看「并回是不是空动作」）。
 */
export function judgeDeliveryHeadTip(facts: DeliveryHeadTipFacts): DeliveryHeadTipVerdict {
  const branch = facts.branch;
  const registeredHead = facts.registeredHead;
  const branchTip = facts.branchTip;

  if (registeredHead === null) {
    return {
      kind: 'unknown',
      blocking: false,
      branch,
      registeredHead: null,
      branchTip: null,
      uniqueCommitCount: null,
      changedFiles: null,
      rebasedChain: null,
      why: `信封没有交付登记头（workspace.headCommit）—— 判不了，不阻断（${facts.probeNote ?? '登记头缺失'}）`,
    };
  }
  if (branchTip === null) {
    return {
      kind: 'unknown',
      blocking: false,
      branch,
      registeredHead,
      branchTip: null,
      uniqueCommitCount: null,
      changedFiles: null,
      rebasedChain: null,
      why: `交付分支 ${branch} 的 tip 在合并根里拿不到 —— 判不了，不阻断（${facts.probeNote ?? '分支引用不在合并根'}）`,
    };
  }
  if (registeredHead === branchTip) {
    return {
      kind: 'consistent',
      blocking: false,
      branch,
      registeredHead,
      branchTip,
      uniqueCommitCount: facts.uniqueCommitCount,
      changedFiles: facts.changedFiles,
      rebasedChain: null,
      why: `交付登记头与分支 tip 一致（${registeredHead}）—— 并回的就是登记过的那份`,
    };
  }

  // diverged：并回是不是空动作？空动作 ⇒ 既有「已并回」形态不得改变（不阻断）。
  const alreadyOnBaseline = facts.alreadyOnBaseline === true;
  const sameTree = facts.sameTreeAsMergePoint === true;
  // rebase 重写链的**窄豁免**（@since task_1798621012056_77 · R3）：登记交付与 tip 侧的
  //   重写链**逐提交 patch 等价**、且 tip 侧**不许多出提交** ⇒ 并回不引入新内容 ⇒ 放行。
  //   判不了（facts.rebasedChain 缺省 / null）⇒ 不豁免（既有形态不变，不猜）。
  const rebasedChain = facts.rebasedChain ?? null;
  const rebasedEquivalent = isRebasedChainEquivalent(rebasedChain);
  const blocking = !alreadyOnBaseline && !sameTree && !rebasedEquivalent;
  const countText = facts.uniqueCommitCount === null ? '提交数判不了' : `${facts.uniqueCommitCount} 个提交`;
  const filesText = renderChangedFiles(facts.changedFiles);
  const emptyAction = alreadyOnBaseline
    ? '分支 tip 已在基线血统上（并回是空动作）'
    : sameTree
      ? '登记头的树与并回点同树（并回是空动作）'
      : rebasedEquivalent
        ? `tip 侧的 rebase 重写链与登记交付链逐提交 patch 等价（${rebasedChain?.registered.length ?? 0} 枚提交 patch-id 全等、tip 侧无额外提交）⇒ 并回不引入新内容`
        : null;
  return {
    kind: 'diverged',
    blocking,
    branch,
    registeredHead,
    branchTip,
    uniqueCommitCount: facts.uniqueCommitCount,
    changedFiles: facts.changedFiles,
    rebasedChain: rebasedChain === null ? null : {
      equivalent: rebasedEquivalent,
      registeredCommitCount: rebasedChain.registered.length,
      tipCommitCount: rebasedChain.tip.length,
    },
    why: blocking
      ? `交付登记头（${registeredHead}）与分支 ${branch} 的 tip（${branchTip}）分叉：tip 相对登记头独有 ${countText}，改动文件：${filesText} —— 并回会把这些未经复核 / 门禁 / 写范围审计的提交带进主线。${DELIVERY_HEAD_TIP_REGUIDE}`
      : `交付登记头（${registeredHead}）与分支 ${branch} 的 tip（${branchTip}）分叉（tip 相对登记头独有 ${countText}，改动文件：${filesText}），但 ${emptyAction} ⇒ 放行（并回不引入新内容）`,
  };
}
