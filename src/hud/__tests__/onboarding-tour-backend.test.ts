/**
 * 单测：轻引导以后端为真相源（task_212_02）—— src/hud/components/onboarding-tour/onboarding-tour.ts 的
 *   后端窄口 / setDone / start({ force }) 三件事。
 *
 * 守的口径：
 *   ① 有 `backend` ⇒ 收场写后端（save(true) 恰好一次）、**不写 localStorage**；
 *      save 抛错 / reject 不影响收场（事件照发、本体照拆）；
 *   ② 没有 `backend` ⇒ 收场写 localStorage（旧口径；与 onboarding-tour.test.ts 的现状用例同一结论）；
 *   ③ setDone(true)：只置本实例记忆 + 拆本体（不写 localStorage、不发事件、不调后端）；
 *      之后 start() 不出现并拆本体；start({ force: true }) 照常出现（设置屏「重看」）；
 *   ④ 「重看」：上一场收场把本体拆了，start({ force: true }) 要能挂回宿主，且 ESC 仍能收场；
 *   ⑤ 有 `backend` 时组件的 isDone() 仍认 localStorage 旧标记（搬运失败时的回退口径）。
 *
 * @jest-environment jsdom
 */

import {
  mountOnboardingTour,
  ONBOARDING_TOUR_DONE_EVENT,
  ONBOARDING_TOUR_DONE_KEY,
  ONBOARDING_TOUR_TAG,
  type OnboardingTourBackend,
  type OnboardingTourStep,
} from '../components/onboarding-tour/onboarding-tour';
import type { OnboardingPreferenceSnapshot } from '../../core/preferences';

const DONE: OnboardingPreferenceSnapshot = { tourDone: true, historyTasks: null };

/** 三步假词表：目标是一个可造可见盒子的假元素（与 onboarding-tour.test.ts 同口径）。 */
function fakeSteps(): OnboardingTourStep[] {
  const target = document.createElement('div');
  target.getBoundingClientRect = () =>
    ({ left: 10, top: 20, width: 100, height: 40, right: 110, bottom: 60, x: 10, y: 20 }) as DOMRect;
  return ['一', '二', '三'].map((title, index) => ({
    id: `s${index}`,
    title,
    text: `第 ${index + 1} 步`,
    target: () => target,
  }));
}

/** 一个记账的后端窄口：load / save 都是 jest.fn（save 默认回「已走过」的快照）。 */
function fakeBackend(): {
  readonly backend: OnboardingTourBackend;
  readonly save: jest.Mock<Promise<OnboardingPreferenceSnapshot>, [boolean]>;
  readonly load: jest.Mock<Promise<OnboardingPreferenceSnapshot>, []>;
} {
  const save = jest.fn((_done: boolean) => Promise.resolve(DONE));
  const load = jest.fn(() => Promise.resolve({ tourDone: false, historyTasks: null }));
  return { backend: { load, save }, save, load };
}

/** 挂一个引导（宿主 + 三步词表，可选后端窄口）。 */
function mount(backend?: OnboardingTourBackend) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const element = mountOnboardingTour(host, { steps: fakeSteps(), ...(backend ? { backend } : {}) });
  return { host, element };
}

/** 点气泡里的按钮（next / skip）。 */
function clickBubble(element: HTMLElement, role: 'next' | 'skip'): void {
  element.shadowRoot?.querySelector<HTMLElement>(`[data-role="${role}"]`)?.click();
}

/** 让微任务跑完（save 的 rejection 处理器 / 迟到的回包都走微任务）。 */
async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

/** 三步走到「完成」并点下。 */
function walkThrough(element: HTMLElement): void {
  clickBubble(element, 'next');
  clickBubble(element, 'next');
  clickBubble(element, 'next');
}

beforeEach(() => {
  window.localStorage.clear();
  document.body.innerHTML = '';
});

