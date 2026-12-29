/**
 * 文件职责：worker 协议三件工具（SAC B04）的验收 —— `stratix_task_complete` / `stratix_task_fail` /
 *   `stratix_task_question`：schema 与回执、拒绝面的码与 details、身份与 claim 同一把尺、结局口缺失、
 *   作用域令牌下 task_id 必须等于令牌绑定的任务、不开给副驾。
 * 输入：真 MCP server + 真工具 + 结局口替身（只记录入参、回固定的结局面）；持有校验本身的语义
 *   （非本人 / 非在办 / 非 pull / 票绑定的任务）在 app/__tests__/task-service.test.ts 与
 *   core/task/__tests__/worker-result.test.ts 里用真 task-service 验，这里只验协议层的映射。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 在这里重验一遍持有校验 —— 那是服务层的语义，协议层只验「码与 details 映射不撒谎」；
 *   2. 绕开 server 直接调 handler 冒充「入口」—— 作用域守门那条必须经 tools/call 入口。
 */

import {
  createMemoryTaskClaimCredentialStore,
  createTaskClaimCredentialService,
} from '../../../app/services/task-claim-credential';
import type { TaskDriverService } from '../../../app/services/task-driver';
import type {
  PullCompleteOutcome,
  PullCompleteRequest,
  PullFailOutcome,
  PullFailRequest,
  PullQuestionOutcome,
  PullQuestionRequest,
  PullTaskResultFailure,
} from '../../../app/services/task-service';
import { createStore } from '../../../core/store';
import { PULL_TASK_FAIL_REASON_CODES } from '../../../core/task';
import { ATLAS_COPILOT_MCP_TOOL_NAMES, createAtlasCopilotMcpServer } from '../copilot';
import { createCoreMcpHost } from '../context';
import { MCP_ERROR_CATALOG, type McpErrorPayload } from '../envelope';
import { buildToolRegistry } from '../registry';
import { createMcpServer, DEFAULT_MCP_TOOLS, JSON_RPC_ERRORS, type McpServer } from '../server';
import { TASK_SCOPE_VIOLATION_CODE } from '../scope-guard';
import { taskCompleteTool, taskFailTool, taskQuestionTool } from '../tools/pull';
import type { McpHost, ToolSpec } from '../types';

const TASK = 'task_1';
const WORKER = 'worker-a';
const TOOLS = [taskCompleteTool, taskFailTool, taskQuestionTool];

interface Ports {
  readonly complete: PullCompleteRequest[];
  readonly fail: PullFailRequest[];
  readonly question: PullQuestionRequest[];
  /** driver 授权被问过几次（带票时不该问）。 */
  readonly authorizeCalls: string[];
}

/**
 * 替身宿主：结局三口只记录入参并回调用方给的结局面。
 * 缺省 = driver 授权通过、结局口齐全；`withoutPorts` ⇒ 一结局口都不挂（stdio 等宿主）。
 */
function stubHost(options: {
  complete?: (request: PullCompleteRequest) => PullCompleteOutcome;
  fail?: (request: PullFailRequest) => PullFailOutcome;
  question?: (request: PullQuestionRequest) => PullQuestionOutcome;
  driverRejection?: string | null;
  withoutPorts?: boolean;
} = {}): { readonly host: McpHost; readonly ports: Ports } {
  const ports: Ports = { complete: [], fail: [], question: [], authorizeCalls: [] };
  const state = createStore({ activeInstanceId: 'project-a' }).getState();
  const drivers = {
    authorize: (_instanceId: string, driver: string) => {
      ports.authorizeCalls.push(driver);
      return options.driverRejection ?? null;
    },
  } as unknown as TaskDriverService;
  const host: McpHost = {
    getWorldState: () => state,
    dispatchCommand: () => undefined,
    defaultDriver: 'external:mcp',
    drivers,
    ...(options.withoutPorts
      ? {}
      : {
          completePullTask: (request: PullCompleteRequest) => {
            ports.complete.push(request);
            return (
              options.complete?.(request) ?? {
                ok: true,
                task_id: request.taskId,
                status: 'completed',
                stage: 'delivered',
                commit: request.commit ?? null,
                claim_epoch: 1,
                identity: 'driver-fallback',
              }
            );
          },
          failPullTask: (request: PullFailRequest) => {
            ports.fail.push(request);
            return (
              options.fail?.(request) ?? {
                ok: true,
                task_id: request.taskId,
                status: 'failed',
                reason_code: request.reasonCode,
                claim_epoch: 1,
                identity: 'driver-fallback',
              }
            );
          },
          askPullTaskQuestion: (request: PullQuestionRequest) => {
            ports.question.push(request);
            return (
              options.question?.(request) ?? {
                ok: true,
                task_id: request.taskId,
                status: 'running',
                stage: request.blocking ? 'needs_copilot' : 'implementing',
                blocking: request.blocking,
                claim_epoch: 1,
                identity: 'driver-fallback',
              }
            );
          },
        }),
  };
  return { host, ports };
}

function serverOf(host: McpHost, tools: readonly ToolSpec[] = TOOLS): McpServer {
  return createMcpServer({ host, registry: buildToolRegistry([...tools]) });
}

interface Envelope {
  readonly ok: boolean;
  readonly data?: Record<string, unknown>;
  readonly error?: McpErrorPayload;
}

let sequence = 0;

/** 经协议层入口发一次 tools/call，取回信封（失败信封 ⇒ isError）。 */
async function callTool(
  server: McpServer,
  name: string,
  args: Readonly<Record<string, unknown>>,
  authorization?: string,
): Promise<Envelope> {
  const frame = await server.handlePayload(
    { jsonrpc: '2.0', id: ++sequence, method: 'tools/call', params: { name, arguments: args } },
    authorization === undefined ? undefined : { authorization },
  );
  if (!frame || !('result' in frame)) throw new Error('期望 JSON-RPC 成功帧（工具失败走信封，不走协议层错误）');
  const result = frame.result as { structuredContent?: Envelope; isError?: boolean };
  const envelope = (result.structuredContent ?? {}) as Envelope;
  // 失败信封必须标 isError（客户端据此判成败）；成功信封不标。
  expect(result.isError === true).toBe(envelope.ok === false);
  return envelope;
}

