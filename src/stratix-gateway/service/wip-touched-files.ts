/**
 * 文件职责：**续 WIP 派单预检的触点枚举探针**（@since task_1797257833770_50）——
 *   派单受理前回答一个问题：「本角色续用范围的同一 baseCommit 上还压着哪些未提交改动？」
 *
 * 事故实证（2026-12-13/14，task_1797254457001_38 等）：
 *   - task_1797251350173_34 的保留 worktree 压着 36 个未提交文件（base=737c8d2b）；
 *     随后 task_1797254457001_38 用同一 base 建新 worktree 派单，prompt 引导 worker 把
 *     WIP patch 导入自己的 worktree —— 结果 42 个改动里 4 个落在派单合同 allowedPaths
 *   之外（reports/sac/…、stratix-database、gateway 测试件等），交付在 G2 被判越界，
 *   任务注定 failed。这类事故里新 worktree 从 baseCommit 干净建出，assign 时刻
 *   自身永远是零改动 ⇒ **唯一结构化抓手就是登记处里同 base 的既有 WIP**；
 *   - 另一单（task_1797248631889_28）跨目录改文件没报全，缺的恰是合同外文件 —— 同族根因。
 *
 * 判据（fail-open 三态，照 probeBranchAvailability 的先例）：
 *   1. baseRef 解析不出 commit / git 不可用 ⇒ `available:false`（探针失败），派单门放行；
 *   2. 分支存在 ⇒ `git diff --name-only --no-renames base..branch`（已提交但有未合并 WIP 的形态）；
 *   3. 工作区登记处里 baseCommit 相同、属于本角色续用范围、目录还在的条目 ⇒ 逐个
 *      `git -C <目录> diff --name-only <baseCommit> --` + `ls-files --others --exclude-standard`
 *      （跟踪改动 + untracked）；其他角色的独立任务工作区不枚举。
 *   三路并集 = touched；单路失败只留日志不炸整体（探不到的那一路如实缺席）。
 *
 * 废弃跳过（@since task_1797304699299_13）：调用方给出**已废弃交付的任务号集合**
 *   （`probe({ discardedTaskIds })`）⇒ 这些任务在登记处留下的工作区**不再枚举**
 *   （它们压着的改动不再计入越界触点）；未标记的照旧枚举，既有语义逐字不变。
 *   why 集合由调用方给：探针只负责枚举，「谁被废弃」是治理决定（账本在 dataDir，
 *   由受控标记口写）—— 判定不许散进枚举口径里。
 *
 * 禁止事项：**只读** —— 不 checkout、不 stash、不 commit、不写登记处、不建引用；
 *   文件集封顶（超限截断并置 truncated，防超大 WIP 撑爆回执）；零 child_process 的宿主
 *   不引本模块（本文件是 Node 侧模块，与 delivery-lineage-node 同族）。
 */

import { spawnSync } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';

import { readTaskWorkspaceRegistry } from '../../app/services/task-workspace-lifecycle-node';
import type { McpWipTouchedFiles, WipTouchedFilesProbe } from '../mcp/types';

/** 单次 git 调用的超时 —— 与工作区生命周期探针同值（10s）。 */
export const WIP_TOUCHED_GIT_TIMEOUT_MS = 10_000;
/** 单文件集的封顶数 —— 超出截断并置 truncated（超大 WIP 不能撑爆 MCP 回执）。 */
export const WIP_TOUCHED_FILES_CAP = 500;
/** 登记处扫描的条目封顶 —— 登记处本身有界（756 条实证），这里再兜一层。 */
const REGISTRY_SCAN_CAP = 2_000;

/** git 探针的一次运行结果（状态 null = 没跑成；超时在 execFile 里落成被杀的 error）。 */
interface GitRunResult {
  readonly status: number | null;
  readonly stdout: string;
}

/**
 * 可注入的 git 运行口（测试注入替身，不碰真仓）。
 * 形状与 delivery-lineage-node 的 GitLineageRunner 同族：真实现用 spawnSync 同参数表。
 */
