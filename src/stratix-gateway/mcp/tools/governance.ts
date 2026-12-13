import { deriveGoalTitle } from '@stratix/task-engine';

import type { EvalOptimizeLoopState } from '../../../app/services/eval-optimize-loop';
import { GAP_LEDGER_DEFAULT_LIMIT, type GapLedgerAggregate } from '../../../app/services/gap-ledger';
import type {
  RequirementGateKind,
  RequirementGateState,
  RequirementGateStatus,
} from '../../../app/services/requirement-gate';
import type { TaskResultEnvelope } from '../../../app/services/task-result';
import {
  buildMissionQueue,
  buildWipOccupancy,
  isTerminalPhase,
  missionPriorityOf,
  type MissionQueue,
  type WipOccupancy,
  type WipOccupant,
} from '../../../core/mission';
import {
  buildNeedsYouSummary,
  COPILOT_EVENTS_DEFAULT_LIMIT,
  type CopilotEventPacket,
  type NeedsYouEvalLoopInput,
  type NeedsYouSummary,
} from '../../../core/needs-you';
import { filterInstanceScope, inInstanceScope } from '../../../core/project/entity-scope';
import {
  DEFAULT_INSTANCE_ID,
  DEFAULT_MISSION_WIP_LIMIT,
  DEFAULT_TASK_TIMEOUT_MS,
  type CharacterTask,
  type MissionPhase,
  type MissionView,
  type ProjectInstanceId,
  type WorldState,
} from '../../../core/types';
import { optionalInteger, optionalString } from '../args';
import { toToolResult } from '../envelope';
import type { McpHost, ToolSpec } from '../types';

// 角色名回查（在制占用明细里的「承接角色」要给人话名字）—— 与 mission.ts 同款取法。
import { characterName } from './common';
// 需求门依赖的判定信息（task_1797091811197_5）：就绪队列要认门 —— 门没过的那条**不算 ready**
//   （门真相在需求门账本里；mission.ts 从账本读出门依赖的 id / kind）。
import { gateDependencyOptions } from './mission';

/**
 * 「需要你」收件箱的**最小只读端口**（task_1796779191256_3）—— 拼装 `needs_you` 段只读这三个口：
 *   世界态（待批准任务 / pending 编组）、需求门账本、自循环读口（后两个缺省 = 宿主没接，如实报 not_available）。
 *
 * why 单独导出：界面**不能调 MCP**（那是给 agent 用的协议面），但必须读到与副驾**同一份**收件箱 ——
 *   HTTP 读口只拿这三个只读口就能走同一个拼装函数（readNeedsYou → needsYouSection），
 *   不必、也不该持有整个 McpHost（那上面挂着投递命令等写口，只读读口不该看得见）。
 * McpHost 在结构上就是它（多出的成员不碍事）：组合根把 mcpHost 直接传进来即可。
 */
export type NeedsYouReadHost = Pick<McpHost, 'getWorldState' | 'requirementGates' | 'evalLoops'>;

const MAX_WIP_LIMIT = 100;
// 越界风险只聚合本副本最近 200 条终态结果信封，命中项按记录时间倒序最多返回 20 条。
const OUT_OF_BOUNDS_WINDOW_LIMIT = 200;
const OUT_OF_BOUNDS_ITEM_LIMIT = 20;
// 任务结果存储单页最多 100 条；窗口读口用游标翻页，不把单页上限误当成聚合窗口。
const TASK_RESULT_PAGE_LIMIT = 100;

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

/**
 * 待复核（awaiting_review）的编组任务清单（@since task_1797009318241_10）——
 * 活儿干完了、等着父会话复核（合并 / 发版验证）的那一批。
 * why 单列一段而不是塞进 ready：复核**不是** worker 的活在制 —— 它不占 WIP 名额，
 * 也不该混进「可开工」的队列里让人误派活；它是一批「等人拍板」的条目，如实单列。
 */
function awaitingReviewMissions(
  missions: readonly MissionView[],
  instanceId: ProjectInstanceId,
): readonly MissionView[] {
  return filterInstanceScope(missions, instanceId).filter(
    (mission) => mission.phase === 'awaiting_review',
  );
}

/**
 * 在制占用的**明细投影**（core 的纯投影 → 回执形状；@since task_1797121255183_7）。
 *
 * why 要把「谁占着名额」摊开（真机事故 2026-12-12 00:35–00:50 的核心症状）：
 *   只报一个 `in_progress: 2 / capacity_available: 0`，调用方**看不到**那两条是谁、
 *   也**撤不掉**它们（任务侧的 id 查无、编组侧没清单）—— 数字是死的，占用是不可控的。
 *   ⇒ 这段把「被计数的那个集合」原样摊开：id、相位、占用理由、挂载任务、以及**能怎么收**。
 *   形状由 core/mission 的 buildWipOccupancy 决定（口径只有一份，见该文件头）。
 */
