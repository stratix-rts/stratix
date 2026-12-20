/**
 * M0 演示模式右侧控制条 + 战报卡预览/PNG 导出。
 * 组件只依赖只读端口与注入的 replay.beat 出口；Esc 退出，卸载时清理唯一播放计时器。
 *
 * @since task_210_04（M1④）：播放态显式化 —— 空态 / 读取中 / 待播 / 播放中 / 已暂停 /
 *   已结束 / 读取失败各有明确文案与 disabled 态；长文本不撑破控制条；
 *   Esc 在输入框持焦时归输入框（既有优先级不回退）。
 */

import { DEFAULT_INSTANCE_ID } from '../../../core/types';
import type { ReplayBeat, WorldState } from '../../../core/types';
import { DEMO_READONLY_EVENT } from '../../theme/demo-readonly';
import { zVar } from '../../theme/layer-tokens';
import { isEditableTarget } from '../shortcuts/shortcut-catalog';

import {
  battleReportChangesText,
  battleReportCharacterNameKnown,
  battleReportFilename,
  battleReportPngBlob,
  battleReportVerificationText,
  buildBattleReportModel,
  formatBattleReportDuration,
  type BattleReportModel,
} from './battle-report';
import {
  getDemoCandidateLister,
  getDemoStateSource,
  subscribeDemoCandidateLister,
  subscribeDemoState,
  type DemoStateSource,
} from './demo-registry';
import {
  createDemoReplayController,
  DEMO_REPLAY_SPEEDS,
  type DemoReplayController,
  type DemoReplaySpeed,
  type DemoReplayState,
  type DemoReplayStatus,
} from './demo-replay-controller';
import {
  buildDemoTeam,
  collectDemoScenarioCandidates,
  DEMO_FLOW_PLACEHOLDER,
  describeDemoFlow,
  describeDemoTeam,
  pickDemoScenarioCandidate,
  type DemoScenarioCandidate,
} from './demo-scenario';
import { createDemoSession, type DemoSession } from './demo-session';
import {
  DEMO_REPLAY_STAGE_LABELS,
  type DemoTaskReadPort,
  type DemoTaskReplayData,
} from './demo-task-replay';

export const DEMO_PLAYBACK_TAG = 'strat-demo-playback';

export interface DemoPlaybackModePort {
  readonly enabled: boolean;
  subscribe(listener: (enabled: boolean) => void): () => void;
  set(enabled: boolean): void;
}

export interface DemoPlaybackDeps {
  readonly demo: DemoPlaybackModePort;
  readonly port: DemoTaskReadPort;
  readonly emitBeat: (beat: ReplayBeat) => void;
  readonly enterInstance: (data: DemoTaskReplayData) => Promise<void>;
  readonly characterName: (characterId: string) => string | null;
  /**
   * 真实世界状态源（@since task_1797429806506_3：演示队伍与候选任务的读口）。
   * 缺省 = 走 HUD 内登记处（demo-registry，顶栏控件登记真实状态源）。
   */
  readonly stateSource?: DemoStateSource | null;
}

export interface StratDemoPlaybackElement extends HTMLElement {
  deps: DemoPlaybackDeps | null;
  readonly controller: DemoReplayController | null;
  readonly report: BattleReportModel | null;
  /** 演示会话快照（@since task_1797429806506_3：装配与退场恢复的可见事实）。 */
  readonly session: DemoSession | null;
  load(taskId: string): Promise<boolean>;
  exportPng(): Promise<void>;
}

