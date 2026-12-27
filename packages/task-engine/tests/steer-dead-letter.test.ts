/**
 * 用例：**追加指令（steer）死信的终态裁决**（@since task_1798300589217_37 · mission_43 R2）。
 *
 * 事故形状（2026-12-26，task_1798292976774_8 · 真机实证）：steer 遇 busy ⇒ 重投 12 次耗尽 ⇒
 *   指令退回受理表 ⇒ 执行环随轮消失 ⇒ 连 3 拍无现场可投 ⇒ 指令死信 —— 而**任务仍停在
 *   running**（既没执行体、也没管理出口 ⇒ 僵尸）。
 *
 * 钉的四件事（判据本体在 `steer-dead-letter.ts`；本文件只测判据本身）：
 *   ① 死信时 running ⇒ 落**既有**终态 failed（不新增第七态）；
 *   ② 已终态 / 非 running ⇒ null（不越权改写历史）；
 *   ③ 失败原因首句带契约前缀 ⇒ `taskFailureCode` 反推 `execution_body_lost`（失败码词表不加新词）；
 *   ④ 留证文案（step 标签 / 步骤正文 / 指令摘录）有界且点名现场事实。
 */
import {
  ORPHAN_EXECUTION_FAILURE_CODE,
  ORPHAN_EXECUTION_FAILURE_PREFIX,
  STEER_DEAD_LETTER_FAILURE_TEXT_MAX_LEN,
  STEER_DEAD_LETTER_INSTRUCTION_EXCERPT_LEN,
  STEER_DEAD_LETTER_STEP_LABEL,
  steerDeadLetterCauseText,
  steerDeadLetterFailureText,
  steerDeadLetterInstructionExcerpt,
  steerDeadLetterSettlementOf,
  steerDeadLetterStepDetail,
  taskFailureCode,
  type SteerDeadLetterFacts,
  type TaskStatus,
} from '@stratix-rts/task-engine';

function facts(patch: Partial<SteerDeadLetterFacts> = {}): SteerDeadLetterFacts {
  return {
    status: 'running',
    cause: 'execution_site_gone',
    deliveryAttempts: null,
    deadLetterTicks: 3,
    instruction: '改成往东',
    by: 'xunji',
    ...patch,
  };
}

describe('死信 ⇒ 收尾相位（steerDeadLetterSettlementOf）', () => {
  it('running ⇒ 落既有终态 failed（死信 = 这条指令永远投不出去了 ⇒ 任务必须有终态）', () => {
    expect(steerDeadLetterSettlementOf(facts())).toBe('failed');
  });

  it('非 running 一律 null（排队 / 待批准 / 终态都不归本判据管：不越权收尾）', () => {
    const others: TaskStatus[] = ['queued', 'awaiting_approval', 'completed', 'failed', 'cancelled'];
    for (const status of others) {
      expect(steerDeadLetterSettlementOf(facts({ status }))).toBeNull();
    }
  });

  it('不新增相位：判据只可能给出 failed（既有终态）', () => {
    const settlements = new Set<TaskStatus | 'failed' | null>();
    for (const status of ['queued', 'running', 'awaiting_approval', 'completed', 'failed', 'cancelled'] as TaskStatus[]) {
      settlements.add(steerDeadLetterSettlementOf(facts({ status })));
    }
    expect([...settlements].sort()).toEqual(['failed', null]);
  });
});

describe('死信的失败原因正文（steerDeadLetterFailureText）', () => {
  it('首句带契约前缀 ⇒ failureCode 反推 execution_body_lost（失败码词表不加新词）', () => {
    const text = steerDeadLetterFailureText(facts());
    expect(text.startsWith(ORPHAN_EXECUTION_FAILURE_PREFIX)).toBe(true);
    expect(taskFailureCode({ status: 'failed', output: text })).toBe(ORPHAN_EXECUTION_FAILURE_CODE);
    expect(taskFailureCode({ status: 'failed', output: text })).toBe('execution_body_lost');
  });

  it('正文点名现场事实：成因 / 连拍数 / 指令来源 / 指令摘录', () => {
    const text = steerDeadLetterFailureText(facts({ deliveryAttempts: 12 }));
    expect(text).toContain(steerDeadLetterCauseText('execution_site_gone'));
    expect(text).toContain('连续 3 拍');
    expect(text).toContain('投递层重投 12 次');
    expect(text).toContain('指令来自 xunji');
    expect(text).toContain('改成往东');
  });

  it('重投次数判不出来 ⇒ 如实不出现（不造默认值）', () => {
    const text = steerDeadLetterFailureText(facts());
    expect(text).not.toContain('投递层重投');
  });

  it('正文有界（失败原因随世界态广播 + 落库 ⇒ 不许无界）', () => {
    const text = steerDeadLetterFailureText(facts({ instruction: 'x'.repeat(5000) }));
    expect(text.length).toBeLessThanOrEqual(STEER_DEAD_LETTER_FAILURE_TEXT_MAX_LEN);
  });
});

describe('死信的留证文案（step 标签 / 步骤正文 / 指令摘录）', () => {
  it('标签是「追加指令死信」这一个字面值（留证口径单源）', () => {
    expect(STEER_DEAD_LETTER_STEP_LABEL).toBe('追加指令死信');
  });

  it('步骤正文点名来源与连拍数（不各写一句：与失败原因同一份事实）', () => {
    const detail = steerDeadLetterStepDetail(facts());
    expect(detail).toContain('指令来自 xunji');
    expect(detail).toContain('连续 3 拍');
    expect(detail).toContain('无执行现场可投递');
  });

  it('指令摘录超长 ⇒ 截断并留省略标记（摘录只是指针，全文在 steer 审计里）', () => {
    const excerpt = steerDeadLetterInstructionExcerpt('y'.repeat(STEER_DEAD_LETTER_INSTRUCTION_EXCERPT_LEN + 100));
    expect(excerpt.length).toBeLessThanOrEqual(STEER_DEAD_LETTER_INSTRUCTION_EXCERPT_LEN + 24);
    expect(excerpt).toContain('已截断');
  });

  it('空指令 ⇒ 一句占位（失败原因正文是审计面：空着等于没留现场）', () => {
    expect(steerDeadLetterInstructionExcerpt('   ')).toBe('（指令正文为空）');
  });
});
