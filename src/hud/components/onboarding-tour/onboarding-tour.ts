/**
 * 文件职责：**轻引导 spotlight**（@since v3.8，task_139）—— 新用户第一次打开时告诉他「从哪开始」：
 *   ① 点命令行试试 → ② 新建一个角色 → ③ 看战场态势。
 * 与既有首启向导（hud/screens/onboarding-screen.ts，建档扫描那套重流程）**分工不重叠**：
 *   向导管「把角色建出来」，本组件管「先教一句从哪开始」。
 * 输入：三步词表（标题 / 一句话 / 目标元素解析口）+ 一次性标记。
 * 输出：`<strat-onboarding-tour>` 覆盖层（spotlight 挖洞 + 气泡 + 下一步 / 跳过）。
 * 禁止事项：① import core / world / app 的**运行时代码**（组件不认识业务；
 *   契约类型只做 type-only 导入，编译期擦除，运行时不依赖 core）；② 写死色值（一律 --srf-* token）；
 *   ③ 拦底下界面（蒙层 pointer-events:none，用户可照着提示直接点）；④ 漏写一次性标记。
 *
 * @since task_212_02（一次性标记的真相源）：标记从「只写 localStorage」改成
 *   **后端偏好为真相源**（后端在 ⇒ 写后端、不写 localStorage；后端不在 ⇒ 保持旧的 localStorage 口径，
 *   逐字一致）。组件本身不认识后端协议，只认一个窄口（load / save），判定与接线在组合根
 *   （src/app/main/onboarding-tour-launch.ts + main-entry.ts）。
 *
 * @since task_1797203120291_23（窄屏聚光几何）：640×900 实测出三条几何口径 ——
 *   ① 目标**不可达**（不在视口内 / 已折叠 / 没渲染）⇒ 先瞬时滚进视口；滚不动 ⇒
 *      退成既有跳步口径（不挖洞 + 居中气泡 + **不开遮罩**）⇒ 绝不出现「目标在视口外仍开遮罩」；
 *   ② 遮罩几何**按当前视口裁剪**（洞的四条边都夹在视口内）；
 *   ③ 气泡夹回视口内、长词在气泡里换行（CSS overflow-wrap）。
 *   桌面 1440×900：三个目标本来就完整在视口内 ⇒ 三条口径都不触发 ⇒ 行为逐字不变。
 */
import type { OnboardingPreferenceSnapshot } from '../../../core/preferences';
import { zVar } from '../../theme/layer-tokens';

export const ONBOARDING_TOUR_TAG = 'strat-onboarding-tour';
/**
 * 一次性标记的**旧键**（localStorage）：写过 = 不再出现（首开只走一次）。
 * @since task_212_02：真相源挪到后端偏好之后，这个键只剩两个用处 ——
 *   ① 后端读不到时（离线 / 非 service 拓扑）的回退真相源，口径与从前逐字一致；
 *   ② 一次性迁移的来源（组合根把它搬上后端，搬成功才清掉）。
 */
export const ONBOARDING_TOUR_DONE_KEY = 'stratix.onboarding.tour.done';
/** 走完 / 跳过时派发（冒泡 + composed，detail.skipped 区分两种收场）。 */
export const ONBOARDING_TOUR_DONE_EVENT = 'strat-onboarding-tour-done';

/** 聚光环相对目标盒的外扩留白（px）—— 洞比目标大一圈，边界看得清。 */
const RING_PAD = 4;
/** 气泡与视口边界 / 目标之间的最小留白（px）。 */
const VIEWPORT_MARGIN = 12;
/** 气泡的兜底尺寸（jsdom 里 offsetWidth/offsetHeight 恒为 0 —— 量不到时按这个算）。 */
const BUBBLE_FALLBACK_W = 320;
const BUBBLE_FALLBACK_H = 140;

/** 把值夹进 [min, max]（min > max 时返回 min —— 调用方保证 min ≤ max）。 */
function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

