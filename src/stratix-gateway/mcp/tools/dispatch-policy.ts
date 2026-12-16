/**
 * 文件职责：调度策略的 MCP 工具面 —— 读当前生效的策略（stratix_dispatch_policy_get）；预览差异、
 *   确认后落盘并记审计（stratix_dispatch_policy_set）。调度代码化设计 DESIGN §6：引擎不内置任何池顺序，
 *   策略是一份配置，副驾与人商量后经这两个工具改它。
 * 输入：工具入参（policy / reason / confirm）+ McpHost 的 dispatchPolicy 端口。
 * 输出：策略快照 / 预览回执（标 policy_preview）/ 落盘回执（标 policy_applied）。
 * 禁止事项：
 *   1. 不带 confirm 就落盘 —— 缺省只校验、只回 diff，策略文件与审计账本都不动；
 *   2. 在这里写校验或落盘逻辑 —— 校验在 core/dispatch-policy，落盘与审计在
 *      app/services/dispatch-policy-service.ts；这里只读入参、翻译错误码，一律走 host.dispatchPolicy；
 *   3. 把策略内容不合规报成 invalid_arguments —— 那是「参数形状不对」的码；内容不合规单列
 *      dispatch_policy_invalid，文案逐字段列出问题（模型据此知道改哪个字段，而不是重发同一份）；
 *   4. 把端口缺失报成「策略是空的」—— 没接服务的进程如实报 internal_error，不回一份默认策略充数；
 *   5. 不问调用方是谁就放行（SAC FIX2 · A2-2）—— 两件都先过「活跃 driver」判定（与 task_assign 同一把尺）：
 *      策略整个部署共用，不是活跃驱动者的读写一律 driver_not_active（身份取「driver 入参 → 端点缺省 driver」；
 *      @since task_1797397222440_6 补入参：端点缺省身份是**端点属性**，外部 agent 复用公共端点时它不是活跃 driver）。
 *
 * @since task_1797397222440_6 **策略写面补 driver 鉴权入参**（真实事故，2026-12-16 真机）：
 *   两件工具此前**没有 driver 入参**，身份只能取端点缺省（公共端点 external:mcp）⇒ 活跃 driver 是
 *   external:xunji 时，父会话（编排者本人）连读带写全被 driver_not_active 挡死
 *   （dispatch-policy.json 的 pools 至今为空，m4new 池归属配不下去）。
 *   现在身份取「driver 入参 → 端点缺省」，形状与 stratix_task_cancel 同一把尺（同一份形状校验
 *   normalizeTaskDriver、同一个 authorizeDriver 判定函数、同一份错误码 driver_not_active）；
 *   **守卫一字未松**：非活跃身份照样 driver_not_active（不可重试），预览与落盘都要过。
 */

import {
  DISPATCH_POLICY_AUDIT_FILE_NAME,
  DISPATCH_POLICY_MAX_REASON_CODE_POINTS,
  DispatchPolicyError,
  type DispatchPolicyService,
} from '../../../app/services/dispatch-policy-service';
import {
  DEFAULT_EXTERNAL_TASK_DRIVER,
  MAX_TASK_DRIVER_LENGTH,
  normalizeTaskDriver,
} from '../../../core/task';
import { optionalBoolean, requireString } from '../args';
import { McpToolError, toToolResult } from '../envelope';
import type { McpHost, ToolSpec } from '../types';

import { authorizeDriver } from './pull';

function dispatchPolicyService(host: McpHost): DispatchPolicyService {
  if (!host.dispatchPolicy) {
    throw new McpToolError('internal_error', '本进程没有调度策略服务（未接 dataDir 的宿主）', {
      hint: '改走与 service 同进程的 HTTP /mcp 端点；这不是「策略是空的」',
    });
  }
  return host.dispatchPolicy;
}

/**
 * 调用方身份（@since task_1797397222440_6）：**入参 driver 优先**，缺省取当前 MCP 端点的缺省身份
 * （公共端点 external:mcp，副驾端点 ui-copilot）。
 *
 * why 要入参：端点缺省身份是**端点属性**，不是**调用方属性** —— 公共端点被外部 agent（父会话）复用时，
 *   缺省身份 external:mcp 不是项目的活跃 driver ⇒ 策略读写面被 driver_not_active 挡死
 *   （2026-12-16 真机事故：活跃 driver 是 external:xunji，父会话配不了池，dispatch-policy.json 的 pools 至今为空）。
 *   形状照 stratix_task_cancel（同一把尺）：driver 入参 → 端点缺省 → 内置缺省 external:mcp。
 * why 显式给的 driver 形状不合规当场拒（invalid_arguments），不静默回落成别人的身份 ——
 *   「我以为我以 xunji 行事、实际记的是 external:mcp」这类误会必须在第一次调用就暴露。
 */
