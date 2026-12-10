/**
 * 单测：相机视图态端口（app/main/camera-view-port.ts，@since task_224 / S2b）——
 *   只认 world 通道的 camera.viewmode；订阅即推当前值；facts 在事件到达那一刻现算；
 *   退订后不再收到推送。
 *
 * 三个注入件全用假的：onWorldEvent 记下世界事件处理器（测试里手动调它 = 模拟总线派发），
 * getState 返回一份测试可改的世界态，overviewItems 返回测试给定的总览项（不碰 world 的真实口径 ——
 * 那是 project-overview 相关用例的事；这里只验端口怎么用这些注入件）。
 * @jest-environment node
 */

import { createInitialState } from '../../core/store';
import type { ProjectInstanceView, WorldEvent, WorldState } from '../../core/types';
import type { CameraViewEvent } from '../../hud/screens/main-screen-view';
import type { ProjectOverviewItem } from '../../world/bridge/bus-adapter';

import { createCameraViewPort, type CameraViewPortDeps } from '../main/camera-view-port';

function instance(instanceId: string): ProjectInstanceView {
  return {
    instanceId,
    projectId: 'project_alpha',
    path: `/work/${instanceId}`,
    title: instanceId,
    lastOpenedAt: 1,
    pinned: false,
    archived: false,
    status: 'idle',
  };
}

function overviewItem(patch: Partial<ProjectOverviewItem> = {}): ProjectOverviewItem {
  return {
    instanceId: 'wsp_a',
    projectName: 'Alpha',
    current: false,
    archived: false,
    active: null,
    activeTaskCount: null,
    queuedTaskCount: null,
    unitStatusCounts: null,
    units: null,
    anomalyLabels: null,
    hasAnomaly: null,
    directoryMissing: false,
    ...patch,
  };
}

/** 假世界：一份可改的世界态 + 一份总览项 + 记下总线处理器的 onWorldEvent。 */
interface FakeWorld {
  readonly deps: CameraViewPortDeps;
  /** 此刻的世界态（测试可直接改）。 */
  state: WorldState;
  /** 此刻的总览项（测试可直接改）。 */
  items: readonly ProjectOverviewItem[];
  /** overviewItems 被调用的次数（端口每算一次 facts 就调一次）。 */
  overviewCalls: number;
  /** 假总线登记着的世界事件处理器。 */
  readonly worldHandlers: Array<(event: WorldEvent) => void>;
  /** 模拟总线派发一条世界事件。 */
  emit(event: WorldEvent): void;
}

function fakeWorld(): FakeWorld {
  const world: FakeWorld = {
    deps: {
      onWorldEvent: (handler) => {
        world.worldHandlers.push(handler);
        return () => {
          const index = world.worldHandlers.indexOf(handler);
          if (index >= 0) world.worldHandlers.splice(index, 1);
        };
      },
      getState: () => world.state,
      overviewItems: () => {
        world.overviewCalls += 1;
        return world.items;
      },
    },
    state: { ...createInitialState(), projectInstances: [instance('wsp_a')] },
    items: [overviewItem()],
    overviewCalls: 0,
    worldHandlers: [],
    emit: (event) => {
      for (const handler of [...world.worldHandlers]) handler(event);
    },
  };
  return world;
}

// ============================================================================
// 1. 订阅即推当前值
// ============================================================================

