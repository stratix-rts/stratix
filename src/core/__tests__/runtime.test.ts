/**
 * 单测：core 运行时（core/runtime.ts）—— 把 HudCommand / WorldEvent 翻译成选择集变更，
 * 并把 store 变更广播到 state 通道。
 *
 * 测试打的是**真实的 core/bus 单例 + 真实 store**，不是 mock：runtime 的全部职责就是"接在总线上"，
 * mock 掉总线等于把被测行为一起 mock 掉了。隔离靠 resetBus() 与每个用例新建的 createStore()。
 */

import { emitCommand, emitWorldEvent, onState, onWorldEvent, resetBus, type Unsubscribe } from '../bus';
import { cacheEpochNow, cacheHas, cacheRemember, cacheSize, clearCache, projectionKey } from '../cache';
import { createMissionManager } from '../mission';
import type { MissionDecompositionSpec } from '../mission/machine';
import { createCoreRuntime, type CoreRuntime, type UnhandledChannel } from '../runtime';
import { createStore, type CoreStore } from '../store';
import { MISSION_TITLE_PENDING } from '../types';
import type { CharacterTask, UnitView, WorldEvent, WorldState } from '../types';

const NO_MODS = { shift: false, ctrl: false, meta: false, alt: false };

const TASK = (id: string, status: CharacterTask['status']): CharacterTask => ({
  id,
  characterId: 'c1',
  prompt: 'p',
  status,
  createdAt: 1,
  startedAt: null,
  endedAt: null,
  output: '',
});

const UNITS: UnitView[] = [
  { id: 'u1', name: 'Neo', status: 'idle', missionId: null, power: 3 },
  { id: 'u2', name: 'Trinity', status: 'busy', missionId: null, power: 5 },
  { id: 'u3', name: 'Morpheus', status: 'idle', missionId: null, power: 4 },
];

interface Harness {
  runtime: CoreRuntime;
  store: CoreStore;
  states: WorldState[];
  unhandled: { channel: UnhandledChannel; type: string }[];
  stop: () => void;
}

function harness(): Harness {
  const store = createStore({ units: UNITS });
  const states: WorldState[] = [];
  const unhandled: { channel: UnhandledChannel; type: string }[] = [];
  const offState: Unsubscribe = onState((state) => states.push(state));
  const runtime = createCoreRuntime({
    store,
    onUnhandled: (channel, payload) => unhandled.push({ channel, type: payload.type }),
  });
  const stop = runtime.start();
  return { runtime, store, states, unhandled, stop: () => { stop(); offState(); } };
}

let cleanups: (() => void)[] = [];

beforeEach(() => {
  resetBus();
  cleanups = [];
});

afterEach(() => {
  cleanups.forEach((fn) => fn());
  cleanups = [];
  resetBus();
});

describe('HudCommand → 选择状态机 → store → state 广播', () => {
  test('unit.select(set) 写入选择集并广播新快照', () => {
    const { store, states, stop } = harness();
    cleanups.push(stop);

    emitCommand({ type: 'unit.select', unitIds: ['u2'], mode: 'set' });

    expect(store.getState().selection.unitIds).toEqual(['u2']);
    expect(states).toHaveLength(1);
    expect(states[0].selection.unitIds).toEqual(['u2']);
    expect(states[0].selection.revision).toBe(1);
  });

  test('unit.select(toggle) 在集合内取消、在集合外加入', () => {
    const { store, stop } = harness();
    cleanups.push(stop);

    emitCommand({ type: 'unit.select', unitIds: ['u1'], mode: 'set' });
    emitCommand({ type: 'unit.select', unitIds: ['u1'], mode: 'toggle' });
    expect(store.getState().selection.unitIds).toEqual([]);

    emitCommand({ type: 'unit.select', unitIds: ['u3'], mode: 'toggle' });
    expect(store.getState().selection.unitIds).toEqual(['u3']);
  });

  test('选择集不含已知单位之外的对象：悬空 id 被对账丢弃', () => {
    const { store, states, stop } = harness();
    cleanups.push(stop);

    emitCommand({ type: 'unit.select', unitIds: ['u2', 'ghost'], mode: 'set' });

    expect(store.getState().selection.unitIds).toEqual(['u2']);
    // 一次用户操作只广播一次（动作 + 对账合并在同一次 setState，perf：广播有成本）
    expect(states).toHaveLength(1);
  });

  test('选择集实质未变时既不改状态也不广播', () => {
    const { states, stop } = harness();
    cleanups.push(stop);

    emitCommand({ type: 'unit.select', unitIds: ['u1'], mode: 'set' });
    emitCommand({ type: 'unit.select', unitIds: ['u1'], mode: 'set' });

    expect(states).toHaveLength(1);
  });
});

describe('WorldEvent → 选择状态机（world → core 那一半）', () => {
  test('unit.click 无修饰键 = 覆盖选择', () => {
    const { store, stop } = harness();
    cleanups.push(stop);

    emitCommand({ type: 'unit.select', unitIds: ['u1'], mode: 'set' });
    emitWorldEvent({ type: 'unit.click', unitId: 'u2', mods: NO_MODS });

    expect(store.getState().selection.unitIds).toEqual(['u2']);
  });

  test('Shift / Ctrl / ⌘ 点击 = 切换该单位是否在选择集内', () => {
    for (const key of ['shift', 'ctrl', 'meta'] as const) {
      const { store, stop } = harness();
      cleanups.push(stop);

      emitCommand({ type: 'unit.select', unitIds: ['u1'], mode: 'set' });
      emitWorldEvent({ type: 'unit.click', unitId: 'u3', mods: { ...NO_MODS, [key]: true } });
      expect(store.getState().selection.unitIds).toEqual(['u1', 'u3']);

      emitWorldEvent({ type: 'unit.click', unitId: 'u3', mods: { ...NO_MODS, [key]: true } });
      expect(store.getState().selection.unitIds).toEqual(['u1']);
    }
  });

  test('点击已消失的单位不会让悬空 id 进入选择集', () => {
    const { store, stop } = harness();
    cleanups.push(stop);

    emitWorldEvent({ type: 'unit.click', unitId: 'ghost', mods: NO_MODS });

    expect(store.getState().selection.unitIds).toEqual([]);
  });
});

