/**
 * 单测（@since task_237）：**world-sync 状态条必须让故障可见**。
 *
 * 事故（owner 实机）：连续刷新数次后 RTS 画布空、角色消失、小地图也空 ——
 *   而界面**毫无提示**：战场空态层还端着「战场待命中」的脸（把「客户端没拿到世界」
 *   说成了「战场确实是空的」）。
 *
 * 本测锁三件事：
 *   ① 「尚未收到可信快照」⇒ 状态条可见且说清「还没收到快照」；
 *   ② 「断线重连中」⇒ 状态条可见且说清「正在重连、画布是最后一份快照」；
 *   ③ 「可信」⇒ 状态条收起（真实空世界由既有的战场空态层承担 —— 那是正常空态，不是故障）；
 *   ④ service 明确报错（状态面未附着）⇒ 状态条说「服务不可用」，不是「等一等」。
 *
 * 依赖：真实 main-screen + 真实 controls + 真实样式（jsdom）；只有 adapter 与
 *   world-sync 端口是替身（端口契约在 hud/screens/main-screen-view.ts —— 本测即它的验收）。
 *
 * @jest-environment jsdom
 */

import { createStore } from '../../core/store';
import type { HudCommand, WorldState } from '../../core/types';
import { createHudBusAdapter, type HudBusAdapter } from '../bridge/bus-adapter';
import type { GatewayConnectionState, GatewayLinkPort } from '../bridge/gateway-link-port';
import { reservedBannerHeightPx } from '../screens/main-screen-controls';
import { createMainScreen, type MainScreenOptions } from '../screens/main-screen';
import {
  GATEWAY_BANNER_HEIGHT_FALLBACK_PX,
  MAIN_SCREEN_STYLE,
} from '../screens/main-screen-style';
import type { WorldSyncStatus, WorldSyncStatusPort } from '../screens/main-screen-view';
import type { ThemeController, ThemeId } from '../theme/theme-controller';

/** 主题控制器桩：不实际落皮肤（本测只关心状态条）。 */
function stubThemeController(): ThemeController {
  return {
    apply: (_id: ThemeId) => undefined,
    get current(): ThemeId | null { return null; },
    subscribe: () => () => undefined,
  };
}

/** 一份最小世界态（本测不关心业务字段）。 */
function makeState(): WorldState {
  return {
    units: [],
    missions: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [],
    notices: [],
    links: [],
    messages: [],
  } as unknown as WorldState;
}

/** world-sync 端口替身（可推状态）。 */
function fakeWorldSync(initial: WorldSyncStatus): {
  readonly port: WorldSyncStatusPort;
  set(next: WorldSyncStatus): void;
} {
  let state = initial;
  const handlers = new Set<(status: WorldSyncStatus) => void>();
  return {
    port: {
      get status() { return state; },
      subscribe(handler) {
        handlers.add(handler);
        handler(state);
        return () => { handlers.delete(handler); };
      },
    },
    set(next) {
      state = next;
      handlers.forEach((handler) => handler(next));
    },
  };
}

/** 网关连通性端口替身（可推状态）—— 与横幅读的是同一份真相（task_127）。 */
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

interface Harness {
  readonly host: HTMLElement;
  readonly strip: HTMLElement | null;
  /** 让位量（px）：横幅亮出时状态条要下移的那条带（0 = 横幅没亮）。 */
  bandPx(): number;
  unmount(): void;
}

/**
 * 取一段 CSS 里某个选择器的**声明块**（花括号里的内容）。
 *
 * why 要按块取而不是整段 `toContain`：整段匹配会把后面别的规则 / 工具类
 *   （TRUNCATE_CSS 的 min-width:0 等）算进同一条断言里 ⇒ 断言会「误通过」，
 *   钉不住真实契约。取到自己的 '}' 为止才是这条规则本身。
 */
function cssBlock(css: string, selector: string): string {
  const at = css.indexOf(selector);
  expect(at).toBeGreaterThan(-1);
  const open = css.indexOf('{', at);
  const close = css.indexOf('}', open);
  expect(close).toBeGreaterThan(open);
  return css.slice(open + 1, close);
}

function mountHarness(options: MainScreenOptions = {}): Harness {
  const commands: HudCommand[] = [];
  const store = createStore(makeState());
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
  store.patch(makeState());

  const root = host.querySelector<HTMLElement>('.hud-root');
  return {
    host,
    strip: host.querySelector<HTMLElement>('[data-role="worldsync-strip"]'),
    bandPx: () => Number.parseFloat(root?.style.getPropertyValue('--hud-banner-h') ?? '0') || 0,
    unmount: () => {
      unmountScreen();
      host.remove();
    },
  };
}

