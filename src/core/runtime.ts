/**
 * 文件职责:core 运行时 -- 把「状态机」与「总线」接成一条闭环:
 *   store 变更 → state 广播给 world / hud;HudCommand / WorldEvent → 选择状态机 → store。
 *   Phase 1 三件套(types / bus / store+unit)各自可用但互不相连,本文件是它们之间唯一的接线。
 *   方案来源:docs/REFACTOR_PLAN_V3.md §1 通信铁律 + §6 Phase 1「HUD 按钮 → command → core → state → 场景」。
 * 输入:core/bus 的 command / world 两个通道;core/store 的订阅回调。
 * 输出:WorldState 广播(state 通道);store 里的选择集变更。
 * 禁止事项:
 *   1. import world / hud / phaser / vue -- core 是依赖图的底层,渲染细节一律不许上浮(架构扫描项);
 *   2. 持有第二份状态 -- 业务真相只在 store,本文件只做「事件 → 状态机 → store」的三段翻译;
 *   3. 静默吞掉看不懂的事件 -- 未落地的命令/事件一律转交 onUnhandled,dev 入口用它打观测面板;
 *   4. 一次用户操作打多次 state -- 动作 + 对账合并在同一次 setState 里(perf:广播有成本);
 *   5. 在这里算坐标 -- core 不持有单位位置,框选命中判定在 world/objects/unit-registry.ts;
 *   6. 在这里 emitState 之外再开广播口 -- state 通道的唯一出口就是本文件的 store 订阅,
 *      子模块(agent-link / mission)只写 store,由本文件统一广播,避免一次变更广播两遍。
 *
 * @since v3.1 外部 agent 连接(core/agent-link)接入:manager 注入本运行时后,
 *   link.open / link.resume / link.reconnect / link.close 与 chat.send 由 manager 消费;
 *   未注入 manager 时这些命令照旧走 onUnhandled(默认单例行为不变,单测基线不破)。
 * @since v3.3 任务域(core/mission)接入:mission.create / assign / confirm / cancel 由本文件
 *   **直接调用** manager(不像 agent-link 那样由它自己订阅总线)-- 任务域无 IO、无长驻资源,
 *   省掉一次订阅与一层归属判定;写库仍走同一个 store,广播仍走本文件的 store 订阅。
 * @since v3.7 角色建档(core/character/profile.ts + manager.createCharacter)接入:
 *   character.create 由本文件直接调用 character manager(与 persona.update 同一口径)。
 * @since v3.16 角色任务域(core/task,task_037)接入:task.assign 由本文件直接调用
 *   task manager(与 mission 同一口径:任务域无 IO 无长驻资源,四行 case 换一层归属判定不值);
 *   task.queued / started / completed / failed 四条生命周期事件由 manager 发出,本文件在
 *   handleWorldEvent 里显式接地(同 unit.position 惯例)-- 消费者是 app 层 task-service
 *   (出队执行)与任务落库订阅者,不进 onUnhandled。
 * @since v3.23(task_047)追加 task.cancel 命令(排队取消,同口径直调 manager)与
 *   task.cancelled 事件接地(startsWith('task.') 已覆盖,注释补记)。
 * @since v3.25(task_049)追加 task.approve / task.reject 命令(审批门)与
 *   task.awaiting_approval / task.approved 事件接地(同上,startsWith 已覆盖)。
 * @since v3.30(task_054)追加 agent.online / agent.offline 事件接地(app 健康监测的
 *   在线位广播,落点 applyAgentConnectivity 写 units.online);
 *   v3.37(task_062)追加 unit.speaking 接地(app 层 chat-service 的说话标志位广播,
 *   消费者是战场场景 -- 纯瞬态表现,不写 WorldState);
 *   v3.3(task_077)追加 unit.bubble(战场要求单位冒一句话,气泡系统 task_076 消费)与
 *   fx.sound(音效钩子,声音包 v3.3-10 消费)接地 -- 两者都是纯瞬态表现,不写 WorldState。
 * @since v3.33(task_057)追加 camera.center 命令接线:钳制(core/camera.ts 纯函数)后转发
 *   同名 WorldEvent 到 world 通道(消费者是场景相机);world 通道回环的 camera.center 显式接地。
 * @since v3.34(task_058)追加 unit.group.assign / unit.group.recall 命令接线:编组槽位表
 *   (WorldState.selectionGroups)的写入与召回。槽位合法性/幂等/对账语义在 core/unit/group.ts
 *   纯函数;反馈(已存入/召回 N(x 单位)/被拒原因)同一次 setState 里附 Notice(一次操作一次广播)。
 * @since v3.3(task_080)追加 camera.shake 命令接线:钳制(core/camera.ts 的 clampShake)后转发
 *   同名 WorldEvent 到 world 通道(消费者是场景相机);world 通道回环的 camera.shake 显式接地。
 * @since v3.43(task_093)追加 session.interrupt 命令接线:落到 session manager
 *   (core/session,同 mission / task 口径直调);会话域的持久化口由组合根注入
 *   (命令落点与业务侧记账共用同一个 manager 实例)。
 * @since v3.4(task_096)追加 hud.layer.set 命令接线:写 WorldState.infoLayer
 *   (HUD 信息三层级 L1 常驻 / L2 事件 / L3 沉浸)→ state 广播给 HUD 与 world;
 *   层级语义在 core/info-layer.ts 的纯函数里,视觉呈现全在 hud 侧(core 零 DOM)。
 * @since v3.4(task_094)追加 hud.layer.hold 命令接线:写 WorldState.layerHolds
 *   (Z6 沉浸层的演出占用:里程碑大字 / ▶60 秒重演 / 导演取景框)→ store 计数裁决出
 *   有效档(有占用 = L3)→ state 广播给 HUD 与 world;手动档 hud.layer.set 与占用
 *   hud.layer.hold 分开:演出结束后回到手动档。
 * @since v3.4(task_091)追加 focus.unit 命令接线:HUD 事件轨(Z2)条目点击 → 同名 WorldEvent
 *   转发到 world 通道(消费者是世界层:单位描边高亮 + 引导弧线);core 只转发不写 WorldState
 *   (联动是瞬态表现,同 camera.shake 口径);world 通道回环的 focus.unit 显式接地。
 * @since v3.3(task_218 / IX-05)追加 unit.focus 命令接线:HUD agent 卡片「聚焦」→ 同名
 *   WorldEvent 转发到 world 通道(消费者是世界场景:按 unitId 查单位并把镜头对过去)。
 *   此前该命令**无人接管**(死命令,落 reportUnhandled);现在接线。core 不改写成
 *   camera.center —— core 不持有坐标(unitId → 世界点只能 world 侧解析)。
 * @since v3.3(task_177 / M1-03)追加 project.enter 命令接线:**core 一手裁决的纯逻辑**
 *   (inspect → 存在？未归档？路径在？ → load → 写 activeInstanceId → 广播 project.changed);
 *   失败 ⇒ 拒绝(activeInstanceId 保持不变)+ 广播 project.enter.failed。
 *   IO 全在 app 层注入的 InstanceLoaderPort 里(core 零 IO 铁律);裁决经串行链执行
 *   (load 是异步的 ⇒ 并发进入会让事件交错、状态被后写覆盖)。
 * @since v3.3(task_178 / M1-04)追加 project.exit 命令接线:**先归档后卸载**的纯裁决
 *   (archive → unload → 写 activeInstanceId = null → 广播 project.changed(null));
 *   归档失败 ⇒ 拒绝退出(activeInstanceId 保持不变、**不广播** project.changed)。
 *   归档 IO 在 app 层注入的 ProjectArchivePort 里;与 project.enter 共用同一条串行链
 *   (切换方向相反 ⇒ 必须互斥)。
 * @since task_201_02 追加 mission.decompose 命令接线:一次原子拆解(父任务 → 2..6 个子任务,
 *   同一 manager 实例、同一 store 直调;合同/物化/容量裁决全在 core/mission/manager.ts)。
 * @since v3.52(mission_1797202241719_21)追加 cache.clear 命令接线:清 core/cache.ts 的
 *   派生投影记忆表(条目清零 + 世代翻新)+ 写 WorldState.cacheWatermark 水位回执
 *   + 同一次 setState 里回 info Notice(来源 core/cache);缓存层为空时零广播(幂等)。
 */

import type { AgentLinkManager } from './agent-link';
import { emitState, emitWorldEvent, onCommand, onWorldEvent, type Unsubscribe } from './bus';
import { clearCache, cacheSize, CACHE_NOTICE_SOURCE } from './cache';
import { clampShake, clampWorldPoint } from './camera';
import { createCharacterManager, type CharacterManager } from './character';
import { normalizeInfoLayer, isLayerTrigger } from './info-layer';
import { isLocale } from './locale';
import { createMissionManager, type MissionManager } from './mission';
import { createSessionManager, type SessionManager } from './session';
import type { CoreStore } from './store';
import { worldStore } from './store';
import { createTaskManager, type PipelineRunnerPort, type TaskManager } from './task';
import {
  MAX_CONTROL_GROUP_SLOT,
  DEFAULT_INSTANCE_ID,
  CACHE_WATERMARK_TTL_MS,
  MAX_NOTICES,
  MISSION_TITLE_PENDING,
  MIN_CONTROL_GROUP_SLOT,
  NOTICE_TTL_MS,
  type AgentKind,
  type ArchiveResult,
  type HudCommand,
  type InstanceInspection,
  type InstanceLoaderPort,
  type LocaleId,
  type Notice,
  type NoticeLevel,
  type PortFailureReason,
  type PortResult,
  type ProjectArchivePort,
  type ProjectInstanceId,
  type WorldEvent,
  type WorldState,
} from './types';
import { computeFormationSlots } from './unit/formation';
import {
  assignControlGroup,
  isControlGroupSlot,
  readControlGroupUnitIds,
} from './unit/group';
import type { SelectionAction } from './unit/selection';
import { applySelectionAction } from './unit/selection';

/** 未落地的消息来自哪一侧(dev 观测面板与单测据此区分来源)。 */
export type UnhandledChannel = 'command' | 'world';

