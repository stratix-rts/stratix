/**
 * task_185 M0：四列只读任务看板（<strat-task-board>）。
 *
 * - active / done / failed 三个批量视图拉取完整结果信封，分栏后不复制相位真相；
 * - 点卡片时才补拉该任务的 GET /result 与既有全文输出，展开态只是 UI 状态；
 * - 无拖拽、无本地乐观改状态。取消/重派/去审批/查看现场复用既有 HudCommand；
 *   自循环 halt 走 evaluation/halt 专用端口，不冒充 core 取消；
 * - diff 的逐文件增删来自信封，原始 diff/报告/现场以 file 链接打开信封给出的路径；
 * - 断开组件即退订；过期的异步刷新不会覆盖较新的结果。
 * - 待办（编组任务）区（mission_1796649463041_3 K2）：把 WorldState.missions 里 pending / draft 的编组任务
 *   画在四列之前。视图模型与重渲染签名只读复用 task-board-catalog 的 resolveMissionBacklog /
 *   missionBacklogSignature，不另算第二份状态；「确认」「撤掉」转成既有 HudCommand
 *   mission.confirm / mission.remove，能不能做由 core 裁决，面板不判。
 * - 编组推进段（M2 G8）：pending 编组任务的**常显**推进卡（标题 / 相位 / 单位数）——
 *   待办区默认折叠，一句话建队建出的编组（pending）在看板上就只剩一个计数，基地有单位而看板看不见推进。
 *   视图模型只读复用 task-board-catalog 的 missionProgressRows（同一份 mission 列表），不动既有任务卡的
 *   取数与渲染语义；没有 pending 编组时整段隐藏（零占位，看板逐字不变）。
 */

import type { TaskResultEnvelope, TaskResultFile } from '../../app/services/task-result';
import type { HudCommand, WorldState } from '../../core/types';
import type { HudBusAdapter } from '../bridge/bus-adapter';
import { ensureTeamWizard } from '../components/team-wizard/team-wizard';
import type { TeamWizardPort } from '../components/team-wizard/team-wizard-port';
import { isNarrowViewport, onNarrowViewportChange } from '../layout/narrow-viewport';

import { buildTaskAssignCommand, buildTaskCancelCommand } from './agent-catalog';
import { SWIMLANE_REWORK_EVENT, SWIMLANE_REWORK_RESULT_EVENT, SWIMLANE_TOGGLE_EVENT } from './swimlane';
import {
  EMPTY_TASK_BOARD_FILTER,
  localFileHref,
  MISSION_BACKLOG_COLLAPSE_AT,
  missionBacklogSignature,
  missionPhaseLabel,
  missionProgressRows,
  resolveMissionBacklog,
  resolveTaskBoard,
  resolveTaskBoardFilter,
  TASK_BOARD_COLUMN_TITLES,
  taskBoardColumn,
  taskBoardFilterActive,
  taskBoardFilterOptions,
  taskBoardMetadataSignature,
  taskBoardTimeLabel,
  type MissionBacklogModel,
  type MissionBacklogRow,
  type TaskBoardCardModel,
  type TaskBoardColumnId,
  type TaskBoardFilterDimension,
  type TaskBoardFilterState,
  type TaskBoardModel,
  type TaskBoardReadPort,
} from './task-board-catalog';
import { ensureTrophyWall, TROPHY_TOGGLE_EVENT } from './trophy-wall';

export const TASK_BOARD_TAG = 'strat-task-board';

