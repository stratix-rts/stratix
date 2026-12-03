/**
 * Atlas 聚合读服务（task_170）：注册表中的每个 Instance 各读一份摘要输入，
 * 再交给 core/project/atlas-projection 生成彼此独立的只读快照。
 *
 * 本服务不持有实例世界态、不调用 InstanceLoaderPort.load/unload、不发 project.changed，
 * 也不调用 store 的任何写方法。当前活跃实例的实体直接取 store 当次快照并按 scope 过滤，
 * 因而 Atlas 刷新不会重载它；非活跃实例才采用数据源读回的实体。
 */

import {
  buildAtlasProjection,
  type AtlasInstanceEntities,
  type AtlasInstanceProjectionInput,
  type AtlasProjection,
} from '../../core/project/atlas-projection';
import { filterInstanceScope } from '../../core/project/entity-scope';
import type { CoreStore } from '../../core/store';
import type { ProjectInstanceId, ProjectInstanceView } from '../../core/types';

import type { InstanceRegistry } from './persistence/instance-loader';

export interface AtlasInstanceSourceSnapshot {
  readonly entities: AtlasInstanceEntities;
  readonly unreadNotificationCount?: number;
}

/** 只读数据源契约；实现方不得在这里做 roster 物化、孤儿任务对账或世界态装载。 */
export interface AtlasProjectionSource {
  read(instanceId: ProjectInstanceId): Promise<AtlasInstanceSourceSnapshot>;
}

export interface AtlasProjectionServiceOptions {
  readonly store: CoreStore;
  readonly registry: InstanceRegistry;
  readonly source: AtlasProjectionSource;
  readonly pathExists: (path: string) => boolean;
  readonly now?: () => number;
}

export interface AtlasProjectionService {
  snapshot(): Promise<AtlasProjection>;
}

const EMPTY_ENTITIES: AtlasInstanceEntities = Object.freeze({
  units: Object.freeze([]),
  tasks: Object.freeze([]),
  sessions: Object.freeze([]),
});

function pathMissing(pathExists: (path: string) => boolean, path: string): boolean {
  try {
    return !pathExists(path);
  } catch {
    return true;
  }
}

export function createAtlasProjectionService(
  options: AtlasProjectionServiceOptions
): AtlasProjectionService {
  const now = options.now ?? Date.now;

  return {
    snapshot: async (): Promise<AtlasProjection> => {
      // 固定同一次调用的世界态与时间引用。只读这个引用，不做 replaceEntities/setState/patch。
      const world = options.store.getState();
      const generatedAt = now();
      const projects = new Map((world.projects ?? []).map((project) => [project.id, project.name]));
      const activeInstanceId = world.activeInstanceId;

      const inputs = await Promise.all(
        options.registry.list().map(async (instance: ProjectInstanceView) => {
          let source: AtlasInstanceSourceSnapshot | null = null;
          let serviceError = false;
          try {
            source = await options.source.read(instance.instanceId);
          } catch {
            // 单个实例故障成为该格的 serviceError；其它实例仍返回真实摘要。
            serviceError = true;
          }

          const entities =
            activeInstanceId === instance.instanceId
              ? {
                  units: filterInstanceScope(world.units, instance.instanceId),
                  tasks: filterInstanceScope(world.tasks ?? [], instance.instanceId),
                  sessions: filterInstanceScope(world.sessions ?? [], instance.instanceId),
                }
              : source?.entities ?? EMPTY_ENTITIES;

          const input: AtlasInstanceProjectionInput = {
            instance,
            entities,
            now: generatedAt,
            projectName: projects.get(instance.projectId),
            unreadNotificationCount: source?.unreadNotificationCount,
            directoryMissing: pathMissing(options.pathExists, instance.path),
            serviceError,
          };
          return input;
        })
      );
      return buildAtlasProjection(inputs, generatedAt);
    },
  };
}
