import { GAP_LEDGER_DEFAULT_LIMIT, type GapLedgerAggregate } from '../../../app/services/gap-ledger';
import type {
  RequirementGateKind,
  RequirementGateStatus,
} from '../../../app/services/requirement-gate';
import type { TaskResultEnvelope } from '../../../app/services/task-result';
import {
  buildMissionQueue,
  isTerminalPhase,
  missionPriorityOf,
  type MissionQueue,
} from '../../../core/mission';
import { filterInstanceScope } from '../../../core/project/entity-scope';
import {
  DEFAULT_INSTANCE_ID,
  DEFAULT_MISSION_WIP_LIMIT,
  DEFAULT_TASK_TIMEOUT_MS,
  type CharacterTask,
  type MissionPhase,
  type MissionView,
  type WorldState,
} from '../../../core/types';
import { optionalInteger, optionalString } from '../args';
import { toToolResult } from '../envelope';
import type { McpHost, ToolSpec } from '../types';

const MAX_WIP_LIMIT = 100;

function readInstanceId(args: Readonly<Record<string, unknown>>, state: WorldState): string {
  return optionalString(args, 'instance_id') ?? state.activeInstanceId ?? DEFAULT_INSTANCE_ID;
}

function readWipLimit(args: Readonly<Record<string, unknown>>): number {
  return optionalInteger(args, 'wip_limit', { min: 0, max: MAX_WIP_LIMIT })
    ?? DEFAULT_MISSION_WIP_LIMIT;
}

function missionItem(mission: MissionView) {
  return {
    id: mission.id,
    title: mission.title,
    phase: mission.phase,
    priority: missionPriorityOf(mission),
    created_at: mission.createdAt,
  };
}

/**
 * 就绪队列里可确认的条目：**已拆解的父任务（带 decomposition 审计记录）不列**（task_1796772010500_5）——
 * 它的活已经分给子任务，自己只做聚合验收；要推进的是它的 pending 子任务。
 * why 只过滤清单、不动计数：in_progress 数的是 confirmed / running，与 pending 清单无关；
 * wip 已满时队列本来就为空，过滤不改变「在制已满」的如实读数。
 */
function confirmableReady(queue: MissionQueue): readonly MissionView[] {
  return queue.ready.filter((mission) => !mission.decomposition);
}

function readyData(queue: MissionQueue) {
  const items = confirmableReady(queue);
  return {
    instance_id: queue.instanceId,
    in_progress: queue.inProgress,
    wip_limit: queue.limit,
    capacity_available: Math.max(0, queue.limit - queue.inProgress),
    returned: items.length,
    items: items.map(missionItem),
  };
}

export const missionReadyTool: ToolSpec = {
  name: 'stratix_mission_ready',
  domain: 'mission',
  verb: 'ready',
  order: 10.1,
  description: [
    '读取一个项目实例的可开工 mission 就绪队列。',
    '何时用：选择下一条应确认的 pending mission，或确认当前在制是否已满。',
    '何时不用：查单条任务详情用 stratix_mission_status；查项目完整进度用 stratix_copilot_status。',
    '边界：只读且按 instance_id 隔离；只返回依赖已满足的 pending，按 P0→P3、createdAt、id 稳定排序。',
    '已拆解的父任务（带 decomposition 记录）不在队列里 —— 它的活已分给子任务，自己只做聚合验收；要确认开工的是它的 pending 子任务（用 stratix_mission_status 读 children）。',
    'wip_limit 缺省 2，可为 0..100；在制达到上限时 items 为空，并如实返回 in_progress 与 wip_limit，不改任何任务状态。',
    '错误：invalid_arguments / internal_error。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      instance_id: { type: 'string', description: '项目实例 id；缺省为当前活跃实例，无活跃实例时为默认沙盒。' },
      wip_limit: {
        type: 'integer', minimum: 0, maximum: MAX_WIP_LIMIT, default: DEFAULT_MISSION_WIP_LIMIT,
        description: '同时在制的 confirmed/running mission 上限，缺省 2。',
      },
    },
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'internal_error'],
  readOnly: true,
  handler: (args, host) => {
    const state = host.getWorldState();
    const queue = buildMissionQueue(state.missions, readInstanceId(args, state), readWipLimit(args));
    return toToolResult({ ok: true, data: readyData(queue) });
  },
};

function latestCoreTask(tasks: readonly CharacterTask[]): CharacterTask | null {
  return [...tasks].sort((a, b) => {
    const activity = (b.endedAt ?? b.startedAt ?? b.createdAt) - (a.endedAt ?? a.startedAt ?? a.createdAt);
    if (activity !== 0) return activity;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  })[0] ?? null;
}

