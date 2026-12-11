/**
 * 文件职责：MCP HTTP 端点的**可选** Bearer token 门（A34）—— 配置了 token 才拦，没配置 = 这道门不存在。
 * 输入：express 请求（原始字节 + 头）+ 一份端点 token 配置。
 * 输出：放行（next）或 HTTP 401 拒绝（WWW-Authenticate + JSON-RPC error 帧）。
 * 禁止事项：
 *   1. 未配置 token 时改变任何行为 —— 缺省（无 token）必须与"本文件不存在"逐字一致
 *      （OpenClaw 集成与既有端点行为零改动；这也是"可选模式"的验收项）；
 *   2. 把 token 原文写进任何响应 / 日志 / data 字段 —— 凭据只比对、不回显
 *      （回显错凭据等于把"贴错的真密钥"记进日志）；
 *   3. 用非常数时间比较 token —— 逐字节短路比较会随匹配前缀长度泄漏时序；
 *      比较走 SHA-256 摘要 + timingSafeEqual（摘要定长，长度差也泄漏不出去）；
 *   4. 把鉴权拒绝说成协议错误 —— 鉴权发生在**帧被处理之前**（HTTP 资源门），
 *      用 HTTP 401 + WWW-Authenticate 表达（RFC 7235）；帧里的 JSON-RPC error 只是
 *      给 client 的可读信封，不是协议分型（-32000 = 实现自定义 server error 区段）。
 *
 * why 401 而不是"HTTP 200 + JSON-RPC error 帧"：§4.4 的"状态码恒 200"针对的是**协议级失败**
 *   （帧已经进来、server 已经在处理）；鉴权门拦的是**资源访问本身** —— 没过门就不该让调用方
 *   看见协议层在不在。401 是 HTTP 语义里"未通过资源鉴权"的唯一正确表达，也是 MCP 客户端
 *   （Streamable HTTP）已经识别的状态。
 *
 * 配置解析（SecretRef 风格 —— 引擎既有敏感值怎么接，这里就怎么接）：
 *   - 显式入参（组合根 GatewayServiceOptions.mcpAuthToken）优先；
 *   - 环境变量 STRATIX_MCP_TOKEN 后备（systemd LoadCredential 导入的环境同样生效，
 *     见 service/credential-import.ts —— 凭据值只走环境，不落配置文件明文）；
 *   - 两处都没有（或只有空白）⇒ 未配置 ⇒ 不装门。
 */

import { createHash, timingSafeEqual } from 'node:crypto';

import type { NextFunction, Request, RequestHandler, Response } from 'express';

import { jsonRpcError } from '../server';

/** 端点 token 的环境变量后备输入。 */
export const MCP_AUTH_TOKEN_ENV_VAR = 'STRATIX_MCP_TOKEN';
/** 回环豁免开关的环境变量（'1' / 'true'（不分大小写）为开，其余为关）。 */
export const MCP_AUTH_ALLOW_LOOPBACK_ENV_VAR = 'STRATIX_MCP_AUTH_ALLOW_LOOPBACK';
/** 方法豁免名单的环境变量（逗号分隔方法名；空白项丢弃）。 */
export const MCP_AUTH_EXEMPT_METHODS_ENV_VAR = 'STRATIX_MCP_AUTH_EXEMPT_METHODS';

/** 端点鉴权拒绝的 JSON-RPC 错误码（-32000..-32099 是 JSON-RPC 2.0 留给实现自定义的 server error 区段）。 */
export const MCP_AUTH_DENIED_CODE = -32000;

/** 401 响应的 WWW-Authenticate 值（RFC 7235：告诉 client 该用哪种凭据重发）。 */
const WWW_AUTHENTICATE_VALUE = 'Bearer realm="stratix-mcp"';

export interface McpBearerAuthOptions {
  /** 端点 token（判定前先 trim；trim 后为空 = 未配置 = 不装门）。 */
  readonly token: string;
  /**
   * 方法豁免名单（缺省空 = **全部方法都要验**，tools/list 默认**不**豁免 —— 安全保守）。
   * 名单只在「token 校验已失败」时才起作用；且只豁免**单帧请求** —— 批量数组帧与
   * 解析不了的 body 一律不豁免（没法保证批量里没有混入别的受保护方法）。
   */
  readonly exemptMethods?: readonly string[];
  /**
   * 回环豁免开关（缺省 false = 关，保守）。开启后，**没带** Bearer 凭据的回环请求
   * （127.0.0.0/8、::1）放行；带了凭据（哪怕错）仍按 401 —— 显式给错的凭据不豁免。
   */
  readonly allowLoopbackUnauthenticated?: boolean;
}

/** 解析后的端点鉴权配置（resolveMcpAuthConfig 的产物；null = 未配置，不装门）。 */
export interface McpAuthConfig {
  readonly token: string;
  readonly allowLoopbackUnauthenticated: boolean;
  readonly exemptMethods: readonly string[];
}

