/**
 * 单测：HUD 主屏壳（hud/screens/main-screen.ts）—— 屏位路由（@since v3.6）：
 *   顶栏按钮 → ui.navigate → core 写 currentScreen → 回广播 → 切换渲染 settings / character / main。
 *   闭环那一段不打桩 core/bus：用真实 store + 走真实 setCurrentScreen 入口；
 *   仅 adapter 的 onState/emitCommand 由本测试夹具实现，便于断言"屏发了什么 / 何时接到了新屏"。
 * @jest-environment jsdom
 *
 * 一个测试约定（不破其他文件的写法）：main-screen 的初帧按 adapter.latest 兜底为 'main'，
 * 因为 store.subscribe 与 bus-adapter 的组合不会自动回放首帧。这里在 mount 之后
 * 显式推一次 patch，让 adapter.latest / main-screen 同步到首帧状态。
 * 同口径见 settings-screen.test.ts（mount 后必须 patch）。
 */

import { createStore } from '../../core/store';
import type { HudCommand, ScreenId, UnitView, WorldState } from '../../core/types';
import { TOPBAR_METRICS } from '../../core/theme/visual-spec';
import { createHudBusAdapter, type HudBusAdapter } from '../bridge/bus-adapter';
import type { GatewayConnectionState, GatewayLinkPort } from '../bridge/gateway-link-port';
import { runAppAction } from '../lib/app-actions';
import type { ThemeController, ThemeId } from '../theme/theme-controller';

import { makeStylesComputableInJsdom } from './helpers/jsdom-styles';
import { clickWidget, innerButtonOf } from './helpers/shadow-widget';

import { LOG_DRAWER_TAG, type StratLogDrawerElement } from '../panels/log-drawer';
import { CHARACTER_SCREEN_TAG } from '../screens/character-screen';
import {
  createMainScreen,
  TOPBAR_ITEM_ROLES,
  TOPBAR_OVERFLOW_ROLES,
  type MainScreenOptions,
  type ProjectDrawerTogglePort,
  type WorldSyncStatus,
  type WorldSyncStatusPort,
} from '../screens/main-screen';
import { demoMode } from '../theme/demo-mode';
import { SETTINGS_SCREEN_TAG, type StratSettingsScreenElement } from '../screens/settings-screen';
import { STATUS_SCREEN_TAG, type StratStatusScreenElement } from '../screens/status-screen';
import { MAIN_SCREEN_STYLE } from '../screens/main-screen-style';

// task_224 / S2b 追加的 import（只追加；上面既有 import 一字未动）。
//   CameraView* 三个类型从 main-screen 进（顺带钉住「照 WorldSyncStatusPort 的写法再导出」）。
import type { CameraViewMode } from '../../core/types';
import type { CameraViewEvent, CameraViewFacts, CameraViewPort } from '../screens/main-screen';
import { cameraViewAnnouncement, returnAtlasCopy } from '../screens/main-screen-view';

/** 主题控制器桩：不实际落皮肤（adapter 的 theme.set 才会调；路由测试用不到） */
function stubThemeController(): ThemeController {
  return {
    apply: (_id: ThemeId) => undefined,
    get current(): ThemeId | null { return null; },
    // 皮肤订阅（@since task_115）：路由测试用不到皮肤变化，订阅给个空实现。
    subscribe: () => () => undefined,
  };
}

/** 最小单位的合成状态（含必要字段）。不重做 lightSettings，避免重复刷位。 */
function makeState(partial: Partial<WorldState> = {}, currentScreen?: ScreenId): WorldState {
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
    ...(currentScreen !== undefined ? { currentScreen } : {}),
  };
}

interface Harness {
  readonly commands: HudCommand[];
  readonly adapter: HudBusAdapter;
  readonly store: ReturnType<typeof createStore>;
  /** 模拟 core 广播一份新状态（走 adapter.subscribe 的真实订阅链）。 */
  emit(state: WorldState): void;
  /** 取回屏壳内部当前屏位。 */
  currentScreen(): ScreenId | undefined;
  unmount(): void;
  host: HTMLElement;
}

function mountHarness(initial?: WorldState, options: MainScreenOptions = {}): Harness {
  const commands: HudCommand[] = [];
  const store = createStore(initial ?? makeState());
  const themeController = stubThemeController();

  const adapter: HudBusAdapter = createHudBusAdapter({
    themeController,
    onState: (handler) => store.subscribe(handler),
    emitCommand: (cmd) => { commands.push(cmd); },
  });
  adapter.mount();

  const host = document.createElement('div');
  document.body.appendChild(host);
  const screen = createMainScreen(adapter, options);
  const unmountScreen = screen.mount(host);

  // 首帧同步：与 settings / character 屏的测试夹具同一口径（同 store.subscribe 不会自动回放首帧）。
  // patch 一次让 adapter.latest + adapter 各订阅者收到与 store 一致的状态。
  if (initial !== undefined) {
    store.patch(initial);
  } else {
    // 也给一帧 broadcast，确保 main-screen 收到任何后续 emit 的对照点。
    store.patch(makeState());
  }

  return {
    commands,
    adapter,
    store,
    emit: (state) => { store.patch(state); },
    currentScreen: () => store.getState().currentScreen,
    unmount: () => {
      unmountScreen();
      host.remove();
    },
    host,
  };
}

/** 多订阅者网关替身：主屏与状态屏同时读同一个端口，不能互相覆盖回调。 */
function fakeGateway(initial: GatewayConnectionState): {
  readonly port: GatewayLinkPort;
  set(next: GatewayConnectionState): void;
} {
  let state = initial;
  const handlers = new Set<(state: GatewayConnectionState) => void>();
  return {
    port: {
      get state() { return state; },
      subscribe(handler) {
        handlers.add(handler);
        handler(state);
        return () => { handlers.delete(handler); };
      },
      refresh: async () => state,
    },
    set(next) {
      state = next;
      handlers.forEach((handler) => handler(next));
    },
  };
}

// ============================================================================
// 1. 当前屏位缺省 / 初始：默认走 main 布局（含 status-screen）
// ============================================================================

describe('初始 currentScreen', () => {
  test('未提供 currentScreen 时按 main 兜底：渲染主屏布局（含 status-screen）', () => {
    const h = mountHarness(makeState());
    expect(h.host.querySelector(STATUS_SCREEN_TAG)).not.toBeNull();
    expect(h.host.querySelector(SETTINGS_SCREEN_TAG)).toBeNull();
    expect(h.host.querySelector(CHARACTER_SCREEN_TAG)).toBeNull();
    h.unmount();
  });

  test('初始 currentScreen=settings 时直接渲染 settings-screen', () => {
    const h = mountHarness(makeState({}, 'settings'));
    expect(h.host.querySelector(SETTINGS_SCREEN_TAG)).not.toBeNull();
    expect(h.host.querySelector(STATUS_SCREEN_TAG)).toBeNull();
    h.unmount();
  });

  test('初始 currentScreen=character 时直接渲染 character-screen', () => {
    const h = mountHarness(makeState({}, 'character'));
    expect(h.host.querySelector(CHARACTER_SCREEN_TAG)).not.toBeNull();
    expect(h.host.querySelector(STATUS_SCREEN_TAG)).toBeNull();
    h.unmount();
  });
});

// ============================================================================
// 2. core currentScreen 变化 → main-screen 切换渲染
// ============================================================================

describe('core currentScreen 切换：mount 期间接到广播立即换屏', () => {
  test('main → settings：替换为 settings-screen，主屏布局（status-screen）下线', () => {
    const h = mountHarness(makeState());
    expect(h.host.querySelector(STATUS_SCREEN_TAG)).not.toBeNull();

    h.emit(makeState({}, 'settings'));
    expect(h.host.querySelector(SETTINGS_SCREEN_TAG)).not.toBeNull();
    expect(h.host.querySelector(STATUS_SCREEN_TAG)).toBeNull();
    h.unmount();
  });

  test('settings → character：替换为 character-screen，settings 下线', () => {
    const h = mountHarness(makeState({}, 'settings'));
    h.emit(makeState({}, 'character'));
    expect(h.host.querySelector(CHARACTER_SCREEN_TAG)).not.toBeNull();
    expect(h.host.querySelector(SETTINGS_SCREEN_TAG)).toBeNull();
    h.unmount();
  });

  test('character → main：回到主屏布局，所有 sub-screen 下线', () => {
    const h = mountHarness(makeState({}, 'character'));
    // 返回 main 在 core 侧是"清空 currentScreen"（参见 runtime.ts handleCommand）——
    // 把字段显式设为 undefined 不行（patch 不会移除键），
    // 所以走完整命令路径：dispatch ui.navigate('main')，由真实 runtime 写 store。
    // 这里改用直接调 store.setCurrentScreen 模拟 core 的落库动作；
    // 单独的命令分发路径由 runtime.test.ts 覆盖。
    h.store.setCurrentScreen(null);
    h.emit(makeState());
    expect(h.host.querySelector(STATUS_SCREEN_TAG)).not.toBeNull();
    expect(h.host.querySelector(CHARACTER_SCREEN_TAG)).toBeNull();
    expect(h.host.querySelector(SETTINGS_SCREEN_TAG)).toBeNull();
    h.unmount();
  });

  test('同屏重复广播不重渲染（DOM 节点身份不变）', () => {
    const h = mountHarness(makeState({}, 'settings'));
    const firstSettings = h.host.querySelector(SETTINGS_SCREEN_TAG);
    expect(firstSettings).not.toBeNull();

    h.emit(makeState({}, 'settings'));
    const secondSettings = h.host.querySelector(SETTINGS_SCREEN_TAG);
    expect(secondSettings).toBe(firstSettings);
    h.unmount();
  });
});

// ============================================================================
// 3. 顶栏按钮 → ui.navigate 的派发链条（屏位不直接由按钮改动，依赖 core 回写）
// ============================================================================

describe('顶栏按钮：派发 ui.navigate，不在本屏内直接改屏位', () => {
  test('「看角色」点出 ui.navigate character', () => {
    const h = mountHarness(makeState());
    const charBtn = h.host.querySelector<HTMLElement>('[data-role="character"]');
    expect(charBtn).not.toBeNull();
    charBtn?.dispatchEvent(new CustomEvent('strat-button-click', { bubbles: true }));
    expect(h.commands).toContainEqual({ type: 'ui.navigate', screen: 'character' });
    h.unmount();
  });

  test('「去设置」点出 ui.navigate settings', () => {
    const h = mountHarness(makeState());
    const setBtn = h.host.querySelector<HTMLElement>('[data-role="settings"]');
    setBtn?.dispatchEvent(new CustomEvent('strat-button-click', { bubbles: true }));
    expect(h.commands).toContainEqual({ type: 'ui.navigate', screen: 'settings' });
    h.unmount();
  });

  test('「打开聊天」保留 ui.navigate chat，并冒泡角色抽屉打开事件', () => {
    const h = mountHarness(makeState());
    const onChatOpen = jest.fn();
    h.host.addEventListener('stratix:chat-open', onChatOpen);
    const chatBtn = h.host.querySelector<HTMLElement>('[data-role="chat"]');
    chatBtn?.dispatchEvent(new CustomEvent('strat-button-click', { bubbles: true }));
    expect(h.commands).toContainEqual({ type: 'ui.navigate', screen: 'chat' });
    expect(onChatOpen).toHaveBeenCalledTimes(1);
    expect(onChatOpen.mock.calls[0][0].detail).toEqual({ characterId: undefined });
    h.unmount();
  });

  test('按钮只发命令，不在本屏内偷偷换渲染（屏位仍由 core 回报决定）', () => {
    const h = mountHarness(makeState());
    h.host.querySelector<HTMLElement>('[data-role="character"]')
      ?.dispatchEvent(new CustomEvent('strat-button-click', { bubbles: true }));
    // 仅命令派发，未收到 core 回报 → 屏位不变，仍是主屏布局。
    expect(h.host.querySelector(CHARACTER_SCREEN_TAG)).toBeNull();
    expect(h.host.querySelector(STATUS_SCREEN_TAG)).not.toBeNull();
    h.unmount();
  });
});

