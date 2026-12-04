/**
 * Atlas 展示与交互（task_171 / task_172）。HUD 只消费 core 的只读摘要、经
 * adapter 派 project.enter；目录注册和归档通过注入端口完成。渲染预算只决定
 * 摘要、静态缩略图和实时卡片怎么展示，不改投影，也不参与任务执行。
 */

import type {
  AtlasCopilotStatusResult,
  AtlasCopilotSubmitResult,
} from '../../core/project/atlas-copilot';
import type { AtlasProjection, AtlasUnitSummary } from '../../core/project/atlas-projection';
import { DEFAULT_TASK_DRIVER, type ProjectDriverState } from '../../core/task';
import type { WorldState } from '../../core/types';
import type { HudBusAdapter } from '../bridge/bus-adapter';
import {
  requestAtlasAgentMove,
  type AtlasMoveActionResult,
  type AtlasMovePort,
} from '../lib/atlas-move-command';
import { PromptComposer } from '../panels/prompt-composer';
import { zVar } from '../theme/layer-tokens';

import {
  ATLAS_TITLE,
  ATLAS_UNASSIGNED_TITLE,
  resolveAtlasViewModel,
  type AtlasCardModel,
  type AtlasViewModel,
} from './atlas-catalog';

export const ATLAS_SCREEN_TAG = 'strat-atlas-screen';
export const ATLAS_STATIC_REFRESH_MS = 30_000;
/** Atlas 双击项目格 → 组合根推进镜头（HUD 不直接认识 world）。 */
export const ATLAS_FOCUS_EVENT = 'stratix:atlas-focus';

export interface AtlasFocusDetail {
  readonly instanceId: string;
  readonly taskId: string | null;
}

/** 可累计探针 + 当帧卡片数；只读，供性能验收确认降级确实生效。 */
export interface AtlasRenderStats {
  readonly liveFrames: number;
  readonly staticRefreshes: number;
  readonly liveCards: number;
  readonly staticCards: number;
  readonly lightCards: number;
  readonly viewportSummaries: number;
}

export type AtlasActionResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly canceled?: boolean; readonly error?: string };

/** 组合根实现的窄端口；HUD 不认识 HTTP、Electron 或文件系统。 */
export interface AtlasScreenPort extends AtlasMovePort {
  readonly canAddProject: boolean;
  read(): Promise<AtlasProjection>;
  /** 选择本机目录并注册；用户取消返回 canceled，不算错误。 */
  addProject(): Promise<AtlasActionResult>;
  setArchived(instanceId: string, archived: boolean): Promise<AtlasActionResult>;
  submitCopilot?(prompt: string, confirmationId?: string): Promise<AtlasCopilotSubmitResult>;
  readCopilot?(requestId: string): Promise<AtlasCopilotStatusResult>;
  readDrivers?(): Promise<readonly ProjectDriverState[]>;
  claimDriver?(instanceId: string, driver: string): Promise<AtlasActionResult>;
}

export type AtlasScreenDeps = Pick<HudBusAdapter, 'dispatch' | 'subscribe'> & {
  readonly port: AtlasScreenPort | null;
};

export interface StratAtlasScreenElement extends HTMLElement {
  deps: AtlasScreenDeps | null;
  readonly model: AtlasViewModel;
  readonly projection: AtlasProjection | null;
  readonly renderStats: AtlasRenderStats;
  readonly copilotOutput: string;
  refresh(): Promise<void>;
}

