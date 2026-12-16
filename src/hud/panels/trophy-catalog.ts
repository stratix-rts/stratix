/**
 * 战果墙（像素勋章墙）的**纯投影** —— 把既有任务结果信封折成 3~5 枚勋章。
 *
 * 定位（docs/DEMO-MODE §2 视觉冲击点 7「战果墙」的落点）：
 *   演示是真实数据的戏剧化 —— 勋章上的每个数字都来自既有批量视图的结果信封，
 *   取不到证据的勋章显式写「未记录」，**不编数、不补时间、不造 PR**。
 *
 * 数据来源：**唯一** —— 任务看板那条批量视图读口（done / failed）的结果信封。
 *   不新增第二份状态源；不读演示回放链（demo-playback / battle-report 一律不碰）。
 *
 * 诚实口径（三条硬规矩）：
 *   1. 数字只从信封里数（changes.files 的逐文件行数、verification 的计数、g2 / artifacts 的交付证据）；
 *   2. 没有证据 ⇒ 「未记录」+ 说明缺什么（不是 0）；
 *   3. 统计窗口有界（只看批量视图最近若干条），窗口大小写在面板脚注里，不假装是全量历史。
 *
 * @since task_1797441293405_14（mission_1797440649578_20 · P1 演示下一刀：战果墙）。
 */

import type { TaskResultEnvelope } from '../../app/services/task-result';

/** 勋章 id（唯一事实源：面板、图例、守卫都从这里取）。 */
export type TrophyMedalId =
  | 'changed-lines'
  | 'tests-passed'
  | 'deliveries'
  | 'green-streak'
  | 'completed-tasks';

export const TROPHY_MEDAL_IDS: readonly TrophyMedalId[] = [
  'changed-lines',
  'tests-passed',
  'deliveries',
  'green-streak',
  'completed-tasks',
];

/** 一枚勋章（值要么是数，要么明写「未记录」）。 */
export interface TrophyMedal {
  readonly id: TrophyMedalId;
  /** 中文名（正面标题）。 */
  readonly label: string;
  /** 展示值；未记录时恒为「未记录」。 */
  readonly value: string;
  /** 单位（未记录时为空串）。 */
  readonly unit: string;
  /** 是否有证据支撑这个数（false ⇒ 面板画成灰章 + 「未记录」）。 */
  readonly recorded: boolean;
  /** 口径说明（为什么是这个数 / 缺什么）。 */
  readonly note: string;
}

/** 战果墙整面墙的视图模型。 */
export interface TrophyWallModel {
  readonly medals: readonly TrophyMedal[];
  /** 统计窗口内的终态任务数（done + failed 两个批量视图的并集去重）。 */
  readonly terminalCount: number;
  readonly completedCount: number;
  readonly failedCount: number;
  /** 一条终态任务都没读到（空态：整面墙都是「未记录」）。 */
  readonly empty: boolean;
  /** 顶部一行摘要。 */
  readonly summary: string;
  /** 脚注（数据源与统计窗口口径）。 */
  readonly foot: string;
}

/** 「未记录」的统一写法（面板与守卫共用这一份字面量）。 */
export const TROPHY_UNRECORDED = '未记录';

/** 终态相位集合（批量视图可能混进在办任务 ⇒ 终态过滤在这里做一次）。 */
const TERMINAL_STATUSES: ReadonlySet<string> = new Set(['completed', 'failed', 'cancelled']);

function isTerminal(status: string): boolean {
  return TERMINAL_STATUSES.has(status);
}

/** 徽章侧的图标键（像素图见 TROPHY_ICON_GRIDS）。 */
export interface TrophyMedalDraft {
  readonly value: number;
  readonly unit: string;
  readonly recorded: boolean;
  readonly note: string;
}