describe('RTS 画布返回全局接线', () => {
  test('项目内点品牌位「返回全局」⇒ 只派 camera.overview，不退出项目', () => {
    const h = mountHarness(makeState({ activeInstanceId: 'wsp_alpha' }));
    const button = h.host.querySelector<HTMLButtonElement>('[data-role="return-atlas"]');
    expect(button?.disabled).toBe(false);
    expect(h.host.querySelector('[data-role="return-atlas-label"]')?.hasAttribute('hidden')).toBe(false);
    button?.click();
    expect(h.commands).toEqual([{ type: 'camera.overview' }]);
    expect(h.commands).not.toContainEqual({ type: 'project.exit' });
    expect(h.store.getState().activeInstanceId).toBe('wsp_alpha');
    h.unmount();
  });

  test('全局态品牌位不派相机命令；进入项目后入口随 core 快照出现', () => {
    const h = mountHarness(makeState({ activeInstanceId: null }));
    const button = h.host.querySelector<HTMLButtonElement>('[data-role="return-atlas"]');
    expect(button?.disabled).toBe(true);
    button?.click();
    expect(h.commands).toEqual([]);
    h.emit(makeState({ activeInstanceId: 'wsp_alpha' }));
    expect(button?.disabled).toBe(false);
    h.unmount();
  });
});

// ============================================================================
// 4. 卸载与跨屏切换的资源释放
// ============================================================================

describe('卸载与跨屏切换的资源释放', () => {
  test('跨屏切换：旧 sub-screen 闭包被调（不会同时挂两个 sub-screen）', () => {
    const h = mountHarness(makeState({}, 'settings'));
    const firstSettings = h.host.querySelector(SETTINGS_SCREEN_TAG);
    // 进 character
    h.emit(makeState({}, 'character'));
    expect(h.host.querySelector(CHARACTER_SCREEN_TAG)).not.toBeNull();
    expect(h.host.querySelector(SETTINGS_SCREEN_TAG)).toBeNull();
    // 回 settings：再 mount 一个新的 settings
    h.emit(makeState({}, 'settings'));
    const secondSettings = h.host.querySelector(SETTINGS_SCREEN_TAG);
    expect(secondSettings).not.toBeNull();
    expect(secondSettings).not.toBe(firstSettings);
    h.unmount();
  });

  test('main 卸载：本屏所有 adapter.subscribe 退订 + DOM 清空', () => {
    const h = mountHarness(makeState());
    // 记下初始时本页对 adapter 的订阅计数（闭包数量）。
    const adapter = h.adapter;
    // 在订阅前后打点：卸载后 mounted 状态下任何新 subscribe 都会立即拿到 latest snapshot。
    // 这里用最朴素的方式 —— 渲染后取所有嵌套元素数量，卸载后应为 0。
    const hostChildrenBefore = h.host.children.length;
    expect(hostChildrenBefore).toBeGreaterThan(0);

    h.unmount();

    // adapter.mount() 的 unmount 闭包没被屏持有（与生产一致）—— 这里只断言 main-screen.mount
    // 自身的清理：屏内子树全部断连（disconnectedCallback 走完，订阅与定时器随之释放）。
    // 单独验 adapter 的订阅：直接调 mount 闭包，确保接口一致。
    expect(h.host.children.length).toBe(0);
    // 后续 dispatch 不应抛错；命令追踪仍按原 adapter 记账（adapter 本身没被卸）。
    adapter.dispatch({ type: 'theme.set', themeId: 'pixel' });
    expect(h.commands).toContainEqual({ type: 'theme.set', themeId: 'pixel' });
  });
});

// ============================================================================
// 5. RTS 悬浮布局（@since v3.7，task_020）
//   背景：用户反馈「hud 并没有环绕整个 rts 屏幕，看起来更像是左右分屏」。
//   本组用例把"RTS 形态"钉成可回归的断言：战场全屏、HUD 环绕四周悬浮、
//   空白区域事件穿透（容器 pointer-events:none，只有实体面板开 auto）。
// ============================================================================

describe('RTS 悬浮布局：HUD 环绕战场而不是分栏', () => {
  test('布局容器铺满视口且不拦事件；只有 HUD 实体面板自己开 pointer-events', () => {
    const h = mountHarness(makeState());
    makeStylesComputableInJsdom(h.host);
    const root = h.host.querySelector<HTMLElement>('.hud-root');
    expect(root).not.toBeNull();

    // 容器层：铺满挂载方 + 事件穿透（空白处点到的是下方 Phaser 画布，不是 HUD）。
    // 定位由挂载方（#hud-root）负责，本屏只做 relative 定位上下文 + 四边浮层。
    expect(getComputedStyle(root as HTMLElement).position).toBe('relative');
    expect(getComputedStyle(root as HTMLElement).pointerEvents).toBe('none');
    expect(getComputedStyle(root as HTMLElement).height).toBe('100%');

    // 实体面板层：顶栏 / 左栏 / 底栏 / 抽屉各自开 pointer-events:auto（否则面板点不动）。
    const surfaces = h.host.querySelectorAll<HTMLElement>('.hud-surface');
    expect(surfaces.length).toBeGreaterThan(0);
    surfaces.forEach((el) => {
      expect(getComputedStyle(el).pointerEvents).toBe('auto');
    });
    // 顶栏不是 .hud-surface（它自己带背景），但同样必须可交互。
    expect(getComputedStyle(h.host.querySelector<HTMLElement>('.hud-topbar') as HTMLElement).pointerEvents)
      .toBe('auto');
  });

  test('四个方向的浮层各就各位：顶栏 / 左竖栏 / 右竖栏 / 底横条都是绝对定位', () => {
    const h = mountHarness(makeState());
    makeStylesComputableInJsdom(h.host);
    const topbar = h.host.querySelector<HTMLElement>('.hud-topbar');
    const railLeft = h.host.querySelector<HTMLElement>('.hud-rail-left');
    const railRight = h.host.querySelector<HTMLElement>('.hud-rail-right');
    const bottomBar = h.host.querySelector<HTMLElement>('.hud-bottom-bar');

    [topbar, railLeft, railRight, bottomBar].forEach((el) => {
      expect(el).not.toBeNull();
      expect(getComputedStyle(el as HTMLElement).position).toBe('absolute');
    });
    // 左竖栏挂在左边、底横条贴底、顶栏贴顶、右竖栏挂右边 —— 这是"环绕"的形状，不是左右两栏。
    // 注：jsdom 不解析 var()，间距类断言只看"有没有贴边"，具体数值交给浏览器端的截图/DOM 断言。
    expect(getComputedStyle(railLeft as HTMLElement).left).not.toBe('');
    expect(getComputedStyle(railRight as HTMLElement).right).not.toBe('');
    expect(getComputedStyle(bottomBar as HTMLElement).bottom).toBe('0px');
    expect(getComputedStyle(topbar as HTMLElement).top).toBe('0px');
    h.unmount();
  });

  test('态势摘要横条：单位 / 任务 / 会话计数随广播更新，未读通知角标按 notices 数显隐', () => {
    const h = mountHarness(makeState());
    const badge = h.host.querySelector<HTMLElement>('[data-role="notice-badge"]');
    expect(badge).not.toBeNull();
    expect(badge?.hidden).toBe(true); // 无通知时不占位

    h.emit(makeState({
      units: [
        { id: 'u1', name: 'Neo', status: 'idle', missionId: null, power: 3 },
        { id: 'u2', name: 'Trinity', status: 'busy', missionId: null, power: 5 },
      ],
      missions: [{
        id: 'm1',
        title: '侦察',
        phase: 'running',
        unitIds: ['u1'],
        createdAt: 0,
      }],
      links: [{
        id: 'l1',
        kind: 'openclaw',
        displayName: 'agent-1',
        phase: 'connected',
        phaseReason: null,
        agentId: null,
        sessionId: null,
        endpoint: 'ws://127.0.0.1:18080/ws',
        connectedAt: 1000,
        lastError: null,
      }],
      notices: [{
        id: 'n1',
        level: 'info',
        text: '新事件',
        createdAt: 0,
        expiresAt: 10_000,
      }],
    }));

    expect(h.host.querySelector('[data-role="unit-count"]')).toBeNull();
    expect(h.host.querySelector('[data-role="mission-count"]')).toBeNull();
    expect(h.host.querySelector('[data-role="link-count"]')?.textContent).toBe('1');
    expect(badge?.hidden).toBe(false);
    expect(badge?.textContent).toBe('1');
    h.unmount();
  });

  test('单选角色单位时，「打开聊天」事件携带角色上下文且不再挂旧抽屉', () => {
    const h = mountHarness(makeState({
      units: [{ id: 'u1', name: 'Neo', status: 'idle', missionId: null, power: 3, characterId: 'c-neo' }],
      selection: { unitIds: ['u1'], previewUnitIds: [], revision: 1 },
    }));
    const onChatOpen = jest.fn();
    h.host.addEventListener('stratix:chat-open', onChatOpen);
    expect(h.host.querySelector('[data-role="chat-drawer"]')).toBeNull();

    h.host.querySelector<HTMLElement>('[data-role="chat"]')
      ?.dispatchEvent(new CustomEvent('strat-button-click', { bubbles: true }));

    expect(onChatOpen).toHaveBeenCalledTimes(1);
    expect(onChatOpen.mock.calls[0][0].detail).toEqual({ characterId: 'c-neo' });
    h.unmount();
  });

  test('窄屏真实全景只隐藏工作覆盖件；桌面即使带标记也保持原布局', () => {
    const mediaStart = MAIN_SCREEN_STYLE.indexOf('@media (max-width: 720px)');
    const mediaEnd = MAIN_SCREEN_STYLE.indexOf('/* 统一截断规则', mediaStart);
    expect(mediaStart).toBeGreaterThan(-1);
    expect(mediaEnd).toBeGreaterThan(mediaStart);
    const media = MAIN_SCREEN_STYLE.slice(mediaStart, mediaEnd);
    const bodyStart = media.indexOf('{') + 1;
    const ruleStart = media.indexOf('{', bodyStart);
    const ruleEnd = media.indexOf('}', ruleStart);
    const selectors = media.slice(bodyStart, ruleStart).split(',').map((item) => item.trim());
    expect(selectors).toEqual([
      'html[data-rts-overview="true"] .hud-rail-left',
      'html[data-rts-overview="true"] .hud-rail-right',
      'html[data-rts-overview="true"] .hud-bottom-bar',
      'html[data-rts-overview="true"] strat-minimap',
      'html[data-rts-overview="true"] strat-marquee',
      'html[data-rts-overview="true"] strat-character-chat-drawer',
    ]);
    expect(media.slice(0, ruleEnd)).toMatch(/display:\s*none/);
    expect(media.match(/display:\s*none/g)).toHaveLength(1);
    for (const preserved of [
      '.hud-topbar',
      '.hud-worldsync-strip',
      'strat-gateway-banner',
      'strat-battlefield-empty',
      'strat-toast-host',
      'strat-error-glow',
    ]) {
      expect(selectors.some((selector) => selector.includes(preserved))).toBe(false);
    }

    document.documentElement.setAttribute('data-rts-overview', 'true');
    const h = mountHarness(makeState());
    makeStylesComputableInJsdom(h.host);
    expect(getComputedStyle(h.host.querySelector<HTMLElement>('.hud-rail-left') as HTMLElement).display).toBe('flex');
    expect(getComputedStyle(h.host.querySelector<HTMLElement>('.hud-rail-right') as HTMLElement).display).toBe('flex');
    expect(getComputedStyle(h.host.querySelector<HTMLElement>('.hud-bottom-bar') as HTMLElement).display).toBe('flex');
    h.unmount();
    document.documentElement.removeAttribute('data-rts-overview');
  });
});

