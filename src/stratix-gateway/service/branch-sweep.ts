/**
 * 文件职责：**分支清扫** —— 终态任务分支的退役出口（gate0 候选 + 三桶判据 + 登记册回填）。
 *
 * 背景（SPEC · 分支生命周期托管，设计稿 `docs/design/branch-lifecycle.md`，mission_1797605240693_4）：
 *   2026-12-19 真机批量回收 451 条保留工作区后，登记册 `state='retained'` 归零 ⇒
 *   只考察 retained 的旧口径把分支清扫的候选集清成 0 条 —— **批量回收反而把分支清扫弄瞎**。
 *   本模块按设计稿 §1.0 重建候选集：`state ∈ {retained, reclaimed}` + 任务终态 + 编组终相 +
 *   静默期已过 + 分支存在 + 未被任何工作区 checkout + 形态白名单。
 *
 * 分层（与既有 Node 侧模块同款）：
 *   - **判据**（纯函数）：`decideBranchSweepCandidate`（gate0 候选）+ `classifyBranchSweep`（三桶归类）；
 *   - **事实与动作**在本模块（git + fs + 登记处回填 + 审计行）。
 *
 * 纪律（设计稿 §4.3 熔断 / 护栏 —— 本单最要紧的一条）：
 *   1. **删支闸缺省全关**：判据照跑、清单照出，删除动作只有 owner 明确放闸才开
 *      （`deleteBranches` 缺省 false ⇒ 本单上线形态 = 干跑清单）；
 *   2. **gate2 恒关**：设计稿 §6.3-2 实测 0/362 正样本 ⇒ 没有安全证据就不放（`gate2Enabled` 缺省 false）；
 *   3. **fail-closed**：git 非零 / 超时 ⇒ error 桶，绝不自动删；
 *   4. **dry-run 只读**：不删分支、不写登记册、不写审计；
 *   5. **形态白名单**：形态外（人建的 master / release / feature）永不进候选，哪怕 tip 是 master 祖先。
 *
 * @since task_1797614876281_11（mission_1797614575424_12 / P2 · 分支清扫 gate0 落地）
 */

import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';

import { isTerminalPhase, type MissionPhase } from '@stratix-rts/task-engine';

import {
  readTaskWorkspaceRegistry,
  type TaskWorkspaceRegistryEntry,
} from '../../app/services/task-workspace-lifecycle-node';
import { deleteBranch } from '../../app/services/task-workspace-reclaim-node';

// ============================================================================
// 常量（护栏）
// ============================================================================

/** 单轮分支清扫上限（设计稿 §4.3-2；独立于工作区回收的 200 计数，超出的留下一轮）。 */
export const DEFAULT_BRANCH_SWEEP_LIMIT = 200;

/** 单轮 git 失败率熔断阈值（设计稿 §4.3-3）：`failed / scanned > 20%` ⇒ 立即中止本轮。 */
export const DEFAULT_BRANCH_SWEEP_FAILURE_RATE = 0.2;

/** 连续熔断几轮 ⇒ 自动降级 tag-only（设计稿 §4.3-3；人工复位 = 删掉状态文件）。 */
export const DEFAULT_BRANCH_SWEEP_BREAKER_ROUNDS = 3;

/** 静默期缺省（与工作区回收同款 30 分钟：给收尾门禁 / 评审 / 返修留窗口）。 */
export const DEFAULT_BRANCH_SWEEP_GRACE_MS = 30 * 60 * 1000;

/**
 * 候选集状态口径（设计稿 §1.0-1）：`retained` + `reclaimed`。
 *
 * why 把 reclaimed 纳入：reclaimed = 目录已回收但分支仍在的存量主体（实测 1124 条）——
 *   只看 retained 时，批量回收刚把分支清扫的候选清空。
 */
export const BRANCH_SWEEPABLE_STATES: ReadonlySet<string> = new Set(['retained', 'reclaimed']);

/**
 * 形态白名单（设计稿 §4.3-4）。
 *
 * why 形态外永不进候选：白名单防的是「删错分支名」（人建的 master / release / feature），
 *   不是「删错内容」—— 哪怕 tip 已是 master 祖先，形态外也不动。
 */
const BRANCH_FORM_PATTERNS: readonly RegExp[] = [
  /^stratix\/task_[0-9_]+(-r[0-9]+)?$/,
  /^autopilot\//,
];

/** 返修链轮次形态：`<base>-r<N>`（设计稿 §1.2）。 */
const CHAIN_ROUND_PATTERN = /^(.*)-r([0-9]+)$/;

const DEFAULT_GIT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BUFFER = 64 * 1024 * 1024;

/** 终态任务相位词表（与工作区回收同一把尺）。 */
const TERMINAL_TASK_STATUSES: ReadonlySet<string> = new Set(['completed', 'failed', 'cancelled']);

// ============================================================================
// 判据（纯函数）
// ============================================================================

/** 候选集（gate0）跳过原因码。 */
export type BranchSweepSkipReason =
  /** 登记态不是 retained/reclaimed（active / recycled）⇒ 不在清扫范围。 */
  | 'registry_state_not_sweepable'
  /** 任务查不到（真相源读不出这条任务）⇒ 不猜。 */
  | 'task_not_found'
  /** 任务在办（非终态）⇒ 跳过。 */
  | 'task_not_terminal'
  /** 关联编组未收口 ⇒ 跳过。 */
  | 'mission_not_wrapped_up'
  /** 刚收尾（静默期内）⇒ 跳过。 */
  | 'not_settled_yet'
  /** 人明确要求保留 ⇒ 永不进候选。 */
  | 'retain_explicit'
  /** 分支形态不在白名单 ⇒ 永不进候选。 */
  | 'branch_form_not_allowed'
  /** 分支不存在（已手工删掉）⇒ 无事可做。 */
  | 'branch_missing'
  /** 分支被某个工作区 checkout 着（有人在用）⇒ 跳过。 */
  | 'branch_checked_out'
  /** 本轮已达上限 ⇒ 留给下一轮。 */
  | 'limit_reached'
  /** 服务关停（@since task_1797673941703_6）⇒ 本轮就地停，该条未考察。 */
  | 'aborted';

/** 待 triage 分桶（设计稿 §3.2）：A 可删 / B 有货 / C 废弃；error = git 失败 fail-closed。 */
export type BranchTriageBucket = 'A' | 'B' | 'C' | 'error';

/** 删除原因（设计稿 §3.2 `branchDeleteReason`）。 */
export type BranchDeleteReason = 'merged_to_master' | 'superseded_by_chain_tail';

/** gate0 判据所需的事实（由 node 侧查出来喂进来；判据自己不查任何东西）。 */
export interface BranchSweepCandidateFacts {
  /** 登记处里的工作区状态。 */
  readonly registryState: string;
  /** 任务真相源读到的相位；null/undefined = 查不到。 */
  readonly taskStatus: string | null | undefined;
  /** 关联编组的相位；null = 查不到（查不到 ≠ 还在办 ⇒ 不拿它当拦路虎）。 */
  readonly missionPhase: string | null;
  /** 任务**显式**要求保留工作区（人明确说了「别删」）。 */
  readonly retainExplicit: boolean;
  /** 工作区收尾时刻（毫秒）；null = 登记处没记。 */
  readonly settledAt: number | null;
  /** 当前时刻（毫秒）。 */
  readonly now: number;
  /** 静默期（毫秒）。 */
  readonly graceMs: number;
  /** 分支存在（`git show-ref --verify` 的语义）。 */
  readonly branchExists: boolean;
  /** 分支被某个工作区 checkout 着。 */
  readonly branchCheckedOut: boolean;
  /** 分支形态在白名单内。 */
  readonly branchFormAllowed: boolean;
}

