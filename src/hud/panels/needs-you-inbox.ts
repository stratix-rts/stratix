/**
 * 文件职责：**「需要你」收件箱组件本体**（@since task_1796779378078_5，编组任务 mission_1796770596007_7 的 S3b-1 切片）
 *   —— 两个自定义元素 + 一个挂载函数，把收件箱画成「一颗芯片 + 一块面板」。**只读**：不派任何 HudCommand。
 *   - `<strat-needs-you-chip>`：「需要你」+ 计数徽标；点它只派一个冒泡的 `needs-you-toggle`。
 *   - `<strat-needs-you-inbox>`：`<section role="region" aria-label="需要你">`，自上而下是标题行 / 类别计数 /
 *     条目列表（或空态）/ 脚注。面板里的按钮只有「收起」与「详情」两种。
 *   - `mountNeedsYouInbox(deps, hosts)`：装配。依赖面里**没有 dispatch**（类型上就没有，防后来者往里塞命令）。
 * 输入：注入的读口 read（按副本 id 读一份收件箱）+ subscribe（世界态广播，只用来判断该不该重读）。
 * 输出：Shadow DOM；对外只派 DOM 事件（needs-you-toggle / needs-you-close）。
 * 禁止事项：
 *   1. import world/、app/、gateway、core/bus —— 铁律（HUD 只认识 core 的类型与注入的端口）；
 *   2. 产生 HudCommand、渲染 `<a>` 或「处理」按钮 —— 这里只告诉人「该用哪条工具」，执行在别处；
 *   3. 自动展开 —— 面板默认收起，只有人点芯片才开；
 *   4. 硬编码颜色 / 字体 / 边框 / 圆角 —— 视觉一律引用 --srf-* token；
 *   5. 给面板写底色 —— 主屏作用域里 --srf-panel 是带透明度的 overlay 版，底色由宿主槽位给；
 *   6. 泄漏 —— unmount 退订、清定时器、移除元素。
 *
 * 读的节奏（挂载函数）：
 *   - 挂载即读一次（芯片要显示数量）；每次打开都读一次（不受最小间隔约束，但同一时刻只允许一个读在飞）。
 *   - 广播触发的重读：tasks / missions 的引用跟上一次读时记下的比，没变不读；变了才读，且最小间隔
 *     NEEDS_YOU_READ_MIN_INTERVAL_MS —— 间隔内只记一笔「待读」并保证有一个到点的定时器。
 *   - 副本 id 变了：不受最小间隔约束，立刻读；在飞的那次若是旧副本的，结果作废。
 *   - 读失败：视图切到 error（保留上一次成功的数据），芯片显示 `?`，不抛。
 *
 * 本单（S3b-1）只交组件本体、不挂进主屏；挂载与读口接线在 S3b-2（screens/main-screen-panels.ts +
 *   app/main/needs-you-port.ts），真浏览器 A/B 由父会话在合并前做。
 */

import { DEFAULT_INSTANCE_ID } from '../../core/types';
import type { WorldState } from '../../core/types';
import { defineEmptyState, EMPTY_STATE_TAG } from '../components/empty-state/empty-state';
import { MOTION_REDUCED_CSS } from '../theme/motion-tokens';

import {
  buildNeedsYouError,
  buildNeedsYouViewModel,
  NEEDS_YOU_BLOCKED_KIND_LABELS,
  NEEDS_YOU_SHAPE_ERROR_MESSAGE,
  NEEDS_YOU_UNKNOWN_GROUP_LABEL,
  type NeedsYouInboxData,
  type NeedsYouItemView,
  type NeedsYouReadPort,
  type NeedsYouViewModel,
} from './needs-you-catalog';

export const NEEDS_YOU_CHIP_TAG = 'strat-needs-you-chip';
export const NEEDS_YOU_INBOX_TAG = 'strat-needs-you-inbox';

/** 芯片被点：请求开合（冒泡 + composed，芯片外面与影子树外面都听得到）。 */
export const NEEDS_YOU_TOGGLE_EVENT = 'needs-you-toggle';
/** 面板请求收起（点了「收起」或在面板里按了 ESC）。 */
export const NEEDS_YOU_CLOSE_EVENT = 'needs-you-close';

/** 广播触发重读的最小间隔（ms）。 */
export const NEEDS_YOU_READ_MIN_INTERVAL_MS = 3000;

/** S3b-3：面板封顶与小地图上沿之间留的缝（px）—— 面板不贴着小地图画。 */
export const NEEDS_YOU_MINIMAP_GAP_PX = 8;
/** S3b-3：留不出这么多可用高度（px）就不封顶 —— 宁可走 CSS 上限，不把面板挤成没法用。 */
export const NEEDS_YOU_MIN_USABLE_PX = 160;

/** 没接读口时芯片上的那句。 */
export const NEEDS_YOU_UNWIRED_LABEL = '未接读口';

/** 面板还没收到任何视图时标题行的占位（不含数字）。 */
const NEEDS_YOU_PENDING_HEADLINE = '正在读…';

const BLOCKED_KIND_KEYS = Object.keys(NEEDS_YOU_BLOCKED_KIND_LABELS) as readonly string[];

/** HTML 文本转义。标题 / 详情来自外部输入，必须转义后才进 innerHTML。 */
function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => {
    switch (c) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      default: return '&#39;';
    }
  });
}

