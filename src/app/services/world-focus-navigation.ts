import type { Unsubscribe } from '../../core/bus';
import {
  DEFAULT_INSTANCE_ID,
  type HudCommand,
  type ProjectInstanceId,
  type WorldEvent,
  type WorldState,
} from '../../core/types';

export type WorldFocusTarget =
  | { readonly kind: 'project'; readonly instanceId: ProjectInstanceId }
  | { readonly kind: 'unit'; readonly instanceId: ProjectInstanceId; readonly unitId: string }
  | {
      readonly kind: 'task';
      readonly instanceId: ProjectInstanceId | null;
      readonly taskId?: string;
      readonly characterId?: string;
      readonly source?: 'result-envelope';
    };

export class WorldFocusNavigationCancelledError extends Error {
  constructor() {
    super('统一焦点导航已取消');
    this.name = 'WorldFocusNavigationCancelledError';
  }
}

export interface WorldFocusNavigationOptions {
  readonly getState: () => WorldState;
  readonly subscribeState: (handler: (state: WorldState) => void) => Unsubscribe;
  readonly onWorldEvent: (handler: (event: WorldEvent) => void) => Unsubscribe;
  readonly dispatch: (command: HudCommand) => void;
  readonly emitWorldEvent: (event: WorldEvent) => void;
  readonly timeoutMs?: number;
  readonly sceneDelayMs?: number;
}

export interface WorldFocusNavigation {
  focus(target: WorldFocusTarget): Promise<void>;
  cancel(): void;
  dispose(): void;
}

function targetExists(state: WorldState, target: WorldFocusTarget): boolean {
  if (target.kind === 'project') return true;
  if (target.kind === 'unit') {
    return state.units.some((unit) =>
      unit.id === target.unitId && unit.instanceId === target.instanceId);
  }
  if (!target.taskId || target.source === 'result-envelope') return true;
  const instanceId = target.instanceId ?? DEFAULT_INSTANCE_ID;
  return (state.tasks ?? []).some((task) =>
    task.id === target.taskId && task.instanceId === instanceId);
}

function enterError(state: WorldState, instanceId: ProjectInstanceId): Error | null {
  const instance = (state.projectInstances ?? []).find((item) => item.instanceId === instanceId);
  if (!instance) return new Error(`项目实例 ${instanceId} 不存在或已消失`);
  if (instance.archived || instance.status === 'archived') return new Error(`项目实例 ${instanceId} 已归档，不可进入`);
  if (instance.missing === true || instance.status === 'missing') return new Error(`项目实例 ${instanceId} 目录丢失，不可进入`);
  return null;
}

export function createWorldFocusNavigation(options: WorldFocusNavigationOptions): WorldFocusNavigation {
  const timeoutMs = options.timeoutMs ?? 5000;
  const sceneDelayMs = options.sceneDelayMs ?? 50;
  let sequence = 0;
  let disposed = false;
  let cancelActive: ((error: Error) => void) | null = null;

  const cancel = (error: Error): void => {
    const cancelPrevious = cancelActive;
    cancelActive = null;
    cancelPrevious?.(error);
  };

  const focusCurrent = (target: Exclude<WorldFocusTarget, { kind: 'project' }>): void => {
    if (target.kind === 'unit') {
      options.dispatch({ type: 'unit.focus', unitId: target.unitId });
      return;
    }
    options.emitWorldEvent({
      type: 'demo.focus',
      taskId: target.taskId,
      ...(target.characterId ? { characterId: target.characterId } : {}),
    });
  };

  const focus = (target: WorldFocusTarget): Promise<void> => {
    cancel(new WorldFocusNavigationCancelledError());
    const navigationId = ++sequence;
    if (disposed) return Promise.reject(new WorldFocusNavigationCancelledError());
    const instanceId = target.instanceId ?? DEFAULT_INSTANCE_ID;
    const accessError = enterError(options.getState(), instanceId);
    if (accessError) return Promise.reject(accessError);

    const state = options.getState();
    if (state.activeInstanceId === instanceId) {
      if (target.kind === 'project') {
        options.dispatch({ type: 'project.enter', instanceId });
        return Promise.resolve();
      }
      if (!targetExists(state, target)) {
        return Promise.reject(new Error('目标已消失或不属于该项目实例'));
      }
      focusCurrent(target);
      return Promise.resolve();
    }

    return new Promise<void>((resolve, reject) => {
      let timeout: ReturnType<typeof setTimeout> | null = null;
      let sceneDelay: ReturnType<typeof setTimeout> | null = null;
      let offState: Unsubscribe | null = null;
      let offWorld: Unsubscribe | null = null;
      let settled = false;

      const cleanup = (): void => {
        if (timeout !== null) clearTimeout(timeout);
        if (sceneDelay !== null) clearTimeout(sceneDelay);
        timeout = null;
        sceneDelay = null;
        offState?.();
        offWorld?.();
        offState = null;
        offWorld = null;
        if (cancelActive === cancelThis) cancelActive = null;
      };
      const fail = (error: Error): void => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      };
      const cancelThis = (error: Error): void => { fail(error); };
      cancelActive = cancelThis;

      offState = options.subscribeState((next) => {
        if (settled || navigationId !== sequence) return;
        if (next.activeInstanceId === instanceId && target.kind !== 'project' && !targetExists(next, target)) {
          fail(new Error('目标已消失或不属于该项目实例'));
        }
      });
      offWorld = options.onWorldEvent((event) => {
        if (settled || navigationId !== sequence) return;
        if (event.type === 'project.enter.failed' && event.instanceId === instanceId) {
          fail(new Error(`进入项目实例失败：${event.reason}`));
          return;
        }
        if (event.type !== 'project.changed' || event.instanceId !== instanceId) return;
        if (options.getState().activeInstanceId !== instanceId || sceneDelay !== null) return;
        if (target.kind === 'project') {
          settled = true;
          cleanup();
          resolve();
          return;
        }
        sceneDelay = setTimeout(() => {
          sceneDelay = null;
          if (settled || navigationId !== sequence) return;
          const latest = options.getState();
          if (latest.activeInstanceId !== instanceId || !targetExists(latest, target)) {
            fail(new Error('目标已消失或不属于该项目实例'));
            return;
          }
          settled = true;
          cleanup();
          focusCurrent(target);
          resolve();
        }, sceneDelayMs);
      });
      timeout = setTimeout(() => {
        fail(new Error(`进入项目实例 ${instanceId} 超时，未发送焦点`));
      }, timeoutMs);
      options.dispatch({ type: 'project.enter', instanceId });
    });
  };

  return {
    focus,
    cancel: () => {
      sequence += 1;
      cancel(new WorldFocusNavigationCancelledError());
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      sequence += 1;
      cancel(new WorldFocusNavigationCancelledError());
    },
  };
}
