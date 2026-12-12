/**
 * 文件职责：**当日回放控制器**（task_082 / DEMO-PLAN.md §9）—— 把「当天的 task_run 事件流」
 *   变成一条可拖动、可倍速的时间轴：加载 → 拖动定位（重演到那一刻）→「60 秒看完今天」自动倍速。
 *   控制器只做**编排**：读数据（读取口）、发节拍（emitBeat 注入）、更新时间戳角标
 *   （setClock 注入）、通知 UI（subscribe）。它自己不碰 DOM、不碰总线、不碰 IO。
 *   why 镜头不归这里管：「自动导演镜头」的落位只有 world 知道（回放化身站在真实单位那儿
 *   还是稳定槽位上），hud 隔着总线反推只能得到「大概在哪」—— 镜头追不准等于没导演。
 *   所以控制器只发节拍，镜头由 world 侧随节拍自己跟（见 objects/replay-board + 场景）。
 * 输入：DayReplayPort（读当天的事件流）+ 若干注入的出口（emitBeat / setClock / onEntry / timers）。
 * 输出：ReplayState（条目 + 播放位置 + 是否在播）+ 一串 replay.beat 节拍。
 * 禁止事项：
 *   1. import world / phaser / app —— 铁律：hud 只认识 core；
 *   2. import core/bus —— 总线出口一律由组合根注入（本控制器零总线依赖，可单测直打）；
 *   3. 在这里画任何东西 —— 表现归 world 侧的回放化身层，HUD 侧归 scrubber 组件；
 *   4. 造数据 —— 读不到就是读不到（空数组 → 空态），绝不编一条事件出来；
 *   5. 无上限地攒条目 —— 条数封顶走 capReplayEntries（数据不许无限增长）。
 *
 * ============ 三种播放姿态 ============
 *   seek(at) —— 拖动时间轴：先发一拍 reset（清场），再把 at 之前的节拍**按序重放**一遍
 *     （战场回到那一刻的样子）。重放是同步的：拖动要跟手，不能一帧帧等。
 *   play()   —— 「60 秒看完今天」：节拍间隔压到 0.5-2s（replayGapMs），逐拍推进，
 *     每一拍顺带把角标跳到那一刻（镜头由 world 侧随节拍自己跟）。
 *   stop()   —— 停：清掉未触发的定时器（资源必须可清理）。
 *
 * ============ 站位投影（@since mission_1796651148231_9）============
 *   接了投影口（deps.projection）之后，回放模式喂的不再是「裸节拍」：
 *     - seek ⇒ 喂那一刻的**整图快照**（worldAt(t)）：每一拍带上那一刻的站位，
 *       化身站到投影位置（手动摆位压过设施锚点，锚点压过基地待命位）。
 *     - play ⇒ 喂**采样帧**（sample60s）：60 秒网格取帧、**跳过与前一帧全同的帧**
 *       （画面不变的时段不必再演），帧里的拍已经带好站位。
 *   没接投影口 ⇒ 老口径（逐条裸节拍 + 稳定槽位落位），行为不变。
 *
 * @since v3.3（task_082）。
 * @since v3.4（task_094）Z6 沉浸层接线：播放期间通过注入口 setImmersive 占用沉浸层
 *   （L1 降对比、L2 收起）；播完 / 停掉 / 释放时归还 —— 层级回手动档。
 */

import type { ReplayBeat, UnitPose } from '../../../core/types';

import {
  capReplayEntries,
  replayGapMs,
  sortReplayEntries,
  type DayReplayEntry,
  type DayReplayPort,
} from './replay-catalog';
import type { ReplayProjectionPort } from './replay-projection';

/** 定时器口（单测注入假定时器；缺省用全局 setTimeout）。 */
export interface ReplayTimers {
  setTimeout(handler: () => void, delayMs: number): number;
  clearTimeout(handle: number): void;
}

