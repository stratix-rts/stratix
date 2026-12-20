/**
 * 文件职责：**审查发现的指纹与投票归并**（@since v3.4，task_230 / mission_1796617749361_28）。
 *
 *   指纹口径（`docs/REVIEW-TRIAGE.md` §2 有完整说明）：
 *     `归一化文件路径 :: 类别 :: 行号`（多行发现写作 `起始-结束`；无行号写 `file`）。
 *   归并口径：先按「文件 + 类别」分桶，桶内按行号排序后**按行距窗口**聚簇 ——
 *     同一处缺陷被不同 reviewer 报在相邻几行时算同一条（投票合并），避免「同类一次修」被拆成多条。
 *
 *   投票口径：一张票 = **一个不同的 reviewer**。同一 reviewer 重复报同一条不重复计票。
 */
// @deprecated 2026-12-20 —— agent-platform 编排域已退役（裁决在 core service）。下线文档：docs/deprecations/agent-platform-langchain.md。禁止新增引用；删除按该文档清单执行。

import type { ReviewFinding, TriageFinding } from './types';

/** 默认投票阈值：至少 2 路 reviewer 命中。 */
export const DEFAULT_VOTE_THRESHOLD = 2;

/** 默认行距窗口：同文件同类、行距不超过 2 行算同一条。 */
export const DEFAULT_LINE_TOLERANCE = 2;

/** 归一化文件路径：统一 posix 分隔、去掉 `./` 与 diff 的 `a/` `b/` 前缀。 */
export function normalizePath(file: string): string {
  let normalized = file.replace(/\\/g, '/').trim();
  while (normalized.startsWith('./')) {
    normalized = normalized.slice(2);
  }
  if (normalized.startsWith('a/') || normalized.startsWith('b/')) {
    normalized = normalized.slice(2);
  }
  return normalized;
}

/** 发现涉及的行区间（缺行号时返回 undefined —— 文件级发现）。 */
export function findingRange(finding: Pick<ReviewFinding, 'line' | 'endLine'>): { start: number; end: number } | undefined {
  if (finding.line === undefined) return undefined;
  const start = finding.line;
  const end = finding.endLine !== undefined && finding.endLine > finding.line ? finding.endLine : start;
  return { start, end };
}

/**
 * 单条发现的**严格指纹**（不做行距合并）。
 *
 *   例：`src/app/foo.ts::bug::42`、`src/app/foo.ts::bug::42-48`、`src/app/foo.ts::bug::file`
 */
export function fingerprintOf(finding: ReviewFinding): string {
  const file = normalizePath(finding.file);
  const range = findingRange(finding);
  const lineKey = range === undefined ? 'file' : range.end > range.start ? `${range.start}-${range.end}` : `${range.start}`;
  return `${file}::${finding.category}::${lineKey}`;
}

/**
 * 两条发现是否指向**同一条**问题。
 *
 *   判定：文件相同 + 类别相同 + 行距不超过窗口。两边都无行号时只能靠严格指纹相等。
 */
export function isSameIssue(a: ReviewFinding, b: ReviewFinding, lineTolerance: number = DEFAULT_LINE_TOLERANCE): boolean {
  if (normalizePath(a.file) !== normalizePath(b.file)) return false;
  if (a.category !== b.category) return false;

  const rangeA = findingRange(a);
  const rangeB = findingRange(b);
  if (rangeA === undefined || rangeB === undefined) {
    // 文件级发现：没有行号可比，只认严格指纹相等（否则会把整文件的问题糊成一条）。
    return fingerprintOf(a) === fingerprintOf(b);
  }

  const distance =
    rangeB.start > rangeA.end ? rangeB.start - rangeA.end : rangeA.start > rangeB.end ? rangeA.start - rangeB.end : 0;
  return distance <= lineTolerance;
}

/** 归并出来的一组发现（同一指纹的候选）。 */
export interface FindingGroup {
  /** 组的规范指纹（取组内最小起始行）。 */
  readonly fingerprint: string;
  readonly category: ReviewFinding['category'];
  readonly file: string;
  readonly line?: number;
  readonly endLine?: number;
  /** 组内规范消息（取严重度最高者，无严重度时取首条）。 */
  readonly message: string;
  /** 组内规范严重度（取最高者）。 */
  readonly severity?: ReviewFinding['severity'];
  /** 投票数 —— 不同 reviewer 的数量。 */
  readonly votes: number;
  /** 参与投票的 reviewer id（去重、升序）。 */
  readonly reviewers: readonly string[];
  /** 组内全部原始发现。 */
  readonly sources: readonly ReviewFinding[];
}

const SEVERITY_ORDER: readonly ReviewFinding['severity'][] = ['nit', 'minor', 'major', 'critical'];

