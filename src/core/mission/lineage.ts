/**
 * 文件职责：**编组任务关单前的「交付血统」判据**（纯逻辑，无 IO）——
 *   回答「这条编组任务里的交付，落在 master 血统上了吗」。
 *
 * 背景（mission_1797133068050_9，2026-12-13 实证家族）：
 *   P0 webboot 修复那一单被关成 done、周报记「一次通过」，但**交付 commit 从未落在 master 血统** ——
 *   前端坏半天才被发现。关单那一刻没人问过血统，于是「板上 done」被当成了「已落地」。
 *
 * 口径（SPEC §1）：
 *   1. 判据只对**有 headCommit 的 completed 交付**生效（没有交付证据 = 没有可判的对象，跳过）；
 *   2. `git merge-base --is-ancestor <headCommit> origin/master` 不成立 ⇒ 该交付**不在 master 血统**；
 *   3. 不在血统的交付里，**含代码改动**的（changedFiles 有 reports/ 之外的文件）⇒ 关单被拒；
 *   4. **纯报告交付**（changedFiles 全在 reports/ 下）或 **allowEmptyDelivery** ⇒ 豁免放行
 *      （报告分支从不合并是设计事实，不是漏合）；
 *   5. 探针给不出结论（origin/master 缺失 / git 不可用）⇒ **跳过校验并留痕，不误杀**。
 *
 * 分层：本模块**只判**（纯函数 + 端口类型），不跑 git、不读仓库、不写状态 ——
 *   git 探针由服务侧注入（见 manager.ts 的 deliveryLineageGuard 端口），
 *   core 不读账本、也不自己开进程（与「关单守门端口」同一纪律：core 只认结论）。
 *
 * @since mission_1797133068050_9
 */

import type { MissionView } from '../types';

/** 报告目录前缀：落在它下面的交付**不算代码改动**（报告分支从不合并是设计事实）。 */
export const MISSION_REPORTS_PATH_PREFIX = 'reports/';

/**
 * 一条交付的证据（由服务侧从交付审计里搬来）。
 *
 * why 不是 CharacterTask 的字段：交付审计（headCommit / changedFiles）属于**工作区收尾**的事实，
 *   任务记录本身不背它（core 的任务契约面不扩字段 —— 见 types.ts 的契约纪律）。
 */
export interface MissionDeliveryEvidence {
  /** 交付这条的角色任务 id（关单被拒时要点名它）。 */
  readonly taskId: string;
  /** 交付落地的 commit（空串 = 没有交付证据，跳过判定）。 */
  readonly headCommit: string;
  /** 本次交付改动的文件（repo-relative POSIX 路径）。 */
  readonly changedFiles: readonly string[];
  /** 交付合同声明了「允许空交付」⇒ 豁免血统校验（合同面显式声明的合法例外）。 */
  readonly allowEmptyDelivery?: boolean;
}

/** 血统探针的结论。 */
export type MissionLineageProbeResult =
  /** 该 commit 已是 origin/master 的祖先（在 master 血统上）。 */
  | 'ancestor'
  /** 该 commit 不在 master 血统上。 */
  | 'off-master'
  /** 判不了（origin/master 缺失 / git 不可用 / commit 不存在）⇒ 跳过，不误杀。 */
  | 'unknown';

/**
 * 血统探针端口（同步）：给定 commit 给出结论。
 *
 * why 同步：关单走的是命令总线（同步语义），守门不能是异步的 ——
 *   同步探针 = 一次 `git merge-base --is-ancestor`（毫秒级），由服务侧实现并自己控超时。
 */
export type MissionLineageProbe = (commit: string) => MissionLineageProbeResult;

/** 越线的一条交付（关单被拒时逐条点名）。 */
export interface MissionLineageViolation {
  readonly taskId: string;
  readonly commit: string;
  /** 触发判定的改动文件（reports/ 之外的那些）。 */
  readonly changedFiles: readonly string[];
}

/** 血统判定的结论。 */
export interface MissionLineageVerdict {
  /** true = 没有越线的代码交付（可以关单）。 */
  readonly ok: boolean;
  /** 越线清单（ok=false 时非空；一条都不少）。 */
  readonly violations: readonly MissionLineageViolation[];
  /** 跳过原因（没有交付证据 / 探针判不了）—— 留痕用，让人知道「哪些没查」。 */
  readonly skipped: readonly string[];
}

/**
 * 关单守门端口（血统）：给定编组任务给出判定结论。
 *
 * 缺省 = 不设守门（行为与此前完全一致）—— 由组合根/服务侧注入，
 * core 只认结论、不自己跑 git、不读仓库（与 requirement-gate 守门同一纪律）。
 */
export type MissionDeliveryLineageGuard = (mission: MissionView) => MissionLineageVerdict;

