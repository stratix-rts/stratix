/**
 * 候选读口接线守卫（@since task_1797434528762_10 · R2 真机读取链）。
 *
 * why 有这条守卫：组合根先挂演示控制条、**主屏面板后挂**（它才持有任务看板读口）
 *   ⇒ 面板挂载那一刻候选读口还没登记。旧口径只在挂载时读一次 ⇒ 候选恒空
 *   ⇒ 面板如实说「本实例没有可回放的终态任务」，而真相是「还没读到」。
 *
 * @jest-environment jsdom
 */

import { mountDemoPlayback, type DemoPlaybackModePort } from '../components/demo-mode/demo-playback';
import {
  registerDemoCandidateLister,
  subscribeDemoCandidateLister,
  type DemoCandidateLister,
} from '../components/demo-mode/demo-registry';

function demoModePort(enabled: boolean): DemoPlaybackModePort {
  const listeners = new Set<(value: boolean) => void>();
  return {
    get enabled() { return enabled; },
    subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    set: (value) => { listeners.forEach((listener) => listener(value)); },
  };
}

describe('候选读口登记处', () => {
  test('登记与退订都会通知订阅者（后到登记不再被漏掉）', () => {
    const seen: Array<DemoCandidateLister | null> = [];
    const off = subscribeDemoCandidateLister((lister) => seen.push(lister));
    const lister: DemoCandidateLister = async () => [];
    const unregister = registerDemoCandidateLister(lister);
    expect(seen).toEqual([null, lister]);
    unregister();
    expect(seen).toEqual([null, lister, null]);
    off();
  });
});

describe('演示面板与候选读口的时序', () => {
  let unmount: (() => void) | null = null;

  afterEach(() => {
    unmount?.();
    unmount = null;
  });

  test('读口后到登记 ⇒ 面板补读候选（不再恒说「没有可回放的终态任务」）', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const mounted = mountDemoPlayback(host, {
      demo: demoModePort(true),
      port: { load: jest.fn(async () => { throw new Error('不该被调用'); }) },
      emitBeat: jest.fn(),
      enterInstance: jest.fn(async () => undefined),
      characterName: () => 'DOM Agent',
    });
    unmount = () => { mounted.unmount(); host.remove(); };

    const candidateText = (): string =>
      mounted.element.shadowRoot?.querySelector('[data-role="candidate"]')?.textContent ?? '';
    const oneClickDisabled = (): boolean =>
      mounted.element.shadowRoot?.querySelector<HTMLButtonElement>('[data-role="one-click"]')?.disabled ?? true;

    // 读口还没登记：面板如实说「没有」（不是假装有）。
    expect(candidateText()).toContain('本实例没有可回放的终态任务');
    expect(oneClickDisabled()).toBe(true);

    // 读口后到登记（主屏面板此刻才挂上）⇒ 面板补读。
    const unregister = registerDemoCandidateLister(async () => ([{
      taskId: 'task_real_1',
      status: 'completed' as const,
      characterId: 'ch_real_1',
      instanceId: 'wsp_sandbox' as const,
      finishedAt: 1797431653492,
    }]));
    // 补读是异步链（登记 ⇒ 读口 ⇒ 候选 ⇒ 渲染）：把微任务与一个宏任务都放掉。
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(candidateText()).toContain('task_real_1');
    expect(oneClickDisabled()).toBe(false);
    unregister();
  });
});
