/**
 * 单测：world-sync 的**传输端**（task_082 / 前后端分离 B2；@since v3.3 task_156：事件面；
 *   @since v3.3 task_216 / IX-02：**下行**事件面 event.push）。
 * 覆盖（对齐任务验收）：
 *   ① hello 后必收 snapshot（含真实 store 数据）；
 *   ② 命令往返 ack：forward → 状态变更 → ack ok；
 *   ③ 无人接管命令超时 → internal_error ack；
 *   ④ seq 单调递增；
 *   ⑤ 两客户端并存各自收广播（且 ack 只回发起方）；
 *   ⑥ 世界事件转发：event.forward → core 裁决 → 落 store → 快照回推（task_156）；
 *   ⑦ 下行事件：core 裁决产物 → unit.position → 广播 event.push 给全体客户端（task_216）；
 *   ⑧ camera.exit-overview 下行，载荷只有 type（task_224 / S2a）；
 *   ⑨ 下行白名单补入 core 转发的四条视图指令（unit.focus / focus.unit / camera.center / camera.shake）：
 *      各下行一次、载荷原样、广播给全体已注册客户端；形状不对的不推（task_1796739545866_18 / mission_34 S3）；
 *   ⑩ 同名 WorldEvent 是纯视图命令的落点；其它事件不冒名、core 拒绝与无落点超时不变
 *      （mission_1796741176592_20）；
 *   ＋ 协议错误（坏帧 / 版本不兼容 / 未注册就发命令 / 方向反了）与心跳踢死链。
 *
 * 传输层用**注入式内存 duplex socket**（不起真端口、不连真 TCP）——
 *   见 __tests__/helpers/memory-socket.ts。
 */

import { emitCommand, emitWorldEvent, onWorldEvent, resetBus } from '@/core/bus';
import { createCoreRuntime } from '@/core/runtime';
import { createStore, type CoreStore } from '@/core/store';
import type { HudCommand, Notice, UnitView, WorldEvent } from '@/core/types';

import { WorldSyncEndpoint } from '../endpoint';
import {
  WORLD_SYNC_PROTOCOL_VERSION,
  WORLD_SYNC_SEQ_START,
  type CommandAckMessage,
  type ErrorMessage,
  type EventPushMessage,
  type SnapshotMessage,
} from '../protocol';

import { createDuplexPair, flush, wait } from './helpers/memory-socket';

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

function makeUnit(id: string): UnitView {
  return { id, name: id, status: 'idle', missionId: null, power: 10 };
}

function makeNotice(id: string, level: Notice['level'] = 'info'): Notice {
  const at = Date.now();
  return { id, level, text: `通知 ${id}`, createdAt: at, expiresAt: at + 60_000, source: 'test' };
}

/** hello 报文。 */
function hello(clientId: string): string {
  return JSON.stringify({
    type: 'hello',
    protocolVersion: WORLD_SYNC_PROTOCOL_VERSION,
    clientId,
  });
}

/** command.forward 报文。 */
function forward(commandId: string, command: unknown): string {
  return JSON.stringify({ type: 'command.forward', commandId, command });
}

/** event.forward 报文（@since v3.3，task_156）。 */
function forwardEvent(event: unknown): string {
  return JSON.stringify({ type: 'event.forward', event });
}

/** 起一个 runtime（命令的裁决方）；返回收尾闭包（runtime.start() 的返回值）。 */
function startRuntime(store: CoreStore): () => void {
  const runtime = createCoreRuntime({ store });
  return runtime.start();
}

const PURE_VIEW_COMMANDS: ReadonlyArray<{
  readonly command: HudCommand;
  readonly eventType: WorldEvent['type'];
}> = [
  { command: { type: 'unit.focus', unitId: 'u-alpha' }, eventType: 'unit.focus' },
  { command: { type: 'focus.unit', unitId: 'u-alpha' }, eventType: 'focus.unit' },
  { command: { type: 'camera.center', x: 300, y: 400 }, eventType: 'camera.center' },
  { command: { type: 'camera.overview' }, eventType: 'camera.overview' },
  { command: { type: 'camera.exit-overview' }, eventType: 'camera.exit-overview' },
  {
    command: { type: 'camera.shake', durationMs: 120, intensity: 0.004 },
    eventType: 'camera.shake',
  },
];

// ---------------------------------------------------------------------------
// 用例
// ---------------------------------------------------------------------------

