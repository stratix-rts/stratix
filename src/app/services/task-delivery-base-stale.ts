/**
 * 文件职责：**交付门禁「基线漂移复核」的纯契约面**（@since task_1797688376238_38 ·
 *   事故 task_1797678972802_5 / mission_1797670114688_1）—— 分类码、证据形状与人话一行。
 *
 * 事故形状（2026-12-19 晚班，task_1797678972802_5）：
 *   任务跑了 46 分钟，期间 master 前进（修掉了 `spike-scene.ts(22) TS2578`）；
 *   交付门禁仍按**旧基线**跑验收命令 ⇒ 撞上 master 已修的红线 ⇒
 *   `failed(verification_failed)` ⇒ 编组 mission 连坐 cancelled。
 *   改动与该文件零交集（typecheck 主面 0 错）—— **健康交付被误判为失败**。
 *
 * 复核口径（只加这一条路径，不动门禁严格度）：
 *   ① 门禁红了（verification_failed）**且**集成分支领先本单登记基点 ⇒ 自动做一次
 *      「并上集成分支重跑门禁」的复核（实现见 `task-delivery-base-stale-node.ts`）；
 *   ② 并基线复跑**通过** ⇒ 本单**不判 failed**，落分类码 `base_stale_resolved`
 *      （附 baseCommit / master head / 漂移提交清单证据）；
 *   ③ 并基线复跑**仍红** ⇒ 维持 failed（失败码词表**不动**），但失败原因要能区分
 *      「基线漂移已排除」（分类码 `base_stale_excluded`）；
 *   ④ 复核**判不了**（合不上 / 现场不可复现）⇒ 不下结论，维持原判定
 *      （分类码 `base_stale_unavailable`）。
 *   ⑤ 复核落点**装不下**（磁盘预检全落点不足 / worktree add 撞 ENOSPC）⇒ 明确拒绝，
 *      分类码 `disk_short`（契约面见 `./task-delivery-base-stale-disk.ts`）——
 *      人话出口同样要带这个码，不许把「磁盘满」错挂成「判不了」。
 *   ⑥ **「已排除」必须有 git 证据**（@since task_1798278306812_102 · 事故 task_1798265281839_67）：
 *      复核在临时 worktree 里并基线，用完即删 ⇒ 仓库里原本一点痕迹都不留 ⇒ 审计上只剩
 *      一句 mergedHead（还常常与 masterHead 同 sha，快进合并时分不清「并过」与「没并过」）。
 *      now：并基线那一段留**可追溯的 git 证据**（合并提交 + 树哈希 + 父提交 + 证据引用），
 *      `base_stale_excluded` **仅在**证据成立（两侧血统都在复跑现场里）**且**复跑仍红时
 *      才允许出现；证据不成立 ⇒ 死因保持基线相关分类（`base_stale_unavailable`），
 *      **不许**断言「已排除」。
 *
 * why 本文件**零 import**（纯契约面）：它要被 `task-service.ts` 引用（任务回执与失败原因
 *   都要那一行人话），而 task-service 在**客户端入口的静态 import 图**里 ——
 *   那条链上不许出现任何运行时 Node 内建模块（`src/app/main/__tests__/client-import-graph.test.ts`
 *   钉着）。复核本体要跑 git / 建 worktree ⇒ 那些实现在 `-node.ts` 那份里，
 *   只有门禁（G2）那条链引它。
 *   本文件对 `./task-delivery-base-stale-disk.ts` 的引用不破这条纪律 —— 那份同为零 import
 *   的纯契约面（分类码 + 纯函数判据），链上依旧没有运行时 Node 内建模块。
 */

import { BASE_STALE_DISK_SHORT_CODE } from './task-delivery-base-stale-disk';

/**
 * **验收环境自持**的准备结果（@since task_1798239073346_14 · 单 A · mission_1798238390079_5）。
 *
 * what：G2 交付门禁跑验收命令**之前**必须把现场备齐 —— world 路径补齐 + dev 回退物化；
 *   两者都做不到 ⇒ **判不了**（落分类码 `verification_environment_unavailable`），
 *   **绝不**落 `verification_failed` 误杀健康交付。
 *
 * why 这个形状落在纯契约面（本文件零 import）：交付门禁本体（`task-delivery-node.ts`）与
 *   基线漂移复核的临时工作区（`task-delivery-base-stale-node.ts`）是**两个现场**，
 *   两者必须用**同一把尺**补齐 —— 形状（入参 / 出参）只有一份，实现才谈得上「同一把尺」。
 */
