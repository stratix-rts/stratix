/**
 * 泳道编排视图（docs/PRODUCT-task-cards.md §5 · M2 第一刀）。
 *
 * 定位：**独立视图**，不挤占主界面常驻区（挂 #hud-side 的覆盖层，按需打开）。
 * 数据：与任务看板**同一批**任务结果信封（既有投影），不新增第二份状态源。
 * 诚实：取不到证据的段写「未记录 / 证据未取回」，不编造验证结果、不补时间。
 *
 * 视觉纪律（UI-LENSES）：只用 --srf-* token 与 zVar()；不靠皮肤/动画制造「进展」的错觉；
 * 阻断直接画成阻断（琥珀 + 挡住原因），失败画成失败。
 */

import type { TaskResultEnvelope } from '../../../../src/app/services/task-result';
import { TOPBAR_METRICS } from '../../../../src/core/theme/visual-spec';
import type { WorldState } from '../../../../src/core/types';
import { zVar } from '../../../../src/hud/theme/layer-tokens';

import {
  resolveSwimlane,
  SWIMLANE_LANE_MODE_LABELS,
  SWIMLANE_LEGEND,
  swimlaneSignature,
  type SwimlaneGroup,
  type SwimlaneLane,
  type SwimlaneLaneMode,
  type SwimlaneModel,
  type SwimlaneSegment,
} from './swimlane-catalog';
import {
  resolveSwimlaneTimeline,
  swimlaneEdgeGeometry,
  type SwimlaneTimelineCell,
} from './swimlane-timeline';

export const SWIMLANE_TAG = 'strat-swimlane';
export const SWIMLANE_ELEMENT_ID = 'strat-swimlane-panel';

/**
 * 「打开泳道编排」DOM 事件。
 *
 * why 是 DOM 事件而不是 HudCommand：泳道是**视图**，不是状态转移 —— core 不该知道
 *   「用户想看编排图」。看板头栏的『编排』按钮发这个事件，组合根挂载的泳道元素接。
 */
export const SWIMLANE_TOGGLE_EVENT = 'strat:swimlane:toggle';

/** 泳道视图的读口：与任务看板**同一个**端口形状（同一批信封，同一台 service）。 */
export interface SwimlaneReadPort {
  list(view: 'active' | 'done' | 'failed', cursor?: string, limit?: number): Promise<{
    tasks: readonly TaskResultEnvelope[];
    nextCursor: string | null;
  }>;
}

export interface SwimlaneDeps {
  readonly port: SwimlaneReadPort | null;
  /** 世界状态订阅（只取显示名）。返回退订函数。 */
  readonly subscribe?: (handler: (state: WorldState | null) => void) => () => void;
}

/** 每次打开最多拉多少页（perf：视图有界，不无限翻页）。 */
const MAX_PAGES_PER_VIEW = 2;
const PAGE_LIMIT = 50;

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char] as string);
}

/**
 * 验证命令的折叠摘要：长命令只显示开头（完整命令在展开层里）。
 *
 * why 折叠而不是省略号硬截：折叠层里给的是**逐字**的命令 ⇒ 读者展开看到的就是跑过的那条。
 */