/** 阻塞类型文案 ⇒ 词表键（给 CSS 做形状编码用）；没见过的文案给空串。 */
function blockedKeyOf(label: string): string {
  return BLOCKED_KIND_KEYS.find((key) => NEEDS_YOU_BLOCKED_KIND_LABELS[key as keyof typeof NEEDS_YOU_BLOCKED_KIND_LABELS] === label) ?? '';
}

/** 读失败时的人读原因；读口没说就是空串（由视图模型补「没有说明原因」）。 */
function errorMessageOf(error: unknown): string {
  const message =
    typeof error === 'object' && error !== null && 'message' in error
      ? String((error as { message: unknown }).message)
      : typeof error === 'string'
        ? error
        : '';
  return message.trim() === '' ? '' : message;
}

// ============================================================================
// 样式（只引用 --srf-* token）
// ============================================================================

const CHIP_STYLE = `
  :host { all: initial; display: inline-block; }
  .chip {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: var(--srf-spacing-xs);
    /* S3b-4（task_1796789930666_13）：底色 / 边框 / 圆角 / 内边距 / 字重照 strat-button 的基础规则逐字抄 ——
       芯片与「态势」按钮同高同排却像另一个组件家族（全胶囊 + 近黑边框 + 常规字重 vs 圆角矩形 + 蓝边框 + 半粗）。
       同族才能读成同一排按钮；其余声明（display / gap / color / 字体 / 行高 / cursor / transition）不动。 */
    padding: var(--srf-spacing-xs) var(--srf-spacing-md);
    background: var(--srf-panel);
    color: var(--srf-text);
    border: var(--srf-outer-border-width, var(--srf-border-width)) solid var(--srf-border);
    border-radius: var(--srf-radius);
    font-family: var(--srf-font-ui);
    font-size: var(--srf-font-size-sm);
    font-weight: var(--srf-font-weight-semibold);
    line-height: var(--srf-line-height);
    cursor: pointer;
    transition: color var(--srf-motion-hover), border-color var(--srf-motion-hover), background var(--srf-motion-hover);
  }
  .chip:hover { border-color: var(--srf-accent); }
  .chip:focus-visible { outline: var(--srf-border-width) solid var(--srf-accent); outline-offset: var(--srf-spacing-xxs); }
  .chip[aria-expanded="true"] { border-color: var(--srf-accent); }
  .chip:disabled { cursor: not-allowed; color: var(--srf-text-muted); }
  /* 徽标：文字本身就是编码（数字 / 0 / ? / 未接读口），颜色只做第二重。 */
  .ny-count {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 1.6em;
    padding: 0 var(--srf-spacing-xs);
    border: var(--srf-border-width) solid currentColor;
    border-radius: var(--srf-radius-pill);
    font-family: var(--srf-font-mono);
    font-size: var(--srf-font-size-xs);
    font-weight: var(--srf-font-weight-semibold);
    font-variant-numeric: tabular-nums;
    /* S3b-3：徽标不撑高行盒 —— border-box 下整体高度 = 字号 × 行高比（边框含在内），
       恒不超过同一行文字的行盒（文字字号更大）。行高跟 token，不硬编码比例。 */
    line-height: var(--srf-line-height);
    box-sizing: border-box;
    height: calc(var(--srf-line-height) * 1em);
  }
  .ny-count[data-tone="alert"] { color: var(--srf-accent); }
  .ny-count[data-tone="zero"] { color: var(--srf-text-muted); }
  .ny-count[data-tone="unknown"] { color: var(--srf-warn); }
  .ny-count[data-tone="unwired"] { color: var(--srf-text-muted); font-family: var(--srf-font-ui); }
`;

