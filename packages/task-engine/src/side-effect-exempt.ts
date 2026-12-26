/**
 * 已知副产物豁免路径（sideEffectExemptPaths）的纯判定件
 * （@since task_1798322048567_1 · 收尾快照副产物豁免）。
 *
 * 背景（task_1798310733147_64 实证）：验收链 pretypecheck→sync:dev-fallback 自动改写
 * `scripts/repo-split/dev-fallback-manifest.json`（worldRoot 相对形态 + sourceBlob
 * 漂移），该文件不在合同写范围 ⇒ worker 只能发 blocking 提问停机等父会话裁决
 * 「快照排除还是收录」，收尾多一轮往返。豁免声明让收尾在生成 WIP 快照/交付 diff
 * **之前**把这些路径恢复登记基点（等价 `git checkout --`），使其不进交付 diff。
 *
 * 设计纪律（照 preset-paths.ts 同款）：
 * - 纯函数、零 IO —— 命中判定只有一份（matchesSideEffectExemptPath，段前缀语义
 *   复用 matchesPathPrefix，与写范围审计 / presetPaths 同一把尺），恢复动作由
 *   收尾面（task-workspace-lifecycle-node）与枚举面（task-delivery-node）各自拿
 *   本判定件过滤各自的清单；
 * - 未登记（undefined / 空数组）⇒ 原样返回、零恢复、零排除 —— 未声明豁免、副产物
 *   出现在 diff 里 ⇒ 维持现状进快照（零回归的关键腿）；
 * - 恢复/排除必须留痕：恢复面的返回值 `restored` 与枚举面的 `excluded` 就是审计
 *   留痕来源，调用方确有动作才写键（空则不写，形状不变纪律）。
 */

import { matchesPathPrefix } from './delivery-gates';

/** 路径前缀命中：精确相等或段前缀包含（`dir` 命中 `dir`、`dir/file`、`dir/sub/file`）。 */
export function matchesSideEffectExemptPath(candidate: string, exemptPaths: readonly string[]): boolean {
  return exemptPaths.some((prefix) => matchesPathPrefix(candidate, prefix));
}

export interface SideEffectExemptSelectionResult {
  /** 命中豁免清单的条目（顺序与入参一致）。 */
  readonly hits: readonly string[];
  /** 未命中豁免清单的条目（顺序与入参一致）。 */
  readonly others: readonly string[];
}

/**
 * 按豁免清单切分文件清单。
 *
 * 未登记 sideEffectExemptPaths ⇒ 全部归 others（hits 为空），调用方零分支即可获得零回归。
 */
export function selectSideEffectExemptPaths(
  files: readonly string[],
  exemptPaths: readonly string[] | undefined,
): SideEffectExemptSelectionResult {
  if (!exemptPaths || exemptPaths.length === 0) return { hits: [], others: [...files] };
  const hits: string[] = [];
  const others: string[] = [];
  for (const entry of files) {
    if (matchesSideEffectExemptPath(entry, exemptPaths)) hits.push(entry);
    else others.push(entry);
  }
  return { hits, others };
}
