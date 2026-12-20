/**
 * 文件职责：**会话面板** Web Component（`<strat-session-panel>`）—— 「多会话管理」的 UI 入口：
 *   ① kind 筛选筹码（全部 / 聊天 / 互聊 / 任务 / 编队 / 连接）；
 *   ② 会话列表（core 自动起名的标题 + 状态徽标 + 最近活动时间 + 事件数）；
 *   ③ 进行中会话行内的「中断」钮 → 发 `session.interrupt` 命令（core 状态机裁决）；
 *      被中断的**互聊**会话行内的「恢复」钮 → 发 `session.resume` 命令
 *      （@since v3.47，task_101；续跑由互聊引擎接手，裁决在 core/session + 引擎）；
 *   ④ 点击会话行展开**历史抽屉**：按 kind 路由到对应读取器
 *      （character_chat → 角色对话历史 / peer_chat·task_run → 会话事件流 /
 *        mission_run → 任务单详情引用 / shell_link → 命令行消息投影），滚动到顶加载更早一页；
 *      抽屉里的历史经**阅读列**渲染（@since v3.9 组件接进抽屉，task_1797217288789_5）：
 *        消息分野 / 连续分组 / 跨分钟时间线 / markdown（代码块与表格）/ 长会话窗口化 /
 *        滚动记忆 —— 数据仍来自**同一条真读口**（不新增数据面、不做第二份会话状态）；
 *      展开后把抽屉送进可视区（只挂在展开动作的处理路径上，收起 / 切筛选 / 广播刷新不滚，
 *      mission_1796734849055_11）；
 *      抽屉里每条**会话事件**旁有「从这里分叉」钮（@since v3.48，task_102）→
 *      发 `session.fork` 命令（atSeq = 该事件的 seq，裁决在 core/session 的 manager.fork）。
 *   数据源：WorldState.sessions 订阅（core 广播即刷新，**零轮询**）。
 *   派生逻辑（筛选 / 徽标 / 截断 / 时间 / 两路投影）全在 session-catalog.ts（纯逻辑，可单测）。
 * 来源：docs/SESSION-PLAN.md §4「HUD 会话面板」+ task_095（v3.2a S5）。
 * 输入：注入的依赖（adapter：subscribe 吃 WorldState / dispatch 发命令；history：历史读取口）。
 * 输出：Shadow DOM 面板。
 * 禁止事项：
 *   1. import world/、gateway 内部、phaser、vue、任何 UI 库 —— 铁律；
 *   2. 直接 import core/bus —— 一律经注入的 adapter 订阅状态 / 发命令；
 *   3. 硬编码颜色 / 字体 / 边框 / 圆角 —— 视觉一律引用 --srf-* token（双 token 皮肤：default / pixel 同源）；
 *   4. 编造历史 —— 读取口缺席就说"未附着"，读取失败就说"失败"，绝不拿假数据充数；
 *   5. 泄漏监听器 —— disconnectedCallback 必须退订；
 *   6. 在本组件里跑定时器 / 轮询 —— 刷新只由总线广播驱动。
 *
 * 空态语义（三档，别混）：
 *   - 一条会话都没有 → 引导文案（怎么才会有会话）；
 *   - 筛选档下没有 → 明说"该筛选下没有会话"（是筛选结果，不是没有会话）；
 *   - 历史读不到 → 分「未附着」「不可用」与「读取失败」三档如实说明。
 */

import type { HudCommand, SessionRecord, WorldState } from '../../core/types';
import type { HudBusAdapter } from '../bridge/bus-adapter';
import { defineEmptyState, EMPTY_STATE_TAG } from '../components/empty-state/empty-state';
import { ReadingColumn } from '../components/reading-column/reading-column';
import type { ReadingMessage, ReadingRole } from '../components/reading-column/reading-logic';
import { isNarrowViewport, onNarrowViewportChange } from '../layout/narrow-viewport';
import { MOTION_REDUCED_CSS } from '../theme/motion-tokens';

import {
  SESSION_KIND_FILTERS,
  activeCount,
  canFork,
  canInterrupt,
  canResume,
  formatRelativeTime,
  isResumableHint,
  kindLabel,
  missionReferenceEntries,
  shellLinkEntries,
  statusLabel,
  truncateTitle,
  visibleSessions,
  wholeRowsVisibleHeightPx,
  type SessionHistoryEntry,
  type SessionHistoryPort,
  type SessionKindFilter,
} from './session-catalog';

export const SESSION_PANEL_TAG = 'strat-session-panel';

/** 历史一页的条数（与聊天历史窗口同量级）。 */
export const SESSION_HISTORY_PAGE_SIZE = 50;

/**
 * 面板需要的依赖面。
 * why history 是可选的：读取口缺席（非 Electron / service 未起）时面板仍可用 ——
 *   列表照常显示，只是历史抽屉说"未附着"。缺省 = 不显示假数据。
 */
export interface SessionPanelDeps {
  /** 总线适配器（subscribe 吃状态 / dispatch 发命令）。 */
  readonly adapter: Pick<HudBusAdapter, 'dispatch' | 'subscribe'>;
  /** 历史读取口（两路真 IO）；缺省 = 历史未附着。 */
  readonly history?: SessionHistoryPort;
}

/** 历史抽屉的读态。 */
export type SessionHistoryStatus = 'idle' | 'loading' | 'loaded' | 'error' | 'unattached' | 'unavailable';

/** 抽屉内部状态（一次只展开一条会话）。 */
interface HistoryState {
  readonly sessionId: string;
  readonly entries: readonly SessionHistoryEntry[];
  /** 最早一条的游标（下一段更早的历史从这儿接着读；null = 没有更早的）。 */
  readonly cursor: string | null;
  /** 是否还有更早的一页。 */
  readonly hasEarlier: boolean;
  readonly status: SessionHistoryStatus;
  readonly error: string | null;
}

/** 自定义元素的对外形状（测试与挂载方按它断言）。 */
export interface StratSessionPanelElement extends HTMLElement {
  /** 注入的依赖；在 connected 之前或之后设置都生效。 */
  deps: SessionPanelDeps | null;
  /** 折叠态（折叠时只留标题栏 —— 面板常驻但不抢视野）。 */
  readonly collapsed: boolean;
  toggleCollapsed(): void;
  /** 当前 kind 筛选档。 */
  readonly kindFilter: SessionKindFilter;
  setKindFilter(filter: SessionKindFilter): void;
  /** 当前可见的会话（已筛选 + 已排序）。 */
  readonly visibleSessions: readonly SessionRecord[];
  /** 展开历史的会话 id；未展开为 null。 */
  readonly expandedSessionId: string | null;
  /** 展开某条会话的历史（再点同一行 = 收起）。 */
  expandSession(sessionId: string | null): void;
  /** 抽屉里的历史条目。 */
  readonly historyEntries: readonly SessionHistoryEntry[];
  /** 抽屉读态。 */
  readonly historyStatus: SessionHistoryStatus;
  /** 抽屉错误说明（读失败时）。 */
  readonly historyError: string | null;
  /** 强制重算重渲染。 */
  refresh(): void;
  /** 最近一次收到的 WorldState。 */
  readonly lastState: WorldState | null;
}

