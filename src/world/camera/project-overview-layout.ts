import type { Bounds } from '../../core/types';
import { STAGE_METRICS } from '../theme';

export interface ProjectOverviewLayoutInput {
  readonly instanceId: string;
  readonly projectName: string;
}

export interface ProjectOverviewLayout<T extends ProjectOverviewLayoutInput> {
  readonly item: T;
  readonly displayName: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
}

/** 卡片上限（@since task_223 / S4b）：让调用方按**别的单位**排版 —— 项目标记 2.0 用屏幕像素
 *  （卡片屏幕尺寸恒定），缺省的世界像素口径（640 / 200）保持不动。 */
export interface ProjectOverviewLayoutOptions {
  /** 卡片最大宽 / 高（与 bounds 同一单位）。缺省 = 既有 640 / 200（现状零影响）。 */
  readonly maxCardWidth?: number;
  readonly maxCardHeight?: number;
}

const MAX_CARD_WIDTH = 640;
const MAX_CARD_HEIGHT = 200;
const MAX_GAP = STAGE_METRICS.gapPx * 4;
const MAX_MARGIN = STAGE_METRICS.gapPx * 4;
const MAX_NAME_CHARACTERS = 12;

/** 一张卡片的上限（同一单位）。 */
interface MaxCard {
  readonly width: number;
  readonly height: number;
}

interface GridCandidate {
  readonly columns: number;
  readonly rows: number;
  readonly gap: number;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function truncateProjectName(name: string, maxCharacters = MAX_NAME_CHARACTERS): string {
  const normalized = name.trim() || '未命名项目';
  const limit = Math.max(1, Math.floor(maxCharacters));
  const characters = Array.from(normalized);
  return characters.length <= limit ? normalized : `${characters.slice(0, Math.max(1, limit - 1)).join('')}…`;
}

/** 上限只在是有限正数时才被采用，否则回落到既有常量（NaN / 0 / 负数 / undefined 一律不当上限）。 */
function resolveLimit(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

function gridCandidate(
  count: number,
  columns: number,
  bounds: Bounds,
  margin: number,
  maxCard: MaxCard,
): GridCandidate {
  const rows = Math.ceil(count / columns);
  const usableWidth = bounds.width - margin * 2;
  const usableHeight = bounds.height - margin * 2;
  const gap = Math.max(0, Math.min(
    MAX_GAP,
    usableWidth / (columns * 4),
    usableHeight / (rows * 4),
  ));
  const width = Math.min(maxCard.width, (usableWidth - gap * (columns - 1)) / columns);
  const height = Math.min(maxCard.height, (usableHeight - gap * (rows - 1)) / rows);
  return {
    columns,
    rows,
    gap,
    width,
    height,
    scale: Math.min(1, width / maxCard.width, height / maxCard.height),
  };
}

export function layoutProjectOverview<T extends ProjectOverviewLayoutInput>(
  items: readonly T[],
  bounds: Bounds,
  options: ProjectOverviewLayoutOptions = {},
): readonly ProjectOverviewLayout<T>[] {
  if (items.length === 0) return Object.freeze([]);
  if (![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite)) return Object.freeze([]);
  if (bounds.width <= 0 || bounds.height <= 0) return Object.freeze([]);

  const maxCard: MaxCard = {
    width: resolveLimit(options.maxCardWidth, MAX_CARD_WIDTH),
    height: resolveLimit(options.maxCardHeight, MAX_CARD_HEIGHT),
  };
  const unique = new Map<string, T>();
  for (const item of items) {
    if (!unique.has(item.instanceId)) unique.set(item.instanceId, item);
  }
  const ordered = [...unique.values()].sort((a, b) => compareIds(a.instanceId, b.instanceId));
  const margin = Math.max(0, Math.min(MAX_MARGIN, bounds.width / 8, bounds.height / 8));

  let best = gridCandidate(ordered.length, 1, bounds, margin, maxCard);
  for (let columns = 2; columns <= ordered.length; columns += 1) {
    const candidate = gridCandidate(ordered.length, columns, bounds, margin, maxCard);
    if (candidate.scale > best.scale) best = candidate;
  }

  const gridWidth = best.width * best.columns + best.gap * (best.columns - 1);
  const gridHeight = best.height * best.rows + best.gap * (best.rows - 1);
  const startX = bounds.x + (bounds.width - gridWidth) / 2;
  const startY = bounds.y + (bounds.height - gridHeight) / 2;
  const nameCharacters = Math.max(1, Math.floor(MAX_NAME_CHARACTERS * best.scale));

  return Object.freeze(ordered.map((item, index) => Object.freeze({
    item,
    displayName: truncateProjectName(item.projectName, nameCharacters),
    x: startX + (index % best.columns) * (best.width + best.gap),
    y: startY + Math.floor(index / best.columns) * (best.height + best.gap),
    width: best.width,
    height: best.height,
    scale: best.scale,
  })));
}
