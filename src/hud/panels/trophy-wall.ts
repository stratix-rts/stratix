/**
 * 战果墙（像素勋章墙）面板 —— 演示态的视觉冲击点 7「战果墙」落点。
 *
 * 定位：**独立视图**（与泳道编排同一纪律）：挂稳定宿主，按需打开，不挤占主界面常驻区。
 * 数据：与任务看板**同一批**任务结果信封（同一台 service 的同一条批量视图读口），
 *   只读既有投影，**不新增第二份状态源**；演示回放链（demo-playback / battle-report）不碰。
 * 诚实：没有证据的勋章写「未记录」并说明缺什么；统计窗口有界，写在脚注里。
 *
 * 视觉纪律：只用 --srf-* token 与 zVar()；像素勋章是**代码画的网格 SVG**（不新增位图资产）。
 *
 * @since task_1797441293405_14（mission_1797440649578_20 · P1 演示下一刀：战果墙）。
 */

import type { TaskResultEnvelope } from '../../app/services/task-result';
import { TOPBAR_METRICS } from '../../core/theme/visual-spec';
import { zVar } from '../theme/layer-tokens';

import {
  resolveTrophyWall,
  TROPHY_ICON_GRIDS,
  TROPHY_UNRECORDED,
  type TrophyMedal,
  type TrophyWallModel,
} from './trophy-catalog';

export const TROPHY_TAG = 'strat-trophy-wall';
export const TROPHY_ELEMENT_ID = 'strat-trophy-wall-panel';

/**
 * 「打开战果墙」DOM 事件。
 *
 * why 是 DOM 事件而不是 HudCommand：战果墙是**视图**，不是状态转移 —— core 不该知道
 *   「用户想看勋章墙」。任务看板头栏的『战果』按钮发这个事件，面板元素接。
 */
export const TROPHY_TOGGLE_EVENT = 'strat:trophy:toggle';

/** 战果墙读口：与任务看板**同一个**端口形状（同一批信封，同一台 service）。 */
export interface TrophyWallReadPort {
  list(view: 'active' | 'done' | 'failed', cursor?: string, limit?: number): Promise<{
    tasks: readonly TaskResultEnvelope[];
    nextCursor: string | null;
  }>;
}

export interface TrophyWallDeps {
  readonly port: TrophyWallReadPort | null;
}

/** 每个批量视图最多翻几页（perf：视图有界，不无限翻页）。 */
const MAX_PAGES_PER_VIEW = 2;
/** 每页条数（有界窗口：面板脚注里如实写清窗口大小）。 */
const PAGE_LIMIT = 20;
/** 图标网格的边长（像素网格 = 16×16）。 */
const ICON_GRID = 16;
/** 一个像素格在 SVG 里的边长（整数 ⇒ crispEdges 下不糊）。 */
const ICON_SCALE = 3;

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char] as string);
}

/**
 * 像素勋章图标（网格 → SVG）。
 *
 * why 不引位图：仓库口径是「视觉全部由代码绘制，不新增位图资产文件」。
 * why 用字符网格：形状可读、可在守卫里逐字核对（每行等长、必须有实心格）。
 */
export function trophyIconSvg(medalId: keyof typeof TROPHY_ICON_GRIDS): string {
  const grid = TROPHY_ICON_GRIDS[medalId];
  const rects: string[] = [];
  for (let row = 0; row < grid.length; row += 1) {
    const line = grid[row] ?? '';
    for (let col = 0; col < line.length; col += 1) {
      const cell = line[col];
      if (!cell || cell === '.') continue;
      const shade = cell === 'b' ? 'shade' : cell === 'c' ? 'light' : 'main';
      rects.push(
        `<rect class="px-${shade}" x="${col * ICON_SCALE}" y="${row * ICON_SCALE}" width="${ICON_SCALE}" height="${ICON_SCALE}"/>`,
      );
    }
  }
  const size = ICON_GRID * ICON_SCALE;
  return `<svg class="medal-icon" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" `
    + `shape-rendering="crispEdges" aria-hidden="true" focusable="false">${rects.join('')}</svg>`;
}

