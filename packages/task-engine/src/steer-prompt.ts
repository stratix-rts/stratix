/**
 * 文件职责：**追加指令（steer）两模式的续轮文案**（@since task-engine-extract-s2）——
 *   ① resume 模式：同会话上下文里已有原合同，只发追加指令（不重注）；
 *   ② restart 模式：新会话没有历史 ⇒ 原合同要重发，这里只补追加指令与半成品尾部。
 * 输入：追加指令的来源（by）、追加指令正文；restart 模式另加上一轮的半成品输出。
 * 输出：一段续轮文本。
 * 禁止事项：
 *   1. IO / 时钟 / 状态 —— 纯拼装；
 *   2. 改尾部截断口径 —— restart 的半成品尾部**只取最后 N 字**（`TASK_STEER_PARTIAL_TAIL_LEN`），
 *      截断方向是协议（尾部才是「刚做到哪儿」）；
 *   3. 在这里拼**别的** prompt（首发合同由 prompt-shaping.ts 拼）。
 *
 * @since mission_1796770596115_10（steer S1）起这两个拼装面在 src/app/services/task-service.ts。
 * @since task-engine-extract-s2 自 src/app/services/task-service.ts 原样迁入本包
 *   （文案与截断口径逐字不变）。
 */

/** restart 模式带回的半成品输出尾部上限（字符）。 */
export const TASK_STEER_PARTIAL_TAIL_LEN = 2000;

/** resume 模式的续轮 prompt：同会话上下文里已有原合同，只发追加指令（不重注）。 */
export function buildSteerResumePrompt(by: string, instruction: string): string {
  return [
    `【追加指令】（来自 ${by}）`,
    instruction,
    '',
    '上一轮执行已被中断，工作区里可能留着做到一半的改动。请在上述追加指令的基础上继续执行并给出结果；交付要求以最初的任务说明为准。',
  ].join('\n');
}

/** restart 模式追加在首发合同之后的块（新会话没有历史 ⇒ 原合同要重发，这里只补追加指令与半成品尾部）。 */
export function buildSteerRestartBlock(by: string, instruction: string, partialOutput: string): string {
  const tail = partialOutput.length > TASK_STEER_PARTIAL_TAIL_LEN
    ? partialOutput.slice(-TASK_STEER_PARTIAL_TAIL_LEN)
    : partialOutput;
  return [
    `【追加指令】（来自 ${by}）`,
    instruction,
    '',
    '说明：上一轮执行被中断后重新开始。上一轮已产出的输出尾部如下，仅供参考（未完成的部分不要当成已完成）：',
    tail.length > 0 ? tail : '（上一轮没有产出文本）',
  ].join('\n');
}
