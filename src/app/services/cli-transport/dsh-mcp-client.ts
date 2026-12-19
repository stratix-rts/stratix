/**
 * 文件职责：**dsh MCP client 覆盖层的配置解析与渲染**（@since task_1797613062251_3）—— 纯函数，**零 IO**。
 *
 * ============ 为什么要它（缺口事实）============
 * dsh runner 至今没有任何 MCP 工具面（headless profile 零 MCP 接线）—— worker 只能靠
 *   内置工具干活。而服务端 worker 面（`WORKER_MCP_TOOL_NAMES`，worker.ts）里已经有
 *   `stratix_task_question`（worker 问人）这样的工具，dsh worker 却够不着。
 *
 * dsh 侧的解法是**启动器旗标 `--patch <path>`（可重复）**：在 profile / 既有 patch 层之后
 *   再叠一层 YAML，其中 mcp-clients 插件（`@deepseek-ai/dsh-mcp-client`）的一条条目
 *   声明一个 stdio MCP server（command / args / env / cwd），dsh 运行时把它拉起来，
 *   工具注册成 `mcp__<serverName>__<tool>` 给模型用。
 *
 * ============ 与模型端点覆盖层的关系（同一面旗标、两层各管各的）============
 * `--patch` 可叠加多层：模型端点层（dsh-endpoint.ts 渲染的 model-endpoint.patch.yml）
 *   与本 MCP 层（本模块渲染的 stratix-mcp-client.patch.yml）互不覆盖 ——
 *   adapter 在 argv 上按「端点在前、MCP 在后」各推一段 `--patch`；**都没配 ⇒ argv 与今天逐字节相同**。
 *
 * ============ 裁面口径（安全与可见性）============
 * 本配置**没有**工具白名单字段（dsh-mcp-client 0.3.0-rc.4 无 enabledTools / allowlist）——
 *   worker 看得见哪些 MCP 工具由**服务端**裁决：`WORKER_MCP_TOOL_NAMES`（src/stratix-gateway/mcp/worker.ts）
 *   是唯一权威，本模块不复制、不另设闸。
 * env 的值会写进覆盖层文件（0o644 常规可读）⇒ 文案规则同 dsh-endpoint.ts：**错误绝不回显传入的值**
 *   —— 值可能带凭据，错误文案会进日志、日志会进工单。
 *
 * 输入：`STRATIX_DSH_MCP_CLIENT` 的 JSON 串 / 一个已解析的配置。
 * 输出：已校验的配置对象 / 渲染好的覆盖层 YAML 文本。
 * 禁止事项：
 *   1. 在这里做文件 IO —— 覆盖层落盘在 dsh-mcp-client-patch-node.ts（唯一做 IO 的地方）；
 *   2. 在错误文案里回显传入的值 —— 防凭据进日志；
 *   3. 在这里复制 worker 工具白名单 —— 裁面权威只有 worker.ts 那一份。
 *
 * @since task_1797613062251_3
 */

/** MCP client 配置的**环境变量名**（值 = JSON 串）。 */
export const DSH_MCP_CLIENT_ENV_VAR = 'STRATIX_DSH_MCP_CLIENT';

/** MCP 覆盖层文件名（落在覆盖层目录里；第二段 `--patch` 指向它）。 */
export const DSH_MCP_CLIENT_PATCH_FILE = 'stratix-mcp-client.patch.yml';

/**
 * 解析输出的形状：`command` 可缺省 —— 缺省语义（拿仓内 stdio 入口当命令）由**配置层**
 * （resolveServiceAdapterOptions）补，本模块不猜、不落任何具体路径。
 */
export interface DshMcpClientRawConfig {
  /** server 名（同 {@link DshMcpClientConfig.serverName}）。 */
  readonly serverName: string;
  /** 可执行文件；缺省 = 由配置层补缺省命令。 */
  readonly command?: string;
  /** 追加参数；缺省 = 由配置层补缺省参数。 */
  readonly args?: readonly string[];
  /** 追加环境变量（键 = 环境变量名）；缺省不传。 */
  readonly env?: Readonly<Record<string, string>>;
  /** 子进程工作目录；缺省不传（继承 dsh 进程的 cwd）。 */
  readonly cwd?: string;
}