async function failureOf(
  server: McpServer,
  name: string,
  args: Readonly<Record<string, unknown>>,
  authorization?: string,
): Promise<McpErrorPayload> {
  const envelope = await callTool(server, name, args, authorization);
  expect(envelope.ok).toBe(false);
  if (!envelope.error) throw new Error('期望失败信封带 error');
  return envelope.error;
}

const HELD = { workerId: WORKER };
const COMPLETE_ARGS = { taskId: TASK, summary: '登录页做完，42 条用例全过', commit: 'abc1234', ...HELD };
const FAIL_ARGS = { taskId: TASK, reasonCode: 'environment', detail: 'node 起不来', ...HELD };
const QUESTION_ARGS = { taskId: TASK, question: '用哪个分支？', blocking: true, assumption: '先feat-login', ...HELD };

// ============================================================================
// 契约面
// ============================================================================

describe('worker 协议：登记与 inputSchema（契约面）', () => {
  it('三件都在 B04 段末尾（位次 29.9 / 29.91 / 29.92，排在 heartbeat 之后、review_submit 之前；其后只有 C08 / E15 / W4、相机域、vision 域、eval 域、release 域两件、escalate 一件、team 域三件与 S2a 四域 + S2b 七域 + S2c 七域共十四件域工具的追加）；都是写工具、task 域', () => {
    const names = DEFAULT_MCP_TOOLS.map((tool) => tool.name);
    // mission_1796679285548_11 首批在清单末尾追加了相机四件（排序位 30–30.3），task_1797212020026_48 再追加 vision 一件（31），
    //   task_1797248612698_26 再追加 eval 确认一件（32），task_1797332795253_52 再追加编排原语四件
    //   （task_events 3.45 / delivery_merge 3.55 / release_deploy 33 / escalate_report 34）
    //   task_1797772802273_4 再追加 team 域一件（team_create 36）、task_1798260696683_40 再追加一件（team_bootstrap 36.5，清单末位）
    //   task_1798423742012_33 再追加 team 域一件（team_wizard 36.6，清单末位）
    //   task_1798433676158_24 再在清单末位追加 S2a 四域工具（stratix_mission / stratix_task / stratix_pipeline / stratix_goal，
    //   排序位 37 / 37.1 / 37.2 / 37.3）⇒ 收尾段再往后挪四位，段内相对次序不变；
    //   task_1798435694482_36 再在清单末位追加 S2b 七域工具（stratix_session / stratix_driver / stratix_delivery /
    //   stratix_release / stratix_executor / stratix_dispatch / stratix_program，排序位 37.4–37.91）⇒ 收尾段再往后挪七位；
    //   task_1798436504035_39 再追加 S2c 七域工具（38–38.6）⇒ 再后移七位（S2M 合并后清单末位共 14 件域工具）。
    //   task_1798470703170_16 再追加 escalate get/wait 两件（34.1/34.2，紧跟上报）⇒ 再后移两位
    //   （清单末位共 14 件域工具 + escalate 两件小工具）；B04 五件的段内相对次序不变：
    //   heartbeat → complete → fail → question → review_submit。
    expect(names.slice(-43)).toEqual([
      'stratix_task_heartbeat', //    §2.31：B04 段头
      'stratix_task_complete', //    §2.32（位次 29.9）
      'stratix_task_fail', //        §2.33（位次 29.91）
      'stratix_task_question', //    §2.34（位次 29.92）
      'stratix_review_submit', // §2.37（SAC C08）：排在提问之后，同为 worker 协议的收尾段（位次 29.93）
      'stratix_goal_get', //     §2.38–§2.40（SAC E15）：按排序位 29.94–29.96 追加在收尾段之后
      'stratix_goal_propose',
      'stratix_goal_advance',
      'stratix_program_create', // §2.41–§2.43（SAC W4）：按排序位 29.97–29.99 追加在 goal 段之后
      'stratix_program_get',
      'stratix_program_advance',
      'stratix_camera_enter_overview', // §2.48–§2.51（mission_1796679285548_11 首批：相机域四件，排序位 30–30.3）
      'stratix_camera_exit_overview',
      'stratix_camera_center',
      'stratix_camera_focus_unit',
      'stratix_vision_describe',
      'stratix_eval_confirm', // §2.61（v1.61）：排序位 32，追加在 vision 之后 —— 清单末位
      'stratix_release_deploy', // §2.65（v1.64）：排序位 33
      'stratix_release_drift', // §2.76（task_1797886721654_14）：排序位 33.5
      'stratix_escalate_report', // §2.66（v1.64）：排序位 34
      'stratix_escalate_get', //   §2.2 governance（S3 T3 · task_1798470703170_16 组 8）：排序位 34.1
      'stratix_escalate_wait', //  §2.2 governance（S3 T3 · task_1798470703170_16 组 8）：排序位 34.2
      'stratix_team_create', //     §2.74（task_1797772802273_4）：排序位 36
      'stratix_team_bootstrap', //   §2.78（task_1798260696683_40）：排序位 36.5
      'stratix_team_wizard', //     §2.80（task_1798423742012_33）：行业模板入口，排序位 36.6
      'stratix_mission', //          §2.81（task_1798433676158_24 · S2a）：mission 域工具，排序位 37
      'stratix_task', //            §2.82（task_1798433676158_24 · S2a）：task 域工具，排序位 37.1
      'stratix_pipeline', //        §2.83（task_1798433676158_24 · S2a）：pipeline 域工具，排序位 37.2
      'stratix_goal', //             §2.84（task_1798433676158_24 · S2a）：goal 域工具，排序位 37.3
      'stratix_session', //          §2.85（task_1798435694482_36 · S2b）：session 域工具，排序位 37.4
      'stratix_driver', //            §2.86（task_1798435694482_36 · S2b）：driver 域工具，排序位 37.5
      'stratix_delivery', //          §2.87（task_1798435694482_36 · S2b）：delivery 域工具，排序位 37.6
      'stratix_release', //            §2.88（task_1798435694482_36 · S2b）：release 域工具，排序位 37.7
      'stratix_executor', //           §2.89（task_1798435694482_36 · S2b）：executor 域工具，排序位 37.8
      'stratix_dispatch', //           §2.90（task_1798435694482_36 · S2b）：dispatch 域工具，排序位 37.9
      'stratix_program', //            §2.91（task_1798435694482_36 · S2b）：program 域工具，排序位 37.91，清单末位
      'stratix_team', //            §2.85（S2c）：team 域工具，排序位 38
      'stratix_context', //         §2.86（S2c）：context 域工具，排序位 38.1
      'stratix_field', //           §2.87（S2c）：field 域工具，排序位 38.2
      'stratix_ledger', //          §2.88（S2c）：ledger 域工具，排序位 38.3
      'stratix_governance', //      §2.89（S2c）：governance 域工具，排序位 38.4
      'stratix_vision', //          §2.90（S2c）：vision 域工具，排序位 38.5
      'stratix_label', //           §2.91（S2c）：label 域工具，排序位 38.6，清单末位
    ]);
    // 位次是 JS 数：29.10 就是 29.1（会排到 29.2 之前）⇒ 29.9 之后用 29.91 / 29.92。
    expect([taskCompleteTool.order, taskFailTool.order, taskQuestionTool.order]).toEqual([29.9, 29.91, 29.92]);
    for (const tool of TOOLS) {
      expect(tool.domain).toBe('task');
      expect(tool.readOnly).toBe(false);
      expect(tool.errors.length).toBeGreaterThan(0);
      // 声明的错误码都在附录 A 的代码侧目录里（悬空的码 = 客户端查不到元数据）。
      for (const code of tool.errors) expect(MCP_ERROR_CATALOG[code]).toBeDefined();
      // 四要素齐备。
      expect(tool.description).toContain('何时用：');
      expect(tool.description).toContain('何时不用：');
      expect(tool.description).toContain('边界：');
      expect(tool.description).toContain('错误：');
    }
    expect(taskCompleteTool.verb).toBe('complete');
    expect(taskFailTool.verb).toBe('fail');
    expect(taskQuestionTool.verb).toBe('question');
  });

  it('错误码目录：持有校验两码 + goal 三码 + program 三码 + 双轨码 + 扇出闸码按段序排在 internal_error 之前、task_scope_violation 仍是最后一个；retryable 如目录', () => {
    const codes = Object.keys(MCP_ERROR_CATALOG);
    const internalAt = codes.indexOf('internal_error');
    // 段序（envelope.ts 的目录序，合并后，含 SAC W1 扇出闸码与 W4 program 三码）：
    // B04 两码 → FIX5 wake 绑定码 → E15 goal 三码 → W4 program 三码 → 管线两码（task_1798220727984_47）
    // → 双轨码（v1.56）→ fanout_blocked → internal_error → task_scope_violation 收尾。
    expect(codes.indexOf('task_not_held')).toBe(internalAt - 13);
    expect(codes.indexOf('claim_epoch_mismatch')).toBe(internalAt - 12);
    expect(codes.indexOf('wake_receipt_mismatch')).toBe(internalAt - 11);
    expect(codes.slice(internalAt - 10, internalAt - 7)).toEqual([
      'goal_not_found',
      'goal_not_climbing',
      'goal_evidence_unreadable',
    ]);
    // program 三码（SAC W4）：紧跟 goal 段之后，离 internal_error 保持距离。
    expect(codes.slice(internalAt - 7, internalAt - 4)).toEqual([
      'program_not_found',
      'program_not_climbing',
      'program_evidence_unreadable',
    ]);
    // 管线两码（task_1798220727984_47）：排在 program 段之后、双轨码之前（同一段序先例，
    // 不贴 internal_error，也不顶「fanout_blocked 紧贴 internal_error」的既有契约）。
    expect(codes.slice(internalAt - 4, internalAt - 2)).toEqual([
      'pipeline_not_found',
      'pipeline_rejected',
    ]);
    // 双轨码（v1.56 · task_1797188373044_1）：排在 program 段之后、扇出闸码之前 ——
    // 新码**不贴着 internal_error 插**（那会把「扇出闸码紧贴 internal_error」这条既有段序顶歪）。
    expect(codes.indexOf('dualtrack_rejected')).toBe(internalAt - 2);
    expect(MCP_ERROR_CATALOG.dualtrack_rejected).toMatchObject({ retryable: false });
    // 写面调用方身份码（mission_1798519797778_147 · caller-guard）：插在 eval 段之后、
    //   持有校验段（task_not_held）之前 —— 距 internal_error -14，不顶既有各段的相对距离
    //   （fanout_blocked 仍紧贴 internal_error，task_scope_violation 仍收尾）。
    expect(codes.indexOf('write_caller_required')).toBe(internalAt - 14);
    expect(MCP_ERROR_CATALOG.write_caller_required).toMatchObject({ retryable: false });
    // hint 点名配置方式（弱模型 / 运维据此能自己配好）。
    expect(MCP_ERROR_CATALOG.write_caller_required.hint).toContain('STRATIX_MCP_CALLER');
    // 扇出闸码（SAC W1）紧贴 internal_error 之前，不可重试，details 点名五键。
    expect(codes.indexOf('fanout_blocked')).toBe(internalAt - 1);
    expect(MCP_ERROR_CATALOG.fanout_blocked).toMatchObject({ retryable: false });
    expect(MCP_ERROR_CATALOG.fanout_blocked.hint).toContain('details.limit');
    expect(codes.at(-1)).toBe('task_scope_violation');
    expect(MCP_ERROR_CATALOG.task_not_held).toMatchObject({ retryable: false });
    expect(MCP_ERROR_CATALOG.claim_epoch_mismatch).toMatchObject({ retryable: false });
    expect(MCP_ERROR_CATALOG.wake_receipt_mismatch).toMatchObject({ retryable: false });
    // hint 说的是下一步，且点名了 details 里机器要读的键。
    expect(MCP_ERROR_CATALOG.task_not_held.hint).toContain('details.reason');
    // 三件工具如实声明这两个新码。
    for (const tool of TOOLS) {
      expect(tool.errors).toEqual(expect.arrayContaining(['task_not_held', 'claim_epoch_mismatch', 'task_not_found']));
    }
  });

  it('complete：必填 = summary（task_id 带作用域令牌时可省）；commit 可给；不收未知字段；每个入参都有说明', () => {
    const schema = taskCompleteTool.inputSchema;
    expect(schema.type).toBe('object');
    expect(schema.additionalProperties).toBe(false);
    // task_id 不再必填：带作用域令牌时由协议层补上令牌绑定的那一条（能从上下文推导 ⇒ 不再必填）。
    expect([...(schema.required ?? [])].sort()).toEqual(['summary']);
    expect(Object.keys(schema.properties ?? {}).sort()).toEqual(
      ['claim_epoch', 'commit', 'driver', 'scope_token', 'summary', 'task_id', 'wake_ticket', 'worker_id']
    );
    for (const property of Object.values(schema.properties ?? {})) expect(property.description).toBeTruthy();
  });

  it('fail：必填 = reason_code / detail（task_id 带作用域令牌时可省）；原因枚举正好是 SPEC 点名的五个', () => {
    const schema = taskFailTool.inputSchema;
    expect(schema.type).toBe('object');
    expect(schema.additionalProperties).toBe(false);
    expect([...(schema.required ?? [])].sort()).toEqual(['detail', 'reason_code']);
    expect(Object.keys(schema.properties ?? {}).sort()).toEqual(
      ['claim_epoch', 'detail', 'driver', 'reason_code', 'scope_token', 'task_id', 'wake_ticket', 'worker_id']
    );
    expect(schema.properties?.reason_code?.enum).toEqual([...PULL_TASK_FAIL_REASON_CODES]);
    for (const property of Object.values(schema.properties ?? {})) expect(property.description).toBeTruthy();
  });

  it('question：必填 = question / blocking（task_id 带作用域令牌时可省；阻塞与否不设缺省）；assumption 可给', () => {
    const schema = taskQuestionTool.inputSchema;
    expect(schema.type).toBe('object');
    expect(schema.additionalProperties).toBe(false);
    expect([...(schema.required ?? [])].sort()).toEqual(['blocking', 'question']);
    expect(Object.keys(schema.properties ?? {}).sort()).toEqual(
      ['assumption', 'blocking', 'claim_epoch', 'driver', 'escalate_id', 'question', 'scope_token', 'task_id', 'wake_ticket', 'worker_id']
    );
    expect(schema.properties?.blocking?.type).toBe('boolean');
    // 阻塞与否没有缺省值：缺省会把阻塞问题悄悄变成非阻塞，人就永远看不到它。
    expect(schema.properties?.blocking).not.toHaveProperty('default');
    for (const property of Object.values(schema.properties ?? {})) expect(property.description).toBeTruthy();
  });
});

