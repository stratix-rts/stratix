/**
 * 文件职责：设置屏 Web Component（`<strat-settings-screen>`）—— 把设置项按「外观 / 偏好 / 危险区」
 *   三组摆开并就地修改：皮肤切换、偏好开关、危险操作。合并语义只读提取自
 *   src/components/RTSSettings.vue 与 src/components/ProviderSettingsModal.vue（未复制任何实现）。
 *   来源：docs/REFACTOR_PLAN_V3.md §2 screens/ 层级（main-screen / settings-screen / character-screen）
 *        + §3「HUD 主题与像素风」+ §4 既有功能映射表「RTSSettings + ProviderSettingsModal → hud/screens/settings」。
 * 输入：注入的 HudBusAdapter（dispatch / subscribe 两个能力，与 panels 同口径）；WorldState 快照。
 * 输出：Shadow DOM 全屏设置面板；交互 → HudCommand → adapter.dispatch。
 * 禁止事项：
 *   1. import world/、phaser、vue、任何 UI 库 —— 铁律；
 *   2. 直接 import core/bus —— HUD 一律经注入的 adapter 发命令与订阅状态；
 *   3. 硬编码颜色 / 字体 / 边框 / 圆角 —— 视觉一律引用 --srf-* token；
 *   4. 泄漏监听器 —— disconnectedCallback 必须退订（perf 硬约束）。
 *
 * 三组设置各自的真相源（why 这么分，混在一起就会出现"两个真相"）：
 *   - 外观：皮肤**只经 theme.set**，由 hud/bridge/bus-adapter 本地落 token（见 theme-controller）。
 *     @since v3.6（task_115）：**皮肤有回读通道了** —— 真相源是主题控制器（token + localStorage
 *     记忆），adapter 暴露 themeId / subscribeTheme；本屏的高亮直接读它，不再自存一份
 *     （自存那份在「刷新后恢复皮肤」时会和真相对不上 —— 高亮指向旧皮肤，肉眼看着像没切成功）。
 *   - 纯展示偏好：通知 / 音效 / 单位名字仍在本机 localStorage；皮肤由主题控制器持有。
 *   - 上下文注入：@since task_180 唯一真相在 service 的 dataDir，经 BackendPreferencesPort 读写。
 *     旧 STRATIX_CONTEXT_TOGGLE_KEY 只供组合根首次启动迁移，本屏不读、不写它。
 *   - 模型与副驾：非敏感配置同样落后端；Key 只经端口进入系统凭据服务，密码框不回显。
 *   - 危险区：破坏性动作，一律两步确认（先点按钮 → 弹确认框 → 再点确认）才发命令。
 *   - 轻引导（三步）标记：@since task_212_02 唯一真相在 service 的 dataDir（后端偏好）。
 *     本屏**不读不写**它，只在偏好组末尾留一个「重看」入口（经回调叫组合根重走三步）。
 *
 * 历史说明：task_116 曾把四个偏好统一写 localStorage；task_180 只拆出跨进程上下文开关，
 * 其余三行保持原路径，避免把纯展示偏好无差别搬进后端。
 *
 * ★ 音量为什么接声音引擎（@since v3.6，task_116 —— 死功能 #5 的根因与修法；
 *   @since v3.7，task_130 —— 双键收敛）：
 *   设置页原来的滑条只写 sfx-service 的键（stratix.sfx.volume），
 *   而**演示声音包**（task_083，hud/sound-engine.ts）读的是另一个键（stratix.sound.volume）
 *   —— 拖了滑条，任务完成音还是老音量，看着就像"音量控件是死的"。
 *   ⇒ 音量写声音引擎的键（引擎每次播放现读，写完即生效）。
 *   ★ task_130 收敛：音效服务（task_060）也改读**同一对键**（stratix.sound.enabled /
 *     stratix.sound.volume）—— 收敛前本屏总开关写两把闸、音量写两把闸，读侧用哪个全凭缘分，
 *     迟早两边不一致。老键（stratix.sfx.*）的值由声音引擎的 migrateLegacySoundPreferences
 *     迁到新键，老用户不丢设置。
 *   交互：档位按钮（静音 / 30 / 70 / 100，点击循环）+ 滑条（细调），两者同源同口径，
 *     档位文字与 title 实时同步（悬停即知当前音量）。
 *
 * ★ 危险区为什么用弹窗确认框（@since v3.6，task_116）：
 *   破坏性动作必须"看得见地问一次"。原先的同行内联确认（按钮旁多出「确认？/确认/取消」）太挤，
 *   且点歪就误触。本屏改用与 task_112 新建任务对话框同一套遮挡模式：
 *   全屏遮罩 + 居中确认面板 + ESC 关闭 + 点遮罩关闭（双关闭途径必齐，R4），
 *   确认框登记进遮挡栈（栈顶即当前模态，ESC 只关最上层那个 —— 不会连带把设置屏关掉）。
 *
 * 语言（@since v3.47，task_1797248631889_28 —— TODO(v3.i18n) 兑现）：真相在 core。
 *   语言行发 settings.locale 命令，core 落 WorldState.locale 并广播回来（持久化在 core 侧
 *   经 localePersist 端口完成，本屏只发命令不落盘）；active 高亮与行文案跟广播走 ——
 *   与皮肤高亮读主题控制器同一口径：本屏不自存第二份语言真相。
 *
 * 渲染策略（perf，与 command-panel / agent-panel / mission-confirm 同一口径）：
 *   core 每次状态变更都全量广播，本屏用 settingsSignature 判重 —— 只有偏好值变了才重绘，
 *   单位 / 任务 / 日志的变动一律不触发本屏重渲染。
 *
 * 动态配置值一律经 escapeHtml 渲染；API Key 只从密码框短暂取出，绝不拼进 DOM。
 */

import type {
  CopilotModelInput,
  CopilotModelSnapshot,
  CopilotModelSource,
} from '../../core/preferences';
import { isLocale, LOCALES, localeLabel, normalizeLocale } from '../../core/locale';
import {
  STRATIX_CONTEXT_TOGGLE_KEY,
  STRATIX_NAMETAGS_TOGGLE_KEY,
  STRATIX_NOTIFICATIONS_TOGGLE_KEY,
  type BuiltinAgentKind,
  type LocaleId,
  type WorldState,
} from '../../core/types';
import type { HudBusAdapter } from '../bridge/bus-adapter';
import type { OcclusionController } from '../layers/occlusion';
// 声音引擎（@since v3.6，task_116 建 / @since v3.7，task_130 收敛）：音量与总开关的**唯一**真源
//   在 hud/sound-engine.ts（键 stratix.sound.volume / stratix.sound.enabled，引擎每次播放现读 ——
//   写完即生效）。音效服务（task_060）与声音引擎（task_083）读的是同一对键 —— 收敛前双键并存，
//   「关掉音效」只关掉一半通路；老键（stratix.sfx.*）值的迁移由 migrateLegacySoundPreferences 负责。
import {
  SOUND_ENABLED_KEY,
  migrateLegacySoundPreferences,
  nextVolumePreset,
  readSoundVolume,
  volumeLabel,
  writeSoundEnabled,
  writeSoundVolume,
} from '../sound-engine';
import { zVar } from '../theme/layer-tokens';
import { MOTION_REDUCED_CSS } from '../theme/motion-tokens';
import type { ThemeId } from '../theme/theme-controller';
import { defineStratButton, escapeHtml, STRAT_BUTTON_TAG } from '../widgets/strat-button';

import type { BackendPreferencesPort } from './backend-preferences-port';
import {
  DEFAULT_COPILOT_AGENT,
  isBuiltinAgentKind,
  resolveCopilotAgentOptions,
} from './copilot-agent-port';
// 自定义 agent 注册端口（@since v3.32，task_056）：类型 only —— hud 不 import electron（铁律）。
import type { CustomAgentsPort, CustomAgentView } from './custom-agents-port';
import { agentKindLabel } from './onboarding-catalog';

export const SETTINGS_SCREEN_TAG = 'strat-settings-screen';

/**
 * 本屏需要的最小能力面：只要"发命令"与"订阅状态"，与 panels 同一约定；
 * 外加皮肤的两件事（@since v3.6，task_115）：读当前皮肤（高亮当前项）+ 订阅皮肤变化
 *   （设置屏开着时用户可能从顶栏 ⋯ 菜单切皮肤，高亮要跟上）。
 */
