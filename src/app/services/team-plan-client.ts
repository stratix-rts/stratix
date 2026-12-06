import { DEFAULT_SESSION_HISTORY_BASE_URL } from './session-history/session-history';
import type { TeamPlan, TeamPlanCreateInput } from './team-plan';

export type TeamPlanClientErrorCode =
  | 'timeout'
  | 'unavailable'
  | 'not-found'
  | 'rejected'
  | 'invalid-response'
  | 'http-error';

export class TeamPlanClientError extends Error {
  constructor(readonly code: TeamPlanClientErrorCode, message: string) {
    super(message);
    this.name = 'TeamPlanClientError';
  }
}

export interface TeamPlanClientOptions {
  readonly baseUrl?: string;
  readonly fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
  readonly timeoutMs?: number;
}

interface ApiBody {
  readonly success?: unknown;
  readonly error?: unknown;
  readonly data?: unknown;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function validPlan(value: unknown): value is TeamPlan {
  const plan = record(value);
  if (!plan || plan.version !== 1 || plan.status !== 'draft'
    || typeof plan.planId !== 'string' || typeof plan.goal !== 'string'
    || typeof plan.instanceId !== 'string' || !Array.isArray(plan.subtasks)
    || !Array.isArray(plan.creationSteps)) return false;
  return record(plan.lead) !== null && record(plan.implementer) !== null
    && record(plan.reviewer) !== null && record(plan.guardrails) !== null
    && record(plan.stopContract) !== null;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function httpError(status: number, body: ApiBody | null): TeamPlanClientError {
  const detail = typeof body?.error === 'string' && body.error.trim().length > 0
    ? body.error
    : `HTTP ${status}`;
  if (status === 404) {
    return new TeamPlanClientError('not-found',
      'TeamPlan 服务入口不存在（HTTP 404）：请确认 service 已支持 POST /api/team-plans；目标与主控选择已保留');
  }
  if (status === 400) {
    return new TeamPlanClientError('rejected', `TeamPlan 草稿未通过校验：${detail}；目标与主控选择已保留`);
  }
  if (status === 408 || status === 504) {
    return new TeamPlanClientError('timeout', `TeamPlan 生成超时（${detail}）；目标与主控选择已保留，请重试`);
  }
  if (status === 502 || status === 503) {
    return new TeamPlanClientError('unavailable', `TeamPlan 服务暂不可用：${detail}；目标与主控选择已保留，请稍后重试`);
  }
  return new TeamPlanClientError('http-error', `TeamPlan 生成失败（${detail}）；目标与主控选择已保留`);
}

export function createTeamPlanClient(options: TeamPlanClientOptions = {}) {
  const baseUrl = (options.baseUrl ?? DEFAULT_SESSION_HISTORY_BASE_URL).replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl ?? ((input: string, init?: RequestInit) => fetch(input, init));
  const timeoutMs = options.timeoutMs ?? 10_000;

  const request = async (input: TeamPlanCreateInput, signal: AbortSignal): Promise<TeamPlan> => {
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}/api/team-plans`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
        signal,
      });
    } catch (error) {
      if (signal.aborted) throw new TeamPlanClientError('timeout',
        `TeamPlan 生成超时（${timeoutMs}ms）；目标与主控选择已保留，请重试`);
      throw new TeamPlanClientError('unavailable',
        `无法连接 TeamPlan 服务：${describe(error)}；目标与主控选择已保留，请检查 service 后重试`);
    }

    let body: ApiBody | null = null;
    try {
      body = await response.json() as ApiBody;
    } catch {
      if (!response.ok) throw httpError(response.status, null);
      throw new TeamPlanClientError('invalid-response',
        'TeamPlan 服务返回了非 JSON 响应，未生成可预览的草稿；目标与主控选择已保留');
    }
    if (!response.ok || body.success === false) throw httpError(response.status, body);
    if (body.success !== true || !validPlan(body.data)) {
      throw new TeamPlanClientError('invalid-response',
        'TeamPlan 服务回执缺少完整 draft 计划，未使用残缺数据拼装预览；目标与主控选择已保留');
    }
    return body.data;
  };

  return {
    async create(input: TeamPlanCreateInput): Promise<TeamPlan> {
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | null = null;
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new TeamPlanClientError('timeout',
            `TeamPlan 生成超时（${timeoutMs}ms）；目标与主控选择已保留，请重试`));
        }, timeoutMs);
      });
      try {
        return await Promise.race([request(input, controller.signal), timeout]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
  };
}

export type TeamPlanClient = ReturnType<typeof createTeamPlanClient>;
