/**
 * @jest-environment jsdom
 */

import { emitWorldEvent, onWorldEvent, resetBus } from '../../core/bus';
import { createStore } from '../../core/store';
import type {
  CharacterTask,
  HudCommand,
  ProjectInstanceView,
  ProjectView,
  UnitView,
  WorldEvent,
  WorldState,
} from '../../core/types';
import { createHudBusAdapter } from '../../hud/bridge/bus-adapter';
import type { ThemeController, ThemeId } from '../../hud/theme/theme-controller';
import { demoMode } from '../../hud/theme/demo-mode';
import { createMainScreen } from '../../hud/screens/main-screen';
import { projectOverviewItems } from '../../world/bridge/bus-adapter';
import { createWorldFocusNavigation } from '../services/world-focus-navigation';

function project(id: string, name: string): ProjectView {
  return { id, name, description: '', formatVersion: 1 };
}

function instance(instanceId: string, projectId: string, partial: Partial<ProjectInstanceView> = {}): ProjectInstanceView {
  return {
    instanceId,
    projectId,
    path: `/work/${instanceId}`,
    title: instanceId,
    lastOpenedAt: 1,
    pinned: false,
    archived: false,
    status: 'idle',
    ...partial,
  };
}

function unit(unitId: string, instanceId: string): UnitView {
  return {
    id: unitId,
    name: unitId,
    status: 'idle',
    missionId: null,
    power: 1,
    characterId: 'chr_agent',
    instanceId,
  };
}

function task(taskId: string, instanceId: string): CharacterTask {
  return {
    id: taskId,
    characterId: 'chr_agent',
    prompt: `任务 ${taskId}`,
    status: 'running',
    createdAt: 1,
    startedAt: 1,
    endedAt: null,
    output: '',
    instanceId,
  };
}

function state(partial: Partial<WorldState> = {}): WorldState {
  return {
    units: [unit('agent_a', 'wsp_a')],
    missions: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [],
    notices: [],
    links: [],
    messages: [],
    tasks: [task('task_a', 'wsp_a')],
    projects: [project('spx_a', 'Alpha'), project('spx_b', 'Beta')],
    projectInstances: [instance('wsp_a', 'spx_a'), instance('wsp_b', 'spx_b')],
    activeInstanceId: 'wsp_a',
    ...partial,
  };
}

function harness(initial = state()) {
  const store = createStore(initial);
  const commands: HudCommand[] = [];
  const events: WorldEvent[] = [];
  const offEvents = onWorldEvent((event) => events.push(event));
  const themeController: ThemeController = {
    apply: (_id: ThemeId) => undefined,
    get current() { return null; },
    subscribe: () => () => undefined,
  };
  const adapter = createHudBusAdapter({
    themeController,
    onState: (handler) => store.subscribe(handler),
    emitCommand: (command) => { commands.push(command); },
  });
  const navigation = createWorldFocusNavigation({
    getState: store.getState,
    subscribeState: (handler) => adapter.subscribe(handler),
    onWorldEvent,
    dispatch: (command) => adapter.dispatch(command),
    emitWorldEvent,
  });
  const host = document.createElement('div');
  document.body.appendChild(host);
  const unmountScreen = createMainScreen(adapter, {
    focusSearch: {
      projectOverview: (snapshot) => projectOverviewItems(snapshot),
      onNavigate: (target) => navigation.focus(target),
      onCancelNavigate: () => navigation.cancel(),
    },
  }).mount(host);
  const unmountAdapter = adapter.mount();
  store.patch(initial);
  const input = host.querySelector<HTMLInputElement>('[data-role="focus-search-input"]')!;
  return {
    store,
    commands,
    events,
    host,
    input,
    navigation,
    search(query: string) {
      input.value = query;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    },
    enter() {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    },
    unmount() {
      navigation.dispose();
      unmountScreen();
      unmountAdapter();
      offEvents();
      host.remove();
    },
  };
}

afterEach(() => {
  jest.useRealTimers();
  demoMode.set(false);
  resetBus();
  document.body.innerHTML = '';
});