const INBOX_STYLE = `
  /* S3b-4（task_1796789930666_13）：:host 是下面 @container 的查询对象 —— 面板自身内宽说了算。
     why 容器查询而不是媒体查询：面板宽度由右栏槽位给（同一屏里可能宽也可能窄），
     屏宽不代表面板宽。 */
  :host { all: initial; display: block; container-type: inline-size; }
  /* :host 的 display 会盖掉 UA 的 [hidden]，必须自己写回来，否则 hidden 属性收不起面板。 */
  :host([hidden]) { display: none; }
  .inbox {
    display: grid;
    gap: var(--srf-spacing-sm);
    padding: var(--srf-spacing-md);
    /* 底色刻意不写：主屏作用域里 --srf-panel 是带透明度的 overlay 版，底色由宿主槽位给。 */
    border: var(--srf-border-width) solid var(--srf-border-strong);
    border-radius: var(--srf-radius);
    color: var(--srf-text);
    font-family: var(--srf-font-ui);
    font-size: var(--srf-font-size-sm);
    line-height: var(--srf-line-height);
  }
  .head { display: flex; align-items: center; justify-content: space-between; gap: var(--srf-spacing-sm); }
  .headline {
    min-width: 0;
    font-size: var(--srf-font-size-md);
    font-weight: var(--srf-font-weight-semibold);
    overflow-wrap: anywhere;
  }
  .inbox[data-state="error"] .headline { color: var(--srf-danger); }
  .kinds { color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); }
  .btn {
    appearance: none;
    flex: none;
    cursor: pointer;
    padding: var(--srf-spacing-xxs) var(--srf-spacing-sm);
    background: var(--srf-panel-elevated);
    color: var(--srf-text);
    border: var(--srf-border-width) solid var(--srf-border);
    border-radius: var(--srf-radius);
    font-family: var(--srf-font-ui);
    font-size: var(--srf-font-size-xs);
    line-height: var(--srf-line-height);
    white-space: nowrap;
    transition: color var(--srf-motion-hover), border-color var(--srf-motion-hover), background var(--srf-motion-hover);
  }
  .btn:hover { border-color: var(--srf-accent); }
  .btn:focus-visible { outline: var(--srf-border-width) solid var(--srf-accent); outline-offset: var(--srf-spacing-xxs); }
  .btn[aria-expanded="true"] { border-color: var(--srf-accent); color: var(--srf-accent); }
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: var(--srf-spacing-xxs);
    max-height: min(60vh, 28rem);
    overflow: auto;
    scrollbar-width: thin;
  }
  .item {
    border: var(--srf-border-width) solid var(--srf-border);
    border-radius: var(--srf-radius);
    background: var(--srf-panel-elevated);
  }
  /* 一行：标签 / 标题 / 类别 / 等了多久 / 详情。窄屏放不下时类别与时长整体折到第二行，标题才省略。 */
  .item-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--srf-spacing-xxs) var(--srf-spacing-xs);
    padding: var(--srf-spacing-xs) var(--srf-spacing-sm);
  }
  /* 类型靠文字区分，三个标签同一种形状（胶囊）—— 不再用形状做第二重编码：
     等批准 = 胶囊 / 等回答 = 虚线圆角 / 等裁决 = 方角 + 左侧粗条 三种形状并排，看图模型判为
     「像漏写了 border-radius，不像有意为之」（S3b-4，task_1796789930666_13）。
     元素上的 data-blocked 属性照旧输出 —— 它标的是类型，不是形状。 */
  .blocked {
    flex: none;
    padding: 0 var(--srf-spacing-xs);
    color: var(--srf-text-muted);
    font-size: var(--srf-font-size-xs);
    border: var(--srf-border-width) solid var(--srf-border-strong);
    border-radius: var(--srf-radius-pill);
  }
  .title {
    flex: 1 1 12ch;
    min-width: min(12ch, 100%);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .kind { flex: none; color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); }
  .waiting {
    flex: none;
    color: var(--srf-text-muted);
    font-family: var(--srf-font-mono);
    font-variant-numeric: tabular-nums;
    font-size: var(--srf-font-size-xs);
    white-space: nowrap;
  }
  .waiting[data-unknown="true"] { font-family: var(--srf-font-ui); font-style: italic; }
  .detail-btn { margin-left: auto; }
  .detail {
    display: grid;
    gap: var(--srf-spacing-xxs);
    padding: var(--srf-spacing-xs) var(--srf-spacing-sm) var(--srf-spacing-sm);
    border-top: var(--srf-border-width) solid var(--srf-border);
  }
  .detail[hidden] { display: none; }
  .detail-text { color: var(--srf-text-muted); font-size: var(--srf-font-size-xs); overflow-wrap: anywhere; }
  .action {
    color: var(--srf-text);
    font-family: var(--srf-font-mono);
    font-size: var(--srf-font-size-xs);
    overflow-wrap: anywhere;
    white-space: pre-wrap;
    user-select: text;
  }
  .group-note {
    list-style: none;
    padding: var(--srf-spacing-xxs) var(--srf-spacing-xs);
    color: var(--srf-text-muted);
    font-size: var(--srf-font-size-xs);
    border-left: var(--srf-border-width) solid var(--srf-border-strong);
  }
  .notes {
    display: grid;
    gap: var(--srf-spacing-xxs);
    color: var(--srf-text-muted);
    font-size: var(--srf-font-size-xs);
  }
  .notes[hidden] { display: none; }
  .inbox[data-stale] .notes { color: var(--srf-warn); }
  ${MOTION_REDUCED_CSS}
  /* S3b-4（task_1796789930666_13）：窄面板（内宽 ≤ 440px）里行改两行排。
     why：350px 宽的面板里单行排不下 —— 标题被挤到只剩约 110px，三行标题全被省略号截断，
       「详情」按钮时而换行时而不换、右缘不齐（详见父会话看图记录）。
     第一行 = 类型标签 + 标题（最多折两行）+ 等待时长；第二行 = 类别名 + 「详情」（靠右）。
     宽面板（> 440px）走上面 .item-row 的单行排法 —— 两套互不覆盖，容器查询之外的规则原样保留。 */
  @container (max-width: 440px) {
    .item-row {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr) auto;
      grid-template-areas:
        "blocked title waiting"
        ". kind detail";
      align-items: center;
      column-gap: var(--srf-spacing-xs);
      row-gap: var(--srf-spacing-xxs);
    }
    .blocked { grid-area: blocked; }
    .title {
      grid-area: title;
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;
      white-space: normal;
      overflow-wrap: anywhere;
    }
    .kind { grid-area: kind; }
    .waiting { grid-area: waiting; justify-self: end; }
    .detail-btn { grid-area: detail; justify-self: end; margin-left: 0; }
  }
`;

