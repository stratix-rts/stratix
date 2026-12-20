/**
 * 文件职责：**审查发现治理主流程的测试**（@since v3.4，task_230 / mission_1796617749361_28）。
 *
 *   覆盖四条硬要求：
 *     ① 投票过滤（默认 ≥2 路命中才发布）与噪音过滤（style / diagnostic 直接丢弃）；
 *     ② 分类（important / nit / pre-existing）；
 *     ③ 只审新增 diff（范围外 = 既有问题，不怪本单作者）+ 复审不重复报告；
 *     ④ 阈值可配。
 */
// @deprecated 2026-12-20 —— agent-platform 编排域已退役（裁决在 core service）。下线文档：docs/deprecations/agent-platform-langchain.md。禁止新增引用；删除按该文档清单执行。

import { triageFindings } from '../index';
import type { DiffHunk, ReviewFinding } from '../index';

const FILE = 'src/app/foo.ts';
const HUNKS: DiffHunk[] = [{ file: FILE, startLine: 40, endLine: 46 }];

function mk(
  reviewer: string,
  line: number | undefined,
  category: ReviewFinding['category'],
  message = '同一处问题',
  file = FILE
): ReviewFinding {
  return { reviewer, file, ...(line !== undefined ? { line } : {}), category, message };
}

describe('审查发现治理：投票过滤', () => {
  it('单路命中不发布', () => {
    const result = triageFindings([mk('security-reviewer', 42, 'bug')], { diffHunks: HUNKS });
    expect(result.published).toHaveLength(0);
    expect(result.dropped).toHaveLength(1);
    expect(result.dropped[0].reason).toBe('below-threshold');
  });

  it('两路命中同一指纹才发布', () => {
    const result = triageFindings(
      [mk('security-reviewer', 42, 'bug'), mk('performance-reviewer', 42, 'bug')],
      { diffHunks: HUNKS }
    );
    expect(result.published).toHaveLength(1);
    expect(result.published[0].votes).toBe(2);
  });

  it('投票阈值可配：降到 1 时单路也发布', () => {
    const result = triageFindings([mk('security-reviewer', 42, 'bug')], {
      diffHunks: HUNKS,
      voteThreshold: 1,
    });
    expect(result.published).toHaveLength(1);
  });
});

describe('审查发现治理：噪音过滤', () => {
  it('纯风格发现即使两路命中也直接丢弃，不抛给作者', () => {
    const result = triageFindings(
      [mk('best-practice-reviewer', 42, 'style'), mk('security-reviewer', 42, 'style')],
      { diffHunks: HUNKS }
    );
    expect(result.published).toHaveLength(0);
    expect(result.preExisting).toHaveLength(0);
    expect(result.dropped).toHaveLength(1);
    expect(result.dropped[0].reason).toBe('noise');
    expect(result.stats.droppedNoise).toBe(1);
  });

  it('纯诊断发现直接丢弃', () => {
    const result = triageFindings(
      [mk('best-practice-reviewer', 42, 'diagnostic'), mk('security-reviewer', 42, 'diagnostic')],
      { diffHunks: HUNKS }
    );
    expect(result.published).toHaveLength(0);
    expect(result.dropped[0].reason).toBe('noise');
  });

  it('实质缺陷不被噪音规则误伤', () => {
    const result = triageFindings(
      [mk('security-reviewer', 42, 'bug'), mk('performance-reviewer', 42, 'bug')],
      { diffHunks: HUNKS }
    );
    expect(result.published).toHaveLength(1);
  });
});

describe('审查发现治理：分类', () => {
  it('bug / security / performance 默认标 important', () => {
    const result = triageFindings(
      [
        mk('a', 41, 'bug'),
        mk('b', 41, 'bug'),
        mk('a', 42, 'security'),
        mk('b', 42, 'security'),
        mk('a', 43, 'performance'),
        mk('b', 43, 'performance'),
      ],
      { diffHunks: HUNKS }
    );
    expect(result.published).toHaveLength(3);
    expect(result.published.every((finding) => finding.classification === 'important')).toBe(true);
  });

  it('maintainability / test-gap 默认标 nit', () => {
    const result = triageFindings(
      [mk('a', 41, 'maintainability'), mk('b', 41, 'maintainability')],
      { diffHunks: HUNKS }
    );
    expect(result.published[0].classification).toBe('nit');
  });

  it('自带严重度时按严重度分类', () => {
    const critical: ReviewFinding = { ...mk('a', 41, 'maintainability'), severity: 'critical' };
    const minor: ReviewFinding = { ...mk('b', 42, 'bug'), severity: 'minor' };
    const result = triageFindings([critical, mk('b', 41, 'maintainability'), minor, mk('a', 42, 'bug')], {
      diffHunks: HUNKS,
    });
    const important = result.published.find((finding) => finding.line === 41);
    const nit = result.published.find((finding) => finding.line === 42);
    expect(important?.classification).toBe('important');
    expect(nit?.classification).toBe('nit');
  });
});

describe('审查发现治理：只审新增 diff（既有问题不怪本单作者）', () => {
  it('落在新增/修改行之外的发现判为既有问题，不进发布结论', () => {
    const result = triageFindings(
      [mk('a', 12, 'bug', '老问题', 'src/app/legacy.ts'), mk('b', 12, 'bug', '老问题', 'src/app/legacy.ts')],
      { diffHunks: HUNKS }
    );
    expect(result.published).toHaveLength(0);
    expect(result.preExisting).toHaveLength(1);
    expect(result.preExisting[0].classification).toBe('pre-existing');
  });

  it('既有问题不抛给本单作者：labeled 口径下才带标签进发布结论', () => {
    const findings = [mk('a', 12, 'bug', '老问题', 'src/app/legacy.ts'), mk('b', 12, 'bug', '老问题', 'src/app/legacy.ts')];
    const separate = triageFindings(findings, { diffHunks: HUNKS });
    const labeled = triageFindings(findings, { diffHunks: HUNKS, preExistingPolicy: 'labeled' });
    expect(separate.published).toHaveLength(0);
    expect(labeled.published).toHaveLength(1);
    expect(labeled.published[0].classification).toBe('pre-existing');
  });

  it('没有基线时不判既有问题', () => {
    const result = triageFindings([mk('a', 12, 'bug'), mk('b', 12, 'bug')]);
    expect(result.published).toHaveLength(1);
    expect(result.preExisting).toHaveLength(0);
  });
});

describe('审查发现治理：复审不重复报告', () => {
  it('上一轮已提过的同一指纹不再发布', () => {
    const previous: ReviewFinding[] = [mk('final-reviewer', 42, 'bug', '上一轮已提')];
    const result = triageFindings(
      [mk('security-reviewer', 42, 'bug'), mk('performance-reviewer', 42, 'bug')],
      { diffHunks: HUNKS, previousFindings: previous }
    );
    expect(result.published).toHaveLength(0);
    expect(result.suppressed).toHaveLength(1);
    expect(result.stats.suppressed).toBe(1);
  });

  it('上一轮没提过的仍然发布', () => {
    const result = triageFindings(
      [mk('security-reviewer', 42, 'bug'), mk('performance-reviewer', 42, 'bug')],
      { diffHunks: HUNKS, previousFindings: [mk('final-reviewer', 20, 'bug')] }
    );
    expect(result.published).toHaveLength(1);
  });
});
