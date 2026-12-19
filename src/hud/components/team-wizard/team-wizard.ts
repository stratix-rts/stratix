/**
 * 文件职责：一句话建队向导（AGENT-LOOPS §2 · M2）—— 任务看板『建队』入口打开的**向导屏**。
 *
 * ============ 这一屏做什么（一个来回，三态）============
 *   ① 用户写**一句人话** → 点「生成预览」⇒ 调 POST /api/team-previews（**零写**）
 *      ⇒ 渲染队形预览卡（编排者 / 工人 / 复核者 + §3 护栏清单 + plannedCommands 摘要）；
 *   ② 用户点「确认建队」⇒ 调 POST /api/team-previews/:id/confirm（**唯一写入口**）
 *      ⇒ 回显所建角色 id 与编组（任务）id；
 *   ③ 用户点「取消」⇒ 丢掉预览，**一个写请求都不发**。
 *
 * ============ 诚实纪律 ============
 *   · **匹配只走后端**：四类模板的信号词表在前端一个字都没有 ——
 *     前端不猜队形、不做本地正则兜底；空 / 超长 / 无关 / 歧义四类兜底
 *     一律由后端判，前端**原样透出**它的 message 与 suggestion；
 *   · **不吞错**：网络失败 / 400 / 404 都各有诚实文案（后端给什么显示什么，
 *     传输层失败才由本文件补一句「连不上后端」这样的实话）；
 *   · **未确认零写**：预览态下 confirm 端点一次都不许被调用；
 *   · **不回显编造 id**：写后失败如实显示「已建档 N 个角色真实存在，任务未立」。
 *
 * 视觉纪律：只用 --srf-* token 与 zVar()（浮层档位在 layer-tokens 的登记表里登记过）。
 */

import { scopeOf } from '../../../core/project/entity-scope';
import type { WorldState } from '../../../core/types';
import { zVar } from '../../theme/layer-tokens';
import { escapeHtml, defineStratButton, STRAT_BUTTON_TAG } from '../../widgets/strat-button';

import {
  isTeamWizardExpiredCode,
  isTeamWizardFallbackCode,
  TEAM_WIZARD_EXPIRED_GUIDANCE,
  teamWizardErrorCopy,
  TeamWizardRequestError,
  type TeamWizardConfirmResult,
  type TeamWizardMember,
  type TeamWizardPlannedCommand,
  type TeamWizardPort,
  type TeamWizardPreview,
} from './team-wizard-port';

export const TEAM_WIZARD_TAG = 'strat-team-wizard';
export const TEAM_WIZARD_ELEMENT_ID = 'strat-team-wizard-panel';
/** 关闭事件（宿主可据此收起导航等）。 */
export const TEAM_WIZARD_CLOSE_EVENT = 'strat:team-wizard:close';

/** 输入长度上限的**展示**上限（后端另有自己的码点上限；这里只是给用户一个计数）。 */
export const TEAM_WIZARD_GOAL_DISPLAY_MAX = 200;

/** 向导依赖：写面端口 + 世界状态订阅（读当前副本 id）。 */
export interface TeamWizardDeps {
  /** 后端写面端口（null = 服务未接入 ⇒ 面板如实说「未接入」，不发请求）。 */
  readonly port: TeamWizardPort | null;
  /** 订阅 WorldState（读当前副本归属）。 */
  readonly subscribe: (handler: (state: WorldState) => void) => () => void;
}

export interface StratTeamWizardElement extends HTMLElement {
  deps: TeamWizardDeps | null;
  readonly open: boolean;
  readonly goal: string;
  readonly preview: TeamWizardPreview | null;
  readonly result: TeamWizardConfirmResult | null;
  readonly pending: 'preview' | 'confirm' | null;
  readonly error: TeamWizardRequestError | null;
  setOpen(open: boolean): void;
  toggle(): void;
  generatePreview(): Promise<void>;
  confirmTeam(): Promise<void>;
  dispose(): void;
}

/** 幂等键（后端要求 1..128 位、只含 [A-Za-z0-9_-]；每次确认一个新键）。 */
export function buildTeamWizardIdempotencyKey(previewId: string, now: number): string {
  return `tw_${previewId}_${now.toString(36)}`;
}