// ============================================================================
// `<strat-needs-you-chip>`
// ============================================================================

/** 芯片的对外形状（测试与挂载方按它断言）。 */
export interface StratNeedsYouChipElement extends HTMLElement {
  readonly open: boolean;
  /** 喂视图：数量 > 0 徽标亮色；= 0 灰色；error / null 显示 `?`。 */
  setView(model: NeedsYouViewModel | null): void;
  /** 开合态：同步到按钮的 aria-expanded。 */
  setOpen(open: boolean): void;
  /** 没有读口：徽标换成一句说明（如「未接读口」），按钮不可点；传 null 恢复。 */
  setUnavailable(text: string | null): void;
}

export class NeedsYouChipElement extends HTMLElement implements StratNeedsYouChipElement {
  static get observedAttributes(): string[] {
    return ['controls'];
  }

  private readonly _button: HTMLButtonElement;
  private readonly _badge: HTMLElement;
  private _model: NeedsYouViewModel | null = null;
  private _open = false;
  private _unavailable: string | null = null;

  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    root.innerHTML = `
      <style>
      ${CHIP_STYLE}
      </style>
      <button type="button" class="chip" aria-expanded="false">
        <span class="label">需要你</span>
        <span class="ny-count" data-role="count" data-tone="unknown">?</span>
      </button>
    `;
    this._button = root.querySelector('button') as HTMLButtonElement;
    this._badge = root.querySelector('[data-role="count"]') as HTMLElement;
    // 监听挂在自己身上：影子树里按钮的 click 会冒泡出来（重定向到宿主），直接点宿主也算。
    this.addEventListener('click', this._onClick);
  }

  get open(): boolean {
    return this._open;
  }

  /** `controls` 属性 ⇒ 按钮的 aria-controls（指向面板的 id）。 */
  attributeChangedCallback(name: string, _oldValue: string | null, newValue: string | null): void {
    if (name !== 'controls') return;
    if (newValue === null) this._button.removeAttribute('aria-controls');
    else this._button.setAttribute('aria-controls', newValue);
  }

  setView(model: NeedsYouViewModel | null): void {
    this._model = model;
    this._syncBadge();
  }

  setOpen(open: boolean): void {
    this._open = open;
    this._button.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  setUnavailable(text: string | null): void {
    this._unavailable = text;
    this._syncBadge();
  }

  private _onClick = (): void => {
    if (this._button.disabled) return;
    this.dispatchEvent(new CustomEvent(NEEDS_YOU_TOGGLE_EVENT, { bubbles: true, composed: true }));
  };

  private _syncBadge(): void {
    if (this._unavailable !== null) {
      this._badge.textContent = this._unavailable;
      this._badge.setAttribute('data-tone', 'unwired');
      this._button.disabled = true;
      return;
    }
    this._button.disabled = false;
    const model = this._model;
    // error 与还没读到一律 `?`：读不到的数量不显示成数字。
    const count = model === null || model.state === 'error' ? null : model.count;
    if (count === null) {
      this._badge.textContent = '?';
      this._badge.setAttribute('data-tone', 'unknown');
    } else if (count > 0) {
      this._badge.textContent = String(count);
      this._badge.setAttribute('data-tone', 'alert');
    } else {
      this._badge.textContent = '0';
      this._badge.setAttribute('data-tone', 'zero');
    }
  }
}

/** 注册 `<strat-needs-you-chip>`（幂等）。 */
export function defineNeedsYouChip(): void {
  if (customElements.get(NEEDS_YOU_CHIP_TAG)) return;
  customElements.define(NEEDS_YOU_CHIP_TAG, NeedsYouChipElement);
}

// ============================================================================
// `<strat-needs-you-inbox>`
// ============================================================================

/** 面板的对外形状。 */
export interface StratNeedsYouInboxElement extends HTMLElement {
  readonly open: boolean;
  /** 喂视图并按需重画（签名没变不碰 DOM）。 */
  setView(model: NeedsYouViewModel | null): void;
  /** 开合：收起 = hidden。 */
  setOpen(open: boolean): void;
}

export class NeedsYouInboxElement extends HTMLElement implements StratNeedsYouInboxElement {
  private _model: NeedsYouViewModel | null = null;
  private _open = false;
  private _rendered: string | null = null;
  /** 展开着详情的条目 id（重画时保持）。 */
  private readonly _expanded = new Set<string>();

  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    root.innerHTML = `
      <style>
      ${INBOX_STYLE}
      </style>
      <section class="inbox" role="region" aria-label="需要你" data-role="inbox" data-state="none">
        <div class="head">
          <span class="headline" data-role="headline">需要你</span>
          <button type="button" class="btn" data-action="close">收起</button>
        </div>
        <div class="body" data-role="body"></div>
        <div class="notes" data-role="notes" hidden></div>
      </section>
    `;

    // 事件委托：一个监听器管住「收起」与每行的「详情」，重画不用重新绑。
    root.addEventListener('click', (event: Event) => {
      const target = event.target as HTMLElement | null;
      const actionNode = target?.closest?.('[data-action]') as HTMLElement | null;
      const action = actionNode?.getAttribute('data-action') ?? null;
      if (action === 'close') this._requestClose();
      else if (action === 'detail') {
        const itemId = actionNode?.getAttribute('data-id') ?? null;
        if (itemId !== null) this._toggleDetail(itemId);
      }
    });

