import type { HudCommand, ProjectInstanceId, WorldState } from '../../core/types';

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
      const projectId = readLastProjectId(storage);
      if (!projectId) return;
      const instance = instances.find((item) => item.instanceId === projectId);
      if (!instance || instance.archived || instance.status === 'archived') return;
      if (instance.missing === true || instance.status === 'missing') return;
      options.dispatch({ type: 'project.enter', instanceId: projectId });
    },

    projectChanged(instanceId: ProjectInstanceId | null): void {
      if (instanceId !== null) record(instanceId);
    },
  };
}
