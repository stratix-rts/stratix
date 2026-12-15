/**
 * @jest-environment jsdom
 */

jest.mock('phaser', () => {
  class Scene {
    constructor(_config?: unknown) {}
  }
  return {
    __esModule: true,
    default: { Scene, Scenes: { Events: { SHUTDOWN: 'shutdown' } } },
  };
});

import * as fs from 'fs';
import * as path from 'path';

import { emitCommand, onState, resetBus } from '../../core/bus';
import { createCharacterManager } from '../../core/character';
import { createCoreRuntime } from '../../core/runtime';
import { createStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import type { HudCommand, WorldState } from '../../core/types';
import { BattlefieldScene } from '../../world/scenes/BattlefieldScene';
import * as agentCatalog from '../panels/agent-catalog';
import { createOcclusionController, type OcclusionController } from '../layers/occlusion';
import {
  BATTLEFIELD_DISPATCH_OPEN_EVENT,
  BATTLEFIELD_DISPATCH_SUBMITTED_EVENT,
  mountBattlefieldDispatchDialog,
  type StratBattlefieldDispatchDialogElement,
} from '../components/battlefield-dispatch-dialog/battlefield-dispatch-dialog';

function makeState(partial: Partial<WorldState> = {}): WorldState {
  return {
    units: [
      { id: 'u1', name: '绘岚', characterId: 'c1', status: 'idle', missionId: null, power: 1 },
      { id: 'u2', name: '结绳', characterId: 'c2', status: 'idle', missionId: null, power: 1 },
    ],
    missions: [],
    selection: { unitIds: ['u1'], previewUnitIds: [], revision: 1 },
    characters: [
      { id: 'c1', name: '绘岚', persona: '视觉', level: 1, experience: 0, agentKind: 'kimi' },
      { id: 'c2', name: '结绳', persona: '实现', level: 1, experience: 0, agentKind: 'claude-code' },
    ],
    tasks: [],
    notices: [],
    links: [],
    messages: [],
    ...partial,
  };
}

interface Harness {
  readonly element: StratBattlefieldDispatchDialogElement;
  readonly commands: HudCommand[];
  readonly occlusion: OcclusionController;
  readonly container: HTMLElement;
  push(state: WorldState): void;
  unsubscribed(): boolean;
  unmount(): void;
}

function mount(state: WorldState = makeState()): Harness {
  const commands: HudCommand[] = [];
  let handler: ((state: WorldState) => void) | null = null;
  let unsubscribed = false;
  const occlusion = createOcclusionController({ document });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const { element, unmount } = mountBattlefieldDispatchDialog(
    {
      dispatch: (command) => { commands.push(command); },
      subscribe: (next) => {
        handler = next;
        next(state);
        return () => {
          unsubscribed = true;
          handler = null;
        };
      },
      occlusion,
    },
    container,
  );
  return {
    element,
    commands,
    occlusion,
    container,
    push: (next) => handler?.(next),
    unsubscribed: () => unsubscribed,
    unmount: () => {
      unmount();
      occlusion.destroy();
      container.remove();
    },
  };
}

function prompt(element: StratBattlefieldDispatchDialogElement): HTMLTextAreaElement {
  const node = element.shadowRoot?.querySelector<HTMLTextAreaElement>('[data-role="prompt"]');
  if (!node) throw new Error('派单框缺少 prompt 文本域');
  return node;
}

function action(element: StratBattlefieldDispatchDialogElement, name: string): HTMLButtonElement {
  const node = element.shadowRoot?.querySelector<HTMLButtonElement>(`[data-action="${name}"]`);
  if (!node) throw new Error(`派单框缺少动作：${name}`);
  return node;
}

beforeEach(() => {
  document.body.innerHTML = '';
  jest.restoreAllMocks();
  resetBus();
});

afterEach(() => {
  resetBus();
});

test('真实 BattlefieldScene 开框事件 → 已挂载派单框打开，坐标与单位来自手势', () => {
  const h = mount();
  const scene = new BattlefieldScene();
  (scene as unknown as { selectedUnitIds: readonly string[] }).selectedUnitIds = ['u1'];

  scene.openDispatchDialog({ x: 432, y: 288 });

  expect(h.element.opened).toBe(true);
  expect(h.element.shadowRoot?.querySelector('[data-role="subject"]')?.textContent).toContain('绘岚');
  expect(h.element.shadowRoot?.querySelector('[data-role="subject"]')?.textContent).toContain('(432, 288)');
  h.unmount();
});

test('承接人默认推荐首位，理由与预算三档均有可见文本', () => {
  const h = mount();
  h.element.open({ unitId: 'u1', x: 400, y: 400 });

  const assignees = Array.from(h.element.shadowRoot?.querySelectorAll<HTMLButtonElement>('[data-character-id]') ?? []);
  expect(assignees).toHaveLength(2);
  expect(assignees[0]?.dataset.characterId).toBe('c1');
  expect(assignees[0]?.getAttribute('aria-pressed')).toBe('true');
  expect(assignees[0]?.textContent).toContain('推荐');
  expect(assignees[0]?.textContent).toContain('空闲');

  const budgets = Array.from(h.element.shadowRoot?.querySelectorAll<HTMLButtonElement>('[data-budget-id]') ?? []);
  expect(budgets.map((node) => node.dataset.budgetId)).toEqual(['light', 'standard', 'generous']);
  expect(budgets.map((node) => node.textContent)).toEqual([
    '轻量 · 5 分钟 / 2,500 事件',
    '标准 · 10 分钟 / 10,000 事件',
    '充裕 · 20 分钟 / 40,000 事件',
  ]);
  expect(budgets[1]?.getAttribute('aria-pressed')).toBe('true');
  h.unmount();
});

test('提交走 buildTaskAssignCommand 同源构造，手动承接人与充裕预算进入 task.assign', () => {
  const build = jest.spyOn(agentCatalog, 'buildTaskAssignCommand');
  const h = mount();
  const submitted: unknown[] = [];
  window.addEventListener(BATTLEFIELD_DISPATCH_SUBMITTED_EVENT, (event) => {
    submitted.push((event as CustomEvent).detail);
  }, { once: true });
  h.element.open({ unitId: 'u1', x: 400, y: 400 });
  prompt(h.element).value = '  补齐派单交互测试  ';
  h.element.shadowRoot?.querySelector<HTMLButtonElement>('[data-character-id="c2"]')?.click();
  h.element.shadowRoot?.querySelector<HTMLButtonElement>('[data-budget-id="generous"]')?.click();

  action(h.element, 'submit').click();

  expect(build).toHaveBeenCalledWith('c1', '  补齐派单交互测试  ', 'c2');
  expect(h.commands).toEqual([{
    type: 'task.assign',
    characterId: 'c1',
    targetCharacterId: 'c2',
    prompt: '补齐派单交互测试',
    timeoutMs: 1_200_000,
    maxOutputEvents: 40_000,
  }]);
  expect(submitted).toEqual([{ unitId: 'u1', x: 400, y: 400 }]);
  expect(h.element.opened).toBe(false);
  h.unmount();
});

test('空 prompt 本地拒绝：不发命令、不假装成功，派单框保持打开', () => {
  const h = mount();
  h.element.open({ unitId: 'u1', x: 400, y: 400 });
  prompt(h.element).value = '   ';

  action(h.element, 'submit').click();

  expect(h.commands).toHaveLength(0);
  expect(h.element.opened).toBe(true);
  expect(h.element.shadowRoot?.querySelector('[data-role="error"]')?.textContent).toContain('填写任务指令');
  h.unmount();
});

test('没有候选承接人时提交禁用；状态广播出现候选人后默认选中首位', () => {
  const h = mount(makeState({ characters: [] }));
  h.element.open({ unitId: 'u1', x: 400, y: 400 });
  expect(action(h.element, 'submit').disabled).toBe(true);

  h.push(makeState());

  expect(action(h.element, 'submit').disabled).toBe(false);
  expect(h.element.shadowRoot?.querySelector('[data-character-id="c1"]')?.getAttribute('aria-pressed')).toBe('true');
  h.unmount();
});

test('ESC 与点遮罩均可关闭，occlusion 登记同步出栈', () => {
  const h = mount();
  h.element.open({ unitId: 'u1', x: 400, y: 400 });
  expect(h.occlusion.state.activeModal).toBe('battlefield-dispatch-dialog');
  expect(h.occlusion.closeTopModal()).toBe(true);
  expect(h.element.opened).toBe(false);

  h.element.open({ unitId: 'u1', x: 400, y: 400 });
  const backdrop = h.element.shadowRoot?.querySelector<HTMLElement>('[data-role="backdrop"]');
  backdrop?.click();
  expect(h.element.opened).toBe(false);
  expect(h.occlusion.state.modals).not.toContain('battlefield-dispatch-dialog');
  h.unmount();
});

test('卸载撤订阅与开框监听，后续 DOM 事件不会重开派单框', () => {
  const h = mount();
  h.element.open({ unitId: 'u1', x: 400, y: 400 });
  h.unmount();
  expect(h.unsubscribed()).toBe(true);

  window.dispatchEvent(new CustomEvent(BATTLEFIELD_DISPATCH_OPEN_EVENT, {
    detail: { unitId: 'u1', x: 1, y: 2 },
  }));

  expect(h.container.querySelector('strat-battlefield-dispatch-dialog')).toBeNull();
});

test('重复挂载各自订阅，成对卸载后监听清零', () => {
  const handlers = new Set<(state: WorldState) => void>();
  const container = document.createElement('div');
  document.body.appendChild(container);
  const deps = {
    dispatch: (_command: HudCommand): void => undefined,
    subscribe: (handler: (state: WorldState) => void): (() => void) => {
      handlers.add(handler);
      handler(makeState());
      return () => { handlers.delete(handler); };
    },
  };
  const first = mountBattlefieldDispatchDialog(deps, container);
  const second = mountBattlefieldDispatchDialog(deps, container);
  expect(handlers.size).toBe(2);

  first.unmount();
  expect(handlers.size).toBe(1);
  second.unmount();
  expect(handlers.size).toBe(0);
  container.remove();
});

test('main-entry 战场对话框装配段并行挂载派单框，卸载段成对回收', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '..', '..', 'app', 'main', 'main-entry.ts'),
    'utf8',
  );
  expect(source.match(/mountBattlefieldDispatchDialog\(/g)).toHaveLength(2);
  expect(source.match(/unmountBattlefieldDispatchDialog\(\)/g)).toHaveLength(1);
  const mount = source.indexOf('const { unmount: unmountBattlefieldDispatchDialog } = mountBattlefieldDispatchDialog(');
  const unmount = source.indexOf('unmountBattlefieldDispatchDialog();');
  expect(mount).toBeGreaterThan(source.indexOf('mountBattlefieldTaskDialog('));
  expect(unmount).toBeGreaterThan(source.indexOf('unmountBattlefieldTaskDialog();'));
  const assembly = source.slice(mount, source.indexOf('const stopBattlefieldTaskEvents', mount));
  expect(assembly).toContain('dispatch: (command) => adapter.dispatch(command)');
  expect(assembly).toContain('subscribe: (handler) => adapter.subscribe(handler)');
  expect(assembly).toContain('occlusion: occlusionController');
  expect(assembly).toContain('hudSide');
});

