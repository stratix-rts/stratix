/**
 * 文件职责：S3 T4（task_1798476695694_22 · docs/design/mcp-surface-final-spec.md §6 组 5）——
 *   `stratix_mission` 域工具的两个新 action 的实现件：resume（挂起恢复）/ events（挂起事件读面）。
 *   两件**只进域路由表**（tools/domain.ts MISSION_ROUTES），不进 DEFAULT_MCP_TOOLS —— tools/list
 *   工具数不变，编排面经 `stratix_mission{action:…}` 调用。
 *
 * why 不是 halt 的重写：既有 `stratix_mission_halt` 的语义是「非终态 → cancelled 终态墓碑」
 *   （不可逆，总线 mission.cancel），逐字不动（旧回执形状 = 提示词缓存的一部分）。可逆挂起
 *   走相位机的 `suspend` 动作 → halted 相位（工具面入口见 tools/mission-suspend.ts —— 挂起
 *   是独立 action，不是 halt 的参数变体），恢复走本件的 `resume`（halted → haltedFrom 记下的
 *   原相位）。旧 halt 工具与 MISSION_ROUTES.halt 保留。
 *
 * events 是挂起插曲的**事件读面**：从检查点履历里按 `since` 过滤挂起 / 恢复两行
 *   （审计正文前缀即过滤器，判据单一出处 = missionHaltedAuditNote 的固定前缀）。
 *
 * @since task_1798476695694_22（S3 T4 · §6 组 5 mission.resume / mission.events）。
 */

import { MAX_MISSION_CHECKPOINTS } from '@stratix-rts/task-engine';

import { optionalInteger, optionalString, requireString } from '../args';
import { McpToolError, toToolResult } from '../envelope';
import type { McpHost, ToolSpec } from '../types';

/** 挂起写面缺失的统一失败（stdio 等夹具宿主）。 */
function requireMissionLifecycle(host: McpHost): NonNullable<McpHost['missionLifecycle']> {
  if (!host.missionLifecycle) {
    throw new McpToolError('internal_error', '编组挂起 / 恢复写面未接入本进程', {
      hint: '需要与 lifecycle 写面同进程的 gateway MCP 端点；没有写面的宿主不提供 resume 动作',
    });
  }
  return host.missionLifecycle;
}

/** 挂起 / 恢复审计检查点的正文前缀（判据单一出处 = missionHaltedAuditNote / resume 检查点的固定文案）。 */
const HALTED_NOTE_PREFIX = '叫停（halted）：';
const RESUME_NOTE_PREFIX = '挂起恢复（resume）：';

/** events 单条投影。 */
interface MissionHaltEventView {
  readonly at: number;
  readonly note: string;
}

/** 检查点履历 → 挂起插曲行（尾截到 core 上限，再按 since 过滤；since 缺省 = 全量）。 */
function haltEventsOf(
  mission: { readonly checkpoints?: readonly { at: number; note: string }[] },
  since: number | undefined,
): readonly MissionHaltEventView[] {
  const bounded = (mission.checkpoints ?? []).slice(-MAX_MISSION_CHECKPOINTS);
  return bounded
    .filter((checkpoint) => checkpoint.note.startsWith(HALTED_NOTE_PREFIX) || checkpoint.note.startsWith(RESUME_NOTE_PREFIX))
    .filter((checkpoint) => since === undefined || checkpoint.at >= since)
    .map((checkpoint) => ({ at: checkpoint.at, note: checkpoint.note }));
}

/**
 * `stratix_mission_resume`（域路由 `resume`）—— 挂起恢复：halted → haltedFrom 记下的原相位，
 * 级联解冻名下 hold 在位的角色任务（hold-resume 清账回原态）。suspend 的配对恢复（入口见
 * tools/mission-suspend.ts）。相位机拒（非 halted / 终态）⇒ illegal_transition；
 * 编组不存在 ⇒ mission_not_found。
 */
