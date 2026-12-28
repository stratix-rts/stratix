/**
 * 文件职责：S3 T2（task_1798466215231_11 · docs/design/mcp-surface-final-spec.md §6 必含清单组 6）——
 *   `stratix_pipeline` 域工具两件 action 的增强实现件（路由目标换成本件，旧面三件工具一字不动）：
 *   ① query（增强）：段列表逐段带**阶段任务归属与就绪判定**（设计 §2.2 `query→{stages:[{id,state,taskIds,
 *      failedTaskIds,readyToAdvance}]}`、§2.3 G3「管线阶段归属不可查」）—— taskIds = 世界态里 missionId 等于该段
 *      编组任务的角色任务；failedTaskIds = 其中 failed 的；readyToAdvance = 段挂的编组任务已 done，或名下任务
 *      全终态且无 failed；blockers[] = 还挡着段的在办 / 失败任务。归属只读 `task.missionId` 这一根既有绑定
 *      （core 没有「阶段级绑定」实体，本件不发明）。
 *   ② advance（增强）：`dryRun?`（只算不激活：跑 core 的**纯归约** missionPipelineAdvance，零写入）+
 *      `blockedBy[]`（激活被拒的结构化拒因：dependency_unmet / wip_full / stage_has_failed_tasks /
 *      mission_missing，设计 §2.0「pipeline.advance 被拒附 blockedBy」）。真推时拒因从**实际结局**反推
 *      （候选段的编组任务推完仍在 draft / pending = 被闸挡），再按同一批纯判据归因 —— 不另写一套闸。
 * 输入：query 同旧面（pipeline_id 可选）；advance = pipeline_id + dryRun?。
 * 输出：旧面回执 + 增键（stages / dry_run / activated / blocked_by）；失败信封原样透传（pipeline_not_found 字节不变）。
 * 禁止事项：
 *   1. 在这里写相位 / 绕 confirm 直改相位 —— 激活唯一执行点仍是 manager.decideMission（经旧面 advance）；
 *   2. dryRun 有任何写入 —— 只跑纯函数（missionPipelineAdvance 不碰 store / 时钟 / 管线注册表）；
 *   3. 另抄一套依赖 / 在制判据 —— 依赖门吃 findMissingDependencies、在制门吃 missionWipCapacityDecision
 *      （与 core confirm 守门同一份纯函数）；读口缺席时如实不判（不猜）；
 *   4. 编造归属 —— 世界态里没有挂载任务就回空数组（不是「没有阶段」）。
 *
 * @since task_1798466215231_11（S3 T2 · mission_1798465007636_5）。
 */

import type { CharacterTask } from '@stratix-rts/task-engine';

import {
  findMissingDependencies,
  getMissionWipLimitReader,
  missionPipelineAdvance,
  missionWipCapacityDecision,
  type MissionPipelineSegment,
} from '../../../core/mission';
import { scopeOf } from '../../../core/project/entity-scope';
import { isTerminalTaskStatus } from '../../../core/task';
import type { MissionView } from '../../../core/types';
import { optionalBoolean, requireString } from '../args';
import { McpToolError, toToolResult } from '../envelope';
import type { McpHost, ToolCallResult, ToolSpec } from '../types';

import { pipelineAdvanceTool, pipelineQueryTool, pipelineViewOf } from './pipeline';
import { mapToolResultData } from './s3-shared';

/** 段的「还挡着」的任务明细（blockers[] 元素）。 */
export interface PipelineStageBlocker {
  readonly task_id: string;
  readonly status: string;
  /** 失败码（结果信封里有才带；读不到 = null —— 读了没读到，与「没去读」区分）。 */
  readonly failure_code?: string | null;
}

/** 激活被拒的结构化拒因（blockedBy[] 元素；词表 = 依赖门 / 在制门 / 段内失败单 / 名册缺失，
 *   外加一个「实拒但判不出拒因」的如实底 —— 不回空表冒充「没有闸」）。 */