/** 控制器状态（订阅者拿到的快照）。 */
export interface ReplayState {
  /** 已加载的条目（按时刻升序）。 */
  readonly entries: readonly DayReplayEntry[];
  /** 数据是否已加载过（false = 还没读，或读失败）。 */
  readonly loaded: boolean;
  /** 读失败了吗（读不到与没有是两回事 —— 失败要说清楚，别装成「今天没活儿」）。 */
  readonly failed: boolean;
  /** 当前播放位置（真实时刻；null = 还没开始回放）。 */
  readonly cursorAt: number | null;
  /** 是否正在自动倍速播放。 */
  readonly playing: boolean;
}

/** 控制器依赖（全部注入 —— 本模块零 IO、零 DOM、零总线）。 */
export interface ReplayControllerDeps {
  /** 读取口（读当天的 task_run 事件流）。 */
  readonly port: DayReplayPort;
  /** 发一拍回放节拍（组合根注入 core/bus 的 emitWorldEvent）。 */
  readonly emitBeat: (beat: ReplayBeat) => void;
  /** 时间戳角标（组合根注入 HUD 组件）；传 null = 收角标。 */
  readonly setClock: (at: number | null) => void;
  /** 每拍的事件反馈（跑马灯等；组合根翻译成 HUD 侧条目）。 */
  readonly onEntry?: (entry: DayReplayEntry) => void;
  /**
   * 沉浸层占用出口（@since v3.4，task_094）——「▶60 秒重演」是 Z6 沉浸层的一类演出：
   *   播放期间 L1 降对比、L2 收起；播完 / 停掉 / 释放时层级回手动档。
   * 缺省 = 不接（控制器照常演，层级不变 —— 单测直打控制器时不必接线）。
   * why 是注入口而不是控制器自己发命令：控制器零总线依赖（见文件头禁止事项 2）。
   */
  readonly setImmersive?: (active: boolean) => void;
  /**
   * **回放投影口**（@since mission_1796651148231_9）—— 回放模式喂什么由它决定：
   *   - 拖动定位（seek）：喂那一刻的**整图快照**（worldAt(t)）⇒ 化身站到投影位置；
   *   - 60 秒模式（play）：喂**采样帧**（sample60s，跳过与前一帧全同的帧）⇒ 画面不变就不演。
   * 缺省 = 不接（控制器照旧按条目逐拍演，化身走稳定槽位 —— 单测直打控制器时不必接线）。
   * why 是注入口而不是 hud 自己 import world：铁律（见文件头禁止事项 1）hud 只认识 core，
   *   投影实现住在 world（objects/pose-projection），由组合根把实现接进来。
   */
  readonly projection?: ReplayProjectionPort;
  /** 定时器口（缺省全局 setTimeout）。 */
  readonly timers?: ReplayTimers;
}

/** 控制器对外形状。 */
export interface ReplayController {
  /** 读当天的事件流；返回读到的条目数（读失败 → 0，状态里 loaded=false）。 */
  load(): Promise<number>;
  /** 拖动定位：重演到 at 那一刻（含）。 */
  seek(at: number): void;
  /** 「60 秒看完今天」：自动倍速从头演一遍。 */
  play(): void;
  /** 停：清掉未触发的定时器。 */
  stop(): void;
  /** 释放：退订 + 清定时器 + 收角标。 */
  dispose(): void;
  /** 订阅状态变化（返回退订闭包）。 */
  subscribe(handler: (state: ReplayState) => void): () => void;
  /** 当前状态快照。 */
  readonly state: ReplayState;
}

/** 默认定时器口（全局 setTimeout —— 浏览器与 node 都有）。 */
function defaultTimers(): ReplayTimers {
  return {
    setTimeout: (handler, delayMs) => globalThis.setTimeout(handler, delayMs) as unknown as number,
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
  };
}

