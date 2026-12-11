/**
 * 文件职责：任务确认面板 Web Component（`<strat-mission-confirm>`）—— 编组指派后的**待确认队列**，
 *   把 WorldState.missions 画成可点的清单（确认 / 拒绝），点击转成 HudCommand `mission.confirm`。
 *   来源：docs/REFACTOR_PLAN_V3.md §2 panels/ 层级 + §5 总线契约；
 *   语义提取自 src/stratix-project/ui/ZoneTaskConfirmPanel.vue（只读参考，未复制任何实现）。
 * 输入：注入的 HudBusAdapter（dispatch / subscribe 两个能力就够）；WorldState 快照。
 * 输出：Shadow DOM 面板；点击 → HudCommand(mission.confirm) → adapter.dispatch。
 * 禁止事项：
 *   1. import world/、phaser、vue、任何 UI 库 —— 铁律；
 *   2. 直接 import core/bus —— HUD 一律经注入的 adapter 发命令与订阅状态；
 *   3. 硬编码颜色 / 字体 / 边框 / 圆角 —— 视觉一律引用 --srf-* token；
 *   4. 在本地判断相位能否确认 —— 可确认与否是 core 的裁决（mission 状态机），
 *      面板只对 phase='pending' 的行渲染按钮；core 若判非法会回一条 Notice，两边不会各说一套；
 *   5. 泄漏监听器 —— disconnectedCallback 必须退订（perf 硬约束）。
 *
 * 渲染策略（perf，与 command-panel / agent-panel 同一口径）：core 每次状态变更都全量广播，
 *   面板用 missionConfirmSignature 判重，签名不变就跳过重渲染；外壳只在挂载时建一次。
 *   签名只由「任务相位 + 名单 + 相关单位名 + 正文/检查点/依赖相位」构成：
 *   无关单位改名不触发本面板重绘。
 *
 * @since v3.39（task_078）任务详情展示（本面板仍是现役的任务面板）：
 *   - 正文四段（需求 / 验收标准 / 交付物 / 约束）：**有则显示、无则隐藏**（连空段也不占位）；
 *   - 检查点历史：原生 <details> 折叠列表，倒序（最新在最上）；
 *   - 依赖状态行：每个依赖显示「短码 · 相位」，未满足用警示色、全部满足标就绪。
 *   ★ 依赖的"满足与否"**不在 HUD 判定**：直接用 core 的 resolveMissionDependencies
 *     （与 confirm 守门同一份口径）；面板只显示，不自己决定能不能确认（见禁止事项 4）。
 */

import type { MissionDependencyStatus } from '../../core/mission';
import { resolveMissionDependencies } from '../../core/mission';
import type {
  ConfirmDecision,
  MissionBrief,
  MissionCheckpoint,
  MissionPhase,
  UnitView,
  WorldState,
} from '../../core/types';
import type { HudBusAdapter } from '../bridge/bus-adapter';
// markdown 管线（@since v3.9，task_145）：brief 正文按 markdown 渲染（marked → DOMPurify → DOM）。
import { enhanceMarkdown, MARKDOWN_CLASS, MARKDOWN_CSS, renderMarkdown } from '../lib/markdown';
// 动效层（@since v3.8，task_138）：面板入场 + **签名瞬间（任务完成确认）** ——
//   行从「非 done」跃迁到 done 的那一次，行上播一次 scale/brightness 脉冲 + 对勾描边（360ms）。
import { MOTION_CLASS, MOTION_COMPONENT_CSS, installMotionTokens } from '../theme/motion-tokens';

export const MISSION_CONFIRM_TAG = 'strat-mission-confirm';

/** 面板需要的最小能力面：只要"发命令"与"订阅状态"，与 command-panel 同一约定。 */
export type MissionConfirmDeps = Pick<HudBusAdapter, 'dispatch' | 'subscribe'>;

/**
 * brief 的一段（@since v3.39，task_078）—— 结构化正文的展示单元。
 * 只有**有内容**的段才出现（空段直接不渲染，不占位）。
 */
export interface MissionBriefSection {
  readonly label: string;
  readonly text: string;
}

