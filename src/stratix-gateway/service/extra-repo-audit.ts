/**
 * 文件职责：**附加可写仓（`workspace.extra_rw_paths`）的改动扫描与审计**（@since task_1797886639168_12 · m4）。
 *
 * 背景（2026-12-22 发版探针 task_1797884483745_5 实证）：附加仓在 worker 沙箱里**真可写**
 *   （bwrap --bind rw），但交付面完全看不见它 —— 探针在 world 仓 touch/ls/rm 全程，
 *   交付信封（`delivery.json`）仍是 `changes: []`、`workspace.diff` 空。
 *   ⇒ 素材类任务合法改世界仓 ⇒ **交付失明**（素材丢了没人知道）；乱改 ⇒ **越界失察**。
 *
 * 本模块是那半边的 **service 面（唯一跑 git 的地方）**：
 *   ① **派单时采基线**：每个附加仓的 HEAD + 当时已脏的路径（存 sidecar，不进证据目录 ——
 *      证据目录非空会让回收器误判「证据已落盘」，基线不是交付证据）；
 *   ② **交付时扫现场**：HEAD + 脏路径 + 基线..当前之间提交动过的路径；
 *   ③ **算差量 + 判定**：判定语义在 core（`src/core/dispatch/extra-repo-audit.ts`），
 *      本模块只负责取数与落盘（不重写一份判定口径 —— 两处各判一次必然漂）。
 *   ④ **落审计留痕**：`task-artifacts/<taskId>/extra-rw-audit.json`（含零改动的如实记零）。
 *
 * 分层纪律：
 *   - 判定语义在 core（纯函数、零 IO）；本模块只做 IO + 落盘；
 *   - **只读**：全部 git 调用都是问询（rev-parse / status / diff），零写入零引用变更；
 *   - **fail-open**：判不出一律**不判越界**并留原因（判不了 ≠ 判没了，也不因探针坏打死交付链）。
 *
 * 禁止事项：
 *   1. 把附加仓的**存量**脏文件算成本单的改动（那是误伤：world 仓本来就挂着老脏文件）；
 *   2. 用本模块**放宽**任务工作区的写范围判定（G2 仍按 `delivery.allowedPaths` 判，词表不动）；
 *   3. 在本模块里另写一份判定语义（判定只有 core 那一份）。
 */

import { spawnSync } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';

import {
  auditExtraRepos,
  describeExtraRepoAudit,
  isIgnoredPorcelainEntry,
  parseGitPorcelainEntries,
  type ExtraRepoBaseline,
  type ExtraRepoFact,
  type ExtraRepoScopeDeclaration,
} from '../../core/dispatch/extra-repo-audit';
// 明细封顶的那把尺在判据层（core）—— 本层不另立一份（单一事实源）。
export { EXTRA_REPO_AUDIT_PATH_CAP } from '../../core/dispatch/extra-repo-audit';
import type {
  ExtraRepoAuditOutcome,
  ExtraRepoAuditProbe,
  ExtraRepoBaselineCapture,
} from '../mcp/types';

/** 单次 git 调用的超时 —— 与工作区生命周期探针同值（10s）。 */
export const EXTRA_REPO_GIT_TIMEOUT_MS = 10_000;

/** git 探针的一次运行结果（status null = 没跑成 = 判不了）。 */
export interface ExtraRepoGitResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** 可注入的 git 运行口（测试注入替身，不碰真仓）。 */
export type ExtraRepoGitRunner = (
  args: readonly string[],
  cwd: string,
) => ExtraRepoGitResult;

/** 附加仓基线 sidecar 的目录名（**不是**证据目录：基线不是交付证据）。 */
export const EXTRA_REPO_BASELINE_DIR = 'task-extra-rw';

/** 附加仓审计留痕的文件名（落在证据目录 `task-artifacts/<taskId>/` 里）。 */
export const EXTRA_REPO_AUDIT_FILE = 'extra-rw-audit.json';

/** 单次审计里附加仓的条数上限（防止声明写疯时把审计撑成无界对象）。 */
export const EXTRA_REPO_AUDIT_REPO_CAP = 32;