/** HTML 文本转义。会话标题 / 消息正文含外部输入，必须转义后才进 innerHTML。 */
function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[c] as string);
}

/** 错误 → 人话（不把 stack 甩给用户）。 */
function describeError(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return '读取失败';
}

/**
 * 读取口产出的**显示名** → 阅读列的视觉身份。
 *
 * why 按显示名映射而不是按会话种类：读取口（app 层）已经把会话事件翻译成了人话
 *   （"建立" / "轮次" / "中断" / "发言"…），面板拿到的是**名字**，不是身份枚举 ——
 *   名字到身份的对应是**呈现判断**，归 hud 决定。
 * why 词表之外一律按 agent（发言侧）：认不出来的名字不作猜（不编一个身份出来）。
 */
const USER_AUTHOR_LABELS: ReadonlySet<string> = new Set(['我', '用户']);
const SYSTEM_AUTHOR_LABELS: ReadonlySet<string> = new Set([
  '系统',
  '建立',
  '轮次',
  '中断',
  '恢复',
  '收尾',
  '开工',
  '步骤',
  '完成',
  '失败',
  '压缩',
]);

/**
 * 显示名 → 阅读列身份（用户 / agent / 系统）。
 * @param author 读取口给的显示名（如"我" / "阿尔法" / "轮次"）。
 */
export function historyAuthorRole(author: string): ReadingRole {
  if (USER_AUTHOR_LABELS.has(author)) return 'user';
  if (SYSTEM_AUTHOR_LABELS.has(author)) return 'system';
  return 'agent';
}

/**
 * 历史条目 → 阅读列消息（纯函数 —— 不碰 DOM、可单测）。
 *
 * why 不新增数据面：输入就是抽屉里已有的那批条目（**同一条真读口**读出来的），
 *   这里只做"条目 → 读面消息"的形状翻译，**不建第二份会话状态**。
 * why 分叉钮挂成行内动作：阅读列只画钮、裁决在别处（动作名与载荷原样交给宿主）。
 */
export function historyEntriesToReadingMessages(
  entries: readonly SessionHistoryEntry[],
  options: { readonly sessionId: string; readonly forkable: boolean },
): ReadingMessage[] {
  return entries.map((entry) => ({
    id: entry.id,
    role: historyAuthorRole(entry.author),
    author: entry.author,
    text: entry.text,
    at: entry.at,
    tone: entry.tone,
    // 分叉入口（@since v3.48，task_102）：只在"这条会话可分叉 + 这条条目带 seq"时出现 ——
    //   角色对话那路的条目没有 seq（分叉复制不到东西，给了就是"点了必被拒"）。
    action:
      options.forkable && entry.seq !== undefined
        ? {
            label: '从这里分叉',
            action: 'fork',
            title: '以这条事件为终点另起一条会话',
            attrs: {
              'data-session': options.sessionId,
              'data-at-seq': String(entry.seq),
            },
          }
        : undefined,
  }));
}

/**
 * 工厂：注册 `<strat-session-panel>`。
 * 幂等（与 defineLogDrawer / defineCommandPanel 同约定）：重复 register 返回已注册构造器。
 */
