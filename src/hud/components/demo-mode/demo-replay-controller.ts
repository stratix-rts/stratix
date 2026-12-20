/**
 * 单任务剧本播放器：一个计时器、显式 seek、倍速与前后步。
 * 只发 replay.beat 表现事件；从不发 task.*，因此不会重新执行或改写任务。
 *
 * @since task_210_04（M1④「统一暂停、Esc 退出与动画预算」）：播放状态机显式化。
 *   暂停 = 停唯一播放计时器 + **保留游标** + 冻结演示表现时钟（发控制拍 pause）；
 *   恢复 = 从**下一拍**继续（不重新 reset、不重放历史）⇒ 发控制拍 resume；
 *   退场 = 停表 + 清场 + 收回镜头（发控制拍 exit）⇒ 与 reset 语义分开：
 *     reset 是「回到某个时刻」（seek / load 的清场），exit 是「退出回放」。
 *   why 状态机而不是一个 playing 布尔：面板要区分空态 / 读取中 / 待播 / 播放中 /
 *     已暂停 / 已结束 / 读取失败 —— 布尔猜不出这些，猜错就是「按钮文案与实际不符」。
 */

import {
  REPLAY_CONTROL_BEAT_KIND,
  type ReplayBeat,
  type ReplayControlKind,
} from '../../../core/types';

import {
  buildDemoReplaySteps,
  DEMO_REPLAY_STEP_MS,
  isTerminalDemoStatus,
  type DemoReplayStep,
  type DemoTaskReadPort,
  type DemoTaskReplayData,
} from './demo-task-replay';

export const DEMO_REPLAY_SPEEDS = Object.freeze([0.5, 1, 2, 4] as const);
export type DemoReplaySpeed = (typeof DEMO_REPLAY_SPEEDS)[number];

/**
 * 播放状态机（@since task_210_04）—— 面板的按钮文案 / disabled / aria 全按它渲染。
 *   empty    —— 空态（还没读到任务）；
 *   loading  —— 读取中；
 *   ready    —— 已载入、待播放；
 *   playing  —— 播放中；
 *   paused   —— 已暂停（游标保留；恢复时从下一拍继续）；
 *   finished —— 已结束（播到最后一拍）；
 *   error    —— 读取失败。
 */
export type DemoReplayStatus =
  | 'empty'
  | 'loading'
  | 'ready'
  | 'playing'
  | 'paused'
  | 'finished'
  | 'error';

export interface DemoReplayState {
  /** 状态机当前态（@since task_210_04：面板按它渲染文案与禁用态）。 */
  readonly status: DemoReplayStatus;
  readonly loading: boolean;
  readonly loaded: boolean;
  readonly playing: boolean;
  readonly speed: DemoReplaySpeed;
  readonly index: number;
  readonly steps: readonly DemoReplayStep[];
  readonly data: DemoTaskReplayData | null;
  readonly error: string;
  readonly warning: string;
}

export interface DemoReplayControllerDeps {
  readonly port: DemoTaskReadPort;
  readonly emitBeat: (beat: ReplayBeat) => void;
  /** 进入结果信封对应的项目；只导航视图，不修改任务。 */
  readonly enterInstance?: (data: DemoTaskReplayData) => Promise<void>;
  readonly timers?: {
    setTimeout(handler: () => void, delayMs: number): number;
    clearTimeout(handle: number): void;
  };
}

export interface DemoReplayController {
  readonly state: DemoReplayState;
  subscribe(handler: (state: DemoReplayState) => void): () => void;
  load(taskId: string): Promise<boolean>;
  play(): void;
  pause(): void;
  previous(): void;
  next(): void;
  seek(index: number): void;
  setSpeed(speed: DemoReplaySpeed): void;
  /** 清场（回到空态）：发 reset 拍清掉战场画面；**不回全景**（回全景是 exit 的语义）。 */
  reset(): void;
  /** 退场（@since task_210_04）：停表 + 清场 + 收回镜头，发 exit 控制拍。 */
  exit(): void;
  dispose(): void;
}

