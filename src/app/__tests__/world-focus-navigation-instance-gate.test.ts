/**
 * 实例进入闸门守卫（@since task_1797434528762_10 · R2 真机读取链）。
 *
 * why：R1 的现场症状是演示控制条报「项目实例 wsp_sandbox 不存在或已消失」——
 *   而真相是 **world-sync 根本没连上**（实例清单一份都没到）。
 *   旧口径把「还没读到」说成「不存在」⇒ 观众与排障都被带偏。
 *   这里钉住两种「进不去」必须分开说：
 *   ① 清单还没到 ⇒ 等一拍（bounded）再判，且**不说**「不存在」；
 *   ② 清单到了但没这一本 ⇒ 立刻说「不存在或已消失」。
 *
 * why 放在 src/app/__tests__（不在 src/app/services/__tests__）：门禁命令
 *   `npx jest src/hud src/app/__tests__` 才跑得到它。
 */

import { emitWorldEvent, onWorldEvent, resetBus } from '../../core/bus';
import { createStore } from '../../core/store';
import {
  type HudCommand,
  type ProjectInstanceView,
  type WorldEvent,
  type WorldState,
} from '../../core/types';
import {
  createWorldFocusNavigation,
  WorldFocusNavigationCancelledError,
} from '../services/world-focus-navigation';

function instance(instanceId: string): ProjectInstanceView {
  return {
    instanceId,
    projectId: `spx_${instanceId}`,
    path: `/work/${instanceId}`,
    title: instanceId,
    lastOpenedAt: 1,
    pinned: false,
    archived: false,
    status: 'idle',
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
    activeInstanceId: 'wsp_sandbox',
    projectInstances: [],
    ...partial,
  };
}

afterEach(() => {
  resetBus();
});

test('实例清单还没到 ⇒ 说「还没收到清单」，不说「实例不存在」', async () => {
  const store = createStore(state({ projectInstances: [] }));
  const navigation = createWorldFocusNavigation({
    getState: store.getState,
    subscribeState: store.subscribe,
    onWorldEvent,
    dispatch: (command: HudCommand) => { void command; },
    emitWorldEvent,
    timeoutMs: 30,
  });
  await expect(navigation.focus({ kind: 'project', instanceId: 'wsp_sandbox' }))
    .rejects.toThrow(/还没收到项目实例清单/);
  navigation.dispose();
});

test('清单后到 ⇒ 等到之后正常进入，不误报失败', async () => {
  const store = createStore(state({ projectInstances: [] }));
  const navigation = createWorldFocusNavigation({
    getState: store.getState,
    subscribeState: store.subscribe,
    onWorldEvent,
    dispatch: (command: HudCommand) => { void command; },
    emitWorldEvent,
    timeoutMs: 2000,
  });
  // 首帧快照晚到：清单在 30ms 后才进世界态。
  setTimeout(() => {
    store.patch({ projectInstances: [instance('wsp_sandbox')] });
  }, 30);
  await expect(navigation.focus({ kind: 'project', instanceId: 'wsp_sandbox' })).resolves.toBeUndefined();
  navigation.dispose();
});

test('清单到了但没这一本 ⇒ 立刻说「不存在或已消失」（真·缺失不掩盖）', async () => {
  const store = createStore(state({ projectInstances: [instance('wsp_other')] }));
  const events: WorldEvent[] = [];
  const offEvents = onWorldEvent((event) => events.push(event));
  const navigation = createWorldFocusNavigation({
    getState: store.getState,
    subscribeState: store.subscribe,
    onWorldEvent,
    dispatch: (command: HudCommand) => { void command; },
    emitWorldEvent,
    timeoutMs: 1000,
  });
  await expect(navigation.focus({ kind: 'project', instanceId: 'wsp_sandbox' }))
    .rejects.toThrow('项目实例 wsp_sandbox 不存在或已消失');
  expect(events).toEqual([]);
  navigation.dispose();
  offEvents();
});

test('等待清单期间导航被取消 ⇒ 报取消，不留下悬挂等待', async () => {
  const store = createStore(state({ projectInstances: [] }));
  const navigation = createWorldFocusNavigation({
    getState: store.getState,
    subscribeState: store.subscribe,
    onWorldEvent,
    dispatch: (command: HudCommand) => { void command; },
    emitWorldEvent,
    timeoutMs: 5000,
  });
  const pending = navigation.focus({ kind: 'project', instanceId: 'wsp_sandbox' });
  navigation.cancel();
  await expect(pending).rejects.toBeInstanceOf(WorldFocusNavigationCancelledError);
  navigation.dispose();
});
