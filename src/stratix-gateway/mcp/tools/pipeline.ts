/**
 * 文件职责：**有序任务管线**的三件工具（@since task_1798220727984_47）——
 *   `stratix_pipeline_create`（建管线：mission_ids 依序成段，全 pending 起步）/
 *   `stratix_pipeline_query`（只读：现存清单或单条详情）/ `stratix_pipeline_advance`（推进：
 *   done 段收尾 + 下一段激活 —— 激活走 decideMission(accept) 正常 confirm 路径，
 *   WIP 闸 / 依赖门 / 超预算停显确认一道不少）。
 * 输入：create = mission_ids（有序字符串数组，1..16 条）+ 可选 title + 可选 repos（逐段目标仓，
 *        与 mission_ids 按下标对齐，缺项 = 主仓 —— @since task_1798252230126_6）；
 *      query = pipeline_id（可选：给 = 单条详情，不给 = 全量清单）；
 *      advance = pipeline_id。
 * 输出：各自回执（管线快照，snake_case 面向 MCP 客户端）。
 * 禁止事项：
 *   1. 在工具侧另写一套推进 / 激活判据 —— 归约单源在 core 的 missionPipelineAdvance；
 *      激活动作唯一执行点在 manager.decideMission(accept) —— 工具只做入参校验与结果映射；
 *   2. 绕过 confirm 直改相位 —— 那是管线红线（编排层不是旁路）；
 *   3. 编造「没有管线 = 空清单」—— host 没挂管线口（stdio 等宿主）时如实报 internal_error，
 *      与「真的没有管线」分开说（照 programService 的纪律）。
 *
 * @since task_1798220727984_47（mission_1798216997307_33 · 有序任务管线）。
 */

import {
  MAX_PIPELINES,
  MAX_PIPELINE_SEGMENTS,
  MISSION_PIPELINE_REPO_IDS,
  segmentRepo,
  type MissionPipeline,
  type MissionPipelineRepo,
} from '../../../core/mission';
import { optionalString, requireString } from '../args';
import { McpToolError, toToolResult } from '../envelope';
import type { McpHost, MissionPipelineMcpPort, ToolSpec } from '../types';

/** 管线口缺失的统一失败（stdio 等宿主）。 */
function requirePipelinePort(host: McpHost): MissionPipelineMcpPort {
  if (!host.missionPipelines) {
    throw new McpToolError('internal_error', '有序管线口未接入本进程', {
      hint: '需要与 mission 写入面同进程的 gateway MCP 端点；没有管线口的宿主不提供管线工具',
    });
  }
  return host.missionPipelines;
}

/** 管线 → 回执 data 的形状（snake_case 面向 MCP 客户端；字段名与 MissionPipeline 一一对应）。 */
function pipelineViewOf(pipeline: MissionPipeline): Record<string, unknown> {
  return {
    id: pipeline.id,
    ...(pipeline.title !== undefined ? { title: pipeline.title } : {}),
    segments: pipeline.segments.map((segment) => ({
      mission_id: segment.missionId,
      // repo（@since task_1798252230126_6）：段的目标仓，缺省段摊平成 "stratix"（主仓）。
      repo: segmentRepo(segment),
      status: segment.status,
    })),
    created_at: pipeline.createdAt,
    updated_at: pipeline.updatedAt,
  };
}