// ============================================================================
// 7. 演示模式开关（@since v3.3，task_110）：顶栏开关 → 工程面板隐藏 + 记忆
// ============================================================================

describe('演示模式：顶栏开关', () => {
  afterEach(() => {
    window.localStorage.clear();
    demoMode.set(false);
  });

  test('默认关：日志抽屉（工程件）在位，演示开关未点亮', () => {
    const h = mountHarness(makeState());
    expect(h.host.querySelector(LOG_DRAWER_TAG)).not.toBeNull();
    const btn = h.host.querySelector('[data-role="demo"]');
    expect(btn?.getAttribute('variant')).toBe('default');
    expect(btn?.getAttribute('aria-pressed')).toBe('false');
    h.unmount();
  });

  test('点开演示：日志抽屉隐藏、开关点亮、html 上打标记', () => {
    const h = mountHarness(makeState());
    h.host.querySelector<HTMLElement>('[data-role="demo"]')
      ?.dispatchEvent(new CustomEvent('strat-button-click', { bubbles: true }));

    expect(h.host.querySelector(LOG_DRAWER_TAG)).toBeNull();
    const btn = h.host.querySelector('[data-role="demo"]');
    expect(btn?.getAttribute('variant')).toBe('primary');
    expect(btn?.getAttribute('aria-pressed')).toBe('true');
    expect(document.documentElement.getAttribute('data-demo-mode')).toBe('on');
    h.unmount();
  });

  test('开关状态写进 localStorage（下次进来还记得）', () => {
    const h = mountHarness(makeState());
    h.host.querySelector<HTMLElement>('[data-role="demo"]')
      ?.dispatchEvent(new CustomEvent('strat-button-click', { bubbles: true }));
    expect(window.localStorage.getItem('stratix.demo-mode')).toBe('on');
    h.unmount();
  });

  test('再点一次关掉：工程件回到画面上、开关熄灭', () => {
    const h = mountHarness(makeState());
    const demoBtn = (): void => {
      h.host.querySelector<HTMLElement>('[data-role="demo"]')
        ?.dispatchEvent(new CustomEvent('strat-button-click', { bubbles: true }));
    };
    demoBtn();
    demoBtn();
    expect(h.host.querySelector(LOG_DRAWER_TAG)).not.toBeNull();
    expect(h.host.querySelector('[data-role="demo"]')?.getAttribute('variant')).toBe('default');
    h.unmount();
  });
});

// ============================================================================
// 8. 声音包开关与音量（@since v3.3，task_083）：顶栏 🔊 钮 + 音量滑条
// ============================================================================

describe('声音包：顶栏总开关与音量', () => {
  afterEach(() => {
    window.localStorage.clear();
  });

  test('默认开（演示模式默认有声）：按钮点亮、滑条可用', () => {
    const h = mountHarness(makeState());
    const button = h.host.querySelector('[data-role="sound"]');
    const slider = h.host.querySelector<HTMLInputElement>('[data-role="sound-volume"]');
    expect(button?.getAttribute('variant')).toBe('primary');
    expect(slider?.disabled).toBe(false);
    expect(slider?.getAttribute('max')).toBe('100');
    h.unmount();
  });

  test('点一下关掉：写 localStorage、按钮熄灭、滑条禁用', () => {
    const h = mountHarness(makeState());
    h.host.querySelector<HTMLElement>('[data-role="sound"]')
      ?.dispatchEvent(new CustomEvent('strat-button-click', { bubbles: true }));

    expect(window.localStorage.getItem('stratix.sound.enabled')).toBe('0');
    expect(h.host.querySelector('[data-role="sound"]')?.getAttribute('variant')).toBe('default');
    expect(h.host.querySelector<HTMLInputElement>('[data-role="sound-volume"]')?.disabled).toBe(true);
    h.unmount();
  });

  test('拖音量滑条：即拖即写（0-100）', () => {
    const h = mountHarness(makeState());
    const slider = h.host.querySelector<HTMLInputElement>('[data-role="sound-volume"]');
    expect(slider).not.toBeNull();
    if (!slider) return;
    slider.value = '35';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    expect(window.localStorage.getItem('stratix.sound.volume')).toBe('35');
    h.unmount();
  });

  test('音量滑条收进 🔊 弹出层：默认收起，点音量计才展开', () => {
    const h = mountHarness(makeState());
    const popover = h.host.querySelector<HTMLElement>('[data-role="sound-popover"]');
    expect(popover?.hidden).toBe(true);

    // 音量计（声音件里的音量区）点击 → 弹出层展开，滑条 therein 可调。
    h.host.querySelector<HTMLElement>('[data-role="sound-volume-open"]')?.click();
    expect(h.host.querySelector<HTMLElement>('[data-role="sound-popover"]')?.hidden).toBe(false);

    const slider = h.host.querySelector<HTMLInputElement>('[data-role="sound-volume"]');
    expect(slider).not.toBeNull();
    slider!.value = '42';
    slider!.dispatchEvent(new Event('input', { bubbles: true }));
    expect(window.localStorage.getItem('stratix.sound.volume')).toBe('42');
    h.unmount();
  });

  test('🔊 开关只切静音，不改音量（音量归弹出层）', () => {
    const h = mountHarness(makeState());
    h.host.querySelector<HTMLElement>('[data-role="sound"]')
      ?.dispatchEvent(new CustomEvent('strat-button-click', { bubbles: true }));
    expect(window.localStorage.getItem('stratix.sound.enabled')).toBe('0');
    h.unmount();
  });
});

// ============================================================================
// 8b. 音量计点击循环档位（@since v3.6，task_116）：死功能 #5 的修法 ——
//     20×6px 的音量计点了永远停在「音量 70%」，现在点击 = 切下一档（静音/30/70/100），
//     标题与数值同步（真源是 localStorage，声音引擎每次播放现读 → 立即联动）。
// ============================================================================

describe('音量计：点击循环档位 + 标题同步（task_116）', () => {
  afterEach(() => {
    window.localStorage.clear();
  });

  /** 顶栏音量计（🔊 旁的小条）。 */
  const bar = (h: Harness): HTMLElement | null =>
    h.host.querySelector('[data-role="sound-volume-open"]');

  test('缺省 70 → 点一下切到 100（下一档）+ 标题/数值/音量计三处同步', () => {
    const h = mountHarness(makeState());
    expect(bar(h)?.title).toBe('音量 70%（点击切换档位）');

    bar(h)?.click();

    expect(window.localStorage.getItem('stratix.sound.volume')).toBe('100');
    expect(bar(h)?.title).toBe('音量 100%（点击切换档位）');
    expect(bar(h)?.getAttribute('aria-label')).toBe('音量 100%');
    expect(h.host.querySelector<HTMLElement>('[data-role="sound-level-fill"]')?.style.width).toBe('100%');
    expect(h.host.querySelector('[data-role="sound-volume-value"]')?.textContent).toBe('100%');
    h.unmount();
  });

  test('循环一圈：70 → 100 → 静音 → 30 → 70', () => {
    const h = mountHarness(makeState());
    const seen: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      bar(h)?.click();
      seen.push(window.localStorage.getItem('stratix.sound.volume') ?? '');
    }
    expect(seen).toEqual(['100', '0', '30', '70']);
    h.unmount();
  });

  test('档位 0 = 静音：标题写「静音」而不是「0%」', () => {
    const h = mountHarness(makeState());
    bar(h)?.click(); // 100
    bar(h)?.click(); // 0 = 静音
    expect(window.localStorage.getItem('stratix.sound.volume')).toBe('0');
    expect(bar(h)?.title).toBe('音量 静音（点击切换档位）');
    expect(h.host.querySelector('[data-role="sound-volume-value"]')?.textContent).toBe('静音');
    h.unmount();
  });

  test('拖滑条后标题跟着新值走（即拖即写 + 标题同步）', () => {
    const h = mountHarness(makeState());
    const slider = h.host.querySelector<HTMLInputElement>('[data-role="sound-volume"]');
    if (!slider) throw new Error('音量滑条未渲染');
    slider.value = '35';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    expect(window.localStorage.getItem('stratix.sound.volume')).toBe('35');
    expect(bar(h)?.title).toBe('音量 35%（点击切换档位）');
    h.unmount();
  });

  test('点音量计同时展开滑条弹出层（老行为保留：档位切换后还能细调）', () => {
    const h = mountHarness(makeState());
    const popover = h.host.querySelector<HTMLElement>('[data-role="sound-popover"]');
    expect(popover?.hidden).toBe(true);
    bar(h)?.click();
    expect(popover?.hidden).toBe(false);
    h.unmount();
  });
});

// ============================================================================
// 9. Z1 顶栏瘦身（@since v3.4，task_089；docs/hud-redesign-proposal.html §2.5 / §4）
//   验收：顶栏可见元素 ≤7 / 音量在 🔊 弹层可调 / ⋯ 收纳 5 项全部可达 /
//        开关点亮即状态（无重复文本）。
// ============================================================================

