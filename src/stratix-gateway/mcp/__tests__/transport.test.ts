/**
 * 文件职责：MCP 传输层的单测 —— HTTP 端点（POST /mcp）与 stdio 端点共享同一份 server。
 * 输入：真起一个 express 实例（随机端口）+ 一份 JSON-RPC 帧。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩传输 —— 这里要验的就是"帧进得来、帧出得去"；
 *   2. 不新增测试依赖（supertest 等）—— 用 node 自带的 http + fetch 足够。
 */

import express from 'express';
import type { AddressInfo } from 'net';
import type { Server } from 'http';
import { Readable } from 'stream';

import { createMcpServer } from '../server';
import { startStdioMcpServer } from '../transport/stdio';
import { createMcpHttpRouter } from '../transport/http';
import type { McpHost } from '../types';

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
  dispatchCommand: () => {
    throw new Error('测试里不该投递命令');
  },
};

describe('MCP 传输层', () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    const app = express();
    app.use('/mcp', createMcpHttpRouter(createMcpServer({ host })));
    server = await new Promise<Server>((resolve) => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}/mcp`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('POST /mcp 回 initialize 应答', async () => {
    const response = await fetch(baseUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      jsonrpc: string;
      id: number;
      result: { protocolVersion: string; serverInfo: { name: string } };
    };
    expect(body.jsonrpc).toBe('2.0');
    expect(body.id).toBe(1);
    expect(body.result.protocolVersion).toBe('2024-11-05');
    expect(body.result.serverInfo.name).toBe('stratix');
  });

  it('POST /mcp 的 tools/list 返回注册表里的工具（确定性顺序）', async () => {
    const response = await fetch(baseUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    });

    const body = (await response.json()) as { result: { tools: Array<{ name: string }> } };
    // 一百零三件工具，按清单位次（顺序写在工具自己的 order 字段里，与注册顺序无关；E15 追加三件 goal 工具、
    // W4 追加三件 program 工具、S3 追加一件 task_steer、mission_1796679285548_11 首批追加七件
    // —— 通用叫停 / 审批两件 / 相机四件；task_1797175679268_3 追加一件未并回交付只读清单；
    // task_1797188373044_1 追加两件方案双轨 —— 派生 / 合成记录落盘；S3 T3（task_1798470703170_16）
    // 再追加 escalate_get / escalate_wait 两件 —— 升级读回 / 等待，排序位 34.1 / 34.2）。
    expect(body.result.tools.map((tool) => tool.name)).toEqual([
      'stratix_world_snapshot',
      'stratix_driver_status',
      'stratix_driver_claim',
      'stratix_project_register', // task_1797345040499_19（项目域四件：register / list / update / archive）
      'stratix_project_list',
      'stratix_project_update',
      'stratix_project_archive',
      'stratix_task_assign',
      'stratix_task_status',
      'stratix_task_result',
      'stratix_task_list',
      'stratix_task_wait',
      'stratix_unmerged_deliveries', // task_1797175679268_3（位次紧跟 task_wait）
      'stratix_task_events', // task_1797332795253_52（位次 3.45，紧跟 unmerged_deliveries）
      'stratix_reconcile_report', // task_1797418339990_4（位次 3.46，紧跟 task_events）
      'stratix_queue_status', // task_1797849834803_21（位次 3.47，紧跟 reconcile_report）
      'stratix_task_discard_delivery', // task_1797304699299_13（位次 3.5）
      'stratix_delivery_merge', // task_1797332795253_52（位次 3.55，紧跟 discard_delivery）
      'stratix_task_cancel',
      'stratix_task_steer',
      'stratix_task_approve', // mission_1796679285548_11
      'stratix_task_reject', //  mission_1796679285548_11
      'stratix_task_ask_progress', // mission_1798252243929_3（标准问进度 —— 位次紧跟 task 家族末位）
      'stratix_task_attach_link', // task_1798285067365_129（M1-C 信封外链回填 —— 码位序恰在 ask_progress 之后）
      'stratix_mission_create',
      'stratix_mission_decompose',
      'stratix_mission_dualtrack', //      task_1797188373044_1（位次紧跟 decompose）
      'stratix_dualtrack_synthesize', //  task_1797188373044_1（位次紧跟 dualtrack）
      'stratix_mission_status',
      // 批量改编组任务的优先级与标签（mission_1797126419047_14 R2）。
      'stratix_mission_update',
      'stratix_mission_checkpoint',
      'stratix_mission_confirm',
      'stratix_mission_withdraw', // mission_1797317009199_101（确认撤回 confirmed → pending，位次 8.5 紧跟 confirm）
      'stratix_mission_cancel',
      'stratix_mission_complete',
      'stratix_mission_reopen', // task_1797384993509_29（受控重开 awaiting_review → running，位次 9.3 紧跟 complete）
      'stratix_mission_halt', // mission_1796679285548_11（通用叫停）
      'stratix_chat_send',
      'stratix_mission_ready',
      'stratix_copilot_status',
      'stratix_usage_list',
      'stratix_registry',
      'stratix_session_list',
      'stratix_session_get',
      'stratix_session_interrupt',
      'stratix_session_resume',
      'stratix_session_fork',
      'stratix_character_create',
      'stratix_character_delete',
      'stratix_character_edit',
      'stratix_context_get',
      'stratix_context_append',
      'stratix_context_compact',
      'stratix_dispatch_policy_get',
      'stratix_dispatch_policy_set',
      'stratix_label_define',
      'stratix_capability_get',
      'stratix_worker_profile_set',
      'stratix_task_enqueue',
      'stratix_task_claim',
      'stratix_task_heartbeat',
      'stratix_task_complete',
      'stratix_task_fail',
      'stratix_task_question',
      'stratix_review_submit',
      'stratix_goal_get', //     SAC E15：goal 爬山三件（29.94–29.96）
      'stratix_goal_propose',
      'stratix_goal_advance',
      'stratix_program_create', // SAC W4：program 编组三件（29.97–29.99）
      'stratix_program_get',
      'stratix_program_advance',
      'stratix_camera_enter_overview', // mission_1796679285548_11（相机四件）
      'stratix_camera_exit_overview',
      'stratix_camera_center',
      'stratix_camera_focus_unit',
      'stratix_vision_describe',
      'stratix_eval_confirm', // v1.61（自循环 needs_driver 副驾确认）
      'stratix_release_deploy', // task_1797332795253_52（v1.64 · release 域新开，排序位 33）
      'stratix_release_drift', // task_1797886721654_14（release 域只读面 —— 排序位 33.5 紧跟发版动作口）
      'stratix_escalate_report', // task_1797332795253_52（v1.64 · escalate 域新开，排序位 34）
      'stratix_escalate_get', // task_1798470703170_16（S3 T3 组 8：升级读回，排序位 34.1）
      'stratix_escalate_wait', // task_1798470703170_16（S3 T3 组 8：升级等待，排序位 34.2）
      'stratix_team_create', // task_1797772802273_4（team 域新开，排序位 36）
      'stratix_team_bootstrap', // task_1798260696683_40（team 域：排序位 36.5）
      'stratix_team_wizard', // task_1798423742012_33（team 域：行业模板入口，排序位 36.6）
      'stratix_mission', // task_1798433676158_24（S2a 域工具化第一批：mission 域工具，排序位 37）
      'stratix_task', // task_1798433676158_24（S2a：task 域工具，排序位 37.1）
      'stratix_pipeline', // task_1798433676158_24（S2a：pipeline 域工具，排序位 37.2）
      'stratix_goal', // task_1798433676158_24（S2a：goal 域工具，排序位 37.3）
      'stratix_session', // task_1798435694482_36（S2b：session 域工具，排序位 37.4）
      'stratix_driver', // task_1798435694482_36（S2b：driver 域工具，排序位 37.5）
      'stratix_delivery', // task_1798435694482_36（S2b：delivery 域工具，排序位 37.6）
      'stratix_release', // task_1798435694482_36（S2b：release 域工具，排序位 37.7）
      'stratix_executor', // task_1798435694482_36（S2b：executor 域工具，排序位 37.8）
      'stratix_dispatch', // task_1798435694482_36（S2b：dispatch 域工具，排序位 37.9）
      'stratix_program', // task_1798435694482_36（S2b：program 域工具，排序位 37.91，清单末位）
      'stratix_team', // task_1798436504035_39（S2c：team 域工具，排序位 38）
      'stratix_context', // S2c：context 域工具，排序位 38.1
      'stratix_field', // S2c：field 域工具，排序位 38.2
      'stratix_ledger', // S2c：ledger 域工具，排序位 38.3
      'stratix_governance', // S2c：governance 域工具，排序位 38.4
      'stratix_vision', // S2c：vision 域工具，排序位 38.5
      'stratix_label', // S2c：label 域工具，排序位 38.6，清单末位
    ]);
  });

  it('未知工具走 JSON-RPC error（参数级失败不进 isError 信封）', async () => {
    const response = await fetch(baseUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'stratix_not_exist', arguments: {} },
      }),
    });

    const body = (await response.json()) as { error: { code: number; message: string } };
    expect(body.error.code).toBe(-32602);
  });

  it('GET /mcp 回 405（第一期不提供 SSE 推送端点）', async () => {
    const response = await fetch(baseUrl);
    expect(response.status).toBe(405);
  });

  it('stdio 与 HTTP 共用同一份 server：同一帧，两种传输给出同一结果', async () => {
    const lines: string[] = [];
    const output = {
      write: (chunk: string): boolean => {
        lines.push(chunk);
        return true;
      },
    } as unknown as NodeJS.WritableStream;

    const stdioServer = createMcpServer({ host });
    const handle = startStdioMcpServer(stdioServer, {
      input: Readable.from([
        `${JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list' })}\n`,
      ]) as unknown as NodeJS.ReadableStream,
      output,
      error: { write: (): boolean => true } as unknown as NodeJS.WritableStream,
    });

    await new Promise((resolve) => setTimeout(resolve, 50));
    handle.close();

    const stdioBody = JSON.parse(lines.join('').trim()) as {
      result: { tools: Array<{ name: string }> };
    };
    const httpResponse = await fetch(baseUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list' }),
    });
    const httpBody = (await httpResponse.json()) as { result: { tools: Array<{ name: string }> } };

    expect(stdioBody.result.tools.map((tool) => tool.name)).toEqual(
      httpBody.result.tools.map((tool) => tool.name)
    );
  });
});