/**
 * 会话恢复端口（@since v3.47，task_101 / v3.2b-B2）—— 续跑方的形状。
 *
 * why 只有一个 sessionId：恢复这件事的**全部**判断都在端口实现方（app 层互聊引擎）：
 *   kind 准入 / 参与者是否还在场 / 上文回灌 / 重启轮转 —— core 一概不认（core 零 IO、
 *   不认识角色档案与 transport）。core 只保证"这条命令有人接"。
 */
export type SessionResumePort = (sessionId: string) => void;

/**
 * 运行中追加指令端口（@since mission_1797008960193_18 S3）—— 追加方的形状。
 *
 * why 是**端口**而不是 core 直调：追加指令要真的**中止当前轮并接一轮**（resume = 同会话续一轮 /
 *   restart = 重发原合同），那件事只有握着执行现场（AbortController + 会话 id 台账）的 app 层
 *   task-service 做得成 —— core 碰不到进程（core 零 IO 铁律），同 session.resume / pipeline.start
 *   的纪律：core 只保证"这条命令有人接"，不认"活儿怎么跑"。
 */
export type TaskSteerPort = (taskId: string, instruction: string, by: string) => void;

/** 集火追加尝试的 IO 端口；实现方提交既有 evaluation confirmation。 */
export type TaskRetryPort = (taskId: string, additionalAttempts: number) => void;

export interface CoreRuntimeOptions {
  /** 状态持有者;默认用 store.ts 的 worldStore 单例(两侧共用同一份世界态)。 */
  readonly store?: CoreStore;
  /**
   * 外部 agent 连接管理器(@since v3.1)。
   * why 是"注入"而不是内部 new:构造它需要 transport(真实 IO 依赖),而 runtime 必须保持零 IO;
   * 注入后由本运行时负责随 start/stop 一起起停,卸载时连接一并关闭(资源必须可清理)。
   */
  readonly agentLink?: AgentLinkManager;
  /**
   * 任务域写入面(@since v3.3)。
   * why 可以注入:manager 无 IO 无资源,构造它只为了绑一个 store -- 但单测要能把两段接线
   * (runtime 的命令分发 / mission 的 store 投影)各自隔离,故留注入口子。
   * 默认按本运行时自己的 store 构造,保证命令落到**本运行时**的状态里而不是 worldStore 单例。
   */
  readonly mission?: MissionManager;
  /**
   * 角色域写入面(@since v3.6 接线:character.persona.update 的消费方)。
   * why 注入而非内部 new:与 mission 同一原因 -- 单测要把"命令分发"与"store 投影"两段隔离。
   * 默认按本运行时自己的 store 构造;grantExperience 仍只暴露给程序化入口(无 HudCommand 接线)。
   */
  readonly character?: CharacterManager;
  /**
   * 角色任务域写入面(@since v3.16,task_037)。
   * why 注入而非内部 new:组合根(main-entry)要把**同一个** manager 实例交给 app 层
   * task-service(它负责 transport 执行与相位回报),单测也要能隔离两段接线 --
   * 与 mission / character 同一原因,多一条实例共享的硬需求。
   */
  readonly task?: TaskManager;
  /**
   * 会话域写入面(@since v3.43，task_093 / v3.2a S3)。
   * why 可注入:组合根要把它**同一个实例**交给 app 层各服务(chat / task / agent-link),
   *   让"命令落点"与"业务侧记账"写的是同一份 WorldState.sessions —— 与 mission / task 同一原因。
   * 默认按本运行时自己的 store 构造,保证 session.interrupt 落到**本运行时**的状态里。
   */
  readonly session?: SessionManager;
  /**
   * 多 agent 流水线编排器端口(@since v3.27,task_051)。
   * why 注入:编排执行有 IO(逐站 task.assign 会发事件、落 pipelines 表),core 零 IO
   *   铁律不许内部 new;实现方是 app 层 pipeline-service(runtime 只认 PipelineRunnerPort
   *   形状,不知道它是谁)。未注入时 pipeline.start 按 agent-link 命令同一口径走 onUnhandled。
   *   ★与 task manager 的区别:manager 是 core 写入面,runtime 直调;这里是**端口** --
   *   流水线不是 core 实体(编排态不进 WorldState,见 core/task/pipeline.ts 架构注),
   *   runtime 只做转发,不做翻译。
   */
  readonly pipeline?: PipelineRunnerPort;
  /**
   * 会话恢复端口（@since v3.47，task_101 / v3.2b-B2）。
   * why 是**端口**而不是 core 直调 manager：恢复不只是翻状态位 —— 还要把回灌的上文
   *   重新喂给参与者并重启互聊轮转，那件事在 app 层（互聊引擎，持有 transport 与角色档案）。
   *   core 只做转发（同 pipeline.start 的纪律：core 不认识"互聊怎么跑"）。
   * 未注入时命令按未落地处理（onUnhandled）—— **不假装恢复成功**。
   */
  readonly sessionResume?: SessionResumePort;
  /**
   * 语言偏好持久化端口（@since v3.47，task_1797248631889_28 i18n core）。
   * why 是**端口**而不是 core 直写 localStorage：core 零 IO 铁律不许碰本机存储 ——
   *   写侧实现（localStorage.setItem）由 app 层组合根注入，core 只在 settings.locale
   *   落库成功后回调「该记哪个值」。键名冻结在 core/locale.ts 的
   *   STRATIX_LOCALE_STORAGE_KEY（写侧与日后启动回灌的读侧共用同一常量，键名不漂）。
   * 未注入端口时：语言切换照常落库 + 广播，只是不落盘 —— 会话内生效（不假装持久化成功）。
   */
  readonly localePersist?: (locale: LocaleId) => void;
  /**
   * 运行中追加指令端口（@since mission_1797008960193_18 S3）。
   * why 是**端口**而不是 core 直调 manager：追加指令要中止当前轮并接一轮（resume / restart）——
   *   那件事只有握着执行现场（AbortController + 会话 id 台账）的 app 层 task-service 做得成；
   *   core 只判相位、碰不到进程（core 零 IO 铁律），同 session.resume / pipeline.start 的纪律。
   * 未注入时命令按未落地处理（onUnhandled）—— **不假装追加成功**。
   */
  readonly taskSteer?: TaskSteerPort;
  /** 战场集火 confirmation 端口；未注入时 task.steer(additionalAttempts) 明确失败。 */
  readonly taskRetry?: TaskRetryPort;
  /**
   * 实例装载端口（@since v3.3，task_177 / M1-03）—— **core 零 IO 的唯一合法出口**。
   * why 注入:端口实现要读注册表 / 库（真实 IO），core 只认形状、不认实现。
   *   实现由 app 层在 service 进程内注入（design §1.2.5 端口注入方案）。
   * 未注入时 `project.enter` 按未落地处理（onUnhandled）—— **不假装进入成功**，
   *   与 session.resume / pipeline.start 同一口径。
   */
  readonly instanceLoader?: InstanceLoaderPort;
  /**
   * 项目归档端口（@since v3.3，task_178 / M1-04）—— **离开副本前的落盘出口**。
   * why 独立于 instanceLoader：归档写的是 `.stratix/history/*.jsonl`（append-only），
   *   装载 / 卸载动的是 store 里的实体行 —— 两件事的**失败语义不同**：
   *   归档失败 = 数据没落盘（**拒绝退出**，用户留在副本内）；
   *   卸载失败 = 实体没清干净（同样拒绝退出，避免带着旧实体回大厅串数据）。
   * 未注入时 `project.exit` 按未落地处理（onUnhandled）—— **不假装退出成功**，
   *   同 project.enter 的口径（不假装进入成功）。
   */
  readonly projectArchive?: ProjectArchivePort;
  /**
   * 尚未实现的命令 / 事件出口。
   * why 需要它:契约已冻结(§5),Phase 2 之前留了一些尚未接地的命令(chat.send 等);
   * 直接 switch 落空会让"没接上"和"接上了但没反应"长得一模一样,排查成本极高。
   * @since v3.6 已把 ui.navigate / character.persona.update 接线从这里摘除,不再走 onUnhandled。
   */
  readonly onUnhandled?: (channel: UnhandledChannel, payload: HudCommand | WorldEvent) => void;
}

export interface CoreRuntime {
  readonly store: CoreStore;
  /** 接通闭环;返回 stop 闭包。重复 start 是 no-op(返回同一个 stop,不会叠加订阅)。 */
  start(): () => void;
  /** 当前是否已接通(供 dev 入口与单测断言)。 */
  readonly running: boolean;
}

/** 点击是否按"加选 / 取消选"处理:Shift / Ctrl / ⌘ 任一按下即加选,与 RTS 惯例一致。 */
function isAdditiveClick(mods: { shift: boolean; ctrl: boolean; meta: boolean }): boolean {
  return mods.shift || mods.ctrl || mods.meta;
}

/**
 * 重置编组（@since v3.6，task_116）：清空当前选择集 + 清空已存入的编组槽位。
 *
 * why 一次 setState：选择集与编组槽位是同一份「选择语义」的两个面（同一次破坏性动作），
 *   分两次广播会让 HUD 先看到「选集空了、编组还在」的中间态。
 * why 幂等（无变化即零广播）：与 store.setState 的约定一致 —— 重复点「重置编组」不该刷屏。
 */
function applySelectionReset(store: CoreStore): void {
  store.setState((state) => {
    const applied = applySelectionAction(state.selection, { type: 'clear' });
    const groups = state.selectionGroups ?? new Map<number, readonly string[]>();
    const groupsEmpty = groups.size === 0;
    if (!applied.changed && groupsEmpty) return state;
    return {
      ...state,
      selection: applied.next,
      selectionGroups: groupsEmpty ? groups : new Map<number, readonly string[]>(),
    };
  });
}

/**
 * 把一次选择变更写进 store:应用动作后立刻与已知单位对账,合并成**一次** setState。
 * why 要对账:HUD / world 都有可能发来已经消失的单位 id(快照与输入天然存在时间差),
 * 悬空 id 留在选择集里会让"编组 = 多选集合"失去意义(core/unit/group.ts 直接取选择集当成员)。
 */
function applySelection(store: CoreStore, action: SelectionAction): void {
  store.setState((state) => {
    const applied = applySelectionAction(state.selection, action);
    if (!applied.changed) return state;
    const reconciled = applySelectionAction(applied.next, {
      type: 'reconcile',
      knownUnitIds: state.units.map((unit) => unit.id),
    });
    return { ...state, selection: reconciled.next };
  });
}

