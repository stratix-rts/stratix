/**
 * 文件职责：v3 **唯一主场景** —— 装配相机控制、单位渲染层、框选框与总线桥，并处理鼠标交互。
 *   方案来源：docs/REFACTOR_PLAN_V3.md §2「world/scenes BattlefieldScene（唯一主场景起步）」。
 * 输入：
 *   - core/bus 的 state 通道（经 bridge/bus-adapter 转发到本场景的 WorldScenePort 回调）；
 *   - core/bus 的 world 通道上的 task.started/completed/failed（@since v3.17，task_038，
 *     经同一个桥接层筛出并转发到 syncTaskEvent）——驱动单位头顶的工作表现（objects/task-fx*）；
 *   - core/bus 的 world 通道上的 unit.position（@since v3.21，task_045，转发到 syncUnitPosition）
 *     —— 右击移动时 runtime 把编队终值广播回来，场景立即写进 UnitObject 并 tween 过渡；
 *   - core/bus 的 world 通道上的 camera.center（@since v3.33，task_057，转发到 syncCameraCenter）
 *     —— 小地图点击/拖拽的跳转指令，场景把相机对中到目标世界点；
 *   - core/bus 的 world 通道上的 camera.overview（task_239_01，转发到 syncCameraOverview，
 *     顶栏「返回全局」= 当前画布缩小到全景，不退出副本）；
 *   - core/bus 的 world 通道上的 camera.exit-overview（task_224 / S2a，转发到 syncCameraExitOverview，
 *     总览态「返回战场」= 离开全局总览回战场，不退出副本、不改任何状态）；
 *   - core/bus 的 world 通道上的 camera.shake（@since v3.3，task_080，转发到 syncCameraShake，
 *     里程碑大字落下时的一记小震）
 *   - core/bus 的 world 通道上的 unit.speaking（@since v3.37，task_062，转发到 syncUnitSpeaking，
 *     单位层头顶「···」说话气泡）
 *   - core/bus 的 world 通道上的 focus.unit（@since v3.4，task_092，转发到 syncFocusUnit）
 *     —— HUD 事件轨条目点选 → 被点单位描边高亮（霓虹 + 呼吸）+ 左下事件轨到中屏的引导弧线；
 *   - core/bus 的 world 通道上的 unit.focus（@since v3.3，task_218，转发到 syncUnitFocus）
 *     —— HUD agent 卡片「聚焦」→ 镜头一次性对到该单位（只动镜头，不做描边联动）；
 *   - core/bus 的 world 通道上的 camera.director（@since v3.3，task_081，转发到 syncDirectorMode）
 *     —— 导演模式开合：镜头接管 + 中屏取景框标识（task_092 的 L3 提示）；
 *   - core/bus 的 state 通道上的 missions + tasks（@since v3.3，task_078，转发到 syncTasks，
 *     地图上的任务建筑三态与区域点亮 —— 区域 = 编组任务，建筑 = 角色任务；
 *     @since v3.3，task_210_02 / M1②：同一份广播再驱动依赖接力光路 —— 真实 dependsOn
 *     与父 decomposition 声明的「上游 → 下游」光路，成功接通 / 失败断红 / 未完成灰化 /
 *     缺失诚实标缺失）；
 *   - core/bus 的 world 通道上的 task.queued / started / completed / failed（@since v3.3，task_076，
 *     转发到 syncTaskSpeech）—— 单位头顶冒离线模板气泡（派活 / 开工 / 完成 / 报错）；
 *   - core/bus 的 world 通道上的 unit.bubble（@since v3.3，task_076，转发到 syncUnitBubble）
 *     —— world 层当场指挥的原话气泡（「收到」「来了来了」），按原话冒泡；
 *   - core/bus 的 world 通道上的 replay.beat（@since v3.3，task_082，转发到 syncReplayBeat）
 *     —— 当日回放的重演指令：化身出现 / 干活 / 插旗 / 半频冒泡；
 *   - core/bus 的 world 通道上的 level.up（@since v3.3，task_161，转发到 syncLevelUp）
 *     —— 角色升级 → 在该角色所在单位脚下播升级光环；
 *   - 浏览器指针输入（按下 / 移动 / 松开 / 滚轮）+ 键盘 ESC（@since v3.3，task_079：回全景；
 *     @since v3.3 task_217 / IX-04：ESC 的归属链 = 仪式 > 输入焦点 > 画布 ——
 *     聊天框里打字时画布让路，见 keyboard-priority.ts）。
 * 输出：业务交互转成 WorldEvent（unit.click / selection.box / unit.move / unit.focus-fire / camera.moved /
 *   camera.viewmode），经桥接层发回 core；派单开框与提交 cue 走纯 UI DOM 事件，不写 core 状态。
 * 镜头编排（@since v3.3，task_079）：拖拽平移带**橡皮筋回弹**（拉出边界 → 松手弹回）；
 *   滚轮缩放夹在 0.6-1.6x；双击单位 = 跟随镜头（再双击解除）；ESC = 两态切换
 *   （@since task_224 / S2a：总览态回战场、战场态回全景；此前恒为回全景）
 *   （@since v3.3，task_217 / IX-04：ESC 先过归属链 —— 仪式在演就归仪式、输入框持焦就归输入框）；
 *   氛围彩蛋：每 30-60s 飘过一朵小云 + 真实时间 19-24 点背景格网微微变暖（都不发总线事件）。
 * RTS 操作语义（@since v3.21，task_045。血缘：交互口径移植 v2 StratixRTSGameScene 的
 *   右击移动惯例，判定参数自 v2 MovementSystem / FormationSystem 考古）：
 *   - 框选闭环：拖拽中本地预览命中（弱色圈，不经总线），松手把命中 id 补在 selection.box
 *     事件上（core 无坐标算不出命中）；拖空框 / 点空地 = 清空选择；Shift 拖 = 加选；
 *   - 右键短按（位移 < DRAG_THRESHOLD_PX）：单选中命中空地 = 打开派单框；多选编队 = 发 unit.move；
 *     右键拖远仍归平移；无选中 = 纯无操作；中键始终纯平移。
 * 精灵特效触点（@since v3.3，task_161）：本场景是首批特效的**接线处**，播什么由语义 kind 决定：
 *   - 任务完成 → celebrate（彩带）；任务报错 → error（冲击爆闪）—— 走 task.* 事件；
 *   - 单位上场 → spawn（传送门）；单位退场 → despawn（消散）—— 走 state 通道的单位对账；
 *   - 任务建筑完工 → celebrate（彩带落在楼顶）—— 走 state 通道的任务全景；
 *   - 指令下达 → command（信号弹）—— 走编队移动或派单框提交；
 *   - 角色升级 → levelUp（治疗光环）—— 走 level.up 事件。
 *   素材是 pixelfx 导出的 sheet（PNG + JSON），运行时只走 Phaser 纹理帧动画，零新增依赖。
 *   素材由**独立场景**（scenes/fx-asset-scene.ts）并行预载 —— 本场景不 preload：
 *   战场是主屏，等素材才出画面等于给启动加延迟，还会错过「首帧补发状态」的手势（见该文件注释）。
 *
 * 代码路由触点（@since v3.3，task_194 / AP-04）：触点不再直接调 sheet 路由，而是过**特效路由**
 *   （objects/fx-router.ts）—— 走代码路由（运行时逐像素算，护栏全开）还是 sheet 路由，由路由裁决：
 *   - pixelfx 没加载 / 效果缺失 / 效果自己炸了 ⇒ **静默回落 sheet 路由**（不弹错、不少演）；
 *   - 用户开了 reduced-motion ⇒ 不播代码路由（沿用 world/motion.ts 的口径）；
 *   - 其余 ⇒ 走代码路由（目前只有「角色升级」这一个触点 —— 它需要皮肤联动调色板与运行时变体）。
 *
 * 禁止事项：
 *   1. import 任何 hud / vue / legacy(stratix-rts) 代码 —— 铁律：world 只认识 core/types 与 core/bus；
 *   2. 持有业务状态 —— 业务真相在 core；本场景只渲染 UnitView，并只把单位 id 回传上去；
 *   3. 在本文件里写钳制 / 命中 / 编队规则 —— 规则分别住在 camera/camera-math.ts、
 *      objects/unit-registry.ts 与 core/unit/formation.ts，这里只负责调用与编排；
 *   4. 自己缓存 WorldState 再 diff —— 对账由 UnitRegistry 统一负责；
 *   5. 留下未清理的监听 / 显示对象 —— shutdown 时统一销毁（perf：资源必须可清理）。
 */

import Phaser from 'phaser';

// 副本展示口径（@since v3.3，task_188 / M1-14）：「路径尾段」「在办任务数」搬到 core ——
//   HUD 的大厅卡片（M1-14）要用**同一份**口径，而 HUD 不得 import world（铁律）⇒ 共同口径落 core。
import { countActiveTasks, pathTailOf } from '../../core/project/instance-display';
import {
  createSpeechCopyPicker,
  type SpeechCopyPicker,
  type SpeechKey,
} from '../../core/theme/bubble-copy';
import type { PersonalityProfile } from '../../core/theme/personality';
import type { TimeTokenSet } from '../../core/theme/visual-spec';
import type {
  Bounds,
  CameraViewMode,
  CharacterTask,
  ClickMods,
  MissionView,
  Point,
  ProjectInstanceView,
  ReplayBeat,
  SelectionState,
  UnitView,
  WorldState,
} from '../../core/types';
import { readCodeFxSources } from '../appearance/code-fx-sources';
import { SPRITE_FX_SOURCES } from '../appearance/fx-sources.generated';
import { taskPhaseView } from '../appearance/task-animation';
import type { UnitTaskPhase } from '../appearance/unit-animation';
import {
  CAMERA_EVENT_INTERVAL_MS,
  createWorldBridge,
  WORLD_STATE_READ_KEY,
  type ProjectOverviewItem,
  type TaskFxPhase,
  type WorldBridge,
  type WorldScenePort,
} from '../bridge/bus-adapter';
import {
  CameraController,
  DEFAULT_WORLD_BOUNDS,
  FirstRegionFraming,
  clampCameraCenter,
  overviewPose,
  regionFocusPose,
  rubberBandDisplay,
  rubberBandOffset,
  sceneInitialPose,
  zoomWithUserLimits,
  type CameraPose,
  type ClickStamp,
} from '../camera';
import { DirectorController, type DirectorHost } from '../camera/director';
import type { DirectorEventKind } from '../camera/director-policy';
// 点击语义判定（@since v3.3，task_214 / IX-03）：单击 = 选中 / 双击 = 打开单独聊天框（纯逻辑，可单测）。
import { resolveCanvasClick } from '../click-semantics';
// 键盘归属裁决 + 输入焦点读口（@since v3.3，task_217 / IX-04）：ESC 收权与焦点让路。
import { readInputFocus } from '../input-focus';
import { resolveKeyboardOwner, type KeyboardOwner } from '../keyboard-priority';
// 动效降级标志（@since v3.3，task_194 / AP-04）：reduced-motion ⇒ 不播代码路由（DESIGN §1.3）。
import { readReducedMotion } from '../motion';
import { isWarmHour } from '../objects/ambience-layout';
import { BuildingLayer } from '../objects/building-layer';
import { CloudLayer } from '../objects/cloud-layer';
// 代码路由特效层（@since v3.3，task_194 / AP-04）：运行时逐像素算出来的特效（DESIGN §1.3）。
import { CodeFxLayer } from '../objects/code-fx-layer';
// 依赖接力光路（@since v3.3，task_210_02 / M1②）：dependsOn / decomposition → 上游到下游的光路。
import { projectDependencyFlows } from '../objects/dependency-flow';
import { DependencyFlowLayer } from '../objects/dependency-flow-layer';
import { DirectorFrameLayer } from '../objects/director-frame-layer';
import { FocusLinkLayer } from '../objects/focus-link-layer';
// 特效路由（@since v3.3，task_194 / AP-04）：代码路由优先，播不成静默回落 sheet 路由。
import { FxRouter } from '../objects/fx-router';
import { GroundLayer, GROUND_DEPTH } from '../objects/ground-layer';
import {
  InstanceNameplate,
  type InstanceNameplateData,
} from '../objects/instance-nameplate';
import { completionLineFor, gestureCueFor, snapshotGestureCueFor } from '../objects/personality-cue';
import { canEnterProject, ProjectOverviewLayer } from '../objects/project-overview-layer';
import { unitPoseForTasks } from '../objects/pose-projection';
import { ReplayBoard, replayAnchorId, replayAvatarPosition } from '../objects/replay-board';
import { ReplayLayer } from '../objects/replay-layer';
import { SelectionBox } from '../objects/selection-box';
import { SpeechBubbleBoard } from '../objects/speech-bubble';
import { SpeechBubbleLayer } from '../objects/speech-bubble-layer';
import {
  SpeechTrigger,
  snapshotTaskSpeechSignal,
  taskSpeechActionFor,
  taskSpeechSignalForKey,
  type TaskSpeechSignal,
} from '../objects/speech-trigger';
import {
  MapBoard,
  BUILDING_SIZE,
  type MapBuilding,
  type MapRegion,
  type MapSyncResult,
} from '../objects/task-building';
import { TaskFxBoard, applyTaskFxEvent, fxKindForTaskPhase } from '../objects/task-fx';
import { TaskFxLayer } from '../objects/task-fx-layer';
import { UnitLayer } from '../objects/unit-layer';
import type { UnitObject } from '../objects/unit-object';
import { UnitRegistry, resolvePositionSeed } from '../objects/unit-registry';
import { UNIT_SPRITE_SOURCE_KEY, type UnitSpriteSource } from '../objects/unit-sprite-source';
import { CAMERA_METRICS, DAY_NIGHT_METRICS, DAY_NIGHT_TOKENS, REPLAY_METRICS, WORLD_PALETTE } from '../theme';
import {
  interpolateTimeTokens,
  planTimeModeSwitch,
  readTimeMode,
  type TimeMode,
} from '../time-mode';
import { toWorldTimeTokens } from '../visual-spec';

export const BATTLEFIELD_SCENE_KEY = 'battlefield';
export const BATTLEFIELD_DISPATCH_OPEN_EVENT = 'stratix:battlefield-dispatch-open';
export const BATTLEFIELD_DISPATCH_SUBMITTED_EVENT = 'stratix:battlefield-dispatch-submitted';

interface BattlefieldDispatchDetail extends Point {
  readonly unitId: string;
}

/**
 * 战场底色 / 边界（@since v3.3，task_110）—— 全部取自唯一事实源
 *   core/theme/visual-spec.ts（world 门面 = ../theme 的 WORLD_PALETTE）。
 * why 不写色值字面量：调色板改一处即可，world 各文件不再各抄一份。
 * 网格线（格距 64px）与扫描光带、四角刻度、边缘渐晕已由 objects/ground-layer.ts 接手（task_078）。
 */
const BACKGROUND_COLOR = WORLD_PALETTE.background;
/** 战场外框描边 = 装饰色（紫）。 */
const BOUNDS_COLOR = WORLD_PALETTE.accent;
/**
 * 战场底板底衬 = 背景基底色（@since v3.3，task_078 改）。
 * why 不再是网格色：格网线的色值就是网格色 —— 底板若也用它，格网线会与底板同色而彻底看不见。
 *   调色板的语义本就是「背景基底 = 地面 / 网格线 = 低亮度网格」（§1 表），改回基底色即回到该语义。
 */
const BOUNDS_FILL = WORLD_PALETTE.background;
/** 超过该屏幕位移才算"拖拽"，否则按点击处理。 */
const DRAG_THRESHOLD_PX = 4;

/** 拖拽模式：pan = 平移镜头，box = 框选，click/project = 候选点击（尚未松手）。 */
type DragMode = 'none' | 'pan' | 'box' | 'click' | 'project';

/** 指针原生事件里的修饰键；TouchEvent 没有这些字段，故用可选结构收窄。 */
interface ModifierBag {
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
}

/**
 * 对账板几何（区域 / 建筑）—— 场景那块对账板**最近一次对账**的产物（只读）。
 *
 * why 单独成型（@since task_1797158869514_18，小地图共用主画布的 MapBoard）：
 *   小地图与主画布必须共用**同一块**对账板 —— 两块板吃同一份输入各算一份布局，
 *   「区域占格」就会错位（占格历史不同 ⇒ 同一个区域落在不同地块格）。
 *   所以小地图不再自建第二块板，改读本型（场景板的对账产物）。
 */
export interface MapBoardGeometry {
  /** 区域（= 编组任务）矩形 —— 与主画布上画的那批一模一样。 */
  readonly regions: readonly MapRegion[];
  /** 建筑（= 角色任务）位置与三态 —— 与主画布上画的那批一模一样。 */
  readonly buildings: readonly MapBuilding[];
}

/**
 * 对账板几何的**发布口**（组合根 ⇄ 战场）：场景每次对账后把产物交给组合根。
 *
 * why 要发布口而不是让组合根轮询：场景由 Phaser 实例化（构造器拿不到注入）⇒ 组合根
 *   经 game.registry 把这个口递进来（同 WORLD_STATE_READ_KEY 的注入模式）。
 * why 要推送而不是顺带读：组合根订阅状态通道的时机**早于**场景桥接层 ⇒ 顺带读会慢一拍
 *   （小地图会拿上一帧的几何画 —— 那正是「忠实投影」要消灭的半帧画面）。
 */
export interface MapBoardGeometryPort {
  /**
   * 发布最新几何；null = 当前**没有**几何（场景刚复位 / 已停场）。
   *
   * why 用 null 而不是空数组：空数组与「对账过、确实没有任务」不可区分 ⇒
   *   复位后的小地图会把「失效」当成「空战场」继续画（单位点 / 视口框照旧 —— 那是对的，
   *   但地块与建筑必须跟着失效，否则留着上一场的残影）。
   */
  publish(geometry: MapBoardGeometry | null): void;
}