const STYLE = `
<style>
  :host {
    all: initial;
    position: absolute;
    top: calc(var(--srf-trophy-top, ${TOPBAR_METRICS.heightPx + 8}px) + var(--srf-mode-strip-h, 0px));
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
    top: calc(var(--srf-trophy-top, ${TOPBAR_METRICS.heightPx + 8}px) - 8px + var(--srf-mode-strip-h, 0px));
    background: var(--srf-backdrop);
    z-index: ${zVar('localBase')};
    pointer-events: auto;
  }
  .panel {
    position: relative;
    z-index: ${zVar('localMid')};
    margin-left: 24px;
    width: min(1080px, calc(100vw - 48px));
    max-height: calc(100vh - var(--srf-trophy-top, ${TOPBAR_METRICS.heightPx + 8}px) - var(--srf-mode-strip-h, 0px) - 16px);
    overflow: auto;
    pointer-events: auto;
    padding: var(--srf-spacing-lg);
    border: var(--srf-border-width) solid var(--srf-border-strong);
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
  .summary { margin: var(--srf-spacing-sm) 0; color: var(--srf-text-muted); font-size: var(--srf-font-size-sm); }
  /* —— 勋章墙 —— */
  .wall {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(184px, 1fr));
    gap: var(--srf-spacing-lg);
    margin: var(--srf-spacing-sm) 0;
  }
  .medal {
    display: flex;
    flex-direction: column;
    gap: var(--srf-spacing-xs);
    padding: var(--srf-spacing-md);
    border: 3px solid var(--srf-border-strong);
    border-radius: var(--srf-radius);
    background: var(--srf-panel-elevated);
    /* 像素感：整数偏移的硬投影（不是模糊阴影）。 */
    box-shadow: 4px 4px 0 var(--srf-bg);
  }
  /* 未记录的勋章 = 灰章 + 虚线框（不装成有成绩的样子）。 */
  .medal[data-recorded='false'] {
    border-style: dashed;
    border-color: var(--srf-border);
    background: var(--srf-field);
    box-shadow: none;
  }
  .medal-icon { display: block; image-rendering: pixelated; }
  .medal .px-main { fill: var(--srf-accent); }
  .medal .px-shade { fill: color-mix(in srgb, var(--srf-accent) 55%, var(--srf-bg)); }
  .medal .px-light { fill: var(--srf-text); }
  .medal[data-medal='tests-passed'] .px-main { fill: var(--srf-success); }
  .medal[data-medal='tests-passed'] .px-shade { fill: color-mix(in srgb, var(--srf-success) 55%, var(--srf-bg)); }
  .medal[data-medal='green-streak'] .px-main { fill: var(--srf-warn); }
  .medal[data-medal='green-streak'] .px-shade { fill: color-mix(in srgb, var(--srf-warn) 55%, var(--srf-bg)); }
  .medal[data-recorded='false'] .px-main,
  .medal[data-recorded='false'] .px-shade { fill: var(--srf-text-disabled); }
  .medal[data-recorded='false'] .px-light { fill: var(--srf-border-strong); }
  .medal-label { font-size: var(--srf-font-size-sm); color: var(--srf-text-muted); }
  .medal-value {
    display: flex;
    align-items: baseline;
    gap: var(--srf-spacing-xxs);
    font-size: calc(var(--srf-font-size-lg) * 2);
    font-weight: var(--srf-font-weight-bold);
    color: var(--srf-text);
  }
  .medal[data-recorded='false'] .medal-value { color: var(--srf-text-muted); font-size: var(--srf-font-size-lg); }
  .medal-unit { font-size: var(--srf-font-size-sm); color: var(--srf-text-muted); font-weight: var(--srf-font-weight-semibold); }
  .medal-note { font-size: var(--srf-font-size-xs); color: var(--srf-text-muted); }
  .empty {
    padding: var(--srf-spacing-lg);
    border: var(--srf-border-width) dashed var(--srf-border-strong);
    border-radius: var(--srf-radius);
    text-align: center;
    color: var(--srf-text-muted);
    margin-bottom: var(--srf-spacing-md);
  }
  .error { margin: var(--srf-spacing-sm) 0; color: var(--srf-danger); font-size: var(--srf-font-size-sm); }
  .foot { margin-top: var(--srf-spacing-sm); font-size: var(--srf-font-size-xs); color: var(--srf-text-muted); }
</style>
`;