/**
 * 单次审计的**总时间预算**（毫秒）。
 *
 * why 需要总预算：单次 git 调用有 10s 超时，但附加仓可以点名到 32 个 ——
 *   最坏情况 32 × 3 次调用 × 10s = **十几分钟**，而审计跑在**交付口**
 *   （`stratix_task_complete`）上，把交付调用拖住十几分钟是不可接受的。
 *   ⇒ 预算用尽后，**剩下的仓直接记「判不了」**（不猜、不跳过不记），
 *   审计照常出结论（`status='unknown'`），交付照常完成。
 */
export const EXTRA_REPO_AUDIT_TOTAL_BUDGET_MS = 20_000;

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function runGitSync(
  cwd: string,
  args: readonly string[],
  options: { readonly timeoutMs: number; readonly maxBuffer: number },
): ExtraRepoGitResult {
  try {
    const result = spawnSync('git', [...args], {
      cwd,
      timeout: options.timeoutMs,
      maxBuffer: options.maxBuffer,
      windowsHide: true,
      encoding: 'utf8',
    });
    // 超时被杀时 status 为 null 且 error 非空 ⇒ 统一落成「没跑成」（判不了）。
    if (result.error && result.status === null) {
      return { status: null, stdout: '', stderr: result.error.message };
    }
    return {
      status: result.status,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
    };
  } catch (error) {
    return { status: null, stdout: '', stderr: describe(error) };
  }
}

/** 基线 sidecar 的落点。 */
export function extraRepoBaselinePath(dataDir: string, taskId: string): string {
  return path.join(dataDir, EXTRA_REPO_BASELINE_DIR, `${taskId}.json`);
}

/** 审计留痕的落点（证据目录里）。 */
export function extraRepoAuditPath(dataDir: string, taskId: string): string {
  return path.join(dataDir, 'task-artifacts', taskId, EXTRA_REPO_AUDIT_FILE);
}

/** 基线 sidecar 的落盘形状（版本化；字段只增不改）。 */
export interface ExtraRepoBaselineSidecar {
  readonly version: 1;
  readonly taskId: string;
  readonly capturedAt: string;
  /** 各附加仓的基线（顺序 = 合同点名的顺序）。 */
  readonly repos: readonly ExtraRepoBaseline[];
  /** 各附加仓的写域声明（没有 ⇒ 整仓合法）。 */
  readonly declarations: readonly ExtraRepoScopeDeclaration[];
}

async function atomicWriteJson(filePath: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await fs.rename(temporary, filePath);
}

/** 读基线 sidecar（读不到 ⇒ undefined：判不了，不是「没有改动」）。 */
export async function readExtraRepoBaselineSidecar(
  dataDir: string,
  taskId: string,
): Promise<ExtraRepoBaselineSidecar | undefined> {
  try {
    const parsed = JSON.parse(await fs.readFile(extraRepoBaselinePath(dataDir, taskId), 'utf8')) as
      Partial<ExtraRepoBaselineSidecar>;
    if (parsed.version !== 1 || !Array.isArray(parsed.repos)) return undefined;
    return parsed as ExtraRepoBaselineSidecar;
  } catch {
    return undefined;
  }
}

/**
 * 读某个仓的脏路径清单（`git status --porcelain -z`）：已跟踪的改动 + 未跟踪的文件。
 * 已忽略（`!!`）不算（git 自己都不管它）。
 */
function readDirtyPaths(result: ExtraRepoGitResult): readonly string[] {
  return parseGitPorcelainEntries(result.stdout)
    .filter((entry) => !isIgnoredPorcelainEntry(entry))
    .map((entry) => entry.path);
}

/**
 * 采一个附加仓的**基线**（派单时）：HEAD + 当时已脏的路径。
 *
 * 判不了（不在 / 不是 git 仓 / 命令失败）⇒ headCommit=null、dirtyPaths=[]，
 *   **不当成「干净」**：后续差量会据此判「提交面判不了」（known=false ⇒ 不判越界）。
 */
