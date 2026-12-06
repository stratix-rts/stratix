/**
 * 单测：角色级模型绑定（task_254_01）—— core 契约 + 读写面（**只做契约与读写面**）。
 *
 * 覆盖三段（与 character.test.ts 同一套夹具口径：真 store / 真 core/bus + 真 createCoreRuntime）：
 *   1. resolveCharacterModelBinding（profile.ts 纯函数）：未绑定 / 合法 / 空白 / 含换行 / 超长 / 非字符串，
 *      外加「不校验模型是否真实存在」与 120 码点边界；
 *   2. character.create 带 / 不带 model：WorldState.characters 读回；不带 ⇒ **字段不出现**
 *      （`'model' in character === false`，不编默认值）；非法 model ⇒ 拒发、零副作用；
 *   3. character.model.update：改 / 解绑（null）/ 同值幂等不广播 / 非法值拒发且状态不变；
 *      战场单位不投影 model（units 引用不动）；经总线闭环（runtime 接线）。
 *
 * 边界：运行期把 model 透传给 CLI 是第二半（task_254_02），本文件**不测**派单行为。
 */

import { emitCommand, onState, resetBus } from '../bus';
import { createCharacterManager } from '../character/manager';
import { createAgentProfile, resolveCharacterModelBinding, toAgentProfile } from '../character/profile';
import { createCoreRuntime } from '../runtime';
import { createStore } from '../store';
import {
  MAX_CHARACTER_MODEL_LEN,
  type CharacterView,
  type UnitView,
  type WorldState,
} from '../types';

/** 造一个角色（默认 1 级 0 经验、已绑 claude-code；model 缺省 = 未绑定）。 */
function characterAt(patch: Partial<CharacterView> = {}): CharacterView {
  return {
    id: 'c-neo',
    name: 'Neo',
    persona: '谨慎的数据分析师',
    level: 1,
    experience: 0,
    agentKind: 'claude-code',
    ...patch,
  };
}

function stateWith(characters: CharacterView[]): Partial<WorldState> {
  return { characters };
}

const CREATE_INPUT = {
  name: 'Neo',
  agentKind: 'claude-code',
  skinId: 'skin-default',
} as const;

// ============================================================================
// 1. resolveCharacterModelBinding：模型标识形状裁决（纯函数，零 store）
// ============================================================================

describe('resolveCharacterModelBinding：模型标识形状裁决（task_254_01）', () => {
  test('undefined ⇒ 未绑定（合法）', () => {
    expect(resolveCharacterModelBinding(undefined)).toEqual({ model: null });
  });

  test('null ⇒ 未绑定（合法；= 解绑）', () => {
    expect(resolveCharacterModelBinding(null)).toEqual({ model: null });
  });

  test("'  glm-5.4 ' ⇒ trim 后的值", () => {
    expect(resolveCharacterModelBinding('  glm-5.4 ')).toEqual({ model: 'glm-5.4' });
  });

  test("'   '（trim 后为空）⇒ 拒（empty-model）", () => {
    expect(resolveCharacterModelBinding('   ')).toEqual({ error: 'empty-model' });
  });

  test('含换行 ⇒ 拒（model-has-newline）—— 中间 / 行尾 / 行首 / CRLF 都算，不被 trim 吃掉', () => {
    for (const raw of ['glm-5.4\nflash', 'glm-5.4\r\nflash', 'glm-5.4\n', '\nglm-5.4', 'glm\rflash']) {
      expect(resolveCharacterModelBinding(raw)).toEqual({ error: 'model-has-newline' });
    }
  });

  test(`121 码点 ⇒ 拒（model-too-long）；恰好 120 码点合法（上限按 trim 后算）`, () => {
    expect(resolveCharacterModelBinding('x'.repeat(MAX_CHARACTER_MODEL_LEN + 1))).toEqual({
      error: 'model-too-long',
    });
    expect(MAX_CHARACTER_MODEL_LEN).toBe(120);
    expect(resolveCharacterModelBinding('x'.repeat(MAX_CHARACTER_MODEL_LEN))).toEqual({
      model: 'x'.repeat(MAX_CHARACTER_MODEL_LEN),
    });
    // 两侧空白不算长度：原始 122 码点、trim 后 120 ⇒ 合法。
    const padded = `  ${'x'.repeat(MAX_CHARACTER_MODEL_LEN)}  `;
    expect(resolveCharacterModelBinding(padded)).toEqual({ model: 'x'.repeat(MAX_CHARACTER_MODEL_LEN) });
  });

  test('非字符串 ⇒ 拒（model-not-a-string）', () => {
    for (const raw of [42, {}, [], true]) {
      expect(resolveCharacterModelBinding(raw)).toEqual({ error: 'model-not-a-string' });
    }
  });

  test('不校验模型是否真实存在：任意单行有界标识都放行（core 不认识各家的模型词表）', () => {
    expect(resolveCharacterModelBinding('minimax/MiniMax-M4')).toEqual({ model: 'minimax/MiniMax-M4' });
    expect(resolveCharacterModelBinding('根本不存在的模型名')).toEqual({ model: '根本不存在的模型名' });
  });
});

