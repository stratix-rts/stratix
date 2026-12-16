/**
 * 文件职责：HUD 主屏壳 —— 一个挂载容器，把核心 HUD 区块组织起来（顶栏态势摘要 / agent 侧栏 /
 *   命令面板 / 态势总览 / 日志抽屉），通过事件桥把组件交互翻译成 HudCommand。
 *   组件本层不直连 core/bus。
 *   屏位路由（@since v3.6）：依据 WorldState.currentScreen 切换 main / settings / character
 *   三屏之一的渲染；status-screen 不占独立屏位，仍以"主屏浮动区块"形态挂载，
 *   跳转出去走 ui.navigate，落到 store.currentScreen 后由本屏切换渲染。
 *   顶栏形态（@since v3.4，task_089；docs/hud-redesign-proposal.html §2.5 Z1 规格）：
 *     19 个元素 → **7 个元素封顶** = 品牌 + 态势胶囊（单位/任务/会话三值合一）+ 通知徽标
 *     + 声音（音量滑条收进它的弹出层）+ 导演 + 演示 + 溢出菜单（收纳 5 项低频操作：
 *     聊天 / 会话 / 角色 / 设置 / 像素风）。三个 on/off 文本标签（theme/demo/director-tag）删除 ——
 *     **开关点亮即状态**，不再有第二份文本（§4 A13）。
 *   顶栏图标（@since v3.6，task_121）：四件按钮与溢出菜单五项**全部换成 SVG 图标**
 *     （widgets/icon-set.ts 的线条图标组）—— 原来的 🔊 / 🎬 / ▶ / ⋯ 是 **emoji（字形）**，
 *     跟"战术线条风"对不上（审美评估：西装配拖鞋）。图标走 currentColor → 随皮肤换色。
 *   布局形态（@since v3.7，task_020）：**RTS 悬浮布局** —— 战场占满视口，HUD 环绕四周悬浮
 *   （顶栏态势摘要 / 左单位竖栏 / 右态势总览+日志抽屉 / 底命令横条），子屏与抽屉覆盖在最上层。
 *   交互铁律：除 HUD 实体面板外，空白区域的 pointer-events 必须穿透到 Phaser 画布
 *   （拖拽平移 / 框选 / 滚轮缩放不被遮挡）—— 容器 pointer-events:none，只有面板开 auto。
 *   来源：docs/REFACTOR_PLAN_V3.md §2 screens/ 层级；用户反馈「hud 并没有环绕整个 rts 屏幕」。
 * 输入：父容器（mount 时传入 DOM 节点）；总线适配器（dispatch 入口）。
 * 输出：渲染到父容器的 DOM；交互通过 strat-button-click / 等事件触发 adapter.dispatch。
 * 禁止事项：
 *   1. import 任何 src/world/、src/stratix-rts/、vue/react/pinia —— 铁律；
 *   2. 直接 emitCommand —— 全部走注入的 adapter（事件 → adapter.dispatch）；
 *   3. 写死颜色 / 边框 —— 全部引用 --srf-* 变量；
 *   4. 跨屏业务态 —— 本屏不持有业务态，只持有"当前选中皮肤 / 当前屏位"等纯展示态；
 *      当前屏位以 core 广播的 WorldState.currentScreen 为单一口径（status-screen 同源）。
 *
 * 屏位路由约定（@since v3.6，本任务接线）：
 *   - currentScreen 为 undefined / 'main' 时：渲染主屏布局（命令面板 + agent 侧栏 + 态势总览 + 日志抽屉）；
 *   - 'settings' 时：替换内容区为 settings-screen（settings 自带返回按钮 → ui.navigate(main)）；
 *   - 'character' 时：替换内容区为 character-screen（character 自带返回按钮 → ui.navigate(main)）；
 *   - 'chat' 由 core 解释为"打开聊天抽屉"，不入 currentScreen（见 core/types.ts 注释），
 *     故本屏不为此分支 —— 顶栏按钮另发 stratix:chat-open，由组合根打开角色抽屉。
 *   why 用 replace 而非 overlay：sub-screen 自身带 topbar + body + 返回按钮，
 *   若仍渲染主屏 topbar/抽屉会出现双 topbar 与抽屉占视野；直接换内容区更稳。
 *
 * ★ 宿主归属铁律（@since v3.4，task_097）：本屏**只写自己的子树**（style + .hud-root），
 *   绝不重写宿主（host.innerHTML）。组合根把覆盖层（小地图 / 事件轨 / toast / 聊天抽屉 /
 *   里程碑 / 快捷键帮助）挂在同一个宿主下 —— 宿主被重写 = 那些覆盖层当场消失且永不重挂，
 *   真机表现是「点一下演示开关，之后小地图、事件轨、聊天入口全部没反应」。
 *
 * ★ 子屏 = 全屏弹窗（@since v3.5，task_099）：settings / character 两个子屏走
 *   **全屏弹窗壳**（遮罩 + 居中面板，hud/layers/occlusion.ts）——
 *   ① 弹窗开着时，四角常驻件（顶栏 / 控制岛 / 事件轨 / 小地图）统一降对比 + 禁点（遮挡规则 R1）；
 *   ② ESC 可关 + 点遮罩可关（双关闭途径必齐 —— 方案 §二 R4），两条都收口到「回主屏」这条命令。
 */