export type PipelineAdvanceBlocker =
  | { readonly reason: 'dependency_unmet'; readonly mission_id: string; readonly missing_dependency_ids: readonly string[] }
  | { readonly reason: 'wip_full'; readonly mission_id: string; readonly count: number; readonly limit: number; readonly occupants: readonly string[] }
  | { readonly reason: 'stage_has_failed_tasks'; readonly mission_id: string; readonly task_ids: readonly string[] }
  | { readonly reason: 'mission_missing'; readonly mission_id: string }
  | { readonly reason: 'activation_refused'; readonly mission_id: string; readonly note: string };

/** 段的阶段任务归属与就绪判定（query / advance 回执里 segments[] 的元素形状；在旧面 {mission_id, status} 上增键）。 */
export interface PipelineStageFacts {
  readonly mission_id: string;
  readonly status: MissionPipelineSegment['status'];
  /** 段挂的编组任务此刻的相位（不在名册 = null）。 */
  readonly mission_phase: MissionView['phase'] | null;
  readonly task_ids: readonly string[];
  readonly failed_task_ids: readonly string[];
  readonly ready_to_advance: boolean;
  readonly blockers: readonly PipelineStageBlocker[];
}

type PhaseReader = (missionId: string) => MissionView['phase'] | undefined;

function phaseReaderOf(missions: readonly MissionView[]): PhaseReader {
  return (missionId) => missions.find((mission) => mission.id === missionId)?.phase;
}

/** 世界态里挂在某条编组任务名下的角色任务（既有唯一绑定：task.missionId）。 */
export function tasksOfMission(tasks: readonly CharacterTask[], missionId: string): CharacterTask[] {
  return tasks.filter((task) => task.missionId === missionId);
}

/** 段的阶段事实（纯读；failure_code 经结果口尽力而为，读不到 = null）。 */
async function stageFactsOf(
  segment: MissionPipelineSegment,
  missions: readonly MissionView[],
  tasks: readonly CharacterTask[],
  host: McpHost,
): Promise<PipelineStageFacts> {
  const phase = phaseReaderOf(missions)(segment.missionId) ?? null;
  const mounted = tasksOfMission(tasks, segment.missionId);
  const failed = mounted.filter((task) => task.status === 'failed');
  const active = mounted.filter((task) => !isTerminalTaskStatus(task.status));
  const blockers: PipelineStageBlocker[] = [];
  for (const task of [...active, ...failed]) {
    if (task.status !== 'failed') {
      blockers.push({ task_id: task.id, status: task.status });
      continue;
    }
    let failureCode: string | null = null;
    if (host.taskResults?.get) {
      try {
        failureCode = (await host.taskResults.get(task.id))?.failureCode ?? null;
      } catch {
        failureCode = null; // 结果口读不到 = 不知道，如实 null。
      }
    }
    blockers.push({ task_id: task.id, status: task.status, failure_code: failureCode });
  }
  return {
    mission_id: segment.missionId,
    status: segment.status,
    mission_phase: phase,
    task_ids: mounted.map((task) => task.id),
    failed_task_ids: failed.map((task) => task.id),
    ready_to_advance: phase === 'done' || (mounted.length > 0 && active.length === 0 && failed.length === 0),
    blockers,
  };
}

async function stagesFactsOf(
  segments: readonly MissionPipelineSegment[],
  missions: readonly MissionView[],
  tasks: readonly CharacterTask[],
  host: McpHost,
): Promise<PipelineStageFacts[]> {
  return Promise.all(segments.map((segment) => stageFactsOf(segment, missions, tasks, host)));
}