const STYLE = `
  :host { all: initial; display: block; position: absolute; inset: 0; z-index: ${zVar('modal')}; }
  :host(:not([open])) { display: none; }
  * { box-sizing: border-box; }
  .screen { display: grid; grid-template-rows: auto minmax(0, 1fr) auto; height: 100%; background: var(--srf-bg); color: var(--srf-text); font-family: var(--srf-font-ui); font-size: var(--srf-font-size-md); line-height: var(--srf-line-height); }
  .topbar, .footer { display: flex; align-items: center; justify-content: space-between; gap: var(--srf-spacing-sm); flex-wrap: wrap; padding: var(--srf-spacing-sm) var(--srf-spacing-md); background: var(--srf-panel); }
  .topbar { border-bottom: var(--srf-border-width) solid var(--srf-border); }
  .footer { justify-content: flex-end; border-top: var(--srf-border-width) solid var(--srf-border); }
  .title { font-size: var(--srf-font-size-lg); font-weight: var(--srf-font-weight-semibold); }
  .steps, .hint { color: var(--srf-text-muted); font-size: var(--srf-font-size-sm); }
  .hint { overflow-wrap: anywhere; }
  .body { width: 100%; max-width: 1080px; margin: 0 auto; padding: var(--srf-spacing-md); overflow: auto; display: grid; gap: var(--srf-spacing-md); align-content: start; }
  .group { min-width: 0; display: grid; gap: var(--srf-spacing-sm); padding: var(--srf-spacing-md); background: var(--srf-panel); border: var(--srf-border-width) solid var(--srf-border); border-radius: var(--srf-radius); }
  .group-name { color: var(--srf-text-muted); font-size: var(--srf-font-size-sm); letter-spacing: 0.04em; }
  .goal { width: 100%; background: var(--srf-bg); color: var(--srf-text); border: var(--srf-border-width) solid var(--srf-border); border-radius: var(--srf-radius); padding: var(--srf-spacing-xs) var(--srf-spacing-sm); font: inherit; line-height: var(--srf-line-height); }
  .goal:disabled { color: var(--srf-text-disabled); }
  .controls { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: var(--srf-spacing-sm); align-items: end; }
  .counter { color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); font-variant-numeric: tabular-nums; }
  .error { margin: 0; color: var(--srf-danger); font-size: var(--srf-font-size-sm); overflow-wrap: anywhere; white-space: pre-wrap; }
  .suggestion { margin: 0; color: var(--srf-warn); font-size: var(--srf-font-size-sm); overflow-wrap: anywhere; white-space: pre-wrap; }
  .status { margin: 0; color: var(--srf-accent); font-size: var(--srf-font-size-sm); }
  .meta { color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); overflow-wrap: anywhere; }
  .draft-head { display: flex; justify-content: space-between; gap: var(--srf-spacing-sm); align-items: start; flex-wrap: wrap; }
  .draft-goal { margin: 0; font-weight: var(--srf-font-weight-semibold); overflow-wrap: anywhere; white-space: pre-wrap; }
  .badge { flex: none; color: var(--srf-accent); border: var(--srf-border-width) solid var(--srf-accent); border-radius: var(--srf-radius-pill); padding: 0 var(--srf-spacing-xs); font-size: var(--srf-font-size-xs); }
  .members { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--srf-spacing-sm); }
  .member { min-width: 0; padding: var(--srf-spacing-sm); background: var(--srf-panel-elevated); border: var(--srf-border-width) solid var(--srf-border); border-radius: var(--srf-radius); }
  .member-role { color: var(--srf-accent); font-size: var(--srf-font-size-xs); }
  .member-name { margin: var(--srf-spacing-xxs) 0; font-weight: var(--srf-font-weight-semibold); overflow-wrap: anywhere; }
  .member-meta { color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); overflow-wrap: anywhere; }
  .guardrails { margin: 0; display: grid; grid-template-columns: auto minmax(0, 1fr); gap: var(--srf-spacing-xxs) var(--srf-spacing-sm); font-size: var(--srf-font-size-xs); }
  .guardrails dt { color: var(--srf-text-muted); }
  .guardrails dd { margin: 0; overflow-wrap: anywhere; }
  .commands { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--srf-spacing-xxs); }
  .commands li { display: flex; justify-content: space-between; gap: var(--srf-spacing-sm); padding: var(--srf-spacing-xxs) var(--srf-spacing-xs); background: var(--srf-panel-elevated); border-radius: var(--srf-radius); font-size: var(--srf-font-size-xs); overflow-wrap: anywhere; }
  .command-key { color: var(--srf-text-muted); font-family: var(--srf-font-mono); }
  .actions { display: flex; gap: var(--srf-spacing-sm); flex-wrap: wrap; }
  .result { display: grid; gap: var(--srf-spacing-xs); padding: var(--srf-spacing-sm); background: var(--srf-panel-elevated); border: var(--srf-border-width) solid var(--srf-border); border-radius: var(--srf-radius); }
  .result-ok { color: var(--srf-success); font-size: var(--srf-font-size-sm); }
  .result-bad { color: var(--srf-danger); font-size: var(--srf-font-size-sm); }
  .ids { margin: 0; display: grid; grid-template-columns: auto minmax(0, 1fr); gap: var(--srf-spacing-xxs) var(--srf-spacing-sm); font-size: var(--srf-font-size-xs); }
  .ids dt { color: var(--srf-text-muted); }
  .ids dd { margin: 0; font-family: var(--srf-font-mono); overflow-wrap: anywhere; }
  code { font-family: var(--srf-font-mono); font-size: var(--srf-font-size-xs); overflow-wrap: anywhere; }
  [hidden] { display: none !important; }
  @media (max-width: 900px) {
    .members { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
  @media (max-width: 760px) {
    .body { padding: var(--srf-spacing-sm); }
    .group { padding: var(--srf-spacing-sm); }
    .members, .controls { grid-template-columns: minmax(0, 1fr); }
  }
`;