/**
 * 造回放控制器。
 *
 * why 控制器在 hud 层而不是 app 层：它只认 core 契约与注入的出口，
 *   不需要 app 的任何能力（数据由读取口进来，总线由组合根注入）——
 *   放 hud 层就能被单测直接打，也不用给 app 层再开一个「回放编排」的口子。
 */
export function createReplayController(deps: ReplayControllerDeps): ReplayController {
  const timers = deps.timers ?? defaultTimers();

  let entries: DayReplayEntry[] = [];
  let loaded = false;
  let failed = false;
  let cursorAt: number | null = null;
  let playing = false;
  /** 未触发的节拍定时器句柄（停播时要清 —— 资源必须可清理）。 */
  let pendingTimer: number | null = null;
  const subscribers = new Set<(state: ReplayState) => void>();

  const snapshot = (): ReplayState => ({
    entries,
    loaded,
    failed,
    cursorAt,
    playing,
  });

  const notify = (): void => {
    const state = snapshot();
    for (const handler of subscribers) handler(state);
  };

  const clearPending = (): void => {
    if (pendingTimer === null) return;
    timers.clearTimeout(pendingTimer);
    pendingTimer = null;
  };

  /**
   * 发一拍节拍（reset 拍不带角色信息）。
   * why onEntry 收**原条目**而不是从节拍反推：条目里还有 sessionId 等上下文，
   *   反推会把它抹掉（一份数据两处形状 = 迟早漂移）。
   */
  const emit = (beat: ReplayBeat, entry?: DayReplayEntry): void => {
    deps.emitBeat(beat);
    if (entry) deps.onEntry?.(entry);
  };

  /** 条目 → 节拍（词表一一对应；reset 不来自条目）。 */
  const beatOf = (entry: DayReplayEntry): ReplayBeat => ({
    at: entry.at,
    kind: entry.kind,
    characterId: entry.characterId,
    taskId: entry.taskId,
    label: entry.label,
  });

  /** 当天的节拍集（投影口吃的是节拍 —— 投影只认「谁 / 做了什么 / 什么时候」）。 */
  const beatsOf = (): ReplayBeat[] => entries.map(beatOf);

  /** 拍的查表键（采样帧里的拍要找回原条目 —— 跑马灯的文案必须来自原条目，不能反推）。 */
  const beatKeyOf = (beat: {
    readonly at: number;
    readonly kind: string;
    readonly characterId?: string;
    readonly taskId?: string;
  }): string =>
    `${beat.at}|${beat.kind}|${beat.characterId ?? ''}|${beat.taskId ?? ''}`;

  /**
   * 那一刻的站位（角色 id → 站位）。
   * why 拖动定位用**快照**而不是逐拍算：拖动要跟手 ⇒ 一次投影算完那一刻的全图，
   *   逐拍再算就是 N 次投影（拖一次 = N 帧的卡顿）。
   */
  const posesAt = (at: number): Map<string, UnitPose> | null => {
    if (!deps.projection) return null;
    const snapshot = deps.projection.worldAt(at, beatsOf());
    const poses = new Map<string, UnitPose>();
    for (const pose of snapshot.poses) {
      const { characterId, ...unit } = pose;
      poses.set(characterId, unit);
    }
    return poses;
  };

  /** 播放的一步：一拍 + 它的原条目（条目只给 UI 反馈用）。 */
  interface PlaybackStep {
    readonly at: number;
    readonly beat: ReplayBeat;
    readonly entry?: DayReplayEntry;
  }

  /**
   * 播放步序列。
   * why 60 秒模式走采样：采样帧**跳过与前一帧全同的帧** ⇒ 画面不变的时段不必再演
   *   （一整天里大半是没人干活的时候）。
   * why 帧里的拍已经带好站位投影 ⇒ 化身直接站到投影位置（不用逐拍再算）。
   */
  const playbackSteps = (): PlaybackStep[] => {
    if (!deps.projection || entries.length === 0) {
      return entries.map((entry) => ({ at: entry.at, beat: beatOf(entry), entry }));
    }
    const beats = beatsOf();
    const frames = deps.projection.sample60s(beats, beats[0].at, beats[beats.length - 1].at);
    const entryByKey = new Map<string, DayReplayEntry>();
    for (const entry of entries) entryByKey.set(beatKeyOf(beatOf(entry)), entry);
    const steps: PlaybackStep[] = [];
    for (const frame of frames) {
      for (const beat of frame.beats) {
        steps.push({ at: beat.at, beat, entry: entryByKey.get(beatKeyOf(beat)) });
      }
    }
    // 采样把整段静止都压掉了 ⇒ 极端情况下可能一帧不剩（当天只有静止）；
    //   这时退回逐条演（宁可口播多一点，也不要「点了没反应」）。
    return steps.length > 0
      ? steps
      : entries.map((entry) => ({ at: entry.at, beat: beatOf(entry), entry }));
  };

  const stop = (): void => {
    clearPending();
    if (playing) {
      playing = false;
      // 演出结束 → 释放沉浸占用（Z6，@since v3.4，task_094）：层级回手动档。
      deps.setImmersive?.(false);
      notify();
    }
  };

  return {
    async load(): Promise<number> {
      let fetched: readonly DayReplayEntry[] = [];
      try {
        fetched = await deps.port.loadDay();
      } catch {
        // 读不到就是读不到：如实呈现空态，不编数据（禁 mock）。
        fetched = [];
        loaded = false;
        failed = true;
        entries = [];
        notify();
        return 0;
      }
      entries = capReplayEntries(sortReplayEntries(fetched));
      loaded = true;
      failed = false;
      notify();
      return entries.length;
    },

    seek(at: number): void {
      stop();
      // 清场先走：回放不叠在上一帧的残留上（拖回早的时刻要看到「那一刻」而不是「那一刻 + 后来」）。
      emit({ at, kind: 'reset' });
      // 站位投影（@since mission_1796651148231_9）：那一刻的整图快照 ⇒ 化身站投影位置。
      const poses = posesAt(at);
      for (const entry of entries) {
        if (entry.at > at) break;
        const beat = beatOf(entry);
        const pose = poses?.get(entry.characterId);
        emit(pose ? { ...beat, pose } : beat, entry);
      }
      cursorAt = at;
      deps.setClock(at);
      notify();
    },

    play(): void {
      stop();
      if (entries.length === 0) {
        // 没数据就没有「看完今天」—— 空态按钮自己会禁用，这里不硬演。
        deps.setClock(null);
        notify();
        return;
      }
      emit({ at: entries[0].at, kind: 'reset' });
      playing = true;
      // 演出开始 → 占用沉浸层（L1 降对比、L2 收起；Z6，@since v3.4，task_094）。
      deps.setImmersive?.(true);
      // 步序列：接了投影口 ⇒ 采样帧（跳过画面不变的帧）；没接 ⇒ 逐条条目（老口径）。
      const steps = playbackSteps();
      const gap = replayGapMs(steps.length);
      let index = 0;
      const step = (): void => {
        if (!playing) return;
        const current = steps[index];
        if (!current) {
          playing = false;
          pendingTimer = null;
          // 演完了 → 释放沉浸占用（层级回手动档）。
          deps.setImmersive?.(false);
          deps.setClock(null);
          notify();
          return;
        }
        index += 1;
        emit(current.beat, current.entry);
        cursorAt = current.at;
        deps.setClock(current.at);
        notify();
        pendingTimer = timers.setTimeout(step, gap);
      };
      notify();
      pendingTimer = timers.setTimeout(step, gap);
    },

    stop,

    dispose(): void {
      stop();
      subscribers.clear();
      deps.setClock(null);
    },

    subscribe(handler: (state: ReplayState) => void): () => void {
      subscribers.add(handler);
      handler(snapshot());
      return () => {
        subscribers.delete(handler);
      };
    },

    get state(): ReplayState {
      return snapshot();
    },
  };
}
