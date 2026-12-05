import { emitWorldEvent, resetBus } from '../bus';
import { createCoreRuntime } from '../runtime';
import { createStore } from '../store';

afterEach(() => resetBus());

test('project.click 只显式接地，不改 activeInstanceId、选择或任务', () => {
  const store = createStore({
    activeInstanceId: 'wsp_current',
    tasks: [{
      id: 'task_keep',
      characterId: 'ch',
      prompt: '保留',
      status: 'running',
      createdAt: 1,
      startedAt: 1,
      endedAt: null,
      output: '',
    }],
  });
  const before = store.getState();
  const unhandled: string[] = [];
  const runtime = createCoreRuntime({
    store,
    onUnhandled: (_channel, event) => unhandled.push(event.type),
  });
  const stop = runtime.start();

  emitWorldEvent({ type: 'project.click', instanceId: 'wsp_target' });

  expect(store.getState()).toBe(before);
  expect(store.getState().tasks).toBe(before.tasks);
  expect(unhandled).toEqual([]);
  stop();
});
