/**
 * 文件职责：MCP 的**中央 scope guard** —— principal 解析（`Authorization` 头 / 工具入参
 *   `scope_token` 两种载体 → 作用域 / legacy）与作用域白名单判定。全部是纯函数；
 *   唯一的调用点是 server.ts 的 tools/call 分支。
 *   背景（SAC A3 · DESIGN §10「隔离与凭据」）：worker 会话只能操作它认领的那一个任务。
 *   认领回执里那枚 `st_…` 作用域令牌每次调用都可以放在 `Authorization: Bearer` 里带过来；
 *   没有头载体能力的 worker（如经嵌入式 exec 起的进程，SAC B05b）可以把它放进工具入参的
 *   `scope_token` 键随每次调用携带 —— 两种载体同一校验、同一口径，头优先于入参。
 *   这里把它解成 principal，再按白名单 + task_id 一致性判定这次调用放不放行。
 * 输入：Authorization 头原文；工具入参（`scope_token` 键）；凭据校验口
 *   （host.taskClaimCredentials）；工具名与入参。
 * 输出：principal（task / legacy / invalid_scope_token）；判定（放行 / 越界，以及越在哪一条）。
 * 禁止事项：
 *   1. 开第二个入口 —— 守门只在 tools/call 一处做，工具内部不再各写一份
 *      （stdio 没有 Authorization 头，恒为 legacy）；
 *   2. 让无效令牌退回 legacy —— `st_` 开头的凭据校验不过就是拒。过期 / 吊销 / 拼写歪了
 *      一旦退回 legacy，等于「令牌一过期，权限反而变大」；
 *   3. 动 legacy 的行为 —— 不带 `st_` 凭据的调用与此前逐字一致（现有测试全绿就是证据）；
 *   4. 碰 IO / 认识传输 —— 校验经传入的端口做，本文件不读文件、不看 req；
 *   5. 把令牌明文写进文案 —— message / hint 只说原因，不回显凭据。
 */

import {
  TASK_SCOPE_TOKEN_PREFIX,
  type TaskClaimCredentialRejection,
  type TaskClaimCredentialService,
} from '../../app/services/task-claim-credential';

import { McpToolError } from './envelope';
import type { McpErrorCode } from './types';

/* ------------------------------------------------------------------ *
 * principal
 * ------------------------------------------------------------------ */

/** 作用域 principal：调用方拿着一枚校验通过的作用域令牌，只能操作 taskId 这一个任务。 */
export interface TaskScopedPrincipal {
  readonly kind: 'task';
  readonly taskId: string;
  readonly workerId: string;
  readonly epoch: number;
}

/** legacy principal：没带作用域令牌的调用 —— 原路径，全权，行为不变。 */
export interface LegacyPrincipal {
  readonly kind: 'legacy';
}

/**
 * 带了 `st_` 作用域令牌但校验不过（格式不对 / 没签发过 / 过期 / 吊销 / 读口不可用）。
 * why 单列一种而不是并回 legacy：它是「想当 task 而当不成」，必须拒 —— 并回 legacy 就是提权。
 */
export interface InvalidScopeTokenPrincipal {
  readonly kind: 'invalid_scope_token';
  readonly reason: TaskClaimCredentialRejection;
  /** 面向人的一句话：为什么这枚令牌不能用（可直接进失败信封的 message）。 */
  readonly message: string;
}

export type McpPrincipal = TaskScopedPrincipal | LegacyPrincipal | InvalidScopeTokenPrincipal;

/**
 * 从 `Authorization` 头里取出作用域令牌；不是作用域令牌的凭据一律回 null（= 走原路径）。
 *
 * 判据偏严：scheme（Bearer / bearer / 别的）之后那段凭据**以 `st_` 开头**就当作作用域令牌，
 * 哪怕它后面跟了别的东西（那会在形状校验里判 malformed 而被拒）。宁可把写歪的头判成
 * 「格式不合法」拒掉，也不让它因为拼写差异悄悄变回全权的 legacy 调用。
 *
 * 前缀比**大小写不敏感**（`ST_` / `St_` / `sT_` 与 `st_` 一视同仁）：这里认的是「长得像作用域令牌」，
 * 不是「与签发格式逐字相同」。凭据口的形状校验仍只认小写 `st_`，所以前缀被改了大小写的令牌
 * （过期 / 已吊销之后被改写的也算）在这里被当作作用域令牌，到校验口判 malformed 拒掉。
 * why 不按大小写敏感地认：那样把前缀改成大写就绕回 legacy 全权 —— 「令牌一过期，改两个字母
 * 权限反而变大」（wave-a 评审 A3-2）。返回的是凭据**原文**（不改大小写）：不替调用方把写歪的
 * 令牌修正成能通过校验的样子。
 */