/** 一步的词表。target 解析不到元素时 → 气泡居中显示，流程照走（不卡住用户）。 */
export interface OnboardingTourStep {
  readonly id: string;
  readonly title: string;
  /** 一句话（函数 = 按当前画面挑措辞，例如「新建角色」按钮在不在）。 */
  readonly text: string | (() => string);
  readonly target: () => Element | null;
}

/**
 * 后端真相源的窄口（@since task_212_02）：组件只认「读一次 / 写一次」两件事，
 *   不认识后端协议、也不认识业务（判定与接线在组合根）。
 *   端口缺席（离线 / 非 service 拓扑）⇒ 组件退回旧的 localStorage 口径，逐字一致。
 */
export interface OnboardingTourBackend {
  /** 读后端标记（组件本体不主动读 —— 判定在组合根；保留读口是为了两端口径同一份）。 */
  readonly load: () => Promise<OnboardingPreferenceSnapshot>;
  /** 写后端标记（走过 / 跳过都写 true）。 */
  readonly save: (done: boolean) => Promise<OnboardingPreferenceSnapshot>;
}

/** 组件样式表（shadow DOM 内）。全走 --srf-* token；动效只有 ring 一条 transition。 */
const TOUR_STYLE = `
  :host { position: fixed; inset: 0; z-index: ${zVar('spotlight')}; pointer-events: none; font-family: var(--srf-font-ui); }
  :host([hidden]) { display: none; }
  .veil { position: fixed; display: none; background: rgba(0, 0, 0, 0.62); }
  .ring { position: fixed; display: none; box-sizing: border-box; border: var(--srf-border-width) solid var(--srf-accent); border-radius: var(--srf-radius); transition: left var(--srf-motion-panel), top var(--srf-motion-panel), width var(--srf-motion-panel), height var(--srf-motion-panel); }
  .bubble { position: fixed; pointer-events: auto; box-sizing: border-box; width: min(320px, calc(100vw - 24px)); padding: var(--srf-spacing-md); border: var(--srf-border-width) solid var(--srf-border-strong); border-radius: var(--srf-radius); background: var(--srf-panel-elevated); color: var(--srf-text); box-shadow: var(--srf-double-shadow, var(--srf-shadow)); }
  .head { display: flex; align-items: baseline; gap: var(--srf-spacing-xs); }
  .title { font-size: var(--srf-font-size-body, var(--srf-font-size-md)); font-weight: var(--srf-font-weight-bold); }
  .count { margin-left: auto; color: var(--srf-text-muted); font-size: var(--srf-font-size-caption, var(--srf-font-size-xs)); }
  .text { margin: var(--srf-spacing-xs) 0 0; color: var(--srf-text-muted); font-size: var(--srf-font-size-body, var(--srf-font-size-sm)); line-height: 1.6; overflow-wrap: break-word; }
  .foot { display: flex; gap: var(--srf-spacing-xs); margin-top: var(--srf-spacing-md); }
  button { appearance: none; cursor: pointer; padding: var(--srf-spacing-xs) var(--srf-spacing-md); border: var(--srf-border-width) solid var(--srf-border-strong); border-radius: var(--srf-radius); background: var(--srf-panel-overlay); color: var(--srf-text); font-family: inherit; font-size: var(--srf-font-size-body, var(--srf-font-size-sm)); }
  button:hover { border-color: var(--srf-accent); color: var(--srf-accent-hover); }
  button.next { margin-left: auto; border-color: var(--srf-accent); background: var(--srf-accent); color: var(--srf-bg); }
  @media (prefers-reduced-motion: reduce) { .ring { transition: none; } }
`;

