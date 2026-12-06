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
export const TEAM_ONBOARDING_EVALUATION_POLL_INTERVAL_MS = 1_000;
export const TEAM_ONBOARDING_EVALUATION_READBACK_GRACE_MS = 30_000;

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
  readonly activeDriver: string;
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

export interface TeamOnboardingExecutionResult {
  readonly planId: string;
  readonly instanceId: string;
  readonly idempotencyKey: string;
  readonly status: 'succeeded' | 'failed';
  readonly steps: readonly {
    readonly key: string;
    readonly executed: boolean;
    readonly entityIds: readonly string[];
  }[];
  readonly parentMissionId: string | null;
  readonly childMissionIds: Readonly<Record<string, string>>;
  readonly taskId: string | null;
  readonly workspace: { readonly cwd: string; readonly branch: string; readonly baseCommit: string } | null;
  readonly evaluation: { readonly loopId: string; readonly status: string } | null;
  readonly resumeFrom: string | null;
  readonly failedStep: string | null;
  readonly failedKey: string | null;
  readonly error: string | null;
  readonly journalPersistence: 'memory-only';
}

export interface TeamOnboardingPlanPort {
  create(input: TeamOnboardingCreateInput): Promise<TeamOnboardingPlan>;
  execute(
    plan: TeamOnboardingPlan,
    input: { readonly allowedPaths: readonly string[] },
  ): Promise<TeamOnboardingExecutionResult>;
}

export interface TeamOnboardingEvaluation {
  readonly loopId: string;
  readonly status: string;
}

export interface TeamOnboardingTaskResultPort {
  get(taskId: string): Promise<{
    readonly evaluation?: TeamOnboardingEvaluation | null;
  }>;
}

export interface TeamOnboardingDeps {
  readonly subscribe: (handler: (state: WorldState) => void) => () => void;
  readonly teamPlans: TeamOnboardingPlanPort;
  readonly taskBoard?: TeamOnboardingTaskResultPort | null;
}

export interface TeamOnboardingOptions {
  readonly initialState?: WorldState | null;
}

export interface StratTeamOnboardingElement extends HTMLElement {
  deps: TeamOnboardingDeps | null;
  setState(state: WorldState | null): void;
  preview(): Promise<void>;
  confirm(): Promise<void>;
  dispose(): void;
  readonly goal: string;
  readonly leadCharacterId: string;
  readonly allowedPaths: string;
  readonly plan: TeamOnboardingPlan | null;
  readonly execution: TeamOnboardingExecutionResult | null;
  readonly pending: boolean;
  readonly confirming: boolean;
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
  .goal, .scope { width: 100%; min-height: 64px; resize: vertical; background: var(--srf-bg); color: var(--srf-text); border: var(--srf-border-width) solid var(--srf-border); border-radius: var(--srf-radius); padding: var(--srf-spacing-xs) var(--srf-spacing-sm); font: inherit; line-height: var(--srf-line-height); }
  .scope { min-height: 56px; font-family: var(--srf-font-mono); font-size: var(--srf-font-size-xs); }
  .controls { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: var(--srf-spacing-sm); align-items: end; }
  .field { min-width: 0; display: grid; gap: var(--srf-spacing-xxs); font-size: var(--srf-font-size-sm); }
  .field-name { color: var(--srf-text-muted); }
  .select { width: 100%; background: var(--srf-bg); color: var(--srf-text); border: var(--srf-border-width) solid var(--srf-border); border-radius: var(--srf-radius); padding: var(--srf-spacing-xs) var(--srf-spacing-sm); font: inherit; }
  .goal-meta { display: flex; justify-content: space-between; gap: var(--srf-spacing-sm); flex-wrap: wrap; }
  .counter { color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); }
  .error { margin: 0; color: var(--srf-danger); font-size: var(--srf-font-size-sm); overflow-wrap: anywhere; white-space: pre-wrap; }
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
  .dag, .execution-list { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--srf-spacing-xs); }
  .dag-node { position: relative; min-width: 0; padding: var(--srf-spacing-xs) var(--srf-spacing-sm); background: var(--srf-panel-elevated); border-left: var(--srf-border-width) solid var(--srf-accent); }
  .dag-title { font-size: var(--srf-font-size-sm); font-weight: var(--srf-font-weight-semibold); overflow-wrap: anywhere; }
  .dag-meta, .dag-purpose { color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); overflow-wrap: anywhere; }
  .guardrails { margin: 0; display: grid; grid-template-columns: auto minmax(0, 1fr); gap: var(--srf-spacing-xxs) var(--srf-spacing-sm); font-size: var(--srf-font-size-xs); }
  .guardrails dt { color: var(--srf-text-muted); }
  .guardrails dd { margin: 0; overflow-wrap: anywhere; }
  code { font-family: var(--srf-font-mono); font-size: var(--srf-font-size-xs); overflow-wrap: anywhere; white-space: pre-wrap; }
  .stop-list { margin: 0; padding-left: var(--srf-spacing-md); color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); }
  .readonly-note { margin: 0; color: var(--srf-warn); font-size: var(--srf-font-size-xs); overflow-wrap: anywhere; white-space: pre-wrap; }
  .confirmation, .execution { min-width: 0; display: grid; gap: var(--srf-spacing-sm); padding-top: var(--srf-spacing-sm); border-top: var(--srf-border-width) solid var(--srf-border); }
  .confirmation ${STRAT_BUTTON_TAG} { justify-self: start; }
  .execution-step, .readback { min-width: 0; padding: var(--srf-spacing-xs) var(--srf-spacing-sm); background: var(--srf-panel-elevated); overflow-wrap: anywhere; white-space: pre-wrap; font-size: var(--srf-font-size-xs); }
  .readbacks { display: grid; gap: var(--srf-spacing-xxs); }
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