const ATLAS_STYLE = `
  :host {
    all: initial;
    position: absolute;
    inset: 0;
    z-index: ${zVar('overlay')};
    display: block;
    box-sizing: border-box;
    overflow: auto;
    pointer-events: auto;
    color: var(--srf-text);
    background: var(--srf-bg);
    font-family: var(--srf-font-ui);
    font-size: var(--srf-font-size-md);
  }
  *, *::before, *::after { box-sizing: border-box; }
  button, input, textarea { font: inherit; }
  .page { width: min(1440px, 100%); min-height: 100%; margin: 0 auto; padding: var(--srf-spacing-xl); }
  .head { display: flex; align-items: flex-start; gap: var(--srf-spacing-md); flex-wrap: wrap; margin-bottom: var(--srf-spacing-lg); }
  .heading { flex: 1 1 320px; min-width: 0; }
  h1 { margin: 0; font-size: var(--srf-font-size-title); line-height: var(--srf-line-height-title); letter-spacing: .04em; }
  .sub { margin: var(--srf-spacing-xs) 0 0; color: var(--srf-text-muted); font-size: var(--srf-font-size-sm); }
  .toolbar { display: flex; align-items: center; gap: var(--srf-spacing-sm); flex-wrap: wrap; }
  .btn {
    min-height: 32px;
    padding: var(--srf-spacing-xs) var(--srf-spacing-md);
    border: var(--srf-border-width) solid var(--srf-border-strong);
    border-radius: var(--srf-radius);
    color: var(--srf-text);
    background: var(--srf-panel);
    cursor: pointer;
  }
  .btn:hover:not(:disabled), .btn:focus-visible { border-color: var(--srf-accent); color: var(--srf-accent); }
  .btn.primary { color: var(--srf-bg); background: var(--srf-accent); border-color: var(--srf-accent); }
  .btn.danger:hover:not(:disabled) { color: var(--srf-danger); border-color: var(--srf-danger); }
  .btn:disabled { opacity: .5; cursor: not-allowed; }
  .archive-toggle { display: inline-flex; align-items: center; gap: var(--srf-spacing-xs); color: var(--srf-text-muted); font-size: var(--srf-font-size-sm); cursor: pointer; }
  .archive-toggle input { accent-color: var(--srf-accent); }
  .status { min-height: 1.5em; margin: 0 0 var(--srf-spacing-md); color: var(--srf-text-muted); font-size: var(--srf-font-size-sm); }
  .status[data-tone="error"] { color: var(--srf-danger); }
  .copilot { margin: 0 0 var(--srf-spacing-lg); padding: var(--srf-spacing-md); border: var(--srf-border-width) solid var(--srf-border); border-radius: var(--srf-radius); background: var(--srf-panel); }
  .copilot-head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--srf-spacing-sm); margin-bottom: var(--srf-spacing-sm); }
  .copilot-title { margin: 0; font-size: var(--srf-font-size-lg); }
  .copilot-hint { color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); }
  .copilot-row { display: flex; align-items: flex-end; gap: var(--srf-spacing-sm); }
  .copilot-input { flex: 1; min-width: 0; min-height: 40px; max-height: 240px; resize: none; padding: var(--srf-spacing-sm); border: var(--srf-border-width) solid var(--srf-border-strong); border-radius: var(--srf-radius); color: var(--srf-text); background: var(--srf-bg); line-height: 20px; }
  .copilot-input:focus { border-color: var(--srf-accent); outline: none; }
  .copilot-send { flex: 0 0 auto; min-height: 40px; }
  .copilot-output { margin: var(--srf-spacing-sm) 0 0; color: var(--srf-text); font-size: var(--srf-font-size-sm); white-space: pre-wrap; overflow-wrap: anywhere; }
  .copilot-output[data-tone="error"] { color: var(--srf-danger); }
  .copilot-output:empty { display: none; }
  .driver-status { display: flex; align-items: center; gap: var(--srf-spacing-sm); flex-wrap: wrap; margin: 0 0 var(--srf-spacing-sm); padding: var(--srf-spacing-sm); color: var(--srf-accent); border: var(--srf-border-width) solid var(--srf-accent); border-radius: var(--srf-radius); background: var(--srf-bg); font-size: var(--srf-font-size-sm); }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(300px, 100%), 1fr)); gap: var(--srf-spacing-lg); }
  .card {
    position: relative;
    display: flex;
    flex-direction: column;
    min-width: 0;
    overflow: hidden;
    border: var(--srf-border-width) solid var(--srf-border);
    border-radius: var(--srf-radius);
    background: var(--srf-panel);
    box-shadow: var(--srf-shadow);
    cursor: pointer;
    transition: border-color var(--srf-motion-hover), transform var(--srf-motion-hover);
  }
  .card:hover, .card:focus-visible { border-color: var(--srf-accent); transform: translateY(-2px); outline: none; }
  .card[data-active-tasks="true"] { border-color: var(--srf-success); }
  .card[data-archived="true"], .card[data-enterable="false"] { opacity: .68; }
  .card[data-archived="true"] { cursor: default; }
  .card-head { display: flex; align-items: flex-start; gap: var(--srf-spacing-sm); padding: var(--srf-spacing-md); }
  .identity { min-width: 0; flex: 1 1 auto; }
  .status-dot { flex: 0 0 auto; width: 9px; height: 9px; margin-top: .45em; border-radius: 50%; background: var(--srf-text-disabled); }
  .status-dot[data-status-color="green"] { background: var(--srf-success); }
  .status-dot[data-status-color="red"] { background: var(--srf-danger); }
  .name { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: var(--srf-font-weight-semibold); font-size: var(--srf-font-size-lg); }
  .meta { display: block; margin-top: var(--srf-spacing-xxs); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); }
  .archive-action { flex: 0 0 auto; min-height: 26px; padding: 0 var(--srf-spacing-sm); font-size: var(--srf-font-size-xs); }
  .badges { display: flex; gap: var(--srf-spacing-xs); flex-wrap: wrap; padding: 0 var(--srf-spacing-md) var(--srf-spacing-md); }
  .badge { display: inline-flex; align-items: center; gap: var(--srf-spacing-xxs); padding: 1px var(--srf-spacing-sm); border: var(--srf-border-width) solid var(--srf-border); border-radius: var(--srf-radius-pill); color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); font-variant-numeric: tabular-nums; }
  .badge[data-kind="active"] { color: var(--srf-success); border-color: var(--srf-success); }
  .badge[data-kind="unread"] { color: var(--srf-accent); border-color: var(--srf-accent); }
  .badge[data-kind="anomaly"], .badge[data-kind="missing"] { color: var(--srf-danger); border-color: var(--srf-danger); }
  .battlefield {
    position: relative;
    min-height: 150px;
    margin: 0 var(--srf-spacing-md);
    overflow: hidden;
    border: var(--srf-border-width) solid var(--srf-border);
    border-radius: var(--srf-radius);
    background-color: var(--srf-panel-elevated);
    background-image: linear-gradient(var(--srf-border) var(--srf-border-width), transparent var(--srf-border-width)), linear-gradient(90deg, var(--srf-border) var(--srf-border-width), transparent var(--srf-border-width));
    background-size: 24px 24px;
  }
  .card[data-render-mode="static"] .battlefield { background-size: 32px 32px; }
  .card[data-render-mode="light"] .battlefield { min-height: 56px; background-image: none; }
  .card[data-render-mode="light"], .card[data-viewport="outside"] { box-shadow: none; }
  .card[data-viewport="outside"] { min-height: 126px; }
  .units { position: absolute; inset: 0; display: flex; align-content: center; align-items: center; justify-content: center; gap: var(--srf-spacing-md); flex-wrap: wrap; padding: var(--srf-spacing-lg); }
  .unit { position: relative; display: inline-flex; flex-direction: column; align-items: center; gap: var(--srf-spacing-xxs); min-width: 42px; max-width: 76px; color: var(--srf-text-muted); }
  .agent-icon {
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    border: 2px solid var(--srf-text-disabled);
    border-radius: 50%;
    color: var(--srf-text);
    background: var(--srf-panel);
    font-weight: var(--srf-font-weight-bold);
    box-shadow: 0 0 0 3px var(--srf-panel);
  }
  .unit[data-status-color="green"] .agent-icon { border-color: var(--srf-success); }
  .unit[data-status-color="red"] .agent-icon { border-color: var(--srf-danger); }
  .unit[data-status-color="blue"] .agent-icon { border-color: var(--srf-accent); }
  .unit[data-status-color="dark"] { opacity: .48; }
  .unit[data-status-color="dark"] .agent-icon { border-color: var(--srf-border-strong); }
  .unit[draggable="true"] { cursor: grab; }
  .unit[data-dragging="true"] { opacity: .45; }
  [data-drop-active="true"] { outline: 2px solid var(--srf-accent); outline-offset: 2px; }
  .card[data-render-mode="live"] .unit[data-status="executing"] .agent-icon { animation: atlas-work var(--srf-motion-environment) ease-in-out infinite; }
  .unit-name { width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: center; font-size: var(--srf-font-size-xs); }
  .empty-units { align-self: center; color: var(--srf-text-disabled); font-size: var(--srf-font-size-sm); }
  .card-foot { display: flex; align-items: center; justify-content: space-between; gap: var(--srf-spacing-sm); padding: var(--srf-spacing-md); }
  .enter-hint { color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); }
  .section { margin-top: var(--srf-spacing-xl); }
  .section-head { display: flex; align-items: baseline; gap: var(--srf-spacing-sm); margin: 0 0 var(--srf-spacing-md); }
  .section-title { margin: 0; font-size: var(--srf-font-size-lg); }
  .section-sub { color: var(--srf-text-muted); font-size: var(--srf-font-size-sm); }
  .unassigned { padding: var(--srf-spacing-lg); border: var(--srf-border-width) dashed var(--srf-border-strong); border-radius: var(--srf-radius); background: var(--srf-panel); }
  .unassigned .units { position: static; justify-content: flex-start; min-height: 54px; padding: 0; }
  .empty { padding: var(--srf-spacing-xl); border: var(--srf-border-width) dashed var(--srf-border-strong); border-radius: var(--srf-radius); text-align: center; color: var(--srf-text-muted); }
  .empty[hidden], [hidden] { display: none !important; }
  @keyframes atlas-work { 50% { transform: translateY(-4px); } }
  @media (max-width: 640px) { .page { padding: var(--srf-spacing-md); } .grid { grid-template-columns: 1fr; } }
  @media (prefers-reduced-motion: reduce) { .card { transition: none; } .agent-icon { animation: none !important; } }
`;

