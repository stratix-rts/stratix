/**
 * 测试职责：**人设个性档案 → 战场的接线**（@since task_210_03_02）。
 *   覆盖三段链路：
 *     ① state 通道 → 桥接层 → 场景（人设索引转发，且「变了才转发」）；
 *     ② world 通道 → 场景 → 单位层（任务事件演个性动作：敬礼 / 转圈 / 挠头）；
 *     ③ 完工台词（口头禅优先，没声明则照旧走通用事件池文案）。
 *   外加**远程模式（正式形态）**的那一段（@since task_210_03_02 / R2）：
 *     ④ 只发 state 快照、不发 task.* 事件时，快照路也得把口头禅与个性动作演出来。
 *   ⚠ 口径变更（@since mission_1796617749529_82）：R2 的「快照路不新增任何通用事件池气泡」
 *     已作废 —— 远程模式（正式形态）下事件路是空的，通用气泡一次都不出现（真实缺陷）。
 *     快照路现在与事件路**同句池**（派活 / 开工 / 完成 / 报错），本文件里相关的断言已同步。
 * 输入：真实 core/bus + 真实 createWorldBridge + 真 BattlefieldScene（私有表现层用假件替换）。
 * 输出：断言（无返回值）。
 * 禁止事项：
 *   1. mock 总线 —— 桥接层唯一的职责就是接在总线上，mock 掉等于把被测行为一起 mock 掉；
 *   2. mock core 的解析层 —— 人设解析口径在 core/theme/personality.ts（唯一事实源）；
 *   3. 在本文件实现接线逻辑 —— 这里只断言「事件 → 手势 / 台词」。
 *
 * why 能直接测真场景类：Phaser 在 node 环境跑不起来（无 window/document），
 *   所以这里把 'phaser' 模块替换成最小桩（与 battlefield-scene-reset.test.ts 同一手法），
 *   场景的私有表现层（unitLayer / speechLayer / fxRouter / taskFxLayer …）用假件替换 ——
 *   被测的是**接线**（谁在什么时候被调到），不是渲染。
 */

