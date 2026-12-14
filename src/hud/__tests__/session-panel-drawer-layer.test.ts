/**
 * 会话历史抽屉层位合同钉（task_1797229384787_24）。
 *
 * 背景：窄屏（container query ≤700px）下会话面板退 static 流内，历史抽屉（.drawer）
 * 在面板 shadow DOM 文档流里，原本无层位 —— 压不过 fixed 的角件小地图
 * （strat-minimap，sticky 档 40），抽屉消息右缘被小地图盖住。
 *
 * 修复（三处，语义见 theme/layer-tokens.ts）：
 *   1. session-panel .drawer  → position:relative + z-index: var(--srf-z-overlay, 45)
 *      （overlay 档 = 「焦点浮层，压住角件」，与 project-drawer 同档）；
 *   2. main-screen-style 窄屏容器块给 .hud-rail-right z-index:auto —— 宽屏的 panel 档 20
 *      是栏级 stacking context，会把抽屉 45 困在 z=20 的局部上下文里；
 *   3. session-panel .body 基态不写恒等 transform:translateY(0) —— 非 none 的 transform
 *      让面板体永久自成 stacking context，同样困住抽屉的 45。
 * 本钉子锁 1 和 3（组件自持合同）；2 是 screen 层布局，由 UI 真浏览器取证覆盖
 * （reports/ui-ab/2026-12-14/minimap-drawer/capture/）。
 */
import fs from 'node:fs';
import path from 'node:path';

const read = (p: string): string => fs.readFileSync(path.join(__dirname, p), 'utf8');

describe('会话历史抽屉层位合同（task_1797229384787_24）', () => {
  const sessionPanel = read('../panels/session-panel.ts');

  it('抽屉走 overlay 档（焦点浮层，压住角件）：relative + zVar(overlay)', () => {
    const m = sessionPanel.match(/\.drawer\s*\{[^}]*\}/);
    expect(m).not.toBeNull();
    const block = m![0];
    expect(block).toContain('position: relative;');
    expect(block).toContain('z-index: var(--srf-z-overlay, 45);');
  });

  it('面板体基态不写恒等 transform（防 stacking context 困锁回归）', () => {
    const m = sessionPanel.match(/\.body\s*\{[^}]*\}/);
    expect(m).not.toBeNull();
    const block = m![0];
    // 造栈属性不得在基态出现：恒等的 translateY(0) 也计算成 matrix(...)，永久成栈。
    expect(block).not.toMatch(/transform:\s*translateY\(0\)/);
    // 过渡本身保留（收起/展开的淡入淡出不受影响）。
    expect(block).toContain('transition:');
  });

  it('抽屉色值只用 --srf-* token，不写裸色值', () => {
    const m = sessionPanel.match(/\.drawer\s*\{[^}]*\}/);
    expect(m).not.toBeNull();
    expect(m![0]).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('全场扫描：session-panel 不引入裸数字 z-index（层位一律走 zVar / var(--srf-z-*) 档位）', () => {
    const stripped = sessionPanel
      .replace(/var\(--srf-z-[a-z-]+,\s*\d+\)/g, '')
      .replace(/zVar\('[a-z-]+'\)/g, '');
    expect(stripped).not.toMatch(/z-index:\s*\d+/);
  });
});
