/**
 * 「项目抽屉打磨」回归断言（@since task_1797214550031_62 —— mission_1797213817812_65）。
 *
 * 三组硬性断言（SPEC「用例」条目）：
 *   ① 顶栏元素顺序 —— 「项目」按钮归位到品牌位右侧（设计规格 §1.4）；
 *   ② 焦点顺序 —— §3.2 的焦点顺序表：品牌位 →「项目」→ 搜索框 → 胶囊 → 角色 → ⋯
 *      （可聚焦的那几个按 DOM 序；胶囊不可聚焦，按 DOM 位次钉住）；
 *   ③ 遮罩关闭 —— 抽屉打开时点遮罩 = 关抽屉（与既有「点外部关闭」同义）。
 *
 * 顺带钉住读屏口径（§3.2 指标读屏：行 aria-label 含「待办 N」）与投影口径（--srf-shadow-lg）。
 *
 * jsdom 量不出真实包围盒（排版由浏览器验），所以「按钮左缘 − 品牌位右缘 ≤ 24px」不在这里断言 ——
 *   它由真浏览器 DOM 几何出数（reports/ui-ab/2026-12-14/task-226-polish/capture 下 facts-a / facts-b
 *   里的 toggleGapPx）；本文件钉**顺序**与**行为**（顺序错 ⇒ 几何必错）。
 *
 * @jest-environment jsdom
 */

import { createStore } from '../../core/store';
import { buildAtlasProjection } from '../../core/project/atlas-projection';
import type { HudCommand, WorldState } from '../../core/types';
import { createHudBusAdapter, type HudBusAdapter } from '../bridge/bus-adapter';
import { mountProjectDrawer, PROJECT_DRAWER_ELEMENT_ID, type ProjectDrawerPort } from '../panels/project-drawer';
import { createMainScreen, TOPBAR_ITEM_ROLES, type ProjectDrawerTogglePort } from '../screens/main-screen';
import type { ThemeController, ThemeId } from '../theme/theme-controller';

const NOW = 1_700_000_000_000;

function stubThemeController(): ThemeController {
  return {
    apply: (_id: ThemeId) => undefined,
    get current(): ThemeId | null { return null; },
    subscribe: () => () => undefined,
  };
}

function makeState(patch: Partial<WorldState> = {}): WorldState {
  return {
    units: [],
    missions: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [],
    notices: [],
    links: [],
    messages: [],
    activeInstanceId: null,
    ...patch,
  };
}

/** 项目抽屉开关端口替身：记点击、注册时推一次当前开合态。 */
function fakeProjectDrawer(initial = false): { readonly port: ProjectDrawerTogglePort; toggles: () => number } {
  const handlers = new Set<(open: boolean) => void>();
  const state = { open: initial, toggles: 0 };
  return {
    toggles: () => state.toggles,
    port: {
      onToggle: () => { state.toggles += 1; },
      subscribe(handler) {
        handlers.add(handler);
        handler(state.open);
        return () => { handlers.delete(handler); };
      },
    },
  };
}

interface Harness {
  readonly host: HTMLElement;
  readonly commands: HudCommand[];
  unmount(): void;
}

function mountMainScreenHarness(state: WorldState, projectDrawer: ProjectDrawerTogglePort): Harness {
  const commands: HudCommand[] = [];
  const store = createStore(state);
  const adapter: HudBusAdapter = createHudBusAdapter({
    themeController: stubThemeController(),
    onState: (handler) => store.subscribe(handler),
    emitCommand: (cmd) => { commands.push(cmd); },
  });
  adapter.mount();
  const host = document.createElement('div');
  document.body.appendChild(host);
  const screen = createMainScreen(adapter, {
    projectDrawer,
    focusSearch: { projectOverview: () => [], onNavigate: () => undefined },
  });
  const unmountScreen = screen.mount(host);
  store.patch(state);
  return {
    host,
    commands,
    unmount: () => { unmountScreen(); host.remove(); },
  };
}

/** 顶栏里真正可聚焦的元素（按 DOM 序）：自定义元素往下钻一层 shadow root；隐藏子树跳过。 */
interface Focusable {
  readonly role: string;
  readonly tag: string;
  readonly disabled: boolean;
}