async function latestDelivery(host: McpHost, state: WorldState, instanceId: string) {
  const tasks = filterInstanceScope(state.tasks ?? [], instanceId);
  let result: TaskResultEnvelope | null = null;
  if (host.taskResults) {
    const page = await host.taskResults.list({ view: 'done', instanceId, limit: 1 });
    result = page.tasks[0] ?? null;
  }
  const completed = tasks.filter((task) => task.status === 'completed');
  const task = latestCoreTask(result ? tasks.filter((item) => item.id === result.taskId) : completed);
  if (!result && !task) return null;
  return {
    task_id: result?.taskId ?? task!.id,
    status: result?.status ?? task!.status,
    ended_at: task?.endedAt ?? null,
    summary: task?.output.trim() || null,
    result_available: result !== null,
    hint: `用 stratix_task_result 读取 task_id=${result?.taskId ?? task!.id} 的完整结果信封`,
  };
}

function timeoutRisks(tasks: readonly CharacterTask[], now: number) {
  return tasks.flatMap((task) => {
    if (task.status !== 'running' || task.startedAt === null) return [];
    const timeoutMs = task.timeoutMs ?? DEFAULT_TASK_TIMEOUT_MS;
    const elapsedMs = now - task.startedAt;
    if (elapsedMs < timeoutMs) return [];
    return [{
      task_id: task.id,
      mission_id: task.missionId ?? null,
      started_at: task.startedAt,
      timeout_ms: timeoutMs,
      elapsed_ms: elapsedMs,
      overdue_ms: elapsedMs - timeoutMs,
    }];
  });
}

type GapLedgerSection =
  | { readonly status: 'not_available'; readonly reason: string }
  | { readonly status: 'unavailable'; readonly reason: string }
  | { readonly status: 'available' } & GapLedgerAggregate;

/**
 * 缺口账本段（mission_1796653799589_22 K2）：available / unavailable（读失败不吞）/ not_available（本进程没有账本）。
 * why 读失败不吞：坏账本如果报成「Top N 为空」，副驾就会说「没有缺口」—— 那是最贵的一种谎。
 */
function gapLedgerSection(host: McpHost, instanceId: string, now: number): GapLedgerSection {
  if (!host.gapLedger) {
    return { status: 'not_available', reason: '本进程没有缺口账本存储（未接 dataDir 的宿主）' };
  }
  try {
    return {
      status: 'available',
      ...host.gapLedger.summary({ limit: GAP_LEDGER_DEFAULT_LIMIT, instanceId, now }),
    };
  } catch (error) {
    return { status: 'unavailable', reason: error instanceof Error ? error.message : String(error) };
  }
}

/** 一道还没通过的需求门（requirement_gates 段的条目）：账本事实 + 世界态里的标题 / 相位。
 *  终态 / 已删除任务上的门在成段前就被过滤掉（见 requirementGatesSection），所以这里的 title / phase 实际不会是 null；
 *  类型保留 null 是为了不改动读这一段的调用方。 */
interface RequirementGateItem {
  readonly mission_id: string;
  readonly kind: RequirementGateKind;
  readonly status: RequirementGateStatus;
  readonly questions: readonly string[];
  readonly gaps: readonly string[];
  readonly title: string | null;
  readonly phase: MissionPhase | null;
}

type RequirementGatesSection =
  | { readonly status: 'not_available'; readonly reason: string }
  | {
      readonly status: 'available';
      readonly count: number;
      /** 被终态 / 已删除过滤掉的门数（mission_1796698998842_32 R1）；没有也是如实的 0。 */
      readonly omitted_terminal: number;
      readonly open: readonly RequirementGateItem[];
    };

/**
 * 需求门段（mission_1796617749310_16 R2）：available（列出**未通过**的门 —— 哪道门在等回答、哪道门打回了什么）/
 * not_available（本进程没有账本）。
 * why 没有读失败分支：账本只在启动时读一次文件（读不了在启动时就抛），之后 `listOpen` 是纯内存投影。
 * why 不按实例过滤：门登记时记了副本，但账本的 `listOpen` 口径是全局未通过清单，本段不另加一层过滤；
 *   条目带 mission_id，副驾要按实例看时自己对照上面各段的任务 id。
 * 终态过滤（mission_1796698998842_32 R1）：`listOpen` 是账本的纯内存投影，任务收尾 / 被移除不会回头改账本
 *   （账本只追加），所以已 done / cancelled、或已从战场移除的任务上的门仍会在 `listOpen` 里 ——
 *   副驾摘要要是照列，就会一直报一条早已不在办的「待办门」。这里按世界态过滤：查不到这条任务、或相位是终态
 *   ⇒ 不列出，数量记在 `omitted_terminal`（0 也如实给）；`count` 仍等于列出的条数。
 */
