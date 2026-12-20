/**
 * 文件职责：**战场审批门清单** Web Component（`<strat-battlefield-approval-tray>`，
 * @since task_1797266284879_67 · mission_74）——
 *   战场右栏里的一块**常驻**清单：列出此刻所有卡在审批门（awaiting_approval）的任务，
 *   每条带「批准」「驳回」两个按钮，直接走既有命令构造（buildTaskApproveCommand /
 *   buildTaskRejectCommand）与既有 dispatch 通道。
 *
 * ============ 为什么要有这块清单 ============
 *   既有的审批入口有两条，都是**被动 / 局部**的：
 *     ① 确认卡（src/hud/components/battlefield-task-dialog/）：**只在恰好选中一个单位**
 *        且该角色的角色任务正卡在审批门时，才被 openApproval 链路拉起来
 *        （battlefield-task-dialog.ts:136-148）—— 选中集一变（多选 / 取消 / 选别的）
 *        门就够不着；没选中任何单位时，一条待批任务都看不见。
 *     ② agent-panel 的审批卡（src/hud/panels/agent-panel.ts:1248-1303）：**只对当前选中的
 *        那一个角色**生效，而且只显示该角色的**第一条**待批任务。
 *   ⇒ 缺口 = **战场级的常驻入口**：一屏内能看见「现在有几条任务在等我批」，逐条能批。
 *
 * ============ 口径依据 ============
 *   · 审批门契约（src/core/types.ts:429-431）：仅 running 可挂起；仅 awaiting_approval
 *     可 approve（回 running）/ reject（保持待批）⇒ **清单只收 awaiting_approval**。
 *   · 驳回（docs/UBIQUITOUS-LANGUAGE.md §六-3）：驳回**保持** awaiting_approval 并写
 *     rejectedAt ⇒ 被驳回的条目**仍在清单里**（门还开着），只是多一条留痕读数；
 *     **HUD 侧只呈现，不自持第二份真相**（不自己算相位、不预判批准结果）。
 *   · 命令协议**零新增**：只用 core 既有的 task.approve / task.reject（runtime.ts:998-1001），
 *     相位裁决仍在 core 状态机；真被拒（时序竞争）时 core 发 Notice，UI 不另开分支。
 *
 * ============ 禁止事项 ============
 *   1. import world / phaser / app —— 铁律：hud 只认识 core；
 *   2. 自己判相位 / 自己记「已批过」—— 真相只有 core 广播的那一份；
 *   3. 用 innerHTML 写正文 —— 任务标题与计划是外部输入，一律 textContent（XSS 面为零）；
 *   4. 每次广播都重建 DOM —— 读数指纹不变就跳过重建（perf 硬约束：core 全量广播）；
 *   5. 泄漏订阅 —— disconnectedCallback 必须退订。
 */

import type { HudCommand, WorldState } from '../../../core/types';
import { buildTaskApproveCommand, buildTaskRejectCommand } from '../../panels/agent-catalog';

import {
  APPROVAL_TRAY_HEADLINE,
  APPROVAL_TRAY_NO_PLAN_LABEL,
  APPROVAL_TRAY_REJECTED_LABEL,
  approvalTraySignature,
  deriveApprovalTray,
  type ApprovalTrayItem,
  type ApprovalTrayModel,
} from './approval-tray-catalog';

export const BATTLEFIELD_APPROVAL_TRAY_TAG = 'strat-battlefield-approval-tray';

/** 组件依赖面（与确认卡同一口径：dispatch + subscribe，没有别的）。 */
export interface BattlefieldApprovalTrayDeps {
  readonly dispatch: (command: HudCommand) => void;
  readonly subscribe: (handler: (state: WorldState) => void) => () => void;
}

/** 组件对外形状（组合根与测试按它观察）。 */
export interface StratBattlefieldApprovalTrayElement extends HTMLElement {
  /** 当前清单条数（观察口）。 */
  readonly itemCount: number;
  /** 当前是否可见（0 条 ⇒ 整块隐藏，不占版面）。 */
  readonly visible: boolean;
}

