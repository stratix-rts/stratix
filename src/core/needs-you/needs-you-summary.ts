/**
 * 文件职责：**「需要你」收件箱的纯读投影**（@since task_1796774501137_4，编组任务 mission_1796770596007_7 的 S1 切片）——
 *   把各路「在等人」的事项投影成同一份 NeedsYouSummary：是什么（kind）、哪类阻塞（blockedKind）、
 *   等了多久（since / waitingMs / ageUnknown）、该用哪条工具处理（action）。
 *   五路：任务待批准 / 编组待确认 / 需求门没过 / 自循环等副驾或等人 / Atlas 段被挡。
 *   SAC B04 追加第六路：拉取式任务的阻塞提问（task_question —— pipeline.stage = needs_copilot 的在办任务）。
 *   @since task_1797175679268_3 追加第七路：未并回交付（unmerged_delivery）—— 已完成但血统上
 *   还没并回基线的任务交付等人裁决是否并回；判定本身在 delivery-lineage.ts（可注入探针），
 *   本模块只把判成 unmerged 的条目画进收件箱。
 *   @since task_1797204510300_27 追加第八路：派单失配（unmatched）—— 排队超过时限仍无人可领的任务，
 *   等人裁决怎么让它能被领（补画像 / 调池 / 改标签 / 拆任务）；清单由调度泵每拍写进进程内收件箱
 *   （core/needs-you/unmatched-inbox.ts），本模块从那份清单读出、画成条目。
 * 输入：NeedsYouInput —— 调用方给的结构化最小形状（七个只读列表 + 可选时钟 now）。
 * 输出：NeedsYouSummary —— items（按等待时长降序、最多 20 条）、counts（全量）、oldestWaitingMs（全量）、generatedAt。
 * 禁止事项：
 *   1. 改任何状态机、新增状态词 —— 这里只读投影：不写 store、不发命令、不产生任何副作用；
 *   2. 编造时间 —— 见下方「时间口径」；
 *   3. import app / gateway / hud / world / store、读文件 —— 零 IO；本模块唯一允许的「现在」
 *      是入参 now（缺省 Date.now()）；唯一的进程内共享是「派单失配」那份清单（写入方在泵侧，
 *      见下方「入队路径」—— 其余各路仍是纯函数、零全局状态）；
 *   4. 把告警类（命令被拒、driver_not_active、熔断 open、blockedBy 本身）当成待办 ——
 *      blockedBy 只是 pending 编组 detail 里的一句说明，那条编组本人确实在等人；
 *   5. 新开工具 —— action.tool 只指向已有的工具名；task.approve / task.reject 在 MCP 侧还没有，
 *      是板上已立的缺口，不在本单补。
 *
 * 时间口径（since 不编造）：
 *   since 一律是**调用方传进来的、实体上已有的时间戳**。传不了、或传来的不是有限数 ⇒ since = null、
 *   waitingMs = null、ageUnknown = true。本模块不替任何实体推算「进入等待的时刻」。各实体现有的事实
 *   （取哪个由调用方定）：
 *     - CharacterTask：只有 createdAt / startedAt / endedAt，**没有**「进入 awaiting_approval 的时刻」
 *       （requestApproval 动作带 at，但状态机只落 plan、不落时间）。
 *     - MissionView：只有 createdAt（没有「进入 pending 的时刻」）；pending 编组本模块取 createdAt。
 *     - 需求门 RequirementGateState：有 registeredAt，另有 updatedAt（裁定过才有值，否则 null）。
 *     - 自循环 EvalOptimizeLoopState：有 createdAt / updatedAt / endedAt；needs_driver 时
 *       driverAction.requestedAt 是「发出副驾确认请求」的时刻。都不保证等于「开始等人」的时刻。
 *     - Atlas 段 AtlasCopilotResultSegment：自身没有时间戳。
 *     - 派单失配（unmatched）：泵给的是**任务的 createdAt**（入队时刻，实体上已有的时间戳）——
 *       就是「这条任务进了队列多久」那个事实；给不了就不传（⇒ ageUnknown）。
 *
 * 分工：本模块（S1）只做纯函数；把真实实体映射成 NeedsYouInput、按实例过滤，是 S2 的事。
 * 内容拼装与副驾事件包（event-packet.ts，SAC D11）同层共用：task_question 一路的文案从
 * buildEventPacket 来，两处不再各写一份（文件内 questionDrafts 注）；unmatched 一路同款（文件内
 * unmatchedDrafts 注）。
 *
 * 入队路径（@since task_1797204510300_27）：本模块**保持纯读投影** —— 它不写 store、不发命令、
 * 不改任何状态机；「派单失配」这一路的**写入方在泵侧**：调度泵
 * （src/app/services/dispatch-pump-service.ts）每拍跑完 decide，把这一拍的 unmatched 清单整份写进
 * 进程内收件箱（unmatched-inbox.ts），本模块从那份清单读出画成条目。
 *   why 是「读进程内那份」而不是「装配层显式传」：装配层（gateway 的 needs_you 拼装，
 *   src/stratix-gateway/mcp/tools/governance.ts）不在本单写范围；泵与 gateway 同进程
 *   （组合根 src/stratix-gateway/service/stratix-service.ts 两者都在本进程），所以缺省读得到。
 *   显式传 `unmatched`（含显式传 null）则完全以来入参为准 —— 单测与别的宿主都走显式口，
 *   将来装配层接上以后，把缺省读去掉即可（本模块的其余行为不变）。
 */