/**
 * 一条 **stdio MCP server** 的完整描述（dsh-mcp-client cordis 条目的 config 段）——
 * `command` 已被配置层（或调用方）补齐的可渲染形状。
 */
export type DshMcpClientConfig = DshMcpClientRawConfig & {
  /** 可执行文件（stdio transport 的 argv[0]）：单行非空字符串。 */
  readonly command: string;
};

/** 解析结果：空白 ⇒ ok 且不配（config = null，零行为变更）；否则要么给配置，要么给一句**不含传入值**的错误。 */
export type DshMcpClientParseResult =
  | { readonly ok: true; readonly config: DshMcpClientRawConfig | null }
  | { readonly ok: false; readonly error: string };

// —— 字段口径（注释里的规则就是这里的实现）——
const SERVER_NAME_RE = /^[A-Za-z0-9_-]{1,32}$/;
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const COMMAND_MAX = 1024;
const CWD_MAX = 1024;
const ARG_MAX_ENTRIES = 64;
const ARG_MAX_LEN = 4096;
/** 允许出现在配置里的键（出现任何**其它**键 ⇒ 报错并点名那个键）。 */
const ALLOWED_KEYS: ReadonlySet<string> = new Set(['serverName', 'command', 'args', 'env', 'cwd']);
/** 禁出现在 argv / cwd 里的字符（换行会让覆盖层 YAML 与 ps 审计双双失真）。 */
const CONTROL_RE = /[\r\n\u0000]/;

/**
 * 把一个键名洗成**可安全进日志**的形状（截断 + 去掉控制字符）—— 照 dsh-endpoint.ts 的 safeKey。
 */
function safeKey(key: string): string {
  const cleaned = key.replace(/[^\w.@-]/g, '?');
  return cleaned.length > 40 ? `${cleaned.slice(0, 40)}…` : cleaned;
}

/** 造一条失败结果（错误文案只许含**字段名与规则**，绝不回显传入的值）。 */
function fail(error: string): DshMcpClientParseResult {
  return { ok: false, error };
}

/**
 * 解析 `STRATIX_DSH_MCP_CLIENT` 的 JSON 串 ⇒ MCP client 配置。
 *
 * 口径：
 *   - 空白（undefined / 全空白）⇒ ok 且 `config = null` —— **不配就是零行为变更**（argv 逐字节不变）；
 *   - 必须是 JSON **对象**；键只许 {@link DshMcpClientConfig} 里的那些，未知键报错并点名；
 *   - `serverName` / `command` 必填；`args` / `env` / `cwd` 可选；
 *   - **错误文案只许含字段名与规则，绝不回显传入的值**（env 的值可能带凭据）。
 */
