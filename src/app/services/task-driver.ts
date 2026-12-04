/**
 * 项目级单活跃驱动者仲裁。状态只在这里持有；core 通过同步只读端口守门，
 * Node 持久化适配器在启动时装载，运行期不写 localStorage。
 */

import {
  DEFAULT_TASK_DRIVER,
  hasTaskDriverControlCharacter,
  MAX_TASK_DRIVER_LENGTH,
  normalizeTaskDriver,
  type ProjectDriverState,
} from '../../core/task';

export type { ProjectDriverState } from '../../core/task';

export const MAX_PROJECT_DRIVERS = 512;

export interface TaskDriverClaim {
  readonly state: ProjectDriverState;
  readonly previousDriver: string;
  readonly changed: boolean;
}

export interface TaskDriverStateStore {
  load(): readonly ProjectDriverState[];
  save(states: readonly ProjectDriverState[]): void;
}

export interface TaskDriverService {
  get(instanceId: string): ProjectDriverState;
  list(): readonly ProjectDriverState[];
  claim(instanceId: string, driver: string): TaskDriverClaim;
  /** null = 允许派单；字符串 = 可直接展示给 UI/agent 的拒绝原因。 */
  authorize(instanceId: string, driver: string): string | null;
}

export interface TaskDriverServiceOptions {
  readonly store?: TaskDriverStateStore;
  readonly now?: () => number;
}

export function createMemoryTaskDriverStateStore(
  initial: readonly ProjectDriverState[] = [],
): TaskDriverStateStore {
  let states = initial.map((state) => ({ ...state }));
  return {
    load: () => states.map((state) => ({ ...state })),
    save(next): void {
      states = next.map((state) => ({ ...state }));
    },
  };
}

function validInstanceId(value: string): string {
  const instanceId = value.trim();
  if (!instanceId || instanceId.length > 200 || hasTaskDriverControlCharacter(instanceId)) {
    throw new Error('instanceId 不能为空、不能含控制字符，且最长 200 字符');
  }
  return instanceId;
}

export function createTaskDriverService(options: TaskDriverServiceOptions = {}): TaskDriverService {
  const store = options.store ?? createMemoryTaskDriverStateStore();
  const now = options.now ?? Date.now;
  const states = new Map<string, ProjectDriverState>();
  for (const state of store.load()) {
    const instanceId = validInstanceId(state.instanceId);
    const driver = normalizeTaskDriver(state.driver);
    if (!driver || (state.updatedAt !== null
      && (!Number.isSafeInteger(state.updatedAt) || state.updatedAt < 0))) {
      throw new Error(`驱动者注册表含非法记录：${instanceId}`);
    }
    states.set(instanceId, { instanceId, driver, updatedAt: state.updatedAt });
  }
  if (states.size > MAX_PROJECT_DRIVERS) {
    throw new Error(`驱动者项目数超过上限 ${MAX_PROJECT_DRIVERS}`);
  }

  const get = (instanceId: string): ProjectDriverState => states.get(instanceId) ?? {
    instanceId,
    driver: DEFAULT_TASK_DRIVER,
    updatedAt: null,
  };

  return {
    get,

    list(): readonly ProjectDriverState[] {
      return [...states.values()]
        .map((state) => ({ ...state }))
        .sort((a, b) => a.instanceId < b.instanceId ? -1 : a.instanceId > b.instanceId ? 1 : 0);
    },

    claim(rawInstanceId, rawDriver): TaskDriverClaim {
      const instanceId = validInstanceId(rawInstanceId);
      const driver = normalizeTaskDriver(rawDriver);
      if (!driver) {
        throw new Error(`driver 标识不能为空、不能含空白或控制字符，且最长 ${MAX_TASK_DRIVER_LENGTH} 字`);
      }
      const previous = get(instanceId);
      if (previous.driver === driver) {
        return { state: previous, previousDriver: previous.driver, changed: false };
      }
      if (!states.has(instanceId) && states.size >= MAX_PROJECT_DRIVERS) {
        throw new Error(`驱动者项目数已达上限 ${MAX_PROJECT_DRIVERS}`);
      }
      const state: ProjectDriverState = { instanceId, driver, updatedAt: now() };
      const next = new Map(states);
      next.set(instanceId, state);
      // 先持久化再替换内存：写盘失败时旧驱动者仍然有效，不出现内存/磁盘双真相。
      store.save([...next.values()]);
      states.set(instanceId, state);
      return { state: { ...state }, previousDriver: previous.driver, changed: true };
    },

    authorize(instanceId, driver): string | null {
      const current = get(instanceId);
      if (current.driver === driver) return null;
      if (driver === DEFAULT_TASK_DRIVER && current.driver !== DEFAULT_TASK_DRIVER) {
        return `项目「${instanceId}」当前由外部 agent「${current.driver}」驱动；内置副驾已降级为只读观察与解释，本次未派单`;
      }
      return `项目「${instanceId}」当前由 driver「${current.driver}」编排；driver「${driver}」不是活跃驱动者，请先显式接管后再派单`;
    },
  };
}
