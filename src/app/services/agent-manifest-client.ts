/**
 * 文件职责：**Adapter Manifest 只读 HTTP 客户端**（@since task_217_03_02）——
 *   调 ③a 的 `GET /api/agents/manifests`，把服务侧的 Manifest 清单校验成 HUD 端口的只读投影。
 *
 * 输入：一个基址（service 基址）+ 可注入的 fetch（测试用）。
 * 输出：AgentManifestPort 实现（list 一个方法）。
 *
 * 禁止事项：
 *   1. 在客户端里**造能力事实** —— 能力与证据状态全在服务侧的 Manifest 合同里，
 *      本文件只做形状校验与透传；校验不过就抛错，不"宽容地"补默认值；
 *   2. 把 503（探测未启用）降级成空数组 —— 空数组会被角色屏读成「七家都测了、一条事实都没有」，
 *      与事实相反；503 必须原样抛给屏（屏显示真实原因 + 重试入口）；
 *   3. 缓存到客户端 —— 缓存是**屏内**的事（一屏一份快照，按 kind 查），客户端保持无状态；
 *   4. 在这里跑 CLI / 探测 —— 那是 service 进程启动那一轮的事（agent-detection）。
 *
 * @since task_217_03_02。
 */

import {
  isAgentCapabilityEvidenceStatus,
  type AgentCapabilityClaim,
  type AgentManifestCapabilities,
  type AgentManifestPort,
  type AgentManifestValueField,
  type AgentManifestView,
} from '../../hud/screens/agent-manifest-port';

/** 清单路由路径（挂载点 /api/agents + 路由内 /manifests）。 */
export const AGENT_MANIFESTS_API_PATH = '/api/agents/manifests';

export interface AgentManifestClientOptions {
  /** service 基址（如 http://127.0.0.1:8787）。 */
  readonly baseUrl: string;
  /** 可注入的 fetch（测试用假实现；缺省 = 全局 fetch）。 */
  readonly fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
}

