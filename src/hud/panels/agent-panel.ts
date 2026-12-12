/**
 * 文件职责：Agent 侧栏 Web Component（`<strat-agent-panel>`）—— 合并旧 AgentPanel（英雄列表/状态分组）
 *   与 AgentPowerPanel（能力评估）的**唯一 Agent 侧栏**：展示当前选中单位的业务态
 *   （名称 / 状态 / 任务 / 能力六维 / 成长数值），并把用户操作变成 HudCommand 经注入的 adapter 派发。
 *   视图模型派生与命令构造全在 agent-catalog.ts（纯逻辑），本文件只负责把模型画成 Shadow DOM。
 *   来源：docs/REFACTOR_PLAN_V3.md §2 panels/ 层级；语义提取自 src/components/AgentPanel.vue
 *   与 src/components/AgentPowerPanel.vue（只读参考，未复制任何实现）。
 * 输入：注入的 HudBusAdapter（dispatch / subscribe 两个能力就够）。
 * 输出：Shadow DOM 侧栏；点击 → HudCommand → adapter.dispatch。
 * 禁止事项：
 *   1. import world/、phaser、vue、@/stratix-rts、任何 UI 库 —— 铁律；
 *   2. 直接 import core/bus —— HUD 一律经注入的 adapter 发命令与订阅状态；
 *   3. 硬编码颜色 / 字体 / 边框 / 圆角 —— 视觉一律引用 --srf-* token
 *      （唯一的内联样式是能力进度条的 width，它是数据不是设计，契约已把数值夹到 0–100）；
 *   4. 在本地维护"当前选中单位"—— 形态（空/单选/编组）一律现算自 WorldState.selection；
 *   5. 泄漏监听器 —— disconnectedCallback 必须退订，否则元素反复挂卸会累积订阅（perf 硬约束）。
 *
 * 渲染策略（perf，与 command-panel 同一口径）：core 每次状态变更都全量广播，
 *   侧栏用 agentPanelSignature 判重，签名不变就跳过重渲染；外壳只在挂载时建一次。
 *
 * @since v3.17（task_038）追加：派任务表单 + 队列读数。
 *   - 表单挂在外壳（chrome，建一次），不在 body 里 —— body 随签名重建，textarea 里的半截输入
 *     会被一次无关广播冲掉；表单开合/草稿是面板本地瞬时态（同 chat-drawer 的 draft 口径），
 *     不是业务真相，不进 core。提交 → buildTaskAssignCommand → adapter.dispatch（命令端口）。
 *   - 队列读数（当前任务摘要 40 字 + 排队数）随详情模型渲染，签名已覆盖任务变化。
 * @since v3.23（task_047）队列区升级完整列表：读数行下渲染该角色全部在办 + 最近终态任务，
 *   每条带状态徽标；**取消按钮仅 queued**（running 不强杀 —— 点不到就是提示），**重派按钮
 *   仅 failed**（buildTaskAssignCommand 同 prompt 派新任务，不复用旧 id）。列表随签名重建，
 *   与 body 同一生命周期（无输入态，重画无丢失）。
 * @since v3.26（task_050）派发表单增「交给谁」选择器：缺省「自动（推荐）」+ 全体已绑定角色的
 *   候选人卡片（kind 徽标 / 忙闲实时 / 推荐角标在第一位）；推荐排序与理由短语来自
 *   task-assign-catalog 纯函数（历史成功率快照经 deps.taskStats 注入，打开时刷新一次，
 *   不做实时订阅）；目标在忙时表单提示排队预计（队列长度 × 历史均值，无历史「未知」）。
 *   承接人卡片的重画走自己的判重签名（覆盖全体角色的忙闲，比面板签名宽 —— 面板签名只看
 *   选中单位，别的角色排队变化也该实时反映在卡片上）。提交时手动选择 > 自动推荐解析 >
 *   表单角色（038 行为兜底），指定承接人经 targetCharacterId 落 core 校验直达目标队列。
 * @since task_1796739400801_15（mission_34 S2）：单任务模式改**合同式派单**（目标 / 位置 / 交付
 *   三栏，`[data-role="contract-fields"]`；prompt 由 agent-catalog.ts 的 buildContractTaskPrompt 拼成
 *   固定三段）；`data-role="task-input"` 只留给流水线模式当议题源文本，两套输入的显隐收口在
 *   syncFormInputVisibility。详情区「上下文：开 / 关」按钮下方加一行人话说明
 *   （CONTEXT_NOTE_ON / CONTEXT_NOTE_OFF，agent-catalog.ts）；编组行「取消选择」加悬停说明。
 */

import { MAX_TASK_PROMPT_LEN, type AgentKind, type CharacterView, type HudCommand, type WorldState } from '../../core/types';
import type { HudBusAdapter } from '../bridge/bus-adapter';
import { defineEmptyState, EMPTY_STATE_TAG } from '../components/empty-state/empty-state';
import { agentKindLabel } from '../screens/onboarding-catalog';
import { MOTION_REDUCED_CSS } from '../theme/motion-tokens';

import type {
  AgentPanelAction,
  AgentPanelModel,
  CapabilityBar,
  TaskApprovalModel,
  TaskQueueItemModel,
  UnitDetailModel,
  UnitRowModel,
} from './agent-catalog';
import {
  agentPanelSignature,
  buildAgentCommand,
  buildContractTaskPrompt,
  buildTaskApproveCommand,
  buildTaskAssignCommand,
  buildTaskCancelCommand,
  buildTaskRejectCommand,
  CAPABILITIES_UNEVALUATED_TEXT,
  CONTEXT_NOTE_OFF,
  CONTEXT_NOTE_ON,
  resolveAgentPanel,
} from './agent-catalog';
// 流水线模式（task_051）：目录纯函数 + 实时 feed 注入口。hud 不 import world/app ——
// 站态读数只经 deps.pipelines 注入面（架构注见 pipeline-catalog 文件头）。
import {
  buildPipelineCard,
  buildPipelineStartCommand,
  CUSTOM_PIPELINE_STATIONS,
  PIPELINE_PRESETS,
  type PipelineCardModel,
  type PipelineFeedInput,
  type PipelineFormInput,
} from './pipeline-catalog';
import {
  buildQueueEstimateHint,
  recommendAssignees,
  resolveAutoTarget,
  type AssigneeModel,
  type CharacterTaskStatInput,
  type TaskStatsProvider,
} from './task-assign-catalog';

export const AGENT_PANEL_TAG = 'strat-agent-panel';

/** 面板需要的最小能力面：只要"发命令"与"订阅状态"，与 command-panel 同一约定。
 * @since v3.26（task_050）可选 taskStats：历史成功率快照提供口（派发推荐用，表单打开时取一次）。
 * @since v3.27（task_051）可选 pipelines：流水线站态实时读数口（发起后的卡片渲染用；
 *   app 层 pipeline-service.feed 与之同构注入，站态不进 WorldState —— 见 pipeline-catalog）。 */
export type AgentPanelDeps = Pick<HudBusAdapter, 'dispatch' | 'subscribe'> & {
  readonly taskStats?: TaskStatsProvider;
  readonly pipelines?: PipelineFeedInput;
};

/** 自定义元素的对外形状（测试与挂载方按它断言）。 */
export interface StratAgentPanelElement extends HTMLElement {
  /** 注入的适配器；在 connected 之前或之后设置都生效。 */
  adapter: AgentPanelDeps | null;
  /** 强制重算重渲染（注入新 state 后可手动调用）。 */
  refresh(): void;
  /** 当前形态（测试断言单选/编组联动用）。 */
  readonly mode: AgentPanelModel['mode'];
  /** 当前渲染出的单位 id：单选=1 个，编组=渲染出的行，空=0。 */
  readonly visibleUnitIds: readonly string[];
  /** 最近一次渲染用的视图模型（派生结果已缓存，读取零成本）。 */
  readonly model: AgentPanelModel;
  /** 最近一次收到的 WorldState。 */
  readonly lastState: WorldState | null;
}

/** HTML 文本转义。单位名 / 任务标题含用户输入，必须转义后才进 innerHTML。 */
function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[c] as string);
}

/** 祖先链跨过 shadow 边界：shadow 根的顶层接着从宿主往上（面板挂在别的组件的 shadow 里时不断链）。 */
function ancestorOf(node: Element): Element | null {
  if (node.parentElement) return node.parentElement;
  const root = node.getRootNode();
  return root instanceof ShadowRoot ? root.host : null;
}

/** 从 start 自身起沿祖先链一路往上的全部节点（含起点；跨 shadow 边界的口径同 ancestorOf）。 */
function ancestorsFrom(start: Element): Element[] {
  const chain: Element[] = [];
  for (let node: Element | null = start; node; node = ancestorOf(node)) {
    chain.push(node);
  }
  return chain;
}

/** 这一层是不是用户滚得动的滚动容器（overflow 为 auto / scroll；hidden / clip / visible 只能被脚本滚）。 */
function isScrollContainer(style: CSSStyleDeclaration): boolean {
  const scrollable = (value: string): boolean => value === 'auto' || value === 'scroll';
  return scrollable(style.overflowY) || scrollable(style.overflowX);
}

/**
 * 工厂：注册 `<strat-agent-panel>`。
 * 幂等（与 defineStratButton / defineCommandPanel 同约定）：重复 register 返回已注册构造器，不抛错。
 */
