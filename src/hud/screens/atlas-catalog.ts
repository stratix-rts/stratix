/**
 * @deprecated 所属页面已废弃（2026-12-08 起，下线中）：Atlas 页（src/hud/screens/atlas-screen.ts）整个下掉，
 *   见 docs/DEPRECATION-atlas.md。本文件是纯视图模型，项目抽屉（src/hud/panels/project-drawer.ts）
 *   复用 resolveAtlasViewModel —— 在它迁走之前，不要为 Atlas 页新增排序规则或展示字段。
 *
 * Atlas 全局地图的纯视图模型（task_171 / V0）。
 *
 * 输入是 core 按 Instance 分区的只读摘要，不是合并后的 WorldState。这里只负责
 * 排序、路径缩写与展示文案；进入项目仍由组件派 project.enter，归档等写操作走
 * 注入端口。文件零 DOM、零 IO、零 Phaser。
 */

import {
  summarizeAtlasUnits,
  type AtlasInstanceSummary,
  type AtlasProjection,
  type AtlasUnitSummary,
} from '../../core/project/atlas-projection';
import { scopeOf } from '../../core/project/entity-scope';
import { DEFAULT_INSTANCE_ID, type CharacterTask, type WorldState } from '../../core/types';

export const ATLAS_TITLE = '全局地图';
export const ATLAS_UNASSIGNED_TITLE = '待分配';
export const ATLAS_BRANCH_UNKNOWN = '分支未知';
export const ATLAS_PATH_UNKNOWN = '路径未知';

export type AtlasRenderMode = 'live' | 'static' | 'light';

export interface AtlasCardModel {
  readonly instanceId: string;
  readonly projectName: string;
  readonly branch: string;
  readonly path: string;
  readonly pathLabel: string;
  readonly archived: boolean;
  readonly sandbox: boolean;
  readonly units: readonly AtlasUnitSummary[];
  readonly activeTaskCount: number;
  readonly currentTaskId: string | null;
  readonly unreadNotificationCount: number;
  readonly active: boolean;
  readonly anomalyLabels: readonly string[];
  readonly enterable: boolean;
  readonly enterHint: string;
  readonly renderMode: AtlasRenderMode;
}

export interface AtlasViewModel {
  /** 默认展示的未归档项目，已按活跃任务 > 未读 > 空闲排序。 */
  readonly cards: readonly AtlasCardModel[];
  /** 仅当用户展开归档区时返回；归档项目永远排在普通项目之后。 */
  readonly archivedCards: readonly AtlasCardModel[];
  readonly archivedCount: number;
  readonly unassignedUnits: readonly AtlasUnitSummary[];
  readonly activeInstanceCount: number;
  readonly totalInstanceCount: number;
  readonly empty: boolean;
}

/** 目录缩写保留最后两段，完整路径由卡片的 title 属性兜底。 */
export function abbreviateAtlasPath(path: string): string {
  const normalized = path.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (!normalized) return ATLAS_PATH_UNKNOWN;
  if (normalized.length <= 36) return normalized;
  const parts = normalized.split('/').filter(Boolean);
  const tail = parts.slice(-2).join('/');
  return tail ? `…/${tail}` : normalized;
}

function anomalyLabels(summary: AtlasInstanceSummary): readonly string[] {
  const labels: string[] = [];
  if (summary.anomalies.directoryMissing) labels.push('目录丢失');
  if (summary.anomalies.serviceError) labels.push('服务异常');
  if (summary.anomalies.pendingApproval) labels.push('待审批');
  return labels;
}

function renderMode(summary: AtlasInstanceSummary, activeInstanceCount: number): AtlasRenderMode {
  if (activeInstanceCount > 4) return 'light';
  return summary.active ? 'live' : 'static';
}

function currentTaskIdFromState(state: WorldState | null, instanceId: string): string | null {
  const active = (state?.tasks ?? [])
    .filter((task) => scopeOf(task.instanceId) === instanceId
      && (task.status === 'queued' || task.status === 'running' || task.status === 'awaiting_approval'))
    .sort(compareTaskActivity);
  return active[active.length - 1]?.id ?? null;
}

