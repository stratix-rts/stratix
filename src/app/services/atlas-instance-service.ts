/**
 * Atlas 的注册表交互服务（task_171 / V0）。
 *
 * 这里的「归档」只切换 Instance 注册条目的 archived/status，绝不删除目录、角色、
 * 任务或会话，也不调用离开副本时的 mission 归档端口。注册表变更先持久化、再发布
 * 到 WorldState.projectInstances；AtlasProjectionService 仍保持只读。
 */

import type { CoreStore } from '../../core/store';
import {
  DEFAULT_INSTANCE_ID,
  MAX_PROJECT_INSTANCES,
  type ProjectInstanceView,
} from '../../core/types';

import { publishProjectInstances } from './persistence/default-sandbox';
import type { MutableInstanceRegistry } from './persistence/instance-loader';

export interface AtlasInspectedDirectory {
  /** realpath 后的绝对目录。 */
  readonly path: string;
  readonly projectId: string;
  readonly title: string;
  readonly branch: string | null;
}

export type AtlasInstanceResult =
  | { readonly ok: true; readonly instance: ProjectInstanceView }
  | { readonly ok: false; readonly error: string; readonly code: 'bad-path' | 'not-found' | 'forbidden' | 'capacity' | 'persistence' };

export interface AtlasInstanceServiceOptions {
  readonly registry: MutableInstanceRegistry;
  readonly store: CoreStore;
  readonly inspectDirectory: (path: string) => AtlasInspectedDirectory;
  /** 可选持久化口；抛出时注册表和 WorldState 均不改变。 */
  readonly persist?: (views: readonly ProjectInstanceView[]) => void;
  readonly createInstanceId?: (path: string) => string;
}

export interface AtlasInstanceService {
  register(path: string): AtlasInstanceResult;
  setArchived(instanceId: string, archived: boolean): AtlasInstanceResult;
}

function defaultInstanceId(path: string): string {
  // 生产组合根注入 randomUUID；缺省仅用于嵌入式/测试，仍避免把完整本机路径泄进 id。
  let hash = 2166136261;
  for (let index = 0; index < path.length; index += 1) {
    hash ^= path.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `wsp_${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

export function createAtlasInstanceService(options: AtlasInstanceServiceOptions): AtlasInstanceService {
  const commit = (view: ProjectInstanceView): AtlasInstanceResult => {
    const existing = options.registry.get(view.instanceId);
    const next = existing
      ? options.registry.list().map((item) => item.instanceId === view.instanceId ? view : item)
      : [...options.registry.list(), view];
    try {
      options.persist?.(next.filter((item) => item.instanceId !== DEFAULT_INSTANCE_ID));
    } catch {
      return { ok: false, code: 'persistence', error: '项目注册表保存失败，未修改任何项目数据' };
    }
    options.registry.upsert(view);
    publishProjectInstances(options.store, options.registry);
    return { ok: true, instance: view };
  };

  return {
    register(path: string): AtlasInstanceResult {
      if (typeof path !== 'string' || !path.trim() || path.length > 4096) {
        return { ok: false, code: 'bad-path', error: '请选择有效的本机目录' };
      }
      let inspected: AtlasInspectedDirectory;
      try {
        inspected = options.inspectDirectory(path.trim());
      } catch (error) {
        return {
          ok: false,
          code: 'bad-path',
          error: `目录不可注册：${error instanceof Error ? error.message : String(error)}`,
        };
      }
      const duplicate = options.registry.list().find((item) => item.path === inspected.path);
      if (duplicate) return { ok: true, instance: duplicate };
      if (options.registry.list().length >= MAX_PROJECT_INSTANCES) {
        return { ok: false, code: 'capacity', error: `项目数已达上限 ${MAX_PROJECT_INSTANCES}` };
      }
      const instanceId = (options.createInstanceId ?? defaultInstanceId)(inspected.path);
      if (options.registry.get(instanceId)) {
        return { ok: false, code: 'persistence', error: 'Instance id 冲突，请重试' };
      }
      return commit({
        instanceId,
        projectId: inspected.projectId,
        path: inspected.path,
        title: inspected.title,
        lastOpenedAt: 0,
        pinned: false,
        archived: false,
        status: 'idle',
        ...(inspected.branch ? { vcs: { branch: inspected.branch } } : {}),
      });
    },

    setArchived(instanceId: string, archived: boolean): AtlasInstanceResult {
      if (typeof archived !== 'boolean') {
        return { ok: false, code: 'bad-path', error: 'archived 必须是布尔值' };
      }
      const view = options.registry.get(instanceId);
      if (!view) return { ok: false, code: 'not-found', error: '项目不存在' };
      if (view.sandbox === true || instanceId === DEFAULT_INSTANCE_ID) {
        return { ok: false, code: 'forbidden', error: '默认沙盒不可归档' };
      }
      if (archived && options.store.getState().activeInstanceId === instanceId) {
        return { ok: false, code: 'forbidden', error: '正在进入的项目不可归档，请先返回全局' };
      }
      if (view.archived === archived) return { ok: true, instance: view };
      return commit({
        ...view,
        archived,
        status: archived ? 'archived' : view.missing ? 'missing' : 'idle',
      });
    },
  };
}
