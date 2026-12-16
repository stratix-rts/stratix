/**
 * plan-first 人设判定面（packages/task-engine/src/persona-plan-first.ts）的单测
 * —— @since task-engine-extract-s2 自 src/core/__tests__/persona-plan-first.test.ts 迁入本包
 * （用例逐字迁移，断言一字未改；原 core 侧测试文件保留 —— core/character/persona.ts 的
 * 再导出仍指向本包这一份，两边锁同一个词），并补齐边界缺口（纯空白 / CRLF / 超长）。
 *
 * 守的面：标记词只此一处、判定口径只此一份（prompt 指令 / 挂起检测 / 展示剥离三方共用）。
 */

import { personaPlanFirst, PERSONA_PLAN_FIRST_MARKER } from '../src/persona-plan-first';

describe('personaPlanFirst（task_049：两路识别的判定函数）', () => {
  test('手写路径：persona 文本含 PERSONA_PLAN_FIRST_MARKER 即判定 plan-first', () => {
    const handWritten = [
      '# 角色定位 ROLE',
      '',
      '大项目执行者。',
      '',
      '# 行为规则 RULES',
      '',
      '- 先出计划，经批准后再执行',
    ].join('\n');
    expect(personaPlanFirst(handWritten)).toBe(true);
  });

  test('标记出现在任意分节都认（不限定 RULES 节 —— 判定只看短语本身）', () => {
    expect(personaPlanFirst('# 自主程度 AUTONOMY\n\n先出计划再动手')).toBe(true);
    expect(personaPlanFirst('开场白就写：先出计划')).toBe(true);
  });

  test('不含标记的 persona（无论结构多像）一律 false', () => {
    expect(personaPlanFirst('')).toBe(false);
    expect(personaPlanFirst('# 行为规则 RULES\n\n- 先读懂上下文再动手')).toBe(false);
    // 近义但不是标记词的不认 —— 口径是短语级精确包含，不做语义猜测
    expect(personaPlanFirst('先列个大纲看看')).toBe(false);
    expect(personaPlanFirst('计划先行，动手之前想清楚')).toBe(false);
  });

  test('标记词是导出常量（prompt 指令 / 判定 / 展示剥离三方共用同一个词）', () => {
    expect(PERSONA_PLAN_FIRST_MARKER).toBe('先出计划');
    expect(personaPlanFirst(PERSONA_PLAN_FIRST_MARKER)).toBe(true);
  });

  test('边界：纯空白 / 空串 / CRLF 主体不误判（判定不 trim、不做结构猜测）', () => {
    expect(personaPlanFirst('   \n\t  ')).toBe(false);
    expect(personaPlanFirst('# 规则\r\n- 先出计划，再执行')).toBe(true);
  });

  test('边界：超长 persona 照常判定（32000 上限以内包含扫描是 O(n)，无截断旁路）', () => {
    const long = `${'正常句子。'.repeat(5000)}\n- 先出计划，经批准后再执行`;
    expect(personaPlanFirst(long)).toBe(true);
    expect(personaPlanFirst('先出计'.repeat(20000))).toBe(false);
  });
});