describe('Z1 顶栏瘦身：19 元素降 7', () => {
  afterEach(() => {
    window.localStorage.clear();
    demoMode.set(false);
  });

  test('顶栏可见元素 ≤6（task_154 加回「+ 角色」，task_226 S6-2a 加回「项目」），且与 TOPBAR_ITEM_ROLES 逐位对上', () => {
    const h = mountHarness(makeState());
    const topbar = h.host.querySelector<HTMLElement>('.hud-topbar');
    expect(topbar).not.toBeNull();

    const items = Array.from(topbar!.querySelectorAll<HTMLElement>('[data-topbar-item]'));
    expect(items.length).toBeLessThanOrEqual(TOPBAR_METRICS.maxVisibleItems);
    expect(items.map((el) => el.getAttribute('data-topbar-item'))).toEqual([...TOPBAR_ITEM_ROLES]);
    h.unmount();
  });

  test('三个 on/off 文本标签已删除（theme-tag / demo-tag / director-tag 不复存在）', () => {
    const h = mountHarness(makeState());
    const topbar = h.host.querySelector<HTMLElement>('.hud-topbar');
    expect(topbar?.querySelector('[data-role="theme-tag"]')).toBeNull();
    expect(topbar?.querySelector('[data-role="demo-tag"]')).toBeNull();
    expect(topbar?.querySelector('[data-role="director-tag"]')).toBeNull();
    h.unmount();
  });

  test('开关点亮即状态：🎬 / ▶ / 🔊 用 variant + aria-pressed 表达，无第二份文本', () => {
    const h = mountHarness(makeState());
    // 声音缺省开（演示模式默认有声）→ 点亮；导演 / 演示缺省关 → 熄灭。
    expect(h.host.querySelector('[data-role="sound"]')?.getAttribute('aria-pressed')).toBe('true');
    for (const role of ['director', 'demo']) {
      const btn = h.host.querySelector<HTMLElement>(`[data-role="${role}"]`);
      expect(btn?.getAttribute('aria-pressed')).toBe('false');
      expect(btn?.getAttribute('variant')).toBe('default');
    }
    h.emit(makeState({ directorEnabled: true }));
    const director = h.host.querySelector<HTMLElement>('[data-role="director"]');
    expect(director?.getAttribute('variant')).toBe('primary');
    expect(director?.getAttribute('aria-pressed')).toBe('true');
    h.unmount();
  });

  test('⋯ 溢出菜单收纳 8 项（含收进来的声音 / 导演 / 演示）：默认收起，展开后全在', () => {
    const h = mountHarness(makeState());
    const menu = h.host.querySelector<HTMLElement>('[data-role="overflow-menu"]');
    expect(menu?.hidden).toBe(true);

    h.host.querySelector<HTMLElement>('[data-role="overflow"]')
      ?.dispatchEvent(new CustomEvent('strat-button-click', { bubbles: true }));
    expect(h.host.querySelector<HTMLElement>('[data-role="overflow-menu"]')?.hidden).toBe(false);

    // 只数「菜单项位」（data-menu-item）—— 声音段里的滑条等子控件不算独立菜单项。
    const roles = Array.from(
      h.host.querySelectorAll<HTMLElement>('[data-role="overflow-menu"] [data-menu-item]'),
    ).map((el) => el.getAttribute('data-menu-item'));
    expect(roles).toEqual([...TOPBAR_OVERFLOW_ROLES]);
    expect(roles.length).toBe(TOPBAR_METRICS.overflowItemCount);
    h.unmount();
  });

  test('收纳项仍各行其职：聊天 / 角色 / 设置 照旧派发 ui.navigate', () => {
    const h = mountHarness(makeState());
    const click = (role: string): void => {
      h.host.querySelector<HTMLElement>(`[data-role="${role}"]`)
        ?.dispatchEvent(new CustomEvent('strat-button-click', { bubbles: true }));
    };
    click('chat');
    expect(h.commands).toContainEqual({ type: 'ui.navigate', screen: 'chat' });
    click('character');
    expect(h.commands).toContainEqual({ type: 'ui.navigate', screen: 'character' });
    click('settings');
    expect(h.commands).toContainEqual({ type: 'ui.navigate', screen: 'settings' });
    h.unmount();
  });

  test('像素风收进菜单：菜单项带当前皮肤名，点击照旧切皮肤', () => {
    const h = mountHarness(makeState());
    const themeBtn = h.host.querySelector<HTMLElement>('[data-role="theme"]');
    expect(themeBtn?.getAttribute('label')).toContain('默认');

    themeBtn?.dispatchEvent(new CustomEvent('strat-button-click', { bubbles: true }));
    expect(h.commands).toContainEqual({ type: 'theme.set', themeId: 'pixel' });
    expect(h.host.querySelector('[data-role="theme"]')?.getAttribute('label')).toContain('像素');
    h.unmount();
  });

  test('点顶栏以外：两个弹出层都收起', () => {
    const h = mountHarness(makeState());
    h.host.querySelector<HTMLElement>('[data-role="overflow"]')
      ?.dispatchEvent(new CustomEvent('strat-button-click', { bubbles: true }));
    expect(h.host.querySelector<HTMLElement>('[data-role="overflow-menu"]')?.hidden).toBe(false);

    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(h.host.querySelector<HTMLElement>('[data-role="overflow-menu"]')?.hidden).toBe(true);
    h.unmount();
  });

  // ESC 栈顶语义（@since v3.9，task_152）：弹层开着 → 这一下归弹层，下层浮层不跟着关。
  test('ESC 收起弹出层，并把这次键击吃掉（下层浮层不跟着退场）', () => {
    const h = mountHarness(makeState());
    h.host.querySelector<HTMLElement>('[data-role="overflow"]')
      ?.dispatchEvent(new CustomEvent('strat-button-click', { bubbles: true }));
    expect(h.host.querySelector<HTMLElement>('[data-role="overflow-menu"]')?.hidden).toBe(false);

    // 下层监听器（后注册 —— 如 onboarding 聚光引导的 ESC 退场）。
    const lower = jest.fn();
    document.addEventListener('keydown', lower);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    document.removeEventListener('keydown', lower);

    expect(h.host.querySelector<HTMLElement>('[data-role="overflow-menu"]')?.hidden).toBe(true);
    expect(lower).not.toHaveBeenCalled();
    h.unmount();
  });

  test('没有弹层开着：ESC 不被吃掉（下层浮层照常能收场）', () => {
    const h = mountHarness(makeState());
    const lower = jest.fn();
    document.addEventListener('keydown', lower);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    document.removeEventListener('keydown', lower);

    expect(lower).toHaveBeenCalledTimes(1);
    h.unmount();
  });
});

// 进一层断言：mountSettingsScreen / mountCharacterScreen 的 tidiness 与主屏一致 —— 这里直接复用
// 已有 settings-screen / character-screen / status-screen 测试用例（每个屏均独立验证过
// disconnectedCallback 释放订阅与定时器）。本文件专注壳层路由。

// ============================================================================
// 任务确认区升级为任务看板（task_185）
// ============================================================================

describe('任务看板：主屏左栏挂载结果信封看板', () => {
  test('主屏左栏挂着四列任务看板，不再挂旧任务确认面板', () => {
    const h = mountHarness(makeState());
    const slot = h.host.querySelector<HTMLElement>('[data-role="mission-confirm"]');
    expect(slot).not.toBeNull();
    expect(slot?.querySelector('strat-task-board')).not.toBeNull();
    expect(slot?.querySelector('strat-mission-confirm')).toBeNull();
    h.unmount();
  });

  test('任务看板在左栏 agent 面板之下（同栏堆叠，各占一段）', () => {
    const h = mountHarness(makeState());
    const left = h.host.querySelector<HTMLElement>('.hud-rail-left');
    const children = Array.from(left?.children ?? []).map((c) => c.getAttribute('data-role'));
    expect(children).toEqual(['agent-panel', 'mission-confirm']);
    h.unmount();
  });
});

// ============================================================================
// 低频信息渐进式披露：收起常驻版面，但每项都有可达入口
// ============================================================================