/** token 配置的来源（显式入参 + 环境变量后备）。 */
export interface McpAuthTokenSources {
  /** 显式入参（组合根注入）；undefined / 空白 = 没走这条路。 */
  readonly explicitToken?: string | null;
  /** 环境变量兜底（缺省 process.env；测试传假环境）。 */
  readonly env?: Record<string, string | undefined>;
}

/** 判定一个 token 配置值是不是「真的配了」（null / 空白串都算没配）。 */
export function isMcpAuthConfigured(token: string | null | undefined): boolean {
  return typeof token === 'string' && token.trim().length > 0;
}

/**
 * 解析端点 token：显式入参优先，环境变量 STRATIX_MCP_TOKEN 后备，都没有 ⇒ null（未配置）。
 * 配置值 trim 掉首尾空白 —— `.env` / 凭据文件里的手滑换行与空格不算值的一部分
 * （与 credential-import 的 stripOneTrailingNewline 同一取向）。
 */
export function resolveMcpAuthToken(sources: McpAuthTokenSources = {}): string | null {
  const env = sources.env ?? process.env;
  for (const candidate of [sources.explicitToken, env[MCP_AUTH_TOKEN_ENV_VAR]]) {
    if (isMcpAuthConfigured(candidate)) {
      return (candidate as string).trim();
    }
  }
  return null;
}

/** 解析布尔开关：'1' / 'true'（不分大小写）为开，其余（含缺省 / 空串）为关 —— 保守取向。 */
function parseBooleanEnv(value: string | undefined): boolean {
  if (typeof value !== 'string') return false;
  const normalized = value.trim().toLowerCase();
  return normalized === '1' || normalized === 'true';
}

/** 解析逗号分隔的方法名单：trim、丢空白项、去重；缺省（没配）= 空名单 = 不豁免。 */
function parseExemptMethodsEnv(value: string | undefined): readonly string[] {
  if (typeof value !== 'string' || value.trim() === '') return [];
  const seen = new Set<string>();
  for (const part of value.split(',')) {
    const method = part.trim();
    if (method.length > 0) seen.add(method);
  }
  return [...seen];
}

/**
 * 组合根用的整份解析：token 没配 ⇒ null（调用方就不装门）；
 * 配了 ⇒ 开关与豁免名单按「显式入参 ?? 环境变量 ?? 缺省保守值」收齐。
 */
export function resolveMcpAuthConfig(
  sources: McpAuthTokenSources & {
    readonly explicitAllowLoopback?: boolean;
    readonly explicitExemptMethods?: readonly string[];
  } = {}
): McpAuthConfig | null {
  const token = resolveMcpAuthToken(sources);
  if (token === null) return null;
  const env = sources.env ?? process.env;
  return {
    token,
    allowLoopbackUnauthenticated:
      sources.explicitAllowLoopback ?? parseBooleanEnv(env[MCP_AUTH_ALLOW_LOOPBACK_ENV_VAR]),
    exemptMethods:
      sources.explicitExemptMethods ?? parseExemptMethodsEnv(env[MCP_AUTH_EXEMPT_METHODS_ENV_VAR]),
  };
}

/**
 * 回环地址判定（只认 req.socket.remoteAddress 的形状，不碰代理头 —— 本数据面不设信任代理）。
 * IPv4 回环（127.0.0.0/8，含 IPv4-mapped 形如 ::ffff:127.0.0.1）与 IPv6 回环（::1）都算；
 * 显式拒绝 unix socket（remoteAddress 为 undefined ⇒ 不是回环，不豁免）。
 */
export function isLoopbackRemoteAddress(address: string | undefined | null): boolean {
  if (typeof address !== 'string' || address.length === 0) return false;
  const normalized = address.startsWith('::ffff:') ? address.slice('::ffff:'.length) : address;
  return normalized === '::1' || normalized.startsWith('127.');
}

/**
 * 从 Authorization 头取 Bearer 凭据（null = 没有 Bearer 形状的凭据）。
 * why scheme 大小写不敏感、凭据原文不 trim：scheme 大小写在 RFC 7235 里就不敏感；
 * 凭据按 RFC 6750 是 scheme 后那段非空白原文 —— 手滑混进空格的凭据就是错的，按 401 报
 * （hint 里指路，不替调用方改凭据）。
 */
export function extractBearerCredential(header: unknown): string | null {
  if (typeof header !== 'string') return null;
  const matched = /^Bearer[ \t]+(.+)$/i.exec(header);
  return matched ? (matched[1] ?? '') : null;
}

/** Authorization 头的形状（只报形状，不报值 —— 凭据值不回显）。 */
type AuthorizationShape = 'missing' | 'malformed' | 'bearer';

function authorizationShapeOf(header: unknown): AuthorizationShape {
  if (typeof header !== 'string' || header.length === 0) return 'missing';
  return extractBearerCredential(header) !== null ? 'bearer' : 'malformed';
}

