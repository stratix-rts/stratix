/**
 * 文件职责：**续 WIP 基点解析口**（@since task_1797841741629_8）——
 *   回答一个问题：「任务 X 的登记处里，有没有一个可以拿来当**新任务基点**的 WIP 提交？」
 *
 * 背景（2026-12-21 返修链实测：m5-R2 / m39-R4 / m36-R5 三条链）：
 *   上一轮的现场（WIP 提交）就躺在工作区登记处里 —— 结果信封已经带 `workspace.wipCommit`
 *   （如 d6b4967f / 83b3a0eb）；但派单只认 `base_ref` 起新分支，WIP 就在手边却不接，
 *   每轮只能靠「手工找上轮 WIP commit → git diff 出 patch → git apply」硬扛
 *   （worktree 的 git 元数据只读，cherry-pick 不可行），一轮烧 5–10 分钟还有上下文丢失风险。
 *
 * 判据（**只认登记处的 WIP 提交**，不给「任意 commit 都能当 base」开口子）：
 *   1. 登记处（`<dataDir>/task-workspaces/registry.json`）里没有该任务的条目 ⇒ 没有 WIP；
 *   2. 条目没有收尾提交（任务没落终态 / 零改动）⇒ 没有 WIP；
 *   3. 条目的收尾提交主题**不是** `chore(stratix): WIP <taskId>`（worker 自己提交过）
 *      ⇒ 那不是 WIP 快照，不当 WIP 基点用（与结果信封的 `wipCommit` 判定同尺）；
 *   4. WIP 提交在**那条工作区自己的仓根**里解析不出 commit（换了检出 / 对象已被回收）
 *      ⇒ 拿它当基点必然建不出工作区 ⇒ 如实说不可达，不替派单方猜别的基点。
 *      仓根事实源 = 登记条目的 `sourceRoot`（@since task_1798740693928_4：老口径恒问「当前派单根」
 *      ⇒ world 的 WIP 在 server 仓里查 ⇒ 恒判不可达）；老条目没带仓根 ⇒ 回落派单根。
 *
 * 禁止事项：**只读** —— 只读登记处 + 只问 git（rev-parse / show）；不 checkout、不 stash、
 *   不 commit、不建引用、不写登记处。判不了时如实说判不了（`available: false`），
 *   由工具层按「续接必须有据」的口径拒收并指路（改用 base-ref 自指定基点）。
 */

import { spawnSync } from 'child_process';

import { readTaskWorkspaceRegistry, wipCommitSubject } from '../../app/services/task-workspace-lifecycle-node';
import type { McpWipBase, WipBaseProbe } from '../mcp/types';

/** 单次 git 调用的超时 —— 与工作区生命周期探针同值（10s）。 */
export const WIP_BASE_GIT_TIMEOUT_MS = 10_000;

/** git 运行口（测试注入替身，不碰真仓）。形状与 wip-touched-files 的 WipGitRunner 同族。 */
export type WipBaseGitRunner = (
  args: readonly string[],
  cwd: string
) => { readonly status: number | null; readonly stdout: string };