test('真实 core 闭环：派单框提交后 WorldState.tasks 新增 queued 任务与预算', () => {
  const store = createStore();
  const characters = createCharacterManager({ store });
  const tasks = createTaskManager({ store });
  const created = characters.createCharacter({ name: '绘岚', agentKind: 'kimi', skinId: 'skin-default' });
  if (!created.ok) throw new Error('测试角色建档失败');
  const unit = store.getState().units.find((item) => item.characterId === created.character.id);
  if (!unit) throw new Error('测试角色没有单位投影');
  const runtime = createCoreRuntime({ store, task: tasks });
  const stopRuntime = runtime.start();
  const { element, unmount } = mountBattlefieldDispatchDialog(
    { dispatch: emitCommand, subscribe: onState },
    document.body,
  );
  try {
    emitCommand({ type: 'unit.select', unitIds: [unit.id], mode: 'set' });
    const scene = new BattlefieldScene();
    (scene as unknown as { selectedUnitIds: readonly string[] }).selectedUnitIds = [unit.id];
    scene.openDispatchDialog({ x: 512, y: 320 });
    prompt(element).value = '验证真实派单闭环';

    action(element, 'submit').click();

    const queued = store.getState().tasks ?? [];
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({
      characterId: created.character.id,
      prompt: '验证真实派单闭环',
      status: 'queued',
      timeoutMs: 600_000,
      maxOutputEvents: 10_000,
    });
  } finally {
    unmount();
    stopRuntime();
  }
});
