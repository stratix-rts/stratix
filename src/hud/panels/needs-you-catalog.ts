/**
 * 文件职责：**「需要你」收件箱的纯视图模型派生**（@since task_1796779378078_5，编组任务 mission_1796770596007_7 的 S3b-1 切片）
 *   —— 把 HTTP 读口回的一份收件箱（core 的 NeedsYouSummary + 五路数据源状态）翻译成「一颗芯片 + 一块面板」
 *   要画的全部文案：数量、标题行、逐条的等待时长、读不到的数据源说明、新鲜度。
 * 输入：NeedsYouInboxData（读口的返回）+ now。
 * 输出：NeedsYouViewModel（零 DOM、零 IO，画法在 needs-you-inbox.ts）。
 * 禁止事项：
 *   1. 触碰 DOM / 发 IO —— 本文件必须能在 node 环境单测；
 *   2. 另定义 core 的契约名（NeedsYouItem / NeedsYouSummary / NeedsYouKind / NeedsYouBlockedKind 一律 import type，
 *      契约名全仓唯一）；带 sources 的整段形状住在 gateway，HUD 不 import gateway ⇒ 这里只定义结构相同、
 *      名字不重的 NeedsYouInboxData；
 *   3. 编造数字 —— 未知时长只写「不知道等了多久」（不含任何数字）；读不到的数据源不许显示成 0
 *      （0 旁边必须说明）；出错时不出数字；
 *   4. 抛错 —— 形状不对按 error 视图出，让面板把「读不到」画出来，而不是白屏。
 *
 * 时间口径：读口回的 waitingMs 是「生成快照那一刻」的等待时长。视图按 now 往前推：
 *   等待时长(now) = waitingMs + max(0, now − generatedAt)（= now − since；since 是实体上已有的时间戳，不另编）。
 *   时钟回拨（now 早于 generatedAt）不倒扣。
 */

import type {
  NeedsYouBlockedKind,
  NeedsYouItem,
  NeedsYouKind,
  NeedsYouSummary,
} from '../../core/needs-you';

// ============================================================================
// 读口形状（与 gateway 的 needs_you 段结构相同；HUD 不 import gateway，故在此另名定义）
// ============================================================================

/** 一路数据源的状态：available = 读到了；not_available / unavailable = 读不到（带原因）。 */
export type NeedsYouSourceView =
  | { readonly status: 'available' }
  | { readonly status: 'not_available' | 'unavailable'; readonly reason: string };

/** 五路数据源逐路的在不在。world_state 恒 available（它就是本次调用的那份世界态）。 */
export interface NeedsYouInboxSources {
  readonly world_state: { readonly status: 'available' };
  readonly requirement_gates: NeedsYouSourceView;
  readonly eval_loops: NeedsYouSourceView;
  readonly atlas_segments: NeedsYouSourceView;
  /** 未并回交付一路的数据源（@since task_1797175679268_3）：任务结果读口 + 交付血统探针。 */
  readonly task_results: NeedsYouSourceView;
}

/** HTTP 读口回的整段（= core 的 NeedsYouSummary + sources）。 */
export interface NeedsYouInboxData extends NeedsYouSummary {
  readonly sources: NeedsYouInboxSources;
}

/** 读口：按副本 id 读一份收件箱；读不到就 reject（原因进 error message）。 */
export interface NeedsYouReadPort {
  read(instanceId: string): Promise<NeedsYouInboxData>;
}

// ============================================================================
// 词表（冻结：改文案只改这里）
// ============================================================================

/** 七类事项的人读名（task_question：SAC B04 追加；unmerged_delivery：task_1797175679268_3 追加）。 */
export const NEEDS_YOU_KIND_LABELS: Readonly<Record<NeedsYouKind, string>> = {
  task_approval: '任务待批准',
  mission_confirm: '编组待确认',
  requirement_gate: '需求门没过',
  eval_loop: '自循环等确认',
  atlas_block: '地图段被挡',
  task_question: '任务提问待回答',
  unmerged_delivery: '未并回交付',
};

/** 三种阻塞类型的人读名。 */
export const NEEDS_YOU_BLOCKED_KIND_LABELS: Readonly<Record<NeedsYouBlockedKind, string>> = {
  approval: '等批准',
  question: '等回答',
  decision: '等裁决',
};

