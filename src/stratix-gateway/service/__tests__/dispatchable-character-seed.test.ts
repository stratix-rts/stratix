import {
  ensureDispatchableCharacter,
  type SeedRegistryAgent,
  type SeedRegistryCharacter,
  type SeedToolCaller,
} from '../dispatchable-character-seed';

interface MutableRegistry {
  readonly agents: SeedRegistryAgent[];
  readonly characters: SeedRegistryCharacter[];
}

function registryFixture(): MutableRegistry {
  return {
    agents: [{ kind: 'kimi', installed: true }],
    characters: [],
  };
}

function callerFor(registry: MutableRegistry): {
  callTool: SeedToolCaller;
  calls: Array<{ name: string; args: Readonly<Record<string, unknown>> }>;
} {
  const calls: Array<{ name: string; args: Readonly<Record<string, unknown>> }> = [];
  return {
    calls,
    callTool: async (name, args) => {
      calls.push({ name, args });
      if (name === 'stratix_registry') return registry;
      if (name === 'stratix_character_create') {
        const id = 'ch-seeded-kimi';
        registry.characters.push({
          id,
          name: String(args.name),
          agent_kind: String(args.archetype),
          unit_id: 'unit-seeded-kimi',
        });
        return { character_id: id, unit_id: 'unit-seeded-kimi' };
      }
      throw new Error(`unexpected tool: ${name}`);
    },
  };
}

describe('可派发角色 seed', () => {
  it('0 角色时优先创建 kimi 角色，回读确认已绑定且已上场；再次执行不重复建档', async () => {
    const registry = registryFixture();
    const { callTool, calls } = callerFor(registry);

    const first = await ensureDispatchableCharacter(callTool);
    const second = await ensureDispatchableCharacter(callTool);

    expect(first.created).toBe(true);
    expect(first.character).toMatchObject({
      name: 'Kimi 值班员',
      agent_kind: 'kimi',
      unit_id: 'unit-seeded-kimi',
    });
    expect(second).toEqual({ created: false, character: first.character });
    expect(calls.filter((call) => call.name === 'stratix_character_create')).toHaveLength(1);
    expect(registry.characters).toHaveLength(1);
  });

  it('已有绑定未安装 CLI 的角色不算可派发，新角色名避开重名', async () => {
    const registry = registryFixture();
    registry.characters.push({
      id: 'ch-offline',
      name: 'Kimi 值班员',
      agent_kind: 'claude-code',
      unit_id: 'unit-offline',
    });
    const { callTool } = callerFor(registry);

    const result = await ensureDispatchableCharacter(callTool);

    expect(result.character.name).toBe('Kimi 值班员 2');
    expect(registry.characters).toHaveLength(2);
  });

  it('未检出任何 CLI 时明确失败，不创建不可派发的空壳角色', async () => {
    const registry = registryFixture();
    registry.agents[0] = { kind: 'kimi', installed: false };
    const { callTool, calls } = callerFor(registry);

    await expect(ensureDispatchableCharacter(callTool)).rejects.toThrow('尚未检出可绑定');
    expect(calls.some((call) => call.name === 'stratix_character_create')).toBe(false);
  });
});