describe('WorldEvent → 单独聊天框目标（task_214 / IX-03）', () => {
  /** 带角色的单位（画布上能双击开聊天框的那种）。 */
  const UNITS_WITH_CHARACTER: UnitView[] = [
    { id: 'u1', name: 'Neo', status: 'idle', missionId: null, power: 3, characterId: 'c1' },
    { id: 'u2', name: 'Ghost', status: 'idle', missionId: null, power: 1, characterId: null },
  ];

  function chatHarness(): Harness {
    const store = createStore({ units: UNITS_WITH_CHARACTER });
    const states: WorldState[] = [];
    const unhandled: { channel: UnhandledChannel; type: string }[] = [];
    const offState: Unsubscribe = onState((state) => states.push(state));
    const runtime = createCoreRuntime({
      store,
      onUnhandled: (channel, payload) => unhandled.push({ channel, type: payload.type }),
    });
    const stop = runtime.start();
    return { runtime, store, states, unhandled, stop: () => { stop(); offState(); } };
  }

  test('unit.chat.open → 裁决出角色并写进 WorldState.chatTarget', () => {
    const { store, states, stop } = chatHarness();
    cleanups.push(stop);

    emitWorldEvent({ type: 'unit.chat.open', unitId: 'u1' });

    expect(store.getState().chatTarget).toEqual({ characterId: 'c1', nonce: 1 });
    expect(states).toHaveLength(1);
    expect(states[0].chatTarget).toEqual({ characterId: 'c1', nonce: 1 });
  });

  test('同一角色连点两次 → nonce 递增（消费方据此再次开框）', () => {
    const { store, stop } = chatHarness();
    cleanups.push(stop);

    emitWorldEvent({ type: 'unit.chat.open', unitId: 'u1' });
    emitWorldEvent({ type: 'unit.chat.open', unitId: 'u1' });

    expect(store.getState().chatTarget).toEqual({ characterId: 'c1', nonce: 2 });
  });

  test('未关联角色的单位 / 不存在的单位 → 不写目标（不猜角色）', () => {
    const { store, states, stop } = chatHarness();
    cleanups.push(stop);

    emitWorldEvent({ type: 'unit.chat.open', unitId: 'u2' });
    emitWorldEvent({ type: 'unit.chat.open', unitId: 'ghost' });

    expect(store.getState().chatTarget).toBeUndefined();
    expect(states).toHaveLength(0);
  });
});

describe('未落地的消息走 onUnhandled（不静默吞掉）', () => {
  test('Phase 2 才接的命令被上报，不改动状态；已接线的 ui.navigate 不再上报', () => {
    const { unhandled, store, states, stop } = harness();
    cleanups.push(stop);

    // @since v3.6 ui.navigate 已落库（写 currentScreen）；不再是"未落地"。
    emitCommand({ type: 'ui.navigate', screen: 'settings' });
    emitCommand({ type: 'chat.send', text: 'hi' });

    expect(unhandled).toEqual([
      { channel: 'command', type: 'chat.send' },
    ]);
    // ui.navigate → setCurrentScreen('settings') 会触发一次 state 广播。
    expect(states).toHaveLength(1);
    expect(states[0].currentScreen).toBe('settings');
    expect(store.getState().selection.unitIds).toEqual([]);
  });
});

describe('ui.navigate → currentScreen（@since v3.6）', () => {
  test('导航到 settings/character：写入 store.currentScreen 并广播', () => {
    const { store, states, stop } = harness();
    cleanups.push(stop);

    emitCommand({ type: 'ui.navigate', screen: 'character' });
    expect(store.getState().currentScreen).toBe('character');
    expect(states.at(-1)?.currentScreen).toBe('character');

    emitCommand({ type: 'ui.navigate', screen: 'settings' });
    expect(store.getState().currentScreen).toBe('settings');

    stop();
  });

  test('导航到 main：清空 currentScreen（缺省回落读取方自管），仍广播一次', () => {
    const { store, states, stop } = harness();
    cleanups.push(stop);

    // 先切到 character
    emitCommand({ type: 'ui.navigate', screen: 'character' });
    expect(store.getState().currentScreen).toBe('character');
    // 再回 main
    emitCommand({ type: 'ui.navigate', screen: 'main' });
    expect(store.getState().currentScreen).toBeUndefined();
    expect(states).toHaveLength(2);
  });

  test('导航到 chat：不写 currentScreen（chat 由抽屈自治）；也不广播', () => {
    const { store, states, stop } = harness();
    cleanups.push(stop);

    emitCommand({ type: 'ui.navigate', screen: 'chat' });
    // 'chat' 由 core 解释为打开抽屈 —— 不入 currentScreen。
    expect(store.getState().currentScreen).toBeUndefined();
    expect(states).toHaveLength(0);
  });

  test('同一屏位重复导航不广播（store 引用未变即不广播约定）', () => {
    const { states, stop } = harness();
    cleanups.push(stop);

    emitCommand({ type: 'ui.navigate', screen: 'settings' });
    emitCommand({ type: 'ui.navigate', screen: 'settings' });

    expect(states).toHaveLength(1);
  });

  test('core 算不出坐标的 world 事件被上报而不是硬算', () => {
    const { unhandled, stop } = harness();
    cleanups.push(stop);

    emitWorldEvent({ type: 'selection.box', bounds: { x: 0, y: 0, width: 100, height: 100 } });

    expect(unhandled).toEqual([
      { channel: 'world', type: 'selection.box' },
    ]);
  });
});

describe('生命周期', () => {
  test('stop 之后不再响应命令，也不再广播（监听器必须可清理）', () => {
    const { runtime, states, stop } = harness();
    cleanups.push(stop);

    emitCommand({ type: 'unit.select', unitIds: ['u1'], mode: 'set' });
    expect(states).toHaveLength(1);

    runtime.start()(); // 再次 start 拿到的是同一个 stop
    expect(runtime.running).toBe(false);

    emitCommand({ type: 'unit.select', unitIds: ['u3'], mode: 'set' });
    expect(states).toHaveLength(1);
    expect(runtime.store.getState().selection.unitIds).toEqual(['u1']);
  });

  test('重复 start 不会叠加订阅', () => {
    const { runtime, states, stop } = harness();
    cleanups.push(stop);

    runtime.start();
    runtime.start();

    emitCommand({ type: 'unit.select', unitIds: ['u1'], mode: 'set' });

    // 叠加订阅会让这一次点击广播出两份 state；这里断言只有一份
    expect(states).toHaveLength(1);
  });
});
// ============================================================================
// unit.position 接地（@since v3.12，task_033）：core 状态机不消费坐标，
// 但显式接地不进 onUnhandled —— 消费者是 app 层持久化订阅者。
// ============================================================================

describe('world 事件：unit.position', () => {
  test('不被当作未处理事件上报', () => {
    const { unhandled, stop } = harness();
    cleanups.push(stop);

    emitWorldEvent({ type: 'unit.position', unitId: 'unit_u1', x: 10, y: 20 });

    expect(unhandled).toHaveLength(0);
  });
});

// ============================================================================
// exp.gained 接地（@since v3.18，task_039）：app 层发射的经验事件，task_040 起
// 由 app 层 progression-service 消费（经 character manager 累加进 store，core 状态机
// 不碰）—— 同 unit.position 惯例显式接地，不进 onUnhandled（否则每次任务收尾/对话轮都是一条噪音）。
// ============================================================================

describe('world 事件：exp.gained（task_039）', () => {
  test('不进 onUnhandled，也不改任何状态（消费归 app 层 progression-service，task_040）', () => {
    const { unhandled, states, stop } = harness();
    cleanups.push(stop);

    emitWorldEvent({ type: 'exp.gained', characterId: 'ch-1', source: 'chat_round', amount: 5 });

    expect(unhandled).toHaveLength(0);
    expect(states).toHaveLength(0); // core 只接地：累加/结算在 app 层 progression-service 里做
  });
});

