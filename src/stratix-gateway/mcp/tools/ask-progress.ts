/**
 * 文件职责：`stratix_task_ask_progress`（标准问进度）—— 父会话对**活体 / 死体**任务问一句
 *   「现在干到哪了」的**统一动作**：按执行体能力分派到不同支路，把结果连同**分派留证**
 *   （capability 判定 + 走的哪条支路）一起回执。
 *   依据：reports/design/executor-capability-matrix.md §2.2（session_tail schema v1）
 *         与 §2.3（分派伪码）；任务：mission_1798252243929_3。
 * 输入：task_id（必填）、by（发起方 driver 标识；投喂支路必填）。
 * 输出：一条回执（任务相位 / 执行体 / 能力判定 / 分派支路 / 尾部或输出尾部）。
 * 禁止事项：
 *   1. 在工具侧另写一套分派规则 —— 规则在 core/session/executor-capabilities.ts
 *      （planAskProgress），工具只**执行**分派结果（规则与执行分家 ⇒ 规则能被单测钉住）；
 *   2. 自己抄一份能力表 —— 能力枚举是**单源模块**（core/session/executor-capabilities.ts）；
 *   3. 在工具侧读执行体的存储 —— 读执行体存储是 app 层捕获器的活；本工具读的是
 *      **已落库的 session_tail 事件**（读口在 core/session/session-tail.ts）；
 *   4. 编造尾部 —— 读不到就说读不到（content_source 如实标 output_tail / none）。
 *
 * ============ 四条支路（抄矩阵 §2.3）============
 *   ① steer    —— 活体 + canSteer=yes：经**既有 steer 通道**投喂「报告当前进度（不中断主轮）」；
 *   ② read_tail—— 活体 + 不能旁投：只读尾部，**不打扰**；
 *   ③ autopsy  —— 死体（completed / failed / cancelled）：验尸读尾（与活体同一 schema）；
 *   ④ fallback —— 其余相位（queued / awaiting_approval）或读不到尾部：回既有 output_tail。
 */

import {
  planAskProgress,
  resolveExecutorCapabilities,
  type AskProgressBranch,
} from '../../../core/session/executor-capabilities';
import { pickLatestSessionTail, type SessionTailPayload } from '../../../core/session/session-tail';
import { MAX_TASK_DRIVER_LENGTH, normalizeTaskDriver } from '../../../core/task';
import { optionalString, requireString } from '../args';
import { McpToolError, toToolResult } from '../envelope';
import type { McpHost, ToolSpec } from '../types';

/**
 * 投喂给执行体的指令正文（steer 通道的那一条）。
 *
 * why 固定成一句话：这是**标准问进度动作**的一部分（各执行体收到的是同一句）——
 *   措辞散在各执行体 adapter 里 = 六份说法，模型收到的行为不可预期。
 */
export const ASK_PROGRESS_INSTRUCTION = '报告当前进度（不中断主轮）：说清已完成、正在做、下一步三件事，不要重开计划。';

/** 读会话事件时取的一段长度（条）。有界：只为捞最新一条尾部 + 最新一条输出尾部。 */
const TAIL_EVENT_SCAN_LIMIT = 200;

/** 会话列表回退扫描的页大小（条）—— 只有 ref_id 直查落空时才翻这一页。 */
const SESSION_PAGE_LIMIT = 100;

/** 参数契约（一次列全：照它改一轮就能对，不用试错）。 */
const ASK_PROGRESS_ARGUMENT_CONTRACT =
  '本工具参数契约：必填 task_id。' +
  'by 可选 —— 只在分派到「投喂」支路（活体 + 该执行体支持旁支提问）时必填（driver 标识，' +
  `不含空白与控制字符，最长 ${MAX_TASK_DRIVER_LENGTH} 字，如 external:mcp）。` +
  '只读支路（只读尾 / 验尸 / 兜底）不需要 by。';

