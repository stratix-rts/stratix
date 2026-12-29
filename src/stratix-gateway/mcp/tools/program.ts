/**
 * 文件职责：program 级 goal 编组的三件工具（SAC W4）——
 *   `stratix_program_create`（建档：goalText / maxRounds → climbing、round 0、人审未过）/
 *   `stratix_program_get`（只读：program 快照 + 叶子列表 + 聚合分历史 + 轨迹尾部）/
 *   `stratix_program_advance`（聚合推进：读人审证据（可选）→ 捞叶子 → 纯状态机聚合裁决 →
 *   落库 + 轨迹）。
 * 输入：create = goal_text（+ 可选 max_rounds）；get = program_id；
 *      advance = program_id + human_review_ref（人审证据 JSON 路径，可选）。
 * 输出：各自回执（program 快照 / 叶子列表 / 一次聚合的 action + score + 迁移后 program）。
 * 禁止事项：
 *   1. 在工具侧另写一套聚合 / 裁决 —— 聚合裁决归 core/goal/program-climb 的 advanceProgramRound，
 *      叶子捞取与落库归 app 层 program-service；工具只做入参校验与结果映射；
 *   2. 把任意文件当人审证据读 —— ref 只应是**这份人审的**证据文件（顶层布尔 passed 的 JSON）；
 *      形状不对的文件在服务层就被拒（program_evidence_unreadable）；
 *   3. 在工具面挂叶子 —— 合同工具面三件；attachTask 是服务面 / 编组入口缝，不占工具位。
 *
 * @since SAC W4（program 级 goal 编组）。
 */

import type { ProgramServiceFailure } from '../../../app/services/program-service';
import { normalizeProgramGoalText, normalizeProgramMaxRounds } from '../../../core/goal';
import { MAX_GOAL_TEXT_LEN, MAX_GOAL_ROUNDS } from '../../../core/types';
import { optionalBoolean, optionalInteger, optionalString, requireString } from '../args';
import { McpToolError, toToolResult } from '../envelope';
import type { McpHost, ProgramMcpPort, ToolSpec } from '../types';

/** program 服务缺失的统一失败（stdio 等宿主）。 */
function requireProgramService(host: McpHost): ProgramMcpPort {
  if (!host.programService) {
    throw new McpToolError('internal_error', 'program 编组服务未接入本进程', {
      hint: '需要与 program 服务同进程的 gateway MCP 端点；没有 program 服务的宿主不提供 program 工具',
    });
  }
  return host.programService;
}

/** 服务失败 → MCP 失败信封（三码一一对应；details 带回 ref / phase）。 */
function throwProgramFailure(failure: ProgramServiceFailure): never {
  if (failure.code === 'program_evidence_unreadable') {
    throw new McpToolError(failure.code, failure.message, { details: { ref: failure.ref } });
  }
  if (failure.code === 'program_not_climbing') {
    throw new McpToolError(failure.code, failure.message, { details: { phase: failure.phase } });
  }
  if (failure.code === 'program_not_found') {
    throw new McpToolError(failure.code, failure.message);
  }
  // program_text_invalid / program_task_conflict 不在 MCP 面：create 的文本问题被入参 schema 门
  // 先拦成 invalid_arguments（到不了 handler），attachTask 不暴露给工具面 —— 走到这里 = 服务面
  // 契约被破坏，如实报内部错误（不假装成业务拒绝）。
  throw new McpToolError(
    'internal_error',
    `program 服务返回了不该出现在 MCP 面的失败（${failure.code}）：${failure.message}`,
  );
}

/** program 快照 → 回执 data 的形状（snake_case 面向 MCP 客户端；字段名与 ProgramState 一一对应）。 */
function programViewOf(program: {
  readonly id: string;
  readonly goalText: string;
  readonly goalVersion: number;
  readonly goalPhase: string;
  readonly maxRounds: number;
  readonly round: number;
  readonly scoreHistory: readonly number[];
  readonly humanReview: { readonly passed: boolean; readonly at?: number };
  readonly createdAt: number;
  readonly updatedAt: number;
}): Record<string, unknown> {
  return {
    id: program.id,
    goal_text: program.goalText,
    goal_version: program.goalVersion,
    goal_phase: program.goalPhase,
    max_rounds: program.maxRounds,
    round: program.round,
    score_history: [...program.scoreHistory],
    human_review: {
      passed: program.humanReview.passed,
      ...(program.humanReview.at !== undefined ? { at: program.humanReview.at } : {}),
    },
    created_at: program.createdAt,
    updated_at: program.updatedAt,
  };
}

