import { DEFAULT_SESSION_HISTORY_BASE_URL } from './session-history/session-history';
import type { TeamPlan, TeamPlanCreateInput } from './team-plan';
import type { TeamPlanExecutionResult } from './team-plan-execution';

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

export interface TeamPlanClientExecuteInput {
  readonly allowedPaths: readonly string[];
}

interface ApiBody {
  readonly success?: unknown;
  readonly error?: unknown;
  readonly data?: unknown;
}

const MAX_TIMER_MS = 2_147_000_000;
const EXECUTE_TIMEOUT_GRACE_MS = 30_000;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function nullableString(value: unknown): boolean {
  return value === null || typeof value === 'string';
}

function stringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

function validPlan(value: unknown): value is TeamPlan {
  const plan = record(value);
  if (!plan || plan.version !== 1 || plan.status !== 'draft'
    || typeof plan.planId !== 'string' || typeof plan.goal !== 'string'
    || typeof plan.instanceId !== 'string' || typeof plan.activeDriver !== 'string'
    || plan.activeDriver.trim().length === 0 || !Array.isArray(plan.subtasks)
    || !Array.isArray(plan.creationSteps)) return false;
  const guardrails = record(plan.guardrails);
  return record(plan.lead) !== null && record(plan.implementer) !== null
    && record(plan.reviewer) !== null && guardrails !== null
    && typeof guardrails.timeoutMs === 'number'
    && Number.isSafeInteger(guardrails.timeoutMs) && guardrails.timeoutMs > 0
    && guardrails.timeoutMs <= MAX_TIMER_MS - EXECUTE_TIMEOUT_GRACE_MS
    && record(plan.stopContract) !== null;
}

