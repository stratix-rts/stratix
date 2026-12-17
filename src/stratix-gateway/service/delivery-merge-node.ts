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
 *      由 MCP 工具层照 governance.ts 的 discard 审计同一套纪律记（账本先写、审计 append-only）；
 *   6. **HEAD 不在分支上（detached）⇒ 拒绝合并**（@since task_1797523891956_9）——
 *      `git merge --no-ff` 落在游离头上会产出一个**没有任何引用指向**的提交（发版部署把项目根
 *      置于 detached HEAD 是有意行为，实证 2026-12-18 00:07：回执 outcome=merged、审计记 merged，
 *      但 master/origin 一动不动 —— 照回执当「已并回」就静默丢交付）。所以先判分支态：
 *      `git symbolic-ref -q HEAD` 退出码 1 = 游离头 ⇒ 直接 failed（死因写明 detached at <sha>），
 *      不产提交、不清洗现场；
 *   7. **同树幂等**（@since task_1797523891956_9）—— 交付头提交（信封 workspace.headCommit，
 *      缺省退回分支自身）的树与当前 HEAD 树**完全一致** ⇒ 已经并回去了（内容早在基线里，
 *      只是提交历史不同 —— 实证里那份交付早已由另一个 commit 上了 master），返回 already_merged，
 *      不再产一个同树的空合并提交。
 *
 * @since task_1797327504494_37
 * @since task_1797523891956_9 · detached HEAD 守卫 + 同树 already_merged 幂等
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