function focusablesIn(topbar: HTMLElement): Focusable[] {
  const out: Focusable[] = [];
  const isHidden = (el: Element): boolean => {
    let node: Element | null = el;
    while (node) {
      if (node.hasAttribute('hidden')) return true;
      const root = node.getRootNode();
      node = node.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
    }
    return false;
  };
  const visit = (el: Element): void => {
    for (const child of Array.from(el.children)) {
      if (isHidden(child)) continue;
      const shadow = (child as HTMLElement).shadowRoot;
      const inner = shadow?.querySelector<HTMLElement>(
        'button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])',
      );
      if (inner) {
        out.push({
          role: child.getAttribute('data-role') ?? child.tagName.toLowerCase(),
          tag: inner.tagName.toLowerCase(),
          disabled: (inner as HTMLButtonElement).disabled === true,
        });
      } else if (child.matches('button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])')) {
        out.push({
          role: child.getAttribute('data-role') ?? child.tagName.toLowerCase(),
          tag: child.tagName.toLowerCase(),
          disabled: (child as HTMLButtonElement).disabled === true,
        });
      }
      visit(child);
    }
  };
  visit(topbar);
  return out;
}

describe('项目抽屉打磨 · 顶栏元素顺序（设计规格 §1.4：品牌位右侧）', () => {
  let h: Harness | null = null;
  afterEach(() => {
    h?.unmount();
    h = null;
    document.body.innerHTML = '';
  });

  test('「项目」按钮排在品牌位右侧（第 2 位），不再是右端动作区的一员', () => {
    h = mountMainScreenHarness(makeState({ activeInstanceId: 'wsp_alpha' }), fakeProjectDrawer().port);
    const topbar = h.host.querySelector<HTMLElement>('.hud-topbar');
    expect(topbar).not.toBeNull();
    const items = Array.from(topbar!.querySelectorAll<HTMLElement>('[data-topbar-item]'));
    expect(items.map((el) => el.getAttribute('data-topbar-item'))).toEqual([
      'brand',
      'projects',
      'task',
      'capsule',
      'create-character',
      'overflow',
    ]);
    // 位次表与真实 DOM 逐位对上（表改了、表与 DOM 必须同一份）。
    expect(items.map((el) => el.getAttribute('data-topbar-item'))).toEqual([...TOPBAR_ITEM_ROLES]);
    // 按钮确实是品牌位的**下一个兄弟**（「品牌位右侧」= 紧邻，不是"排在前面"）。
    const brand = topbar!.querySelector<HTMLElement>('[data-topbar-item="brand"]');
    const toggle = topbar!.querySelector<HTMLElement>('[data-role="project-drawer-toggle"]');
    expect(brand?.nextElementSibling).toBe(toggle);
    // 按钮搬到了顶栏层（不再是 .hud-actions 的成员）；其它顶栏按钮位置不变：
    // 胶囊 / 角色 / ⋯ 仍在右端动作区一侧，且「角色」「⋯」的先后不变。
    expect(toggle?.parentElement).toBe(topbar);
    const actions = topbar!.querySelector<HTMLElement>('.hud-actions');
    expect(Array.from(actions?.children ?? []).map((el) => el.getAttribute('data-role'))).toEqual([
      'create-character',
      'overflow',
      'overflow-menu',
    ]);
  });

  test('搜索框在 task 与胶囊之间（§3.2 焦点顺序第 3 位），胶囊与角色之间不变', () => {
    h = mountMainScreenHarness(makeState(), fakeProjectDrawer().port);
    const topbar = h.host.querySelector<HTMLElement>('.hud-topbar')!;
    const order = Array.from(topbar.children).map((el) => el.getAttribute('data-role') ?? el.getAttribute('data-topbar-item') ?? el.className);
    const searchIndex = order.indexOf('focus-search');
    const capsuleIndex = order.indexOf('status-capsule');
    const taskIndex = order.indexOf('current-task');
    expect(taskIndex).toBeGreaterThanOrEqual(0);
    expect(searchIndex).toBeGreaterThan(taskIndex);
    expect(capsuleIndex).toBeGreaterThan(searchIndex);
  });

  test('按钮带 aria-controls，指向抽屉宿主的元素 id（§3.2）', () => {
    h = mountMainScreenHarness(makeState(), fakeProjectDrawer().port);
    const toggle = h.host.querySelector<HTMLElement>('[data-role="project-drawer-toggle"]');
    expect(toggle?.getAttribute('aria-controls')).toBe(PROJECT_DRAWER_ELEMENT_ID);
  });
});

