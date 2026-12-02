import { AGENT_KINDS, type AgentKind } from '../../core/types';

export interface SeedRegistryAgent {
  readonly kind: string;
  readonly installed: boolean;
}

export interface SeedRegistryCharacter {
  readonly id: string;
  readonly name: string;
  readonly agent_kind: string | null;
  readonly unit_id: string | null;
}

export interface SeedRegistry {
  readonly agents: readonly SeedRegistryAgent[];
  readonly characters: readonly SeedRegistryCharacter[];
}

export interface DispatchableCharacterSeedResult {
  readonly created: boolean;
  readonly character: SeedRegistryCharacter;
}

export type SeedToolCaller = (
  name: string,
  args: Readonly<Record<string, unknown>>
) => Promise<unknown>;

const AGENT_LABELS: Readonly<Record<AgentKind, string>> = {
  'claude-code': 'Claude',
  codex: 'Codex',
  opencode: 'OpenCode',
  kimi: 'Kimi',
  openclaw: 'OpenClaw',
  dsh: 'DeepSeek',
};

export async function ensureDispatchableCharacter(
  callTool: SeedToolCaller
): Promise<DispatchableCharacterSeedResult> {
  const before = readRegistry(await callTool('stratix_registry', {}));
  const existing = findDispatchableCharacter(before);
  if (existing) return { created: false, character: existing };

  const installed = new Set(
    before.agents.filter((agent) => agent.installed).map((agent) => agent.kind)
  );
  const preferredKinds: readonly AgentKind[] = [
    'kimi',
    ...AGENT_KINDS.filter((kind) => kind !== 'kimi'),
  ];
  const agentKind = preferredKinds.find((kind) => installed.has(kind));
  if (!agentKind) {
    throw new Error('尚未检出可绑定的本地 CLI agent；请等 agent 探测完成后重试');
  }

  const name = availableName(before.characters, `${AGENT_LABELS[agentKind]} 值班员`);
  await callTool('stratix_character_create', {
    name,
    archetype: agentKind,
    skin_id: 'default',
    persona: '你是 Stratix 的默认值班角色。直接完成派发任务，用清晰的 Markdown 交付结果。',
  });

  const after = readRegistry(await callTool('stratix_registry', {}));
  const created = findDispatchableCharacter(after);
  if (!created) throw new Error('建档后仍没有绑定已安装 CLI 且已上场的角色');
  return { created: true, character: created };
}

function findDispatchableCharacter(registry: SeedRegistry): SeedRegistryCharacter | null {
  const installed = new Set(
    registry.agents.filter((agent) => agent.installed).map((agent) => agent.kind)
  );
  return (
    registry.characters.find(
      (character) =>
        character.unit_id !== null &&
        character.agent_kind !== null &&
        installed.has(character.agent_kind)
    ) ?? null
  );
}

function availableName(characters: readonly SeedRegistryCharacter[], base: string): string {
  const names = new Set(characters.map((character) => character.name.toLocaleLowerCase()));
  if (!names.has(base.toLocaleLowerCase())) return base;
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${base} ${suffix}`;
    if (!names.has(candidate.toLocaleLowerCase())) return candidate;
  }
}

function readRegistry(value: unknown): SeedRegistry {
  if (!value || typeof value !== 'object') throw new Error('stratix_registry 返回形状无效');
  const candidate = value as { agents?: unknown; characters?: unknown };
  if (!Array.isArray(candidate.agents) || !Array.isArray(candidate.characters)) {
    throw new Error('stratix_registry 返回缺少 agents / characters 清单');
  }
  return candidate as SeedRegistry;
}
