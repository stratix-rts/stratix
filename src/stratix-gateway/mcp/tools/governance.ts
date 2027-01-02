import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { promises as fs } from 'fs';
import path from 'path';

import {
  filterByExcludedTaskIds,
  UNMERGED_DELIVERIES_DEFAULT_LIMIT,
  UNMERGED_DELIVERIES_MAX_LIMIT,
  type EvalOptimizeLoopState,
  type UnmergedDeliveriesRequest,
 TaskResultEnvelope } from '@stratix/contracts';
import { deriveGoalTitle } from '@stratix-rts/task-engine';

// M1-a：契约类型改从 @stratix/contracts 读。
// 未并回交付清单的请求契约与处置过滤口径（@since task_1797566363937_40）：
//   请求形状（UnmergedDeliveriesRequest）与过滤口径（filterByExcludedTaskIds）都在契约包里，
//   工具层只做入参翻译与拼装 —— 同一件事不许有两个口径。
// 一条 import 读完（同一模块不拆两条 —— import/no-duplicates）。
import { GAP_LEDGER_DEFAULT_LIMIT, type GapLedgerAggregate } from '../../../app/services/gap-ledger';
import type {
  RequirementGateKind,
  RequirementGateState,
  RequirementGateStatus,
} from '../../../app/services/requirement-gate';
import {
  buildMissionQueue,
  buildWipOccupancy,
  isTerminalPhase,
  missionPriorityOf,
  type MissionQueue,
  type WipOccupancy,
  type WipOccupancyReason,
  type WipOccupant,
} from '../../../core/mission';
import {
  buildNeedsYouSummary,
  COPILOT_EVENTS_DEFAULT_LIMIT,
  type CopilotEventPacket,
  type DeliveryLineageProbe,
  type DeliveryLineageSubject,
  hasDeliveryLineageSubject,
  hasFailedDeliveryLineageSubject,
  probeDeliveryLineage,
  probeFailedDeliveryLineage,
  type NeedsYouEvalLoopInput,
  type NeedsYouSummary,
  type NeedsYouUnmergedDeliveryInput,
} from '../../../core/needs-you';
import { filterInstanceScope, inInstanceScope } from '../../../core/project/entity-scope';
import {
  DEFAULT_INSTANCE_ID,
  DEFAULT_MISSION_WIP_LIMIT,
  DEFAULT_TASK_TIMEOUT_MS,
  MAX_MISSION_WIP_LIMIT,
  type CharacterTask,
  type MissionPhase,
  type MissionView,
  type ProjectInstanceId,
  type WorldState,
} from '../../../core/types';
import { countCodePoints, optionalBoolean, optionalInteger, optionalString, optionalStringArray, requireString } from '../args';
import { McpToolError, ok, toToolResult } from '../envelope';
import type { McpHost, ToolSpec } from '../types';

// 角色名回查（在制占用明细里的「承接角色」要给人话名字）—— 与 mission.ts 同款取法。
//   读面的副本解析与按副本取数也在这里（@since task_1798717413810_4 · R3）：
//   读面一律缺省沙盒（界面切副本 / 退大厅不再改驾驶面读数），写面不走这条路。
import {
  characterName,
  instanceDriverAuthorizationHost,
  readScopeInstanceId,
  readWorldState,
  requestedWriteInstanceId,
} from './common';
// 合并台账读口（@since mission_1797805713196_13）：delivery-merges-audit.jsonl 的只读解析
//   —— stratix_unmerged_deliveries 判「未并回」时要认 stratix_delivery_merge 记下的第二类排除事实。
// 交付收敛与跨链收编辅助判定（@since task_1797970009553_8）：同 mission 链的 superseded 标记 +
//   收编证据（patch-id 等价 / 内容级收编 / 同链兄弟已并回 / 合并台账）。
//   判据在 delivery-convergence.ts（纯函数 + 可注入 git 探针）；本文件只做接线与呈现。
import {
  type AdoptionEvidence,
  type AdoptionGitProbe,
  computeAdoptionEvidence,
  computeSupersededBy,
  createGitAdoptionProbe,
  type DeliveryConvergenceRecord,
  hasDeliverySnapshot,
  MAX_ADOPTION_PROBES,
  readMissionBindingLedger,
  readWorkspaceSourceRoots,
} from './delivery-convergence';
import {
  type DeliveryMergeLedgerEntry,
  readDeliveryMergeLedger,
  type DeliveryMergeLedgerView,
} from './delivery-merge-ledger';
// 需求门依赖的判定信息（task_1797091811197_5）：就绪队列要认门 —— 门没过的那条**不算 ready**
//   （门真相在需求门账本里；mission.ts 从账本读出门依赖的 id / kind）。
import { CALLER_DRIVER_ARG_PROPERTY, resolveCallerDriver } from './driver-identity';
import { earliestPendingQuestionOfMission, gateDependencyOptions } from './mission';
// 编组任务元数据账本（@since mission_1797126419047_14 R2）：就绪队列要用**有效**优先级
//   （改过的优先级不并进队列 = 批量调优先级只改了账本、排序还是旧值 —— 等于没生效）。
import {
  mergeMissionMetadata,
  readMissionMetadataLedger,
  type MissionMetadataLedger,
} from './mission-metadata-store';
import {
  judgeFailedRescue,
} from './orchestration';
// 活跃 driver 判定（@since task_1797304699299_13 废弃标记口用）：判法只此一份（pull.ts 导出）。
import { authorizeDriver } from './pull';
// 在制事实源（@since task_1797942340730_12）：在制上限、空占超时阈值、空占未派出的判定 —— 单一实现，
//   mission.ts 的在制闸与本文件的在制看板读的是同一份（抄两份必然漂移）。
import {
  MISSION_STALE_UNDISPATCHED_MS,
  readPolicyMissionWipLimit,
  staleUndispatched,
} from './wip-facts';
// 调用方身份取法（@since task_1797399499333_14）：「driver 入参 → 端点缺省」共用同一份实现
//   （tools/driver-identity.ts；dispatch-policy.ts 两件也用它 —— 判法只此一份）。

// 空占超时阈值（在制事实源里那一份）—— 从治理读口再导出一次，方便调用方 / 用例只认这一个入口。
export { MISSION_STALE_UNDISPATCHED_MS };

/**
 * 选填有限数字（毫秒时间戳这类量）：args.ts 只给了整数口，时间窗要收任意毫秒时间戳
 * （不强求整数）—— 本文件局部用，口径与 optionalInteger 同款（给了类型不对必须报）。
 */
function optionalNumber(args: Readonly<Record<string, unknown>>, key: string): number | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new McpToolError('invalid_arguments', `参数 ${key} 必须是有限数字`);
  }
  return value;
}

/**
 * 「需要你」收件箱的**最小只读端口**（task_1796779191256_3）—— 拼装 `needs_you` 段只读这几个口：
 *   世界态（待批准任务 / pending 编组）、需求门账本、自循环读口、任务结果读口 + 交付血统探针
 *   （后两个 @since task_1797175679268_3：未并回交付一路 —— 两者缺省 = 宿主没接，如实报 not_available）。
 *
 * why 单独导出：界面**不能调 MCP**（那是给 agent 用的协议面），但必须读到与副驾**同一份**收件箱 ——
 *   HTTP 读口只拿这几个只读口就能走同一个拼装函数（readNeedsYou → needsYouSection），
 *   不必、也不该持有整个 McpHost（那上面挂着投递命令等写口，只读读口不该看得见）。
 * McpHost 在结构上就是它（多出的成员不碍事）：组合根把 mcpHost 直接传进来即可。
 *
 * `dataDir`（@since mission_1797525504779_18）：交付废弃账本的落盘目录 —— 未并回一路要拿
 *   discard 账本当第一类排除事实（task_id 在 discards 里 ⇒ 从 unmerged 清单排除）。
 *   缺省不挂这个键 ⇒ 账本按 unavailable 降级（照旧按分支实况报，现行为逐字不变）。
 */
export type NeedsYouReadHost = Pick<
  McpHost,
  'getWorldState' | 'requirementGates' | 'evalLoops' | 'taskResults' | 'deliveryLineage' | 'dataDir'
>;

// 越界风险只聚合本副本最近 200 条终态结果信封，命中项按记录时间倒序最多返回 20 条。
const OUT_OF_BOUNDS_WINDOW_LIMIT = 200;
const OUT_OF_BOUNDS_ITEM_LIMIT = 20;
// 任务结果存储单页最多 100 条；窗口读口用游标翻页，不把单页上限误当成聚合窗口。
const TASK_RESULT_PAGE_LIMIT = 100;

/**
 * **写面**的副本解析（@since task_1798717413810_4 · R3）—— 显式入参优先，缺省**活 store 装的那本**
 * （界面当前所在副本；大厅态 = null ⇒ 默认沙盒）。
 *
 * why 与读面（common.ts 的 `readScopeInstanceId`）分开：写落在活 store 上，落点回读必须读**同一处**
 *   （写哪本看哪本）—— 把写面也改成缺省沙盒，会让「界面停在 world、命令落在 sandbox」这类混搭失真。
 * why 读面不能沿用这一句：读面跟着界面走 ⇒ 界面一切副本 / 一退大厅，整份读数就被换空
 *   （2026-12-31 真机事故：退大厅后 `stratix_mission_ready` 的 7 条 pending 变 0）。
 */
function writeInstanceId(args: Readonly<Record<string, unknown>>, state: WorldState): string {
  return optionalString(args, 'instance_id') ?? state.activeInstanceId ?? DEFAULT_INSTANCE_ID;
}

/**
 * 调度策略里的在制上限 —— **单一实现**在 `wip-facts.ts`（task_1797942340730_12）。
 * why 挪走：本文件与 `mission.ts`（在制闸）都要读它，两处各抄一份必然漂移 ——
 *   漂了就出现「看板说满了、闸说没满」这种没法自证的场面。
 */

/**
 * 在制上限的取值口径（task_1797184030939_47）：
 *   1. 入参显式给了 wip_limit → 用它（0..100；调用方自己说了算，0 = 「一条也别再派」）；
 *   2. 没给 → 读调度策略里的在制上限段（逐实例覆盖优先于全局 limit）；
 *   3. 策略里没这一段 / 宿主没接策略服务 → 回落缺省上限 2（现行为不变）。
 * why 显式入参优先于策略：入参是这一次的意图（临时看一眼别的上限），策略是常态。
 */
function readWipLimit(
  args: Readonly<Record<string, unknown>>,
  host: McpHost,
  instanceId: string
): number {
  const explicit = optionalInteger(args, 'wip_limit', { min: 0, max: MAX_MISSION_WIP_LIMIT });
  if (explicit !== undefined) return explicit;
  return readPolicyMissionWipLimit(host, instanceId);
}