/** `<strat-onboarding-tour>`：三步 spotlight 轻引导。 */
export class StratOnboardingTourElement extends HTMLElement {
  /** 三步词表（宿主注入 —— 组件不关心业务目标从哪来）。 */
  steps: readonly OnboardingTourStep[] = [];
  /**
   * 后端真相源窄口（@since task_212_02）：null = 旧口径（localStorage + 本实例记忆）；
   * 非 null = 标记写后端、不写 localStorage。判定与接线在组合根。
   */
  backend: OnboardingTourBackend | null = null;
  /** 挂载宿主（@since task_212_02）：本体被拆掉后「重看」要能重新挂回去。 */
  host: HTMLElement | null = null;
  private _index = 0;
  private _ready = false;
  /** 本实例的「已走过」记忆（localStorage 写不进时的兜底 —— 隐私模式下别反复弹）。 */
  private _done = false;
  /** 已收场（幂等：重复收场不重复派事件、不重复拆）。 */
  private _finished = false;
  /** ESC 监听挂在哪（ownerDocument —— 元素自己收不到未聚焦时的事件，见 bindGlobalListeners 注释）。 */
  private _keydownHost: Document | null = null;
  /** layout() 重入守卫（layout 里可能触发滚动，滚动事件又会回调 layout）。 */
  private _layingOut = false;