/** 把未知错误收敛成结构化错误（不吞掉原因）。 */
function toRequestError(error: unknown): TeamWizardRequestError {
  if (error instanceof TeamWizardRequestError) return error;
  return new TeamWizardRequestError(
    'http-error',
    error instanceof Error ? error.message : String(error),
  );
}

/** 护栏清单的展示条目（标签 + 值；值全部来自后端，前端不换算）。 */
function guardrailEntries(preview: TeamWizardPreview): readonly { key: string; label: string; value: string }[] {
  const g = preview.guardrails;
  return [
    { key: 'verification', label: '停止条件', value: g.verificationStopCondition },
    { key: 'max-rework', label: '最大返修轮次', value: String(g.maxReworkRounds) },
    { key: 'timeout', label: '超时上限', value: `${g.timeoutMs} ms` },
    { key: 'max-output-events', label: '输出事件上限', value: String(g.maxOutputEvents) },
    { key: 'wip-limit', label: '在制品上限', value: String(g.wipLimit) },
    { key: 'single-driver', label: '单 driver', value: g.singleDriver ? '是' : '否' },
    { key: 'confirmed-by', label: '确认者', value: g.confirmedBy },
    { key: 'halt', label: '一键停止', value: g.haltEndpoint },
    // 护栏合同（@since task_1797684978433_28 · R4）：验收命令与写范围随队生成并落进世界态 ——
    //   屏上按后端给的字段名渲染（前端不换算、不补默认值：后端没给就是没有）。
    {
      key: 'verification-commands',
      label: '验收命令',
      value: (g.verificationCommands ?? []).length > 0
        ? (g.verificationCommands ?? []).map((item) => item.name).join(' / ')
        : '未带（后端没给）',
    },
    {
      key: 'write-scope-allowed',
      label: '允许写范围',
      value: (g.writeScope?.allowedPaths ?? []).length > 0
        ? (g.writeScope?.allowedPaths ?? []).join('、')
        : '未预设（按任务真实目标与项目实际结构给定）',
    },
    {
      key: 'write-scope-forbidden',
      label: '禁改路径',
      value: (g.writeScope?.forbiddenPaths ?? []).length > 0
        ? (g.writeScope?.forbiddenPaths ?? []).join('、')
        : '未带（后端没给）',
    },
  ];
}

/** plannedCommands 的一行摘要（逐字载荷在后端，这里只给人话一行）。 */
function commandSummary(command: TeamWizardPlannedCommand): string {
  const payload = command.payload ?? {};
  if (command.command === 'character.create' && typeof payload.name === 'string') {
    return `建档「${payload.name}」`;
  }
  if (command.command === 'mission.create' && typeof payload.title === 'string') {
    return `立任务「${payload.title}」`;
  }
  return '载荷细节见后端预览合同';
}