function compareTaskActivity(a: CharacterTask, b: CharacterTask): number {
  const activity = (task: CharacterTask): number => Math.max(task.createdAt, task.startedAt ?? 0, task.endedAt ?? 0);
  return activity(a) - activity(b) || a.id.localeCompare(b.id);
}

function buildCard(
  summary: AtlasInstanceSummary,
  state: WorldState | null,
  activeInstanceCount: number,
): AtlasCardModel {
  const registered = state?.projectInstances?.find((item) => item.instanceId === summary.instanceId);
  const sandbox = registered?.sandbox === true || summary.instanceId === DEFAULT_INSTANCE_ID;
  const archived = summary.archived || registered?.archived === true;
  const enterable = !archived && !summary.directoryMissing;
  return {
    instanceId: summary.instanceId,
    projectName: summary.projectName,
    branch: summary.branch ?? ATLAS_BRANCH_UNKNOWN,
    path: summary.path,
    pathLabel: abbreviateAtlasPath(summary.path),
    archived,
    sandbox,
    units: summary.units,
    activeTaskCount: summary.activeTaskCount,
    // SQLite 投影若因名册缺行漏掉任务，仍可用 core 的活快照补齐当前地块；
    // 两边都只读，且 instance scope 口径一致，不拿别的项目任务顶替。
    currentTaskId: summary.currentTaskId ?? currentTaskIdFromState(state, summary.instanceId),
    unreadNotificationCount: summary.unreadNotificationCount,
    active: summary.active,
    anomalyLabels: anomalyLabels(summary),
    enterable,
    enterHint: archived ? '先取消归档' : summary.directoryMissing ? '目录不可达' : '',
    renderMode: renderMode(summary, activeInstanceCount),
  };
}

function rank(card: AtlasCardModel): number {
  if (card.archived) return 3;
  if (card.activeTaskCount > 0) return 0;
  if (card.unreadNotificationCount > 0) return 1;
  return 2;
}

/** SPEC 的固定排序：有活跃任务 > 有未读通知 > 空闲 > 归档。 */
export function compareAtlasCards(a: AtlasCardModel, b: AtlasCardModel): number {
  const rankDelta = rank(a) - rank(b);
  if (rankDelta !== 0) return rankDelta;
  if (a.activeTaskCount !== b.activeTaskCount) return b.activeTaskCount - a.activeTaskCount;
  if (a.unreadNotificationCount !== b.unreadNotificationCount) {
    return b.unreadNotificationCount - a.unreadNotificationCount;
  }
  const nameDelta = a.projectName.localeCompare(b.projectName);
  return nameDelta !== 0 ? nameDelta : a.instanceId.localeCompare(b.instanceId);
}

/**
 * 未归属单位只取原始 instanceId 为 null/缺省的项，不按 COALESCE 把它们塞进某个项目格。
 * 状态色仍由 core 的统一摘要函数计算，包括其角色任务带来的完成/失败态。
 */
export function resolveUnassignedAtlasUnits(state: WorldState | null): readonly AtlasUnitSummary[] {
  if (!state) return [];
  const units = state.units.filter((unit) => unit.instanceId == null);
  return summarizeAtlasUnits(units, state.tasks ?? []);
}

export function resolveAtlasViewModel(
  projection: AtlasProjection | null,
  state: WorldState | null,
  showArchived = false,
): AtlasViewModel {
  const all = (projection?.instances ?? [])
    .map((summary) => buildCard(summary, state, projection?.activeInstanceCount ?? 0))
    .sort(compareAtlasCards);
  const cards = all.filter((card) => !card.archived);
  const archived = all.filter((card) => card.archived);
  return {
    cards,
    archivedCards: showArchived ? archived : [],
    archivedCount: archived.length,
    unassignedUnits: resolveUnassignedAtlasUnits(state),
    activeInstanceCount: projection?.activeInstanceCount ?? 0,
    totalInstanceCount: all.length,
    empty: cards.length === 0,
  };
}