export interface VerificationEnvironmentPreparation {
  /** ready = 环境齐备（可跑命令）；unavailable = 补不齐 ⇒ 门禁判不了。 */
  readonly status: 'ready' | 'unavailable';
  /** 解析到的 world 仓路径（没命中 = null ⇒ 不注入 STRATIX_WORLD_PATH）。 */
  readonly worldPath: string | null;
  /** 本次是否真的补跑过一次 dev 回退物化（false = 现场本就齐备 / 无需物化）。 */
  readonly materialized: boolean;
  /** 判不了的原因（人话；status=unavailable 时有值）。 */
  readonly reason?: string;
}

/** 分类码：并基线复跑通过 —— 基线漂移已消解，本单不判 failed。 */
export const BASE_STALE_RESOLVED_CODE = 'base_stale_resolved';
/** 分类码：并基线复跑仍红 —— 基线漂移已排除（失败另有其因）。 */
export const BASE_STALE_EXCLUDED_CODE = 'base_stale_excluded';
/** 分类码：复核判不了（合不上 / 建不出复核工作区 / 现场不可复现）—— 不下结论，维持原判定。 */
export const BASE_STALE_UNAVAILABLE_CODE = 'base_stale_unavailable';

/**
 * base_stale 复核的**终局处置**分类（处置明确不静默 · @since task_1798355116812_6）。
 *
 * SPEC（mission_1798354259091_1）：base_stale 不许静默判不了 —— 二选一并写明理由：
 *   a) 按任务合同重基准到当前 origin/master 重跑验收（`rebase_and_rerun`）；
 *   b) 标记 `base_stale` 终态交父会话裁决（`mark_for_parent_review`）。
 *
 * **本通道的裁决与理由（写在代码里，不写在嘴上）**：
 *   - 并基线复跑**走通了**（resolved / excluded）⇒ 处置就是 a)：复核现场本来就是
 *     「交付 + 当前集成分支头」的真合并树，验收命令已在新基线上**真跑过一遍** ——
 *     「重基准重验」的实质已落地，结论由复跑给出，不需要再重基准一次。
 *   - 并基线**走不通**（unavailable / disk_short）⇒ 处置是 b)：复核现场自己都落不成提交
 *     （git add/commit 失败）或建不出来 ⇒ 同一形态的现场上按合同重跑验收同样跑不了；
 *     且复核本体是**只读重跑**（不重写登记基点、不动 worker 工作树）⇒ 自动重基准在本通道
 *     既不可达也不该做（worker 成果保留、工作树不丢）。终态标记 + 审计留痕
 *     （`sceneCaptureFailure`）交父会话裁决 —— 返修 / 重派 / 修现场由父会话定，
 *     不静默吞掉。
 */
export const BASE_STALE_DISPOSITION_REBASE_AND_RERUN = 'rebase_and_rerun';
export const BASE_STALE_DISPOSITION_MARK_FOR_PARENT_REVIEW = 'mark_for_parent_review';

export type BaseStaleDisposition =
  | typeof BASE_STALE_DISPOSITION_REBASE_AND_RERUN
  | typeof BASE_STALE_DISPOSITION_MARK_FOR_PARENT_REVIEW;

/**
 * **并基线的 git 证据**（@since task_1798278306812_102 · 事故 task_1798265281839_67）。
 *
 * 事故形状：复核在**临时 worktree** 里并基线、复跑，结束时把临时 worktree 删了 ⇒
 *   仓库里**一点痕迹都没留下**：审计里只有一句「mergedHead」，而 mergedHead 与
 *   masterHead 常常是同一个 sha（快进合并）⇒ 从审计上根本分不清「并基线真发生了」
 *   与「并基线没发生 / 快进到集成分支头」。于是「基线漂移已排除（base_stale_excluded）」
 *   这句断言可以**零证据**地出现在失败原因里 —— 审计失真。
 *
 * 本形状就是那份**可追溯的 git 证据**：
 *   - `mergedHead` / `mergedTree` / `mergedParents` = 并基线之后那个提交及其树、父提交
 *     （父提交 ≥ 2 ⇒ 是**真合并提交**，不是快进 ⇒ 「并集成分支」这件事在 git 里看得见）；
 *   - `sceneHead` / `sceneTree` = **复跑命令实际跑的那棵树**（把未提交现场落成提交后
 *     的头与树；现场本来就干净时为 null —— 此时 sceneTree = mergedTree）；
 *   - `deliveryHeadIncluded` / `integrationHeadIncluded` = 两侧的血统都在复核现场里
 *     （合并真的把「本单交付」与「集成分支」合到一起了）；
 *   - `evidenceRef` / `evidenceCommit` = 落进仓库的证据引用（`refs/stratix/…`）——
 *     临时 worktree 删掉后，证据对象**仍然可复核**（`git show <ref>` 看得到复跑现场）。
 */
