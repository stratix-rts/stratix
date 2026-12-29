/**
 * 文件职责：MCP 工具注册表的单测 —— 确定性顺序、重名拒绝、按名查找。
 * 输入：无（纯内存注册表）。
 * 输出：jest 断言。
 * 禁止事项：不引入真实 core 依赖 —— 本用例只关心注册表这一层。
 */

import * as fs from 'fs';
import * as path from 'path';

import { createStore } from '../../../core/store';
import { createCoreMcpHost } from '../context';
import { ATLAS_COPILOT_MCP_TOOL_NAMES, createAtlasCopilotMcpServer } from '../copilot';
import { fail, MCP_ERROR_CATALOG, McpToolError } from '../envelope';
import { buildToolRegistry, createToolRegistry } from '../registry';
import { deriveMatrixRows, renderMatrixBlock } from '../surface-derivation';
import { DEFAULT_MCP_TOOLS } from '../server';
import { TASK_SCOPE_VIOLATION_CODE, taskScopeRejection } from '../scope-guard';
import { chatSendTool } from '../tools/chat';
import { characterNotInActiveInstanceError } from '../tools/common';
import { taskAssignTool } from '../tools/task';
import type { McpHost, ToolSpec } from '../types';

function stubTool(name: string): ToolSpec {
  return {
    name,
    description: `工具 ${name}`,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: () => ({ content: [{ type: 'text', text: name }] }),
    errors: [],
    readOnly: true,
  };
}