// ============================================================================
// 2. character.create 带 / 不带 model
// ============================================================================

describe('建档带 model：WorldState.characters 读回（task_254_01）', () => {
  test('manager.createCharacter 带 model ⇒ 落库的是 trim 后的值，同一次广播（角色 + 单位）', () => {
    const store = createStore();
    const manager = createCharacterManager({ store });
    let broadcasts = 0;
    store.subscribe(() => { broadcasts += 1; });

    const result = manager.createCharacter({ ...CREATE_INPUT, model: '  minimax/MiniMax-M4 ' });

    expect(result.ok).toBe(true);
    const character = store.getState().characters[0];
    expect(character?.model).toBe('minimax/MiniMax-M4');
    expect(broadcasts).toBe(1);
    // 战场单位不投影 model（不画在战场上）。
    expect('model' in (store.getState().units[0] as object)).toBe(false);
  });

  test('不带 model ⇒ 落库的档案**没有** model 键（不编默认值、不用 null 占位）', () => {
    const store = createStore();
    const manager = createCharacterManager({ store });

    const result = manager.createCharacter(CREATE_INPUT);

    expect(result.ok).toBe(true);
    const character = store.getState().characters[0] as CharacterView;
    expect('model' in character).toBe(false);
    expect(character).not.toHaveProperty('model');
  });

  test('model: null 建档 = 未绑定，同样没有 model 键', () => {
    const store = createStore();
    const manager = createCharacterManager({ store });

    const result = manager.createCharacter({ ...CREATE_INPUT, model: null });

    expect(result.ok).toBe(true);
    expect('model' in (store.getState().characters[0] as object)).toBe(false);
  });

  test('非法 model 建档 ⇒ 拒发 + warn Notice，零副作用（不建档、不产生单位、不广播）', () => {
    const store = createStore();
    const manager = createCharacterManager({ store });
    let characterBroadcasts = 0;
    store.subscribe((state) => {
      if (state.characters.length > 0 || state.units.length > 0) characterBroadcasts += 1;
    });

    const blank = manager.createCharacter({ ...CREATE_INPUT, model: '   ' });
    const newline = manager.createCharacter({ ...CREATE_INPUT, model: 'glm-5.4\nflash' });
    const tooLong = manager.createCharacter({ ...CREATE_INPUT, model: 'x'.repeat(MAX_CHARACTER_MODEL_LEN + 1) });
    const notAString = manager.createCharacter({ ...CREATE_INPUT, model: 42 as unknown as string });

    expect(blank).toEqual({ ok: false, code: 'empty-model' });
    expect(newline).toEqual({ ok: false, code: 'model-has-newline' });
    expect(tooLong).toEqual({ ok: false, code: 'model-too-long' });
    expect(notAString).toEqual({ ok: false, code: 'model-not-a-string' });
    expect(store.getState().characters).toHaveLength(0);
    expect(store.getState().units).toHaveLength(0);
    expect(characterBroadcasts).toBe(0);
    expect(store.getState().notices).toHaveLength(4);
    for (const notice of store.getState().notices) {
      expect(notice).toMatchObject({ level: 'warn', source: 'core/character' });
      expect(notice.text).toContain('模型标识');
    }
  });

  test('createAgentProfile / toAgentProfile：只在角色有 model 时带键（与 appearance 同一写法）', () => {
    const bound = createAgentProfile({ ...CREATE_INPUT, id: 'c-1', model: 'glm-5.4' });
    expect(bound.ok).toBe(true);
    if (bound.ok) {
      expect(bound.profile.model).toBe('glm-5.4');
      expect(toAgentProfile({ ...characterAt(), model: 'glm-5.4' })?.model).toBe('glm-5.4');
    }

    const unbound = createAgentProfile({ ...CREATE_INPUT, id: 'c-2' });
    expect(unbound.ok).toBe(true);
    if (unbound.ok) expect('model' in unbound.profile).toBe(false);
    // 状态里的真相没有 model ⇒ 投影里也不带这个键；显式 null 同样不带。
    expect('model' in (toAgentProfile(characterAt()) as object)).toBe(false);
    expect('model' in (toAgentProfile(characterAt({ model: null })) as object)).toBe(false);
  });

  test('闭环：emitCommand character.create 带 model ⇒ 经 runtime 落库并广播', () => {
    resetBus();
    const store = createStore();
    const runtime = createCoreRuntime({ store });
    const seen: Array<string | null | undefined> = [];
    const off = onState((state) => { seen.push(state.characters[0]?.model); });
    const stop = runtime.start();

    emitCommand({ type: 'character.create', ...CREATE_INPUT, model: 'minimax/MiniMax-M4' });
    stop();
    off();

    expect(seen).toEqual(['minimax/MiniMax-M4']);
    expect(store.getState().characters[0]?.model).toBe('minimax/MiniMax-M4');
  });

  test('闭环：不带 model 的 character.create ⇒ 落库档案没有 model 键', () => {
    resetBus();
    const store = createStore();
    const runtime = createCoreRuntime({ store });
    const stop = runtime.start();

    emitCommand({ type: 'character.create', name: 'Trinity', agentKind: 'codex', skinId: 'skin-default' });
    stop();

    expect('model' in (store.getState().characters[0] as object)).toBe(false);
  });
});

