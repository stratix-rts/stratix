/**
 * 单元测试：会话列表的「整行可见高度」计算（hud/panels/session-catalog.ts）。
 *
 * why 单独守它：会话列表是滚动容器，容器底缘落在行与行之间时，最后一行会被从中间切开
 *   —— 被切掉的正是那行「x 分钟前 · N 事件」（时间信息整条丢一半）。
 *   把可见高度收到**整行边界**上，末行要么整行可见、要么整行在折叠线以下。
 *
 * 覆盖的是纯函数（布局真值由浏览器取证脚本量）。
 */

import { wholeRowsVisibleHeightPx } from '../panels/session-catalog';

describe('会话列表：整行可见高度', () => {
  test('放得下的整行都算上，放不下的那一行整行不算', () => {
    // 两行 77px + 2px 间距 = 156 ≤ 224；第三行再加就超预算 ⇒ 只收两行。
    expect(wholeRowsVisibleHeightPx([77, 77, 77], 2, 224)).toBe(156);
  });

  test('边界值：正好放得下的一行要算进去', () => {
    expect(wholeRowsVisibleHeightPx([100, 100], 10, 210)).toBe(210);
    // 差 1px 就放不下 ⇒ 只留第一行。
    expect(wholeRowsVisibleHeightPx([100, 100], 10, 209)).toBe(100);
  });

  test('一行都放不下时返回预算本身（列表不能消失）', () => {
    expect(wholeRowsVisibleHeightPx([300], 0, 224)).toBe(224);
  });

  test('空列表 / 非法预算：原样返回预算', () => {
    expect(wholeRowsVisibleHeightPx([], 0, 224)).toBe(224);
    expect(wholeRowsVisibleHeightPx([77], 0, 0)).toBe(0);
    expect(wholeRowsVisibleHeightPx([77], 0, Number.NaN)).toBeNaN();
  });

  test('量不出来的行（高度非法）跳过，不把预算算空', () => {
    expect(wholeRowsVisibleHeightPx([0, 77], 2, 224)).toBe(77);
    expect(wholeRowsVisibleHeightPx([Number.NaN, 77], 2, 224)).toBe(77);
  });
});