// ============================================================================
// level.up 接地（@since v3.19，task_040）：progression-service 发出的升级广播，
// 消费者是 UI 反馈（041）—— 等级真相在 characters 且已先行落库，core 状态机不消费，
// 同惯例显式接地，不进 onUnhandled（否则每次升级都是一条噪音）。
// ============================================================================

describe('world 事件：level.up（task_040）', () => {
  test('不进 onUnhandled，也不改任何状态（观察面事件，真相在 characters）', () => {
    const { unhandled, states, stop } = harness();
    cleanups.push(stop);

    emitWorldEvent({ type: 'level.up', characterId: 'ch-1', fromLevel: 2, toLevel: 4 });

    expect(unhandled).toHaveLength(0);
    expect(states).toHaveLength(0);
  });
});

// ============================================================================
// unit.speaking 接地（@since v3.37，task_062）：app 层 chat-service 在流式期间发的
// 说话标志位广播，消费者是战场场景（bridge 转发 syncUnitSpeaking → 头顶「···」气泡）。
// 纯瞬态表现不写 WorldState —— 同 unit.position 惯例显式接地，不进 onUnhandled
// （否则每轮对话起止都报一次「未处理」噪音）。
// ============================================================================

describe('world 事件：unit.speaking（task_062）', () => {
  test('不进 onUnhandled，也不改任何状态（气泡起止归渲染层）', () => {
    const { unhandled, states, stop } = harness();
    cleanups.push(stop);

    emitWorldEvent({ type: 'unit.speaking', unitId: 'unit_ch_1', speaking: true });
    emitWorldEvent({ type: 'unit.speaking', unitId: 'unit_ch_1', speaking: false });

    expect(unhandled).toHaveLength(0);
    expect(states).toHaveLength(0);
  });
});

// ============================================================================
// unit.move（@since v3.21，task_045）：编队落位 → unit.position 终值广播。
// 集成链路断言：move 命令 → 过滤已知单位 → core/unit/formation 网格终值 →
// 逐单位 unit.position 广播（世界层 tween 与 app 层 task_033 防抖落库消费同一条事件，
// 落库跟随自动成立 —— 位置立即生效于状态，动画只是渲染过渡）。
// ============================================================================

describe('HudCommand unit.move：命令 → 编队终值 → unit.position 广播', () => {
  interface PositionEvent {
    readonly type: string;
    readonly unitId: string;
    readonly x: number;
    readonly y: number;
  }

  function collectPositions(): { events: PositionEvent[]; stop: Unsubscribe } {
    const events: PositionEvent[] = [];
    const stop = onWorldEvent((event: WorldEvent) => {
      if (event.type === 'unit.position') events.push(event);
    });
    return { events, stop };
  }

  test('集成：命令 → 逐单位广播终值（网格以目标点为中心）；WorldState 不变', () => {
    const { store, states, stop } = harness();
    cleanups.push(stop);
    const { events, stop: off } = collectPositions();
    cleanups.push(off);

    emitCommand({ type: 'unit.move', unitIds: ['u1', 'u2', 'u3'], x: 1000, y: 0 });

    // 3 人一行（cols=ceil(√3)=2 → 实际 2 列 2 行，首行 2 格次行 1 格，中心对齐目标点）：
    // 网格几何的穷举在 formation.test.ts；这里断言「命令 → 事件」链路与终值口径。
    expect(events).toEqual([
      { type: 'unit.position', unitId: 'u1', x: 975, y: -25 },
      { type: 'unit.position', unitId: 'u2', x: 1025, y: -25 },
      { type: 'unit.position', unitId: 'u3', x: 975, y: 25 },
    ]);
    // 位置不进 WorldState（UnitView 无坐标 —— 契约铁律），也不触发 state 广播
    expect(store.getState().units).toEqual(UNITS);
    expect(states).toHaveLength(0);
  });

  test('单个单位 → 目标点本点；空编队 → 零广播零变化', () => {
    const { states, stop } = harness();
    cleanups.push(stop);
    const { events, stop: off } = collectPositions();
    cleanups.push(off);

    emitCommand({ type: 'unit.move', unitIds: ['u2'], x: -300, y: 400 });
    expect(events).toEqual([{ type: 'unit.position', unitId: 'u2', x: -300, y: 400 }]);

    events.length = 0;
    emitCommand({ type: 'unit.move', unitIds: [], x: 0, y: 0 });
    expect(events).toHaveLength(0);
    expect(states).toHaveLength(0);
  });

  test('未知单位静默丢弃（快照与输入有时间差，对账口径同 unit.select）', () => {
    const { stop } = harness();
    cleanups.push(stop);
    const { events, stop: off } = collectPositions();
    cleanups.push(off);

    emitCommand({ type: 'unit.move', unitIds: ['u1', 'ghost'], x: 0, y: 0 });

    expect(events).toEqual([{ type: 'unit.position', unitId: 'u1', x: 0, y: 0 }]);
  });

  test('选择集不因移动而变（RTS 惯例：选中跟着队伍走）', () => {
    const { store, stop } = harness();
    cleanups.push(stop);
    emitCommand({ type: 'unit.select', unitIds: ['u1', 'u2'], mode: 'set' });
    const { stop: off } = collectPositions();
    cleanups.push(off);

    emitCommand({ type: 'unit.move', unitIds: ['u1', 'u2'], x: 500, y: 500 });

    expect(store.getState().selection.unitIds).toEqual(['u1', 'u2']);
  });
});

describe('WorldEvent unit.move：战场右击入口，与 HudCommand 同一套落位', () => {
  test('同名事件（方向不同）→ 同样的编队终值广播', () => {
    const { stop } = harness();
    cleanups.push(stop);
    const events: WorldEvent[] = [];
    const off = onWorldEvent((event) => {
      if (event.type === 'unit.position') events.push(event);
    });
    cleanups.push(off);

    emitWorldEvent({ type: 'unit.move', unitIds: ['u1', 'u2', 'u3'], x: 100, y: 100 });

    // 3 人：2 列 2 行，中心对齐目标点，间距 50
    expect(events).toEqual([
      { type: 'unit.position', unitId: 'u1', x: 75, y: 75 },
      { type: 'unit.position', unitId: 'u2', x: 125, y: 75 },
      { type: 'unit.position', unitId: 'u3', x: 75, y: 125 },
    ]);
  });
});

// ============================================================================
// selection.box 带命中 id（@since v3.21，task_045）：框选闭环 —— 命中判定在世界侧
// （core 无坐标），上报方把结果补在事件上，core 才落选择集。
// ============================================================================