/** 单条任务的行模型。unitNames 已解析成人类可读名字（找不到单位时回落 id，不留空位）。 */
export interface MissionRow {
  readonly id: string;
  readonly title: string;
  readonly phase: MissionPhase;
  /** 参与单位名（顺序同 MissionView.unitIds）。 */
  readonly unitNames: readonly string[];
  /** 指派人数（= unitNames.length，面板按它显示"N 个单位"）。 */
  readonly unitCount: number;
  /** 是否可确认：仅 phase='pending'（待确认）可确认/拒绝，判定权在 core，这里只按契约相位过滤。 */
  readonly decidable: boolean;
  /**
   * @since v3.39（task_078）结构化正文分段（顺序即展示顺序）。空数组 = 这条任务没有正文。
   * why 不直接透传 MissionBrief：面板要的是"有序 + 有标题 + 无空段"的展示形状，
   * 归一在 HUD 侧做一次，渲染层就只管按数组画。
   */
  readonly briefSections: readonly MissionBriefSection[];
  /**
   * @since v3.39（task_078）检查点历史，**已倒序**（最新在最前）。
   * 倒序在模型里做而不是渲染时排：模型是唯一给测试与其它读方的口径。
   */
  readonly checkpoints: readonly MissionCheckpoint[];
  /**
   * @since v3.39（task_078）依赖明细 —— 直接用 core 的判定形状（resolveMissionDependencies）。
   * why 不在 HUD 另判一份"满足"：core 的 confirm 守门认的是 core 那份，两边各判各的必然漂移。
   */
  readonly dependencies: readonly MissionDependencyStatus[];
  /** @since v3.39（task_078）依赖是否已全部满足（true = 可确认）。 */
  readonly unlocked: boolean;
}

export interface MissionConfirmModel {
  /** 待确认队列（phase='pending'）：最新的排前面 —— 用户刚发起的那条最可能是他现在要决定的。 */
  readonly pending: readonly MissionRow[];
  /** 在办（confirmed / running），只展示不操作。 */
  readonly active: readonly MissionRow[];
  /** 其余任务（draft / done / cancelled），只读概览。 */
  readonly settled: readonly MissionRow[];
  readonly stats: {
    readonly pending: number;
    readonly active: number;
    readonly done: number;
  };
}

/** 相位的中文标签。词表与 types.ts 的 MissionPhase 一一对应（core 判相位，HUD 只负责念出来）。 */
export const PHASE_LABELS: Readonly<Record<MissionPhase, string>> = {
  draft: '待指派',
  pending: '待确认',
  confirmed: '已接单',
  running: '进行中',
  awaiting_review: '待复核',
  done: '已完成',
  cancelled: '已取消',
};

/** 名单里最多直接念出的单位名，超出用「等 N 个」收口（面板不做长列表，行高才稳定）。 */
export const MAX_ROW_UNIT_NAMES = 3;

/**
 * brief 四段的展示标签（@since v3.39，task_078）。顺序即展示顺序。
 * why 固定四段：契约（types.ts 的 MissionBrief）就这四段，面板不自由发挥字段名，
 * 免得"同一条任务在不同界面显示成不同的段落名"。
 */
const BRIEF_SECTION_LABELS: Readonly<Record<string, string>> = {
  requirements: '需求',
  acceptance: '验收标准',
  deliverables: '交付物',
  constraints: '约束',
};

/** brief 字段顺序（与契约 MissionBrief 一致）。 */
const BRIEF_FIELDS = ['requirements', 'acceptance', 'deliverables', 'constraints'] as const;

/**
 * brief → 有序的展示分段（@since v3.39，task_078）。
 * 空段直接丢掉：契约允许某段是空串，面板不该画出一个空标题占位置。
 */
export function buildBriefSections(
  brief: MissionBrief | undefined
): MissionBriefSection[] {
  if (!brief) return [];
  const sections: MissionBriefSection[] = [];
  for (const field of BRIEF_FIELDS) {
    const raw = brief[field];
    if (!raw) continue;
    const text = raw.trim();
    if (text.length === 0) continue;
    sections.push({ label: BRIEF_SECTION_LABELS[field] ?? field, text });
  }
  return sections;
}

