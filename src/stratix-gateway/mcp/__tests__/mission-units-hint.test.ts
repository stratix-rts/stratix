/**
 * 文件职责：`stratix_mission_create` 的 **units 入参解析**单测（mission_1797351184284_76）——
 *   ① 形状错的 units（对象数组 / 不像单位 id 的字符串）⇒ 错误文案把"该传什么"说清楚；
 *   ② character_ 前缀的**角色 id**唯一命中 ⇒ 自动映射成它的战场单位，并留映射说明；
 *   ③ 角色 id 解析不到 / 匹配到多个 ⇒ **明确拒绝**（不再静默落一条没人能确认的草稿）。
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ core 总线（emitCommand）；
 *   形状错的入参走**注册表包装过的** handler（schema 门在 handler 之前 —— 与生产同一条路径）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 建任务必须真的过一遍 core 状态机（否则测的是"回执长得对"）；
 *   2. 不用裸 handler 测形状错 —— 裸 handler 没有 schema 门，测不到生产上真实发生的那条路；
 *   3. 不复用全局 worldStore —— 每个用例一份隔离的 store，跑完即弃。
 */

import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { CharacterView, WorldState } from '../../../core/types';
import { createCoreMcpHost, type CoreMcpHostOptions } from '../context';
import { McpToolError } from '../envelope';
import { buildToolRegistry } from '../registry';
import { missionCreateTool } from '../tools/mission';
import type { McpHost, ToolSpec } from '../types';

/** 名册里的角色（character_ 前缀 —— core 建角色就是这么生成的）。 */
const CHARACTERS: CharacterView[] = [
  {
    id: 'character_1753000000000_1',
    name: '砚青',
    persona: '你是砚青',
    level: 4,
    experience: 730,
    agentKind: 'claude-code',
  },
  {
    id: 'character_1753000000000_2',
    name: '拾薪',
    persona: '你是拾薪',
    level: 7,
    experience: 900,
    agentKind: 'claude-code',
  },
];

/** 战场单位（core 的角色→单位投影：`unit_<角色 id>`）。 */
const UNITS = [
  {
    id: 'unit_character_1753000000000_1',
    name: '砚青',
    status: 'idle' as const,
    missionId: null,
    power: 0,
    characterId: 'character_1753000000000_1',
    online: true,
  },
  {
    id: 'unit_character_1753000000000_2',
    name: '拾薪',
    status: 'idle' as const,
    missionId: null,
    power: 0,
    characterId: 'character_1753000000000_2',
    online: true,
  },
];

function makeStore(overrides: Partial<WorldState> = {}): CoreStore {
  return createStore({
    characters: CHARACTERS,
    detectedAgents: [],
    units: UNITS,
    missions: [],
    tasks: [],
    ...overrides,
  });
}

interface CreateData {
  mission_id: string;
  phase: string;
  auto_confirm_applied: boolean;
  units: Array<{ id: string; name: string | null }>;
  dropped_units: number;
  units_mapped?: Array<{
    from: string;
    to: string;
    character_id: string;
    character_name: string | null;
  }>;
}

