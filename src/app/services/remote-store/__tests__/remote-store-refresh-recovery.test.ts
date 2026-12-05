/**
 * 回归单测（task_237）：**连续刷新后世界真相必须回到客户端**。
 *
 * 事故（owner 实机）：连续刷新数次后 RTS 画布空、角色消失、小地图也空。
 *
 * 根因链（本单定位，file:line 见 reports/weak-model/task-237-implementation.md）：
 *   ① src/app/services/remote-store/remote-store.ts 的 createRemoteStore() **构造即建连**；
 *      service 收到 hello 后**立刻回一份全量 snapshot**（session.ts 的 handleHello）。
 *   ② 快照到达时走 applySnapshot() → notify() → **遍历订阅者**；此刻订阅者可能一个都没有
 *      （notify 只通知已注册者，不回放历史）⇒ 那份快照被**静默丢弃**。
 *   ③ src/app/main/main-entry.ts 的顺序：createRemoteStore()（建连）→
 *      `await backendPreferences.getContext()`（**await = 事件循环让出**）→
 *      remote.subscribe(...)（订阅）。await 期间 WS 完全可以把首帧快照送到 ⇒ ② 命中。
 *   ④ 后果：worldStore 永远停在空世界（只有 service 再变更时才会来第二份快照）——
 *      角色列表空、RTS 画布 0 单位（还顶着「战场待命中」的假空态）、小地图无点。
 *
 * why task_210_06 / R8 的修复覆盖不到这里：R8 的 `bridge.refresh()` 重放的是
 *   **worldStore 当前那份**快照；本事故里快照**根本没进 worldStore**（丢在 remote-store 内部，
 *   在组合根订阅之前）⇒ 读口如实返回「空世界」⇒ 战场忠实地把空世界画出来。
 *   R8 修的是「快照到了 worldStore、但晚于桥订阅」；本单修的是「快照压根没到 worldStore」。
 *
 * 本测覆盖三组：
 *   ① 根因组：快照先到 / 订阅后到 ⇒ 订阅者必须立刻拿到那份快照（修复前红）。
 *   ② 循环组：连续 **3 次** 客户端刷新（remote-store → worldStore → RTS 画布投影的完整链路），
 *      每次刷新后战场都必须拿到当前副本的单位 / 任务。
 *   ③ 语义组：「尚未收到可信快照」与「真实空快照」必须可区分 —— 前者不得被说成后者。
 *
 * 单测不 mock 真件：remote-store / core store / core 总线 / world 桥接层全是生产实现；
 *   只有 WebSocket 是内存替身（不起真端口）。
 *
 * @jest-environment node
 */

import * as fs from 'fs';
import * as path from 'path';

import { emitState, resetBus } from '../../../../core/bus';
import { createStore, type CoreStore } from '../../../../core/store';
import type { UnitView, WorldState } from '../../../../core/types';
import { createSnapshotMessage } from '../../../../stratix-gateway/api/websocket/world-sync/protocol';
import { createWorldBridge, type WorldScenePort } from '../../../../world/bridge/bus-adapter';
import { createRemoteStore, type RemoteSocket, type RemoteStore } from '../remote-store';

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

/** 当前副本（真实沙盒 id —— 桥接层的 scope 过滤口径）。 */
const INSTANCE_ID = 'wsp_sandbox';

/** 内存 WebSocket 替身（与 remote-store.test.ts 同款：不起真端口）。 */
class MockSocket implements RemoteSocket {
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { readonly data: unknown }) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  readonly sent: string[] = [];
  closed = false;

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
  }

  /** 连接建立（客户端随即发 hello）。 */
  open(): void {
    this.onopen?.({});
  }

  /** 收到一帧协议消息。 */
  deliver(message: unknown): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }

  /** 断链。 */
  drop(): void {
    this.onclose?.({});
  }
}

/** 一份「有内容」的当前副本快照（角色 / 单位 / 任务齐全）。 */
function snapshotWithContent(seq: number): WorldState {
  const units: UnitView[] = [
    {
      id: 'unit_1',
      name: '单位 1',
      status: 'idle',
      missionId: null,
      power: 1,
      characterId: 'char_1',
      instanceId: INSTANCE_ID,
    },
  ];
  return {
    units,
    missions: [],
    tasks: [],
    characters: [],
    notices: [],
    links: [],
    messages: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    selectionGroups: new Map(),
    sessions: [],
    detectedAgents: [],
    activeInstanceId: INSTANCE_ID,
  } as unknown as WorldState;
}