describe('有后端窄口：收场写后端、不写 localStorage（task_212_02）', () => {
  test('三步走完「完成」⇒ save(true) 恰好一次；localStorage 旧键没被写；本体照拆', async () => {
    const { save, backend } = fakeBackend();
    const { host, element } = mount(backend);
    element.start();
    walkThrough(element);
    await flush();

    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]).toEqual([true]);
    expect(element.isConnected).toBe(false);
    expect(host.querySelector(ONBOARDING_TOUR_TAG)).toBeNull();
    expect(window.localStorage.getItem(ONBOARDING_TOUR_DONE_KEY)).toBeNull();
  });

  test('save 被调用的参数：恰好一次、实参 true（走过 / 跳过都写 true）', async () => {
    const save = jest.fn((_done: boolean) => Promise.resolve(DONE));
    const { element } = mount({ load: async () => ({ tourDone: false, historyTasks: null }), save });
    element.start();
    clickBubble(element, 'skip');
    await flush();

    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]).toEqual([true]);
  });

  test('跳过 ⇒ save(true) 一次；done 事件照发（skipped=true）；localStorage 旧键没被写', async () => {
    const { save, backend } = fakeBackend();
    const { element } = mount(backend);
    const done = jest.fn();
    document.addEventListener(ONBOARDING_TOUR_DONE_EVENT, done);
    element.start();
    clickBubble(element, 'skip');
    await flush();
    document.removeEventListener(ONBOARDING_TOUR_DONE_EVENT, done);

    expect(save).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledTimes(1);
    expect((done.mock.calls[0][0] as CustomEvent).detail).toEqual({ skipped: true });
    expect(window.localStorage.getItem(ONBOARDING_TOUR_DONE_KEY)).toBeNull();
  });

  test('ESC ⇒ 同样写后端一次、不写 localStorage', async () => {
    const { save, backend } = fakeBackend();
    const { element } = mount(backend);
    element.start();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flush();

    expect(save).toHaveBeenCalledTimes(1);
    expect(element.isConnected).toBe(false);
    expect(window.localStorage.getItem(ONBOARDING_TOUR_DONE_KEY)).toBeNull();
  });

  test('save reject ⇒ 收场不受影响：事件照发、本体照拆、不写 localStorage、不抛', async () => {
    const save = jest.fn(() => Promise.reject(new Error('偏好服务请求失败（HTTP 503）')));
    const { host, element } = mount({ load: async () => ({ tourDone: false, historyTasks: null }), save });
    const done = jest.fn();
    document.addEventListener(ONBOARDING_TOUR_DONE_EVENT, done);
    element.start();
    clickBubble(element, 'skip');
    await flush();
    document.removeEventListener(ONBOARDING_TOUR_DONE_EVENT, done);

    expect(done).toHaveBeenCalledTimes(1);
    expect(element.isConnected).toBe(false);
    expect(host.querySelector(ONBOARDING_TOUR_TAG)).toBeNull();
    expect(window.localStorage.getItem(ONBOARDING_TOUR_DONE_KEY)).toBeNull();
    expect(save).toHaveBeenCalledTimes(1);
  });

  test('save 同步抛错 ⇒ 收场同样不受影响', async () => {
    const save = jest.fn((): Promise<OnboardingPreferenceSnapshot> => {
      throw new TypeError('port is not a function');
    });
    const { host, element } = mount({ load: async () => ({ tourDone: false, historyTasks: null }), save });
    const done = jest.fn();
    document.addEventListener(ONBOARDING_TOUR_DONE_EVENT, done);
    expect(() => {
      element.start();
      walkThrough(element);
    }).not.toThrow();
    await flush();
    document.removeEventListener(ONBOARDING_TOUR_DONE_EVENT, done);

    expect(done).toHaveBeenCalledTimes(1);
    expect((done.mock.calls[0][0] as CustomEvent).detail).toEqual({ skipped: false });
    expect(element.isConnected).toBe(false);
    expect(host.querySelector(ONBOARDING_TOUR_TAG)).toBeNull();
    expect(window.localStorage.getItem(ONBOARDING_TOUR_DONE_KEY)).toBeNull();
  });

  test('有 backend 时 start() 仍认 localStorage 旧标记（搬运失败的回退口径：不出现并拆本体，不写后端）', () => {
    window.localStorage.setItem(ONBOARDING_TOUR_DONE_KEY, '1');
    const { save, load, backend } = fakeBackend();
    const { host, element } = mount(backend);

    element.start();

    expect(host.querySelector(ONBOARDING_TOUR_TAG)).toBeNull();
    expect(element.hidden).toBe(true);
    expect(save).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled(); // 组件本体不主动读后端 —— 判定在组合根
    expect(window.localStorage.getItem(ONBOARDING_TOUR_DONE_KEY)).toBe('1'); // 旧键原样留着（由组合根搬成功后才清）
  });
});

