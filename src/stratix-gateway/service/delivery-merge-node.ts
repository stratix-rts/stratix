/**
 * 文件职责：`stratix_delivery_merge` 的落盘侧 Node 实现 —— 对交付分支跑 `git merge --no-ff`
 *   与已并回基线的只读判定（`git merge-base --is-ancestor`），被 MCP 工具层经
 *   `host.mergeDelivery` 端口调用（@since task_1797327504494_37 · v1.64）。
 * 输入：交付分支与基线提交（来自任务信封的 workspace 段）、调用方自称（driver 身份）。
 * 输出：合并回执（结局 / 合并提交 / 分支 / 现场）；失败 = 结构化回执（outcome: 'failed'），
 *   **不清洗现场** —— MCP 工具层据此转 illegal_transition（failed_is_truth），现场留给人工接手。
 * 禁止事项：
 *   1. **只认 tracked 改动挡合并**（口径修正 task_1797487274042_3）—— `git status --porcelain`
 *      输出里**只有非 `??` 行**（tracked 的修改 / 删除 / 暂存）算 dirty，停手返回 dirty_tree；
 *      纯 `??` 未跟踪文件不停手 —— 它们不是任何任务的 tracked 交付（2026-12-17 实证：
 *      task_1797485592603_16 的 verify:python-selftests 往仓库树写未跟踪运行产物
 *      reports/release-acceptance/python-selftests-*.json|md，旧口径把全量输出当 dirty ⇒
 *      交付登记被 dirty_tree 拒收，交付与编组被迫脱钩）。放行 `??` 是安全的：git merge 真要
 *      覆盖某个未跟踪文件时会自然报错走 failed（failed_is_truth，现场保留），无需在此预掩码。
 *      有 tracked 未提交改动就停手，绝不 stash / checkout / reset（那是把别人的现场当成自己的现场改）；
 *   2. 只写 `git merge`、只读 `git status` / `git merge-base` / `git rev-parse` ——
 *      不 push、不改引用、不重写历史、不动工作区登记处；
 *   3. 沿用 wip-touched-files.ts 的探针纪律：spawnSync + 超时 + windowsHide + utf8，
 *      超时 / 不在 / 抛错统一落 `{ status: null, ... }`（判不了 ≠ 判没了，不猜）；
 *   4. 合并失败的现场（冲突 / 未合并路径）**原样保留** —— 调用方把失败转成回执，人再来接手；
 *      自动回滚合并是静默改历史，不做（failed_is_truth）；
 *   5. 本文件**不写审计**（探针零职责混杂）—— 审计账本（delivery-merges-audit.jsonl）
 *      由 MCP 工具层照 governance.ts 的 discard 审计同一套纪律记（账本先写、审计 append-only）。
 *
 * @since task_1797327504494_37
 */

import { spawnSync } from 'child_process';

/** 一次 git 探测 / 动作的落法：没跑成 = status null（不猜）。 */
export interface GitProbeResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** 合并动作的四态结局（工具层按它映射回执 / 错误信封）。 */
export type DeliveryMergeOutcome = 'merged' | 'already_merged' | 'dirty_tree' | 'failed';

/** 合并回执：成功与失败同一形状（失败带死因摘要与现场目录）。 */
export interface DeliveryMergeReceipt {
  readonly outcome: DeliveryMergeOutcome;
  /** 合并提交（rev-parse HEAD）；没并成 / 读不到 = null。 */
  readonly mergeCommit: string | null;
  /** 交付分支（信封 workspace 段）。 */
  readonly branch: string;
  /** 本次合并迁就的基线提交。 */
  readonly baseCommit: string;
  /** 失败 / 探测不了时的一句死因（stderr / 错误消息尾部，已截断）；成功 = null。 */
  readonly detail: string | null;
  /** 现场目录（dirty_tree / failed 且 git 还活着时给；供人工接手）。 */
  readonly scene: string | null;
}

export interface MergeDeliveryNodeOptions {
  /** git 命令的工作目录（活跃实例的项目根；组合根传 `() => booted.resolveDispatchRoot()`）。 */
  readonly cwd: string | (() => string);
  /** 子进程超时毫秒；缺省 15000。 */
  readonly timeoutMs?: number;
  /** 测试注入口；缺省 child_process.spawnSync。 */
  readonly runner?: typeof spawnSync;
}

const DEFAULT_TIMEOUT_MS = 15_000;
/** 回执里死因摘要的最大字节数（面向人的一句话，不是整段日志）。 */
const DETAIL_MAX_BYTES = 512;

