/**
 * Atlas V0 验收：多项目与五色状态、排序、进入、归档收起/恢复、待分配区与添加项目。
 * @jest-environment jsdom
 */

import fs from 'fs';
import path from 'path';

import {
  buildAtlasProjection,
  type AtlasInstanceProjectionInput,
  type AtlasProjection,
} from '../../core/project/atlas-projection';
import type {
  AtlasCopilotStatusResult,
  AtlasCopilotSubmitResult,
} from '../../core/project/atlas-copilot';
import type {
  CharacterTask,
  HudCommand,
  ProjectInstanceView,
  UnitView,
  WorldState,
} from '../../core/types';
import type { ProjectDriverState } from '../../core/task';

import { bindAtlasAgentMoveCommands, type AtlasMoveActionResult } from '../lib/atlas-move-command';

import {
  abbreviateAtlasPath,
  resolveAtlasViewModel,
} from '../screens/atlas-catalog';
import {
  ATLAS_STATIC_REFRESH_MS,
  ATLAS_FOCUS_EVENT,
  ATLAS_SCREEN_TAG,
  mountAtlasScreen,
  type AtlasActionResult,
  type AtlasScreenPort,
  type StratAtlasScreenElement,
} from '../screens/atlas-screen';

const NOW = 1_700_000_000_000;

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

function instance(id: string, patch: Partial<ProjectInstanceView> = {}): ProjectInstanceView {
  return {
    instanceId: id,
    projectId: `spx_${id}`,
    path: `/work/${id}`,
    title: id.toUpperCase(),
    lastOpenedAt: 0,
    pinned: false,
    archived: false,
    status: 'idle',
    vcs: { branch: `feat/${id}` },
    ...patch,
  };
}

function unit(id: string, instanceId: string | null, patch: Partial<UnitView> = {}): UnitView {
  return {
    id: `unit_${id}`,
    characterId: id,
    name: id,
    status: 'idle',
    missionId: null,
    power: 0,
    instanceId,
    ...patch,
  };
}

function task(id: string, characterId: string, instanceId: string, patch: Partial<CharacterTask> = {}): CharacterTask {
  return {
    id,
    characterId,
    instanceId,
    prompt: 'work',
    status: 'running',
    output: '',
    createdAt: NOW - 1000,
    startedAt: NOW - 900,
    endedAt: null,
    ...patch,
  };
}

function input(
  id: string,
  units: readonly UnitView[],
  tasks: readonly CharacterTask[],
  patch: Partial<AtlasInstanceProjectionInput> = {},
): AtlasInstanceProjectionInput {
  return {
    instance: instance(id),
    entities: { units, tasks, sessions: [] },
    now: NOW,
    projectName: id.toUpperCase(),
    ...patch,
  };
}

function projectionWith(...inputs: readonly AtlasInstanceProjectionInput[]): AtlasProjection {
  return buildAtlasProjection(inputs, NOW);
}

interface Harness {
  readonly screen: StratAtlasScreenElement;
  readonly commands: HudCommand[];
  readonly port: AtlasScreenPort;
  readonly archived: jest.Mock<Promise<AtlasActionResult>, [string, boolean]>;
  readonly added: jest.Mock<Promise<AtlasActionResult>, []>;
  readonly moved: jest.Mock<Promise<AtlasMoveActionResult>, [string, string | null, boolean?]>;
  readonly confirmMove: jest.Mock<Promise<boolean>, [string]>;
  readonly submitted: jest.Mock<Promise<AtlasCopilotSubmitResult>, [string, string?]>;
  readonly readCopilot: jest.Mock<Promise<AtlasCopilotStatusResult>, [string]>;
  readonly claimDriver: jest.Mock<Promise<AtlasActionResult>, [string, string]>;
  emit(state: WorldState): void;
  subscriberCount(): number;
  unmount(): void;
}

