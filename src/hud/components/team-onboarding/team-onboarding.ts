import { scopeOf } from '../../../core/project/entity-scope';
import type { CharacterView, UnitView, WorldState } from '../../../core/types';
import { zVar } from '../../theme/layer-tokens';
import { defineStratButton, escapeHtml, STRAT_BUTTON_TAG } from '../../widgets/strat-button';

export const TEAM_ONBOARDING_TAG = 'strat-team-onboarding';
export const TEAM_ONBOARDING_CLOSE_EVENT = 'strat-team-onboarding-close';
export const TEAM_ONBOARDING_CREATE_CHARACTER_EVENT = 'strat-team-onboarding-create-character';
export const TEAM_ONBOARDING_GOAL_MAX_CODEPOINTS = 500;
export const TEAM_ONBOARDING_VERIFICATION_COMMANDS = Object.freeze([
  'npm run typecheck && npm run typecheck:app && npm run typecheck:tests',
]);

export interface TeamOnboardingCreateInput {
  readonly goal: string;
  readonly instanceId: string;
  readonly leadCharacterId: string;
  readonly verificationCommands: readonly string[];
}

export interface TeamOnboardingMember {
  readonly role: 'lead' | 'implementer' | 'reviewer';
  readonly characterId: string;
  readonly characterName: string;
  readonly unitId: string;
  readonly unitName: string;
}

export interface TeamOnboardingPlan {
  readonly version: 1;
  readonly planId: string;
  readonly status: 'draft';
  readonly goal: string;
  readonly instanceId: string;
  readonly lead: TeamOnboardingMember;
  readonly implementer: TeamOnboardingMember;
  readonly reviewer: TeamOnboardingMember;
  readonly subtasks: readonly {
    readonly key: string;
    readonly title: string;
    readonly unitIds: readonly string[];
    readonly dependsOnKeys: readonly string[];
    readonly purpose: string;
  }[];
  readonly guardrails: {
    readonly maxAttempts: number;
    readonly timeoutMs: number;
    readonly maxOutputEvents: number;
    readonly wipLimit: number;
    readonly verificationCommands: readonly string[];
    readonly mergeAndBudgetConfirmedBy: string;
    readonly selfMergeAllowed: false;
    readonly sharedBudgetAcrossAttempts: true;
  };
  readonly stopContract: {
    readonly capability: 'evaluation-halt';
    readonly httpEndpoint: string;
    readonly serviceMethod: string;
    readonly guarantees: readonly string[];
  };
  readonly creationSteps: readonly { readonly executed: false }[];
}

export interface TeamOnboardingPlanPort {
  create(input: TeamOnboardingCreateInput): Promise<TeamOnboardingPlan>;
}

export interface TeamOnboardingDeps {
  readonly subscribe: (handler: (state: WorldState) => void) => () => void;
  readonly teamPlans: TeamOnboardingPlanPort;
}

export interface TeamOnboardingOptions {
  readonly initialState?: WorldState | null;
}

export interface StratTeamOnboardingElement extends HTMLElement {
  deps: TeamOnboardingDeps | null;
  setState(state: WorldState | null): void;
  preview(): Promise<void>;
  readonly goal: string;
  readonly leadCharacterId: string;
  readonly plan: TeamOnboardingPlan | null;
  readonly pending: boolean;
  readonly error: string | null;
}

