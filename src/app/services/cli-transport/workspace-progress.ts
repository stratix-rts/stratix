/**
 * 文件职责：**任务工作区的「真进展」探针**（@since task_1798415958456_27 · R2 返修 · 需求①）——
 *   回答一个问题：「这条运行中任务的工作区，自上一拍以来有没有动静？」
 *
 * ============ 为什么要它（事故背景）============
 * 失联探测的①级活动台账此前只认执行体输出（gateway 组合根的落库观测点）⇒
 *   worker 在**工具调用阶段**（读文件 / 跑测试 / git 提交）不产生输出事件，
 *   真在干活的活儿被误判 idle_timeout 判死（静默干活满 600s 即中招）。
 *   本探针补上「工作区侧」的活动证据：HEAD 前移 / 脏状态变化 / 主进程名下有活的工具子进程
 *   —— 任一为真即算「有进展」，由网关装配层拿去推进①级活动台账。
 *
 * ============ 三信号口径（任一为真 ⇒ 有进展）============
 *   ① **HEAD 变化**：`git rev-parse HEAD` 与上一拍不同（worker 提交过）；
 *   ② **脏状态变化**：`git status --porcelain` 规范化签名与上一拍不同，
 *      或脏文件里**最大 mtime** 前移（worker 改了文件但还没 commit / 没 add）；
 *   ③ ~~**活跃子进程**~~ —— **不再是进展信号**（@since task_1798880927734_4 · 事故
 *      task_1798869883100_9）：主进程名下有活的直接子进程，只说明「进程还在」，
 *      **不说明「它在产出」** —— 拿它当进展，等于让一次零产出、零工作区改动的派单
 *      把①级活动台账一路续命（事故实证：看门狗每拍都看到「主进程仍活 / 活跃子进程 1」，
 *      工作区却零改动）。子进程数**保留为诊断信息**（写在 detail 里、只做留证），
 *      但**不再**能把 progressed 顶成 true。
 *
 * ============ 只读纪律（与 workspace-git-activity.ts 同款）============
 *   只读：`rev-parse HEAD` / `status --porcelain` / `stat` / `/proc` 表——
 *   不写工作区、不 commit、不 checkout、不改索引；git 调用 spawnSync + 超时 + 有界缓冲，
 *   判不了（非仓 / git 缺失 / 超时）⇒ 该信号按「没证据」处理，**绝不编造进展**。
 *
 * ============ 节流口径 ============
 *   探针**没有自己的定时器**（无状态、被问才答）——节流归调用方的共用拍
 *   （boot 的标记泵，缺省 60s 一拍）。每拍对每条 running 任务问一次；
 *   有进展 ⇒ 调用方 mark ①级台账；无进展 / 判不了 ⇒ 一个字不 mark（仍按既有 idle 窗口判死）。
 */

import { spawnSync } from 'child_process';
import { statSync } from 'fs';
import path from 'path';
import {
  countActiveChildProcesses,
  PROC_ROOT,
  type ProcActivityProbeOptions,
} from './proc-activity';
import type { WorkspaceGitRunResult } from './transport';

// ============================================================================
// 常量（有界纪律：一次巡检拍的代价必须封顶）
// ============================================================================

/** 单次 git 调用超时（ms）—— 真机 `rev-parse HEAD` 是毫秒级；5s 与 workspace-git-activity.ts 同款。 */
export const WORKSPACE_PROGRESS_GIT_TIMEOUT_MS = 5_000;

/** git 调用缓冲上限（字节）—— 有界纪律：超限即截断，不无限吃内存。 */
export const WORKSPACE_PROGRESS_GIT_MAX_BUFFER_BYTES = 1_048_576;

/** 脏状态签名取的行数上限（大仓 `status --porcelain` 可能很长；超出截断——签名只比变化，不比全量）。 */
export const WORKSPACE_PROGRESS_MAX_DIRTY_LINES = 2_000;

/** 脏文件 mtime 采样条数上限（perf 硬约束：一次巡检拍的 stat 次数有界）。 */
export const WORKSPACE_PROGRESS_MAX_STAT_FILES = 64;

/** 基线台账条目上限（条）—— 任务数受契约上限钉死，此值是双保险。 */
export const WORKSPACE_PROGRESS_MAX_ENTRIES = 512;

// ============================================================================
// 事实形状
// ============================================================================

/** 一次工作区进展**快照**（只读事实；三件套）。 */
export interface WorkspaceProgressSnapshot {
  /** 此刻的 HEAD 提交（`git rev-parse HEAD`；读不到 ⇒ null）。 */
  readonly head: string | null;
  /** 脏状态摘要（`git status --porcelain` 的规范化前 N 行；空串 = 工作区干净）。 */
  readonly dirtySignature: string;
  /** 脏文件里最大的 mtime（epoch ms；没有脏文件 ⇒ null）。 */
  readonly dirtyMtimeMax: number | null;
}

