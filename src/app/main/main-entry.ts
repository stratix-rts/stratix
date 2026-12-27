/**
 * 文件职责：v3 **正式渲染入口**（Electron 主窗口默认加载页）的组合根 —— 把三段接成一个可运行应用：
 *   core runtime（命令/事件 → 状态机 → store → state 广播）+ world（Phaser BattlefieldScene 战场）
 *   + hud（main-screen 全套屏/面板）同屏装配。装配骨架参照 dev/hello-loop.html（Phase 1 联调页），
 *   差别是：去掉 dev-only 观测面板与演示种子，页面上的每个状态都来自 core 广播的真实 WorldState。
 *   方案来源：docs/REFACTOR_PLAN_V3.md §1 通信铁律 + §2「app/ 两个渲染入口（new / legacy）」+ §6 Phase 3 入口切换。
 * 输入：DOM 容器 #hud-side / #battlefield / #boot-error；core 的 store / bus / runtime；hud 与 world 的公开工厂。
 * 输出：一个跑起来的新 UI：左侧 HUD 屏，右侧战场，两侧只经 core/bus 通信。
 * 禁止事项：
 *   1. 绕过 hud / world 的公开桥接 —— 本文件是**唯一**允许同时认识两侧的组合根，
 *      但 hud ↔ world 之间依然零直接调用（组合根不豁免架构铁律）；
 *   2. 在这里写业务态 —— 选中与否一律由 core 状态机裁决，本文件只发命令、只读状态；
 *   3. 造演示数据（种子单位 / 假任务）—— 页面上的每个单位都必须来自 core 广播的 UnitView；
 *   4. 挂 dev-only 调试句柄（window.__srf*）到生产 bundle —— 需要排查时看 renderer console；
 *   5. 引入新的运行时依赖 —— 仅用已有依赖（phaser + 浏览器原生 API）；
 *   6. 在这里写首启判定 —— 判定与挂载分别住在 onboarding-trigger.ts / onboarding-host.ts，
 *      本文件只负责把两者接进总线（组合根的职责就是接线）。
 *
 * @since v3.12（task_033）存档接线：boot 改为异步 —— 先读 SQLite 快照（经 IPC 到主进程 DAO）
 *   恢复角色/单位进 store、把站位种子塞给战场，再创建 Phaser。落库由 GameSaveCoordinator
 *   订阅 core 广播完成（档案 diff 落库 + 站位防抖落库），本文件只负责接线和时序：
 *   必须先 restore 注入、再 coordinator.start()，否则注入的那批会被当成新变化回写一遍。
 *
 * @since v3.14（task_035）角色对话回路：挂上角色聊天抽屉并桥到 chat-service ——
 *   onSend / onStop / onRetry 三个回调 + 会话 id 回写 worldStore（存档协调器自动落库）；
 *   transport 经 IPC 桥在主进程跑（chat-transport-bridge），本文件只接线。
 *
 * @since v3.15（task_036）会话历史落库：chat-service 的 persistMessage 注入 IPC 落库回调
 *   （user 即时 / assistant 收束 / error），抽屉的 loadHistory 注入按角色读最近 50 条 ——
 *   打开/切角色回填历史，与重建后的新会话同一段消息流连续展示。本文件仍然只接线。
 *
 * @since v3.16（task_037）任务派发与执行：core/task（task.assign → queued 状态 + 生命周期事件）
 *   + task-service（每角色 FIFO、并发 1，经 chat IPC 通道跑 transport，相位回报 core）+
 *   任务落库（character_tasks 表，schema v4）。UI 入口（派发表单/战场表现）归 038，本任务只接线。
 *
 * @since v3.18（task_039）结果回流 + exp 事件：hud 挂 toast 宿主（右上角轻提示）；task-service
 *   的终态回调接 task-report（报告消息落 character_chat_messages + 抽屉注入 + toast）。经验事件
 *   （exp.gained）的发射与权重缺省都在服务层内部（task-service / chat-service），本文件零业务。
 *
 * @since v3.19（task_040）养成回路：core/progression 成为养成数值的单一真相源 ——
 *   ① chat-service / task-service 的 expWeight 注入件换为 progression.expWeightFor（两服务零改动，
 *     交接面在注入件）；② progression-service 订阅 exp.gained → character manager 累加落库
 *     （等级曲线结算在 core）→ 升级广播 level.up（UI 反馈归 041，本文件只接线）。
 *   character manager 在组合根显式创建，与 runtime / progression-service 共享同一实例
 *     （与 taskManager 同一模式：两处写的是同一份 WorldState）。
 *
 * @since v3.22（task_046）任务实时输出流：抽屉嵌挂的任务输出面板（characterDrawer.taskOutput）
 *   接 task-service 的新端口 onTaskChunk —— 执行期 chunk 原序转发进面板缓冲（实时 tail 视图）。
 *   本文件仍然只接线：面板的开工对账 / 截断 / 跟随全在 hud 组件内，服务只管转发。
 *
 * @since v3.24（task_048）任务成果物：onTaskSettled 终态记录先喂面板的 setTaskArtifacts
 *   （formatTaskArtifactsBlock 在 app 层算好文案再传字符串 —— hud 不 import app/），
 *   再走 039 的结果回流；📋 报告尾部的成果物块在 task-report 内部拼接。本文件仍然只接线。
 *
 * @since v3.33（task_057）小地图：mountMinimap 接进 hud-root（命令口 = adapter.dispatch）；
 *   单位 / 视口数据在本文件累积喸入（位置从恢复站位 + unit.position 事件，视口从 camera.moved
 *   + 容器尺寸换算），组件侧零订阅 —— 仍是只接线，见「小地图」接线段的注释。
 *
 * @since 2026-12-08（小地图忠实投影当前画布状态与视口）：小地图的快照**一帧一份** ——
 *   单位（与主画布同一份清单 + 同一套副本过滤口径 + 选中态 + 任务相位）、任务地块与建筑
 *   （world 对账板 MapBoard 的同一份输入）、视口（相机位姿 × 当前视口尺寸，尺寸变了按同一位姿
 *   重算）。仍然只接线：判定口径全在 core / world（相位 = taskPhaseView，布局 = MapBoard，
 *   换算 = core/camera 的逆映射），本文件只负责取数、喂快照、盯住视口尺寸变化。
 *
 * @since v3.36（task_060）音效反馈：createSfxService 接进总线（task.completed / failed /
 *   level.up / awaiting_approval / agent.offline → WebAudio 合成短音，映射表在 sfx-service）。
 *   仍然只接线：开关与音量走 localStorage（设置屏直写），服务每次播放现读。
 *
 * @since v3.3（task_080）事件跑马灯 + 里程碑大字：mountMarquee（左下最近 5 条：图标 + 短句 +
 *   相对时间，分级配色）与 mountMilestone（每 10 个完成任务一次的中央金色大字 + 一记小震）。
 *   事件源是 core 总线的 world 通道（task.queued / task.completed / task.failed）——
 *   HUD 只消费不生产；震动走 HudCommand camera.shake（core 钳制 → world 通道 → 场景相机）。
 *   演示模式强制开启（demoMode.subscribe → setForced）。
 *
 * @since v3.3（task_086）屏幕空间特效：横向扫描光带（mountScanBand）+ 报错红光晕
 *   （mountErrorGlow）—— 这两个效果**从战场可缩放层迁到 HUD 屏幕空间**（fixed 定位，
 *   镜头缩放 / 平移时不变形）。红光晕由 core 总线的 task.failed 驱动，且只在导演模式
 *   开启时呼吸 2 次（判定口径在 screen-fx-catalog）。仍然只接线：组件零总线依赖。
 *
 * @since v3.34（task_058）快捷键系统：mountShortcuts（window keydown → 命令口 / 帮助浮层）
 *   接进 hud-root。命令走 adapter.dispatch；居中要的单位坐标复用小地图的同一份位置累积表
 *   （minimapPositions）—— 位置真相在世界层，组合根是唯一能拿到它的地方，仍是只接线。
 *
 * @since v3.4（task_096）信息三层级：createInfoLayerController（hud/layers/info-layer）+
 *   mountLayerSwitch（三档演示开关）接进 #hud-side。core 广播 WorldState.infoLayer →
 *   控制器写根上的 CSS 变量 → 样式表把 L1 分区降对比 / L2 收起；开关发
 *   HudCommand `hud.layer.set` → core 写状态 → 广播回来。仍然只接线：层级语义在
 *   core/info-layer.ts，视觉呈现全在 hud 侧。
 *
 * @since v3.4（task_094）Z6 沉浸层接线：三类演出（里程碑大字 / ▶60 秒重演 / 导演取景框）
 *   在演时占用沉浸层 → core 把有效档锁成 L3 → L1 降到 18% 对比、L2 收起；演完自动恢复。
 *   里程碑组件与回放控制器各发一条 HudCommand `hud.layer.hold`（组合根只接线），
 *   导演开关那条由 core 的 setDirectorEnabled 自动同步占用（两条入口同一落点）。
 *
 * @since v3.51（task_210_06 R3）远程场景态补发：project.changed 后新场景桥晚一拍订阅，
 *   进副本的那份快照（按远程合同先于本事件到达）会被永久错过 —— 战场任务建筑间歇为 0
 *   的根因。stopSceneSwitch 的远程分支改为延迟重放（scheduleRemoteSceneStateReplay，
 *   重放前后核 activeInstanceId 防串副本）；本机同步补发行为不变；R2 的挂 window 临时
 *   调试探针按交付禁令删除。
 *
 * 加载路径：dev 走 vite dev server 的站点根 /（task_122 起入口 HTML 在站点根）；
 *   正式构建走 dist/frontend/index.html（由 vite.config.ts 的 input 产出）。
 *   本页是**唯一**入口：旧 Vue 入口链随 task_017 退役，STRATIX_LEGACY 开关已下线，
 *   回退手段为 git 历史（见 src/app/entry-paths.ts）。
 */

import Phaser from 'phaser';

import {
  CLI_CRASH_BUT_GATES_GREEN,
  missionDispositionForTaskFailure,
  missionHoldNote,
  taskFailureCode,
} from '@stratix-rts/task-engine';

import { emitCommand, emitState, emitWorldEvent, onState, onWorldEvent } from '../../core/bus';
import { createCharacterManager, CHARACTER_UNIT_ID_PREFIX } from '../../core/character';
import {
  createMissionManager,
  setMissionSettlementLedger,
  type MissionSettlementLedgerPort,
} from '../../core/mission';
import { expWeightFor } from '../../core/progression';
import {
  terminalSettlementInputs,
  wrapMissionSettlementLedgerWithLazyReseed,
} from '../../app/services/mission-settlement-ledger-reseed';
import { scopeOf } from '../../core/project/entity-scope';
import { createCoreRuntime, type UnhandledChannel } from '../../core/runtime';
import { createSessionManager } from '../../core/session';
import { worldStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import { DEFAULT_TASK_DRIVER } from '../../core/task/driver';
import { PIXEL_CONSTITUTION } from '../../core/theme/pixel-constitution';
import { TOPBAR_METRICS } from '../../core/theme/visual-spec';
import { DEFAULT_INSTANCE_ID, type Bounds, type CameraState, type CharacterAppearance, type CharacterTask, type DetectedAgent, type HudCommand, type Point, type ProjectInstanceId, type UnitView, type ViewportSize, type WorldEvent, type WorldState } from '../../core/types';
import { createHudBusAdapter } from '../../hud/bridge/bus-adapter';
// 战场空态覆盖层（@since v3.8，task_136）：0 单位时的「待部署」层（雷达 + 人话 + 两个动作）。
// 装在 hud-root（画布之上的一层）：按钮要走 HUD 侧的既有能力（向导建档 / 命令行），
// world 侧没有这条通道（world 只发 WorldEvent）—— 明确不在 world 侧做按钮。
import { mountBattlefieldEmpty } from '../../hud/components/battlefield-empty/battlefield-empty';
import { mountBattlefieldDispatchDialog } from '../../hud/components/battlefield-dispatch-dialog/battlefield-dispatch-dialog';
import { mountBattlefieldTaskDialog } from '../../hud/components/battlefield-task-dialog/battlefield-task-dialog';
import { mountCharacterChatDrawer, CHARACTER_CHAT_DRAWER_TAG, type StratCharacterChatDrawerElement } from '../../hud/components/chat-drawer/chat-drawer';
// ⌘K 命令面板（@since v3.9，task_150）：全应用键盘可达 —— 命令定义在共享注册表
//   （hud/lib/command-registry.ts），底栏 composer 与本面板共用一份事实源。
import { mountCommandPalette } from '../../hud/components/command-palette/command-palette';
// M0：真实终态任务剧本回放 + 战报卡 PNG（只读结果信封与 task_run）。
import { mountDemoPlayback } from '../../hud/components/demo-mode/demo-playback';
// 网关连通性横幅（@since v3.6，task_114）：断连时顶栏下方挂一条全局横幅（首屏第一眼可见）。
import { mountGatewayBanner } from '../../hud/components/gateway-banner/gateway-banner';
// 事件跑马灯 + 里程碑大字（@since v3.3，task_080）：左下角最近 5 条事件流 + 每 10 个完成任务
// 一次的中央金色大字（文案模板与分级配色在 marquee-catalog，纯逻辑）。
import { mountMarquee, type StratMarqueeElement } from '../../hud/components/marquee/marquee';
import {
  MARQUEE_ICONS,
  marqueeEntryForEvent,
  milestoneEntryText,
  resolveTaskTitle,
  resolveTaskTitleFull,
  resolveUnitIdForTask,
  type MarqueeEventContext,
} from '../../hud/components/marquee/marquee-catalog';
import { mountMilestone } from '../../hud/components/marquee/milestone';
// 小地图宿主（@since v3.33，task_057）：右下角战场缩略图（单位点 / 视口框 / 点击跳转）。
// 投影纯函数（@since 2026-12-08「忠实投影」）：世界状态 → 小地图快照（单位 / 建筑 / 地块 / 视口）。
import { mountMinimap } from '../../hud/components/minimap/minimap';
import {
  projectMinimapUnits,
  viewportRect,
  type MinimapTaskPhase,
} from '../../hud/components/minimap/minimap-projection';
// 模式状态条（@since v3.6，task_117）：演示模式 / 导演镜头的全局指示（开着的是什么 + 怎么关）。
import { mountModeStrip, type ModeStripDirectorPort } from '../../hud/components/mode-strip/mode-strip';
// 新建任务对话框（@since v3.6，task_112）：底栏「新建任务」的落地面板（单任务 / 流水线 / 派发 / 取消）。
// 与「打开聊天」同一装配口径 —— 命令面板发 DOM 事件，组合根开面板。
import {
  mountNewTaskDialog,
  NEW_TASK_OPEN_EVENT,
} from '../../hud/components/new-task-dialog/new-task-dialog';
// 轻引导三步（@since v3.8，task_139）：首开时指一下「从哪开始」（命令行 → 建角色 → 看态势）。
// 与首启向导分工：向导管建档流程，本组件管三句话指路（两层叠着会互相挡 —— 下面等向导走完）。
// @since task_212_02：组件增后端窄口（backend / start({ force }) / setDone）与旧 localStorage 键导出。
import {
  mountOnboardingTour,
  ONBOARDING_TOUR_DONE_KEY,
  type OnboardingTourBackend,
  type StratOnboardingTourElement,
} from '../../hud/components/onboarding-tour/onboarding-tour';
import { ONBOARDING_TOUR_STEPS } from '../../hud/components/onboarding-tour/onboarding-tour-catalog';
// 当日回放（@since v3.3，task_082）：底栏时间轴 scrubber + 左上角时间戳角标 + 战场重演。
//   数据流：读取口（app/services/day-replay.ts 读 service 的只读 REST）→ 回放控制器
//   （hud/components/replay/replay-controller.ts，编排 seek / 60 秒倍速）→
//   ① 节拍经 world 通道的 replay.beat 发回 core → 桥接层转发 → 战场重演；
//   ② 自动导演镜头由 world 侧随节拍自己跟（化身落位只有 world 知道 —— hud 反推不准）；
//   ③ 角标与跑马灯是 hud 侧直喂（组件只被驱动）。
import { replayEntryText } from '../../hud/components/replay/replay-catalog';
import { mountReplayClock } from '../../hud/components/replay/replay-clock';
import { createReplayController } from '../../hud/components/replay/replay-controller';
// 屏幕空间特效（@since v3.3，task_086）：横向扫描光带 + 报错红光晕 —— 从战场可缩放层迁到
//   HUD 屏幕空间（fixed 定位，不随镜头缩放平移变形）。组件只被驱动，事件订阅与导演模式
//   的判定都在本文件（组合根），与跑马灯同一装配口径。
import { mountErrorGlow } from '../../hud/components/screen-fx/error-glow';
import { mountScanBand } from '../../hud/components/screen-fx/scan-band';
import { errorGlowTrigger } from '../../hud/components/screen-fx/screen-fx-catalog';
// 音效服务（@since v3.36，task_060）：hud 侧服务（懒建 AudioContext + WebAudio 合成），
// 事件→key 映射在它的纯函数 —— 这里只订阅总线接线（见下方「音效反馈」段）。
import { createSfxService, sfxKeyForEvent } from '../../hud/components/sfx/sfx-service';
// 快捷键系统（@since v3.34，task_058）：window keydown → 命令 + 帮助浮层（键位表见 hud/shortcuts）。
import { mountShortcuts } from '../../hud/components/shortcuts/shortcut-manager';
import { mountToastHost } from '../../hud/components/toast/toast-host';
// 信息三层级（@since v3.4，task_096）：HUD 侧层级状态机 + 三档演示开关。
//   视觉口径与分区映射在 hud/layers/info-layer.ts；真相在 core（WorldState.infoLayer）。
import { createInfoLayerController } from '../../hud/layers/info-layer';
import { mountLayerSwitch } from '../../hud/layers/layer-switch';
// 遮挡规则（@since v3.5，task_099）：全屏弹窗 ↔ 四角常驻件的遮挡关系（模态 / 半模态 / 双关闭）。
import { createOcclusionController } from '../../hud/layers/occlusion';
// 宿主动作登记口（@since v3.9，task_150）：⌘K 面板要能叫到组合根这一层的能力
//   （建档向导 / 回放控制器 / 快捷键帮助浮层）—— 它们不落总线契约，走这张动作表登记。
import { registerAppAction } from '../../hud/lib/app-actions';
// 镜头推进事件（原 Atlas 卡片双击的那一条）：现在由项目抽屉在「进入」时发出（task_226 / S7）。
import { ATLAS_FOCUS_EVENT, type AtlasFocusDetail } from '../../hud/lib/atlas-focus-event';
import { bindAtlasAgentMoveCommands } from '../../hud/lib/atlas-move-command';
// 副驾工具栏端口契约（@since task_222）：底栏成为副驾入口；实现由本组合根用 atlasPort / gatewayLink / copilotAgents 拼。
import type { CopilotToolbarPort } from '../../hud/panels/copilot-toolbar-model';
// 项目抽屉（task_226 / S6-2b）：Atlas 页下线后添加项目 / 归档 / 待分配 Agent 的管理入口（组件在 S6-1 交付）。
import { mountProjectDrawer, PROJECT_DRAWER_OPEN_EVENT, type ProjectDrawerOpenDetail } from '../../hud/panels/project-drawer';
// 泳道编排视图（task_1797434559915_12 · docs/PRODUCT-task-cards.md §5/§7）：
// 多段编排的泳道时序图。挂 #hud-side（主屏每次重绘都重写 #hud-root），入口是任务看板头栏的『编排』按钮。
import { mountSwimlane } from '../../hud/panels/swimlane';
// 大厅面板（@since v3.3，task_188 / M1-14）：副本卡片网格 —— 大厅态的 HUD 面。
import { levelUpToastText } from '../../hud/screens/appearance-unlock-catalog';
// 轻引导的启动判定按端口类型取读口 / 写口（@since task_212_02）：端口上两个方法是**可选**的，
//   非 service 拓扑缺席 ⇒ 直接按「后端读不到」走（生产客户端必实现，见 backend-preferences-client.ts）。
import type { BackendPreferencesPort } from '../../hud/screens/backend-preferences-port';
// 角色中心的「＋ 新建角色」事件名（@since v3.3，task_226）：HUD 派事件、组合根接线（与战场空态同口径）。
import { CHARACTER_CREATE_EVENT } from '../../hud/screens/character-screen';
import { createMainScreen, type ProjectDrawerTogglePort } from '../../hud/screens/main-screen';
// world-sync 视图存活性契约（@since task_237）：契约与文案在 HUD 一处，app 只实现。
import type { WorldSyncStatus, WorldSyncStatusPort } from '../../hud/screens/main-screen-view';
// 恢复 toast 的 kind 显示名（词表单一真相源在 onboarding-catalog，与 agent-panel 同源）。
import { agentKindLabel } from '../../hud/screens/onboarding-catalog';
// 向导扫描步「重新扫描」意图事件（@since v3.3，task_227 · CC-02）。
//   HUD 派事件、组合根接线 —— HUD 不许直接摸 IPC（分层铁律），core 契约里也没有对应命令。
import { ONBOARDING_RESCAN_EVENT } from '../../hud/screens/onboarding-screen';
// 演示声音包（@since v3.3，task_083 建 / task_087 升级）：五音（选中 ack / 派活哒 / 完成 /
//   报错低鸣 / 里程碑琶音）优先回放 **public/sfx/ 下的真实音源**（Freesound CC0），
//   文件缺失 / 加载失败时回退到 WebAudio 代码合成（保证任何环境都有声）。
//   合成参数在唯一事实源 core/theme/visual-spec.ts 的 SOUND_METRICS；引擎在 hud 侧，
//   组合根只订阅总线接线（hud 组件零总线依赖 —— 与 toast-host / sfx-service 同一口径）。
//   音频根 URL 由组合根算（入口深度的事实源在 app 层：entry-paths 的 ENTRY_PATH_DEPTH）。
import { createSoundEngine, sfxBaseUrl } from '../../hud/sound-engine';
import { demoMode } from '../../hud/theme/demo-mode';
// 特效调色板的热读口（@since v3.3，task_194 / AP-04）：代码路由特效的颜色随皮肤走。
import { readFxPaletteTokens } from '../../hud/theme/fx-palette-reader';
import { installLayerTokens } from '../../hud/theme/layer-tokens';
import { installMotionTokens } from '../../hud/theme/motion-tokens';
// 像素皮肤的真像素字体（@since v3.8，task_134）：Fusion Pixel（OFL，可商用，内嵌于 assets/fonts/）。
// why @font-face 在运行时拼：像素源是**注入 document 的 <style> 文本**，字体 URL 必须按
//   文档基址算（dev http / 正式包 file:// 同一条相对规则，见 hud/theme/pixel-font.ts）。
import { pixelFontFaceCss, pixelFontUrl } from '../../hud/theme/pixel-font';
// 像素皮肤专属视觉层（@since v3.7，task_128）：字距 / 无抗锯齿 / 扫描线 / 按压位移 / 图标硬笔。
// why 拼进 pixel 源而不是单独一张表：主题控制器按 id 整张启停 —— 拼一起才能「切走像素 = 整层消失」，
// 现代皮肤因此一个像素都不会变（现代源里没有这张表）。
import pixelLayerCss from '../../hud/theme/skin-pixel-layer.css?inline';
import { createThemeController, defaultThemeStorage } from '../../hud/theme/theme-controller';
import defaultCss from '../../hud/theme/tokens-default.css?inline';
import pixelCss from '../../hud/theme/tokens-pixel.css?inline';
import { installTimeModeTokens, installVisualTokens } from '../../hud/theme/visual-tokens';
import { defineStratButton } from '../../hud/widgets/strat-button';
import { CharacterComposer } from '../../world/appearance/character-composer';
// 角色上场的长相裁决（@since v3.8，task_140）：角色没自带外观时按 agent 种类取品牌预设 / 随机合成。
import { resolveCharacterLook } from '../../world/appearance/character-look';
import { CODE_FX_SOURCES_KEY } from '../../world/appearance/code-fx-sources';
import { FX_ASSET_BASE_URL_KEY, fxBaseUrl } from '../../world/appearance/fx-asset-path';
import { FX_PALETTE_KEY } from '../../world/appearance/fx-palette';
import { PartRegistry } from '../../world/appearance/part-registry';
// 任务相位板口径（@since 2026-12-08「忠实投影」）：小地图的单位相位环要跟主画布头顶的
//   相位徽标同源 —— 判定规则只在 world 这一处，组合根注入给小地图（hud 不 import world）。
import { taskPhaseView } from '../../world/appearance/task-animation';
// 世界状态读口键（@since v3.3，task_210_06 / R8）：组合根把**唯一**的 worldStore 读口
//   交给战场（world 不 import store —— 铁律：只有组合根认识 store）。
import { projectOverviewItems, WORLD_STATE_READ_KEY } from '../../world/bridge/bus-adapter';
import { DEFAULT_WORLD_BOUNDS, type CameraPose, type Viewport } from '../../world/camera/camera-math';
import { overviewPose } from '../../world/camera/camera-nav';
// 输入焦点探针键（@since v3.3，task_217 / IX-04）：画布键盘让路的事实来源（world 零 DOM，判在 app 层）。
import { INPUT_FOCUS_KEY } from '../../world/input-focus';
// 动效降级标志（@since v3.8，task_140）：reduced-motion 时入场直接落位（world 零 DOM，判在 app 层）。
import { REDUCED_MOTION_KEY } from '../../world/motion';
// 昼夜模式键（@since mission_1796651148230_5）：缺省按系统本地时间，用户偏好可覆盖（world 零 DOM）。
// 任务对账板（@since 2026-12-08「忠实投影」）：回放投影仍使用独立状态切片；
//   小地图改读 BattlefieldScene 的共享板几何，不再创建镜像板。
import {
  sample60s as samplePoses60s,
  worldAt as worldPoseAt,
  type ManualPlacement,
} from '../../world/objects/pose-projection';
import { BUILDING_SIZE, MapBoard, type MapBuilding } from '../../world/objects/task-building';
// 时间线版本盖章（task-214 §10-2 · R3）：包/配方版本号随事件落库 —— 合并口径只有 world 这一份。
import { withTimelineVersionFields } from '../../world/objects/replay-priority';
// 站位投影（@since mission_1796651148231_9）：回放化身站哪 = 投影（手动摆位 > 设施锚点 > 基地待命位）。
//   算法只有一份（world 侧）；hud 不许 import world（LAW-1）⇒ 组合根把实现接给 hud 的回放控制器。
// 站位种子键（@since v3.3，task_185 / M1-11）：**按副本分区** —— 旧全局键只用于一次性迁移，迁完即删。
import {
  LEGACY_UNIT_POSITION_SEED_KEY,
  migrateLegacyPositionSeed,
} from '../../world/objects/unit-registry';
import { UNIT_SPRITE_SOURCE_KEY } from '../../world/objects/unit-sprite-source';
import {
  BattlefieldScene,
  MAP_BOARD_GEOMETRY_PORT_KEY,
  type MapBoardGeometry,
  type MapBoardGeometryPort,
} from '../../world/scenes/BattlefieldScene';
// 大厅场景（@since v3.3，task_186 / M1-12）：workspace 总览的世界层底景，只画背景/氛围（零业务状态）。
import { LobbyScene } from '../../world/scenes/LobbyScene';
// 特效素材加载场景（@since v3.3，task_161）：独立预载 sheet，战场 create() 不等素材（见该文件头注释）。
import { FxAssetScene } from '../../world/scenes/fx-asset-scene';
// 场景切换策略（@since v3.3，task_186 / M1-12）：大厅 ⇄ 战场互斥、FxAssetScene 常驻 —— 唯一切换入口。
import { switchToBattlefield, switchToLobby } from '../../world/scenes/scene-switch';
import { DAY_NIGHT_MODE_KEY } from '../../world/time-mode';
import { createDemoTaskPort } from '../demo/demo-task-port';
// 入口 HTML 相对站点根的目录层数（音频基址等相对 URL 的事实源，见 app/entry-paths.ts）。
import { ENTRY_PATH_DEPTH } from '../entry-paths';
// 代码路由特效源（@since v3.3，task_194 / AP-04）：pixelfx 效果 → world 契约的装配。
//   动态 import：加载失败不炸启动，只是没有代码源 ⇒ 战场静默回落 sheet 路由。
import { loadProductionCodeFxSources } from '../fx/code-fx-sources';
import { createAgentChatService, resolvePeerTurnTimeoutMs, type AgentChatService } from '../services/agent-chat-service';
// Agent 能力清单读取口（@since task_217_03_02）：读 service 的只读投影（GET /api/agents/manifests）。
import { createAgentManifestClient } from '../services/agent-manifest-client';
import { createBrowserAppearanceEnvironment } from '../services/appearance-environment';
import { createPhaserPreviewGame } from '../services/appearance-preview-game';
import { createAppearancePreviewService } from '../services/appearance-preview-service';
import { createAtlasGatewayPort } from '../services/atlas-gateway-port';
import { createBackendPreferencesClient } from '../services/backend-preferences-client';
import { createCharacterBakeService } from '../services/character-bake-service';
import {
  characterBakeIpcApi,
  createIpcCharacterBakeStore,
} from '../services/character-bake-store';
import { createChatService } from '../services/chat-service';
import { cliChatIpcApi, createIpcChatTransportFactory } from '../services/chat-transport-bridge';
// 当日回放读取口（@since v3.3，task_082）：读 service 的只读 REST（当天 task_run 事件流）。
import { createCopilotAgentClient } from '../services/copilot-agent-client';
import { createDayReplayPort } from '../services/day-replay';
// 网关连通性监测（@since v3.6，task_114）：探 /health 判定 service 生死 —— 全局断连横幅的唯一判定方。
import { createGatewayLinkMonitor } from '../services/gateway-link';
// agent 健康监测（@since v3.30，task_054）：周期探测防抖判定 + transport exit 审计的单服务。
import { createHealthMonitor } from '../services/health-monitor';
import { agentHealthApi, makeAgentHealthPersister } from '../services/persistence/agent-health-record';
// 站位种子的归属裁决（@since v3.3，task_185 / M1-11）：单位 → 所属副本（纯翻译，读档侧独有）。
import { positionSeedOwner } from '../services/persistence/character-record';
import {
  CHAT_HISTORY_LOAD_LIMIT,
  chatHistoryApi,
  chatHistoryEntryToDrawerInput,
  makeChatMessagePersister,
} from '../services/persistence/chat-history';
// 对话历史的服务侧客户端（A4 收尾 / task_158）：写进 service 的库、从同一台 service 读回。
import {
  createChatHistoryPort,
  createServiceChatClient,
} from '../services/persistence/chat-service-client';
// 经验事件审计流 + 成长看板（@since v3.36，task_061）：exp_events 表的渲染侧端口
//（persister 注入 progression-service；growth 口注入 hud 角色屏的「成长」tab）。
import {
  expEventApi,
  makeExpEventPersister,
  makeGrowthStatsPort,
} from '../services/persistence/exp-record';
// 经验事件的服务侧端口（A4 收尾 / task_158 写半边；B 轨收尾 / task_159_01 读半边）：
// 写归 service，读也归 service —— 旧 IPC 读通道只作本地直连模式的回退（铁律 7）。
import {
  createExpEventPort,
  createServiceExpClient,
} from '../services/persistence/exp-service-client';
import {
  createGameSaveCoordinator,
  gameSaveApi,
  type RestoreInjection,
} from '../services/persistence/game-save-coordinator';
// 流水线持久化注入件（@since v3.27，task_051）：pipelines 表专用面 + 站任务 pipeline_id 标记。
import {
  pipelineRecordApi,
  makePipelinePersister,
  makePipelineStampPersister,
} from '../services/persistence/pipeline-record';
// 外部会话引用端口（@since v3.3，task_200 / M2-03 N4b-1）：session_external_refs 的渲染侧适配器。
// 联合键 (external_session_id, instance_id) = design §3.4 R3 的判据（切副本后查不到 ⇒ 不能 resume）。
import {
  createSessionExternalRefPort,
  sessionExternalRefApi,
} from '../services/persistence/session-external-ref-client';
import { taskRecordApi, makeTaskRecordPersister, makeTaskStatsProvider } from '../services/persistence/task-record';
// 任务快照的服务侧端口（A4 收尾 / task_158 写半边；B 轨收尾 / task_159_01 读半边）：
// 写归 service，读也归 service —— 旧 IPC 读通道只作本地直连模式的回退（铁律 7）。
import {
  appendServiceTimeline,
  createServiceTaskClient,
  createTaskRecordPort,
} from '../services/persistence/task-service-client';
import { createPipelineService } from '../services/pipeline-service';
import { createProgressionService } from '../services/progression-service';
// 远程 store（@since v3.43，task_083，前后端分离 B3）：Electron 壳的**远程数据源** ——
//   CoreStore 的远程实现（world-sync 全量快照 → 本地整体覆盖；hud 命令 → command.forward）。
import { DEFAULT_WORLD_SYNC_URL, createRemoteStore, type RemoteStore } from '../services/remote-store';
import { resolveSessionCompressThreshold } from '../services/session-compress-config';
import { createSessionEventLog } from '../services/session-event-log';
import {
  createSessionHistoryPort,
  DEFAULT_SESSION_HISTORY_BASE_URL,
  httpBaseFromWorldSyncUrl,
} from '../services/session-history/session-history';
import { createSessionReferenceService } from '../services/session-reference';
import { createSessionTitleServiceFromEnv } from '../services/session-title';
import {
  createStratixContextProvider,
  createTopicCachePersister,
} from '../services/stratix-context';
import { formatTaskArtifactsBlock, parseTaskArtifactsJson } from '../services/task-artifacts';
import { createTaskBoardClient } from '../services/task-board-client';
import { createTaskReportHandler } from '../services/task-report';
import { runTaskRetry } from '../services/task-retry';
import { createTaskService } from '../services/task-service';
import { createTeamPlanClient } from '../services/team-plan-client';
import { createUnitSpriteSource } from '../services/unit-sprite-source';
import { createWorldFocusNavigation } from '../services/world-focus-navigation';
import { createProjectFocusMemory } from '../services/world-navigation-preferences';

// 相机视图态端口（@since task_224 / S2b）：顶栏品牌位双态与读屏播报的真相源 ——
//   契约在 HUD（CameraViewPort），实现在本层；只认 world 通道上的 camera.viewmode。
import { createCameraViewPort } from './camera-view-port';
// 昼夜模式的用户偏好（@since mission_1796651148230_5）：URL 覆盖 / localStorage 偏好。
// 自定义 agent 注册端口（@since v3.32，task_056）：向导扫描步的「+ 添加自定义 agent」表单 /
// 设置屏的注册管理经它进主进程（IPC 面 = preload 的 customAgents）。非 Electron → null，降级。
import { customAgentsIpcPort } from './custom-agents-bridge';
import { currentTimeMode, startTimeModeSync } from './day-night-preference';
import {
  isOnboardingForced,
  isRemoteModeEnabled,
  peerTurnTimeoutRaw,
  prefersReducedMotion,
  remoteWorldSyncUrl,
  sessionCompressThresholdRaw,
  titleLlmEnv,
} from './dev-flags';
// 输入焦点探针（@since v3.3，task_217 / IX-04）：DOM 侧的事实（world 零 DOM，判在 app 层）。
import { hasInputFocus } from './input-focus';
// 「需要你」收件箱读口（S3b-2，task_1796782912289_3）：主屏右栏披露条入口 + 槽位的数据源。
//   契约在 HUD（NeedsYouReadPort），实现在本层；只读 GET，与看板读同一台 service。
import { createNeedsYouPort } from './needs-you-port';
import { createOnboardingHost } from './onboarding-host';
// 轻引导启动判定与编排（@since task_212_02）：后端说没说到 / 老用户 / 旧标记迁移 → start 还是 setDone。
import { launchOnboardingTour, type TourLaunchOutcome } from './onboarding-tour-launch';
// G4 三入口收敛（task_1797523673479_7）：首启/建档向导的建队链套一层**事实源对齐** ——
//   队形角色位词表与护栏数值取共用事实源（team-preview-service 导出的
//   TEAM_ROLE_FACTS / TEAM_GUARDRAIL_FACTS），计划回来对不上就当场拒（护栏不上线）。
//   why 在接线层做：名册内执行链的生成器（app/services/team-plan.ts）是写域外的文件，
//   本单改不了；但「(c) 与 (a)(b) 共用一份口径」这件事可以在接线层钉住。
//   自循环照旧：execute 面原样透传，不动评估-优化自循环的触发。
import { createAlignedTeamPlanPort } from './team-formation-alignment';

function must<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`main-entry: #${id} not found`);
  return el as T;
}