/** 段列表 → 旧面两个键原样保留 + 阶段事实增键（facts 与 segments 按位对应；缺位只回旧面两键）。 */
function segmentsWithFacts(
  segments: readonly MissionPipelineSegment[],
  facts: readonly PipelineStageFacts[],
): Array<Record<string, unknown>> {
  return segments.map((segment, index) => {
    const fact = facts[index];
    if (fact === undefined) return { mission_id: segment.missionId, status: segment.status };
    const { mission_id: _missionId, status: _status, ...extra } = fact;
    void _missionId;
    void _status;
    return { mission_id: segment.missionId, status: segment.status, ...extra };
  });
}

/**
 * 一次激活会撞上的闸（纯判据，与 core confirm 守门同源）：依赖门（findMissingDependencies）→
 * 在制门（missionWipCapacityDecision；读口缺席 ⇒ 不判，如实跳过）→ 段内失败任务（处置路径提示）。
 * 顺序 = 调用方该按什么顺序处置：先把依赖补上，再看名额，最后处理失败单。
 */
export function activationBlockers(
  missionId: string,
  missions: readonly MissionView[],
  tasks: readonly CharacterTask[],
): PipelineAdvanceBlocker[] {
  const mission = missions.find((item) => item.id === missionId);
  if (!mission) return [{ reason: 'mission_missing', mission_id: missionId }];
  const blockers: PipelineAdvanceBlocker[] = [];
  const missing = findMissingDependencies(mission, missions);
  if (missing.length > 0) {
    blockers.push({ reason: 'dependency_unmet', mission_id: missionId, missing_dependency_ids: [...missing] });
  }
  const reader = getMissionWipLimitReader();
  const limit = reader ? reader(scopeOf(mission.instanceId)) : null;
  if (limit !== null && Number.isFinite(limit) && limit >= 0) {
    const decision = missionWipCapacityDecision({ mission, missions, tasks, instanceId: mission.instanceId, limit });
    if (!decision.ok) {
      blockers.push({ reason: 'wip_full', mission_id: missionId, count: decision.count, limit: decision.limit, occupants: [...decision.occupants] });
    }
  }
  const failedIds = tasksOfMission(tasks, missionId).filter((task) => task.status === 'failed').map((task) => task.id);
  if (failedIds.length > 0) blockers.push({ reason: 'stage_has_failed_tasks', mission_id: missionId, task_ids: failedIds });
  return blockers;
}

/** 读口缺失（stdio 等宿主）的统一失败（与旧面三件同一句）。 */
function requirePipelinePort(host: McpHost): NonNullable<McpHost['missionPipelines']> {
  if (!host.missionPipelines) {
    throw new McpToolError('internal_error', '有序管线口未接入本进程', {
      hint: '需要与 mission 写入面同进程的 gateway MCP 端点；没有管线口的宿主不提供管线工具',
    });
  }
  return host.missionPipelines;
}

/* ────────────────────────── query：阶段任务归属 + 就绪判定 ────────────────────────── */

