/**
 * 文件职责：world ↔ core 的**双向总线桥**（本任务的核心通信件）。
 *   方案来源：docs/REFACTOR_PLAN_V3.md §1 通信铁律 + §2「world/bridge/bus-adapter.ts」。
 * 输入：
 *   - state → 场景：订阅 core/bus 的 state 通道，收到 WorldState 后驱动 WorldScenePort 同步；
 *   - 场景 → core：场景调用本文件返回的 WorldEventSink，桥接层转成 WorldEvent 发回 core；
 *   - world 通道 → 场景（@since v3.17，task_038）：订阅 world 通道上的 task.started /
 *     completed / failed 生命周期事件（core/task 发出，挂在 world 通道 —— 见 types.ts 的取舍注），
 *     筛出这三条转给可选端口钩子 syncTaskEvent，驱动战场工作表现（objects/task-fx*）；
 *   - state 通道 → 场景（@since v3.3，task_078）：missions + tasks 一并转发 syncTasks，
 *     驱动地图上的任务建筑三态与区域点亮（objects/task-building*）；
 *     @since v3.25（task_049）追加转发 task.awaiting_approval（挂起画 ?）与 task.approved
 *     （折算 started —— 批准后回工作环）；
 *   - state 通道 → 场景（@since v3.3，task_184 / M1-10）：转发**前**按当前 instanceId 过滤 ——
 *     转发给场景的 units / missions / tasks **全部**属于当前副本（scope 感知转发）；
 *     当前副本的真相来源 = state 通道的 `activeInstanceId`（随 store 同步广播，见下）；
 *   - state 通道 → 场景（@since task_210_03_02）：转发**人设个性档案索引**
 *     （characters → 角色 id → 口头禅 / 个性动作），战场据此演个性动作、冒口头禅；
 *     只在索引真的变了时才转发（每次广播都走 applyState ⇒ 不重发）。
 *   - state 通道 → 场景（@since v3.3，task_187 / M1-13）：再转发**活跃副本的实例视图**
 *     （`projectInstances` 里命中 `activeInstanceId` 的那一条）→ syncInstanceView，
 *     战场据此画「进副本仪式」的副本名牌（名字 / 分支 / 路径尾段）。
 *   - world 通道 → 场景（@since v3.21，task_045）：同一条订阅还转发 unit.position ——
 *     右击移动时 runtime 把编队终值广播出来，场景据此更新 UnitObject（立即）并 tween（表现）；
 *     @since v3.33（task_057）：再转发 camera.center（HudCommand 同名命令经 core 钳制后的
 *     小地图跳转指令）→ syncCameraCenter，场景把相机对中到目标世界点；
 *     @since v3.3（task_080）：再转发 camera.shake（HudCommand 同名命令经 core 钳制后的
 *     里程碑震动指令）→ syncCameraShake，场景给相机一记小震；
 *     @since v3.37（task_062）：再转发 unit.speaking（app 层 chat-service 流式期间的说话
 *     标志位广播）→ syncUnitSpeaking，场景驱动头顶「···」气泡起止；
 *     @since v3.4（task_092）：再转发 focus.unit（HUD 事件轨条目点击经 core 转发的同名事件）
 *     → syncFocusUnit，场景驱动被点单位的描边高亮与引导弧线；
 *     @since v3.3（task_218 / IX-05）：再转发 unit.focus（HUD agent 卡片「聚焦」经 core
 *     转发的同名事件）→ syncUnitFocus，场景把镜头对到该单位；
 *   - world 通道 → 场景（@since v3.3，task_161）：level.up（app 层 progression-service 广播的
 *     角色升级事件）→ syncLevelUp，场景在该角色所在单位脚下播升级光环（sheet 动画特效）。
 *   - 主动重放（@since v3.3，task_210_06 / R8）：WorldBridgeOptions.readState 注入**唯一**状态读口
 *     （组合根给的 worldStore 读口），refresh() 让桥把**当前**快照走一遍与 onState **同一份**
 *     applyState 投影（scope 过滤 / 单位 / 选择 / 任务 / 副本视图）——
 *     why 需要它：远程合同「state 快照先于 world project.changed」⇒ 快照可能在桥订阅**之前**到达
 *     （store.subscribe 不回放历史）⇒ 那份快照对战场永远缺席（R3 的延迟重放只是补发，仍依赖时序运气）。
 *     场景在**全部表现层与相机控制器装配完成后**主动 refresh 一次 ⇒ 早晚两种到达顺序都覆盖。
 * 输出：端口回调（渲染侧）+ bus 的 world 通道（业务侧）。
 * 禁止事项：
 *   1. import phaser 或任何 hud / vue / legacy(stratix-rts) 文件 —— 铁律：world 只认识 core/types 与 core/bus；
 *   2. 缓存 WorldState 或做业务判断 —— 状态真相在 core，本文件只转发，不解释"选择意味着什么"；
 *     ★ 唯一例外 = **scope 过滤**（task_184 / M1-10）：按 instanceId 裁剪转发范围**不是**业务判断，
 *       是「转发前归拢」—— 不做它，切副本后场景里还留着上一个副本的实体；
 *   3. 泄漏监听器 —— destroy() 必须退订（state 与 task 两条订阅），否则场景每次重启都会多挂一个订阅（perf：资源必须可清理）；
 *   4. 逐帧无节制广播 camera.moved —— 拖拽与滚轮每帧都在动相机，必须合并上报。
 */