function renderMember(member: TeamWizardMember): string {
  return `<div class="member" data-role="team-wizard-member" data-member-role="${escapeHtml(member.role)}" data-member-name="${escapeHtml(member.name)}">
    <div class="member-role" data-role="team-wizard-member-role">${escapeHtml(member.roleLabel)}</div>
    <div class="member-name" data-role="team-wizard-member-name">${escapeHtml(member.name)}</div>
    <div class="member-meta">${escapeHtml(member.agentKind)} · ${escapeHtml(member.skinId)}</div>
  </div>`;
}

let defined = false;

function defineTeamWizard(): void {
  if (defined) return;
  defined = true;
  // 按钮用仓库统一的 strat-button（颜色/圆角全走 token）—— 自己先定义好，
  // 否则组件单独挂载时那些按钮会是「没定义的自定义元素」（看不见也点不着）。
  defineStratButton();

  class TeamWizard extends HTMLElement implements StratTeamWizardElement {
    static get observedAttributes(): string[] { return ['open']; }

    deps: TeamWizardDeps | null = null;

    private _open = false;
    private _goal = '';
    private _preview: TeamWizardPreview | null = null;
    private _result: TeamWizardConfirmResult | null = null;
    private _readback: TeamWizardPreview | null = null;
    private _readbackError: TeamWizardRequestError | null = null;
    private _error: TeamWizardRequestError | null = null;
    private _pending: 'preview' | 'confirm' | null = null;
    private _state: WorldState | null = null;
    private _unsubscribe: (() => void) | null = null;
    /** 过期请求的响应不覆盖较新的结果（与看板同一纪律）。 */
    private _generation = 0;

    private readonly _onKeydown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || !this._open) return;
      event.preventDefault();
      this.open = false;
    };

    get open(): boolean { return this._open; }
    get goal(): string { return this._goal; }
    get preview(): TeamWizardPreview | null { return this._preview; }
    get result(): TeamWizardConfirmResult | null { return this._result; }
    get pending(): 'preview' | 'confirm' | null { return this._pending; }
    get error(): TeamWizardRequestError | null { return this._error; }

    set open(value: boolean) { this.applyOpen(value); }

    setOpen(open: boolean): void { this.open = open; }

    toggle(): void { this.open = !this._open; }

    private applyOpen(value: boolean): void {
      if (value === this._open) return;
      this._open = value;
      this.toggleAttribute('open', value);
      if (value) {
        document.addEventListener('keydown', this._onKeydown);
        this.bind();
      } else {
        document.removeEventListener('keydown', this._onKeydown);
      }
      this.render();
    }

    attributeChangedCallback(name: string): void {
      if (name !== 'open') return;
      this.applyOpen(this.hasAttribute('open'));
    }

    connectedCallback(): void {
      if (!this.shadowRoot) {
        const root = this.attachShadow({ mode: 'open' });
        root.innerHTML = `<style>${STYLE}</style><section class="screen" data-role="team-wizard"></section>`;
        root.addEventListener('click', (event) => this.onClick(event));
        // strat-button 内部 <button> 会 stopPropagation 掉自己的 click，
        //   再发一个 strat-button-click（composed ⇒ 穿影子边界）——
        //   只听 click 的话，真实用户点这些按钮时向导收不到任何事件（按钮是死的）。
        //   同仓既有口径（settings-screen / onboarding-screen）：两种事件都委托。
        root.addEventListener('strat-button-click', (event) => this.onClick(event));
        root.addEventListener('input', (event) => this.onInput(event));
        root.addEventListener('keydown', (event) => this.onKeydown(event));
      }
      this.render();
    }

    disconnectedCallback(): void {
      document.removeEventListener('keydown', this._onKeydown);
      this._generation += 1;
      this._unsubscribe?.();
      this._unsubscribe = null;
    }

    dispose(): void {
      this._generation += 1;
      this._unsubscribe?.();
      this._unsubscribe = null;
      this.open = false;
    }

    /** 订阅当前副本归属（只在打开时订一次；断开即退订）。 */
    private bind(): void {
      if (!this.isConnected || !this.deps || this._unsubscribe) return;
      this._unsubscribe = this.deps.subscribe((state) => {
        this._state = state;
        this.render();
      });
    }

    private onClick(event: Event): void {
      const target = event.target as HTMLElement | null;
      const action = target?.closest?.('[data-action]')?.getAttribute('data-action') ?? '';
      if (!action) return;
      event.preventDefault();
      // 「重新生成预览」与「生成预览」是同一个动作（零写，只是再来一份预览）。
      if (action === 'team-wizard-preview' || action === 'team-wizard-regenerate') void this.generatePreview();
      else if (action === 'team-wizard-confirm') void this.confirmTeam();
      else if (action === 'team-wizard-cancel') this.cancelPreview();
      else if (action === 'team-wizard-close') {
        this.open = false;
        this.dispatchEvent(new CustomEvent(TEAM_WIZARD_CLOSE_EVENT, { bubbles: true, composed: true }));
      }
    }

    private onInput(event: Event): void {
      const target = event.target as HTMLInputElement | null;
      if (!target || target.getAttribute('data-role') !== 'team-wizard-goal') return;
      this._goal = target.value;
      // 只更新计数（不整屏重画 —— 重画会把正在打的字吃掉）。
      const counter = this.shadowRoot?.querySelector('[data-role="team-wizard-counter"]');
      if (counter) counter.textContent = `${Array.from(this._goal).length} 字`;
    }

    private onKeydown(event: Event): void {
      const target = event.target as HTMLInputElement | null;
      if (!target || target.getAttribute('data-role') !== 'team-wizard-goal') return;
      if ((event as KeyboardEvent).key !== 'Enter') return;
      event.preventDefault();
      void this.generatePreview();
    }

    /** 丢掉预览（零写：不发任何请求）。 */
    private cancelPreview(): void {
      this._generation += 1;
      this._preview = null;
      this._result = null;
      this._readback = null;
      this._readbackError = null;
      this._error = null;
      this._pending = null;
      this.render();
    }

    /**
     * 生成预览（**零写**）。
     *
     * why 空输入也照样发给后端：空 / 超长 / 无关 / 歧义四类兜底是**后端**的判定，
     *   前端自己拦一次就等于在前端复刻了一份判定（前端不该有那份词表）。
     */
    async generatePreview(): Promise<void> {
      if (this._pending) return;
      const port = this.deps?.port ?? null;
      if (!port) {
        this._error = new TeamWizardRequestError('unavailable', '建队服务未接入：无法生成预览');
        this.render();
        return;
      }
      const generation = ++this._generation;
      this._pending = 'preview';
      this._error = null;
      this._result = null;
      this._readback = null;
      this._readbackError = null;
      this.render();
      try {
        const preview = await port.preview(this._goal, this.instanceId());
        if (generation !== this._generation || !this.isConnected) return;
        this._preview = preview;
      } catch (error) {
        if (generation !== this._generation || !this.isConnected) return;
        this._preview = null;
        this._error = toRequestError(error);
      } finally {
        // why 不在 finally 里 return（会吞掉 try 的返回值）：只用条件块收尾。
        if (generation === this._generation && this.isConnected) {
          this._pending = null;
          this.render();
        }
      }
    }

    /**
     * 确认建队（**唯一写入口**）。
     *
     * why driverId 取预览里的 confirmedBy：后端要三处一致（预览快照 / 请求 / 执行时现读），
     *   前端只把预览告诉它的那一位原样带回去（不自己猜 driver 是谁）。
     */
    async confirmTeam(): Promise<void> {
      if (this._pending) return;
      const preview = this._preview;
      if (!preview) {
        this._error = new TeamWizardRequestError('bad-confirmation', '请先生成预览，再确认建队');
        this.render();
        return;
      }
      if (preview.status !== 'draft') {
        this._error = new TeamWizardRequestError('preview-not-draft', '这份预览已确认过，不能重复确认');
        this.render();
        return;
      }
      const port = this.deps?.port ?? null;
      if (!port) {
        this._error = new TeamWizardRequestError('unavailable', '建队服务未接入：无法确认建队');
        this.render();
        return;
      }
      const generation = ++this._generation;
      this._pending = 'confirm';
      this._error = null;
      this.render();
      try {
        const result = await port.confirm(preview.previewId, {
          instanceId: preview.instanceId,
          driverId: preview.guardrails.confirmedBy,
          idempotencyKey: buildTeamWizardIdempotencyKey(preview.previewId, Date.now()),
        });
        if (generation !== this._generation || !this.isConnected) return;
        this._result = result;
        // 读回同一份预览（失败不致命：确认回执已经是真的了，读回只是补一句状态）。
        try {
          this._readback = await port.read(preview.previewId);
          this._readbackError = null;
        } catch (error) {
          this._readback = null;
          this._readbackError = toRequestError(error);
        }
      } catch (error) {
        if (generation !== this._generation || !this.isConnected) return;
        this._result = null;
        this._error = toRequestError(error);
      } finally {
        // why 不在 finally 里 return（会吞掉 try 的返回值）：只用条件块收尾。
        if (generation === this._generation && this.isConnected) {
          this._pending = null;
          this.render();
        }
      }
    }

    /** 当前副本归属（缺省 = 默认沙盒；与 core 的 scopeOf 同一口径）。 */
    private instanceId(): string {
      return scopeOf(this._state?.activeInstanceId ?? null);
    }

    private render(): void {
      const root = this.shadowRoot;
      if (!root) return;
      const section = root.querySelector('[data-role="team-wizard"]');
      if (!section) return;
      section.innerHTML = `
        <header class="topbar">
          <span class="title">一句话建队向导</span>
          <span class="steps">写一句话 → 生成预览（零写） → 确认建队</span>
          <${STRAT_BUTTON_TAG} label="关闭向导" variant="default" data-action="team-wizard-close"></${STRAT_BUTTON_TAG}>
        </header>
        <main class="body">
          ${this.renderComposer()}
          <div data-role="team-wizard-feedback" aria-live="polite">${this.renderFeedback()}</div>
          ${this.renderPreview()}
          ${this.renderResult()}
        </main>
        <footer class="footer">
          <span class="hint">队形、护栏与派发载荷全部来自后端预览合同；确认前不会创建任何角色或任务</span>
          <${STRAT_BUTTON_TAG} label="关闭向导" variant="default" data-action="team-wizard-close"></${STRAT_BUTTON_TAG}>
        </footer>`;
    }

    private renderComposer(): string {
      const busy = this._pending !== null;
      return `
        <section class="group" data-role="team-wizard-composer">
          <div class="group-name">一句话说清建队方式</div>
          <input class="goal" type="text" data-role="team-wizard-goal" aria-label="一句话建队说明"
            placeholder="用一句人话说清你想怎么建队" value="${escapeHtml(this._goal)}" ${busy ? 'disabled' : ''} />
          <div class="controls">
            <span class="counter" data-role="team-wizard-counter">${Array.from(this._goal).length} 字</span>
            <${STRAT_BUTTON_TAG} label="${this._pending === 'preview' ? '正在生成预览…' : '生成预览（不写任何东西）'}"
              variant="primary" data-action="team-wizard-preview" ${busy ? 'disabled' : ''}></${STRAT_BUTTON_TAG}>
          </div>
          <div class="meta">建队方式由后端判定（前端不猜）：认得出就出队形预览，认不出就如实说认不出并给出建议。</div>
        </section>`;
    }

    private renderFeedback(): string {
      const error = this._error;
      if (error) {
        const expired = isTeamWizardExpiredCode(error.code);
        const kind = expired ? '过期' : (isTeamWizardFallbackCode(error.code) ? '兜底' : '失败');
        // 过期码有专属文案；其余码原样透出后端 message（不重写、不美化、不吞掉）。
        const message = teamWizardErrorCopy(error.code, error.message);
        return `<p class="error" role="alert" data-role="team-wizard-error" data-error-code="${escapeHtml(error.code)}" data-error-kind="${kind}">${escapeHtml(message)}</p>`
          + (expired ? this.renderExpiredBlock(error) : '')
          + (error.suggestion ? `<p class="suggestion" data-role="team-wizard-suggestion">${escapeHtml(error.suggestion)}</p>` : '');
      }
      if (this._pending === 'preview') {
        return '<p class="status" role="status" data-role="team-wizard-pending">正在请求 POST /api/team-previews 生成预览… 不会创建任何角色或任务</p>';
      }
      if (this._pending === 'confirm') {
        return '<p class="status" role="status" data-role="team-wizard-pending">正在请求 POST /api/team-previews/:id/confirm 确认建队…</p>';
      }
      return '';
    }

    /**
     * 过期块（预览已失效时的专属指引）。
     *
     * why 单独成块而不是只在错误段落里多写一句：过期是**可恢复**的失败
     *   （重新生成一次就好），得给一个能点的下一步，不能只留一句说明。
     * why 保留「后端原话」：屏上的专属文案是前端的话术，
     *   后端那句「预览不存在或已过期」是链路真相 —— 两句都在，不吞错。
     */
    private renderExpiredBlock(error: TeamWizardRequestError): string {
      return `
        <section class="group" data-role="team-wizard-expired">
          <div class="group-name">重新生成预览</div>
          <p class="meta" data-role="team-wizard-expired-guidance">${escapeHtml(TEAM_WIZARD_EXPIRED_GUIDANCE)}</p>
          <p class="meta" data-role="team-wizard-expired-detail">后端原话：${escapeHtml(error.message)}</p>
          <${STRAT_BUTTON_TAG} label="重新生成预览" variant="primary"
            data-action="team-wizard-regenerate"></${STRAT_BUTTON_TAG}>
        </section>`;
    }

    private renderPreview(): string {
      const preview = this._preview;
      if (!preview) return '';
      const members = [preview.orchestrator, ...preview.workers, preview.reviewer];
      const commands = preview.plannedCommands.map((command) => `
        <li data-role="team-wizard-command" data-command-key="${escapeHtml(command.key)}" data-command-name="${escapeHtml(command.command)}">
          <span class="command-key">${escapeHtml(command.key)} · ${escapeHtml(command.command)}</span>
          <span>${escapeHtml(commandSummary(command))}</span>
        </li>`).join('');
      const guardrails = guardrailEntries(preview).map((entry) => `
        <dt data-role="team-wizard-guardrail-label">${escapeHtml(entry.label)}</dt>
        <dd data-role="team-wizard-guardrail" data-guardrail-key="${escapeHtml(entry.key)}">${escapeHtml(entry.value)}</dd>`).join('');
      const busy = this._pending !== null;
      return `
        <section class="group" data-role="team-wizard-preview" data-preview-id="${escapeHtml(preview.previewId)}" data-preview-status="${escapeHtml(preview.status)}">
          <div class="draft-head">
            <div>
              <div class="group-name">队形预览 · ${escapeHtml(preview.templateLabel)}</div>
              <p class="draft-goal" data-role="team-wizard-goal-echo">${escapeHtml(preview.goal)}</p>
            </div>
            <span class="badge" data-role="team-wizard-preview-status">${preview.status === 'draft' ? '待确认（尚未建队）' : '已确认'}</span>
          </div>
          <div class="meta">预览编号 <code data-role="team-wizard-preview-id">${escapeHtml(preview.previewId)}</code> · 副本 <code data-role="team-wizard-instance">${escapeHtml(preview.instanceId)}</code></div>
          <div class="members">${members.map(renderMember).join('')}</div>
          <div class="group-name">护栏（后端给的全部护栏）</div>
          <dl class="guardrails">${guardrails}</dl>
          <div class="group-name">确认后将派发的命令（${preview.plannedCommands.length} 条）</div>
          <ul class="commands">${commands}</ul>
          <div class="actions">
            <${STRAT_BUTTON_TAG} label="${this._pending === 'confirm' ? '正在确认…' : '确认建队'}"
              variant="primary" data-action="team-wizard-confirm" ${busy || preview.status !== 'draft' ? 'disabled' : ''}></${STRAT_BUTTON_TAG}>
            <${STRAT_BUTTON_TAG} label="取消（不写任何东西）" variant="default"
              data-action="team-wizard-cancel" ${busy ? 'disabled' : ''}></${STRAT_BUTTON_TAG}>
          </div>
        </section>`;
    }

    private renderResult(): string {
      const result = this._result;
      if (!result) return '';
      const ok = result.status === 'succeeded';
      const characters = result.characterIds.map((id) => `
        <dt>角色</dt><dd data-role="team-wizard-character" data-character-id="${escapeHtml(id)}">${escapeHtml(id)}</dd>`).join('');
      // G3 确认链补开工步（task_1797530690518_1）：确认回执展示最终编组相位 ——
      //   running = 已开工（确认 = 接单并开工）；confirmed = 已接单但排队未开工（超预算停）。
      //   端口类型在写域外的 team-wizard-port.ts（本单不改）⇒ 本地交叉类型窄化读取，缺省无键。
      const missionPhase = (result as { readonly missionPhase?: 'running' | 'confirmed' | 'pending' | null }).missionPhase;
      const phaseNote = missionPhase === 'running'
        ? '已开工（确认 = 接单并开工，编组相位 running）'
        : missionPhase === 'confirmed'
          ? '已接单但排队未开工（超预算停在确认相位，下次显式确认放行）'
          : missionPhase === 'pending'
            ? '编组任务已立但未接单开工'
            : null;
      return `
        <section class="group" data-role="team-wizard-result" data-result-status="${escapeHtml(result.status)}"
          data-preview-id="${escapeHtml(result.previewId)}" data-mission-id="${escapeHtml(result.missionId ?? '')}"
          data-mission-phase="${escapeHtml(missionPhase ?? '')}">
          <div class="group-name">确认回执</div>
          <p class="${ok ? 'result-ok' : 'result-bad'}" data-role="team-wizard-result-status">${ok ? '建队成功' : '建队未完成'}</p>
          ${result.error ? `<p class="error" data-role="team-wizard-result-error">${escapeHtml(result.error)}</p>` : ''}
          <dl class="ids">
            <dt>预览编号</dt><dd data-role="team-wizard-result-preview">${escapeHtml(result.previewId)}</dd>
            ${characters}
            <dt>编组（任务）id</dt>
            <dd data-role="team-wizard-result-mission">${result.missionId ? escapeHtml(result.missionId) : '未立（没有编组 id）'}</dd>
            ${phaseNote ? `<dt>开工相位</dt><dd data-role="team-wizard-mission-phase">${escapeHtml(phaseNote)}</dd>` : ''}
          </dl>
          ${this._readback
            ? `<div class="meta" data-role="team-wizard-readback" data-readback-status="${escapeHtml(this._readback.status)}">读回 GET /api/team-previews/${escapeHtml(result.previewId)}：状态 ${escapeHtml(this._readback.status)}</div>`
            : this._readbackError
              ? `<div class="meta" data-role="team-wizard-readback-error">读回预览失败：${escapeHtml(teamWizardErrorCopy(this._readbackError.code, this._readbackError.message))}</div>`
              : ''}
        </section>`;
    }
  }

  customElements.define(TEAM_WIZARD_TAG, TeamWizard);
}

