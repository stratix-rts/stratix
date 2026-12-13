/** task_267：目标标题推导的纯函数验收（规则只有这一份，HUD 与服务端共用）。 */

import { deriveGoalTitle, GOAL_TITLE_MAX } from '../src/goal-title';

describe('deriveGoalTitle', () => {
  test('默认上限是 80 个码位', () => {
    expect(GOAL_TITLE_MAX).toBe(80);
  });

  test('第一条非空行在第一个句末标号之前截断（标号不保留）', () => {
    expect(deriveGoalTitle('你是 Stratix worker，执行 task_264（R1）。只允许在当前独立 worktree 工作；禁止 push。'))
      .toBe('你是 Stratix worker，执行 task_264（R1）');
  });

  test('行首结构记号被剥掉', () => {
    expect(deriveGoalTitle('## 目标：补齐看板单测\n正文另起一行')).toBe('目标：补齐看板单测');
  });

  test('行首结构记号叠着数字记号时逐层剥掉', () => {
    expect(deriveGoalTitle('- 1、先修再测。后续不计')).toBe('先修再测');
  });

  test('行首方括号全大写机器标记被剥掉', () => {
    expect(deriveGoalTitle('[STRATIX_TEAM_PLAN] 目标：在隔离 worktree 只写 reports/weak-model 目录下的报告。其余不动。'))
      .toBe('目标：在隔离 worktree 只写 reports/weak-model 目录下的报告');
  });

  test('超长按码位截断并追加省略号', () => {
    expect(deriveGoalTitle('字'.repeat(100))).toBe(`${'字'.repeat(80)}…`);
  });

  test('自定义上限同样按码位截断', () => {
    expect(deriveGoalTitle('一二三四五六七', 5)).toBe('一二三四五…');
  });

  test('需求全文是空串或纯空白时返回空串', () => {
    expect(deriveGoalTitle('')).toBe('');
    expect(deriveGoalTitle('   \n  ')).toBe('');
  });
});

/**
 * task_1797199111114_3：Markdown 标题逐字分支（owner 2026-12-07 21:43 拍板口径）。
 * 首行是 Markdown 标题（行首一或多个 # 后接空白，或整行只有 #）时：只剥行首 # 与空白，
 * 不截句、不剥其它记号、超长不追加省略号；剥完为空沿用现行回退分支。
 */
describe('deriveGoalTitle Markdown 标题逐字分支（task_1797199111114_3）', () => {
  test('标题行末的句末标号保留（不截句）', () => {
    expect(deriveGoalTitle('# 修复派单。补测试')).toBe('修复派单。补测试');
  });

  test('标题行内的数字记号不剥', () => {
    expect(deriveGoalTitle('## 1. 概览')).toBe('1. 概览');
  });

  test('标题行首的方括号全大写标签不剥', () => {
    expect(deriveGoalTitle('# [STRATIX_TEAM_PLAN] 修复派单')).toBe('[STRATIX_TEAM_PLAN] 修复派单');
  });

  test('标题行只有 ### 且全文另有内容：回退需求全文前 limit 码点带 …（现行行为不变）', () => {
    const goal = `###\n${'字'.repeat(100)}`;
    // 前 80 码点 = '###'(3) + '\n'(1) + 字×76，再追加 …。
    expect(deriveGoalTitle(goal)).toBe(`###\n${'字'.repeat(76)}…`);
  });

  test('标题行只有 ### 且全文不超长：回退需求全文原样（现行行为不变）', () => {
    expect(deriveGoalTitle('###\n修复派单正文')).toBe('###\n修复派单正文');
  });

  test('标题超长截到 80 码点且不追加省略号', () => {
    const title = deriveGoalTitle(`# ${'a'.repeat(90)}`);
    expect(title).toBe('a'.repeat(80));
    expect(title).not.toContain('…');
  });

  test('自定义上限同样逐字截断且不追加省略号', () => {
    expect(deriveGoalTitle('# 一二三四五六七', 3)).toBe('一二三');
  });

  test('多于 6 个 # 的标题行同样走逐字分支（一或多个 #，不设上限）', () => {
    expect(deriveGoalTitle('####### 深层标题。保留句末')).toBe('深层标题。保留句末');
  });

  test('非标题首行不受影响：# 后不接空白的记号仍走现行剥除规则', () => {
    // `#修复` 不是标题（# 后无空白）⇒ 现行规则剥掉行首 # 记号后按句末截断。
    expect(deriveGoalTitle('#修复派单。补测试')).toBe('修复派单');
  });
});
