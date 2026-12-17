/**
 * 文件职责：**dsh 模型端点的配置解析与覆盖层渲染**（@since task_219）—— 纯函数，**零 IO**。
 *
 * ============ 为什么要它（真机事实，父会话 2026-12-07 13:00 实测 dsh 0.2.2-rc.5）============
 * dsh 出厂把默认模型钉在 `deepseek-official:deepseek-flash`（官方 DeepSeek 账号），
 * 没有 DeepSeek 凭据的任务一律 `MISSING_CREDENTIAL` 失败 ⇒ 今天 dsh 角色在 Stratix 里跑不了真实任务。
 * owner 的口径是「模型调用一律优先走 new API（OpenAI 兼容网关）」「凭据不落明文」。
 *
 * dsh 侧的解法是**启动器旗标 `--patch <path>`**（可重复）：在 profile 层之后叠加一层 YAML，
 *   其中 `llm-pi-ai` 插件可以声明一条 pi-ai 不认识的「自声明路由」
 *   （`apiKeyEnv` / `api` / `baseURL` / `models`），
 *   `agent-default-model` 的 `provider` 写路由名即可切默认模型。
 *
 * ============ 凭据模型（安全线）============
 * `apiKeyEnv` 的值是**环境变量名**，不是密钥 —— dsh 运行时从进程环境里解析它的值
 * （headless profile 里 credentials 插件是 disabled 的 ⇒ 环境变量就是全部凭据面）。
 * 本模块因此把「端点配置里出现密钥」当成**配置错误**直接拒（见 parseDshModelEndpoint），
 * 且**任何错误文案都不回显传入的值** —— 错误文案会进日志，日志会进工单。
 *
 * 输入：`STRATIX_DSH_MODEL_ENDPOINT` 的 JSON 串 / 一个已解析的端点。
 * 输出：已校验的端点对象 / 渲染好的覆盖层 YAML 文本 / 运行器取值。
 * 禁止事项：
 *   1. 在这里做文件 IO —— 覆盖层落盘在 dsh-endpoint-patch-node.ts（唯一做 IO 的地方）；
 *   2. 在错误文案里回显传入的值 —— 防密钥进日志；
 *   3. 认识 dsh 的私有旗标以外的东西 —— 本模块只认「端点配置」这一种进程级配置。
 *
 * ============ 凭据引用（@since task_1797532214727_9 · AGENT-COMPAT §8 P1-2）============
 * `apiKeyEnv` 现在接受两种形状：
 *   - **字符串**（旧形状，逐字兼容）：环境变量名 —— 值由 dsh 自己从继承的进程环境解析，
 *     Stratix 既不解析它、也不注入它（**零行为变更**）。
 *   - **SecretRef 对象**（四类：env / file / exec / store）：凭据的**来源**。
 *     `env` 形状与旧字符串形状**逐字等价**（归一成同一个端点）；
 *     `file` / `exec` / `store` 三类由 Stratix 在 spawn 前解析出值，
 *     再**只**注入子进程环境（通道名 = `apiKeyEnv`）—— 值不进 argv、不进日志、不进回执、不进事件。
 *
 * @since task_219
 */

import { parseSecretRef, secretRefTargetEnv, type SecretRef } from '../secretref';

/** 模型端点配置的**环境变量名**（值 = JSON 串）。 */
export const DSH_MODEL_ENDPOINT_ENV_VAR = 'STRATIX_DSH_MODEL_ENDPOINT';

/** 运行器（npx / local）的**环境变量名**（值 = `npx` 或 `local`）。 */
export const DSH_RUNNER_ENV_VAR = 'STRATIX_DSH_RUNNER';

/** 覆盖层文件名（落在覆盖层目录里；`--patch` 指向它）。 */
export const DSH_ENDPOINT_PATCH_FILE = 'model-endpoint.patch.yml';