export const pipelineQueryS3Tool: ToolSpec = {
  name: 'stratix_pipeline_query_s3',
  domain: 'pipeline',
  verb: 'query',
  order: 30.5,
  description: [
    ...pipelineQueryTool.description.split('\n'),
    '阶段任务归属（S3 T2 · 设计 §2.2 / §2.3 G3）：每段在 mission_id / status 之外多带 mission_phase（段挂的编组任务此刻相位）、'
      + 'task_ids（挂在它名下的角色任务，按 task.missionId 归属）、failed_task_ids、ready_to_advance（编组已 done，或名下任务全终态且无 failed）、'
      + 'blockers[]（还挡着段的在办 / 失败任务，失败带 failure_code）—— 阶段与任务的归属一眼可查，不用再拿 stratix_mission status + stratix_task list 拼两跳。',
  ].join('\n'),
  inputSchema: pipelineQueryTool.inputSchema,
  errors: pipelineQueryTool.errors,
  readOnly: true,
  handler: async (args, host) => {
    requirePipelinePort(host);
    const result = await pipelineQueryTool.handler(args, host);
    const data = (result.structuredContent as { data?: Record<string, unknown> } | undefined)?.data;
    if (!data) return result;
    const world = host.getWorldState();
    const missions = world.missions ?? [];
    const tasks = world.tasks ?? [];
    // 阶段事实从**端口的原对象**算（MissionPipeline.segments 是 core 形状，missionId 在）——
    //   不把旧面回执里的 snake 视图当 core 段对象用（视图键是 mission_id，拿它读 missionId = undefined，
    //   归属会全空）。旧面回执只供旧面两键（id / title / created_at / updated_at）原样保留。
    const coreById = new Map(host.missionPipelines!.listPipelines().map((pipeline) => [pipeline.id, pipeline] as const));
    const withFacts = async (view: unknown): Promise<Record<string, unknown>> => {
      if (view === null || typeof view !== 'object' || Array.isArray(view)) return {};
      const record = view as Record<string, unknown>;
      const core = typeof record['id'] === 'string' ? coreById.get(record['id']) : undefined;
      if (!core) return record;
      const facts = await stagesFactsOf(core.segments, missions, tasks, host);
      return { ...record, segments: segmentsWithFacts(core.segments, facts) };
    };
    const single = data['pipeline'];
    if (single !== null && typeof single === 'object' && !Array.isArray(single)) {
      const pipeline = await withFacts(single);
      return mapToolResultData(result, (inner) => ({ ...inner, pipeline }));
    }
    const list = data['pipelines'];
    if (Array.isArray(list)) {
      const pipelines = await Promise.all(list.map((item) => withFacts(item)));
      return mapToolResultData(result, (inner) => ({ ...inner, pipelines }));
    }
    return result;
  },
};

/* ────────────────────────── advance：dryRun + blockedBy ────────────────────────── */