export type SettingsScreenDeps = Pick<HudBusAdapter, 'dispatch' | 'subscribe'> &
  Pick<HudBusAdapter, 'themeId' | 'subscribeTheme'> & {
    /** 组合根附加的 service 端口；main-screen 原样透传 adapter。 */
    readonly copilotAgents?: import('./copilot-agent-port').CopilotAgentPort | null;
    /** 上下文与模型的后端唯一真相源。 */
    readonly backendPreferences?: BackendPreferencesPort | null;
    /**
     * 「重看轻引导」的落地面（@since task_212_02）：组合根经 main-screen → mountSettingsScreen 透传，
     * 实际做的是 `tour.start({ force: true })`。缺席 = 该行的「重看」不给可点按钮（假按钮禁令）。
     */
    readonly onReplayOnboardingTour?: () => void;
  };

// ============================================================================
// 词表（静态标签集中一处：渲染与单测共用同一份，不各写一套中文）
// ============================================================================

/** 可选皮肤。取值与 hud/theme 的 ThemeId 一一对应，切换靠 HudCommand theme.set。 */
export const SKIN_OPTIONS: readonly { id: ThemeId; label: string; hint: string }[] = [
  { id: 'default', label: '现代', hint: '圆角与细边框的默认皮肤' },
  { id: 'pixel', label: '像素', hint: '直角硬边框的像素皮肤' },
];

/** 偏好开关的 id（DOM 上的 data-pref 值）。四个开关统一口径，id 即行标识。 */
export type PreferenceId = 'notificationsEnabled' | 'sfx' | 'context' | 'nametags';

/** 偏好开关的展示元数据 + 存储口径。
 *   why 四行统一走 localStorage（@since v3.6，task_116）：见文件头「偏好为什么走 localStorage」。
 *   storageKey 对纯展示行是本机持久层键；context 行保留旧键仅作迁移标识，运行时严禁读写。 */
export interface PreferenceRowSpec {
  readonly id: PreferenceId;
  readonly label: string;
  readonly hint: string;
  /** localStorage 键（冻结在 core/types.ts 或 hud/sound-engine.ts —— 键的归属方就是它的主人）。 */
  readonly storageKey: string;
  /** 旧版行内属性（data-sfx-toggle / data-context-toggle / data-nametag-toggle）—— 保留兼容，
   *   新代码一律用 data-pref。 */
  readonly legacyAttr?: string;
}

export const PREFERENCE_ROWS: readonly PreferenceRowSpec[] = [
  {
    id: 'notificationsEnabled',
    label: '通知提示',
    hint: '轻提示总开关：任务完成 / 失败 / 审批请求等（关掉后不再弹轻提示）',
    storageKey: STRATIX_NOTIFICATIONS_TOGGLE_KEY,
  },
  {
    id: 'sfx',
    label: '音效',
    hint: '关键事件反馈音（任务完成 / 失败 / 升级 / 审批请求 / agent 掉线）',
    storageKey: SOUND_ENABLED_KEY,
    legacyAttr: 'data-sfx-toggle',
  },
  {
    id: 'context',
    label: '上下文注入',
    hint: '对话 / 任务首发附带战场现状（角色级开关在侧栏角色卡）',
    storageKey: STRATIX_CONTEXT_TOGGLE_KEY,
    legacyAttr: 'data-context-toggle',
  },
  {
    id: 'nametags',
    label: '单位名字',
    hint: '战场单位头顶显示名字与等级（拉远时自动隐藏）',
    storageKey: STRATIX_NAMETAGS_TOGGLE_KEY,
    legacyAttr: 'data-nametag-toggle',
  },
];

/** 危险区动作 id。与 HudCommand 的 selection.reset / cache.clear 一一对应（派发时原样当 type 用）。 */
export type DangerActionId = 'selection.reset' | 'cache.clear';

export interface DangerActionSpec {
  readonly id: DangerActionId;
  readonly label: string;
  readonly buttonLabel: string;
  readonly hint: string;
  /**
   * 命令在 core 侧是否真的落地（@since v3.6，task_116）。
   * false = **不给可点按钮** —— 一个点了没反应的按钮就是假按钮（死功能报告 #19）。
   * 未落地的行照样列出来（附一句实话），但不呈现为可用。
   */
  readonly implemented: boolean;
}

export const DANGER_ACTIONS: readonly DangerActionSpec[] = [
  {
    id: 'selection.reset',
    label: '重置编组',
    buttonLabel: '重置编组',
    hint: '清空当前选择集与已存入的编组槽位（不影响任务、角色与战场单位数据）。',
    implemented: true,
  },
  {
    id: 'cache.clear',
    label: '清理缓存',
    buttonLabel: '清理缓存',
    hint: '清空 core 侧派生只读投影的记忆表（战场快照投影等下次访问重新计算），不影响任务、角色与战场单位数据。',
    implemented: true,
  },
];

/**
 * 语言行选项（@since v3.47，task_1797248631889_28）：core/locale 的 LOCALES 有序词表
 *   投影成 {id, label}（显示名用 localeLabel —— 唯一事实源，本屏不再手写语言名）。
 *   渲染与单测共用同一份；取代旧 LANGUAGE_LABEL 只读展示。
 */
export const LOCALE_OPTIONS: readonly { id: LocaleId; label: string }[] = LOCALES.map((id) => ({
  id,
  label: localeLabel(id),
}));

/** 语言行的行文案随语言域走（zh 稿 = 缺省语言；en 稿随 locale:'en' 广播切换）。 */
const LANGUAGE_ROW_TEXT = {
  zh: { label: '语言', hint: '界面与叙事文案的显示语言，立即生效' },
  en: { label: 'Language', hint: 'Display language for UI and narration, applied immediately' },
} as const;

// ============================================================================
// 派生模型（纯函数，可脱离 DOM 单测）
// ============================================================================

/** 危险区确认态。null = 没有确认框开着。 */
export type PendingDanger = DangerActionId | null;

/** 危险区确认框在遮挡栈里的登记名（与 task_112 新建任务对话框同一模式：栈顶即当前模态）。 */
export const DANGER_CONFIRM_OCCLUSION_ID = 'settings-danger-confirm';

export interface SettingsScreenModel {
  /** 当前皮肤（@since v3.6，task_115：真相同主题控制器 —— 见文件头「三组设置各自的真相源」）。 */
  readonly themeId: ThemeId;
  /** 偏好当前值（四个开关；真相源是本机 localStorage —— 见文件头）。 */
  readonly preferences: Readonly<Record<PreferenceId, boolean>>;
  /** 正在等二次确认的危险动作。 */
  readonly pending: PendingDanger;
}

/** 读一个偏好开关：'0' = 关；无键 / 其它值 / 存储异常 = 开。
 *   why 缺省开：偏好是增强项，缺省关会让"怎么没反应"的排查成本远高于收益
 *   （与声音引擎的 readSoundEnabled 同一口径 —— 四个键的语义一致，读写都收在这里）。 */
export function readPreference(storageKey: string): boolean {
  try {
    return localStorage.getItem(storageKey) !== '0';
  } catch {
    return true;
  }
}

/** 写一个偏好开关：写 '1' / '0'；写不进去就丢弃（下次读回落缺省开，不绑架可用性）。 */
export function writePreference(storageKey: string, enabled: boolean): void {
  try {
    localStorage.setItem(storageKey, enabled ? '1' : '0');
  } catch {
    // 写不进去就算了：下次读仍回落缺省开。
  }
}

/** 读全部偏好开关的当前值（四个键各读一次 —— 渲染前调一次，不在渲染里反复读）。 */
export function resolvePreferences(contextEnabled = true): Readonly<Record<PreferenceId, boolean>> {
  // 老键迁移（@since v3.7，task_130）：音效行读的是收敛后的唯一键，老用户机器上的
  //   老键值必须先搬过来，否则这一行会显示"开"而实际是老键里的"关"。
  migrateLegacySoundPreferences();
  const values = {} as Record<PreferenceId, boolean>;
  for (const row of PREFERENCE_ROWS) {
    values[row.id] = row.id === 'context' ? contextEnabled : readPreference(row.storageKey);
  }
  return values;
}

/**
 * 渲染判重签名（O(偏好项数)，纯字符串拼接）。
 * 只含影响本屏显示的东西：四个偏好开关的当前值。单位 / 任务 / 日志变动一律不触发本屏重绘。
 *   why 不含 core 状态：偏好真相在本机持久层（localStorage），core 广播与本屏显示无关。
 *   why 含 localStorage 值：本屏之外的写入方（未来的设置同步）改了值也要跟上 —— 一行字符串的代价。
 */
export function settingsSignature(contextEnabled = true): string {
  migrateLegacySoundPreferences();
  return PREFERENCE_ROWS.map((row) => (
    row.id === 'context' ? contextEnabled : readPreference(row.storageKey)
  ) ? '1' : '0').join('');
}

