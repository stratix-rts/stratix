/**
 * 文件职责：项目标记 2.0 的**数据模型**（@since task_223 / S4a）—— 把一条总览项
 *   （world 桥接层的 `ProjectOverviewItem`）翻译成「标记上每个槽位该画什么」的纯函数与常量。
 *   画图（Phaser）在 project-overview-layer（S4b）：那边只负责照着这里的模型落笔，
 *   不再自己拼文案、不再自己判「未知」。
 * 输入/输出：输入 = `ProjectOverviewItem` + 同屏上下文（活跃项目数、视口宽）；
 *   输出 = 冻结的 `ProjectMarkerModel`（屏幕像素尺寸、标题、活跃竖条、在办 / 待办胶囊、
 *   异常文案、Agent 点阵状态序列、底部行）。
 * 禁止事项：
 *   1. 不 import Phaser —— 本模块与它的单测都跑在 node 环境（testEnvironment: 'node'）；
 *   2. 不新增第二份任务状态 —— 所有数值都从 `ProjectOverviewItem` **原样**取，这里不做任何计数；
 *   3. 不把 null 洗成 0 / false —— null 一律是「未知」，文案上写「— / 未知 / 未记录」
 *      （设计稿 task_223 §2.1「0 值 / null 规则」）；0 / false 是「已知为零 / 否」，照实给。
 *      先把状态画清楚：胶囊里的「0」和「—」是两种事实，混掉就是骗人。
 */

import type { AtlasUnitStatus } from '../../core/project/atlas-projection';
import type { ProjectOverviewItem } from '../bridge/bus-adapter';

import { truncateProjectName } from './project-overview-layout';

export type ProjectMarkerForm = 'full' | 'light';

/** 卡片屏幕尺寸（像素）。full = 桌面 320×120 / 窄屏 288×104；light = 桌面 320×64 / 窄屏 288×64。 */
export const PROJECT_MARKER_SIZE: Readonly<
  Record<ProjectMarkerForm, Readonly<Record<'desktop' | 'narrow', Readonly<{ width: number; height: number }>>>>
> = Object.freeze({
  full: Object.freeze({
    desktop: Object.freeze({ width: 320, height: 120 }),
    narrow: Object.freeze({ width: 288, height: 104 }),
  }),
  light: Object.freeze({
    desktop: Object.freeze({ width: 320, height: 64 }),
    narrow: Object.freeze({ width: 288, height: 64 }),
  }),
});

/** 活跃项目数超过它 ⇒ 轻量形态（PRODUCT-atlas §4.3 阈值）。 */
export const PROJECT_MARKER_LIGHT_OVERFLOW = 4;
/** 视口宽 ≤ 它 ⇒ 窄屏尺寸。 */
export const PROJECT_MARKER_NARROW_VIEWPORT = 720;
/** 点阵最多画几个点；超出部分折成「+N」。 */
export const PROJECT_MARKER_AGENT_DOTS_MAX = 8;
/** 点阵里五型的排列优先级（在干活的和出问题的排前面）。 */
export const PROJECT_MARKER_AGENT_STATUS_ORDER: readonly AtlasUnitStatus[] = Object.freeze([
  'executing',
  'failed',
  'idle',
  'completed',
  'offline',
]);

export type ProjectMarkerMetricKey = 'activeTasks' | 'queuedTasks';

export interface ProjectMarkerMetric {
  readonly key: ProjectMarkerMetricKey;   // activeTasks = 在办（item.activeTaskCount）；queuedTasks = 待办（item.queuedTaskCount）
  readonly value: number | null;          // null = 未知
  readonly text: string;                  // 「在办 4」/「待办 2」；未知时「在办 —」/「待办 —」
}

export interface ProjectMarkerModel {
  readonly form: ProjectMarkerForm;
  readonly width: number;                 // 屏幕像素
  readonly height: number;                // 屏幕像素
  readonly title: string;                 // truncateProjectName(item.projectName, 12)
  /** 活跃竖条：true 青 / false 灰 / null 不画。= item.active */
  readonly activeStrip: boolean | null;
  /** 恒为两项：[在办, 待办] */
  readonly metrics: readonly [ProjectMarkerMetric, ProjectMarkerMetric];
  /** 异常胶囊文案；= null 表示「不画」。 */
  readonly anomaly: string | null;
  /** 点阵里每个点的单位状态（已按优先级排好、最多 8 个）；null = 不画（非当前副本，单位未知）。 */
  readonly agentStatuses: readonly AtlasUnitStatus[] | null;
  /** 单位总数超过 8 的部分（点阵后缀「+N」）；不画点阵时为 0。 */
  readonly agentOverflow: number;
  /** 当前副本但一个单位都没有 ⇒ true（画「暂无 Agent」）。 */
  readonly agentEmpty: boolean;
  /** 底部行（见下）。 */
  readonly bottomLine: string;
}

export interface ProjectMarkerContext {
  /** 同屏总览项里 `active === true` 的个数（调用方数好传进来；本函数不替调用方遍历清单）。 */
  readonly activeProjectCount: number;
  /** 视口宽（像素）。 */
  readonly viewportWidth: number;
}

/** 多项文案之间的连接符（设计稿 §2.1：多项用「·」连接；底部行沿用现状写法）。 */
const SEPARATOR = ' · ';
/** 未知值的占位（设计稿 §2.1：null → 胶囊内「—」）。 */
const UNKNOWN_PLACEHOLDER = '—';
/** 项目名截断上限（与 projectOverviewStatusLines 同口径：12 字）。 */
const TITLE_MAX_CHARACTERS = 12;

