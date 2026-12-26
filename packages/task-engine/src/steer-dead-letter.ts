/**
 * 文件职责：**追加指令（steer）死信的终态裁决**（@since task_1798297787253_25 · mission_22）——
 *   「这条追加指令永远投不出去了」之后，任务**必须有终态**。
 *
 * 事故形状（2026-12-26，task_1798292976774_8 · 真机实证）：
 *   - 22:32:22 运行中任务被 steer（external:xunji）受理（mode=resume）⇒ 续轮起；
 *   - 22:32:26 投递遇会话 busy（cli_error）⇒ 进投递等待队列（有界退避重投）；
 *   - 22:34:36 **重投窗口耗尽（attempts=12）** ⇒ 指令退回受理表（bounced）⇒ 续轮收工；
 *   - 22:35:38 执行环随轮消失 ⇒ 指令按**死信**丢弃（连 3 拍无现场可投）⇒ **任务停在 running**；
 *   - 22:42:58 才由「回执 + 宽限」通道判死（execution_body_lost）——
 *     ⇒ 中间那 8 分钟里任务既没有执行体、也没有管理出口（`stratix_task_cancel` 拒收
 *     `task_not_cancellable`）⇒ 父会话只能干等重启对账。
 *
 * 本模块给出三件东西（纯判据 / 纯文案；宿主只负责喂事实与执行动作）：
 *   ① **死信 ⇒ 收尾相位**（{@link steerDeadLetterSettlementOf}）：任务仍在 running ⇒
 *      落**既有**终态 `failed`（**不新增状态词**）；已终态 ⇒ null（既有清理面管）。
 *   ② **失败原因文案**（{@link steerDeadLetterFailureText}）：首句带**既有**契约前缀
 *      `执行体失联`（⇒ `taskFailureCode` 反推 `execution_body_lost`）⇒ **失败码词表不加新词**；
 *      正文点名成因 / 重投次数 / 指令来源 / 指令摘录 ⇒ 现场留得住。
 *   ③ **死信留证文案**（{@link steerDeadLetterStepDetail}）：会话 step 用的同一份事实摘要。
 *
 * 禁止事项：
 *   1. 新造任务相位（只落既有 failed）；
 *   2. 新造失败码（失败码由既有前缀反推，本模块只拼正文）；
 *   3. 在这里做 IO / 时钟 / 进程探针（事实由宿主喂进来）；
 *   4. 越权收尾（本模块只出判据，收尾动作由宿主的权威写面执行）。
 *
 * @since task_1798297787253_25（mission_22：死信终态化 + ring 消失的管理出口）。
 */

import { ORPHAN_EXECUTION_FAILURE_PREFIX } from './result';
import { MAX_TASK_SUMMARY_LEN, type TaskStatus } from './types';

/**
 * 死信的**成因**（这条追加指令为什么永远投不出去了）。
 *
 * - `execution_site_gone` —— 执行现场消失：受理表里的指令没有执行体可投（**死信面**的成因）；
 * - `delivery_window_exhausted` —— 投递层重投窗口耗尽：busy 拒了整个窗口（投递层已裁决，
 *   指令退回受理表等下一拍；下一拍没有执行体时并入上一档）。
 */
export type SteerDeadLetterCause = 'execution_site_gone' | 'delivery_window_exhausted';

/** 死信事实包（宿主喂进来的全部事实，就这些）。 */
export interface SteerDeadLetterFacts {
  /** 任务相位（只有 `running` 才谈得上「必须有终态」）。 */
  readonly status: TaskStatus;
  /** 死信成因。 */
  readonly cause: SteerDeadLetterCause;
  /**
   * 投递层**重投次数**（busy 重投窗口耗尽时的次数；null = 不知道 / 没到投递层）。
   *
   * why 单列：这是「重投次数」那件现场事实的唯一载体 —— 事故单里它是 12。
   */
  readonly deliveryAttempts: number | null;
  /**
   * 死信**连拍数**（连续几拍没有执行现场可投；null = 不知道）。
   *
   * why 单列：死信是「按拍计数」判出来的 ⇒ 拍数本身就是判据的一部分（事故单里是 3）。
   */
  readonly deadLetterTicks: number | null;
  /** 追加指令正文（留现场用；过长由本模块截断）。 */
  readonly instruction: string;
  /** 谁追加的这条指令（留现场用）。 */
  readonly by: string;
}

/**
 * 死信的会话 step 标签（**留证口径单源**）。
 *
 * why 收进本模块：标签是「死信」这件事在会话面的唯一标识，app 层与测试都读它 ——
 *   抄一份必然漂移（漂了 ⇒ 审计面看不见死信）。
 */
export const STEER_DEAD_LETTER_STEP_LABEL = '追加指令死信';

/**
 * 失败原因正文里**指令摘录**的长度上限（码点）。
 *
 * why 要截断：失败原因落任务 output ⇒ 随世界态全量广播 + 落库 ⇒ 无界文本能把一次广播撑爆
 *   （性能硬约束）。上限远小于任务摘要上限（{@link MAX_TASK_SUMMARY_LEN}）——
 *   摘录只是「留现场」的指针，不是全文存档（全文在 steer.jsonl 审计面里）。
 */
