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

  it('工具面按清单位次返回（一百零三件，顺序固定）', () => {
    const registry = buildToolRegistry(DEFAULT_MCP_TOOLS);
    expect(registry.listTools().map((tool) => tool.name)).toEqual([
      'stratix_world_snapshot', // §2.1
      'stratix_driver_status',
      'stratix_driver_claim',
      'stratix_project_register', // 项目域（task_1797345040499_19：注册一个项目 = 纳管一个 git 检出）
      'stratix_project_list',
      'stratix_project_update',
      'stratix_project_archive',
      'stratix_task_assign', //    §2.2
      'stratix_task_status', //    §2.3
      'stratix_task_result',
      'stratix_task_list',
      'stratix_task_wait',
      'stratix_unmerged_deliveries', // §2.55（task_1797175679268_3：未并回交付只读清单，位次紧跟 task_wait）
      'stratix_task_events', //        §2.63（task_1797332795253_52：终态事件非阻塞清单，排序位 3.45 紧跟 unmerged_deliveries）
      'stratix_reconcile_report', //   §2.73（task_1797418339990_4：跨重启对账报告只读快照，排序位 3.46 紧跟 task_events）
      'stratix_queue_status', //       §2.75（task_1797849834803_21：派单泵排队可观测只读读口，排序位 3.47 紧跟 reconcile_report）
      'stratix_task_discard_delivery', // §2.62（task_1797304699299_13：交付废弃受控标记口，位次紧跟 unmerged_deliveries）
      'stratix_delivery_merge', //      §2.64（task_1797332795253_52：交付并回动作口，排序位 3.55 紧跟 discard）
      'stratix_task_cancel', //    §2.4
      'stratix_task_steer', //   §2.44（mission_1797008960193_18 S3：运行中追加指令）
      'stratix_task_approve', // §2.46（mission_1796679285548_11：批准待批准的执行计划）
      'stratix_task_reject', //  §2.47（mission_1796679285548_11：驳回待批准的执行计划）
      'stratix_task_ask_progress', // §2.77（mission_1798252243929_3：标准问进度动作 —— 位次紧跟 task 家族末位）
      'stratix_task_attach_link', // §2.79（task_1798285067365_129：交付外链回填 —— 排序位 4.4 与 ask_progress 同位，按 name 码位序兜底排后）
      'stratix_mission_create', // §2.5
      'stratix_mission_decompose', // §2.21（task_201_03：位次插在 create 与 status 之间）
      'stratix_mission_dualtrack', //   §2.56（task_1797187170991_66：方案双轨派生 —— 位次紧跟 decompose）
      'stratix_dualtrack_synthesize', // §2.57（task_1797187170991_66：合成记录落盘与审计 —— 位次紧跟 dualtrack）
      'stratix_mission_status', // §2.6
      'stratix_mission_update', // §2.59（mission_1797126419047_14 R2：批量改 priority / labels —— 位次紧跟 status）
      'stratix_mission_checkpoint', // §2.9（位次插在 mission 域内）
      'stratix_mission_confirm', //  §2.14（mission 域写面：放行待确认的编组任务）
      'stratix_mission_withdraw', // §2.71（mission_1797317009199_101：确认撤回 confirmed → pending —— 排序位 8.5 紧跟 confirm）
      'stratix_mission_cancel', //   §2.15（mission 域写面：撤掉没开工的编组任务）
      'stratix_mission_complete',
      'stratix_mission_reopen', // §2.72（task_1797384993509_29：受控重开 awaiting_review → running —— 排序位 9.15 紧跟 complete）
      'stratix_mission_halt', //  §2.45（mission_1796679285548_11：通用叫停 —— 任意非终态 → cancelled 留墓碑）
      'stratix_chat_send', //      §2.7
      'stratix_mission_ready',
      'stratix_copilot_status',
      'stratix_usage_list', //     §2.60（task_1797240372891_3：usage 域新开 —— token 用量台账聚合，位次插在 copilot_status 与 registry 之间）
      'stratix_registry', //      §2.8
      'stratix_session_list', //   §2.10（session 域新开）
      'stratix_session_get', //    §2.11
      'stratix_session_interrupt', // §2.12（session 域写面）
      'stratix_session_resume', //    §2.13（session 域写面：恢复续聊）
      'stratix_session_fork', //     §2.14（session 域写面：事件点分叉）
      'stratix_character_create', // §2.16（character 域新开：名册供给）
      'stratix_character_delete', // §2.17（character 域写面：名册清理）
      'stratix_character_edit', //   §2.18（character 域写面：名册维护 —— 改档）
      'stratix_context_get', //       §2.23（context 域新开：项目级上下文 —— 读全文）
      'stratix_context_append', //    §2.24（context 域写面：追加一行结论）
      'stratix_context_compact', //   §2.25（context 域写面：压缩替换，旧文归档）
      'stratix_dispatch_policy_get', // §2.26（dispatch_policy 域新开：调度策略 —— 读当前生效的策略）
      'stratix_dispatch_policy_set', // §2.27（dispatch_policy 域写面：预览 diff / 确认后落盘并记审计）
      'stratix_label_define', //       §2.28（SAC A0：label 域新开 —— 受控标签词表）
      'stratix_capability_get', //     §2.29（SAC A0：capability 域新开 —— 能力登记表读面）
      'stratix_worker_profile_set', //   §2.30（SAC A0：worker 域新开 —— 画像声明部分写面）
      'stratix_task_enqueue', //      §2.31（SAC A1 拉取式入队：放进待领池）
      'stratix_task_claim', //        §2.32（SAC A1 拉取式认领：原子认领）
      'stratix_task_heartbeat', //    §2.33（SAC A1 拉取式续租）
      'stratix_task_complete', //     §2.34（SAC B04 worker 协议：显式交付）
      'stratix_task_fail', //         §2.35（SAC B04 worker 协议：显式失败）
      'stratix_task_question', //     §2.36（SAC B04 worker 协议：提问）
      'stratix_review_submit', //     §2.37（SAC C08 评审裁决提交）
      'stratix_goal_get', //          §2.38（SAC E15 goal 爬山：只读快照）
      'stratix_goal_propose', //      §2.39（SAC E15 goal 爬山：只提案不采纳）
      'stratix_goal_advance', //      §2.40（SAC E15 goal 爬山：推进一轮）
      'stratix_program_create', //    §2.41（SAC W4 program 编组：建档）
      'stratix_program_get', //       §2.42（SAC W4 program 编组：只读快照 + 叶子列表）
      'stratix_program_advance', //   §2.43（SAC W4 program 编组：聚合推进一轮）
      'stratix_camera_enter_overview', // §2.48（mission_1796679285548_11：相机域新开 —— 进总览）
      'stratix_camera_exit_overview', //  §2.49（mission_1796679285548_11：退出总览回战场）
      'stratix_camera_center', //         §2.50（mission_1796679285548_11：镜头对到世界坐标）
      'stratix_camera_focus_unit', //     §2.51（mission_1796679285548_11：镜头对到某个单位）
      'stratix_vision_describe', //       §2.58（task_1797212020026_48：vision 域新开 —— 白名单内截图给视觉模型看）
      'stratix_eval_confirm', //           §2.61（自循环 needs_driver 副驾确认 —— eval 域新开，位次排在末尾）
      'stratix_release_deploy', //         §2.65（task_1797332795253_52：release 域新开 —— 发版动作口，排序位 33）
      'stratix_release_drift', //        §2.76（task_1797886721654_14：release 域只读面 —— 落后合并清单，排序位 33.5 紧跟发版动作口）
      'stratix_escalate_report', //        §2.66（task_1797332795253_52：escalate 域新开 —— 升级上报受控投递，排序位 34）
      'stratix_escalate_get', //           §2.2 governance（S3 T3 · task_1798470703170_16 组 8：升级读回，排序位 34.1）
      'stratix_escalate_wait', //          §2.2 governance（S3 T3 · task_1798470703170_16 组 8：升级等待，排序位 34.2）
      'stratix_team_create', //              §2.74（task_1797772802273_4：team 域新开 —— 一句话建队，排序位 36）
      'stratix_team_bootstrap', //            §2.78（task_1798260696683_40：一句话建队向导一键入口，排序位 36.5）
      'stratix_team_wizard', //                §2.80（task_1798423742012_33：一句话建队向导行业模板入口 —— 关键词选行业模板 + 定死 1+2+1 + 硬编码护栏 + 目标层 program，排序位 36.6）
      'stratix_mission', //                §2.81（task_1798433676158_24 · S2a 域工具化第一批：mission 域工具 —— action 分发到上列 mission 域逐动作工具，排序位 37）
      'stratix_task', //                  §2.82（task_1798433676158_24 · S2a：task 域工具 —— action 分发到上列 task 域逐动作工具，排序位 37.1）
      'stratix_pipeline', //              §2.83（task_1798433676158_24 · S2a：pipeline 域工具 —— action 分发到管线三件（PIPELINE_MCP_TOOLS，注册在 gateway 组合根），排序位 37.2）
      'stratix_goal', //                   §2.84（task_1798433676158_24 · S2a：goal 域工具 —— action 分发到 goal 三件，排序位 37.3）
      'stratix_session', //                §2.85（task_1798435694482_36 · S2b 域工具化第二批：session 域工具 —— action 分发到 session 五件，排序位 37.4）
      'stratix_driver', //                  §2.86（task_1798435694482_36 · S2b：driver 域工具 —— action 分发到 driver 两件，排序位 37.5）
      'stratix_delivery', //                §2.87（task_1798435694482_36 · S2b：delivery 域工具 —— action 分发到 stratix_delivery_merge / stratix_unmerged_deliveries，排序位 37.6）
      'stratix_release', //                  §2.88（task_1798435694482_36 · S2b：release 域工具 —— action 分发到 release 两件，排序位 37.7）
      'stratix_executor', //                 §2.89（task_1798435694482_36 · S2b：executor 域工具 —— action 分发到执行体上架两件 + stratix_capability_get，排序位 37.8）
      'stratix_dispatch', //                 §2.90（task_1798435694482_36 · S2b：dispatch 域工具 —— action 分发到 dispatch_policy 两件，排序位 37.9）
      'stratix_program', //                  §2.91（task_1798435694482_36 · S2b：program 域工具 —— action 分发到 program 三件，排序位 37.91，清单末位）
      'stratix_team', //                  §2.85（S2c：team 域工具，排序位 38）
      'stratix_context', //               §2.86（S2c：context 域工具，排序位 38.1）
      'stratix_field', //                 §2.87（S2c：field 域工具，排序位 38.2）
      'stratix_ledger', //                §2.88（S2c：ledger 域工具，排序位 38.3）
      'stratix_governance', //            §2.89（S2c：governance 域工具，排序位 38.4）
      'stratix_vision', //                §2.90（S2c：vision 域工具，排序位 38.5）
      'stratix_label', //                 §2.91（S2c：label 域工具，排序位 38.6，清单末位）
    ]);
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
    const expected = [
      '| 位次 | MCP 工具 | 域 | 动作 | 排序位 | 读写 |',
      '|---:|---|---|---|---:|---|',
      ...tools.map((tool, index) =>
        `| ${index + 1} | \`${tool.name}\` | ${tool.domain ?? '—'} | ${tool.verb ?? '—'} | ${tool.order ?? '—'} | ${tool.readOnly ? '只读' : '写'} |`
      ),
    ];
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