import { buildEventPacket } from './event-packet';
import { processUnmatchedInbox, type UnmatchedInboxEntry } from './unmatched-inbox';

/* ------------------------------------------------------------------ *
 * 出参形状
 * ------------------------------------------------------------------ */

/** 六类「在等人」的事项（task_question：SAC B04 追加 —— 拉取式任务的阻塞提问）。
 *  第七类 unmerged_delivery（@since task_1797175679268_3）：已完成但未并回基线的交付等人裁决是否并回。 */
export type NeedsYouKind =
  | 'task_approval'
  | 'mission_confirm'
  | 'requirement_gate'
  | 'eval_loop'
  | 'atlas_block'
  | 'task_question'
  | 'unmerged_delivery';

/**
 * 收件箱条目实际能出的类别（八类 = 七类事项 + 派单失配 unmatched；@since task_1797204510300_27）。
 *
 * why 派单失配不并进 {@link NeedsYouKind}：HUD 的人读词表按 `Record<NeedsYouKind, string>` 穷举
 * （src/hud/panels/needs-you-catalog.ts:62），类别键一动就打到那个文件 —— 它不在本单写范围。
 * HUD 查词表是「查不到就原样带出」（labelOf），所以新类别在 HUD 上暂时显示 'unmatched' 原文；
 * 中文标签的补齐是别的单的事（与 task.approve 同款：板上已立的缺口，不在本单补）。
 */
export type NeedsYouItemKind = NeedsYouKind | 'unmatched';

/**
 * 各类计数（@since task_1797204510300_27 起是「七类恒在 + 派单失配可有可无」）：
 *   七类事项的键**恒在**（缺省 0，不缺键）；`unmatched` 这一键**只在有派单失配条目时出现**
 *   （没有就不出键，不是 undefined）—— 这样既有七类的键集不变（下游按七类穷举的地方不受影响），
 *   又不会漏计派单失配的条数。
 */
export type NeedsYouCounts = Readonly<Record<NeedsYouKind, number>> & { readonly unmatched?: number };

/** 阻塞类型只有三种：等批准（approval）/ 等回答（question）/ 等裁决（decision）。 */
export type NeedsYouBlockedKind = 'approval' | 'question' | 'decision';

/** 处理这条待办该调的工具与参数（只读提示，本模块不执行）。 */
export interface NeedsYouAction {
  readonly tool: string;
  readonly args: Readonly<Record<string, unknown>>;
}

/** 收件箱里的一条待办。可选字段缺省时**不出现键**（不是给出 undefined）。 */
export interface NeedsYouItem {
  /** `<kind>:<实体 id>`。 */
  readonly id: string;
  readonly kind: NeedsYouItemKind;
  readonly blockedKind: NeedsYouBlockedKind;
  readonly title: string;
  readonly characterId?: string;
  readonly missionId?: string;
  readonly taskId?: string;
  /** 未并回交付（unmerged_delivery，@since task_1797175679268_3）独有：工作区分支名；其它路不出现键。 */
  readonly branch?: string;
  /** 未并回交付独有：基线提交；其它路不出现键。 */
  readonly baseCommit?: string;
  /** 实体上已有的时间戳；没有 = null（不编造）。 */
  readonly since: number | null;
  /** now − since；since 为 null 时 null。 */
  readonly waitingMs: number | null;
  /** 实体上没有可用时间戳 = true。 */
  readonly ageUnknown: boolean;
  readonly action: NeedsYouAction;
  /** 人话：在等什么（需求门的问题数 / 被挡的依赖 / 自循环缺什么）。 */
  readonly detail: string;
}

/** 一份收件箱快照。 */
export interface NeedsYouSummary {
  /**
   * 窗口：先按 waitingMs 降序、ageUnknown 排最后，再**按类别保底取舍**（每类上限见 NEEDS_YOU_WINDOW_BY_KIND），
   * 总共最多 20 条（NEEDS_YOU_MAX_ITEMS），不回填。
   *
   * 为什么不是直接截前 20 条：待确认编组一积压就会占满整个窗口（真机读数 counts.mission_confirm = 74），
   * 把等得短的批准 / 提问挤出 items —— 收件箱最该让人看见的东西反而看不见。
   */
  readonly items: readonly NeedsYouItem[];
  /** 按 kind 计数，统计的是**全量**（去重后、取舍前），不是 items 窗口里的那几条。七类恒在；
   *  `unmatched`（派单失配）只在有这类条目时出现（见 {@link NeedsYouCounts}）。 */
  readonly counts: NeedsYouCounts;
  /** 全量里最大的 waitingMs；没有一条知道等了多久 = null。 */
  readonly oldestWaitingMs: number | null;
  /** 生成这份快照的「现在」（= 入参 now，缺省 Date.now()）。 */
  readonly generatedAt: number;
}

/* ------------------------------------------------------------------ *
 * 入参形状（结构化的最小形状；真实实体可以原样传）
 * ------------------------------------------------------------------ */

/**
 * 任务入参。本模块只取 `status === 'awaiting_approval'` 的（待批准），
 * 以及 `status === 'running'` 且 `pipeline.stage === 'needs_copilot'` 的（阻塞提问，SAC B04）。
 */
