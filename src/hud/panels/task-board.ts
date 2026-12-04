/**
 * task_185 M0：四列只读任务看板（<strat-task-board>）。
 *
 * - active / done / failed 三个批量视图拉取完整结果信封，分栏后不复制相位真相；
 * - 点卡片时才补拉该任务的 GET /result 与既有全文输出，展开态只是 UI 状态；
 * - 无拖拽、无本地乐观改状态。取消/重派/去审批/查看现场复用既有 HudCommand；
 *   自循环 halt 走 evaluation/halt 专用端口，不冒充 core 取消；
 * - diff 的逐文件增删来自信封，原始 diff/报告/现场以 file 链接打开信封给出的路径；
 * - 断开组件即退订；过期的异步刷新不会覆盖较新的结果。
 */

import type { TaskResultEnvelope, TaskResultFile } from '../../app/services/task-result';
import type { HudCommand, WorldState } from '../../core/types';
import type { HudBusAdapter } from '../bridge/bus-adapter';

import { buildTaskAssignCommand, buildTaskCancelCommand } from './agent-catalog';
import {
  localFileHref,
  resolveTaskBoard,
  taskBoardColumn,
  taskBoardMetadataSignature,
  type TaskBoardCardModel,
  type TaskBoardColumnId,
  type TaskBoardModel,
  type TaskBoardReadPort,
} from './task-board-catalog';

export const TASK_BOARD_TAG = 'strat-task-board';

export interface TaskBoardDeps extends Pick<HudBusAdapter, 'dispatch' | 'subscribe'> {
  readonly port: TaskBoardReadPort | null;
}

interface DetailState {
  readonly loading: boolean;
  readonly loaded: boolean;
  readonly output: string | null;
  readonly resultError: string | null;
  readonly outputError: string | null;
}

const EMPTY_DETAIL: DetailState = {
  loading: false,
  loaded: false,
  output: null,
  resultError: null,
  outputError: null,
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char] as string);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function shortCommit(commit: string): string {
  return commit.length > 12 ? commit.slice(0, 12) : commit;
}

function fileLink(filePath: string | null, label: string, role: string): string {
  if (!filePath) return `<span class="muted" data-role="${role}">${escapeHtml(label)}未记录</span>`;
  return `<a href="${escapeHtml(localFileHref(filePath))}" target="_blank" rel="noreferrer" data-role="${role}" title="${escapeHtml(filePath)}">${escapeHtml(label)}</a>`;
}

function renderChangeFile(file: TaskResultFile): string {
  const added = file.added === null ? '—' : `+${file.added}`;
  const removed = file.removed === null ? '—' : `-${file.removed}`;
  return `<li data-file="${escapeHtml(file.path)}"><code>${escapeHtml(file.path)}</code><span>${added} / ${removed}</span></li>`;
}