export interface TaskBoardDeps extends Pick<HudBusAdapter, 'dispatch' | 'subscribe'> {
  readonly port: TaskBoardReadPort | null;
  /**
   * 一句话建队的写面端口（@since mission_1797444818877_8）。
   *
   * why 单独一条：建队写的是**角色与任务**（后端 confirm 端点的写面），
   *   与看板的「只读任务结果信封」不是一回事 —— 看板自己不发写请求，
   *   只把这条端口交给向导屏（向导才是那个按用户确认去写的界面）。
   * 缺省 / null ⇒ 头栏的『建队』入口仍然挂着，但向导会如实说「服务未接入」。
   */
  readonly teamWizard?: TeamWizardPort | null;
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

/** 交付链接：分支 / commit / 现场 / 报告。卡片正面与详情的事实段共用这一份。 */
function renderDelivery(card: TaskBoardCardModel): string {
  const { result } = card;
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
  return `${branchPart}${commitPart}${fileLink(sitePath, '现场', 'site-link')}${fileLink(result.artifacts.reportPath, '报告', 'report-link')}`;
}

/**
 * 事实段：承接 / 项目 / 改动 / 验证 / 交付。
 *
 * 全字段卡片正面与卡片详情共用这一个渲染函数（scope 决定 data-role 命名与承接是否拆分），
 * 不复制粘贴出第二份事实实现。
 */
function renderFacts(card: TaskBoardCardModel, scope: 'front' | 'detail'): string {
  const agent = escapeHtml(card.agentLabel);
  const project = escapeHtml(card.projectLabel);
  const delivery = renderDelivery(card);
  if (scope === 'front') {
    // 正面只显示名：ID 不上正面（详情里才给 ID）。
    return [
      `<span class="meta fact" data-role="owner"><span class="fact-label">承接</span><span>${escapeHtml(card.ownerLabel)}</span></span>`,
      `<span class="meta fact" data-role="changes"><span class="fact-label">改动</span><span>${escapeHtml(card.changesLabel)}</span></span>`,
      `<span class="meta fact verification" data-role="verification"><span class="fact-label">验证</span><span>${escapeHtml(card.verificationLabel)}</span></span>`,
      `<span class="delivery fact" data-role="delivery"><span class="fact-label">交付</span>${delivery}</span>`,
    ].join('');
  }
  return [
    `<div class="meta fact" data-role="fact-agent"><span class="fact-label">承接</span><span>${agent}</span></div>`,
    `<div class="meta fact" data-role="fact-project"><span class="fact-label">项目</span><span>${project}</span></div>`,
    `<div class="meta fact" data-role="fact-changes"><span class="fact-label">改动</span><span>${escapeHtml(card.changesLabel)}</span></div>`,
    `<div class="meta fact verification" data-role="fact-verification"><span class="fact-label">验证</span><span>${escapeHtml(card.verificationLabel)}</span></div>`,
    `<div class="delivery fact" data-role="fact-delivery"><span class="fact-label">交付</span>${delivery}</div>`,
  ].join('');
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

/**
 * 待办行的状态说明（mission_1796649463041_3 K2）：按顺序取第一条成立的 ——
 * 草稿 → 被阻断 → 在制已满 → 可开工。
 *
 * 只改「状态说明」的文字，不改按钮有没有：可确认与否是 core 的裁决（同 mission-confirm 的禁止事项 4），
 * 被阻断、在制已满都照渲染「确认」，面板不在本地判。
 */
function backlogStatusText(row: MissionBacklogRow, model: MissionBacklogModel): string {
  if (row.draft) return '草稿 · 未指派';
  if (row.blocked) return `被阻断：缺 ${row.blockedBy.map((dependency) => dependency.shortId).join('、')}`;
  if (model.atWipLimit) return `在制已满 ${model.inProgress}/${model.limit}`;
  return '可开工';
}

/** 待办区的一行（两行式）：「确认」只对 pending 行渲染，「撤掉」pending 与 draft 都有。 */
function renderBacklogRow(row: MissionBacklogRow, model: MissionBacklogModel): string {
  const missionId = escapeHtml(row.missionId);
  const priority = escapeHtml(row.priority);
  const title = escapeHtml(row.title);
  const status = escapeHtml(backlogStatusText(row, model));
  // 被阻断的 pending 行：「确认」照常渲染但禁用（K6）。能不能确认仍是 core 的裁决；这里只是把 core 判出来的
  // 「前置未满足」如实画成禁用态 —— 与可开工行像素级一样的可点按钮，等于在行级说「不行」、在按钮级说「可以」。
  // 在制已满的行不禁用：那是暂态，等在制的收尾就能确认。
  const confirm = row.phase !== 'pending'
    ? ''
    : row.blocked
      ? `<button type="button" class="action" data-action="backlog-confirm" data-mission-id="${missionId}" data-role="backlog-confirm" aria-label="确认 ${title}" disabled title="前置未满足，确认会被拒绝：${status}">确认</button>`
      : `<button type="button" class="action" data-action="backlog-confirm" data-mission-id="${missionId}" data-role="backlog-confirm" aria-label="确认 ${title}">确认</button>`;
  return `<div class="card backlog-row" data-role="backlog-row" data-mission-id="${missionId}" data-priority="${priority}" data-blocked="${row.blocked}" draggable="false">
    <span class="priority" data-priority="${priority}" data-role="backlog-priority">${priority}</span>
    <span class="goal backlog-title" data-role="backlog-title" title="${title}">${title}</span>
    <span class="backlog-status" data-role="backlog-status" title="${status}">${status}</span>
    <span class="time backlog-time" data-role="backlog-time">${escapeHtml(taskBoardTimeLabel(row.createdAt))}</span>
    <span class="backlog-actions">${confirm}<button type="button" class="action" data-action="backlog-cancel" data-mission-id="${missionId}" data-role="backlog-cancel" aria-label="撤掉 ${title}">撤掉</button></span>
  </div>`;
}

/**
 * 编组推进卡（M2 G8）：pending 编组任务的一张常显卡 —— 标题 / 相位 / 单位数 / 状态说明。
 *
 * why 独立于待办行：待办区默认折叠（K4），pending 的编组任务在看板上就只剩一个计数；
 *   这张卡是「这条编组在推进」的常显落点（AGENT-LOOPS §5 M2「在基地/看板全程可见」）。
 * why 事实全取自 mission 列表：标题 = 编组标题，相位 = 编组任务相位，单位数 = unitIds.length，
 *   状态说明与待办行共用 backlogStatusText（同一份事实两处投影，不另写一份）。
 * why 不带动作：确认 / 撤掉仍只在待办区（写面入口只有一处），推进卡只读。
 */
function renderMissionProgressCard(row: MissionBacklogRow, model: MissionBacklogModel): string {
  const title = escapeHtml(row.title);
  const phase = escapeHtml(missionPhaseLabel(row.phase));
  const units = escapeHtml(`${row.unitCount} 个单位`);
  const status = escapeHtml(backlogStatusText(row, model));
  return `<div class="mission-progress-card" data-role="mission-progress-card" data-mission-id="${escapeHtml(row.missionId)}" data-mission-phase="${row.phase}" data-unit-count="${row.unitCount}">
    <span class="mission-progress-title" data-role="mission-progress-title" title="${title}">${title}</span>
    <span class="mission-progress-phase" data-role="mission-progress-phase" data-mission-phase="${row.phase}">${phase}</span>
    <span class="mission-progress-units" data-role="mission-progress-units">${units}</span>
    <span class="mission-progress-status" data-role="mission-progress-status">${status}</span>
  </div>`;
}

export interface StratTaskBoardElement extends HTMLElement {
  /** 折叠态（窄屏下默认折叠：只留头栏一行）。 */
  readonly collapsed: boolean;
  /** 折叠 / 展开看板（用户意图；入口是头栏的折叠钮）。 */
  toggleCollapsed(): void;
  readonly model: TaskBoardModel;
  /** 当前筛选条件（@since mission_1797448002675_3）：纯前端投影，不回写数据源。 */
  readonly filter: TaskBoardFilterState;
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
    /**
     * 筛选后的投影（mission_1797448002675_3 M1「筛选与恢复」的筛选半）。
     *
     * why 另存一份而不是就地改 _model：_model 是数据源（信封 + 既有投影）的快照，
     *   筛选是纯前端投影 —— 「清空筛选」必须能一键回到全量，别的读口（泳道 / 战果墙）
     *   也不能被筛选态污染。
     */
    private _filtered: TaskBoardModel = this._model;
    /** 筛选条件（三个维度，各维度内多选 = 并集，维度间 = 交集）。 */
    private _filter: TaskBoardFilterState = EMPTY_TASK_BOARD_FILTER;
    private _unsubscribe: (() => void) | null = null;
    private _listenersBound = false;
    private _metadataSignature: string | null = null;
    /** 待办区重渲染签名（missionBacklogSignature）：没变就不重画。 */
    private _backlogSignature: string | null = null;
    /** 待办超过折叠阈值后用户点过「展开全部」；待办集合变了会复位（重新折叠）。 */
    private _backlogExpanded = false;
    private _expandedTasks = new Set<string>();
    private _openColumns = new Set<TaskBoardColumnId>(['running']);
    private _details = new Map<string, DetailState>();
    private _loading = false;
    private _error: string | null = null;
    private _refreshPromise: Promise<void> | null = null;
    private _refreshAgain = false;
    private _generation = 0;
    /** 折叠态（折叠时只留头栏一行 —— 窄屏保战场可见）。 */
    private _collapsed = false;
    /** 窄屏判定（mission_1796617749565_88）。 */
    private _narrow = false;
    /** 窄屏断点监听（跨断点时自动折叠）；退订在 disconnectedCallback —— 不漏订阅。 */
    private _narrowUnsub: (() => void) | null = null;
    /** 最近一次被「去返修」定位到的任务 id（高亮那张卡；null = 不高亮）。 */
    private _focusTaskId: string | null = null;

    /**
     * 泳道「去返修」⇒ 定位到那条任务（第三刀）。
     *
     * why 看板来定位：泳道是只读视图，任务的既有投影在看板这份快照上 ——
     *   看板自己定位 ⇒ 不新增第二份状态源（与「同一批信封」的纪律一致）。
     * why 找不到也要回话：三个视图分页有界，那条任务可能不在快照里 ⇒ 泳道要能如实说「没找到」。
     */
    private readonly _onReworkEvent = (event: Event): void => {
      const taskId = (event as CustomEvent<{ taskId?: string }>).detail?.taskId ?? '';
      if (!taskId) return;
      const card = this.cardElement(taskId);
      if (card) {
        this._focusTaskId = taskId;
        this._expandedTasks.add(taskId);
        void this.loadDetail(taskId);
        // 所在列若是收起的 ⇒ 先展开（定位到了却看不见等于没定位）。
        const column = card.closest('details.column');
        const columnId = column?.getAttribute('data-column');
        if (columnId) this._openColumns.add(columnId as TaskBoardColumnId);
        this.render();
        const refreshed = this.cardElement(taskId);
        if (refreshed) {
          refreshed.open = true;
          refreshed.scrollIntoView?.({ block: 'center' });
        }
      }
      document.dispatchEvent(new CustomEvent(SWIMLANE_REWORK_RESULT_EVENT, {
        detail: { taskId, found: Boolean(card) },
      }));
    };

    /** 按任务 id 找卡片元素（遍历属性比较，不用选择器转义 —— 任务 id 可能带特殊字符）。 */
    private cardElement(taskId: string): HTMLDetailsElement | null {
      const cards = Array.from(this.shadowRoot?.querySelectorAll<HTMLDetailsElement>('[data-task-card]') ?? []);
      for (const card of cards) {
        if (card.getAttribute('data-task-card') === taskId) return card;
      }
      return null;
    }

    get model(): TaskBoardModel { return this._model; }
    get results(): readonly TaskResultEnvelope[] { return this._results; }
    get lastState(): WorldState | null { return this._state; }
    get expandedTaskIds(): readonly string[] { return [...this._expandedTasks]; }
    /** 当前筛选条件（mission_1797448002675_3）；只读投影，不回写数据源。 */
    get filter(): TaskBoardFilterState { return this._filter; }

    /** 组合根在挂载前注入一次；不提供运行中替换读取口的隐式通道。 */
    initialize(deps: TaskBoardDeps): void {
      if (this._deps) throw new Error('task board dependencies already initialized');
      this._deps = deps;
      this.bindAdapter();
    }

    connectedCallback(): void {
      if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
      this.renderChrome();
      // 窄屏（mission_1796617749565_88）：看板默认折叠成一行 —— 窄屏下看板卡片与
      //   会话面板在流里叠起来会把战场中心盖住（相机中心单位连头顶名牌都读不到）。
      this.bindNarrowViewport();
      this.bindAdapter();
      this.render();
      void this.refresh();
      // 泳道的「去返修」⇒ 看板定位到那条任务（第三刀）。断开即摘（不留监听器）。
      document.addEventListener(SWIMLANE_REWORK_EVENT, this._onReworkEvent);
    }

    disconnectedCallback(): void {
      this._unsubscribe?.();
      this._unsubscribe = null;
      this._narrowUnsub?.();
      this._narrowUnsub = null;
      document.removeEventListener(SWIMLANE_REWORK_EVENT, this._onReworkEvent);
      this._generation += 1;
    }

    get collapsed(): boolean { return this._collapsed; }

    /** 折叠 / 展开看板（头栏折叠钮触发；折叠后只留头栏一行）。 */
    toggleCollapsed(): void {
      this._collapsed = !this._collapsed;
      this.toggleAttribute('collapsed', this._collapsed);
      this.render();
    }

    /**
     * 打开泳道编排视图（PRODUCT-task-cards §7「泳道图作为独立视图，从看板的『编排』标签进入」）。
     *
     * why 用 DOM 事件而不是 HudCommand：泳道是**视图**，不是状态转移 ——
     *   core 不该知道「用户想看编排图」。事件由组合根挂载的泳道元素接。
     * why 不传数据：泳道读的是**同一批任务信封**（同一台 service 的同一份投影），
     *   看板与泳道各读各的 ⇒ 不新增第二份状态源。
     */
    private openSwimlane(): void {
      document.dispatchEvent(new CustomEvent(SWIMLANE_TOGGLE_EVENT, { bubbles: true }));
    }

    /**
     * 打开战果墙（演示态视觉冲击点 7「战果墙」）。
     *
     * why 懒挂：战果墙挂在主屏之外的稳定宿主（#hud-side）⇒ 元素生命周期比看板长；
     *   懒挂保证「没人点过就没人挂」，重复点击只会有一个面板（ensureTrophyWall 幂等）。
     * why 读口同源：传的是看板自己那条批量视图读口（同一台 service 的同一批信封）——
     *   战果墙不另建状态源。
     */
    private openTrophy(): void {
      const host = document.getElementById('hud-side') ?? document.body;
      ensureTrophyWall({ port: this._deps?.port ?? null }, host);
      document.dispatchEvent(new CustomEvent(TROPHY_TOGGLE_EVENT, { bubbles: true }));
    }

    /**
     * 打开一句话建队向导（AGENT-LOOPS §2 · M2）。
     *
     * why 挂在看板头栏：看板是战场侧的「我的产出」总入口，建队是「造新的产出者」——
     *   两个都属「从看得见的局面出发做动作」，放一处最省一次找路。
     * why 懒挂 + 稳定宿主（与战果墙同纪律）：向导挂在 #hud-side ⇒ 主屏重绘不会把它抹掉；
     *   ensureTeamWizard 幂等 ⇒ 反复点只会有一个向导。
     * why 写面端口由组合根注入：向导要调后端 confirm 端点才能建队 ——
     *   看板自己**不发**写请求（它只把端口交给向导）。
     */
    private openTeamWizard(): void {
      const host = document.getElementById('hud-side') ?? document.body;
      const handle = ensureTeamWizard({
        port: this._deps?.teamWizard ?? null,
        subscribe: (handler) => this._deps?.subscribe(handler) ?? (() => undefined),
      }, host);
      handle.setOpen(true);
    }

    /**
     * 窄屏断点：窄屏 ⇒ 看板折叠成一行；宽屏不动（1440 既有布局逐项不变）。
     * why 变宽时不自动展开：用户的折叠意图不被窄屏判定推翻。
     */
    private bindNarrowViewport(): void {
      this._narrow = isNarrowViewport();
      if (this._narrow) this._collapsed = true;
      this.toggleAttribute('collapsed', this._collapsed);
      if (this._narrowUnsub) return;
      this._narrowUnsub = onNarrowViewportChange((narrow) => {
        this._narrow = narrow;
        if (!narrow) return;
        this._collapsed = true;
        this.toggleAttribute('collapsed', true);
        this.render();
      });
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

    private runAction(action: string, taskId: string, button?: HTMLElement): void {
      const card = this.card(taskId);
      if (!card) return;
      if (action === 'copy-id') {
        void this.copyTaskId(taskId, button);
        return;
      }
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
        // why 载荷取自卡片模型（WorldState.prompt → 信封 goalPrompt）：与详情里显示的
        //   「需求全文」是同一份 —— 派出去的必须是用户看得见的那句话。
        const prompt = card.reassignPrompt;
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

    /**
     * 筛选动作（mission_1797448002675_3 M1）：点 chip 切换该维度的选中项，再点一次取消。
     *
     * why 只改前端投影：筛选不写后端、不派 HudCommand —— 它是**看**同一批信封的方式，
     *   不是一次状态转移（与看板「无拖拽、状态只读」同一条纪律）。
     * why 维度内多选、维度间交集：同一维度里选两个项目是「这两个都行」，
     *   三个维度同时选就是三组条件的交集（PRODUCT-task-cards M1「按项目/Agent/状态筛选」）。
     */
    private toggleFilter(dimension: TaskBoardFilterDimension, value: string): void {
      if (dimension === 'status') {
        const column = value as TaskBoardColumnId;
        const current = this._filter.statuses;
        const next = current.includes(column)
          ? current.filter((item) => item !== column)
          : [...current, column];
        this._filter = { ...this._filter, statuses: next };
      } else if (dimension === 'project') {
        const current = this._filter.projects;
        this._filter = {
          ...this._filter,
          projects: current.includes(value) ? current.filter((item) => item !== value) : [...current, value],
        };
      } else {
        const current = this._filter.agents;
        this._filter = {
          ...this._filter,
          agents: current.includes(value) ? current.filter((item) => item !== value) : [...current, value],
        };
      }
      this.render();
    }

    /** 清空筛选 ⇒ 恢复全量（三个维度一起回到「不限制」）。 */
    private clearFilter(): void {
      this._filter = EMPTY_TASK_BOARD_FILTER;
      this.render();
    }

    /**
     * 待办区的动作（mission_1796649463041_3 K2）：在 runAction 之前分流 —— 编组任务的 id 不是角色任务，
     * 进 runAction 会被开头的 card(taskId) 丢掉。
     *
     * 只派既有 HudCommand，不发明新命令：「确认」= mission.confirm（accept）；「撤掉」= mission.remove
     * （只认从未开工的 draft / pending，不留墓碑），不是 mission.cancel（叫停，留一条 cancelled 终态历史）。
     */
    private runBacklogAction(action: string, button: HTMLElement): void {
      if (action === 'backlog-expand') {
        this._backlogExpanded = true;
        this.paintBacklog();
        return;
      }
      const missionId = button.getAttribute('data-mission-id') ?? '';
      if (!missionId) return;
      if (action === 'backlog-confirm') {
        this.dispatch({ type: 'mission.confirm', missionId, decision: 'accept' });
      } else if (action === 'backlog-cancel') {
        this.dispatch({ type: 'mission.remove', missionId });
      }
    }

    /**
     * 编组推进段（M2 G8）：pending 编组任务的常显推进卡。
     *
     * why 常显：待办（编组任务）区默认折叠（K4）—— 一句话建队建出的编组（mission.create 带单位
     *   ⇒ pending）在看板上就只剩一个计数，基地有单位、看板看不见推进（AGENT-LOOPS §5 M2 只到一半）。
     * why 没有 pending 编组时整段隐藏（hidden + 空内容 ⇒ 零占位）：既有任务卡的渲染逐字不变。
     * why 只读 mission 列表：推进卡的事实（标题 / 相位 / 单位数）全在 WorldState.missions 里，
     *   与待办区共用同一份视图模型 resolveMissionBacklog，不另算第二份状态、不新增取数口。
     */
    private paintMissionProgress(): void {
      const root = this.shadowRoot;
      if (!root) return;
      const section = root.querySelector<HTMLElement>('[data-role="mission-progress"]');
      if (!section) return;
      const model = resolveMissionBacklog(this._state);
      const rows = missionProgressRows(model);
      if (rows.length === 0) {
        section.innerHTML = '';
        section.hidden = true;
        return;
      }
      section.hidden = false;
      section.innerHTML = [
        `<div class="small muted mission-progress-caption" data-role="mission-progress-caption"><span>编组推进</span><span class="count" data-role="mission-progress-count">${rows.length}</span></div>`,
        `<div class="mission-progress-cards" data-role="mission-progress-cards">${rows.map((row) => renderMissionProgressCard(row, model)).join('')}</div>`,
      ].join('');
    }

    /** 待办区重渲染闸门：签名没变就不重画；待办集合变了就复位展开态（重新折叠）。 */
    private renderBacklog(): void {
      const signature = missionBacklogSignature(this._state);
      if (signature === this._backlogSignature) return;
      this._backlogSignature = signature;
      this._backlogExpanded = false;
      this.paintBacklog();
    }

    /** 真正画待办区：只读 K1 的视图模型 resolveMissionBacklog（K1 的东西只读复用，不另算状态）。 */
    private paintBacklog(): void {
      const root = this.shadowRoot;
      if (!root) return;
      const count = root.querySelector<HTMLElement>('[data-role="backlog-count"]');
      const note = root.querySelector<HTMLElement>('[data-role="backlog-note"]');
      const rows = root.querySelector<HTMLElement>('[data-role="backlog-rows"]');
      const foot = root.querySelector<HTMLElement>('[data-role="backlog-foot"]');
      if (!count || !note || !rows || !foot) return;
      const model = resolveMissionBacklog(this._state);
      count.textContent = String(model.total);
      if (model.total === 0) {
        rows.innerHTML = '<div class="backlog-empty" data-role="backlog-empty">没有待办的编组任务</div>';
        foot.innerHTML = '';
        note.textContent = '没有待办的编组任务';
        return;
      }
      const collapsed = model.collapsed && !this._backlogExpanded;
      const visible = collapsed ? model.rows.slice(0, MISSION_BACKLOG_COLLAPSE_AT) : model.rows;
      const expand = collapsed
        ? `<button type="button" class="action backlog-expand" data-action="backlog-expand" data-role="backlog-expand">展开全部（${model.total}）</button>`
        : '';
      // K3：滚动盒（backlog-rows，限高 240px）里只放行；「展开全部」写进盒下方的 backlog-foot，
      // 不然它排在第 10 行后面，要先在盒内滚到底才找得到。
      rows.innerHTML = visible.map((row) => renderBacklogRow(row, model)).join('');
      foot.innerHTML = expand;
      note.textContent = model.atWipLimit
        ? `在制已满 ${model.inProgress}/${model.limit}：就绪的单子排在上限之外，等在制的收尾`
        : '';
    }

    /** 复制 Task ID：成功就写「已复制」，失败如实写「复制失败：<原因>」，绝不谎称成功。 */
    private async copyTaskId(taskId: string, button?: HTMLElement): Promise<void> {
      const target = this.copyResultTarget(button);
      const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
      if (!clipboard || typeof clipboard.writeText !== 'function') {
        if (target) target.textContent = '复制失败：当前环境没有剪贴板接口';
        return;
      }
      try {
        await clipboard.writeText(taskId);
        if (target) target.textContent = '已复制';
      } catch (error) {
        if (target) target.textContent = `复制失败：${describe(error)}`;
      }
    }

    /** 复制结果写在触发按钮所在那张卡片的 [data-role="copy-result"] 里。 */
    private copyResultTarget(button?: HTMLElement): HTMLElement | null {
      const root = this.shadowRoot;
      if (!root) return null;
      const scope = button?.closest('[data-task-card]') ?? root;
      return scope.querySelector<HTMLElement>('[data-role="copy-result"]');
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
            /* R2（mission_1797217185263_4）：面板底下必须**不透明**，否则区段之间的 grid 缝
               会透出战场画布。why：主屏里 --srf-panel 是 overlay 版 —— main-screen-style.ts
               把 .hud-surface 的 --srf-panel 改写成 --srf-panel-overlay（rgba(24,28,37,0.88)），
               单层只有 88% 不透明。真机实测（reports/ui-ab/2026-12-14/board-gap/ab-capture-a.json）：
               缝里那像素 = (28,33,47) = 0.88·(24,28,37) + 0.12·画布(61,64,116)，残差 1 ⇒
               缝里确实混进了 12% 的战场画布颜色（MiniMax-M4 点名的就是它）。
               why 叠**两层**同色而不是一层：两层 = 1-(1-0.88)² = 98.56%，仍差 1.44% 透底；
               两层同色 + 一层不透明底（--srf-bg）⇒ 等效 100%，而颜色仍等于面板底色
               （0.9856·(24,28,37) + 0.0144·(15,17,22) ≈ (24,28,37)）。
               why 用 token 不写死色值：--srf-bg 在 8 套皮肤里都是不透明底色，切皮肤自动跟随。
               只动本组件自己的 <style>，不改共享 theme、不改信息架构、不改看板交互。 */
            background-color: var(--srf-bg);
            background-image:
              linear-gradient(var(--srf-panel), var(--srf-panel)),
              linear-gradient(var(--srf-panel), var(--srf-panel));
            color: var(--srf-text);
            border: var(--srf-outer-border-width, var(--srf-border-width)) solid var(--srf-border);
            border-radius: var(--srf-radius); box-shadow: var(--srf-double-shadow, var(--srf-shadow));
            font-family: var(--srf-font-ui); font-size: var(--srf-font-size-sm); line-height: var(--srf-line-height);
          }
          .head, .meta, .delivery, .actions, .column-summary { display: flex; align-items: center; gap: var(--srf-spacing-xs); }
          .head { justify-content: space-between; }
          .title { font-size: var(--srf-font-size-lg); font-weight: var(--srf-font-weight-semibold); }
          .muted { color: var(--srf-text-muted); }
          .small { font-size: var(--srf-font-size-xs); }
          button { font: inherit; }
          .refresh, .action, .toggle, .swimlane-entry, .trophy-entry, .team-wizard-entry {
            padding: var(--srf-spacing-xxs) var(--srf-spacing-xs); background: transparent; color: var(--srf-text);
            border: var(--srf-border-width) solid var(--srf-border-strong); border-radius: var(--srf-radius); cursor: pointer;
          }
          .swimlane-entry { color: var(--srf-accent); border-color: var(--srf-accent); }
          .trophy-entry { color: var(--srf-accent); border-color: var(--srf-accent); }
          .team-wizard-entry { color: var(--srf-accent); border-color: var(--srf-accent); }
          .refresh:focus-visible, .action:focus-visible, .toggle:focus-visible, .swimlane-entry:focus-visible, .trophy-entry:focus-visible, .team-wizard-entry:focus-visible, .chip:focus-visible, .filter-clear:focus-visible, summary:focus-visible, a:focus-visible {
            outline: var(--srf-border-width) solid var(--srf-accent); outline-offset: var(--srf-spacing-xxs);
          }
          .columns { display: grid; gap: var(--srf-spacing-sm); }
          .column { border: var(--srf-border-width) solid var(--srf-border); border-radius: var(--srf-radius); overflow: hidden; }
          /* 四列分组标题（K5）：浏览器自带的折叠标记会独占一行（summary 是 list-item，块级子元素另起一行 ⇒ 箭头一行 + 标题一行，每个 42px）；改成单行 + 自绘箭头，与待办区标题行同一种写法。 */
          .column > summary { list-style: none; display: flex; align-items: center; gap: var(--srf-spacing-xs); padding: var(--srf-spacing-xs) var(--srf-spacing-sm); cursor: pointer; background: var(--srf-panel-elevated); }
          .column-caret { flex: none; color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); }
          .column-caret::before { content: "▶"; }
          .column[open] .column-caret::before { content: "▼"; }
          .column-summary { flex: 1 1 auto; min-width: 0; justify-content: space-between; font-weight: var(--srf-font-weight-semibold); }
          .count { color: var(--srf-text-muted); font-variant-numeric: tabular-nums; }
          .cards { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--srf-spacing-xs); padding: var(--srf-spacing-xs); }
          .card { min-width: 0; max-width: 100%; border: var(--srf-border-width) solid var(--srf-border); border-radius: var(--srf-radius); background: var(--srf-panel-elevated); }
          /* 被泳道「去返修」定位到的那张卡（第三刀）：描一圈，让眼睛落在它身上。 */
          .card[data-focus="1"] { outline: 2px solid var(--srf-accent); outline-offset: 1px; }
          .card > summary { list-style: none; cursor: pointer; padding: var(--srf-spacing-sm); display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--srf-spacing-xs); }
          .card > summary::-webkit-details-marker, .column > summary::-webkit-details-marker, .history > summary::-webkit-details-marker { display: none; }
          .goal { font-weight: var(--srf-font-weight-semibold); overflow-wrap: anywhere; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
          /* 全字段卡片：状态胶囊独占第一行（不与标题抢宽度），标题因此占满整行。 */
          .card > summary > .status { justify-self: start; max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
          .card--row > summary.row { display: grid; grid-template-columns: auto minmax(0, 1fr); grid-template-areas: "status goal" "meta meta"; column-gap: var(--srf-spacing-xs); row-gap: var(--srf-spacing-xxs); align-items: center; padding: var(--srf-spacing-xs) var(--srf-spacing-sm); }
          /* 紧凑行的状态胶囊仍按 8em 截断：第二条选择器 .card--row > summary > .status 比上面那条
             .card > summary > .status 更具体，才不会被它的 max-width / white-space 盖掉。 */
          .card--row .status, .card--row > summary > .status { grid-area: status; justify-self: start; min-width: 0; max-width: 8em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
          .card--row .goal { grid-area: goal; }
          .card--row .row-meta { grid-area: meta; display: flex; align-items: center; gap: var(--srf-spacing-xs); min-width: 0; }
          .card--row .verification { flex: 1 1 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--srf-text-muted); font-family: var(--srf-font-ui); font-size: var(--srf-font-size-xs); }
          .card--row .time { flex: none; white-space: nowrap; margin-left: auto; }
          .time { color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); font-variant-numeric: tabular-nums; }
          .status { flex: none; color: var(--srf-text-muted); border: var(--srf-border-width) solid var(--srf-border); border-radius: var(--srf-radius-pill); padding: 0 var(--srf-spacing-xs); font-size: var(--srf-font-size-xs); }
          .status[data-column="running"] { color: var(--srf-accent); border-color: var(--srf-accent); }
          .status[data-column="completed"] { color: var(--srf-success); border-color: var(--srf-success); }
          .status[data-column="failed"] { color: var(--srf-danger); border-color: var(--srf-danger); }
          /* 异常卡的原因行（§4「必须给原因」）：正面一行人话（失败死因 / 被谁挡住），与详情「原因」段同一份文字。 */
          .reason { color: var(--srf-warn); font-size: var(--srf-font-size-xs); overflow-wrap: anywhere; }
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
          .files li > span { flex: none; white-space: nowrap; }
          .path { color: var(--srf-text-muted); font-family: var(--srf-font-mono); overflow-wrap: anywhere; }
          .error { color: var(--srf-danger); white-space: pre-wrap; }
          .warning { color: var(--srf-warn); }
          .actions { flex-wrap: wrap; }
          .action[data-action="cancel"], .action[data-action="reassign"] { color: var(--srf-warn); }
          .history { padding: 0 var(--srf-spacing-xs) var(--srf-spacing-xs); }
          .history > summary { cursor: pointer; color: var(--srf-text-muted); padding: var(--srf-spacing-xs); }
          .empty { color: var(--srf-text-muted); text-align: center; padding: var(--srf-spacing-lg); border: var(--srf-border-width) dashed var(--srf-border); border-radius: var(--srf-radius); }
          /* —— 筛选条（mission_1797448002675_3 M1）：只追加在既有规则之后 ——
             三个维度各一组 chips，组内换行；选中态用 accent 描边 + accent 字色区分（不靠底色 —— 深色底上区分度差）。
             why 用按钮而不是自定义元素：可聚焦、可 Tab、aria-pressed 说得出开合。 */
          .filter-bar { display: grid; gap: var(--srf-spacing-xxs); padding: var(--srf-spacing-xs); border: var(--srf-border-width) solid var(--srf-border); border-radius: var(--srf-radius); background: var(--srf-panel-elevated); }
          .filter-group { display: grid; grid-template-columns: auto minmax(0, 1fr); column-gap: var(--srf-spacing-xs); row-gap: var(--srf-spacing-xxs); align-items: start; min-width: 0; }
          .filter-label { flex: none; color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); padding-top: var(--srf-spacing-xxs); }
          .filter-chips { display: flex; flex-wrap: wrap; gap: var(--srf-spacing-xxs); min-width: 0; }
          .chip { font: inherit; display: inline-flex; align-items: center; gap: var(--srf-spacing-xxs); padding: 0 var(--srf-spacing-xs); background: transparent; color: var(--srf-text-muted); border: var(--srf-border-width) solid var(--srf-border); border-radius: var(--srf-radius-pill); cursor: pointer; font-size: var(--srf-font-size-xs); max-width: 100%; }
          .chip > .chip-count { color: var(--srf-text-disabled); font-variant-numeric: tabular-nums; }
          .chip--on { color: var(--srf-accent); border-color: var(--srf-accent); }
          .chip--on > .chip-count { color: var(--srf-accent); }
          .filter-none { padding: 0 var(--srf-spacing-xs); }
          .filter-foot { display: flex; align-items: center; justify-content: space-between; gap: var(--srf-spacing-xs); flex-wrap: wrap; min-width: 0; }
          .filter-note { min-width: 0; }
          .filter-clear { font: inherit; padding: 0 var(--srf-spacing-xs); background: transparent; color: var(--srf-text); border: var(--srf-border-width) solid var(--srf-border-strong); border-radius: var(--srf-radius); cursor: pointer; font-size: var(--srf-font-size-xs); flex: none; }
          .filter-clear:disabled { color: var(--srf-text-disabled); border-color: var(--srf-border); cursor: not-allowed; }
          /* —— 待办（编组任务）区（mission_1796649463041_3 K2）：只追加，不动上面的既有规则 —— */
          .backlog { border: var(--srf-border-width) solid var(--srf-border-strong); border-left: 2px solid var(--srf-accent); border-radius: var(--srf-radius); overflow: hidden; margin-bottom: var(--srf-spacing-sm); }
          /* K4：默认折叠；折叠箭头与标题同一行；说明行住进 summary（折叠时也看得见）。 */
          .backlog-summary { list-style: none; display: grid; grid-template-columns: auto minmax(0, 1fr); grid-template-areas: "caret title" "note note"; column-gap: var(--srf-spacing-xs); row-gap: var(--srf-spacing-xxs); align-items: center; padding: var(--srf-spacing-xs) var(--srf-spacing-sm); cursor: pointer; background: var(--srf-panel-elevated); }
          .backlog > summary::-webkit-details-marker { display: none; }
          .backlog-caret { grid-area: caret; color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); }
          .backlog-caret::before { content: "▶"; }
          .backlog[open] .backlog-caret::before { content: "▼"; }
          .backlog-summary .column-summary { grid-area: title; }
          /* 待办行限高内滚（K3）：盒最高 240px（约 4 条两行式行），超出在盒内滚 —— 不然 10 行 + 展开按钮把四列整段推出槽位（同 .detail pre, .files 的口径）。 */
          .backlog-rows { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--srf-spacing-xs); padding: var(--srf-spacing-xs); max-height: 240px; overflow: auto; }
          .backlog-note { grid-area: note; min-width: 0; }
          .backlog-note:empty { display: none; }
          .backlog-empty { color: var(--srf-text-muted); padding: var(--srf-spacing-xs) var(--srf-spacing-sm); }
          /* 待办行两行式：第 1 行 优先级 + 标题 + 时间，第 2 行 状态说明 + 动作 —— 320px 面板里单行放不下（同 .card--row 的取舍）。 */
          .backlog-row { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; grid-template-areas: "priority title time" "status status actions"; column-gap: var(--srf-spacing-xs); row-gap: var(--srf-spacing-xxs); align-items: center; padding: var(--srf-spacing-xs) var(--srf-spacing-sm); }
          .backlog-row .priority { grid-area: priority; flex: none; white-space: nowrap; color: var(--srf-text-muted); border: var(--srf-border-width) solid var(--srf-border); border-radius: var(--srf-radius-pill); padding: 0 var(--srf-spacing-xs); font-size: var(--srf-font-size-xs); font-variant-numeric: tabular-nums; }
          .backlog-row .priority[data-priority='P0'] { color: var(--srf-danger); border-color: var(--srf-danger); }
          .backlog-row .priority[data-priority='P1'] { color: var(--srf-warn); border-color: var(--srf-warn); }
          .backlog-row .backlog-title { grid-area: title; }
          /* K4：被阻断的行不只靠状态行说话（状态行会被折叠线裁掉）：左侧警示色条 + 标题警示色。 */
          .backlog-row[data-blocked='true'] { box-shadow: inset 2px 0 0 var(--srf-warn); }
          .backlog-row[data-blocked='true'] .backlog-title { color: var(--srf-warn); }
          .backlog-row .backlog-status { grid-area: status; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); }
          .backlog-row[data-blocked='true'] .backlog-status { color: var(--srf-warn); }
          .backlog-row .backlog-time { grid-area: time; justify-self: end; }
          .backlog-row .backlog-actions { grid-area: actions; display: flex; gap: var(--srf-spacing-xxs); justify-self: end; }
          .action[data-action="backlog-cancel"] { color: var(--srf-warn); }
          .action[data-action="backlog-confirm"]:disabled { color: var(--srf-text-disabled); border-color: var(--srf-border); cursor: not-allowed; }
          /* 「展开全部」的住处（K3）：滚动盒下方的 backlog-foot，不在盒里；为空时整体不占位。K4：foot 自成一条底栏（上边线 + 四周内边距），不贴着被裁的半行。 */
          .backlog-foot { padding: var(--srf-spacing-xs); border-top: var(--srf-border-width) solid var(--srf-border); }
          .backlog-foot:empty { display: none; }
          /* —— 编组推进段（M2 G8）：只追加，不动上面的既有规则 ——
             pending 编组任务的常显推进卡（标题 / 相位 / 单位数）。
             why 常显：待办区默认折叠（K4），pending 的编组任务在看板上就只剩一个计数 ⇒ 看不见推进。
             why 没有编组时零占位：[hidden] 时不占位，看板逐字不变。 */
          .mission-progress { display: grid; gap: var(--srf-spacing-xxs); margin-bottom: var(--srf-spacing-sm); }
          .mission-progress[hidden] { display: none; }
          .mission-progress-caption { display: flex; align-items: center; gap: var(--srf-spacing-xs); }
          .mission-progress-cards { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--srf-spacing-xxs); }
          .mission-progress-card { display: grid; grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: "title phase" "units status"; column-gap: var(--srf-spacing-xs); row-gap: var(--srf-spacing-xxs); align-items: center; padding: var(--srf-spacing-xs) var(--srf-spacing-sm); border: var(--srf-border-width) solid var(--srf-border); border-left: 2px solid var(--srf-accent); border-radius: var(--srf-radius); background: var(--srf-panel-elevated); }
          .mission-progress-card .mission-progress-title { grid-area: title; font-weight: var(--srf-font-weight-semibold); overflow-wrap: anywhere; }
          .mission-progress-card .mission-progress-phase { grid-area: phase; justify-self: end; flex: none; white-space: nowrap; color: var(--srf-accent); border: var(--srf-border-width) solid var(--srf-accent); border-radius: var(--srf-radius-pill); padding: 0 var(--srf-spacing-xs); font-size: var(--srf-font-size-xs); }
          .mission-progress-card .mission-progress-units { grid-area: units; color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); }
          .mission-progress-card .mission-progress-status { grid-area: status; justify-self: end; color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); }
          /* 四列的标题：与上面的待办区分开（这一块是角色任务）。 */
          .columns-caption { padding: 0 var(--srf-spacing-xxs); }
          /* —— 折叠态（mission_1796617749565_88；只追加在既有规则之后）——
             窄屏下看板折叠成一行（只留头栏），把战场中央带让出来；
             折叠钮在宽屏隐藏（display:none）⇒ 1440 既有布局逐项不变（不占位、不换行）。 */
          .toggle { display: none; }
          :host([collapsed]) .backlog,
          :host([collapsed]) .mission-progress,
          :host([collapsed]) .filter-bar,
          :host([collapsed]) .columns-caption,
          :host([collapsed]) .columns { display: none; }
          @container (max-width: 700px) {
            .toggle { display: inline-flex; align-items: center; }
          }
        </style>
        <section class="panel" part="panel" aria-label="任务看板">
          <header class="head">
            <span class="title">任务看板</span>
            <button type="button" class="swimlane-entry" data-action="swimlane" title="打开泳道编排视图">编排</button>
            <button type="button" class="trophy-entry" data-action="trophy" title="打开战果墙（像素勋章墙）">战果</button>
            <button type="button" class="team-wizard-entry" data-action="team-wizard" title="打开一句话建队向导">建队</button>
            <button type="button" class="toggle" data-action="toggle-panel" aria-expanded="true" title="展开看板">展开看板</button>
            <button type="button" class="refresh" data-action="refresh">刷新</button>
          </header>
          <div class="filter-bar" data-role="filter-bar" aria-label="筛选任务"></div>
          <div class="small muted" data-role="summary"></div>
          <div data-role="feedback"></div>
          <section class="mission-progress" data-role="mission-progress" aria-label="编组推进" hidden></section>
          <details class="backlog" data-role="backlog">
            <summary class="backlog-summary"><span class="backlog-caret" data-role="backlog-caret" aria-hidden="true"></span><span class="column-summary"><span>待办（编组任务）</span><span class="count" data-role="backlog-count">0</span></span><span class="backlog-note small muted" data-role="backlog-note"></span></summary>
            <div class="backlog-rows" data-role="backlog-rows"></div>
            <div class="backlog-foot" data-role="backlog-foot"></div>
          </details>
          <div class="small muted columns-caption" data-role="columns-caption">角色任务</div>
          <div class="columns" data-role="columns"></div>
        </section>`;
      // 重连会重建 chrome：待办区的节点全部换新，按当前快照与展开态原地重画一遍。
      // why 不交给 renderBacklog：签名没变，闸门会直接返回，把空白的新节点当成「没变」。
      if (this._backlogSignature !== null) this.paintBacklog();

      if (this._listenersBound) return;
      this._listenersBound = true;
      root.addEventListener('click', (event) => {
        const target = event.target as HTMLElement | null;
        const button = target?.closest?.('button[data-action]') as HTMLElement | null;
        if (button) {
          const action = button.getAttribute('data-action') ?? '';
          event.preventDefault();
          if (action.startsWith('backlog-')) {
            this.runBacklogAction(action, button);
            return;
          }
          if (action === 'filter-chip') {
            const dimension = button.getAttribute('data-dimension') ?? '';
            const value = button.getAttribute('data-value') ?? '';
            if (!value) return;
            if (dimension === 'project' || dimension === 'agent' || dimension === 'status') {
              this.toggleFilter(dimension, value);
            }
            return;
          }
          if (action === 'filter-clear') {
            this.clearFilter();
            return;
          }
          if (action === 'toggle-panel') { this.toggleCollapsed(); return; }
          if (action === 'swimlane') { this.openSwimlane(); return; }
          if (action === 'trophy') { this.openTrophy(); return; }
          if (action === 'team-wizard') { this.openTeamWizard(); return; }
          if (action === 'refresh') void this.refresh();
          else this.runAction(action, button.getAttribute('data-task') ?? '', button);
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
      // 筛选是纯投影：_model 原样保留，_filtered 只是它按当前筛选条件过滤后的另一份视图。
      this._filtered = resolveTaskBoardFilter(this._model, this._filter);
      const toggleBtn = root.querySelector<HTMLButtonElement>('button[data-action="toggle-panel"]');
      if (toggleBtn) {
        const label = this._collapsed ? '展开看板' : '收起看板';
        if (toggleBtn.textContent !== label) toggleBtn.textContent = label;
        toggleBtn.setAttribute('aria-expanded', String(!this._collapsed));
        toggleBtn.setAttribute('title', label);
      }
      const summary = root.querySelector('[data-role="summary"]');
      if (summary) {
        summary.textContent = taskBoardFilterActive(this._filter)
          ? `${this._filtered.total} / ${this._model.total} 条真实任务结果（筛选中）· 状态只读，点卡片查看证据`
          : `${this._model.total} 条真实任务结果 · 状态只读，点卡片查看证据`;
      }
      const feedback = root.querySelector('[data-role="feedback"]');
      if (feedback) {
        feedback.innerHTML = this._loading
          ? '<div class="muted" data-role="loading">正在读取任务结果信封…</div>'
          : this._error ? `<div class="error" data-role="error">${escapeHtml(this._error)}</div>` : '';
      }
      this.paintFilters();
      this.paintMissionProgress();
      this.renderBacklog();
      const columns = root.querySelector('[data-role="columns"]');
      if (!columns) return;
      columns.innerHTML = [
        this.renderFilterEmptyState(),
        ...(['queued', 'running', 'completed', 'failed'] as const).map((id) => this.renderColumn(id)),
      ].join('');
    }

    /**
     * 筛选条（三个维度：项目 / Agent / 状态）。
     *
     * why 画在头栏正下方：筛选是看板自己的入口，紧挨头栏才看得出「筛选的是这张看板」；
     *   范围说明写清楚「只筛下方角色任务四列」—— 待办的编组任务不在这把筛子范围内，
     *   含混会让人以为待办也被筛了（那是另一份数据、另一套动作）。
     */
    private paintFilters(): void {
      const bar = this.shadowRoot?.querySelector<HTMLElement>('[data-role="filter-bar"]');
      if (!bar) return;
      const options = taskBoardFilterOptions(this._model);
      const active = taskBoardFilterActive(this._filter);
      const chip = (
        dimension: TaskBoardFilterDimension,
        value: string,
        label: string,
        count: number,
        selected: boolean,
      ): string => `<button type="button" class="chip${selected ? ' chip--on' : ''}" data-action="filter-chip"
        data-role="filter-chip" data-dimension="${dimension}" data-value="${escapeHtml(value)}"
        aria-pressed="${selected ? 'true' : 'false'}" title="${escapeHtml(label)}">${escapeHtml(label)}<span class="chip-count">${count}</span></button>`;
      const group = (
        dimension: TaskBoardFilterDimension,
        label: string,
        inner: string,
      ): string => `<div class="filter-group" data-role="filter-group" data-dimension="${dimension}">
        <span class="filter-label">${label}</span><div class="filter-chips">${inner}</div></div>`;
      const projectChips = options.projects.length > 0
        ? options.projects.map((option) => chip(
          'project', option.value, option.value, option.count, this._filter.projects.includes(option.value),
        )).join('')
        : '<span class="filter-none small muted">暂无</span>';
      const agentChips = options.agents.length > 0
        ? options.agents.map((option) => chip(
          'agent', option.value, option.value, option.count, this._filter.agents.includes(option.value),
        )).join('')
        : '<span class="filter-none small muted">暂无</span>';
      const statusChips = (['queued', 'running', 'completed', 'failed'] as const)
        .map((id) => chip(
          'status', id, TASK_BOARD_COLUMN_TITLES[id], options.statusCounts[id], this._filter.statuses.includes(id),
        )).join('');
      bar.innerHTML = [
        group('project', '项目', projectChips),
        group('agent', 'Agent', agentChips),
        group('status', '状态', statusChips),
        `<div class="filter-foot">
          <span class="filter-note small muted" data-role="filter-note">只筛下方角色任务四列（不含待办的编组任务与编组推进）</span>
          <button type="button" class="filter-clear" data-action="filter-clear" data-role="filter-clear"${active ? '' : ' disabled'}>清空筛选</button>
        </div>`,
      ].join('');
    }

    /**
     * 空态文案（筛选后一条都不剩时）。
     *
     * why 写「被筛掉多少条」而不是只说「没有任务」：用户得知道是筛选把东西藏起来了，
     *   以及全量本来有多少条 —— 空态必须诚实，不能让人以为任务没了。
     */
    private renderFilterEmptyState(): string {
      if (!taskBoardFilterActive(this._filter)) return '';
      if (this._filtered.total > 0) return '';
      const conditions = [
        this._filter.projects.length > 0 ? `项目=${this._filter.projects.join('、')}` : '',
        this._filter.agents.length > 0 ? `Agent=${this._filter.agents.join('、')}` : '',
        this._filter.statuses.length > 0
          ? `状态=${this._filter.statuses.map((id) => TASK_BOARD_COLUMN_TITLES[id]).join('、')}`
          : '',
      ].filter(Boolean).join(' · ');
      return `<div class="empty" data-role="filter-empty">没有任务符合当前筛选（${escapeHtml(conditions)}）。全量 ${this._model.total} 条任务都不满足这一组条件；点「清空筛选」可恢复全量。</div>`;
    }

    private renderColumn(id: TaskBoardColumnId): string {
      const column = this._filtered.columns[id];
      // 「已完成」列默认紧凑行（一条一行）；其余三列是全字段卡片。
      const render = id === 'completed'
        ? (card: TaskBoardCardModel): string => this.renderRow(card)
        : (card: TaskBoardCardModel): string => this.renderCard(card);
      const cards = column.cards.map((card) => render(card)).join('');
      const history = column.history.length > 0
        ? `<details class="history" data-role="completed-history"><summary>历史（${column.history.length}）</summary><div class="cards">${column.history.map((card) => render(card)).join('')}</div></details>`
        : '';
      const empty = column.count === 0
        ? `<div class="empty small">${taskBoardFilterActive(this._filter) ? '这一列没有符合筛选的任务' : '这一列暂无任务'}</div>`
        : '';
      return `<details class="column" data-column="${id}" data-role="column" ${this._openColumns.has(id) ? 'open' : ''}>
        <summary><span class="column-caret" aria-hidden="true"></span><span class="column-summary"><span>${column.title}</span><span class="count" data-role="count">${column.count}</span></span></summary>
        <div class="cards">${cards}</div>${history}${empty}
      </details>`;
    }

    /** 卡片外壳：details + 展开态详情。全字段卡片与紧凑行共用。 */
    private cardShell(card: TaskBoardCardModel, className: string, summary: string): string {
      const id = card.result.taskId;
      const focus = id === this._focusTaskId ? ' data-focus="1"' : '';
      return `<details class="${className}" data-task-card="${escapeHtml(id)}" data-column="${taskBoardColumn(card.result)}" draggable="false"${focus} ${this._expandedTasks.has(id) ? 'open' : ''}>
        ${summary}
        ${this._expandedTasks.has(id) ? this.renderDetail(card) : ''}
      </details>`;
    }

    /**
     * 全字段卡片（待完成 / 进行中 / 异常阻断）：正面只有六个事实位，不铺需求全文也不铺 ID。
     *
     * 正面结构是「状态胶囊独占一行 + 标题独占一行」：状态与标题不再并排，
     * 长状态（如「已失败 · verification_failed」）不会把标题挤成十来个字。
     */
    private renderCard(card: TaskBoardCardModel): string {
      const { result } = card;
      const statusDetail = [card.statusLabel, result.failureCode].filter(Boolean).join(' · ');
      // 异常卡的原因行（PRODUCT-task-cards §4「异常阻断列必须给原因」）：
      // 正面给一行人话（失败死因 / 被谁挡住），详情给同一份文字的完整段 —— 同一份事实两处投影，不另写一份。
      const reasonLine = card.reason
        ? `<span class="reason" data-role="reason" title="${escapeHtml(card.reason.text)}">原因：${escapeHtml(card.reason.text)}</span>`
        : '';
      return this.cardShell(card, 'card', `<summary data-role="card-front">
          <span class="status" data-column="${taskBoardColumn(result)}" data-role="status">${escapeHtml(statusDetail)}</span>
          <span class="goal" data-role="goal" title="${escapeHtml(card.goal)}">${escapeHtml(card.title)}</span>
          ${reasonLine}
          ${renderFacts(card, 'front')}
        </summary>`);
    }

    /**
     * 紧凑行（「已完成」列）：一条一行，正面两行式 —— 第 1 行状态 + 短标题，第 2 行验证 + 时间。
     *
     * why 两行：320px 面板里「状态 + 标题 + 验证 + 时间」四件事单行本来就放不下，
     * 硬塞一行只能靠 nowrap 把整张卡撑出面板（父会话在真实浏览器里量到 983px 溢出）。
     */
    private renderRow(card: TaskBoardCardModel): string {
      const { result } = card;
      const status = card.statusLabel;
      return this.cardShell(card, 'card card--row', `<summary class="row" data-role="card-front">
          <span class="status" data-column="${taskBoardColumn(result)}" data-role="status" title="${escapeHtml(status)}">${escapeHtml(status)}</span>
          <span class="goal" data-role="goal" title="${escapeHtml(card.goal)}">${escapeHtml(card.title)}</span>
          <span class="row-meta">
            <span class="verification" data-role="verification" title="${escapeHtml(card.verificationLabel)}">${escapeHtml(card.verificationLabel)}</span>
            <span class="time" data-role="time">${escapeHtml(card.timeLabel)}</span>
          </span>
        </summary>`);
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
      // 异常列（failed / cancelled / blocked）的卡必须给原因与恢复入口（§4）；
      // 恢复动作只有既有的四个：取消（queued）/ 重派 / 查看现场 / 去审批。
      const abnormal = taskBoardColumn(result) === 'failed';
      const promptAvailable = card.reassignPrompt !== null;
      const unitAvailable = this._state?.units.some((unit) => unit.characterId === result.characterId) ?? false;
      const actions = [
        result.evaluation?.status === 'running' ? `<button type="button" class="action" data-action="halt-loop" data-task="${escapeHtml(result.taskId)}">Halt 自循环</button>` : '',
        card.canCancel ? `<button type="button" class="action" data-action="cancel" data-task="${escapeHtml(result.taskId)}">取消</button>` : '',
        card.canReassign && promptAvailable ? `<button type="button" class="action" data-action="reassign" data-task="${escapeHtml(result.taskId)}">重派</button>` : '',
        card.canApprove && unitAvailable ? `<button type="button" class="action" data-action="approval" data-task="${escapeHtml(result.taskId)}">去审批</button>` : '',
        card.canEnterWorkspace ? `<button type="button" class="action" data-action="workspace" data-task="${escapeHtml(result.taskId)}">查看现场</button>` : '',
      ].filter(Boolean).join('');
      // 没有可用恢复动作时如实说（不谎报有入口）：异常卡缺现场（没有副本）或缺原始指令。
      const recoveryMissing: string[] = [];
      if (abnormal && !card.canEnterWorkspace) recoveryMissing.push('副本现场');
      if (abnormal && card.canReassign && !promptAvailable) recoveryMissing.push('原始指令');
      const noRecovery = abnormal && actions === ''
        ? `<span class="muted small" data-role="no-recovery">这条异常卡没有可用的恢复动作（缺：${escapeHtml(recoveryMissing.join('、') || '可用入口')}）</span>`
        : '';
      const noReassign = card.canReassign && !promptAvailable && !noRecovery
        ? '<span class="muted small" data-role="no-reassign">原始指令不在当前快照或信封里，未提供不安全的重派按钮</span>' : '';
      // 原因段：与正面那行「原因：…」是同一份文字（正面一行、详情一段）。
      // 出现的条件与正面一致：有原因就给；异常卡没有原因也给「没记录」—— 不让原因凭空消失。
      const reasonSection = (abnormal || card.reason)
        ? `<section data-role="detail-reason"><h3>原因</h3>${
          card.reason
            ? `<div class="warning" data-role="reason-text">${escapeHtml(card.reason.text)}</div>`
            : '<div class="muted small" data-role="reason-missing">信封里没有记录原因</div>'
        }</section>`
        : '';
      // 需求全文：WorldState 的 prompt → 信封的 goalPrompt（@since task_267）—— 与重派载荷同一份。
      const prompt = card.reassignPrompt ?? '';
      const promptSection = prompt.trim().length > 0
        ? `<details data-role="prompt-full"><summary>需求全文</summary><pre data-role="prompt-text">${escapeHtml(prompt)}</pre></details>`
        : '<div class="muted small" data-role="prompt-missing">需求原文不在当前快照或信封里，未记录</div>';
      const identity = `<section data-role="detail-identity"><h3>标识</h3>
        <div class="meta fact"><span class="fact-label">Task ID</span><code data-role="task-id">${escapeHtml(result.taskId)}</code><button type="button" class="action" data-action="copy-id" data-task="${escapeHtml(result.taskId)}">复制</button><span class="small muted" data-role="copy-result"></span></div>
        <div class="meta fact"><span class="fact-label">角色 ID</span><code data-role="character-id">${escapeHtml(result.characterId)}</code></div>
        <div class="meta fact"><span class="fact-label">副本 ID</span><code data-role="instance-id">${escapeHtml(result.instanceId ?? '未记录')}</code></div>
      </section>`;
      return `<div class="detail" data-role="detail">
        <section data-role="detail-facts"><h3>事实</h3>${renderFacts(card, 'detail')}</section>
        ${reasonSection}
        ${identity}
        ${promptSection}
        ${detail.resultError ? `<div class="error">单条信封刷新失败：${escapeHtml(detail.resultError)}</div>` : ''}
        ${blocked}
        ${renderEvaluation(result)}
        <section><h3>Diff</h3>${files}<div class="small">${fileLink(result.artifacts.diffPath, '打开原始 diff', 'diff-link')}</div></section>
        <section><h3>测试原始输出</h3><div class="small muted"><code>${escapeHtml(command)}</code></div>${output}<div class="small">${fileLink(result.verification.logPath, '原始日志', 'log-link')}</div></section>
        <section><h3>现场目录</h3><code class="path" data-role="workspace-path">${escapeHtml(result.workspace?.path ?? result.artifacts.rescueDir ?? '未记录')}</code><div class="small">${fileLink(result.artifacts.rescueDir, '成果物现场', 'rescue-link')}</div></section>
        ${errors.length === 0 && !detail.loaded ? '<div class="muted">点刷新后重试</div>' : ''}
        <div class="actions">${actions}${noReassign}${noRecovery}</div>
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