export interface BaseStaleMergeEvidence {
  /** 并基线之后的提交（复核工作区 HEAD）。 */
  readonly mergedHead: string;
  /** 并基线提交的树哈希。 */
  readonly mergedTree: string;
  /** 并基线提交的父提交清单（长度 ≥ 2 ⇒ 真合并提交；1 ⇒ 快进）。 */
  readonly mergedParents: readonly string[];
  /** 复核现场提交（把未提交现场落成提交后的头；现场本来干净 ⇒ null）。 */
  readonly sceneHead: string | null;
  /** 复核现场树哈希（**复跑命令实际跑的那棵树**；现场本来干净 ⇒ = mergedTree）。 */
  readonly sceneTree: string | null;
  /** 交付头是否在复核现场的血统里。 */
  readonly deliveryHeadIncluded: boolean;
  /** 集成分支头是否在复核现场的血统里。 */
  readonly integrationHeadIncluded: boolean;
  /** 证据引用（`refs/stratix/base-stale-recheck/…`）—— 可用 git 直接复核。 */
  readonly evidenceRef: string | null;
  /** 证据引用指向的提交（= 复核现场提交；没落引用 ⇒ null）。 */
  readonly evidenceCommit: string | null;
}

/** 复核跑过的一条命令（含判定口径）。 */
export interface BaseStaleRecheckCommand {
  /** 命令类别：合同命令 / 类型耦合扫（与交付审计里的 kind 同名，便于对照）。 */
  readonly kind: 'contract' | 'type-coupling-sweep';
  readonly command: string;
  readonly exitCode: number;
  readonly timedOut: boolean;
  readonly durationMs: number;
  /** 是否复跑过（偶发红口径：首跑红、复跑绿 ⇒ 判定取复跑）。 */
  readonly reran: boolean;
}

/**
 * **复核现场 git 落证失败**的诊断证据（可诊断 · @since task_1798355116812_6）。
 *
 * 背景（实证 task_1798348111844_15 / mission_1798354259091_1）：任务运行期间
 *   origin/master 推进，交付复核走并基线路径时报 `base_stale_unavailable`：
 *   「并基线的 git 证据不成立：复核现场落不成提交（git add 失败）」—— 审计里**没有**
 *   git add 失败的路径与 git stderr 原文，复核静默判不了，父会话无从诊断。
 * now：失败的 git 命令 + stderr 原文 + 退出码 + 失败当场**已排进索引区**的路径清单
 *   （`git diff --cached` 当场读；读不出也如实留痕）一起写进审计的
 *   `baseStale.sceneCaptureFailure`。
 *
 * 形状不变纪律：键**只在**「并基线之后、把复核现场落成证据提交这一步真失败了」时出现
 *   （没走到这一步 / 失败在别处 ⇒ 键不出现）。
 */
export interface BaseStaleSceneCaptureFailure {
  /** 失败的 git 子命令（人话重建，不含 `-c` 身份参数）。 */
  readonly command: string;
  /** git stderr 原文（空串 = git 没吐 stderr）。 */
  readonly stderr: string;
  /** git 退出码。 */
  readonly exitCode: number;
  /** 失败当场已排进索引区的路径清单（工作树相对路径，已排序；空 = 没排进任何路径）。 */
  readonly stagedPaths: readonly string[];
  /** 索引区路径清单**读不出来**时的原因（人话；读得出 ⇒ 不出键）。 */
  readonly stagedPathsError?: string;
}