/** 路径归一：去掉前导 './' 与尾部 '/'（判定只看目录归属，不看写法）。 */
function normalizePath(raw: string): string {
  let value = raw.trim();
  while (value.startsWith('./')) value = value.slice(2);
  while (value.endsWith('/')) value = value.slice(0, -1);
  return value;
}

/** 这个路径是不是落在 reports/ 下（报告交付豁免）。 */
export function isReportOnlyPath(raw: string): boolean {
  const value = normalizePath(raw);
  return value === 'reports' || value.startsWith(MISSION_REPORTS_PATH_PREFIX);
}

/**
 * 这次交付是不是**纯报告**（改动全在 reports/ 下）。
 *
 * why 纯报告要豁免：报告分支**从不合并**是设计事实（SPEC §1.4）——
 *   把「报告没合进 master」当违规，等于把设计事实当事故，守卫就会天天误杀。
 * 空改动集算纯报告（没有代码改动就没有「代码没落地」这回事；
 *   零改动交付另有交付门（zero_change）在把关，不在本守卫的口径里）。
 */
export function isReportOnlyDelivery(changedFiles: readonly string[]): boolean {
  return changedFiles.every((file) => isReportOnlyPath(file));
}

/** 越线交付的展示串（关单拒绝时逐条点名：任务 id ↔ commit）。 */
export function describeLineageViolation(violation: MissionLineageViolation): string {
  const files = violation.changedFiles.length > 0 ? `（改动 ${violation.changedFiles.join('、')}）` : '';
  return `任务 ${violation.taskId} 的交付 commit ${violation.commit} 不在 master 血统${files}`;
}

/**
 * 判定一批交付证据的血统（纯函数 —— 探针由调用方注入，本函数自己不碰 git）。
 *
 * @param evidence 编组任务内 **completed 且有交付证据** 的那批交付。
 * @param probe 血统探针（服务侧注入）。
 */
export function evaluateMissionDeliveryLineage(
  evidence: readonly MissionDeliveryEvidence[],
  probe: MissionLineageProbe
): MissionLineageVerdict {
  const violations: MissionLineageViolation[] = [];
  const skipped: string[] = [];

  for (const item of evidence) {
    const commit = item.headCommit.trim();
    if (commit.length === 0) {
      skipped.push(`任务 ${item.taskId}：没有交付 commit（跳过）`);
      continue;
    }
    let result: MissionLineageProbeResult;
    try {
      result = probe(commit);
    } catch {
      // 探针炸了 = 判不了 ⇒ 跳过（不误杀）。理由进 skipped 留痕。
      result = 'unknown';
    }
    if (result === 'ancestor') continue;
    if (result === 'unknown') {
      skipped.push(`任务 ${item.taskId}：commit ${commit} 判不了（origin/master 缺失或 git 不可用，跳过）`);
      continue;
    }
    // 不在 master 血统：先看豁免（空交付合同 / 纯报告），再看是不是代码改动。
    if (item.allowEmptyDelivery === true) {
      skipped.push(`任务 ${item.taskId}：commit ${commit} 不在 master 血统，但交付合同声明 allowEmptyDelivery（豁免）`);
      continue;
    }
    if (isReportOnlyDelivery(item.changedFiles)) {
      skipped.push(`任务 ${item.taskId}：commit ${commit} 不在 master 血统，但交付是纯报告（豁免）`);
      continue;
    }
    const codeFiles = item.changedFiles.filter((file) => !isReportOnlyPath(file));
    violations.push({ taskId: item.taskId, commit, changedFiles: codeFiles });
  }

  return { ok: violations.length === 0, violations, skipped };
}

/** 空结论（没有要判的交付 ⇒ 放行）。 */
export const EMPTY_LINEAGE_VERDICT: MissionLineageVerdict = {
  ok: true,
  violations: [],
  skipped: [],
};

/* ── 默认守门登记处（组合根注入用）────────────────────────────────────────────
 *
 * why 是模块级而不是构造参数：mission manager 在两个组合根里构造（main-entry / gateway），
 *   而守门要的**证据与 git 探针住在服务侧**（task-service）—— 两者不在同一条构造链上，
 *   硬塞进构造参数就得改两个组合根（本次范围内不允许改）。
 * 登记处是**单一真相**：manager 优先用自己构造参数上的守门，缺省才问登记处；
 *   没登记 ⇒ 不设守门（行为与此前逐字一致）。
 */
let registeredLineageGuard: MissionDeliveryLineageGuard | null = null;

/** 登记默认守门（服务侧在拿到证据与探针之后登记；传 null = 撤下）。 */
export function setMissionDeliveryLineageGuard(guard: MissionDeliveryLineageGuard | null): void {
  registeredLineageGuard = guard;
}

/** 取默认守门（没登记 = null = 不设守门）。 */
export function getMissionDeliveryLineageGuard(): MissionDeliveryLineageGuard | null {
  return registeredLineageGuard;
}