export function projectEnterCommandForWorldEvent(
  event: WorldEvent,
): Extract<HudCommand, { type: 'project.enter' }> | null {
  return event.type === 'project.click'
    ? { type: 'project.enter', instanceId: event.instanceId }
    : null;
}

export const RTS_OVERVIEW_ATTRIBUTE = 'data-rts-overview';
const RTS_OVERVIEW_EPSILON = 1e-6;

/** 与场景回全景共用 overviewPose；浮点尾差不视为离开全景。 */
export function isRtsOverviewPose(
  pose: CameraPose,
  viewport: Viewport,
  bounds = DEFAULT_WORLD_BOUNDS,
): boolean {
  if (!(viewport.width > 0) || !(viewport.height > 0)) return false;
  if (!Number.isFinite(viewport.width) || !Number.isFinite(viewport.height)) return false;
  const expected = overviewPose(viewport, bounds);
  return Math.abs(pose.center.x - expected.center.x) <= RTS_OVERVIEW_EPSILON
    && Math.abs(pose.center.y - expected.center.y) <= RTS_OVERVIEW_EPSILON
    && Math.abs(pose.zoom - expected.zoom) <= RTS_OVERVIEW_EPSILON;
}

export interface RtsOverviewChromePorts {
  readonly root: HTMLElement;
  readonly viewport: () => Viewport;
  readonly onWorldEvent: (handler: (event: WorldEvent) => void) => () => void;
}

/** 只把真实相机全景映射成展示属性；返回闭包同时退订并清理属性。 */
export function mountRtsOverviewChrome(ports: RtsOverviewChromePorts): () => void {
  let current: boolean | null = null;
  const write = (next: boolean): void => {
    if (current === next) return;
    current = next;
    ports.root.setAttribute(RTS_OVERVIEW_ATTRIBUTE, String(next));
  };
  write(false);
  const unsubscribe = ports.onWorldEvent((event) => {
    if (event.type !== 'camera.moved') return;
    write(isRtsOverviewPose(event, ports.viewport()));
  });
  return () => {
    unsubscribe();
    ports.root.removeAttribute(RTS_OVERVIEW_ATTRIBUTE);
  };
}

/**
 * preload 暴露的检测接口（形状取自 src/electron/preload.ts 的 agentDetection）。
 * why 这里自己声明一份而不是 import preload 的类型：preload 依赖 electron 模块，
 * 渲染层 bundle 里不能有它（import type 虽会被擦除，但形状重复一份反而更清楚 —— 两边本就该解耦）。
 */
interface AgentDetectionApi {
  readonly snapshot?: () => Promise<DetectedAgent[]>;
  readonly onUpdate?: (callback: (agents: DetectedAgent[]) => void) => () => void;
  /** 按需跑一轮 T1 健康探测（@since v3.30，task_054；无 Electron 时没有，监测退化为无周期探测）。 */
  readonly probe?: () => Promise<DetectedAgent[]>;
}

/** 取 preload 上的检测接口；非 Electron 环境（纯 vite dev）没有它，返回 null。 */
function agentDetectionApi(): AgentDetectionApi | null {
  const api = (window as unknown as { electronAPI?: { agentDetection?: AgentDetectionApi } }).electronAPI;
  return api?.agentDetection ?? null;
}

/**
 * 订阅本地 CLI agent 检测结果并入 core 状态（@since v3.8，task_022）。
 *
 * 数据流：Electron 主进程探测（Node 侧才有 child_process）→ IPC 推送 → 这里写 store
 *   → core/runtime.ts 的 store 订阅广播 WorldState.detectedAgents → hud 读取。
 * 本文件只做「搬运 + 落库」，不碰探测逻辑（那是 app/services/agent-detector 的职责）。
 *
 * why **先订阅、后拉快照**：反过来（先拉后订阅）的话，"拉快照那一刻到订阅生效那一刻"之间
 *   到达的推送会永久丢失 —— 那一项就再也不会出现在状态里。
 * 返回退订函数（资源必须可清理）：页面卸载时调用。
 */
function subscribeDetectedAgents(): () => void {
  const api = agentDetectionApi();
  if (!api) return () => {};

  const unsubscribe = api.onUpdate?.((agents) => {
    worldStore.setDetectedAgents(agents);
  });

  // 快照是补充，不是替代：订阅已经覆盖后续推送，快照只补上"订阅之前就检测完"的那部分。
  void api
    .snapshot?.()
    .then((agents) => {
      worldStore.setDetectedAgents(agents);
    })
    .catch((error) => {
      // 拉不到快照不是故障：订阅还在，等下一次推送即可（不打断启动）。
      console.warn('[Stratix] 检测快照拉取失败，等待后续推送', error);
    });

  return () => unsubscribe?.();
}

/** 装配失败时的兜底提示（空白页无法诊断）。正式入口没有 dev 观测面板，只能就地报错。 */
function reportBootFailure(error: unknown): void {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  console.error('[Stratix] 装配失败', error);
  const host = document.getElementById('boot-error');
  if (host) {
    host.hidden = false;
    host.textContent = `Stratix 启动失败\n${message}`;
  }
}

/** Electron 才提供本机目录选择器；纯浏览器返回 undefined，Atlas 会禁用添加入口。 */
function atlasDirectoryPicker(): (() => Promise<string | null>) | undefined {
  const dialog = (window as unknown as {
    electronAPI?: { dialog?: { openDirectory?: () => Promise<{ success: boolean; canceled?: boolean; path?: string }> } };
  }).electronAPI?.dialog;
  if (!dialog?.openDirectory) return undefined;
  return async () => {
    const result = await dialog.openDirectory!();
    if (result.canceled) return null;
    if (!result.success || !result.path) throw new Error('目录选择未完成');
    return result.path;
  };
}

// ============================================================================
// 远程模式的场景态补发（@since v3.51，task_210_06 R3）
// ============================================================================
// 根因（R2 真机探针的裁决）：远程合同的时序是「state 快照先于 world project.changed」
//   （core/types.ts 的 project.changed 注释 + world/bridge/bus-adapter.ts 的 currentScope 注释）。
//   进副本的那份快照到达时，旧场景的桥还没退订（或场景已 shutdown 无人接收）；
//   project.changed 才触发 scene.start —— init() 清空 mapBuildings、create() 里新桥
//   只订阅**未来**的 onState ⇒ 那份快照对战场永远缺席，建筑出不出来取决于之后
//   是否恰好还有别的快照（真机上 mapBuildings 间歇 7 / 0 的现象）。
// 本机模式的场景切换同步补发（stopSceneSwitch 的 `if (!remote)` 那行）不动；
//   远程模式此前「完全不回发」（担心快照未到时把空世界说成现状）—— 但这个担心
//   现在可以精确回答：worldStore.activeInstanceId 已等于事件的 instanceId 才补发。
// 重放不新建数据、不等新任务事件：唯一内容 = 触发那一刻 worldStore 里的当前快照
//   （唯一投影缓存，读的是既有状态）。

/** 远程场景态补发的延迟（ms）：scene.start 后新桥晚一拍订阅 —— 与统一焦点协调器的 50ms 场景等待一致。 */
const REMOTE_SCENE_STATE_REPLAY_DELAY_MS = 50;

/** 远程场景态补发的注入面（全注入 —— helper 零模块依赖，node 单测可直接装载生产实现）。 */
export interface RemoteSceneStateReplayPorts {
  /** 唯一状态读口：生产传 `() => worldStore.getState()`（远程模式 worldStore = service 快照的投影缓存）。 */
  readonly getState: () => WorldState;
  /** 补发口：生产传 core/bus 的 emitState（state 通道 —— 新桥订阅后即能收到）。 */
  readonly emitState: (state: WorldState) => void;
  /** 延迟机制：生产用 window.setTimeout 延到新场景 create 就位；注入便于单测（假时钟推进）。 */
  readonly schedule: (callback: () => void) => () => void;
}

/**
 * 场景创建后补发当前态（远程模式专用），返回取消函数。
 *
 * 守卫锚点 = 本次 project.changed 的 instanceId：重放**前**（调度时）与**后**（回调触发时）
 * 都核对 `activeInstanceId === instanceId` —— 迟到（延迟期间切走）、跨副本、回大厅
 * （active=null）一律不补。旧副本的状态重放进新副本的场景 = 串副本（第二份真相），
 * 宁可这一帧空着等下一份真实快照。
 *
 * @param instanceId 本次要进入的副本 id。
 * @param ports 注入面（状态读口 / 补发口 / 延迟机制）。
 * @returns 取消挂起回调（切走时调用：置位标志 + 真正撤销 scheduler 定时器，
 *          双保险 —— 触发时守卫本身已能拦截迟到回调）。
 */
export function scheduleRemoteSceneStateReplay(
  instanceId: ProjectInstanceId,
  ports: RemoteSceneStateReplayPorts,
): () => void {
  // 调度前守卫：project.changed 到达时快照还没把 store 站上该副本（断连恢复半途等合同破例）
  // ⇒ 不排程 —— 等下一份真实快照，而不是把旧世界说成这个副本的现状。
  if (ports.getState().activeInstanceId !== instanceId) return () => undefined;
  let cancelled = false;
  // R4：保存 scheduler 返回的取消函数 —— cancel 时真正 clearTimeout，而非只置位标志
  // （置位只拦「回调已触发后的 emit」，定时器本体仍挂在事件环里直到到期）。
  const cancelScheduled = ports.schedule(() => {
    if (cancelled) return;
    // 触发时守卫：延迟期间切到别的副本 / 大厅 ⇒ 迟到回调丢弃，不污染新场景。
    if (ports.getState().activeInstanceId !== instanceId) return;
    ports.emitState(ports.getState());
  });
  return () => {
    cancelled = true;
    cancelScheduled();
  };
}