/** 一份「真实空快照」：副本确实没有单位（**不是**没收到快照）。 */
function emptySnapshot(seq: number): WorldState {
  return { ...snapshotWithContent(seq), units: [], activeInstanceId: INSTANCE_ID } as WorldState;
}

/** 战场端口记录器（记录 RTS 画布真正收到的东西）。 */
interface PortRecord {
  units: UnitView[][];
  tasks: unknown[][];
}

function recordingPort(record: PortRecord): WorldScenePort {
  return {
    syncUnits(units) {
      record.units.push([...units]);
    },
    syncSelection() {
      // 与本单无关。
    },
    syncTasks(missions, tasks) {
      record.tasks.push([...tasks]);
    },
  };
}

/** 一次「客户端刷新」的产物：remote store + 投影缓存 + 战场端口记录。 */
interface ClientBoot {
  readonly remote: RemoteStore;
  readonly worldStore: CoreStore;
  readonly sockets: MockSocket[];
  readonly record: PortRecord;
  /** 断开（模拟壳被关掉）。 */
  dispose(): void;
}

/**
 * 复刻 src/app/main/main-entry.ts 的**装配顺序**（远程模式）：
 *   ① createRemoteStore()（构造即建连）
 *   ② —— await（首帧后端读取；事件循环在此让出，WS 快照可能在此到达）——
 *   ③ remote.subscribe(...)（投影缓存 ← 快照；并广播给 hud / world）
 *   ④ 战场装配完成 → bridge.refresh()（R8 的主动重放：把当前快照投影进画布）
 *
 * @param snapshot 服务在 hello 之后立刻回的那份快照。
 */
function bootClient(snapshot: WorldState): ClientBoot {
  const sockets: MockSocket[] = [];
  const remote = createRemoteStore('ws://127.0.0.1:0/ws/world-sync', {
    createSocket: () => {
      const socket = new MockSocket();
      sockets.push(socket);
      return socket;
    },
    reconnectDelayMs: 500,
  });
  const worldStore = createStore();
  const record: PortRecord = { units: [], tasks: [] };

  // ② 连接建立 → hello → service 立刻回快照（协议 §4.1）。
  const socket = sockets[0];
  socket.open();
  socket.deliver(createSnapshotMessage(1, snapshot));

  // ③ 组合根订阅（await 之后才发生 —— 见 main-entry.ts 的 createRemoteStore → await → subscribe）。
  const unsubscribe = remote.subscribe((state) => {
    worldStore.setState(() => state);
    emitState(state);
  });

  // ④ 战场装配完成 → 主动重放当前快照（task_210_06 / R8 的现场接缝）。
  const bridge = createWorldBridge(recordingPort(record), {
    readState: () => worldStore.getState(),
  });
  bridge.refresh?.();

  return {
    remote,
    worldStore,
    sockets,
    record,
    dispose: () => {
      bridge.destroy();
      unsubscribe();
      remote.dispose();
    },
  };
}

// ---------------------------------------------------------------------------
// ① 根因组
// ---------------------------------------------------------------------------