export interface NeedsYouTaskInput {
  readonly id: string;
  readonly status: string;
  readonly characterId?: string | null;
  readonly title?: string | null;
  readonly missionId?: string | null;
  /** 实体上已有的时间戳；没有就不传（⇒ ageUnknown）。 */
  readonly since?: number | null;
  /** 流水线细分阶段（SAC B04）：只有 needs_copilot + 挂起的提问会被读，其余不看。 */
  readonly pipeline?: {
    readonly stage?: string;
    readonly question?: { readonly text: string; readonly assumption?: string; readonly askedAt?: number } | null;
  } | null;
}

/** 编组入参。本模块只取 `phase === 'pending'` 且没有拆解记录的（与就绪队列同口径）。 */
export interface NeedsYouMissionInput {
  readonly id: string;
  readonly phase: string;
  readonly title?: string | null;
  /** 实体上已有的时间戳，pending 编组的 since 取它；传不了就不传（⇒ ageUnknown）。 */
  readonly createdAt?: number | null;
  /** 有拆解记录（真值）= 活已分给子任务，不入列。 */
  readonly decomposition?: unknown;
  /** 未满足依赖的标题；非空时 detail 写「被依赖挡住：…」，照常入列。 */
  readonly blockedBy?: readonly string[] | null;
}

/** 需求门入参。本模块只取 `status !== 'passed'` 的。 */
export interface NeedsYouRequirementGateInput {
  /** 门的实体 id；缺省用 `<missionId>:<kind>`（同一任务下的两道门各算一条）。 */
  readonly id?: string | null;
  readonly missionId: string;
  /** `requirement-clarify` / `requirement-match`。 */
  readonly kind: string;
  /** `open` / `awaiting_answers` / `rejected`（`passed` 不入列）。 */
  readonly status: string;
  /** 展示用的标题（通常是所属任务的标题）；缺省用「门名（missionId）」。 */
  readonly title?: string | null;
  readonly questions?: readonly string[] | null;
  readonly gaps?: readonly string[] | null;
  /** 实体上已有的时间戳；没有就不传（⇒ ageUnknown）。 */
  readonly since?: number | null;
}

/** 自循环入参。本模块只取 `needs_driver` / `needs_human` 两种状态。 */
export interface NeedsYouEvalLoopInput {
  readonly id: string;
  readonly status: string;
  readonly title?: string | null;
  /** 人话：缺什么（缺省由本模块按状态给一句）。 */
  readonly detail?: string | null;
  /** 实体上已有的时间戳；没有就不传（⇒ ageUnknown）。 */
  readonly since?: number | null;
  /** needs_driver 的认领目标；没给就不带 `instance_id` 键。 */
  readonly instanceId?: string | null;
  /**
   * 这条自循环所属的任务 id（v1.61）—— `stratix_eval_confirm` 的入参。
   * 没有它就不指向确认工具（只给得出详情入口）—— action 的参数不许编。
   */
  readonly taskId?: string | null;
  /**
   * 这条自循环登记在案的副驾 id（v1.61）—— `stratix_eval_confirm` 的 driver_id 入参。
   * 没有它就不带这个键（工具会自己核当前活跃副驾）。
   */
  readonly driverId?: string | null;
}

/** Atlas 段入参。调用方只传**被挡住**的段（本模块不判挡没挡）。 */
export interface NeedsYouAtlasSegmentInput {
  readonly id: string;
  readonly title?: string | null;
  /** 人话：被什么挡住（缺省由本模块给一句）。 */
  readonly detail?: string | null;
  /** 实体上已有的时间戳；没有就不传（⇒ ageUnknown）。 */
  readonly since?: number | null;
}

/**
 * 未并回交付的入参（@since task_1797175679268_3）。调用方只传**判定为 unmerged** 的记录：
 *   并没并回的判定（merged / unmerged / unknown，可注入探针）住在 delivery-lineage.ts，
 *   本模块不跑 git、不自己判 —— 谁拼装（gateway 的 readNeedsYou / MCP 工具）谁先判，判完把
 *   unmerged 的喂进来。unknown / merged / 没资格判的都不入列（unknown 在 counts 里是 0
 *   不表示没有，与其它路同款：拼装层用数据源状态如实说明）。
 */
export interface NeedsYouUnmergedDeliveryInput {
  /** 任务 id（任务号）—— id 与 action 参数都指向它。 */
  readonly id: string;
  /** 展示用的标题；缺省给「未并回交付：任务 <id>」。 */
  readonly title?: string | null;
  /** 任务工作区分支名（血统上悬着的那条分支）；没有就不传（title/detail 不编造分支名）。 */
  readonly branch?: string | null;
  /** 基线提交（交付时分支的起点）；没有就不传。 */
  readonly baseCommit?: string | null;
  /** 完成时间（实体上已有的时间戳：timing.completedAt ?? endedAt）；没有就不传（⇒ ageUnknown）。 */
  readonly since?: number | null;
  /** 人话补充（拼装层想说的口径，如「判定基线 x）；缺省由本模块给一句）。 */
  readonly detail?: string | null;
}

/**
 * 派单失配（unmatched）的入参（@since task_1797204510300_27）—— 与进程内收件箱里的一条同形状
 * （unmatched-inbox.ts 的 UnmatchedInboxEntry）。调用方只传**当前**的失配清单：
 *   - 缺省（不传 `unmatched`）⇒ 本模块读进程内那份清单（泵每拍写入，见 unmatched-inbox.ts）；
 *   - 显式传 `null` ⇒ 明确没有（不读进程内那份）；显式传数组 ⇒ 完全以入参为准。
 * 一条 = 一个任务 + 失配原因（UnmatchedReason 粗词）+ 挡住它的门 + 人话说明 + 排队起始时刻。
 */