import { emitWorldEvent, onState, onWorldEvent } from '../../core/bus';
import { atlasAnomalyLabels, projectAtlasInstance } from '../../core/project/atlas-projection';
import type { AtlasUnitSummary, AtlasUnitStatus } from '../../core/project/atlas-projection';
import { filterInstanceScope, scopeOf } from '../../core/project/entity-scope';
import { instanceDisplayName } from '../../core/project/instance-display';
import type { SpeechKey } from '../../core/theme/bubble-copy';
import type { PersonalityProfile } from '../../core/theme/personality';
import {
  DEFAULT_INSTANCE_ID,
  type Bounds,
  type CameraViewMode,
  type CharacterTask,
  type ClickMods,
  type MissionView,
  type Point,
  type ProjectInstanceId,
  type ProjectInstanceView,
  type ReplayBeat,
  type SelectionState,
  type SoundCue,
  type UnitView,
  type WorldEvent,
  type WorldState,
} from '../../core/types';
import type { DirectorEventKind } from '../camera/director-policy';
import type { TaskFxPhase } from '../objects/task-fx';

import { personalityIndex, samePersonalityIndex } from './personality-index';

export type { TaskFxPhase } from '../objects/task-fx';

/** 相机事件的最小上报间隔（ms）。窗口内只保留最后一个位姿，等 flush 或下一次放行再发。 */
export const CAMERA_EVENT_INTERVAL_MS = 120;

/**
 * **世界状态读口**在 game.registry 里的键（@since v3.3，task_210_06 / R8）。
 *
 * 值形状 = `() => WorldState`（组合根注入的唯一读口：生产传 `() => worldStore.getState()`）。
 * why 走 registry（而不是构造器注入）：场景由 Phaser 实例化，构造器拿不到注入 ——
 *   与 UNIT_SPRITE_SOURCE_KEY / REDUCED_MOTION_KEY 同一模式。
 * why 键名带命名空间（`stratix:`）：registry 是全局键仓，别人的键不许撞车。
 * why world 不 import core/store：铁律 —— world 只认识 core/types 与 core/bus，
 *   状态的**取用**由组合根（唯一认识 store 的人）接上，world 只拿到一个「读口」。
 */
export const WORLD_STATE_READ_KEY = 'stratix:world-state-read';

// 实体的**有效归属**（副本 scope）—— COALESCE 口径（design §1.2.1 / R1-03）。
//   ★ 口径的**唯一**出处在 core（@since v3.3，task_204 / M2-07）：
//     core/project/entity-scope.ts 的 scopeOf —— 本文件（表现层）、
//     app 侧的实例装载 / 归档（存储层）、core managers 的裁剪（数据层）走**同一条**口径，
//     各写一份必然漂移（同一批旧行在不同层里落进不同的副本 ⇒ 老数据「部分消失」）。
//     口径原文与「为什么缺省 ⇒ 默认沙盒」见该文件头。

/**
 * 取出**当前活跃副本**的实例视图（@since v3.3，task_187 / M1-13）。
 *
 * why 缺省 / 空清单 ⇒ null：`activeInstanceId` 为 null（大厅态）或清单里没这条
 *   ⇒ 场景没有可画的副本名牌（**不猜**哪个副本）。
 * @param state state 通道上的世界快照。
 * @returns 活跃副本的视图；没有则 null。
 */
function activeInstanceView(state: WorldState): ProjectInstanceView | null {
  const activeId = state.activeInstanceId ?? null;
  if (!activeId) return null;
  return (state.projectInstances ?? []).find((view) => view.instanceId === activeId) ?? null;
}

export interface ProjectOverviewItem {
  readonly instanceId: ProjectInstanceId;
  readonly projectName: string;
  readonly current: boolean;
  readonly archived: boolean;
  readonly active: boolean | null;
  readonly activeTaskCount: number | null;
  /**
   * 该副本的「待办 / 排队」任务数（@since task_223 / S3）。只有**当前副本**有真实值
   * （现算的 `AtlasInstanceSummary.queuedTaskCount`）；非当前副本读的是缓存摘要
   * `ProjectInstanceOverviewSummary`，它没有这一项 ⇒ **null（未知），不回落成 0**。
   */
  readonly queuedTaskCount: number | null;
  /**
   * 该副本单位五型各多少个（@since task_223 / S3；键 = idle / executing / failed /
   * completed / offline）。同上：当前副本现算，非当前副本 ⇒ null（未知）。
   */
  readonly unitStatusCounts: Readonly<Record<AtlasUnitStatus, number>> | null;
  /**
   * 该副本的单位摘要（五色口径 = summarizeAtlasUnits；@since task_223 / S4a）。只有**当前副本**有真实值
   * （现算的 `AtlasInstanceSummary.units`）；非当前副本的缓存摘要没有单位 ⇒ **null（未知）**，
   * 不回落成空数组（空数组 = 「确实没有单位」，是另一种事实）。
   */
  readonly units: readonly AtlasUnitSummary[] | null;
  /**
   * 异常分项文案（atlasAnomalyLabels 的结果；@since task_223 / S4a）。当前副本现算；非当前副本的缓存摘要
   * 只有汇总位 hasAnomaly、没有分项 ⇒ **null（未知）**，不回落成空数组、也不拿汇总位编造分项。
   */
  readonly anomalyLabels: readonly string[] | null;
  readonly hasAnomaly: boolean | null;
  readonly directoryMissing: boolean;
}

