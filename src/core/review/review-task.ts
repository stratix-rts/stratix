/**
 * 文件职责：**评审任务本身的纯逻辑**（SAC C08，DESIGN §8.2 的 review 站）——
 *   ① 实现者模型族线索（reviewOf）：从被评审任务的认领 worker 反解能力登记表与调度策略里的
 *      池 / 模型族 —— 评审任务带上它，FIX3 的实现者族排除（core/dispatch/match.ts）才有依据；
 *      判不出就不记（没依据不硬猜，与 FIX3 同一句）；
 *   ② 评审任务的指令文本：被评审任务的身份 / diff 范围 / 门禁证据 / 裁决产出要求，
 *      总长钉在 MAX_TASK_PROMPT_LEN 内（core 入队分支超长即拒，这里自己先裁）；
 *   ③ 幂等扫描：同目标的未结评审任务在不在（gates_passed 的每次交付都会想排评审，
 *      已有在办的就不再排第二条）。
 * 输入：被评审任务快照、能力登记表记录、调度策略、工作区登记条目、门禁证据摘要。
 * 输出：reviewOf / 指令文本 / 既有评审任务。
 * 禁止事项：
 *   1. 写状态 / IO / 读钟 —— 排队与回读只有 app 层 review-service 一处（core 零 IO）；
 *   2. 在这里认领 / 派发 —— 评审任务排进待领池后，认领与族排除走既有 pump → match 链，本模块不另写；
 *   3. 给评审任务配工作区 —— 评审只读证据与被评审任务的工作区路径，自己不开 worktree
 *      （无工作区 ⇒ C07 门禁管线对它如实 skip 'no_workspace'，零干扰）。
 *
 * @since SAC C08（评审任务类型 + 跨模型规则 + 裁决 schema）。
 */

import type { TaskReviewOf } from '@stratix-rts/task-engine';

import type { CapabilityRecord } from '../capability';
import type { DispatchPolicy } from '../dispatch-policy';
import { MAX_TASK_PROMPT_LEN } from '../types';
import type { CharacterTask, TaskStatus } from '../types';

/** 评审任务的 kind（任务标签 kind 词表里的既有值）。 */
export const REVIEW_TASK_KIND = 'review';
/** 评审任务的门槛标签：只有声明了 skill:review 的 worker 认领得到。 */
export const REVIEW_SKILL_LABEL = 'skill:review';

/** 终态相位（幂等扫描里「未结」的反面）；awaiting_approval 等|其余相位都算未结。 */
const SETTLED_TASK_STATUSES: ReadonlySet<TaskStatus> = new Set(['completed', 'failed', 'cancelled']);

/**
 * worker id → 能力登记表的键：泵的并发位 id 是 `<capabilityKey>#<index>`（workerGroupsOf 的拼法），
 * 剥掉末段的位次后缀得到 key；不是这个形状（手工注册的 worker id）就原样返回 ——
 * 登记表查不到就是查不到，由调用方按「判不出」处理。
 */
export function capabilityKeyOfWorkerId(workerId: string): string {
  return /#\d+$/u.test(workerId) ? workerId.slice(0, workerId.lastIndexOf('#')) : workerId;
}

/**
 * 被评审任务的实现者线索（评审任务的 reviewOf）。
 * - 池 = 实现者在登记表里的 record.pool（缺省回退 key —— 与 match.ts 评审侧 `record.pool ?? record.key` 同一把尺）；
 * - 族 = 策略里该池的 modelFamilies；**恰好一族**时才记 family（可读性用：排除语义由 pool 承载 ——
 *   implementerFamiliesOf 会把 pool 在策略里的全族并进实现者族，多族时记哪一族都会误导）；
 * - 认领记录缺失 / 登记表查不到这个 worker / 池不在策略里 ⇒ 只带 taskId（不排除 —— FIX3：没依据不硬猜）。
 */
export function implementerCluesOf(
  reviewedTask: Pick<CharacterTask, 'id' | 'claim'>,
  registry: readonly CapabilityRecord[],
  policy: DispatchPolicy,
): TaskReviewOf {
  const workerId = reviewedTask.claim?.workerId;
  if (workerId === undefined || workerId.length === 0) return { taskId: reviewedTask.id };
  const capabilityKey = capabilityKeyOfWorkerId(workerId);
  const record = registry.find((item) => item.key === capabilityKey) ?? null;
  if (!record) return { taskId: reviewedTask.id };
  const pool = record.pool ?? record.key;
  const families = policy.pools[pool]?.modelFamilies;
  return {
    taskId: reviewedTask.id,
    pool,
    ...(families !== undefined && families.length === 1 ? { family: families[0] } : {}),
  };
}