    // 面板里按 ESC ⇒ 收起。影子根与宿主各挂一个：影子树里的按键在影子根就被接住（不 composed 的
    // 合成事件走不到宿主），直接对宿主派发的由宿主接。接住即停传，只会收一次。
    const onKeydown = (event: Event): void => {
      if ((event as KeyboardEvent).key !== 'Escape' || !this._open || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      this._requestClose();
    };
    root.addEventListener('keydown', onKeydown);
    this.addEventListener('keydown', onKeydown);
  }

  get open(): boolean {
    return this._open;
  }

  /** 影子根（构造期已建）。 */
  private get _root(): ShadowRoot {
    return this.shadowRoot as ShadowRoot;
  }

  connectedCallback(): void {
    // 统一空态组件：先注册再渲染（幂等）。进了文档再重画一次，保证 <strat-empty-state> 被 upgrade。
    defineEmptyState();
    this._rendered = null;
    this._render();
  }

  setView(model: NeedsYouViewModel | null): void {
    this._model = model;
    this._render();
  }

  setOpen(open: boolean): void {
    this._open = open;
    this.hidden = !open;
  }

  private _requestClose(): void {
    this.dispatchEvent(new CustomEvent(NEEDS_YOU_CLOSE_EVENT, { bubbles: true, composed: true }));
  }

  /** 展开 / 收起某条的详情：只动那一行，不整块重画。 */
  private _toggleDetail(itemId: string): void {
    if (this._expanded.has(itemId)) this._expanded.delete(itemId);
    else this._expanded.add(itemId);
    const expanded = this._expanded.has(itemId);
    const model = this._model;
    const view =
      model === null ? null : [...model.timed, ...model.unknownAge].find((entry) => entry.id === itemId) ?? null;
    const root = this._root;
    root.querySelectorAll<HTMLButtonElement>('button[data-action="detail"]').forEach((button) => {
      if (button.getAttribute('data-id') !== itemId) return;
      button.setAttribute('aria-expanded', expanded ? 'true' : 'false');
      const detail = button.closest('[data-role="item"]')?.querySelector<HTMLElement>('[data-role="detail"]') ?? null;
      if (detail === null) return;
      detail.hidden = !expanded;
      detail.innerHTML = expanded && view !== null ? this._detailHtml(view) : '';
    });
  }

  private _render(): void {
    const model = this._model;
    const signature = model === null ? 'none' : model.signature;
    // 渲染判重：签名没变就不碰 DOM。
    if (signature === this._rendered) return;
    this._rendered = signature;

    const root = this._root;
    const section = root.querySelector<HTMLElement>('[data-role="inbox"]');
    const headline = root.querySelector<HTMLElement>('[data-role="headline"]');
    const body = root.querySelector<HTMLElement>('[data-role="body"]');
    const notes = root.querySelector<HTMLElement>('[data-role="notes"]');
    if (!section || !headline || !body || !notes) return;

    if (model === null) {
      section.setAttribute('data-state', 'none');
      section.removeAttribute('data-stale');
      headline.textContent = NEEDS_YOU_PENDING_HEADLINE;
      body.innerHTML = `<${EMPTY_STATE_TAG} data-role="empty">${NEEDS_YOU_PENDING_HEADLINE}</${EMPTY_STATE_TAG}>`;
      notes.innerHTML = '';
      notes.hidden = true;
      return;
    }

    section.setAttribute('data-state', model.state);
    section.toggleAttribute('data-stale', model.freshness.stale);
    headline.textContent = model.headline;
    body.innerHTML = this._bodyHtml(model);

    // S3b-5（task_1796792231988_16）：truncatedLine 挪到列表上方（window-note），脚注里不再重复。
    const lines: string[] = [...model.sourceNotes, model.freshness.label];
    notes.innerHTML = lines.map((line) => `<div class="note" data-role="note">${escapeHtml(line)}</div>`).join('');
    notes.hidden = lines.length === 0;

    // 不再存在的条目不留在展开集里（集合不随重画累积）。
    const alive = new Set([...model.timed, ...model.unknownAge].map((entry) => entry.id));
    this._expanded.forEach((id) => {
      if (!alive.has(id)) this._expanded.delete(id);
    });
  }

  private _bodyHtml(model: NeedsYouViewModel): string {
    if (model.state !== 'ready') {
      // 空态 / 读不到：统一空态组件画一句话，读不到的数据源说明照画在脚注里。
      return `<${EMPTY_STATE_TAG} data-role="empty" data-state="${model.state}">${escapeHtml(model.headline)}</${EMPTY_STATE_TAG}>`;
    }
    const kinds =
      model.kindCountsLine === null
        ? ''
        : `<div class="kinds" data-role="kinds">${escapeHtml(model.kindCountsLine)}</div>`;
    // S3b-5（task_1796792231988_16）：窗口按类别保底后 items 可能远少于 counts 之和，
    //   「显示几条 / 共几条」这句话必须一打开就在眼前 —— 排在类别计数行之后、列表之前（折叠线之上），
    //   只藏在脚注里等于没写（右缘没有任何还能往下滚的提示）。沿用 .kinds 的样式，不新增 CSS 规则。
    const windowNote =
      model.truncatedLine === null
        ? ''
        : `<div class="kinds" data-role="window-note">${escapeHtml(model.truncatedLine)}</div>`;
    const divider =
      model.timed.length > 0 && model.unknownAge.length > 0
        ? `<li class="group-note" data-role="group-note">${NEEDS_YOU_UNKNOWN_GROUP_LABEL}</li>`
        : '';
    const timedHtml = model.timed.map((entry, index) => this._rowHtml(entry, index)).join('');
    const unknownHtml = model.unknownAge
      .map((entry, index) => this._rowHtml(entry, model.timed.length + index))
      .join('');
    return `${kinds}${windowNote}<ul class="list" data-role="list">${timedHtml}${divider}${unknownHtml}</ul>`;
  }

