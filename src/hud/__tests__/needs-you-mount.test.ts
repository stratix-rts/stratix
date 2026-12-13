/**
 * 集成测试：「需要你」收件箱挂进主屏（S3b-2 · task_1796782912289_3，编组任务 mission_1796770596007_7）
 *   —— 右栏披露条入口 + 槽位 + 挂载条件 + DOM 顺序 + 卸载。
 * @jest-environment jsdom
 *
 * 夹具照 main-screen.test.ts（真实 store + 真实 adapter + createMainScreen）；替身只有读口 read。
 * `mountNeedsYouInbox` 包一层 jest.fn（**仍调真实现**）—— 只为断言「没接读口时压根没挂」。
 * 断言打在「DOM 里有什么 / hidden 跟不跟着开合 / 读没读」上，不断言像素（真浏览器几何由父会话看图）。
 */

jest.mock('../panels/needs-you-inbox', () => {
  const actual = jest.requireActual<typeof import('../panels/needs-you-inbox')>(
    '../panels/needs-you-inbox',
  );
  return { ...actual, mountNeedsYouInbox: jest.fn(actual.mountNeedsYouInbox) };
});

import { createStore } from '../../core/store';
import type { HudCommand, UnitView, WorldState } from '../../core/types';
import { createHudBusAdapter, type HudBusAdapter } from '../bridge/bus-adapter';
import type { NeedsYouInboxData, NeedsYouReadPort } from '../panels/needs-you-catalog';
import {
  mountNeedsYouInbox,
  NEEDS_YOU_CHIP_TAG,
  NEEDS_YOU_INBOX_TAG,
  type StratNeedsYouChipElement,
  type StratNeedsYouInboxElement,
} from '../panels/needs-you-inbox';
import { mountMainScreenPanels } from '../screens/main-screen-panels';
import { createMainScreen, type MainScreenOptions } from '../screens/main-screen';
import type { ThemeController, ThemeId } from '../theme/theme-controller';

/** 主题控制器桩：不实际落皮肤（adapter 的 theme.set 才会调；挂载测试用不到）。 */
function stubThemeController(): ThemeController {
  return {
    apply: (_id: ThemeId) => undefined,
    get current(): ThemeId | null { return null; },
    subscribe: () => () => undefined,
  };
}

/** 最小单位的合成状态（照 main-screen.test.ts）。 */
function makeState(partial: Partial<WorldState> = {}): WorldState {
  const units: UnitView[] = partial.units ?? [
    { id: 'u1', name: 'Neo', status: 'idle', missionId: null, power: 3 },
  ];
  return {
    units,
    missions: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [],
    notices: [],
    links: [],
    messages: [],
    ...partial,
  };
}

/** 一份空收件箱（四路数据源都读得到）。 */
function emptyInbox(): NeedsYouInboxData {
  return {
    generatedAt: Date.now(),
    oldestWaitingMs: null,
    items: [],
    counts: { task_approval: 0, mission_confirm: 0, requirement_gate: 0, eval_loop: 0, atlas_block: 0, task_question: 0, unmerged_delivery: 0 },
    sources: {
      world_state: { status: 'available' },
      requirement_gates: { status: 'available' },
      eval_loops: { status: 'available' },
      atlas_segments: { status: 'available' },
      task_results: { status: 'available' },
    },
  };
}

/** 假读口：每次回一份空收件箱。 */
function fakePort(): { readonly port: NeedsYouReadPort; readonly read: jest.Mock } {
  const read = jest.fn<Promise<NeedsYouInboxData>, [string]>(() => Promise.resolve(emptyInbox()));
  return { port: { read }, read };
}

/** 让在飞的读落地（只让微任务跑几轮）。 */
async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

interface Harness {
  readonly commands: HudCommand[];
  readonly adapter: HudBusAdapter;
  readonly host: HTMLElement;
  unmount(): void;
}

