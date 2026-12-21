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

/** 分类码：并基线复跑通过 —— 基线漂移已消解，本单不判 failed。 */
export const BASE_STALE_RESOLVED_CODE = 'base_stale_resolved';
/** 分类码：并基线复跑仍红 —— 基线漂移已排除（失败另有其因）。 */
export const BASE_STALE_EXCLUDED_CODE = 'base_stale_excluded';
/** 分类码：复核判不了（合不上 / 建不出复核工作区 / 现场不可复现）—— 不下结论，维持原判定。 */
export const BASE_STALE_UNAVAILABLE_CODE = 'base_stale_unavailable';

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
  /** 判不了 / 未通过的原因（人话）。 */
  readonly reason?: string;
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
    return `基线漂移已排除（${BASE_STALE_EXCLUDED_CODE}）：并上集成分支复跑仍红（${drift}）`;
  }
  if (evidence.code === BASE_STALE_DISK_SHORT_CODE) {
    // 磁盘满是「判得出、拒绝做」而不是「判不了」：复述 reason（磁盘满 + 余量读数 + 清理线索），
    //   分类码写码本身 —— 不许落进 unavailable 分支把磁盘满错挂成 base_stale_unavailable。
    return `交付门禁基线漂移复核（${BASE_STALE_DISK_SHORT_CODE}）：${evidence.reason ?? '见审计'}`;
  }
  return `基线漂移复核判不了（${BASE_STALE_UNAVAILABLE_CODE}）：${evidence.reason ?? '见审计'}`;
}
