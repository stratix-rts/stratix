/**
 * 测试职责：**任务生命周期气泡的事件路 / 快照路同口径**（@since mission_1796617749529_82）。
 *   覆盖三段：
 *     ① 口径函数（objects/speech-trigger.ts）：话语键 ↔ 生命周期信号 ↔ 气泡动作；
 *     ② 接线：快照路（state 通道的相位跳变）与事件路（world 通道的 task.* 事件）
 *        产出**同一句话**、走**同一块频率板**；
 *     ③ 闸门：首帧不补说（存量状态不当新事件播报）、冷却不被绕过。
 * 输入：真实 core/bus + 真实 createWorldBridge + 真 BattlefieldScene（私有表现层用假件替换，
 *   但**气泡板与话术触发链用真的** —— 被测的正是「两路共用同一块板」这件事）。
 * 输出：断言（无返回值）。
 * 禁止事项：
 *   1. mock 总线 —— 桥接层唯一的职责就是接在总线上，mock 掉等于把被测行为一起 mock 掉；
 *   2. 在本文件实现接线逻辑 —— 这里只断言「谁在什么时候说了什么」。
 *
 * why 能直接测真场景类：Phaser 在 node 环境跑不起来（无 window/document），
 *   所以这里把 'phaser' 模块替换成最小桩（与 personality-wiring.test.ts 同一手法）。
 */

import { emitState, emitWorldEvent, resetBus, type Unsubscribe } from '../../core/bus';
import { createInitialState } from '../../core/store';
import {
  SPEECH_EVENT_POOLS,
  SPEECH_STATE_POOLS,
  createSpeechCopyPicker,
  type SpeechKey,
} from '../../core/theme/bubble-copy';
import type { CharacterTask, CharacterView, UnitView, WorldState } from '../../core/types';
import { TaskPhaseBoard } from '../appearance/task-animation';
import type { UnitTaskPhase } from '../appearance/unit-animation';
import { createWorldBridge, type WorldScenePort } from '../bridge/bus-adapter';
import { personalityIndex } from '../bridge/personality-index';
import { SpeechBubbleBoard } from '../objects/speech-bubble';
import {
  SpeechTrigger,
  snapshotTaskSpeechSignal,
  taskSpeechActionFor,
  taskSpeechSignalForKey,
} from '../objects/speech-trigger';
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

/* ------------------------------------------------------------------ *
 * 夹具
 * ------------------------------------------------------------------ */

/** 一个够用的角色档案（人设解析只关心 persona）。 */
function makeCharacter(id: string, persona: string): CharacterView {
  return { id, name: `角色 ${id}`, persona, level: 1, experience: 0 };
}

/** 一条够用的角色任务（只用到接线关心的字段）。 */
function makeTask(
  id: string,
  characterId: string,
  status: CharacterTask['status'] = 'running',
): CharacterTask {
  return {
    id,
    characterId,
    prompt: '把演示跑通',
    status,
    createdAt: 0,
    startedAt: 0,
    endedAt: null,
    output: '',
  };
}

/** 一个够用的单位视图（战场认单位靠 id + characterId）。 */
function makeUnitView(id: string, characterId: string): UnitView {
  return {
    id,
    name: id,
    status: 'idle',
    missionId: null,
    power: 1,
    characterId,
  } as unknown as UnitView;
}

/** 触发链收到的一次状态信号（记录「谁被喂了什么状态」）。 */
interface TriggerSignal {
  readonly unitId: string;
  readonly thinking?: boolean;
  readonly busy?: boolean;
}

/**
 * 真场景 + 真气泡板 + 真话术触发链（私有表现层其余用假件替换）。
 *
 * why 气泡板与触发链用真的：被测的正是「两路共用同一块板 ⇒ 节奏逐字一致」——
 *   假件会把冷却 / 沉降期 / 同状态节流一起 mock 掉，测试就写虚了。
 * why 时钟可推进：沉降期 1200ms、同单位冷却 5000ms 都要靠推进时钟才能测。
 */