/** 一次工作区进展**读数**（给上层的结论 + 依据）。 */
export interface WorkspaceProgressReading {
  /** 有没有真进展（任一信号成立 ⇒ true）。 */
  readonly progressed: boolean;
  /** 依据（一行人话；留证用 —— 事后查得出「凭什么算有进展」）。 */
  readonly detail: string;
  /** 本拍快照（探测失败 ⇒ null）。 */
  readonly snapshot: WorkspaceProgressSnapshot | null;
}

/** git 运行口（单测注入替身，不碰真仓）。 */
export type WorkspaceProgressGitRunner = (
  args: readonly string[],
  cwd: string
) => WorkspaceGitRunResult;

/** 活跃子进程计数口（单测注入替身）。 */
export type ActiveChildCounter = (pid: number) => number | null;

// ============================================================================
// git 只读探针
// ============================================================================

/** 真跑一次 git（有界、可降级）。 */
function runGitSync(
  args: readonly string[],
  cwd: string,
  timeoutMs: number,
  maxBuffer: number
): WorkspaceGitRunResult {
  try {
    const result = spawnSync('git', [...args], {
      cwd,
      timeout: timeoutMs,
      maxBuffer,
      windowsHide: true,
      encoding: 'utf8',
    });
    // 超时被杀时 status 为 null 且 error 非空 ⇒ 统一落成「没跑成」。
    if (result.error && result.status === null) {
      return { status: null, stdout: '' };
    }
    return { status: result.status ?? null, stdout: result.stdout ?? '' };
  } catch {
    return { status: null, stdout: '' };
  }
}

/**
 * 采一拍工作区快照（**只读**；git 探针 + 脏文件 mtime 采样）。
 *
 * 口径：
 *   - 非仓 / git 没跑成 ⇒ head=null、脏签名空串（与「干净」不可区分——没关系，
 *     进展判据是**跨拍比变化**，一直采不到就一直没有基线，永不误报进展）；
 *   - 脏行截断到 {@link WORKSPACE_PROGRESS_MAX_DIRTY_LINES}（签名只比变化，不比全量）；
 *   - mtime 采样只取前 {@link WORKSPACE_PROGRESS_MAX_STAT_FILES} 条脏文件（perf 封顶）。
 */
export function readWorkspaceProgressSnapshot(
  workspacePath: string,
  options: {
    readonly gitRunner?: WorkspaceProgressGitRunner;
    readonly gitTimeoutMs?: number;
  } = {}
): WorkspaceProgressSnapshot {
  const runGit: WorkspaceProgressGitRunner =
    options.gitRunner ??
    ((args, cwd) => runGitSync(args, cwd, timeoutMs, WORKSPACE_PROGRESS_GIT_MAX_BUFFER_BYTES));
  const timeoutMs = options.gitTimeoutMs ?? WORKSPACE_PROGRESS_GIT_TIMEOUT_MS;
  let head: string | null = null;
  let dirtySignature = '';
  let dirtyMtimeMax: number | null = null;
  try {
    const rev = runGit(['rev-parse', 'HEAD'], workspacePath);
    if (rev.status === 0) {
      head = rev.stdout.trim() || null;
    }
    const status = runGit(['status', '--porcelain'], workspacePath);
    if (status.status === 0) {
      const lines = status.stdout.split('\n').filter((line) => line.trim().length > 0);
      dirtySignature = lines.slice(0, WORKSPACE_PROGRESS_MAX_DIRTY_LINES).join('\n');
      // mtime 采样：只取 `XY <path>` 形态的行（porcelain v1 的重命名行 `XY a -> b` 取 b 段）。
      let sampled = 0;
      for (const line of lines) {
        if (sampled >= WORKSPACE_PROGRESS_MAX_STAT_FILES) break;
        const file = line.length >= 3 ? line.slice(3).split(' -> ').pop() : undefined;
        if (!file || file.length === 0) continue;
        try {
          const mtime = statSync(path.join(workspacePath, file)).mtimeMs;
          if (Number.isFinite(mtime) && (dirtyMtimeMax === null || mtime > dirtyMtimeMax)) {
            dirtyMtimeMax = mtime;
          }
          sampled += 1;
        } catch {
          // 文件刚好被删（porcelain 有名、stat 没赶上）⇒ 跳过，不编造 mtime。
        }
      }
    }
  } catch {
    // 目录消失 / 盘挂了 ⇒ 按没证据处理（head=null、空签名），不抛。
  }
  return { head, dirtySignature, dirtyMtimeMax };
}

// ============================================================================
// 跨拍进展追踪器
// ============================================================================

/** 有界台账的通用淘汰（重插一次保插入序 = LRU）。 */
function evictOver<K>(map: Map<K, unknown>, max: number): void {
  while (map.size > max) {
    const oldest = map.keys().next();
    if (oldest.done === true) break;
    map.delete(oldest.value);
  }
}