function requirementGatesSection(host: McpHost): RequirementGatesSection {
  if (!host.requirementGates) {
    return { status: 'not_available', reason: '本进程没有需求门账本存储（未接 dataDir 的宿主）' };
  }
  const open = host.requirementGates.listOpen();
  const missions = new Map((host.getWorldState().missions ?? []).map((mission) => [mission.id, mission]));
  const listed = open.filter((gate) => {
    const mission = missions.get(gate.missionId);
    return mission !== undefined && !isTerminalPhase(mission.phase);
  });
  return {
    status: 'available',
    count: listed.length,
    omitted_terminal: open.length - listed.length,
    open: listed.map((gate) => ({
      mission_id: gate.missionId,
      kind: gate.kind,
      status: gate.status,
      questions: [...gate.questions],
      gaps: [...gate.gaps],
      title: missions.get(gate.missionId)?.title ?? null,
      phase: missions.get(gate.missionId)?.phase ?? null,
    })),
  };
}

export const copilotStatusTool: ToolSpec = {
  name: 'stratix_copilot_status',
  domain: 'copilot',
  verb: 'status',
  order: 10.2,
  description: [
    '一次读取一个项目实例的副驾进度摘要：ready/running/blocked/done、在制、driver、最近交付与风险。',
    '何时用：副驾汇报项目进展或定位依赖阻断；何时不用：取完整结果信封用 stratix_task_result。',
    '边界：只读、按 instance_id 隔离，wip_limit 缺省 2；blocked 项带未满足依赖的 id、标题与相位。',
    'ready 段与 stratix_mission_ready 同口径：已拆解的父任务（带 decomposition 记录）不列，它的活已分给子任务。',
    '缺口账本：gap_ledger 段给出本实例被拒最多的工具 / 错误码（Top 10）与最近样例；读不到时如实报 unavailable，不表示没有缺口。',
    '需求门：requirement_gates 段列出还没通过的需求门（哪道门在等回答、哪道门打回了什么，带任务的标题与相位）；已收尾（done / cancelled）或已从战场移除的任务上的门不列出，数量记在 omitted_terminal；本进程没有账本时如实报 not_available，不表示没有门。',
    '超时风险由 running task 的 startedAt 与 timeoutMs 现算。越界和预算将尽当前无结构化事实，',
    '对应风险集合恒为空，并在 risk_capabilities 中明确标为 not_available，不表示已经检测通过。',
    '错误：invalid_arguments / internal_error。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      instance_id: { type: 'string', description: '项目实例 id；缺省为当前活跃实例，无活跃实例时为默认沙盒。' },
      wip_limit: {
        type: 'integer', minimum: 0, maximum: MAX_WIP_LIMIT, default: DEFAULT_MISSION_WIP_LIMIT,
        description: '同时在制的 confirmed/running mission 上限，缺省 2。',
      },
    },
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'internal_error'],
  readOnly: true,
  handler: async (args, host) => {
    const state = host.getWorldState();
    const instanceId = readInstanceId(args, state);
    const queue = buildMissionQueue(state.missions, instanceId, readWipLimit(args));
    const missions = filterInstanceScope(state.missions, instanceId);
    const running = missions.filter((mission) => mission.phase === 'confirmed' || mission.phase === 'running');
    const done = missions.filter((mission) => mission.phase === 'done');
    const driver = host.drivers?.get(instanceId) ?? null;
    const delivery = await latestDelivery(host, state, instanceId);
    const risks = timeoutRisks(filterInstanceScope(state.tasks ?? [], instanceId), Date.now());
    return toToolResult({
      ok: true,
      data: {
        instance_id: instanceId,
        ready: { count: confirmableReady(queue).length, items: confirmableReady(queue).map(missionItem) },
        running: { count: running.length, items: running.map(missionItem) },
        blocked: {
          count: queue.blocked.length,
          items: queue.blocked.map((blockage) => ({
            ...missionItem(blockage.mission),
            blocked_by_dependencies: blockage.dependencies.map((dependency) => ({
              id: dependency.id,
              title: dependency.title,
              phase: dependency.phase,
            })),
          })),
        },
        done: { count: done.length, items: done.map(missionItem) },
        in_progress: queue.inProgress,
        wip_limit: queue.limit,
        driver: driver ? {
          instance_id: driver.instanceId,
          driver: driver.driver,
          updated_at: driver.updatedAt,
        } : null,
        latest_delivery: delivery,
        risks: {
          timeout: risks,
          out_of_bounds: [],
          budget_near_limit: [],
        },
        risk_capabilities: {
          timeout: { status: 'available' },
          out_of_bounds: { status: 'not_available', reason: '写范围结构化事实由 M2 提供' },
          budget_near_limit: { status: 'not_available', reason: '当前没有结构化预算用量数据' },
        },
        gap_ledger: gapLedgerSection(host, instanceId, Date.now()),
        requirement_gates: requirementGatesSection(host),
      },
    });
  },
};