type NeedsYouSourceKey = keyof NeedsYouInboxSources;

/** 数据源的人读名。 */
export const NEEDS_YOU_SOURCE_LABELS: Readonly<Record<NeedsYouSourceKey, string>> = {
  world_state: '世界态',
  requirement_gates: '需求门',
  eval_loops: '自循环',
  atlas_segments: '地图段',
  task_results: '任务结果',
};

/** 类别的固定顺序（计数行与计数和都按它走）。 */
const NEEDS_YOU_KIND_ORDER: readonly NeedsYouKind[] = [
  'task_approval',
  'mission_confirm',
  'requirement_gate',
  'eval_loop',
  'atlas_block',
  'task_question',
  'unmerged_delivery',
];

/** 数据源的固定顺序（说明行按它排）。 */
const NEEDS_YOU_SOURCE_ORDER: readonly NeedsYouSourceKey[] = [
  'world_state',
  'requirement_gates',
  'eval_loops',
  'atlas_segments',
  'task_results',
];

/** 未知时长的原文 —— 不含任何数字。 */
export const NEEDS_YOU_AGE_UNKNOWN_LABEL = '不知道等了多久';

/** 分组说明：两组都有时画在中间。 */
export const NEEDS_YOU_UNKNOWN_GROUP_LABEL = '以下不知道等了多久';

/** 空态两句话。 */
export const NEEDS_YOU_EMPTY_HEADLINE = '现在没有事等你';
export const NEEDS_YOU_EMPTY_DEGRADED_HEADLINE = '现在没有读到任何等待项';

/** count 为 0 但有数据源读不到时追加的一句。 */
export const NEEDS_YOU_ZERO_DISCLAIMER = '所以这里的 0 不代表没有事等你';

/** error 视图：读口没说明原因时的占位。 */
export const NEEDS_YOU_NO_REASON = '没有说明原因';

/** error 视图：数据源读不到却没给原因时的占位。 */
export const NEEDS_YOU_SOURCE_NO_REASON = '没有说明原因';

/** 形状不对时的统一说法。 */
export const NEEDS_YOU_SHAPE_ERROR_MESSAGE = '返回的数据形状不对';

/** error 且带 last 时新鲜度文案的前缀。 */
export const NEEDS_YOU_LAST_OK_PREFIX = '上次成功 · ';

/** error 且从没成功读到过时的新鲜度文案（不含数字）。 */
export const NEEDS_YOU_NEVER_READ_LABEL = '还没有成功读到过';

/** 条目的 action 缺失 / 没给工具名时的处理文案 —— 不编一个工具出来。 */
export const NEEDS_YOU_ACTION_UNKNOWN = '处理方式读不到';

/** 超过这个时长没再生成过快照就算「可能过期」。 */
export const NEEDS_YOU_STALE_AFTER_MS = 60_000;

// ============================================================================
// 渲染用模型
// ============================================================================

/** 一条待办的画法数据。 */
export interface NeedsYouItemView {
  readonly id: string;
  readonly blockedKindLabel: string;
  readonly kindLabel: string;
  readonly title: string;
  readonly detail: string;
  /** `处理：<tool> <key=value …>`（只读提示，不是按钮也不是链接）。 */
  readonly actionText: string;
  /** 有时长：`等了 …`；未知：恰好「不知道等了多久」。 */
  readonly waitingLabel: string;
  readonly ageUnknown: boolean;
}

/** 四态：有 / 没有 / 没读到（有数据源读不到）/ 读不到。 */
export type NeedsYouViewState = 'ready' | 'empty' | 'empty-degraded' | 'error';

/** 新鲜度。 */
export interface NeedsYouFreshness {
  /**
   * 生成这份快照的时刻（ms）。从没成功读到过时是 NaN —— 那不是时间，
   * 调用方不得拿它当时间用（要显示就显示 label）。
   */
  readonly generatedAt: number;
  readonly label: string;
  readonly stale: boolean;
}

