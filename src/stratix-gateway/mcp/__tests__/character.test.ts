/**
 * 文件职责：`stratix_character_create` 的单测 —— 建档闭环（建档即上场）、缺省值、
 *   名册准入（重名 / 上限 / 参数形状）与"命令没人接管"这三条错误路径。
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ core 总线（emitCommand）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 建档必须真的过一遍 core 的 character manager（否则测的是
 *      "回执长得对"，不是"角色真的建出来并上了战场"）；
 *   2. 不复用全局 worldStore —— 每个用例一份隔离的 store，跑完即弃。
 */

import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import { DEFAULT_PERSONA_TEMPLATE } from '../../../core/character/profile';
import { MAX_CHARACTERS, type CharacterView, type HudCommand, type WorldState } from '../../../core/types';
import { createCoreMcpHost, type CoreMcpHostOptions } from '../context';
import { McpToolError } from '../envelope';
import { buildToolRegistry } from '../registry';
import { characterCreateTool, characterEditTool } from '../tools/character';
import { missionCreateTool } from '../tools/mission';
import { registryTool } from '../tools/registry';
import { worldSnapshotTool } from '../tools/world';
import type { McpHost } from '../types';

function makeStore(overrides: Partial<WorldState> = {}): CoreStore {
  return createStore({
    characters: [],
    detectedAgents: [],
    units: [],
    missions: [],
    tasks: [],
    ...overrides,
  });
}

interface CreateData {
  character_id: string;
  unit_id: string | null;
  character: {
    id: string;
    name: string;
    persona: string;
    level: number;
    experience: number;
    agent_kind: string | null;
    skin_id: string | null;
    external_session_id: string | null;
    appearance: unknown;
    context_enabled: boolean | null;
  };
  next: { tool: string; args: Record<string, unknown>; hint: string };
  poll: { tool: string; args: Record<string, unknown> };
}

