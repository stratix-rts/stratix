/**
 * 文件职责：`stratix_registry` 的单测 —— 只读形状（agents / characters / units + 计数）、
 *   稳定排序、不回灌人设与凭据。
 * 输入：构造好的 WorldState 快照（通过 McpHost 注入）。
 * 输出：jest 断言。
 * 禁止事项：不落任何状态 —— 本工具只读，用例只验证"读出来的东西长什么样"。
 */

import { createStore, type CoreStore } from '../../../core/store';
import type { WorldState } from '../../../core/types';
import { registryTool } from '../tools/registry';
import type { McpHost } from '../types';

function makeStore(): CoreStore {
  return createStore({
    characters: [
      {
        id: 'ch_codex',
        name: 'Codex',
        persona: '一段不该被回灌的人设',
        level: 5,
        experience: 40,
        agentKind: 'codex',
        model: 'newapi/qwen4-35b-a3b',
        externalSessionId: 'sess_secret',
      },
      {
        id: 'ch_kimi',
        name: 'Kimi',
        persona: '另一段人设',
        level: 7,
        experience: 120,
        agentKind: 'kimi',
      },
    ],
    detectedAgents: [
      { kind: 'kimi', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/bin/kimi' },
      { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: '2.1.0', path: '/bin/cc' },
    ],
    units: [
      {
        id: 'unit_codex',
        name: 'Codex',
        status: 'busy',
        missionId: 'mission_1',
        power: 0,
        characterId: 'ch_codex',
        online: true,
      },
      {
        id: 'unit_kimi',
        name: 'Kimi',
        status: 'idle',
        missionId: null,
        power: 0,
        characterId: 'ch_kimi',
        online: false,
      },
    ],
    missions: [],
    tasks: [],
  });
}

interface RegistryData {
  agents: Array<{
    kind: string;
    tier: string;
    installed: boolean;
    status: string;
    version: string | null;
  }>;
  characters: Array<{
    id: string;
    name: string;
    agent_kind: string | null;
    model: string | null;
    level: number;
    online: boolean | null;
    unit_id: string | null;
    /** 挂的契约逻辑角色 id（task_1797182028609_35）；没挂契约角色 = null。 */
    role_id: string | null;
    /** 通道标签一致性裁决（task_1797182028609_35）；裁决函数与渲染侧同源（project-context.ts）。 */
    channel_label_consistency: {
      status: 'consistent' | 'mismatch' | 'unbound' | 'undeclared';
      runtime_agent_kind: string | null;
      declared_agent_kind: string | null;
    };
  }>;
  units: Array<{
    id: string;
    name: string;
    character_id: string | null;
    status: string;
    online: boolean;
  }>;
  totals: { agents: number; characters: number; units: number };
  /** 当前活跃副本（大厅态 = null）；mission_1796650494948_11 R2。 */
  active_instance_id: string | null;
}

async function callRegistry(store: CoreStore): Promise<RegistryData> {
  const dispatched: unknown[] = [];
  const host: McpHost = {
    getWorldState: () => store.getState(),
    dispatchCommand: (command) => {
      dispatched.push(command);
    },
  };
  const result = await registryTool.handler({}, host);
  const envelope = result.structuredContent as { ok: boolean; data: RegistryData };
  expect(envelope.ok).toBe(true);
  // 只读：一条命令都不该发。
  expect(dispatched).toEqual([]);
  return envelope.data;
}

describe('stratix_registry', () => {
  it('返回三段清单 + 计数，全部按 id 稳定排序', async () => {
    const data = await callRegistry(makeStore());

    expect(data.agents.map((agent) => agent.kind)).toEqual(['claude-code', 'kimi']);
    expect(data.characters.map((character) => character.id)).toEqual(['ch_codex', 'ch_kimi']);
    expect(data.units.map((unit) => unit.id)).toEqual(['unit_codex', 'unit_kimi']);
    expect(data.totals).toEqual({ agents: 2, characters: 2, units: 2 });
  });

  it('角色条目带绑定种类、模型、等级、在线位、战场单位、role_id 与通道标签一致性裁决；不含人设与外部会话凭据', async () => {
    const data = await callRegistry(makeStore());

    // 契约标签的读口尚未接上（McpHost 没有 roster/契约端口，加端口在本任务写范围外）⇒
    // declared_agent_kind 恒 null，裁决如实报 undeclared —— 不拿默认值冒充「一致」。
    expect(data.characters[0]).toEqual({
      id: 'ch_codex',
      name: 'Codex',
      agent_kind: 'codex',
      model: 'newapi/qwen4-35b-a3b',
      level: 5,
      online: true,
      unit_id: 'unit_codex',
      role_id: null,
      channel_label_consistency: {
        status: 'undeclared',
        runtime_agent_kind: 'codex',
        declared_agent_kind: null,
      },
    });
    expect(data.characters[1].online).toBe(false);
    expect(data.characters[1].model).toBeNull();
    expect(Object.prototype.hasOwnProperty.call(data.characters[1], 'model')).toBe(true);

    const serialized = JSON.stringify(data);
    expect(serialized).not.toContain('不该被回灌的人设');
    expect(serialized).not.toContain('sess_secret');
  });

  it('单位条目带关联角色与忙闲；没上场的角色在线位为 null（不编造）', async () => {
    const store = makeStore();
    store.setState((state) => ({
      ...state,
      units: state.units.filter((unit) => unit.id !== 'unit_kimi'),
    }));

    const data = await callRegistry(store);
    expect(data.characters.find((character) => character.id === 'ch_kimi')?.online).toBeNull();
    expect(data.characters.find((character) => character.id === 'ch_kimi')?.unit_id).toBeNull();
  });

  it('同一份状态两次读到的顺序一致（提示词缓存不能因顺序抖动失效）', async () => {
    const store = makeStore();
    const first = await callRegistry(store);
    const second = await callRegistry(store);
    expect(second).toEqual(first);
  });

  it('active_instance_id 说出名册是哪个副本的：有活跃副本 = 它的 id；大厅态 = null（mission_1796650494948_11 R2）', async () => {
    // 大厅态（createInitialState 的 activeInstanceId = null）。
    const lobby = makeStore();
    expect((await callRegistry(lobby)).active_instance_id).toBeNull();

    // 有活跃副本：名册就是那个副本世界态里的名册。
    const active = makeStore();
    active.setState((state) => ({ ...state, activeInstanceId: 'wsp_uc_active' }));
    const data = await callRegistry(active);
    expect(data.active_instance_id).toBe('wsp_uc_active');
    // 既有字段逐字不变（只加字段，追加在末尾）。
    expect(Object.keys(data)).toEqual(['agents', 'characters', 'units', 'totals', 'active_instance_id']);
  });

  it('description 写明 model 及未绑定的 null 语义', () => {
    expect(registryTool.description).toContain('model=null 表示未绑定');
  });

  it('inputSchema：收可选的 scope_token 入参（SAC FIX5 · R3-03 半边）—— 带作用域令牌的 worker 查名册不再撞 schema 门', () => {
    const schema = registryTool.inputSchema as { properties?: Record<string, unknown>; required?: readonly string[]; additionalProperties?: boolean };
    expect(schema.properties?.scope_token).toMatchObject({ type: 'string', minLength: 1 });
    expect(schema.required).toBeUndefined();
    expect(schema.additionalProperties).toBe(false);
  });
});
