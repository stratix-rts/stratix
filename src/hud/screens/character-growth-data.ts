/**
 * 角色屏成长看板的端口快照、TTL、明细缓存与异步拉取。
 *
 * 组件只提供当前 focus、连接状态和重画回调；此模块不读取 WorldState，也不发业务命令。
 */
import type { CharacterView } from '../../core/types';
import type { StratGrowthChartElement } from '../components/growth-chart/growth-chart';

import type { CharacterEditorTab, CharacterGrowthDetail } from './character-screen-templates';
import {
  buildExpSeries,
  extractMilestones,
  type GrowthExpEvent,
  type GrowthOverviewRow,
  type GrowthStatsPort,
  type GrowthTaskInput,
} from './growth-catalog';

export interface CharacterGrowthUpdateContext {
  readonly editorTab: CharacterEditorTab;
  readonly focus: CharacterView | null;
  readonly isConnected: () => boolean;
  readonly onUpdate: () => void;
}

export class CharacterGrowthData {
  private static readonly OVERVIEW_TTL_MS = 60_000;

  private _port: GrowthStatsPort | null = null;
  private _rows: readonly GrowthOverviewRow[] | null = null;
  private _unavailable = false;
  private overviewLoading = false;
  private overviewLoadedAt = 0;
  private events = new Map<string, readonly GrowthExpEvent[]>();
  private tasks = new Map<string, readonly GrowthTaskInput[]>();
  private loadingId: string | null = null;
  private _nowMs: number | null = null;

  get port(): GrowthStatsPort | null { return this._port; }
  get rows(): readonly GrowthOverviewRow[] | null { return this._rows; }
  get unavailable(): boolean { return this._unavailable; }
  get nowMs(): number | null { return this._nowMs; }

  /** 换端口即换真相源：快照、缓存、在途标记和不可用状态全部重置。 */
  setPort(value: GrowthStatsPort | null): void {
    this._port = value;
    this._rows = null;
    this._unavailable = false;
    this.overviewLoading = false;
    this.overviewLoadedAt = 0;
    this.events.clear();
    this.tasks.clear();
    this.loadingId = null;
    this._nowMs = null;
  }

  detailOf(characterId: string): CharacterGrowthDetail | null {
    if (!this.events.has(characterId) && !this.tasks.has(characterId)) return null;
    return {
      events: this.events.get(characterId) ?? [],
      tasks: this.tasks.get(characterId) ?? [],
    };
  }

  /** 重进成长 tab 时现取明细；停留期间的缓存则继续复用。 */
  invalidateDetail(characterId: string | null): void {
    if (characterId !== null) {
      this.events.delete(characterId);
      this.tasks.delete(characterId);
    }
    this._nowMs = null;
  }

  /** 卸载只清明细与在途标记，保留既有 overview 快照，和原组件生命周期一致。 */
  resetTransient(): void {
    this.events.clear();
    this.tasks.clear();
    this.loadingId = null;
    this.overviewLoading = false;
  }

  /** overview TTL 门控 + 当前角色明细拉取；卸载后完成回调不再重画。 */
  ensureData(context: CharacterGrowthUpdateContext): void {
    const port = this._port;
    if (!port) return;
    const now = Date.now();
    const overviewStale =
      this._rows === null ? !this._unavailable : now - this.overviewLoadedAt > CharacterGrowthData.OVERVIEW_TTL_MS;
    if (!this.overviewLoading && overviewStale) {
      this.overviewLoading = true;
      void port
        .overview()
        .then((rows) => {
          this.overviewLoading = false;
          this.overviewLoadedAt = Date.now();
          this._unavailable = rows === null && this._rows === null;
          if (rows !== null) this._rows = rows;
          if (context.isConnected()) context.onUpdate();
        })
        .catch(() => {
          this.overviewLoading = false;
          this._unavailable = true;
        });
    }
    if (context.editorTab !== 'growth') return;
    const focus = context.focus;
    if (!focus || this.loadingId === focus.id || this.events.has(focus.id)) return;
    this.loadingId = focus.id;
    const characterId = focus.id;
    void Promise.all([port.expEvents(characterId), port.recentTasks(characterId)])
      .then(([events, tasks]) => {
        this.loadingId = null;
        this._nowMs = Date.now();
        if (events !== null) this.events.set(characterId, events);
        if (tasks !== null) this.tasks.set(characterId, tasks);
        if (context.isConnected()) context.onUpdate();
      })
      .catch(() => {
        this.loadingId = null;
      });
  }

  /** 折线元素随模板重建；有事件时才喂数据，无事件时保留模板空态。 */
  syncChart(root: ShadowRoot | null, focus: CharacterView | null): void {
    const chart = root?.querySelector<StratGrowthChartElement>('[data-role="growth-chart"]');
    if (!chart || !focus) return;
    const events = this.events.get(focus.id);
    if (!events || events.length === 0) return;
    const nowMs = this._nowMs ?? Date.now();
    chart.setData(buildExpSeries(events, nowMs), extractMilestones(events));
  }
}