async function callCreate(host: McpHost, args: Record<string, unknown>): Promise<CreateData> {
  const result = await characterCreateTool.handler(args, host);
  const envelope = result.structuredContent as { ok: boolean; data: CreateData };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

/** 调工具并把抛出的业务失败收敛成 McpToolError（没抛就是用例失败）。 */
async function expectToolError(
  host: McpHost,
  args: Record<string, unknown>
): Promise<McpToolError> {
  try {
    await characterCreateTool.handler(args, host);
  } catch (error) {
    expect(error).toBeInstanceOf(McpToolError);
    return error as McpToolError;
  }
  throw new Error('期望工具抛业务失败，但它成功了');
}

describe('stratix_character_create', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
  });

  afterEach(() => {
    stopRuntime();
  });

  const makeHost = (overrides: Partial<CoreMcpHostOptions> = {}): McpHost =>
    createCoreMcpHost({ store, dispatch: emitCommand, ...overrides });

  it('建档成功：角色进名册，且同一次落库里上了战场（单位随角色一起来）', async () => {
    const host = makeHost();
    const data = await callCreate(host, { name: 'Neo' });

    expect(data.character.name).toBe('Neo');
    expect(data.character_id).toBe(data.character.id);
    // 建档即上场：战场单位 id = unit_<角色 id>（core/character/unit-projection.ts）。
    expect(data.unit_id).toBe(`unit_${data.character_id}`);

    const state = host.getWorldState();
    expect(state.characters.map((c) => c.name)).toEqual(['Neo']);
    expect(state.units.map((u) => u.id)).toEqual([`unit_${data.character_id}`]);
    expect(state.units[0]?.characterId).toBe(data.character_id);
  });

  it('缺省值：原型 claude-code、皮肤 default、人设套 core 默认模板、等级 1 / 经验 0', async () => {
    const host = makeHost();
    const data = await callCreate(host, { name: 'Trinity' });

    expect(data.character.agent_kind).toBe('claude-code');
    expect(data.character.skin_id).toBe('default');
    expect(data.character.persona).toBe(DEFAULT_PERSONA_TEMPLATE);
    expect(data.character.level).toBe(1);
    expect(data.character.experience).toBe(0);
  });

  it('显式给 archetype / persona / skin_id 时按给的来', async () => {
    const host = makeHost();
    const data = await callCreate(host, {
      name: 'Morpheus',
      archetype: 'codex',
      persona: '你是负责重构的老手',
      skin_id: 'pixel',
    });

    expect(data.character.agent_kind).toBe('codex');
    expect(data.character.persona).toBe('你是负责重构的老手');
    expect(data.character.skin_id).toBe('pixel');
  });

  it('名字必填：缺失 → invalid_arguments（且名册不变）', async () => {
    const host = makeHost();
    const error = await expectToolError(host, {});
    expect(error.code).toBe('invalid_arguments');
    expect(host.getWorldState().characters).toHaveLength(0);
  });

  it('名字超长（> 24 码点）→ invalid_arguments', async () => {
    const host = makeHost();
    const error = await expectToolError(host, { name: 'x'.repeat(25) });
    expect(error.code).toBe('invalid_arguments');
    expect(host.getWorldState().characters).toHaveLength(0);
  });

  it.each([
    ['小KiMi', 'model-or-cli-name'],
    ['最强助手', 'capability-or-placeholder'],
    ['绘岚v2', 'model-pattern'],
    ['NEO', 'model-pattern'],
  ])('非法人格名 %s → invalid_arguments + details.reason，且名册不变', async (name, reason) => {
    const host = makeHost();
    const error = await expectToolError(host, { name });

    expect(error.code).toBe('invalid_arguments');
    expect(error.details).toEqual({ reason });
    expect(error.hint).toContain('名字应是人格局名，不含型号/评价');
    expect(error.toEnvelope().error.details).toEqual({ reason });
    expect(host.getWorldState().characters).toHaveLength(0);
  });

  it('重名拒绝（大小写不敏感）：invalid_arguments，且名册不变', async () => {
    const host = makeHost();
    await callCreate(host, { name: 'Neo' });
    const error = await expectToolError(host, { name: 'neo' });
    expect(error.code).toBe('invalid_arguments');
    expect(host.getWorldState().characters).toHaveLength(1);
  });

  it('名册已满 → invalid_arguments（不静默挤掉已有角色）', async () => {
    const characters = Array.from({ length: MAX_CHARACTERS }, (_, index) => ({
      id: `ch_${index}`,
      name: `角色${index}`,
      persona: 'p',
      level: 1,
      experience: 0,
    }));
    const full = makeStore({ characters });
    const runtime = createCoreRuntime({ store: full });
    const stop = runtime.start();
    try {
      const host = createCoreMcpHost({ store: full, dispatch: emitCommand });
      const error = await expectToolError(host, { name: '新来的' });
      expect(error.code).toBe('invalid_arguments');
      expect(full.getState().characters).toHaveLength(MAX_CHARACTERS);
    } finally {
      stop();
    }
  });

  it('原型 / 皮肤取值非法 → invalid_arguments', async () => {
    const host = makeHost();
    expect((await expectToolError(host, { name: 'A', archetype: 'not-an-agent' })).code).toBe(
      'invalid_arguments'
    );
    expect((await expectToolError(host, { name: 'B', skin_id: 'not-a-skin' })).code).toBe(
      'invalid_arguments'
    );
  });

  it('闭环：character_create → mission_create(auto_confirm) → 编组真的开到 running', async () => {
    const host = makeHost();
    const created = await callCreate(host, { name: 'Trinity' });
    expect(created.unit_id).not.toBeNull();

    const result = await missionCreateTool.handler(
      { title: 'MCP 闭环探针', units: [created.unit_id as string], auto_confirm: true },
      host
    );
    const envelope = result.structuredContent as {
      ok: boolean;
      data: { mission_id: string; phase: string; units: Array<{ id: string }> };
    };
    expect(envelope.ok).toBe(true);
    expect(envelope.data.phase).toBe('running');
    expect(envelope.data.units.map((u) => u.id)).toEqual([created.unit_id]);
  });

  it('命令没人接管（core 运行时未起）→ internal_error（不假装建成功）', async () => {
    // 另起一份 store 且**不**启动 runtime —— 总线上无人消费这条命令。
    const orphan = makeStore();
    const host = createCoreMcpHost({ store: orphan, dispatch: () => undefined });
    const error = await expectToolError(host, { name: '孤儿' });
    expect(error.code).toBe('internal_error');
    expect(orphan.getState().characters).toHaveLength(0);
  });
});

// ============================================================================
// 角色级模型绑定（task_254_01）：create / edit 的 model 读写面。
// 只增不改：上面的既有用例一条未动。
// ============================================================================

