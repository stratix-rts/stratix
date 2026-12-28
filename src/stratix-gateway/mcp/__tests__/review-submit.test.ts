/**
 * 文件职责：`stratix_review_submit`（SAC C08）的验收 —— schema 与回执、裁决结构的 invalid_arguments、
 *   失败面的码与 details 映射（task_not_found / task_not_held / claim_epoch_mismatch / not_review_task）、
 *   身份两路（自报 worker_id 的 driver 授权回落 / scope_token；**没有 wake_ticket** —— 评审服务收不了票）、
 *   评审口缺失 internal_error、不开给副驾。
 * 输入：真 MCP server + 真工具 + 评审口替身（只记录入参、回调用方给的结果面）；持有校验本身的语义在
 *   app/__tests__/review-service.test.ts 与 core/task/__tests__ 里用真服务验，这里只验协议层的映射。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 在这里重验一遍持有校验 / 裁决结构校验 —— 那是服务层与 core/review 的语义，协议层只验「码与 details 映射不撒谎」；
 *   2. 绕开 server 直接调 handler 冒充「入口」—— schema 门与作用域守门必须经 tools/call 入口。
 */

import { createMemoryTaskClaimCredentialStore, createTaskClaimCredentialService } from '../../../app/services/task-claim-credential';
import type { TaskDriverService } from '../../../app/services/task-driver';
import type { ReviewService, ReviewSubmitOutcome, ReviewSubmitRequest } from '../../../app/services/review-service';
import { createStore } from '../../../core/store';
import { ATLAS_COPILOT_MCP_TOOL_NAMES } from '../copilot';
import { MCP_ERROR_CATALOG, type McpErrorPayload } from '../envelope';
import { buildToolRegistry } from '../registry';
import { createMcpServer, DEFAULT_MCP_TOOLS, type McpServer } from '../server';
import { reviewSubmitTool } from '../tools/pull';
import type { McpHost, ToolSpec } from '../types';

const TASK = 'task_review_1';
const WORKER = 'worker-r';

/** 评审口替身：只记录入参并回调用方给的结果面（缺省 = 收下并回显裁决）。 */
function stubReviewService(
  options: { outcome?: ReviewSubmitOutcome } = {},
): ReviewService & { readonly submits: ReviewSubmitRequest[] } {
  const submits: ReviewSubmitRequest[] = [];
  return {
    submits,
    submitVerdict: (request) => {
      submits.push(request);
      return (
        options.outcome ?? {
          ok: true,
          verdict: {
            decision: request.decision,
            findings: request.findings,
            ...(request.note !== undefined ? { note: request.note } : {}),
            reviewedAt: 5_000,
            reviewer: request.workerId,
          },
        }
      );
    },
    consumeReviewTaskCompleted: async () => ({ action: 'skipped', reason: 'no_target' }),
    consumeReviewTaskFailed: async () => ({ action: 'skipped', reason: 'no_target' }),
    pendingVerdictCount: () => 0,
    stop: () => undefined,
  };
}

function stubHost(options: {
  reviewService?: ReviewService;
  taskClaimCredentials?: McpHost['taskClaimCredentials'];
  driverRejection?: string | null;
} = {}): { readonly host: McpHost; readonly service: ReviewService & { readonly submits: ReviewSubmitRequest[] } } {
  const state = createStore({ activeInstanceId: 'project-a' }).getState();
  const drivers = {
    authorize: () => options.driverRejection ?? null,
  } as unknown as TaskDriverService;
  const service = (options.reviewService ?? stubReviewService()) as ReviewService & {
    readonly submits: ReviewSubmitRequest[];
  };
  const host: McpHost = {
    getWorldState: () => state,
    dispatchCommand: () => undefined,
    defaultDriver: 'external:mcp',
    drivers,
    reviewService: service,
    ...(options.taskClaimCredentials ? { taskClaimCredentials: options.taskClaimCredentials } : {}),
  };
  return { host, service };
}