// ============================================================================
// 回执
// ============================================================================

describe('stratix_task_complete：交付回执', () => {
  it('回执 = 任务 / 相位 completed / 阶段 delivered / 提交号 / claim_epoch / 身份 + 查法；端口收到的是归一后的入参', async () => {
    const { host, ports } = stubHost();
    const envelope = await callTool(serverOf(host), 'stratix_task_complete', COMPLETE_ARGS);
    expect(envelope).toEqual({
      ok: true,
      data: {
        // 回执字段名不变（仍是下划线口径的 task_id）—— 回执不在本次改名面里。
        task_id: TASK,
        status: 'completed',
        stage: 'delivered',
        commit: 'abc1234',
        claim_epoch: 1,
        identity: 'driver-fallback',
        // 「下一跳」的入参按对外方言给（照抄就能调通）：args 里是驼峰键。
        result: { tool: 'stratix_task_result', args: { taskId: TASK } },
      },
    });
    expect(ports.complete).toEqual([{ taskId: TASK, summary: '登录页做完，42 条用例全过', commit: 'abc1234', workerId: WORKER }]);
    // 没有票 ⇒ 鉴权退回 driver 授权（与 claim 同一把尺）。
    expect(ports.authorizeCalls).toEqual(['external:mcp']);
  });

  it('没给 commit ⇒ 回执不带 commit（不编造）；空白的 commit 当没给', async () => {
    const { host, ports } = stubHost();
    const envelope = await callTool(serverOf(host), 'stratix_task_complete', {
      taskId: TASK, summary: '做完了', commit: '   ', ...HELD,
    });
    // compact 投影：null 字段整键丢掉 ⇒ 没编造提交号就是「回执里没有 commit 这个键」。
    expect(envelope.data).not.toHaveProperty('commit');
    expect(ports.complete[0]).not.toHaveProperty('commit');
  });

  it('带票 ⇒ 身份来自票，不问 driver；回执原样带回端口给的 identity', async () => {
    const { host, ports } = stubHost({
      complete: (request) => ({
        // 结局口的结局面是 **app/services 的契约**（字段名不变，仍是 task_id）—— 不随 MCP 入参方言改。
        ok: true, task_id: request.taskId, status: 'completed', stage: 'delivered', commit: null,
        claim_epoch: 3, identity: 'wake_ticket',
      }),
    });
    const envelope = await callTool(serverOf(host), 'stratix_task_complete', {
      taskId: TASK, summary: '做完了', wakeTicket: 'secret-1',
    });
    // compact 投影：null 字段整键丢掉（没编造提交号 ⇒ 回执里没有 commit 这个键）。
    expect(envelope.data).not.toHaveProperty('commit');
    expect(envelope.data).toMatchObject({ claim_epoch: 3, identity: 'wake_ticket' });
    expect(ports.complete[0]).toEqual({ taskId: TASK, summary: '做完了', wakeTicket: 'secret-1' });
    expect(ports.authorizeCalls).toEqual([]);
  });
});