describe('world 事件：selection.box（带命中 id 的框选闭环）', () => {
  test('带 unitIds → 覆盖选择集并广播一次', () => {
    const { store, states, stop } = harness();
    cleanups.push(stop);

    emitWorldEvent({
      type: 'selection.box',
      bounds: { x: 0, y: 0, width: 100, height: 100 },
      unitIds: ['u2', 'u3'],
    });

    expect(store.getState().selection.unitIds).toEqual(['u2', 'u3']);
    expect(states).toHaveLength(1);
  });

  test('additive=true → 并入当前选择集（Shift 加选）', () => {
    const { store, stop } = harness();
    cleanups.push(stop);

    emitCommand({ type: 'unit.select', unitIds: ['u1'], mode: 'set' });
    emitWorldEvent({
      type: 'selection.box',
      bounds: { x: 0, y: 0, width: 100, height: 100 },
      unitIds: ['u3'],
      additive: true,
    });

    expect(store.getState().selection.unitIds).toEqual(['u1', 'u3']);
  });

  test('零命中 → 清空选择（拖空框/点空地 = 明确的取消选择）', () => {
    const { store, states, stop } = harness();
    cleanups.push(stop);
    emitCommand({ type: 'unit.select', unitIds: ['u2'], mode: 'set' });

    emitWorldEvent({ type: 'selection.box', bounds: { x: 0, y: 0, width: 10, height: 10 }, unitIds: [] });

    expect(store.getState().selection.unitIds).toEqual([]);
    expect(states).toHaveLength(2);
  });

  test('带悬空 id → 对账丢弃（框选命中来自注册表，与快照可能有时间差）', () => {
    const { store, stop } = harness();
    cleanups.push(stop);

    emitWorldEvent({
      type: 'selection.box',
      bounds: { x: 0, y: 0, width: 100, height: 100 },
      unitIds: ['u2', 'ghost'],
    });

    expect(store.getState().selection.unitIds).toEqual(['u2']);
  });

  test('Shift 拖空框 → 加空集 = 无操作（不广播）', () => {
    const { store, states, stop } = harness();
    cleanups.push(stop);
    emitCommand({ type: 'unit.select', unitIds: ['u2'], mode: 'set' });

    emitWorldEvent({
      type: 'selection.box',
      bounds: { x: 0, y: 0, width: 10, height: 10 },
      unitIds: [],
      additive: true,
    });

    expect(store.getState().selection.unitIds).toEqual(['u2']);
    expect(states).toHaveLength(1); // 只有 set 那次
  });

  test('不带 unitIds 的老事件 → 维持「未处理」观测口径（不硬猜）', () => {
    const { unhandled, stop } = harness();
    cleanups.push(stop);

    emitWorldEvent({ type: 'selection.box', bounds: { x: 0, y: 0, width: 100, height: 100 } });

    expect(unhandled).toEqual([{ channel: 'world', type: 'selection.box' }]);
  });
});

// ============================================================================
// agent.online / agent.offline 接地（@since v3.30，task_054，agent 健康监测）：
// health-monitor（app 层）防抖判定翻转 → 事件只携 kind → runtime 按角色档案
// （characters.agentKind ↔ units.characterId）批量置在线位。断言面（规格⑤「事件接地」）：
//   1. 掉线事件把该 kind 名下单位 online 置 false（其余单位零变化零广播）；
//   2. 恢复事件置回 true（恢复 1 次即回）；
//   3. 缺省即在线：老档 / 未写入 online 的单位在恢复事件下不广播（幂等不扰动）；
//   4. 没绑角色 / 没单位的 kind：事件照收，零状态变化（不进 onUnhandled 也不崩）；
//   5. 忙闲 status 不被顺手改写（online 与 status 正交，见 UnitView.online 契约注）。
// ============================================================================

describe('world 事件：agent.online / agent.offline（task_054 接地）', () => {
  const characters = [
    { id: 'ch-a', name: '阿尔法', persona: 'x', level: 1, experience: 0, agentKind: 'claude-code' },
    { id: 'ch-b', name: '贝塔', persona: 'y', level: 1, experience: 0, agentKind: 'claude-code' },
    { id: 'ch-c', name: '伽马', persona: 'z', level: 1, experience: 0, agentKind: 'kimi' },
  ] as unknown as import('../types').WorldState['characters'];
  const units: UnitView[] = [
    { id: 'u-a', name: '阿尔法', status: 'busy', missionId: null, power: 3, characterId: 'ch-a' },
    { id: 'u-b', name: '贝塔', status: 'idle', missionId: null, power: 4, characterId: 'ch-b' },
    { id: 'u-c', name: '伽马', status: 'idle', missionId: null, power: 5, characterId: 'ch-c' },
    { id: 'u-free', name: '游侠', status: 'idle', missionId: null, power: 2 }, // 未绑角色：永不受健康位影响
  ];

  function healthHarness() {
    const store = createStore({ units, characters });
    const states: WorldState[] = [];
    const unhandled: { channel: UnhandledChannel; type: string }[] = [];
    const offState: Unsubscribe = onState((state) => states.push(state));
    const runtime = createCoreRuntime({
      store,
      onUnhandled: (channel, payload) => unhandled.push({ channel, type: payload.type }),
    });
    const stop = runtime.start();
    return { store, states, unhandled, stop: () => { stop(); offState(); } };
  }

  test('agent.offline → 该 kind 名下单位 online=false；同 kind 多角色一次批量置位；他 kind / 未绑不动', () => {
    const { store, unhandled, stop } = healthHarness();
    cleanups.push(stop);

    emitWorldEvent({ type: 'agent.offline', kind: 'claude-code' });

    const state = store.getState();
    expect(state.units.find((u) => u.id === 'u-a')?.online).toBe(false);
    expect(state.units.find((u) => u.id === 'u-b')?.online).toBe(false);
    expect(state.units.find((u) => u.id === 'u-c')?.online).toBeUndefined(); // kimi 不受扰
    expect(state.units.find((u) => u.id === 'u-free')?.online).toBeUndefined(); // 未绑不受扰
    expect(unhandled).toHaveLength(0); // 显式接地，不进未处理
  });

  test('agent.online → 离线单位置回 true（恢复 1 次即回）；缺省单位不广播（幂等不扰动老档）', () => {
    const { store, states, stop } = healthHarness();
    cleanups.push(stop);

    emitWorldEvent({ type: 'agent.offline', kind: 'claude-code' });
    states.length = 0;
    emitWorldEvent({ type: 'agent.online', kind: 'claude-code' });
    expect(store.getState().units.find((u) => u.id === 'u-a')?.online).toBe(true);

    // 恢复后再发一次 agent.online：全部单位已在线（缺省即在线）→ 零状态广播。
    states.length = 0;
    emitWorldEvent({ type: 'agent.online', kind: 'claude-code' });
    expect(states).toHaveLength(0);
  });

  test('事件只携 kind：没绑角色 / 没单位的 kind 照收，零状态变化不崩', () => {
    const { states, unhandled, stop } = healthHarness();
    cleanups.push(stop);

    emitWorldEvent({ type: 'agent.offline', kind: 'openclaw' }); // 档案里没有 openclaw 角色
    expect(states).toHaveLength(0);
    expect(unhandled).toHaveLength(0);
  });

  test('忙闲 status 不被顺手改写（online 与 status 正交）', () => {
    const { store, stop } = healthHarness();
    cleanups.push(stop);

    emitWorldEvent({ type: 'agent.offline', kind: 'claude-code' });
    const a = store.getState().units.find((u) => u.id === 'u-a');
    expect(a?.status).toBe('busy'); // 掉线不谎报忙闲：在跑任务的收尾归 task 状态机
    expect(a?.online).toBe(false);
  });
});