test('真实 projectOverviewItems 驱动空查询、归档/目录丢失与未知摘要', () => {
  const h = harness(state({
    projectInstances: [
      instance('wsp_a', 'spx_a'),
      instance('wsp_archived', 'spx_b', { archived: true, status: 'archived' }),
      instance('wsp_missing', 'spx_b', { missing: true, status: 'missing' }),
    ],
  }));
  h.input.dispatchEvent(new FocusEvent('focus'));
  const options = Array.from(h.host.querySelectorAll<HTMLElement>('[data-role="focus-search-option"]'));
  expect(options.map((option) => option.querySelector('.hud-focus-search-option-label')?.textContent))
    .toEqual(['Alpha', 'Beta', 'Beta']);
  expect(options[1].getAttribute('aria-disabled')).toBe('true');
  expect(options[2].getAttribute('aria-disabled')).toBe('true');
  expect(options[2].textContent).toContain('在办 未知');
  h.unmount();
});

test('项目选择只发一次 project.enter；返回全局仍只发 camera.overview', async () => {
  const h = harness();
  h.input.dispatchEvent(new FocusEvent('focus'));
  h.enter();
  await Promise.resolve();
  expect(h.commands).toEqual([{ type: 'project.enter', instanceId: 'wsp_a' }]);
  h.host.querySelector<HTMLButtonElement>('[data-role="return-atlas"]')?.click();
  expect(h.commands).toEqual([
    { type: 'project.enter', instanceId: 'wsp_a' },
    { type: 'camera.overview' },
  ]);
  expect(h.commands).not.toContainEqual({ type: 'project.exit' });
  h.unmount();
});

test('当前项目 Agent 与任务分别走既有 unit.focus / demo.focus', async () => {
  const agent = harness();
  agent.search('agent_a');
  agent.enter();
  await Promise.resolve();
  expect(agent.commands).toEqual([{ type: 'unit.focus', unitId: 'agent_a' }]);
  agent.unmount();

  const characterTask = harness();
  characterTask.search('task_a');
  characterTask.enter();
  await Promise.resolve();
  expect(characterTask.events).toEqual([{ type: 'demo.focus', taskId: 'task_a', characterId: 'chr_agent' }]);
  characterTask.unmount();
});

test('真实组件跨项目 Agent 严格按 project.enter → activeInstanceId/project.changed → unit.focus', async () => {
  jest.useFakeTimers();
  const target = unit('agent_b', 'wsp_b');
  const h = harness(state({ units: [unit('agent_a', 'wsp_a'), target] }));
  h.search('agent_b');
  h.enter();
  expect(h.commands).toEqual([{ type: 'project.enter', instanceId: 'wsp_b' }]);
  h.store.patch(state({ activeInstanceId: 'wsp_b', units: [target], tasks: [] }));
  emitWorldEvent({ type: 'project.changed', instanceId: 'wsp_b' });
  await jest.advanceTimersByTimeAsync(50);
  expect(h.commands).toEqual([
    { type: 'project.enter', instanceId: 'wsp_b' },
    { type: 'unit.focus', unitId: 'agent_b' },
  ]);
  h.unmount();
});

test('主屏重绘不重复订阅：一次 Enter 只导航一次，Esc 仍由搜索结果栈顶消费', () => {
  const h = harness();
  demoMode.set(true);
  const input = h.host.querySelector<HTMLInputElement>('[data-role="focus-search-input"]')!;
  expect(input).not.toBe(h.input);
  input.dispatchEvent(new FocusEvent('focus'));
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  expect(h.commands).toEqual([{ type: 'project.enter', instanceId: 'wsp_a' }]);

  input.dispatchEvent(new FocusEvent('focus'));
  const lower = jest.fn();
  document.addEventListener('keydown', lower);
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(lower).not.toHaveBeenCalled();
  expect(input.getAttribute('aria-expanded')).toBe('false');
  document.removeEventListener('keydown', lower);
  h.unmount();
});


test('主屏重绘取消在途跨项目导航，迟到事件不向新 RTS 画布投焦点', async () => {
  jest.useFakeTimers();
  const target = unit('agent_b', 'wsp_b');
  const h = harness(state({ units: [unit('agent_a', 'wsp_a'), target] }));
  h.search('agent_b');
  h.enter();
  expect(h.commands).toEqual([{ type: 'project.enter', instanceId: 'wsp_b' }]);
  demoMode.set(true);
  h.store.patch(state({ activeInstanceId: 'wsp_b', units: [target], tasks: [] }));
  emitWorldEvent({ type: 'project.changed', instanceId: 'wsp_b' });
  await jest.advanceTimersByTimeAsync(5000);
  expect(h.commands).toEqual([{ type: 'project.enter', instanceId: 'wsp_b' }]);
  h.unmount();
});