describe('stratix_task_fail：失败回执', () => {
  it('回执 = 任务 / 相位 failed / 原因码 / claim_epoch / 身份 + 查法', async () => {
    const { host, ports } = stubHost();
    const envelope = await callTool(serverOf(host), 'stratix_task_fail', FAIL_ARGS);
    expect(envelope).toEqual({
      ok: true,
      data: {
        task_id: TASK,
        status: 'failed',
        reason_code: 'environment',
        claim_epoch: 1,
        identity: 'driver-fallback',
        // 结构化失败档案（S3 T3 · task_1798470703170_16 组 11）：谁 / 哪个原因码 / 原话 / 时刻。
        failure: { by: WORKER, code: 'environment', reason: 'node 起不来', at: expect.any(Number) },
        // 「下一跳」的入参按对外方言给（照抄就能调通）：args 里是驼峰键。
        status_check: { tool: 'stratix_task_status', args: { taskId: TASK } },
      },
    });
    expect(ports.fail).toEqual([
      { taskId: TASK, reasonCode: 'environment', detail: 'node 起不来', workerId: WORKER },
    ]);
  });

  it('原因码不在枚举里 ⇒ invalid_arguments（不落到别的码），结局口零调用', async () => {
    const { host, ports } = stubHost();
    const error = await failureOf(serverOf(host), 'stratix_task_fail', { ...FAIL_ARGS, reasonCode: 'gave_up' });
    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('spec_unclear');
    expect(ports.fail).toEqual([]);
  });
});