import { emitState, emitWorldEvent, resetBus, type Unsubscribe } from '../../core/bus';
import { createInitialState } from '../../core/store';
import type { SpeechKey } from '../../core/theme/bubble-copy';
import type { PersonalityGestureKind, PersonalityProfile } from '../../core/theme/personality';
import type { CharacterTask, CharacterView, WorldState } from '../../core/types';
import { TaskPhaseBoard } from '../appearance/task-animation';
import type { UnitTaskPhase } from '../appearance/unit-animation';
import { createWorldBridge, type WorldScenePort } from '../bridge/bus-adapter';
import { personalityIndex } from '../bridge/personality-index';
import type { UnitRegistry } from '../objects/unit-registry';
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
function makeTask(id: string, characterId: string, status: CharacterTask['status'] = 'running'): CharacterTask {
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

/** 角色档案全表 → 世界状态（其余字段用 core 的空世界起点）。 */
function stateWith(characters: CharacterView[]): WorldState {
  return { ...createInitialState(), characters };
}

/* ------------------------------------------------------------------ *
 * ① 桥接层：人设索引的转发
 * ------------------------------------------------------------------ */

describe('桥接层 → 场景：人设个性档案索引的转发', () => {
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

  function createFakePort() {
    const received: ReadonlyMap<string, PersonalityProfile>[] = [];
    const port: WorldScenePort = {
      syncUnits: () => {},
      syncSelection: () => {},
      syncPersonalities: (index) => {
        received.push(index);
      },
    };
    return { port, received };
  }

  test('state 里带口头禅与个性动作的角色 → 端口收到含该角色的索引', () => {
    const { port, received } = createFakePort();
    const bridge = createWorldBridge(port);
    stops.push(() => bridge.destroy());

    emitState(stateWith([makeCharacter('c1', '口头禅：收工\n个性动作：敬礼')]));

    expect(received).toHaveLength(1);
    expect(received[0]?.get('c1')).toEqual({ catchphrase: '收工', gesture: 'salute' });
  });

  test('同一份 state 再广播一次 → 不重复转发（每次广播都走 applyState）', () => {
    const { port, received } = createFakePort();
    const bridge = createWorldBridge(port);
    stops.push(() => bridge.destroy());

    const state = stateWith([makeCharacter('c1', '口头禅：收工')]);
    emitState(state);
    emitState(state);

    expect(received).toHaveLength(1);
  });

  test('改了口头禅 → 再转发一次', () => {
    const { port, received } = createFakePort();
    const bridge = createWorldBridge(port);
    stops.push(() => bridge.destroy());

    emitState(stateWith([makeCharacter('c1', '口头禅：收工')]));
    emitState(stateWith([makeCharacter('c1', '口头禅：收尾')]));

    expect(received).toHaveLength(2);
    expect(received[1]?.get('c1')?.catchphrase).toBe('收尾');
  });

  test('没声明个性的角色不进索引（不转发无用数据）', () => {
    const { port, received } = createFakePort();
    const bridge = createWorldBridge(port);
    stops.push(() => bridge.destroy());

    emitState(stateWith([makeCharacter('c1', '一个普通的严谨工程师')]));

    expect(received).toHaveLength(0);
  });

  test('桥 destroy() 之后不再转发', () => {
    const { port, received } = createFakePort();
    const bridge = createWorldBridge(port);
    bridge.destroy();

    emitState(stateWith([makeCharacter('c1', '口头禅：收工')]));

    expect(received).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ *
 * ② / ③ 场景：事件 → 手势 / 台词
 * ------------------------------------------------------------------ */

interface GestureCall {
  readonly unitId: string;
  readonly kind: PersonalityGestureKind;
}

interface SpeakCall {
  readonly unitId: string;
  readonly kind: SpeechKey;
}

interface TextCall {
  readonly unitId: string;
  readonly text: string;
}

/**
 * 真场景 + 假表现层。
 *
 * why 相位板用真的（TaskPhaseBoard）：被测的接线要靠 transition 决定「演不演」，
 *   假件必须复刻真板子的跳变语义才不会把测试写虚 —— 故这里直接用真板子。
 */
function createSceneHarness(units: readonly { id: string; characterId: string }[]) {
  const scene = new BattlefieldScene();
  const phases = new TaskPhaseBoard();
  /** 板上记着相位的单位 id（假件要复刻真 UnitLayer 的「离场清相位」语义）。 */
  const phaseIds = new Set<string>();
  const gestures: GestureCall[] = [];
  const completed: string[] = [];
  const speaks: SpeakCall[] = [];
  const texts: TextCall[] = [];

  const registry = (scene as unknown as { units: UnitRegistry }).units;

  const internals = scene as unknown as Record<string, unknown>;
  internals.unitLayer = {
    setTaskPhase: (unitId: string, phase: UnitTaskPhase, taskId?: string) => {
      if (phase === 'none') phaseIds.delete(unitId);
      else phaseIds.add(unitId);
      return phases.apply(unitId, phase, 0, taskId);
    },
    hasTaskPhase: (unitId: string) => phases.has(unitId),
    applyUnitPosition: () => {},
    triggerCompleted: (unitId: string) => {
      completed.push(unitId);
    },
    triggerGesture: (unitId: string, kind: PersonalityGestureKind) => {
      gestures.push({ unitId, kind });
    },
    // 快照路的单位同步（state 通道的 units 也会经桥接层转发进场景）要用的两个假件：
    //   sync = 重画在场单位（真 UnitLayer 还会给离场的单位清相位，这里一并复刻）；
    //   setFocused = 失焦收描边（与手势无关，只是别打空引用）。
    sync: () => {
      const live = new Set(registry.list().map((object) => object.id));
      for (const unitId of Array.from(phaseIds)) {
        if (live.has(unitId)) continue;
        phaseIds.delete(unitId);
        phases.clear(unitId);
      }
    },
    setFocused: () => {},
  };
  internals.speechLayer = {
    speak: (unitId: string, kind: SpeechKey) => {
      speaks.push({ unitId, kind });
    },
    speakText: (unitId: string, text: string) => {
      texts.push({ unitId, text });
    },
    clearUnit: () => {},
  };
  internals.speechTrigger = {
    setThinking: () => {},
    setBusy: () => {},
    setSpeaking: () => {},
    noteActivity: () => {},
    syncUnits: () => {},
  };
  internals.fxRouter = { play: () => {} };
  internals.taskFxLayer = { sync: () => {}, flipCard: () => {}, raiseFlag: () => {} };
  internals.buildingLayer = { sync: () => {} };
  internals.dependencyFlowLayer = { sync: () => {} };
  internals.bridge = { soundCue: () => {}, unitPosition: () => {} };
  // 焦点连线层：单位同步时会读它的 unitId（失焦收描边）⇒ 给一个空的假件。
  internals.focusLink = { unitId: null, clear: () => {} };
  // 取景闸门：node 环境没有视口 / 相机 ⇒ 让它永远不取景（不碰渲染路径）。
  internals.taskRegionFraming = { peek: () => null, commit: () => {}, reset: () => {} };

  registry.sync(
    units.map((unit) => ({
      id: unit.id,
      name: unit.id,
      status: 'idle' as const,
      missionId: null,
      power: 1,
      characterId: unit.characterId,
    }))
  );

  /** 给某个角色安上人设（走真实的索引解析 + 场景的 syncPersonalities 钩子）。 */
  const withPersona = (characterId: string, persona: string): void => {
    scene.syncPersonalities(personalityIndex({ characters: [makeCharacter(characterId, persona)] }));
  };

  return { scene, gestures, completed, speaks, texts, withPersona };
}

describe('场景 → 单位层：任务事件演个性动作', () => {
  test('声明敬礼的角色：started 演一次 salute', () => {
    const { scene, gestures, withPersona } = createSceneHarness([
      { id: 'u1', characterId: 'c1' },
    ]);
    withPersona('c1', '个性动作：敬礼');

    scene.syncTaskEvent(makeTask('t1', 'c1'), 'started');

    expect(gestures).toEqual([{ unitId: 'u1', kind: 'salute' }]);
  });

  test('同一事件再来一次（transition 为 unchanged）→ 不重复演', () => {
    const { scene, gestures, withPersona } = createSceneHarness([
      { id: 'u1', characterId: 'c1' },
    ]);
    withPersona('c1', '个性动作：敬礼');

    const task = makeTask('t1', 'c1');
    scene.syncTaskEvent(task, 'started');
    scene.syncTaskEvent(task, 'started');

    expect(gestures).toHaveLength(1);
  });

  test('声明转圈的角色：started 不演，completed 演 twirl（完成演出照常）', () => {
    const { scene, gestures, completed, withPersona } = createSceneHarness([
      { id: 'u1', characterId: 'c1' },
    ]);
    withPersona('c1', '个性动作：转圈');

    scene.syncTaskEvent(makeTask('t1', 'c1'), 'started');
    expect(gestures).toHaveLength(0);

    scene.syncTaskEvent(makeTask('t1', 'c1'), 'completed');
    expect(gestures).toEqual([{ unitId: 'u1', kind: 'twirl' }]);
    expect(completed).toEqual(['u1']);
  });

  test('声明挠头的角色：只有 failed 演 scratch', () => {
    const { scene, gestures, withPersona } = createSceneHarness([
      { id: 'u1', characterId: 'c1' },
    ]);
    withPersona('c1', '个性动作：挠头');

    scene.syncTaskEvent(makeTask('t1', 'c1'), 'started');
    expect(gestures).toHaveLength(0);

    scene.syncTaskEvent(makeTask('t1', 'c1'), 'failed');
    expect(gestures).toEqual([{ unitId: 'u1', kind: 'scratch' }]);
  });

  test('没声明个性的角色：三个事件都不演手势', () => {
    const { scene, gestures, withPersona } = createSceneHarness([
      { id: 'u1', characterId: 'c1' },
    ]);
    withPersona('c1', '一个普通的严谨工程师');

    scene.syncTaskEvent(makeTask('t1', 'c1'), 'started');
    scene.syncTaskEvent(makeTask('t1', 'c1'), 'completed');
    scene.syncTaskEvent(makeTask('t1', 'c1'), 'failed');

    expect(gestures).toHaveLength(0);
  });
});

describe('场景 → 气泡层：完工台词', () => {
  test('声明了口头禅 → 说自己的那句（不抽句池）', () => {
    const { scene, speaks, texts, withPersona } = createSceneHarness([
      { id: 'u1', characterId: 'c1' },
    ]);
    withPersona('c1', '口头禅：收工');

    scene.syncTaskSpeech(makeTask('t1', 'c1'), 'complete');

    expect(texts).toEqual([{ unitId: 'u1', text: '收工' }]);
    expect(speaks).toHaveLength(0);
  });

  test('没声明口头禅 → 照旧走通用事件池文案', () => {
    const { scene, speaks, texts, withPersona } = createSceneHarness([
      { id: 'u1', characterId: 'c1' },
    ]);
    withPersona('c1', '个性动作：敬礼');

    scene.syncTaskSpeech(makeTask('t1', 'c1'), 'complete');

    expect(speaks).toEqual([{ unitId: 'u1', kind: 'complete' }]);
    expect(texts).toHaveLength(0);
  });

  test('报错不受口头禅影响（口头禅是「收工」的话）', () => {
    const { scene, speaks, texts, withPersona } = createSceneHarness([
      { id: 'u1', characterId: 'c1' },
    ]);
    withPersona('c1', '口头禅：收工');

    scene.syncTaskSpeech(makeTask('t1', 'c1'), 'error');

    expect(speaks).toEqual([{ unitId: 'u1', kind: 'error' }]);
    expect(texts).toHaveLength(0);
  });
});

describe('快照路：syncTasks 上的完工跳变', () => {
  test('首次同步（无前相位）不补演', () => {
    const { scene, gestures, completed, withPersona } = createSceneHarness([
      { id: 'u1', characterId: 'c1' },
    ]);
    withPersona('c1', '个性动作：转圈');

    scene.syncTasks([], [makeTask('t1', 'c1', 'completed')]);

    expect(gestures).toHaveLength(0);
    expect(completed).toHaveLength(0);
  });

  test('此前已有相位 → 完工跳变演一次 twirl（完成演出照常）', () => {
    const { scene, gestures, completed, withPersona } = createSceneHarness([
      { id: 'u1', characterId: 'c1' },
    ]);
    withPersona('c1', '个性动作：转圈');

    // 先有相位（事件路开工）→ 快照再送 completed ⇒ 确有跳变。
    scene.syncTaskEvent(makeTask('t1', 'c1'), 'started');
    scene.syncTasks([], [makeTask('t1', 'c1', 'completed')]);

    expect(gestures).toEqual([{ unitId: 'u1', kind: 'twirl' }]);
    expect(completed).toEqual(['u1']);
  });

  test('快照路不为 started / failed 补演（客户端不在场时不补演）', () => {
    const { scene, gestures, withPersona } = createSceneHarness([
      { id: 'u1', characterId: 'c1' },
    ]);
    withPersona('c1', '个性动作：敬礼');

    scene.syncTasks([], [makeTask('t1', 'c1', 'running')]);

    expect(gestures).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ *
 * ④ 远程模式（正式形态）：快照路 —— 只有 state 快照，没有 task.* 事件
 * ------------------------------------------------------------------ */

describe('远程模式快照路（只发 state 快照，不发 task.* 事件）', () => {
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

  /**
   * 真桥 + 真场景：state 通道的 units / tasks / characters 一律经桥接层转发进场景。
   *
   * why 不 mock 总线：远程模式里视图壳**只**收到 state 全量快照（task.* 事件根本
   *   不下行到 app —— gateway 的下行白名单只有 unit.position / camera.overview），
   *   所以这一组用例只发 emitState，全程不发 emitWorldEvent。
   */
  function createRemoteHarness(units: readonly { id: string; characterId: string }[]) {
    const harness = createSceneHarness(units);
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
    emitState({
      ...createInitialState(),
      characters: options.characters ?? [],
      units: (options.units ?? []).map((unit) => ({
        id: unit.id,
        name: unit.id,
        status: 'idle' as const,
        missionId: null,
        power: 1,
        characterId: unit.characterId,
      })),
      tasks: options.tasks ?? [],
    });
  }

  test('单位先以「无任务」被同步一次，再同步为 running → 敬礼演一次', () => {
    const { gestures, texts, speaks } = createRemoteHarness([{ id: 'u1', characterId: 'c1' }]);
    const characters = [makeCharacter('c1', '个性动作：敬礼')];
    const units = [{ id: 'u1', characterId: 'c1' }];

    // 基线：客户端在场，单位空闲。
    emitSnapshot({ characters, units, tasks: [] });
    expect(gestures).toHaveLength(0);

    // 开工：客户端在场时接的单 ⇒ 演敬礼。
    emitSnapshot({ characters, units, tasks: [makeTask('t1', 'c1', 'running')] });

    expect(gestures).toEqual([{ unitId: 'u1', kind: 'salute' }]);
    expect(texts).toHaveLength(0);
    expect(speaks).toHaveLength(0);
  });

  test('running → completed：转圈一次 + 完成演出照常 + 口头禅一次，且不落通用句池', () => {
    const { gestures, completed, texts, speaks } = createRemoteHarness([
      { id: 'u1', characterId: 'c1' },
    ]);
    const characters = [makeCharacter('c1', '口头禅：收工\n个性动作：转圈')];
    const units = [{ id: 'u1', characterId: 'c1' }];

    emitSnapshot({ characters, units, tasks: [] });
    emitSnapshot({ characters, units, tasks: [makeTask('t1', 'c1', 'running')] });
    expect(gestures).toHaveLength(0);

    emitSnapshot({ characters, units, tasks: [makeTask('t1', 'c1', 'completed')] });

    expect(gestures).toEqual([{ unitId: 'u1', kind: 'twirl' }]);
    expect(completed).toEqual(['u1']);
    expect(texts).toEqual([{ unitId: 'u1', text: '收工' }]);
    // 快照路不新增任何通用事件池气泡。
    expect(speaks).toHaveLength(0);
  });

  test('running → failed：挠头演一次 + 报错气泡冒一枚（通用句池）', () => {
    const { gestures, completed, texts, speaks } = createRemoteHarness([
      { id: 'u1', characterId: 'c1' },
    ]);
    const characters = [makeCharacter('c1', '个性动作：挠头')];
    const units = [{ id: 'u1', characterId: 'c1' }];

    emitSnapshot({ characters, units, tasks: [] });
    emitSnapshot({ characters, units, tasks: [makeTask('t1', 'c1', 'running')] });
    emitSnapshot({ characters, units, tasks: [makeTask('t1', 'c1', 'failed')] });

    expect(gestures).toEqual([{ unitId: 'u1', kind: 'scratch' }]);
    expect(completed).toHaveLength(0);
    expect(texts).toHaveLength(0);
    // 报错气泡（@since mission_1796617749529_82）：快照路与事件路共用同一句池（error 池）。
    //   此前的口径是「快照路不新增任何通用事件池气泡」—— 那是 task_210_03_02 / R2 的约束，
    //   现由本任务推翻（远程模式下事件路是空的 ⇒ 通用气泡一次都不出现 ⇒ 真实缺陷）。
    expect(speaks).toEqual([{ unitId: 'u1', kind: 'error' }]);
  });

  test('首次同步就是 running（客户端不在场）→ 不补演敬礼', () => {
    const { gestures, texts, speaks } = createRemoteHarness([{ id: 'u1', characterId: 'c1' }]);
    const characters = [makeCharacter('c1', '个性动作：敬礼')];
    const units = [{ id: 'u1', characterId: 'c1' }];

    // 先让人设进场景（人设索引随 state 的 characters 一起转发）——
    //   这一份快照里**没有这个单位** ⇒ 它还没有基线。
    emitSnapshot({ characters, units: [], tasks: [] });

    // 单位第一次出现在快照里就已经在干活 ⇒ 客户端不在场时它就接了单 ⇒ 不补演。
    emitSnapshot({ characters, units, tasks: [makeTask('t1', 'c1', 'running')] });
    expect(gestures).toHaveLength(0);

    // 再来一份同样的快照（此时人设已知、基线也已建立）→ 相位没跳变 ⇒ 仍不演。
    emitSnapshot({ characters, units, tasks: [makeTask('t1', 'c1', 'running')] });
    expect(gestures).toHaveLength(0);
    expect(texts).toHaveLength(0);
    expect(speaks).toHaveLength(0);
  });

  test('首次同步就是 failed（客户端不在场）→ 不补演挠头', () => {
    const { gestures, texts, speaks } = createRemoteHarness([{ id: 'u1', characterId: 'c1' }]);
    const characters = [makeCharacter('c1', '个性动作：挠头')];
    const units = [{ id: 'u1', characterId: 'c1' }];

    emitSnapshot({ characters, units: [], tasks: [] });
    emitSnapshot({ characters, units, tasks: [makeTask('t1', 'c1', 'failed')] });

    expect(gestures).toHaveLength(0);
    expect(texts).toHaveLength(0);
    expect(speaks).toHaveLength(0);
  });

  test('首次同步就是 completed（客户端不在场）→ 不补演庆祝与口头禅', () => {
    const { gestures, completed, texts, speaks } = createRemoteHarness([
      { id: 'u1', characterId: 'c1' },
    ]);
    const characters = [makeCharacter('c1', '口头禅：收工\n个性动作：转圈')];
    const units = [{ id: 'u1', characterId: 'c1' }];

    emitSnapshot({ characters, units: [], tasks: [] });
    emitSnapshot({ characters, units, tasks: [makeTask('t1', 'c1', 'completed')] });

    expect(gestures).toHaveLength(0);
    expect(completed).toHaveLength(0);
    expect(texts).toHaveLength(0);
    expect(speaks).toHaveLength(0);
  });

  test('同一份 completed 快照再来两次 → 手势与气泡仍各一次', () => {
    const { gestures, completed, texts } = createRemoteHarness([{ id: 'u1', characterId: 'c1' }]);
    const characters = [makeCharacter('c1', '口头禅：收工\n个性动作：转圈')];
    const units = [{ id: 'u1', characterId: 'c1' }];

    emitSnapshot({ characters, units, tasks: [] });
    emitSnapshot({ characters, units, tasks: [makeTask('t1', 'c1', 'running')] });
    emitSnapshot({ characters, units, tasks: [makeTask('t1', 'c1', 'completed')] });
    emitSnapshot({ characters, units, tasks: [makeTask('t1', 'c1', 'completed')] });
    emitSnapshot({ characters, units, tasks: [makeTask('t1', 'c1', 'completed')] });

    expect(gestures).toEqual([{ unitId: 'u1', kind: 'twirl' }]);
    expect(completed).toEqual(['u1']);
    expect(texts).toEqual([{ unitId: 'u1', text: '收工' }]);
  });

  test('离场的单位回来 → 又算新基线（离开期间客户端不在场，不补演敬礼）', () => {
    const { gestures } = createRemoteHarness([{ id: 'u1', characterId: 'c1' }]);
    const characters = [makeCharacter('c1', '个性动作：敬礼')];
    const units = [{ id: 'u1', characterId: 'c1' }];

    emitSnapshot({ characters, units, tasks: [] });
    emitSnapshot({ characters, units, tasks: [makeTask('t1', 'c1', 'running')] });
    expect(gestures).toEqual([{ unitId: 'u1', kind: 'salute' }]);

    // 单位离场（快照里没有它了）⇒ 它的基线作废。
    emitSnapshot({ characters, units: [], tasks: [makeTask('t1', 'c1', 'running')] });

    // 单位回来时仍在干活 ⇒ 它离开期间客户端不在场 ⇒ 不补演敬礼。
    emitSnapshot({ characters, units, tasks: [makeTask('t1', 'c1', 'running')] });
    expect(gestures).toEqual([{ unitId: 'u1', kind: 'salute' }]);
  });

  test('未声明人设的角色走同样三段快照 → 不演手势，但冒通用句池气泡（完成）', () => {
    const { gestures, completed, texts, speaks } = createRemoteHarness([
      { id: 'u1', characterId: 'c1' },
    ]);
    const characters = [makeCharacter('c1', '一个普通的严谨工程师')];
    const units = [{ id: 'u1', characterId: 'c1' }];

    emitSnapshot({ characters, units, tasks: [] });
    emitSnapshot({ characters, units, tasks: [makeTask('t1', 'c1', 'running')] });
    emitSnapshot({ characters, units, tasks: [makeTask('t1', 'c1', 'completed')] });

    expect(gestures).toHaveLength(0);
    expect(texts).toHaveLength(0);
    // 通用句池气泡（@since mission_1796617749529_82）：快照路与事件路同句池。
    //   「没声明人设」只影响**口头禅**（不抽显式文案），不影响通用句池。
    expect(speaks).toEqual([{ unitId: 'u1', kind: 'complete' }]);
    // 完成演出是既有行为（与人设无关）⇒ 照常。
    expect(completed).toEqual(['u1']);
  });

  test('事件路先到、快照路后到 → 转圈与口头禅各只演一次', () => {
    const { gestures, completed, texts, speaks } = createRemoteHarness([
      { id: 'u1', characterId: 'c1' },
    ]);
    const characters = [makeCharacter('c1', '口头禅：收工\n个性动作：转圈')];
    const units = [{ id: 'u1', characterId: 'c1' }];
    const task = makeTask('t1', 'c1', 'completed');

    // 基线（客户端在场）。
    emitSnapshot({ characters, units, tasks: [] });

    // 事件路先到：转圈 + 口头禅演掉。
    emitWorldEvent({ type: 'task.completed', task });
    expect(gestures).toEqual([{ unitId: 'u1', kind: 'twirl' }]);
    expect(completed).toEqual(['u1']);
    expect(texts).toEqual([{ unitId: 'u1', text: '收工' }]);
    expect(speaks).toHaveLength(0);

    // 快照路后到同一份完成单 → 相位没跳变（unchanged）⇒ 不重复演。
    emitSnapshot({ characters, units, tasks: [task] });
    expect(gestures).toHaveLength(1);
    expect(completed).toHaveLength(1);
    expect(texts).toHaveLength(1);
  });
});