/** 经 schema 门包装后的工具（生产入口：注册表在注册时统一包 withSchemaValidationGate）。 */
function gatedTool(name: 'stratix_character_create' | 'stratix_character_edit') {
  const registry = buildToolRegistry([characterCreateTool, characterEditTool]);
  const tool = registry.getTool(name);
  if (!tool) throw new Error(`工具未注册：${name}`);
  return tool;
}

/** 调门内工具并把抛出的业务失败收敛成 McpToolError（没抛就是用例失败）。 */
async function gatedError(
  name: 'stratix_character_create' | 'stratix_character_edit',
  args: Record<string, unknown>,
  host: McpHost
): Promise<McpToolError> {
  try {
    await gatedTool(name).handler(args, host);
  } catch (error) {
    expect(error).toBeInstanceOf(McpToolError);
    return error as McpToolError;
  }
  throw new Error('期望门内工具抛业务失败，但它成功了');
}

/**
 * 带命令记录的 host：真实 runtime 照常在总线上消费命令，记录器只旁听「到底发了什么命令」——
 * 「非法入参零命令发出」只能靠它证明（只看名册没变，分不清「被拒」与「发了但没落地」）。
 */
function recordingHost(store: CoreStore, dispatched: HudCommand[]): McpHost {
  return createCoreMcpHost({
    store,
    dispatch: (command) => {
      dispatched.push(command);
      emitCommand(command);
    },
  });
}

/** 调 edit 工具并把抛出的业务失败收敛成 McpToolError（上面的 expectToolError 只认 create）。 */
async function expectEditError(host: McpHost, args: Record<string, unknown>): Promise<McpToolError> {
  try {
    await characterEditTool.handler(args, host);
  } catch (error) {
    expect(error).toBeInstanceOf(McpToolError);
    return error as McpToolError;
  }
  throw new Error('期望 edit 工具抛业务失败，但它成功了');
}

/** 读 create 回执里的 model（既有 CreateData 类型早于 model 字段：这里只补类型，不改既有类型）。 */
function modelOf(data: CreateData): string | null {
  return (data.character as CreateData['character'] & { model: string | null }).model;
}

interface EditModelData {
  changed: string[];
  unchanged: string[];
  character: { model: string | null };
}

async function callEdit(host: McpHost, args: Record<string, unknown>): Promise<EditModelData> {
  const result = await characterEditTool.handler(args, host);
  const envelope = result.structuredContent as { ok: boolean; data: EditModelData };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

interface CharacterModelProjection {
  id: string;
  model: string | null;
}

async function readCharacterModels(
  host: McpHost
): Promise<{ registry: CharacterModelProjection[]; world: CharacterModelProjection[] }> {
  const registryResult = await registryTool.handler({}, host);
  const worldResult = await worldSnapshotTool.handler(
    { filters: { domains: ['characters'] } },
    host
  );
  const registryEnvelope = registryResult.structuredContent as {
    ok: boolean;
    data: { characters: CharacterModelProjection[] };
  };
  const worldEnvelope = worldResult.structuredContent as {
    ok: boolean;
    data: { characters: { items: CharacterModelProjection[] } };
  };
  expect(registryEnvelope.ok).toBe(true);
  expect(worldEnvelope.ok).toBe(true);
  return { registry: registryEnvelope.data.characters, world: worldEnvelope.data.characters.items };
}

describe('stratix_character_create · model（task_254_01）', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    store = makeStore();
    stopRuntime = createCoreRuntime({ store }).start();
  });

  afterEach(() => {
    stopRuntime();
  });

  it('create 带 model ⇒ 回执 model 等于它，且真的落库（trim 后）', async () => {
    const dispatched: HudCommand[] = [];
    const host = recordingHost(store, dispatched);

    const data = await callCreate(host, { name: '墨菲斯', model: '  minimax/MiniMax-M4  ' });

    expect(modelOf(data)).toBe('minimax/MiniMax-M4');
    expect(host.getWorldState().characters[0]?.model).toBe('minimax/MiniMax-M4');
    // 发出的建档命令带 model（core 据此落库）。
    expect(dispatched).toEqual([
      expect.objectContaining({ type: 'character.create', model: 'minimax/MiniMax-M4' }),
    ]);
  });

  it('create 不带 model ⇒ 回执 model === null，落库的档案没有 model 键', async () => {
    const dispatched: HudCommand[] = [];
    const host = recordingHost(store, dispatched);

    const data = await callCreate(host, { name: '崔尼蒂' });

    expect(modelOf(data)).toBeNull();
    expect('model' in (host.getWorldState().characters[0] as CharacterView)).toBe(false);
    // 没绑定就不带 model 键（不是发一个 model: null 过去）。
    expect('model' in (dispatched[0] as object)).toBe(false);
  });

  it('非法 model（空白 / 含换行 / 超长）→ invalid_arguments 说清是哪一条，且**没有发出任何命令**', async () => {
    const dispatched: HudCommand[] = [];
    const host = recordingHost(store, dispatched);

    const blank = await expectToolError(host, { name: '甲', model: '   ' });
    expect(blank.code).toBe('invalid_arguments');
    expect(blank.message).toContain('不能为空');

    const newline = await expectToolError(host, { name: '乙', model: 'glm-5.4\nflash' });
    expect(newline.code).toBe('invalid_arguments');
    expect(newline.message).toContain('换行');

    const tooLong = await expectToolError(host, { name: '丙', model: 'x'.repeat(121) });
    expect(tooLong.code).toBe('invalid_arguments');
    expect(tooLong.message).toContain('上限');

    // 零副作用：一条命令都没发（没有 character.create），名册也没变。
    expect(dispatched).toEqual([]);
    expect(dispatched.some((command) => command.type === 'character.create')).toBe(false);
    expect(host.getWorldState().characters).toHaveLength(0);
  });
});