describe('stratix_task_question：提问回执', () => {
  it('阻塞：回执说清进了「需要你」（task_question）、任务仍在办、阶段 needs_copilot、记的事件名', async () => {
    const { host, ports } = stubHost();
    const envelope = await callTool(serverOf(host), 'stratix_task_question', QUESTION_ARGS);
    expect(envelope).toEqual({
      ok: true,
      data: {
        task_id: TASK,
        status: 'running',
        stage: 'needs_copilot',
        blocking: true,
        claim_epoch: 1,
        identity: 'driver-fallback',
        event: 'task.question_asked',
        needs_you: 'task_question',
        next: expect.stringContaining('stratix_task_complete'),
      },
    });
    expect(ports.question).toEqual([
      { taskId: TASK, question: '用哪个分支？', blocking: true, assumption: '先feat-login', workerId: WORKER },
    ]);
  });

  it('非阻塞：回执不带 needs_you，提醒回合结束前必须显式报结局；任务相位不动', async () => {
    const { host, ports } = stubHost();
    const envelope = await callTool(serverOf(host), 'stratix_task_question', {
      taskId: TASK, question: '日志放哪？', blocking: false, ...HELD,
    });
    expect(envelope.data).toMatchObject({ status: 'running', stage: 'implementing', blocking: false, event: 'task.question_asked' });
    expect(envelope.data).not.toHaveProperty('needs_you');
    expect(envelope.data?.next).toContain('不算交付');
    expect(ports.question[0]).not.toHaveProperty('assumption');
  });

  it('blocking 缺失 / 不是布尔 ⇒ invalid_arguments（不猜缺省），结局口零调用', async () => {
    const { host, ports } = stubHost();
    for (const blocking of [undefined, 'true', 1, null]) {
      const error = await failureOf(serverOf(host), 'stratix_task_question', {
        taskId: TASK, question: '用哪个分支？', blocking, ...HELD,
      });
      expect(error.code).toBe('invalid_arguments');
    }
    expect(ports.question).toEqual([]);
  });
});

// ============================================================================
// 拒绝面：服务层的失败面 ⇒ 码与 details 不撒谎
// ============================================================================