export interface WorkspaceProgressTracker {
  /**
   * 问一次「这条任务的工作区自上一拍以来有没有进展」。
   *
   * @param taskId 任务号（基线台账的键）。
   * @param workspacePath 任务 worktree 绝对路径；null = 本轮没挂载工作区
   *   （git 类信号无证据——基线**不被更新**，免得「读不到」被比成「变化」；pid 信号照常）。
   * @param pid 本轮主进程 pid（活跃子进程信号用；null ⇒ 该信号按「没证据」处理）。
   */
  probe: (
    taskId: string,
    workspacePath: string | null,
    pid: number | null
  ) => WorkspaceProgressReading;
  /** 撤一条任务的基线（任务收尾时调用；不撤会被 LRU 淘汰，撤了更干净）。 */
  forget: (taskId: string) => void;
  /** 停机清账（boot stop 序列用）。 */
  clear: () => void;
}

/**
 * 造一台**跨拍比变化**的工作区进展追踪器（无状态探针 + 每任务一行的基线台账）。
 *
 * @param options.procRoot 伪 /proc 根（单测夹具；活跃子进程信号走它）。
 * @param options.gitRunner git 运行口替身（单测不碰真仓）。
 * @param options.countChildren 活跃子进程计数口替身（缺省 = 真读 /proc 表）。
 * @param options.maxEntries 基线台账条目上限（缺省 {@link WORKSPACE_PROGRESS_MAX_ENTRIES}）。
 */
export function createWorkspaceProgressTracker(options: {
  readonly procRoot?: string;
  readonly gitRunner?: WorkspaceProgressGitRunner;
  readonly gitTimeoutMs?: number;
  readonly countChildren?: ActiveChildCounter;
  readonly maxEntries?: number;
} = {}): WorkspaceProgressTracker {
  const maxEntries = Math.max(1, options.maxEntries ?? WORKSPACE_PROGRESS_MAX_ENTRIES);
  const procOptions: ProcActivityProbeOptions =
    options.procRoot === undefined ? {} : { procRoot: options.procRoot };
  const countChildren: ActiveChildCounter =
    options.countChildren ??
    ((pid: number): number | null => {
      try {
        return countActiveChildProcesses(pid, procOptions);
      } catch {
        return null;
      }
    });
  /** taskId → 上一拍快照（进展 = 本拍与它不同）。 */
  const baseline = new Map<string, WorkspaceProgressSnapshot>();

  const compare = (
    previous: WorkspaceProgressSnapshot | null,
    current: WorkspaceProgressSnapshot,
    childCount: number | null
  ): WorkspaceProgressReading => {
    const reasons: string[] = [];
    if (
      previous !== null &&
      previous.head !== null &&
      current.head !== null &&
      previous.head !== current.head
    ) {
      reasons.push(`HEAD 前移（${previous.head.slice(0, 12)} → ${current.head.slice(0, 12)}）`);
    }
    if (
      previous !== null &&
      previous.dirtySignature !== current.dirtySignature
    ) {
      reasons.push('脏状态签名变化');
    }
    if (
      previous !== null &&
      previous.dirtyMtimeMax !== null &&
      current.dirtyMtimeMax !== null &&
      current.dirtyMtimeMax > previous.dirtyMtimeMax
    ) {
      reasons.push('脏文件 mtime 前移');
    }
    // 子进程数**只作诊断留证**（@since task_1798880927734_4）——「进程还在」不是
    //   「它在产出」：它不再能把 progressed 顶成 true（事故 task_1798869883100_9
    //   就是被「1 只活子进程」把零产出、零工作区改动的运行一路续命）。
    const childNote =
      childCount !== null && childCount > 0
        ? `（诊断：主进程名下有 ${childCount} 只活子进程 —— 不作为进展证据）`
        : '';
    if (reasons.length > 0) {
      return { progressed: true, detail: reasons.join('；') + childNote, snapshot: current };
    }
    return {
      progressed: false,
      detail: 'git 三信号均无变化（或无证据）' + childNote,
      snapshot: current,
    };
  };

  return {
    probe: (taskId, workspacePath, pid) => {
      const childCount = pid === null ? null : countChildren(pid);
      // 无工作区挂载（普通聊天 / 租约缺席）⇒ git 类信号无证据：基线**不被更新**。
      //   「有活子进程」**不是**进展证据（@since task_1798880927734_4）⇒ 无工作区时
      //   一律 progressed = false（子进程数只写进 detail 做诊断留证）。
      if (workspacePath === null) {
        return {
          progressed: false,
          detail:
            childCount !== null && childCount > 0
              ? `无工作区挂载；主进程名下有 ${childCount} 只活子进程（诊断信息，不作为进展证据）`
              : '无工作区挂载；无 pid 证据（pid 未观测或零活子进程）',
          snapshot: null,
        };
      }
      const snapshot = readWorkspaceProgressSnapshot(workspacePath, {
        ...(options.gitRunner !== undefined ? { gitRunner: options.gitRunner } : {}),
        ...(options.gitTimeoutMs !== undefined ? { gitTimeoutMs: options.gitTimeoutMs } : {}),
      });
      const previous = baseline.get(taskId) ?? null;
      baseline.delete(taskId);
      baseline.set(taskId, snapshot);
      evictOver(baseline, maxEntries);
      return compare(previous, snapshot, childCount);
    },
    forget: (taskId) => {
      baseline.delete(taskId);
    },
    clear: () => {
      baseline.clear();
    },
  };
}