describe('MCP 工具注册表', () => {
  it('tools/list 按 name 码位序返回，与注册顺序无关', () => {
    const registry = buildToolRegistry([
      stubTool('stratix_world_snapshot'),
      stubTool('stratix_task_assign'),
      stubTool('stratix_task_status'),
    ]);

    expect(registry.listTools().map((tool) => tool.name)).toEqual([
      'stratix_task_assign',
      'stratix_task_status',
      'stratix_world_snapshot',
    ]);
  });

  it('多次读取返回同一顺序（客户端提示词缓存不能因顺序抖动失效）', () => {
    const registry = buildToolRegistry([
      stubTool('stratix_task_status'),
      stubTool('stratix_world_snapshot'),
      stubTool('stratix_task_assign'),
    ]);

    const first = registry.listTools().map((tool) => tool.name);
    const second = registry.listTools().map((tool) => tool.name);
    expect(first).toEqual(second);
  });

  it('工具面返回顺序与注册顺序一致（顺序写在工具自己的 order 字段里）', () => {
    const registry = buildToolRegistry(DEFAULT_MCP_TOOLS);
    const registered = DEFAULT_MCP_TOOLS.map((tool) => tool.name);
    expect(registry.listTools().map((tool) => tool.name)).toEqual(registered);
  });

  it('工具面按清单位次返回（位次连续、顺序固定 —— 期望序列由派生产物给出，不再手抄清单）', () => {
    const registry = buildToolRegistry(DEFAULT_MCP_TOOLS);
    const names = registry.listTools().map((tool) => tool.name);
    // 期望序列来自**派生层**（注册表 → 矩阵行 → 名称列），不是手抄清单：
    //   手抄清单必然与注册表漂移 —— S2c 批遗留的「94 件」与 S2M 合并冲突留下的重复三视图行就是这么漂出来的。
    expect(names).toEqual(deriveMatrixRows(DEFAULT_MCP_TOOLS).map((row) => row.name));
    expect(names).toHaveLength(DEFAULT_MCP_TOOLS.length);
    // 位次连续（1..N）：矩阵产物按位次编号，位次不能有洞。
    expect(deriveMatrixRows(DEFAULT_MCP_TOOLS).map((row) => row.index)).toEqual(
      names.map((_name, index) => index + 1),
    );
  });
  it('docs/MCP-SPEC.md 的注册工具矩阵与 DEFAULT_MCP_TOOLS 逐行一致', () => {
    const doc = fs.readFileSync(
      path.resolve(__dirname, '..', '..', '..', '..', 'docs', 'MCP-SPEC.md'),
      'utf8',
    );
    const match = doc.match(
      /<!-- MCP-TOOL-MATRIX:START -->\n([\s\S]*?)\n<!-- MCP-TOOL-MATRIX:END -->/,
    );
    expect(match).not.toBeNull();
    const tools = buildToolRegistry(DEFAULT_MCP_TOOLS).listTools();
    // 期望行由**派生层**给出（注册表 → 矩阵行 → 表格行）：与 scripts/design/mcp-surface-derive.ts
    //   同一处派生 —— 已发布面（文档矩阵块）与门禁期望值永远同源，不会各漂各的。
    const expected = renderMatrixBlock(deriveMatrixRows(tools)).split('\n');
    // S2M 合并（task_1798436504035_39）再生成矩阵时，END 标记前多了一个空行 —— 表行逐行比对不变，
    //   标记间允许出现空行（纯排版差异，不是内容漂移；以 registry 输出为准）。
    const docLines = (match?.[1] ?? '').split('\n').filter((line) => line.trim() !== '');
    expect(docLines).toEqual(expected);
  });

  it('拆解工具插在 create 与 status 之间（mission 域聚拢，既有工具相对次序不变）', () => {
    const registry = buildToolRegistry(DEFAULT_MCP_TOOLS);
    const names = registry.listTools().map((tool) => tool.name);
    // 双轨两件（§2.56 / §2.57）插在 decompose 与 status 之间 ⇒ 拆解不再与 status 相邻，
    // 但「拆解在 create 之后、status 之前」这条既有相对次序不变。
    expect(names.indexOf('stratix_mission_decompose')).toBeGreaterThan(
      names.indexOf('stratix_mission_create')
    );
    expect(names.indexOf('stratix_mission_decompose')).toBeLessThan(
      names.indexOf('stratix_mission_status')
    );
  });

  it('双轨两件工具排在 decompose 之后、mission_status 之前（mission 域聚拢，既有工具相对次序不变）', () => {
    const registry = buildToolRegistry(DEFAULT_MCP_TOOLS);
    const names = registry.listTools().map((tool) => tool.name);
    expect(names.indexOf('stratix_mission_dualtrack')).toBe(
      names.indexOf('stratix_mission_decompose') + 1
    );
    expect(names.indexOf('stratix_dualtrack_synthesize')).toBe(
      names.indexOf('stratix_mission_dualtrack') + 1
    );
    expect(names.indexOf('stratix_mission_status')).toBe(
      names.indexOf('stratix_dualtrack_synthesize') + 1
    );
  });

  it('Atlas 副驾白名单包含拆解工具（专用端点装配不抛错 = 白名单没有悬空项）', () => {    expect(ATLAS_COPILOT_MCP_TOOL_NAMES).toContain('stratix_mission_decompose');
    // copilot.ts 装配时校验白名单 ⊆ 默认工具面 ∪ Atlas 工具面，悬空项直接抛错 ——
    // 新工具必须先注册再进白名单，这里借同一条守卫自证。
    const host: McpHost = {
      getWorldState: () => ({
        units: [],
        missions: [],
        selection: { unitIds: [], previewUnitIds: [], revision: 0 },
        characters: [],
        notices: [],
        links: [],
        messages: [],
        tasks: [],
      }),
      dispatchCommand: () => undefined,
    };
    expect(() => createAtlasCopilotMcpServer(host)).not.toThrow();
  });

  it('session 域的五件工具排在既有九件之后（既有工具相对次序不变）', () => {
    const registry = buildToolRegistry(DEFAULT_MCP_TOOLS);
    const names = registry.listTools().map((tool) => tool.name);
    expect(names.indexOf('stratix_session_list')).toBe(names.indexOf('stratix_registry') + 1);
    expect(names.indexOf('stratix_session_get')).toBe(names.indexOf('stratix_session_list') + 1);
    expect(names.indexOf('stratix_session_interrupt')).toBe(
      names.indexOf('stratix_session_get') + 1
    );
    expect(names.indexOf('stratix_session_resume')).toBe(
      names.indexOf('stratix_session_interrupt') + 1
    );
    expect(names.indexOf('stratix_session_fork')).toBe(names.indexOf('stratix_session_resume') + 1);
  });

  it('新工具插在 mission_status 之后、registry 之前（mission 域聚拢，既有工具相对次序不变）', () => {
    const registry = buildToolRegistry(DEFAULT_MCP_TOOLS);
    const names = registry.listTools().map((tool) => tool.name);
    // 批量改 priority / labels 的新工具（§2.59）插在 status 之后 —— mission 域聚拢，
    //   既有工具的相对次序不变（checkpoint 仍在 status 之后、registry 之前）。
    expect(names.indexOf('stratix_mission_update')).toBe(
      names.indexOf('stratix_mission_status') + 1
    );
    expect(names.indexOf('stratix_mission_checkpoint')).toBe(
      names.indexOf('stratix_mission_update') + 1
    );
    expect(names.indexOf('stratix_mission_checkpoint')).toBeLessThan(
      names.indexOf('stratix_registry')
    );
  });

  it('治理新工具位于 chat_send 与 registry 之间，不破坏旧工具相邻关系', () => {
    const registry = buildToolRegistry(DEFAULT_MCP_TOOLS);
    const names = registry.listTools().map((tool) => tool.name);
    expect(names.indexOf('stratix_mission_ready')).toBeGreaterThan(
      names.indexOf('stratix_mission_cancel')
    );
    expect(names.indexOf('stratix_mission_ready')).toBe(names.indexOf('stratix_chat_send') + 1);
    expect(names.indexOf('stratix_copilot_status')).toBe(names.indexOf('stratix_mission_ready') + 1);
    // v1.60：usage 域新开 —— stratix_usage_list 插在 copilot_status 与 registry 之间（排序位 10.3），
    //   旧工具之间的相对次序不变（copilot_status 与 registry 相邻关系由 usage 隔一位）。
    expect(names.indexOf('stratix_usage_list')).toBe(names.indexOf('stratix_copilot_status') + 1);
    expect(names.indexOf('stratix_registry')).toBe(names.indexOf('stratix_usage_list') + 1);
  });

  it('没有显式排序位的工具排在有排序位的之后，仍按 name 码位序（兜底口径）', () => {
    const registry = buildToolRegistry([
      { ...stubTool('stratix_zzz_late') },
      { ...stubTool('stratix_aaa_late') },
      { ...stubTool('stratix_task_status'), order: 3 },
    ]);

    expect(registry.listTools().map((tool) => tool.name)).toEqual([
      'stratix_task_status',
      'stratix_aaa_late',
      'stratix_zzz_late',
    ]);
  });

  it('同名重复注册直接报错（工具名歧义必须当场暴露）', () => {
    const registry = createToolRegistry();
    registry.registerTool(stubTool('stratix_task_assign'));
    expect(() => registry.registerTool(stubTool('stratix_task_assign'))).toThrow(/重名/);
  });

  it('getTool 按名查找，未注册返回 undefined', () => {
    const registry = buildToolRegistry([stubTool('stratix_task_status')]);
    expect(registry.getTool('stratix_task_status')?.name).toBe('stratix_task_status');
    expect(registry.getTool('stratix_task_assign')).toBeUndefined();
  });
});