/** 能力组字段名（六项，少一项即形状漂移）。 */
const CAPABILITY_KEYS = [
  'drivability',
  'machineEvents',
  'finalStructuredOutput',
  'session',
  'vision',
  'model',
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 错误信息拼接：把 Error / 未知值都变成一句人读的话。 */
function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 取一条错误文案（服务侧 unavailable 体有 message / error 两种口径）。 */
function errorText(body: unknown, status: number): string {
  if (isRecord(body)) {
    if (typeof body.message === 'string' && body.message.length > 0) return body.message;
    if (typeof body.error === 'string' && body.error.length > 0) return body.error;
  }
  return `HTTP ${status}`;
}

/** 校验一条能力声明：状态必填且在词表内。 */
function readClaim(value: unknown, where: string): AgentCapabilityClaim {
  if (!isRecord(value)) throw new Error(`${where} 不是能力声明对象`);
  if (!isAgentCapabilityEvidenceStatus(value.status)) {
    throw new Error(`${where} 的证据状态不合法：${JSON.stringify(value.status)}`);
  }
  const note = typeof value.note === 'string' ? value.note : undefined;
  const evidence = Array.isArray(value.evidence)
    ? value.evidence.filter((item): item is string => typeof item === 'string')
    : undefined;
  return {
    status: value.status,
    ...(note !== undefined ? { note } : {}),
    ...(evidence !== undefined ? { evidence } : {}),
  };
}

/** 校验一条带值字段：值是字符串或 null（不编值）。 */
function readValueField(value: unknown, where: string): AgentManifestValueField {
  const claim = readClaim(value, where);
  const raw = (value as Record<string, unknown>).value;
  if (raw !== null && raw !== undefined && typeof raw !== 'string') {
    throw new Error(`${where} 的事实值不是字符串或 null`);
  }
  return { ...claim, value: typeof raw === 'string' ? raw : null };
}

/** 校验能力组：六项齐全且各自合法。 */
function readCapabilities(value: unknown, where: string): AgentManifestCapabilities {
  if (!isRecord(value)) throw new Error(`${where} 缺少能力声明组`);
  const read = <K extends (typeof CAPABILITY_KEYS)[number]>(key: K): AgentCapabilityClaim =>
    readClaim(value[key], `${where}.${key}`);
  return {
    drivability: read('drivability'),
    machineEvents: read('machineEvents'),
    finalStructuredOutput: read('finalStructuredOutput'),
    session: read('session'),
    vision: read('vision'),
    model: read('model'),
  };
}

/** 校验一条 Manifest 条目。 */
function readManifest(value: unknown, index: number): AgentManifestView {
  const where = `manifests[${index}]`;
  if (!isRecord(value)) throw new Error(`${where} 不是对象`);
  const kind = value.kind;
  const binary = value.binary;
  const outputMode = value.outputMode;
  if (typeof kind !== 'string' || kind.length === 0) throw new Error(`${where}.kind 缺失或非法`);
  if (typeof binary !== 'string') throw new Error(`${where}.binary 缺失或非法`);
  if (typeof outputMode !== 'string') throw new Error(`${where}.outputMode 缺失或非法`);
  const diagnostics = Array.isArray(value.probeDiagnostics)
    ? value.probeDiagnostics.filter((item): item is string => typeof item === 'string')
    : [];
  return {
    kind,
    binary,
    outputMode,
    launchPath: readValueField(value.launchPath, `${where}.launchPath`),
    installSource: readValueField(value.installSource, `${where}.installSource`),
    version: readValueField(value.version, `${where}.version`),
    auth: readValueField(value.auth, `${where}.auth`),
    probeDiagnostics: diagnostics,
    capabilities: readCapabilities(value.capabilities, `${where}.capabilities`),
  };
}

/**
 * 从响应体里取清单数组。
 * 口径：顶层 `manifests`（③a 路由的实际形状）或信封形状 `data.manifests`（本仓其它只读 API 的通用形状）。
 */
function readManifestArray(body: unknown): readonly unknown[] | null {
  if (isRecord(body) && Array.isArray(body.manifests)) return body.manifests;
  if (isRecord(body) && isRecord(body.data) && Array.isArray(body.data.manifests)) return body.data.manifests;
  return null;
}

/**
 * 造 Agent 能力清单客户端（注入给角色屏的端口实现）。
 *
 * 失败口径：503 / 非 2xx / 响应不是 JSON / 清单形状不合法 / 网络失败 —— **一律抛错**，
 *   错误文案带上真实原因（服务侧的 message 优先），屏据此显示「读取失败 + 重试」，
 *   绝不显示成「无能力」（那是编造）。
 */
export function createAgentManifestClient(options: AgentManifestClientOptions): AgentManifestPort {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl ?? ((input: string, init?: RequestInit) => fetch(input, init));

  return {
    async list(): Promise<readonly AgentManifestView[]> {
      const url = `${baseUrl}${AGENT_MANIFESTS_API_PATH}`;
      let response: Response;
      try {
        response = await fetchImpl(url, { method: 'GET' });
      } catch (error) {
        throw new Error(`读取 Agent 能力清单失败（${describe(error)}）`);
      }
      let body: unknown;
      try {
        body = await response.json() as unknown;
      } catch {
        throw new Error(`读取 Agent 能力清单失败（HTTP ${response.status}，响应不是 JSON）`);
      }
      if (!response.ok) {
        throw new Error(`读取 Agent 能力清单失败：${errorText(body, response.status)}`);
      }
      const raw = readManifestArray(body);
      if (raw === null) {
        throw new Error('读取 Agent 能力清单失败：响应里没有 manifests 数组');
      }
      return raw.map((item, index) => readManifest(item, index));
    },
  };
}

export type AgentManifestClient = ReturnType<typeof createAgentManifestClient>;