export type NeedsYouUnmatchedInput = UnmatchedInboxEntry;

/** buildNeedsYouSummary 的入参。全部可选：缺省 / 空数组 / null 都按「没有」处理。 */
export interface NeedsYouInput {
  readonly tasks?: readonly NeedsYouTaskInput[] | null;
  readonly missions?: readonly NeedsYouMissionInput[] | null;
  readonly requirementGates?: readonly NeedsYouRequirementGateInput[] | null;
  readonly evalLoops?: readonly NeedsYouEvalLoopInput[] | null;
  readonly atlasSegments?: readonly NeedsYouAtlasSegmentInput[] | null;
  /** 未并回交付（@since task_1797175679268_3）：调用方判完只喂 unmerged 的。 */
  readonly unmergedDeliveries?: readonly NeedsYouUnmergedDeliveryInput[] | null;
  /**
   * 派单失配（@since task_1797204510300_27）：缺省 = 读进程内那份清单（泵写的）；
   * 显式传 null = 明确没有；显式传数组 = 完全以入参为准。
   */
  readonly unmatched?: readonly NeedsYouUnmatchedInput[] | null;
  /** 可选时钟（毫秒时间戳）；缺省 Date.now()。 */
  readonly now?: number | null;
}

/* ------------------------------------------------------------------ *
 * 常量：口径
 * ------------------------------------------------------------------ */

/** items 的总条数上限（counts 与 oldestWaitingMs 不受它影响）。 */
export const NEEDS_YOU_MAX_ITEMS = 20;

/**
 * 窗口里每个类别最多取几条（S2.5 窗口按类别保底，@since task_1796780416387_8）。
 *
 * 为什么按类别设上限：items 原先按「等待时长降序、未知殿后」排完直接截前 20 条。待确认编组一积压
 * （真机读数：counts.mission_confirm = 74，最久约 44.5 小时）就把窗口占满，新进的待批准任务 / 需求门
 * 等得短、排在后面，永远进不了 items。所以每类各设上限，积压的类别只占自己的名额。
 *
 * 8 / 4 是按那份 74 条积压的真机读数定的（待批准与需求门是等人拍板 / 等人回答，优先让人看见）；
 * 其余三类不另设，只受总上限 NEEDS_YOU_MAX_ITEMS 约束。
 */
export const NEEDS_YOU_WINDOW_BY_KIND: Readonly<Record<NeedsYouKind, number>> = Object.freeze({
  task_approval: NEEDS_YOU_MAX_ITEMS,
  requirement_gate: NEEDS_YOU_MAX_ITEMS,
  eval_loop: NEEDS_YOU_MAX_ITEMS,
  mission_confirm: 8,
  atlas_block: 4,
  // SAC B04：阻塞提问与待批准 / 需求门同属「等人拍板 / 等人回答」，不另设小上限。
  task_question: NEEDS_YOU_MAX_ITEMS,
  // 未并回交付（@since task_1797175679268_3）：同属「等人裁决」，不另设小上限。
  unmerged_delivery: NEEDS_YOU_MAX_ITEMS,
});

/**
 * 派单失配（unmatched）在窗口里最多取几条（@since task_1797204510300_27）—— 8 条，与待确认编组同口径。
 *
 * why 不并进 {@link NEEDS_YOU_WINDOW_BY_KIND}：那张表的**键集**是既有契约（七类，用例钉死：
 * src/core/__tests__/needs-you-summary.test.ts:319 / :882），多一个键就打红既有门禁；
 * 新类别的名字不进那张表，窗口上限走这一个数（取值口径与表里的同类一致）。
 */
export const NEEDS_YOU_UNMATCHED_WINDOW = 8;

/** detail 里最多内联几条明细原文（问题 / 差距）；条数照实给，超出只列前几条。 */
const MAX_DETAIL_EXAMPLES = 3;

const TASK_APPROVAL_DETAIL = '计划待批准：批准走 task.approve，驳回走 task.reject';

const MISSION_CONFIRM_DETAIL = '待确认开工：确认或拒绝走 stratix_mission_confirm';

/** 未并回交付的缺省 detail（@since task_1797175679268_3）—— 指向看清单与看详情的既有工具。 */
const UNMERGED_DELIVERY_DETAIL =
  '交付尚未并回基线（git merge-base 判定 off-master）：是否并回由人裁决；' +
  '清单看 stratix_unmerged_deliveries，详情看 stratix_task_result';

/** 阻塞提问进「需要你」的阶段词（DESIGN §8.3：blocked ↔ pipeline.stage = needs_copilot）。 */
const TASK_QUESTION_STAGE = 'needs_copilot';

/** 需求门的人读名。 */
const GATE_LABELS: Readonly<Record<string, string>> = {
  'requirement-clarify': '需求澄清门',
  'requirement-match': '需求对照门',
};

/* ------------------------------------------------------------------ *
 * 内部形状
 * ------------------------------------------------------------------ */

/** 一条待办在去重之前的草稿（since 合并完再算 waitingMs）。 */
interface NeedsYouDraft {
  readonly id: string;
  readonly kind: NeedsYouItemKind;
  readonly blockedKind: NeedsYouBlockedKind;
  readonly title: string;
  readonly characterId?: string;
  readonly missionId?: string;
  readonly taskId?: string;
  /** 未并回交付的工作区分支名（@since task_1797175679268_3）；其它路没有这个字段。 */
  readonly branch?: string;
  /** 未并回交付的基线提交（@since task_1797175679268_3）；其它路没有这个字段。 */
  readonly baseCommit?: string;
  readonly since: number | null;
  readonly action: NeedsYouAction;
  readonly detail: string;
}