import type { WorldState } from '../../core/types';
import type { HudBusAdapter } from '../bridge/bus-adapter';
import type { GatewayLinkPort } from '../bridge/gateway-link-port';
import type { ReplayController } from '../components/replay/replay-controller';
import type { TeamWizardPort } from '../components/team-wizard/team-wizard-port';
// 遮挡规则（@since v3.5，task_099）：全屏弹窗壳（遮罩 + 居中面板 + ESC/遮罩双关闭）
//   + 遮挡控制器（弹窗开着 → 四角常驻件降对比禁点）。
import { mountModalShell, type OcclusionController } from '../layers/occlusion';
// 宿主动作登记口（@since v3.9，task_150）：⌘K 面板要能叫到本屏的私有能力
//   （日志抽屉 / 态势屏）—— 它们不落总线契约（core 不该知道 HUD 有个抽屉），
//   走这张动作表登记；注销随本屏卸载（全局单例 —— 留着会变成「永远可用但点了没反应」的幽灵）。
import { registerAppAction } from '../lib/app-actions';
import type { CopilotToolbarPort } from '../panels/copilot-toolbar-model';
import type { NeedsYouReadPort } from '../panels/needs-you-catalog';
import type { PipelineFeedInput } from '../panels/pipeline-catalog';
import type { SessionHistoryPort } from '../panels/session-catalog';
import type { StratSessionPanelElement } from '../panels/session-panel';
import type { TaskStatsProvider } from '../panels/task-assign-catalog';
import type { TaskBoardReadPort } from '../panels/task-board-catalog';
// 声音包（@since v3.3，task_083）：顶栏的总开关 + 音量滑条 —— 读写 localStorage
//   （真源在 hud/sound-engine.ts，引擎每次播放现读，这里只做读写与回显）。
import { readSoundVolume } from '../sound-engine';
import { demoMode } from '../theme/demo-mode';
import { defineStratButton } from '../widgets/strat-button';

import type { AgentManifestPort } from './agent-manifest-port';
import type { AppearancePreviewPort } from './appearance-preview-port';
import { mountCharacterScreen } from './character-screen';
import type { CustomAgentsPort } from './custom-agents-port';
import type { GrowthStatsPort } from './growth-catalog';
import { mountMainScreenControls, type MainScreenFocusSearchOptions } from './main-screen-controls';
import { renderMainScreenLayout } from './main-screen-layout';
import { mountMainScreenPanels } from './main-screen-panels';
import { MAIN_SCREEN_STYLE } from './main-screen-style';
import { currentTaskLine, volumeLabel, type CameraViewPort, type ProjectDrawerTogglePort, type WorldSyncStatusPort } from './main-screen-view';
import { mountSettingsScreen } from './settings-screen';

export { currentTaskLine, nextVolumePreset, volumeLabel, VOLUME_PRESETS } from './main-screen-view';
export type {
  CameraViewEvent,
  CameraViewFacts,
  CameraViewPort,
  ProjectDrawerTogglePort,
  WorldSyncStatus,
  WorldSyncStatusPort,
} from './main-screen-view';

/** currentScreen 缺省回落（与读取 WorldState.currentScreen 的各处共用）。 */
const DEFAULT_SCREEN: WorldState['currentScreen'] = 'main';

/** 渲染判定用的窄类型：屏位路由只关心这四个值的差异。 */
type CurrentScreen = 'main' | 'settings' | 'character';

function resolveCurrentScreen(state: WorldState | null): CurrentScreen {
  const screen = state?.currentScreen ?? DEFAULT_SCREEN;
  // 'chat' 由 core/types 注释说明不由 currentScreen 承载；runtime 也不会写它进来 —— 落到 'main'。
  return screen === 'settings' || screen === 'character' ? screen : 'main';
}

export const MAIN_SCREEN_TAG = 'strat-main-screen';