function renderEvaluation(result: TaskResultEnvelope): string {
  const evaluation = result.evaluation;
  if (!evaluation) return '';
  const outputBudget = evaluation.budget.maxOutputEvents === null
    ? `${evaluation.budget.usedOutputEvents}/∞`
    : `${evaluation.budget.usedOutputEvents}/${evaluation.budget.maxOutputEvents}`;
  const costBudget = evaluation.budget.maxCostUnits === null
    ? `${evaluation.budget.usedCostUnits}/∞`
    : `${evaluation.budget.usedCostUnits}/${evaluation.budget.maxCostUnits}`;
  const human = evaluation.humanAction
    ? `<div class="warning" data-role="evaluation-human">${escapeHtml(evaluation.humanAction.summary)}</div>`
    : '';
  const driver = evaluation.driverAction
    ? `<div class="warning" data-role="evaluation-driver">待副驾 ${escapeHtml(evaluation.driverAction.driverId)} 确认：${escapeHtml(evaluation.driverAction.summary)}</div>`
    : '';
  const confirmations = evaluation.confirmations.length > 0
    ? `<div class="small" data-role="evaluation-confirmations">${evaluation.confirmations.map((item) =>
      `副驾 ${escapeHtml(item.driverId)} · ${escapeHtml(item.decision)} · ${escapeHtml(item.summary)}`).join('<br>')}</div>`
    : '';
  const rounds = evaluation.attempts.map((attempt) => {
    const differences = attempt.review?.differences.map((difference) =>
      `<li><code>${escapeHtml(difference.path ?? '全局')}</code>：期望 ${escapeHtml(difference.expected)}；实际 ${escapeHtml(difference.actual)}</li>`
    ).join('') ?? '';
    const commands = attempt.verification.map((record) =>
      `<li><code>${escapeHtml(record.command)}</code> · exit ${record.exitCode} · ${record.status}</li>`
    ).join('');
    return `<details class="evaluation-round" data-role="evaluation-round" data-attempt="${attempt.attempt}">
      <summary>第 ${attempt.attempt} 轮 · ${escapeHtml(attempt.review?.effectiveDecision ?? attempt.status)}${attempt.failureReason ? ` · ${escapeHtml(attempt.failureReason)}` : ''}</summary>
      <div class="small">实施：${escapeHtml(attempt.implementation?.summary ?? '未产出')}；复核：${escapeHtml(attempt.review?.summary ?? '未复核')}</div>
      ${commands ? `<ul class="files">${commands}</ul>` : ''}
      ${differences ? `<ul class="files" data-role="evaluation-differences">${differences}</ul>` : ''}
    </details>`;
  }).join('');
  return `<section data-role="evaluation"><h3>评估-优化自循环</h3>
    <div class="small muted">worker ${escapeHtml(evaluation.implementerId)} · reviewer ${escapeHtml(evaluation.reviewerId)} · ${evaluation.currentAttempt}/${evaluation.maxAttempts} 轮</div>
    <div class="small muted" data-role="evaluation-budget">共享输出预算 ${escapeHtml(outputBudget)} · 共享成本 ${escapeHtml(costBudget)} · 统一 deadline ${evaluation.budget.deadlineAt}</div>
    ${human}${driver}${confirmations}${rounds || '<div class="muted small">尚未完成首轮</div>'}
  </section>`;
}

export interface StratTaskBoardElement extends HTMLElement {
  readonly model: TaskBoardModel;
  readonly results: readonly TaskResultEnvelope[];
  readonly lastState: WorldState | null;
  readonly expandedTaskIds: readonly string[];
  refresh(): Promise<void>;
}