/** gate0 判据结果。 */
export type BranchSweepCandidateDecision =
  | { readonly candidate: true }
  | {
      readonly candidate: false;
      readonly reason: BranchSweepSkipReason;
      readonly detail?: string;
    };

/**
 * 分支清扫候选集（gate0）的**唯一判据**。
 *
 * why 顺序是「便宜的否定判据在前」：登记态 / 任务相位 / 编组相位 / 静默期 / 显式保留 / 形态
 *   都能在问 git 之前否掉绝大多数条目 ⇒ git 调用量不随登记册规模线性放大。
 */
export function decideBranchSweepCandidate(
  facts: BranchSweepCandidateFacts
): BranchSweepCandidateDecision {
  if (!BRANCH_SWEEPABLE_STATES.has(facts.registryState)) {
    return {
      candidate: false,
      reason: 'registry_state_not_sweepable',
      detail: String(facts.registryState),
    };
  }
  if (facts.taskStatus === null || facts.taskStatus === undefined) {
    return { candidate: false, reason: 'task_not_found' };
  }
  if (!TERMINAL_TASK_STATUSES.has(facts.taskStatus)) {
    return {
      candidate: false,
      reason: 'task_not_terminal',
      detail: String(facts.taskStatus),
    };
  }
  if (facts.missionPhase !== null && !isTerminalPhase(facts.missionPhase as MissionPhase)) {
    return {
      candidate: false,
      reason: 'mission_not_wrapped_up',
      detail: facts.missionPhase,
    };
  }
  if (facts.settledAt !== null && facts.now - facts.settledAt < facts.graceMs) {
    return {
      candidate: false,
      reason: 'not_settled_yet',
      detail: `静默期 ${facts.graceMs}ms 内不清扫`,
    };
  }
  if (facts.retainExplicit) {
    return {
      candidate: false,
      reason: 'retain_explicit',
      detail: '人明确要求保留 ⇒ 永不进候选',
    };
  }
  if (!facts.branchFormAllowed) {
    return {
      candidate: false,
      reason: 'branch_form_not_allowed',
      detail: '分支形态不在白名单内（设计稿 §4.3-4）',
    };
  }
  if (!facts.branchExists) {
    return { candidate: false, reason: 'branch_missing' };
  }
  if (facts.branchCheckedOut) {
    return { candidate: false, reason: 'branch_checked_out' };
  }
  return { candidate: true };
}

/** 三桶归类所需的事实（git 侧证据 + 链形态）。 */
export interface BranchSweepClassificationFacts {
  /** 分支 tip 已是 origin/master 的祖先（gate1 判据）。 */
  readonly mergedIntoMaster: boolean;
  /** 同任务返修链上存在更晚轮次（gate2 的前提）。 */
  readonly hasSuccessor: boolean;
  /** 本分支就是链尾（链尾的去留只认 gate1 / 人工 triage —— 设计稿 §2.2）。 */
  readonly isChainTail: boolean;
  /** 链尾已并（祖先性或 cherry 无 `+` 行）；null = 链尾查不到 ⇒ 不判取代。 */
  readonly tailMerged: boolean | null;
  /** cherry 补丁计数（`+` = master 没有的）；null = 没跑到这一层。 */
  readonly cherryPlus: number | null;
  /** cherry 补丁计数（`-` = patch 等价已在 master）。 */
  readonly cherryMinus: number | null;
  /** 三点 diff 的文件数。 */
  readonly diffFiles: number | null;
  /** 三点 diff 的新增行数。 */
  readonly diffInsertions: number | null;
  /** 三点 diff 的删除行数。 */
  readonly diffDeletions: number | null;
  /** 任务终态（C 判据只看 failed / cancelled）。 */
  readonly taskStatus: string | null;
  /** git 子进程失败时的错误串（fail-closed ⇒ error 桶）。 */
  readonly gitError: string | null;
}

/** 三桶归类结果。 */
export interface BranchSweepClassification {
  /** 处置：gate1 / gate2 走删支通道；tag 进登记册待 triage。 */
  readonly disposition: 'delete_gate1' | 'delete_gate2' | 'tag';
  /** 分桶。 */
  readonly bucket: BranchTriageBucket;
  /** 一句话依据（进 `triageReason` / 审计行 `reason`）。 */
  readonly reason: string;
  /** 删除原因（只有 delete_* 处置有）。 */
  readonly deleteReason?: BranchDeleteReason;
}

/**
 * 三桶归类（设计稿 §1.1 / §1.2 / §1.3）。
 *
 * why gate1 用「祖先性」而不是「cherry 无 `+` 行」：祖先性是数学事实（tip 的全部提交
 *   master 都可达 ⇒ 删除零信息损失）；cherry 比的是 patch-id，被 squash / 重放覆盖时
 *   结论会漂（设计稿 §6.2 实测：cherry 全 `-` 的 238 条里只有 212 条是 master 祖先，
 *   另 26 条按设计进 triage 桶 A 而不是自动删）。
 */
export function classifyBranchSweep(
  facts: BranchSweepClassificationFacts
): BranchSweepClassification {
  // fail-closed 优先：git 失败 ⇒ error 桶，绝不自动删。
  if (facts.gitError !== null) {
    return { disposition: 'tag', bucket: 'error', reason: 'git_failure' };
  }
  if (facts.mergedIntoMaster) {
    return {
      disposition: 'delete_gate1',
      bucket: 'A',
      reason: 'merged_to_master',
      deleteReason: 'merged_to_master',
    };
  }
  // gate2：同任务链有后继 ∧ 链尾已并 ∧ 本分支不是链尾。
  // why 链尾自身不走 gate2（设计稿 §2.2 反例一）：链尾若还在续写，删它就是删活货。
  if (facts.hasSuccessor && !facts.isChainTail && facts.tailMerged === true) {
    return {
      disposition: 'delete_gate2',
      bucket: 'A',
      reason: 'superseded_by_chain_tail',
      deleteReason: 'superseded_by_chain_tail',
    };
  }
  // gate3：进登记册待 triage（C → A → B；C 判据退役为「只作打标参考特征」，设计稿 §6.3-5）。
  const diffEmpty =
    facts.diffFiles === 0 ||
    (facts.diffInsertions !== null &&
      facts.diffDeletions !== null &&
      facts.diffInsertions + facts.diffDeletions === 0);
  if ((facts.taskStatus === 'failed' || facts.taskStatus === 'cancelled') && diffEmpty) {
    return { disposition: 'tag', bucket: 'C', reason: 'empty_diff_failed_task' };
  }
  if (facts.cherryPlus === 0) {
    return { disposition: 'tag', bucket: 'A', reason: 'cherry_no_plus' };
  }
  return {
    disposition: 'tag',
    bucket: 'B',
    reason: `cherry_${facts.cherryPlus ?? 0}_plus`,
  };
}

/** 分支形态是否在白名单内（设计稿 §4.3-4）。 */
export function isBranchFormAllowed(branch: string): boolean {
  return BRANCH_FORM_PATTERNS.some((pattern) => pattern.test(branch));
}

/** 返修链轮次解析：`<base>-r<N>` ⇒ `{ base, round }`；非链分支 ⇒ null。 */
export function parseChainRound(branch: string): { readonly base: string; readonly round: number } | null {
  const matched = CHAIN_ROUND_PATTERN.exec(branch);
  if (!matched) return null;
  return { base: matched[1] as string, round: Number(matched[2]) };
}

// ============================================================================
// 事实与动作（node 侧）
// ============================================================================