function missionItem(
  mission: MissionView,
  tasks?: readonly CharacterTask[],
) {
  return {
    id: mission.id,
    title: mission.title,
    phase: mission.phase,
    priority: missionPriorityOf(mission),
    created_at: mission.createdAt,
    // 挂起的阻塞提问（mission_1797807522734_24，有才出现）：名下挂载任务里最早 askedAt 的
    //   一条 —— 派单方在就绪/复核/阻塞清单里就能看到「谁在等人回话」，不必再查单条 status。
    //   调用方没给 tasks（或名下没人挂着提问）⇒ 缺省即无键。
    ...(tasks
      ? (() => {
          const pending = earliestPendingQuestionOfMission(tasks, mission.id);
          return pending ? { pending_question: pending } : {};
        })()
      : {}),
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
 * 「白占名额」的两档占用理由（@since task_1797856647383_22）：
 *   - not_dispatched —— 确认后从未派出角色任务（名下 0 挂载）；
 *   - settled_not_closed —— 挂载全部终态、编组没收尾。
 * 修正建议只对这两档给：它们才是「名额白占、可以改派 / 可以收」的占用。
 */
const IDLE_OCCUPANCY_REASONS: readonly WipOccupancyReason[] = ['not_dispatched', 'settled_not_closed'];

/**
 * 占用明细的**逐条建议投影**（@since task_1797856647383_22）—— core 的 settle.note
 * 只说收（cancel / halt），不提改派；本函数在**回执层**把「派不出去」的修正口径补上
 * （改派口径的出处：docs/UBIQUITOUS-LANGUAGE.md「编组单位名单（units）」词条 ——
 * units 是记名不是派单闸，`stratix_task_assign` 挂 mission_id 不校验名单）：
 *
 *   - 白占名额（not_dispatched / settled_not_closed）且挂载已结清（无没收尾任务）⇒
 *     **先给改派出口**：`stratix_task_assign` 带 mission_id 指定别的角色（跨车道改派），
 *     或 `stratix_mission_withdraw` 撤回重派 —— 「真死单」才落回 cancel / halt 兜底；
 *   - 其余（在跑 / 待批准 / 排队；或挂载没收尾）⇒ 建议**原样透传**，一个字不覆写。
 *
 * why 覆写而不是增补：同一编组同时出现「改派试试」与「cancel 收掉」两句话会打架；
 *   把 note 换成一句有优先级的行动指引（改派 → 撤回重派 → 兜底收尾），建议才可执行。
 *   不覆写时 note 与 core 投影逐字一致（在跑 / 待批准 / 排队 / 有没收尾挂载的分支零变化）。
 */
function occupantAdvice(
  state: WorldState,
  occupant: WipOccupant
): { readonly note: string; readonly cross_lane_reassign: boolean; readonly mission_withdraw: boolean } {
  if (!IDLE_OCCUPANCY_REASONS.includes(occupant.reason) || occupant.active_task_ids.length > 0) {
    return { note: occupant.settle.note, cross_lane_reassign: false, mission_withdraw: false };
  }
  const roster = occupant.units
    .map((unitId) => (state.units ?? []).find((unit) => unit.id === unitId)?.characterId ?? null)
    .filter((id): id is string => id !== null);
  // 名单里第一个有档案的角色就是「点名单内角色」的示例；名单为空 / 空档（characterId 缺）时
  //   示例退化为跨车道点名（占位 id），口径不变 —— 示例是给读回执的人看的，不是可执行断言。
  const exampleCharacter = roster[0] ?? 'ch_<别的角色>';
  const base =
    '名额白占。units 名单只是记名，不是派单闸 —— stratix_task_assign 带 mission_id ' +
    `跨车道派给名单外的角色照样受理（如：stratix_task_assign { character: "${exampleCharacter}", prompt: "…", mission_id: "${occupant.id}" }）；` +
    '不想派了再收：running + 名下挂载已结清可用 stratix_mission_withdraw 撤回重派，';
  const tail =
    occupant.settle.mission_cancel
      ? 'stratix_mission_cancel 撤掉（转 cancelled 留墓碑，名额立即归还）'
      : 'stratix_mission_cancel 撤不掉（confirmed 相位），只能 stratix_mission_halt 叫停（转 cancelled 留墓碑，名额立即归还）';
  return { note: base + tail, cross_lane_reassign: true, mission_withdraw: occupant.phase === 'running' };
}

/**
 * 占用明细的**派单档位**（@since task_1798037696563_18 · mission_1797999789279_35）——
 *   按编组当前事实分的**三档**：active_work / queued_only / not_dispatched。
 *
 * why 要三档（既有 reason 是 core 的**五档**）：调用方问的是「这条编组到底在不在干活」——
 *   五档里 awaiting_approval（等人裁决）与 settled_not_closed（活儿干完没收尾）都被摊平成噪声，
 *   三档一眼就能分开「真在跑 / 只在排 / 压根没派」。
 *
 * 口径（按**任务事实**投影，不改 core 的 reason）：
 *   - 名下有 running 的挂载任务 ⇒ active_work；
 *   - 没有 running、但有 queued 的挂载任务 ⇒ queued_only；
 *   - 名下零挂载 ⇒ not_dispatched；
 *   - 其余（只有待批准的 / 挂载全终态的）⇒ 归 active_work —— 在「有没有派出去」这一维上，
 *     它们与 active_work 同属「派出去了」（精确档位仍由既有 reason 逐字保留，信息不丢）。
 */
export type WipDispatchClass = 'active_work' | 'queued_only' | 'not_dispatched';

function dispatchClassOf(occupant: WipOccupant): WipDispatchClass {
  const statuses = occupant.tasks.map((task) => task.status);
  if (statuses.includes('running')) return 'active_work';
  if (statuses.includes('queued')) return 'queued_only';
  if (statuses.length === 0) return 'not_dispatched';
  return 'active_work';
}

/** 账本里的确认时刻 → 按编组任务 id 查的表（读不回 = 缺省 null，不编造）。 */
function confirmedAtMapOf(
  ledger: MissionMetadataLedger
): ReadonlyMap<string, number | undefined> {
  const map = new Map<string, number | undefined>();
  for (const [missionId, entry] of Object.entries(ledger.missions)) {
    map.set(missionId, entry.confirmedAt);
  }
  return map;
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
function occupantProjection(state: WorldState, occupant: WipOccupant, now: number) {
  // 空占未派出（@since task_1797942340730_12）：确认后超过阈值仍未派出角色任务（名下 0 挂载）
  //   ⇒ 白占一个在制名额。这两把键**有内容才出**（不成立时整个键不存在，老调用方的键集不变）。
  //   why 要点名：真机事故（2026-12-22）里父会话只能自己从 created_at 拼出「这几条空占」——
  //   治理读数不给这块告警，父会话就得每次人工比对。
  const stale = staleUndispatched(occupant, now);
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
    // 占用理由（机器码 + 一句话人话）—— 既有五档口径**一个字不改**。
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
    // 空占未派出告警（@since task_1797942340730_12）：**有内容才出键** ——
    //   stale_undispatched = 显式标记（true = 白占已超时）；stale_advice = 建议处置文案
    //   （含 stratix_mission_cancel 收口通道）。不成立时这两把键整个不存在。
    ...(stale
      ? { stale_undispatched: stale.stale, stale_advice: stale.advice }
      : {}),
    // 收尾通道：每条占用者都能被收掉（任务通道 → 编组通道）。
    // @since task_1797856647383_22：白占名额（not_dispatched / settled_not_closed）的条目
    //   追加改派出口（cross_lane_reassign / mission_withdraw + 覆写后的建议）——
    //   旧的 task_cancel / mission_cancel / mission_halt 布尔形状逐字不动（纯增量，不破坏调用方）。
    settle: (() => {
      const advice = occupantAdvice(state, occupant);
      return {
        task_cancel: [...occupant.settle.task_cancel],
        mission_cancel: occupant.settle.mission_cancel,
        mission_halt: occupant.settle.mission_halt,
        cross_lane_reassign: advice.cross_lane_reassign,
        mission_withdraw: advice.mission_withdraw,
        note: advice.note,
      };
    })(),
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
function wipOccupantsSection(
  state: WorldState,
  occupancy: WipOccupancy,
  confirmedAtByMission: ReadonlyMap<string, number | undefined> = new Map()
) {
  // 「现在」只取一次（空占未派出的超时判定用它）—— 同一次读数里所有条目用同一个时刻，
  //   不然逐条取时钟会让边界条目在同一次回执里自相矛盾。
  const now = Date.now();
  // 既有条目投影：**键集逐字不变**（既有用例钉死了键集 —— 新增字段一律不挤进条目本身）。
  const items = occupancy.occupants.map((occupant) => occupantProjection(state, occupant, now));
  // 三档分类 + 每档的确认时刻（@since task_1798037696563_18）——
  //   按编组当前事实分三档（active_work / queued_only / not_dispatched），每档带 confirmed_at（确认时刻）。
  //   why 落在**新增的 by_class 段**而不是条目里：条目是既有契约（键集被用例钉死），
  //   三档与确认时刻是**增量视图** —— 既有的 reason 五档一个不改、一个不删。
  const byClass = (klass: WipDispatchClass) => {
    const picked = occupancy.occupants.filter((occupant) => dispatchClassOf(occupant) === klass);
    return {
      count: picked.length,
      items: picked.map((occupant) => ({
        id: occupant.id,
        // 确认时刻（毫秒；锚点落在非相位账本里 —— 读不回时为 null，不编造）。
        confirmed_at: confirmedAtByMission.get(occupant.id) ?? null,
      })),
    };
  };
  return {
    count: occupancy.count,
    items,
    // 三档分类段（@since task_1798037696563_18）：active_work / queued_only / not_dispatched 各一条。
    by_class: {
      active_work: byClass('active_work'),
      queued_only: byClass('queued_only'),
      not_dispatched: byClass('not_dispatched'),
    },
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
 * why 要写进回执：计数本身在 `@stratix-rts/task-engine` 的 `buildMissionQueue` 里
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
  ledger: MissionMetadataLedger,
) {
  const items = confirmableReady(queue);
  return {
    instance_id: queue.instanceId,
    in_progress: queue.inProgress,
    wip_limit: queue.limit,
    capacity_available: Math.max(0, queue.limit - queue.inProgress),
    returned: items.length,
    items: items.map((mission) => missionItem(mission, state.tasks ?? [])),
    // 待复核段（@since task_1797009318241_10）：不占在制名额、不在 ready 队列里，单列如实报。
    awaiting_review: {
      count: awaitingReview.length,
      items: awaitingReview.map((mission) => missionItem(mission, state.tasks ?? [])),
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
    wip_occupants: wipOccupantsSection(state, occupancy, confirmedAtMapOf(ledger)),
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
    '读哪本副本（@since task_1798717413810_4）：缺省读**驾驶面沙盒**（wsp_sandbox）—— 界面切副本 / 退大厅不再改这份读数（退大厅那一刻活 store 被整份换空，读数照样是沙盒那份）；显式给 instance_id 才读别的副本。',
    '待复核段（awaiting_review）：活儿干完、等着父会话复核（合并 / 发版验证）的编组任务单列 —— 它们不占在制名额（in_progress 只数 confirmed / running），也不在就绪队列里；复核过了用 stratix_mission_complete 显式关单。',
    '已拆解的父任务（带 decomposition 记录）不在队列里 —— 它的活已分给子任务，自己只做聚合验收；要确认开工的是它的 pending 子任务（用 stratix_mission_status 读 children）。',
    'wip_limit 的缺省值来自调度策略里的在制上限段（missionWip：逐实例覆盖优先于全局 limit；策略里没这一段就是 2）—— 改上限用 stratix_dispatch_policy_set，不用改代码、不用重启；本次调用显式给了 wip_limit 就以入参为准（0..100）。',
    '在制达到上限时 items 为空，并如实返回 in_progress 与 wip_limit，不改任何任务状态。',
    '给泵用的一句话：调度泵照旧调本工具（不传参）就能拿到按策略算的容量 —— capacity_available = 上限 - 在制，改了策略容量就跟着变，泵侧不用改代码。',
    '在制口径（in_progress_basis）：名额数的是**编组任务**——本副本里 confirmed / running 的编组任务各占一个；' +
      'draft / pending、awaiting_review（待复核）、done / cancelled 都不占；角色任务排队不单独占名额。',
    '在制占用明细（wip_occupants）：count 与 in_progress 一致（用例钉死）。每条给出 id、相位、' +
      '占用理由（在跑 / 待批准 / 排队僵尸 / 确认未派出 / 挂载全收尾但没收尾）与**能怎么收**（settle 段）：' +
      '先逐条 stratix_task_cancel 收掉没收尾的挂载任务，结清后用 stratix_mission_cancel 撤掉编组任务' +
      '（confirmed 相位撤不掉时用 stratix_mission_halt 叫停）—— 列出来的每条都能被收掉。',
    '占用明细的口径声明（wip_occupants.read_scope）：明细取自世界态；账本里还没进世界态的排队单' +
      '不在这段里（用 stratix_task_list 读、用 stratix_task_cancel 撤）。',
    `空占未派出告警（@since task_1797942340730_12）：confirmed 相位 + 名下 0 挂载 + 距创建超过 ${MISSION_STALE_UNDISPATCHED_MS / 3_600_000} 小时的占用者，` +
      '在明细里多出 stale_undispatched（标记）+ stale_advice（建议处置文案，含 stratix_mission_cancel 收口通道）；' +
      '不成立时这两把键不存在（键集不变）。',
    '在制闸（@since task_1797942340730_12）：确认一条 pending 编组任务前会先看在制名额 —— ' +
      '在制（confirmed / running）达到 wip_limit 时 stratix_mission_confirm 会被拒（零副作用拒收，' +
      '回执带占用明细），所以本工具报的 capacity_available 就是还能确认几条。',
    '错误：invalid_arguments / internal_error。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      instance_id: { type: 'string', description: '项目实例 id；缺省为驾驶面沙盒（wsp_sandbox）—— 不随界面当前所在副本 / 大厅态变（@since task_1798717413810_4）。' },
      wip_limit: {
        type: 'integer', minimum: 0, maximum: MAX_MISSION_WIP_LIMIT, default: DEFAULT_MISSION_WIP_LIMIT,
        description: '同时在制的 confirmed/running mission 上限（0..100）。不传时取调度策略里的在制上限段（missionWip：逐实例覆盖优先于全局 limit），策略里没这一段就是 2；传了就以入参为准。',
      },
    },
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'internal_error'],
  readOnly: true,
  handler: (args, host) => {
    // 读面按副本取数（@since task_1798717413810_4 · R3）：缺省沙盒、显式 instance 才读别的副本 ——
    //   界面切副本 / 退大厅不再把就绪队列读空（2026-12-31 真机事故：退大厅后 7 条 pending 变 0）。
    const instanceId = readScopeInstanceId(args);
    const state = readWorldState(host, instanceId);
    // 账本**只读一次**：就绪队列要它的有效优先级，占用明细要它的确认时刻 —— 两处同一份。
    const ledger = readMissionMetadataLedger(host);
    const queue = buildMissionQueue(
      mergeMissionMetadata(state.missions, ledger),
      instanceId,
      readWipLimit(args, host, instanceId),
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
    return toToolResult({ ok: true, data: readyData(queue, awaitingReview, occupancy, state, ledger) });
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

/**
 * 需求门的**查表要跨副本**（@since task_1798717413810_4 · R3）：门按**门记的副本**过滤，
 *   但相位 / 标题要看那条编组任务 —— 任务住在别的副本时，只看本次请求的那本副本会查不到它，
 *   门会被误判成「任务没了」⇒ 整段计入 omitted_terminal。
 * why 用并集（本次请求的那本副本 ⊕ 活 store 的名册）：
 *   活 store 装的是界面当前那一本；大厅态（界面退了大厅）时活 store 名册是空的，
 *   这时本次请求的那本副本（按副本镜像）顶上 ⇒ 门不会因为「界面退了大厅」整段消失。
 *   同一条任务两处都有时以**活 store 为准**（它才是运行中的那一本）。
 */
function missionLookupMap(
  ...rosters: ReadonlyArray<readonly MissionView[] | undefined>
): Map<string, MissionView> {
  const map = new Map<string, MissionView>();
  for (const roster of rosters) {
    for (const mission of roster ?? []) map.set(mission.id, mission);
  }
  return map;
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

/**
 * needs_you 的数据源状态：available / not_available（宿主没有读口）/ unavailable（读抛错，不吞）。
 * available 也允许带 reason（@since mission_1797525504779_18）：数据源在、判定照跑，
 * 但 discard 账本降级时要如实说「废弃排除判定缺席、按分支实况报」—— 在不在与全不全分开说。
 */
type NeedsYouSourceStatus =
  | { readonly status: 'available'; readonly reason?: string }
  | { readonly status: 'not_available'; readonly reason: string }
  | { readonly status: 'unavailable'; readonly reason: string };

/**
 * needs_you 段：`buildNeedsYouSummary` 的返回原样铺开，外加五路数据源逐路的在不在。
 * 第五路 task_results（@since task_1797175679268_3）：未并回交付一路的账本与探针——
 * 宿主没接任务结果读口或探针 ⇒ not_available；逐条判定不出错，但 unknown 判定与翻页读失败
 * 会在 reason 里如实给出（unavailable），不冒充「没有未并回交付」。
 */
/** needs_you 段的形状；随 readNeedsYou 一并导出（HTTP 读口原样回它，不另立一份）。 */
export type NeedsYouSection = NeedsYouSummary & {
  readonly sources: {
    readonly world_state: { readonly status: 'available' };
    readonly requirement_gates: NeedsYouSourceStatus;
    readonly eval_loops: NeedsYouSourceStatus;
    readonly atlas_segments: { readonly status: 'not_available'; readonly reason: string };
    readonly task_results: NeedsYouSourceStatus;
  };
};

const EVAL_LOOPS_NOT_AVAILABLE_REASON = '本进程没有自循环读口（未接 service 的宿主）';
const ATLAS_SEGMENTS_NOT_AVAILABLE_REASON =
  'Atlas 段没有列出端口（AtlasMcpHost 只有按 requestId 的 dispatchStatus），本路恒为空，不表示没有被挡的段';
const TASK_RESULTS_NOT_AVAILABLE_REASON =
  '本进程没有任务结果读口或交付血统探针（未接 service 的宿主），本路不做未并回判定';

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
    // 确认工具的入参（v1.61 · `stratix_eval_confirm`）：任务 id + 这条自循环登记在案的副驾 id。
    // 没登记副驾（needs_human 或老账本没记）就不给 driver_id —— action 的参数不许编。
    taskId: loop.taskId,
    driverId: driverAction?.driverId ?? null,
    // 认领目标 = **请求的副本 id**（不是 loop.instanceId）：老账本没记副本时，认领的就是当前这个副本。
    instanceId,
  };
}

/**
 * 未并回交付一路的扫描（@since task_1797175679268_3）—— **只读判定**：
 *   翻 done 视图的任务结果（分页、有界），逐条用可注入的探针判血统
 *   （git merge-base --is-ancestor <head> <当前基线 origin/master>；head 取信封 workspace.headCommit
 *   —— 判据对照的是服务侧当前基线，信封里的交付时分叉点不参与判定，口径修正 task_1797202141806_16），
 *   **只把判成 unmerged 且未废弃的翻成收件箱入参**（@since mission_1797525504779_18：
 *   discard 账本里的 task_id 是第一类排除事实 —— 无论 reason 都判「已废弃」排除出清单，
 *   条数在 discardedExcluded 如实报）；merged 不在等人、unknown 判不了（不猜）——
 *   两类都不入列，探针判不了多少条在返回值里如实带出（拼装层据此说明，不冒充「没有」）。
 *
 * 纪律：不合并、不 push、不改任何引用；探针缺省 ⇒ not_available（宿主没接 = 不做判定，
 * 不是「没有未并回交付」）；翻页读抛错 ⇒ unavailable（不吞错）；
 * 账本读不动（degraded / 没接 dataDir）⇒ 空集降级照旧按分支实况报（判不了 ≠ 判没了）。
 */
const UNMERGED_DELIVERY_SCAN_LIMIT = 200;

/** 未并回交付一路的单次扫描结果：三态 + 判成 unmerged 的入参 + 判定账目。 */
interface UnmergedDeliveryScan {
  readonly status: 'available' | 'not_available' | 'unavailable';
  readonly reason?: string;
  /** 判成 unmerged 的交付（收件箱入参，按信封原序）。 */
  readonly deliveries: readonly NeedsYouUnmergedDeliveryInput[];
  /** 本次窗口里扫到的已完成信封总数（含 merged / unknown）。 */
  readonly scanned: number;
  /** 判不了的条数（探针 null / 抛错 ⇒ unknown，含无资格不判的——两者都不冒充结论）。 */
  readonly unknown: number;
  /**
   * 本轮被判「已废弃」而排除出清单的条数（@since mission_1797525504779_18）—— 对账用：
   *   scanned = 入列 + unknown + excluded_by_discard + （merged 等其余不计）。
   * 账本降级（degraded / 没接 dataDir）时恒为 0 —— 判不了 ≠ 判没了，不冒充排除过谁。
   */
  readonly discardedExcluded: number;
  /**
   * 本轮因「合并台账记了已并回、且台账并回提交在当前基线血统上」而排除出清单的条数
   *   （@since mission_1797805713196_13）—— 与 discardedExcluded 同族的第二类第一等排除事实：
   *   cherry-pick 并回的交付信封 head 恒不在血统上，只有台账记得它真落了基线。
   *   对账：scanned = 入列 + unknown + excluded_by_discard + excluded_by_merge + （merged 等其余不计）。
   *   台账降级（degraded / 没接 dataDir）时恒为 0 —— 判不了 ≠ 判没了。
   */
  readonly mergedExcluded: number;
  /**
   * 合并台账读得动与否（@since mission_1797805713196_13）：degraded ⇒ 排除判定按分支实况走
   *   （不读排除事实），如实报降级原因；ok / missing ⇒ 正常参与排除判定；
   *   unavailable ⇒ 本宿主没接 dataDir（没装配台账读法，视同 missing）。
   */
  readonly mergeLedgerState: DeliveryMergeLedgerView['state'] | 'unavailable';
  readonly mergeLedgerReason?: string;
  /**
   * 废弃账本读得动与否（@since mission_1797525504779_18）：degraded ⇒ 判定按分支实况走
   *   （不读排除事实），如实报降级原因；ok / missing ⇒ 正常参与排除判定。
   */
  readonly discardLedgerState: DeliveryDiscardsView['state'];
  readonly discardLedgerReason?: string;
}

const UNMERGED_DELIVERY_NOT_AVAILABLE_REASON =
  '本进程没有任务结果读口或交付血统探针（未接 service 的宿主），本路不做未并回判定';

/** discard 账本读不动时的如实说法（degraded = 文件坏了；接了 dataDir 却读不动要说出来）。 */
const DISCARD_LEDGER_DEGRADED_REASON = '交付废弃账本文件损坏，废弃排除判定降级：照旧按分支实况报';

/**
 * 合并台账读不动时的如实说法（degraded = 文件坏了 / 整档没有一行有效；接了 dataDir 却读不动要说出来）。
 * 降级 ⇒ 合并排除判定整体缺席：cherry-pick 并回的交付按血统判「未并回」照列（判不了 ≠ 判没了）。
 */
const MERGE_LEDGER_DEGRADED_REASON = '交付合并台账读不动，合并排除判定降级：照旧按分支实况报';

/**
 * 未并回一路的合并台账读法（@since mission_1797805713196_13）—— 复用 `readDeliveryMergeLedger`
 *   这一份解析（与 readUnmergedDeliveryDiscards 同款纪律）：ok / missing 都拿真账目；
 *   没接 dataDir ⇒ 视同 missing（这个宿主本来就没装配台账写侧 = 没并过账）；
 *   degraded ⇒ 空集降级 + 降级原因如实带出（调用方决定怎么报，不吞错）。
 */
async function readUnmergedDeliveryMergeLedger(host: NeedsYouReadHost): Promise<DeliveryMergeLedgerView & {
  readonly reason?: string;
}> {
  if (!host.dataDir) {
    return { state: 'missing', records: new Map(), ignoredLines: 0 };
  }
  const view = await readDeliveryMergeLedger(host.dataDir);
  return view.state === 'degraded'
    ? { ...view, reason: MERGE_LEDGER_DEGRADED_REASON }
    : view;
}

/**
 * 翻一页页 done 信封拼出有界窗口（与 readOutOfBoundsWindow 同款纪律：分页 + 上限 + 提前停）。
 */
async function readCompletedResultsWindow(
  host: NeedsYouReadHost,
  instanceId: string,
  limit: number
): Promise<readonly TaskResultEnvelope[]> {
  return readResultsWindow(host, instanceId, 'done', limit);
}

/**
 * 翻一页页 failed 信封拼出有界窗口（@since task_1797854573942_16）——
 *   failed 任务也可能留下交付快照（真机 m35：门禁全绿后死在写交付报告步）⇒
 *   那笔交付是**悬空的交付**，与 completed 交付同一把尺（并回 / 废弃二选一）。
 *
 * why 单独一扇窗而不是与 done 混读：两者的资格门不同（status 不同），
 *   混读会让人分不清「没资格」与「判不了」；分窗读、各自判、各自报数。
 */
async function readFailedResultsWindow(
  host: NeedsYouReadHost,
  instanceId: string,
  limit: number
): Promise<readonly TaskResultEnvelope[]> {
  return readResultsWindow(host, instanceId, 'failed', limit);
}

/** 有界窗口读口（分页 + 上限 + 提前停；两扇窗共用同一把尺）。 */
async function readResultsWindow(
  host: NeedsYouReadHost,
  instanceId: string,
  view: 'done' | 'failed',
  limit: number
): Promise<readonly TaskResultEnvelope[]> {
  const results: TaskResultEnvelope[] = [];
  let cursor: string | undefined;
  while (results.length < limit) {
    const page = await host.taskResults!.list({
      view,
      instanceId,
      limit: Math.min(TASK_RESULT_PAGE_LIMIT, limit - results.length),
      ...(cursor ? { cursor } : {}),
    });
    results.push(...page.tasks);
    if (!page.nextCursor || page.tasks.length === 0) break;
    cursor = page.nextCursor;
  }
  return results.slice(0, limit);
}

/** 单条终态信封的判定结论（判别联合：unknown 的条数要如实报账，入列与否单独说）。 */
type JudgedDelivery =
  | { readonly verdict: 'unmerged'; readonly entry: NeedsYouUnmergedDeliveryInput; readonly headMerged: boolean }
  | { readonly verdict: 'unknown' }
  /** @since task_1797854573942_16：failed 任务**没留下交付快照** ⇒ 压根没有交付可谈
   *  （不是「判不了」—— 判不了的是血统，压根没交付是另一回事，不混进 unknown_count）。 */
  | { readonly verdict: 'no_delivery' }
  | { readonly verdict: 'merged' };

function strandedUntracked(result: TaskResultEnvelope): readonly string[] {
  return [...new Set([
    ...(result.outOfScopeUntracked ?? []),
    ...(result.untrackedNotCommitted ?? []),
  ])].sort();
}

/**
 * 单条信封 → 未并回交付的判定；unmerged 才翻成收件箱入参（带分支 / 基线 / 完成时间）。
 *
 * @since task_1797854573942_16：failed 任务也进判定 —— 这次失败**留下了交付快照**的
 *   （工作区分支长出过提交）同样是悬空交付（真机 m35），与 completed 交付同一把尺。
 *   资格门与血统判定各自一份（core/needs-you/delivery-lineage.ts 的
 *   hasFailedDeliveryLineageSubject / probeFailedDeliveryLineage）。
 *
 * @since task_1798636931699_8 · 事故 task_1798591671078_5：**悬空实现**不得被漏掉。
 *   信封的 `outOfScopeUntracked` / `untrackedNotCommitted` = 收尾时**没进任何提交**的
 *   合同外 / 合同内文件（它们只躺在工作区里，交付头里没有）⇒ 那部分实现**从未并回基线**。
 *   此前这一路只看「交付头
 *   在不在血统上」：头在血统上就判 merged ⇒ 整条交付**不列** ⇒ 实证「unmerged=0」，
 *   而实现全在工作区没进提交 —— 父会话拿到的盘点结论是「没有悬空交付」，实际是空壳。
 *   现行口径：**探针判 merged 但仍有悬空实现 ⇒ 判 unmerged**（交付整体没并回）；
 *   failed/cancelled 且**没有交付快照**、但工作区里躺着悬空实现 ⇒ 同样判 unmerged
 *   （此前判 no_delivery 不列 ⇒ 一样是漏）。
 *   why 不放宽：判 merged 的唯一改动是「多一份悬空实现事实时不许整条抹掉」——
 *   没有悬空实现的交付（绝大多数）判定逐字不变；unknown 档**不**改（判不了 ≠ 判未并回）。
 */
export function judgeDeliveryEnvelope(result: TaskResultEnvelope, probe: DeliveryLineageProbe): JudgedDelivery {
  const head = result.workspace?.headCommit ?? null;
  const base = result.workspace?.baseCommit ?? null;
  const subject: DeliveryLineageSubject = { status: result.status, headCommit: head, baseCommit: base };
  // 合同内外未提交文件都是悬空实现；老信封两个键都缺省 ⇒ 行为不变。
  const stranded = strandedUntracked(result);
  const unmergedEntry = (headMerged = false): Extract<JudgedDelivery, { readonly verdict: 'unmerged' }> => ({
    verdict: 'unmerged',
    headMerged,
    entry: {
      id: result.taskId,
      // goalTitle 是服务端从需求全文推导的标题；没有就让它落到缺省「未并回交付：任务 <id>」。
      title: result.goalTitle ?? null,
      branch: result.workspace?.branch ?? null,
      baseCommit: base,
      since: result.timing?.completedAt ?? result.endedAt ?? null,
    },
  });
  if (result.status === 'failed' || result.status === 'cancelled') {
    if (!hasFailedDeliveryLineageSubject(subject)) {
      // 没有交付快照：压根没有「可并回的交付」⇒ no_delivery（既有口径）。
      // 但工作区里还躺着**没进任何提交**的实现时，那部分实现确实从未并回 ⇒ 照列
      //   （事故形态：worker 什么都没提交，实现全在工作区 —— 此前整条不列 = 漏）。
      return stranded.length > 0 ? unmergedEntry() : { verdict: 'no_delivery' };
    }
    const failedVerdict = probeFailedDeliveryLineage(subject, probe);
    if (failedVerdict === 'merged' && stranded.length > 0) return unmergedEntry(true);
    if (failedVerdict !== 'unmerged') return { verdict: failedVerdict };
    return unmergedEntry();
  }
  if (!hasDeliveryLineageSubject(subject)) {
    // 无资格（提交指称不可用 / head === base）：血统判不了 ⇒ unknown（不猜）。
    // 但悬空实现是**事实**（不是猜）⇒ 照列（不把「实际未并回」的东西判成 unknown 混过去）。
    return stranded.length > 0 ? unmergedEntry() : { verdict: 'unknown' };
  }
  const verdict = probeDeliveryLineage(subject, probe);
  if (verdict === 'merged' && stranded.length > 0) return unmergedEntry(true);
  if (verdict !== 'unmerged') return { verdict };
  return unmergedEntry();
}

/** 未并回交付一路的装配：窗口扫描 → 逐条判定 → 入参与账目。 */
async function unmergedDeliveryScan(host: NeedsYouReadHost, instanceId: string): Promise<UnmergedDeliveryScan> {
  if (!host.taskResults || !host.deliveryLineage) {
    return {
      status: 'not_available',
      reason: UNMERGED_DELIVERY_NOT_AVAILABLE_REASON,
      deliveries: [],
      scanned: 0,
      unknown: 0,
      mergedExcluded: 0,
      mergeLedgerState: 'unavailable',
      discardedExcluded: 0,
      discardLedgerState: 'unavailable',
    };
  }
  let windowResults: readonly TaskResultEnvelope[];
  try {
    // 两扇窗（@since task_1797854573942_16）：done（已完成交付）+ failed（**留下了交付快照**的
    //   失败交付 —— 真机 m35 那类：门禁全绿后死在写交付报告步，交付悬空没人管）。
    //   读不动哪扇窗都当整个扫描不可用（不吞错）。
    windowResults = [
      ...await readCompletedResultsWindow(host, instanceId, UNMERGED_DELIVERY_SCAN_LIMIT),
      ...await readFailedResultsWindow(host, instanceId, UNMERGED_DELIVERY_SCAN_LIMIT),
    ];
  } catch (error) {
    return {
      status: 'unavailable',
      reason: error instanceof Error ? error.message : String(error),
      deliveries: [],
      scanned: 0,
      unknown: 0,
      mergedExcluded: 0,
      mergeLedgerState: 'unavailable',
      discardedExcluded: 0,
      discardLedgerState: 'unavailable',
    };
  }
  // 废弃账本 = 第一类排除事实（@since mission_1797525504779_18）：读得动才参与判定；
  //   degraded ⇒ 空集降级、照旧按分支实况报（判不了 ≠ 判没了，降级原因如实带出）；
  //   没接 dataDir ⇒ 视同 missing（这个宿主本来就没装配 discard 面 = 没废弃过）。
  const discards = await readUnmergedDeliveryDiscards(host);
  // 合并台账 = 第二类排除事实（@since mission_1797805713196_13）：读得动才参与判定；
  //   degraded ⇒ 空集降级、照旧按分支实况报（判不了 ≠ 判没了，降级原因如实带出）。
  const mergeLedger = await readUnmergedDeliveryMergeLedger(host);
  const probe = host.deliveryLineage;
  // **每条交付自己的仓根**（@since task_1798740693928_4）—— 同 stratix_unmerged_deliveries：
  //   血统事实问的是「这个提交在**它自己那条线**的基线上吗」。world 交付拿 server 仓问 ⇒
  //   判不出（null）⇒ 既不算未并回也不算已并回（看板为零的假闭环）。
  const needsYouSourceRoots = host.dataDir
    ? await readWorkspaceSourceRoots(host.dataDir, new Set(windowResults.map((result) => result.taskId)))
    : new Map<string, string>();
  const probeFor = (taskId: string): DeliveryLineageProbe =>
    (head: string, base: string) => probe(head, base, needsYouSourceRoots.get(taskId) ?? null);
  const deliveries: NeedsYouUnmergedDeliveryInput[] = [];
  let unknown = 0;
  let discardedExcluded = 0;
  let mergedExcluded = 0;
  for (const result of windowResults) {
    // 信封上的 instanceId 缺省归默认沙盒（COALESCE 口径）；别的副本的交付不进本实例的收件箱。
    if (!inInstanceScope(result, instanceId)) continue;
    // 先问废弃账本再判血统：已废弃的不管血统如何都排除（第一类排除事实优先于探针结论）。
    if (discards.records.has(result.taskId)) {
      discardedExcluded += 1;
      continue;
    }
    const judged = judgeDeliveryEnvelope(result, probeFor(result.taskId));
    if (judged.verdict !== 'unmerged') {
      if (judged.verdict === 'unknown') unknown += 1;
      // 'no_delivery'（failed 任务没留快照）：压根没有交付 → 不进清单、也不混进 unknown 账。
      continue;
    }
    // 台账排除（第二类事实，在血统判定之后）：探针判「未并回」但台账记了「已并回」的，
    //   拿台账 mergeCommit 过同一道资格门（非空、≠ 基线）再问同一探针 —— mergeCommit 在
    //   当前基线血统上 ⇒ 这份交付真落了基线（cherry-pick 并回的 head 不在血统上也会被认出）；
    //   mergeCommit 判不了（null / 抛错 / 不合格）⇒ 不排除，照列（不假绿）。
    //   @since task_1797854573942_16：failed 交付也吃这条排除（原生并回通道写的就是这张台账
    //   ⇒ 并回后那份失败交付照旧被排除出清单）。
    const mergeRecord = mergeLedger.records.get(result.taskId);
    if (mergeRecord) {
      const mergeSubject: DeliveryLineageSubject = {
        status: 'completed',
        headCommit: mergeRecord.mergeCommit,
        baseCommit: result.workspace?.baseCommit ?? null,
      };
      if (hasDeliveryLineageSubject(mergeSubject) && probeDeliveryLineage(mergeSubject, probeFor(result.taskId)) === 'merged') {
        mergedExcluded += 1;
        continue;
      }
    }
    deliveries.push(judged.entry);
  }
  return {
    status: 'available',
    deliveries,
    scanned: windowResults.length,
    unknown,
    mergedExcluded,
    mergeLedgerState: mergeLedger.state,
    ...(mergeLedger.reason ? { mergeLedgerReason: mergeLedger.reason } : {}),
    discardedExcluded,
    discardLedgerState: discards.state,
    ...(discards.reason ? { discardLedgerReason: discards.reason } : {}),
  };
}

/**
 * 未并回一路的废弃账本读法（@since mission_1797525504779_18）—— 复用 `readDeliveryDiscards`
 *   这一份解析（不另起炉灶写第二份读法）：ok / missing 都拿真账目；没接 dataDir ⇒ 视同
 *   missing（这个宿主本来就没装配 discard 面，按「没有废弃过」处理 —— 现行为不变）；
 *   degraded ⇒ 空集降级 + 降级原因如实带出（调用方决定怎么报，不吞错）。
 */
async function readUnmergedDeliveryDiscards(host: NeedsYouReadHost): Promise<{
  readonly state: DeliveryDiscardsView['state'];
  readonly records: ReadonlyMap<string, DeliveryDiscardRecord>;
  readonly reason?: string;
}> {
  if (!host.dataDir) {
    return { state: 'missing', records: new Map() };
  }
  const view = await readDeliveryDiscards(host.dataDir);
  if (view.state === 'degraded') {
    return { state: 'degraded', records: view.records, reason: DISCARD_LEDGER_DEGRADED_REASON };
  }
  return { state: view.state, records: view.records };
}

/**
 * 「需要你」收件箱段（mission_1796770596007_7 S2）—— **纯读投影**：不改相位、不发命令；
 * 形状、去重、排序、截断都在 core/needs-you（buildNeedsYouSummary），这里只把真实实体翻成它的入参，
 * 并逐路如实报数据源在不在。
 * 时间不编造：since 只取实体上已有的时间戳 ——
 *   - 任务没有「进入 awaiting_approval 的时刻」⇒ 待批准任务一律不传 since（ageUnknown）；
 *   - pending 编组取 createdAt；需求门取 updatedAt ?? registeredAt；
 *   - 自循环 needs_driver 取 driverAction.requestedAt，其余取 updatedAt（见 evalLoopInput）；
 *   - 未并回交付取 timing.completedAt ?? endedAt（@since task_1797175679268_3）。
 * world_state 恒 available（世界态就是本次调用的那份快照）；Atlas 段没有列出端口 ⇒ 恒 not_available、恒为空。
 * async 的唯一原因：未并回一路要翻任务结果的 done 视图（分页读口是 Promise）——其余各路仍是同步取。
 */
async function needsYouSection(context: {
  readonly host: NeedsYouReadHost;
  readonly state: WorldState;
  readonly instanceId: string;
  readonly blocked: MissionQueue['blocked'];
  readonly scopedGates: ScopedRequirementGates | null;
  readonly now: number;
}): Promise<NeedsYouSection> {
  const { host, state, instanceId, blocked, scopedGates, now } = context;
  // 被依赖挡住的 pending 编组：未满足依赖的标题（已不在名册的依赖没有标题 ⇒ 用 id）。
  const blockedBy = new Map(
    blocked.map((blockage) => [
      blockage.mission.id,
      blockage.dependencies.map((dependency) => dependency.title ?? dependency.id),
    ]),
  );
  const evalLoops = evalLoopSource(host, instanceId);
  const unmerged = await unmergedDeliveryScan(host, instanceId);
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
    // 未并回交付：判定成了才入列（unmerged）；探针判不了 / 没接 ⇒ 这一路不传，sources 里如实说明。
    ...(unmerged.status === 'available' && unmerged.deliveries.length > 0
      ? { unmergedDeliveries: unmerged.deliveries }
      : {}),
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
      task_results: unmerged.status === 'available'
        ? unmerged.unknown > 0
          ? {
              status: 'unavailable' as const,
              reason: `有 ${unmerged.unknown} 条已完成交付的并回状态判不了（探针判不了 / 没记提交），未计入未并回清单`,
            }
          : unmerged.discardLedgerState === 'degraded'
            ? {
                status: 'available' as const,
                reason: unmerged.discardLedgerReason,
              }
            : unmerged.mergeLedgerState === 'degraded'
              ? {
                  status: 'available' as const,
                  reason: unmerged.mergeLedgerReason,
                }
              : { status: 'available' as const }
        : { status: unmerged.status, reason: unmerged.reason ?? TASK_RESULTS_NOT_AVAILABLE_REASON },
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
    '边界：只读、按 instance_id 隔离；blocked 项带未满足依赖的 id、标题与相位。',
    '读哪本副本（@since task_1798717413810_4）：缺省读**驾驶面沙盒**（wsp_sandbox）—— 界面切副本 / 退大厅不再改这份读数；显式给 instance_id 才读别的副本。',
    'wip_limit 的缺省值与 stratix_mission_ready 同一口径：调度策略里的在制上限段（missionWip：逐实例覆盖优先于全局 limit；策略里没这一段就是 2）—— 两处读的是同一份策略、同一个实例，所以 ready / wip_occupants / wip_limit 三个数字永远对得上；本次调用显式给了 wip_limit 就以入参为准。',
    'ready 段与 stratix_mission_ready 同口径：已拆解的父任务（带 decomposition 记录）不列，它的活已分给子任务。',
    '在制占用明细（wip_occupants 段）：与 stratix_mission_ready 同口径同一份投影（count === in_progress）—— ' +
      '每条给出占用者 id、相位、占用理由（在跑 / 待批准 / 排队僵尸 / 确认未派出 / 挂载全收尾但没收尾）' +
      '与收尾通道（先 stratix_task_cancel 收挂载任务，再 stratix_mission_cancel 撤编组任务）。',
    `空占未派出告警（@since task_1797942340730_12）：confirmed 相位 + 名下 0 挂载 + 距创建超过 ${MISSION_STALE_UNDISPATCHED_MS / 3_600_000} 小时的占用者，` +
      '明细里多出 stale_undispatched（标记）+ stale_advice（建议处置文案，含 stratix_mission_cancel 收口通道）；不成立时这两把键不存在。',
    '缺口账本：gap_ledger 段给出本实例被拒最多的工具 / 错误码（Top 10）与最近样例；读不到时如实报 unavailable，不表示没有缺口。',
    '需求门：requirement_gates 段按实例过滤，只列本实例里还没通过的需求门（哪道门在等回答、哪道门打回了什么，带任务的标题与相位）；已收尾（done / cancelled）或已从战场移除的任务上的门计入 omitted_terminal，别的副本的门计入 omitted_other_instance；本进程没有账本时如实报 not_available，不表示没有门。',
    '需要你（needs_you 段，只读投影）：在等人的事项清单 —— 任务待批准 / 编组待确认 / 需求门没过 / 自循环等副驾或等人 / 拉取式任务的阻塞提问 / 未并回交付（已完成但没并回基线，是否并回等人裁决，清单另见 stratix_unmerged_deliveries）；按已等待时长降序、不知道等了多久的排最后；窗口最多 20 条，其中编组待确认最多 8 条、地图段最多 4 条（积压的编组不把批准 / 提问挤出窗口），counts 按全量；每条带 blockedKind 与 action（处理它的工具名与参数）。',
    'needs_you 的时间口径：since 只取实体上已有的时间戳，没有就 ageUnknown=true、不编造（待批准任务没有「进入待批准」的时间戳，一律 ageUnknown）。',
    'needs_you.sources 逐路如实报数据源在不在：not_available / unavailable 的那一路不计入 items，它在 counts 里是 0 不表示没有；Atlas 段一路恒为 not_available；task_results 一路（未并回交付）在探针判不了若干条时如实报 unavailable，判不了的条数不冒充结论。告警类（命令被拒、driver_not_active、熔断 open）不是待办、不进这一段。',
    'needs_you 未并回一路的废弃口径（@since mission_1797525504779_18）：已废弃交付（task_id 在 discard 账本里，无论 reason）⇒ 判「已废弃」，从第七类 unmerged_delivery 排除，counts 只数未废弃条目；账本读不到（损坏 / 没落盘目录）⇒ 按分支实况照报（task_results 源 available 但 reason 里如实说降级），判不了 ≠ 判没了。',
    'needs_you 未并回一路的 docs 线口径（@since task_1798415991026_31）：交付提交是 origin/docs/product-atlas 的祖先 ⇒ 同样判「已并回」（文档线交付按设计不并回 master），不进第七类 unmerged_delivery；两条基线都不是才照列。',
    'needs_you 未并回一路的合并台账口径（@since mission_1797805713196_13）：交付已在 stratix_delivery_merge 合并台账里（outcome=merged / already_merged）且台账并回提交经同一探针判「在当前基线血统上」⇒ 判「已并回」，从第七类 unmerged_delivery 排除 —— cherry-pick 并回的交付信封 head 恒不在血统上，只认台账才不误报；台账没记录、或台账提交判不了 / 不在血统上 ⇒ 照列（不假绿）；台账读不到 ⇒ 按分支实况照报，判不了 ≠ 判没了。',
    '自循环 needs_driver 的那条先用 stratix_driver_claim 认领当前副本；确认本身走 service 的 HTTP 口（MCP 面没有对应工具）。',
    '超时风险由 running task 的 startedAt 与 timeoutMs 现算。越界风险聚合本副本最近 200 条终态任务结果信封：',
    'writeScope 未通过或有 violations，或 g2 存在且未通过，即为命中；按记录时间倒序最多列 20 条，out_of_bounds_total 是窗口内命中总数。',
    '任务结果读口未装配或读取失败时，越界风险为空且 risk_capabilities.out_of_bounds 为 not_available，不表示已经检测通过；预算将尽仍无结构化事实。',
    '错误：invalid_arguments / internal_error。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      instance_id: { type: 'string', description: '项目实例 id；缺省为驾驶面沙盒（wsp_sandbox）—— 不随界面当前所在副本 / 大厅态变（@since task_1798717413810_4）。' },
      wip_limit: {
        type: 'integer', minimum: 0, maximum: MAX_MISSION_WIP_LIMIT, default: DEFAULT_MISSION_WIP_LIMIT,
        description: '同时在制的 confirmed/running mission 上限（0..100）。不传时取调度策略里的在制上限段（missionWip：逐实例覆盖优先于全局 limit），策略里没这一段就是 2；传了就以入参为准。',
      },
    },
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'internal_error'],
  readOnly: true,
  handler: async (args, host) => {
    // 读面按副本取数（@since task_1798717413810_4 · R3）：与 stratix_mission_ready 同一口径 ——
    //   缺省沙盒、显式 instance 才读别的副本；界面切副本 / 退大厅不再把副驾看板读空。
    const instanceId = readScopeInstanceId(args);
    const state = readWorldState(host, instanceId);
    // 账本**只读一次**（与 stratix_mission_ready 同一份）：就绪队列要有效优先级、占用明细要确认时刻。
    const ledger = readMissionMetadataLedger(host);
    const queue = buildMissionQueue(
      mergeMissionMetadata(state.missions, ledger),
      instanceId,
      readWipLimit(args, host, instanceId),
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
    // 需求门查表跨副本（@since task_1798717413810_4 · R3）：本次请求的那本副本 ⊕ 活 store 的名册。
    const missionsById = missionLookupMap(state.missions, host.getWorldState().missions);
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
        ready: {
          count: confirmableReady(queue).length,
          items: confirmableReady(queue).map((mission) => missionItem(mission, state.tasks ?? [])),
        },
        running: { count: running.length, items: running.map((mission) => missionItem(mission, state.tasks ?? [])) },
        // 在制占用明细（@since task_1797121255183_7）：count === in_progress；每条带占用理由与收尾通道。
        wip_occupants: wipOccupantsSection(state, occupancy, confirmedAtMapOf(ledger)),
        // 待复核档（@since task_1797009318241_10）：done 只认显式关单，所以「活儿干完但还没拍板」
        // 这一档必须如实单列 —— 少了它，看板上就会把「没关单」读成「还没干完」。
        awaiting_review: {
          count: awaitingReview.length,
          items: awaitingReview.map((mission) => missionItem(mission, state.tasks ?? [])),
        },
        blocked: {
          count: queue.blocked.length,
          items: queue.blocked.map((blockage) => ({
            ...missionItem(blockage.mission, state.tasks ?? []),
            blocked_by_dependencies: blockage.dependencies.map((dependency) => ({
              id: dependency.id,
              title: dependency.title,
              phase: dependency.phase,
            })),
          })),
        },
        done: { count: done.length, items: done.map((mission) => missionItem(mission, state.tasks ?? [])) },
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
        needs_you: await needsYouSection({ host, state, instanceId, blocked: queue.blocked, scopedGates, now }),
      },
    });
  },
};

/**
 * 「需要你」收件箱的对外读口（task_1796779191256_3）—— **纯读**：不发命令、不改相位、不缓存。
 * 与 `stratix_copilot_status` 的 `needs_you` 段是**同一个拼装函数**（needsYouSection）：
 * 取世界态 → 就绪队列里被依赖挡住的 blocked 清单 → 需求门按副本过滤 → 成段。
 *
 * why async（@since task_1797175679268_3）：未并回交付一路要翻任务结果的 done 视图，
 *   那个读口是 Promise（分页）—— 同一个拼装函数只有一个，别的两路（HTTP / MCP）都跟着 async；
 *   同步时代「拿到的就是快照」的语义没变，只是多等一拍翻页。
 *
 * why 单独导出：界面不能调 MCP，但收件箱只能有一份真相 —— 界面读到的与副驾看到的若是两份拼装，
 *   迟早对不上（副驾说「有一条在等你」，界面上却是空的）。所以 HTTP 读口走这里；
 *   MCP 工具的 handler 走它自己那一段（它要为摘要的其余各段复用同一份 queue / scopedGates / now，
 *   不能改成调这个函数），两边汇到同一个 needsYouSection、同一套口径。
 *
 * @param host       最小只读端口（见 NeedsYouReadHost）。
 * @param instanceId 副本 id —— **不在这里缺省**：活跃副本的回落（`activeInstanceId ?? DEFAULT_INSTANCE_ID`）
 *   由调用方做（HTTP 读口 src/stratix-gateway/api/routes/needs-you.ts —— 界面读的是**界面投影**，
 *   跟界面当前所在的那本副本走，与 MCP 驾驶面缺省沙盒的口径**刻意不同**，两者别混）。
 * @param now        「现在」；缺省取调用那一刻的 Date.now()（每次调用各取一次，不缓存）。
 */
export async function readNeedsYou(
  host: NeedsYouReadHost,
  instanceId: string,
  now: number = Date.now()
): Promise<NeedsYouSection> {
  const state = host.getWorldState();
  // 在制上限用缺省值：它只影响就绪队列的 ready 段，这里只取 blocked 清单（与上限无关）。
  const queue = buildMissionQueue(
    mergeMissionMetadata(state.missions, readMissionMetadataLedger(host)),
    instanceId,
    DEFAULT_MISSION_WIP_LIMIT,
    gateDependencyOptions(host, state.missions ?? [])
  );
  const missionsById = new Map((state.missions ?? []).map((mission) => [mission.id, mission]));
  const scopedGates = scopedRequirementGates(host, missionsById, instanceId);
  return needsYouSection({ host, state, instanceId, blocked: queue.blocked, scopedGates, now });
}

/* ------------------------------------------------------------------ *
 * 未并回交付的只读清单工具（@since task_1797175679268_3）
 * ------------------------------------------------------------------ */

/**
 * 未并回交付的判据一条：git merge-base --is-ancestor <head> <当前基线 origin/master>
 * （口径见 docs/UNMERGED-DELIVERY.md；口径修正 task_1797202141806_16 —— 基线从「信封里的交付时分叉点」
 * 改成「服务侧当前基线」，旧口径恒判「未并回」）。
 */

/**
 * 默认与上限：默认 50、上限 200（并回判定是每条一次 git 探针，不给无界调用留口子）。
 * @since task_1797566363937_40 数值搬进 @stratix/contracts（请求契约与工具同源一份）。
 */

/** 单条未并回交付的出参形状（含判定结论；unknown 一律不出现在 items，只在 meta 里如实报数）。 */
interface UnmergedDeliveryEntry {
  readonly task_id: string;
  readonly title: string | null;
  readonly branch: string | null;
  readonly base_commit: string | null;
  readonly head_commit: string | null;
  readonly completed_at: number | null;
  /**
   * 判定结论（@since task_1797970009553_8 起不止 unmerged 一档）：
   *   - `unmerged`：真悬空（血统判未并回，且本轮没有收编强证据）；
   *   - `superseded`：同 mission 链被更晚完成的交付接替（**默认视图不列**，见 include_superseded）；
   *   - `adopted`：内容级强证据判「整份已在基线里」（**默认视图不列**，见 include_adopted）。
   *
   * why 后两档默认不列：收尾盘点要的是「还需要人裁决的悬空交付」——
   *   已被接替 / 已被收编的交付列在里面只是噪音（真悬空被淹没）。
   */
  readonly verdict: 'unmerged' | 'superseded' | 'adopted';
  /** 完成时间缺失（信封没记 completedAt / endedAt）⇒ true，不编造时间。 */
  readonly age_unknown: boolean;
  /**
   * 未废弃条恒 false（@since mission_1797525504779_18）：清单里**只剩未废弃条**后这个状态位
   *   失去区分度 —— 保留恒 false 是为回执形状逐字兼容（已废弃的条目整条不出现，而非换形状）。
   *   why 不冒充消失：排除事实在 discarded_excluded_count 与 discard_ledger_state 里如实对账。
   */
  readonly discarded: false;
  /**
   * 同 mission 链接替者（@since task_1797970009553_8）：**仅** verdict=superseded 的条目带这个键
   *   —— 接替它的那条交付的任务号。缺省即没被接替。
   */
  readonly superseded_by?: string;
  /**
   * **悬空实现**明细（@since task_1798636931699_8 · 事故 task_1798591671078_5）：
   *   收尾时**没进任何提交**的合同内外文件（只躺在工作区里 ⇒ 交付头里没有 ⇒ 从未并回）。
   *   仅在确有一批时写出（形状不变纪律：没有则键不出现）。
   *   why 要点名：这批文件是「交付看着干净、实际货没进来」的物证 —— 父会话据此知道
   *   并回这个分支**不会**把它们带进基线（它们压根不在任何提交里）。
   */
  readonly stranded_untracked?: readonly string[];
  /**
   * 跨链收编的**辅助判定**（@since task_1797970009553_8）：证据面，不改血统判定
   *   （verdict=unmerged 的条目也可能带 adopted 之外的证据）。
   *   收编强证据（adopted）会把条目挪出默认视图；部分证据 / 链级证据只作附注。
   */
  readonly adoption: AdoptionEvidence;
}

const UNMERGED_DELIVERIES_NOT_AVAILABLE_REASON =
  '本进程没有任务结果读口或交付血统探针（未接 service 的宿主），做不了并回判定';

/**
 * 判定 + 分页 + 时间窗的核心：翻 done 视图（单页上限沿用 TASK_RESULT_PAGE_LIMIT=100），
 * 逐条判血统，**只收未废弃的 unmerged**（@since mission_1797525504779_18：discard 账本里的
 * task_id 是第一类排除事实 —— 无论 reason，判「已废弃」排除出清单，条数在 discardedExcluded 如实报；
 * 账本读不动（degraded / unavailable）⇒ discards 为空集，按分支实况照报，判不了 ≠ 判没了），
 * 再按时间窗过滤、按 completed_at 升序（最老的悬空排最前；
 * 没记完成时间的排最后 —— 不编造时间）、截页。
 *
 * why 不在窗口扫描层做时间过滤：探针结果没有缓存穿透时间窗的意义（单进程内存账），
 *   先判后滤能让「unknown 有几条」的账目覆盖整个窗口（含窗外的），meta 里如实报。
 */
async function collectUnmergedDeliveries(host: McpHost, options: {
  readonly instanceId: string;
  readonly since?: number;
  readonly until?: number;
  /** 已废弃交付的标记（@since task_1797304699299_13）：第一类排除事实 —— 在账本里就排除出清单。 */
  readonly discards: ReadonlyMap<string, DeliveryDiscardRecord>;
  /** 合并台账里「已并回」的账（@since mission_1797805713196_13）：第二类排除事实。 */
  readonly mergeLedger: ReadonlyMap<string, DeliveryMergeLedgerEntry>;
  /** 任务 → 编组归属（@since task_1797970009553_8）：同链收敛判据的归属键；没有归属不参与。 */
  readonly missionBindings: ReadonlyMap<string, string>;
  /** 收编探针（@since task_1797970009553_8）：null = 本进程没有 git 探针 ⇒ 收编判定一律 unknown。 */
  readonly adoptionProbe: AdoptionGitProbe | null;
  /**
   * 任务 → 仓库根的**取数口**（@since task_1797973188431_16 续作修正）：
   *   收编探针要在**那个仓**里问 git ⇒ 得知道每条任务所在仓库的根。
   *
   * why 是取数口而不是「一份现成的映射」：登记处是真机上 **72 MB / 数千条目** 的运行期文件，
   *   整份读进内存再解析是几百 MB 的堆峰（@since task_1797973188431_16 改成流式扫描）。
   *   改成**按需取**：先算出「本轮真要探的那几十条」，再只按这几十条去扫登记处（可早停）——
   *   不为不探的条付扫描代价，扫描成本也不随登记处总条目数线性膨胀。
   */
  readonly resolveSourceRoots?: (taskIds: readonly string[]) => Promise<ReadonlyMap<string, string>>;
}): Promise<{
  readonly entries: readonly UnmergedDeliveryEntry[];
  readonly scanned: number;
  readonly unmergedTotal: number;
  readonly unknown: number;
  readonly discardedExcluded: number;
  readonly mergedExcluded: number;
  /** 同 mission 链接替掉的条数（@since task_1797970009553_8）：默认视图里它们不列。 */
  readonly supersededTotal: number;
  /** 收编强证据判成 adopted 的条数（@since task_1797970009553_8）：默认视图里它们不列。 */
  readonly adoptedTotal: number;
  /** 本轮实际做了收编探针的条数（git 调用有成本 —— 封顶，探不上的在 adoptionUnchecked 里）。 */
  readonly adoptionChecked: number;
  /** 本轮没探到的条数（超出探针上限）：它们的收编判定是 unknown（不猜）。 */
  readonly adoptionUnchecked: number;
}> {
  const windowResults = [
    ...await readCompletedResultsWindow(host, options.instanceId, UNMERGED_DELIVERY_SCAN_LIMIT),
    // @since task_1797854573942_16：failed 窗口也进清单（**留下了交付快照**的失败交付
    //   —— 真机 m35 那类：门禁全绿后死在写交付报告步，交付悬空没人管）。
    ...await readFailedResultsWindow(host, options.instanceId, UNMERGED_DELIVERY_SCAN_LIMIT),
  ];
  const probe = host.deliveryLineage!;
  // **每条交付自己的仓根**（@since task_1798740693928_4）：血统事实问的是「这个提交在
  //   **它自己那条线**的基线上吗」—— world 交付的提交在 world 仓里，拿 server 仓问
  //   merge-base ⇒ 探针判不出（null）⇒ 未并回清单里它既不算未并回也不算已并回，只进
  //   unknown_count —— **看板为零的假闭环**（真机：World PR#12 已真实合并，两本副本里都没列它）。
  //   仓根事实源 = 工作区登记条目的 sourceRoot（那条工作区物化时的仓）；没有登记仓根的
  //   照缺省口径问（活跃实例的项目根）—— 既有行为逐字不变。
  const lineageSourceRoots = options.resolveSourceRoots
    ? await options.resolveSourceRoots(windowResults.map((result) => result.taskId))
    : new Map<string, string>();
  /** 逐条按**它自己的仓根**问血统（同一条链上的两处问法共用这一份口径）。 */
  const probeFor = (taskId: string): DeliveryLineageProbe =>
    (head: string, base: string) => probe(head, base, lineageSourceRoots.get(taskId) ?? null);
  const all: UnmergedDeliveryEntry[] = [];
  let unknown = 0;
  let discardedExcluded = 0;
  let mergedExcluded = 0;
  // 已并回的交付（血统判 merged 或台账排除）—— 同 mission 链的“兄弟已并回”证据要用。
  const mergedTaskIds = new Set<string>();
  // 未并回但过了时间窗的候选（血统已判、合并台账也问过了）。
  const candidates: {
    readonly result: TaskResultEnvelope;
    readonly completedAt: number | null;
  }[] = [];
  for (const result of windowResults) {
    if (!inInstanceScope(result, options.instanceId)) continue;
    // 先问废弃账本再判血统：已废弃的（无论 reason）⇒ 判「已废弃」，排除出清单（第一类事实优先）。
    if (options.discards.has(result.taskId)) {
      discardedExcluded += 1;
      continue;
    }
    // 逐条按**它自己的仓根**问血统（R3 补 · @since task_1798751677513_7）——
    //   上面那把 `probeFor` 是按任务号取仓根的读口；**首次血统判定也必须走它**：
    //   拿缺省 server 探针问 world 交付 ⇒ 探针返 null（提交不在 server 仓里）
    //   ⇒ verdict 先落 unknown，压根进不了后面的台账判读 —— World 交付在未并回看板上
    //   既不算未并回也不算已并回（看板为零的假闭环）。
    const judged = judgeDeliveryEnvelope(result, probeFor(result.taskId));
    if (judged.verdict === 'merged') {
      mergedTaskIds.add(result.taskId);
      continue;
    }
    if (judged.verdict !== 'unmerged') {
      if (judged.verdict === 'unknown') unknown += 1;
      continue;
    }
    // 合并台账（@since mission_1797805713196_13）：探针判「未并回」但台账记了「已并回」的，
    //   拿台账 mergeCommit 过同一道资格门（非空、≠ 基线）再问同一探针 —— mergeCommit 在
    //   当前基线血统上 ⇒ 这份交付真落了基线（cherry-pick 并回的 head 不在血统上也会被认出）；
    //   mergeCommit 判不了（null / 抛错 / 不合格）⇒ 不排除，照列（不假绿）。
    const mergeRecord = options.mergeLedger.get(result.taskId);
    if (mergeRecord) {
      const mergeSubject: DeliveryLineageSubject = {
        status: 'completed',
        headCommit: mergeRecord.mergeCommit,
        baseCommit: result.workspace?.baseCommit ?? null,
      };
      if (hasDeliveryLineageSubject(mergeSubject) && probeDeliveryLineage(mergeSubject, probeFor(result.taskId)) === 'merged') {
        mergedExcluded += 1;
        mergedTaskIds.add(result.taskId);
        continue;
      }
    }
    const completedAt = result.timing?.completedAt ?? result.endedAt ?? null;
    if (options.since !== undefined && (completedAt === null || completedAt < options.since)) continue;
    if (options.until !== undefined && (completedAt === null || completedAt > options.until)) continue;
    candidates.push({ result, completedAt });
  }

  // ── 同 mission 链的收敛（@since task_1797970009553_8）──
  //   归属键 = 归属台账（任务 → 编组）；**没归属的记录不参与**（判不出同链 ⇒ 不误标）。
  //   链上接替者可以是**已并回**的交付 —— 所以收敛记录取的是**整个窗口**（不只未并回的那些）。
  const convergenceRecords: DeliveryConvergenceRecord[] = [];
  for (const result of windowResults) {
    if (!inInstanceScope(result, options.instanceId)) continue;
    const head = result.workspace?.headCommit ?? null;
    const base = result.workspace?.baseCommit ?? null;
    const record: DeliveryConvergenceRecord = {
      taskId: result.taskId,
      missionId: options.missionBindings.get(result.taskId) ?? null,
      headCommit: head,
      baseCommit: base,
      status: result.status,
      completedAt: result.timing?.completedAt ?? result.endedAt ?? null,
    };
    if (!hasDeliverySnapshot(record)) continue;
    convergenceRecords.push(record);
  }
  const supersededBy = computeSupersededBy(convergenceRecords);
  // 同 mission 链里已并回的兄弟（按归属分组，供“兄弟已并回”证据用）。
  const mergedSiblingsByMission = new Map<string, Set<string>>();
  for (const record of convergenceRecords) {
    if (!record.missionId || !mergedTaskIds.has(record.taskId)) continue;
    const bucket = mergedSiblingsByMission.get(record.missionId);
    if (bucket) bucket.add(record.taskId);
    else mergedSiblingsByMission.set(record.missionId, new Set([record.taskId]));
  }

  // ── 收编辅助判定（@since task_1797970009553_8）──
  //   探针有成本（每条两三次 git）⇒ 本轮封顶 MAX_ADOPTION_PROBES 条；探不上的如实报 unknown。
  //   三轮走（@since task_1797973188431_16 续作修正）：
  //     ① 先定「本轮真要探的条」（没被接替 + 提交指称齐 + 预算够）；
  //     ② 再按这批条去取仓库根（登记处扫描可早停 —— 不为不探的条付扫描代价）；
  //     ③ 逐条出证据、如实报 checked / unchecked。
  //   why ① 和 ③ 分开：原先一条一条现取仓库根，取数与判定缠在一起，
  //     「探不上的条」（超预算 / 拿不到仓根 / 提交指称不可用）**没被计入 unchecked** ——
  //     计数与事实对不上（口径说「没探到的都报数」，实际漏报）。现在两档都如实报。
  let adoptionBudget = MAX_ADOPTION_PROBES;
  const probeTargets = new Set<string>();
  for (const candidate of candidates) {
    if (supersededBy.get(candidate.result.taskId)) continue;
    const head = candidate.result.workspace?.headCommit ?? null;
    const base = candidate.result.workspace?.baseCommit ?? null;
    if (!head || !base) continue;
    if (adoptionBudget <= 0) break;
    adoptionBudget -= 1;
    probeTargets.add(candidate.result.taskId);
  }
  // 仓库根：只按「真要探的条」取（取数口内部可早停）。
  const sourceRoots = options.resolveSourceRoots
    ? await options.resolveSourceRoots([...probeTargets])
    : new Map<string, string>();
  let adoptionChecked = 0;
  let adoptionUnchecked = 0;
  let supersededTotal = 0;
  let adoptedTotal = 0;
  for (const candidate of candidates) {
    const { result, completedAt } = candidate;
    const superseding = supersededBy.get(result.taskId) ?? null;
    const missionId = options.missionBindings.get(result.taskId) ?? null;
    const siblings = missionId ? mergedSiblingsByMission.get(missionId) ?? new Set<string>() : new Set<string>();
    // 兄弟集里去掉自己（自己没并回，不算兄弟证据）。
    const mergedSiblings = new Set([...siblings].filter((taskId) => taskId !== result.taskId));
    let gitEvidence = null;
    if (!superseding && options.adoptionProbe && probeTargets.has(result.taskId)) {
      const repoRoot = sourceRoots.get(result.taskId);
      const head = result.workspace?.headCommit ?? null;
      const base = result.workspace?.baseCommit ?? null;
      if (repoRoot && head && base) {
        adoptionChecked += 1;
        gitEvidence = options.adoptionProbe({
          repoRoot,
          headCommit: head,
          baseCommit: base,
          files: result.changes?.files?.map((file) => file.path) ?? [],
        });
      } else {
        // 该探但探不成（拿不到仓根 / 提交指称不可用）⇒ 如实计入 unchecked。
        adoptionUnchecked += 1;
      }
    } else if (!superseding) {
      // 该探却没轮到（超预算 / 提交指称不可用 / 本进程没有探针）⇒ 如实计入 unchecked。
      adoptionUnchecked += 1;
    }
    const adoption = computeAdoptionEvidence({
      supersededBy: superseding,
      mergedSiblingTaskIds: mergedSiblings,
      mergeLedgerTaskIds: options.mergeLedger.has(result.taskId) ? new Set([result.taskId]) : new Set<string>(),
      git: gitEvidence,
    });
    const verdict: UnmergedDeliveryEntry['verdict'] = superseding
      ? 'superseded'
      : adoption.verdict === 'adopted'
        ? 'adopted'
        : 'unmerged';
    const stranded = strandedUntracked(result);
    if (verdict === 'superseded') supersededTotal += 1;
    if (verdict === 'adopted') adoptedTotal += 1;
    all.push({
      task_id: result.taskId,
      title: result.goalTitle ?? null,
      branch: result.workspace?.branch ?? null,
      base_commit: result.workspace?.baseCommit ?? null,
      head_commit: result.workspace?.headCommit ?? null,
      completed_at: completedAt,
      verdict,
      age_unknown: completedAt === null,
      discarded: false,
      ...(superseding ? { superseded_by: superseding } : {}),
      // 悬空实现明细（@since task_1798636931699_8）：没进任何提交的文件 ——
      //   并回这个分支不会把它们带进基线（它们不在任何提交里）。
      ...(stranded.length > 0 ? { stranded_untracked: stranded } : {}),
      adoption,
    });
  }
  // 最老的悬空排前面：越老越可能是父会话忘了收尾的，人看清单时先看它。
  const sorted = [...all].sort((a, b) => (a.completed_at ?? Number.MAX_SAFE_INTEGER) - (b.completed_at ?? Number.MAX_SAFE_INTEGER));
  return {
    entries: sorted,
    scanned: windowResults.length,
    unmergedTotal: all.length,
    unknown,
    discardedExcluded,
    mergedExcluded,
    supersededTotal,
    adoptedTotal,
    adoptionChecked,
    adoptionUnchecked,
  };
}

export const unmergedDeliveriesTool: ToolSpec = {
  name: 'stratix_unmerged_deliveries',
  domain: 'task',
  verb: 'unmerged_deliveries',
  order: 3.4,
  readOnly: true,
  errors: ['invalid_arguments', 'internal_error'],
  description: [
    '列出已完成但尚未并回当前基线的任务交付（未并回 = 交付提交不是当前基线（origin/master）的祖先，git merge-base --is-ancestor 判定；docs 线交付（@since task_1798415991026_31）改按基线表判：是 origin/docs/product-atlas 的祖先同样算已并回，不列；**例外**：stratix_delivery_merge 的合并台账（@since mission_1797805713196_13）记了该任务已并回、且台账里的并回提交自己就在当前基线血统上 ⇒ 判「已并回」不列 —— cherry-pick 并回的交付信封 head 永远不在血统上，只有台账记得它真落了基线；只读判定，不合并、不推送）。',
    'failed 交付也进清单（@since task_1797854573942_16）：failed 任务若**留下了交付快照**（工作区分支长出过提交 —— 典型形态：门禁全绿后死在「写交付报告」步，真机 m35），那笔交付同样悬空 ⇒ 照列（判据与 completed 交付同一把尺，只是资格门的 status 不同）；failed 任务**没留快照**的压根没有交付，不列、也不混进 unknown_count。并回这批交付用 stratix_delivery_merge 的 merge_failed=true（原生并回通道）；宣告作废用 stratix_task_discard_delivery。',
    '**悬空实现**也进清单（@since task_1798636931699_8 · 事故 task_1798591671078_5）：收尾时**没进任何提交**的文件（只躺在任务工作区里 ⇒ 交付头里根本没有它们 ⇒ 那部分实现**从未并回基线**）⇒ 这份交付即便「交付头已在血统上」也照列（此前按「只看交付头」判已并回就整条不列 ⇒ 实证 unmerged=0，而实现全在工作区没进提交 = 空壳交付被当成完成）；这类条目带 stranded_untracked（没进提交的文件清单）—— 并回该分支**不会**把它们带进基线（它们不在任何提交里），要么让 worker 补提交，要么改合同把它们登记进写范围；确认残留不再需要时，用 stratix_task_discard_delivery 只废弃这部分残留（头部已并回的事实不改写）。',
    '何时用：收尾盘点哪些任务的活儿干完了但分支还悬着没并回（如父会话复核后忘了合并）、或交付前确认当前副本没有悬空交付；何时不用：看单份任务的完整结果信封用 stratix_task_result，看是否已并回之外的收尾状态用 stratix_copilot_status。',
    '边界：只读；按 instance_id 隔离；每条带任务号 / 标题 / 分支 / 交付时基线与末端提交 / 完成时间与 verdict=unmerged（判据对照的是服务侧当前基线 origin/master；条目里的 base_commit 是这条交付自己的分叉点，仅供定位分支）；已并回的不列，探针判不了（基线或提交不可达、git 不可用、信封没记提交）的也不列、只在 unknown_count 如实报数（不猜结论）；完成时间缺失的条目 age_unknown=true、排序时排最后（不编造时间）；**已被宣告废弃的交付不列**（@since mission_1797525504779_18：discard 账本是第一类排除事实 —— task_id 在 discards 里即判已废弃，无论 reason；本轮排除条数见 discarded_excluded_count，账本状态见 discard_ledger_state）；**合并台账记了已并回的也不列**（@since mission_1797805713196_13：delivery-merges-audit 台账是第二类排除事实 —— 台账 outcome=merged/already_merged 且台账并回提交经同一探针判「在当前基线血统上」才排除；台账没记录、或台账提交判不了 / 不在血统上 ⇒ 照列不假绿；本轮排除条数见 merged_excluded_count，台账状态见 merge_ledger_state，读不动时降级照旧按分支实况报）——两类排除事实都只收窄清单：排除的事实留在账本与审计里，不丢。',
    '上限与分页：单次最多返回 200 条（缺省 50），扫描窗口最多翻 200 条已完成结果；返回带 next_cursor，非空则还有下一页，用返回的 cursor 原样续读；支持 completed_after / completed_before 按完成时间（毫秒时间戳）过滤；判成 unmerged 且未被两类排除事实排除的总数见 unmerged_count（本轮废弃排除条数见 discarded_excluded_count，本轮合并台账排除条数见 merged_excluded_count）。',
    '处置过滤（@since task_1797566363937_40）：可选 excluded_task_ids（字符串数组）—— 调用方已经处置过（已废弃 / 已并回 / 已忽略）的任务号列进来，这些条目**不进清单**（整条移除，不是打状态位），本轮被排除的条数见 excluded_count；不带该键（空数组等同不带）时回执与现状逐字节一致（连 excluded_count 这个键都没有）。why：调用方已处置的条目每轮重新出现在清单里，就是逼它每轮重新 triage 同一批条目。',
    '收敛与收编辅助判定（@since task_1797970009553_8）：清单里的每条交付都带一份收编证据（adoption 段：verdict + signals）。① **同 mission 链收敛**：链内更晚完成、且自己留有交付快照的那条交付接替前面的 ⇒ 旧条 verdict=superseded、superseded_by=<新任务号>，**默认视图不列**（include_superseded=true 才列）。② **跨链收编辅助判定**（只作证据，不改血统判定）：patch-id 等价（交付的每个提交在基线里都有等价补丁 —— cherry-pick / rebase 收编的典型形态）/ 内容级收编（交付改过的每个文件，其交付版本都在基线该文件的历史里 —— squash 并回 / 同功能重做的典型形态）/ 同链兄弟已并回 / 合并台账记过并回；证据足（整份内容已在基线里）⇒ verdict=adopted，**默认视图不列**（include_adopted=true 才列）。why 收编强证据也要藏：收尾盘点要的是「还需要人裁决的悬空交付」——已被接替 / 已被收编的交付列在里面只是噪音。③ 没有收编证据的历史记录**保持 unmerged**（不误标）；判不了（git 不可用 / 提交不可达 / 没装归属台账）⇒ adoption.verdict=unknown，不猜。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      instance_id: {
        type: 'string',
        description: '项目实例 id（副本）；缺省用当前活跃副本',
      },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: UNMERGED_DELIVERIES_MAX_LIMIT,
        default: UNMERGED_DELIVERIES_DEFAULT_LIMIT,
        description: '单页条数上限（1..200，缺省 50）',
      },
      cursor: {
        type: 'string',
        description: '分页游标：上一次回包的 next_cursor 原样传回',
      },
      completed_after: {
        type: 'number',
        description: '只列完成时间晚于该毫秒时间戳的（不含等于）',
      },
      completed_before: {
        type: 'number',
        description: '只列完成时间不晚于该毫秒时间戳的（含等于）',
      },
      excluded_task_ids: {
        type: 'array',
        items: { type: 'string', minLength: 1 },
        description: '处置过滤：这些任务号的条目不进清单（整条移除）；空数组 = 不带键 = 不过滤',
      },
      include_superseded: {
        type: 'boolean',
        description: '把同 mission 链被接替的交付（verdict=superseded）也列出来（缺省 false = 只列真悬空）',
      },
      include_adopted: {
        type: 'boolean',
        description: '把收编强证据判成 adopted 的交付（内容整份已在基线里）也列出来（缺省 false = 只列真悬空）',
      },
    },
  },
  async handler(args, host) {
    // 读面按副本取数（@since task_1798717413810_4 · R3）：缺省沙盒、显式 instance 才读别的副本 ——
    //   与 stratix_mission_ready / stratix_copilot_status 同一口径（界面切副本 / 退大厅不改读数）。
    const instanceId = readScopeInstanceId(args);
    const limit = optionalInteger(args, 'limit', { min: 1, max: UNMERGED_DELIVERIES_MAX_LIMIT })
      ?? UNMERGED_DELIVERIES_DEFAULT_LIMIT;
    const cursor = optionalString(args, 'cursor');
    const completedAfter = optionalNumber(args, 'completed_after');
    const completedBefore = optionalNumber(args, 'completed_before');
    // 处置过滤（@since task_1797566363937_40）：调用方已处置过的任务号列进来 ⇒ 这些条目不进清单。
    //   空数组 = 不带键（不过滤）；不带键 ⇒ 回执逐字节维持现状（连 excluded_count 键都不带）。
    const excludedTaskIds = optionalStringArray(args, 'excluded_task_ids');
    // 收敛视图开关（@since task_1797970009553_8）：缺省都是 false —— 默认视图只列真悬空。
    const includeSuperseded = optionalBoolean(args, 'include_superseded', false);
    const includeAdopted = optionalBoolean(args, 'include_adopted', false);
    // 请求形状走契约包（UnmergedDeliveriesRequest）：工具认的字段与跨进程调用方引用的类型同一份。
    const request: UnmergedDeliveriesRequest = {
      instance_id: instanceId,
      limit,
      ...(cursor === undefined ? {} : { cursor }),
      ...(completedAfter === undefined ? {} : { completed_after: completedAfter }),
      ...(completedBefore === undefined ? {} : { completed_before: completedBefore }),
      ...(excludedTaskIds === undefined ? {} : { excluded_task_ids: excludedTaskIds }),
    };
    if (!host.taskResults || !host.deliveryLineage) {
      throw new McpToolError('internal_error', UNMERGED_DELIVERIES_NOT_AVAILABLE_REASON, {
        hint: '本进程未装配任务结果读口或交付血统探针；经 gateway HTTP 面的宿主才有（/api/needs-you 的 task_results 源同样会报 not_available）',
      });
    }
    if (completedAfter !== undefined && completedBefore !== undefined && completedAfter > completedBefore) {
      throw new McpToolError('invalid_arguments', 'completed_after 不能晚于 completed_before', {
        hint: '时间窗为空：completed_after 要早于或等于 completed_before',
      });
    }
    // 游标按「(completed_at, task_id)」编码：翻页期间窗口推进也不重不漏（探针无全局缓存键，不按索引翻）。
    const decodedCursor = cursor === undefined ? null : decodeUnmergedCursor(cursor);
    // 废弃标记读口（@since task_1797304699299_13；@since mission_1797525504779_18 起是第一类
    //   排除事实）：读不到就按「没有废弃过」处理（fail-open），并把账本状态如实报出来
    //   （degraded / unavailable 不冒充「一条都没废弃」—— 降级时排除判定整体缺席，照旧按分支实况报）。
    const discards = host.dataDir
      ? await readDeliveryDiscards(host.dataDir)
      : { state: 'unavailable' as const, records: new Map<string, DeliveryDiscardRecord>() };
    // 合并台账读口（@since mission_1797805713196_13）：与 discards 同款 fail-open —— 读不到
    //   按「没并过账」处理，状态如实报出来（degraded / unavailable 不冒充「一笔都没并」）。
    const mergeLedger = host.dataDir
      ? await readDeliveryMergeLedger(host.dataDir)
      : { state: 'unavailable' as const, records: new Map<string, DeliveryMergeLedgerEntry>(), ignoredLines: 0 };
    // 归属台账（@since task_1797970009553_8）：任务 → 编组。同链收敛判据的归属键。
    //   读不动 ⇒ 空集（fail-open）：没有归属就没有同链判定，历史记录保持 unmerged（不误标）。
    const missionBindings = host.dataDir
      ? await readMissionBindingLedger(host.dataDir)
      : { state: 'unavailable' as const, bindings: new Map<string, string>(), ignoredLines: 0 };
    // 收编探针（@since task_1797970009553_8）：要问 git「内容还在不在基线里」——
    //   仓库根从工作区登记处取（任务工作区被回收后目录是空的，只有登记处还指着那个仓）。
    //   取数口按需取（@since task_1797973188431_16 续作修正）：登记处是真机上 72 MB 的运行期文件，
    //   只按「本轮真要探的那些条」去扫（可早停），不整份读、不为不探的条付代价。
    const resolveSourceRoots = async (
      taskIds: readonly string[],
    ): Promise<ReadonlyMap<string, string>> => {
      if (!host.dataDir || taskIds.length === 0) return new Map<string, string>();
      return await readWorkspaceSourceRoots(host.dataDir, new Set(taskIds));
    };
    const collected = await collectUnmergedDeliveries(host, {
      instanceId,
      ...(completedAfter !== undefined ? { since: completedAfter } : {}),
      ...(completedBefore !== undefined ? { until: completedBefore } : {}),
      discards: discards.records,
      mergeLedger: mergeLedger.records,
      missionBindings: missionBindings.bindings,
      adoptionProbe: createGitAdoptionProbe(),
      resolveSourceRoots,
    });
    // 收敛视图过滤（@since task_1797970009553_8）：默认视图只留真悬空（verdict=unmerged）；
    //   superseded / adopted 两档默认不列（要看就显式打开开关）—— 排除的事实留在计数里，不丢。
    const visible = collected.entries.filter((entry) => {
      if (entry.verdict === 'superseded') return includeSuperseded;
      if (entry.verdict === 'adopted') return includeAdopted;
      return true;
    });
    // 处置过滤在分页之前做：被排除的条目不占页位，游标定位的也是「留在清单里的条目」。
    const exclusion = filterByExcludedTaskIds(visible, request.excluded_task_ids);
    const entries = exclusion.kept;
    const start = decodedCursor
      ? entries.findIndex((entry) =>
          entry.completed_at === decodedCursor.completedAt && entry.task_id === decodedCursor.taskId)
      : 0;
    const sliceStart = start < 0 ? entries.length : start;
    const page = entries.slice(sliceStart, sliceStart + limit);
    const next = entries[sliceStart + limit];
    return toToolResult(ok({
      instance_id: instanceId,
      items: page,
      returned: page.length,
      // 计数口径：unmerged_count 数的是「留在清单里、且判定为 unmerged 的条目」（处置过滤后）。
      //   why 只数 unmerged 那一档（@since task_1797973188431_16 续作修正）：调用方打开
      //   include_superseded / include_adopted 后清单里会混进另两档条目，若照「清单条数」报，
      //   这个键就名实不符（它叫 unmerged_count，却把 superseded / adopted 也算进去）——
      //   收割核对正是靠这个数判断「还有多少真悬空」，虚高就是误判。
      //   默认视图（两档都不列）下两者恒相等 ⇒ 既有回执形状与数值逐字不变。
      unmerged_count: entries.filter((entry) => entry.verdict === 'unmerged').length,
      // 处置过滤排除条数（对账用）：只在调用方点名排除时带这个键 —— 不带键时回执逐字节不变。
      ...(request.excluded_task_ids === undefined || request.excluded_task_ids.length === 0
        ? {}
        : { excluded_count: exclusion.excludedCount }),
      // 本轮被排除的已废弃条数（对账用；账本降级时恒 0 —— 判不了 ≠ 判没了）。
      discarded_excluded_count: collected.discardedExcluded,
      // 本轮被合并台账排除的条数（@since mission_1797805713196_13，对账用；台账降级时恒 0）。
      merged_excluded_count: collected.mergedExcluded,
      // 合并台账状态：ok = 读到了；missing = 还没有台账（没并过账）；degraded = 读不动 / 整档坏；
      //   unavailable = 本进程没有落盘目录。
      merge_ledger_state: mergeLedger.state,
      unknown_count: collected.unknown,
      scanned_count: collected.scanned,
      // 废弃账本状态：ok = 读到了；missing = 还没有账本（没废弃过）；degraded = 文件坏了；
      //   unavailable = 本进程没有落盘目录。
      discard_ledger_state: discards.state,
      // 同 mission 链接替掉的条数（@since task_1797970009553_8）：默认视图里它们不列（要看就传 include_superseded）。
      superseded_count: collected.supersededTotal,
      // 收编强证据判成 adopted 的条数（@since task_1797970009553_8）：默认视图里它们不列（要看就传 include_adopted）。
      adopted_excluded_count: collected.adoptedTotal,
      // 本轮实际做了收编探针的条数 / 没探到的条数（@since task_1797970009553_8，对账用：
      //   探针有成本、每轮封顶；没探到的那些收编判定是 unknown，不猜）。
      adoption_checked_count: collected.adoptionChecked,
      adoption_unchecked_count: collected.adoptionUnchecked,
      // 归属台账状态（@since task_1797970009553_8）：ok = 读到了；missing = 还没有台账（从没记过归属
      //   ⇒ 同链判不出来，历史记录保持 unmerged）；degraded = 读不动 / 整档坏；unavailable = 没有落盘目录。
      mission_binding_ledger_state: missionBindings.state,
      ...(next ? { next_cursor: encodeUnmergedCursor(next) } : {}),
    }));
  },
};