describe('stratix_character_edit · model（task_254_01）', () => {
  let store: CoreStore;
  let stopRuntime: () => void;
  let dispatched: HudCommand[];
  let host: McpHost;

  beforeEach(() => {
    store = makeStore();
    stopRuntime = createCoreRuntime({ store }).start();
    dispatched = [];
    host = recordingHost(store, dispatched);
  });

  afterEach(() => {
    stopRuntime();
  });

  /** 建一个角色（走真实的 character_create，可带初始 model），返回它的 id。 */
  const createCharacter = async (name: string, model?: string): Promise<string> => {
    const data = await callCreate(host, model === undefined ? { name } : { name, model });
    dispatched.length = 0; // 建档命令不算在「改档发了什么」里
    return data.character_id;
  };

  it('绑定 model ⇒ 发出 character.model.update（model 为 trim 后的值），回执 changed / character.model 都落地', async () => {
    const characterId = await createCharacter('绑定');

    const data = await callEdit(host, { character_id: characterId, model: '  glm-5.4 ' });

    expect(dispatched).toEqual([
      { type: 'character.model.update', characterId, model: 'glm-5.4' },
    ]);
    expect(data.changed).toEqual(['model']);
    expect(data.unchanged).toEqual([]);
    expect(data.character.model).toBe('glm-5.4');
    expect(host.getWorldState().characters[0]?.model).toBe('glm-5.4');
  });

  it('edit model: null ⇒ 发出 character.model.update 且 model === null（解绑回默认模型）', async () => {
    const characterId = await createCharacter('解绑', 'minimax/MiniMax-M4');

    const data = await callEdit(host, { character_id: characterId, model: null });

    expect(dispatched).toEqual([{ type: 'character.model.update', characterId, model: null }]);
    expect(data.changed).toEqual(['model']);
    expect(data.character.model).toBeNull();
    expect(host.getWorldState().characters[0]?.model).toBeNull();
  });

  it('同值 ⇒ 幂等 unchanged：不发命令、状态引用不变', async () => {
    const characterId = await createCharacter('幂等', 'minimax/MiniMax-M4');
    const before = host.getWorldState();

    const data = await callEdit(host, { character_id: characterId, model: 'minimax/MiniMax-M4' });

    expect(data.changed).toEqual([]);
    expect(data.unchanged).toEqual(['model']);
    expect(dispatched).toEqual([]);
    expect(host.getWorldState()).toBe(before);
  });

  it('未绑定的角色传 model: null ⇒ 语义同值，幂等 unchanged（不发命令）', async () => {
    const characterId = await createCharacter('本就没绑');

    const data = await callEdit(host, { character_id: characterId, model: null });

    expect(data.changed).toEqual([]);
    expect(data.unchanged).toEqual(['model']);
    expect(dispatched).toEqual([]);
  });

  it('回执带 model：没绑定 = null（create 与 edit 共用同一份角色载荷）', async () => {
    const characterId = await createCharacter('回执');

    const data = await callEdit(host, { character_id: characterId, persona: '新人设' });

    expect(data.character.model).toBeNull();
    expect('model' in data.character).toBe(true);
  });

  it('非法 model（空白 / 含换行 / 超长）→ invalid_arguments 说清是哪一条；同一次调用里的改名也**不发**（不留改了一半的档）', async () => {
    const characterId = await createCharacter('原子性', 'glm-5.4');
    const before = host.getWorldState();

    const blank = await expectEditError(host, { character_id: characterId, name: '改成新名', model: '   ' });
    expect(blank.code).toBe('invalid_arguments');
    expect(blank.message).toContain('不能为空');

    const newline = await expectEditError(host, { character_id: characterId, name: '改成新名', model: 'a\nb' });
    expect(newline.code).toBe('invalid_arguments');
    expect(newline.message).toContain('换行');

    const tooLong = await expectEditError(host, { character_id: characterId, name: '改成新名', model: 'x'.repeat(121) });
    expect(tooLong.code).toBe('invalid_arguments');
    expect(tooLong.message).toContain('上限');

    // 零命令：既没有 character.model.update，也没有同一次调用里的 character.name.update。
    expect(dispatched).toEqual([]);
    expect(dispatched.some((command) => command.type === 'character.model.update')).toBe(false);
    expect(host.getWorldState()).toBe(before); // 名字、模型都没动
    expect(host.getWorldState().characters[0]?.name).toBe('原子性');
    expect(host.getWorldState().characters[0]?.model).toBe('glm-5.4');
  });

  it('model 不是字符串也不是 null（如数字）→ invalid_arguments（不静默转成字符串）', async () => {
    const characterId = await createCharacter('类型');

    const error = await expectEditError(host, { character_id: characterId, model: 42 });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('model');
    expect(dispatched).toEqual([]);
  });

  it('只给 model 也能改（name / persona / context_enabled 都不必给）', async () => {
    const characterId = await createCharacter('只改模型');

    const data = await callEdit(host, { character_id: characterId, model: 'minimax/MiniMax-M4' });

    expect(data.changed).toEqual(['model']);
    expect(host.getWorldState().characters[0]?.model).toBe('minimax/MiniMax-M4');
  });

  it('registry 与 world_snapshot 同步读回 model；改绑 / 解绑后立即更新，未绑定是显式 null', async () => {
    const boundId = await createCharacter('负暄', 'newapi/qwen4-35b-a3b');
    const unboundId = await createCharacter('未绑定');

    const expectReadModels = async (expected: string | null): Promise<void> => {
      const projections = await readCharacterModels(host);
      for (const characters of [projections.registry, projections.world]) {
        const bound = characters.find((character) => character.id === boundId);
        const unbound = characters.find((character) => character.id === unboundId);
        expect(bound).toHaveProperty('model', expected);
        expect(unbound).toHaveProperty('model', null);
        expect(unbound?.model).not.toBe('');
        expect(Object.prototype.hasOwnProperty.call(unbound, 'model')).toBe(true);
      }
    };

    await expectReadModels('newapi/qwen4-35b-a3b');

    await callEdit(host, { character_id: boundId, model: 'newapi/qwen5-35b-a3b' });
    await expectReadModels('newapi/qwen5-35b-a3b');

    await callEdit(host, { character_id: boundId, model: null });
    await expectReadModels(null);
  });

  it('命令没人接管（core 运行时未起）→ internal_error（不假装改成功）', async () => {
    const orphan = makeStore({
      characters: [
        { id: 'character_孤儿', name: '孤儿', persona: 'p', level: 1, experience: 0, model: '旧模型' },
      ],
    });
    const orphanHost = createCoreMcpHost({ store: orphan, dispatch: () => undefined });

    const error = await expectEditError(orphanHost, { character_id: 'character_孤儿', model: '新模型' });

    expect(error.code).toBe('internal_error');
    expect(orphan.getState().characters[0]?.model).toBe('旧模型');
  });
});