describe('stratix_mission_create · units 入参解析（mission_1797351184284_76）', () => {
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

  /** 经注册表包装的 handler（带运行期 schema 门 —— 与生产同一条路径）。 */
  const gatedCreate = (): ToolSpec => {
    const registry = buildToolRegistry([missionCreateTool]);
    const tool = registry.getTool('stratix_mission_create');
    if (!tool) throw new Error('工具未注册：stratix_mission_create');
    return tool;
  };

  async function callCreate(
    host: McpHost,
    args: Record<string, unknown>
  ): Promise<CreateData> {
    const result = await missionCreateTool.handler(args, host);
    const envelope = result.structuredContent as { ok: boolean; data: CreateData };
    expect(envelope.ok).toBe(true);
    return envelope.data;
  }

/** 捕获一次工具调用的错误（断言它抛，而不是让它把用例炸掉）。 */
async function expectToolError(call: unknown): Promise<McpToolError> {
  try {
    await Promise.resolve(call);
  } catch (caught) {
    return caught as McpToolError;
  }
  throw new Error('预期抛错，但工具调用成功了');
}

  it('① 形状错（units 传对象数组）：schema 门拒收，hint 说清"须为 unit_character_ 前缀的战场单位 id，可用 stratix_registry 查"', async () => {
    const host = makeHost();
    const error = await expectToolError(
      gatedCreate().handler({ title: '形状错', units: [{ id: 'character_1753000000000_1' }] }, host)
    );

    expect(error).toBeInstanceOf(McpToolError);
    expect(error?.code).toBe('invalid_arguments');
    expect(error?.hint).toContain('unit_character_');
    expect(error?.hint).toContain('stratix_registry');
    // 零副作用：形状错的一条编组任务都不该建出来。
    expect(store.getState().missions).toEqual([]);
  });

  it('① 形状错（units 传的不是单位 id 形状）：明确拒绝并把该传什么说清楚，不静默丢', async () => {
    const host = makeHost();
    const error = await expectToolError(
      missionCreateTool.handler({ title: '不像单位 id', units: ['砚青'] }, host)
    );

    expect(error?.code).toBe('invalid_arguments');
    expect(error?.message).toContain('不是战场单位 id');
    expect(error?.hint).toContain('unit_character_');
    expect(error?.hint).toContain('stratix_registry');
    expect(store.getState().missions).toEqual([]);
  });

  it('② character_ 前缀的角色 id 唯一命中 ⇒ 自动映射成它的战场单位，并留映射说明', async () => {
    const host = makeHost();
    const data = await callCreate(host, {
      title: '角色 id 直传',
      units: ['character_1753000000000_1'],
    });

    // 真的派给了那个战场单位（不是回执自说自话）。
    const mission = store.getState().missions.find((item) => item.id === data.mission_id);
    expect(mission?.unitIds).toEqual(['unit_character_1753000000000_1']);
    expect(data.units).toEqual([{ id: 'unit_character_1753000000000_1', name: '砚青' }]);
    expect(data.phase).toBe('running');
    expect(data.dropped_units).toBe(0);
    // 映射说明（审计面）：给了什么 → 映射成什么 → 对应哪个角色。
    expect(data.units_mapped).toEqual([
      {
        from: 'character_1753000000000_1',
        to: 'unit_character_1753000000000_1',
        character_id: 'character_1753000000000_1',
        character_name: '砚青',
      },
    ]);
  });

  it('② 角色 id 与战场单位 id 混传 ⇒ 角色那条照样映射，两条都派出去', async () => {
    const host = makeHost();
    const data = await callCreate(host, {
      title: '混传',
      units: ['unit_character_1753000000000_2', 'character_1753000000000_1'],
    });

    expect(data.units.map((unit) => unit.id)).toEqual([
      'unit_character_1753000000000_2',
      'unit_character_1753000000000_1',
    ]);
    expect(data.units_mapped).toHaveLength(1);
    expect(data.units_mapped?.[0].from).toBe('character_1753000000000_1');
  });

  it('③ 角色 id 解析不到 ⇒ 明确拒绝并列出候选 id（不再静默落 draft），零副作用', async () => {
    const host = makeHost();
    const error = await expectToolError(
      missionCreateTool.handler({ title: '查不到的角色', units: ['character_9999999999999_9'] }, host)
    );

    expect(error?.code).toBe('invalid_arguments');
    expect(error?.message).toContain('在名册里查不到');
    expect(error?.hint).toContain('stratix_registry');
    // 候选 id 列在结构化 details 里（调用方照着改，不必再问一次）。
    expect((error?.details?.candidates as string[]).sort()).toEqual([
      'character_1753000000000_1',
      'character_1753000000000_2',
    ]);
    // 零副作用：名册里一条编组任务都不留（不是"落一条 draft 再报错"）。
    expect(store.getState().missions).toEqual([]);
  });

  it('③ 角色 id 匹配到多个（前缀相同）⇒ 明确拒绝并列出候选 id，不替调用方挑一个', async () => {
    const twin = makeStore({
      characters: [
        ...CHARACTERS,
        {
          id: 'character_1753000000000_3',
          name: '砚青三号',
          persona: '你是砚青三号',
          level: 1,
          experience: 0,
          agentKind: 'claude-code',
        },
      ],
      units: [
        ...UNITS,
        {
          id: 'unit_character_1753000000000_3',
          name: '砚青三号',
          status: 'idle' as const,
          missionId: null,
          power: 0,
          characterId: 'character_1753000000000_3',
          online: true,
        },
      ],
    });
    const runtime = createCoreRuntime({ store: twin });
    const stop = runtime.start();
    try {
      const host = createCoreMcpHost({ store: twin, dispatch: emitCommand });
      const error = await expectToolError(
      missionCreateTool.handler({ title: '撞前缀', units: ['character_1753000000000'] }, host)
    );

      expect(error?.code).toBe('invalid_arguments');
      expect(error?.message).toContain('匹配到');
      expect((error?.details?.candidates as string[]).length).toBe(3);
      expect(twin.getState().missions).toEqual([]);
    } finally {
      stop();
    }
  });

  it('③ 角色 id **同名多个**（名册里几个角色共用一个名字）⇒ 明确拒绝并列出候选 id', async () => {
    // 角色名做成 character_ 前缀（解析口径里角色名与 id 同级参与匹配 —— 同名多个要能被判出来）。
    const sameName = makeStore({
      characters: [
        {
          id: 'character_1753000000000_7',
          name: 'character_同名',
          persona: '你是同名甲',
          level: 1,
          experience: 0,
          agentKind: 'claude-code',
        },
        {
          id: 'character_1753000000000_8',
          name: 'character_同名',
          persona: '你是同名乙',
          level: 1,
          experience: 0,
          agentKind: 'claude-code',
        },
      ],
      units: [],
    });
    const runtime = createCoreRuntime({ store: sameName });
    const stop = runtime.start();
    try {
      const host = createCoreMcpHost({ store: sameName, dispatch: emitCommand });
      const error = await expectToolError(
        missionCreateTool.handler({ title: '撞同名', units: ['character_同名'] }, host)
      );

      expect(error?.code).toBe('invalid_arguments');
      expect(error?.message).toContain('匹配到');
      expect((error?.details?.candidates as string[]).sort()).toEqual([
        'character_1753000000000_7',
        'character_1753000000000_8',
      ]);
      expect(sameName.getState().missions).toEqual([]);
    } finally {
      stop();
    }
  });

  it('③ 角色在名册但没有对应的战场单位（还没上场）⇒ 明确拒绝，不指派一个不存在的单位', async () => {
    const solo = makeStore({
      characters: [
        ...CHARACTERS,
        {
          id: 'character_1753000000000_9',
          name: '没上场',
          persona: '你是没上场',
          level: 1,
          experience: 0,
          agentKind: 'claude-code',
        },
      ],
    });
    const runtime = createCoreRuntime({ store: solo });
    const stop = runtime.start();
    try {
      const host = createCoreMcpHost({ store: solo, dispatch: emitCommand });
      const error = await expectToolError(
      missionCreateTool.handler({ title: '没上场', units: ['character_1753000000000_9'] }, host)
    );

      expect(error?.code).toBe('invalid_arguments');
      expect(error?.message).toContain('没有对应的战场单位');
      expect(solo.getState().missions).toEqual([]);
    } finally {
      stop();
    }
  });

  it('既有口径不变：战场单位 id 不存在时仍静默剔除并报数（不猜、不报错）', async () => {
    const host = makeHost();
    const data = await callCreate(host, {
      title: '带一个幽灵单位',
      units: ['unit_character_1753000000000_1', 'unit_ghost'],
    });

    expect(data.dropped_units).toBe(1);
    expect(data.units).toEqual([{ id: 'unit_character_1753000000000_1', name: '砚青' }]);
    // 没发生映射就不出映射说明这个键。
    expect(data.units_mapped).toBeUndefined();
  });
});
