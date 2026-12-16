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
  swimlaneSignature,
  type SwimlaneGroup,
  type SwimlaneLane,
  type SwimlaneLaneMode,
  type SwimlaneModel,
  type SwimlaneSegment,
} from './swimlane-catalog';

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
    margin-left: 16px;
    width: min(880px, calc(100vw - 32px));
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
  .summary { margin: var(--srf-spacing-xs) 0 var(--srf-spacing-sm); color: var(--srf-text-muted); font-size: var(--srf-font-size-sm); }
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
  .lane { margin-top: var(--srf-spacing-sm); }
  .lane-label { font-size: var(--srf-font-size-xs); color: var(--srf-text-muted); }
  .lane-track { display: flex; flex-wrap: wrap; gap: var(--srf-spacing-sm); margin-top: var(--srf-spacing-xxs); }
  .segment {
    flex: 1 1 240px;
    min-width: 220px;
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
    /** 看板『编排』按钮 ⇒ 打开/收起泳道（DOM 事件，见 SWIMLANE_TOGGLE_EVENT）。 */
    private readonly _onToggleEvent = (): void => { this.toggle(); };
    /** Esc 收起泳道（与项目抽屉同一手势；只在打开时挂，关闭即摘）。 */
    private readonly _onKeydown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || !this._open) return;
      event.preventDefault();
      this.open = false;
    };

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
      } else {
        this.unbindWorld();
        document.removeEventListener('keydown', this._onKeydown);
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
      const feedback = root.querySelector('[data-role="feedback"]');
      const groups = root.querySelector('[data-role="groups"]');
      const foot = root.querySelector('[data-role="foot"]');
      if (!summary || !feedback || !groups || !foot) return;

      if (!this._open) {
        summary.textContent = '';
        feedback.innerHTML = '';
        groups.innerHTML = '';
        foot.textContent = '';
        return;
      }

      const model = this.model();
      summary.textContent = this._loading
        ? '正在读取任务结果信封…'
        : `${model.groups.length} 组多段编排 · ${model.totalSegments} 段 · ${model.blockedSegments} 段阻断`;
      feedback.innerHTML = this._error
        ? `<div class="error" data-role="error">读取失败：${escapeHtml(this._error)}</div>`
        : '';

      if (!this._loading && model.empty) {
        groups.innerHTML = '<div class="empty" data-role="empty">没有多段编排任务（单段任务在任务看板里看）</div>';
        foot.textContent = '数据源：既有任务结果信封（与任务看板同一批）· 无编排依赖时不画泳道';
        return;
      }

      groups.innerHTML = model.groups.map((group) => this.renderGroup(group)).join('');
      foot.textContent = '数据源：既有任务结果信封（与任务看板同一批）· 段间依赖读信封的 dependsOn / segments';
    }

    private renderGroup(group: SwimlaneGroup): string {
      const chain = this.chainMarkup(group);
      const lanes = group.lanes.map((lane) => this.renderLane(lane)).join('');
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
        ${lanes}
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

    private renderLane(lane: SwimlaneLane): string {
      const segments = lane.segments.map((segment) => this.renderSegment(segment)).join('');
      return `<section class="lane" data-lane="${escapeHtml(lane.key)}">
        <div class="lane-label" data-role="lane-label">${escapeHtml(lane.label)}</div>
        <div class="lane-track">${segments}</div>
      </section>`;
    }

    /** 一段 = 一张结果导向卡片：状态 / 改动 / 验证 / 交付物 / 阻断原因。 */
    private renderSegment(segment: SwimlaneSegment): string {
      const facts = [
        `<span><span class="fact-label">改动</span> ${escapeHtml(segment.changesLabel)}</span>`,
        `<span><span class="fact-label">验证</span> ${escapeHtml(segment.verificationLabel)}</span>`,
        `<span><span class="fact-label">交付</span> ${escapeHtml(segment.deliveryLabel)}</span>`,
        `<span><span class="fact-label">时间</span> ${escapeHtml(segment.timeLabel)}</span>`,
      ].join('');
      const blocked = segment.blockedReason
        ? `<div class="seg-blocked" data-role="blocked-reason">依赖阻断：${escapeHtml(segment.blockedReason)}</div>`
        : '';
      const dependency = segment.dependsOnTaskId
        ? `<div class="seg-dep" data-role="depends-on">依赖上游：${escapeHtml(segment.externalDependency ? `外部任务 ${segment.dependsOnTaskId}` : segment.dependsOnTaskId)}</div>`
        : '';
      return `<article class="segment" data-segment="${escapeHtml(segment.taskId)}" data-state="${escapeHtml(segment.state)}">
        <div class="seg-head">
          <span class="seg-state" data-role="segment-state">${escapeHtml(segment.stateLabel)}</span>
        </div>
        <p class="seg-title" data-role="segment-title">${escapeHtml(segment.title)}</p>
        <div class="seg-facts" data-role="segment-facts">${facts}</div>
        ${blocked}${dependency}
      </article>`;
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