/**
 * 宿主端口 findCharacterRecord（mission_1796650494948_11 R2）：按 id 查在档角色
 * （store 里没有 ⇒ characters 表）。角色守门据此把「在档但被换出活跃副本」与「不存在」分开报。
 */
describe('createCoreMcpHost：resolveCharacter → findCharacterRecord（mission_1796650494948_11 R2）', () => {
  const record = createStore({
    characters: [{ id: 'ch_swp', name: '被换出的人', persona: '', level: 1, experience: 0, agentKind: 'kimi' }],
  }).getState().characters[0];

  it('给了 resolveCharacter ⇒ host.findCharacterRecord 存在且按 id 返回在档角色', () => {
    const host = createCoreMcpHost({
      dispatch: () => undefined,
      resolveCharacter: (characterId) => (characterId === 'ch_swp' ? record : undefined),
    });
    expect(host.findCharacterRecord).toBeDefined();
    expect(host.findCharacterRecord?.('ch_swp')).toBe(record);
    expect(host.findCharacterRecord?.('ch_ghost')).toBeUndefined();
  });

  it('没给 ⇒ 这个键不存在（守门行为逐字不变的依据）', () => {
    const host = createCoreMcpHost({ dispatch: () => undefined });
    expect('findCharacterRecord' in host).toBe(false);
    expect(host.findCharacterRecord).toBeUndefined();
  });
});

/**
 * 专用码 `character_not_in_active_instance` 已登记错误码目录（mission_1796650494948_11 · R2 抛出、R3 task_1796762516479_22 登记）。
 * 附录 A 的代码侧镜像 MCP_ERROR_CATALOG 在 src/stratix-gateway/mcp/envelope.ts（穷举目录）：
 * `McpErrorCode` 联合与目录同 PR 加上这一支 ⇒ 不带文案的 fail(code) 也取得到默认值，不会崩成 -32603。
 */
