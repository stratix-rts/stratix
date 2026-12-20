/**
 * 文件职责：**基线（diff）范围判定的测试**（@since v3.4，task_230 / mission_1796617749361_28）。
 *
 *   覆盖：unified diff 解析、只审新增 diff（scopeToDiff）、既有问题落在范围外。
 */
// @deprecated 2026-12-20 —— agent-platform 编排域已退役（裁决在 core service）。下线文档：docs/deprecations/agent-platform-langchain.md。禁止新增引用；删除按该文档清单执行。

import { isWithinDiff, parseDiffHunks, scopeToDiff } from '../index';
import type { ReviewFinding } from '../index';

const DIFF_TEXT = [
  'diff --git a/src/app/foo.ts b/src/app/foo.ts',
  'index 1111111..2222222 100644',
  '--- a/src/app/foo.ts',
  '+++ b/src/app/foo.ts',
  '@@ -10,3 +12,5 @@ export function foo() {',
  '   const a = 1;',
  '+  const b = 2;',
  '+  const c = 3;',
  '   return a;',
  ' }',
  '@@ -30,2 +34,0 @@ export function bar() {',
  '-  const d = 4;',
  ' }',
].join('\n');

function mk(file: string, line: number | undefined, category: ReviewFinding['category'] = 'bug'): ReviewFinding {
  return { reviewer: 'r', file, ...(line !== undefined ? { line } : {}), category, message: 'x' };
}

describe('审查发现治理：unified diff 解析', () => {
  it('解析出每个 hunk 的新文件侧行范围', () => {
    const hunks = parseDiffHunks(DIFF_TEXT);
    expect(hunks).toEqual([{ file: 'src/app/foo.ts', startLine: 12, endLine: 16 }]);
  });

  it('纯删除 hunk（新文件侧 0 行）不产生行范围', () => {
    const hunks = parseDiffHunks(DIFF_TEXT);
    const deletion = hunks.find((hunk) => hunk.startLine === 34);
    expect(deletion).toBeUndefined();
  });
});

describe('审查发现治理：只审新增 diff', () => {
  const hunks = parseDiffHunks(DIFF_TEXT);

  it('落在新增行范围内的发现保留', () => {
    expect(isWithinDiff(mk('src/app/foo.ts', 13), hunks)).toBe(true);
  });

  it('落在未改动行上的发现判为既有问题（范围外）', () => {
    expect(isWithinDiff(mk('src/app/foo.ts', 20), hunks)).toBe(false);
  });

  it('本次没动过的文件上的发现判为既有问题（范围外）', () => {
    expect(isWithinDiff(mk('src/app/legacy.ts', 5), hunks)).toBe(false);
  });

  it('scopeToDiff 只保留范围内的发现', () => {
    const findings = [mk('src/app/foo.ts', 13), mk('src/app/foo.ts', 20), mk('src/app/legacy.ts', 5)];
    const scoped = scopeToDiff(findings, hunks);
    expect(scoped).toHaveLength(1);
    expect(scoped[0].line).toBe(13);
  });
});
