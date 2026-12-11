/**
 * 文件职责：**副驾事件包**（SAC D11）—— 把五路「叫副驾」的出口收敛成同一份 `CopilotEventPacket`：
 *   是什么（kind）、哪条任务（taskId）、人话标题与原因（title / reason）、
 *   给新会话看的上下文（context：SPEC 摘录 / 门禁汇总 / 提问原文 / unmatched 原因 / diff 统计）、何时发生（createdAt）。
 *   五路：交付门禁两轮未过（gates_exhausted）/ 评审打回超限（review_changes_overflow）/
 *   排队任务长期无人可领（unmatched）/ worker 阻塞提问（task_question）/ 回合结束没有交付（worker_exited_without_result）。
 *   SAC E15 追加 goal 爬山循环的四个状态变化：采纳改写（goal_accepted）/ 达成收敛（goal_converged）/
 *   触顶未达标（goal_stalled）/ 外部取消（goal_aborted）。
 * 输入：CopilotEventInput —— 调用方（各出口）给的结构化最小形状 + 可选时钟 now。
 * 输出：CopilotEventPacket；另附 jsonl 存档的纯逻辑（追加滚动、逐行编解码、取最近 N 条）。
 * 禁止事项：
 *   1. import 任何东西、读文件、用时钟缺省之外的「现在」—— 零依赖、零 IO；唯一的缺省时钟是
 *      now 缺省 Date.now()（与 buildNeedsYouSummary 同一口径），要确定性就显式传；
 *   2. 新开「需要你」类别 —— 事件包是**内容的拼装器**，不是新类别；needs-you 的类别键不动；
 *   3. 编造上下文 —— 没给的字段不出现键（仓库惯例：可选字段缺省 = 无键，不是 undefined）；
 *   4. 把全文塞进包里 —— specExcerpt ≤ SPEC_EXCERPT_MAX_CODE_POINTS（1500 码点，按码点截不切坏代理对）；
 *      事件包的目标是「副驾每次介入 ≤ 5 万 token」（DESIGN §12），全文走任务的交付证据，不进包。
 *
 * 存档口径（SAC D11 ③）：`<dataDir>/copilot-events.jsonl`，一行一份包（JSON），只追加；
 *   容量上限 COPILOT_EVENTS_ARCHIVE_MAX = 500 条，超限滚动丢弃最旧（存档在内存里按同一函数滚动，
 *   未到上限时落盘走追加、到上限才整档重写）。坏行跳过并计数，不冒充「没有事件」。
 *
 * @since SAC D11
 */

/* ------------------------------------------------------------------ *
 * 形状
 * ------------------------------------------------------------------ */

/** 五路「叫副驾」的来源，外加 goal 爬山循环的四个状态变化（SAC E15：accept / converged / stalled / aborted）。 */
export type CopilotEventKind =
  | 'gates_exhausted'
  | 'review_changes_overflow'
  | 'unmatched'
  | 'task_question'
  | 'worker_exited_without_result'
  | 'goal_accepted'
  | 'goal_converged'
  | 'goal_stalled'
  | 'goal_aborted'
  /** 扇出闸拦截（SAC W1）：任务树深度或每层并发超上限，入队被拒 —— 副驾裁决砍枝或提额。 */
  | 'fanout_blocked';

/** 事件包的上下文段：给短命新会话看的、这一件事的最小事实（DESIGN §12）。可选键缺省不出现。 */
export interface CopilotEventContext {
  /** 任务规格（spec）的摘录，≤ 1500 码点。 */
  readonly specExcerpt?: string;
  /** 最近一次门禁运行的汇总（人话，与任务交付证据里的 gates.json 同源）。 */
  readonly gateSummary?: string;
  /** worker 的提问原文（不含假设 —— 假设在 reason 里）。 */
  readonly question?: string;
  /** unmatched 的原因码（core/dispatch 的 UnmatchedReason）。 */
  readonly unmatchedReason?: string;
  /** 交付 diff 的统计（`git diff --stat` 那一类的汇总文本）。 */
  readonly diffStat?: string;
  /**
   * goal 爬山一轮的事实（SAC E15，四个 goal kind 专用；其 kind 不出现键）：
   * 本轮分数（0–100）/ 本轮完成后的轮次（从 1 起）/ 事件发出时 goal 的版本号。
   * aborted / 半轮 / 没有可信分数时不带对应键 —— 缺省即「这个事实不存在」，不冒充 0。
   */
  readonly goalScore?: number;
  readonly goalRound?: number;
  readonly goalVersion?: number;
  /**
   * 扇出闸一轮的事实（SAC W1，仅 fanout_blocked kind；其 kind 不出现键）：
   * 撞的是哪条上限（depth = 树深到顶 / fanout = 每层并发到顶）、那条上限的值、
   * 被挂的父任务 id（砍枝砍哪条 —— 副驾据此找树上的位置）。
   */
  readonly fanoutReason?: 'depth' | 'fanout';
  readonly fanoutLimit?: number;
  readonly fanoutParentId?: string;
}