/** 挂载向导到宿主（返回句柄；不自动打开）。 */
export function mountTeamWizard(deps: TeamWizardDeps, host: HTMLElement): TeamWizardHandle {
  defineTeamWizard();
  const element = document.createElement(TEAM_WIZARD_TAG) as StratTeamWizardElement;
  element.id = TEAM_WIZARD_ELEMENT_ID;
  element.deps = deps;
  host.appendChild(element);
  return {
    element,
    setOpen: (open: boolean) => element.setOpen(open),
    unmount: () => {
      element.dispose();
      element.remove();
    },
  };
}

export interface TeamWizardHandle {
  readonly element: StratTeamWizardElement;
  setOpen(open: boolean): void;
  unmount: () => void;
}

/** 宿主里已经挂着的向导（null = 没挂）。 */
let singleton: TeamWizardHandle | null = null;

/**
 * 幂等挂载：主屏会反复重绘 ⇒ 同一个宿主上只留**一个**向导元素。
 *
 * why 需要它：向导挂在主屏之外的稳定宿主（#hud-side）⇒ 主屏重写 #hud-root 不会抹掉它，
 *   元素生命周期比任务看板长（与战果墙 / 泳道同一纪律）。
 */
export function ensureTeamWizard(deps: TeamWizardDeps, host: HTMLElement): TeamWizardHandle {
  if (singleton && singleton.element.isConnected) {
    singleton.element.deps = deps;
    return singleton;
  }
  singleton = mountTeamWizard(deps, host);
  return singleton;
}

/** 当前挂着的向导（null = 没挂）。 */
export function getTeamWizard(): TeamWizardHandle | null {
  return singleton;
}

/** 卸掉向导（应用退出 / 测试清理用）。 */
export function unmountTeamWizard(): void {
  singleton?.unmount();
  singleton = null;
}
