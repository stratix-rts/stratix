/**
 * 单任务剧本播放器：一个计时器、显式 seek、倍速与前后步。
 * 只发 replay.beat 表现事件；从不发 task.*，因此不会重新执行或改写任务。
 */

import type { ReplayBeat } from '../../../core/types';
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

export interface DemoReplayState {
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
  reset(): void;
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
  let loading = false;
  let loaded = false;
  let playing = false;
  let speed: DemoReplaySpeed = 1;
  let index = -1;
  let steps: readonly DemoReplayStep[] = [];
  let data: DemoTaskReplayData | null = null;
  let error = '';
  let warning = '';
  let timer: number | null = null;
  let loadVersion = 0;
  let disposed = false;

  const snapshot = (): DemoReplayState => ({
    loading, loaded, playing, speed, index, steps, data, error, warning,
  });
  const notify = (): void => {
    const state = snapshot();
    for (const listener of [...listeners]) listener(state);
  };
  const clearTimer = (): void => {
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
  };
  const pauseInternal = (notifyListeners = true): void => {
    clearTimer();
    const changed = playing;
    playing = false;
    if (changed && notifyListeners) notify();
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

  const schedule = (): void => {
    clearTimer();
    if (!playing || disposed) return;
    timer = timers.setTimeout(() => {
      timer = null;
      if (!playing || disposed) return;
      if (index >= steps.length - 1) {
        playing = false;
        notify();
        return;
      }
      seekInternal(index + 1, false);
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
        notify();
        return false;
      }
      const version = ++loadVersion;
      pauseInternal(false);
      deps.emitBeat({ at: 0, kind: 'reset' });
      loading = true;
      loaded = false;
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
        loading = false;
        loaded = true;
        seekInternal(0, true);
        notify();
        return true;
      } catch (caught) {
        if (disposed || version !== loadVersion) return false;
        loading = false;
        loaded = false;
        error = describe(caught);
        notify();
        return false;
      }
    },

    play(): void {
      if (!loaded || steps.length === 0 || disposed) return;
      if (playing) return;
      if (index < 0 || index >= steps.length - 1) seekInternal(0, true);
      playing = true;
      notify();
      schedule();
    },

    pause(): void { pauseInternal(); },

    previous(): void {
      pauseInternal(false);
      seekInternal(index <= 0 ? 0 : index - 1, true);
      notify();
    },

    next(): void {
      pauseInternal(false);
      seekInternal(index + 1, true);
      notify();
    },

    seek(nextIndex: number): void {
      pauseInternal(false);
      seekInternal(nextIndex, true);
      notify();
    },

    setSpeed(nextSpeed: DemoReplaySpeed): void {
      if (!DEMO_REPLAY_SPEEDS.includes(nextSpeed)) return;
      speed = nextSpeed;
      if (playing) schedule();
      notify();
    },

    reset(): void {
      loadVersion += 1;
      pauseInternal(false);
      deps.emitBeat({ at: 0, kind: 'reset' });
      loading = false;
      playing = false;
      index = -1;
      steps = [];
      data = null;
      error = '';
      warning = '';
      loaded = false;
      notify();
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      loadVersion += 1;
      pauseInternal(false);
      deps.emitBeat({ at: 0, kind: 'reset' });
      listeners.clear();
    },
  };
}