/** 一份副驾事件包。optional 键缺省不出现；context 恒在（可能为空对象）。 */
export interface CopilotEventPacket {
  readonly kind: CopilotEventKind;
  /** 来源任务的 id（五路都挂在任务上；输入没给合法 id 时无此键）。 */
  readonly taskId?: string;
  /** 人话标题；没有给标题时用「任务 <id>」。 */
  readonly title: string;
  /** 人话原因：为什么需要副驾（一条以内，细节在 context）。 */
  readonly reason: string;
  readonly context: CopilotEventContext;
  /** 事件包拼装时刻（= 入参 now，缺省 Date.now()）。 */
  readonly createdAt: number;
}

/** worker 的阻塞提问（与 TaskPipelineQuestion 同构的最小形状）。 */
export interface CopilotEventQuestion {
  readonly text: string;
  readonly assumption?: string;
}

/* ------------------------------------------------------------------ *
 * 入参（按 kind 判别；调用方 = 各「叫副驾」的出口）
 * ------------------------------------------------------------------ */

interface PacketInputBase {
  /** 来源任务 id（空白 = 没有合法 id ⇒ 包里不带 taskId 键）。 */
  readonly taskId?: string | null;
  /** 人话标题；缺省用「任务 <id>」，id 也没有时用「任务」。 */
  readonly title?: string | null;
  /** 任务规格全文（取摘录进包）；缺省 / 空白 = 不带 specExcerpt。 */
  readonly spec?: string | null;
  /** 调用方自己的一句话原因（缺省按 kind 给）。 */
  readonly detail?: string | null;
}

/** 交付门禁两轮未过（delivery-gate 的 needs_copilot 出口，SAC C07 落的通道）。 */
export interface GatesExhaustedInput extends PacketInputBase {
  readonly kind: 'gates_exhausted';
  /** 门禁汇总（gateFailureSummary 一类的人话）。 */
  readonly gateSummary: string;
}

/** 评审打回超限（评审通道在仓库里还没有落点 —— kind 先立，出口由后续切片接）。 */
export interface ReviewChangesOverflowInput extends PacketInputBase {
  readonly kind: 'review_changes_overflow';
  /** 交付 diff 统计。 */
  readonly diffStat?: string | null;
}

/** 排队任务长期无人可领（调度泵的 unmatched 出口，SAC B05）。 */
export interface UnmatchedInput extends PacketInputBase {
  readonly kind: 'unmatched';
  /** unmatched 原因码（core/dispatch 的 UnmatchedReason）。 */
  readonly unmatchedReason: string;
}

/** worker 阻塞提问（stratix_task_question 的阻塞分支，SAC B04）。 */
export interface TaskQuestionInput extends PacketInputBase {
  readonly kind: 'task_question';
  readonly question: CopilotEventQuestion;
}

/** 回合结束没有交付（endPullTaskRound 的 worker_exited_without_result，SAC B04 / FIX2 F-05）。 */
export interface WorkerExitedInput extends PacketInputBase {
  readonly kind: 'worker_exited_without_result';
  // 回合的输出线索走 detail（原因句）；原文尾部是任务交付证据的一部分，不进包。
}

/**
 * goal 爬山循环的一轮结束（SAC E15）：四个状态变化共用同一形状 ——
 *   goal_accepted（采纳改写）/ goal_converged（达成收敛）/ goal_stalled（触顶未达标）/
 *   goal_aborted（外部取消）。一轮的事实（分数 / 轮次 / goal 版本）走 detail 与可选字段；
 *   门禁证据摘要有就带（gateSummary）。
 */