function mountHarness(
  projection: AtlasProjection,
  state = makeState(),
  drivers: readonly ProjectDriverState[] = [],
): Harness {
  const commands: HudCommand[] = [];
  const subscribers = new Set<(state: WorldState) => void>();
  const archived = jest.fn(async (_id: string, _value: boolean): Promise<AtlasActionResult> => ({ ok: true }));
  const added = jest.fn(async (): Promise<AtlasActionResult> => ({ ok: true }));
  const moved = jest.fn(async (_unit: string, _target: string | null, _force?: boolean): Promise<AtlasMoveActionResult> => ({ ok: true }));
  const confirmMove = jest.fn(async (_message: string): Promise<boolean> => true);
  const submitted = jest.fn(async (prompt: string, _confirmationId?: string): Promise<AtlasCopilotSubmitResult> => ({
    kind: 'rejected', requestId: 'req_default', error: `未配置：${prompt}`,
  }));
  const readCopilot = jest.fn(async (_requestId: string): Promise<AtlasCopilotStatusResult> => {
    throw new Error('未配置副驾状态');
  });
  const claimDriver = jest.fn(async (_instanceId: string, _driver: string): Promise<AtlasActionResult> => ({ ok: true }));
  const port: AtlasScreenPort = {
    canAddProject: true,
    read: jest.fn(async () => projection),
    addProject: added,
    setArchived: archived,
    moveAgent: moved,
    submitCopilot: submitted,
    readCopilot,
    readDrivers: jest.fn(async () => drivers),
    claimDriver,
  };
  const unbindMove = bindAtlasAgentMoveCommands(port, confirmMove);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const mounted = mountAtlasScreen({
    port,
    dispatch: (command) => commands.push(command),
    subscribe: (handler) => {
      subscribers.add(handler);
      handler(state);
      return () => subscribers.delete(handler);
    },
  }, host);
  return {
    screen: mounted.element,
    commands,
    port,
    archived,
    added,
    moved,
    confirmMove,
    submitted,
    readCopilot,
    claimDriver,
    emit: (next) => subscribers.forEach((handler) => handler(next)),
    subscriberCount: () => subscribers.size,
    unmount: () => { unbindMove(); mounted.unmount(); host.remove(); },
  };
}

function q<T extends HTMLElement>(screen: StratAtlasScreenElement, selector: string): T | null {
  const resolved = selector.startsWith('[') || selector.startsWith('.')
    ? selector
    : `[data-role="${selector}"]`;
  return screen.shadowRoot?.querySelector<T>(resolved) ?? null;
}

function qa<T extends HTMLElement>(screen: StratAtlasScreenElement, selector: string): T[] {
  return Array.from(screen.shadowRoot?.querySelectorAll<T>(selector) ?? []);
}

async function flush(): Promise<void> {
  for (let index = 0; index < 6; index += 1) await Promise.resolve();
}

function dragUnit(source: HTMLElement, target: HTMLElement): void {
  const values = new Map<string, string>();
  const dataTransfer = {
    effectAllowed: 'move',
    setData: (kind: string, value: string) => { values.set(kind, value); },
    getData: (kind: string) => values.get(kind) ?? '',
  } as unknown as DataTransfer;
  const start = new Event('dragstart', { bubbles: true, cancelable: true });
  Object.defineProperty(start, 'dataTransfer', { value: dataTransfer });
  source.dispatchEvent(start);
  const drop = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(drop, 'dataTransfer', { value: dataTransfer });
  target.dispatchEvent(drop);
}

const restoreGlobals: Array<() => void> = [];

function replaceGlobal<T>(key: string, value: T): void {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  restoreGlobals.push(() => {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  });
}

function stubAnimationFrame(): {
  readonly request: jest.Mock<number, [FrameRequestCallback]>;
  readonly cancel: jest.Mock<void, [number]>;
  runFrame(): void;
} {
  let nextId = 1;
  const callbacks = new Map<number, FrameRequestCallback>();
  const request = jest.fn((callback: FrameRequestCallback): number => {
    const id = nextId++;
    callbacks.set(id, callback);
    return id;
  });
  const cancel = jest.fn((id: number): void => { callbacks.delete(id); });
  replaceGlobal('requestAnimationFrame', request);
  replaceGlobal('cancelAnimationFrame', cancel);
  return {
    request,
    cancel,
    runFrame: () => {
      const pending = [...callbacks.values()];
      callbacks.clear();
      for (const callback of pending) callback(1_000);
    },
  };
}