export interface TrophyWallElement extends HTMLElement {
  deps: TrophyWallDeps | null;
  open: boolean;
  setOpen(open: boolean): void;
  toggle(): void;
  refresh(): Promise<void>;
}

let defined = false;

function defineTrophyWall(): void {
  if (defined) return;
  defined = true;

  class TrophyWall extends HTMLElement {
    static get observedAttributes(): string[] { return ['open']; }

    deps: TrophyWallDeps | null = null;

    private _open = false;
    private _results: TaskResultEnvelope[] = [];
    private _loading = false;
    private _error: string | null = null;
    private _fetchSeq = 0;
    /** 看板『战果』按钮 ⇒ 打开/收起战果墙（DOM 事件，见 TROPHY_TOGGLE_EVENT）。 */
    private readonly _onToggleEvent = (): void => { this.toggle(); };
    private readonly _onKeydown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || !this._open) return;
      event.preventDefault();
      this.open = false;
    };

    get open(): boolean { return this._open; }

    set open(value: boolean) { this.applyOpen(value); }

    private applyOpen(value: boolean): void {
      if (value === this._open) return;
      this._open = value;
      this.toggleAttribute('open', value);
      if (value) {
        void this.refresh();
        document.addEventListener('keydown', this._onKeydown);
      } else {
        document.removeEventListener('keydown', this._onKeydown);
      }
      this.render();
    }

    setOpen(open: boolean): void { this.open = open; }

    toggle(): void { this.open = !this._open; }

    connectedCallback(): void {
      if (!this.shadowRoot) {
        const root = this.attachShadow({ mode: 'open' });
        root.innerHTML = `${STYLE}<div class="scrim" data-action="close-scrim"></div><section class="panel" part="panel" aria-label="战果墙">
          <header class="head">
            <span class="title">战果墙</span>
            <button type="button" class="btn" data-action="refresh">刷新</button>
            <button type="button" class="btn" data-action="close">收起</button>
          </header>
          <p class="summary" data-role="summary"></p>
          <div data-role="feedback"></div>
          <div class="wall" data-role="wall"></div>
          <p class="foot" data-role="foot"></p>
        </section>`;
        root.addEventListener('click', (event) => {
          const target = event.target as HTMLElement | null;
          const action = target?.closest?.('[data-action]')?.getAttribute('data-action') ?? '';
          if (!action) return;
          event.preventDefault();
          if (action === 'close' || action === 'close-scrim') this.open = false;
          else if (action === 'refresh') void this.refresh();
        });
      }
      document.addEventListener(TROPHY_TOGGLE_EVENT, this._onToggleEvent);
      this.render();
    }

    disconnectedCallback(): void {
      document.removeEventListener(TROPHY_TOGGLE_EVENT, this._onToggleEvent);
      document.removeEventListener('keydown', this._onKeydown);
    }

    attributeChangedCallback(name: string): void {
      if (name !== 'open') return;
      this.applyOpen(this.hasAttribute('open'));
    }

    /**
     * 取数：批量视图的 done + failed 两个视图（与任务看板同一条读口）。
     *
     * why 有界：每个视图最多 MAX_PAGES_PER_VIEW 页 × PAGE_LIMIT 条 ⇒ 面板不会随任务量无限膨胀。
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
        for (const view of ['done', 'failed'] as const) {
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

    private model(): TrophyWallModel {
      const windowLabel = `批量视图每个视图最近 ${MAX_PAGES_PER_VIEW * PAGE_LIMIT} 条`;
      return resolveTrophyWall(this._results, { windowLabel });
    }

    private render(): void {
      const root = this.shadowRoot;
      if (!root) return;
      this.toggleAttribute('open', this._open);
      const summary = root.querySelector('[data-role="summary"]');
      const feedback = root.querySelector('[data-role="feedback"]');
      const wall = root.querySelector('[data-role="wall"]');
      const foot = root.querySelector('[data-role="foot"]');
      if (!summary || !feedback || !wall || !foot) return;

      if (!this._open) {
        summary.textContent = '';
        feedback.innerHTML = '';
        wall.innerHTML = '';
        foot.textContent = '';
        return;
      }

      const model = this.model();
      summary.textContent = this._loading ? '正在读取任务结果信封…' : model.summary;
      feedback.innerHTML = this._error
        ? `<div class="error" data-role="error">读取失败：${escapeHtml(this._error)}</div>`
        : '';
      // 空态照样画墙：五枚灰章 + 「未记录」= 诚实的空墙，不是假成绩。
      wall.innerHTML = model.medals.map((medal) => this.renderMedal(medal)).join('');
      foot.textContent = model.foot;
    }

    private renderMedal(medal: TrophyMedal): string {
      const value = medal.recorded
        ? `${escapeHtml(medal.value)}<span class="medal-unit">${escapeHtml(medal.unit)}</span>`
        : escapeHtml(TROPHY_UNRECORDED);
      return `<article class="medal" data-medal="${escapeHtml(medal.id)}" data-role="medal" data-recorded="${String(medal.recorded)}">
        ${trophyIconSvg(medal.id)}
        <span class="medal-label" data-role="medal-label">${escapeHtml(medal.label)}</span>
        <span class="medal-value" data-role="medal-value">${value}</span>
        <span class="medal-note" data-role="medal-note">${escapeHtml(medal.note)}</span>
      </article>`;
    }
  }

  customElements.define(TROPHY_TAG, TrophyWall);
}

export interface TrophyWallHandle {
  readonly element: TrophyWallElement;
  readonly unmount: () => void;
}

/**
 * 把战果墙挂到宿主。
 *
 * why 挂稳定宿主（#hud-side / body）：主屏每次重绘都重写 #hud-root ⇒ 挂里面会被抹掉
 *   （与项目抽屉 / 泳道同一纪律）。
 */