export function projectOverviewItems(state: WorldState, now = Date.now()): readonly ProjectOverviewItem[] {
  const projectNames = new Map((state.projects ?? []).map((project) => [project.id, project.name]));
  return Object.freeze((state.projectInstances ?? []).map((instance) => {
    const current = state.activeInstanceId === instance.instanceId;
    const projectName = projectNames.get(instance.projectId)?.trim()
      || instanceDisplayName(instance, instance.projectId);
    const archived = instance.archived || instance.status === 'archived';
    if (current) {
      const summary = projectAtlasInstance({
        instance,
        entities: {
          units: filterInstanceScope(state.units, instance.instanceId),
          tasks: filterInstanceScope(state.tasks ?? [], instance.instanceId),
          sessions: filterInstanceScope(state.sessions ?? [], instance.instanceId),
        },
        now,
        projectName,
      });
      return Object.freeze({
        instanceId: instance.instanceId,
        projectName: summary.projectName,
        current,
        archived,
        active: summary.active,
        activeTaskCount: summary.activeTaskCount,
        queuedTaskCount: summary.queuedTaskCount,
        unitStatusCounts: summary.unitStatusCounts,
        units: summary.units,
        anomalyLabels: atlasAnomalyLabels(summary),
        hasAnomaly: summary.hasAnomaly,
        directoryMissing: summary.directoryMissing,
      });
    }

    const summary = instance.overview;
    const directoryMissing = summary?.directoryMissing
      ?? (instance.missing === true || instance.status === 'missing');
    return Object.freeze({
      instanceId: instance.instanceId,
      projectName,
      current,
      archived,
      active: summary?.active ?? null,
      activeTaskCount: summary?.activeTaskCount ?? null,
      // 缓存摘要没有排队数 / 单位五型计数这两项 ⇒ 未知（null）；不拿 0 冒充「已知为零」。
      queuedTaskCount: null,
      unitStatusCounts: null,
      // 缓存摘要同样没有单位明细、没有异常分项 ⇒ 未知（null）；不编造（空数组会被读成「确实没有」）。
      units: null,
      anomalyLabels: null,
      hasAnomaly: summary?.hasAnomaly ?? (directoryMissing ? true : null),
      directoryMissing,
    });
  }));
}