export function defineBattlefieldApprovalTray(): typeof HTMLElement {
  const registered = customElements.get(BATTLEFIELD_APPROVAL_TRAY_TAG);
  if (registered) return registered;

  class BattlefieldApprovalTray extends HTMLElement implements StratBattlefieldApprovalTrayElement {
    private _deps: BattlefieldApprovalTrayDeps | null = null;
    private _unsubscribe: (() => void) | null = null;
    private _model: ApprovalTrayModel = { items: [], count: 0 };
    private _signature = '';
    private _list: HTMLElement | null = null;
    private _count: HTMLElement | null = null;

    get itemCount(): number {
      return this._model.count;
    }

    get visible(): boolean {
      return this._model.count > 0;
    }

    /** 依赖注入（组合根与测试同款：先给 deps 再入 DOM，或先入 DOM 再给 deps 都成立）。 */
    set deps(value: BattlefieldApprovalTrayDeps | null) {
      this._deps = value;
      this.bind();
    }

    connectedCallback(): void {
      if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
      this.buildDom();
      // 没读到状态之前先藏着：空清单不该占版面（也不该让用户以为"没有事等你"其实是没连上）。
      this.hidden = true;
      this.bind();
    }

    disconnectedCallback(): void {
      this._unsubscribe?.();
      this._unsubscribe = null;
    }

    private bind(): void {
      if (!this.isConnected || !this._deps || this._unsubscribe) return;
      this._unsubscribe = this._deps.subscribe((state) => {
        const model = deriveApprovalTray(state);
        const signature = approvalTraySignature(model);
        if (signature === this._signature) return;
        this._signature = signature;
        this._model = model;
        this.render();
      });
    }

    private buildDom(): void {
      const root = this.shadowRoot;
      if (!root || root.childElementCount > 0) return;
      root.innerHTML = `
        <style>
          :host { all: initial; display: block; font-family: var(--srf-font-ui); color: var(--srf-text); }
          :host([hidden]) { display: none; }
          .panel {
            box-sizing: border-box;
            padding: var(--srf-spacing-sm) var(--srf-spacing-md);
            background: var(--srf-panel-elevated);
            border: var(--srf-border-width) solid var(--srf-warn);
            border-radius: var(--srf-radius);
            box-shadow: var(--srf-shadow);
          }
          .head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--srf-spacing-sm); margin-bottom: var(--srf-spacing-xs); }
          .headline { color: var(--srf-warn); font-size: var(--srf-font-size-sm); font-weight: var(--srf-font-weight-semibold); }
          .count { color: var(--srf-text-muted); font-size: var(--srf-font-size-caption); }
          .list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--srf-spacing-xs); }
          .item { display: flex; flex-direction: column; gap: var(--srf-spacing-xxs); padding-top: var(--srf-spacing-xs); border-top: var(--srf-border-width) solid var(--srf-border); }
          .item:first-child { padding-top: 0; border-top: none; }
          .title { color: var(--srf-text); font-size: var(--srf-font-size-caption); overflow-wrap: anywhere; }
          .meta { color: var(--srf-text-muted); font-size: var(--srf-font-size-caption); overflow-wrap: anywhere; }
          .state { color: var(--srf-warn); font-size: var(--srf-font-size-caption); }
          .actions { display: flex; gap: var(--srf-spacing-xs); margin-top: var(--srf-spacing-xxs); }
          button {
            padding: var(--srf-spacing-xxs) var(--srf-spacing-sm);
            background: var(--srf-panel);
            color: var(--srf-text);
            border: var(--srf-border-width) solid var(--srf-border-strong);
            border-radius: var(--srf-radius);
            font-family: var(--srf-font-ui);
            font-size: var(--srf-font-size-caption);
            cursor: pointer;
          }
          button[data-action="approve"] { border-color: var(--srf-accent); }
          button[data-action="reject"] { border-color: var(--srf-danger); }
        </style>
        <section class="panel" data-role="panel">
          <div class="head">
            <span class="headline" data-role="headline"></span>
            <span class="count" data-role="count"></span>
          </div>
          <ul class="list" data-role="list"></ul>
        </section>`;
      const headline = root.querySelector<HTMLElement>('[data-role="headline"]');
      if (headline) headline.textContent = APPROVAL_TRAY_HEADLINE;
      this._list = root.querySelector<HTMLElement>('[data-role="list"]');
      this._count = root.querySelector<HTMLElement>('[data-role="count"]');
      root.addEventListener('click', (event) => {
        const button = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-action]');
        if (!button) return;
        const taskId = button.getAttribute('data-task');
        const action = button.getAttribute('data-action');
        if (!taskId || !action) return;
        const command =
          action === 'approve'
            ? buildTaskApproveCommand(taskId)
            : action === 'reject'
              ? buildTaskRejectCommand(taskId)
              : null;
        if (!command) return;
        // 只发命令：相位裁决在 core 状态机（仅 awaiting_approval 生效）；
        // 真被拒（时序竞争：点下去之前它已经被别处批了）时 core 发 Notice —— UI 不另开分支。
        this._deps?.dispatch(command);
      });
    }

    private render(): void {
      this.hidden = this._model.count === 0;
      if (this._count) this._count.textContent = this._model.count > 0 ? `${this._model.count} 条待批` : '';
      const list = this._list;
      if (!list) return;
      list.textContent = '';
      for (const item of this._model.items) {
        list.appendChild(this.renderItem(item));
      }
    }

    /** 单条读数的 DOM（正文一律 textContent：任务标题 / 计划是外部输入）。 */
    private renderItem(item: ApprovalTrayItem): HTMLElement {
      const li = document.createElement('li');
      li.className = 'item';
      li.setAttribute('data-task', item.taskId);

      const title = document.createElement('div');
      title.className = 'title';
      title.setAttribute('data-role', 'title');
      title.textContent = item.title;
      li.appendChild(title);

      const meta = document.createElement('div');
      meta.className = 'meta';
      meta.setAttribute('data-role', 'meta');
      meta.textContent = `${item.characterName} · ${item.planSummary || APPROVAL_TRAY_NO_PLAN_LABEL}`;
      li.appendChild(meta);

      // 已驳回的留痕读数（§六-3：驳回保持待批、可重提）—— 只呈现 core 写回来的 rejectedAt / resubmissionCount。
      if (item.rejected) {
        const state = document.createElement('div');
        state.className = 'state';
        state.setAttribute('data-role', 'state');
        state.textContent =
          item.resubmissionCount > 0
            ? `${APPROVAL_TRAY_REJECTED_LABEL}（已重提 ${item.resubmissionCount} 次）`
            : APPROVAL_TRAY_REJECTED_LABEL;
        li.appendChild(state);
      }

      const actions = document.createElement('div');
      actions.className = 'actions';
      actions.appendChild(this.renderButton('approve', '批准', item.taskId));
      actions.appendChild(this.renderButton('reject', '驳回', item.taskId));
      li.appendChild(actions);

      return li;
    }

    private renderButton(action: string, label: string, taskId: string): HTMLButtonElement {
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('data-action', action);
      button.setAttribute('data-task', taskId);
      button.textContent = label;
      return button;
    }
  }

  customElements.define(BATTLEFIELD_APPROVAL_TRAY_TAG, BattlefieldApprovalTray);
  return BattlefieldApprovalTray as unknown as typeof HTMLElement;
}

/** 装配清单（挂进宿主槽位；deps 与 world-state 订阅同确认卡口径）。 */
export function mountBattlefieldApprovalTray(
  deps: BattlefieldApprovalTrayDeps,
  host: HTMLElement,
): {
  readonly element: StratBattlefieldApprovalTrayElement & { deps: BattlefieldApprovalTrayDeps | null };
  readonly unmount: () => void;
} {
  defineBattlefieldApprovalTray();
  const element = document.createElement(BATTLEFIELD_APPROVAL_TRAY_TAG) as StratBattlefieldApprovalTrayElement & {
    deps: BattlefieldApprovalTrayDeps | null;
  };
  element.deps = deps;
  host.appendChild(element);
  return { element, unmount: () => element.remove() };
}