/** 编组 Notice 的来源标识（hud/log-drawer 的「来源」列按它分组）。 */
const CONTROL_GROUP_NOTICE_SOURCE = 'core/unit';

/** Notice id 序列（进程内单调；与 mission manager 的 createId 同一「前缀+时间+序号」口径）。 */
let controlGroupNoticeSeq = 0;

/**
 * 编组命令的 Notice 附着（@since v3.34，task_058）：把一条 Notice **并进同一次 setState**。
 * why 不走 store.pushNotice：那是独立一次广播，编组命令「状态变更 + 反馈」会打两次 state
 *（违反本文件禁止事项 4「一次用户操作一次广播」的精神）；就地拼接 + 到期过滤 + 截断
 *   与 store.pruneNotices 同一口径（见 store.ts）。
 */
function withControlGroupNotice(
  state: WorldState,
  level: NoticeLevel,
  text: string
): WorldState {
  const at = Date.now();
  const notice: Notice = {
    id: `group-notice_${at}_${++controlGroupNoticeSeq}`,
    level,
    text,
    createdAt: at,
    expiresAt: at + NOTICE_TTL_MS,
    source: CONTROL_GROUP_NOTICE_SOURCE,
  };
  const alive = state.notices.filter((n) => n.expiresAt > at);
  return { ...state, notices: [notice, ...alive].slice(0, MAX_NOTICES) };
}

/**
 * 编组槽位命令的统一落点（@since v3.34，task_058；unit.group.assign / unit.group.recall）。
 *
 * assign：空选择被拒（warn，不清槽位 —— 没人可编就别动它）；同槽同成员幂等（原引用返回，
 *   零广播）；否则写入 id 副本 + info「已存入编组 N（x 单位）」。
 * recall：槽位成员先与在场单位对账（同 unit.select 口径：悬空 id 剔除），再 set 进选择集；
 *   空槽 / 全员离场 → 不动选择集，warn「编组 N 为空」；成功 → info「召回编组 N（x 单位）」
 *   （x 是对账后的实际入列数，不吞差异）。选择集与 Notice 在**同一次** setState 落地。
 */
function applyControlGroupCommand(
  store: CoreStore,
  command: Extract<HudCommand, { type: 'unit.group.assign' | 'unit.group.recall' }>
): void {
  if (!isControlGroupSlot(command.group)) {
    // 越界槽位：不猜、不截断，直接拒（键位表在 hud 侧同源冻结，这里只是第二道闸）。
    store.setState((state) =>
      withControlGroupNotice(
        state,
        'warn',
        `编组槽位必须是 ${MIN_CONTROL_GROUP_SLOT}–${MAX_CONTROL_GROUP_SLOT}`
      )
    );
    return;
  }
  store.setState((state) => {
    if (command.type === 'unit.group.assign') {
      const ids = state.selection.unitIds;
      if (ids.length === 0) {
        return withControlGroupNotice(state, 'warn', `未选中单位，编组 ${command.group} 未变更`);
      }
      const groups = assignControlGroup(state.selectionGroups, command.group, ids);
      if (groups === state.selectionGroups) return state; // 幂等：零广播（与 store 约定一致）
      return withControlGroupNotice(
        { ...state, selectionGroups: groups },
        'info',
        `已存入编组 ${command.group}（${ids.length} 单位）`
      );
    }

    // recall：对账后覆盖选择集；成员一个都不在场就不动选择集。
    const known = new Set(state.units.map((unit) => unit.id));
    const alive = readControlGroupUnitIds(state.selectionGroups, command.group).filter((id) =>
      known.has(id)
    );
    if (alive.length === 0) {
      return withControlGroupNotice(state, 'warn', `编组 ${command.group} 为空`);
    }
    const applied = applySelectionAction(state.selection, { type: 'set', unitIds: alive });
    const nextSelection = applied.changed
      ? applySelectionAction(applied.next, { type: 'reconcile', knownUnitIds: [...known] }).next
      : state.selection;
    return withControlGroupNotice(
      { ...state, selection: nextSelection },
      'info',
      `召回编组 ${command.group}（${nextSelection.unitIds.length} 单位）`
    );
  });
}

/**
 * 右击移动的落位广播（@since v3.21，task_045）。HudCommand 与 WorldEvent 的 unit.move 共用。
 * ★ 位置立即生效于状态，动画只是渲染过渡：core 契约里 UnitView 不含坐标（位置真相在世界层
 *   UnitObject），因此「移动」在 core 侧的表达 = 把编队终值经 unit.position 逐单位广播 ——
 *   世界层收到后立即写进 UnitObject（状态真相即刻更新）再 tween（纯表现）；app 层持久化
 *   订阅者（task_033 防抖落库）消费同一条事件，落库链路自动跟随，无需另行接线。
 * 未知单位静默丢弃（快照与输入有时间差，同 applySelection 的对账口径）；
 * 全被过滤 / 空编队 → 零广播、零状态变化（没有可动的人就不广播）。WorldState 不变 ——
 * 位置不进状态广播（契约铁律），选择集也不因移动而变（RTS 惯例：选中跟着队伍走）。
 */
function applyUnitMove(store: CoreStore, unitIds: readonly string[], x: number, y: number): void {
  const known = new Set(store.getState().units.map((unit) => unit.id));
  const ordered = unitIds.filter((id) => known.has(id));
  for (const slot of computeFormationSlots(ordered, { x, y })) {
    emitWorldEvent({ type: 'unit.position', unitId: slot.unitId, x: slot.x, y: slot.y });
  }
}

/**
 * agent 在线位接地（@since v3.30，task_054）。agent.online / agent.offline 事件的落点：
 * 把**该 kind 名下全部单位**的 online 位写掉（角色 → 单位经 characters.agentKind ↔
 * units.characterId 对账 —— 同 kind 多角色是一次事件批量置位，事件不携 id 列表）。
 * 语义铁律（与 UnitView.online 的契约注一致）：
 *   - 缺省 / true = 在线 —— 所以「写 true」只对 online === false 的单位生效（幂等不广播），
 *     老档 / 未探测 / 没接健康监测的单位永远不会被误伤；
 *   - status（忙闲）不动：掉线时任务忙闲真相保持原值（在跑任务的 failed 收尾归 task 状态机），
 *     online 与 status 正交，不在这里顺手改写；
 *   - 该 kind 没有绑定角色 / 没有单位（空战场）→ 零变化零广播（事件照发，状态不端）。
 */
function applyAgentConnectivity(store: CoreStore, kind: AgentKind, online: boolean): void {
  store.setState((state) => {
    const boundCharacterIds = new Set(
      state.characters.filter((character) => character.agentKind === kind).map((character) => character.id)
    );
    if (boundCharacterIds.size === 0) return state;
    let changed = false;
    const units = state.units.map((unit) => {
      if (!unit.characterId || !boundCharacterIds.has(unit.characterId)) return unit;
      // 缺省即在线：需要变化的只有「离线位不匹配」的单位（幂等，重发同一事件不广播）。
      const stale = online ? unit.online === false : unit.online !== false;
      if (!stale) return unit;
      changed = true;
      return { ...unit, online };
    });
    return changed ? { ...state, units } : state;
  });
}

/**
 * cache.clear 的落点（@since v3.52，mission_1797202241719_21）—— 危险区「清理缓存」命令的
 *   core 侧接线。一次 setState 里同时落三件事（一次用户操作一次广播）：
 *   ① 清缓存层记忆表（core/cache.ts 的 clearCache：条目清零 + 世代翻新 —— 后续派生投影
 *     前置校验 cache.has 全部落空，必然重算）；
 *   ② 写 WorldState.cacheWatermark（水位回落事实：cleared = 清掉的条目数，TTL 见契约常量；
 *     旧水印被新水印替换出快照 —— 同 notices 的 expiresAt 纪律：写入时清算，不开定时器）；
 *   ③ 附一条 info Notice（危险动作要有结果反馈；文案如实报条目数，0 条也不谎称「清了 N 条」）。
 * why 幂等提前返回：缓存层本来就是空的（条目数为 0）→ 什么都不清、状态一个字不改、
 *   **零广播**（与 selection.reset 的「已经空了再清一次」同一纪律：重复动作不刷屏）。
 */
function applyCacheClear(store: CoreStore): void {
  const before = cacheSize();
  const cleared = clearCache();
  if (cleared === 0 && before === 0) return; // 幂等：缓存层本来就是空的 → 零广播（与 store 约定一致）
  store.setState((state) => {
    const at = Date.now();
    const notice: Notice = {
      id: `cache-clear_${at}_${++controlGroupNoticeSeq}`,
      level: 'info',
      // cleared 与 before 同值（提前返回已挡住 0/0）；文案如实报条目数。
      text: `已清理缓存（${cleared} 条派生记忆失效，下次访问重新计算）`,
      createdAt: at,
      expiresAt: at + NOTICE_TTL_MS,
      source: CACHE_NOTICE_SOURCE,
    };
    const alive = state.notices.filter((item) => item.expiresAt > at);
    return {
      ...state,
      notices: [notice, ...alive].slice(0, MAX_NOTICES),
      cacheWatermark: { cleared, at, ttlUntil: at + CACHE_WATERMARK_TTL_MS },
    };
  });
}

/**
 * 进入副本的**勘察裁决**（@since v3.3，task_177 / M1-03）。
 *
 * 口径照 DESIGN-project-map.md §1.2.5 失败语义表：`inspect` 给出三件**独立**的事实
 *   （存在？未归档？路径在？），任一不满足即**拒绝**。
 * why 顺序固定（存在 → 归档 → 路径）：实例不存在时谈「已归档」是废话；
 *   已归档的实例无论路径在不在都进不去 —— 先到先拒，失败分类才稳定。
 */
function inspectRejection(inspection: InstanceInspection): PortFailureReason | null {
  if (!inspection.exists) return 'instance-missing';
  if (inspection.archived) return 'instance-archived';
  if (!inspection.pathOk) return 'path-unreachable';
  return null;
}