export function defineAgentPanel(): typeof HTMLElement {
  if (customElements.get(AGENT_PANEL_TAG)) {
    return customElements.get(AGENT_PANEL_TAG) as unknown as typeof HTMLElement;
  }

  class AgentPanel extends HTMLElement implements StratAgentPanelElement {
    private _adapter: AgentPanelDeps | null = null;
    private _state: WorldState | null = null;
    private _model: AgentPanelModel = resolveAgentPanel(null);
    private _lastSignature: string | null = null;
    private _unsubscribe: (() => void) | null = null;
    private _listenersBound = false;
    /** 派任务表单的本地瞬时态（task_038）：开着时指向哪个单位/角色；关闭时均为 null。 */
    private _formUnitId: string | null = null;
    private _formCharacterId: string | null = null;
    /** 「交给谁」选择（task_050）：null = 自动（推荐，缺省）；否则为选中的承接人角色 id。 */
    private _formTarget: string | null = null;
    /** 历史任务统计快照（task_050，app 层缓存）：表单打开时刷新一次；null = 无（中性降级）。 */
    private _taskStats: readonly CharacterTaskStatInput[] | null = null;
    /** 统计刷新去重（打开期间上一次还没回来就不叠加请求）。 */
    private _statsRefreshing = false;
    /** 承接人列表的判重签名（表单开着时每次广播都会走更新口，签名不变不重建卡片）。 */
    private _lastAssigneeSignature: string | null = null;
    /** 表单模式（task_051）：single = 单任务（缺省）；pipeline = 流水线（预设/自定义两站）。 */
    private _formMode: 'single' | 'pipeline' = 'single';
    /** 流水线预设选择（task_051）：预设 id；'custom' = 自定义两站；null = 还没选。 */
    private _formPresetId: string | null = null;
    /** 流水线实时 feed 退订器（task_051，与 _unsubscribe 同生命周期，挂卸不堆订阅）。 */
    private _pipelineUnsub: (() => void) | null = null;
    /** 最近一次渲染的流水线卡片模型（task_051；空数组 = 无线，容器隐藏）。 */
    private _pipelineCards: readonly PipelineCardModel[] = [];

    // —— 属性面 ——
    get adapter(): AgentPanelDeps | null { return this._adapter; }
    set adapter(value: AgentPanelDeps | null) {
      this._adapter = value;
      this.bindAdapter();
      this.refresh();
    }

    get mode(): AgentPanelModel['mode'] { return this._model.mode; }
    get model(): AgentPanelModel { return this._model; }
    get lastState(): WorldState | null { return this._state; }

    get visibleUnitIds(): readonly string[] {
      if (this._model.mode === 'single') return this._model.detail ? [this._model.detail.id] : [];
      // @deprecated 编组形态已标记废弃（docs/deprecations/agent-panel-group-mode.md）—— 本轮只加注释，不改逻辑。
      if (this._model.mode === 'group') return this._model.rows.map((r) => r.id);
      return [];
    }

    connectedCallback(): void {
      // 幂等：hot-reload / 反复挂卸会重复进入，必须能安全重建。
      if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
      // 统一空态组件（task_136）：先注册再渲染（幂等，重复 define 不抛）。
      defineEmptyState();
      this.renderChrome();
      // 清签名强制首绘：挂载前 adapter setter 那次 refresh 已把签名记下，
      // 而那时还没有 shadowRoot、列表根本没画 —— 不清掉这次就会被判重跳过。
      this._lastSignature = null;
      this.bindAdapter();
      this.refresh();
    }

    disconnectedCallback(): void {
      // 资源必须可清理：不退订的话，反复挂卸会把订阅堆成 O(n)，且元素已不在文档里仍在收广播。
      this.releaseAdapter();
      this._lastSignature = null;
    }

    refresh(): void {
      // 承接人列表（task_050）：签名比面板宽（覆盖全体角色的忙闲，面板签名只看选中单位）——
      // 表单开着时先走自己的判重更新，再进面板签名闸，否则「别的角色排队变化」这类广播会被
      // 面板签名拦下、卡片忙闲读数停在前一帧（违反「忙闲实时」）。
      if (this._formCharacterId) this.updateAssignees();
      const signature = agentPanelSignature(this._state);
      if (signature === this._lastSignature) return;
      this._lastSignature = signature;
      this._model = resolveAgentPanel(this._state);
      this.renderBody();
      this.reconcileTaskForm();
    }

    /**
     * 表单与选择集对账（task_038）：表单开着的单位不再是当前单选详情（切了人/进了编组/清空），
     * 或单位换了关联角色 → 表单自动收起。开着且目标没变 → 不碰（打字中不重置草稿）。
     */
    private reconcileTaskForm(): void {
      if (!this._formCharacterId) return;
      const detail = this._model.mode === 'single' ? this._model.detail : null;
      const stillOnTarget =
        detail !== null &&
        detail.id === this._formUnitId &&
        (detail.characterId ?? null) === this._formCharacterId;
      if (!stillOnTarget) this.closeTaskForm();
    }

    // —— 订阅生命周期 ——
    private bindAdapter(): void {
      if (!this.isConnected || !this._adapter || this._unsubscribe) return;
      this._unsubscribe = this._adapter.subscribe((state) => {
        this._state = state;
        this.refresh();
      });
      // 流水线实时 feed（task_051）：与状态订阅同生命周期。站态不进 WorldState（架构注见
      // pipeline-catalog 文件头），卡片的实时更新只走这条注入面；退订在 releaseAdapter 对齐。
      const pipelines = this._adapter.pipelines;
      if (pipelines && !this._pipelineUnsub) {
        this._pipelineUnsub = pipelines.subscribe(() => this.renderPipelines());
        this.renderPipelines();
      }
    }

    private releaseAdapter(): void {
      if (this._pipelineUnsub) {
        this._pipelineUnsub();
        this._pipelineUnsub = null;
      }
      if (!this._unsubscribe) return;
      this._unsubscribe();
      this._unsubscribe = null;
    }

    // —— 命令派发 ——
    /** 行/按钮上的 data-action + data-unit → HudCommand → adapter.dispatch。构造不出来就不发。 */
    private runAction(action: AgentPanelAction, unitId: string): void {
      if (!this._adapter) return;
      const command: HudCommand | null = buildAgentCommand(action, unitId);
      if (!command) return;
      this._adapter.dispatch(command);
    }

    // —— 渲染 ——
    private renderChrome(): void {
      const root = this.shadowRoot;
      if (!root) return;

      root.innerHTML = `
        <style>
          :host { all: initial; }
          .panel {
            display: grid;
            gap: var(--srf-spacing-sm);
            padding: var(--srf-spacing-md);
            background: var(--srf-panel);
            /* 外圈宽度走 var（@since v3.8，task_135）：像素皮 = 1px 外实 + 1px 内衬线（双线），
               总厚度不变、**外框尺寸与现代皮一致**（布局骨架零变化）；
               现代皮拿不到本变量 → 兜底 var(--srf-border-width) = 原样零变化。 */
            border: var(--srf-outer-border-width, var(--srf-border-width)) solid var(--srf-border);
            border-radius: var(--srf-radius);
            /* 像素细节（@since v3.8，task_135）：双线边框（外实 + 内侧亮线）+ 四角角块
               （background 定位的 2×2 方块 = 直角缺角感）。
               why 都是「不占位」的绘制：inset 阴影画在边框内侧、background 不参与布局 ——
               外框尺寸一分不变。现代皮拿不到变量 → 什么都不画。 */
            box-shadow: var(--srf-double-shadow, var(--srf-shadow));
            background-image:
              linear-gradient(var(--srf-notch-color, transparent), var(--srf-notch-color, transparent)),
              linear-gradient(var(--srf-notch-color, transparent), var(--srf-notch-color, transparent)),
              linear-gradient(var(--srf-notch-color, transparent), var(--srf-notch-color, transparent)),
              linear-gradient(var(--srf-notch-color, transparent), var(--srf-notch-color, transparent));
            background-size: var(--srf-notch-size, 0px) var(--srf-notch-size, 0px);
            background-position: left top, right top, left bottom, right bottom;
            background-repeat: no-repeat;
            color: var(--srf-text);
            font-family: var(--srf-font-ui);
            font-size: var(--srf-font-size-md);
            line-height: var(--srf-line-height);
            --srf-offline-filter: grayscale(1) opacity(0.55);
          }
          .head, .detail-head { display: flex; align-items: center; gap: var(--srf-spacing-sm); }
          .head { justify-content: space-between; }
          .title, .unit-name { font-size: var(--srf-font-size-lg); font-weight: var(--srf-font-weight-semibold); }
          .summary, .empty { color: var(--srf-text-muted); font-size: var(--srf-font-size-sm); }
          .empty { padding: var(--srf-spacing-lg); text-align: center; border: var(--srf-border-width) dashed var(--srf-border); border-radius: var(--srf-radius); }
          /* 「状态 + 原因」的多行说明（如能力未评估态）：整句左对齐，居中的多行长句两头都是毛边。 */
          .empty-note { text-align: left; }
          .detail, .group { display: grid; gap: var(--srf-spacing-sm); }
          .badge, .task-badge, .assignee-kind, .assignee-reco {
            padding: var(--srf-spacing-xxs) var(--srf-spacing-xs);
            border-radius: var(--srf-radius-pill);
            font-size: var(--srf-font-size-xs);
            border: var(--srf-border-width) solid var(--srf-border-strong);
            color: var(--srf-text-muted);
            white-space: nowrap;
          }
          .badge[data-status="busy"] { color: var(--srf-accent); border-color: var(--srf-accent); }
          .badge[data-status="error"], .badge-offline { color: var(--srf-danger); border-color: var(--srf-danger); }
          .badge[data-status="offline"] { color: var(--srf-text-disabled); }
          .detail[data-online="false"] .detail-head, .row[data-online="false"] .row-main { filter: var(--srf-offline-filter); }
          .badge-offline { font-weight: var(--srf-font-weight-semibold); }
          .facts { display: grid; gap: var(--srf-spacing-xs); margin: 0; }
          .fact { display: grid; grid-template-columns: 4em 1fr; gap: var(--srf-spacing-sm); }
          .fact dt, .fact dd { font-size: var(--srf-font-size-sm); }
          .fact dt { color: var(--srf-text-muted); }
          .fact dd { margin: 0; }
          .section-name { color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); font-weight: var(--srf-font-weight-semibold); letter-spacing: 0.04em; }
          .bars { display: grid; gap: var(--srf-spacing-xs); }
          .bar { display: grid; grid-template-columns: 3em 1fr 2.5em; align-items: center; gap: var(--srf-spacing-sm); }
          .bar-label, .bar-value { color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); }
          .bar-value { text-align: right; font-variant-numeric: tabular-nums; }
          .bar-track { height: var(--srf-spacing-xs); background: var(--srf-panel-elevated); border-radius: var(--srf-radius-pill); overflow: hidden; }
          .bar-fill { display: block; height: 100%; background: var(--srf-accent); }
          .row {
            display: grid;
            grid-template-columns: 1fr auto auto;
            gap: var(--srf-spacing-xs);
            align-items: center;
            padding: var(--srf-spacing-xs);
            border: var(--srf-border-width) solid var(--srf-border);
            border-radius: var(--srf-radius);
            background: var(--srf-panel-elevated);
            transition: border-color var(--srf-motion-hover), background var(--srf-motion-hover);
          }
          .row:hover { border-color: var(--srf-border-strong); }
          .row-main {
            display: flex;
            align-items: center;
            gap: var(--srf-spacing-sm);
            padding: var(--srf-spacing-xs);
            border-radius: var(--srf-radius);
            text-align: left;
            background: none;
            border: none;
            color: var(--srf-text);
            font-family: var(--srf-font-ui);
            font-size: var(--srf-font-size-sm);
            cursor: pointer;
            transition: color var(--srf-motion-hover), background var(--srf-motion-hover);
          }
          .row-main:hover { color: var(--srf-accent-hover); background: var(--srf-panel); }
          .row-main:active { color: var(--srf-accent); }
          .row-main:focus-visible, button.action:focus-visible, .assignee:focus-visible, .mode-toggle:focus-visible, .preset:focus-visible, .contract-input:focus-visible, .task-input:focus-visible, .station-input:focus-visible, .station-select:focus-visible { outline: var(--srf-border-width) solid var(--srf-accent); outline-offset: var(--srf-spacing-xxs); }
          .row-meta { color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); }
          button.action, .mode-toggle, .preset, .assignee {
            background: var(--srf-panel);
            color: var(--srf-text);
            border: var(--srf-border-width) solid var(--srf-border);
            border-radius: var(--srf-radius);
            font-family: var(--srf-font-ui);
            font-size: var(--srf-font-size-sm);
            cursor: pointer;
            transition: color var(--srf-motion-hover), background var(--srf-motion-hover), border-color var(--srf-motion-hover);
          }
          button.action { padding: var(--srf-spacing-xs) var(--srf-spacing-sm); border-color: var(--srf-border-strong); }
          button.action:hover { border-color: var(--srf-accent); color: var(--srf-accent); }
          button.action:active, .mode-toggle:active, .preset:active, .assignee:active { background: var(--srf-panel-elevated); }
          button.action:disabled, .mode-toggle:disabled, .preset:disabled, .assignee:disabled { color: var(--srf-text-disabled); border-color: var(--srf-border); cursor: not-allowed; opacity: 0.6; }
          .actions { display: flex; gap: var(--srf-spacing-sm); }
          .queue-badge { color: var(--srf-warn); font-size: var(--srf-font-size-xs); margin-left: var(--srf-spacing-xs); }
          .task-list, .assignee-list, .pipeline-presets { display: grid; gap: var(--srf-spacing-xs); }
          /* 候选人列表限高内滚：在档角色一多，「交给谁」的卡片就把整张表单撑得比左栏还高，「派发 / 取消」被挤出视口
             （实测 17 个在档角色 ⇒ 18 张卡、表单 1388.5px，1440×900 下左栏可视高只有 657px）。卡在列表里滚，表单不长。
             328px = 5 张整卡（各 56px）+ 5 道间距（各 4px）+ 半张露头：整卡看得全，露出的半张说明下面还有。
             预算 = 左栏可视高 657px − 表单其余部分 328.5px（含按钮条上下内边距 16px）= 328.5px，刚好够；
             表单仍然比左栏高时（自定义流水线）由下面的按钮条吸底兜住。测量依据见
             reports/weak-model/mission_agent_task_form_reveal.md。候选人 ≤ 5 个时列表自然高不到上限，布局照旧。 */
          .assignee-list { max-height: 328px; overflow-y: auto; }
          /* 窄屏（≤700px）把上限再压一档到 210px。why：640×1200 下 17 个在档角色时，328px 把「派发 / 取消」推到
             1095.8–1122.8，这一条正好被右下角的 strat-minimap 盖住（真鼠标点「取消」落在小地图上，表单关不上）。
             实测按钮中心 y = 781.3 + 上限：260 → 1041.3 仍被盖住；230 → 1011.3 已命中，但没给小地图上沿留够 28px；
             210 → 991.3，达标里最大的一个（210px = 3 张整卡 + 第 4 张露头）。宽屏不走这条，仍是上面的 328px。
             读数见 reports/weak-model/mission_agent_task_form_reveal.md 的 R3 一节。 */
          @media (max-width: 700px) { .assignee-list { max-height: 210px; } }
          .task-list { margin-top: var(--srf-spacing-xs); }
          .task-item {
            display: grid;
            grid-template-columns: auto 1fr auto;
            gap: var(--srf-spacing-xs);
            align-items: center;
            padding: var(--srf-spacing-xs) var(--srf-spacing-sm);
            border: var(--srf-border-width) solid var(--srf-border);
            border-radius: var(--srf-radius);
            background: var(--srf-panel-elevated);
            font-size: var(--srf-font-size-sm);
          }
          .task-badge[data-task-status="running"] { color: var(--srf-accent); border-color: var(--srf-accent); }
          .task-badge[data-task-status="awaiting_approval"] { color: var(--srf-warn); border-color: var(--srf-warn); }
          .task-badge[data-task-status="failed"] { color: var(--srf-danger); border-color: var(--srf-danger); }
          .task-badge[data-task-status="cancelled"] { color: var(--srf-text-disabled); }
          .task-summary { color: var(--srf-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
          .task-item-actions { display: flex; gap: var(--srf-spacing-xs); }
          .approval-card {
            display: grid;
            gap: var(--srf-spacing-sm);
            margin-top: var(--srf-spacing-xs);
            padding: var(--srf-spacing-md);
            border: var(--srf-border-width) solid var(--srf-warn);
            border-left-width: var(--srf-spacing-xxs);
            border-radius: var(--srf-radius);
            background: var(--srf-panel-elevated);
            font-size: var(--srf-font-size-sm);
          }
          .approval-head { color: var(--srf-warn); font-weight: var(--srf-font-weight-semibold); }
          .approval-summary { margin-left: var(--srf-spacing-xs); color: var(--srf-text-muted); font-weight: 400; }
          .approval-plan {
            margin: 0;
            max-height: 220px;
            overflow: auto;
            padding: var(--srf-spacing-sm);
            background: var(--srf-panel);
            border-radius: var(--srf-radius);
            color: var(--srf-text);
            font-family: var(--srf-font-ui);
            font-size: var(--srf-font-size-sm);
            line-height: var(--srf-line-height);
            white-space: pre-wrap;
            word-break: break-word;
            scrollbar-width: thin;
            scrollbar-color: var(--srf-border-strong) transparent;
          }
          .approval-plan::-webkit-scrollbar { width: var(--srf-spacing-sm); }
          .approval-plan::-webkit-scrollbar-thumb { background: var(--srf-border-strong); border-radius: var(--srf-radius-pill); }
          .approval-actions, .task-form-actions { display: flex; gap: var(--srf-spacing-sm); justify-content: flex-end; }
          /* 按钮条吸底：表单比左栏还高时（自定义流水线实测 776.8px），「派发 / 取消」贴在左栏可视区底边，
             不用滚到表单末尾才点得到。只有下内边距 —— 吸底时按钮离左栏底边留一口气；不加上的：它会把没吸底时
             （表单整块在栏内）的按钮整体往下挪 8px，640×1200 下预设流水线的按钮中心就进了 strat-minimap 盖住的
             那一条（实测 1025–1052 命中 → 1033–1060 落空）。背景要遮得住从条底下滚过的内容，而主屏里的 --srf-panel
             不是不透明的：main-screen-style.ts 把它换成了带透明度的 overlay 版（真浏览器实测 rgba(24, 28, 37, 0.88)），
             所以叠两层同色 —— 等效不透明度 = 1 − (1 − a)²，a = 0.88 ⇒ 98.56%。只引用面板作用域里的既有 --srf-* token
             （不硬编码色值）。条在表单里面：表单 hidden 时整块 display: none（上面的 .task-form[hidden]），
             不会单独露出来。 */
          .task-form-actions {
            position: sticky;
            bottom: 0;
            padding-bottom: var(--srf-spacing-sm);
            background:
              linear-gradient(var(--srf-panel), var(--srf-panel)),
              linear-gradient(var(--srf-panel), var(--srf-panel));
          }
          .task-form {
            display: grid;
            gap: var(--srf-spacing-sm);
            padding: var(--srf-spacing-md);
            background: var(--srf-panel-elevated);
            border: var(--srf-border-width) solid var(--srf-border-strong);
            border-radius: var(--srf-radius);
          }
          .task-form[hidden] { display: none; }
          .task-form-title { color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); font-weight: var(--srf-font-weight-semibold); }
          .assignee { display: grid; gap: var(--srf-spacing-xs); padding: var(--srf-spacing-sm); text-align: left; }
          .assignee:hover, .preset:hover, .mode-toggle:hover { border-color: var(--srf-accent); }
          .assignee.selected, .preset.selected { border-color: var(--srf-accent); box-shadow: var(--srf-shadow); }
          .assignee-head { display: flex; align-items: center; gap: var(--srf-spacing-sm); }
          .assignee-name, .preset-label, .pipeline-name { font-weight: var(--srf-font-weight-semibold); }
          .assignee-busy { margin-left: auto; }
          .assignee-busy[data-busy="idle"] { color: var(--srf-accent); }
          .assignee-busy[data-busy="busy"] { color: var(--srf-warn); }
          .assignee-reco { color: var(--srf-accent); border-color: var(--srf-accent); }
          .assignee-reason, .preset-desc { color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); }
          .queue-hint { color: var(--srf-warn); font-size: var(--srf-font-size-sm); }
          .queue-hint[hidden] { display: none; }
          .task-input, .contract-input, .station-input, .station-select {
            box-sizing: border-box;
            padding: var(--srf-spacing-xs) var(--srf-spacing-sm);
            background: var(--srf-panel);
            border: var(--srf-border-width) solid var(--srf-border);
            border-radius: var(--srf-radius);
            color: var(--srf-text);
            font-family: var(--srf-font-ui);
            font-size: var(--srf-font-size-sm);
            line-height: var(--srf-line-height);
            transition: border-color var(--srf-motion-hover), box-shadow var(--srf-motion-hover);
          }
          .task-input, .station-input { width: 100%; resize: vertical; }
          .task-input { min-height: 3em; }
          /* 合同三栏（单任务模式）：皮肤复用 .task-input 同一组 --srf-* 变量；min-width: 0 防窄栏横向溢出。 */
          .contract-fields { display: grid; gap: var(--srf-spacing-sm); min-width: 0; }
          .contract-fields[hidden] { display: none; }
          .contract-field { display: grid; gap: var(--srf-spacing-xxs); min-width: 0; }
          .contract-label { min-width: 0; color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); font-weight: var(--srf-font-weight-semibold); }
          .contract-tag { margin-left: var(--srf-spacing-xs); color: var(--srf-text-muted); font-weight: 400; }
          .contract-input { display: block; width: 100%; min-width: 0; resize: vertical; }
          .context-note { margin: 0; min-width: 0; color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); line-height: var(--srf-line-height); overflow-wrap: anywhere; }
          .task-input:hover, .contract-input:hover, .station-input:hover, .station-select:hover { border-color: var(--srf-border-strong); }
          .task-input:disabled, .contract-input:disabled, .station-input:disabled, .station-select:disabled { color: var(--srf-text-disabled); cursor: not-allowed; opacity: 0.6; }
          .form-modes { display: flex; gap: var(--srf-spacing-xs); }
          .mode-toggle { flex: 1; color: var(--srf-text-muted); padding: var(--srf-spacing-xs) 0; }
          .mode-toggle[data-active="true"] { border-color: var(--srf-accent); color: var(--srf-text); }
          .pipeline-presets[hidden], .pipeline-custom[hidden] { display: none; }
          /* 候选人列表在流水线模式下要真收起：hidden 属性只带浏览器缺省样式的 display: none，会被上面的类选择器
             「.task-list, .assignee-list, .pipeline-presets」那条 display: grid 压过去 —— 不补这条，列表在流水线模式下
             照常占高（640×1200 × 17 个在档角色：预设流水线的「派发 / 取消」被顶到 1056–1083，落进 strat-minimap
             盖住的那一条）。流水线的承接人由各站的 kind / 自定义站决定，不读这张列表。读数见
             reports/weak-model/mission_agent_task_form_reveal.md 的 R4 一节。 */
          .assignee-list[hidden] { display: none; }
          .preset { display: grid; gap: var(--srf-spacing-xxs); text-align: left; padding: var(--srf-spacing-xs) var(--srf-spacing-sm); }
          .station { display: grid; gap: var(--srf-spacing-xs); padding: var(--srf-spacing-xs) 0; }
          .station-head { color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); }
          .station-input { min-height: 2.5em; }
          .pipelines { display: grid; gap: var(--srf-spacing-xs); padding: var(--srf-spacing-xs) 0; }
          .pipelines[hidden] { display: none; }
          .pipeline-card {
            display: grid;
            gap: var(--srf-spacing-xs);
            padding: var(--srf-spacing-sm);
            background: var(--srf-panel-elevated);
            border: var(--srf-border-width) solid var(--srf-border-strong);
            border-radius: var(--srf-radius);
            font-size: var(--srf-font-size-sm);
          }
          .pipeline-head, .station-row { display: flex; align-items: center; gap: var(--srf-spacing-xs); }
          .pipeline-status, .station-badge { margin-left: auto; }
          .pipeline-status[data-tone="ok"], .station-badge[data-tone="ok"] { color: var(--srf-success); }
          .pipeline-status[data-tone="bad"], .station-badge[data-tone="bad"] { color: var(--srf-danger); }
          .pipeline-status[data-tone="active"], .station-badge[data-tone="active"] { color: var(--srf-accent); }
          .pipeline-status[data-tone="pending"], .pipeline-status[data-tone="skip"], .station-badge[data-tone="pending"], .station-badge[data-tone="skip"] { color: var(--srf-text-muted); }
          .pipeline-stations { display: flex; flex-direction: column; gap: var(--srf-spacing-xxs); }
          .station-index { color: var(--srf-text-muted); font-family: var(--srf-font-mono); font-size: var(--srf-font-size-xs); }
          .station-title { color: var(--srf-text); }
        ${MOTION_REDUCED_CSS}
        </style>
        <div class="panel" part="panel">
          <div class="head">
            <span class="title">Agent</span>
            <span class="summary" data-role="summary">等待世界状态…</span>
          </div>
          <div class="body" data-role="body"></div>
          <div class="pipelines" data-role="pipelines" hidden></div>
          <div class="task-form" data-role="task-form" hidden>
            <div class="task-form-title">派任务 · <span data-role="task-form-name"></span></div>
            <!-- 模式切换：单任务（缺省）↔ 流水线（预设/自定义两站）。
                 两套控件的显示互斥在 setFormMode 里收口，这里只是骨架。 -->
            <div class="form-modes">
              <button type="button" class="mode-toggle" data-action="form-mode-single">单任务</button>
              <button type="button" class="mode-toggle" data-action="form-mode-pipeline">流水线</button>
            </div>
            <!-- 合同式派单（单任务模式）：目标 / 位置 / 交付三栏，挂在外壳里所以草稿不丢；
                 prompt 由 agent-catalog.ts 的 buildContractTaskPrompt 拼成固定三段。
                 与下方 task-input（流水线模式的议题源文本）显隐互斥，收口在 syncFormInputVisibility。 -->
            <div class="contract-fields" data-role="contract-fields">
              <label class="contract-field">
                <span class="contract-label">目标<span class="contract-tag">必填</span></span>
                <textarea class="contract-input" data-role="task-goal" rows="2" maxlength="4000" placeholder="要它做成什么？一句话写清结果"></textarea>
              </label>
              <label class="contract-field">
                <span class="contract-label">位置<span class="contract-tag">选填</span></span>
                <textarea class="contract-input" data-role="task-location" rows="1" maxlength="2000" placeholder="在哪里做：仓库 / 目录 / 文件"></textarea>
              </label>
              <label class="contract-field">
                <span class="contract-label">交付<span class="contract-tag">选填</span></span>
                <textarea class="contract-input" data-role="task-delivery" rows="2" maxlength="4000" placeholder="怎么算做完：要交出什么"></textarea>
              </label>
            </div>
            <div class="assignee-list" data-role="assignee-list"></div>
            <div class="queue-hint" data-role="queue-hint" hidden></div>
            <div class="pipeline-presets" data-role="pipeline-presets" hidden></div>
            <div class="pipeline-custom" data-role="pipeline-custom" hidden></div>
            <!-- maxlength 按 HTML 规范计 **UTF-16 code unit**，而上限的单位是**码点**
                 （MAX_TASK_PROMPT_LEN，见 core/types.ts）—— 一个星平面字符（emoji 等）占 2 个
                 单元 ⇒ 这个属性比 core 的守门偏严（约 10000 个 emoji 就到顶）。
                 why 不改：方向是**偏严不是偏松** —— 只会更早拦住输入，不会出现「core 拒了、
                 表单却放行」的两侧结论相反（task_272 §4 遗留，task_276 只补注释不改行为）。 -->
            <textarea
              class="task-input"
              data-role="task-input"
              rows="3"
              maxlength="${MAX_TASK_PROMPT_LEN}"
              placeholder="要它做什么？一段话描述（Ctrl+Enter 派发）"
              hidden
            ></textarea>
            <div class="task-form-actions">
              <button type="button" class="action" data-action="task-submit">派发</button>
              <button type="button" class="action" data-action="task-cancel">取消</button>
            </div>
          </div>
        </div>
      `;

      if (!this._listenersBound) {
        this._listenersBound = true;

        // 行/按钮点击：data-action + data-unit 上的目录坐标 → HudCommand。
        // 表单动作（task-open/submit/cancel）是本地瞬时态，先拦截，不进命令构造。
        // 队列列表动作（task-queue-cancel / task-reassign，task_047）走命令端口，一并拦截分流。
        root.addEventListener('click', (ev: Event) => {
          const target = ev.target as HTMLElement | null;
          const host = target?.closest?.('[data-action]') as HTMLElement | null;
          const action = host?.getAttribute('data-action');
          if (!action || !host) return;
          switch (action) {
            case 'task-open':
              this.openTaskForm(host.getAttribute('data-character'));
              return;
            case 'task-target': {
              // 手动指定承接人（task_050）：点候选人卡 → 选中态切换 + 排队预计提示跟着换。
              const target = host.getAttribute('data-character');
              if (target && this._formCharacterId) {
                this._formTarget = target;
                this.renderAssignees();
              }
              return;
            }
            case 'task-target-auto':
              // 切回「自动（推荐）」（task_050）：清掉手动选择，提交时按推荐排序解析。
              if (this._formCharacterId) {
                this._formTarget = null;
                this.renderAssignees();
              }
              return;
            case 'task-submit':
              // 提交按模式分流（task_051）：单任务走 038 路径；流水线走预设/自定义构造。
              if (this._formMode === 'pipeline') this.submitPipelineForm();
              else this.submitTaskForm();
              return;
            case 'task-cancel':
              this.closeTaskForm();
              return;
            case 'form-mode-single':
              this.setFormMode('single');
              this.revealTaskForm();
              return;
            case 'form-mode-pipeline':
              this.setFormMode('pipeline');
              // 模式切换会改表单高度（实测 1440×900：单任务 488.5px → 流水线 566.8px），
              // 长出来的那截把「派发 / 取消」推出左栏下沿 —— 切完再送一次。
              this.revealTaskForm();
              return;
            case 'pipeline-preset': {
              // 预设选择（task_051）：选中态切换；'custom' = 自定义两站（另一套控件显形）。
              const presetId = host.getAttribute('data-preset');
              if (presetId) {
                this._formPresetId = presetId;
                this.renderPipelineFormSections();
                this.syncSubmitState();
              }
              return;
            }
            case 'task-queue-cancel': {
              // 排队取消（task_047）：按钮只对 queued 条目渲染；真被拒（相位恰好刚变）时
              // core 发 Notice 提示（running → 「先停止」/ 终态 → 「无需取消」），这里不重复分支。
              const cancelCommand = buildTaskCancelCommand(host.getAttribute('data-task'));
              if (cancelCommand && this._adapter) this._adapter.dispatch(cancelCommand);
              return;
            }
            case 'task-approve': {
              // 计划批准（task_049）：同 session 续执行的驱动在 core → app 事件链，
              // 这里只发命令。相位裁决在状态机（仅 awaiting）；真被拒时 core 发 Notice。
              const approveCommand = buildTaskApproveCommand(host.getAttribute('data-task'));
              if (approveCommand && this._adapter) this._adapter.dispatch(approveCommand);
              return;
            }
            case 'task-reject': {
              // 计划驳回（task_049）：failed(rejected) 收尾，计划留在库里存档。
              const rejectCommand = buildTaskRejectCommand(host.getAttribute('data-task'));
              if (rejectCommand && this._adapter) this._adapter.dispatch(rejectCommand);
              return;
            }
            case 'task-reassign': {
              // 失败重派（task_047）：同 prompt 派一条新任务（复用 buildTaskAssignCommand，
              // 不复用旧 id —— 重派是显式动作的新任务）。prompt 全文从模型取（摘要截断不作载荷）。
              const item = this.findTaskItem(host.getAttribute('data-task'));
              const reassignCommand = item ? buildTaskAssignCommand(this._formCharacterId ?? this.currentDetailCharacterId(), item.prompt) : null;
              if (reassignCommand && this._adapter) this._adapter.dispatch(reassignCommand);
              return;
            }
            case 'context-toggle': {
              // 角色级上下文注入开关（task_053）：按钮态 = 当前广播值，点击取反发命令。
              // 落库 / 广播都在 core（manager.updateContextEnabled），面板等签名回来重画。
              const characterId = host.getAttribute('data-character');
              const enabled = host.getAttribute('data-enabled') === '1';
              if (characterId && this._adapter) {
                this._adapter.dispatch({
                  type: 'character.contextEnabled.update',
                  characterId,
                  enabled: !enabled,
                });
              }
              return;
            }
            default:
              break;
          }
          const unitId = host.getAttribute('data-unit');
          if (!unitId) return;
          this.runAction(action as AgentPanelAction, unitId);
        });

        // Ctrl/Cmd + Enter 在 textarea 里直接派发（表单快捷提交，不占用全局键盘）。Shift+Enter 留给换行。
        const submitOnModifierEnter = (ev: Event): void => {
          const key = (ev as KeyboardEvent).key;
          const withModifier = (ev as KeyboardEvent).ctrlKey || (ev as KeyboardEvent).metaKey;
          if (withModifier && key === 'Enter') {
            ev.preventDefault();
            this.submitTaskForm();
          }
        };
        root.querySelector('[data-role="task-input"]')?.addEventListener('keydown', submitOnModifierEnter);
        // 合同三栏（单任务模式）的三个 textarea：同一快捷键、同一条提交路径。
        root.querySelectorAll('[data-role="contract-fields"] textarea').forEach((field) => {
          field.addEventListener('keydown', submitOnModifierEnter);
        });

        // 表单内容一变，「派发」能不能点就得跟着变（@since v3.9，task_148）。
        // why：派发按钮原先永远 enabled —— 空指令 / 流水线缺站时点下去**什么也不发生**
        //   （构造器返回 null，表单保持开着），用户以为按错了。禁用 + 写明缺什么才是治理。
        root.addEventListener('input', () => { this.syncSubmitState(); });
        root.addEventListener('change', () => { this.syncSubmitState(); });
      }
    }

    // —— 派任务表单（task_038）：本地瞬时态，开/关/提交三条路径 ——

    private openTaskForm(characterId: string | null): void {
      if (!characterId) return; // 没关联角色的单位没有任务可派（按钮也不会渲染）
      const detail = this._model.mode === 'single' ? this._model.detail : null;
      if (!detail) return;
      this._formUnitId = detail.id;
      this._formCharacterId = characterId;
      // 「交给谁」回缺省（自动）：上次表单的手动选择不跨表单存活（每次派发都是新决策）。
      this._formTarget = null;

      const root = this.shadowRoot;
      const form = root?.querySelector('[data-role="task-form"]') as HTMLElement | null;
      const name = root?.querySelector('[data-role="task-form-name"]') as HTMLElement | null;
      const input = root?.querySelector('[data-role="task-input"]') as HTMLTextAreaElement | null;
      const goal = root?.querySelector('[data-role="task-goal"]') as HTMLTextAreaElement | null;
      if (!form || !input || !goal) return;
      if (name) name.textContent = detail.name;
      input.value = '';
      this.clearContractFields();
      form.hidden = false;
      // 模式回缺省（task_051）：上次表单的模式/预设选择不跨表单存活（每次派发都是新决策）。
      this.setFormMode('single');
      // 派发按钮的可用态按**本次表单的当前内容**重算（@since v3.9，task_151 回归修复）。
      // why 必须显式调一次：setFormMode('single') 在「上一轮也是单任务」时走早退分支
      //   （不开新单、不重画列表），早退路径上 syncSubmitState 不会被调到 ——
      //   按钮会停在**上一轮**的禁用态：上一轮流水线会话禁用过，再开单任务表单时按钮
      //   仍是灰的，title 还挂着流水线的理由（跨会话脏状态，用户看不懂为什么点不动）。
      // 顺带补上单任务侧的治理缺口：空指令时按钮现在会正确地禁用（原先永远 enabled，
      //   点下去静默无反应 —— 正是「死按钮」本体）。
      this.syncSubmitState();
      // 先画列表（同步：拿着上一份统计快照立即有读数），再异步刷新统计（task_050 ⑤：
      // 打开时刷新即可，不做实时订阅 —— 回来后清签名重画一次，成功率/预计随之更新）。
      this.renderAssignees();
      this.refreshTaskStats();
      // 焦点落在合同第一栏「目标」：开表单即单任务模式，必填项就是它（task-input 此时隐藏）。
      goal.focus();
      this.revealTaskForm();
    }

    /**
     * 把派任务表单送进可视区（mission_1796740696927_17）。
     * why 只由用户动作的处理路径调：打开表单（openTaskForm 末尾）、表单开着时切模式
     *   （form-mode-single / form-mode-pipeline）—— 这两处都会改表单高度。
     *   表单在文档流里排在详情区**后面**、左栏自己会滚 —— 打开时不送的话 1440×900 下
     *   「派发 / 取消」落在首屏下沿之外（焦点滚动只保证第一栏「目标」可见），用户得自己在栏里
     *   再滚一下才看得到按钮。
     * why block: 'nearest'：只滚非滚不可的那一段（表单已经在可视区就一步不动）；栏 / 槽位各层
     *   滚动容器由浏览器一并处理，不在面板里另记一份滚动账。
     * 不传 behavior：保持缺省瞬时滚动 —— 任何动效档下都不平滑滚动，reduced-motion 口径自然成立。
     * typeof 守卫：jsdom 没实现 scrollIntoView（单测环境不滚屏，滚不了也不该炸）。
     * 通用 refresh()（状态广播）与候选人卡片重画永远不调它 —— 用户正在写目标时被拽走是事故。
     *   统计回来那次重画也不送：实测卡片文案在同一行内变长、表单高度不变（488.5px），按钮仍在视口内。
     *   选预设（pipeline-preset）也不送：实测「自定义两站」显形后表单（776.8px）比左栏可视高度（657px）
     *   还高，nearest 只能对齐顶边，按钮照样被栏裁掉；窄屏版式下左栏不限高，这一次滚动会冒到外层
     *   把整块 HUD 顶走 —— 送了没用还带副作用（取舍见 reports/weak-model/mission_agent_task_form_reveal.md）。
     * 只许离面板最近的滚动容器动：scrollIntoView 会沿祖先链一路往外滚，≤700px 版式下左栏不限高
     *   （main-screen-style.ts 的容器查询把它改成 `position: static; height: auto`），滚动量落到整块 HUD 的根
     *   （`.hud-root`，pointer-events: none —— 用户滚不回来）上，表单收起后也不会复位。实测在档角色 17 个时
     *   它被顶走 498px 并一直留着；所以更外层的容器送完一律夹回原位。
     */
    private revealTaskForm(): void {
      const form = this.shadowRoot?.querySelector<HTMLElement>('[data-role="task-form"]');
      if (!form || typeof form.scrollIntoView !== 'function') return;
      const outer: Array<{ node: HTMLElement; top: number; left: number }> = [];
      let ownerFound = false;
      for (const node of ancestorsFrom(this)) {
        if (!(node instanceof HTMLElement)) continue;
        if (!ownerFound) {
          if (isScrollContainer(getComputedStyle(node))) {
            ownerFound = true;
            continue;
          }
        }
        outer.push({ node, top: node.scrollTop, left: node.scrollLeft });
      }
      form.scrollIntoView({ block: 'nearest' });
      for (const { node, top, left } of outer) {
        if (node.scrollTop !== top) node.scrollTop = top;
        if (node.scrollLeft !== left) node.scrollLeft = left;
      }
    }

    /** 合同三栏的 textarea（agent-panel.ts 外壳里 `[data-role="contract-fields"]` 下的全部 textarea）。 */
    private contractFields(): HTMLTextAreaElement[] {
      return Array.from(this.shadowRoot?.querySelectorAll<HTMLTextAreaElement>('[data-role="contract-fields"] textarea') ?? []);
    }

    /** 清空合同三栏的草稿（与 task-input 的清理同口径：草稿只是本地瞬时态，不是任务真相）。 */
    private clearContractFields(): void {
      for (const field of this.contractFields()) field.value = '';
    }

    /**
     * 「派发」按钮的可用态（@since v3.9，task_148）：禁用 + 原因说明。
     *
     * why 必须要：派发按钮原先**永远 enabled**，而两条提交路径在构造不出命令时都
     *   静默 `return`（空指令 / 流水线缺站 / 预设没选）—— 用户点下去什么也不发生，
     *   表单还开着，像按错了键。这正是 r5 点名的「静默死按钮」的一种形态。
     * 治理口径：**禁用态 + title 写明缺什么**（不弹 toast —— 本面板没有 notify 口，
     *   加一个要动依赖注入口径；禁用 + 悬停说明是最小且可验证的治理）。
     */
    private syncSubmitState(): void {
      const button = this.shadowRoot?.querySelector<HTMLButtonElement>('button[data-action="task-submit"]');
      if (!button) return;
      const state = this.resolveSubmitState();
      button.disabled = !state.enabled;
      if (state.enabled) {
        button.removeAttribute('title');
      } else {
        button.setAttribute('title', state.reason);
      }
    }

    /**
     * 当前表单态能不能派发（口径与两条提交路径的构造器**同源**：
     * 单任务看指令是否为空，流水线看议题 + 预设/自定义站位是否齐）。
     * 返回 enabled=false 时 reason 写明**缺什么**（逐条列出，流水线缺项要具体到第几站）。
     */
    private resolveSubmitState(): { readonly enabled: boolean; readonly reason: string } {
      const root = this.shadowRoot;
      const input = root?.querySelector('[data-role="task-input"]') as HTMLTextAreaElement | null;
      if (this._formMode !== 'pipeline') {
        // 单任务 = 合同式派单：只看「目标」是否为空（位置 / 交付选填，未填由 buildContractTaskPrompt 补默认句）。
        const goal = (root?.querySelector<HTMLTextAreaElement>('[data-role="task-goal"]')?.value ?? '').trim();
        return goal.length === 0
          ? { enabled: false, reason: '先写目标：要它做成什么（空目标派不出去）' }
          : { enabled: true, reason: '' };
      }
      const issue = (input?.value ?? '').trim();
      if (issue.length === 0) return { enabled: false, reason: '先写清楚这次要解决的议题（流水线议题不能为空）' };
      if (this._formPresetId !== 'custom') return { enabled: true, reason: '' };
      const stations = Array.from(root?.querySelectorAll('[data-role="pipeline-station-character"]') ?? []);
      const templates = Array.from(root?.querySelectorAll('[data-role="pipeline-station-template"]') ?? []);
      const missing: string[] = [];
      for (let index = 0; index < CUSTOM_PIPELINE_STATIONS; index += 1) {
        const characterId = ((stations[index] as HTMLSelectElement | undefined)?.value ?? '').trim();
        const template = ((templates[index] as HTMLTextAreaElement | undefined)?.value ?? '').trim();
        if (characterId.length === 0) missing.push(`第 ${index + 1} 站未选角色`);
        if (template.length === 0) missing.push(`第 ${index + 1} 站指令模板为空`);
      }
      return missing.length === 0
        ? { enabled: true, reason: '' }
        : { enabled: false, reason: `自定义流水线还缺：${missing.join('；')}` };
    }

    private submitTaskForm(): void {
      const characterId = this._formCharacterId;
      if (!characterId || !this._adapter) return;
      const issueInput = this.shadowRoot?.querySelector('[data-role="task-input"]') as HTMLTextAreaElement | null;
      const valueOf = (role: string): string =>
        (this.shadowRoot?.querySelector<HTMLTextAreaElement>(`[data-role="${role}"]`)?.value ?? '');
      // prompt 按模式取源：单任务 = 合同三栏拼成的固定三段（buildContractTaskPrompt，空目标返回空串
      // ⇒ 下面的空指令分支不发）；流水线 = task-input 的值 —— task-input 上的 Ctrl+Enter 在两种模式下
      // 都走本方法（038 起的行为，流水线模式不变）。
      const prompt = this._formMode === 'pipeline'
        ? (issueInput?.value ?? '')
        : buildContractTaskPrompt({
            goal: valueOf('task-goal'),
            location: valueOf('task-location'),
            delivery: valueOf('task-delivery'),
          });
      // 承接人解析（task_050）：手动选择优先；自动 = 推荐排序第一位；两者都拿不到（无状态/
      // 无候选）退回表单角色（038 行为）。提交时重算而非复用上一次渲染的列表 ——
      // 签名闸可能刚拦掉一次广播，用旧排序会派给「上一帧的推荐人」。
      const assignees = recommendAssignees(this._state, this._taskStats);
      const target = this._formTarget ?? resolveAutoTarget(assignees, null) ?? characterId;
      const command = buildTaskAssignCommand(characterId, prompt, target);
      if (!command) return; // 空指令不发（表单保持开着，用户接着写）
      this._adapter.dispatch(command);
      this.closeTaskForm();
    }

    private closeTaskForm(): void {
      this._formUnitId = null;
      this._formCharacterId = null;
      this._formTarget = null;
      this._formMode = 'single';
      this._formPresetId = null;
      this._lastAssigneeSignature = null; // 下次开表单强制重画（清掉旧列表与提示）
      const root = this.shadowRoot;
      const form = root?.querySelector('[data-role="task-form"]') as HTMLElement | null;
      const input = root?.querySelector('[data-role="task-input"]') as HTMLTextAreaElement | null;
      if (form) form.hidden = true;
      if (input) input.value = '';
      // 合同三栏一并清掉：派发 / 取消后草稿即清空（不造第二份任务状态，重派走队列列表的 prompt 全文）。
      this.clearContractFields();
    }

    // —— 流水线模式（task_051）：模式切换 / 控件显隐 / 提交 ——

    /**
     * 两套输入的显隐互斥，只由 _formMode 决定（单任务 = 合同三栏；流水线 = task-input，它是议题、
     * `{{task}}` 的源文本）。独立成一个方法是因为 setFormMode 的早退分支也要收口：
     * closeTaskForm 把模式直接复位成 single 而不经过 setFormMode，再次开表单时走的就是早退分支。
     */
    private syncFormInputVisibility(): void {
      const root = this.shadowRoot;
      const pipelineMode = this._formMode === 'pipeline';
      const issue = root?.querySelector('[data-role="task-input"]') as HTMLTextAreaElement | null;
      const contract = root?.querySelector('[data-role="contract-fields"]') as HTMLElement | null;
      if (issue) {
        // 模式切换时议题语义不变（{{task}} 的源文本），textarea 草稿保留。
        issue.placeholder = pipelineMode ? '流水线议题：一段话描述要解决的问题（{{task}} 的源文本）' : '要它做什么？一段话描述（Ctrl+Enter 派发）';
        issue.hidden = !pipelineMode;
      }
      if (contract) contract.hidden = pipelineMode;
    }

    /**
     * 模式切换：单任务（038 的承接人列表）↔ 流水线（预设 + 自定义两站）。控件显隐互斥
     * 收口在这里，两套控件都常驻外壳（不随 body 重建 —— 草稿与选择不被广播冲掉）。
     */
    private setFormMode(mode: 'single' | 'pipeline'): void {
      // 早退分支（上一轮已是单任务）也要收口显隐：closeTaskForm 把模式直接复位成 single 而不经过这里。
      if (this._formMode === mode && mode === 'single') {
        this.syncFormInputVisibility();
        return;
      }
      this._formMode = mode;
      if (mode === 'single') this._formPresetId = null;
      if (mode === 'pipeline' && !this._formPresetId) this._formPresetId = PIPELINE_PRESETS[0]?.id ?? null;
      this.syncFormInputVisibility();
      this.renderPipelineFormSections();
      this.syncSubmitState();
    }

    /** 流水线控件显隐与内容（预设列表 / 自定义两站 / 单任务侧的承接人列表互斥）。 */
    private renderPipelineFormSections(): void {
      const root = this.shadowRoot;
      const assigneeList = root?.querySelector('[data-role="assignee-list"]') as HTMLElement | null;
      const presets = root?.querySelector('[data-role="pipeline-presets"]') as HTMLElement | null;
      const custom = root?.querySelector('[data-role="pipeline-custom"]') as HTMLElement | null;
      if (!presets || !custom) return;
      const pipelineMode = this._formMode === 'pipeline';
      if (assigneeList) assigneeList.hidden = pipelineMode;
      presets.hidden = !pipelineMode;
      custom.hidden = !(pipelineMode && this._formPresetId === 'custom');
      if (!pipelineMode) return;

      // 预设列表：3 个预设 + 自定义（常量驱动 —— 改 pipeline-catalog 的 PIPELINE_PRESETS 即生效）。
      presets.innerHTML = [
        ...PIPELINE_PRESETS.map(
          (preset) => `<button type="button" class="preset${this._formPresetId === preset.id ? ' selected' : ''}" data-action="pipeline-preset" data-preset="${preset.id}">
            <span class="preset-label">${escapeHtml(preset.label)}</span>
            <span class="preset-desc">${escapeHtml(preset.description)}</span>
          </button>`
        ),
        `<button type="button" class="preset${this._formPresetId === 'custom' ? ' selected' : ''}" data-action="pipeline-preset" data-preset="custom">
          <span class="preset-label">自定义两站</span>
          <span class="preset-desc">自选两个角色，各写一段指令模板</span>
        </button>`,
      ].join('');

      // 自定义两站：角色下拉（在档且有 agentKind 的角色）× 模板 textarea。打开时构建一次：
      // 站位选择不随广播重建（打字中的草稿不能被冲掉）；角色档案极少边角变化，取舍见
      // pipeline-catalog 文件头「不做实时推荐」注。
      if (custom.hidden) return;
      const characters = (this._state?.characters ?? []).filter(
        (character): character is CharacterView & { agentKind: AgentKind } => character.agentKind != null
      );
      const options = characters
        .map((character) => `<option value="${escapeHtml(character.id)}">${escapeHtml(character.name)}（${escapeHtml(agentKindLabel(character.agentKind ?? ''))}）</option>`)
        .join('');
      custom.innerHTML = Array.from({ length: CUSTOM_PIPELINE_STATIONS }, (_, index) => `
        <div class="station">
          <span class="station-head">第 ${index + 1} 站${index > 0 ? '（可用 {{prev_output}} 引上一站全文）' : ''}</span>
          <select class="station-select" data-role="pipeline-station-character" data-station="${index}">
            <option value="">选角色…</option>
            ${options}
          </select>
          <textarea class="station-input" data-role="pipeline-station-template" data-station="${index}" rows="2"
            placeholder="${index > 0 ? '指令模板，如：请校对：\n{{prev_output}}' : '指令模板，如：请实现：\n{{task}}'}"></textarea>
        </div>`).join('');
    }

    /** 流水线提交（task_051）：读表单态 → buildPipelineStartCommand → dispatch。 */
    private submitPipelineForm(): void {
      if (!this._adapter) return;
      const root = this.shadowRoot;
      const input = root?.querySelector('[data-role="task-input"]') as HTMLTextAreaElement | null;
      const stations = Array.from(root?.querySelectorAll('[data-role="pipeline-station-character"]') ?? []);
      const templates = Array.from(root?.querySelectorAll('[data-role="pipeline-station-template"]') ?? []);
      const custom = Array.from({ length: CUSTOM_PIPELINE_STATIONS }, (_, index) => ({
        characterId: (stations[index] as HTMLSelectElement | undefined)?.value || null,
        promptTemplate: (templates[index] as HTMLTextAreaElement | undefined)?.value ?? '',
      }));
      const form: PipelineFormInput = {
        presetId: this._formPresetId,
        custom,
        issue: input?.value ?? '',
      };
      const command = buildPipelineStartCommand(form);
      if (!command) return; // 构造不出来不发（表单保持开着：议题空 / 预设没选 / 自定义缺项）
      this._adapter.dispatch(command);
      this.closeTaskForm();
    }

    /**
     * 流水线卡片渲染（task_051）：feed 通知驱动（不进 refresh 的签名闸 —— 站态不在
     * WorldState 里，状态广播永远看不到它）。空快照隐藏容器；卡片 = 站序 + 相位徽标。
     */
    private renderPipelines(): void {
      const root = this.shadowRoot;
      const host = root?.querySelector('[data-role="pipelines"]') as HTMLElement | null;
      const feed = this._adapter?.pipelines;
      if (!host) return;
      const runs = feed?.snapshot() ?? null;
      if (!runs || runs.length === 0) {
        this._pipelineCards = [];
        host.hidden = true;
        host.innerHTML = '';
        return;
      }
      this._pipelineCards = runs.map((run) => buildPipelineCard(run));
      host.hidden = false;
      host.innerHTML = this._pipelineCards
        .map((card) => `<div class="pipeline-card" data-pipeline="${escapeHtml(card.id)}">
          <div class="pipeline-head">
            <span class="pipeline-name">${escapeHtml(card.name)}</span>
            <span class="pipeline-status" data-tone="${card.statusBadge.tone}">${escapeHtml(card.statusBadge.icon)} ${escapeHtml(card.statusBadge.label)}</span>
          </div>
          <div class="pipeline-stations">
            ${card.steps
              .map(
                (step) => `<div class="station-row">
                  <span class="station-index">${step.index + 1}</span>
                  <span class="station-title">${escapeHtml(step.title)}</span>
                  <span class="station-badge" data-tone="${step.badge.tone}">${escapeHtml(step.badge.icon)} ${escapeHtml(step.badge.label)}</span>
                </div>`
              )
              .join('')}
          </div>
        </div>`)
        .join('');
    }

    // —— 「交给谁」选择器（task_050）：候选人卡片 + 排队预计提示 ——

    /** 广播到达时的更新口（判重）：承接人签名变了才重建卡片，否则零成本直过。 */
    private updateAssignees(): void {
      const signature = this.assigneeSignature();
      if (signature === null || signature === this._lastAssigneeSignature) return;
      this._lastAssigneeSignature = signature;
      this.renderAssignees();
    }

    /** 承接人签名：全体角色的忙闲/档案/单位态（面板签名只看选中单位，这里必须看全体）。 */
    private assigneeSignature(): string | null {
      if (!this._state || !this._formCharacterId) return null;
      const state = this._state;
      return [
        state.characters.map((c) => `${c.id}:${c.name}:${c.agentKind ?? ''}`).join('|'),
        (state.tasks ?? []).map((t) => `${t.characterId}:${t.status}`).join('|'),
        state.units.map((u) => `${u.characterId ?? ''}:${u.status}`).join('|'),
      ].join('#');
    }

    /** 重建候选人卡片与排队提示（不含 textarea —— 那是外壳节点，重建会丢草稿）。 */
    private renderAssignees(): void {
      const root = this.shadowRoot;
      const list = root?.querySelector('[data-role="assignee-list"]') as HTMLElement | null;
      const hint = root?.querySelector('[data-role="queue-hint"]') as HTMLElement | null;
      if (!list || !this._state) return;
      const assignees = recommendAssignees(this._state, this._taskStats);
      list.innerHTML =
        assignees.length === 0
          ? '<div class="assignee-reason">暂无已绑定 agent 的角色，将派给当前角色</div>'
          : this.renderAssigneeCards(assignees);
      // 排队预计：目标（手动选中的 / 自动推荐解析出的）在忙才显示 —— 全忙自动模式必然命中；
      // 手动选中忙人同理（用户该知道这单要排多久）。空闲目标没什么可估，不占空间。
      const targetId = this.effectiveTargetId(assignees);
      const targetModel = assignees.find((candidate) => candidate.characterId === targetId) ?? null;
      const hintText = targetModel ? buildQueueEstimateHint(targetModel, this._taskStats) : null;
      if (hint) {
        hint.hidden = hintText === null;
        hint.textContent = hintText ?? '';
      }
      // 本方法被直接调用的三处（开表单 / 手动选择 / 统计到达）都不经过判重闸：
      // 自己把签名记上，避免下一广播多一次冗余重建。
      this._lastAssigneeSignature = this.assigneeSignature();
    }

    /** 当前生效目标：手动选择 ?? 自动推荐 ?? 表单角色（后两者在卡片渲染与提交解析共用）。 */
    private effectiveTargetId(assignees: readonly AssigneeModel[]): string | null {
      return this._formTarget ?? resolveAutoTarget(assignees, this._formCharacterId);
    }

    private renderAssigneeCards(assignees: readonly AssigneeModel[]): string {
      const auto = assignees[0];
      const autoCard = `<button type="button" class="assignee${this._formTarget === null ? ' selected' : ''}" data-action="task-target-auto">
          <span class="assignee-head">
            <span class="assignee-name">自动（推荐）</span>
          </span>
          <span class="assignee-reason">${auto ? `→ ${escapeHtml(auto.name)}：${escapeHtml(auto.reason)}` : '暂无候选，派给当前角色'}</span>
        </button>`;
      const cards = assignees.map(
        (candidate) => `<button type="button" class="assignee${this._formTarget === candidate.characterId ? ' selected' : ''}" data-action="task-target" data-character="${escapeHtml(candidate.characterId)}">
          <span class="assignee-head">
            ${candidate.recommended ? '<span class="assignee-reco">推荐</span>' : ''}
            <span class="assignee-name">${escapeHtml(candidate.name)}</span>
            <span class="assignee-kind">${escapeHtml(candidate.kindLabel)}</span>
            <span class="assignee-busy" data-busy="${candidate.idle ? 'idle' : 'busy'}">${candidate.idle ? '空闲' : `排队 ${candidate.activeCount}`}</span>
          </span>
          <span class="assignee-reason">${escapeHtml(candidate.reason)}</span>
        </button>`
      );
      return `${autoCard}${cards.join('')}`;
    }

    /** 历史统计刷新（task_050 ⑤）：打开时取一次；去重防叠加；失败静默降级（中性值/未知）。 */
    private refreshTaskStats(): void {
      const provider = this._adapter?.taskStats;
      if (!provider || this._statsRefreshing) return;
      this._statsRefreshing = true;
      void provider()
        .then((stats) => {
          this._taskStats = stats;
          // 统计不在忙闲签名里：清签名强制重画一次（成功率读数 / 排队预计要跟上）。
          this._lastAssigneeSignature = null;
          if (this._formCharacterId) this.updateAssignees();
        })
        .catch(() => {
          // 取不到统计不拦表单：旧快照继续用，没有就中性降级。
        })
        .finally(() => {
          this._statsRefreshing = false;
        });
    }

    // —— 队列列表（task_047）：条目检索与渲染 ——

    /** 当前单选详情关联的角色 id（重派载荷用；非单选 / 无角色为 null）。 */
    private currentDetailCharacterId(): string | null {
      const detail = this._model.mode === 'single' ? this._model.detail : null;
      return detail?.characterId ?? null;
    }

    /** 按任务 id 从最近一次渲染的模型里找列表条目（重派要拿 prompt 全文）。 */
    private findTaskItem(taskId: string | null): TaskQueueItemModel | null {
      if (!taskId) return null;
      const detail = this._model.mode === 'single' ? this._model.detail : null;
      return detail?.taskQueue.items.find((item) => item.id === taskId) ?? null;
    }

    private renderBody(): void {
      const root = this.shadowRoot;
      const box = root?.querySelector('[data-role="body"]');
      const summary = root?.querySelector('[data-role="summary"]');
      if (!box) return;
      if (summary) summary.textContent = this._model.summary;

      switch (this._model.mode) {
        case 'empty':
          // 空态走统一组件（@since v3.8，task_136）：图标位 + 一句话 + 可选动作，各面板同一套版式。
          box.innerHTML = `<${EMPTY_STATE_TAG} data-role="empty">在战场上点选单位，这里显示它的业务态</${EMPTY_STATE_TAG}>`;
          return;
        case 'single':
          box.innerHTML = this._model.detail ? this.renderDetail(this._model.detail) : '';
          return;
        /**
         * @deprecated 编组形态（多选列表）已标记废弃 —— 见 docs/deprecations/agent-panel-group-mode.md。
         *   本轮只加注释，不改逻辑、不删代码；真正下线见该文档「下线过程」。
         */
        case 'group':
          box.innerHTML = this.renderGroup();
          return;
      }
    }

    private renderDetail(detail: UnitDetailModel): string {
      const growth = detail.growth
        ? `${escapeHtml(detail.growth.name)} · Lv.${detail.growth.level} · EXP ${detail.growth.experience}`
        : '未关联角色';
      const mission = detail.mission
        ? `${escapeHtml(detail.mission.title)} · ${escapeHtml(detail.mission.phaseLabel)}`
        : '无在办任务';
      // 队列读数（task_038）：当前任务摘要（≤40 字）+ 排队数（如 +2）；没在办任务 = 空闲。
      const queue = detail.taskQueue.summary
        ? `${escapeHtml(detail.taskQueue.summary)}${
            detail.taskQueue.waiting > 0
              ? `<span class="queue-badge" data-role="queue-badge">+${detail.taskQueue.waiting}</span>`
              : ''
          }`
        : '空闲';
      // 队列完整列表（task_047）：在办全显 + 最近终态，每条带徽标与动作按钮。只要该角色
      // 有任务就渲染列表 —— queued 条目必须可见（否则取消按钮不可达），读数行只是速览。
      const taskList = detail.characterId && detail.taskQueue.items.length > 0
        ? `<div class="task-list" data-role="task-list">${detail.taskQueue.items
            .map((item) => this.renderTaskItem(item))
            .join('')}</div>`
        : '';
      // 审批卡（task_049）：awaiting_approval 任务才有 —— 计划全文 + 批准 / 驳回。
      // 放在队列列表之前：审批门占着执行位，它就是此刻关于这个角色最重要的一件事。
      const approvalCard = detail.approval ? this.renderTaskApproval(detail.approval) : '';
      // 派任务入口（task_038）：只给关联了角色的单位 —— task.assign 的载荷是 characterId。
      const assignButton = detail.characterId
        ? `<button type="button" class="action" data-action="task-open" data-unit="${escapeHtml(detail.id)}" data-character="${escapeHtml(detail.characterId)}">派任务</button>`
        : '';
      // 上下文注入开关钮（task_053）：只给关联了角色的单位（开关是角色级属性）。
      // 状态随 growth.contextEnabled（广播真相）；点击发 HudCommand，core 写状态 →
      // 签名含 contextEnabled → 重画（本地不存第二份真相，与队列按钮同一纪律）。
      const contextToggle = detail.growth
        ? `<button type="button" class="action" data-action="context-toggle" data-character="${escapeHtml(detail.growth.characterId)}" data-enabled="${detail.growth.contextEnabled ? '1' : '0'}">上下文：${detail.growth.contextEnabled ? '开' : '关'}</button>`
        : '';
      // 说明行（task_1796739400801_15）：与开关钮同一条件渲染，文字随当前开关态（文案是常量，不含用户输入）。
      const contextNote = detail.growth
        ? `<p class="context-note" data-role="context-note">${detail.growth.contextEnabled ? CONTEXT_NOTE_ON : CONTEXT_NOTE_OFF}</p>`
        : '';

      return `
        <div class="detail" data-role="detail" data-unit="${escapeHtml(detail.id)}" data-online="${detail.online ? 'true' : 'false'}">
          <div class="detail-head">
            <span class="unit-name" data-role="unit-name">${escapeHtml(detail.name)}</span>
            <span class="badge" data-role="status" data-status="${escapeHtml(detail.statusTone)}">${escapeHtml(detail.statusLabel)}</span>
            ${detail.online ? '' : '<span class="badge badge-offline" data-role="offline-badge">离线</span>'}
          </div>
          <dl class="facts">
            <div class="fact"><dt>任务</dt><dd data-role="mission">${mission}</dd></div>
            <div class="fact"><dt>成长</dt><dd data-role="growth">${growth}</dd></div>
            ${detail.characterId ? `<div class="fact"><dt>队列</dt><dd data-role="task-queue">${queue}</dd></div>` : ''}
          </dl>
          ${approvalCard}
          ${detail.characterId ? taskList : ''}
          ${this.renderCapabilities(detail)}
          <div class="actions">
            <button type="button" class="action" data-action="focus" data-unit="${escapeHtml(detail.id)}">聚焦</button>
            ${assignButton}
            ${contextToggle}
            <button type="button" class="action" data-action="remove" data-unit="${escapeHtml(detail.id)}">取消选择</button>
          </div>
          ${contextNote}
        </div>
      `;
    }

    /**
     * 审批卡（task_049）：计划全文（pre-wrap 不截断 —— 逐条核对才是审批）+ 批准 / 驳回。
     * 模型只在 awaiting 相位产生（resolveTaskApproval），所以这里不需要条件按钮 ——
     * 卡在 = 可裁决。批准后卡片随相位消失（签名已含队列条目 id:status）。
     */
    private renderTaskApproval(approval: TaskApprovalModel): string {
      return `
        <div class="approval-card" data-role="approval-card" data-task="${escapeHtml(approval.taskId)}">
          <div class="approval-head">计划待审批<span class="approval-summary">${escapeHtml(approval.summary)}</span></div>
          <pre class="approval-plan">${escapeHtml(approval.plan)}</pre>
          <div class="approval-actions">
            <button type="button" class="action" data-action="task-approve" data-task="${escapeHtml(approval.taskId)}">批准</button>
            <button type="button" class="action" data-action="task-reject" data-task="${escapeHtml(approval.taskId)}">驳回</button>
          </div>
        </div>
      `;
    }

    /**
     * 队列列表的一条（task_047）：徽标（相位语义色）+ 摘要（截断）+ 动作按钮。
     * 取消按钮仅 queued（running 不强杀 —— 点不到即提示，core 拒绝时另有 Notice）；
     * 重派按钮仅 failed（completed 已有产出、cancelled 是主动放弃，都无需重派入口）。
     */
    private renderTaskItem(item: TaskQueueItemModel): string {
      const cancel = item.canCancel
        ? `<button type="button" class="action" data-action="task-queue-cancel" data-task="${escapeHtml(item.id)}">取消</button>`
        : '';
      const reassign = item.canReassign
        ? `<button type="button" class="action" data-action="task-reassign" data-task="${escapeHtml(item.id)}">重派</button>`
        : '';
      return `
        <div class="task-item" data-task="${escapeHtml(item.id)}" data-status="${escapeHtml(item.status)}">
          <span class="task-badge" data-task-status="${escapeHtml(item.status)}">${escapeHtml(item.statusLabel)}</span>
          <span class="task-summary" title="${escapeHtml(item.prompt)}">${escapeHtml(item.summary)}</span>
          <span class="task-item-actions">${cancel}${reassign}</span>
        </div>
      `;
    }

    /**
     * 能力区：core 未给 capabilities 时显示「未评估 + 原因」（CAPABILITIES_UNEVALUATED_TEXT，
     * agent-catalog.ts）—— 运行时没有能力数据来源是常态，只写「未评估」等于零信息；
     * 绝不用 power / 等级 / 经验冒充六维。有 capabilities 时渲染不变。
     */
    private renderCapabilities(detail: UnitDetailModel): string {
      if (!detail.capabilities) {
        return `
          <div class="detail">
            <div class="section-name">能力</div>
            <div class="empty empty-note" data-role="capabilities" data-state="unevaluated">${CAPABILITIES_UNEVALUATED_TEXT}</div>
          </div>
        `;
      }
      const bars = detail.capabilities.bars.map((bar) => this.renderBar(bar)).join('');
      return `
        <div class="caps">
          <div class="section-name">能力 · <span data-role="cap-level">${escapeHtml(detail.capabilities.level)} ${detail.capabilities.overall}</span></div>
          <div class="bars" data-role="capabilities">${bars}</div>
        </div>
      `;
    }

    private renderBar(bar: CapabilityBar): string {
      return `
        <div class="bar" data-cap="${escapeHtml(bar.key)}">
          <span class="bar-label">${escapeHtml(bar.label)}</span>
          <span class="bar-track"><span class="bar-fill" style="width:${bar.value}%"></span></span>
          <span class="bar-value">${bar.value}</span>
        </div>
      `;
    }

    /**
     * 编组形态渲染（多选列表：每行 = 一个选中单位的最小读数 + 聚焦 / 取消选择）。
     *
     * @deprecated 【编组形态已标记废弃】—— 见 docs/deprecations/agent-panel-group-mode.md。
     *   取证：行内三个动作 core 都真实消费（unit.select set / unit.focus / unit.select toggle），
     *   但全是单单位级；core 侧没有与本形态对应的「编组」实体可闭环，面板也没有任何编组级操作
     *   ⇒ 整体判定「半截」。本轮只加注释，不改逻辑、不删代码。
     */
    private renderGroup(): string {
      const rows = this._model.rows.map((row) => this.renderRow(row)).join('');
      const overflow = this._model.overflow > 0
        ? `<div class="empty" data-role="overflow">还有 ${this._model.overflow} 个已选单位未列出</div>`
        : '';
      return `<div class="group" data-role="group">${rows}${overflow}</div>`;
    }

    /**
     * 编组形态的一行（唯一使用方：renderGroup）。
     *
     * @deprecated 随编组形态废弃 —— 见 docs/deprecations/agent-panel-group-mode.md。
     *   'inspect'（查看详情）是本形态专有动作，单选形态无对应控件。
     */
    private renderRow(row: UnitRowModel): string {
      // 行内读数只留在办任务标题；没有任务就不渲染这一段（不补占位文案）。
      const mission = row.missionTitle ? `<span class="row-meta">${escapeHtml(row.missionTitle)}</span>` : '';
      return `
        <div class="row" data-unit="${escapeHtml(row.id)}" data-online="${row.online ? 'true' : 'false'}">
          <button type="button" class="row-main" data-action="inspect" data-unit="${escapeHtml(row.id)}" title="查看详情">
            <span class="badge" data-status="${escapeHtml(row.statusTone)}">${escapeHtml(row.statusLabel)}</span>
            ${row.online ? '' : '<span class="badge badge-offline">离线</span>'}
            <span class="row-name">${escapeHtml(row.name)}</span>
            ${mission}
          </button>
          <button type="button" class="action" data-action="focus" data-unit="${escapeHtml(row.id)}">聚焦</button>
          <button type="button" class="action" data-action="remove" data-unit="${escapeHtml(row.id)}" title="从当前选择里去掉这个单位">取消选择</button>
        </div>
      `;
    }
  }

  customElements.define(AGENT_PANEL_TAG, AgentPanel);
  return AgentPanel as unknown as typeof HTMLElement;
}

/**
 * 挂载工厂：本仓库面板的统一装配口径（与 main-screen / command-panel 一致）——
 *   建元素、注入 adapter、挂进容器，返回 unmount 闭包。
 * 选它而不是让调用方自己 createElement，是为了把"注册 + 注入 + 退订"三件事收在一处。
 */
export function mountAgentPanel(deps: AgentPanelDeps, host: HTMLElement): () => void {
  defineAgentPanel();
  const element = document.createElement(AGENT_PANEL_TAG) as StratAgentPanelElement;
  element.adapter = deps;
  host.appendChild(element);
  // 移除元素会触发 disconnectedCallback → 退订，订阅随之释放。
  return () => { element.remove(); };
}