/**
 * 顶栏可见元素位（@since v3.4，task_089；docs/hud-redesign-proposal.html §2.5 Z1 规格；
 *   @since v3.8，task_137：**7 位 → 4 位**的减密度改版）。
 *
 * why 是一张显式清单而不是「数 DOM 节点」：验收口径是「顶栏可见元素 ≤N」，
 *   而顶栏内部本来就有子节点（胶囊里 3 个计数、弹出层里的 8 个菜单项）—— 不先定义
 *   「一个元素位 = 一个可见件」，这个数字就没法数、也没法回归。
 *   渲染时每个元素位都打 `data-topbar-item="<位名>"`，单测按这张清单逐位核对。
 *
 * 4 位（@since v3.8，task_137 —— 视觉权重：当前任务一句话 > 战场态势 > 其余收纳）：
 *   brand    品牌标识（§4 A1）—— 降为辅助级字号（不再是顶栏主角）
 *   task     **当前任务一句话**（新增）—— 标题级字号，顶栏的视觉主角
 *   capsule  态势胶囊：单位 / 任务 / 会话三值合一（§4 A2）+ 通知徽标（§4 A3，收进胶囊内）
 *   overflow 溢出菜单（收纳 8 项：声音 / 导演 / 演示 + 聊天 / 会话 / 角色 / 设置 / 像素风）
 *   why 从 7 位降到 4 位：声音 / 导演 / 演示是**低频开关**，常驻顶栏只是占位 ——
 *     收进 ⋯ 菜单后功能一条不少（点亮即状态的语义不变），同屏可见元素数 7 → 4（-43%）。
 *
 * 5 位（@since v3.10，task_154 —— 加回一个「+ 角色」）：
 *   create-character  新建角色一级入口（图标 + 文字）—— 用户原话「不知道如何添加 agent」：
 *     建角色的入口原先只在 ⌘K 与战场空态里，等于**藏起来**。
 *     新建角色是产品的主动作之一（agent 是被指挥的对象），它值得一个常驻位；
 *     低频开关（声音 / 导演 / 演示）仍然收在 ⋯ 菜单里 —— 密度没失控，只是把主角放对位置。
 *
 * 6 位（@since task_226 / S6-2a，mission_1796687228840_16 —— Atlas 页下线）：
 *   projects  项目抽屉的触发按钮（纯图标钮）—— 添加项目 / 归档 / 待分配 Agent 收进项目抽屉后，
 *     这是它们在界面上唯一的入口，必须常驻；主屏只经 ProjectDrawerTogglePort 转两件事（点击 / 开合对账）。
 *
 * 位次（@since task_1797214550031_62 · 项目抽屉打磨 —— 归位到设计规格 §1.4 / §3.2）：
 *   brand → **projects** → task → capsule → create-character → overflow
 *   why projects 提到第 2 位：规格 §1.4 写「顶栏品牌位右侧新增按钮『项目』」，
 *     §3.2 的焦点顺序表把它排在第 2 位（品牌位 → 项目 → 搜索 → 胶囊 → 角色 → ⋯）；
 *     原实现把它放在右端动作区（触发点在屏幕最右、抽屉开在最左，相距约 1136px，没有指向关系）。
 *   why 这张表要跟着改：单测按位清点 DOM 里的 [data-topbar-item] —— 位次变了，表就得变，
 *     否则「清点」这一条护栏会在真机已经改对的情况下红掉。
 *   注意：搜索框不在本表里（它没有 data-topbar-item），它的位置在 task 与 capsule 之间（§3.2 第 3 位）。
 */
export const TOPBAR_ITEM_ROLES = Object.freeze([
  'brand',
  'projects',
  'task',
  'capsule',
  'create-character',
  'overflow',
] as const);

/**
 * ⋯ 溢出菜单收纳的项（@since v3.4，task_089；§4 功能对照表 A4 / A9 / A10 / A11 / A12；
 *   @since v3.8，task_137：5 项 → 8 项 —— 声音 / 导演 / 演示三个低频开关也收进来）。
 *   why 是一张清单：功能零删减是硬验收，清单让"哪几项"可核对、可回归。
 */
export const TOPBAR_OVERFLOW_ROLES = Object.freeze([
  'sound',
  'director',
  'demo',
  'chat',
  'sessions',
  'character',
  'settings',
  'theme',
] as const);

/**
 * 回放条槽位（@since v3.3，task_082）—— 本屏只认「一个控制器」，不认数据源。
 * controller = null → 挂空条（显示「今天还没有任务记录」，不显示假时间轴）。
 */
export interface ReplaySlotOptions {
  readonly controller: ReplayController | null;
}