/** 一个源检出（仓库）的分支事实快照。 */
export interface BranchRepoFacts {
  readonly sourceRoot: string;
  /** `origin/master` 解析出的提交号；null = 解析不出来（⇒ 本仓判据全部 fail-closed）。 */
  readonly originMaster: string | null;
  /** 本地分支名全集。 */
  readonly branches: ReadonlySet<string>;
  /** tip 已是 origin/master 祖先的分支全集（gate1 判据的批量形态）。 */
  readonly mergedIntoMaster: ReadonlySet<string>;
  /** 被某个工作区 checkout 的分支 → 工作区目录。 */
  readonly worktreeBranches: ReadonlyMap<string, string>;
  /** 事实采集失败时的错误串（null = 采集正常）。 */
  readonly factsError: string | null;
}

export type GitOptions = { readonly timeoutMs: number; readonly maxBuffer: number };

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function runGit(
  cwd: string,
  args: readonly string[],
  options: GitOptions
): Promise<{ readonly ok: boolean; readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      'git',
      [...args],
      { cwd, timeout: options.timeoutMs, maxBuffer: options.maxBuffer, windowsHide: true, encoding: 'utf8' },
      (error, stdout, stderr) => {
        if (error) {
          resolve({ ok: false, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') || describe(error) });
        } else {
          resolve({ ok: true, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
        }
      }
    );
  });
}

/** 解析 `git worktree list --porcelain`：分支 → 工作区目录。 */
function parseWorktreeBranches(text: string): Map<string, string> {
  const result = new Map<string, string>();
  let current: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('worktree ')) {
      current = line.slice('worktree '.length).trim();
      continue;
    }
    if (line.startsWith('branch ')) {
      const ref = line.slice('branch '.length).trim();
      if (ref.startsWith('refs/heads/') && current) {
        result.set(ref.slice('refs/heads/'.length), current);
      }
      current = null;
    }
  }
  return result;
}

/**
 * 收集一个源检出的分支事实（**按仓库一次问完**，不随条目数线性放大 git 调用）。
 *
 * why 用批量形态而不是逐条 `show-ref` / `merge-base`（设计稿 §1.0 的命令级语义不变）：
 *   存量登记册上千条，逐条起 git 子进程会把一次清扫拖成几分钟（性能硬约束）。
 *   - 分支存在：`git for-each-ref refs/heads`（等价于逐条 `show-ref --verify`，
 *     并避开设计稿 §1.0 记的那个坑：`rev-parse -q --verify -- <branch>` 对确实存在的
 *     分支也返回 rc=1 —— 判据统一不碰 `--` 分隔符形态）；
 *   - 已并入 master：`git branch --merged <origin/master>`（等价于逐条
 *     `git merge-base --is-ancestor <branch> origin/master`）；
 *   - 被 checkout：`git worktree list --porcelain`。
 */