export const pipelineCreateTool: ToolSpec = {
  name: 'stratix_pipeline_create',
  domain: 'pipeline',
  verb: 'create',
  order: 30.4,
  description: [
    '建一条有序任务管线（mission_1798216997307_33）：mission_ids 依序成段（每段挂一个编组任务 + 段状态，全 pending 起步）。',
    '语义：排的是**执行顺序** —— 前一段的编组任务收尾（done）后，下一段在下一次推进时自动走正常 confirm 路径激活；',
    'WIP 闸、依赖门、超预算停显确认一道不少（管线是编排层，不是旁路）。',
    '与 depends_on 的分工：depends_on 是 DAG 前置语义（解锁只播报不自动确认），管线是「这一串做完自动接下一串」的编排层。',
    '何时用：一族任务要严格按序执行（先搭骨架再填肉 / 先实现再评审），想自动化「收尾即接续」。',
    '何时不用：只是并行派一批活（直接 stratix_task_create）；单个依赖关系（用 depends_on 就够）。',
    `边界：mission_ids 1..${MAX_PIPELINE_SEGMENTS} 条且逐条必须在册（缺一整体拒绝）；管线总数上限 ${MAX_PIPELINES} 条；`,
    'repos 可选（逐段目标仓：stratix 主仓 / world world 仓；与 mission_ids 按下标对齐，缺项 = 主仓）——',
    'WIP 预读与派发按每段自己的仓路由实例（主仓段读主仓闸、world 段读 world 闸）。',
    'title 可选（给人看的名字）。建档只是排计划，第一段等第一次推进（终态扫描或显式 advance）才激活。',
    '错误：invalid_arguments（mission_ids 空 / 超长 / 未知字段 / repos 词表外的值——schema 门拦下）',
    '　　　/ pipeline_rejected（mission_ids 含不在册任务，details.issues 逐条）/ internal_error。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      mission_ids: {
        type: 'array',
        items: { type: 'string', minLength: 1 },
        minItems: 1,
        maxItems: MAX_PIPELINE_SEGMENTS,
        description: '有序编组任务 id 列表（顺序即执行顺序；逐条必须真在册）。',
      },
      title: {
        type: 'string',
        minLength: 1,
        description: '管线名字（可选，给人看的；如「先骨架后填肉」）。',
      },
      repos: {
        type: 'array',
        items: { type: ['string', 'null'], enum: [...MISSION_PIPELINE_REPO_IDS, null] },
        description:
          '逐段目标仓（可选，与 mission_ids 按下标对齐）：stratix = 主仓（缺省），world = world 仓；null / 缺项 = 主仓。',
      },
    },
    required: ['mission_ids'],
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'pipeline_rejected', 'internal_error'],
  readOnly: false,
  handler: async (args, host) => {
    const missionIds = (args['mission_ids'] as unknown) ?? undefined;
    if (!Array.isArray(missionIds) || missionIds.length === 0) {
      throw new McpToolError('invalid_arguments', '参数 mission_ids 必须是非空字符串数组', {
        hint: `1..${MAX_PIPELINE_SEGMENTS} 条编组任务 id，按执行顺序排列`,
      });
    }
    for (const [index, item] of missionIds.entries()) {
      if (typeof item !== 'string' || item.trim().length === 0) {
        throw new McpToolError(
          'invalid_arguments',
          `参数 mission_ids[${index}] 必须是非空字符串`,
        );
      }
    }
    // 逐段目标仓（@since task_1798252230126_6）：可选；给了就必须是数组，且词表校验
    //   统一在 core 的建管线裁决里（工具不另写一份词表 —— 失败提示同源）。
    const rawRepos = (args['repos'] as unknown) ?? undefined;
    if (rawRepos !== undefined && !Array.isArray(rawRepos)) {
      throw new McpToolError('invalid_arguments', '参数 repos 必须是数组（与 mission_ids 对齐）', {
        hint: '逐段目标仓：stratix = 主仓（缺省），world = world 仓；null / 缺项 = 主仓',
      });
    }
    const title = optionalString(args, 'title');
    const port = requirePipelinePort(host);
    const outcome = port.createPipeline({
      missionIds: missionIds.map((item) => (item as string).trim()),
      ...(Array.isArray(rawRepos) ? { repos: rawRepos as (MissionPipelineRepo | null)[] } : {}),
      ...(title !== undefined ? { title } : {}),
    });
    if (!outcome.ok) {
      throw new McpToolError('pipeline_rejected', '建管线被拒', {
        details: { issues: [...outcome.issues] },
      });
    }
    return toToolResult({
      ok: true,
      data: {
        pipeline: pipelineViewOf(outcome.pipeline),
        next:
          '管线已建档（全段 pending）：第一段在下一次推进时激活 —— 编组任务收尾（done）自动触发，或显式 stratix_pipeline_advance。',
      },
    });
  },
};

