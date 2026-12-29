/**
 * 任务级 git worktree 的 Node 实现：task → workspace → branch。
 *
 * 主检出只被读取并用于 `git worktree add/remove`；所有 add/commit 都在租约目录执行。
 * 登记处 = <dataDir>/task-workspaces/registry.json；GC 把登记迁成 reclaimed，终态回收剪掉已回收条目。
 */

import { execFile } from 'child_process';
import { createHash } from 'crypto';
import { promises as fs, readFileSync, statSync } from 'fs';
import type { Dirent, Stats } from 'fs';
import path from 'path';

import {
  GIT_PORCELAIN_UNTRACKED,
  isIgnoredPorcelainEntry,
  parseGitPorcelainEntries,
  type ExtraRepoBaseline,
} from '../../core/dispatch/extra-repo-audit';
import type { TaskDeliveryContract, TaskStatus } from '../../core/types';
// 已知副产物豁免路径的纯判定件（@since task_1798322048567_1）：包内唯一出处，经包索引引用。
import { matchesSideEffectExemptPath } from '@stratix-rts/task-engine';

import type { TaskArtifactRescue } from './task-artifact-rescue';
import type { TaskDeliveryReview } from './task-delivery';
import { auditTaskWriteScope } from './task-delivery';
import { createNodeTaskDeliveryReviewer, STRATIX_SCRATCH_DIR, type NodeTaskDeliveryReviewInput } from './task-delivery-node';
import { resolveDerivedScope } from './task-derived-scope-node';
import {
  compareTaskEngineDistToWorkspaceSource,
  resolveTaskEnginePackageDirUnder,
  settleTaskEngineDistStaleness,
} from './task-engine-source-fingerprint-node';
import type { TaskExecutionEnvironment } from './task-execution-environment';
import {
  mergeAcceptedAllowedPaths,
  readAcceptedPathAuthorizations,
} from './task-path-authorization-ledger';
import type {
  TaskWorkspaceLease,
  TaskWorkspaceLeaseRef,
  TaskWorkspaceLifecycle,
  TaskWorkspacePrepareInput,
  TaskWorkspaceSettlement,
  TaskWorkspaceSettleInput,
  TaskWorkspaceWipSnapshotRecord,
  TaskDeliveryAuditRecord,
  TaskWorkspaceDeliveryReview,
} from './task-workspace-lifecycle';
import { archiveTaskScratchDirectory } from './task-scratch-archive';
import { ensureStratixLinkFamily } from './task-workspace-stratix-links-node';
import { ledgerWorkspaceClaimed, ledgerWorkspaceDestroyed } from './workspace-lifecycle-ledger-node';
import { resolveWorldPath } from './world-path';

export interface NodeTaskWorkspaceLifecycleOptions {
  readonly dataDir: string;
  readonly rescueTaskArtifacts: TaskArtifactRescue;
  readonly logger?: (line: string) => void;
  readonly gitTimeoutMs?: number;
  readonly maxBuffer?: number;
  // （已移除）`env` 注入口：它只给 world 路径解析用（旧 env reach-in），订阅契约后 world 路径改读
  //   manifest（@since task_1798448643902_1）⇒ 仓内零读取者，连字段一起拆，不留一个「传了也不生效」的死口。
  /**
   * 交付复核执行器（@since task_279，可选）：缺省走 `createNodeTaskDeliveryReviewer(...)`。
   *
   * why 可注入：G2 与验尸门禁**共用同一个执行器**（不复制第二份命令执行器）——
   *   注入一个 spy 就能证明两条门禁调的是同一个函数（只换 auditPath）。
   */
  readonly reviewDelivery?: NodeTaskDeliveryReviewer;
}

/** G2 / 验尸门禁共用的交付复核执行器（= `createNodeTaskDeliveryReviewer()` 的返回值形状）。 */
export type NodeTaskDeliveryReviewer = (
  input: NodeTaskDeliveryReviewInput
) => Promise<TaskDeliveryReview>;

export type TaskWorkspaceRegistryState = 'active' | 'retained' | 'recycled' | 'reclaimed';
export type TaskWorkspaceNodeModulesDependency = 'symlink' | 'exempt_real';

export const WORKTREE_NODE_MODULES_ABSENT_NOTICE =
  '【依赖缺席告知】package-lock.json 与共享检出不一致，本工作区未自动供给 node_modules（新建 worktree 为 absent）。'
  + '验证前请在本工作区执行 npm ci；或将共享检出的 node_modules 安全物化到本工作区，不得写入共享检出。'
  + '本地实装形成的 real_directory 已由本任务的 exempt_real 登记豁免：交付审计会记录该豁免，'
  + '不会仅因 real_directory 形态拒收。';

export const WORKTREE_NODE_MODULES_SYMLINK_NOTICE =
  '【依赖软链告知】package-lock.json 与共享检出一致，本工作区 node_modules 是指向共享检出的软链。'
  + '禁止在本工作区执行 npm ci、npm install 等会改写共享依赖的操作；如确需本地实装，'
  + '请复制工作区到隔离副本后在副本内验证，不得写入共享检出。';

/**
 * 【A 腿 · 只读告警】软链穿透的引擎 dist 相对本工区源码滞后（@since task_1797792191637_7）。
 *
 * why 只告警不改链：软链指向**共享检出**的 node_modules，改链/重装都会写共享面，跨检出
 *   行为风险不可控；类型面已由根 tsconfig paths 钉死到本工区 src（修法 B，治本），这里只剩
 *   「jest 运行时可能吃到旧 dist」的提示义务。
 */
export const WORKTREE_TASK_ENGINE_STALENESS_NOTICE =
  '【引擎构建滞后告知】本工作区 node_modules 软链指向共享检出的 @stratix-rts/task-engine，'
  + '其 dist 构建产物相对本工作区的 packages/task-engine 源码滞后。'
  + '类型解析已钉死到本工作区源码（根 tsconfig paths），类型门禁不受影响；'
  + '如需让 jest 运行时吃到新引擎代码，请在交付合同自带 npm run build:task-engine 前置，'
  + '不得直接写入共享检出的 node_modules。';

/** 同上，但证据缺失（缺 manifest / 清单损坏 / 正在重建）⇒ 如实说「无法核实」，不冒充 fresh。 */
export const WORKTREE_TASK_ENGINE_STALENESS_UNVERIFIED_NOTICE =
  '【引擎构建存疑告知】本工作区 node_modules 软链指向共享检出的 @stratix-rts/task-engine，'
  + '但无法核实其 dist 构建产物是否与本工作区源码一致（缺构建清单 / 清单不可读 / 正在重建中）。'
  + '类型解析已钉死到本工作区源码（根 tsconfig paths），类型门禁不受影响；'
  + '如遇来源不明的运行时行为，可在交付合同自带 npm run build:task-engine 前置，'
  + '不得直接写入共享检出的 node_modules。';

/** 任务工作区 git 目录的形态（@since task_1798577558521_1）。 */
export type WorktreeGitDirForm = 'linked' | 'self_contained' | 'absent';

/**
 * **任务工作区 git 目录形态探针**（@since task_1798577558521_1，纯文件系统只读、no-throw）：
 *
 *   - `linked` —— `.git` 是**文件**，内容是 `gitdir: <路径>` 指针（`git worktree add` 的产物，
 *     真相源在共享检出的 `.git/worktrees/<名>`）：本仓 prepare 的正常产物形态；
 *   - `self_contained` —— `.git` 是**目录**（自含仓，引用 / 对象全在工作区内部）：
 *     交付分支 ref 落在**自己**的 git 目录里，主检出里没有它的 `refs/heads/<branch>`
 *     ⇒ 交付合并窄门（delivery-merge-node 的 branch_ref_not_in_merge_root）按这个形态拦人；
 *   - `absent` —— 目录不存在 / `.git` 缺席 / 探测抛错：判不了按「没有」落（两个消费面
 *     —— prepare 告警与合并窄门 —— 都把 absent 当「形态不明，不拦不告警」，绝不猜）。
 *
 * why 放这里（唯一出处）：合并窄门（gateway/service/delivery-merge-node）与 prepare 告警
 *   （本文件）要的是**同一把尺** —— 形态判定漂成两份迟早对不上。
 */
export function probeWorktreeGitDirForm(directory: string): WorktreeGitDirForm {
  try {
    const gitPath = path.join(directory, '.git');
    const stats = statSync(gitPath);
    if (stats.isDirectory()) return 'self_contained';
    if (stats.isFile()) {
      const head = readFileSync(gitPath, 'utf8').trim();
      return head.startsWith('gitdir:') ? 'linked' : 'self_contained';
    }
    return 'absent';
  } catch {
    return 'absent';
  }
}

/**
 * **git 目录沙箱只读告警**（@since task_1798577558521_1 · mission_1798572043428_48 根因）：
 * DSH 通道的 worker 沙箱（双层 bwrap）可写根 = 任务工作区 + 派单合同 `extra_rw_paths` + /tmp，
 * **不含任务 git 目录**（外层白名单给 gitdir 点洞，但 dsh 第二层沙箱只认 `--add-dir`，
 * 内层 `--ro-bind / /` 把洞盖掉 ⇒ git 目录在 worker 视角只读）⇒ worker 内 `git commit` /
 * `git fetch` / 引用迁移会撞 EROFS（只读文件系统），也**不该**自迁 git 目录绕过。
 * 告警随登记处落盘（entry.gitDirSandboxNotice），由网关传输层按通道拼进 worker prompt。
 */
export const WORKTREE_GIT_DIR_SANDBOX_NOTICE =
  '【git 目录只读告知】本任务工作区的 git 目录在 worker 沙箱内很可能是只读的（沙箱可写根 '
  + '= 工作区 + 合同 extra_rw_paths + /tmp）。请把改动写在工作区内并如实记录即可；'
  + '不要自行执行 git commit / git fetch 等写 git 目录的动作（会撞只读文件系统），'
  + '也不要自行迁移或重建 git 目录来绕过 —— 交付由网关按快照收编，引用由父会话处置。';

/**
 * **git 目录形态 → 沙箱只读告警**的映射（@since task_1798577558521_1，纯函数、no-throw）：
 * 自含形态 ⇒ 告警文案；linked（prepare 正常产物）/ absent（判不了）⇒ undefined（不告警不猜）。
 * prepare 与测试共用这一份判定 —— 形态探针是上面那把尺，这里只做「要不要告警」的翻译。
 */
export function gitDirSandboxNoticeOf(directory: string): string | undefined {
  return probeWorktreeGitDirForm(directory) === 'self_contained' ? WORKTREE_GIT_DIR_SANDBOX_NOTICE : undefined;
}

/**
 * **WIP 快照提交的主题**（单一事实源 · @since task_1797841741629_8）——
 *   收尾快照用它造提交，续 WIP 基点解析口（gateway/service/wip-base.ts）用它认提交。
 *
 * why 抽成函数而不是各写各的字面量：读口与写口必须逐字一致 ——
 *   主题差一个字，续 WIP 的基点解析就会把「worker 自己的提交」当成 WIP 快照（或反过来），
 *   判据漂在两处 ⇒ 迟早对不上。
 */
export function wipCommitSubject(taskId: string): string {
  return `chore(stratix): WIP ${taskId}`;
}

export interface TaskWorkspaceRegistryEntry {
  readonly taskId: string;
  readonly sourceRoot: string;
  readonly directory: string;
  readonly branch: string;
  readonly baseRef: string;
  readonly baseCommit: string;
  readonly nodeModulesDependency?: TaskWorkspaceNodeModulesDependency;
  readonly nodeModulesDependencyNotice?: string;
  /**
   * 引擎 dist 相对本工区源码滞后（或无法核实）的只读告警（@since task_1797792191637_7）。
   * 仅在 node_modules 为软链形态时核对；不改链、不阻断 prepare。
   */
  readonly nodeModulesStalenessNotice?: string;
  /**
   * **git 目录沙箱只读告警**（可选，@since task_1798577558521_1）—— prepare 时探测任务工作区
   * git 目录形态后落下的旁路告知（文案见 {@link WORKTREE_GIT_DIR_SANDBOX_NOTICE}）。
   * why 全 optional：老条目没有这个字段 ⇒ 视为「未告警」；登记册版本不 bump。
   * 消费面在网关传输层（dsh 通道把告警拼进 worker prompt），登记处只负责如实记。
   */
  readonly gitDirSandboxNotice?: string;
  readonly retainRequested: boolean;
  /**
   * 任务**显式**要求保留工作区（@since task_1797157995728_13）。
   *
   * why 与 retainRequested 分开记：`retainRequested` 是「收尾时保不保留」（缺省 true），
   *   而本字段是「人有没有明确说别删」—— 回收策略只认后者：
   *   缺省保留的工作区照样会被终态回收清掉，显式保留的永不被回收。
   * 老登记条目没有这个字段 ⇒ 视为「未显式保留」（存量正是要清的那批）。
   */
  readonly retainExplicit?: boolean;
  readonly state: TaskWorkspaceRegistryState;
  readonly createdAt: string;
  readonly endedAt?: string;
  readonly outcome?: 'completed' | 'failed';
  readonly headCommit?: string;
  readonly artifactDirectory?: string | null;
  /** 回收时刻（@since task_1797157995728_13）：工作区被回收的时间。 */
  readonly reclaimedAt?: string;
  /** 回收时分支是否一并删掉（@since task_1797157995728_13）。 */
  readonly branchDeleted?: boolean;
  // ── 分支清扫字段（@since task_1797614876281_11 · 设计稿 docs/design/branch-lifecycle.md §3.2）──
  // why 全 optional：老条目没有这些字段 ⇒ 视为「未 triage」；登记册版本不 bump（§3.1）。
  // why 复用既有 `branchDeleted` 布尔标记：新字段只补**时刻**与**原因**，不重复造语义。
  /**
   * 待 triage 分桶：A 可删 / B 有货 / C 废弃；error = git 失败（fail-closed，绝不自动删）。
   *
   * why 落登记册字段而不是 git 标签（设计稿 §1.3）：登记册已是 sweep 的既定事实源，
   *   标签是真引用（进 clone / for-each-ref / pack），存量按天涨 ⇒ 标签污染会永久化。
   */
  readonly triageBucket?: 'A' | 'B' | 'C' | 'error';
  /** 打标时刻（ISO8601）。 */
  readonly triageAt?: string;
  /** 打标来源：sweep-auto = 清扫自动打；manual = 人工复判（桶会变：B → C 直接覆盖）。 */
  readonly triageBy?: 'sweep-auto' | 'manual';
  /** 一句话依据（cherry ± 摘要 / diff stat 摘要）。 */
  readonly triageReason?: string;
  /** B/C 桶的 diff 摘要文件（`task-artifacts/<taskId>/branch-triage.txt`）。 */
  readonly triageEvidencePath?: string;
  /** 分支实际删除时刻（态一 / 态二执行后写；闸关时**不出现**）。 */
  readonly branchDeletedAt?: string;
  /** 删除原因：merged_to_master = gate1（tip 已并入 master）；superseded_by_chain_tail = gate2（链尾取代）。 */
  readonly branchDeleteReason?: 'merged_to_master' | 'superseded_by_chain_tail';
  readonly error?: string;
  readonly delivery?: TaskDeliveryContract;
  readonly referenceFiles?: readonly string[];
  readonly deliveryAudit?: TaskDeliveryAuditRecord;
  readonly outOfScopeFiles?: readonly string[];
  /** 写域外**未跟踪**文件单列（R2 修面）；仅非空时写键（形状不变纪律）。 */
  readonly outOfScopeUntracked?: readonly string[];
  /**
   * 副产物豁免恢复留痕（@since task_1798322048567_1）：收尾时对
   * `delivery.sideEffectExemptPaths` 命中条目实际执行的恢复动作（路径 + 方式）。
   * 仅确有恢复才写键（形状不变纪律）；未登记豁免 ⇒ 键永不出现，行为逐字不变。
   */
  readonly sideEffectRestored?: readonly {
    readonly path: string;
    readonly method: 'checkout' | 'content' | 'untracked-new';
  }[];
  /**
   * 附加可写仓（extra_rw_paths）的**派单时基线**（@since task_1797950282510_19）：
   * 每仓一条（HEAD + 当时已脏的路径）。交付复核据此算差量 ⇒ 附加仓的存量脏文件
   * 不会被记到本单头上。判不出的仓 headCommit=null（差量侧 known=false ⇒ 不参与判定）。
   * 仅声明过附加仓时写键（形状不变纪律）；老条目没有 ⇒ 门禁按「无基线」留痕（不猜）。
   */
  readonly extraRwBaselines?: readonly ExtraRepoBaseline[];
  readonly wipSnapshot?: TaskWorkspaceWipSnapshotRecord;
}