/**
 * registry 键：组合根注入的**对账板几何发布口**（与其它注入源同一通道）。
 * why 在 world 侧定这个键：场景由 Phaser 实例化 ⇒ 组合根与场景都要认同一个键，
 *   键散在两处各写一份字符串迟早拼错（拼错 = 静默拿不到几何 = 小地图空着）。
 */
export const MAP_BOARD_GEOMETRY_PORT_KEY = 'stratix:map-board-geometry-port';

/**
 * v3 唯一主场景：装配相机、单位渲染层、框选框与总线桥，并把指针交互转成 WorldEvent 发回 core。
 * 本类同时是总线桥的 WorldScenePort —— core 广播的 state 经桥接层回调 syncUnits / syncSelection。
 */
export class BattlefieldScene extends Phaser.Scene implements WorldScenePort {
  /** why 叫 view 不叫 camera：Phaser.Scene 自带一个只读的 camera 属性，同名会覆盖掉父类成员。 */
  private view!: CameraController;
  private bridge!: WorldBridge;
  private readonly units = new UnitRegistry({ worldBounds: DEFAULT_WORLD_BOUNDS });
  private unitLayer!: UnitLayer;
  /**
   * 引导弧线层（@since v3.4，task_092）：HUD 事件轨条目 → 中屏单位的屏幕空间连线。
   * 弧线的起终点换算与焦点裁决都在层内（objects/focus-link*），场景只喂相机与单位位置。
   */
  private focusLink!: FocusLinkLayer;
  /**
   * 导演取景框层（@since v3.4，task_092）：导演模式开启时中屏四角出现取景框标识（L3 层，
   * 提示镜头已被接管）。开合由 camera.director 事件驱动（同导演控制器同一信号源）。
   */
  private directorFrame!: DirectorFrameLayer;
  /** 任务表现状态板（task_038）：瞬态浮标（✓/!）的唯一真相，环由 busy 派生裁决。 */
  private readonly taskFx = new TaskFxBoard();
  private taskFxLayer!: TaskFxLayer;
  /**
   * 代码路由特效层（@since v3.3，task_194 / AP-04）：运行时逐像素算出来的特效。
   * 效果源由组合根登记在 game.registry（world 不认 pixelfx，见 appearance/code-fx-sources.ts）；
   * 没登记 ⇒ 这一层没有源 ⇒ 路由全程走 sheet 路由（静默，不缺演出）。
   */
  private codeFxLayer!: CodeFxLayer;
  /** 特效路由（@since v3.3，task_194 / AP-04）：代码路由优先，播不成静默回落 sheet 路由。 */
  private fxRouter!: FxRouter;
  private selectionBox!: SelectionBox;
  /** 地面层（@since v3.3，task_078）：格网 + 四角刻度 + 边缘渐晕（扫描光带已于 task_086 迁到 HUD）。 */
  private groundLayer!: GroundLayer;
  /** 地图对账板（@since v3.3，task_078）：core 任务状态 → 建筑/区域布局与跳变事件。 */
  private readonly mapBoard = new MapBoard({ bounds: DEFAULT_WORLD_BOUNDS });
  /**
   * 对账板最近一次对账的**产物**（只读读口）：小地图读它 ⇒ 战场主画布与小地图
   * 共用这一块板参与布局（@since task_1797158869514_18：消除 main-entry 的镜像板）。
   *
   * why 场景自己也留一份：真相只有一块板（this.mapBoard）—— 这里存的是它**最近一次
   *   对账的产物**（不是另一份布局状态）；null = 还没对账 / 已复位。
   */
  private mapBoardGeometry: MapBoardGeometry | null = null;
  /**
   * 对账板几何的发布口（组合根注入；缺省即没有 —— 那时小地图拿不到几何，也不炸）。
   * why 走 registry 注入：场景由 Phaser 实例化，构造器拿不到注入（同 WORLD_STATE_READ_KEY）。
   */
  private mapBoardGeometryPort: MapBoardGeometryPort | null = null;
  /**
   * 首个非空任务区域的**一次性**取景闸门（@since v3.3，task_210_06 / R7）。
   * why 是对象而不是裸 bool：闸门本身带「peek / commit」语义（位姿算不出来就不消耗机会），
   *   且这套策略能在 node 下真跑真测（Phaser 在 node 里起不来）。
   * 复位点 = init()（Phaser 复用场景实例 ⇒ 上一次的取景不能带进下一场）。
   */
  private readonly taskRegionFraming = new FirstRegionFraming();
  /** 最近一次真实任务→建筑投影；M0 镜头据此定位地块，不猜坐标。 */
  private mapBuildings: readonly MapBuilding[] = [];
  /** 仅用于识别右键集火手势；任务能否追加由 core 再裁决。 */
  private failedTaskCharacterIds = new Set<string>();
  /** 建筑层（@since v3.3，task_078）：任务建筑三态 + 区域点亮。 */
  private buildingLayer!: BuildingLayer;
  /**
   * 依赖接力光路层（@since v3.3，task_210_02 / M1②）：真实 dependsOn 与父 decomposition
   * 声明的「上游 → 下游」光路 —— 成功接通流光、失败断红、未完成灰化、缺失诚实标缺失。
   * 投影是纯函数（无内部状态），本层生命周期与建筑层一致：create() 建、shutdown 析构。
   */
  private dependencyFlowLayer!: DependencyFlowLayer;
  /**
   * 气泡板（@since v3.3，task_076）：同屏 ≤3 / 同单位 5s 冷却 / 存活 4s 的频率规则真相。
   * why 在 create() 里建（而不是字段初始化器）：时钟取场景时钟（this.time.now），
   *   构造期拿不到场景实例。
   */
  private speechBoard!: SpeechBubbleBoard;
  /** 气泡渲染层（@since v3.3，task_076）：单位头顶的圆角气泡。 */
  private speechLayer!: SpeechBubbleLayer;
  /**
   * 话术抽取器（@since v3.3，task_219 / IX-06）：全系统**共用一份** ⇒ 跨池也不重样
   * （同一句不会在相邻两枚气泡里出现）。文案池本身在 core/theme/bubble-copy.ts。
   */
  private speechPicker!: SpeechCopyPicker;
  /**
   * 话术触发链（@since v3.3，task_219 / IX-06）：agent 状态 → 一句话 + 闲置彩蛋的时机裁决。
   * why 与气泡板分家：板子管「屏幕上有几枚气泡」，触发链管「谁该开口、什么时候开口」。
   */
  private speechTrigger!: SpeechTrigger;
  /**
   * 小云层（@since v3.3，task_079）：每 30-60s 从地图边缘飘过一朵慢速小云（氛围彩蛋）。
   * why 是装饰层：它不发总线事件（彩蛋不改变任何业务状态）。
   */
  private cloudLayer!: CloudLayer;
  /**
   * 导演控制器（@since v3.3，task_081）：任务事件 → 镜头编排（缓动到事件点 → 停留 → 回全景，
   * 静默则缓慢巡视）。开启 / 关闭由 core 经 camera.director 事件驱动（hud 顶栏「🎬 导演」按钮）。
   */
  private director!: DirectorController;
  /**
   * 回放表现态板（@since v3.3，task_082）：回放节拍 → 每个角色的相位（裁决真相在板子里）。
   */
  private readonly replayBoard = new ReplayBoard();
  /** 回放化身层（@since v3.3，task_082）：把相位画成战场上的化身。 */
  private replayLayer!: ReplayLayer;
  /** 回放气泡节流计数（@since v3.3，task_082）：气泡按 REPLAY_METRICS.bubbleEveryN 半频触发。 */
  private replayBubbleTick = 0;
  /**
   * 回放镜头待落位点（@since v3.3，task_082）：一帧内多拍只落最后一次（perf 硬约束）。
   */
  private replayFocusTarget: Point | null = null;
  /** 回放镜头落位是否已排期（一帧只排一次）。 */
  private replayFocusScheduled = false;
  /**
   * 回放镜头落位的定时器句柄（@since task_210_04，M1④）。
   * why 要留句柄：原来只记了一个「已排期」标志 ⇒ 退场/清场时**取消不掉**那个
   *   delayedCall，它会在下一帧把镜头拉到已经退掉的回放位置（画面回不到工作界面）。
   */
  private replayFocusTimer: Phaser.Time.TimerEvent | null = null;
  /**
   * 回放表现是否冻结（@since task_210_04，M1④）：暂停拍把化身动画与镜头补间一起定格。
   * why 单独一份：镜头归场景管、化身归层管，两边都得知道冻没冻（各自只管一半会漂）。
   */
  private replayPaused = false;
  /**
   * 回放镜头补间句柄（@since task_210_04）：暂停时冻结它、退场时取消它。
   * why 与 cameraTween 分开记：cameraTween 是「全场镜头补间」这一位，
   *   暂停只该冻结**回放自己发起的**那一条，不该冻住用户手动拖出来的镜头。
   */
  private replayCameraTween: Phaser.Tweens.Tween | null = null;
  /**
   * 拖拽平移的目标中心（世界坐标，**未钳制**）—— 橡皮筋的真相。
   * why 单独记一份：钳制后的中心丢了「用户想拉到哪」的信息，越界量就无从算起。
   */
  private panDesired: Point | null = null;
  /** 当前橡皮筋外显偏移（世界坐标；松手回弹时归零）。 */
  private rubberOffset: Point = { x: 0, y: 0 };
  /** 跟随镜头的目标单位 id（双击单位 = 跟随；再双击解除）。 */
  private followUnitId: string | null = null;
  /** 上一次点击单位的时间戳与位置（双击判定用）。 */
  private lastClick: ClickStamp | null = null;
  /** 镜头移动补间（回全景 / 进入跟随）：同一时刻只留一个。 */
  private cameraTween: Phaser.Tweens.Tween | null = null;
  /** 橡皮筋回弹补间（松手后越界位移归零）。 */
  private rubberTween: Phaser.Tweens.Tween | null = null;
  /** 入夜变暖的巡检定时器（每分钟看一眼真实时间）。 */
  private warmthTimer: Phaser.Time.TimerEvent | null = null;
  /** 战场底板矩形（昼夜切换要改它的填充色 —— 见 applyTimeTokens）。 */
  private worldBoundsRect: Phaser.GameObjects.Rectangle | null = null;
  /** 当前昼夜模式。 */
  private timeMode: TimeMode = 'night';
  /** 当前昼夜 token（十六进制；过渡动画的中间帧从这里出）。 */
  private timeTokens: TimeTokenSet = DAY_NIGHT_TOKENS.night;
  /** 昼夜 token 是否已经下发过（首帧装配时要补落一次）。 */
  private timeApplied = false;
  /** 昼夜过渡的 tween（换模式时跑一次；reduced-motion 下不建）。 */
  private timeTween: Phaser.Tweens.Tween | null = null;
  /**
   * 本次进入的**副本 id**（@since v3.3，task_187 / M1-13；design §2.5 破除点 #1）。
   *
   * 来源 = Phaser 的 scene data（`scene.start('battlefield', { instanceId })`）——
   *   **不走全局变量**（那是解除「BattlefieldScene 单例假设」的抓手）。
   * null = 不是「进副本」这一回（开机直接进战场）⇒ 不演仪式。
   * why 冻结在 init()：场景实例会被 Phaser 复用（scene.start 不重建）⇒
   *   每次启动都得重新读一次 scene data，不能沿用上一次的值。
   */
  private instanceId: string | null = null;
  /** 副本名牌板（进副本仪式，@since v3.3，task_187 / M1-13）；null = 本次没进副本。 */
  private nameplate: InstanceNameplate | null = null;
  /** 活跃副本的实例视图（@since v3.3，task_187 / M1-13；桥接层转发）。 */
  private instanceView: ProjectInstanceView | null = null;
  /** 在办任务数（未终结的任务条数；null = 还没收到任务快照）。 */
  private activeTaskCount: number | null = null;
  /**
   * 人设个性档案索引（@since task_210_03_02）：角色 id → 口头禅 / 个性动作。
   *
   * 来源 = 桥接层转发的解析结果（bridge/bus-adapter 的 syncPersonalities）——
   *   解析口径在 core/theme/personality.ts（唯一事实源），场景只存**引用**、不解析、不改写。
   * why 是「演出镜像」不是第二份真相：真相在 core 的 WorldState.characters，
   *   本字段只是「此刻这场戏里有哪些角色有个性」的投影（与 taskPhases 同一套路）。
   */
  private personalities: ReadonlyMap<string, PersonalityProfile> = new Map();
  /**
   * 已被**快照路**同步过至少一次的单位 id（@since task_210_03_02 / R2）。
   *
   * why 需要它：快照路只拿到**全量快照**，没有「事件发生的瞬间」可依据 ——
   *   单位从「无相位」直接变成 running 时，相位板返回的是 'seeded'（不是 'entered-running'）。
   *   本集合回答「这个单位此前是否被同步过」：
   *     - 同步过 ⇒ 基线已建立 ⇒ 此后它出现的相位就是**客户端在场时**发生的（可以演）；
   *     - 没同步过 ⇒ 这是客户端看到的**第一份**快照 ⇒ 它可能早就开工了（不补演）。
   * 复位点 = init()（Phaser 复用场景实例 ⇒ 上一场的基线不能带进下一场）。
   * 离场的单位会被修剪掉 ⇒ 它下次回来算新基线（它离开期间客户端不在场）。
   */
  private taskPhaseSeen: Set<string> = new Set();
  private projectOverviewLayer: ProjectOverviewLayer | null = null;
  /**
   * 最近一次已广播的视图态（@since task_224 / S2a）—— 与项目标记层的实际可见性对账用：
   * 只有真的翻转才发 camera.viewmode（没翻转什么都不发）。初值 = 战场态。
   */
  private lastViewMode: CameraViewMode = 'battlefield';

  private dragMode: DragMode = 'none';
  private dragStartScreen: Point = { x: 0, y: 0 };
  /** 拖拽平移用屏幕空间增量：不依赖相机位姿，避免"测量-修正-再测量"反馈环导致的抖动。 */
  private dragLastScreen: Point = { x: 0, y: 0 };
  private dragStartWorld: Point = { x: 0, y: 0 };
  private draggedFar = false;
  private cameraFlushScheduled = false;
  /** 平移起手的键：右键短按 = 派单 / 移动候选；中键纯平移。 */
  private panButton: 'right' | 'middle' | null = null;
  /** 框选拖拽中的本地预览命中（task_045）：null = 当前没有拖拽。 */
  private boxPreviewIds: readonly string[] | null = null;
  /**
   * 最新选择集镜像（task_045）：右键移动指令的载荷来源。不另立真相 —— 每次 syncSelection
   * 覆盖，与 core 广播严格一致（拖拽中的预览不算选中）。
   */
  private selectedUnitIds: readonly string[] = [];

  private readonly onDispatchSubmitted = (event: Event): void => {
    const detail = (event as CustomEvent<Partial<BattlefieldDispatchDetail>>).detail;
    if (!Number.isFinite(detail?.x) || !Number.isFinite(detail?.y)) return;
    this.taskFxLayer.doubleRipple(detail.x!, detail.y!);
    this.fxRouter.play('command', detail.x!, detail.y!);
    this.bridge.soundCue('command');
  };

  constructor() {
    super(BATTLEFIELD_SCENE_KEY);
  }

  /** 当前在播的精灵特效实例数（@since v3.3，task_161；dev 观测并发上限用）。 */
  get activeFxCount(): number {
    return this.taskFxLayer?.activeFxCount ?? 0;
  }

  /** 场上单位数（@since v3.3，task_161；dev 观测触点落点用 —— 特效落在单位头上，没单位就没落点）。 */
  get unitCount(): number {
    return this.units.size;
  }

  /**
   * 对账板几何的**只读读口**（@since task_1797158869514_18）。
   *
   * why 是读口而不是快照字段：布局真相只有一块板（this.mapBoard）——
   *   这里返回的是它最近一次对账的产物；null = 还没对账 / 刚复位（场景换副本 / 回大厅）。
   * who 读：小地图（组合根经发布口拿到同一份产物，渲染口径与主画布严丝合缝）。
   */
  getMapBoardGeometry(): MapBoardGeometry | null {
    return this.mapBoardGeometry;
  }

  /**
   * 发布对账板几何（留一份在场景里供 {@link getMapBoardGeometry} 读，同时推给组合根）。
   *
   * why 既有留档又有推送：留档是**公开读口**（测试与按需读取），
   *   推送是**通知面**（组合根不用轮询就知道几何变了 ⇒ 小地图不用等下一次状态广播）。
   */
  private publishMapBoardGeometry(geometry: MapBoardGeometry | null): void {
    this.mapBoardGeometry = geometry;
    this.mapBoardGeometryPort?.publish(geometry);
  }