export function scopeTokenFromAuthorization(authorization: string | undefined): string | null {
  if (typeof authorization !== 'string') return null;
  const trimmed = authorization.trim();
  if (trimmed.length === 0) return null;
  const schemeEnd = trimmed.search(/\s/);
  const credential = schemeEnd === -1 ? trimmed : trimmed.slice(schemeEnd + 1).trim();
  return hasScopeTokenPrefix(credential) ? credential : null;
}

/**
 * 工具入参里承载作用域令牌的键（SAC B05b）：没有头载体能力的 worker 用它随每次调用携带令牌。
 * 与 `Authorization` 头同一校验、同一口径；头里有令牌时入参这份被忽略（头优先）。
 *
 * 两个拼写都认：`scopeToken`（**对外**方言：参数方言层统一成驼峰，tools/list 广播的就是它）
 * 与 `scope_token`（工具实现内部口径）。why 两个都认：守门跑在 schema 门**之前**，
 *   而 schema 门会拒未声明的键 —— 只认一个拼写时，另一个拼写的令牌会被守门当成「没带令牌」
 *   而落到 legacy 全权路径（提权）。认两个拼写不等于「放行下划线拼写」：schema 门只放行
 *   拼写归一层认得的那一套（`scope_token` 是 `scopeToken` 的等价写法，task_1797576437869_4 起照收）。
 */
export const SCOPE_TOKEN_ARG_KEY = 'scope_token';
/** 对外方言拼写（驼峰；tools/list 广播的键名）。 */
export const SCOPE_TOKEN_ARG_KEY_CAMEL = 'scopeToken';

/**
 * 从工具入参里取出作用域令牌（SAC B05b 新增的第二种载体）。
 * - 键不存在 ⇒ null（= 没用这种载体，legacy 判定照旧 —— 与此前逐字一致）；
 * - 键存在且是字符串 ⇒ **原文返回**（garbage / 空串都交给凭据校验口判 malformed 拒 ——
 *   与头载体同一把尺：宁可按「格式不合法」拒，也不让写歪的令牌悄悄变回全权的 legacy）；
 * - 键存在但不是字符串 ⇒ 回空串（同样落进 malformed 拒 —— 宁拒不提权）。
 * 不看前缀：入参这份照抄头载体的「判据偏严」精神 —— 说了要带令牌就按令牌处理。
 */
export function scopeTokenFromCallArgs(args: Readonly<Record<string, unknown>> | undefined): string | null {
  if (!args) return null;
  for (const key of [SCOPE_TOKEN_ARG_KEY_CAMEL, SCOPE_TOKEN_ARG_KEY]) {
    if (!Object.prototype.hasOwnProperty.call(args, key)) continue;
    const value = args[key];
    return typeof value === 'string' ? value : '';
  }
  return null;
}

/** 凭据是否以作用域令牌前缀开头（大小写不敏感）；比前缀短的凭据一律不算。 */
function hasScopeTokenPrefix(credential: string): boolean {
  return credential.slice(0, TASK_SCOPE_TOKEN_PREFIX.length).toLowerCase() === TASK_SCOPE_TOKEN_PREFIX;
}

/**
 * 解析一次调用的 principal。
 * - 两种载体（`Authorization` 头 / 入参 `scope_token`）都没有 `st_` 作用域令牌 ⇒ legacy（原路径）；
 * - 任一载体有且校验通过 ⇒ task（带 taskId / workerId / epoch）；
 * - 任一载体有但校验不过 ⇒ invalid_scope_token：凭据端口没接、校验抛错、格式不对、没签发过、
 *   过期、吊销，全在这里。
 * 头优先于入参（SAC B05b）：头里带了作用域令牌就只看头的；头没有（或头里不是令牌形状的凭据）
 * 才看入参。本函数不抛错：校验口的任何异常都收敛成 invalid_scope_token（校验不了就不放行）。
 */