/**
 * dsh 的运行器。
 * - `npx`（缺省）：`npx -y @deepseek-ai/dsh …` —— 不装也能跑，冷启动慢（本机实测冷启 81 秒）。
 * - `local`：直接跑 PATH 上的 `dsh` —— 装了本地 dsh 时的快路径。
 */
export type DshRunner = 'npx' | 'local';

/**
 * dsh 的 pi-ai **线协议**（只开这三条；大小写敏感，原样进覆盖层）。
 * - `openai-completions`：OpenAI 兼容的 `/chat/completions`（new API 网关走这条）。
 * - `anthropic-messages`：Anthropic Messages API。
 * - `openai-responses`：OpenAI Responses API。
 */
export type DshWireApi = 'openai-completions' | 'anthropic-messages' | 'openai-responses';

/** 一条**自声明路由**的完整描述（覆盖层里 `providers.<provider>` 那一条）。 */
export interface DshModelEndpoint {
  /** 路由名（覆盖层里 providers 的键）：/^[a-z0-9][a-z0-9-]{0,63}$/ */
  readonly provider: string;
  /** 可选展示名：1–80 字符、单行；缺省用 provider。 */
  readonly displayName?: string;
  readonly api: DshWireApi;
  /** http / https 绝对 URL；不许带用户名密码、查询串、片段。 */
  readonly baseURL: string;
  /** 模型 id：/^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,199}$/ */
  readonly model: string;
  /**
   * 凭据**通道**：子进程环境变量名：/^[A-Za-z_][A-Za-z0-9_]{0,127}$/。
   *
   * 逐字兼容：旧形状（字符串）就是「环境变量名」；SecretRef 形状下它是**值送到哪**的通道名
   * （`env` 形状 ⇒ 变量名本身；其余三类 ⇒ 引用里写的 `targetEnv` 或合成名）。
   */
  readonly apiKeyEnv: string;
  /**
   * 凭据**来源**（@since task_1797532214727_9 · AGENT-COMPAT §8 P1-2）。
   *
   * 缺省 = 沿用现状：值由子进程自己从继承的环境解析（Stratix 不解析、不注入）。
   * **只有 `file` / `exec` / `store` 三类会落这个字段** —— 那三类 Stratix 必须在 spawn 前
   * 解析出值，再只注入子进程环境（通道名 = {@link apiKeyEnv}）。
   */
  readonly apiKeySecret?: SecretRef;
  /** 可选正整数；缺省 200000 / 32000。 */
  readonly contextWindow?: number;
  readonly maxTokens?: number;
  /** 可选：写进 compat.maxTokensField（如 max_tokens）；/^[a-z_]{1,40}$/。 */
  readonly maxTokensField?: string;
}

/** 解析结果：要么给出端点，要么给一句**不含传入值**的错误。 */
export type DshModelEndpointParseResult =
  | { readonly ok: true; readonly endpoint: DshModelEndpoint }
  | { readonly ok: false; readonly error: string };

/** 运行器解析结果。 */
export type DshRunnerParseResult =
  | { readonly ok: true; readonly runner: DshRunner }
  | { readonly ok: false; readonly error: string };

// —— 字段正则（注释里的口径就是这里的实现）——
const PROVIDER_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,199}$/;
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const MAX_TOKENS_FIELD_RE = /^[a-z_]{1,40}$/;
const DISPLAY_NAME_MAX = 80;

/** 允许出现在端点配置里的键（出现任何**其它**键 ⇒ 报错并点名那个键）。 */
const ALLOWED_KEYS: ReadonlySet<string> = new Set([
  'provider',
  'displayName',
  'api',
  'baseURL',
  'model',
  'apiKeyEnv',
  'contextWindow',
  'maxTokens',
  'maxTokensField',
]);

/** 线协议枚举（顺序即报错文案里的顺序）。 */
const WIRE_APIS: readonly DshWireApi[] = ['openai-completions', 'anthropic-messages', 'openai-responses'];

/**
 * 把一个键名洗成**可安全进日志**的形状（截断 + 去掉控制字符）。
 * why：未知键的名字本身会进错误文案 ⇒ 不能让它带控制字符 / 超长串撑爆日志行。
 */