/** 同目标的未结评审任务（幂等扫描）：kind=review、reviewOf.taskId 指向它、还没进终态；没有回 null。 */
export function existingReviewTaskOf(
  tasks: readonly CharacterTask[],
  reviewedTaskId: string,
): CharacterTask | null {
  for (const task of tasks) {
    if (task.labels?.kind !== REVIEW_TASK_KIND) continue;
    if (task.reviewOf?.taskId !== reviewedTaskId) continue;
    if (SETTLED_TASK_STATUSES.has(task.status)) continue;
    return task;
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * 评审任务的指令文本
 * ------------------------------------------------------------------ */

/** 被评审任务的工作区现场（登记条目里挑评审要用的三件；评审自己不开工作区）。 */
export interface ReviewPromptWorkspace {
  readonly directory: string;
  readonly branch: string;
  readonly baseCommit: string;
}

/** 门禁证据摘要（gates.json 里挑进指令的部分；读不到证据就整段省略并如实写明）。 */
export interface ReviewPromptGates {
  readonly evidencePath: string;
  readonly score: number;
  readonly gates: readonly {
    readonly name: string;
    readonly exit: number | null;
    readonly required: boolean;
    readonly timedOut: boolean;
  }[];
}

export interface ReviewPromptInput {
  readonly reviewedTask: Pick<CharacterTask, 'id' | 'prompt' | 'spec'>;
  readonly reviewOf: TaskReviewOf;
  readonly implementerWorkerId?: string;
  readonly workspace?: ReviewPromptWorkspace | null;
  /** worker 自报的交付提交号（pipeline.commit；没有就「以工作区 HEAD 为准」）。 */
  readonly commit?: string | null;
  readonly gates?: ReviewPromptGates | null;
}

/* 指令分段的码点预算（总和必须稳在 MAX_TASK_PROMPT_LEN 内）。 */
const PROMPT_SPEC_BUDGET = 2000;
const PROMPT_NOTES_BUDGET = 800;
const PROMPT_GATES_BUDGET = 1600;

/**
 * 评审任务的指令文本（成为评审任务的 prompt，也就是它的 spec.text v1）。
 * 结构：身份与纪律 → 被评审任务（SPEC 与返修附注）→ 现场（diff 范围）→ 门禁证据 → 裁决产出要求。
 * 裁决产出写死两句话：要么调 stratix_review_submit（结构化，推荐），要么在交付摘要结尾附
 * 同一段 JSON；并明说「没有合法结构化裁决 ⇒ 评审按失败处理」—— 解析器不猜文本的另一半约定。
 * 总长超 MAX_TASK_PROMPT_LEN 时按码点裁尾（超长只会发生在 SPEC 特别长时；如实截，
 * 不静默丢段 —— 附注段在 SPEC 段之后，裁尾先吃掉的也是前文）。
 */
export function buildReviewTaskPrompt(input: ReviewPromptInput): string {
  const { reviewedTask } = input;
  const specText = reviewedTask.spec?.text ?? reviewedTask.prompt;
  const notes = reviewedTask.spec?.notes ?? [];
  const sections: string[] = [
    `# 评审：对任务 ${reviewedTask.id} 的交付做跨模型评审`,
    '',
    '你是评审 worker：只评审、不改代码、不修问题 —— 发现写进裁决，修复是被评审任务的下一轮。',
    `被评审任务已通过交付门禁（G1）。实现者 worker=${input.implementerWorkerId ?? '未知'}`
      + `（模型族 ${input.reviewOf.family ?? '未判出'}，池 ${input.reviewOf.pool ?? '未判出'}）；`
      + '调度层会用实现者模型族挡下同族 worker（跨模型硬规则）—— 你应来自不同的模型族。',
    '',
    '## 被评审任务',
    `- id：${reviewedTask.id}`,
    `- SPEC v${reviewedTask.spec?.version ?? 1}：`,
    '```',
    clampCodePoints(specText, PROMPT_SPEC_BUDGET),
    '```',
  ];
  if (notes.length > 0) {
    sections.push(`- 返修附注：${clampCodePoints(notes.join('；'), PROMPT_NOTES_BUDGET)}`);
  }
  if (input.workspace) {
    sections.push(
      '',
      '## 现场与 diff 范围',
      `- 工作区：${input.workspace.directory}（分支 ${input.workspace.branch}，基点 ${input.workspace.baseCommit}）`,
      `- 看改动：git -C ${input.workspace.directory} diff ${input.workspace.baseCommit}..HEAD`,
      `- 交付提交：${input.commit ?? '以工作区 HEAD 为准'}`,
    );
  } else {
    sections.push('', '## 现场', '被评审任务没有登记在案的工作区 —— 以门禁证据与被评审任务的 SPEC 为准。');
  }
  if (input.gates) {
    const gateLines = input.gates.gates
      .map((gate) =>
        `- ${gate.name}（exit=${gate.exit === null ? 'signal' : gate.exit}`
        + `${gate.timedOut ? ', timed_out' : ''}${gate.required ? ', required' : ''}）`
      )
      .join('\n');
    sections.push(
      '',
      '## 门禁证据（默认读证据，不重跑门禁）',
      `- 证据文件：${input.gates.evidencePath}（得分 ${input.gates.score}，逐条门禁的输出与改动文件清单在里面）`,
      gateLines.length > 0 ? clampCodePoints(gateLines, PROMPT_GATES_BUDGET) : '- 门禁清单：空',
    );
  } else {
    sections.push('', '## 门禁证据', '门禁证据文件缺席（见任务现场）—— 如实把这一点写进裁决的 note。');
  }
  sections.push(
    '',
    '## 裁决产出（必给）',
    '- 逐条发现：file（仓库相对路径）/ line / severity（blocker=必须返修，major=应当返修，minor=建议）/ note（说清问题与改法方向）',
    '- 裁决：approve（通过，被评审任务进 review_passed）或 request_changes（返修 —— findings 会并进它的 SPEC）',
    '- 提交方式二选一：直接调 stratix_review_submit（推荐，结构化）；或在 stratix_task_complete 的 summary 结尾附同一段 JSON：',
    '  {"decision":"approve","findings":[{"file":"src/a.ts","line":12,"severity":"minor","note":"…"}],"note":"总体意见"}',
    '- 输出里没有合法的结构化裁决 ⇒ 评审按失败处理（转副驾）：没有人会从散文里猜结论。',
  );
  return clampCodePoints(sections.join('\n'), MAX_TASK_PROMPT_LEN);
}

function clampCodePoints(text: string, budget: number): string {
  const points = Array.from(text);
  return points.length <= budget ? text : points.slice(0, budget).join('');
}