function defaultTimers(): NonNullable<DemoReplayControllerDeps['timers']> {
  return {
    setTimeout: (handler, delayMs) => globalThis.setTimeout(handler, delayMs) as unknown as number,
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
  };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createDemoReplayController(deps: DemoReplayControllerDeps): DemoReplayController {
  const timers = deps.timers ?? defaultTimers();
  const listeners = new Set<(state: DemoReplayState) => void>();
  let status: DemoReplayStatus = 'empty';
  let speed: DemoReplaySpeed = 1;
  let index = -1;
  let steps: readonly DemoReplayStep[] = [];
  let data: DemoTaskReplayData | null = null;
  let error = '';
  let warning = '';
  let timer: number | null = null;
  let loadVersion = 0;
  let disposed = false;
  /**
   * 表现时钟是否被本控制器冻结（@since task_210_04）。
   * why 记一份：控制器是唯一知道「我发过 pause」的人 —— 之后任何一次 play()
   *   （包括重新载入后的首播）都必须先把冻结解掉，否则战场永远定格。
   */
  let frozen = false;

  const isPlaying = (): boolean => status === 'playing';
  const isLoaded = (): boolean =>
    status === 'ready' || status === 'playing' || status === 'paused' || status === 'finished';

  const snapshot = (): DemoReplayState => ({
    status,
    loading: status === 'loading',
    loaded: isLoaded(),
    playing: isPlaying(),
    speed,
    index,
    steps,
    data,
    error,
    warning,
  });
  const notify = (): void => {
    const state = snapshot();
    for (const listener of [...listeners]) listener(state);
  };
  const clearTimer = (): void => {
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
  };
  /** 控制拍出口（@since task_210_04）：复用既有 replay.beat 通道，不另建总线。 */
  const emitControl = (control: ReplayControlKind): void => {
    deps.emitBeat({
      at: steps[index]?.beat.at ?? 0,
      kind: REPLAY_CONTROL_BEAT_KIND,
      control,
    });
    frozen = control === 'pause';
  };
  const emitCurrent = (): void => {
    const step = steps[index];
    if (step) deps.emitBeat(step.beat);
  };
  const seekInternal = (nextIndex: number, replayHistory: boolean): void => {
    if (steps.length === 0) {
      index = -1;
      return;
    }
    index = Math.max(0, Math.min(nextIndex, steps.length - 1));
    if (replayHistory) {
      deps.emitBeat({ at: steps[index]?.beat.at ?? 0, kind: 'reset' });
      for (let cursor = 0; cursor <= index; cursor += 1) {
        const step = steps[cursor];
        if (step) deps.emitBeat(step.beat);
      }
    } else {
      emitCurrent();
    }
  };
  /**
   * 进入暂停态（@since task_210_04）：停表 + 保留游标 + 冻结演示表现时钟。
   * why 要发控制拍：只停 HUD 的表，战场里的化身还在呼吸、镜头还在飞 ——
   *   面板写着「已暂停」而画面在动 = 两份真相（本单修的正是这个）。
   */
  const enterPaused = (): void => {
    clearTimer();
    if (status === 'paused') return;
    status = 'paused';
    emitControl('pause');
  };

  const schedule = (): void => {
    clearTimer();
    if (!isPlaying() || disposed) return;
    timer = timers.setTimeout(() => {
      timer = null;
      if (!isPlaying() || disposed) return;
      if (index >= steps.length - 1) {
        status = 'finished';
        notify();
        return;
      }
      seekInternal(index + 1, false);
      if (index >= steps.length - 1) {
        // 最后一拍已演出 ⇒ 结束（不留悬着的表）。
        status = 'finished';
        notify();
        return;
      }
      notify();
      schedule();
    }, Math.max(50, Math.round(DEMO_REPLAY_STEP_MS / speed)));
  };

  return {
    get state() { return snapshot(); },

    subscribe(handler) {
      listeners.add(handler);
      handler(snapshot());
      return () => listeners.delete(handler);
    },

    async load(taskId: string): Promise<boolean> {
      const normalized = taskId.trim();
      if (!/^[A-Za-z0-9_-]+$/.test(normalized) || normalized.length > 64) {
        error = '请输入真实 task id（字母、数字、_、-，最多 64 位）';
        status = 'error';
        notify();
        return false;
      }
      const version = ++loadVersion;
      clearTimer();
      // 清场拍（seek / load 的清场语义）：画面回到那一刻的样子，不叠上一轮的残留。
      deps.emitBeat({ at: 0, kind: 'reset' });
      status = 'loading';
      index = -1;
      steps = [];
      data = null;
      error = '';
      warning = '';
      notify();
      try {
        const loadedData = await deps.port.load(normalized);
        if (disposed || version !== loadVersion) return false;
        if (!isTerminalDemoStatus(loadedData.result.status)) {
          throw new Error(`任务 ${normalized} 当前是 ${loadedData.result.status}；只回放终态，避免干扰在办任务`);
        }
        await deps.enterInstance?.(loadedData);
        if (disposed || version !== loadVersion) return false;
        data = loadedData;
        steps = buildDemoReplaySteps(loadedData);
        warning = loadedData.warning ?? '';
        status = 'ready';
        seekInternal(0, true);
        notify();
        return true;
      } catch (caught) {
        if (disposed || version !== loadVersion) return false;
        status = 'error';
        error = describe(caught);
        notify();
        return false;
      }
    },

    play(): void {
      if (!isLoaded() || steps.length === 0 || disposed) return;
      if (isPlaying()) return;
      if (status === 'finished') {
        // 重播：从头再来（清场 + 重演历史）—— 与「暂停后继续」是两件事，别混。
        seekInternal(0, true);
        status = 'ready';
      }
      if (frozen) {
        // 解冻表现时钟：从**下一拍**继续（不 reset、不重放历史）。
        emitControl('resume');
      }
      status = 'playing';
      notify();
      schedule();
    },

    pause(): void {
      if (disposed || !isPlaying()) return;
      enterPaused();
      notify();
    },

    previous(): void {
      if (!isLoaded() || steps.length === 0 || disposed) return;
      enterPaused();
      seekInternal(index <= 0 ? 0 : index - 1, true);
      notify();
    },

    next(): void {
      if (!isLoaded() || steps.length === 0 || disposed) return;
      enterPaused();
      seekInternal(index + 1, true);
      notify();
    },

    seek(nextIndex: number): void {
      if (!isLoaded() || steps.length === 0 || disposed) return;
      enterPaused();
      seekInternal(nextIndex, true);
      notify();
    },

    setSpeed(nextSpeed: DemoReplaySpeed): void {
      if (!DEMO_REPLAY_SPEEDS.includes(nextSpeed)) return;
      speed = nextSpeed;
      if (isPlaying()) schedule();
      notify();
    },

    reset(): void {
      loadVersion += 1;
      clearTimer();
      // 清场拍：只清画面，**不回全景**（回全景是 exit 的语义 —— 见 exit()）。
      deps.emitBeat({ at: 0, kind: 'reset' });
      status = 'empty';
      index = -1;
      steps = [];
      data = null;
      error = '';
      warning = '';
      notify();
    },

    exit(): void {
      if (disposed) return;
      loadVersion += 1;
      clearTimer();
      // 退场控制拍：战场收干净（化身/气泡/旗子/高亮、聚焦定时器、镜头补间）并回全景。
      emitControl('exit');
      status = 'empty';
      index = -1;
      steps = [];
      data = null;
      error = '';
      warning = '';
      notify();
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      loadVersion += 1;
      clearTimer();
      // 组件拆了 ⇒ 表现层也要收干净（同一张退场控制拍，与 exit 同一语义）。
      emitControl('exit');
      listeners.clear();
    },
  };
}