describe('没有后端窄口 = 旧口径（与从前逐字一致）', () => {
  test('mountOnboardingTour 不传 backend ⇒ element.backend 为 null；收场写 localStorage', () => {
    const { element } = mount();
    expect(element.backend).toBeNull();
    element.start();
    clickBubble(element, 'skip');
    expect(window.localStorage.getItem(ONBOARDING_TOUR_DONE_KEY)).toBe('1');
  });

  test('mountOnboardingTour 传 backend ⇒ element.backend 收到同一个对象、host 记下宿主', () => {
    const { backend } = fakeBackend();
    const { host, element } = mount(backend);
    expect(element.backend).toBe(backend);
    expect(element.host).toBe(host);
  });

  test('隐私模式（localStorage 抛错）且没有 backend ⇒ 行为与从前一致：照常出现、照常收场、只是记不住', async () => {
    const setItem = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('SecurityError: The operation is insecure.');
    });
    try {
      const { element } = mount();
      const done = jest.fn();
      document.addEventListener(ONBOARDING_TOUR_DONE_EVENT, done);
      expect(() => {
        element.start();
        expect(element.hidden).toBe(false);
        clickBubble(element, 'skip');
      }).not.toThrow();
      document.removeEventListener(ONBOARDING_TOUR_DONE_EVENT, done);

      expect(done).toHaveBeenCalledTimes(1);
      expect(element.isConnected).toBe(false);
    } finally {
      setItem.mockRestore();
    }
  });
});

describe('setDone(true)：宿主转述后端「已走过」（task_212_02）', () => {
  test('只置本实例记忆 + 拆本体：不写 localStorage、不发事件、不调后端', () => {
    const { save, load, backend } = fakeBackend();
    const { host, element } = mount(backend);
    const done = jest.fn();
    document.addEventListener(ONBOARDING_TOUR_DONE_EVENT, done);

    element.setDone(true);
    document.removeEventListener(ONBOARDING_TOUR_DONE_EVENT, done);

    expect(element.isConnected).toBe(false);
    expect(host.querySelector(ONBOARDING_TOUR_TAG)).toBeNull();
    expect(done).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(ONBOARDING_TOUR_DONE_KEY)).toBeNull();
  });

  test('setDone(true) 之后 start() 不出现并拆本体（后端窄口在也不写后端）', () => {
    const { save, backend } = fakeBackend();
    const { host, element } = mount(backend);
    element.setDone(true);

    element.start();

    expect(host.querySelector(ONBOARDING_TOUR_TAG)).toBeNull();
    expect(element.hidden).toBe(true);
    expect(save).not.toHaveBeenCalled();
  });

  test('setDone(true) 之后 start({ force: true }) 照常出现（重看）；再收场照常经 finish() 写回后端', async () => {
    const { save, backend } = fakeBackend();
    const { host, element } = mount(backend);
    element.setDone(true);

    element.start({ force: true });

    expect(host.querySelector(ONBOARDING_TOUR_TAG)).toBe(element);
    expect(element.isConnected).toBe(true);
    expect(element.hidden).toBe(false);
    expect(element.shadowRoot?.querySelector('[data-role="count"]')?.textContent).toBe('1/3');

    clickBubble(element, 'skip');
    await flush();
    expect(save).toHaveBeenCalledTimes(1);
    expect(element.isConnected).toBe(false);
  });

  test('setDone(true) 幂等：重复调用不炸、不重复拆别人的东西', () => {
    const { element } = mount();
    element.setDone(true);
    expect(() => element.setDone(true)).not.toThrow();
    expect(element.isConnected).toBe(false);
  });
});