function mountHarness(options: MainScreenOptions = {}): Harness {
  const commands: HudCommand[] = [];
  const store = createStore(makeState());
  const adapter: HudBusAdapter = createHudBusAdapter({
    themeController: stubThemeController(),
    onState: (handler) => store.subscribe(handler),
    emitCommand: (cmd) => { commands.push(cmd); },
  });
  adapter.mount();

  const host = document.createElement('div');
  document.body.appendChild(host);
  const screen = createMainScreen(adapter, options);
  const unmountScreen = screen.mount(host);
  // 首帧同步（与 main-screen.test.ts 同一口径：store.subscribe 不会自动回放首帧，mount 后 patch 一次）。
  store.patch(makeState());

  return {
    commands,
    adapter,
    host,
    unmount: () => {
      unmountScreen();
      host.remove();
    },
  };
}

function must<T extends Element>(node: T | null, what: string): T {
  if (!node) throw new Error(`主屏里没有 ${what}`);
  return node;
}

const entryOf = (host: HTMLElement): HTMLElement =>
  must(host.querySelector<HTMLElement>('[data-role="needs-you-chip"]'), 'needs-you-chip 入口');
const slotOf = (host: HTMLElement): HTMLElement =>
  must(host.querySelector<HTMLElement>('[data-role="needs-you-inbox"]'), 'needs-you-inbox 槽位');

/** 点芯片（影子树里那颗真按钮 —— 与真用户点到的同一处）。 */
function clickChip(chip: StratNeedsYouChipElement): void {
  const button = chip.shadowRoot?.querySelector<HTMLButtonElement>('button.chip');
  if (!button) throw new Error('芯片没 upgrade（影子根里没有按钮）');
  button.click();
}

/** 点面板里的「收起」。 */
function clickClose(panel: StratNeedsYouInboxElement): void {
  const button = panel.shadowRoot?.querySelector<HTMLButtonElement>('button[data-action="close"]');
  if (!button) throw new Error('面板没 upgrade（影子根里没有「收起」）');
  button.click();
}

