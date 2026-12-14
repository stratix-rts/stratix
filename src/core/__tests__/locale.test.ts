/**
 * 单测：语言域（core/locale.ts 纯逻辑 + store.setLocale 落库 + runtime 的 settings.locale 接线）。
 *
 * 测试打的是**真实的 core/bus 单例 + 真实 store**，不是 mock（与 runtime.test.ts 同一口径）：
 * runtime 的职责就是「接在总线上」，mock 掉总线等于把被测行为一起 mock 掉了。
 * 隔离靠 resetBus() 与每个用例新建的 createStore()。
 * localePersist 是假端口（jest.fn）：core 零 IO，本单只钉住「端口被调用的时机与载荷」，
 * localStorage 的真实读写是 app 层组合根的活（forbidden 域，不在本单）。
 */

import { emitCommand, onState, resetBus, type Unsubscribe } from '../bus';
import {
  DEFAULT_LOCALE,
  LOCALES,
  STRATIX_LOCALE_STORAGE_KEY,
  isLocale,
  localeLabel,
  normalizeLocale,
} from '../locale';
import { createCoreRuntime, type CoreRuntime, type UnhandledChannel } from '../runtime';
import { createStore, type CoreStore } from '../store';
import type { WorldState } from '../types';

interface Harness {
  runtime: CoreRuntime;
  store: CoreStore;
  states: WorldState[];
  persist: jest.Mock<void, [string]>;
  unhandled: { channel: UnhandledChannel; type: string }[];
  stop: () => void;
}

function harness(): Harness {
  const store = createStore();
  const states: WorldState[] = [];
  const persist = jest.fn() as jest.Mock<void, [string]>;
  const unhandled: { channel: UnhandledChannel; type: string }[] = [];
  const offState: Unsubscribe = onState((state) => states.push(state));
  const runtime = createCoreRuntime({
    store,
    localePersist: persist,
    onUnhandled: (channel, payload) => unhandled.push({ channel, type: payload.type }),
  });
  const stop = runtime.start();
  return {
    runtime,
    store,
    states,
    persist,
    unhandled,
    stop: () => {
      stop();
      offState();
    },
  };
}

let cleanups: (() => void)[] = [];

beforeEach(() => {
  resetBus();
  cleanups = [];
});

afterEach(() => {
  cleanups.forEach((fn) => fn());
  cleanups = [];
  resetBus();
});

describe('locale 纯逻辑（词表 / 判定 / 归一化 / 显示名）', () => {
  test('词表有序且冻结：zh-CN → en（HUD 按序渲染、单测按序断言 —— 顺序是契约）', () => {
    expect([...LOCALES]).toEqual(['zh-CN', 'en']);
    expect(Object.isFrozen(LOCALES)).toBe(true);
  });

  test('缺省语言与持久化键是冻结的契约值', () => {
    expect(DEFAULT_LOCALE).toBe('zh-CN');
    expect(STRATIX_LOCALE_STORAGE_KEY).toBe('stratix.core.locale');
  });

  test('isLocale 只认词表两值（大小写敏感、拒类型外值）', () => {
    expect(isLocale('zh-CN')).toBe(true);
    expect(isLocale('en')).toBe(true);
    expect(isLocale('ZH-CN')).toBe(false);
    expect(isLocale('fr')).toBe(false);
    expect(isLocale('')).toBe(false);
    expect(isLocale(null)).toBe(false);
    expect(isLocale(undefined)).toBe(false);
    expect(isLocale(42)).toBe(false);
  });

  test('normalizeLocale：合法值原样通过，非法值回落缺省（不抛错）', () => {
    expect(normalizeLocale('en')).toBe('en');
    expect(normalizeLocale('zh-CN')).toBe('zh-CN');
    expect(normalizeLocale('fr')).toBe(DEFAULT_LOCALE);
    expect(normalizeLocale(undefined)).toBe(DEFAULT_LOCALE);
    expect(normalizeLocale(null)).toBe(DEFAULT_LOCALE);
  });

  test('localeLabel：显示名写死锁定，不随宿主 locale 漂', () => {
    expect(localeLabel('zh-CN')).toBe('简体中文');
    expect(localeLabel('en')).toBe('English');
  });
});