const STYLE = `
  :host {
    all: initial;
    position: absolute;
    top: calc(var(--srf-topbar-h, 56px) + var(--srf-mode-strip-h, 0px) + 12px);
    right: 16px;
    z-index: ${zVar('overlay')};
    display: block;
    width: min(390px, calc(100vw - 32px));
    max-height: calc(100vh - 92px);
    overflow: auto;
    pointer-events: auto;
    color: var(--srf-text);
    font-family: var(--srf-font-ui);
    font-size: var(--srf-font-size-sm);
  }
  :host([hidden]) { display: none; }
  *, *::before, *::after { box-sizing: border-box; }
  button, input, select { font: inherit; }
  .panel {
    border: var(--srf-border-width) solid var(--srf-border-strong);
    border-radius: var(--srf-radius);
    /*
     * why 双层底色（@since task_1797438685619_1）：演示面板是**给人读**的，
     *   战场上的会话文字从 88% 透明的底色透上来，跟面板自己的字打架（实测截图里
     *   「mission_…」「你遇到第二分…」直接压在面板文字后面）。
     *   底下垫一层不透明的面板色 ⇒ 等效不透明；色值仍取自皮肤 token，换皮不用改这里。
     */
    background:
      linear-gradient(var(--srf-panel-overlay, var(--srf-panel)), var(--srf-panel-overlay, var(--srf-panel))),
      var(--srf-panel);
    box-shadow: var(--srf-shadow);
    padding: var(--srf-spacing-md);
  }
  .head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .title { margin: 0; color: var(--srf-accent); font-size: var(--srf-font-size-lg); }
  .readonly { color: var(--srf-success); font-size: var(--srf-font-size-xs); }
  /* —— 文字三级（@since task_1797438685619_1 · P2 可读性打磨）——
     why 不用 --srf-text-disabled：那是「禁用态」的色，在深色面板上只有 2.8:1
     （像素皮 3.5:1）⇒ 说明文字读不动；而面板里的说明文字**不是**禁用态。
     why 提示句给 --srf-text：它是观众唯一要照做的指令，灰字会被当成脚注。 */
  .hint { margin: 6px 0 12px; color: var(--srf-text); font-size: var(--srf-font-size-xs); line-height: 1.6; }
  /* —— 分区（@since task_1797438685619_1）——
     why 分隔线用 --srf-border-strong：--srf-border 在面板底色上对比只有 1.3:1，
     肉眼等于没有线；分区靠「标题 + 分隔线」读出来，不靠挤在一起。 */
  .sec { margin-top: 14px; padding-top: 12px; border-top: var(--srf-border-width) solid var(--srf-border-strong); }
  .sec:first-of-type { margin-top: 0; padding-top: 0; border-top: none; }
  .sec-title {
    margin: 0 0 8px;
    color: var(--srf-text-muted);
    font-size: var(--srf-font-size-xs);
    font-weight: var(--srf-font-weight-semibold);
    letter-spacing: .06em;
  }
  .load-row { display: flex; gap: 6px; min-width: 0; }
  .task-input { min-width: 0; flex: 1; border: var(--srf-border-width) solid var(--srf-border-strong); border-radius: var(--srf-radius); padding: 7px 8px; color: var(--srf-text); background: var(--srf-bg); }
  .task-input:focus { border-color: var(--srf-accent); outline: none; }
  /* 演示场景区（@since task_1797429806506_3）：候选 / 队伍 / 任务流三行，都是真实数据。
     @since task_1797438685619_1：队伍与任务流收进可展开的「演示场景」分区
     （默认收起 = 面板不再一屏糊满；事实一条不少，只是折起来）。 */
  .scenario { display: grid; gap: 6px; }
  .scenario-row { display: grid; grid-template-columns: 60px minmax(0, 1fr); gap: 8px; align-items: baseline; color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); line-height: 1.5; }
  .scenario-label { color: var(--srf-text-muted); }
  .scenario-value { min-width: 0; overflow-wrap: anywhere; color: var(--srf-text); }
  .scenario-value[data-empty="true"] { color: var(--srf-text-muted); }
  .candidate-row { margin-top: 10px; }
  .details > summary { cursor: pointer; color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); font-weight: var(--srf-font-weight-semibold); list-style: revert; }
  .details > summary:hover { color: var(--srf-accent); }
  .details > summary:focus-visible { color: var(--srf-accent); outline: none; }
  .details[open] > summary { margin-bottom: 8px; }
  .btn { min-height: 30px; border: var(--srf-border-width) solid var(--srf-border-strong); border-radius: var(--srf-radius); padding: 4px 9px; color: var(--srf-text); background: var(--srf-panel-elevated); cursor: pointer; }
  .btn:hover:not(:disabled), .btn:focus-visible { color: var(--srf-accent); border-color: var(--srf-accent); }
  .btn.primary { color: var(--srf-bg); background: var(--srf-accent); border-color: var(--srf-accent); }
  .btn:disabled, select:disabled { opacity: .45; cursor: not-allowed; }
  /* 长文案不许撑破控制条（@since task_210_04）：按钮与阶段名一律截断成省略号。 */
  .controls { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
  .controls[hidden] { display: none; }
  .controls .btn { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .controls label { display: flex; align-items: center; gap: 4px; min-width: 0; }
  select { min-height: 30px; color: var(--srf-text); background: var(--srf-panel-elevated); border: var(--srf-border-width) solid var(--srf-border-strong); border-radius: var(--srf-radius); }
  .stage { margin-top: 9px; display: flex; justify-content: space-between; gap: 8px; min-width: 0; color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); }
  .stage-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--srf-accent); }
  .stage > span:last-child { flex: 0 0 auto; }
  .status { min-height: 1.4em; margin: 10px 0 0; color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); line-height: 1.5; overflow-wrap: anywhere; }
  /* 告警色只做「标记」，正文仍是 --srf-text（@since task_1797438685619_1）。
     why：像素皮的 --srf-danger 在面板底色上只有 3.75:1（不达 AA 正文 4.5），
     拿它写整句错误消息 = 一句读不动的报错；改成「彩色符号 + 正文色」，
     信号还在，字看得清。 */
  .status[data-tone="error"] { color: var(--srf-text); }
  .status[data-tone="error"]::before { content: "⚠ "; color: var(--srf-danger); }
  .status[data-tone="warning"] { color: var(--srf-text); }
  .status[data-tone="warning"]::before { content: "▲ "; color: var(--srf-warn); }
  .report { margin-top: 14px; padding: 12px; border: 2px solid var(--srf-success); background: var(--srf-bg); box-shadow: 4px 4px 0 var(--srf-border-strong); }
  .report[data-status="failed"] { border-color: var(--srf-danger); }
  .report[data-status="cancelled"] { border-color: var(--srf-text-muted); }
  .report[hidden] { display: none; }
  .report-head { display: flex; justify-content: space-between; gap: 8px; color: var(--srf-success); font-weight: var(--srf-font-weight-bold); }
  .report[data-status="failed"] .report-head { color: var(--srf-danger); }
  .report-title { margin: 10px 0; color: var(--srf-text); font-size: var(--srf-font-size-md); font-weight: var(--srf-font-weight-semibold); overflow-wrap: anywhere; }
  .report-grid { display: grid; grid-template-columns: 52px 1fr; gap: 8px; font-size: var(--srf-font-size-xs); line-height: 1.5; }
  .report-grid dt { color: var(--srf-text-muted); }
  .report-grid dd { margin: 0; overflow-wrap: anywhere; }
  /* 角色行：显示名亮、id 弱（@since task_1797438685619_1）。 */
  .report-character-name { color: var(--srf-text); font-weight: var(--srf-font-weight-semibold); }
  .report-character-id { color: var(--srf-text-muted); font-family: var(--srf-font-mono); font-size: var(--srf-font-size-xs); }
  .report-character-note { color: var(--srf-text-muted); }
  /* 验证明细收进可展开区（@since task_1797438685619_1）：验证命令里全是文件路径，
     平铺会把战报卡撑成一面墙；摘要在外、原文在内。 */
  .report-details { margin-top: 6px; }
  .report-details > summary { cursor: pointer; color: var(--srf-text-muted); }
  .report-details > summary:hover { color: var(--srf-accent); }
  .report-verify-command {
    margin: 6px 0 0;
    padding: 6px 8px;
    max-height: 160px;
    overflow: auto;
    border-left: var(--srf-border-width) solid var(--srf-border-strong);
    background: var(--srf-panel);
    color: var(--srf-text-muted);
    font-family: var(--srf-font-mono);
    font-size: var(--srf-font-size-xs);
    line-height: 1.5;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .report-actions { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 12px; }
  .report-id { color: var(--srf-text-muted); font-family: var(--srf-font-mono); font-size: var(--srf-font-size-xs); overflow-wrap: anywhere; }
  @media (prefers-reduced-motion: reduce) { .panel, .report { scroll-behavior: auto; } }
`;

