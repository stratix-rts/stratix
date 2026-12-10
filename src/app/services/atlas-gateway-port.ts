/**
 * 项目 / 驱动端口（AtlasGatewayPort）的生产实现：只读投影、注册表写操作、副驾与驱动收回都走同一台 gateway。
 * 本机目录选择由组合根注入（Electron IPC），本模块不 import Electron。
 * 端口类型原来定义在 Atlas 页；页面于 task_226 下线删除后，类型跟着唯一的生产实现搬到本文件
 * （见 docs/DEPRECATION-atlas.md）。
 */

import type {
  AtlasCopilotStatusResult,
  AtlasCopilotSubmitResult,
} from '../../core/project/atlas-copilot';
import type { AtlasProjection } from '../../core/project/atlas-projection';
import type { ProjectDriverState } from '../../core/task';
import type { AtlasMoveActionResult, AtlasMovePort } from '../../hud/lib/atlas-move-command';

import { DEFAULT_SESSION_HISTORY_BASE_URL } from './session-history/session-history';

export interface AtlasGatewayPortOptions {
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
  /** 缺省 = 当前壳没有目录选择能力，添加按钮会如实禁用。 */
  readonly selectDirectory?: () => Promise<string | null>;
}

interface AtlasResponse {
  readonly success?: boolean;
  readonly error?: string;
  readonly code?: string;
  readonly data?: unknown;
}

class AtlasRequestError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
    this.name = 'AtlasRequestError';
  }
}

function isProjection(value: unknown): value is AtlasProjection {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<AtlasProjection>;
  return typeof candidate.generatedAt === 'number'
    && typeof candidate.activeInstanceCount === 'number'
    && Array.isArray(candidate.instances);
}

function isCopilotResult(value: unknown): value is AtlasCopilotSubmitResult {
  if (!value || typeof value !== 'object') return false;
  const result = value as Partial<AtlasCopilotSubmitResult>;
  return typeof result.requestId === 'string'
    && (result.kind === 'confirmation-required' || result.kind === 'dispatched'
      || result.kind === 'responded' || result.kind === 'rejected');
}

function isCopilotStatus(value: unknown): value is AtlasCopilotStatusResult {
  return isCopilotResult(value) && value.kind === 'dispatched'
    && typeof value.done === 'boolean'
    && Array.isArray(value.segments);
}

function isDriverState(value: unknown): value is ProjectDriverState {
  if (!value || typeof value !== 'object') return false;
  const state = value as Partial<ProjectDriverState>;
  return typeof state.instanceId === 'string'
    && typeof state.driver === 'string'
    && (state.updatedAt === null || typeof state.updatedAt === 'number');
}

/** 项目 / 注册表动作的结果：用户取消返回 canceled，不算错误。 */
export type AtlasActionResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly canceled?: boolean; readonly error?: string };

/** 组合根实现的窄端口；HUD 不认识 HTTP、Electron 或文件系统。项目抽屉只要其中的项目部分（ProjectDrawerPort）。 */
export interface AtlasGatewayPort extends AtlasMovePort {
  readonly canAddProject: boolean;
  read(): Promise<AtlasProjection>;
  /** 选择本机目录并注册；用户取消返回 canceled，不算错误。 */
  addProject(): Promise<AtlasActionResult>;
  setArchived(instanceId: string, archived: boolean): Promise<AtlasActionResult>;
  /** @since task_222 R3：RTS 画布副驾工具栏（main-entry 组合根）经本端口复用 */
  submitCopilot?(prompt: string, confirmationId?: string): Promise<AtlasCopilotSubmitResult>;
  /** @since task_222 R3：RTS 画布副驾工具栏（main-entry 组合根）经本端口复用 */
  readCopilot?(requestId: string): Promise<AtlasCopilotStatusResult>;
  readDrivers?(): Promise<readonly ProjectDriverState[]>;
  /** @since task_222 R3：RTS 画布副驾工具栏（main-entry 组合根）经本端口复用 */
  claimDriver?(instanceId: string, driver: string): Promise<AtlasActionResult>;
}

export function createAtlasGatewayPort(options: AtlasGatewayPortOptions = {}): AtlasGatewayPort {
  const baseUrl = (options.baseUrl ?? DEFAULT_SESSION_HISTORY_BASE_URL).replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl ?? ((input: string, init?: RequestInit) => fetch(input, init));

  const request = async (path: string, init?: RequestInit, root = '/api/atlas'): Promise<unknown> => {
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}${root}${path}`, init);
    } catch (error) {
      throw new Error(`Atlas 服务不可达：${error instanceof Error ? error.message : String(error)}`);
    }
    let body: AtlasResponse;
    try {
      body = await response.json() as AtlasResponse;
    } catch {
      throw new Error(`Atlas 服务返回了不可读响应（HTTP ${response.status}）`);
    }
    if (!response.ok || body.success === false) {
      throw new AtlasRequestError(body.error || `Atlas 操作失败（HTTP ${response.status}）`, body.code);
    }
    return body.data;
  };

  const mutation = async (path: string, init: RequestInit, root = '/api/atlas'): Promise<AtlasActionResult> => {
    try {
      await request(path, init, root);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  };

  return {
    canAddProject: options.selectDirectory !== undefined,
    async read(): Promise<AtlasProjection> {
      const data = await request('', { method: 'GET' });
      if (!isProjection(data)) throw new Error('Atlas 服务返回的投影形状不合法');
      return data;
    },
    async addProject(): Promise<AtlasActionResult> {
      if (!options.selectDirectory) {
        return { ok: false, error: '当前环境没有本机目录选择器' };
      }
      let path: string | null;
      try {
        path = await options.selectDirectory();
      } catch (error) {
        return { ok: false, error: `选择目录失败：${error instanceof Error ? error.message : String(error)}` };
      }
      if (!path) return { ok: false, canceled: true };
      return mutation('/instances', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path }),
      });
    },
    setArchived(instanceId: string, archived: boolean): Promise<AtlasActionResult> {
      return mutation(`/instances/${encodeURIComponent(instanceId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ archived }),
      });
    },
    async moveAgent(unitId: string, targetInstanceId: string | null, force = false): Promise<AtlasMoveActionResult> {
      try {
        await request(`/agents/${encodeURIComponent(unitId)}/move`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ targetInstanceId, force }),
        });
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
          ...(error instanceof AtlasRequestError && error.code === 'confirmation-required'
            ? { requiresConfirmation: true }
            : {}),
        };
      }
    },
    async submitCopilot(prompt: string, confirmationId?: string): Promise<AtlasCopilotSubmitResult> {
      const data = await request('/copilot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, ...(confirmationId ? { confirmationId } : {}) }),
      });
      if (!isCopilotResult(data)) throw new Error('Atlas 副驾返回的结果形状不合法');
      return data;
    },
    async readCopilot(requestId: string): Promise<AtlasCopilotStatusResult> {
      const data = await request(`/copilot/${encodeURIComponent(requestId)}`, { method: 'GET' });
      if (!isCopilotStatus(data)) throw new Error('Atlas 副驾返回的状态形状不合法');
      return data;
    },
    async readDrivers(): Promise<readonly ProjectDriverState[]> {
      const data = await request('', { method: 'GET' }, '/api/drivers');
      if (!Array.isArray(data) || !data.every(isDriverState)) {
        throw new Error('驱动者服务返回的状态形状不合法');
      }
      return data;
    },
    claimDriver(instanceId: string, driver: string): Promise<AtlasActionResult> {
      return mutation(`/${encodeURIComponent(instanceId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ driver }),
      }, '/api/drivers');
    },
  };
}