  private _rowHtml(view: NeedsYouItemView, index: number): string {
    const expanded = this._expanded.has(view.id);
    const detailId = `strat-needs-you-detail-${index}`;
    const blockedKey = escapeHtml(blockedKeyOf(view.blockedKindLabel));
    return `
      <li class="item" data-role="item" data-id="${escapeHtml(view.id)}" data-blocked="${blockedKey}">
        <div class="item-row">
          <span class="blocked" data-role="blocked" data-blocked="${blockedKey}">${escapeHtml(view.blockedKindLabel)}</span>
          <span class="title" data-role="title" title="${escapeHtml(view.title)}">${escapeHtml(view.title)}</span>
          <span class="kind" data-role="kind">${escapeHtml(view.kindLabel)}</span>
          <span class="waiting" data-role="waiting" data-unknown="${view.ageUnknown ? 'true' : 'false'}">${escapeHtml(view.waitingLabel)}</span>
          <button type="button" class="btn detail-btn" data-action="detail" data-id="${escapeHtml(view.id)}" aria-expanded="${expanded ? 'true' : 'false'}" aria-controls="${detailId}">详情</button>
        </div>
        <div class="detail" data-role="detail" id="${detailId}"${expanded ? '' : ' hidden'}>${expanded ? this._detailHtml(view) : ''}</div>
      </li>
    `;
  }

  /** 详情区：说明 + 「处理它该用哪条工具」。是 `<code>` 不是按钮也不是链接 —— 这里只读。 */
  private _detailHtml(view: NeedsYouItemView): string {
    return `
      <div class="detail-text" data-role="detail-text">${escapeHtml(view.detail)}</div>
      <code class="action" data-role="action">${escapeHtml(view.actionText)}</code>
    `;
  }
}

/** 注册 `<strat-needs-you-inbox>`（幂等）。 */
export function defineNeedsYouInbox(): void {
  if (customElements.get(NEEDS_YOU_INBOX_TAG)) return;
  customElements.define(NEEDS_YOU_INBOX_TAG, NeedsYouInboxElement);
}

// ============================================================================
// 几何封顶（S3b-3）：面板不被小地图盖住
// ============================================================================

/** 页面上的一块矩形（视口坐标），从 DOMRect 取数。 */
export interface NeedsYouBox {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

/** 槽位要想不压到小地图，最多能有多高；不需要封顶就回 null。 */
export function needsYouMaxHeightBelow(
  slot: NeedsYouBox,
  minimap: NeedsYouBox | null,
  options?: { readonly gap?: number; readonly minUsable?: number },
): number | null {
  if (minimap === null) return null;
  const gap = options?.gap ?? NEEDS_YOU_MINIMAP_GAP_PX;
  const minUsable = options?.minUsable ?? NEEDS_YOU_MIN_USABLE_PX;
  // 水平不重叠 ⇒ 面板再高也盖不到小地图，不用封。
  if (minimap.left >= slot.right || minimap.right <= slot.left) return null;
  // 小地图上沿不高于槽位上沿 ⇒ 竖直方向也叠不上（小地图在上方或齐平），不用封。
  if (minimap.top <= slot.top) return null;
  const cap = minimap.top - slot.top - gap;
  // 留不出 minUsable 的可用高度就不封：宁可走 CSS 上限，不把面板挤成没法用。
  if (cap < minUsable) return null;
  return Math.floor(cap);
}

// ============================================================================
// 挂载
// ============================================================================

/**
 * 依赖面：读口 + 订阅 + 可选时钟 / 副本 id 取法。**没有 dispatch** —— 类型上就没有，
 * 后来者想往里塞命令，先得改这个类型（那时就会被看见）。
 */
export interface NeedsYouInboxDeps {
  /** null = 没接读口：芯片显示「未接读口」，点了也不展开。 */
  readonly read: NeedsYouReadPort | null;
  readonly subscribe: (handler: (state: WorldState) => void) => () => void;
  /** 时钟（ms），缺省 Date.now。 */
  readonly now?: () => number;
  /** 从世界态取当前副本 id，缺省 `state.activeInstanceId ?? DEFAULT_INSTANCE_ID`。 */
  readonly instanceId?: (state: WorldState) => string;
  /** 几何测量（S3b-3）：槽位宿主与小地图的包围盒；缺省从 DOM 读（宿主 getBoundingClientRect + `strat-minimap`）。 */
  readonly measure?: (host: HTMLElement) => { readonly slot: NeedsYouBox; readonly minimap: NeedsYouBox | null };
}

/** 两个宿主槽位：芯片与面板分别 append 进去。 */
export interface NeedsYouInboxHosts {
  readonly chip: HTMLElement;
  readonly panel: HTMLElement;
}

export interface NeedsYouInboxHandle {
  unmount(): void;
  /** 手工重读一次（不受最小间隔约束；读在飞时等那一次，不重复发）。读失败也 resolve。 */
  refresh(): Promise<void>;
}

interface InFlight {
  /** 这次读是为哪个副本发的：落地时副本已经换了，结果就作废。 */
  readonly id: string;
  readonly promise: Promise<void>;
  readonly finish: () => void;
}

const SETTLED: Promise<void> = Promise.resolve();

const defaultInstanceId = (state: WorldState): string => state.activeInstanceId ?? DEFAULT_INSTANCE_ID;

function boxOf(rect: DOMRect): NeedsYouBox {
  return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right };
}

