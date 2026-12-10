import {
  emitWorldEvent,
  onWorldEvent,
  resetBus,
} from '../../../core/bus';
import { createStore } from '../../../core/store';
import {
  DEFAULT_INSTANCE_ID,
  type CharacterTask,
  type HudCommand,
  type ProjectInstanceView,
  type UnitView,
  type WorldEvent,
  type WorldState,
} from '../../../core/types';
import {
  createWorldFocusNavigation,
  WorldFocusNavigationCancelledError,
} from '../world-focus-navigation';

function instance(instanceId: string, partial: Partial<ProjectInstanceView> = {}): ProjectInstanceView {
  return {
    instanceId,
    projectId: `spx_${instanceId}`,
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
    characterId: `chr_${unitId}`,
    instanceId,
  };
}

function task(taskId: string, instanceId: string): CharacterTask {
  return {
    id: taskId,
    characterId: 'chr_agent',
    prompt: `真实任务 ${taskId}`,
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
    units: [],
    missions: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [],
    notices: [],
    links: [],
    messages: [],
    activeInstanceId: 'wsp_a',
    projectInstances: [instance('wsp_a'), instance('wsp_b'), instance('wsp_c')],
    ...partial,
  };
}

function harness(initial = state()) {
  const store = createStore(initial);
  const commands: HudCommand[] = [];
  const events: WorldEvent[] = [];
  const offEvents = onWorldEvent((event) => events.push(event));
  const navigation = createWorldFocusNavigation({
    getState: store.getState,
    subscribeState: store.subscribe,
    onWorldEvent,
    dispatch: (command) => commands.push(command),
    emitWorldEvent,
  });
  return { store, commands, events, navigation, offEvents };
}

afterEach(() => {
  jest.useRealTimers();
  resetBus();
});

test('当前项目实例的 Agent 直接发 unit.focus，不发 project.enter', async () => {
  const h = harness(state({ units: [unit('agent_a', 'wsp_a')] }));
  await h.navigation.focus({ kind: 'unit', instanceId: 'wsp_a', unitId: 'agent_a' });
  expect(h.commands).toEqual([{ type: 'unit.focus', unitId: 'agent_a' }]);
  h.navigation.dispose();
  h.offEvents();
});

test('当前项目实例的任务直接发真实 demo.focus', async () => {
  const h = harness(state({ tasks: [task('task_a', 'wsp_a')] }));
  await h.navigation.focus({ kind: 'task', instanceId: 'wsp_a', taskId: 'task_a', characterId: 'chr_agent' });
  expect(h.commands).toEqual([]);
  expect(h.events).toEqual([{ type: 'demo.focus', taskId: 'task_a', characterId: 'chr_agent' }]);
  h.navigation.dispose();
  h.offEvents();
});

test.each([
  { label: '空 tasks', tasks: [] },
  { label: '默认 scope tasks', tasks: [task('task_history', DEFAULT_INSTANCE_ID)] },
])('当前默认实例的 null 结果信封（$label）直接发 demo.focus', async ({ tasks }) => {
  const h = harness(state({
    activeInstanceId: DEFAULT_INSTANCE_ID,
    projectInstances: [instance(DEFAULT_INSTANCE_ID)],
    tasks,
  }));
  await h.navigation.focus({
    kind: 'task',
    instanceId: null,
    taskId: 'task_history',
    characterId: 'chr_agent',
    source: 'result-envelope',
  });
  expect(h.commands).toEqual([]);
  expect(h.events).toEqual([{ type: 'demo.focus', taskId: 'task_history', characterId: 'chr_agent' }]);
  h.navigation.dispose();
  h.offEvents();
});

test('当前项目结果也只发一次 project.enter，不调用 project.exit', async () => {
  const h = harness();
  await h.navigation.focus({ kind: 'project', instanceId: 'wsp_a' });
  expect(h.commands).toEqual([{ type: 'project.enter', instanceId: 'wsp_a' }]);
  h.navigation.dispose();
  h.offEvents();
});