describe('world-sync 端点（task_082）', () => {
  const endpoints: WorldSyncEndpoint[] = [];
  const runtimeStops: Array<() => void> = [];

  const makeEndpoint = (options: Partial<ConstructorParameters<typeof WorldSyncEndpoint>[0]> = {}) => {
    const store = options.store ?? createStore();
    const endpoint = new WorldSyncEndpoint({
      store,
      dispatch: emitCommand,
      // @since v3.3（task_156）：事件面投递口 = core 总线的 emitWorldEvent（生产同源）。
      dispatchEvent: emitWorldEvent,
      // @since v3.3（task_216 / IX-02）：下行事件流订阅口 = core 总线的 onWorldEvent（生产同源）。
      subscribeWorldEvents: onWorldEvent,
      snapshotThrottleMs: 20,
      ackTimeoutMs: 80,
      heartbeatIntervalMs: 0,
      logger: () => {}, // 单测不刷日志
      ...options,
    });
    endpoints.push(endpoint);
    return { endpoint, store };
  };

  afterEach(() => {
    for (const stop of runtimeStops.splice(0)) stop();
    for (const endpoint of endpoints.splice(0)) endpoint.close();
    resetBus();
  });

  it('① hello 后立即收到全量 snapshot（真实 store 数据）', () => {
    const store = createStore({ units: [makeUnit('u-alpha'), makeUnit('u-beta')] });
    const { endpoint } = makeEndpoint({ store });
    const { client, server } = createDuplexPair();
    endpoint.accept(server);

    client.send(hello('electron-1'));

    const snapshots = client.messagesOfType<SnapshotMessage>('snapshot');
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0].seq).toBe(WORLD_SYNC_SEQ_START);
    expect(snapshots[0].delta).toBeNull();
    // 快照内容 = store 的真实状态（不是空壳、不是 mock）
    expect(snapshots[0].state.units.map((unit) => unit.id)).toEqual(['u-alpha', 'u-beta']);
    expect(snapshots[0].state.units[0].name).toBe('u-alpha');
  });

  it('② 命令往返：forward → 状态变更 → ack ok', async () => {
    const store = createStore();
    runtimeStops.push(startRuntime(store));
    const { endpoint } = makeEndpoint({ store });
    const { client, server } = createDuplexPair();
    endpoint.accept(server);
    client.send(hello('electron-1'));

    client.send(forward('cmd-1', { type: 'ui.navigate', screen: 'settings' }));
    await flush();

    const acks = client.messagesOfType<CommandAckMessage>('command.ack');
    expect(acks).toHaveLength(1);
    expect(acks[0].commandId).toBe('cmd-1');
    expect(acks[0].ok).toBe(true);
    expect(acks[0].error).toBeUndefined();
    expect(acks[0].seq).toBeGreaterThan(0);
    // 落点是真的落进了 core store（回读核对不是空转）
    expect(store.getState().currentScreen).toBe('settings');
  });

  it.each(PURE_VIEW_COMMANDS)(
    '⑩ $command.type 收到 core 转发的同名 WorldEvent 后立即 ok（mission_1796741176592_20）',
    async ({ command, eventType }) => {
      const store = createStore({ units: [makeUnit('u-alpha')] });
      runtimeStops.push(startRuntime(store));
      const { endpoint } = makeEndpoint({ store, ackTimeoutMs: 80 });
      const { client, server } = createDuplexPair();
      endpoint.accept(server);
      client.send(hello('electron-1'));
      const before = store.getState();

      client.send(forward(`cmd-${eventType}`, command));
      await flush();

      const acks = client.messagesOfType<CommandAckMessage>('command.ack');
      expect(acks).toHaveLength(1);
      expect(acks[0]).toMatchObject({ commandId: `cmd-${eventType}`, ok: true });
      expect(acks[0].error).toBeUndefined();
      expect(store.getState()).toBe(before);
      const pushes = client.messagesOfType<EventPushMessage>('event.push');
      expect(pushes).toHaveLength(1);
      expect(pushes[0].event.type).toBe(eventType);
    },
  );

  it('⑩ 有状态变更命令仍由 WorldState 探针判落点（mission_1796741176592_20）', async () => {
    const store = createStore();
    runtimeStops.push(startRuntime(store));
    const { endpoint } = makeEndpoint({ store });
    const { client, server } = createDuplexPair();
    endpoint.accept(server);
    client.send(hello('electron-1'));

    client.send(forward('cmd-state-probe', { type: 'ui.navigate', screen: 'settings' }));
    await flush();

    expect(client.messagesOfType<CommandAckMessage>('command.ack')[0]?.ok).toBe(true);
    expect(store.getState().currentScreen).toBe('settings');
    expect(client.messagesOfType<EventPushMessage>('event.push')).toHaveLength(0);
  });

  it('⑩ core 拒绝非法参数仍回 rejected（mission_1796741176592_20）', async () => {
    const store = createStore();
    runtimeStops.push(startRuntime(store));
    const { endpoint } = makeEndpoint({ store });
    const { client, server } = createDuplexPair();
    endpoint.accept(server);
    client.send(hello('electron-1'));

    client.send(forward('cmd-rejected', { type: 'unit.group.assign', group: 0 }));
    await flush();

    const ack = client.messagesOfType<CommandAckMessage>('command.ack')[0];
    expect(ack?.ok).toBe(false);
    expect(ack?.error?.code).toBe('rejected');
  });

  it('⑩ 异名 WorldEvent 不算落点，未收到同名事件仍超时（mission_1796741176592_20）', async () => {
    const store = createStore();
    const { endpoint } = makeEndpoint({ store, ackTimeoutMs: 40, dispatch: () => {} });
    const { client, server } = createDuplexPair();
    endpoint.accept(server);
    client.send(hello('electron-1'));

    client.send(forward('cmd-wrong-event', { type: 'unit.focus', unitId: 'u-alpha' }));
    emitWorldEvent({ type: 'camera.overview' });
    await wait(100);

    const ack = client.messagesOfType<CommandAckMessage>('command.ack')[0];
    expect(ack?.ok).toBe(false);
    expect(ack?.error?.code).toBe('internal_error');
  });

  it('⑩ core 不拒绝但无状态与事件落点的命令仍超时（mission_1796741176592_20）', async () => {
    const store = createStore();
    runtimeStops.push(startRuntime(store));
    const { endpoint } = makeEndpoint({ store, ackTimeoutMs: 40 });
    const { client, server } = createDuplexPair();
    endpoint.accept(server);
    client.send(hello('electron-1'));
    const before = store.getState();

    client.send(forward('cmd-no-landing', { type: 'theme.set', themeId: 'pixel' }));
    await wait(100);

    const ack = client.messagesOfType<CommandAckMessage>('command.ack')[0];
    expect(ack?.ok).toBe(false);
    expect(ack?.error?.code).toBe('internal_error');
    expect(store.getState()).toBe(before);
  });

  it('③ 无人接管命令超时 → internal_error ack（绝不假装成功）', async () => {
    const store = createStore();
    runtimeStops.push(startRuntime(store)); // runtime 不接 cache.clear → 命令没人接管
    const { endpoint } = makeEndpoint({ store, ackTimeoutMs: 60 });
    const { client, server } = createDuplexPair();
    endpoint.accept(server);
    client.send(hello('electron-1'));

    // 例子换成 cache.clear：core runtime **没有**这条命令的 case（落 default → 未处理）。
    // why 不再用 unit.focus：自 task_218 / IX-05 起它已被 core 接管（转发 world 通道），
    //   再拿它当「没人接管」的例子就名不副实了。
    client.send(forward('cmd-lost', { type: 'cache.clear' }));
    await wait(160);

    const acks = client.messagesOfType<CommandAckMessage>('command.ack');
    expect(acks).toHaveLength(1);
    expect(acks[0].commandId).toBe('cmd-lost');
    expect(acks[0].ok).toBe(false);
    expect(acks[0].error?.code).toBe('internal_error');
    expect(acks[0].seq).toBeNull();
  });

  it('③′ 投递口抛错 → internal_error 回执（不假装成功，也不炸传输层）', async () => {
    const store = createStore();
    const { endpoint } = makeEndpoint({
      store,
      ackTimeoutMs: 60,
      dispatch: () => {
        throw new Error('总线炸了');
      },
    });
    const { client, server } = createDuplexPair();
    endpoint.accept(server);
    client.send(hello('electron-1'));

    client.send(forward('cmd-boom', { type: 'ui.navigate', screen: 'settings' }));
    await flush();

    const acks = client.messagesOfType<CommandAckMessage>('command.ack');
    expect(acks).toHaveLength(1);
    expect(acks[0].ok).toBe(false);
    expect(acks[0].error?.code).toBe('internal_error');
  });

  it('④ seq 单调递增（节流合并后仍逐份递增）', async () => {
    const store = createStore();
    const { endpoint } = makeEndpoint({ store, snapshotThrottleMs: 20 });
    const { client, server } = createDuplexPair();
    endpoint.accept(server);
    client.send(hello('electron-1'));

    for (let i = 0; i < 3; i += 1) {
      store.setState((state) => ({ ...state, notices: [...state.notices, makeNotice(`n-${i}`)] }));
      await wait(45); // > 节流窗口：每次变更各自推一份
    }

    const seqs = client.messagesOfType<SnapshotMessage>('snapshot').map((message) => message.seq);
    expect(seqs).toEqual([WORLD_SYNC_SEQ_START, 2, 3, 4]);
    for (let i = 1; i < seqs.length; i += 1) {
      expect(seqs[i]).toBeGreaterThan(seqs[i - 1]);
    }
  });

  it('⑤ 两客户端并存：各自收到同一份广播，ack 只回发起方', async () => {
    const store = createStore();
    runtimeStops.push(startRuntime(store));
    const { endpoint } = makeEndpoint({ store, snapshotThrottleMs: 20 });
    const pairA = createDuplexPair();
    const pairB = createDuplexPair();
    endpoint.accept(pairA.server);
    endpoint.accept(pairB.server);
    pairA.client.send(hello('electron-a'));
    pairB.client.send(hello('electron-b'));

    // 状态变更 → 广播给两个客户端（同一份真相、同一个 seq）
    store.setState((state) => ({ ...state, notices: [...state.notices, makeNotice('n-broadcast')] }));
    await wait(50);

    const snapsA = pairA.client.messagesOfType<SnapshotMessage>('snapshot');
    const snapsB = pairB.client.messagesOfType<SnapshotMessage>('snapshot');
    expect(snapsA.length).toBeGreaterThanOrEqual(2);
    expect(snapsB.length).toBeGreaterThanOrEqual(2);
    expect(snapsA[snapsA.length - 1].seq).toBe(snapsB[snapsB.length - 1].seq);
    expect(snapsA[snapsA.length - 1].state.notices.map((n) => n.id)).toContain('n-broadcast');

    // ack 是点对点：只有发起方收到
    pairA.client.send(forward('cmd-a', { type: 'ui.navigate', screen: 'settings' }));
    await flush();
    expect(pairA.client.messagesOfType<CommandAckMessage>('command.ack')).toHaveLength(1);
    expect(pairB.client.messagesOfType<CommandAckMessage>('command.ack')).toHaveLength(0);
  });

  it('坏帧 → error 信封（信封级错误，不是命令失败）', () => {
    const { endpoint } = makeEndpoint();
    const { client, server } = createDuplexPair();
    endpoint.accept(server);

    client.send('{ 这不是 JSON');

    const errors = client.messagesOfType<ErrorMessage>('error');
    expect(errors).toHaveLength(1);
    expect(errors[0].code).toBe('malformed_message');
  });

  // -------------------------------------------------------------------------
  // ⑥ 世界事件转发（@since v3.3，task_156）
  // -------------------------------------------------------------------------

  it('⑥ event.forward → core 裁决 → 选中落 store → 快照回推（远程模式画布交互的闭环）', async () => {
    const store = createStore({ units: [makeUnit('u-alpha')] });
    runtimeStops.push(startRuntime(store)); // service 侧的 runtime = 裁决方
    const { endpoint } = makeEndpoint({ store });
    const { client, server } = createDuplexPair();
    endpoint.accept(server);
    client.send(hello('electron-1'));

    client.send(
      forwardEvent({
        type: 'unit.click',
        unitId: 'u-alpha',
        mods: { shift: false, ctrl: false, meta: false, alt: false },
      }),
    );
    await wait(60);

    // 落点真的落进了 core store（不是空转 —— 事件没有「假成功」）
    expect(store.getState().selection.unitIds).toEqual(['u-alpha']);
    // 快照回推（节流窗口内推一份新的全量）
    const snaps = client.messagesOfType<SnapshotMessage>('snapshot');
    expect(snaps.length).toBeGreaterThanOrEqual(2);
    expect(snaps[snaps.length - 1].state.selection.unitIds).toEqual(['u-alpha']);
  });

  it('⑥′ 框选与右击移动同样上行（selection.box / unit.move）', async () => {
    const store = createStore({ units: [makeUnit('u-alpha'), makeUnit('u-beta')] });
    runtimeStops.push(startRuntime(store));
    const { endpoint } = makeEndpoint({ store });
    const { client, server } = createDuplexPair();
    endpoint.accept(server);
    client.send(hello('electron-1'));

    client.send(
      forwardEvent({
        type: 'selection.box',
        bounds: { x: 0, y: 0, width: 100, height: 100 },
        unitIds: ['u-alpha', 'u-beta'],
      }),
    );
    await wait(60);
    expect(store.getState().selection.unitIds).toEqual(['u-alpha', 'u-beta']);

    client.send(forwardEvent({ type: 'unit.move', unitIds: ['u-alpha'], x: 300, y: 400 }));
    await wait(60);
    // 移动落位（core 侧的编队落位生效 —— 单位状态与任务相位照旧由 core 裁决）
    expect(store.getState().selection.unitIds).toEqual(['u-alpha', 'u-beta']);
  });

  it('⑥″ 白名单外的事件（camera.moved）被拒：解不开 → malformed_message', () => {
    const { endpoint } = makeEndpoint();
    const { client, server } = createDuplexPair();
    endpoint.accept(server);
    client.send(hello('electron-1'));

    client.send(forwardEvent({ type: 'camera.moved', center: { x: 1, y: 2 }, zoom: 1 }));

    const errors = client.messagesOfType<ErrorMessage>('error');
    expect(errors).toHaveLength(1);
    expect(errors[0].code).toBe('malformed_message');
  });

  it('没发 hello 就发事件 → 拒（不认这条连接的写）', async () => {
    const store = createStore({ units: [makeUnit('u-alpha')] });
    runtimeStops.push(startRuntime(store));
    const { endpoint } = makeEndpoint({ store });
    const { client, server } = createDuplexPair();
    endpoint.accept(server);

    client.send(
      forwardEvent({
        type: 'unit.click',
        unitId: 'u-alpha',
        mods: { shift: false, ctrl: false, meta: false, alt: false },
      }),
    );
    await flush();

    const errors = client.messagesOfType<ErrorMessage>('error');
    expect(errors).toHaveLength(1);
    expect(errors[0].code).toBe('malformed_message');
    // 没注册 → 不认它的写：状态纹丝不动
    expect(store.getState().selection.unitIds).toEqual([]);
  });

  it('客户端发 service → 客户端方向的消息型（snapshot）仍被拒', () => {
    const { endpoint } = makeEndpoint();
    const { client, server } = createDuplexPair();
    endpoint.accept(server);
    client.send(hello('electron-1'));

    client.send(JSON.stringify({ type: 'snapshot', seq: 99, state: { units: [] } }));

    const errors = client.messagesOfType<ErrorMessage>('error');
    expect(errors).toHaveLength(1);
    expect(errors[0].code).toBe('malformed_message');
  });

  it('协议版本不兼容 → error + 断开连接（不降级）', () => {
    const { endpoint } = makeEndpoint();
    const { client, server } = createDuplexPair();
    endpoint.accept(server);

    client.send(JSON.stringify({ type: 'hello', protocolVersion: 999, clientId: 'electron-x' }));

    const errors = client.messagesOfType<ErrorMessage>('error');
    expect(errors).toHaveLength(1);
    expect(errors[0].code).toBe('unsupported_version');
    expect(server.readyState).toBe(3);
    expect(server.closeCode).toBe(1002);
  });

  it('没发 hello 就发命令 → 拒（不认这条连接的写）', async () => {
    const store = createStore();
    const { endpoint } = makeEndpoint({ store });
    const { client, server } = createDuplexPair();
    endpoint.accept(server);

    client.send(forward('cmd-early', { type: 'ui.navigate', screen: 'settings' }));
    await flush();

    expect(client.messagesOfType<CommandAckMessage>('command.ack')).toHaveLength(0);
    const errors = client.messagesOfType<ErrorMessage>('error');
    expect(errors).toHaveLength(1);
    expect(errors[0].commandId).toBe('cmd-early');
    expect(store.getState().currentScreen).toBeUndefined();
  });

  it('心跳：没回 pong 的连接被踢掉（死链清理）', async () => {
    const { endpoint } = makeEndpoint({ heartbeatIntervalMs: 20 });
    const { client, server } = createDuplexPair();
    server.autoPong = false; // 模拟死链
    endpoint.accept(server);
    client.send(hello('electron-dead'));

    await wait(120);

    expect(server.terminateCount).toBeGreaterThanOrEqual(1);
    expect(endpoint.clientCount).toBe(0);
  });

  it('断连后不再收到广播（会话已清理）', async () => {
    const store = createStore();
    const { endpoint } = makeEndpoint({ store, snapshotThrottleMs: 20 });
    const { client, server } = createDuplexPair();
    endpoint.accept(server);
    client.send(hello('electron-1'));
    const before = client.messagesOfType<SnapshotMessage>('snapshot').length;

    client.close(); // 客户端断开 → 服务端收到 close
    await wait(10);
    expect(endpoint.clientCount).toBe(0);

    store.setState((state) => ({ ...state, notices: [...state.notices, makeNotice('n-after')] }));
    await wait(50);
    expect(client.messagesOfType<SnapshotMessage>('snapshot').length).toBe(before);
  });

  // -------------------------------------------------------------------------
  // ⑦ 下行事件面（@since v3.3，task_216 / IX-02）：service → 客户端
  // -------------------------------------------------------------------------

  it('⑦ 下行：core 裁决右击移动 → unit.position → 客户端收到 event.push（回程通道闭环）', async () => {
    const store = createStore({ units: [makeUnit('u-alpha')] });
    runtimeStops.push(startRuntime(store)); // service 侧的 runtime = 裁决方
    const { endpoint } = makeEndpoint({ store });
    const { client, server } = createDuplexPair();
    endpoint.accept(server);
    client.send(hello('electron-1'));

    // 右击移动上行 → service 的 core 裁决 → 编队终值经 unit.position 广播
    client.send(forwardEvent({ type: 'unit.move', unitIds: ['u-alpha'], x: 300, y: 400 }));
    await wait(60);

    const pushes = client.messagesOfType<EventPushMessage>('event.push');
    expect(pushes).toHaveLength(1);
    const event = pushes[0].event;
    expect(event.type).toBe('unit.position');
    if (event.type !== 'unit.position') throw new Error('预期 unit.position');
    expect(event.unitId).toBe('u-alpha');
    // 落位是**编队终值**（core 算的），不是客户端随手写的坐标
    expect(event.x).toBe(300);
    expect(event.y).toBe(400);
  });

  it('⑦′ 下行白名单外的事件不推（纯视图事件 / 上行语义事件都不推）', async () => {
    const { endpoint } = makeEndpoint();
    const { client, server } = createDuplexPair();
    endpoint.accept(server);
    client.send(hello('electron-1'));

    emitWorldEvent({ type: 'camera.moved', center: { x: 1, y: 2 }, zoom: 1 });
    emitWorldEvent({ type: 'unit.move', unitIds: ['u-alpha'], x: 1, y: 2 });
    await flush();

    expect(client.messagesOfType<EventPushMessage>('event.push')).toHaveLength(0);
  });

  it('⑦″ 未注册的连接收不到 event.push（先 hello 再推）', async () => {
    const { endpoint } = makeEndpoint();
    const { client, server } = createDuplexPair();
    endpoint.accept(server);

    emitWorldEvent({ type: 'unit.position', unitId: 'u-alpha', x: 10, y: 20 });
    await flush();
    expect(client.messagesOfType<EventPushMessage>('event.push')).toHaveLength(0);

    client.send(hello('electron-1'));
    emitWorldEvent({ type: 'unit.position', unitId: 'u-alpha', x: 30, y: 40 });
    await flush();
    const pushes = client.messagesOfType<EventPushMessage>('event.push');
    expect(pushes).toHaveLength(1);
    const event = pushes[0].event;
    if (event.type !== 'unit.position') throw new Error('预期 unit.position');
    expect(event.x).toBe(30);
  });

  it('⑦ camera.overview 下行到已注册客户端', async () => {
    const { endpoint } = makeEndpoint();
    const { client, server } = createDuplexPair();
    endpoint.accept(server);
    client.send(hello('electron-1'));

    emitWorldEvent({ type: 'camera.overview' });
    await flush();

    expect(client.messagesOfType<EventPushMessage>('event.push')).toEqual([
      { type: 'event.push', event: { type: 'camera.overview' } },
    ]);
  });

  it('⑧ camera.exit-overview 下行到已注册客户端，载荷只有 type（@since task_224 / S2a）', async () => {
    const { endpoint } = makeEndpoint();
    const { client, server } = createDuplexPair();
    endpoint.accept(server);
    client.send(hello('electron-1'));

    emitWorldEvent({ type: 'camera.exit-overview' });
    await flush();

    const pushes = client.messagesOfType<EventPushMessage>('event.push');
    expect(pushes).toHaveLength(1);
    expect(pushes[0].event).toEqual({ type: 'camera.exit-overview' });
    expect(Object.keys(pushes[0].event)).toEqual(['type']);
  });

  it('⑨ ★ @since task_1796739545866_18 / mission_34 S3：core 转发的四条视图指令各下行一次，载荷原样，且广播给全体已注册客户端', async () => {
    const { endpoint } = makeEndpoint();
    const pairA = createDuplexPair();
    const pairB = createDuplexPair();
    endpoint.accept(pairA.server);
    endpoint.accept(pairB.server);
    pairA.client.send(hello('electron-a'));
    pairB.client.send(hello('electron-b'));

    // service 侧 core 总线（runtime.handleCommand 转发出来的就是这四条同名 WorldEvent）。
    emitWorldEvent({ type: 'unit.focus', unitId: 'unit_c1' });
    emitWorldEvent({ type: 'focus.unit', unitId: 'unit_c1' });
    emitWorldEvent({ type: 'camera.center', x: 300, y: 400 });
    emitWorldEvent({ type: 'camera.shake', durationMs: 120, intensity: 0.004 });
    await flush();

    const expected: EventPushMessage[] = [
      { type: 'event.push', event: { type: 'unit.focus', unitId: 'unit_c1' } },
      { type: 'event.push', event: { type: 'focus.unit', unitId: 'unit_c1' } },
      { type: 'event.push', event: { type: 'camera.center', x: 300, y: 400 } },
      { type: 'event.push', event: { type: 'camera.shake', durationMs: 120, intensity: 0.004 } },
    ];
    expect(pairA.client.messagesOfType<EventPushMessage>('event.push')).toEqual(expected);
    // 多客户端口径（本期接受，同 camera.overview）：不分发起方，全体已注册客户端都收。
    expect(pairB.client.messagesOfType<EventPushMessage>('event.push')).toEqual(expected);
  });

  it('⑨′ 四条里形状不对的不推（协议层 createEventPushMessage 返回 null ⇒ 端点不广播）', async () => {
    const { endpoint } = makeEndpoint();
    const { client, server } = createDuplexPair();
    endpoint.accept(server);
    client.send(hello('electron-1'));

    emitWorldEvent({ type: 'unit.focus', unitId: '' });
    emitWorldEvent({ type: 'focus.unit', unitId: '' });
    emitWorldEvent({ type: 'camera.center', x: NaN, y: 0 });
    emitWorldEvent({ type: 'camera.shake', durationMs: NaN, intensity: 0.004 });
    await flush();

    expect(client.messagesOfType<EventPushMessage>('event.push')).toHaveLength(0);
  });

  it('⑦‴ 客户端发 event.push → 拒（方向反了：它是 service → 客户端方向）', () => {
    const { endpoint } = makeEndpoint();
    const { client, server } = createDuplexPair();
    endpoint.accept(server);
    client.send(hello('electron-1'));

    client.send(
      JSON.stringify({ type: 'event.push', event: { type: 'unit.position', unitId: 'u1', x: 1, y: 2 } }),
    );

    const errors = client.messagesOfType<ErrorMessage>('error');
    expect(errors).toHaveLength(1);
    expect(errors[0].code).toBe('malformed_message');
  });

  it('⑦⁴ 多客户端：下行事件广播给**全体**已注册连接（位置是共享真相）', async () => {
    const { endpoint } = makeEndpoint();
    const pairA = createDuplexPair();
    const pairB = createDuplexPair();
    endpoint.accept(pairA.server);
    endpoint.accept(pairB.server);
    pairA.client.send(hello('electron-a'));
    pairB.client.send(hello('electron-b'));

    emitWorldEvent({ type: 'unit.position', unitId: 'u-alpha', x: 300, y: 400 });
    await flush();

    expect(pairA.client.messagesOfType<EventPushMessage>('event.push')).toHaveLength(1);
    expect(pairB.client.messagesOfType<EventPushMessage>('event.push')).toHaveLength(1);
  });
});