  /**
   * 场景启动前的显式清理（@since v3.3，task_183 / M1-09）。
   *
   * why 必须显式清：Phaser 的 `scene.start` **不重建场景实例**（SceneManager 取已有实例，
   *   见 node_modules/phaser/src/scene/SceneManager.js 的 start → bootScene）⇒ 字段初始化器
   *   只跑一次 ⇒ 同一批 board 会跨副本复用 ⇒ A 副本的残留会直接串到 B 副本。
   * why 放在 init() 而不是 create()：init() 跑在 create() 之前 ⇒ 清完之后 create() 才注入
   *   当前副本的数据（含恢复站位 applyRestoredPositions）——放 create() 会把刚灌的数据一起清掉。
   * why 是「四板各清一次」而不是清整个场景：四块板是跨副本复用的表现态真相，
   *   渲染层（taskFxLayer / unitLayer / buildingLayer …）在 shutdown 时已逐层析构，不重复回收。
   * why speechBoard 不清：它在 create() 里 new（构造期拿不到场景时钟 this.time.now），
   *   每次 create() 都是全新实例 ⇒ 天然零残留，无需清理。
   */
  init(data?: unknown): void {
    // 本次进入的副本 id（@since v3.3，task_187 / M1-13；design §2.5 破除点 #1）：
    //   从 Phaser 的 scene data 读出并**冻结**（不走全局变量 —— 那是解除单例假设的抓手）。
    //   没有 instanceId = 这次不是「进副本」（开机直接进战场）⇒ 不演进副本仪式。
    //   why 每次启动都重读：Phaser 复用场景实例 ⇒ 上一次的 instanceId 不能沿用。
    const raw = (data as { instanceId?: unknown } | undefined)?.instanceId;
    this.instanceId = typeof raw === 'string' && raw.length > 0 ? raw : null;
    // 仪式态复位（Phaser 复用场景实例 ⇒ 上一次的值不能带进下一次）：
    //   视图 / 在办任务数都是**本副本**的投影，换副本就得清零。
    this.instanceView = null;
    this.activeTaskCount = null;
    // 人设个性档案索引（@since task_210_03_02）：同样复位。
    // why：桥接层是「变了才转发」，新桥的初值是空索引 ⇒ 若这一轮人设恰好是空的
    //   （角色集体撤掉了口头禅 / 动作），它不会转发 ⇒ 场景若留着上一轮那份就会演出过期人设。
    this.personalities = new Map();
    // 快照路的「基线已建立」集合（@since task_210_03_02 / R2）：同样复位。
    // why：上一场同步过的单位，在这一场的第一份快照里出现时不该被当成「客户端在场时接的单」。
    this.taskPhaseSeen.clear();
    // 单位注册表：清 objects / restoredPositions / spawnCursor（已有析构方法，此前全仓无调用方）。
    this.units.destroy();
    // 任务表现板：清浮标（working / done / failed / awaiting 四态）。
    this.taskFx.clearAll();
    // 回放表现板：清化身 / 相位 / 占位（拖动回放时的那次 reset 走的是同一份清场逻辑）。
    this.replayBoard.reset();
    // 回放控制态（@since task_210_04）：冻结标记与未落地的镜头一并复位（场景复用 ⇒ 不能带残留）。
    this.replayPaused = false;
    this.cancelReplayFocus();
    this.cancelReplayCameraTween();
    // 地图对账板：清区域占格 / nextSlot / 上次态 / 已点亮区域（M1-08 的对称析构）。
    this.mapBoard.reset();
    // 对账板几何随之失效（@since task_1797158869514_18）：板复位了 ⇒ 没有几何可发 ⇒
    //   小地图的地块与建筑跟着清空（两板同生共死的老规矩，现在只剩一块板 ⇒ 更容易守住）。
    this.publishMapBoardGeometry(null);
    // 首个非空任务区域的取景闸门：复位（本次进场允许重新取景一次）。
    this.taskRegionFraming.reset();
    this.mapBuildings = [];
    this.failedTaskCharacterIds = new Set();
  }