/** 游标编码/解码：base64url 的 JSON（completed_at, task_id）—— 工具不缓存游标，编码自足。 */
function encodeUnmergedCursor(entry: UnmergedDeliveryEntry): string {
  return Buffer.from(
    JSON.stringify({ completed_at: entry.completed_at, task_id: entry.task_id }),
    'utf8'
  ).toString('base64url');
}

function decodeUnmergedCursor(cursor: string): { readonly completedAt: number | null; readonly taskId: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw new McpToolError('invalid_arguments', 'cursor 不是本工具发出的游标', {
      hint: '游标要原样传回上一次回包的 next_cursor，不要自己构造',
    });
  }
  const record = parsed as { readonly completed_at?: unknown; readonly task_id?: unknown };
  if (typeof record.task_id !== 'string' || record.task_id.length === 0
    || (record.completed_at !== null && typeof record.completed_at !== 'number')) {
    throw new McpToolError('invalid_arguments', 'cursor 的内容不是本工具发出的游标', {
      hint: '游标要原样传回上一次回包的 next_cursor，不要自己构造',
    });
  }
  return { completedAt: record.completed_at ?? null, taskId: record.task_id };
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

/* ------------------------------------------------------------------ *
 * 交付废弃标记（@since task_1797304699299_13）
 * ------------------------------------------------------------------ */