describe('根因：快照先到、订阅后到 ⇒ 首帧不得被丢弃（task_237）', () => {
  beforeEach(() => {
    resetBus();
  });

  afterEach(() => {
    resetBus();
  });

  it('快照在订阅之前到达时，订阅者立刻拿到那份快照（不是等下一份）', () => {
    const sockets: MockSocket[] = [];
    const remote = createRemoteStore('ws://127.0.0.1:0/ws/world-sync', {
      createSocket: () => {
        const socket = new MockSocket();
        sockets.push(socket);
        return socket;
      },
    });

    // 连接建立 → service 立刻回快照（此刻**零订阅者**）。
    sockets[0].open();
    sockets[0].deliver(createSnapshotMessage(1, snapshotWithContent(1)));
    expect(remote.getSeq()).toBe(1);

    // 组合根此时才订阅（main-entry 的 await 之后）。
    const seen: WorldState[] = [];
    remote.subscribe((state) => seen.push(state));

    // ★ 关键断言：那份快照必须被补送给订阅者 —— 否则组合根的 worldStore 永远空。
    expect(seen).toHaveLength(1);
    expect(seen[0].units.map((unit) => unit.id)).toEqual(['unit_1']);

    remote.dispose();
  });

  it('尚未收到任何快照时不回放空初始态（否则会把「没收到」说成「战场是空的」）', () => {
    const sockets: MockSocket[] = [];
    const remote = createRemoteStore('ws://127.0.0.1:0/ws/world-sync', {
      createSocket: () => {
        const socket = new MockSocket();
        sockets.push(socket);
        return socket;
      },
    });

    const seen: WorldState[] = [];
    remote.subscribe((state) => seen.push(state));

    // 没收到过快照 ⇒ 不得凭空回放一份空世界（那是「尚未收到可信快照」，不是「真实空快照」）。
    expect(seen).toHaveLength(0);
    expect(remote.getSeq()).toBeNull();

    remote.dispose();
  });

  it('真实空快照照样送达订阅者（空世界是正常空态，不是故障）', () => {
    const sockets: MockSocket[] = [];
    const remote = createRemoteStore('ws://127.0.0.1:0/ws/world-sync', {
      createSocket: () => {
        const socket = new MockSocket();
        sockets.push(socket);
        return socket;
      },
    });

    const seen: WorldState[] = [];
    remote.subscribe((state) => seen.push(state));

    sockets[0].open();
    sockets[0].deliver(createSnapshotMessage(1, emptySnapshot(1)));

    expect(seen).toHaveLength(1);
    expect(seen[0].units).toHaveLength(0);
    expect(remote.getSeq()).toBe(1);

    remote.dispose();
  });
});

// ---------------------------------------------------------------------------
// ② 循环组：连续 3 次客户端刷新 → 画布必须恢复
// ---------------------------------------------------------------------------

describe('连续刷新恢复：remote-store → worldStore → RTS 画布投影（task_237）', () => {
  beforeEach(() => {
    resetBus();
  });

  afterEach(() => {
    resetBus();
  });

  it('连续 3 次客户端刷新，每次刷新后战场都拿到当前副本的单位', () => {
    for (let round = 1; round <= 3; round += 1) {
      const client = bootClient(snapshotWithContent(round));
      try {
        // 投影缓存拿到了世界真相（组合根的 worldStore）。
        expect(client.worldStore.getState().units.map((unit) => unit.id)).toEqual(['unit_1']);
        // RTS 画布投影：战场端口真的收到了这一副本的单位。
        expect(client.record.units.length).toBeGreaterThan(0);
        expect(client.record.units[client.record.units.length - 1].map((unit) => unit.id)).toEqual([
          'unit_1',
        ]);
      } finally {
        client.dispose();
      }
    }
  });

  it('刷新后画布拿到的单位属于**当前副本**（副本隔离不回归）', () => {
    const snapshot = snapshotWithContent(1);
    const polluted: WorldState = {
      ...snapshot,
      units: [
        ...snapshot.units,
        {
          id: 'unit_foreign',
          name: '别的副本',
          status: 'idle',
          missionId: null,
          power: 1,
          characterId: 'char_x',
          instanceId: 'wsp_other',
        },
      ],
    } as WorldState;

    const client = bootClient(polluted);
    try {
      const projected = client.record.units[client.record.units.length - 1].map((unit) => unit.id);
      expect(projected).toEqual(['unit_1']);
    } finally {
      client.dispose();
    }
  });
});

// ---------------------------------------------------------------------------
// ④ 装配契约组：组合根的接线（main-entry 起不来在 node 下 —— 源码钉桩，与仓库既有先例同款）
// ---------------------------------------------------------------------------

const MAIN_ENTRY_SOURCE = fs.readFileSync(
  path.join(__dirname, '..', '..', '..', 'main', 'main-entry.ts'),
  'utf-8'
);