describe('「重看」：本体被拆掉后能挂回去（task_212_02）', () => {
  test('走完拆掉后 start({ force: true }) 挂回同一个宿主、从第一步重走；ESC 仍能收场（监听重挂）；再派一次事件', async () => {
    const { save, backend } = fakeBackend();
    const { host, element } = mount(backend);
    const done = jest.fn();
    document.addEventListener(ONBOARDING_TOUR_DONE_EVENT, done);
    element.start();
    walkThrough(element);
    expect(element.isConnected).toBe(false);
    expect(done).toHaveBeenCalledTimes(1);

    element.start({ force: true });

    expect(host.querySelector(ONBOARDING_TOUR_TAG)).toBe(element);
    expect(element.hidden).toBe(false);
    expect(element.shadowRoot?.querySelector('[data-role="count"]')?.textContent).toBe('1/3');
    expect(host.querySelectorAll(ONBOARDING_TOUR_TAG).length).toBe(1); // 不叠两层

    // 焦点留在 body —— 重挂后 ESC 仍要关得掉（监听挂在 document 上，重连时补挂）。
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flush();
    document.removeEventListener(ONBOARDING_TOUR_DONE_EVENT, done);

    expect(done).toHaveBeenCalledTimes(2);
    expect((done.mock.calls[1][0] as CustomEvent).detail).toEqual({ skipped: true });
    expect(element.isConnected).toBe(false);
    expect(save).toHaveBeenCalledTimes(2);
    expect(window.localStorage.getItem(ONBOARDING_TOUR_DONE_KEY)).toBeNull();
  });

  test('跳过拆掉后「重看」→ 下一步照常推进（上一场的步数不残留）', () => {
    const { element } = mount();
    element.start();
    clickBubble(element, 'next'); // 走到 2/3
    clickBubble(element, 'skip'); // 收场拆本体

    element.start({ force: true });

    expect(element.shadowRoot?.querySelector('[data-role="count"]')?.textContent).toBe('1/3');
    clickBubble(element, 'next');
    expect(element.shadowRoot?.querySelector('[data-role="count"]')?.textContent).toBe('2/3');
  });

  test('没有 force 时拆掉后 start() 不挂回去（「重看」只认 force）', () => {
    const { host, element } = mount();
    element.start();
    clickBubble(element, 'skip');
    expect(window.localStorage.getItem(ONBOARDING_TOUR_DONE_KEY)).toBe('1');

    element.start();

    expect(host.querySelector(ONBOARDING_TOUR_TAG)).toBeNull();
  });

  test('unmount() 之后 start({ force: true }) 不会把本体挂回去（卸载 = 永久退场）', () => {
    const { host, element } = mount();
    element.unmount();

    element.start({ force: true });

    expect(host.querySelector(ONBOARDING_TOUR_TAG)).toBeNull();
    expect(element.isConnected).toBe(false);
  });

  test('force: true 跳过「已走过」判断：localStorage 有旧标记也照常出现', () => {
    window.localStorage.setItem(ONBOARDING_TOUR_DONE_KEY, '1');
    const { element } = mount();

    element.start({ force: true });

    expect(element.hidden).toBe(false);
    expect(element.isConnected).toBe(true);
  });
});