describe('store.setLocale（落库口）', () => {
  test('写入 + 广播；createInitialState 不含 locale（可选增补，不破夹具）', () => {
    const store = createStore();
    expect(store.getState().locale).toBeUndefined(); // 起点未选语言
    const before = store.getState();
    const next = store.setLocale('en');
    expect(next.locale).toBe('en');
    expect(next).not.toBe(before); // 换了引用
    expect(store.getState().locale).toBe('en');
  });

  test('值没变返回同一引用 → 不广播（与 setDetectedAgents 同一口径）', () => {
    const store = createStore();
    store.setLocale('en');
    const same = store.setLocale('en');
    expect(same).toBe(store.getState());
    expect(store.getState().locale).toBe('en');
  });

  test('落库口兜底：词表外的值按缺省解释 —— 有效值已是缺省时 no-op，异语言时回落 zh-CN', () => {
    const store = createStore();
    // 起手未选语言 = 有效值已是缺省 → 归一化后 no-op（locale 保持未落字段，不凭空落 zh-CN）
    const same = store.setLocale('fr' as never);
    expect(same).toBe(store.getState());
    store.setLocale('en');
    const back = store.setLocale('fr' as never);
    expect(back.locale).toBe(DEFAULT_LOCALE); // en → 词表外的值 → 回落缺省
  });
});

describe('runtime 的 settings.locale 接线（命令 → 落库 → 广播 → 持久化端口）', () => {
  test('合法值：落库 + 广播 + localePersist 被调一次（载荷即语言）', () => {
    const h = harness();
    cleanups.push(h.stop);

    emitCommand({ type: 'settings.locale', locale: 'en' });

    expect(h.store.getState().locale).toBe('en');
    expect(h.states).toHaveLength(1);
    expect(h.states[0]?.locale).toBe('en');
    expect(h.persist).toHaveBeenCalledTimes(1);
    expect(h.persist).toHaveBeenCalledWith('en');
    expect(h.unhandled).toEqual([]); // 已接线，不掉 onUnhandled
  });

  test('重复派发当前语言：不广播、不重复落盘（no-op 全程 no-op）', () => {
    const h = harness();
    cleanups.push(h.stop);

    emitCommand({ type: 'settings.locale', locale: 'en' });
    emitCommand({ type: 'settings.locale', locale: 'en' });

    expect(h.states).toHaveLength(1);
    expect(h.persist).toHaveBeenCalledTimes(1);
  });

  test('非法词表值：静默忽略 —— 不落库、不广播、不调端口、不上报 unhandled', () => {
    const h = harness();
    cleanups.push(h.stop);

    emitCommand({ type: 'settings.locale', locale: 'fr' as never });

    expect(h.store.getState().locale).toBeUndefined();
    expect(h.states).toHaveLength(0);
    expect(h.persist).not.toHaveBeenCalled();
    expect(h.unhandled).toEqual([]);
  });

  test('未注入 localePersist：语言切换照常落库 + 广播（会话内生效，不假装持久化）', () => {
    const store = createStore();
    const states: WorldState[] = [];
    const offState: Unsubscribe = onState((state) => states.push(state));
    const runtime = createCoreRuntime({ store });
    const stop = runtime.start();
    cleanups.push(() => {
      stop();
      offState();
    });

    expect(() => emitCommand({ type: 'settings.locale', locale: 'en' })).not.toThrow();
    expect(store.getState().locale).toBe('en');
    expect(states).toHaveLength(1);
  });

  test('端口抛错被吞掉：广播回路不断（与 session persistRecord 同一态度）', () => {
    const store = createStore();
    const states: WorldState[] = [];
    const offState: Unsubscribe = onState((state) => states.push(state));
    const runtime = createCoreRuntime({
      store,
      localePersist: () => {
        throw new Error('disk full');
      },
    });
    const stop = runtime.start();
    cleanups.push(() => {
      stop();
      offState();
    });

    expect(() => emitCommand({ type: 'settings.locale', locale: 'en' })).not.toThrow();
    expect(store.getState().locale).toBe('en');
    expect(states).toHaveLength(1);
  });

  test('切回 zh-CN：往返切换各广播一次（值真的变了才广播）', () => {
    const h = harness();
    cleanups.push(h.stop);

    emitCommand({ type: 'settings.locale', locale: 'en' });
    emitCommand({ type: 'settings.locale', locale: 'zh-CN' });

    expect(h.store.getState().locale).toBe('zh-CN');
    expect(h.states.map((s) => s.locale)).toEqual(['en', 'zh-CN']);
    expect(h.persist).toHaveBeenCalledTimes(2);
  });
});