describe('worker 协议：拒绝面的映射（三件同一张表）', () => {
  const cases: ReadonlyArray<{
    readonly name: string;
    readonly failure: PullTaskResultFailure;
    readonly code: string;
    readonly details?: Record<string, unknown>;
  }> = [
    { name: '任务不存在', failure: { ok: false, code: 'task_not_found', message: '任务 task_x 不存在', status: null }, code: 'task_not_found' },
    {
      name: '非本人任务',
      failure: { ok: false, code: 'task_not_held', reason: 'other_worker', message: '不在调用方名下', status: 'running' },
      code: 'task_not_held',
      details: { task_id: TASK, reason: 'other_worker', status: 'running' },
    },
    {
      name: '非在办',
      failure: { ok: false, code: 'task_not_held', reason: 'not_running', message: '已收尾', status: 'completed' },
      code: 'task_not_held',
      details: { task_id: TASK, reason: 'not_running', status: 'completed' },
    },
    {
      name: '非 pull 任务',
      failure: { ok: false, code: 'task_not_held', reason: 'not_pull', message: '不是拉取式任务', status: 'running' },
      code: 'task_not_held',
      details: { task_id: TASK, reason: 'not_pull', status: 'running' },
    },
    {
      name: '租约过期（epoch 已递增）',
      failure: { ok: false, code: 'claim_epoch_mismatch', message: '租约已过期', status: 'running' },
      code: 'claim_epoch_mismatch',
      details: { task_id: TASK, status: 'running' },
    },
    {
      name: '票换来的不是这条任务',
      failure: { ok: false, code: 'wake_ticket_invalid', message: '唤醒票已换成任务 task_y', status: null },
      code: 'wake_ticket_invalid',
    },
  ];

  for (const tool of [
    { name: 'stratix_task_complete', args: COMPLETE_ARGS, port: 'complete' as const },
    { name: 'stratix_task_fail', args: FAIL_ARGS, port: 'fail' as const },
    { name: 'stratix_task_question', args: QUESTION_ARGS, port: 'question' as const },
  ]) {
    it.each(cases)(`${tool.name}：$name ⇒ $code（不可重试）`, async ({ failure, code, details }) => {
      const { host, ports } = stubHost({ [tool.port]: () => failure } as never);
      const error = await failureOf(serverOf(host), tool.name, tool.args);
      expect(error.code).toBe(code);
      expect(error.retryable).toBe(false);
      expect(error.message).toBe(failure.message);
      if (details === undefined) expect(error).not.toHaveProperty('details');
      else expect(error.details).toEqual(details);
      expect(ports[tool.port]).toHaveLength(1);
    });
  }

  it('服务层说身份不全（invalid_request）⇒ invalid_arguments', async () => {
    const { host } = stubHost({
      complete: () => ({ ok: false, code: 'invalid_request', message: '报结局需要唤醒票（wake_ticket）或 worker_id', status: null }),
    });
    const error = await failureOf(serverOf(host), 'stratix_task_complete', COMPLETE_ARGS);
    expect(error.code).toBe('invalid_arguments');
  });
});

// ============================================================================
// 身份：与 claim 同一把尺
// ============================================================================

describe('worker 协议：身份与 claim 同一把尺', () => {
  it('既没有票也没有 worker_id ⇒ invalid_arguments，不碰结局口', async () => {
    const { host, ports } = stubHost();
    for (const [name, args] of [
      ['stratix_task_complete', { taskId: TASK, summary: '做完了' }],
      ['stratix_task_fail', { taskId: TASK, reasonCode: 'other', detail: '不干了' }],
      ['stratix_task_question', { taskId: TASK, question: '问一下', blocking: false }],
    ] as const) {
      const error = await failureOf(serverOf(host), name, args);
      expect(error.code).toBe('invalid_arguments');
      // 错误文案里的键名按对外方言说（调用方拼的是驼峰键）。
      expect(error.message).toContain('wakeTicket');
    }
    expect([ports.complete, ports.fail, ports.question]).toEqual([[], [], []]);
  });

  it('没有票、driver 不是活跃驱动者 ⇒ driver_not_active，不碰结局口', async () => {
    const { host, ports } = stubHost({ driverRejection: 'driver 不是本项目活跃驱动者' });
    const error = await failureOf(serverOf(host), 'stratix_task_complete', COMPLETE_ARGS);
    expect(error.code).toBe('driver_not_active');
    expect(ports.complete).toEqual([]);
  });

  it('带票时不问 driver（哪怕 driver 没接管）', async () => {
    const { host, ports } = stubHost({ driverRejection: 'driver 不是本项目活跃驱动者' });
    const envelope = await callTool(serverOf(host), 'stratix_task_fail', { ...FAIL_ARGS, workerId: undefined, wakeTicket: 'secret-1' });
    expect(envelope.ok).toBe(true);
    expect(ports.authorizeCalls).toEqual([]);
  });

  it('入参守门：summary / question 空白或超长、commit 带空白 ⇒ invalid_arguments，不碰结局口', async () => {
    const { host, ports } = stubHost();
    const server = serverOf(host);
    const long = '字'.repeat(2_001);
    for (const [name, args] of [
      ['stratix_task_complete', { ...COMPLETE_ARGS, summary: '  ' }],
      ['stratix_task_complete', { ...COMPLETE_ARGS, summary: long }],
      ['stratix_task_complete', { ...COMPLETE_ARGS, commit: 'abc 123' }],
      ['stratix_task_fail', { ...FAIL_ARGS, detail: ' ' }],
      ['stratix_task_question', { ...QUESTION_ARGS, question: long }],
      ['stratix_task_question', { ...QUESTION_ARGS, assumption: long }],
    ] as const) {
      const error = await failureOf(server, name, args);
      expect(error.code).toBe('invalid_arguments');
    }
    expect([ports.complete, ports.fail, ports.question]).toEqual([[], [], []]);
  });

  it('claim_epoch（可选的 fencing 入参，三件同款）：给了 ⇒ 原样交给结局口；不给 ⇒ 请求里没有这个键', async () => {
    const { host, ports } = stubHost();
    const server = serverOf(host);
    await callTool(server, 'stratix_task_complete', { ...COMPLETE_ARGS, claimEpoch: 3 });
    await callTool(server, 'stratix_task_fail', { ...FAIL_ARGS, claimEpoch: 3, workerId: undefined, wakeTicket: 'secret-1' });
    await callTool(server, 'stratix_task_question', { ...QUESTION_ARGS, claimEpoch: 3 });
    expect(ports.complete[0]).toMatchObject({ taskId: TASK, workerId: WORKER, claimEpoch: 3 });
    expect(ports.fail[0]).toMatchObject({ taskId: TASK, wakeTicket: 'secret-1', claimEpoch: 3 });
    expect(ports.question[0]).toMatchObject({ taskId: TASK, workerId: WORKER, claimEpoch: 3 });
    await callTool(server, 'stratix_task_complete', COMPLETE_ARGS);
    expect(ports.complete[1]).not.toHaveProperty('claimEpoch');
  });

  it('claim_epoch 不是正整数（0 / 负数 / 小数 / 字符串 / 布尔 / null / 超出安全整数）⇒ invalid_arguments，不碰结局口', async () => {
    const { host, ports } = stubHost();
    const server = serverOf(host);
    for (const claimEpoch of [0, -1, 1.5, '3', true, null, Number.MAX_SAFE_INTEGER + 1]) {
      const error = await failureOf(server, 'stratix_task_complete', { ...COMPLETE_ARGS, claimEpoch });
      expect(error.code).toBe('invalid_arguments');
      expect(error.message).toContain('claimEpoch');
    }
    expect([ports.complete, ports.fail, ports.question]).toEqual([[], [], []]);
    // schema 上也写明是 ≥ 1 的整数（客户端在发请求前就能拦）。
    for (const tool of TOOLS) expect(tool.inputSchema.properties?.claim_epoch).toMatchObject({ type: 'integer', minimum: 1 });
  });
});

