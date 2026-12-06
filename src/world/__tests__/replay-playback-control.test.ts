/**
 * 回放播放控制的世界侧（@since task_210_04，M1④「统一暂停、Esc 退出与动画预算」）。
 *
 * 覆盖三件事：
 *   ① ReplayLayer 的动画预算：没有化身不空转、全场至多一张表、暂停定格、
 *      恢复不新建第二张表、reduced-motion 静态可读、析构幂等；
 *   ② BattlefieldScene 的控制拍：pause 冻结（化身动画 + 在飞的镜头补间 + 帧末聚焦），
 *      resume 解冻，exit 把化身 / 气泡 / 旗子 / 高亮 / 聚焦定时器 / 镜头补间一并收干净
 *      并把镜头送回全景；
 *   ③ 控制拍绝不影响真实任务状态（不动单位、不动任务浮标）。
 *
 * why 能直接测真场景类：Phaser 在 node 环境跑不起来（无 window/document），
 *   所以这里把 'phaser' 模块替换成最小桩（同 battlefield-scene-reset.test.ts 的做法），
 *   只把表现层换成可观测的假对象 —— 被测的是「控制拍怎么影响表现」，不碰渲染细节。
 *
 * @jest-environment node
 */

import type Phaser from 'phaser';

import type { ReplayBeat } from '../../core/types';
import { DEFAULT_WORLD_BOUNDS, overviewPose } from '../camera';
import type { ReplayAvatar } from '../objects/replay-board';
import { ReplayLayer } from '../objects/replay-layer';
import { BattlefieldScene } from '../scenes/BattlefieldScene';

jest.mock('phaser', () => {
  class Scene {
    constructor(_config?: unknown) {}
  }
  return {
    __esModule: true,
    default: {
      Scene,
      Scenes: { Events: { SHUTDOWN: 'shutdown' } },
    },
  };
});

// ============================================================================
// ① ReplayLayer：动画预算（表的数量、暂停定格、reduced-motion、幂等析构）
// ============================================================================

interface FakeTimer {
  readonly delay: number;
  readonly callback: () => void;
  removed: boolean;
  paused: boolean;
}

interface FakeScene {
  readonly scene: Phaser.Scene;
  readonly timers: FakeTimer[];
  /** 推进墙钟（ms）。 */
  advance(ms: number): void;
  /** 呼吸环半径序列（画出来的证据 —— 用来判「画面有没有动」）。 */
  readonly radii: number[];
}

function fakeScene(options: { reducedMotion?: boolean } = {}): FakeScene {
  const timers: FakeTimer[] = [];
  const radii: number[] = [];
  let now = 0;
  const scene = {
    registry: {
      get: (key: string) => (options.reducedMotion && key === 'stratix:reduced-motion' ? true : undefined),
    },
    time: {
      get now(): number { return now; },
      addEvent: (config: { delay: number; loop: boolean; callback: () => void }) => {
        const timer: FakeTimer = { delay: config.delay, callback: config.callback, removed: false, paused: false };
        timers.push(timer);
        return {
          remove: () => { timer.removed = true; },
          get paused() { return timer.paused; },
          set paused(value: boolean) { timer.paused = value; },
        };
      },
    },
    add: {
      graphics: () => ({
        clear: () => {},
        fillStyle: () => {},
        fillCircle: () => {},
        lineStyle: () => {},
        strokeCircle: (x: number, y: number, radius: number) => { radii.push(radius); },
        lineBetween: () => {},
        beginPath: () => {},
        arc: () => {},
        strokePath: () => {},
      }),
      text: () => ({ setOrigin: () => {}, setText: () => {} }),
      container: () => ({ setDepth: () => {}, setPosition: () => {}, destroy: () => {} }),
    },
  };
  return {
    scene: scene as unknown as Phaser.Scene,
    timers,
    radii,
    advance: (ms: number) => { now += ms; },
  };
}

