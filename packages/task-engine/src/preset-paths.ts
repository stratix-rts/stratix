/**
 * 预置目录（presetPaths）的纯判定件（@since task_1798177939438_15）。
 *
 * 预置目录是合同登记的「父会话预复制进任务 worktree 的运行时依赖」（如 `.kling-home`
 * 凭据目录）：任务期间**必然被写动**，但它永不属于交付物 —— 交付枚举与集成合并
 * 两层闸门都要把它剔除。本文件是命中判定的唯一出处：目录前缀语义复用
 * `matchesPathPrefix`（段前缀包含或精确相等，与写范围审计同一把尺），不另造匹配器。
 *
 * 设计纪律：
 * - 纯函数、零 IO —— 枚举点（交付门禁）与合并面（集成管线）各自拿它过滤各自的清单；
 * - 未登记（undefined / 空数组）⇒ 原样返回、零排除 —— 未声明 presetPaths 的任务
 *   全链路行为逐字不变（零回归的关键腿）；
 * - 排除必须留痕：返回值里的 `excluded` 就是审计与合并台账的留痕来源，调用方
 *   确有排除才写键（空则不写，形状不变纪律）。
 */

import { matchesPathPrefix } from './delivery-gates';

/** 目录前缀命中：精确相等或段前缀包含（`dir` 命中 `dir`、`dir/file`、`dir/sub/file`）。 */
export function matchesPresetPath(candidate: string, presetPaths: readonly string[]): boolean {
  return presetPaths.some((prefix) => matchesPathPrefix(candidate, prefix));
}

export interface PresetPathExclusionResult {
  /** 剔除预置目录命中后保留的条目（顺序与入参一致）。 */
  readonly files: readonly string[];
  /** 确有排除时给出被剔除条目（审计/台账留痕）；零排除时为空数组。 */
  readonly excluded: readonly string[];
}

/**
 * 从文件清单里剔除预置目录命中项。
 *
 * 未登记 presetPaths ⇒ 原样返回（`excluded` 为空），调用方零分支即可获得零回归。
 */
export function excludePresetPaths(
  files: readonly string[],
  presetPaths: readonly string[] | undefined,
): PresetPathExclusionResult {
  if (!presetPaths || presetPaths.length === 0) return { files, excluded: [] };
  const kept: string[] = [];
  const excluded: string[] = [];
  for (const entry of files) {
    if (matchesPresetPath(entry, presetPaths)) excluded.push(entry);
    else kept.push(entry);
  }
  return { files: kept, excluded };
}