/** 合并入参：分支 + 基线 +（可选）交付头提交。 */
export interface MergeDeliveryInput {
  /** 交付分支（信封 workspace 段）。 */
  readonly branch: string;
  /** 本次合并迁就的基线提交（信封 workspace.baseCommit）。 */
  readonly baseCommit: string;
  /**
   * 交付头提交（信封 workspace.headCommit）—— 同树幂等判定的比对对象。
   * 缺省（null / 空串）时退回分支自身（`git rev-parse <branch>^{tree}`）。
   */
  readonly headCommit?: string | null;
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

/* ══════════════ 分支态守卫 + 同树幂等（@since task_1797523891956_9） ══════════════ */

/** HEAD 分支态探针结果：onBranch = null = 判不了（探针失败，不猜）。 */
interface HeadStateProbe {
  /** true = HEAD 在某个分支上；false = 游离头（detached）；null = 判不了。 */
  readonly onBranch: boolean | null;
  /** 分支 ref（refs/heads/xxx）；游离头 / 判不了时为 null。 */
  readonly ref: string | null;
  /** 游离头时的 HEAD 提交（写进死因，给人看）。 */
  readonly sha: string | null;
  /** 判不了时的死因摘要。 */
  readonly detail: string | null;
}

/**
 * 分支态探针：`git symbolic-ref -q HEAD` 的退出码口径。
 *   - 0 ⇒ HEAD 是符号引用（在分支上），stdout 是 refs/heads/xxx；
 *   - 1 ⇒ HEAD 不是符号引用 = **游离头**（-q 抑制了那行错误信息）；
 *   - ≥2 ⇒ git 自己报错（不是 git 仓 / 读不了）= 判不了。
 *   - status null（spawn 崩了）= 判不了。
 */
function probeHeadState(
  runner: typeof spawnSync,
  cwd: string,
  timeoutMs: number,
): HeadStateProbe {
  const symbolic = run(runner, cwd, ['symbolic-ref', '-q', 'HEAD'], timeoutMs);
  if (symbolic.status === null) {
    return {
      onBranch: null,
      ref: null,
      sha: null,
      detail: tail(symbolic.stderr) ?? 'git symbolic-ref 探测失败（git 不在或仓不可读）',
    };
  }
  if (symbolic.status === 0) {
    return { onBranch: true, ref: symbolic.stdout.trim() || null, sha: null, detail: null };
  }
  if (symbolic.status !== 1) {
    return {
      onBranch: null,
      ref: null,
      sha: null,
      detail: tail(symbolic.stderr || symbolic.stdout) ?? `git symbolic-ref 退出码 ${symbolic.status}（判不了分支态）`,
    };
  }
  // 游离头：把 HEAD 的提交号取出来写进死因（人要知道现场停在哪个 commit 上）。
  const sha = run(runner, cwd, ['rev-parse', 'HEAD'], timeoutMs);
  return {
    onBranch: false,
    ref: null,
    sha: sha.status === 0 ? sha.stdout.trim() : null,
    detail: null,
  };
}

/**
 * 树探针：`git rev-parse --verify --quiet <rev>^{tree}`。
 *   - status 0 ⇒ stdout 是树哈希；
 *   - status 1 ⇒ 这个 rev 解不出来（**没有**，不是判不了 —— 对象不在本仓）；
 *   - status null ⇒ 探针崩了（判不了）。
 */
function probeTree(
  runner: typeof spawnSync,
  cwd: string,
  rev: string,
  timeoutMs: number,
): { readonly tree: string | null; readonly probeFailed: boolean; readonly detail: string | null } {
  const result = run(runner, cwd, ['rev-parse', '--verify', '--quiet', `${rev}^{tree}`], timeoutMs);
  if (result.status === null) {
    return { tree: null, probeFailed: true, detail: tail(result.stderr) ?? `git rev-parse ${rev}^{tree} 探测失败` };
  }
  if (result.status !== 0) {
    return { tree: null, probeFailed: false, detail: null };
  }
  const tree = result.stdout.trim();
  return { tree: tree.length > 0 ? tree : null, probeFailed: false, detail: null };
}

/** 同树判定的四种结论。 */
type SameTreeVerdict =
  | { readonly kind: 'same' }
  | { readonly kind: 'different' }
  /** 比不了（对象解不出来）—— 不猜，落回既有路径。 */
  | { readonly kind: 'unknown' }
  /** 探针崩了 —— 按纪律落 failed（判不了 ≠ 判没了）。 */
  | { readonly kind: 'probe_failed'; readonly detail: string | null };

/**
 * 同树判定：交付头提交的树 vs 当前 HEAD 的树。
 * 比对对象优先取信封 workspace.headCommit（权威交付头），缺省退回分支自身
 * （两者在同一仓里指向同一个提交，兜底只为「信封没带 headCommit」时也不丢幂等）。
 */
function probeSameTree(
  runner: typeof spawnSync,
  cwd: string,
  input: MergeDeliveryInput,
  timeoutMs: number,
): SameTreeVerdict {
  const current = probeTree(runner, cwd, 'HEAD', timeoutMs);
  if (current.probeFailed) {
    return { kind: 'probe_failed', detail: current.detail ?? 'HEAD 树探测失败（判不了）' };
  }
  if (current.tree === null) return { kind: 'unknown' };
  const candidates = [input.headCommit, input.branch]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map((value) => value.trim());
  for (const candidate of candidates) {
    const tree = probeTree(runner, cwd, candidate, timeoutMs);
    if (tree.probeFailed) {
      return { kind: 'probe_failed', detail: tree.detail ?? `${candidate}^{tree} 探测失败` };
    }
    if (tree.tree === null) continue; // 这个 rev 解不出来 ⇒ 试下一个候选
    return { kind: tree.tree === current.tree ? 'same' : 'different' };
  }
  return { kind: 'unknown' };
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
    async merge(input: MergeDeliveryInput): Promise<DeliveryMergeReceipt> {
      const cwd = cwdOf();
      const base: Pick<DeliveryMergeReceipt, 'branch' | 'baseCommit'> = {
        branch: input.branch,
        baseCommit: input.baseCommit,
      };

      // 门零：**分支态守卫**（@since task_1797523891956_9）—— HEAD 不在任何分支上（游离头）时
      //   合并会产出一个没有引用指向的提交（发版部署把项目根置于 detached HEAD 是有意行为；
      //   实证里那次回执 outcome=merged、审计记 merged，但 master/origin 一动不动 —— 照回执
      //   当「已并回」就静默丢交付）。所以游离头直接停手：failed + 死因写明 detached at <sha>，
      //   不产提交、不清洗现场（failed_is_truth，人来接手）。
      const headState = probeHeadState(runner, cwd, timeoutMs);
      if (headState.onBranch === null) {
        return {
          ...base,
          outcome: 'failed',
          mergeCommit: null,
          detail: headState.detail ?? 'HEAD 分支态判不了（不猜）',
          scene: null,
        };
      }
      if (headState.onBranch === false) {
        return {
          ...base,
          outcome: 'failed',
          mergeCommit: null,
          detail: `HEAD 不在分支上（detached at ${headState.sha ?? 'unknown'}），现场不清洗`,
          scene: cwd,
        };
      }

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

      // 门三：**同树幂等**（@since task_1797523891956_9）—— 交付头提交的树与当前 HEAD 树完全一致
      //   ⇒ 内容早已在基线里（实证：那份交付早已由另一个 commit 上了 master，交付分支本身不是
      //   基线祖先，merge-base 判不出来），再并一次只会产一个同树的空合并提交。
      //   ⇒ 判 already_merged，不产新提交、HEAD 不动。
      //   比不了（探针崩了）⇒ 按纪律落 failed（判不了 ≠ 判没了）；对象解不出来（不是探针崩）
      //   ⇒ 落回既有路径（merge 真要并一个不存在的分支，git 自己会报错走 failed）。
      const sameTree = probeSameTree(runner, cwd, input, timeoutMs);
      if (sameTree.kind === 'probe_failed') {
        return {
          ...base,
          outcome: 'failed',
          mergeCommit: null,
          detail: sameTree.detail ?? '同树比对探针失败（判不了，不猜）',
          scene: cwd,
        };
      }
      if (sameTree.kind === 'same') {
        return {
          ...base,
          outcome: 'already_merged',
          mergeCommit: null,
          detail: '交付头树与当前 HEAD 树一致（同树，已并回）',
          scene: null,
        };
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