function safeKey(key: string): string {
  const cleaned = key.replace(/[^\w.@-]/g, '?');
  return cleaned.length > 40 ? `${cleaned.slice(0, 40)}…` : cleaned;
}

/** 造一条失败结果（错误文案只许含**字段名与规则**，绝不回显传入的值）。 */
function fail(error: string): DshModelEndpointParseResult {
  return { ok: false, error };
}

/**
 * 取一个必填的字符串字段。
 * @returns 缺字段 ⇒ 「缺少必填字段「x」」；类型不对 ⇒ 「字段「x」必须是字符串」。
 */
function requireString(
  record: Record<string, unknown>,
  key: string
): { readonly ok: true; readonly value: string } | { readonly ok: false; readonly error: string } {
  if (!(key in record)) return { ok: false, error: `缺少必填字段「${key}」` };
  const value = record[key];
  if (typeof value !== 'string') return { ok: false, error: `字段「${key}」必须是字符串` };
  return { ok: true, value };
}

/** 取一个可选的正整数字段（缺省 = 不出现在结果里）。 */
function optionalPositiveInteger(
  record: Record<string, unknown>,
  key: string
): { readonly ok: true; readonly value?: number } | { readonly ok: false; readonly error: string } {
  if (!(key in record)) return { ok: true };
  const value = record[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    return { ok: false, error: `字段「${key}」不合法：必须是正整数` };
  }
  return { ok: true, value };
}

/**
 * 解析 `STRATIX_DSH_MODEL_ENDPOINT` 的 JSON 串 ⇒ 端点。
 *
 * 口径：
 *   - 必须是 JSON **对象**；
 *   - 键只许是 {@link DshModelEndpoint} 里的那些；**出现任何未知键 ⇒ 报错并点名那个键**
 *     （例：`未知字段「apiKey」——端点配置里不许放密钥，凭据只写环境变量名 apiKeyEnv`）——
 *     这是安全线：用户手滑把密钥写进 JSON，必须在**配置处**被拒，而不是被写进覆盖层文件；
 *   - **错误文案只许含字段名与规则，绝不回显传入的值**（防密钥进日志）。
 */