/** 场景侧需要被 state 驱动的接口（由 BattlefieldScene 实现）。 */
export interface WorldScenePort {
  syncUnits(units: readonly UnitView[]): void;
  syncSelection(selection: SelectionState): void;
  /**
   * 任务生命周期 → 战场表现钩子（@since v3.17，task_038）。
   * 可选成员：老桩 / 单测 port 不实现也不破编译（事件没人接就安静跳过）。
   * 桥接层只转发 task.started / completed / failed 三条；场景负责 characterId → 单位映射
   * （objects/task-fx.ts 的 applyTaskFxEvent）与表现更新（objects/task-fx-layer.ts）。
   */
  syncTaskEvent?(task: CharacterTask, phase: TaskFxPhase): void;
  /**
   * 单位位置同步钩子（@since v3.21，task_045）：world 通道上的 unit.position 转发进场景 ——
   * 右击移动时 runtime 把编队终值广播出来，场景据此更新 UnitObject（位置真相立即生效）
   * 并 tween 过渡（纯渲染）。可选成员：不实现不破编译（同 syncTaskEvent 惯例）。
   * 回环无害：场景自己上报的落位也会走这条转发回来 —— 场景侧应用是幂等的（位置相同即 no-op）。
   */
  syncUnitPosition?(unitId: string, x: number, y: number): void;
  /**
   * 相机跳转钩子（@since v3.33，task_057）：world 通道上的 camera.center（HudCommand 同名
   * 命令经 core 钳制后的转发形态）转发进场景 —— 小地图点击/拖拽把相机对中到目标世界点。
   * 可选成员：不实现不破编译（同 syncTaskEvent 惯例）；场景侧落位时仍过 camera-math 的
   * 视口钳制（比 core 的点钳制多一层视口半宽，双重钳制同源无害）。
   */
  syncCameraCenter?(x: number, y: number): void;
  /** 回到当前战场的全景；只动镜头，不改变项目或任务状态。 */
  syncCameraOverview?(): void;
  /**
   * 离开总览回战场（@since task_224 / S2a；world 通道上的 camera.exit-overview 转发进场景）
   *   —— 总览态下顶栏品牌位的「返回战场」。可选成员：不实现不破编译（同 syncCameraOverview 惯例）。
   *   只动镜头与项目标记的可见性，不改变项目或任务状态。
   */
  syncCameraExitOverview?(): void;
  /**
   * 镜头震动钩子（@since v3.3，task_080）：world 通道上的 camera.shake（HudCommand 同名命令
   *   经 core 钳制后的转发形态）转发进场景 —— 里程碑大字落下时的一记小震（Phaser 相机 shake）。
   *   可选成员：不实现不破编译（同 syncCameraCenter 惯例）。
   *   why 走 world 通道：震动是**瞬态表现**，既不进 WorldState 也不该由 hud 直接调 world
   *   （铁律）—— 与 camera.center 同一两段式（命令 hud → core，事件 core → world）。
   */
  syncCameraShake?(durationMs: number, intensity: number): void;
  /**
   * 单位说话状态钩子（@since v3.37，task_062）：world 通道上的 unit.speaking
   * （app 层 chat-service 在流式期间发的标志位广播）转发进场景 —— 头顶「···」气泡起止。
   * 可选成员：不实现不破编译（同 syncTaskEvent 惯例）。hud 不直接驱动 world（铁律），
   * 抽屉的流式状态只能经 app 层翻译成世界事件走本通道落地。
   */
  syncUnitSpeaking?(unitId: string, speaking: boolean): void;
  /**
   * 任务全景钩子（@since v3.3，task_078）：state 通道上的 missions + tasks 转发进场景 ——
   * 战场的「任务建筑三态 / 区域点亮」由 core 的任务状态驱动（区域 = 编组任务，建筑 = 角色任务）。
   * 可选成员：不实现不破编译（同上惯例）。
   * why 走 state 通道而不是 world 事件：建筑三态要的是**当前快照**（每条任务的相位），
   * 事件流只给增量、还得自己拼状态 —— 快照口径与 units / selection 一致，少一份真相。
   */
  syncTasks?(missions: readonly MissionView[], tasks: readonly CharacterTask[]): void;
  /**
   * 任务气泡钩子（@since v3.3，task_076；@since v3.3，task_219 / IX-06 改口径）：
   * world 通道上的 task.queued / started / completed / failed 转发进场景 —— 单位头顶冒气泡。
   * kind 分两类（口径见 core/theme/bubble-copy.ts）：
   *   - **状态键**（'thinking' / 'working'）：任务派下 / 开工 ⇒ 交给场景的触发链裁决时机
   *     （沉降期 + 同状态节流由 world/objects/speech-trigger.ts 负责，桥接层不替它决定）。
   *   - **事件键**（'complete' / 'error'）：任务完成 / 报错 ⇒ 直接冒一句播报。
   * 可选成员：不实现不破编译（同 syncTaskEvent 惯例）。
   * why 走 world 通道：任务生命周期事件本来就在这条通道上（core/task 发出），
   *   气泡只是这些事件的**表现投影** —— world 只消费不生产（总线铁律）。
   */
  syncTaskSpeech?(task: CharacterTask, kind: SpeechKey): void;
  /**
   * 指定文案气泡钩子（@since v3.3，task_076）：world 通道上的 unit.bubble
   * （world 层当场指挥，原话已定 —— 例如「收到」）转发进场景，按原话冒泡。
   * 可选成员：不实现不破编译（同上惯例）。
   */
  syncUnitBubble?(unitId: string, text: string): void;
  /**
   * 回放节拍钩子（@since v3.3，task_082）：world 通道上的 replay.beat
   * （hud 侧回放控制器发的重演指令）转发进场景 —— 战场按节拍重演当天的事件
   * （化身出现 / 干活 / 插旗 / 冒泡）。
   * 可选成员：不实现不破编译（同上惯例）。
   * why 走 world 通道而不是 state 通道：回放是**瞬态指令**（不进 WorldState，
   *   也不该留在状态快照里 —— 它是"把今天再演一遍"，不是"今天是什么"）。
   */
  syncReplayBeat?(beat: ReplayBeat): void;
  /** M0 演示镜头：高亮当前任务地块并平滑推进；纯表现，不改业务状态。 */
  syncDemoFocus?(taskId?: string, characterId?: string): void;
  /**
   * 导演模式事件钩子（@since v3.3，task_081）：world 通道上的 task.started / completed / failed
   * 转发进场景 —— 导演控制器据此编排镜头（缓动到事件点 → 停留 → 回全景）。
   * 可选成员：不实现不破编译（同上惯例）。
   * why 复用 task.* 事件而不是新开一条通道：导演关心的正是这三条生命周期事件
   *   （开工 / 完成 / 报错），core/task 本来就在 world 通道上发它们 —— 导演只是这些事件的
   *   **表现投影**（world 只消费不生产，总线铁律）。
   */
  syncDirectorEvent?(task: CharacterTask, kind: DirectorEventKind): void;
  /**
   * 导演模式开关钩子（@since v3.3，task_081）：world 通道上的 camera.director
   * （hud 顶栏「🎬 导演」按钮经 core 转发的落位指令）转发进场景 —— 导演控制器接管 / 交还镜头。
   * 可选成员：不实现不破编译（同上惯例）。
   */
  syncDirectorMode?(enabled: boolean): void;
  /**
   * 单位联动钩子（@since v3.4，task_092）：world 通道上的 focus.unit
   * （HUD 事件轨条目点击 → core 转发的同名事件）转发进场景 —— 被点单位描边高亮
   * （霓虹描边 + 呼吸）+ 左下事件轨到中屏单位的引导弧线。
   * 可选成员：不实现不破编译（同 syncDirectorMode 惯例）。
   * why 走 world 通道：联动是**瞬态表现**（不进 WorldState，与 camera.shake 同口径）——
   *   两段式：命令 hud → core，事件 core → world（总线铁律）。
   * payload 只携单位 id（弧线的屏幕坐标由 world 按自己的相机状态换算）。
   */
  syncFocusUnit?(unitId: string): void;
  /**
   * 单位聚焦钩子（@since v3.3，task_218 / IX-05）：world 通道上的 unit.focus
   * （HUD agent 卡片「聚焦」经 core 转发的同名事件）转发进场景 —— 把镜头对到该单位。
   * 可选成员：不实现不破编译（同 syncFocusUnit 惯例）。
   * why 走 world 通道：聚焦是**相机动作**（相机位姿不进 WorldState）—— 两段式：
   *   命令 hud → core，事件 core → world（总线铁律）。
   * why 由 world 解析坐标：core / hud 都不持有坐标真相（位置归世界层自治）⇒
   *   unitId → 世界点只能在这里换算（core 转成 camera.center 反而做不到）。
   * 与 syncFocusUnit 不混淆：本条**动镜头**，syncFocusUnit 描边 + 弧线（不动镜头）。
   */
  syncUnitFocus?(unitId: string): void;
  /**
   * 角色升级钩子（@since v3.3，task_161）：world 通道上的 level.up 转发进场景 ——
   * 升级时在**该角色所在的单位**脚下播一条治疗光环（sheet 动画）。
   * 可选成员：不实现不破编译（同 syncFocusUnit 惯例）。
   * why 走 world 通道：升级是**瞬态表现**（等级真相在 WorldState.characters，
   *   不因演出而变）—— 与 camera.shake 同一口径（命令 hud → core，事件 core → world）。
   * 载荷只携 characterId：战场认单位的方式与任务事件一致（按 characterId 反查单位）。
   */
  syncLevelUp?(characterId: string, toLevel: number): void;
  /** 任务完成经验事件 → 单位头顶飘字；amount 原样来自 exp.gained。 */
  syncExpGained?(characterId: string, amount: number): void;
  /**
   * 活跃副本视图钩子（@since v3.3，task_187 / M1-13）：state 通道上的 `projectInstances`
   * 里**当前活跃副本**那一条转发进场景 —— 战场据此画「进副本仪式」的副本名牌
   * （名字 / 分支 / 路径尾段；在办任务数由场景按 scope 过滤后的任务数得出）。
   * 可选成员：不实现不破编译（同 syncLevelUp 惯例）。
   * why 传**视图**而不是整份清单：名牌只关心「我现在站在哪个副本」⇒
   *   在桥接层按 `activeInstanceId` 归拢（与 scope 过滤同一口径，见 onState 里的注释）；
   *   `activeInstanceId` 为 null（大厅态）⇒ 传 null（名牌不画）。
   */
  syncInstanceView?(view: ProjectInstanceView | null): void;
  /** 全部真实实例的只读总览摘要；空数组只来自已收到的空清单。 */
  syncProjectOverview?(items: readonly ProjectOverviewItem[]): void;
  /**
   * 人设档案索引钩子（@since task_210_03_02）：state 通道上的 characters（角色档案全表）
   * → 解析后的个性档案索引（角色 id → 口头禅 / 个性动作）转发进场景 ——
   * 战场据此在任务事件上演个性动作、在完工时冒口头禅。
   *
   * 可选成员：不实现不破编译（同 syncTaskEvent 惯例）。
   * 只在索引**真的变了**时才转发（见 applyState）⇒ 状态每次广播不会重复惊动场景。
   * why 转发解析后的档案而不是整份 persona 文本：表现层只要「这个人声明了什么」，
   *   解析口径留在 core/theme/personality.ts（唯一事实源），world 不重写一份。
   */
  syncPersonalities?(index: ReadonlyMap<string, PersonalityProfile>): void;
}