/** 任务信封里可用于算「哪天」的时间（按可信度降序）。 */
function stampOf(result: TaskResultEnvelope): number | null {
  const timing = result.timing ?? null;
  const candidates = [
    result.endedAt,
    timing?.completedAt,
    result.startedAt,
    timing?.startedAt,
    result.createdAt,
    timing?.queuedAt,
  ];
  for (const value of candidates) {
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  }
  return null;
}

/** 本地自然日（YYYY-MM-DD）—— 战果墙讲的是「哪几天的战果」，按本地日归档。 */
export function trophyLocalDay(epochMs: number): string {
  const date = new Date(epochMs);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 交付证据：分支 / head commit / g2 通过 / 报告 —— 任一有 ⇒ 这条任务算「有交付证据」。 */
function hasDeliveryEvidence(result: TaskResultEnvelope): boolean {
  const workspace = result.workspace;
  if (workspace && (workspace.headCommit || workspace.wipCommit)) return true;
  if (result.g2 && result.g2.status === 'passed') return true;
  if (result.artifacts.reportPath) return true;
  return false;
}

/** 改动行数：逐文件 added / removed 合计（null 计不进去，且要说明漏了几项）。 */
function changedLinesDraft(completed: readonly TaskResultEnvelope[]): TrophyMedalDraft {
  if (completed.length === 0) {
    return { value: 0, unit: '行', recorded: false, note: '没有已完成任务（改动脉络不存在）' };
  }
  let added = 0;
  let removed = 0;
  let countedFiles = 0;
  let unknownFiles = 0;
  let declaredFiles = 0;
  let declaredKnown = false;
  for (const result of completed) {
    if (typeof result.changedFileCount === 'number') {
      declaredKnown = true;
      declaredFiles += result.changedFileCount;
    }
    for (const file of result.changes.files) {
      if (file.added === null || file.removed === null) {
        unknownFiles += 1;
        continue;
      }
      countedFiles += 1;
      added += file.added;
      removed += file.removed;
    }
  }
  if (countedFiles === 0) {
    return {
      value: 0,
      unit: '行',
      recorded: false,
      note: declaredKnown
        ? `改动文件数有记录（${declaredFiles} 个文件），但逐文件行数未记录`
        : '信封里没有逐文件行数记录',
    };
  }
  const notes = [`+${added} / -${removed}`];
  if (unknownFiles > 0) notes.push(`${unknownFiles} 项未计行（不计入总数）`);
  if (declaredKnown) notes.push(`改动文件 ${declaredFiles} 个`);
  return { value: added + removed, unit: '行', recorded: true, note: notes.join(' · ') };
}

/** 测试通过数：终态任务的验证计数合计（通过 + 失败 + 跳过）。 */
function testsPassedDraft(terminal: readonly TaskResultEnvelope[]): TrophyMedalDraft {
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let counted = 0;
  let uncounted = 0;
  for (const result of terminal) {
    const verification = result.verification;
    if (verification.passed === null && verification.failed === null) {
      uncounted += 1;
      continue;
    }
    counted += 1;
    passed += verification.passed ?? 0;
    failed += verification.failed ?? 0;
    skipped += verification.skipped ?? 0;
  }
  if (counted === 0) {
    return {
      value: 0,
      unit: '项',
      recorded: false,
      note: uncounted > 0 ? `${uncounted} 条终态任务没有测试计数记录` : '没有测试计数记录',
    };
  }
  const notes = [`失败 ${failed} 项`];
  if (skipped > 0) notes.push(`跳过 ${skipped} 项`);
  if (uncounted > 0) notes.push(`${uncounted} 条无计数`);
  return { value: passed, unit: '项', recorded: true, note: notes.join(' · ') };
}

/** 交付数：有交付证据的完成任务条数（PR 链接信封里没有 ⇒ 如实写「未记录」）。 */
function deliveriesDraft(completed: readonly TaskResultEnvelope[]): TrophyMedalDraft {
  if (completed.length === 0) {
    return { value: 0, unit: '次', recorded: false, note: '没有已完成任务（无交付可数）' };
  }
  const delivered = completed.filter(hasDeliveryEvidence).length;
  if (delivered === 0) {
    return {
      value: 0,
      unit: '次',
      recorded: false,
      note: `${completed.length} 条完成任务的信封里没有交付证据（分支 / commit / g2 / 报告均未记录）`,
    };
  }
  const notes = ['PR 链接未记录（结果信封无 PR URL 字段）'];
  const missing = completed.length - delivered;
  if (missing > 0) notes.push(`另 ${missing} 条完成任务的交付证据未记录`);
  return { value: delivered, unit: '次', recorded: true, note: notes.join(' · ') };
}

/**
 * 连续绿档天数：从最近一个有记录的本地日往前数，连续「当天任务全绿」的天数。
 *
 * 绿 = 当天的终态任务全部 completed，且没有任何一条的验证里有失败计数。
 * 取不到时间戳 ⇒ 「未记录」（不拿当前时钟补时间）。
 */
function greenStreakDraft(terminal: readonly TaskResultEnvelope[]): TrophyMedalDraft {
  const byDay = new Map<string, TaskResultEnvelope[]>();
  let stamped = 0;
  for (const result of terminal) {
    const stamp = stampOf(result);
    if (stamp === null) continue;
    stamped += 1;
    const day = trophyLocalDay(stamp);
    if (!day) continue;
    const bucket = byDay.get(day);
    if (bucket) bucket.push(result);
    else byDay.set(day, [result]);
  }
  if (stamped === 0) {
    return { value: 0, unit: '天', recorded: false, note: '终态任务没有时间戳记录（不拿当前时钟补）' };
  }
  const days = [...byDay.keys()].sort();
  const lastDay = days[days.length - 1];
  const isGreen = (day: string): boolean => {
    const bucket = byDay.get(day) ?? [];
    if (bucket.length === 0) return false;
    return bucket.every((result) =>
      result.status === 'completed' && (result.verification.failed ?? 0) === 0);
  };
  let streak = 0;
  for (let index = days.length - 1; index >= 0; index -= 1) {
    if (!isGreen(days[index])) break;
    streak += 1;
  }
  const notes = [`截至最近有记录的日期（${lastDay}）`];
  if (streak === 0) notes.push('最近有记录的那天有失败 / 异常任务');
  else if (stamped < terminal.length) notes.push(`${terminal.length - stamped} 条终态任务没有时间戳`);
  return { value: streak, unit: '天', recorded: true, note: notes.join(' · ') };
}

/** 完成任务数：终态里 completed 的条数。 */
function completedTasksDraft(terminal: readonly TaskResultEnvelope[]): TrophyMedalDraft {
  if (terminal.length === 0) {
    return { value: 0, unit: '条', recorded: false, note: '批量视图没有返回终态任务' };
  }
  const completed = terminal.filter((result) => result.status === 'completed').length;
  return {
    value: completed,
    unit: '条',
    recorded: true,
    note: `统计窗口内 ${terminal.length} 条终态任务`,
  };
}

/** 勋章定义表（顺序 = 墙面从左到右）。 */
const MEDAL_LABELS: Readonly<Record<TrophyMedalId, string>> = {
  'changed-lines': '累计改动行数',
  'tests-passed': '测试通过数',
  deliveries: '交付数',
  'green-streak': '连续绿档天数',
  'completed-tasks': '完成任务数',
};

/**
 * 把一批结果信封折成战果墙。
 *
 * @param envelopes 批量视图读回来的信封（done + failed；重复 taskId 按第一次出现的算）。
 * @param options.windowLabel 统计窗口的人话（写进脚注，告诉观众这不是全量历史）。
 */
export function resolveTrophyWall(
  envelopes: readonly TaskResultEnvelope[],
  options: { readonly windowLabel?: string } = {},
): TrophyWallModel {
  const seen = new Set<string>();
  const unique: TaskResultEnvelope[] = [];
  for (const envelope of envelopes) {
    if (!envelope.taskId || seen.has(envelope.taskId)) continue;
    seen.add(envelope.taskId);
    unique.push(envelope);
  }
  const terminal = unique.filter((result) => isTerminal(result.status));
  const completed = terminal.filter((result) => result.status === 'completed');
  const failed = terminal.filter((result) => result.status !== 'completed');

  const drafts: Record<TrophyMedalId, TrophyMedalDraft> = {
    'changed-lines': changedLinesDraft(completed),
    'tests-passed': testsPassedDraft(terminal),
    deliveries: deliveriesDraft(completed),
    'green-streak': greenStreakDraft(terminal),
    'completed-tasks': completedTasksDraft(terminal),
  };

  const medals: TrophyMedal[] = TROPHY_MEDAL_IDS.map((id) => {
    const draft = drafts[id];
    return {
      id,
      label: MEDAL_LABELS[id],
      value: draft.recorded ? String(draft.value) : TROPHY_UNRECORDED,
      unit: draft.recorded ? draft.unit : '',
      recorded: draft.recorded,
      note: draft.note,
    };
  });

  const empty = terminal.length === 0;
  const windowLabel = options.windowLabel ?? '批量视图最近若干条终态任务';
  return {
    medals,
    terminalCount: terminal.length,
    completedCount: completed.length,
    failedCount: failed.length,
    empty,
    summary: empty
      ? '批量视图没有返回终态任务结果 · 战果墙全章「未记录」（不编数）'
      : `统计窗口 ${terminal.length} 条终态任务 · ${completed.length} 完成 · ${failed.length} 失败 / 异常`,
    foot: `数据源：任务看板批量视图（done + failed）的结果信封 · 统计口径：${windowLabel}（有界窗口，不是全量历史）`,
  };
}

/**
 * 像素勋章图标（16×16 网格）。
 *
 * why 用网格而不是位图：仓库口径是「视觉全部由代码绘制，不新增位图资产」。
 * 字符含义：`.` = 空 / `a` = 主色 / `b` = 暗部 / `c` = 高光。
 */
export const TROPHY_ICON_GRIDS: Readonly<Record<TrophyMedalId, readonly string[]>> = {
  'completed-tasks': [
    '................',
    '.....######.....',
    '....########....',
    '....##....##....',
    '....##....##....',
    '....########....',
    '.....######.....',
    '......####......',
    '......####......',
    '.....######.....',
    '....########....',
    '...##########...',
    '...##.####.##...',
    '....##....##....',
    '...####..####...',
    '................',
  ],
  'tests-passed': [
    '................',
    '................',
    '..........###...',
    '.........###....',
    '.........##.....',
    '.......###......',
    '.....###........',
    '..####..........',
    '..####..........',
    '...###..........',
    '.....###........',
    '......###.......',
    '.......##.......',
    '................',
    '................',
    '................',
  ],
  deliveries: [
    '................',
    '................',
    '...##########...',
    '...##......##...',
    '...##......##...',
    '...##########...',
    '...##......##...',
    '...##......##...',
    '...##########...',
    '...##..##..##...',
    '...##..##..##...',
    '...##########...',
    '................',
    '................',
    '................',
    '................',
  ],
  'changed-lines': [
    '................',
    '..############..',
    '................',
    '..###########...',
    '................',
    '..############..',
    '................',
    '..#########.....',
    '................',
    '..##########....',
    '................',
    '..#########.....',
    '................',
    '................',
    '................',
    '................',
  ],
  'green-streak': [
    '................',
    '..........##....',
    '.........####...',
    '.........####...',
    '........####....',
    '.......######...',
    '.......######...',
    '......########..',
    '......########..',
    '.....##########.',
    '.....##########.',
    '....############',
    '....############',
    '.....##########.',
    '......########..',
    '................',
  ],
};