function createHarness(units: readonly { id: string; characterId: string }[]) {
  const clock = { now: 1_000_000 };
  const scene = new BattlefieldScene();
  const phases = new TaskPhaseBoard();
  /** 板上记着相位的单位 id（假件要复刻真 UnitLayer 的「离场清相位」语义）。 */
  const phaseIds = new Set<string>();
  const picker = createSpeechCopyPicker({ random: () => 0.42 });
  const board = new SpeechBubbleBoard({ now: () => clock.now, picker });
  const trigger = new SpeechTrigger({ now: () => clock.now, picker });
  const signals: TriggerSignal[] = [];

  const internals = scene as unknown as Record<string, unknown>;

  internals.time = clock;
  internals.unitLayer = {
    setTaskPhase: (unitId: string, phase: UnitTaskPhase, taskId?: string) => {
      if (phase === 'none') phaseIds.delete(unitId);
      else phaseIds.add(unitId);
      return phases.apply(unitId, phase, clock.now, taskId);
    },
    hasTaskPhase: (unitId: string) => phases.has(unitId),
    applyUnitPosition: () => {},
    triggerCompleted: () => {},
    triggerGesture: () => {},
    sync: () => {
      const live = new Set(
        (scene as unknown as { units: { list(): { id: string }[] } }).units
          .list()
          .map((object) => object.id),
      );
      for (const unitId of Array.from(phaseIds)) {
        if (live.has(unitId)) continue;
        phaseIds.delete(unitId);
        phases.clear(unitId);
      }
    },
    setFocused: () => {},
  };
  // 气泡层：转发给**真的**气泡板（频率规则在板上裁决，两路共用同一块）。
  internals.speechLayer = {
    speak: (unitId: string, kind: SpeechKey) => {
      board.request(unitId, kind, clock.now);
    },
    speakText: (unitId: string, text: string) => {
      board.requestText(unitId, text, clock.now);
    },
    clearUnit: (unitId: string) => {
      board.clearUnit(unitId);
    },
  };
  // 触发链：真件 + 信号记录（要断言「快照路也喂了状态信号」）。
  internals.speechTrigger = {
    setThinking: (unitId: string, thinking: boolean) => {
      signals.push({ unitId, thinking });
      trigger.setThinking(unitId, thinking);
    },
    setBusy: (unitId: string, busy: boolean) => {
      signals.push({ unitId, busy });
      trigger.setBusy(unitId, busy);
    },
    setSpeaking: (unitId: string, speaking: boolean) => trigger.setSpeaking(unitId, speaking),
    noteActivity: () => trigger.noteActivity(),
    syncUnits: (ids: readonly string[]) => trigger.syncUnits(ids),
    tick: (now?: number) => trigger.tick(now),
  };
  internals.fxRouter = { play: () => {} };
  internals.taskFxLayer = { sync: () => {}, flipCard: () => {}, raiseFlag: () => {} };
  internals.buildingLayer = { sync: () => {} };
  internals.dependencyFlowLayer = { sync: () => {} };
  internals.bridge = { soundCue: () => {}, unitPosition: () => {} };
  internals.focusLink = { unitId: null, clear: () => {} };
  internals.taskRegionFraming = { peek: () => null, commit: () => {}, reset: () => {} };

  // 走真实的 syncUnits（它会把在场清单交给话术触发链 —— 触发链要靠它才知道谁在场）。
  scene.syncUnits(units.map((unit) => makeUnitView(unit.id, unit.characterId)));

  /**
   * 推进时钟（沉降期 / 冷却都靠它）。
   *
   * why 直接改 clock.now：Phaser 的 `this.time.now` 是**数字**（不是函数）——
   *   场景里那步是 `this.speechTrigger.tick(this.time.now)` ⇒ 传进去的就是数字。
   */
  const advance = (ms: number): void => {
    clock.now += ms;
  };
  /** 跑一帧话术触发链（与场景的 update 同一口径 —— 场景里那步调的是 this.time.now）。 */
  const tick = (): void => {
    (scene as unknown as { tickSpeechTrigger(): void }).tickSpeechTrigger();
  };
  /** 当前屏幕上的气泡（板子快照）。 */
  const bubbles = (): readonly { unitId: string; kind: SpeechKey | null; text: string }[] =>
    board
      .bubbles()
      .map((bubble) => ({ unitId: bubble.unitId, kind: bubble.kind, text: bubble.text }));

  return { scene, board, trigger, signals, advance, tick, bubbles };
}