const METRIC_LABELS: Readonly<Record<ProjectMarkerMetricKey, string>> = {
  activeTasks: '在办',
  queuedTasks: '待办',
};

/** 一颗胶囊：值原样带出（null 不洗成 0），文案里 null 写成「—」。 */
function markerMetric(key: ProjectMarkerMetricKey, value: number | null): ProjectMarkerMetric {
  return Object.freeze({
    key,
    value,
    text: `${METRIC_LABELS[key]} ${value === null ? UNKNOWN_PLACEHOLDER : String(value)}`,
  });
}

/**
 * 异常胶囊文案。
 * - 当前副本（`anomalyLabels` 非 null）：分项齐全 ⇒ 逐项列出；空数组 = 已知无异常 ⇒ **不画**。
 * - 非当前副本（`anomalyLabels` 为 null）：缓存摘要只有汇总位 ⇒ 不编造分项 ——
 *   `hasAnomaly === true` 只写「异常」；`=== false` 不画（0 值不占位）；`=== null` 写「异常 未知」。
 */
function anomalyText(item: ProjectOverviewItem): string | null {
  if (item.anomalyLabels !== null) {
    return item.anomalyLabels.length > 0 ? item.anomalyLabels.join(SEPARATOR) : null;
  }
  if (item.hasAnomaly === true) return '异常';
  if (item.hasAnomaly === false) return null;
  return '异常 未知';
}

/**
 * 点阵的状态序列：按 {@link PROJECT_MARKER_AGENT_STATUS_ORDER} 的优先级分桶（同型保持原顺序），
 * 取前 `max` 个。分桶而不是 `sort`：结果不依赖排序稳定性，也不用给五型各发一个序号。
 * 单位未知（null）⇒ null（不画）；已知但为空 ⇒ 空数组（调用方据 `agentEmpty` 画「暂无 Agent」）。
 */
function agentDotStatuses(
  units: ProjectOverviewItem['units'],
  max: number,
): readonly AtlasUnitStatus[] | null {
  if (units === null) return null;
  const ordered: AtlasUnitStatus[] = [];
  for (const status of PROJECT_MARKER_AGENT_STATUS_ORDER) {
    for (const unit of units) {
      if (unit.status === status) ordered.push(status);
    }
    if (ordered.length >= max) break;
  }
  return Object.freeze(ordered.slice(0, max));
}

/**
 * 底部行 = 进入语义 + 未记录说明，中间 ` · ` 连接。
 * - 进入语义（沿用 projectOverviewStatusLines 的现状文案）：已归档 ⇒「已归档 · 不可进入」；
 *   目录丢失 ⇒「目录 丢失 · 不可进入」；否则「目录 正常 · 点击进入」。归档优先于目录丢失。
 * - 未记录说明：活跃 / 在办 / 待办 里值为 null 的那几项，按这个顺序连起来后接「未记录」；
 *   一个都不是 null ⇒ 不拼这一段。
 */
function markerBottomLine(item: ProjectOverviewItem): string {
  const segments: string[] = [];
  if (item.archived) segments.push('已归档 · 不可进入');
  else if (item.directoryMissing) segments.push('目录 丢失 · 不可进入');
  else segments.push('目录 正常 · 点击进入');

  const unrecorded: string[] = [];
  if (item.active === null) unrecorded.push('活跃');
  if (item.activeTaskCount === null) unrecorded.push('在办');
  if (item.queuedTaskCount === null) unrecorded.push('待办');
  if (unrecorded.length > 0) segments.push(`${unrecorded.join(SEPARATOR)} 未记录`);

  return segments.join(SEPARATOR);
}

/**
 * 把一条总览项翻译成项目标记 2.0 的模型（纯函数：不改入参、不读写任何 store）。
 *
 * @param item world 桥接层给画布的总览项（`projectOverviewItems` 的产物）；数值原样带入，这里不计数。
 * @param context 同屏上下文：活跃项目数决定 full / light，视口宽决定桌面 / 窄屏尺寸。
 * @returns 冻结的模型；`metrics`（元组及其两项）与 `agentStatuses` 也冻结。S4b 照着它画。
 */
export function projectMarkerModel(item: ProjectOverviewItem, context: ProjectMarkerContext): ProjectMarkerModel {
  const form: ProjectMarkerForm =
    context.activeProjectCount > PROJECT_MARKER_LIGHT_OVERFLOW ? 'light' : 'full';
  const viewport = context.viewportWidth <= PROJECT_MARKER_NARROW_VIEWPORT ? 'narrow' : 'desktop';
  const size = PROJECT_MARKER_SIZE[form][viewport];
  const units = item.units;
  const metrics = Object.freeze([
    markerMetric('activeTasks', item.activeTaskCount),
    markerMetric('queuedTasks', item.queuedTaskCount),
  ] as const);

  return Object.freeze({
    form,
    width: size.width,
    height: size.height,
    title: truncateProjectName(item.projectName, TITLE_MAX_CHARACTERS),
    activeStrip: item.active,
    metrics,
    anomaly: anomalyText(item),
    agentStatuses: agentDotStatuses(units, PROJECT_MARKER_AGENT_DOTS_MAX),
    agentOverflow: units ? Math.max(0, units.length - PROJECT_MARKER_AGENT_DOTS_MAX) : 0,
    agentEmpty: units !== null && units.length === 0,
    bottomLine: markerBottomLine(item),
  });
}