/* ------------------------------------------------------------------ *
 * 小工具
 * ------------------------------------------------------------------ */

/** 当成列表读：缺省 / null / 不是数组 ⇒ 空数组。 */
function asList<T>(value: readonly T[] | null | undefined): readonly T[] {
  return Array.isArray(value) ? value : [];
}

/** 非空白字符串 ⇒ 原串（不改写）；空串 / 纯空白 / null / 缺省 ⇒ undefined。 */
function textOf(value: string | null | undefined): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

/** 有限数 ⇒ 原值；其余（NaN / Infinity / 非数 / 缺省）⇒ null。 */
function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** 字符串列表去掉空串（不是数组 ⇒ 空数组）。 */
function textListOf(value: readonly string[] | null | undefined): readonly string[] {
  return asList(value).filter((entry) => textOf(entry) !== undefined);
}

/** 明细原文的内联部分：`：甲、乙、丙`，超过上限补 ` 等 N 条`；没有明细 = 空串。 */
function examplesOf(entries: readonly string[]): string {
  if (entries.length === 0) return '';
  const shown = entries.slice(0, MAX_DETAIL_EXAMPLES).join('、');
  return `：${shown}${entries.length > MAX_DETAIL_EXAMPLES ? ` 等 ${entries.length} 条` : ''}`;
}

/** 重复 id 合并时取「更早」的 since：已知优先于未知，都已知取小。 */
function earlierSince(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.min(a, b);
}

/* ------------------------------------------------------------------ *
 * 五路投影：输入 ⇒ 草稿
 * ------------------------------------------------------------------ */

function taskDrafts(tasks: readonly NeedsYouTaskInput[] | null | undefined): NeedsYouDraft[] {
  const out: NeedsYouDraft[] = [];
  for (const task of asList(tasks)) {
    if (task.status !== 'awaiting_approval') continue;
    const id = textOf(task.id);
    // 没有可用实体 id 就不入列：id 与 action 参数都无从指向。
    if (id === undefined) continue;
    const characterId = textOf(task.characterId);
    const missionId = textOf(task.missionId);
    out.push({
      id: `task_approval:${id}`,
      kind: 'task_approval',
      blockedKind: 'approval',
      title: textOf(task.title) ?? `任务 ${id}`,
      ...(characterId === undefined ? {} : { characterId }),
      ...(missionId === undefined ? {} : { missionId }),
      taskId: id,
      since: finiteOrNull(task.since),
      action: { tool: 'task.approve', args: { task_id: id } },
      detail: TASK_APPROVAL_DETAIL,
    });
  }
  return out;
}

/**
 * 拉取式任务的阻塞提问（SAC B04）：worker 调 stratix_task_question 问了阻塞问题，在等人回答 ——
 * 相位还是 running，阶段停在 needs_copilot。since 取提问时刻（实体上已有，不编造）。
 * 回答（steer）不在 B04 范围：action 只指向看详情的既有工具。
 *
 * 内容拼装走副驾事件包（SAC D11 ②）：title / detail 从 buildEventPacket 的 task_question 路来，
 * 本函数不再自己写句子 —— 需求门两轮未过的转副驾（needs_copilot，SAC FIX2）也把提问挂在
 * pipeline.question 上、进同一个类别，同一份拼装器保证两条出口的话长得一致；
 * 类别键（task_question）与字段形状不动，事件包是内容的拼装器、不是新类别。
 */
function questionDrafts(
  tasks: readonly NeedsYouTaskInput[] | null | undefined,
  now: number,
): NeedsYouDraft[] {
  const out: NeedsYouDraft[] = [];
  for (const task of asList(tasks)) {
    const question = task.pipeline?.question;
    if (task.status !== 'running' || task.pipeline?.stage !== TASK_QUESTION_STAGE) continue;
    // 没有提问原文（或缺省 / 纯空白）⇒ 不编造一条空提问。
    const text = textOf(question?.text);
    const id = textOf(task.id);
    if (text === undefined || id === undefined) continue;
    const missionId = textOf(task.missionId);
    const assumption = textOf(question?.assumption);
    // 事件包只管内容（title / reason）；since 仍取实体上的 askedAt，动作仍是看详情的既有工具。
    const packet = buildEventPacket(
      {
        kind: 'task_question',
        taskId: id,
        title: task.title,
        question: assumption === undefined ? { text } : { text, assumption },
      },
      now,
    );
    out.push({
      id: `task_question:${id}`,
      kind: 'task_question',
      blockedKind: 'question',
      title: packet.title,
      ...(missionId === undefined ? {} : { missionId }),
      taskId: id,
      since: finiteOrNull(question?.askedAt),
      action: { tool: 'stratix_task_status', args: { task_id: id } },
      detail: packet.reason,
    });
  }
  return out;
}