/** 自定义元素的对外形状（测试与挂载方按它断言）。 */
export interface StratSettingsScreenElement extends HTMLElement {
  /** 注入的适配器；connected 之前或之后设置都生效。 */
  adapter: SettingsScreenDeps | null;
  /**
   * 自定义 agent 注册端口（@since v3.32，task_056）：null = 不显示注册管理组。
   * 注册（新增）入口在向导，这里只提供查看与移除（断检测，角色保留）。
   */
  customAgents: CustomAgentsPort | null;
  /**
   * 遮挡控制器（@since v3.6，task_116）：危险区确认框靠它登记进遮挡栈 ——
   *   ESC 只关栈顶（确认框），不会连带把设置屏关掉；遮罩点击关闭同一条路（R4 双关闭途径）。
   *   null = 没有控制器（单测 / 非 Electron 降级）→ 本屏自己挂 ESC 监听兜底。
   */
  occlusion: OcclusionController | null;
  /** 强制重算重渲染。 */
  refresh(): void;
  /** 最近一次派生出的视图模型（pending 取当前确认态）。 */
  readonly model: SettingsScreenModel;
  /** 最近一次收到的 WorldState。 */
  readonly lastState: WorldState | null;
  /** 当前皮肤（纯展示态）。 */
  readonly currentThemeId: ThemeId;
}

