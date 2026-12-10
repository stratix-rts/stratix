import {
  DEFAULT_INSTANCE_ID,
  type HudCommand,
  type ProjectInstanceId,
  type ProjectInstanceView,
  type WorldState,
} from '../../core/types';

export const LAST_PROJECT_STORAGE_KEY = 'stratix.world-navigation.last-project';

export interface WorldNavigationStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function defaultWorldNavigationStorage(): WorldNavigationStorage | null {
  try {
    return (globalThis as { localStorage?: WorldNavigationStorage }).localStorage ?? null;
  } catch {
    return null;
  }
}

export function readLastProjectId(storage: WorldNavigationStorage | null): ProjectInstanceId | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(LAST_PROJECT_STORAGE_KEY);
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    return typeof value === 'string' && value.trim().length > 0 ? value : null;
  } catch {
    return null;
  }
}

export function writeLastProjectId(
  storage: WorldNavigationStorage | null,
  projectId: ProjectInstanceId,
): void {
  if (!storage || projectId.trim().length === 0) return;
  try {
    storage.setItem(LAST_PROJECT_STORAGE_KEY, JSON.stringify(projectId));
  } catch {
    // 偏好不可写不影响项目进入；本次仅退化为不记忆。
  }
}

export interface ProjectFocusMemoryOptions {
  readonly storage?: WorldNavigationStorage | null;
  readonly dispatch: (command: HudCommand) => void;
}

export interface ProjectFocusMemory {
  observeState(state: WorldState): void;
  projectChanged(instanceId: ProjectInstanceId | null): void;
}

/**
 * 该实例此刻能不能被**自动进入** —— 启动回落链两步共用的同一把尺（@since task_224 S1）。
 *
 * 两个否决条件，各自「布尔快取 + 枚举真值」任一命中即否决：
 *   - 归档：`archived === true` 或 `status === 'archived'`；
 *   - 目录丢失：`missing === true` 或 `status === 'missing'`。
 *
 * why 抽成函数：上次项目与默认沙盒两步若各抄一份条件，日后改一处漏一处，
 *   就会出现「上次项目能进、沙盒进不去」的幽灵差异 —— 所以只留这一份。
 * why 与 `record` 的口径**刻意不合并**：`record` 记的是「已经身处其中」这个事实（只排除归档）；
 *   本函数判的是「要不要派命令进去」（还得目录在）。不是同一条规则。
 */
function isEnterable(instance: ProjectInstanceView | undefined): boolean {
  if (!instance) return false;
  if (instance.archived || instance.status === 'archived') return false;
  if (instance.missing === true || instance.status === 'missing') return false;
  return true;
}

/**
 * 启动落点裁决（纯函数，@since task_224 S1）—— 按顺序只取第一个可进入的：
 *   1. 上次项目（localStorage 的「上次项目」，还在且可进入）；
 *   2. 默认沙盒（`DEFAULT_INSTANCE_ID` 在清单里且可进入）—— 首次使用 / 清过存储时的回落；
 *   3. 都不行 ⇒ null（什么都不派；空态由后续切片的「项目抽屉」承接）。
 *
 * why 默认沙盒排在**上次项目之后**：老用户的习惯优先，只有它不可用时才退到沙盒
 *   —— 否则每次启动都会被拽回沙盒。
 */
function resolveStartupTarget(
  instances: readonly ProjectInstanceView[],
  storage: WorldNavigationStorage | null,
): ProjectInstanceId | null {
  const lastProjectId = readLastProjectId(storage);
  if (lastProjectId && isEnterable(instances.find((item) => item.instanceId === lastProjectId))) {
    return lastProjectId;
  }
  if (isEnterable(instances.find((item) => item.instanceId === DEFAULT_INSTANCE_ID))) {
    return DEFAULT_INSTANCE_ID;
  }
  return null;
}

export function createProjectFocusMemory(options: ProjectFocusMemoryOptions): ProjectFocusMemory {
  const storage = options.storage === undefined ? defaultWorldNavigationStorage() : options.storage;
  let startupResolved = false;
  let recordedProjectId: ProjectInstanceId | null = null;
  const record = (projectId: ProjectInstanceId): void => {
    if (recordedProjectId === projectId) return;
    recordedProjectId = projectId;
    writeLastProjectId(storage, projectId);
  };

  return {
    observeState(state: WorldState): void {
      const instances = state.projectInstances;
      const activeId = state.activeInstanceId;
      if (instances && activeId != null) {
        const active = instances.find((item) => item.instanceId === activeId);
        if (active && !active.archived && active.status !== 'archived') record(activeId);
      }
      if (startupResolved || instances === undefined) return;
      startupResolved = true;
      if (activeId != null) return;
      // task_224 S1：上次项目 → 默认沙盒 的回落链（见 resolveStartupTarget）。
      //   进入之后**不在这里**写「上次项目」—— 后续广播里 activeId 等于它时，由上面的 record 路径照常记。
      const target = resolveStartupTarget(instances, storage);
      if (target !== null) options.dispatch({ type: 'project.enter', instanceId: target });
    },

    projectChanged(instanceId: ProjectInstanceId | null): void {
      if (instanceId !== null) record(instanceId);
    },
  };
}
