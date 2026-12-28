/**
 * 文件职责：goal 爬山循环的三件工具（SAC E15）——
 *   `stratix_goal_get`（只读：goal 现状 + 轨迹尾部 + 待消费提案数）/
 *   `stratix_goal_propose`（只提案不采纳：提案进暂存，等下一轮 advance 消费 —— **采纳权在状态机**）/
 *   `stratix_goal_advance`（推进一轮：读证据文件 → computeGoalScore → 状态机裁决 → 落库 + 轨迹 + 事件）。
 * 输入：get = task_id；propose = task_id + proposed_text + rationale（可选）；
 *      advance = task_id + gate_result_ref（gates.json 路径）+ review_verdict_ref（C08 verdict JSON 路径，可选）。
 * 输出：各自回执（goal 快照 / 提案回执 / 一轮的 action + score + 迁移后 goal）。
 * 禁止事项：
 *   1. 在工具侧另写一套打分 / 裁决 —— 打分归 core/goal 的 computeGoalScore，推进裁决归
 *      advanceGoalRound，证据装载与落库归 app 层 goal-service；工具只做入参校验与结果映射；
 *   2. propose 顺手采纳 —— 提案与采纳分离是铁律：agent 不能既爬山又改山；
 *   3. 把任意文件当证据读 —— ref 只应是**这条任务自己的**证据文件（gates.json / verdict JSON）；
 *      形状不对的文件在服务层就被拒（goal_evidence_unreadable）。
 *
 * @since SAC E15（goal 爬山循环）。
 */

import type { GoalServiceFailure } from '../../../app/services/goal-service';
import { DEFAULT_GOAL_MAX_ROUNDS, MAX_GOAL_RATIONALE_LEN, MAX_GOAL_ROUNDS, MAX_GOAL_TEXT_LEN } from '../../../core/types';
import { optionalInteger, optionalString, requireString } from '../args';
import { McpToolError, toToolResult } from '../envelope';
import type { GoalMcpPort, McpHost, ToolSpec } from '../types';

/** goal 服务缺失的统一失败（stdio 等宿主）。 */
function requireGoalService(host: McpHost): GoalMcpPort {
  if (!host.goalService) {
    throw new McpToolError('internal_error', 'goal 爬山服务未接入本进程', {
      hint: '需要与 goal 服务同进程的 gateway MCP 端点；没有 goal 服务的宿主不提供 goal 工具',
    });
  }
  return host.goalService;
}

/**
 * 服务失败 → MCP 失败信封：目录内三码一一对应（evidence 带回 details.ref / details.phase）；
 * attach 的两个 app 层自有码（goal-cli 同词表，不进附录 A）投影成目录里的既有码：
 *   goal_already_climbing → illegal_transition（v3 出口同投影 invalid_transition，与 goal_not_climbing 同族 ——
 *     「状态机拒绝该迁移」），details 带回 phase 与既有 goal 快照（不覆盖的**证据**：要改方向走 propose）；
 *   goal_text_invalid → invalid_arguments（文本形状门 —— schema 的 maxLength 先拦，这里是服务层兜底）。
 */
function throwGoalFailure(failure: GoalServiceFailure): never {
  if (failure.code === 'goal_evidence_unreadable') {
    throw new McpToolError(failure.code, failure.message, { details: { ref: failure.ref } });
  }
  if (failure.code === 'goal_not_climbing') {
    throw new McpToolError(failure.code, failure.message, { details: { phase: failure.phase } });
  }
  if (failure.code === 'goal_already_climbing') {
    throw new McpToolError('illegal_transition', failure.message, {
      details: { phase: failure.phase, goal: goalViewOf(failure.goal) },
    });
  }
  if (failure.code === 'goal_text_invalid') {
    throw new McpToolError('invalid_arguments', failure.message);
  }
  throw new McpToolError(failure.code, failure.message);
}

/** goal 快照 → 回执 data 的形状（snake_case 面向 MCP 客户端；字段名与 TaskGoal 一一对应）。 */
function goalViewOf(goal: {
  readonly text: string;
  readonly version: number;
  readonly phase: string;
  readonly maxRounds: number;
  readonly round: number;
  readonly bestScore: number | null;
  readonly trailFile?: string;
  readonly closeSummary?: string;
}): Record<string, unknown> {
  return {
    text: goal.text,
    version: goal.version,
    phase: goal.phase,
    max_rounds: goal.maxRounds,
    round: goal.round,
    best_score: goal.bestScore,
    ...(goal.trailFile !== undefined ? { trail_file: goal.trailFile } : {}),
    ...(goal.closeSummary !== undefined ? { close_summary: goal.closeSummary } : {}),
  };
}

