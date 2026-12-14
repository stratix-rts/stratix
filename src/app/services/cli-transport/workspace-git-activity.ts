/**
 * 文件职责：**挂载任务工作区的 git 提交活性探针**（@since task_1797277180972_7）。
 *
 * 事故背景（task_1797262065908_56 / task_1797267488127_85 两单实证）：
 *   worker 在静默窗里**正常提交了成果**（git log 可证），空闲看门狗却只看输出事件
 *   —— 静默累计到 4 × 300s = 1200000ms 时按「真静默」判死 idle_timeout，
 *   把一个正在干活的 worker 连同它已交付的提交一起收尸。
 *   ⇒ 缺口：**git 提交信号不是活性信号**。
 *
 * 本文件只出**事实**（「这个 worktree 的 HEAD 与派单基点是不是同一个」）：
 *   输入：工作区绝对路径 + 派单基点提交（baseCommit）；
 *   输出：{ workspacePath, head, baseline, hasNewCommit }；
 *         探测不了（非仓库 / git 缺失 / 超时 / 目录不存在）⇒ null（= 没有活性证据）。
 *
 * 禁止事项：
 *   1. **不做裁决**（该不该豁免、该不该杀）—— 裁决归 runtime 的空闲看门狗；
 *   2. **不抛错** —— 探针是*增强*不是依赖：坏了就交 null，让看门狗回落到
 *      「真静默按时杀」的既有口径（fail closed，门禁绝不放宽）；
 *   3. **不写工作区** —— 只读（rev-parse）；不 commit / 不 checkout / 不改索引；
 *   4. **不引第三方依赖** —— 只用 Node 内置 child_process（与 proc-activity.ts 同一纪律）。
 *
 * 口径：基点与 head 比对用 **git 前缀语义**（短 sha 是长 sha 的前缀 ⇒ 同一个提交）——
 *   派单基点是完整 40 位（`git rev-parse HEAD` 落库），但前缀语义让短基点也不误判。
 *
 * @since task_1797277180972_7
 */

import { spawnSync } from 'child_process';

import type { WorkspaceGitActivityProbe, WorkspaceGitRunResult } from './transport';

/**
 * 单次 git 调用的**有界**超时（ms）。
 *
 * why 需要上界：git 卡住（NFS 挂死 / index.lock 等）时，判死裁决不能被它拖住 ——
 *   到点必须给出结论。5s：真机 `rev-parse HEAD` 在 worktree 里是毫秒级，
 *   5s 只兜极端环境；超时按「探测不到」交 null（照旧判死，绝不因探针挂掉而漏杀）。
 */
export const WORKSPACE_GIT_TIMEOUT_MS = 5_000;

/** git 输出封顶（字节）—— `rev-parse HEAD` 只回一行 sha，1 MiB 足够且防撑爆。 */
const GIT_MAX_BUFFER_BYTES = 1024 * 1024;

/** 短 sha 的**最小可信长度**（git 惯例 7 位）—— 比它短的串不许当前缀判同。 */
const MIN_SHORT_SHA_LENGTH = 7;

/**
 * 可注入的 git 运行口（单测注入替身，不碰真仓）。
 * 形状与 gateway 侧 WipGitRunner 同族：真实现用 spawnSync。
 */
export type WorkspaceGitRunner = (
  args: readonly string[],
  cwd: string
) => WorkspaceGitRunResult;

/** 真跑一次 git（有界、可降级）。 */
function runGitSync(
  args: readonly string[],
  cwd: string,
  timeoutMs: number
): WorkspaceGitRunResult {
  try {
    const result = spawnSync('git', [...args], {
      cwd,
      timeout: timeoutMs,
      maxBuffer: GIT_MAX_BUFFER_BYTES,
      windowsHide: true,
      encoding: 'utf8',
    });
    // 超时被杀时 status 为 null 且 error 非空 ⇒ 统一落成「没跑成」。
    if (result.error && result.status === null) return { status: null, stdout: '' };
    return { status: result.status, stdout: result.stdout ?? '' };
  } catch {
    // 目录不存在 / git 不在 PATH / spawn 失败 ⇒ 一律「没跑成」。
    return { status: null, stdout: '' };
  }
}

/**
 * 两个 sha 是不是**同一个提交**（git 前缀语义）。
 *
 * why 不做等值比较就完事：派单基点落库时是完整 40 位，但恢复路径 / 人工填写的基点
 *   可能是短 sha —— 等值比较会把「同一个提交」误判成「新提交」⇒ 白白豁免一次看门狗。
 *   短于 7 位的不认前缀（宁可误判成新提交，也不把两个不同的提交说成同一个）。
 *
 * why 导出：runtime 的**增量**活性判定（HEAD 相对上次观察有没有前移）要用**同一套**
 *   前缀语义 —— 口径不许两处各写一份（写两份就迟早分叉，分叉就迟早误判）。
 */
export function isSameCommit(a: string, b: string): boolean {
  if (a === b) return true;
  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  if (shorter.length < MIN_SHORT_SHA_LENGTH) return false;
  return longer.startsWith(shorter);
}

/**
 * 造一个工作区 git 提交活性探针（生产实现）。
 *
 * 口径：只读一次 `git rev-parse HEAD`（**不** diff、不列文件、不读索引）——
 *   「有没有新提交」这件事只需要 HEAD 与基点的对比，一行 sha 就够。
 */
export function createWorkspaceGitActivityProbe(
  options: { readonly gitRunner?: WorkspaceGitRunner } = {}
): WorkspaceGitActivityProbe {
  const runner =
    options.gitRunner ??
    ((args: readonly string[], cwd: string): WorkspaceGitRunResult =>
      runGitSync(args, cwd, WORKSPACE_GIT_TIMEOUT_MS));
  return (input: { readonly workspacePath: string; readonly baseline: string }) => {
    const baseline = input.baseline.trim();
    // 基点缺失 ⇒ 没有可比对的锚 ⇒ 交 null（照旧判死，不编造「没变」的结论）。
    if (baseline.length === 0) return null;
    const result = runner(['rev-parse', 'HEAD'], input.workspacePath);
    // 非零退出 = 不是仓库 / git 不可用 / 目录不存在 ⇒ 探测不了 ⇒ null。
    if (result.status !== 0) return null;
    const head = result.stdout.trim();
    if (head.length === 0) return null;
    return {
      workspacePath: input.workspacePath,
      head,
      baseline,
      hasNewCommit: !isSameCommit(head, baseline),
    };
  };
}