/** 基线漂移复核的证据（落进交付审计的 `baseStale` 键）。 */
export interface BaseStaleEvidence {
  /** 分类码（resolved / excluded / unavailable）。 */
  readonly code: string;
  /** 本单登记基点。 */
  readonly baseCommit: string;
  /** 集成分支引用（refs/remotes/origin/master 或 refs/heads/master）。 */
  readonly masterRef: string;
  /** 集成分支头（复核时的 master head）。 */
  readonly masterHead: string;
  /** 漂移提交清单（基点..集成分支头，按时间正序；超上限截断）。 */
  readonly driftedCommits: readonly string[];
  /** 漂移提交总数（清单被截断时大于清单长度）。 */
  readonly driftedCommitCount: number;
  /** 漂移提交清单是否被截断。 */
  readonly driftedCommitsTruncated: boolean;
  /** 并基线后的头（判不了时为 null）。 */
  readonly mergedHead: string | null;
  /** 复核跑过的命令与判定。 */
  readonly recheck: readonly BaseStaleRecheckCommand[];
  /**
   * 并基线的 git 证据（@since task_1798278306812_102）。
   *
   * 形状不变纪律：**键只在并基线真的发生过时出现**（没并上 / 压根没走到并基线 ⇒ 键不出现）；
   *   证据不完整时键也在（留痕：合并过了，但证据缺哪一环写进 reason）。
   *   有了它，「基线漂移已排除」才是一句**有 git 证据**的断言（见 `baseStaleExclusionIsEvidenced`）。
   */
  readonly merge?: BaseStaleMergeEvidence;
  /**
   * 终局处置（处置明确不静默 · @since task_1798355116812_6）：resolved / excluded ⇒
   *   `rebase_and_rerun`（并基线复跑本身就是「在新基线上重跑验收」的落地）；
   *   unavailable / disk_short ⇒ `mark_for_parent_review`（终态标记交父会话裁决，
   *   理由见处置常量注释）。可选键的原因：生产路径**必写**（复核本体每个出口都落处置），
   *   类型容忍既有审计回读。
   */
  readonly disposition?: BaseStaleDisposition;
  /** git 落证失败的诊断（见 `BaseStaleSceneCaptureFailure`；只在落证真失败时出现）。 */
  readonly sceneCaptureFailure?: BaseStaleSceneCaptureFailure;
  /** 判不了 / 未通过的原因（人话）。 */
  readonly reason?: string;
}

/**
 * 「基线漂移已排除」这句断言**有没有 git 证据**（@since task_1798278306812_102）。
 *
 * 判据（缺一即不算数）：
 *   ① 分类码本身是 `base_stale_excluded`；
 *   ② 证据键在（`merge` 存在）；
 *   ③ 并基线提交与树哈希都在（空串 = 没并上）；
 *   ④ 交付头与集成分支头**两侧**都在复核现场的血统里（合并真把两边合到一起了）；
 *   ⑤ 证据**留在仓里**（`evidenceRef` / `evidenceCommit` 在）—— 追不回来的 sha 不算证据。
 *
 * why 要有这道闸：事故 task_1798265281839_67 里「基线漂移已排除」是在**零 git 证据**下
 *   写进失败原因的（复核的临时 worktree 用完即删，仓库里一点痕迹都没留下）——
 *   断言一旦无证据，「基线漂移」与「本单交付做砸了」就再也分不开。
 */
export function baseStaleExclusionIsEvidenced(evidence: BaseStaleEvidence): boolean {
  if (evidence.code !== BASE_STALE_EXCLUDED_CODE) return false;
  const merge = evidence.merge;
  if (!merge) return false;
  if (merge.mergedHead.length === 0 || merge.mergedTree.length === 0) return false;
  if (!merge.deliveryHeadIncluded || !merge.integrationHeadIncluded) return false;
  return merge.evidenceRef !== null && merge.evidenceCommit !== null;
}

/**
 * 「判不了」是否带**可诊断**的 git 落证失败证据（@since task_1798355116812_6）。
 *
 * 判据：分类码是 unavailable **且** `sceneCaptureFailure` 在 **且** stderr 原文非空。
 * why：base_stale 判不了不许静默 —— 有 git 落证失败时，审计必须能直接回答
 *   「哪条 git 命令、吐了什么」；人话出口（`baseStaleNotice`）用它决定要不要点名诊断键。
 */
export function baseStaleUnavailableIsDiagnosed(evidence: BaseStaleEvidence): boolean {
  if (evidence.code !== BASE_STALE_UNAVAILABLE_CODE) return false;
  const failure = evidence.sceneCaptureFailure;
  return failure !== undefined && failure.stderr.trim().length > 0;
}