/**
 * 交付废弃账本 —— 「这条交付作废了」的唯一落点。
 *
 * 落点：`<dataDir>/delivery-discards.json`（权威集合，有界）+ `<dataDir>/delivery-discards-audit.jsonl`
 *   （append-only 审计账本；行数封顶滚动 —— 与 copilot-events.jsonl 同纪律）。
 *
 * why 落在 dataDir 而不是 core 世界态：废弃**不是相位**（不改任务状态机、不改世界态），
 *   它是「这份交付不再计入收尾盘点、也不再挡住下一单派单」的**文件面**决定 ——
 *   与调度策略文件面 / 标签词表 / 双轨合成记录同一类（core 零 IO 铁律）。
 *
 * why 单独一份账本而不是塞进 task-artifacts/<id>/delivery.json 旁：delivery.json 是**交付产物**
 *   （谁交付的、验没验过），废弃标记是**收尾治理决定**（谁宣告作废、为什么）—— 两者生命周期不同
 *   （产物一次写完，治理决定可追加），混在一份文件里会让「产物」被「决定」改写。
 *
 * why 集合与审计分两个文件：集合要**有界**（谁被废弃了 —— 读口与续 WIP 预检都问它），
 *   审计要**可追**（每次标记动作一行：谁、什么时候、哪条任务、为什么）—— 审计滚动掉的历史不该
 *   把「现在还废弃着」的判定一起滚掉。
 */