export function mountTrophyWall(deps: TrophyWallDeps, host: HTMLElement): TrophyWallHandle {
  defineTrophyWall();
  const element = document.createElement(TROPHY_TAG) as TrophyWallElement;
  element.id = TROPHY_ELEMENT_ID;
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

/** 宿主里已经挂着的战果墙（null = 没挂）。 */
let singleton: TrophyWallHandle | null = null;

/**
 * 幂等挂载：主屏会反复重绘 ⇒ 同一个宿主上只留**一个**战果墙元素（重复挂会出现两个叠加面板）。
 *
 * why 需要它：战果墙的宿主在主屏之外（#hud-side），主屏重绘不会动它 ⇒
 *   元素的生命周期比任务看板长（与泳道编排一致：应用级视图，不是卡片级）。
 */
export function ensureTrophyWall(deps: TrophyWallDeps, host: HTMLElement): TrophyWallHandle {
  if (singleton && singleton.element.isConnected) {
    singleton.element.deps = deps;
    return singleton;
  }
  singleton = mountTrophyWall(deps, host);
  return singleton;
}

/** 当前挂着的战果墙（null = 没挂）。 */
export function getTrophyWall(): TrophyWallHandle | null {
  return singleton;
}

/** 卸掉战果墙（应用退出 / 测试清理用）。 */
export function unmountTrophyWall(): void {
  singleton?.unmount();
  singleton = null;
}