// ============================================================================
// camera.center（@since v3.33，task_057）：小地图跳转 —— HudCommand 钳制后转发同名
// WorldEvent 到 world 通道（消费者是场景相机）；world 通道回环的事件显式接地。
// ============================================================================

describe('HudCommand camera.center：命令 → 钳制 → world 通道转发', () => {
  test('命令越界坐标被钳进 WORLD_BOUNDS 后转发（事件名同名，方向不同）', () => {
    const { states, stop } = harness();
    cleanups.push(stop);

    const events: WorldEvent[] = [];
    const off = onWorldEvent((event) => events.push(event));
    cleanups.push(off);

    emitCommand({ type: 'camera.center', x: -100, y: 99999 });

    const center = events.find((event) => event.type === 'camera.center');
    expect(center).toEqual({ type: 'camera.center', x: 0, y: 2400 }); // WORLD_BOUNDS 高 2400
    // 不改任何状态：坐标真相在世界层，core 只做钳制与转交
    expect(states).toHaveLength(0);
  });

  test('命令边界内坐标原样转发；WorldState 不变、不进 onUnhandled', () => {
    const { states, unhandled, stop } = harness();
    cleanups.push(stop);

    const events: WorldEvent[] = [];
    const off = onWorldEvent((event) => events.push(event));
    cleanups.push(off);

    emitCommand({ type: 'camera.center', x: 1600, y: 1200 });

    expect(events.find((event) => event.type === 'camera.center')).toEqual({
      type: 'camera.center',
      x: 1600,
      y: 1200,
    });
    expect(states).toHaveLength(0);
    expect(unhandled).toHaveLength(0);
  });
});

describe('world 事件：camera.center 回环接地（task_057）', () => {
  test('不被当作未处理事件上报（消费者在世界场景，经桥接层转发）', () => {
    const { unhandled, stop } = harness();
    cleanups.push(stop);

    emitWorldEvent({ type: 'camera.center', x: 100, y: 200 });

    expect(unhandled).toHaveLength(0);
  });
});

// ============================================================================
// unit.focus（@since v3.3，task_218 / IX-05）：HUD agent 卡片「聚焦」—— 此前是**死命令**
// （core 无 case ⇒ 落 reportUnhandled，点了没反应）。现在 core 接线：命令 → 同名
// WorldEvent 转发到 world 通道（消费者是场景：按 unitId 查单位并把镜头对过去）。
// core 不改写成 camera.center —— core 不持有坐标（UnitView 明文「不含位置」），
// unitId → 世界点的换算只能在 world 侧做。
// ============================================================================

describe('HudCommand unit.focus：命令 → world 通道转发（task_218 / IX-05）', () => {
  test('转发同名 WorldEvent（事件名同名，方向不同：命令 hud → core，事件 core → world）', () => {
    const { states, stop } = harness();
    cleanups.push(stop);

    const events: WorldEvent[] = [];
    const off = onWorldEvent((event) => events.push(event));
    cleanups.push(off);

    emitCommand({ type: 'unit.focus', unitId: 'u1' });

    expect(events.find((event) => event.type === 'unit.focus')).toEqual({
      type: 'unit.focus',
      unitId: 'u1',
    });
    // 不改任何状态：聚焦是**相机动作**，相机位姿不进 WorldState（契约里没有相机字段）。
    expect(states).toHaveLength(0);
  });

  test('不再落 unhandled（此前是死命令的核心症状）、也不改任何状态', () => {
    const { states, unhandled, stop } = harness();
    cleanups.push(stop);

    const events: WorldEvent[] = [];
    const off = onWorldEvent((event) => events.push(event));
    cleanups.push(off);

    emitCommand({ type: 'unit.focus', unitId: 'u-neo' });

    expect(unhandled).toHaveLength(0);
    expect(states).toHaveLength(0);
    expect(events.filter((event) => event.type === 'unit.focus')).toHaveLength(1);
  });

  test('与 focus.unit 不混淆：本条只动镜头，不做单位联动（不发 focus.unit）', () => {
    const { stop } = harness();
    cleanups.push(stop);

    const events: WorldEvent[] = [];
    const off = onWorldEvent((event) => events.push(event));
    cleanups.push(off);

    emitCommand({ type: 'unit.focus', unitId: 'u1' });

    expect(events.filter((event) => event.type === 'focus.unit')).toHaveLength(0);
  });
});

describe('world 事件：unit.focus 回环接地（task_218 / IX-05）', () => {
  test('不被当作未处理事件上报（消费者在世界场景，经桥接层转发）', () => {
    const { unhandled, stop } = harness();
    cleanups.push(stop);

    emitWorldEvent({ type: 'unit.focus', unitId: 'u1' });

    expect(unhandled).toHaveLength(0);
  });
});

// ============================================================================
// camera.moved 接地（@since v3.33，task_066）：world 场景相机回调发出（桥接层合并窗口后
// 上报），消费者是 app 层 main-entry 的小地图视口同步订阅（按 center + zoom 换算视口
// 矩形喂 minimap.setViewport）。WorldState 契约里没有相机字段，core 状态机不消费 ——
// 同 unit.position 惯例显式接地，不进 onUnhandled（否则每次镜头移动都会报一次噪音）。
// ============================================================================

describe('world 事件：camera.moved 接地（task_066）', () => {
  test('不进 onUnhandled，也不改任何状态（视口同步归 app 层小地图订阅）', () => {
    const { unhandled, states, stop } = harness();
    cleanups.push(stop);

    emitWorldEvent({ type: 'camera.moved', center: { x: 100, y: 200 }, zoom: 1.5 });
    emitWorldEvent({ type: 'camera.moved', center: { x: 120, y: 240 }, zoom: 2 });

    expect(unhandled).toHaveLength(0);
    expect(states).toHaveLength(0);
  });
});

// ============================================================================
// 编组槽位命令（@since v3.34，task_058）—— unit.group.assign / unit.group.recall
// ============================================================================

describe('HudCommand selection.reset：重置编组（@since v3.6，task_116）', () => {
  test('清空选择集 + 清空编组槽位，一次广播', () => {
    const { store, states, stop } = harness();
    cleanups.push(stop);

    emitCommand({ type: 'unit.select', unitIds: ['u1', 'u2'], mode: 'set' });
    emitCommand({ type: 'unit.group.assign', group: 1 });
    const before = states.length;

    emitCommand({ type: 'selection.reset' });

    expect(store.getState().selection.unitIds).toEqual([]);
    expect(store.getState().selectionGroups?.size).toBe(0);
    // 一次用户操作一次广播（选择集与槽位在同一次 setState 里落地）
    expect(states).toHaveLength(before + 1);
    expect(states.at(-1)?.selection.unitIds).toEqual([]);
    expect(states.at(-1)?.selectionGroups?.size).toBe(0);
  });

  test('幂等：已经空的再来一次 → 零广播', () => {
    const { states, stop } = harness();
    cleanups.push(stop);

    emitCommand({ type: 'selection.reset' });
    emitCommand({ type: 'selection.reset' });

    expect(states).toHaveLength(0);
  });

  test('不再报「未处理 command」（此前这条命令在 core 侧没人接）', () => {
    const { unhandled, stop } = harness();
    cleanups.push(stop);

    emitCommand({ type: 'selection.reset' });

    expect(unhandled.filter((item) => item.type === 'selection.reset')).toHaveLength(0);
  });
});