/** SHA-256 摘要（定长 32 字节）—— 比较走摘要，让逐字节比较不泄漏时序信息。 */
function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/** 常数时间比对两个凭据（先比摘要，长度必然相等；不同长度的原文摘要同长，照样安全）。 */
function credentialMatches(provided: string, expectedDigest: Buffer): boolean {
  const providedDigest = sha256(provided);
  return providedDigest.length === expectedDigest.length && timingSafeEqual(providedDigest, expectedDigest);
}

/** 请求体文本（raw() 给 Buffer；兜底字符串；其它形状当空 —— 豁免判定宁可拒也不猜）。 */
function bodyTextOf(req: Request): string {
  const body: unknown = req.body;
  if (Buffer.isBuffer(body)) return body.toString('utf8');
  if (typeof body === 'string') return body;
  return '';
}

/**
 * 方法豁免判定：只有**单对象帧**且 method 在名单内才豁免。
 * 批量数组帧（哪怕每一帧都是豁免方法）一律不豁免 —— 保守：豁免口子只开给
 * "能一眼看清方法名"的请求；解析失败（畸形 JSON）也不豁免。
 */
function isExemptSingleFrameMethod(bodyText: string, exemptMethods: ReadonlySet<string>): boolean {
  if (exemptMethods.size === 0) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return false;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  const method = (parsed as { method?: unknown }).method;
  return typeof method === 'string' && exemptMethods.has(method);
}

/** 401 的 JSON-RPC 信封（给 client 的可读形状；HTTP 状态与 WWW-Authenticate 才是判定载体）。 */
function authDeniedFrame(received: AuthorizationShape, loopbackExemptAvailable: boolean): unknown {
  const missingCredential = received !== 'bearer';
  return jsonRpcError(null, MCP_AUTH_DENIED_CODE, '端点鉴权失败：缺少或错误的 Bearer 凭据（本端点已开启 token 鉴权）', {
    received_authorization: received,
    hint: missingCredential
      ? '带 Authorization: Bearer <token> 头重发同一帧；token 由部署方配置（GatewayServiceOptions.mcpAuthToken 或环境变量 STRATIX_MCP_TOKEN）'
      : 'Bearer 凭据与本端点配置的 token 不一致：核对 token 是否抄全（别混进首尾空格）、是否用对了部署环境的值',
    ...(loopbackExemptAvailable && missingCredential
      ? { loopback_hint: '本机调用可开启回环豁免（GatewayServiceOptions.mcpAuthAllowLoopback 或 STRATIX_MCP_AUTH_ALLOW_LOOPBACK=1）' }
      : {}),
  });
}

/**
 * 造端点鉴权门（express 中间件）。挂在 raw() 之后、协议分发之前 —— 对**全部方法**生效
 * （POST / GET 一视同仁：没过门连"端点支持哪些方法"都不该看见）。
 * token trim 后为空 = 未配置 = 恒放行（与"没装门"逐字一致）。
 */
export function createMcpBearerAuthGate(options: McpBearerAuthOptions): RequestHandler {
  const token = options.token.trim();
  if (token.length === 0) {
    // 未配置（空 token）＝ 不装门：恒放行，行为与没传这份配置逐字一致。
    return ((_req: Request, _res: Response, next: NextFunction) => {
      next();
    }) as RequestHandler;
  }
  const expectedDigest = sha256(token);
  const exemptMethods = new Set(options.exemptMethods ?? []);
  const loopbackExemptEnabled = options.allowLoopbackUnauthenticated === true;

  return (req: Request, res: Response, next: NextFunction) => {
    const credential = extractBearerCredential(req.headers.authorization);
    const header = req.headers.authorization;

    // ① 带了 Bearer 凭据 —— 必须对（回环也不豁免显式给错的凭据）。
    if (credential !== null) {
      if (credentialMatches(credential, expectedDigest)) {
        next();
        return;
      }
      res.status(401).set('WWW-Authenticate', WWW_AUTHENTICATE_VALUE).json(
        authDeniedFrame('bearer', false)
      );
      return;
    }

    // ② 没带 Bearer 凭据 —— 回环豁免开关开着且来源是回环 ⇒ 放行。
    if (loopbackExemptEnabled && isLoopbackRemoteAddress(req.socket.remoteAddress)) {
      next();
      return;
    }

    // ③ 方法豁免名单 —— 只在 token 校验已失败时才起作用（走对了 token 的请求从不解析 body）。
    if (isExemptSingleFrameMethod(bodyTextOf(req), exemptMethods)) {
      next();
      return;
    }

    // ④ 拒：401 + WWW-Authenticate + JSON-RPC 信封（received 只报形状，不回显凭据）。
    const shape = authorizationShapeOf(header);
    res.status(401).set('WWW-Authenticate', WWW_AUTHENTICATE_VALUE).json(
      authDeniedFrame(shape, loopbackExemptEnabled)
    );
  };
}