describe('错误码 character_not_in_active_instance · 目录登记（mission_1796650494948_11 R3）', () => {
  const HINT = '让界面切回该角色所在的副本，或重启服务（开机会从快照与库整份恢复名册）；不要换 id 重试';

  it('目录里有这一枚码，紧跟 unknown_character；目录项的 retryable / hint 与附录 A 逐字一致', () => {
    const codes = Object.keys(MCP_ERROR_CATALOG);
    expect(codes).toContain('character_not_in_active_instance');
    expect(codes.indexOf('character_not_in_active_instance')).toBe(codes.indexOf('unknown_character') + 1);
    expect(MCP_ERROR_CATALOG.character_not_in_active_instance).toEqual({
      message: '该角色在档，但不在当前活跃副本的世界态里',
      retryable: false,
      hint: HINT,
    });
  });

  it('不带文案的 fail(code) 得到完整四元组（取目录默认值，不崩成 -32603）', () => {
    const envelope = fail('character_not_in_active_instance');
    expect(envelope).toEqual({
      ok: false,
      error: {
        code: 'character_not_in_active_instance',
        message: '该角色在档，但不在当前活跃副本的世界态里',
        retryable: false,
        hint: HINT,
      },
    });
    // 目录默认值不带 details ⇒ 恰好四个键（没有 details 这个键）。
    expect(Object.keys(envelope.error).sort()).toEqual(['code', 'hint', 'message', 'retryable']);
  });

  it('守门抛出的是 McpToolError 本体（不再是子类）：信封 = 四元组 + details，两件工具都如实声明了这一枚码', () => {
    const error = characterNotInActiveInstanceError('ch_swp', 'wsp_uc_swapped', null);
    expect(error).toBeInstanceOf(McpToolError);
    expect(Object.getPrototypeOf(error)).toBe(McpToolError.prototype);
    expect(error.retryable).toBe(false);
    expect(error.toEnvelope()).toEqual({
      ok: false,
      error: {
        code: 'character_not_in_active_instance',
        message:
          '角色「ch_swp」在档，但不在当前活跃副本的世界态里（活跃副本：大厅；角色归属：wsp_uc_swapped）'
          + '—— 世界态跟着界面进入的副本走，有客户端切走了副本',
        retryable: false,
        hint: HINT,
        details: { character_id: 'ch_swp', character_instance: 'wsp_uc_swapped', active_instance: null },
      },
    });

    // 两件走角色守门的工具都如实声明了这一枚码。
    expect(taskAssignTool.errors).toContain('character_not_in_active_instance');
    expect(chatSendTool.errors).toContain('character_not_in_active_instance');
  });
});

/**
 * 新错误码 `task_scope_violation`（SAC A3 · 中央 scope guard）已登记错误码目录。
 * 附录 A 的代码侧镜像 MCP_ERROR_CATALOG 在 src/stratix-gateway/mcp/envelope.ts（穷举目录）：
 * `McpErrorCode` 联合与目录同 PR 加上这一支 ⇒ 不带文案的 fail(code) 也取得到默认值，不会崩成 -32603。
 */
describe('错误码 task_scope_violation · 目录登记（SAC A3）', () => {
  it('目录里有这一枚码，追加在末尾（internal_error 之后）；retryable=false（越界不是等一等就能过的）', () => {
    const codes = Object.keys(MCP_ERROR_CATALOG);
    expect(codes).toContain('task_scope_violation');
    expect(codes.indexOf('task_scope_violation')).toBe(codes.indexOf('internal_error') + 1);
    expect(codes.indexOf('task_scope_violation')).toBe(codes.length - 1);
    expect(MCP_ERROR_CATALOG.task_scope_violation.retryable).toBe(false);
  });

  it('不带文案的 fail(code) 得到完整四元组（取目录默认值，不崩成 -32603；没有 details 这个键）', () => {
    const envelope = fail('task_scope_violation');
    expect(envelope.ok).toBe(false);
    if (envelope.ok) throw new Error('不该走到这里');
    expect(envelope.error.code).toBe('task_scope_violation');
    expect(envelope.error.message.length).toBeGreaterThan(0);
    expect(envelope.error.hint.length).toBeGreaterThan(0);
    // 目录默认值不带 details ⇒ 恰好四个键（没有 details 这个键）。
    expect(Object.keys(envelope.error).sort()).toEqual(['code', 'hint', 'message', 'retryable']);
  });

  it('guard 抛出的就是这一枚码（McpToolError 本体，retryable=false）；它不是任何工具自己声明的错误码', () => {
    const error = taskScopeRejection(
      { kind: 'task', taskId: 'task_1', workerId: 'w', epoch: 1 },
      'stratix_task_assign',
      {},
    );
    expect(error).toBeInstanceOf(McpToolError);
    expect(error?.code).toBe(TASK_SCOPE_VIOLATION_CODE);
    expect(error?.retryable).toBe(false);
    expect(error?.toEnvelope().error.code).toBe('task_scope_violation');
    // 守门只在 server.ts 的 tools/call 入口做一次，工具内部不再各写一份。
    expect(DEFAULT_MCP_TOOLS.filter((tool) => tool.errors.includes(TASK_SCOPE_VIOLATION_CODE))).toEqual([]);
  });
});