export interface NeedsYouViewModel {
  readonly state: NeedsYouViewState;
  /** ready / empty 系 = counts 五类之和（全量）；error = null。 */
  readonly count: number | null;
  readonly headline: string;
  /** 只列非零的类；没有非零的类 = null。 */
  readonly kindCountsLine: string | null;
  /** 有时长的条目，服务端顺序原样。 */
  readonly timed: readonly NeedsYouItemView[];
  /** 不知道等了多久的条目，服务端顺序原样。 */
  readonly unknownAge: readonly NeedsYouItemView[];
  /** 每一个读不到的数据源一行；empty-degraded 末尾多一句关于 0 的说明。 */
  readonly sourceNotes: readonly string[];
  /** 有隐藏项时 = `显示 N / 共 M 项`，否则 null。 */
  readonly truncatedLine: string | null;
  readonly freshness: NeedsYouFreshness;
  /** 渲染判重签名：同数据同 now 相等。 */
  readonly signature: string;
}

// ============================================================================
// 小工具
// ============================================================================

const MS_PER_SECOND = 1000;
const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;
const SECONDS_PER_MINUTE = 60;

/** 当成对象读：null / 非对象 ⇒ 空对象。 */
function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

/** 非空字符串 ⇒ 原串；其余 ⇒ undefined。 */
function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

/** 有限数 ⇒ 原值；其余（NaN / Infinity / 非数 / 缺省）⇒ null。 */
function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** 词表查表；没见过的取值原样带出，不猜。 */
function labelOf(labels: Readonly<Record<string, string>>, raw: unknown): string {
  if (typeof raw === 'string') return labels[raw] ?? raw;
  return raw === undefined || raw === null ? '' : String(raw);
}

// ============================================================================
// 文案格式化
// ============================================================================

/**
 * 等待时长：null / 非有限数 ⇒ 恰好「不知道等了多久」（不含任何数字）。
 * 负数按 0；向下取整；不足 1 分钟写秒，不足 1 小时写分，不足 1 天写「H 小时 M 分」（M 为 0 省掉），
 * 否则「D 天 H 小时」（H 为 0 省掉）。
 */
export function formatWaitingMs(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return NEEDS_YOU_AGE_UNKNOWN_LABEL;
  const waited = Math.max(0, ms);
  if (waited < MS_PER_MINUTE) return `等了 ${Math.floor(waited / MS_PER_SECOND)} 秒`;
  if (waited < MS_PER_HOUR) return `等了 ${Math.floor(waited / MS_PER_MINUTE)} 分`;
  if (waited < MS_PER_DAY) {
    const hours = Math.floor(waited / MS_PER_HOUR);
    const minutes = Math.floor((waited % MS_PER_HOUR) / MS_PER_MINUTE);
    return minutes === 0 ? `等了 ${hours} 小时` : `等了 ${hours} 小时 ${minutes} 分`;
  }
  const days = Math.floor(waited / MS_PER_DAY);
  const hours = Math.floor((waited % MS_PER_DAY) / MS_PER_HOUR);
  return hours === 0 ? `等了 ${days} 天` : `等了 ${days} 天 ${hours} 小时`;
}

