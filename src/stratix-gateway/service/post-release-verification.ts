import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import path from 'path';

export const DEFAULT_REQUIRED_TOOLS = [
  'stratix_task_result',
  'stratix_driver_status',
  'stratix_task_wait',
] as const;

export interface PostReleaseCheck {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

export interface PostReleaseAudit {
  readonly ok: boolean;
  readonly expectedCommit: string;
  readonly observedCommit: string | null;
  readonly serviceStartedAt: number | null;
  /** task_238：health.build.taskEngine 的结构化快照（证据缺失时为 null）。 */
  readonly observedTaskEngineBuild: ObservedTaskEngineBuild | null;
  readonly mcpUrl: string;
  readonly requiredTools: readonly string[];
  readonly observedTools: readonly string[];
  readonly taskId: string;
  readonly taskStatus: string | null;
  readonly checks: readonly PostReleaseCheck[];
  readonly startedAt: string;
  readonly finishedAt: string;
}

export interface ObservedTaskEngineBuild {
  readonly status: string;
  readonly fresh: boolean | null;
  readonly sourceFingerprint: string | null;
  readonly distFingerprint: string | null;
}

export interface PostReleaseVerificationOptions {
  readonly mcpUrl: string;
  readonly expectedCommit: string;
  readonly taskId: string;
  readonly auditFile: string;
  readonly requiredTools?: readonly string[];
  readonly fetchFn?: typeof fetch;
  readonly now?: () => number;
}

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function valueText(value: unknown): string {
  if (value === undefined) return '缺失';
  if (typeof value === 'string') return JSON.stringify(value);
  return JSON.stringify(value) ?? String(value);
}

function normalizeMcpUrl(raw: string): string {
  const url = new URL(raw);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('--mcp-url 只支持 http/https');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('--mcp-url 不得包含凭据、query 或 hash');
  }
  if (!/\/mcp\/?$/.test(url.pathname)) {
    throw new Error('--mcp-url 必须以 /mcp 结尾');
  }
  url.pathname = url.pathname.replace(/\/$/, '');
  return url.toString().replace(/\/$/, '');
}

function healthUrlOf(mcpUrl: string): string {
  const url = new URL(mcpUrl);
  url.pathname = `${url.pathname.slice(0, -'/mcp'.length)}/health`.replace(/^\//, '/');
  return url.toString();
}

async function responseJson(response: Response, label: string): Promise<JsonObject> {
  if (!response.ok) throw new Error(`${label} HTTP ${response.status}`);
  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    throw new Error(`${label} 响应不是合法 JSON：${errorText(error)}`);
  }
  if (!isObject(body)) throw new Error(`${label} 响应顶层必须是 JSON 对象`);
  return body;
}

async function fetchHealth(fetchFn: typeof fetch, mcpUrl: string): Promise<JsonObject> {
  let response: Response;
  try {
    response = await fetchFn(healthUrlOf(mcpUrl));
  } catch (error) {
    throw new Error(`health 网络错误：${errorText(error)}`);
  }
  return responseJson(response, 'health');
}

async function callMcp(
  fetchFn: typeof fetch,
  mcpUrl: string,
  method: 'tools/list' | 'tools/call',
  params?: JsonObject
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchFn(mcpUrl, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) }),
    });
  } catch (error) {
    throw new Error(`${method} 网络错误：${errorText(error)}`);
  }
  const body = await responseJson(response, method);
  if (body.jsonrpc !== '2.0' || body.id !== 1) {
    throw new Error(`${method} 不是匹配的 JSON-RPC 2.0 响应`);
  }
  if (body.error !== undefined) {
    const detail = isObject(body.error)
      ? `${valueText(body.error.code)} ${valueText(body.error.message)}`
      : valueText(body.error);
    throw new Error(`${method} JSON-RPC 错误：${detail}`);
  }
  if (body.result === undefined) throw new Error(`${method} 响应缺少 result`);
  return body.result;
}

function taskResultFromMcp(result: unknown): JsonObject {
  if (!isObject(result)) throw new Error('tools/call result 必须是对象');
  const envelope = result.structuredContent;
  if (!isObject(envelope)) throw new Error('stratix_task_result 缺少 structuredContent 对象');
  if (result.isError === true || envelope.ok !== true) {
    const toolError = isObject(envelope.error) ? envelope.error : null;
    throw new Error(
      `stratix_task_result 返回失败：${valueText(toolError?.code)} ${valueText(toolError?.message)}`
    );
  }
  if (!isObject(envelope.data)) throw new Error('stratix_task_result 的 data 必须是对象');
  return envelope.data;
}

