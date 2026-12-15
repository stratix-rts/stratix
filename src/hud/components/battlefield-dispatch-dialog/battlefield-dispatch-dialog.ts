import type { HudCommand, WorldState } from '../../../core/types';
import type { OcclusionController } from '../../layers/occlusion';
import { buildTaskAssignCommand } from '../../panels/agent-catalog';
import {
  buildAssigneeReason,
  recommendAssignees,
} from '../../panels/task-assign-catalog';
import { zVar } from '../../theme/layer-tokens';
import {
  DISPATCH_BUDGET_PRESETS,
  dispatchBudgetPreset,
  type DispatchBudgetId,
} from '../new-task-dialog/dispatch-budget';

export const BATTLEFIELD_DISPATCH_DIALOG_TAG = 'strat-battlefield-dispatch-dialog';
export const BATTLEFIELD_DISPATCH_OCCLUSION_ID = 'battlefield-dispatch-dialog';
export const BATTLEFIELD_DISPATCH_OPEN_EVENT = 'stratix:battlefield-dispatch-open';
export const BATTLEFIELD_DISPATCH_SUBMITTED_EVENT = 'stratix:battlefield-dispatch-submitted';

export interface BattlefieldDispatchOpenOptions {
  readonly unitId: string;
  readonly x: number;
  readonly y: number;
}

export interface BattlefieldDispatchDialogDeps {
  readonly dispatch: (command: HudCommand) => void;
  readonly subscribe: (handler: (state: WorldState) => void) => () => void;
  readonly occlusion?: OcclusionController | null;
}

export interface StratBattlefieldDispatchDialogElement extends HTMLElement {
  open(options: BattlefieldDispatchOpenOptions): void;
  close(): void;
  readonly opened: boolean;
}