function stubIntersectionObserver(): {
  emit(visibility: Readonly<Record<string, boolean>>): void;
} {
  let callback: IntersectionObserverCallback | null = null;
  let observer: IntersectionObserver | null = null;
  const targets = new Set<Element>();
  class MockIntersectionObserver {
    constructor(next: IntersectionObserverCallback) {
      callback = next;
      observer = this as unknown as IntersectionObserver;
    }
    observe(target: Element): void { targets.add(target); }
    unobserve(target: Element): void { targets.delete(target); }
    disconnect(): void { targets.clear(); }
  }
  replaceGlobal('IntersectionObserver', MockIntersectionObserver);
  return {
    emit: (visibility) => {
      const entries = [...targets]
        .filter((target) => Object.prototype.hasOwnProperty.call(
          visibility,
          (target as HTMLElement).dataset.instanceId ?? '',
        ))
        .map((target) => ({
          target,
          isIntersecting: visibility[(target as HTMLElement).dataset.instanceId ?? ''],
        } as IntersectionObserverEntry));
      if (callback && observer) callback(entries, observer);
    },
  };
}

describe('Atlas 纯视图模型', () => {
  it('有活跃任务 > 有未读 > 空闲 > 归档，且路径有可读缩写', () => {
    const projection = projectionWith(
      input('idle', [], []),
      input('archived', [], [], { instance: instance('archived', { archived: true, status: 'archived' }) }),
      input('unread', [], [], { unreadNotificationCount: 2 }),
      input('working', [unit('worker', 'working', { status: 'busy' })], [task('work', 'worker', 'working')]),
    );
    const model = resolveAtlasViewModel(projection, makeState(), true);
    expect([...model.cards, ...model.archivedCards].map((card) => card.instanceId)).toEqual([
      'working', 'unread', 'idle', 'archived',
    ]);
    expect(abbreviateAtlasPath('/Users/example/work/stratix-atlas-scene')).toBe('…/work/stratix-atlas-scene');
  });

  it('活跃项目超过 4 个时全部轻量降级；非活跃项目静态展示', () => {
    const inputs = ['a', 'b', 'c', 'd', 'e'].map((id) => input(
      id,
      [unit(id, id, { status: 'busy' })],
      [task(`task_${id}`, id, id)],
    ));
    const model = resolveAtlasViewModel(projectionWith(...inputs), makeState());
    expect(model.cards.every((card) => card.renderMode === 'light')).toBe(true);
    const staticModel = resolveAtlasViewModel(projectionWith(input('idle', [], [])), makeState());
    expect(staticModel.cards[0]?.renderMode).toBe('static');
  });
});

