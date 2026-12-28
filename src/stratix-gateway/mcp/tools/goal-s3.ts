/**
 * 文件职责：S3 T2（task_1798466215231_11 · docs/design/mcp-surface-final-spec.md §6 必含清单组 6）——
 *   `stratix_goal` 域工具的联动闭环件：
 *   ① link（新增）：`link{taskId, missionId}` —— 任务上的 goal 与编组任务显式绑定（一任务一 goal，一 goal 可绑多编组，
 *      设计 §4.3），绑定事实进 `<dataDir>/goal-links.jsonl`（同一对幂等：重复绑定不重复记行，回执标 already_linked）。
 *      两个被绑实体都先**查存在**（goal 走 goalService.describeGoal、编组走世界态名册），不存在不记。
 *   ② get（增强，路由目标换成本件）：旧面回执 + `linked_mission_ids[]` / `linked_missions[]{mission_id, phase, title}`
 *      —— 从同一份绑定台账读回（编组已被挤出世界态时 phase=null，如实）。
 * 输入：link = task_id + mission_id（+ 可选 driver 身份，只进留痕）；get 同旧面。
 * 输出：旧面同形回执 `{ok:true, data:{task_id, …}}`（v3 信封桥接具名主键 taskId）。
 * 禁止事项：
 *   1. 在这里改 core 的 goal 相位 / 给 MissionView 开 goal 字段 —— 绑定是编排面留痕，台账是它在盘上的唯一落点；
 *   2. 绑不存在的实体 —— 任一侧不存在就拒（goal_not_found / mission_not_found），不记半截绑定；
 *   3. 无落盘目录还「绑」—— 目录是前置条件（不留内存-only 绑定）。
 *
 * 不在本件：goal.close（GoalPhase 无 closed、closed 后拒 propose/advance 的裁决在 app 层 goal-service ——
 *   语义裁决面在 core/app，本单合同只有 mcp/**；已走合同提问通道，未获扩域则不交付，不立假相位）。
 *
 * @since task_1798466215231_11（S3 T2 · mission_1798465007636_5）。
 */

import { DEFAULT_EXTERNAL_TASK_DRIVER, normalizeTaskDriver } from '../../../core/task';
import { optionalString, requireString } from '../args';
import { McpToolError, toToolResult } from '../envelope';
import type { McpHost, ToolSpec } from '../types';

import { goalGetTool } from './goal';
import { appendGoalLink, readGoalLinksOfTask } from './goal-links-ledger';
import { mapToolResultData } from './s3-shared';

/** goal 服务缺失的统一失败（stdio 等宿主；与 tools/goal.ts 同一句）。 */
function requireGoalService(host: McpHost): NonNullable<McpHost['goalService']> {
  if (!host.goalService) {
    throw new McpToolError('internal_error', 'goal 爬山服务未接入本进程', {
      hint: '需要与 goal 服务同进程的 gateway MCP 端点；没有 goal 服务的宿主不提供 goal 工具',
    });
  }
  return host.goalService;
}

/** 绑定台账里的 (task, mission) 对 → 回执里的编组视图（编组已不在世界态 ⇒ phase null，不编）。 */
function linkedMissionViews(host: McpHost, links: ReadonlyArray<{ readonly mission_id: string }>): Array<Record<string, unknown>> {
  const missions = host.getWorldState().missions ?? [];
  return links.map((link) => {
    const mission = missions.find((item) => item.id === link.mission_id);
    return {
      mission_id: link.mission_id,
      phase: mission?.phase ?? null,
      title: mission?.title ?? null,
    };
  });
}

/* ────────────────────────── link：goal ↔ 编组 显式绑定 ────────────────────────── */