export function resolveMcpPrincipal(
  authorization: string | undefined,
  credentials: Pick<TaskClaimCredentialService, 'verifyTaskClaimCredential'> | undefined,
  callArgs?: Readonly<Record<string, unknown>>,
): McpPrincipal {
  const token = scopeTokenFromAuthorization(authorization) ?? scopeTokenFromCallArgs(callArgs);
  if (token === null) return { kind: 'legacy' };
  if (!credentials) {
    return {
      kind: 'invalid_scope_token',
      reason: 'unverifiable',
      message: '本进程没有作用域凭据校验口，无法校验这枚作用域令牌；本次按越界处理',
    };
  }
  let verification: ReturnType<TaskClaimCredentialService['verifyTaskClaimCredential']>;
  try {
    verification = credentials.verifyTaskClaimCredential(token);
  } catch {
    return {
      kind: 'invalid_scope_token',
      reason: 'unverifiable',
      message: '作用域凭据校验口异常，无法校验这枚作用域令牌；本次按越界处理',
    };
  }
  if (verification.ok) {
    return {
      kind: 'task',
      taskId: verification.scope.taskId,
      workerId: verification.scope.workerId,
      epoch: verification.scope.epoch,
    };
  }
  return { kind: 'invalid_scope_token', reason: verification.reason, message: verification.message };
}

/* ------------------------------------------------------------------ *
 * 白名单与判定
 * ------------------------------------------------------------------ */

export interface TaskScopeWhitelistEntry {
  readonly name: string;
  /** 按任务寻址的工具：调用必须**显式**带 `task_id` / `taskId`（且等于令牌绑定的任务）。 */
  readonly requiresTaskId: boolean;
  /** 只许 `claim:false`（只看候选、不认领）。 */
  readonly claimMustBeFalse?: boolean;
}

/**
 * 作用域令牌能调的工具（按**名字**判定，不看注册表 —— 名单里的工具此刻可能还没实现）。
 * 白名单里的工具只增不改：要给 worker 开一件新工具，先在这里登记。
 */
export const TASK_SCOPE_WHITELIST: readonly TaskScopeWhitelistEntry[] = [
  { name: 'stratix_task_claim', requiresTaskId: false, claimMustBeFalse: true },
  { name: 'stratix_task_status', requiresTaskId: true },
  { name: 'stratix_task_result', requiresTaskId: true },
  { name: 'stratix_task_heartbeat', requiresTaskId: true },
  { name: 'stratix_task_complete', requiresTaskId: true },
  { name: 'stratix_task_fail', requiresTaskId: true },
  { name: 'stratix_task_question', requiresTaskId: true },
  { name: 'stratix_review_submit', requiresTaskId: true },
  { name: 'stratix_registry', requiresTaskId: false },
  { name: 'stratix_capability_get', requiresTaskId: false },
];

const TASK_SCOPE_WHITELIST_BY_NAME: ReadonlyMap<string, TaskScopeWhitelistEntry> = new Map(
  TASK_SCOPE_WHITELIST.map((entry) => [entry.name, entry] as const),
);

/** 入参里指任务的两个键（与 idempotencyKey / idempotency_key 同款的驼峰 / 下划线双别名）。 */
const TASK_ID_KEYS: readonly string[] = ['task_id', 'taskId'];

/** 越界在哪一条（机器可读；文案另给）。 */
export type TaskScopeViolation =
  | 'token_malformed'
  | 'token_unknown'
  | 'token_expired'
  | 'token_revoked'
  | 'token_unverifiable'
  | 'tool_not_whitelisted'
  | 'claim_must_be_false'
  | 'task_id_mismatch'
  | 'task_id_missing';

export type TaskScopeVerdict =
  | { readonly ok: true }
  | {
      readonly ok: false;
      /** 全部不满足的条目（不止报第一条 —— 一次说全，省得改一条再撞下一条）。 */
      readonly violations: readonly TaskScopeViolation[];
      /** 面向人的一句话：哪几条不满足（进失败信封的 message）。 */
      readonly message: string;
      /** 面向模型的下一步（进失败信封的 hint）。 */
      readonly hint: string;
    };

const TASK_SCOPE_OK: TaskScopeVerdict = { ok: true };