describe('Atlas 组件', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    jest.useRealTimers();
    while (restoreGlobals.length > 0) restoreGlobals.pop()?.();
  });

  it('Atlas 态进设置屏的入口在头部工具条', async () => {
    const h = mountHarness(projectionWith(input('alpha', [], [])));
    await h.screen.refresh();
    const settings = q<HTMLButtonElement>(h.screen, 'settings');
    expect(settings?.textContent).toBe('设置');
    expect(settings?.dataset.action).toBe('settings');
    expect(q(h.screen, 'copilot-settings')).toBeNull();
    // 工具条顺序：添加项目 · 刷新 · 设置 · 显示已归档
    expect(qa<HTMLElement>(h.screen, '.toolbar > *').map((node) => node.textContent?.trim())).toEqual([
      '添加项目', '刷新', '设置', '显示已归档',
    ]);
    settings?.click();
    expect(h.commands).toContainEqual({ type: 'ui.navigate', screen: 'settings' });
    h.unmount();
  });

  it('外部 driver 在项目卡上以紧凑徽标提示；交还入口在 RTS 画布副驾工具栏', async () => {
    const h = mountHarness(
      projectionWith(input('alpha', [], []), input('beta', [], [])),
      makeState(),
      [{ instanceId: 'alpha', driver: 'xunji:main', updatedAt: 42 }],
    );
    await h.screen.refresh();
    expect(q(h.screen, 'external-driver-badge')?.textContent).toContain('xunji:main');
    expect(q(h.screen, '[data-instance-id="alpha"] [data-role="external-driver-badge"]')?.textContent)
      .toContain('外部驱动 xunji:main');
    expect(qa(h.screen, '[data-role="external-driver-badge"]')).toHaveLength(1);
    expect(q(h.screen, 'driver-status')).toBeNull();
    expect(h.screen.shadowRoot?.querySelector('[data-action="claim-copilot"]')).toBeNull();
    expect(h.screen.shadowRoot?.textContent).not.toContain('当前由外部 agent 驱动');
    expect(h.screen.shadowRoot?.textContent).not.toContain('交还内置副驾');
    expect(h.claimDriver).not.toHaveBeenCalled();
    h.unmount();
  });

  it('两个以上项目同屏，各自 Agent 五色状态与计数来自自己的 Instance', async () => {
    const alphaUnits = [unit('alpha-worker', 'alpha', { status: 'busy' })];
    const betaUnits = [unit('beta-failed', 'beta', { status: 'error' })];
    const projection = projectionWith(
      input('alpha', alphaUnits, [task('alpha-task', 'alpha-worker', 'alpha')], { unreadNotificationCount: 3 }),
      input('beta', betaUnits, [task('beta-task', 'beta-failed', 'beta', {
        status: 'failed', endedAt: NOW - 500,
      })]),
    );
    const h = mountHarness(projection);
    await h.screen.refresh();

    const cards = qa(h.screen, '[data-role="project-card"]');
    expect(cards).toHaveLength(2);
    const alpha = cards.find((card) => card.dataset.instanceId === 'alpha')!;
    const beta = cards.find((card) => card.dataset.instanceId === 'beta')!;
    expect(alpha.querySelector('.unit')?.getAttribute('data-status')).toBe('executing');
    expect(alpha.querySelector('.unit')?.getAttribute('data-status-color')).toBe('green');
    expect(beta.querySelector('.unit')?.getAttribute('data-status')).toBe('failed');
    expect(beta.querySelector('.unit')?.getAttribute('data-status-color')).toBe('red');
    expect(alpha.textContent).toContain('活跃任务 1');
    expect(alpha.textContent).toContain('未读 3');
    expect(beta.textContent).toContain('Agent 1');
    expect(alpha.textContent).not.toContain('beta-failed');
    h.unmount();
  });

  it('点项目格只派 project.enter；activeInstanceId 由 core 回报后才改变展示上下文', async () => {
    const h = mountHarness(projectionWith(input('alpha', [], [])));
    await h.screen.refresh();
    q<HTMLElement>(h.screen, '[data-role="project-card"]')?.click();
    expect(h.commands).toEqual([{ type: 'project.enter', instanceId: 'alpha' }]);
    // 组件不越权写 activeInstanceId；后续由组合根卸载 Atlas、world 切战场。
    expect(h.commands).toHaveLength(1);
    h.unmount();
  });

  it('双击项目格只进入一次，并携带当前任务地块给镜头推进事件', async () => {
    const h = mountHarness(projectionWith(input(
      'alpha',
      [unit('worker', 'alpha', { status: 'busy' })],
      [],
    )), makeState({
      tasks: [task('task_current', 'worker', 'alpha')],
    }));
    await h.screen.refresh();
    const focused: unknown[] = [];
    h.screen.addEventListener(ATLAS_FOCUS_EVENT, (event) => {
      focused.push((event as CustomEvent).detail);
    });
    const card = q<HTMLElement>(h.screen, '[data-role="project-card"]')!;
    expect(card.dataset.taskId).toBe('task_current');
    card.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    card.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
    card.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2, cancelable: true }));
    expect(h.commands).toEqual([{ type: 'project.enter', instanceId: 'alpha' }]);
    expect(focused).toEqual([{ instanceId: 'alpha', taskId: 'task_current' }]);
    h.unmount();
  });

  it('归档项目默认收起，展开后可取消归档，原摘要数据没有被修改', async () => {
    const projection = projectionWith(
      input('visible', [], []),
      input('archived', [unit('kept-agent', 'archived')], [], {
        instance: instance('archived', { archived: true, status: 'archived' }),
        unreadNotificationCount: 9,
      }),
    );
    const before = projection.instances.find((item) => item.instanceId === 'archived');
    const h = mountHarness(projection);
    await h.screen.refresh();
    expect(qa(h.screen, '[data-role="project-card"]').map((card) => card.dataset.instanceId)).toEqual(['visible']);
    expect(q(h.screen, 'archived-section')?.hidden).toBe(true);
    expect(projection.instances.find((item) => item.instanceId === 'archived')).toBe(before);
    expect(before?.units[0]?.name).toBe('kept-agent');
    expect(before?.unreadNotificationCount).toBe(9);

    const toggle = q<HTMLInputElement>(h.screen, 'show-archived')!;
    toggle.checked = true;
    toggle.dispatchEvent(new Event('change', { bubbles: true }));
    expect(q(h.screen, 'archived-section')?.hidden).toBe(false);
    const archivedCard = q(h.screen, '[data-instance-id="archived"][data-role="project-card"]')!;
    expect(archivedCard.textContent).toContain('数据保留');
    expect(archivedCard.textContent).toContain('kept-agent');
    q<HTMLButtonElement>(h.screen, '[data-action="unarchive"]')?.click();
    await flush();
    expect(h.archived).toHaveBeenCalledWith('archived', false);
    h.unmount();
  });

  it('添加项目与归档都走真端口；归档动作不伪装成进入或删除', async () => {
    const h = mountHarness(projectionWith(input('alpha', [], [])));
    await h.screen.refresh();
    q<HTMLButtonElement>(h.screen, 'add')?.click();
    await flush();
    expect(h.added).toHaveBeenCalledTimes(1);
    q<HTMLButtonElement>(h.screen, '[data-action="archive"]')?.click();
    await flush();
    expect(h.archived).toHaveBeenCalledWith('alpha', true);
    expect(h.commands).toEqual([]);
    h.unmount();
  });

  it('待分配区显示未归属 Agent，并沿用 core 状态色', async () => {
    const state = makeState({
      units: [
        unit('free', null, { status: 'busy' }),
        unit('owned', 'alpha'),
      ],
      tasks: [],
    });
    const h = mountHarness(projectionWith(input('alpha', [unit('owned', 'alpha')], [])), state);
    await h.screen.refresh();
    const pool = q(h.screen, 'unassigned')!;
    expect(pool.textContent).toContain('free');
    expect(pool.textContent).not.toContain('owned');
    expect(pool.querySelector('.unit')?.getAttribute('data-status-color')).toBe('green');
    h.unmount();
  });

  it('拖拽与移动端口走同一请求通路；执行中取消不强停，确认后才带 force 重试', async () => {
    const projection = projectionWith(
      input('alpha', [unit('worker', 'alpha', { status: 'busy' })], [task('work', 'worker', 'alpha')]),
      input('beta', [], []),
    );
    const h = mountHarness(projection);
    await h.screen.refresh();
    const alpha = q(h.screen, '[data-instance-id="alpha"][data-role="project-card"]')!;
    const beta = q(h.screen, '[data-instance-id="beta"][data-role="project-card"]')!;
    const worker = alpha.querySelector<HTMLElement>('[data-role="unit"]')!;

    h.moved.mockResolvedValueOnce({ ok: false, requiresConfirmation: true, error: '是否强制停止当前工作？' });
    h.confirmMove.mockResolvedValueOnce(false);
    dragUnit(worker, beta);
    await flush();
    expect(h.moved).toHaveBeenCalledTimes(1);
    expect(h.moved).toHaveBeenLastCalledWith('unit_worker', 'beta', false);
    expect(q(h.screen, 'status')?.textContent).toContain('保持原归属');

    h.moved.mockClear();
    h.moved
      .mockResolvedValueOnce({ ok: false, requiresConfirmation: true, error: '是否强制停止当前工作？' })
      .mockResolvedValueOnce({ ok: true });
    h.confirmMove.mockResolvedValueOnce(true);
    const currentWorker = q<HTMLElement>(h.screen, '[data-instance-id="alpha"] [data-role="unit"]')!;
    const currentBeta = q<HTMLElement>(h.screen, '[data-instance-id="beta"][data-role="project-card"]')!;
    dragUnit(currentWorker, currentBeta);
    await flush();
    expect(h.moved.mock.calls).toEqual([
      ['unit_worker', 'beta', false],
      ['unit_worker', 'beta', true],
    ]);
    expect(h.confirmMove).toHaveBeenCalledTimes(2);
    h.unmount();
  });

  it('目录丢失与异常如实显示且禁止进入；卸载释放订阅', async () => {
    const h = mountHarness(projectionWith(input('lost', [], [], { directoryMissing: true, serviceError: true })));
    await h.screen.refresh();
    const card = q(h.screen, '[data-role="project-card"]')!;
    expect(card.textContent).toContain('目录丢失');
    expect(card.textContent).toContain('服务异常');
    expect(q<HTMLButtonElement>(h.screen, 'enter')?.disabled).toBe(true);
    expect(h.subscriberCount()).toBe(1);
    h.unmount();
    expect(h.subscriberCount()).toBe(0);
  });

  it('元素真实注册为 strat-atlas-screen，且 HUD 实现没有 Phaser 依赖', async () => {
    const h = mountHarness(projectionWith(input('alpha', [], [])));
    await h.screen.refresh();
    expect(h.screen.tagName.toLowerCase()).toBe(ATLAS_SCREEN_TAG);
    for (const file of ['atlas-screen.ts', 'atlas-catalog.ts']) {
      const source = fs.readFileSync(path.join(__dirname, '..', 'screens', file), 'utf8');
      expect(source).not.toMatch(/from\s+['"]phaser|src\/world/);
    }
    // 双皮肤只换 --srf-* token，组件不携带固定十六进制色。
    expect(h.screen.shadowRoot?.querySelector('style')?.textContent).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    h.unmount();
  });

  it('非活跃项目只有静态缩略图：无 RAF 循环，30s 才重读并更新摘要', async () => {
    jest.useFakeTimers();
    const raf = stubAnimationFrame();
    let current = projectionWith(input(
      'idle',
      [unit('busy-without-task', 'idle', { status: 'busy' })],
      [],
    ));
    const h = mountHarness(current);
    const read = h.port.read as jest.MockedFunction<AtlasScreenPort['read']>;
    read.mockImplementation(async () => current);
    await h.screen.refresh();
    read.mockClear();

    const card = q(h.screen, '[data-role="project-card"]')!;
    expect(card.dataset.renderMode).toBe('static');
    expect(card.querySelector('[data-role="battlefield"]')?.getAttribute('data-thumbnail')).toBe('static');
    expect(card.querySelector('.unit')?.getAttribute('data-status')).toBe('executing');
    expect(h.screen.renderStats).toMatchObject({ liveCards: 0, staticCards: 1, liveFrames: 0 });
    expect(raf.request).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(ATLAS_STATIC_REFRESH_MS - 1);
    expect(read).not.toHaveBeenCalled();
    current = projectionWith(input('idle', [], [], { projectName: '三十秒后的摘要' }));
    await jest.advanceTimersByTimeAsync(1);
    await flush();
    expect(read).toHaveBeenCalledTimes(1);
    expect(q(h.screen, 'project-name')?.textContent).toBe('三十秒后的摘要');
    expect(h.screen.renderStats.staticRefreshes).toBe(1);
    expect(raf.request).not.toHaveBeenCalled();
    h.unmount();
  });

  it('活跃数超过 4 全部变轻量卡片，回落后实时与静态形态自动恢复', async () => {
    const raf = stubAnimationFrame();
    const inputs = ['a', 'b', 'c', 'd', 'e'].map((id) => input(
      id,
      [unit(id, id, { status: 'busy' })],
      [task(`task_${id}`, id, id)],
    ));
    const h = mountHarness(projectionWith(...inputs));
    await h.screen.refresh();
    const cards = qa(h.screen, '[data-role="project-card"]');
    expect(cards).toHaveLength(5);
    expect(cards.every((card) => card.dataset.renderMode === 'light')).toBe(true);
    expect(cards.every((card) => card.querySelector('[data-role="battlefield"]') === null)).toBe(true);
    expect(cards.every((card) => card.querySelector('.unit') === null)).toBe(true);
    expect(cards.every((card) => card.querySelector('.status-dot') !== null)).toBe(true);
    expect(h.screen.renderStats).toMatchObject({ lightCards: 5, liveCards: 0, staticCards: 0 });
    expect(raf.request).not.toHaveBeenCalled();

    const recovered = projectionWith(
      ...inputs.slice(0, 4),
      input('idle', [unit('rest', 'idle')], []),
    );
    const read = h.port.read as jest.MockedFunction<AtlasScreenPort['read']>;
    read.mockResolvedValue(recovered);
    await h.screen.refresh();
    const byId = new Map(qa(h.screen, '[data-role="project-card"]')
      .map((card) => [card.dataset.instanceId, card]));
    expect(['a', 'b', 'c', 'd'].every((id) => byId.get(id)?.dataset.renderMode === 'live')).toBe(true);
    expect(byId.get('idle')?.dataset.renderMode).toBe('static');
    expect(h.screen.renderStats).toMatchObject({ lightCards: 0, liveCards: 4, staticCards: 1 });
    expect(raf.request).toHaveBeenCalledTimes(1);
    raf.runFrame();
    expect(h.screen.renderStats.liveFrames).toBe(1);
    h.unmount();
  });

  it('视口外只保留摘要，不建战场/单位节点，也不给屏外活跃项目开实时循环', async () => {
    const io = stubIntersectionObserver();
    const raf = stubAnimationFrame();
    const h = mountHarness(projectionWith(
      input('active', [unit('worker', 'active', { status: 'busy' })], [task('work', 'worker', 'active')]),
      input('idle', [unit('rest', 'idle')], []),
    ));
    await h.screen.refresh();

    expect(h.screen.renderStats).toMatchObject({ viewportSummaries: 2, liveCards: 0, staticCards: 0 });
    expect(qa(h.screen, '[data-role="battlefield"]')).toHaveLength(0);
    expect(raf.request).not.toHaveBeenCalled();

    io.emit({ active: false, idle: true });
    const offscreen = q(h.screen, '[data-instance-id="active"][data-role="project-card"]')!;
    expect(offscreen.dataset.viewport).toBe('outside');
    expect(offscreen.dataset.renderDetail).toBe('summary');
    expect(offscreen.querySelector('[data-role="battlefield"]')).toBeNull();
    expect(offscreen.querySelector('.unit')).toBeNull();
    expect(offscreen.textContent).toContain('活跃任务 1');
    expect(q(h.screen, '[data-instance-id="idle"][data-role="project-card"]')?.dataset.renderDetail).toBe('full');
    expect(h.screen.renderStats).toMatchObject({ viewportSummaries: 1, liveCards: 0, staticCards: 1 });
    expect(raf.request).not.toHaveBeenCalled();

    io.emit({ active: true, idle: false });
    expect(q(h.screen, '[data-instance-id="active"][data-role="project-card"]')?.dataset.renderDetail).toBe('full');
    expect(h.screen.renderStats).toMatchObject({ viewportSummaries: 1, liveCards: 1, staticCards: 0 });
    expect(raf.request).toHaveBeenCalledTimes(1);

    io.emit({ active: false });
    expect(h.screen.renderStats.liveCards).toBe(0);
    expect(raf.cancel).toHaveBeenCalled();
    h.unmount();
  });
});