test('跨项目 Agent 严格等待真实 activeInstanceId、project.changed 与新场景一拍', async () => {
  jest.useFakeTimers();
  const target = unit('agent_b', 'wsp_b');
  const h = harness(state({ units: [target] }));
  const pending = h.navigation.focus({ kind: 'unit', instanceId: 'wsp_b', unitId: 'agent_b' });
  expect(h.commands).toEqual([{ type: 'project.enter', instanceId: 'wsp_b' }]);

  emitWorldEvent({ type: 'project.changed', instanceId: 'wsp_b' });
  await jest.advanceTimersByTimeAsync(50);
  expect(h.commands).toHaveLength(1);

  h.store.patch(state({ activeInstanceId: 'wsp_b', units: [target] }));
  emitWorldEvent({ type: 'project.changed', instanceId: 'wsp_b' });
  await jest.advanceTimersByTimeAsync(49);
  expect(h.commands).toHaveLength(1);
  await jest.advanceTimersByTimeAsync(1);
  await pending;
  expect(h.commands).toEqual([
    { type: 'project.enter', instanceId: 'wsp_b' },
    { type: 'unit.focus', unitId: 'agent_b' },
  ]);
  expect(jest.getTimerCount()).toBe(0);
  h.navigation.dispose();
  h.offEvents();
});

test('跨项目任务在确认新 scope 后才发 demo.focus', async () => {
  jest.useFakeTimers();
  const target = task('task_b', 'wsp_b');
  const h = harness(state({ tasks: [target] }));
  const pending = h.navigation.focus({ kind: 'task', instanceId: 'wsp_b', taskId: 'task_b', characterId: 'chr_agent' });
  h.store.patch(state({ activeInstanceId: 'wsp_b', tasks: [target] }));
  emitWorldEvent({ type: 'project.changed', instanceId: 'wsp_b' });
  await jest.advanceTimersByTimeAsync(50);
  await pending;
  expect(h.commands).toEqual([{ type: 'project.enter', instanceId: 'wsp_b' }]);
  expect(h.events.map((event) => event.type)).toEqual(['project.changed', 'demo.focus']);
  expect(h.events[1]).toEqual({ type: 'demo.focus', taskId: 'task_b', characterId: 'chr_agent' });
  h.navigation.dispose();
  h.offEvents();
});

test('跨项目历史结果信封不在 tasks，也严格等待真实 scope 与 project.changed', async () => {
  jest.useFakeTimers();
  const h = harness(state({ tasks: [] }));
  const pending = h.navigation.focus({
    kind: 'task',
    instanceId: 'wsp_b',
    taskId: 'task_history',
    characterId: 'chr_agent',
    source: 'result-envelope',
  });
  expect(h.commands).toEqual([{ type: 'project.enter', instanceId: 'wsp_b' }]);

  emitWorldEvent({ type: 'project.changed', instanceId: 'wsp_b' });
  await jest.advanceTimersByTimeAsync(50);
  expect(h.events.filter((event) => event.type === 'demo.focus')).toEqual([]);

  h.store.patch(state({ activeInstanceId: 'wsp_b', tasks: [] }));
  emitWorldEvent({ type: 'project.changed', instanceId: 'wsp_b' });
  await jest.advanceTimersByTimeAsync(49);
  expect(h.events.filter((event) => event.type === 'demo.focus')).toEqual([]);
  await jest.advanceTimersByTimeAsync(1);
  await pending;
  expect(h.commands).toEqual([{ type: 'project.enter', instanceId: 'wsp_b' }]);
  expect(h.events.filter((event) => event.type === 'demo.focus')).toEqual([
    { type: 'demo.focus', taskId: 'task_history', characterId: 'chr_agent' },
  ]);
  expect(jest.getTimerCount()).toBe(0);
  h.navigation.dispose();
  h.offEvents();
});

test('跨项目项目实例选择只进入一次，确认后完成且无焦点事件', async () => {
  const h = harness();
  const pending = h.navigation.focus({ kind: 'project', instanceId: 'wsp_b' });
  h.store.patch(state({ activeInstanceId: 'wsp_b' }));
  emitWorldEvent({ type: 'project.changed', instanceId: 'wsp_b' });
  await pending;
  expect(h.commands).toEqual([{ type: 'project.enter', instanceId: 'wsp_b' }]);
  expect(h.events.map((event) => event.type)).toEqual(['project.changed']);
  h.navigation.dispose();
  h.offEvents();
});

test('进入超时拒绝且零焦点、零悬挂定时器', async () => {
  jest.useFakeTimers();
  const h = harness(state({ units: [unit('agent_b', 'wsp_b')] }));
  const pending = h.navigation.focus({ kind: 'unit', instanceId: 'wsp_b', unitId: 'agent_b' });
  const rejection = expect(pending).rejects.toThrow('超时');
  await jest.advanceTimersByTimeAsync(5000);
  await rejection;
  expect(h.commands).toEqual([{ type: 'project.enter', instanceId: 'wsp_b' }]);
  expect(jest.getTimerCount()).toBe(0);
  h.navigation.dispose();
  h.offEvents();
});