export const goalGetTool: ToolSpec = {
  name: 'stratix_goal_get',
  domain: 'task',
  verb: 'get',
  order: 29.94,
  description: [
    'goal 只读快照：查一条任务的爬山循环状态 —— goal 文本与版本、相位（climbing / converged / stalled / aborted）、',
    '轮次与触顶上限、历史最优分，外加轨迹文件最近几行（每轮一条：round / goalVersion / score / verdict / accepted / at）。',
    '何时用：接手带 goal 的任务前先看爬到哪了；一轮推进后核对状态机把它带到了哪。',
    '何时不用：要改 goal —— propose 只管提案、advance 才推进；goal 还没挂的任务（先确认 task_id）。',
    '边界：纯只读，不改任何状态；任务不存在或没挂 goal 报 goal_not_found；轨迹文件还没落（挂载后没跑过轮）时 trail_tail 为空。',
    '错误：goal_not_found（不可重试）/ internal_error。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      task_id: {
        type: 'string',
        minLength: 1,
        description: '任务 id（带 goal 字段的那一条）。',
      },
    },
    required: ['task_id'],
    additionalProperties: false,
  },
  errors: ['goal_not_found', 'internal_error'],
  readOnly: true,
  handler: async (args, host) => {
    const taskId = requireString(args, 'task_id');
    const service = requireGoalService(host);
    const outcome = await service.describeGoal(taskId);
    if (!outcome.ok) throwGoalFailure(outcome);
    return toToolResult({
      ok: true,
      data: {
        task_id: outcome.taskId,
        goal: goalViewOf(outcome.goal),
        trail_tail: outcome.trailTail.map((line) => ({
          round: line.round,
          goal_version: line.goalVersion,
          score: line.score,
          verdict: line.verdict,
          accepted: line.accepted,
          at: line.at,
        })),
        pending_proposals: outcome.pendingProposals,
        trail_file: outcome.trailFile,
      },
    });
  },
};

export const goalProposeTool: ToolSpec = {
  name: 'stratix_goal_propose',
  domain: 'task',
  verb: 'propose',
  order: 29.95,
  description: [
    'goal 改写提案：认为这条任务的 goal 文本应当改成什么样，就随提案交上来 —— 只提案，**不采纳**。',
    '提案进服务端暂存（同一条任务只留最新一份），下一轮 goal_advance（或泵的自动推进）时状态机会看到它：',
    '只有当那轮严格更优（score > 0 且 > 历史最优）才会被采纳并 version + 1；平分、更差、门禁红一律保留原文。',
    '何时用：干完一轮发现 goal 文本本身该改（方向要收窄 / 验收要改写）。',
    '何时不用：goal 文本没问题、只是这轮没干好（不用提案，下一轮照原文爬）；goal 已终态（提案也没轮次可消费）。',
    '边界：采纳与否不由提案者决定 —— 状态机按打分裁决（agent 不能既爬山又改山）；rationale 只是给人看的附注，',
    '不进轨迹行也不进分数。任务不存在 / 没挂 goal 报 goal_not_found；goal 不在 climbing 报 goal_not_climbing。',
    '错误：goal_not_found（不可重试）/ goal_not_climbing（不可重试）/ invalid_arguments（proposed_text 空白或超长）/ internal_error。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      task_id: {
        type: 'string',
        minLength: 1,
        description: '任务 id（goal 相位为 climbing 的那一条）。',
      },
      proposed_text: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_GOAL_TEXT_LEN,
        description: `提议的下一版 goal 文本（最长 ${MAX_GOAL_TEXT_LEN} 字）；空白视同没有提议（采纳不了）。`,
      },
      rationale: {
        type: 'string',
        maxLength: MAX_GOAL_RATIONALE_LEN,
        description: `提案附注（可选，最长 ${MAX_GOAL_RATIONALE_LEN} 字）：为什么该这么改 —— 给人与评审看，不进分数。`,
      },
    },
    required: ['task_id', 'proposed_text'],
    additionalProperties: false,
  },
  errors: ['goal_not_found', 'goal_not_climbing', 'invalid_arguments', 'internal_error'],
  readOnly: false,
  handler: async (args, host) => {
    const taskId = requireString(args, 'task_id');
    const proposedText = requireString(args, 'proposed_text');
    const rationale = optionalString(args, 'rationale');
    const service = requireGoalService(host);
    const outcome = await service.proposeGoal(taskId, proposedText, rationale ?? null);
    if (!outcome.ok) throwGoalFailure(outcome);
    return toToolResult({
      ok: true,
      data: {
        task_id: outcome.taskId,
        against_version: outcome.againstVersion,
        ...(outcome.rationale !== null ? { rationale: outcome.rationale } : {}),
        next:
          '提案已暂存（只提案，未采纳）：下一轮 goal_advance 或泵的自动推进时，状态机按那轮的分数裁决 —— 严格更优才采纳（version + 1）。',
      },
    });
  },
};

