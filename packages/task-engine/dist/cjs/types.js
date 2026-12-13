"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.LINK_STATES = exports.MAX_GOAL_RATIONALE_LEN = exports.MAX_GOAL_TEXT_LEN = exports.MAX_GOAL_ROUNDS = exports.DEFAULT_GOAL_MAX_ROUNDS = exports.GOAL_PHASES = exports.DEFAULT_CLAIM_LEASE_MS = exports.TASK_RISKS = exports.TASK_DIFFICULTIES = exports.TASK_FAMILIES = exports.PULL_TASK_UNASSIGNED_CHARACTER_ID = exports.TASK_TIMELINE_EVENT_TYPES = exports.EMPTY_TASK_ARTIFACTS = exports.DEFAULT_TASK_KIND = exports.MISSION_PHASES = exports.DEFAULT_MISSION_AUTOMATIC_REASSIGN_LIMIT = exports.DEFAULT_MISSION_TOKEN_BUDGET_TOKENS = exports.MAX_DECOMPOSITION_CHILDREN = exports.MIN_DECOMPOSITION_CHILDREN = exports.DEFAULT_INSTANCE_ID = exports.MAX_TASK_PLAN_LEN = exports.MAX_TASK_SUMMARY_LEN = exports.DEFAULT_MISSION_WIP_LIMIT = exports.DEFAULT_MISSION_PRIORITY = exports.MISSION_PRIORITIES = exports.MAX_MISSION_DEPENDENCIES = exports.MAX_MISSION_CHECKPOINTS = exports.MAX_SELECTION_SIZE = void 0;
exports.resolveTaskKind = resolveTaskKind;
exports.isTaskTimelineEventType = isTaskTimelineEventType;
exports.taskTimelineDay = taskTimelineDay;
exports.isGoalPhase = isGoalPhase;
exports.isLinkState = isLinkState;
exports.MAX_SELECTION_SIZE = 256;
exports.MAX_MISSION_CHECKPOINTS = 64;
exports.MAX_MISSION_DEPENDENCIES = 32;
exports.MISSION_PRIORITIES = ['P0', 'P1', 'P2', 'P3'];
exports.DEFAULT_MISSION_PRIORITY = 'P2';
exports.DEFAULT_MISSION_WIP_LIMIT = 2;
exports.MAX_TASK_SUMMARY_LEN = 2000;
exports.MAX_TASK_PLAN_LEN = 8000;
exports.DEFAULT_INSTANCE_ID = 'wsp_sandbox';
exports.MIN_DECOMPOSITION_CHILDREN = 2;
exports.MAX_DECOMPOSITION_CHILDREN = 6;
exports.DEFAULT_MISSION_TOKEN_BUDGET_TOKENS = 200000;
exports.DEFAULT_MISSION_AUTOMATIC_REASSIGN_LIMIT = 3;
/**
 * 编组任务相位词表（**唯一出处**）。
 *
 * @since task_1797009318241_10 新增 `awaiting_review`（待复核）——
 *   真机证据（**旧口径下的观测**，2026-12-07，专用实例 aea2050b）：挂 mission_id 的角色任务
 *   一进 completed，编组任务同一拍就 phase=done，而父会话的复核 / 合并 / 发版验证全发生在 done 之后 ——
 *   板上 done 不等于已落地。`awaiting_review` 把「活干完了」与「父会话复核后显式关单」拆成两拍。
 *
 * 相位语义（改 done 那一拍的事，其余相位不变）：
 *   draft → pending → confirmed → running → awaiting_review → done
 *   （running → awaiting_review 是任务完成回报；awaiting_review → running 是返修回路；
 *     awaiting_review → done 只有显式关单一条路；cancelled 可从任一在办相位进入。
 *     token 超阈值时 confirmed 会停到父会话再次显式确认；manualReviewReason 把
 *     awaiting_review 进一步标识为自动重派超限后的人工评审。）
 */
exports.MISSION_PHASES = [
    'draft',
    'pending',
    'confirmed',
    'running',
    'awaiting_review',
    'done',
    'cancelled',
];
// ============================================================================
// 任务类型（kind）—— 词表由项目类型包定义
// ============================================================================
/**
 * 缺省任务类型（task-214 契约增补①）：项目类型包没给出类型时的回落值（「通用工坊」）。
 *
 * why 是**固定回落**而不是「按 prompt 猜」：类型决定设施配方，猜出来的类型不可复现 ——
 *   缺省就明说「这是通用活儿」，让读口知道它没有专属配方。
 */
exports.DEFAULT_TASK_KIND = 'general';
/**
 * 归一任务类型（task-214 契约增补①）：空 / 空白 / 非串 ⇒ {@link DEFAULT_TASK_KIND}。
 *
 * why 不在这里校验「是不是包里的合法词」：词表住在项目类型包里，core 不认识那份词表 ——
 *   本包只保证「有一个可读的字符串」，合法性由给 kind 的那一侧（类型包）负责。
 */