/* ------------------------------------------------------------------ *
 * ① 口径函数：事件路 / 快照路共用
 * ------------------------------------------------------------------ */

describe('口径：任务生命周期信号（事件路与快照路共用一份判断）', () => {
  test('事件路的话语键 → 生命周期信号一一对应', () => {
    expect(taskSpeechSignalForKey('thinking')).toBe('queued');
    expect(taskSpeechSignalForKey('working')).toBe('started');
    expect(taskSpeechSignalForKey('complete')).toBe('completed');
    expect(taskSpeechSignalForKey('error')).toBe('failed');
  });

  test('非任务生命周期的键 → null（不属于任务生命周期，不进这套判断）', () => {
    expect(taskSpeechSignalForKey('move')).toBeNull();
    expect(taskSpeechSignalForKey('select')).toBeNull();
    expect(taskSpeechSignalForKey('support')).toBeNull();
  });

  test('信号 → 气泡动作：派活 / 开工是状态键，完成 / 报错是事件键', () => {
    expect(taskSpeechActionFor('queued')).toEqual({ type: 'state', state: 'thinking' });
    expect(taskSpeechActionFor('started')).toEqual({ type: 'state', state: 'working' });
    expect(taskSpeechActionFor('completed')).toEqual({ type: 'event', key: 'complete' });
    expect(taskSpeechActionFor('failed')).toEqual({ type: 'event', key: 'error' });
  });
});

describe('口径：快照路的相位跳变 → 生命周期信号', () => {
  test('真跳变（entered-*）→ 对应信号', () => {
    expect(snapshotTaskSpeechSignal('queued', 'entered-queued', true)).toBe('queued');
    expect(snapshotTaskSpeechSignal('running', 'entered-running', true)).toBe('started');
    expect(snapshotTaskSpeechSignal('completed', 'entered-completed', true)).toBe('completed');
    expect(snapshotTaskSpeechSignal('failed', 'entered-failed', true)).toBe('failed');
  });

  test('首次同步（基线未建立）→ 不补说（存量状态不当新事件播报）', () => {
    expect(snapshotTaskSpeechSignal('queued', 'seeded', false)).toBeNull();
    expect(snapshotTaskSpeechSignal('running', 'seeded', false)).toBeNull();
    expect(snapshotTaskSpeechSignal('failed', 'seeded', false)).toBeNull();
    expect(snapshotTaskSpeechSignal('completed', 'seeded', false)).toBeNull();
  });

  test('基线已建立后的 seeded（此前无相位、此刻冒出相位）→ 播报', () => {
    expect(snapshotTaskSpeechSignal('queued', 'seeded', true)).toBe('queued');
    expect(snapshotTaskSpeechSignal('running', 'seeded', true)).toBe('started');
    expect(snapshotTaskSpeechSignal('failed', 'seeded', true)).toBe('failed');
    // completed 不在名单里：快照路对「无前相位」的完成态本来就落 'none'（不补演庆祝）。
    expect(snapshotTaskSpeechSignal('completed', 'seeded', true)).toBeNull();
  });

  test('没有新事件（unchanged / cleared / 等裁决 / 被取消）→ 不播报', () => {
    expect(snapshotTaskSpeechSignal('running', 'unchanged', true)).toBeNull();
    expect(snapshotTaskSpeechSignal('none', 'cleared', true)).toBeNull();
    expect(
      snapshotTaskSpeechSignal('awaiting_approval', 'entered-awaiting_approval', true),
    ).toBeNull();
    expect(snapshotTaskSpeechSignal('cancelled', 'entered-cancelled', true)).toBeNull();
  });
});