/** 废弃集合文件名（相对 dataDir）。 */
export const DELIVERY_DISCARDS_FILE_NAME = 'delivery-discards.json';
/** 废弃审计账本文件名（相对 dataDir；append-only，超上限滚动只留最近若干行）。 */
export const DELIVERY_DISCARD_AUDIT_FILE_NAME = 'delivery-discards-audit.jsonl';
/** 废弃集合条数上限（超了按标记时刻淘汰最旧的 —— 有界，不无限长）。 */
export const MAX_DELIVERY_DISCARDS = 256;
/** 审计账本行数上限（同 copilot-events.jsonl：超了整档重写、只留最近若干行）。 */
export const MAX_DELIVERY_DISCARD_AUDIT_LINES = 500;
/** reason 的码点上限（契约里的长度上限一律按码点算）。 */
export const MAX_DELIVERY_DISCARD_REASON_CODE_POINTS = 500;

/** 一条废弃标记（谁、什么时候、哪条任务、为什么）。 */
export interface DeliveryDiscardRecord {
  readonly task_id: string;
  /** 显式跨副本标记的目标；缺省旧调用不写这个键。 */
  readonly instance_id?: ProjectInstanceId;
  /** 标记时刻（毫秒时间戳）。 */
  readonly at: number;
  /** 归属 driver（审计的 who —— 必须是当时的活跃 driver）。 */
  readonly by: string;
  /** 废弃理由（逐字落审计，不洗不截）。 */
  readonly reason: string;
}

