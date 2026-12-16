/**
 * M0 播放控制条 DOM 接线。
 * @jest-environment jsdom
 */

import { mountDemoPlayback, type DemoPlaybackModePort, type StratDemoPlaybackElement } from '../components/demo-mode/demo-playback';
import type { DemoStateSource } from '../components/demo-mode/demo-registry';
import { registerDemoCandidateLister } from '../components/demo-mode/demo-registry';
import { DEMO_READONLY_EVENT } from '../theme/demo-readonly';
import type { ProjectInstanceId, WorldState } from '../../core/types';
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

  function mount(options: { port?: { load: jest.Mock } } = {}) {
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
      port: options.port ?? { load: jest.fn(async () => data) },
      emitBeat: jest.fn(),
      enterInstance: jest.fn(async () => undefined),
      characterName: () => 'DOM Agent',
    });
    element = mounted.element;
    unmount = () => { mounted.unmount(); host.remove(); };
    return { demo, host };
  }

  /** 面板内某个角色的节点（shadow DOM 里查）。 */
  function role<T extends HTMLElement>(name: string): T | null {
    return element?.shadowRoot?.querySelector<T>(`[data-role="${name}"]`) ?? null;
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

  /**
   * 空态 / 读取失败（@since task_210_04，M1④）：两种「没有可播的东西」各有明确说法，
   * 而且**控制条不出现**（空态时给一堆禁用按钮只会让人以为坏了）。
   */
  test('空态：文案说清「还没读到任务」，控制条不出现', () => {
    mount();
    const status = role<HTMLElement>('status');
    expect(status?.textContent).toContain('空态');
    expect(status?.dataset.tone).toBe('info');
    expect(role<HTMLElement>('controls')?.hidden).toBe(true);
    expect(role<HTMLButtonElement>('play')?.disabled).toBe(true);
    expect(role<HTMLButtonElement>('load')?.textContent).toBe('读取并回放');
  });

  test('读取失败：错误原文可见且标红，控制条不出现', async () => {
    mount({ port: { load: jest.fn(async () => { throw new Error('会话不可用'); }) } });
    await expect(element!.load('task_dom')).resolves.toBe(false);
    const status = role<HTMLElement>('status');
    expect(status?.textContent).toContain('会话不可用');
    expect(status?.dataset.tone).toBe('error');
    expect(role<HTMLElement>('controls')?.hidden).toBe(true);
    // 失败后可重试：读取按钮恢复可用
    expect(role<HTMLButtonElement>('load')?.disabled).toBe(false);
  });

  /**
   * 播放中 / 已暂停 / 已结束（@since task_210_04）：按钮说的必须是它真会做的事，
   * 而且 disabled / aria 状态可测（面板写着「已暂停」而画面在动 = 两份真相）。
   */
  test('播放中 / 已暂停 / 已结束：按钮文案与 disabled、aria 都随状态走', async () => {
    mount();
    await expect(element!.load('task_dom')).resolves.toBe(true);

    // 播放中
    let play = role<HTMLButtonElement>('play')!;
    let pause = role<HTMLButtonElement>('pause')!;
    expect(element!.controller?.state.status).toBe('playing');
    expect(play.textContent).toBe('播放中');
    expect(play.disabled).toBe(true);
    expect(play.getAttribute('aria-label')).toBe('播放中');
    expect(pause.disabled).toBe(false);
    expect(pause.getAttribute('aria-label')).toBe('暂停回放');
    expect(role<HTMLElement>('status')?.textContent).toContain('播放中');

    // 已暂停（游标保留，按钮改成「继续播放」）
    element!.controller?.pause();
    expect(element!.controller?.state.status).toBe('paused');
    play = role<HTMLButtonElement>('play')!;
    pause = role<HTMLButtonElement>('pause')!;
    expect(play.textContent).toBe('继续播放');
    expect(play.disabled).toBe(false);
    expect(pause.disabled).toBe(true);
    expect(role<HTMLElement>('status')?.textContent).toContain('已暂停');
    expect(role<HTMLElement>('controls')?.dataset.state).toBe('paused');

    // 已结束（按钮改成「重新播放」）—— 先从暂停恢复，再让它播完
    element!.controller?.play();
    expect(element!.controller?.state.status).toBe('playing');
    jest.advanceTimersByTime(1400 * 6);
    expect(element!.controller?.state.status).toBe('finished');
    play = role<HTMLButtonElement>('play')!;
    expect(play.textContent).toBe('重新播放');
    expect(play.disabled).toBe(false);
    expect(role<HTMLElement>('status')?.textContent).toContain('已结束');
  });

  /**
   * 长文本不撑破控制条（@since task_210_04）：长文案靠 CSS 截断 / 换行，
   * **不靠丢字** —— 状态行仍带着完整原文（可复制、可读屏）。
   */
  test('长文本：状态行保留完整原文，靠样式截断/换行而不撑破控制条', async () => {
    const longWarning = '会'.repeat(400);
    mount({
      port: {
        load: jest.fn(async () => ({ ...data, warning: longWarning })),
      },
    });
    await expect(element!.load('task_dom')).resolves.toBe(true);
    const status = role<HTMLElement>('status')!;
    expect(status.textContent).toContain(longWarning);
    expect(status.dataset.tone).toBe('warning');
    // 截断/换行由样式负责（jsdom 不做布局 ⇒ 断言样式规则本身）。
    const css = element!.shadowRoot?.querySelector('style')?.textContent ?? '';
    expect(css).toMatch(/\.status\s*\{[^}]*overflow-wrap:\s*anywhere/);
    expect(css).toMatch(/\.controls \.btn\s*\{[^}]*text-overflow:\s*ellipsis/);
    expect(css).toMatch(/\.stage-name\s*\{[^}]*text-overflow:\s*ellipsis/);
  });

  /**
   * 大数据量（@since task_210_04）：沿用 24 过程拍硬顶 —— 控制条**不随拍数增长**
   * （按钮组是固定几个），只把总数显示在计数上。
   */
  test('大数据量：沿用 24 拍硬顶，控制条不随拍数膨胀', async () => {
    const many = Array.from({ length: 100 }, (_, index) => ({
      at: 2000 + index,
      kind: 'work' as const,
      characterId: 'ch_dom',
      taskId: 'task_dom',
      label: `施工 ${index}`,
      sessionId: 's',
    }));
    mount({ port: { load: jest.fn(async () => ({ ...data, entries: [...data.entries, ...many] })) } });
    await expect(element!.load('task_dom')).resolves.toBe(true);

    const steps = element!.controller?.state.steps ?? [];
    expect(steps.length).toBeLessThanOrEqual(27);
    // 控制条是固定几个控件：拍数再多也不多长节点
    const controls = role<HTMLElement>('controls')!;
    expect(controls.children.length).toBe(5);
    expect(role<HTMLElement>('step-count')?.textContent).toBe(`1 / ${steps.length}`);
  });

  /**
   * Esc 的归属（@since task_210_04）：输入框持焦时 Esc 归输入框（既有优先级不回退），
   * 焦点离开后 Esc 仍退出演示 —— 归属跟着焦点走，不是把 Esc 整体禁掉。
   */
  test('Esc 在输入框持焦时归输入框；焦点离开后仍能退出演示', () => {
    const { demo } = mount();
    const input = role<HTMLInputElement>('task-id')!;
    input.focus();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(demo.enabled).toBe(true);
    expect(element!.hidden).toBe(false);

    input.blur();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(demo.enabled).toBe(false);
    expect(element!.hidden).toBe(true);
  });
});