const UNIT_STATUS_LABEL: Readonly<Record<AtlasUnitSummary['status'], string>> = {
  idle: '空闲',
  executing: '执行中',
  failed: '失败',
  completed: '完成',
  offline: '离线',
};

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function buildUnit(unit: AtlasUnitSummary): HTMLElement {
  const el = element('span', 'unit');
  el.draggable = true;
  el.dataset.role = 'unit';
  el.dataset.unitId = unit.id;
  el.dataset.status = unit.status;
  el.dataset.statusColor = unit.statusColor;
  el.title = `${unit.name} · ${UNIT_STATUS_LABEL[unit.status]}`;
  el.setAttribute('aria-label', el.title);
  el.append(
    element('span', 'agent-icon', unit.name.trim().slice(0, 1) || '?'),
    element('span', 'unit-name', unit.name),
  );
  return el;
}

function badge(label: string, value: string | number, kind?: string): HTMLElement {
  const el = element('span', 'badge', `${label} ${value}`);
  el.dataset.role = kind ? `${kind}-badge` : 'badge';
  if (kind) el.dataset.kind = kind;
  return el;
}

function buildCard(
  card: AtlasCardModel,
  inViewport = true,
  driver?: ProjectDriverState,
): HTMLElement {
  const el = element('article', 'card');
  // 轻量降级与视口外摘要都只保留名称、状态色和计数，不创建单位/战场节点。
  const summaryOnly = card.renderMode === 'light' || !inViewport;
  el.dataset.role = 'project-card';
  el.dataset.instanceId = card.instanceId;
  el.dataset.archived = String(card.archived);
  el.dataset.active = String(card.active);
  el.dataset.activeTasks = String(card.activeTaskCount > 0);
  if (card.currentTaskId) el.dataset.taskId = card.currentTaskId;
  el.dataset.enterable = String(card.enterable);
  el.dataset.renderMode = card.renderMode;
  el.dataset.viewport = inViewport ? 'inside' : 'outside';
  el.dataset.renderDetail = summaryOnly ? 'summary' : 'full';
  el.tabIndex = card.enterable ? 0 : -1;
  el.setAttribute('role', 'button');
  el.setAttribute('aria-label', `${card.enterable ? '进入' : ''}${card.projectName}`.trim());
  el.setAttribute('aria-disabled', String(!card.enterable));

  const head = element('div', 'card-head');
  const status = element('span', 'status-dot');
  status.dataset.statusColor = card.anomalyLabels.length > 0 ? 'red' : card.active ? 'green' : 'gray';
  status.title = card.active ? '近期活跃' : '空闲';
  head.appendChild(status);
  const identity = element('div', 'identity');
  const name = element('span', 'name', card.projectName);
  name.dataset.role = 'project-name';
  name.title = card.projectName;
  identity.appendChild(name);
  if (!summaryOnly) {
    const branch = element('span', 'meta', card.branch);
    branch.dataset.role = 'branch';
    const path = element('span', 'meta', card.pathLabel);
    path.dataset.role = 'path';
    path.title = card.path;
    identity.append(branch, path);
  }
  head.appendChild(identity);
  if (!card.sandbox) {
    const archive = element('button', 'btn archive-action', card.archived ? '取消归档' : '归档');
    archive.type = 'button';
    archive.dataset.action = card.archived ? 'unarchive' : 'archive';
    archive.dataset.instanceId = card.instanceId;
    head.appendChild(archive);
  }
  el.appendChild(head);

  const badges = element('div', 'badges');
  badges.append(
    badge('Agent', card.units.length),
    badge('活跃任务', card.activeTaskCount, card.activeTaskCount > 0 ? 'active' : undefined),
    badge('未读', card.unreadNotificationCount, card.unreadNotificationCount > 0 ? 'unread' : undefined),
  );
  if (card.sandbox) badges.appendChild(badge('', '默认沙盒'));
  if (driver && driver.driver !== DEFAULT_TASK_DRIVER) {
    const external = badge('外部驱动', driver.driver, 'anomaly');
    external.dataset.role = 'external-driver-badge';
    badges.appendChild(external);
  }
  for (const label of card.anomalyLabels) {
    badges.appendChild(badge('', label, label === '目录丢失' ? 'missing' : 'anomaly'));
  }
  el.appendChild(badges);

  if (!summaryOnly) {
    const battlefield = element('div', 'battlefield');
    battlefield.dataset.role = 'battlefield';
    battlefield.dataset.thumbnail = card.renderMode;
    const units = element('div', 'units');
    if (card.units.length === 0) units.appendChild(element('span', 'empty-units', '暂无 Agent'));
    else for (const unit of card.units) units.appendChild(buildUnit(unit));
    battlefield.appendChild(units);
    el.appendChild(battlefield);

    const foot = element('div', 'card-foot');
    foot.appendChild(element('span', 'enter-hint', card.archived
      ? '已归档 · 数据保留'
      : card.active ? '近期活跃' : '空闲'));
    const enter = element('button', 'btn primary', card.archived ? '已收起' : '进入项目');
    enter.type = 'button';
    enter.dataset.role = 'enter';
    enter.dataset.action = 'enter';
    enter.dataset.instanceId = card.instanceId;
    enter.disabled = !card.enterable;
    enter.title = card.enterHint;
    foot.appendChild(enter);
    el.appendChild(foot);
  }
  return el;
}

