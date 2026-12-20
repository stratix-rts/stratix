/**
 * 主屏顶栏与右栏入口的事件桥接、皮肤/声音回显及 WorldState 订阅。
 *
 * 模块不拥有屏位路由，也不直接挂面板；所有业务命令仍只经注入的 adapter。
 */
import type { CameraViewMode, WorldState } from '../../core/types';
import type { HudBusAdapter } from '../bridge/bus-adapter';
import type { GatewayLinkPort } from '../bridge/gateway-link-port';
// 网关横幅的标签名（@since task_237 R2）—— 只用来**量**它占的那条带（不碰它的 DOM）。
import { GATEWAY_BANNER_TAG } from '../components/gateway-banner/gateway-banner';
// 演示态登记处（@since task_1797429806506_3）：把真实 WorldState 快照登记给演示面板，
//   演示面板据此挑「真实终态任务」与「演示队伍」（hud 内不许 import app ⇒ 走登记处）。
import { registerDemoStateSource } from '../components/demo-mode/demo-registry';
import {
  mountRtsFocusSearch,
  type RtsFocusSearchProject,
  type RtsFocusSearchTarget,
} from '../components/rts-focus-search/rts-focus-search';
// 抽屉宿主的元素 id（§3.2 的 aria-controls 指向它）—— 唯一定义处在 panels/project-drawer.ts。
import { PROJECT_DRAWER_ELEMENT_ID } from '../panels/project-drawer';
import {
  readSoundEnabled,
  readSoundVolume,
  subscribeSoundChanges,
  writeSoundEnabled,
  writeSoundVolume,
} from '../sound-engine';
import { demoMode } from '../theme/demo-mode';

import { GATEWAY_BANNER_HEIGHT_FALLBACK_PX } from './main-screen-style';
import {
  cameraViewAnnouncement,
  currentTaskLine,
  nextVolumePreset,
  returnAtlasCopy,
  volumeLabel,
  worldSyncStatusText,
  type CameraViewEvent,
  type CameraViewPort,
  type ProjectDrawerTogglePort,
  type WorldSyncStatus,
  type WorldSyncStatusPort,
} from './main-screen-view';

export interface MainScreenFocusSearchOptions {
  readonly projectOverview: (state: WorldState) => readonly RtsFocusSearchProject[];
  readonly onNavigate: (target: RtsFocusSearchTarget) => void | Promise<void>;
  readonly onCancelNavigate?: () => void;
}

export interface MainScreenControlsOptions {
  readonly adapter: HudBusAdapter;
  readonly host: HTMLElement;
  readonly rootEl: HTMLElement;
  readonly gateway?: GatewayLinkPort | null;
  /**
   * world-sync 视图存活性端口（@since task_237）—— 状态条的真相源。
   * 缺省 = 本地直连模式（没有 world-sync 连接）⇒ 状态条不出现。
   */
  readonly worldSync?: WorldSyncStatusPort | null;
  /**
   * 相机视图态端口（@since task_224 / S2b）—— 顶栏品牌位双态与读屏播报的真相源。
   * 缺省 / null = 没有端口 ⇒ 一切与现状一致（战场态文案，点击只派 camera.overview）。
   */
  readonly cameraView?: CameraViewPort | null;
  readonly onCreateCharacter?: (() => void) | null;
  /** 项目抽屉开关端口（@since task_226 / S6-2a）：顶栏「项目」按钮点击 ⇒ onToggle；抽屉开合 ⇒ aria-expanded。缺省 = 不派。 */
  readonly projectDrawer?: ProjectDrawerTogglePort | null;
  readonly focusSearch?: MainScreenFocusSearchOptions;
  readonly onSessionsClick: () => void;
  readonly onSettingsClick: () => void;
}

export interface MainScreenControlsHandle {
  readonly statusHost: HTMLElement | null;
  readonly syncTheme: () => void;
  readonly openStatus: () => void;
  readonly subscribeState: () => void;
  readonly unmount: () => void;
}

/**
 * 顶中带让位决策（纯函数；@since task_237 R2 —— 单独导出便于回归测试）。
 *
 * @param gatewayUp 网关横幅是否亮出（降级 / 离线 ⇒ 亮出；在线 ⇒ 横幅整条收起）。
 * @param measuredHeightPx 横幅实测高（px；0 = 量不到 —— 横幅不在场或还没排版）。
 * @returns world-sync 状态条要让出多少（横幅实高；横幅不在 = 0）。
 *
 * why 实测优先、保底兜底：横幅是**别的组件**（#hud-side 里的 strat-gateway-banner），
 *   它的实高只有它自己知道 —— 实测最准；万一量不到（元素不在场 / 还没排版），
 *   用 token 口径的保底值顶上。两条路都不会让状态条回到横幅的坐标上。
 */
export function reservedBannerHeightPx(gatewayUp: boolean, measuredHeightPx: number): number {
  if (!gatewayUp) return 0;
  return measuredHeightPx > 0 ? measuredHeightPx : GATEWAY_BANNER_HEIGHT_FALLBACK_PX;
}