/** B 在 DOM 顺序上排在 A 之后（A 先于 B）。 */
const precedes = (a: Node, b: Node): boolean =>
  (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

/** 包了 jest.fn 的挂载函数（仍调真实现）—— 用来断言调没调、传了什么。 */
const mountSpy = (): jest.MockedFunction<typeof mountNeedsYouInbox> => jest.mocked(mountNeedsYouInbox);

beforeEach(() => {
  mountSpy().mockClear();
});

afterEach(() => {
  document.body.innerHTML = '';
});

describe('传了 needsYou：入口与槽位都挂上', () => {
  test('入口里有芯片；槽位挂载后 hidden；点芯片 ⇒ 槽位不再 hidden 且里面有面板；read 被调用过', async () => {
    const { port, read } = fakePort();
    const h = mountHarness({ needsYou: port });
    const entry = entryOf(h.host);
    const slot = slotOf(h.host);

    const chip = must(entry.querySelector<StratNeedsYouChipElement>(NEEDS_YOU_CHIP_TAG), '芯片元素');
    // 入口只装这一颗芯片（不给「态势」的入口添东西）。
    expect(entry.children).toHaveLength(1);
    expect(slot.hidden).toBe(true);
    expect(slot.hasAttribute('hidden')).toBe(true);
    expect(slot.querySelector(NEEDS_YOU_INBOX_TAG)).not.toBeNull();

    await flush();
    expect(read).toHaveBeenCalled();

    clickChip(chip);
    expect(slot.hidden).toBe(false);
    expect(slot.hasAttribute('hidden')).toBe(false);
    const panel = must(slot.querySelector<StratNeedsYouInboxElement>(NEEDS_YOU_INBOX_TAG), '面板元素');
    expect(panel.hidden).toBe(false);
    // aria-expanded 在芯片影子树里那颗真按钮上（与组件单测同一口径）。
    expect(chip.shadowRoot?.querySelector('button.chip')?.getAttribute('aria-expanded')).toBe('true');
    // 芯片的 aria-controls 指向槽位里那块面板（读屏知道它管的是谁）。
    expect(chip.shadowRoot?.querySelector('button.chip')?.getAttribute('aria-controls')).toBe(panel.id);

    clickClose(panel);
    expect(slot.hidden).toBe(true);
    expect(chip.shadowRoot?.querySelector('button.chip')?.getAttribute('aria-expanded')).toBe('false');
    await flush();
    h.unmount();
  });

  test('挂载参数：read 就是传进来的读口；两个宿主是模板里那两个节点', () => {
    const { port } = fakePort();
    const h = mountHarness({ needsYou: port });
    expect(mountSpy()).toHaveBeenCalledTimes(1);
    const [deps, hosts] = mountSpy().mock.calls[0];
    expect(deps.read).toBe(port);
    expect(typeof deps.subscribe).toBe('function');
    // 依赖面里没有 dispatch（只读：主屏没有往里塞命令的口子）。
    expect('dispatch' in deps).toBe(false);
    expect(hosts.chip).toBe(entryOf(h.host));
    expect(hosts.panel).toBe(slotOf(h.host));
    h.unmount();
  });

  test('卸载后两个宿主里都没有元素', async () => {
    const { port } = fakePort();
    const h = mountHarness({ needsYou: port });
    const entry = entryOf(h.host);
    const slot = slotOf(h.host);
    const chip = must(entry.querySelector<StratNeedsYouChipElement>(NEEDS_YOU_CHIP_TAG), '芯片元素');
    clickChip(chip);
    await flush();
    const panel = must(slot.querySelector(NEEDS_YOU_INBOX_TAG), '面板元素');

    h.unmount();

    expect(entry.children).toHaveLength(0);
    expect(slot.children).toHaveLength(0);
    expect(chip.isConnected).toBe(false);
    expect(panel.isConnected).toBe(false);
    expect(mountSpy()).toHaveBeenCalledTimes(1);
  });
});

describe('没传 needsYou：不挂', () => {
  test.each([
    ['缺省', {} as MainScreenOptions],
    ['null', { needsYou: null } as MainScreenOptions],
  ])('%s ⇒ 入口里没有芯片元素、槽位仍 hidden（mountNeedsYouInbox 没被调）', (_name, options) => {
    const h = mountHarness(options);
    expect(entryOf(h.host).children).toHaveLength(0);
    expect(entryOf(h.host).querySelector(NEEDS_YOU_CHIP_TAG)).toBeNull();
    expect(slotOf(h.host).hidden).toBe(true);
    expect(slotOf(h.host).querySelector(NEEDS_YOU_INBOX_TAG)).toBeNull();
    expect(mountSpy()).not.toHaveBeenCalled();
    h.unmount();
  });
});

describe('只做加法：「态势」那一条没动', () => {
  test('「态势」入口与徽标还在；收件箱槽位在 DOM 顺序上排在态势屏之前；芯片入口在披露条里排在「态势」左边', () => {
    const { port } = fakePort();
    const h = mountHarness({ needsYou: port });
    const entry = entryOf(h.host);
    const slot = slotOf(h.host);
    const statusToggle = h.host.querySelector('[data-role="status-toggle"]');
    const statusBadge = h.host.querySelector('[data-role="status-badge"]');
    // 「态势」的入口与徽标都还在（只加法：它们的位置、数量、文案归 main-screen-controls 管，这里只验存在）。
    expect(statusToggle).not.toBeNull();
    expect(statusBadge).not.toBeNull();
    const statusEntry = must(statusToggle?.closest('.hud-status-entry') ?? null, '态势入口容器');
    const statusScreen = must(h.host.querySelector('[data-role="status-screen"]'), '态势槽位');
    const bar = must(h.host.querySelector('.hud-disclosure-bar'), '披露条');

    // 入口：两个入口都在披露条里，「需要你」在前（视觉上在「态势」左边 —— 披露条右对齐）。
    expect(entry.parentElement).toBe(bar);
    expect(statusEntry.parentElement).toBe(bar);
    expect(bar.children).toHaveLength(2);
    expect(precedes(entry, statusEntry)).toBe(true);
    // 槽位：披露条 → 需要你槽位 → 态势槽位 → 会话面板 → 日志抽屉。
    expect(slot.parentElement).toBe(statusScreen.parentElement);
    expect(precedes(bar, slot)).toBe(true);
    expect(precedes(slot, statusScreen)).toBe(true);
    expect(precedes(statusScreen, must(h.host.querySelector('[data-role="session-panel"]'), '会话面板'))).toBe(true);
    h.unmount();
  });

  test('两条开关互不串线：点开收件箱不动态势屏；点「态势」也不动收件箱槽位', async () => {
    const { port } = fakePort();
    const h = mountHarness({ needsYou: port });
    const slot = slotOf(h.host);
    const statusScreen = must(h.host.querySelector<HTMLElement>('[data-role="status-screen"]'), '态势槽位');
    const statusToggle = must(h.host.querySelector<HTMLElement>('[data-role="status-toggle"]'), '态势入口');

    clickChip(must(entryOf(h.host).querySelector<StratNeedsYouChipElement>(NEEDS_YOU_CHIP_TAG), '芯片元素'));
    expect(slot.hidden).toBe(false);
    expect(statusScreen.hidden).toBe(true);

    statusToggle.dispatchEvent(new CustomEvent('strat-button-click', { bubbles: true }));
    expect(statusScreen.hidden).toBe(false);
    expect(slot.hidden).toBe(false);

    clickClose(must(slot.querySelector<StratNeedsYouInboxElement>(NEEDS_YOU_INBOX_TAG), '面板元素'));
    expect(slot.hidden).toBe(true);
    expect(statusScreen.hidden).toBe(false);
    await flush();
    h.unmount();
  });
});

describe('挂载条件：两个宿主都找得到且接了读口才挂（直接对 mountMainScreenPanels 断言）', () => {
  function makeAdapter(): HudBusAdapter {
    const store = createStore(makeState());
    const adapter: HudBusAdapter = createHudBusAdapter({
      themeController: stubThemeController(),
      onState: (handler) => store.subscribe(handler),
      emitCommand: () => undefined,
    });
    adapter.mount();
    return adapter;
  }

  test('宿主缺一个 ⇒ 不挂', () => {
    const adapter = makeAdapter();
    const { port } = fakePort();
    const onlyChip = document.createElement('div');
    onlyChip.innerHTML = '<div data-role="needs-you-chip"></div>';
    const onlyPanel = document.createElement('div');
    onlyPanel.innerHTML = '<div data-role="needs-you-inbox"></div>';
    const neither = document.createElement('div');

    for (const root of [onlyChip, onlyPanel, neither]) {
      mountMainScreenPanels(adapter, root, { replayController: null, needsYou: port }).unmount();
    }
    expect(mountSpy()).not.toHaveBeenCalled();
    expect(onlyChip.firstElementChild?.children).toHaveLength(0);
    expect(onlyPanel.firstElementChild?.children).toHaveLength(0);
  });

  test('没接读口（缺省 / null）⇒ 宿主都在也不挂', () => {
    const adapter = makeAdapter();
    const root = document.createElement('div');
    root.innerHTML = '<div data-role="needs-you-chip"></div><div data-role="needs-you-inbox" hidden></div>';
    mountMainScreenPanels(adapter, root, { replayController: null }).unmount();
    mountMainScreenPanels(adapter, root, { replayController: null, needsYou: null }).unmount();
    expect(mountSpy()).not.toHaveBeenCalled();
    expect(root.querySelector('[data-role="needs-you-chip"]')?.children).toHaveLength(0);
  });

  test('宿主都在 + 读口有值 ⇒ 挂一次，传的就是这两个宿主；卸载后清空', async () => {
    const adapter = makeAdapter();
    const { port } = fakePort();
    const root = document.createElement('div');
    root.innerHTML = '<div data-role="needs-you-chip"></div><div data-role="needs-you-inbox" hidden></div>';
    const mounts = mountMainScreenPanels(adapter, root, { replayController: null, needsYou: port });
    const chipHost = must(root.querySelector('[data-role="needs-you-chip"]'), '入口');
    const panelHost = must(root.querySelector('[data-role="needs-you-inbox"]'), '槽位');

    expect(mountSpy()).toHaveBeenCalledTimes(1);
    expect(chipHost.querySelector(NEEDS_YOU_CHIP_TAG)).not.toBeNull();
    expect(panelHost.querySelector(NEEDS_YOU_INBOX_TAG)).not.toBeNull();
    await flush();
    expect(port.read).toHaveBeenCalled();

    mounts.unmount();
    expect(chipHost.children).toHaveLength(0);
    expect(panelHost.children).toHaveLength(0);
  });
});

// ============================================================================
// S3b-3 几何返修（task_1796786282032_10）：样式钉子 + 槽位共存 / 态势槽位 hidden 不被组件动
// ============================================================================

describe('S3b-3：右栏槽位规则（样式钉子 + DOM 现状）', () => {
  test('主屏样式：收件箱打开时态势槽位让位；收件箱槽位 max-height = min(420px, 45%)', () => {
    const { port } = fakePort();
    const h = mountHarness({ needsYou: port });
    // 取挂上的主屏里那块 <style> 的文本（main-screen 把 MAIN_SCREEN_STYLE 注入宿主）。
    const styleEl = must(h.host.querySelector('style'), '主屏 <style>');
    const styleText = styleEl.textContent ?? '';

    // 让位规则：只在收件箱槽位不 hidden 时成立（specificity 高于 .hud-status-slot[hidden]）。
    expect(styleText).toContain(
      '.hud-rail-right:has(.hud-needs-you-slot:not([hidden])) .hud-status-slot { display: none; }',
    );
    // 槽位封顶：与会话 / 日志槽位同口径的 45%。
    const slotStart = styleText.indexOf('.hud-needs-you-slot {');
    expect(slotStart).toBeGreaterThanOrEqual(0);
    const slotBlock = styleText.slice(slotStart, styleText.indexOf('}', slotStart));
    expect(slotBlock).toContain('max-height: min(420px, 45%)');
    h.unmount();
  });

  test('主屏挂载后：收件箱槽位与态势槽位同时存在；态势槽位的 hidden 不被本组件动过（开合收件箱不变）', async () => {
    const { port } = fakePort();
    const h = mountHarness({ needsYou: port });
    const slot = slotOf(h.host);
    const statusScreen = must(h.host.querySelector<HTMLElement>('[data-role="status-screen"]'), '态势槽位');
    // 两个槽位都在 DOM 里（让位靠 CSS 的 :has() 规则，DOM 不删节点）。
    expect(slot.classList.contains('hud-needs-you-slot')).toBe(true);
    expect(statusScreen.classList.contains('hud-status-slot')).toBe(true);

    // 收起态：态势槽位的 hidden 是模板缺省（true）—— 收件箱组件没动过它。
    const hiddenBefore = statusScreen.hasAttribute('hidden');
    expect(hiddenBefore).toBe(true);

    // 打开收件箱：态势槽位的 hidden 属性原样（让位纯靠 CSS，不写属性）。
    clickChip(must(entryOf(h.host).querySelector<StratNeedsYouChipElement>(NEEDS_YOU_CHIP_TAG), '芯片元素'));
    await flush();
    expect(slot.hidden).toBe(false);
    expect(statusScreen.hasAttribute('hidden')).toBe(hiddenBefore);

    // 收起收件箱：仍然没动。
    clickClose(must(slot.querySelector<StratNeedsYouInboxElement>(NEEDS_YOU_INBOX_TAG), '面板元素'));
    expect(slot.hidden).toBe(true);
    expect(statusScreen.hasAttribute('hidden')).toBe(hiddenBefore);
    expect(statusScreen.hidden).toBe(true);
    h.unmount();
  });
});

// ============================================================================
// S3b-4 视觉收口（task_1796789930666_13）：槽位 box-sizing = border-box
// ============================================================================

describe('S3b-4：收件箱槽位按 border-box 量高度（内联 max-height 含内边距与边框）', () => {
  test('主屏样式：.hud-needs-you-slot 规则体里有 box-sizing: border-box', () => {
    const { port } = fakePort();
    const h = mountHarness({ needsYou: port });
    // 取挂上的主屏里那块 <style> 的文本（main-screen 把 MAIN_SCREEN_STYLE 注入宿主）。
    const styleEl = must(h.host.querySelector('style'), '主屏 <style>');
    const styleText = styleEl.textContent ?? '';

    // 封顶的 max-height 是运行时内联进来的（给小地图让位算的那一档）——
    // content-box 下它只管内容盒，槽位实高多出上下内边距与边框共 10px，底边压到小地图上沿之下 1.4px。
    const slotStart = styleText.indexOf('.hud-needs-you-slot {');
    expect(slotStart).toBeGreaterThanOrEqual(0);
    const slotBlock = styleText.slice(slotStart, styleText.indexOf('}', slotStart));
    expect(slotBlock).toContain('box-sizing: border-box');
    h.unmount();
  });
});