/**
 * 端口调用的**兜底**（@since v3.3，task_177 / M1-03）。
 *
 * 契约上端口失败用**返回值**表达（`ok: false` + 分类 reason），但实现方若仍抛错，
 *   异常**不得逃出 core**（types.ts 的 InstanceLoaderPort 注）—— 一律按拒绝处理。
 * why 落 'load-failed' 这条通用失败档：勘察/装载抛错在语义上就是「进不去」，
 *   HUD 要的就是「载入失败」这一档文案（§1.2.5 失败语义表）。
 */
function safeInspect(
  loader: InstanceLoaderPort,
  instanceId: ProjectInstanceId
): InstanceInspection | null {
  try {
    return loader.inspect(instanceId);
  } catch {
    return null;
  }
}

async function safeLoad(
  loader: InstanceLoaderPort,
  instanceId: ProjectInstanceId
): Promise<PortResult> {
  try {
    return await loader.load(instanceId);
  } catch {
    return { ok: false, reason: 'load-failed' };
  }
}

/**
 * 拒绝进入（@since v3.3，task_177 / M1-03）：**状态不变** + 广播失败事件。
 * why 状态不变是硬要求：失败 ⇒ 用户仍站在原处（大厅或原副本），
 *   半进入（状态改了、实体没载入）比不进更糟。
 */
function rejectProjectEnter(instanceId: ProjectInstanceId, reason: PortFailureReason): void {
  emitWorldEvent({ type: 'project.enter.failed', instanceId, reason });
}

/**
 * 进入副本的**纯裁决**（@since v3.3，task_177 / M1-03；design §7.1 M1-03 行）。
 *
 * 四拍：inspect（纯查询）→ load（端口 IO，落在 app 侧）→ 写 activeInstanceId → 广播 project.changed。
 * 任一拍失败 ⇒ 拒绝：`activeInstanceId` **保持不变** + 广播 `project.enter.failed`。
 *
 * why 单次切换只产生**一条** project.changed：切换的**意图**只有这一条事件
 *   （唯一权威信号，R1-08），而 state 通道的 activeInstanceId 变化只做**数据同步** ——
 *   两处都触发场景切换就会切两次（design #23）。
 */
async function adjudicateProjectEnter(
  loader: InstanceLoaderPort,
  store: CoreStore,
  instanceId: ProjectInstanceId
): Promise<void> {
  const inspection = safeInspect(loader, instanceId);
  if (!inspection) {
    rejectProjectEnter(instanceId, 'load-failed');
    return;
  }
  const rejection = inspectRejection(inspection);
  if (rejection) {
    rejectProjectEnter(instanceId, rejection);
    return;
  }
  // 内存里的 running / awaiting_approval 是 service 正在执行或挂起的活任务，
  // 不是 SQLite 孤儿。再次进入同一 Instance 时若重新走 loader，旧实现会把它们
  // 误写成「服务重启导致执行中断」。复用活快照，既保留真实执行，也避免演示/Atlas
  // 的纯导航把在办任务收尾；目标没有活任务时仍走原有完整装载与孤儿对账。
  const hasLiveExecution = (store.getState().tasks ?? []).some((task) =>
    (task.instanceId ?? DEFAULT_INSTANCE_ID) === instanceId
    && (task.status === 'running' || task.status === 'awaiting_approval'));
  if (hasLiveExecution) {
    store.setState((state) =>
      state.activeInstanceId === instanceId ? state : { ...state, activeInstanceId: instanceId }
    );
    emitWorldEvent({ type: 'project.changed', instanceId });
    return;
  }
  const loaded = await safeLoad(loader, instanceId);
  if (!loaded.ok) {
    rejectProjectEnter(instanceId, loaded.reason);
    return;
  }
  // 落状态（state 通道广播的是**结果**）→ 再广播 project.changed（**意图**，唯一权威信号）。
  store.setState((state) =>
    state.activeInstanceId === instanceId ? state : { ...state, activeInstanceId: instanceId }
  );
  emitWorldEvent({ type: 'project.changed', instanceId });
}

/**
 * 归档端口调用的**兜底**（@since v3.3，task_178 / M1-04）。
 *
 * 契约上归档失败用**返回值**表达（`ArchiveResult.ok === false` + 分类 reason），
 *   但实现方若仍抛错（design §1.2.5 失败语义表：「archive 抛错 ⇒ 拒绝退出」），
 *   异常**不得逃出 core** —— 一律按拒绝处理。
 * why 落 'archive-failed' 这一档：HUD 要的就是「归档失败，已留在副本内」这句文案。
 */
async function safeArchive(
  archive: ProjectArchivePort,
  instanceId: ProjectInstanceId
): Promise<ArchiveResult> {
  try {
    return await archive.archive(instanceId);
  } catch {
    return { ok: false, reason: 'archive-failed' };
  }
}

/**
 * 卸载端口调用的**兜底**（@since v3.3，task_178 / M1-04）—— 与 safeArchive 同一纪律。
 */
async function safeUnload(
  loader: InstanceLoaderPort,
  instanceId: ProjectInstanceId
): Promise<PortResult> {
  try {
    return await loader.unload(instanceId);
  } catch {
    return { ok: false, reason: 'unload-failed' };
  }
}

/**
 * 拒绝退出（@since v3.3，task_178 / M1-04）：**状态不变** + **不广播 project.changed**。
 * why 状态不变是硬要求（design §7.1 M1-04 行验收①）：拒绝 ⇒ 用户仍站在副本内，
 *   半退出（实体清了、人还在副本里）比不退更糟。
 */
function rejectProjectExit(instanceId: ProjectInstanceId, reason: PortFailureReason): void {
  emitWorldEvent({ type: 'project.exit.failed', instanceId, reason });
}

/**
 * 退出副本的**纯裁决**（@since v3.3，task_178 / M1-04；design §7.1 M1-04 行）。
 *
 * 三拍：archive（先落盘）→ unload（再丢弃）→ 写 activeInstanceId = null + 广播 project.changed。
 * 任一拍失败 ⇒ **拒绝退出**：activeInstanceId **保持不变** + **不广播** project.changed。
 *
 * why 顺序固定（archive 在 unload 之前）：**先落盘再丢弃** ——
 *   archive 是 append-only 事件 log（与 dsh 的 session log 同构），unload 是丢弃内存态；
 *   反序等于「先把要记的东西扔了，再想记已经没了」。
 * why 成功后只发**一条** project.changed（instanceId = null）：与进入路径同口径 ——
 *   切换的**意图**只有这一条事件（唯一权威信号，R1-08），state 通道只同步结果。
 */
async function adjudicateProjectExit(
  archive: ProjectArchivePort,
  loader: InstanceLoaderPort,
  store: CoreStore
): Promise<void> {
  const instanceId = store.getState().activeInstanceId;
  // 大厅态没有可退出的副本 ⇒ 无事可做（命令被消费掉，不是未落地）：
  //   没有状态变化、没有广播 —— 也不发失败事件（没有 instanceId 可报）。
  if (!instanceId) return;
  const archived = await safeArchive(archive, instanceId);
  if (!archived.ok) {
    rejectProjectExit(instanceId, archived.reason);
    return;
  }
  const unloaded = await safeUnload(loader, instanceId);
  if (!unloaded.ok) {
    rejectProjectExit(instanceId, unloaded.reason);
    return;
  }
  // 落状态（state 通道广播的是**结果**）→ 再广播 project.changed（**意图**，唯一权威信号）。
  store.setState((state) =>
    state.activeInstanceId === null ? state : { ...state, activeInstanceId: null }
  );
  emitWorldEvent({ type: 'project.changed', instanceId: null });
}