export function parseDshMcpClient(json: string | undefined): DshMcpClientParseResult {
  if (json === undefined || json.trim().length === 0) return { ok: true, config: null };

  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    // why 不带原始异常消息：JSON 解析错误会回显输入片段 ⇒ 可能带凭据进日志。
    return fail('MCP client 配置不是合法 JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return fail('MCP client 配置必须是 JSON 对象');
  }
  const record = parsed as Record<string, unknown>;

  for (const key of Object.keys(record)) {
    if (!ALLOWED_KEYS.has(key)) {
      return fail(`未知字段「${safeKey(key)}」——MCP client 配置只认 serverName / command / args / env / cwd`);
    }
  }

  // —— serverName 必填；command 可缺省（缺省语义由配置层补：拿仓内 stdio 入口当命令）——
  const serverName = record['serverName'];
  if (typeof serverName !== 'string' || !SERVER_NAME_RE.test(serverName)) {
    return fail('缺少必填字段「serverName」，或其不合法：只许字母、数字、下划线、连字符，长度 1–32');
  }

  let command: string | undefined;
  if ('command' in record) {
    const raw = record['command'];
    if (typeof raw !== 'string' || raw.length === 0) return fail('字段「command」必须是非空字符串');
    if (raw.length > COMMAND_MAX || CONTROL_RE.test(raw)) {
      return fail(`字段「command」不合法：长度 ≤${COMMAND_MAX} 且须为单行`);
    }
    command = raw;
  }

  let args: string[] | undefined;
  if ('args' in record) {
    const raw = record['args'];
    if (!Array.isArray(raw)) return fail('字段「args」必须是字符串数组');
    if (raw.length > ARG_MAX_ENTRIES) return fail(`字段「args」不合法：条数 ≤${ARG_MAX_ENTRIES}`);
    for (const item of raw) {
      if (typeof item !== 'string' || item.length === 0 || item.length > ARG_MAX_LEN || CONTROL_RE.test(item)) {
        return fail(`字段「args」不合法：每项必须是非空单行字符串，长度 ≤${ARG_MAX_LEN}`);
      }
    }
    args = raw as string[];
  }

  let env: Record<string, string> | undefined;
  if ('env' in record) {
    const raw = record['env'];
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return fail('字段「env」必须是对象（键 = 环境变量名，值 = 字符串）');
    }
    env = {};
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      if (!ENV_NAME_RE.test(key)) {
        return fail('字段「env」不合法：键必须是环境变量名（字母或下划线开头，只含字母数字下划线，长度 ≤128）');
      }
      if (typeof value !== 'string') return fail(`字段「env」的「${safeKey(key)}」必须是字符串`);
      env[key] = value;
    }
  }

  let cwd: string | undefined;
  if ('cwd' in record) {
    const raw = record['cwd'];
    if (typeof raw !== 'string' || raw.length === 0) return fail('字段「cwd」必须是非空字符串');
    if (raw.length > CWD_MAX || CONTROL_RE.test(raw)) {
      return fail(`字段「cwd」不合法：长度 ≤${CWD_MAX} 且须为单行`);
    }
    cwd = raw;
  }

  return {
    ok: true,
    config: {
      serverName,
      command,
      ...(args !== undefined ? { args } : {}),
      ...(env !== undefined ? { env } : {}),
      ...(cwd !== undefined ? { cwd } : {}),
    },
  };
}

/**
 * 把 MCP client 配置渲染成 dsh `--patch` 覆盖层的 YAML 文本（**确定性**：同一输入逐字节相同）。
 *
 * 形状 = mcp-clients 插件的**一条 insert 条目**（`- insert: [ … ]`，与端点层的 `- id: …`
 * 同构 —— patch 文件都是「条目列表」）：id 用 serverName，name 钉住 dsh-mcp-client 包名，
 * config 段只写配了的键（args / env / cwd 缺省就不出现）。
 *
 * 标识符类字段（serverName）已被正则限死字符集，直接输出；
 * 自由文本（command / args / env 的值 / cwd）一律 `JSON.stringify()` 输出
 * （YAML 1.2 的双引号标量与 JSON 字符串同形 ⇒ 不用自己写 YAML 转义）。
 */
export function renderDshMcpClientPatch(config: DshMcpClientConfig): string {
  const lines: string[] = [
    '# Stratix 生成（task_1797613062251_3）：dsh MCP client 覆盖层 —— 给 dsh runner 挂一个 stdio MCP server。',
    '# 工具可见面由服务端裁决（WORKER_MCP_TOOL_NAMES），本文件不设白名单。',
    '- insert:',
    '  - id: ' + config.serverName,
    "    name: '@deepseek-ai/dsh-mcp-client'",
    '    config:',
    `      serverName: ${config.serverName}`,
    '      transport: stdio',
    `      command: ${JSON.stringify(config.command)}`,
  ];
  if (config.args && config.args.length > 0) {
    lines.push('      args:');
    for (const arg of config.args) lines.push(`        - ${JSON.stringify(arg)}`);
  }
  if (config.env && Object.keys(config.env).length > 0) {
    lines.push('      env:');
    for (const [key, value] of Object.entries(config.env)) {
      lines.push(`        ${key}: ${JSON.stringify(value)}`);
    }
  }
  if (config.cwd !== undefined) {
    lines.push(`      cwd: ${JSON.stringify(config.cwd)}`);
  }
  return `${lines.join('\n')}\n`;
}