/** 场景侧的交互出口：场景调这些方法，桥接层负责转成 WorldEvent 发给 core。 */
export interface WorldEventSink {
  unitClick(unitId: string, mods: ClickMods): void;
  projectClick(instanceId: ProjectInstanceId): void;
  /**
   * 双击单位 → 打开该 agent 的**单独聊天框**（@since v3.3，task_214 / IX-03）。
   * 走 WorldEvent 的 `unit.chat.open`（铁律：世界层不发 HudCommand，也不直调 HUD）——
   *   core 裁决出该单位关联的角色后写进 WorldState.chatTarget，HUD 聊天抽屉订阅后开框。
   * 载荷只带 unitId：单位 → 角色的映射真相在 core，world 不解释（见 types.ts 同名事件注释）。
   */
  unitChatOpen(unitId: string): void;
  /**
   * 框选上报（@since v3.21，task_045：命中判定补全）。bounds 原样上报；
   * hitUnitIds 给了就把命中结果一并补在事件上（core 无坐标算不出命中）—— 空数组也是
   * 有意义的选择（拖空框/点空地 = 清空选择）；additive = Shift 加选。
   */
  selectionBox(bounds: Bounds, hitUnitIds?: readonly string[], additive?: boolean): void;
  cameraMoved(center: Point, zoom: number): void;
  /**
   * 相机视图态上报（@since task_224 / S2a）：场景在「总览 / 战场」翻转时调本方法，
   * 桥接层**直接**发 camera.viewmode —— 不走 cameraMoved 的合并窗口：翻转是低频离散事件，
   * 吞掉一次 HUD 就会停在错的态上。消费者是 HUD（品牌位双态与读屏播报）；
   * core 状态机不消费（相机与图层可见性的真相在世界层，不写 WorldState）。
   */
  cameraViewMode(mode: CameraViewMode): void;
  /** 补发被合并窗口吞掉的最后一次相机位姿（拖拽结束 / 滚轮停止时调用）。 */
  flushCamera(): void;
  /**
   * 上报单位落位 / 移动（@since v3.12，task_033）。
   * 桥接层只转发不合并：落位是低频事件（对账时新增才会发），
   * 高频移动的防抖归消费方（app 层持久化订阅者，2-5s 批量落库）。
   */
  unitPosition(unitId: string, x: number, y: number): void;
  /**
   * 右击移动指令（@since v3.21，task_045）：把选中编队移动到目标点（世界坐标）。
   * 走 WorldEvent 的 unit.move（铁律：世界层不发 HudCommand）；runtime 与 HudCommand
   * 的 unit.move 共用同一套编队落位（core/unit/formation）与 unit.position 终值广播。
   */
  unitMove(unitIds: readonly string[], x: number, y: number): void;
  /** 右键命中单位；是否可集火及目标任务由 core 裁决。 */
  unitFocusFire(unitId: string): void;
  /**
   * 单位气泡（@since v3.3，task_077）：要求某个单位冒一句话。
   * 走 WorldEvent 的 unit.bubble —— 消费者是气泡系统（task_076）；本任务只发事件，
   * 不自己渲染（接线位见 objects/task-fx-layer.ts 的气泡钩子注释）。
   */
  unitBubble(unitId: string, text: string): void;
  /**
   * 音效钩子（@since v3.3，task_077）：只发事件、**不做音频**（声音包 v3.3-10 消费）。
   * 走 WorldEvent 的 fx.sound。
   */
  soundCue(cue: SoundCue): void;
  /**
   * 导演模式开关回报（@since v3.3，task_081）：world 检测到**手动介入**时调本方法
   *   （enabled=false）—— core 据此把 WorldState.directorEnabled 写回 false 并广播，
   *   HUD 顶栏的「🎬 导演」开关随之熄灭（手动优先，导演让位）。
   * why 走 WorldEvent：world 不能改 core 的状态（铁律），只能发事件 —— 与 camera.moved 同一口径。
   */
  directorMode(enabled: boolean): void;
}

