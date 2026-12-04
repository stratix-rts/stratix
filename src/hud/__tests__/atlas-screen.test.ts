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

  it('未配置模型时也有可见引导入口，点击进入既有设置屏', async () => {
    const h = mountHarness(projectionWith(input('alpha', [], [])));
    await h.screen.refresh();
    const guide = q<HTMLButtonElement>(h.screen, 'copilot-settings');
    expect(guide?.textContent).toContain('配置模型与副驾');
    guide?.click();
    expect(h.commands).toContainEqual({ type: 'ui.navigate', screen: 'settings' });
    h.unmount();
  });

  it('外部 driver 活跃时明确显示内置副驾只读，并可显式交还驱动权', async () => {
    const h = mountHarness(
      projectionWith(input('alpha', [], []), input('beta', [], [])),
      makeState(),
      [{ instanceId: 'alpha', driver: 'xunji:main', updatedAt: 42 }],
    );
    await h.screen.refresh();
    const notice = q(h.screen, 'driver-status');
    expect(notice?.hidden).toBe(false);
    expect(notice?.textContent).toContain('当前由外部 agent 驱动');
    expect(notice?.textContent).toContain('ALPHA（xunji:main）');
    expect(notice?.textContent).toContain('只读观察与解释');
    expect(q(h.screen, 'external-driver-badge')?.textContent).toContain('xunji:main');

    const reclaim = h.screen.shadowRoot?.querySelector<HTMLButtonElement>('[data-action="claim-copilot"]');
    reclaim?.click();
    await flush();
    expect(h.claimDriver).toHaveBeenCalledWith('alpha', 'ui-copilot');
    h.unmount();
  });

  it('全局文本框先确认模糊路由，确认后在原处展示全局结果摘要', async () => {
    const h = mountHarness(projectionWith(input('alpha', [], [])));
    await h.screen.refresh();
    h.submitted.mockResolvedValueOnce({
      kind: 'confirmation-required',
      requestId: 'req_confirm',
      question: '我理解为 Alpha 项目的「修一下接口」，对吗？',
      candidates: [{ instanceId: 'alpha', projectId: 'spx_alpha', projectName: 'Alpha' }],
      proposedSegments: [{
        prompt: '修一下接口',
        target: { instanceId: 'alpha', projectId: 'spx_alpha', projectName: 'Alpha' },
        routeReason: 'description',
        dependsOn: null,
      }],
    });
    const inputEl = q<HTMLTextAreaElement>(h.screen, 'copilot-input')!;
    inputEl.value = '修一下接口';
    inputEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await flush();
    expect(h.submitted).toHaveBeenNthCalledWith(1, '修一下接口', undefined);
    expect(h.screen.copilotOutput).toContain('确认前不会派单');
    expect(h.commands).toEqual([]);

    h.submitted.mockResolvedValueOnce({
      kind: 'dispatched',
      requestId: 'req_confirm',
      done: true,
      reply: 'Atlas 全局回复（已汇总）\n- Alpha（已完成）：接口已修复',
      segments: [{
        segmentId: 'req_confirm_segment_1',
        prompt: '修一下接口',
        target: { instanceId: 'alpha', projectId: 'spx_alpha', projectName: 'Alpha' },
        routeReason: 'description',
        dependsOn: null,
        dependsOnTaskId: null,
        taskId: 'task_alpha',
        characterId: 'agent-alpha',
        characterName: 'Agent Alpha',
        status: 'completed',
        summary: '接口已修复',
      }],
    });
    inputEl.value = '对';
    inputEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await flush();
    expect(h.submitted).toHaveBeenNthCalledWith(2, '对', 'req_confirm');
    expect(h.screen.copilotOutput).toContain('Alpha（已完成）：接口已修复');
    expect(h.readCopilot).not.toHaveBeenCalled();
    expect(h.commands).toEqual([]);
    h.unmount();
  });

  it('在办任务不长期占用提交请求；轮询到终态后原处更新全局回复', async () => {
    jest.useFakeTimers();
    const h = mountHarness(projectionWith(input('alpha', [], [])));
    await h.screen.refresh();
    const queued: AtlasCopilotStatusResult = {
      kind: 'dispatched',
      requestId: 'req_poll',
      done: false,
      reply: 'Atlas 全局回复（执行中）\n- Alpha（排队中）：排队中',
      segments: [{
        segmentId: 'req_poll_segment_1', prompt: 'Alpha 修接口',
        target: { instanceId: 'alpha', projectId: 'spx_alpha', projectName: 'Alpha' },
        routeReason: 'explicit', dependsOn: null, dependsOnTaskId: null,
        taskId: 'task_poll', characterId: 'agent-alpha', characterName: 'Agent Alpha',
        status: 'queued', summary: '',
      }],
    };
    h.submitted.mockResolvedValueOnce(queued);
    h.readCopilot.mockResolvedValueOnce({
      ...queued,
      done: true,
      reply: 'Atlas 全局回复（已汇总）\n- Alpha（已完成）：接口与测试均完成',
      segments: [{ ...queued.segments[0]!, status: 'completed', summary: '接口与测试均完成' }],
    });
    const inputEl = q<HTMLTextAreaElement>(h.screen, 'copilot-input')!;
    inputEl.value = 'Alpha 修接口';
    q<HTMLButtonElement>(h.screen, 'copilot-submit')!.click();
    await flush();
    expect(h.screen.copilotOutput).toContain('执行中');
    expect(h.readCopilot).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(500);
    await flush();
    expect(h.readCopilot).toHaveBeenCalledWith('req_poll');
    expect(h.screen.copilotOutput).toContain('Alpha（已完成）：接口与测试均完成');
    h.unmount();
  });

  it('Atlas 的 / 输入不被副驾吞掉，原命令直发语义保持分离', async () => {
    const h = mountHarness(projectionWith(input('alpha', [], [])));
    await h.screen.refresh();
    const inputEl = q<HTMLTextAreaElement>(h.screen, 'copilot-input')!;
    inputEl.value = '/help';
    inputEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await flush();
    expect(h.submitted).not.toHaveBeenCalled();
    expect(h.screen.copilotOutput).toContain('项目内命令面板');
    expect(h.commands).toEqual([]);
    h.unmount();
  });

  it('常驻会话回复回到结果区；规则降级时界面显示原因', async () => {
    const h = mountHarness(projectionWith(input('alpha', [], [])));
    await h.screen.refresh();
    const inputEl = q<HTMLTextAreaElement>(h.screen, 'copilot-input')!;
    h.submitted.mockResolvedValueOnce({
      kind: 'responded', requestId: 'req_session', done: true,
      reply: 'Alpha 有 1 个可承接 Agent，已创建任务 task_alpha',
      mode: 'session', sessionId: 'session_alpha',
    });
    inputEl.value = '查询 Alpha 并派单';
    q<HTMLButtonElement>(h.screen, 'copilot-submit')!.click();
    await flush();
    expect(h.screen.copilotOutput).toContain('常驻会话 · 全局 MCP');
    expect(h.screen.copilotOutput).toContain('已创建任务 task_alpha');
    expect(h.readCopilot).not.toHaveBeenCalled();

    h.submitted.mockResolvedValueOnce({
      kind: 'rejected', requestId: 'req_fallback', error: '当前没有可接收任务的项目',
      mode: 'rules', degraded: true, degradationReason: '未检测到可用的本机 Kimi CLI',
    });
    inputEl.value = '继续处理';
    q<HTMLButtonElement>(h.screen, 'copilot-submit')!.click();
    await flush();
    expect(h.screen.copilotOutput).toContain('已降级为规则路由');
    expect(h.screen.copilotOutput).toContain('未检测到可用的本机 Kimi CLI');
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