function resolveTaskKind(kind) {
    if (typeof kind !== 'string')
        return exports.DEFAULT_TASK_KIND;
    const trimmed = kind.trim();
    return trimmed.length === 0 ? exports.DEFAULT_TASK_KIND : trimmed;
}
/** 空成果物清单（缺省值；引用共享 —— 只读对象，别改）。 */
exports.EMPTY_TASK_ARTIFACTS = Object.freeze({
    files: Object.freeze([]),
    summary: '',
});
// ============================================================================
// 任务时间线（task_timeline）—— append-only、按天分区
// ============================================================================
/**
 * 时间线条目的事件类型词表（task-214 契约增补④）。
 *
 * why 与任务六态**分开**：时间线记的是「发生过什么」（含挂起 / 批准 / 成果清单这类
 *   中间拍），任务状态只记「现在是什么」—— 一个终态任务的时间线上有好几拍。
 */
exports.TASK_TIMELINE_EVENT_TYPES = [
    'queued',
    'enqueued',
    'claimed',
    'started',
    'awaiting_approval',
    'approved',
    'completed',
    'failed',
    'cancelled',
    'artifacts',
];
/** 时间线事件类型的判别（词表外一律 false —— 读口防御坏行）。 */
function isTaskTimelineEventType(value) {
    return (typeof value === 'string' &&
        exports.TASK_TIMELINE_EVENT_TYPES.includes(value));
}
/**
 * 时间线分区日（task-214 契约增补④）：事件时刻 → 本地日历日 'YYYY-MM-DD'。
 *
 * why 本地日而不是 UTC 日：回放给观众看的是「我们这边的今天」（与 day-replay 的口径一致）。
 * @param at 事件时刻（毫秒时间戳）。
 * @param offsetMinutes 时区偏移（分钟）；缺省 = 本机此刻的偏移。**测试传显式值**（时区无关）。
 */
function taskTimelineDay(at, offsetMinutes) {
    const offset = offsetMinutes ?? -new Date(at).getTimezoneOffset();
    const shifted = new Date(at + offset * 60000);
    const year = shifted.getUTCFullYear();
    const month = `${shifted.getUTCMonth() + 1}`.padStart(2, '0');
    const day = `${shifted.getUTCDate()}`.padStart(2, '0');
    return `${year}-${month}-${day}`;
}
// ============================================================================
// 拉取式任务（SAC A1）—— 字段形状与冻结常量
// ============================================================================
/**
 * pull 任务入队时的 `characterId` 占位值（SAC A1）。
 *
 * why 占位而不是把 characterId 放宽成可选：`CharacterTask.characterId` 在仓内二十余处被当
 *   `string` 读（任务泵的队列 / 忙闲键、单位忙闲派生、HUD 面板、MCP 回执、落库列 NOT NULL）——
 *   放宽成可选，每一处都要补空值分支。占位值让这些读口**天然落空**：按角色等值匹配的读口
 *   （队列键 / 单位 / 面板）永远不会命中它，任务对它们「不存在」。认领时若带 characterId 才改写。
 * why 带命名空间前缀：角色 id 由 core 造（`ch_…` / `<roleId>_<instanceId>`），带冒号的前缀
 *   不会与任何真实角色 id 撞车。
 */
exports.PULL_TASK_UNASSIGNED_CHARACTER_ID = 'pool:unclaimed';
/** 任务族（起始四类，DESIGN §15）。 */
exports.TASK_FAMILIES = ['code', 'docs', 'ui', 'analysis'];
/** 难度档。 */
exports.TASK_DIFFICULTIES = ['simple', 'medium', 'hard'];
/** 风险类。 */
exports.TASK_RISKS = ['low', 'medium', 'high', 'critical'];
/** 认领租约缺省时长（15 分钟，DESIGN §8.1 的孤儿回收口径）。 */
exports.DEFAULT_CLAIM_LEASE_MS = 15 * 60000;
// ============================================================================
// 任务目标（SAC E15：goal 爬山循环）—— 字段形状与冻结常量
// ============================================================================
/**
 * goal 自己的相位（SAC E15）。**不是任务相位**：任务相位仍只有 TaskStatus 的六个取值，
 * goal.phase 挂在任务的 `goal` 字段上，是爬山循环自己的状态机 —— 两套词表零交集，
 * 取值域测试（core/goal）钉住这一点，防止有人把它误挂到任务相位上。
 */
exports.GOAL_PHASES = ['climbing', 'converged', 'stalled', 'aborted'];
function isGoalPhase(value) {
    return typeof value === 'string' && exports.GOAL_PHASES.includes(value);
}
/** 触顶上限的缺省值（SPEC：maxRounds 缺省 5）。 */
exports.DEFAULT_GOAL_MAX_ROUNDS = 5;
/** maxRounds 的合法上限（有界：goal 快照随任务进 WorldState / 落库，不收无界数字）。 */
exports.MAX_GOAL_ROUNDS = 50;
/** goal 文本的码点上限（与任务指令 / SPEC 全文同一预算）。 */
exports.MAX_GOAL_TEXT_LEN = 20000;
/** goal 提案附注（rationale）的码点上限。 */
exports.MAX_GOAL_RATIONALE_LEN = 2000;
// ============================================================================
// 工作链（SAC E16 · 会话衔接）—— 链状态是链自己的字段，**不是任务相位**（TaskStatus 词表不动）
// ============================================================================
/** 工作链的状态词表：open 在推进；stalled 爬山无果被关；closed 换思路被关（两态都是终态）。 */
exports.LINK_STATES = ['open', 'stalled', 'closed'];
function isLinkState(value) {
    return typeof value === 'string' && exports.LINK_STATES.includes(value);
}