export const goalAdvanceTool: ToolSpec = {
  name: 'stratix_goal_advance',
  domain: 'task',
  verb: 'advance',
  order: 29.96,
  description: [
    'goal 推进一轮：交证据、打分、让状态机裁决 —— 门禁证据（gates.json，带布尔 passed）必给，',
    '评审裁决（C08 verdict JSON）可选。打分口径：门禁全绿 = 60 基座（红 / 缺证据 = 0）+ approve 40 /',
    'request_changes 按 blocker -25 / major -12 / minor -3 计负。裁决：满分收敛（converged）；触顶如实上报（stalled）；',
    '有提案且严格更优才采纳改写（version + 1）；其余保留原文只记轮次与最优分。',
    '何时用：这轮的证据文件在手（gates.json 由交付门禁落盘在 <dataDir>/task-artifacts/<task_id>/gates/），',
    '想立即推进一轮；或复现 / 补记泵漏掉的推进。',
    '何时不用：任务在泵的常规流水里（泵会在门禁 / 评审出口自动推进，别抢跑双记账）；证据还没落盘；goal 已终态。',
    '边界：只应传**这条任务自己的**证据文件路径；ref 读不了或形状不对报 goal_evidence_unreadable（details.ref）。',
    '错误：goal_not_found（不可重试）/ goal_not_climbing（不可重试）/ goal_evidence_unreadable（换有效证据重试）/ internal_error。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      task_id: {
        type: 'string',
        minLength: 1,
        description: '任务 id（goal 相位为 climbing 的那一条）。',
      },
      gate_result_ref: {
        type: 'string',
        minLength: 1,
        description:
          '门禁证据文件路径（这条任务的 gates.json —— 交付门禁落盘的那份，顶层要有布尔 passed 字段）。',
      },
      review_verdict_ref: {
        type: 'string',
        minLength: 1,
        description: '评审裁决文件路径（可选：C08 verdict JSON，{ decision, findings, note? }）；缺省 = 本轮没有评审结论（只算门禁基座）。',
      },
    },
    required: ['task_id', 'gate_result_ref'],
    additionalProperties: false,
  },
  errors: ['goal_not_found', 'goal_not_climbing', 'goal_evidence_unreadable', 'internal_error'],
  readOnly: false,
  handler: async (args, host) => {
    const taskId = requireString(args, 'task_id');
    const gateResultRef = requireString(args, 'gate_result_ref');
    const reviewVerdictRef = optionalString(args, 'review_verdict_ref');
    const service = requireGoalService(host);
    const outcome = await service.advanceGoal(taskId, {
      gateResultRef,
      ...(reviewVerdictRef !== undefined ? { reviewVerdictRef } : {}),
    });
    if (!outcome.ok) throwGoalFailure(outcome);
    return toToolResult({
      ok: true,
      data: {
        task_id: outcome.taskId,
        action: outcome.action,
        score: outcome.score,
        goal: goalViewOf(outcome.goal),
      },
    });
  },
};

/** 供 server.ts 的注册清单与 copilot.ts 的白名单引用（保持单一事实源）。 */
export const GOAL_MCP_TOOLS: readonly ToolSpec[] = [goalGetTool, goalProposeTool, goalAdvanceTool];