function missionDrafts(missions: readonly NeedsYouMissionInput[] | null | undefined): NeedsYouDraft[] {
  const out: NeedsYouDraft[] = [];
  for (const mission of asList(missions)) {
    // 已拆解的父任务不入列：它的活已分给子任务（与就绪队列同一判据 —— decomposition 真值）。
    if (mission.phase !== 'pending' || mission.decomposition) continue;
    const id = textOf(mission.id);
    if (id === undefined) continue;
    const blockedBy = textListOf(mission.blockedBy);
    out.push({
      id: `mission_confirm:${id}`,
      kind: 'mission_confirm',
      blockedKind: 'decision',
      title: textOf(mission.title) ?? `任务 ${id}`,
      missionId: id,
      since: finiteOrNull(mission.createdAt),
      action: { tool: 'stratix_mission_confirm', args: { mission_id: id } },
      // 被依赖挡住也照常入列：它确实在等人，只是现在还不能确认。
      detail: blockedBy.length > 0 ? `被依赖挡住：${blockedBy.join('、')}` : MISSION_CONFIRM_DETAIL,
    });
  }
  return out;
}

/** 需求门的人读名；没见过的 kind 原样带出，不猜。 */
function gateLabel(kind: string): string {
  return GATE_LABELS[kind] ?? `需求门（${kind}）`;
}

/** 人话：哪种门、几个问题待答或被打回的差距。 */
function gateDetail(gate: NeedsYouRequirementGateInput): string {
  const label = gateLabel(gate.kind);
  const questions = textListOf(gate.questions);
  const gaps = textListOf(gate.gaps);
  switch (gate.status) {
    case 'awaiting_answers':
      return `${label}等回答：${questions.length} 个问题待答${examplesOf(questions)}`;
    case 'rejected':
      return `${label}被打回：${gaps.length} 处差距${examplesOf(gaps)}`;
    case 'malformed':
      return `${label}裁定不了：交付里没有可解析的裁定块（malformed），等人工处理`;
    default:
      return `${label}已登记，还没有裁定${examplesOf(questions)}`;
  }
}

function gateDrafts(gates: readonly NeedsYouRequirementGateInput[] | null | undefined): NeedsYouDraft[] {
  const out: NeedsYouDraft[] = [];
  for (const gate of asList(gates)) {
    // 只排除 passed：open / awaiting_answers / rejected / malformed 都还在等人。
    if (gate.status === 'passed') continue;
    const missionId = textOf(gate.missionId);
    if (missionId === undefined) continue;
    const entityId = textOf(gate.id) ?? `${missionId}:${gate.kind}`;
    out.push({
      id: `requirement_gate:${entityId}`,
      kind: 'requirement_gate',
      blockedKind: gate.status === 'rejected' ? 'decision' : 'question',
      title: textOf(gate.title) ?? `${gateLabel(gate.kind)}（${missionId}）`,
      missionId,
      since: finiteOrNull(gate.since),
      action: { tool: 'stratix_mission_status', args: { mission_id: missionId } },
      detail: gateDetail(gate),
    });
  }
  return out;
}

/**
 * needs_driver 自循环的行动入口（v1.61）—— 指向 `stratix_eval_confirm`（自循环副驾确认 MCP 工具）。
 *
 * why 不再指 `stratix_driver_claim`（mission_1796770596007_7 S2 报告偏差 2 的成因）：
 *   那时确认只能走 HTTP 口，MCP 侧没有对应工具，action 只能退到「先接管副驾」那一步。
 *   现在确认口有了 MCP 工具（`stratix_eval_confirm`，§2.61），action 直接指向它 ——
 *   参数只给**入参里真有的**（task_id / driver_id），缺 task_id 就退回只读的详情入口，
 *   不编参数。
 */
function evalLoopConfirmAction(loop: NeedsYouEvalLoopInput): { tool: string; args: Record<string, unknown> } {
  const taskId = textOf(loop.taskId);
  if (taskId === undefined) {
    return { tool: 'stratix_copilot_status', args: {} };
  }
  const driverId = textOf(loop.driverId);
  return {
    tool: 'stratix_eval_confirm',
    args: driverId === undefined ? { task_id: taskId } : { task_id: taskId, driver_id: driverId },
  };
}

function evalLoopDrafts(evalLoops: readonly NeedsYouEvalLoopInput[] | null | undefined): NeedsYouDraft[] {
  const out: NeedsYouDraft[] = [];
  for (const loop of asList(evalLoops)) {
    if (loop.status !== 'needs_driver' && loop.status !== 'needs_human') continue;
    const id = textOf(loop.id);
    if (id === undefined) continue;
    const needsDriver = loop.status === 'needs_driver';
    out.push({
      id: `eval_loop:${id}`,
      kind: 'eval_loop',
      blockedKind: needsDriver ? 'decision' : 'question',
      title: textOf(loop.title) ?? `自循环 ${id}`,
      since: finiteOrNull(loop.since),
      action: needsDriver
        ? evalLoopConfirmAction(loop)
        : { tool: 'stratix_copilot_status', args: {} },
      detail:
        textOf(loop.detail) ??
        (needsDriver
          ? '自循环等副驾处理（needs_driver）：走 stratix_eval_confirm 给裁决'
          : '自循环等人工处理（needs_human）：详情看 stratix_copilot_status'),
    });
  }
  return out;
}

function atlasSegmentDrafts(segments: readonly NeedsYouAtlasSegmentInput[] | null | undefined): NeedsYouDraft[] {
  const out: NeedsYouDraft[] = [];
  for (const segment of asList(segments)) {
    const id = textOf(segment.id);
    if (id === undefined) continue;
    out.push({
      id: `atlas_block:${id}`,
      kind: 'atlas_block',
      blockedKind: 'decision',
      title: textOf(segment.title) ?? `Atlas 段 ${id}`,
      since: finiteOrNull(segment.since),
      action: { tool: 'stratix_copilot_status', args: {} },
      detail: textOf(segment.detail) ?? 'Atlas 段被挡住：详情看 stratix_copilot_status',
    });
  }
  return out;
}