describe('HudCommand → 编组槽位（task_058）', () => {
  test('unit.group.assign：把当前选择集存入槽位，广播一次（含 info Notice）', () => {
    const { store, states, stop } = harness();
    cleanups.push(stop);

    emitCommand({ type: 'unit.select', unitIds: ['u1', 'u2'], mode: 'set' });
    emitCommand({ type: 'unit.group.assign', group: 1 });

    expect(store.getState().selectionGroups?.get(1)).toEqual(['u1', 'u2']);
    // 一次命令一次广播：槽位写入 + Notice 附在同一次 state 里
    expect(states).toHaveLength(2);
    const [selectionState, groupState] = states;
    expect(selectionState.selection.unitIds).toEqual(['u1', 'u2']);
    expect(groupState.selectionGroups?.get(1)).toEqual(['u1', 'u2']);
    expect(groupState.notices[0]?.text).toBe('已存入编组 1（2 单位）');
    expect(groupState.notices[0]?.level).toBe('info');
    expect(groupState.notices[0]?.source).toBe('core/unit');
  });

  test('assign 存的是副本：之后选择变化不影响已存编组', () => {
    const { store, stop } = harness();
    cleanups.push(stop);

    emitCommand({ type: 'unit.select', unitIds: ['u1'], mode: 'set' });
    emitCommand({ type: 'unit.group.assign', group: 2 });
    emitCommand({ type: 'unit.select', unitIds: ['u3'], mode: 'set' });

    expect(store.getState().selectionGroups?.get(2)).toEqual(['u1']);
  });

  test('assign 空选择被拒：warn Notice，槽位不被清空', () => {
    const { store, states, stop } = harness();
    cleanups.push(stop);

    emitCommand({ type: 'unit.select', unitIds: ['u1'], mode: 'set' });
    emitCommand({ type: 'unit.group.assign', group: 3 });
    emitCommand({ type: 'unit.select', unitIds: [], mode: 'set' });
    emitCommand({ type: 'unit.group.assign', group: 3 });

    expect(store.getState().selectionGroups?.get(3)).toEqual(['u1']);
    const lastNotice = store.getState().notices[0];
    expect(lastNotice?.text).toBe('未选中单位，编组 3 未变更');
    expect(lastNotice?.level).toBe('warn');
    expect(states.at(-1)?.selectionGroups?.get(3)).toEqual(['u1']);
  });

  test('assign 同槽同成员幂等：零广播（无实质变化）', () => {
    const { store, states, stop } = harness();
    cleanups.push(stop);

    emitCommand({ type: 'unit.select', unitIds: ['u1'], mode: 'set' });
    emitCommand({ type: 'unit.group.assign', group: 1 });
    const broadcastsAfterFirst = states.length;
    emitCommand({ type: 'unit.group.assign', group: 1 });

    expect(store.getState().selectionGroups?.get(1)).toEqual(['u1']);
    expect(states).toHaveLength(broadcastsAfterFirst);
  });

  test('assign 越界槽位被拒：warn Notice，不改槽位表', () => {
    const { store, states, stop } = harness();
    cleanups.push(stop);

    emitCommand({ type: 'unit.select', unitIds: ['u1'], mode: 'set' });
    emitCommand({ type: 'unit.group.assign', group: 0 });
    emitCommand({ type: 'unit.group.assign', group: 10 });

    expect(store.getState().selectionGroups?.size ?? 0).toBe(0);
    expect(store.getState().notices[0]?.text).toBe('编组槽位必须是 1–9');
    expect(store.getState().notices[0]?.level).toBe('warn');
    // unit.select 一次 + 两次越界拒绝各带一次 Notice 广播
    expect(states).toHaveLength(3);
  });

  test('unit.group.recall：选中槽位成员（覆盖当前选择）+ info Notice', () => {
    const { store, stop } = harness();
    cleanups.push(stop);

    emitCommand({ type: 'unit.select', unitIds: ['u1', 'u2'], mode: 'set' });
    emitCommand({ type: 'unit.group.assign', group: 5 });
    emitCommand({ type: 'unit.select', unitIds: ['u3'], mode: 'set' });
    emitCommand({ type: 'unit.group.recall', group: 5 });

    expect(store.getState().selection.unitIds).toEqual(['u1', 'u2']);
    const notice = store.getState().notices[0];
    expect(notice?.text).toBe('召回编组 5（2 单位）');
    expect(notice?.level).toBe('info');
  });

  test('recall 剔除已消失单位（对账口径同 unit.select）', () => {
    const { store, stop } = harness();
    cleanups.push(stop);

    emitCommand({ type: 'unit.select', unitIds: ['u1', 'u2'], mode: 'set' });
    emitCommand({ type: 'unit.group.assign', group: 1 });
    // u2 离场（世界层对账：units 不再有它）—— 用一次会触发 reconcile 的路径移除
    store.setState((state) => ({
      ...state,
      units: state.units.filter((unit) => unit.id !== 'u2'),
    }));
    emitCommand({ type: 'unit.group.recall', group: 1 });

    expect(store.getState().selection.unitIds).toEqual(['u1']);
    expect(store.getState().notices[0]?.text).toBe('召回编组 1（1 单位）');
  });

  test('recall 空槽：不动选择集，warn Notice', () => {
    const { store, states, stop } = harness();
    cleanups.push(stop);

    emitCommand({ type: 'unit.select', unitIds: ['u1'], mode: 'set' });
    emitCommand({ type: 'unit.group.recall', group: 9 });

    expect(store.getState().selection.unitIds).toEqual(['u1']);
    expect(store.getState().notices[0]?.text).toBe('编组 9 为空');
    expect(store.getState().notices[0]?.level).toBe('warn');
  });

  test('recall 成员全部离场：同空槽口径（warn，不动选择集）', () => {
    const { store, stop } = harness();
    cleanups.push(stop);

    emitCommand({ type: 'unit.select', unitIds: ['u1'], mode: 'set' });
    emitCommand({ type: 'unit.group.assign', group: 2 });
    store.setState((state) => ({
      ...state,
      units: state.units.filter((unit) => unit.id !== 'u1'),
    }));
    emitCommand({ type: 'unit.group.recall', group: 2 });

    expect(store.getState().selection.unitIds).toEqual(['u1']); // 选择未被动过
    expect(store.getState().notices[0]?.text).toBe('编组 2 为空');
  });

  test('recall 召回同一选择集：选择零变化，但 Notice 仍随一次广播送达', () => {
    const { store, states, stop } = harness();
    cleanups.push(stop);

    emitCommand({ type: 'unit.select', unitIds: ['u1'], mode: 'set' });
    emitCommand({ type: 'unit.group.assign', group: 1 });
    emitCommand({ type: 'unit.group.recall', group: 1 });

    // 第二次广播只多了 Notice（选择集 revision 未变）
    const last = states.at(-1);
    expect(last?.selection.revision).toBe(1);
    expect(last?.notices[0]?.text).toBe('召回编组 1（1 单位）');
    expect(store.getState().selection.unitIds).toEqual(['u1']);
  });

  test('两条命令都不进 onUnhandled（已是落地命令）', () => {
    const { unhandled, stop } = harness();
    cleanups.push(stop);

    emitCommand({ type: 'unit.group.assign', group: 1 });
    emitCommand({ type: 'unit.group.recall', group: 1 });

    expect(unhandled).toHaveLength(0);
  });
});