// ============================================================================
// 3. character.model.update：改 / 解绑 / 幂等 / 拒发（manager 写入面 + runtime 接线）
// ============================================================================

describe('CharacterManager.updateModel：模型绑定写入面（task_254_01）', () => {
  /** 带战场单位的夹具：units 与 characters 同源（model 不投影到单位）。 */
  function harness(characters: CharacterView[]) {
    const units: UnitView[] = characters.map((character) => ({
      id: `unit_${character.id}`,
      name: character.name,
      status: 'idle' as const,
      missionId: null,
      power: 1,
      characterId: character.id,
    }));
    const store = createStore({ characters, units });
    const manager = createCharacterManager({ store });
    let broadcasts = 0;
    store.subscribe(() => { broadcasts += 1; });
    return { store, manager, broadcasts: () => broadcasts };
  }

  test('改：未绑定 → 绑定，characters 落库 trim 后的值，恰好广播一次', () => {
    const { store, manager, broadcasts } = harness([characterAt()]);

    const result = manager.updateModel('c-neo', '  glm-5.4 ');

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.model).toBe('glm-5.4');
      expect(result.character.model).toBe('glm-5.4');
    }
    expect(store.getState().characters[0]?.model).toBe('glm-5.4');
    expect(broadcasts()).toBe(1);
    // 成功写入不打扰用户（不推 Notice）。
    expect(store.getState().notices).toHaveLength(0);
  });

  test('改：已绑定 A → 绑定 B，落库并广播一次', () => {
    const { store, manager, broadcasts } = harness([characterAt({ model: 'glm-5.4' })]);

    const result = manager.updateModel('c-neo', 'minimax/MiniMax-M4');

    expect(result).toEqual({ ok: true, model: 'minimax/MiniMax-M4', character: store.getState().characters[0] });
    expect(store.getState().characters[0]?.model).toBe('minimax/MiniMax-M4');
    expect(broadcasts()).toBe(1);
  });

  test('解绑（null）：落库为 model: null，恰好广播一次', () => {
    const { store, manager, broadcasts } = harness([characterAt({ model: 'glm-5.4' })]);

    const result = manager.updateModel('c-neo', null);

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.model).toBeNull();
    expect('model' in (store.getState().characters[0] as object)).toBe(true);
    expect(store.getState().characters[0]?.model).toBeNull();
    expect(broadcasts()).toBe(1);
  });

  test('同值幂等：与当前绑定相同（含 trim 后相同）⇒ 成功、不写库、不广播、不推 Notice', () => {
    const { store, manager, broadcasts } = harness([characterAt({ model: 'glm-5.4' })]);
    const before = store.getState().characters;

    const same = manager.updateModel('c-neo', 'glm-5.4');
    const padded = manager.updateModel('c-neo', '  glm-5.4  ');

    expect(same.ok).toBe(true);
    expect(padded.ok).toBe(true);
    expect(broadcasts()).toBe(0);
    expect(store.getState().characters).toBe(before); // 同一引用：没写库
    expect(store.getState().characters[0]?.model).toBe('glm-5.4');
    expect(store.getState().notices).toHaveLength(0);
  });

  test('同值幂等：已解绑（null）再解绑 ⇒ 不广播', () => {
    const { store, manager, broadcasts } = harness([characterAt({ model: null })]);

    expect(manager.updateModel('c-neo', null).ok).toBe(true);
    expect(broadcasts()).toBe(0);
    expect(store.getState().characters[0]?.model).toBeNull();
  });

  test('同值幂等：老档案（字段缺省）解绑 ⇒ 语义同值，不广播，档案形状不变（仍没有 model 键）', () => {
    const { store, manager, broadcasts } = harness([characterAt()]); // 没有 model 键
    const before = store.getState().characters;

    const result = manager.updateModel('c-neo', null);

    expect(result.ok).toBe(true);
    expect(broadcasts()).toBe(0);
    expect(store.getState().characters).toBe(before);
    expect('model' in (store.getState().characters[0] as object)).toBe(false);
  });

  test('非法值拒发且状态不变：空白 / 含换行 / 超长 / 非字符串 ⇒ 拒 + warn Notice，characters 不动、不广播', () => {
    const { store, manager, broadcasts } = harness([characterAt({ model: 'glm-5.4' })]);
    const charactersBefore = store.getState().characters;
    let characterBroadcasts = 0;
    store.subscribe((state) => {
      if (state.characters !== charactersBefore) characterBroadcasts += 1;
    });

    const cases: readonly [unknown, string][] = [
      ['   ', 'empty-model'],
      ['glm-5.4\nflash', 'model-has-newline'],
      ['x'.repeat(MAX_CHARACTER_MODEL_LEN + 1), 'model-too-long'],
      [42, 'model-not-a-string'],
      [{}, 'model-not-a-string'],
    ];
    for (const [raw, code] of cases) {
      expect(manager.updateModel('c-neo', raw)).toEqual({ ok: false, code, characterId: 'c-neo' });
    }

    expect(store.getState().characters).toBe(charactersBefore); // 同一引用：一分没改
    expect(store.getState().characters[0]?.model).toBe('glm-5.4');
    expect(characterBroadcasts).toBe(0);
    expect(store.getState().notices).toHaveLength(cases.length);
    for (const notice of store.getState().notices) {
      expect(notice).toMatchObject({ level: 'warn', source: 'core/character' });
      expect(notice.text).toContain('模型标识');
    }
  });

  test('只动目标角色：其余角色的 model 不受影响', () => {
    const { store, manager } = harness([
      characterAt({ id: 'c-a', name: '甲', model: 'glm-5.4' }),
      characterAt({ id: 'c-b', name: '乙', model: 'kimi-k2' }),
    ]);

    manager.updateModel('c-a', 'minimax/MiniMax-M4');

    expect(store.getState().characters[0]?.model).toBe('minimax/MiniMax-M4');
    expect(store.getState().characters[1]?.model).toBe('kimi-k2');
  });

  test('战场单位不需要知道 model：改绑定后 units 引用不变、单位上没有 model 键', () => {
    const { store, manager } = harness([characterAt()]);
    const unitsBefore = store.getState().units;

    manager.updateModel('c-neo', 'glm-5.4');

    expect(store.getState().units).toBe(unitsBefore);
    expect('model' in (store.getState().units[0] as object)).toBe(false);
  });

  test('角色不在档 ⇒ 拒发 + warn Notice（not-found），characters 不变', () => {
    const { store, manager } = harness([characterAt()]);

    const result = manager.updateModel('c-ghost', 'glm-5.4');

    expect(result).toEqual({ ok: false, code: 'not-found', characterId: 'c-ghost' });
    expect(store.getState().characters[0]?.name).toBe('Neo');
    expect(store.getState().notices[0]?.text).toContain('c-ghost');
  });

  test('闭环：emitCommand character.model.update → 落库并广播（runtime 接线）；同值不广播', () => {
    resetBus();
    const store = createStore(stateWith([characterAt()]));
    const runtime = createCoreRuntime({ store });
    const seen: Array<string | null | undefined> = [];
    let broadcasts = 0;
    const off = onState((state) => {
      broadcasts += 1;
      seen.push(state.characters[0]?.model);
    });
    const stop = runtime.start();

    emitCommand({ type: 'character.model.update', characterId: 'c-neo', model: 'minimax/MiniMax-M4' });
    emitCommand({ type: 'character.model.update', characterId: 'c-neo', model: 'minimax/MiniMax-M4' });
    emitCommand({ type: 'character.model.update', characterId: 'c-neo', model: null });

    stop();
    off();

    // 三条命令：绑定（广播）→ 同值（不广播）→ 解绑（广播）。
    expect(broadcasts).toBe(2);
    expect(seen).toEqual(['minimax/MiniMax-M4', null]);
    expect(store.getState().characters[0]?.model).toBeNull();
  });

  test('闭环：非法 model 经总线被拒 ⇒ 走 Notice 通道，characters 不变、不广播', () => {
    resetBus();
    const store = createStore(stateWith([characterAt({ model: 'glm-5.4' })]));
    const runtime = createCoreRuntime({ store });
    let broadcasts = 0;
    const off = onState((state) => {
      if (state.characters[0]?.model !== 'glm-5.4') broadcasts += 1;
    });
    const stop = runtime.start();

    emitCommand({ type: 'character.model.update', characterId: 'c-neo', model: 'glm-5.4\nflash' });

    stop();
    off();

    expect(broadcasts).toBe(0);
    expect(store.getState().characters[0]?.model).toBe('glm-5.4');
    expect(store.getState().notices).toHaveLength(1);
    expect(store.getState().notices[0]).toMatchObject({ level: 'warn', source: 'core/character' });
  });
});