export function parseDshModelEndpoint(json: string): DshModelEndpointParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    // why 不带原始异常消息：V8 的 JSON 解析错误**会回显输入片段** ⇒ 可能带密钥进日志。
    return fail('端点配置不是合法 JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return fail('端点配置必须是 JSON 对象');
  }
  const record = parsed as Record<string, unknown>;

  for (const key of Object.keys(record)) {
    if (!ALLOWED_KEYS.has(key)) {
      return fail(
        `未知字段「${safeKey(key)}」——端点配置里不许放密钥，凭据只写环境变量名 apiKeyEnv`
      );
    }
  }

  const provider = requireString(record, 'provider');
  if (!provider.ok) return fail(provider.error);
  if (!PROVIDER_RE.test(provider.value)) {
    return fail('字段「provider」不合法：只许小写字母、数字、连字符；首字符须为字母或数字，长度 ≤64');
  }

  let displayName: string | undefined;
  if ('displayName' in record) {
    const value = record['displayName'];
    if (typeof value !== 'string') return fail('字段「displayName」必须是字符串');
    if (value.length < 1 || value.length > DISPLAY_NAME_MAX || /[\r\n]/.test(value)) {
      return fail(`字段「displayName」不合法：长度 1–${DISPLAY_NAME_MAX} 且须为单行`);
    }
    displayName = value;
  }

  const api = requireString(record, 'api');
  if (!api.ok) return fail(api.error);
  if (!WIRE_APIS.includes(api.value as DshWireApi)) {
    return fail(`字段「api」不合法：只许 ${WIRE_APIS.join(' / ')}`);
  }

  const baseURL = requireString(record, 'baseURL');
  if (!baseURL.ok) return fail(baseURL.error);
  const urlError = checkBaseUrl(baseURL.value);
  if (urlError) return fail(urlError);

  const model = requireString(record, 'model');
  if (!model.ok) return fail(model.error);
  if (!MODEL_RE.test(model.value)) {
    return fail('字段「model」不合法：只许字母、数字与 . _ : / @ -；首字符须为字母或数字，长度 ≤200');
  }

  // —— apiKeyEnv：字符串（旧形状 = 环境变量名）或 SecretRef 对象（env / file / exec / store）——
  //   旧形状**逐字兼容**：字符串仍是「环境变量名」，错误文案也逐字不变。
  //   `env` 形状的 SecretRef 与旧字符串形状**逐字等价**（归一成同一个端点，不落 apiKeySecret）。
  if (!('apiKeyEnv' in record)) return fail('缺少必填字段「apiKeyEnv」');
  const apiKeyEnvRaw = record['apiKeyEnv'];
  let apiKeyEnv: string;
  let apiKeySecret: SecretRef | undefined;
  if (typeof apiKeyEnvRaw === 'string') {
    if (!ENV_NAME_RE.test(apiKeyEnvRaw)) {
      return fail('字段「apiKeyEnv」不合法：必须是环境变量名（字母或下划线开头，只含字母数字下划线，长度 ≤128）');
    }
    apiKeyEnv = apiKeyEnvRaw;
  } else if (typeof apiKeyEnvRaw === 'object' && apiKeyEnvRaw !== null && !Array.isArray(apiKeyEnvRaw)) {
    const parsedRef = parseSecretRef(apiKeyEnvRaw);
    if (!parsedRef.ok) return fail(`字段「apiKeyEnv」不合法：${parsedRef.error.message}`);
    if (parsedRef.ref.kind === 'env') {
      if (!ENV_NAME_RE.test(parsedRef.ref.name)) {
        return fail('字段「apiKeyEnv」不合法：必须是环境变量名（字母或下划线开头，只含字母数字下划线，长度 ≤128）');
      }
      // env 形状 ⇒ 通道名就是变量名；值由子进程自己从继承的环境解析 ⇒ 与旧形状逐字等价。
      apiKeyEnv = parsedRef.ref.name;
    } else {
      // file / exec / store ⇒ 通道名（显式 targetEnv 或合成名）+ 来源引用。
      apiKeyEnv = secretRefTargetEnv(parsedRef.ref);
      apiKeySecret = parsedRef.ref;
    }
  } else {
    return fail('字段「apiKeyEnv」必须是字符串（环境变量名）或 SecretRef 对象（kind = env / file / exec / store）');
  }

  const contextWindow = optionalPositiveInteger(record, 'contextWindow');
  if (!contextWindow.ok) return fail(contextWindow.error);
  const maxTokens = optionalPositiveInteger(record, 'maxTokens');
  if (!maxTokens.ok) return fail(maxTokens.error);

  let maxTokensField: string | undefined;
  if ('maxTokensField' in record) {
    const value = record['maxTokensField'];
    if (typeof value !== 'string') return fail('字段「maxTokensField」必须是字符串');
    if (!MAX_TOKENS_FIELD_RE.test(value)) {
      return fail('字段「maxTokensField」不合法：只许小写字母与下划线，长度 1–40');
    }
    maxTokensField = value;
  }

  return {
    ok: true,
    endpoint: {
      provider: provider.value,
      ...(displayName !== undefined ? { displayName } : {}),
      api: api.value as DshWireApi,
      baseURL: baseURL.value,
      model: model.value,
      apiKeyEnv,
      ...(apiKeySecret !== undefined ? { apiKeySecret } : {}),
      ...(contextWindow.value !== undefined ? { contextWindow: contextWindow.value } : {}),
      ...(maxTokens.value !== undefined ? { maxTokens: maxTokens.value } : {}),
      ...(maxTokensField !== undefined ? { maxTokensField } : {}),
    },
  };
}