/**
 * 一键演示态 + 零残留退场（@since task_1797429806506_3 · M0 第一刀）。
 *
 * 守两件事：
 *   ① 装配：一键 ⇒ 载入**真实终态任务**并起播；面板把候选 / 演示队伍 / 任务流程摆出来；
 *   ② 退场：关掉演示 ⇒ 回放清空 + 送回进入演示前的项目实例（唯一会留在用户身上的残留）。
 */
describe('demo playback · 一键演示态与零残留退场', () => {
  let mounted: { unmount: () => void } | null = null;
  let current: StratDemoPlaybackElement | null = null;

  afterEach(() => {
    mounted?.unmount();
    mounted = null;
    current = null;
    jest.useRealTimers();
  });

  function mountWithSource(options: {
    readonly tasks: NonNullable<WorldState['tasks']>;
    readonly activeInstanceId?: ProjectInstanceId | null;
    readonly load?: jest.Mock;
  }) {
    jest.useFakeTimers();
    let enabled = true;
    const listeners = new Set<(value: boolean) => void>();
    const demo: DemoPlaybackModePort = {
      get enabled() { return enabled; },
      subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
      set: (value) => { enabled = value; listeners.forEach((listener) => listener(value)); },
    };
    let state: WorldState = {
      units: [],
      missions: [],
      selection: { unitIds: [], previewUnitIds: [], revision: 0 },
      characters: [],
      notices: [],
      links: [],
      messages: [],
      tasks: options.tasks,
      ...(options.activeInstanceId ? { activeInstanceId: options.activeInstanceId } : {}),
    };
    const entered: ProjectInstanceId[] = [];
    const setInstance = (instanceId: ProjectInstanceId): void => {
      state = { ...state, activeInstanceId: instanceId };
    };
    const source: DemoStateSource = {
      getState: () => state,
      subscribe: (handler) => { handler(state); return () => undefined; },
      enterInstance: (instanceId) => { entered.push(instanceId); setInstance(instanceId); },
    };
    const host = document.createElement('div');
    document.body.appendChild(host);
    const result = mountDemoPlayback(host, {
      demo,
      port: { load: options.load ?? jest.fn(async () => data) } as never,
      emitBeat: jest.fn(),
      // 真实组合根里 enterInstance 会把用户带进结果信封所属的实例（project.enter）。
      enterInstance: jest.fn(async (loaded: DemoTaskReplayData) => {
        setInstance(loaded.result.instanceId ?? 'wsp_default');
      }),
      characterName: (characterId) => (characterId === 'ch_dom' ? 'DOM Agent' : null),
      stateSource: source,
    });
    current = result.element;
    mounted = { unmount: () => { result.unmount(); host.remove(); } };
    return { demo, element: result.element, entered };
  }

  function role<T extends HTMLElement>(name: string): T | null {
    return current?.shadowRoot?.querySelector<T>(`[data-role="${name}"]`) ?? null;
  }

  /** 冲干净微任务队列（预取 / 载入都是 await 链）。 */
  async function flush(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  }

  const completedTask = {
    id: 'task_dom',
    characterId: 'ch_dom',
    prompt: '真实任务',
    status: 'completed',
    createdAt: 1,
    startedAt: 2,
    endedAt: 3,
    output: 'ok',
  } as unknown as NonNullable<WorldState['tasks']>[number];

  test('一键演示：装入真实终态任务并起播，队伍与流程来自真实信封', async () => {
    const harness = mountWithSource({ tasks: [completedTask] });
    await flush();

    // 候选与队伍摆出来（都来自真实数据）
    expect(role('candidate')?.textContent).toContain('task_dom');
    expect(role('candidate')?.textContent).toContain('completed');
    expect(role('team')?.textContent).toContain('DOM Agent');
    expect(role('flow')?.textContent).toContain('接单');

    // 一键 ⇒ 载入并起播
    role<HTMLButtonElement>('one-click')?.click();
    await flush();
    expect(harness.element.controller?.state.data?.result.taskId).toBe('task_dom');
    expect(harness.element.controller?.state.status).toBe('playing');
  });

  test('没有真实终态任务：一键按钮禁用，且明说「不伪造演示数据」', async () => {
    mountWithSource({
      tasks: [{
        id: 'task_running',
        characterId: 'ch_dom',
        prompt: '在办',
        status: 'running',
        createdAt: 1,
        startedAt: 2,
        endedAt: null,
        output: '',
      } as unknown as NonNullable<WorldState['tasks']>[number]],
    });
    expect(role<HTMLButtonElement>('one-click')?.disabled).toBe(true);
    expect(role('candidate')?.textContent).toContain('不伪造演示数据');
    expect(role('team')?.textContent).toContain('不预置假队伍');
  });

  test('候选来自历史终态任务：在办队列为空时也能一键演示（读口 = 任务看板批量视图）', async () => {
    // 历史读口登记（主屏面板那条读口在生产里做的事，这里用假实现替身）
    const unregister = registerDemoCandidateLister(async () => [{
      taskId: 'task_history',
      status: 'completed',
      characterId: 'ch_dom',
      instanceId: 'wsp_history',
      finishedAt: 9999,
    }]);
    try {
      // 在办队列里**没有**终态任务 ⇒ 候选只能来自历史
      const harness = mountWithSource({
        tasks: [{
          id: 'task_running',
          characterId: 'ch_dom',
          prompt: '在办',
          status: 'running',
          createdAt: 1,
          startedAt: 2,
          endedAt: null,
          output: '',
        } as unknown as NonNullable<WorldState['tasks']>[number]],
      });
      await flush();
      expect(role('candidate')?.textContent).toContain('task_history');

      role<HTMLButtonElement>('one-click')?.click();
      await flush();
      expect(harness.element.controller?.state.data?.result.taskId).toBe('task_dom');
    } finally {
      unregister();
    }
  });

  test('退场零残留：关演示 ⇒ 回放清空 + 送回进入演示前的实例', async () => {
    const harness = mountWithSource({ tasks: [completedTask], activeInstanceId: 'wsp_before' });

    await harness.element.load('task_dom');
    expect(harness.element.session?.state.previousInstanceId).toBe('wsp_before');
    // 演示把用户带进了别的实例（真实情况：enterInstance 会 project.enter）
    expect(harness.element.session?.state.demoInstanceId).toBe('wsp_dom');

    harness.demo.set(false);

    expect(harness.element.controller?.state.data).toBeNull();
    expect(harness.entered).toEqual(['wsp_before']);
    expect(harness.element.session?.state.active).toBe(false);
  });
});