export function captureExtraRepoBaseline(
  repo: string,
  runGit: ExtraRepoGitRunner,
): ExtraRepoBaseline {
  const head = runGit(['rev-parse', 'HEAD'], repo);
  const headCommit = head.status === 0 ? head.stdout.trim() : null;
  const status = runGit(['status', '--porcelain', '-z'], repo);
  return {
    repo,
    headCommit: headCommit !== null && headCommit.length > 0 ? headCommit : null,
    dirtyPaths: status.status === 0 ? [...new Set(readDirtyPaths(status))].sort() : [],
  };
}

/**
 * 扫一个附加仓的**交付时现场**：HEAD + 脏路径 + 基线..当前之间提交动过的路径。
 *
 * @param baselineHead 基线 HEAD（null ⇒ 提交面判不了，committedPaths 为空）
 */
export function scanExtraRepo(
  repo: string,
  baselineHead: string | null,
  runGit: ExtraRepoGitRunner,
): ExtraRepoFact {
  const head = runGit(['rev-parse', 'HEAD'], repo);
  if (head.status !== 0) {
    return {
      repo,
      state: 'unavailable',
      headCommit: null,
      dirtyPaths: [],
      committedPaths: [],
      detail: `读不出 HEAD（git 退出码 ${head.status ?? 'null'}）：${head.stderr.trim() || '无 stderr'}`,
    };
  }
  const headCommit = head.stdout.trim();
  if (headCommit.length === 0) {
    return {
      repo,
      state: 'unavailable',
      headCommit: null,
      dirtyPaths: [],
      committedPaths: [],
      detail: 'HEAD 是空串',
    };
  }
  const status = runGit(['status', '--porcelain', '-z'], repo);
  if (status.status !== 0) {
    return {
      repo,
      state: 'unavailable',
      headCommit,
      dirtyPaths: [],
      committedPaths: [],
      detail: `读不出状态（git 退出码 ${status.status ?? 'null'}）：${status.stderr.trim() || '无 stderr'}`,
    };
  }
  let committedPaths: readonly string[] = [];
  let committedFaceDetail: string | undefined;
  if (baselineHead !== null && baselineHead !== headCommit) {
    const diff = runGit(['diff', '--name-only', '--no-renames', '-z', `${baselineHead}..${headCommit}`], repo);
    if (diff.status === 0) {
      committedPaths = diff.stdout.split('\0').filter((item) => item.length > 0);
    } else {
      // diff 失败（基线提交不可达 / 仓库被重写 / git 抽风）⇒ **提交面判不了**。
      //   why 不留空当「没改」：那是把「看不见」说成「没有」——正是本单要治的病。
      //   ⇒ headCommit 置 null（判定侧据此 known=false ⇒ 不拿提交面判越界），
      //     脏污面那条腿照旧可归属、照判。
      committedFaceDetail = `提交面判不了（git diff 退出码 ${diff.status ?? 'null'}）：${diff.stderr.trim() || '无 stderr'}`;
    }
  }
  return {
    repo,
    state: 'scanned',
    headCommit: committedFaceDetail ? null : headCommit,
    dirtyPaths: [...new Set(readDirtyPaths(status))].sort(),
    committedPaths: [...new Set(committedPaths)].sort(),
    ...(committedFaceDetail ? { detail: committedFaceDetail } : {}),
  };
}

/** 派单时采基线的生产口（组合根用）。 */
export interface ExtraRepoBaselineCaptureOptions {
  /** 数据目录（sidecar 落 `task-extra-rw/<taskId>.json`，**不是**证据目录）。 */
  readonly dataDir: () => string;
  /** 测试注入的 git 运行替身（不给 = 真 spawnSync）。 */
  readonly gitRunner?: ExtraRepoGitRunner;
  /** 时钟（测试可注入）。 */
  readonly now?: () => Date;
  /** 日志口。 */
  readonly logger?: (line: string) => void;
}

/**
 * 造「派单时采基线」的端口（组合根用）。
 *
 * 契约：**只读** git；写的是自家 sidecar；判不了就把该仓记成 headCommit=null
 *   （后续差量据此判「提交面判不了」⇒ 不判越界，不猜）。
 */