/* ------------------------------------------------------------------ *
 * ② 接线：两条路产出同一句话
 * ------------------------------------------------------------------ */

describe('接线：事件路与快照路走同一份判断', () => {
  let stops: Unsubscribe[] = [];

  beforeEach(() => {
    resetBus();
    stops = [];
  });

  afterEach(() => {
    stops.forEach((stop) => stop());
    stops = [];
    resetBus();
  });

  /** 真桥 + 真场景：state 通道的 units / tasks / characters 一律经桥接层转发进场景。 */
  function createBridgeHarness(units: readonly { id: string; characterId: string }[]) {
    const harness = createHarness(units);
    const port: WorldScenePort = {
      syncUnits: (views) => harness.scene.syncUnits(views),
      syncSelection: () => {},
      syncTasks: (missions, tasks) => harness.scene.syncTasks(missions, tasks),
      syncPersonalities: (index) => harness.scene.syncPersonalities(index),
      syncTaskEvent: (task, phase) => harness.scene.syncTaskEvent(task, phase),
      syncTaskSpeech: (task, kind) => harness.scene.syncTaskSpeech(task, kind),
    };
    const bridge = createWorldBridge(port);
    stops.push(() => bridge.destroy());
    return harness;
  }

  /** 发一份全量快照（state 通道）—— 远程模式里视图壳拿得到的唯一东西。 */
  function emitSnapshot(options: {
    characters?: CharacterView[];
    units?: readonly { id: string; characterId: string }[];
    tasks?: CharacterTask[];
  }): void {
    const state: WorldState = {
      ...createInitialState(),
      characters: options.characters ?? [],
      units: (options.units ?? []).map((unit) => makeUnitView(unit.id, unit.characterId)),
      tasks: options.tasks ?? [],
    };
    emitState(state);
  }

  test('开工：事件路与快照路都喂「在忙」状态信号（同一份判断）', () => {
    const { scene, signals } = createBridgeHarness([{ id: 'u1', characterId: 'c1' }]);
    const units = [{ id: 'u1', characterId: 'c1' }];

    // 事件路：core 发了 task.started。
    scene.syncTaskSpeech(makeTask('t1', 'c1', 'running'), 'working');
    expect(signals).toContainEqual({ unitId: 'u1', busy: true });

    // 快照路：同一件事换成「相邻快照的相位跳变」⇒ 喂出**同样**的状态信号。
    signals.length = 0;
    emitSnapshot({ units, tasks: [] });
    emitSnapshot({ units, tasks: [makeTask('t2', 'c1', 'running')] });
    expect(signals).toContainEqual({ unitId: 'u1', busy: true });
    expect(signals).toContainEqual({ unitId: 'u1', thinking: false });
  });

  test('派活：快照路的 queued 相位喂「在思考」状态信号', () => {
    const { signals } = createBridgeHarness([{ id: 'u1', characterId: 'c1' }]);
    const units = [{ id: 'u1', characterId: 'c1' }];

    emitSnapshot({ units, tasks: [] });
    emitSnapshot({ units, tasks: [makeTask('t1', 'c1', 'queued')] });

    expect(signals).toContainEqual({ unitId: 'u1', thinking: true });
  });

  test('完成：事件路与快照路冒的是同一句池文案（complete 池，逐字一致）', () => {
    const event = createBridgeHarness([{ id: 'u1', characterId: 'c1' }]);
    event.scene.syncTaskSpeech(makeTask('t1', 'c1', 'completed'), 'complete');
    const eventText = event.bubbles()[0]?.text ?? '';
    expect(eventText).not.toBe('');
    expect(SPEECH_EVENT_POOLS.complete).toContain(eventText);

    const snapshot = createBridgeHarness([{ id: 'u1', characterId: 'c1' }]);
    const units = [{ id: 'u1', characterId: 'c1' }];
    emitSnapshot({ units, tasks: [] });
    emitSnapshot({ units, tasks: [makeTask('t2', 'c1', 'running')] });
    emitSnapshot({ units, tasks: [makeTask('t2', 'c1', 'completed')] });
    const snapshotText = snapshot.bubbles()[0]?.text ?? '';

    expect(snapshotText).toBe(eventText);
    expect(SPEECH_EVENT_POOLS.complete).toContain(snapshotText);
  });

  test('报错：快照路的 failed 相位冒 error 池文案（与事件路同池）', () => {
    const { bubbles } = createBridgeHarness([{ id: 'u1', characterId: 'c1' }]);
    const units = [{ id: 'u1', characterId: 'c1' }];

    emitSnapshot({ units, tasks: [] });
    emitSnapshot({ units, tasks: [makeTask('t1', 'c1', 'running')] });
    emitSnapshot({ units, tasks: [makeTask('t1', 'c1', 'failed')] });

    const shown = bubbles();
    expect(shown).toHaveLength(1);
    expect(shown[0]?.kind).toBe('error');
    expect(SPEECH_EVENT_POOLS.error).toContain(shown[0]?.text ?? '');
  });

  test('频率不被绕过：两路共用同一块板 ⇒ 同单位 5s 冷却对快照路同样生效', () => {
    const { scene, board, bubbles, advance } = createBridgeHarness([
      { id: 'u1', characterId: 'c1' },
    ]);
    const units = [{ id: 'u1', characterId: 'c1' }];

    // 事件路：完成 → 冒一枚 complete 气泡。
    scene.syncTaskSpeech(makeTask('t1', 'c1', 'completed'), 'complete');
    expect(bubbles()).toHaveLength(1);

    // 1s 后换一单（新的 taskId ⇒ 相位确实跳变）走快照路：请求被同单位冷却挡下
    //   —— 这正是「冷却不被绕过」的证据（两路共用同一块板）。
    advance(1_000);
    emitSnapshot({ units, tasks: [] });
    emitSnapshot({ units, tasks: [makeTask('t2', 'c1', 'running')] });
    emitSnapshot({ units, tasks: [makeTask('t2', 'c1', 'completed')] });
    expect(board.count()).toBe(1);

    // 冷却过后（>5s）再完成一次 → 冒第二枚（说明快照路确实会请求，不是被永久挡掉）。
    advance(6_000);
    emitSnapshot({ units, tasks: [makeTask('t3', 'c1', 'running')] });
    emitSnapshot({ units, tasks: [makeTask('t3', 'c1', 'completed')] });
    expect(board.count()).toBe(2);
  });

  test('首帧不补说：单位第一次出现在快照里就已在干活 → 不冒泡、不喂状态信号', () => {
    const { bubbles, signals } = createBridgeHarness([{ id: 'u1', characterId: 'c1' }]);
    const units = [{ id: 'u1', characterId: 'c1' }];

    // 先发一份没有这个单位的快照（人设已知、单位还没基线）。
    emitSnapshot({ units: [], tasks: [] });
    // 单位第一次出现就已经在干活 ⇒ 客户端不在场时它就接了单 ⇒ 不补说。
    emitSnapshot({ units, tasks: [makeTask('t1', 'c1', 'running')] });

    expect(bubbles()).toHaveLength(0);
    expect(signals.filter((signal) => signal.busy === true)).toHaveLength(0);
  });

  test('首帧不补说：单位第一次出现在快照里就是已完成 → 不冒完成气泡', () => {
    const { bubbles } = createBridgeHarness([{ id: 'u1', characterId: 'c1' }]);
    const units = [{ id: 'u1', characterId: 'c1' }];

    emitSnapshot({ units: [], tasks: [] });
    emitSnapshot({ units, tasks: [makeTask('t1', 'c1', 'completed')] });

    expect(bubbles()).toHaveLength(0);
  });

  test('同一份快照重复来 → 不重复冒泡（相位没跳变）', () => {
    const { bubbles } = createBridgeHarness([{ id: 'u1', characterId: 'c1' }]);
    const units = [{ id: 'u1', characterId: 'c1' }];

    emitSnapshot({ units, tasks: [] });
    emitSnapshot({ units, tasks: [makeTask('t1', 'c1', 'running')] });
    emitSnapshot({ units, tasks: [makeTask('t1', 'c1', 'completed')] });
    const afterFirst = bubbles().length;
    emitSnapshot({ units, tasks: [makeTask('t1', 'c1', 'completed')] });
    emitSnapshot({ units, tasks: [makeTask('t1', 'c1', 'completed')] });

    expect(afterFirst).toBe(1);
    expect(bubbles().length).toBe(afterFirst);
  });

  test('两路同源：事件路与快照路对同一单的完成只冒一枚（相位板去重，不重复播报）', () => {
    const { scene, bubbles } = createBridgeHarness([{ id: 'u1', characterId: 'c1' }]);
    const units = [{ id: 'u1', characterId: 'c1' }];
    const task = makeTask('t1', 'c1', 'completed');

    // 事件路先到。
    scene.syncTaskSpeech(task, 'complete');
    expect(bubbles()).toHaveLength(1);

    // 快照路后到同一单 → 相位没跳变（unchanged）⇒ 不重复请求。
    emitSnapshot({ units, tasks: [task] });
    expect(bubbles()).toHaveLength(1);
  });
});