function avatar(characterId: string, phase: ReplayAvatar['phase'] = 'spawn'): ReplayAvatar {
  return { characterId, phase, slotIndex: 0, at: 0, label: '施工' };
}

describe('ReplayLayer：动画预算（task_210_04）', () => {
  test('没有化身不空转：构造后无表；第一个化身进场才开一张，且不为每个化身各开一张', () => {
    const { scene, timers } = fakeScene();
    const layer = new ReplayLayer(scene);

    expect(timers).toHaveLength(0);
    expect(layer.animating).toBe(false);

    layer.upsert(avatar('ch-1'), { x: 10, y: 20 });
    expect(timers).toHaveLength(1);
    expect(layer.animating).toBe(true);

    layer.upsert(avatar('ch-2'), { x: 30, y: 40 });
    expect(timers).toHaveLength(1);
  });

  test('暂停定格：停表、时钟不走；恢复从同一画面继续，且不新建第二张表', () => {
    const { scene, timers, radii, advance } = fakeScene();
    const layer = new ReplayLayer(scene);
    layer.upsert(avatar('ch-1'), { x: 0, y: 0 });

    advance(160);
    timers[0]?.callback();
    const frozenRadius = radii.at(-1);

    layer.setPaused(true);
    expect(layer.animating).toBe(false);
    // 暂停不销毁表：同一张表被按住（恢复时不新建第二张）
    expect(timers[0]?.paused).toBe(true);
    expect(timers[0]?.removed).toBe(false);

    // 暂停期间墙钟继续走（真实世界不会因为面板暂停而停表）
    advance(500);
    layer.setPaused(false);
    expect(layer.animating).toBe(true);
    expect(timers).toHaveLength(1);

    timers[0]?.callback();
    // 恢复后的第一帧与暂停前那一帧**同形** ⇒ 画面从原处继续（没有跳变）
    expect(radii.at(-1)).toBeCloseTo(frozenRadius ?? 0, 6);
  });

  test('reduced-motion：静态可读（不开表也能看出相位）', () => {
    const { scene, timers } = fakeScene({ reducedMotion: true });
    const layer = new ReplayLayer(scene);
    layer.upsert(avatar('ch-1', 'spawn'), { x: 0, y: 0 });

    expect(timers).toHaveLength(0);
    expect(layer.animating).toBe(false);
    expect(layer.avatarCount).toBe(1);
  });

  test('清场与析构都收表；析构幂等，析构后不复活任何东西', () => {
    const { scene, timers } = fakeScene();
    const layer = new ReplayLayer(scene);
    layer.upsert(avatar('ch-1'), { x: 0, y: 0 });
    expect(layer.animating).toBe(true);

    layer.clear();
    expect(layer.animating).toBe(false);
    expect(layer.avatarCount).toBe(0);

    layer.destroy();
    layer.destroy();
    layer.upsert(avatar('ch-2'), { x: 0, y: 0 });
    expect(layer.animating).toBe(false);
    expect(layer.avatarCount).toBe(0);
    expect(timers).toHaveLength(1);
  });
});

// ============================================================================
// ② BattlefieldScene：控制拍（暂停冻结 / 恢复 / 退场收干净）
// ============================================================================

interface FakeTween {
  readonly remove: jest.Mock;
  readonly pause: jest.Mock;
  readonly resume: jest.Mock;
  readonly getValue: () => number;
  readonly config: { onUpdate?: (tween: FakeTween) => void };
}