/**
 * 按钮（@since task_1797438685619_1：title 提示）。
 * why 带上 title：图标箭头「◀ 上一条 / 下一条 ▶」单看说不清是「上一条任务」还是「上一拍」——
 *   悬停提示把语义写明白，不改任何行为。
 */
function button(role: string, label: string, className = 'btn', title?: string): string {
  const titleAttr = title ? ` title="${title}"` : '';
  return `<button type="button" class="${className}" data-role="${role}"${titleAttr}>${label}</button>`;
}

/**
 * 播放按钮文案（@since task_210_04）：按钮说的必须是它真会做的事。
 *   播放中 —— 正在播（按钮禁用）；
 *   已暂停 —— 继续（从下一拍继续，不是从头）；
 *   已结束 —— 重新播放（从头再来）；
 *   其余   —— 播放。
 */
function playLabel(status: DemoReplayStatus): string {
  if (status === 'playing') return '播放中';
  if (status === 'paused') return '继续播放';
  if (status === 'finished') return '重新播放';
  return '播放';
}

/**
 * 状态行文案（@since task_210_04）：七种状态各有明确说法（含空态与读取失败）。
 * why 不靠 playing 布尔猜：猜错就是「面板说已暂停、画面在动」。
 */
function describeStatus(state: DemoReplayState): { text: string; tone: 'info' | 'error' | 'warning' } {
  const step = state.steps[state.index];
  const at = state.index >= 0 ? `第 ${state.index + 1}/${state.steps.length} 拍` : '';
  const note = step && !step.fromSession ? ' · 此拍按结果信封呈现（会话没有对应过程记录）' : '';
  if (state.status === 'error') return { text: state.error || '读取失败', tone: 'error' };
  if (state.warning) return { text: state.warning, tone: 'warning' };
  if (state.status === 'loading') return { text: '正在读取真实结果信封与会话事件…', tone: 'info' };
  if (state.status === 'playing') return { text: `播放中 · ${at}${note}`, tone: note ? 'warning' : 'info' };
  if (state.status === 'paused') return { text: `已暂停 · ${at}${note} · 按「继续播放」从下一拍继续`, tone: note ? 'warning' : 'info' };
  if (state.status === 'finished') return { text: `已结束 · ${at}${note}`, tone: note ? 'warning' : 'info' };
  if (state.status === 'ready') {
    return {
      text: `已载入 ${state.data?.result.taskId ?? ''} · 状态 ${state.data?.result.status ?? ''}`,
      tone: 'info',
    };
  }
  return { text: '空态：还没有读到任务。输入真实 task id 后点「读取并回放」。', tone: 'info' };
}

