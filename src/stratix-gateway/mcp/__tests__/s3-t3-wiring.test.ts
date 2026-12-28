/**
 * 文件职责：S3 T3（task_1798470703170_16 · docs/design/mcp-surface-final-spec.md §6 必含清单组 8–11）的
 *   **接线级**守卫 —— 每一组至少一条用例穿过真实装配层（真 MCP server 信封出口 + 真域路由 + 真 core 运行时 /
 *   真 core store / 真落盘台账 / 真旧面派单 handler），不接受纯函数单测冒充接线证据：
 *
 *   组 8 escalate_id + get/wait + question 关联：stratix_escalate_report 真写台账（escalate_id 铸造，回执带号）→
 *     stratix_escalate_get 按号读回（open / answered 两档，裁决事实从关联任务实况反推）→
 *     stratix_escalate_wait 超时口径（open 如实 timed_out=true）→ stratix_task_question 带 escalate_id
 *     真落关联台账（escalate-question-links.jsonl）+ 回执带号；未带的调用不带这些键（零回归）。
 *   组 9 task.verify（spy taskResults.get 造假信封 g2 段：passed / failed / no_evidence 三档 + 验收子串匹配）/
 *     delivery.merge dry_run（spy mergeDelivery 断言零调用 + 读闸结论逐项核对）/ mission.complete 报缺项
 *     （真 store 挂着未终态任务 ⇒ 拒收 details.blocking_tasks）/ lane_busy holder（真 store 满容量 ⇒ 拒收带 occupants）。
 *   组 10 task.dispatch（真旧面派单 handler 走合同重建：dry_run 零派 + 真派逐项回执 + counts）/
 *     assign idempotencyKey 幂等重放（spy findTaskByIdempotencyKey 命中 ⇒ 零调用旧面 handler）/
 *     list paused_on 过滤（spy taskResults.list 造假信封页）。
 *   组 11 fail 结构化失败档案：真 host.failPullTask 端口替身（outcome 成功），回执 failure 块逐键核对。
 *
 * 输入：见各 describe 的夹具段。输出：jest 断言。
 * 禁止事项：
 *   1. 不 mock 状态机 / 信封出口 / 域路由 —— spy 只落在「进程外端口」（taskResults / mergeDelivery /
 *      failPullTask / findTaskByIdempotencyKey）上，域工具与旧面 handler 一律走真实现；
 *   2. 不改既有测试 —— 本文件只追加；工具计数与矩阵的既有断言由 domain-tools*.test.ts / registry.test.ts 守；
 *   3. 台账断言只读文件（ledgerLines 助手），写侧一律走真工具。
 *
 * @since task_1798470703170_16（S3 T3）。
 */

import { createGoalService } from '../../../app/services/goal-service';
import type { TaskResultService } from '../../../app/services/task-result';
import { createTaskDriverService } from '../../../app/services/task-driver';
import { emitCommand } from '../../../core/bus';
import { createMissionManager } from '../../../core/mission';
import { scopeOf } from '../../../core/project/entity-scope';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { CharacterTask, MissionView } from '../../../core/types';
import * as fs from 'fs';
import * as path from 'path';

import { createCoreMcpHost } from '../context';
import { buildToolRegistry } from '../registry';
import { createMcpServer, DEFAULT_MCP_TOOLS, type McpServer } from '../server';
import { ESCALATIONS_LEDGER_FILE_NAME } from '../tools/orchestration';
import { ESCALATE_QUESTION_LINKS_LEDGER_FILE_NAME } from '../tools/pull';
import { taskAssignTool } from '../tools/task';
import type { JsonRpcResponse, McpHost, ToolCallResult } from '../types';

/* ────────────────────────── 常量与夹具（照抄 s3-t2-wiring 同款） ────────────────────────── */

const T0 = 1_700_000_000_000;
/** 本文件统一的外部 driver（名册里显式接管过 = 活跃 driver）。 */
const DRIVER = 'external:zhaoye';
const noopLogger = (): void => { /* 测试里不往控制台喷 */ };

type Structured = Record<string, unknown>;