/** 钟点：本地时间 HH:MM:SS（固定零填充，输出不随 ICU / 时区格式漂移）；不是时间 ⇒ `--:--:--`。 */
export function formatNeedsYouClock(ms: number): string {
  if (!Number.isFinite(ms)) return '--:--:--';
  const date = new Date(ms);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * 新鲜度：`生成于 HH:MM:SS（N 秒前 / N 分前）`；距生成超过 NEEDS_YOU_STALE_AFTER_MS ⇒ stale 且以
 * 「数据可能过期 · 」开头。生成时刻比现在还晚（时钟回拨）按 0 秒前算。
 */
export function formatFreshness(generatedAt: number, now: number): { readonly label: string; readonly stale: boolean } {
  const elapsed = now - generatedAt;
  if (!Number.isFinite(elapsed)) {
    return { label: `数据可能过期 · 生成于 ${formatNeedsYouClock(generatedAt)}（不知道多久以前）`, stale: true };
  }
  const age = Math.max(0, elapsed);
  const stale = age > NEEDS_YOU_STALE_AFTER_MS;
  const seconds = Math.floor(age / MS_PER_SECOND);
  const ago = seconds < SECONDS_PER_MINUTE ? `${seconds} 秒前` : `${Math.floor(age / MS_PER_MINUTE)} 分前`;
  return {
    label: `${stale ? '数据可能过期 · ' : ''}生成于 ${formatNeedsYouClock(generatedAt)}（${ago}）`,
    stale,
  };
}

// ============================================================================
// 形状检查（形状不对就是错，不抛）
// ============================================================================

/**
 * 整段形状对不对。判据：是一个对象；items 是数组；counts 五个键都在且都是非负的有限数；
 * generatedAt 是有限数；sources 是对象。逐条条目与逐路数据源的字段在这里不逐个查 ——
 * 下面读它们时逐字段防御，读不到的就按「读不到」画。
 */
function shapeOk(data: unknown): data is NeedsYouInboxData {
  const record = asRecord(data);
  if (!Array.isArray(record.items)) return false;
  const counts = asRecord(record.counts);
  for (const kind of NEEDS_YOU_KIND_ORDER) {
    const value = counts[kind];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return false;
  }
  if (finiteOrNull(record.generatedAt) === null) return false;
  return typeof record.sources === 'object' && record.sources !== null;
}

/** 读不到的数据源（按固定顺序）。 */
interface UnreadableSource {
  readonly key: NeedsYouSourceKey;
  readonly reason: string;
}

function unreadableSources(sources: unknown): UnreadableSource[] {
  const record = asRecord(sources);
  const out: UnreadableSource[] = [];
  for (const key of NEEDS_YOU_SOURCE_ORDER) {
    const entry = asRecord(record[key]);
    if (entry.status === 'available') continue;
    out.push({ key, reason: textOf(entry.reason) ?? NEEDS_YOU_SOURCE_NO_REASON });
  }
  return out;
}

const sourceNoteOf = (source: UnreadableSource): string =>
  `读不到：${NEEDS_YOU_SOURCE_LABELS[source.key]}（${source.reason}）`;

// ============================================================================
// 派生
// ============================================================================

/** 一条待办 ⇒ 画法数据。ageAt 把快照时刻的等待时长推到 now。 */
function toItemView(raw: NeedsYouItem, ageAt: (ms: number | null) => number | null): NeedsYouItemView {
  const record = asRecord(raw);
  const id = textOf(record.id) ?? '';
  const action = asRecord(record.action);
  const args = asRecord(action.args);
  const argsText = Object.entries(args)
    .map(([key, value]) => `${key}=${String(value)}`)
    .join(' ');
  const tool = textOf(action.tool);
  const waiting = ageAt(finiteOrNull(record.waitingMs));
  // 标了未知、或者算不出有限时长的，一律按未知画：不挑一个数字糊弄。
  const ageUnknown = waiting === null || record.ageUnknown === true;
  return {
    id,
    blockedKindLabel: labelOf(NEEDS_YOU_BLOCKED_KIND_LABELS, record.blockedKind),
    kindLabel: labelOf(NEEDS_YOU_KIND_LABELS, record.kind),
    title: textOf(record.title) ?? id,
    detail: typeof record.detail === 'string' ? record.detail : '',
    actionText: tool === undefined ? NEEDS_YOU_ACTION_UNKNOWN : `处理：${tool}${argsText === '' ? '' : ` ${argsText}`}`,
    waitingLabel: formatWaitingMs(ageUnknown ? null : waiting),
    ageUnknown,
  };
}

function freshnessOf(generatedAt: number, now: number, prefix: string): NeedsYouFreshness {
  const fresh = formatFreshness(generatedAt, now);
  return { generatedAt, label: `${prefix}${fresh.label}`, stale: fresh.stale };
}

function signatureOf(
  state: NeedsYouViewState,
  count: number | null,
  headline: string,
  kindCountsLine: string | null,
  entries: readonly NeedsYouItemView[],
  sourceNotes: readonly string[],
  truncatedLine: string | null,
  stale: boolean,
): string {
  return JSON.stringify([
    state,
    count,
    headline,
    kindCountsLine,
    entries.map((entry) => [
      entry.id,
      entry.waitingLabel,
      entry.blockedKindLabel,
      entry.kindLabel,
      entry.title,
      entry.detail,
      entry.actionText,
      entry.ageUnknown,
    ]),
    sourceNotes,
    truncatedLine,
    stale,
  ]);
}

/** 把一份收件箱快照翻成视图模型。形状不对 ⇒ 按「返回的数据形状不对」出 error 视图，不抛。 */
export function buildNeedsYouViewModel(data: NeedsYouInboxData, options: { now: number }): NeedsYouViewModel {
  if (!shapeOk(data)) return buildNeedsYouError(NEEDS_YOU_SHAPE_ERROR_MESSAGE, null, options);

  const now = options.now;
  const generatedAt = data.generatedAt;
  const elapsed = now > generatedAt ? now - generatedAt : 0;
  const ageAt = (ms: number | null): number | null => (ms === null ? null : ms + elapsed);

  const timed: NeedsYouItemView[] = [];
  const unknownAge: NeedsYouItemView[] = [];
  for (const raw of data.items) {
    const view = toItemView(raw, ageAt);
    if (view.ageUnknown) unknownAge.push(view);
    else timed.push(view);
  }

  const count = NEEDS_YOU_KIND_ORDER.reduce((sum, kind) => sum + data.counts[kind], 0);
  const unreadable = unreadableSources(data.sources);
  const sourceNotes = unreadable.map(sourceNoteOf);
  const state: NeedsYouViewState = count > 0 ? 'ready' : unreadable.length === 0 ? 'empty' : 'empty-degraded';
  if (state === 'empty-degraded') sourceNotes.push(NEEDS_YOU_ZERO_DISCLAIMER);

  const kindParts = NEEDS_YOU_KIND_ORDER.filter((kind) => data.counts[kind] > 0);
  const kindCountsLine =
    kindParts.length === 0 ? null : kindParts.map((kind) => `${NEEDS_YOU_KIND_LABELS[kind]} ${data.counts[kind]}`).join(' · ');

  const shown = timed.length + unknownAge.length;
  const hidden = count - shown;
  const truncatedLine = hidden > 0 ? `显示 ${shown} / 共 ${count} 项` : null;

  let headline: string;
  if (state === 'ready') {
    const oldest = ageAt(finiteOrNull(data.oldestWaitingMs));
    headline = oldest === null ? `${count} 项` : `${count} 项 · 最久 ${formatWaitingMs(oldest)}`;
  } else {
    headline = state === 'empty' ? NEEDS_YOU_EMPTY_HEADLINE : NEEDS_YOU_EMPTY_DEGRADED_HEADLINE;
  }

  const freshness = freshnessOf(generatedAt, now, '');

  return {
    state,
    count,
    headline,
    kindCountsLine,
    timed,
    unknownAge,
    sourceNotes,
    truncatedLine,
    freshness,
    signature: signatureOf(state, count, headline, kindCountsLine, [...timed, ...unknownAge], sourceNotes, truncatedLine, freshness.stale),
  };
}

/**
 * 读失败时的视图：数量不出数字、条目不列出，只说明读不到什么、上一次成功是什么时候。
 * `last` 是上一次成功读到的整段（用来给出「上次成功」的时刻与仍读不到的数据源说明）。
 */
export function buildNeedsYouError(message: string, last: NeedsYouInboxData | null, options: { now: number }): NeedsYouViewModel {
  const headline = `读不到：${textOf(message) ?? NEEDS_YOU_NO_REASON}`;
  const lastOk = shapeOk(last) ? last : null;
  // 没有「上次成功」就不编数据源说明：什么都没读到，不等于五路都读不到。
  const sourceNotes = lastOk === null ? [] : unreadableSources(lastOk.sources).map(sourceNoteOf);
  const freshness =
    lastOk === null
      ? { generatedAt: Number.NaN, label: NEEDS_YOU_NEVER_READ_LABEL, stale: true }
      : freshnessOf(lastOk.generatedAt, options.now, NEEDS_YOU_LAST_OK_PREFIX);

  return {
    state: 'error',
    count: null,
    headline,
    kindCountsLine: null,
    timed: [],
    unknownAge: [],
    sourceNotes,
    truncatedLine: null,
    freshness,
    signature: signatureOf('error', null, headline, null, [], sourceNotes, null, freshness.stale),
  };
}