export function defineDemoPlayback(): typeof HTMLElement {
  const existing = customElements.get(DEMO_PLAYBACK_TAG);
  if (existing) return existing as unknown as typeof HTMLElement;

  class DemoPlayback extends HTMLElement implements StratDemoPlaybackElement {
    private _deps: DemoPlaybackDeps | null = null;
    private _controller: DemoReplayController | null = null;
    private _report: BattleReportModel | null = null;
    private _unsubscribes: Array<() => void> = [];
    private _state: DemoReplayState | null = null;
    private _exportBusy = false;
    /** 面板内是否有可编辑元素持焦（@since task_210_04：Esc 在输入框里归输入框）。 */
    private _editableFocused = false;
    /** 真实世界状态快照（@since task_1797429806506_3：候选任务与演示队伍的读口）。 */
    private _world: WorldState | null = null;
    /** 演示会话（@since task_1797429806506_3：装配 + 退场零残留）。 */
    private _session: DemoSession | null = null;
    /** 上一次看到的演示开关值 —— 用来分辨「用户这一跳打开的」与「localStorage 记住的」。 */
    private _seenEnabled = false;
    /** 预取到的真实信封（演示队伍 / 任务流程的来源；null = 还没预取到）。 */
    private _prefetched: DemoTaskReplayData | null = null;
    private _prefetchedTaskId: string | null = null;
    private _prefetching = false;
    /** 预取版本号（丢弃过期结果：候选变了就重来）。 */
    private _prefetchVersion = 0;
    /** 历史终态任务候选（@since task_1797429806506_3：来自任务看板的批量视图读口）。 */
    private _historyCandidates: readonly DemoScenarioCandidate[] = [];
    /** 候选列举版本号（丢弃过期结果）。 */
    private _candidateVersion = 0;

    get deps(): DemoPlaybackDeps | null { return this._deps; }
    set deps(value: DemoPlaybackDeps | null) {
      this._deps = value;
      if (this.isConnected) this.bind();
    }
    get controller(): DemoReplayController | null { return this._controller; }
    get report(): BattleReportModel | null { return this._report; }
    /** 演示会话快照（@since task_1797429806506_3：退场恢复的可见事实）。 */
    get session(): DemoSession | null { return this._session; }

    connectedCallback(): void {
      if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
      const root = this.shadowRoot;
      if (!root) return;
      if (!root.querySelector('.panel')) {
        root.innerHTML = `
          <style>${STYLE}</style>
          <section class="panel" data-role="demo-panel" aria-label="真实任务演示回放">
            <div class="head"><h2 class="title">演示 · 真实任务回放</h2><span class="readonly">只读</span></div>
            <p class="hint">输入已完成的真实 task id。只读取结果信封与 task_run 会话；不会重新派单。Esc 退出。</p>

            <section class="sec" data-role="sec-source">
              <h3 class="sec-title">回放源</h3>
              <div class="load-row">
                <input class="task-input" data-role="task-id" aria-label="真实 task id" placeholder="task_..." maxlength="64" spellcheck="false">
                ${button('load', '读取并回放', 'btn primary', '读取这条真实 task 的结果信封并回放')}
                ${button('one-click', '⚡ 一键演示', 'btn', '一键演示：播放本实例最近一条真实终态任务')}
              </div>
              <div class="scenario-row candidate-row">
                <span class="scenario-label">候选任务</span>
                <span class="scenario-value" data-role="candidate"></span>
              </div>
            </section>

            <details class="sec details" data-role="scenario-details">
              <summary class="sec-title">演示场景 · 队伍与流程</summary>
              <div class="scenario" data-role="scenario">
                <div class="scenario-row"><span class="scenario-label">演示队伍</span><span class="scenario-value" data-role="team"></span></div>
                <div class="scenario-row"><span class="scenario-label">任务流程</span><span class="scenario-value" data-role="flow"></span></div>
              </div>
            </details>

            <section class="sec" data-role="sec-controls">
              <h3 class="sec-title">回放控制</h3>
              <div class="controls" data-role="controls" hidden>
                ${button('previous', '◀ 上一条', 'btn', '上一条：回到上一拍（自动暂停）')}
                ${button('play', '播放', 'btn primary', '播放 / 继续播放')}
                ${button('pause', '暂停', 'btn', '暂停回放（停在当前拍）')}
                ${button('next', '下一条 ▶', 'btn', '下一条：前进到下一拍（自动暂停）')}
                <label>速度 <select data-role="speed" aria-label="回放速度" title="回放速度">${DEMO_REPLAY_SPEEDS.map((speed) => `<option value="${speed}">${speed}×</option>`).join('')}</select></label>
              </div>
              <div class="stage" data-role="stage" hidden><span class="stage-name" data-role="stage-name"></span><span data-role="step-count"></span></div>
            </section>

            <p class="status" data-role="status" aria-live="polite"></p>

            <section class="report" data-role="battle-report" hidden aria-label="任务战报卡">
              <div class="report-head"><span>STRATIX // 战报卡</span><span data-role="report-status"></span></div>
              <div class="report-title" data-role="report-title"></div>
              <dl class="report-grid">
                <dt>角色</dt><dd data-role="report-character"></dd>
                <dt>改动</dt><dd data-role="report-changes"></dd>
                <dt>验证</dt>
                <dd>
                  <span data-role="report-verification"></span>
                  <details class="report-details" data-role="report-verification-details">
                    <summary>验证明细（命令与路径）</summary>
                    <pre class="report-verify-command" data-role="report-verification-command"></pre>
                  </details>
                </dd>
                <dt>分支</dt><dd data-role="report-branch"></dd>
                <dt>耗时</dt><dd data-role="report-duration"></dd>
              </dl>
              <div class="report-actions"><span class="report-id" data-role="report-id"></span>${button('export', '导出 PNG', 'btn primary', '把这张战报卡导出成 PNG')}</div>
            </section>
          </section>`;
        root.querySelector('[data-role="load"]')?.addEventListener('click', this.onLoad);
        root.querySelector('[data-role="one-click"]')?.addEventListener('click', this.onOneClick);
        root.querySelector('[data-role="task-id"]')?.addEventListener('keydown', this.onInputKeydown);
        root.querySelector('[data-role="play"]')?.addEventListener('click', () => this._controller?.play());
        root.querySelector('[data-role="pause"]')?.addEventListener('click', () => this._controller?.pause());
        root.querySelector('[data-role="previous"]')?.addEventListener('click', () => this._controller?.previous());
        root.querySelector('[data-role="next"]')?.addEventListener('click', () => this._controller?.next());
        root.querySelector('[data-role="speed"]')?.addEventListener('change', this.onSpeed);
        root.querySelector('[data-role="export"]')?.addEventListener('click', () => { void this.exportPng(); });
      }
      // 面板内的焦点归属（@since task_210_04）：输入框持焦时 Esc 归输入框。
      root.addEventListener('focusin', this.onFocusIn);
      root.addEventListener('focusout', this.onFocusOut);
      document.addEventListener('keydown', this.onEscape, true);
      document.addEventListener(DEMO_READONLY_EVENT, this.onReadonlyBlocked as EventListener);
      this.bind();
    }

    disconnectedCallback(): void {
      this.unbind();
      this.shadowRoot?.removeEventListener('focusin', this.onFocusIn);
      this.shadowRoot?.removeEventListener('focusout', this.onFocusOut);
      document.removeEventListener('keydown', this.onEscape, true);
      document.removeEventListener(DEMO_READONLY_EVENT, this.onReadonlyBlocked as EventListener);
      // 面板拆了 ⇒ 演示会话也得收干净（退场：必要时把用户送回进入演示前的实例）。
      this._session?.end();
      this._session = null;
      this._controller?.dispose();
      this._controller = null;
    }

    async load(taskId: string): Promise<boolean> {
      if (!this._controller) return false;
      const input = this.query<HTMLInputElement>('task-id');
      if (input) input.value = taskId;
      // 装配在**读之前**记：读成功后可能切实例（enterInstance），那时已经晚了。
      this._session?.begin(taskId);
      const loaded = await this._controller.load(taskId);
      if (loaded) {
        this._controller.play();
        // 记下演示实际进入的实例（退场时据此判断该不该把你送回去）。
        const instanceId = this._controller.state.data?.result.instanceId ?? DEFAULT_INSTANCE_ID;
        this._session?.noteDemoInstance(instanceId);
      }
      this.renderScenario();
      return loaded;
    }

    async exportPng(): Promise<void> {
      const report = this._report;
      if (!report || this._exportBusy) return;
      this._exportBusy = true;
      this.renderExport();
      try {
        const canvas = document.createElement('canvas');
        const blob = await battleReportPngBlob(report, canvas);
        const url = URL.createObjectURL(blob);
        try {
          const anchor = document.createElement('a');
          anchor.href = url;
          anchor.download = battleReportFilename(report);
          anchor.dataset.role = 'png-download';
          document.body.appendChild(anchor);
          anchor.click();
          anchor.remove();
        } finally {
          URL.revokeObjectURL(url);
        }
        this.setStatus(`PNG 已导出：${battleReportFilename(report)}`, 'info');
      } catch (error) {
        this.setStatus(error instanceof Error ? error.message : String(error), 'error');
      } finally {
        this._exportBusy = false;
        this.renderExport();
      }
    }

    private bind(): void {
      this.unbind();
      this._controller?.dispose();
      this._controller = null;
      const deps = this._deps;
      if (!deps) {
        this.hidden = true;
        return;
      }
      this._controller = createDemoReplayController({
        port: deps.port,
        emitBeat: deps.emitBeat,
        enterInstance: deps.enterInstance,
      });
      // 演示会话（@since task_1797429806506_3）：装配记「进入前在哪个实例」，退场送回去。
      // 依赖**动态**取状态源：顶栏控件可能晚于面板挂载（登记处在两者之间做桥）；
      // 显式注入的状态源优先（单测与特殊宿主用它）。
      this._session?.end();
      const source = (): DemoStateSource | null => deps.stateSource ?? getDemoStateSource();
      this._session = createDemoSession({
        getInstanceId: () => source()?.getState()?.activeInstanceId ?? null,
        enterInstance: (instanceId) => { source()?.enterInstance?.(instanceId); },
      });
      this._unsubscribes.push(this._controller.subscribe((state) => {
        this._state = state;
        this.render();
      }));
      // 真实状态订阅（@since task_1797429806506_3）：候选任务与演示队伍都来自它。
      this._unsubscribes.push(
        deps.stateSource
          ? deps.stateSource.subscribe((state) => { this.onWorldState(state); })
          : subscribeDemoState((state) => { this.onWorldState(state); }),
      );
      // 候选读口的登记是**后到**的（@since task_1797434528762_10）：组合根先挂演示控制条、
      //   主屏面板（持有任务看板读口）后挂 ⇒ 面板挂载那一刻读口还没登记。
      //   登记处一登记就补读一次 ⇒ 候选不再恒空（否则面板如实说「没有可回放的终态任务」，
      //   而真相是「还没读到」）。
      this._unsubscribes.push(subscribeDemoCandidateLister(() => {
        if (this._deps?.demo.enabled !== true) return;
        void this.prepareScenario();
      }));
      this._seenEnabled = deps.demo.enabled;
      this._unsubscribes.push(deps.demo.subscribe((enabled) => {
        this.hidden = !enabled;
        // 退场（@since task_210_04）：关面板 = 退出回放 —— 停表 + 清场 + 收回镜头，
        //   不是「清场后画面还留着」（reset 只清画面，不回全景）。
        if (!enabled) {
          this._controller?.exit();
          // 零残留退场（@since task_1797429806506_3）：送回进入演示前的实例 + 清掉预取事实。
          this._session?.end();
          this._prefetched = null;
          this._prefetchedTaskId = null;
        } else {
          // 一键进入演示态（@since task_1797429806506_3）：预置真实队伍与任务流。
          // 「关 → 开」这一跳 = 用户主动进入演示态 ⇒ 自动起播（localStorage 记忆恢复不算）。
          if (!this._seenEnabled) void this.autoStart();
          else void this.prepareScenario();
        }
        this._seenEnabled = enabled;
        this.ownerDocument.documentElement.toggleAttribute('data-demo-playback', enabled);
        this.renderScenario();
      }));
      this.hidden = !deps.demo.enabled;
      this.render();
      this.renderScenario();
      if (deps.demo.enabled) {
        // 面板挂载时演示态**已经开着**（localStorage 记忆）⇒ 预置队伍与流程，
        // 但不自动起播（记忆恢复不等于「用户这一跳打开了演示」）。
        void this.prepareScenario();
      }
    }

    private unbind(): void {
      for (const off of this._unsubscribes) off();
      this._unsubscribes = [];
    }

    private query<T extends HTMLElement>(role: string): T | null {
      return this.shadowRoot?.querySelector<T>(`[data-role="${role}"]`) ?? null;
    }

    private setStatus(text: string, tone: 'info' | 'error' | 'warning' = 'info'): void {
      const status = this.query('status');
      if (!status) return;
      status.textContent = text;
      status.dataset.tone = tone;
    }

    private render(): void {
      const state = this._state;
      if (!state) return;
      const controls = this.query('controls');
      if (controls) {
        controls.hidden = !state.loaded;
        // 状态机透出到 DOM（可测 + 可被外部样式判读）。
        controls.dataset.state = state.status;
        controls.setAttribute('aria-busy', state.loading ? 'true' : 'false');
      }
      const load = this.query<HTMLButtonElement>('load');
      if (load) {
        load.disabled = state.loading;
        load.textContent = state.loading ? '读取中…' : '读取并回放';
      }
      const speed = this.query<HTMLSelectElement>('speed');
      if (speed) {
        speed.disabled = !state.loaded;
        speed.value = String(state.speed);
      }
      const play = this.query<HTMLButtonElement>('play');
      if (play) {
        play.disabled = !state.loaded || state.status === 'playing';
        play.textContent = playLabel(state.status);
        play.setAttribute('aria-label', playLabel(state.status));
      }
      const pause = this.query<HTMLButtonElement>('pause');
      if (pause) {
        pause.disabled = state.status !== 'playing';
        pause.setAttribute('aria-label', '暂停回放');
      }
      const previous = this.query<HTMLButtonElement>('previous');
      if (previous) {
        previous.disabled = !state.loaded || state.index <= 0;
        // 悬停提示写清「上一条」到底是上一拍（@since task_1797438685619_1）。
        previous.title = state.steps.length > 0
          ? `上一条：回到上一拍（当前第 ${state.index + 1}/${state.steps.length} 拍，按下后自动暂停）`
          : '上一条：回到上一拍';
        previous.setAttribute('aria-label', '上一条：回到上一拍');
      }
      const next = this.query<HTMLButtonElement>('next');
      if (next) {
        next.disabled = !state.loaded || state.index >= state.steps.length - 1;
        next.title = state.steps.length > 0
          ? `下一条：前进到下一拍（当前第 ${state.index + 1}/${state.steps.length} 拍，按下后自动暂停）`
          : '下一条：前进到下一拍';
        next.setAttribute('aria-label', '下一条：前进到下一拍');
      }
      const stage = this.query('stage');
      if (stage) stage.hidden = state.index < 0;
      const step = state.steps[state.index];
      const stageName = this.query('stage-name');
      if (stageName) stageName.textContent = step ? DEMO_REPLAY_STAGE_LABELS[step.stage] : '';
      const count = this.query('step-count');
      if (count) count.textContent = state.index >= 0 ? `${state.index + 1} / ${state.steps.length}` : '';
      const described = describeStatus(state);
      this.setStatus(described.text, described.tone);
      this.renderReport();
      // 场景区跟着播放态走（载入中禁用一键、任务流程随拍数显形）。
      this.renderScenario();
    }

    private renderReport(): void {
      const state = this._state;
      const terminal = state?.data && state.index === state.steps.length - 1 && state.index >= 0;
      const card = this.query('battle-report');
      if (card) card.hidden = !terminal;
      if (!terminal || !state?.data) {
        this._report = null;
        return;
      }
      const report = buildBattleReportModel(state.data, this._deps?.characterName(state.data.result.characterId));
      this._report = report;
      if (card) card.dataset.status = report.status;
      this.setText('report-status', report.status.toUpperCase());
      this.setText('report-title', report.title);
      this.renderReportCharacter(report);
      this.setText('report-changes', battleReportChangesText(report));
      // 验证：摘要（计数）在外，命令与路径收进可展开明细（@since task_1797438685619_1）。
      // why 收进去：验证命令是一长串测试文件路径，平铺出来能把战报卡撑成一面墙，
      //   反而看不见「通过了几个」这个真结论。摘要在外 = 结论先入眼，原文可展开。
      this.setText('report-verification', battleReportVerificationText(report));
      this.setText('report-verification-command', report.verificationCommand ?? '命令未记录');
      this.setText('report-branch', report.branch ?? '结果信封未提供 PR / 分支');
      this.setText('report-duration', formatBattleReportDuration(report.durationMs));
      this.setText('report-id', report.taskId);
      this.renderExport();
    }

    /**
     * 角色行：显示名亮、id 弱；**查不到显示名就如实标 id**（@since task_1797438685619_1）。
     * why 不重复打 id：模型里查不到名字时 characterName 回落成 characterId，
     *   拼起来就是「character_x · character_x」——同一串字写两遍，像出了 bug。
     * why 不用「未知角色」这种词：角色名查不到是事实（信封里没有），不是异常。
     */
    private renderReportCharacter(report: BattleReportModel): void {
      const cell = this.query('report-character');
      if (!cell) return;
      const name = report.characterName?.trim() ?? '';
      const known = battleReportCharacterNameKnown(report);
      cell.textContent = '';
      const id = document.createElement('span');
      id.className = 'report-character-id';
      if (known) {
        const label = document.createElement('span');
        label.className = 'report-character-name';
        label.textContent = name;
        id.textContent = ` · ${report.characterId}`;
        cell.append(label, id);
      } else {
        id.textContent = report.characterId;
        const note = document.createElement('span');
        note.className = 'report-character-note';
        note.textContent = '（显示名未记录）';
        cell.append(id, note);
      }
      cell.dataset.nameState = known ? 'known' : 'unknown';
    }

    private renderExport(): void {
      const exportButton = this.query<HTMLButtonElement>('export');
      if (exportButton) {
        exportButton.disabled = !this._report || this._exportBusy;
        exportButton.textContent = this._exportBusy ? '导出中…' : '导出 PNG';
      }
    }

    /**
     * 当前候选演示任务（真实终态任务里挑一条）。
     * why 两路合并：① 历史终态任务（任务看板批量视图读口）—— 演示要演的是「跑完过的」；
     *   ② 在办队列里的终态任务（WorldState）—— 刚跑完的那条队列里就有。
     *   两路都是真实数据，取舍规则只有一份（demo-scenario 的挑选器）。
     */
    private currentCandidate(): DemoScenarioCandidate | null {
      return pickDemoScenarioCandidate([
        ...this._historyCandidates,
        ...collectDemoScenarioCandidates(this._world),
      ]);
    }

    /**
     * 刷新历史候选（@since task_1797429806506_3）。
     * why 不在每次世界广播时刷：那是网络读口，广播很密 ⇒ 只在「需要候选」的时刻读一次。
     */
    private async refreshCandidates(): Promise<void> {
      const lister = getDemoCandidateLister();
      if (!lister) return;
      const version = ++this._candidateVersion;
      try {
        const candidates = await lister();
        if (version !== this._candidateVersion) return;
        this._historyCandidates = candidates;
      } catch {
        // 读不到历史不是故障：退回在办队列，实在没有就如实说「没有可演的」。
        this._historyCandidates = [];
      }
    }

    /** 备好演示场景：刷新候选 + 预置队伍与流程。 */
    private async prepareScenario(): Promise<void> {
      await this.refreshCandidates();
      await this.prefetchScenario();
    }

    /**
     * 世界状态来了（@since task_1797429806506_3）：刷新候选 / 队伍视图，
     * 演示态开着时顺带把队伍预置好（候选可能刚跑完一条终态任务）。
     */
    private onWorldState(state: WorldState | null): void {
      this._world = state;
      this.renderScenario();
      if (this._deps?.demo.enabled) void this.prefetchScenario();
    }

    /**
     * 预取候选任务的真实信封（@since task_1797429806506_3：预置演示队伍与任务流）。
     * why 预取：点「一键演示」时观众已经等过一次网络往返了 —— 队伍与流程先摆好，点一下就演。
     * why 失败不报错：预取失败只是「队伍还没摆好」，真正读取时的错误才给观众看。
     * why 最多两轮：读取期间候选可能变了（刚跑完一条）⇒ 补一轮就够，不追着跑（perf）。
     */
    private async prefetchScenario(): Promise<void> {
      const deps = this._deps;
      if (!deps) return;
      if (this._prefetching) return;
      this._prefetching = true;
      try {
        for (let round = 0; round < 2; round += 1) {
          const candidate = this.currentCandidate();
          if (!candidate) {
            this._prefetched = null;
            this._prefetchedTaskId = null;
            break;
          }
          if (this._prefetchedTaskId === candidate.taskId) break;
          const version = ++this._prefetchVersion;
          try {
            const data = await deps.port.load(candidate.taskId);
            if (version !== this._prefetchVersion) break;
            this._prefetched = data;
            this._prefetchedTaskId = candidate.taskId;
          } catch {
            this._prefetched = null;
            this._prefetchedTaskId = null;
            break;
          }
        }
      } finally {
        this._prefetching = false;
        this.renderScenario();
      }
    }

    /**
     * 一键进入演示态（@since task_1797429806506_3）：把候选任务演起来。
     * why 走同一条 load 路径：手动输 id 与一键演示读的是同一个信封、同一套剧本 ——
     *   两套路径必然漂（战报卡字段对不上）。
     */
    private async autoStart(): Promise<void> {
      await this.refreshCandidates();
      const candidate = this.currentCandidate();
      if (!candidate) {
        this.renderScenario();
        return;
      }
      await this.load(candidate.taskId);
    }

    /**
     * 场景区渲染（@since task_1797429806506_3）：候选任务 / 演示队伍 / 任务流程三行。
     * why 只在文案真的变了时才写 DOM：世界状态每次广播都来一遍，
     *   无条件写 textContent 会在高频广播下白烧主线程（perf 纪律）。
     */
    private renderScenario(): void {
      const candidate = this.currentCandidate();
      const candidateText = candidate
        ? `${candidate.taskId} · ${candidate.status} · ${this._deps?.characterName(candidate.characterId) ?? '角色名未记录'}`
        : '本实例没有可回放的终态任务（不伪造演示数据）';
      this.setTextIfChanged('candidate', candidateText);

      const loaded = this._state?.data ?? this._prefetched;
      const teamText = loaded
        ? describeDemoTeam(buildDemoTeam(loaded, (id) => this._deps?.characterName(id) ?? null))
        : '未载入（不预置假队伍）';
      this.setTextIfChanged('team', teamText);

      const steps = this._state?.steps ?? [];
      this.setTextIfChanged('flow', steps.length > 0 ? describeDemoFlow(steps) : DEMO_FLOW_PLACEHOLDER);

      const oneClick = this.query<HTMLButtonElement>('one-click');
      if (oneClick) {
        oneClick.disabled = !candidate || this._state?.loading === true;
        oneClick.textContent = this._state?.loading ? '演示载入中…' : '⚡ 一键演示';
        oneClick.setAttribute('aria-label', '一键演示：播放本实例最近一条真实终态任务');
      }
    }

    private setText(role: string, text: string): void {
      const node = this.query(role);
      if (node) node.textContent = text;
    }

    /** 只在文案变了才写 DOM（高频广播下不做无谓的 DOM 写）。 */
    private setTextIfChanged(role: string, text: string): void {
      const node = this.query(role);
      if (!node || node.textContent === text) return;
      node.textContent = text;
      node.dataset.empty = text.startsWith('未载入') || text.startsWith('本实例没有') ? 'true' : 'false';
    }

    private onLoad = (): void => {
      const input = this.query<HTMLInputElement>('task-id');
      if (input) void this.load(input.value);
    };

    /** 一键演示（@since task_1797429806506_3）：演本实例最近一条真实终态任务。 */
    private onOneClick = (): void => {
      void this.autoStart();
    };

    private onInputKeydown = (event: Event): void => {
      const keyboard = event as KeyboardEvent;
      if (keyboard.key !== 'Enter') return;
      keyboard.preventDefault();
      this.onLoad();
    };

    private onSpeed = (event: Event): void => {
      const speed = Number((event.target as HTMLSelectElement).value) as DemoReplaySpeed;
      this._controller?.setSpeed(speed);
    };

    private onEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || this._deps?.demo.enabled !== true) return;
      // 输入框持焦 ⇒ 这次 Esc 归输入框（既有优先级不回退）：
      //   画布键盘优先级链是「仪式 > 输入焦点 > 画布」（world/keyboard-priority.ts）——
      //   演示退出条是 HUD 层的画布级行为，不该抢用户正在打字时的 Esc。
      if (this.hasEditableFocus()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      this._deps.demo.set(false);
    };

    /**
     * 此刻有没有可编辑元素持焦（面板内的输入框 / 页面上的输入框）。
     * why 两处都查：焦点在面板的 shadow DOM 里时，document.activeElement 看到的是宿主元素
     *   （不是 input）⇒ 只查 document 会漏判。
     */
    private hasEditableFocus(): boolean {
      if (this._editableFocused) return true;
      if (isEditableTarget(this.shadowRoot?.activeElement ?? null)) return true;
      return isEditableTarget(this.ownerDocument?.activeElement ?? null);
    }

    private onReadonlyBlocked = (event: CustomEvent<{ commandType?: string }>): void => {
      if (this._deps?.demo.enabled !== true) return;
      this.setStatus(`只读演示已拦截业务写操作：${event.detail?.commandType ?? 'unknown'}`, 'warning');
    };

    private onFocusIn = (event: Event): void => {
      this._editableFocused = isEditableTarget(event.target as EventTarget | null);
    };

    private onFocusOut = (): void => {
      this._editableFocused = false;
    };
  }

  customElements.define(DEMO_PLAYBACK_TAG, DemoPlayback);
  return DemoPlayback as unknown as typeof HTMLElement;
}

export function mountDemoPlayback(
  host: HTMLElement,
  deps: DemoPlaybackDeps,
): { readonly element: StratDemoPlaybackElement; readonly unmount: () => void } {
  defineDemoPlayback();
  const element = document.createElement(DEMO_PLAYBACK_TAG) as StratDemoPlaybackElement;
  element.deps = deps;
  host.appendChild(element);
  return {
    element,
    unmount: () => {
      element.deps = null;
      element.remove();
      document.documentElement.removeAttribute('data-demo-playback');
    },
  };
}