export const programCreateTool: ToolSpec = {
  name: 'stratix_program_create',
  domain: 'program',
  verb: 'create',
  order: 29.97,
  description: [
    '建一个 program（program 级 goal 编组，SAC W4）：goal 挂在 program 层，task 只挂 SPEC 合同 ——',
    '一个 program 下挂多个叶子任务，program 的收敛 = 全部叶子收敛 + 人审节点通过。',
    '建档即 climbing（round 0、人审未过）；叶子经服务面 attachTask 挂入，结局上报（终态事件）驱动聚合推进。',
    '何时用：一族相关任务要朝同一个目标收敛（wave / 里程碑），想在目标层看进度与收敛，而不是逐条任务看。',
    '何时不用：单条任务的爬山 —— 用 stratix_goal_get / stratix_goal_advance（task 级 goal，E15）；只是派一批不相干的活 —— 直接入队，不用编组。',
    '边界：goal_text 非空白、最长 20000 码点；max_rounds 正整数（缺省 5，上限 50）—— 聚合轮数触顶如实 stalled；',
    '建档不改任何任务（叶子后挂），也不跑任何一轮聚合。',
    'audit=true（审计干跑）：校验照常走同一套门（goal_text 归一 / max_rounds 钳制），回执带 dry_run: true',
    '且 program.id / created_at / updated_at 为 null 的「将要建出的形状」—— 不落库、不建轨迹、零副作用',
    '（服务面 createProgram 不下调；探针 / 审计调用的零残留形态，缺省 false 照旧真建）。',
    '错误：invalid_arguments（goal_text 空白或超长）/ internal_error。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      goal_text: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_GOAL_TEXT_LEN,
        description: `program 级目标文本（最长 ${MAX_GOAL_TEXT_LEN} 字）：这族任务共同朝它收敛的一句话目标。`,
      },
      max_rounds: {
        type: 'integer',
        minimum: 1,
        maximum: MAX_GOAL_ROUNDS,
        description: `聚合轮数上限（可选，缺省 5，上限 ${MAX_GOAL_ROUNDS}）：触顶仍未收敛如实 stalled。`,
      },
      audit: {
        type: 'boolean',
        default: false,
        description:
          '审计干跑开关（可选，缺省 false = 正常建档）。true：只做入参校验并回执「将要建出的 program 形状」'
          + '（dry_run: true），不落库、不建轨迹、零副作用 —— 探针 / 审计调用用这一档保证零残留。',
      },
    },
    required: ['goal_text'],
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'internal_error'],
  readOnly: false,
  handler: async (args, host) => {
    const goalText = requireString(args, 'goal_text');
    const maxRounds = optionalInteger(args, 'max_rounds', { min: 1, max: MAX_GOAL_ROUNDS });
    const audit = optionalBoolean(args, 'audit', false);
    // —— audit 干跑（task_1798519307408_92）：校验照常、服务面零调用 ——
    // 与服务面同一套判据（normalizeProgramGoalText / 码点上限 / normalizeProgramMaxRounds），
    // 但 createProgram 绝不下调：零落库、零轨迹、零泵副作用；回执带 dry_run: true。
    if (audit) {
      const text = normalizeProgramGoalText(goalText);
      if (text === null || Array.from(text).length > MAX_GOAL_TEXT_LEN) {
        throw new McpToolError(
          'invalid_arguments',
          `goal_text 必须是 1–${MAX_GOAL_TEXT_LEN} 码点的非空白字符串`,
        );
      }
      return toToolResult({
        ok: true,
        data: {
          dry_run: true,
          program: {
            id: null,
            goal_text: text,
            goal_version: 1,
            goal_phase: 'climbing',
            max_rounds: normalizeProgramMaxRounds(maxRounds ?? null),
            round: 0,
            score_history: [],
            human_review: { passed: false },
            created_at: null,
            updated_at: null,
          },
          next: 'audit 干跑：只校验并回执「将要建出的形状」，program 未建档 —— 去掉 audit 参数重发同一句 goal_text 才会真建。',
        },
      });
    }
    const service = requireProgramService(host);
    const outcome = await service.createProgram(goalText, maxRounds ?? null);
    if (!outcome.ok) throwProgramFailure(outcome);
    return toToolResult({
      ok: true,
      data: {
        program: programViewOf(outcome.program),
        next: 'program 已建档（climbing，round 0，人审未过）：把叶子任务挂进来（服务面 attachTask），叶子结局上报时自动聚合推进。',
      },
    });
  },
};