export interface GoalCycleInput extends PacketInputBase {
  readonly kind: 'goal_accepted' | 'goal_converged' | 'goal_stalled' | 'goal_aborted';
  /** 本轮分数（0–100；aborted / 没有可信分数时不带）。 */
  readonly score?: number | null;
  /** 本轮完成后的轮次（从 1 起；aborted 可能停在半轮，不带）。 */
  readonly round?: number | null;
  /** 事件发出时 goal 的版本号。 */
  readonly goalVersion?: number | null;
  /** 门禁汇总人话（gateFailureSummary / gates.json 摘要一类；有门禁证据的一轮才有）。 */
  readonly gateSummary?: string | null;
}

/** 扇出闸拦截（SAC W1）：超限的入队被拒 —— 撞了哪条上限与父任务是哪条，进 context。 */
export interface FanoutBlockedInput extends PacketInputBase {
  readonly kind: 'fanout_blocked';
  /** 撞的是哪条上限：depth = 任务树深度到顶 / fanout = 父任务下的活跃子任务到顶。 */
  readonly fanoutReason: 'depth' | 'fanout';
  /** 撞上的那条上限的值（深度层数 / 每层活跃子任务条数）。 */
  readonly fanoutLimit: number;
  /** 被挂的父任务（编组任务）id；入队没带 parent 时不会走到扇出闸，缺省都该有。 */
  readonly fanoutParentId?: string | null;
}

/** buildEventPacket 的入参：五路来源 + goal 四变体 + 扇出闸，各一个形状。 */
export type CopilotEventInput =
  | GatesExhaustedInput
  | ReviewChangesOverflowInput
  | UnmatchedInput
  | TaskQuestionInput
  | WorkerExitedInput
  | GoalCycleInput
  | FanoutBlockedInput;

/* ------------------------------------------------------------------ *
 * 常量：口径
 * ------------------------------------------------------------------ */

/** specExcerpt 的码点预算（brief：≤ 1500 字；按码点计，一个增补平面字符是一个字）。 */
export const SPEC_EXCERPT_MAX_CODE_POINTS = 1500;

/** jsonl 存档的文件名（落 `<dataDir>/` 下）。 */
export const COPILOT_EVENTS_FILE = 'copilot-events.jsonl';

/** 存档容量上限：超限滚动丢弃最旧。 */
export const COPILOT_EVENTS_ARCHIVE_MAX = 500;

/** 读口的缺省条数（`GET /api/copilot-events?limit=50` 的 50）。 */
export const COPILOT_EVENTS_DEFAULT_LIMIT = 50;

/** 各 kind 的缺省原因（调用方没给 detail 时用）。 */
const DEFAULT_REASON: Readonly<Record<CopilotEventKind, string>> = Object.freeze({
  gates_exhausted: '交付门禁两轮未过，转副驾处理',
  review_changes_overflow: '评审打回超限，转副驾处理',
  unmatched: '排队超过时限仍无人可领',
  task_question: 'worker 阻塞在提问上，等回答',
  worker_exited_without_result: 'worker 回合结束没有交付，按 worker_exited_without_result 收尾',
  goal_accepted: 'goal 改写被采纳（严格更优），继续下一轮爬山',
  goal_converged: 'goal 达成（门禁全绿 + 评审通过），爬山收敛',
  goal_stalled: '爬山轮次触顶仍未达标',
  goal_aborted: 'goal 爬山被外部取消',
  fanout_blocked: '任务树扇出超上限，入队被拦',
});

/* ------------------------------------------------------------------ *
 * 小工具
 * ------------------------------------------------------------------ */

/** 非空白字符串 ⇒ 原串（不改写）；空串 / 纯空白 / null / 缺省 ⇒ undefined（与 needs-you-summary 同一款）。 */
function textOf(value: string | null | undefined): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