function terminalEvaluation(status: string | undefined): boolean {
  return status === 'completed' || status === 'needs_human' || status === 'halted';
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
    private _allowedPaths = '';
    private _plan: TeamOnboardingPlan | null = null;
    private _execution: TeamOnboardingExecutionResult | null = null;
    private _evaluationReadback: TeamOnboardingEvaluation | null = null;
    private _evaluationStale: string | null = null;
    private _error: string | null = null;
    private _pending: Promise<void> | null = null;
    private _confirmPending: Promise<void> | null = null;
    private _generation = 0;
    private _pollTimer: ReturnType<typeof setTimeout> | null = null;
    private _pollGeneration = 0;
    private _pollInFlight = false;
    private _pollCount = 0;

    get deps(): TeamOnboardingDeps | null { return this._deps; }
    set deps(value: TeamOnboardingDeps | null) {
      this._deps = value;
      this.bind();
    }

    get goal(): string { return this._goal; }
    get leadCharacterId(): string { return this._leadCharacterId; }
    get allowedPaths(): string { return this._allowedPaths; }
    get plan(): TeamOnboardingPlan | null { return this._plan; }
    get execution(): TeamOnboardingExecutionResult | null { return this._execution; }
    get pending(): boolean { return this._pending !== null; }
    get confirming(): boolean { return this._confirmPending !== null; }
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
      this.cleanup();
    }

    dispose(): void {
      this.cleanup();
      this.remove();
    }

    setState(state: WorldState | null): void {
      this._state = state;
      const signature = rosterSignature(state);
      if (signature === this._rosterSignature) {
        if (this._execution && this.isConnected) this.refreshDynamic();
        return;
      }
      this._rosterSignature = signature;
      if (!this._leadCharacterId) this._leadCharacterId = candidates(state)[0]?.id ?? '';
      if (this.isConnected) this.render();
    }

    preview(): Promise<void> {
      if (this._pending) return this._pending;
      if (this._confirmPending) return this._confirmPending;
      const goal = this._goal.trim();
      if (!goal) {
        this._error = '先写一句目标，例如「把登录页报错补齐，并用测试验证」；目标不能为空';
        this.clearPlan();
        this.refreshDynamic();
        return Promise.resolve();
      }
      if (/\r|\n/u.test(goal)) {
        this._error = '目标必须是一句话：请去掉换行后再生成 TeamPlan';
        this.clearPlan();
        this.refreshDynamic();
        return Promise.resolve();
      }
      if (codePoints(goal) > TEAM_ONBOARDING_GOAL_MAX_CODEPOINTS) {
        this._error = `目标超过 ${TEAM_ONBOARDING_GOAL_MAX_CODEPOINTS} 码点上限，当前 ${codePoints(goal)} 码点；请保留最关键的一句话`;
        this.clearPlan();
        this.refreshDynamic();
        return Promise.resolve();
      }
      const available = candidates(this._state);
      if (!this._state || available.length === 0) {
        this._error = '当前副本没有可用角色：请先完成角色建档，TeamPlan 不会伪造主控';
        this.clearPlan();
        this.refreshDynamic();
        return Promise.resolve();
      }
      if (!this._leadCharacterId || !available.some((character) => character.id === this._leadCharacterId)) {
        this._error = '请选择一个当前副本中已绑定可用单位的主控；原目标已保留';
        this.clearPlan();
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
      this.clearPlan();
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

    confirm(): Promise<void> {
      if (this._confirmPending) return this._confirmPending;
      const plan = this._plan;
      if (!plan) {
        this._error = '请先生成 TeamPlan 预览，再确认创建并开工';
        this.refreshDynamic();
        return Promise.resolve();
      }
      const allowedPaths = this._allowedPaths.split(/\r?\n/u).map((path) => path.trim()).filter(Boolean);
      if (allowedPaths.length === 0) {
        this._error = '写范围必填：请每行填写一个 repo-relative 路径；不会默认使用 "."，草稿与目标、主控均已保留';
        this.refreshDynamic();
        return Promise.resolve();
      }
      if (!this._deps) {
        this._error = 'TeamPlan 服务尚未接入：无法确认开工，目标、主控、写范围与草稿已保留';
        this.refreshDynamic();
        return Promise.resolve();
      }

      const generation = this._generation;
      this._error = null;
      this.stopEvaluationPolling();
      const request = this._deps.teamPlans.execute(plan, { allowedPaths }).then((execution) => {
        if (generation !== this._generation || !this.isConnected) return;
        this._execution = execution;
        this._evaluationReadback = null;
        this._evaluationStale = null;
        this.startEvaluationPolling();
      }).catch((error: unknown) => {
        if (generation !== this._generation || !this.isConnected) return;
        this._error = error instanceof Error ? error.message : String(error);
        if (this._execution) this.startEvaluationPolling();
      }).finally(() => {
        if (generation !== this._generation || !this.isConnected) return;
        this._confirmPending = null;
        this.refreshDynamic();
      });
      this._confirmPending = request;
      this.refreshDynamic();
      return request;
    }

    private cleanup(): void {
      this._generation += 1;
      this._unsubscribe?.();
      this._unsubscribe = null;
      this.stopEvaluationPolling();
    }

    private clearPlan(): void {
      this._plan = null;
      this._execution = null;
      this._evaluationReadback = null;
      this._evaluationStale = null;
      this.stopEvaluationPolling();
    }

    private bind(): void {
      if (!this.isConnected || !this._deps || this._unsubscribe) return;
      this._unsubscribe = this._deps.subscribe((state) => this.setState(state));
    }

    private onAction(event: Event): void {
      const target = event.target as HTMLElement | null;
      const action = target?.closest('[data-action]')?.getAttribute('data-action');
      if (action === 'preview') void this.preview();
      if (action === 'confirm') void this.confirm();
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
      const role = target.getAttribute('data-role');
      if (role === 'scope-input') {
        this._allowedPaths = target.value;
        this._error = null;
        const feedback = this.shadowRoot?.querySelector('[data-role="feedback"]');
        if (feedback) feedback.innerHTML = this.renderFeedback();
        return;
      }
      if (role === 'goal-input') {
        this._goal = target.value;
      } else if (role === 'lead-select') {
        this._leadCharacterId = target.value;
      } else {
        return;
      }
      this._generation += 1;
      this.clearPlan();
      this._error = null;
      this.refreshDynamic();
    }

    private currentEvaluation(): TeamOnboardingEvaluation | null {
      return this._evaluationReadback ?? this._execution?.evaluation ?? null;
    }

    private stopEvaluationPolling(): void {
      this._pollGeneration += 1;
      if (this._pollTimer) clearTimeout(this._pollTimer);
      this._pollTimer = null;
      this._pollInFlight = false;
    }

    private startEvaluationPolling(): void {
      this.stopEvaluationPolling();
      this._pollCount = 0;
      const generation = this._pollGeneration;
      if (this.currentEvaluation()?.status && terminalEvaluation(this.currentEvaluation()?.status)) return;
      void this.pollEvaluation(generation);
    }

    private evaluationMaxPolls(): number {
      const timeoutMs = this._plan?.guardrails.timeoutMs ?? 0;
      return Math.ceil(timeoutMs / TEAM_ONBOARDING_EVALUATION_POLL_INTERVAL_MS)
        + Math.ceil(TEAM_ONBOARDING_EVALUATION_READBACK_GRACE_MS / TEAM_ONBOARDING_EVALUATION_POLL_INTERVAL_MS);
    }

    private scheduleEvaluationPoll(generation: number): void {
      if (generation !== this._pollGeneration || this._pollTimer || !this.isConnected) return;
      if (!this._execution?.taskId || !this._deps?.taskBoard
        || terminalEvaluation(this.currentEvaluation()?.status)
        || this._pollCount >= this.evaluationMaxPolls()) return;
      this._pollTimer = setTimeout(() => {
        this._pollTimer = null;
        void this.pollEvaluation(generation);
      }, TEAM_ONBOARDING_EVALUATION_POLL_INTERVAL_MS);
    }

    private async pollEvaluation(generation: number): Promise<void> {
      const taskId = this._execution?.taskId;
      const taskBoard = this._deps?.taskBoard;
      if (generation !== this._pollGeneration || !this.isConnected || !taskId || !taskBoard
        || this._pollInFlight || terminalEvaluation(this.currentEvaluation()?.status)
        || this._pollCount >= this.evaluationMaxPolls()) return;
      this._pollInFlight = true;
      this._pollCount += 1;
      try {
        const envelope = await taskBoard.get(taskId);
        if (generation !== this._pollGeneration || !this.isConnected) return;
        const evaluation = envelope.evaluation as unknown;
        if (evaluation === null || evaluation === undefined) {
          this._evaluationReadback = null;
        } else {
          if (typeof evaluation !== 'object' || Array.isArray(evaluation)) {
            throw new Error('TaskResultEnvelope.evaluation 形状残缺');
          }
          const value = evaluation as Record<string, unknown>;
          if (typeof value.loopId !== 'string' || typeof value.status !== 'string') {
            throw new Error('TaskResultEnvelope.evaluation 缺少 loopId/status');
          }
          this._evaluationReadback = { loopId: value.loopId, status: value.status };
        }
        this._evaluationStale = null;
      } catch (error) {
        if (generation !== this._pollGeneration || !this.isConnected) return;
        this._evaluationStale = `evaluation 读回失败，展示最后一次真实回执（stale）：${error instanceof Error ? error.message : String(error)}`;
      } finally {
        if (generation === this._pollGeneration && this.isConnected) {
          this._pollInFlight = false;
          if (this._pollCount >= this.evaluationMaxPolls()
            && !terminalEvaluation(this.currentEvaluation()?.status)) {
            this._evaluationStale = `evaluation 读回已达本计划有界上限（按当前 draft 的 guardrails.timeoutMs 与 30s 读回宽限派生），保留最后一次真实回执；可拿真实 taskId=${this._execution?.taskId ?? '未返回'} 到任务看板继续查看`;
          }
          this.refreshDynamic();
          this.scheduleEvaluationPoll(generation);
        }
      }
    }

    private render(): void {
      if (!this.shadowRoot) return;
      const instanceId = this._state ? scopeOf(this._state.activeInstanceId) : '读取中';
      this.shadowRoot.innerHTML = `
        <style>${STYLE}</style>
        <section class="screen" data-role="team-onboarding">
          <header class="topbar">
            <span class="title">首启向导 · 一句话建队</span>
            <span class="steps">目标与主控 → TeamPlan 预览 → 确认开工</span>
            <${STRAT_BUTTON_TAG} label="返回 RTS 画布" variant="default" data-action="close"></${STRAT_BUTTON_TAG}>
            <div class="ownership" data-role="instance">当前副本：${escapeHtml(instanceId)} · 预览只生成草稿，确认后才调用真实 execute API</div>
          </header>
          <main class="body">
            ${this.renderComposer()}
            <div data-role="feedback" aria-live="polite">${this.renderFeedback()}</div>
            <div data-role="plan">${this.renderPlan()}</div>
          </main>
          <footer class="footer">
            <span class="hint">Mission / CharacterTask / evaluation 只读真实回执与 core 广播，不由界面改相位</span>
            <${STRAT_BUTTON_TAG} label="返回 RTS 画布" variant="default" data-action="close"></${STRAT_BUTTON_TAG}>
          </footer>
        </section>
      `;
    }

    private renderComposer(): string {
      const available = candidates(this._state);
      const busy = this.pending || this.confirming;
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
          <textarea class="goal" rows="3" data-role="goal-input" aria-label="一句话目标" placeholder="例如：把登录页的报错提示补齐，并用测试验证" ${busy ? 'disabled' : ''}>${escapeHtml(this._goal)}</textarea>
          <div class="goal-meta"><span class="summary">说清要把什么做完即可；分工、DAG 与护栏由 TeamPlan 服务生成</span><span class="counter" data-role="goal-count">${codePoints(this._goal)} / ${TEAM_ONBOARDING_GOAL_MAX_CODEPOINTS}</span></div>
          <div class="controls">
            <label class="field"><span class="field-name">主控（lead）· 只列当前副本既有可用角色</span>
              <select class="select" data-role="lead-select" ${busy || available.length === 0 ? 'disabled' : ''}>
                ${available.length === 0 ? '<option value="">暂无可用角色</option>' : options}
              </select>
            </label>
            <${STRAT_BUTTON_TAG} label="${this.pending ? '正在生成…' : '生成 TeamPlan 预览'}" variant="primary" data-action="preview" ${busy ? 'disabled' : ''}></${STRAT_BUTTON_TAG}>
          </div>
          ${empty}
        </section>
      `;
    }

    private renderFeedback(): string {
      if (this._error) return `<p class="error" role="alert" data-role="team-error">${escapeHtml(this._error)}</p>`;
      if (this.confirming) return '<p class="status" role="status" data-role="team-pending">正在请求真实 execute API；结果未返回前不展示任何本地执行进度</p>';
      if (this.pending) return '<p class="status" role="status" data-role="team-pending">正在请求 POST /api/team-plans 生成草稿… 不会派发 core 命令或创建任务</p>';
      return '';
    }

    private renderExecution(execution: TeamOnboardingExecutionResult): string {
      const steps = execution.steps.map((step) => `
        <li class="execution-step" data-role="execution-step" data-key="${escapeHtml(step.key)}">
          <code>${escapeHtml(step.key)}</code> · executed=${step.executed ? 'true' : 'false'} · entityIds=${escapeHtml(step.entityIds.join(', ') || '[]')}
        </li>
      `).join('');
      const mission = (label: string, key: string, id: string): string => {
        const real = this._state?.missions.find((item) => item.id === id);
        return `<div class="readback" data-role="core-mission" data-mission-key="${escapeHtml(key)}" data-mission-id="${escapeHtml(id)}">${escapeHtml(label)} <code>${escapeHtml(id)}</code> · ${real ? `core 相位：${escapeHtml(real.phase)}` : '等待 core 状态广播'}</div>`;
      };
      const missions = [
        execution.parentMissionId ? mission('parent Mission', 'parent', execution.parentMissionId) : '',
        ...Object.entries(execution.childMissionIds).map(([key, id]) => mission(`child Mission · ${key}`, key, id)),
      ].join('');
      const task = execution.taskId ? this._state?.tasks?.find((item) => item.id === execution.taskId) : null;
      const taskReadback = execution.taskId
        ? `<div class="readback" data-role="core-task" data-task-id="${escapeHtml(execution.taskId)}">CharacterTask <code>${escapeHtml(execution.taskId)}</code> · ${task ? `core 状态：${escapeHtml(task.status)}` : '等待 core 状态广播'}</div>`
        : '<div class="readback" data-role="core-task">CharacterTask：execute 回执未返回 taskId</div>';
      const evaluation = this.currentEvaluation();
      const evaluationSource = this._evaluationReadback ? 'TaskResultEnvelope' : 'execute 回执';
      const failure = execution.status === 'failed' ? `
        <p class="error" role="alert" data-role="execution-error">真实执行失败 · failedStep=${escapeHtml(execution.failedStep ?? 'null')} · failedKey=${escapeHtml(execution.failedKey ?? 'null')} · error=${escapeHtml(execution.error ?? 'null')}</p>
      ` : '';
      return `
        <section class="execution" data-role="execution" data-status="${execution.status}">
          <div class="group-name">真实 execute 回执 · ${execution.status}</div>
          <code data-role="execution-idempotency">idempotencyKey=${escapeHtml(execution.idempotencyKey)}</code>
          <ol class="execution-list">${steps}</ol>
          ${failure}
          <div class="readbacks">
            ${missions}
            ${taskReadback}
            <div class="readback" data-role="execution-workspace">${execution.workspace
              ? `workspace · branch=<code>${escapeHtml(execution.workspace.branch)}</code> · baseCommit=<code>${escapeHtml(execution.workspace.baseCommit)}</code> · cwd=<code>${escapeHtml(execution.workspace.cwd)}</code>`
              : 'workspace：execute 回执未返回'}</div>
            <div class="readback" data-role="execution-evaluation">${evaluation
              ? `evaluation（${evaluationSource}）· loopId=<code>${escapeHtml(evaluation.loopId)}</code> · status=<code>${escapeHtml(evaluation.status)}</code>`
              : 'evaluation：execute 回执与结果信封均未返回'}</div>
          </div>
          ${this._evaluationStale ? `<p class="readonly-note" role="status" data-role="evaluation-stale">${escapeHtml(this._evaluationStale)}</p>` : ''}
        </section>
      `;
    }

    private renderPlan(): string {
      const plan = this._plan;
      if (!plan) {
        return '<section class="group" data-role="plan-placeholder"><div class="group-name">TeamPlan 预览</div><p class="empty">生成后在这里查看分工、subtasks DAG、guardrails 与 stopContract；填写写范围后可一次确认创建并开工。</p></section>';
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
          <div class="draft-head"><p class="draft-goal" data-role="plan-goal">${escapeHtml(plan.goal)}</p><span class="draft-badge">${this._execution ? this._execution.status : `${plan.status} · 未开工`}</span></div>
          <p class="readonly-note">草稿唯一真相：POST /api/team-plans 返回的 ${escapeHtml(plan.planId)}；确认后的实体与 executed 只以下方真实 execute 回执为准</p>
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
          <section class="confirmation" data-role="confirmation">
            <label class="field"><span class="field-name">写范围 · 必填，每行一个 repo-relative 路径</span>
              <textarea class="scope" rows="3" data-role="scope-input" aria-label="写范围" placeholder="src/app/services/team-plan-client.ts&#10;reports/weak-model" ${this.confirming ? 'disabled' : ''}>${escapeHtml(this._allowedPaths)}</textarea>
            </label>
            <${STRAT_BUTTON_TAG} label="${this.confirming ? '正在请求真实 execute API…' : this._execution?.status === 'failed' ? '使用同一幂等键重试开工' : '确认创建并开工'}" variant="primary" data-action="confirm" ${this.confirming ? 'disabled' : ''}></${STRAT_BUTTON_TAG}>
          </section>
          ${this._execution ? this.renderExecution(this._execution) : ''}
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
        if (this.pending || this.confirming) preview.setAttribute('disabled', '');
        else preview.removeAttribute('disabled');
        preview.setAttribute('label', this.pending ? '正在生成…' : '生成 TeamPlan 预览');
      }
      const goal = root.querySelector('[data-role="goal-input"]');
      if (goal) {
        if (this.pending || this.confirming) goal.setAttribute('disabled', '');
        else goal.removeAttribute('disabled');
      }
      const lead = root.querySelector('[data-role="lead-select"]');
      if (lead) {
        if (this.pending || this.confirming || candidates(this._state).length === 0) lead.setAttribute('disabled', '');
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
  return () => { element.dispose(); };
}