describe('world-sync 状态条（task_237）', () => {
  test('尚未收到可信快照：状态条可见，且说清「还没收到快照」', () => {
    const link = fakeWorldSync('connecting');
    const h = mountHarness({ worldSync: link.port });

    expect(h.strip).not.toBeNull();
    expect(h.strip?.hidden).toBe(false);
    expect(h.strip?.textContent).toContain('正在连接战场服务');
    expect(h.strip?.textContent).toContain('还没收到第一份战场快照');
    expect(h.strip?.getAttribute('data-status')).toBe('connecting');

    h.unmount();
  });

  test('断线重连中：状态条可见，且说清「画布暂时是最后一份快照」', () => {
    const link = fakeWorldSync('live');
    const h = mountHarness({ worldSync: link.port });

    // 可信时状态条收起（真相就在画布上）。
    expect(h.strip?.hidden).toBe(true);

    link.set('stale');
    expect(h.strip?.hidden).toBe(false);
    expect(h.strip?.textContent).toContain('战场连接已断开');
    expect(h.strip?.textContent).toContain('正在重连');
    expect(h.strip?.getAttribute('data-status')).toBe('stale');

    h.unmount();
  });

  test('service 明确报错：状态条说「服务不可用」（不是「等一等」）', () => {
    const link = fakeWorldSync('connecting');
    const h = mountHarness({ worldSync: link.port });

    link.set('unavailable');
    expect(h.strip?.hidden).toBe(false);
    expect(h.strip?.textContent).toContain('战场服务不可用');
    expect(h.strip?.getAttribute('data-status')).toBe('unavailable');

    h.unmount();
  });

  test('恢复可信：状态条收起（真实空世界由战场空态层承担，不是故障）', () => {
    const link = fakeWorldSync('stale');
    const h = mountHarness({ worldSync: link.port });
    expect(h.strip?.hidden).toBe(false);

    link.set('live');
    expect(h.strip?.hidden).toBe(true);

    h.unmount();
  });

  test('本地直连模式（无 world-sync 端口）：状态条不出现（不制造噪音）', () => {
    const h = mountHarness();
    expect(h.strip?.hidden).toBe(true);
    h.unmount();
  });

  test('卸载主屏时状态条的订阅一并退订（资源必须可清理）', () => {
    const link = fakeWorldSync('connecting');
    const h = mountHarness({ worldSync: link.port });
    expect(h.strip?.hidden).toBe(false);

    h.unmount();
    // 卸载后再推状态不应抛错（订阅已退订）。
    expect(() => link.set('live')).not.toThrow();
    expect(h.host.querySelector('[data-role="worldsync-strip"]')).toBeNull();
  });

  // ── R2（task_237 带差异返修）：与网关横幅的**组合态** ──────────────────
  // 父会话复核：R1 的状态条与既有 gateway 横幅都在顶栏正下方居中 ⇒ 同位叠字
  //   （状态条穿过横幅文字与「重试」按钮）。这里钉住「两条提示同时存在」的布局契约。

  test('组合态：网关横幅亮出 ⇒ 状态条让位一条（两条顶中提示不同位）', () => {
    const gateway = fakeGateway('online');
    const worldSync = fakeWorldSync('stale');
    const h = mountHarness({ gateway: gateway.port, worldSync: worldSync.port });

    // 网关在线 ⇒ 横幅收起 ⇒ 状态条不讓位（R1 的版面不动）。
    expect(h.strip?.getAttribute('data-banner')).toBe('off');
    expect(h.bandPx()).toBe(0);

    // 网关降级 ⇒ 横幅亮出 ⇒ 状态条让位「横幅占的那条带」。
    gateway.set('degraded');
    expect(h.strip?.getAttribute('data-banner')).toBe('on');
    expect(h.bandPx()).toBeGreaterThan(0);

    // 两条提示**同时**在场且各自可读：横幅的文案/重试钮是横幅自己的事，
    //   状态条这边文案完整、没被收起。
    expect(h.strip?.hidden).toBe(false);
    expect(h.strip?.textContent).toContain('战场连接已断开');
    expect(h.strip?.textContent).toContain('正在重连');

    // 离线态同理（横幅换文案，让位量不变）。
    gateway.set('offline');
    expect(h.strip?.getAttribute('data-banner')).toBe('on');
    expect(h.bandPx()).toBeGreaterThan(0);

    // 恢复在线 ⇒ 让位量收回（状态条回到顶栏正下方）。
    gateway.set('online');
    expect(h.strip?.getAttribute('data-banner')).toBe('off');
    expect(h.bandPx()).toBe(0);

    h.unmount();
  });

  test('组合态：横幅亮出但 world-sync 可信 ⇒ 状态条仍收起，让位量照旧', () => {
    const gateway = fakeGateway('offline');
    const worldSync = fakeWorldSync('live');
    const h = mountHarness({ gateway: gateway.port, worldSync: worldSync.port });

    expect(h.strip?.hidden).toBe(true);   // R1 语义：可信时状态条收起
    expect(h.bandPx()).toBeGreaterThan(0); // 但横幅占的那条带照样让出来

    h.unmount();
  });

  test('让位决策是纯函数：实测优先，量不到用 token 口径的保底值', () => {
    // 横幅不亮 ⇒ 不让位。
    expect(reservedBannerHeightPx(false, 30)).toBe(0);
    // 实测得到 ⇒ 按实测（横幅真长什么样就怎么让位）。
    expect(reservedBannerHeightPx(true, 30)).toBe(30);
    // 量不到 ⇒ token 口径的保底值（不让状态条回到横幅的坐标上）。
    expect(reservedBannerHeightPx(true, 0)).toBe(GATEWAY_BANNER_HEIGHT_FALLBACK_PX);
    expect(GATEWAY_BANNER_HEIGHT_FALLBACK_PX).toBeGreaterThan(0);
  });

  test('样式契约：状态条顶位走让位变量，不是写死的第二个 top 像素值', () => {
    // 组合态规则存在，且读的是 --hud-banner-h（横幅实高的让位量）。
    expect(MAIN_SCREEN_STYLE).toContain('.hud-worldsync-strip[data-banner="on"]');
    const combined = MAIN_SCREEN_STYLE.slice(
      MAIN_SCREEN_STYLE.indexOf('.hud-worldsync-strip[data-banner="on"]'),
    );
    expect(combined).toContain('var(--hud-banner-h');
    // 两条规则里的 top 声明里**不许**出现裸 px（写死的第二个 top 值就是这么来的）。
    // var(...) 的兜底值不算 —— 那是变量自己的默认值，不是写死的版面。
    const barePx = (decl: string): string => decl.replace(/var\([^)]*\)/g, '');
    const stripBlock = MAIN_SCREEN_STYLE.slice(
      MAIN_SCREEN_STYLE.indexOf('.hud-worldsync-strip {'),
      MAIN_SCREEN_STYLE.indexOf('.hud-worldsync-strip[data-banner="on"]'),
    );
    const tops = [...stripBlock.matchAll(/top:\s*([^;]+);/g)].map((m) => m[1]);
    expect(tops.length).toBeGreaterThan(0);
    for (const top of tops) {
      expect(barePx(top)).not.toMatch(/\d+px/);
      expect(top).toContain('var(--hud-topbar-h)');
      expect(top).toContain('var(--srf-mode-strip-h');
    }
    const combinedTop = combined.match(/top:\s*([^;]+);/)?.[1] ?? '';
    expect(combinedTop).not.toBe('');
    expect(barePx(combinedTop)).not.toMatch(/\d+px/);
    expect(combinedTop).toContain('var(--hud-banner-h');
  });

  // ── R4（task_237 窄屏带差异返修）：窄屏下两条提示必须**都在首屏** ─────────
  // 父会话 R3 真看图（640×900）：R2 把状态条退成文档流的**末尾** ⇒ 首屏只剩网关横幅，
  //   状态条被排到可视区之外（DOM 上 hidden=false，但用户看不见）⇒ 异常提示等于没有。
  //   R4 改**挂载位**：状态条挂到顶栏正下方（真实流的顶部），窄屏时它就在首屏。

  test('R4 挂载位：状态条紧跟顶栏（窄屏真实流的顶部），不是流的末尾', () => {
    const link = fakeWorldSync('stale');
    const h = mountHarness({ worldSync: link.port });
    const root = h.host.querySelector<HTMLElement>('.hud-root');
    const topbar = root?.querySelector<HTMLElement>('[data-role="topbar"]');
    const strip = h.strip;

    expect(root).not.toBeNull();
    expect(topbar).not.toBeNull();
    expect(strip).not.toBeNull();

    // 真实 DOM 顺序（不是字符串断言）：状态条 = 顶栏的**下一块** ⇒ 窄屏（顶栏与状态条
    //   都退成文档流里的块）时它就在流的顶部，首屏可见。
    const kids = Array.from(root?.children ?? []);
    expect(kids.indexOf(strip as Element)).toBe(kids.indexOf(topbar as Element) + 1);

    // 关键回归点：不再挂在流末尾（R2/R3 窄屏首屏看不到它的根因）。
    expect(root?.lastElementChild).not.toBe(strip);
    // 状态条仍夹在左栏 / 底栏**之前**（窄屏流的顶部，不是中段也不是末尾）。
    const railLeft = root?.querySelector('[data-role="agent-panel"]')?.closest('.hud-rail-left');
    expect(kids.indexOf(strip as Element)).toBeLessThan(kids.indexOf(railLeft as Element));

    h.unmount();
  });

  test('R4 窄屏 CSS 契约：状态条在流里但**宽度有界**，让位量走 --hud-banner-h', () => {
    const narrowStart = MAIN_SCREEN_STYLE.indexOf('@container (max-width: 700px)');
    expect(narrowStart).toBeGreaterThan(-1);
    const narrowCss = MAIN_SCREEN_STYLE.slice(narrowStart);

    // ① 窄屏下状态条**留在真实流里**（顶栏之后的一块）—— 顶位由流决定，
    //    不再依赖「顶栏实高 = --hud-topbar-h」这个窄屏不成立的假设（窄屏顶栏会换行）。
    const stripRule = cssBlock(narrowCss, '.hud-worldsync-strip {');
    expect(stripRule).toMatch(/position:\s*static/);

    // ② 长文案在窄屏内**有界**：宽度贴合文案（不是通栏一条药丸）、不超宽、
    //    子项可收缩（ellipsis 的前提）+ 盒模型收口。
    expect(stripRule).toMatch(/width:\s*fit-content/);
    expect(stripRule).toMatch(/max-width:\s*100%/);
    expect(stripRule).toMatch(/min-width:\s*0/);
    expect(stripRule).toMatch(/box-sizing:\s*border-box/);

    // ③ 横幅亮出时的让位量走 --hud-banner-h（横幅实高），不是写死的像素。
    const bannerOn = cssBlock(narrowCss, '.hud-worldsync-strip[data-banner="on"] {');
    expect(bannerOn).toContain('var(--hud-banner-h');
    // 让位量里不许再出现 --hud-topbar-h：那是 R2「流末尾补偿」的算法（按顶栏高硬压位置），
    //   R4 状态条跟着顶栏在流里，顶位由流决定 ⇒ 那项补偿必须消失（否则位置随顶栏换行而漂）。
    expect(bannerOn).not.toContain('var(--hud-topbar-h)');
    // 模式状态条的让位要算进去（横幅的顶距里含它 —— 横幅顶 = 模式条 + 顶栏 + 8px）。
    expect(bannerOn).toContain('var(--srf-mode-strip-h');
  });

  test('R4 桌面版面不变：状态条仍是绝对定位 + 顶栏让位（层位提到 banner 档）', () => {
    const baseRule = cssBlock(MAIN_SCREEN_STYLE, '.hud-worldsync-strip {');
    // 桌面（>700px）：绝对定位 + 顶位 = 顶栏下沿 + 模式条让位 + 8px 缝（R2 已验收的版面）。
    expect(baseRule).toMatch(/position:\s*absolute/);
    const top = baseRule.match(/top:\s*([^;]+);/)?.[1] ?? '';
    expect(top).toContain('var(--hud-topbar-h)');
    expect(top).toContain('var(--srf-mode-strip-h');
    expect(top).toContain('var(--srf-spacing-sm)');
    // 层位：状态条与网关横幅同属「顶中横幅带」档（banner）——
    //   R4 把状态条挂到顶栏后面（DOM 顺序前移），若仍留在 panel 档会被后挂的左/右栏盖住尾巴；
    //   同档位时后挂的网关横幅仍压状态条 ⇒ 状态条永远遮不到横幅的「重试」按钮。
    expect(baseRule).toContain('z-index: var(--srf-z-banner');
  });

  test('R4 窄屏组合态（网关降级 + world-sync 断线）：两条提示都在场且文案完整', () => {
    const gateway = fakeGateway('online');
    const worldSync = fakeWorldSync('connecting');
    const h = mountHarness({ gateway: gateway.port, worldSync: worldSync.port });

    // 两条提示同时在场：横幅降级 ⇒ 让位量写进 .hud-root；状态条仍在顶栏之后（首屏位）。
    gateway.set('degraded');
    worldSync.set('stale');

    expect(h.strip?.hidden).toBe(false);
    expect(h.strip?.getAttribute('data-banner')).toBe('on');
    expect(h.strip?.getAttribute('data-status')).toBe('stale');
    expect(h.bandPx()).toBeGreaterThan(0);
    expect(h.strip?.textContent).toContain('战场连接已断开');
    expect(h.strip?.textContent).toContain('正在重连');

    // 完整文本由 title 兜底（窄屏长文案被 ellipsis 截断后仍可读到全文）。
    expect(h.strip?.title).toContain('战场连接已断开');
    expect(h.strip?.title).toContain('正在重连');

    // 挂载位在组合态下不变（状态条不会因为横幅亮起而被挪走）。
    const root = h.host.querySelector<HTMLElement>('.hud-root');
    const topbar = root?.querySelector<HTMLElement>('[data-role="topbar"]');
    const kids = Array.from(root?.children ?? []);
    expect(kids.indexOf(h.strip as Element)).toBe(kids.indexOf(topbar as Element) + 1);
    expect(root?.lastElementChild).not.toBe(h.strip);

    h.unmount();
  });
});