const STYLE = `
  :host { all: initial; display: block; position: absolute; inset: 0; z-index: ${zVar('modal')}; }
  * { box-sizing: border-box; }
  .screen { display: grid; grid-template-rows: auto minmax(0, 1fr) auto; height: 100%; background: var(--srf-bg); color: var(--srf-text); font-family: var(--srf-font-ui); font-size: var(--srf-font-size-md); line-height: var(--srf-line-height); }
  .topbar, .footer { display: flex; align-items: center; justify-content: space-between; gap: var(--srf-spacing-sm); flex-wrap: wrap; padding: var(--srf-spacing-sm) var(--srf-spacing-md); background: var(--srf-panel); }
  .topbar { border-bottom: var(--srf-border-width) solid var(--srf-border); }
  .footer { justify-content: flex-end; border-top: var(--srf-border-width) solid var(--srf-border); }
  .title { font-size: var(--srf-font-size-lg); font-weight: var(--srf-font-weight-semibold); }
  .steps, .ownership, .summary, .hint { color: var(--srf-text-muted); font-size: var(--srf-font-size-sm); }
  .ownership { flex: 1 0 100%; font-size: var(--srf-font-size-xs); overflow-wrap: anywhere; }
  .body { width: 100%; max-width: 1080px; margin: 0 auto; padding: var(--srf-spacing-md); overflow: auto; display: grid; gap: var(--srf-spacing-md); align-content: start; }
  .group { min-width: 0; display: grid; gap: var(--srf-spacing-sm); padding: var(--srf-spacing-md); background: var(--srf-panel); border: var(--srf-border-width) solid var(--srf-border); border-radius: var(--srf-radius); }
  .group-name { color: var(--srf-text-muted); font-size: var(--srf-font-size-sm); letter-spacing: 0.04em; }
  .goal { width: 100%; min-height: 64px; resize: vertical; background: var(--srf-bg); color: var(--srf-text); border: var(--srf-border-width) solid var(--srf-border); border-radius: var(--srf-radius); padding: var(--srf-spacing-xs) var(--srf-spacing-sm); font: inherit; line-height: var(--srf-line-height); }
  .controls { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: var(--srf-spacing-sm); align-items: end; }
  .field { min-width: 0; display: grid; gap: var(--srf-spacing-xxs); font-size: var(--srf-font-size-sm); }
  .field-name { color: var(--srf-text-muted); }
  .select { width: 100%; background: var(--srf-bg); color: var(--srf-text); border: var(--srf-border-width) solid var(--srf-border); border-radius: var(--srf-radius); padding: var(--srf-spacing-xs) var(--srf-spacing-sm); font: inherit; }
  .goal-meta { display: flex; justify-content: space-between; gap: var(--srf-spacing-sm); flex-wrap: wrap; }
  .counter { color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); }
  .error { margin: 0; color: var(--srf-danger); font-size: var(--srf-font-size-sm); overflow-wrap: anywhere; }
  .status { margin: 0; color: var(--srf-accent); font-size: var(--srf-font-size-sm); }
  .empty { margin: 0; color: var(--srf-text-muted); font-size: var(--srf-font-size-sm); overflow-wrap: anywhere; }
  .empty-actions { display: flex; gap: var(--srf-spacing-sm); flex-wrap: wrap; }
  .draft-head { display: flex; justify-content: space-between; gap: var(--srf-spacing-sm); align-items: start; flex-wrap: wrap; }
  .draft-goal { margin: 0; font-weight: var(--srf-font-weight-semibold); overflow-wrap: anywhere; white-space: pre-wrap; }
  .draft-badge { flex: none; color: var(--srf-success); border: var(--srf-border-width) solid var(--srf-success); border-radius: var(--srf-radius); padding: 0 var(--srf-spacing-xs); font-size: var(--srf-font-size-xs); }
  .members { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--srf-spacing-sm); }
  .member { min-width: 0; padding: var(--srf-spacing-sm); background: var(--srf-panel-elevated); border: var(--srf-border-width) solid var(--srf-border); border-radius: var(--srf-radius); }
  .member-role { color: var(--srf-accent); font-size: var(--srf-font-size-xs); }
  .member-name { margin: var(--srf-spacing-xxs) 0; font-weight: var(--srf-font-weight-semibold); overflow-wrap: anywhere; }
  .member-unit { color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); overflow-wrap: anywhere; }
  .plan-grid { display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr); gap: var(--srf-spacing-md); }
  .dag { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--srf-spacing-xs); }
  .dag-node { position: relative; min-width: 0; padding: var(--srf-spacing-xs) var(--srf-spacing-sm); background: var(--srf-panel-elevated); border-left: var(--srf-border-width) solid var(--srf-accent); }
  .dag-title { font-size: var(--srf-font-size-sm); font-weight: var(--srf-font-weight-semibold); overflow-wrap: anywhere; }
  .dag-meta, .dag-purpose { color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); overflow-wrap: anywhere; }
  .guardrails { margin: 0; display: grid; grid-template-columns: auto minmax(0, 1fr); gap: var(--srf-spacing-xxs) var(--srf-spacing-sm); font-size: var(--srf-font-size-xs); }
  .guardrails dt { color: var(--srf-text-muted); }
  .guardrails dd { margin: 0; overflow-wrap: anywhere; }
  code { font-family: var(--srf-font-mono); font-size: var(--srf-font-size-xs); overflow-wrap: anywhere; white-space: pre-wrap; }
  .stop-list { margin: 0; padding-left: var(--srf-spacing-md); color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); }
  .readonly-note { margin: 0; color: var(--srf-warn); font-size: var(--srf-font-size-xs); }
  [hidden] { display: none !important; }
  @media (max-width: 760px) {
    .body { padding: var(--srf-spacing-sm); }
    .group { padding: var(--srf-spacing-sm); }
    .members, .plan-grid, .controls { grid-template-columns: minmax(0, 1fr); }
    .controls ${STRAT_BUTTON_TAG} { justify-self: start; }
  }
`;

