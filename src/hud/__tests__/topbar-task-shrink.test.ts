/**
 * 单测：顶栏任务块的收缩钳制（task_1797109632166_35 —— 顶栏窄窗长文案不换行根修）。
 *
 * 事故（SPEC 真机工况）：1280×800 + 长任务文案 ⇒ 顶栏换行，第 2 行只剩按钮簇。
 *
 * 真机实测（Playwright getBoundingClientRect，探针口径见任务报告）钉出的根因有两处，
 * 与「.hud-task 缺 min-width:0」的初判不符 —— master 上收缩链（min-width:0 →
 * .hud-task-title min-width:0 → .truncate）本就完整，长文案自身**挤不动任何人**：
 *   ① 断行发生在收缩之前：`.hud-task` 的 flex-basis 是 auto，任务块按**基准尺寸**
 *     （内容宽，长文案早被 max-width:48% 封顶）参与断行打包 —— overview 态品牌位
 *     亮出「/ 返回全局」（+64.7px）后行预算只差 ~19px，恰好把最后一件（按钮簇）挤到
 *     第 2 行，且换不换行与文案长短无关；
 *   ② 窄档（容器 ≤700px）`.hud-focus-search` 是 `flex: 1 1 100%`，插在 DOM 中间
 *     （task ↔ capsule 之间）独占一条 flex line，把胶囊和按钮簇挤到**第三行**
 *     （640×1200 实测 capsule/actions 中线 98.7px，与文案长短无关）。
 *
 * 修法（CSS-only，DOM 冻结）：
 *   ① `.hud-task` 的 flex-basis 改 0%（min-width:0 保留）—— 任务块不再推动断行，
 *     宽度 = 行内剩余空间，仍被 max-width:48% 封顶（上限语义原样）；
 *   ② 窄档搜索框加 `order: 10` 排到顶栏最后一行 —— 它本就独占一行，只改打包位，
 *     弹层相对它绝对定位跟随不动，键盘焦点序 / 读屏序（DOM 序）不变。
 *
 * jsdom 量不出真实包围盒（同 topbar-capsule-anchor.test.ts 口径），把规则钉在样式串上；
 * 真排版的几何读数由 DOM 探针出数（见任务报告）。
 *
 * @jest-environment node
 */

import { renderMainScreenLayout } from '../screens/main-screen-layout';
import { MAIN_SCREEN_STYLE } from '../screens/main-screen-style';

/** 取样式串里某个顶层选择器块的正文（`选择器 { … }`，遇到第一个配对 `}` 截止）。 */
function ruleBody(selector: string): string {
  const start = MAIN_SCREEN_STYLE.indexOf(selector);
  if (start < 0) throw new Error(`样式串里找不到选择器：${selector}`);
  const open = MAIN_SCREEN_STYLE.indexOf('{', start);
  if (open < 0) throw new Error(`选择器 ${selector} 的块不完整`);
  return MAIN_SCREEN_STYLE.slice(open + 1, MAIN_SCREEN_STYLE.indexOf('}', open));
}

/** 按 `selector {` 定位、花括号计数截取**完整块**（容器查询等嵌套块用）。 */
function fullBlock(selector: string): string {
  const start = MAIN_SCREEN_STYLE.indexOf(selector);
  if (start < 0) throw new Error(`样式串里找不到：${selector}`);
  const open = MAIN_SCREEN_STYLE.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < MAIN_SCREEN_STYLE.length; i++) {
    if (MAIN_SCREEN_STYLE[i] === '{') depth++;
    if (MAIN_SCREEN_STYLE[i] === '}') {
      depth--;
      if (depth === 0) return MAIN_SCREEN_STYLE.slice(start, i + 1);
    }
  }
  throw new Error(`块 ${selector} 不完整`);
}

describe('顶栏任务块收缩钳制：flex-basis 0%（task_1797109632166_35）', () => {
  test('.hud-task 的 flex-basis 是 0% —— 任务块以零基准参与断行打包，不把按钮簇挤下第 1 行', () => {
    const body = ruleBody('.hud-task {');
    expect(body).toMatch(/flex:\s*1\s+1\s+0%/);
  });

  test('.hud-task 的收缩链完整：min-width: 0 + max-width: 48%（既有上限语义不丢）', () => {
    const body = ruleBody('.hud-task {');
    expect(body).toContain('min-width: 0');
    expect(body).toContain('max-width: 48%');
  });
});

describe('窄档顶栏单行：搜索框让行到最后一行（task_1797109632166_35）', () => {
  const narrow = fullBlock('@container (max-width: 700px)');

  test('窄档 .hud-focus-search 保持整行独占（flex: 1 1 100%）—— 窄屏搜索框设计不变', () => {
    expect(narrow).toMatch(/\.hud-focus-search\s*\{[^}]*flex:\s*1\s+1\s+100%/);
  });

  test('窄档 .hud-focus-search 带 order: 10 —— brand/task/capsule/actions 在第一行单行共存，它去最后一行', () => {
    expect(narrow).toMatch(/\.hud-focus-search\s*\{[^}]*order:\s*10/);
  });
});

describe('顶栏模板结构冻结（DOM 零改动的前提断言）', () => {
  const model = {
    initialTask: '窄窗回归实测',
    soundVolume: 60,
    soundVolumeLabel: '中',
    themeLabel: '默认',
    themeId: 'default',
    infoLayer: 'L1',
  } as const;

  test('顶栏件序：brand → task → (搜索框) → capsule → actions（task 的钳制修法不改 DOM 序）', () => {
    for (const focusSearch of [false, true]) {
      const html = renderMainScreenLayout({ ...model, focusSearch });
      const order = ['hud-brand', 'hud-task', ...(focusSearch ? ['hud-focus-search'] : []), 'hud-capsule', 'hud-actions'].map(
        (cls) => html.indexOf(cls),
      );
      for (const pos of order) expect(pos).toBeGreaterThan(-1);
      expect([...order].sort((a, b) => a - b)).toEqual(order);
    }
  });

  test('任务标题保留 .truncate 单行截断钩子 + title 兜底属性（收缩后靠它收敛长文案）', () => {
    const html = renderMainScreenLayout(model);
    expect(html).toMatch(/class="hud-task-title truncate"/);
    expect(html).toContain('data-role="current-task-title"');
    expect(html).toMatch(/<span class="hud-task-title truncate"[^>]*title="/);
  });
});