function serverOf(host: McpHost, tools: readonly ToolSpec[] = [reviewSubmitTool]): McpServer {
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
): Promise<Envelope> {
  const frame = await server.handlePayload({
    jsonrpc: '2.0',
    id: ++sequence,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  if (!frame || !('result' in frame)) throw new Error('期望 JSON-RPC 成功帧（工具失败走信封，不走协议层错误）');
  const result = frame.result as { structuredContent?: Envelope; isError?: boolean };
  const envelope = (result.structuredContent ?? {}) as Envelope;
  expect(result.isError === true).toBe(envelope.ok === false);
  return envelope;
}

async function failureOf(
  server: McpServer,
  name: string,
  args: Readonly<Record<string, unknown>>,
): Promise<McpErrorPayload> {
  const envelope = await callTool(server, name, args);
  expect(envelope.ok).toBe(false);
  if (!envelope.error) throw new Error('期望失败信封带 error');
  return envelope.error;
}

// 入参方言：对外只认驼峰（tools/list 广播的 schema 就是驼峰；下划线拼写会被 schema 门拒）。
const SUBMIT_ARGS = {
  taskId: TASK,
  decision: 'request_changes',
  findings: [{ file: 'src/a.ts', line: 12, severity: 'blocker', note: '登录态没清' }],
  note: '总体要改',
  workerId: WORKER,
  claimEpoch: 2,
};

// ============================================================================
// 契约面
// ============================================================================

describe('stratix_review_submit：登记与 inputSchema（契约面）', () => {
  it('在默认清单的 B04 段末尾（位次 29.93，排在 question 之后；其后只有 E15 的三件 goal 工具、W4 的三件 program 工具、相机域四件、vision / eval 各一件、release 两件、escalate 三件、team 域三件与 S2a 四域 + S2b 七域 + S2c 七域共十四件域工具）；task 域写工具；声明的错误码都在目录里', () => {
    const names = DEFAULT_MCP_TOOLS.map((tool) => tool.name);
    // SAC E15 在 B04 段之后追加了三件 goal 工具（29.94–29.96）、W4 又追加三件 program 工具（29.97–29.99）、
    //   mission_1796679285548_11 首批在清单末尾追加相机四件（30–30.3），task_1797212020026_48 再追加 vision 一件（31）
    //   task_1797248612698_26 再追加 eval 确认一件（32）；task_1797332795253_52 再追加编排原语四件
    //   （task_events 3.45 / delivery_merge 3.55 / release_deploy 33 / escalate_report 34）
    //   ⇒ review_submit 不再是清单末位，但「B04 五件的段尾」这一位次合同不变（追加按排序位插，不动既有位次）。
    //   task_1798423742012_33 再追加 team 域一件（team_wizard 36.6）⇒ 段尾再后移一位；
    //   task_1798433676158_24 再追加 S2a 四域工具（37 / 37.1 / 37.2 / 37.3）⇒ 段尾再后移四位；
    //   task_1798435694482_36 再追加 S2b 七域工具（37.4–37.91）⇒ 段尾再后移七位；
    //   task_1798436504035_39 再追加 S2c 七域工具（38–38.6）⇒ 段尾再后移七位（S2M 合并后清单末位共 14 件域工具）。
    //   S3 T3（task_1798470703170_16）再追加 escalate get / wait 两件（34.1 / 34.2）⇒ 段尾再后移两位。
    expect(names.indexOf('stratix_review_submit')).toBe(names.length - 39);
    expect(names.slice(-38)).toEqual([
      'stratix_goal_get',
      'stratix_goal_propose',
      'stratix_goal_advance',
      'stratix_program_create',
      'stratix_program_get',
      'stratix_program_advance',
      'stratix_camera_enter_overview', // 相机域四件在清单最末（mission_1796679285548_11 首批）
      'stratix_camera_exit_overview',
      'stratix_camera_center',
      'stratix_camera_focus_unit',
      'stratix_vision_describe',
      'stratix_eval_confirm',
      'stratix_release_deploy',
      'stratix_release_drift', // §2.76（task_1797886721654_14：release 域只读面 —— 排序位 33.5）
      'stratix_escalate_report',
      'stratix_escalate_get', // §2.2 governance（S3 T3 · task_1798470703170_16 组 8：升级读回，排序位 34.1）
      'stratix_escalate_wait', // §2.2 governance（S3 T3 · task_1798470703170_16 组 8：升级等待，排序位 34.2）
      'stratix_team_create', // task_1797772802273_4（team 域：排序位 36）
      'stratix_team_bootstrap', // task_1798260696683_40（team 域：排序位 36.5）
      'stratix_team_wizard', // task_1798423742012_33（team 域：行业模板入口，排序位 36.6）
      'stratix_mission', // task_1798433676158_24（S2a：mission 域工具，排序位 37）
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
    expect(reviewSubmitTool.order).toBe(29.93);
    expect(reviewSubmitTool.domain).toBe('task');
    expect(reviewSubmitTool.readOnly).toBe(false);
    expect(reviewSubmitTool.errors).toEqual([
      'invalid_arguments',
      'driver_not_active',
      'task_not_found',
      'task_not_held',
      'claim_epoch_mismatch',
      'internal_error',
    ]);
    for (const code of reviewSubmitTool.errors) expect(MCP_ERROR_CATALOG[code]).toBeDefined();
    // 四要素齐备。
    expect(reviewSubmitTool.description).toContain('何时用：');
    expect(reviewSubmitTool.description).toContain('何时不用：');
    expect(reviewSubmitTool.description).toContain('边界：');
    expect(reviewSubmitTool.description).toContain('错误：');
  });

  it('广播给调用方的入参是驼峰（taskId / workerId / claimEpoch / scopeToken）+ debug；下划线拼写不在广播面里', () => {
    const broadcast = buildToolRegistry([reviewSubmitTool]).listTools()[0].inputSchema as {
      type?: string;
      additionalProperties?: boolean;
      properties?: Record<string, { description?: string; enum?: string[] }>;
      required?: string[];
    };
    expect(broadcast.type).toBe('object');
    expect(broadcast.additionalProperties).toBe(false);
    expect(Object.keys(broadcast.properties ?? {}).sort()).toEqual([
      'claimEpoch',
      'debug',
      'decision',
      'driver',
      'findings',
      'note',
      'scopeToken',
      'taskId',
      'workerId',
    ]);
    // 必填最小化：任务键可由作用域令牌推导 ⇒ 不再必填（其余两件必填）。
    expect([...(broadcast.required ?? [])].sort()).toEqual(['decision', 'findings']);
    expect(broadcast.properties?.decision?.enum).toEqual(['approve', 'request_changes']);
    for (const property of Object.values(broadcast.properties ?? {})) expect(property.description).toBeTruthy();
  });

  it('裁决结构：findings 条目必填 note + severity、条目不许多余字段；**不声明 wake_ticket**（评审服务收不了票）', () => {
    const schema = reviewSubmitTool.inputSchema;
    expect(schema.type).toBe('object');
    expect(schema.additionalProperties).toBe(false);
    // wake_ticket：评审服务收不了票 ⇒ 入参面里没有它。
    expect(Object.keys(schema.properties ?? {})).not.toContain('wake_ticket');
    const finding = schema.properties?.findings?.items as { required?: string[]; additionalProperties?: boolean };
    expect([...(finding.required ?? [])].sort()).toEqual(['note', 'severity']);
    expect(finding.additionalProperties).toBe(false);
  });
});

// ============================================================================
// 回执与端口入参
// ============================================================================

describe('stratix_review_submit：收下回执', () => {
  it('request_changes：回执带回显裁决；端口收到归一后的入参（workerId + claimEpoch）', async () => {
    const { host, service } = stubHost();
    const envelope = await callTool(serverOf(host), 'stratix_review_submit', SUBMIT_ARGS);
    expect(envelope).toMatchObject({
      ok: true,
      data: {
        task_id: TASK,
        decision: 'request_changes',
        findings_count: 1,
        note: '总体要改',
        reviewer: WORKER,
        reviewed_at: 5_000,
      },
    });
    expect(String((envelope.data as Record<string, unknown>).next)).toContain('stratix_task_complete');
    expect(service.submits).toEqual([
      {
        taskId: TASK,
        decision: 'request_changes',
        findings: [{ file: 'src/a.ts', line: 12, severity: 'blocker', note: '登录态没清' }],
        note: '总体要改',
        workerId: WORKER,
        claimEpoch: 2,
      },
    ]);
  });

  it('approve + 空 findings：照常收下（findings_count 0）；没带 claim_epoch 就不带 fencing 入参', async () => {
    const { host, service } = stubHost();
    const envelope = await callTool(serverOf(host), 'stratix_review_submit', {
      taskId: TASK,
      decision: 'approve',
      findings: [],
      workerId: WORKER,
    });
    expect(envelope).toMatchObject({ ok: true, data: { decision: 'approve', findings_count: 0 } });
    expect(service.submits[0]).toEqual({ taskId: TASK, decision: 'approve', findings: [], workerId: WORKER });
    expect('claimEpoch' in service.submits[0]).toBe(false);
  });
});

// ============================================================================
// 入参拒绝面
// ============================================================================

describe('stratix_review_submit：invalid_arguments（裁决结构与身份）', () => {
  it('decision 词表外 / findings 不是数组 / findings 条目缺 note / severity 词表外，各自如实拒', async () => {
    const { host, service } = stubHost();
    const server = serverOf(host);
    expect((await failureOf(server, 'stratix_review_submit', { ...SUBMIT_ARGS, decision: 'nope' })).code).toBe(
      'invalid_arguments',
    );
    expect(
      (await failureOf(server, 'stratix_review_submit', { ...SUBMIT_ARGS, findings: '登录态没清' })).code,
    ).toBe('invalid_arguments');
    expect(
      (
        await failureOf(server, 'stratix_review_submit', {
          ...SUBMIT_ARGS,
          findings: [{ severity: 'blocker' }],
        })
      ).code,
    ).toBe('invalid_arguments');
    expect(
      (
        await failureOf(server, 'stratix_review_submit', {
          ...SUBMIT_ARGS,
          findings: [{ severity: 'huge', note: '差' }],
        })
      ).code,
    ).toBe('invalid_arguments');
    expect(service.submits).toEqual([]);
  });

  it('既没有 worker_id 也没有 scope_token ⇒ invalid_arguments（身份是裁决提交的门槛）', async () => {
    const { host, service } = stubHost();
    const error = await failureOf(serverOf(host), 'stratix_review_submit', {
      taskId: TASK,
      decision: 'approve',
      findings: [],
    });
    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('身份');
    expect(service.submits).toEqual([]);
  });
});

// ============================================================================
// 失败面映射（评审口的码 → MCP 错误）
// ============================================================================

describe('stratix_review_submit：失败面映射', () => {
  const serverOfFailure = (outcome: ReviewSubmitOutcome): McpServer =>
    serverOf(stubHost({ reviewService: stubReviewService({ outcome }) }).host);

  it('task_not_found / claim_epoch_mismatch：码与 details 原样透出', async () => {
    const notFound = await failureOf(
      serverOfFailure({ ok: false, code: 'task_not_found', message: '任务 task_review_1 不存在', status: null }),
      'stratix_review_submit',
      SUBMIT_ARGS,
    );
    expect(notFound.code).toBe('task_not_found');
    expect(notFound.message).toContain('不存在');

    const epoch = await failureOf(
      serverOfFailure({
        ok: false,
        code: 'claim_epoch_mismatch',
        message: '认领 epoch 对不上',
        status: 'running',
      }),
      'stratix_review_submit',
      SUBMIT_ARGS,
    );
    expect(epoch.code).toBe('claim_epoch_mismatch');
    // 回执 / details 的字段名是既有契约（仍是下划线形状）—— 只有**入参**方言改了驼峰。
    expect(epoch.details).toMatchObject({ task_id: TASK, status: 'running' });
  });

  it('task_not_held：details 带 reason（非持有者不泄露归属）；not_review_task 归 invalid_arguments', async () => {
    const held = await failureOf(
      serverOfFailure({
        ok: false,
        code: 'task_not_held',
        reason: 'other_worker',
        message: '任务 task_review_1 不在调用方名下',
        status: 'running',
      }),
      'stratix_review_submit',
      SUBMIT_ARGS,
    );
    expect(held.code).toBe('task_not_held');
    expect(held.details).toMatchObject({ task_id: TASK, reason: 'other_worker', status: 'running' });

    const notReview = await failureOf(
      serverOfFailure({
        ok: false,
        code: 'not_review_task',
        message: '任务 task_review_1 不是评审任务（kind=review）',
        status: 'running',
      }),
      'stratix_review_submit',
      SUBMIT_ARGS,
    );
    expect(notReview.code).toBe('invalid_arguments');
    expect(notReview.details).toMatchObject({ task_id: TASK, status: 'running' });
  });

  it('评审口缺失（stdio 等宿主）⇒ internal_error，绝不假装收下', async () => {
    const { host } = stubHost();
    const error = await failureOf(
      serverOf({ ...host, reviewService: undefined }),
      'stratix_review_submit',
      SUBMIT_ARGS,
    );
    expect(error.code).toBe('internal_error');
    expect(error.message).toContain('评审裁决口');
  });
});

// ============================================================================
// 作用域令牌（scope_token 入参路）
// ============================================================================

describe('stratix_review_submit：scope_token 身份路', () => {
  const NOW = Date.UTC(2026, 11, 10, 9, 0, 0);

  function tokenRig(boundTaskId: string = TASK, epoch = 7) {
    const { host, service } = stubHost();
    const credentials = createTaskClaimCredentialService({
      store: createMemoryTaskClaimCredentialStore(),
      now: () => NOW,
    });
    const token = credentials.issueTaskClaimCredential({ taskId: boundTaskId, workerId: WORKER, epoch, ttlMs: 60_000 }).token;
    const server = serverOf({ ...host, taskClaimCredentials: credentials });
    return { server, service, token };
  }

  it('令牌绑定本任务：不带 worker_id / claim_epoch ⇒ 身份与 epoch 取自令牌，不走 driver 授权', async () => {
    const { server, service, token } = tokenRig(TASK, 7);
    const envelope = await callTool(server, 'stratix_review_submit', {
      taskId: TASK,
      decision: 'approve',
      findings: [],
      scopeToken: token,
    });
    expect(envelope).toMatchObject({ ok: true, data: { decision: 'approve', reviewer: WORKER } });
    expect(service.submits).toEqual([{ taskId: TASK, decision: 'approve', findings: [], workerId: WORKER, claimEpoch: 7 }]);
  });

  it('令牌绑定别的任务：中央守门先拒（task_scope_violation），评审口零执行', async () => {
    const { server, service, token } = tokenRig('task_other', 7);
    const error = await failureOf(server, 'stratix_review_submit', {
      taskId: TASK,
      decision: 'approve',
      findings: [],
      scopeToken: token,
    });
    expect(error.code).toBe('task_scope_violation');
    expect(service.submits).toEqual([]);
  });
});

// ============================================================================
// 副驾白名单
// ============================================================================

describe('副驾白名单：裁决提交是 worker 用的，不给副驾', () => {
  it('stratix_review_submit 不在副驾白名单里', () => {
    expect(ATLAS_COPILOT_MCP_TOOL_NAMES).not.toContain('stratix_review_submit');
    // 白名单里也确实有别的（测试自身别哑掉）。
    expect(ATLAS_COPILOT_MCP_TOOL_NAMES.length).toBeGreaterThan(0);
  });
});