function codePoints(value: string): number {
  return Array.from(value).length;
}

function usableUnit(units: readonly UnitView[], characterId: string): boolean {
  return units.some((unit) => unit.characterId === characterId
    && unit.online !== false && unit.status !== 'offline' && unit.status !== 'error');
}

function candidates(state: WorldState | null): CharacterView[] {
  if (!state) return [];
  const instanceId = scopeOf(state.activeInstanceId);
  return state.characters.filter((character) => scopeOf(character.instanceId) === instanceId
    && usableUnit(state.units, character.id));
}

function rosterSignature(state: WorldState | null): string {
  if (!state) return 'none';
  return JSON.stringify({
    instanceId: scopeOf(state.activeInstanceId),
    characters: state.characters.map((character) => [character.id, character.name, character.instanceId ?? null]),
    units: state.units.map((unit) => [unit.id, unit.characterId ?? null, unit.status, unit.online ?? null]),
  });
}

export function defineTeamOnboarding(): typeof HTMLElement {
  defineStratButton();
  const registered = customElements.get(TEAM_ONBOARDING_TAG);
  if (registered) return registered;

  class TeamOnboarding extends HTMLElement implements StratTeamOnboardingElement {
    private _deps: TeamOnboardingDeps | null = null;
    private _state: WorldState | null = null;
    private _unsubscribe: (() => void) | null = null;
    private _listenersBound = false;
    private _rosterSignature = '';
    private _goal = '';
    private _leadCharacterId = '';
    private _plan: TeamOnboardingPlan | null = null;
    private _error: string | null = null;
    private _pending: Promise<void> | null = null;
    private _generation = 0;

    get deps(): TeamOnboardingDeps | null { return this._deps; }
    set deps(value: TeamOnboardingDeps | null) {
      this._deps = value;
      this.bind();
    }

    get goal(): string { return this._goal; }
    get leadCharacterId(): string { return this._leadCharacterId; }
    get plan(): TeamOnboardingPlan | null { return this._plan; }
    get pending(): boolean { return this._pending !== null; }
    get error(): string | null { return this._error; }

    connectedCallback(): void {
      if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
      this.render();
      if (!this._listenersBound) {
        this._listenersBound = true;
        this.shadowRoot?.addEventListener('strat-button-click', (event) => this.onAction(event));
        this.shadowRoot?.addEventListener('input', (event) => this.onInput(event));
        this.shadowRoot?.addEventListener('change', (event) => this.onInput(event));
      }
      this.bind();
    }

    disconnectedCallback(): void {
      this._unsubscribe?.();
      this._unsubscribe = null;
      this._generation += 1;
    }

    setState(state: WorldState | null): void {
      this._state = state;
      const signature = rosterSignature(state);
      if (signature === this._rosterSignature) return;
      this._rosterSignature = signature;
      if (!this._leadCharacterId) this._leadCharacterId = candidates(state)[0]?.id ?? '';
      if (this.isConnected) this.render();
    }

    preview(): Promise<void> {
      if (this._pending) return this._pending;
      const goal = this._goal.trim();
      if (!goal) {
        this._error = '先写一句目标，例如「把登录页报错补齐，并用测试验证」；目标不能为空';
        this._plan = null;
        this.refreshDynamic();
        return Promise.resolve();
      }
      if (/\r|\n/u.test(goal)) {
        this._error = '目标必须是一句话：请去掉换行后再生成 TeamPlan';
        this._plan = null;
        this.refreshDynamic();
        return Promise.resolve();
      }
      if (codePoints(goal) > TEAM_ONBOARDING_GOAL_MAX_CODEPOINTS) {
        this._error = `目标超过 ${TEAM_ONBOARDING_GOAL_MAX_CODEPOINTS} 码点上限，当前 ${codePoints(goal)} 码点；请保留最关键的一句话`;
        this._plan = null;
        this.refreshDynamic();
        return Promise.resolve();
      }
      const available = candidates(this._state);
      if (!this._state || available.length === 0) {
        this._error = '当前副本没有可用角色：请先完成角色建档，TeamPlan 不会伪造主控';
        this._plan = null;
        this.refreshDynamic();
        return Promise.resolve();
      }
      if (!this._leadCharacterId || !available.some((character) => character.id === this._leadCharacterId)) {
        this._error = '请选择一个当前副本中已绑定可用单位的主控；原目标已保留';
        this._plan = null;
        this.refreshDynamic();
        return Promise.resolve();
      }
      if (!this._deps) {
        this._error = 'TeamPlan 服务尚未接入：无法生成预览，目标与主控选择已保留';
        this.refreshDynamic();
        return Promise.resolve();
      }

      const generation = ++this._generation;
      this._error = null;
      this._plan = null;
      const request = this._deps.teamPlans.create({
        goal,
        instanceId: scopeOf(this._state.activeInstanceId),
        leadCharacterId: this._leadCharacterId,
        verificationCommands: [...TEAM_ONBOARDING_VERIFICATION_COMMANDS],
      }).then((plan) => {
        if (generation !== this._generation || !this.isConnected) return;
        this._plan = plan;
      }).catch((error: unknown) => {
        if (generation !== this._generation || !this.isConnected) return;
        this._error = error instanceof Error ? error.message : String(error);
      }).finally(() => {
        if (generation !== this._generation || !this.isConnected) return;
        this._pending = null;
        this.refreshDynamic();
      });
      this._pending = request;
      this.refreshDynamic();
      return request;
    }

    private bind(): void {
      if (!this.isConnected || !this._deps || this._unsubscribe) return;
      this._unsubscribe = this._deps.subscribe((state) => this.setState(state));
    }

    private onAction(event: Event): void {
      const target = event.target as HTMLElement | null;
      const action = target?.closest('[data-action]')?.getAttribute('data-action');
      if (action === 'preview') void this.preview();
      if (action === 'close') {
        this.dispatchEvent(new CustomEvent(TEAM_ONBOARDING_CLOSE_EVENT, { bubbles: true, composed: true }));
      }
      if (action === 'create-character') {
        this.dispatchEvent(new CustomEvent(TEAM_ONBOARDING_CREATE_CHARACTER_EVENT, { bubbles: true, composed: true }));
      }
    }

    private onInput(event: Event): void {
      const target = event.target as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null;
      if (!target) return;
      if (target.getAttribute('data-role') === 'goal-input') {
        this._goal = target.value;
      } else if (target.getAttribute('data-role') === 'lead-select') {
        this._leadCharacterId = target.value;
      } else {
        return;
      }
      this._plan = null;
      this._error = null;
      this.refreshDynamic();
    }

    private render(): void {
      if (!this.shadowRoot) return;
      const instanceId = this._state ? scopeOf(this._state.activeInstanceId) : '读取中';
      this.shadowRoot.innerHTML = `
        <style>${STYLE}</style>
        <section class="screen" data-role="team-onboarding">
          <header class="topbar">
            <span class="title">首启向导 · 一句话建队</span>
            <span class="steps">目标与主控 → TeamPlan 预览</span>
            <${STRAT_BUTTON_TAG} label="返回 RTS 画布" variant="default" data-action="close"></${STRAT_BUTTON_TAG}>
            <div class="ownership" data-role="instance">当前副本：${escapeHtml(instanceId)} · 只读角色名册，只生成草稿，不开工</div>
          </header>
          <main class="body">
            ${this.renderComposer()}
            <div data-role="feedback" aria-live="polite">${this.renderFeedback()}</div>
            <div data-role="plan">${this.renderPlan()}</div>
          </main>
          <footer class="footer">
            <span class="hint">预览不会创建 Mission / CharacterTask，也不会写入任务看板</span>
            <${STRAT_BUTTON_TAG} label="完成预览，返回 RTS 画布" variant="default" data-action="close"></${STRAT_BUTTON_TAG}>
          </footer>
        </section>
      `;
    }

    private renderComposer(): string {
      const available = candidates(this._state);
      const options = available.map((character) => `
        <option value="${escapeHtml(character.id)}"${character.id === this._leadCharacterId ? ' selected' : ''}>${escapeHtml(character.name)} · ${escapeHtml(character.id)}</option>
      `).join('');
      const empty = this._state && available.length === 0 ? `
        <div class="empty" data-role="team-empty">
          当前副本还没有可担当主控的角色（角色须属于当前副本并绑定可用单位）。先完成角色建档，再回来生成 TeamPlan；不会伪造主控。
        </div>
        <div class="empty-actions">
          <${STRAT_BUTTON_TAG} label="先去建档" variant="primary" data-action="create-character"></${STRAT_BUTTON_TAG}>
        </div>
      ` : '';
      return `
        <section class="group" data-role="composer">
          <div class="group-name">一句话目标</div>
          <textarea class="goal" rows="3" data-role="goal-input" aria-label="一句话目标" placeholder="例如：把登录页的报错提示补齐，并用测试验证" ${this.pending ? 'disabled' : ''}>${escapeHtml(this._goal)}</textarea>
          <div class="goal-meta"><span class="summary">说清要把什么做完即可；分工、DAG 与护栏由 TeamPlan 服务生成</span><span class="counter" data-role="goal-count">${codePoints(this._goal)} / ${TEAM_ONBOARDING_GOAL_MAX_CODEPOINTS}</span></div>
          <div class="controls">
            <label class="field"><span class="field-name">主控（lead）· 只列当前副本既有可用角色</span>
              <select class="select" data-role="lead-select" ${this.pending || available.length === 0 ? 'disabled' : ''}>
                ${available.length === 0 ? '<option value="">暂无可用角色</option>' : options}
              </select>
            </label>
            <${STRAT_BUTTON_TAG} label="${this.pending ? '正在生成…' : '生成 TeamPlan 预览'}" variant="primary" data-action="preview" ${this.pending ? 'disabled' : ''}></${STRAT_BUTTON_TAG}>
          </div>
          ${empty}
        </section>
      `;
    }

    private renderFeedback(): string {
      if (this._error) return `<p class="error" role="alert" data-role="team-error">${escapeHtml(this._error)}</p>`;
      if (this.pending) return '<p class="status" role="status" data-role="team-pending">正在请求 POST /api/team-plans 生成草稿… 不会派发 core 命令或创建任务</p>';
      return '';
    }

    private renderPlan(): string {
      const plan = this._plan;
      if (!plan) {
        return '<section class="group" data-role="plan-placeholder"><div class="group-name">TeamPlan 预览</div><p class="empty">生成后在这里查看主控 / 实施者 / 独立复核者、subtasks DAG、默认 guardrails 与 stopContract。此处没有确认创建或开工按钮。</p></section>';
      }
      const members = [plan.lead, plan.implementer, plan.reviewer];
      const memberCards = members.map((member) => {
        const role = member.role === 'lead' ? '主控 · lead' : member.role === 'implementer' ? '实施者 · implementer' : '独立复核者 · reviewer';
        return `<article class="member" data-role="team-member" data-team-role="${member.role}"><div class="member-role">${role}</div><div class="member-name">${escapeHtml(member.characterName)}</div><div class="member-unit">${escapeHtml(member.unitName)} · ${escapeHtml(member.characterId)}</div></article>`;
      }).join('');
      const nodes = plan.subtasks.map((subtask) => {
        const owners = subtask.unitIds.map((unitId) => {
          const member = members.find((candidate) => candidate.unitId === unitId);
          return member ? `${member.characterName}（${member.role}）` : unitId;
        }).join('、');
        const depends = subtask.dependsOnKeys.length === 0 ? '起点' : `前置：${subtask.dependsOnKeys.join('、')}`;
        return `<li class="dag-node" data-role="dag-node" data-key="${escapeHtml(subtask.key)}"><div class="dag-title">${escapeHtml(subtask.title)}</div><div class="dag-meta">${escapeHtml(depends)} · 承接：${escapeHtml(owners)}</div><div class="dag-purpose">${escapeHtml(subtask.purpose)}</div></li>`;
      }).join('');
      const guardrails = plan.guardrails;
      const stop = plan.stopContract;
      return `
        <section class="group" data-role="team-plan" data-plan-id="${escapeHtml(plan.planId)}">
          <div class="draft-head"><p class="draft-goal" data-role="plan-goal">${escapeHtml(plan.goal)}</p><span class="draft-badge">${plan.status} · 未开工</span></div>
          <p class="readonly-note">唯一真相：POST /api/team-plans 返回的 ${escapeHtml(plan.planId)}；${plan.creationSteps.length} 个后续步骤全部 executed=false</p>
          <div class="members">${memberCards}</div>
          <div class="plan-grid">
            <section><div class="group-name">subtasks DAG</div><ol class="dag">${nodes}</ol></section>
            <section><div class="group-name">默认 guardrails</div>
              <dl class="guardrails" data-role="guardrails">
                <dt>最大实施轮次</dt><dd>${guardrails.maxAttempts}（含首轮）</dd>
                <dt>共享硬超时</dt><dd>${guardrails.timeoutMs} ms</dd>
                <dt>共享输出预算</dt><dd>${guardrails.maxOutputEvents} events</dd>
                <dt>在制品上限</dt><dd>${guardrails.wipLimit}</dd>
                <dt>真实验证</dt><dd>${guardrails.verificationCommands.map((command) => `<code>${escapeHtml(command)}</code>`).join('<br>')}</dd>
                <dt>确认者</dt><dd>${escapeHtml(guardrails.mergeAndBudgetConfirmedBy)}</dd>
                <dt>自循环合并</dt><dd>${guardrails.selfMergeAllowed ? '允许' : '禁止'}</dd>
                <dt>跨轮共享预算</dt><dd>${guardrails.sharedBudgetAcrossAttempts ? '是' : '否'}</dd>
              </dl>
              <div class="group-name">stopContract</div>
              <code data-role="stop-contract">${escapeHtml(stop.httpEndpoint)}</code>
              <ul class="stop-list">${stop.guarantees.map((guarantee) => `<li>${escapeHtml(guarantee)}</li>`).join('')}</ul>
            </section>
          </div>
        </section>
      `;
    }

    private refreshDynamic(): void {
      const root = this.shadowRoot;
      if (!root) return;
      const feedback = root.querySelector('[data-role="feedback"]');
      if (feedback) feedback.innerHTML = this.renderFeedback();
      const plan = root.querySelector('[data-role="plan"]');
      if (plan) plan.innerHTML = this.renderPlan();
      const counter = root.querySelector('[data-role="goal-count"]');
      if (counter) counter.textContent = `${codePoints(this._goal)} / ${TEAM_ONBOARDING_GOAL_MAX_CODEPOINTS}`;
      const preview = root.querySelector('[data-action="preview"]');
      if (preview) {
        if (this.pending) preview.setAttribute('disabled', '');
        else preview.removeAttribute('disabled');
        preview.setAttribute('label', this.pending ? '正在生成…' : '生成 TeamPlan 预览');
      }
      const goal = root.querySelector('[data-role="goal-input"]');
      if (goal) {
        if (this.pending) goal.setAttribute('disabled', '');
        else goal.removeAttribute('disabled');
      }
      const lead = root.querySelector('[data-role="lead-select"]');
      if (lead) {
        if (this.pending || candidates(this._state).length === 0) lead.setAttribute('disabled', '');
        else lead.removeAttribute('disabled');
      }
    }
  }

  customElements.define(TEAM_ONBOARDING_TAG, TeamOnboarding);
  return TeamOnboarding as unknown as typeof HTMLElement;
}

export function mountTeamOnboarding(
  deps: TeamOnboardingDeps,
  host: HTMLElement,
  options: TeamOnboardingOptions = {},
): () => void {
  defineTeamOnboarding();
  const element = document.createElement(TEAM_ONBOARDING_TAG) as StratTeamOnboardingElement;
  element.deps = deps;
  host.appendChild(element);
  if (options.initialState !== undefined) element.setState(options.initialState);
  return () => { element.remove(); };
}