export const STEER_DEAD_LETTER_INSTRUCTION_EXCERPT_LEN = 500;

/**
 * 失败原因正文的总长上限（任务 output 随世界态广播 + 落库 ⇒ 不许无界）。
 *
 * 取任务摘要上限（{@link MAX_TASK_SUMMARY_LEN}）：失败原因与任务摘要同量级 ⇒ 广播面不因
 * 死信现场而变大。
 */
export const STEER_DEAD_LETTER_FAILURE_TEXT_MAX_LEN = MAX_TASK_SUMMARY_LEN;

/** 成因 → 人话（失败原因正文与 step 留证共用这一份）。 */
export function steerDeadLetterCauseText(cause: SteerDeadLetterCause): string {
  return cause === 'execution_site_gone'
    ? '执行现场消失（没有执行体可投递）'
    : '投递层重投窗口耗尽（指令投不进活跃会话）';
}

/**
 * 指令摘录（截断 + 省略标记；空白指令 ⇒ 一句占位，不给空串）。
 *
 * why 不给空串：失败原因正文是给人看的审计面 —— 空着等于「没留现场」。
 */
export function steerDeadLetterInstructionExcerpt(
  instruction: string,
  maxLen: number = STEER_DEAD_LETTER_INSTRUCTION_EXCERPT_LEN,
): string {
  const trimmed = instruction.trim();
  if (trimmed.length === 0) return '（指令正文为空）';
  return trimmed.length <= maxLen ? trimmed : `${trimmed.slice(0, maxLen)}…（已截断，完整指令见 steer 审计）`;
}

/**
 * **死信 ⇒ 收尾相位**（判据单源）。
 *
 * 口径（逐条）：
 *   1. 任务不在 `running` ⇒ null（已终态 / 未开工 ⇒ 既有清理面管，本模块不越权改写历史）；
 *   2. 任务在 `running` ⇒ `failed`（**既有**终态，不新增第七态）。
 *
 * why 死信就要收尾：死信 = 这条追加指令**永远**投不出去了 ⇒ 任务没有再推进的路径
 *   （执行体已消失，没有任何驱动会替它起下一轮）⇒ 停在 running 就是僵尸：
 *   父会话撤不掉（`stratix_task_cancel` 拒 `task_not_cancellable`）、编组挂载闸永远挡着。
 */
export function steerDeadLetterSettlementOf(facts: SteerDeadLetterFacts): 'failed' | null {
  if (facts.status !== 'running') return null;
  return 'failed';
}

/**
 * 死信的**失败原因正文**（落 failed.output ⇒ 审计可见）。
 *
 * 首句带既有契约前缀 {@link ORPHAN_EXECUTION_FAILURE_PREFIX} ⇒ `taskFailureCode` 反推
 * `execution_body_lost`（**失败码词表不加新词**）：归因是「执行体没了」，
 * 不是「这单做砸了」⇒ 编组任务**不连带烧掉**（判据见 mission-machine.ts）。
 *
 * 正文点名四件现场事实：成因 / 重投次数 / 连拍数 / 指令来源与摘录。
 */
export function steerDeadLetterFailureText(facts: SteerDeadLetterFacts): string {
  const parts: string[] = [`追加指令死信（成因：${steerDeadLetterCauseText(facts.cause)}）`];
  if (facts.deadLetterTicks !== null) {
    parts.push(`连续 ${facts.deadLetterTicks} 拍无执行现场可投递`);
  }
  if (facts.deliveryAttempts !== null) {
    parts.push(`投递层重投 ${facts.deliveryAttempts} 次仍未投进`);
  }
  parts.push(`指令来自 ${facts.by}`);
  parts.push(`指令摘录：${steerDeadLetterInstructionExcerpt(facts.instruction)}`);
  const text = `${ORPHAN_EXECUTION_FAILURE_PREFIX}：${parts.join('；')}`;
  // 兜底截断（output 随世界态全量广播 + 落库 ⇒ 不许无界）。
  return text.length <= STEER_DEAD_LETTER_FAILURE_TEXT_MAX_LEN
    ? text
    : `${text.slice(0, STEER_DEAD_LETTER_FAILURE_TEXT_MAX_LEN)}…`;
}

/**
 * 死信的会话 step 留证正文（与失败原因同一份事实，两处不各写一句）。
 */
export function steerDeadLetterStepDetail(facts: SteerDeadLetterFacts): string {
  const parts: string[] = [`指令来自 ${facts.by}`];
  if (facts.deadLetterTicks !== null) parts.push(`连续 ${facts.deadLetterTicks} 拍无执行现场可投递`);
  if (facts.deliveryAttempts !== null) parts.push(`投递层重投 ${facts.deliveryAttempts} 次仍未投进`);
  return parts.join('，');
}