describe('createCameraViewPort：订阅即推当前值', () => {
  test('subscribe 注册后立刻推一次 { mode: "battlefield", facts }，facts 三个数与假数据一致', () => {
    const world = fakeWorld();
    world.state = {
      ...createInitialState(),
      activeInstanceId: 'wsp_b',
      projectInstances: [instance('wsp_a'), instance('wsp_b'), instance('wsp_c')],
    };
    // 口径：active 严格等于 true 才算活跃（null / false 都不算）；current 那一条的名字是当前副本名。
    world.items = [
      overviewItem({ instanceId: 'wsp_a', projectName: 'Alpha', active: true }),
      overviewItem({ instanceId: 'wsp_b', projectName: '默认沙盒', active: true, current: true }),
      overviewItem({ instanceId: 'wsp_c', projectName: 'Gamma', active: null }),
      overviewItem({ instanceId: 'wsp_d', projectName: 'Delta', active: false }),
    ];
    const port = createCameraViewPort(world.deps);

    const seen: CameraViewEvent[] = [];
    port.subscribe((event) => seen.push(event));

    expect(seen).toHaveLength(1);
    expect(seen[0]).toEqual({
      mode: 'battlefield',
      facts: { projectCount: 3, activeCount: 2, currentProjectName: '默认沙盒' },
    });
    // 同步读口与推出去的值是同一个态（首帧渲染用）。
    expect(port.mode).toBe('battlefield');
  });

  test('没有当前副本 ⇒ currentProjectName 为 null；世界态里没有副本清单 ⇒ projectCount 为 0', () => {
    const world = fakeWorld();
    world.state = { ...createInitialState() };
    world.items = [overviewItem({ current: false })];
    const port = createCameraViewPort(world.deps);

    const seen: CameraViewEvent[] = [];
    port.subscribe((event) => seen.push(event));

    expect(seen[0]?.facts).toEqual({ projectCount: 0, activeCount: 0, currentProjectName: null });
  });

  test('没人订阅时不在总线上挂监听；第一个订阅者到来才接，且只接一条（多个订阅者共用）', () => {
    const world = fakeWorld();
    const port = createCameraViewPort(world.deps);
    expect(world.worldHandlers).toHaveLength(0);

    port.subscribe(() => undefined);
    expect(world.worldHandlers).toHaveLength(1);
    port.subscribe(() => undefined);
    port.subscribe(() => undefined);
    expect(world.worldHandlers).toHaveLength(1);
  });
});

// ============================================================================
// 2. camera.viewmode ⇒ 更新并推给所有订阅者；facts 是那一刻的现算值
// ============================================================================

describe('createCameraViewPort：视图态翻转', () => {
  test('camera.viewmode ⇒ 两个订阅者各收到恰好一次 overview，facts 是那一刻 getState() 的现算值', () => {
    const world = fakeWorld();
    const port = createCameraViewPort(world.deps);
    const a = jest.fn();
    const b = jest.fn();
    port.subscribe(a);
    port.subscribe(b);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);

    // 订阅之后世界态变了：facts 不许还是订阅那一刻的旧值（不缓存）。
    world.state = {
      ...createInitialState(),
      activeInstanceId: 'wsp_e',
      projectInstances: [instance('wsp_a'), instance('wsp_b'), instance('wsp_c'), instance('wsp_d'), instance('wsp_e')],
    };
    world.items = [
      overviewItem({ instanceId: 'wsp_a', active: true }),
      overviewItem({ instanceId: 'wsp_e', projectName: 'Echo', active: true, current: true }),
    ];
    world.emit({ type: 'camera.viewmode', mode: 'overview' });

    expect(a).toHaveBeenCalledTimes(2);
    expect(b).toHaveBeenCalledTimes(2);
    const expected: CameraViewEvent = {
      mode: 'overview',
      facts: { projectCount: 5, activeCount: 2, currentProjectName: 'Echo' },
    };
    expect(a.mock.calls[1]?.[0]).toEqual(expected);
    expect(b.mock.calls[1]?.[0]).toEqual(expected);
    expect(port.mode).toBe('overview');

    // 再翻回去：同样每个订阅者恰好一次。
    world.emit({ type: 'camera.viewmode', mode: 'battlefield' });
    expect(a).toHaveBeenCalledTimes(3);
    expect(b).toHaveBeenCalledTimes(3);
    expect(a.mock.calls[2]?.[0].mode).toBe('battlefield');
    expect(port.mode).toBe('battlefield');
  });

  test('facts 是「那一刻」的：同一条事件之后世界态再变，已推出去的 facts 不跟着变', () => {
    const world = fakeWorld();
    const port = createCameraViewPort(world.deps);
    const seen: CameraViewEvent[] = [];
    port.subscribe((event) => seen.push(event));

    world.emit({ type: 'camera.viewmode', mode: 'overview' });
    const pushed = seen[1];
    world.state = {
      ...createInitialState(),
      projectInstances: [instance('wsp_a'), instance('wsp_b')],
    };
    world.items = [overviewItem({ active: true }), overviewItem({ active: true })];

    expect(pushed?.facts).toEqual({ projectCount: 1, activeCount: 0, currentProjectName: null });
  });

  test.each<[string, WorldEvent]>([
    ['camera.moved（相机位移 ≠ 视图态翻转）', { type: 'camera.moved', center: { x: 12, y: 34 }, zoom: 1.5 }],
    ['camera.overview（core → world 的转发形态）', { type: 'camera.overview' }],
    ['camera.exit-overview（core → world 的转发形态）', { type: 'camera.exit-overview' }],
    ['project.click', { type: 'project.click', instanceId: 'wsp_a' }],
  ])('别的事件类型被忽略：%s', (_name, event) => {
    const world = fakeWorld();
    const port = createCameraViewPort(world.deps);
    const handler = jest.fn();
    port.subscribe(handler);
    const callsAfterSubscribe = world.overviewCalls;

    world.emit(event);

    expect(handler).toHaveBeenCalledTimes(1);
    expect(port.mode).toBe('battlefield');
    // 忽略 = 连 facts 都不算（不在世界态上白跑一遍总览项）。
    expect(world.overviewCalls).toBe(callsAfterSubscribe);
  });
});

