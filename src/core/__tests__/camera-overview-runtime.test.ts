import { emitCommand, onState, onWorldEvent, resetBus } from '../bus';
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
