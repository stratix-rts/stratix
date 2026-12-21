/**
 * 文件职责：**交付成形探针的生产实现**（@since task_1797817991848_18 · mission_1797817978810_17）。
 *
 * 事故背景（同日三单实证，mission_1797817978810_17）：
 *   worker 的交付 commit 已完整成形，之后的过程刷屏把输出事件数顶到预算
 *   ⇒ `admitOutputEvent` 按 `output_budget_exceeded` 杀树 ⇒ 终局 error，
 *   父会话只能走 failed 收割手工并回（交付明明已经完成）。
 *   ⇒ 缺口：**输出预算的击杀点不读交付事实** —— 预算本是过程产出的护栏，
 *      不该在交付已成形后把它翻成失败终局。
 *
 * 本文件只出**事实**（「这个 worktree 的 HEAD 相对派单基点有没有前移」）：
 *   输入：工作区绝对路径 + 派单基点提交（baseCommit）；
 *   输出：true = 已前移（交付成形）；false = 未前移（交付未成形）；null = 判不了。
 *   runtime 裁决把 null 一律按**未成形**收口（fail closed：击杀语义绝不因探针坏掉而放宽）。
 *
 * 禁止事项（与 workspace-git-activity.ts 同一纪律）：
 *   1. **不做裁决**（该不该豁免击杀、该不该停输入）—— 裁决归 runtime 的预算裁决点；
 *   2. **不抛错** —— 探针是*增强*不是依赖：坏了交 null，击杀照旧；
 *   3. **不写工作区** —— 只读（rev-parse）；不 commit / 不 checkout / 不改索引；
 *   4. **不引第三方依赖** —— 只用 Node 内置 child_process（与 proc-activity.ts 同一纪律）。
 *
 * 口径：与空闲看门狗的 git 提交活性**同一判据**（`isSameCommit` 的 git 前缀语义 ——
 *   派单基点是完整 40 位，但前缀语义让短基点也不误判）。报告落盘**不做独立判定**：
 *   交付 commit 由收尾的 WIP 快照自动把报告一并裹进（本通道收尾契约），
 *   commit 前移已覆盖「报告落盘」这一半 —— 成形判定不需要再单独检查报告文件。
 *
 * @since task_1797817991848_18
 */

import { spawnSync } from 'child_process';

import type { DeliveryFormProbe, WorkspaceGitRunResult } from './transport';
import { isSameCommit } from './workspace-git-activity';

/**
 * 单次 git 调用的**有界**超时（ms）。
 *
 * why 需要上界：预算裁决不能被卡住的 git 拖住 —— 到点必须给出结论。
 * 超时按「判不了」交 null（⇒ 按未成形 ⇒ 击杀照旧，绝不因探针挂掉而放宽门禁）。
 */
export const DELIVERY_FORM_TIMEOUT_MS = 5_000;

/** git 输出封顶（字节）—— `rev-parse HEAD` 只回一行 sha，1 MiB 足够且防撑爆。 */
const GIT_MAX_BUFFER_BYTES = 1024 * 1024;

/**
 * 可注入的 git 运行口（单测注入替身，不碰真仓）。
 * 形状与 workspace-git-activity.ts 的 WorkspaceGitRunner 同族：真实现用 spawnSync。
 */
export type DeliveryFormGitRunner = (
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
 * 造一个交付成形探针（生产实现）。
 *
 * 口径：只读一次 `git rev-parse HEAD`（**不** diff、不列文件、不读索引）——
 *   「交付是否成形」这件事只需要 HEAD 与派单基点的对比，一行 sha 就够。
 */
export function createDeliveryFormProbe(
  options: { readonly gitRunner?: DeliveryFormGitRunner } = {}
): DeliveryFormProbe {
  const runner =
    options.gitRunner ??
    ((args: readonly string[], cwd: string): WorkspaceGitRunResult =>
      runGitSync(args, cwd, DELIVERY_FORM_TIMEOUT_MS));
  return async (input: { readonly workspacePath: string; readonly baseline: string }) => {
    const baseline = input.baseline.trim();
    // 基点缺失 ⇒ 没有可比对的锚 ⇒ 判不了 ⇒ null（击杀照旧，不编造「没变」的结论）。
    if (baseline.length === 0) return null;
    const result = runner(['rev-parse', 'HEAD'], input.workspacePath);
    // 非零退出 = 不是仓库 / git 不可用 / 目录不存在 ⇒ 探测不了 ⇒ null。
    if (result.status !== 0) return null;
    const head = result.stdout.trim();
    if (head.length === 0) return null;
    return !isSameCommit(head, baseline);
  };
}
