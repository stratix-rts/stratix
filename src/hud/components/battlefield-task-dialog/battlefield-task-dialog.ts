import type { CharacterTask, HudCommand, TaskRetryResult, WorldState } from '../../../core/types';
import type { OcclusionController } from '../../layers/occlusion';
import {
  buildTaskApproveCommand,
  buildTaskRejectCommand,
  buildTaskRetryCommand,
} from '../../panels/agent-catalog';
import { zVar } from '../../theme/layer-tokens';

export const BATTLEFIELD_TASK_DIALOG_TAG = 'strat-battlefield-task-dialog';
export const BATTLEFIELD_TASK_OCCLUSION_ID = 'battlefield-task-dialog';

export interface BattlefieldTaskDialogDeps {
  readonly dispatch: (command: HudCommand) => void;
  readonly subscribe: (handler: (state: WorldState) => void) => () => void;
  readonly occlusion?: OcclusionController | null;
}

type DialogMode = 'approval' | 'retry';

export interface StratBattlefieldTaskDialogElement extends HTMLElement {
  openRetry(task: CharacterTask): void;
  completeRetry(result: TaskRetryResult): void;
  failRetry(taskId: string, message: string): void;
  close(): void;
  readonly opened: boolean;
}

export function defineBattlefieldTaskDialog(): typeof HTMLElement {
  const registered = customElements.get(BATTLEFIELD_TASK_DIALOG_TAG);
  if (registered) return registered;

  class BattlefieldTaskDialog extends HTMLElement implements StratBattlefieldTaskDialogElement {
    private _deps: BattlefieldTaskDialogDeps | null = null;
    private _unsubscribe: (() => void) | null = null;
    private _mode: DialogMode | null = null;
    private _task: CharacterTask | null = null;
    private _pending = false;
    private _result: TaskRetryResult | null = null;
    private _error: string | null = null;
    private _dismissedApprovalTaskId: string | null = null;
    private _approvalSelectionUnitId: string | null = null;

    set deps(value: BattlefieldTaskDialogDeps | null) {
      this._deps = value;
      this.bind();
    }

    get opened(): boolean {
      return this._mode !== null;
    }

    connectedCallback(): void {
      if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
      this.buildDom();
      this.bind();
      this.syncOpen();
    }

    disconnectedCallback(): void {
      this._unsubscribe?.();
      this._unsubscribe = null;
      this._deps?.occlusion?.closeModal(BATTLEFIELD_TASK_OCCLUSION_ID);
    }

    openRetry(task: CharacterTask): void {
      this._mode = 'retry';
      this._task = task;
      this._pending = false;
      this._result = null;
      this._error = null;
      this.syncOpen();
      this.render();
    }

    completeRetry(result: TaskRetryResult): void {
      if (this._mode !== 'retry' || this._task?.id !== result.taskId) return;
      this._pending = false;
      this._result = result;
      this._error = null;
      this.render();
    }

    failRetry(taskId: string, message: string): void {
      if (this._mode !== 'retry' || this._task?.id !== taskId) return;
      this._pending = false;
      this._error = message;
      this.render();
    }

    close(): void {
      if (this._mode === 'approval' && this._task) this._dismissedApprovalTaskId = this._task.id;
      this._mode = null;
      this._task = null;
      this._pending = false;
      this._result = null;
      this._error = null;
      this.syncOpen();
    }

    private bind(): void {
      if (!this.isConnected || !this._deps || this._unsubscribe) return;
      this._unsubscribe = this._deps.subscribe((state) => {
        const selectedUnitId = state.selection.unitIds.length === 1 ? state.selection.unitIds[0]! : null;
        if (selectedUnitId !== this._approvalSelectionUnitId) {
          this._approvalSelectionUnitId = selectedUnitId;
          this._dismissedApprovalTaskId = null;
        }
        if (this._mode === 'approval' && this._task) {
          const current = state.tasks?.find((task) => task.id === this._task?.id);
          if (current?.status !== 'awaiting_approval') {
            this.close();
            return;
          }
        }
        if (this._mode !== null || state.selection.unitIds.length !== 1) return;
        const unitId = state.selection.unitIds[0];
        const characterId = state.units.find((unit) => unit.id === unitId)?.characterId;
        if (!characterId) return;
        const task = state.tasks?.find(
          (item) => item.characterId === characterId && item.status === 'awaiting_approval',
        );
        if (!task || task.id === this._dismissedApprovalTaskId) return;
        this._mode = 'approval';
        this._task = task;
        this._error = null;
        this.syncOpen();
        this.render();
      });
    }

    private syncOpen(): void {
      const open = this._mode !== null;
      if (open) {
        this.setAttribute('open', '');
        this._deps?.occlusion?.openModal(BATTLEFIELD_TASK_OCCLUSION_ID, () => this.close());
      } else {
        this.removeAttribute('open');
        this._deps?.occlusion?.closeModal(BATTLEFIELD_TASK_OCCLUSION_ID);
      }
      this.setAttribute('role', 'dialog');
      this.setAttribute('aria-modal', 'true');
      this.setAttribute('aria-hidden', open ? 'false' : 'true');
      if (this._mode) this.setAttribute('data-mode', this._mode);
      else this.removeAttribute('data-mode');
    }

    private text(role: string, value: string): void {
      const node = this.shadowRoot?.querySelector(`[data-role="${role}"]`);
      if (node) node.textContent = value;
    }

    private render(): void {
      const task = this._task;
      if (!task) return;
      const approval = this._mode === 'approval';
      this.text('title', approval ? '计划待审批' : '集火 · 追加一轮尝试');
      this.text('summary', task.prompt);
      this.text('plan', approval ? task.plan ?? '' : task.output || '任务已卡住，可请求当前活跃副驾追加一轮真实尝试。');
      this.text('result', this._result
        ? `确认已生效 · 当前第 ${this._result.currentAttempt} 轮 / 上限 ${this._result.maxAttempts} 轮 · 确认记录 ${this._result.confirmationCount} 条 · 状态 ${this._result.status}`
        : '');
      this.text('error', this._error ?? '');
      const approve = this.shadowRoot?.querySelector<HTMLButtonElement>('[data-action="approve"]');
      const reject = this.shadowRoot?.querySelector<HTMLButtonElement>('[data-action="reject"]');
      const retry = this.shadowRoot?.querySelector<HTMLButtonElement>('[data-action="retry"]');
      if (approve) approve.hidden = !approval;
      if (reject) reject.hidden = !approval;
      if (retry) {
        retry.hidden = approval || this._result !== null;
        retry.disabled = this._pending;
        retry.textContent = this._pending ? '等待真实确认…' : '确认追加一轮';
      }
    }

    private buildDom(): void {
      const root = this.shadowRoot;
      if (!root || root.childElementCount > 0) return;
      root.innerHTML = `
        <style>
          :host { all: initial; position: fixed; inset: 0; z-index: ${zVar('spotlight')}; display: block; pointer-events: auto; font-family: var(--srf-font-ui); }
          :host(:not([open])) { display: none; }
          .backdrop { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; padding: var(--srf-spacing-xl); box-sizing: border-box; background: var(--srf-backdrop); }
          .panel { box-sizing: border-box; width: min(560px, 92vw); max-height: 80vh; overflow-y: auto; padding: var(--srf-spacing-xl); background: var(--srf-panel); border: var(--srf-border-width) solid var(--srf-warn); border-radius: var(--srf-radius); box-shadow: var(--srf-double-shadow, var(--srf-shadow-lg)); color: var(--srf-text); }
          .head { display: flex; align-items: center; justify-content: space-between; gap: var(--srf-spacing-md); margin-bottom: var(--srf-spacing-md); }
          .title { color: var(--srf-warn); font-size: var(--srf-font-size-lg); font-weight: var(--srf-font-weight-semibold); }
          .summary { margin-bottom: var(--srf-spacing-md); color: var(--srf-text-muted); font-size: var(--srf-font-size-sm); overflow-wrap: anywhere; }
          .plan { margin: 0 0 var(--srf-spacing-lg); max-height: 300px; overflow: auto; padding: var(--srf-spacing-md); background: var(--srf-panel-elevated); border-radius: var(--srf-radius); color: var(--srf-text); white-space: pre-wrap; overflow-wrap: anywhere; font-family: var(--srf-font-ui); font-size: var(--srf-font-size-sm); }
          .result { margin-bottom: var(--srf-spacing-md); color: var(--srf-success); font-size: var(--srf-font-size-sm); }
          .error { margin-bottom: var(--srf-spacing-md); color: var(--srf-danger); font-size: var(--srf-font-size-sm); }
          .actions { display: flex; justify-content: flex-end; gap: var(--srf-spacing-sm); }
          button { padding: var(--srf-spacing-sm) var(--srf-spacing-md); background: var(--srf-panel-elevated); color: var(--srf-text); border: var(--srf-border-width) solid var(--srf-border-strong); border-radius: var(--srf-radius); font-family: var(--srf-font-ui); cursor: pointer; }
          button[data-action="approve"], button[data-action="retry"] { border-color: var(--srf-accent); }
          button[data-action="reject"] { border-color: var(--srf-danger); }
          button:disabled { opacity: 0.55; cursor: wait; }
          button[hidden] { display: none; }
          .close { padding: var(--srf-spacing-xxs) var(--srf-spacing-xs); color: var(--srf-text-muted); }
        </style>
        <div class="backdrop" data-role="backdrop">
          <section class="panel" data-role="panel">
            <div class="head"><span class="title" data-role="title"></span><button type="button" class="close" data-action="close" aria-label="关闭">×</button></div>
            <div class="summary" data-role="summary"></div>
            <pre class="plan" data-role="plan"></pre>
            <div class="result" data-role="result" aria-live="polite"></div>
            <div class="error" data-role="error" role="alert"></div>
            <div class="actions">
              <button type="button" data-action="reject">驳回</button>
              <button type="button" data-action="approve">批准</button>
              <button type="button" data-action="retry">确认追加一轮</button>
            </div>
          </section>
        </div>`;
      root.addEventListener('click', (event) => {
        if (event.target === root.querySelector('[data-role="backdrop"]')) {
          this.close();
          return;
        }
        const button = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-action]');
        const action = button?.dataset.action;
        if (!action || !this._task || !this._deps) return;
        if (action === 'close') {
          this.close();
          return;
        }
        const command = action === 'approve'
          ? buildTaskApproveCommand(this._task.id)
          : action === 'reject'
            ? buildTaskRejectCommand(this._task.id)
            : action === 'retry'
              ? buildTaskRetryCommand(this._task.id)
              : null;
        if (!command) return;
        if (action === 'retry') {
          this._pending = true;
          this._error = null;
          this.render();
        }
        if (action === 'reject') this.close();
        this._deps.dispatch(command);
      });
    }
  }

  customElements.define(BATTLEFIELD_TASK_DIALOG_TAG, BattlefieldTaskDialog);
  return BattlefieldTaskDialog as unknown as typeof HTMLElement;
}

export function mountBattlefieldTaskDialog(
  deps: BattlefieldTaskDialogDeps,
  host: HTMLElement,
): { readonly element: StratBattlefieldTaskDialogElement & { deps: BattlefieldTaskDialogDeps | null }; readonly unmount: () => void } {
  defineBattlefieldTaskDialog();
  const element = document.createElement(BATTLEFIELD_TASK_DIALOG_TAG) as StratBattlefieldTaskDialogElement & {
    deps: BattlefieldTaskDialogDeps | null;
  };
  element.deps = deps;
  host.appendChild(element);
  return { element, unmount: () => element.remove() };
}