/** 白名单清单的可读写法（进文案）。 */
function whitelistText(): string {
  return TASK_SCOPE_WHITELIST.map((entry) =>
    entry.claimMustBeFalse ? `${entry.name}（仅 claim:false）` : entry.name,
  ).join('、');
}

/** 入参里的**自有**键的值（不从原型链上取；没有这个键 = undefined）。 */
function ownValue(source: Readonly<Record<string, unknown>>, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(source, key) ? source[key] : undefined;
}

/** 入参里出现的任务键（键名 + 值），只认 task_id / taskId 两个拼写。 */
function requestedTaskIds(
  args: Readonly<Record<string, unknown>>,
): Array<{ readonly key: string; readonly value: unknown }> {
  return TASK_ID_KEYS.filter((key) => Object.prototype.hasOwnProperty.call(args, key)).map((key) => ({
    key,
    value: args[key],
  }));
}

/** 入参值的简写（进文案；长文本截断，对象 / 数组只说是个什么）。 */
function briefValue(value: unknown): string {
  if (value === undefined) return '没传';
  if (value === null) return 'null';
  if (typeof value === 'string') return `「${value.length > 60 ? `${value.slice(0, 60)}…` : value}」`;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return Array.isArray(value) ? '一个数组' : '一个对象';
}

const INVALID_TOKEN_HINT =
  '这枚作用域令牌不能再用了：停下当前操作，向编排者报告并等它重新下发令牌；不要拿它继续调用';

/**
 * 判定一次 tools/call 在给定 principal 下放不放行（纯函数）。
 *
 * - legacy：一律放行（原路径）；
 * - invalid_scope_token：一律拒；
 * - task：三条都满足才放行 ——
 *   ① 工具在白名单内（`stratix_task_claim` 另要求显式 `claim:false`）；
 *   ② 入参里出现的 `task_id` / `taskId` 都等于令牌绑定的任务；
 *   ③ 按任务寻址的工具（状态 / 结果 / 心跳 / 交付 / 提问 / 评审裁决）必须显式带 `task_id` ——
 *      handler 的入参里没有 principal，不带 task_id 的调用无从证明它说的是不是这个任务。
 * 放行之后另有一步缺省值补入（applyTaskScopeDefaults，SAC FIX2 · F-04）：结局三件的 `claim_epoch`
 * 没带时用令牌绑定的 epoch 补上。
 */
export function evaluateTaskScope(
  principal: McpPrincipal,
  toolName: string,
  args: Readonly<Record<string, unknown>>,
): TaskScopeVerdict {
  if (principal.kind === 'legacy') return TASK_SCOPE_OK;
  if (principal.kind === 'invalid_scope_token') {
    return {
      ok: false,
      violations: [`token_${principal.reason}`],
      message: principal.message,
      hint: INVALID_TOKEN_HINT,
    };
  }

  const entry = TASK_SCOPE_WHITELIST_BY_NAME.get(toolName);
  const violations: TaskScopeViolation[] = [];
  const details: string[] = [];

  // ① 白名单
  if (!entry) {
    violations.push('tool_not_whitelisted');
    details.push(`工具「${toolName}」不在作用域令牌的白名单内`);
  } else if (entry.claimMustBeFalse && ownValue(args, 'claim') !== false) {
    violations.push('claim_must_be_false');
    details.push(
      `「${entry.name}」只允许 claim:false（只看候选、不认领），本次 claim=${briefValue(ownValue(args, 'claim'))}`,
    );
  }

  // ② task_id 一致性
  const requested = requestedTaskIds(args);
  const offending = requested.filter((item) => item.value !== principal.taskId);
  if (offending.length > 0) {
    violations.push('task_id_mismatch');
    details.push(
      `入参 ${offending.map((item) => `${item.key}=${briefValue(item.value)}`).join('、')}`
        + ` 与令牌绑定的任务「${principal.taskId}」不符`,
    );
  }

  // ③ 按任务寻址的工具必须显式带 task_id
  if (entry?.requiresTaskId && requested.length === 0) {
    violations.push('task_id_missing');
    details.push(`「${toolName}」按任务寻址，入参必须显式带 task_id=「${principal.taskId}」（本次没带）`);
  }

  if (violations.length === 0) return TASK_SCOPE_OK;
  return {
    ok: false,
    violations,
    message: `作用域越界：${details.join('；')}。本令牌绑定任务「${principal.taskId}」`,
    hint:
      `只调用白名单里的工具（${whitelistText()}），task_id 只用「${principal.taskId}」；`
      + '需要白名单外的能力就停下，用 stratix_task_question 向副驾提问',
  };
}