function resolveCallerDriver(args: Readonly<Record<string, unknown>>, host: McpHost): string {
  const explicit = args.driver;
  const raw = explicit === undefined || explicit === null
    ? (host.defaultDriver ?? DEFAULT_EXTERNAL_TASK_DRIVER)
    : explicit;
  if (typeof raw !== 'string') {
    throw new McpToolError('invalid_arguments', '参数 driver 必须是字符串');
  }
  const driver = normalizeTaskDriver(raw);
  if (!driver) {
    throw new McpToolError('invalid_arguments', 'driver 不能含空白或控制字符，且最长 100 字');
  }
  return driver;
}

/** 把服务层的分类错误翻译成 MCP 错误码；其它异常原样抛出（崩溃不冒充业务失败）。 */
function runPolicy<T>(operation: () => T): T {
  try {
    return operation();
  } catch (error) {
    if (!(error instanceof DispatchPolicyError)) throw error;
    if (error.code === 'invalid_policy') {
      throw new McpToolError('dispatch_policy_invalid', error.message);
    }
    if (error.code === 'invalid_meta') {
      throw new McpToolError('invalid_arguments', error.message);
    }
    throw new McpToolError('internal_error', error.message, {
      hint: '读 / 写调度策略文件或审计账本失败：查 service 进程日志确认 dataDir 是否可读写',
    });
  }
}

export const dispatchPolicyGetTool: ToolSpec = {
  name: 'stratix_dispatch_policy_get',
  domain: 'dispatch_policy',
  verb: 'get',
  order: 29.1,
  description: [
    '读取当前生效的调度策略：哪个池先领（priority）、强池留给谁（reserve）、各池怎么分摊（balance / weights）、预算多少（budgets）。',
    '何时用：和人商量池的用法之前先看现状；用 stratix_dispatch_policy_set 改完之后核对落盘的结果。',
    '何时不用：查某个 worker 的能力、并发、归属池不在这里。',
    '边界：只读。回执带 source —— file（落盘的那份）/ default（还没有策略文件，用的是不含任何池的缺省策略）/ degraded（策略文件坏了，降级用的缺省策略，problem 写明哪里不对：这时读到的不是你落盘的那份）。已经认领的任务不受策略变更影响。',
    '在制上限段（missionWip，可选）：回执里的 policy 带这一段时，说明在制（mission WIP）上限被改过 —— stratix_mission_ready / stratix_copilot_status 不传 wip_limit 时就按它算容量；没有这一段 = 沿用缺省上限 2。',
    '鉴权：与 stratix_task_assign 同一把尺 —— 行使身份必须是项目的活跃驱动者，否则 driver_not_active（不可重试；身份取「driver 入参 → 端点的缺省 driver」，都没给按公共端点 external:mcp 算）。',
    '错误：driver_not_active / invalid_arguments / internal_error。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      driver: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_TASK_DRIVER_LENGTH,
        description: '项目活跃驱动者标识；缺省使用当前 MCP 端点身份（公共端点 external:mcp，副驾端点 ui-copilot）。',
      },
    },
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'driver_not_active', 'internal_error'],
  readOnly: true,
  handler: (args, host) => {
    // 先鉴权、后读（零副作用的先拒；SAC FIX2 · A2-2）。
    authorizeDriver(host, resolveCallerDriver(args, host));
    const snapshot = runPolicy(() => dispatchPolicyService(host).get());
    return toToolResult({
      ok: true,
      data: {
        policy: snapshot.policy,
        source: snapshot.source,
        problem: snapshot.problem,
        audit_file: DISPATCH_POLICY_AUDIT_FILE_NAME,
      },
    });
  },
};