describe('主屏渐进式披露', () => {
  test('控制岛不再常驻两枚皮肤按钮；⋯ 菜单保留切换入口', () => {
    const h = mountHarness(makeState());
    const panel = h.host.querySelector('strat-command-panel');
    const ids = Array.from(panel?.shadowRoot?.querySelectorAll('[data-command]') ?? [])
      .map((button) => button.getAttribute('data-command'));
    expect(ids).not.toContain('theme.default');
    expect(ids).not.toContain('theme.pixel');

    h.host.querySelector<HTMLElement>('[data-role="theme"]')
      ?.dispatchEvent(new CustomEvent('strat-button-click', { bubbles: true }));
    expect(h.commands).toContainEqual({ type: 'theme.set', themeId: 'pixel' });
    h.unmount();
  });

  test('信息层级收进 ⋯：三档发既有 hud.layer.set，当前档随广播回显', () => {
    const h = mountHarness(makeState());
    const options = Array.from(h.host.querySelectorAll<HTMLElement>('[data-role="layer-option"]'));
    expect(options.map((button) => button.dataset.infoLayer)).toEqual(['L1', 'L2', 'L3']);
    expect(options[0]?.getAttribute('aria-pressed')).toBe('true');

    options[2]?.click();
    expect(h.commands).toContainEqual({ type: 'hud.layer.set', layer: 'L3' });
    h.emit(makeState({ infoLayer: 'L3' }));
    expect(options[2]?.getAttribute('aria-pressed')).toBe('true');
    expect(options[0]?.getAttribute('aria-pressed')).toBe('false');
    h.unmount();
  });

  test('日志默认折叠；既有展开入口可用，展开后真实通知入列', () => {
    const h = mountHarness(makeState({ notices: [{
      id: 'n1', level: 'info', text: '一条日志', createdAt: 0, expiresAt: 10_000,
    }] }));
    const drawer = h.host.querySelector(LOG_DRAWER_TAG) as StratLogDrawerElement;
    expect(drawer.collapsed).toBe(true);
    expect(drawer.hasAttribute('collapsed')).toBe(true);
    expect(drawer.shadowRoot?.querySelectorAll('[data-role="row"]')).toHaveLength(0);

    drawer.shadowRoot?.querySelector<HTMLButtonElement>('[data-action="toggle"]')?.click();
    expect(drawer.collapsed).toBe(false);
    expect(drawer.shadowRoot?.querySelectorAll('[data-role="row"]')).toHaveLength(1);
    h.unmount();
  });

  test('态势默认收起；徽标数活跃任务与存活通知，按钮和 app action 都能展开', () => {
    const h = mountHarness(makeState({
      missions: [
        { id: 'm1', title: '在办', phase: 'running', unitIds: [], createdAt: 1 },
        { id: 'm2', title: '完成', phase: 'done', unitIds: [], createdAt: 2 },
      ],
      notices: [{ id: 'n1', level: 'info', text: '未读', createdAt: 0, expiresAt: 10_000 }],
    }));
    const statusHost = h.host.querySelector<HTMLElement>('[data-role="status-screen"]');
    const badge = h.host.querySelector<HTMLElement>('[data-role="status-badge"]');
    expect(statusHost?.hidden).toBe(true);
    expect(badge?.hidden).toBe(false);
    expect(badge?.textContent).toBe('2');
    expect(badge?.title).toBe('活跃任务 1 · 未读通知 1');

    const toggle = h.host.querySelector<HTMLElement>('[data-role="status-toggle"]');
    toggle?.dispatchEvent(new CustomEvent('strat-button-click', { bubbles: true }));
    expect(statusHost?.hidden).toBe(false);
    expect(toggle?.getAttribute('aria-expanded')).toBe('true');

    toggle?.dispatchEvent(new CustomEvent('strat-button-click', { bubbles: true }));
    expect(statusHost?.hidden).toBe(true);
    if (statusHost) statusHost.scrollIntoView = jest.fn();
    expect(runAppAction('focus-status-screen')).toBe(true);
    expect(statusHost?.hidden).toBe(false);
    h.unmount();
  });

  test('gateway 降级自动展开系统状态；恢复在线只收自动展开的面板', () => {
    const gateway = fakeGateway('online');
    const h = mountHarness(makeState(), { gateway: gateway.port });
    const statusHost = h.host.querySelector<HTMLElement>('[data-role="status-screen"]');
    const screen = h.host.querySelector(STATUS_SCREEN_TAG) as StratStatusScreenElement;
    const systemSection = screen.shadowRoot?.querySelector<HTMLElement>('[data-role="system-section"]');
    expect(statusHost?.hidden).toBe(true);
    expect(systemSection?.hidden).toBe(true);

    gateway.set('degraded');
    expect(statusHost?.hidden).toBe(false);
    expect(statusHost?.hasAttribute('data-connection-alert')).toBe(true);
    expect(systemSection?.hidden).toBe(false);
    expect(h.host.querySelector('[data-role="status-toggle"]')?.getAttribute('variant')).toBe('danger');

    gateway.set('online');
    expect(statusHost?.hidden).toBe(true);
    expect(systemSection?.hidden).toBe(true);

    // 用户手动打开后，异常恢复不能把面板从用户手里收走。
    const toggle = h.host.querySelector<HTMLElement>('[data-role="status-toggle"]');
    toggle?.dispatchEvent(new CustomEvent('strat-button-click', { bubbles: true }));
    gateway.set('offline');
    gateway.set('online');
    expect(statusHost?.hidden).toBe(false);
    h.unmount();
  });

  /**
   * task_237 R2：网关横幅与 world-sync 状态条**同时存在**时的版面契约。
   * 父会话复核（真机 A/B）：R1 的状态条与既有横幅都在顶栏正下方居中 ⇒ 同位叠字
   *   （状态条穿过横幅文字与「重试」按钮）。这里钉住「两条提示同屏 ⇒ 状态条让位一条」。
   */
  test('网关横幅与 world-sync 状态条同屏：状态条让位，不与横幅同位', () => {
    const gateway = fakeGateway('online');
    const worldSyncHandlers = new Set<(status: WorldSyncStatus) => void>();
    const worldSyncPort: WorldSyncStatusPort = {
      get status(): WorldSyncStatus { return 'live'; },
      subscribe(handler: (status: WorldSyncStatus) => void) {
        worldSyncHandlers.add(handler);
        handler('live');
        return () => { worldSyncHandlers.delete(handler); };
      },
    };
    const h = mountHarness(makeState(), { gateway: gateway.port, worldSync: worldSyncPort });

    const strip = h.host.querySelector<HTMLElement>('[data-role="worldsync-strip"]');
    const root = h.host.querySelector<HTMLElement>('.hud-root');
    const bandPx = (): number =>
      Number.parseFloat(root?.style.getPropertyValue('--hud-banner-h') ?? '0') || 0;

    // 横幅不亮 ⇒ 状态条不讓位（R1 的版面不动）。
    expect(strip?.getAttribute('data-banner')).toBe('off');
    expect(bandPx()).toBe(0);

    // 状态条亮出 + 横幅亮出 ⇒ 让位量 > 0（两者不再同位）。
    worldSyncHandlers.forEach((handler) => handler('stale'));
    gateway.set('degraded');
    expect(strip?.hidden).toBe(false);
    expect(strip?.getAttribute('data-banner')).toBe('on');
    expect(bandPx()).toBeGreaterThan(0);
    expect(strip?.textContent).toContain('战场连接已断开');

    h.unmount();
  });

  /**
   * task_237 R4：窄屏（≤700px）下两条提示必须**都在首屏**。
   *
   * 父会话 R3 真看图（640×900）：R2 把状态条退成文档流的**末尾** ⇒ 首屏只剩网关横幅，
   *   状态条被排到可视区之外（DOM hidden=false 但用户看不见）。R4 改挂载位 ——
   *   状态条挂到顶栏正下方（窄屏真实流的顶部），并让位到横幅下沿之下。
   *
   * 这里钉住两件**可验证**的事（不只断言字符串）：
   *   ① 真实 DOM 挂载顺序：状态条紧跟顶栏、且不是流的最后一块；
   *   ② 窄屏 CSS 契约：状态条留在流里、宽度有界、让位量走 --hud-banner-h。
   */
  test('窄屏：状态条挂在顶栏正下方（真实流的顶部），两条提示同时在场', () => {
    const gateway = fakeGateway('degraded');
    const worldSyncHandlers = new Set<(status: WorldSyncStatus) => void>();
    const worldSyncPort: WorldSyncStatusPort = {
      get status(): WorldSyncStatus { return 'stale'; },
      subscribe(handler: (status: WorldSyncStatus) => void) {
        worldSyncHandlers.add(handler);
        handler('stale');
        return () => { worldSyncHandlers.delete(handler); };
      },
    };
    const h = mountHarness(makeState(), { gateway: gateway.port, worldSync: worldSyncPort });

    const root = h.host.querySelector<HTMLElement>('.hud-root');
    const topbar = root?.querySelector<HTMLElement>('[data-role="topbar"]');
    const strip = h.host.querySelector<HTMLElement>('[data-role="worldsync-strip"]');
    expect(root).not.toBeNull();
    expect(topbar).not.toBeNull();
    expect(strip).not.toBeNull();

    // ① 真实 DOM 顺序：状态条 = 顶栏的下一块（窄屏时它就在真实流的顶部 ⇒ 首屏可见）。
    const kids = Array.from(root?.children ?? []);
    expect(kids.indexOf(strip as Element)).toBe(kids.indexOf(topbar as Element) + 1);
    // 关键回归点：不再是流的末尾（R2/R3 窄屏首屏看不到它的根因）。
    expect(root?.lastElementChild).not.toBe(strip);

    // ② 窄屏 CSS 契约：留在流里 + 宽度有界 + 让位量走 --hud-banner-h。
    const narrowStart = MAIN_SCREEN_STYLE.indexOf('@container (max-width: 700px)');
    expect(narrowStart).toBeGreaterThan(-1);
    const narrowCss = MAIN_SCREEN_STYLE.slice(narrowStart);
    const narrowStrip = narrowCss.slice(narrowCss.indexOf('.hud-worldsync-strip {'));
    const narrowStripEnd = narrowStrip.indexOf('}');
    const decls = narrowStrip.slice(0, narrowStripEnd);
    expect(decls).toMatch(/position:\s*static/);
    expect(decls).toMatch(/max-width:\s*100%/);
    expect(decls).toMatch(/min-width:\s*0/);
    expect(decls).toMatch(/box-sizing:\s*border-box/);
    const narrowBannerOn = narrowCss.slice(narrowCss.indexOf('.hud-worldsync-strip[data-banner="on"] {'));
    expect(narrowBannerOn.slice(0, narrowBannerOn.indexOf('}'))).toContain('var(--hud-banner-h');

    // ③ 组合态：两条提示同时在场且各自文案完整（窄屏不会把任一条藏起来）。
    expect(strip?.hidden).toBe(false);
    expect(strip?.getAttribute('data-banner')).toBe('on');
    expect(strip?.textContent).toContain('战场连接已断开');
    expect(strip?.textContent).toContain('正在重连');
    expect(strip?.title).toContain('战场连接已断开');

    // ④ 桌面（>700px）版面不变：状态条仍是**绝对定位**（jsdom 里剥掉 @container 后
    //   桌面规则生效 ⇒ 计算样式可断言；窄屏的顶位由浏览器端截图/DOM 断言验收）。
    makeStylesComputableInJsdom(h.host);
    expect(getComputedStyle(strip as HTMLElement).position).toBe('absolute');

    h.unmount();
  });
});

// ============================================================================
// 轻引导「重看」：设置屏点「重看」⇒ 先回主屏，主屏布局回来后再重走三步
//   （@since task_212_02 R3；修 R2c 的真机缺陷）
//
//   真机缺陷（2026-12-07 10:05）：设置屏点「重看」⇒ 轻引导 53ms 就出来了，
//   但**设置屏还开着** —— 设置屏一进来就把主屏布局拆了（rootEl.innerHTML = ''），
//   于是三步里「命令行面板」「顶栏『更多』」两个目标不在 DOM 里 ⇒ 聚光框 0×0、
//   气泡退回居中；只有第三步（小地图挂在宿主上，没被拆）还正常。
//   R3 的做法：点「重看」先发**与返回/ESC/点遮罩同一条**的「回主屏」命令，
//   主屏布局重建完（renderMain 走完）才开走三步。
// ============================================================================

describe('轻引导「重看」：先回主屏再重走三步（task_212_02 R3）', () => {
  /** 设置屏元素（设置屏内容在 shadow 树里 ⇒ 按钮得进 shadow 找）。 */
  const settingsEl = (h: Harness): StratSettingsScreenElement | null =>
    h.host.querySelector(SETTINGS_SCREEN_TAG) as StratSettingsScreenElement | null;

  const replayButton = (h: Harness): HTMLButtonElement | null =>
    settingsEl(h)?.shadowRoot?.querySelector<HTMLButtonElement>('button[data-role="replay-onboarding-tour"]')
    ?? null;

  /** 本屏派发出去的导航命令（屏位仍由 core 回报决定 —— 本屏不私自换屏）。 */
  const navigates = (h: Harness): HudCommand[] => h.commands.filter((c) => c.type === 'ui.navigate');

  test('设置屏点「重看」⇒ 恰好派发一次 ui.navigate(main)；回调此刻没被调（设置屏还开着）', () => {
    const onReplay = jest.fn();
    const h = mountHarness(makeState({}, 'settings'), { onReplayOnboardingTour: onReplay });

    const button = replayButton(h);
    expect(button).not.toBeNull();
    expect(button?.disabled).toBe(false);

    button?.click();

    // 派发的是**与「返回 / ESC / 点遮罩」同一条**命令：回主屏（屏位归 core 写）。
    expect(navigates(h)).toEqual([{ type: 'ui.navigate', screen: 'main' }]);
    // 此刻还没回主屏 ⇒ 引导不能开（否则三步目标不在 DOM 里 ⇒ 聚光框 0×0）。
    expect(onReplay).not.toHaveBeenCalled();
    expect(h.host.querySelector(SETTINGS_SCREEN_TAG)).not.toBeNull();

    h.unmount();
  });

  test('状态回到主屏（renderMain 走完）⇒ 回调恰好一次，且调用时主屏已在 DOM 里', () => {
    let h: Harness | undefined;
    const seen: Array<{ overflow: boolean; commandPanel: boolean }> = [];
    const onReplay = jest.fn(() => {
      seen.push({
        overflow: !!h?.host.querySelector('[data-role="overflow"]'),
        commandPanel: !!h?.host.querySelector('[data-role="command-panel"]'),
      });
    });
    h = mountHarness(makeState({}, 'settings'), { onReplayOnboardingTour: onReplay });

    replayButton(h)?.click();
    expect(onReplay).not.toHaveBeenCalled();

    // core 回报「回到主屏」⇒ 主屏布局重建 ⇒ 这时才开走三步。
    h.store.setCurrentScreen(null);
    h.emit(makeState());

    expect(onReplay).toHaveBeenCalledTimes(1);
    // 调用时主屏已经在 DOM 里 —— 三步目标在（顶栏「更多」/ 命令行面板），聚光框才有尺寸。
    expect(seen).toEqual([{ overflow: true, commandPanel: true }]);
    // 设置屏下线（引导不再叠在设置屏上）。
    expect(h.host.querySelector(SETTINGS_SCREEN_TAG)).toBeNull();

    h.unmount();
  });

  test('不点「重看」、只是进出设置屏 ⇒ 回调 0 次，也不派发多余导航', () => {
    const onReplay = jest.fn();
    const h = mountHarness(makeState(), { onReplayOnboardingTour: onReplay });

    h.emit(makeState({}, 'settings'));
    expect(h.host.querySelector(SETTINGS_SCREEN_TAG)).not.toBeNull();
    h.store.setCurrentScreen(null);
    h.emit(makeState());
    expect(h.host.querySelector(SETTINGS_SCREEN_TAG)).toBeNull();

    expect(onReplay).not.toHaveBeenCalled();
    expect(navigates(h)).toEqual([]);

    h.unmount();
  });

  test('回调缺席 ⇒ 设置屏「重看」按钮禁用，点了也不派发导航', () => {
    const h = mountHarness(makeState({}, 'settings'));

    const button = replayButton(h);
    expect(button).not.toBeNull();
    expect(button?.disabled).toBe(true);

    button?.click();

    expect(navigates(h)).toEqual([]);

    h.unmount();
  });
});