export async function collectBranchRepoFacts(
  sourceRoot: string,
  gitOptions: GitOptions
): Promise<BranchRepoFacts> {
  const empty = {
    sourceRoot,
    originMaster: null,
    branches: new Set<string>(),
    mergedIntoMaster: new Set<string>(),
    worktreeBranches: new Map<string, string>(),
    factsError: null,
  };
  // 分支表 / worktree 表与 origin/master 无关 —— 即使基线解析失败也要拿到（否则「分支存不存在」
  // 会跟着一起失灵，把整仓条目误判成分支缺失）。
  const [branchList, worktreeList] = await Promise.all([
    runGit(sourceRoot, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'], gitOptions),
    runGit(sourceRoot, ['worktree', 'list', '--porcelain'], gitOptions),
  ]);
  if (!branchList.ok) {
    return {
      ...empty,
      factsError: `分支表读取失败：${branchList.stderr.trim() || '未知错误'}`,
    };
  }
  const branches = new Set<string>();
  for (const line of branchList.stdout.split(/\r?\n/)) {
    const name = line.trim();
    if (name.length > 0) branches.add(name);
  }
  const worktreeBranches = parseWorktreeBranches(worktreeList.ok ? worktreeList.stdout : '');
  const master = await runGit(
    sourceRoot,
    ['rev-parse', '--verify', '--end-of-options', 'origin/master^{commit}'],
    gitOptions
  );
  if (!master.ok) {
    return {
      sourceRoot,
      originMaster: null,
      branches,
      mergedIntoMaster: new Set<string>(),
      worktreeBranches,
      // 基线解析失败 ⇒ 已并判据失效（fail-closed：逐条判据不会把「查不到」当成「已并」）。
      factsError: `origin/master 解析失败：${master.stderr.trim() || '未知错误'}`,
    };
  }
  const originMaster = master.stdout.trim();
  const mergedList = await runGit(
    sourceRoot,
    ['branch', '--merged', originMaster, '--format=%(refname:short)'],
    gitOptions
  );
  const mergedIntoMaster = new Set<string>();
  if (mergedList.ok) {
    for (const line of mergedList.stdout.split(/\r?\n/)) {
      const name = line.trim();
      if (name.length > 0) mergedIntoMaster.add(name);
    }
  }
  return {
    sourceRoot,
    originMaster,
    branches,
    mergedIntoMaster,
    worktreeBranches,
    // 分支表读到了但 merged 表读失败 ⇒ 不当成「都没并」（fail-closed 靠逐条 cherry 兜）。
    factsError: mergedList.ok
      ? null
      : `已并分支表读取失败：${mergedList.stderr.trim() || '未知错误'}`,
  };
}

/** `git diff --stat` 的摘要解析（文件数 / 增删行）。 */
export function parseDiffStat(text: string): {
  readonly files: number;
  readonly insertions: number;
  readonly deletions: number;
} {
  const files = /(\d+)\s+files?\s+changed/.exec(text);
  const insertions = /(\d+)\s+insertions?\(\+\)/.exec(text);
  const deletions = /(\d+)\s+deletions?\(-\)/.exec(text);
  return {
    files: files ? Number(files[1]) : 0,
    insertions: insertions ? Number(insertions[1]) : 0,
    deletions: deletions ? Number(deletions[1]) : 0,
  };
}

/** 收尾时刻：优先 `endedAt`，退回 `createdAt`；都无效 ⇒ null。 */
function settledAtOf(entry: TaskWorkspaceRegistryEntry): number | null {
  const endedAt = Date.parse(entry.endedAt ?? '');
  if (Number.isFinite(endedAt)) return endedAt;
  const createdAt = Date.parse(entry.createdAt ?? '');
  return Number.isFinite(createdAt) ? createdAt : null;
}

/** 一个任务的事实（相位 + 编组相位）。 */
export interface BranchSweepTaskFacts {
  readonly status: string | null | undefined;
  readonly missionPhase: string | null;
}

/** 任务事实读口（与工作区回收同款：运行期世界态 + 任务账本两侧并集由调用方合成）。 */
export type BranchSweepTaskFactsReader = (
  taskId: string
) => BranchSweepTaskFacts | Promise<BranchSweepTaskFacts>;

/** 一轮分支清扫的参数。 */
export interface BranchSweepOptions {
  /** 数据目录：登记册 / 任务产物 / 审计文件都在它下面。 */
  readonly dataDir: string;
  /** 任务事实真相源（相位 + 编组相位）。 */
  readonly getTaskFacts: BranchSweepTaskFactsReader;
  /** 审计文件路径（缺省 = 与回收审计同一个文件，设计稿 §3.3）。 */
  readonly auditPath?: string;
  /** 时钟（测试可注入）。 */
  readonly now?: () => number;
  /** 日志口。 */
  readonly logger?: (line: string) => void;
  /** 只列清单不删（缺省 = 真执行 —— 但删支闸另外还要开，见 `deleteBranches`）。 */
  readonly dryRun?: boolean;
  /** 单轮上限（超出的留到下一轮）。 */
  readonly limit?: number;
  /** 静默期（毫秒）。 */
  readonly graceMs?: number;
  /**
   * **删支闸**（设计稿 §4.3）：缺省 **全关** —— 判据照跑、清单照出，但一个分支都不删。
   *
   * why 缺省关：设计稿期间永远 dryRun（§4.3-1）；删支要 owner 明确放闸才开。
   */
  readonly deleteBranches?: boolean;
  /** gate2 放闸（缺省关；设计稿 §6.3-2：0 正样本 ⇒ 没有安全证据就不放）。 */
  readonly gate2Enabled?: boolean;
  readonly gitTimeoutMs?: number;
  readonly maxBuffer?: number;
  /** 并发度（git 子进程并发；缺省 4）。 */
  readonly concurrency?: number;
  /**
   * 关停信号（@since task_1797673941703_6）：服务关停 ⇒ 在飞的那一轮就地停。
   *
   * why 传信号而不是只换静默 logger：关停后**不再发起新的 git 子进程**、判据跑到
   *   一半就收报告 —— 信号掐的是工作量，不只是嗓门；正常期的判据与日志逐字不变。
   */
  readonly signal?: AbortSignal;
}

/** 候选集里的一条（gate0 通过）。 */
export interface BranchSweepCandidate {
  readonly taskId: string;
  readonly branch: string;
  readonly sourceRoot: string;
  readonly directory: string;
  readonly state: string;
  readonly status: string | null;
  readonly outcome: string | null;
  readonly createdAt: string;
  readonly endedAt: string | null;
  readonly headCommit: string | null;
}

/** 判为「可删」的一条（闸关时也照出清单）。 */
export interface BranchSweepDeleteItem {
  readonly taskId: string;
  readonly branch: string;
  readonly sourceRoot: string;
  /** 走的是哪道闸。 */
  readonly gate: 'gate1' | 'gate2';
  /** 删除原因（设计稿 §3.2 `branchDeleteReason`）。 */
  readonly reason: BranchDeleteReason;
  /** 证据：gate1 = tip 已并入 master；gate2 = 链尾分支 + 链尾已并的证据。 */
  readonly evidence: string;
  readonly tip: string | null;
  /** 真执行：分支是否真的被删掉。 */
  readonly executed: boolean;
  /** 真执行：失败原因（如实透出，不吞）。 */
  readonly error?: string;
}

/** 打标（gate3）的一条。 */
export interface BranchSweepTaggedItem {
  readonly taskId: string;
  readonly branch: string;
  readonly bucket: BranchTriageBucket;
  readonly reason: string;
  readonly detail: string;
  /** 证据文件路径（B/C 桶的 diff 摘要；execute 模式才写）。 */
  readonly evidencePath?: string;
  /** 真执行：登记册是否已回填。 */
  readonly executed: boolean;
}

/** 跳过的一条（不进候选）。 */
export interface BranchSweepSkipItem {
  readonly taskId: string;
  readonly branch: string;
  readonly reason: BranchSweepSkipReason;
}

/** 一轮分支清扫的报告。 */
export interface BranchSweepReport {
  readonly mode: 'dry-run' | 'execute';
  /** gate0 通过的候选数。 */
  readonly scanned: number;
  /** 实删分支数。 */
  readonly deleted: number;
  /** 打标数（gate3）。 */
  readonly tagged: number;
  /** 实际落盘（登记册回填 + 审计行）的打标条数（结论没变的不重复写）。 */
  readonly taggedWritten: number;
  /** 跳过原因分布。 */
  readonly skippedByReason: Readonly<Record<string, number>>;
  /** 本轮是否触到上限。 */
  readonly limitReached: boolean;
  /** 本轮是否熔断（git 失败率过高 ⇒ 中止本轮清扫）。 */
  readonly trippedCircuitBreaker: boolean;
  /** 三桶分布（gate3 打标桶；gate1/gate2 命中数在 deleteList 里）。 */
  readonly buckets: {
    readonly A: number;
    readonly B: number;
    readonly C: number;
    readonly error: number;
  };
  /** 可删清单（闸关时也照出）。 */
  readonly deleteList: readonly BranchSweepDeleteItem[];
  /** 打标清单。 */
  readonly taggedItems: readonly BranchSweepTaggedItem[];
  /** 失败清单。 */
  readonly failed: readonly BranchSweepDeleteItem[];
  /** 跳过清单。 */
  readonly skipped: readonly BranchSweepSkipItem[];
  /** 审计文件路径。 */
  readonly auditPath: string;
  /** 登记册是否已回填。 */
  readonly registryUpdated: boolean;
  /** 删支闸是否开着（本轮实际生效的形态）。 */
  readonly deleteGateOpen: boolean;
  /** gate2 是否放闸。 */
  readonly gate2Enabled: boolean;
  /** 是否处于「连续熔断后的 tag-only 降级形态」。 */
  readonly tagOnlyMode: boolean;
}

/** 熔断状态文件（连续熔断轮数；人工复位 = 删掉这个文件）。 */
export function branchSweepStatePath(dataDir: string): string {
  return path.join(dataDir, 'task-workspaces', 'branch-sweep-state.json');
}

interface BranchSweepState {
  readonly version: 1;
  readonly consecutiveBreakerTrips: number;
  readonly updatedAt: string;
}

async function readBranchSweepState(dataDir: string): Promise<BranchSweepState> {
  try {
    const parsed = JSON.parse(await fs.readFile(branchSweepStatePath(dataDir), 'utf8')) as Partial<BranchSweepState>;
    return {
      version: 1,
      consecutiveBreakerTrips:
        typeof parsed.consecutiveBreakerTrips === 'number' && parsed.consecutiveBreakerTrips > 0
          ? Math.floor(parsed.consecutiveBreakerTrips)
          : 0,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
    };
  } catch {
    return { version: 1, consecutiveBreakerTrips: 0, updatedAt: '' };
  }
}

async function writeBranchSweepState(dataDir: string, state: BranchSweepState): Promise<void> {
  const target = branchSweepStatePath(dataDir);
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temporary = `${target}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  await fs.rename(temporary, target);
}

/** 登记册批量回填（写前重读 + 原子替换；与工作区回收侧同一把尺）。 */
async function applyBranchSweepRegistryFields(
  dataDir: string,
  updates: readonly {
    readonly taskId: string;
    readonly branch: string;
    readonly fields: Partial<TaskWorkspaceRegistryEntry>;
  }[]
): Promise<boolean> {
  if (updates.length === 0) return false;
  const registryPath = path.join(dataDir, 'task-workspaces', 'registry.json');
  const latest = await readTaskWorkspaceRegistry(dataDir);
  // why 按 taskId + branch 双键匹配（@since task_1797616329967_24）：
  //   triage 桶是**分支级**结论（§3.2 字段挂在 TaskWorkspaceRegistryEntry 上）；
  //   只按 taskId 匹配时，一旦登记册出现同 taskId 多条（返修链各持不同 taskId，但同任务也可能多轮），
  //   就会把一条分支的结论盖到别的分支上。按分支双键 ⇒ 只改该改的那条。
  const byKey = new Map(updates.map((update) => [`${update.taskId}\x00${update.branch}`, update.fields]));
  let changed = false;
  const tasks = latest.map((item) => {
    const fields = byKey.get(`${item.taskId}\x00${item.branch}`);
    if (!fields) return item;
    changed = true;
    return { ...item, ...fields };
  });
  if (!changed) return false;
  await fs.mkdir(path.dirname(registryPath), { recursive: true });
  const temporary = `${registryPath}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify({ version: 1, tasks }, null, 2)}\n`, 'utf8');
  await fs.rename(temporary, registryPath);
  return true;
}

async function appendAudit(filePath: string, entry: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.appendFile(filePath, `${JSON.stringify(entry)}\n`, 'utf8');
}

/** 简单并发池（git 子进程并发有界，别把机器打满）。 */
async function pooled<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index] as T);
    }
  });
  await Promise.all(runners);
  return results;
}

/**
 * 返修链成员（**同一链基名** + 同 taskId 兜底），按轮次 / 创建时刻排序。
 *
 * why 链靠**分支基名**认、不靠 taskId（@since task_1797616329967_24 · 真机实证修正）：
 *   设计稿 §1.2 写的是「同一 taskId 在登记册里按时间排成链」，但真机登记册里
 *   **每个返修轮次各持自己的 taskId**（实测 181 条 `-rN` 条目，0 条与另一轮共用 taskId）
 *   ⇒ 那条同 taskId 条件在真机数据上恒不成立，gate2 会永远命中 0 条（判据形同虚设）。
 *   链的真实形态是**分支基名 + 轮次后缀**（`X` → `X-r2` → `X-r3` …，返修时开在上一轮之上）。
 *   改判据的依据是设计稿 §1.2 的第二个分支「双方同为该任务链的 -rN 形态且 N' > N」，
 *   且**同 taskId 那一臂原样保留**（字面臂不动）—— 两臂取并集，链的识别更宽，
 *   但「是否算取代」仍要过下面的血缘证据闸（fail-closed）。
 */
function chainMembers(
  registry: readonly TaskWorkspaceRegistryEntry[],
  taskId: string,
  branch: string
): readonly TaskWorkspaceRegistryEntry[] {
  const parsed = parseChainRound(branch);
  const base = parsed ? parsed.base : branch;
  return registry
    .filter((other) => {
      const otherParsed = parseChainRound(other.branch);
      const otherBase = otherParsed ? otherParsed.base : other.branch;
      // 同链（分支基名相同）或同 taskId（设计稿 §1.2 字面臂）。
      return otherBase === base || other.taskId === taskId;
    })
    .sort((left, right) => {
      const leftRound = parseChainRound(left.branch)?.round ?? 0;
      const rightRound = parseChainRound(right.branch)?.round ?? 0;
      if (leftRound !== rightRound) return leftRound - rightRound;
      return (Date.parse(left.createdAt) || 0) - (Date.parse(right.createdAt) || 0);
    });
}

/**
 * 返修轮次之间的**血缘证据**（gate2 的安全前提：「内容被链尾继承」）。
 *
 * why 要证据、不靠名字猜：gate2 的自动删依据是「非尾轮次的独有内容为空」，
 *   这只在「后一轮确实开在前一轮之上」成立。返修重开时登记册会记
 *   `baseRef = 上一轮分支` 或 `baseCommit = 上一轮 HEAD` —— 真机实测 60/75 可对上
 *   （其余 baseRef/baseCommit 是裸 SHA 或别的链，对不上就**不算链**，fail-closed）。
 *
 * 三条证据任一成立即算「后一轮开在前一轮之上」：
 *   ① 同 taskId（设计稿 §1.2 字面臂）；
 *   ② `baseRef` 指向上一轮的分支名；
 *   ③ `baseCommit` 等于上一轮的 `headCommit`。
 */
function hasChainLineage(
  successor: TaskWorkspaceRegistryEntry,
  predecessor: TaskWorkspaceRegistryEntry
): boolean {
  if (successor.taskId === predecessor.taskId) return true;
  if (successor.baseRef && successor.baseRef === predecessor.branch) return true;
  if (
    successor.baseCommit &&
    predecessor.headCommit &&
    successor.baseCommit === predecessor.headCommit
  ) {
    return true;
  }
  return false;
}

/**
 * 跑一轮分支清扫。
 *
 * 口径（设计稿 §1.0 + §4.3）：候选 = 登记态 retained/reclaimed + 任务终态 + 编组终相 +
 *   静默期已过 + 分支存在 + 未被 checkout + 形态白名单；判据三桶（gate1 已并 / gate2 链尾取代 /
 *   其余进登记册待 triage）；**删支闸缺省全关**。
 */
export async function sweepTerminalBranches(
  options: BranchSweepOptions
): Promise<BranchSweepReport> {
  const logger = options.logger ?? ((): void => undefined);
  const now = (options.now ?? Date.now)();
  const graceMs = options.graceMs ?? DEFAULT_BRANCH_SWEEP_GRACE_MS;
  const limit = options.limit ?? DEFAULT_BRANCH_SWEEP_LIMIT;
  const mode = options.dryRun === true ? 'dry-run' : 'execute';
  const gitOptions: GitOptions = {
    timeoutMs: options.gitTimeoutMs ?? DEFAULT_GIT_TIMEOUT_MS,
    maxBuffer: options.maxBuffer ?? DEFAULT_MAX_BUFFER,
  };
  const auditPath = options.auditPath ?? path.join(options.dataDir, 'workspace-reclaim-audit.jsonl');
  const deleteGateOpen = options.deleteBranches === true;
  const gate2Enabled = options.gate2Enabled === true;
  const concurrency = options.concurrency ?? 4;
  // 关停观测点：信号已置 ⇒ 不再考察新条目 / 不再发起新的 git 子进程。
  const aborted = (): boolean => options.signal?.aborted === true;

  const registry = await readTaskWorkspaceRegistry(options.dataDir);
  const state = await readBranchSweepState(options.dataDir);
  // 连续熔断 ≥ 3 轮 ⇒ 自动降级 tag-only（只打标不删），直至人工复位（删状态文件）。
  const tagOnlyMode = state.consecutiveBreakerTrips >= DEFAULT_BRANCH_SWEEP_BREAKER_ROUNDS;

  // ── ① gate0 候选（便宜的判据先跑，git 事实按仓库批量查）────────────────────
  const sweepable = registry.filter((entry) => BRANCH_SWEEPABLE_STATES.has(entry.state));
  const skipped: BranchSweepSkipItem[] = [];

  // 分支事实按**仓库**批量查一次（每个源检出 3 个 git 调用服务整批条目）。
  const sourceRoots = [...new Set(sweepable.map((entry) => entry.sourceRoot))];
  const repoFactsByRoot = new Map<string, BranchRepoFacts>();
  await Promise.all(
    sourceRoots.map(async (sourceRoot) => {
      repoFactsByRoot.set(sourceRoot, await collectBranchRepoFacts(sourceRoot, gitOptions));
    })
  );

  const gated: { readonly entry: TaskWorkspaceRegistryEntry; readonly facts: BranchSweepCandidateFacts }[] = [];
  for (const entry of sweepable) {
    let status: string | null | undefined = null;
    let missionPhase: string | null = null;
    if (aborted()) {
      skipped.push({ taskId: entry.taskId, branch: entry.branch, reason: 'aborted' });
      continue;
    }
    try {
      const facts = await options.getTaskFacts(entry.taskId);
      status = facts.status;
      missionPhase = facts.missionPhase ?? null;
    } catch (error) {
      status = null;
      missionPhase = null;
      logger(`[branch-sweep] 任务事实读取失败（${entry.taskId}）：${describe(error)}`);
    }
    const formAllowed = isBranchFormAllowed(entry.branch);
    const repo = repoFactsByRoot.get(entry.sourceRoot);
    const decision = decideBranchSweepCandidate({
      registryState: entry.state,
      taskStatus: status,
      missionPhase,
      retainExplicit: entry.retainExplicit === true,
      settledAt: settledAtOf(entry),
      now,
      graceMs,
      branchExists: repo?.branches.has(entry.branch) ?? false,
      branchCheckedOut: repo?.worktreeBranches.has(entry.branch) ?? false,
      branchFormAllowed: formAllowed,
    });
    if (!decision.candidate) {
      skipped.push({ taskId: entry.taskId, branch: entry.branch, reason: decision.reason });
      continue;
    }
    gated.push({
      entry,
      facts: {
        registryState: entry.state,
        taskStatus: status,
        missionPhase,
        retainExplicit: entry.retainExplicit === true,
        settledAt: settledAtOf(entry),
        now,
        graceMs,
        branchExists: true,
        branchCheckedOut: false,
        branchFormAllowed: true,
      },
    });
  }

  const skippedByReason: Record<string, number> = {};
  for (const item of skipped) {
    skippedByReason[item.reason] = (skippedByReason[item.reason] ?? 0) + 1;
  }

  // 单轮上限（超出的留给下一轮；机制幂等）。
  const candidates: BranchSweepCandidate[] = [];
  let limitReached = false;
  const ordered = [...gated].sort((left, right) => {
    const leftAt = settledAtOf(left.entry) ?? Number.MAX_SAFE_INTEGER;
    const rightAt = settledAtOf(right.entry) ?? Number.MAX_SAFE_INTEGER;
    return leftAt - rightAt || left.entry.taskId.localeCompare(right.entry.taskId);
  });
  for (const item of ordered) {
    const entry = item.entry;
    if (candidates.length >= limit) {
      limitReached = true;
      skipped.push({ taskId: entry.taskId, branch: entry.branch, reason: 'limit_reached' });
      skippedByReason.limit_reached = (skippedByReason.limit_reached ?? 0) + 1;
      continue;
    }
    candidates.push({
      taskId: entry.taskId,
      branch: entry.branch,
      sourceRoot: entry.sourceRoot,
      directory: entry.directory,
      state: entry.state,
      status: item.facts.taskStatus === undefined ? null : item.facts.taskStatus ?? null,
      outcome: entry.outcome ?? null,
      createdAt: entry.createdAt,
      endedAt: entry.endedAt ?? null,
      headCommit: entry.headCommit ?? null,
    });
  }

  // ── ② 三桶判据（git 证据；并发有界）──────────────────────────────────────
  interface Evaluated {
    readonly candidate: BranchSweepCandidate;
    readonly classification: BranchSweepClassification;
    readonly cherryPlus: number | null;
    readonly cherryMinus: number | null;
    readonly diffFiles: number | null;
    readonly diffInsertions: number | null;
    readonly diffDeletions: number | null;
    readonly diffFileNames: readonly string[];
    readonly tip: string | null;
    readonly tailBranch: string | null;
    readonly tailProof: string | null;
    readonly gitError: string | null;
  }

  const evaluated = await pooled(candidates, concurrency, async (candidate): Promise<Evaluated> => {
    if (aborted()) {
      // 关停 ⇒ 三桶判据不再发起任何 git 子进程（该条未考察，error 桶如实计数）。
      return {
        candidate,
        classification: classifyBranchSweep({
          mergedIntoMaster: false,
          hasSuccessor: false,
          isChainTail: true,
          tailMerged: null,
          cherryPlus: null,
          cherryMinus: null,
          diffFiles: null,
          diffInsertions: null,
          diffDeletions: null,
          taskStatus: null,
          gitError: null,
        }),
        cherryPlus: null,
        cherryMinus: null,
        diffFiles: null,
        diffInsertions: null,
        diffDeletions: null,
        diffFileNames: [],
        tip: null,
        tailBranch: null,
        tailProof: null,
        gitError: 'aborted：服务关停 ⇒ 本轮分支清扫就地停（该条未考察）',
      };
    }
    const repo = repoFactsByRoot.get(candidate.sourceRoot) ?? {
      sourceRoot: candidate.sourceRoot,
      originMaster: null,
      branches: new Set<string>(),
      mergedIntoMaster: new Set<string>(),
      worktreeBranches: new Map<string, string>(),
      factsError: `源检出事实缺失：${candidate.sourceRoot}`,
    };
    const tail = (() => {
      // 返修链（设计稿 §1.2）：同链基名（+ 同 taskId 字面臂）；「更晚轮次」= 轮次更大 **且** 创建时刻更晚。
      const members = chainMembers(registry, candidate.taskId, candidate.branch);
      const roundOf = (branch: string): number => parseChainRound(branch)?.round ?? 0;
      const createdOf = (createdAt: string): number => Date.parse(createdAt) || 0;
      const isLater = (
        member: TaskWorkspaceRegistryEntry,
        currentRound: number,
        currentCreatedAt: number
      ): boolean =>
        roundOf(member.branch) > currentRound && createdOf(member.createdAt) > currentCreatedAt;
      // succ = 直接下一轮（按 createdAt 升序取最早的一个）。
      // why 还要过血缘证据闸：轮次更大 + 时刻更晚只说明「同链更晚」，不证明「后一轮开在前一轮之上」
      //   ⇒ 无血缘证据就不认作链上的后继（fail-closed：宁可漏判，不误删）。
      type ChainNode = Pick<
        TaskWorkspaceRegistryEntry,
        'taskId' | 'branch' | 'createdAt'
      > & { readonly headCommit?: string | null };
      const successorOf = (current: ChainNode): TaskWorkspaceRegistryEntry | null =>
        members.find(
          (member) =>
            isLater(member, roundOf(current.branch), createdOf(current.createdAt)) &&
            hasChainLineage(member, current as TaskWorkspaceRegistryEntry)
        ) ?? null;
      const succ = successorOf(candidate);
      if (succ === null) return { succ: null, tail: null };
      // tail = 沿同一规则继续向后，直到没有更晚的 -rN 条目。
      let cursor = succ;
      let tailMember: TaskWorkspaceRegistryEntry = succ;
      for (;;) {
        const next = successorOf(cursor);
        if (!next) break;
        cursor = next;
        tailMember = next;
      }
      return { succ, tail: tailMember };
    })();
    const isChainTail = tail.succ === null;

    // tip（审计行要写；兼作 fail-closed 补丁）。
    const tipResult = await runGit(
      candidate.sourceRoot,
      ['rev-parse', '--verify', '--end-of-options', `refs/heads/${candidate.branch}`],
      gitOptions
    );
    const tip = tipResult.ok ? tipResult.stdout.trim() : null;

    const mergedIntoMaster = repo.mergedIntoMaster.has(candidate.branch);

    // why tip 解析不出来就停手（设计稿 §1.1 边界补丁）：
    //   「tip 为空对象名（分支指向已失效）⇒ 不删，进登记册标 error（fail-closed）」——
    //   引用失效时既没法证明已并、也没法证明被取代，任何一边都不猜。
    let gitError: string | null = repo.factsError;
    if (gitError === null && (tip === null || tip.length === 0)) {
      gitError = `分支 tip 解析失败（空对象名 / 引用失效）：${candidate.branch}`;
    }

    // gate2 的链尾已并证明（祖先性 或 cherry 无 `+` 行；查不到 ⇒ null ⇒ 不判取代）。
    let tailMerged: boolean | null = null;
    let tailProof: string | null = null;
    if (tail.tail && !isChainTail && repo.branches.has(tail.tail.branch)) {
      if (repo.mergedIntoMaster.has(tail.tail.branch)) {
        tailMerged = true;
        tailProof = 'is_ancestor';
      } else {
        const tailCherry = await runGit(
          candidate.sourceRoot,
          ['cherry', 'origin/master', tail.tail.branch],
          gitOptions
        );
        if (tailCherry.ok) {
          const plus = tailCherry.stdout.split('\n').filter((line) => line.startsWith('+')).length;
          tailMerged = plus === 0;
          tailProof = plus === 0 ? 'cherry_no_plus' : 'cherry_has_plus';
        } else {
          tailMerged = null;
          tailProof = null;
        }
      }
    }

    // gate3 的证据（cherry + 三点 diff）：只有非 gate1 命中的分支才需要。
    let cherryPlus: number | null = null;
    let cherryMinus: number | null = null;
    let diffFiles: number | null = null;
    let diffInsertions: number | null = null;
    let diffDeletions: number | null = null;
    let diffFileNames: readonly string[] = [];
    if (gitError === null && !mergedIntoMaster) {
      const cherry = await runGit(
        candidate.sourceRoot,
        ['cherry', 'origin/master', candidate.branch],
        gitOptions
      );
      if (!cherry.ok) {
        gitError = `git cherry 失败：${cherry.stderr.trim() || '未知错误'}`;
      } else {
        cherryPlus = cherry.stdout.split('\n').filter((line) => line.startsWith('+')).length;
        cherryMinus = cherry.stdout.split('\n').filter((line) => line.startsWith('-')).length;
        const diff = await runGit(
          candidate.sourceRoot,
          ['diff', `origin/master...${candidate.branch}`, '--stat'],
          gitOptions
        );
        if (!diff.ok) {
          gitError = `git diff --stat 失败：${diff.stderr.trim() || '未知错误'}`;
        } else {
          const parsed = parseDiffStat(diff.stdout);
          diffFiles = parsed.files;
          diffInsertions = parsed.insertions;
          diffDeletions = parsed.deletions;
          const names = await runGit(
            candidate.sourceRoot,
            ['diff', `origin/master...${candidate.branch}`, '--name-only'],
            gitOptions
          );
          if (names.ok) {
            diffFileNames = names.stdout
              .split('\n')
              .map((line) => line.trim())
              .filter((line) => line.length > 0)
              .slice(0, 20);
          }
        }
      }
    }

    const classification = classifyBranchSweep({
      mergedIntoMaster,
      hasSuccessor: tail.succ !== null,
      isChainTail,
      tailMerged,
      cherryPlus,
      cherryMinus,
      diffFiles,
      diffInsertions,
      diffDeletions,
      taskStatus: candidate.status,
      gitError,
    });
    return {
      candidate,
      classification,
      cherryPlus,
      cherryMinus,
      diffFiles,
      diffInsertions,
      diffDeletions,
      diffFileNames,
      tip,
      tailBranch: tail.tail?.branch ?? null,
      tailProof,
      gitError,
    };
  });

  // ── 关停收尾（@since task_1797673941703_6）：判据跑到一半被关停 ⇒ 熔断计数、
  //    处置、登记册回填、审计、汇总日志全部不做，就地收报告（fail-closed）。
  if (aborted()) {
    return {
      mode,
      scanned: evaluated.length,
      deleted: 0,
      tagged: 0,
      taggedWritten: 0,
      skippedByReason,
      limitReached,
      trippedCircuitBreaker: false,
      buckets: { A: 0, B: 0, C: 0, error: 0 },
      deleteList: [],
      taggedItems: [],
      failed: [],
      skipped,
      auditPath,
      registryUpdated: false,
      deleteGateOpen,
      gate2Enabled,
      tagOnlyMode,
    };
  }

  // ── ③ 熔断（git 失败率过高 ⇒ 中止本轮清扫）──────────────────────────────
  const failedCount = evaluated.filter((item) => item.gitError !== null).length;
  const failureRate = evaluated.length > 0 ? failedCount / evaluated.length : 0;
  const trippedCircuitBreaker = failureRate > DEFAULT_BRANCH_SWEEP_FAILURE_RATE;
  if (trippedCircuitBreaker) {
    await writeBranchSweepState(options.dataDir, {
      version: 1,
      consecutiveBreakerTrips: state.consecutiveBreakerTrips + 1,
      updatedAt: new Date(now).toISOString(),
    });
    logger(
      `[branch-sweep] 熔断：git 失败率 ${(failureRate * 100).toFixed(1)}% > ` +
        `${DEFAULT_BRANCH_SWEEP_FAILURE_RATE * 100}% ⇒ 中止本轮分支清扫（${evaluated.length} 条候选，${failedCount} 条失败）`
    );
    return {
      mode,
      scanned: evaluated.length,
      deleted: 0,
      tagged: 0,
      taggedWritten: 0,
      skippedByReason,
      limitReached,
      trippedCircuitBreaker: true,
      buckets: { A: 0, B: 0, C: 0, error: failedCount },
      deleteList: [],
      taggedItems: [],
      failed: [],
      skipped,
      auditPath,
      registryUpdated: false,
      deleteGateOpen,
      gate2Enabled,
      tagOnlyMode,
    };
  }
  // 本轮没熔断 ⇒ 连续计数归零（状态文件写回，人工复位也是删它）。
  if (state.consecutiveBreakerTrips > 0) {
    await writeBranchSweepState(options.dataDir, {
      version: 1,
      consecutiveBreakerTrips: 0,
      updatedAt: new Date(now).toISOString(),
    });
  }

  // ── ④ 处置：删支清单 / 打标回填（删支闸缺省全关 ⇒ 只出清单不删）────────────
  const deleteList: BranchSweepDeleteItem[] = [];
  const taggedItems: BranchSweepTaggedItem[] = [];
  const failed: BranchSweepDeleteItem[] = [];
  const buckets: { A: number; B: number; C: number; error: number } = { A: 0, B: 0, C: 0, error: 0 };
  const registryUpdates: {
    readonly taskId: string;
    readonly branch: string;
    readonly fields: Partial<TaskWorkspaceRegistryEntry>;
  }[] = [];
  // 登记册条目按 taskId + branch 双键索引（triage 结论是分支级的，§3.2）。
  const registryByKey = new Map(
    registry.map((entry) => [`${entry.taskId} ${entry.branch}`, entry])
  );

  for (const item of evaluated) {
    const { candidate, classification } = item;
    if (classification.disposition === 'delete_gate1' || classification.disposition === 'delete_gate2') {
      const gate = classification.disposition === 'delete_gate1' ? 'gate1' : 'gate2';
      const reason = classification.deleteReason as BranchDeleteReason;
      const evidence =
        gate === 'gate1'
          ? `tip 已并入 origin/master（is_ancestor）`
          : `链尾 ${item.tailBranch ?? '?'} 已并（${item.tailProof ?? '未知'}）`;
      const entry = {
        taskId: candidate.taskId,
        branch: candidate.branch,
        sourceRoot: candidate.sourceRoot,
        gate,
        reason,
        evidence,
        tip: item.tip,
        executed: false,
      } as BranchSweepDeleteItem;
      // gate2 恒关（设计稿 §6.3-2）：只出清单，永不执行。
      const gateOpen = deleteGateOpen && !tagOnlyMode && (gate === 'gate1' || gate2Enabled);
      if (!gateOpen) {
        deleteList.push(entry);
        continue;
      }
      try {
        await deleteBranch(
          {
            taskId: candidate.taskId,
            sourceRoot: candidate.sourceRoot,
            directory: candidate.directory,
            branch: candidate.branch,
            baseRef: 'origin/master',
            baseCommit: '',
            retainRequested: false,
            state: candidate.state as TaskWorkspaceRegistryEntry['state'],
            createdAt: candidate.createdAt,
          },
          gitOptions,
          logger
        );
        deleteList.push({ ...entry, executed: true });
        registryUpdates.push({
          taskId: candidate.taskId,
          branch: candidate.branch,
          fields: {
            branchDeleted: true,
            branchDeletedAt: new Date(now).toISOString(),
            branchDeleteReason: reason,
          },
        });
        await appendAudit(auditPath, {
          version: 1,
          at: new Date(now).toISOString(),
          taskId: candidate.taskId,
          action: 'delete_branch',
          reason,
          branch: candidate.branch,
          tip: item.tip,
          originMaster: repoFactsByRoot.get(candidate.sourceRoot)?.originMaster ?? null,
          bucket: classification.bucket,
          branchDeleted: true,
          ...(gate === 'gate2'
            ? { tailBranch: item.tailBranch, tailProof: item.tailProof }
            : {}),
        });
      } catch (error) {
        const detail = describe(error);
        deleteList.push({ ...entry, executed: false, error: detail });
        failed.push({ ...entry, executed: false, error: detail });
        logger(`[branch-sweep] 删支失败（${candidate.taskId} · ${candidate.branch}）：${detail}`);
      }
      continue;
    }
    // gate3：打标进登记册（execute 模式才落盘；dry-run 只出清单）。
    const detail =
      `${item.cherryPlus ?? 0}+/${item.cherryMinus ?? 0}- cherry，` +
      `${item.diffFiles ?? 0} 文件改动（+${item.diffInsertions ?? 0}/-${item.diffDeletions ?? 0}）` +
      (item.diffFileNames.length > 0 ? `；文件：${item.diffFileNames.slice(0, 5).join('、')}` : '');
    const tagged: BranchSweepTaggedItem = {
      taskId: candidate.taskId,
      branch: candidate.branch,
      bucket: classification.bucket,
      reason: classification.reason,
      detail,
      executed: false,
    };
    // why 只在**结论变了**时才写登记册 / 审计行：
    //   登记册是真机 58MB 的单文件，每轮全量重写会把服务拖慢；而 triage 结论在 master
    //   不前进时是稳定的（设计稿 §6.2）—— 结论没变就别改 triageAt、也别再追加审计行。
    const existing = registryByKey.get(`${candidate.taskId} ${candidate.branch}`);
    const conclusionChanged =
      existing?.triageBucket !== classification.bucket ||
      existing?.triageReason !== classification.reason;
    if (mode === 'execute') {
      // B/C 桶的 diff 摘要落盘（设计稿 §3.2 `triageEvidencePath`）。
      let evidencePath: string | undefined;
      if (classification.bucket === 'B' || classification.bucket === 'C') {
        evidencePath = path.join(options.dataDir, 'task-artifacts', candidate.taskId, 'branch-triage.txt');
        try {
          await fs.mkdir(path.dirname(evidencePath), { recursive: true });
          await fs.writeFile(
            evidencePath,
            [
              `# 分支待 triage 摘要 · ${candidate.taskId}`,
              `# 分支：${candidate.branch}`,
              `# 任务终态：${candidate.status ?? '未知'}（源任务 outcome=${candidate.outcome ?? '未知'}）`,
              `# 桶：${classification.bucket}（依据 ${classification.reason}）`,
              `# cherry：${item.cherryPlus ?? 0}+/${item.cherryMinus ?? 0}-（相对 origin/master）`,
              `# diff：${item.diffFiles ?? 0} 文件，+${item.diffInsertions ?? 0}/-${item.diffDeletions ?? 0}`,
              ...(item.diffFileNames.length > 0 ? [`# 文件：${item.diffFileNames.join('\n# 文件：')}`] : []),
              '',
            ].join('\n'),
            'utf8'
          );
        } catch (error) {
          logger(`[branch-sweep] triage 摘要落盘失败（${candidate.taskId}）：${describe(error)}`);
        }
      }
      if (conclusionChanged) {
        registryUpdates.push({
          taskId: candidate.taskId,
          branch: candidate.branch,
          fields: {
            triageBucket: classification.bucket,
            triageAt: new Date(now).toISOString(),
            triageBy: 'sweep-auto',
            triageReason: classification.reason,
            ...(evidencePath ? { triageEvidencePath: evidencePath } : {}),
          },
        });
        await appendAudit(auditPath, {
          version: 1,
          at: new Date(now).toISOString(),
          taskId: candidate.taskId,
          action: 'tag_branch_triage',
          reason: classification.reason,
          branch: candidate.branch,
          originMaster: repoFactsByRoot.get(candidate.sourceRoot)?.originMaster ?? null,
          bucket: classification.bucket,
          triageBy: 'sweep-auto',
          detail,
          ...(evidencePath ? { triageEvidencePath: evidencePath } : {}),
        });
        taggedItems.push({ ...tagged, executed: true, ...(evidencePath ? { evidencePath } : {}) });
      } else {
        taggedItems.push(tagged);
      }
    } else {
      taggedItems.push(tagged);
    }
    buckets[classification.bucket] += 1;
  }

  // 登记册回填（一次读一次写；写前重读）。
  let registryUpdated = false;
  if (mode === 'execute' && registryUpdates.length > 0) {
    try {
      registryUpdated = await applyBranchSweepRegistryFields(options.dataDir, registryUpdates);
    } catch (error) {
      logger(`[branch-sweep] 登记册回填失败（${registryUpdates.length} 条待回填）：${describe(error)}`);
    }
  }

  const deleted = deleteList.filter((item) => item.executed).length;
  // tagged = gate3 打标条数（清单口径）；实际落盘的条数看 taggedItems[].executed。
  const tagged = taggedItems.length;
  const taggedWritten = taggedItems.filter((item) => item.executed).length;
  const gate1 = deleteList.filter((item) => item.gate === 'gate1').length;
  const gate2 = deleteList.filter((item) => item.gate === 'gate2').length;
  if (aborted()) {
    // 关停收尾（@since task_1797673941703_6）：处置已完成 ⇒ 计数如实，但汇总日志
    //   不再外打（这正是本次治理的靶点 —— tests done 之后零日志外漏）。
    return {
      mode,
      scanned: evaluated.length,
      deleted,
      tagged,
      taggedWritten,
      skippedByReason,
      limitReached,
      trippedCircuitBreaker: false,
      buckets,
      deleteList,
      taggedItems,
      failed,
      skipped,
      auditPath,
      registryUpdated,
      deleteGateOpen,
      gate2Enabled,
      tagOnlyMode,
    };
  }
  logger(
    `[branch-sweep] ${mode}：考察 ${evaluated.length}，可删 ${deleteList.length}` +
    `（已并 A ${gate1} / 链尾取代 B ${gate2}），打标 ${tagged}（落盘 ${taggedWritten}），失败 ${failed.length}` +
    `${limitReached ? `，触上限 ${limit}` : ''}` +
    `${tagOnlyMode ? '，tag-only 降级形态（连续熔断）' : ''}` +
    `${deleteGateOpen ? '' : '，删支闸关（只出清单不删）'}`
  );

  return {
    mode,
    scanned: evaluated.length,
    deleted,
    tagged,
    taggedWritten,
    skippedByReason,
    limitReached,
    trippedCircuitBreaker: false,
    buckets,
    deleteList,
    taggedItems,
    failed,
    skipped,
    auditPath,
    registryUpdated,
    deleteGateOpen,
    gate2Enabled,
    tagOnlyMode,
  };
}