async function boot(): Promise<void> {
  const hudRoot = must<HTMLElement>('hud-root');
  const hudSide = must<HTMLElement>('hud-side');
  const battlefieldHost = must<HTMLElement>('battlefield');
  const onboardingHost = must<HTMLElement>('onboarding-host');

  // ============================================================================
  // 装配开关（@since v3.43，task_083，前后端分离 B3；@since v3.10，task_153 默认反转）：
  //   数据源 = 远程 world-sync（**缺省即开**）/ 本地直连（`STRATIX_REMOTE=0` 关）
  // ============================================================================
  // ★ @deprecated（前后端分离 C2 / task_085）—— **本地直连装配/开关段整体退役中**。
  //   正式拓扑：service 常驻持有大脑（core runtime / 执行环 / 存储），Electron 退化为**可选视图壳**
  //     （WS 订阅全量快照 + 发 HudCommand）—— 真相源：docs/SERVICE-SPLIT-PLAN.md §2，
  //     对外协议：docs/WORLD-SYNC.md。
  //   本段（以及下方「本地直连」相关的各 guard：本地 runtime 启动 / 本地落库 / 本地 agent 探测）
  //     **只注不删**（铁律 7 渐进迁移）：它仍是迁移期双模式里的「本地 dev 回退模式」。
  //   迁移指引：
  //     ① 远程模式（= 连 world-sync）怎么开：**缺省即开**（@since v3.10，task_153 —— 产品语义反转：
  //        「连本地网关是默认，连不上才降级」）。端点缺省指本机 gateway
  //        （ws://127.0.0.1:7524/ws/world-sync），可用 `STRATIX_WORLD_SYNC_URL` 覆盖。
  //        开关名与读法见 src/app/main/dev-flags.ts（构建期常量 + 运行时环境变量两处都读）。
  //     ② 本地回退怎么开：显式 `STRATIX_REMOTE=0`（关 = 本地直连；测试口 / 旧路径全程可用，铁律 7）。
  //     ③ 何时禁：生产 / 多客户端 / agent 长期值守场景一律禁用本地直连（会造出第二份真相，违铁律 1）。
  //     ④ 双模式适用场景与「何时禁」全表见 docs/SERVICE-SPLIT-PLAN.md §8。
  // why 默认开（远程 / world-sync）：task_153 的实测反馈「功能上似乎未能联通，看不到 agent」——
  //   根因是默认值本身错了（压根没发起连接），不是连不上。改默认值即可，不重写下面的装配。
  // 远程模式语义：Electron 壳退化为**纯视图客户端** ——
  //   状态 = service 推的全量快照（本地整体覆盖，不做增量合并：协议 §1.2）；
  //   写   = hud 命令转 `command.forward` 回 service 的 core 裁决（铁律 2）；
  //   本地 core runtime **不启动**（真相唯一，铁律 1 —— 本地再裁决一遍就是第二份真相）。
  const remote: RemoteStore | null = isRemoteModeEnabled()
    ? createRemoteStore(remoteWorldSyncUrl(DEFAULT_WORLD_SYNC_URL))
    : null;
  // service 的 HTTP 基址（**唯一**一台 service 的那台）：
  //   远程模式从 world-sync 端点换协议得出（同一台 service，ws → http）；
  //   本地直连模式用缺省的本机 gateway。
  // why 提成常量：读写/探活/回放/会话四条路都指向**同一台** service ——
  //   各自算一遍容易算歪（歪了 = 两份真相）。
  const serviceBaseUrl: string = remote
    ? httpBaseFromWorldSyncUrl(remoteWorldSyncUrl(DEFAULT_WORLD_SYNC_URL))
    : DEFAULT_SESSION_HISTORY_BASE_URL;
  // service 侧的任务快照客户端（写 + 读都在**这一个**实例里 —— 同一台 service、同一份真相）。
  // why 提前到这里：流水线的站任务标记（stampTask）也要用它（见下方「流水线编排器」段）——
  //   两处各造一个客户端容易算歪（歪了 = 两个基址 = 两份真相）。
  const serviceTaskClient = createServiceTaskClient({ baseUrl: serviceBaseUrl });
  const taskBoard = createTaskBoardClient({ baseUrl: serviceBaseUrl });
  // 「需要你」收件箱读口（S3b-2）：与看板读**同一台** service 的只读读口（GET /api/needs-you）——
  //   与副驾 stratix_copilot_status 的 needs_you 段同一份收件箱，不另算。
  const needsYou = createNeedsYouPort({ baseUrl: serviceBaseUrl });
  const copilotAgents = createCopilotAgentClient({ baseUrl: serviceBaseUrl });
  // Agent 能力清单读取口（@since task_217_03_02）：角色屏「能力」tab 的数据源。
  //   真相在**同一台 service** 的只读投影（GET /api/agents/manifests）——
  //   探测缺席时 service 返 503，客户端原样抛错，屏显示真实原因 + 重试入口。
  const agentManifests = createAgentManifestClient({ baseUrl: serviceBaseUrl });
  const backendPreferences = createBackendPreferencesClient({ baseUrl: serviceBaseUrl });
  // 首帧前完成后端读取与一次性迁移；失败只短时降级，服务恢复后刷新会重试。
  await backendPreferences.getContext().catch((error: unknown) => {
    console.warn(`[preferences] 后端上下文偏好暂不可读：${error instanceof Error ? error.message : String(error)}`);
  });
  const stopBackendPreferences = backendPreferences.startContextSync();

  // 快照即状态源：全量覆盖本地投影 + 广播给 hud / world。
  // why 也写进 worldStore：远程模式下 worldStore 退化为**投影缓存**（本文件各处现读它），
  //   写侧只有这一处 —— 本地不再有任何写入（见下方各 guard）。
  // why 覆盖而不是合并：协议 §1.2「重连 = 全量 snapshot 覆盖，不做增量合并」。
  // ★ task_237：这里的订阅**可能晚于首帧快照**（上面那个 await 让出了事件循环，
  //   service 在 hello 之后立刻回快照）⇒ remote-store 的 subscribe 会把已到达的那份
  //   快照**补送**给晚到的订阅者（remote-store.ts 的 subscribe 注释）——
  //   否则 worldStore 永远空，角色列表空、RTS 画布 0 单位、小地图无点，且毫无报错。
  const stopRemoteFeed = remote?.subscribe((state) => {
    worldStore.setState(() => state);
    emitState(state);
  });

  // world-sync 视图存活性端口（@since task_237）—— HUD 状态条的真相源。
  // why 需要：客户端必须能说清「还没收到第一份快照」与「战场真的是空的」——
  //   混为一谈就是 task_237 的假空世界（画布空 + 角色没 + 小地图空，却显示「战场待命中」）。
  // why 在组合根接：remote-store 是 app 层的，HUD 不许 import app（分层铁律）——
  //   端口契约在 HUD 一处（hud/screens/main-screen-view.ts），这里只做**转发**（不另判一份）。
  const worldSyncStatus: WorldSyncStatusPort | null = remote
    ? {
        get status(): WorldSyncStatus {
          return remote.getStatus();
        },
        subscribe: (handler) => remote.subscribeStatus(handler),
      }
    : null;

  // ===== 远程模式：画布交互的世界事件改走转发（@since v3.3，task_156）=====
  //   远程模式**不启动本地 core runtime**（真相在 service，铁律 1）—— 画布交互（点选 / 框选 /
  //   右键移动）走的是 world → core 的 WorldEvent 通道：本地总线零消费者 → 静默丢弃 → 画布全哑。
  //   故这里把**状态语义**事件（白名单：unit.click / selection.box / unit.move / camera.director / unit.chat.open）
  //   转成 `event.forward` 上行，由 service 侧的 runtime 裁决（落 store → snapshot 回推 → 选中环出现）。
  //   白名单在协议层（FORWARDABLE_WORLD_EVENT_TYPES）：纯视图事件（camera.moved / replay.beat）
  //   不上行 —— service 不需要相机姿态，别拿视图态污染真相。
  //   本地模式**零改动**：remote 为 null → 压根不订阅这条总线。
  //   ★ 防回环（@since v3.3，task_216 / IX-02）：下行通道推回来的 `unit.position` 也会经过这里 ——
  //   但它**不在**上行白名单内 ⇒ remote.emitWorldEvent 直接返回 false（不上行）⇒ 不会绕回 service。
  const stopRemoteEventForward = remote
    ? onWorldEvent((event) => {
        remote.emitWorldEvent(event);
      })
    : () => undefined;

  // ===== HUD 侧：真实 main-screen + 主题控制器，走注入的 bus-adapter =====
  defineStratButton();
  // 浮层堆叠刻度表（@since v3.9，task_146）：z-index 的唯一刻度 —— 注入成 :root 上的
  //   --srf-z-* 变量。**必须早于任何浮层挂载**（第一帧就不能有 auto 层序）。
  installLayerTokens();
  // 视觉调色板 token（@since v3.3，task_110）：把唯一事实源（core/theme/visual-spec.ts）的
  // 七色语义色注入成 CSS 变量（--srf-visual-*）—— HUD 与战场读同一份色值。
  installVisualTokens();
  // 昼夜 token（@since mission_1796651148230_5）：两套都注入，生效的那套由 <html> 上的
  //   data-srf-time-mode 标记选（hud/theme/visual-tokens.ts）。
  installTimeModeTokens();
  // 昼夜同步器：把当前模式打到 <html> 上（HUD 读口）；页面销毁时必须停（定时器不许留在后台）。
  const stopTimeModeSync = startTimeModeSync();
  // 动效 token（@since v3.9，task_147）：把唯一事实源（core/theme/motion-spec.ts）的
  //   时长 / 缓动 / 环境循环时长注入成 CSS 变量（--srf-motion-*）——
  //   **必须早于任何 HUD 组件挂载**：组件样式里写的 var(--srf-motion-hover) 等
  //   全靠这张表解析，缺了它过渡会静默失效（变成瞬变）。
  //   顺带装上文档级降级动效通道（浅 DOM 的 HUD 样式在 reduce 下全部禁用）。
  installMotionTokens();
  const themeController = createThemeController({
    sources: {
      default: defaultCss,
      // 像素皮肤 = token 表 + 像素专属视觉层 + **真像素字体的 @font-face**（task_134）。
      // 三者拼成同一张 <style id="srf-theme-pixel"> —— 切走像素即整张 disabled，
      // 字体也从文档里消失（现代皮肤既不加载字体、也不受任何影响）。
      pixel:
        pixelCss +
        pixelLayerCss +
        pixelFontFaceCss(pixelFontUrl(document.baseURI, ENTRY_PATH_DEPTH)),
    },
    // 皮肤记忆（@since v3.6，task_115）：上次选的那套皮肤刷新后仍在。
    // 键名冻结在 core（core/theme/skin-registry.ts 的 SKIN_STORAGE_KEY），这里只给记忆口。
    // 取不到 localStorage（隐私模式 / file:// 正式包）→ 降级为不记忆，切皮肤照常可用。
    storage: defaultThemeStorage(),
    initial: 'default',
  });
  const adapter = createHudBusAdapter({
    onState,
    // 远程模式：命令**不经本地总线**，直接转成 command.forward 发给 service（协议 §2.1）。
    // 本地模式：照旧走 core/bus.emitCommand（既有路径零改动）。
    emitCommand: remote ? (command) => { remote.emitCommand(command); } : emitCommand,
    themeController,
  });
  // main-screen 会把同一 adapter 原样交给设置屏；附加端口避免改动既有主屏装配接口。
  (adapter as typeof adapter & {
    copilotAgents?: typeof copilotAgents;
    backendPreferences?: typeof backendPreferences;
  }).copilotAgents = copilotAgents;
  (adapter as typeof adapter & { backendPreferences?: typeof backendPreferences }).backendPreferences = backendPreferences;
  const stopProjectOverviewClick = onWorldEvent((event) => {
    const command = projectEnterCommandForWorldEvent(event);
    if (command) adapter.dispatch(command);
  });

  // 相机视图态端口（@since task_224 / S2b）：顶栏品牌位双态与读屏播报的真相源。
  //   只认 world 通道上的 camera.viewmode；facts 在事件到达那一刻从 WorldState 现算。
  const cameraView = createCameraViewPort({
    onWorldEvent,
    getState: () => worldStore.getState(),
    overviewItems: (state) => projectOverviewItems(state),
  });

  // ===== dev-only 调试句柄（@since v3.8，task_136）=====
  // why 需要：浏览器里没有 Electron 的 agent 探测 → 首启向导起不来 → 自动化没法自己建角色，
  //   而"建一个角色 → 战场空态消失"这条联动必须用**真命令**验（造假数据等于没验）。
  // 暴露面：只有命令口与状态快照（都走既有通道，不开后门）。
  (window as unknown as { __srfApp?: unknown }).__srfApp = {
    emitCommand: (command: HudCommand) => adapter.dispatch(command),
    snapshot: () => worldStore.getState(),
  };

  // ===== 形象预览（@since v3.10，task_028）=====
  // 组合根是唯一能同时认识 hud 与 world 的地方：向导屏要 canvas 预览（hud），
  // 合成器与素材注册表在 world/appearance —— 两侧都不许直接互认，故在这里接线。
  // 素材元数据在后台加载（失败降级：向导照常能走完，只是没有随机形象可选）。
  // 注册表与合成器**与战场侧共用同一份**：元数据（1.4MB）只加载一次，位图 LRU 缓存也共用。
  // @since v3.20（task_041）：同一实例再递给 main-screen —— 角色屏的形象编辑面板用它做
  // 预览与选择器（向导 / 编辑两屏不会同屏，共享实例零冲突；创建顺序上移只是因为要在建屏前就绪）。
  const appearanceEnv = createBrowserAppearanceEnvironment();
  const appearanceRegistry = new PartRegistry({ basePath: appearanceEnv.spritesheetBaseUrl });
  const appearanceComposer = new CharacterComposer({
    registry: appearanceRegistry,
    createCanvas: appearanceEnv.createCanvas,
    createImage: appearanceEnv.createImage,
  });
  const appearancePreview = createAppearancePreviewService({
    registry: appearanceRegistry,
    composer: appearanceComposer,
    createCanvas: appearanceEnv.createCanvas,
    createImage: appearanceEnv.createImage,
    createGame: createPhaserPreviewGame,
  });

  // ===== 任务域写入面前置（@since v3.27，task_051）=====
  // 流水线编排器要在 main-screen 之前建（面板要注入它的实时读数口），而它跑站要
  // taskManager —— createTaskManager 是纯构造（无 IO 无订阅无副作用），前移零风险；
  // runtime / task-service 注入的还是**同一个**实例（见下方「core 侧」注释）。
  const taskManager = createTaskManager({ store: worldStore });

  // ===== 流水线编排器（@since v3.27，task_051）=====
  // 架构：编排态在 app 层（内存 + pipelines 表），不进 WorldState（见 pipeline-service
  // 文件头禁止事项 2）；core 只出端口（PipelineRunnerPort，runtime 转发 pipeline.start）。
  // 跑站 = 逐站 task.assign 指定 targetCharacterId 直达角色 FIFO（与普通任务共用排队）；
  // 收尾信号主路 = task-service 的 onTaskSettled 回流（下方接线，全文输出去下一站
  // {{prev_output}}）；兜底路 = 自订阅总线（详见 pipeline-service 文件头「两路收尾信号」）。
  // 持久化：pipelines 表走专用 IPC 面（game:savePipeline —— 那条通道**没退役**，照旧）；
  //   站任务的 pipeline_id 标记改走 **service 的任务写口**（@since task_160）——
  //   与 persistTask 同源：写者只有一个（铁律 6），SQLite 只由 service 进程打开写。
  //   why 不再 gate 在「非 Electron = 端口缺席」上：写口已不是 Electron 面
  //   （那是 preload 的 game:saveTask，A3 已退役 ⇒ 标记写不进去、只会记一行「被拒」），
  //   而是 HTTP 客户端 —— 任何环境都在；service 不可达时 fire-and-forget 只记一行警告
  //   （与 persistTask 同一口径：编排的可用性优先于历史完整性）。
  //   非 Electron：pipelines 那条 IPC 面仍是 null → 流水线自身只落内存（dev 行为可预期）。
  const pipelineApi = pipelineRecordApi();
  const pipelineService = createPipelineService({
    getState: () => worldStore.getState(),
    taskManager,
    persistPipeline: pipelineApi ? makePipelinePersister(pipelineApi) : undefined,
    stampTask: makePipelineStampPersister(serviceTaskClient),
  });
  const stopPipelineBus = pipelineService.start();

  // ===== HUD 侧：真实 main-screen + 主题控制器，走注入的 bus-adapter =====
  // task_050：派发推荐的历史统计提供口 —— 从任务记录 IPC 面取聚合（非 Electron = null，
  // hud 侧无历史中性降级，不拆表单）。「缓存」语义在 hud：表单持有上一次快照，打开时刷新一次。
  // task_051：流水线实时读数口 —— 面板发起后显示流水线卡片（站序/相位实时）。
  // ===== 当日回放（@since v3.3，task_082）=====
  // 底栏时间轴 scrubber + 左上角大号时间戳角标 + 战场重演（节拍经 world 通道回 core）。
  // 读取口：service 的只读 REST（与会话面板「历史抽屉」同一台 service，同一基址口径）——
  //   渲染层只读，落库由 service 独占写（铁律 6）；读不到就是空态，不造数据（禁 mock）。
  // 时间戳角标（fixed 左上）：回放时显示历史时刻，非回放时整个隐藏（不占画面）。
  // why 挂 #hud-side 而不是 #hud-root（@since task_084 的 e2e 逮到的缺陷）：主屏每次重绘都
  //   `host.innerHTML = ...` 重写 #hud-root —— 挂在里面的角标当场被抹掉，时间戳角标从来没出现过。
  //   #hud-side 是覆盖层容器（pointer-events:none，JS 永不重写它），角标 fixed 定位不受影响。
  const { element: replayClock, unmount: unmountReplayClock } = mountReplayClock(hudSide);

  // ===== 网关连通性横幅（@since v3.6，task_114）=====
  // 断连横幅：网关（service / 7524）没连上时，顶栏正下方挂一条全局提示 +「重试」。
  // why 判定在 app 层（app/services/gateway-link.ts 探 /health）：本地直连模式下浏览器页与网关
  //   之间没有常驻连接，总线上没有「网关死了」的事件 —— 只有探活能判（详见该服务文件头）。
  // why 挂 #hud-side（同回放角标的理由）：#hud-root 每次重绘都被 innerHTML 重写，挂里面会被抹掉。
  const gatewayLink = createGatewayLinkMonitor({
    baseUrl: serviceBaseUrl,
  });
  const { unmount: unmountGatewayBanner } = mountGatewayBanner(hudSide, { link: gatewayLink });
  const stopGatewayLink = gatewayLink.start();

  // ===== 项目 / 驱动端口（原 Atlas 全局地图，task_171 / V0；页面已于 task_226 下线）=====
  // atlasPort 是组合根里唯一的项目 / 驱动端口：项目抽屉（添加项目 / 归档 / 待分配）、底栏副驾工具栏
  // （submit / drivers / reclaim）、/move Agent 移动都复用它。Atlas 页面本身已删除
  // （docs/DEPRECATION-atlas.md）：多项目总览由 RTS 画布的总览态承接，没有活动项目时抽屉自动展开。
  const atlasPicker = atlasDirectoryPicker();
  const atlasPort = createAtlasGatewayPort({
    baseUrl: serviceBaseUrl,
    ...(atlasPicker ? { selectDirectory: atlasPicker } : {}),
  });
  // 副驾工具栏端口（@since task_222）：主画布底栏成为副驾入口（收件人徽标 + driver 徽标 + 回执浮层）。
  //   submit / drivers / reclaim 转调项目 / 驱动端口（AtlasGatewayPort）上的**可选**方法 —— 缺哪个就让对应方法 reject / 返回空，
  //   不在构造期抛（端口形状不全 ≠ 应用起不来；底栏按读数如实降级，不假装能派）。
  //   agentKind 转调设置里的副驾选择；gatewayState 与顶栏横幅读同一份三级态。
  const copilotToolbar: CopilotToolbarPort = {
    submit: (prompt, confirmationId) => {
      const submitCopilot = atlasPort.submitCopilot;
      if (!submitCopilot) return Promise.reject(new Error('副驾服务未连接：这台 service 没有副驾提交口'));
      return submitCopilot(prompt, confirmationId);
    },
    drivers: () => (atlasPort.readDrivers ? atlasPort.readDrivers() : Promise.resolve([])),
    reclaim: (instanceId) => {
      const claimDriver = atlasPort.claimDriver;
      if (!claimDriver) return Promise.reject(new Error('驱动者服务未连接：这台 service 没有收回口'));
      return claimDriver(instanceId, DEFAULT_TASK_DRIVER).then((result) => {
        if (!result.ok) throw new Error(result.error ?? '收回副驾控制权失败');
      });
    },
    agentKind: async () => (await copilotAgents.get()).agentKind,
    gatewayState: () => gatewayLink.state,
  };
  const unbindAtlasAgentMove = bindAtlasAgentMoveCommands(
    atlasPort,
    (message) => window.confirm(message),
  );
  // ===== 项目抽屉（task_226 / S6-2b）=====
  // Atlas 页下线后，添加项目 / 归档 / 待分配 Agent 只有这一个入口：抽屉挂在 #hud-side（主屏每次重绘都重写
  // #hud-root，挂里面会被抹掉），端口复用 atlasPort（结构兼容 ProjectDrawerPort），开关经主屏的
  // ProjectDrawerTogglePort 与顶栏「项目」按钮对接。
  const projectDrawer = mountProjectDrawer({ ...adapter, port: atlasPort }, hudSide);
  // ===== 泳道编排视图（task_1797434559915_12 · PRODUCT-task-cards §5/§7）=====
  // 泳道是**独立视图**：不挤占主界面常驻区（§7 明写），挂 #hud-side 的覆盖层，按需打开。
  // 读口复用 taskBoard —— 同一台 service 的**同一批**任务结果信封（§3 铁律：不另建展示状态）。
  // 入口在任务看板头栏的『编排』按钮（DOM 事件 SWIMLANE_TOGGLE_EVENT）⇒ 这里只负责把元素挂上 + 给读口。
  const swimlane = mountSwimlane({
    port: taskBoard,
    subscribe: (handler) => adapter.subscribe(handler),
  }, hudSide);
  // 抽屉上沿同项目抽屉：顶栏实测高 + 8px（窄屏顶栏换行时按实测值让位）。
  const syncSwimlaneTop = (): void => {
    const topbarHeight = document.querySelector('.hud-topbar')?.getBoundingClientRect().height;
    const top = (topbarHeight && topbarHeight > 0 ? topbarHeight : TOPBAR_METRICS.heightPx) + 8;
    swimlane.element.style.setProperty('--swimlane-top', `${Math.round(top)}px`);
  };
  syncSwimlaneTop();
  window.addEventListener('resize', syncSwimlaneTop);
  // Esc 关闭后把焦点还给顶栏「项目」按钮：主屏每次重绘都会换掉按钮元素 ⇒ 给取元素的函数，Esc 那一刻才取；
  // 可聚焦的是 strat-button 内层的 <button>（宿主本身没有 tabindex），取不到内层才退回宿主。
  projectDrawer.element.returnFocusTo = () => {
    const toggle = document.querySelector<HTMLElement>('[data-role="project-drawer-toggle"]');
    return toggle?.shadowRoot?.querySelector<HTMLElement>('button') ?? toggle;
  };
  // 顶栏「项目」按钮不在「点外部关闭」之列：它的 click 自己切换开合。
  projectDrawer.element.dismissExemptSelector = '[data-role="project-drawer-toggle"]';
  // 抽屉上沿 = 顶栏实测高 + 8px：窄屏顶栏会换行，规格里的 40px 只是下限；模式状态条的高度由 --srf-mode-strip-h 让位。
  const syncProjectDrawerTop = (): void => {
    const topbarHeight = document.querySelector('.hud-topbar')?.getBoundingClientRect().height;
    const top = (topbarHeight && topbarHeight > 0 ? topbarHeight : TOPBAR_METRICS.heightPx) + 8;
    projectDrawer.element.style.setProperty('--project-drawer-top', `${Math.round(top)}px`);
  };
  syncProjectDrawerTop();
  // 主屏重绘会换掉顶栏元素 ⇒ 盯住它的宿主 #hud-root 的子树变更（重绘后重量），另挂窗口 resize 兜底。
  const projectDrawerTopObserver = typeof MutationObserver === 'undefined'
    ? null
    : new MutationObserver(() => syncProjectDrawerTop());
  projectDrawerTopObserver?.observe(hudRoot, { childList: true, subtree: true });
  window.addEventListener('resize', syncProjectDrawerTop);
  // 空态自动展开：没有活动项目（注册表里没有可进入的项目）时抽屉自动展开 —— 这是「添加项目」唯一的入口；
  //   进了项目就收起。用户自己点开的抽屉不在这里收（只收自动展开过的那一次）。
  let projectDrawerAutoOpened = false;
  const stopProjectDrawerSync = adapter.subscribe((state) => {
    if (state.activeInstanceId === null) {
      if (!projectDrawer.element.open) {
        projectDrawerAutoOpened = true;
        projectDrawer.element.setOpen(true);
      }
      return;
    }
    if (projectDrawerAutoOpened && projectDrawer.element.open) {
      projectDrawerAutoOpened = false;
      projectDrawer.element.setOpen(false);
    }
  });
  const projectDrawerToggle: ProjectDrawerTogglePort = {
    onToggle: () => projectDrawer.element.toggle(),
    subscribe: (handler) => {
      const listener = (event: Event): void => {
        handler((event as CustomEvent<ProjectDrawerOpenDetail>).detail?.open === true);
      };
      projectDrawer.element.addEventListener(PROJECT_DRAWER_OPEN_EVENT, listener);
      handler(projectDrawer.element.open);
      return () => projectDrawer.element.removeEventListener(PROJECT_DRAWER_OPEN_EVENT, listener);
    },
  };

  // ===== M0 演示镜头与单任务剧本（task_184）=====
  // demo.focus 与 replay.beat 都是本机纯表现事件：不上行、不改 WorldState、不碰 task.* 真链路。
  // Instance 切换只是观众导航；等待真实 activeInstanceId 到位后再落镜头，避免打到旧场景。
  const worldFocusNavigation = createWorldFocusNavigation({
    getState: () => worldStore.getState(),
    subscribeState: (handler) => adapter.subscribe(handler),
    onWorldEvent,
    dispatch: (command) => adapter.dispatch(command),
    emitWorldEvent,
  });
  /** 项目抽屉「进入」后的镜头推进（原 Atlas 卡片双击）：推到该项目的当前任务；抽屉只在有当前任务时才发。 */
  const onAtlasFocus = (event: Event): void => {
    const detail = (event as CustomEvent<AtlasFocusDetail>).detail;
    if (!detail) return;
    void worldFocusNavigation.focus({
      kind: 'task',
      instanceId: detail.instanceId,
      taskId: detail.taskId ?? undefined,
    }).catch((error: unknown) => {
      console.warn('[demo] 镜头推进失败', error);
    });
  };
  projectDrawer.element.addEventListener(ATLAS_FOCUS_EVENT, onAtlasFocus);
  const demoPlayback = mountDemoPlayback(hudSide, {
    demo: demoMode,
    port: createDemoTaskPort({ baseUrl: serviceBaseUrl }),
    emitBeat: (beat) => { emitWorldEvent({ type: 'replay.beat', beat }); },
    enterInstance: async (data) => {
      await worldFocusNavigation.focus({
        kind: 'task',
        instanceId: data.result.instanceId,
        taskId: data.result.taskId,
        characterId: data.result.characterId,
        source: 'result-envelope',
      });
    },
    characterName: (characterId) =>
      worldStore.getState().characters.find((character) => character.id === characterId)?.name ?? null,
  });

  // ===== 模式状态条（@since v3.6，task_117）=====
  // 顶栏下方的一条全局细条：演示模式 / 导演镜头任一开启就亮出「开着的是什么 + 怎么关」。
  // why 挂 #hud-side（同网关横幅 / 回放角标的理由）：#hud-root 每次重绘都被 innerHTML 重写。
  // 两个端口的真相各不相同，组件自己分清楚：
  //   演示态 —— demo-mode 单例（本地展示态 + localStorage 记忆；刷新后仍在 → 细条也仍在）；
  //   导演态 —— core 广播的 WorldState.directorEnabled（core 是唯一真相；退出走 camera.director 命令）。
  // 导演态只在**值变了**时回调：总线每次状态广播都会触发订阅，无谓的 DOM 写不做（perf 纪律）。
  let directorOn = worldStore.getState().directorEnabled === true;
  const directorPort: ModeStripDirectorPort = {
    get enabled(): boolean {
      return worldStore.getState().directorEnabled === true;
    },
    subscribe: (listener) =>
      adapter.subscribe((state) => {
        const next = state.directorEnabled === true;
        if (next === directorOn) return;
        directorOn = next;
        listener(next);
      }),
    disable: () => adapter.dispatch({ type: 'camera.director', enabled: false }),
  };
  const { unmount: unmountModeStrip } = mountModeStrip(hudSide, {
    demo: demoMode,
    director: directorPort,
  });
  // 跑马灯引用位（回放重演的事件也要进跑马灯 —— 跑马灯本体在下方挂载，这里先留引用）。
  let marqueeEl: StratMarqueeElement | null = null;
  // 单位位置累积表（单位 id → 世界坐标）：小地图与快捷键居中共用同一份 ——
  //   位置真相在世界层，组合根是唯一能拿到它的地方（与 task_058 快捷键居中同一口径）。
  const minimapPositions = new Map<string, Point>();

  // ===== 回放投影口（@since mission_1796651148231_9）=====
  // 回放化身站哪 = **投影**（world/objects/pose-projection）：手动摆位压过设施锚点，
  //   锚点压过基地待命位。算法只有一份（world 侧），hud 不许 import world（LAW-1）
  //   ⇒ 组合根在这里把实现接给 hud 的回放控制器（形状见 hud/components/replay/replay-projection）。
  //
  // 建筑锚点：回放条按自己的读取节奏对账当前副本的 missions + tasks。
  //   它是独立消费者，不与小地图共享布局生命周期；本单保留其行为。
  const replayMapBoard = new MapBoard({ bounds: DEFAULT_WORLD_BOUNDS });
  /** 站位种子（读档给的站位）—— 投影侧的手动摆位来源（见下方 pinned 注）。 */
  let replayRestoredPositions: ReadonlyMap<string, Point> = new Map();
  /**
   * 投影用的手动摆位（pinned=1 的行）。
   *
   * ★ 接缝（下一单补，见报告的接缝清单）：存档的**读口**还没带 pinned 列
   *   （DAO 的 SELECT 不读它 —— app/services/persistence/game-save-dao.ts 不在本单的改动面内）
   *   ⇒ 渲染侧此刻分不出「这行是用户手动摆的」还是「老口径自动写的」
   *   ⇒ 一律按**非手动**处理：宁可不压投影，也不拿陈旧的自动站位压住投影。
   *   读口补上 pinned 之后，这里改成按标记过滤即可（口径只在这一处）。
   */
  const replayManualPlacements = (): ManualPlacement[] => {
    const placements: ManualPlacement[] = [];
    for (const [unitId, point] of replayRestoredPositions) {
      if (!unitId.startsWith(CHARACTER_UNIT_ID_PREFIX)) continue;
      placements.push({
        characterId: unitId.slice(CHARACTER_UNIT_ID_PREFIX.length),
        x: point.x,
        y: point.y,
        pinned: false,
      });
    }
    return placements;
  };
  /** 投影用的建筑锚点（当前副本的对账结果）。 */
  const replayBuildings = (): readonly MapBuilding[] => {
    const state = worldStore.getState();
    const scope = scopeOf(state.activeInstanceId);
    const missions = (state.missions ?? []).filter(
      (mission) => scopeOf(mission.instanceId) === scope
    );
    const tasks = (state.tasks ?? []).filter((task) => scopeOf(task.instanceId) === scope);
    return replayMapBoard.sync(missions, tasks).buildings;
  };

  const replayController = createReplayController({
    port: createDayReplayPort({
      baseUrl: serviceBaseUrl,
    }),
    // 节拍出口：world 通道的 replay.beat（core runtime 接地忽略 → 桥接层转发给战场）。
    // why 不复用 task.* 事件：那条通道上有任务执行与落库的订阅者，重演会把今天的活儿再跑一遍。
    emitBeat: (beat) => {
      emitWorldEvent({ type: 'replay.beat', beat });
    },
    // 站位投影（@since mission_1796651148231_9）：回放模式喂**整图快照 / 采样帧**，
    //   每一拍带上那一刻的站位 ⇒ 回放化身站到投影位置（不再一律站稳定槽位）。
    projection: {
      worldAt: (at, beats) => {
        const snapshot = worldPoseAt(at, beats, replayManualPlacements(), replayBuildings());
        return { at: snapshot.at, poses: snapshot.units };
      },
      sample60s: (beats, from, to) =>
        samplePoses60s(beats, { from, to }, {
          buildings: replayBuildings(),
          manualPlacements: replayManualPlacements(),
        }),
    },
    // 时间戳角标：回放时刻（null = 收角标）。
    setClock: (at) => replayClock.setTime(at),
    // 跑马灯：回放重演的事件也走跑马灯（与实时事件同一入口，观众看得出"这是回放"）。
    onEntry: (entry) => {
      const name = worldStore
        .getState()
        .characters.find((item) => item.id === entry.characterId)?.name ?? null;
      marqueeEl?.push({
        kind: entry.kind === 'done' ? 'complete' : entry.kind === 'error' ? 'error' : 'dispatch',
        icon: entry.kind === 'done' ? MARQUEE_ICONS.complete : entry.kind === 'error' ? MARQUEE_ICONS.error : MARQUEE_ICONS.dispatch,
        text: replayEntryText(entry, name),
        at: entry.at,
      });
    },
    // Z6 沉浸层（@since v3.4，task_094）：「▶60 秒重演」期间占用沉浸层 —— L1 降到 18% 对比、
    //   L2 事件轨收起（层级真相在 core：命令 → core 记占用 → 广播 → HUD 侧切 CSS 变量）。
    //   播完 / 停掉时归还占用，层级回手动档。走 HudCommand（铁律：HUD 不直接碰 core/bus）。
    setImmersive: (active) => {
      adapter.dispatch({ type: 'hud.layer.hold', trigger: 'replay', active });
    },
  });

  // 读一次当天快照（一次性动作 —— 用户点「看完今天」或拖时间轴时才重演）。
  // 读不到就是空态（控制器内部如实呈现，不编数据）。
  void replayController.load();

  // ===== 信息三层级 + 遮挡规则（@since v3.4 task_096 / @since v3.5 task_099）=====
  // 两个都是**机制层**的单一实例（全屏各一份，不允许各面板各存一份）：
  //   ① 层级控制器（L1 常驻 / L2 事件 / L3 沉浸）—— 真相在 core（WorldState.infoLayer），
  //      这里只做呈现：改根上的 CSS 变量（--srf-layer-*）。
  //   ② 遮挡控制器（谁压着谁）—— 全屏弹窗登记进去 → 弹窗开着时四角常驻件降对比 + 禁点（R1），
  //      ESC 由它统一路由到栈顶（R4）。
  // why 建在这里（而不是下面那段）：main-screen 要拿遮挡控制器（子屏登记成全屏弹窗），
  //   而创建顺序上 main-screen 在前 —— 控制器必须先于它。
  // ★ task_099 硬要求：弹窗的降对比**复用** 096 的 L1 通道（--srf-layer-l1-opacity），
  //   不另造变量 —— 所以遮挡控制器拿的是层级控制器这个写入口（l1Dim）。
  const layerController = createInfoLayerController();
  const occlusionController = createOcclusionController({ l1Dim: layerController });

  // ===== 经验事件 / 任务记录的读口（@since v3.x，task_159_01：读侧切 service API）=====
  //   写侧在 task_158 已归 service，读侧还留在 Electron main 的 IPC 通道 ——
  //   而 Electron main 直连**它自己**打开的 SQLite ⇒ 写落 A 库、读出 B 库（两份真相）。
  //   本段把读也切到同一台 service 的只读 API：
  //     service 优先（唯一真相源：写进去的那条，读回来就是那条）；
  //     本地直连模式（service 没起）允许回退旧 IPC 读通道（铁律 7：旧路径保留可用）；
  //     远程模式**不回退** —— 壳是纯视图客户端，读 service 之外的地方 = 读一份陈旧副本。
  //   why 判法照抄对话历史那条（remote === null ⇒ 本地直连）：同一个开关、同一份语义。
  const serviceExpClient = createServiceExpClient({ baseUrl: serviceBaseUrl });
  const expEventsPort = createExpEventPort({
    service: serviceExpClient,
    legacy: expEventApi(),
    allowLegacyFallback: remote === null,
  });
  const taskRecordsPort = createTaskRecordPort({
    // serviceTaskClient 在上面（serviceBaseUrl 之后）就建好了 —— 流水线的站任务标记共用同一个实例。
    service: serviceTaskClient,
    legacy: taskRecordApi(),
    allowLegacyFallback: remote === null,
    getInstanceId: () => scopeOf(worldStore.getState().activeInstanceId),
  });

  // 轻引导「重看」入口（@since task_212_02）：设置屏的回调要经 main-screen 透传，而轻引导在
  //   **下方**（「轻引导三步」段）才挂载 —— 这里先前置声明，挂载后赋值；回调点击时才求值。
  let tour: StratOnboardingTourElement | null = null;
  const screen = createMainScreen(adapter, {
    // task_185/186：四列看板与演示回放共用同一台 service；不接 core 任务写 API，
    // 自循环 halt 由 client 的专用 evaluation/halt 端口承担。
    taskBoard,
    needsYou,
    appearance: appearancePreview,
    // 网关连通性端口（@since v3.7，task_127）：态势屏「网关连接」那一行与顶栏下方的
    //   全局横幅读**同一份**三级态（在线 / 降级 / 离线）—— 两处不许各判各的。
    gateway: gatewayLink,
    // world-sync 视图存活性（@since task_237）：顶栏下方的状态条 ——
    //   「还没收到第一份快照 / 断线重连中 / service 不可用」必须**看得见**。
    worldSync: worldSyncStatus,
    cameraView,
    // 项目抽屉开关（task_226 / S6-2b）：顶栏「项目」按钮 ⇄ 抽屉（上面挂好）。
    projectDrawer: projectDrawerToggle,
    // 副驾工具栏（@since task_222）：主画布底栏成为副驾入口；端口在上面用 atlasPort / gatewayLink / copilotAgents 拼好。
    copilot: copilotToolbar,
    focusSearch: {
      projectOverview: (state) => projectOverviewItems(state),
      onNavigate: (target) => worldFocusNavigation.focus(target),
      onCancelNavigate: () => worldFocusNavigation.cancel(),
    },
    taskStats: makeTaskStatsProvider(taskRecordsPort),
    pipelines: pipelineService.feed,
    // task_056：设置屏的注册管理组（查看 / 移除） —— 端口同向导一份（非 Electron = null 降级）。
    customAgents: customAgentsIpcPort(),
    // task_061：成长看板数据口（角色屏「成长」tab + 全场总览排行；非 Electron = 各方法
    // null 降级 —— 看板区块引导语，不拆屏可用性）。
    growth: makeGrowthStatsPort(expEventsPort, taskRecordsPort),
    // task_217_03_02：Agent 能力清单读取口（角色屏「能力」tab）—— 与其它只读口同基址（同一台 service）。
    agentManifests,
    // task_095：会话历史的读取口 —— 会话面板「历史抽屉」的两路真 IO
    //   （角色对话历史走 preload 通道；会话事件流走 service 的只读 REST）。
    //   service 基址：远程模式从 world-sync 端点换协议得出（同一台 service）；
    //   本地回退模式用缺省的本机 gateway。读取口缺席时面板如实说"未附着"。
    sessionHistory: createSessionHistoryPort({
      baseUrl: serviceBaseUrl,
    }),
    // task_082：当日回放条（底栏时间轴 scrubber）—— 控制器在组合根建（它要读取口）。
    replay: { controller: replayController },
    // task_099：遮挡控制器 —— 子屏（设置 / 角色）以全屏弹窗形态登记进去，
    //   于是弹窗开着时四角常驻件降对比 + 禁点，ESC 与点遮罩双关闭。
    occlusion: occlusionController,
    // task_154：顶栏「+ 角色」一级入口 → 既有建档向导（与战场空态 CTA / ⌘K 同一条路）。
    //   openCharacterWizard 是前向闭包（向导在下面才创建），这里只捕获引用 —— 点击时才求值。
    onCreateCharacter: () => openCharacterWizard(),
    // task_212_02：设置屏偏好组末行「重看」→ 轻引导从第一步重走（force 跳过「已走过」判断）。
    onReplayOnboardingTour: () => tour?.start({ force: true }),
  });
  const unmountScreen = screen.mount(hudRoot);
  const unmountAdapter = adapter.mount();
  // ★ task_237：HUD 适配器**挂载晚于**首帧快照的广播（快照在上面的 remote 订阅处就被
  //   emitState 了，那时适配器还没挂 ⇒ core 总线不回放历史 ⇒ HUD 错过那份真相）。
  //   后果与战场同款：角色列表空、顶栏计数 0 —— 用户只看到「什么都没有」。
  //   故挂载后立刻补发一次当前真相；**只在收到过快照时补**（铁律 4：没收到 ≠ 空）。
  if (remote && remote.getSeq() !== null) emitState(worldStore.getState());
  const projectFocusMemory = createProjectFocusMemory({
    dispatch: (command) => adapter.dispatch(command),
  });
  const stopProjectFocusMemory = adapter.subscribe((state) => projectFocusMemory.observeState(state));
  projectFocusMemory.observeState(worldStore.getState());

  // ===== 角色对话回路（@since v3.14，task_035）=====
  // 抽屉（hud 组件）↔ chat-service（app）↔ IPC 桥 → 主进程跑 CLI transport（渲染层无 child_process）。
  // 会话 id 回写 worldStore.characters.externalSessionId —— 存档协调器（task_033）的档案 diff
  // 订阅会自动把它落 SQLite，这里只改状态，不碰 IO。
  // 非 Electron（纯 vite dev）：没有 cliChat IPC 面 → 不接服务，发送无桥接（dev 入口的 DEMO 假流
  // 覆盖那条路径），行为与 034 之前完全一致。
  const chatHost = document.createElement('div');
  hudRoot.appendChild(chatHost);
  const unmountCharacterDrawer = mountCharacterChatDrawer(
    {
      subscribe: (handler) => adapter.subscribe(handler),
      // task_099：抽屉是**半模态**（R2）—— 只压暗对侧、不锁四角；开合状态报给遮挡控制器。
      occlusion: occlusionController,
    },
    chatHost
  );
  const characterDrawer = chatHost.querySelector(CHARACTER_CHAT_DRAWER_TAG) as StratCharacterChatDrawerElement | null;
  const onChatOpen = (event: Event): void => {
    characterDrawer?.open((event as CustomEvent<{ characterId?: string }>).detail?.characterId);
  };
  hudRoot.addEventListener('stratix:chat-open', onChatOpen);
  // 任务输出面板（task_046）：嵌挂在抽屉里，经抽屉的公开引用接流转发端口。
  // 无 Electron（纯 vite dev）时抽屉照挂、面板照嵌 —— 只是没人喏 chunk（行为退回 038 之前）。
  const taskOutputView = characterDrawer?.taskOutput ?? null;
  const cliChat = cliChatIpcApi();
  // 历史通道（对话历史的读写口，A4 收尾 / task_158）：
  //   写 —— **service 独占写**（铁律 6）：经 service 的写 API 交给 service 落库。
  //        why 不再走旧路：Electron main 的 game:saveChatMessage 通道在 A3 已退役 ⇒ 每条消息
  //        都在 stderr 报一次「No handler registered」，消息一条不落（真实的数据丢失）。
  //   读 —— 同一台 service（读到的就是写进去的 —— 单一真相源）；
  //        本地直连模式（service 没起）允许回退旧 IPC 读通道（铁律 7：旧路径保留可用）；
  //        远程模式**不回退** —— 壳是纯视图客户端，读 service 之外的地方 = 读一份陈旧副本。
  const chatHistory = createChatHistoryPort({
    service: createServiceChatClient({ baseUrl: serviceBaseUrl }),
    legacy: chatHistoryApi(),
    allowLegacyFallback: remote === null,
  });
  // ============================================================================
  // 上下文注入件组装（task_053）：读 WorldState / 开关裁决都在组合根这一层（服务零 IO，
  // 只消费 provideContextSnapshot 纯输入）。三件套：
  //   ① 话题缓存：包住聊天落库回调，顺手记每角色最近一条用户消息（「最近对话」数据源）——
  //      下方三个消费方（chat / 互聊 / 报告回流）共用同一个包过的 persister，缓存才齐全；
  //   ② 全局开关：后端 dataDir（仅首次启动迁移旧 localStorage；Electron / 浏览器同源）；
  //   ③ 世界面：worldStore.getState()（角色档案 / 同场单位 / 任务史全在里面，零额外查询）。
  // ============================================================================
  // ============ 落库写侧已迁 service（A4 收尾 / task_158）============
  // 渲染进程不再直写 SQLite（铁律 6）：写入口收在 service 进程的存储件
  //   （src/stratix-gateway/service/storage.ts），经 service 的写 API 提交
  //   （src/stratix-gateway/service/storage-write-routes.ts）。
  //   why 现在才真正落库：A3 退役了 Electron main 的 `game:saveChatMessage` 通道，
  //   却只补了读 API ⇒ 过渡期里这条 persister 写哪儿都是空的（fire-and-forget 吞成一行
  //   警告，消息一条不落）—— 现在它有真落点了。
  //   读侧同源：service 优先（本地直连模式回退旧 IPC 读通道，读切 API 归 B 轨）。
  const contextPersister = createTopicCachePersister(
    chatHistory ? makeChatMessagePersister(chatHistory) : undefined
  );
  const stratixContextSource = createStratixContextProvider({
    getState: () => worldStore.getState(),
    lastTopicFor: contextPersister.lastTopicFor,
    isEnabled: () => backendPreferences.contextEnabled,
  });
  // ============================================================================
  // agent 健康监测（@since v3.30，task_054）
  // ============================================================================
  // 单一判定方在这里接线，两路数据源：
  //   ① 周期探测：probe 口 = IPC 到主进程跑 T1 五家真探测（默认 60s 一轮，常量在
  //      health-monitor 顶部），防抖（连续 2 轮失败才判离线，一次成功即恢复）在服务内；
  //   ② transport exit 异常：chat / 互聊 / 任务三路服务的 error 事件回调
  //      onTransportError（非 aborted 各记一条 unhealthy 审计，不改在线位）。
  // 判定翻转 → agent.offline / agent.online 事件 → runtime 接地写 units.online →
  // 战场灰显 + 角色卡徽标 + 入口拦截（守门第四条，见各 service）；恢复 toast 在下方
  // toast 宿主挂载后订阅。非 Electron：无 probe 口（不周期判定，在线位维持缺省在线），
  // 落库通道也没有 —— persistEvent 不注入，行为退化可预期。
  const detectionApi = agentDetectionApi();
  const healthApi = agentHealthApi();
  const healthMonitor = createHealthMonitor({
    probe: detectionApi?.probe ? () => detectionApi.probe!() : undefined,
    persistEvent: healthApi ? makeAgentHealthPersister(healthApi) : undefined,
  });
  const stopHealthMonitor = healthMonitor.start();
  // toast 宿主在下方才挂载（它前面的装配都不需要 toast）：先用空实现占位，挂载后回填 ——
  // 上方 chat 服务的离线拦截提示（notify 口）拿的是这个闭包。
  let showToast: (text: string, tone: 'success' | 'warn' | 'danger') => void = () => undefined;
  const transportHealthReport = (kind: Parameters<typeof healthMonitor.recordTransportFailure>[0], code: Parameters<typeof healthMonitor.recordTransportFailure>[1]): void => {
    healthMonitor.recordTransportFailure(kind, code);
  };
  // ===== 会话域写入面（@since v3.43，task_093 / v3.2a S3）=====
  // 与 characterManager / taskManager 同一模式：组合根持**一个**实例，注入
  //   runtime（session.interrupt 落点）与业务侧（chat / task 的 LITE 记账）——
  //   两处写的是同一份 WorldState.sessions。
  // 纯构造（无 IO 无订阅无副作用），故可提前到此处建（chat-service 在下方就要用它）。
  // ★ 远程模式（task_083）不接：真相在 service 的 core store（铁律 1「真相唯一」），
  //   本地再记一份会话 = 第二份真相（投影会被整帧覆盖，白记）。
  // 事件源（task_101）：渲染侧没有会话落库通道 → 会话事件在渲染侧是"写出来就没了"，
  //   而续聊的回灌正需要事件流。故渲染侧配一个**进程内**事件源（写口 + 读口同一份内存）。
  const sessionEventLog = createSessionEventLog();
  // 互聊服务引用（@since v3.47，task_101）：`session.resume` 命令的落点 ——
  //   续跑要由**互聊引擎**接手（回灌上文 + 重启轮转），core 不跑互聊（与 pipeline.start 同一纪律）。
  //   它在下面的「角色抽屉 + CLI」分支里建，故这里先留一个引用位（null = 引擎不在本进程）。
  let peerChatService: AgentChatService | null = null;
  const sessionManager = createSessionManager({
    store: worldStore,
    // ★ 事件源（@since v3.47，task_101）：渲染侧没有会话落库通道（会话两张表由 service 独占写，
    //   铁律 6），此前事件写出来就**丢了** —— 而 resume 的回灌（core/session/context-replay.ts）
    //   没有事件源就**如实拒绝**（「事件源未附着」）。这里补一个**进程内**事件源
    //   （app/services/session-event-log.ts：写口与读口同一份内存，条数与会话数都有上限）。
    //   远程模式不接：真相在 service 进程（铁律 1「真相唯一」），本地再记一份 = 第二份真相。
    ...(remote ? {} : { persist: sessionEventLog.persist, read: sessionEventLog.read }),
    // 长会话压缩（@since v3.48，task_106 / v3.2b-B7）：事件条数超过阈值 → 老段折叠成一条摘要。
    //   阈值来自 env `SX_SESSION_COMPRESS_THRESHOLD`（缺省 200，解析见 app/services/session-compress-config.ts）。
    compressThreshold: resolveSessionCompressThreshold(sessionCompressThresholdRaw()),
  });
  // ===== 自动起名（@since v3.47，task_104 / v3.2b-B5）=====
  //   起名实现按 env 三件套选：齐全 → LLM 版（OpenAI 兼容 chat completions，失败静默回退规则版）；
  //   缺任一 → 规则版（**行为与 2a 逐字一致** —— 建会话时算出的标题不变，写回时同名不改）。
  //   env 读法见 dev-flags.ts（运行时 preload 透传 > 构建期 vite define）。
  //   起名是**旁路**：异步、不阻塞互聊开场 / 任务开工；写回走会话域的 manager.updateTitle。
  //   远程模式不接（真相在 service 进程，本地再记一份 = 第二份真相）。
  const sessionTitleService = remote
    ? undefined
    : createSessionTitleServiceFromEnv({
        sessions: sessionManager,
        env: titleLlmEnv(),
        logger: (line) => console.warn(`[Stratix] ${line}`),
      });
  // ===== @会话引用（@since v3.49，task_107 / v3.2b-B8）=====
  //   互聊议题 / 任务指令里的 `@session_<id>` → 校验会话存在 → 读它的近期事件 → 拼注入块。
  //   读口与 manager 同源：会话摘要在 worldStore（会话域自己写的那份），
  //   事件在进程内事件日志（渲染侧的会话事件不落 SQLite —— 那两张表由 service 进程独占写，铁律 6）。
  //   远程模式不接（真相在 service 进程 —— 本地解析出来的会话是另一份，引用它等于引用错对象）。
  const sessionReferenceService = remote
    ? undefined
    : createSessionReferenceService({
        readSession: (sessionId) =>
          worldStore.getState().sessions?.find((item) => item.id === sessionId) ?? null,
        readSessionEvents: (sessionId, options) =>
          sessionEventLog.read.readSessionEvents(sessionId, options),
        logger: (line) => console.warn(`[Stratix] ${line}`),
      });
  if (characterDrawer && cliChat) {
    // 外部会话引用端口（@since v3.3，task_200 / N4b-1）：恢复种子与凭据写入都走它。
    // 拿不到面（非 Electron / 旧 preload）⇒ 不接端口 ⇒ chat-service 回落旧口径（读档案镜像）。
    const externalRefApi = sessionExternalRefApi();
    const externalSessionRefs = externalRefApi
      ? createSessionExternalRefPort(externalRefApi, {
          logger: (line) => console.warn(`[Stratix] ${line}`),
        })
      : undefined;
    const chatService = createChatService({
      view: characterDrawer,
      getState: () => worldStore.getState(),
      createTransport: createIpcChatTransportFactory(cliChat),
      // task_040：权重数值真相源在 core/progression（旧缺省 exp-config 已降为转发层），
      // 换注入件即接管 —— 本服务零改动（交接注记见 chat-service.ts 文件头）。
      expWeight: expWeightFor,
      persistSessionId: (characterId, sessionId) => {
        // 兼容镜像写入（@since v3.3，task_200 / N4b-1）：角色档案的 externalSessionId 字段
        //   仍照写（存档协调器顺着档案 diff 自动落 characters.external_session_id 列）——
        //   该列是**只读兼容镜像**（真相在 session_external_refs 表，见 ChatExternalSessionRefPort）。
        worldStore.setState((current) => {
          const index = current.characters.findIndex((c) => c.id === characterId);
          if (index < 0) return current;
          const existing = current.characters[index];
          if (existing.externalSessionId === sessionId) return current;
          const characters = [...current.characters];
          characters[index] = { ...existing, externalSessionId: sessionId };
          return { ...current, characters };
        });
      },
      // task_036：消息落库回调（fire-and-forget，失败只警告不阻断对话）。
      // task_053：换成包过话题缓存的同一个 persister（上方组装说明）。
      persistMessage: contextPersister.persist,
      provideContext: stratixContextSource,
      // task_200 / N4b-1：外部会话引用端口（读 = 联合匹配，写 = 落凭据）。
      //   拿不到面就不接（服务回落旧口径）⇒ 这里用条件展开而不是 undefined 字段。
      ...(externalSessionRefs ? { externalSessionRefs } : {}),
      // task_093：会话域 LITE 接线（character_chat）—— 首轮建会话、每轮末追加一条空 round 事件
      //   （只更新 lastEventAt / counters，消息本体仍在 chat_messages 表里，不重复落库）。
      //   远程模式不接（见上方 sessionManager 注释：本地不能再造一份真相）。
      sessions: remote ? undefined : sessionManager,
      // task_054：transport exit 异常旁路上报健康监测；离线拦截的轻提示口（warn tone）。
      onTransportError: transportHealthReport,
      notify: (text) => showToast(text, 'warn'),
    });
    const loadEarlierMessages = chatHistory?.loadEarlierMessages?.bind(chatHistory);
    // 二次注入 deps：换上带对话回调与历史加载的完整面（订阅在首次注入时已绑，handleState 是元素方法，不受影响）。
    characterDrawer.deps = {
      subscribe: (handler) => adapter.subscribe(handler),
      onSend: (characterId, text) => {
        void chatService.send(characterId, text);
      },
      onStop: (characterId) => chatService.stop(characterId),
      onRetry: (characterId) => {
        void chatService.retry(characterId);
      },
      // task_036：按角色读最近 50 条（库行 → 抽屉消息输入的翻译也在这里）；
      // 读失败降级为空历史（抽屉 requestHistory 只管回填，不重试）。
      loadHistory: chatHistory
        ? (characterId) =>
            chatHistory
              .loadMessages(characterId, CHAT_HISTORY_LOAD_LIMIT)
              .then((result) => (result.ok && result.messages ? result.messages.map(chatHistoryEntryToDrawerInput) : []))
        : undefined,
      historyPageSize: CHAT_HISTORY_LOAD_LIMIT,
      loadEarlierHistory: loadEarlierMessages
        ? (characterId, beforeId, limit) => {
            const cursor = Number(beforeId);
            if (!Number.isSafeInteger(cursor) || cursor <= 0) {
              return Promise.reject(new Error('bad history cursor'));
            }
            return loadEarlierMessages(characterId, cursor, limit).then((result) => {
              if (!result.ok || !result.messages) throw new Error(result.error ?? 'history load failed');
              return result.messages.map(chatHistoryEntryToDrawerInput);
            });
          }
        : undefined,
    };

    // 互聊编排（task_052）：与 035 同一套对接面（transport 工厂 / 落库回调 / 经验权重），
    // 视图口走组件的互聊扩展面（联合会话 + 流式归属钉死）。会话回执与普通聊天共用
    // externalSessionId 字段（后写覆盖，都是审计回执 —— 两边文件头已注明口径）。
    const agentChatService = createAgentChatService({
      view: characterDrawer,
      getState: () => worldStore.getState(),
      createTransport: createIpcChatTransportFactory(cliChat),
      persistSessionId: (characterId, sessionId) => {
        worldStore.setState((current) => {
          const index = current.characters.findIndex((c) => c.id === characterId);
          if (index < 0) return current;
          const existing = current.characters[index];
          if (existing.externalSessionId === sessionId) return current;
          const characters = [...current.characters];
          characters[index] = { ...existing, externalSessionId: sessionId };
          return { ...current, characters };
        });
      },
      persistMessage: contextPersister.persist,
      provideContext: stratixContextSource,
      expWeight: expWeightFor,
      // task_090：互聊回合超时可配 —— 环境变量 STRATIX_PEER_TURN_TIMEOUT_MS 覆盖缺省 120s
      //（原始串读法见 dev-flags.ts，解析 + 钳位见 agent-chat-service 的 resolvePeerTurnTimeoutMs）。
      timeoutMs: resolvePeerTurnTimeoutMs(peerTurnTimeoutRaw()),
      // task_054：互聊回合的 exit 异常同样上报健康审计（与 chat / task 同一端口）。
      onTransportError: transportHealthReport,
      // task_094：互聊接入会话域（kind=peer_chat）—— 开场建会话 + 全量事件落库 +
      //   中断显式化（修「超时即丢」）。远程模式不接（见上方 sessionManager 注释）。
      sessions: remote ? undefined : sessionManager,
      // task_104：自动起名（异步旁路）—— 开场后按素材起名，写回走会话域的 manager.updateTitle。
      ...(sessionTitleService ? { titles: sessionTitleService } : {}),
      // task_107：@会话引用解析器 —— 议题里的 `@session_<id>` → 校验 + 读事件 + 拼注入块。
      ...(sessionReferenceService ? { references: sessionReferenceService } : {}),
    });
    // task_101：登记到引用位（`session.resume` 命令的落点，见上方声明处的说明）。
    peerChatService = agentChatService;
    // 三次注入 deps：互聊入口（表单开始 / 停止钮 / 插话框 → agent-chat-service）。
    characterDrawer.deps = {
      ...characterDrawer.deps,
      onPeerChatStart: (aId, bId, topic, rounds) => {
        void agentChatService.start(aId, bId, topic, rounds);
      },
      onPeerChatStop: () => {
        agentChatService.stop();
      },
      onPeerInterject: (text) => {
        agentChatService.interject(text);
      },
    };
  }

  // ===== 任务轻提示（@since v3.18，task_039）=====
  // toast 宿主是跨面板的顶层反馈面：fixed 定位不占布局，挂上即可；show 由下方 task-report
  // 回调驱动（hud 组件只被驱动、零订阅，与抽屉流式方法同一装配口径）。无 Electron 时挂着也无妨（没人调它）。
  const { element: toastHost, unmount: unmountToastHost } = mountToastHost(hudRoot);
  // task_054：回填上方占位的 toast 闭包（chat 离线拦截提示从此生效）。
  showToast = (text, tone) => {
    toastHost.show(text, tone);
  };

  // ===== 建档向导入口（@since v3.9，task_148）=====
  // 「去新建角色」的**唯一**通路：既有首启向导（core/character 的建档口径在向导里）。
  // why 前向声明：新建任务对话框（死按钮的出口）与战场空态（空态出口）都挂得比向导早，
  //   但它们指向的是**同一条路** —— 一处口径，别写两份。
  // @since v3.3（task_226）：这个兜底（向导还没建好时的占位）不再是死胡同 ——
  //   角色中心 0 角色时也有「＋ 新建角色」入口（设计文档 §3.B）。
  let openCharacterWizard: () => void = (): void => {
    adapter.dispatch({ type: 'ui.navigate', screen: 'character' });
  };

  // ===== 新建任务对话框（@since v3.6，task_112）=====
  // 底栏「新建任务」→ 命令面板发 NEW_TASK_OPEN_EVENT（标题在 detail 里）→ 这里开对话框。
  // 与「打开聊天」同一装配口径：hud 发事件，组合根开面板（面板本体不认 core/bus，只认注入的接口）。
  // 依赖三件套：dispatch（同一个 adapter）/ subscribe（读 WorldState）/ notify（toast 轻提示）。
  //
  // @since v3.9（task_148）「去新建角色」出口：0 角色时「派发」是死按钮 —— 对话框把它禁用，
  //   并给一条「去新建角色」的路。这条路必须指向**既有建档向导**（与战场空态的「新建角色」同一条），
  //   所以这里用一个前向闭包：向导在下面才创建，但对话框挂得更早。
  const { element: newTaskDialog, unmount: unmountNewTaskDialog } = mountNewTaskDialog(
    {
      dispatch: (command) => adapter.dispatch(command),
      subscribe: (handler) => adapter.subscribe(handler),
      notify: (text, tone) => toastHost.show(text, tone),
      // task_099（R1/R4）：对话框是全屏弹窗 → 开着时四角常驻件降对比 + 禁点，ESC 统一关闭。
      occlusion: occlusionController,
      // task_148：死按钮的出口 —— 点「去新建角色」真的能走到建档向导。
      onCreateCharacter: () => openCharacterWizard(),
    },
    hudRoot
  );
  const { element: battlefieldTaskDialog, unmount: unmountBattlefieldTaskDialog } = mountBattlefieldTaskDialog(
    {
      dispatch: (command) => adapter.dispatch(command),
      subscribe: (handler) => adapter.subscribe(handler),
      occlusion: occlusionController,
    },
    hudSide,
  );
  const { unmount: unmountBattlefieldDispatchDialog } = mountBattlefieldDispatchDialog(
    {
      dispatch: (command) => adapter.dispatch(command),
      subscribe: (handler) => adapter.subscribe(handler),
      occlusion: occlusionController,
    },
    hudSide,
  );
  const stopBattlefieldTaskEvents = onWorldEvent((event) => {
    if (event.type === 'task.retry.requested') battlefieldTaskDialog.openRetry(event.task);
    else if (event.type === 'task.retry.succeeded') battlefieldTaskDialog.completeRetry(event.result);
    else if (event.type === 'task.retry.failed') battlefieldTaskDialog.failRetry(event.taskId, event.message);
  });
  const onNewTaskOpen = (event: Event): void => {
    const title = (event as CustomEvent<{ title?: string }>).detail?.title ?? '';
    newTaskDialog.open({ title });
  };
  // 监听挂在 **#hud-side**（不是 #hud-root）：⌘K 面板（@since v3.9，task_150）挂在 hud-side，
  //   它发的 NEW_TASK_OPEN_EVENT 冒不到 hud-root（两者是兄弟）。hud-side 是 hud-root 的父级 ——
  //   底栏命令面板（住在 hud-root 里）发的事件照样冒上来（同一份通路，一个监听器）。
  hudSide.addEventListener(NEW_TASK_OPEN_EVENT, onNewTaskOpen);

  // ===== 恢复在线轻提示（@since v3.30，task_054）=====
  // agent.online（health-monitor 防抖判定恢复）→ toast「XX 已恢复在线」（成功 tone：
  // 它又能干活了是好消息，与掉线的灰显冷色相反）。kind 级文案：同 kind 可绑多个角色，
  // 事件不携角色名单（不雪球），显示名用 CLI 显示名（与引导屏同一词表）。
  // 掉线不 toast：灰显 + 徽标已是持久可见态（toast 是瞬时面，重复提醒只会脱敏）。
  const stopHealthToast = onWorldEvent((event) => {
    if (event.type !== 'agent.online') return;
    toastHost.show(`「${agentKindLabel(event.kind)}」已恢复在线`, 'success');
  });

  // ===== 升级轻提示（@since v3.20，task_041）=====
  // level.up（progression-service 广播，task_040）→ toast「XX 升到 Lv.X！解锁新外观部件」。
  // 「跨没跨过解锁门槛」的裁决在 appearance-unlock-catalog 的纯函数（门槛数据在 core/progression），
  // 这里只查角色名 + 拼装（组合根只接线，与 task-report 的 toast 同一装配口径）。
  // 角色查不到（极端时序：角色已删但事件在飞）→ 跳过（不猜名字）。
  const stopLevelUpToast = onWorldEvent((event) => {
    if (event.type !== 'level.up') return;
    const character = worldStore.getState().characters.find((c) => c.id === event.characterId);
    if (!character) return;
    toastHost.show(levelUpToastText(character.name, event.fromLevel, event.toLevel), 'success');
  });

  // ===== 审批门轻提示（@since v3.25，task_049）=====
  // task.awaiting_approval → toast「XX 请求批准任务计划」：挂起是不限时的被动等待，
  // 用户可能根本没盯着战场 —— toast 是拉人来的那一声（notice 面板太安静，038 的先例同款取舍）。
  // 审批入口本体在 agent-panel 的审批卡（049 的 UI 面）；角色查不到（极端时序）→ 跳过（不猜名字）。
  // tone 用 warn：黄色问号与战场 ? 浮标（srf-warn）同一族 —— 「有事等你裁决」而不是「出事了」。
  const stopAwaitingToast = onWorldEvent((event) => {
    if (event.type !== 'task.awaiting_approval') return;
    const character = worldStore.getState().characters.find((c) => c.id === event.task.characterId);
    if (!character) return;
    toastHost.show(`「${character.name}」请求批准任务计划`, 'warn');
  });

  // ===== 流水线整线轻提示（@since v3.27，task_051）=====
  // pipeline.completed / pipeline.failed（pipeline-service 广播）→ toast：整线跑完或断链的
  // 那一声（站态细节在 agent-panel 的流水线卡片，这里只报终态 —— 与 level.up 同一装配口径）。
  // tone：completed = success；failed = error（断链是真故障，与任务失败的 toast 同族）。
  const stopPipelineToast = onWorldEvent((event) => {
    if (event.type === 'pipeline.completed') {
      toastHost.show(`流水线「${event.pipelineName}」已完成`, 'success');
      return;
    }
    if (event.type === 'pipeline.failed') {
      toastHost.show(`流水线「${event.pipelineName}」中断：${event.reason}`, 'danger');
    }
  });

  // ===== 音效反馈（@since v3.36，task_060）=====
  // 与 toast 同一装配口径：hud 侧服务只暴露 play(key)（开关 / 节流 / 懒建 AudioContext /
  // 自动播放策略容错全在服务内部），组合根订阅总线接线 —— 事件→key 的映射表是
  // sfx-service 的纯函数 sfxKeyForEvent（≤5 种，exp.gained 刻意不配音：太频繁）。
  // 设置屏的「音效」行（总开关 + 音量）直接写 localStorage，服务每次播放现读 ——
  // 这里无需（也无法）向服务转发设置变更。
  const sfx = createSfxService();
  const stopSfxFeed = onWorldEvent((event) => {
    // task.completed / task.failed 的播报权移交 task_083 的演示声音包（DEMO-PLAN §10 的
    // 完成音与报错音）—— 同一动作只响一声，两处都播会叠成噪音。
    if (event.type === 'task.completed' || event.type === 'task.failed') return;
    const key = sfxKeyForEvent(event);
    if (key !== null) sfx.play(key);
  });

  // ===== 演示声音包（@since v3.3，task_083 建 / task_087 升级）=====
  // 五音（选中 ack / 派活哒 / 完成 / 报错低鸣 / 里程碑琶音）优先回放 public/sfx/ 的真实音源，
  //   取不到则回退 WebAudio 合成（DEMO-PLAN §10）。合成参数在唯一事实源 SOUND_METRICS。
  // 事件来源三条：world 的 fx.sound cue（task_077 预留的钩子：选中 / 派活）、
  //   core 的 task.completed（完成音 + 每满 N 个换里程碑复合音，计数口径与 HUD 里程碑大字同源）、
  //   core 的 task.failed（报错低鸣）。
  // 组合根接线：引擎只暴露 handleEvent（hud 侧零总线依赖），订阅与释放都归这里。
  // 音频根 URL：相对入口深度算出（file:// 正式包下绝对路径 '/sfx' 会落到文件系统根）。
  const soundEngine = createSoundEngine({
    sfxBaseUrl: sfxBaseUrl(document.baseURI, ENTRY_PATH_DEPTH),
  });
  const stopSoundFeed = onWorldEvent((event) => {
    soundEngine.handleEvent(event);
  });

  // ===== 事件跑马灯 + 里程碑大字（@since v3.3，task_080）=====
  // 左下角最近 5 条事件流（图标 + 短句 + 相对时间，分级配色）+ 每 10 个完成任务一次的
  // 屏幕中央金色大字 + 一记小震（DEMO-PLAN §6）。
  // 数据流（组件只认注入口，hud 零 import world）：core 总线的 world 通道
  //   （task.queued 派活 / task.completed 完成 / task.failed 报错）→ 组合根查 WorldState
  //   拿角色名与任务短标题 → 翻译成条目喂 marquee.push；文案模板与分级配色在
  //   marquee-catalog（纯逻辑，单测直打）。
  // 里程碑的镜头震动走 HudCommand camera.shake（core 钳制 → world 通道 → 场景相机）——
  //   HUD 绝不直接调 world（铁律），与 camera.center 同一两段式。
  const { element: marquee, unmount: unmountMarquee } = mountMarquee(hudRoot, {
    // 条目点击 → focus.unit（HUD → core → world 通道；world 侧消费在 task_092）。
    // 派发经 adapter（hud 唯一的总线出口），组件自己不碰总线 —— 铁律。
    dispatch: (command) => adapter.dispatch(command),
  });
  // 跑马灯引用位回填（task_082）：回放重演的事件要进同一条跑马灯。
  marqueeEl = marquee;
  const { element: milestone, unmount: unmountMilestone } = mountMilestone(hudRoot, {
    dispatch: (command) => adapter.dispatch(command),
  });
  // 演示模式强制开启（§8）：演示模式一开，跑马灯与里程碑大字无条件可见 —— 本地记忆口径被覆盖。
  const syncMarqueeDemoMode = (): void => {
    const forced = demoMode.enabled;
    marquee.setForced(forced);
    milestone.setForced(forced);
  };
  syncMarqueeDemoMode();
  const stopMarqueeDemoMode = demoMode.subscribe(syncMarqueeDemoMode);
  /** 事件 → 跑马灯上下文（角色名 + 任务短标题）；非任务事件返回 null。 */
  const marqueeContextFor = (event: WorldEvent): MarqueeEventContext | null => {
    if (
      event.type !== 'task.queued' &&
      event.type !== 'task.completed' &&
      event.type !== 'task.failed'
    ) {
      return null;
    }
    const state = worldStore.getState();
    const character = state.characters.find((c) => c.id === event.task.characterId);
    return {
      // 角色查不到（极端时序：角色已删但事件在飞）→ 留空，模板走兜底句式（不猜名字）。
      characterName: character?.name ?? null,
      taskTitle: resolveTaskTitle(event.task, state.missions ?? []),
      // Z2 事件轨（@since v3.4，task_091）：详情行用完整标题（短标题放不下）；
      // 关联单位 id 供「点击条目 → focus.unit」用（查不到就是 null —— 那条不可点）。
      taskTitleFull: resolveTaskTitleFull(event.task, state.missions ?? []),
      unitId: resolveUnitIdForTask(state.units ?? [], event.task),
    };
  };
  const stopMarqueeFeed = onWorldEvent((event) => {
    const context = marqueeContextFor(event);
    if (context) {
      const entry = marqueeEntryForEvent(event, context, Date.now());
      if (entry) marquee.push(entry);
    }
    if (event.type === 'task.completed') {
      // 里程碑判定在组件内（它自己计数）：到 10 的整数倍就甩大字 + 震一下。
      const hit = milestone.noteCompleted();
      if (hit !== null) {
        marquee.push({
          kind: 'milestone',
          icon: MARQUEE_ICONS.milestone,
          text: milestoneEntryText(hit),
          at: Date.now(),
        });
      }
    }
  });

  // ===== 屏幕空间特效（@since v3.3，task_086）=====
  // 横向扫描光带 + 报错红光晕：这两个效果**从战场可缩放层迁到 HUD 屏幕空间** ——
  //   迁前它们画在 world 画布里，镜头一缩放就跟着变形（用户验收意见）。
  //   迁后是 fixed 定位的整屏覆盖层：缩放 / 平移镜头时纹丝不动。
  // 挂 #hud-side 而不是 #hud-root（与 task_084 逮到的坑同一口径）：主屏每次重绘都
  //   `host.innerHTML = ...` 重写 #hud-root —— 挂里面的覆盖层当场被抹掉。
  // 数据流（组件只被驱动，hud 零 import world）：core 总线的 world 通道 task.failed →
  //   组合根现读 WorldState.directorEnabled（导演模式开没开，core 是唯一真相）→
  //   判定口径在 screen-fx-catalog 的 errorGlowTrigger（纯逻辑，单测直打）→ errorGlow.pulse()。
  const { unmount: unmountScanBand } = mountScanBand(hudSide);
  const { element: errorGlow, unmount: unmountErrorGlow } = mountErrorGlow(hudSide);
  const stopErrorGlowFeed = onWorldEvent((event) => {
    const directorEnabled = worldStore.getState().directorEnabled === true;
    if (errorGlowTrigger(event, directorEnabled)) errorGlow.pulse();
  });

  // ===== 角色形象烘焙（@since v3.3，task_195 / CP-01）=====
  // 部件合成**一张整精灵图** + atlas 元数据，落用户本地缓存（Electron 的 userData 侧）。
  // 纯浏览器 dev 没有 userData → 没有存取口 → 全程降级（不烘焙、运行时直合成，行为与今天一致）。
  // 铁则：与特效烘焙链互不引用（DESIGN §0「两条烘焙管线禁止互卷」）。
  const characterBakeStore = (() => {
    const api = characterBakeIpcApi();
    return api ? createIpcCharacterBakeStore(api) : null;
  })();
  const characterBakes = createCharacterBakeService({
    registry: appearanceRegistry,
    composer: appearanceComposer,
    createCanvas: appearanceEnv.createCanvas,
    createImage: appearanceEnv.createImage,
    store: characterBakeStore,
    // 烘焙失败对用户是静默的（DESIGN §2.2 纪律 2），内部日志是唯一的事后线索 ——
    // 日志形态与 app 侧其它服务一致（组合根注入 logger，见 sessionReferenceService）。
    logger: (line) => console.warn(line),
  });

  // ===== 战场单位的形象（@since v3.10，task_029）=====
  // 单位带 appearance 时，战场用合成好的 LPC 精灵表当身体（走路动画）。
  // 合成要 DOM（canvas / Image），world 层零 DOM —— 故实现在 app 层，world 只认端口。
  // @since v3.8（task_140）追加**兜底长相**：角色没自带外观（老档案 / 没绑 agent 种类）时，
  //   按 agent 种类取品牌预设、取不到就随机合成（见 world/appearance/character-look.ts）——
  //   裁决要查角色名册（app 层才知道），故注入回调而不是让 world 自己猜。
  // @since v3.3（task_195）**运行时优先读烘焙缓存图**：有缓存图就裁它，没有才现合成。
  const unitSpriteSource = createUnitSpriteSource({
    registry: appearanceRegistry,
    composer: appearanceComposer,
    createCanvas: appearanceEnv.createCanvas,
    loadCachedSheet: (characterId: string, appearance: CharacterAppearance) =>
      characterBakes.loadCachedSheet(characterId, appearance),
    resolveAppearance: (characterId: string) => {
      const character = worldStore.getState().characters.find((item) => item.id === characterId);
      if (!character) return null;
      return resolveCharacterLook(
        {
          id: character.id,
          appearance: character.appearance ?? null,
          agentKind: character.agentKind ?? null,
        },
        { registry: appearanceRegistry }
      );
    },
  });

  // ===== 角色烘焙的两个触发点（@since v3.3，task_195 / CP-01）=====
  // ① 首次导入 Agent 并选择皮肤 → core 收 'character.create'（带 appearance）→ 落库 → 状态广播；
  // ② 更改皮肤 → core 收 'character.appearance.update' → 落库 → 状态广播。
  // 两处都收敛到「角色档案里的 appearance 变了」这一件事上，故挂**状态广播**这一处即可。
  // why 不挂命令：'character.create' 命令里**还没有角色 id**（id 是 core 建档时生成的），
  //   而缓存键的第一要素就是 agent 标识 —— 挂状态广播，两处拿到的都是已建档角色的同一个 id。
  // 订阅放在 runtime 启动之前：总线不回放历史，早订阅才接得住第一帧广播。
  const stopCharacterBakeWatch = onState((state) => {
    characterBakes.syncCharacters(state.characters);
  });

  // ===== 首启向导覆盖层（@since v3.9，task_026）=====
  // 判定：还没有角色 且 探到 ≥1 个已装 agent（开发期 STRATIX_ONBOARDING_FORCE=1 每次都触发）。
  // 走完向导 → 角色落库 → 同一次广播里多出该角色的战场单位（core/character/unit-projection.ts）。
  const onboarding = createOnboardingHost({
    deps: adapter,
    host: onboardingHost,
    appearance: appearancePreview,
    customAgents: customAgentsIpcPort(),
    copilotAgents,
    // G4 三入口收敛（task_1797523673479_7）：首启/建档向导的建队链套一层**事实源对齐** ——
    //   队形角色位词表与护栏数值取共用事实源（team-preview-service 导出的
    //   TEAM_ROLE_FACTS / TEAM_GUARDRAIL_FACTS），计划回来对不上就当场拒（护栏不上线）。
    //   why 在接线层做：名册内执行链的生成器（app/services/team-plan.ts）是写域外的文件，
    //   本单改不了；但「(c) 与 (a)(b) 共用一份口径」这件事可以在接线层钉住。
    //   自循环照旧：execute 面原样透传，不动评估-优化自循环的触发。
    teamPlans: createAlignedTeamPlanPort(createTeamPlanClient({ baseUrl: serviceBaseUrl })),
    taskBoard,
    force: isOnboardingForced(),
    onComplete: (detail) => {
      // task_154：建档完成 = 「单位上场」的那一声轻提示 ——
      //   用户反馈「不知道如何添加 agent」，那就让**加完当场看得见结果**：
      //   角色落库 → core 同一次广播里投影出战场单位（task_153 已通）→ 这里报一声「已上场」。
      //   why 用 toast 不用别的面：toast 是跨面板的顶层反馈面，且浮在弹窗之上（刻度表 toast=55 > modal=50）。
      const names = detail.created.map((c) => c.name).filter((n) => n.length > 0);
      // @since v3.3（task_227 · CC-02，设计文档 §3.C3）：**归属可见** ——
      //   项目实例里建的角色归默认沙盒（character.create 不带 instanceId），不说明的话
      //   用户重载项目会发现角色"没了"。归属由向导屏算好带出来（它才知道当前副本）。
      const ownershipNote = detail.ownership?.toastNote ?? '';
      const suffix = ownershipNote ? `（${ownershipNote}）` : '';
      toastHost.show(
        names.length > 0 ? `「${names.join('、')}」已上场${suffix}` : `新角色已上场${suffix}`,
        'success'
      );
      // 引导走完落在角色屏：用户第一眼看到自己刚建的角色（而不是空荡荡的主屏）。
      // why 排到微任务里：向导屏在完成事件之后还会派发 ui.navigate('main')，
      //   同步跳转会被它盖掉 —— 微任务保证最终停在角色屏。
      queueMicrotask(() => {
        adapter.dispatch({ type: 'ui.navigate', screen: 'character' });
      });
    },
  });

  // ===== 向导扫描步的「重新扫描」（@since v3.3，task_227 · CC-02）=====
  // 向导屏 0 可建档时的空态给三个动作，其中「重新扫描」= **重派既有 detection 命令**。
  // why 在组合根接：检测跑在主进程（Node 侧才有 child_process），HUD 不许直接摸 IPC（分层铁律），
  //   core 契约里也没有对应的 HudCommand（不许为此改契约）—— 与战场空态 / 角色中心同款口径：
  //   HUD 派 DOM 事件，组合根接线。
  // 无 Electron（纯 vite / jest）时没有那条探测口 → 如实说"本环境没有检测能力"，不给死按钮。
  onboardingHost.addEventListener(ONBOARDING_RESCAN_EVENT, () => {
    const probe = detectionApi?.probe;
    if (!probe) {
      toastHost.show('当前环境没有本机 CLI 检测能力（Electron 客户端才有）—— 装好 CLI 后再重新扫描', 'warn');
      return;
    }
    void probe().catch(() => {
      toastHost.show('重新扫描失败：探测进程没能跑起来', 'warn');
    });
  });

  // 向导建好了 → 把「去新建角色」的出口指向**真正的**建档向导（task_148）。
  openCharacterWizard = (): void => {
    // @since v3.10（task_154）：force = 用户**主动**要建档（顶栏「+ 角色」/ 空态 CTA / ⌘K）——
    //   忽略"已经有角色了"这道首启门槛（建第 2 个角色同样要向导）。
    //   why 不 force 的话：只要建过一个角色，reopen 就永远挂不上向导 → 顶栏按钮成了死路
    //   （用户原话「不知道如何添加 agent」正是这么来的）。
    //
    // @since v3.3（task_226，设计文档 docs/DESIGN-character-creation.md §3.A）：force 下**向导总是挂上**
    //   （reopen 不再要求探到可建档的 agent）—— 扫描中 / 0 结果由向导的扫描步自己呈现。
    //   why 删掉「挂不起就 navigate('character')」兜底：那正好把用户退进 0 角色时的角色中心死胡同
    //   （CC-B1，本单同时补上该屏的建角色出口）；入口一次定生死也是扫描竞态的温床。
    onboarding.reopen({ force: true });
  };

  // ===== 角色中心「＋ 新建角色」（@since v3.3，task_226）=====
  // 角色中心（子屏）顶栏常驻钮 + 空态 CTA 派 `strat-character-create`（冒泡 + composed）→ 这里接成
  //   与战场空态 / 主屏顶栏**同一条路**（openCharacterWizard）：一处口径，入口永远可达。
  const onCharacterCreate = (): void => {
    openCharacterWizard();
  };
  hudRoot.addEventListener(CHARACTER_CREATE_EVENT, onCharacterCreate);

  // ===== 战场空态覆盖层（@since v3.8，task_136）=====
  // 0 单位 → 亮出「战场待命中」；建了角色（core 投影出单位）→ 消失；删了 → 回来。
  // 两个动作都走**既有能力**：新建角色 = 既有首启向导（建档正路）；打开命令行 = 既有命令面板输入框。
  // ★ task_237：远程模式加一道**可信闸** —— 「尚未收到可信快照」≠「战场是空的」。
  //   此前这一层无条件读世界态，于是首帧没到 / 断线时它照样喊「战场待命中」：
  //   用户看到的是「可信的空世界」，而真相是**客户端还没拿到世界**（假空世界）。
  //   现在只有当前可信（live）才把世界态交给它；不可信期间由顶栏下方的状态条说明实情。
  const { unmount: unmountBattlefieldEmpty } = mountBattlefieldEmpty(hudRoot, {
    subscribe: (handler) => {
      const unsubscribe = adapter.subscribe((state) => {
        if (remote && remote.getStatus() !== 'live') return;
        handler(state);
      });
      // 转为可信的那一刻（首帧到达 / 重连恢复）补推一次当前态 ——
      //   否则空态层要等下一次世界态变更才更新（首帧那次变更已经在闸门外了）。
      const unsubscribeStatus = remote?.subscribeStatus((status) => {
        if (status !== 'live') return;
        handler(worldStore.getState());
      });
      return () => {
        unsubscribe();
        unsubscribeStatus?.();
      };
    },
    onCreateCharacter: () => {
      // 向导是「新建角色」的正路（core/character 的建档口径在向导里）。
      // @since v3.9（task_148）：与新建任务对话框的死按钮出口**同一条路**（一处口径）。
      openCharacterWizard();
    },
    onOpenCommand: () => {
      // 命令行输入框在命令面板的 shadow 里（主屏自己装的 strip 形态）—— 这里只做一次聚焦。
      const panel = hudRoot.querySelector('strat-command-panel') as
        | (HTMLElement & { shadowRoot?: ShadowRoot | null })
        | null;
      const input = panel?.shadowRoot?.querySelector('[data-role="query"]') as HTMLInputElement | null;
      input?.focus();
    },
  });

  // ===== 轻引导三步（@since v3.8，task_139）=====
  // 首开指路：命令行 → 建角色 → 看态势。走完 / 跳过都写一次性标记（组件自己管）。
  // why 要等首启向导（重流程那套）走完再上：两层都是全屏覆盖，叠着会互相挡 ——
  //   向导在时轮询等它消失，最多等 15 秒（超时也上，别让引导永远等不到）。
  //
  // ★ 一次性标记的真相源 = 后端偏好（@since task_212_02；service 的 dataDir，走 task_212_01 的端口）：
  //   换端口 / 换浏览器 / 清缓存不再重弹；老用户（有历史任务）不自动弹；设置屏可「重看」。
  //   · 后端读得到 ⇒ 按后端说的办（判定是纯函数 onboarding-tour-launch.ts，这里只接线）：
  //       已走过 → setDone；老用户 → 落 true + setDone；旧 localStorage 标记 → 一次性搬上后端；
  //       真·新用户 → start。
  //   · 后端读不到（离线 / 非 service 拓扑 / 请求失败 / 超时）⇒ **整条链**退回旧的 localStorage
  //     口径：弹不弹按组件自己的 isDone()，收场也写 localStorage —— 与 task_139 的行为逐字一致，
  //     且绝不因为等后端而让引导不出现（等后端有 3 秒上限）。
  //   分支怎么走全在 onboarding-tour-launch.ts（launchOnboardingTour，可脱离 DOM 测试）；这里只接端口。
  const TOUR_BACKEND_TIMEOUT_MS = 3000;
  const tourPort: BackendPreferencesPort = backendPreferences;
  const loadTourState = tourPort.getOnboarding?.bind(tourPort);
  const saveTourState = tourPort.setOnboardingDone?.bind(tourPort);
  // 端口在 ⇒ 两件事：① 给编排的读口 / 写口；② 给组件的后端窄口（load / save 包一层 async ——
  //   端口同步抛错也变成 rejection，不把异常**同步**抛进组件）。端口缺席 ⇒ 两处都不给（非 service 拓扑）。
  const tourLoad = loadTourState ? async () => loadTourState() : undefined;
  const tourSave = saveTourState ? async (done: boolean) => saveTourState(done) : undefined;
  const tourBackend: OnboardingTourBackend | undefined =
    tourLoad && tourSave ? { load: tourLoad, save: tourSave } : undefined;
  const tourElement = mountOnboardingTour(hudRoot, {
    steps: ONBOARDING_TOUR_STEPS,
    backend: tourBackend,
  });
  tour = tourElement;
  // 旧 localStorage 标记是否为 '1'（读不到按 false —— 与组件的 isDone() 同一判据）。
  const legacyTourDone = (): boolean => {
    try { return globalThis.localStorage?.getItem(ONBOARDING_TOUR_DONE_KEY) === '1'; } catch { return false; }
  };
  // 已卸载：启动判定是异步的（等后端 ≤3 秒），卸载后迟到的判定不再碰组件。
  let tourDisposed = false;
  /** 轮询到点后的启动：把端口 / 旧键读写 / 组件本体交给编排（分支在 launchOnboardingTour）。 */
  const launchTour = (): Promise<TourLaunchOutcome> => launchOnboardingTour({
    ...(tourLoad && tourSave ? { load: tourLoad, save: tourSave } : {}),
    legacyDone: legacyTourDone,
    // 搬成功了才清旧键；清不掉不影响后端真相（下次仍按后端说的办）。
    clearLegacy: () => {
      try { globalThis.localStorage?.removeItem(ONBOARDING_TOUR_DONE_KEY); } catch { /* 见上。 */ }
    },
    tour: tourElement,
    isDisposed: () => tourDisposed,
  }, TOUR_BACKEND_TIMEOUT_MS);
  let tourWaitTicks = 0;
  let tourTimer: number | null = window.setTimeout(function waitForWizard(): void {
    tourTimer = null;
    if (document.querySelector('strat-onboarding-screen') && tourWaitTicks < 30) {
      tourWaitTicks += 1;
      tourTimer = window.setTimeout(waitForWizard, 500);
      return;
    }
    void launchTour();
  }, 800);

  // ===== 启动恢复（@since v3.12，task_033）=====
  // 读档必须先于 Phaser 创建：站位种子要在 preBoot 前就绪，恢复的单位也要赶在
  // 首次 state 广播前进 store（否则场景先按网格落位、后到注入，同一单位出现两次落位事件）。
  // 非 Electron（纯 vite dev）或读档失败 → 空注入，行为与从前完全一致。
  const saveApi = gameSaveApi();
  const saveCoordinator = saveApi ? createGameSaveCoordinator({ api: saveApi }) : null;
  const injection: RestoreInjection = (await saveCoordinator?.restore()) ?? {
    characters: [],
    units: [],
    positionsByUnitId: new Map(),
  };
  if (injection.characters.length > 0 && !remote) {
    // ★ 远程模式（task_083）跳过读档**写入**：角色 / 单位由 service 的快照给出（本地 restore 只是
    //   Electron 自己那份 SQLite 的副本 —— 写进投影只会被下一份快照覆盖）。
    //   读档本身仍读：站位种子（positionsByUnitId）不在 WorldState 里（坐标不进状态面），
    //   战场落位只能靠它 —— 坐标同步是协议缺口，见 task_083.md 的契约缺口记录。
    worldStore.setState((current) => {
      // 单位去重合并：store 里理论上还没有单位（runtime 未启动、无人写过），
      // 但防御同一 id 重复投影 —— 真变了就是双单位，宁多一次过滤不出血。
      const existingIds = new Set(current.units.map((unit) => unit.id));
      const restoredUnits = injection.units.filter((unit) => !existingIds.has(unit.id));
      return {
        ...current,
        characters: [...injection.characters],
        units: [...current.units, ...restoredUnits],
      };
    });
  }

  // ===== 小地图（@since v3.33，task_057；@since 2026-12-08「忠实投影当前画布状态与视口」）=====
  // 数据流（组件只认注入口，hud 零 import world / app）：
  //   单位：core 的 WorldState.units（**与主画布同一份清单 + 同一套副本过滤口径**）
  //     + 位置真相（世界层 unit.position 事件累积表 minimapPositions —— 小地图与快捷键居中共用同一份）
  //     + 选择集（WorldState.selection）+ 任务相位（world 的 taskPhaseView，与主画布相位板同口径）；
  //   任务地块与建筑：BattlefieldScene 的 MapBoard 对账产物，经组合根发布口投影，
  //     主画布与小地图共用同一块参与布局的板；
  //   视口：camera.moved（相机位姿）+ 战场视口尺寸 → 世界坐标矩形；
  //     视口尺寸变了（窗口 resize / 面板开合）按同一份位姿重算 —— 位姿没变时 world 不重报 camera.moved；
  //   交互：组件发的 unit.select / camera.center 经 adapter.dispatch 走既有命令口（语义不变）。
  const { element: minimap, unmount: unmountMinimap } = mountMinimap(hudRoot, {
    dispatch: (command) => adapter.dispatch(command),
  });
  // task_239_02_01 R4：须在 Phaser 创建前订阅，初始全景补报才能立即收起窄屏工作面板。
  const stopRtsOverviewChrome = mountRtsOverviewChrome({
    root: document.documentElement,
    viewport: () => ({ width: battlefieldHost.clientWidth, height: battlefieldHost.clientHeight }),
    onWorldEvent,
  });
  // 站位种子灌进位置累积表（表本身在上方建 —— 小地图 / 快捷键居中都用它）。
  for (const [unitId, point] of injection.positionsByUnitId) minimapPositions.set(unitId, point);
  // 站位种子也给回放投影留一份（投影侧的手动摆位来源；口径见上方 replayManualPlacements 的注）。
  replayRestoredPositions = injection.positionsByUnitId;

  // 相机位姿（最近一次 camera.moved）：视口矩形 = 位姿 × 当前视口尺寸。
  //   why 记**位姿**而不是记矩形：窗口 resize / 面板开合时相机的位姿（中心 + 缩放）**不变**，
  //   但视口尺寸变了 —— 按旧尺寸算出来的框就偏了；位姿没变时 world 不会重报 camera.moved
  //   （camera-controller.syncViewport 只在位姿真变了才回调）⇒ 这里必须自己按新尺寸重算。
  let minimapCamera: CameraState | null = null;

  // 任务地块 / 建筑：**场景那块对账板的产物**（@since task_1797158869514_18，小地图共用主画布的 MapBoard）。
  //
  // ★ 为什么不再自建一块「镜像板」（此前 main-entry 自己 new MapBoard 喂同一份输入）：
  //   两块板吃同一份输入**各算一份布局** ⇒「区域占格」可能错位 ——
  //   占格（MapBoard.regionSlots / nextSlot）是**每块板自己的历史**：小地图那块板
  //   按引用相等跳过重算（见下方 syncMinimapScene 的旧闸门）、且在挂载时先对账过一轮，
  //   场景那块板则在**每次**状态广播时对账（桥接层 syncTasks）⇒ 两者的占格历史可能不同
  //   ⇒ 同一个区域落在不同地块格 ⇒ 小地图与主画布错位。
  //   现在只有**一块**板参与布局（BattlefieldScene 的 mapBoard）⇒ 这类错位从根上没了。
  //
  //   数据流：场景每次对账后把产物经「发布口」推过来（registry 注入，同 WORLD_STATE_READ_KEY 模式）；
  //   null = 场景复位 / 停场 ⇒ 几何失效（小地图不画地块与建筑 —— 与主画布同步失效）。
  let minimapBoardGeometry: MapBoardGeometry | null = null;

  /** 当前副本（scope 口径与桥接层同一条：scopeOf 归一后比）。 */
  const minimapScope = (state: WorldState): ProjectInstanceId => scopeOf(state.activeInstanceId);
  /** 当前副本的单位清单 —— 与主画布看到的是同一份（桥接层转发给场景的就是它）。 */
  const minimapUnitsInScope = (state: WorldState): UnitView[] => {
    const scope = minimapScope(state);
    return state.units.filter((unit) => scopeOf(unit.instanceId) === scope);
  };
  /** 当前副本的角色任务（编组任务同口径）。 */
  const minimapTasksInScope = (state: WorldState): CharacterTask[] => {
    const scope = minimapScope(state);
    return (state.tasks ?? []).filter((task) => scopeOf(task.instanceId) === scope);
  };
  // 注：当前副本的**编组任务**（= 区域）不再在这里过滤 ——
  //   区域几何由场景那块对账板给出（它的输入已按同一条 scope 口径在桥接层过滤过）。

  /** 战场视口尺寸（= 相机视口的屏幕尺寸）：优先读 Phaser 画布（scale.width/height 就是它），
   *  读不到就退回战场容器的 client 尺寸 —— 两处口径都是「相机看的那块屏幕有多大」。 */
  const battlefieldViewportSize = (): ViewportSize => {
    const canvas = battlefieldHost.querySelector('canvas');
    const width = canvas?.clientWidth || battlefieldHost.clientWidth;
    const height = canvas?.clientHeight || battlefieldHost.clientHeight;
    return { width, height };
  };

  /** 当前视口矩形（世界坐标）：位姿 × 视口尺寸。尺寸拿不到（隐藏 / 未布局）⇒ null
   *  （不猜默认值；尺寸回来后由 resize 观察器补上）。 */
  const minimapViewportRect = (): Bounds | null => {
    if (!minimapCamera) return null;
    const size = battlefieldViewportSize();
    if (!(size.width > 0) || !(size.height > 0)) return null;
    return viewportRect(minimapCamera, size);
  };

  /** 单位的任务相位（与主画布相位板同一口径 —— world 的 taskPhaseView，组合根注入）。 */
  const minimapPhaseOf = (
    unit: UnitView,
    tasks: readonly CharacterTask[]
  ): MinimapTaskPhase => {
    if (!unit.characterId) return 'none';
    return taskPhaseView(tasks, unit.characterId).phase;
  };

  /**
   * 重建小地图快照（**一帧一份**：单位 / 任务建筑 / 任务地块 / 视口全部来自同一次读取）。
   * why 合成一份：分次喂会画出「半帧」画面（框与点不在同一帧），谈不上忠实投影。
   */
  const syncMinimapScene = (): void => {
    const state = worldStore.getState();
    const units = minimapUnitsInScope(state);
    const tasks = minimapTasksInScope(state);

    // 位置表裁剪：只留**当前副本还在场**的单位。
    //   why 裁：这张表是事件累积的，离场的单位不收 ⇒ 只增不减（perf：数据不许无限增长）；
    //   why 安全：主画布的单位清单就是这一份（桥接层按同一条 scope 口径转发）——
    //   单位不在场 ⇒ 主画布上也没有它 ⇒ 小地图不留它的位置。
    const liveUnitIds = new Set(units.map((unit) => unit.id));
    for (const unitId of Array.from(minimapPositions.keys())) {
      if (!liveUnitIds.has(unitId)) minimapPositions.delete(unitId);
    }

    // 任务地块 / 建筑：读**场景那块对账板**最近一次对账的产物（同一块板 ⇒ 与主画布严丝合缝）。
    //   null = 还没对账 / 场景复位或停场 ⇒ 几何失效 ⇒ 不画地块与建筑（与主画布同步失效）。
    const geometry = minimapBoardGeometry;

    minimap.setScene({
      units: projectMinimapUnits({
        units,
        positions: minimapPositions,
        selection: state.selection,
        phaseOf: (unit) => minimapPhaseOf(unit, tasks),
      }),
      regions: geometry ? geometry.regions : [],
      buildings: geometry
        ? geometry.facilities.map((facility) => ({
            id: facility.id,
            x: facility.x,
            y: facility.y,
            size: BUILDING_SIZE,
          }))
        : [],
      viewport: minimapViewportRect(),
    });
  };

  /**
   * 对账板几何的**发布口**（组合根 ⇄ 战场）：场景每次对账后把产物推过来。
   *
   * why 要推送而不是顺带读：组合根订阅状态通道的时机**早于**场景桥接层（场景是 Phaser
   *   起来后才建的）⇒ 状态广播里组合根先跑、场景后跑 ⇒ 顺带读会拿到**上一帧**的几何
   *   （小地图慢一拍 = 半帧画面）。场景推过来 ⇒ 几何一变小地图立刻重画。
   * why 推完要重画一帧：几何变了 ⇒ 快照的其余部分（单位 / 视口）也一并重取 ⇒ 一帧一份。
   */
  const mapBoardGeometryPort: MapBoardGeometryPort = {
    publish: (geometry) => {
      minimapBoardGeometry = geometry;
      syncMinimapScene();
    },
  };

  const stopMinimapWorldFeed = onWorldEvent((event) => {
    if (event.type === 'unit.position') {
      // 位置真相在世界层（core 契约里没有坐标）—— 这是坐标出世界层的唯一通道。
      minimapPositions.set(event.unitId, { x: event.x, y: event.y });
      syncMinimapScene();
      return;
    }
    if (event.type === 'camera.moved') {
      minimapCamera = { center: event.center, zoom: event.zoom };
      syncMinimapScene();
      return;
    }
    if (event.type === 'project.changed') {
      // 先让上一副本的投影失效；场景 init / shutdown 会再发布 null，随后新场景发布新几何。
      minimapBoardGeometry = null;
      syncMinimapScene();
    }
  });
  // 皮肤 / 在线位 / 单位增删 / 选择集 / 任务态都在 WorldState 里：广播触发一次快照重建。
  const stopMinimapStateFeed = onState(() => {
    syncMinimapScene();
  });

  // 视口尺寸变化 → 按同一份位姿重算视野框。
  //   why 需要：resize / 面板开合时相机**位姿不变**，world 不会重报 camera.moved
  //   ⇒ 只靠 camera.moved 喂视口的话，框会一直按旧尺寸画（偏大 / 偏小）。
  //   why rAF 节流：resize 会连着来几十次，逐次重算 + 重绘是白烧 CPU（perf）。
  let minimapViewportFrame = 0;
  const scheduleMinimapViewportSync = (): void => {
    if (minimapViewportFrame !== 0) return;
    minimapViewportFrame = requestAnimationFrame(() => {
      minimapViewportFrame = 0;
      syncMinimapScene();
    });
  };
  window.addEventListener('resize', scheduleMinimapViewportSync);
  // 战场容器自身尺寸变了（面板开合 / 窄屏布局重排）：ResizeObserver 兜住。
  //   环境不支持时静默跳过（window resize 仍在；不因能力缺失而炸启动）。
  const minimapResizeObserver =
    typeof ResizeObserver === 'function' ? new ResizeObserver(scheduleMinimapViewportSync) : null;
  minimapResizeObserver?.observe(battlefieldHost);
  const stopMinimapViewportWatch = (): void => {
    window.removeEventListener('resize', scheduleMinimapViewportSync);
    minimapResizeObserver?.disconnect();
    if (minimapViewportFrame !== 0) {
      cancelAnimationFrame(minimapViewportFrame);
      minimapViewportFrame = 0;
    }
  };
  // 首帧：把当前世界状态推一份给小地图（不等下一次广播）。
  syncMinimapScene();

  // ===== 快捷键系统（@since v3.34，task_058）=====
  // 键位表与解析在 hud/components/shortcuts（集中常量，帮助浮层同源渲染）；这里只接三个口：
  //   命令 → adapter.dispatch（unit.select / unit.group.* / camera.center 全是既有命令面，
  //     core 侧 runtime 同任务接线）；状态 → worldStore 现读（全选名单 / 居中目标）；
  //   坐标 → 复用小地图的 minimapPositions 累积表（同一份位置真相，不另建第二份 ——
  //     空格居中的质心算的就是这些点，两处数据源漂移会让小地图点与居中点对不上）。
  // 输入框聚焦时快捷键自动让路（isEditableTarget，在 hud 侧判定）；卸载随 pagehide。
  const { unmount: unmountShortcuts, manager: shortcutManager } = mountShortcuts(hudRoot, {
    dispatch: (command) => adapter.dispatch(command),
    getState: () => worldStore.getState(),
    getUnitPosition: (unitId) => minimapPositions.get(unitId) ?? null,
    // task_099（R1）：帮助浮层是全屏弹窗 → 开着时四角常驻件降对比 + 禁点。
    occlusion: occlusionController,
  });

  // ===== ⌘K 命令面板（@since v3.9，task_150）=====
  // 送给「每天用 8 小时的操作员」的礼物：任何动作两击键盘可达，手不离键盘。
  //   ⌘K / Ctrl+K 全局唤起（输入态聚焦时也生效）→ 输两个字模糊命中 → ↑↓ 选 → Enter 执行。
  // 挂 #hud-side 而不是 #hud-root：主屏每次重绘都重写 #hud-root —— 挂里面会被抹掉
  //   （与 task_084 / task_086 逮到的坑同一口径）。
  // 遮挡口（146 刻度表的 modal 档）：面板登记进遮挡栈 → ESC 由控制器**统一路由到栈顶**
  //   （栈里有对话框时：先关面板，再关对话框 —— 顺序按栈，不抢）。
  const unmountCommandPalette = mountCommandPalette(
    {
      dispatch: (command) => adapter.dispatch(command),
      subscribe: (handler) => adapter.subscribe(handler),
    },
    hudSide,
    { occlusion: occlusionController },
  );

  // 宿主动作（组合根这一层的能力 —— 不落总线契约，core 不该知道 HUD 有向导 / 回放）。
  //   注销随 pagehide（动作表是全局单例 —— 留着会变成「永远可用但点了没反应」的幽灵）。
  const unregisterAppActions: Array<() => void> = [];
  unregisterAppActions.push(registerAppAction('open-character-wizard', () => {
    openCharacterWizard();
  }));
  unregisterAppActions.push(registerAppAction('toggle-shortcut-help', () => {
    shortcutManager.toggleHelp();
  }));
  unregisterAppActions.push(registerAppAction('replay-today', () => {
    // 回放与底栏命令行的 `replay` 同一控制器、同一份当天记录（不另开一条路）。
    void (async () => {
      let state = replayController.state;
      if (!state.loaded) {
        await replayController.load();
        state = replayController.state;
      }
      if (state.failed) {
        toastHost.show('回放失败：回放服务没连上 —— 确认它已启动（npm run dev），再试一次', 'warn');
        return;
      }
      if (state.entries.length === 0) {
        toastHost.show('今天还没有任务记录 · 跑一条任务就有回放了', 'warn');
        return;
      }
      replayController.play();
    })();
  }));

  // ===== 信息三层级（@since v3.4，task_096）=====
  // HUD 的全局层级状态机（L1 常驻 / L2 事件 / L3 沉浸）+ 三档演示开关。
  // 数据流（组合根只接线）：core 广播 WorldState.infoLayer → 层级控制器（hud/layers/info-layer）
  //   → 根元素上的 CSS 变量（--srf-layer-*）→ 样式表把顶栏 / 控制岛 / 小地图（L1）降对比、
  //   事件轨 / toast（L2）收起。开关点一下 → 发 HudCommand `hud.layer.set` → core 写状态 →
  //   广播回来（两端同一份真相，HUD 不存第二份）。
  // 为什么层级状态要进 core：world 侧将来也要订阅它（导演取景框等 L3 元素据此让位），
  //   而 HUD ↔ world 零直接调用（铁律）—— 唯一合法通道就是 core 的 state 广播。
  // 挂 #hud-side 而不是 #hud-root（与 task_086 同一口径）：主屏每次重绘都重写 #hud-root。
  // ★ task_094：state.infoLayer 现在是**有效档**（= 手动档 + 演出占用裁决）——
  //   演出（里程碑大字 / ▶60 秒重演 / 导演取景框）在演时它锁 L3，演完回手动档。
  // 注：层级控制器本体已在上方（createMainScreen 之前）建好 —— 主屏要拿它的兄弟
  //   遮挡控制器（task_099），两者同批建、同批销毁。
  const stopLayerState = adapter.subscribe((state) => {
    layerController.apply(state.infoLayer ?? 'L1');
  });
  const { unmount: unmountLayerSwitch } = mountLayerSwitch(
    {
      controller: layerController,
      dispatch: (command) => adapter.dispatch(command),
    },
    hudSide,
  );

  // ===== 代码路由特效源（@since v3.3，task_194 / AP-04）=====
  // 装配生产代码路由的效果源（pixelfx 效果 → world 契约）。
  // why 在建 Phaser **之前** await：战场 create() 要一次读走 registry 里的源（场景由 Phaser
  //   实例化，构造器拿不到注入 —— 与形象源 / 调色板同一模式）。
  // why 失败不炸启动：装配函数内部逐个 try/catch —— 取不到就少那一路代码源 ⇒
  //   战场自动回落 sheet 路由（不弹错、不少演，DESIGN §1.3）。
  const codeFxSources = await loadProductionCodeFxSources();

  // ===== world 侧：Phaser 战场（BattlefieldScene 内部自带 world ↔ core 桥接层）=====
  const game = new Phaser.Game({
    type: Phaser.AUTO,
    parent: battlefieldHost,
    backgroundColor: '#0f131b',
    // 像素宪法（core/theme/pixel-constitution.ts）：战场开像素模式 ——
    //   纹理最近邻（不糊）+ 显示位置取整（换帧不抖）。
    // why 取值不写死在这儿：采样模式只有一个事实源（宪法）——
    //   战场与形象预览共用同一份，两处各写一个 true 早晚会漂。
    pixelArt: PIXEL_CONSTITUTION.pixelArt,
    roundPixels: PIXEL_CONSTITUTION.roundPixels,
    scale: { mode: Phaser.Scale.RESIZE },
    scene: [BattlefieldScene, FxAssetScene, LobbyScene],
    // 形象精灵源在 boot 前就位（场景自己实例化，构造器拿不到注入 —— 走 game.registry）。
    callbacks: {
      preBoot: (booting) => {
        booting.registry.set(UNIT_SPRITE_SOURCE_KEY, unitSpriteSource);
        // 恢复站位种子（task_033；@since v3.3 task_185 / M1-11 **按副本分区**）：
        //   ① 读档给的是**旧格式**（全局一份、无法归属副本）⇒ 先照旧落进旧全局键；
        //   ② 一次性迁移：按「单位归属」拆进各副本的新键（stratix:unit-position-seed:<instanceId>），
        //      迁完**删掉旧键** ⇒ 全仓再没有能读到旧键的地方 ⇒ A 副本的位置不会漏进 B 副本。
        //   场景 create 时按**自己那一副本**的键取走；没记录的单位按网格落位。
        booting.registry.set(LEGACY_UNIT_POSITION_SEED_KEY, injection.positionsByUnitId);
        migrateLegacyPositionSeed(booting.registry, {
          ownerOf: positionSeedOwner(injection),
          fallbackInstanceId: DEFAULT_INSTANCE_ID,
        });
        // 动效降级（task_140）：reduced-motion 时入场直接落位 / 下场直接移除。
        // why 在 app 层判：world 零 DOM —— matchMedia 只有组合根能碰（见 world/motion.ts）。
        booting.registry.set(REDUCED_MOTION_KEY, prefersReducedMotion());
        // 昼夜模式（@since mission_1796651148230_5）：缺省按系统本地时间，用户偏好可覆盖。
        // why 塞**探针**而不是快照值：偏好随时可改（设置里改 / 本地时间跨过 19 点），
        //   快照值会过期；探针每次现取（与 INPUT_FOCUS_KEY 同一模式）。
        booting.registry.set(DAY_NIGHT_MODE_KEY, () => currentTimeMode());
        // 输入焦点探针（@since v3.3，task_217 / IX-04）：画布键盘让路用的事实 ——
        //   聊天框里打字时按 ESC / 字符，画布不许抢（design §3 C-04）。
        // why 塞**探针**而不是布尔：焦点随时会变，world 每次现取（缓存必然过期）。
        // why 在 app 层判：world 零 DOM —— document.activeElement 只有组合根能碰
        //   （见 world/input-focus.ts 的读口，与 reduced-motion 同一模式）。
        booting.registry.set(INPUT_FOCUS_KEY, () => hasInputFocus());
        // 精灵特效素材根的绝对 URL（@since v3.3，task_161）：场景 preload 时据此取 sheet。
        // why 也在 app 层算：world 零 DOM —— document.baseURI 只有组合根能碰（同上口径）。
        booting.registry.set(FX_ASSET_BASE_URL_KEY, fxBaseUrl(document.baseURI, ENTRY_PATH_DEPTH));
        // 代码路由特效源（@since v3.3，task_194 / AP-04）：战场 create() 时读走。
        // 没登记 ⇒ 代码路由没有源 ⇒ 触点全程走 sheet 路由（静默回落，演出不少）。
        booting.registry.set(CODE_FX_SOURCES_KEY, codeFxSources);
        // 代码路由特效的调色板（@since v3.3，task_194 / AP-04）：皮肤 token 的热读结果。
        // why 在 app 层读：world 零 DOM —— getComputedStyle 只有组合根能碰（同上口径）。
        booting.registry.set(FX_PALETTE_KEY, readFxPaletteTokens(document));
        // 世界状态读口（@since v3.3，task_210_06 / R8）：战场的**唯一**状态读口。
        // why 注入「读口」而不是「快照」：快照会过期（真相随时在变），读口每次现取。
        // why 在组合根接：world 只认识 core/types 与 core/bus —— store 只有组合根认识（铁律）。
        // why 独立一个键：这条读口与「重放时机」无关（时机由场景自己裁决），
        //   组合根只负责把读口交出去；快照早到 / 晚到由战场在装配完成后主动重放覆盖。
        booting.registry.set(WORLD_STATE_READ_KEY, () => worldStore.getState());
        // 小地图只接收场景共享板的最新对账产物；不持有或推导第二份布局。
        booting.registry.set(MAP_BOARD_GEOMETRY_PORT_KEY, mapBoardGeometryPort);
      },
    },
  });

  // 皮肤一变就重推特效调色板（@since v3.3，task_194 / AP-04）：下一个代码路由特效实例立刻用新色
  //   —— 不需要重跑任何生成脚本（这正是代码路由相对 sheet 的核心优势：调色板是热读的）。
  // why 订阅在这里（组合根）：hud 侧能读 DOM、world 侧不能；两边唯一的公共面是 registry。
  const stopThemePalette = themeController.subscribe(() => {
    game.registry.set(FX_PALETTE_KEY, readFxPaletteTokens(document));
  });

  // ===== world 场景切换（@since v3.3，task_186 / M1-12）：project.changed ⇒ 大厅 ⇄ 战场 =====
  // core 裁决完 project.enter / project.exit 后广播 project.changed（唯一权威信号，design §2.1），
  // 这里把它翻译成 world 层的场景切换：互斥与常驻的裁决在 world/scenes/scene-switch.ts
  // （大厅 ⇄ 战场互停；FxAssetScene 常驻，素材管线不随切换断掉）。
  // why 组合根接：world 不订阅业务事件（铁律 1）—— 大厅场景零业务状态，
  //   战场场景的桥接层只认 world 通道的业务事件；场景切换是**装配级**动作，归组合根。
  // ★ task_210_06 R3：远程补发的挂起句柄 —— 新切换 / 页面销毁都要撤（守卫能拦迟到回调，取消是双保险）。
  let cancelPendingSceneStateReplay: (() => void) | null = null;
  const stopSceneSwitch = onWorldEvent((event) => {
    if (event.type !== 'project.changed') return;
    projectFocusMemory.projectChanged(event.instanceId);
    // 换副本 / 回大厅：上一份尚未触发的补发作废（不留悬空定时器，perf 资源纪律）。
    cancelPendingSceneStateReplay?.();
    cancelPendingSceneStateReplay = null;
    if (event.instanceId === null) {
      switchToLobby(game.scene);
      return;
    }
    switchToBattlefield(game.scene, event.instanceId);
    // 场景重建 ⇒ 桥接层重新订阅 ⇒ store.subscribe 不回放历史（core/store.ts）
    // ⇒ 补发一次当前态（与首帧 POST_RENDER 那次补发同一理由）。
    // 本机：worldStore 就是真相源，同步补发（既有行为，零回归）。
    // 远程（task_210_06 R3）：进副本快照按合同先于本事件到达（bus-adapter.ts 的 currentScope 注释），
    //   但新桥要等 scene.create 才订阅 ⇒ 此前的「完全不回发」把那份快照永久错过了
    //   （间歇 mapBuildings=0 的根因）。改为延迟重放：从唯一 worldStore 读当前态，
    //   重放前后核 activeInstanceId（迟到 / 跨副本 / 大厅态一律不发 —— 见 helper 注释）。
    if (!remote) {
      emitState(worldStore.getState());
      return;
    }
    cancelPendingSceneStateReplay = scheduleRemoteSceneStateReplay(event.instanceId, {
      getState: () => worldStore.getState(),
      emitState,
      schedule: (callback) => {
        const timer = window.setTimeout(callback, REMOTE_SCENE_STATE_REPLAY_DELAY_MS);
        return () => window.clearTimeout(timer);
      },
    });
  });

  // ===== core 侧：闭环接线（command/world → store → state 广播）=====
  // 未接地的命令 / 事件只落 console：它们是"还没实现"，不是错误，堆错误日志会淹没真故障。
  // 任务域写入面（@since v3.16，task_037）：组合根持一个实例，注入 runtime（task.assign 落点）
  // 与 task-service（相位回报口）—— 两处写的是同一份 WorldState.tasks。
  // ★实例创建已前移到 main-screen 之前（task_051：流水线编排器要先于面板建），这里只引用。
  // 角色域写入面（@since v3.19，task_040）：与 taskManager 同一模式 —— 组合根持一个实例，
  // 注入 runtime（character.create / persona.update 落点）与 progression-service
  // （exp.gained → 累加落库）—— 两处写的是同一份 WorldState.characters。
  const characterManager = createCharacterManager({ store: worldStore });
  // task_076：runtime 的 mission 命令与 task-service 的终态回报共享同一写入面。
  const missionManager = createMissionManager({ store: worldStore });
  // ===== 编组收尾台账的本地组合根接线（@since task_1797631872009_1 核心机制；R2 补组合根）=====
  // 只在**本地直连模式**接（`!remote`）：远程模式的世界态真相在 service 进程（铁律 1），
  //   终态迁移在 service 侧裁决，那侧的接线在 gateway 组合根（task-execution.ts）——
  //   这里再登记一份 = 第二个写者写同一个账本（两份真相）。
  // why 惰性 require（照 agent-detector-auth.ts 的同款纪律）：main-entry 在 client-import-graph
  //   守卫的可达图里，Node 落盘实现的 fs/path 静态 import 会把渲染产物连坐 —— 本地直连模式
  //   的 Electron 壳里才有 Node 可用；纯浏览器 dev 拿不到 ⇒ 不登记（行为与此前逐字一致）。
  // dataDir 口径（与 gateway service 的**如实差异**）：Electron 壳里用 userData/data
  //   （resolveRuntimePaths 的 legacyDataDir 口径，与 electron/main.ts 传的同一份）；
  //   纯 Node（vite dev 的 SSR 场景）用进程 cwd 缺省。与 service 侧的 runtime-paths 缺省
  //   可能不同目录 ⇒ 各自独立成账（不强凑同一文件；台账只追加、seed 幂等，双账不互斥）。
  // seed = 当前快照里早已终态（done / cancelled）的 missions —— 旧档终态回填，幂等。
  //   R3（task_1797639092291_1）：构造期快照没载入（无终态条）时**不**宣称已回填 ——
  //   如实打「等载入后补种」，补种由 wrapper 在首次读口这一拍做（见
  //   app/services/mission-settlement-ledger-reseed.ts，本地直连壳与 gateway 组合根同一份）。
  // 台账引用提成局部量：下面 cliChat 段建 task-service 时透传**同一份**（服务侧登记口吃显式
  //   注入优先 —— 双通道指同一份实现，不是第二份账本）。
  let localSettlementLedger: MissionSettlementLedgerPort | null = null;
  if (!remote) {
    // eslint-disable-next-line @typescript-eslint/no-var-requires, @typescript-eslint/no-require-imports
    const lazy = (id: string): unknown => require(id);
    const nodePath = lazy('path') as typeof import('path');
    const { resolveRuntimePaths } = lazy('../services/runtime-paths') as typeof import('../services/runtime-paths');
    const factory = lazy('../services/persistence/mission-settlement-ledger-node') as typeof import('../services/persistence/mission-settlement-ledger-node');
    // Electron 壳：userData/data 是既有业务数据目录（electron/main.ts 的同一份口径）；
    //   该目录存在与否在 main 进程已判过，这里照 resolveRuntimePaths 的缺省 legacy 口径
    //   把 cwd 下的 stratix-data 传进去 —— 存在则沿用旧档，不存在回落平台缺省。
    const legacyElectronDataDir = nodePath.resolve(process.cwd(), 'stratix-data');
    const runtimePaths = resolveRuntimePaths(process.env, process.cwd(), legacyElectronDataDir);
    // R3（@since task_1797639092291_1）诚实化 + 惰性补种：main 壳启动时 worldStore 的 missions
    //   多半还是空（水合在后面）—— 构造期有终态条就照旧走 seed 路径；没有就如实打「等载入后
    //   补种」，把补种交给 wrapper 在首次读口（聚合关单门问证据）这一拍做（节点 reseed 幂等）。
    const terminalSettlementFacts = terminalSettlementInputs(worldStore.getState().missions ?? []);
    const nodeLedger = factory.createNodeMissionSettlementLedger({
      dataDir: runtimePaths.dataDir,
      ...(terminalSettlementFacts.length > 0 ? { seed: terminalSettlementFacts } : {}),
    });
    localSettlementLedger = wrapMissionSettlementLedgerWithLazyReseed({
      port: nodeLedger,
      store: worldStore,
      onReseed: (count) => {
        console.warn(
          `[Stratix] [mission-settlement] 收尾台账迟到补种完成（${count} 条终态事实，幂等只补缺键）`
        );
      },
    });
    if (terminalSettlementFacts.length > 0) {
      console.warn('[Stratix] [mission-settlement] 收尾台账已接线；旧档终态已按当前快照回填（幂等）');
    } else {
      console.warn(
        '[Stratix] [mission-settlement] 收尾台账已接线；构造期快照未载入（无终态事实，未落文件），等载入后补种（首次读口触发，幂等）'
      );
    }
    setMissionSettlementLedger(localSettlementLedger);
  }
  const runtime = createCoreRuntime({
    store: worldStore,
    character: characterManager,
    mission: missionManager,
    task: taskManager,
    // task_093：会话域写入面 —— `session.interrupt` 命令的落点（与上面三个 manager 同一实例）。
    session: sessionManager,
    // task_101：`session.resume` 命令的落点 —— 续跑由**互聊引擎**接手
    //   （回灌上文 + 重启轮转）；core 不跑互聊，只做转发（与 pipeline.start 同一纪律）。
    //   引擎不在本进程（无抽屉 / 无 CLI）时不注入 —— 命令按未落地处理，不假装恢复成功。
    ...(peerChatService
      ? {
          sessionResume: (sessionId: string): void => {
            void peerChatService?.resume(sessionId);
          },
        }
      : {}),
    // task_051：流水线编排器端口 —— runtime 只把 pipeline.start 转发给它（core 不执行编排，
    // 见 core/task/pipeline.ts 架构注）；未注入时命令按未落地处理（与 agent-link 同口径）。
    pipeline: pipelineService,
    taskRetry: (taskId, additionalAttempts) => {
      void runTaskRetry(taskId, additionalAttempts, () => taskBoard.continueEvaluation(taskId, additionalAttempts));
    },
    onUnhandled: (channel: UnhandledChannel, payload: HudCommand | WorldEvent) => {
      console.warn(`[Stratix] 未处理 ${channel}: ${payload.type}`);
    },
  });
  const stopRuntime = remote ? () => undefined : runtime.start();
  // ★ 远程模式（task_083）**不启动**本地 core runtime：真相在 service 的 core store（铁律 1「真相唯一」）。
  //   why 不启动而不是「启动但不发广播」：本地 runtime 一旦裁决命令就会写 worldStore（投影）——
  //   那会造出第二份真相；而远程模式的命令走 command.forward，根本不经本地总线，本地 runtime 裁决不到
  //   任何东西（纯空转 + 污染投影）。故整个本地状态机在远程模式下让位给 service。

  // ===== 养成回路（@since v3.19，task_040）=====
  // exp.gained（task-service / chat-service 发射）→ character manager 累加落库（曲线结算在
  // core/progression）→ 升级广播 level.up（UI 反馈归 041）。不依赖 Electron IPC（纯总线订阅），
  // 无条件起：非 Electron 的 dev 环境里事件不会发，订阅空转零成本。
  // task_061：经验事件审计流 —— 每条 exp.gained / 升级结算逐条落 exp_events（非 Electron
  // = 端口缺席，注入件缺省：养成照常，只不落曲线真相源）。
  // A4 收尾 / task_158：写侧经 service 的写 API 落库 —— `game:saveExpEvent` 通道（A3 退役）
  //   不存在了，渲染层再 invoke 它只会每次报一次「No handler registered」，
  //   经验事件一条不落（曲线永远是空的）。现在交给 service 落（写者仍只有一个，铁律 6）。
  //   读侧（loadExpEvents / growthOverview）在 B 轨收尾 / task_159_01 也切到了 service 的
  //   只读 API（见上面「读口」那段）—— 写归 service、读归 service 才是同一份真相。
  const stopProgressionService = createProgressionService({
    characterManager,
    persistExpEvent: makeExpEventPersister(serviceExpClient),
  }).start();

  // ===== 角色任务执行回路（@since v3.16，task_037）=====
  // core/task 发的 task.queued 事件 → task-service 出队（每角色 FIFO、并发 1）→ 经
  // chat IPC 通道跑 transport（复用 035 的链路，理由见 task-service.ts 文件头）→
  // 相位回报 taskManager（写状态 + 单位忙闲派生 + 发后续事件）。
  // 非 Electron（纯 vite dev）：没有 cliChat IPC 面 → 不接服务，派发只落 queued（dev 行为可预期）。
  let stopTaskService: (() => void) | null = null;
  if (cliChat) {
    // task_039：终态回调 → 结果回流（报告落库 + 抽屉注入 + toast）。消息落库与聊天共用同一个
    // persister（同表同词表）；toast 借上面挂的宿主。抽屉元素拿不到（非 Electron 边角）时
    // view 传 undefined：只落库 + 轻提示，不注入。
    const reportSettled = createTaskReportHandler({
      view: characterDrawer ?? undefined,
      getState: () => worldStore.getState(),
      persistMessage: contextPersister.persist,
      toast: (text, tone) => {
        toastHost.show(text, tone);
      },
    });
    const taskService = createTaskService({
      getState: () => worldStore.getState(),
      createTransport: createIpcChatTransportFactory(cliChat),
      taskManager,
      // 编组收尾台账（@since task_1797635914111_1 R2）：本地组合根已在上面创建并登记了
      //   Node 落盘实现 —— 这里把**同一份引用**透传给服务（服务只登记，不造第二份；
      //   与 gateway 侧 `deps.missionSettlementLedger ?? 缺省节点实现` 的缺省口径等价，
      //   显式透传可省掉登记处的缺省兜底疑问）。给了才传（cliChat 缺席 ⇒ 不建服务）。
      ...(localSettlementLedger ? { missionSettlementLedger: localSettlementLedger } : {}),
      // 通道病自动改道「真换道」（@since task_1797474456779_50）：派单 / 取活入口扫到
      //   「待复核且等改道」的编组时，用它把编组拉回 running（既有 reopen 路径）并留审计检查点。
      //   写权仍只有 mission manager 一处（服务不自改编组账）；窄口 = 两个方法。
      missionReassign: missionManager,
      // task_054：transport exit 异常旁路上报健康监测；离线拦截的轻提示口（warn tone）。
      onTransportError: transportHealthReport,
      notify: (text) => showToast(text, 'warn'),
      // task_040：权重数值真相源在 core/progression（旧缺省 exp-config 已降为转发层），
      // 换注入件即接管 —— 本服务零改动（交接注记见 task-service.ts 文件头）。
      expWeight: expWeightFor,
      provideContext: stratixContextSource,
      // A4 收尾 / task_158：写侧经 service 的写 API 落库 —— `game:saveTask` 通道（A3 退役）
      //   不存在了，渲染层再 invoke 它只会每次报一次「No handler registered」，
      //   任务快照一条不落。现在交给 service 落（写者仍只有一个，铁律 6）。
      //   读侧（loadTasks / taskStats）在 B 轨收尾 / task_159_01 也切到了 service 的只读 API
      //   （见上面「读口」那段）—— 写归 service、读归 service 才是同一份真相。
      persistTask: makeTaskRecordPersister(serviceTaskClient),
      // 任务时间线（task-214 契约增补④）：append-only 的事件流 —— 生命周期事件只走总线，
      //   落盘后「这单挂过没 / 批准过没 / 取消过没」才查得到（回放也不再只有 4 类节拍）。
      //   写归 service（铁律 6：SQLite 只由 service 进程写）；失败只记日志，不绑架任务回路。
      persistTimeline: (entry) => {
        // 包/配方版本随事件落库（task-214 §10-2）：写侧统一经 world 的盖章助手
        //   （既有 payload 键一个不丢）；旧事件读侧自会回退当前版本。
        const stamped = withTimelineVersionFields(entry);
        void appendServiceTimeline(stamped, { baseUrl: serviceBaseUrl }).then((result) => {
          if (!result.ok) {
            console.warn(`[TaskTimeline] 时间线追加被拒（${stamped.taskId}/${stamped.type}）：${result.error ?? 'unknown'}`);
          }
        });
      },
      // task_076 / mission_1796617843257_126：completed 落 awaiting_review；failed 追加检查点并保持 running。
      // done 只认父会话复核后的显式关闭（stratix_mission_complete / mission.complete 命令），
      // 显式撤单仍走 mission.cancel / mission.remove。
      // @since task_1797268131392_88（崩溃改判）：受信标注 `cli_crash_but_gates_green` 在位
      //   （执行环已核对崩溃分类 + 绿验尸 + 非空交付）⇒ 任务仍 failed，编组改落 awaiting_review
      //   等父会话复核；不落这个相位 ⇒ 其余失败逐字照旧（追加失败检查点并保持 running）。
      //   @since task_1797464840163_27（通道病自动改道）：idle_timeout（执行体判死零产出）
      //   ⇒ 编组**不整单 cancelled**，落 awaiting_review 记一次自动改道（计数 +1；上限 3，
      //   达限转人工）。检查点 / Notice / 计数都在 core（settleMissionForChannelFailure），
      //   这里只分流。
      onMissionSettled: (record) => {
        if (!record.missionId) return;
        if (record.status === 'completed') missionManager.settleMission(record.missionId);
        else if (record.status === 'failed') {
          const disposition = missionDispositionForTaskFailure(
            taskFailureCode(record),
            record.failureReviewReason ?? null,
          );
          if (disposition === 'awaiting_review') {
            const settled = missionManager.settleMission(record.missionId);
            if (settled) {
              missionManager.checkpointMission(
                record.missionId,
                `任务 ${record.id}：${CLI_CRASH_BUT_GATES_GREEN}；CLI 崩溃但验尸门禁全绿且交付非空，` +
                  '任务保持 failed，编组待父会话复核',
              );
            }
          } else if (disposition === 'reassign') {
            // 通道病自动改道（task_1797464840163_27）：先照旧留失败检查点（保持 running），
            //   再改道 —— 记账 / 达限落章 / Notice 都在 core（settleMissionForChannelFailure）。
            missionManager.noteTaskFailure(record.missionId, record.id, record.output);
            missionManager.settleMissionForChannelFailure(record.missionId, record.id);
          } else {
            missionManager.noteTaskFailure(record.missionId, record.id, record.output);
          }
        }
      },
      // 可重派失败（hold 档）的编组留痕（@since task_1797691693486_44）：
      //   基础设施相位失败（workspace_unavailable / **spawn_failed 车道拉起失败**）/ 零改动交付
      //   ⇒ 任务如实 failed，但编组任务**不**打成 cancelled（留在原相位，可对同一编组任务重派）。
      //   why 单开一个口：onMissionSettled 的语义是「任务终态 ⇒ 编组任务落相位」，
      //   而 hold 档**不落任何相位** —— 判据（哪些失败码属于可重派档）由 @stratix-rts/task-engine 的
      //   missionDispositionForTaskFailure 一份给出，task-service 负责分流。
      //   留痕 = 编组任务上的**检查点**（文案共用 missionHoldNote 一份）+ Notice
      //   （Notice 由 task-service 侧的 pushNotice 发，不在这里重发）。
      //   注：远程模式跑在 service 进程里，那侧的同名接线走 mission-report 的
      //   holdMissionForInfrastructureFailure（stratix-service.ts）—— 判据与文案同源。
      onMissionInfrastructureFailure: (record) => {
        if (!record.missionId) return;
        missionManager.checkpointMission(
          record.missionId,
          missionHoldNote({
            code: taskFailureCode(record) ?? 'unknown',
            taskId: record.id,
            missionId: record.missionId,
          }),
        );
      },
      // task_155：标题回写 —— worker 首轮回报给出标题 → 写回任务单（占位「生成中…」→ 生成值）。
      //   读口判"是不是标题待生成"，写口落进 core/mission（占位才改，别人给的标题不动）。
      //   ★ 远程模式下任务是在 **service 进程**里跑的 —— 那侧的同名接线在
      //   src/stratix-gateway/service/stratix-service.ts（真相唯一：谁跑任务谁回写）。
      missionTitle: (missionId) =>
        worldStore.getState().missions.find((item) => item.id === missionId)?.title ?? null,
      onMissionTitle: (missionId, title) => {
        missionManager.applyGeneratedTitle(missionId, title);
      },
      pushNotice: (notice) => worldStore.pushNotice(notice),
      // task_093：会话域 LITE 接线（task_run / mission_run）—— 任务收尾时建会话并收尾（两事件）。
      //   远程模式不接（见上方 sessionManager 注释：本地不能再造一份真相）。
      sessions: remote ? undefined : sessionManager,
      // task_104：自动起名（异步旁路）—— task_run 建会话后起名，写回走 manager.updateTitle。
      ...(sessionTitleService ? { titles: sessionTitleService } : {}),
      // task_107：@会话引用解析器 —— 任务指令里的 `@session_<id>` → 校验 + 读事件 + 拼注入块。
      ...(sessionReferenceService ? { references: sessionReferenceService } : {}),
      // task_046：执行期 chunk 原序转发进任务输出面板（实时 tail 视图）。面板拿不到
      // （极端时序：chrome 未建）时端口不接 —— 执行照常，只是没有实时视图。
      onTaskChunk: taskOutputView
        ? (characterId, chunk) => taskOutputView.appendTaskOutput(characterId, chunk)
        : undefined,
      // task_048：终态记录先喂任务输出面板的成果物摘要块（formatTaskArtifactsBlock 与
      // 📋 报告尾部同一渲染模型，规格④；面板不 import app/ —— 这里算好文案再传字符串），
      // 再走 task_039 的结果回流（reportSettled，见上方声明）。failed 喂空串（无成果物）。
      onTaskSettled: (record) => {
        // task_051：先回流流水线编排器（主路收尾信号 —— completed 的全文输出去下一站
        // {{prev_output}}；时序说明见 pipeline-service 文件头「两路收尾信号」）。
        pipelineService.handleTaskSettled(record);
        taskOutputView?.setTaskArtifacts(
          record.characterId,
          record.status === 'completed' ? formatTaskArtifactsBlock(parseTaskArtifactsJson(record.artifacts)) : ''
        );
        reportSettled(record);
      },
    });
    stopTaskService = taskService.start();
  }

  // ===== 存档落库（@since v3.12，task_033）=====
  // 接在 runtime 之后、注入之后：先订阅后注入会把恢复的那批当成新变化回写一遍（见文件头时序说明）。
  // ★ 远程模式（task_083）不落库：SQLite 由 service 进程独占写（铁律 6）—— 渲染进程往库里写
  //   service 的投影 = 第二个写入方。读档仍读（站位种子要，见上）。
  if (!remote) saveCoordinator?.start();

  // ===== 本地 CLI agent 检测（@since v3.8）=====
  // 主进程探测 → IPC → 这里并入 core 状态 → runtime 的 store 订阅广播给 hud。
  // ★ 远程模式（task_083）跳过本地探测：service 侧自己探测并写进它的 store（agent-detection.ts），
  //   detectedAgents 随快照过来；本地再探一遍只会往投影里塞一份会被覆盖的副本。
  const stopAgentDetection = remote ? () => undefined : subscribeDetectedAgents();

  // ===== 首启判定：跟着 core 广播走（角色为空 + 探到已装 agent → 挂向导）=====
  // 订阅放在 runtime 启动之后：广播是 runtime 的 store 订阅发出的，晚订阅会漏掉首次快照。
  const stopOnboardingWatch = onState((state) => {
    onboarding.evaluate(state);
  });

  /**
   * 首帧后补发一次当前 WorldState。
   * why 必须等 POST_RENDER：Phaser 第一个 step 里先 boot 场景（跑完 create，桥接层此时才订阅好），
   * 再渲染，最后才发 POST_RENDER；而 store.subscribe 不回放历史（core/store.ts），
   * runtime 早于场景 start 也不会把初始快照补送给后来订阅的桥接层 ——
   * 不补这一次，HUD 与战场都要等下一次真实变更才拿到初始状态（与 world/dev/main.ts 同一推理）。
   */
  game.events.once(Phaser.Core.Events.POST_RENDER, () => {
    // ★ 远程模式（task_237 改口径）：**收到过可信快照**时照发（那一帧是真相，不是空态）；
    //   还没收到快照时**不发** —— 发出去等于告诉 hud「战场真的空了」（未连接 ≠ 空，铁律 4）。
    //   why 现在能发了：remote-store 的 subscribe 会把早到的首帧补送给组合根（见上），
    //   于是 worldStore 可能已经有真相 —— 这时补发正是 HUD / world 订阅者需要的。
    if (remote && remote.getSeq() === null) return;
    emitState(worldStore.getState());
  });

  // 窗口销毁时逆序收干净：runtime 退订 → HUD 退订 → Phaser 销毁（场景 shutdown 会自行 destroy 桥接层）。
  window.addEventListener(
    'pagehide',
    () => {
      stopOnboardingWatch();
      onboarding.dispose();
      // 昼夜同步器（@since mission_1796651148230_5）：页面销毁前停掉巡检定时器（不留后台轮询）。
      stopTimeModeSync();
      // 角色烘焙订阅（task_195 / CP-01）：退总线订阅（页面销毁前退干净，与其它订阅同一纪律）。
      stopCharacterBakeWatch();
      stopProjectFocusMemory();
      worldFocusNavigation.dispose();
      stopProjectOverviewClick();
      stopRtsOverviewChrome();
      // 场景切换订阅（task_186）：退总线订阅（页面销毁前退干净，与其它订阅同一纪律）。
      stopSceneSwitch();
      // 远程场景态补发（task_210_06 R3）：撤掉尚未触发的延迟回调（不留悬空定时器）。
      cancelPendingSceneStateReplay?.();
      cancelPendingSceneStateReplay = null;
      // 特效调色板的皮肤订阅（task_194 / AP-04）：退订（页面销毁前退干净）。
      stopThemePalette();
      // 预览实例（Phaser）由向导屏 / 角色屏在各自卸载时销毁；这里再兜一次底（两个屏都没挂过时也不会有事）。
      appearancePreview.destroy();
      // 升级 toast 订阅（task_041）：与其它总线订阅同一卸载纪律 —— 页面销毁前退干净。
      stopLevelUpToast();
      stopAwaitingToast();
      stopPipelineToast();
      // 小地图（task_057）：退总线订阅再卸宿主（与 toast 同一卸载纪律）。
      stopMinimapStateFeed();
      stopMinimapWorldFeed();
      // 小地图视口观察器（2026-12-08「忠实投影」）：退 window resize 监听 + 断 ResizeObserver
      //   + 撤掉未触发的 rAF（不留悬空帧回调，perf 资源纪律）。
      stopMinimapViewportWatch();
      unmountMinimap();
      // 战场空态覆盖层（task_136）：退总线订阅 + 卸覆盖层（与上面同一卸载纪律）。
      unmountBattlefieldEmpty();
      // 轻引导三步（task_139）：停等向导的定时器 + 卸覆盖层（不留悬垂定时器）。
      // @since task_212_02：启动判定是异步的（等后端 ≤3 秒）—— 先标记已卸，迟到的判定不再碰组件。
      tourDisposed = true;
      if (tourTimer !== null) {
        window.clearTimeout(tourTimer);
        tourTimer = null;
      }
      tourElement.unmount();
      // 快捷键（task_058）：退 window keydown 监听 + 关浮层 + 卸宿主（同卸载纪律）。
      unmountShortcuts();
      // ⌘K 命令面板（task_150）：退 window keydown 监听 + 卸宿主 + 注销宿主动作。
      unmountCommandPalette();
      unregisterAppActions.forEach((dispose) => { dispose(); });
      unregisterAppActions.length = 0;
      // 音效（task_060）：退总线订阅再释放服务（丢 AudioContext 引用，页面即将销毁）。
      stopSfxFeed();
      sfx.dispose();
      // 演示声音包（task_083）：退总线订阅 + 释放引擎（摘手势监听、丢 AudioContext 引用）。
      stopSoundFeed();
      soundEngine.dispose();
      // 跑马灯 + 里程碑大字（task_080）：退演示模式订阅 + 退总线订阅 + 卸宿主（同卸载纪律；
      // 卸宿主触发 disconnectedCallback → 组件内的计时器清光）。
      stopMarqueeDemoMode();
      stopMarqueeFeed();
      unmountMarquee();
      unmountMilestone();
      // 当日回放（task_082）：停掉未触发的节拍定时器 + 收角标 + 卸角标宿主。
      replayController.dispose();
      unmountReplayClock();
      // 网关连通性横幅（task_114）：停周期探测（清定时器）+ 卸横幅宿主（退订）。
      stopGatewayLink();
      stopBackendPreferences();
      unmountGatewayBanner();
      unbindAtlasAgentMove();
      // 项目抽屉（task_226 / S6-2b / S7）：退镜头推进监听 + 退状态订阅 + 摘量测 + 卸抽屉（元素内部退订并清定时器）。
      projectDrawer.element.removeEventListener(ATLAS_FOCUS_EVENT, onAtlasFocus);
      stopProjectDrawerSync();
      projectDrawerTopObserver?.disconnect();
      window.removeEventListener('resize', syncProjectDrawerTop);
      projectDrawer.unmount();
      // 泳道编排视图（task_1797434559915_12）：卸元素（内部退订状态订阅与事件监听）+ 摘 resize 监听。
      window.removeEventListener('resize', syncSwimlaneTop);
      swimlane.unmount();
      // M0 单任务回放：停唯一播放计时器、发 reset 清表现层并退演示订阅。
      demoPlayback.unmount();
      // 模式状态条（task_117）：卸宿主（退订两个端口 + 撤版面让位变量）。
      unmountModeStrip();
      // 屏幕空间特效（task_086）：退总线订阅 + 卸两个覆盖层宿主（同卸载纪律；
      // 卸宿主触发 disconnectedCallback → 光晕的 animationend 监听随之摘掉）。
      stopErrorGlowFeed();
      unmountScanBand();
      unmountErrorGlow();
      // 健康监测（task_054）：停周期探测 + 退恢复 toast 订阅。
      stopHealthToast();
      stopHealthMonitor();
      // 信息三层级（task_096）：退状态订阅 + 卸三档开关 + 卸层级控制器（撤样式表与 CSS 变量）。
      stopLayerState();
      unmountLayerSwitch();
      // 遮挡规则（task_099）：先卸遮挡控制器（撤 ESC 监听、撤 L1 通道上的降对比触发源），
      //   再卸层级控制器 —— 顺序反了会把 L1 留在暗处（控制器销毁时先撤触发源）。
      occlusionController.destroy();
      layerController.destroy();
      // 流水线编排器总线订阅（task_051）：在跑的线随页面一起终止（库里的 running 行是停机
      // 遗骸，审计可见、不复活 —— 见 pipeline-record-dao 文件头存活语义注）。
      stopPipelineBus();
      // 角色抽屉先卸（退订总线；在跑的对话由主进程超时 / 页面销毁兜底）。
      hudRoot.removeEventListener('stratix:chat-open', onChatOpen);
      // 角色中心「＋ 新建角色」（task_226）：撤事件监听（与其它 hudRoot 监听同一卸载纪律）。
      hudRoot.removeEventListener(CHARACTER_CREATE_EVENT, onCharacterCreate);
      unmountCharacterDrawer();
      unmountToastHost();
      // 新建任务对话框（task_112）：撤事件监听 + 卸元素（元素内部退订总线与遮挡登记）。
      hudSide.removeEventListener(NEW_TASK_OPEN_EVENT, onNewTaskOpen);
      unmountNewTaskDialog();
      stopBattlefieldTaskEvents();
      unmountBattlefieldTaskDialog();
      unmountBattlefieldDispatchDialog();
      stopAgentDetection();
      // 远程 store（task_083）：退订快照广播 + 关连接 + 停重连定时器（资源必须可清理）。
      stopRemoteFeed?.();
      // 远程模式的世界事件转发订阅（task_156）：退订总线（与其它总线订阅同一卸载纪律）。
      stopRemoteEventForward();
      remote?.dispose();
      // 存档协调器先停（内部会冲刷未落盘的站位缓冲），再拆养成服务、任务服务与 runtime。
      saveCoordinator?.stop();
      stopProgressionService();
      stopTaskService?.();
      stopRuntime();
      unmountAdapter();
      unmountScreen();
      game.destroy(true);
    },
    { once: true },
  );
}

/** 装配入口：两条路径（立即执行 / DOMContentLoaded 后）都走同一个 catch，否则监听器里抛错会变成静默白屏。
 *  why 用 promise catch 而不是 try-catch：boot 是 async（task_033 起要先读档），同步 throw 也会变成 rejection。 */
function safeBoot(): void {
  void boot().catch(reportBootFailure);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', safeBoot, { once: true });
} else {
  safeBoot();
}