export function createCoreRuntime(options: CoreRuntimeOptions = {}): CoreRuntime {
  const store = options.store ?? worldStore;
  const agentLink = options.agentLink;
  const mission = options.mission ?? createMissionManager({ store });
  // @since v3.6 角色域写入面:character.persona.update 的落库管道。
  // 与 mission 同一理由 -- manager 无 IO,纯靠 store 投影;不注入口子会让单测无法隔离接线层。
  const character = options.character ?? createCharacterManager({ store });
  // @since v3.16 任务域写入面:task.assign 的落库管道(与 mission / character 同一口径)。
  // 组合根注入同一个实例给 app 层 task-service,保证命令与相位回报写的是同一份状态。
  const task = options.task ?? createTaskManager({ store });
  // @since v3.43(task_093):会话域写入面 —— session.interrupt 的落库管道。
  // 与 mission / task 同一口径:manager 无 IO 无资源,构造它只为了绑一个 store。
  const session = options.session ?? createSessionManager({ store });
  // @since v3.27(task_051)流水线编排器端口:只持引用不构造(见 options.pipeline 注释)。
  const pipeline = options.pipeline;
  // @since v3.47(task_101 / v3.2b-B2)会话恢复端口:只持引用不构造(见 options.sessionResume 注释)。
  const sessionResume = options.sessionResume;
  // @since v3.47(task_1797248631889_28)语言偏好持久化端口:只持引用不构造(core 零 IO,
  //   localStorage 实现在 app 层组合根注入,见 options.localePersist 注释)。
  const localePersist = options.localePersist;
  // @since mission_1797008960193_18 S3 运行中追加指令端口:只持引用不构造(见 options.taskSteer 注释)。
  //   core 零 IO:中止当前轮并接一轮由 app 层 task-service 做,core 只调形状。
  const taskSteer = options.taskSteer;
  const taskRetry = options.taskRetry;
  // @since v3.3(task_177 / M1-03)实例装载端口:只持引用不构造(见 options.instanceLoader 注释)。
  //   core 零 IO:端口实现(读注册表/库)由 app 层注入,core 只调形状。
  const instanceLoader = options.instanceLoader;
  // @since v3.3(task_178 / M1-04)项目归档端口:只持引用不构造(见 options.projectArchive 注释)。
  //   core 零 IO:归档实现(写 .stratix/history/*.jsonl)由 app 层注入,core 只调形状。
  const projectArchive = options.projectArchive;
  // 副本切换的**串行链**(@since v3.3,task_177 / M1-03;task_178 / M1-04 扩到 exit):
  //   load / archive / unload 都是异步的 ⇒ 连点两次可能并发,
  //   并发会让两条 project.changed 交错、activeInstanceId 被后写覆盖(谁赢取决于 IO 完成顺序)。
  //   串行化 ⇒ 一次切换一条事件、顺序确定(后点的后切)。
  // why enter 与 exit 共用一条链:切换方向相反 ⇒ 必须**互斥** ——
  //   exit 若插进 enter 的 IO 中途,会把「刚载入还没落稳」的实例直接归档卸载。
  let switchChain: Promise<void> = Promise.resolve();
  const reportUnhandled = options.onUnhandled ?? ((): void => { /* 默认不打扰;dev 入口与单测会注入 */ });

  const rejectTaskRetry = (taskId: string, message: string): void => {
    const at = Date.now();
    store.pushNotice({
      id: `notice_task_retry_${taskId}_${at}`,
      level: 'warn',
      text: message,
      createdAt: at,
      expiresAt: at + NOTICE_TTL_MS,
      source: 'core/task',
    });
    emitWorldEvent({ type: 'task.retry.failed', taskId, message });
  };

  const latestFailedTaskForUnit = (unitId: string) => {
    const state = store.getState();
    const characterId = state.units.find((unit) => unit.id === unitId)?.characterId;
    if (!characterId) return null;
    return (state.tasks ?? [])
      .filter((task) => task.characterId === characterId && task.status === 'failed')
      .sort((a, b) => b.createdAt - a.createdAt)[0] ?? null;
  };

  /**
   * @since v3.1 这五条命令由 agent-link 消费(它自己订阅同一通道)。
   * runtime 这里**不转发**--转发会让同一命令被处理两次(重复建链、重复发消息)。
   * 识别出来只为把它们从 unhandled 里摘掉;未注入 manager 时它们仍按未落地处理。
   */
  const isAgentLinkCommand = (command: HudCommand): boolean => {
    switch (command.type) {
      case 'link.open':
      case 'link.resume':
      case 'link.reconnect':
      case 'link.close':
      case 'chat.send':
        return agentLink !== undefined;
      default:
        return false;
    }
  };

  /**
   * 提示词直发的立单（@since v3.11，task_155）：`task.assign` 带 `createMission` 时，
   * **先立一条任务单**（标题缺省 = 占位「生成中…」），再把任务挂到这条任务单上。
   *
   * why 立单与派工必须在同一个 runtime 里一次落地：任务单的 id 是回报链的钥匙
   *   （app 层 task-service 据此把终态与**生成的标题**回报给这条任务单），
   *   而 HUD 派发是 fire-and-forget 的 —— 拿不到新任务单的 id，两步走必然断链。
   *
   * why 立完单就确认开工（accept → running）：任务单要先处在「在办」相位，
   *   终态回报（settleMission）才有着陆点（@since task_1797009318241_10：
   *   回报落在 awaiting_review，done 只认显式关单）。
   *
   * 返回任务单 id；立单失败（超上限等）返回 undefined —— 那时任务照常派发（不带任务单），
   *   用户至少还能把活儿派出去（失败原因由 mission manager 的 Notice 如实报出）。
   */
  const launchMissionId = (command: Extract<HudCommand, { type: 'task.assign' }>): string | undefined => {
    const spec = command.createMission;
    if (!spec) return command.missionId ?? undefined;
    const title = spec.title?.trim() || MISSION_TITLE_PENDING;
    const created = mission.createMission({
      title,
      unitIds: spec.unitId ? [spec.unitId] : [],
      brief: spec.brief,
    });
    if (!created) return undefined;
    // 接单即开工：确认后任务单落在 running（终态回报有着陆点）。
    const running = mission.decideMission(created.id, 'accept');
    return (running ?? created).id;
  };

  const handleCommand = (command: HudCommand): void => {
    switch (command.type) {
      case 'unit.select':
        // HudCommand 的 mode 只有 set / toggle,与选择状态机的动作同名,直接映射,不做二次翻译
        applySelection(store, { type: command.mode, unitIds: command.unitIds });
        return;
      // @since v3.6(task_116)危险区「重置编组」:设置页确认框点「确认执行」后发这条命令 →
      //   core 清空选择集 + 编组槽位(同一次广播)。此前该命令无人处理,core 只报「未处理 command」。
      //   why 不让 HUD 自己清:铁律是 hud 只发命令、不改 WorldState(否则 HUD 与 world 两侧状态会分叉)。
      case 'selection.reset':
        applySelectionReset(store);
        return;
      // @since v3.52(mission_1797202241719_21)危险区「清理缓存」:设置页确认框点「确认执行」
      //   后发这条命令 → core 清掉缓存层(core/cache.ts)的记忆表 + 写水位回执 + 回 info Notice
      //   (三件事同一次 setState,同 selection.reset 的「一次操作一次广播」纪律)。
      //   可观察效果:① cacheWatermark 落进快照(水位回落,HUD 与测试看得见);② 后续派生投影
      //   前置校验 cache.has 全部落空(必然重算);③ 通知中心多一条 core/cache 来源的结果反馈。
      //   why core 清而不是 HUD 自己清:缓存层在 core 侧,HUD 只有命令一条路(铁律同上)。
      case 'cache.clear':
        applyCacheClear(store);
        return;
      // @since v3.21 右击移动(task_045):HUD 入口。编队终值广播见 applyUnitMove ——
      // 位置立即生效于状态(世界层 UnitObject),动画只是渲染过渡;落库链路由 unit.position 自动跟随。
      case 'unit.move':
        applyUnitMove(store, command.unitIds, command.x, command.y);
        return;
      // @since v3.34 编组槽位(task_058):存入/召回统一落点(Notice 同次广播,见 applyControlGroupCommand)。
      case 'unit.group.assign':
      case 'unit.group.recall':
        applyControlGroupCommand(store, command);
        return;
      // @since v3.33 小地图跳转(task_057):钳进世界边界后转发到 world 通道(同名事件)。
      // core 不持有相机状态,不在这里算视口 —— 消费者是场景(bridge 转发 syncCameraCenter,
      // 场景按视口再钳一次后落位并回发 camera.moved)。同 task.* 「core 发出、world 消费」先例。
      case 'camera.center': {
        const clamped = clampWorldPoint({ x: command.x, y: command.y });
        emitWorldEvent({ type: 'camera.center', x: clamped.x, y: clamped.y });
        return;
      }
      case 'camera.overview':
        emitWorldEvent({ type: 'camera.overview' });
        return;
      // @since task_224 / S2a 顶栏品牌位在总览态的「返回战场」:只转发同名事件到 world 通道
      //   (消费者是场景,bridge 转发 syncCameraExitOverview)。不退出项目、不改任何状态 --
      //   落点由世界层决定,core 不持有坐标,同 camera.overview 惯例。
      case 'camera.exit-overview':
        emitWorldEvent({ type: 'camera.exit-overview' });
        return;
      // @since v3.3 镜头震动(task_080):里程碑大字的那记小震。钳制(core/camera.ts 的 clampShake:
      //   时长 ≤ 500ms、强度 ≤ 2% 视口)后以同名 WorldEvent 转发到 world 通道 ——
      //   消费者是场景相机(bridge 转发 syncCameraShake)。core 不持有相机状态,只做钳制与转交
      //   (同 camera.center 的两段式:命令是 hud → core 的意向,事件是 core → world 的落位指令)。
      case 'camera.shake': {
        const shake = clampShake(command.durationMs, command.intensity);
        emitWorldEvent({ type: 'camera.shake', durationMs: shake.durationMs, intensity: shake.intensity });
        return;
      }
      // @since v3.3(task_081)导演模式开关:HUD 顶栏「🎬 导演」按钮 → core 写状态
      //   (WorldState.directorEnabled —— 按钮回显的唯一真相) + 以同名 WorldEvent 转发到
      //   world 通道(消费者是战场侧的导演控制器,由它自动订阅任务事件编排镜头)。
      //   core 不持有镜头,只做「记状态 + 转交」(同 camera.center / camera.shake 口径)。
      case 'camera.director': {
        store.setDirectorEnabled(command.enabled);
        emitWorldEvent({ type: 'camera.director', enabled: command.enabled });
        return;
      }
      // @since v3.4(task_091)事件轨点选单位(HUD v3.4 · Z2 事件轨):条目点击 → focus.unit。
      //   core 只做转发(不写 WorldState —— 联动是瞬态表现,同 camera.shake 口径):
      //   以同名 WorldEvent 发到 world 通道,消费者是世界层(task_092:单位描边高亮 +
      //   左下条目到中屏单位的引导弧线)。HUD 绝不直接调 world(铁律)—— 与 camera.center
      //   同一两段式:命令是 hud → core 的意向,事件是 core → world 的落位指令。
      case 'focus.unit': {
        emitWorldEvent({ type: 'focus.unit', unitId: command.unitId });
        return;
      }
      // @since v3.3(task_218 / IX-05)agent 卡片「聚焦」→ unit.focus:此前是**死命令**
      //   (core 无 case ⇒ 落 reportUnhandled,点了没反应)。现在 core 接线:转发同名
      //   WorldEvent 到 world 通道,消费者是世界场景 —— 场景按 unitId 查单位并把镜头对过去。
      // why 不在 core 改写成 camera.center:core **不持有坐标**(UnitView 明文「不含位置」,
      //   位置真相在世界层)⇒ unitId → 世界点的换算只能在 world 侧做;core 只做转发(同
      //   focus.unit / camera.shake 两段式口径)。与 focus.unit 不混淆:本条动镜头,
      //   focus.unit 描边 + 引导弧线(不动镜头)。
      case 'unit.focus': {
        emitWorldEvent({ type: 'unit.focus', unitId: command.unitId });
        return;
      }
      // @since v3.3 任务域:命令翻译只在 core/mission 里有一份(manager 负责转状态机动作 + 写库 + 报错)
      // @since v3.38(task_077):可选 brief / dependsOn 透传 —— 缺省即裸任务,既有构造点零改动。
      case 'mission.create':
        mission.createMission({
          title: command.title,
          unitIds: command.unitIds,
          brief: command.brief,
          dependsOn: command.dependsOn,
          priority: command.priority,
        });
        return;
      case 'mission.assign':
        mission.assignMission(command.missionId, command.unitIds);
        return;
      case 'mission.confirm':
        mission.decideMission(command.missionId, command.decision);
        return;
      case 'mission.cancel':
        mission.cancelMission(command.missionId);
        return;
      // @since mission_1796653799586_19 K2：人工关单 —— 与角色任务 completed 的自动关单走同一个
      //   manager.completeMission（相位守门与聚合验收都在 core/mission 里，runtime 只转译）。
      case 'mission.complete':
        mission.completeMission(command.missionId);
        return;
      // @since v3.6(task_120):撤掉一条从未开工的编组任务(draft / pending)—— 不是相位迁移,
      // 是从世界态里移除(不留终态墓碑)。判据在 core/mission/machine.ts 的 canRemoveMission。
      case 'mission.remove':
        mission.removeMission(command.missionId);
        return;
      // @since mission_1797317009199_101 确认撤回(confirmed → pending 的受控回退):
      // 相位合法性在 @stratix-rts/task-engine 的相位机,挂载守门在 manager.withdrawMissionConfirmation
      // (名下有未结算挂载任务时拒绝 —— 已开工的活儿不跟着回退)。
      case 'mission.withdraw-confirm':
        mission.withdrawMissionConfirmation(command.missionId);
        return;
      // @since v3.38(task_077):检查点记账 —— 静默(不发 Notice),终态由 core/mission 裁决并静默拒绝。
      case 'mission.checkpoint':
        mission.checkpointMission(command.missionId, command.note);
        return;
      // @since task_201_02 一次原子拆解:直调同一 manager(与 mission.* 同一口径 —— 任务域无 IO
      //   无长驻资源,四行 case 换一层归属判定不值)。合同校验 / 物化 / 容量 / 原子写入全在
      //   manager 的同一次 setState 里;本单只接 core 命令通道,不接 MCP / HTTP / UI。
      case 'mission.decompose':
        mission.decomposeMission(command.missionId, command.specs);
        return;
      // @since v3.6 角色提示词写入:落到 character manager(不再走 onUnhandled)。
      // 合法性与 trim 由 core/character/persona.ts 校验;被拒走 Notice(manager 内部完成)。
      case 'character.persona.update':
        character.updatePersona(command.characterId, command.prompt);
        return;
      // @since v3.20 角色形象写入(task_041 形象编辑面板):落到 character manager。
      // 形状合法性由 core/character/profile.ts 的 resolveAppearance 校验(与建档同一口径);
      // ★ 解锁门槛不在 core 判(是编辑 UI 的引导约束,见 types.ts 命令注释);
      // 写入时同步刷新该角色战场单位的外观投影(同一次 setState,战场与档案不漂移)。
      case 'character.appearance.update':
        character.updateAppearance(command.characterId, command.appearance);
        return;
      // @since v3.29 角色级上下文注入开关（task_053，agent-panel 角色卡的「上下文」钮）：
      // 落到 character manager（同 persona.update 口径）；被拒（不在档）走 Notice。
      // 落库由存档协调器顺 characters diff 自动写 context_enabled 列（schema v9）。
      case 'character.contextEnabled.update':
        character.updateContextEnabled(command.characterId, command.enabled);
        return;
      // @since v3.35 角色改名(task_059 编辑中心·档案 tab):落到 character manager。
      // 名字形状由 core/character/profile.ts 的 resolveCharacterName 裁决(与建档同一份);
      // 重名(除自己)由 manager 判(要看状态,error 级 Notice);写入时同步刷新该角色战场
      // 单位的 name 投影(同一次 setState,战场与档案不漂移)。
      case 'character.name.update':
        character.updateName(command.characterId, command.name);
        return;
      // @since task_254_01 角色级模型绑定 / 解绑（契约与读写面的改档面）：落到 character manager。
      // 形状由 core/character/profile.ts 的 resolveCharacterModelBinding 裁决（与建档同一份）；
      // null = 解绑；同值幂等不广播；只写 characters（战场单位不投影 model，无单位同步）。
      // ⚠️ 运行期把 model 透传给 CLI 是第二半（task_254_02）—— 本 case 只落库，不改任何派单行为。
      case 'character.model.update':
        character.updateModel(command.characterId, command.model);
        return;
      // @since v3.7 角色建档(首启引导):落到 character manager(不再走 onUnhandled)。
      // 建档合法性由 core/character/profile.ts 的纯函数裁决;同名冲突 / 条数上限由 manager 判;
      // 落库后由本文件的 store 订阅把整份 WorldState(含 characters)全量广播给两侧。
      case 'character.create':
        character.createCharacter({
          name: command.name,
          agentKind: command.agentKind,
          skinId: command.skinId,
          persona: command.persona,
          appearance: command.appearance,
          // @since task_254_01：可选的角色级模型绑定（缺省 = 未绑定，档案里不带 model 键）。
          model: command.model,
        });
        return;
      // @since v3.7(task_129) 名册清理:删除角色档案 —— 落到 character manager(不再走 onUnhandled)。
      // 占用判定(在任务中 / 在线)与落库都在 manager 内的一次 setState 里完成;
      // 被拒(不在档 / 占用中)走 Notice(manager 内部完成),状态不变。
      case 'character.delete':
        character.deleteCharacter(command.characterId);
        return;
      // @since v3.16 角色任务派发(task_037):落到 task manager(不再走 onUnhandled)。
      // prompt 合法性与角色在档由 manager 裁决;agent 绑定 / 检出的守门在 app 层 task-service
      // 出队时做(不满足 → failTask 直达 failed,状态里看得见原因)。
      // @since v3.26(task_050):可选 targetCharacterId 透传 —— 指定承接人直达其队列,
      // 在档校验在 manager(不存在 → error Notice);「自动」的择人决策在 HUD 推荐纯函数。
      // @since v3.36(task_076):可选 missionId 原样透传,终态回报由 app 层 task-service 完成。
      // @since v3.50(task-timeout):可选 timeoutMs 原样透传,首轮与续段由 app 层 task-service 使用。
      // @since v3.11(task_155):可选 createMission —— **顺带立一条任务单**(提示词直发路径)。
      //   立单与派工在同一个 core runtime 里原子落地:任务单的 id 就是回报链的钥匙
      //   (HUD 派发是 fire-and-forget 的,拿不到新任务单的 id —— 两步走必然断链)。
      case 'task.assign': {
        const missionId = launchMissionId(command);
        const assigned = task.assignTask({
          characterId: command.characterId,
          prompt: command.prompt,
          targetCharacterId: command.targetCharacterId,
          missionId,
          timeoutMs: command.timeoutMs,
          idleTimeoutMs: command.idleTimeoutMs,
          // 受理段窗口（@since task_1798591680085_7）：原样透传（给了才带键，缺省 undefined）。
          provisionTimeoutMs: command.provisionTimeoutMs,
          maxOutputEvents: command.maxOutputEvents,
          idempotencyKey: command.idempotencyKey,
          driver: command.driver,
          workspace: command.workspace,
          kind: command.kind,
          dependsOn: command.dependsOn,
          // @since SAC A1:拉取式入队字段原样透传(source = 'pull' 时 manager 走入队分支,
          //   发 task.enqueued;缺省 = 派单式,这些键全是 undefined,旧调用方逐字不变)。
          source: command.source,
          spec: command.spec,
          labels: command.labels,
          family: command.family,
          difficulty: command.difficulty,
          needs: command.needs,
          risk: command.risk,
          priority: command.priority,
          poolHint: command.poolHint,
          pipeline: command.pipeline,
        });
        // 返修回路（@since task_1797009318241_10）：给**待复核**（awaiting_review）的编组任务
        //   继续派任务 ⇒ 拉回 running，并记一条含新任务 id 的检查点。
        // why 接在这里：派单是「同一条编组任务继续派活」的唯一入口，新任务 id 也只有这里拿得到。
        //   非待复核相位时 reopenMission 是静默 no-op（不改相位、不发 Notice），既有派单行为不变。
        if (assigned && missionId) mission.reopenMission(missionId, assigned.id);
        return;
      }
      // @since v3.23 排队任务取消(task_047):同口径直调 manager。相位裁决(仅 queued 可取消)
      // 在状态机,拒绝时 manager 发对应 Notice(running → 提示「先停止」;终态 → 无需取消),
      // 结构化结果(TaskCancelOutcome)不回传 —— 命令通道是 fire-and-forget,UI 反馈靠 Notice。
      case 'task.cancel':
        task.cancelTask(command.taskId);
        return;
      // @since v3.25 任务审批门(task_049):批准 / 驳回同口径直调 manager。相位裁决
      // (仅 awaiting_approval 可批准或驳回)在状态机;批准后的续执行驱动在 app 层
      // task-service(它听 task.approved 事件接手 —— core 零 IO);驳回写 rejectedAt 并保持待批，
      // 由 task.rejected 事件落盘，不走 task.failed。
      case 'task.approve':
        task.approveTask(command.taskId);
        return;
      case 'task.reject':
        task.rejectTask(command.taskId);
        return;
      // @since mission_1797008960193_18 S3 运行中追加指令(steer):转交注入的**steer 端口**
      //   (app 层 task-service —— 它握着 AbortController 与会话 id 台账;core 零 IO,碰不到进程)。
      //   受理 = 中止当前轮后续一轮(resume)或重发原合同(restart),任务全程仍 running(不新增状态词);
      //   拒绝由端口那一侧裁决(没在跑 / 已终态 / 无执行现场 / 上一条还没被接手 / 待批准 / 自循环 …),
      //   core 不另写一套相位判定(与 task.cancel 交给状态机、stopTask 交给 app 层同一纪律)。
      //   端口缺席 = 命令没人接管 → 按未落地处理(onUnhandled)—— 不假装追加成功。
      //   additionalAttempts 是集火变体：core 先验 failed 相位，再交 taskRetry 端口提交真实 confirmation。
      case 'task.steer':
        if (command.additionalAttempts !== undefined) {
          const target = (store.getState().tasks ?? []).find((item) => item.id === command.taskId);
          if (!target || target.status !== 'failed') {
            rejectTaskRetry(command.taskId, '只有失败任务可以通过集火追加尝试');
            return;
          }
          if (!Number.isSafeInteger(command.additionalAttempts) || command.additionalAttempts <= 0) {
            rejectTaskRetry(command.taskId, '追加轮次必须是正整数');
            return;
          }
          if (!taskRetry) {
            reportUnhandled('command', command);
            rejectTaskRetry(command.taskId, '评估确认服务未接上，未追加尝试');
            return;
          }
          taskRetry(command.taskId, command.additionalAttempts);
          return;
        }
        if (taskSteer) {
          taskSteer(command.taskId, command.instruction, command.by);
        } else {
          reportUnhandled('command', command);
        }
        return;
      // @since v3.43(task_093 / v3.2a S3)会话中断:落到 session manager(与 mission / task 同一口径:
      //   命令直接调 manager,状态裁决在 core/session 的状态机里 —— 已收尾 / 已中断的会话被拒并回 Notice)。
      //   why 需要它:互聊超时此前是"静默丢弃"(会话没了、历史也没了)—— 中断标记让会话可见、可查。
      case 'session.interrupt':
        session.interruptSession(command.sessionId);
        return;
      // @since v3.47(task_101 / v3.2b-B2)会话恢复:转发给注入的**恢复端口**(app 层互聊引擎 ——
      //   它把回灌的上文喂回参与者并重启轮转;core 不跑互聊,只做转发,同 pipeline.start 纪律)。
      //   端口缺席 = 命令没人接管 → 按未落地处理(不假装恢复成功)。
      case 'session.resume':
        if (sessionResume) {
          sessionResume(command.sessionId);
        } else {
          reportUnhandled('command', command);
        }
        return;
      // @since v3.48(task_102 / v3.2b-B3)会话分叉:直调 session manager(与 session.interrupt 同一口径)——
      //   分叉是**纯 core 逻辑**(读事件流 → 复制到 atSeq → 建新会话),不需要 app 层引擎接手,
      //   所以这里没有注入端口(与 resume 不同:resume 要把上文喂回模型、重启轮转,那件事在 app 层)。
      //   源会话全程只读;读不到事件流时 manager 如实拒绝并回 Notice(不编造一条空分叉)。
      case 'session.fork':
        session.fork(command.sessionId, command.atSeq);
        return;
      // @since v3.27(task_051)流水线发起:转交注入的编排器端口(app 层 pipeline-service)。
      // 与 task.* 不同,这里不直调 manager -- 流水线不是 core 实体(见 RuntimeOptions.pipeline
      // 注),runtime 只把命令交给端口。未注入时按未落地处理(agent-link 命令同一口径)。
      case 'pipeline.start':
        if (pipeline) {
          pipeline.runPipeline(command.spec, command.issue);
        } else {
          reportUnhandled('command', command);
        }
        return;
      // @since v3.3(task_177 / M1-03)进入副本:core 一手裁决(**纯逻辑 + 端口调用**,core 零 IO)。
      //   ① inspect ⇒ 存在？未归档？路径在？ ② load ⇒ ③ 写 activeInstanceId + 广播 project.changed。
      //   任一步失败 ⇒ **拒绝**(activeInstanceId 保持不变)+ 广播 project.enter.failed。
      //   端口缺席 = 命令没人接管 → 按未落地处理(不假装进入成功;同 session.resume 口径)。
      //   why 走串行链:裁决是异步的(load 是 Promise),并发进入会让事件交错、状态被后写覆盖。
      case 'project.enter':
        if (!instanceLoader) {
          reportUnhandled('command', command);
          return;
        }
        switchChain = switchChain
          .then(() => adjudicateProjectEnter(instanceLoader, store, command.instanceId))
          .catch(() => {
            // 端口失败已在裁决内兜成「拒绝」;此处只保证**链条不断**(后续进入仍能排队执行)。
          });
        return;
      // @since v3.3(task_178 / M1-04)退出副本:core 一手裁决(**纯逻辑 + 端口调用**,core 零 IO)。
      //   ① archive ⇒ ② unload ⇒ ③ 写 activeInstanceId = null + 广播 project.changed(null)。
      //   任一步失败 ⇒ **拒绝退出**(用户留在副本内):activeInstanceId 保持不变、**不广播** project.changed。
      //   端口缺席 = 命令没人接管 → 按未落地处理(不假装退出成功;同 project.enter 口径)。
      //   why 与 enter 共用串行链:切换方向相反 ⇒ 必须互斥(exit 不能插进 enter 的 IO 中途)。
      case 'project.exit':
        if (!instanceLoader || !projectArchive) {
          reportUnhandled('command', command);
          return;
        }
        switchChain = switchChain
          .then(() => adjudicateProjectExit(projectArchive, instanceLoader, store))
          .catch(() => {
            // 端口失败已在裁决内兜成「拒绝」;此处只保证**链条不断**(后续切换仍能排队执行)。
          });
        return;
      // @since v3.6 屏位路由:
      //   'main' 与 'chat' 都不入 currentScreen:
      //     - 'main' 是"回主屏"语义,与字段为空等价(缺省回落读取方自管);
      //     - 'chat' 由 core 解释为"打开聊天抽屉"(HUD 抽屉仍由原 chat-drawer 自治),
      //       不写屏位字段就与现有抽屉协议不冲突。
      //   'settings' / 'character' 落到 currentScreen,供 main-screen 据此切换渲染。
      case 'ui.navigate':
        store.setCurrentScreen(command.screen === 'main' || command.screen === 'chat' ? null : command.screen);
        return;
      // @since v3.4（task_096）HUD 信息层级三档:
      //   HUD 的三档开关发这条命令 → core 写 WorldState.infoLayer → state 广播回两侧。
      //   HUD 侧据此降 L1 对比 / 收起 L2（CSS 变量切换）；world 侧据此让位（L3 元素订阅这条广播）。
      //   core 只做「记状态 + 广播」—— 层级语义（哪档降多少）在 core/info-layer.ts 的纯函数里，
      //   视觉呈现全在 hud 侧；core 不认识 DOM（铁律：core 零 IO）。
      case 'hud.layer.set':
        store.setInfoLayer(normalizeInfoLayer(command.layer));
        return;
      // @since v3.6（task_115）皮肤切换接地:
      //   theme.set 的**效果**由 HUD 本地消费 —— token 样式表切换 + localStorage 记忆,
      //   落点在 hud/bridge/bus-adapter 与 hud/theme/theme-controller（皮肤是**每客户端本地**的
      //   展示偏好,token 也在本机 DOM 上,core 无从插手)。
      //   core 这里只做「接地」:显式吞掉这条命令,不再掉进 default 分支报「未处理 command」
      //   （此前每切一次皮肤 console 就多一条警告 —— 死功能排查时的噪音源）。
      //   why 不写进 WorldState:皮肤不进状态机(不进任何 core 逻辑),另立字段 = 第二个真相源
      //   (见 core/types.ts 的「用户偏好」段 —— 契约已冻结这条纪律)。
      case 'theme.set':
        return;
      // @since v3.4（task_094）演出占用 / 释放（Z6 沉浸层接线）:
      //   演出本体（里程碑大字组件 / 回放控制器）发这条命令 → core 记 WorldState.layerHolds
      //   → 重算有效档（有占用 = L3）→ 广播回两侧。
      //   HUD 侧据此降 L1 对比 / 收起 L2；world 侧据此让位（L3 元素订阅这条广播）。
      //   占用语义在 store（计数裁决：三个演出可同时在演，谁先结束谁先放手）。
      //   非法占用源直接忽略（显示密度不该让命令失败 —— 与 normalizeInfoLayer 同一态度）。
      case 'hud.layer.hold':
        if (!isLayerTrigger(command.trigger)) return;
        store.setLayerHold(command.trigger, command.active === true);
        return;
      // @since v3.47（task_1797248631889_28）界面语言切换（settings.locale 接线）:
      //   设置屏语言行发这条命令 → core 落 WorldState.locale → 广播回两侧。
      //   与 theme.set 的分工:语言将来要被 world 侧叙事消费（任务描述 / 角色台词）,
      //   那类消费方与 HUD 零直接调用（总线铁律）—— 真相必须进 core 状态广播,
      //   不能像皮肤那样留在每客户端的 HUD 本地。
      //   非法词表值静默忽略（显示偏好不该让命令失败 —— 与 hud.layer.set 口径一致）;
      //   落库后经 localePersist 端口回调（core 零 IO,持久化实现在 app 层注入;
      //   端口缺席 = 只会话内生效,不假装持久化成功）。端口异常吞掉不打断广播回路
      //   （命令总线是同步的 —— 与 session manager 的 persistRecord 同一态度）。
      case 'settings.locale':
        if (!isLocale(command.locale)) return;
        {
          // why 引用对比而不是比 locale 值：store 对「值没变」返回同一引用（不广播）——
          //   重复点击当前语言不该既不广播又去写一遍盘（no-op 就全程 no-op）。
          const before = store.getState();
          const after = store.setLocale(command.locale);
          if (after !== before) {
            try {
              localePersist?.(command.locale);
            } catch {
              /* 持久化失败不打断语言回路（注入件自己记日志）。 */
            }
          }
        }
        return;
      default:
        if (isAgentLinkCommand(command)) return; // agent-link 已订阅处理
        // theme.set 由 hud bridge 本地消费(见 hud/bridge/bus-adapter),core 侧仅记账;
        // 记账形态尚未定(见 types.ts theme.set 注释),目前命令不进入 core runtime 的 switch。
        reportUnhandled('command', command);
    }
  };

  const handleWorldEvent = (event: WorldEvent): void => {
    switch (event.type) {
      case 'unit.click':
        applySelection(store, {
          type: isAdditiveClick(event.mods) ? 'toggle' : 'set',
          unitIds: [event.unitId],
        });
        return;
      // @since v3.3(task_214 / IX-03)画布双击 agent → 打开该 agent 的单独聊天框:
      //   world 发事件(core 无坐标无 DOM,但**认得单位**)→ core 裁决「这个单位关联哪个角色」
      //   → 写 WorldState.chatTarget → state 广播 → HUD 聊天抽屉订阅后开框。
      // why 裁决在 core:铁律 2「core 是唯一裁决方」—— 单位→角色的映射是业务事实,
      //   不该由 world 或 HUD 各自解释一遍(会漂)。
      // why 未关联角色的单位直接忽略:没有可开的聊天框,**不猜**(不按单位名硬凑角色)。
      case 'unit.chat.open': {
        const unit = store.getState().units.find((u) => u.id === event.unitId);
        const characterId = unit?.characterId ?? null;
        if (!characterId) return;
        store.setChatTarget(characterId);
        return;
      }
      case 'unit.focus-fire': {
        const target = latestFailedTaskForUnit(event.unitId);
        if (target) emitWorldEvent({ type: 'task.retry.requested', task: target });
        return;
      }
      // @since v3.21 框选闭环(task_045):命中判定在世界侧(core 无坐标),上报方把 id 补在事件上 ——
      // 带 id 才落选择集(空数组 = 拖空框/点空地,明确清空);没 id 维持「未处理」观测口径,
      // 与老调用方(dev 观测/合成事件)兼容。Shift = 加选(add),否则覆盖(set)。
      case 'selection.box':
        if (event.unitIds === undefined) {
          reportUnhandled('world', event);
          return;
        }
        applySelection(store, {
          type: event.additive === true ? 'add' : 'set',
          unitIds: event.unitIds,
        });
        return;
      // @since v3.21 战场右击移动(task_045):世界层入口,与 HudCommand unit.move 共用落位逻辑。
      case 'unit.move':
        applyUnitMove(store, event.unitIds, event.x, event.y);
        return;
      // @since v3.3(task_081)导演模式开关(反向通道):world 检测到**手动介入**时发本事件
      //   (enabled=false)→ core 把开关写回 false 并广播(HUD 顶栏按钮随之熄灭)。
      //   手动优先是硬规则(DEMO-PLAN §7):导演模式下主播一碰镜头,导演立刻让位。
      //   HUD 发起的同一条事件也会回到这里 —— 幂等(store 值没变即不广播),不构成回路。
      case 'camera.director':
        store.setDirectorEnabled(event.enabled);
        return;
      // @since v3.30 agent 健康位接地(task_054):app 层 health-monitor 发出的在线/离线广播,
      //   落点 = 该 kind 名下单位的 online 位(见 applyAgentConnectivity;与 unit.move 同为
      //   真正写状态的少数事件 —— 多数事件只显式接地不消费)。忙闲 status 不动(正交语义)。
      case 'agent.online':
        applyAgentConnectivity(store, event.kind, true);
        return;
      case 'agent.offline':
        applyAgentConnectivity(store, event.kind, false);
        return;
      default:
        // camera.moved:WorldState 契约里没有相机字段(core/types.ts 冻结版),不做业务处理。
        //   事件由 world 场景相机回调发出(bus-adapter 合并窗口后上报),消费者是 app 层
        //   main-entry 的小地图视口同步订阅(按 center + zoom 换算视口矩形喂 minimap.setViewport)
        //   -- core 状态机不消费相机位姿,同 unit.position 惯例显式接地,不进 onUnhandled
        //   (否则每次镜头移动/钳制都会报一次「未处理」噪音)。
        // unit.position(@since v3.12,task_033):位置真相在 world,core 状态机不消费坐标 --
        //   本事件的消费者是 app 层持久化订阅者(落 unit_positions 表,防抖写),
        //   这里显式接地(不进 onUnhandled),否则正常运行时每次落位都会报一次"未处理"噪音。
        // task.queued / started / completed / failed(@since v3.16,task_037):core/task 的
        //   manager 发出的生命周期事件,消费者是 app 层 task-service(出队执行)与任务落库订阅者,
        //   core 状态机不消费 -- 同 unit.position 惯例显式接地,不进 onUnhandled。
        // task.cancelled(@since v3.23,task_047):取消事件同面 —— 消费者 task-service 据此从
        //   待执行队列剔除(防「取消与出队同帧」竞态) + 落库订阅者落 cancelled 快照,同接地。
        // task.awaiting_approval / task.approved(@since v3.25,task_049):审批门生命周期事件,
        //   消费者 task-service(挂起占位 / 批准接手续执行)与落库订阅者,同 task.* 接地口径
        //   (startsWith('task.') 已覆盖,这里只补记契约语义)。
        // exp.gained（@since v3.18，task_039）：app 层发射的经验事件，消费者是 app 层
        //   progression-service（task_040）：经 character manager 累加进 WorldState.characters、
        //   升级则广播 level.up。core 状态机不消费（不写 WorldState），同惯例显式接地 ——
        //   否则每次任务收尾 / 对话轮都会报一次「未处理」噪音。
        // level.up（@since v3.19，task_040）：progression-service 发出的升级广播，消费者是
        //   UI 反馈（041 的解锁提示 / toast 等）；等级真相在 characters 里且已先行落库，
        //   core 状态机不消费 —— 同惯例显式接地，不进 onUnhandled。
        if (event.type === 'unit.position') return;
        // camera.center(@since v3.33,task_057):同名 WorldEvent 是 handleCommand 转发出去的
        //   小地图跳转指令,消费者在世界场景(bridge 转发 syncCameraCenter) -- core 发出后
        //   又在 world 通道上回到本订阅一次,这里显式接地(同 unit.position 惯例,不进 onUnhandled)。
        if (event.type === 'camera.center') return;
        if (event.type === 'camera.overview') return;
        // camera.exit-overview(@since task_224 / S2a):同名 WorldEvent 是 handleCommand 转发出去的
        //   「返回战场」指令,消费者在世界场景(bridge 转发 syncCameraExitOverview) -- core 发出后
        //   又在 world 通道上回到本订阅一次,这里显式接地(同 camera.overview 惯例,不进 onUnhandled)。
        if (event.type === 'camera.exit-overview') return;
        // camera.viewmode(@since task_224 / S2a):世界场景在「总览 / 战场」翻转时广播的本机视图态,
        //   消费者是 HUD(品牌位双态与读屏播报) -- core 状态机不消费(相机与图层可见性的真相在
        //   世界层,不写 WorldState),同 camera.moved 惯例显式接地,不进 onUnhandled。
        if (event.type === 'camera.viewmode') return;
        // camera.shake(@since v3.3,task_080):同名 WorldEvent 是 handleCommand 转发出去的
        //   里程碑震动指令,消费者在世界场景(bridge 转发 syncCameraShake) -- core 发出后
        //   又在 world 通道上回到本订阅一次,这里显式接地(同 camera.center 惯例,不进 onUnhandled)。
        if (event.type === 'camera.shake') return;
        // focus.unit(@since v3.4,task_091):同名 WorldEvent 是 handleCommand 转发出去的
        //   单位联动指令,消费者是世界层(task_092) -- core 发出后又在 world 通道上回到
        //   本订阅一次,这里显式接地(同 camera.shake 惯例,不进 onUnhandled)。
        if (event.type === 'focus.unit') return;
        // unit.focus(@since v3.3,task_218 / IX-05):同名 WorldEvent 是 handleCommand 转发出去的
        //   单位聚焦指令,消费者是世界场景(bridge 转发 syncUnitFocus → 镜头对到该单位) --
        //   core 发出后又在 world 通道上回到本订阅一次,这里显式接地(同 focus.unit 惯例,
        //   不进 onUnhandled)。
        if (event.type === 'unit.focus') return;
        if (event.type === 'camera.moved') return;
        if (event.type === 'exp.gained') return;
        if (event.type === 'level.up') return;
        if (event.type.startsWith('task.')) return;
        // pipeline.completed / pipeline.failed(@since v3.27,task_051):app 层 pipeline-service
        //   发出的整线终态广播,消费者是组合根接的 toast(UI 反馈)。core 状态机不消费
        //   (编排态不进 WorldState,见 core/task/pipeline.ts 架构注) -- 同 task.* 惯例显式接地。
        if (event.type.startsWith('pipeline.')) return;
        // unit.speaking(@since v3.37,task_062):app 层 chat-service 发出的「正在说话」标志位广播,
        //   消费者是战场场景(bridge 转发 syncUnitSpeaking -> unit-layer 头顶气泡)。纯瞬态表现,
        //   不写 WorldState(core 状态机不消费) -- 同 unit.position 惯例显式接地,不进 onUnhandled
        //   (否则每轮对话起止都会报一次「未处理」噪音)。
        if (event.type === 'unit.speaking') return;
        // unit.bubble(@since v3.3,task_077):world 层要求某个单位冒一句话(气泡系统 task_076 消费),
        //   纯瞬态表现,不写 WorldState -- 同 unit.speaking 惯例显式接地,不进 onUnhandled
        //   (否则每次下达指令都会报一次「未处理」噪音)。
        if (event.type === 'unit.bubble') return;
        // fx.sound(@since v3.3,task_077):音效钩子(声音包 v3.3-10 消费),战场只发事件不做音频 --
        //   同上,显式接地。
        if (event.type === 'fx.sound') return;
        // replay.beat(@since v3.3,task_082):当日回放的节拍广播,消费者是世界场景
        //   (bridge 转发 syncReplayBeat -> objects/replay-layer 画回放化身)。纯瞬态表现,
        //   不写 WorldState -- 同 unit.bubble 惯例显式接地,不进 onUnhandled
        //   (否则拖一次时间轴就会报一串「未处理」噪音)。
        if (event.type === 'replay.beat') return;
        // demo.focus 与 replay.beat 同为纯表现事件：由组合根本机发给战场，
        // core 不消费坐标、不写 WorldState，显式接地即可。
        if (event.type === 'demo.focus') return;
        // project.changed / project.enter.failed / project.exit.failed(@since v3.3,
        //   task_177 / M1-03;task_178 / M1-04):core 自己在
        //   world 通道上发出的三条事件(切换信号 / 拒绝信号),会绕回本订阅一次 —— 显式接地
        //   (同 camera.center 惯例),不进 onUnhandled(否则每次切副本都报一次「未处理」噪音)。
        if (event.type === 'project.changed') return;
        // project.click 由组合根翻译成 project.enter；core 只接地，不复制项目进入状态机。
        if (event.type === 'project.click') return;
        if (event.type === 'project.enter.failed') return;
        if (event.type === 'project.exit.failed') return;
        reportUnhandled('world', event);
    }
  };

  let stop: (() => void) | null = null;

  const start = (): (() => void) => {
    if (!stop) {
      const offs: Unsubscribe[] = [
        // 状态一变就广播:这是 core → world / hud 的唯一出口,两侧都不许直接读 store
        store.subscribe(emitState),
        onCommand(handleCommand),
        onWorldEvent(handleWorldEvent),
      ];
      // @since v3.1 agent-link 与总线同生共死:连接是外部资源,运行时停了就必须关(资源必须可清理)
      const stopAgentLink = agentLink?.start();
      stop = () => {
        offs.forEach((off) => off());
        stopAgentLink?.();
        stop = null;
      };
    }
    return stop;
  };

  return {
    store,
    start,
    get running() { return stop !== null; },
  };
}