export function defineBattlefieldDispatchDialog(): typeof HTMLElement {
  const registered = customElements.get(BATTLEFIELD_DISPATCH_DIALOG_TAG);
  if (registered) return registered;

  class BattlefieldDispatchDialog extends HTMLElement implements StratBattlefieldDispatchDialogElement {
    private _deps: BattlefieldDispatchDialogDeps | null = null;
    private _unsubscribe: (() => void) | null = null;
    private _state: WorldState | null = null;
    private _options: BattlefieldDispatchOpenOptions | null = null;
    private _assigneeId: string | null = null;
    private _budgetId: DispatchBudgetId = 'standard';
    private _error: string | null = null;

    private readonly onOpenRequest = (event: Event): void => {
      const detail = (event as CustomEvent<Partial<BattlefieldDispatchOpenOptions>>).detail;
      if (!detail || typeof detail.unitId !== 'string' || detail.unitId.length === 0) return;
      if (!Number.isFinite(detail.x) || !Number.isFinite(detail.y)) return;
      this.open({ unitId: detail.unitId, x: detail.x!, y: detail.y! });
    };

    set deps(value: BattlefieldDispatchDialogDeps | null) {
      this._deps = value;
      this.bind();
    }

    get opened(): boolean {
      return this._options !== null;
    }

    connectedCallback(): void {
      if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
      this.buildDom();
      this.bind();
      window.addEventListener(BATTLEFIELD_DISPATCH_OPEN_EVENT, this.onOpenRequest);
      this.syncOpen();
    }

    disconnectedCallback(): void {
      window.removeEventListener(BATTLEFIELD_DISPATCH_OPEN_EVENT, this.onOpenRequest);
      this._unsubscribe?.();
      this._unsubscribe = null;
      this._options = null;
      this._deps?.occlusion?.closeModal(BATTLEFIELD_DISPATCH_OCCLUSION_ID);
    }

    open(options: BattlefieldDispatchOpenOptions): void {
      this._options = options;
      this._assigneeId = null;
      this._budgetId = 'standard';
      this._error = null;
      this.syncOpen();
      const prompt = this.shadowRoot?.querySelector<HTMLTextAreaElement>('[data-role="prompt"]');
      if (prompt) prompt.value = '';
      this.render();
      prompt?.focus();
    }

    close(): void {
      this._options = null;
      this._assigneeId = null;
      this._error = null;
      this.syncOpen();
    }

    private bind(): void {
      if (!this.isConnected || !this._deps || this._unsubscribe) return;
      this._unsubscribe = this._deps.subscribe((state) => {
        this._state = state;
        if (this.opened) this.render();
      });
    }

    private syncOpen(): void {
      const open = this.opened;
      if (open) {
        this.setAttribute('open', '');
        this._deps?.occlusion?.openModal(BATTLEFIELD_DISPATCH_OCCLUSION_ID, () => this.close());
      } else {
        this.removeAttribute('open');
        this._deps?.occlusion?.closeModal(BATTLEFIELD_DISPATCH_OCCLUSION_ID);
      }
      this.setAttribute('role', 'dialog');
      this.setAttribute('aria-modal', 'true');
      this.setAttribute('aria-hidden', open ? 'false' : 'true');
    }

    private selectedCharacterId(): string | null {
      const options = this._options;
      if (!options || !this._state) return null;
      return this._state.units.find((unit) => unit.id === options.unitId)?.characterId ?? null;
    }

    private render(): void {
      const root = this.shadowRoot;
      const options = this._options;
      if (!root || !options) return;
      const unit = this._state?.units.find((item) => item.id === options.unitId);
      const subject = root.querySelector('[data-role="subject"]');
      if (subject) {
        subject.textContent = `${unit?.name ?? '选中单位'} · 目标点 (${Math.round(options.x)}, ${Math.round(options.y)})`;
      }

      const assignees = recommendAssignees(this._state ?? null);
      if (!assignees.some((assignee) => assignee.characterId === this._assigneeId)) {
        this._assigneeId = assignees[0]?.characterId ?? null;
      }
      const list = root.querySelector('[data-role="assignees"]');
      if (list) {
        list.replaceChildren();
        for (const assignee of assignees) {
          const button = this.ownerDocument.createElement('button');
          button.type = 'button';
          button.className = 'assignee';
          button.dataset.characterId = assignee.characterId;
          button.setAttribute('aria-pressed', String(assignee.characterId === this._assigneeId));

          const name = this.ownerDocument.createElement('span');
          name.className = 'assignee-name';
          name.textContent = `${assignee.recommended ? '推荐 · ' : ''}${assignee.name} · ${assignee.kindLabel}`;
          const reason = this.ownerDocument.createElement('span');
          reason.className = 'assignee-reason';
          reason.textContent = buildAssigneeReason(assignee);
          button.append(name, reason);
          list.appendChild(button);
        }
        if (assignees.length === 0) {
          const empty = this.ownerDocument.createElement('div');
          empty.className = 'empty';
          empty.textContent = '当前没有可派发的承接人';
          list.appendChild(empty);
        }
      }

      for (const button of Array.from(root.querySelectorAll<HTMLButtonElement>('[data-budget-id]'))) {
        button.setAttribute('aria-pressed', String(button.dataset.budgetId === this._budgetId));
      }
      const localError = this._error
        ?? (this.selectedCharacterId() === null
          ? '选中单位没有关联角色，无法派单'
          : assignees.length === 0
            ? '当前没有可派发的承接人'
            : '');
      const error = root.querySelector('[data-role="error"]');
      if (error) error.textContent = localError;
      const submit = root.querySelector<HTMLButtonElement>('[data-action="submit"]');
      if (submit) submit.disabled = this.selectedCharacterId() === null || this._assigneeId === null;
    }

    private submit(): void {
      const options = this._options;
      const deps = this._deps;
      if (!options || !deps) return;
      const characterId = this.selectedCharacterId();
      const prompt = this.shadowRoot?.querySelector<HTMLTextAreaElement>('[data-role="prompt"]')?.value ?? '';
      const command = characterId === null
        ? null
        : buildTaskAssignCommand(characterId, prompt, this._assigneeId);
      if (!command || command.type !== 'task.assign') {
        this._error = '请先填写任务指令，并选择承接人';
        this.render();
        return;
      }
      const budget = dispatchBudgetPreset(this._budgetId);
      deps.dispatch({
        ...command,
        timeoutMs: budget.timeoutMs,
        maxOutputEvents: budget.maxOutputEvents,
      });
      window.dispatchEvent(new CustomEvent<BattlefieldDispatchOpenOptions>(
        BATTLEFIELD_DISPATCH_SUBMITTED_EVENT,
        { detail: options },
      ));
      this.close();
    }

    private buildDom(): void {
      const root = this.shadowRoot;
      if (!root || root.childElementCount > 0) return;
      root.innerHTML = `
        <style>
          :host { all: initial; position: fixed; inset: 0; z-index: ${zVar('spotlight')}; display: block; pointer-events: auto; font-family: var(--srf-font-ui); }
          :host(:not([open])) { display: none; }
          .backdrop { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; padding: var(--srf-spacing-xl); box-sizing: border-box; background: var(--srf-backdrop); }
          .panel { box-sizing: border-box; width: min(600px, 92vw); max-height: 84vh; overflow-y: auto; padding: var(--srf-spacing-xl); background: var(--srf-panel); border: var(--srf-border-width) solid var(--srf-accent); border-radius: var(--srf-radius); box-shadow: var(--srf-double-shadow, var(--srf-shadow-lg)); color: var(--srf-text); }
          .head { display: flex; align-items: center; justify-content: space-between; gap: var(--srf-spacing-md); margin-bottom: var(--srf-spacing-md); }
          .title { color: var(--srf-accent); font-size: var(--srf-font-size-lg); font-weight: var(--srf-font-weight-semibold); }
          .subject, .label { color: var(--srf-text-muted); font-size: var(--srf-font-size-sm); }
          .subject { margin-bottom: var(--srf-spacing-lg); }
          .label { display: block; margin: var(--srf-spacing-md) 0 var(--srf-spacing-xs); }
          textarea { box-sizing: border-box; width: 100%; min-height: 112px; resize: vertical; padding: var(--srf-spacing-md); background: var(--srf-panel-elevated); color: var(--srf-text); border: var(--srf-border-width) solid var(--srf-border-strong); border-radius: var(--srf-radius); font-family: var(--srf-font-ui); line-height: var(--srf-line-height); }
          .assignees { display: grid; gap: var(--srf-spacing-xs); max-height: 220px; overflow-y: auto; }
          .budgets { display: grid; grid-template-columns: repeat(3, 1fr); gap: var(--srf-spacing-xs); }
          button { padding: var(--srf-spacing-sm) var(--srf-spacing-md); background: var(--srf-panel-elevated); color: var(--srf-text); border: var(--srf-border-width) solid var(--srf-border-strong); border-radius: var(--srf-radius); font-family: var(--srf-font-ui); cursor: pointer; }
          button[aria-pressed="true"], button[data-action="submit"] { border-color: var(--srf-accent); }
          button[aria-pressed="true"] { background: var(--srf-panel); }
          button:focus-visible, textarea:focus-visible { outline-color: var(--srf-accent); }
          button:disabled { opacity: 0.55; cursor: not-allowed; }
          .assignee { display: grid; gap: var(--srf-spacing-xxs); text-align: left; }
          .assignee-name { font-size: var(--srf-font-size-sm); font-weight: var(--srf-font-weight-semibold); }
          .assignee-reason, .empty { color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); }
          .budget { font-size: var(--srf-font-size-xs); line-height: var(--srf-line-height); }
          .error { min-height: 1.5em; margin-top: var(--srf-spacing-md); color: var(--srf-danger); font-size: var(--srf-font-size-sm); }
          .actions { display: flex; justify-content: flex-end; gap: var(--srf-spacing-sm); }
          .close { padding: var(--srf-spacing-xxs) var(--srf-spacing-xs); color: var(--srf-text-muted); }
          @media (max-width: 640px) { .budgets { grid-template-columns: 1fr; } }
        </style>
        <div class="backdrop" data-role="backdrop">
          <section class="panel" data-role="panel">
            <div class="head"><span class="title">战场派单</span><button type="button" class="close" data-action="close" aria-label="关闭">×</button></div>
            <div class="subject" data-role="subject"></div>
            <label class="label" for="dispatch-prompt">任务指令</label>
            <textarea id="dispatch-prompt" data-role="prompt" placeholder="要写清目标、位置与交付"></textarea>
            <span class="label">承接人（默认推荐首位）</span>
            <div class="assignees" data-role="assignees"></div>
            <span class="label">预算三档</span>
            <div class="budgets">
              ${DISPATCH_BUDGET_PRESETS.map((preset) => `<button type="button" class="budget" data-budget-id="${preset.id}" aria-pressed="${preset.id === 'standard'}">${preset.label}</button>`).join('')}
            </div>
            <div class="error" data-role="error" role="alert"></div>
            <div class="actions"><button type="button" data-action="close">取消</button><button type="button" data-action="submit">派发任务</button></div>
          </section>
        </div>`;

      root.addEventListener('click', (event) => {
        if (event.target === root.querySelector('[data-role="backdrop"]')) {
          this.close();
          return;
        }
        const target = event.target as HTMLElement | null;
        const assignee = target?.closest<HTMLButtonElement>('[data-character-id]');
        if (assignee?.dataset.characterId) {
          this._assigneeId = assignee.dataset.characterId;
          this._error = null;
          this.render();
          return;
        }
        const budget = target?.closest<HTMLButtonElement>('[data-budget-id]');
        if (budget?.dataset.budgetId) {
          this._budgetId = budget.dataset.budgetId as DispatchBudgetId;
          this.render();
          return;
        }
        const action = target?.closest<HTMLElement>('[data-action]')?.dataset.action;
        if (action === 'close') this.close();
        else if (action === 'submit') this.submit();
      });
      root.querySelector('[data-role="prompt"]')?.addEventListener('keydown', (event) => {
        const keyEvent = event as KeyboardEvent;
        if (keyEvent.key === 'Enter' && (keyEvent.ctrlKey || keyEvent.metaKey)) {
          keyEvent.preventDefault();
          this.submit();
        }
      });
    }
  }

  customElements.define(BATTLEFIELD_DISPATCH_DIALOG_TAG, BattlefieldDispatchDialog);
  return BattlefieldDispatchDialog as unknown as typeof HTMLElement;
}

export function mountBattlefieldDispatchDialog(
  deps: BattlefieldDispatchDialogDeps,
  host: HTMLElement,
): {
  readonly element: StratBattlefieldDispatchDialogElement & { deps: BattlefieldDispatchDialogDeps | null };
  readonly unmount: () => void;
} {
  defineBattlefieldDispatchDialog();
  const element = document.createElement(BATTLEFIELD_DISPATCH_DIALOG_TAG) as StratBattlefieldDispatchDialogElement & {
    deps: BattlefieldDispatchDialogDeps | null;
  };
  element.deps = deps;
  host.appendChild(element);
  return { element, unmount: () => element.remove() };
}