function validExecutionResult(
  value: unknown,
  plan: TeamPlan,
  idempotencyKey: string,
): value is TeamPlanExecutionResult {
  const result = record(value);
  if (!result || result.planId !== plan.planId || result.instanceId !== plan.instanceId
    || result.idempotencyKey !== idempotencyKey
    || (result.status !== 'succeeded' && result.status !== 'failed')
    || !Array.isArray(result.steps) || !nullableString(result.parentMissionId)
    || !nullableString(result.taskId) || !nullableString(result.resumeFrom)
    || !nullableString(result.failedStep) || !nullableString(result.failedKey)
    || !nullableString(result.error) || result.journalPersistence !== 'memory-only') return false;
  if (!result.steps.every((step) => {
    const item = record(step);
    return item !== null && typeof item.key === 'string' && typeof item.executed === 'boolean'
      && stringArray(item.entityIds);
  })) return false;
  const children = record(result.childMissionIds);
  if (!children || !Object.values(children).every((id) => typeof id === 'string')) return false;
  if (result.workspace !== null) {
    const workspace = record(result.workspace);
    if (!workspace || typeof workspace.cwd !== 'string' || typeof workspace.branch !== 'string'
      || typeof workspace.baseCommit !== 'string') return false;
  }
  if (result.evaluation !== null) {
    const evaluation = record(result.evaluation);
    if (!evaluation || typeof evaluation.loopId !== 'string' || typeof evaluation.status !== 'string') return false;
  }
  return true;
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

function executeHttpError(status: number, body: ApiBody | null): TeamPlanClientError {
  const detail = typeof body?.error === 'string' && body.error.trim().length > 0
    ? body.error
    : `HTTP ${status}`;
  const preserved = '目标、主控、写范围与草稿已保留';
  if (status === 404) {
    return new TeamPlanClientError('not-found', `TeamPlan execute 入口或草稿不存在：${detail}；${preserved}`);
  }
  if (status === 400) {
    return new TeamPlanClientError('rejected', `TeamPlan 开工被服务端拒绝：${detail}；${preserved}，可用同一幂等键重试`);
  }
  if (status === 408 || status === 504) {
    return new TeamPlanClientError('timeout',
      `TeamPlan execute 超时（${detail}）：结果未知，可用同一幂等键重试；${preserved}`);
  }
  if (status === 502 || status === 503) {
    return new TeamPlanClientError('unavailable',
      `TeamPlan execute 服务暂不可用：${detail}；${preserved}，可用同一幂等键重试`);
  }
  return new TeamPlanClientError('http-error',
    `TeamPlan execute HTTP 失败（${detail}）：结果未知，可用同一幂等键重试；${preserved}`);
}

function createIdempotencyKey(): string {
  const uuid = globalThis.crypto?.randomUUID?.()
    ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  return `team-plan-${uuid}`.slice(0, 128);
}

export function createTeamPlanClient(options: TeamPlanClientOptions = {}) {
  const baseUrl = (options.baseUrl ?? DEFAULT_SESSION_HISTORY_BASE_URL).replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl ?? ((input: string, init?: RequestInit) => fetch(input, init));
  const timeoutMs = options.timeoutMs ?? 10_000;
  const idempotencyKeys = new WeakMap<TeamPlan, string>();

  const requestCreate = async (input: TeamPlanCreateInput, signal: AbortSignal): Promise<TeamPlan> => {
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

  const requestExecute = async (
    plan: TeamPlan,
    allowedPaths: readonly string[],
    idempotencyKey: string,
    signal: AbortSignal,
  ): Promise<TeamPlanExecutionResult> => {
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}/api/team-plans/${encodeURIComponent(plan.planId)}/execute`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          confirmed: true,
          instanceId: plan.instanceId,
          driverId: plan.activeDriver,
          idempotencyKey,
          allowedPaths,
        }),
        signal,
      });
    } catch (error) {
      if (signal.aborted) throw new TeamPlanClientError('timeout',
        'TeamPlan execute 等待超时：结果未知，可用同一幂等键重试；目标、主控、写范围与草稿已保留');
      throw new TeamPlanClientError('unavailable',
        `TeamPlan execute 连接中断（${describe(error)}）：结果未知，可用同一幂等键重试；目标、主控、写范围与草稿已保留`);
    }

    let body: ApiBody | null = null;
    try {
      body = await response.json() as ApiBody;
    } catch {
      if (!response.ok) throw executeHttpError(response.status, null);
      throw new TeamPlanClientError('invalid-response',
        'TeamPlan execute 返回非 JSON：结果未知，可用同一幂等键重试；未用本地数据补造执行回执');
    }
    if (!response.ok || body.success === false) throw executeHttpError(response.status, body);
    if (body.success !== true || !validExecutionResult(body.data, plan, idempotencyKey)) {
      throw new TeamPlanClientError('invalid-response',
        'TeamPlan execute 回执残缺或与 draft/幂等键不一致：未用本地数据补造执行状态，可用同一幂等键重试');
    }
    return body.data;
  };

  const withTimeout = async <T>(
    operation: (signal: AbortSignal) => Promise<T>,
    waitMs: number,
    onTimeout: () => TeamPlanClientError,
  ): Promise<T> => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(onTimeout());
      }, waitMs);
    });
    try {
      return await Promise.race([operation(controller.signal), timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  return {
    async create(input: TeamPlanCreateInput): Promise<TeamPlan> {
      return await withTimeout(
        (signal) => requestCreate(input, signal),
        timeoutMs,
        () => new TeamPlanClientError('timeout',
          `TeamPlan 生成超时（${timeoutMs}ms）；目标与主控选择已保留，请重试`),
      );
    },

    async execute(
      plan: TeamPlan,
      input: TeamPlanClientExecuteInput,
    ): Promise<TeamPlanExecutionResult> {
      if (!validPlan(plan)) {
        throw new TeamPlanClientError('rejected', 'execute 需要服务端返回的完整 draft，不能由调用方伪造副本或 driver');
      }
      if (!Array.isArray(input?.allowedPaths)) {
        throw new TeamPlanClientError('rejected', '写范围 allowedPaths 必填且必须是非空字符串数组');
      }
      const allowedPaths = input.allowedPaths.map((path) => typeof path === 'string' ? path.trim() : '');
      if (allowedPaths.length === 0 || allowedPaths.some((path) => path.length === 0)) {
        throw new TeamPlanClientError('rejected', '写范围 allowedPaths 必填且每行不能为空；不会默认使用 "." 或编造路径');
      }
      let idempotencyKey = idempotencyKeys.get(plan);
      if (!idempotencyKey) {
        idempotencyKey = createIdempotencyKey();
        idempotencyKeys.set(plan, idempotencyKey);
      }
      const waitMs = plan.guardrails.timeoutMs + EXECUTE_TIMEOUT_GRACE_MS;
      return await withTimeout(
        (signal) => requestExecute(plan, allowedPaths, idempotencyKey!, signal),
        waitMs,
        () => new TeamPlanClientError('timeout',
          `TeamPlan execute 等待超过 ${waitMs}ms：结果未知，可用同一幂等键重试；目标、主控、写范围与草稿已保留`),
      );
    },
  };
}

export type TeamPlanClient = ReturnType<typeof createTeamPlanClient>;
