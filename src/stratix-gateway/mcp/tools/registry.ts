/**
 * 文件职责：`stratix_registry` —— 列出工作台上"可操作的对象"（只读）：本地 CLI agent 探测结果、
 *   角色名册、战场单位名册。
 * 输入：无（无参工具）。
 * 输出：三段清单 + 计数；不含角色人设全文与外部会话凭据。
 * 禁止事项：
 *   1. 在这里落任何状态 —— 本工具只读，不发任何命令；
 *   2. 回灌角色人设全文 / 外部会话 id —— 那是角色自己的设定与凭据，不是"可操作对象"；
 *   3. 另跑一遍 CLI 探测 —— 探测结果由 app 层写进 WorldState.detectedAgents，
 *      这里只读那份投影（重跑一次探测是慢操作，且会和健康监测抢 PATH）；
 *   4. 按对象的插入序返回 —— 三段都按 id（agent 按 kind）码位序稳定排序，
 *      同一份状态两次读到的顺序必须一致。
 */

import { describeChannelLabelConsistency } from '../../../app/services/project-context';
import type { WorldState } from '../../../core/types';
import { toToolResult } from '../envelope';
import type { ToolSpec } from '../types';

import { characterOnline, readWorldState } from './common';
import { SCOPE_TOKEN_ARG_PROPERTY } from './pull';

export const registryTool: ToolSpec = {
  name: 'stratix_registry',
  domain: 'registry',
  verb: 'list',
  // 清单位次（§2 的条目号只作文档锚点，见 docs/MCP-SPEC.md §2.0）：
  // mission 域新工具插进来后，registry 整体后移两位 —— 既有工具之间的相对次序不变。
  order: 11,
  description: [
    '列出工作台上"可操作的对象"：可用的 CLI agent、角色名册、战场单位名册。',
    '何时用：第一次派单前查"有哪些角色、分别绑的是哪个 CLI、谁在线"；拿到 unknown_character 错误后查该用哪个 id。',
    '何时不用：查任务进展 —— 用 stratix_task_status / stratix_mission_status；查总体忙闲分布 —— 用 stratix_world_snapshot。',
    '边界：只读。返回三段：agents（本地 CLI agent 探测结果）、characters（角色名册：id、名字、绑定的 agent 种类、模型、等级、在线位；model=null 表示未绑定；',
    '另带 role_id（挂的契约逻辑角色 id，null = 未挂契约角色）与 channel_label_consistency（通道标签一致性裁决：',
    'consistent=一致 / mismatch=不一致并暴露两边值 / unbound=无运行态绑定 / undeclared=契约标签不可见 ——',
    '运行态绑定是派单通道的唯一权威；契约标签读口未接时如实报 undeclared/unbound，不冒充一致）、',
    'units（战场单位：id、名字、关联角色、忙闲）。**不含**角色人设全文与外部会话凭据。列表按 id 字典序稳定排序。',
    '名册列的是**驾驶面那本副本**（缺省默认沙盒 wsp_sandbox —— 界面切副本 / 退大厅不再改这份名册）：不在这一本里的角色不在这份名册里；',
    '派单 / 对话按**角色归属副本**取数（角色在哪本就按哪本判，缺省沙盒），所以名册里没有的角色也可能仍能派单 —— 换个 id 试，或直接派。',
    'active_instance_id 是界面当前所在的副本（大厅态为 null）—— 进程级事实，不随名册口径变。',
    '错误：internal_error。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    // scope_token 入参载体（SAC FIX5 · R3-03 半边）：带作用域令牌的 worker 查名册不再撞 schema 门。
    properties: { scope_token: SCOPE_TOKEN_ARG_PROPERTY },
    additionalProperties: false,
  },
  errors: ['internal_error'],
  readOnly: true,
  handler: (_args, host) => {
    const state = readWorldState(host);

    const agents = [...(state.detectedAgents ?? [])].sort((a, b) =>
      a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0
    );
    const characters = [...state.characters].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const units = [...state.units].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

    return toToolResult({
      ok: true,
      data: {
        agents: agents.map((agent) => ({
          kind: agent.kind,
          tier: agent.tier,
          installed: agent.installed,
          status: agent.status,
          version: agent.version,
        })),
        characters: characters.map((character) => {
          // 通道标签一致性（task_1797178257999_14）：运行态绑定是派单通道的唯一权威（transport 按它跑）。
          // 契约标签的读口尚未接上 —— McpHost 没有 roster/契约端口，加端口（types.ts）与组合根接线
          // 都在本任务写范围外 ⇒ declaredAgentKind 恒空：裁决如实报 undeclared/unbound，
          // **不拿默认值冒充「一致」**；读口接上后 mismatch 才能经这个字段暴露（见报告「未验证项」）。
          const verdict = describeChannelLabelConsistency({
            runtimeAgentKind: character.agentKind ?? null,
          });
          return {
            id: character.id,
            name: character.name,
            agent_kind: character.agentKind ?? null,
            model: character.model ?? null,
            level: character.level,
            online: characterOnline(state, character.id),
            unit_id: unitIdOf(state, character.id),
            role_id: character.roleId ?? null,
            channel_label_consistency: {
              status: verdict.status,
              runtime_agent_kind: verdict.runtimeAgentKind,
              declared_agent_kind: verdict.declaredAgentKind,
            },
          };
        }),
        units: units.map((unit) => ({
          id: unit.id,
          name: unit.name,
          character_id: unit.characterId ?? null,
          status: unit.status,
          online: unit.online !== false,
        })),
        totals: {
          agents: agents.length,
          characters: characters.length,
          units: units.length,
        },
        // 活跃副本（mission_1796650494948_11 R2）：名册跟着它走 —— 说清名册是哪个副本的名册；大厅态 = null。
        active_instance_id: state.activeInstanceId ?? null,
      },
    });
  },
};

/** 角色对应的战场单位 id（没有上场就是 null —— 不编造）。 */
function unitIdOf(state: WorldState, characterId: string): string | null {
  const unit = state.units.find((item) => item.characterId === characterId);
  return unit?.id ?? null;
}
