import { emitCommand, onState, onWorldEvent, resetBus } from '../bus';
// @since task_224 / S2a 追加的导入（既有 import 行一字未动）：接地用例要往 world 通道上发事件。
import { emitWorldEvent } from '../bus';
import { createCoreRuntime } from '../runtime';
import { createStore } from '../store';
import type { WorldEvent, WorldState } from '../types';

afterEach(() => {
  resetBus();
});

test('camera.overview 只转发同名事件，不改 activeInstanceId 或项目数据', () => {
  const initial: WorldState = {
    ...createStore().getState(),
    activeInstanceId: 'wsp_alpha',
    missions: [{ id: 'm1', title: '保留任务', phase: 'running', unitIds: [], createdAt: 1 }],
    tasks: [{
      id: 't1',
      characterId: 'c1',
      prompt: '仍在执行',
      status: 'running',
      output: '',
      createdAt: 1,
      startedAt: 2,
      endedAt: null,
    }],
  };
  const store = createStore(initial);
  const before = store.getState();
  const events: WorldEvent[] = [];
  const states: WorldState[] = [];
  const unhandled: string[] = [];
  const offWorld = onWorldEvent((event) => events.push(event));
  const offState = onState((state) => states.push(state));
  const runtime = createCoreRuntime({
    store,
    onUnhandled: (_channel, payload) => unhandled.push(payload.type),
  });
  const stop = runtime.start();

  emitCommand({ type: 'camera.overview' });

  expect(events).toEqual([{ type: 'camera.overview' }]);
  expect(store.getState()).toBe(before);
  expect(store.getState().activeInstanceId).toBe('wsp_alpha');
  expect(store.getState().missions).toBe(before.missions);
  expect(store.getState().tasks).toBe(before.tasks);
  expect(states).toEqual([]);
  expect(unhandled).toEqual([]);

  stop();
  offState();
  offWorld();
});

// ============================================================================
// camera.exit-overview / camera.viewmode（@since task_224 / S2a）
//   前者 = 总览态顶栏品牌位的「返回战场」：与 camera.overview 同一先例，只转发同名事件；
//   后者 = 世界场景在「总览 / 战场」翻转时广播的本机视图态（world → hud 方向）。
//   两条都不写 WorldState；world 通道上回到本订阅时显式接地（不进 onUnhandled ——
//   否则每次翻转都报一次噪音）。
// ============================================================================

test('camera.exit-overview 只转发同名事件，不改 activeInstanceId 或项目数据', () => {
  const initial: WorldState = {
    ...createStore().getState(),
    activeInstanceId: 'wsp_alpha',
    missions: [{ id: 'm1', title: '保留任务', phase: 'running', unitIds: [], createdAt: 1 }],
    tasks: [{
      id: 't1',
      characterId: 'c1',
      prompt: '仍在执行',
      status: 'running',
      output: '',
      createdAt: 1,
      startedAt: 2,
      endedAt: null,
    }],
  };
  const store = createStore(initial);
  const before = store.getState();
  const events: WorldEvent[] = [];
  const states: WorldState[] = [];
  const unhandled: string[] = [];
  const offWorld = onWorldEvent((event) => events.push(event));
  const offState = onState((state) => states.push(state));
  const runtime = createCoreRuntime({
    store,
    onUnhandled: (_channel, payload) => unhandled.push(payload.type),
  });
  const stop = runtime.start();

  emitCommand({ type: 'camera.exit-overview' });

  expect(events).toEqual([{ type: 'camera.exit-overview' }]);
  expect(store.getState()).toBe(before);
  expect(store.getState().activeInstanceId).toBe('wsp_alpha');
  expect(store.getState().missions).toBe(before.missions);
  expect(store.getState().tasks).toBe(before.tasks);
  expect(states).toEqual([]);
  expect(unhandled).toEqual([]);

  stop();
  offState();
  offWorld();
});

test('world 通道上的 camera.exit-overview 与 camera.viewmode 被显式接地（不进 onUnhandled，不改状态）', () => {
  const store = createStore();
  const before = store.getState();
  const states: WorldState[] = [];
  const unhandled: string[] = [];
  const offState = onState((state) => states.push(state));
  const runtime = createCoreRuntime({
    store,
    onUnhandled: (_channel, payload) => unhandled.push(payload.type),
  });
  const stop = runtime.start();

  // 场景经桥接层广播视图态：两次翻转 + 一次回战场指令回到本订阅。
  emitWorldEvent({ type: 'camera.viewmode', mode: 'overview' });
  emitWorldEvent({ type: 'camera.viewmode', mode: 'battlefield' });
  emitWorldEvent({ type: 'camera.exit-overview' });

  expect(unhandled).toEqual([]);
  expect(states).toEqual([]);
  expect(store.getState()).toBe(before);

  stop();
  offState();
});
