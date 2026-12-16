/**
 * 追加指令（steer）两模式续轮文案（packages/task-engine/src/steer-prompt.ts）的单测
 * —— @since task-engine-extract-s2 补写（迁包前这两个拼装面只有集成链路覆盖，
 * 无纯函数用例；本文件补齐，含边界缺口：空指令 / 超长截断 / 空半成品 / 含换行）。
 *
 * 守的面：
 *   ① resume：同会话只发追加指令（不重注原合同）；
 *   ② restart：重发场景下补追加指令 + 半成品尾部（尾部才是「刚做到哪儿」—— 截断方向是协议）；
 *   ③ 空半成品如实写「上一轮没有产出文本」（不编造）。
 */

import {
  buildSteerRestartBlock,
  buildSteerResumePrompt,
  TASK_STEER_PARTIAL_TAIL_LEN,
} from '../src/steer-prompt';

describe('buildSteerResumePrompt：resume 模式（同会话，不重注）', () => {
  test('三段式：追加指令头 + 指令正文 + 续轮要求（不重述原合同）', () => {
    const text = buildSteerResumePrompt('用户', '把日志级别调成 debug');
    expect(text).toBe(
      [
        '【追加指令】（来自 用户）',
        '把日志级别调成 debug',
        '',
        '上一轮执行已被中断，工作区里可能留着做到一半的改动。请在上述追加指令的基础上继续执行并给出结果；交付要求以最初的任务说明为准。',
      ].join('\n')
    );
    expect(text).not.toContain('【任务指令】');
    expect(text).not.toContain('上一轮已产出的输出');
  });

  test('边界：空指令 → 头与正文之间的空行保留（结构不塌）；含换行指令原样拼入', () => {
    expect(buildSteerResumePrompt('用户', '').startsWith('【追加指令】（来自 用户）\n\n')).toBe(true);
    expect(buildSteerResumePrompt('审计', '第一步\n第二步')).toContain('【追加指令】（来自 审计）\n第一步\n第二步');
  });
});

describe('buildSteerRestartBlock：restart 模式（重发 + 半成品尾部）', () => {
  test('五段式：追加指令头 + 指令正文 + 说明 + 半成品尾部', () => {
    const text = buildSteerRestartBlock('用户', '换个思路重试', '做到一半的输出');
    expect(text).toBe(
      [
        '【追加指令】（来自 用户）',
        '换个思路重试',
        '',
        '说明：上一轮执行被中断后重新开始。上一轮已产出的输出尾部如下，仅供参考（未完成的部分不要当成已完成）：',
        '做到一半的输出',
      ].join('\n')
    );
  });

  test('超长半成品 → 只取最后 TASK_STEER_PARTIAL_TAIL_LEN 字（尾部是「刚做到哪儿」，截断方向是协议）', () => {
    const head = 'A'.repeat(100);
    const tailBody = 'B'.repeat(TASK_STEER_PARTIAL_TAIL_LEN);
    const text = buildSteerRestartBlock('用户', '继续', head + tailBody);
    expect(text).toContain(tailBody);
    expect(text).not.toContain(head);
    expect(text.endsWith(tailBody)).toBe(true);
  });

  test('边界：恰好等于上限 → 不截（slice 只在真超长时发生）', () => {
    const exact = 'C'.repeat(TASK_STEER_PARTIAL_TAIL_LEN);
    expect(buildSteerRestartBlock('用户', '继续', exact).endsWith(exact)).toBe(true);
    expect(TASK_STEER_PARTIAL_TAIL_LEN).toBe(2000);
  });

  test('边界：空串半成品 → 如实写「上一轮没有产出文本」（不编造产出）', () => {
    const text = buildSteerRestartBlock('用户', '重来', '');
    expect(text).toContain('（上一轮没有产出文本）');
    expect(text.endsWith('（上一轮没有产出文本）')).toBe(true);
  });

  test('边界：半成品 / 指令含换行 → 原样拼入（尾部多行输出保留行结构）', () => {
    const text = buildSteerRestartBlock('用户', '第一步\n第二步', '已改 a.ts\n未改 b.ts');
    expect(text).toContain('第一步\n第二步');
    expect(text.endsWith('已改 a.ts\n未改 b.ts')).toBe(true);
  });
});