/**
 * 检查点倒序（@since v3.39，task_078）—— 最新的在最上。
 * why 倒序：用户回看一条任务，问的是"最近发生了什么"，不是"最早发生了什么"。
 * 同一毫秒记的两条按**写入顺序**倒排（后写的在前）—— 那才是真实的新旧关系。
 */
export function sortCheckpointsDesc(
  checkpoints: readonly MissionCheckpoint[]
): MissionCheckpoint[] {
  return checkpoints
    .map((checkpoint, index) => ({ checkpoint, index }))
    .sort((a, b) => b.checkpoint.at - a.checkpoint.at || b.index - a.index)
    .map((entry) => entry.checkpoint);
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[c] as string);
}

function unitNameOf(units: readonly UnitView[], id: string): string {
  return units.find((unit) => unit.id === id)?.name ?? id;
}

/**
 * 依赖的相位标签（@since v3.39，task_078）：查不到依赖（历史被裁）时按"已收尾"念 ——
 * core 口径里"查不到 = 已满足"（见 core/mission 的 resolveMissionDependencies）。
 */
function depPhaseLabel(dep: MissionDependencyStatus): string {
  return dep.phase ? PHASE_LABELS[dep.phase] : '已收尾';
}

/**
 * 检查点时间格式化（@since v3.39，task_078）：`MM-DD HH:MM`。
 * why 不用 toLocaleString：输出随环境 locale 变，界面文案与测试断言都不该跟着机器变。
 */