interface RegistryFile {
  readonly version: 1;
  readonly tasks: readonly TaskWorkspaceRegistryEntry[];
}

const EMPTY_REGISTRY: RegistryFile = { version: 1, tasks: [] };
const DEFAULT_GIT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BUFFER = 64 * 1024 * 1024;
const MAX_INCLUDE_FILE_BYTES = 1024 * 1024;
const WIP_INDEX_LOCK_MAX_ATTEMPTS = 5;
const WIP_INDEX_LOCK_RETRY_BASE_MS = 500;

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function runGit(
  cwd: string,
  args: readonly string[],
  options: { readonly timeoutMs: number; readonly maxBuffer: number }
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', [...args], {
      cwd,
      timeout: options.timeoutMs,
      maxBuffer: options.maxBuffer,
      windowsHide: true,
      encoding: 'utf8',
    }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });
}

function isIndexLockOccupied(error: unknown): boolean {
  const text = describe(error);
  return text.includes('index.lock') && /File exists|already exists|EEXIST|文件已存在/i.test(text);
}

function nullSeparatedPaths(text: string): readonly string[] {
  return text.split('\0').filter((item) => item.length > 0);
}

/** 已知副产物豁免恢复的单条结果（@since task_1798322048567_1）。 */
export interface SideEffectExemptRestoreOutcome {
  readonly path: string;
  /** checkout = `git checkout --`（索引态一起回基点）；content = 内容级兜底（`git show <base>:<path>` 写回）；untracked-new = 把误暂存的新副产物从索引摘除。 */
  readonly method: 'checkout' | 'content' | 'untracked-new';
}

/**
 * 已知副产物豁免：把命中条目恢复登记基点形态（@since task_1798322048567_1）。
 *
 * 背景（task_1798310733147_64 实证）：验收链 pretypecheck→sync:dev-fallback 会自动改写
 * `scripts/repo-split/dev-fallback-manifest.json`（worldRoot 相对形态 + sourceBlob 漂移），
 * 该文件不在合同写范围 ⇒ worker 只能发 blocking 提问停机等父会话裁决。合同
 * sideEffectExemptPaths 登记后，收尾在写范围审计与 WIP 快照**之前**把命中条目恢复基点，
 * 使其不进交付 diff、不进快照。
 *
 * 口径：
 * - 只动「dirty 且命中豁免」的条目：干净条目零动作（没改就没恢复之说）；
 * - 先试 `git checkout -- <path>`（工作树与索引一起回基点）；共享检出 index.lock 被占 /
 *   只读盘等场景（task_64 实证 EROFS）⇒ 内容级兜底（`git show <baseCommit>:<path>` 写回，
 *   不动索引，task_64 同款先例）；
 * - 误暂存的新副产物（索引态 A、基点无此文件）⇒ 从索引摘除并删盘（checkout 对它只会
 *   「恢复」出暂存内容，等于没恢复）；
 * - 恢复失败 ⇒ 如实留痕维持现状，**绝不抛**——豁免是降噪不是门禁，收尾不因它炸成失败；
 * - 调用方已保证 exemptPaths 非空；未登记路径本函数压根不会被调（零回归腿）。
 */
export async function restoreSideEffectExemptTargets(input: {
  readonly directory: string;
  readonly baseCommit: string;
  readonly exemptPaths: readonly string[];
  readonly gitTimeoutMs?: number;
  readonly maxBuffer?: number;
  readonly logger?: (line: string) => void;
}): Promise<readonly SideEffectExemptRestoreOutcome[]> {
  const gitOptions = {
    timeoutMs: input.gitTimeoutMs ?? DEFAULT_GIT_TIMEOUT_MS,
    maxBuffer: input.maxBuffer ?? DEFAULT_MAX_BUFFER,
  };
  const status = await runGit(
    input.directory,
    ['status', '--porcelain', '-z', '--untracked-files=normal'],
    gitOptions,
  );
  const outcomes: SideEffectExemptRestoreOutcome[] = [];
  for (const porcelainEntry of parseGitPorcelainEntries(status)) {
    if (isIgnoredPorcelainEntry(porcelainEntry)) continue;
    if (porcelainEntry.status === GIT_PORCELAIN_UNTRACKED) continue;
    const relative = porcelainEntry.path;
    if (!matchesSideEffectExemptPath(relative, input.exemptPaths)) continue;
    // 误暂存的新副产物（索引态 A、基点无此文件）：摘索引 + 删盘，否则 checkout 只会
    // 把暂存内容「恢复」回来，diff 里照样有它。
    if (porcelainEntry.status.startsWith('A')) {
      try {
        await runGit(input.directory, ['rm', '--cached', '--force', '--', relative], gitOptions);
        await fs.rm(path.join(input.directory, relative), { force: true });
        outcomes.push({ path: relative, method: 'untracked-new' });
        input.logger?.(`[task-workspace] 副产物豁免命中：${relative} 是误暂存的新文件，已摘出索引并删盘`);
      } catch (error) {
        input.logger?.(`[task-workspace] 副产物豁免恢复失败，维持现状（${relative}）：${describe(error)}`);
      }
      continue;
    }
    try {
      await runGit(input.directory, ['checkout', '--', relative], gitOptions);
      outcomes.push({ path: relative, method: 'checkout' });
      input.logger?.(`[task-workspace] 副产物豁免命中：${relative} 已恢复基点形态（git checkout）`);
    } catch (checkoutError) {
      try {
        const blob = await runGit(
          input.directory,
          ['show', `${input.baseCommit}:${relative}`],
          gitOptions,
        );
        await fs.writeFile(path.join(input.directory, relative), blob, 'utf8');
        outcomes.push({ path: relative, method: 'content' });
        input.logger?.(
          `[task-workspace] 副产物豁免命中：${relative} 内容级恢复基点`
            + `（git checkout 失败：${describe(checkoutError)}）`,
        );
      } catch (restoreError) {
        input.logger?.(`[task-workspace] 副产物豁免恢复失败，维持现状（${relative}）：${describe(restoreError)}`);
      }
    }
  }
  return outcomes;
}

// ── 附加可写仓（extra_rw_paths）派单基线（@since task_1797950282510_19）──────────────
// 采集参数与语义镜像 gateway 的 extra-repo-audit（rev-parse HEAD / status --porcelain -z，
// 过滤 `!!` 已忽略条目）；差量判定语义只有 core 那一份，这里只取数。
// why 基线必须在**派单时**采：附加仓是共享检出，交付时才知道的脏文件分不清是本单留下的
//   还是别人早就在的 —— 只有派单时的快照能当归属的分界线（存量脏账不得记到本单头上）。
// no-throw 纪律：单仓任何失败 ⇒ headCommit=null、脏单为空（差量侧 known=false ⇒
//   只留痕，不据此判任何东西），绝不把已成功的 prepare 翻成失败。

/** 采一个附加仓的派单时基线：HEAD + 当时已脏的路径（判不了 ⇒ null + 空单，不当成「干净」）。 */
const captureExtraRwBaseline = async (
  repo: string,
  gitOpts: { readonly timeoutMs: number; readonly maxBuffer: number },
): Promise<ExtraRepoBaseline> => {
  let headCommit: string | null = null;
  try {
    headCommit = (await runGit(repo, ['rev-parse', 'HEAD'], gitOpts)).trim() || null;
  } catch {
    headCommit = null;
  }
  let dirtyPaths: readonly string[] = [];
  try {
    const status = await runGit(repo, ['status', '--porcelain', '-z'], gitOpts);
    // 派单时就判不出 HEAD 的仓，脏单也不采（差量侧整体判不了，口径一致）。
    if (headCommit !== null) {
      dirtyPaths = [...new Set(
        parseGitPorcelainEntries(status)
          .filter((entry) => !isIgnoredPorcelainEntry(entry))
          .map((entry) => entry.path),
      )].sort();
    }
  } catch {
    dirtyPaths = [];
  }
  return { repo, headCommit, dirtyPaths };
};