export function createExtraRepoBaselineNode(
  options: ExtraRepoBaselineCaptureOptions,
): ExtraRepoBaselineCapture {
  const gitOptions = {
    timeoutMs: EXTRA_REPO_GIT_TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
  };
  const runGit = options.gitRunner
    ?? ((args: readonly string[], cwd: string): ExtraRepoGitResult => runGitSync(cwd, args, gitOptions));
  const log = options.logger ?? ((): void => undefined);
  const now = options.now ?? ((): Date => new Date());

  return async (input): Promise<void> => {
    const repos = [...new Set(input.repos.map((repo) => repo.trim()).filter((repo) => repo.length > 0))]
      .slice(0, EXTRA_REPO_AUDIT_REPO_CAP);
    if (repos.length === 0) return;
    const baselines = repos.map((repo) => {
      const baseline = captureExtraRepoBaseline(repo, runGit);
      if (baseline.headCommit === null) {
        log(`[extra-repo-audit] ${input.taskId}：附加仓 ${repo} 的基线读不出来（提交面判不了）`);
      }
      return baseline;
    });
    const sidecar: ExtraRepoBaselineSidecar = {
      version: 1,
      taskId: input.taskId,
      capturedAt: now().toISOString(),
      repos: baselines,
      declarations: input.declarations ?? [],
    };
    await atomicWriteJson(extraRepoBaselinePath(options.dataDir(), input.taskId), sidecar);
  };
}

/** 审计结论（端口回执形状）：类型本体在 `../mcp/types`（端口契约与 host 同源）。 */
export type { ExtraRepoAuditOutcome, ExtraRepoAuditProbe, ExtraRepoBaselineCapture };

/** 生产审计节点的创建选项。 */
export interface ExtraRepoAuditNodeOptions {
  /** 数据目录（审计留痕落 `task-artifacts/<taskId>/extra-rw-audit.json`）。 */
  readonly dataDir: () => string;
  /**
   * 附加仓清单的读口（合同 `workspace.extra_rw_paths` 落进任务合同后的那份）。
   * 生产实现给的是**世界态里的活任务合同**（`task.workspace.extraRwPaths`），
   * 拿不到就回落基线 sidecar 里记的那份（同一份合同的两处落点）。
   */
  readonly resolveExtraRwPaths?: (taskId: string) => readonly string[] | undefined;
  /** 附加仓写域声明的读口（仓内允许改动的子路径；没有 ⇒ 整仓合法）。 */
  readonly resolveScopeDeclarations?: (taskId: string) => readonly ExtraRepoScopeDeclaration[] | undefined;
  /** 测试注入的 git 运行替身（不给 = 真 spawnSync）。 */
  readonly gitRunner?: ExtraRepoGitRunner;
  /** 时钟（测试可注入）。 */
  readonly now?: () => Date;
  /** 日志口。 */
  readonly logger?: (line: string) => void;
}

/**
 * 造「交付时跑附加仓审计」的端口（组合根用）。
 *
 * 契约：
 *   - **只读** git；只写自家审计留痕；
 *   - **fail-open**：判不出来 ⇒ status='unknown'，**不判越界**、不判失败（不猜）；
 *   - **零改动如实记零**：没有改动也落审计（各仓 0 条明细），不留「查无此事」的空白；
 *   - 该任务没声明附加仓 ⇒ 整个审计**缺席**（declared=false，不落留痕、不改任何形状）。
 */