export const pipelineAdvanceS3Tool: ToolSpec = {
  name: 'stratix_pipeline_advance_s3',
  domain: 'pipeline',
  verb: 'advance',
  order: 30.6,
  description: [
    ...pipelineAdvanceTool.description.split('\n'),
    'dryRun（S3 T2）：dry_run=true 只算不激活 —— 跑 core 的纯归约（哪几段会收尾、哪段会轮到激活、哪些激活会被闸挡），零写入；'
      + '回执带 dry_run=true、would_activate[]、would_finish[]、stalled、notes、blocked_by[]。',
    'blockedBy（S3 T2 · 设计 §2.0「被拒附 blockedBy」）：本轮该激活的段被闸挡时逐条给结构化拒因 —— '
      + 'dependency_unmet（missing_dependency_ids）/ wip_full（count / limit / occupants）/ stage_has_failed_tasks（task_ids，处置 = retry / reopen 失败单或 mission reopen 后重派）/ mission_missing；'
      + '真拒但判不出拒因时 activation_refused（note 指路日志与熔断面），不回空表冒充「没有闸」；'
      + '推进本身落地（段已对齐 active）所以 ok 仍为 true，拒因是下一步处置的依据；activated[] = 本轮真的过了确认的编组任务。',
  ].join('\n'),
  inputSchema: {
    ...pipelineAdvanceTool.inputSchema,
    properties: {
      ...pipelineAdvanceTool.inputSchema.properties,
      dry_run: {
        type: 'boolean',
        description: '只算不激活（缺省 false）：true 时跑纯归约预览推进结果与拒因，零写入。',
      },
    },
    required: pipelineAdvanceTool.inputSchema.required,
    additionalProperties: false,
  },
  errors: pipelineAdvanceTool.errors,
  readOnly: false,
  handler: async (args, host) => {
    const pipelineId = requireString(args, 'pipeline_id');
    const dryRun = optionalBoolean(args, 'dry_run', false);
    const port = requirePipelinePort(host);
    const pipeline = port.getPipeline(pipelineId);
    if (!pipeline) {
      // 与旧面同一句同一个码（pipeline_not_found 字节不变）—— 交给旧面 handler 抛。
      return pipelineAdvanceTool.handler(args, host);
    }
    const rest: Record<string, unknown> = { ...args };
    delete rest['dry_run'];

    const world = host.getWorldState();
    const missions = world.missions ?? [];
    const tasks = world.tasks ?? [];
    const preview = missionPipelineAdvance(pipeline, phaseReaderOf(missions));
    if (!preview.ok) return pipelineAdvanceTool.handler(rest, host);

    if (dryRun) {
      const facts = await stagesFactsOf(preview.pipeline.segments, missions, tasks, host);
      const blockedBy = preview.toActivate.flatMap((missionId) => activationBlockers(missionId, missions, tasks));
      const wouldFinish = preview.pipeline.segments
        .filter((segment, index) => segment.status === 'done' && pipeline.segments[index]?.status !== 'done')
        .map((segment) => segment.missionId);
      // 视图用旧面同一份投影函数（snake 键 created_at / updated_at 与真推回执同形）；段列表换成归约预览的。
      const dryRunView = pipelineViewOf({ ...pipeline, segments: preview.pipeline.segments });
      return toToolResult({
        ok: true,
        data: {
          pipeline: { ...dryRunView, segments: segmentsWithFacts(preview.pipeline.segments, facts) },
          stalled: preview.stalled,
          dry_run: true,
          would_activate: [...preview.toActivate],
          would_finish: wouldFinish,
          activated: [],
          blocked_by: blockedBy,
          notes: [...preview.notes],
          next: blockedBy.length > 0
            ? '按 blocked_by 逐条处置（补依赖 / 收尾或叫停一条在办任务腾名额 / retry 或 reopen 失败单）后再 stratix_pipeline advance。'
            : '预览无可挡之闸：stratix_pipeline advance（不带 dry_run）即真推。',
        },
      });
    }

    // 真推：旧面 handler（含 pipeline_not_found 抛出）；推完按**实际结局**反推被挡的候选段。
    const result: ToolCallResult = await pipelineAdvanceTool.handler(rest, host);
    const after = port.getPipeline(pipelineId) ?? pipeline;
    const afterMissions = host.getWorldState().missions ?? [];
    const afterTasks = host.getWorldState().tasks ?? [];
    const activated: string[] = [];
    const blockedBy: PipelineAdvanceBlocker[] = [];
    for (const missionId of preview.toActivate) {
      const phase = phaseReaderOf(afterMissions)(missionId);
      if (phase !== undefined && phase !== 'draft' && phase !== 'pending') {
        activated.push(missionId);
        continue;
      }
      // 仍停在 draft / pending = confirm 被 core 拒：按同一批纯判据归因（真闸在 decideMission，这里只解释结局）。
      //   段内失败任务不是 confirm 的闸（它挡的是段收尾）⇒ 归因时剔掉，只剩真正的闸；一个建模过的闸都判不出时
      //   如实给 activation_refused（空表会被读成「没有闸」，而事实是「没激活」—— 不许撒这种谎）。
      const reasons = activationBlockers(missionId, afterMissions, afterTasks);
      const gateReasons = reasons.filter((item) => item.reason !== 'stage_has_failed_tasks');
      blockedBy.push(...(gateReasons.length > 0 ? gateReasons : reasons));
      if (gateReasons.length === 0) {
        blockedBy.push({
          reason: 'activation_refused',
          mission_id: missionId,
          note: 'confirm 被拒但不在建模的闸里（依赖 / 在制）：查 service 日志的 Notice（在制容量门 / 依赖门 / 超预算停显确认都会留痕）定位真闸后重试。',
        });
      }
    }
    const facts = await stagesFactsOf(after.segments, afterMissions, afterTasks, host);
    return mapToolResultData(result, (inner) => ({
      ...inner,
      pipeline: { ...(inner['pipeline'] as Record<string, unknown>), segments: segmentsWithFacts(after.segments, facts) },
      dry_run: false,
      activated,
      blocked_by: blockedBy,
    }));
  },
};