/** 结局三件工具：带作用域令牌调用时，令牌绑定的 epoch 作为缺省 `claim_epoch`（SAC FIX2 · F-04）。 */
const CLAIM_EPOCH_DEFAULT_TOOLS: ReadonlySet<string> = new Set([
  'stratix_task_complete',
  'stratix_task_fail',
  'stratix_task_question',
]);

/**
 * 把 principal 带来的缺省值补进入参（SAC FIX2 · F-04 + mcp-interface-layering-r1）：
 *   ① principal 为 task、工具按任务寻址（白名单里 requiresTaskId 的那些）、入参**没带**任务键
 *      ⇒ 补上令牌绑定的那条任务 id（**能从上下文推导 ⇒ 不再必填**）；
 *   ② principal 为 task、工具是结局三件、入参**没带** `claimEpoch` ⇒ 补上令牌绑定的 epoch
 *      （fencing 必选：认领回执里的 claim_epoch 就是签令牌时的那个）。
 * 入参自己带了 ⇒ 原样交出去（对不对由持有校验判：令牌 epoch 与入参不一致时不会因此放行）。
 * legacy / invalid_scope_token、以及别的工具 ⇒ 入参原样返回（同一个引用，行为逐字不变）。
 * 只做缺省这一件事，不改写调用方给的任何值。
 *
 * why 补的键是**驼峰**（对外方言）：这些入参随后要过 schema 门（执行的是驼峰 schema），
 *   补下划线键会被门当成未知字段拒掉。驼峰键由方言层转回内部键后再进工具实现。
 */
export function applyTaskScopeDefaults(
  principal: McpPrincipal,
  toolName: string,
  args: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  if (principal.kind !== 'task') return args;
  const next: Record<string, unknown> = { ...args };
  let changed = false;

  // ① 按任务寻址的工具：任务键可由上下文推导（令牌绑定的那一条）。
  const entry = TASK_SCOPE_WHITELIST_BY_NAME.get(toolName);
  if (entry?.requiresTaskId && !hasTaskIdArg(args)) {
    next[TASK_ID_ARG_KEY_CAMEL] = principal.taskId;
    changed = true;
  }

  // ② 结局三件：epoch 缺省补令牌绑定的那个。
  if (
    CLAIM_EPOCH_DEFAULT_TOOLS.has(toolName)
    && ownValue(args, 'claimEpoch') === undefined
    && ownValue(args, 'claim_epoch') === undefined
  ) {
    next.claimEpoch = principal.epoch;
    changed = true;
  }

  return changed ? next : args;
}

/** 对外方言的任务键（驼峰；tools/list 广播的键名）。 */
export const TASK_ID_ARG_KEY_CAMEL = 'taskId';

/** 入参里有没有带任务键（两个拼写都认：驼峰 = 对外口径，下划线 = 内部口径）。 */
function hasTaskIdArg(args: Readonly<Record<string, unknown>>): boolean {
  return TASK_ID_KEYS.some((key) => Object.prototype.hasOwnProperty.call(args, key));
}

/** 新错误码 `task_scope_violation`（附录 A；登记在 envelope.ts 的 MCP_ERROR_CATALOG）。 */
export const TASK_SCOPE_VIOLATION_CODE: McpErrorCode = 'task_scope_violation';

/**
 * guard 的调用口：放行回 null，越界回一枚 `McpToolError`（server.ts 捕获后走失败信封 + isError）。
 * why 回 McpToolError 而不是让调用处自己拼信封：文案 / 可重试性 / hint 只在这里定一处。
 */
export function taskScopeRejection(
  principal: McpPrincipal,
  toolName: string,
  args: Readonly<Record<string, unknown>>,
): McpToolError | null {
  const verdict = evaluateTaskScope(principal, toolName, args);
  if (verdict.ok) return null;
  return new McpToolError(TASK_SCOPE_VIOLATION_CODE, verdict.message, {
    retryable: false,
    hint: verdict.hint,
  });
}