/**
 * 未并回交付一路（@since task_1797175679268_3）：已完成但血统上还没并回基线的任务交付，
 * 在等人裁决「并，还是不并」—— 干活的活已经完了（status=completed），缺的是收尾的拍板。
 *
 * 判定不在本模块（core 不跑 git）：拼装层（gateway）用可注入探针把每条已完成交付判成
 * merged / unmerged / unknown，**只把 unmerged 的喂进来**。分支 / 基线 / 完成时间都只取
 * 调用方给的、实体上已有的字段，没有就不传 —— 不编造。blockedKind = decision（等人裁决），
 * action 指向既有工具：清单看 stratix_unmerged_deliveries，详情看 stratix_task_result。
 */
function unmergedDeliveryDrafts(
  deliveries: readonly NeedsYouUnmergedDeliveryInput[] | null | undefined,
): NeedsYouDraft[] {
  const out: NeedsYouDraft[] = [];
  for (const delivery of asList(deliveries)) {
    const id = textOf(delivery.id);
    // 没有可用任务 id 就不入列：id 与 action 参数都无从指向。
    if (id === undefined) continue;
    const branch = textOf(delivery.branch);
    const baseCommit = textOf(delivery.baseCommit);
    const detail = textOf(delivery.detail);
    out.push({
      id: `unmerged_delivery:${id}`,
      kind: 'unmerged_delivery',
      blockedKind: 'decision',
      title: textOf(delivery.title) ?? `未并回交付：任务 ${id}`,
      taskId: id,
      ...(branch === undefined ? {} : { branch }),
      ...(baseCommit === undefined ? {} : { baseCommit }),
      since: finiteOrNull(delivery.since),
      action: { tool: 'stratix_unmerged_deliveries', args: { task_id: id } },
      detail: detail ?? UNMERGED_DELIVERY_DETAIL,
    });
  }
  return out;
}

/**
 * 派单失配一路（@since task_1797204510300_27）：排队超过时限仍无人可领的任务 ——
 * 活儿本身不缺人，缺的是「能领它的那个 worker」（画像没登记 / 档位不够 / 池满了 / 互斥冲突……），
 * 等人裁决怎么让它能被领（补画像 / 调池 / 改标签 / 拆任务）。
 *
 * 内容拼装走副驾事件包（与 task_question 同款）：title 与原因句从 buildEventPacket 的 unmatched 路来，
 * 与泵每拍追加进 copilot-events.jsonl 的那一份**同一个拼装器** —— 两处不各写一份文案。
 * 泵给的 detail（卡在哪一条规则）跟在原因句后面：原因句说「什么情况」，detail 说「哪一条不满足」。
 *
 * since = 任务入队的时刻（泵给的 createdAt —— 实体上已有的时间戳，不编造）；给不了就不给（⇒ ageUnknown）。
 * blockedKind = decision（等人裁决）；action 指向既有工具 stratix_task_status（看这条任务）。
 */
