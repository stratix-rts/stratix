/**
 * 文件职责：MCP **写面调用方身份门**（mission_1798519797778_147 · caller-guard）——
 *   配置了 `STRATIX_MCP_CALLER` 的部署上，写面工具（`readOnly === false`）要求调用方携带
 *   可归因的身份凭据（`Authorization: Bearer <调用方身份>`，非 `st_` 作用域令牌的凭据）；
 *   缺失 / 不在名单 ⇒ 拒收并提示配置方式；带凭据且通过 ⇒ 调用方身份可落审计。
 *   全部是纯函数；唯一调用点是 server.ts 的 tools/call 分支（与中央 scope guard 并列的第二道门）。
 * 输入：Authorization 头原文 + 工具入参（只为排除 `scope_token` 载体）；一份调用方名单配置
 *   （`resolveMcpWriteCallerConfig`：显式入参优先、环境变量 `STRATIX_MCP_CALLER` 后备）。
 * 输出：调用方身份（或 null）；判定（放行带身份 / 拒收带拒因）；拒绝用的 McpToolError。
 * 禁止事项：
 *   1. 动只读工具 —— 只读路径（匿名也一样）与此前逐字一致（Agent 兼容不回退是本单的验收项）；
 *   2. 把作用域令牌当调用方身份 —— `st_…` 令牌是任务绑定的凭据（SAC A3），不是「谁在调用」；
 *      它走 scope guard 的判定，与本门互不冒充；
 *   3. 未配置时改变任何行为 —— 名单缺省不挂键（context.ts），门整体不存在；这与 A34 端点
 *      token 门同一口径（可选模式：缺省 = 本文件不存在）；
 *   4. 把身份凭据明文写进 message / hint / details —— 文案只说原因与配置方式；
 *      身份只进审计面（缺口账本的 tool 字段后缀，落盘前过 sanitize）；
 *   5. 在这里碰 IO / 认识传输 —— 配置经入参给（env 由调用方传），本文件不读 process.env
 *      也不看 req；stdio 没有 Authorization 头，门在协议层以「调用上下文在不在」分流。
 *
 * why 环境变量而不是逐工具入参：调用方身份是**调用方属性**，不是某件工具的参数 ——
 *   让每件写面工具都长一个 caller 入参等于给 89 份 schema 开 89 个口子（tools/list 广播
 *   也会被污染）；头载体对所有工具通用（stdio 走不了头的调用走旧路径，不受影响）。
 */

import { McpToolError } from './envelope';
import { scopeTokenFromAuthorization, scopeTokenFromCallArgs } from './scope-guard';
import { extractBearerCredential } from './transport/bearer-auth';
import type { McpErrorCode } from './types';

/** 调用方名单的环境变量（与 STRATIX_MCP_TOKEN 同族的 STRATIX_MCP_* 命名）。 */
export const WRITE_CALLER_ENV_VAR = 'STRATIX_MCP_CALLER';

/** 拒绝信封的错误码（附录 A 在册；目录序见 envelope.ts）。 */
export const WRITE_CALLER_MISSING_CODE: McpErrorCode = 'write_caller_required';

/** 受理审计在缺口账本里的 code（账本 code 是自由字符串 —— 'unknown_tool' 先例）。 */
export const WRITE_CALLER_ACCEPTED_GAP_CODE = 'write_call_accepted';

/** 一份调用方名单配置；null = 未配置（门不存在）。 */
export interface McpWriteCallerConfig {
  /** 可接受的调用方身份（原样比对；空名单不是合法配置 —— 等于没配置）。 */
  readonly allowedCallers: ReadonlySet<string>;
  /** 名单来自哪一路（显式入参 / 环境变量）；审计与排障用。 */
  readonly source: 'explicit' | 'env';
}

/**
 * 解析调用方名单配置（SecretRef 风格 —— 与 bearer-auth 的 resolveMcpAuthConfig 同一口径）：
 *   - 显式入参（组合根 options.mcpWriteCallers 的展开形态）优先；
 *   - 环境变量 `STRATIX_MCP_CALLER` 后备（逗号分隔；条目逐个 trim，空条目丢弃）；
 *   - 两处都没有（或解析后一条不剩）⇒ null = 未配置 ⇒ 门不存在。
 */
export function resolveMcpWriteCallerConfig(options: {
  readonly explicitCallers?: readonly string[];
  readonly env?: Record<string, string | undefined>;
}): McpWriteCallerConfig | null {
  const explicit = parseWriteCallerEntries(options.explicitCallers);
  if (explicit.length > 0) {
    return { allowedCallers: new Set(explicit), source: 'explicit' };
  }
  const raw = options.env?.[WRITE_CALLER_ENV_VAR];
  if (typeof raw !== 'string') return null;
  const fromEnv = parseWriteCallerEntries([raw]);
  if (fromEnv.length === 0) return null;
  return { allowedCallers: new Set(fromEnv), source: 'env' };
}

