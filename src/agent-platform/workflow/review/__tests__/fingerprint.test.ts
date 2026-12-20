/**
 * 文件职责：**指纹口径与投票归并的测试**（@since v3.4，task_230 / mission_1796617749361_28）。
 *
 *   覆盖：指纹格式、路径归一化、行距窗口合并、投票按不同 reviewer 计数。
 */
// @deprecated 2026-12-20 —— agent-platform 编排域已退役（裁决在 core service）。下线文档：docs/deprecations/agent-platform-langchain.md。禁止新增引用；删除按该文档清单执行。

import { aggregateFindings, fingerprintOf, isSameIssue, normalizePath } from '../index';
import type { ReviewFinding } from '../index';

function mk(
  reviewer: string,
  file: string,
  line: number | undefined,
  category: ReviewFinding['category'],
  message = '同一处问题'
): ReviewFinding {
  return { reviewer, file, ...(line !== undefined ? { line } : {}), category, message };
}

describe('审查发现治理：指纹口径', () => {
  it('指纹 = 归一化文件 :: 类别 :: 行号', () => {
    const finding = mk('security-reviewer', 'src/app/foo.ts', 42, 'bug');
    expect(fingerprintOf(finding)).toBe('src/app/foo.ts::bug::42');
  });

  it('多行发现的指纹写作 起始-结束', () => {
    const finding: ReviewFinding = { reviewer: 'r', file: 'src/app/foo.ts', line: 42, endLine: 48, category: 'bug', message: 'x' };
    expect(fingerprintOf(finding)).toBe('src/app/foo.ts::bug::42-48');
  });

  it('无行号的文件级发现指纹写作 file', () => {
    const finding = mk('r', 'src/app/foo.ts', undefined, 'bug');
    expect(fingerprintOf(finding)).toBe('src/app/foo.ts::bug::file');
  });

  it('路径归一化：去 ./ 、去 diff 的 a/ b/ 前缀、统一分隔符', () => {
    expect(normalizePath('./src/app/foo.ts')).toBe('src/app/foo.ts');
    expect(normalizePath('b/src/app/foo.ts')).toBe('src/app/foo.ts');
    expect(normalizePath('src\\app\\foo.ts')).toBe('src/app/foo.ts');
  });
});

describe('审查发现治理：isSameIssue', () => {
  it('同文件同类、行距在窗口内 → 同一条', () => {
    expect(isSameIssue(mk('a', 'src/app/foo.ts', 42, 'bug'), mk('b', 'src/app/foo.ts', 44, 'bug'))).toBe(true);
  });

  it('类别不同 → 不同一条', () => {
    expect(isSameIssue(mk('a', 'src/app/foo.ts', 42, 'bug'), mk('b', 'src/app/foo.ts', 42, 'security'))).toBe(false);
  });

  it('行距超出窗口 → 不同一条', () => {
    expect(isSameIssue(mk('a', 'src/app/foo.ts', 40, 'bug'), mk('b', 'src/app/foo.ts', 46, 'bug'))).toBe(false);
  });
});

describe('审查发现治理：投票归并', () => {
  it('相邻行的同一缺陷合成一组，票数 = 不同 reviewer 数', () => {
    const groups = aggregateFindings([
      mk('security-reviewer', 'src/app/foo.ts', 40, 'bug'),
      mk('performance-reviewer', 'src/app/foo.ts', 41, 'bug'),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].votes).toBe(2);
    expect(groups[0].reviewers).toEqual(['performance-reviewer', 'security-reviewer']);
    expect(groups[0].sources).toHaveLength(2);
  });

  it('同一 reviewer 重复报同一条只算一票', () => {
    const groups = aggregateFindings([
      mk('security-reviewer', 'src/app/foo.ts', 42, 'bug'),
      mk('security-reviewer', 'src/app/foo.ts', 42, 'bug'),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].votes).toBe(1);
  });

  it('不同类别永远不合成一组', () => {
    const groups = aggregateFindings([
      mk('security-reviewer', 'src/app/foo.ts', 42, 'bug'),
      mk('security-reviewer', 'src/app/foo.ts', 42, 'security'),
    ]);
    expect(groups).toHaveLength(2);
  });

  it('行距超出窗口时不合并', () => {
    const groups = aggregateFindings([
      mk('security-reviewer', 'src/app/foo.ts', 40, 'bug'),
      mk('performance-reviewer', 'src/app/foo.ts', 46, 'bug'),
    ]);
    expect(groups).toHaveLength(2);
    expect(groups.every((group) => group.votes === 1)).toBe(true);
  });
});