describe('model 的 schema 契约（task_254_01）', () => {
  it('create / edit 的 inputSchema.properties.model 存在，且都不在 required 里', () => {
    expect(characterCreateTool.inputSchema.properties?.model).toBeDefined();
    expect(characterEditTool.inputSchema.properties?.model).toBeDefined();
    expect(characterCreateTool.inputSchema.required).not.toContain('model');
    expect(characterEditTool.inputSchema.required).not.toContain('model');
    expect(characterCreateTool.inputSchema.required).toEqual(['name']);
    expect(characterEditTool.inputSchema.required).toEqual(['character_id']);
  });

  it('上限 120 码点写在 schema 里；edit 的 model 允许 null（解绑），create 的只收字符串', () => {
    expect(characterCreateTool.inputSchema.properties?.model?.maxLength).toBe(120);
    expect(characterEditTool.inputSchema.properties?.model?.maxLength).toBe(120);
    expect(characterCreateTool.inputSchema.properties?.model?.type).toBe('string');
    expect(characterEditTool.inputSchema.properties?.model?.type).toEqual(['string', 'null']);
  });

  it('model 不在受保护字段表里（可改字段提示里列了它）', () => {
    expect(characterEditTool.description).toContain('name / persona / context_enabled / model 至少给一个');
    expect(characterEditTool.description).toContain('传 null = 解绑');
  });

  it('超长 model 经统一 schema 门被拒（invalid_arguments），零命令', async () => {
    const store = makeStore();
    const stop = createCoreRuntime({ store }).start();
    try {
      const dispatched: HudCommand[] = [];
      const host = recordingHost(store, dispatched);

      const createTooLong = await gatedError('stratix_character_create', { name: '超长', model: 'x'.repeat(121) }, host);
      expect(createTooLong.code).toBe('invalid_arguments');
      expect(createTooLong.message).toContain('120');
      const editTooLong = await gatedError('stratix_character_edit', { character_id: '不存在', model: 'x'.repeat(121) }, host);
      expect(editTooLong.code).toBe('invalid_arguments');
      expect(editTooLong.message).toContain('120');

      expect(dispatched).toEqual([]);
      expect(store.getState().characters).toHaveLength(0);
    } finally {
      stop();
    }
  });

  it('edit model: null 过得了 schema 门（否则解绑永远发不出去）', async () => {
    const store = makeStore();
    const stop = createCoreRuntime({ store }).start();
    try {
      const dispatched: HudCommand[] = [];
      const host = recordingHost(store, dispatched);
      const created = await callCreate(host, { name: '门内解绑', model: 'glm-5.4' });
      dispatched.length = 0;

      const result = await gatedTool('stratix_character_edit').handler(
        { character_id: created.character_id, model: null },
        host
      );
      const envelope = result.structuredContent as { ok: boolean; data: EditModelData };

      expect(envelope.ok).toBe(true);
      expect(dispatched).toEqual([
        { type: 'character.model.update', characterId: created.character_id, model: null },
      ]);
    } finally {
      stop();
    }
  });

  it('拼写变体不做静默兼容：modelId / model_id 经统一 schema 门被拒，零命令', async () => {
    const store = makeStore();
    const stop = createCoreRuntime({ store }).start();
    try {
      const dispatched: HudCommand[] = [];
      const host = recordingHost(store, dispatched);

      const createVariant = await gatedError('stratix_character_create', { name: '变体', modelId: 'glm-5.4' }, host);
      expect(createVariant).toBeInstanceOf(McpToolError);
      expect(createVariant.code).toBe('invalid_arguments');
      expect(createVariant.message).toContain('modelId');

      const editVariant = await gatedError('stratix_character_edit', { character_id: '不在档', model_id: 'glm-5.4' }, host);
      expect(editVariant).toBeInstanceOf(McpToolError);
      expect(editVariant.code).toBe('invalid_arguments');
      expect(editVariant.message).toContain('model_id');

      // 直调 handler（不经门）时 edit 自己的白名单也拒：说清是「未知参数」，不当成 model。
      const direct = await expectEditError(host, { character_id: '不在档', model_id: 'glm-5.4' });
      expect(direct.code).toBe('invalid_arguments');
      expect(direct.message).toContain('model_id');

      expect(dispatched).toEqual([]);
      expect(store.getState().characters).toHaveLength(0);
    } finally {
      stop();
    }
  });
});
