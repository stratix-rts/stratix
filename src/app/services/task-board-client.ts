/**
 * task_185 M0：任务结果信封的只读 HTTP 客户端。
 *
 * 只消费 task_182 的批量/单条结果读口，以及既有 storage 全文输出读口；
 * 不创建任务、不写库，也不在这里保存一份任务相位。看板需要的展示事实全部由
 * 返回的 TaskResultEnvelope 投影，输出全文只用于卡片展开后的审计视图。
 */

import { DEFAULT_SESSION_HISTORY_BASE_URL } from './session-history/session-history';
import type {
  TaskResultEnvelope,
  TaskResultListFilter,
  TaskResultListPage,
} from './task-result';

export interface TaskBoardClientOptions {
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
}

interface ApiBody {
  readonly success?: boolean;
  readonly error?: string;
  readonly data?: unknown;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createTaskBoardClient(options: TaskBoardClientOptions = {}) {
  const baseUrl = (options.baseUrl ?? DEFAULT_SESSION_HISTORY_BASE_URL).replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl ?? ((input: string, init?: RequestInit) => fetch(input, init));

  const getJson = async (url: string, label: string): Promise<unknown> => {
    let response: Response;
    try {
      response = await fetchImpl(url, { method: 'GET' });
    } catch (error) {
      throw new Error(`${label}失败（${describe(error)}）`);
    }
    let body: ApiBody;
    try {
      body = await response.json() as ApiBody;
    } catch {
      throw new Error(`${label}失败（HTTP ${response.status}，响应不是 JSON）`);
    }
    if (!response.ok || body.success === false) {
      throw new Error(body.error || `${label}失败（HTTP ${response.status}）`);
    }
    if (body.data === undefined) throw new Error(`${label}返回了空数据`);
    return body.data;
  };

  return {
    async list(
      view: TaskResultListFilter['view'],
      cursor?: string,
      limit = 100,
    ): Promise<TaskResultListPage> {
      const url = new URL(`${baseUrl}/api/tasks`);
      url.searchParams.set('view', view);
      url.searchParams.set('limit', String(limit));
      if (cursor) url.searchParams.set('cursor', cursor);
      return await getJson(url.toString(), '读取任务批量视图') as TaskResultListPage;
    },

    async get(taskId: string): Promise<TaskResultEnvelope> {
      return await getJson(
        `${baseUrl}/api/tasks/${encodeURIComponent(taskId)}/result`,
        '读取任务结果信封',
      ) as TaskResultEnvelope;
    },

    async readOutput(taskId: string): Promise<string | null> {
      const data = await getJson(
        `${baseUrl}/api/storage/tasks/${encodeURIComponent(taskId)}/output`,
        '读取任务原始输出',
      ) as { readonly output?: unknown };
      if (data.output !== null && typeof data.output !== 'string') {
        throw new Error('读取任务原始输出返回了非法内容');
      }
      return data.output;
    },
  };
}

export type TaskBoardClient = ReturnType<typeof createTaskBoardClient>;