interface SceneInternals {
  replayLayer: { setPaused: jest.Mock; clear: jest.Mock; upsert: jest.Mock };
  speechLayer: {
    clearUnit: jest.Mock;
    clearAnchor: jest.Mock;
    setAnchor: jest.Mock;
    speak: jest.Mock;
    speakText: jest.Mock;
  };
  taskFxLayer: { clearFlagsWithPrefix: jest.Mock; raiseFlag: jest.Mock };
  buildingLayer: { clearHighlight: jest.Mock; highlight: jest.Mock };
  director: { releaseByManual: jest.Mock };
  view: { current: { center: { x: number; y: number }; zoom: number }; apply: jest.Mock; clearOvershoot: jest.Mock };
  scale: { width: number; height: number };
  time: { now: number; delayedCall: jest.Mock };
  tweens: { addCounter: jest.Mock };
  mapBuildings: unknown[];
  units: { list: () => unknown[] };
  taskFx: { markers: Map<string, unknown> };
}

function makeScene(): {
  scene: BattlefieldScene;
  internals: SceneInternals;
  focusTimers: { remove: jest.Mock; paused: boolean; callback: () => void }[];
  tweens: FakeTween[];
} {
  const scene = new BattlefieldScene();
  const internals = scene as unknown as SceneInternals;
  const focusTimers: { remove: jest.Mock; paused: boolean; callback: () => void }[] = [];
  const tweens: FakeTween[] = [];

  internals.replayLayer = { setPaused: jest.fn(), clear: jest.fn(), upsert: jest.fn() };
  internals.speechLayer = {
    clearUnit: jest.fn(),
    clearAnchor: jest.fn(),
    setAnchor: jest.fn(),
    speak: jest.fn(),
    speakText: jest.fn(),
  };
  internals.taskFxLayer = { clearFlagsWithPrefix: jest.fn(), raiseFlag: jest.fn() };
  internals.buildingLayer = { clearHighlight: jest.fn(), highlight: jest.fn() };
  internals.director = { releaseByManual: jest.fn() };
  internals.view = {
    current: { center: { x: 0, y: 0 }, zoom: 1 },
    apply: jest.fn(),
    clearOvershoot: jest.fn(),
  };
  internals.scale = { width: 1280, height: 720 };
  internals.time = {
    now: 0,
    delayedCall: jest.fn((_delay: number, callback: () => void) => {
      const timer = { remove: jest.fn(), paused: false, callback };
      focusTimers.push(timer);
      return timer;
    }),
  };
  internals.tweens = {
    addCounter: jest.fn((config: FakeTween['config']) => {
      const tween: FakeTween = {
        remove: jest.fn(),
        pause: jest.fn(),
        resume: jest.fn(),
        getValue: () => 1,
        config,
      };
      tweens.push(tween);
      return tween;
    }),
  };
  internals.mapBuildings = [];
  return { scene, internals, focusTimers, tweens };
}

const CONTROL_BEAT: Omit<ReplayBeat, 'control'> = { at: 0, kind: 'work' };

function controlBeat(control: 'pause' | 'resume' | 'exit'): ReplayBeat {
  return { ...CONTROL_BEAT, control };
}