function run(
  runner: typeof spawnSync,
  cwd: string,
  args: readonly string[],
  timeoutMs: number,
): GitProbeResult {
  const result = runner('git', args, {
    cwd,
    timeout: timeoutMs,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return {
    status: result.status ?? null,
    stdout: result.stdout ?? '',
    // spawn 错误（git 不在 / 权限）时 stderr 可能为空 —— 把 error.message 拼进来当死因。
    stderr: result.error ? [result.error.message, result.stderr ?? ''].filter(Boolean).join('\n') : (result.stderr ?? ''),
  };
}

/** 只读判定：head 是否已并回 base（merge-base --is-ancestor 的退出码口径）。 */
function mergeBaseIsAncestor(
  runner: typeof spawnSync,
  cwd: string,
  head: string,
  base: string,
  timeoutMs: number,
): boolean {
  return run(runner, cwd, ['merge-base', '--is-ancestor', head, base], timeoutMs).status === 0;
}

/** 尾部截断的死因摘要（超长保尾 —— 死因总在最后一屏）。 */
function tail(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const buffer = Buffer.from(trimmed, 'utf8');
  if (buffer.length <= DETAIL_MAX_BYTES) return trimmed;
  return buffer.subarray(buffer.length - DETAIL_MAX_BYTES).toString('utf8').trim();
}

/**
 * dirty 判据（新口径 · task_1797487274042_3）：porcelain 输出里**只有非 `??` 行**
 * （tracked 的修改 / 删除 / 暂存）算 dirty；纯 `??` 未跟踪文件（运行产物 / 日志等）
 * 不算 —— 见文件头禁止事项 1 的实证与依据。
 */
function hasTrackedChanges(porcelainStdout: string): boolean {
  return porcelainStdout
    .split('\n')
    .map((line) => line.trim())
    .some((line) => line.length > 0 && !line.startsWith('??'));
}

/**
 * 生产实现工厂：返回 `host.mergeDelivery` 端口的落盘侧。
 * **串行化在 MCP 工具层**（进程内 promise 链）—— 这里只管单次 git 动作，无锁无共享态。
 */
export function createDeliveryMergeNode(options: MergeDeliveryNodeOptions) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const runner = options.runner ?? spawnSync;
  const cwdOf = (): string => (typeof options.cwd === 'function' ? options.cwd() : options.cwd);

  return {
    /**
     * 合并一条已交付的分支回它的基线（git merge --no-ff）。
     * 失败返回结构化回执（**不抛错**）—— 现场保留，工具层负责映射 MCP 错误信封。
     */
    async merge(input: {
      readonly branch: string;
      readonly baseCommit: string;
    }): Promise<DeliveryMergeReceipt> {
      const cwd = cwdOf();
      const base: Pick<DeliveryMergeReceipt, 'branch' | 'baseCommit'> = {
        branch: input.branch,
        baseCommit: input.baseCommit,
      };

      // 门一：working tree 只认 tracked 改动 —— 有 tracked 未提交改动就停手，绝不碰别人的现场；
      // 纯 `??` 未跟踪文件不算（新口径，见 hasTrackedChanges）。
      const dirty = run(runner, cwd, ['status', '--porcelain'], timeoutMs);
      if (dirty.status === null) {
        return {
          ...base,
          outcome: 'failed',
          mergeCommit: null,
          detail: tail(dirty.stderr) ?? 'git status 探测失败（git 不在或仓不可读）',
          scene: null,
        };
      }
      if (dirty.stdout.trim().length > 0 && hasTrackedChanges(dirty.stdout)) {
        return {
          ...base,
          outcome: 'dirty_tree',
          mergeCommit: null,
          detail: 'working tree 有 tracked 未提交改动，合并停手（绝不 stash / checkout / reset）',
          scene: cwd,
        };
      }
      // 门二：已并回就幂等返回（merge-base --is-ancestor 与 deliveryLineage 探针同口径）。
      if (mergeBaseIsAncestor(runner, cwd, input.branch, input.baseCommit, timeoutMs)) {
        return { ...base, outcome: 'already_merged', mergeCommit: null, detail: null, scene: null };
      }

      const merged = run(runner, cwd, ['merge', '--no-ff', '--no-edit', input.branch], timeoutMs);
      const mergedOk = merged.status === 0;
      let mergeCommit: string | null = null;
      if (mergedOk) {
        const commit = run(runner, cwd, ['rev-parse', 'HEAD'], timeoutMs);
        mergeCommit = commit.status === 0 ? commit.stdout.trim() : null;
      }
      if (mergedOk) {
        return { ...base, outcome: 'merged', mergeCommit, detail: null, scene: null };
      }
      return {
        ...base,
        outcome: 'failed',
        mergeCommit: null,
        detail: tail(merged.stderr || merged.stdout) ?? 'git merge 失败（无 stderr）',
        // git 探测本身没跑成（status null）= 没有「现场」可言；跑成了但失败 = 现场就是 cwd。
        scene: merged.status === null ? null : cwd,
      };
    },

    /** 已并回判定（毫秒级只读；探测不了按「没有」落地 —— merge-base 的退出码口径）。 */
    isMerged(input: { readonly headCommit: string; readonly baseCommit: string }): boolean {
      return mergeBaseIsAncestor(runner, cwdOf(), input.headCommit, input.baseCommit, timeoutMs);
    },
  };
}

export type DeliveryMergeNode = ReturnType<typeof createDeliveryMergeNode>;
