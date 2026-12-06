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