/** 废弃集合账本（文件内容）。 */
export interface DeliveryDiscardsLedger {
  readonly version: number;
  readonly savedAt: number;
  readonly discards: Readonly<Record<string, DeliveryDiscardRecord>>;
}

/** 读口视图：state 如实说「有没有 / 读不读得动」。 */
export interface DeliveryDiscardsView {
  /**
   * ok = 账本读到了；missing = 还没有账本文件（= 什么都没废弃）；degraded = 文件坏了（按空集处理）；
   * unavailable = 本进程没有落盘目录（没地方可读）。
   */
  readonly state: 'ok' | 'missing' | 'degraded' | 'unavailable';
  readonly records: ReadonlyMap<string, DeliveryDiscardRecord>;
}

/** 空账本（文件不存在时用 —— 缺省即没废弃过任何交付，不是「读到了空账本」的假象）。 */
export function emptyDeliveryDiscardsLedger(): DeliveryDiscardsLedger {
  return { version: 1, savedAt: 0, discards: {} };
}

/** 废弃集合的绝对路径（dataDir 归宿主管，工具层只拼路径）。 */
export function deliveryDiscardsPath(dataDir: string): string {
  return path.join(dataDir, DELIVERY_DISCARDS_FILE_NAME);
}

/** 废弃审计账本的绝对路径。 */
export function deliveryDiscardAuditPath(dataDir: string): string {
  return path.join(dataDir, DELIVERY_DISCARD_AUDIT_FILE_NAME);
}