/** 工厂：注册 `<strat-settings-screen>`。幂等（与 defineMissionConfirm 同一约定）。 */
export function defineSettingsScreen(): typeof HTMLElement {
  defineStratButton();
  if (customElements.get(SETTINGS_SCREEN_TAG)) {
    return customElements.get(SETTINGS_SCREEN_TAG) as unknown as typeof HTMLElement;
  }

  class SettingsScreen extends HTMLElement implements StratSettingsScreenElement {
    private _adapter: SettingsScreenDeps | null = null;
    private _state: WorldState | null = null;
    private _pending: PendingDanger = null;
    private _lastRenderKey: string | null = null;
    private _unsubscribe: (() => void) | null = null;
    /** 皮肤订阅的退订闭包（@since v3.6，task_115）：皮肤从别处变了 → 高亮跟上。 */
    private _unsubscribeTheme: (() => void) | null = null;
    private _unsubscribeContext: (() => void) | null = null;
    private _listenersBound = false;
    // 自定义 agent 注册（@since v3.32，task_056）：端口 + 注册行快照（异步拉，拉到后补画）。
    private _customAgents: CustomAgentsPort | null = null;
    private _customRows: readonly CustomAgentView[] = [];
    private _customRowsLoaded = false;
    private _customNotice: string | null = null;
    private _copilotCurrent: BuiltinAgentKind = DEFAULT_COPILOT_AGENT;
    private _copilotLoaded = false;
    private _copilotSaving = false;
    private _copilotNotice: string | null = null;
    private _copilotLoadGeneration = 0;
    private _contextEnabled = true;
    private _contextLoaded = false;
    private _contextSaving = false;
    private _contextNotice: string | null = null;
    private _model: CopilotModelSnapshot = {
      source: 'cli', endpoint: '', model: '', hasApiKey: false, configured: true,
      status: 'configured', statusText: '正在读取后端模型配置…', credentialError: null, lastCheck: null,
    };
    private _modelSourceDraft: CopilotModelSource = 'cli';
    private _modelLoaded = false;
    private _modelSaving = false;
    private _modelTesting = false;
    private _modelNotice: string | null = null;
    // 危险区确认框（@since v3.6，task_116）：遮挡控制器 + 自兜底的 ESC 监听。
    private _occlusion: OcclusionController | null = null;
    private _escBound = false;

    get adapter(): SettingsScreenDeps | null { return this._adapter; }
    set adapter(value: SettingsScreenDeps | null) {
      this._adapter = value;
      this.bindAdapter();
      this.refresh();
    }

    get customAgents(): CustomAgentsPort | null { return this._customAgents; }
    set customAgents(value: CustomAgentsPort | null) {
      this._customAgents = value;
      if (value) this.loadCustomAgents();
      else {
        this._customRows = [];
        this._customRowsLoaded = false;
      }
      if (this.isConnected) this.renderBody();
    }

    get occlusion(): OcclusionController | null { return this._occlusion; }
    set occlusion(value: OcclusionController | null) {
      this._occlusion = value;
      // 控制器后到（挂载后才注入）→ 已经在开的确认框补登记进栈（否则 ESC 关不掉它）。
      if (value && this._pending !== null) {
        value.openModal(DANGER_CONFIRM_OCCLUSION_ID, () => this.cancelDanger());
      }
    }

    get lastState(): WorldState | null { return this._state; }
    /**
     * 当前皮肤（@since v3.6，task_115）：真相源是主题控制器（经 adapter 读）——
     *   本屏不再自存一份（自存那份在「刷新后恢复皮肤」时会对不上）。
     *   还没接上 adapter 时按默认皮肤展示（退化路径，不假装知道）。
     */
    get currentThemeId(): ThemeId { return this._adapter?.themeId ?? 'default'; }
    get model(): SettingsScreenModel {
      return {
        themeId: this.currentThemeId,
        preferences: resolvePreferences(this._contextEnabled),
        pending: this._pending,
      };
    }

    connectedCallback(): void {
      if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
      this.renderChrome();
      // 清键强制首绘：挂载前 adapter setter 那次 refresh 已记过键，而那时还没有内容可画
      this._lastRenderKey = null;
      this.bindAdapter();
      this.refresh();
      this.renderConfirm();
      this.loadCopilotAgent();
      this.loadBackendPreferences();
      this.loadModel();
      if (this._customAgents) this.loadCustomAgents();
    }

    disconnectedCallback(): void {
      this.releaseAdapter();
      this.releaseConfirm();
      this._lastRenderKey = null;
    }

    refresh(): void {
      const detected = (this._state?.detectedAgents ?? [])
        .map((agent) => `${agent.kind}:${agent.installed}:${agent.status}`).join('|');
      // 「重看轻引导」行按回调在不在渲染（task_212_02）：adapter 换了（有 → 没有 / 没有 → 有）也要跟着重画。
      const replayTour = this._adapter?.onReplayOnboardingTour ? 1 : 0;
      // 语言进 render key（@since v3.47）：settings.locale 广播后本屏必须重绘 —— 语言行
      //   active 与行文案都随 locale 变。normalizeLocale 把「未落字段」与 'zh-CN' 归并同值。
      const key = `${normalizeLocale(this._state?.locale)}|${settingsSignature(this._contextEnabled)}|${this.currentThemeId}|${this._copilotCurrent}:${this._copilotLoaded}:${this._copilotSaving}:${this._copilotNotice ?? ''}|${this._contextLoaded}:${this._contextSaving}:${this._contextNotice ?? ''}|${this._model.status}:${this._modelNotice ?? ''}|${detected}|${replayTour}`;
      if (key === this._lastRenderKey) return;
      this._lastRenderKey = key;
      this.renderBody();
    }

    // —— 订阅生命周期 ——
    private bindAdapter(): void {
      if (!this.isConnected || !this._adapter || this._unsubscribe) return;
      this._unsubscribe = this._adapter.subscribe((state) => {
        this._state = state;
        this.refresh();
      });
      // 皮肤订阅（@since v3.6，task_115）：设置屏开着时用户可能从顶栏 ⋯ 菜单切皮肤 ——
      //   高亮必须跟上，否则看着像「切了没生效」。
      this._unsubscribeTheme = this._adapter.subscribeTheme(() => this.refresh());
      this._unsubscribeContext = this._adapter.backendPreferences?.subscribeContext?.((enabled) => {
        this._contextEnabled = enabled;
        this._contextLoaded = true;
        if (this.isConnected) this.renderBody();
      }) ?? null;
    }

    private releaseAdapter(): void {
      this._unsubscribeContext?.();
      this._unsubscribeContext = null;
      this._unsubscribeTheme?.();
      this._unsubscribeTheme = null;
      if (!this._unsubscribe) return;
      this._unsubscribe();
      this._unsubscribe = null;
    }

    // —— 交互 → HudCommand ——
    /**
     * 皮肤：只发 theme.set，落 token 由 hud/bridge/bus-adapter 在入口处完成（不经 core 绕一圈）。
     * @since v3.6（task_115）：本屏**不再自存一份 themeId** —— dispatch 之后主题控制器已是新皮肤，
     *   高亮直接读 adapter.themeId（刷新后恢复的皮肤也自动对得上）。
     */
    private selectTheme(themeId: ThemeId): void {
      if (themeId === this.currentThemeId) return;
      this._adapter?.dispatch({ type: 'theme.set', themeId });
      this.refresh();
    }

    /**
     * 纯展示偏好写 localStorage；上下文注入单列走 BackendPreferencesPort。
     */
    private togglePreference(row: PreferenceRowSpec): void {
      if (row.id === 'context') {
        this.toggleContext();
        return;
      }
      const next = !readPreference(row.storageKey);
      // 音效行走声音引擎的写入口（@since v3.8，task_139）：写完广播一声，
      //   顶栏那个声音钮立刻跟着变（图标 / aria-pressed）—— 以前两处各写各的，
      //   这里改了顶栏不动，看着像"开关没生效"。
      if (row.storageKey === SOUND_ENABLED_KEY) writeSoundEnabled(next);
      else writePreference(row.storageKey, next);
      this.renderBody();
    }

    private toggleContext(): void {
      const port = this._adapter?.backendPreferences;
      if (!port || this._contextSaving || !this._contextLoaded) return;
      this._contextSaving = true;
      this._contextNotice = '正在写入后端偏好…';
      this.renderBody();
      void port.setContext(!this._contextEnabled)
        .then((saved) => {
          this._contextEnabled = saved.contextEnabled;
          this._contextNotice = null;
        })
        .catch((error: unknown) => {
          this._contextNotice = `保存失败：${error instanceof Error ? error.message : String(error)}`;
        })
        .finally(() => {
          this._contextSaving = false;
          if (this.isConnected) this.renderBody();
        });
    }

    private loadBackendPreferences(): void {
      const port = this._adapter?.backendPreferences;
      if (!port || this._contextLoaded) return;
      void port.getContext()
        .then((saved) => {
          this._contextEnabled = saved.contextEnabled;
          this._contextLoaded = true;
          this._contextNotice = null;
        })
        .catch((error: unknown) => {
          this._contextNotice = `后端偏好读取失败：${error instanceof Error ? error.message : String(error)}`;
        })
        .finally(() => { if (this.isConnected) this.renderBody(); });
    }

    /**
     * 音量落地（@since v3.6，task_116 建 / @since v3.7，task_130 收敛）：**只写一把闸**。
     *   why 一把：声音引擎（task_083）与音效服务（task_060）现在读**同一个**键
     *   （stratix.sound.volume，0-100 口径）—— 收敛前是两个键（0-100 / 0-1 各一份），
     *   拖滑条只跟着一半变，留下一条"音量控件半截生效"的错觉。
     *   why 写完不重画：滑条正在被拖，重建 DOM 会把这次拖拽掐断（改为就地更新标题与档位文字）。
     */
    private applyVolume(percent: number): number {
      const clamped = Math.min(100, Math.max(0, Math.round(percent)));
      writeSoundVolume(clamped);
      return clamped;
    }

    /** 音量档位按钮：点击 = 切到下一档（静音 → 30 → 70 → 100 → 静音）。
     *   why 有档位而不是只有滑条：小控件上"拖到哪算哪"不可预期，
     *   档位是能被一眼看懂、被一次点击点出来的交互（死功能 #5 的正解）。 */
    private cycleVolume(): void {
      const next = nextVolumePreset(readSoundVolume());
      this.applyVolume(next);
      this.renderBody();
    }

    /**
     * 危险动作第一步：弹确认框（不发命令）。@since v3.6（task_116）：确认框是**遮罩 + 居中面板**
     *   （与 task_112 新建任务对话框同一模式），不再挤在行内 —— 破坏性动作要「看得见地问一次」。
     */
    private armDanger(id: DangerActionId): void {
      this._pending = id;
      this.renderConfirm();
      // 登记进遮挡栈：ESC 由控制器统一路由到栈顶（先关确认框，不连带关设置屏）。
      this._occlusion?.openModal(DANGER_CONFIRM_OCCLUSION_ID, () => this.cancelDanger());
      this.bindEsc();
    }

    /** 危险动作第二步：确认后才发命令，随后立刻退出确认态（设置屏不退出 —— 不莫名退屏）。 */
    private fireDanger(id: DangerActionId): void {
      this.cancelDanger();
      this._adapter?.dispatch({ type: id });
    }

    private cancelDanger(): void {
      this._pending = null;
      this._occlusion?.closeModal(DANGER_CONFIRM_OCCLUSION_ID);
      this.unbindEsc();
      this.renderConfirm();
    }

    /** 卸掉确认框的一切登记（遮罩栈 + ESC 监听）—— 资源必须可清理（perf 硬约束）。 */
    private releaseConfirm(): void {
      this._pending = null;
      this._occlusion?.closeModal(DANGER_CONFIRM_OCCLUSION_ID);
      this.unbindEsc();
      this.renderConfirm();
    }

    /**
     * ESC 兜底监听（确认框开着时）：没有遮挡控制器时也能用键盘取消。
     *   why 兜底而不是只依赖控制器：单测 / 非 Electron 降级路径没有控制器，ESC 不能失灵。
     *   why 挂在 document：焦点可能在按钮上，也可能在面板别处 —— document 才收得到。
     */
    private bindEsc(): void {
      if (this._escBound) return;
      this._escBound = true;
      document.addEventListener('keydown', this.onDocumentKeydown);
    }

    private unbindEsc(): void {
      if (!this._escBound) return;
      this._escBound = false;
      document.removeEventListener('keydown', this.onDocumentKeydown);
    }

    private onDocumentKeydown = (ev: KeyboardEvent): void => {
      // 只在确认框开着时接管 ESC；没开就让设置屏自己的弹窗壳（ESC 关设置屏）处理。
      if (ev.key !== 'Escape' || this._pending === null) return;
      this.cancelDanger();
    };

    private backToMain(): void {
      this._adapter?.dispatch({ type: 'ui.navigate', screen: 'main' });
    }

    // —— 渲染 ——
    private renderChrome(): void {
      const root = this.shadowRoot;
      if (!root) return;

      root.innerHTML = `
        <style>
          :host { all: initial; display: block; height: 100%; }
          .screen {
            display: grid;
            grid-template-rows: auto 1fr;
            height: 100%;
            min-height: 0;
            background: var(--srf-bg);
            color: var(--srf-text);
            font-family: var(--srf-font-ui);
            font-size: var(--srf-font-size-body);
            line-height: var(--srf-line-height-body);
          }
          .topbar {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: var(--srf-spacing-sm);
            padding: var(--srf-spacing-sm) var(--srf-spacing-lg);
            background: var(--srf-panel);
            border-bottom: var(--srf-border-width) solid var(--srf-border);
          }
          .title { font-size: var(--srf-font-size-title); font-weight: var(--srf-font-weight-semibold); }
          .body {
            display: grid;
            gap: var(--srf-spacing-lg);
            align-content: start;
            grid-template-columns: minmax(0, 1fr);
            max-width: 760px;
            width: 100%;
            box-sizing: border-box;
            margin: 0 auto;
            padding: var(--srf-spacing-lg);
            overflow: auto;
            scrollbar-width: thin;
            scrollbar-color: var(--srf-border-strong) transparent;
          }
          .body::-webkit-scrollbar { width: var(--srf-spacing-sm); }
          .body::-webkit-scrollbar-thumb { background: var(--srf-border-strong); border-radius: var(--srf-radius-pill); }
          .group {
            display: grid;
            gap: var(--srf-spacing-sm);
            padding: var(--srf-spacing-lg);
            background: var(--srf-panel);
            border: var(--srf-border-width) solid var(--srf-border);
            border-radius: var(--srf-radius);
          }
          .group-name { color: var(--srf-text-muted); font-size: var(--srf-font-size-caption); font-weight: var(--srf-font-weight-semibold); letter-spacing: 0.04em; }
          .group[data-group="danger"] { border-color: var(--srf-danger); }
          .row {
            display: grid;
            grid-template-columns: minmax(0, 1fr) auto;
            align-items: center;
            gap: var(--srf-spacing-md);
            padding: var(--srf-spacing-md);
            background: var(--srf-panel-elevated);
            border: var(--srf-border-width) solid var(--srf-border);
            border-radius: var(--srf-radius);
          }
          .row-text { display: grid; gap: var(--srf-spacing-xs); min-width: 0; }
          .row-label { font-weight: var(--srf-font-weight-semibold); }
          .row-hint { color: var(--srf-text-muted); font-size: var(--srf-font-size-caption); }
          .row-ctl { display: flex; align-items: center; gap: var(--srf-spacing-sm); }
          .field {
            min-width: 220px; max-width: 320px; box-sizing: border-box;
            padding: var(--srf-spacing-xs) var(--srf-spacing-sm);
            color: var(--srf-text); background: var(--srf-bg);
            border: var(--srf-border-width) solid var(--srf-border-strong);
            border-radius: var(--srf-radius); font-family: var(--srf-font-ui);
          }
          .field:focus-visible { outline: var(--srf-border-width) solid var(--srf-accent); outline-offset: var(--srf-spacing-xxs); }
          [data-role="model-status"][data-status="ready"] { color: var(--srf-success); }
          [data-role="model-status"][data-status="error"] { color: var(--srf-danger); }
          button.ctl {
            padding: var(--srf-spacing-xs) var(--srf-spacing-md);
            background: transparent;
            color: var(--srf-text);
            border: var(--srf-border-width) solid var(--srf-border-strong);
            border-radius: var(--srf-radius);
            font-family: var(--srf-font-ui);
            font-size: var(--srf-font-size-body);
            cursor: pointer;
            transition: color var(--srf-motion-hover), background var(--srf-motion-hover), border-color var(--srf-motion-hover);
          }
          button.ctl:hover { background: var(--srf-panel); border-color: var(--srf-accent); }
          button.ctl:active { color: var(--srf-accent-hover); }
          button.ctl:focus-visible, input.ctl-range:focus-visible { outline: var(--srf-border-width) solid var(--srf-accent); outline-offset: var(--srf-spacing-xxs); }
          button.ctl:disabled { color: var(--srf-text-disabled); border-color: var(--srf-border); cursor: not-allowed; opacity: 0.65; }
          button.ctl[data-skin][data-active="true"] { color: var(--srf-accent); border-color: var(--srf-accent); }
          button.ctl[data-skin][data-active="false"] { color: var(--srf-text-muted); }
          button.ctl[role="switch"][aria-checked="true"] { color: var(--srf-success); border-color: var(--srf-success); }
          input.ctl-range { width: 110px; accent-color: var(--srf-accent); cursor: pointer; }
          input.ctl-range:disabled { cursor: not-allowed; opacity: 0.5; }
          button.ctl[data-danger], button.ctl[data-danger-confirm] { color: var(--srf-danger); border-color: var(--srf-danger); }
          .readonly {
            padding: var(--srf-spacing-xs) var(--srf-spacing-md);
            color: var(--srf-text-muted);
            border: var(--srf-border-width) solid var(--srf-border);
            border-radius: var(--srf-radius);
            font-size: var(--srf-font-size-body);
          }
          /* 危险区确认框（@since v3.6）：全屏遮罩 + 居中面板 —— 与 
             新建任务对话框同一模式（R1 模态 + R4 双关闭途径）。
             why 放影子树里而不是宿主外：本屏就是模态，确认框是它的下一层，宿主外会脱离层级。 */
          .confirm-layer {
            position: fixed;
            inset: 0;
            z-index: ${zVar('max')}; /* 高于 modal shell 与 toast(50)：确认框是当前焦点面 */
            display: flex;
            align-items: center;
            justify-content: center;
            padding: var(--srf-spacing-xl);
            box-sizing: border-box;
            background: var(--srf-backdrop);
          }
          .confirm-layer[hidden] { display: none; }
          .confirm-panel {
            width: min(460px, 92vw);
            display: grid;
            gap: var(--srf-spacing-md);
            padding: var(--srf-spacing-lg);
            background: var(--srf-panel);
            color: var(--srf-text);
            border: var(--srf-border-width) solid var(--srf-danger);
            border-radius: var(--srf-radius);
            box-shadow: var(--srf-shadow-lg);
          }
          .confirm-title { font-size: var(--srf-font-size-title); font-weight: var(--srf-font-weight-semibold); }
          .confirm-hint { color: var(--srf-text-muted); font-size: var(--srf-font-size-caption); }
          .confirm-actions { display: flex; justify-content: flex-end; gap: var(--srf-spacing-sm); }
        ${MOTION_REDUCED_CSS}
        </style>
        <div class="screen" part="screen">
          <div class="topbar">
            <span class="title">设置</span>
            <${STRAT_BUTTON_TAG} label="返回主屏" variant="default" data-role="back"></${STRAT_BUTTON_TAG}>
          </div>
          <div class="body" data-role="body"></div>
        </div>
        <div class="confirm-layer" data-role="danger-confirm-layer" hidden></div>
      `;

      if (!this._listenersBound) {
        this._listenersBound = true;
        // 事件委托绑在外壳上：内容区是重建的，绑在每行上会随重渲染反复泄漏（perf 硬约束）。
        // 四类事件都要委托：原生控件发 click，strat-button 发的是 strat-button-click，
        // 音量滑条（task_060）发 input（拖动即写，不等 change —— 松手才生效太迟钝），
        // 确认框遮罩发 click（点遮罩 = 取消，R4 的双关闭途径之一）。
        root.addEventListener('click', (ev: Event) => this.onClick(ev));
        root.addEventListener('strat-button-click', (ev: Event) => this.onClick(ev));
        root.addEventListener('input', (ev: Event) => this.onInput(ev));
        root.addEventListener('change', (ev: Event) => this.onChange(ev));
      }
    }

    /**
     * 危险区确认框的渲染（@since v3.6，task_116）。
     *   独立于 renderBody：确认框是**浮层**，不能被内容区的重绘顺带抹掉。
     */
    private renderConfirm(): void {
      const root = this.shadowRoot;
      const layer = root?.querySelector<HTMLElement>('[data-role="danger-confirm-layer"]');
      if (!root || !layer) return;
      const id = this._pending;
      if (!id) {
        layer.hidden = true;
        layer.innerHTML = '';
        return;
      }
      const action = DANGER_ACTIONS.find((item) => item.id === id);
      layer.hidden = false;
      layer.innerHTML = `
        <div class="confirm-panel" data-role="confirm-${escapeHtml(id)}" role="dialog" aria-modal="true">
          <div class="confirm-title">确认「${escapeHtml(action?.label ?? id)}」？</div>
          <div class="confirm-hint">${escapeHtml(action?.hint ?? '')}</div>
          <div class="confirm-actions">
            <button type="button" class="ctl" data-danger-confirm="${escapeHtml(id)}">确认执行</button>
            <button type="button" class="ctl" data-danger-cancel="${escapeHtml(id)}">取消</button>
          </div>
        </div>
      `;
    }

    /** 滑条输入（task_060 / @since v3.6 task_116 音量改接声音引擎）：音量即拖即写 localStorage。
     *  引擎下次播放现读 —— 无需重画本屏（滑条自己显示着值），也不发命令（localStorage 是唯一真相）。
     *  why 就地更新标题与档位文字而不重画：正在拖的滑条被重建 DOM 替换掉，这次拖拽就断了。 */
    private onInput(ev: Event): void {
      const target = ev.target as HTMLElement | null;
      const slider = target?.closest<HTMLInputElement>('input[data-role="sfx-volume"]');
      if (!slider) return;
      const value = parseFloat(slider.value);
      if (!Number.isFinite(value)) return;
      const clamped = this.applyVolume(value);
      // title 同步更新（音量值就在标题里 —— 悬停即知当前档位）。
      const label = volumeLabel(clamped);
      slider.title = `音量 ${label}`;
      const preset = this.shadowRoot?.querySelector<HTMLElement>('button[data-role="sfx-volume-preset"]');
      if (preset) {
        preset.textContent = label;
        preset.title = `音量 ${label}（点击切换档位）`;
        preset.setAttribute('aria-label', `音量 ${label}`);
      }
    }

    /** 一个 click 可能来自多处（皮肤 chip / 开关 / 危险区两步 / 返回），按 data-* 就近解析。 */
    private onClick(ev: Event): void {
      const target = ev.target as HTMLElement | null;
      if (!target?.closest) return;

      // 返回主屏走 strat-button（顶层导航动作，与 main-screen 同一约定）
      if ((ev as CustomEvent).type === 'strat-button-click' && target.closest('[data-role="back"]')) {
        this.backToMain();
        return;
      }
      if (ev.type !== 'click') return;

      // 语言行（@since v3.47，task_1797248631889_28）：发 settings.locale —— 真相在 core。
      //   重复点击当前语言不产生重绘：core 值没变不广播（store.setLocale 同引用口径）。
      const langButton = target.closest<HTMLElement>('button[data-lang]');
      if (langButton) {
        const id = langButton.getAttribute('data-lang');
        if (isLocale(id)) this.selectLocale(id);
        return;
      }

      const skin = target.closest<HTMLElement>('button[data-skin]');
      if (skin) {
        const id = skin.getAttribute('data-skin');
        if (id === 'default' || id === 'pixel') this.selectTheme(id);
        return;
      }

      // 音量档位按钮（@since v3.6，task_116）：点击 = 切到下一档（静音/30/70/100），
      //   写完就地重画（档位文字与标题跟着变）—— 不发命令（localStorage 是唯一真相）。
      const preset = target.closest<HTMLElement>('button[data-role="sfx-volume-preset"]');
      if (preset) {
        this.cycleVolume();
        return;
      }

      // 模型配置动作：Key 只从密码框取出并直接交给端口，不写入组件状态或 localStorage。
      const modelSave = target.closest<HTMLElement>('button[data-role="model-save"]');
      if (modelSave) {
        this.saveModel();
        return;
      }
      const modelTest = target.closest<HTMLElement>('button[data-role="model-test"]');
      if (modelTest) {
        this.testModel();
        return;
      }

      // 偏好开关（@since v3.6，task_116）：四行统一走 localStorage 直写 —— 一条路径处理，
      // 行与键的对应关系在 PREFERENCE_ROWS 词表里（DOM 上带 data-storage-key 可断言）。
      const pref = target.closest<HTMLElement>('button[data-pref]');
      if (pref) {
        const id = pref.getAttribute('data-pref');
        const row = PREFERENCE_ROWS.find((item) => item.id === id);
        if (row) this.togglePreference(row);
        return;
      }

      // 重看轻引导（@since task_212_02）：回调缺席时按钮本就是禁用的（见 renderOnboardingTourRow）；
      //   这里只认「有回调且没禁用」—— 否则什么都不做（不发命令、不假装）。
      const replayTour = target.closest<HTMLButtonElement>('button[data-role="replay-onboarding-tour"]');
      if (replayTour) {
        if (!replayTour.disabled) this._adapter?.onReplayOnboardingTour?.();
        return;
      }

      // 自定义 agent 注册移除（@since v3.32，task_056）：一行一按钮，直接移（向导/设置两个入口同语义）。
      const customRemove = target.closest<HTMLElement>('button[data-custom-remove]');
      if (customRemove) {
        this.removeCustomAgent(customRemove.getAttribute('data-custom-remove') ?? '');
        return;
      }

      const confirm = target.closest<HTMLElement>('button[data-danger-confirm]');
      if (confirm) {
        const id = confirm.getAttribute('data-danger-confirm');
        if (isDangerActionId(id)) this.fireDanger(id);
        return;
      }

      const cancel = target.closest<HTMLElement>('button[data-danger-cancel]');
      if (cancel) {
        this.cancelDanger();
        return;
      }

      const danger = target.closest<HTMLElement>('button[data-danger]');
      if (danger) {
        const id = danger.getAttribute('data-danger');
        if (isDangerActionId(id)) this.armDanger(id);
        return;
      }

      // 点确认框的遮罩 = 取消（R4 的双关闭途径之一：ESC + 点遮罩）。
      // why 判 target === 遮罩本身：面板里的点击会冒泡上来，不能一并取消。
      const layer = target.closest<HTMLElement>('[data-role="danger-confirm-layer"]');
      if (layer && target === layer) {
        this.cancelDanger();
      }
    }

    private onChange(ev: Event): void {
      const target = ev.target as HTMLSelectElement | null;
      if (target?.getAttribute('data-role') === 'model-source') {
        if (target.value === 'cli' || target.value === 'custom-api') {
          this._modelSourceDraft = target.value;
          this._modelNotice = null;
          this.renderBody();
        }
        return;
      }
      if (target?.getAttribute('data-role') !== 'copilot-agent') return;
      const kind = target.value;
      const option = resolveCopilotAgentOptions(this._state).find((item) => item.kind === kind);
      if (!option?.selectable || !isBuiltinAgentKind(kind)) return;
      const port = this._adapter?.copilotAgents;
      if (!port || this._copilotSaving) return;
      this._copilotSaving = true;
      this._copilotNotice = '正在保存副驾 Agent…';
      this.renderBody();
      void port.set(kind)
        .then((saved) => {
          this._copilotCurrent = saved.agentKind;
          this._copilotNotice = `已切换为 ${agentKindLabel(saved.agentKind)}，下一条副驾会话消息生效`;
        })
        .catch((error: unknown) => {
          this._copilotNotice = `保存失败：${error instanceof Error ? error.message : String(error)}`;
        })
        .finally(() => {
          this._copilotSaving = false;
          if (this.isConnected) this.renderBody();
        });
    }

    private renderBody(): void {
      const root = this.shadowRoot;
      const box = root?.querySelector('[data-role="body"]');
      if (!root || !box) return;

      const sections: string[] = [
        this.renderAppearance(),
        this.renderCopilotAgent(),
        this.renderPreferences(),
        // 自定义 agent 注册管理（@since v3.32，task_056）：端口注入了才渲染（非 Electron 降级）。
        ...(this._customAgents ? [this.renderCustomAgents()] : []),
        this.renderDanger(),
      ];
      box.innerHTML = sections.join('');
    }

    private loadCopilotAgent(): void {
      const port = this._adapter?.copilotAgents;
      if (!port || this._copilotLoaded) return;
      const generation = ++this._copilotLoadGeneration;
      void port.get()
        .then((saved) => {
          if (generation !== this._copilotLoadGeneration) return;
          this._copilotCurrent = saved.agentKind;
          this._copilotLoaded = true;
          this._copilotNotice = null;
        })
        .catch((error: unknown) => {
          if (generation !== this._copilotLoadGeneration) return;
          this._copilotLoaded = true;
          this._copilotNotice = `读取失败：${error instanceof Error ? error.message : String(error)}`;
        })
        .finally(() => {
          if (this.isConnected) this.renderBody();
        });
    }

    private loadModel(): void {
      const port = this._adapter?.backendPreferences;
      if (!port || this._modelLoaded) return;
      void port.getModel()
        .then((snapshot) => {
          this._model = snapshot;
          this._modelSourceDraft = snapshot.source;
          this._modelLoaded = true;
          this._modelNotice = null;
        })
        .catch((error: unknown) => {
          this._modelNotice = `模型配置读取失败：${error instanceof Error ? error.message : String(error)}`;
        })
        .finally(() => { if (this.isConnected) this.renderBody(); });
    }

    private saveModel(): void {
      const port = this._adapter?.backendPreferences;
      if (!port || this._modelSaving || this._modelTesting) return;
      const source = this._modelSourceDraft;
      const input: CopilotModelInput = { source };
      if (source === 'custom-api') {
        const endpoint = this.shadowRoot?.querySelector<HTMLInputElement>('[data-role="model-endpoint"]')?.value ?? '';
        const model = this.shadowRoot?.querySelector<HTMLInputElement>('[data-role="model-name"]')?.value ?? '';
        const apiKey = this.shadowRoot?.querySelector<HTMLInputElement>('[data-role="model-api-key"]')?.value ?? '';
        Object.assign(input, { endpoint, model, ...(apiKey ? { apiKey } : {}) });
      }
      this._modelSaving = true;
      this._modelNotice = '正在保存模型配置…';
      this.renderBody();
      void port.saveModel(input)
        .then((snapshot) => {
          this._model = snapshot;
          this._modelSourceDraft = snapshot.source;
          this._modelLoaded = true;
          this._modelNotice = `已保存：${snapshot.statusText}`;
        })
        .catch((error: unknown) => {
          this._modelNotice = `保存失败：${error instanceof Error ? error.message : String(error)}`;
        })
        .finally(() => {
          this._modelSaving = false;
          if (this.isConnected) this.renderBody();
        });
    }

    private testModel(): void {
      const port = this._adapter?.backendPreferences;
      if (!port || this._modelSaving || this._modelTesting) return;
      this._modelTesting = true;
      this._modelNotice = '正在发起真实最小调用…';
      this.renderBody();
      void port.testModel()
        .then(async (result) => {
          this._modelNotice = result.message;
          this._model = await port.getModel();
        })
        .catch((error: unknown) => {
          this._modelNotice = `自检失败：${error instanceof Error ? error.message : String(error)}`;
        })
        .finally(() => {
          this._modelTesting = false;
          if (this.isConnected) this.renderBody();
        });
    }

    private renderCopilotAgent(): string {
      const port = this._adapter?.copilotAgents;
      const preferences = this._adapter?.backendPreferences;
      const detected = resolveCopilotAgentOptions(this._state);
      const currentRow = detected.find((option) => option.kind === this._copilotCurrent);
      const rows = currentRow || detected.length === 0 ? detected : [
        {
          kind: this._copilotCurrent,
          label: agentKindLabel(this._copilotCurrent),
          installed: false,
          supported: true,
          selectable: false,
          reason: '当前值尚未出现在探测结果中',
        },
        ...detected,
      ];
      const options = rows.map((option) => `
        <option value="${escapeHtml(option.kind)}" ${option.kind === this._copilotCurrent ? 'selected' : ''}
                ${option.selectable ? '' : 'disabled'}>
          ${escapeHtml(option.label)}${option.selectable ? '' : `（${escapeHtml(option.reason ?? '不可用')}）`}
        </option>
      `).join('');
      const hint = this._copilotNotice
        ?? (port ? '修改后写入 service 配置；下一条副驾消息会使用新 Agent 开启对应会话。' : '副驾设置服务未连接，当前只能显示缺省值。');
      const custom = this._modelSourceDraft === 'custom-api';
      const customRows = custom ? `
        <div class="row">
          <div class="row-text"><span class="row-label">API 地址</span><span class="row-hint">OpenAI 兼容 base URL 或完整 /chat/completions 地址</span></div>
          <input class="field" data-role="model-endpoint" type="url" value="${escapeHtml(this._model.endpoint)}" placeholder="https://api.openai.com/v1" />
        </div>
        <div class="row">
          <div class="row-text"><span class="row-label">模型名</span><span class="row-hint">例如 gpt-4o-mini；自检会真实调用这个模型</span></div>
          <input class="field" data-role="model-name" value="${escapeHtml(this._model.model)}" placeholder="gpt-4o-mini" />
        </div>
        <div class="row">
          <div class="row-text"><span class="row-label">API Key</span><span class="row-hint">${this._model.hasApiKey ? '已存入系统凭据服务；留空表示不更换' : '仅写入桌面凭据服务，不进入配置文件'}</span></div>
          <input class="field" data-role="model-api-key" type="password" value="" autocomplete="new-password" placeholder="${this._model.hasApiKey ? '留空保持原 Key' : '输入 API Key'}" />
        </div>
      ` : `
        <div class="row">
          <div class="row-text"><span class="row-label">本机 CLI</span><span class="row-hint">无需 API Key；上方选择已安装 Agent，探测不可用时副驾自动降级为规则路由。</span></div>
        </div>
      `;
      return `
        <div class="group" data-group="copilot-agent">
          <div class="group-name">模型与副驾</div>
          <div class="row">
            <div class="row-text">
              <span class="row-label">模型来源</span>
              <span class="row-hint" data-role="model-status" data-status="${this._model.status}">${escapeHtml(this._modelNotice ?? this._model.statusText)}</span>
            </div>
            <select class="field" data-role="model-source" aria-label="模型来源" ${preferences && !this._modelSaving ? '' : 'disabled'}>
              <option value="cli" ${custom ? '' : 'selected'}>本机 CLI</option>
              <option value="custom-api" ${custom ? 'selected' : ''}>自定义 API</option>
            </select>
          </div>
          <div class="row">
            <div class="row-text">
              <span class="row-label">默认副驾</span>
              <span class="row-hint">当前值：<strong data-role="copilot-agent-current">${escapeHtml(agentKindLabel(this._copilotCurrent))}</strong></span>
              <span class="row-hint" data-role="copilot-agent-notice">${escapeHtml(hint)}</span>
            </div>
            <div class="row-ctl">
              <select class="field" data-role="copilot-agent" aria-label="副驾 Agent"
                      ${port && !this._copilotSaving ? '' : 'disabled'}>
                ${options || `<option value="${this._copilotCurrent}" selected disabled>${escapeHtml(agentKindLabel(this._copilotCurrent))}（等待探测）</option>`}
              </select>
            </div>
          </div>
          ${customRows}
          <div class="row">
            <div class="row-text"><span class="row-hint">自检针对已保存配置；失败会返回真实 HTTP、网络或超时原因。</span></div>
            <div class="row-ctl">
              <button type="button" class="ctl" data-role="model-save" ${preferences && !this._modelSaving && !this._modelTesting ? '' : 'disabled'}>${this._modelSaving ? '保存中…' : '保存配置'}</button>
              ${custom ? `<button type="button" class="ctl" data-role="model-test" ${preferences && this._model.configured && !this._modelSaving && !this._modelTesting ? '' : 'disabled'}>${this._modelTesting ? '自检中…' : '连通性自检'}</button>` : ''}
            </div>
          </div>
        </div>
      `;
    }

    // —— 自定义 agent 注册管理（@since v3.32，task_056）——
    /** 拉注册行快照：成功补画（renderBody），失败给只读提示（设置屏不能被注册表卡死）。 */
    private loadCustomAgents(): void {
      const port = this._customAgents;
      if (!port) return;
      void port
        .list()
        .then((result) => {
          this._customRows = result.ok && result.agents ? result.agents : [];
          this._customRowsLoaded = true;
          this._customNotice = result.ok ? null : result.error ?? '读取自定义 agent 列表失败';
        })
        .catch((error: unknown) => {
          this._customRowsLoaded = true;
          this._customNotice = error instanceof Error ? error.message : String(error);
        })
        .finally(() => {
          if (this.isConnected) this.renderBody();
        });
    }

    /** 移除一条注册：断的是检测行（角色档案保留 —— task_056 规格⑤）；成功后重拉列表。 */
    private removeCustomAgent(id: string): void {
      const port = this._customAgents;
      if (!port || id.length === 0) return;
      this._customNotice = '正在移除注册…';
      this.renderBody();
      void port
        .remove(id)
        .then((result) => {
          this._customNotice = result.ok ? null : result.error ?? '移除失败';
        })
        .catch((error: unknown) => {
          this._customNotice = error instanceof Error ? error.message : String(error);
        })
        .finally(() => this.loadCustomAgents());
    }

    private renderCustomAgents(): string {
      const rows = this._customRows;
      const list = !this._customRowsLoaded
        ? '<div class="row-hint">正在读取自定义 agent 列表…</div>'
        : rows.length === 0
          ? '<div class="row-hint">还没有自定义 agent 注册（首启向导的扫描步里添加）</div>'
          : rows
              .map(
                (agent) => `
          <div class="row" data-role="custom-agent-row" data-id="${escapeHtml(agent.id)}">
            <div class="row-text">
              <span class="row-label">${escapeHtml(agent.name)}</span>
              <span class="row-hint">${escapeHtml(agent.probeCmd)} · 解析器 ${agent.outputParser === 'json' ? 'json（提字段）' : 'plain（整段）'}</span>
            </div>
            <div class="row-ctl">
              <button type="button" class="ctl" data-custom-remove="${escapeHtml(agent.id)}">移除注册</button>
            </div>
          </div>`
              )
              .join('');
      const notice = this._customNotice
        ? `<div class="row-hint" data-role="custom-agent-notice">${escapeHtml(this._customNotice)}</div>`
        : '';
      return `
        <div class="group" data-group="custom-agents">
          <div class="group-name">自定义 agent</div>
          <div class="row-hint">移除注册只是不再检测它、也不再派活给它：已建的角色档案保留（不再参与检测与健康监测）。新增注册在首启向导的扫描步。</div>
          ${notice}
          ${list}
        </div>
      `;
    }

    private renderAppearance(): string {
      const skins = SKIN_OPTIONS.map(
        (skin) => `
          <button type="button" class="ctl" data-skin="${skin.id}" data-active="${skin.id === this.currentThemeId}"
                  title="${skin.hint}">${skin.label}</button>`
      ).join('');

      return `
        <div class="group" data-group="appearance">
          <div class="group-name">外观</div>
          <div class="row">
            <div class="row-text">
              <span class="row-label">皮肤</span>
              <span class="row-hint">整屏配色与字号一起切换，界面各处自动跟着变</span>
            </div>
            <div class="row-ctl">${skins}</div>
          </div>
          ${this.renderLanguageRow()}
        </div>
      `;
    }

    /**
     * 语言行（@since v3.47，task_1797248631889_28）：两枚语言按钮，文案随语言域走。
     *   active 跟 core 广播走（normalizeLocale(this._state?.locale)，缺省回落 zh-CN）——
     *   真相在 core，本屏不自存第二份（同皮肤高亮读主题控制器的口径）。
     */
    private renderLanguageRow(): string {
      const active = normalizeLocale(this._state?.locale);
      const t = active === 'en' ? LANGUAGE_ROW_TEXT.en : LANGUAGE_ROW_TEXT.zh;
      const buttons = LOCALE_OPTIONS.map((option) => `
              <button type="button" class="ctl" data-lang="${option.id}"
                      data-active="${option.id === active}" aria-pressed="${option.id === active}">${escapeHtml(option.label)}</button>
            `).join('');
      return `
          <div class="row" data-role="language-row">
            <div class="row-text">
              <span class="row-label">${escapeHtml(t.label)}</span>
              <span class="row-hint">${escapeHtml(t.hint)}</span>
            </div>
            <div class="row-ctl">${buttons}</div>
          </div>
        `;
    }

    /** 语言切换（@since v3.47）：只发命令 —— 落库 / 广播 / 落盘都在 core（本屏零持久化）。 */
    private selectLocale(locale: LocaleId): void {
      this._adapter?.dispatch({ type: 'settings.locale', locale });
    }

    /**
     * 偏好组（@since v3.6，task_116）：四行统一走 localStorage 直写。
     *   值每次渲染时现读（不存第二份真相）；点击 → 写键 → 重画 → 文字在「开 / 关」之间翻转。
     *   DOM 上带 data-storage-key：单测 / e2e 不用猜键名就能断言"写进了哪一格"。
     */
    private renderPreferences(): string {
      const rows = PREFERENCE_ROWS.map((row) => {
        const on = row.id === 'context' ? this._contextEnabled : readPreference(row.storageKey);
        // 音效行多一个音量控件（@since v3.6，task_116）：档位按钮 + 滑条，写声音引擎的音量键。
        const extra = row.id === 'sfx' ? this.renderSfxVolume() : '';
        const legacy = row.legacyAttr ? ` ${row.legacyAttr}="1"` : '';
        const disabled = row.id === 'context'
          && (!this._adapter?.backendPreferences || !this._contextLoaded || this._contextSaving);
        const hint = row.id === 'context' && this._contextNotice ? this._contextNotice : row.hint;
        return `
          <div class="row" data-pref-row="${row.id}">
            <div class="row-text">
              <span class="row-label">${row.label}</span>
              <span class="row-hint"${row.id === 'context' ? ' data-role="context-notice"' : ''}>${escapeHtml(hint)}</span>
            </div>
            <div class="row-ctl">
              ${extra}
              <button type="button" class="ctl" role="switch" aria-checked="${on}"
                      data-pref="${row.id}" data-storage-key="${row.storageKey}"${legacy}${disabled ? ' disabled' : ''}>${on ? '开' : '关'}</button>
            </div>
          </div>
        `;
      }).join('');

      return `
        <div class="group" data-group="preferences">
          <div class="group-name">偏好</div>
          ${rows}
          ${this.renderOnboardingTourRow()}
        </div>
      `;
    }

    /**
     * 「轻引导」行（@since task_212_02）：偏好组四行之后追加的一行 —— 右侧「重看」把三步指路重走一遍。
     *   标记的真相源在后端偏好，本屏不读不写它，只经回调叫组合根 `tour.start({ force: true })`。
     *   回调缺席（宿主没接）⇒ **行还在、按钮禁用并在 title 里说明原因** —— 二选一里取这一条，
     *   沿用危险区的假按钮禁令口径（一个点了没反应的按钮比没有按钮更糟；行留着让「有这个功能」可见）。
     *   不进 PREFERENCE_ROWS：那一表是「带存储键的开关」，本行没有可存的值。
     */
    private renderOnboardingTourRow(): string {
      const ctl = this._adapter?.onReplayOnboardingTour
        ? `<button type="button" class="ctl" data-role="replay-onboarding-tour">重看</button>`
        : `<button type="button" class="ctl" data-role="replay-onboarding-tour" disabled
             title="此处未接入轻引导，暂不能重看">重看</button>`;
      return `
          <div class="row" data-role="onboarding-tour-row">
            <div class="row-text">
              <span class="row-label">轻引导</span>
              <span class="row-hint">三步指路：命令行 → 新建角色 → 看战场态势</span>
            </div>
            <div class="row-ctl">${ctl}</div>
          </div>
        `;
    }

    /**
     * 音效行的音量控件（@since v3.6，task_116）：档位按钮 + 滑条，都写声音引擎的音量键。
     *   why 按钮 + 滑条都要：按钮给"点一下就换一个值"（死功能 #5 的正解），
     *   滑条给"我要 45%"的细调 —— 两者写的是同一个真相源（stratix.sound.volume）。
     */
    private renderSfxVolume(): string {
      const volume = readSoundVolume();
      const label = volumeLabel(volume);
      return `
        <button type="button" class="ctl" data-role="sfx-volume-preset"
                title="音量 ${label}（点击切换档位）" aria-label="音量 ${label}">${label}</button>
        <input type="range" class="ctl-range" min="0" max="100" step="5" value="${volume}"
               data-role="sfx-volume" aria-label="音效音量"
               title="音量 ${label}">
      `;
    }

    private renderDanger(): string {
      const rows = DANGER_ACTIONS.map((action) => {
        // 未落地的命令不给可点按钮（@since v3.6，task_116）：假按钮禁令 ——
        //   一个点了没反应的按钮比没有按钮更糟。行还在，说明白它为什么不能点。
        // @since v3.52（mission_1797202241719_21）：两条危险动作都已落地（cache.clear 在
        //   core/cache.ts + runtime 接线），本分支只剩防御位 —— 词表再进未落地项时按老规矩禁用。
        const ctl = action.implemented
          ? `<button type="button" class="ctl" data-danger="${action.id}">${action.buttonLabel}</button>`
          : `<button type="button" class="ctl" disabled
               title="该命令尚未落地（目前没有实际处理）">${action.buttonLabel}</button>`;
        return `
          <div class="row" data-danger-row="${action.id}">
            <div class="row-text">
              <span class="row-label">${action.label}</span>
              <span class="row-hint">${action.hint}</span>
            </div>
            <div class="row-ctl">${ctl}</div>
          </div>
        `;
      }).join('');

      return `
        <div class="group" data-group="danger">
          <div class="group-name">危险区 · 需二次确认</div>
          ${rows}
        </div>
      `;
    }
  }

  customElements.define(SETTINGS_SCREEN_TAG, SettingsScreen);
  return SettingsScreen as unknown as typeof HTMLElement;
}