// ============================================================================
// 执行环缺件
// ============================================================================

describe('worker 协议：结局口未接入本进程 ⇒ internal_error（不谎报收了）', () => {
  it('三件都如实报 internal_error，hint 说清需要哪种宿主', async () => {
    const { host } = stubHost({ withoutPorts: true });
    const server = serverOf(host);
    for (const [name, args] of [
      ['stratix_task_complete', COMPLETE_ARGS],
      ['stratix_task_fail', FAIL_ARGS],
      ['stratix_task_question', QUESTION_ARGS],
    ] as const) {
      const error = await failureOf(server, name, args);
      expect(error.code).toBe('internal_error');
      expect(error.hint).toContain('结局口');
    }
  });

  it('createCoreMcpHost：给了结局口才挂这些键（与 claimPullTask 同款）', () => {
    const store = createStore({ activeInstanceId: 'project-a' });
    const bare = createCoreMcpHost({ store, dispatch: () => undefined });
    for (const key of ['completePullTask', 'failPullTask', 'askPullTaskQuestion']) {
      expect(key in bare).toBe(false);
    }
    const noop = (() => ({ ok: true, task_id: TASK, status: 'failed', reason: 'other', claim_epoch: 1, identity: 'driver-fallback' })) as never;
    const wired = createCoreMcpHost({
      store,
      dispatch: () => undefined,
      completePullTask: noop,
      failPullTask: noop,
      askPullTaskQuestion: noop,
    });
    expect(wired.completePullTask).toBe(noop);
    expect(wired.failPullTask).toBe(noop);
    expect(wired.askPullTaskQuestion).toBe(noop);
  });
});

// ============================================================================
// 作用域令牌（SAC A3 的中央 scope guard 套在 B04 的真实工具上）
// ============================================================================