function occupantProjection(state: WorldState, occupant: WipOccupant) {
  return {
    id: occupant.id,
    title: occupant.title,
    phase: occupant.phase,
    priority: occupant.priority,
    created_at: occupant.created_at,
    // 编组单位（谁被这条编组占用）。
    units: [...occupant.units],
    // 承接角色（挂载任务的角色）—— 名字取自在档角色名册，查不到就是 null（如实，不编造）。
    roles: occupant.roles.map((id) => ({ id, name: characterName(state, id) })),
    // 占用理由（机器码 + 一句话人话）。
    reason: occupant.reason,
    reason_text: occupant.reason_text,
    // 名下挂载任务（终态的也在 —— 「活儿干完了但编组没收尾」要看得见）。
    tasks: occupant.tasks.map((task) => ({
      id: task.id,
      status: task.status,
      character_id: task.character_id,
      active: task.active,
    })),
    // 没收尾的挂载任务（任务通道要收的就是这几条）。
    active_task_ids: [...occupant.active_task_ids],
    // 收尾通道：每条占用者都能被收掉（任务通道 → 编组通道）。
    settle: {
      task_cancel: [...occupant.settle.task_cancel],
      mission_cancel: occupant.settle.mission_cancel,
      mission_halt: occupant.settle.mission_halt,
      note: occupant.settle.note,
    },
  };
}

/**
 * 在制占用明细段（`wip_occupants`）—— 明细 + **口径声明**（不静默）。
 *
 * ★ 口径声明为什么必须在这里（红线：与 eea1814f 的 read_scope 不打架）：
 *   占用明细的**任务侧**取自世界态（WorldState.tasks），而 `stratix_task_list` 走的是**账本**
 *   （character_tasks 表）—— 两本不是一个口径。差异如实写进回执：
 *   账本里还排队、还没进世界态的派单**不出现在**这里（它们用 `stratix_task_list` 读、
 *   `stratix_task_cancel` 撤）。不说清的话，调用方会把「明细里没有」读成「没有这活儿」。
 */
function wipOccupantsSection(state: WorldState, occupancy: WipOccupancy) {
  return {
    count: occupancy.count,
    items: occupancy.occupants.map((occupant) => occupantProjection(state, occupant)),
    read_scope: {
      instance: occupancy.instance_id,
      missions_source: 'world_state.missions',
      tasks_source: 'world_state.tasks',
      note:
        '占用明细取自世界态；账本里还没进世界态的排队单不在这段里（用 stratix_task_list 读、用 stratix_task_cancel 撤）。',
    },
  };
}

/**
 * 在制计数口径的一句话说明（回执里带，便于调用方把数字解释给别人听）。
 *
 * why 要写进回执：计数本身在 `@stratix/task-engine` 的 `buildMissionQueue` 里
 * （`inProgress` = 本副本 confirmed / running 的编组任务条数），工具层只**复述**它，
 * 不重算 —— 但口径得能被看到，否则「在制 2」是个没有解释的裸数字。
 */
const IN_PROGRESS_BASIS_NOTE =
  '在制名额数的是**编组任务（mission）**：本副本里 confirmed / running 的编组任务各占一个名额；' +
  'draft / pending（还没确认开工）、awaiting_review（活儿干完等复核）、done / cancelled（终态）都不占。' +
  '角色任务排队不单独占名额 —— 名额是它挂着的编组任务占的（明细见 wip_occupants 段）。';