function truncateCommand(command: string, max = 40): string {
  const trimmed = command.trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max - 1)}…`;
}

const STYLE = `
<style>
  :host {
    all: initial;
    position: absolute;
    top: calc(var(--swimlane-top, ${TOPBAR_METRICS.heightPx + 8}px) + var(--srf-mode-strip-h, 0px));
    z-index: ${zVar('overlay')};
    display: block;
    pointer-events: none;
    box-sizing: border-box;
    color: var(--srf-text);
    font-family: var(--srf-font-ui);
    font-size: var(--srf-font-size-md);
    line-height: var(--srf-line-height);
  }
  :host(:not([open])) { display: none; }
  *, *::before, *::after { box-sizing: border-box; }
  button { font: inherit; }
  .scrim {
    position: fixed;
    left: 0; right: 0; bottom: 0;
    top: calc(var(--swimlane-top, ${TOPBAR_METRICS.heightPx + 8}px) - 8px + var(--srf-mode-strip-h, 0px));
    background: var(--srf-backdrop);
    z-index: ${zVar('localBase')};
    pointer-events: auto;
  }
  .panel {
    position: relative;
    z-index: ${zVar('localMid')};
    margin-left: 24px;
    width: min(1320px, calc(100vw - 48px));
    max-height: calc(100vh - var(--swimlane-top, ${TOPBAR_METRICS.heightPx + 8}px) - var(--srf-mode-strip-h, 0px) - 16px);
    overflow: auto;
    pointer-events: auto;
    padding: var(--srf-spacing-md);
    border: var(--srf-border-width) solid var(--srf-border);
    border-radius: var(--srf-radius);
    background: var(--srf-panel);
    box-shadow: var(--srf-shadow-lg);
  }
  .head { display: flex; align-items: center; gap: var(--srf-spacing-sm); }
  .head .title { flex: 1 1 auto; margin: 0; font-size: var(--srf-font-size-lg); }
  .btn {
    min-height: 30px;
    padding: var(--srf-spacing-xs) var(--srf-spacing-sm);
    border: var(--srf-border-width) solid var(--srf-border-strong);
    border-radius: var(--srf-radius);
    color: var(--srf-text);
    background: var(--srf-panel);
    cursor: pointer;
  }
  .btn:hover { background: var(--srf-hover); }
  .summary { margin: var(--srf-spacing-xs) 0 var(--srf-spacing-xs); color: var(--srf-text-muted); font-size: var(--srf-font-size-sm); }
  /* 色彩语义图例：状态 ↔ 色块的对应关系（色名唯一事实源在 swimlane-catalog 的 SWIMLANE_LEGEND）。 */
  .legend { display: flex; flex-wrap: wrap; align-items: center; gap: var(--srf-spacing-sm); margin: 0 0 var(--srf-spacing-sm); font-size: var(--srf-font-size-xs); color: var(--srf-text-muted); }
  .legend-item { display: inline-flex; align-items: center; gap: var(--srf-spacing-xxs); }
  .legend-swatch { width: 10px; height: 10px; border-radius: 2px; background: var(--srf-border-strong); }
  .legend-swatch[data-state="failed"] { background: var(--srf-danger); }
  .legend-swatch[data-state="blocked"] { background: var(--srf-warn); }
  .legend-swatch[data-state="running"] { background: var(--srf-accent); }
  .legend-swatch[data-state="completed"] { background: var(--srf-success); }
  .legend-swatch[data-state="queued"] { background: var(--srf-border-strong); }
  .error { margin: var(--srf-spacing-sm) 0; color: var(--srf-danger); font-size: var(--srf-font-size-sm); }
  .empty {
    padding: var(--srf-spacing-xl);
    border: var(--srf-border-width) dashed var(--srf-border-strong);
    border-radius: var(--srf-radius);
    text-align: center;
    color: var(--srf-text-muted);
  }
  .group {
    margin-bottom: var(--srf-spacing-md);
    padding: var(--srf-spacing-sm);
    border: var(--srf-border-width) solid var(--srf-border);
    border-radius: var(--srf-radius);
    background: var(--srf-bg);
  }
  .group-head { display: flex; align-items: baseline; gap: var(--srf-spacing-sm); flex-wrap: wrap; }
  .group-title { margin: 0; font-size: var(--srf-font-size-md); font-weight: var(--srf-font-weight-semibold); }
  .group-meta { color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); }
  .chain { margin: var(--srf-spacing-xs) 0 0; padding: 0; list-style: none; display: flex; flex-wrap: wrap; gap: var(--srf-spacing-xxs); align-items: center; }
  .chain li { display: flex; align-items: center; gap: var(--srf-spacing-xxs); font-size: var(--srf-font-size-xs); color: var(--srf-text-muted); }
  .chain .arrow { color: var(--srf-text-muted); }
  /* 时序网格：行 = 泳道，列 = 依赖步序（第二刀）。
     why 网格而不是 flex：flex 只能「顺排」，依赖步序与泳道交叉时对不齐；
     网格让同一依赖链上的段落在同一水平轴上（列号 = 拓扑序）。 */
  .tl-scroll { margin-top: var(--srf-spacing-sm); overflow-x: auto; overflow-y: hidden; padding-bottom: var(--srf-spacing-xs); }
  .tl-grid {
    position: relative;
    display: grid;
    grid-template-columns: 132px repeat(var(--tl-cols, 1), minmax(240px, 1fr));
    /* why 列间距 24px：依赖箭头与折线走在列间空隙里 ⇒ 空隙太窄箭头会被卡片压住。 */
    gap: var(--srf-spacing-md) var(--srf-spacing-xl);
    align-items: stretch;
    width: 100%;
  }
  .tl-axis-head {
    grid-column: 1; grid-row: 1;
    display: flex; align-items: center; gap: var(--srf-spacing-xxs);
    font-size: var(--srf-font-size-xs); color: var(--srf-text-muted);
  }
  .tl-axis-cell {
    grid-row: 1;
    display: flex; align-items: center; gap: var(--srf-spacing-xxs);
    padding-bottom: 2px;
    border-bottom: var(--srf-border-width) solid var(--srf-border);
    font-size: var(--srf-font-size-xs); color: var(--srf-text-muted);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .tl-lane-label {
    grid-column: 1;
    display: flex; align-items: center;
    font-size: var(--srf-font-size-xs); color: var(--srf-text-muted);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  /* 依赖边连线层：铺在卡片**下面**（局部档位：连线层 localBase，卡片 fx）⇒ 箭头不压住卡面文字。 */
  .tl-edges { position: absolute; left: 0; top: 0; pointer-events: none; z-index: ${zVar('localBase')}; overflow: visible; }
  .segment {
    position: relative;
    z-index: ${zVar('fx')};
    margin: 0;
    min-width: 0;
    padding: var(--srf-spacing-xs) var(--srf-spacing-sm);
    border: var(--srf-border-width) solid var(--srf-border);
    border-left-width: 3px;
    border-radius: var(--srf-radius);
    background: var(--srf-panel);
  }
  .segment[data-state="completed"] { border-left-color: var(--srf-success); }
  .segment[data-state="running"] { border-left-color: var(--srf-accent); }
  .segment[data-state="awaiting_approval"] { border-left-color: var(--srf-accent); }
  .segment[data-state="queued"] { border-left-color: var(--srf-border-strong); }
  .segment[data-state="failed"] { border-left-color: var(--srf-danger); }
  .segment[data-state="cancelled"] { border-left-color: var(--srf-text-disabled); }
  .segment[data-state="blocked"] { border-left-color: var(--srf-warn); background: var(--srf-field); }
  .segment[data-state="unknown"] { border-left-color: var(--srf-text-disabled); }
  .seg-head { display: flex; align-items: center; gap: var(--srf-spacing-xs); }
  .seg-state { font-size: var(--srf-font-size-xs); font-weight: var(--srf-font-weight-bold); }
  .segment[data-state="completed"] .seg-state { color: var(--srf-success); }
  .segment[data-state="failed"] .seg-state { color: var(--srf-danger); }
  .segment[data-state="blocked"] .seg-state { color: var(--srf-warn); }
  .segment[data-state="running"] .seg-state { color: var(--srf-accent); }
  .seg-title { margin: var(--srf-spacing-xxs) 0; font-size: var(--srf-font-size-sm); }
  .seg-facts { display: flex; flex-wrap: wrap; gap: var(--srf-spacing-xs); font-size: var(--srf-font-size-xs); color: var(--srf-text-muted); }
  .seg-facts .fact-label { opacity: 0.75; }
  .seg-blocked { margin-top: var(--srf-spacing-xxs); font-size: var(--srf-font-size-xs); color: var(--srf-warn); }
  .seg-dep { margin-top: var(--srf-spacing-xxs); font-size: var(--srf-font-size-xs); color: var(--srf-text-muted); }
  /* 归属标注：非主产出泳道的段（消费段 / 独立集成工作区）标明自己属于哪一组编排。 */
  .seg-owner {
    display: inline-block;
    margin-top: var(--srf-spacing-xxs);
    padding: 0 var(--srf-spacing-xs);
    border: var(--srf-border-width) solid var(--srf-border-strong);
    border-radius: var(--srf-radius-pill);
    font-size: var(--srf-font-size-xs); color: var(--srf-text-muted);
  }
  /* 验证命令：长串默认折叠（渐进式披露），点开看完整命令。 */
  .seg-cmd { margin-top: var(--srf-spacing-xxs); font-size: var(--srf-font-size-xs); color: var(--srf-text-muted); }
  .seg-cmd summary { cursor: pointer; font-family: var(--srf-font-mono); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .seg-cmd code {
    display: block;
    margin-top: var(--srf-spacing-xxs);
    padding: var(--srf-spacing-xxs) var(--srf-spacing-xs);
    border: var(--srf-border-width) solid var(--srf-border);
    border-radius: var(--srf-radius);
    background: var(--srf-field);
    color: var(--srf-text);
    font-family: var(--srf-font-mono);
    white-space: pre-wrap;
    word-break: break-all;
  }
  .foot { margin-top: var(--srf-spacing-sm); font-size: var(--srf-font-size-xs); color: var(--srf-text-muted); }
</style>
`;

export interface SwimlaneElement extends HTMLElement {
  deps: SwimlaneDeps | null;
  open: boolean;
  setOpen(open: boolean): void;
  toggle(): void;
  refresh(): Promise<void>;
}

let defined = false;

function defineSwimlane(): void {
  if (defined) return;
  defined = true;

  class Swimlane extends HTMLElement {
    static get observedAttributes(): string[] { return ['open']; }

    deps: SwimlaneDeps | null = null;

    private _open = false;
    private _laneMode: SwimlaneLaneMode = 'project';
    private _results: TaskResultEnvelope[] = [];
    private _state: WorldState | null = null;
    private _loading = false;
    private _error: string | null = null;
    private _signature = '';
    private _unsubscribe: (() => void) | null = null;
    private _fetchSeq = 0;
    /** 最近一次投影（画依赖边时要按 taskId 找段，不必重算一次投影）。 */
    private _model: SwimlaneModel | null = null;
    /** 看板『编排』按钮 ⇒ 打开/收起泳道（DOM 事件，见 SWIMLANE_TOGGLE_EVENT）。 */
    private readonly _onToggleEvent = (): void => { this.toggle(); };
    /** Esc 收起泳道（与项目抽屉同一手势；只在打开时挂，关闭即摘）。 */
    private readonly _onKeydown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || !this._open) return;
      event.preventDefault();
      this.open = false;
    };
    /**
     * 窗口尺寸变了 ⇒ 依赖边连线要重算（连线是量出来的绝对坐标）。
     *
     * why 只在打开时挂：连线只在打开时可见 ⇒ 关闭即摘（不留监听器）。
     */
    private readonly _onResize = (): void => { this.drawEdges(); };

    get open(): boolean { return this._open; }

    set open(value: boolean) { this.applyOpen(value); }

    /**
     * 开合的唯一入口（属性 setter 与 attributeChangedCallback 共用一条路）。
     *
     * why 共用：两条路各写一份 ⇒ 有一条漏了取数或退订 ⇒ 视图显示的是半新半旧的数据。
     */
    private applyOpen(value: boolean): void {
      if (value === this._open) return;
      this._open = value;
      this.toggleAttribute('open', value);
      if (value) {
        void this.refresh();
        this.bindWorld();
        document.addEventListener('keydown', this._onKeydown);
        window.addEventListener('resize', this._onResize);
      } else {
        this.unbindWorld();
        document.removeEventListener('keydown', this._onKeydown);
        window.removeEventListener('resize', this._onResize);
      }
      this.render();
    }

    setOpen(open: boolean): void { this.open = open; }

    toggle(): void { this.open = !this._open; }

    connectedCallback(): void {
      if (!this.shadowRoot) {
        const root = this.attachShadow({ mode: 'open' });
        root.innerHTML = `${STYLE}<div class="scrim" data-action="close-scrim"></div><section class="panel" part="panel" aria-label="泳道编排视图">
          <header class="head">
            <span class="title">泳道编排</span>
            <button type="button" class="btn" data-action="mode">按项目</button>
            <button type="button" class="btn" data-action="refresh">刷新</button>
            <button type="button" class="btn" data-action="close">收起</button>
          </header>
          <p class="summary" data-role="summary"></p>
          <div class="legend" data-role="legend"></div>
          <div data-role="feedback"></div>
          <div data-role="groups"></div>
          <p class="foot" data-role="foot"></p>
        </section>`;
        root.addEventListener('click', (event) => {
          const target = event.target as HTMLElement | null;
          const action = target?.closest?.('[data-action]')?.getAttribute('data-action') ?? '';
          if (!action) return;
          event.preventDefault();
          if (action === 'close' || action === 'close-scrim') this.open = false;
          else if (action === 'mode') this.toggleLaneMode();
          else if (action === 'refresh') void this.refresh();
        });
      }
      document.addEventListener(SWIMLANE_TOGGLE_EVENT, this._onToggleEvent);
      this.render();
    }

    disconnectedCallback(): void {
      document.removeEventListener(SWIMLANE_TOGGLE_EVENT, this._onToggleEvent);
      document.removeEventListener('keydown', this._onKeydown);
      window.removeEventListener('resize', this._onResize);
      this.unbindWorld();
    }

    attributeChangedCallback(name: string): void {
      if (name !== 'open') return;
      this.applyOpen(this.hasAttribute('open'));
    }

    private toggleLaneMode(): void {
      this._laneMode = this._laneMode === 'project' ? 'agent' : 'project';
      this.render();
    }

    private bindWorld(): void {
      if (this._unsubscribe || !this.deps?.subscribe) return;
      this._unsubscribe = this.deps.subscribe((state) => {
        this._state = state;
        const signature = swimlaneSignature(state);
        // 只在**显示名**变化时重画；相位变化由下一次取信封触发（不重画取数）。
        if (signature === this._signature) return;
        this._signature = signature;
        this.render();
      });
    }

    private unbindWorld(): void {
      this._unsubscribe?.();
      this._unsubscribe = null;
    }

    /**
     * 取数：与任务看板同一批信封（三个视图各翻有限页）。
     *
     * why 有界：每次打开最多 3 个视图 × MAX_PAGES_PER_VIEW 页 —— 视图不会随任务量无限增长。
     * why 有 seq：过期请求的响应不覆盖较新的结果（与看板同一纪律）。
     */
    async refresh(): Promise<void> {
      const port = this.deps?.port ?? null;
      if (!port) {
        this._error = '任务结果读口未接线';
        this.render();
        return;
      }
      const seq = ++this._fetchSeq;
      this._loading = true;
      this._error = null;
      this.render();
      try {
        const collected: TaskResultEnvelope[] = [];
        for (const view of ['active', 'done', 'failed'] as const) {
          let cursor: string | undefined;
          for (let page = 0; page < MAX_PAGES_PER_VIEW; page += 1) {
            const result = await port.list(view, cursor, PAGE_LIMIT);
            collected.push(...result.tasks);
            cursor = result.nextCursor ?? undefined;
            if (!cursor) break;
          }
        }
        if (seq !== this._fetchSeq) return;
        this._results = collected;
      } catch (error: unknown) {
        if (seq !== this._fetchSeq) return;
        this._error = error instanceof Error ? error.message : String(error);
      } finally {
        if (seq === this._fetchSeq) {
          this._loading = false;
          this.render();
        }
      }
    }

    private model(): SwimlaneModel {
      return resolveSwimlane(this._results, this._state, { laneMode: this._laneMode });
    }

    private render(): void {
      const root = this.shadowRoot;
      if (!root) return;
      this.toggleAttribute('open', this._open);
      const modeBtn = root.querySelector<HTMLButtonElement>('button[data-action="mode"]');
      if (modeBtn) modeBtn.textContent = SWIMLANE_LANE_MODE_LABELS[this._laneMode];
      const summary = root.querySelector('[data-role="summary"]');
      const legend = root.querySelector('[data-role="legend"]');
      const feedback = root.querySelector('[data-role="feedback"]');
      const groups = root.querySelector('[data-role="groups"]');
      const foot = root.querySelector('[data-role="foot"]');
      if (!summary || !legend || !feedback || !groups || !foot) return;

      if (!this._open) {
        summary.textContent = '';
        legend.innerHTML = '';
        feedback.innerHTML = '';
        groups.innerHTML = '';
        foot.textContent = '';
        this._model = null;
        return;
      }

      const model = this.model();
      this._model = model;
      summary.textContent = this._loading
        ? '正在读取任务结果信封…'
        : `${model.groups.length} 组多段编排 · ${model.totalSegments} 段 · ${model.blockedSegments} 段阻断`;
      // 图例：颜色语义一次说清（失败红 / 阻断黄 / 进行蓝 / 完成绿 / 待完成灰）。
      legend.innerHTML = SWIMLANE_LEGEND.map((item) =>
        `<span class="legend-item" data-legend="${escapeHtml(item.state)}"><i class="legend-swatch" data-state="${escapeHtml(item.state)}"></i>${escapeHtml(item.label)}</span>`,
      ).join('');
      feedback.innerHTML = this._error
        ? `<div class="error" data-role="error">读取失败：${escapeHtml(this._error)}</div>`
        : '';

      if (!this._loading && model.empty) {
        groups.innerHTML = '<div class="empty" data-role="empty">没有多段编排任务（单段任务在任务看板里看）</div>';
        foot.textContent = '数据源：既有任务结果信封（与任务看板同一批）· 无编排依赖时不画泳道';
        return;
      }

      groups.innerHTML = model.groups.map((group) => this.renderGroup(group)).join('');
      foot.textContent = '数据源：既有任务结果信封（与任务看板同一批）· 段间依赖读信封的 dependsOn / segments · 横轴 = 依赖步序（不是墙钟时间）';
      // 连线是量出来的绝对坐标 ⇒ 画完 DOM 才量得到。
      this.drawEdges();
    }

    private renderGroup(group: SwimlaneGroup): string {
      const chain = this.chainMarkup(group);
      const timeline = resolveSwimlaneTimeline(group);
      const cells = new Map(timeline.cells.map((cell) => [cell.taskId, cell]));
      const lanes = group.lanes.map((lane, index) => this.renderLane(lane, index, group, cells)).join('');
      const axis = timeline.axisLabels.map((label, index) =>
        `<div class="tl-axis-cell" data-role="axis-cell" data-step="${index + 1}" style="grid-column: ${index + 2}; grid-row: 1;">${escapeHtml(label)}</div>`,
      ).join('');
      const hidden = group.hiddenSegmentCount > 0
        ? `<div class="group-meta" data-role="hidden">还有 ${group.hiddenSegmentCount} 段未显示（超出可渲染上限）</div>`
        : '';
      return `<article class="group" data-group="${escapeHtml(group.id)}" data-state="${escapeHtml(group.state)}">
        <div class="group-head">
          <span class="seg-state" data-role="group-state">${escapeHtml(group.stateLabel)}</span>
          <h3 class="group-title" data-role="group-title">${escapeHtml(group.title)}</h3>
          <span class="group-meta" data-role="group-meta">${group.segmentCount} 段${group.blockedCount > 0 ? ` · ${group.blockedCount} 段阻断` : ''}</span>
        </div>
        ${chain}
        <div class="tl-scroll">
          <div class="tl-grid" data-role="tl-grid" data-group="${escapeHtml(group.id)}" style="--tl-cols: ${timeline.columnCount};">
            <div class="tl-axis-head" data-role="axis-head">依赖时序 ▶</div>
            ${axis}
            ${lanes}
            <svg class="tl-edges" data-role="tl-edges" aria-hidden="true"></svg>
          </div>
        </div>
        ${hidden}
      </article>`;
    }

    /** 段序（拓扑序）：把「谁在谁前面」画成一条可读的链。 */
    private chainMarkup(group: SwimlaneGroup): string {
      const ordered = group.lanes
        .flatMap((lane) => lane.segments)
        .sort((a, b) => a.order - b.order);
      if (ordered.length < 2) return '';
      const items = ordered.map((segment, index) => `<li><span>${index > 0 ? '<span class="arrow">→</span>' : ''}</span><span data-role="chain-item">${escapeHtml(segment.title)}</span></li>`).join('');
      return `<ul class="chain" data-role="chain">${items}</ul>`;
    }

    private renderLane(
      lane: SwimlaneLane,
      rowIndex: number,
      group: SwimlaneGroup,
      cells: ReadonlyMap<string, SwimlaneTimelineCell>,
    ): string {
      const segments = lane.segments.map((segment) => {
        const cell = cells.get(segment.taskId);
        return cell ? this.renderSegment(segment, cell, group) : '';
      }).join('');
      return `<div class="tl-lane-label" data-role="lane-label" data-lane="${escapeHtml(lane.key)}" style="grid-column: 1; grid-row: ${rowIndex + 2};">${escapeHtml(lane.label)}</div>${segments}`;
    }

    /** 一段 = 一张结果导向卡片：状态 / 改动 / 验证 / 交付物 / 阻断原因。 */
    private renderSegment(
      segment: SwimlaneSegment,
      cell: SwimlaneTimelineCell,
      group: SwimlaneGroup,
    ): string {
      const facts = [
        `<span><span class="fact-label">改动</span> ${escapeHtml(segment.changesLabel)}</span>`,
        `<span><span class="fact-label">验证</span> ${escapeHtml(segment.verificationLabel)}</span>`,
        `<span><span class="fact-label">交付</span> ${escapeHtml(segment.deliveryLabel)}</span>`,
        `<span><span class="fact-label">时间</span> ${escapeHtml(segment.timeLabel)}</span>`,
      ].join('');
      const blocked = segment.blockedReason
        ? `<div class="seg-blocked" data-role="blocked-reason">依赖阻断：${escapeHtml(segment.blockedReason)}</div>`
        : '';
      // 上游写**标题**（R1）：裸 id 要回查上一格才知道是谁；取不到标题才退回 id。
      const dependency = segment.dependsOnTaskId
        ? `<div class="seg-dep" data-role="depends-on">依赖上游：${escapeHtml(segment.externalDependency ? `外部任务 ${segment.dependsOnTaskId}` : (segment.dependsOnTitle ?? segment.dependsOnTaskId))}</div>`
        : '';
      // 归属编排组：非主产出泳道里的段（消费段 / 独立集成工作区）标明自己属于哪组编排。
      const owner = segment.crossLane
        ? `<div class="seg-owner" data-role="group-attribution">归属编排组：${escapeHtml(group.title)}</div>`
        : '';
      const command = segment.verificationCommand
        ? `<details class="seg-cmd" data-role="verify-command"><summary data-role="verify-command-summary">${escapeHtml(truncateCommand(segment.verificationCommand))}</summary><code>${escapeHtml(segment.verificationCommand)}</code></details>`
        : '';
      return `<article class="segment" data-segment="${escapeHtml(segment.taskId)}" data-state="${escapeHtml(segment.state)}" data-step="${cell.columnIndex + 1}" style="grid-column: ${cell.columnIndex + 2}; grid-row: ${cell.rowIndex + 2};">
        <div class="seg-head">
          <span class="seg-state" data-role="segment-state">${escapeHtml(segment.stateLabel)}</span>
        </div>
        <p class="seg-title" data-role="segment-title">${escapeHtml(segment.title)}</p>
        <div class="seg-facts" data-role="segment-facts">${facts}</div>
        ${blocked}${dependency}${owner}${command}
      </article>`;
    }

    /**
     * 画依赖边（箭头 + 连线）。
     *
     * why 要量：连线是绝对坐标的折线，网格每列宽度随视口变 ⇒ 只能量出来。
     * why 画在卡片下面：SVG 在卡片层之下（z-index 0 vs 1）⇒ 箭头不压住卡面文字。
     * why jsdom 里不画：量不到布局（rect 全 0）⇒ 跳过（几何本身由纯函数守卫钉住）。
     */
    private drawEdges(): void {
      const root = this.shadowRoot;
      if (!root) return;
      for (const group of this._model?.groups ?? []) {
        if (group.edges.length === 0) continue;
        const grid = this.gridOf(root, group.id);
        const svg = grid?.querySelector<SVGSVGElement>('[data-role="tl-edges"]');
        if (!grid || !svg) continue;
        const gridRect = grid.getBoundingClientRect();
        if (gridRect.width === 0 || gridRect.height === 0) continue;

        const segments = new Map<string, SwimlaneSegment>();
        for (const lane of group.lanes) {
          for (const segment of lane.segments) segments.set(segment.taskId, segment);
        }

        const paths: string[] = [];
        let maxRight = gridRect.width;
        for (const edge of group.edges) {
          const fromEl = grid.querySelector<HTMLElement>(`[data-segment="${edge.fromTaskId}"]`);
          const toEl = grid.querySelector<HTMLElement>(`[data-segment="${edge.toTaskId}"]`);
          if (!fromEl || !toEl) continue;
          const fromRect = fromEl.getBoundingClientRect();
          const toRect = toEl.getBoundingClientRect();
          const geometry = swimlaneEdgeGeometry(
            {
              left: fromRect.left - gridRect.left,
              right: fromRect.right - gridRect.left,
              top: fromRect.top - gridRect.top,
              bottom: fromRect.bottom - gridRect.top,
            },
            {
              left: toRect.left - gridRect.left,
              right: toRect.right - gridRect.left,
              top: toRect.top - gridRect.top,
              bottom: toRect.bottom - gridRect.top,
            },
          );
          maxRight = Math.max(maxRight, geometry.tipX);
          const stroke = this.edgeStroke(segments.get(edge.fromTaskId), segments.get(edge.toTaskId));
          paths.push(
            `<path d="${geometry.path}" fill="none" stroke="${stroke}" stroke-width="1.5" data-role="edge" data-from="${escapeHtml(edge.fromTaskId)}" data-to="${escapeHtml(edge.toTaskId)}" />`
            + `<polygon points="${geometry.arrow}" fill="${stroke}" data-role="edge-arrow" data-from="${escapeHtml(edge.fromTaskId)}" data-to="${escapeHtml(edge.toTaskId)}" />`,
          );
        }
        if (paths.length === 0) continue;
        const width = Math.ceil(maxRight);
        const height = Math.ceil(gridRect.height);
        svg.setAttribute('width', String(width));
        svg.setAttribute('height', String(height));
        svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
        svg.innerHTML = paths.join('');
      }
    }

    /** 依赖边的颜色：上游失败/取消 ⇒ 红；下游被挡 ⇒ 黄；上游在跑 ⇒ 蓝；其余灰。 */
    private edgeStroke(from: SwimlaneSegment | undefined, to: SwimlaneSegment | undefined): string {
      if (from && (from.state === 'failed' || from.state === 'cancelled')) return 'var(--srf-danger)';
      if (to?.state === 'blocked') return 'var(--srf-warn)';
      if (from?.state === 'running' || from?.state === 'awaiting_approval') return 'var(--srf-accent)';
      return 'var(--srf-border-strong)';
    }

    /** 按组 id 找时序网格（用属性遍历，避免选择器转义）。 */
    private gridOf(root: ShadowRoot, groupId: string): HTMLElement | null {
      const grids = Array.from(root.querySelectorAll<HTMLElement>('[data-role="tl-grid"]'));
      for (const grid of grids) {
        if (grid.getAttribute('data-group') === groupId) return grid;
      }
      return null;
    }
  }

  customElements.define(SWIMLANE_TAG, Swimlane);
}

export interface SwimlaneHandle {
  readonly element: SwimlaneElement;
  readonly unmount: () => void;
}

/**
 * 把泳道视图挂到宿主（组合根挂 #hud-side）。
 *
 * why 挂 #hud-side：主屏每次重绘都重写 #hud-root，挂里面会被抹掉（与项目抽屉同一纪律）。
 * why 默认收起：泳道是**编排视图**，不是主界面常驻区（PRODUCT-task-cards §7）。
 */
export function mountSwimlane(deps: SwimlaneDeps, host: HTMLElement): SwimlaneHandle {
  defineSwimlane();
  const element = document.createElement(SWIMLANE_TAG) as SwimlaneElement;
  element.id = SWIMLANE_ELEMENT_ID;
  element.deps = deps;
  host.appendChild(element);
  return {
    element,
    unmount: () => {
      element.deps = null;
      element.remove();
    },
  };
}