export function defineAtlasScreen(): typeof HTMLElement {
  const existing = customElements.get(ATLAS_SCREEN_TAG);
  if (existing) return existing as unknown as typeof HTMLElement;

  class AtlasScreen extends HTMLElement implements StratAtlasScreenElement {
    private _deps: AtlasScreenDeps | null = null;
    private _state: WorldState | null = null;
    private _projection: AtlasProjection | null = null;
    private _drivers: readonly ProjectDriverState[] = [];
    private _model: AtlasViewModel = resolveAtlasViewModel(null, null);
    private _unsubscribe: (() => void) | null = null;
    private _showArchived = false;
    private _requestVersion = 0;
    private _busy = false;
    private _draggedUnitId: string | null = null;
    private _connected = false;
    private _staticRefreshTimer: ReturnType<typeof setInterval> | null = null;
    private _copilotPollTimer: ReturnType<typeof setTimeout> | null = null;
    private _composer: PromptComposer | null = null;
    private _copilotBusy = false;
    private _copilotOutput = '';
    private _pendingConfirmationId: string | null = null;
    private _activeCopilotRequestId: string | null = null;
    private _copilotInteraction = 0;
    private _liveFrameRequest: number | null = null;
    private _viewportObserver: IntersectionObserver | null = null;
    private readonly _visibleInstanceIds = new Set<string>();
    private _liveFrameCount = 0;
    private _staticRefreshCount = 0;
    private _renderStats: AtlasRenderStats = {
      liveFrames: 0,
      staticRefreshes: 0,
      liveCards: 0,
      staticCards: 0,
      lightCards: 0,
      viewportSummaries: 0,
    };

    get deps(): AtlasScreenDeps | null { return this._deps; }
    set deps(value: AtlasScreenDeps | null) {
      this._deps = value;
      if (this._connected) {
        this.bindAdapter();
        void this.refresh();
      }
    }
    get model(): AtlasViewModel { return this._model; }
    get projection(): AtlasProjection | null { return this._projection; }
    get renderStats(): AtlasRenderStats {
      return {
        ...this._renderStats,
        liveFrames: this._liveFrameCount,
        staticRefreshes: this._staticRefreshCount,
      };
    }

    get copilotOutput(): string { return this._copilotOutput; }

    connectedCallback(): void {
      this._connected = true;
      if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
      const root = this.shadowRoot;
      if (!root) return;
      root.innerHTML = `
        <style>${ATLAS_STYLE}</style>
        <main class="page" data-role="atlas">
          <header class="head">
            <div class="heading">
              <h1>${ATLAS_TITLE} <span class="sub">Atlas</span></h1>
              <p class="sub" data-role="summary">正在读取项目摘要…</p>
            </div>
            <div class="toolbar">
              <button class="btn primary" type="button" data-action="add" data-role="add">添加项目</button>
              <button class="btn" type="button" data-action="refresh" data-role="refresh">刷新</button>
              <label class="archive-toggle"><input type="checkbox" data-role="show-archived">显示已归档</label>
            </div>
          </header>
          <section class="copilot" aria-label="Atlas 全局副驾">
            <div class="copilot-head">
              <h2 class="copilot-title">全局副驾</h2>
              <span class="copilot-hint">常驻会话 + 全局 MCP · 歧义先确认 · CLI 不可用时明确降级</span>
              <button class="btn" type="button" data-action="copilot-settings" data-role="copilot-settings">配置模型与副驾</button>
            </div>
            <div class="driver-status" data-role="driver-status" aria-live="polite" hidden></div>
            <div class="copilot-row">
              <textarea class="copilot-input" data-role="copilot-input" rows="1" aria-label="告诉全局副驾要完成的工作" placeholder="例如：让 Alpha 修复接口，然后让 Beta 更新页面"></textarea>
              <button class="btn primary copilot-send" type="button" data-action="copilot-submit" data-role="copilot-submit">发送</button>
            </div>
            <div class="copilot-output" data-role="copilot-output" aria-live="polite"></div>
          </section>
          <p class="status" data-role="status" aria-live="polite"></p>
          <div class="empty" data-role="empty" hidden>还没有项目。点击「添加项目」选择一个本机目录。</div>
          <section class="grid" data-role="grid" aria-label="项目地图"></section>
          <section class="section" data-role="archived-section" hidden>
            <div class="section-head"><h2 class="section-title">已归档</h2><span class="section-sub">数据仍保留，可随时恢复</span></div>
            <div class="grid" data-role="archived-grid"></div>
          </section>
          <section class="section" data-role="unassigned-section">
            <div class="section-head"><h2 class="section-title">${ATLAS_UNASSIGNED_TITLE}</h2><span class="section-sub" data-role="unassigned-count"></span></div>
            <div class="unassigned"><div class="units" data-role="unassigned"></div></div>
          </section>
        </main>`;
      root.addEventListener('click', this.onClick);
      root.addEventListener('dblclick', this.onDoubleClick);
      root.addEventListener('keydown', this.onKeydown);
      root.addEventListener('dragstart', this.onDragStart);
      root.addEventListener('dragover', this.onDragOver);
      root.addEventListener('drop', this.onDrop);
      root.addEventListener('dragend', this.onDragEnd);
      root.querySelector('[data-role="show-archived"]')?.addEventListener('change', this.onArchiveToggle);
      const composerInput = root.querySelector<HTMLTextAreaElement>('[data-role="copilot-input"]');
      if (composerInput) {
        this._composer = new PromptComposer(composerInput, {
          storageKey: 'stratix.atlas.copilot.history.v1',
          onSubmit: (raw) => { void this.submitCopilot(raw); },
        });
      }
      this.bindAdapter();
      this.renderCopilot();
      void this.refresh();
    }

    disconnectedCallback(): void {
      this._connected = false;
      this._requestVersion += 1;
      this.stopStaticRefresh();
      this.stopLiveLoop();
      this.stopCopilotPolling();
      this._copilotInteraction += 1;
      this._activeCopilotRequestId = null;
      this._copilotBusy = false;
      this._composer?.destroy();
      this._composer = null;
      this._viewportObserver?.disconnect();
      this._viewportObserver = null;
      this._visibleInstanceIds.clear();
      this._unsubscribe?.();
      this._unsubscribe = null;
      const root = this.shadowRoot;
      root?.removeEventListener('click', this.onClick);
      root?.removeEventListener('dblclick', this.onDoubleClick);
      root?.removeEventListener('keydown', this.onKeydown);
      root?.removeEventListener('dragstart', this.onDragStart);
      root?.removeEventListener('dragover', this.onDragOver);
      root?.removeEventListener('drop', this.onDrop);
      root?.removeEventListener('dragend', this.onDragEnd);
      root?.querySelector('[data-role="show-archived"]')?.removeEventListener('change', this.onArchiveToggle);
    }

    async refresh(): Promise<void> {
      const port = this._deps?.port;
      const version = ++this._requestVersion;
      if (!port) {
        this.setStatus('Atlas 数据端口未连接', true);
        this.render();
        return;
      }
      if (!this._projection) this.setStatus('正在读取真实项目与 Agent 状态…');
      try {
        const [projection, drivers] = await Promise.all([
          port.read(),
          port.readDrivers?.() ?? Promise.resolve([]),
        ]);
        if (!this._connected || version !== this._requestVersion) return;
        this._projection = projection;
        this._drivers = drivers;
        this.setStatus('');
      } catch (error) {
        if (!this._connected || version !== this._requestVersion) return;
        this.setStatus(error instanceof Error ? error.message : String(error), true);
      }
      this.render();
    }

    private bindAdapter(): void {
      this._unsubscribe?.();
      this._unsubscribe = null;
      const deps = this._deps;
      if (!deps || !this._connected) return;
      let previousActive: string | null | undefined = this._state?.activeInstanceId;
      this._unsubscribe = deps.subscribe((state) => {
        const nextActive = state.activeInstanceId;
        const shouldRender = !this._state
          || this._state.units !== state.units
          || this._state.tasks !== state.tasks
          || this._state.projectInstances !== state.projectInstances
          || this._state.activeInstanceId !== nextActive;
        this._state = state;
        if (shouldRender) this.render();
        // 返回全局后重读非活跃实例的真实摘要；普通广播只更新本地待分配区。
        if (previousActive != null && nextActive === null) void this.refresh();
        previousActive = nextActive;
      });
    }

    private query<T extends HTMLElement>(role: string): T | null {
      return this.shadowRoot?.querySelector<T>(`[data-role="${role}"]`) ?? null;
    }

    private setStatus(text: string, error = false): void {
      const status = this.query('status');
      if (!status) return;
      status.textContent = text;
      status.dataset.tone = error ? 'error' : 'info';
    }

    private render(): void {
      if (!this.shadowRoot || !this._connected) return;
      this._model = resolveAtlasViewModel(this._projection, this._state, this._showArchived);
      const model = this._model;
      const summary = this.query('summary');
      if (summary) summary.textContent = `${model.cards.length} 个项目同屏 · ${model.activeInstanceCount} 个活跃 · ${model.archivedCount} 个已归档`;
      const empty = this.query('empty');
      if (empty) empty.hidden = !model.empty;
      const grid = this.query('grid');
      if (grid) grid.hidden = model.empty;
      const archivedSection = this.query('archived-section');
      if (archivedSection) archivedSection.hidden = !this._showArchived || model.archivedCards.length === 0;
      this.renderProjectCards();
      const archivedToggle = this.query<HTMLInputElement>('show-archived');
      if (archivedToggle) {
        archivedToggle.checked = this._showArchived;
        archivedToggle.disabled = model.archivedCount === 0;
      }
      const add = this.query<HTMLButtonElement>('add');
      if (add) {
        add.disabled = this._busy || this._deps?.port?.canAddProject !== true;
        add.title = this._deps?.port?.canAddProject === true ? '选择本机目录并注册为 Instance' : '当前环境没有本机目录选择器';
      }
      const refresh = this.query<HTMLButtonElement>('refresh');
      if (refresh) refresh.disabled = this._busy || !this._deps?.port;
      const unassigned = this.query('unassigned');
      if (unassigned) {
        if (model.unassignedUnits.length === 0) {
          unassigned.replaceChildren(element('span', 'empty-units', '没有未归属 Agent'));
        } else {
          unassigned.replaceChildren(...model.unassignedUnits.map(buildUnit));
        }
      }
      const count = this.query('unassigned-count');
      if (count) count.textContent = `${model.unassignedUnits.length} 个未归属 Agent`;
      this.renderCopilot();
    }

    private renderCopilot(): void {
      this.renderDriverStatus();
      const submit = this.query<HTMLButtonElement>('copilot-submit');
      if (submit) {
        submit.disabled = this._copilotBusy || !this._deps?.port?.submitCopilot;
        submit.textContent = this._copilotBusy ? '发送中…' : '发送';
      }
      const output = this.query('copilot-output');
      if (output) output.textContent = this._copilotOutput;
    }

    private renderDriverStatus(): void {
      const status = this.query('driver-status');
      if (!status) return;
      const external = this._drivers.filter((state) => state.driver !== DEFAULT_TASK_DRIVER);
      status.hidden = external.length === 0;
      if (external.length === 0) {
        status.replaceChildren();
        return;
      }
      const cards = [...this._model.cards, ...this._model.archivedCards];
      const label = external.map((state) => {
        const project = cards.find((card) => card.instanceId === state.instanceId)?.projectName ?? state.instanceId;
        return `${project}（${state.driver}）`;
      }).join('、');
      status.replaceChildren(element(
        'span',
        undefined,
        `当前由外部 agent 驱动：${label}。内置副驾在这些项目仅只读观察与解释，不会派单。`,
      ));
      for (const state of external) {
        const reclaim = element('button', 'btn', '交还内置副驾');
        reclaim.type = 'button';
        reclaim.dataset.action = 'claim-copilot';
        reclaim.dataset.instanceId = state.instanceId;
        status.appendChild(reclaim);
      }
    }

    private setCopilotOutput(text: string, error = false): void {
      this._copilotOutput = text;
      const output = this.query('copilot-output');
      if (output) {
        output.textContent = text;
        output.dataset.tone = error ? 'error' : 'info';
      }
    }

    private copilotResultText(result: AtlasCopilotSubmitResult, text: string): string {
      if (result.degraded) {
        return `【已降级为规则路由】${result.degradationReason ?? '常驻 CLI 会话不可用'}\n${text}`;
      }
      if (result.kind === 'responded') return `【常驻会话 · 全局 MCP】\n${text}`;
      return text;
    }

    private stopCopilotPolling(): void {
      if (this._copilotPollTimer !== null) clearTimeout(this._copilotPollTimer);
      this._copilotPollTimer = null;
    }

    private scheduleCopilotPoll(requestId: string): void {
      this.stopCopilotPolling();
      if (!this._deps?.port?.readCopilot) return;
      const interaction = this._copilotInteraction;
      this._copilotPollTimer = setTimeout(() => {
        this._copilotPollTimer = null;
        void this.pollCopilot(requestId, interaction);
      }, 500);
    }

    private async pollCopilot(requestId: string, interaction: number): Promise<void> {
      const read = this._deps?.port?.readCopilot;
      if (!read || !this._connected) return;
      try {
        const result = await read(requestId);
        if (!this._connected || interaction !== this._copilotInteraction
          || this._activeCopilotRequestId !== requestId) return;
        this.setCopilotOutput(this.copilotResultText(result, result.reply));
        if (!result.done) this.scheduleCopilotPoll(requestId);
      } catch (error) {
        if (interaction !== this._copilotInteraction) return;
        this.setCopilotOutput(`全局结果读取失败：${error instanceof Error ? error.message : String(error)}`, true);
      }
    }

    private async submitCopilot(raw: string): Promise<void> {
      const prompt = raw.trim();
      if (!prompt || this._copilotBusy) return;
      const submit = this._deps?.port?.submitCopilot;
      if (!submit) {
        this.setCopilotOutput('Atlas 副驾服务未连接，这次没有派单', true);
        return;
      }
      if (prompt.startsWith('/')) {
        this.setCopilotOutput('/ 命令仍在项目内命令面板直发；这里请输入自然语言工作指令');
        return;
      }
      this.stopCopilotPolling();
      const interaction = ++this._copilotInteraction;
      this._copilotBusy = true;
      this.setCopilotOutput(this._pendingConfirmationId ? '正在确认路由…' : '正在理解指令并路由…');
      this.renderCopilot();
      try {
        const result = await submit(prompt, this._pendingConfirmationId ?? undefined);
        if (!this._connected || interaction !== this._copilotInteraction) return;
        this._composer?.clear();
        if (result.kind === 'confirmation-required') {
          this._pendingConfirmationId = result.requestId;
          this._activeCopilotRequestId = null;
          this.setCopilotOutput(this.copilotResultText(
            result,
            `${result.question}\n回复「对」确认；确认前不会派单。`,
          ));
          return;
        }
        this._pendingConfirmationId = null;
        if (result.kind === 'rejected') {
          this._activeCopilotRequestId = null;
          this.setCopilotOutput(this.copilotResultText(result, result.error), true);
          return;
        }
        if (result.kind === 'responded') {
          this._activeCopilotRequestId = null;
          this.setCopilotOutput(this.copilotResultText(result, result.reply));
          return;
        }
        this._activeCopilotRequestId = result.requestId;
        this.setCopilotOutput(this.copilotResultText(result, result.reply));
        if (!result.done) this.scheduleCopilotPoll(result.requestId);
      } catch (error) {
        if (interaction === this._copilotInteraction) {
          this.setCopilotOutput(error instanceof Error ? error.message : String(error), true);
        }
      } finally {
        if (interaction === this._copilotInteraction) {
          this._copilotBusy = false;
          this.renderCopilot();
        }
      }
    }

    private renderProjectCards(): void {
      this._viewportObserver?.disconnect();
      this._viewportObserver = null;
      let liveCards = 0;
      let staticCards = 0;
      let lightCards = 0;
      let viewportSummaries = 0;
      const nodes: HTMLElement[] = [];

      const appendCards = (cards: readonly AtlasCardModel[], role: string): void => {
        const grid = this.query(role);
        if (!grid) return;
        const rendered = cards.map((card) => {
          const inViewport = typeof IntersectionObserver === 'undefined'
            || this._visibleInstanceIds.has(card.instanceId);
          if (!inViewport) viewportSummaries += 1;
          else if (card.renderMode === 'live') liveCards += 1;
          else if (card.renderMode === 'static') staticCards += 1;
          else lightCards += 1;
          const node = buildCard(
            card,
            inViewport,
            this._drivers.find((state) => state.instanceId === card.instanceId),
          );
          nodes.push(node);
          return node;
        });
        grid.replaceChildren(...rendered);
      };
      appendCards(this._model.cards, 'grid');
      appendCards(this._model.archivedCards, 'archived-grid');
      this._renderStats = {
        liveFrames: this._liveFrameCount,
        staticRefreshes: this._staticRefreshCount,
        liveCards,
        staticCards,
        lightCards,
        viewportSummaries,
      };

      // 没有 IO 的旧环境保持完整展示；支持 IO 的浏览器先给摘要，再只展开可见格。
      if (typeof IntersectionObserver !== 'undefined' && nodes.length > 0) {
        this._viewportObserver = new IntersectionObserver(this.onViewportChange);
        for (const node of nodes) this._viewportObserver.observe(node);
      }
      this.syncLiveLoop();
      this.syncStaticRefresh();
    }

    private onViewportChange = (entries: readonly IntersectionObserverEntry[]): void => {
      let changed = false;
      for (const entry of entries) {
        const instanceId = (entry.target as HTMLElement).dataset.instanceId;
        if (!instanceId) continue;
        const wasVisible = this._visibleInstanceIds.has(instanceId);
        if (entry.isIntersecting) this._visibleInstanceIds.add(instanceId);
        else this._visibleInstanceIds.delete(instanceId);
        if (wasVisible !== entry.isIntersecting) changed = true;
      }
      if (changed && this._connected) this.renderProjectCards();
    };

    private syncStaticRefresh(): void {
      const needsRefresh = this._connected
        && this._deps?.port != null
        && [...this._model.cards, ...this._model.archivedCards].some((card) => !card.active);
      if (!needsRefresh) {
        this.stopStaticRefresh();
        return;
      }
      if (this._staticRefreshTimer !== null) return;
      this._staticRefreshTimer = setInterval(() => {
        if (!this._connected || !this._deps?.port) return;
        this._staticRefreshCount += 1;
        void this.refresh();
      }, ATLAS_STATIC_REFRESH_MS);
    }

    private stopStaticRefresh(): void {
      if (this._staticRefreshTimer !== null) clearInterval(this._staticRefreshTimer);
      this._staticRefreshTimer = null;
    }

    private syncLiveLoop(): void {
      const shouldRun = this._connected
        && this._renderStats.liveCards > 0
        && typeof requestAnimationFrame === 'function';
      if (!shouldRun) {
        this.stopLiveLoop();
        return;
      }
      if (this._liveFrameRequest === null) {
        this._liveFrameRequest = requestAnimationFrame(this.onLiveFrame);
      }
    }

    private onLiveFrame = (): void => {
      this._liveFrameRequest = null;
      if (!this._connected || this._renderStats.liveCards === 0) return;
      // CSS 负责连续动画；这个 RAF 是活跃卡片独占的实时调度探针，静态/轻量/屏外格永不进入。
      this._liveFrameCount += 1;
      this.syncLiveLoop();
    };

    private stopLiveLoop(): void {
      if (this._liveFrameRequest !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this._liveFrameRequest);
      }
      this._liveFrameRequest = null;
    }

    private enter(instanceId: string): void {
      if (this._busy) return;
      if (this._state?.activeInstanceId === instanceId) return;
      const card = [...this._model.cards, ...this._model.archivedCards]
        .find((item) => item.instanceId === instanceId);
      if (!card?.enterable) return;
      this._deps?.dispatch({ type: 'project.enter', instanceId });
    }

    private async mutate(action: () => Promise<AtlasActionResult>): Promise<void> {
      if (this._busy) return;
      this._busy = true;
      this.setStatus('正在更新项目…');
      this.render();
      try {
        const result = await action();
        if (!result.ok) {
          this.setStatus(result.canceled ? '' : result.error ?? '操作失败', !result.canceled);
          return;
        }
        await this.refresh();
      } catch (error) {
        this.setStatus(error instanceof Error ? error.message : String(error), true);
      } finally {
        if (this._connected) {
          this._busy = false;
          this.render();
        }
      }
    }

    private async moveAgent(unitId: string, targetInstanceId: string | null): Promise<AtlasMoveActionResult> {
      if (this._busy) return { ok: false, error: '另一个 Atlas 操作仍在进行' };
      this._busy = true;
      this.setStatus('正在移动 Agent…');
      this.render();
      try {
        const result = await requestAtlasAgentMove(this, { unitId, targetInstanceId });
        if (result.ok) {
          this.setStatus(targetInstanceId === null ? 'Agent 已移回待分配区' : 'Agent 已加入目标项目');
          await this.refresh();
        } else {
          this.setStatus(result.error ?? '移动失败', result.canceled !== true);
        }
        return result;
      } catch (error) {
        const result = { ok: false as const, error: error instanceof Error ? error.message : String(error) };
        this.setStatus(result.error, true);
        return result;
      } finally {
        if (this._connected) {
          this._busy = false;
          this.render();
        }
      }
    }

    private onDragStart = (event: Event): void => {
      const drag = event as DragEvent;
      const unit = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-role="unit"]');
      const unitId = unit?.dataset.unitId;
      if (!unit || !unitId || this._busy) {
        event.preventDefault();
        return;
      }
      this._draggedUnitId = unitId;
      unit.dataset.dragging = 'true';
      if (drag.dataTransfer) {
        drag.dataTransfer.effectAllowed = 'move';
        drag.dataTransfer.setData('application/x-stratix-agent', unitId);
        drag.dataTransfer.setData('text/plain', unitId);
      }
    };

    private onDragOver = (event: Event): void => {
      if (!this._draggedUnitId) return;
      const target = event.target as HTMLElement | null;
      const dropTarget = target?.closest<HTMLElement>('[data-role="project-card"], [data-role="unassigned"]');
      if (!dropTarget) return;
      event.preventDefault();
      dropTarget.dataset.dropActive = 'true';
    };

    private onDrop = (event: Event): void => {
      const drag = event as DragEvent;
      const target = event.target as HTMLElement | null;
      const dropTarget = target?.closest<HTMLElement>('[data-role="project-card"], [data-role="unassigned"]');
      const unitId = drag.dataTransfer?.getData('application/x-stratix-agent') || this._draggedUnitId;
      if (!dropTarget || !unitId) return;
      event.preventDefault();
      event.stopPropagation();
      const targetInstanceId = dropTarget.dataset.instanceId ?? null;
      this.clearDragState();
      void this.moveAgent(unitId, targetInstanceId);
    };

    private onDragEnd = (): void => {
      this.clearDragState();
    };

    private clearDragState(): void {
      this._draggedUnitId = null;
      this.shadowRoot?.querySelectorAll<HTMLElement>('[data-dragging], [data-drop-active]').forEach((node) => {
        delete node.dataset.dragging;
        delete node.dataset.dropActive;
      });
    }

    private onClick = (event: Event): void => {
      const target = event.target as HTMLElement | null;
      const action = target?.closest<HTMLElement>('[data-action]');
      if (action) {
        const kind = action.dataset.action;
        if (kind === 'refresh') { void this.refresh(); return; }
        if (kind === 'copilot-settings') {
          this._deps?.dispatch({ type: 'ui.navigate', screen: 'settings' });
          return;
        }
        if (kind === 'copilot-submit') {
          if (this._composer) void this.submitCopilot(this._composer.value);
          return;
        }
        if (kind === 'add') {
          const port = this._deps?.port;
          if (port) void this.mutate(() => port.addProject());
          return;
        }
        const instanceId = action.dataset.instanceId;
        if (!instanceId) return;
        if (kind === 'claim-copilot') {
          const port = this._deps?.port;
          if (port?.claimDriver) void this.mutate(() => port.claimDriver!(instanceId, DEFAULT_TASK_DRIVER));
          return;
        }
        if (kind === 'enter') { this.enter(instanceId); return; }
        if (kind === 'archive' || kind === 'unarchive') {
          const port = this._deps?.port;
          if (port) void this.mutate(() => port.setArchived(instanceId, kind === 'archive'));
        }
        return;
      }
      const card = target?.closest<HTMLElement>('[data-role="project-card"]');
      // 第二次 click 交给 dblclick；否则一次双击会重复进入同一 Instance。
      if ((event as MouseEvent).detail > 1) return;
      if (card?.dataset.instanceId) this.enter(card.dataset.instanceId);
    };

    private onDoubleClick = (event: Event): void => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('[data-action="archive"], [data-action="unarchive"]')) return;
      const card = target?.closest<HTMLElement>('[data-role="project-card"]');
      const instanceId = card?.dataset.instanceId;
      if (!instanceId) return;
      event.preventDefault();
      // 原生 dblclick 前已有一次 click 负责进入；这里只推进镜头，避免重复 project.enter。
      const detail: AtlasFocusDetail = { instanceId, taskId: card?.dataset.taskId ?? null };
      this.dispatchEvent(new CustomEvent<AtlasFocusDetail>(ATLAS_FOCUS_EVENT, {
        bubbles: true,
        composed: true,
        detail,
      }));
    };

    private onKeydown = (event: Event): void => {
      const keyboard = event as KeyboardEvent;
      if (keyboard.key !== 'Enter' && keyboard.key !== ' ') return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('button, input')) return;
      const card = target?.closest<HTMLElement>('[data-role="project-card"]');
      if (!card?.dataset.instanceId) return;
      event.preventDefault();
      this.enter(card.dataset.instanceId);
    };

    private onArchiveToggle = (event: Event): void => {
      this._showArchived = (event.target as HTMLInputElement).checked;
      this.render();
    };
  }

  customElements.define(ATLAS_SCREEN_TAG, AtlasScreen);
  return AtlasScreen as unknown as typeof HTMLElement;
}

export function mountAtlasScreen(
  deps: AtlasScreenDeps,
  host: HTMLElement,
): { readonly element: StratAtlasScreenElement; readonly unmount: () => void } {
  defineAtlasScreen();
  const screen = document.createElement(ATLAS_SCREEN_TAG) as StratAtlasScreenElement;
  screen.deps = deps;
  host.appendChild(screen);
  return {
    element: screen,
    unmount: () => {
      screen.deps = null;
      screen.remove();
    },
  };
}