export const programGetTool: ToolSpec = {
  name: 'stratix_program_get',
  domain: 'program',
  verb: 'get',
  order: 29.98,
  description: [
    'program 只读快照：查一个 program 的编组状态 —— goal 文本与相位（climbing / converged / stalled / aborted）、',
    '轮次与触顶上限、每轮聚合分（score_history）、人审节点状态，外加叶子列表（id / 任务相位 / 最新分数信号）',
    '与聚合轨迹最近几行（每轮一条：round / goalVersion / score / action / leaves / converged / at）。',
    '何时用：接手一个 program 前先看编到哪了；一轮聚合后核对状态机把它带到了哪；人审前看叶子是否全收敛。',
    '何时不用：要推进 —— advance 才聚合推进；要看单条任务的爬山细节 —— 用 stratix_goal_get（task 级）。',
    '边界：纯只读，不改任何状态；program 不存在报 program_not_found；建档后没聚合过时 trail_tail 为空。',
    '错误：program_not_found（不可重试）/ internal_error。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      program_id: {
        type: 'string',
        minLength: 1,
        description: 'program id（stratix_program_create 建档回执里的那一个）。',
      },
    },
    required: ['program_id'],
    additionalProperties: false,
  },
  errors: ['program_not_found', 'internal_error'],
  readOnly: true,
  handler: async (args, host) => {
    const programId = requireString(args, 'program_id');
    const service = requireProgramService(host);
    const outcome = await service.describeProgram(programId);
    if (!outcome.ok) throwProgramFailure(outcome);
    return toToolResult({
      ok: true,
      data: {
        program_id: outcome.programId,
        program: programViewOf(outcome.program),
        leaves: outcome.leaves.map((leaf) => ({
          id: leaf.id,
          state: leaf.state,
          ...(leaf.score !== undefined ? { score: leaf.score } : {}),
        })),
        trail_tail: outcome.trailTail.map((line) => ({
          round: line.round,
          goal_version: line.goalVersion,
          score: line.score,
          action: line.action,
          leaves: line.leaves,
          converged: line.converged,
          at: line.at,
        })),
        trail_file: outcome.trailFile,
      },
    });
  },
};

export const programAdvanceTool: ToolSpec = {
  name: 'stratix_program_advance',
  domain: 'program',
  verb: 'advance',
  order: 29.99,
  description: [
    'program 聚合推进一轮：捞叶子 → 聚合裁决 → 落库 + 轨迹。裁决词表（core 纯状态机，泵同款）：',
    'advance（有叶子在爬）/ converged（全叶子 completed 且人审已过）/ blocked-human-review',
    '（全叶子已收敛但人审未过 —— 只差人点头，phase 保持 climbing）/ stalled（轮次触顶或无叶可爬且未收敛）。',
    'human_review_ref 给人审证据文件（顶层布尔 passed 的 JSON）：passed=true 翻人审节点，',
    '下一轮聚合即可收敛；不给 = 不动人审字段，只聚合叶子事实。',
    '何时用：人审完成想立即看 program 收敛；或复现 / 补记泵漏掉的聚合（叶子结局上报时泵会自动聚合，别抢跑双记账）。',
    '何时不用：program 在泵的常规流水里（叶子终态事件自动触发聚合）；program 已终态（不再聚合）。',
    '边界：只应传这份人审自己的证据文件路径；ref 读不了或形状不对报 program_evidence_unreadable（details.ref）；',
    '聚合分 = 有分数信号的叶子取平均（没有 = 0），分数不参与收敛判据（收敛只看叶子相位 + 人审事实）。',
    '错误：program_not_found（不可重试）/ program_not_climbing（不可重试，details.phase）/',
    'program_evidence_unreadable（换有效证据重试）/ internal_error。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      program_id: {
        type: 'string',
        minLength: 1,
        description: 'program id（goal_phase 为 climbing 的那一个；终态 program 不再聚合）。',
      },
      human_review_ref: {
        type: 'string',
        minLength: 1,
        description:
          '人审证据文件路径（可选：一份顶层带布尔 passed 的 JSON，可选 at 毫秒时间戳）；passed=true 翻人审节点（converged 的必要条件之一）。',
      },
    },
    required: ['program_id'],
    additionalProperties: false,
  },
  errors: ['program_not_found', 'program_not_climbing', 'program_evidence_unreadable', 'internal_error'],
  readOnly: false,
  handler: async (args, host) => {
    const programId = requireString(args, 'program_id');
    const humanReviewRef = optionalString(args, 'human_review_ref');
    const service = requireProgramService(host);
    const outcome = await service.advanceProgram(programId, humanReviewRef);
    if (!outcome.ok) throwProgramFailure(outcome);
    return toToolResult({
      ok: true,
      data: {
        program_id: outcome.programId,
        action: outcome.action,
        score: outcome.score,
        program: programViewOf(outcome.program),
        leaf_summary: outcome.leafSummary,
      },
    });
  },
};

/** 供 server.ts 的注册清单与 copilot.ts 的白名单引用（保持单一事实源）。 */
export const PROGRAM_MCP_TOOLS: readonly ToolSpec[] = [
  programCreateTool,
  programGetTool,
  programAdvanceTool,
];