export async function writePostReleaseAudit(
  auditFile: string,
  audit: PostReleaseAudit
): Promise<void> {
  const destination = path.resolve(auditFile);
  const directory = path.dirname(destination);
  await fs.mkdir(directory, { recursive: true });
  const temporary = path.join(
    directory,
    `.${path.basename(destination)}.${process.pid}.${randomUUID()}.tmp`
  );
  try {
    await fs.writeFile(temporary, `${JSON.stringify(audit, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    await fs.rename(temporary, destination);
  } catch (error) {
    await fs.unlink(temporary).catch(() => undefined);
    throw error;
  }
}

export async function runPostReleaseVerification(
  options: PostReleaseVerificationOptions
): Promise<PostReleaseAudit> {
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  if (!fetchFn) throw new Error('当前 Node 运行时不提供 fetch');
  const now = options.now ?? Date.now;
  const startedAt = new Date(now()).toISOString();
  const mcpUrl = normalizeMcpUrl(options.mcpUrl);
  const expectedCommit = options.expectedCommit.toLowerCase();
  const requiredTools = [...new Set(options.requiredTools ?? DEFAULT_REQUIRED_TOOLS)];
  const checks: PostReleaseCheck[] = [];
  const check = (name: string, ok: boolean, detail: string): void => {
    checks.push({ name, ok, detail });
  };

  let health: JsonObject | null = null;
  try {
    health = await fetchHealth(fetchFn, mcpUrl);
    check('health.request', true, 'GET health 成功且响应为 JSON 对象');
  } catch (error) {
    check('health.request', false, errorText(error));
  }

  const rawObservedCommit = health?.commit;
  const observedCommit = typeof rawObservedCommit === 'string' ? rawObservedCommit : null;
  check(
    'health.commit',
    observedCommit === expectedCommit,
    observedCommit === null
      ? `health.commit 缺失或不是字符串（${valueText(rawObservedCommit)}）`
      : `期望 ${expectedCommit}，实际 ${observedCommit}`
  );
  const rawServiceStartedAt = health?.startedAt;
  const serviceStartedAt = typeof rawServiceStartedAt === 'number' && Number.isFinite(rawServiceStartedAt)
    ? rawServiceStartedAt
    : null;
  check(
    'health.startedAt',
    serviceStartedAt !== null,
    serviceStartedAt === null
      ? `health.startedAt 不是有限数字（${valueText(rawServiceStartedAt)}）`
      : `服务启动时间 ${serviceStartedAt}`
  );

  // task_238：构建指纹核实门 —— commit 对但 dist 旧的事故形态由这两条检查永久挡住。
  // fresh!==true（stale / 缺 manifest / 不可读 / 无源码 / 包未定位）一律不通过；
  // 「无法核实」不得冒充 fresh，所以通过条件是严格相等 fresh===true。
  const build = isObject(health?.build) ? health.build : null;
  const taskEngineBuild = isObject(build?.taskEngine) ? build.taskEngine : null;
  const rawTaskEngineStatus = taskEngineBuild?.status;
  const taskEngineStatus = typeof rawTaskEngineStatus === 'string' ? rawTaskEngineStatus : null;
  check(
    'health.build.taskEngine',
    taskEngineStatus !== null,
    taskEngineStatus === null
      ? `health.build.taskEngine 缺失或缺少 status 字段（${valueText(build?.taskEngine)}）`
      : `构建证据在位：status=${taskEngineStatus}`
  );
  const rawTaskEngineFresh = taskEngineBuild?.fresh;
  const rawTaskEngineDetail = taskEngineBuild?.detail;
  const taskEngineDetail = typeof rawTaskEngineDetail === 'string' ? rawTaskEngineDetail : '';
  check(
    'health.build.taskEngine.fresh',
    rawTaskEngineFresh === true,
    rawTaskEngineFresh === true
      ? `task-engine 构建指纹一致：${valueText(taskEngineBuild?.sourceFingerprint ?? null)}`
      : taskEngineStatus === null
        ? 'health.build.taskEngine 缺失，无法核实 task-engine 构建指纹'
        : `task-engine 构建不可通过（status=${taskEngineStatus}，fresh=${valueText(rawTaskEngineFresh)}）：${taskEngineDetail}`
  );
  const observedTaskEngineBuild: ObservedTaskEngineBuild | null = taskEngineStatus === null
    ? null
    : {
        status: taskEngineStatus,
        fresh: typeof rawTaskEngineFresh === 'boolean' ? rawTaskEngineFresh : null,
        sourceFingerprint:
          typeof taskEngineBuild?.sourceFingerprint === 'string' ? taskEngineBuild.sourceFingerprint : null,
        distFingerprint:
          typeof taskEngineBuild?.distFingerprint === 'string' ? taskEngineBuild.distFingerprint : null,
      };

  let observedTools: string[] = [];
  try {
    const result = await callMcp(fetchFn, mcpUrl, 'tools/list');
    if (!isObject(result) || !Array.isArray(result.tools)) {
      throw new Error('tools/list result.tools 必须是数组');
    }
    if (result.tools.some((tool) => !isObject(tool) || typeof tool.name !== 'string')) {
      throw new Error('tools/list 中每个工具都必须含字符串 name');
    }
    observedTools = result.tools.map((tool) => (tool as JsonObject).name as string);
    check('mcp.tools', true, `tools/list 返回 ${observedTools.length} 个工具`);
  } catch (error) {
    check('mcp.tools', false, errorText(error));
  }
  const missingTools = requiredTools.filter((name) => !observedTools.includes(name));
  check(
    'mcp.requiredTools',
    missingTools.length === 0,
    missingTools.length === 0
      ? `必需工具均在线：${requiredTools.join(', ')}`
      : `缺少必需工具：${missingTools.join(', ')}`
  );

  let task: JsonObject | null = null;
  try {
    const result = await callMcp(fetchFn, mcpUrl, 'tools/call', {
      name: 'stratix_task_result',
      arguments: { task_id: options.taskId },
    });
    task = taskResultFromMcp(result);
    check('task.result', true, 'stratix_task_result 返回成功信封和对象 data');
  } catch (error) {
    check('task.result', false, errorText(error));
  }

  const observedTaskId = task?.taskId;
  check(
    'task.identity',
    observedTaskId === options.taskId,
    `期望任务 ${options.taskId}，实际 ${valueText(observedTaskId)}`
  );
  const taskStatus = typeof task?.status === 'string' ? task.status : null;
  check(
    'task.status',
    taskStatus === 'completed',
    `期望 completed，实际 ${valueText(task?.status)}`
  );
  check(
    'task.failureCode',
    task?.failureCode === null,
    `期望 failureCode=null，实际 ${valueText(task?.failureCode)}`
  );

  const workspace = isObject(task?.workspace) ? task.workspace : null;
  const baseCommit = workspace?.baseCommit;
  check(
    'task.baseCommit',
    baseCommit === expectedCommit,
    `期望 workspace.baseCommit=${expectedCommit}，实际 ${valueText(baseCommit)}`
  );

  const g2 = isObject(task?.g2) ? task.g2 : null;
  check(
    'task.g2',
    g2?.status === 'passed',
    `期望 g2.status=passed，实际 ${valueText(g2?.status)}`
  );
  const writeScope = isObject(task?.writeScope) ? task.writeScope : null;
  check(
    'task.writeScope',
    writeScope?.status === 'passed',
    `期望 writeScope.status=passed，实际 ${valueText(writeScope?.status)}`
  );

  const verification = Array.isArray(g2?.verification) ? g2.verification : [];
  check(
    'task.g2.verification',
    verification.length > 0,
    verification.length > 0 ? `共有 ${verification.length} 条验证记录` : 'g2.verification 至少需要一条记录'
  );
  const badExitCodes = verification
    .map((record, index) => ({ record, index }))
    .filter(({ record }) => !isObject(record) || record.exitCode !== 0);
  check(
    'task.g2.verification.exitCode',
    verification.length > 0 && badExitCodes.length === 0,
    verification.length === 0
      ? '没有验证记录，无法核实 exitCode=0'
      : badExitCodes.length === 0
        ? '所有验证 exitCode=0'
        : `非零或缺失 exitCode：${badExitCodes.map(({ record, index }) =>
            `[${index}]=${valueText(isObject(record) ? record.exitCode : record)}`).join(', ')}`
  );
  const timedOut = verification
    .map((record, index) => ({ record, index }))
    .filter(({ record }) => !isObject(record) || record.timedOut !== false);
  check(
    'task.g2.verification.timedOut',
    verification.length > 0 && timedOut.length === 0,
    verification.length === 0
      ? '没有验证记录，无法核实 timedOut=false'
      : timedOut.length === 0
        ? '所有验证 timedOut=false'
        : `超时或缺失 timedOut=false：${timedOut.map(({ index }) => `[${index}]`).join(', ')}`
  );

  const audit: PostReleaseAudit = {
    ok: checks.every((item) => item.ok),
    expectedCommit,
    observedCommit,
    serviceStartedAt,
    observedTaskEngineBuild,
    mcpUrl,
    requiredTools,
    observedTools,
    taskId: options.taskId,
    taskStatus,
    checks,
    startedAt,
    finishedAt: new Date(now()).toISOString(),
  };
  await writePostReleaseAudit(options.auditFile, audit);
  return audit;
}