/**
 * 基线漂移复核结论 → 人话一行（落进任务回执 / 失败原因）。
 *
 * 三种结论三句话，机器可辨的分类码写在括号里：
 *   - resolved ⇒ 「交付门禁基线漂移复核（base_stale_resolved）」；
 *   - excluded ⇒ 「基线漂移已排除（base_stale_excluded）」—— 失败另有其因；
 *   - disk_short ⇒ 「交付门禁基线漂移复核（disk_short）」—— 落点装不下，明确拒绝（附清理线索）；
 *   - unavailable ⇒ 「基线漂移复核判不了（base_stale_unavailable）」。
 *
 * why 单独给一行而不是只塞进审计字段：审计是证据，回执/失败原因是**给人看的那一句** ——
 * 复核结论必须能在任务记录里一眼看见（不然「误判失败被救回来了」这件事没人知道）。
 */
export function baseStaleNotice(evidence: BaseStaleEvidence | undefined): string | null {
  if (!evidence) return null;
  const drift = `登记基点 ${evidence.baseCommit.slice(0, 8)}；` +
    `集成分支 ${evidence.masterRef}@${evidence.masterHead.slice(0, 8)}；` +
    `漂移提交 ${evidence.driftedCommitCount} 条`;
  if (evidence.code === BASE_STALE_RESOLVED_CODE) {
    return `交付门禁基线漂移复核（${BASE_STALE_RESOLVED_CODE}）：并上集成分支复跑通过（${drift}）`;
  }
  if (evidence.code === BASE_STALE_EXCLUDED_CODE) {
    // 「已排除」是**断言**：没有 git 证据支撑时绝不断言（审计失真修复 · @since task_1798278306812_102）。
    //   正常路径下证据由复核本体保证（excluded 只在证据成立时落）；这里是**第二道防线** ——
    //   任何别的产出者把码写成 excluded 而没带证据时，这行人话不许跟着说「已排除」。
    if (!baseStaleExclusionIsEvidenced(evidence)) {
      return `基线漂移复核判不了（${BASE_STALE_UNAVAILABLE_CODE}）：复跑仍红，但并基线的 git 证据不成立（${evidence.reason ?? '见审计'}）`
        + `；处置=${BASE_STALE_DISPOSITION_MARK_FOR_PARENT_REVIEW}`;
    }
    const merge = evidence.merge!;
    const scene = merge.sceneHead ?? merge.mergedHead;
    return `基线漂移已排除（${BASE_STALE_EXCLUDED_CODE}）：并上集成分支复跑仍红（${drift}；并基线提交 ${merge.mergedHead.slice(0, 8)}；复跑现场 ${scene.slice(0, 8)}）`;
  }
  if (evidence.code === BASE_STALE_DISK_SHORT_CODE) {
    // 磁盘满是「判得出、拒绝做」而不是「判不了」：复述 reason（磁盘满 + 余量读数 + 清理线索），
    //   分类码写码本身 —— 不许落进 unavailable 分支把磁盘满错挂成 base_stale_unavailable。
    return `交付门禁基线漂移复核（${BASE_STALE_DISK_SHORT_CODE}）：${evidence.reason ?? '见审计'}`;
  }
  if (evidence.code === BASE_STALE_UNAVAILABLE_CODE) {
    // 处置明确不静默（@since task_1798355116812_6）：判不了的人话一行必须把「接下来怎么办」
    //   说出口（终态标记交父会话裁决）；带 git 落证失败诊断时再点名诊断键 —— 父会话
    //   第一眼就能拿到 stderr 去诊断，不用翻审计 JSON。
    const diagnosed = baseStaleUnavailableIsDiagnosed(evidence);
    return `基线漂移复核判不了（${BASE_STALE_UNAVAILABLE_CODE}）：${evidence.reason ?? '见审计'}`
      + `；处置=${evidence.disposition ?? BASE_STALE_DISPOSITION_MARK_FOR_PARENT_REVIEW}`
      + (diagnosed ? '（git 落证失败已留痕审计 sceneCaptureFailure：失败命令/stderr/现场路径清单）' : '');
  }
  // 未知分类码：逐字保持既有出口（不动词表之外的行为）。
  return `基线漂移复核判不了（${BASE_STALE_UNAVAILABLE_CODE}）：${evidence.reason ?? '见审计'}`;
}