export function defineSessionPanel(): typeof HTMLElement {
  if (customElements.get(SESSION_PANEL_TAG)) {
    return customElements.get(SESSION_PANEL_TAG) as unknown as typeof HTMLElement;
  }

  class SessionPanel extends HTMLElement implements StratSessionPanelElement {
    private _deps: SessionPanelDeps | null = null;
    private _state: WorldState | null = null;
    private _kindFilter: SessionKindFilter = 'all';
    private _collapsed = true;
    private _expandedId: string | null = null;
    private _history: HistoryState | null = null;
    /** 抽屉里的阅读列实例（重画 / 收起 / 卸载时必须拆 —— 监听器会漏）。 */
    private _readingColumn: ReadingColumn | null = null;
    /** 竞态守卫：切会话后，旧请求的结果必须丢弃（否则会把上一条会话的历史画到新会话下）。 */
    private _historyToken = 0;
    private _unsubscribe: (() => void) | null = null;
    private _listenersBound = false;
    private _filtersSignature: string | null = null;
    private _rowsSignature: string | null = null;
    private _drawerSignature: string | null = null;
    private _renderedState: WorldState | null = null;
    private _renderedKindFilter: SessionKindFilter | null = null;
    private _renderedExpandedId: string | null | undefined = undefined;
    private _renderedVisibleSessions: readonly SessionRecord[] = [];
    /** 窄屏判定（mission_1796617749565_88）：窄屏下面板默认折叠成一行，保住战场中央带。 */
    private _narrow = false;
    /** 窄屏断点监听（跨断点时自动折叠）；退订在 disconnectedCallback —— 不漏订阅。 */
    private _narrowUnsub: (() => void) | null = null;

    // —— 属性面 ——
    get deps(): SessionPanelDeps | null { return this._deps; }
    set deps(value: SessionPanelDeps | null) {
      this._deps = value;
      this.bindDeps();
      this.refresh();
    }

    get collapsed(): boolean { return this._collapsed; }
    get kindFilter(): SessionKindFilter { return this._kindFilter; }
    get visibleSessions(): readonly SessionRecord[] {
      return visibleSessions(this._state?.sessions, this._kindFilter);
    }
    get expandedSessionId(): string | null { return this._expandedId; }
    get historyEntries(): readonly SessionHistoryEntry[] { return this._history?.entries ?? []; }
    get historyStatus(): SessionHistoryStatus { return this._history?.status ?? 'idle'; }
    get historyError(): string | null { return this._history?.error ?? null; }
    get lastState(): WorldState | null { return this._state; }

    connectedCallback(): void {
      // 幂等：hot-reload / 反复挂卸会重复进入，必须能安全重建。
      if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
      // 统一空态组件（task_136）：先注册再渲染（幂等，重复 define 不抛）。
      defineEmptyState();
      this.renderChrome();
      // 窄屏（mission_1796617749565_88）：默认折叠成一行 —— 窄屏下会话面板与任务看板
      //   在流里叠起来会把战场中心盖住（相机中心单位连头顶名牌都读不到）。
      this.bindNarrowViewport();
      // 折叠态同时挂 host 属性（面板外也能看到；CSS 的 :host([collapsed]) 靠它生效）。
      this.toggleAttribute('collapsed', this._collapsed);
      // 挂载前没有 shadowRoot，分区签名必须重来一次才能首绘。
      this.resetRenderCache();
      this.bindDeps();
      this.refresh();
    }

    disconnectedCallback(): void {
      // 资源必须可清理：不退订的话，反复挂卸会把订阅堆成 O(n)。
      this.releaseDeps();
      this._narrowUnsub?.();
      this._narrowUnsub = null;
      this.resetRenderCache();
      this.destroyReadingColumn();
    }

    /**
     * 窄屏断点：窄屏 ⇒ 面板折叠成一行（战场最小可见区的前提）。
     * 宽屏不动 —— 1440 既有布局逐项不变。
     */
    private bindNarrowViewport(): void {
      this._narrow = isNarrowViewport();
      if (this._narrow) this._collapsed = true;
      this.toggleAttribute('collapsed', this._collapsed);
      if (this._narrowUnsub) return;
      this._narrowUnsub = onNarrowViewportChange((narrow) => {
        this._narrow = narrow;
        if (!narrow) return;      // 变宽：不改用户的折叠意图
        this._collapsed = true;   // 变窄：自动折叠（保战场可见）
        this.toggleAttribute('collapsed', true);
        this.refresh();
      });
    }

    // —— 交互 ——
    toggleCollapsed(): void {
      this._collapsed = !this._collapsed;
      // 同时挂 host 属性：面板外（样式 / 测试 / 布局）也能看到折叠态。
      this.toggleAttribute('collapsed', this._collapsed);
      this.refresh();
    }

    setKindFilter(filter: SessionKindFilter): void {
      if (this._kindFilter === filter) return;
      this._kindFilter = filter;
      // 换档后抽屉里那条会话可能已不在可见列表 —— 收起它（别留一条看不见的展开态）。
      if (this._expandedId && !this.visibleSessions.some((s) => s.id === this._expandedId)) {
        this.expandSession(null);
        return;
      }
      this.refresh();
    }

    expandSession(sessionId: string | null): void {
      // 再点同一行 = 收起（next 取反；null 永远表示"收起"，不递归）。
      const next = this._expandedId === sessionId ? null : sessionId;
      this._expandedId = next;
      this._history = null;
      if (next === null) {
        this.refresh();
        return;
      }
      const session = this.sessionById(next);
      if (!session) {
        this._expandedId = null;
        this.refresh();
        return;
      }
      // reveal：展开动作 ⇒ 这次读取的每次重画之后都把抽屉送进可视区（抽屉排在行列表后面，
      //   右栏槽位自己会滚 —— 不送的话点完行只露出几像素）。
      void this.loadHistoryPage(next, undefined, 'first', true);
    }

    refresh(): void {
      this.render();
    }

    // —— 订阅生命周期 ——
    private bindDeps(): void {
      if (!this.isConnected || !this._deps || this._unsubscribe) return;
      this._unsubscribe = this._deps.adapter.subscribe((state) => {
        this._state = state;
        this.refresh();
      });
    }

    private releaseDeps(): void {
      if (!this._unsubscribe) return;
      this._unsubscribe();
      this._unsubscribe = null;
    }

    private sessionById(sessionId: string): SessionRecord | null {
      return (this._state?.sessions ?? []).find((s) => s.id === sessionId) ?? null;
    }

    // —— 历史读取（kind 路由）——
    /**
     * 读一页历史。**kind 路由**在这一处收口：
     *   character_chat → 角色对话历史（读取口）；
     *   peer_chat / task_run → 会话事件流（读取口）；
     *   mission_run → 任务单详情引用（WorldState 投影，不走 IO）；
     *   shell_link → 命令行消息投影（WorldState 投影，不走 IO）。
     * 返回四档结果：读到了 / 未附着 / 不可用 / 读失败 —— 各档文案与重试入口不混同。
     */
    private async readHistory(
      session: SessionRecord,
      before?: string
    ): Promise<
      | { readonly kind: 'ok'; readonly entries: readonly SessionHistoryEntry[] }
      | { readonly kind: 'unattached'; readonly reason: string }
      | { readonly kind: 'unavailable'; readonly reason: string }
      | { readonly kind: 'error'; readonly reason: string }
    > {
      const port = this._deps?.history;
      try {
        switch (session.kind) {
          case 'character_chat': {
            const reader = port?.loadCharacterChat;
            if (!reader) return { kind: 'unattached', reason: '对话历史暂时读不到（服务未接入）' };
            const characterId = session.participants[0] ?? session.refId ?? '';
            if (!characterId) return { kind: 'unattached', reason: '这条会话没有角色标识，读不到历史' };
            return { kind: 'ok', entries: await reader(characterId, SESSION_HISTORY_PAGE_SIZE, before) };
          }
          case 'peer_chat':
          case 'task_run': {
            const reader = port?.loadSessionEvents;
            if (!reader) return { kind: 'unattached', reason: '这段会话的记录暂时读不到（服务未接入）' };
            return { kind: 'ok', entries: await reader(session.id, SESSION_HISTORY_PAGE_SIZE, before) };
          }
          case 'mission_run':
            return { kind: 'ok', entries: missionReferenceEntries(session, this._state) };
          case 'shell_link':
            return { kind: 'ok', entries: shellLinkEntries(session, this._state) };
          default:
            return { kind: 'unattached', reason: '未知的会话种类，读不到历史' };
        }
      } catch (error: unknown) {
        const unavailable =
          typeof error === 'object' && error !== null &&
          (error as { readonly code?: unknown }).code === 'unavailable';
        return { kind: unavailable ? 'unavailable' : 'error', reason: describeError(error) };
      }
    }

    /**
     * 读一页历史并落到抽屉状态（'first' = 换页重读；'earlier' = 往前翻一页并前插）。
     * reveal = 展开动作传入 true：**这一次读取的每次重画之后**都把抽屉送进可视区 ——
     *   读取中一帧、读取结束一帧（抽屉在第二帧才长到完整高度，只送第一帧的话装满内容的抽屉仍会被裁）。
     *   翻页（loadEarlier）/ 重试（retry）走缺省 false：那是抽屉里的操作，不许拽用户的滚动位置；
     *   收起 / 切筛选 / 状态广播根本不经过这里 —— 通用 refresh() 永远不滚屏。
     */
    private async loadHistoryPage(
      sessionId: string,
      before: string | undefined,
      mode: 'first' | 'earlier',
      reveal = false,
    ): Promise<void> {
      const session = this.sessionById(sessionId);
      if (!session) return;
      const token = ++this._historyToken;
      const repaint = (): void => {
        this.refresh();
        if (reveal) this.revealDrawer();
      };
      const previous = this._history;
      this._history = {
        sessionId,
        entries: mode === 'earlier' ? previous?.entries ?? [] : [],
        cursor: mode === 'earlier' ? previous?.cursor ?? null : null,
        hasEarlier: mode === 'earlier' ? previous?.hasEarlier ?? false : false,
        status: 'loading',
        error: null,
      };
      repaint();

      const result = await this.readHistory(session, before);
      if (token !== this._historyToken) return; // 竞态：已切到别的会话，丢弃本次结果

      if (result.kind === 'unattached') {
        this._history = {
          sessionId,
          entries: [],
          cursor: null,
          hasEarlier: false,
          status: 'unattached',
          error: result.reason,
        };
        repaint();
        return;
      }
      if (result.kind === 'error' || result.kind === 'unavailable') {
        this._history = {
          sessionId,
          entries: mode === 'earlier' ? previous?.entries ?? [] : [],
          cursor: mode === 'earlier' ? previous?.cursor ?? null : null,
          hasEarlier: mode === 'earlier' ? previous?.hasEarlier ?? false : false,
          status: result.kind === 'unavailable' ? 'unavailable' : 'error',
          error: result.reason,
        };
        repaint();
        return;
      }

      const merged =
        mode === 'earlier' ? [...result.entries, ...(previous?.entries ?? [])] : [...result.entries];
      const oldest = merged[0];
      this._history = {
        sessionId,
        entries: merged,
        cursor: oldest?.cursor ?? null,
        // 满页 = 可能还有更早的（与聊天抽屉同一口径）；不满页 = 到底了。
        hasEarlier: result.entries.length >= SESSION_HISTORY_PAGE_SIZE,
        status: 'loaded',
        error: null,
      };
      repaint();
    }

    /**
     * 把历史抽屉送进可视区（mission_1796734849055_11）。
     * why 只由展开动作的处理路径调（expandSession → loadHistoryPage(reveal)）：抽屉在文档流里排在
     *   行列表**后面**、右栏槽位自己会滚 —— 不送的话点完行只露出几像素，用户得自己在右栏里再滚一下。
     * why block: 'nearest'：只滚非滚不可的那一段（抽屉已经在可视区就一步不动）；槽位 / 右栏各层
     *   滚动容器由浏览器一并处理，不在面板里另记一份滚动账。
     * 不传 behavior：保持缺省瞬时滚动 —— 任何动效档下都不平滑滚动，reduced-motion 口径自然成立。
     * typeof 守卫：jsdom 没实现 scrollIntoView（单测环境不滚屏，滚不了也不该炸）。
     * 抽屉不在（面板收起 / 读取在路上时已被收起）就什么都不做 —— 迟到的读取结果不会把页面拽回去。
     */
    private revealDrawer(): void {
      const drawer = this.shadowRoot?.querySelector<HTMLElement>('[data-role="drawer"]');
      if (drawer && typeof drawer.scrollIntoView === 'function') drawer.scrollIntoView({ block: 'nearest' });
    }

    /** 往前翻一页（滚动到顶 / 点「加载更早」）。 */
    private loadEarlier(): void {
      const history = this._history;
      if (!history || !history.hasEarlier || history.status === 'loading') return;
      if (!history.cursor) return;
      const body = this.drawerScrollElement();
      const prevHeight = body?.scrollHeight ?? 0;
      const prevTop = body?.scrollTop ?? 0;
      void this.loadHistoryPage(history.sessionId, history.cursor, 'earlier').then(() => {
        // 前插后把视口锚回原处（否则新内容一进来就把用户顶走）。
        const after = this.drawerScrollElement();
        if (after) after.scrollTop = Math.max(0, after.scrollHeight - prevHeight + prevTop);
      });
    }

    /**
     * 抽屉里的**滚动容器**（前插锚点用）。
     *
     * why 是阅读列的列表而不是抽屉体：抽屉里的历史现在由阅读列渲染，
     *   滚动条长在阅读列自己的列表上（.rc-list）—— 抽屉体只当外壳
     *   （双滚动条 = 两个滚动区域抢同一段内容，用户永远对不齐位置）。
     * why 保留抽屉体作兑底：阅读列没挂上时（空历史 / 读取中）不让锚点算错。
     */
    private drawerScrollElement(): HTMLElement | null {
      const root = this.shadowRoot;
      if (!root) return null;
      return (
        root.querySelector<HTMLElement>('[data-role="rc-list"]') ??
        root.querySelector<HTMLElement>('[data-role="drawer-body"]')
      );
    }

    /** 中断一条会话：发 session.interrupt 命令（裁决在 core/session 的状态机里）。 */
    private interrupt(sessionId: string): void {
      const adapter = this._deps?.adapter;
      if (!adapter) return;
      const command: HudCommand = { type: 'session.interrupt', sessionId };
      adapter.dispatch(command);
    }

    /**
     * 恢复一条被中断的互聊会话：发 session.resume 命令（@since v3.47，task_101）。
     * why 与「中断」同一模式：面板只**发命令**，不自己裁决能不能恢复 ——
     *   准入（kind / 状态 / 角色是否还在场）由 core/session 的状态机与互聊引擎裁决，
     *   面板若自己判断就会与真相分叉（"按钮能点但点了必被拒"是最伤的一种体验）。
     */
    private resume(sessionId: string): void {
      const adapter = this._deps?.adapter;
      if (!adapter) return;
      const command: HudCommand = { type: 'session.resume', sessionId };
      adapter.dispatch(command);
    }

    /**
     * 从某条事件分叉：发 session.fork 命令（@since v3.48，task_102 / v3.2b-B3）。
     *
     * atSeq = 那条事件的 seq（**含**该序号）—— 面板只负责把"从哪儿分叉"说清楚，
     *   能不能分叉、复制多少、标题怎么继承全由 core/session 的 manager.fork 裁决
     *   （面板自己判就会与真相分叉：给出"点了必被拒"的按钮是最伤的一种体验）。
     */
    private fork(sessionId: string, atSeq: number): void {
      const adapter = this._deps?.adapter;
      if (!adapter) return;
      const command: HudCommand = { type: 'session.fork', sessionId, atSeq };
      adapter.dispatch(command);
    }

    // —— 渲染 ——
    private resetRenderCache(): void {
      this._filtersSignature = null;
      this._rowsSignature = null;
      this._drawerSignature = null;
      this._renderedState = null;
      this._renderedKindFilter = null;
      this._renderedExpandedId = undefined;
      this._renderedVisibleSessions = [];
      this.destroyReadingColumn();
    }

    private rowsRenderSignature(visible: readonly SessionRecord[], total: number): string {
      return JSON.stringify({
        total,
        expandedId: this._expandedId,
        rows: visible.map((record) => ({
          id: record.id,
          kind: record.kind,
          status: record.status,
          title: record.title,
          createdAt: record.createdAt,
          lastEventAt: record.lastEventAt,
          eventCount: record.eventCount,
        })),
      });
    }

    private drawerRenderSignature(): string {
      const session = this._expandedId ? this.sessionById(this._expandedId) : null;
      return JSON.stringify({
        expandedId: this._expandedId,
        session: session ? { id: session.id, kind: session.kind, title: session.title } : null,
        history: this._history,
      });
    }

    private renderChrome(): void {
      const root = this.shadowRoot;
      if (!root) return;

      root.innerHTML = `
        <style>
          :host { all: initial; display: block; min-width: 0; }
          .panel {
            display: grid;
            /* 单列轨道 = minmax(0, 1fr)：**不许被内容的最小宽度撑大** ——
               auto 轨道会让一行不换行的长内容（长 URL / 长标识符 / 代码块）
               把整块面板顶宽，内容横向溢出容器（面板在右栏里只有 300~360px）。 */
            grid-template-columns: minmax(0, 1fr);
            min-width: 0;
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
            font-size: var(--srf-font-size-body);
            line-height: var(--srf-line-height-body);
          }
          .head { display: flex; align-items: center; gap: var(--srf-spacing-sm); min-width: 0; }
          .title { flex: none; font-size: var(--srf-font-size-title); font-weight: var(--srf-font-weight-semibold); }
          /* 摘要行：flex: 1 1 0 + min-width:0 —— 宽的那份让给摘要，
             窄的时候摘要自己截断（ellipsis），绝不把标题栏顶宽。 */
          .summary { flex: 1 1 0; min-width: 0; color: var(--srf-text-muted); font-size: var(--srf-font-size-caption); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
          button.chip {
            flex: none;
            padding: var(--srf-spacing-xs) var(--srf-spacing-sm);
            background: var(--srf-panel-elevated);
            color: var(--srf-text-muted);
            border: var(--srf-border-width) solid var(--srf-border);
            border-radius: var(--srf-radius);
            font-family: var(--srf-font-ui);
            font-size: var(--srf-font-size-caption);
            cursor: pointer;
            transition: color var(--srf-motion-hover), background var(--srf-motion-hover), border-color var(--srf-motion-hover);
          }
          button.chip:hover { color: var(--srf-text); border-color: var(--srf-border-strong); }
          button.chip:active { background: var(--srf-panel); }
          button.chip:focus-visible { outline: var(--srf-border-width) solid var(--srf-accent); outline-offset: var(--srf-spacing-xxs); }
          button.chip[aria-pressed="true"] { color: var(--srf-accent); border-color: var(--srf-accent); }
          .body {
            display: grid;
            grid-template-columns: minmax(0, 1fr);
            gap: var(--srf-spacing-sm);
            min-height: 0;
            /* 出入场过渡（@since v3.6）：展开 / 收起各有 200ms 淡入淡出（--srf-motion-panel）。
               why 用 allow-discrete + @starting-style：display:none 会掐断过渡，
               改成离散过渡后收起能播完淡出、展开能播淡入（纯 CSS，无 JS 计时器）。 */
            opacity: 1;
            /* 基态不写 transform（task_1797229384787_24）：恒等的 translateY(0) 计算出来也是
               matrix(...) ⇒ 非 none ⇒ .body 永久自成 stacking context，把历史抽屉
               （.drawer，overlay 档 45）困在面板局部上下文里，窄屏下压不过 fixed 的
               角件小地图（sticky 档 40）。收起/展开的位移过渡不受影响 —— 从
               translateY(-6px)（@starting-style / 折叠态）到 none 照常插值；
               过渡进行中的 200ms 里短暂成栈无碍（那时抽屉本来就是收着的）。 */
            transition: opacity var(--srf-motion-panel), transform var(--srf-motion-panel), display var(--srf-motion-panel) allow-discrete;
          }
          :host([collapsed]) .body { display: none; opacity: 0; transform: translateY(-6px); }
          @starting-style {
            .body { opacity: 0; transform: translateY(-6px); }
          }
          .filters { display: flex; flex-wrap: wrap; gap: var(--srf-spacing-xs); }
          .rows { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--srf-spacing-xxs); max-height: 16em; overflow: auto; contain: layout paint; scrollbar-width: thin; scrollbar-color: var(--srf-border-strong) transparent; }
          .rows::-webkit-scrollbar { width: var(--srf-spacing-sm); }
          .rows::-webkit-scrollbar-thumb { background: var(--srf-border-strong); border-radius: var(--srf-radius-pill); }
          .row {
            display: grid;
            /* 1fr → minmax(0, 1fr)：标题列可以缩到 0（标题自己 ellipsis），
               徽标列（auto）保持原宽 —— 行不会被长标题顶宽。 */
            grid-template-columns: minmax(0, 1fr) auto;
            align-items: center;
            gap: var(--srf-spacing-xxs) var(--srf-spacing-xs);
            padding: var(--srf-spacing-xs);
            border-radius: var(--srf-radius);
            background: var(--srf-panel-elevated);
            border: var(--srf-border-width) solid transparent;
            content-visibility: auto;
            contain-intrinsic-size: auto 60px;
          }
          .row[data-expanded="true"] { border-color: var(--srf-accent); }
          .row-main {
            grid-column: 1;
            display: grid;
            grid-template-columns: minmax(0, 1fr) auto;
            gap: var(--srf-spacing-xxs) var(--srf-spacing-xs);
            align-items: center;
            min-width: 0;
            padding: 0;
            background: none;
            border: none;
            color: inherit;
            font-family: var(--srf-font-ui);
            font-size: var(--srf-font-size-body);
            text-align: left;
            cursor: pointer;
          }
          .row-main:focus-visible { outline: var(--srf-border-width) solid var(--srf-accent); outline-offset: var(--srf-spacing-xxs); }
          .row-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
          .row-meta { grid-column: 1 / -1; min-width: 0; color: var(--srf-text-muted); font-size: var(--srf-font-size-caption); overflow-wrap: anywhere; }
          .badge { padding: var(--srf-spacing-xxs) var(--srf-spacing-xs); border: var(--srf-border-width) solid var(--srf-border-strong); border-radius: var(--srf-radius-pill); font-size: var(--srf-font-size-caption); white-space: nowrap; }
          .badge[data-kind="character_chat"] { color: var(--srf-accent); border-color: var(--srf-accent); }
          .badge[data-kind="peer_chat"] { color: var(--srf-success); border-color: var(--srf-success); }
          .badge[data-kind="task_run"] { color: var(--srf-badge-accent, var(--srf-accent)); border-color: var(--srf-border-strong); }
          .badge[data-kind="mission_run"] { color: var(--srf-badge-accent, var(--srf-accent)); border-color: var(--srf-border-strong); }
          .badge[data-kind="shell_link"] { color: var(--srf-text-muted); }
          .badge.status[data-status="active"] { color: var(--srf-success); border-color: var(--srf-success); }
          .badge.status[data-status="idle"] { color: var(--srf-text-muted); }
          .badge.status[data-status="interrupted"] { color: var(--srf-warn); border-color: var(--srf-warn); }
          .badge.status[data-status="closed"] { color: var(--srf-text-disabled); }
          .row-hint { grid-column: 1 / -1; color: var(--srf-warn); font-size: var(--srf-font-size-caption); }
          button.interrupt {
            grid-column: 2;
            padding: var(--srf-spacing-xxs) var(--srf-spacing-xs);
            background: var(--srf-panel-elevated);
            color: var(--srf-danger);
            border: var(--srf-border-width) solid var(--srf-danger);
            border-radius: var(--srf-radius);
            font-family: var(--srf-font-ui);
            font-size: var(--srf-font-size-caption);
            cursor: pointer;
          }
          button.interrupt:hover { background: var(--srf-danger); color: var(--srf-bg); }
          button.interrupt:focus-visible { outline: var(--srf-border-width) solid var(--srf-accent); outline-offset: var(--srf-spacing-xxs); }
          button.resume {
            grid-column: 2;
            padding: var(--srf-spacing-xxs) var(--srf-spacing-xs);
            background: var(--srf-panel-elevated);
            color: var(--srf-success);
            border: var(--srf-border-width) solid var(--srf-success);
            border-radius: var(--srf-radius);
            font-family: var(--srf-font-ui);
            font-size: var(--srf-font-size-caption);
            cursor: pointer;
          }
          button.resume:hover { background: var(--srf-success); color: var(--srf-bg); }
          button.resume:focus-visible { outline: var(--srf-border-width) solid var(--srf-accent); outline-offset: var(--srf-spacing-xxs); }
          .empty { color: var(--srf-text-muted); font-size: var(--srf-font-size-sm); text-align: center; padding: var(--srf-spacing-lg) var(--srf-spacing-sm); border: var(--srf-border-width) dashed var(--srf-border); border-radius: var(--srf-radius); }
          .drawer {
            display: grid;
            grid-template-columns: minmax(0, 1fr);
            gap: var(--srf-spacing-xs);
            padding: var(--srf-spacing-sm);
            border: var(--srf-border-width) solid var(--srf-border);
            border-radius: var(--srf-radius);
            background: var(--srf-panel-elevated);
            /* 焦点浮层档（overlay）：窄屏（container query ≤700px）下抽屉在面板文档流里，
               压不过 fixed 的角件小地图（sticky 档 40）——抽屉展开时要盖住它（语义见
               theme/layer-tokens.ts：overlay 档 = 焦点浮层，压住角件）。position:relative
               让 z-index 在本面板内生效，不抬高整条面板。 */
            position: relative;
            z-index: var(--srf-z-overlay, 45);
          }
          .drawer-head { display: flex; align-items: center; gap: var(--srf-spacing-xs); min-width: 0; }
          .drawer-title { flex: 1 1 0; min-width: 0; font-size: var(--srf-font-size-body); font-weight: var(--srf-font-weight-semibold); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
          /* 抽屉体：现在只是**外壳** —— 滚动条长在阅读列自己的列表上（.rc-list）。
             why 不再自己滚：双滚动条（抽屉体一个 + 阅读列一个）会让用户永远对不齐位置。
             why min-width: 0：抽屉体是网格轨道，不给 0 就可能被内容的 min-width 顶宽。 */
          .drawer-body { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--srf-spacing-xxs); min-width: 0; }
          /* 阅读列宿主（内容由 ReadingColumn 挂进来；.rc-* 样式由阅读列自己注入）。 */
          .drawer-reading { min-width: 0; }
          /* 阅读列自己滚：上限沿用抽屉原来的 14em 预算（抽屉高度不因历史变长而变）。
             why 要覆盖：.rc-list 缺省是 flex: 1 1 auto（高度由父级定）——
             这里给一个确定的上限，它才成为滚动容器（滚动到顶 = 加载更早一页）。 */
          .drawer-reading .rc-list { max-height: 14em; }
          .drawer-note { color: var(--srf-text-muted); font-size: var(--srf-font-size-caption); text-align: center; padding: var(--srf-spacing-xs); }
        ${MOTION_REDUCED_CSS}
        </style>
        <div class="panel" part="panel">
          <div class="head">
            <span class="title">会话</span>
            <span class="summary" data-role="summary">等待世界状态…</span>
            <button type="button" class="chip" data-action="collapse" aria-expanded="true" aria-controls="session-panel-body">展开</button>
          </div>
          <div class="body" data-role="body" id="session-panel-body">
            <div class="body-main" data-role="body-main"></div>
          </div>
        </div>
      `;

      if (!this._listenersBound) {
        this._listenersBound = true;

        // 事件委托：一个监听器管住筹码 / 行 / 抽屉里的所有动作（避免每次重画都重新绑）。
        root.addEventListener('click', (ev: Event) => {
          const target = ev.target as HTMLElement | null;
          if (!target) return;
          const holder = target.closest?.('[data-action]') as HTMLElement | null;
          if (!holder) return;
          const action = holder.getAttribute('data-action');
          const sessionId = holder.getAttribute('data-session') ?? '';
          if (action === 'collapse') this.toggleCollapsed();
          else if (action === 'filter') {
            const kind = holder.getAttribute('data-kind') as SessionKindFilter | null;
            if (kind) this.setKindFilter(kind);
          } else if (action === 'expand') this.expandSession(sessionId);
          else if (action === 'interrupt') this.interrupt(sessionId);
          else if (action === 'resume') this.resume(sessionId);
          else if (action === 'fork') {
            // atSeq 从按钮上读（每条事件一个钮，值 = 该事件的 seq）。
            const atSeq = Number.parseInt(holder.getAttribute('data-at-seq') ?? '', 10);
            if (Number.isFinite(atSeq)) this.fork(sessionId, atSeq);
          }
          else if (action === 'close-drawer') this.expandSession(null);
          else if (action === 'load-earlier') this.loadEarlier();
          else if (action === 'retry') {
            const history = this._history;
            if (history) void this.loadHistoryPage(history.sessionId, undefined, 'first');
          }
        });

        // 滚动到顶 = 加载更早一页（与聊天抽屉同一交互口径）。
        root.addEventListener('scroll', (ev: Event) => {
          const target = ev.target as HTMLElement | null;
          if (target?.dataset?.role !== 'drawer-body') return;
          if (target.scrollTop !== 0) return;
          this.loadEarlier();
        }, true);
      }
    }

    private render(): void {
      const root = this.shadowRoot;
      if (!root) return;

      const summary = root.querySelector('[data-role="summary"]');
      const collapseBtn = root.querySelector<HTMLButtonElement>('button[data-action="collapse"]');
      if (collapseBtn) {
        const collapseText = this._collapsed ? '展开' : '收起';
        if (collapseBtn.textContent !== collapseText) collapseBtn.textContent = collapseText;
        // 折叠入口的展开态（可发现 + 读屏可读）：钮是原生 button ⇒ Tab 可达、Enter/Space 触发。
        const expanded = String(!this._collapsed);
        if (collapseBtn.getAttribute('aria-expanded') !== expanded) {
          collapseBtn.setAttribute('aria-expanded', expanded);
        }
      }

      const sessions = this._state?.sessions ?? [];
      const rowInputsChanged =
        this._renderedState !== this._state ||
        this._renderedKindFilter !== this._kindFilter ||
        this._renderedExpandedId !== this._expandedId;
      if (rowInputsChanged) this._renderedVisibleSessions = this.visibleSessions;
      const visible = this._renderedVisibleSessions;
      const summaryText = this._state === null
        ? '等待世界状态…'
        : `${visible.length} / ${sessions.length} 条 · ${activeCount(sessions)} 进行中`;
      if (summary && summary.textContent !== summaryText) summary.textContent = summaryText;

      const main = root.querySelector<HTMLElement>('[data-role="body-main"]');
      if (!main) return;
      if (this._collapsed) {
        main.innerHTML = '';
        this.resetRenderCache();
        return;
      }

      let filtersSlot = main.querySelector<HTMLElement>('[data-role="filters-slot"]');
      let rowsSlot = main.querySelector<HTMLElement>('[data-role="rows-slot"]');
      let drawerSlot = main.querySelector<HTMLElement>('[data-role="drawer-slot"]');
      if (!filtersSlot || !rowsSlot || !drawerSlot) {
        main.innerHTML = `
          <div data-role="filters-slot"></div>
          <div data-role="rows-slot"></div>
          <div data-role="drawer-slot"></div>
        `;
        filtersSlot = main.querySelector<HTMLElement>('[data-role="filters-slot"]');
        rowsSlot = main.querySelector<HTMLElement>('[data-role="rows-slot"]');
        drawerSlot = main.querySelector<HTMLElement>('[data-role="drawer-slot"]');
        this._filtersSignature = null;
        this._rowsSignature = null;
        this._drawerSignature = null;
      }
      if (!filtersSlot || !rowsSlot || !drawerSlot) return;

      if (this._filtersSignature !== this._kindFilter) {
        filtersSlot.innerHTML = this.renderFilters();
        this._filtersSignature = this._kindFilter;
      }
      if (rowInputsChanged || this._rowsSignature === null) {
        const rowsSignature = this.rowsRenderSignature(visible, sessions.length);
        if (this._rowsSignature !== rowsSignature) {
          rowsSlot.innerHTML = this.renderRows(visible, sessions.length);
          this._rowsSignature = rowsSignature;
          this.fitRowsToWholeRows();
        }
      }
      this._renderedState = this._state;
      this._renderedKindFilter = this._kindFilter;
      this._renderedExpandedId = this._expandedId;
      const drawerSignature = this.drawerRenderSignature();
      if (this._drawerSignature !== drawerSignature) {
        // 旧列先拆（宿主即将被替换 —— 不拆就会漏监听器）。
        this.destroyReadingColumn();
        drawerSlot.innerHTML = this.renderDrawer();
        this._drawerSignature = drawerSignature;
        this.mountReadingColumn();
      }
    }

    /**
     * 让会话列表的可见高度落在**整行**边界上（mission_1796679059484_7 / ④）。
     *
     * why：列表是滚动容器，容器底缘落在行与行之间时，最后一行会被从中间切开 ——
     * 被切掉的正是那行「x 分钟前 · N 事件」（时间信息丢一半）。收到整行边界后，
     * 末行要么整行可见、要么整行在折叠线以下，不会被切半。
     *
     * why 量出来而不是写死行数：行高随内容变（标题长短、有没有「已中断」提示行），
     * 写死的行数只对某一种内容成立。
     *
     * why 先清掉内联值再量：预算取自 CSS 的 max-height；若拿上一轮写进去的内联值
     * 当预算，列表会**逐轮缩水**（224 → 158 → 79 → 0）。清掉内联值再量 ⇒ 预算恒为
     * CSS 的那一档。
     *
     * why 只量到第一行放不下为止：200 条会话全量测量 = 每次重绘 200 次布局读。
     */
    private fitRowsToWholeRows(): void {
      const rows = this.shadowRoot?.querySelector<HTMLElement>('[data-role="rows"]');
      if (!rows) return;
      rows.style.maxHeight = ''; // 回到 CSS 的预算档（别把上一轮的内联值当预算）。
      const style = getComputedStyle(rows);
      const budget = Number.parseFloat(style.maxHeight);
      if (!Number.isFinite(budget) || budget <= 0) return;
      const gap = Number.parseFloat(style.rowGap) || 0;
      const heights: number[] = [];
      let total = 0;
      for (const row of Array.from(rows.querySelectorAll<HTMLElement>('[data-role="row"]'))) {
        const height = row.getBoundingClientRect().height;
        heights.push(height);
        total += height + (heights.length > 1 ? gap : 0);
        if (total > budget) break; // 够不着预算就停（200 条全量测量太贵）。
      }
      rows.style.maxHeight = `${wholeRowsVisibleHeightPx(heights, gap, budget)}px`;
    }

    /** 筛选筹码行（全部 + 五种 kind）。 */
    private renderFilters(): string {
      const chips = SESSION_KIND_FILTERS.map(
        (spec) =>
          `<button type="button" class="chip" data-action="filter" data-kind="${escapeHtml(spec.id)}" aria-pressed="${this._kindFilter === spec.id}">${escapeHtml(spec.label)}</button>`
      ).join('');
      return `<div class="filters" data-role="filters">${chips}</div>`;
    }

    /** 会话行列表（含空态）。 */
    private renderRows(visible: readonly SessionRecord[], total: number): string {
      if (total === 0) {
        // 统一空态组件（@since v3.8，task_136）：与会话/日志/角色各面板同一套版式。
        return `<${EMPTY_STATE_TAG} data-role="empty">还没有会话。<br/>发起角色对话、互聊或任务后，会话会出现在这里（可中断、可查历史）。</${EMPTY_STATE_TAG}>`;
      }
      if (visible.length === 0) {
        return `<${EMPTY_STATE_TAG} data-role="empty">该筛选下没有会话</${EMPTY_STATE_TAG}>`;
      }
      const now = Date.now();
      const rows = visible.map((record) => this.renderRow(record, now)).join('');
      return `<div class="rows" data-role="rows">${rows}</div>`;
    }

    private renderRow(record: SessionRecord, now: number): string {
      const expanded = this._expandedId === record.id;
      const title = truncateTitle(record.title);
      const meta = `${formatRelativeTime(record.lastEventAt, now)} · ${record.eventCount} 事件`;
      const hint = isResumableHint(record)
        ? `<span class="row-hint" data-role="resumable-hint">${canResume(record) ? '已中断 · 可恢复续聊' : '已中断'}</span>`
        : '';
      const interrupt = canInterrupt(record)
        ? `<button type="button" class="interrupt" data-action="interrupt" data-session="${escapeHtml(record.id)}">中断</button>`
        : '';
      // 恢复钮（@since v3.47，task_101）：只给「被中断的互聊会话」（canResume 的判定在 catalog）。
      //   与「中断」钮互斥 —— 一行最多一个动作钮（两个都占 grid-column 2）。
      const resume = canResume(record)
        ? `<button type="button" class="resume" data-action="resume" data-session="${escapeHtml(record.id)}">恢复</button>`
        : '';
      return `
        <div class="row" data-role="row" data-session="${escapeHtml(record.id)}" data-kind="${escapeHtml(record.kind)}" data-status="${escapeHtml(record.status)}" data-expanded="${expanded}">
          <button type="button" class="row-main" data-action="expand" data-session="${escapeHtml(record.id)}">
            <span class="row-title" title="${escapeHtml(record.title)}">${escapeHtml(title)}</span>
            <span class="badge" data-kind="${escapeHtml(record.kind)}">${escapeHtml(kindLabel(record.kind))}</span>
            <span class="badge status" data-role="status-badge" data-status="${escapeHtml(record.status)}">${escapeHtml(statusLabel(record.status))}</span>
            <span class="row-meta" data-role="row-meta">${escapeHtml(meta)}</span>
          </button>
          ${hint}
          ${interrupt}
          ${resume}
        </div>
      `;
    }

    /**
     * 把抽屉里的历史接进**阅读列**（task_1797217288789_5）。
     *
     * why 是阅读列而不是自己拼 DOM：消息分野 / 连续分组 / 跨分钟时间线 /
     *   markdown（代码块与表格）/ 长会话窗口化 / 滚动记忆 —— 这些能力已经在
     *   `src/hud/components/reading-column/` 里（原先零引用，现接进抽屉）。
     * why data-role 沿用 entry / entry-text / entry-author / entry-time：
     *   抽屉的既有断言（与外部读口）认这些名字 —— **渲染换了，契约没换**。
     * why 滚动记忆的 contextKey 带 sessionId：每条会话各记各的位置
     *   （记忆表本身限 5 条 —— 容量纪律）。
     * why onReachTop 接翻页：阅读列滚到顶 = 到头了（与抽屉既有口径一致）。
     */
    private mountReadingColumn(): void {
      const host = this.shadowRoot?.querySelector<HTMLElement>('[data-role="drawer-reading"]');
      const session = this._expandedId ? this.sessionById(this._expandedId) : null;
      const history = this._history;
      this.destroyReadingColumn();
      if (!host || !session || !history || history.entries.length === 0) return;
      const column = new ReadingColumn(host, {
        contextKey: `drawer:${session.id}`,
        memoryScope: 'session-panel',
        markdown: true,
        messageRole: 'entry',
        textRole: 'entry-text',
        authorRole: 'entry-author',
        timeRole: 'entry-time',
        badgeRole: 'entry-badge',
        separatorRole: 'entry-separator',
        onReachTop: () => this.loadEarlier(),
      });
      column.setMessages(
        historyEntriesToReadingMessages(history.entries, {
          sessionId: session.id,
          forkable: canFork(session),
        }),
      );
      this._readingColumn = column;
    }

    /** 拆掉阅读列（重画 / 收起 / 卸载时必须调 —— 监听器会漏）。 */
    private destroyReadingColumn(): void {
      this._readingColumn?.destroy();
      this._readingColumn = null;
    }

    /** 历史抽屉（展开某条会话时才有）。 */
    private renderDrawer(): string {
      const sessionId = this._expandedId;
      if (!sessionId) return '';
      const session = this.sessionById(sessionId);
      if (!session) return '';
      const history = this._history;
      const title = `${kindLabel(session.kind)}：${session.title}`;

      let bodyHtml = '';
      if (
        !history ||
        history.status === 'idle' ||
        // 读取中且**还没读到东西** → 读取态提示；已读到东西（翻页中）→ 下面那个分支
        //   继续渲染已读内容（别把用户眼前的内容抽走）。
        (history.status === 'loading' && history.entries.length === 0)
      ) {
        bodyHtml = '<div class="drawer-note" data-role="drawer-note">读取中…</div>';
      } else if (history.status === 'unattached') {
        bodyHtml = `<div class="drawer-note" data-role="drawer-note">${escapeHtml(history.error ?? '历史记录暂时读不到（服务未接入）')}</div>`;
      } else if (history.status === 'unavailable') {
        bodyHtml = `<div class="drawer-note" data-role="drawer-note">会话不可用：${escapeHtml(history.error ?? '')}</div>`;
      } else if (history.status === 'error') {
        bodyHtml = `
          <div class="drawer-note" data-role="drawer-note">读取失败：${escapeHtml(history.error ?? '')}</div>
          <div class="drawer-foot"><button type="button" class="chip" data-action="retry">重试</button></div>
        `;
      } else if (history.entries.length === 0) {
        bodyHtml = '<div class="drawer-note" data-role="drawer-note">没有可读的历史记录</div>';
      } else {
        // 历史正文由**阅读列**渲染（消息分野 / 连续分组 / 跨分钟时间线 / markdown /
        //   长会话窗口化 / 滚动记忆）—— 这里只给一个宿主容器，内容由 mountReadingColumn 挂进去。
        // why 分叉入口进阅读列的行内动作：阅读列只画钮、裁决在别处；
        //   atSeq 与 sessionId 随按钮的 data-* 走，**沿用面板既有的事件委托**（动作不丢）。
        const host = '<div class="drawer-reading" data-role="drawer-reading"></div>';
        const more = history.hasEarlier
          ? '<div class="drawer-foot"><button type="button" class="chip" data-action="load-earlier">加载更早</button></div>'
          : '<div class="drawer-note" data-role="drawer-end">没有更早的记录了</div>';
        // 翻页中（读更早的一页）：已读到的内容**留着**（别把用户眼前的内容抽走），
        //   只在下面补一条提示 —— 旧实现整块换成“读取中…”，会把用户的阅读位置洗掉。
        const loadingNote =
          history.status === 'loading'
            ? '<div class="drawer-note" data-role="drawer-note">读取更早的历史…</div>'
            : '';
        bodyHtml = `<div class="drawer-body" data-role="drawer-body">${host}</div>${loadingNote}${more}`;
      }

      return `
        <div class="drawer" data-role="drawer" data-session="${escapeHtml(session.id)}">
          <div class="drawer-head">
            <span class="drawer-title" data-role="drawer-title" title="${escapeHtml(session.title)}">${escapeHtml(truncateTitle(title, 32))}</span>
            <button type="button" class="chip" data-action="close-drawer">关闭</button>
          </div>
          ${bodyHtml}
        </div>
      `;
    }
  }

  customElements.define(SESSION_PANEL_TAG, SessionPanel);
  return SessionPanel as unknown as typeof HTMLElement;
}

/**
 * 挂载工厂：本仓库面板的统一装配口径（与 mountLogDrawer / mountCommandPanel 一致）——
 *   建元素、注入 deps、挂进容器，返回 unmount 闭包。
 */
export function mountSessionPanel(
  deps: SessionPanelDeps,
  host: HTMLElement,
  options: { readonly collapsed?: boolean } = {},
): () => void {
  defineSessionPanel();
  const element = document.createElement(SESSION_PANEL_TAG) as StratSessionPanelElement;
  // 会话默认展开（owner 评审意见）：组件自身缺省仍是折叠，主屏显式传 collapsed:false。
  // 入 DOM 前走既有 toggle，避免先折叠再展开造成闪帧（与 log-drawer 的 collapsed 选项同款写法）。
  if (options.collapsed === false) element.toggleCollapsed();
  element.deps = deps;
  host.appendChild(element);
  // 移除元素会触发 disconnectedCallback → 退订，订阅随之释放。
  return () => { element.remove(); };
}