describe('worker 协议：带作用域令牌时 task_id 必须等于令牌绑定的任务', () => {
  const NOW = Date.UTC(2026, 11, 9, 9, 0, 0);
  const OTHER_TASK = 'task_2';

  function tokenRig() {
    const { host, ports } = stubHost();
    const credentials = createTaskClaimCredentialService({
      store: createMemoryTaskClaimCredentialStore(),
      now: () => NOW,
    });
    const token = credentials.issueTaskClaimCredential({ taskId: TASK, workerId: WORKER, epoch: 1, ttlMs: 60_000 }).token;
    const server = serverOf({ ...host, taskClaimCredentials: credentials });
    return { server, ports, bearer: `Bearer ${token}` };
  }

  it('令牌绑定 TASK：给别的任务报结局 ⇒ task_scope_violation，结局口零执行', async () => {
    const { server, ports, bearer } = tokenRig();
    for (const [name, args] of [
      ['stratix_task_complete', { ...COMPLETE_ARGS, taskId: OTHER_TASK }],
      ['stratix_task_fail', { ...FAIL_ARGS, taskId: OTHER_TASK }],
      ['stratix_task_question', { ...QUESTION_ARGS, taskId: OTHER_TASK }],
    ] as const) {
      const error = await failureOf(server, name, args, bearer);
      expect(error.code).toBe(TASK_SCOPE_VIOLATION_CODE);
      expect(error.message).toContain(OTHER_TASK);
    }
    expect([ports.complete, ports.fail, ports.question]).toEqual([[], [], []]);
  });

  it('令牌绑定 TASK：没带 taskId ⇒ 协议层补上令牌绑定的那条（放行）；带别的任务 ⇒ 拒', async () => {
    const { server, ports, bearer } = tokenRig();
    // 必填最小化：任务键能从上下文推导（令牌绑定了是哪一条）⇒ 协议层先补上，再守门。
    const filled = await callTool(server, 'stratix_task_complete', { summary: '做完了', ...HELD }, bearer);
    expect(filled.ok).toBe(true);
    expect(ports.complete[0]).toMatchObject({ taskId: TASK });
    // 显式指向别的任务 ⇒ 与令牌绑定的那条不符 ⇒ 拒，结局口零执行。
    const aliased = await failureOf(server, 'stratix_task_complete', { ...COMPLETE_ARGS, taskId: OTHER_TASK }, bearer);
    expect(aliased.code).toBe(TASK_SCOPE_VIOLATION_CODE);
    expect(ports.complete).toHaveLength(1);
  });

  it('令牌绑定 TASK：对它自己报结局 ⇒ 守门放行，到真实的结局口', async () => {
    const { server, ports, bearer } = tokenRig();
    const envelope = await callTool(server, 'stratix_task_complete', COMPLETE_ARGS, bearer);
    expect(envelope.ok).toBe(true);
    // 入参没带 claim_epoch ⇒ 守门放行后补上令牌绑定的 epoch（SAC FIX2 · F-04）。
    expect(ports.complete).toEqual([
      { taskId: TASK, summary: '登录页做完，42 条用例全过', commit: 'abc1234', workerId: WORKER, claimEpoch: 1 },
    ]);
  });

  // SAC FIX2 · F-04：fencing 必选 —— 令牌绑定的 epoch 是结局三件的缺省 claim_epoch。
  it('F-04：带作用域令牌调结局三件、没带 claim_epoch ⇒ 以令牌的 epoch 补入（三件同款）', async () => {
    const scoped = stubHost();
    const credentials = createTaskClaimCredentialService({
      store: createMemoryTaskClaimCredentialStore(),
      now: () => NOW,
    });
    const token = credentials.issueTaskClaimCredential({ taskId: TASK, workerId: WORKER, epoch: 7, ttlMs: 60_000 }).token;
    const server = serverOf({ ...scoped.host, taskClaimCredentials: credentials });
    const bearer = `Bearer ${token}`;
    expect((await callTool(server, 'stratix_task_complete', COMPLETE_ARGS, bearer)).ok).toBe(true);
    expect((await callTool(server, 'stratix_task_fail', FAIL_ARGS, bearer)).ok).toBe(true);
    expect((await callTool(server, 'stratix_task_question', QUESTION_ARGS, bearer)).ok).toBe(true);
    expect(scoped.ports.complete[0]).toMatchObject({ taskId: TASK, claimEpoch: 7 });
    expect(scoped.ports.fail[0]).toMatchObject({ taskId: TASK, claimEpoch: 7 });
    expect(scoped.ports.question[0]).toMatchObject({ taskId: TASK, claimEpoch: 7 });
    // 带票的调用同样补（票与令牌 epoch 由服务层的持有校验比对，这里只验入参被补上）。
    expect((await callTool(server, 'stratix_task_fail', { ...FAIL_ARGS, wakeTicket: 'ticket-1' }, bearer)).ok).toBe(true);
    expect(scoped.ports.fail[1]).toMatchObject({ taskId: TASK, wakeTicket: 'ticket-1', claimEpoch: 7 });
  });

  it('F-04：入参自己带了 claim_epoch ⇒ 原样交出（不被令牌的 epoch 改写）；legacy 调用与别的工具 ⇒ 不注入', async () => {
    const { host, ports } = stubHost();
    const credentials = createTaskClaimCredentialService({
      store: createMemoryTaskClaimCredentialStore(),
      now: () => NOW,
    });
    const token = credentials.issueTaskClaimCredential({ taskId: TASK, workerId: WORKER, epoch: 7, ttlMs: 60_000 }).token;
    const server = serverOf({ ...host, taskClaimCredentials: credentials });

    // 带了（哪怕与令牌的 epoch 不同）⇒ 原样交给结局口，对不对由持有校验判。
    expect((await callTool(server, 'stratix_task_complete', { ...COMPLETE_ARGS, claimEpoch: 3 }, `Bearer ${token}`)).ok).toBe(true);
    expect(ports.complete[0]).toMatchObject({ taskId: TASK, claimEpoch: 3 });
    // legacy（没带令牌）⇒ 不注入：请求里没有这个键（与此前逐字一致）。
    expect((await callTool(server, 'stratix_task_fail', FAIL_ARGS)).ok).toBe(true);
    expect('claimEpoch' in ports.fail[0]).toBe(false);
    // 令牌过期（校验不过）⇒ 拒在守门，handler 零执行 —— 不会「先注入再放行」。
    // 签发时表停在 NOW（令牌活 60 秒），校验前把表拨过有效期 —— 签发与校验共用同一只可拨的钟。
    const deadClock = { now: NOW };
    const expiredRig = createTaskClaimCredentialService({
      store: createMemoryTaskClaimCredentialStore(),
      now: () => deadClock.now,
    });
    const dead = expiredRig.issueTaskClaimCredential({ taskId: TASK, workerId: WORKER, epoch: 7, ttlMs: 60_000 }).token;
    deadClock.now = NOW + 61_000;
    const deadServer = serverOf({ ...host, taskClaimCredentials: expiredRig });
    expect((await failureOf(deadServer, 'stratix_task_complete', COMPLETE_ARGS, `Bearer ${dead}`)).code).toBe(
      TASK_SCOPE_VIOLATION_CODE,
    );
    expect(ports.complete).toHaveLength(1);
  });
});

// ============================================================================
// 副驾白名单
// ============================================================================

describe('副驾白名单：结局三件是 worker 用的，不给副驾', () => {
  it('三件都不在副驾白名单里', () => {
    for (const name of ['stratix_task_complete', 'stratix_task_fail', 'stratix_task_question']) {
      expect(ATLAS_COPILOT_MCP_TOOL_NAMES).not.toContain(name);
    }
  });

  it('副驾端点：tools/list 没有这三件；调它们 = 协议级「未知工具」；结局口零调用', async () => {
    const { host, ports } = stubHost();
    const copilot = createAtlasCopilotMcpServer(host);

    const listed = await copilot.handlePayload({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const names = (
      (listed as { result: { tools: Array<{ name: string }> } }).result.tools ?? []
    ).map((tool) => tool.name);
    for (const name of ['stratix_task_complete', 'stratix_task_fail', 'stratix_task_question']) {
      expect(names).not.toContain(name);
    }

    for (const [name, args] of [
      ['stratix_task_complete', COMPLETE_ARGS],
      ['stratix_task_fail', FAIL_ARGS],
      ['stratix_task_question', QUESTION_ARGS],
    ] as const) {
      const denied = await copilot.handlePayload({
        jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args },
      });
      expect([name, denied && 'error' in denied ? denied.error.code : null]).toEqual([
        name,
        JSON_RPC_ERRORS.invalidParams,
      ]);
    }
    expect([ports.complete, ports.fail, ports.question]).toEqual([[], [], []]);
  });
});