/** 缺省测量：槽位宿主的包围盒 + `strat-minimap` 的包围盒；量不到小地图回 null（不封顶）。 */
const defaultMeasure = (host: HTMLElement): { readonly slot: NeedsYouBox; readonly minimap: NeedsYouBox | null } => {
  const minimapRect = document.querySelector('strat-minimap')?.getBoundingClientRect() ?? null;
  return {
    slot: boxOf(host.getBoundingClientRect()),
    minimap: minimapRect === null ? null : boxOf(minimapRect),
  };
};

let inboxSeq = 0;

export function mountNeedsYouInbox(deps: NeedsYouInboxDeps, hosts: NeedsYouInboxHosts): NeedsYouInboxHandle {
  defineNeedsYouChip();
  defineNeedsYouInbox();
  defineEmptyState();

  const panelId = `strat-needs-you-inbox-${++inboxSeq}`;
  const chip = document.createElement(NEEDS_YOU_CHIP_TAG) as StratNeedsYouChipElement;
  const panel = document.createElement(NEEDS_YOU_INBOX_TAG) as StratNeedsYouInboxElement;
  panel.id = panelId;
  chip.setAttribute('controls', panelId);
  // 默认收起：入 DOM 之前就 hidden，不存在先展开再收起的闪帧。
  panel.setOpen(false);
  // 宿主槽位跟着收起（S3b-2）：槽位在主屏右栏的流里占位 —— 面板收起时它整块不占位，
  //   否则一块空槽会把下面的会话面板 / 日志抽屉白白挤短。
  hosts.panel.hidden = true;
  hosts.chip.appendChild(chip);
  hosts.panel.appendChild(panel);

  const removeElements = (): void => {
    chip.remove();
    panel.remove();
  };

  const readPort = deps.read;
  if (readPort === null) {
    // 没接读口：一次读都发不出去，订阅也就没有意义 —— 不占订阅。
    chip.setUnavailable(NEEDS_YOU_UNWIRED_LABEL);
    return { unmount: removeElements, refresh: () => SETTLED };
  }

  const now = deps.now ?? ((): number => Date.now());
  const instanceIdOf = deps.instanceId ?? defaultInstanceId;
  const measure = deps.measure ?? defaultMeasure;

  let unmounted = false;
  let open = false;
  let view: NeedsYouViewModel | null = null;
  /** 上一次成功读到的整段：读失败时当「上次成功」。 */
  let lastGood: NeedsYouInboxData | null = null;
  let unsubscribe: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** 有一笔待读（到点了由定时器或落地处补读）。 */
  let pending = false;
  let flight: InFlight | null = null;
  /** 最近一次广播里与收件箱有关的三样：tasks / missions 的引用 + 副本 id。 */
  let latest: { readonly tasks: unknown; readonly missions: unknown; readonly instanceId: string } | null = null;
  /** 上一次读时记下的 tasks / missions 引用。 */
  let baseline: { readonly tasks: unknown; readonly missions: unknown } | null = null;
  let lastReadInstanceId: string | null = null;
  let lastReadStartedAt = Number.NEGATIVE_INFINITY;

  const render = (): void => {
    chip.setView(view);
    panel.setView(view);
  };

  const clearTimer = (): void => {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
  };

  const apply = (ok: boolean, payload: unknown): void => {
    if (ok) {
      const data = payload as NeedsYouInboxData;
      const next = buildNeedsYouViewModel(data, { now: now() });
      // 形状不对的数据不能当「上次成功」留着；出错视图要带上一次成功的时刻。
      if (next.state === 'error') {
        view = buildNeedsYouError(NEEDS_YOU_SHAPE_ERROR_MESSAGE, lastGood, { now: now() });
      } else {
        lastGood = data;
        view = next;
      }
    } else {
      view = buildNeedsYouError(errorMessageOf(payload), lastGood, { now: now() });
    }
    render();
  };

  const startRead = (): Promise<void> => {
    // 一份状态都还没收到时只能按默认副本盲读；收到广播后再按真实副本纠正。
    const id = latest?.instanceId ?? DEFAULT_INSTANCE_ID;
    lastReadStartedAt = now();
    lastReadInstanceId = id;
    if (latest !== null) baseline = { tasks: latest.tasks, missions: latest.missions };

    let finish = (): void => undefined;
    const promise = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const current: InFlight = { id, promise, finish };
    flight = current;

    let request: Promise<NeedsYouInboxData>;
    try {
      request = Promise.resolve(readPort.read(id));
    } catch (error) {
      request = Promise.reject(error);
    }
    request.then(
      (data) => settle(current, true, data),
      (error: unknown) => settle(current, false, error),
    );
    return promise;
  };

  const settle = (current: InFlight, ok: boolean, payload: unknown): void => {
    if (flight !== current) return;
    flight = null;
    if (!unmounted && latest !== null && current.id !== latest.instanceId) {
      // 这份结果是旧副本的：作废，立刻按当前副本重读（副本切换不受最小间隔约束）。
      pending = false;
      clearTimer();
      startRead().then(current.finish, current.finish);
      return;
    }
    if (!unmounted) {
      apply(ok, payload);
      // 待读已到点（定时器响过时读还在飞）：落地后立刻补读。
      if (pending && timer === null && flight === null) {
        pending = false;
        startRead();
      }
    }
    current.finish();
  };

  /** 保证有一个到点的定时器（剩余间隔）。 */
  const schedule = (): void => {
    if (timer !== null || unmounted) return;
    const remaining = Math.max(0, NEEDS_YOU_READ_MIN_INTERVAL_MS - (now() - lastReadStartedAt));
    timer = setTimeout(() => {
      timer = null;
      // 没有待读就什么都不做。
      if (unmounted || !pending) return;
      // 到点时仍有读在飞：不重复发，等它落地（落地处会补读）。
      if (flight !== null) return;
      pending = false;
      startRead();
    }, remaining);
  };

  /** 立刻读（不受最小间隔约束）：已有读在飞就复用那一次，不重复发。 */
  const readNow = (): Promise<void> => {
    if (unmounted) return SETTLED;
    if (flight !== null) return flight.promise;
    pending = false;
    clearTimer();
    return startRead();
  };

  const onState = (state: WorldState): void => {
    if (unmounted) return;
    const instanceId = instanceIdOf(state);
    latest = { tasks: state.tasks, missions: state.missions, instanceId };

    // 副本 id 跟上一次读用的不同 ⇒ 不受最小间隔约束，立刻读。
    if (instanceId !== lastReadInstanceId) {
      if (flight === null) readNow();
      else pending = true;
      return;
    }
    if (baseline === null) {
      // 上次读是盲读（读的时候一份状态都没收到）：首份状态只用来记基线，不算「变了」。
      baseline = { tasks: state.tasks, missions: state.missions };
      return;
    }
    if (state.tasks === baseline.tasks && state.missions === baseline.missions) return;

    if (flight !== null || now() - lastReadStartedAt < NEEDS_YOU_READ_MIN_INTERVAL_MS) {
      pending = true;
      schedule();
      return;
    }
    readNow();
  };

  /** S3b-3：量槽位与小地图，把封顶写进宿主槽位的内联样式（只在打开时有意义）。 */
  const applyMinimapCap = (): void => {
    const measured = measure(hosts.panel);
    const cap = needsYouMaxHeightBelow(measured.slot, measured.minimap);
    hosts.panel.style.maxHeight = cap === null ? '' : `${cap}px`;
  };

  /** 唯一会把面板打开的入口是人点芯片 —— 别处不许调 setOpen(true)。 */
  const setOpen = (next: boolean): void => {
    if (unmounted || open === next) return;
    open = next;
    chip.setOpen(open);
    panel.setOpen(open);
    // 宿主槽位与面板同步开合（S3b-2）：面板收起 ⇒ 槽位不占位。
    hosts.panel.hidden = !open;
    if (open) {
      // 每次打开都读一次：不拿上一次的旧数据糊弄。
      readNow();
      // S3b-3：打开时才按小地图上沿封顶高度，并监听 resize（窗口变了重量重算）。
      applyMinimapCap();
      window.addEventListener('resize', applyMinimapCap);
    } else {
      // 收起：清空内联封顶并退订 resize —— 只在打开时监听，收起后不留监听。
      hosts.panel.style.maxHeight = '';
      window.removeEventListener('resize', applyMinimapCap);
    }
  };

  const onToggle = (): void => {
    setOpen(!open);
  };
  const onClose = (): void => {
    setOpen(false);
  };
  chip.addEventListener(NEEDS_YOU_TOGGLE_EVENT, onToggle);
  panel.addEventListener(NEEDS_YOU_CLOSE_EVENT, onClose);

  unsubscribe = deps.subscribe(onState) ?? null;
  // 挂载即读一次。适配器在订阅时可能同步回放最新状态并已经起读 —— 那种情况不重复发。
  if (flight === null) startRead();

  return {
    refresh: readNow,
    unmount: () => {
      if (unmounted) return;
      unmounted = true;
      if (unsubscribe !== null) unsubscribe();
      unsubscribe = null;
      clearTimer();
      pending = false;
      // S3b-3：打开态的封顶与 resize 监听不留残留（收起时已退订的话，这里再退一次是无害的幂等）。
      hosts.panel.style.maxHeight = '';
      window.removeEventListener('resize', applyMinimapCap);
      chip.removeEventListener(NEEDS_YOU_TOGGLE_EVENT, onToggle);
      panel.removeEventListener(NEEDS_YOU_CLOSE_EVENT, onClose);
      removeElements();
    },
  };
}
