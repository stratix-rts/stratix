/**
 * 文件职责：**基线（diff）范围判定**（@since v3.4，task_230 / mission_1796617749361_28）。
 *
 *   三件事：
 *     ① `parseDiffHunks` —— 把 unified diff 文本解析成行范围（纯文本解析，不依赖 git）；
 *     ② `isWithinDiff` —— 判断一条发现是否落在本次新增 / 修改行范围内；
 *     ③ `scopeToDiff` —— **只审新增 diff**：把范围外的发现剔出去。
 *
 *   行号口径：**新文件侧**行号（1 基、闭区间）。删除行不计入（不对应新文件的任何一行）。
 */
// @deprecated 2026-12-20 —— agent-platform 编排域已退役（裁决在 core service）。下线文档：docs/deprecations/agent-platform-langchain.md。禁止新增引用；删除按该文档清单执行。

import { findingRange, normalizePath } from './fingerprint';
import type { DiffHunk, ReviewFinding } from './types';

/** `+++ b/path` 行。 */
const FILE_HEADER = /^\+\+\+ (?:b\/)?(.+?)\s*$/;
/** `@@ -a,b +c,d @@` 行。 */
const HUNK_HEADER = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

/**
 * 解析 unified diff 文本 → 行范围列表。
 *
 *   纯函数；对没有 hunk 的文件 / 无法解析的片段一律跳过（不抛错）。
 */
export function parseDiffHunks(unifiedDiff: string): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  let currentFile: string | undefined;

  for (const rawLine of unifiedDiff.split(/\r?\n/)) {
    const fileMatch = FILE_HEADER.exec(rawLine);
    if (fileMatch) {
      const candidate = fileMatch[1];
      currentFile = candidate === '/dev/null' ? undefined : normalizePath(candidate);
      continue;
    }

    const hunkMatch = HUNK_HEADER.exec(rawLine);
    if (hunkMatch && currentFile) {
      const start = Number.parseInt(hunkMatch[1], 10);
      const count = hunkMatch[2] === undefined ? 1 : Number.parseInt(hunkMatch[2], 10);
      if (count <= 0) continue; // 纯删除 hunk：新文件侧没有对应行
      hunks.push({ file: currentFile, startLine: start, endLine: start + count - 1 });
    }
  }

  return hunks;
}

/** 某个文件在基线里的全部行范围。 */
export function hunksOfFile(hunks: readonly DiffHunk[], file: string): DiffHunk[] {
  const normalized = normalizePath(file);
  return hunks.filter((hunk) => normalizePath(hunk.file) === normalized);
}

/** 可参与基线判定的最小结构（原始发现与归并组都满足）。 */
export interface DiffLocatable {
  readonly file: string;
  readonly line?: number;
  readonly endLine?: number;
}

/**
 * 判断一条发现是否落在基线（本次新增 / 修改行）范围内。
 *
 *   有行号：与该文件任一行范围有重叠即算在内；
 *   无行号（文件级发现）：该文件被本次变更触及即算在内。
 */
export function isWithinDiff(target: DiffLocatable, hunks: readonly DiffHunk[]): boolean {
  const fileHunks = hunksOfFile(hunks, target.file);
  if (fileHunks.length === 0) return false;

  const range = findingRange(target);
  if (range === undefined) return true;

  return fileHunks.some((hunk) => range.start <= hunk.endLine && hunk.startLine <= range.end);
}

/**
 * **只审新增 diff**：只保留落在新增 / 修改行范围内的发现。
 *
 *   纯函数；不修改入参；保持原顺序。
 */
export function scopeToDiff(findings: readonly ReviewFinding[], diffHunks: readonly DiffHunk[]): ReviewFinding[] {
  return findings.filter((finding) => isWithinDiff(finding, diffHunks));
}