  create(): void {
    this.cameras.main.setBackgroundColor(BACKGROUND_COLOR);
    this.drawWorldBounds();
    // 地面层（@since v3.3，task_078）：格网 / 四角刻度 / 边缘渐晕。
    // 必须在底板之后建（渲染次序靠 depth 与添加序双保险）。
    this.groundLayer = new GroundLayer(this, { bounds: DEFAULT_WORLD_BOUNDS });
    // 空状态不再画在世界层（@since v3.8，task_136）：战场空态改由 HUD 的专用空态层承担
    //   （雷达 + 人话 + 行动引导 + 皮肤 token）。why 挪走：世界层的提示是开发者口径
    //   （"单位来自 gateway 真实数据流"），且它没法承载可点击的行动引导。

    // 单位联动层（@since v3.4，task_092）：引导弧线（屏幕空间）+ 焦点裁决的渲染兑现。
    // 导演取景框层（task_092）：导演模式开启时中屏四角的取景框。
    // why 建在桥接层**之前**：桥一订阅总线，事件随时可能到达 —— 层必须先在场，
    //   否则第一条 focus.unit / camera.director 就会打空引用。
    this.focusLink = new FocusLinkLayer(this);
    this.directorFrame = new DirectorFrameLayer(this);

    // 桥接层先建：相机控制器的 onChange 会立刻回调它上报初始位姿。
    // ★ task_210_06 / R8：把组合根给的**世界状态读口**接上（registry 注入，缺省即没有）。
    //   why 现在接：读口只是「取当前快照」的能力，此刻接与稍后接等价 ——
    //   但**重放**必须等表现层齐了才能做（见 create() 末尾的 refresh）。
    const readState = this.registry.get(WORLD_STATE_READ_KEY) as (() => WorldState) | undefined;
    this.bridge = createWorldBridge(this, { readState });

    // 对账板几何的发布口（组合根注入；缺省即没有 ⇒ 小地图拿不到几何，但绝不炸）。
    // why 现在接：几何要等第一次对账才有内容，此刻接与稍后接等价 ——
    //   组合根（小地图）拿到口之后，场景每次对账都会推一份过来。
    this.mapBoardGeometryPort =
      (this.registry.get(MAP_BOARD_GEOMETRY_PORT_KEY) as MapBoardGeometryPort | undefined) ?? null;

    // 导演控制器（@since v3.3，task_081）：默认关闭，由 core 经 camera.director 事件开启。
    // 宿主把 Phaser 能力（补间 / 场景时钟 / 延时）注入 —— 编排逻辑本身零渲染依赖（可单测）。
    // why 建在桥接层之后、相机控制器之前：导演被开启后第一个动作就是动镜头，
    //   但那一定发生在 create() 走完之后（事件是异步到达的），此刻建它最稳。
    this.director = new DirectorController(this.directorHost());

    this.selectionBox = new SelectionBox(this);
    // 形象精灵源由组合根放在 game.registry 里（场景由 Phaser 实例化，构造器拿不到注入）。
    // 没接上 → 单位一律走占位形体（老单位 / dev 页都是这样）。
    const spriteSource = (this.registry.get(UNIT_SPRITE_SOURCE_KEY) as UnitSpriteSource | undefined) ?? null;
    this.unitLayer = new UnitLayer(this, this.units, spriteSource);

    // 任务表现层（@since v3.17，task_038）：单位头顶的 working 环 / ✓ / ! 浮标。
    // 订阅在桥接层（bridge/bus-adapter 的 syncTaskEvent 转发），场景只被驱动。
    // 精灵特效（task_161）也由这一层播（sheet 动画：庆祝 / 报错 / 上场 / 下场 / 指令 / 升级）——
    // 战场表现归一处管，不另起炉灶。
    this.taskFxLayer = new TaskFxLayer(this, this.units, this.taskFx, {
      spriteFxSources: SPRITE_FX_SOURCES,
    });

    // 代码路由特效层（@since v3.3，task_194 / AP-04）：运行时逐像素算的特效。
    // 效果源从 registry 读（组合根装配 —— 只有它认识 pixelfx，world 只认契约）。
    // 没有源（pixelfx 没加载 / 效果缺失）⇒ 本层空转 ⇒ 路由全程走 sheet 路由。
    this.codeFxLayer = new CodeFxLayer(this, readCodeFxSources(this.registry));

    // 特效路由（@since v3.3，task_194 / AP-04）：代码路由优先，播不成**静默**回落 sheet 路由
    // （DESIGN §1.3「pixelfx 加载失败 / 效果缺失 ⇒ 静默回落 sheet 路由（不弹错不少演）」）。
    // reduced-motion ⇒ 不播代码路由（沿用 world/motion.ts 的口径：每次现取，开关随时能改）。
    this.fxRouter = new FxRouter({
      codePlay: (codeKind, x, y) => this.codeFxLayer.play(codeKind, x, y),
      sheetPlay: (sheetKind, x, y) => this.taskFxLayer.playFx(sheetKind, x, y),
      hasCodeSource: (codeKind) => this.codeFxLayer.hasKind(codeKind),
      reducedMotion: () => readReducedMotion(this.registry),
    });

    // 气泡层（@since v3.3，task_076）：单位头顶的说话气泡（离线模板句库）。
    // 板子用场景时钟（this.time.now）—— 与渲染层的 tick 同一把钟，不混用墙钟。
    // 话术抽取器（@since v3.3，task_219 / IX-06）：板子与触发链**共用一份** ⇒ 跨池也不重样。
    this.speechPicker = createSpeechCopyPicker();
    this.speechBoard = new SpeechBubbleBoard({ now: () => this.time.now, picker: this.speechPicker });
    this.speechLayer = new SpeechBubbleLayer(this, this.units, this.speechBoard);
    // 触发链（@since v3.3，task_219 / IX-06）：agent 状态 → 一句话 + 闲置彩蛋的时机裁决。
    this.speechTrigger = new SpeechTrigger({ now: () => this.time.now, picker: this.speechPicker });

    // 任务建筑层（@since v3.3，task_078）：地图上的任务建筑三态 + 区域点亮。
    // 数据源是 core 广播的 missions/tasks（经桥接层 syncTasks 转发），场景只被驱动。
    this.buildingLayer = new BuildingLayer(this);

    // 依赖接力光路层（@since v3.3，task_210_02 / M1②）：与建筑层同一批状态广播驱动，
    // 画在建筑之下（区域底色之上）—— 光路从街区之间穿过。建在建筑层之后只是阅读顺序，
    // 数据源完全一致（mapBoard.sync 的真实区域 + 桥接层转发的 missions/tasks）。
    this.dependencyFlowLayer = new DependencyFlowLayer(this);

    // 回放化身层（@since v3.3，task_082）：回放节拍（经桥接层 syncReplayBeat 转发）驱动的
    // 战场重演。相位裁决在 ReplayBoard，本层只画。
    this.replayLayer = new ReplayLayer(this);

    // 氛围彩蛋（@since v3.3，task_079）：小云层 + 入夜变暖的格网。
    // 纯装饰：不发总线事件（彩蛋不改变任何业务状态）。
    this.cloudLayer = new CloudLayer(this);
    // 真实时间驱动的东西（暖色格网 + 昼夜模式）：开机直落一次，之后每分钟巡检。
    // why 开机不播换色动画：开机时观众还没看到「之前的样子」，没有「切换」可演。
    this.syncAmbience(false);
    this.warmthTimer = this.time.addEvent({
      delay: DAY_NIGHT_METRICS.pollIntervalMs,
      loop: true,
      callback: () => this.syncAmbience(true),
    });

    // 恢复站位种子（@since v3.12，task_033；@since v3.3 task_185 / M1-11 **按副本分区**）：
    //   组合根启动读档后，把**当前副本**的站位放在 game.registry 的分区键
    //   （`stratix:unit-position-seed:<instanceId>`）里；场景只取自己这一副本的那份
    //   ⇒ A 副本的位置不会漏进 B 副本（旧实现是全局单键，design §2.5 #6/#18/#22）。
    // 没接上（纯 vite dev / 读档失败）→ undefined，注册表全部按网格落位，行为与从前一致。
    // why 用 this.instanceId 优先（@since v3.3，task_190 / M1-16 验收发现的真实缺陷）：
    //   桥接层的 scope 初值恒是**默认沙盒**（它是本场景刚 new 出来的，要等下一次 state
    //   广播才拿到本次的 activeInstanceId）⇒ 切到第二个副本时 create() 读种子会读到
    //   **沙盒那份** ⇒ A 副本的单位 id 漏进 B 副本（种子键分家失效）。
    //   本次真正切进去的副本 id 是 init() 从 scene data 冻结下来的 ⇒ 以它为准；
    //   没有 instanceId（开机直接进战场）才回落桥接层 scope（= 默认沙盒，老行为不变）。
    const seedScope = this.instanceId ?? this.bridge.scope();
    const restoredPositions = resolvePositionSeed(this.registry, seedScope);
    this.units.applyRestoredPositions(restoredPositions);

    this.view = new CameraController(this.cameras.main, {
      viewport: () => ({ width: this.scale.width, height: this.scale.height }),
      worldBounds: DEFAULT_WORLD_BOUNDS,
      // 初始位姿 = 全景（@since v3.3，task_210_06 / R6）：
      //   why：过去的初态是「世界正中 + zoom=1」（CameraController 的默认值），那不是全景 ——
      //   战场（3200×2400）远大于视口，zoom=1 的视口只盖住世界正中一小块，
      //   散落在世界左上区的任务建筑（实测 x=532..887 / y=96..384）首屏**一栋都看不见**
      //   （真实服务 + 真实 UI 探针实证：scrollX=1000/scrollY=825/zoom=1 ⇒ 建筑屏幕坐标为负）。
      //   首屏不能指望「进副本仪式」的相机归位兜底：开机直接进战场时 scene data 为空
      //   ⇒ instanceId=null ⇒ 仪式不演 ⇒ 首屏位姿只能由**初始装配**决定。
      //   how：直接复用 overviewPose（唯一全景入口）与 CameraController 的 initial 位姿写入口，
      //   不另写一套缩放/钳制公式；只在初始装配时设一次 ——
      //   syncTasks / 每帧都不碰相机（不抢用户镜头），仪式 / ESC 归位 / 拖拽 / 缩放 /
      //   导演模式 / camera.moved 上报语义一律不变。
      initial: sceneInitialPose(this.viewport(), DEFAULT_WORLD_BOUNDS) ?? undefined,
      // 姿态变化两路消费：上报总线（camera.moved 合并窗口）+ 喂单位层（task_062：名字
      // 标签/气泡的低缩放自动隐藏阈值要读 zoom；只存值，可见性裁决在 presence tick）。
      onChange: (pose) => {
        this.bridge.cameraMoved(pose.center, pose.zoom);
        this.unitLayer.setCameraZoom(pose.zoom);
        this.projectOverviewLayer?.setCameraZoom(pose.zoom);
      },
    });
    // 初始位姿补报（task_057）：相机控制器构造时不回调 onChange，不补这一声的话，
    // 小地图要等到第一次交互才有视口框 —— 桥的合并窗口对首个事件直接放行（lastCameraEmitAt=null）。
    this.bridge.cameraMoved(this.view.current.center, this.view.current.zoom);
    // 初始 zoom 同样要补喂（task_062）：onChange 不回放初始姿态，不补的话名字标签的
    // 可见性要等第一次拖拽/滚轮才被纠正。
    this.unitLayer.setCameraZoom(this.view.current.zoom);
    this.projectOverviewLayer = new ProjectOverviewLayer(this, DEFAULT_WORLD_BOUNDS);
    this.projectOverviewLayer.setCameraZoom(this.view.current.zoom);

    // 进副本仪式（@since v3.3，task_187 / M1-13；design §2.2 两拍表）：
    //   本次是「进副本」（scene data 带了 instanceId）才演 —— 开机直接进战场不演（老行为不变）。
    // why 排在相机控制器之后：仪式的第一拍就要把相机送回 overviewPose（位姿真相在相机控制器）。
    if (this.instanceId) {
      this.nameplate = new InstanceNameplate(this, {
        cameraHome: (durationMs) => this.cameraHome(durationMs),
        cameraHomeNow: () => this.cameraHomeNow(),
      });
      this.nameplate.start(this.nameplateData());
    }

    // ★ task_210_06 / R8：**主动重放当前世界态**（快照早于桥订阅到达时的确定性补丁）。
    //   why 在**全部表现层与相机控制器装配之后**：重放走的是与总线同一份投影，
    //   它会调 syncUnits / syncTasks / syncInstanceView ⇒ 建筑层、光路层、单位层、
    //   相机控制器、副本名牌都得先在场（否则第一批数据打在空引用上）。
    //   why 不能在桥构造时立刻做：那时 buildingLayer / dependencyFlowLayer / 相机控制器都还没建。
    //   why 不会反复抢镜头：R7 的 FirstRegionFraming 闸门是**一次性**的 ——
    //   首帧取景之后，后续 refresh / project.changed / POST_RENDER 都不再动相机。
    this.bridge.refresh?.();

    if (typeof window !== 'undefined') {
      window.addEventListener(BATTLEFIELD_DISPATCH_SUBMITTED_EVENT, this.onDispatchSubmitted);
    }
    this.input.on('pointerdown', this.onPointerDown, this);
    this.input.on('pointermove', this.onPointerMove, this);
    this.input.on('pointerup', this.onPointerUp, this);
    this.input.on('pointerupoutside', this.onPointerUp, this);
    this.input.on('wheel', this.onWheel, this);
    // ESC 回全景（@since v3.3，task_079）：镜头编排的「归位」键。
    // why 要先问归属（@since v3.3，task_217 / IX-04）：仪式在演 ⇒ 这次 ESC 归仪式；
    //   输入框持焦 ⇒ 这次 ESC 归输入框（画布让路，镜头不动）—— 见 onEscape 的裁决。
    this.input.keyboard?.on('keydown-ESC', this.onEscape, this);
    // 任意按键 = 跳过进副本仪式（@since v3.3，task_187 / M1-13：「任意输入即跳到末态」）。
    // why 排在 ESC 之后：Phaser 先发键专属事件再发通用 'keydown'（KeyboardPlugin.update）
    //   ⇒ ESC 走 onEscape（它自己也会吃掉仪式），别的键才落到这里。
    this.input.keyboard?.on('keydown', this.onKeyDown, this);
    // 右键语义（task_045）：浏览器默认的右键菜单会吃掉 pointerup，短按判定就废了 ——
    // 顺手也让右键拖拽平移不再被菜单打断（战场是全屏画布，没有"右键菜单"的正当需求）。
    this.input.mouse?.disableContextMenu();

    this.scale.on('resize', this.onResize, this);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.onShutdown, this);
  }

  // ==========================================================================
  // WorldScenePort：state → 场景同步（由桥接层调用）
  // ==========================================================================

  syncUnits(units: readonly UnitView[]): void {
    // 退场特效要用的坐标（@since v3.3，task_161）：单位被删掉后就查不到了 —— 先记下来。
    const positionsBefore = new Map<string, Point>();
    for (const object of this.units.list()) {
      positionsBefore.set(object.id, { x: object.position.x, y: object.position.y });
    }
    const result = this.units.sync(units);
    this.unitLayer.sync();
    // 单位离场，浮标一并收掉：表现不许悬在已不存在的单位头顶（task_038）。
    for (const id of result.removed) {
      this.taskFx.clear(id);
      // 气泡同理（task_076）：单位没了，它的话也该收掉。
      this.speechLayer.clearUnit(id);
      // 退场特效（task_161）：消散演出，落在单位最后的位置上。
      const position = positionsBefore.get(id);
      if (position) this.fxRouter.play('despawn', position.x, position.y);
    }
    this.taskFxLayer.sync();
    // 话术触发链（@since v3.3，task_219 / IX-06）：在场清单交给触发链 ——
    //   离场的单位不该再驱动气泡，触发链据此把它的状态记录摘掉。
    this.speechTrigger.syncUnits(units.map((unit) => unit.id));
    // 失焦（@since v3.4，task_092）：被锁定的单位离场 → 弧线与描边一并收掉
    // （表现不许指着一个已经不存在的单位）。
    const focusedId = this.focusLink.unitId;
    if (focusedId !== null && result.removed.includes(focusedId)) {
      this.focusLink.clear();
      this.unitLayer.setFocused(null);
    }
    // 落位上报（@since v3.12，task_033）：新增单位的坐标（恢复位或网格位）发回 core 方向，
    // 由 app 层持久化订阅者防抖落库。只对新增单位发：位置真相在本层，后续移动由移动链路上报。
    for (const id of result.added) {
      const object = this.units.get(id);
      if (!object) continue;
      this.bridge.unitPosition(id, object.position.x, object.position.y);
      // 上场特效（task_161）：传送门开启，落在单位的落位点上。
      this.fxRouter.play('spawn', object.position.x, object.position.y);
    }
  }

  /**
   * 任务全景同步（@since v3.3，task_078；由桥接层转发 state 通道的 missions + tasks）。
   * 区域 = 编组任务（mission），建筑 = 角色任务（task）：三态与点亮全部由 core 的相位派生，
   * 场景只负责把结果画出来（objects/task-building 的纯映射 + objects/building-layer 的绘制）。
   */
  syncTasks(missions: readonly MissionView[], tasks: readonly CharacterTask[]): void {
    this.failedTaskCharacterIds = new Set(
      tasks.filter((task) => task.status === 'failed').map((task) => task.characterId),
    );
    const result = this.mapBoard.sync(missions, tasks);
    this.mapBuildings = result.buildings;
    // 对账产物发出去（@since task_1797158869514_18）：小地图读**这一份**几何 ⇒
    //   两边共用同一块板参与布局（不再有镜像板 ⇒ 不再有「占格错位」的可能）。
    // why 发的就是这次 result 的 regions/buildings：主画布画的与发出去的是同一个对象。
    this.publishMapBoardGeometry({ regions: result.regions, buildings: result.buildings });
    this.buildingLayer.sync(result);
    // 依赖接力光路（@since v3.3，task_210_02 / M1②）：同一份真实 missions/tasks +
    //   mapBoard 的真实区域 → 纯投影 → 光路层对账。不另造任务真相、不猜坐标
    //   （区域坐标是光路端点的唯一来源）。
    this.dependencyFlowLayer.sync(projectDependencyFlows(missions, tasks, result.regions));
    this.playTaskPointFx(result);
    // 实时落位与回放共用同一投影：无任务 / 终态回广场，工作相位落设施工位；
    // applyUnitPosition 只在投影坐标变化时启动转移补间，静止快照不会漫游。
    this.syncUnitTaskPositions(tasks, result.buildings);
    // 动画八态（@since v3.8，task_141）：快照路的任务相位 → 单位基态。
    this.syncUnitTaskPhases(tasks);
    // 在办任务数（@since v3.3，task_187 / M1-13）：副本名牌第三行。
    // why 在这里算：桥接层转发过来的 tasks **已按副本过滤**（M1-10 的 scope 过滤）
    //   ⇒ 这里的条数就是「本副本在办几条」，不需要场景再判归属。
    this.activeTaskCount = countActiveTasks(tasks);
    this.refreshNameplate();
    // 首个非空任务区域的**一次性**取景（@since v3.3，task_210_06 / R7）：
    //   放在全部表现层投影之后 —— 先把该画的画完，再决定镜头往哪儿摆。
    this.frameFirstTaskRegion(result);
  }

  /**
   * 首个非空任务区域的一次性取景（@since v3.3，task_210_06 / R7）。
   *
   * why 需要这一步（R6 之后仍不可合并 —— 父会话真实 A/B 实看图裁决）：
   *   R6 的首屏全景（zoom=0.3125）确实看得见「世界里有建筑」，但建筑被缩到几十像素、
   *   又全挤在世界左上（未归属任务区）⇒ 截图里只剩零星小点，左侧 Agent 面板与顶栏还压着它们。
   *   这里在**首批真实任务数据**到达时，把镜头一次性对到第一个非空区域，
   *   让那 10 栋 done/foundation 建筑以 1:1 的可读尺度落在画面中央。
   * why 一次性（闸门在 camera 层，可单测）：取景之后 syncTasks / 任务完成 / 单位同步 /
   *   每帧 update 都不再动相机 —— 用户的拖拽与缩放归用户，ESC 仍回 R6 全景。
   * why 缩放不放大过 1：`regionFocusPose` 的 zoom 上限是既有 DEFAULT_ZOOM(1)
   *   （再放大区域就钻到 HUD 面板后面去了），世界边界钳制仍由 CameraController 负责。
   */
  private frameFirstTaskRegion(result: MapSyncResult): void {
    const region = this.taskRegionFraming.peek(result.regions, result.buildings.length);
    if (!region) return;
    const pose = regionFocusPose(this.viewport(), {
      x: region.x,
      y: region.y,
      width: region.width,
      height: region.height,
    });
    // 视口还没布局好 ⇒ 位姿算不出来 ⇒ 不消耗这次机会，等下一批数据再取景。
    if (!pose) return;
    this.taskRegionFraming.commit();
    this.setProjectOverviewVisible(false);
    this.view.apply(pose);
    // 位姿上报：小地图的视口框得跟上这次取景。
    // why 要显式补发：onChange 的 camera.moved 可能落在桥接层的合并窗口（120ms）里被吞掉
    //   ⇒ 不补发的话小地图的框会停在旧的全景位姿上（与 syncCameraCenter 同一口径）。
    this.scheduleCameraFlush();
  }

  /**
   * 活跃副本视图同步（@since v3.3，task_187 / M1-13；由桥接层转发 state 通道的实例视图）。
   *
   * why 场景只存不解释：视图是 core 的事实（注册表的投影）⇒ 场景只把它画成名牌，
   *   不自己从整份清单里挑「哪个是活跃副本」（那是转发层的活，见 bridge/bus-adapter）。
   */
  syncInstanceView(view: ProjectInstanceView | null): void {
    this.instanceView = view;
    this.refreshNameplate();
  }

  /**
   * 项目标记可见性的**唯一写口**（@since task_224 / S2a）：改完立刻对账视图态 ——
   * 场景里任何一处要显示 / 隐藏项目标记都只能走这里，不许绕过去直接调标记层的 setVisible
   * （绕过去 HUD 就会停在错的态上）。本方法不决定显不显示，只负责「改 + 对账」。
   */
  private setProjectOverviewVisible(visible: boolean): void {
    if (this.projectOverviewLayer) this.projectOverviewLayer.setVisible(visible);
    this.emitCameraViewMode();
    // 待办徽标对账（task_223 / S5）：进总览 ⇒ 全部收起；回战场 ⇒ 按最近一份清单重新对账。
    this.syncQueuedBadges();
  }

  /**
   * 总览 / 战场翻转时经桥接层广播 camera.viewmode（@since task_224 / S2a）；没翻转什么都不发。
   * 态的定义 = 项目标记层此刻可不可见（可见 = 总览态，不可见 = 战场态）；
   * 真相在世界层，core 状态机不消费这条事件（不写 WorldState）。
   */
  private emitCameraViewMode(): void {
    const mode: CameraViewMode = this.projectOverviewLayer?.visible === true ? 'overview' : 'battlefield';
    if (mode === this.lastViewMode) return;
    this.lastViewMode = mode;
    this.bridge.cameraViewMode(mode);
  }

  syncProjectOverview(items: readonly ProjectOverviewItem[]): void {
    // 待办徽标的数据源（task_223 / S5）：只存引用，解析在 syncQueuedBadges。
    this.lastProjectOverviewItems = items;
    if (this.projectOverviewLayer) this.projectOverviewLayer.sync(items);
    // 待办徽标对账（task_223 / S5）：清单变了，单位身旁的排队数跟着对一次账。
    this.syncQueuedBadges();
    // 视图态对账（task_224 / S2a）：标记清单本身不改变态，但这是标记层被驱动的时点之一 ——
    // 末尾统一补一次，保证 HUD 听到的态与标记层的实际可见性一致（没翻转什么都不发）。
    this.emitCameraViewMode();
  }

  /**
   * 最近一次 syncProjectOverview 收到的总览项（@since task_223 / S5）—— 待办徽标的数据源。
   * why 只存引用不解释：哪个单位排着几条是 core 的事实（AtlasUnitSummary.queuedTaskCount），
   *   场景不另算一份；视图态翻转（进总览 / 回战场）时要拿它重新对账，所以得留住最近这份。
   * 初值 = 空数组 = 还没收到过清单（一个徽标都不画，不猜）。
   */
  private lastProjectOverviewItems: readonly ProjectOverviewItem[] = [];

  /**
   * 把当前副本各单位的排队数喂给待办徽标（task_223 / S5）。数据只认 ProjectOverviewItem.units
   * （非当前副本为 null ⇒ 不画）。
   *
   * 画不画、写什么字的裁决全在 objects/task-fx 的 shouldShowQueuedBadge / queuedBadgeLabel；
   * 本方法只做两件事：把当前副本的单位摘要翻译成徽标输入（形状 = QueuedBadgeEntry），
   * 以及把「此刻在不在总览态」一并递给表现层（总览态一个都不画）。
   * 两个调用时点：清单同步（syncProjectOverview）与项目标记显隐的唯一写口
   * （setProjectOverviewVisible —— 它覆盖两种翻转：进总览 ⇒ 全部收起，回战场 ⇒ 重新对账）。
   */
  private syncQueuedBadges(): void {
    const units = this.lastProjectOverviewItems.find((item) => item.current)?.units ?? [];
    const entries = units.map((unit) => ({
      unitId: unit.id,
      status: unit.status,
      queuedCount: unit.queuedTaskCount,
    }));
    // why 可选链而不是硬调用：这两条驱动路径（清单同步 / 显隐写口）也是既有镜头夹具的必经之路 ——
    //   那些夹具拿的是没走 create() 的裸场景（任务表现层不存在），或只桩了各自用得到的方法；
    //   拿不到对账口就没有徽标可画，静默跳过。生产路径上该层在 create() 里先于第一次对账建成，
    //   对账照常执行。
    this.taskFxLayer?.syncQueuedBadges?.(entries, {
      overview: this.projectOverviewLayer?.visible === true,
    });
  }

  /**
   * 人设个性档案索引同步（@since task_210_03_02；由桥接层转发 state 通道的 characters）。
   *
   * why 只存引用：解析口径在 core（唯一事实源），场景不重写一份、不改写内容。
   * why 不解析 persona 文本：persona 是自由文本，解析规则在 core/theme/personality.ts ——
   *   world 再写一份 startsWith 就会慢慢漂移。
   */
  syncPersonalities(index: ReadonlyMap<string, PersonalityProfile>): void {
    this.personalities = index;
  }

  /** 某角色的人设画像（没有这个角色 / 没有个性声明 → undefined）。 */
  private personalityOf(characterId: string | null | undefined): PersonalityProfile | undefined {
    if (!characterId) return undefined;
    return this.personalities.get(characterId);
  }

  /**
   * 任务点的演出（@since v3.3，task_077 / DEMO-PLAN §4）：
   *   - 任务被**认领**（地基 → 施工）→ 3D 翻卡（背面灰 → 正面亮色 + 图标）；
   *   - 任务**完成**（→ 完工）→ 插旗（旗杆升起 + 旗面 Back.Out 弹性展开，旗子驻留）。
   * why 挂在状态同步上：认领 / 完成都是**状态跳变**，而跳变正是 MapBoard 的产物
   *   （它记着上次的相位）—— 场景不自己比对状态，只把跳变翻译成演出。
   */
  private playTaskPointFx(result: MapSyncResult): void {
    if (result.claimedBuildingIds.length === 0 && result.completedBuildingIds.length === 0) return;
    const byId = new Map(result.buildings.map((building) => [building.id, building]));

    for (const id of result.claimedBuildingIds) {
      const building = byId.get(id);
      if (!building) continue;
      // 卡片浮在建筑上方（卡片比楼小，叠在楼上会糊在一起）。
      this.taskFxLayer.flipCard(building.x, building.y - BUILDING_SIZE);
      this.bridge.soundCue('claim');
    }

    for (const id of result.completedBuildingIds) {
      const building = byId.get(id);
      if (!building) continue;
      // 旗子插在建筑脚下（旗杆从地面升起）。
      this.taskFxLayer.raiseFlag(id, building.x, building.y + BUILDING_SIZE / 2);
      // 庆祝特效（task_161）：任务建筑完工 —— 彩带落在楼顶。
      this.fxRouter.play('celebrate', building.x, building.y - BUILDING_SIZE);
      this.bridge.soundCue('complete');
    }
  }

  /** 空状态提示：居中置于世界中心，首单位接入即隐藏（零假数据，不是种子单位）。 */

  syncSelection(selection: SelectionState): void {
    // 选择集镜像（task_045）：右键移动的载荷来源，与广播严格一致。
    this.selectedUnitIds = selection.unitIds;
    this.unitLayer.setSelection(selection.unitIds, selection.previewUnitIds);
    // 拖拽中的本地预览优先于状态投影（状态里的 previewUnitIds 恒空 —— 预览不出总线）：
    // 广播会重置预览集，拖拽未结束时补一次本地预览，弱色圈不至于闪没。
    if (this.boxPreviewIds) this.unitLayer.setPreviewHighlights(this.boxPreviewIds);
  }

  /**
   * 单位位置同步（@since v3.21，task_045；由桥接层转发 world 通道的 unit.position）。
   * 来源两路：runtime 广播的右击移动编队终值（→ tween 过渡）；场景自己上报的回环
   * （新单位落位，位置相同即 no-op）。浮标跟人走：位置真相已更新，表现层重对账一次。
   */
  syncUnitPosition(unitId: string, x: number, y: number): void {
    this.unitLayer.applyUnitPosition(unitId, x, y);
    this.taskFxLayer.sync();
  }

  /**
   * 单位说话状态（@since v3.37，task_062；由桥接层转发 world 通道的 unit.speaking）。
   * app 层 chat-service 在流式期间发 true / 收尾发 false —— 场景只转交给单位层
   * （头顶「···」气泡起止），不持有第二份状态。
   *
   * why 也喂给话术触发链（@since v3.3，task_219 / IX-06）：流式吐字 = agent 处在
   *   「LLM 吞吐中」⇒ 该冒一句「正在吐字…」。触发链是状态的**唯一**持有者，
   *   场景不自己存这份状态（存两份 = 两份真相）。
   */
  syncUnitSpeaking(unitId: string, speaking: boolean): void {
    this.unitLayer.setSpeaking(unitId, speaking);
    this.speechTrigger.setSpeaking(unitId, speaking);
  }

  /**
   * 相机跳转（@since v3.33，task_057；由桥接层转发 world 通道的 camera.center）。
   * 小地图点击/拖拽的目标点：保持 zoom 只动中心，落位仍过 camera-math 的视口钳制
   * （apply 内部）；位姿真变了才回调 onChange → cameraMoved（合并窗口照常）。
   * 拖拽小地图是连续一串 center —— 每次都补排一次 flush：合并窗口吞掉的末位姿
   * 在停手后 ~CAMERA_EVENT_INTERVAL_MS 内补发（同滚轮的 scheduleCameraFlush 口径），
   * 小地图视口框才不会停在倒数第二帧。
   */
  syncCameraCenter(x: number, y: number): void {
    this.setProjectOverviewVisible(false);
    this.view.apply({ center: { x, y }, zoom: this.view.current.zoom });
    this.scheduleCameraFlush();
  }

  syncCameraOverview(): void {
    this.releaseFollow();
    this.releaseDirector();
    this.view.clearOvershoot();
    this.rubberOffset = { x: 0, y: 0 };
    this.cameraHome(CAMERA_METRICS.moveDurationMs);
  }

  /**
   * 离开总览回战场（@since task_224 / S2a；由桥接层转发 world 通道的 camera.exit-overview）。
   * 总览态下顶栏品牌位的「返回战场」与总览态下的 ESC 都走这里：收尾与 syncCameraOverview 同一组
   * （解除跟随 / 导演让位 / 清橡皮筋），隐藏项目标记，再把镜头补间到战场。
   * 落点**不伪造坐标**，照 syncDemoFocus 的回退链：任务建筑区的第一栋 → 第一个单位 → 世界中心；
   * 不高亮建筑（那是演示聚焦的 affordance，syncDemoFocus 一字不动）。
   * 只动镜头与项目标记的可见性，不退出项目、不改任何任务状态。
   */
  syncCameraExitOverview(): void {
    this.releaseFollow();
    this.releaseDirector();
    this.view.clearOvershoot();
    this.rubberOffset = { x: 0, y: 0 };
    this.setProjectOverviewVisible(false);
    const target: Point =
      this.mapBuildings[0]
      ?? this.units.list()[0]?.position
      ?? {
        x: DEFAULT_WORLD_BOUNDS.x + DEFAULT_WORLD_BOUNDS.width / 2,
        y: DEFAULT_WORLD_BOUNDS.y + DEFAULT_WORLD_BOUNDS.height / 2,
      };
    this.tweenCameraTo({ center: target, zoom: CAMERA_METRICS.demoFocusZoom });
    this.scheduleCameraFlush();
  }

  /**
   * 镜头震动（@since v3.3，task_080；由桥接层转发 world 通道的 camera.shake）。
   * 里程碑大字落下时的一记小震：走 Phaser 相机的 shake 效果 —— 它在渲染期给相机矩阵加偏移，
   * 不动 scroll，故与 CameraController 的位姿写入互不干扰（相机停哪儿，震的就是哪儿）。
   * 参数已由 core 的 clampShake 钳过（时长 ≤ 500ms、强度 ≤ 2% 视口），这里不再二次判断。
   */
  syncCameraShake(durationMs: number, intensity: number): void {
    this.cameras.main.shake(durationMs, intensity);
  }

  /**
   * 任务生命周期 → 战场表现（@since v3.17，task_038；由桥接层转发 task.started/completed/failed）。
   * 事件带 characterId，战场认单位：applyTaskFxEvent 反查 + 落板，表现层对账重画。
   */
  syncTaskEvent(task: CharacterTask, phase: TaskFxPhase): void {
    const hitUnitIds = applyTaskFxEvent(this.taskFx, this.units.list(), task, phase);
    // 动画八态（@since v3.8，task_141）：任务生命周期 → 单位的动画基态。
    //   开工 → 工作态（前倾 + 微颤 + 头顶进度弧）；
    //   完成 → 收工站直（庆祝演出是**正交瞬态**，由 triggerCompleted 单独起拍）；
    //   失败 → 卡住态（❗ + 灰度 + 抖动，驻留到下一条任务事件）；
    //   挂起（awaiting_approval）→ 待裁决相位（emote 行 + 头顶问号）——
    //   此前是撤相位（挂起不算忙，core 已回收 busy），但那样「在等你批」在画面上完全看不出来；
    //   忙闲口径不变（挂起仍不算忙，见 unit-animation 的 resolveBase），变的是**表现相位**。
    //
    // why 事件与快照两路都走同一块相位板：一次跳变只演一次庆祝（板按 taskId 去重），
    //   谁先到都行（本地直连模式事件先到，远程模式快照先到）。
    for (const unitId of hitUnitIds) {
      const next: UnitTaskPhase =
        phase === 'started'
          ? 'running'
          : phase === 'completed'
            ? 'completed'
            : phase === 'failed'
              ? 'failed'
              : phase === 'awaiting_approval'
                ? 'awaiting_approval'
                : 'none';
      const transition = this.unitLayer.setTaskPhase(unitId, next, task.id);
      // 人设个性动作（@since task_210_03_02）：角色声明了动作 + 此刻正是它的上演时刻
      //   ⇒ 起一次叠加姿态（敬礼 / 转圈 / 挠头）。
      // why 用 transition 卡一道：同一事件被事件路与快照路各送一次时只演一次。
      const cue = gestureCueFor(this.personalityOf(task.characterId), phase, transition);
      if (cue) this.unitLayer.triggerGesture(unitId, cue);
      // 完成演出（@since v3.3，task_075）：任务落到谁头上，谁就 squash → 跳 20px → 落地星尘。
      //   'unchanged' = 这单已经演过（快照路先到并演掉了）→ 不重复演。
      if (next === 'completed' && transition !== 'unchanged') {
        this.unitLayer.triggerCompleted(unitId);
      }
      // 精灵特效（@since v3.3，task_161）：任务完成 → 庆祝；报错 → 冲击爆闪。
      //   播什么由 fxKindForTaskPhase 裁决（映射只有一处），落在干活的那个单位脚下。
      const fxKind = fxKindForTaskPhase(phase);
      if (fxKind) {
        const unit = this.units.get(unitId);
        if (unit) this.fxRouter.play(fxKind, unit.position.x, unit.position.y);
      }
    }
    this.taskFxLayer.sync();
  }

  /**
   * 当前任务快照 → 实时单位落位。投影只输出目标点，移动表现仍走既有单位层：
   * 同一目标幂等，不同设施目标才产生「在路上」的转移补间。
   */
  private syncUnitTaskPositions(
    tasks: readonly CharacterTask[],
    buildings: readonly MapBuilding[],
  ): void {
    for (const unit of this.units.list()) {
      if (!unit.characterId) continue;
      const pose = unitPoseForTasks(unit.characterId, tasks, buildings, DEFAULT_WORLD_BOUNDS);
      this.unitLayer.applyUnitPosition(unit.id, pose.x, pose.y);
    }
  }

  /**
   * 任务清单 → 单位动画相位（@since v3.8，task_141；快照路）。
   *
   * why 需要这一路：真相持有者（gateway / service 进程）里的 core 才发 task.* 事件，
   *   视图壳（远程模式）只拿到**全量快照**（WorldState.tasks —— 与任务面板同源的那份清单）。
   *   没有这一路，远程壳上「派了活儿的单位」不会动。
   *
   * 口径：只有 running 才算在干活（与 core 的 busy 派生一致）；completed 只在**跳变**时演庆祝
   *   （客户端不在场时收到的旧完成单不补演）；failed 驻留（❗ 挂着，与 task-fx 同款语义）。
   *
   * @since mission_1796617749529_82：本方法同时是**快照路任务气泡的触发点** ——
   *   相位跳变 → 任务生命周期信号（objects/speech-trigger.ts 的 snapshotTaskSpeechSignal）
   *   → 与事件路共用的那一份判断（applyTaskSpeechSignal）。
   */
  private syncUnitTaskPhases(tasks: readonly CharacterTask[]): void {
    /** 本轮仍在场、且认了角色的单位（离场的单位下次回来算新基线）。 */
    const alive = new Set<string>();
    for (const unit of this.units.list()) {
      if (!unit.characterId) continue;
      alive.add(unit.id);
      const view = taskPhaseView(tasks, unit.characterId);
      // 没有前相位就不落 'completed'：客户端不在场 → 不补演庆祝（免得开局集体跳一下）。
      const next: UnitTaskPhase =
        view.phase === 'completed' && !this.unitLayer.hasTaskPhase(unit.id) ? 'none' : view.phase;
      // 「此前是否被同步过」要在落板**之前**取：它决定这次跳变是不是客户端在场时发生的
      //   （快照路没有事件时刻可依据，只有「基线是否已建立」这一条线索）。
      const seenBefore = this.taskPhaseSeen.has(unit.id);
      const transition = this.unitLayer.setTaskPhase(unit.id, next, view.taskId);
      this.taskPhaseSeen.add(unit.id);
      if (transition === 'entered-completed') {
        this.unitLayer.triggerCompleted(unit.id);
      }
      // 任务生命周期气泡（@since mission_1796617749529_82）：快照路的相位跳变 → 同一个信号
      //   → 事件路与快照路共用的那一份判断（applyTaskSpeechSignal）。
      // why 需要这一路：正式形态（远程模式）下**事件路是空的** —— gateway 下行白名单
      //   （src/stratix-gateway/api/websocket/world-sync/protocol.ts 的 PUSHABLE_WORLD_EVENT_TYPES）
      //   里没有 task.* ⇒ core 的 task.started / completed / failed 到不了视图壳
      //   ⇒ 「派活 / 开工 / 完成 / 报错」的通用气泡一次都不出现。
      // why 判断放在 objects/speech-trigger.ts（不在这里拄一份）：两条路共用一份口径 ——
      //   拄两份 ⇒ 迟早漂移（口头禅只在事件路接就是这么漏的）。
      // why 首帧不补说：seenBefore = false ⇒ 这是客户端的第一份快照 ⇒ 存量状态不当新事件播报
      //   （与 snapshotGestureCueFor 同一把钥匙）。
      const signal = snapshotTaskSpeechSignal(next, transition, seenBefore);
      if (signal !== null) {
        this.applyTaskSpeechSignal([unit], unit.characterId, signal);
      }
      // 人设个性动作（@since task_210_03_02 / R2）：快照路的手势闸门统一走
      //   snapshotGestureCueFor（敬礼=开工 / 转圈=完工 / 挠头=搞砸；
      //   客户端不在场时不补演 —— 首次同步的 'seeded' 不演）。
      const cue = snapshotGestureCueFor(
        this.personalityOf(unit.characterId),
        next,
        transition,
        seenBefore,
      );
      if (cue) this.unitLayer.triggerGesture(unit.id, cue);
    }
    // 离场的单位下次回来算新基线（它离开期间发生的相位，客户端不在场 ⇒ 不补演）。
    for (const id of Array.from(this.taskPhaseSeen)) {
      if (!alive.has(id)) this.taskPhaseSeen.delete(id);
    }
  }

  /**
   * 完工口头禅（@since task_210_03_02 / R2）：角色声明了口头禅 → 说自己的那句
   *   （显式文案气泡 speechLayer.speakText）+ 记一次活动（speechTrigger.noteActivity）；
   *   没声明 → 什么也不做，返回 false（调用方据此回落通用事件池文案）。
   *
   * why 事件路与快照路共用这一份判断：抄两份 ⇒ 两条路的口径迟早漂移
   *   （R1 的口头禅只在事件路接，远程模式下永远不出现 —— 就是这么漏的）。
   * why 快照路**会**回落通用句池（@since mission_1796617749529_82）：
   *   R2 的口径是「快照路不得新增任何通用事件池气泡」，现由本任务推翻 ——
   *   远程模式（正式形态）下事件路是空的 ⇒ 通用气泡一次都不出现（真实缺陷）；
   *   快照路与事件路必须**同句池**（否则两路看到的文案不是一套）。
   *
   * @returns 该单位是否说了口头禅（true = 说了；false = 没声明，什么也没做）
   */
  private speakCatchphraseOnComplete(
    unitId: string,
    characterId: string | null | undefined,
  ): boolean {
    const line = completionLineFor(this.personalityOf(characterId));
    if (line === null) return false;
    this.speechLayer.speakText(unitId, line);
    this.speechTrigger.noteActivity();
    return true;
  }

  /**
   * 任务生命周期 → 说话气泡（**事件路与快照路共用这一份判断**）。
   * 由桥接层转发 task.queued / started / completed / failed。事件带的是 characterId，
   * 战场认单位 —— 按 characterId 反查，命中的单位各自冒一句（句库见 core/theme/bubble-copy.ts）。
   * 频率规则（同屏 ≤3 / 同单位 5s 冷却）由气泡板裁决，本层只管「谁说」。
   *
   * why 分两路（@since task_219）：**状态键**交给触发链裁决时机（沉降期 + 同状态节流），
   *   **事件键**直接冒一句（完成 / 报错是瞬时事件，节流只会让它迟到）。
   *   状态键走触发链还有一个好处：「接了活」常常几百毫秒后就变成「开工了」——
   *   两句连着冒会互相打脸，触发链的沉降期会把前一句作废。
   *
   * @since mission_1796617749529_82：本方法只负责**把话语键归一成任务生命周期信号**，
   *   真正「说什么 / 什么时候说」在 {@link applyTaskSpeechSignal}（事件路与快照路共用）。
   */
  syncTaskSpeech(task: CharacterTask, kind: SpeechKey): void {
    const units = this.units.list().filter((unit) => unit.characterId === task.characterId);
    if (units.length === 0) return;
    const signal = taskSpeechSignalForKey(kind);
    if (signal !== null) {
      // 任务生命周期键 → 事件路与快照路共用的那一份判断。
      this.applyTaskSpeechSignal(units, task.characterId, signal);
      return;
    }
    // 非任务生命周期的键（'move' / 'select' / 'support'）：状态归零 + 直接走句池。
    for (const unit of units) {
      this.speechTrigger.setThinking(unit.id, false);
      this.speechTrigger.setBusy(unit.id, false);
      this.speechLayer.speak(unit.id, kind);
    }
    this.speechTrigger.noteActivity();
  }

  /**
   * 任务生命周期信号 → 气泡（**事件路与快照路共用这一份** —— 唯一写口）。
   *
   * ★ why 两路共用一份（@since mission_1796617749529_82）：
   *   正式形态（远程模式，main-entry 默认开）下 **事件路是空的** ——
   *   gateway 下行白名单（src/stratix-gateway/api/websocket/world-sync/protocol.ts 的
   *   PUSHABLE_WORLD_EVENT_TYPES）里没有 task.* ⇒ core 的 task.started / completed / failed
   *   到不了视图壳 ⇒ 「派活 / 开工 / 完成 / 报错」的通用气泡一次都不出现。
   *   快照路有这份数据（snapshot.state 里的 WorldState.tasks）⇒ 把「相邻快照的相位跳变」
   *   归一成同一个生命周期信号，走**同一份**判断 ⇒ 两路的话、频率、文案池完全一致。
   *   抄两份 ⇒ 两条路的口径迟早漂移（口头禅只在事件路接、远程模式下永远不出现 —— 就是这么漏的）。
   *
   * ★ 频率规则天然一致（不绕过）：
   *   - 状态键（派活 / 开工）→ 喂 {@link SpeechTrigger}（沉降期 + 同状态节流都在那里）；
   *   - 事件键（完成 / 报错）→ 走气泡板（同屏 ≤3 / 同单位 5s 冷却都在那里）；
   *   两路用的是**同一块板**，节奏逐字一致。
   *
   * @param units 说话单位（事件路 = 该角色的全部单位；快照路 = 相位跳变的那个单位）
   * @param characterId 角色 id（口头禅按角色取）
   * @param signal 任务生命周期信号（口径在 objects/speech-trigger.ts）
   */
  private applyTaskSpeechSignal(
    units: readonly UnitObject[],
    characterId: string | null | undefined,
    signal: TaskSpeechSignal,
  ): void {
    if (units.length === 0) return;
    const action = taskSpeechActionFor(signal);
    // 口头禅那次已经记过活动了（@since task_210_03_02 / R2）⇒ 末尾不重复记。
    let activityNoted = false;
    for (const unit of units) {
      if (action.type === 'state') {
        // 状态键：接了活还没开工 —— 状态由触发链持有，本层只喂信号。
        if (action.state === 'thinking') {
          this.speechTrigger.setThinking(unit.id, true);
          continue;
        }
        // 开工了 —— 「工作中」是 agent 自述口吻（状态池）。
        this.speechTrigger.setThinking(unit.id, false);
        this.speechTrigger.setBusy(unit.id, true);
        continue;
      }
      // 完成 / 报错：任务结束 ⇒ 这个单位不再忙也不再思考（状态归零）。
      this.speechTrigger.setThinking(unit.id, false);
      this.speechTrigger.setBusy(unit.id, false);
      // 完工台词（@since task_210_03_02）：角色声明了口头禅 ⇒ 说自己的那句（显式文案气泡）；
      //   没声明 ⇒ 照旧走通用事件池文案（speak(unit.id, action.key)）。
      // why 只有 'complete' 走口头禅：口头禅是「收工」的话，报错时说它不合情境。
      // why 走共享方法（@since task_210_03_02 / R2）：事件路与快照路同一份判断，不许抄两份。
      if (action.key === 'complete' && this.speakCatchphraseOnComplete(unit.id, characterId)) {
        activityNoted = true;
        continue;
      }
      this.speechLayer.speak(unit.id, action.key);
    }
    // 事件气泡也是「有事发生」—— 闲置彩蛋的静默门槛看它。
    if (action.type === 'event' && !activityNoted) this.speechTrigger.noteActivity();
  }

  /**
   * 导演镜头事件（@since v3.3，task_081；由桥接层转发 task.started / completed / failed）。
   *
   * 事件点 = **干活的那个单位**所在的位置（任务按 characterId 落到人身上，
   *   战场认单位的方式与气泡系统同口径）。找不到对应单位 → 没有点可看，
   *   传 null（导演据此不动镜头；报错仍会闪一次红光）。
   */
  syncDirectorEvent(task: CharacterTask, kind: DirectorEventKind): void {
    const unit = this.units.list().find((item) => item.characterId === task.characterId);
    const target = unit ? { x: unit.position.x, y: unit.position.y } : null;
    this.director.receive(kind, target);
  }

  /**
   * 导演模式开关（@since v3.3，task_081；由桥接层转发 core → world 的 camera.director 事件）。
   * 开启 = 镜头交给导演；关闭 = 完全交还手动（导演停手，在飞的补间一并撤掉）。
   */
  syncDirectorMode(enabled: boolean): void {
    // 导演接管镜头 → 跟随镜头让位（两者不能同时写镜头）。
    if (enabled) this.releaseFollow();
    this.director.setEnabled(enabled);
    // 取景框（@since v3.4，task_092）：导演接管镜头时，中屏四角出现取景框标识 ——
    // 画面回显「镜头已经不是你的了」（L3 层提示）。关掉导演 → 取景框收掉。
    this.directorFrame.setEnabled(enabled);
    this.directorFrame.sync(this.viewport());
  }

  /**
   * 角色升级（@since v3.3，task_161；由桥接层转发 world 通道的 level.up）。
   * 战场认单位的方式与任务事件一致：按 characterId 反查 → 在该单位脚下播治疗光环。
   * 角色不在场上（没接单位 / 已退场）→ 没有落点，不播（不凭空造位置）。
   */
  syncLevelUp(characterId: string, _toLevel: number): void {
    const unit = this.units.list().find((item) => item.characterId === characterId);
    if (!unit) return;
    this.fxRouter.play('levelUp', unit.position.x, unit.position.y);
  }

  syncExpGained(characterId: string, amount: number): void {
    for (const unit of this.units.list()) {
      if (unit.characterId === characterId) this.taskFxLayer.showExpGained(unit.id, amount);
    }
  }

  /**
   * 单位联动（@since v3.4，task_092；由桥接层转发 world 通道的 focus.unit）。
   *
   * HUD 事件轨条目点击 → 被点单位**描边高亮**（霓虹描边 + 呼吸）+ 左下事件轨到中屏单位的
   * **引导弧线**（800ms 淡入，镜头移动实时跟随）。
   * 再次点击同一条 = 取消锁定（弧线收掉、描边褪掉 —— 规格「持续到失焦/再次点击」）；
   * 被锁定的单位离场 = 失焦（同样收掉，见 syncUnits）。
   */
  syncFocusUnit(unitId: string): void {
    const outcome = this.focusLink.focus(unitId);
    if (!outcome.changed) return;
    // 描边高亮跟着焦点走（outcome.unitId 为 null = 已取消 → 描边褪掉）。
    this.unitLayer.setFocused(outcome.unitId);
  }

  /**
   * 单位聚焦（@since v3.3，task_218 / IX-05；由桥接层转发 world 通道的 unit.focus）。
   *
   * HUD agent 卡片点「聚焦」⇒ **把镜头对到该单位**（一次性跳转，不开跟随）。
   * 与 syncFocusUnit（focus.unit）的分工不混淆：本条只**动镜头**；描边 + 引导弧线
   * 归 focus.unit（那是单位联动，不碰相机）。
   *
   * why 坐标解析在这里：core / hud 都不持有坐标真相（位置归世界层自治）⇒ unitId → 世界点
   * 的换算只能在战场侧做（core 转成 camera.center 反而做不到 —— 它手里没有坐标）。
   *
   * 找不到单位（离场 / 不在当前副本）⇒ 不动镜头（**不猜**位置）。
   */
  syncUnitFocus(unitId: string): void {
    const unit = this.units.get(unitId);
    if (!unit) return;
    // 手动优先（task_081）：用户主动点了「聚焦」⇒ 导演让位。
    this.releaseDirector();
    // 聚焦是一次性跳转 ⇒ 解除跟随（跟随态下镜头会继续追着旧目标跑，与「对到它身上」矛盾）。
    this.releaseFollow();
    this.tweenCameraTo({
      center: { x: unit.position.x, y: unit.position.y },
      zoom: this.view.current.zoom,
    });
  }

  /**
   * 指定文案气泡（@since v3.3，task_076；由桥接层转发 world 通道的 unit.bubble）。
   * 原话已经定好（例如「收到」「来了来了」）—— 按原话冒泡，不抽句库。
   */
  syncUnitBubble(unitId: string, text: string): void {
    this.speechLayer.speakText(unitId, text);
  }

  /**
   * 回放节拍（@since v3.3，task_082；由桥接层转发 world 通道的 replay.beat）。
   *
   * 战场怎么演这一拍：
   *   ① reset → 清场（化身收掉，拖回早的时刻不能叠着后来的画面）；
   *   ② 落化身 → 优先站在**真实单位**的位置（角色还在场上就站在他那儿），
   *      角色不在场 → 走稳定槽位（同一角色每次回放落在同一格）；
   *   ③ 完成 → 插旗（复用 task_077 的旗子；key 带时刻 → 每次重演都插得出来）；
   *   ④ 镜头 → 跟到这一拍的角色身上（**自动导演镜头**；化身铺在网格上，
   *      镜头不跟就等于什么也没演）；
   *   ⑤ 气泡 → **半频**（REPLAY_METRICS.bubbleEveryN = 每 2 拍才冒一次），
   *      走既有气泡系统（离线模板句库 + 同屏上限 + 同单位冷却）。
   *
   * why 气泡挂在「回放锚点」而不是真实单位上：回放演的是**历史**角色 ——
   *   他今天多半已经不在战场上了。气泡必须挂在说话方头上（凭空造单位 = 骗观众），
   *   所以用 `replay:<characterId>` 当说话方 id，位置由回放化身给（锚点覆盖）。
   */
  syncReplayBeat(beat: ReplayBeat): void {
    // 控制拍（@since task_210_04，M1④）：pause / resume / exit —— 只动表现层，
    //   绝不碰真实单位 / 任务相位 / 总线（控制拍不进回放态板 ⇒ 不产生化身）。
    if (beat.control) {
      if (beat.control === 'pause') this.setReplayPaused(true);
      else if (beat.control === 'resume') this.setReplayPaused(false);
      else this.exitReplayPresentation();
      return;
    }
    if (beat.kind === 'reset') {
      // 清场（seek / load 的清场语义）：顺手把「还没落地的镜头」与「在飞的镜头」收掉 ——
      //   否则拖动时间轴后镜头还会自己飞到上一轮的位置（语义也不该混成「每次 seek 回全景」）。
      this.cancelReplayFocus();
      this.cancelReplayCameraTween();
      this.clearReplayStage();
      return;
    }
    const avatar = this.replayBoard.apply(beat);
    if (!avatar) return;

    const unit = this.units.list().find((item) => item.characterId === avatar.characterId);
    const building = beat.taskId
      ? this.mapBuildings.find((item) => item.id === beat.taskId) ?? null
      : null;
    if (building) this.buildingLayer.highlight(building.id);
    // 站位投影优先（@since mission_1796651148231_9）：拍里带了投影 ⇒ 化身站投影位置
    //   （手动摆位压过设施锚点）；没带 ⇒ 沿用老口径（建筑锚点 → 真实单位位置 → 稳定槽位）。
    const position = avatar.pose
      ? { x: avatar.pose.x, y: avatar.pose.y }
      : building ?? replayAvatarPosition(
          avatar,
          unit ? unit.position : null,
          DEFAULT_WORLD_BOUNDS
        );
    this.replayLayer.upsert(avatar, position);

    // 自动导演镜头：镜头跟到这一拍的角色身上（合并到帧末落位 —— 见 focusReplay）。
    this.focusReplay(position);

    // 气泡锚点：角色不在场上时，气泡挂在回放化身头顶。
    const anchorId = replayAnchorId(avatar.characterId);
    this.speechLayer.setAnchor(anchorId, position);

    if (avatar.phase === 'done') {
      // 插旗（复用 task_077 的旗子：驻留式成就陈列）。
      this.taskFxLayer.raiseFlag(`replay:${avatar.characterId}:${avatar.at}`, position.x, position.y + 10);
    }

    // 半频气泡：每 N 拍才冒一次（规格钦定 2）。计数在 reset 时归零（一次回放一套节奏）。
    this.replayBubbleTick += 1;
    if (this.replayBubbleTick % REPLAY_METRICS.bubbleEveryN !== 0) return;
    // 回放化身的三相（@since v3.3，task_219 / IX-06）：话语键按新口径 ——
    //   'working' = 工作中（agent 自述），'complete' / 'error' = 事件播报。
    if (avatar.phase === 'spawn') this.speechLayer.speak(anchorId, 'working');
    else if (avatar.phase === 'done') this.speechLayer.speak(anchorId, 'complete');
    else if (avatar.phase === 'error') this.speechLayer.speak(anchorId, 'error');
    else if (avatar.label) this.speechLayer.speakText(anchorId, avatar.label);
  }

  /**
   * 清场（@since task_210_04）：化身、回放气泡、插的旗子、建筑高亮一并收掉。
   * why 抽出来：reset（seek / load）与 exit（退场）都要它 —— 两者的差别只在镜头，
   *   画面收尾口径必须**只有一份**（两份必然漂）。
   */
  private clearReplayStage(): void {
    for (const avatar of this.replayBoard.list()) {
      const anchorId = replayAnchorId(avatar.characterId);
      this.speechLayer.clearUnit(anchorId);
      this.speechLayer.clearAnchor(anchorId);
    }
    this.replayBoard.reset();
    this.replayLayer.clear();
    this.replayBubbleTick = 0;
    // 回放插的旗子跟着收（画面要回到那一刻的样子，不是那一刻 + 后来）。
    this.taskFxLayer.clearFlagsWithPrefix('replay:');
    this.buildingLayer.clearHighlight();
  }

  /**
   * 冻结 / 解冻回放表现（@since task_210_04，M1④）。
   * 冻结范围：化身动画（ReplayLayer）+ 进行中的回放镜头补间 + 帧末聚焦（待落位的镜头）。
   * why 不冻结整个 scene：真实单位 / 任务 / 总线照常走 —— 只冻结「演示回放」这一层。
   */
  private setReplayPaused(paused: boolean): void {
    const changed = this.replayPaused !== paused;
    this.replayPaused = paused;
    this.replayLayer.setPaused(paused);
    if (!changed) return;
    if (paused) {
      // 在飞的镜头补间定格；帧末聚焦（还没落地的那一拍）也按住不落地。
      this.replayCameraTween?.pause();
      if (this.replayFocusTimer) this.replayFocusTimer.paused = true;
      return;
    }
    this.replayCameraTween?.resume();
    if (this.replayFocusTimer) this.replayFocusTimer.paused = false;
    // 冻结期间攒下的落位点：恢复时补上（暂停期间镜头不许自己动）。
    if (this.replayFocusTarget) this.scheduleReplayFocus();
  }

  /** 取消未执行的帧末落位（退场 / 清场时）：否则它会在下一帧把镜头拉到旧位置。 */
  private cancelReplayFocus(): void {
    this.replayFocusTarget = null;
    this.replayFocusScheduled = false;
    this.replayFocusTimer?.remove(false);
    this.replayFocusTimer = null;
  }

  /** 取消进行中的回放镜头补间（退场 / 清场时）。 */
  private cancelReplayCameraTween(): void {
    const tween = this.replayCameraTween;
    this.replayCameraTween = null;
    if (!tween) return;
    tween.remove();
    if (this.cameraTween === tween) this.cameraTween = null;
  }

  /**
   * 退场（@since task_210_04，M1④）：Esc 退出演示时把现场收干净 ——
   *   清化身 / 气泡 / 旗子 / 建筑高亮，取消未执行的帧末聚焦与在飞的镜头补间，镜头回全景。
   * why 与 reset 分开：reset 是「回到某个时刻」（seek / load 的清场），exit 是「退出回放」——
   *   语义混在一起就会出现「每次拖动时间轴都回全景」的怪事。
   */
  private exitReplayPresentation(): void {
    this.cancelReplayFocus();
    this.cancelReplayCameraTween();
    this.clearReplayStage();
    this.setReplayPaused(false);
    this.syncCameraOverview();
  }

  /**
   * M0 Atlas 双击项目格：推进到项目基地；若项目有当前任务，直接落在真实建筑上并高亮。
   * 找不到任务建筑时退到角色，再退到世界中心，不伪造地块坐标。
   */
  syncDemoFocus(taskId?: string, characterId?: string): void {
    const building = taskId ? this.mapBuildings.find((item) => item.id >= taskId) ?? null : null;
    const unit = characterId
      ? this.units.list().find((item) => item.characterId === characterId) ?? null
      : null;
    if (building) this.buildingLayer.highlight(building.id);
    else this.buildingLayer.clearHighlight();
    const target = building
      ?? (unit ? { x: unit.position.x, y: unit.position.y } : null)
      ?? {
        x: DEFAULT_WORLD_BOUNDS.x + DEFAULT_WORLD_BOUNDS.width / 2,
        y: DEFAULT_WORLD_BOUNDS.y + DEFAULT_WORLD_BOUNDS.height / 2,
      };
    this.releaseDirector();
    this.releaseFollow();
    this.tweenCameraTo({ center: target, zoom: CAMERA_METRICS.demoFocusZoom });
  }

  /**
   * 回放镜头跟到某个点（@since v3.3，task_082：「60 秒看完今天」的自动导演镜头）。
   *
   * why 归 world 而不是 hud：化身的确切落位只有 world 知道（真实单位位置 / 稳定槽位），
   *   让 hud 隔着总线反推位置只会得到「大概在哪」——镜头追不准就是没导演。
   * why 合并到帧末：拖动 scrubber 时一帧内会灌进几十拍 —— 每拍都补间一次纯属浪费
   *   （perf 硬约束）；合并后一帧只补间一次，落到最后一拍的位置。
   */
  private focusReplay(position: Point): void {
    this.replayFocusTarget = position;
    // 冻结中（@since task_210_04）：镜头不许自己动 —— 落位点攒着，恢复时再补。
    if (this.replayPaused) return;
    this.scheduleReplayFocus();
  }

  /**
   * 帧末合并落位（perf：一帧多拍只落一次）。
   * @since task_210_04：定时器句柄留档 ⇒ 退场 / 清场时能取消它。
   */
  private scheduleReplayFocus(): void {
    if (this.replayFocusScheduled) return;
    this.replayFocusScheduled = true;
    this.replayFocusTimer = this.time.delayedCall(0, () => {
      this.replayFocusScheduled = false;
      this.replayFocusTimer = null;
      const target = this.replayFocusTarget;
      this.replayFocusTarget = null;
      if (!target) return;
      if (this.replayPaused) {
        // 落位途中被冻结 ⇒ 攒着，恢复时再落（暂停 = 画面完全定格）。
        this.replayFocusTarget = target;
        return;
      }
      // 跟随镜头让位（两处镜头控制不能同时开 —— 同手动优先的口径）。
      this.releaseDirector();
      this.releaseFollow();
      this.replayCameraTween = this.tweenCameraTo({
        center: { x: target.x, y: target.y },
        zoom: CAMERA_METRICS.demoFocusZoom,
      });
    });
  }

  // ==========================================================================
  // 输入处理：场景交互 → WorldEvent（经桥接层发回 core）
  // ==========================================================================

  private onPointerDown(pointer: Phaser.Input.Pointer): void {
    // 仪式在演 ⇒ 这次点击用来跳过仪式（不吃掉的话会顺手选中单位）。
    if (this.consumeCeremonyInput()) return;
    // 右键 / 中键拖拽 = 平移候选；左键留给框选与点击。
    // 右键在 pointerup 才分流：短按 = 单选中派单 / 编队移动，拖远 = 平移。
    if (pointer.rightButtonDown() || pointer.middleButtonDown()) {
      this.dragMode = 'pan';
      this.panButton = pointer.rightButtonDown() ? 'right' : 'middle';
      this.draggedFar = false;
      this.dragStartScreen = { x: pointer.x, y: pointer.y };
      this.dragLastScreen = { x: pointer.x, y: pointer.y };
      // 橡皮筋起手（@since v3.3，task_079）：记住「用户想拉到哪」（未钳制的中心），
      // 并把上一次回弹残留的越界量清零 —— 新的拖拽从当前真实位置开始。
      this.panDesired = { ...this.view.current.center };
      this.rubberOffset = { x: 0, y: 0 };
      this.rubberTween?.remove();
      this.rubberTween = null;
      this.view.clearOvershoot();
      // 手动平移 = 交还镜头控制权（跟随镜头让位）。
      this.releaseFollow();
      // 手动优先（task_081）：用户一碰镜头，导演模式立刻退出（本次切换）。
      this.releaseDirector();
      return;
    }

    const world = this.toWorldPoint(pointer);
    this.dragStartScreen = { x: pointer.x, y: pointer.y };
    this.dragStartWorld = world;
    this.draggedFar = false;
    if (this.projectOverviewLayer?.hitTest(world.x, world.y)) {
      this.dragMode = 'project';
      return;
    }

    // 起点落在单位上就先按"点击"处理；落在空地才是框选
    this.dragMode = this.unitLayer.hitTest(world.x, world.y) === null ? 'box' : 'click';
  }

  private onPointerMove(pointer: Phaser.Input.Pointer): void {
    // hover 态（@since v3.3，task_075）：指针悬停在单位上 → 放大 1.1x + pointer 光标 + 喷口微光。
    // why 拖拽中不判 hover：拖拽是在操作（框选 / 平移），不是悬停 —— 边拖边放大很吵。
    if (this.dragMode === 'none') {
      const hoverWorld = this.toWorldPoint(pointer);
      if (this.projectOverviewLayer?.hitTest(hoverWorld.x, hoverWorld.y)) {
        this.unitLayer.setHovered(null);
        return;
      }
      const hovered = this.unitLayer.hitTest(hoverWorld.x, hoverWorld.y);
      this.unitLayer.setHovered(hovered ? hovered.id : null);
      return;
    }

    if (this.dragMode === 'pan') {
      // 屏幕空间增量拖拽：相机反向跟随指针（内容跟手），每步只看屏幕位移，与相机当前位姿无关。
      const zoom = this.view.current.zoom;
      this.applyPanDelta(
        (this.dragLastScreen.x - pointer.x) / zoom,
        (this.dragLastScreen.y - pointer.y) / zoom
      );
      this.dragLastScreen = { x: pointer.x, y: pointer.y };
      // 起手以来的累计位移超阈值才算"拖拽平移"；没超就保持短按候选（pointerup 分流用，task_045）
      if (this.screenDistance(pointer) > DRAG_THRESHOLD_PX) this.draggedFar = true;
      return;
    }

    if (this.screenDistance(pointer) > DRAG_THRESHOLD_PX) this.draggedFar = true;
    if (this.dragMode === 'box' && this.draggedFar) {
      const bounds = this.boxBounds(this.dragStartWorld, this.toWorldPoint(pointer));
      this.selectionBox.show(bounds);
      // 框选预览（task_045）：命中本地直出弱色圈（高频，不经总线），松手才上报终值 id。
      this.updateBoxPreview(bounds);
    }
  }

  private onPointerUp(pointer: Phaser.Input.Pointer): void {
    // 仪式在演 ⇒ 这次松手用来跳过仪式（不吃掉的话会顺手框选 / 发移动指令）。
    if (this.consumeCeremonyInput()) return;
    const mode = this.dragMode;
    this.dragMode = 'none';

    if (mode === 'pan') {
      this.bridge.flushCamera();
      // 橡皮筋回弹（@since v3.3，task_079）：松手后越界位移弹回边界内。
      this.releaseRubberBand();
      // 右键短按（没拖成平移）：单选中空地 = 派单框；多选编队 = 移动指令。
      // 无选中 = 纯无操作（不硬凑聚焦）；中键短按 = 无操作。
      if (this.panButton === 'right' && !this.draggedFar) this.issueMoveCommand(pointer);
      this.panButton = null;
      return;
    }

    if (mode === 'project') {
      const start = this.projectOverviewLayer?.hitTest(this.dragStartWorld.x, this.dragStartWorld.y);
      const end = this.toWorldPoint(pointer);
      const hit = this.projectOverviewLayer?.hitTest(end.x, end.y);
      if (!this.draggedFar && start && hit?.instanceId === start.instanceId && canEnterProject(start)) {
        this.bridge.projectClick(start.instanceId);
      }
      return;
    }

    if (mode === 'box') {
      const bounds = this.boxBounds(this.dragStartWorld, this.toWorldPoint(pointer));
      const hits = this.draggedFar ? this.unitLayer.queryBounds(bounds) : [];
      // 松手收尾（task_077）：边框收缩 + 霓虹闪一下后消失（不是直接抹掉 —— 收尾本身是演出）。
      this.selectionBox.release();
      this.clearBoxPreview();
      // 框选闭环（task_045）：命中判定在本层（core 无坐标），终值 id 补在事件上。
      // 拖空框 = 清空选择（拖了个空框也是一次明确的选择动作）；点空地 = 零面积框选，
      // 同样清空（RTS 惯例的取消选择；Shift 按住 = 加选语义，命中空自然是 no-op，core 也不广播）。
      const additive = readModifiers(pointer).shift;
      this.bridge.selectionBox(bounds, hits, additive);
      // 波浪式弹选择环（task_077 / DEMO-PLAN §4）：命中的单位每 40ms 弹一个。
      if (hits.length > 0) {
        this.unitLayer.popSelectionWave(hits);
        this.bridge.soundCue('select');
      }
      return;
    }

    if (mode === 'click' && !this.draggedFar) {
      const hit = this.unitLayer.hitTest(this.dragStartWorld.x, this.dragStartWorld.y);
      if (hit) {
        // 点击涟漪 + squash（@since v3.3，task_075）：白圈 200ms 扩散淡出。
        this.unitLayer.pulseClick(hit.id);
        // 单击 = **选中**（task_214 / IX-03）：unit.click 是选择的锚 —— 右键移动、键盘操作都建立在它之上。
        // why 每一击都发：第一击就是一次普通单击选中，双击的第一击**照常选中**（不产生第二种选中态）。
        this.bridge.unitClick(hit.id, readModifiers(pointer));
        // 选中气泡（@since v3.3，task_219 / IX-06）：「选中」也是一个交互事件 ⇒ 有一池播报文案。
        // why 走 speechLayer 而不是桥：这是场景自己的当场表现，不必绕总线一圈。
        // 频率不用场景操心：气泡板同屏 ≤3 + 同单位 5s 冷却自己兜底。
        this.speechLayer.speak(hit.id, 'select');
        // 点击语义判定（task_214 / IX-03）：单击 = 选中 / 双击 = 打开该 agent 的单独聊天框。
        //   双击窗口复用 CAMERA_METRICS.doubleClickWindowMs 同源常量（判定在 click-semantics 纯函数里）。
        const stamp: ClickStamp = {
          unitId: hit.id,
          timeMs: this.time.now,
          x: pointer.x,
          y: pointer.y,
        };
        const decision = resolveCanvasClick(this.lastClick, stamp);
        this.lastClick = decision.nextStamp;
        if (decision.action === 'chat-open') {
          // 双击单位 = 打开该 agent 的**单独聊天框**（task_214 / IX-03）。
          // why 走事件不直调 HUD：world 不直调 hud（铁律 1）—— 事件 → core 裁决 →
          //   WorldState.chatTarget → HUD 聊天抽屉订阅后开框（design §5.2 扩展点 E-1）。
          this.bridge.unitChatOpen(hit.id);
          // 跟随镜头保留（@since v3.3，task_079；跟随中再双击解除）——
          //   task_079 的「跟随/解除/回全景可用」不能因双击语义改绑而失效。
          this.toggleFollow(hit.id);
        }
      } else {
        // 点空地 = 没有下一次双击的对象（避免隔空双击把镜头带走）。
        this.lastClick = null;
      }
    }
  }

  /**
   * 右键短按：单选中空地打开派单框；编队移动沿用 unit.move（task_045）与指令特效：
   *   ① 每个选中单位脚下到目标点拉**流动虚线**（青→目标色渐变，800ms 后淡出）；
   *   ② 目标点**双重涟漪**（两圈先后 300ms 扩散）；
   *   ③ 单位头顶冒一句「移动指令已下达」类气泡（@since v3.3，task_219 / IX-06：从
   *      core/theme/bubble-copy.ts 的移动指令池随机抽，不再是常量「收到」）；
   *   ④ 右键命中有失败任务的单位 = 只上报 unit.focus-fire，由 core 打开真实追加尝试流程；
   *      不再播支援话术、脉冲或移动来冒充业务效果。
   *   ⑤ 普通移动目标点升起**信号弹**（@since v3.3，task_161：sheet 动画特效）。
   * 指令上报（编队落位在 core 算）与特效同一次动作发出 —— 画面与逻辑同帧，不分先后。
   */
  private issueMoveCommand(pointer: Phaser.Input.Pointer): void {
    if (this.selectedUnitIds.length === 0) return;
    this.issueMoveCommandAt(this.toWorldPoint(pointer));
  }

  /**
   * 处理右键目标点（世界坐标）—— 单选中派单与编队移动共用这一个分流入口。
   *
   * why 拆成两个方法：「目标点从哪来」（指针换算）与「目标点怎么处理」（派单 / 集火 / 编队移动）
   *   是两件事 —— 拆开后 dev 验收页可以按世界坐标发起同一条指令，
   *   走的仍是生产路径（不另起一条"给特效用"的捷径）。
   */
  openDispatchDialog(target: Point): void {
    const unitId = this.selectedUnitIds.length === 1 ? this.selectedUnitIds[0] : null;
    if (!unitId || typeof window === 'undefined') return;
    window.dispatchEvent(new CustomEvent<BattlefieldDispatchDetail>(
      BATTLEFIELD_DISPATCH_OPEN_EVENT,
      { detail: { unitId, x: target.x, y: target.y } },
    ));
  }

  issueMoveCommandAt(target: Point): void {
    const hit = this.unitLayer.hitTest(target.x, target.y);
    if (hit?.characterId && this.failedTaskCharacterIds.has(hit.characterId)) {
      this.bridge.unitFocusFire(hit.id);
      return;
    }
    if (this.selectedUnitIds.length === 0) return;
    if (!hit && this.selectedUnitIds.length === 1) {
      this.openDispatchDialog(target);
      return;
    }

    for (const unitId of this.selectedUnitIds) {
      const unit = this.units.get(unitId);
      if (!unit) continue;
      this.taskFxLayer.commandFlow(unit.position, target);
      this.bridge.unitBubble(unitId, this.speechPicker.pick('move'));
    }

    this.taskFxLayer.doubleRipple(target.x, target.y);
    this.fxRouter.play('command', target.x, target.y);
    this.bridge.soundCue('command');
    this.bridge.unitMove(this.selectedUnitIds, target.x, target.y);
  }

  /** 框选拖拽中的预览命中更新（task_045）：命中集没变就不重画（弱化高频重绘）。 */
  private updateBoxPreview(bounds: Bounds): void {
    const hits = this.unitLayer.queryBounds(bounds);
    const nextKey = hits.join('\u0000');
    const prevKey = this.boxPreviewIds === null ? null : this.boxPreviewIds.join('\u0000');
    if (nextKey === prevKey) return;
    this.boxPreviewIds = hits;
    this.unitLayer.setPreviewHighlights(hits);
  }

  /** 收掉框选预览（task_045）：松手 / 场景关闭时调用；终值选中由 core 广播回来驱动。 */
  private clearBoxPreview(): void {
    this.boxPreviewIds = null;
    this.unitLayer.setPreviewHighlights([]);
  }

  private onWheel(
    pointer: Phaser.Input.Pointer,
    _gameObjects: Phaser.GameObjects.GameObject[],
    _deltaX: number,
    deltaY: number
  ): void {
    // 仪式在演 ⇒ 这次滚轮用来跳过仪式（不吃掉的话会顺手缩放镜头）。
    if (this.consumeCeremonyInput()) return;
    // Phaser 的 wheel 事件只给增量，没有"滚轮停止"信号；用一次延时补发收尾
    void pointer;
    // 缩放区间 0.6-1.6x（@since v3.3，task_079）：越界即夹住（缩放没有回弹 ——
    // 滚轮是离散的，硬夹住比弹回来更利落）。
    const factor = deltaY > 0 ? 1 / CAMERA_METRICS.zoomStep : CAMERA_METRICS.zoomStep;
    const zoom = zoomWithUserLimits(this.view.current, factor);
    // 手动缩放 = 交还镜头控制权（跟随镜头让位）。
    this.releaseFollow();
    // 手动优先（task_081）：导演让位，本次切换退出。
    this.releaseDirector();
    this.setProjectOverviewVisible(false);
    this.view.apply({ center: this.view.current.center, zoom });
    this.scheduleCameraFlush();
  }

  private onResize(): void {
    this.view.syncViewport();
    // 取景框几何跟着视口走（@since v3.4，task_092）：中屏变了，框的位置也要变。
    this.directorFrame.sync(this.viewport());
    // 副本名牌（@since v3.3，task_187 / M1-13）：遮罩要重新铺满，名牌要回到正中。
    this.nameplate?.resize(this.scale.width, this.scale.height);
  }

  /**
   * 引导弧线的每帧同步（@since v3.4，task_092）：把被锁定单位的**世界坐标**按当前相机
   * 换算成屏幕坐标，交给弧线层重画。
   *
   * why 用 visualCenter 而不是 current.center：橡皮筋回弹时相机**视觉上**已经越界，
   *   位姿（current.center）还钳在边界内 —— 用它算弧线末端，线会跟画面差那一点。
   * why 每帧都算：镜头在动、单位也在动（移动补间），两者都会改末端位置。
   */
  private syncFocusLink(): void {
    const unitId = this.focusLink.unitId;
    if (unitId === null) return;
    const unit = this.units.get(unitId);
    if (!unit) {
      // 目标单位不在场（还没接入 / 已离场）：失焦 —— 弧线与描边一并收掉
      //（表现不许指着一个不存在的单位）。
      this.focusLink.clear();
      this.unitLayer.setFocused(null);
      return;
    }
    this.focusLink.sync(
      { center: this.view.visualCenter, zoom: this.view.current.zoom },
      this.viewport(),
      unit.position
    );
  }

  // ==========================================================================
  // 摄像机编排（@since v3.3，task_079）：橡皮筋回弹 / 跟随镜头 / 回全景
  // ==========================================================================

  /** 视口尺寸（世界坐标换算的基准；与相机控制器读同一份）。 */
  private viewport(): { width: number; height: number } {
    return { width: this.scale.width, height: this.scale.height };
  }

  /**
   * 拖拽平移的一步（橡皮筋）。
   *
   * 口径：目标中心（**未钳制**）累加位移 → 钳制后的中心落进相机 → 越界量按阻力外显。
   * why 分两份：钳制后的中心丢了「用户想拉到哪」，越界量就无从算起；
   *   而相机位姿必须始终在边界内（上报 / 小地图视野框都按它算）。
   */
  private applyPanDelta(dx: number, dy: number): void {
    this.setProjectOverviewVisible(false);
    const desired = this.panDesired ?? { ...this.view.current.center };
    this.panDesired = { x: desired.x + dx, y: desired.y + dy };
    const zoom = this.view.current.zoom;
    const clamped = clampCameraCenter(this.panDesired, zoom, this.viewport(), DEFAULT_WORLD_BOUNDS);
    const display = rubberBandDisplay(rubberBandOffset(this.panDesired, clamped));
    this.rubberOffset = display;
    this.view.apply({ center: clamped, zoom });
    this.view.setOvershoot(display);
  }

  /**
   * 松手：越界位移弹回边界内（橡皮筋回弹）。
   * why 用补间而不是瞬移：瞬移是「啪一下」跳回去，回弹才是「被弹回来」的手感。
   */
  private releaseRubberBand(): void {
    this.panDesired = null;
    if (this.rubberOffset.x === 0 && this.rubberOffset.y === 0) return;
    const from = { ...this.rubberOffset };
    this.rubberTween?.remove();
    this.rubberTween = this.tweens.addCounter({
      from: 1,
      to: 0,
      duration: CAMERA_METRICS.rubberBandReturnMs,
      ease: 'Cubic.Out',
      onUpdate: (tween: Phaser.Tweens.Tween) => {
        const k = tween.getValue() ?? 0;
        this.rubberOffset = { x: from.x * k, y: from.y * k };
        this.view.setOvershoot(this.rubberOffset);
      },
      onComplete: () => {
        this.rubberOffset = { x: 0, y: 0 };
        this.view.clearOvershoot();
        this.rubberTween = null;
      },
    });
  }

  /** 双击单位 = 跟随镜头；跟随中再双击**同一个**单位 = 解除跟随。 */
  private toggleFollow(unitId: string): void {
    // 手动优先（task_081）：双击跟随也是手动操作 —— 导演让位。
    this.releaseDirector();
    if (this.followUnitId === unitId) {
      this.releaseFollow();
      return;
    }
    const unit = this.units.get(unitId);
    if (!unit) return;
    this.followUnitId = unitId;
    this.tweenCameraTo({
      center: { x: unit.position.x, y: unit.position.y },
      zoom: this.view.current.zoom,
    });
  }

  /** 解除跟随：镜头停在原处，控制权交还手动。 */
  private releaseFollow(): void {
    this.followUnitId = null;
  }

  /**
   * 手动优先（@since v3.3，task_081）：用户碰了镜头（拖拽 / 滚轮 / 双击 / ESC）→ 导演让位。
   * why 由 world 主动退出而不是「等 core 下一条命令」：导演模式的价值在于
   *   「主播只解说，不碰镜头」—— 一旦碰了，就必须立刻把手感还回去，不能有半秒的抢镜头。
   * 退出后导演会发一次 camera.director=false（经宿主回调）→ core 写回状态 → HUD 开关熄灭。
   */
  private releaseDirector(): void {
    this.director.releaseByManual();
  }

  /**
   * 导演宿主（@since v3.3，task_081）：把场景的镜头能力注入导演控制器。
   * why 注入而不是让导演直接拿相机：导演的编排逻辑（优先级 / 静默 / 巡视）由此可脱离
   *   Phaser 单测 —— 换渲染引擎时导演一行不用改。
   */
  private directorHost(): DirectorHost {
    return {
      viewport: () => this.viewport(),
      bounds: DEFAULT_WORLD_BOUNDS,
      now: () => this.time.now,
      tweenTo: (pose, durationMs) => this.tweenCameraTo(pose, durationMs),
      place: (pose) => {
        this.setProjectOverviewVisible(false);
        this.view.apply(pose);
      },
      schedule: (ms, fn) => {
        const timer = this.time.delayedCall(ms, fn);
        return () => timer.remove(false);
      },
      cancelTween: () => {
        this.cameraTween?.remove();
        this.cameraTween = null;
      },
      onManualRelease: () => this.bridge.directorMode(false),
    };
  }

  /**
   * 镜头补间到目标位姿（回全景 / 进入跟随）：600ms Cubic.easeInOut（通用摄像机移动口径）。
   * why 自己插值而不直接补间相机属性：相机位姿要过一遍钳制（camera-math），
   *   中间帧也得落在边界内 —— 补间相机 scroll 会绕过钳制。
   */
  private tweenCameraTo(target: CameraPose, durationMs: number = CAMERA_METRICS.moveDurationMs): Phaser.Tweens.Tween {
    this.setProjectOverviewVisible(false);
    this.cameraTween?.remove();
    const from = this.view.current;
    const lerp = (a: number, b: number, k: number): number => a + (b - a) * k;
    this.cameraTween = this.tweens.addCounter({
      from: 0,
      to: 1,
      duration: durationMs,
      ease: 'Cubic.easeInOut',
      onUpdate: (tween: Phaser.Tweens.Tween) => {
        const k = tween.getValue() ?? 0;
        this.view.apply({
          center: {
            x: lerp(from.center.x, target.center.x, k),
            y: lerp(from.center.y, target.center.y, k),
          },
          zoom: lerp(from.zoom, target.zoom, k),
        });
      },
      onComplete: (tween: Phaser.Tweens.Tween) => {
        this.cameraTween = null;
        // 回放自己发起的补间到此为止（别留一条死引用给暂停/退场去动）。
        if (this.replayCameraTween === tween) this.replayCameraTween = null;
        // 补间途中的位姿被桥接层的合并窗口吞掉了最后一个 —— 收尾补发一次
        // （小地图视野框要落在最终位姿上，不然它会停在半路）。
        this.scheduleCameraFlush();
      },
    });
    return this.cameraTween;
  }

  /**
   * ESC = 回全景：整个战场装进视口（同时解除跟随）。
   *
   * 归属裁决（@since v3.3，task_217 / IX-04）：**仪式 > 输入焦点 > 画布**（keyboard-priority.ts）。
   *   - 仪式在演 ⇒ ESC = 跳过仪式（跳到末态），不回全景（回全景正是仪式的收尾动作）；
   *   - 输入框持焦（聊天框在打字）⇒ 画布**让路**：镜头不动、选择不动（design §3 C-04）；
   *   - 其余 ⇒ 回全景（task_079）。
   */
  private onEscape(): void {
    const owner = this.resolveKeyOwner();
    // 仪式在演 ⇒ ESC = 跳过仪式（跳到末态），不回全景（回全景正是仪式的收尾动作）。
    if (owner === 'ceremony') {
      this.consumeCeremonyInput();
      return;
    }
    // 输入焦点在输入框里 ⇒ 这次 ESC 归输入框：画布不动。
    if (owner === 'input') return;
    // 总览态 ⇒ 回战场；战场态 ⇒ 回全景（task_224 / S2a：ESC 在两态之间切换）。
    if (this.projectOverviewLayer?.visible === true) {
      this.syncCameraExitOverview();
      return;
    }
    this.syncCameraOverview();
  }

  /**
   * 任意按键（@since v3.3，task_187 / M1-13）：仪式在演就跳过它。
   *
   * why 单独一个监听：验收②「任意输入即跳到末态」—— 不只是鼠标，键盘也算输入。
   * why 非仪式期画布**不拦**任何键：矩阵 §2 的键盘面里，除 ESC 外画布没有键位
   *   ⇒ 未定义的键一律**无操作**（不 preventDefault、不吞字符）。
   */
  private onKeyDown(): void {
    if (this.resolveKeyOwner() !== 'ceremony') return;
    this.consumeCeremonyInput();
  }

  /**
   * 这一次键击归谁（@since v3.3，task_217 / IX-04）：仪式 > 输入焦点 > 画布。
   *
   * why 焦点是「现取」而不是缓存：焦点随时会变（用户点一下聊天框就变了）
   *   —— 读口每次现取（见 world/input-focus.ts）。
   */
  private resolveKeyOwner(): KeyboardOwner {
    return resolveKeyboardOwner({
      ceremonyPlaying: this.ceremonyPlaying(),
      inputFocused: readInputFocus(this.registry),
    });
  }

  /** 进场仪式在不在演（@since v3.3，task_217 / IX-04：归属链的第一档）。 */
  private ceremonyPlaying(): boolean {
    return this.nameplate?.active === true;
  }

  /**
   * 吃掉「仪式期间」的一次输入（@since v3.3，task_187 / M1-13）。
   *
   * @returns true = 这次输入被仪式吃掉了（调用方别再处理它 ——
   *   仪式期间的一次点击不该顺手选中单位）。
   */
  private consumeCeremonyInput(): boolean {
    const plate = this.nameplate;
    if (!plate?.active) return false;
    plate.skip();
    return true;
  }

  /** 相机归位（进副本仪式的正常收尾）：补间回 `overviewPose()`。 */
  private cameraHome(durationMs: number): void {
    this.tweenCameraTo(overviewPose(this.viewport(), DEFAULT_WORLD_BOUNDS), durationMs);
    this.setProjectOverviewVisible(true);
  }

  /** 相机归位（进副本仪式被跳过）：**瞬跳**回 `overviewPose()`（跳到末态，不补间）。 */
  private cameraHomeNow(): void {
    this.cameraTween?.remove();
    this.cameraTween = null;
    this.view.apply(overviewPose(this.viewport(), DEFAULT_WORLD_BOUNDS));
    this.setProjectOverviewVisible(true);
  }

  /**
   * 副本名牌的数据（@since v3.3，task_187 / M1-13）—— **投影自 WorldState**。
   *
   * why 每一项都可能缺省：state 通道的快照可能后于仪式第一帧到达（远程模式）
   *   ⇒ 不知道的项留 null（名牌不画那一段），数据到了再补（不重演仪式）。
   */
  private nameplateData(): InstanceNameplateData {
    const view = this.instanceView;
    return {
      name: view?.title || this.instanceId || '副本',
      branch: view?.vcs?.branch ?? null,
      pathTail: view ? pathTailOf(view.path) : null,
      activeTaskCount: this.activeTaskCount,
    };
  }

  /** 把最新的名牌数据推给牌子板（只在仪式还在演时推 —— 演完了牌子已撤）。 */
  private refreshNameplate(): void {
    const plate = this.nameplate;
    if (!plate?.active) return;
    plate.setData(this.nameplateData());
  }

  /**
   * 巡检**真实时间驱动**的两件事：暖色格网（氛围彩蛋）+ 昼夜模式。
   *
   * why 暖色格网还留着：19-24 点的「微微变暖」是老彩蛋（观众晚上看直播才撞见），
   *   现在它明确落在夜里模式之内（入夜边界收编成同一条 19 点线），
   *   所以老彩蛋原样保留，只是从「另一条时间线」变成「夜里的子现象」。
   *
   * @param animate 昼夜切换是否走过渡动画（首帧装配为 false —— 开机不该演一遍换色）。
   */
  private syncAmbience(animate: boolean): void {
    const hour = new Date().getHours();
    this.groundLayer.setWarmth(isWarmHour(hour) ? 1 : 0);
    this.syncTimeMode(animate);
  }

  /**
   * 同步昼夜模式：缺省按系统本地时间，用户偏好可覆盖（偏好从 registry 读）。
   *
   * why 过渡要**量化档数**而不是逐帧插值：一次切换要重画整层格网 + 全部建筑，
   *   逐帧做就是 54 帧全量重画（perf）；切成 12 档，视觉上仍是渐变，代价降到 1/4。
   */
  private syncTimeMode(animate: boolean): void {
    const hour = new Date().getHours();
    const next = readTimeMode(this.registry, hour);
    const plan = planTimeModeSwitch(next, this.timeMode, readReducedMotion(this.registry));
    if (!plan.changed) {
      // 模式没变，但 token 可能还没下发过（首帧装配）⇒ 补落一次。
      if (!this.timeApplied) this.applyTimeTokens(DAY_NIGHT_TOKENS[next], next);
      return;
    }
    this.timeTween?.remove();
    this.timeTween = null;
    const from = this.timeTokens;
    const to = DAY_NIGHT_TOKENS[next];
    if (plan.durationMs <= 0 || !animate) {
      // reduced-motion：直接切（不播过渡动画）；首帧装配同理（开机没有「之前的样子」可演）。
      this.applyTimeTokens(to, next);
      return;
    }
    const steps = DAY_NIGHT_METRICS.transitionSteps;
    const progress = { value: 0 };
    let lastStep = -1;
    this.timeTween = this.tweens.add({
      targets: progress,
      value: 1,
      duration: plan.durationMs,
      ease: 'Cubic.InOut',
      onUpdate: () => {
        const step = Math.round(progress.value * steps) / steps;
        if (step === lastStep) return;
        lastStep = step;
        this.applyTimeTokens(interpolateTimeTokens(from, to, step), next);
      },
      onComplete: () => {
        this.applyTimeTokens(to, next);
        this.timeTween = null;
      },
    });
  }

  /**
   * 落一次 token（天空 / 地面 / 格网 / 墙 / 顶 / 窗玻璃）。
   *
   * why 一次落四处：天空是相机背景、地面是底板矩形、格网是地面层、墙顶窗是建筑层 ——
   *   四处都是「同一套建模的不同表面」，各画各的就会漂（背景与地面不同色）。
   */
  private applyTimeTokens(tokens: TimeTokenSet, mode: TimeMode): void {
    this.timeTokens = tokens;
    this.timeMode = mode;
    this.timeApplied = true;
    const numeric = toWorldTimeTokens(tokens);
    this.cameras.main.setBackgroundColor(numeric.sky);
    this.worldBoundsRect?.setFillStyle(numeric.ground);
    this.groundLayer?.applyTimeTokens(numeric, mode);
    this.buildingLayer?.applyTimeTokens(numeric, mode);
  }

  /**
   * 跟随镜头：每帧把镜头对到目标单位。
   * why 补间进行中不抢：进入跟随时有一段 600ms 的移动补间，补间与跟随同时写相机
   *   会互相拉扯（画面抖）。补间结束后由跟随接管。
   */
  update(): void {
    // 代码路由特效层推进（@since v3.3，task_194 / AP-04）：仿真每帧走，画面按 30Hz 抽帧
    //   （护栏在层内自适应，见 objects/code-fx-layer.ts）。
    // why 排在最前：下面的分支有提前 return（无跟随目标时）—— 特效不能因此停推。
    this.codeFxLayer.tick(this.time.now);
    // 话术触发链（@since v3.3，task_219 / IX-06）：agent 状态迁移 / 闲置彩蛋 → 一句话。
    // why 排在跟随判定的 early return 之前：镜头在不在跟随，都不该让气泡停摆。
    this.tickSpeechTrigger();
    // 导演巡视（@since v3.3，task_081）：静默超过 8s 时镜头缓慢漂移（漂移 pan）。
    // why 先于跟随判定：导演开启时跟随已让位（见 syncDirectorMode），两者不会同时写镜头。
    this.director.update();
    // 引导弧线跟随镜头（@since v3.4，task_092）：每帧按当前相机把单位的世界坐标换算成屏幕坐标。
    this.syncFocusLink();
    if (!this.followUnitId) return;
    if (this.cameraTween?.isPlaying()) return;
    const unit = this.units.get(this.followUnitId);
    if (!unit) {
      // 目标单位离场：跟随自动解除（镜头停在原处）。
      this.followUnitId = null;
      return;
    }
    this.view.apply({
      center: { x: unit.position.x, y: unit.position.y },
      zoom: this.view.current.zoom,
    });
  }

  /**
   * 推进话术触发链（@since v3.3，task_219 / IX-06）—— 本帧该冒的泡。
   *
   * why 每帧调：触发链内部按沉降期 / 静默门槛自己裁决「这一帧说不说话」，
   *   场景只把裁决结果交给气泡层（气泡层再按同屏上限 / 同单位冷却排布）。
   * why 传显式文案而不是话语键：触发链已经把句子抽好了（抽句在 core/theme 的抽取器里）。
   */
  private tickSpeechTrigger(): void {
    const events = this.speechTrigger.tick(this.time.now);
    for (const event of events) {
      this.speechLayer.speakText(event.unitId, event.text);
    }
  }

  private onShutdown(): void {
    if (typeof window !== 'undefined') {
      window.removeEventListener(BATTLEFIELD_DISPATCH_SUBMITTED_EVENT, this.onDispatchSubmitted);
    }
    this.bridge.destroy();
    // 对账板几何随之失效（@since task_1797158869514_18）：场景停了（回大厅）⇒ 主画布上
    //   没有地块与建筑了 ⇒ 小地图也不许留着上一场的残影（推一份 null 即失效）。
    this.publishMapBoardGeometry(null);
    this.unitLayer.destroy();
    // 单位联动层（task_092）：弧线的 Graphics + 补间、取景框的 Graphics + 标注 + 补间一并回收。
    this.focusLink.destroy();
    this.directorFrame.destroy();
    this.taskFxLayer.destroy();
    // 代码路由特效层（task_194 / AP-04）：显示对象 + 动态纹理一并回收（perf：资源必须可清理）。
    this.codeFxLayer.destroy();
    // 气泡层（task_076）：定时器与显示对象一并回收（perf：资源必须可清理）。
    this.speechLayer.destroy();
    this.selectionBox.destroy();
    // 地面层与建筑层的显示对象 / tween / 定时器一并回收（perf：资源必须可清理）。
    this.buildingLayer.destroy();
    // 依赖接力光路层（task_210_02）：显示节点 + 共享流光时钟一并回收（perf：资源必须可清理）。
    this.dependencyFlowLayer.destroy();
    if (this.projectOverviewLayer) this.projectOverviewLayer.destroy();
    this.groundLayer.destroy();
    // 氛围彩蛋层（task_079）：小云的 tween / 定时器 + 入夜巡检定时器一并回收。
    this.cloudLayer.destroy();
    // 导演控制器（task_081）：延时回调 / 补间一并回收（资源必须可清理）。
    // 注：报错红光晕已于 task_086 迁到 HUD 屏幕空间，战场侧不再持有该层。
    this.director.destroy();
    // 回放化身层（task_082）：tick 定时器 + 化身显示对象一并回收（资源必须可清理）。
    this.replayLayer.destroy();
    for (const avatar of this.replayBoard.list()) {
      this.speechLayer.clearAnchor(replayAnchorId(avatar.characterId));
    }
    this.replayBoard.reset();
    // 回放控制态（@since task_210_04）：未落地的聚焦定时器与在飞的镜头补间一并回收（幂等）。
    this.cancelReplayFocus();
    this.cancelReplayCameraTween();
    this.replayPaused = false;
    this.warmthTimer?.remove(false);
    this.warmthTimer = null;
    this.timeTween?.remove();
    this.timeTween = null;
    this.cameraTween?.remove();
    this.cameraTween = null;
    this.rubberTween?.remove();
    this.rubberTween = null;
    this.input.keyboard?.off('keydown-ESC', this.onEscape, this);
    // 副本名牌板（@since v3.3，task_187 / M1-13）：遮罩 / 名牌 / 淡出补间一并回收。
    this.nameplate?.destroy();
    this.nameplate = null;
    this.input.keyboard?.off('keydown', this.onKeyDown, this);
    this.units.destroy();
    // 交互态复位（task_045）：场景重启（Phaser 复用场景实例）时不携带上一次的拖拽残留。
    this.dragMode = 'none';
    this.panButton = null;
    this.boxPreviewIds = null;
    this.draggedFar = false;
    // 镜头编排态复位（task_079）：跟随 / 橡皮筋 / 双击痕迹都不带入下一次启动。
    this.followUnitId = null;
    this.panDesired = null;
    this.rubberOffset = { x: 0, y: 0 };
    this.lastClick = null;
  }

  // ==========================================================================
  // 内部工具
  // ==========================================================================

  /** 补发被合并窗口吞掉的最后一次相机位姿；同一时刻只挂一个延时任务，避免滚轮时任务堆积。 */
  private scheduleCameraFlush(): void {
    if (this.cameraFlushScheduled) return;
    this.cameraFlushScheduled = true;
    // 场景销毁时 Phaser 会清掉未触发的 time 事件，这里无需额外清理
    this.time.delayedCall(CAMERA_EVENT_INTERVAL_MS, () => {
      this.cameraFlushScheduled = false;
      this.bridge.flushCamera();
    });
  }

  private toWorldPoint(pointer: Phaser.Input.Pointer): Point {
    return { x: pointer.worldX, y: pointer.worldY };
  }

  private screenDistance(pointer: Phaser.Input.Pointer): number {
    return Math.hypot(pointer.x - this.dragStartScreen.x, pointer.y - this.dragStartScreen.y);
  }

  /** 拖拽起止点归一化成左上角 + 宽高（反向拖拽也要得到正面积矩形）。 */
  private boxBounds(from: Point, to: Point): Bounds {
    return {
      x: Math.min(from.x, to.x),
      y: Math.min(from.y, to.y),
      width: Math.abs(to.x - from.x),
      height: Math.abs(to.y - from.y),
    };
  }

  /** 画出战场边界框：相机钳制是"看不见"的，画条边线才能在 dev 页上直接验证。 */
  private drawWorldBounds(): void {
    this.worldBoundsRect = this.add
      .rectangle(
        DEFAULT_WORLD_BOUNDS.x + DEFAULT_WORLD_BOUNDS.width / 2,
        DEFAULT_WORLD_BOUNDS.y + DEFAULT_WORLD_BOUNDS.height / 2,
        DEFAULT_WORLD_BOUNDS.width,
        DEFAULT_WORLD_BOUNDS.height,
        BOUNDS_FILL
      )
      .setStrokeStyle(2, BOUNDS_COLOR)
      // 地面各层压在底板之下（task_078 的深度口径）。
      .setDepth(GROUND_DEPTH.bounds);
  }
}

/**
 * 在办任务数 / 路径尾段（@since v3.3，task_187 / M1-13 建，task_188 / M1-14 搬家）。
 *
 * ★ 这两个纯函数的**定义**搬到了 `core/project/instance-display.ts`：
 *   HUD 的大厅卡片（M1-14）要同一份口径，而 HUD 不得 import world（铁律）⇒ 共同口径落 core。
 *   这里保留 re-export：world 侧的既有单测（task_187）与调用点不必改 import 路径。
 */
export { countActiveTasks, pathTailOf };

/** 读出点击修饰键，供 core 决定 set / toggle 语义（见 core/types.ts 的 ClickMods）。 */
function readModifiers(pointer: Phaser.Input.Pointer): ClickMods {
  // 指针事件的联合类型含 TouchEvent（无修饰键字段），先擦成 unknown 再收窄成可选结构
  const bag = pointer.event as unknown as ModifierBag | undefined;
  return {
    shift: bag?.shiftKey === true,
    ctrl: bag?.ctrlKey === true,
    meta: bag?.metaKey === true,
    alt: bag?.altKey === true,
  };
}