/** 有限数 ⇒ 原值；其余 ⇒ 缺省。 */
function finiteOr(value: number | null | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/**
 * 按码点截断（不切坏代理对）：超出预算截前 budget 个码点，不补省略号 —— 上限说的是硬预算，
 * 截完仍 ≤ budget（与 delivery-gate 的 clampCodePoints 同一款）。
 */
function clampCodePoints(text: string, budget: number): string {
  const points = Array.from(text);
  return points.length <= budget ? text : points.slice(0, budget).join('');
}

/* ------------------------------------------------------------------ *
 * 拼装
 * ------------------------------------------------------------------ */

/** 四个 goal kind 共用的 GoalCycleInput 的收窄（buildEventPacket 的 context 装配用）。 */
function isGoalCycleInput(input: CopilotEventInput): input is GoalCycleInput {
  return (
    input.kind === 'goal_accepted' ||
    input.kind === 'goal_converged' ||
    input.kind === 'goal_stalled' ||
    input.kind === 'goal_aborted'
  );
}

/** fanout_blocked 的收窄（buildEventPacket 的 context 装配用）。 */
function isFanoutBlockedInput(input: CopilotEventInput): input is FanoutBlockedInput {
  return input.kind === 'fanout_blocked';
}

/**
 * 把一路「叫副驾」的出口拼成一份事件包（纯函数、零 IO）。
 *
 * 规则：
 *   - title = 给了的非空标题 ?? `任务 <taskId>` ?? `任务`；
 *   - reason = 给了的非空 detail ?? 该 kind 的缺省句；task_question 的缺省句**逐字等于**
 *     needs-you `task_question` 条目的 detail（同一份拼装器，两处不许漂移 —— SAC B04 钉过文案）；
 *   - context 只装该路给了的字段（没给不出现键）；specExcerpt 一律按码点截到 1500；
 *   - createdAt = 入参 now（缺省 Date.now()）。
 */
export function buildEventPacket(input: CopilotEventInput, now?: number | null): CopilotEventPacket {
  const taskId = textOf(input.taskId);
  const title = textOf(input.title) ?? (taskId !== undefined ? `任务 ${taskId}` : '任务');
  const createdAt = finiteOr(now, Date.now());
  const specExcerpt = textOf(input.spec) === undefined ? undefined : clampCodePoints(input.spec as string, SPEC_EXCERPT_MAX_CODE_POINTS);

  const context: CopilotEventContext = isGoalCycleInput(input)
    ? {
        ...(specExcerpt === undefined ? {} : { specExcerpt }),
        ...(textOf(input.gateSummary) === undefined ? {} : { gateSummary: input.gateSummary as string }),
        // goal 一轮的事实字段（SAC E15）：分数要有限数、轮次 / 版本要非负整数 —— 不是就不带键。
        ...(typeof input.score === 'number' && Number.isFinite(input.score)
          ? { goalScore: input.score }
          : {}),
        ...(typeof input.round === 'number' && Number.isInteger(input.round) && input.round >= 0
          ? { goalRound: input.round }
          : {}),
        ...(typeof input.goalVersion === 'number' && Number.isInteger(input.goalVersion) && input.goalVersion >= 0
          ? { goalVersion: input.goalVersion }
          : {}),
      }
    : input.kind === 'gates_exhausted'
      ? {
          ...(specExcerpt === undefined ? {} : { specExcerpt }),
          gateSummary: input.gateSummary,
        }
      : input.kind === 'review_changes_overflow'
        ? {
            ...(specExcerpt === undefined ? {} : { specExcerpt }),
            ...(textOf(input.diffStat) === undefined ? {} : { diffStat: input.diffStat as string }),
          }
        : input.kind === 'unmatched'
          ? { unmatchedReason: input.unmatchedReason }
          : input.kind === 'task_question'
            ? { question: input.question.text }
            : isFanoutBlockedInput(input)
              ? {
                  ...(specExcerpt === undefined ? {} : { specExcerpt }),
                  // 扇出闸的事实（SAC W1）：撞了哪条上限、上限值、父任务是哪条 —— 砍枝要知道砍哪里。
                  fanoutReason: input.fanoutReason,
                  fanoutLimit: input.fanoutLimit,
                  ...(textOf(input.fanoutParentId) === undefined
                    ? {}
                    : { fanoutParentId: input.fanoutParentId as string }),
                }
              : { ...(specExcerpt === undefined ? {} : { specExcerpt }) };

  const reason =
    textOf(input.detail) ??
    (input.kind === 'unmatched'
      ? `${DEFAULT_REASON.unmatched}（${input.unmatchedReason}）`
      : input.kind === 'task_question'
        ? taskQuestionReason(input.question)
        : DEFAULT_REASON[input.kind]);

  return {
    kind: input.kind,
    ...(taskId === undefined ? {} : { taskId }),
    title,
    reason,
    context,
    createdAt,
  };
}

/**
 * task_question 的原因句：`worker 阻塞在提问上，等回答：<原文>`，带假设时追加 `；worker 的假设：<假设>`。
 * **逐字等于** needs-you-summary `questionDrafts` 的 detail —— 那边的文案在 SAC B04 被用例钉住，
 * 这里是同一句的唯一拼装点（两边各写一份必然漂移）。
 */
export function taskQuestionReason(question: CopilotEventQuestion): string {
  const text = textOf(question.text) ?? '';
  const assumption = textOf(question.assumption);
  return `worker 阻塞在提问上，等回答：${text}${assumption === undefined ? '' : `；worker 的假设：${assumption}`}`;
}

/* ------------------------------------------------------------------ *
 * jsonl 存档的纯逻辑（IO 在 app 层：读文件 / 落盘是调用方的事）
 * ------------------------------------------------------------------ */

/** 一份包 ⇒ 一行 jsonl（不含换行符；调用方追加时自己带）。 */
export function encodeCopilotEventPacket(packet: CopilotEventPacket): string {
  return JSON.stringify(packet);
}

/** jsonl 一行是不是一份能认的事件包（kind 要在词表里，必备字段要在型上）。 */
function isCopilotEventPacket(value: unknown): value is CopilotEventPacket {
  if (typeof value !== 'object' || value === null) return false;
  const packet = value as Record<string, unknown>;
  if (typeof packet.kind !== 'string' || !(packet.kind in DEFAULT_REASON)) return false;
  if (typeof packet.title !== 'string' || typeof packet.reason !== 'string') return false;
  if (typeof packet.createdAt !== 'number' || !Number.isFinite(packet.createdAt)) return false;
  if (typeof packet.context !== 'object' || packet.context === null) return false;
  if (packet.taskId !== undefined && typeof packet.taskId !== 'string') return false;
  return true;
}

/**
 * 整份 jsonl 档 ⇒ 事件包列表（按文件次序 = 最旧在前）。坏行跳过并计数 —— 读的人能如实报
 * 「档案里有 N 行认不了」，不冒充「没有事件」。空串 / null ⇒ 空档。
 */
export function parseCopilotEventPackets(content: string | null | undefined): {
  readonly packets: readonly CopilotEventPacket[];
  /** 跳过的坏行数（空行不算行，不计）。 */
  readonly skipped: number;
} {
  const packets: CopilotEventPacket[] = [];
  let skipped = 0;
  if (content === null || content === undefined) return { packets, skipped };
  for (const line of content.split('\n')) {
    if (line.trim() === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      skipped += 1;
      continue;
    }
    if (!isCopilotEventPacket(parsed)) {
      skipped += 1;
      continue;
    }
    packets.push(parsed);
  }
  return { packets, skipped };
}

/** 追加一份包并保容量：超上限滚动丢弃最旧（不改既有条目的次序与内容）。 */
export function appendCopilotEventPacket(
  existing: readonly CopilotEventPacket[],
  packet: CopilotEventPacket,
  max: number = COPILOT_EVENTS_ARCHIVE_MAX,
): readonly CopilotEventPacket[] {
  const budget = typeof max === 'number' && Number.isFinite(max) && max >= 1 ? max : COPILOT_EVENTS_ARCHIVE_MAX;
  const appended = [...existing, packet];
  return appended.length > budget ? appended.slice(appended.length - budget) : appended;
}

/** 取最近的 N 条，**最新的在前**（读口给「最近事件包列表」）；N ≤ 0 ⇒ 空（要 0 条就给 0 条）。 */
export function latestCopilotEventPackets(
  packets: readonly CopilotEventPacket[],
  limit: number = COPILOT_EVENTS_DEFAULT_LIMIT,
): readonly CopilotEventPacket[] {
  if (!Number.isFinite(limit) || limit <= 0) return [];
  const budget = Math.min(Math.floor(limit), COPILOT_EVENTS_ARCHIVE_MAX);
  return packets.slice(Math.max(0, packets.length - budget)).reverse();
}