/** 绑定一次主屏布局的控件；布局重建时由调用方统一 unmount。 */
export function mountMainScreenControls(options: MainScreenControlsOptions): MainScreenControlsHandle {
  const { adapter, host, rootEl } = options;
  let unsubscribeState: (() => void) | null = null;
  // 演示态的真实状态源（@since task_1797429806506_3）：顶栏控件是 HUD 手里唯一拿着
  //   core 状态适配器的地方 ⇒ 演示面板的候选任务 / 演示队伍从这里取真相。
  //   「进入项目实例」是观众导航（演示态允许，theme/demo-readonly.ts 的白名单口径）。
  const unregisterDemoState = registerDemoStateSource({
    getState: () => adapter.latest,
    subscribe: (handler) => adapter.subscribe(handler),
    enterInstance: (instanceId) => { adapter.dispatch({ type: 'project.enter', instanceId }); },
  });
      // 计数元素缓存一次：core 每次状态变更都全量广播，逐帧 querySelector 是纯浪费。
      // task_223 / S8a：胶囊只留「会话」+ 通知徽标 —— 单位 / 任务计数撤出顶栏（owner 2026-12-07 拍板，
      //   改在 RTS 画布的项目标记与单位徽标上看）。units / missions 仍在广播里，只是不再往顶栏写。
      const linkCounter = rootEl.querySelector('[data-role="link-count"]');
      const noticeBadge = rootEl.querySelector<HTMLElement>('[data-role="notice-badge"]');
      // 顶栏主角位：当前任务一句话（@since v3.8，task_137）—— 文本 + title 双写，
      // 省略号截断后仍可悬停读到完整标题（截断规则的一半是"被截掉的内容还在"）。
      const taskTitle = rootEl.querySelector<HTMLElement>('[data-role="current-task-title"]');

      // 态势总览默认收起，只留一个小入口。面板保持挂载，展开/收起不重建订阅与计时器。
      const statusHost = rootEl.querySelector<HTMLElement>('[data-role="status-screen"]');
      const statusToggle = rootEl.querySelector<HTMLElement>('[data-role="status-toggle"]');
      const statusBadge = rootEl.querySelector<HTMLElement>('[data-role="status-badge"]');
      let statusOpen = false;
      let statusAlert = false;
      let statusAutoOpened = false;
      const syncStatusEntry = (): void => {
        if (statusHost) statusHost.hidden = !statusOpen;
        statusToggle?.setAttribute('aria-expanded', statusOpen ? 'true' : 'false');
        statusToggle?.setAttribute('aria-label', statusOpen ? '收起态势总览' : '展开态势总览');
        statusToggle?.setAttribute('variant', statusAlert ? 'danger' : statusOpen ? 'primary' : 'default');
        const title = statusAlert
          ? '服务连接异常 · 查看系统状态'
          : statusOpen ? '收起态势总览' : '展开态势总览';
        statusToggle?.setAttribute('title', title);
      };
      const setStatusOpen = (open: boolean): void => {
        statusOpen = open;
        syncStatusEntry();
      };
      syncStatusEntry();

      /**
       * world-sync 状态条（@since task_237）——「还没收到第一份快照 / 断线重连中 / service 不可用」
       * 三种情况**必须可见**：客户端此前把「没收到真相」显示成「战场是空的」（假空世界），
       * 用户完全看不出画布是坏的 —— 事故现场正是「刷新后画布空、角色没、小地图空」却毫无提示。
       *
       * why 只在非 live 态出现：可信时状态条是噪音（真相已经在画布上）；
       *   真实空世界（收到空快照）由既有的战场空态层承担 —— 那是正常空态，不是故障。
       *
       * 顺序要点（@since task_237 R2）：状态条**先于**下面的网关订阅建好 ——
       *   网关端口在注册时立刻推一次当前态，那一刻状态条已存在，才好把「横幅带让位」写到它身上。
       */
      const worldSyncStrip = document.createElement('div');
      worldSyncStrip.className = 'hud-worldsync-strip';
      worldSyncStrip.setAttribute('data-role', 'worldsync-strip');
      worldSyncStrip.setAttribute('role', 'status');
      worldSyncStrip.hidden = true;
      const worldSyncLabel = document.createElement('span');
      worldSyncLabel.className = 'hud-worldsync-label';
      const worldSyncDetail = document.createElement('span');
      worldSyncDetail.className = 'hud-worldsync-detail';
      worldSyncStrip.append(worldSyncLabel, worldSyncDetail);
      /**
       * 挂载位（@since task_237 R4）：**顶栏正下方**，不是 .hud-root 的末尾。
       *
       * why 挪位置（R3 被父会话真看图打回的事实）：R2 把状态条挂在 .hud-root 末尾，
       *   而窄屏（≤700px）时顶栏 / 状态条都退成文档流里的块 —— 挂在末尾 ⇒ 它排在
       *   整条流的最下面（底栏之后），640px 窄屏首屏只剩网关横幅，状态条**被排到可视区之外**
       *   （DOM 上 hidden=false，但用户看不见 —— 异常提示等于没有）。
       *   挂到顶栏后面 ⇒ 窄屏时它在**真实流的顶部**（首屏可见）。
       *
       * why 桌面版面不变：桌面（>700px）状态条是**绝对定位**（顶位由 --hud-banner-h 让位决定），
       *   DOM 顺序不参与定位 ⇒ 顶位、横向居中、让位量都与 R2 一致（R4 回归里钉住这一点）。
       *
       * why 不怕后挂的左/右栏盖住它：状态条提到 banner 档（与网关横幅同档），
       *   而左/右栏是 panel 档 ⇒ 状态条恒在上（详见 main-screen-style 的层位注释）。
       */
      const topbarEl = rootEl.querySelector('[data-role="topbar"]');
      if (topbarEl?.nextSibling) {
        rootEl.insertBefore(worldSyncStrip, topbarEl.nextSibling);
      } else {
        rootEl.append(worldSyncStrip);
      }

      /**
       * 顶栏「项目」按钮归位（设计规格 §1.4 / §3.2 —— @since task_1797214550031_62 项目抽屉打磨）。
       *
       * why 搬：规格 §1.4 写「顶栏**品牌位右侧**新增按钮『项目』」、§3.2 把它排在**焦点顺序第 2 位**；
       *   实现（task_226 / S6-2a）把它放进了**右端动作区**（与「+ 角色」「⋯」同簇）⇒
       *   触发点在屏幕最右、抽屉开在最左，桌面相距约 1136px（真机实测，见 reports/ui-ab/2026-12-14/
       *   task-226-polish/capture/a/facts-a.json 的 toggleGapPx）——两者之间没有指向关系
       *   （强模型看图 [可选] 3）。
       *
       * 做法：**装配期换位** —— 把品牌位的下一个兄弟换成「项目」按钮。
       * why 不是「搬节点」而是「换一个」：HUD 的按钮是自定义元素 `<strat-button>`，
       *   它的 connectedCallback 每次都会 `attachShadow`（不幂等）⇒ 同一个元素再连一次 DOM
       *   （搬节点 = 先断后连）会抛「Shadow root cannot be created on a host which already hosts
       *   a shadow tree」⇒ 页面当场炸。克隆一个新元素（属性逐字带过去）再把旧的移除，
       *   新元素首次连接 ⇒ attachShadow 正常。
       * why 不改布局模板（main-screen-layout.ts）：本单的写范围不含那个文件；
       *   归位逻辑与「按钮点了做什么」住在同一处（都在 controls 这一层），不散到两处。
       * why DOM 顺序 = 焦点顺序：读屏与 Tab 走同一份顺序，改完顺序表（TOPBAR_ITEM_ROLES，
       *   在 main-screen.ts）也跟着改，单测按位清点才对得上。
       */
      const brandEl = rootEl.querySelector<HTMLElement>('[data-topbar-item="brand"]');
      const projectToggleEl = rootEl.querySelector<HTMLElement>('[data-role="project-drawer-toggle"]');
      if (brandEl && projectToggleEl && brandEl.nextElementSibling !== projectToggleEl) {
        // cloneNode 不带 shadow root（自定义元素会自己重建），属性逐字复制。
        const moved = projectToggleEl.cloneNode(true) as HTMLElement;
        brandEl.after(moved);
        projectToggleEl.remove();
      }
      /**
       * §3.2：项目按钮的可访问名除 aria-expanded 外还该带 aria-controls（指向它控制的浮层）。
       * why 这里补：按钮是布局模板生成的静态壳，而它控制的抽屉由组合根挂载（id 的唯一定义处
       *   在 panels/project-drawer.ts）⇒ 归位与 aria-controls 一起在本屏收口。
       */
      rootEl.querySelector('[data-role="project-drawer-toggle"]')
        ?.setAttribute('aria-controls', PROJECT_DRAWER_ELEMENT_ID);
      /** 把某一态画出来（live ⇒ 收起状态条）。 */
      const syncWorldSyncStrip = (status: WorldSyncStatus): void => {
        const text = worldSyncStatusText(status);
        worldSyncLabel.textContent = text.label;
        worldSyncDetail.textContent = text.detail;
        worldSyncStrip.hidden = status === 'live';
        worldSyncStrip.setAttribute('data-status', status);
        // 截断策略：标题与说明都是单行 ellipsis ⇒ 完整文本由 title 兜底（悬停可读）。
        worldSyncStrip.title = `${text.label} · ${text.detail}`;
      };
      const unsubscribeWorldSync = options.worldSync
        ? options.worldSync.subscribe((status) => syncWorldSyncStrip(status))
        : null;

      /**
       * 顶中两条提示的组合态（@since task_237 R2）—— **让位**，不是再写死一个 top 像素值。
       *
       * why 有这回事：网关横幅（挂 #hud-side）与 world-sync 状态条（挂 .hud-root）
       *   都在顶栏正下方居中 —— R1 的状态条与横幅**同位**，真机叠字：
       *   状态条穿过横幅文字与「重试」按钮（父会话同数据 A/B 复现）。
       *
       * 修法沿用模式状态条那套让位口径（--srf-mode-strip-h）：横幅亮出时，把「它占的那条带」
       *   的高度写进 .hud-root 的 --hud-banner-h，状态条按这个变量整体下移。
       *   带高取**实测**（横幅元素在 DOM 里就量它），量不到就用 token 口径的保底值 ——
       *   两条路都不会让状态条回到横幅的坐标上。
       */
      /** 量横幅实高（px）—— 量不到返回 0（横幅不在场 / 还没排版）。 */
      const measureBannerHeightPx = (): number => {
        const host = rootEl.ownerDocument?.querySelector(GATEWAY_BANNER_TAG);
        if (!host) return 0;
        const height = host.getBoundingClientRect().height;
        return Number.isFinite(height) && height > 0 ? height : 0;
      };
      /** 把让位量写进 .hud-root（状态条据此下移）+ 标出组合态（供样式与测试断言）。 */
      const syncBannerBand = (gatewayUp: boolean): void => {
        const reserved = reservedBannerHeightPx(gatewayUp, measureBannerHeightPx());
        rootEl.style.setProperty('--hud-banner-h', `${reserved}px`);
        worldSyncStrip.setAttribute('data-banner', gatewayUp ? 'on' : 'off');
      };
      syncBannerBand(false);

      // 与状态屏读同一个 gateway 端口：异常才自动展开；恢复时只收自动展开的那一份。
      // why 也在这里让位：横幅亮不亮由**同一个端口**决定（横幅与状态屏同源，task_127）——
      //   本屏据此知道横幅占没占那条带，不用去猜。
      const unsubscribeGateway = options.gateway?.subscribe((connection) => {
        statusAlert = connection !== 'online';
        statusHost?.toggleAttribute('data-connection-alert', statusAlert);
        if (statusAlert && !statusOpen) {
          statusAutoOpened = true;
          setStatusOpen(true);
        } else if (!statusAlert && statusAutoOpened) {
          statusAutoOpened = false;
          setStatusOpen(false);
        }
        // 横幅亮出（降级 / 离线）⇒ 状态条下移一条（组合态让位）。
        syncBannerBand(statusAlert);
        syncStatusEntry();
      }) ?? null;

      // 信息层级是 ⋯ 菜单里的复合组，仍只发既有 core 命令，不存第二份业务状态。
      const layerButtons = Array.from(rootEl.querySelectorAll<HTMLElement>('[data-role="layer-option"]'));
      const syncLayerControls = (layer: WorldState['infoLayer']): void => {
        const current = layer ?? 'L1';
        for (const button of layerButtons) {
          button.setAttribute('aria-pressed', button.dataset.infoLayer === current ? 'true' : 'false');
        }
      };
      syncLayerControls(adapter.latest?.infoLayer);

      // 品牌位在项目内变为「返回全局」：缩小到当前 RTS 世界全景，不退出副本。
      const returnAtlasButton = rootEl.querySelector<HTMLButtonElement>('[data-role="return-atlas"]');
      const returnAtlasLabel = rootEl.querySelector<HTMLElement>('[data-role="return-atlas-label"]');
      /**
       * 品牌位双态（@since task_224 / S2b）：文案 / aria / 点击跟着**相机视图态**走 ——
       *   战场态 ⇒「/ 返回全局」，点下去派 camera.overview（现状不变）；
       *   总览态 ⇒「/ 返回战场」，点下去派 camera.exit-overview。
       * 真相源是注入的相机视图态端口（组合根订阅 world 通道的 camera.viewmode 后喂进来 ——
       * HUD 不直接依赖 core/bus，同上面 worldSync 端口的先例）；没有端口 ⇒ 一切与现状一致。
       * disabled / 标签 hidden 仍**只**由 activeInstanceId 决定；点击只派相机命令，绝不派 project.exit。
       */
      let viewMode: CameraViewMode = 'battlefield';
      const inProject = (state: WorldState | null): boolean => state?.activeInstanceId != null;
      /** data-return-state 的口径：在项目内才如实反映视图态；没有活动副本一律 battlefield（不亮总览强调色）。 */
      const returnStateOf = (state: WorldState | null): CameraViewMode => (inProject(state) ? viewMode : 'battlefield');
      const syncReturnAtlas = (state: WorldState | null): void => {
        const active = inProject(state);
        if (returnAtlasButton) {
          returnAtlasButton.disabled = !active;
          returnAtlasButton.dataset.returnState = returnStateOf(state);
        }
        if (returnAtlasLabel) returnAtlasLabel.hidden = !active;
      };
      syncReturnAtlas(adapter.latest);
      /** 把某一视图态写到品牌位：标签文字 / 可访问名 / aria-pressed（data-return-state 由 syncReturnAtlas 对账）。 */
      const applyViewMode = (mode: CameraViewMode): void => {
        viewMode = mode;
        const copy = returnAtlasCopy(mode);
        if (returnAtlasLabel) returnAtlasLabel.textContent = ` / ${copy.label}`;
        if (returnAtlasButton) {
          returnAtlasButton.setAttribute('aria-pressed', copy.pressed);
          returnAtlasButton.title = copy.accessibleName;
          returnAtlasButton.setAttribute('aria-label', copy.accessibleName);
        }
        syncReturnAtlas(adapter.latest);
      };
      const onReturnAtlasClick = (): void => {
        if (!inProject(adapter.latest)) return;
        // 只派相机命令：两态都**不退出副本**（project.exit 不在这条路上）。
        adapter.dispatch(viewMode === 'overview' ? { type: 'camera.exit-overview' } : { type: 'camera.overview' });
      };
      returnAtlasButton?.addEventListener('click', onReturnAtlasClick);

      /**
       * 读屏播报（@since task_224 / S2b）：顶栏里视觉隐藏的 role="status" live region ——
       * 看不见画布的人靠它知道自己进了总览还是回了战场（设计稿 §3.2「总览态播报」）。
       * 端口注册时同步推来的那一次是「当前值」不是「翻转」：只对账、不播报
       * （首屏就是 battlefield ⇒ 开屏 / 布局重建都不播报）；此外**文案没变就不写**
       * （live region 重写同文 = 重复播报）。
       *
       * 播报配对（@since task_224 / S2c）：「进总览」与「回战场」成对播，各认一个前提 ——
       *   overview ⇒ 只有此刻在项目内才播（不在项目内 = 启动 / 仪式期间的自动翻转，不是从某个项目缩小出来的）；
       *   battlefield ⇒ 只有本屏向读屏用户播过「进总览」（overviewAnnounced）才播 ——
       *     没播过，「已返回」无从谈起。
       * why：世界层在启动 / 进副本仪式期间会**自动**先广播一次 overview、再一次 battlefield
       * （项目标记层初值可见、随后被取景闸门收起），不是用户做的切换。真实浏览器时间线探针
       * （ab-probe-brand-timeline.mjs）抓到的冷启动：
       *   +661ms  overview    此刻还没有活动副本（品牌位 disabled）
       *           ⇒ S2b 在这里播了「已进入全局总览，共 0 个项目，0 个活跃」
       *   +950ms  battlefield ⇒ 紧接着播了「已返回 默认沙盒 战场」
       * 读屏用户一开屏听到两句没发生的事。两次自动翻转分别被两条前提挡下：前者不在项目内；
       * 后者之前没有播过「进总览」。
       */
      const viewAnnounce = rootEl.querySelector<HTMLElement>('[data-role="view-announce"]');
      /** 本屏有没有向读屏用户播过「现在在总览」（= 「已返回 … 战场」这句是否 armed）。 */
      let overviewAnnounced = false;
      const announceView = (event: CameraViewEvent): void => {
        if (!viewAnnounce) return;
        const text = cameraViewAnnouncement(event.mode, event.facts);
        if (viewAnnounce.textContent === text) return;
        if (event.mode === 'overview') {
          // 不在项目内 ⇒ 不写、不改标志（启动 / 仪式期间的自动翻转，不是用户从某个项目缩小出来的）。
          if (!inProject(adapter.latest)) return;
          viewAnnounce.textContent = text;
          overviewAnnounced = true;
          return;
        }
        // 非 overview 一律按战场态说（与 cameraViewAnnouncement / 点击分支同口径）。
        // 没播过「进总览」⇒ 不写：这次「回战场」要么是启动 / 仪式期间的自动翻转，
        // 要么用户并没有被告知进过总览。
        if (!overviewAnnounced) return;
        viewAnnounce.textContent = text;
        overviewAnnounced = false;
      };
      let registering = true;
      const unsubscribeCameraView = options.cameraView
        ? options.cameraView.subscribe((event) => {
            const registrationPush = registering;
            applyViewMode(event.mode);
            // 注册推不播报，但要当成对账：主屏在子屏期间被拆掉重装时，重装那一刻就在总览态
            // ⇒ 之后的「返回战场」必须能播。
            if (registrationPush) overviewAnnounced = event.mode === 'overview';
            if (!registrationPush) announceView(event);
          })
        : null;
      registering = false;

      const focusSearchHost = rootEl.querySelector<HTMLElement>('[data-role="focus-search"]');
      const focusSearch = options.focusSearch && focusSearchHost
        ? mountRtsFocusSearch({
            host: focusSearchHost,
            getState: () => adapter.latest,
            subscribeState: (handler) => adapter.subscribe(handler),
            projectOverview: options.focusSearch.projectOverview,
            onNavigate: options.focusSearch.onNavigate,
            onCancelNavigate: options.focusSearch.onCancelNavigate,
          })
        : null;

      /**
       * 开关态回显（@since v3.4，task_089）：**点亮即状态** —— 顶栏不再挂 on/off 文本标签
       *   （§4 A13：那是"把开关状态用文字再写一遍"）。视觉用 variant（primary = 亮），
       *   可访问用 aria-pressed（读屏能听出"开/关"）。
       */
      const applySwitchState = (el: HTMLElement | null, on: boolean): void => {
        if (!el) return;
        el.setAttribute('variant', on ? 'primary' : 'default');
        el.setAttribute('aria-pressed', on ? 'true' : 'false');
      };

      // 导演开关（@since v3.3，task_081）：按钮读 core 广播的同一份真相
      //   （WorldState.directorEnabled）—— HUD 不自己存一份「导演开着吗」。
      const directorButton = rootEl.querySelector<HTMLElement>('[data-role="director"]');
      applySwitchState(directorButton, adapter.latest?.directorEnabled === true);

      // 演示开关（@since v3.3，task_110）：本地展示态（demo-mode 是唯一真相源）。
      const demoButton = rootEl.querySelector<HTMLElement>('[data-role="demo"]');
      applySwitchState(demoButton, demoMode.enabled);

      // 声音包开关与音量（@since v3.3，task_083）：纯本地展示态 —— 不发 HudCommand、
      //   不进总线（与演示模式同一口径：音效不进 WorldState）。真源是 localStorage，
      //   声音引擎每次播放现读 → 这里改完立即生效，不留第二份真相。
      const soundButton = rootEl.querySelector<HTMLElement>('[data-role="sound"]');
      const volumeInput = rootEl.querySelector<HTMLInputElement>('[data-role="sound-volume"]');
      const volumeValue = rootEl.querySelector<HTMLElement>('[data-role="sound-volume-value"]');
      const levelFill = rootEl.querySelector<HTMLElement>('[data-role="sound-level-fill"]');
      const soundPopover = rootEl.querySelector<HTMLElement>('[data-role="sound-popover"]');
      const volumeOpenButton = rootEl.querySelector<HTMLElement>('[data-role="sound-volume-open"]');
      /** 把当前开关 / 音量状态回显到顶栏（按钮点亮 + 滑条可用性 + 音量计 + 数值 + 标题）。 */
      const applySoundState = (): void => {
        const enabled = readSoundEnabled();
        applySwitchState(soundButton, enabled);
        // 图标随开关换形（@since v3.6，task_121）：静音 = 喇叭上打斜杠。
        //   why 要换形而不只是变亮：亮/暗在小图标上分不清"开着"还是"关了"，
        //   形状差（斜杠）才是一眼可辨的状态差。
        soundButton?.setAttribute('icon', enabled ? 'sound' : 'sound-muted');
        if (volumeInput) volumeInput.disabled = !enabled;
        const volume = readSoundVolume();
        const label = volumeLabel(volume);
        if (levelFill) levelFill.style.width = `${volume}%`;
        if (volumeValue) volumeValue.textContent = label;
        // 标题同步（@since v3.6，task_116）：音量变了，title 必须跟着变 ——
        //   否则点完还是「音量 70%」，正是死功能报告里「点了没反应」的观感来源。
        if (volumeOpenButton) {
          volumeOpenButton.title = `音量 ${label}（点击切换档位）`;
          volumeOpenButton.setAttribute('aria-label', `音量 ${label}`);
        }
        if (volumeInput) volumeInput.title = `音量 ${label}`;
      };
      applySoundState();
      // 声音偏好跨组件同步（@since v3.8，task_139）：设置页改「音效」开关 → 顶栏声音钮
      //   必须立刻跟上（图标换形 + aria-pressed 翻转）。真源仍是 localStorage ——
      //   事件只是"有人改了，重读一遍"的信号，载荷里不带状态（不带第二份真相）。
      const unsubscribeSound = subscribeSoundChanges(() => applySoundState());

      // ── 弹出层开合（@since v3.4，task_089）────────────────────────────────
      //   两个弹层：🔊 音量层（§4 A8）与 ⋯ 溢出菜单（§4 A4/A9/A10/A11/A12）。
      //   why 不用 <details>：弹层要能被「点外面关掉 / Esc 关掉」，且开合态要在 DOM 上可断言。
      const overflowMenu = rootEl.querySelector<HTMLElement>('[data-role="overflow-menu"]');
      const setPopover = (el: HTMLElement | null, open: boolean): void => {
        if (!el) return;
        el.hidden = !open;
      };
      /** 收起弹层；返回「刚才确实开着某个弹层吗」（给 ESC 的栈顶语义用）。 */
      const closePopovers = (): boolean => {
        let closed = focusSearch?.close() ?? false;
        if (overflowMenu && !overflowMenu.hidden) {
          setPopover(overflowMenu, false);
          closed = true;
        }
        if (soundPopover && !soundPopover.hidden) {
          setPopover(soundPopover, false);
          closed = true;
        }
        return closed;
      };
      // 点顶栏以外 → 弹层收起（顶栏内部的开合由顶栏自己管）。
      // why 挂 document 而不是 host：顶栏是浮层，点空白（战场画布）也得能收起它。
      const onDocumentClick = (e: Event): void => {
        const target = e.target as HTMLElement | null;
        // closest?.：target 未必是 Element（点 document 本身时就是）—— 别在这儿抛。
        if (!target?.closest?.('.hud-topbar')) closePopovers();
      };
      // Esc → 收起（键盘可达：图标开关也得能用键盘操作）。
      const onDocumentKeydown = (e: KeyboardEvent): void => {
        if (e.key !== 'Escape') return;
        // 栈顶语义（@since v3.9，task_152）：弹层开着时，这一下 ESC **归弹层** ——
        //   吃掉事件，别让下层（onboarding 聚光引导的 ESC 退场）跟着一起关。
        //   why 用 stopImmediatePropagation：同一节点（document）上的后注册监听器会被挡掉。
        if (closePopovers()) e.stopImmediatePropagation();
      };
      document.addEventListener('click', onDocumentClick);
      document.addEventListener('keydown', onDocumentKeydown);

      // 音量层的入口 = 声音件里的音量计（§4 A7：「点击旁边的音量区 = 弹出音量层」）。
      // why 顺带循环档位（@since v3.6，task_116）：原实现点了只弹层、不改音量，
      //   20×6px 的小条既看不出是音量也不知道能点 —— 现在点击 = 切到下一档
      //   （静音/30/70/100）并同步标题，同时展开滑条供细调（老行为保留）。
      const onVolumeOpenClick = (): void => {
        const next = nextVolumePreset(readSoundVolume());
        writeSoundVolume(next);
        setPopover(soundPopover, true);
        applySoundState();
      };
      volumeOpenButton?.addEventListener('click', onVolumeOpenClick);

      /**
       * 皮肤菜单项的回显（@since v3.6，task_115）：菜单项自带当前皮肤名（@since v3.4，task_089）。
       * why 从 adapter 读而不是本屏存一份：皮肤真源是主题控制器（token + localStorage 记忆）——
       *   本屏另存一份必然和「刷新后恢复的皮肤」对不上（那正是死功能报告里点不动的症状之一）。
       */
      const syncThemeButton = (): void => {
        const themeButton = rootEl.querySelector<HTMLElement>('[data-role="theme"]');
        if (!themeButton) return;
        const themeId = adapter.themeId;
        themeButton.setAttribute('label', `像素风 · ${themeId === 'pixel' ? '像素' : '默认'}`);
        themeButton.setAttribute('aria-pressed', themeId === 'pixel' ? 'true' : 'false');
      };

      const onThemeClick = (): void => {
        // 下一套皮肤 = 当前皮肤的对面（真源在 adapter，不在本屏）。
        const next = adapter.themeId === 'default' ? 'pixel' : 'default';
        adapter.dispatch({ type: 'theme.set', themeId: next });
        // 回显由皮肤订阅统一驱动（dispatch → 落 token → 订阅回调 → 菜单项改名）；
        // 这里再补一次是为了「派发即回显」，不等订阅那一拍。
        syncThemeButton();
      };
      const onDemoClick = (): void => {
        // 演示模式是纯本地展示态：不发 HudCommand、不进总线（见 demo-mode.ts 文件头）。
        // 状态变化由 demo-mode 的订阅回调统一触发重渲（工程件显隐 + 顶栏标签）。
        demoMode.toggle();
      };
      const onDirectorClick = (): void => {
        // 导演模式（@since v3.3，task_081）：HUD 只发**开关命令**，绝不直接操控 world（铁律）。
        // 当前态取自 core 广播的 WorldState.directorEnabled（core 是唯一真相）：
        //   用户开 → core 写 true → 广播 → 按钮点亮；
        //   用户在战场上手动碰了镜头 → world 发 camera.director=false → core 写回 false
        //   → 广播 → 按钮熄灭（手动优先，导演让位）。
        const enabled = adapter.latest?.directorEnabled === true;
        adapter.dispatch({ type: 'camera.director', enabled: !enabled });
      };
      const onSoundClick = (): void => {
        // 声音包总开关（@since v3.3，task_083）：直写 localStorage（引擎每次播放现读）——
        //   纯本地展示态，不发 HudCommand、不进总线。缺省开（演示模式默认有声）。
        writeSoundEnabled(!readSoundEnabled());
        applySoundState();
      };
      const onVolumeInput = (): void => {
        // 音量滑条（0-100）：即拖即写 —— 引擎下次播放现读，立即生效。
        if (!volumeInput) return;
        const value = Number.parseInt(volumeInput.value, 10);
        if (!Number.isFinite(value)) return;
        writeSoundVolume(value);
        // 音量计、数值与标题同步（@since v3.4 task_089 / v3.6 task_116）：
        //   拖条时顶栏立刻看出音量到哪了，标题也跟着变。
        applySoundState();
      };
      volumeInput?.addEventListener('input', onVolumeInput);
      const onCharacterClick = (): void => {
        adapter.dispatch({ type: 'ui.navigate', screen: 'character' });
      };
      const onChatClick = (): void => {
        // 'chat' 由 core 解释为打开聊天抽屉（见 types.ts ScreenId 注释）；不进 currentScreen。
        adapter.dispatch({ type: 'ui.navigate', screen: 'chat' });
        const state = adapter.latest;
        const selectedUnitId = state?.selection.unitIds.length === 1 ? state.selection.unitIds[0] : null;
        const characterId = state?.units.find((unit) => unit.id === selectedUnitId)?.characterId ?? undefined;
        host.dispatchEvent(new CustomEvent('stratix:chat-open', {
          bubbles: true,
          detail: { characterId },
        }));
      };

      const onStatusToggle = (): void => {
        // 用户一旦手动开合，恢复在线时就不再替他收回面板。
        statusAutoOpened = false;
        setStatusOpen(!statusOpen);
      };

      /**
       * ⋯ 溢出菜单开合（@since v3.4，task_089）：收纳 5 项低频操作
       *   （聊天 / 会话 / 角色 / 设置 / 像素风 —— §4 A4 / A9 / A10 / A11 / A12，功能零删减）。
       *   开菜单时顺手收起音量层：两个弹层不叠着（省一层视觉噪音）。
       */
      const onOverflowClick = (): void => {
        const nextOpen = overflowMenu?.hidden ?? true;
        focusSearch?.close();
        setPopover(overflowMenu, nextOpen);
        setPopover(soundPopover, false);
      };

      const onLayerOptionClick = (event: Event): void => {
        const target = event.target as HTMLElement | null;
        const layer = target?.closest<HTMLElement>('[data-role="layer-option"]')?.dataset.infoLayer;
        if (layer !== 'L1' && layer !== 'L2' && layer !== 'L3') return;
        adapter.dispatch({ type: 'hud.layer.set', layer });
        closePopovers();
      };
      overflowMenu?.addEventListener('click', onLayerOptionClick);

      /**
       * 顶栏「+ 角色」→ 建档向导（@since v3.10，task_154）。
       * why 走注入的回调而不是本屏自己开面板：向导由组合根持有（app 层的事），
       *   HUD 这一层只负责「有人点了 → 告诉宿主一声」（与 agent-panel 的端口同一口径）。
       * 缺省（没注入回调）→ 退到角色中心（既有路由）：宁可去「看角色」那页，
       *   也不留一个点了没反应的按钮（死按钮治理，task_148 同一口径）。
       */
      const onCreateCharacterClick = (): void => {
        if (options.onCreateCharacter) {
          options.onCreateCharacter();
          return;
        }
        adapter.dispatch({ type: 'ui.navigate', screen: 'character' });
      };

      const themeHandler = (e: Event): void => {        const target = e.target as HTMLElement | null;
        if (target?.closest('[data-role="overflow"]')) onOverflowClick();
        else if (target?.closest('[data-role="theme"]')) { onThemeClick(); closePopovers(); }
        else if (target?.closest('[data-role="demo"]')) onDemoClick();
        else if (target?.closest('[data-role="director"]')) onDirectorClick();
        else if (target?.closest('[data-role="sound"]')) onSoundClick();
        else if (target?.closest('[data-role="chat"]')) { onChatClick(); closePopovers(); }
        else if (target?.closest('[data-role="sessions"]')) { options.onSessionsClick(); closePopovers(); }
        else if (target?.closest('[data-role="status-toggle"]')) onStatusToggle();
        else if (target?.closest('[data-role="character"]')) { onCharacterClick(); closePopovers(); }
        else if (target?.closest('[data-role="settings"]')) { options.onSettingsClick(); closePopovers(); }
        // 顶栏「+ 角色」（@since v3.10，task_154）：**一级入口** ——
        //   用户原话「不知道如何添加 agent」：新建角色原先只藏在 ⌘K 与战场空态里。
        //   这里给它一个常驻按钮，点击直达既有建档向导（与空态 CTA / ⌘K 同一条路）。
        else if (target?.closest('[data-role="create-character"]')) onCreateCharacterClick();
        // 顶栏「项目」（@since task_226 / S6-2a）：项目抽屉的触发位 —— 主屏只转「被点了」这一件事。
        else if (target?.closest('[data-role="project-drawer-toggle"]')) options.projectDrawer?.onToggle();
      };
      host.addEventListener('strat-button-click', themeHandler);

      // 顶栏「项目」按钮的开合对账（@since task_226 / S6-2a）：抽屉开合 ⇒ aria-expanded。
      //   抽屉本体挂在 #hud-side（main-entry 组合根），主屏不认识它，只经端口对账；
      //   注册推让重建后的按钮一上来就对上当前开合态。
      const syncProjectDrawerExpanded = (open: boolean): void => {
        rootEl.querySelector('[data-role="project-drawer-toggle"]')?.setAttribute('aria-expanded', String(open));
      };
      const unsubscribeProjectDrawer = options.projectDrawer
        ? options.projectDrawer.subscribe(syncProjectDrawerExpanded)
        : null;

      const subscribeState = (): void => {
        unsubscribeState = adapter.subscribe((state) => {
        if (linkCounter) linkCounter.textContent = String(state.links.length);
        if (noticeBadge) {
          const pending = state.notices.length;
          noticeBadge.textContent = String(pending);
          noticeBadge.hidden = pending === 0;
        }
        if (statusBadge) {
          const activeMissions = state.missions.filter((mission) =>
            mission.phase !== 'done' && mission.phase !== 'cancelled').length;
          const pending = activeMissions + state.notices.length;
          statusBadge.textContent = String(pending);
          statusBadge.hidden = pending === 0;
          statusBadge.title = `活跃任务 ${activeMissions} · 未读通知 ${state.notices.length}`;
        }
        syncLayerControls(state.infoLayer);
        // 顶栏主角位刷新（@since v3.8，task_137）：当前任务一句话随世界态走。
        // task_236：与初始渲染同一口径 —— 读角色任务投影（WorldState.tasks），
        //   「进行中」= running / awaiting_approval（与任务看板「进行中」列一致）。
        if (taskTitle) {
          const line = currentTaskLine(state.tasks);
          taskTitle.textContent = line;
          taskTitle.setAttribute('title', line);
        }
        // 导演开关回显（task_081 / task_089）：点亮即状态 —— 读 core 广播的同一份真相，
        //   不再另写一份 on/off 文本。
        applySwitchState(directorButton, state.directorEnabled === true);
        syncReturnAtlas(state);
      });
      };

      const openStatus = (): void => {
        statusAutoOpened = false;
        setStatusOpen(true);
        statusHost?.scrollIntoView({ block: 'nearest' });
      };

      return {
        statusHost,
        syncTheme: syncThemeButton,
        openStatus,
        subscribeState,
        unmount: () => {
          focusSearch?.unmount();
          // 演示态登记处退订（@since task_1797429806506_3）：屏位切换时不能留着旧订阅。
          unregisterDemoState();
          unsubscribeState?.();
          unsubscribeState = null;
          unsubscribeGateway?.();
          unsubscribeWorldSync?.();
          unsubscribeCameraView?.();
          unsubscribeProjectDrawer?.();
          worldSyncStrip.remove();
          // 让位量随状态条一起撤（.hud-root 会被重写重建，别把上一轮的让位量带过去）。
          rootEl.style.removeProperty('--hud-banner-h');
          volumeInput?.removeEventListener('input', onVolumeInput);
          volumeOpenButton?.removeEventListener('click', onVolumeOpenClick);
          overflowMenu?.removeEventListener('click', onLayerOptionClick);
          document.removeEventListener('click', onDocumentClick);
          document.removeEventListener('keydown', onDocumentKeydown);
          returnAtlasButton?.removeEventListener('click', onReturnAtlasClick);
          unsubscribeSound();
          host.removeEventListener('strat-button-click', themeHandler);
        },
      };
}