// ============================================================================
// camera.shake（@since v3.3，task_080）：里程碑大字的那记小震 —— HudCommand 钳制后转发同名
// WorldEvent 到 world 通道（消费者是场景相机）；world 通道回环的事件显式接地。
// ============================================================================

describe('HudCommand camera.shake：命令 → 钳制 → world 通道转发', () => {
  test('参数超上限时被钳进安全区间后转发（WorldState 不变）', () => {
    const { states, stop } = harness();
    cleanups.push(stop);

    const events: WorldEvent[] = [];
    const off = onWorldEvent((event) => events.push(event));
    cleanups.push(off);

    emitCommand({ type: 'camera.shake', durationMs: 99_999, intensity: 0.9 });

    expect(events.find((event) => event.type === 'camera.shake')).toEqual({
      type: 'camera.shake',
      durationMs: 500,
      intensity: 0.02,
    });
    expect(states).toHaveLength(0);
  });

  test('区间内的参数原样转发；不进 onUnhandled', () => {
    const { unhandled, stop } = harness();
    cleanups.push(stop);

    const events: WorldEvent[] = [];
    const off = onWorldEvent((event) => events.push(event));
    cleanups.push(off);

    emitCommand({ type: 'camera.shake', durationMs: 100, intensity: 0.005 });

    expect(events.find((event) => event.type === 'camera.shake')).toEqual({
      type: 'camera.shake',
      durationMs: 100,
      intensity: 0.005,
    });
    expect(unhandled).toHaveLength(0);
  });
});

describe('world 事件：camera.shake 回环接地（task_080）', () => {
  test('不被当作未处理事件上报（消费者在世界场景，经桥接层转发）', () => {
    const { unhandled, stop } = harness();
    cleanups.push(stop);

    emitWorldEvent({ type: 'camera.shake', durationMs: 100, intensity: 0.005 });

    expect(unhandled).toHaveLength(0);
  });
});

// ============================================================================
// 提示词直发：task.assign + createMission → 立单并开工（@since v3.11，task_155）
// ============================================================================

describe('HudCommand task.assign + createMission', () => {
  const CHARACTER = {
    id: 'ch-1',
    name: '阿尔法',
    persona: '冷静的分析师。',
    level: 1,
    experience: 0,
    agentKind: 'claude-code' as const,
  };

  function harnessWithCharacter(): Harness {
    const store = createStore({ units: UNITS, characters: [CHARACTER] });
    const states: WorldState[] = [];
    const unhandled: { channel: UnhandledChannel; type: string }[] = [];
    const offState: Unsubscribe = onState((state) => states.push(state));
    const runtime = createCoreRuntime({
      store,
      onUnhandled: (channel, payload) => unhandled.push({ channel, type: payload.type }),
    });
    const stop = runtime.start();
    return { runtime, store, states, unhandled, stop: () => { stop(); offState(); } };
  }

  test('带 createMission → 立一条占位标题的任务单，落 running，任务挂在这条单上', () => {
    const { store, stop } = harnessWithCharacter();
    cleanups.push(stop);

    emitCommand({
      type: 'task.assign',
      characterId: 'ch-1',
      prompt: '重构总线',
      createMission: { unitId: 'u1', brief: { requirements: '重构总线' } },
    });

    const missions = store.getState().missions;
    expect(missions).toHaveLength(1);
    // 标题是占位（用户不再提供标题）→ 由 Agent 首轮回报生成。
    expect(missions[0].title).toBe(MISSION_TITLE_PENDING);
    expect(missions[0].phase).toBe('running');
    expect(missions[0].unitIds).toEqual(['u1']);
    // 任务挂着这条任务单 —— 回报链的钥匙就是它。
    const task = store.getState().tasks?.find((t) => t.characterId === 'ch-1');
    expect(task?.missionId).toBe(missions[0].id);
  });

  // @since task_1797009318241_10 验收条目 4：返修回路 —— 给待复核的编组任务继续派任务
  //   ⇒ 拉回 running，并记一条含新任务 id 的检查点（不取消不重建）。
  test('返修回路：给待复核的编组任务派任务 ⇒ 拉回 running 并写检查点（含新任务 id）', () => {
    const { store, stop } = harnessWithCharacter();
    cleanups.push(stop);

    emitCommand({ type: 'mission.create', title: '要返修的活儿', unitIds: ['u1'] });
    const missionId = store.getState().missions[0].id;
    emitCommand({ type: 'mission.confirm', missionId, decision: 'accept' });
    expect(store.getState().missions[0].phase).toBe('running');

    // 任务完成回报那一拍：编组任务落待复核（awaiting_review）。
    createMissionManager({ store }).settleMission(missionId);
    expect(store.getState().missions[0].phase).toBe('awaiting_review');

    // 返修：继续派一条挂在这条编组任务上的任务 ⇒ 拉回 running。
    emitCommand({
      type: 'task.assign',
      characterId: 'ch-1',
      prompt: '返修 R1',
      missionId,
    });
    expect(store.getState().missions[0].phase).toBe('running');

    // 检查点内容含新任务 id（父会话复核时能回看返修链）。
    const task = store.getState().tasks?.find((item) => item.missionId === missionId);
    expect(task).toBeDefined();
    const notes = (store.getState().missions[0].checkpoints ?? []).map((item) => item.note);
    expect(notes.some((note) => note.includes(task!.id))).toBe(true);
  });

  test('createMission 缺省 → 不立单（既有派工路径一字未改）', () => {
    const { store, stop } = harnessWithCharacter();
    cleanups.push(stop);

    emitCommand({ type: 'task.assign', characterId: 'ch-1', prompt: '重构总线' });

    expect(store.getState().missions).toHaveLength(0);
    const task = store.getState().tasks?.find((t) => t.characterId === 'ch-1');
    expect(task?.missionId ?? null).toBeNull();
  });
});

// ============================================================================
// mission.decompose（@since task_201_02）：一次原子拆解的命令接线 —— runtime 直调同一
// manager、落同一个 store（与 mission.* 同一口径）；失败时状态不变，零半棵树。
// ============================================================================