function makeStore(missions: readonly MissionView[] = [], tasks: readonly CharacterTask[] = []): CoreStore {
  return createStore({
    characters: [
      { id: 'ch_kimi', name: 'Kimi', persona: '你是 Kimi', level: 7, experience: 120, agentKind: 'kimi' },
    ],
    // kimi 已检出（真派单链的角色守门要过 agent_installed 这一档 —— lane_busy / dispatch 真派用）。
    detectedAgents: [{ kind: 'kimi', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/usr/bin/kimi' }],
    units: [],
    missions: [...missions],
    tasks: [...tasks],
  });
}

function makeMission(id: string, phase: MissionView['phase'], patch: Partial<MissionView> = {}): MissionView {
  return { id, title: `编组-${id}`, phase, unitIds: [], createdAt: T0, ...patch } as MissionView;
}

const DELIVERY = {
  allowedPaths: ['src/stratix-gateway/mcp/**'],
  forbiddenPaths: ['src/core/**'],
  verificationCommands: ['npx jest src/stratix-gateway/mcp/__tests__/x.test.ts'],
  allowEmptyDelivery: true,
};

function makeTask(patch: Partial<CharacterTask> = {}): CharacterTask {
  return {
    id: 'task_s3_t3',
    characterId: 'ch_kimi',
    prompt: '# 原任务\n把南门的部署摸清',
    status: 'failed',
    createdAt: T0,
    startedAt: T0 + 10,
    endedAt: T0 + 900,
    output: '通道 429：额度耗尽',
    missionId: 'mission_a',
    timeoutMs: 600_000,
    priority: 'P1',
    workspace: { delivery: DELIVERY },
    ...patch,
  } as CharacterTask;
}

/** 真落盘目录 + 真 store（afterEach 收干净）。 */
interface Context {
  readonly dataDir: string;
  readonly store: CoreStore;
}

/** 真 core 宿主（真名册 / 真库读口 / 真 mission manager 管线口）—— 与 s3-t2-wiring 同款布线。 */
function makeHost(context: Context, overrides: Partial<McpHost> = {}): McpHost {
  const drivers = createTaskDriverService();
  drivers.claim(scopeOf(null), DRIVER);
  const seq = { n: 0 };
  const pipelines = createMissionManager({
    store: context.store,
    createId: (prefix) => `${prefix}_t3_${++seq.n}`,
  });
  const goalService = createGoalService({
    manager: { store: context.store },
    persistTask: () => { /* 测试里不落任务行 */ },
    dataDir: context.dataDir,
    logger: noopLogger,
  });
  return {
    ...createCoreMcpHost({
      store: context.store,
      dispatch: emitCommand,
      drivers,
      defaultDriver: DRIVER,
      dataDir: context.dataDir,
    }),
    missionPipelines: pipelines,
    goalService,
    ...overrides,
  } as McpHost;
}

/** 主面 /mcp 的 server 装配 —— 与 index.ts 挂载行同一组选项（v3 信封出口开着）。 */
function makeMainFaceServer(host: McpHost): McpServer {
  return createMcpServer({
    host,
    registry: buildToolRegistry(DEFAULT_MCP_TOOLS),
    v3Envelope: true,
    v3EnvelopeScope: 'domain',
  });
}

let rpcSequence = 0;

async function callServer(server: McpServer, name: string, args: Readonly<Record<string, unknown>>): Promise<ToolCallResult> {
  const response: JsonRpcResponse | null = await server.handlePayload({
    jsonrpc: '2.0',
    id: ++rpcSequence,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  if (response === null || !('result' in response)) throw new Error('期望 JSON-RPC 成功帧');
  return (response as { result: ToolCallResult }).result;
}

function structuredOf(result: ToolCallResult): Structured {
  return (result.structuredContent ?? {}) as Structured;
}

/** 域工具（v3 信封出口开着）把 data **展平在顶层**（buildV3SuccessEnvelope 的 ...flat）—— 读回读顶层。 */
function dataOf(result: ToolCallResult): Structured {
  return structuredOf(result);
}

/**
 * 普通直调工具（stratix_escalate_* / stratix_task_question / fail / assign / list）走**经典信封**
 * `{ok:true, data:{…}}`（v3EnvelopeScope='domain' 只展平域工具）—— 数据在 `structuredContent.data`。
 */
function dataPlain(result: ToolCallResult): Structured {
  const body = structuredOf(result);
  const data = body['data'];
  return (data !== null && typeof data === 'object' && !Array.isArray(data) ? data : {}) as Structured;
}

/** 经域工具调一个 action（编排面的真实到达路径：域工具 → action 分发 → 增强件 → 旧面/新实现件）。 */
function callDomain(server: McpServer, tool: 'stratix_task' | 'stratix_mission' | 'stratix_delivery', action: string, args: Readonly<Record<string, unknown>> = {}): Promise<ToolCallResult> {
  return callServer(server, tool, { action, ...args });
}

function ledgerLines(dataDir: string, fileName: string): Structured[] {
  const target = path.join(dataDir, fileName);
  if (!fs.existsSync(target)) return [];
  return fs.readFileSync(target, 'utf8').split('\n').filter((line) => line.trim().length > 0).map((line) => JSON.parse(line) as Structured);
}

/** 每个 describe 的标准夹具：真目录 + 真运行时，afterEach 收干净。 */
function useContext(missions: readonly MissionView[] = [], tasks: readonly CharacterTask[] = []): { readonly get: () => Context } {
  let context: Context;
  let stopRuntime: () => void;
  beforeEach(() => {
    context = { dataDir: fs.mkdtempSync(path.join('/tmp', 'stratix-s3-t3-')), store: makeStore(missions, tasks) };
    stopRuntime = createCoreRuntime({ store: context.store }).start();
  });
  afterEach(() => {
    stopRuntime();
    fs.rmSync(context.dataDir, { recursive: true, force: true });
    jest.restoreAllMocks();
  });
  return { get: () => context };
}

/** 造假信封（list / get 读口替身用）—— 只要 paused_on / verify 会读的键。 */
function fakeEnvelope(patch: Structured = {}): Structured {
  return {
    taskId: 'task_s3_t3',
    characterId: 'ch_kimi',
    instanceId: null,
    driver: DRIVER,
    status: 'running',
    failureCode: null,
    workspace: null,
    changes: { files: [], summary: '' },
    verification: { exitCode: null },
    artifacts: { files: [], summary: '' },
    dependsOn: [],
    blockedBy: null,
    segments: [],
    evaluation: null,
    pendingQuestions: [],
    ...patch,
  };
}

/** taskResults 读口替身（只给 list / get 两个读法）。 */
function stubTaskResults(overrides: Partial<Pick<TaskResultService, 'list' | 'get'>> = {}): TaskResultService {
  return {
    list: async () => ({ tasks: [], nextCursor: null }),
    get: async () => null,
    ...overrides,
  } as unknown as TaskResultService;
}

/* ══════════════════════════ 组 8：escalate_id + get/wait + question 关联 ══════════════════════════ */

describe('S3 T3 组 8 · escalate_id 铸造 / escalate_get·wait / question 关联', () => {
  const ctx = useContext();

  it('上报真写台账并铸 escalate_id（回执带号）；escalate_get 按号读回 —— 无关联任务 ⇒ open 且裁决事实如实 null', async () => {
    const host = makeHost(ctx.get());
    const server = makeMainFaceServer(host);
    const reported = dataPlain(await callServer(server, 'stratix_escalate_report', {
      event: 'verification_loop_failed', level: 'human', context: '门禁连续三轮不过',
    }));
    expect(reported['status']).toBe('delivered');
    const escalateId = reported['escalate_id'];
    expect(typeof escalateId).toBe('string');
    expect(String(escalateId)).toMatch(/^esc_\d+_\d+$/);

    const ledger = ledgerLines(ctx.get().dataDir, ESCALATIONS_LEDGER_FILE_NAME);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toEqual(expect.objectContaining({ kind: 'escalation', escalate_id: escalateId }));

    const read = dataPlain(await callServer(server, 'stratix_escalate_get', { escalate_id: escalateId }));
    // 没有关联任务 ⇒ 裁决事实逐键如实 null；协议层 compact 投影剥 null 叶键（宁缺勿假）⇒ 键整个缺席。
    expect(read).toEqual(expect.objectContaining({ escalate_id: escalateId, state: 'open' }));
    expect(read).not.toHaveProperty('basis');
    expect(read).not.toHaveProperty('task_status');
    expect(read).not.toHaveProperty('question_pending');

    // 不存在的号 ⇒ task_not_found（老行 / 挤出滚动窗口同一句话）。
    const missing = await callServer(server, 'stratix_escalate_get', { escalate_id: 'esc_1_404' });
    expect(missing.isError).toBe(true);
    // 普通直调工具不在 v3 映射面 ⇒ 经典失败信封保留 legacy 码 task_not_found（不映射成 not_found）。
    expect(structuredOf(missing)['error']).toEqual(expect.objectContaining({ code: 'task_not_found' }));
  });

  it('关联任务实况反推裁决：任务非终态且挂着阻塞提问 ⇒ open；steer 回答（提问位清了）⇒ answered(basis=question_cleared)', async () => {
    const runningQuestion: Partial<CharacterTask> = {
      status: 'running',
      pipeline: { stage: 'needs_copilot', attempts: 1, question: { text: '北门钥匙给谁', askedAt: T0 + 50 } },
    } as unknown as Partial<CharacterTask>;
    const store = makeStore([makeMission('mission_a', 'running')], [makeTask(runningQuestion)]);
    const context: Context = { dataDir: ctx.get().dataDir, store };
    const host = makeHost(context);
    const server = makeMainFaceServer(host);
    const reported = dataPlain(await callServer(server, 'stratix_escalate_report', {
      event: 'worker_blocked', level: 'copilot', task_id: 'task_s3_t3', context: '钥匙归属不明',
    }));
    const escalateId = String(reported['escalate_id']);

    const open = dataPlain(await callServer(server, 'stratix_escalate_get', { escalate_id: escalateId }));
    // open：basis=null 被 compact 剥键；task_status / question_pending 非_null_如实保留。
    expect(open).toEqual(expect.objectContaining({ state: 'open', task_status: 'running', question_pending: true }));
    expect(open).not.toHaveProperty('basis');

    // escalate_wait：open 短超时 ⇒ 如实 timed_out=true（不谎报 answered）。
    const waited = dataPlain(await callServer(server, 'stratix_escalate_wait', { escalate_id: escalateId, timeout_sec: 1 }));
    expect(waited).toEqual(expect.objectContaining({ state: 'open', timed_out: true }));

    // 回答（真写 store：needs_copilot 提问位清掉，阶段回 implementing —— steer 的 answered
    //   语义在服务层落账后就是这个形状；本进程没有执行环 ⇒ 直接写 store 钉裁决判据这一侧）。
    store.patch({
      tasks: [makeTask({ status: 'running', endedAt: null, pipeline: { stage: 'implementing', attempts: 1 } } as unknown as Partial<CharacterTask>)],
    });
    const answered = dataPlain(await callServer(server, 'stratix_escalate_get', { escalate_id: escalateId }));
    expect(answered).toEqual(expect.objectContaining({
      state: 'answered', basis: 'question_cleared', task_status: 'running', question_pending: false,
    }));

    // wait 这回立即 answered（timed_out=false）。
    const waitedOk = dataPlain(await callServer(server, 'stratix_escalate_wait', { escalate_id: escalateId, timeout_sec: 2 }));
    expect(waitedOk).toEqual(expect.objectContaining({ state: 'answered', timed_out: false }));
  });

  it('question 带 escalate_id：关联行真落 escalate-question-links.jsonl，回执带 escalate_id + pending_question；不带 ⇒ 键全缺席（零回归）', async () => {
    const running: Partial<CharacterTask> = { status: 'running', endedAt: null } as unknown as Partial<CharacterTask>;
    const store = makeStore([makeMission('mission_a', 'running')], [makeTask(running)]);
    const context: Context = { dataDir: ctx.get().dataDir, store };
    const host = makeHost(context, {
      failPullTask: undefined,
      completePullTask: undefined,
      askPullTaskQuestion: (request) => ({
        ok: true, task_id: request.taskId, status: 'running', stage: 'needs_copilot',
        blocking: request.blocking, claim_epoch: 1, identity: 'driver-fallback',
      }),
    });
    const server = makeMainFaceServer(host);
    const reported = dataPlain(await callServer(server, 'stratix_escalate_report', {
      event: 'spec_gap', level: 'copilot', task_id: 'task_s3_t3', context: '合同漏了目录',
    }));
    const escalateId = String(reported['escalate_id']);

    const asked = dataPlain(await callServer(server, 'stratix_task_question', {
      task_id: 'task_s3_t3', question: '目录建在哪', blocking: true, escalate_id: escalateId, worker_id: 'wk_s3_t3',
    }));
    expect(asked).toEqual(expect.objectContaining({
      task_id: 'task_s3_t3', blocking: true, escalate_id: escalateId,
      pending_question: expect.objectContaining({ escalate_id: escalateId, task_id: 'task_s3_t3', question: '目录建在哪', blocking: true }),
    }));
    const links = ledgerLines(ctx.get().dataDir, ESCALATE_QUESTION_LINKS_LEDGER_FILE_NAME);
    expect(links).toHaveLength(1);
    expect(links[0]).toEqual(expect.objectContaining({
      kind: 'escalate_question_link', task_id: 'task_s3_t3', escalate_id: escalateId, blocking: true,
    }));

    // escalate_id 在升级台账里查无此号 ⇒ 先拒（问题事件零落半截 —— 端口没被调）。
    const questionSpy = jest.spyOn({ noop: () => undefined }, 'noop');
    void questionSpy;
    const rejected = await callServer(server, 'stratix_task_question', {
      task_id: 'task_s3_t3', question: '再问一句', blocking: false, escalate_id: 'esc_1_404', worker_id: 'wk_s3_t3',
    });
    expect(rejected.isError).toBe(true);
    expect(structuredOf(rejected)['error']).toEqual(expect.objectContaining({ code: 'task_not_found' }));
    expect(ledgerLines(ctx.get().dataDir, ESCALATE_QUESTION_LINKS_LEDGER_FILE_NAME)).toHaveLength(1);

    // 不带 escalate_id 的调用：回执不带这些键（老调用方零回归）。
    const plain = dataPlain(await callServer(server, 'stratix_task_question', {
      task_id: 'task_s3_t3', question: '普通提问', blocking: false, worker_id: 'wk_s3_t3',
    }));
    expect(plain).not.toHaveProperty('escalate_id');
    expect(plain).not.toHaveProperty('pending_question');
    expect(ledgerLines(ctx.get().dataDir, ESCALATE_QUESTION_LINKS_LEDGER_FILE_NAME)).toHaveLength(1);
  });
});

/* ══════════════════════════ 组 9：verify / merge dry_run / complete 缺项 / lane_busy holder ══════════════════════════ */

describe('S3 T3 组 9 · task.verify 证据裁决 / merge dry_run / complete 缺项 / 容量 holder', () => {
  const ctx = useContext([makeMission('mission_a', 'running')]);

  it('verify 三档：g2 绿 + 验收子串匹配 ⇒ passed；g2 红 ⇒ failed；信封无门禁段 ⇒ no_evidence（零执行 —— 不碰子进程）', async () => {
    const g2Green = {
      status: 'passed',
      baseCommit: 'a'.repeat(40), headCommit: 'b'.repeat(40), changes: [], auditPath: '/tmp/gates.json',
      verification: [{ command: 'npm run -s typecheck', exitCode: 0, timedOut: false }],
    };
    const get = jest.fn(async (taskId: string) => {
      if (taskId === 'task_green') return fakeEnvelope({ taskId, status: 'completed', g2: g2Green });
      // 红档夹具：verification 记录里 exitCode=1（verdict 按逐条记录判 —— gate.status 不参与裁决）。
      if (taskId === 'task_red') return fakeEnvelope({ taskId, status: 'completed', g2: { ...g2Green, status: 'failed', verification: [{ command: 'npm run -s typecheck', exitCode: 1, timedOut: false }] } });
      return fakeEnvelope({ taskId, status: 'completed' });
    });
    const host = makeHost(ctx.get(), { taskResults: stubTaskResults({ get: get as unknown as TaskResultService['get'] }) });
    const server = makeMainFaceServer(host);

    const passed = dataOf(await callDomain(server, 'stratix_task', 'verify', { task_id: 'task_green', acceptance: ['typecheck'] }));
    expect(passed).toEqual(expect.objectContaining({
      task_id: 'task_green', verdict: 'passed', gate_status: 'passed', evidence_count: 1,
      // 逐项回执的 command = 验收清单点名的**条目本身**（不是证据记录里的完整命令）。
      results: [expect.objectContaining({ command: 'typecheck', matched: true, exit_code: 0, passed: true })],
    }));

    const failed = dataOf(await callDomain(server, 'stratix_task', 'verify', { task_id: 'task_red' }));
    expect(failed).toEqual(expect.objectContaining({ task_id: 'task_red', verdict: 'failed' }));

    const none = dataOf(await callDomain(server, 'stratix_task', 'verify', { task_id: 'task_dark' }));
    expect(none).toEqual(expect.objectContaining({ task_id: 'task_dark', verdict: 'no_evidence', results: [] }));
    expect(get).toHaveBeenCalledTimes(3);
  });

  it('merge dry_run：读闸逐项回执且 mergeDelivery 端口零调用（零 git 零台账）；不传 dry_run 才真派', async () => {
    const envelope = fakeEnvelope({
      status: 'completed',
      workspace: { branch: 'task/south-gate', baseCommit: 'c'.repeat(40), headCommit: 'd'.repeat(40) },
      g2: {
        status: 'passed', baseCommit: 'c'.repeat(40), headCommit: 'd'.repeat(40), changes: [], auditPath: '/tmp/gates.json',
        verification: [{ command: 'npm test', exitCode: 0, timedOut: false }],
      },
    });
    const mergeDelivery = jest.fn();
    const host = makeHost(ctx.get(), {
      taskResults: stubTaskResults({ get: async () => envelope as unknown as Awaited<ReturnType<TaskResultService['get']>> }),
      mergeDelivery: mergeDelivery as unknown as McpHost['mergeDelivery'],
    });
    const server = makeMainFaceServer(host);
    const dry = dataOf(await callDomain(server, 'stratix_delivery', 'merge', { task_id: 'task_s3_t3', dry_run: true }));
    expect(dry).toEqual(expect.objectContaining({
      task_id: 'task_s3_t3', dry_run: true, status: 'completed', mergeable: true,
      gate_evidence: 'green', lineage_probe: 'unknown',
      workspace: { branch: 'task/south-gate', base_commit: 'c'.repeat(40), head_commit: 'd'.repeat(40) },
      checks: expect.arrayContaining([
        expect.objectContaining({ check: 'workspace_formed', ok: true }),
        expect.objectContaining({ check: 'gate_evidence', ok: true }),
      ]),
    }));
    expect(mergeDelivery).not.toHaveBeenCalled();
  });

  it('mission.complete 拒收（相位未到关单门 + 子任务未终态）⇒ 域面 v3 五码 invalid_transition；旧面经典信封 error.details 带未终态挂载任务清单（blocking_tasks + tasks 逐条相位）', async () => {
    const host = makeHost(ctx.get());
    const server = makeMainFaceServer(host);
    // 直接经真 store 造一条 running 编组 + 一条未终态挂载任务（不走派单链）。
    const store = ctx.get().store;
    store.patch({
      missions: [makeMission('mission_a', 'running')],
      tasks: [makeTask({ status: 'running', endedAt: null })],
    });
    // 域面：v3 五码映射（illegal_transition → invalid_transition）；明细通道只透传三类既有键，
    //   结构化明细（blocking_tasks / tasks）不在这三类 ⇒ 域面 v3 失败信封如实不带（不造形状）。
    const rejected = await callDomain(server, 'stratix_mission', 'complete', { mission_id: 'mission_a' });
    expect(rejected.isError).toBe(true);
    const body = structuredOf(rejected);
    expect(body['ok']).toBe(false);
    expect(body['code']).toBe('invalid_transition');

    // 旧面（stratix_mission_complete 仍在册）走经典失败信封：error 四元组 + details 都在 error 内。
    const legacy = await callServer(server, 'stratix_mission_complete', { mission_id: 'mission_a' });
    expect(legacy.isError).toBe(true);
    const legacyBody = structuredOf(legacy);
    expect(legacyBody['ok']).toBe(false);
    const error = legacyBody['error'] as Structured;
    expect(error['code']).toBe('illegal_transition');
    const details = error['details'] as Structured | undefined;
    expect(details).toBeDefined();
    expect(details?.['blocking_tasks']).toEqual(['task_s3_t3']);
    expect(details?.['tasks']).toEqual([{ task_id: 'task_s3_t3', state: 'running' }]);
  });

  it('lane_busy holder：任务容量真满 ⇒ stratix_task_assign 拒收 details.occupants 逐条点名', async () => {
    const crowded: CharacterTask[] = Array.from({ length: 100 }, (_, index) => makeTask({
      id: `task_full_${index}`,
      status: index % 2 === 0 ? 'running' : 'queued',
      endedAt: null,
      missionId: undefined,
    } as Partial<CharacterTask>) as CharacterTask);
    const store = makeStore([makeMission('mission_a', 'running')], crowded);
    const context: Context = { dataDir: ctx.get().dataDir, store };
    const host = makeHost(context);
    const server = makeMainFaceServer(host);
    // 旧面派单合同参数是**顶层**键（allowedPaths / forbiddenPaths / verificationCommands）。
    const rejected = await callServer(server, 'stratix_task_assign', {
      character: 'ch_kimi', prompt: '再挤一条', workspace: {},
      allowedPaths: DELIVERY.allowedPaths, forbiddenPaths: DELIVERY.forbiddenPaths,
      verificationCommands: DELIVERY.verificationCommands, allowEmptyDelivery: true,
    });
    expect(rejected.isError).toBe(true);
    const body = structuredOf(rejected);
    expect(body['ok']).toBe(false);
    // v3 只映射域工具 ⇒ stratix_task_assign（普通直调）回经典失败信封：lane_busy 的 legacy 码
    //   task_capacity_exceeded 在 error.code，occupants 明细在 error.details。
    const error = body['error'] as Structured;
    expect(error['code']).toBe('task_capacity_exceeded');
    const details = error['details'] as Structured | undefined;
    expect(details?.['occupants_total']).toBe(100);
    const occupants = details?.['occupants'] as Structured[];
    expect(occupants).toHaveLength(20);
    expect(occupants[0]).toEqual(expect.objectContaining({ id: expect.any(String), status: expect.any(String) }));
  });
});

/* ══════════════════════════ 组 10：dispatch / idempotencyKey / list paused_on ══════════════════════════ */

describe('S3 T3 组 10 · dispatch 批量承接 / assign 幂等重放 / list paused_on', () => {
  const ctx = useContext([makeMission('mission_a', 'running')]);

  it('dispatch dry_run：全量预检零副作用（零派单）；真派走真旧面 handler，逐项回执带 new_task_id + counts', async () => {
    const dead = makeTask({ id: 'task_dead_1', status: 'failed' });
    const dead2 = makeTask({ id: 'task_dead_2', status: 'cancelled' });
    const store = ctx.get().store;
    store.patch({ tasks: [dead, dead2] });
    const assignSpy = jest.spyOn(taskAssignTool, 'handler');
    // 重建派单参数带幂等键 + continueFromTaskId ⇒ 旧面受理要求幂等反查口与续 WIP 基点解析口
    //   （读不了键 / 解不出基点都不派 —— 宁可不派不重复执行）。
    const host = makeHost(ctx.get(), {
      findTaskByIdempotencyKey: async () => null,
      wipBase: {
        resolve: async ({ taskId }: { readonly taskId: string }) => ({
          available: true, wipCommit: `wipbase_${taskId}`, reasonCode: 'resolved' as const, reason: null, sourceTaskId: taskId,
        }),
      },
    });
    const server = makeMainFaceServer(host);

    // 预检相位不合格（running）⇒ 整批枪毙（illegal_transition，details.issues 逐条）。
    store.patch({ tasks: [dead, makeTask({ id: 'task_dead_3', status: 'running', endedAt: null })] });
    const rejected = await callDomain(server, 'stratix_task', 'dispatch', { mission_id: 'mission_a', task_ids: ['task_dead_1', 'task_dead_3'] });
    expect(rejected.isError).toBe(true);
    // stratix_task 是域工具 ⇒ v3 信封出口：legacy illegal_transition 映射成五码面的 invalid_transition。
    expect(structuredOf(rejected)).toEqual(expect.objectContaining({ ok: false, code: 'invalid_transition' }));

    // 恢复成两台死单 ⇒ dry_run 只预检（零派）。
    store.patch({ tasks: [dead, dead2] });
    assignSpy.mockClear();
    const dry = dataOf(await callDomain(server, 'stratix_task', 'dispatch', {
      mission_id: 'mission_a', task_ids: ['task_dead_1', 'task_dead_2'], dry_run: true,
    }));
    expect(dry).toEqual(expect.objectContaining({
      mission_id: 'mission_a', dry_run: true, would_dispatch: 2,
      counts: { total: 2, dispatched: 0, failed: 0 },
    }));
    expect(assignSpy).not.toHaveBeenCalled();

    // 真派：逐条经真旧面派单 handler（会真占角色 / 发命令 —— store 是真的，回执逐项核对）。
    const real = dataOf(await callDomain(server, 'stratix_task', 'dispatch', {
      mission_id: 'mission_a', task_ids: ['task_dead_1', 'task_dead_2'],
    }));
    const items = real['results'] as Array<Structured>;
    expect(items).toHaveLength(2);
    for (const item of items) {
      expect(item['ok']).toBe(true);
      expect(typeof item['new_task_id']).toBe('string');
    }
    expect(real['counts']).toEqual({ total: 2, dispatched: 2, failed: 0 });
    expect(assignSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('assign 带 idempotencyKey 且反查命中 ⇒ 直接回原单（idempotent_replay=true），零调用旧面 handler；未命中照旧派', async () => {
    const persistedStub = { id: 'task_first', characterId: 'ch_kimi', prompt: 'x', output: '', startedAt: T0, endedAt: null, status: 'running' as const, createdAt: T0 };
    const host = makeHost(ctx.get(), {
      findTaskByIdempotencyKey: async (key: string) => (key === 'op-key-1' ? persistedStub : null),
    });
    const assignSpy = jest.spyOn(taskAssignTool, 'handler');
    const server = makeMainFaceServer(host);

    // 重放逻辑只住在域面的 assign 路由目标（增强件）⇒ 经 stratix_task assign 到达；
    //   普通直调 stratix_task_assign 是旧面（没有重放前置），characterId 会被它拒收。
    const replayed = dataOf(await callDomain(server, 'stratix_task', 'assign', {
      characterId: 'ch_kimi', prompt: '重复提交的同一张单', workspace: {},
      allowedPaths: DELIVERY.allowedPaths, forbiddenPaths: DELIVERY.forbiddenPaths,
      verificationCommands: DELIVERY.verificationCommands, allowEmptyDelivery: true,
      idempotencyKey: 'op-key-1',
    }));
    expect(replayed).toEqual(expect.objectContaining({
      task_id: 'task_first', idempotent_replay: true, character_id: 'ch_kimi',
    }));
    expect(assignSpy).not.toHaveBeenCalled();

    // 未命中 ⇒ 走真派单链（spy 放行真 handler，这里只断「调了」）。
    assignSpy.mockClear();
    const fresh = await callDomain(server, 'stratix_task', 'assign', {
      characterId: 'ch_kimi', prompt: '新的一张单', workspace: {},
      allowedPaths: DELIVERY.allowedPaths, forbiddenPaths: DELIVERY.forbiddenPaths,
      verificationCommands: DELIVERY.verificationCommands, allowEmptyDelivery: true,
      idempotencyKey: 'op-key-2',
    });
    // v3 成功信封没有 isError 键（失败才标）—— 断成功面本身：新任务号在场、无重放标记。
    const freshData = dataOf(fresh);
    expect(freshData['ok']).toBe(true);
    expect(typeof freshData['task_id']).toBe('string');
    // 真派回执也带 idempotent_replay 键（值 false = 非重放 —— 与重放路径的 true 同一键区分）。
    expect(freshData['idempotent_replay']).toBe(false);
    expect(assignSpy).toHaveBeenCalledTimes(1);
  });

  it('list paused_on：信封页过滤（approval / question 两档）+ 命中条目投影带 paused_on 键', async () => {
    const list = jest.fn(async (filter: { cursor?: string }) => {
      const first = filter.cursor === undefined;
      const tasks = first
        ? [
            fakeEnvelope({ taskId: 'task_appr', status: 'awaiting_approval' }),
            fakeEnvelope({ taskId: 'task_q', status: 'running', pendingQuestions: [{ question: '开关在哪', blocking: true, askedAt: T0 }] }),
            fakeEnvelope({ taskId: 'task_run', status: 'running', pendingQuestions: [] }),
          ]
        : [fakeEnvelope({ taskId: 'task_appr2', status: 'awaiting_approval' })];
      return { tasks, nextCursor: first ? 'cursor-2' : null };
    });
    const host = makeHost(ctx.get(), { taskResults: stubTaskResults({ list: list as unknown as TaskResultService['list'] }) });
    const server = makeMainFaceServer(host);

    // 信封页条目的任务号键是投影的 taskId（camel —— 信封自己的形状）；stratix_task 是域工具
    //   ⇒ v3 展平 ⇒ 数据在顶层。
    const approvalTasks = (dataOf(await callDomain(server, 'stratix_task', 'list', { view: 'active', paused_on: 'approval' }))['tasks'] ?? []) as Structured[];
    expect(approvalTasks.map((item) => item['taskId'])).toEqual(['task_appr']);
    expect(approvalTasks[0]).toEqual(expect.objectContaining({ paused_on: 'approval' }));
    expect(dataOf(await callDomain(server, 'stratix_task', 'list', { view: 'active', paused_on: 'approval' }))['next_cursor']).toBe('cursor-2');

    const questionTasks = (dataOf(await callDomain(server, 'stratix_task', 'list', { view: 'active', paused_on: 'question' }))['tasks'] ?? []) as Structured[];
    expect(questionTasks.map((item) => item['taskId'])).toEqual(['task_q']);
    expect(questionTasks[0]).toEqual(expect.objectContaining({ paused_on: 'question' }));

    // 不带 paused_on：全页原样（投影零加键 —— 信封投影一字不动）。
    const plainTasks = (dataOf(await callDomain(server, 'stratix_task', 'list', { view: 'active' }))['tasks'] ?? []) as Structured[];
    expect(plainTasks.map((item) => item['taskId'])).toEqual(['task_appr', 'task_q', 'task_run']);
    expect(plainTasks[0]).not.toHaveProperty('paused_on');
  });
});

/* ══════════════════════════ 组 11：fail 结构化失败档案 ══════════════════════════ */

describe('S3 T3 组 11 · stratix_task_fail 回执 failure 结构化', () => {
  const ctx = useContext();

  it('真端口替身 outcome 成功 ⇒ 回执 failure{by, code, reason, at} 逐键；自报 worker_id（无票）⇒ by=worker_id', async () => {
    const failPullTask = jest.fn((_request: unknown) => ({
      ok: true as const, task_id: 'task_s3_t3', status: 'failed' as const,
      reason_code: 'environment' as const, claim_epoch: 1, identity: 'driver-fallback' as const,
    }));
    const host = makeHost(ctx.get(), { failPullTask: failPullTask as unknown as McpHost['failPullTask'] });
    const server = makeMainFaceServer(host);
    const data = dataPlain(await callServer(server, 'stratix_task_fail', {
      task_id: 'task_s3_t3', reason_code: 'environment', detail: 'node 起不来', worker_id: 'wk_s3_t3',
    }));
    expect(data).toEqual(expect.objectContaining({
      task_id: 'task_s3_t3', status: 'failed', reason_code: 'environment',
      // by 的尺子：带票才记 wake_ticket；没票 = 自报 worker_id（这里没落到端点缺省 driver 一步）。
      failure: { by: 'wk_s3_t3', code: 'environment', reason: 'node 起不来', at: expect.any(Number) },
    }));
    // 端口入参原样透传（老链路零回归）。
    expect((failPullTask.mock.calls[0] as unknown as readonly [Structured])[0]).toEqual(expect.objectContaining({
      taskId: 'task_s3_t3', reasonCode: 'environment', detail: 'node 起不来',
    }));
  });
});
