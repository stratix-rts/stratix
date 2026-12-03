/**
 * Atlas HUD 端口的生产实现：只读投影与注册表写操作都走同一台 gateway。
 * 本机目录选择由组合根注入（Electron IPC），本模块不 import Electron。
 */

import type { AtlasProjection } from '../../core/project/atlas-projection';
import type { AtlasActionResult, AtlasScreenPort } from '../../hud/screens/atlas-screen';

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
  readonly data?: unknown;
}

function isProjection(value: unknown): value is AtlasProjection {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<AtlasProjection>;
  return typeof candidate.generatedAt === 'number'
    && typeof candidate.activeInstanceCount === 'number'
    && Array.isArray(candidate.instances);
}

export function createAtlasGatewayPort(options: AtlasGatewayPortOptions = {}): AtlasScreenPort {
  const baseUrl = (options.baseUrl ?? DEFAULT_SESSION_HISTORY_BASE_URL).replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl ?? ((input: string, init?: RequestInit) => fetch(input, init));

  const request = async (path: string, init?: RequestInit): Promise<unknown> => {
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}/api/atlas${path}`, init);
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
      throw new Error(body.error || `Atlas 操作失败（HTTP ${response.status}）`);
    }
    return body.data;
  };

  const mutation = async (path: string, init: RequestInit): Promise<AtlasActionResult> => {
    try {
      await request(path, init);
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
  };
}