export const taskAskProgressTool: ToolSpec = {
  name: 'stratix_task_ask_progress',
  domain: 'task',
  verb: 'ask_progress',
  // 位次紧跟 task 家族的末位（reject 4.3 之后）—— 问进度是 task 域的读/写混合动作。
  order: 4.4,
  argumentContract: ASK_PROGRESS_ARGUMENT_CONTRACT,
  description: [
    '问一条任务「现在干到哪了」—— 活体问进度、死后验尸，**一个动作**覆盖两种情形。',
    '何时用：任务在跑但迟迟没产出，想知道它卡在哪；任务死了想知道死在哪（配额？工具？上下文？）；',
    '想在不打断任务的前提下看它自己的会话尾部。',
    '何时不用：只想看任务状态与产出摘要 —— 用 stratix_task_status；要看整条会话事件流 —— 用 stratix_session_get；',
    '要**追加**一条新指令（不是问进度）—— 用 stratix_task_steer；要停一条任务 —— 用 stratix_task_cancel。',
    '分派按执行体能力自动走四条支路之一，回执里带**能力判定与支路**（留证）：',
    '活体 + 支持旁支提问（kimi / openclaw / opencode）⇒ 投喂「报告当前进度（不中断主轮）」；',
    '活体 + 不支持（claude-code / dsh / minimax 通道面）⇒ 只读尾部，**不打扰**；',
    '死体（completed / failed / cancelled）⇒ 验尸读尾（与活体同一 schema）；',
    '其余相位（queued / awaiting_approval）或读不到尾部 ⇒ 回既有 output_tail（stdout 尾部）。',
    '尾部是什么：执行体**自己会话存储**的尾部（jsonl / sqlite），不是 stdout ——',
    '配额耗尽这类真因只写在会话里，stdout 一字不提。',
    '边界：读口缺席（读不到会话）时如实报「没有尾部」，不编；',
    '投喂支路走**既有 steer 通道**（该通道的语义是「中止当前那一轮 + 按新指令再跑一轮」——',
    '各执行体真正的旁支注入口（pending_inputs / session_inbox / btw）是它们自己存储面的事，本工具先经既有通道）；',
    '投喂需要 by 标识发起方（driver）且要求当前副本的活跃 driver；',
    '错误：task_not_found（任务不在本进程状态里）/ invalid_arguments（by 缺失或含空白控制字符）/',
    'task_not_steerable（投喂支路被拒：没在跑 / 已终态 / 上一条追加还没被接手）/ driver_not_active / internal_error。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      task_id: {
        type: 'string',
        minLength: 1,
        description: '任务 id（派单回执里给的那个）。',
      },
      by: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_TASK_DRIVER_LENGTH,
        description:
          '发起方 driver 标识（= 发起方 driver，会写进审计）；不含空白与控制字符，最长 100 字（如 external:mcp）。只在投喂支路必填。',
      },
    },
    required: ['task_id'],
    additionalProperties: false,
  },
  errors: [
    'task_not_found',
    'task_not_steerable',
    'driver_not_active',
    'invalid_arguments',
    'internal_error',
  ],
  // 投喂支路会动任务（经 steer 通道）⇒ 不是只读工具。
  readOnly: false,
  handler: async (args, host) => {
    const taskId = requireString(args, 'task_id');
    const rawBy = optionalString(args, 'by');

    // ① 任务存在性：本进程的世界态是权威（库里那条可能已被 GC）。
    const state = host.getWorldState();
    const task = (state.tasks ?? []).find((item) => item.id === taskId);
    if (!task) {
      throw new McpToolError('task_not_found', `任务「${taskId}」不存在`, {
        hint: '用 stratix_world_snapshot 确认任务 id',
      });
    }

    // ② 执行体 = 承接这条任务的角色的 agentKind（谁在跑这条任务 ⇒ 谁的能力表适用）。
    const character = (state.characters ?? []).find((item) => item.id === task.characterId);
    const executor = character?.agentKind ?? null;
    const resolution = resolveExecutorCapabilities(executor);

    // ③ 分派计划（规则在 core，工具只执行）。
    const branch = planAskProgress(task.status, resolution.capabilities);

    // ④ 读尾部：session_tail 事件（执行体自己的会话尾部）+ 兜底的 output_tail（stdout 尾部）。
    const reader = host.readSessions;
    const sessionId = findTaskSessionId(reader, taskId);
    const events = sessionId
      ? reader!.readSessionEvents(sessionId, { limit: TAIL_EVENT_SCAN_LIMIT })
      : [];
    const latestTail = pickLatestSessionTail(events);
    const outputTail = latestOutputTail(events);

    // ⑤ 投喂支路：经**既有 steer 通道**投「报告当前进度（不中断主轮）」。
    let steer: Record<string, unknown> | null = null;
    if (branch === 'steer') {
      steer = await injectProgressRequest(host, taskId, rawBy);
    }

    // ⑥ 内容来源：尾部优先；没有尾部 ⇒ 兜底既有 output_tail；都没有 ⇒ 如实说没有。
    const contentSource: 'session_tail' | 'output_tail' | 'none' = latestTail
      ? 'session_tail'
      : outputTail !== null
        ? 'output_tail'
        : 'none';
    const effectiveBranch: AskProgressBranch =
      branch === 'read_tail' || branch === 'autopsy'
        ? contentSource === 'session_tail'
          ? branch
          : 'fallback'
        : branch;

    return toToolResult({
      ok: true,
      data: {
        task_id: task.id,
        task_status: task.status,
        // 执行体标识（认不得时 null —— null 与「认得但不能旁投」是两件事）。
        executor: resolution.executor,
        // 能力判定（留证：这次为什么走这条支路）。
        capability: {
          can_steer: resolution.capabilities.canSteer,
          can_read_session: resolution.capabilities.canReadSession,
          can_probe: resolution.capabilities.canProbe,
          known: resolution.known,
        },
        // 实际走的支路（留证）。
        branch: effectiveBranch,
        content_source: contentSource,
        session_id: sessionId,
        // 执行体自己的会话尾部（session_tail 事件；没有 ⇒ null，如实当「没有」）。
        session_tail: latestTail ? projectSessionTail(latestTail.payload) : null,
        // stdout 尾部（既有 output_tail 事件；兜底来源）。
        output_tail: outputTail,
        // 投喂支路的受理回执（其余支路恒为 null）。
        steer,
        // 查法引导：任务状态随时可查；尾部要看原文用 session_get。
        poll: {
          tool: 'stratix_task_status',
          args: { task_id: task.id },
        },
        next:
          sessionId === null
            ? {
                tool: 'stratix_session_list',
                args: { kind: 'task_run' },
                hint: '这条任务还没有会话记录（没开工或已被回收）—— 列一遍会话确认',
              }
            : {
                tool: 'stratix_session_get',
                args: { session_id: sessionId },
                hint: '拉这条会话的事件流看尾部原文',
              },
      },
    });
  },
};