test('目标在新项目实例快照中消失时立即失败，不发焦点', async () => {
  const h = harness(state({ units: [unit('agent_b', 'wsp_b')] }));
  const pending = h.navigation.focus({ kind: 'unit', instanceId: 'wsp_b', unitId: 'agent_b' });
  h.store.patch(state({ activeInstanceId: 'wsp_b', units: [] }));
  await expect(pending).rejects.toThrow('目标已消失');
  emitWorldEvent({ type: 'project.changed', instanceId: 'wsp_b' });
  expect(h.commands).toEqual([{ type: 'project.enter', instanceId: 'wsp_b' }]);
  h.navigation.dispose();
  h.offEvents();
});

test('默认搜索任务在新 scope 缺失仍拒绝，旧场景零误投', async () => {
  const h = harness(state({ tasks: [] }));
  const pending = h.navigation.focus({
    kind: 'task',
    instanceId: 'wsp_b',
    taskId: 'task_missing',
    characterId: 'chr_agent',
  });
  h.store.patch(state({ activeInstanceId: 'wsp_b', tasks: [] }));
  await expect(pending).rejects.toThrow('目标已消失');
  emitWorldEvent({ type: 'project.changed', instanceId: 'wsp_b' });
  expect(h.commands).toEqual([{ type: 'project.enter', instanceId: 'wsp_b' }]);
  expect(h.events.filter((event) => event.type === 'demo.focus')).toEqual([]);
  h.navigation.dispose();
  h.offEvents();
});

test('连续导航作废旧等待，迟到 project.changed 不聚焦旧目标', async () => {
  jest.useFakeTimers();
  const oldUnit = unit('agent_b', 'wsp_b');
  const newTask = task('task_c', 'wsp_c');
  const h = harness(state({ units: [oldUnit], tasks: [newTask] }));
  const first = h.navigation.focus({ kind: 'unit', instanceId: 'wsp_b', unitId: 'agent_b' });
  const firstRejection = expect(first).rejects.toBeInstanceOf(WorldFocusNavigationCancelledError);
  const second = h.navigation.focus({ kind: 'task', instanceId: 'wsp_c', taskId: 'task_c', characterId: 'chr_agent' });
  await firstRejection;

  h.store.patch(state({ activeInstanceId: 'wsp_b', units: [oldUnit], tasks: [newTask] }));
  emitWorldEvent({ type: 'project.changed', instanceId: 'wsp_b' });
  await jest.advanceTimersByTimeAsync(50);
  expect(h.commands).toEqual([
    { type: 'project.enter', instanceId: 'wsp_b' },
    { type: 'project.enter', instanceId: 'wsp_c' },
  ]);
  expect(h.events.filter((event) => event.type === 'demo.focus')).toEqual([]);

  h.store.patch(state({ activeInstanceId: 'wsp_c', units: [oldUnit], tasks: [newTask] }));
  emitWorldEvent({ type: 'project.changed', instanceId: 'wsp_c' });
  await jest.advanceTimersByTimeAsync(50);
  await second;
  expect(h.events.filter((event) => event.type === 'demo.focus')).toEqual([
    { type: 'demo.focus', taskId: 'task_c', characterId: 'chr_agent' },
  ]);
  expect(jest.getTimerCount()).toBe(0);
  h.navigation.dispose();
  h.offEvents();
});