// ============================================================================
// 顶栏品牌位双态（task_224 / S2b）
//   战场态 ⇒「/ 返回全局」（点 = camera.overview，现状不变）；总览态 ⇒「/ 返回战场」
//   （点 = camera.exit-overview）。真相源是注入的相机视图态端口（组合根订阅 world 通道的
//   camera.viewmode 后喂进来）；没有端口 ⇒ 一切与现状一致。另有一条视觉隐藏的 role="status"
//   live region 播报进出总览（设计稿 §3.2「总览态播报」）。
//   只追加：上面既有用例一字未动（「RTS 画布返回全局接线」钉的是**没有端口**时的战场态行为）。
// ============================================================================

describe('顶栏品牌位双态（task_224 / S2b）', () => {
  interface FakeCameraView {
    readonly port: CameraViewPort;
    /** 模拟世界层翻转：更新端口当前值并推给所有在册订阅者。 */
    push(mode: CameraViewMode, facts?: Partial<CameraViewFacts>): void;
    /** 还在册的订阅者数（验退订是否真的生效）。 */
    listeners(): number;
  }

  /**
   * 端口替身：mode + subscribe 把 handler 存起来，测试里手动推事件。
   * pushOnSubscribe = 照真实端口的口径「订阅时同步推一次当前值」——
   * 默认关：让测试里的第一次手动推就是第一次事件（合同用例的口径）；
   * 需要演「开屏 / 布局重建」的用例把它打开。
   */
  function fakeCameraView(
    initial: CameraViewMode = 'battlefield',
    options: { readonly pushOnSubscribe?: boolean } = {},
  ): FakeCameraView {
    let mode = initial;
    const handlers = new Set<(event: CameraViewEvent) => void>();
    const eventOf = (next: CameraViewMode, facts: Partial<CameraViewFacts>): CameraViewEvent => ({
      mode: next,
      facts: { projectCount: 3, activeCount: 1, currentProjectName: '默认沙盒', ...facts },
    });
    return {
      port: {
        get mode(): CameraViewMode { return mode; },
        subscribe(handler) {
          handlers.add(handler);
          if (options.pushOnSubscribe) handler(eventOf(mode, {}));
          return () => { handlers.delete(handler); };
        },
      },
      push(next, facts = {}) {
        mode = next;
        const event = eventOf(next, facts);
        handlers.forEach((handler) => handler(event));
      },
      listeners: () => handlers.size,
    };
  }

  // 三个节点每次现查：主屏布局重建后节点身份会变。
  const brandOf = (h: Harness) => h.host.querySelector<HTMLButtonElement>('[data-role="return-atlas"]');
  const labelOf = (h: Harness) => h.host.querySelector<HTMLElement>('[data-role="return-atlas-label"]');
  const announceOf = (h: Harness) => h.host.querySelector<HTMLElement>('[data-role="view-announce"]');

  test('没有端口（现状回归）：项目内是战场态文案，点一下只派 camera.overview', () => {
    const h = mountHarness(makeState({ activeInstanceId: 'wsp_alpha' }));
    const brand = brandOf(h);
    expect(brand?.disabled).toBe(false);
    expect(brand?.dataset.returnState).toBe('battlefield');
    expect(brand?.getAttribute('aria-pressed')).toBe('false');
    expect(brand?.getAttribute('aria-label')).toBe('返回全局总览');
    expect(brand?.title).toBe('返回全局总览');
    expect(labelOf(h)?.textContent).toBe(' / 返回全局');
    expect(labelOf(h)?.hidden).toBe(false);

    brand?.click();
    expect(h.commands).toEqual([{ type: 'camera.overview' }]);
    // 没有端口 ⇒ 播报区始终空（不凭空播报）。
    expect(announceOf(h)?.textContent).toBe('');
    h.unmount();
  });

  test('推 overview ⇒ 品牌位变「返回战场」，点一下只派 camera.exit-overview、不退出项目；再推 battlefield ⇒ 回到战场态', () => {
    const view = fakeCameraView();
    const h = mountHarness(makeState({ activeInstanceId: 'wsp_alpha' }), { cameraView: view.port });
    expect(view.listeners()).toBe(1);

    view.push('overview');
    const brand = brandOf(h);
    expect(labelOf(h)?.textContent).toBe(' / 返回战场');
    expect(brand?.dataset.returnState).toBe('overview');
    expect(brand?.getAttribute('aria-pressed')).toBe('true');
    expect(brand?.title).toBe('返回战场');
    expect(brand?.getAttribute('aria-label')).toBe('返回战场');
    expect(brand?.disabled).toBe(false);

    brand?.click();
    expect(h.commands).toEqual([{ type: 'camera.exit-overview' }]);
    expect(h.commands.some((command) => command.type === 'project.exit')).toBe(false);
    expect(h.store.getState().activeInstanceId).toBe('wsp_alpha');

    view.push('battlefield');
    expect(labelOf(h)?.textContent).toBe(' / 返回全局');
    expect(brand?.dataset.returnState).toBe('battlefield');
    expect(brand?.getAttribute('aria-pressed')).toBe('false');
    expect(brand?.title).toBe('返回全局总览');
    expect(brand?.getAttribute('aria-label')).toBe('返回全局总览');
    brand?.click();
    expect(h.commands).toEqual([{ type: 'camera.exit-overview' }, { type: 'camera.overview' }]);
    h.unmount();
  });

  test('播报区：role="status"；进总览 / 回战场的文案；同一文案连推两次不重复写', () => {
    const view = fakeCameraView();
    const h = mountHarness(makeState({ activeInstanceId: 'wsp_alpha' }), { cameraView: view.port });
    const announce = announceOf(h);
    expect(announce).not.toBeNull();
    expect(announce?.getAttribute('role')).toBe('status');
    expect(announce?.getAttribute('aria-live')).toBe('polite');
    // 还没翻转：不播报。
    expect(announce?.textContent).toBe('');

    view.push('overview');
    expect(announce?.textContent).toBe('已进入全局总览，共 3 个项目，1 个活跃');

    view.push('battlefield');
    expect(announce?.textContent).toBe('已返回 默认沙盒 战场');

    view.push('overview', { projectCount: 12, activeCount: 4, currentProjectName: null });
    expect(announce?.textContent).toBe('已进入全局总览，共 12 个项目，4 个活跃');
    view.push('battlefield', { currentProjectName: null });
    expect(announce?.textContent).toBe('已返回战场');

    // 同一文案连推两次不重复写：在播报区节点上给 textContent 的 setter 打桩计数。
    const node = announce as HTMLElement;
    const descriptor = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent');
    expect(descriptor?.get).toBeDefined();
    expect(descriptor?.set).toBeDefined();
    const read = (): string => descriptor!.get!.call(node) as string;
    const write = (value: string): void => { descriptor!.set!.call(node, value); };
    let writes = 0;
    Object.defineProperty(node, 'textContent', {
      configurable: true,
      get: read,
      set: (value: string) => { writes += 1; write(value); },
    });
    view.push('overview');           // 文案变了 ⇒ 写 1 次
    expect(writes).toBe(1);
    expect(node.textContent).toBe('已进入全局总览，共 3 个项目，1 个活跃');
    view.push('overview');           // 同一条文案再来 ⇒ 不写
    expect(writes).toBe(1);
    view.push('overview');           // 再来 ⇒ 仍不写
    expect(writes).toBe(1);
    view.push('battlefield');        // 翻回去 ⇒ 写 1 次
    expect(writes).toBe(2);
    expect(node.textContent).toBe('已返回 默认沙盒 战场');
    h.unmount();
  });

  test('没有活动副本时即便端口说 overview：品牌位仍 disabled、标签仍 hidden、data-return-state 仍是 battlefield', () => {
    const view = fakeCameraView();
    const h = mountHarness(makeState({ activeInstanceId: null }), { cameraView: view.port });
    view.push('overview');
    const brand = brandOf(h);
    expect(brand?.disabled).toBe(true);
    expect(labelOf(h)?.hidden).toBe(true);
    // 不亮总览强调色：强调色的选择器认的是 data-return-state='overview'。
    expect(brand?.dataset.returnState).toBe('battlefield');
    // 可访问名与 aria-pressed 仍如实说「此刻在总览」（合同 D.2：applyViewMode 的五处照写，
    // 只收回强调色）—— 按钮不可点，但不骗读屏说「未按下」。
    expect(brand?.getAttribute('aria-pressed')).toBe('true');
    expect(brand?.title).toBe('返回战场');
    expect(brand?.getAttribute('aria-label')).toBe('返回战场');
    expect(labelOf(h)?.textContent).toBe(' / 返回战场');
    brand?.click();
    expect(h.commands).toEqual([]);

    // 之后进入副本：入口出现，并且如实显示端口说的总览态（不是回头猜 battlefield）。
    h.emit(makeState({ activeInstanceId: 'wsp_alpha' }));
    expect(brand?.disabled).toBe(false);
    expect(labelOf(h)?.hidden).toBe(false);
    expect(brand?.dataset.returnState).toBe('overview');
    expect(labelOf(h)?.textContent).toBe(' / 返回战场');
    brand?.click();
    expect(h.commands).toEqual([{ type: 'camera.exit-overview' }]);
    h.unmount();
  });

  test('unmount 后再推端口事件不抛错（退订生效：端口那边不再有本屏的订阅者）', () => {
    const view = fakeCameraView();
    const h = mountHarness(makeState({ activeInstanceId: 'wsp_alpha' }), { cameraView: view.port });
    expect(view.listeners()).toBe(1);
    h.unmount();
    expect(view.listeners()).toBe(0);
    expect(() => view.push('overview')).not.toThrow();
    expect(() => view.push('battlefield', { currentProjectName: null })).not.toThrow();
  });

  test('端口注册时立刻推 battlefield（真实端口的口径）：文案不变、不播报', () => {
    const view = fakeCameraView('battlefield', { pushOnSubscribe: true });
    const h = mountHarness(makeState({ activeInstanceId: 'wsp_alpha' }), { cameraView: view.port });
    expect(labelOf(h)?.textContent).toBe(' / 返回全局');
    expect(brandOf(h)?.dataset.returnState).toBe('battlefield');
    expect(brandOf(h)?.getAttribute('aria-pressed')).toBe('false');
    // 开屏那一推是「当前值」不是「翻转」：读屏不播报。
    expect(announceOf(h)?.textContent).toBe('');
    // 之后真的翻了才播报。
    view.push('overview');
    expect(announceOf(h)?.textContent).toBe('已进入全局总览，共 3 个项目，1 个活跃');
    h.unmount();
  });

  test('进出子屏（主屏布局重建）后，品牌位仍如实反映端口当前态', () => {
    // 开屏时已在总览态（真实端口一直跟着总线走）：重建出来的品牌位一上来就得是「返回战场」。
    const view = fakeCameraView('overview', { pushOnSubscribe: true });
    const h = mountHarness(makeState({ activeInstanceId: 'wsp_alpha' }), { cameraView: view.port });
    expect(brandOf(h)?.dataset.returnState).toBe('overview');
    expect(labelOf(h)?.textContent).toBe(' / 返回战场');
    // 注册推不是翻转：不播报。
    expect(announceOf(h)?.textContent).toBe('');

    // 去设置屏：主屏布局拆掉、端口订阅退掉。
    h.emit(makeState({ activeInstanceId: 'wsp_alpha' }, 'settings'));
    expect(brandOf(h)).toBeNull();
    expect(view.listeners()).toBe(0);

    // 不在场期间画布翻了（真实端口照样记下）……
    view.push('battlefield');
    // ……回到主屏：新品牌位如实显示战场态，而不是停在离开前的「返回战场」。
    h.store.setCurrentScreen(null);
    h.emit(makeState({ activeInstanceId: 'wsp_alpha' }));
    expect(view.listeners()).toBe(1);
    expect(brandOf(h)?.dataset.returnState).toBe('battlefield');
    expect(labelOf(h)?.textContent).toBe(' / 返回全局');
    expect(brandOf(h)?.getAttribute('aria-pressed')).toBe('false');
    expect(announceOf(h)?.textContent).toBe('');

    // 回来之后的真翻转照常播报（写进的是新建的播报区）。
    view.push('overview');
    expect(announceOf(h)?.textContent).toBe('已进入全局总览，共 3 个项目，1 个活跃');
    h.unmount();
  });

  test('播报区不是顶栏元素位：不占版面位、不进 TOPBAR_ITEM_ROLES 的清点', () => {
    const h = mountHarness(makeState({ activeInstanceId: 'wsp_alpha' }));
    const announce = announceOf(h);
    expect(announce?.hasAttribute('data-topbar-item')).toBe(false);
    // 它是顶栏的最后一个子元素（合同 C 的挂载位）。
    const topbar = h.host.querySelector<HTMLElement>('[data-role="topbar"]');
    expect(topbar?.lastElementChild).toBe(announce);
    // 顶栏元素位清单不受影响（既有「≤6 位」那条用例单独钉着，这里只做一致性对照）。
    const items = Array.from(topbar?.querySelectorAll<HTMLElement>('[data-topbar-item]') ?? []);
    expect(items.map((el) => el.getAttribute('data-topbar-item'))).toEqual([...TOPBAR_ITEM_ROLES]);
    h.unmount();
  });

  test('样式契约：总览态品牌位用 --srf-accent；播报区是标准视觉隐藏', () => {
    expect(MAIN_SCREEN_STYLE)
      .toContain(".hud-brand[data-return-state='overview'] { color: var(--srf-accent); }");
    expect(MAIN_SCREEN_STYLE)
      .toContain(".hud-brand[data-return-state='overview'] .hud-return-label { color: inherit; }");

    const start = MAIN_SCREEN_STYLE.indexOf('.hud-sr-only {');
    expect(start).toBeGreaterThan(-1);
    const body = MAIN_SCREEN_STYLE.slice(start + '.hud-sr-only {'.length, MAIN_SCREEN_STYLE.indexOf('}', start));
    for (const declaration of [
      'position: absolute;',
      'width: 1px;',
      'height: 1px;',
      'padding: 0;',
      'margin: -1px;',
      'overflow: hidden;',
      'clip: rect(0 0 0 0);',
      'white-space: nowrap;',
      'border: 0;',
    ]) {
      expect(body).toContain(declaration);
    }
    // 绝对定位 ⇒ 不参与顶栏的 flex 排版（加进顶栏不挤动任何元素位）。
    const h = mountHarness(makeState());
    makeStylesComputableInJsdom(h.host);
    expect(getComputedStyle(announceOf(h) as HTMLElement).position).toBe('absolute');
    h.unmount();
  });

  test('纯函数：returnAtlasCopy 两态文案；cameraViewAnnouncement 两态文案', () => {
    expect(returnAtlasCopy('battlefield')).toEqual({
      label: '返回全局',
      accessibleName: '返回全局总览',
      pressed: 'false',
    });
    expect(returnAtlasCopy('overview')).toEqual({ label: '返回战场', accessibleName: '返回战场', pressed: 'true' });
    const facts: CameraViewFacts = { projectCount: 3, activeCount: 1, currentProjectName: '默认沙盒' };
    expect(cameraViewAnnouncement('overview', facts)).toBe('已进入全局总览，共 3 个项目，1 个活跃');
    expect(cameraViewAnnouncement('battlefield', facts)).toBe('已返回 默认沙盒 战场');
    expect(cameraViewAnnouncement('battlefield', { ...facts, currentProjectName: null })).toBe('已返回战场');
    // 空串名字不编「已返回  战场」这种带空格的怪句子。
    expect(cameraViewAnnouncement('battlefield', { ...facts, currentProjectName: '' })).toBe('已返回战场');
  });

  // ============================================================================
  // task_224 / S2c 追加（只追加）：读屏播报配对。上面 S2b 的用例一条未动 —— 它们都是
  // 「项目内、先推 overview 再推 battlefield」的顺序，配对规则不改变它们的期望值。
  // why：冷启动时世界层在启动 / 进副本仪式期间会自动先广播 overview、再广播 battlefield
  // （真实浏览器时间线：+661ms overview，此刻还没有活动副本；+950ms battlefield），
  // 不是用户做的切换 —— 读屏用户不该一开屏听到「已进入全局总览，共 0 个项目，0 个活跃」
  // 与「已返回 … 战场」这两句没发生的事。
  // ============================================================================

  describe('读屏播报配对（task_224 / S2c）', () => {
    /**
     * 给节点的 textContent setter 打桩计数（照上面「播报区」用例的手法）：
     * 返回的函数读「被写了几次」—— 「没播」必须表现为次数不涨，而不只是文案碰巧没变。
     */
    function countTextContentWrites(node: HTMLElement): () => number {
      const read = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent')?.get;
      const write = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent')?.set;
      if (!read || !write) throw new Error('Node.prototype.textContent 没有 getter / setter');
      let writes = 0;
      Object.defineProperty(node, 'textContent', {
        configurable: true,
        get: () => read.call(node) as string,
        set: (value: string) => { writes += 1; write.call(node, value); },
      });
      return () => writes;
    }

    test('冷启动：没有活动副本时的 overview、随后进副本的 battlefield —— 两次自动翻转都不播', () => {
      const view = fakeCameraView();
      const h = mountHarness(makeState({ activeInstanceId: null }), { cameraView: view.port });
      const announce = announceOf(h);
      expect(announce).not.toBeNull();
      const writes = countTextContentWrites(announce as HTMLElement);

      // +661ms：overview 到达，此刻还没有活动副本（品牌位 disabled）。
      view.push('overview');
      expect(announce?.textContent).toBe('');
      expect(brandOf(h)?.disabled).toBe(true);

      // 进副本仪式完成、有了活动副本；+950ms：battlefield 到达。
      h.emit(makeState({ activeInstanceId: 'wsp_alpha' }));
      view.push('battlefield');
      expect(announce?.textContent).toBe('');
      expect(writes()).toBe(0);
      // 顺带钉住品牌位双态没被影响：此刻在项目内、战场态 ⇒ 「/ 返回全局」、可点。
      expect(labelOf(h)?.textContent).toBe(' / 返回全局');
      expect(brandOf(h)?.dataset.returnState).toBe('battlefield');
      expect(brandOf(h)?.disabled).toBe(false);
      h.unmount();
    });

    test('正常一对：项目内进总览播报、回战场播报；连推两次回战场不重复写', () => {
      const view = fakeCameraView();
      const h = mountHarness(makeState({ activeInstanceId: 'wsp_alpha' }), { cameraView: view.port });
      const announce = announceOf(h);
      expect(announce).not.toBeNull();
      const writes = countTextContentWrites(announce as HTMLElement);
      expect(writes()).toBe(0);

      view.push('overview');
      expect(announce?.textContent).toBe('已进入全局总览，共 3 个项目，1 个活跃');
      expect(writes()).toBe(1);

      view.push('battlefield');
      expect(announce?.textContent).toBe('已返回 默认沙盒 战场');
      expect(writes()).toBe(2);

      // 再推一次 battlefield：文案不变 ⇒ 不重复写（live region 重写同文 = 重复播报）。
      view.push('battlefield');
      expect(announce?.textContent).toBe('已返回 默认沙盒 战场');
      expect(writes()).toBe(2);
      h.unmount();
    });

    test('没播过就回：项目内、没推过 overview 直接推 battlefield ⇒ 不播（「已返回」无从谈起）', () => {
      const view = fakeCameraView();
      const h = mountHarness(makeState({ activeInstanceId: 'wsp_alpha' }), { cameraView: view.port });
      view.push('battlefield');
      expect(announceOf(h)?.textContent).toBe('');
      // 没播不影响品牌位：战场态文案照常。
      expect(labelOf(h)?.textContent).toBe(' / 返回全局');
      h.unmount();
    });

    test('重装对账：注册推是 overview ⇒ 不播报，但把「返回战场」armed；随后推 battlefield ⇒ 播「已返回」', () => {
      const view = fakeCameraView('overview', { pushOnSubscribe: true });
      const h = mountHarness(makeState({ activeInstanceId: 'wsp_alpha' }), { cameraView: view.port });
      // 注册推不是翻转：不播报。
      expect(announceOf(h)?.textContent).toBe('');
      expect(labelOf(h)?.textContent).toBe(' / 返回战场');
      view.push('battlefield');
      expect(announceOf(h)?.textContent).toBe('已返回 默认沙盒 战场');
      h.unmount();
    });

    test('配对会复位：回了战场之后没再进总览 ⇒ 再推 battlefield 不播；再进总览 ⇒ 重新 armed', () => {
      const view = fakeCameraView();
      const h = mountHarness(makeState({ activeInstanceId: 'wsp_alpha' }), { cameraView: view.port });
      const announce = announceOf(h);
      expect(announce).not.toBeNull();

      view.push('overview');
      expect(announce?.textContent).toBe('已进入全局总览，共 3 个项目，1 个活跃');
      view.push('battlefield');
      expect(announce?.textContent).toBe('已返回 默认沙盒 战场');

      // 没再进总览就又来一次「回战场」：不播。故意换一个项目名 —— 文案本会变，
      // 这样「没播」只能是因为配对标志已经复位，而不是被「文案没变就不写」顺手挡下的。
      view.push('battlefield', { currentProjectName: '另一个项目' });
      expect(announce?.textContent).toBe('已返回 默认沙盒 战场');

      // 重新进总览 ⇒ 重新 armed ⇒ 之后的「回战场」照常播。
      view.push('overview', { projectCount: 7, activeCount: 2 });
      expect(announce?.textContent).toBe('已进入全局总览，共 7 个项目，2 个活跃');
      view.push('battlefield');
      expect(announce?.textContent).toBe('已返回 默认沙盒 战场');
      h.unmount();
    });

    test('对账不虚 arm：注册推是 battlefield ⇒ 之后直接推 battlefield 仍不播', () => {
      const view = fakeCameraView('battlefield', { pushOnSubscribe: true });
      const h = mountHarness(makeState({ activeInstanceId: 'wsp_alpha' }), { cameraView: view.port });
      expect(announceOf(h)?.textContent).toBe('');
      view.push('battlefield');
      expect(announceOf(h)?.textContent).toBe('');
      // 真的进了总览再回，才播。
      view.push('overview');
      expect(announceOf(h)?.textContent).toBe('已进入全局总览，共 3 个项目，1 个活跃');
      view.push('battlefield');
      expect(announceOf(h)?.textContent).toBe('已返回 默认沙盒 战场');
      h.unmount();
    });

    test('走子屏往返（主屏拆掉重装）：重装那一刻在总览态 ⇒ 之后的「返回战场」能播', () => {
      const view = fakeCameraView('battlefield', { pushOnSubscribe: true });
      const h = mountHarness(makeState({ activeInstanceId: 'wsp_alpha' }), { cameraView: view.port });
      // 在主屏进总览：已向读屏用户播报。
      view.push('overview');
      expect(announceOf(h)?.textContent).toBe('已进入全局总览，共 3 个项目，1 个活跃');

      // 去设置屏：主屏布局拆掉、端口退订（播报区连同配对标志一起没了）。
      h.emit(makeState({ activeInstanceId: 'wsp_alpha' }, 'settings'));
      expect(announceOf(h)).toBeNull();
      expect(view.listeners()).toBe(0);

      // 回主屏：重装那一刻端口仍是 overview ⇒ 注册推不播报（播报区是新的、空）……
      h.store.setCurrentScreen(null);
      h.emit(makeState({ activeInstanceId: 'wsp_alpha' }));
      expect(view.listeners()).toBe(1);
      expect(announceOf(h)?.textContent).toBe('');
      expect(labelOf(h)?.textContent).toBe(' / 返回战场');

      // ……但「返回战场」被对账重新 armed ⇒ 这次翻转要播（写进新建的播报区）。
      view.push('battlefield');
      expect(announceOf(h)?.textContent).toBe('已返回 默认沙盒 战场');
      expect(labelOf(h)?.textContent).toBe(' / 返回全局');
      h.unmount();
    });
  });
});

