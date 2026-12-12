/**
 * task_185/186：任务结果信封 HTTP 客户端 + 自循环专用 halt。
 *
 * 消费 task_182 的批量/单条结果读口、既有 storage 全文输出读口，以及 task_186
 * evaluation/halt 写口；不创建 core 任务、不直接写库，也不在这里保存任务相位。看板需要的展示事实全部由
 * 返回的 TaskResultEnvelope 投影，输出全文只用于卡片展开后的审计视图。
 */

import type { TaskRetryResult } from '../../core/types';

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

  const requestJson = async (url: string, label: string, init: RequestInit): Promise<unknown> => {
    let response: Response;
    try {
      response = await fetchImpl(url, init);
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

  const getJson = async (url: string, label: string): Promise<unknown> =>
    requestJson(url, label, { method: 'GET' });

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

    async continueEvaluation(taskId: string, additionalAttempts: number): Promise<TaskRetryResult> {
      const envelope = await getJson(
        `${baseUrl}/api/tasks/${encodeURIComponent(taskId)}/result`,
        '读取集火确认上下文',
      ) as TaskResultEnvelope;
      const driverId = envelope.evaluation?.driverAction?.driverId;
      if (!driverId) throw new Error('这条任务当前没有可确认的活跃副驾请求');
      const state = await requestJson(
        `${baseUrl}/api/tasks/${encodeURIComponent(taskId)}/evaluation/confirmation`,
        '集火追加尝试',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            driverId,
            decision: 'continue',
            summary: '战场集火：用户确认追加一轮尝试',
            additionalAttempts,
          }),
        },
      ) as {
        readonly taskId: string;
        readonly status: string;
        readonly currentAttempt: number;
        readonly maxAttempts: number;
        readonly confirmations?: readonly unknown[];
      };
      return {
        taskId: state.taskId,
        status: state.status,
        currentAttempt: state.currentAttempt,
        maxAttempts: state.maxAttempts,
        confirmationCount: state.confirmations?.length ?? 0,
      };
    },

    async haltEvaluation(taskId: string): Promise<unknown> {
      return requestJson(
        `${baseUrl}/api/tasks/${encodeURIComponent(taskId)}/evaluation/halt`,
        'halt 自循环',
        { method: 'POST' },
      );
    },
  };
}

export type TaskBoardClient = ReturnType<typeof createTaskBoardClient>;