/**
 * 解析废弃集合正文；**坏文件抛错**（写面不许悄悄覆盖坏数据 ——
 *   与 mission-metadata-store 同款纪律：账本坏了要人来看，不许当空账本重写）。
 */
export function parseDeliveryDiscardsLedger(raw: string): DeliveryDiscardsLedger {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`废弃账本 ${DELIVERY_DISCARDS_FILE_NAME} 不是合法 JSON`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`废弃账本 ${DELIVERY_DISCARDS_FILE_NAME} 的结构不对`);
  }
  const record = parsed as {
    readonly version?: unknown;
    readonly savedAt?: unknown;
    readonly discards?: unknown;
  };
  if (record.discards === undefined || typeof record.discards !== 'object' || record.discards === null || Array.isArray(record.discards)) {
    throw new Error(`废弃账本 ${DELIVERY_DISCARDS_FILE_NAME} 缺 discards 段`);
  }
  const discards: Record<string, DeliveryDiscardRecord> = {};
  for (const [taskId, value] of Object.entries(record.discards as Record<string, unknown>)) {
    if (typeof value !== 'object' || value === null) {
      throw new Error(`废弃账本 ${DELIVERY_DISCARDS_FILE_NAME} 里 ${taskId} 的记录不是对象`);
    }
    const item = value as {
      readonly task_id?: unknown;
      readonly instance_id?: unknown;
      readonly at?: unknown;
      readonly by?: unknown;
      readonly reason?: unknown;
    };
    if (typeof item.task_id !== 'string' || typeof item.at !== 'number' || !Number.isFinite(item.at)
      || typeof item.by !== 'string' || typeof item.reason !== 'string'
      || (item.instance_id !== undefined && typeof item.instance_id !== 'string')) {
      throw new Error(`废弃账本 ${DELIVERY_DISCARDS_FILE_NAME} 里 ${taskId} 的记录字段不对`);
    }
    discards[taskId] = {
      task_id: item.task_id,
      ...(item.instance_id === undefined ? {} : { instance_id: item.instance_id as ProjectInstanceId }),
      at: item.at,
      by: item.by,
      reason: item.reason,
    };
  }
  return {
    version: typeof record.version === 'number' ? record.version : 1,
    savedAt: typeof record.savedAt === 'number' ? record.savedAt : 0,
    discards,
  };
}

/**
 * 读废弃集合（**只读**）。三种状态如实分开：
 *   ok = 读到了；missing = 文件还没有（= 没废弃过）；degraded = 文件坏了（按空集处理，
 *   fail-open —— 读口继续可用，预检按「没废弃过」处理 = 既有语义，坏文件本身由写面报错拦着）。
 */
export async function readDeliveryDiscards(dataDir: string): Promise<DeliveryDiscardsView> {
  let raw: string;
  try {
    raw = await fs.readFile(deliveryDiscardsPath(dataDir), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { state: 'missing', records: new Map() };
    }
    // 读不动（权限 / 目录坏）⇒ degraded：按空集继续，不冒充「读到了空账本」。
    return { state: 'degraded', records: new Map() };
  }
  try {
    const ledger = parseDeliveryDiscardsLedger(raw);
    return { state: 'ok', records: new Map(Object.entries(ledger.discards)) };
  } catch {
    return { state: 'degraded', records: new Map() };
  }
}

/**
 * 读废弃集合（**同步**版，@since task_1798116805342_53）——
 *   与 {@link readDeliveryDiscards} 同一份解析与同一组状态语义，差别只在**同步**。
 *
 * why 需要同步版：core 的交付血统门是**同步**端口（关单那一刻的命令是同步语义），
 *   外部归宿读口要在那道门里问「这条交付是不是已被宣告废弃」⇒ 不能 await。
 *   读取面还是同一份文件、同一份解析器（`parseDeliveryDiscardsLedger`）⇒ 两面不会漂。
 *
 * 状态语义逐字相同：ok = 读到了；missing = 文件还没有（= 没废弃过）；degraded = 文件坏了
 *   （按空集处理，fail-open —— 读口继续可用，坏文件本身由写面报错拦着）。
 */
export function readDeliveryDiscardsSync(dataDir: string): DeliveryDiscardsView {
  let raw: string;
  try {
    raw = readFileSync(deliveryDiscardsPath(dataDir), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { state: 'missing', records: new Map() };
    }
    // 读不动（权限 / 目录坏）⇒ degraded：按空集继续，不冒充「读到了空账本」。
    return { state: 'degraded', records: new Map() };
  }
  try {
    const ledger = parseDeliveryDiscardsLedger(raw);
    return { state: 'ok', records: new Map(Object.entries(ledger.discards)) };
  } catch {
    return { state: 'degraded', records: new Map() };
  }
}

/** 标记动作的结果（重复标记 = 幂等回执，不改历史）。 */
export interface DeliveryDiscardMarkResult {
  /** discarded = 本次真的标记了；already_discarded = 之前已标记（幂等，历史不改）。 */
  readonly status: 'discarded' | 'already_discarded';
  readonly record: DeliveryDiscardRecord;
  readonly changed: boolean;
}

/** 审计行（append-only；谁、什么时候、哪条任务、为什么、结果）。 */
interface DeliveryDiscardAuditLine {
  readonly at: number;
  readonly actor: string;
  readonly task_id: string;
  readonly instance_id?: ProjectInstanceId;
  readonly reason: string;
  readonly outcome: 'discarded' | 'already_discarded';
}

/**
 * 进程内串行化：标记是「读-改-写账本 + 追加审计」三步，并发标记会互相踩尾
 *   （同 copilot-events 档案的纪律：promise 链串起来，失败不断链）。
 */
let discardWriteTail: Promise<unknown> = Promise.resolve();