export interface WorldBridge extends WorldEventSink {
  /**
   * 当前活跃副本（scope）—— @since v3.3，task_185 / M1-11。
   * why 暴露出来：站位种子**按副本分区**（§7.1 M1-11 行）⇒ 场景得知道「自己这一副本」的 id
   *   才能取对种子（取错 = 拿别的副本的站位）。真相来源 = state 通道的 `activeInstanceId`，
   *   与 scope 过滤同一口径（见 createWorldBridge 内部注释）。
   */
  scope(): ProjectInstanceId;
  /**
   * 主动重放**当前**世界态（@since v3.3，task_210_06 / R8）。
   *
   * why 需要：远程合同「state 快照先于 world project.changed」⇒ 快照可能在桥订阅**之前**到达
   *   （core/store.ts 的 subscribe 不回放历史）⇒ 那份快照对战场永远缺席（建筑一栋都不出）。
   *   场景在**全部表现层与相机控制器装配完成后**调一次 ⇒ 快照早到 / 晚到都覆盖。
   * 可选成员：没注入读口（dev / 老夹具）时整个方法缺席 ⇒ 调用方 `bridge.refresh?.()` 安全跳过，
   *   行为与从前完全一致（不逼所有 fake port 改签名）。
   */
  refresh?(): void;
  /** 退订总线。场景 shutdown 时必须调用。 */
  destroy(): void;
}

export interface WorldBridgeOptions {
  /** 时钟注入（默认 Date.now），供单测确定性地推进合并窗口。 */
  readonly now?: () => number;
  /**
   * **世界状态读口**（@since v3.3，task_210_06 / R8）：组合根注入的唯一状态读口
   * （生产 = `() => worldStore.getState()`）。
   *
   * why 不在桥里 import store：铁律 —— world 只认识 core/types 与 core/bus；
   *   状态的**取用**由组合根（唯一认识 store 的人）接上。
   * why 缺省即「不主动重放」：dev 页面 / 老测试夹具没注入读口 ⇒ refresh() 是空操作，
   *   既有行为一字不变。
   */
  readonly readState?: () => WorldState;
}

/**
 * 建立 world ↔ core 的双向桥接。
 * why 订阅与构造绑定而不是再给一个 start()：桥接层生命周期 = 场景生命周期，
 * 少一个状态就少一处可能忘记调用的地方；不需要订阅时直接 destroy()。
 */
