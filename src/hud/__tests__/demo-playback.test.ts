/**
 * M0 播放控制条 DOM 接线。
 * @jest-environment jsdom
 */

import { mountDemoPlayback, type DemoPlaybackModePort, type StratDemoPlaybackElement } from '../components/demo-mode/demo-playback';
import { DEMO_READONLY_EVENT } from '../theme/demo-readonly';
import type { DemoTaskReplayData } from '../components/demo-mode/demo-task-replay';

const data: DemoTaskReplayData = {
  result: {
    taskId: 'task_dom', characterId: 'ch_dom', instanceId: 'wsp_dom', status: 'completed', failureCode: null,
    workspace: { path: '/work/dom', branch: 'feat/dom', baseCommit: 'a', headCommit: 'b', wipCommit: null },
    changes: { files: [{ path: 'a.ts', added: 1, removed: 0 }], untracked: [] },
    verification: { command: 'npm test', exitCode: 0, passed: 1, failed: 0, skipped: null, logPath: null },
    artifacts: { reportPath: null, rescueDir: null, diffPath: null, sessionLogPath: null },
    dependsOn: [], blockedBy: null, segments: [],
  },
  entries: [
    { at: 1000, kind: 'spawn', characterId: 'ch_dom', taskId: 'task_dom', label: 'DOM 真实任务', sessionId: 's' },
    { at: 3000, kind: 'done', characterId: 'ch_dom', taskId: 'task_dom', label: '完成', sessionId: 's' },
  ],
};

describe('demo playback element', () => {
  let element: StratDemoPlaybackElement | null = null;
  let unmount: (() => void) | null = null;

  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => {
    unmount?.();
    unmount = null;
    element = null;
    jest.useRealTimers();
  });

  function mount() {
    let enabled = true;
    const listeners = new Set<(value: boolean) => void>();
    const demo: DemoPlaybackModePort = {
      get enabled() { return enabled; },
      subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
      set: (value) => { enabled = value; listeners.forEach((listener) => listener(value)); },
    };
    const host = document.createElement('div');
    document.body.appendChild(host);
    const mounted = mountDemoPlayback(host, {
      demo,
      port: { load: jest.fn(async () => data) },
      emitBeat: jest.fn(),
      enterInstance: jest.fn(async () => undefined),
      characterName: () => 'DOM Agent',
    });
    element = mounted.element;
    unmount = () => { mounted.unmount(); host.remove(); };
    return { demo, host };
  }

  test('真实终态到达最后一拍才显示战报，字段与信封一致', async () => {
    mount();
    await expect(element!.load('task_dom')).resolves.toBe(true);
    element!.controller?.pause();
    const report = element!.shadowRoot?.querySelector<HTMLElement>('[data-role="battle-report"]');
    expect(report?.hidden).toBe(true);
    element!.controller?.seek(element!.controller!.state.steps.length - 1);
    expect(report?.hidden).toBe(false);
    expect(report?.textContent).toContain('DOM 真实任务');
    expect(report?.textContent).toContain('DOM Agent · ch_dom');
    expect(report?.textContent).toContain('1 文件 · +1 / -0');
    expect(report?.textContent).toContain('feat/dom');
    expect(report?.textContent).toContain('2.0s');
  });

  test('Esc 退出演示；业务写拦截有可见反馈', () => {
    const { demo } = mount();
    document.dispatchEvent(new CustomEvent(DEMO_READONLY_EVENT, { detail: { commandType: 'task.assign' } }));
    expect(element!.shadowRoot?.querySelector('[data-role="status"]')?.textContent).toContain('task.assign');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(demo.enabled).toBe(false);
    expect(element!.hidden).toBe(true);
    expect(element!.controller?.state.data).toBeNull();
  });
});