export const pipelineQueryTool: ToolSpec = {
  name: 'stratix_pipeline_query',
  domain: 'pipeline',
  verb: 'query',
  order: 30.5,
  description: [
    '管线只读：查有序任务管线的现状 —— 不给 pipeline_id 回全量清单（id / 标题 / 段列表）;',
    '给 pipeline_id 回单条详情（段列表逐段 mission_id + 状态）。',
    '段状态词表三值：pending（还没轮到）→ active（轮到它了）→ done（段收尾）；无失败态 ——',
    '段挂的编组任务被叫停（cancelled）时段如实卡住，处置权在人（先看清单再决定改排还是弃管）。',
    '何时用：接手时看排到哪了；推进后核对哪些段收尾了、哪段在办；管线卡住时定位卡在哪一段。',
    '何时不用：要看编组任务本身的相位与检查点 —— 用 stratix_mission_status（管线只管顺序）。',
    '边界：纯只读，不改任何状态；给 pipeline_id 但不存在报 pipeline_not_found。',
    '错误：pipeline_not_found（不可重试）/ internal_error。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      pipeline_id: {
        type: 'string',
        minLength: 1,
        description: '管线 id（可选：给 = 单条详情；不给 = 全量清单）。',
      },
    },
    required: [],
    additionalProperties: false,
  },
  errors: ['pipeline_not_found', 'internal_error'],
  readOnly: true,
  handler: async (args, host) => {
    const pipelineId = optionalString(args, 'pipeline_id');
    const port = requirePipelinePort(host);
    if (pipelineId !== undefined) {
      const pipeline = port.getPipeline(pipelineId);
      if (!pipeline) {
        throw new McpToolError('pipeline_not_found', `管线 ${pipelineId} 不存在`, {
          hint: 'stratix_pipeline_query 不带 pipeline_id 可查现存清单',
        });
      }
      return toToolResult({
        ok: true,
        data: { pipeline: pipelineViewOf(pipeline) },
      });
    }
    const pipelines = port.listPipelines();
    return toToolResult({
      ok: true,
      data: {
        pipelines: pipelines.map((pipeline) => ({
          id: pipeline.id,
          ...(pipeline.title !== undefined ? { title: pipeline.title } : {}),
          segments: pipeline.segments.map((segment) => ({
            mission_id: segment.missionId,
            // repo（@since task_1798252230126_6）：缺省段摊平成 "stratix"。
            repo: segmentRepo(segment),
            status: segment.status,
          })),
          created_at: pipeline.createdAt,
          updated_at: pipeline.updatedAt,
        })),
        total: pipelines.length,
      },
    });
  },
};

export const pipelineAdvanceTool: ToolSpec = {
  name: 'stratix_pipeline_advance',
  domain: 'pipeline',
  verb: 'advance',
  order: 30.6,
  description: [
    '推进一条管线（幂等可重入）：跑归约 → done 段收尾 + 下一段激活。激活 = decideMission(mission_id, accept)',
    '的正常 confirm 路径 —— 在制满载（WIP）或依赖未满足时激活被拒，段保持可重试（收尾或叫停一条在办任务后再 advance 重试）。',
    '幂等口径：下一段的编组任务已确认 / 在跑 / 待复核 → 段直接对齐 active，不重复 confirm；',
    '全段已收尾 → stalled（无事可做）；段挂的编组任务已被叫停 → 管线停在该段（无失败态，处置权在人）。',
    '何时用：编组任务收尾后管线没动静（终态扫描是同步的，这一般不发生）；或想显式试推一次（重试上次被 WIP 拒的段）。',
    '何时不用：管线由终态扫描自动推进时（重复 advance 无害但无意义 —— stalled 如实回）。',
    '边界：只推进这一条管线；激活被拒不改归约结果（段保持 active 等重试）。',
    '错误：pipeline_not_found（不可重试）/ invalid_arguments / internal_error。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      pipeline_id: {
        type: 'string',
        minLength: 1,
        description: '管线 id（stratix_pipeline_create 回执里的那一个）。',
      },
    },
    required: ['pipeline_id'],
    additionalProperties: false,
  },
  errors: ['pipeline_not_found', 'invalid_arguments', 'internal_error'],
  readOnly: false,
  handler: async (args, host) => {
    const pipelineId = requireString(args, 'pipeline_id');
    const port = requirePipelinePort(host);
    const pipeline = port.advancePipeline(pipelineId);
    if (!pipeline) {
      throw new McpToolError('pipeline_not_found', `管线 ${pipelineId} 不存在`, {
        hint: 'stratix_pipeline_query 不带 pipeline_id 可查现存清单',
      });
    }
    const allDone =
      pipeline.segments.length > 0 && pipeline.segments.every((segment) => segment.status === 'done');
    return toToolResult({
      ok: true,
      data: {
        pipeline: pipelineViewOf(pipeline),
        stalled: allDone,
      },
    });
  },
};

/** 供宿主注册清单引用（@since task_1798220727984_47；server.ts 不在本单合同内 —— 注册在 gateway index.ts）。 */
export const PIPELINE_MCP_TOOLS: readonly ToolSpec[] = [
  pipelineCreateTool,
  pipelineQueryTool,
  pipelineAdvanceTool,
];