function readyData(
  queue: MissionQueue,
  awaitingReview: readonly MissionView[],
  occupancy: WipOccupancy,
  state: WorldState,
) {
  const items = confirmableReady(queue);
  return {
    instance_id: queue.instanceId,
    in_progress: queue.inProgress,
    wip_limit: queue.limit,
    capacity_available: Math.max(0, queue.limit - queue.inProgress),
    returned: items.length,
    items: items.map(missionItem),
    // 待复核段（@since task_1797009318241_10）：不占在制名额、不在 ready 队列里，单列如实报。
    awaiting_review: {
      count: awaitingReview.length,
      items: awaitingReview.map(missionItem),
    },
    // 在制口径说明（@since task_1797121255183_7）：数字能被人一句话解释。
    in_progress_basis: {
      entity: 'mission',
      counted_phases: [...occupancy.counted_phases],
      source: 'world_state.missions',
      instance: queue.instanceId,
      note: IN_PROGRESS_BASIS_NOTE,
    },
    // 占用明细（@since task_1797121255183_7）：count === in_progress（用例钉死）——
    //   每个占用者都能被收掉（任务通道 → 编组通道，见每条的 settle 段）。
    wip_occupants: wipOccupantsSection(state, occupancy),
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
    '待复核段（awaiting_review）：活儿干完、等着父会话复核（合并 / 发版验证）的编组任务单列 —— 它们不占在制名额（in_progress 只数 confirmed / running），也不在就绪队列里；复核过了用 stratix_mission_complete 显式关单。',
    '已拆解的父任务（带 decomposition 记录）不在队列里 —— 它的活已分给子任务，自己只做聚合验收；要确认开工的是它的 pending 子任务（用 stratix_mission_status 读 children）。',
    'wip_limit 缺省 2，可为 0..100；在制达到上限时 items 为空，并如实返回 in_progress 与 wip_limit，不改任何任务状态。',
    '在制口径（in_progress_basis）：名额数的是**编组任务**——本副本里 confirmed / running 的编组任务各占一个；' +
      'draft / pending、awaiting_review（待复核）、done / cancelled 都不占；角色任务排队不单独占名额。',
    '在制占用明细（wip_occupants）：count 与 in_progress 一致（用例钉死）。每条给出 id、相位、' +
      '占用理由（在跑 / 待批准 / 排队僵尸 / 确认未派出 / 挂载全收尾但没收尾）与**能怎么收**（settle 段）：' +
      '先逐条 stratix_task_cancel 收掉没收尾的挂载任务，结清后用 stratix_mission_cancel 撤掉编组任务' +
      '（confirmed 相位撤不掉时用 stratix_mission_halt 叫停）—— 列出来的每条都能被收掉。',
    '占用明细的口径声明（wip_occupants.read_scope）：明细取自世界态；账本里还没进世界态的排队单' +
      '不在这段里（用 stratix_task_list 读、用 stratix_task_cancel 撤）。',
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
    const instanceId = readInstanceId(args, state);
    const queue = buildMissionQueue(
      state.missions,
      instanceId,
      readWipLimit(args),
      gateDependencyOptions(host, state.missions ?? [])
    );
    const awaitingReview = awaitingReviewMissions(state.missions, instanceId);
    // 在制占用明细（@since task_1797121255183_7）：与队列**同一份**世界态、同一套副本口径 ——
    //   明细条数 === in_progress（用例钉死），不另数一遍。
    const occupancy = buildWipOccupancy({
      missions: state.missions ?? [],
      tasks: state.tasks ?? [],
      instanceId,
    });
    return toToolResult({ ok: true, data: readyData(queue, awaitingReview, occupancy, state) });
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
    try {
      const page = await host.taskResults.list({ view: 'done', instanceId, limit: 1 });
      result = page.tasks[0] ?? null;
    } catch {
      result = null;
    }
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

type OutOfBoundsCapability =
  | { readonly status: 'available' }
  | { readonly status: 'not_available'; readonly reason: string };

interface OutOfBoundsSection {
  readonly items: ReadonlyArray<{
    readonly task_id: string;
    readonly write_scope_status: string | null;
    readonly violations: readonly string[];
    readonly g2_status: string | null;
    readonly recorded_at: number | null;
  }>;
  readonly total: number;
  readonly capability: OutOfBoundsCapability;
}

function resultRecordedAt(result: TaskResultEnvelope): number | null {
  return result.endedAt ?? result.startedAt ?? result.createdAt ?? null;
}

function isOutOfBounds(result: TaskResultEnvelope): boolean {
  return (result.writeScope !== null && result.writeScope !== undefined && result.writeScope.status !== 'passed')
    || (result.writeScope?.violations.length ?? 0) > 0
    || (result.g2 !== null && result.g2 !== undefined && result.g2.status !== 'passed');
}

async function readOutOfBoundsWindow(host: McpHost, instanceId: string): Promise<readonly TaskResultEnvelope[]> {
  const results: TaskResultEnvelope[] = [];
  let cursor: string | undefined;
  while (results.length < OUT_OF_BOUNDS_WINDOW_LIMIT) {
    const page = await host.taskResults!.list({
      view: 'done',
      instanceId,
      limit: Math.min(TASK_RESULT_PAGE_LIMIT, OUT_OF_BOUNDS_WINDOW_LIMIT - results.length),
      ...(cursor ? { cursor } : {}),
    });
    results.push(...page.tasks);
    if (!page.nextCursor || page.tasks.length === 0) break;
    cursor = page.nextCursor;
  }
  return results.slice(0, OUT_OF_BOUNDS_WINDOW_LIMIT);
}

async function outOfBoundsSection(host: McpHost, instanceId: string): Promise<OutOfBoundsSection> {
  if (!host.taskResults) {
    return {
      items: [],
      total: 0,
      capability: { status: 'not_available', reason: '任务结果读口未装配' },
    };
  }
  try {
    const hits = (await readOutOfBoundsWindow(host, instanceId))
      .filter(isOutOfBounds)
      .sort((a, b) => {
        const aTime = resultRecordedAt(a);
        const bTime = resultRecordedAt(b);
        if (aTime !== bTime) {
          if (aTime === null) return 1;
          if (bTime === null) return -1;
          return bTime - aTime;
        }
        return a.taskId < b.taskId ? -1 : a.taskId > b.taskId ? 1 : 0;
      });
    return {
      items: hits.slice(0, OUT_OF_BOUNDS_ITEM_LIMIT).map((result) => ({
        task_id: result.taskId,
        write_scope_status: result.writeScope?.status ?? null,
        violations: result.writeScope?.violations ?? [],
        g2_status: result.g2?.status ?? null,
        recorded_at: resultRecordedAt(result),
      })),
      total: hits.length,
      capability: { status: 'available' },
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      items: [],
      total: 0,
      capability: { status: 'not_available', reason: `任务结果读口读取失败：${detail}` },
    };
  }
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
 *  终态 / 已删除任务上的门在成段前就被过滤掉（见 filterRequirementGates），所以这里的 title / phase 实际不会是 null；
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
      /** 属于别的副本、不列进 open 的门数（mission_1796770596007_7 S2）；没有也是如实的 0。 */
      readonly omitted_other_instance: number;
      readonly open: readonly RequirementGateItem[];
    };

/** requirement_gates 段与 needs_you 的需求门一路共用的同一句原因（宿主没有账本时）。 */
const REQUIREMENT_GATES_NOT_AVAILABLE_REASON = '本进程没有需求门账本存储（未接 dataDir 的宿主）';

/** 一道列得出的门：账本事实 + 世界态里那条**还在办**（非终态、没被删）的编组任务。 */
interface ScopedRequirementGate {
  readonly gate: RequirementGateState;
  readonly mission: MissionView;
}

/** 需求门按实例过滤的结果（requirement_gates 段与 needs_you 的需求门一路共用）。 */
interface ScopedRequirementGates {
  readonly listed: readonly ScopedRequirementGate[];
  readonly omittedTerminal: number;
  readonly omittedOtherInstance: number;
}

/**
 * 需求门按实例过滤（mission_1796770596007_7 S2）—— `requirement_gates` 段与 `needs_you` 的需求门一路
 * **共用这一个函数**（两处各写一份必然漂移：副驾看到的门清单与收件箱里的门会对不上）。
 * 归属判定：门登记时记的副本优先；没记（null / 老账本）取所属任务的副本；都没有按默认沙盒口径 ——
 *   判定走 `inInstanceScope`（COALESCE：缺省 / null ⇒ 默认沙盒），与落库层、桥接层是同一条口径，这里不另写比较。
 * why 按实例过滤：副驾摘要的其余各段都按 instance_id 隔离，门此前却是全局清单 —— 副驾会把别的副本的
 *   「待答问题」当成自己这个副本的待办。别的副本的门不是「收尾了」，所以**先副本、后终态**：
 *   它只进 `omittedOtherInstance`，不冒充 `omittedTerminal`。
 * 不变量：listed.length + omittedTerminal + omittedOtherInstance === open.length（`count` 仍等于列出的条数）。
 * 终态过滤（mission_1796698998842_32 R1）：`listOpen` 是账本的纯内存投影，任务收尾 / 被移除不会回头改账本
 *   （账本只追加），所以已 done / cancelled、或已从战场移除的任务上的门仍会在 `listOpen` 里 ——
 *   副驾摘要要是照列，就会一直报一条早已不在办的「待办门」。这里按世界态过滤：查不到这条任务、或相位是终态
 *   ⇒ 不列出，数量记在 `omittedTerminal`（0 也如实给）。
 * why 没有读失败分支：账本只在启动时读一次文件（读不了在启动时就抛），之后 `listOpen` 是纯内存投影。
 */
function filterRequirementGates(
  open: readonly RequirementGateState[],
  missions: ReadonlyMap<string, MissionView>,
  instanceId: string,
): ScopedRequirementGates {
  let omittedTerminal = 0;
  let omittedOtherInstance = 0;
  const listed: ScopedRequirementGate[] = [];
  for (const gate of open) {
    const mission = missions.get(gate.missionId);
    if (!inInstanceScope({ instanceId: gate.instanceId ?? mission?.instanceId }, instanceId)) {
      omittedOtherInstance += 1;
      continue;
    }
    if (mission === undefined || isTerminalPhase(mission.phase)) {
      omittedTerminal += 1;
      continue;
    }
    listed.push({ gate, mission });
  }
  return { listed, omittedTerminal, omittedOtherInstance };
}

/** 账本里未通过的门按实例过滤；宿主没有账本 ⇒ null（两处据此如实报 not_available）。 */
function scopedRequirementGates(
  host: NeedsYouReadHost,
  missions: ReadonlyMap<string, MissionView>,
  instanceId: string,
): ScopedRequirementGates | null {
  if (!host.requirementGates) return null;
  return filterRequirementGates(host.requirementGates.listOpen(), missions, instanceId);
}

/**
 * 需求门段（mission_1796617749310_16 R2）：available（列出**未通过**的门 —— 哪道门在等回答、哪道门打回了什么）/
 * not_available（本进程没有账本）。过滤口径见 filterRequirementGates。
 */
function requirementGatesSection(scoped: ScopedRequirementGates | null): RequirementGatesSection {
  if (!scoped) {
    return { status: 'not_available', reason: REQUIREMENT_GATES_NOT_AVAILABLE_REASON };
  }
  return {
    status: 'available',
    count: scoped.listed.length,
    omitted_terminal: scoped.omittedTerminal,
    omitted_other_instance: scoped.omittedOtherInstance,
    open: scoped.listed.map(({ gate, mission }) => ({
      mission_id: gate.missionId,
      kind: gate.kind,
      status: gate.status,
      questions: [...gate.questions],
      gaps: [...gate.gaps],
      title: mission.title,
      phase: mission.phase,
    })),
  };
}

/** needs_you 的需求门 / 自循环两路的数据源状态：available / not_available（宿主没有读口）/ unavailable（读抛错，不吞）。 */
type NeedsYouSourceStatus =
  | { readonly status: 'available' }
  | { readonly status: 'not_available'; readonly reason: string }
  | { readonly status: 'unavailable'; readonly reason: string };

/** needs_you 段：`buildNeedsYouSummary` 的返回原样铺开，外加四路数据源逐路的在不在。 */
/** needs_you 段的形状；随 readNeedsYou 一并导出（HTTP 读口原样回它，不另立一份）。 */
export type NeedsYouSection = NeedsYouSummary & {
  readonly sources: {
    readonly world_state: { readonly status: 'available' };
    readonly requirement_gates: NeedsYouSourceStatus;
    readonly eval_loops: NeedsYouSourceStatus;
    readonly atlas_segments: { readonly status: 'not_available'; readonly reason: string };
  };
};

const EVAL_LOOPS_NOT_AVAILABLE_REASON = '本进程没有自循环读口（未接 service 的宿主）';
const ATLAS_SEGMENTS_NOT_AVAILABLE_REASON =
  'Atlas 段没有列出端口（AtlasMcpHost 只有按 requestId 的 dispatchStatus），本路恒为空，不表示没有被挡的段';

type EvalLoopSource =
  | { readonly status: 'available'; readonly loops: readonly NeedsYouEvalLoopInput[] }
  | { readonly status: 'not_available' | 'unavailable'; readonly reason: string };

/**
 * 自循环一路（mission_1796770596007_7 S2）：只取 `needs_driver` / `needs_human` 且属于本副本的自循环。
 * 归属用 `inInstanceScope({ instanceId: loop.instanceId }, instanceId)`：老审计没记副本 ⇒ 默认沙盒口径。
 * `list()` 抛错不吞（与 gap_ledger 段同款纪律）：这一路如实报 unavailable，不冒充「没有在等的自循环」。
 */
function evalLoopSource(host: NeedsYouReadHost, instanceId: string): EvalLoopSource {
  if (!host.evalLoops) {
    return { status: 'not_available', reason: EVAL_LOOPS_NOT_AVAILABLE_REASON };
  }
  try {
    const loops = host.evalLoops
      .list()
      .filter((loop) =>
        (loop.status === 'needs_driver' || loop.status === 'needs_human')
        && inInstanceScope({ instanceId: loop.instanceId }, instanceId));
    return { status: 'available', loops: loops.map((loop) => evalLoopInput(loop, instanceId)) };
  } catch (error) {
    return { status: 'unavailable', reason: error instanceof Error ? error.message : String(error) };
  }
}

/** 一条在等的自循环 ⇒ core/needs-you 的入参。 */
function evalLoopInput(loop: EvalOptimizeLoopState, instanceId: string): NeedsYouEvalLoopInput {
  const needsDriver = loop.status === 'needs_driver';
  const driverAction = needsDriver ? loop.driverAction ?? null : null;
  const humanAction = loop.status === 'needs_human' ? loop.humanAction : null;
  let detail: string | undefined;
  if (driverAction) {
    detail = `自循环等活跃副驾确认（needs_driver）：${driverAction.summary}`;
  } else if (humanAction) {
    detail = `自循环等人工处理（needs_human，${humanAction.reason}）：${humanAction.summary}`;
  }
  return {
    id: loop.loopId,
    status: loop.status,
    title: `评估-优化自循环（任务 ${loop.taskId}）`,
    // needs_driver 且有 driverAction ⇒ 最近一次「发出副驾确认请求」的时刻（重启对账也会刷新它）；其余 ⇒ updatedAt。
    since: driverAction ? driverAction.requestedAt : loop.updatedAt,
    // 没有可读原因就不传：缺省句由 core/needs-you 给，这里不另写一份。
    ...(detail === undefined ? {} : { detail }),
    // 认领目标 = **请求的副本 id**（不是 loop.instanceId）：老账本没记副本时，认领的就是当前这个副本。
    instanceId,
  };
}

/**
 * 「需要你」收件箱段（mission_1796770596007_7 S2）—— **纯读投影**：不改相位、不发命令；
 * 形状、去重、排序、截断都在 core/needs-you（buildNeedsYouSummary），这里只把真实实体翻成它的入参，
 * 并逐路如实报数据源在不在。
 * 时间不编造：since 只取实体上已有的时间戳 ——
 *   - 任务没有「进入 awaiting_approval 的时刻」⇒ 待批准任务一律不传 since（ageUnknown）；
 *   - pending 编组取 createdAt；需求门取 updatedAt ?? registeredAt；
 *   - 自循环 needs_driver 取 driverAction.requestedAt，其余取 updatedAt（见 evalLoopInput）。
 * world_state 恒 available（世界态就是本次调用的那份快照）；Atlas 段没有列出端口 ⇒ 恒 not_available、恒为空。
 */
function needsYouSection(context: {
  readonly host: NeedsYouReadHost;
  readonly state: WorldState;
  readonly instanceId: string;
  readonly blocked: MissionQueue['blocked'];
  readonly scopedGates: ScopedRequirementGates | null;
  readonly now: number;
}): NeedsYouSection {
  const { host, state, instanceId, blocked, scopedGates, now } = context;
  // 被依赖挡住的 pending 编组：未满足依赖的标题（已不在名册的依赖没有标题 ⇒ 用 id）。
  const blockedBy = new Map(
    blocked.map((blockage) => [
      blockage.mission.id,
      blockage.dependencies.map((dependency) => dependency.title ?? dependency.id),
    ]),
  );
  const evalLoops = evalLoopSource(host, instanceId);
  const summary = buildNeedsYouSummary({
    tasks: filterInstanceScope(state.tasks ?? [], instanceId).map((task) => ({
      id: task.id,
      status: task.status,
      characterId: task.characterId,
      missionId: task.missionId ?? null,
      title: `${deriveGoalTitle(task.prompt)}（${task.id}）`,
      // SAC B04：阻塞提问一路要读 pipeline（stage = needs_copilot + 挂起的提问）。
      pipeline: task.pipeline,
    })),
    missions: filterInstanceScope(state.missions, instanceId).map((mission) => ({
      id: mission.id,
      phase: mission.phase,
      title: mission.title,
      createdAt: mission.createdAt,
      decomposition: mission.decomposition,
      blockedBy: blockedBy.get(mission.id) ?? [],
    })),
    // 宿主没有需求门账本 ⇒ 这一路不传（sources 里如实报 not_available）。
    ...(scopedGates
      ? {
          requirementGates: scopedGates.listed.map(({ gate, mission }) => ({
            missionId: gate.missionId,
            kind: gate.kind,
            status: gate.status,
            title: mission.title,
            questions: gate.questions,
            gaps: gate.gaps,
            since: gate.updatedAt ?? gate.registeredAt,
          })),
        }
      : {}),
    // 宿主没有自循环读口、或读抛错 ⇒ 这一路不传（sources 里如实报 not_available / unavailable）。
    ...(evalLoops.status === 'available' ? { evalLoops: evalLoops.loops } : {}),
    // Atlas 段没有列出端口：恒不传。
    atlasSegments: null,
    now,
  });
  return {
    ...summary,
    sources: {
      world_state: { status: 'available' },
      requirement_gates: scopedGates
        ? { status: 'available' }
        : { status: 'not_available', reason: REQUIREMENT_GATES_NOT_AVAILABLE_REASON },
      eval_loops: evalLoops.status === 'available'
        ? { status: 'available' }
        : { status: evalLoops.status, reason: evalLoops.reason },
      atlas_segments: { status: 'not_available', reason: ATLAS_SEGMENTS_NOT_AVAILABLE_REASON },
    },
  };
}

export const copilotStatusTool: ToolSpec = {
  name: 'stratix_copilot_status',
  domain: 'copilot',
  verb: 'status',
  order: 10.2,
  description: [
    '一次读取一个项目实例的副驾进度摘要：ready/running/blocked/done、在制、driver、最近交付与风险。',
    'awaiting_review 段（@since task_1797009318241_10）：活儿干完、等着父会话复核（合并 / 发版验证）的编组任务 —— 单列一档，不并进 running（不占在制名额）也不并进 done（done 只认复核后的显式关闭）。',
    '何时用：副驾汇报项目进展或定位依赖阻断；何时不用：取完整结果信封用 stratix_task_result。',
    '边界：只读、按 instance_id 隔离，wip_limit 缺省 2；blocked 项带未满足依赖的 id、标题与相位。',
    'ready 段与 stratix_mission_ready 同口径：已拆解的父任务（带 decomposition 记录）不列，它的活已分给子任务。',
    '在制占用明细（wip_occupants 段）：与 stratix_mission_ready 同口径同一份投影（count === in_progress）—— ' +
      '每条给出占用者 id、相位、占用理由（在跑 / 待批准 / 排队僵尸 / 确认未派出 / 挂载全收尾但没收尾）' +
      '与收尾通道（先 stratix_task_cancel 收挂载任务，再 stratix_mission_cancel 撤编组任务）。',
    '缺口账本：gap_ledger 段给出本实例被拒最多的工具 / 错误码（Top 10）与最近样例；读不到时如实报 unavailable，不表示没有缺口。',
    '需求门：requirement_gates 段按实例过滤，只列本实例里还没通过的需求门（哪道门在等回答、哪道门打回了什么，带任务的标题与相位）；已收尾（done / cancelled）或已从战场移除的任务上的门计入 omitted_terminal，别的副本的门计入 omitted_other_instance；本进程没有账本时如实报 not_available，不表示没有门。',
    '需要你（needs_you 段，只读投影）：在等人的事项清单 —— 任务待批准 / 编组待确认 / 需求门没过 / 自循环等副驾或等人 / 拉取式任务的阻塞提问；按已等待时长降序、不知道等了多久的排最后；窗口最多 20 条，其中编组待确认最多 8 条、地图段最多 4 条（积压的编组不把批准 / 提问挤出窗口），counts 按全量；每条带 blockedKind 与 action（处理它的工具名与参数）。',
    'needs_you 的时间口径：since 只取实体上已有的时间戳，没有就 ageUnknown=true、不编造（待批准任务没有「进入待批准」的时间戳，一律 ageUnknown）。',
    'needs_you.sources 逐路如实报数据源在不在：not_available / unavailable 的那一路不计入 items，它在 counts 里是 0 不表示没有；Atlas 段一路恒为 not_available。告警类（命令被拒、driver_not_active、熔断 open）不是待办、不进这一段。',
    '自循环 needs_driver 的那条先用 stratix_driver_claim 认领当前副本；确认本身走 service 的 HTTP 口（MCP 面没有对应工具）。',
    '超时风险由 running task 的 startedAt 与 timeoutMs 现算。越界风险聚合本副本最近 200 条终态任务结果信封：',
    'writeScope 未通过或有 violations，或 g2 存在且未通过，即为命中；按记录时间倒序最多列 20 条，out_of_bounds_total 是窗口内命中总数。',
    '任务结果读口未装配或读取失败时，越界风险为空且 risk_capabilities.out_of_bounds 为 not_available，不表示已经检测通过；预算将尽仍无结构化事实。',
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
    const queue = buildMissionQueue(
      state.missions,
      instanceId,
      readWipLimit(args),
      gateDependencyOptions(host, state.missions ?? [])
    );
    const missions = filterInstanceScope(state.missions, instanceId);
    const running = missions.filter((mission) => mission.phase === 'confirmed' || mission.phase === 'running');
    const done = missions.filter((mission) => mission.phase === 'done');
    // 待复核段（@since task_1797009318241_10）：活儿干完、等父会话拍板的那一批 ——
    // 单列一档，不并进 running（不占在制名额），也不并进 done（done 只认显式关单）。
    const awaitingReview = missions.filter((mission) => mission.phase === 'awaiting_review');
    const driver = host.drivers?.get(instanceId) ?? null;
    const delivery = await latestDelivery(host, state, instanceId);
    const outOfBounds = await outOfBoundsSection(host, instanceId);
    // 「现在」只取一次：超时风险、缺口账本摘要与 needs_you 共用同一个值。
    const now = Date.now();
    const missionsById = new Map((state.missions ?? []).map((mission) => [mission.id, mission]));
    const scopedGates = scopedRequirementGates(host, missionsById, instanceId);
    const risks = timeoutRisks(filterInstanceScope(state.tasks ?? [], instanceId), now);
    // 在制占用明细（@since task_1797121255183_7）：与 stratix_mission_ready **同一份**投影
    //   （core/mission 的 buildWipOccupancy）—— 两处不各写一套，副驾看板与就绪队列口径一致。
    const occupancy = buildWipOccupancy({
      missions: state.missions ?? [],
      tasks: state.tasks ?? [],
      instanceId,
    });
    return toToolResult({
      ok: true,
      data: {
        instance_id: instanceId,
        ready: { count: confirmableReady(queue).length, items: confirmableReady(queue).map(missionItem) },
        running: { count: running.length, items: running.map(missionItem) },
        // 在制占用明细（@since task_1797121255183_7）：count === in_progress；每条带占用理由与收尾通道。
        wip_occupants: wipOccupantsSection(state, occupancy),
        // 待复核档（@since task_1797009318241_10）：done 只认显式关单，所以「活儿干完但还没拍板」
        // 这一档必须如实单列 —— 少了它，看板上就会把「没关单」读成「还没干完」。
        awaiting_review: { count: awaitingReview.length, items: awaitingReview.map(missionItem) },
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
        // 在制口径说明（@since task_1797121255183_7）：与 stratix_mission_ready 同一份说明。
        in_progress_basis: {
          entity: 'mission',
          counted_phases: [...occupancy.counted_phases],
          source: 'world_state.missions',
          instance: instanceId,
          note: IN_PROGRESS_BASIS_NOTE,
        },
        driver: driver ? {
          instance_id: driver.instanceId,
          driver: driver.driver,
          updated_at: driver.updatedAt,
        } : null,
        latest_delivery: delivery,
        risks: {
          timeout: risks,
          out_of_bounds: outOfBounds.items,
          out_of_bounds_total: outOfBounds.total,
          budget_near_limit: [],
        },
        risk_capabilities: {
          timeout: { status: 'available' },
          out_of_bounds: outOfBounds.capability,
          budget_near_limit: { status: 'not_available', reason: '当前没有结构化预算用量数据' },
        },
        gap_ledger: gapLedgerSection(host, instanceId, now),
        requirement_gates: requirementGatesSection(scopedGates),
        needs_you: needsYouSection({ host, state, instanceId, blocked: queue.blocked, scopedGates, now }),
      },
    });
  },
};

/**
 * 「需要你」收件箱的对外读口（task_1796779191256_3）—— **纯读**：不发命令、不改相位、不缓存。
 * 与 `stratix_copilot_status` 的 `needs_you` 段是**同一个拼装函数**（needsYouSection）：
 * 取世界态 → 就绪队列里被依赖挡住的 blocked 清单 → 需求门按副本过滤 → 成段。
 *
 * why 单独导出：界面不能调 MCP，但收件箱只能有一份真相 —— 界面读到的与副驾看到的若是两份拼装，
 *   迟早对不上（副驾说「有一条在等你」，界面上却是空的）。所以 HTTP 读口走这里；
 *   MCP 工具的 handler 走它自己那一段（它要为摘要的其余各段复用同一份 queue / scopedGates / now，
 *   不能改成调这个函数），两边汇到同一个 needsYouSection、同一套口径。
 *
 * @param host       最小只读端口（见 NeedsYouReadHost）。
 * @param instanceId 副本 id —— **不在这里缺省**：活跃副本的回落（`activeInstanceId ?? DEFAULT_INSTANCE_ID`，
 *   与 MCP 工具的 readInstanceId 同一句）由调用方做。
 * @param now        「现在」；缺省取调用那一刻的 Date.now()（每次调用各取一次，不缓存）。
 */
export function readNeedsYou(host: NeedsYouReadHost, instanceId: string, now: number = Date.now()): NeedsYouSection {
  const state = host.getWorldState();
  // 在制上限用缺省值：它只影响就绪队列的 ready 段，这里只取 blocked 清单（与上限无关）。
  const queue = buildMissionQueue(
    state.missions,
    instanceId,
    DEFAULT_MISSION_WIP_LIMIT,
    gateDependencyOptions(host, state.missions ?? [])
  );
  const missionsById = new Map((state.missions ?? []).map((mission) => [mission.id, mission]));
  const scopedGates = scopedRequirementGates(host, missionsById, instanceId);
  return needsYouSection({ host, state, instanceId, blocked: queue.blocked, scopedGates, now });
}

/* ------------------------------------------------------------------ *
 * 副驾事件包的只读读口（SAC D11 ③：`GET /api/copilot-events` 的数据面）
 * ------------------------------------------------------------------ */

/** 副驾事件包存档的最小只读端口：`<dataDir>/copilot-events.jsonl` 的落盘件（app 层
 *  `createNodeCopilotEventArchive`）或它的注入替身都满足这个结构。 */
export type CopilotEventsReadPort = {
  readonly list: (options?: { readonly limit?: number }) => readonly CopilotEventPacket[];
};

/** 副驾事件包存档的数据源状态：available / not_available（宿主没有读口）/ unavailable（读抛错，不吞）。 */
export type CopilotEventsSourceStatus =
  | { readonly status: 'available' }
  | { readonly status: 'not_available'; readonly reason: string }
  | { readonly status: 'unavailable'; readonly reason: string };

/** `GET /api/copilot-events` 的回包段：最近的事件包（**最新的在前**）+ 逐路如实报数据源在不在。 */
export interface CopilotEventsSection {
  readonly source: CopilotEventsSourceStatus;
  /** 本次读的条数上限（= 调用方给的 limit，缺省 50）。 */
  readonly limit: number;
  /** 实际返回的条数（source 非 available 时为 0）。 */
  readonly returned: number;
  /** 最近的事件包，最新的在前；存档里认不了的坏行不在列表里（落盘件读的时候另有计数）。 */
  readonly packets: readonly CopilotEventPacket[];
}

const COPILOT_EVENTS_NOT_AVAILABLE_REASON = '本进程没有副驾事件包存档读口（未接 dataDir 的宿主）';

/**
 * 副驾事件包的对外读口（SAC D11 ③）—— **纯读**：不写档、不缓存。
 * 与「需要你」读口（readNeedsYou）同一款纪律：界面不能调 MCP，但读口只能有一份真相；
 * HTTP 读口（`GET /api/copilot-events?limit=<N>`）与未来的 MCP 查询工具都走这一个函数。
 *
 * 读失败不吞（与 gap_ledger / 自循环一路同款）：存档读不了如实报 unavailable，不冒充「没有事件包」。
 */
export function readCopilotEvents(
  host: { readonly copilotEvents?: CopilotEventsReadPort | null },
  limit: number = COPILOT_EVENTS_DEFAULT_LIMIT,
): CopilotEventsSection {
  if (!host.copilotEvents) {
    return { source: { status: 'not_available', reason: COPILOT_EVENTS_NOT_AVAILABLE_REASON }, limit, returned: 0, packets: [] };
  }
  let packets: readonly CopilotEventPacket[];
  try {
    packets = host.copilotEvents.list({ limit });
  } catch (error) {
    return {
      source: { status: 'unavailable', reason: error instanceof Error ? error.message : String(error) },
      limit,
      returned: 0,
      packets: [],
    };
  }
  return { source: { status: 'available' }, limit, returned: packets.length, packets };
}