// ============================================================================
// 3. 退订与订阅者不在场时的翻转
// ============================================================================

describe('createCameraViewPort：退订', () => {
  test('退订闭包调用后：手动调用世界处理器不再推给已退订的订阅者；另一个订阅者照常收到', () => {
    const world = fakeWorld();
    const port = createCameraViewPort(world.deps);
    const a = jest.fn();
    const b = jest.fn();
    const stopA = port.subscribe(a);
    port.subscribe(b);

    stopA();
    world.emit({ type: 'camera.viewmode', mode: 'overview' });

    expect(a).toHaveBeenCalledTimes(1);
    expect(a.mock.calls[0]?.[0].mode).toBe('battlefield');
    expect(b).toHaveBeenCalledTimes(2);
    expect(b.mock.calls[1]?.[0].mode).toBe('overview');

    // 退订是幂等的：再调一次不抛错，也不影响别人。
    expect(() => stopA()).not.toThrow();
    world.emit({ type: 'camera.viewmode', mode: 'battlefield' });
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(3);
  });

  test('订阅者在回调里退订自己：不抛错，之后的推送不再到达', () => {
    const world = fakeWorld();
    const port = createCameraViewPort(world.deps);
    const seen: Array<CameraViewEvent['mode']> = [];
    let stopSelf: (() => void) | null = null;
    stopSelf = port.subscribe((event) => {
      seen.push(event.mode);
      stopSelf?.();
    });

    world.emit({ type: 'camera.viewmode', mode: 'overview' });
    world.emit({ type: 'camera.viewmode', mode: 'battlefield' });

    expect(seen).toEqual(['battlefield', 'overview']);
  });

  test('所有订阅者都退订后（HUD 不在场）的翻转照样记下：重新订阅时注册推的就是最新态', () => {
    const world = fakeWorld();
    const port = createCameraViewPort(world.deps);
    const stop = port.subscribe(() => undefined);
    stop();

    world.emit({ type: 'camera.viewmode', mode: 'overview' });
    expect(port.mode).toBe('overview');

    const seen: CameraViewEvent[] = [];
    port.subscribe((event) => seen.push(event));

    expect(seen).toHaveLength(1);
    expect(seen[0]?.mode).toBe('overview');
  });

  test('没有订阅者时到达的 camera.viewmode 只记态、不算 facts（子屏期间不白算总览项）', () => {
    const world = fakeWorld();
    const port = createCameraViewPort(world.deps);
    const stop = port.subscribe(() => undefined);
    stop();
    const callsBefore = world.overviewCalls;

    world.emit({ type: 'camera.viewmode', mode: 'overview' });

    expect(world.overviewCalls).toBe(callsBefore);
    expect(port.mode).toBe('overview');
  });
});
