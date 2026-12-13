/**
 * 通道标签一致性（task_1797182028609_35 —— R2 续作 task_1797178257999_14 的墙超时 WIP b1a3f4ca）
 * —— registry 侧单测：角色条目的 channel_label_consistency 字段 + role_id + 与渲染侧的同源交叉验证。
 *
 * 钉 c（同源）落在这里：registry 输出与角色列表行渲染走**同一个**裁决函数
 * （project-context.ts 的 describeChannelLabelConsistency）—— 本文件对同一份输入
 * 同时核两处出口，裁决分叉即红。
 *
 * declared 边的现状（写死在断言里，读口接上时这些断言就是要改的地方）：
 *   McpHost 没有 roster/契约端口，加端口（types.ts）与组合根接线在本任务写范围外 ⇒
 *   declared_agent_kind 恒 null，裁决如实报 undeclared / unbound —— 不拿默认值冒充「一致」。
 *
 * 禁止事项：不落任何状态 —— 本工具只读，用例只验证「读出来的东西长什么样」。
 */

import { describeChannelLabelConsistency, buildProjectContextBlock } from '../../../app/services/project-context';
import { createStore, type CoreStore } from '../../../core/store';
import { registryTool } from '../tools/registry';
import type { McpHost } from '../types';

interface ConsistencyField {
  status: 'consistent' | 'mismatch' | 'unbound' | 'undeclared';
  runtime_agent_kind: string | null;
  declared_agent_kind: string | null;
}

interface CharacterEntry {
  id: string;
  name: string;
  agent_kind: string | null;
  role_id: string | null;
  channel_label_consistency: ConsistencyField;
}

function makeStore(): CoreStore {
  return createStore({
    characters: [
      {
        // 执矩事故形态：挂契约角色 codex-worker（契约标签 codex），运行态实绑 claude-code。
        // declared 边读口未接 ⇒ 出口只能报 undeclared，但两边值里 runtime 边必须是真的。
        id: 'ch_zhiju',
        name: '执矩',
        persona: '人设不回灌',
        level: 6,
        experience: 0,
        agentKind: 'claude-code',
        roleId: 'codex-worker',
      },
      {
        // 未绑定运行态通道的散兵：没有可比的两边 ⇒ unbound。
        id: 'ch_sanbing',
        name: '散兵',
        persona: '人设不回灌',
        level: 1,
        experience: 0,
      },
    ],
    units: [],
    missions: [],
    tasks: [],
  });
}

async function callRegistry(store: CoreStore): Promise<CharacterEntry[]> {
  const host: McpHost = {
    getWorldState: () => store.getState(),
    dispatchCommand: () => {
      throw new Error('registry 只读，不该发命令');
    },
  };
  const result = await registryTool.handler({}, host);
  const envelope = result.structuredContent as {
    ok: boolean;
    data: { characters: CharacterEntry[] };
  };
  expect(envelope.ok).toBe(true);
  return envelope.data.characters;
}

describe('stratix_registry —— 通道标签一致性字段（task_1797182028609_35）', () => {
  it('角色条目带 role_id 与 channel_label_consistency（status + 两边值），按 id 稳定排序', async () => {
    const characters = await callRegistry(makeStore());

    expect(characters.map((c) => c.id)).toEqual(['ch_sanbing', 'ch_zhiju']);
    expect(characters[1]).toMatchObject({
      id: 'ch_zhiju',
      name: '执矩',
      agent_kind: 'claude-code',
      role_id: 'codex-worker',
    });
    // declared 读口未接：如实报 undeclared，runtime 边是运行态真值，declared 边为 null（不编造）。
    expect(characters[1].channel_label_consistency).toEqual({
      status: 'undeclared',
      runtime_agent_kind: 'claude-code',
      declared_agent_kind: null,
    });
  });

  it('无运行态绑定 ⇒ unbound（没有通道可比；不拿默认值冒充一致）', async () => {
    const characters = await callRegistry(makeStore());
    expect(characters[0].channel_label_consistency).toEqual({
      status: 'unbound',
      runtime_agent_kind: null,
      declared_agent_kind: null,
    });
  });

  it('钉 c（同源）：registry 出口与裁决纯函数对同一输入给出同一裁决；渲染侧标注当且仅当同一函数判 mismatch', async () => {
    const store = makeStore();
    const characters = await callRegistry(store);

    for (const character of characters) {
      // ① registry 出口 === 唯一裁决函数对运行态边的输出（两处出口分叉即红）。
      const verdict = describeChannelLabelConsistency({
        runtimeAgentKind: character.agent_kind,
      });
      expect(character.channel_label_consistency).toEqual({
        status: verdict.status,
        runtime_agent_kind: verdict.runtimeAgentKind,
        declared_agent_kind: verdict.declaredAgentKind,
      });

      // ② 渲染侧（角色列表行）：把同一角色的两边值喂给同一函数 ——
      //    标注出现 ⟺ 函数判 mismatch（执矩形态：标签 codex / 实绑 claude-code ⇒ 必标注）。
      const renderVerdict = describeChannelLabelConsistency({
        runtimeAgentKind: character.agent_kind,
        declaredAgentKind: character.id === 'ch_zhiju' ? 'codex' : null,
      });
      const block = buildProjectContextBlock({
        projectName: '雨林哨站',
        roles: [
          {
            id: character.id,
            name: character.name,
            agentKind: character.id === 'ch_zhiju' ? 'codex' : undefined,
            runtimeAgentKind: character.agent_kind,
          },
        ],
      });
      const marked = block.includes('通道标签不一致');
      expect(marked).toBe(renderVerdict.status === 'mismatch');
      if (character.id === 'ch_zhiju') {
        // 执矩形态必须被判为 mismatch 并在行内露出运行态绑定 —— 事故形态回归钉。
        expect(renderVerdict.status).toBe('mismatch');
        expect(block).toContain('运行态绑定 claude-code');
      }
    }
  });

  it('description 写明四态语义与「运行态绑定是派单通道的唯一权威」', () => {
    expect(registryTool.description).toContain('channel_label_consistency');
    expect(registryTool.description).toContain('consistent=一致');
    expect(registryTool.description).toContain('mismatch=不一致并暴露两边值');
    expect(registryTool.description).toContain('运行态绑定是派单通道的唯一权威');
  });
});