  connectedCallback(): void {
    if (this._ready) return;
    this._ready = true;
    const root = this.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${TOUR_STYLE}</style>
      <div class="veil" data-role="veil-t"></div>
      <div class="veil" data-role="veil-b"></div>
      <div class="veil" data-role="veil-l"></div>
      <div class="veil" data-role="veil-r"></div>
      <div class="ring" data-role="ring"></div>
      <div class="bubble" data-role="bubble" role="dialog">
        <div class="head"><span class="title" data-role="title"></span><span class="count" data-role="count"></span></div>
        <p class="text" data-role="text"></p>
        <div class="foot"><button type="button" data-role="skip">跳过</button><button type="button" class="next" data-role="next">下一步</button></div>
      </div>`;
    root.querySelector('[data-role="next"]')?.addEventListener('click', () => this.next());
    root.querySelector('[data-role="skip"]')?.addEventListener('click', () => this.finish(true));
    // ESC / resize 两只全局监听见 bindGlobalListeners（@since task_212_02 抽成方法：「重看」会拆了再挂回来）。
    this.bindGlobalListeners();
  }

  disconnectedCallback(): void {
    this._keydownHost?.removeEventListener('keydown', this.onKeydown);
    this._keydownHost = null;
    window.removeEventListener('resize', this.onResize);
    this.ownerDocument?.removeEventListener('scroll', this.onScroll, true);
  }

  /**
   * 挂全局监听（幂等）：ESC 走 ownerDocument、resize 走 window。
   * ESC 挂在 ownerDocument 上，**不挂元素自己**。
   * why：keydown 从「焦点所在元素」向上冒泡 —— 引导没被点过（焦点还在 body）时，
   *   事件永远不会流到这个未聚焦的兄弟节点 → 挂在元素上等于 ESC 永远关不掉引导。
   *   挂在 document 上 = 焦点在哪都能收（与遮挡控制器的 ESC 路由同一条思路）。
   * @since task_212_02 抽成方法：收场会拆掉本体（disconnectedCallback 退过监听），「重看」把本体
   *   挂回来时 connectedCallback 被 `_ready` 守卫跳过 —— 所以 start() 的重挂路径要再调一次本方法，
   *   否则重看那一场 ESC 会失效。
   */
  private bindGlobalListeners(): void {
    if (this._keydownHost) return;
    this._keydownHost = this.ownerDocument;
    this._keydownHost?.addEventListener('keydown', this.onKeydown);
    window.addEventListener('resize', this.onResize);
    // 滚动也重摆位：引导自己会把目标滚进视口（窄屏口径），用户手动滚动也得跟上 ——
    //   否则洞会留在旧位置（遮罩压错地方）。
    // 挂在 document + capture：滚动事件不冒泡，只有 capture 才收得到内层容器的滚动。
    this.ownerDocument?.addEventListener('scroll', this.onScroll, true);
  }

  private onKeydown = (ev: KeyboardEvent): void => {
    if (ev.key !== 'Escape') return;
    // 已退场（隐藏 / 已拆）→ 不再重复收场（免得把标记又写一遍、把已拆的元素再动一次）。
    if (this.hidden || this._finished) return;
    this.finish(true);
  };

  private onResize = (): void => this.layout();

  /** 滚动 ⇒ 重摆位（洞跟着目标走）。 */
  private onScroll = (): void => this.layout();

  /**
   * 读一次性标记（localStorage 旧键；本实例的兜底记忆只在存储不可用时生效）。
   * @since task_212_02：后端在不在、说不说「已走过」，由组合根判定（onboarding-tour-launch.ts）
   *   并经 start() / setDone() 告诉本组件 —— 组件自己不读后端。
   */
  private isDone(): boolean {
    if (this._done) return true;
    try { return globalThis.localStorage?.getItem(ONBOARDING_TOUR_DONE_KEY) === '1'; } catch { return false; }
  }

  /**
   * 写一次性标记（@since task_212_02 按窄口分两路）：
   *   · 有 `backend` ⇒ 写后端、**不写 localStorage**。不等待（收场动作照旧立刻执行），
   *     失败不打扰收场（后端就是真相源，写失败下次启动还会按后端说的办）。
   *   · 没有 `backend` ⇒ 写 localStorage 旧键（写不进就只剩本实例记忆 —— 本次会话内不再弹）。
   */
  private markDone(): void {
    this._done = true;
    if (this.backend) {
      try {
        // 端口同步抛错也吞掉：收场（隐藏 / 派事件 / 拆本体）不许被一次写入拖住或打断。
        void this.backend.save(true).catch(() => undefined);
      } catch { /* 同上：同步抛出走这里。 */ }
      return;
    }
    try { globalThis.localStorage?.setItem(ONBOARDING_TOUR_DONE_KEY, '1'); } catch { /* 存储不可用：兜底记忆已生效。 */ }
  }

  /**
   * 开始走三步（宿主决定何时开始 —— 首启向导走完之后）。已走过 = 不出现。
   * @since task_212_02：`{ force: true }` 跳过「已走过」判断（设置屏「重看」用）。
   *   上一场收场时本体已被拆掉 ⇒ 先挂回宿主并复位收场态 —— 否则「重看」只是一个不在 DOM 里的
   *   看不见的浮层（点了没反应 = 假按钮）。
   */
  start(options: { readonly force?: boolean } = {}): void {
    // 已走过 / 没有步骤 → 不出现，**并把本体拆掉**（@since v3.9，task_152）：
    //   宿主里不留一个「永远不出现、却还在的全屏浮层壳」。
    if ((!options.force && this.isDone()) || this.steps.length === 0) {
      this.remove();
      return;
    }
    // 重看：本体已被上一场收场拆掉 ⇒ 挂回宿主 + 复位收场态 + 重挂全局监听（见 bindGlobalListeners）。
    //   没有 host（未经 mountOnboardingTour，或已 unmount）⇒ 不挂，行为与从前一致（不出现）。
    if (!this.isConnected && this.host) {
      this._finished = false;
      this.host.appendChild(this);
      this.bindGlobalListeners();
    }
    this._index = 0;
    this.hidden = false;
    this.renderStep();
  }

  /** 从宿主上摘掉（宿主在卸载时调）。摘掉后不再认宿主 —— 之后的 start() 不会把本体挂回去。 */
  unmount(): void {
    this.host = null;
    this.remove();
  }

  /**
   * 宿主转述后端「已走过」（@since task_212_02）：只把本实例的「已走过」记忆置真并把本体拆掉。
   *   不写 localStorage、不发事件、不写后端（后端就是真相源，这里只是认账）。
   *   之后 start() 不出现；start({ force: true }) 照常出现（「重看」）。
   */
  setDone(done: true): void {
    if (done) this._done = true;
    this.remove();
  }

  /** 下一步；已是最后一步 → 收场并写一次性标记。 */
  private next(): void {
    if (this._index + 1 >= this.steps.length) {
      this.finish(false);
      return;
    }
    this._index += 1;
    this.renderStep();
  }

  /**
   * 收场：写标记 + 收起 + 派事件 + **把浮层本体拆掉**（skipped=true 表示中途跳过）。
   * 写哪一处由 markDone 按窄口决定（@since task_212_02）：有后端写后端，没有写 localStorage。
   */
  private finish(skipped: boolean): void {
    // 幂等：跳过 / 完成 / ESC 三条路都可能撞上同一个收场动作，只走一遍。
    if (this._finished) return;
    this._finished = true;
    this.markDone();
    this.hidden = true;
    // 派事件在拆之前 —— 监听者在 document 上，靠冒泡收到；先拆就再也冒不上去。
    this.dispatchEvent(
      new CustomEvent(ONBOARDING_TOUR_DONE_EVENT, { bubbles: true, composed: true, detail: { skipped } })
    );
    // ★ 真拆 DOM（@since v3.9，task_152）：只写标记 + hidden 是不够的 ——
    //   宿主里会永久留下一个 `position:fixed; inset:0` 的全屏宿主（显示层虽已隐藏，
    //   但它仍是「一层浮层」：任何按存在性判断的逻辑都会认它；重复挂载时更是两层叠着，
    //   点掉一层还有一层 = 用户看到的「点了跳过浮层不拆」）。
    //   拆掉 = 退场即彻底不存在，底下的交互也就自然全恢复。
    this.remove();
  }

  /** 渲染当前步的文案 + 位置（spotlight 洞 + 气泡）。 */
  private renderStep(): void {
    const step = this.steps[this._index];
    const root = this.shadowRoot;
    if (!step || !root) return;
    const set = (role: string, text: string): void => {
      const el = root.querySelector(`[data-role="${role}"]`);
      if (el) el.textContent = text;
    };
    set('title', step.title);
    set('text', typeof step.text === 'function' ? step.text() : step.text);
    set('count', `${this._index + 1}/${this.steps.length}`);
    set('next', this._index + 1 >= this.steps.length ? '完成' : '下一步');
    this.layout();
  }

  /**
   * 摆位：目标元素上挖洞（洞里照常可看可点），气泡贴在洞边（下方不够就上方）。
   *
   * ★ 窄屏几何口径（@since task_1797203120291_23，640×900 headless Chromium 实测）：
   *   三条规则缺一不可 ——
   *   ① **目标不可达**（不在视口内 / 已折叠 / 没渲染）⇒ 先试着把它滚进视口；
   *      滚不动 ⇒ 退成「不挖洞 + 居中气泡」（既有口径，流程不中断）。
   *      绝不出现「目标在视口外仍开遮罩」—— 那是**整屏压暗 + 一个看不见的聚光环**。
   *   ② **遮罩按当前视口裁剪**：洞的四条边都夹在视口内 ⇒ 四块遮罩加起来
   *      恒等于「视口减去洞」，目标只露一半时洞也只挖到视口边界。
   *   ③ **气泡不越出视口**：左右上下都夹回视口内；长词在气泡里换行（CSS overflow-wrap）。
   *   桌面 1440×900：三个目标本来就完整在视口内 ⇒ 三条规则都不触发 ⇒ 行为逐字不变。
   */
  private layout(): void {
    // 重入守卫：layout() 里可能触发滚动，滚动事件又会回调 layout()。
    if (this._layingOut) return;
    this._layingOut = true;
    try {
      this.doLayout();
    } finally {
      this._layingOut = false;
    }
  }

  /** layout() 的真身（重入守卫在 layout() 里）。 */
  private doLayout(): void {
    const root = this.shadowRoot;
    const step = this.steps[this._index];
    if (!root || !step) return;
    const bubble = root.querySelector<HTMLElement>('[data-role="bubble"]');
    const ring = root.querySelector<HTMLElement>('[data-role="ring"]');
    const veils = (['t', 'b', 'l', 'r'] as const).map(
      (side) => root.querySelector<HTMLElement>(`[data-role="veil-${side}"]`)
    );
    if (!bubble || !ring || veils.some((v) => !v)) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const target = step.target();
    let rect = target?.getBoundingClientRect() ?? null;
    if (!target || !rect || rect.width <= 0 || rect.height <= 0) {
      // 目标不在（还没渲染 / 被藏了）→ 不挖洞，气泡居中，流程不中断。
      this.centerBubble(bubble, vw, vh);
      return;
    }
    // 目标没完整落在视口内（本断点不可达：排在流的下半截 / 被折叠 / 露一半）⇒
    //   先试着把它滚进视口；滚不动（固定定位 / overflow:hidden 的容器）⇒ 退成居中气泡。
    if (!this.fullyInsideViewport(rect, vw, vh)) {
      this.scrollTargetIntoView(target);
      rect = target.getBoundingClientRect();
      if (!this.fullyInsideViewport(rect, vw, vh)) {
        this.centerBubble(bubble, vw, vh);
        return;
      }
    }
    // 洞 = 目标盒往外扩 4px，**再按视口裁剪**；四块遮罩分别盖住洞的上 / 下 / 左 / 右。
    // why 不用「超大 box-shadow 挖洞」：Chromium 画不出 spread 100vmax 的阴影（实测整片被丢弃，
    //   画面看着像没有蒙层）—— 四块遮罩是确定画得出来的做法。
    const x1 = clamp(rect.left - RING_PAD, 0, vw);
    const y1 = clamp(rect.top - RING_PAD, 0, vh);
    const x2 = clamp(rect.right + RING_PAD, 0, vw);
    const y2 = clamp(rect.bottom + RING_PAD, 0, vh);
    const place = (el: HTMLElement, x: number, y: number, w: number, h: number): void => {
      el.style.display = 'block';
      el.style.left = `${x}px`;
      el.style.top = `${y}px`;
      el.style.width = `${w}px`;
      el.style.height = `${h}px`;
    };
    place(veils[0]!, 0, 0, vw, y1);
    place(veils[1]!, 0, y2, vw, Math.max(0, vh - y2));
    place(veils[2]!, 0, y1, x1, Math.max(0, y2 - y1));
    place(veils[3]!, x2, y1, Math.max(0, vw - x2), Math.max(0, y2 - y1));
    ring.style.display = 'block';
    ring.style.left = `${x1}px`;
    ring.style.top = `${y1}px`;
    ring.style.width = `${Math.max(0, x2 - x1)}px`;
    ring.style.height = `${Math.max(0, y2 - y1)}px`;
    // 气泡：贴在洞边（下方不够就上方），**再夹回视口内**（窄屏下洞贴边时不夹就会跑出屏幕）。
    const bubbleW = bubble.offsetWidth || BUBBLE_FALLBACK_W;
    const bubbleH = bubble.offsetHeight || BUBBLE_FALLBACK_H;
    const below = rect.bottom + VIEWPORT_MARGIN;
    const above = rect.top - VIEWPORT_MARGIN - bubbleH;
    const top = clamp(
      below + bubbleH <= vh ? below : above,
      VIEWPORT_MARGIN,
      Math.max(VIEWPORT_MARGIN, vh - bubbleH - VIEWPORT_MARGIN)
    );
    const left = clamp(
      rect.left,
      VIEWPORT_MARGIN,
      Math.max(VIEWPORT_MARGIN, vw - bubbleW - VIEWPORT_MARGIN)
    );
    bubble.style.transform = 'none';
    bubble.style.top = `${top}px`;
    bubble.style.left = `${left}px`;
  }

  /**
   * 退成「不挖洞 + 居中气泡」：遮罩与聚光环全收（**不整屏压暗**），气泡居中且不越出视口。
   * 这是目标不可达时的既有口径（目标不在 → 不挖洞、气泡居中、流程不中断）。
   */
  private centerBubble(bubble: HTMLElement, vw: number, vh: number): void {
    const root = this.shadowRoot;
    for (const side of ['t', 'b', 'l', 'r'] as const) {
      const veil = root?.querySelector<HTMLElement>(`[data-role="veil-${side}"]`);
      if (veil) veil.style.display = 'none';
    }
    const ring = root?.querySelector<HTMLElement>('[data-role="ring"]');
    if (ring) ring.style.display = 'none';
    const bubbleW = bubble.offsetWidth || BUBBLE_FALLBACK_W;
    const bubbleH = bubble.offsetHeight || BUBBLE_FALLBACK_H;
    bubble.style.left = `${clamp(
      vw / 2,
      VIEWPORT_MARGIN,
      Math.max(VIEWPORT_MARGIN, vw - bubbleW / 2 - VIEWPORT_MARGIN)
    )}px`;
    bubble.style.top = `${clamp(
      vh / 2,
      VIEWPORT_MARGIN,
      Math.max(VIEWPORT_MARGIN, vh - bubbleH / 2 - VIEWPORT_MARGIN)
    )}px`;
    bubble.style.transform = 'translate(-50%, -50%)';
  }

  /** 目标盒是否**完整**落在视口内（露一半也不算 —— 半截目标没法当聚光洞）。 */
  private fullyInsideViewport(rect: DOMRect, vw: number, vh: number): boolean {
    return rect.top >= 0 && rect.left >= 0 && rect.bottom <= vh && rect.right <= vw;
  }

  /**
   * 尽力把目标滚进视口（**瞬时**滚动，不做动画）。
   * why 瞬时（behavior:'instant'）：平滑滚动是异步的 ⇒ 紧接着量到的还是旧坐标。
   * why 静默失败：滚不动（固定定位 / overflow:hidden 的容器）不是错误 ⇒ 交给调用方按「不可达」处理。
   */
  private scrollTargetIntoView(target: Element): void {
    if (typeof target.scrollIntoView !== 'function') return;
    try {
      target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    } catch { /* 滚不动 ⇒ 走「不可达」分支（居中气泡）。 */ }
  }
}

/** 注册组件（幂等）。 */
export function defineOnboardingTour(): void {
  if (typeof customElements === 'undefined') return;
  if (customElements.get(ONBOARDING_TOUR_TAG)) return;
  customElements.define(ONBOARDING_TOUR_TAG, StratOnboardingTourElement);
}

/**
 * 把轻引导挂到宿主（组合根的 HUD 宿主）→ 返回组件本体（自带 start / setDone / unmount）。
 * @since task_212_02：`backend` 可选 —— 不传 = 旧的 localStorage 口径（逐字一致）；
 *   传了 = 标记写后端、不写 localStorage。启动要不要弹仍由组合根判定，这里只把窄口交给组件。
 */
export function mountOnboardingTour(
  host: HTMLElement,
  options: {
    readonly steps: readonly OnboardingTourStep[];
    readonly backend?: OnboardingTourBackend;
  }
): StratOnboardingTourElement {
  defineOnboardingTour();
  // 幂等：同一宿主里只留一个引导。
  // why 必须清旧实例：重复挂（重挂载 / HMR 后再挂）会叠出两层聚光 ——
  //   两层一模一样地点同一个「跳过」，点掉上层还剩一层罩着页面（用户实测的「浮层不拆」）。
  for (const stale of Array.from(host.querySelectorAll(ONBOARDING_TOUR_TAG))) {
    stale.remove();
  }
  const element = document.createElement(ONBOARDING_TOUR_TAG) as StratOnboardingTourElement;
  element.steps = options.steps;
  element.backend = options.backend ?? null;
  element.host = host;
  element.hidden = true;
  host.appendChild(element);
  return element;
}