export const missionResumeTool: ToolSpec = {
  name: 'stratix_mission_resume',
  domain: 'mission',
  verb: 'resume',
  order: 29.91,
  description: [
    '编组挂起恢复：把一条 halted（可逆挂起）的编组任务恢复回挂起前的相位（running / confirmed / awaiting_review），',
    '同时把它名下因挂起级联被冻结的角色任务逐条解冻（hold 清账、状态回原值）。',
    '何时用：父会话决定让挂起的单继续跑；或 halt 时带了 haltPolicy（onTimeout=resume）想手动提前恢复。',
    '何时不用：编组没挂起（resume 只认 halted 相位，其它相位报 illegal_transition）；想彻底叫停 —— 那是 stratix_mission halt（cancelled 终态墓碑，不可逆）。',
    '边界：恢复相位由相位机的 haltedFrom 记账决定，不传入参指定；恢复检查点自动留痕（挂起是一场完整插曲）。',
    '错误：mission_not_found / illegal_transition / internal_error（宿主没挂挂起写面）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      mission_id: { type: 'string', minLength: 1, description: '编组任务 id（相位为 halted 的那一条）。' },
      reason: { type: 'string', maxLength: 500, description: '恢复原因（可选；进恢复检查点留痕）。' },
    },
    required: ['mission_id'],
    additionalProperties: false,
  },
  errors: ['mission_not_found', 'illegal_transition', 'internal_error'],
  readOnly: false,
  handler: async (args, host) => {
    const missionId = requireString(args, 'mission_id');
    const reason = optionalString(args, 'reason');
    const lifecycle = requireMissionLifecycle(host);
    const outcome = lifecycle.resumeMission(missionId, ...(reason !== undefined ? [{ reason }] : []));
    if (!outcome.ok) {
      if (outcome.code === 'not-found') {
        throw new McpToolError('mission_not_found', outcome.message ?? `编组任务「${missionId}」不存在`);
      }
      throw new McpToolError('illegal_transition', outcome.message ?? `编组任务「${missionId}」不接受恢复`);
    }
    const mission = outcome.value!;
    return toToolResult({
      ok: true,
      data: {
        mission_id: mission.id,
        action: 'resumed',
        phase: mission.phase,
        title: mission.title,
        tasks_resumed: (host.getWorldState().tasks ?? []).filter(
          (task) => task.missionId === mission.id && task.hold === undefined,
        ).length,
        poll: { tool: 'stratix_mission', args: { action: 'status', mission_id: mission.id } },
      },
    });
  },
};

/**
 * `stratix_mission_events`（域路由 `events`）—— 挂起插曲读面：mission_id 必填，回执 =
 *   `mission`（id / title / phase / halted_at / halt_policy）+ `events[]`（检查点履历里的
 *   叫停 / 恢复行，旧 → 新；`since` 毫秒可选）。只读。
 */
export const missionEventsTool: ToolSpec = {
  name: 'stratix_mission_events',
  domain: 'mission',
  verb: 'events',
  order: 29.92,
  description: [
    '编组挂起事件读面：读一条编组任务检查点履历里的挂起插曲（叫停行「叫停（halted）：…」与恢复行「挂起恢复（resume）：…」，旧 → 新），',
    '可选 since（毫秒时刻）只看之后的行。回执另带该单当前的挂起面快照（phase / halted_at / halt_policy）。',
    '何时用：排「这单为什么停了 / 什么时候恢复的」；编排循环想对挂起面做增量巡检（记住上次的时刻，下次带 since）。',
    '何时不用：要全量记账行 —— 用 stratix_mission status（checkpoints 全量）；要角色任务级的挂起留痕 —— 用 stratix_task get。',
    '边界：只读 —— 不改相位、不写台账；events 只投影挂起 / 恢复两词开头的行（尾截 64 条后过滤，与 status 同款体积纪律）。',
    '错误：mission_not_found / invalid_arguments。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      mission_id: { type: 'string', minLength: 1, description: '编组任务 id。' },
      since: { type: 'integer', minimum: 0, description: '只回 at >= since（毫秒）的事件；缺省 = 全量。' },
    },
    required: ['mission_id'],
    additionalProperties: false,
  },
  errors: ['mission_not_found', 'invalid_arguments'],
  readOnly: true,
  handler: async (args, host) => {
    const missionId = requireString(args, 'mission_id');
    const since = optionalInteger(args, 'since', { min: 0 });
    const mission = (host.getWorldState().missions ?? []).find((item) => item.id === missionId);
    if (!mission) {
      throw new McpToolError('mission_not_found', `编组任务「${missionId}」不在名册里`, {
        hint: '名册每副本只留 100 条（在办的一条不丢）；确认 id 可用 stratix_mission status 列表模式',
      });
    }
    return toToolResult({
      ok: true,
      data: {
        mission: {
          id: mission.id,
          title: mission.title,
          phase: mission.phase,
          ...(mission.haltedAt !== undefined ? { halted_at: mission.haltedAt } : {}),
          ...(mission.haltPolicy !== undefined
            ? { halt_policy: { max_wait_sec: mission.haltPolicy.maxWaitSec, on_timeout: mission.haltPolicy.onTimeout } }
            : {}),
          ...(mission.haltedFrom !== undefined ? { halted_from: mission.haltedFrom } : {}),
        },
        events: haltEventsOf(mission, since),
      },
    });
  },
};