function unmatchedDrafts(
  entries: readonly NeedsYouUnmatchedInput[] | null | undefined,
  now: number,
): NeedsYouDraft[] {
  const out: NeedsYouDraft[] = [];
  for (const entry of asList(entries)) {
    const id = textOf(entry.id);
    // 没有可用任务 id 就不入列：id 与 action 参数都无从指向。
    if (id === undefined) continue;
    const reason = textOf(entry.reason) ?? 'unknown';
    const packet = buildEventPacket(
      { kind: 'unmatched', taskId: id, title: entry.title, unmatchedReason: reason },
      now,
    );
    const detail = textOf(entry.detail);
    const missionId = textOf(entry.missionId);
    out.push({
      id: `unmatched:${id}`,
      kind: 'unmatched',
      blockedKind: 'decision',
      title: packet.title,
      ...(missionId === undefined ? {} : { missionId }),
      taskId: id,
      since: finiteOrNull(entry.since),
      action: { tool: 'stratix_task_status', args: { task_id: id } },
      detail: detail === undefined ? packet.reason : `${packet.reason}：${detail}`,
    });
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * 合并、排序、出快照
 * ------------------------------------------------------------------ */

/** waitingMs 降序、未知组排最后；两组内部都按 id 字典序（码点序，不依赖 locale），保证稳定。 */
function compareItems(a: NeedsYouItem, b: NeedsYouItem): number {
  if (a.ageUnknown !== b.ageUnknown) return a.ageUnknown ? 1 : -1;
  if (!a.ageUnknown && a.waitingMs !== null && b.waitingMs !== null && a.waitingMs !== b.waitingMs) {
    return b.waitingMs - a.waitingMs;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * 窗口取舍：在排好序的 items 上**逐条**取 —— 已取总数 < NEEDS_YOU_MAX_ITEMS 且该类已取条数 < 该类上限
 * 才取，否则跳过。
 *
 * 不回填：某类没用完的名额不给别的类。某类只有它自己时，列最久的 8 条 + counts（全量）已经够用，
 * 没必要用同类条目把窗口塞满。
 *
 * 只管 items 的取舍；counts 与 oldestWaitingMs 由调用方按取舍前的全量算。
 */
function pickWindow(sorted: readonly NeedsYouItem[]): NeedsYouItem[] {
  const taken: Record<NeedsYouItemKind, number> = {
    task_approval: 0,
    mission_confirm: 0,
    requirement_gate: 0,
    eval_loop: 0,
    atlas_block: 0,
    task_question: 0,
    unmerged_delivery: 0,
    unmatched: 0,
  };
  const window: NeedsYouItem[] = [];
  for (const item of sorted) {
    if (window.length >= NEEDS_YOU_MAX_ITEMS) break;
    // 派单失配的类上限不在七类那张表里（键集是既有契约），走单独一个数。
    const limit = item.kind === 'unmatched' ? NEEDS_YOU_UNMATCHED_WINDOW : NEEDS_YOU_WINDOW_BY_KIND[item.kind];
    if (taken[item.kind] >= limit) continue;
    taken[item.kind] += 1;
    window.push(item);
  }
  return window;
}

function toItem(draft: NeedsYouDraft, now: number): NeedsYouItem {
  const { characterId, missionId, taskId, branch, baseCommit } = draft;
  return {
    id: draft.id,
    kind: draft.kind,
    blockedKind: draft.blockedKind,
    title: draft.title,
    ...(characterId === undefined ? {} : { characterId }),
    ...(missionId === undefined ? {} : { missionId }),
    ...(taskId === undefined ? {} : { taskId }),
    ...(branch === undefined ? {} : { branch }),
    ...(baseCommit === undefined ? {} : { baseCommit }),
    since: draft.since,
    waitingMs: draft.since === null ? null : now - draft.since,
    ageUnknown: draft.since === null,
    action: draft.action,
    detail: draft.detail,
  };
}

/**
 * 把各路「在等人」的事项合成一份收件箱快照（纯函数、零 IO）。
 *
 * 规则：
 *   - `id = <kind>:<实体 id>`；重复 id 只留一条（since 取更早的，detail 与其余字段取先到的）；
 *   - items 按 waitingMs 降序、ageUnknown 排最后（两组内部按 id 字典序），再按类别保底取舍到最多 20 条
 *     （每类上限见 NEEDS_YOU_WINDOW_BY_KIND；不回填 —— 某类只有它自己时，列最久的 8 条 + counts 已够）；
 *   - counts 与 oldestWaitingMs 按全量（去重后、取舍前）算；`counts.unmatched`（派单失配）只在有这类条目时出现；
 *   - 派单失配一路：缺省读进程内那份清单（泵写的，见 unmatched-inbox.ts）；显式传 `unmatched` 则以来入参为准；
 *   - 入参缺省 / 空数组 / null 都按「没有」处理，不抛。
 *
 * 时间不编造：since 只能是调用方传进来的、实体上已有的时间戳，传不了就 ageUnknown=true（见文件头）。
 */
export function buildNeedsYouSummary(input?: NeedsYouInput | null): NeedsYouSummary {
  const source: NeedsYouInput = input ?? {};
  const now = finiteOrNull(source.now) ?? Date.now();

  const draftsById = new Map<string, NeedsYouDraft>();
  const add = (draft: NeedsYouDraft): void => {
    const existing = draftsById.get(draft.id);
    if (existing === undefined) {
      draftsById.set(draft.id, draft);
      return;
    }
    draftsById.set(draft.id, { ...existing, since: earlierSince(existing.since, draft.since) });
  };
  for (const draft of taskDrafts(source.tasks)) add(draft);
  for (const draft of questionDrafts(source.tasks, now)) add(draft);
  for (const draft of missionDrafts(source.missions)) add(draft);
  for (const draft of gateDrafts(source.requirementGates)) add(draft);
  for (const draft of evalLoopDrafts(source.evalLoops)) add(draft);
  for (const draft of atlasSegmentDrafts(source.atlasSegments)) add(draft);
  for (const draft of unmergedDeliveryDrafts(source.unmergedDeliveries)) add(draft);
  // 派单失配（@since task_1797204510300_27）：缺省读进程内那份清单（泵每拍写入）；
  // 显式传 null = 明确没有；显式传数组 = 完全以来入参为准。
  const unmatchedEntries = source.unmatched === undefined ? processUnmatchedInbox().list() : asList(source.unmatched);
  for (const draft of unmatchedDrafts(unmatchedEntries, now)) add(draft);

  const items: NeedsYouItem[] = [...draftsById.values()].map((draft) => toItem(draft, now)).sort(compareItems);

  const counts: Record<NeedsYouKind, number> = {
    task_approval: 0,
    mission_confirm: 0,
    requirement_gate: 0,
    eval_loop: 0,
    atlas_block: 0,
    task_question: 0,
    unmerged_delivery: 0,
  };
  // 派单失配的条数单独数（七类的键集不变；有这类条目时才给 counts 补上 'unmatched' 键）。
  let unmatchedCount = 0;
  let oldestWaitingMs: number | null = null;
  for (const item of items) {
    if (item.kind === 'unmatched') unmatchedCount += 1;
    else counts[item.kind] += 1;
    if (item.waitingMs !== null && (oldestWaitingMs === null || item.waitingMs > oldestWaitingMs)) {
      oldestWaitingMs = item.waitingMs;
    }
  }

  return {
    items: pickWindow(items),
    counts: unmatchedCount > 0 ? { ...counts, unmatched: unmatchedCount } : counts,
    oldestWaitingMs,
    generatedAt: now,
  };
}