export function createExtraRepoAuditNode(options: ExtraRepoAuditNodeOptions): ExtraRepoAuditProbe {
  const gitOptions = {
    timeoutMs: EXTRA_REPO_GIT_TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
  };
  const runGit = options.gitRunner
    ?? ((args: readonly string[], cwd: string): ExtraRepoGitResult => runGitSync(cwd, args, gitOptions));
  const log = options.logger ?? ((): void => undefined);
  const now = options.now ?? ((): Date => new Date());

  return async (input: { readonly taskId: string }): Promise<ExtraRepoAuditOutcome> => {
    const sidecar = await readExtraRepoBaselineSidecar(options.dataDir(), input.taskId);
    const injected = options.resolveExtraRwPaths?.(input.taskId);
    const repos = [...new Set([
      ...(injected ?? []),
      ...(sidecar?.repos.map((item) => item.repo) ?? []),
    ].map((repo) => repo.trim()).filter((repo) => repo.length > 0))].slice(0, EXTRA_REPO_AUDIT_REPO_CAP);

    if (repos.length === 0) {
      return {
        ok: true,
        declared: false,
        status: 'passed',
        audit: null,
        auditPath: null,
        summary: '未声明附加可写仓',
      };
    }

    const declarations = options.resolveScopeDeclarations?.(input.taskId)
      ?? sidecar?.declarations
      ?? [];
    const baselineByRepo = new Map((sidecar?.repos ?? []).map((item) => [item.repo, item]));
    // 时间预算：审计跑在**交付口**上 ⇒ 不能让一串慢仓把交付调用拖住。
    //   预算用尽 ⇒ 剩下的仓直接记「判不了」（不猜、不静默跳过）。
    const startedAt = now().getTime();
    const inputs = repos.map((repo) => {
      const baseline = baselineByRepo.get(repo);
      const elapsed = now().getTime() - startedAt;
      const fact = elapsed > EXTRA_REPO_AUDIT_TOTAL_BUDGET_MS
        ? {
          repo,
          state: 'unavailable' as const,
          headCommit: null,
          dirtyPaths: [],
          committedPaths: [],
          detail: `审计时间预算用尽（${elapsed}ms > ${EXTRA_REPO_AUDIT_TOTAL_BUDGET_MS}ms）⇒ 该仓判不了`,
        }
        : scanExtraRepo(repo, baseline?.headCommit ?? null, runGit);
      const declaration = declarations.find((item) => item.repo === repo);
      return { baseline, fact, ...(declaration ? { declaration } : {}) };
    });
    const audit = auditExtraRepos(inputs);
    const unavailable = audit.repos.filter((entry) => entry.state === 'unavailable').length;
    // 半边判不了的仓数（提交面看不见 / 基线不可达）：那半边**不判越界**，但也**不能说「没改」**。
    const partial = audit.repos.filter((entry) => !entry.known).length;
    // 整体结论（判不了的仓不许被「通过」盖过去）：
    //   - 有越界 ⇒ 'failed'（越界信号优先，不被 unknown 吞掉）；
    //   - 有任一仓判不了或判不完整 ⇒ 'unknown'（判不了 ≠ 判没了 ⇒ 不能说「通过」）；
    //   - 全判得出来且无越界 ⇒ 'passed'。
    const status: ExtraRepoAuditOutcome['status'] = audit.violations.length > 0
      ? 'failed'
      : unavailable > 0 || partial > 0
        ? 'unknown'
        : audit.status;

    const target = extraRepoAuditPath(options.dataDir(), input.taskId);
    const payload = {
      version: 1 as const,
      taskId: input.taskId,
      auditedAt: now().toISOString(),
      status,
      repos: audit.repos,
      violations: audit.violations,
      changedRepoCount: audit.changedRepoCount,
      changedPathCount: audit.changedPathCount,
      unavailableRepoCount: unavailable,
      summary: describeExtraRepoAudit(audit),
    };
    try {
      await atomicWriteJson(target, payload);
    } catch (error) {
      // 留痕写不下去 ⇒ 审计结论仍然返回（内存里的事实不因落盘失败而丢），
      // 但如实标出「没落盘」（判不了 ≠ 判没了）。
      log(`[extra-repo-audit] ${input.taskId}：审计留痕写入失败（${describe(error)}）`);
      return {
        ok: true,
        declared: true,
        status,
        audit,
        auditPath: null,
        summary: `${payload.summary}（审计留痕写入失败）`,
      };
    }
    return {
      ok: status !== 'unknown',
      declared: true,
      status,
      audit,
      auditPath: target,
      summary: payload.summary,
    };
  };
}

/** 审计留痕的读口（回收判据 / 复核面读它）。 */
export async function readExtraRepoAuditArtifact(
  dataDir: string,
  taskId: string,
): Promise<Record<string, unknown> | null> {
  try {
    const parsed = JSON.parse(await fs.readFile(extraRepoAuditPath(dataDir, taskId), 'utf8')) as
      Record<string, unknown>;
    return parsed;
  } catch {
    return null;
  }
}