export interface MainScreenHandle {
  /** 把渲染出口挂到指定 DOM 节点；返回 unmount 闭包。 */
  mount(host: HTMLElement): () => void;
  /** 当前激活主题（只读，方便测试断言）。 */
  readonly currentThemeId: 'default' | 'pixel';
}

/**
 * 主屏可选依赖（@since v3.20，task_041）：形象预览端口 —— 由组合根（main-entry）注入，
 *   供角色屏的形象编辑面板用（与向导屏共享同一实例；缺省不注入，面板降级成提示语）。
 * @since v3.26（task_050）taskStats：派发推荐的历史统计提供口 —— 透传给 agent-panel 的
 *   「交给谁」选择器（表单打开时取一次；缺省不注入 = 无历史中性降级）。
 * @since v3.27（task_051）pipelines：流水线站态实时读数口 —— 透传给 agent-panel 的
 *   流水线卡片（app 层 pipeline-service.feed 同构注入；缺省不注入 = 面板不显示卡片，
 *   表单仍可发起 —— 只是发起后看不到站序读数）。
 */
export interface MainScreenOptions {
  /** task_185：任务结果信封只读取口；缺省时看板明确显示未附着，不编造任务。 */
  readonly taskBoard?: TaskBoardReadPort | null;
  /**
   * 一句话建队的写面端口（@since mission_1797444818877_8）：看板头栏『建队』入口打开的向导屏用它
   * 调后端预览 / 确认端点。缺省（undefined）⇒ 由面板层用 HUD 边界层的 HTTP 适配器；
   * 显式 null ⇒ 向导如实说「服务未接入」，不发任何请求。
   */
  readonly teamWizard?: TeamWizardPort | null;
  /** 「需要你」收件箱读口（S3b-2）：右栏披露条里「态势」左边的入口 + 它下面的面板槽位；缺省 / null ⇒ 不挂（不占位）。 */
  readonly needsYou?: NeedsYouReadPort | null;
  readonly appearance?: AppearancePreviewPort;
  readonly taskStats?: TaskStatsProvider;
  readonly pipelines?: PipelineFeedInput;
  /**
   * 成长看板数据口（@since v3.36，task_061）：角色屏「成长」tab 与全场总览排行的数据源。
   * 缺省 = 引导语降级（非 Electron 场景），不拆屏可用性。
   */
  readonly growth?: GrowthStatsPort | null;
  /**
   * Agent 能力清单端口（@since task_217_03_02）：角色屏「能力」tab 的数据源（Adapter Manifest 只读投影）。
   * 缺省 = 能力区降级成「能力信息未接上」（与 appearance / growth 同口径：不拆屏可用性）。
   */
  readonly agentManifests?: AgentManifestPort | null;
  /**
   * 自定义 agent 注册端口（@since v3.32，task_056）：设置屏的注册管理组（查看 / 移除，
   * 新增入口在向导）。缺省 = 不显示该组（非 Electron 降级）。
   */
  readonly customAgents?: CustomAgentsPort | null;
  /**
   * 会话历史的读取口（@since v3.43，task_095）—— 会话面板「历史抽屉」的两路真 IO
   *   （角色对话历史 / 会话事件流）。缺省 = 历史读取器未附着（面板如实说明，不显示假数据）。
   */
  readonly sessionHistory?: SessionHistoryPort;
  /**
   * 当日回放（@since v3.3，task_082）—— 底栏时间轴 scrubber 的控制器。
   * 控制器在组合根建（它要 app 层的读取口）；缺省 / controller=null → 回放条显示**空态**
   * （「今天还没有任务记录」—— 观众看得见这条时间轴在哪儿，而不是组件凭空消失）。
   */
  readonly replay?: ReplaySlotOptions | null;
  /**
   * 遮挡控制器（@since v3.5，task_099）—— 全屏弹窗（设置屏 / 角色屏）登记进去，
   * 于是弹窗开着时**四角常驻件统一降对比 + 禁点**（R1），ESC 也由它统一路由到栈顶（R4）。
   * 缺省 = 只接双关闭途径（ESC + 遮罩），不做四角降对比（单屏单测用的最小形态）。
   */
  readonly occlusion?: OcclusionController | null;
  /**
   * 网关连通性端口（@since v3.7，task_127）—— 态势屏「网关连接」那一行的真相源，
   *   与顶栏下方的全局横幅读**同一份**三级态（在线 / 降级 / 离线）。
   *   缺省 = 未接入探测（那一行如实说「未探测」，不谎报在线）。
   */
  readonly gateway?: GatewayLinkPort | null;
  /**
   * world-sync 视图存活性端口（@since task_237）—— 顶栏下方的状态条读它：
   *   「尚未收到可信快照 / 连接断开重连中 / service 不可用」三种情况都**必须可见**，
   *   否则客户端会把「没收到」显示成「战场是空的」（task_237 的假空世界）。
   *   缺省 = 本地直连模式（没有 world-sync 连接这回事）⇒ 状态条不出现。
   */
  readonly worldSync?: WorldSyncStatusPort | null;
  /**
   * 相机视图态端口（@since task_224 / S2b）—— 顶栏品牌位双态（「返回全局」⇄「返回战场」）与
   *   读屏播报的真相源：相机在「总览 / 战场」哪一态只有世界层知道，经 world 通道的
   *   `camera.viewmode` 广播，由组合根订阅后经本端口喂进来（HUD 不直接依赖 core/bus）。
   *   缺省 / null = 没有端口 ⇒ 品牌位一切与现状一致（战场态文案，点击只派 camera.overview）。
   */
  readonly cameraView?: CameraViewPort | null;
  /**
   * 「新建角色」一级入口（@since v3.10，task_154）：顶栏「+ 角色」按钮的落地面 ——
   *   直达**既有建档向导**（与战场空态 CTA / ⌘K「新建角色」同一条路，一处口径）。
   *   缺省 = 没注入 → 按钮退到角色中心（既有路由），不留死按钮。
   */
  readonly onCreateCharacter?: (() => void) | null;
  /**
   * 项目抽屉开关端口（@since task_226 / S6-2a）：顶栏「项目」按钮的落地面 —— 点击 ⇒ onToggle，
   *   抽屉开合 ⇒ 对账按钮的 aria-expanded。缺省 = 没注入 → 按钮点了不派任何东西。
   */
  readonly projectDrawer?: ProjectDrawerTogglePort | null;
  /**
   * 设置屏「重看轻引导」的落地面（@since task_212_02）—— 原样透传给设置屏偏好组末行。
   *   缺省 = 没注入 → 该行的「重看」不给可点按钮（设置屏自己的假按钮禁令），不留死按钮。
   */
  readonly onReplayOnboardingTour?: () => void;
  /** RTS 顶栏统一搜索；组合根注入 world 的项目总览只读投影与统一焦点协调器。 */
  readonly focusSearch?: MainScreenFocusSearchOptions;
  /**
   * 副驾工具栏端口（@since task_222）：主画布底栏成为副驾入口（收件人徽标 + driver 徽标 + 回执浮层）。
   * 缺省 / null = 底栏**不是**副驾入口 —— DOM / 占位文案 / 提交语义 / 样式与 task_222 之前逐字相同。
   */
  readonly copilot?: CopilotToolbarPort | null;
}

