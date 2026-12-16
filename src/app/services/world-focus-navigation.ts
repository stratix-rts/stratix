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

  /**
   * 实例闸门：能不能进入这一本副本（@since task_1797434528762_10）。
   *
   * why 分两种「进不去」（R2 现场事故就是把前者说成了后者）：
   *   ① 实例清单**还没到**（world-sync 没连上 / 首帧快照未到）⇒ 等一拍再判（bounded）；
   *   ② 清单到了但**没有这一本**（真·不存在 / 已归档 / 目录丢失）⇒ 立即报错。
   * 旧口径把 ① 直接报成「项目实例 X 不存在或已消失」—— 观众看到的是一句假话
   * （真相是「还没连上」），排障方向被带偏。
   */
  const instanceGate = (
    instanceId: ProjectInstanceId,
    navigationId: number,
  ): Promise<Error | null> => {
    const evaluate = (): Error | null => {
      const state = options.getState();
      const instances = state.projectInstances;
      if (!instances || instances.length === 0) {
        return new Error(
          `还没收到项目实例清单（world-sync 未连上或尚未收到首帧快照），无法进入 ${instanceId}`,
        );
      }
      return enterError(state, instanceId);
    };
    const first = options.getState();
    if (first.projectInstances && first.projectInstances.length > 0) {
      return Promise.resolve(evaluate());
    }
    return new Promise<Error | null>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let off: Unsubscribe | null = null;
      const settle = (value: Error | null): void => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        timer = null;
        off?.();
        off = null;
        if (cancelActive === cancelGate) cancelActive = null;
        resolve(value);
      };
      // 等清单期间也能被取消（cancel() ⇒ 立刻拒，不留悬挂等待）。
      const cancelGate = (error: Error): void => settle(error);
      cancelActive = cancelGate;
      off = options.subscribeState((next) => {
        if (settled) return;
        // 导航被取消 / 换掉了（sequence 变了）⇒ 不再等清单。
        if (navigationId !== sequence) {
          settle(new WorldFocusNavigationCancelledError());
          return;
        }
        const instances = next.projectInstances;
        if (!instances || instances.length === 0) return;
        settle(evaluate());
      });
      timer = setTimeout(() => {
        settle(evaluate());
      }, timeoutMs);
    });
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

  const focusInInstance = (
    target: WorldFocusTarget,
    instanceId: ProjectInstanceId,
    navigationId: number,
  ): Promise<void> => {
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

  const focus = (target: WorldFocusTarget): Promise<void> => {
    cancel(new WorldFocusNavigationCancelledError());
    const navigationId = ++sequence;
    if (disposed) return Promise.reject(new WorldFocusNavigationCancelledError());
    const instanceId = target.instanceId ?? DEFAULT_INSTANCE_ID;
    const first = options.getState();
    // 清单已到 ⇒ **同步**判（保持既有口径：focus() 当场派 project.enter）。
    // why 不一律走 Promise：既有守卫断言钉的是「调用 focus 后 commands 立刻有 project.enter」。
    if (first.projectInstances && first.projectInstances.length > 0) {
      const accessError = enterError(first, instanceId);
      if (accessError) return Promise.reject(accessError);
      return focusInInstance(target, instanceId, navigationId);
    }
    // 清单还没到 ⇒ 等它（bounded），到了再判（见 instanceGate 的两种「进不去」）。
    return instanceGate(instanceId, navigationId).then((accessError) => {
      if (accessError) throw accessError;
      if (disposed || navigationId !== sequence) {
        throw new WorldFocusNavigationCancelledError();
      }
      return focusInInstance(target, instanceId, navigationId);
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