/**
 * `stratix_goal_close`（@since task_1798476695694_22 · S3 T4 §6 组 6）—— **外部显式关单**：
 * 爬山立刻收场（goal.phase → aborted），goal.text 归位任务指令原文，被关掉的改写方向进
 * close_summary 存档（goal 快照可查）。关单后 propose / advance / 泵自动推进全被
 * goal_not_climbing 拒（既有闸，零新增裁决）。
 *
 * why 落 aborted 而不是新词 closed：GoalPhase 词表（climbing / converged / stalled / aborted）
 * 是 core 冻结契约（取值域门禁测试 + programs.goal_phase CHECK 同构约束都钉它），本单合同
 * 未获 core 扩域（合同回执 missing_paths 点名）⇒ 不立假相位 —— 「外部显式关单」与「爬山被
 * 外部取消」共占 aborted（泵的失败轮 aborted 不带 close_summary，两种来源读快照可分）。
 *
 * why 只对 climbing 生效：终态 goal（converged / stalled / aborted）各有各的收口，关单是
 * 「把还在爬的单收掉」—— 对已收口的单重复关单是 goal_not_climbing（幂等拒绝，不报成功）。
 */
export const goalCloseTool: ToolSpec = {
  name: 'stratix_goal_close',
  domain: 'goal',
  verb: 'close',
  order: 29.97,
  description: [
    'goal 显式关单：把一条还在爬山（climbing）的 goal 立刻收场 —— 相位落 aborted（既有终态词，不新增相位词），',
    'goal 文本归位任务指令原文，被关掉的改写方向存进 close_summary（goal_get 可查），轨迹追加一条 score=0 / accepted=false 的关单行。',
    '关单后这条 goal 不再进爬山循环：propose / advance / 泵自动推进都会被 goal_not_climbing 拒。',
    '何时用：目标被砍掉 / 换思路 / 任务要提前收口，不打算让这条 goal 爬完。',
    '何时不用：goal 已经收敛或触顶（converged / stalled / aborted）—— 它已经收场了，重复关单会被拒；',
    '只想暂停 —— goal 没有「暂停」语义，关单是不可逆收场（文本已归档，不会丢）。',
    '边界：只认 climbing；summary 可选（建议写一句为什么关 —— 它会进轨迹行与 close_summary）。',
    '错误：goal_not_found（不可重试）/ goal_not_climbing（不可重试）/ internal_error。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      task_id: {
        type: 'string',
        minLength: 1,
        description: '任务 id（goal 相位为 climbing 的那一条）。',
      },
      summary: {
        type: 'string',
        minLength: 1,
        maxLength: 2000,
        description:
          '关单理由（一句话，可选）：进轨迹行（verdict）与 goal.close_summary 存档 —— 事后可追「为什么没爬完就关了」。',
      },
    },
    required: ['task_id'],
    additionalProperties: false,
  },
  errors: ['goal_not_found', 'goal_not_climbing', 'internal_error'],
  readOnly: false,
  handler: async (args, host) => {
    const taskId = requireString(args, 'task_id');
    const summary = optionalString(args, 'summary');
    const service = requireGoalService(host);
    const outcome = await service.closeGoal(taskId, summary ?? null);
    if (!outcome.ok) throwGoalFailure(outcome);
    return toToolResult({
      ok: true,
      data: {
        task_id: outcome.taskId,
        action: 'closed',
        summary: outcome.summary,
        goal: goalViewOf(outcome.goal),
        poll: { tool: 'stratix_goal', args: { action: 'get', task_id: outcome.taskId } },
      },
    });
  },
};

/**
 * `stratix_goal_attach`（@since task_1798493815034_10 · 发版验收缺口 B）—— **挂 goal 的工具面入口**：
 * 给任务挂一条 goal（version=1 / phase=climbing / round=0 / bestScore=null），让 close / propose /
 * advance 与泵的爬山循环「有米下锅」。判据与 CLI `stratix goal set`（app/services/goal-cli.ts）逐字
 * 同源（同一份裁决在 app 层 goal-service.attachGoal）：任务不存在 → goal_not_found；已有 climbing
 * 的 goal → illegal_transition（message 说明，details 带回 phase 与既有 goal 快照 —— 不偷偷覆盖爬到
 * 一半的目标，要改方向走 propose）；文本空白 / 超长 → invalid_arguments。没挂过 goal 的任务与
 * 终态 goal（converged / stalled / aborted）都是合法起点（终态 = 新一轮爬山的起点）。
 *
 * why 独立 action 而不是 task.update patch 扩 goal 写口：goal 的起点形状（version=1 / round=0 /
 * bestScore=null / trailFile 不写）是爬山循环的合同，不该从「改任务任意字段」的 patch 面零散拼出；
 * 独立件 + 服务层单源判据 = CLI 与工具面零第二套裁决（仿缺口 A mission.suspend 先例）。本件**只进
 * 域路由** GOAL_ROUTES.attach，不进 GOAL_MCP_TOOLS —— tools/list 工具数不变（103 件）。
 *
 * why errors 只列目录码：goal_already_climbing 是 app 层自有词表（CLI 在用），不在附录 A 目录，
 * MCP 面统一投影成 illegal_transition（零新增错误码 —— 目录关死的口径）。
 */
