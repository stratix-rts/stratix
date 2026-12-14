/**
 * mission_1796617749565_88：640px 窄屏下看板 / 会话面板折叠成一行 + 战场最小可见区。
 *
 * 验收口径（与 SPEC 对齐）：
 *   ① 窄屏 ⇒ 任务看板与会话面板默认折叠（只留头栏一行），战场中央带不被面板占位；
 *   ② 折叠入口**可发现、可键盘触达**：原生 button（Tab 可达、Enter/Space 触发）+
 *      aria-expanded 说明展开态；
 *   ③ 宽屏（1440）⇒ 既有布局逐项不变：不折叠、折叠钮在宽屏不占位（display:none）、
 *      战场预留带只在窄屏容器查询里生效。
 * @jest-environment jsdom
 */

import { mountSessionPanel, SESSION_PANEL_TAG } from '../panels/session-panel';
import { mountTaskBoard, TASK_BOARD_TAG } from '../panels/task-board';
import { MAIN_SCREEN_STYLE } from '../screens/main-screen-style';
import { HUD_NARROW_MAX_WIDTH_PX } from '../layout/narrow-viewport';

/** 把 matchMedia 打成固定档（jsdom 的 matchMedia 恒 false ⇒ 窄屏路径必须自造）。 */
function stubViewport(narrow: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (media: string) => ({
      matches: narrow,
      media,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

const adapter = {
  dispatch: (): void => {},
  subscribe: (): (() => void) => () => {},
};

function mountSession(): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  mountSessionPanel({ adapter }, host, { collapsed: false });
  return host.querySelector(SESSION_PANEL_TAG) as HTMLElement;
}

function mountBoard(): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  mountTaskBoard({ dispatch: (): void => {}, subscribe: adapter.subscribe, port: null }, host);
  return host.querySelector(TASK_BOARD_TAG) as HTMLElement;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('窄屏面板折叠（mission_1796617749565_88）', () => {
  it('窄屏：会话面板默认折叠成一行，折叠钮是原生 button 且报出展开态', () => {
    stubViewport(true);
    const panel = mountSession();
    expect(panel.hasAttribute('collapsed')).toBe(true);
    const button = panel.shadowRoot?.querySelector('button[data-action="collapse"]');
    expect(button).not.toBeNull();
    // 原生 button ⇒ Tab 可达、Enter/Space 触发（键盘可操作性）。
    expect(button?.tagName).toBe('BUTTON');
    expect((button as HTMLButtonElement).disabled).toBe(false);
    expect(button?.textContent).toBe('展开');
    expect(button?.getAttribute('aria-expanded')).toBe('false');
    // 折叠态 ⇒ 面板体不占位（只剩头栏一行）。
    expect(panel.shadowRoot?.querySelector('[data-role="body"]')).not.toBeNull();
  });

  it('窄屏：点折叠钮 ⇒ 展开（属性撤掉、aria-expanded 翻 true）', () => {
    stubViewport(true);
    const panel = mountSession();
    const button = panel.shadowRoot?.querySelector('button[data-action="collapse"]') as HTMLButtonElement;
    button.click();
    expect(panel.hasAttribute('collapsed')).toBe(false);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(button.textContent).toBe('收起');
  });

  it('宽屏：会话面板不折叠（1440 既有行为不变）', () => {
    stubViewport(false);
    const panel = mountSession();
    expect(panel.hasAttribute('collapsed')).toBe(false);
    const button = panel.shadowRoot?.querySelector('button[data-action="collapse"]') as HTMLButtonElement;
    expect(button.textContent).toBe('收起');
    expect(button.getAttribute('aria-expanded')).toBe('true');
  });

  it('窄屏：任务看板默认折叠（折叠钮存在、可键盘触发、报展开态）', () => {
    stubViewport(true);
    const board = mountBoard();
    expect(board.hasAttribute('collapsed')).toBe(true);
    const button = board.shadowRoot?.querySelector('button[data-action="toggle-panel"]') as HTMLButtonElement;
    expect(button).not.toBeNull();
    expect(button.tagName).toBe('BUTTON');
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(button.textContent).toBe('展开看板');
  });

  it('窄屏：看板折叠钮点一下 ⇒ 展开看板（卡片区回到可读状态）', () => {
    stubViewport(true);
    const board = mountBoard();
    const button = board.shadowRoot?.querySelector('button[data-action="toggle-panel"]') as HTMLButtonElement;
    button.click();
    expect(board.hasAttribute('collapsed')).toBe(false);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(button.textContent).toBe('收起看板');
  });

  it('宽屏：任务看板不折叠（既有行为不变）', () => {
    stubViewport(false);
    const board = mountBoard();
    expect(board.hasAttribute('collapsed')).toBe(false);
    const button = board.shadowRoot?.querySelector('button[data-action="toggle-panel"]') as HTMLButtonElement;
    expect(button.getAttribute('aria-expanded')).toBe('true');
  });

  it('断点刻度只有一份：窄屏阈值 = 700px，样式表与判定同源', () => {
    expect(HUD_NARROW_MAX_WIDTH_PX).toBe(700);
    expect(MAIN_SCREEN_STYLE).toContain('@container (max-width: 700px)');
  });

  it('战场最小可见区：预留带只写在窄屏容器查询里（宽屏布局逐项不变）', () => {
    // R2（mission_1797235389754_46）：刻度改成「视口中点 + 单位精灵半高」的公式
    // （src/hud/layout/battle-reserve.ts），R1 的 40cqh 盖不住 640×900 的视口中点。
    expect(MAIN_SCREEN_STYLE).toContain(
      '--hud-battle-min-h: calc(50cqh + var(--hud-battle-sprite-half-h));',
    );
    const narrowStart = MAIN_SCREEN_STYLE.indexOf('@container (max-width: 700px)');
    expect(narrowStart).toBeGreaterThan(-1);
    const narrowBlock = MAIN_SCREEN_STYLE.slice(narrowStart);
    expect(narrowBlock).toContain('margin-top: var(--hud-battle-min-h);');
    // 变量定义可以全局存在（只是个刻度），但**用法**（预留带）只许出现在窄屏容器查询里 ——
    // 宽屏基态一旦也用上这条 margin，1440 的左栏就会整体下移（既有布局就变了）。
    expect(MAIN_SCREEN_STYLE.slice(0, narrowStart)).not.toContain('margin-top: var(--hud-battle-min-h);');
  });

  it('看板折叠钮在宽屏不占位（display:none），窄屏才出现', () => {
    const board = mountBoard();
    const style = board.shadowRoot?.querySelector('style')?.textContent ?? '';
    expect(style).toContain('.toggle { display: none; }');
    expect(style).toContain('.toggle { display: inline-flex; align-items: center; }');
    // 折叠态隐藏卡片区（看板 / 角色任务两列）。
    expect(style).toContain(':host([collapsed]) .columns { display: none; }');
  });
});