/** 创建选项。 */
export interface WipBaseOptions {
  /** git 的执行目录供给口：派单根（活跃实例项目根，回落进程 cwd）—— 与分支探针同一个解析口。 */
  readonly repoCwd: () => string;
  /** 工作区登记处所在的数据目录（读 task-workspaces/registry.json 用）。 */
  readonly dataDir: () => string;
  /** 测试注入的 git 运行替身（不给 = 真 spawnSync）。 */
  readonly gitRunner?: WipBaseGitRunner;
  /** 结构化日志（判不了的留痕用；缺省静默）。 */
  readonly logger?: (message: string) => void;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function runGitSync(
  cwd: string,
  args: readonly string[],
  options: { readonly timeoutMs: number; readonly maxBuffer: number }
): { readonly status: number | null; readonly stdout: string } {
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

/**
 * 造一个生产解析口（组合根用）。契约：
 *   - **只读**：全部 git 调用都是问询（rev-parse / show），零写入零引用变更；
 *   - **不猜**：判不出 WIP 就说判不出（`wipCommit: null` + 人话 reason），
 *     绝不替派单方挑一个「看起来像」的提交当基点；
 *   - **认主题**：只认主题为 `chore(stratix): WIP <taskId>` 的收尾提交
 *     （与结果信封的 `wipCommit` 判定同尺 —— 同一份事实，两个读口）。
 */
export function createWipBaseResolverNode(options: WipBaseOptions): WipBaseProbe {
  const gitOptions = {
    timeoutMs: WIP_BASE_GIT_TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
  };
  const log = options.logger ?? (() => undefined);
  const runGit = options.gitRunner ?? ((args: readonly string[], cwd: string) => runGitSync(cwd, args, gitOptions));

  const resolve = async (input: { readonly taskId: string }): Promise<McpWipBase> => {
    const sourceTaskId = input.taskId;
    // 被续任务那条工作区**实际物化在哪个仓根**（登记条目的 sourceRoot）——
    //   可达性必须在**那个仓**里问（world 的 WIP 在 world 仓里可达，问 server 仓必误判不可达；
    //   真机 task_1798636927069_4 → task_1798646299638_4）。老条目没带仓根 ⇒ 回落派单根。
    let sourceRoot: string | null = null;
    const reject = (
      reasonCode: McpWipBase['reasonCode'],
      reason: string,
      available = true,
    ): McpWipBase => ({
      available,
      wipCommit: null,
      reasonCode,
      reason,
      sourceTaskId,
      sourceRoot,
    });

    // ── 第 1 步：登记处里有没有这条任务的工作区条目 ──
    let headCommit: string | null = null;
    try {
      const registry = await readTaskWorkspaceRegistry(options.dataDir());
      const entry = registry.find((item) => item.taskId === sourceTaskId);
      if (!entry) {
        return reject('task_not_found', `登记处里没有任务「${sourceTaskId}」的工作区记录`);
      }
      headCommit = entry.headCommit ?? null;
      if (headCommit === null) {
        return reject(
          'no_wip_commit',
          `任务「${sourceTaskId}」的登记条目没有收尾提交（还没落终态 / 零改动）`,
        );
      }
      const entryRoot = typeof entry.sourceRoot === 'string' ? entry.sourceRoot.trim() : '';
      sourceRoot = entryRoot.length > 0 ? entryRoot : null;
    } catch (error) {
      const reason = `登记处读取失败：${describe(error)}`;
      log(`[wip-base] ${reason}`);
      return reject('registry_unreadable', reason, false);
    }

    // ── 第 2 步：收尾提交在**那条工作区自己的仓**里解析得出吗（解析不出 ⇒ 建不出工作区）──
    const repoCwd = sourceRoot ?? options.repoCwd();
    const resolved = runGit(
      ['rev-parse', '--verify', '--end-of-options', `${headCommit}^{commit}`],
      repoCwd
    );
    if (resolved.status !== 0 || resolved.stdout.trim().length === 0) {
      const reason = `任务「${sourceTaskId}」的收尾提交 ${headCommit.slice(0, 8)} 在仓根「${repoCwd}」里解析不出 commit`;
      log(`[wip-base] ${reason}`);
      return reject('wip_commit_unreachable', reason);
    }
    const wipCommit = resolved.stdout.trim();

    // ── 第 3 步：主题核对 —— 只认 WIP 快照提交（worker 自己的提交不当 WIP 基点）──
    const subject = runGit(['show', '-s', '--format=%s', wipCommit], repoCwd);
    if (subject.status !== 0) {
      const reason = `任务「${sourceTaskId}」的收尾提交 ${wipCommit.slice(0, 8)} 读不出主题`;
      log(`[wip-base] ${reason}`);
      return reject('wip_commit_unreachable', reason);
    }
    const expected = wipCommitSubject(sourceTaskId);
    const actual = subject.stdout.trim();
    if (actual !== expected) {
      return reject(
        'no_wip_commit',
        `任务「${sourceTaskId}」的收尾提交主题是「${actual}」，不是 WIP 快照提交（${expected}）`,
      );
    }

    return {
      available: true,
      wipCommit,
      reasonCode: 'resolved',
      reason: null,
      sourceTaskId,
      sourceRoot,
    };
  };

  return { resolve };
}