export type WipGitRunner = (
  args: readonly string[],
  cwd: string
) => GitRunResult;

/** 创建选项。 */
export interface WipTouchedFilesOptions {
  /** git 的执行目录供给口：派单根（活跃实例项目根，回落进程 cwd）—— 与分支探针同一个解析口。 */
  readonly repoCwd: () => string;
  /** 工作区登记处所在的数据目录（读 task-workspaces/registry.json 用）。 */
  readonly dataDir: () => string;
  /** 登记任务的角色归属；有 characterId 时只枚举同角色条目，查不到归属则跳过。 */
  readonly resolveTaskCharacterId?: (taskId: string) => string | undefined;
  /** 测试注入的 git 运行替身（不给 = 真 spawnSync）。 */
  readonly gitRunner?: WipGitRunner;
  /** 结构化日志（探针失败留痕用；缺省静默）。 */
  readonly logger?: (message: string) => void;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function runGitSync(
  cwd: string,
  args: readonly string[],
  options: { readonly timeoutMs: number; readonly maxBuffer: number }
): GitRunResult {
  try {
    const result = spawnSync('git', [...args], {
      cwd,
      timeout: options.timeoutMs,
      maxBuffer: options.maxBuffer,
      windowsHide: true,
      encoding: 'utf8',
    });
    // 超时被杀时 status 为 null 且 error 非空 ⇒ 统一落成「没跑成」。
    if (result.error && result.status === null) return { status: null, stdout: '' };
    return { status: result.status, stdout: result.stdout ?? '' };
  } catch {
    return { status: null, stdout: '' };
  }
}

function nullSeparatedPaths(text: string): readonly string[] {
  return text.split('\0').filter((item) => item.length > 0);
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.lstat(target);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    return false;
  }
}

/**
 * 造一个生产探针（组合根用）。契约：
 *   - **只读**：全部 git 调用都是问询（diff / ls-files / rev-parse），零写入零引用变更；
 *   - **fail-open**：解析不出基点 / git 不在 / 登记处读不到 ⇒ `available:false` + 人话 reason
 *     （派单门拿到 available:false 就放行 —— 与分支探针同一纪律：探不出来的后果由
 *     交付门禁 G2 兜住，不能把整条派单链打死）;
 *   - 每一路的失败只留日志，不冒充「没有改动」。
 */
