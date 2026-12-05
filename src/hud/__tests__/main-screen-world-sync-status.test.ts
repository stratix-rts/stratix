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
import { createMainScreen, type MainScreenOptions } from '../screens/main-screen';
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

interface Harness {
  readonly host: HTMLElement;
  readonly strip: HTMLElement | null;
  unmount(): void;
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

  return {
    host,
    strip: host.querySelector<HTMLElement>('[data-role="worldsync-strip"]'),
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
});