/* ------------------------------------------------------------------ *
 * ③ 触发链口径：开工气泡的沉降期与节流（两路共用同一块触发链）
 * ------------------------------------------------------------------ */

describe('触发链：快照路喂的状态信号同样受沉降期与节流约束', () => {
  let stops: Unsubscribe[] = [];

  beforeEach(() => {
    resetBus();
    stops = [];
  });

  afterEach(() => {
    stops.forEach((stop) => stop());
    stops = [];
    resetBus();
  });

  function createBridgeHarness(units: readonly { id: string; characterId: string }[]) {
    const harness = createHarness(units);
    const port: WorldScenePort = {
      syncUnits: (views) => harness.scene.syncUnits(views),
      syncSelection: () => {},
      syncTasks: (missions, tasks) => harness.scene.syncTasks(missions, tasks),
      syncPersonalities: (index) => harness.scene.syncPersonalities(index),
      syncTaskEvent: (task, phase) => harness.scene.syncTaskEvent(task, phase),
      syncTaskSpeech: (task, kind) => harness.scene.syncTaskSpeech(task, kind),
    };
    const bridge = createWorldBridge(port);
    stops.push(() => bridge.destroy());
    return harness;
  }

  function emitSnapshot(options: {
    units: readonly { id: string; characterId: string }[];
    tasks: CharacterTask[];
  }): void {
    emitState({
      ...createInitialState(),
      units: options.units.map((unit) => makeUnitView(unit.id, unit.characterId)),
      tasks: options.tasks,
    });
  }

  test('快照路开工 → 沉降期（1200ms）后才冒「工作中」气泡，文案出自状态池', () => {
    const { bubbles, advance, tick } = createBridgeHarness([
      { id: 'u1', characterId: 'c1' },
    ]);
    const units = [{ id: 'u1', characterId: 'c1' }];

    // 基线：单位在场、无任务。
    emitSnapshot({ units, tasks: [] });
    // 开工（快照路）。
    emitSnapshot({ units, tasks: [makeTask('t1', 'c1', 'running')] });

    // 沉降期未到 → 不说话。
    tick();
    expect(bubbles()).toHaveLength(0);

    // 沉降期到了 → 说「工作中」。
    advance(1_300);
    tick();
    const shown = bubbles();
    expect(shown).toHaveLength(1);
    // 触发链给的是显式文案（已抽好的一句话，kind = null）。
    expect(shown[0]?.kind).toBeNull();
    expect(Object.values(SPEECH_STATE_POOLS).flat()).toContain(shown[0]?.text ?? '');
  });
});