describe('Atlas 下掉全局副驾大面板（task_222 R3）', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    jest.useRealTimers();
    while (restoreGlobals.length > 0) restoreGlobals.pop()?.();
  });

  it('shadow root 与样式表里不再有副驾面板的任何部件，元素上也没有 copilotOutput', async () => {
    const h = mountHarness(projectionWith(input('alpha', [], [])));
    await h.screen.refresh();
    const root = h.screen.shadowRoot!;
    expect(root.querySelector('.copilot')).toBeNull();
    for (const part of ['copilot-input', 'copilot-submit', 'copilot-output', 'driver-status', 'copilot-settings']) {
      expect(root.querySelector(`.${part}`)).toBeNull();
      expect(root.querySelector(`[data-role="${part}"]`)).toBeNull();
    }
    expect(root.querySelector('[data-action="copilot-settings"]')).toBeNull();
    expect(root.querySelector('[data-action="copilot-submit"]')).toBeNull();
    expect(root.querySelector('[data-action="claim-copilot"]')).toBeNull();
    expect(root.querySelector('textarea')).toBeNull();
    const style = root.querySelector('style')?.textContent ?? '';
    expect(style).not.toMatch(/\.copilot|\.driver-status/);
    expect(style).not.toContain('textarea');
    expect('copilotOutput' in h.screen).toBe(false);
    expect((h.screen as unknown as Record<string, unknown>).copilotOutput).toBeUndefined();
    h.unmount();
  });

  it('页面文字里不再出现「全局副驾」与输入框提示语；外部 driver 只剩项目卡徽标', async () => {
    const h = mountHarness(projectionWith(input('alpha', [], [])), makeState(), [
      { instanceId: 'alpha', driver: 'xunji:main', updatedAt: 42 },
    ]);
    await h.screen.refresh();
    const text = h.screen.shadowRoot?.textContent ?? '';
    expect(text).not.toContain('全局副驾');
    expect(text).not.toContain('告诉全局副驾要完成的工作');
    expect(text).not.toContain('配置模型与副驾');
    for (const textarea of qa<HTMLTextAreaElement>(h.screen, 'textarea')) {
      expect(textarea.placeholder).not.toContain('告诉全局副驾要完成的工作');
    }
    expect(text).toContain('外部驱动 xunji:main');
    h.unmount();
  });

  it('端口即使带 submitCopilot / readCopilot，挂载并刷新一轮后 Atlas 屏也不提交、不轮询', async () => {
    jest.useFakeTimers();
    const h = mountHarness(projectionWith(input('alpha', [], [])));
    await h.screen.refresh();
    await flush();
    // 越过原 500ms 轮询节拍与 30s 静态重读节拍：两个副驾口与收回口都不应被碰。
    await jest.advanceTimersByTimeAsync(ATLAS_STATIC_REFRESH_MS + 5_000);
    await flush();
    expect(h.submitted).not.toHaveBeenCalled();
    expect(h.readCopilot).not.toHaveBeenCalled();
    expect(h.claimDriver).not.toHaveBeenCalled();
    h.unmount();
  });

  it('mountAtlasScreen → unmount 后再挂一次不抛错，生命周期仍完整', async () => {
    const first = mountHarness(projectionWith(input('alpha', [], [])));
    await first.screen.refresh();
    expect(qa(first.screen, '[data-role="project-card"]')).toHaveLength(1);
    expect(() => first.unmount()).not.toThrow();
    expect(first.screen.isConnected).toBe(false);
    expect(first.subscriberCount()).toBe(0);

    const second = mountHarness(projectionWith(input('alpha', [], [])));
    await expect(second.screen.refresh()).resolves.toBeUndefined();
    expect(qa(second.screen, '[data-role="project-card"]')).toHaveLength(1);
    expect(second.subscriberCount()).toBe(1);
    expect(() => second.unmount()).not.toThrow();
    expect(second.subscriberCount()).toBe(0);
  });
});