/** 采一批附加仓的基线（no-throw per-repo：单仓失败留判不了条目，不翻 prepare 失败）。 */
const captureExtraRwBaselines = async (
  repos: readonly string[],
  gitOpts: { readonly timeoutMs: number; readonly maxBuffer: number },
): Promise<readonly ExtraRepoBaseline[]> => {
  const captured: ExtraRepoBaseline[] = [];
  for (const repo of repos) {
    captured.push(await captureExtraRwBaseline(repo, gitOpts));
  }
  return captured;
};

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.lstat(target);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function isSymbolicLink(target: string): Promise<boolean> {
  try {
    return (await fs.lstat(target)).isSymbolicLink();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

// ============================================================================
// 物化拥有面（materialized-owned）归一化（@since task_1797788719833_63）
// ============================================================================

/**
 * 物化清单的仓内相对路径 —— **权威来源 = scripts/sync-dev-fallback.mjs 写它**。
 * why 路径写死在这里而不是从别处推导：物化脚本与本模块必须对同一份清单说话；
 *   路径漂移只会让「物化拥有面」判空（最坏 = 退回既有行为，不误伤）。
 */
export const MATERIALIZED_OWNED_MANIFEST_PATH = 'scripts/repo-split/dev-fallback-manifest.json';

/** 清单里承载「物化正文自校验摘要」的键。 */
export const MATERIALIZATION_DIGEST_KEY = 'materializationDigest';

/** 物化拥有面的判定结果。 */
export type MaterializedOwnedDisposition = 'excluded' | 'retained' | 'unknown';

/** 单个物化拥有 tracked 文件的判定结果。 */
export interface MaterializedOwnedFileOutcome {
  /** 仓内相对路径。 */
  readonly path: string;
  /**
   * excluded = 纯物化改写（对 git 隐形 ⇒ 不进快照/交付改动清单）；
   * retained = 有意改动（恢复可见 ⇒ 照旧走写范围审计，授权后可交付）；
   * unknown  = 判不了（不动 ⇒ fail-open，绝不误伤）。
   */
  readonly disposition: MaterializedOwnedDisposition;
  /** 人话原因（留痕用）。 */
  readonly reason: string;
}

/** 一次归一化的汇总。 */
export interface MaterializedOwnedNormalization {
  /** 清单声明的物化拥有 tracked 文件数。 */
  readonly considered: number;
  /** 被判为纯物化改写并对 git 隐形的路径。 */
  readonly excluded: readonly string[];
  /** 被判为有意改动并恢复可见的路径。 */
  readonly retained: readonly string[];
  /** 逐路径判定明细。 */
  readonly outcomes: readonly MaterializedOwnedFileOutcome[];
}

/**
 * 物化正文的**规范形态**（摘要的输入）—— 与 scripts/sync-dev-fallback.mjs 同算法。
 * why 规范化而不是原始字节：清单正文里带着自己的摘要键 ⇒ 原始字节自引用（算不出稳定摘要）。
 *   去掉该键后再按「两空格缩进 + 末尾换行」序列化 ⇒ 两端同算法 ⇒ 摘要可比。
 * 副作用（取舍已知）：只改缩进/空白而不改语义 ⇒ 摘要恒等 ⇒ 该改动被当成纯物化改写排除；
 *   语义级改动（改字段值 / 增删字段）⇒ 摘要失配 ⇒ 恢复可见、照旧走审计。
 */
export function canonicalMaterializationBody(manifest: Record<string, unknown>): string {
  const rest: Record<string, unknown> = { ...manifest };
  delete rest[MATERIALIZATION_DIGEST_KEY];
  return `${JSON.stringify(rest, null, 2)}\n`;
}

/** 物化正文摘要（sha256；与物化脚本写入清单的摘要同算法）。 */
export function computeMaterializationDigest(manifest: Record<string, unknown>): string {
  return `sha256:${createHash('sha256').update(canonicalMaterializationBody(manifest), 'utf8').digest('hex')}`;
}

/** 清单里读到的「物化拥有面」声明。 */
interface MaterializedOwnedManifest {
  /** 物化流程拥有的 tracked 路径（仓内相对）。 */
  readonly ownedTrackedFiles: readonly string[];
  /** 清单正文自身的物化摘要（自校验用）。 */
  readonly materializationDigest: string | null;
  /** 其它物化拥有 tracked 文件的字节摘要（路径 → sha256）。 */
  readonly ownedTrackedDigests: Readonly<Record<string, string>>;
}

/** 读工作区里的物化清单；读不到 / 形状不对 ⇒ null（= 没有物化拥有面，零行为变化）。 */
async function readMaterializedOwnedManifest(
  directory: string
): Promise<MaterializedOwnedManifest | null> {
  let raw: string;
  try {
    raw = await fs.readFile(path.join(directory, MATERIALIZED_OWNED_MANIFEST_PATH), 'utf8');
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  const ownedTrackedFiles = Array.isArray(record.ownedTrackedFiles)
    ? record.ownedTrackedFiles.filter((item): item is string => typeof item === 'string' && item.length > 0)
    : [];
  const materializationDigest = typeof record.materializationDigest === 'string'
    ? record.materializationDigest
    : null;
  const ownedTrackedDigests: Record<string, string> = {};
  const rawDigests = record.ownedTrackedDigests;
  if (rawDigests && typeof rawDigests === 'object' && !Array.isArray(rawDigests)) {
    for (const [key, value] of Object.entries(rawDigests as Record<string, unknown>)) {
      if (typeof value === 'string') ownedTrackedDigests[key] = value;
    }
  }
  return { ownedTrackedFiles, materializationDigest, ownedTrackedDigests };
}

/** 判一个物化拥有 tracked 文件当前是「纯物化改写」还是「有人在物化之后动过它」。 */
async function classifyMaterializedOwnedFile(
  directory: string,
  relative: string,
  manifest: MaterializedOwnedManifest
): Promise<{ readonly disposition: MaterializedOwnedDisposition; readonly reason: string }> {
  const absolute = path.join(directory, relative);
  if (relative === MATERIALIZED_OWNED_MANIFEST_PATH) {
    let parsed: Record<string, unknown>;
    try {
      const value: unknown = JSON.parse(await fs.readFile(absolute, 'utf8'));
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return { disposition: 'unknown', reason: '清单正文不是对象形状 ⇒ 不动' };
      }
      parsed = value as Record<string, unknown>;
    } catch (error) {
      return { disposition: 'unknown', reason: `清单读不到：${describe(error)} ⇒ 不动` };
    }
    const declared = typeof parsed[MATERIALIZATION_DIGEST_KEY] === 'string'
      ? (parsed[MATERIALIZATION_DIGEST_KEY] as string)
      : null;
    if (!declared) {
      return { disposition: 'unknown', reason: '清单没有物化摘要（旧 schema）⇒ 不动' };
    }
    return declared === computeMaterializationDigest(parsed)
      ? { disposition: 'excluded', reason: '摘要恒等 ⇒ 纯物化改写' }
      : { disposition: 'retained', reason: '摘要失配 ⇒ 有他人在物化之后动过它' };
  }
  const expected = manifest.ownedTrackedDigests[relative];
  if (!expected) {
    return { disposition: 'unknown', reason: '清单没有该路径的物化摘要 ⇒ 不动' };
  }
  let bytes: Buffer;
  try {
    bytes = await fs.readFile(absolute);
  } catch (error) {
    return { disposition: 'unknown', reason: `文件读不到：${describe(error)} ⇒ 不动` };
  }
  const actual = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  return actual === expected
    ? { disposition: 'excluded', reason: '字节摘要恒等 ⇒ 纯物化改写' }
    : { disposition: 'retained', reason: '字节摘要失配 ⇒ 有他人在物化之后动过它' };
}

/** 物化拥有面的归一化输入。 */
export interface NormalizeMaterializedOwnedInput {
  /** 托管工作区目录（= 改动清单的采集地）。 */
  readonly directory: string;
  /** 单次 git 调用超时（缺省与工作区探针同值）。 */
  readonly gitTimeoutMs?: number;
  /** git 输出缓冲上限。 */
  readonly maxBuffer?: number;
  /** 留痕日志口（缺省静默）。 */
  readonly logger?: (line: string) => void;
}

/**
 * **物化拥有面归一化**（@since task_1797788719833_63）——
 *   让「工区装配物化」改写出来的 tracked 文件**不进快照/交付改动清单**，
 *   同时**不误伤 worker 真有意的同文件改动**。
 *
 * 事故背景（2026-12-21 一天五单同因冤死）：
 *   task_1797783090699_42 / task_1797783953825_48 / task_1797784933863_51 /
 *   task_1797785343122_56 / task_1797784949043_53 —— 五单都判 write_scope_violation，
 *   violations 里**只有一条**：`scripts/repo-split/dev-fallback-manifest.json`。
 *   根因：`scripts/sync-dev-fallback.mjs`（pretypecheck 钩子会跑）把那份**已跟踪**的
 *   物化清单改写成本机形态（worldRoot → 相对路径、worldCommit → 本机值）⇒ 收尾快照
 *   （WIP 快照）与交付复核的「改动清单」都把它收进去 ⇒ 与合同无关的文件判越界 ⇒
 *   活干完被基础设施判死。
 *
 * 口径（**只排除"纯物化改写"**）：
 *   物化脚本写清单时留一个**自校验摘要**（materializationDigest）⇒ 任何一方都能独立判定
 *   「这份清单现在的内容 == 物化脚本刚写出来的内容」还是「有人在物化之后动过它」。
 *   - 摘要恒等 ⇒ 纯物化改写 ⇒ 对 git 隐形（skip-worktree）⇒ 不进改动清单；
 *   - 摘要失配 ⇒ 有意改动 ⇒ 恢复可见（--no-skip-worktree）⇒ 照旧进改动清单，
 *     走合同修订回路（.stratix-scratch/contract-question.json → steer 补授权）显式授权后
 *     仍可交付。
 *
 * why 用 skip-worktree 而不是「快照前还原到 HEAD」：
 *   交付复核的改动清单采集发生在**合同命令之后**（合同命令 = npm run typecheck ⇒
 *   pretypecheck ⇒ 物化重跑 ⇒ 清单再次变脏）⇒ 任何「复核之前还原一次」的动作都会被随后的
 *   物化重新弄脏 ⇒ 还原方案在时序上不成立。skip-worktree 是**索引状态**（不是文件内容），
 *   物化重写工作树文件不会把它清掉 ⇒ 采集时 git 天然看不见该路径 ⇒ 时序上成立。
 *   （git 实测：skip-worktree 路径既不进 `git diff --name-only <base> --`，
 *   也不进 `git add -A` 的暂存结果 ⇒ 收尾快照的 WIP 提交同样不会带上它。）
 *
 * 禁止事项：
 *   1. 在这里做写范围审计（那是 task-delivery 的活）—— 本模块只决定「物化拥有面要不要对
 *      git 隐形」；
 *   2. 动物化脚本的落点（scripts/repo-split/** 是物化陷阱，只许 git checkout 还原）——
 *      本模块只**读**那份清单；
 *   3. 无差别地把清单路径藏起来 —— 摘要失配时必须恢复可见（不误伤真需求）。
 */
export async function normalizeMaterializedOwnedFiles(
  input: NormalizeMaterializedOwnedInput
): Promise<MaterializedOwnedNormalization> {
  const manifest = await readMaterializedOwnedManifest(input.directory);
  if (!manifest || manifest.ownedTrackedFiles.length === 0) {
    return { considered: 0, excluded: [], retained: [], outcomes: [] };
  }
  const gitOptions = {
    timeoutMs: input.gitTimeoutMs ?? DEFAULT_GIT_TIMEOUT_MS,
    maxBuffer: input.maxBuffer ?? DEFAULT_MAX_BUFFER,
  };
  const outcomes: MaterializedOwnedFileOutcome[] = [];
  const excluded: string[] = [];
  const retained: string[] = [];
  for (const relative of manifest.ownedTrackedFiles) {
    const classified = await classifyMaterializedOwnedFile(input.directory, relative, manifest);
    if (classified.disposition === 'unknown') {
      outcomes.push({ path: relative, disposition: 'unknown', reason: classified.reason });
      input.logger?.(`[materialized-owned] ${relative}：${classified.reason}`);
      continue;
    }
    // 索引标记：纯物化改写 ⇒ 对 git 隐形；有意改动 ⇒ 恢复可见。
    // git 拒绝（路径不在索引里 / 索引被锁）⇒ 判不了，不动（fail-open，不误伤）。
    try {
      await runGit(
        input.directory,
        ['update-index', classified.disposition === 'excluded' ? '--skip-worktree' : '--no-skip-worktree', '--', relative],
        gitOptions
      );
    } catch (error) {
      outcomes.push({
        path: relative,
        disposition: 'unknown',
        reason: `索引标记失败：${describe(error)} ⇒ 不动`,
      });
      input.logger?.(`[materialized-owned] ${relative}：索引标记失败 ⇒ 不动`);
      continue;
    }
    outcomes.push({ path: relative, disposition: classified.disposition, reason: classified.reason });
    (classified.disposition === 'excluded' ? excluded : retained).push(relative);
    input.logger?.(
      `[materialized-owned] ${relative}：${classified.disposition === 'excluded'
        ? '纯物化改写 ⇒ 对 git 隐形（不进快照/交付改动清单）'
        : '有他人在物化之后动过它 ⇒ 恢复可见（照旧走写范围审计，授权后可交付）'}`
    );
  }
  return { considered: manifest.ownedTrackedFiles.length, excluded, retained, outcomes };
}

function safeTaskId(taskId: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(taskId)) throw new Error(`非法 taskId：${taskId}`);
  return taskId;
}

function includePath(line: string): string {
  const normalized = path.posix.normalize(line.trim());
  if (
    normalized.length === 0 || normalized === '.' || path.posix.isAbsolute(normalized) ||
    normalized === '..' || normalized.startsWith('../')
  ) {
    throw new Error(`.worktreeinclude 含非法相对路径：${line}`);
  }
  return normalized;
}

/**
 * 共享检出侧的 @stratix 软链族（@since task_1797579133238_3）。
 *
 * why 从「单包绝对链」改成「全族相对链」：旧实现把共享检出的
 * `node_modules/@stratix-rts/task-engine` 建成**指向绝对路径**的链（指向检出外的绝对路径
 * 在检出搬家后永远指着原处），且只管 task-engine 一个包 —— 契约包要么是别人手修的相对链，
 * 要么是坏链。现口径：必需集合按 packages 下各包 package.json 的 name 字段动态推导（同门⑤），
 * 一律建成**相对本检出**的链；已有绝对链/坏链在供给时**自愈**。
 *
 * scope 落在检出外时（如该检出的 node_modules 本身是指向别的检出的软链）⇒ 跳过：
 * 相对链的基准是链所在的真实目录，写进去会改坏**别人**检出的解析。
 */
async function ensureSharedStratixLinkFamily(
  sourceRoot: string,
  logger: (line: string) => void,
): Promise<void> {
  await ensureStratixLinkFamily({
    scopeDir: path.join(sourceRoot, 'node_modules', '@stratix'),
    packagesRoot: sourceRoot,
    logger,
    scopeLabel: '共享',
    linkNoun: '链',
    // 共享侧沿用旧措辞：缺链补建也记「链已纠正」（旧链读不出来 ⇒ <missing>）。
    createVerb: '已纠正',
  });
}

async function packageLockfilesMatch(
  sourceRoot: string,
  directory: string,
  logger: (line: string) => void,
): Promise<boolean> {
  let sourceLock: Buffer;
  let baselineLock: Buffer;
  try {
    sourceLock = await fs.readFile(path.join(sourceRoot, 'package-lock.json'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
    logger(`[task-workspace] sourceRoot package-lock.json 读取失败，按不一致处理：${describe(error)}`);
    return false;
  }
  try {
    baselineLock = await fs.readFile(path.join(directory, 'package-lock.json'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
    logger(`[task-workspace] 基线 package-lock.json 读取失败，按不一致处理：${describe(error)}`);
    return false;
  }
  return sourceLock.equals(baselineLock);
}

/**
 * 工作区自有的 @stratix 软链族（@since task_1797274250204_3 建链；@since task_1797579133238_3 成族）。
 *
 * why 需要它：工作区顶层 `node_modules` 是指向共享检出的软链（形态不变），共享检出里的
 * `@stratix/` 族又指向**共享检出自己**的 packages —— 那是**别家的包**。
 * 工作区真正能自己说了算的入口是 `src/node_modules/@stratix/` 族：src 目录下的导入者
 * （全部业务代码）先命中它，于是 tsc/tsx 读到的是工作区自己的包，而不是别家的。
 *
 * 口径（@since task_1797579133238_3）：必需集合按 packages 下各包 package.json 的 name 字段
 * 动态推导（同门⑤口径），**一族都装齐**（不再只管 task-engine 一个包），
 * 一律**相对本工作区**（`../../../packages/<目录>`），绝对链/坏链/指向别处的链**自愈**。
 *
 * why 相对链：绝对链在目录被复制/搬走后永远指着原处；相对链跟着目录走。
 * 正常形态（链已是相对链且指向自家包）零变更 —— 只查不建。
 */
async function ensureWorkspaceStratixLinkFamily(
  directory: string,
  logger: (line: string) => void,
): Promise<void> {
  await ensureStratixLinkFamily({
    scopeDir: path.join(directory, 'src', 'node_modules', '@stratix'),
    packagesRoot: directory,
    logger,
    scopeLabel: '工作区',
    linkNoun: '软链',
    // why 逐包措辞：引擎包说「引擎」，其余包说「包」（不把「引擎」一词说泛）。
    note: (item) => (item.shortName === 'task-engine' ? '工作区自有引擎' : '工作区自有包'),
  });
}

/**
 * 依赖目录形态取证（@since task_1797274250204_3）—— 只读，不改任何东西。
 *
 * 四种形态：
 * - 'symlink' —— 正常形态：node_modules 是软链（指向共享依赖）。
 * - 'absent' —— 没有 node_modules（软链闸因锁文件不一致而跳过软链的既有形态）。
 * - 'overlay' —— **本地 overlay**：node_modules 是实目录，但内容仍是共享依赖的物化
 *   （顶层以下只有软链，没有真实文件），且 `@stratix-rts/task-engine` 指向**工作区自己的**引擎包。
 * - 'real_directory' —— 本地实装形态（npm install 之类）：实目录里有真实文件，依赖集已与共享那份分叉。
 *
 * why 区分 overlay 与 real_directory：门禁要拦的是**依赖集分叉**（本地实装会让门禁跑的
 * 依赖与共享那份不是同一套，结论不可比），而不是「node_modules 是目录」这件事本身。
 * 事故单（task_1797268131392_88 / task_1797271373430_111）就是 overlay 形态被当成实装形态误杀。
 */
export type WorktreeNodeModulesForm = 'symlink' | 'absent' | 'overlay' | 'real_directory';

/** overlay 取证的扫描预算：软链农场条目多（~700），但每层都不跟随软链 ⇒ 遍历很浅。 */
const OVERLAY_SCAN_MAX_ENTRIES = 5000;

async function hasOnlyLinkedPackages(modulesDirectory: string): Promise<boolean> {
  let budget = OVERLAY_SCAN_MAX_ENTRIES;
  const stack: { readonly directory: string; readonly depth: number }[] = [
    { directory: modulesDirectory, depth: 0 },
  ];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries: Dirent[];
    try {
      entries = await fs.readdir(current.directory, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const entry of entries) {
      budget -= 1;
      if (budget < 0) return false;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        // 顶层（含 @scope 容器）允许是真目录；再往下的真目录 = 本地实装的包内容。
        if (current.depth === 0) {
          stack.push({ directory: path.join(current.directory, entry.name), depth: current.depth + 1 });
          continue;
        }
        return false;
      }
      // 顶层真实文件（npm 写的 .package-lock.json 之类）放行；更深的真实文件 = 本地实装。
      if (current.depth > 0) return false;
    }
  }
  return true;
}

async function isWorkspaceOwnEngineLink(cwd: string): Promise<boolean> {
  const ownPackage = path.join(cwd, 'packages', 'task-engine');
  if (!(await pathExists(ownPackage))) return false;
  // 12-27 发包改名后引擎真 scope = @stratix-rts；旧 @stratix 别名链保留作回退（旧检出/旧 worktree 形态）。
  const links = [
    path.join(cwd, 'node_modules', '@stratix-rts', 'task-engine'),
    path.join(cwd, 'node_modules', '@stratix', 'task-engine'),
  ];
  let realOwn: string;
  try {
    realOwn = await fs.realpath(ownPackage);
  } catch {
    return false;
  }
  for (const link of links) {
    try {
      if (!(await fs.lstat(link)).isSymbolicLink()) continue;
      if ((await fs.realpath(link)) === realOwn) return true;
    } catch {
      // 该路径不存在/读不动 ⇒ 试下一条
    }
  }
  return false;
}

export async function classifyWorktreeNodeModules(cwd: string): Promise<WorktreeNodeModulesForm> {
  const modulesDirectory = path.join(cwd, 'node_modules');
  let stat: Stats;
  try {
    stat = await fs.lstat(modulesDirectory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'absent';
    throw error;
  }
  if (stat.isSymbolicLink()) return 'symlink';
  if (!stat.isDirectory()) return 'real_directory';
  const entries = await fs.readdir(modulesDirectory).catch(() => [] as string[]);
  if (entries.length === 0) return 'real_directory';
  if (!(await hasOnlyLinkedPackages(modulesDirectory))) return 'real_directory';
  if (!(await isWorkspaceOwnEngineLink(cwd))) return 'real_directory';
  return 'overlay';
}

/**
 * 依赖形态的**豁免登记**（@since task_1797274250204_3）—— 交付复核前把豁免写进登记处。
 *
 * 四条来源，任一为真即视为「已登记豁免」：
 *   ① 登记处已登记 'exempt_real'（既有口径：锁文件不一致 ⇒ 本地实装豁免）；
 *   ② 交付合同自带豁免登记（contract.nodeModulesDependency === 'exempt_real'）；
 *   ③ 现场取证为 overlay 形态（依赖集仍是共享那份的物化）⇒ 本次**登记**豁免；
 *   ④ prep 已登记 'symlink'，复核时同一路径演变为 'real_directory' ⇒ 本次**登记**豁免。
 *
 * why ③ 可以自动登记：overlay 与正常软链形态**依赖集相同**（顶层以下全是软链），
 * 门禁跑的依赖与共享那份一致 ⇒ 结论可比。④ 只认 prep 留下的软链事实，补齐任务中途
 * 合法 npm 操作删链建实目录的语义缝；没有 prep 软链登记的实目录仍照旧拒收。
 */
async function resolveNodeModulesDependency(
  cwd: string,
  registered: TaskWorkspaceNodeModulesDependency | undefined,
  contractExempt: boolean,
  logger: (line: string) => void,
): Promise<TaskWorkspaceNodeModulesDependency | undefined> {
  if (registered === 'exempt_real' || contractExempt) return 'exempt_real';
  const form = await classifyWorktreeNodeModules(cwd);
  if (form === 'overlay') {
    logger(
      `[task-workspace] 依赖实目录取证为本地 overlay（依赖集仍是共享那份、引擎指向工作区自有），登记豁免：`
      + `${path.join(cwd, 'node_modules')}`
    );
    return 'exempt_real';
  }
  if (registered === 'symlink' && form === 'real_directory') {
    logger(
      `[task-workspace] 依赖形态由 prep 软链演变为 real_directory，按本任务软链登记转记 exempt_real：`
      + `${path.join(cwd, 'node_modules')}`
    );
    return 'exempt_real';
  }
  return registered;
}

/**
 * 两个路径 realpath 后是否同处（任一不存在/不可解 ⇒ false —— 缺证据不做判定）。
 */
async function sameRealpath(a: string, b: string): Promise<boolean> {
  try {
    return await fs.realpath(a) === await fs.realpath(b);
  } catch {
    return false;
  }
}

/** Claude Code 风格的依赖软链 + .worktreeinclude 小文件复制。 */
export async function prepareWorktreeIgnoredFiles(
  sourceRoot: string,
  directory: string,
  logger: (line: string) => void = () => undefined,
  onNodeModulesDependency: (
    dependency: TaskWorkspaceNodeModulesDependency,
    notice?: string,
  ) => void = () => undefined,
): Promise<void> {
  await ensureSharedStratixLinkFamily(sourceRoot, logger);

  const sourceModules = path.join(sourceRoot, 'node_modules');
  const targetModules = path.join(directory, 'node_modules');
  if (!(await packageLockfilesMatch(sourceRoot, directory, logger))) {
    logger('[task-workspace] package-lock.json 与基线不一致，跳过 node_modules 软链并登记本地实装豁免');
    logger(`[task-workspace] ${WORKTREE_NODE_MODULES_ABSENT_NOTICE}`);
    onNodeModulesDependency('exempt_real', WORKTREE_NODE_MODULES_ABSENT_NOTICE);
  } else if (await pathExists(sourceModules)) {
    if (!(await pathExists(targetModules))) {
      await fs.symlink(await fs.realpath(sourceModules), targetModules, 'dir');
      onNodeModulesDependency('symlink', WORKTREE_NODE_MODULES_SYMLINK_NOTICE);
    } else if (await isSymbolicLink(targetModules)) {
      onNodeModulesDependency('symlink', WORKTREE_NODE_MODULES_SYMLINK_NOTICE);
    }
  }

  await ensureWorkspaceStratixLinkFamily(directory, logger);

  const includeFile = path.join(sourceRoot, '.worktreeinclude');
  if (!(await pathExists(includeFile))) return;
  const text = await fs.readFile(includeFile, 'utf8');
  const entries = text.split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
    .map(includePath);
  for (const relative of entries) {
    const source = path.join(sourceRoot, ...relative.split('/'));
    const target = path.join(directory, ...relative.split('/'));
    const stat = await fs.stat(source);
    if (!stat.isFile()) throw new Error(`.worktreeinclude 只支持普通文件：${relative}`);
    if (stat.size > MAX_INCLUDE_FILE_BYTES) {
      throw new Error(`.worktreeinclude 文件超过 1MiB：${relative}`);
    }
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.copyFile(source, target);
  }
}

async function readRegistry(filePath: string): Promise<RegistryFile> {
  try {
    const parsed = JSON.parse(await fs.readFile(filePath, 'utf8')) as Partial<RegistryFile>;
    if (parsed.version !== 1 || !Array.isArray(parsed.tasks)) throw new Error('登记处形状非法');
    return parsed as RegistryFile;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return EMPTY_REGISTRY;
    throw error;
  }
}

interface RegistryCacheEntry {
  readonly signature: string;
  readonly registry: Promise<RegistryFile>;
}

const registryCache = new Map<string, RegistryCacheEntry>();

async function registrySignature(filePath: string): Promise<string> {
  try {
    const stat = await fs.stat(filePath);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
    throw error;
  }
}

async function readCachedRegistry(filePath: string): Promise<RegistryFile> {
  const signature = await registrySignature(filePath);
  const cached = registryCache.get(filePath);
  if (cached?.signature === signature) return cached.registry;
  const registry = readRegistry(filePath);
  registryCache.set(filePath, { signature, registry });
  try {
    return await registry;
  } catch (error) {
    if (registryCache.get(filePath)?.registry === registry) registryCache.delete(filePath);
    throw error;
  }
}

async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await fs.rename(temporary, filePath);
}

async function writeRegistry(filePath: string, registry: RegistryFile): Promise<void> {
  await writeJsonAtomic(filePath, registry);
  registryCache.delete(filePath);
}

/** 读取登记处（验收/排障共用，不需要理解 worktree 内部结构）。 */
export async function readTaskWorkspaceRegistry(
  dataDir: string
): Promise<readonly TaskWorkspaceRegistryEntry[]> {
  return (await readCachedRegistry(path.join(dataDir, 'task-workspaces', 'registry.json'))).tasks;
}

/**
 * 写回一条登记条目；生命周期各写入方共用「读-改-写 + 原子替换」，并在落盘后失效读缓存。
 */
export async function updateTaskWorkspaceRegistryEntry(
  dataDir: string,
  entry: TaskWorkspaceRegistryEntry
): Promise<void> {
  const registryPath = path.join(dataDir, 'task-workspaces', 'registry.json');
  const registry = await readRegistry(registryPath);
  const tasks = registry.tasks.filter((item) => item.taskId !== entry.taskId);
  tasks.push(entry);
  await writeRegistry(registryPath, { version: 1, tasks });
}

export async function removeTaskWorkspaceRegistryEntry(dataDir: string, taskId: string): Promise<void> {
  const registryPath = path.join(dataDir, 'task-workspaces', 'registry.json');
  const registry = await readRegistry(registryPath);
  const tasks = registry.tasks.filter((item) => item.taskId !== taskId);
  if (tasks.length === registry.tasks.length) return;
  await writeRegistry(registryPath, { version: 1, tasks });
}

export interface WorkspaceGcConfig {
  readonly retainDays: number;
  readonly maxTotalGb: number;
  /**
   * 返修窗口（小时）：failed 且**留有 WIP** 的工作区在这段时间内保留 ——
   *   窗口内 R2 可复用同一 worktree 继承现场接着干；超窗没人接 ⇒ 回收
   *   （分支保留，只删工作区，WIP commit 不丢）。
   *
   * why 挂在工作区 GC 配置这一处：回收策略的所有「多久」口径（保留期 / 容量 / 返修窗口）
   *   归一份配置，运维只改 workspace-gc.json 一处。
   *
   * @since task_1798117036118_55
   */
  readonly reworkWindowHours: number;
}

export const DEFAULT_WORKSPACE_GC_CONFIG: WorkspaceGcConfig = {
  retainDays: 7,
  maxTotalGb: 50,
  // 返修窗口缺省 24h（owner 定稿）：够 R2 复用同一 worktree 继承现场，又不让盘面滞留一整天。
  reworkWindowHours: 24,
};

export interface TaskWorkspaceGcOptions {
  readonly dataDir: string;
  /** 任务相位必须来自任务真相源；查不到或读取失败都按不可确证终态跳过。 */
  readonly getTaskStatus: (taskId: string) => TaskStatus | null | undefined | Promise<TaskStatus | null | undefined>;
  /** 除登记态外，再查执行环持有的在途租约；缺省时只以登记处 active 为活跃租约。 */
  readonly hasActiveLease?: (taskId: string) => boolean | Promise<boolean>;
  readonly now?: () => number;
  readonly logger?: (line: string) => void;
  /**
   * 只处理这些条目（@since task_1797234245337_42：阈值清扫降为兜底 —— 只扫生命周期回收漏网的）。
   * 缺省 = 全部条目（既有口径不变）。
   */
  readonly onlyTaskIds?: readonly string[];
  /**
   * 保护条目（@since task_1797234245337_42）：验尸 / R2 窗口内的现场 —— 兜底清扫也不碰。
   */
  readonly protectTaskIds?: readonly string[];
  /**
   * 只按容量触发（@since task_1797234245337_42：阈值兜底口径）。
   *
   * why 单独一档：保留期清扫已由**生命周期回收**接管（终态转换处即时回收）——
   *   兜底清扫只在「漏网 **且** 容量超阈值」时才删，避免与主路径重复动作。
   */
  readonly capacityOnly?: boolean;
}

export interface TaskWorkspaceGcDeletion {
  readonly taskId: string;
  readonly directory: string;
  readonly bytes: number;
  readonly reason: 'expired' | 'capacity';
  readonly registryUpdated: boolean;
}

export interface TaskWorkspaceGcSkip {
  readonly taskId: string;
  readonly directory: string;
  readonly reason:
    | 'task_not_found'
    | 'task_status_unavailable'
    | 'task_not_terminal'
    | 'active_lease'
    | 'already_reclaimed'
    | 'unsafe_directory'
    | 'directory_missing'
    | 'within_retention_and_capacity'
    | 'delete_failed'
    | 'registry_update_failed'
    /** 本轮清扫范围之外（兜底清扫只扫漏网条目）。 */
    | 'not_in_sweep_scope'
    /** 保护窗内（验尸 / R2 未落地）—— 阈值兜底也不碰。 */
    | 'protection_window';
  readonly detail?: string;
}

export interface TaskWorkspaceGcResult {
  readonly config: WorkspaceGcConfig;
  readonly initialTotalBytes: number;
  readonly finalTotalBytes: number;
  readonly reclaimedBytes: number;
  readonly deleted: readonly TaskWorkspaceGcDeletion[];
  readonly skipped: readonly TaskWorkspaceGcSkip[];
}

interface WorkspaceGcFact {
  readonly directory: string;
  readonly bytes: number;
  readonly mtimeMs: number;
}

interface WorkspaceGcCandidate extends WorkspaceGcFact {
  readonly entry: TaskWorkspaceRegistryEntry;
  readonly sortAt: number;
  readonly expired: boolean;
}

const WORKSPACE_GC_DAY_MS = 24 * 60 * 60 * 1000;
const WORKSPACE_GC_GB_BYTES = 1024 ** 3;
const TERMINAL_TASK_STATUSES: ReadonlySet<TaskStatus> = new Set(['completed', 'failed', 'cancelled']);

function validWorkspaceGcNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export async function loadWorkspaceGcConfig(
  dataDir: string,
  logger: (line: string) => void,
): Promise<WorkspaceGcConfig> {
  const configPath = path.join(dataDir, 'workspace-gc.json');
  let raw: string;
  try {
    raw = await fs.readFile(configPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { ...DEFAULT_WORKSPACE_GC_CONFIG };
    logger(`[workspace-gc] workspace-gc.json 读取失败，降级为缺省配置：${describe(error)}`);
    return { ...DEFAULT_WORKSPACE_GC_CONFIG };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<WorkspaceGcConfig> | null;
    if (
      parsed !== null && typeof parsed === 'object' &&
      validWorkspaceGcNumber(parsed.retainDays) && validWorkspaceGcNumber(parsed.maxTotalGb)
    ) {
      return {
        retainDays: parsed.retainDays,
        maxTotalGb: parsed.maxTotalGb,
        // 返修窗口是**可选**字段：老配置没有它 ⇒ 用缺省 24h，
        //   不因「缺这个字段」把整份配置降级（老配置的 retainDays / maxTotalGb 照旧生效）。
        reworkWindowHours: validWorkspaceGcNumber(parsed.reworkWindowHours)
          ? parsed.reworkWindowHours
          : DEFAULT_WORKSPACE_GC_CONFIG.reworkWindowHours,
      };
    }
    logger('[workspace-gc] workspace-gc.json 不合法或缺字段，降级为缺省配置（retainDays=7，maxTotalGb=50，reworkWindowHours=24）');
  } catch (error) {
    logger(`[workspace-gc] workspace-gc.json 不是合法 JSON，降级为缺省配置：${describe(error)}`);
  }
  return { ...DEFAULT_WORKSPACE_GC_CONFIG };
}

/**
 * 托管工作区目录的形状校验（@since task_1797157995728_13 起对外可见）。
 *
 * why 是**单一事实源**：GC 与终态回收都要删盘，两处各写一份形状校验 ⇒ 将来改形状时
 *   有一处忘了改 ⇒ 回收敢删 GC 不敢删的目录（或反之）。两条路径共用这一把尺。
 */
export function managedWorkspaceDirectory(
  dataDir: string,
  entry: TaskWorkspaceRegistryEntry
): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(entry.taskId)) return null;
  const root = path.resolve(dataDir, 'task-workspaces');
  const directory = path.resolve(entry.directory);
  if (path.dirname(directory) !== path.join(root, entry.taskId)) return null;
  return /^worktree(-r\d+)?$/.test(path.basename(directory)) ? directory : null;
}

async function workspaceDirectorySize(target: string): Promise<number> {
  const stat = await fs.lstat(target);
  if (!stat.isDirectory() || stat.isSymbolicLink()) return stat.size;
  let total = 0;
  for (const child of await fs.readdir(target, { withFileTypes: true })) {
    total += await workspaceDirectorySize(path.join(target, child.name));
  }
  return total;
}

function gcSkip(
  entry: TaskWorkspaceRegistryEntry,
  reason: TaskWorkspaceGcSkip['reason'],
  detail?: string,
): TaskWorkspaceGcSkip {
  return {
    taskId: entry.taskId,
    directory: entry.directory,
    reason,
    ...(detail ? { detail } : {}),
  };
}

/**
 * 显式工作区 GC：先核任务终态与活跃租约，再按最老优先删超期项；容量仍超标才删未超期项。
 * 只删登记目录并把对应条目迁成 reclaimed，不删分支、登记条目或 execution 现场。
 */
export async function gcTaskWorkspaces(options: TaskWorkspaceGcOptions): Promise<TaskWorkspaceGcResult> {
  const logger = options.logger ?? ((): void => undefined);
  const now = options.now ?? Date.now;
  const config = await loadWorkspaceGcConfig(options.dataDir, logger);
  const registryPath = path.join(options.dataDir, 'task-workspaces', 'registry.json');
  const registry = await readRegistry(registryPath);
  const facts = new Map<TaskWorkspaceRegistryEntry, WorkspaceGcFact | null>();
  const countedDirectories = new Set<string>();
  let totalBytes = 0;

  for (const entry of registry.tasks) {
    const directory = managedWorkspaceDirectory(options.dataDir, entry);
    if (!directory || !(await pathExists(directory))) {
      facts.set(entry, null);
      continue;
    }
    const stat = await fs.lstat(directory);
    const bytes = await workspaceDirectorySize(directory);
    facts.set(entry, { directory, bytes, mtimeMs: stat.mtimeMs });
    if (!countedDirectories.has(directory)) {
      countedDirectories.add(directory);
      totalBytes += bytes;
    }
  }

  const deleted: TaskWorkspaceGcDeletion[] = [];
  const skipped: TaskWorkspaceGcSkip[] = [];
  const candidates: WorkspaceGcCandidate[] = [];
  const cutoff = now() - config.retainDays * WORKSPACE_GC_DAY_MS;

  for (const entry of registry.tasks) {
    let status: TaskStatus | null | undefined;
    try {
      status = await options.getTaskStatus(entry.taskId);
    } catch (error) {
      skipped.push(gcSkip(entry, 'task_status_unavailable', describe(error)));
      continue;
    }
    if (status === null || status === undefined) {
      skipped.push(gcSkip(entry, 'task_not_found'));
      continue;
    }
    if (!TERMINAL_TASK_STATUSES.has(status)) {
      skipped.push(gcSkip(entry, 'task_not_terminal', status));
      continue;
    }

    let activeLease = entry.state === 'active';
    try {
      activeLease ||= await options.hasActiveLease?.(entry.taskId) ?? false;
    } catch (error) {
      skipped.push(gcSkip(entry, 'active_lease', `租约状态读取失败：${describe(error)}`));
      continue;
    }
    if (activeLease) {
      skipped.push(gcSkip(entry, 'active_lease', entry.state === 'active' ? '登记态 active' : undefined));
      continue;
    }
    if (entry.state === 'reclaimed') {
      skipped.push(gcSkip(entry, 'already_reclaimed'));
      continue;
    }
    if (options.onlyTaskIds && !options.onlyTaskIds.includes(entry.taskId)) {
      skipped.push(gcSkip(entry, 'not_in_sweep_scope'));
      continue;
    }
    if (options.protectTaskIds?.includes(entry.taskId)) {
      skipped.push(gcSkip(entry, 'protection_window'));
      continue;
    }

    const fact = facts.get(entry);
    if (!managedWorkspaceDirectory(options.dataDir, entry)) {
      skipped.push(gcSkip(entry, 'unsafe_directory'));
      continue;
    }
    if (!fact) {
      skipped.push(gcSkip(entry, 'directory_missing'));
      continue;
    }
    const createdAt = Date.parse(entry.createdAt);
    const sortAt = Number.isFinite(createdAt) ? createdAt : fact.mtimeMs;
    candidates.push({ entry, ...fact, sortAt, expired: sortAt <= cutoff });
  }

  candidates.sort((left, right) =>
    left.sortAt - right.sortAt || left.entry.taskId.localeCompare(right.entry.taskId)
  );
  const maxTotalBytes = config.maxTotalGb * WORKSPACE_GC_GB_BYTES;
  const initialTotalBytes = totalBytes;
  let reclaimedBytes = 0;

  for (const candidate of candidates) {
    const { entry, directory, bytes } = candidate;
    let currentStatus: TaskStatus | null | undefined;
    try {
      currentStatus = await options.getTaskStatus(entry.taskId);
      if (currentStatus === null || currentStatus === undefined || !TERMINAL_TASK_STATUSES.has(currentStatus)) {
        skipped.push(gcSkip(entry, 'task_not_terminal', currentStatus ?? '任务已消失'));
        continue;
      }
      if (entry.state === 'active' || await options.hasActiveLease?.(entry.taskId)) {
        skipped.push(gcSkip(entry, 'active_lease'));
        continue;
      }
    } catch (error) {
      skipped.push(gcSkip(entry, 'task_status_unavailable', describe(error)));
      continue;
    }

    // 兜底口径（capacityOnly）：只在容量超阈值时删 —— 保留期清扫由生命周期回收接管。
    const capacityExceeded = totalBytes > maxTotalBytes;
    if (options.capacityOnly ? !capacityExceeded : (!candidate.expired && !capacityExceeded)) {
      skipped.push(gcSkip(entry, 'within_retention_and_capacity'));
      continue;
    }
    const reason = options.capacityOnly ? 'capacity' : candidate.expired ? 'expired' : 'capacity';
    try {
      const latest = await readRegistry(registryPath);
      const current = latest.tasks.find((item) => item.taskId === entry.taskId);
      if (!current || current.state === 'active' || current.directory !== entry.directory) {
        skipped.push(gcSkip(entry, 'active_lease', '删除前登记已变化'));
        continue;
      }
      await fs.rm(directory, { recursive: true, force: false });
      totalBytes = Math.max(0, totalBytes - bytes);
      reclaimedBytes += bytes;
    } catch (error) {
      const detail = describe(error);
      skipped.push(gcSkip(entry, 'delete_failed', detail));
      continue;
    }

    let registryUpdated = false;
    try {
      const latest = await readRegistry(registryPath);
      let found = false;
      const tasks = latest.tasks.map((item) => {
        if (item.taskId !== entry.taskId) return item;
        found = true;
        return { ...item, state: 'reclaimed' as const };
      });
      if (!found) throw new Error('登记条目已消失');
      await writeRegistry(registryPath, { version: 1, tasks });
      registryUpdated = true;
    } catch (error) {
      const detail = `目录已删，登记迁移失败：${describe(error)}`;
      skipped.push(gcSkip(entry, 'registry_update_failed', detail));
    }
    deleted.push({ taskId: entry.taskId, directory, bytes, reason, registryUpdated });
    logger(`[workspace-gc] 已回收 ${entry.taskId}：${directory}（${reason}，${bytes} bytes）`);
  }

  for (const item of skipped) {
    logger(
      `[workspace-gc] 跳过 ${item.taskId}：${item.directory}` +
      `（${item.reason}${item.detail ? `；${item.detail}` : ''}）`,
    );
  }
  logger(
    `[workspace-gc] 完成：回收 ${deleted.length} 个，跳过 ${skipped.length} 个；` +
    `目录总量 ${initialTotalBytes} → ${totalBytes} bytes（上限 ${maxTotalBytes} bytes）`,
  );
  return { config, initialTotalBytes, finalTotalBytes: totalBytes, reclaimedBytes, deleted, skipped };
}

/**
 * 分支可用性探针的结果（@since task_1797096446632_29；R2 判据修正 @since task_1797100435829_3）。
 *
 * why 是探针而不是布尔：派单方（人 / 外部 driver）需要知道**为什么**被拒 ——
 * 「分支已被别的任务的工作区占用」与「分支已存在但没有工作区」是两回事，处置也不同
 * （前者先回收占用，后者换个分支名）。
 */
export interface BranchAvailabilityProbe {
  readonly branch: string;
  /** 分支在仓库里**已存在**（refs/heads/<branch> 可解析）。 */
  readonly exists: boolean;
  /** 该分支上的 worktree 目录（活的；陈旧登记不算）。 */
  readonly worktreePath: string | null;
  /** 占用该分支的任务 id（工作区登记处里**任何 state** 的那条，见 occupiedByTaskState）。 */
  readonly occupiedByTaskId: string | null;
  /** 占用者那条登记的 state；null = 登记处里没有归属。 */
  readonly occupiedByTaskState: TaskWorkspaceRegistryState | null;
  /**
   * **信息位**：该分支上是否挂着一个**无归属**的活 worktree（可回收重建的迹象）。
   *
   * why 不再是放行判据（R2 真机事故 2026-12-13 02:1x）：旧判据
   *   `reusable = exists && worktreePath !== null && occupiedByTaskId === null`
   *   是**虚构**的 —— 当时创建路径只有 `git worktree add -b <分支> <新路径>`，
   *   目录还在就复用 ⇒ 分支已存在时 `worktree add -b` **必败**。
   *   真机证据：对已存在分支 assign ⇒ 前置校验放行 ⇒ 创建相位秒败 ⇒ 任务落 failed
   *   （task_1797099434081_7）。故本字段只当**理由细节**用，不参与 available 判定。
   */
  readonly reusable: boolean;
  /**
   * **放行判据（单源）**：分支不存在 ⇒ 可用；分支已存在 ⇒ 不可用，唯一例外是登记态
   * reclaimed 且目录已回收 —— prepare 会接回这个保留分支，不再执行 `worktree add -b`。
   */
  readonly available: boolean;
  /** 人话原因（available=false 时给派单方看）；null = 没理由（可用）。 */
  readonly reason: string | null;
}

/**
 * 探一次分支可用性（@since task_1797096446632_29）—— 派单**受理前**的前置校验用。
 *
 * why 只读不写：探针跑在受理之前，任何写动作（建 worktree / 改登记处）都不许发生 ——
 *   零副作用铁律：拒绝面上一条单都不建。
 *
 * why 探不出来时**放行**（fail-open，不是 fail-closed）：探针失败（不是 git 仓库 / git 不在）
 *   时拒绝全部派单会把整条链路打死；而工作区创建失败的**后果**已经被分类码
 *   `workspace_unavailable` 兜住（任务如实 failed、编组任务不被连带取消）⇒ 放行是安全的。
 *
 * 判据（R2 @since task_1797100435829_3）：**分支已存在 ⇒ 不可用**（refs/heads 可 verify
 *   即算），与创建行为逐字一致；旧的「目录还在且无归属 ⇒ 可复用」判据是虚构的
 *   （真机事故 2026-12-13 02:1x）。GC reclaimed 是唯一例外：目录已删，prepare 明确接回旧分支。
 */
export async function probeBranchAvailability(input: {
  readonly sourceCwd: string;
  readonly branch: string;
  /** 数据目录（读工作区登记处，判「谁占着这个分支」）；缺省 = 不判占用。 */
  readonly dataDir?: string;
}): Promise<BranchAvailabilityProbe> {
  const branch = input.branch;
  const gitOptions = {
    timeoutMs: DEFAULT_GIT_TIMEOUT_MS,
    maxBuffer: DEFAULT_MAX_BUFFER,
  };
  let exists = false;
  let worktreePath: string | null = null;
  try {
    await runGit(input.sourceCwd, [
      'rev-parse',
      '--verify',
      '--quiet',
      '--end-of-options',
      `refs/heads/${branch}`,
    ], gitOptions);
    exists = true;
  } catch {
    exists = false;
  }
  if (exists) {
    worktreePath = await findWorktreeForBranch(input.sourceCwd, branch, gitOptions);
  }
  let occupiedByTaskId: string | null = null;
  let occupiedByTaskState: TaskWorkspaceRegistryState | null = null;
  if (input.dataDir) {
    try {
      const registry = await readTaskWorkspaceRegistry(input.dataDir);
      const owner = pickBranchOwner(registry, branch);
      occupiedByTaskId = owner?.taskId ?? null;
      occupiedByTaskState = owner?.state ?? null;
    } catch {
      occupiedByTaskId = null;
      occupiedByTaskState = null;
    }
  }
  // 信息位（不参与放行判定）：分支上是否挂着一个**无归属**的活 worktree。
  const reusable = exists && worktreePath !== null && occupiedByTaskId === null;
  if (!exists) {
    return {
      branch,
      exists,
      worktreePath,
      occupiedByTaskId,
      occupiedByTaskState,
      reusable,
      available: true,
      reason: null,
    };
  }
  // 只有 GC 已删目录的 reclaimed 分支可由 prepare 接回；其它既有分支仍一律拒绝。
  const reclaimedBranch = occupiedByTaskState === 'reclaimed' && worktreePath === null;
  const reason = reclaimedBranch
    ? null
    : occupiedByTaskId
      ? `分支「${branch}」已存在，且由任务 ${occupiedByTaskId} 的工作区占用（state=${occupiedByTaskState}）`
      : worktreePath
        ? `分支「${branch}」已存在（该分支上挂着活工作区 ${worktreePath}）`
        : `分支「${branch}」已存在（可能是遗留分支或陈旧 worktree）`;
  return {
    branch,
    exists,
    worktreePath,
    occupiedByTaskId,
    occupiedByTaskState,
    reusable,
    available: reclaimedBranch,
    reason,
  };
}

/**
 * 在工作区登记处里找这个分支的**归属者**（@since task_1797100435829_3）。
 *
 * why 不再只数 `state === 'active'`（R2 真机事故 2026-12-13 02:1x）：
 *   保留态（retained）的工作区同样占着这个分支 —— 旧口径把它当「无主」⇒ 前置校验放行 ⇒
 *   创建相位 `git worktree add -b` 秒败 ⇒ 任务落 failed。故**任何 state** 的条目都算「有归属」。
 *
 * why 优先 active：同一个分支上若有在办任务，报在办任务（处置=先回收/等它收尾）；
 *   否则取最近登记的那条（retained / recycled / reclaimed）；只有 reclaimed 放行接回分支。
 */
function pickBranchOwner(
  registry: readonly TaskWorkspaceRegistryEntry[],
  branch: string
): TaskWorkspaceRegistryEntry | null {
  const candidates = registry.filter((item) => item.branch === branch);
  if (candidates.length === 0) return null;
  const rank = (state: TaskWorkspaceRegistryEntry['state']): number =>
    state === 'active' ? 0 : state === 'retained' ? 1 : 2;
  return [...candidates].sort(
    (left, right) =>
      rank(left.state) - rank(right.state) ||
      (left.createdAt < right.createdAt ? 1 : left.createdAt > right.createdAt ? -1 : 0)
  )[0] ?? null;
}

/**
 * 这个分支还能不能被「接回」复用（@since task_1797157995728_13）。
 *
 * why 加这一条：GC 会把已回收工作区迁成 reclaimed；历史终态回收也可能留下
 *   branchDeleted=true 的 reclaimed 条目。旧口径（state === 'reclaimed' ⇒ 复用）会走
 *   `git worktree add <目录> <分支>` —— 分支已经不存在 ⇒ 必败（与「分支已存在时
 *   `worktree add -b` 必败」同款事故：创建相位秒败，任务落 failed）。
 *   故复用判据多一条：分支没被删（branchDeleted !== true）才接回。
 */
function reclaimBranchIsReusable(owner: TaskWorkspaceRegistryEntry | null): boolean {
  if (!owner) return false;
  if (owner.state !== 'reclaimed') return false;
  return owner.branchDeleted !== true;
}

/**
 * 找出挂在某个分支上的 worktree 目录（`git worktree list --porcelain` 的解析）。
 *
 * why 只认**目录还在**的那条：陈旧登记（目录已被删）不算占用 —— 它可回收，不是活占用。
 */
async function findWorktreeForBranch(
  sourceCwd: string,
  branch: string,
  gitOptions: { readonly timeoutMs: number; readonly maxBuffer: number }
): Promise<string | null> {
  let text: string;
  try {
    text = await runGit(sourceCwd, ['worktree', 'list', '--porcelain'], gitOptions);
  } catch {
    return null;
  }
  const target = `refs/heads/${branch}`;
  let current: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('worktree ')) {
      current = line.slice('worktree '.length).trim();
      continue;
    }
    if (line.startsWith('branch ')) {
      const ref = line.slice('branch '.length).trim();
      if (ref === target && current) {
        return await pathExists(current) ? current : null;
      }
    }
  }
  return null;
}

export function createNodeTaskWorkspaceLifecycle(
  options: NodeTaskWorkspaceLifecycleOptions
): TaskWorkspaceLifecycle {
  const dataDir = options.dataDir;
  const registryPath = path.join(dataDir, 'task-workspaces', 'registry.json');
  const gitOptions = {
    timeoutMs: options.gitTimeoutMs ?? DEFAULT_GIT_TIMEOUT_MS,
    maxBuffer: options.maxBuffer ?? DEFAULT_MAX_BUFFER,
  };
  const reviewDelivery = options.reviewDelivery ?? createNodeTaskDeliveryReviewer({
    ...(options.maxBuffer !== undefined ? { maxBuffer: options.maxBuffer } : {}),
    // 运行时订阅槽基目录（订阅契约 §2 ①）：复核执行器与生命周期探同一个 `<dataDir>/.stratix/` 槽。
    dataDir: options.dataDir,
  });
  // 同一执行环内的 registry read-modify-write 串行；agent 执行本身仍跨角色并行。
  let mutations: Promise<void> = Promise.resolve();
  const mutate = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = mutations.then(operation, operation);
    mutations = result.then(() => undefined, () => undefined);
    return result;
  };

  const updateEntry = async (entry: TaskWorkspaceRegistryEntry): Promise<void> => {
    await updateTaskWorkspaceRegistryEntry(dataDir, entry);
  };

  const prepare = (input: TaskWorkspacePrepareInput): Promise<TaskWorkspaceLease> => mutate(async () => {
    const taskId = safeTaskId(input.taskId);
    const sourceRoot = (await runGit(input.sourceCwd, ['rev-parse', '--show-toplevel'], gitOptions)).trim();
    const branch = input.workspace.branch ?? `stratix/${taskId}`;
    const retainRequested = input.workspace.retain ?? true;
    // 显式保留 = 人明确说了「别删」（缺省不算）—— 终态回收只认这一条。
    const retainExplicit = input.workspace.retain === true;
    await runGit(sourceRoot, ['check-ref-format', '--branch', branch], gitOptions);
    const directory = path.join(dataDir, 'task-workspaces', taskId, 'worktree');
    const registry = await readRegistry(registryPath);
    const collision = registry.tasks.find((item) =>
      item.state === 'active' && (item.directory === directory || item.branch === branch)
    );
    if (collision) {
      throw new Error(`工作区/分支已被并行任务 ${collision.taskId} 占用：${branch}`);
    }
    const reuseReclaimedBranch = reclaimBranchIsReusable(pickBranchOwner(registry.tasks, branch));
    const baseRef = reuseReclaimedBranch ? branch : input.workspace.baseRef ?? 'HEAD';
    const baseCommit = (await runGit(
      sourceRoot,
      ['rev-parse', '--verify', '--end-of-options', `${baseRef}^{commit}`],
      gitOptions
    )).trim();

    // 附加可写仓派单基线（@since task_1797950282510_19）：交付时的差量判定要靠
    //   「派单时 vs 交付时」分归属（存量脏文件不算本单的）。采集失败 ⇒ 该仓记判不了
    //   （no-throw，不翻 prepare 失败 —— 附加仓审计是旁路留痕，不挡认领）。
    const extraRwPaths = input.workspace.extraRwPaths ?? [];
    const extraRwBaselines = extraRwPaths.length > 0
      ? await captureExtraRwBaselines(extraRwPaths, gitOptions)
      : undefined;

    let created = false;
    try {
      await fs.mkdir(path.dirname(directory), { recursive: true });
      if (reuseReclaimedBranch) {
        await runGit(sourceRoot, ['worktree', 'prune'], gitOptions);
        await runGit(sourceRoot, ['worktree', 'add', directory, branch], gitOptions);
      } else {
        await runGit(sourceRoot, ['worktree', 'add', '-b', branch, directory, baseCommit], gitOptions);
      }
      created = true;
      // git 目录形态 + 沙箱只读告警（@since task_1798577558521_1）：纯函数 no-throw（判定翻译
      //   见 {@link gitDirSandboxNoticeOf}）——与 A 腿 staleness 同款纪律：这是旁路告知，
      //   绝不把已成功的 prepare 翻成失败。正常产物是 linked ⇒ 不告警；自含形态 ⇒ 告警随
      //   登记处落盘，由网关传输层按通道拼进 worker prompt。
      const gitDirForm = probeWorktreeGitDirForm(directory);
      options.logger?.(`[task-workspace] git 目录形态（${taskId}）：${gitDirForm}`);
      const gitDirSandboxNotice = gitDirSandboxNoticeOf(directory);
      let nodeModulesDependency: TaskWorkspaceNodeModulesDependency | undefined;
      let nodeModulesDependencyNotice: string | undefined;
      await prepareWorktreeIgnoredFiles(
        sourceRoot,
        directory,
        (line) => options.logger?.(line),
        (dependency, notice) => {
          nodeModulesDependency = dependency;
          nodeModulesDependencyNotice = notice;
        },
      );
      // A 腿（@since task_1797792191637_7）：软链形态时核对引擎 dist 相对本工区源码是否滞后。
      // why 只告警：判定异常一律兜住（no-throw 纪律），不得把已成功的 prepare 翻成失败；
      //   源码本身缺席（老夹具/无引擎仓库）⇒ 无从对比 ⇒ 不发告警。
      // why 等落定（@since task_1797822442958_5）：dist 可能是**别的进程**正在重建
      //   （例：共享检出里的 typecheck / build 与本单并发）⇒ 半成品指纹不等于「滞后」
      //   ⇒ 先等构建落定再下结论，别在并发窗口里报假警。
      let nodeModulesStalenessNotice: string | undefined;
      try {
        if (nodeModulesDependency === 'symlink') {
          const workspacePackageDir = resolveTaskEnginePackageDirUnder(directory);
          const mainPackageDir = resolveTaskEnginePackageDirUnder(sourceRoot);
          const targetsSharedCheckout = await sameRealpath(
            path.join(directory, 'node_modules'),
            path.join(sourceRoot, 'node_modules'),
          );
          if (workspacePackageDir !== null && mainPackageDir !== null && targetsSharedCheckout) {
            // 核对对象：软链目标（主检出）的 dist 清单 vs 本工区 src —— 运行时真正吃到的那份。
            const staleness = await settleTaskEngineDistStaleness(
              () => compareTaskEngineDistToWorkspaceSource(mainPackageDir, workspacePackageDir),
            );
            if (staleness.status === 'stale') {
              nodeModulesStalenessNotice = WORKTREE_TASK_ENGINE_STALENESS_NOTICE;
            } else if (
              staleness.status === 'dist-manifest-unreadable' ||
              staleness.status === 'dist-rebuild-in-progress'
            ) {
              nodeModulesStalenessNotice = WORKTREE_TASK_ENGINE_STALENESS_UNVERIFIED_NOTICE;
            }
            if (nodeModulesStalenessNotice !== undefined) {
              options.logger?.(`[task-workspace] task-engine dist 核对（${staleness.status}）：${staleness.detail}`);
            }
          }
        }
      } catch (stalenessError) {
        options.logger?.(`[task-workspace] task-engine dist 核对异常（忽略）：${describe(stalenessError)}`);
      }
      const executionRoot = path.join(dataDir, 'task-workspaces', taskId, 'execution');
      // —— world 路径自持（worker 会话版，@since task_1798158934073_6；订阅形态 @since task_1798448643902_1）——
      //   与门禁**同一把尺、同一解析源**（./world-path.ts：读 world 发布的 manifest，不读宿主 env、
      //   不探邻居目录；判据 = src/hud 在不在）。查槽 = 运行时槽 <dataDir>/.stratix/world-manifest.json
      //   → 开发期槽 <worktree|检出根>/.stratix/…（worktree 是检出根的**兄弟**，两组基目录都要探），
      //   与门禁 pipeline 的 [dataDir, directory, sourceRoot] 同款。
      //   无 manifest ⇒ 键缺席 ⇒ executionEnvironment 与今天逐字一致（零回退）；
      //   prepare 不因解析失败翻脸（解析器自身 no-throw，没有就是 null）。
      const executionDataDir = path.join(executionRoot, 'data');
      const executionLogDir = path.join(executionRoot, 'logs');
      const worldPath = resolveWorldPath({
        dataDir,
        repoRoots: [directory, sourceRoot],
      });
      const executionEnvironment: TaskExecutionEnvironment = {
        dataDir: executionDataDir,
        logDir: executionLogDir,
        ...(worldPath !== null ? { worldPath } : {}),
      };
      await Promise.all([
        fs.mkdir(executionDataDir, { recursive: true }),
        fs.mkdir(executionLogDir, { recursive: true }),
      ]);
      const entry: TaskWorkspaceRegistryEntry = {
        taskId, sourceRoot, directory, branch, baseRef, baseCommit, retainRequested,
        retainExplicit,
        state: 'active', createdAt: new Date().toISOString(),
        ...(extraRwBaselines !== undefined && extraRwBaselines.length > 0 ? { extraRwBaselines } : {}),
        ...(nodeModulesDependency ? { nodeModulesDependency } : {}),
        ...(nodeModulesDependencyNotice ? { nodeModulesDependencyNotice } : {}),
        ...(nodeModulesStalenessNotice ? { nodeModulesStalenessNotice } : {}),
        ...(gitDirSandboxNotice ? { gitDirSandboxNotice } : {}),
        ...(input.workspace.delivery ? { delivery: input.workspace.delivery } : {}),
        ...(input.referenceFiles !== undefined ? { referenceFiles: [...input.referenceFiles] } : {}),
      };
      await updateEntry(entry);

      // SAC W2 交付二：认领建 worktree ⇒ 落账 active（登记处里该任务上一轮是 archived 时
      // 由落账侧判成返修重开 ⇒ restored）。记账是旁路：钩子自身不抛（no-throw 纪律），
      // 这里再兜一层 catch —— 账本任何异常都不得把已经成功的认领翻成失败。
      try {
        await ledgerWorkspaceClaimed(
          dataDir,
          { taskId, path: directory, branch, baseCommit },
          (line) => options.logger?.(line),
        );
      } catch (ledgerError) {
        options.logger?.(`[task-workspace] 工作区落账异常（${taskId}）：${describe(ledgerError)}`);
      }

      return buildLease(entry, executionEnvironment);
    } catch (error) {
      if (created) {
        await runGit(sourceRoot, ['worktree', 'remove', '--force', directory], gitOptions).catch(
          (cleanupError: unknown) => options.logger?.(
            `[task-workspace] 创建失败后清理失败（${taskId}）：${describe(cleanupError)}`
          )
        );
      }
      throw error;
    }
  });

  /**
   * 由登记条目造一条租约（首发与恢复**共用**这一份 ⇒ 幂等语义一致）。
   *
   * why 抽出来：恢复接缝要找回"同一个 active 租约"——若另写一份租约逻辑，
   *   reviewDelivery / settle 的幂等承诺就会分叉（终态可能提交两次）。
   *   同一份实现 ⇒ 恢复出来的租约与首轮那条**行为一致**。
   */
  const buildLease = (
    entry: TaskWorkspaceRegistryEntry,
    executionEnvironment: TaskExecutionEnvironment
  ): TaskWorkspaceLease => {
    let current = entry;
    let review: Promise<TaskWorkspaceDeliveryReview | null> | null = null;
    let settlement: Promise<TaskWorkspaceSettlement> | null = null;
    let postMortemReview: Promise<TaskWorkspaceDeliveryReview | null> | null = null;
    /**
     * 把「已受理的增量授权」并进生效合同（缺陷一修面 · task_1798292085197_5）。
     *
     * why 落在租约这一层（而不是在 G2 门禁里各写一份）：
     *   交付复核（reviewDelivery）、验尸复核（postMortem）、收尾暂存范围（settle）
     *   三处吃的是**同一份生效合同** —— 补授权必须「既放行又入册」（同「合同派生写范围」
     *   那条既有纪律：派生出来的贯通面文件不进 WIP 提交，就压根不在交付里）。
     *   只并一份 ⇒ 三处口径天然一致，不会出现「门禁放行但收尾不收」的裂缝。
     *
     * why 读审计账而不只读登记处那份合同快照：
     *   登记处那份是**派单合同**的投影，可能没跟上运行中的补授权（实证
     *   task_1798285067365_129：审计账里有补授权、结算快照里没有 ⇒ 好交付被判死）。
     *   审计账是**受理事实**的单一出处（append-only；坏行跳过，不放宽门禁）。
     *
     * 门禁严格度：只往 allowedPaths 追加已受理的增量；forbiddenPaths 与合同其余键
     *   逐字不动 ⇒ forbidden 仍优先、表外文件仍必须拒收。
     */
    const applyAcceptedAuthorizations = async (): Promise<void> => {
      if (!current.delivery) return;
      const ledger = await readAcceptedPathAuthorizations({
        dataDir,
        taskId: current.taskId,
        ...(options.logger ? { logger: options.logger } : {}),
      });
      if (ledger.addedPaths.length === 0) return;
      current = { ...current, delivery: mergeAcceptedAllowedPaths(current.delivery, ledger.addedPaths) };
    };
    const refreshCurrent = async (): Promise<void> => {
      const registry = await readRegistry(registryPath);
      current = registry.tasks.find((item) => item.taskId === current.taskId) ?? current;
      await applyAcceptedAuthorizations();
    };
    const withReferenceFiles = async (
      result: TaskDeliveryReview,
    ): Promise<TaskWorkspaceDeliveryReview> => {
      if (current.referenceFiles === undefined) return result;
      const audit: TaskDeliveryAuditRecord = {
        ...result.audit,
        referenceFiles: [...current.referenceFiles],
      };
      await writeJsonAtomic(result.auditPath, audit);
      return { ...result, audit };
    };
    /**
     * 交付复核前的**豁免登记**（@since task_1797274250204_3）。
     *
     * why 在复核前做：门禁判「实目录未登记豁免」时，豁免必须**已经在登记处/合同里**，
     * 否则整单被拒（事故单 task_1797268131392_88 / task_1797271373430_111 就是这么冤死的）。
     * 现场取证（overlay 形态）与合同自带登记都在这一步落进登记处 ⇒ 复核与验尸读同一份口径。
     */
    const resolveDependency = async (): Promise<TaskWorkspaceNodeModulesDependency | undefined> => {
      const dependency = await resolveNodeModulesDependency(
        current.directory,
        current.nodeModulesDependency,
        current.delivery?.nodeModulesDependency === 'exempt_real',
        (line) => options.logger?.(line),
      );
      if (dependency !== current.nodeModulesDependency) {
        current = { ...current, nodeModulesDependency: dependency };
        await updateEntry(current);
      }
      return dependency;
    };
    const lease: TaskWorkspaceLease = {
      cwd: current.directory,
      branch: current.branch,
      baseCommit: current.baseCommit,
      ...(current.nodeModulesDependencyNotice
        ? { nodeModulesDependencyNotice: current.nodeModulesDependencyNotice }
        : {}),
      ...(current.nodeModulesStalenessNotice
        ? { nodeModulesStalenessNotice: current.nodeModulesStalenessNotice }
        : {}),
      executionEnvironment,
      reviewDelivery: (): Promise<TaskWorkspaceDeliveryReview | null> => {
        if (!current.delivery) return Promise.resolve(null);
        review ??= mutate(async () => {
          await refreshCurrent();
          const dependency = await resolveDependency();
          // 物化拥有面归一化（@since task_1797788719833_63）：交付复核的「改动清单」采集
          //   发生在**合同命令之后**（合同命令会跑 pretypecheck ⇒ 物化重跑 ⇒ 清单再脏一次），
          //   所以归一化只能落在复核之前，且必须靠**索引状态**（skip-worktree）而不是改文件
          //   内容 —— 改内容会被随后的物化重新弄脏，时序上不成立。
          await normalizeMaterializedOwnedFiles({
            directory: current.directory,
            gitTimeoutMs: options.gitTimeoutMs,
            maxBuffer: options.maxBuffer,
            ...(options.logger ? { logger: options.logger } : {}),
          });
          const reviewed = await reviewDelivery({
            taskId: current.taskId,
            cwd: current.directory,
            baseCommit: current.baseCommit,
            contract: current.delivery!,
            auditPath: path.join(dataDir, 'task-artifacts', current.taskId, 'delivery.json'),
            executionEnvironment,
            // 附加仓基线随租约进复核（@since task_1797950282510_19）：恢复路径共用
            //   buildLease ⇒ 同一份语义自动获得；差量判定在门禁（task-delivery-node）。
            ...(current.extraRwBaselines !== undefined
              ? { extraRwBaselines: current.extraRwBaselines }
              : {}),
            ...(dependency
              ? { nodeModulesDependency: dependency }
              : {}),
          });
          const result = await withReferenceFiles(reviewed);
          current = { ...current, deliveryAudit: result.audit };
          await updateEntry(current);
          return result;
        });
        return review;
      },
      settle: (settleInput: TaskWorkspaceSettleInput): Promise<TaskWorkspaceSettlement> => {
        settlement ??= mutate(async () => {
          await refreshCurrent();
          return settle(current, lease, settleInput);
        });
        return settlement;
      },
      /**
       * 验尸门禁（@since task_279）：对**已现场保存的提交**跑一遍与 G2 同一份门禁。
       *
       * why 与 G2 共用 `reviewDelivery`（不复制第二份执行器）：两条门禁只差 auditPath 与
       *   审计文件落点，命令怎么跑、写范围怎么审必须只有一份实现 —— 否则两边会漂移。
       * why 不写登记项的 deliveryAudit：那是 G2 的位置；验尸是旁路，不能冒充 G2。
       */
      postMortem: (): Promise<TaskWorkspaceDeliveryReview | null> => {
        if (!current.delivery) return Promise.resolve(null);
        postMortemReview ??= mutate(async () => {
          // 生效合同并入已受理的增量授权（缺陷一修面）：failed 单（write_scope_violation）
          //   也能补授权补正 ⇒ 验尸门禁必须按补正后的合同判，否则照样误杀好交付。
          await applyAcceptedAuthorizations();
          // 工作区已回收（retain=false）⇒ 没有现场保存提交可审。
          if (!(await pathExists(current.directory))) return null;
          const dependency = await resolveDependency();
          // 物化拥有面归一化（@since task_1797788719833_63）：验尸门禁与 G2 共用同一份
          //   执行器 ⇒ 采集口径必须一致（否则验尸又把物化改写当成越界）。
          await normalizeMaterializedOwnedFiles({
            directory: current.directory,
            gitTimeoutMs: options.gitTimeoutMs,
            maxBuffer: options.maxBuffer,
            ...(options.logger ? { logger: options.logger } : {}),
          });
          const reviewed = await reviewDelivery({
            taskId: current.taskId,
            cwd: current.directory,
            baseCommit: current.baseCommit,
            contract: current.delivery!,
            auditPath: path.join(dataDir, 'task-artifacts', current.taskId, 'post-mortem.json'),
            executionEnvironment,
            // 基线漂移复核只救「健康交付被误判失败」（@since task_1797688376238_38）：
            // 验尸门禁是**旁路**（不改任务终态），不判死活 ⇒ 不做复核，
            // 省一遍门禁的墙钟（复核要建临时 worktree 再跑一遍全套命令）。
            baseStaleRecheck: false,
            ...(current.extraRwBaselines !== undefined
              ? { extraRwBaselines: current.extraRwBaselines }
              : {}),
            ...(dependency
              ? { nodeModulesDependency: dependency }
              : {}),
          });
          return withReferenceFiles(reviewed);
        });
        return postMortemReview;
      },
    };
    return lease;
  };

  /**
   * 恢复接缝（@since task_249）：从登记处找回**同一个 active 租约**。
   *
   * 判定「同一个」的四项：taskId / 目录 / 分支 / 基点全等，且登记状态仍是 active、
   * worktree 目录还在。任一不符 ⇒ 返回 null（上层据此诚实失败，不自动续发）。
   *
   * why 不新建 worktree：登记处是唯一真相源（首轮建的目录、分支、基点都在那），
   *   恢复只是"把租约找回来"，不是"再建一份"。
   */
  const restore = async (ref: TaskWorkspaceLeaseRef): Promise<TaskWorkspaceLease | null> => {
    const registry = await readRegistry(registryPath);
    const entry = registry.tasks.find((item) => item.taskId === ref.taskId);
    if (!entry) return null;
    if (entry.state !== 'active') return null;
    if (entry.directory !== ref.directory) return null;
    if (entry.branch !== ref.branch) return null;
    if (entry.baseCommit !== ref.baseCommit) return null;
    if (!(await pathExists(entry.directory))) return null;
    return buildLease(entry, ref.executionEnvironment ?? {});
  };

  const settle = async (
    entry: TaskWorkspaceRegistryEntry,
    lease: TaskWorkspaceLease,
    input: TaskWorkspaceSettleInput
  ): Promise<TaskWorkspaceSettlement> => {
    const { directory, sourceRoot, baseCommit, taskId } = entry;
    let headCommit = baseCommit;
    let artifactDirectory: string | null = null;
    let retained = true;
    let errorText: string | undefined;
    let outOfScopeFiles: readonly string[] = [];
    let outOfScopeUntracked: readonly string[] = [];
    // 副产物豁免恢复留痕（@since task_1798322048567_1）：声明在 try 外 ——
    //   恢复失败要留痕登记，但不得把收尾翻成失败。
    let sideEffectRestored: readonly SideEffectExemptRestoreOutcome[] = [];
    let indexLockRetries = 0;
    let indexLockWaitMs = 0;
    try {
      // 脚手架临时目录**先归档再清空**（缺陷二修面 · task_1798292085197_5）：
      //   归档 —— scratch 里的**非 git 交付物**（world-side.patch / WORLD-HANDOFF.md /
      //   world-mirror/）既不进 git、也不进 WIP 快照 ⇒ 直接删就是**丢证据**
      //   （下游拿不到补丁与交接件 ⇒ 被迫 R3 重做）。全量副本落
      //   `<dataDir>/task-artifacts/<taskId>/scratch-archive/`（与交付审计、补授权账同目录）。
      //   归档失败 ⇒ 抛错走既有收尾失败路径（工作区转保留、失败原因如实留痕），
      //   且 scratch **不删**（证据还在盘上）—— 绝不吞掉原始错误静默继续。
      // 清空 —— 该目录「允许产生、不入交付」，收尾必须在写范围审计与 WIP 快照**之前**删掉它：
      //   留到后面会被 rescueTaskArtifacts 的 includeClean 现场保存误收，
      //   甚至被 `add -A` 腿扫进 WIP 提交污染交付树。
      //   删除失败如实抛出，走既有收尾失败路径（工作区转保留），不静默吞错。
      //   force: true 自带 ENOENT 容忍（目录根本没产生 = 已是期望终态）；
      //   sourceRoot 永不动 —— 该目录约定只落 worktree 仓根。
      await archiveTaskScratchDirectory({
        dataDir,
        taskId,
        workspaceDirectory: directory,
        ...(options.logger ? { logger: options.logger } : {}),
      });
      await fs.rm(path.join(directory, STRATIX_SCRATCH_DIR), { recursive: true, force: true });
      // 物化拥有面归一化（@since task_1797788719833_63）：收尾快照的「改动清单」在下面采集，
      //   采集前先把物化纯改写对 git 隐形、把有意改动恢复可见 ⇒
      //   物化改写不进 WIP 提交、不进 outOfScopeFiles；有意改动照旧留痕（需授权才可交付）。
      await normalizeMaterializedOwnedFiles({
        directory,
        gitTimeoutMs: options.gitTimeoutMs,
        maxBuffer: options.maxBuffer,
        ...(options.logger ? { logger: options.logger } : {}),
      });
      // 已知副产物豁免恢复（@since task_1798322048567_1）：合同登记 sideEffectExemptPaths
      // ⇒ 在写范围审计 / 暂存范围求解 / WIP 快照**之前**把命中条目恢复登记基点形态
      // （checkout 优先，锁/只读盘场景内容级兜底），使其不进交付 diff、不进快照。
      // 未登记 ⇒ 恢复动作压根不发生，全链路行为逐字不变（零回归腿）。
      // 放归一化之后：物化面归一化只动索引 skip-worktree 位，与内容恢复互不干扰；
      // 放审计之前：审计与暂存采集都建立在恢复后的干净树上。
      const sideEffectExemptPaths = entry.delivery?.sideEffectExemptPaths;
      if (sideEffectExemptPaths !== undefined && sideEffectExemptPaths.length > 0) {
        try {
          sideEffectRestored = await restoreSideEffectExemptTargets({
            directory,
            baseCommit,
            exemptPaths: sideEffectExemptPaths,
            gitTimeoutMs: options.gitTimeoutMs,
            maxBuffer: options.maxBuffer,
            ...(options.logger ? { logger: options.logger } : {}),
          });
        } catch (error) {
          // no-throw：采集 porcelain 失败 ⇒ 本轮恢复不了，如实留痕、照旧收尾
          // （副产物照旧进审计判定——豁免是降噪不是门禁）。
          options.logger?.(`[task-workspace] 副产物豁免恢复失败，维持现状（${taskId}）：${describe(error)}`);
        }
      }
      // 只有托管目录允许自动 WIP commit；sourceRoot 永远不执行 add/commit。
      const allowedPaths = entry.delivery?.allowedPaths ?? input.allowedPaths;
      // 生效写范围 = 人工白名单 ∪ 合同派生路径（import 贯通面派生，见下方求解）。
      let effectiveAllowedPaths = allowedPaths;
      if (allowedPaths) {
        const [tracked, untracked, nodeModulesSymlink] = await Promise.all([
          runGit(directory, ['diff', '--name-only', '--no-renames', '-z', baseCommit, '--'], gitOptions),
          runGit(directory, ['ls-files', '--others', '--exclude-standard', '-z'], gitOptions),
          isSymbolicLink(path.join(directory, 'node_modules')),
        ]);
        const changes = [...nullSeparatedPaths(tracked), ...nullSeparatedPaths(untracked)]
          .filter((file) => file !== 'node_modules' || !nodeModulesSymlink);
        // 写域外**未跟踪**文件单列（快照交付 R2 修面 · task_1797829760952_20）：
        // 本链路既有口径本来就是「范围外单列、不判死」（outOfScopeFiles 语义：未进自动
        // WIP 的范围外交接保留），但 untracked 腿混在 changes 里 ⇒ 一批文件的归属由
        // allowedPaths 前缀决定「进 WIP / 单列」。修面后两腿分审：tracked（含 staged）
        // 腿判定照旧；untracked 合同外单列 outOfScopeUntracked（既有保留语义不变，
        // 只是不再混进同一清单）。与 G2/验尸执行器同一判据：`ls-files --others` 腿。
        const untrackedPaths = nullSeparatedPaths(untracked)
          .filter((file) => file !== 'node_modules' || !nodeModulesSymlink);
        const trackedPaths = changes.filter((file) => !untrackedPaths.includes(file));
        // ── 合同派生写范围（import 贯通面派生 · task_1798164140171_10）──────────────
        // 收尾暂存范围与「写域外交接」单列都吃**生效写范围**：worker 改了 A（合同内），
        // A import 的 B（合同外）往往也必须跟着改 —— 那张表只能由「改动集 × import 图」
        // 现算（合同 allowedPaths 是人肉枚举的，穷举不了「改了谁就必须改谁」）。
        // 与 G2 交付审计同一份判定面（`./task-derived-scope.ts`）：派生面判不出来 ⇒
        // 按无派生继续（判不出 ≠ 判没了，门禁照旧判）。
        try {
          const derivedScope = await resolveDerivedScope({
            cwd: directory,
            changedPaths: changes,
            allowedPaths,
            forbiddenPaths: entry.delivery?.forbiddenPaths ?? [],
            baseCommit,
          });
          if (derivedScope.entries.length > 0) {
            effectiveAllowedPaths = derivedScope.effectiveAllowedPaths;
            options.logger?.(
              `[task-workspace] 合同派生写范围：${taskId} 派生 ${derivedScope.entries.length} 条` +
              `（${derivedScope.entries.map((entry) => entry.path).join('、')}）`,
            );
          }
        } catch (error) {
          options.logger?.(
            `[task-workspace] 合同派生写范围求解失败，按无派生继续（${taskId}）：${describe(error)}`,
          );
        }
        outOfScopeFiles = auditTaskWriteScope(
          trackedPaths,
          { allowedPaths: effectiveAllowedPaths ?? allowedPaths, forbiddenPaths: [] },
        ).violations;
        outOfScopeUntracked = auditTaskWriteScope(
          untrackedPaths,
          { allowedPaths: effectiveAllowedPaths ?? allowedPaths, forbiddenPaths: [] },
        ).violations;
      }
      // 路径规格里派生出来的目录可能在盘上与索引都不存在（如 reports/__tests__）——
      // git add -- <pathspec> 对「未匹配任何文件」的规格直接 fatal，把整个收尾炸成
      // 交付证据不完整（事故 task_1797125670821_4：305ef4c3 上首个真实收尾即中招）。
      // 先按「盘上存在或索引有登记」剪掉空规格；全部剪空则不 stage（范围外交接仍单列）。
      // 暂存一律走显式文件清单，不再 -f 硬塞（事故 8abed0d6/ff410f32/44ca17b9：
      // src/node_modules 软链被 -f 扫进 WIP，父会话合并时被迫手工剥离 618e05f7）：
      // 已跟踪改动取 `diff base -- scope`（被 ignore 规则覆盖但已跟踪的文件仍在此列，
      // add -u 对显式清单照常入册、不踩 ignore 咨询）；新文件取
      // `ls-files --others --exclude-standard -- scope`（天然排除被忽略路径）后
      // `add --` 显式入册。两份清单都拼不出被忽略路径，它们从此进不了 WIP 提交。
      let scope: string[] | null = null;
      if (allowedPaths) {
        // 暂存范围吃**生效写范围**（人工白名单 ∪ 派生路径）：派生出来的 import 贯通面
        // 文件必须进 WIP 提交，否则它压根不在交付里（父会话收割时看不到 worker 的改动）。
        const candidate = auditTaskWriteScope(
          [],
          { allowedPaths: effectiveAllowedPaths ?? allowedPaths, forbiddenPaths: [] },
        ).allowedPaths;
        scope = [];
        for (const p of candidate) {
          if (await pathExists(path.join(directory, p))) {
            scope.push(p);
            continue;
          }
          const indexed = await runGit(directory, ['ls-files', '--', p], gitOptions);
          if (indexed.trim() !== '') scope.push(p);
        }
      }
      for (let attempt = 1; attempt <= WIP_INDEX_LOCK_MAX_ATTEMPTS; attempt += 1) {
        try {
          if (allowedPaths) {
            await runGit(directory, ['reset', '--'], gitOptions);
            if (scope && scope.length > 0) {
              const [trackedChanges, untrackedOthers, indexedPaths] = await Promise.all([
                runGit(directory, [
                  'diff', '--name-only', '--no-renames', '-z', baseCommit, '--', ...scope,
                ], gitOptions),
                runGit(directory, [
                  'ls-files', '--others', '--exclude-standard', '-z', '--', ...scope,
                ], gitOptions),
                runGit(directory, ['ls-files', '-z', '--', ...scope], gitOptions),
              ]);
              const trackedUpdates = nullSeparatedPaths(trackedChanges);
              const newFiles = nullSeparatedPaths(untrackedOthers);
              // 逐路径过滤（事故 task_1797352807368_57，2026-12-16 01:05）：
              // 上面的 diff 是**对 base 求差**，因此已提交的删除路径（改动已进提交 ⇒ 工作树与索引
              // 都无此路径）也落在 trackedUpdates 里；而 `git add -u -- <该路径>` 对「git 不认的
              // 路径规格」直接 fatal（致命错误：路径规格 '…' 未匹配任何文件）⇒ 收尾 catch ⇒
              // 工作区转保留 ⇒ 任务判 failed(delivery_evidence_incomplete) ⇒ 编组任务连带 cancelled
              // —— 活干完被基础设施判死。过滤口径（与上面的 scope 剪枝同尺：盘上存在或索引登记
              // 才算数）：
              //   · 索引仍登记 ⇒ 保留：未提交的修改照常入册；**未提交的删除**也只有 add -u 能把它
              //     stage 进 WIP（工作树已无此路径，只有索引还认它）。
              //   · 索引不登记 ⇒ 剪掉：已提交的删除。盘上还在的那类是「已提交删除后又在盘上重建」
              //     的未跟踪内容，add -u 对索引不认的路径同样 fatal，它归 newFiles 的 `add --`
              //     腿入册（ls-files --others 天然收录它），成果与「照常入册」一致。
              const indexed = new Set(nullSeparatedPaths(indexedPaths));
              const stageableUpdates = trackedUpdates.filter((p) => indexed.has(p));
              if (stageableUpdates.length > 0) {
                await runGit(directory, ['add', '-u', '--', ...stageableUpdates], gitOptions);
              }
              if (newFiles.length > 0) {
                await runGit(directory, ['add', '--', ...newFiles], gitOptions);
              }
            }
          } else {
            await runGit(directory, ['add', '-A'], gitOptions);
          }
          const staged = await new Promise<boolean>((resolve, reject) => {
            execFile('git', ['diff', '--cached', '--quiet'], {
              cwd: directory, timeout: gitOptions.timeoutMs, windowsHide: true,
            }, (error) => {
              if (!error) resolve(false);
              else if ((error as NodeJS.ErrnoException & { code?: number }).code === 1) resolve(true);
              else reject(error);
            });
          });
          if (staged) {
            await runGit(directory, [
              '-c', 'user.name=Stratix', '-c', 'user.email=stratix@localhost',
              'commit', '-m', wipCommitSubject(taskId),
            ], gitOptions);
          }
          break;
        } catch (error) {
          if (!isIndexLockOccupied(error) || attempt === WIP_INDEX_LOCK_MAX_ATTEMPTS) throw error;
          const delayMs = attempt * WIP_INDEX_LOCK_RETRY_BASE_MS;
          indexLockRetries += 1;
          indexLockWaitMs += delayMs;
          options.logger?.(
            `[task-workspace] 收尾快照遇到 index.lock（${taskId}），${delayMs}ms 后第 ${indexLockRetries} 次重试`
          );
          await wait(delayMs);
        }
      }
      headCommit = (await runGit(directory, ['rev-parse', 'HEAD'], gitOptions)).trim();
      const rescued = await options.rescueTaskArtifacts({
        taskId, cwd: directory, sessionLog: input.sessionLog,
        baseCommit, includeClean: true,
      });
      if (!rescued) throw new Error('commit/diff/log 保存失败；为避免丢失现场，工作区转为保留');
      artifactDirectory = rescued.directory;

      if (!entry.retainRequested) {
        await runGit(sourceRoot, ['worktree', 'remove', '--force', directory], gitOptions);
        retained = false;
      }
    } catch (error) {
      errorText = describe(error);
      retained = true;
      options.logger?.(`[task-workspace] 收尾失败（${taskId}）：${errorText}`);
    }

    const finalEntry: TaskWorkspaceRegistryEntry = {
      ...entry,
      state: retained ? 'retained' : 'recycled',
      endedAt: new Date().toISOString(),
      outcome: errorText && entry.deliveryAudit ? 'failed' : input.outcome,
      headCommit,
      artifactDirectory,
      ...(outOfScopeFiles.length > 0 ? { outOfScopeFiles } : {}),
      ...(outOfScopeUntracked.length > 0 ? { outOfScopeUntracked } : {}),
      // 副产物豁免恢复留痕（@since task_1798322048567_1）：确有恢复才写键（形状不变纪律）。
      ...(sideEffectRestored.length > 0
        ? { sideEffectRestored: sideEffectRestored.map((item) => ({ path: item.path, method: item.method })) }
        : {}),
      ...(indexLockRetries > 0 ? { wipSnapshot: { indexLockRetries, indexLockWaitMs } } : {}),
      ...(errorText ? { error: errorText } : {}),
    };
    // 登记失败不能伪装成回收成功；目录若已删，git 分支上的 commit 仍在。
    await updateEntry(finalEntry);
    // SAC W2 交付二：删盘成功（recycled）⇒ 事后记账 destroyed。这是既有删盘路径的记账，
    // 不是新的删盘决策；同样兜一层 catch —— 记账异常不得把回收收尾翻成失败。
    if (!retained) {
      try {
        await ledgerWorkspaceDestroyed(dataDir, taskId, (line) => options.logger?.(line));
      } catch (ledgerError) {
        options.logger?.(`[task-workspace] 工作区销毁落账异常（${taskId}）：${describe(ledgerError)}`);
      }
    }
    return {
      directory: lease.cwd, branch: lease.branch, headCommit, retained, artifactDirectory,
      ...(outOfScopeFiles.length > 0 ? { outOfScopeFiles } : {}),
      ...(outOfScopeUntracked.length > 0 ? { outOfScopeUntracked } : {}),
      ...(indexLockRetries > 0 ? { wipSnapshot: { indexLockRetries, indexLockWaitMs } } : {}),
      ...(errorText ? { error: errorText } : {}),
    };
  };

  return { prepare, restore };
}