test('旧场景 50ms 回调已排程后连续导航，旧回调不会误投且只聚焦新目标', async () => {
  jest.useFakeTimers();
  const oldUnit = unit('agent_b', 'wsp_b');
  const newTask = task('task_c', 'wsp_c');
  const h = harness(state({ units: [oldUnit], tasks: [newTask] }));
  const first = h.navigation.focus({ kind: 'unit', instanceId: 'wsp_b', unitId: 'agent_b' });
  h.store.patch(state({ activeInstanceId: 'wsp_b', units: [oldUnit], tasks: [newTask] }));
  emitWorldEvent({ type: 'project.changed', instanceId: 'wsp_b' });
  await jest.advanceTimersByTimeAsync(25);

  const firstRejection = expect(first).rejects.toBeInstanceOf(WorldFocusNavigationCancelledError);
  const second = h.navigation.focus({ kind: 'task', instanceId: 'wsp_c', taskId: 'task_c', characterId: 'chr_agent' });
  await firstRejection;
  await jest.advanceTimersByTimeAsync(25);
  expect(h.commands).toEqual([
    { type: 'project.enter', instanceId: 'wsp_b' },
    { type: 'project.enter', instanceId: 'wsp_c' },
  ]);
  expect(h.events.filter((event) => event.type === 'demo.focus')).toEqual([]);

  h.store.patch(state({ activeInstanceId: 'wsp_c', units: [oldUnit], tasks: [newTask] }));
  emitWorldEvent({ type: 'project.changed', instanceId: 'wsp_c' });
  emitWorldEvent({ type: 'project.changed', instanceId: 'wsp_c' });
  await jest.advanceTimersByTimeAsync(50);
  await second;
  expect(h.commands.filter((command) => command.type === 'unit.focus')).toEqual([]);
  expect(h.events.filter((event) => event.type === 'demo.focus')).toEqual([
    { type: 'demo.focus', taskId: 'task_c', characterId: 'chr_agent' },
  ]);
  expect(jest.getTimerCount()).toBe(0);
  h.navigation.dispose();
  h.offEvents();
});

test('pagehide 对应 dispose 会取消等待并忽略后续场景事件', async () => {
  jest.useFakeTimers();
  const target = unit('agent_b', 'wsp_b');
  const h = harness(state({ units: [target] }));
  const pending = h.navigation.focus({ kind: 'unit', instanceId: 'wsp_b', unitId: 'agent_b' });
  h.navigation.dispose();
  await expect(pending).rejects.toBeInstanceOf(WorldFocusNavigationCancelledError);
  h.store.patch(state({ activeInstanceId: 'wsp_b', units: [target] }));
  emitWorldEvent({ type: 'project.changed', instanceId: 'wsp_b' });
  await jest.runAllTimersAsync();
  expect(h.commands).toEqual([{ type: 'project.enter', instanceId: 'wsp_b' }]);
  expect(jest.getTimerCount()).toBe(0);
  h.offEvents();
});

test('project.enter.failed 显示真实失败原因且不发焦点', async () => {
  const h = harness(state({ units: [unit('agent_b', 'wsp_b')] }));
  const pending = h.navigation.focus({ kind: 'unit', instanceId: 'wsp_b', unitId: 'agent_b' });
  emitWorldEvent({ type: 'project.enter.failed', instanceId: 'wsp_b', reason: 'path-unreachable' });
  await expect(pending).rejects.toThrow('path-unreachable');
  expect(h.commands).toEqual([{ type: 'project.enter', instanceId: 'wsp_b' }]);
  h.navigation.dispose();
  h.offEvents();
});

test.each([
  ['已归档', instance('wsp_b', { archived: true, status: 'archived' })],
  ['目录丢失', instance('wsp_b', { missing: true, status: 'missing' })],
])('%s 项目实例不可进入，不发任何命令', async (_label, blocked) => {
  const h = harness(state({ projectInstances: [instance('wsp_a'), blocked] }));
  await expect(h.navigation.focus({ kind: 'project', instanceId: 'wsp_b' })).rejects.toThrow('不可进入');
  expect(h.commands).toEqual([]);
  h.navigation.dispose();
  h.offEvents();
});


test('重复 project.changed 只聚焦一次且不遗留第二个场景定时器', async () => {
  jest.useFakeTimers();
  const target = unit('agent_b', 'wsp_b');
  const h = harness(state({ units: [target] }));
  const pending = h.navigation.focus({ kind: 'unit', instanceId: 'wsp_b', unitId: 'agent_b' });
  h.store.patch(state({ activeInstanceId: 'wsp_b', units: [target] }));
  emitWorldEvent({ type: 'project.changed', instanceId: 'wsp_b' });
  emitWorldEvent({ type: 'project.changed', instanceId: 'wsp_b' });
  expect(jest.getTimerCount()).toBe(2);
  await jest.advanceTimersByTimeAsync(50);
  await pending;
  expect(h.commands.filter((command) => command.type === 'unit.focus')).toHaveLength(1);
  expect(jest.getTimerCount()).toBe(0);
  h.navigation.dispose();
  h.offEvents();
});