export const goalLinkTool: ToolSpec = {
  name: 'stratix_goal_link',
  domain: 'goal',
  verb: 'link',
  order: 29.95,
  description: [
    '把一条任务上的 goal 与一条编组任务（mission）**显式绑定**（一任务一 goal、一 goal 可绑多条编组）：之后 stratix_goal get 读回 linked_mission_ids / linked_missions，'
      + 'goal 与编组的联动不再靠文本双写。',
    '何时用：一条 goal 的落地要靠某条编组推进（Q9 联动闭环）；接手时想知道这份 goal 在哪些编组上落过。',
    '何时不用：要把 goal 挂到任务上 —— goal 随任务派单挂载（先有带 goal 的任务）；要聚合多条 goal —— 用 stratix_program；要收口一份 goal —— close 不在本批（见 get 说明）。',
    '边界：goal 以任务为键（task_id 必须是挂着 goal 的那条任务，否则 goal_not_found）；编组必须在册（mission_not_found）；'
      + '同一对幂等（重复绑定不重复记行，回执 already_linked=true）；绑定的编组后来被挤出世界态 ⇒ get 读回 phase=null，如实；'
      + '需要本进程有落盘目录（没有目录不绑：internal_error）；driver（发起方身份）只进留痕，不设活跃性闸（与 goal 域既有写面同口径）。',
    '留痕：绑定台账 <dataDir>/goal-links.jsonl（task_id / mission_id / 时刻 / 发起方；500 行滚动）。',
    '错误：goal_not_found / mission_not_found / invalid_arguments / internal_error（无 goal 服务 / 无落盘目录 / 台账落盘失败）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      task_id: { type: 'string', minLength: 1, description: '挂着 goal 的任务 id（stratix_goal get 的那一个）。' },
      mission_id: { type: 'string', minLength: 1, description: '要绑定的编组任务 id（stratix_mission status 可查）。' },
      driver: {
        type: 'string',
        minLength: 1,
        maxLength: 100,
        description: '发起方 driver 身份（只进留痕）；缺省使用当前 MCP 端点身份。',
      },
    },
    required: ['task_id', 'mission_id'],
    additionalProperties: false,
  },
  errors: ['goal_not_found', 'mission_not_found', 'invalid_arguments', 'internal_error'],
  readOnly: false,
  handler: async (args, host) => {
    const taskId = requireString(args, 'task_id');
    const missionId = requireString(args, 'mission_id');
    const rawDriver = optionalString(args, 'driver');
    const driver = rawDriver !== undefined ? normalizeTaskDriver(rawDriver) : (host.defaultDriver ?? DEFAULT_EXTERNAL_TASK_DRIVER);
    if (!driver) throw new McpToolError('invalid_arguments', 'driver 不能含空白或控制字符，且最长 100 字');

    // 两个被绑实体先查存在（goal 以任务为键；编组在世界态名册）。
    const service = requireGoalService(host);
    const described = await service.describeGoal(taskId);
    if (!described.ok) throw new McpToolError(described.code, described.message);
    const mission = (host.getWorldState().missions ?? []).find((item) => item.id === missionId);
    if (!mission) {
      throw new McpToolError('mission_not_found', `编组任务「${missionId}」不存在`, {
        hint: '用 stratix_mission status 列出编组任务，确认 id',
      });
    }
    const dataDir = host.dataDir;
    if (!dataDir) {
      throw new McpToolError('internal_error', '本进程没有落盘目录，绑定无法留痕（设计 §9.1：无内存-only 状态），未绑定', {
        hint: '绑定台账随 service 进程的 dataDir 落盘；stdio 等宿主没有这个目录',
      });
    }

    const existing = await readGoalLinksOfTask(dataDir, taskId);
    const already = existing.find((link) => link.mission_id === missionId);
    const at = already?.at ?? Date.now();
    if (!already) {
      try {
        await appendGoalLink(dataDir, { kind: 'goal_link', task_id: taskId, mission_id: missionId, at, by: driver });
      } catch (error) {
        throw new McpToolError('internal_error', `绑定台账落盘失败：${error instanceof Error ? error.message : String(error)}`, {
          hint: '查 dataDir 的磁盘与权限后重试（幂等：重试不会重复记行）',
        });
      }
    }
    const links = already ? existing : [...existing, { kind: 'goal_link' as const, task_id: taskId, mission_id: missionId, at, by: driver }];
    return toToolResult({
      ok: true,
      data: {
        task_id: taskId,
        mission_id: missionId,
        linked: true,
        already_linked: already !== undefined,
        at,
        by: already?.by ?? driver,
        goal_phase: described.goal.phase,
        mission_phase: mission.phase,
        linked_mission_ids: links.map((link) => link.mission_id),
        poll: { tool: 'stratix_goal', args: { action: 'get', task_id: taskId } },
      },
    });
  },
};

/* ────────────────────────── get：旧面快照 + 绑定读回 ────────────────────────── */

export const goalGetS3Tool: ToolSpec = {
  name: 'stratix_goal_get_s3',
  domain: 'goal',
  verb: 'get',
  order: 29.94,
  description: [
    ...goalGetTool.description.split('\n'),
    '联动读回（S3 T2 · 设计 §4.3）：回执多带 linked_mission_ids[]（这份 goal 显式绑定过的编组任务 id）与 linked_missions[]{mission_id, phase, title}；'
      + '没绑过 = 空数组（不是「没有 goal」）；编组已被挤出世界态时 phase / title 为 null，如实。',
    '不在本批：close（收口）—— core 的 GoalPhase 只有 climbing / converged / stalled / aborted，没有 closed，'
      + 'closed 后拒 propose / advance 的裁决也不在网关层；语义裁决面在 core/app，本单未获扩域 ⇒ 不立假相位，待后续单。',
  ].join('\n'),
  inputSchema: goalGetTool.inputSchema,
  errors: goalGetTool.errors,
  readOnly: true,
  handler: async (args, host) => {
    const result = await goalGetTool.handler(args, host);
    const taskId = requireString(args, 'task_id');
    const links = host.dataDir ? await readGoalLinksOfTask(host.dataDir, taskId) : [];
    return mapToolResultData(result, (data) => ({
      ...data,
      linked_mission_ids: links.map((link) => link.mission_id),
      linked_missions: linkedMissionViews(host, links),
    }));
  },
};