/** 危险动作 id 收窄：DOM 上的 data-* 是外部输入，必须校验后才当命令 type 用（不猜、不静默吞）。 */
function isDangerActionId(value: string | null): value is DangerActionId {
  return DANGER_ACTIONS.some((action) => action.id === value);
}

/**
 * 把组合根经 options 传进来的「重看轻引导」回调并进 deps（@since task_212_02）。
 * why 不用对象展开（`{ ...deps, onReplayOnboardingTour }`）：deps.themeId 是**活的 getter**
 *   （皮肤切换后高亮要跟着变），展开会把当前值拍成快照 —— 高亮停在挂载那一刻的皮肤上。
 *   按属性描述符原样搬（getter 仍是 getter），只多加一个自有属性；deps 本身一个字不改。
 *   前提（已核）：deps 的能力都是**自有属性** —— 生产是 createHudBusAdapter 返回的对象字面量
 *   （themeId 是自有 getter），测试夹具是对象字面量；原型上没有需要搬的东西。
 */
function withOnboardingReplay(
  deps: SettingsScreenDeps,
  onReplayOnboardingTour: (() => void) | undefined
): SettingsScreenDeps {
  if (!onReplayOnboardingTour) return deps;
  const merged = Object.create(Object.getPrototypeOf(deps)) as SettingsScreenDeps;
  Object.defineProperties(merged, {
    ...Object.getOwnPropertyDescriptors(deps),
    onReplayOnboardingTour: {
      value: onReplayOnboardingTour, enumerable: true, writable: true, configurable: true,
    },
  });
  return merged;
}

/**
 * 挂载工厂：本仓库屏 / 面板的统一装配口径（与 mountMissionConfirm 一致）——
 *   建元素、注入 adapter、挂进容器，返回 unmount 闭包。
 *   options.occlusion：危险区确认框登记进遮挡栈用（ESC 只关栈顶 —— 不连带关设置屏）。
 *   options.onReplayOnboardingTour（@since task_212_02）：「重看轻引导」的落地面，并进给组件的 deps。
 */
export function mountSettingsScreen(
  deps: SettingsScreenDeps,
  host: HTMLElement,
  options: {
    readonly customAgents?: CustomAgentsPort | null;
    readonly occlusion?: OcclusionController | null;
    readonly onReplayOnboardingTour?: () => void;
  } = {}
): () => void {
  defineSettingsScreen();
  const element = document.createElement(SETTINGS_SCREEN_TAG) as StratSettingsScreenElement;
  element.adapter = withOnboardingReplay(deps, options.onReplayOnboardingTour);
  element.occlusion = options.occlusion ?? null;
  if (options.customAgents) element.customAgents = options.customAgents;
  host.appendChild(element);
  // 移除元素会触发 disconnectedCallback → 退订，订阅随之释放。
  return () => { element.remove(); };
}