/**
 * 单测：顶栏胶囊的右锚规则（@since task_1797104160370_10 / S8a —— M4 wave2b batchB 复审）。
 *
 * 事故（batchB 看图）：S8a 把胶囊缩成「N 会话 + 徽标」后，旧的 `.hud-actions { margin-left: auto }`
 *   把自由空间全部堆在「胶囊 ↔ 按钮」之间 —— 胶囊越短缝越宽（复审原话：「空隙全部堆在右侧 …
 *   顶栏视觉重心左偏」）。
 *
 * 修法：auto margin 挪到 `.hud-capsule` —— 自由空间被推到胶囊**左侧**（任务文案 ↔ 胶囊），
 *   胶囊右缘 → `.hud-actions` 首个按钮左缘的距离 = 顶栏自身 flex gap = `var(--srf-space-room)`
 *   = 一个间距 token，不随胶囊宽度漂移。
 *
 * jsdom 量不出真实包围盒（同 hud-layout.test.ts 的口径），所以把规则钉在样式串上：
 *   `.hud-capsule` 块内必须有 `margin-left: auto`，`.hud-actions` 块内必须**没有**。
 * 真排版的同口径实测由 DOM 几何探针出数（见任务报告）。
 *
 * @jest-environment node
 */

import { MAIN_SCREEN_STYLE } from '../screens/main-screen-style';

/** 取样式串里某个顶层选择器块的正文（`选择器 { … }`，遇到第一个配对 `}` 截止）。 */
function ruleBody(selector: string): string {
  const start = MAIN_SCREEN_STYLE.indexOf(selector);
  if (start < 0) throw new Error(`样式串里找不到选择器：${selector}`);
  const open = MAIN_SCREEN_STYLE.indexOf('{', start);
  const close = MAIN_SCREEN_STYLE.indexOf('}', open);
  if (open < 0 || close < 0) throw new Error(`选择器 ${selector} 的块不完整`);
  return MAIN_SCREEN_STYLE.slice(open + 1, close);
}

describe('顶栏胶囊右锚：auto margin 只在胶囊上（task_1797104160370_10 / S8a）', () => {
  test('.hud-capsule 带 margin-left: auto —— 自由空间收进「文案 ↔ 胶囊」，胶囊右吸到操作簇', () => {
    const body = ruleBody('.hud-capsule {');
    expect(body).toContain('margin-left: auto');
  });

  test('.hud-actions 不再自带 margin-left: auto —— 胶囊 ↔ 按钮簇之间只剩顶栏 gap（一个 token）', () => {
    const body = ruleBody('.hud-actions {');
    expect(body).not.toContain('margin-left: auto');
    // gap 保持内部小间距 token（按钮彼此之间），顶栏与按钮簇之间的缝由 .hud-topbar 的 gap 出
    expect(body).toContain('gap: var(--srf-spacing-sm)');
  });

  test('.hud-topbar 的 gap 是 var(--srf-space-room) —— 胶囊右缘 → 首按钮左缘 = 这一个 token', () => {
    const body = ruleBody('.hud-topbar {');
    expect(body).toContain('gap: var(--srf-space-room)');
  });
});