/**
 * 校验 baseURL：必须是 http/https 绝对 URL，且**不带**用户名密码、查询串、片段。
 * @returns 合法 ⇒ undefined；不合法 ⇒ 一句规则文案（**不回显传入的值**）。
 */
function checkBaseUrl(value: string): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return '字段「baseURL」不合法：必须是 http/https 绝对 URL，且不许带用户名密码、查询串或片段';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return '字段「baseURL」不合法：必须是 http/https 绝对 URL，且不许带用户名密码、查询串或片段';
  }
  if (url.username !== '' || url.password !== '') {
    return '字段「baseURL」不合法：必须是 http/https 绝对 URL，且不许带用户名密码、查询串或片段';
  }
  if (url.search !== '' || url.hash !== '') {
    return '字段「baseURL」不合法：必须是 http/https 绝对 URL，且不许带用户名密码、查询串或片段';
  }
  return undefined;
}

/**
 * 把端点渲染成 dsh `--patch` 覆盖层的 YAML 文本（**确定性**：同一输入逐字节相同）。
 *
 * 形状照 `plugins/dsh-bridge/llm-example.patch.yml`（仓里现成样例）：两条顶层条目，
 * 顺序固定 —— 先 `llm-pi-ai`（声明自声明路由），再 `agent-default-model`（切默认模型）。
 *
 * 标识符类字段（provider / apiKeyEnv / api / model / maxTokensField）已被正则限死字符集，直接输出；
 * 自由文本（displayName / baseURL / name）一律 `JSON.stringify()` 输出
 * （YAML 1.2 的双引号标量与 JSON 字符串同形 ⇒ 不用自己写 YAML 转义）。
 *
 * **覆盖层里不会出现任何「密钥值」形态的东西** —— 凭据只写变量名 `apiKeyEnv`。
 */
export function renderDshModelEndpointPatch(endpoint: DshModelEndpoint): string {
  const displayName = endpoint.displayName ?? endpoint.provider;
  const modelName = endpoint.displayName ?? endpoint.model;
  const lines: string[] = [
    '# Stratix 生成（task_219）：dsh 模型端点覆盖层。凭据不在这里 —— 只写环境变量名 apiKeyEnv，值由 dsh 运行时从进程环境解析。',
    '- id: llm-pi-ai',
    '  config:',
    '    providers:',
    `      ${endpoint.provider}:`,
    `        displayName: ${JSON.stringify(displayName)}`,
    `        apiKeyEnv: ${endpoint.apiKeyEnv}`,
    `        api: ${endpoint.api}`,
    `        baseURL: ${JSON.stringify(endpoint.baseURL)}`,
  ];
  if (endpoint.maxTokensField !== undefined) {
    lines.push('        compat:');
    lines.push(`          maxTokensField: ${endpoint.maxTokensField}`);
  }
  lines.push(
    '        models:',
    `          - id: ${endpoint.model}`,
    `            name: ${JSON.stringify(modelName)}`,
    `            contextWindow: ${endpoint.contextWindow ?? 200000}`,
    `            maxTokens: ${endpoint.maxTokens ?? 32000}`,
    '            reasoningEfforts: false',
    '',
    '- id: agent-default-model',
    '  config:',
    `    provider: ${endpoint.provider}`,
    `    model: ${endpoint.model}`
  );
  return `${lines.join('\n')}\n`;
}

/**
 * 解析 `STRATIX_DSH_RUNNER`：
 * 缺省 / 空白 ⇒ `npx`；`npx` / `local` ⇒ 原值；其它 ⇒ 失败（错误文案只说规则，不回显取值）。
 */
export function parseDshRunner(value: string | undefined): DshRunnerParseResult {
  if (value === undefined || value.trim().length === 0) return { ok: true, runner: 'npx' };
  const trimmed = value.trim();
  if (trimmed === 'npx') return { ok: true, runner: 'npx' };
  if (trimmed === 'local') return { ok: true, runner: 'local' };
  return { ok: false, error: '运行器取值非法 —— 只许 npx（缺省）或 local' };
}