/** 名单条目解析：逗号分隔、逐条 trim、丢空。只认逗号 —— 身份里出现空白属配置错误，不猜。 */
export function parseWriteCallerEntries(entries: readonly string[] | undefined): readonly string[] {
  if (!entries) return [];
  const parsed: string[] = [];
  for (const entry of entries) {
    for (const piece of entry.split(',')) {
      const trimmed = piece.trim();
      if (trimmed.length > 0) parsed.push(trimmed);
    }
  }
  return parsed;
}

/**
 * 解析一次调用的**调用方身份**（区别于 scope guard 的 principal）：
 * - 任一载体带着 `st_…` 作用域令牌 ⇒ null（那是任务凭据，不是调用方身份 —— 禁止事项 2）；
 * - `Authorization: Bearer <凭据>`（非令牌形状）⇒ 凭据原文就是身份（不 trim 尾部空白 ——
 *   与 extractBearerCredential 同一把尺：身份是调用方自报的原文，改写等于替它撒谎）；
 * - 没有头 / 光秃 Bearer / 头里是令牌 ⇒ null = 匿名（写面按「缺身份」拒）。
 * why 排除 scope_token 入参载体：作用域令牌的两个拼写键（`scopeToken` / `scope_token`）
 *   出现在入参里时这次调用已由 scope guard 按任务凭据判定 —— 身份解析不让同一份凭据
 *   在两道门里冒充两种东西。
 */
export function resolveWriteCallerIdentity(
  authorization: string | undefined,
  callArgs: Readonly<Record<string, unknown>> | undefined,
): string | null {
  const scopeToken = scopeTokenFromAuthorization(authorization) ?? scopeTokenFromCallArgs(callArgs);
  if (scopeToken !== null) return null;
  const credential = extractBearerCredential(authorization);
  // 全空白凭据（如 `Bearer   `）不算身份 —— 判空用 trim，身份**值**保留原文（不替调用方改写）。
  return credential !== null && credential.trim().length > 0 ? credential : null;
}

export type WriteCallerVerdict =
  | { readonly ok: true; readonly caller: string }
  | { readonly ok: false; readonly reason: 'missing' | 'unknown' };

/**
 * 判定一次写面调用放不放行：
 * - 没带身份 ⇒ missing（配置方式写进拒绝文案 —— 弱模型据此能自己配好重试）；
 * - 带了但不在名单 ⇒ unknown（宁拒不猜：名单是端点属性，拼错的身份不该悄悄按别人记账）；
 * - 在名单 ⇒ 放行，身份随 verdict 交给调用方落审计。
 */
export function evaluateWriteCaller(
  identity: string | null,
  config: McpWriteCallerConfig,
): WriteCallerVerdict {
  if (identity === null) return { ok: false, reason: 'missing' };
  if (!config.allowedCallers.has(identity)) return { ok: false, reason: 'unknown' };
  return { ok: true, caller: identity };
}

/** 两种拒因的拒绝文案（message 面向人；hint 面向模型给下一步；凭据原文一个字不出现）。 */
export function writeCallerRejection(toolName: string, reason: 'missing' | 'unknown'): McpToolError {
  const hint =
    '带 `Authorization: Bearer <调用方身份>` 头重试；服务端用环境变量 '
    + `${WRITE_CALLER_ENV_VAR}（逗号分隔的调用方名单）配置可接受的身份；只读工具不受影响`;
  if (reason === 'missing') {
    return new McpToolError(WRITE_CALLER_MISSING_CODE, `写面工具「${toolName}」需要调用方身份凭据：这次调用没有携带`, {
      retryable: false,
      hint,
      details: { required_config: WRITE_CALLER_ENV_VAR, tool: toolName },
    });
  }
  return new McpToolError(WRITE_CALLER_MISSING_CODE, `调用方身份不被本端点接受：写面工具「${toolName}」只认 ${WRITE_CALLER_ENV_VAR} 名单内的身份`, {
    retryable: false,
    hint,
    details: { required_config: WRITE_CALLER_ENV_VAR, tool: toolName },
  });
}

/**
 * 受理审计的账本 tool 字段：`工具名::调用方身份`（冒号在账本 IDENT 词表 `[A-Za-z0-9_.:-]` 内，
 * sanitize 不改写；身份过长的截断由账本的 sanitizeGapRejection 统一做，这里不重复造尺）。
 */
export function writeCallAuditToolName(toolName: string, caller: string): string {
  return `${toolName}::${caller}`;
}