export const goalAttachTool: ToolSpec = {
  name: 'stratix_goal_attach',
  domain: 'goal',
  verb: 'attach',
  // close 是 29.97（同族新增件的位次先例）；attach 在其后 0.01，清单排序不与任何既有件相撞。
  order: 29.98,
  description: [
    'goal 挂载：给一条任务挂上爬山目标 —— goal 从 v1 / climbing / round 0 / 无最优分的起点进入爬山循环，',
    '之后可 propose（提改写）/ advance（交证据推进）/ close（显式关单），泵也会在门禁与评审出口自动推进。',
    '判据与 CLI `stratix goal set` 同源（app 层 goal-service 单源裁决，零第二套口径）。',
    '何时用：任务还没有 goal（attach 的主起点），或上一条 goal 已终态（converged / stalled / aborted，',
    '新一轮爬山的起点)；goal.close 关单后想换目标重爬，也走这里。',
    '何时不用：这条任务已有 climbing 的 goal —— 先 close 再 attach（重复挂载被拒，不偷偷覆盖爬到一半的目标）；',
    '只想改方向不换起点 —— 走 propose（只提案，状态机按分数裁决）。',
    '边界：task_id 必填（任务必须存在）；text 必填（trim 后非空、最长 20000 字）；max_rounds 可选',
    '（正整数，缺省 5，上限 50，非法值回落 5）；trailFile 保持缺省不写；任务相位不动 —— goal.phase 是 goal 自己的字段。',
    '错误：goal_not_found（不可重试）/ illegal_transition（已有 climbing goal，details 带回既有快照）/',
    'invalid_arguments（文本空白或超长）/ internal_error。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      task_id: {
        type: 'string',
        minLength: 1,
        description: '任务 id（要挂 goal 的那一条；没挂过 goal 或 goal 已终态的任务都是合法起点）。',
      },
      text: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_GOAL_TEXT_LEN,
        description: `爬山目标原文（trim 后非空，最长 ${MAX_GOAL_TEXT_LEN} 字）：advance 打分与 propose 改写都围绕它。`,
      },
      max_rounds: {
        type: 'integer',
        minimum: 1,
        maximum: MAX_GOAL_ROUNDS,
        description: `触顶上限（可选，正整数）：轮数到顶如实 stalled。缺省 ${DEFAULT_GOAL_MAX_ROUNDS}，上限 ${MAX_GOAL_ROUNDS}；非法值按缺省处理（CLI 同一口径）。`,
      },
    },
    required: ['task_id', 'text'],
    additionalProperties: false,
  },
  errors: ['goal_not_found', 'illegal_transition', 'invalid_arguments', 'internal_error'],
  readOnly: false,
  handler: async (args, host) => {
    const taskId = requireString(args, 'task_id');
    const text = requireString(args, 'text');
    // schema 门已拦非整数与越界；这里只读 —— 非法值交给服务层的 normalizeGoalMaxRounds 兜底（CLI 同一口径）。
    const maxRounds = optionalInteger(args, 'max_rounds', { min: 1, max: MAX_GOAL_ROUNDS });
    const service = requireGoalService(host);
    const outcome = await service.attachGoal(taskId, text, maxRounds ?? null);
    if (!outcome.ok) throwGoalFailure(outcome);
    return toToolResult({
      ok: true,
      data: {
        task_id: outcome.taskId,
        action: 'attached',
        goal: goalViewOf(outcome.goal),
        poll: { tool: 'stratix_goal', args: { action: 'get', task_id: outcome.taskId } },
      },
    });
  },
};