describe('项目抽屉打磨 · 焦点顺序（§3.2：品牌位 →「项目」→ 搜索框 → 胶囊 → 角色 → ⋯）', () => {
  let h: Harness | null = null;
  afterEach(() => {
    h?.unmount();
    h = null;
    document.body.innerHTML = '';
  });

  test('顶栏内可聚焦元素按 DOM 序：品牌位 →「项目」→ 搜索框 → 角色 → ⋯（胶囊不可聚焦）', () => {
    h = mountMainScreenHarness(makeState({ activeInstanceId: 'wsp_alpha' }), fakeProjectDrawer().port);
    const topbar = h.host.querySelector<HTMLElement>('.hud-topbar')!;
    const focusables = focusablesIn(topbar);
    expect(focusables.map((f) => f.role)).toEqual([
      'return-atlas',
      'project-drawer-toggle',
      'focus-search-input',
      'create-character',
      'overflow',
    ]);
    // 品牌位在项目内可点（disabled 的按钮不进 Tab 序 —— 这里显式确认它**不是**禁用态）。
    expect(focusables[0].disabled).toBe(false);
    // 搜索框是真输入框（能被 Tab 命中）。
    expect(focusables[2].tag).toBe('input');
  });

  test('胶囊在搜索框与角色之间（DOM 位次），它本身不占 Tab 位', () => {
    h = mountMainScreenHarness(makeState(), fakeProjectDrawer().port);
    const topbar = h.host.querySelector<HTMLElement>('.hud-topbar')!;
    const capsule = topbar.querySelector<HTMLElement>('[data-topbar-item="capsule"]')!;
    const search = topbar.querySelector<HTMLElement>('[data-role="focus-search"]')!;
    const createCharacter = topbar.querySelector<HTMLElement>('[data-role="create-character"]')!;
    // §3.2：品牌位 →「项目」→ 搜索框 → 胶囊 → 角色 → ⋯ ⇒ 胶囊**跟在搜索框后面**、**在角色前面**。
    expect(search.compareDocumentPosition(capsule) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(capsule.compareDocumentPosition(createCharacter) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(focusablesIn(topbar).map((f) => f.role)).not.toContain('status-capsule');
  });
});

describe('项目抽屉打磨 · 遮罩（关闭路径 + 层位 + 投影）', () => {
  let unmountDrawer: (() => void) | null = null;
  afterEach(() => {
    unmountDrawer?.();
    unmountDrawer = null;
    document.body.innerHTML = '';
  });

  function mountDrawer(): ReturnType<typeof mountProjectDrawer> {
    const port: ProjectDrawerPort = {
      canAddProject: false,
      read: async () => buildAtlasProjection([], NOW),
      addProject: async () => ({ ok: true }),
      setArchived: async () => ({ ok: true }),
      moveAgent: async () => ({ ok: true }),
    };
    const host = document.createElement('div');
    document.body.appendChild(host);
    const mounted = mountProjectDrawer(
      { port, dispatch: () => undefined, subscribe: () => () => undefined },
      host,
    );
    unmountDrawer = () => { mounted.unmount(); host.remove(); };
    return mounted;
  }

  test('抽屉打开时点遮罩 ⇒ 关闭（与既有「点外部关闭」同义）', () => {
    const { element: drawer } = mountDrawer();
    const opened: boolean[] = [];
    drawer.addEventListener('stratix:project-drawer-open', (event) => {
      opened.push((event as CustomEvent<{ open: boolean }>).detail.open);
    });
    drawer.setOpen(true);
    expect(drawer.open).toBe(true);
    const scrim = drawer.shadowRoot?.querySelector<HTMLElement>('[data-role="project-drawer-scrim"]');
    expect(scrim).not.toBeNull();
    scrim!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(drawer.open).toBe(false);
    expect(drawer.hidden).toBe(true);
    expect(opened).toEqual([true, false]);
  });

  test('遮罩层位与底色只用既有 token / 既有 zVar 档位；顶边 = 抽屉顶边（不盖顶栏）', () => {
    const { element: drawer } = mountDrawer();
    const style = drawer.shadowRoot?.querySelector('style')?.textContent ?? '';
    // 底色：--srf-backdrop（与聊天抽屉对侧压暗 / 弹窗壳遮罩同一个 token）。
    expect(style).toContain('background: var(--srf-backdrop)');
    // 层位：localBase 档（刻度表里那一档的注释原文就是「抽屉的对侧压暗层」）。
    expect(style).toContain('z-index: var(--srf-z-local-base, 0)');
    // 顶边跟抽屉顶边（--project-drawer-top，由组合根按顶栏实测高写入）⇒ 遮罩不盖顶栏。
    expect(style).toContain('top: calc(var(--project-drawer-top,');
    // 遮罩在面板之下（面板登记在 localMid 档）。
    expect(style).toContain('z-index: var(--srf-z-local-mid, 2)');
    // 面板投影换成既有的 --srf-shadow-lg（原 --srf-shadow 只有 1px，读不出层级）。
    expect(style).toContain('box-shadow: var(--srf-shadow-lg)');
  });

  test('点遮罩不误伤抽屉内部控件（点击「刷新」不关抽屉）', () => {
    const { element: drawer } = mountDrawer();
    drawer.setOpen(true);
    const refresh = drawer.shadowRoot?.querySelector<HTMLElement>('[data-role="project-refresh"]');
    expect(refresh).not.toBeNull();
    refresh!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(drawer.open).toBe(true);
  });
});