export const dispatchPolicySetTool: ToolSpec = {
  name: 'stratix_dispatch_policy_set',
  domain: 'dispatch_policy',
  verb: 'set',
  order: 29.2,
  description: [
    '改调度策略（整份替换）。不带 confirm 只预览，带 confirm 才落盘；落盘的那一次追加一行审计（谁、为什么、改了什么）。',
    '何时用：人和你商量好了池的用法（如「MiniMax 额度恢复了，多用它」）—— 改 weights 或 priority.default；策略是一份配置，调度泵按它派活，改策略不用改代码、不用重启。',
    '何时不用：只想看现在的策略用 stratix_dispatch_policy_get；改某个 worker 的并发或归属池不在这里。',
    '怎么用：先不带 confirm 发一次 —— 只校验并回 diff，回执标 policy_preview，什么都不写；diff 与预期一致后，带上 confirm=true 把同样的 policy 与 reason 再发一次才落盘（回执标 policy_applied）。',
    '边界：policy 是完整的新策略，不是补丁 —— 十一个必填字段都得给，不认识的字段拒绝；引用不存在的池、数字不是正数、priority.default 为空等一律不落盘，文案逐字段说明。previous_source 为 degraded 时 diff 是相对缺省策略算的（策略文件坏了），这次落盘会顺手把它修好。本工具只落盘与记审计，不派活：策略什么时候起作用取决于调度泵，已经认领的任务不受影响。',
    '在制上限段（missionWip，可选）：{"limit": 4, "byInstance": {"wsp_sandbox": 6}} —— limit 是全实例缺省的在制上限（1..100），byInstance 按项目实例 id 逐个覆盖（1..100）。它是调度策略里唯一按实例分列的一段：改它不用改代码、不用重启，stratix_mission_ready / stratix_copilot_status 不传 wip_limit 时就按它算容量（泵侧照旧调工具，不用改）。不写这一段 = 沿用缺省上限 2（现行为不变）；写了就要写全 limit，byInstance 可选。',
    '鉴权：与 stratix_task_assign 同一把尺 —— 行使身份必须是项目的活跃驱动者，否则 driver_not_active（不可重试；预览与落盘都要过；身份取「driver 入参 → 端点的缺省 driver」，审计行的 actor 就是过鉴权的那个身份）。',
    '错误：driver_not_active（当前端点不是项目的活跃驱动者，不可重试）/ invalid_arguments（参数形状不对 / reason 为空或超过 500 码点）/ dispatch_policy_invalid（策略内容不合规）/ internal_error（本进程没有调度策略服务，或写文件、记审计失败 —— 记不上审计时策略文件退回原样）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      policy: {
        type: 'object',
        additionalProperties: true,
        description: '完整的新策略（整份替换，不是补丁）。池名只认小写字母开头，其后小写字母 / 数字 / -（最长 40 位；worker 画像的 pool 要逐字对上它）。必填字段：version / pools / priority / reserve / claimGraceMs / balance / weights / budgets / unmatchedTimeoutMs / respectPoolHint / tierFloor。可选段：fanout（扇出闸）、missionWip（在制上限：{ limit: 1..100, byInstance?: { 项目实例 id: 1..100 } }；不写 = 缺省上限 2）。',
      },
      reason: {
        type: 'string',
        minLength: 1,
        maxLength: DISPATCH_POLICY_MAX_REASON_CODE_POINTS,
        description: '为什么改：一句话，不超过 500 码点，原样进审计账本。',
      },
      confirm: {
        type: 'boolean',
        description: '缺省 false：只校验并回 diff，不落盘。看过预览的 diff 没问题后，带上 confirm=true 把同样的 policy 与 reason 再发一次才落盘。',
      },
      driver: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_TASK_DRIVER_LENGTH,
        description: '项目活跃驱动者标识；缺省使用当前 MCP 端点身份（公共端点 external:mcp，副驾端点 ui-copilot）。',
      },
    },
    required: ['policy', 'reason'],
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'driver_not_active', 'dispatch_policy_invalid', 'internal_error'],
  readOnly: false,
  handler: (args, host) => {
    // 先鉴权、后校验 / 落盘（SAC FIX2 · A2-2）：不是活跃驱动者的端点连预览也不给看 diff。
    // 身份取「入参 driver → 端点缺省」—— 审计行的 actor 与**过鉴权的那个身份**是同一个
    // （@since task_1797397222440_6：留痕要看出是谁写的，不能只记端点）。
    const driver = resolveCallerDriver(args, host);
    authorizeDriver(host, driver);
    const service = dispatchPolicyService(host);
    const confirm = optionalBoolean(args, 'confirm', false);
    const meta = {
      // 审计行记的是过鉴权的那个身份：入参给了 driver 就是它，没给就是端点缺省（公共端点 external:mcp）。
      actor: driver,
      reason: requireString(args, 'reason'),
    };
    const outcome = runPolicy(() => (confirm
      ? service.set(args.policy, meta)
      : service.preview(args.policy, meta)));
    return toToolResult({
      ok: true,
      data: {
        status: confirm ? 'policy_applied' : 'policy_preview',
        diff: outcome.diff,
        previous_source: outcome.previousSource,
        problem: outcome.problem,
        ...(confirm ? { actor: meta.actor, audit_file: DISPATCH_POLICY_AUDIT_FILE_NAME } : {}),
      },
    });
  },
};