/** 工厂：构造 main-screen 句柄；接受一个已建好的 bus-adapter（依赖注入）。 */
export function createMainScreen(adapter: HudBusAdapter, options: MainScreenOptions = {}): MainScreenHandle {
  defineStratButton();

  const renderTo = (host: HTMLElement): () => void => {
    let currentScreen: CurrentScreen = 'main';
    /** 子屏挂载闭包（卸 sub-screen 时调用；null = 当前没挂任何子屏）。 */
    let unmountSubScreen: (() => void) | null = null;
    /** 主屏布局内各组件的挂载闭包（拆解 / 重建主布局时同步生命周期）。 */
    let unmountMain: (() => void) | null = null;
    /** 演示模式订阅的退订闭包（演示开关变化 → 主屏布局重渲）。 */
    let unsubscribeDemo: (() => void) | null = null;
    /** 皮肤订阅的退订闭包（皮肤变化 → ⋯ 菜单项回显）。 */
    let unsubscribeTheme: (() => void) | null = null;
    /** core 订阅闭包（订阅 WorldState.currentScreen 变化）；只在 mount 期间存在。 */
    let unsubscribeState: (() => void) | null = null;
    /**
     * 「重看轻引导」的中转标志（@since task_212_02 R3）。
     *   why 需要中转：设置屏一进来就把主屏布局拆了（`rootEl.innerHTML = ''`），
     *   三步的目标（命令行面板 / 顶栏「更多」/ 新建角色按钮）那时不在 DOM 里 ——
     *   真机表现是聚光框 0×0、气泡退回居中。**小地图**挂在宿主上（组合根管的），
     *   所以第三步还能指到 —— 于是出现「前两步空框、第三步正常」的半吊子现象。
     *   做法：设置屏点「重看」⇒ 置位 + 发「回主屏」那条命令 ⇒ 等主屏布局回来
     *   （renderMain 走完）再真正开走三步。本屏卸载时清掉（不留悬垂的重看）。
     */
    let replayTourWhenMain = false;

    /**
     * 本屏**自有子树**（样式表 + .hud-root 根节点）—— 挂在宿主下，但**不接管宿主本身**。
     *
     * ★ @since v3.4（task_097）：本屏曾用 `host.innerHTML = ...` 重写整个宿主。
     *   组合根把**覆盖层**（小地图 / 事件轨 / toast / 聊天抽屉 / 里程碑 / 快捷键帮助）
     *   也挂在同一个宿主下 —— 宿主一旦被重写，这些覆盖层当场从 DOM 里消失且**永不重挂**：
     *   真机表现是「点一下顶栏的演示开关，小地图和事件轨就没了；之后点小地图、点事件轨条目、
     *   点『打开聊天』全部没反应」。task_097 的点击体检把这个坑逮了出来。
     *   改法：本屏只写自己的 rootEl —— 别人的节点一根手指都不碰。
     */
    const styleEl = document.createElement('style');
    styleEl.textContent = MAIN_SCREEN_STYLE;
    const rootEl = document.createElement('div');
    rootEl.className = 'hud-root';
    rootEl.setAttribute('part', 'root');
    host.append(styleEl, rootEl);

    /** 子屏宿主（settings / character）—— 与主屏布局同级，挂在宿主下（absolute 定位口径不变）。 */
    let subHostEl: HTMLElement | null = null;

    /** 卸掉子屏宿主（进主屏 / 卸载时调用）。 */
    const dropSubHost = (): void => {
      subHostEl?.remove();
      subHostEl = null;
    };

    const renderMain = (): void => {
      // 已挂的 sub-screen 必须先卸（进 main 时也要走这一步 —— 同屏重复也算 changed 边界）。
      if (unmountSubScreen) {
        unmountSubScreen();
        unmountSubScreen = null;
      }
      dropSubHost();
      if (unmountMain) {
        // 已经是 main 时仍走这里（renderMain 自身幂等）：先拆再装，节点身份会变（屏内容全换）。
        // 主屏布局是壳 + 子组件的集合，拆掉才能清干净。
        unmountMain();
        unmountMain = null;
      }
      // 声音包开关与音量（@since v3.3，task_083）：状态真源是 localStorage
      //   （hud/sound-engine.ts 每次播放现读）—— 顶栏只做读写与回显，不存第二份真相。
      const soundVolume = readSoundVolume();
      const soundVolumeLabel = volumeLabel(soundVolume);
      // 皮肤开关的显示名（@since v3.4，task_089）：像素风收进 ⋯ 菜单后，菜单项自带当前皮肤名 ——
      //   不再另挂一个 theme-tag 文本（§4 A13：状态不写第二遍）。
      const themeLabel = adapter.themeId === 'pixel' ? '像素' : '默认';
      // 顶栏主角位的一句话（@since v3.8，task_137）：初始取世界态最新快照，订阅后再刷新。
      // task_236：口径改为角色任务投影（WorldState.tasks）—— 与任务看板「进行中」列同源，
      //   不再读 missions（战场编组是另一领域，回答不了"哪条角色任务正在执行"）。
      const initialTask = currentTaskLine(adapter.latest?.tasks ?? []);
      rootEl.innerHTML = renderMainScreenLayout({
        initialTask,
        soundVolume,
        soundVolumeLabel,
        themeLabel,
        themeId: adapter.themeId,
        infoLayer: adapter.latest?.infoLayer,
        focusSearch: options.focusSearch !== undefined,
      });

      // 会话面板的元素引用（顶栏「会话面板」钮要能展开/收起它 —— 入口常驻可见）。
      let sessionPanelEl: StratSessionPanelElement | null = null;
      const controls = mountMainScreenControls({
        adapter,
        host,
        rootEl,
        gateway: options.gateway,
        worldSync: options.worldSync ?? null,
        cameraView: options.cameraView ?? null,
        onCreateCharacter: options.onCreateCharacter,
        projectDrawer: options.projectDrawer ?? null,
        focusSearch: options.focusSearch,
        onSessionsClick: () => sessionPanelEl?.toggleCollapsed(),
        onSettingsClick: () => adapter.dispatch({ type: 'ui.navigate', screen: 'settings' }),
      });

      const panelMounts = mountMainScreenPanels(adapter, rootEl, {
        taskBoard: options.taskBoard,
        teamWizard: options.teamWizard,
        needsYou: options.needsYou,
        taskStats: options.taskStats,
        pipelines: options.pipelines,
        sessionHistory: options.sessionHistory,
        replayController: options.replay?.controller ?? null,
        gateway: options.gateway,
        copilot: options.copilot ?? null,
      });
      sessionPanelEl = panelMounts.sessionPanelEl;

      // 宿主动作登记（@since v3.9，task_150）：⌘K 面板的两条本屏私有能力。
      //   · 日志抽屉 → 抽屉的公开方法（折叠中才展开 —— 命令说的是「打开」）；
      //   · 态势屏   → 展开右栏区块并滚到它（默认收起后，只 scroll 会打开一个不可见目标）。
      // why 演示模式不登记日志抽屉：演示时它压根没挂 —— 没挂的动作就是死按钮（灰态 + 原因）。
      const unregisterAppActions: Array<() => void> = [];
      if (panelMounts.drawerEl) {
        const drawerEl = panelMounts.drawerEl;
        unregisterAppActions.push(registerAppAction('toggle-log-drawer', () => {
          if (drawerEl.collapsed) drawerEl.toggleCollapsed();
        }));
      }
      if (controls.statusHost) {
        unregisterAppActions.push(registerAppAction('focus-status-screen', () => {
          controls.openStatus();
        }));
      }

      // 演示模式开关 → 主屏布局重渲（工程件显隐 + 顶栏标签同步）。
      // why 重渲而不是局部改：工程件可能出现在任何面板里，重渲一次最不容易漏。
      unsubscribeDemo?.();
      unsubscribeDemo = demoMode.subscribe(() => renderMain());

      // 皮肤变化 → ⋯ 菜单项改名 / aria-pressed（@since v3.6，task_115）。
      // why 订阅而不是各入口自己改：皮肤可能从设置页 / 底栏命令 / 本菜单三处任一处切，
      //   菜单项只有一个真相来源（主题控制器）。
      unsubscribeTheme?.();
      unsubscribeTheme = adapter.subscribeTheme(() => controls.syncTheme());

      controls.subscribeState();

      // 工程件过滤（骨架机制）：标了 data-engineering 的节点在演示模式下隐藏。
      // 各面板后续只需给自己的工程件标这个属性即可接入（无需改本屏）。
      // 作用域是 rootEl（**本屏自有子树**）—— 不扫宿主：宿主里还有组合根挂的覆盖层，
      //   那些节点不归本屏管（宿主归属铁律，task_097）。
      demoMode.filterEngineering(rootEl);

      // 主屏布局内所有挂载闭包打包到一个闭包里：renderScreen 拆主屏布局时一次性释放。
      unmountMain = () => {
        controls.unmount();
        // 宿主动作注销（@since v3.9，task_150）：动作表是全局单例 —— 本屏拆了就该注销，
        //   否则 ⌘K 面板会列出「点了没反应」的动作（那正是死按钮的定义）。
        unregisterAppActions.forEach((dispose) => { dispose(); });
        unregisterAppActions.length = 0;
        unsubscribeDemo?.();
        unsubscribeDemo = null;
        unsubscribeTheme?.();
        unsubscribeTheme = null;
        panelMounts.unmount();
        // 这里不置空 rootEl —— renderMain 自身会立刻重写（rootEl 是本屏自有的那块）。
      };

      // 「重看轻引导」的消费点（@since task_212_02 R3）：主屏布局与各挂载都回来了 ——
      //   三步的目标此刻都在 DOM 里 → 这时候开走才是真的「圈得到」。
      //   先清标志再回调（回调里可能再次触发本屏渲染 —— 不能重入）。
      if (replayTourWhenMain) {
        replayTourWhenMain = false;
        options.onReplayOnboardingTour?.();
      }
    };

    const renderSettings = (): void => {
      if (unmountMain) {
        unmountMain();
        unmountMain = null;
      }
      // 只清**本屏自有**的主屏布局 —— 宿主里组合根挂的覆盖层（小地图 / 事件轨 / toast…）一根都不碰。
      rootEl.innerHTML = '';
      dropSubHost();
      const subHost = document.createElement('div');
      subHost.className = 'hud-sub-screen';
      host.appendChild(subHost);
      subHostEl = subHost;
      // 全屏弹窗壳（@since v3.5，task_099）：遮罩 + 居中面板；ESC 与点遮罩都收口到
      //   「回主屏」这一条命令（双关闭途径必齐 —— 方案 §二 R4）。
      const shell = mountModalShell(
        {
          id: 'settings',
          onClose: () => adapter.dispatch({ type: 'ui.navigate', screen: 'main' }),
          occlusion: options.occlusion ?? null,
        },
        subHost
      );
      // settings-screen 自带 topbar + 返回按钮 → ui.navigate(main)。
      const unmountSettings = mountSettingsScreen(adapter, shell.panel, {
        customAgents: options.customAgents ?? null,
        // 遮挡控制器（@since v3.6，task_116）：设置页的危险区确认框复用 task_112 的
        //   全屏弹窗模式（遮罩 + 居中面板 + ESC/点遮罩双关闭），需登记进遮挡栈 ——
        //   否则 ESC 会把设置页一起关掉（栈顶即当前模态）。
        occlusion: options.occlusion ?? null,
        // 重看轻引导（@since task_212_02 R3）：不再是「原样透传、点了就开」——
        //   设置屏开着时主屏布局已被拆掉，三步目标不在 DOM 里（聚光框 0×0）。
        //   改为「先回主屏」：置标志 + 发**同一条**「回主屏」命令（与返回/ESC/点遮罩一致），
        //   等主屏布局回来后由 renderMain 消费标志、再真正开走三步。
        //   回调缺席 ⇒ 传 undefined —— 设置屏那一行照旧是禁用态（不造死按钮）。
        onReplayOnboardingTour: options.onReplayOnboardingTour
          ? (): void => {
            replayTourWhenMain = true;
            adapter.dispatch({ type: 'ui.navigate', screen: 'main' });
          }
          : undefined,
      });
      unmountSubScreen = () => {
        unmountSettings();
        shell.unmount();
      };
      currentScreen = 'settings';
    };

    const renderCharacter = (): void => {
      if (unmountMain) {
        unmountMain();
        unmountMain = null;
      }
      rootEl.innerHTML = '';
      dropSubHost();
      const subHost = document.createElement('div');
      subHost.className = 'hud-sub-screen';
      host.appendChild(subHost);
      subHostEl = subHost;
      // 同设置屏：全屏弹窗壳（遮罩 + 面板 + ESC/遮罩双关闭，task_099）。
      const shell = mountModalShell(
        {
          id: 'character',
          onClose: () => adapter.dispatch({ type: 'ui.navigate', screen: 'main' }),
          occlusion: options.occlusion ?? null,
        },
        subHost
      );
      // character-screen 自带 topbar + 返回按钮 → ui.navigate(main) 或 ui.navigate(chat) 打开聊天抽屉。
      // @since v3.20（task_041）：形象编辑面板的预览端口随屏位注入（没给 = 面板降级，屏照常可用）。
      const unmountCharacter = mountCharacterScreen(adapter, shell.panel, {
        appearance: options.appearance,
        growth: options.growth,
        // 能力清单端口（@since task_217_03_02）：与 appearance / growth 同款注入 —— 没给 = 能力区降级。
        agentManifests: options.agentManifests,
      });
      unmountSubScreen = () => {
        unmountCharacter();
        shell.unmount();
      };
      currentScreen = 'character';
    };

    const renderScreen = (state: WorldState | null): void => {
      const next = resolveCurrentScreen(state);
      if (next === currentScreen && (next === 'main' ? unmountMain !== null : unmountSubScreen !== null)) {
        // 同屏重复广播，跳过重渲；perf：屏位无变更不刷 DOM。
        return;
      }
      currentScreen = next;
      if (next === 'main') renderMain();
      else if (next === 'settings') renderSettings();
      else renderCharacter();
    };

    // 初次渲染：若 adapter 已挂载（dev 入口顺序），用其最新快照；否则按 main 兜底显示。
    renderScreen(adapter.latest);
    // 之后跟着 core 广播的 currentScreen 走：每次 main / settings / character 切换都重渲对应屏。
    unsubscribeState = adapter.subscribe((state) => renderScreen(state));

    return () => {
      unsubscribeState?.();
      unsubscribeState = null;
      unmountMain?.();
      unmountMain = null;
      unmountSubScreen?.();
      unmountSubScreen = null;
      // 标志随本屏一起清掉：屏没了就没有「回头开引导」这回事（不留悬垂的重看）。
      replayTourWhenMain = false;
      dropSubHost();
      // ★ 只卸本屏自己的两个节点 —— **不清 host.innerHTML**：
      //   宿主里还有组合根挂的覆盖层（小地图 / 事件轨 / toast / 聊天抽屉 / 快捷键帮助），
      //   一刀切会把它们连同本屏一起抹掉（task_097 逮到的真机缺陷的另一半）。
      rootEl.remove();
      styleEl.remove();
    };
  };

  return {
    mount: renderTo,
    get currentThemeId() { return adapter.themeId; },
  };
}