describe('HudCommand mission.decompose：命令 → manager → 同一 store', () => {
  const CHILD_BRIEF = {
    requirements: '做子任务',
    acceptance: '子任务可验收',
    deliverables: '子任务交付物',
    constraints: '子任务约束',
  };

  function spec(key: string, patch: Partial<MissionDecompositionSpec> = {}): MissionDecompositionSpec {
    return { key, title: `子任务 ${key}`, unitIds: [], brief: CHILD_BRIEF, ...patch };
  }

  test('mission.decompose → 父子树一次落进本运行时的 store（未注入 manager 的默认装配）', () => {
    const { store, stop } = harness();
    cleanups.push(stop);

    emitCommand({ type: 'mission.create', title: '父任务', unitIds: [] });
    const parentId = store.getState().missions[0].id;

    emitCommand({
      type: 'mission.decompose',
      missionId: parentId,
      specs: [spec('a', { unitIds: ['u1'] }), spec('b', { unitIds: ['u2'] })],
    });

    const missions = store.getState().missions;
    expect(missions).toHaveLength(3);
    expect(missions[0].decomposition?.children.map((c) => c.missionId)).toEqual([
      missions[1].id,
      missions[2].id,
    ]);
    expect(missions[1].parentId).toBe(parentId);
    expect(missions[2].parentId).toBe(parentId);
    // 单位占用投影也落在本 store（命令 → manager → store 一条闭环）
    expect(store.getState().units[0].missionId).toBe(missions[1].id);
    expect(store.getState().units[1].missionId).toBe(missions[2].id);
  });

  test('非法 specs → 零半棵树：missions 与 units 引用不变，命令不落 onUnhandled', () => {
    const { store, unhandled, stop } = harness();
    cleanups.push(stop);

    emitCommand({ type: 'mission.create', title: '父任务', unitIds: [] });
    const parentId = store.getState().missions[0].id;
    const before = store.getState();

    emitCommand({
      type: 'mission.decompose',
      missionId: parentId,
      // 依赖成环：a → b → a
      specs: [spec('a', { dependsOnKeys: ['b'] }), spec('b', { dependsOnKeys: ['a'] })],
    });

    expect(store.getState().missions).toBe(before.missions);
    expect(store.getState().units).toBe(before.units);
    expect(store.getState().missions).toHaveLength(1);
    expect(store.getState().notices.some((n) => n.text.includes('依赖成环'))).toBe(true);
    // 命令已被接管（失败也是 manager 消费掉的），不算"未接上"
    expect(unhandled).toHaveLength(0);
  });

  test('既有 mission.* 命令行为不回归：拆解后的子任务照常走 confirm / cancel', () => {
    const { store, unhandled, stop } = harness();
    cleanups.push(stop);

    emitCommand({ type: 'mission.create', title: '父任务', unitIds: [] });
    const parentId = store.getState().missions[0].id;
    emitCommand({
      type: 'mission.decompose',
      missionId: parentId,
      specs: [spec('a', { unitIds: ['u1'] }), spec('b')],
    });
    const childA = store.getState().missions[1].id;
    // 按 id 读回相位（不按名册下标）：进终态的那条会被移到名册末尾（task_1797182697845_38
    // 的淘汰顺序纠正 —— 终态段按收尾先后排队），名册下标不是这条单的地址。
    const phaseOf = (id: string): string | undefined =>
      store.getState().missions.find((mission) => mission.id === id)?.phase;

    emitCommand({ type: 'mission.confirm', missionId: childA, decision: 'accept' });
    expect(phaseOf(childA)).toBe('running');
    emitCommand({ type: 'mission.cancel', missionId: childA });
    expect(phaseOf(childA)).toBe('cancelled');

    expect(unhandled).toHaveLength(0);
  });
});

// ============================================================================
// 危险区「清理缓存」（@since v3.52，mission_1797202241719_21）：cache.clear 接线
// ============================================================================

describe('HudCommand cache.clear：清缓存层 + 写水位回执 + 回反馈（一次广播）', () => {
  test('命令生效：缓存层条目清零、cacheWatermark 落快照、info Notice 回执', () => {
    const { store, states, stop } = harness();
    cleanups.push(stop);

    // 先登记两条派生记忆（模拟缓存层已有内容），清完必须一个不剩。
    cacheRemember('projection:test-a');
    cacheRemember('projection:test-b');
    const beforeEpoch = cacheEpochNow();

    emitCommand({ type: 'cache.clear' });

    // ① 缓存层真被清了：条目清零 + 世代翻新（旧键一律视为未算，后续派生必然重算）。
    expect(cacheSize()).toBe(0);
    expect(cacheHas('projection:test-a')).toBe(false);
    expect(cacheEpochNow()).toBe(beforeEpoch + 1);

    // ② 水位回执落进快照（HUD / 测试据此看见「清了、清掉多少条」）。
    const watermark = store.getState().cacheWatermark;
    expect(watermark).toBeDefined();
    expect(watermark?.cleared).toBe(2);
    expect(watermark?.ttlUntil).toBeGreaterThan(watermark?.at ?? 0);

    // ③ 反馈落在同一次广播里（一次操作一次广播：Notice 与水印同帧可见）。
    expect(states).toHaveLength(1);
    const notice = states[0].notices[0];
    expect(notice.level).toBe('info');
    expect(notice.source).toBe('core/cache');
    expect(notice.text).toContain('2');
    expect(notice.text).toContain('失效');
  });

  test('空缓存清理：幂等零广播；有内容时回执如实报条目数', () => {
    const { store, states, stop } = harness();
    cleanups.push(stop);

    // 缓存层本来是空的：清理不广播（幂等提前返回 —— 状态没变就不打）。
    emitCommand({ type: 'cache.clear' });
    expect(states).toHaveLength(0);
    expect(store.getState().cacheWatermark).toBeUndefined();

    // 登记一条后再清：这次有东西可清 → 广播，回执如实报 1 条。
    cacheRemember('projection:only-one');
    emitCommand({ type: 'cache.clear' });
    expect(states).toHaveLength(1);
    expect(store.getState().cacheWatermark?.cleared).toBe(1);
    expect(states[0].notices[0].text).toContain('1');

    // 第二次：缓存层没有新增内容 → **零广播**（幂等，与 selection.reset 同纪律）。
    const before = states.length;
    emitCommand({ type: 'cache.clear' });
    expect(states).toHaveLength(before);
  });

  test('不再报「未处理 command」（此前这条命令在 core 侧没人接）', () => {
    const { unhandled, stop } = harness();
    cleanups.push(stop);

    emitCommand({ type: 'cache.clear' });

    expect(unhandled.filter((item) => item.type === 'cache.clear')).toHaveLength(0);
    expect(unhandled).toHaveLength(0);
  });

  test('清理后派生投影重算可观察：登记过的键必须重新登记（cacheHas 落空）', () => {
    const { stop } = harness();
    cleanups.push(stop);

    const key = projectionKey([TASK('t1', 'queued')], [{ id: 'u1' }]);
    cacheRemember(key);
    expect(cacheHas(key)).toBe(true);

    emitCommand({ type: 'cache.clear' });

    // 命令清掉了缓存层：消费方下次走 compute（前置校验落空），旧的「已算过」不再有效。
    expect(cacheHas(key)).toBe(false);
    cacheRemember(key); // 重算路径：重新登记 → 重新命中
    expect(cacheHas(key)).toBe(true);
  });
});