export function defineTaskBoard(): typeof HTMLElement {
  const existing = customElements.get(TASK_BOARD_TAG);
  if (existing) return existing as unknown as typeof HTMLElement;

  class TaskBoard extends HTMLElement implements StratTaskBoardElement {
    private _deps: TaskBoardDeps | null = null;
    private _state: WorldState | null = null;
    private _results: TaskResultEnvelope[] = [];
    private _model: TaskBoardModel = resolveTaskBoard([], null);
    private _unsubscribe: (() => void) | null = null;
    private _listenersBound = false;
    private _metadataSignature: string | null = null;
    private _expandedTasks = new Set<string>();
    private _openColumns = new Set<TaskBoardColumnId>(['running']);
    private _details = new Map<string, DetailState>();
    private _loading = false;
    private _error: string | null = null;
    private _refreshPromise: Promise<void> | null = null;
    private _refreshAgain = false;
    private _generation = 0;

    get model(): TaskBoardModel { return this._model; }
    get results(): readonly TaskResultEnvelope[] { return this._results; }
    get lastState(): WorldState | null { return this._state; }
    get expandedTaskIds(): readonly string[] { return [...this._expandedTasks]; }

    /** 组合根在挂载前注入一次；不提供运行中替换读取口的隐式通道。 */
    initialize(deps: TaskBoardDeps): void {
      if (this._deps) throw new Error('task board dependencies already initialized');
      this._deps = deps;
      this.bindAdapter();
    }

    connectedCallback(): void {
      if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
      this.renderChrome();
      this.bindAdapter();
      this.render();
      void this.refresh();
    }

    disconnectedCallback(): void {
      this._unsubscribe?.();
      this._unsubscribe = null;
      this._generation += 1;
    }

    async refresh(): Promise<void> {
      if (this._refreshPromise) {
        this._refreshAgain = true;
        return this._refreshPromise;
      }
      const generation = ++this._generation;
      this._loading = true;
      this._error = null;
      this.render();
      this._refreshPromise = this.loadAll(generation);
      try {
        await this._refreshPromise;
      } finally {
        this._refreshPromise = null;
        if (this._refreshAgain && this.isConnected) {
          this._refreshAgain = false;
          void this.refresh();
        }
      }
    }

    private async loadAll(generation: number): Promise<void> {
      const port = this._deps?.port;
      if (!port) {
        this._loading = false;
        this._error = '任务结果读取口未附着';
        this._results = [];
        this.render();
        return;
      }
      try {
        const pages = await Promise.all([
          this.readPages('active', port),
          this.readPages('done', port),
          this.readPages('failed', port),
        ]);
        if (!this.isConnected || generation !== this._generation) return;
        // 各视图服务端各自按最近活动排序；active 内部拆分 queued/running 时保持稳定序。
        this._results = pages.flat();
        this._error = null;
      } catch (error) {
        if (!this.isConnected || generation !== this._generation) return;
        this._error = describe(error);
      } finally {
        if (this.isConnected && generation === this._generation) {
          this._loading = false;
          this.render();
        }
      }
    }

    private async readPages(
      view: 'active' | 'done' | 'failed',
      port: TaskBoardReadPort,
    ): Promise<readonly TaskResultEnvelope[]> {
      const all: TaskResultEnvelope[] = [];
      const cursors = new Set<string>();
      const readPage = async (cursor?: string): Promise<void> => {
        const page = await port.list(view, cursor, 100);
        all.push(...page.tasks);
        if (!page.nextCursor) return;
        if (cursors.has(page.nextCursor)) throw new Error(`${view} 批量视图返回了重复游标`);
        cursors.add(page.nextCursor);
        await readPage(page.nextCursor);
      };
      await readPage();
      return all;
    }

    private bindAdapter(): void {
      if (!this._deps || this._unsubscribe || !this.isConnected) return;
      this._unsubscribe = this._deps.subscribe((state) => {
        const previous = this._metadataSignature;
        this._state = state;
        this._metadataSignature = taskBoardMetadataSignature(state);
        this.render();
        // core 的相位只当“该重取信封了”的触发信号，渲染仍只读信封。
        if (previous !== null && previous !== this._metadataSignature) void this.refresh();
      });
      this._metadataSignature = taskBoardMetadataSignature(this._state);
    }

    private card(taskId: string): TaskBoardCardModel | null {
      for (const column of Object.values(this._model.columns)) {
        const found = [...column.cards, ...column.history].find((item) => item.result.taskId === taskId);
        if (found) return found;
      }
      return null;
    }

    private async loadDetail(taskId: string): Promise<void> {
      const port = this._deps?.port;
      const current = this._details.get(taskId) ?? EMPTY_DETAIL;
      if (!port || current.loading || current.loaded) return;
      this._details.set(taskId, { ...EMPTY_DETAIL, loading: true });
      this.render();
      const [result, output] = await Promise.allSettled([
        port.get(taskId),
        port.readOutput(taskId),
      ]);
      if (!this.isConnected || !this._expandedTasks.has(taskId)) return;
      if (result.status === 'fulfilled') {
        const fresh = result.value;
        let replaced = false;
        this._results = this._results.map((item) => {
          if (item.taskId !== taskId) return item;
          replaced = true;
          return fresh;
        });
        if (!replaced) this._results = [...this._results, fresh];
      }
      this._details.set(taskId, {
        loading: false,
        loaded: true,
        output: output.status === 'fulfilled' ? output.value : null,
        resultError: result.status === 'rejected' ? describe(result.reason) : null,
        outputError: output.status === 'rejected' ? describe(output.reason) : null,
      });
      this.render();
    }

    private dispatch(command: HudCommand | null): void {
      if (command && this._deps) this._deps.dispatch(command);
    }

    private syncDisclosure(details: HTMLDetailsElement): void {
      const column = details.getAttribute('data-column') as TaskBoardColumnId | null;
      if (column && details.classList.contains('column')) {
        if (details.open) this._openColumns.add(column);
        else this._openColumns.delete(column);
        return;
      }
      const taskId = details.getAttribute('data-task-card');
      if (!taskId) return;
      if (details.open) {
        this._expandedTasks.add(taskId);
        void this.loadDetail(taskId);
      } else {
        this._expandedTasks.delete(taskId);
      }
    }

    private runAction(action: string, taskId: string): void {
      const card = this.card(taskId);
      if (!card) return;
      if (action === 'cancel' && card.canCancel) {
        this.dispatch(buildTaskCancelCommand(taskId));
        return;
      }
      if (action === 'halt-loop' && card.result.evaluation?.status === 'running') {
        const port = this._deps?.port;
        if (!port?.haltEvaluation) return;
        void port.haltEvaluation(taskId).then(() => this.refresh()).catch((error: unknown) => {
          this._error = `自循环 halt 失败：${describe(error)}`;
          this.render();
        });
        return;
      }
      if (action === 'reassign' && card.canReassign) {
        // 重派是同一原始 prompt 的新任务；绝不能拿卡片截断文案伪造指令。
        const prompt = this._state?.tasks?.find((task) => task.id === taskId)?.prompt;
        if (prompt) this.dispatch(buildTaskAssignCommand(card.result.characterId, prompt));
        return;
      }
      if (action === 'approval' && card.canApprove) {
        const unit = this._state?.units.find((item) => item.characterId === card.result.characterId);
        if (unit) this.dispatch({ type: 'unit.select', unitIds: [unit.id], mode: 'set' });
        return;
      }
      if (action === 'workspace' && card.result.instanceId) {
        this.dispatch({ type: 'project.enter', instanceId: card.result.instanceId });
      }
    }

    private renderChrome(): void {
      const root = this.shadowRoot;
      if (!root) return;
      root.innerHTML = `
        <style>
          :host { all: initial; display: block; min-height: 0; }
          * { box-sizing: border-box; }
          .panel {
            display: grid; gap: var(--srf-spacing-sm); padding: var(--srf-spacing-md);
            background: var(--srf-panel); color: var(--srf-text);
            border: var(--srf-outer-border-width, var(--srf-border-width)) solid var(--srf-border);
            border-radius: var(--srf-radius); box-shadow: var(--srf-double-shadow, var(--srf-shadow));
            font-family: var(--srf-font-ui); font-size: var(--srf-font-size-sm); line-height: var(--srf-line-height);
          }
          .head, .card-head, .meta, .delivery, .actions, .column-summary { display: flex; align-items: center; gap: var(--srf-spacing-xs); }
          .head { justify-content: space-between; }
          .title { font-size: var(--srf-font-size-lg); font-weight: var(--srf-font-weight-semibold); }
          .muted { color: var(--srf-text-muted); }
          .small { font-size: var(--srf-font-size-xs); }
          button { font: inherit; }
          .refresh, .action {
            padding: var(--srf-spacing-xxs) var(--srf-spacing-xs); background: transparent; color: var(--srf-text);
            border: var(--srf-border-width) solid var(--srf-border-strong); border-radius: var(--srf-radius); cursor: pointer;
          }
          .refresh:focus-visible, .action:focus-visible, summary:focus-visible, a:focus-visible {
            outline: var(--srf-border-width) solid var(--srf-accent); outline-offset: var(--srf-spacing-xxs);
          }
          .columns { display: grid; gap: var(--srf-spacing-sm); }
          .column { border: var(--srf-border-width) solid var(--srf-border); border-radius: var(--srf-radius); overflow: hidden; }
          .column > summary { padding: var(--srf-spacing-xs) var(--srf-spacing-sm); cursor: pointer; background: var(--srf-panel-elevated); }
          .column-summary { justify-content: space-between; font-weight: var(--srf-font-weight-semibold); }
          .count { color: var(--srf-text-muted); font-variant-numeric: tabular-nums; }
          .cards { display: grid; gap: var(--srf-spacing-xs); padding: var(--srf-spacing-xs); }
          .card { border: var(--srf-border-width) solid var(--srf-border); border-radius: var(--srf-radius); background: var(--srf-panel-elevated); }
          .card > summary { list-style: none; cursor: pointer; padding: var(--srf-spacing-sm); display: grid; gap: var(--srf-spacing-xs); }
          .card > summary::-webkit-details-marker, .column > summary::-webkit-details-marker, .history > summary::-webkit-details-marker { display: none; }
          .card-head { justify-content: space-between; align-items: flex-start; }
          .goal { font-weight: var(--srf-font-weight-semibold); overflow-wrap: anywhere; white-space: pre-wrap; }
          .status { flex: none; color: var(--srf-text-muted); border: var(--srf-border-width) solid var(--srf-border); border-radius: var(--srf-radius-pill); padding: 0 var(--srf-spacing-xs); font-size: var(--srf-font-size-xs); }
          .status[data-column="running"] { color: var(--srf-accent); border-color: var(--srf-accent); }
          .status[data-column="completed"] { color: var(--srf-success); border-color: var(--srf-success); }
          .status[data-column="failed"] { color: var(--srf-danger); border-color: var(--srf-danger); }
          .meta, .delivery { flex-wrap: wrap; color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); }
          .fact { min-width: 0; }
          .fact-label { color: var(--srf-text-disabled); margin-right: var(--srf-spacing-xxs); }
          .verification { font-family: var(--srf-font-mono); }
          a { color: var(--srf-accent); text-decoration: none; overflow-wrap: anywhere; }
          a:hover { text-decoration: underline; }
          .detail { display: grid; gap: var(--srf-spacing-sm); padding: 0 var(--srf-spacing-sm) var(--srf-spacing-sm); border-top: var(--srf-border-width) solid var(--srf-border); }
          .detail h3 { margin: var(--srf-spacing-xs) 0 0; font-size: var(--srf-font-size-sm); }
          .detail pre, .files {
            margin: 0; max-height: 240px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere;
            padding: var(--srf-spacing-xs); background: var(--srf-panel); border: var(--srf-border-width) solid var(--srf-border);
            border-radius: var(--srf-radius); font-family: var(--srf-font-mono); font-size: var(--srf-font-size-xs); color: var(--srf-text);
          }
          .files { list-style: none; display: grid; gap: var(--srf-spacing-xxs); }
          .files li { display: flex; justify-content: space-between; gap: var(--srf-spacing-xs); }
          .path { color: var(--srf-text-muted); font-family: var(--srf-font-mono); overflow-wrap: anywhere; }
          .error { color: var(--srf-danger); white-space: pre-wrap; }
          .warning { color: var(--srf-warn); }
          .actions { flex-wrap: wrap; }
          .action[data-action="cancel"], .action[data-action="reassign"] { color: var(--srf-warn); }
          .history { padding: 0 var(--srf-spacing-xs) var(--srf-spacing-xs); }
          .history > summary { cursor: pointer; color: var(--srf-text-muted); padding: var(--srf-spacing-xs); }
          .empty { color: var(--srf-text-muted); text-align: center; padding: var(--srf-spacing-lg); border: var(--srf-border-width) dashed var(--srf-border); border-radius: var(--srf-radius); }
        </style>
        <section class="panel" part="panel" aria-label="任务看板">
          <header class="head">
            <span class="title">任务看板</span>
            <button type="button" class="refresh" data-action="refresh">刷新</button>
          </header>
          <div class="small muted" data-role="summary"></div>
          <div data-role="feedback"></div>
          <div class="columns" data-role="columns"></div>
        </section>`;

      if (this._listenersBound) return;
      this._listenersBound = true;
      root.addEventListener('click', (event) => {
        const target = event.target as HTMLElement | null;
        const button = target?.closest?.('button[data-action]') as HTMLElement | null;
        if (button) {
          const action = button.getAttribute('data-action') ?? '';
          event.preventDefault();
          if (action === 'refresh') void this.refresh();
          else this.runAction(action, button.getAttribute('data-task') ?? '');
          return;
        }
        // 明确接管卡片/列 summary 的点击：同一入口在浏览器与 jsdom 都走这条路径，
        // 阻止浏览器默认切换后再同步一次，避免真实 toggle 与点击各加载两遍。
        if (target?.closest?.('a')) return;
        const summary = target?.closest?.('summary');
        const details = summary?.parentElement as HTMLDetailsElement | null;
        if (!details || !details.matches('.card[data-task-card], .column[data-column]')) return;
        event.preventDefault();
        details.open = !details.open;
        this.syncDisclosure(details);
      });
      // toggle 不冒泡；捕获委托避免每次重画给 details 重新挂监听器。
      root.addEventListener('toggle', (event) => {
        const details = event.target as HTMLDetailsElement | null;
        if (!details || details.tagName !== 'DETAILS') return;
        this.syncDisclosure(details);
      }, true);
    }

    private render(): void {
      const root = this.shadowRoot;
      if (!root) return;
      this._model = resolveTaskBoard(this._results, this._state);
      const summary = root.querySelector('[data-role="summary"]');
      if (summary) summary.textContent = `${this._model.total} 条真实任务结果 · 状态只读，点卡片查看证据`;
      const feedback = root.querySelector('[data-role="feedback"]');
      if (feedback) {
        feedback.innerHTML = this._loading
          ? '<div class="muted" data-role="loading">正在读取任务结果信封…</div>'
          : this._error ? `<div class="error" data-role="error">${escapeHtml(this._error)}</div>` : '';
      }
      const columns = root.querySelector('[data-role="columns"]');
      if (!columns) return;
      columns.innerHTML = (['queued', 'running', 'completed', 'failed'] as const)
        .map((id) => this.renderColumn(id))
        .join('');
    }

    private renderColumn(id: TaskBoardColumnId): string {
      const column = this._model.columns[id];
      const cards = column.cards.map((card) => this.renderCard(card)).join('');
      const history = column.history.length > 0
        ? `<details class="history" data-role="completed-history"><summary>历史（${column.history.length}）</summary><div class="cards">${column.history.map((card) => this.renderCard(card)).join('')}</div></details>`
        : '';
      const empty = column.count === 0 ? '<div class="empty small">这一列暂无任务</div>' : '';
      return `<details class="column" data-column="${id}" data-role="column" ${this._openColumns.has(id) ? 'open' : ''}>
        <summary><span class="column-summary"><span>${column.title}</span><span class="count" data-role="count">${column.count}</span></span></summary>
        <div class="cards">${cards}</div>${history}${empty}
      </details>`;
    }

    private renderCard(card: TaskBoardCardModel): string {
      const { result } = card;
      const id = result.taskId;
      const workspace = result.workspace;
      const commit = workspace?.headCommit ?? workspace?.wipCommit ?? null;
      const branch = workspace?.branch ?? null;
      const branchPart = branch && workspace
        ? `<a href="${escapeHtml(localFileHref(workspace.path))}" target="_blank" rel="noreferrer" data-role="branch-link" title="${escapeHtml(branch)}">${escapeHtml(branch)}</a>`
        : '<span class="muted">分支未记录</span>';
      const commitPart = commit && workspace
        ? `<a href="${escapeHtml(localFileHref(workspace.path))}" target="_blank" rel="noreferrer" data-role="commit-link" title="${escapeHtml(commit)}">${escapeHtml(shortCommit(commit))}</a>`
        : '<span class="muted">commit 未记录</span>';
      const sitePath = workspace?.path ?? result.artifacts.rescueDir;
      const statusDetail = [card.statusLabel, result.failureCode].filter(Boolean).join(' · ');
      return `<details class="card" data-task-card="${escapeHtml(id)}" data-column="${taskBoardColumn(card.result)}" draggable="false" ${this._expandedTasks.has(id) ? 'open' : ''}>
        <summary data-role="card-front">
          <span class="card-head"><span class="goal" data-role="goal" title="${escapeHtml(card.goal)}">${escapeHtml(card.goal)}</span><span class="status" data-column="${taskBoardColumn(card.result)}" data-role="status">${escapeHtml(statusDetail)}</span></span>
          <span class="meta fact" data-role="owner"><span class="fact-label">承接</span><span>${escapeHtml(card.agentLabel)}</span><span>·</span><span>${escapeHtml(card.projectLabel)}</span></span>
          <span class="meta fact" data-role="changes"><span class="fact-label">改动</span><span>${escapeHtml(card.changesLabel)}</span></span>
          <span class="meta fact verification" data-role="verification"><span class="fact-label">验证</span><span>${escapeHtml(card.verificationLabel)}</span></span>
          <span class="delivery fact" data-role="delivery"><span class="fact-label">交付</span>${branchPart}${commitPart}${fileLink(sitePath, '现场', 'site-link')}${fileLink(result.artifacts.reportPath, '报告', 'report-link')}</span>
        </summary>
        ${this._expandedTasks.has(id) ? this.renderDetail(card) : ''}
      </details>`;
    }

    private renderDetail(card: TaskBoardCardModel): string {
      const { result } = card;
      const detail = this._details.get(result.taskId) ?? EMPTY_DETAIL;
      if (detail.loading) return '<div class="detail muted" data-role="detail-loading">正在读取单条结果与原始输出…</div>';
      const errors = [detail.resultError, detail.outputError].filter((value): value is string => value !== null);
      const output = detail.outputError
        ? `<div class="error">原始输出读取失败：${escapeHtml(detail.outputError)}</div>`
        : `<pre data-role="test-output">${escapeHtml(detail.output ?? '（没有原始输出）')}</pre>`;
      const files = result.changes.files.length > 0 || result.changes.untracked.length > 0
        ? `<ul class="files" data-role="diff-files">${result.changes.files.map(renderChangeFile).join('')}${result.changes.untracked.map((file) => `<li data-file="${escapeHtml(file)}"><code>${escapeHtml(file)}</code><span>未跟踪</span></li>`).join('')}</ul>`
        : '<div class="muted small">没有文件改动</div>';
      const command = result.verification.command ?? '未记录验证命令';
      const blocked = result.blockedBy
        ? `<div class="warning" data-role="blocked-by">依赖阻断：${escapeHtml(result.blockedBy.taskId)} · ${escapeHtml(result.blockedBy.status)} · ${escapeHtml(result.blockedBy.summary)}</div>`
        : '';
      const promptAvailable = this._state?.tasks?.some((task) => task.id === result.taskId && task.prompt.trim().length > 0) ?? false;
      const unitAvailable = this._state?.units.some((unit) => unit.characterId === result.characterId) ?? false;
      const actions = [
        result.evaluation?.status === 'running' ? `<button type="button" class="action" data-action="halt-loop" data-task="${escapeHtml(result.taskId)}">Halt 自循环</button>` : '',
        card.canCancel ? `<button type="button" class="action" data-action="cancel" data-task="${escapeHtml(result.taskId)}">取消</button>` : '',
        card.canReassign && promptAvailable ? `<button type="button" class="action" data-action="reassign" data-task="${escapeHtml(result.taskId)}">重派</button>` : '',
        card.canApprove && unitAvailable ? `<button type="button" class="action" data-action="approval" data-task="${escapeHtml(result.taskId)}">去审批</button>` : '',
        card.canEnterWorkspace ? `<button type="button" class="action" data-action="workspace" data-task="${escapeHtml(result.taskId)}">查看现场</button>` : '',
      ].filter(Boolean).join('');
      const noReassign = card.canReassign && !promptAvailable
        ? '<span class="muted small">原始指令不在当前快照，未提供不安全的重派按钮</span>' : '';
      return `<div class="detail" data-role="detail">
        ${detail.resultError ? `<div class="error">单条信封刷新失败：${escapeHtml(detail.resultError)}</div>` : ''}
        ${blocked}
        ${renderEvaluation(result)}
        <section><h3>Diff</h3>${files}<div class="small">${fileLink(result.artifacts.diffPath, '打开原始 diff', 'diff-link')}</div></section>
        <section><h3>测试原始输出</h3><div class="small muted"><code>${escapeHtml(command)}</code></div>${output}<div class="small">${fileLink(result.verification.logPath, '原始日志', 'log-link')}</div></section>
        <section><h3>现场目录</h3><code class="path" data-role="workspace-path">${escapeHtml(result.workspace?.path ?? result.artifacts.rescueDir ?? '未记录')}</code><div class="small">${fileLink(result.artifacts.rescueDir, '成果物现场', 'rescue-link')}</div></section>
        ${errors.length === 0 && !detail.loaded ? '<div class="muted">点刷新后重试</div>' : ''}
        <div class="actions">${actions}${noReassign}</div>
      </div>`;
    }
  }

  customElements.define(TASK_BOARD_TAG, TaskBoard);
  return TaskBoard as unknown as typeof HTMLElement;
}

export function mountTaskBoard(deps: TaskBoardDeps, host: HTMLElement): () => void {
  defineTaskBoard();
  const element = document.createElement(TASK_BOARD_TAG) as StratTaskBoardElement & {
    initialize(deps: TaskBoardDeps): void;
  };
  element.initialize(deps);
  host.appendChild(element);
  return () => { element.remove(); };
}