export function createWipTouchedFilesProbeNode(options: WipTouchedFilesOptions): WipTouchedFilesProbe {
  const gitOptions = {
    timeoutMs: WIP_TOUCHED_GIT_TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
  };
  const log = options.logger ?? (() => undefined);
  const runGit = options.gitRunner ?? ((args: readonly string[], cwd: string) => runGitSync(cwd, args, gitOptions));

  const probe = async (input: {
    readonly baseRef: string;
    readonly branch?: string;
    readonly characterId?: string;
    readonly discardedTaskIds?: readonly string[];
  }): Promise<McpWipTouchedFiles> => {
    const repoCwd = options.repoCwd();
    const sources: string[] = [];
    const collected = new Set<string>();
    const untrackedFiles = new Set<string>();
    let truncated = false;
    // 已废弃交付的工作区（@since task_1797304699299_13）：它们压着的改动不再计入触点。
    const discarded = new Set(input.discardedTaskIds ?? []);
    let discardedSkipped = 0;

    const capOverflow = (paths: readonly string[]): boolean => {
      let overflow = false;
      for (const item of paths) {
        if (collected.size >= WIP_TOUCHED_FILES_CAP) {
          overflow = true;
          break;
        }
        collected.add(item);
      }
      return overflow;
    };

    // ── 第 0 步：baseRef 必须解析成 commit —— 解析不出就没法比，fail-open 放行 ──
    const baseCommit = runGit(
      ['rev-parse', '--verify', '--end-of-options', `${input.baseRef}^{commit}`],
      repoCwd
    );
    if (baseCommit.status !== 0 || baseCommit.stdout.trim().length === 0) {
      const reason = `基点「${input.baseRef}」解析不出 commit，续 WIP 预检判不了（放行）`;
      log(`[wip-touched] ${reason}`);
      return { available: false, reason, baseCommit: null, touched: [], untracked: [], truncated: false, sources: [] };
    }
    const resolvedBase = baseCommit.stdout.trim();

    // ── 第 1 路：分支视角（分支已存在 = 有人已把 WIP 提交在同名分支上）──
    if (input.branch) {
      const branchHead = runGit(['rev-parse', '--verify', '--quiet', `${input.branch}^{commit}`], repoCwd);
      if (branchHead.status === 0 && branchHead.stdout.trim().length > 0) {
        const diff = runGit(
          ['diff', '--name-only', '--no-renames', '-z', `${resolvedBase}..${input.branch}`],
          repoCwd
        );
        if (diff.status === 0) {
          const paths = nullSeparatedPaths(diff.stdout).map((item) => item.trim()).filter((item) => item.length > 0);
          if (capOverflow(paths)) truncated = true;
          sources.push(`branch:${input.branch}`);
        } else {
          log(`[wip-touched] 分支 diff 失败（${input.branch}）：退出码 ${diff.status} —— 该路缺席`);
        }
      }
    }

    // ── 第 2 路：本角色续用范围内 baseCommit 相同、目录还在的条目（保留 worktree 的未提交改动）──
    try {
      const registry = await readTaskWorkspaceRegistry(options.dataDir());
      const candidates = registry
        .slice(-REGISTRY_SCAN_CAP)
        .filter((entry) => {
          if (entry.baseCommit !== resolvedBase || !entry.directory) return false;
          if (!input.characterId) return true;
          return options.resolveTaskCharacterId?.(entry.taskId) === input.characterId;
        })
        // 已废弃交付的工作区不再枚举（@since task_1797304699299_13）：
        //   那条交付已经宣告废弃，它留下的未提交改动是**遗留物**，不该继续当成本单
        //   同 base 的越界触点（否则下一单永远被死掉的交付挡住 —— 2026-12-15 探针单实证）。
        //   未标记的照旧枚举（既有语义逐字不变）。
        .filter((entry) => {
          if (!discarded.has(entry.taskId)) return true;
          discardedSkipped += 1;
          return false;
        })
        .map((entry) => entry.directory);
      for (const directory of candidates) {
        if (!(await pathExists(directory))) continue;
        const tracked = runGit(
          ['diff', '--name-only', '--no-renames', '-z', resolvedBase, '--'],
          directory
        );
        if (tracked.status === 0) {
          const paths = nullSeparatedPaths(tracked.stdout).map((item) => item.trim()).filter((item) => item.length > 0);
          if (capOverflow(paths)) truncated = true;
          if (paths.length > 0) sources.push(`worktree:${path.basename(path.dirname(directory))}`);
        } else {
          log(`[wip-touched] worktree 跟踪改动枚举失败（${directory}）：退出码 ${tracked.status} —— 该路缺席`);
        }
        const untracked = runGit(
          ['ls-files', '--others', '--exclude-standard', '-z'],
          directory
        );
        if (untracked.status === 0) {
          const paths = nullSeparatedPaths(untracked.stdout).map((item) => item.trim()).filter((item) => item.length > 0);
          for (const item of paths) untrackedFiles.add(item);
          if (paths.length > 0) sources.push(`worktree-untracked:${path.basename(path.dirname(directory))}`);
        } else {
          log(`[wip-touched] worktree untracked 枚举失败（${directory}）：退出码 ${untracked.status} —— 该路缺席`);
        }
      }
    } catch (error) {
      log(`[wip-touched] 登记处读取失败：${describe(error)} —— worktree 路缺席`);
    }

    const files = [...collected].sort();
    return {
      available: true,
      reason: null,
      baseCommit: resolvedBase,
      ...(input.branch !== undefined ? { branch: input.branch } : {}),
      touched: files,
      untracked: [...untrackedFiles].sort(),
      truncated,
      sources,
      discardedSkipped,
    };
  };
  return { probe };
}