export function createWorldBridge(
  port: WorldScenePort,
  options: WorldBridgeOptions = {}
): WorldBridge {
  const now = options.now ?? Date.now;

  let destroyed = false;
  // null 表示"还没发过"：首个相机事件必须直接放行。
  // 用 0 当初值只对 Date.now() 这类时间基准成立，换成从 0 起步的注入时钟会把开场位姿吞进合并窗口。
  let lastCameraEmitAt: number | null = null;
  let pendingCamera: { center: Point; zoom: number } | null = null;

  // 当前活跃副本（scope）—— 桥接层**内部持有**（design §7.1 M1-10 行：端口签名零改动）。
  // 真相来源 = state 通道的 `activeInstanceId`：它是状态字段 ⇒ 随 store 变更走 state 通道
  // （store.subscribe(emitState) 同步广播 ⇒ **state 先于 world 到达**，见 core/types.ts 的
  // `project.changed` 注释）。world 通道的 `project.changed` 只管「切场景」，桥接层不自行切
  // （铁律：数据同步 ≠ 场景路由；两处都切会切两次）。
  // 缺省 = 默认沙盒：还没进入任何副本时，战场看的仍是默认沙盒（老数据全在它名下）。
  let currentScope: ProjectInstanceId = DEFAULT_INSTANCE_ID;

  // 上一次转发出去的人设索引（@since task_210_03_02）：state 每次广播都走 applyState ⇒
  // 用它做「变了才转发」的闸门，避免每次状态广播都重发一份同样的索引。
  // 初值 = 空索引：场景侧的缺省也是空索引 ⇒ 空索引不必转发（真变了会带着内容来）。
  let lastPersonalities: ReadonlyMap<string, PersonalityProfile> = new Map();

  /** 某个实体是否属于当前副本（scope 感知过滤的统一判据）。 */
  const inScope = (instanceId?: ProjectInstanceId | null): boolean =>
    scopeOf(instanceId) === currentScope;

  /**
   * state → 场景的**唯一一份**投影（@since v3.3，task_210_06 / R8 收敛于此）。
   *
   * why 收敛：onState（总线下行）与 refresh（主动重放当前快照）走**同一份**逻辑 ——
   *   两份投影必然漂移（scope 过滤口径、任务转发、副本视图归拢各写一遍 = 两份真相）。
   */
  const applyState = (state: WorldState): void => {
    if (destroyed) return;
    currentScope = scopeOf(state.activeInstanceId);
    // scope 过滤（task_184 / M1-10）：转发给场景的实体必须**全部**属于当前副本 ——
    // 否则切副本后场景里还留着上一个副本的单位 / 任务建筑（§2.3「副本间单位互不可见」）。
    // why 过滤在桥接层：WorldScenePort 签名零改动 ⇒ HUD / world 的测试夹具不破（design §7.1 M1-10 行）。
    port.syncUnits(state.units.filter((unit) => inScope(unit.instanceId)));
    port.syncSelection(state.selection);
    // 任务全景（task_078）：建筑三态与区域点亮要的是**当前快照**（每条任务的相位），
    // 故随 state 一起转发，而不是等 world 通道的事件增量自己拼状态。
    port.syncTasks?.(
      (state.missions ?? []).filter((mission) => inScope(mission.instanceId)),
      (state.tasks ?? []).filter((task) => inScope(task.instanceId)),
    );
    // 活跃副本视图（task_187 / M1-13）：state 通道的 `projectInstances` 里命中
    // `activeInstanceId` 的那一条 ⇒ 场景据此画副本名牌（名字 / 分支 / 路径尾段）。
    // why 在桥接层归拢：与 scope 过滤同一口径 —— 转发给场景的必须是**当前副本**那一条，
    //   场景不该自己从整份清单里挑（清单是 core 的事实，挑谁是转发层的活）。
    // why 用 `activeInstanceId` 原值而不是 currentScope：`activeInstanceId` 为 null = 大厅态，
    //   此时**没有**活跃副本 ⇒ 传 null（名牌不画）；currentScope 是 COALESCE 后的口径
    //   （null ⇒ 默认沙盒），拿它去挑会把大厅态说成「站在默认沙盒」。
    port.syncInstanceView?.(activeInstanceView(state));
    port.syncProjectOverview?.(projectOverviewItems(state, now()));
    // 人设个性档案（@since task_210_03_02）：角色档案全表 → 解析后的个性索引。
    // why 放在桥接层：解析口径在 core（唯一事实源），桥接层只做「转发前归拢」——
    //   场景不该自己去整份 characters 里挑（那会把「挑谁」的逻辑写两份）。
    // why 只在变了才发：state 通道每次广播都到这里 ⇒ 每次都发等于每次都惊动场景。
    const personalities = personalityIndex(state);
    if (!samePersonalityIndex(lastPersonalities, personalities)) {
      lastPersonalities = personalities;
      port.syncPersonalities?.(personalities);
    }
  };

  const unsubscribeState = onState((state: WorldState) => {
    applyState(state);
  });

  // world 通道 → 场景（@since v3.17，task_038；@since v3.21，task_045 补 unit.position）：
  //   task.* 生命周期（core/task 发出）筛三条转 syncTaskEvent；unit.position（runtime 发出的
  //   右击移动终值，或场景上报的回环）转 syncUnitPosition。
  // why 订阅而不是让场景自己接 bus：world 侧进出 core 只有本桥一个口子（铁律），
  //   场景保持"只被驱动"的端口形态 —— 与 state 同一口径，也方便 destroy 一次退订干净。
  // why 在这里 switch 而不是抽个判定函数：event.task 只有在字面量 case 里才被 TS 收窄。
  const unsubscribeWorldEvents = onWorldEvent((event: WorldEvent) => {
    if (destroyed) return;
    switch (event.type) {
      case 'task.started':
        // scope 过滤（task_184 / M1-10）：任务事件也只转发**当前副本**的 ——
        // 切副本后，上一个副本的任务事件不该再驱动当前场景的表现（工作环 / 气泡 / 镜头）。
        if (!inScope(event.task.instanceId)) break;
        port.syncTaskEvent?.(event.task, 'started');
        // 开工气泡（task_219 / IX-06）：任务落到谁头上，谁说一句开工话。
        // why 是「状态键」而不是事件键：这一刻 agent 真的在干活 ⇒ 状态气泡（agent 自述口吻）。
        port.syncTaskSpeech?.(event.task, 'working');
        // 导演镜头（task_081）：开工事件 → 镜头去看事件点。
        port.syncDirectorEvent?.(event.task, 'started');
        break;
      case 'task.completed':
        if (!inScope(event.task.instanceId)) break;
        port.syncTaskEvent?.(event.task, 'completed');
        // 完成气泡（task_076）。
        port.syncTaskSpeech?.(event.task, 'complete');
        // 导演镜头（task_081）。
        port.syncDirectorEvent?.(event.task, 'completed');
        break;
      case 'task.failed':
        if (!inScope(event.task.instanceId)) break;
        port.syncTaskEvent?.(event.task, 'failed');
        // 报错气泡（task_076）。
        port.syncTaskSpeech?.(event.task, 'error');
        // 导演镜头（task_081）：报错还附带红色渐晕脉冲（在导演控制器里触发）。
        port.syncDirectorEvent?.(event.task, 'failed');
        break;
      // 派活气泡（task_219 / IX-06）：任务入队 = 派到人手上 → agent 进入「思考中」。
      // why 是「状态键」而不是事件键：这一刻 agent 真的接了活 ⇒ 状态气泡（agent 自述口吻）。
      // why task.queued 不进 syncTaskEvent：它还不是「在干活」，不该挂工作环。
      case 'task.queued':
        if (!inScope(event.task.instanceId)) break;
        port.syncTaskSpeech?.(event.task, 'thinking');
        break;
      // 审批门（task_049）：挂起画 ?（黄色问号，驻留到裁决）；批准折算成 started 相位 ——
      // 批准是同一段执行的续段，表现上回到工作环（场景不需要新的相位词）。
      case 'task.awaiting_approval':
      case 'task.rejected':
      case 'task.resubmitted':
        if (!inScope(event.task.instanceId)) break;
        port.syncTaskEvent?.(event.task, 'awaiting_approval');
        break;
      case 'task.approved':
        if (!inScope(event.task.instanceId)) break;
        port.syncTaskEvent?.(event.task, 'started');
        break;
      case 'unit.position':
        // 场景自己上报的落位也会回到这里（同一通道）—— 场景侧幂等，重复应用是 no-op。
        port.syncUnitPosition?.(event.unitId, event.x, event.y);
        break;
      // 小地图跳转（task_057）：core 转发来的相机对中指令 → 场景应用并回发 camera.moved。
      case 'camera.center':
        port.syncCameraCenter?.(event.x, event.y);
        break;
      case 'camera.overview':
        port.syncCameraOverview?.();
        break;
      // 离开总览（@since task_224 / S2a）：总览态品牌位「返回战场」→ 场景隐藏项目标记并回战场。
      case 'camera.exit-overview':
        port.syncCameraExitOverview?.();
        break;
      // 镜头震动（task_080）：里程碑大字的那记小震 → 场景相机 shake（不改 scroll）。
      case 'camera.shake':
        port.syncCameraShake?.(event.durationMs, event.intensity);
        break;
      // 说话气泡（task_062）：chat 流式期间的标志位广播 → 场景头顶气泡起止。
      case 'unit.speaking':
        port.syncUnitSpeaking?.(event.unitId, event.speaking);
        break;
      // 指定文案气泡（task_076）：world 层当场指挥的原话（「收到」「来了来了」）→ 按原话冒泡。
      case 'unit.bubble':
        port.syncUnitBubble?.(event.unitId, event.text);
        break;
      // 回放节拍（task_082）：hud 侧回放控制器发的重演指令 → 战场按节拍重演。
      case 'replay.beat':
        port.syncReplayBeat?.(event.beat);
        break;
      case 'demo.focus':
        port.syncDemoFocus?.(event.taskId, event.characterId);
        break;
      // 导演模式开关（task_081）：core → world 的落位指令（hud 顶栏「🎬 导演」按钮经 core 转发）。
      //   反向也走这一条：world 检测到手动介入时发 enabled=false，core 据此把开关写回并广播。
      case 'camera.director':
        port.syncDirectorMode?.(event.enabled);
        break;
      // 单位联动（task_092）：HUD 事件轨条目点击 → core 转发 → 战场描边 + 引导弧线。
      case 'focus.unit':
        port.syncFocusUnit?.(event.unitId);
        break;
      // 单位聚焦（task_218 / IX-05）：core 转发来的「镜头对到该单位」指令 → 场景解析坐标并移镜头。
      case 'unit.focus':
        port.syncUnitFocus?.(event.unitId);
        break;
      // 角色升级（task_161）：app 层 progression-service 广播 → 战场在该角色脚下播升级光环。
      case 'level.up':
        port.syncLevelUp?.(event.characterId, event.toLevel);
        break;
      case 'exp.gained':
        if (event.source === 'task_completed') port.syncExpGained?.(event.characterId, event.amount);
        break;
      default:
        break;
    }
  });

  const emitCamera = (center: Point, zoom: number): void => {
    lastCameraEmitAt = now();
    pendingCamera = null;
    emitWorldEvent({ type: 'camera.moved', center, zoom });
  };

  const bridge: WorldBridge = {
    projectClick(instanceId: ProjectInstanceId): void {
      if (destroyed) return;
      emitWorldEvent({ type: 'project.click', instanceId });
    },

    unitClick(unitId: string, mods: ClickMods): void {
      // 场景已 destroy 后的迟到输入直接丢弃：core 收到的事件必须对应一个活着的场景
      if (destroyed) return;
      emitWorldEvent({ type: 'unit.click', unitId, mods });
    },

    unitChatOpen(unitId: string): void {
      // 场景已 destroy 后的迟到输入直接丢弃（同 unitClick 口径）。
      if (destroyed) return;
      emitWorldEvent({ type: 'unit.chat.open', unitId });
    },

    selectionBox(bounds: Bounds, hitUnitIds?: readonly string[], additive?: boolean): void {
      if (destroyed) return;
      // 带 id 才补字段：不带 id 的调用保持老事件形状（dev 观测 / 单测夹具原样可见）。
      const event: WorldEvent =
        hitUnitIds === undefined
          ? { type: 'selection.box', bounds }
          : { type: 'selection.box', bounds, unitIds: [...hitUnitIds], additive: additive === true };
      emitWorldEvent(event);
    },

    unitMove(unitIds: readonly string[], x: number, y: number): void {
      if (destroyed) return;
      emitWorldEvent({ type: 'unit.move', unitIds: [...unitIds], x, y });
    },

    unitFocusFire(unitId: string): void {
      if (destroyed) return;
      emitWorldEvent({ type: 'unit.focus-fire', unitId });
    },

    unitBubble(unitId: string, text: string): void {
      if (destroyed) return;
      emitWorldEvent({ type: 'unit.bubble', unitId, text });
    },

    soundCue(cue: SoundCue): void {
      if (destroyed) return;
      emitWorldEvent({ type: 'fx.sound', cue });
    },

    directorMode(enabled: boolean): void {
      if (destroyed) return;
      emitWorldEvent({ type: 'camera.director', enabled });
    },

    unitPosition(unitId: string, x: number, y: number): void {
      if (destroyed) return;
      emitWorldEvent({ type: 'unit.position', unitId, x, y });
    },

    cameraMoved(center: Point, zoom: number): void {
      if (destroyed) return;
      const elapsed = lastCameraEmitAt === null ? Number.POSITIVE_INFINITY : now() - lastCameraEmitAt;
      if (elapsed < CAMERA_EVENT_INTERVAL_MS) {
        // 窗口内不广播，只留最后一个位姿；避免拖拽/滚轮把总线打爆
        pendingCamera = { center, zoom };
        return;
      }
      emitCamera(center, zoom);
    },

    cameraViewMode(mode: CameraViewMode): void {
      if (destroyed) return;
      emitWorldEvent({ type: 'camera.viewmode', mode });
    },

    flushCamera(): void {
      if (destroyed || pendingCamera === null) return;
      emitCamera(pendingCamera.center, pendingCamera.zoom);
    },

    // 当前活跃副本（@since v3.3，task_185 / M1-11）：与 scope 过滤共用同一个 currentScope
    // （真相来源 = state 通道的 activeInstanceId）⇒ 场景取站位种子与转发实体用同一口径。
    scope(): ProjectInstanceId {
      return currentScope;
    },

    /**
     * 主动重放当前世界态（@since v3.3，task_210_06 / R8）。
     *
     * 走的是 applyState —— 与总线下行**同一份**投影（不复制第二份 scope 过滤 / 任务转发）。
     * 三个空操作条件：
     *   ① 桥已 destroy（场景没了 ⇒ 不为死场景驱动表现）；
     *   ② 没注入读口（dev / 老夹具 ⇒ 行为与从前一字不变）；
     *   ③ 读口缺席时的默认：直接返回，不自己造一份状态（真相只在 worldStore）。
     */
    refresh(): void {
      if (destroyed) return;
      const readState = options.readState;
      if (!readState) return;
      applyState(readState());
    },

    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      pendingCamera = null;
      unsubscribeState();
      unsubscribeWorldEvents();
    },
  };

  return bridge;
}