/** 追加一行审计；超上限整档重写只留最近若干行（append 式 + 有界）。 */
async function appendDeliveryDiscardAudit(dataDir: string, line: DeliveryDiscardAuditLine): Promise<void> {
  const auditPath = deliveryDiscardAuditPath(dataDir);
  let existing = '';
  try {
    existing = await fs.readFile(auditPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const lines = existing.split('\n').filter((item) => item.trim().length > 0);
  const next = [...lines, JSON.stringify(line)];
  const kept = next.length > MAX_DELIVERY_DISCARD_AUDIT_LINES
    ? next.slice(next.length - MAX_DELIVERY_DISCARD_AUDIT_LINES)
    : next;
  if (kept.length === lines.length + 1) {
    // 没触发滚动：纯追加一行（常态路径 O(1) 写，不整档重写）。
    await fs.appendFile(auditPath, `${JSON.stringify(line)}\n`, { encoding: 'utf8', flag: 'a' });
    return;
  }
  await fs.writeFile(auditPath, `${kept.join('\n')}\n`, { encoding: 'utf8' });
}

/** 原子替换账本（同目录临时文件 + rename —— 调度策略服务同款，避免半截文件）。 */
async function writeDeliveryDiscardsLedger(dataDir: string, ledger: DeliveryDiscardsLedger): Promise<void> {
  const target = deliveryDiscardsPath(dataDir);
  const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
  const bytes = Buffer.from(`${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
  await fs.writeFile(temporary, bytes, { flag: 'wx' });
  await fs.rename(temporary, target);
}

/**
 * 标记一条交付为「废弃」（受控写口）。
 *
 * 幂等：已废弃的再标一次 ⇒ 返回 already_discarded 回执、**不改历史**（原标记的
 *   时刻 / 归属 / 理由原样保留），审计另记一行 outcome=already_discarded（追得到谁又标了一次）。
 *
 * 审计与账本的一致性：先写账本再记审计；审计记不上 ⇒ **账本退回原样**并抛错
 *   （同调度策略服务的纪律：记不上审计就不算落过账）。
 */
export async function markDeliveryDiscard(input: {
  readonly dataDir: string;
  readonly taskId: string;
  readonly instanceId?: ProjectInstanceId;
  readonly reason: string;
  readonly by: string;
  readonly at?: number;
}): Promise<DeliveryDiscardMarkResult> {
  const at = input.at ?? Date.now();
  const run = async (): Promise<DeliveryDiscardMarkResult> => {
    const target = deliveryDiscardsPath(input.dataDir);
    let previousRaw: string | null = null;
    let ledger: DeliveryDiscardsLedger;
    try {
      previousRaw = await fs.readFile(target, 'utf8');
      ledger = parseDeliveryDiscardsLedger(previousRaw);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        // 账本坏了 ⇒ 拒写（不许拿空账本覆盖掉坏数据）；错误码由调用方翻成 internal_error。
        throw error;
      }
      ledger = emptyDeliveryDiscardsLedger();
    }
    const existing = ledger.discards[input.taskId];
    if (existing) {
      await appendDeliveryDiscardAudit(input.dataDir, {
        at,
        actor: input.by,
        task_id: input.taskId,
        ...(input.instanceId === undefined ? {} : { instance_id: input.instanceId }),
        reason: input.reason,
        outcome: 'already_discarded',
      });
      return { status: 'already_discarded', record: existing, changed: false };
    }
    const record: DeliveryDiscardRecord = {
      task_id: input.taskId,
      ...(input.instanceId === undefined ? {} : { instance_id: input.instanceId }),
      at,
      by: input.by,
      reason: input.reason,
    };
    const merged: Record<string, DeliveryDiscardRecord> = { ...ledger.discards, [input.taskId]: record };
    // 有界：超上限按标记时刻淘汰最旧的（新的留、旧的走）。
    const entries = Object.values(merged);
    const doomed = entries.length > MAX_DELIVERY_DISCARDS
      ? new Set(
          [...entries]
            .sort((a, b) => a.at - b.at)
            .slice(0, entries.length - MAX_DELIVERY_DISCARDS)
            .map((item) => item.task_id)
        )
      : new Set<string>();
    const next: DeliveryDiscardsLedger = {
      version: 1,
      savedAt: at,
      discards: Object.fromEntries(Object.entries(merged).filter(([taskId]) => !doomed.has(taskId))),
    };
    await writeDeliveryDiscardsLedger(input.dataDir, next);
    try {
      await appendDeliveryDiscardAudit(input.dataDir, {
        at,
        actor: input.by,
        task_id: input.taskId,
        ...(input.instanceId === undefined ? {} : { instance_id: input.instanceId }),
        reason: input.reason,
        outcome: 'discarded',
      });
    } catch (error) {
      // 审计记不上 ⇒ 账本退回原样（没落过账就不算废弃成功）。
      if (previousRaw === null) {
        await fs.rm(target, { force: true });
      } else {
        await fs.writeFile(target, previousRaw, { encoding: 'utf8' });
      }
      throw error;
    }
    return { status: 'discarded', record, changed: true };
  };
  discardWriteTail = discardWriteTail.then(run, run);
  return discardWriteTail.then((result) => result as DeliveryDiscardMarkResult);
}

/**
 * 失败现场文件名（`task-artifacts/<taskId>/` 下）—— 「现场已落盘」的判据
 * （@since task_1797320297060_32）。
 *
 * why 这两个：delivery.json = 交付门禁的写范围审计（死因 + 越界清单 + 验没验过），
 *   workspace.diff = 工作区改动快照（保留工作区被回收后仍可追）。任一在盘上 ⇒ 现场留住了。
 */
const FAILURE_SCENE_FILE_NAMES = ['delivery.json', 'workspace.diff'] as const;

/**
 * 取消/失败现场是否已落盘（@since task_1797320297060_32）。
 *
 * 判据：`task-artifacts/<taskId>/` 下有 delivery.json 或 workspace.diff 任一份。
 *   落点规则与 app 层同一份（task-workspace-reclaim-node / delivery-gate-service 都落在
 *   `<dataDir>/task-artifacts/<taskId>`）；信封自带的 rescueDir 优先（登记处记了别的位置时听它的）。
 *
 * why failed / cancelled 废弃要卡这道门：工作区一回收，终态现场就只剩这几个文件 —— 没有它们，
 *   「宣告作废」等于把取消/失败证据扔了（连死因都追不回来）。所以拿不到现场就**不收**，
 *   hint 指路先落证，而不是默默标了当没事发生。
 */
async function failureSceneOnDisk(
  dataDir: string,
  taskId: string,
  envelope: TaskResultEnvelope
): Promise<{
  readonly present: boolean;
  readonly directory: string | null;
  readonly files: readonly string[];
}> {
  const candidates = [
    envelope.artifacts?.rescueDir ?? null,
    path.join(dataDir, 'task-artifacts', taskId),
  ].filter((item): item is string => typeof item === 'string' && item.length > 0);
  for (const directory of candidates) {
    const files: string[] = [];
    for (const name of FAILURE_SCENE_FILE_NAMES) {
      try {
        const stat = await fs.stat(path.join(directory, name));
        if (stat.isFile()) files.push(name);
      } catch {
        // 这份文件不在盘上 —— 换下一个候选目录。
      }
    }
    if (files.length > 0) return { present: true, directory, files };
  }
  return { present: false, directory: null, files: [] };
}

/**
 * 受控标记口（`stratix_task_discard_delivery`）—— 把一条**已完成且还没并回（或头部已并回但仍有残留）**、
 * **已失败**或**已取消**的交付宣告作废。
 *
 * 为什么要这个口：交付做完却不并回（探针单 / 半成品 / 与主线冲突的方案）时，
 *   下一单同 base 的派单会被它的遗留改动挡住（续 WIP 预检判越界）——
 *   父会话只能手工删工作区删分支（2026-12-15 实证）。这个口把「宣告作废」变成**留痕**的动作。
 *
 * failed / cancelled 也收（@since task_1797320297060_32）：失败或取消交付同样可能留着一份
 *   **保留工作区**，同样压着同 base 的下一单；cancelled 即使 base=head，也可能只有合同外残留。
 *   前提是**取消/失败现场已落盘**（拿不到 ⇒ 仍拒，hint 指路先落证）：工作区一回收现场就没了，
 *   没有现场就不许宣告作废（不许把取消/失败证据扔了还装作收尾干净）。
 *
 * 归属闸：与 stratix_task_assign / stratix_dispatch_policy_set 同一把尺 ——
 *   当前端点的 driver 必须是本项目的活跃 driver，否则 driver_not_active。
 */
export const deliveryDiscardTool: ToolSpec = {
  name: 'stratix_task_discard_delivery',
  domain: 'task',
  verb: 'discard',
  order: 3.5,
  readOnly: false,
  errors: ['invalid_arguments', 'task_not_found', 'illegal_transition', 'driver_not_active', 'internal_error'],
  description: [
    '把一条已完成（尚未并回基线，或头已并回但仍有未提交残留）、已失败或已取消的任务交付宣告作废（废弃标记）：写一行废弃账本 + 一行审计（谁、什么时候、哪条任务、为什么），并让后续续 WIP 派单预检不再把这份交付留下的未提交改动算成越界触点。',
    '何时用：探针单 / 半成品 / 与主线冲突的方案交付完却没并回，且它压着的改动正挡着下一单派单（续 WIP 预检判 wip_touched_outside_allowed）—— 先宣告作废，下一单才派得出去；失败或取消交付同理（保留工作区或空交付的合同外残留也挡着下一单）；头部已并回但结果信封仍带 outOfScopeUntracked / untrackedNotCommitted 时，也可只废弃这部分 stranded 残留；何时不用：交付没问题只是还没并回（照常并回）；已并回且没有未提交残留的没有可废弃的东西（本工具拒收）。',
    '怎么用：带上 task_id 与 reason（reason 必填、逐字落审计）；要清理另一本副本的交付时另带 instanceId（协议层也接受 instance_id）。重复标记同一条任务是幂等的 —— 回执 status=already_discarded、历史标记（时刻 / 归属 / 理由）不改，审计另记一行。头已并回、只清理 stranded 残留时，回执另带 discard_scope=stranded_untracked、stranded_untracked 文件清单与 head_verdict=merged，明确废弃范围不包括已并回头部。',
    '边界：只作废「交付」这一层 —— 不改任务相位、不合并、不推送、不删文件、不删工作区也不删分支（那些是并回收尾面的事）；判据是「这条交付现在还没并回基线，或头部已并回但仍有结果信封记录的未提交残留」，判不了（探针缺席 / 提交不可达）时按「未判成已并回」处理并在回执里如实标 verdict=unknown；废弃失败或取消交付的前提是取消/失败现场已落盘（task-artifacts/<task_id>/ 下 delivery.json 或 workspace.diff 任一份在盘上），拿不到就拒收并指路先落证。',
    '跨副本：缺省不传 instanceId 时逐字保持当前活跃副本旧行为；显式传值时任务定位、driver 鉴权、账本/审计、回执与 poll.args.instance_id 全部指向目标副本，全程不调用 project.enter/exit、不改 UI activeInstanceId 或世界快照。错副本、未知副本与任务属于另一副本均按 task_not_found 拒。',
    '鉴权：与 stratix_task_assign 同一把尺 —— 行使身份必须是目标副本的活跃 driver，否则 driver_not_active（不可重试；身份取「driver 入参 → 端点的缺省 driver」，都没给按公共端点 external:mcp 算；审计里的归属就是过鉴权的那个身份）。',
    '错误：driver_not_active（行使身份不是目标副本的活跃 driver，不可重试）/ task_not_found（没有这条任务、它没有可废弃的交付，或交付不属于指定副本）/ illegal_transition（这条任务还没跑完，或它已取消/失败但取消/失败现场未落盘，或它的交付已并回基线且没有未提交残留 —— 没有可废弃的东西）/ invalid_arguments（参数形状不对：task_id / reason 缺失、reason 超长或 instanceId 为空）/ internal_error（本进程没有 dataDir / 任务结果读口 / 血统探针，或写账本记审计失败）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      task_id: {
        type: 'string',
        minLength: 1,
        description: '要废弃的交付的任务号（stratix_unmerged_deliveries 清单里的 task_id）',
      },
      reason: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_DELIVERY_DISCARD_REASON_CODE_POINTS,
        description: `废弃理由（必填；逐字落审计账本；上限 ${MAX_DELIVERY_DISCARD_REASON_CODE_POINTS} 码点）`,
      },
      // driver 入参（@since task_1797399499333_14）：身份取「driver 入参 → 端点缺省」——
      //   端点缺省身份是**端点属性**，不是调用方属性（公共端点 external:mcp 被外部 agent 复用时，
      //   它不是项目的活跃 driver ⇒ 真实调用方被挡死，2026-12-16 真机事故同一形态）。
      driver: CALLER_DRIVER_ARG_PROPERTY,
      instance_id: {
        type: 'string',
        minLength: 1,
        description: '交付所属的目标副本 id（选填）；缺省保持当前活跃副本旧行为。显式传值时按该副本定位任务并核其活跃 driver，不切换 UI 副本。',
      },
    },
    required: ['task_id', 'reason'],
  },
  async handler(args, host) {
    // 缺省路径先鉴权、后干活，顺序与旧调用一致；显式副本先只读定位任务，再按目标副本鉴权。
    // 身份取「driver 入参 → 端点缺省」（@since task_1797399499333_14，与 stratix_dispatch_policy_* 同一把尺）：
    //   形状不合规当场 invalid_arguments（不静默回落成端点身份），非活跃身份 driver_not_active（不可重试）。
    const driver = resolveCallerDriver(args, host);
    const explicitInstance = requestedWriteInstanceId(args);
    if (explicitInstance === null) authorizeDriver(host, driver);
    const taskId = requireString(args, 'task_id');
    const reason = requireString(args, 'reason');
    if (countCodePoints(reason) > MAX_DELIVERY_DISCARD_REASON_CODE_POINTS) {
      throw new McpToolError(
        'invalid_arguments',
        `reason 超过 ${MAX_DELIVERY_DISCARD_REASON_CODE_POINTS} 码点上限`,
        { hint: '把理由压短后重试（理由会逐字落审计账本）' }
      );
    }
    if (!host.dataDir) {
      throw new McpToolError('internal_error', '本进程没有落盘目录（未接 dataDir 的宿主），废弃标记无处可落', {
        hint: '走与 service 同进程的 HTTP /mcp 端点；这不是「标记失败没关系」',
      });
    }
    if (!host.taskResults) {
      throw new McpToolError('internal_error', '本进程没有任务结果读口（未接 service 的宿主），查不了这条交付', {
        hint: '走与 service 同进程的 HTTP /mcp 端点',
      });
    }
    if (!host.deliveryLineage) {
      throw new McpToolError('internal_error', '本进程没有交付血统探针（未接执行环的宿主），判不了这条交付并没并回', {
        hint: '走与 service 同进程的 HTTP /mcp 端点；判不了不等于已并回，但也别拿它当并回了',
      });
    }
    const envelope = await host.taskResults.get(taskId);
    if (!envelope) {
      throw new McpToolError('task_not_found', `任务 ${taskId} 不存在（或没有结果信封）—— 没有可废弃的交付`, {
        hint: '用 stratix_unmerged_deliveries 查清单里的 task_id',
      });
    }
    // 缺省写面仍认活 store 装的那本副本；显式 instanceId 只选目标，不替换 live store。
    const state = host.getWorldState();
    const instanceId = explicitInstance ?? writeInstanceId(args, state);
    if (!inInstanceScope(envelope, instanceId)) {
      if (explicitInstance !== null) {
        throw new McpToolError('task_not_found', `任务 ${taskId} 的交付不在指定副本（${instanceId}）—— 没有可废弃的交付`, {
          hint: 'instanceId 必须来自 stratix_unmerged_deliveries 的副本口径，且要是这条交付实际所属的副本',
        });
      }
      throw new McpToolError('task_not_found', `任务 ${taskId} 的交付不在当前副本（${instanceId}）—— 没有可废弃的交付`, {
        hint: '切到那条交付所属的副本再标；本工具不跨副本动手',
      });
    }
    if (explicitInstance !== null) {
      authorizeDriver(instanceDriverAuthorizationHost(host, instanceId), driver);
    }
    if (envelope.status !== 'completed') {
      // failed / cancelled 都是终态：保留工作区里的交付或空交付残留都可能压着同 base 的下一单。
      //   两者共用同一道现场门（拿不到 ⇒ 仍拒，hint 指路先落证），随后仍走原有血统判定。
      if (envelope.status === 'failed' || envelope.status === 'cancelled') {
        const scene = await failureSceneOnDisk(host.dataDir, taskId, envelope);
        if (!scene.present) {
          throw new McpToolError(
            'illegal_transition',
            `任务 ${taskId} 的取消/失败现场未落盘 —— 没有可废弃的东西`,
            {
              hint:
                '先落证：把取消/失败现场留痕到 task-artifacts/<task_id>/（delivery.json 或 workspace.diff 任一份），' +
                '再标废弃 —— 工作区一回收现场就只剩这些文件了；没有它们，宣告作废等于把取消/失败证据扔了',
            }
          );
        }
      } else {
        // running / queued / awaiting_approval：逐字不变（等它跑到终态再决定）。
        throw new McpToolError(
          'illegal_transition',
          `任务 ${taskId} 还没跑完（当前状态 ${envelope.status}）—— 交付还没成形，没有可废弃的东西`,
          { hint: '等它跑到终态再决定并回还是废弃' }
        );
      }
    }
    // 台账冲突判定（@since task_1797812968636_3）：failed 信封 + 合并台账记了已并回 + 探针证实
    //   台账提交在当前基线血统上 ⇒ 这笔并回已是既成事实 —— 废弃它改变不了基线血统，还打脸台账，
    //   给专门冲突文案（比 probe 通用拒收说得准：报出台账里的 merge_commit）。判定复用
    //   orchestration.judgeFailedRescue 同一份实现（信封按形状取 workspace 段；failed 挡在调用侧）；
    //   completed 信封不走这段（judgeDeliveryEnvelope 已有自己的 merged 拒收，逐字不变）；
    //   台账没账 / 探针判不出 ⇒ 判不了冲突，照旧往下走（verdict=unknown 如实报，不假绿）。
    //   唯一例外：结果信封确有 stranded 残留时，已并回的是头部，未提交残留仍可受控废弃；
    //   废弃账本与审计沿用同一份，回执另行点名 discard_scope，不改写头部与合并账事实。
    const stranded = strandedUntracked(envelope);
    const rescueConflicted = envelope.status === 'failed'
      ? await judgeFailedRescue(host, envelope, taskId)
      : null;
    if (rescueConflicted && stranded.length === 0) {
      throw new McpToolError(
        'illegal_transition',
        `任务 ${taskId} 的交付已并回当前基线（合并台账记有 merge_commit=${rescueConflicted.mergeCommit}）—— 已并回的交付没有可废弃的东西`,
        {
          hint: '这笔并回已是事实（rescue 补录口径），废弃动作改变不了基线血统 —— 交付侧无事可做；要修的是任务状态与台账语义，那不是本工具的事',
        }
      );
    }
    // 并回判定：已并回 ⇒ 没有可废弃的东西（拒收）；判不了 ⇒ 照标，回执里如实标 verdict=unknown。
    //   血统事实要问**这条交付自己的仓根**（R3 补 · @since task_1798751677513_7）——
    //   world 交付的提交在 world 仓里，拿 server 仓问 merge-base ⇒ 探针返 null ⇒ 判不了
    //   （本工具「判不了 ⇒ 按未判成已并回处理」）⇒ 一条**已在 world 并回**的交付照样能被
    //   宣告作废 —— 与未并回读面（collectUnmergedDeliveries）两处口径漂移。
    //   仓根事实源 = 工作区登记条目的 sourceRoot（那条工作区物化时的仓）；没有登记仓根的
    //   照缺省口径问（活跃实例的项目根）—— 既有行为逐字不变。
    const discardLineageProbe = host.deliveryLineage;
    const discardSourceRoots = await readWorkspaceSourceRoots(host.dataDir, new Set([taskId]));
    const discardProbe: DeliveryLineageProbe = (head: string, base: string) =>
      discardLineageProbe(head, base, discardSourceRoots.get(taskId) ?? null);
    const judged = judgeDeliveryEnvelope(envelope, discardProbe);
    if (judged.verdict === 'merged') {
      throw new McpToolError(
        'illegal_transition',
        `任务 ${taskId} 的交付已并回当前基线 —— 没有可废弃的东西`,
        { hint: '已并回的交付本来就不进未并回清单；要撤的是还没并回、准备丢弃的那条' }
      );
    }
    const strandedHeadDiscard = judged.verdict === 'unmerged'
      && (judged.headMerged || rescueConflicted !== null);
    const verdict = judged.verdict === 'unmerged' ? 'unmerged' : 'unknown';
    // 留痕记**过鉴权的那个身份**（@since task_1797399499333_14）：入参给了 driver 就是它，
    //   没给就是端点缺省身份 —— 审计要看出是谁宣告作废的，不能只记端点。
    const by = driver;
    let marked: DeliveryDiscardMarkResult;
    try {
      marked = await markDeliveryDiscard({
        dataDir: host.dataDir,
        taskId,
        ...(explicitInstance === null ? {} : { instanceId }),
        reason,
        by,
      });
    } catch (error) {
      throw new McpToolError('internal_error', `废弃标记落盘失败：${error instanceof Error ? error.message : String(error)}`, {
        hint: '查 service 进程日志确认 dataDir 是否可读写；账本坏了会整体拒写（不拿空账本覆盖坏数据）',
      });
    }
    return toToolResult(ok({
      task_id: taskId,
      ...(explicitInstance === null ? {} : { instance_id: instanceId }),
      status: marked.status,
      changed: marked.changed,
      verdict,
      ...(strandedHeadDiscard ? {
        discard_scope: 'stranded_untracked',
        stranded_untracked: stranded,
        head_verdict: 'merged',
        detail: '交付头已并回当前基线；本次只废弃结果信封记录的未提交残留，不改写头部、任务相位或合并台账',
      } : {}),
      reason: marked.record.reason,
      by: marked.record.by,
      at: marked.record.at,
      ledger_file: DELIVERY_DISCARDS_FILE_NAME,
      audit_file: DELIVERY_DISCARD_AUDIT_FILE_NAME,
      poll: { tool: 'stratix_unmerged_deliveries', args: { instance_id: instanceId } },
      // 废弃的是一条**失败**交付时多带一句说明（@since task_1797320297060_32）：
      //   completed 的回执形状逐字不变（这个键只在 failed 分支出现）。
      //   why 要说：status=discarded 说的是「废弃动作的结果」，不是任务相位；
      //   failed_is_truth 不因交付处置而改写。
      ...(envelope.status === 'failed' ? { task_status: 'failed' } : {}),
    }));
  },
};