function severityRank(severity: ReviewFinding['severity'] | undefined): number {
  if (severity === undefined) return -1;
  return SEVERITY_ORDER.indexOf(severity);
}

/**
 * 把多路 reviewer 的发现按指纹聚簇成组。
 *
 *   纯函数；不修改入参；返回顺序稳定（按文件、起始行、类别排序）。
 */
export function aggregateFindings(
  findings: readonly ReviewFinding[],
  lineTolerance: number = DEFAULT_LINE_TOLERANCE
): FindingGroup[] {
  const tolerance = Math.max(0, lineTolerance);

  // ① 先按「文件 + 类别」分桶 —— 不同类别永远不会被合成一条。
  const buckets = new Map<string, ReviewFinding[]>();
  for (const finding of findings) {
    const key = `${normalizePath(finding.file)}::${finding.category}`;
    const bucket = buckets.get(key);
    if (bucket) {
      bucket.push(finding);
    } else {
      buckets.set(key, [finding]);
    }
  }

  const groups: FindingGroup[] = [];

  for (const bucket of buckets.values()) {
    // ② 桶内按行号排序（无行号的排最后），再按行距窗口聚簇。
    const sorted = [...bucket].sort((a, b) => {
      const rangeA = findingRange(a);
      const rangeB = findingRange(b);
      if (rangeA === undefined && rangeB === undefined) return 0;
      if (rangeA === undefined) return 1;
      if (rangeB === undefined) return -1;
      return rangeA.start - rangeB.start;
    });

    let current: ReviewFinding[] = [];
    let currentEnd = Number.NEGATIVE_INFINITY;

    const flush = (): void => {
      if (current.length > 0) {
        groups.push(buildGroup(current));
        current = [];
        currentEnd = Number.NEGATIVE_INFINITY;
      }
    };

    for (const finding of sorted) {
      const range = findingRange(finding);
      if (range === undefined) {
        // 文件级发现：自成一条（不与行级发现合并）。
        flush();
        current = [finding];
        flush();
        continue;
      }
      if (current.length > 0 && range.start - currentEnd > tolerance) {
        flush();
      }
      current.push(finding);
      currentEnd = Math.max(currentEnd, range.end);
    }
    flush();
  }

  return groups.sort((a, b) => {
    if (a.file !== b.file) return a.file < b.file ? -1 : 1;
    const lineA = a.line ?? Number.MAX_SAFE_INTEGER;
    const lineB = b.line ?? Number.MAX_SAFE_INTEGER;
    if (lineA !== lineB) return lineA - lineB;
    return a.category < b.category ? -1 : a.category > b.category ? 1 : 0;
  });
}

/** 用一组原始发现造一个归并组。 */
function buildGroup(sources: ReviewFinding[]): FindingGroup {
  const ranges = sources
    .map((source) => findingRange(source))
    .filter((range): range is { start: number; end: number } => range !== undefined);

  const line = ranges.length > 0 ? Math.min(...ranges.map((range) => range.start)) : undefined;
  const endLine = ranges.length > 0 ? Math.max(...ranges.map((range) => range.end)) : undefined;

  const best = [...sources].sort((a, b) => severityRank(b.severity) - severityRank(a.severity))[0];
  const severity = sources.reduce<ReviewFinding['severity'] | undefined>((acc, source) => {
    if (severityRank(source.severity) > severityRank(acc)) return source.severity;
    return acc;
  }, undefined);

  const reviewers = Array.from(new Set(sources.map((source) => source.reviewer))).sort();

  const canonical: ReviewFinding = {
    reviewer: best.reviewer,
    file: normalizePath(sources[0].file),
    ...(line !== undefined ? { line } : {}),
    ...(endLine !== undefined && endLine !== line ? { endLine } : {}),
    category: sources[0].category,
    message: best.message,
    ...(severity !== undefined ? { severity } : {}),
  };

  return {
    fingerprint: fingerprintOf(canonical),
    category: sources[0].category,
    file: normalizePath(sources[0].file),
    ...(line !== undefined ? { line } : {}),
    ...(endLine !== undefined && endLine !== line ? { endLine } : {}),
    message: best.message,
    ...(severity !== undefined ? { severity } : {}),
    votes: reviewers.length,
    reviewers,
    sources: [...sources],
  };
}

/** 把归并组转成对外的结论对象（分类由调用方给）。 */
export function groupToFinding(group: FindingGroup, classification: TriageFinding['classification']): TriageFinding {
  return {
    fingerprint: group.fingerprint,
    classification,
    category: group.category,
    file: group.file,
    ...(group.line !== undefined ? { line: group.line } : {}),
    ...(group.endLine !== undefined ? { endLine: group.endLine } : {}),
    message: group.message,
    ...(group.severity !== undefined ? { severity: group.severity } : {}),
    votes: group.votes,
    reviewers: group.reviewers,
    sources: group.sources,
  };
}
