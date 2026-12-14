/**
 * 窄屏左栏高度约束 · 样式合同测试（mission_1796754020384_1）。
 *
 * 背景：640×1200 真机存证（reports/ui-ab/agent-panel-task-form/capture/*.json）里，
 * 窄屏 @container (max-width: 700px) 段把 .hud-rail-left 整块放平（position: static +
 * max-height: none）—— 「派任务」表单比视口高时，「派发 / 取消」按钮与看板首行
 * 出视口且全屏无滚动容器可滚（document overflowY hidden）。
 *
 * 修复口径：窄屏下左栏改 sticky 定位、压回视口底（bottom: 0 + overflow-y: auto）——
 * 栏的可用高度恒 ≤ 视口可用高，内容超高时栏自己滚动。本测试钉住三件事：
 *   ① 窄屏规则体里有高度约束声明（sticky + bottom + overflow）；
 *   ② 宽屏既有约束原样保留（回归钉子：position absolute + bottom 让位 + overflow auto）；
 *   ③ 配套：.hud-session-slot / .hud-rail-left-agent 的 max-height 比例口径不动（红线 2）。
 */
import { MAIN_SCREEN_STYLE } from '../screens/main-screen-style';

/** 取 css 里 selector 对应的规则体（到第一个 `}` 为止 —— 规则体里不许再嵌块）。 */
function cssBlock(css: string, selector: string): string {
  const at = css.indexOf(selector);
  expect(at).toBeGreaterThan(-1);
  const open = css.indexOf('{', at);
  const close = css.indexOf('}', open);
  expect(close).toBeGreaterThan(open);
  return css.slice(open + 1, close);
}

describe('窄屏左栏高度约束（mission_1796754020384_1）', () => {
  const narrowStart = MAIN_SCREEN_STYLE.indexOf('@container (max-width: 700px)');

  test('窄屏段在场，左栏的覆写规则不再「放平」（max-height ≠ none）', () => {
    expect(narrowStart).toBeGreaterThan(-1);
    // 放平组规则（.hud-rail-left, .hud-rail-right, .hud-bottom-bar 三连）可以保留，
    // 但它之后必须跟着一条针对左栏的覆写规则，把 max-height 从 none 压成真约束
    //   （同特异性后者胜 —— 640×1200 真机坏状就是「只放平、无覆写」）。
    const narrowCss = MAIN_SCREEN_STYLE.slice(narrowStart);
    const rail = cssBlock(narrowCss, '.hud-rail-left {');
    expect(rail).toMatch(/max-height:/);
    expect(rail).not.toMatch(/max-height:\s*none/);
  });

  test('窄屏 .hud-rail-left 规则体含高度约束声明（max-height + overflow-y）', () => {
    const narrowCss = MAIN_SCREEN_STYLE.slice(narrowStart);
    const rail = cssBlock(narrowCss, '.hud-rail-left {');
    // 高度封顶：max-height = 容器高 − 顶栏下限 − 模式状态条让位 − 140px
    //   （140 = 状态条缝 8 + 状态条 ~32 + 岛封顶 100）—— 栏的可用高度恒 ≤ 视口可用高。
    expect(rail).toMatch(/max-height:\s*calc\(100% - var\(--hud-topbar-h\)/);
    expect(rail).toMatch(/var\(--srf-mode-strip-h/);
    expect(rail).toMatch(/- 140px/);
    // 内容超高时栏自己滚（「派发 / 取消」与看板首行都能滚回可视区）。
    expect(rail).toMatch(/overflow-y:\s*auto/);
    // 栏保持流内（岛跟在栏后排在视口内，不被挤出）：窄屏规则体不碰 position，
    //   且覆写用的单选器规则要写在「放平组规则」之后（同特异性后者胜）。
    expect(rail.includes('position')).toBe(false);
    const groupRuleAt = narrowCss.indexOf('.hud-rail-left,\n    .hud-rail-right,\n    .hud-bottom-bar {');
    expect(groupRuleAt).toBeGreaterThan(-1);
    expect(narrowCss.indexOf('.hud-rail-left {')).toBeGreaterThan(groupRuleAt);
  });

  test('宽屏既有约束不被改动（回归钉子）', () => {
    // 宽屏规则在窄屏段**之前**（窄屏覆写只能来自 @container 段）。
    const wideCss = MAIN_SCREEN_STYLE.slice(0, narrowStart);
    const rail = cssBlock(wideCss, '.hud-rail-left {');
    expect(rail).toMatch(/position:\s*absolute/);
    expect(rail).toMatch(/bottom:\s*var\(--hud-corner-band-h\)/);
    expect(rail).toMatch(/overflow:\s*auto/);
  });

  test('红线：.hud-session-slot / .hud-rail-left-agent 的 max-height 比例口径不动', () => {
    // 会话槽位仍钉 45% 的外层封顶（本单没动它 —— 防「顺手优化」破坏父单的口径）。
    const sessionSlot = cssBlock(MAIN_SCREEN_STYLE, '.hud-session-slot {');
    expect(sessionSlot).toMatch(/max-height:\s*45%/);
    // 左栏 Agent 面板包装器仍只有 flex 声明、没有出现任何 max-height。
    const railAgent = cssBlock(MAIN_SCREEN_STYLE, '.hud-rail-left-agent {');
    expect(railAgent).toMatch(/flex:\s*0\s+0\s+auto/);
    expect(railAgent).not.toMatch(/max-height/);
  });
});