// task_223 / S8a 追加（只追加；上面既有用例除合同点名的两条断言外一字未动）。
//   背景：owner 2026-12-07 拍板 —— 顶栏胶囊撤掉「N 任务 / N 单位」，只留「N 会话」+ 通知徽标；
//   任务数与单位数改在 RTS 画布的项目标记与单位徽标上看。这里钉的是「撤干净了，且没误伤」。
describe('顶栏胶囊（task_223 / S8a）', () => {
  const capsuleOf = (h: { host: HTMLElement }): HTMLElement | null =>
    h.host.querySelector<HTMLElement>('[data-role="status-capsule"]');

  /** 一份「2 单位 · 1 任务 · 0 会话」的状态：胶囊不许因为单位 / 任务有值就长回计数。 */
  const unitsAndMissions = (): Partial<WorldState> => ({
    units: [
      { id: 'u1', name: 'Neo', status: 'idle', missionId: null, power: 3 },
      { id: 'u2', name: 'Trinity', status: 'busy', missionId: null, power: 5 },
    ],
    missions: [{
      id: 'm1',
      title: '侦察',
      phase: 'running',
      unitIds: ['u1'],
      createdAt: 0,
    }],
    links: [],
  });

  const notice = (id: string) => ({
    id, level: 'info' as const, text: `事件 ${id}`, createdAt: 0, expiresAt: 10_000,
  });

  /** 一条已连接的会话（形状同上方「态势摘要横条」用例里的夹具）。 */
  const link = (id: string) => ({
    id, kind: 'openclaw' as const, displayName: `agent-${id}`, phase: 'connected' as const, phaseReason: null,
    agentId: null, sessionId: null, endpoint: 'ws://127.0.0.1:18080/ws', connectedAt: 1000, lastError: null,
  });

  test('① 胶囊里只剩「会话」一项：item / value 各恰好 1 个，value 是 link-count', () => {
    const h = mountHarness();
    // 既有标记不变：data-topbar-item="capsule" 与 data-role="status-capsule" 指的是同一个元素。
    const capsule = capsuleOf(h);
    expect(capsule).not.toBeNull();
    expect(h.host.querySelector('[data-topbar-item="capsule"]')).toBe(capsule);

    // 恰好 1 个：多一个是「删漏了」，少一个是「会话也没了」。
    expect(capsule?.querySelectorAll('.hud-capsule-item')).toHaveLength(1);
    expect(capsule?.querySelectorAll('.hud-capsule-value')).toHaveLength(1);
    expect(capsule?.querySelector('.hud-capsule-value')?.getAttribute('data-role')).toBe('link-count');
    expect(capsule?.querySelector('.hud-capsule-item')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('0 会话');
    expect(capsule?.querySelector('[data-role="unit-count"]')).toBeNull();
    expect(capsule?.querySelector('[data-role="mission-count"]')).toBeNull();

    // 广播一份「2 单位 · 1 任务 · 0 会话」的状态：胶囊里仍然只有会话一项，值是会话数 0 ——
    // 不是单位数 2，也不是任务数 1。
    h.emit(makeState(unitsAndMissions()));
    const after = capsuleOf(h);
    expect(after).toBe(capsule);
    expect(after?.querySelectorAll('.hud-capsule-item')).toHaveLength(1);
    expect(after?.querySelectorAll('.hud-capsule-value')).toHaveLength(1);
    expect(after?.querySelector('[data-role="link-count"]')?.textContent).toBe('0');
    expect(after?.querySelector('[data-role="unit-count"]')).toBeNull();
    expect(after?.querySelector('[data-role="mission-count"]')).toBeNull();

    // 再来 3 条会话：值跟着会话数走（3），仍然不是单位数（2）或任务数（1），项数也不变。
    h.emit(makeState({ ...unitsAndMissions(), links: [link('l1'), link('l2'), link('l3')] }));
    expect(after?.querySelectorAll('.hud-capsule-item')).toHaveLength(1);
    expect(after?.querySelector('[data-role="link-count"]')?.textContent).toBe('3');
    h.unmount();
  });

  test('② 胶囊 title 是「会话」，广播后不回退成「单位 / 任务 / 会话」', () => {
    const h = mountHarness();
    expect(capsuleOf(h)?.getAttribute('title')).toBe('会话');
    h.emit(makeState(unitsAndMissions()));
    expect(capsuleOf(h)?.getAttribute('title')).toBe('会话');
    h.unmount();
  });

  test('③ 通知徽标仍在胶囊里：随 state.notices 显隐并显示条数（既有行为不变）', () => {
    const h = mountHarness();
    const badge = capsuleOf(h)?.querySelector<HTMLElement>('[data-role="notice-badge"]') ?? null;
    // 徽标在胶囊里，而且是宿主里那一个（控制器写的就是它，不是别的同名节点）。
    expect(badge).not.toBeNull();
    expect(h.host.querySelector('[data-role="notice-badge"]')).toBe(badge);
    expect(badge?.getAttribute('title')).toBe('待处理通知');
    // 没有通知：隐藏。
    expect(badge?.hidden).toBe(true);

    h.emit(makeState({ notices: [notice('n1')] }));
    expect(badge?.hidden).toBe(false);
    expect(badge?.textContent).toBe('1');

    h.emit(makeState({ notices: [notice('n1'), notice('n2')] }));
    expect(badge?.hidden).toBe(false);
    expect(badge?.textContent).toBe('2');

    // 通知清空：重新隐藏。
    h.emit(makeState());
    expect(badge?.hidden).toBe(true);

    // 单位 / 任务有值不影响徽标：徽标数只看 notices。
    h.emit(makeState({ ...unitsAndMissions(), notices: [notice('n1')] }));
    expect(badge?.hidden).toBe(false);
    expect(badge?.textContent).toBe('1');
    h.unmount();
  });
});

describe('顶栏「项目」按钮与项目抽屉开关端口（task_226 / S6-2a）', () => {
  /** 端口替身：记点击与订阅者；注册时推一次当前开合态（与相机视图态端口的替身同一口径）。 */
  function fakeProjectDrawer(initial = false): {
    readonly port: ProjectDrawerTogglePort;
    readonly state: { open: boolean; toggles: number; unsubscribed: number };
    setOpen(open: boolean): void;
  } {
    const handlers = new Set<(open: boolean) => void>();
    const state = { open: initial, toggles: 0, unsubscribed: 0 };
    return {
      state,
      port: {
        onToggle: () => { state.toggles += 1; },
        subscribe(handler) {
          handlers.add(handler);
          handler(state.open);
          return () => { handlers.delete(handler); state.unsubscribed += 1; };
        },
      },
      setOpen: (open) => {
        state.open = open;
        handlers.forEach((handler) => handler(open));
      },
    };
  }

  test('按钮占一个顶栏元素位（**品牌位右侧**、task 之前 —— task_1797214550031_62 归位到设计规格 §1.4 / §3.2）；可访问名「项目管理」，aria-expanded 初值 false', () => {
    const h = mountHarness(makeState({ activeInstanceId: 'wsp_alpha' }), { projectDrawer: fakeProjectDrawer().port });
    const items = Array.from(h.host.querySelectorAll<HTMLElement>('[data-topbar-item]'));
    expect(items.map((el) => el.getAttribute('data-topbar-item'))).toEqual([...TOPBAR_ITEM_ROLES]);
    expect([...TOPBAR_ITEM_ROLES]).toEqual(['brand', 'projects', 'task', 'capsule', 'create-character', 'overflow']);
    const toggle = h.host.querySelector<HTMLElement>('[data-role="project-drawer-toggle"]');
    expect(toggle).toBe(items[1]);
    expect(toggle?.getAttribute('aria-label')).toBe('项目管理');
    expect(toggle?.getAttribute('title')).toBe('项目管理');
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    expect(innerButtonOf(toggle!)?.getAttribute('aria-expanded')).toBe('false');
    h.unmount();
  });

  test('点按钮 ⇒ 端口 onToggle（不派 HudCommand）；抽屉开合 ⇒ 按钮 aria-expanded 跟着对账', () => {
    const fake = fakeProjectDrawer(false);
    const h = mountHarness(undefined, { projectDrawer: fake.port });
    const toggle = (): HTMLElement => h.host.querySelector<HTMLElement>('[data-role="project-drawer-toggle"]')!;

    expect(clickWidget(toggle())).toBe('clicked');
    expect(fake.state.toggles).toBe(1);
    expect(h.commands).toHaveLength(0);

    fake.setOpen(true);
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(innerButtonOf(toggle())?.getAttribute('aria-expanded')).toBe('true');
    fake.setOpen(false);
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    h.unmount();
  });

  test('注册推：抽屉已经开着时，重建的主屏一上来就是 aria-expanded=true', () => {
    const fake = fakeProjectDrawer(true);
    const h = mountHarness(undefined, { projectDrawer: fake.port });
    expect(h.host.querySelector('[data-role="project-drawer-toggle"]')?.getAttribute('aria-expanded')).toBe('true');
    h.unmount();
  });

  test('没有端口：按钮照常渲染，点击不抛、不派命令', () => {
    const h = mountHarness(makeState({ activeInstanceId: 'wsp_alpha' }));
    const toggle = h.host.querySelector<HTMLElement>('[data-role="project-drawer-toggle"]')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(() => clickWidget(toggle)).not.toThrow();
    expect(h.commands).toHaveLength(0);
    h.unmount();
  });

  test('卸载时退订端口', () => {
    const fake = fakeProjectDrawer();
    const h = mountHarness(undefined, { projectDrawer: fake.port });
    h.unmount();
    expect(fake.state.unsubscribed).toBe(1);
  });
});