describe('组合根接线：真相必须送到 HUD 与战场（task_237）', () => {
  test('HUD 适配器挂载后补发一次当前真相（否则 HUD 错过早到的首帧）', () => {
    const mountIndex = MAIN_ENTRY_SOURCE.indexOf('const unmountAdapter = adapter.mount();');
    expect(mountIndex).toBeGreaterThanOrEqual(0);
    const tail = MAIN_ENTRY_SOURCE.slice(mountIndex, mountIndex + 400);
    // 补发只在**收到过快照**时做（没收到 ≠ 空，铁律 4）。
    expect(tail).toMatch(/remote\.getSeq\(\) !== null/);
    expect(tail).toMatch(/emitState\(worldStore\.getState\(\)\)/);
  });

  test('首帧 POST_RENDER 的补发：远程模式只在**没收到过快照**时跳过', () => {
    const hookIndex = MAIN_ENTRY_SOURCE.indexOf('Phaser.Core.Events.POST_RENDER');
    expect(hookIndex).toBeGreaterThanOrEqual(0);
    const tail = MAIN_ENTRY_SOURCE.slice(hookIndex, hookIndex + 600);
    expect(tail).toMatch(/remote\.getSeq\(\) === null/);
    expect(tail).toMatch(/emitState\(worldStore\.getState\(\)\)/);
  });

  test('战场空态层只在**当前可信**时说「战场是空的」（假空世界不许出现）', () => {
    const emptyIndex = MAIN_ENTRY_SOURCE.indexOf('mountBattlefieldEmpty(');
    expect(emptyIndex).toBeGreaterThanOrEqual(0);
    const tail = MAIN_ENTRY_SOURCE.slice(emptyIndex, emptyIndex + 900);
    expect(tail).toMatch(/remote\.getStatus\(\) !== 'live'/);
  });

  test('world-sync 存活性端口接进主屏（状态条有真相源）', () => {
    expect(MAIN_ENTRY_SOURCE).toMatch(/worldSync: worldSyncStatus/);
    expect(MAIN_ENTRY_SOURCE).toMatch(/remote\.subscribeStatus\(/);
  });
});

// ---------------------------------------------------------------------------
// ③ 语义组：存活性三态（尚未收到 / 可信 / 断线）
// ---------------------------------------------------------------------------

describe('存活性：可区分「尚未收到可信快照」与「真实空快照」（task_237）', () => {
  beforeEach(() => {
    resetBus();
    jest.useFakeTimers();
  });

  afterEach(() => {
    resetBus();
    jest.useRealTimers();
  });

  it('connecting → live → stale → live：断线重连后状态如实切换', () => {
    const sockets: MockSocket[] = [];
    const remote = createRemoteStore('ws://127.0.0.1:0/ws/world-sync', {
      createSocket: () => {
        const socket = new MockSocket();
        sockets.push(socket);
        return socket;
      },
      reconnectDelayMs: 500,
    });

    // 尚未收到可信快照。
    expect(remote.getStatus()).toBe('connecting');

    sockets[0].open();
    sockets[0].deliver(createSnapshotMessage(1, snapshotWithContent(1)));
    expect(remote.getStatus()).toBe('live');

    // 断链：视图不可信（但快照还在 —— 铁律 4）。
    sockets[0].drop();
    expect(remote.getStatus()).toBe('stale');
    expect(remote.getState().units.map((unit) => unit.id)).toEqual(['unit_1']);

    // 重连成功 → 新的全量快照 → 恢复可信。
    jest.advanceTimersByTime(500);
    sockets[1].open();
    sockets[1].deliver(createSnapshotMessage(2, snapshotWithContent(2)));
    expect(remote.getStatus()).toBe('live');

    remote.dispose();
  });

  it('订阅存活性变化：注册后立刻拿到当前态', () => {
    const sockets: MockSocket[] = [];
    const remote = createRemoteStore('ws://127.0.0.1:0/ws/world-sync', {
      createSocket: () => {
        const socket = new MockSocket();
        sockets.push(socket);
        return socket;
      },
    });

    const seen: string[] = [];
    remote.subscribeStatus((status) => seen.push(status));
    expect(seen).toEqual(['connecting']);

    sockets[0].open();
    sockets[0].deliver(createSnapshotMessage(1, snapshotWithContent(1)));
    expect(seen).toEqual(['connecting', 'live']);

    remote.dispose();
  });
});