export function formatCheckpointTime(at: number): string {
  const date = new Date(at);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 正文区块（@since v3.39，task_078）：有内容才画，没内容连容器都不出现。
 * @since v3.9（task_145）：brief 正文按 markdown 渲染（marked → DOMPurify → DOM）——
 *   mission brief 是 agent 写的规格文本，常带列表 / 引用 / 行内 code。
 */
function renderBrief(sections: readonly MissionBriefSection[]): string {
  if (sections.length === 0) return '';
  const items = sections
    .map(
      (section) => `
        <div class="brief-item" data-brief="${escapeHtml(section.label)}">
          <span class="brief-label">${escapeHtml(section.label)}</span>
          <div class="brief-text ${MARKDOWN_CLASS}">${renderMarkdown(section.text)}</div>
        </div>`,
    )
    .join('');
  return `<div class="brief" data-role="brief">${items}</div>`;
}

/**
 * 依赖状态行（@since v3.39，task_078）：每个依赖显示「短码 · 相位」，
 * 未满足用警示色、全部满足标就绪。
 * why 不在这里判断"能不能确认"：那是 core 的裁决（面板禁止事项 4）——
 * 这里只把 core 判出来的依赖状态**如实显示**，点确认被 core 拒绝时由 Notice 说清还差哪几个。
 */
function renderDependencies(row: MissionRow): string {
  if (row.dependencies.length === 0) return '';
  const deps = row.dependencies
    .map(
      (dep) =>
        `<span class="dep" data-dep="${escapeHtml(dep.id)}" data-satisfied="${dep.satisfied}">${escapeHtml(dep.shortId)} · ${escapeHtml(depPhaseLabel(dep))}</span>`,
    )
    .join('');
  const summary = row.unlocked ? '已就绪' : '未满足';
  return `
    <div class="deps" data-role="deps" data-state="${row.unlocked ? 'ready' : 'warn'}">
      <span class="deps-label">依赖</span>
      ${deps}
      <span class="deps-summary">${escapeHtml(summary)}</span>
    </div>`;
}

/**
 * 检查点历史（@since v3.39，task_078）：原生 <details> 折叠（零 JS、零监听器泄漏风险），
 * 列表已倒序（最新在最上）。
 */
function renderCheckpoints(checkpoints: readonly MissionCheckpoint[]): string {
  if (checkpoints.length === 0) return '';
  const items = checkpoints
    .map(
      (checkpoint) => `
        <li class="checkpoint" data-at="${checkpoint.at}">
          <span class="checkpoint-time">${escapeHtml(formatCheckpointTime(checkpoint.at))}</span>
          <span class="checkpoint-note">${escapeHtml(checkpoint.note)}</span>
        </li>`,
    )
    .join('');
  return `
    <details class="checkpoints" data-role="checkpoints">
      <summary>检查点（${checkpoints.length}）</summary>
      <ol class="checkpoint-list">${items}</ol>
    </details>`;
}

/**
 * WorldState → 行模型（纯函数，可脱离 DOM 单测）。
 * why 分组而不是按相位列一堆小节：用户在这个面板里只做一个决定 —— 「这条要不要接」，
 * 所以待确认的排在最上面且带按钮，其余（待指派 / 在办 / 已收尾）退成只读概览。
 */
export function resolveMissionConfirm(state: WorldState | null): MissionConfirmModel {
  const units = state?.units ?? [];
  const missions = state?.missions ?? [];

  const rows: MissionRow[] = missions.map((mission) => {
    // 依赖明细用 core 的判定（resolveMissionDependencies）—— 与 confirm 守门同一份口径。
    const dependencies = resolveMissionDependencies(mission, missions);
    return {
      id: mission.id,
      title: mission.title,
      phase: mission.phase,
      unitNames: mission.unitIds.map((id) => unitNameOf(units, id)),
      unitCount: mission.unitIds.length,
      decidable: mission.phase === 'pending',
      briefSections: buildBriefSections(mission.brief),
      checkpoints: sortCheckpointsDesc(mission.checkpoints ?? []),
      dependencies,
      unlocked: dependencies.every((dep) => dep.satisfied),
    };
  });

  const pending = rows.filter((row) => row.decidable);
  const active = rows.filter((row) => row.phase === 'confirmed' || row.phase === 'running');
  const activeIds = new Set(active.map((row) => row.id));
  const pendingIds = new Set(pending.map((row) => row.id));

  return {
    pending: pending.slice().reverse(),
    active,
    settled: rows.filter((row) => !pendingIds.has(row.id) && !activeIds.has(row.id)),
    stats: {
      pending: pending.length,
      active: active.length,
      done: rows.filter((row) => row.phase === 'done').length,
    },
  };
}

/**
 * 渲染判重签名（O(任务 + 名单单位 + 依赖)，纯字符串拼接）。
 * 只包含影响本面板显示的东西：任务 id/相位/名单 + 这些单位的**显示名**，
 * 以及（@since v3.39，task_078）正文 / 检查点 / **依赖的相位**。
 *
 * why 依赖相位要进签名：依赖行上写的是"前置还在进行中"，前置一收尾这行就得改颜色 ——
 * 若不进签名，面板会留着过期的警示色（用户看到的是假的阻塞状态）。
 */
export function missionConfirmSignature(state: WorldState | null): string {
  if (!state) return '';
  const names = new Map(state.units.map((unit) => [unit.id, unit.name]));
  const phases = new Map(state.missions.map((mission) => [mission.id, mission.phase]));
  return state.missions
    .map((mission) => {
      const brief = mission.brief
        ? BRIEF_FIELDS.map((field) => `${field}=${mission.brief?.[field] ?? ''}`).join(';')
        : '';
      const checkpoints = mission.checkpoints ?? [];
      const last = checkpoints[checkpoints.length - 1];
      const deps = (mission.dependsOn ?? [])
        .map((depId) => `${depId}@${phases.get(depId) ?? '-'}`)
        .join(',');
      return [
        mission.id,
        mission.phase,
        mission.unitIds.join(','),
        brief,
        `${checkpoints.length}:${last?.at ?? ''}:${last?.note ?? ''}`,
        deps,
      ].join(':');
    })
    .concat(
      Array.from(
        new Set(
          state.missions.flatMap((mission) =>
            mission.unitIds.map((id) => `${id}=${names.get(id) ?? id}`),
          ),
        ),
      ),
    )
    .join('|');
}

/** 自定义元素的对外形状（测试与挂载方按它断言）。 */
export interface StratMissionConfirmElement extends HTMLElement {
  /** 注入的适配器；在 connected 之前或之后设置都生效。 */
  adapter: MissionConfirmDeps | null;
  /** 强制重算重渲染。 */
  refresh(): void;
  /** 当前渲染出的待确认任务 id（按渲染顺序，最近的在前）。 */
  readonly pendingMissionIds: readonly string[];
  /** 最近一次派生出的视图模型。 */
  readonly model: MissionConfirmModel;
  /** 最近一次收到的 WorldState。 */
  readonly lastState: WorldState | null;
}

/** 工厂：注册 `<strat-mission-confirm>`。幂等（与 defineCommandPanel 同一约定）。 */
export function defineMissionConfirm(): typeof HTMLElement {
  if (customElements.get(MISSION_CONFIRM_TAG)) {
    return customElements.get(MISSION_CONFIRM_TAG) as unknown as typeof HTMLElement;
  }

  class MissionConfirm extends HTMLElement implements StratMissionConfirmElement {
    private _adapter: MissionConfirmDeps | null = null;
    private _state: WorldState | null = null;
    private _model: MissionConfirmModel = {
      pending: [],
      active: [],
      settled: [],
      stats: { pending: 0, active: 0, done: 0 },
    };
    private _lastSignature: string | null = null;
    /** 每个任务上一轮的相位（判定「刚刚完成」的依据，@since v3.8，task_138）。 */
    private _phases = new Map<string, string>();
    /** 本轮需要播确认动效的任务 id（一次性，渲染后清空）。 */
    private _celebrating = new Set<string>();
    /** 本轮需要播入场动效的任务 id（@since v3.9，task_148；一次性，渲染后清空）。 */
    private _arriving = new Set<string>();
    private _unsubscribe: (() => void) | null = null;
    private _listenersBound = false;

    get adapter(): MissionConfirmDeps | null { return this._adapter; }
    set adapter(value: MissionConfirmDeps | null) {
      this._adapter = value;
      this.bindAdapter();
      this.refresh();
    }

    get model(): MissionConfirmModel { return this._model; }
    get lastState(): WorldState | null { return this._state; }
    get pendingMissionIds(): readonly string[] { return this._model.pending.map((row) => row.id); }

    connectedCallback(): void {
      if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
      // 动效 token 注入文档根（幂等）——本面板用的 --srf-motion-* 与其他组件同源。
      installMotionTokens();
      this.renderChrome();
      // 清签名强制首绘：挂载前 adapter setter 那次 refresh 已记下签名，而那时还没有列表可画
      this._lastSignature = null;
      this.bindAdapter();
      this.refresh();
    }

    disconnectedCallback(): void {
      this.releaseAdapter();
      this._lastSignature = null;
    }

    refresh(): void {
      const signature = missionConfirmSignature(this._state);
      if (signature === this._lastSignature) return;
      this._lastSignature = signature;
      this._model = resolveMissionConfirm(this._state);
      this.detectCompletions();
      this.renderRows();
    }

    /**
     * 找出「本次刷新里刚刚变成 done」的任务（@since v3.8，task_138）—— 签名瞬间的触发判定。
     *
     * why 要单独判「刚刚」而不是「当前是 done」：
     *   面板每次状态变化都整块重画 HTML —— 若按「当前是 done」挂确认类，
     *   确认动效会被无限重放（每次重画都从 0% 弹一次），用户看到的是一行在发抖。
     *   只有**相位发生跃迁的那一次**（非 done → done）才是「完成瞬间」。
     *
     * @since v3.9（task_148）同法判定「刚刚到达」的任务（此前不在 pending → 现在 pending）：
     *   新任务单进面板时给一次入场落位 —— 任务单的存在感不能靠「它在那儿」，
     *   得靠「它刚来的时候被看见」。
     */
    private detectCompletions(): void {
      const previous = this._phases;
      const next = new Map<string, string>();
      const justDone: string[] = [];
      const justArrived: string[] = [];
      for (const mission of this._state?.missions ?? []) {
        next.set(mission.id, mission.phase);
        const before = previous.get(mission.id);
        if (mission.phase === 'done' && before !== undefined && before !== 'done') {
          justDone.push(mission.id);
        }
        // 新到达：之前不在待确认队列（或压根没见过这条），现在在。
        if (mission.phase === 'pending' && before !== 'pending') {
          justArrived.push(mission.id);
        }
      }
      this._phases = next;
      this._celebrating = new Set(justDone);
      this._arriving = new Set(justArrived);
    }

    // —— 订阅生命周期 ——
    private bindAdapter(): void {
      if (!this.isConnected || !this._adapter || this._unsubscribe) return;
      this._unsubscribe = this._adapter.subscribe((state) => {
        this._state = state;
        this.refresh();
      });
    }

    private releaseAdapter(): void {
      if (!this._unsubscribe) return;
      this._unsubscribe();
      this._unsubscribe = null;
    }

    /**
     * 确认 / 拒绝 → HudCommand(mission.confirm)。
     * 一次点击只发一条命令，面板不改任何本地状态：行还在不在、变成什么相位，全等 core 回广播
     * （本地乐观更新会让"点了没反应"变得不可排查，而 core 判非法时还会回 Notice）。
     */
    private decide(missionId: string, decision: ConfirmDecision): void {
      if (!this._adapter) return;
      this._adapter.dispatch({ type: 'mission.confirm', missionId, decision });
    }

    // —— 渲染 ——
    private renderChrome(): void {
      const root = this.shadowRoot;
      if (!root) return;

      root.innerHTML = `
        <style>
          ${MOTION_COMPONENT_CSS}
          :host { all: initial; }
          .panel {
            display: grid;
            gap: var(--srf-spacing-md);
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
          }
          .head, .row-head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--srf-spacing-sm); }
          .title { font-size: var(--srf-font-size-lg); font-weight: var(--srf-font-weight-semibold); }
          .stats { display: flex; gap: var(--srf-spacing-sm); color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); }
          .list, .group { display: grid; gap: var(--srf-spacing-sm); }
          .group-name { color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); font-weight: var(--srf-font-weight-semibold); letter-spacing: 0.04em; }
          .row {
            display: grid;
            gap: var(--srf-spacing-xs);
            padding: var(--srf-spacing-sm);
            background: var(--srf-panel-elevated);
            border: var(--srf-border-width) solid var(--srf-border);
            border-radius: var(--srf-radius);
          }
          .row[data-phase="pending"] { border-left: var(--srf-spacing-xxs) solid var(--srf-warn); }
          /* 签名瞬间的对勾（@since v3.8，task_138）：完成那一行亮一个勾 —— */
          .row-check {
            flex: none;
            display: inline-flex;
            width: 13px;
            height: 13px;
            color: var(--srf-success);
            align-self: center;
          }
          .row-check svg { width: 100%; height: 100%; display: block; }
          .row-check path {
            fill: none;
            stroke: currentColor;
            stroke-width: 2;
            stroke-linecap: round;
            stroke-linejoin: round;
          }
          .row-title { font-weight: var(--srf-font-weight-semibold); }
          .phase {
            padding: var(--srf-spacing-xxs) var(--srf-spacing-xs);
            border: var(--srf-border-width) solid var(--srf-border);
            border-radius: var(--srf-radius-pill);
            color: var(--srf-text-muted);
            font-size: var(--srf-font-size-xs);
            white-space: nowrap;
          }
          .phase[data-phase="pending"] { color: var(--srf-warn); border-color: var(--srf-warn); }
          .phase[data-phase="running"], .phase[data-phase="confirmed"] { color: var(--srf-accent); border-color: var(--srf-accent); }
          .phase[data-phase="done"] { color: var(--srf-success); border-color: var(--srf-success); }
          .phase[data-phase="cancelled"] { color: var(--srf-danger); border-color: var(--srf-danger); }
          .units { color: var(--srf-text-muted); font-size: var(--srf-font-size-sm); }
          /* —— 正文 / 依赖 / 检查点（@since v3.39）：信息密度优先，克制不加动画 —— */
          .brief { display: grid; gap: var(--srf-spacing-xxs); }
          .brief-item { display: grid; grid-template-columns: 4.5em 1fr; gap: var(--srf-spacing-xs); font-size: var(--srf-font-size-sm); }
          .brief-label { color: var(--srf-text-muted); }
          /* @since v3.9（task_145）：brief 正文是 markdown 内容 —— 容器不再自己 pre-wrap
             （块级结构的块间换行会变成多余空行），段内换行由 .md-content p 负责。 */
          .brief-text { color: var(--srf-text); white-space: normal; overflow-wrap: anywhere; }
          .deps { display: flex; flex-wrap: wrap; align-items: center; gap: var(--srf-spacing-xs); font-size: var(--srf-font-size-sm); }
          .deps[data-state="warn"] { color: var(--srf-warn); }
          .deps[data-state="ready"] { color: var(--srf-success); }
          .deps-label { color: var(--srf-text-muted); }
          .dep {
            padding: 0 var(--srf-spacing-xs);
            border: var(--srf-border-width) solid var(--srf-border);
            border-radius: var(--srf-radius-pill);
            white-space: nowrap;
          }
          .dep[data-satisfied="false"] { border-color: var(--srf-warn); }
          .checkpoints { font-size: var(--srf-font-size-sm); color: var(--srf-text-muted); }
          .checkpoints > summary { cursor: pointer; }
          .checkpoint-list { display: grid; gap: var(--srf-spacing-xxs); margin: var(--srf-spacing-xs) 0 0; padding-left: 1.2em; }
          .checkpoint { display: grid; grid-template-columns: 7em 1fr; gap: var(--srf-spacing-xs); }
          .checkpoint-time { font-family: var(--srf-font-mono); font-size: var(--srf-font-size-xs); }
          .checkpoint-note { color: var(--srf-text); white-space: pre-wrap; overflow-wrap: anywhere; }
          .actions { display: flex; gap: var(--srf-spacing-sm); margin-top: var(--srf-spacing-xs); }
          button.decision {
            padding: var(--srf-spacing-xs) var(--srf-spacing-md);
            background: transparent;
            color: var(--srf-text);
            border: var(--srf-border-width) solid var(--srf-border-strong);
            border-radius: var(--srf-radius);
            font-family: var(--srf-font-ui);
            font-size: var(--srf-font-size-sm);
            cursor: pointer;
            transition: color var(--srf-motion-hover), background var(--srf-motion-hover), border-color var(--srf-motion-hover);
          }
          button.decision:hover { background: var(--srf-panel); border-color: var(--srf-accent); }
          button.decision:active { background: var(--srf-panel-elevated); }
          button.decision:focus-visible { outline: var(--srf-border-width) solid var(--srf-accent); outline-offset: var(--srf-spacing-xxs); }
          button.decision[data-decision="accept"] { color: var(--srf-success); border-color: var(--srf-success); }
          button.decision[data-decision="reject"] { color: var(--srf-danger); border-color: var(--srf-danger); }
          ${MARKDOWN_CSS}
          .empty { color: var(--srf-text-muted); font-size: var(--srf-font-size-sm); padding: var(--srf-spacing-lg); text-align: center; border: var(--srf-border-width) dashed var(--srf-border); border-radius: var(--srf-radius); }
        </style>
        <div class="panel ${MOTION_CLASS.enter}" part="panel">
          <div class="head">
            <span class="title">任务确认</span>
            <span class="stats" data-role="stats"></span>
          </div>
          <div class="list" data-role="rows"></div>
        </div>
      `;

      if (!this._listenersBound) {
        this._listenersBound = true;
        // 事件委托绑在外壳上：行是重建的，绑在每行上会随重渲染反复泄漏（perf 硬约束）
        root.addEventListener('click', (ev: Event) => {
          const target = ev.target as HTMLElement | null;
          const button = target?.closest?.('button[data-mission][data-decision]') as HTMLElement | null;
          const missionId = button?.getAttribute('data-mission');
          const decision = button?.getAttribute('data-decision');
          if (!missionId || (decision !== 'accept' && decision !== 'reject')) return;
          this.decide(missionId, decision);
        });
      }
    }

    private renderRows(): void {
      const root = this.shadowRoot;
      const box = root?.querySelector('[data-role="rows"]');
      if (!root || !box) return;

      const stats = root.querySelector('[data-role="stats"]');
      if (stats) {
        stats.textContent = `待确认 ${this._model.stats.pending} · 在办 ${this._model.stats.active} · 已完成 ${this._model.stats.done}`;
      }

      // 在办 + 已收尾的任务一并列出来：确认完还该看得见"活儿真接了"，否则用户无从判断有没有点错。
      const others: MissionRow[] = [...this._model.active, ...this._model.settled];

      if (this._model.pending.length === 0 && others.length === 0) {
        box.innerHTML = `<div class="empty" data-role="empty">暂无任务。在命令面板发起任务后会出现在这里。</div>`;
        this._celebrating.clear();
        this._arriving.clear();
        return;
      }

      const sections: string[] = [];
      if (this._model.pending.length > 0) {
        sections.push(
          `<div class="group" data-group="pending">
             <div class="group-name">待确认</div>
             ${this._model.pending.map((row) => this.renderRow(row, true)).join('')}
           </div>`,
        );
      }
      if (others.length > 0) {
        sections.push(
          `<div class="group" data-group="history">
             <div class="group-name">其他任务</div>
             ${others.map((row) => this.renderRow(row, false)).join('')}
           </div>`,
        );
      }
      box.innerHTML = sections.join('');
      // markdown 增强（代码块外框 / 语言标签 / 复制按钮）—— 必须在 innerHTML 之后。
      enhanceMarkdown(box);
      // 确认动效只在本轮渲染里生效（一次性）：下一轮重画不再重放。
      this._celebrating.clear();
      // 入场动效同理（一次性）：下一轮重画不再重放（否则新任务单会一直抖）。
      this._arriving.clear();
    }

    private renderRow(row: MissionRow, withActions: boolean): string {
      const names = row.unitNames.slice(0, MAX_ROW_UNIT_NAMES).join('、');
      const overflow = row.unitCount > MAX_ROW_UNIT_NAMES ? ` 等 ${row.unitCount} 个单位` : '';
      const units = row.unitCount > 0 ? `${names}${overflow}` : '未指派单位';
      const actions = withActions
        ? `
          <div class="actions">
            <button type="button" class="decision" data-mission="${escapeHtml(row.id)}" data-decision="accept">确认</button>
            <button type="button" class="decision" data-mission="${escapeHtml(row.id)}" data-decision="reject">拒绝</button>
          </div>`
        : '';
      // 签名瞬间（@since v3.8，task_138）：这一行刚刚完成 → 一次性脉冲 + 对勾描边（360ms）。
      // why 只在「刚刚」挂：面板整块重画，每次重画都弹 = 一行在发抖（见 detectCompletions）。
      const celebrating = this._celebrating.has(row.id);
      // 入场（@since v3.9，task_148）：新任务单进面板时落位一次 —— 走既有入场动效 token。
      const arriving = this._arriving.has(row.id);
      const confirmMark = celebrating
        ? `<span class="row-check" aria-hidden="true">
             <svg viewBox="0 0 16 16" focusable="false"><path class="${MOTION_CLASS.check}" d="M3 8.5 L6.5 12 L13 4.5"></path></svg>
           </span>`
        : '';
      return `
        <div class="row${celebrating ? ` ${MOTION_CLASS.confirm}` : ''}${arriving ? ` ${MOTION_CLASS.enter}` : ''}" data-mission-row="${escapeHtml(row.id)}" data-phase="${escapeHtml(row.phase)}" data-locked="${row.unlocked ? 'false' : 'true'}"${celebrating ? ' data-confirmed="true"' : ''}${arriving ? ' data-arriving="true"' : ''}>
          <div class="row-head">
            <span class="row-title">${escapeHtml(row.title)}</span>
            ${confirmMark}
            <span class="phase" data-phase="${escapeHtml(row.phase)}">${escapeHtml(PHASE_LABELS[row.phase])}</span>
          </div>
          <div class="units">${escapeHtml(units)}</div>
          ${renderBrief(row.briefSections)}
          ${renderDependencies(row)}
          ${renderCheckpoints(row.checkpoints)}
          ${actions}
        </div>
      `;
    }
  }

  customElements.define(MISSION_CONFIRM_TAG, MissionConfirm);
  return MissionConfirm as unknown as typeof HTMLElement;
}

/**
 * 挂载工厂：本仓库面板的统一装配口径（与 command-panel / agent-panel 一致）——
 *   建元素、注入 adapter、挂进容器，返回 unmount 闭包。
 */
export function mountMissionConfirm(deps: MissionConfirmDeps, host: HTMLElement): () => void {
  defineMissionConfirm();
  const element = document.createElement(MISSION_CONFIRM_TAG) as StratMissionConfirmElement;
  element.adapter = deps;
  host.appendChild(element);
  // 移除元素会触发 disconnectedCallback → 退订，订阅随之释放。
  return () => { element.remove(); };
}