describe('BattlefieldScene：回放控制拍（task_210_04）', () => {
  test('pause 冻结化身动画 + 在飞的镜头补间 + 未落地的帧末聚焦', () => {
    const { scene, internals, focusTimers, tweens } = makeScene();

    scene.syncReplayBeat({ at: 1, kind: 'spawn', characterId: 'ch-1', taskId: 't-1' });
    expect(focusTimers).toHaveLength(1);
    focusTimers[0]?.callback();
    expect(tweens).toHaveLength(1);

    scene.syncReplayBeat(controlBeat('pause'));

    expect(internals.replayLayer.setPaused).toHaveBeenCalledWith(true);
    expect(tweens[0]?.pause).toHaveBeenCalled();
    // 冻结期间来的新拍不排新的聚焦（镜头不许自己动）
    scene.syncReplayBeat({ at: 2, kind: 'work', characterId: 'ch-2', taskId: 't-2' });
    expect(focusTimers).toHaveLength(1);
  });

  test('resume 解冻化身动画与镜头补间，并补上冻结期间攒下的落位点', () => {
    const { scene, internals, focusTimers, tweens } = makeScene();
    scene.syncReplayBeat({ at: 1, kind: 'spawn', characterId: 'ch-1', taskId: 't-1' });
    focusTimers[0]?.callback();

    scene.syncReplayBeat(controlBeat('pause'));
    scene.syncReplayBeat({ at: 2, kind: 'work', characterId: 'ch-2', taskId: 't-2' });
    expect(focusTimers).toHaveLength(1);

    scene.syncReplayBeat(controlBeat('resume'));

    expect(internals.replayLayer.setPaused).toHaveBeenLastCalledWith(false);
    expect(tweens[0]?.resume).toHaveBeenCalled();
    // 攒下的落位点在恢复时补排一次（暂停 ≠ 丢镜头）
    expect(focusTimers).toHaveLength(2);
  });

  test('exit 收干净：化身/气泡/旗子/高亮 + 聚焦定时器 + 镜头补间，并把镜头送回全景', () => {
    const { scene, internals, focusTimers, tweens } = makeScene();

    scene.syncReplayBeat({ at: 1, kind: 'spawn', characterId: 'ch-1', taskId: 't-1' });
    focusTimers[0]?.callback();
    expect(tweens).toHaveLength(1);

    scene.syncReplayBeat({ at: 2, kind: 'done', characterId: 'ch-1', taskId: 't-1' });
    expect(internals.taskFxLayer.raiseFlag).toHaveBeenCalled();
    // 第三拍：帧末聚焦已排期、还没落地
    scene.syncReplayBeat({ at: 3, kind: 'work', characterId: 'ch-2', taskId: 't-2' });
    expect(focusTimers).toHaveLength(2);
    const flying = tweens.length;

    scene.syncReplayBeat(controlBeat('exit'));

    expect(internals.replayLayer.clear).toHaveBeenCalled();
    expect(internals.taskFxLayer.clearFlagsWithPrefix).toHaveBeenCalledWith('replay:');
    expect(internals.buildingLayer.clearHighlight).toHaveBeenCalled();
    expect(internals.speechLayer.clearAnchor).toHaveBeenCalledWith('replay:ch-1');
    // 未落地的帧末聚焦被取消
    expect(focusTimers[1]?.remove).toHaveBeenCalled();
    // 在飞的镜头补间被取消
    expect(tweens[flying - 1]?.remove).toHaveBeenCalled();

    // 镜头回全景（补间建了 + 位姿落在 overview）
    expect(tweens.length).toBe(flying + 1);
    const home = tweens[flying];
    home?.config.onUpdate?.(home);
    const pose = internals.view.apply.mock.calls.at(-1)?.[0] as { center: { x: number; y: number } };
    const expected = overviewPose({ width: 1280, height: 720 }, DEFAULT_WORLD_BOUNDS);
    expect(pose.center.x).toBeCloseTo(expected.center.x, 6);
    expect(pose.center.y).toBeCloseTo(expected.center.y, 6);
  });

  test('reset 只清场、不回全景（seek 的语义与退场分开）', () => {
    const { scene, internals, tweens } = makeScene();
    scene.syncReplayBeat({ at: 1, kind: 'spawn', characterId: 'ch-1', taskId: 't-1' });

    scene.syncReplayBeat({ at: 0, kind: 'reset' });

    expect(internals.replayLayer.clear).toHaveBeenCalled();
    // 没有新建镜头补间 ⇒ 没有「回全景」的动作
    expect(tweens).toHaveLength(0);
    expect(internals.view.clearOvershoot).not.toHaveBeenCalled();
  });

  test('控制拍不影响真实任务状态（单位与任务浮标都不动）', () => {
    const { scene, internals } = makeScene();

    scene.syncReplayBeat(controlBeat('pause'));
    scene.syncReplayBeat(controlBeat('resume'));
    scene.syncReplayBeat(controlBeat('exit'));

    expect(internals.units.list()).toHaveLength(0);
    expect(internals.taskFx.markers.size).toBe(0);
  });
});