/** session_tail 载荷 → 工具返回形状（snake_case；与其它 task 域工具同一口径）。 */
function projectSessionTail(payload: SessionTailPayload): Record<string, unknown> {
  return {
    executor: payload.executor,
    executor_session_ref: payload.executorSessionRef,
    tail: payload.tail,
    tail_count: payload.tailCount,
    source_time: payload.sourceTime,
    truncated: payload.truncated,
  };
}

/**
 * 定位这条任务的会话（task_run 会话的 refId = taskId）。
 *
 * why 先直查后翻页：ref_id 直查是一次有界查询；列表读口按创建时间倒序分页 ——
 *   一条跑完很久的任务的会话早被翻到后面几页，靠翻页找它是 O(页数) 的扫。
 * why 直查落空还要翻一页：读口实现可能不支持 ref_id 直查（可选方法）—— 回退一层，
 *   找得到就用，找不到就如实说「没有会话」。
 * @since task_1798466215231_11（S3 T2）：从私有改 export —— `task.log`（tools/task-s3-t2.ts）复用同一条会话定位。
 */
export function findTaskSessionId(
  reader: McpHost['readSessions'],
  taskId: string
): string | null {
  if (!reader) return null;
  try {
    const direct = reader.findSessionByRefId?.(taskId, 'task_run') ?? null;
    if (direct) return direct.id;
    const page = reader.readSessions({ kind: 'task_run', limit: SESSION_PAGE_LIMIT, offset: 0 });
    return page.items.find((item) => item.refId === taskId)?.id ?? null;
  } catch {
    // 读口抛错 = 本进程读不到会话（如库未初始化）—— 如实当「没有会话」，不把异常带给调用方。
    return null;
  }
}

/** 最新一条 output_tail 事件的正文（没有 ⇒ null）。 */
function latestOutputTail(events: readonly { readonly type: string; readonly payload: unknown }[]): string | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!;
    if (event.type !== 'output_tail') continue;
    const payload = event.payload;
    if (!payload || typeof payload !== 'object') continue;
    const text = (payload as Record<string, unknown>)['text'];
    if (typeof text === 'string') return text;
  }
  return null;
}

/**
 * 投喂支路：经既有 steer 通道投「报告当前进度（不中断主轮）」。
 *
 * why 复用既有通道而不新造一个：steer 通道握着执行现场（AbortController + 续轮），
 *   新造一条并行通道 = 两套「中止 + 续轮」语义，必然漂。
 */
async function injectProgressRequest(
  host: McpHost,
  taskId: string,
  rawBy: string | undefined
): Promise<Record<string, unknown>> {
  if (rawBy === undefined || rawBy.trim().length === 0) {
    throw new McpToolError('invalid_arguments', '投喂支路必须给 by（发起方 driver 标识）', {
      hint: ASK_PROGRESS_ARGUMENT_CONTRACT,
    });
  }
  const driver = normalizeTaskDriver(rawBy);
  if (!driver) {
    throw new McpToolError('invalid_arguments', 'by 不能含空白或控制字符，且最长 100 字', {
      hint: ASK_PROGRESS_ARGUMENT_CONTRACT,
    });
  }
  if (!host.steerTask) {
    throw new McpToolError('internal_error', '本进程没有任务执行环，无法给在跑的任务投喂进度询问', {
      hint: '投喂需要与执行环同进程（MCP 与 service 同进程时可用）',
    });
  }
  const outcome = await host.steerTask(taskId, ASK_PROGRESS_INSTRUCTION, driver);
  if (!outcome.ok) {
    if (outcome.code === 'not-found') {
      throw new McpToolError('task_not_found', outcome.message, {
        hint: '用 stratix_world_snapshot 确认任务 id',
      });
    }
    if (outcome.code === 'invalid-instruction') {
      throw new McpToolError('invalid_arguments', outcome.message, {
        hint: '投喂指令过长或非法（trim 后要 1..8000 码点）',
      });
    }
    throw new McpToolError('task_not_steerable', outcome.message, {
      retryable: false,
      hint: '先查 stratix_task_status 看当前相位：只有正在跑（本进程有执行现场）且上一条追加指令已被接手的任务才接投喂',
      details: { code: outcome.code, reason: outcome.message },
    });
  }
  return {
    accepted: true,
    mode: outcome.mode,
    instruction: ASK_PROGRESS_INSTRUCTION,
  };
}
