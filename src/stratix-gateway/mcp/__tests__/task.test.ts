/**
 * 文件职责：`stratix_task_assign` / `stratix_task_status` / `stratix_task_cancel` 的单测 ——
 *   受理回执、origin 标注、守门前置、include_output 两档、排队取消的相位限制。
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ core 总线（emitCommand）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 派单必须真的过一遍 core 状态机（否则测的是"回执长得对"，不是"派单真的发生了"）；
 *   2. 不复用全局 worldStore —— 每个用例一份隔离的 store，跑完即弃。
 */

import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import { createTaskManager } from '../../../core/task';
import { DEFAULT_EXTERNAL_TASK_DRIVER } from '../../../core/task';
import { DEFAULT_INSTANCE_ID, type WorldState } from '../../../core/types';
import type { SpawnOptions, TransportEvent } from '../../../app/services/cli-transport/transport';
import { createTaskDriverService } from '../../../app/services/task-driver';
import type { TaskResultService } from '../../../app/services/task-result';
import { createTaskService, type TaskPersistRecord } from '../../../app/services/task-service';
import { createCoreMcpHost, type CoreMcpHostOptions } from '../context';
import { McpToolError, type McpEnvelope } from '../envelope';
import { createDefaultMcpServer } from '../server';
import { taskAssignTool, taskCancelTool, taskStatusTool } from '../tools/task';
import type { JsonRpcSuccessResponse, McpHost, ToolCallResult } from '../types';

function makeStore(overrides: Partial<WorldState> = {}): CoreStore {
  return createStore({
    characters: [
      {
        id: 'ch_kimi',
        name: 'Kimi',
        persona: '你是 Kimi',
        level: 7,
        experience: 120,
        agentKind: 'kimi',
      },
    ],
    detectedAgents: [
      {
        kind: 'kimi',
        tier: 'T1',
        installed: true,
        status: 'installed',
        version: '1.0.0',
        path: '/usr/local/bin/kimi',
      },
    ],
    units: [
      {
        id: 'unit_kimi',
        name: 'Kimi',
        status: 'idle',
        missionId: null,
        power: 0,
        characterId: 'ch_kimi',
        online: true,
      },
    ],
    tasks: [],
    missions: [],
    ...overrides,
  });
}

/**
 * 任务结果读口替身（受控停止的自循环边界从那儿读）。
 *
 * why 默认「明确回报没有自循环」：生产组合根同时挂 `taskResults` 与 `stopTask` ⇒
 *   "读口坏掉"是一条**独立的**失效路径（fail-closed），不该和"正常停止"混在一条夹具里。
 */
function makeTaskResults(overrides: {
  /** 结果信封里的自循环投影（缺省 = null = 明确没有自循环）。 */
  readonly evaluation?: unknown;
  /** 读口实现（缺省 = 回一份没有自循环的信封）；抛错即"读口不可用"。 */
  readonly get?: (taskId: string) => Promise<unknown>;
} = {}): TaskResultService {
  const envelope = {
    taskId: 'task_x',
    characterId: 'ch_kimi',
    instanceId: null,
    driver: null,
    status: 'running',
    failureCode: null,
    workspace: null,
    changes: { files: [], untracked: [] },
    verification: { commands: [], passed: 0, failed: 0, skipped: 0 },
    artifacts: { files: [] },
    dependsOn: [],
    blockedBy: null,
    segments: [],
    evaluation: overrides.evaluation ?? null,
  };
  return {
    get: overrides.get ?? (async () => envelope),
    list: async () => ({ tasks: [], nextCursor: null }),
    wait: async () => null,
  } as unknown as TaskResultService;
}

interface AssignData {
  task_id: string;
  character: { id: string; name: string; agent_kind: string | null };
  status: string;
  mission_id: string | null;
  origin: string;
  timeout_ms: number;
  idle_timeout_ms: number | null;
  max_output_events: number | null;
  workspace: {
    base_ref: string; branch: string; retain: boolean;
    allowed_paths: string[] | null; forbidden_paths: string[] | null; verification_commands: string[] | null;
  } | null;
  queued_at: number;
  idempotency_key: string | null;
  idempotent_replay: boolean;
  poll: { tool: string; args: { task_id: string } };
}

interface StatusData {
  task_id: string;
  character: { id: string; name: string | null };
  status: string;
  mission_id: string | null;
  created_at: number;
  started_at: number | null;
  ended_at: number | null;
  output: string;
  output_truncated: boolean;
  plan: string | null;
  workspace: {
    base_ref: string; branch: string; retain: boolean;
    allowed_paths: string[] | null; forbidden_paths: string[] | null; verification_commands: string[] | null;
  } | null;
  poll: { tool: string; args: { task_id: string } };
}

interface CancelData {
  task_id: string;
  status: string;
  previous_status: string;
  output: string;
  /** 受控停止路径的受理标记（排队取消路径没有这两个字段）。 */
  stopped?: boolean;
  idempotent?: boolean;
  reason?: string;
  poll: { tool: string; args: { task_id: string } };
}

async function callAssign(
  host: McpHost,
  args: Record<string, unknown>
): Promise<AssignData> {
  const result = await taskAssignTool.handler({
    workspace: {}, allowedPaths: ['src'], verificationCommands: ['npm test'], ...args,
  }, host);
  const envelope = result.structuredContent as { ok: boolean; data: AssignData };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

/**
 * 经统一 schema 门派单（task_201_06）：走 createDefaultMcpServer 的完整分发路径
 * （协议层 → 注册表（注册时包装的 schema 门）→ 业务 handler），与 HTTP / stdio 同一条路。
 * 拒收时不再以异常形式出现，而是 isError 信封 —— 拒收/放行都从 structuredContent 读。
 */
async function callAssignViaGate(
  host: McpHost,
  args: Record<string, unknown>
): Promise<McpEnvelope<AssignData>> {
  const server = createDefaultMcpServer(host);
  const response = (await server.handlePayload({
    jsonrpc: '2.0',
    id: 'task-gate',
    method: 'tools/call',
    params: {
      name: 'stratix_task_assign',
      arguments: {
        workspace: {}, allowedPaths: ['src'], verificationCommands: ['npm test'], ...args,
      },
    },
  })) as JsonRpcSuccessResponse;
  const result = response.result as ToolCallResult;
  return result.structuredContent as McpEnvelope<AssignData>;
}

async function callStatus(
  host: McpHost,
  args: Record<string, unknown>
): Promise<StatusData> {
  const result = await taskStatusTool.handler(args, host);
  const envelope = result.structuredContent as { ok: boolean; data: StatusData };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

async function callCancel(
  host: McpHost,
  args: Record<string, unknown>
): Promise<CancelData> {
  const result = await taskCancelTool.handler(args, host);
  const envelope = result.structuredContent as { ok: boolean; data: CancelData };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

describe('stratix_task_assign / stratix_task_status', () => {
  let store: CoreStore;
  let stopRuntime: () => void;
  let fullOutputs: Map<string, string>;

  beforeEach(() => {
    store = makeStore();
    fullOutputs = new Map<string, string>();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
  });

  afterEach(() => {
    stopRuntime();
  });

  const makeHost = (overrides: Partial<CoreMcpHostOptions> = {}): McpHost =>
    createCoreMcpHost({
      store,
      dispatch: emitCommand,
      readTaskOutput: async (taskId: string) => fullOutputs.get(taskId) ?? null,
      ...overrides,
    });

  it('G1 缺 prompt、workspace、allowedPaths、verificationCommands 或路径非法均零副作用拒单', async () => {
    const host = makeHost();
    const valid = {
      character: 'ch_kimi', prompt: '合规任务', workspace: {},
      allowedPaths: ['src/app'], forbiddenPaths: ['src/app/secret.ts'], verificationCommands: ['npm test'],
    };
    const invalidCases: Array<Record<string, unknown>> = [
      { ...valid, prompt: undefined },
      { ...valid, workspace: undefined },
      { ...valid, allowedPaths: undefined },
      { ...valid, allowedPaths: [] },
      { ...valid, verificationCommands: undefined },
      { ...valid, verificationCommands: [] },
      { ...valid, allowedPaths: ['../outside'] },
      { ...valid, allowedPaths: ['/absolute/path'] },
      { ...valid, forbiddenPaths: ['.git'] },
    ];
    for (const args of invalidCases) {
      try {
        await taskAssignTool.handler(args, host);
        throw new Error(`应当拒单：${JSON.stringify(args)}`);
      } catch (error) {
        expect(error).toBeInstanceOf(McpToolError);
        expect((error as McpToolError).code).toBe('invalid_arguments');
        expect((error as McpToolError).hint).toBeTruthy();
      }
    }
    expect(store.getState().tasks ?? []).toEqual([]);
  });

  it('G1 合法合同完整落入 core 快照与回执', async () => {
    const host = makeHost();
    const data = await callAssign(host, {
      character: 'ch_kimi', prompt: '合规合同', workspace: { base_ref: 'HEAD' },
      allowedPaths: ['src/app', 'scripts/tool.py'], forbiddenPaths: ['src/app/forbidden.ts'],
      verificationCommands: ['npm test', 'npm run typecheck'],
    });
    expect(data.workspace).toMatchObject({
      allowed_paths: ['src/app', 'scripts/tool.py'],
      forbidden_paths: ['src/app/forbidden.ts'],
      verification_commands: ['npm test', 'npm run typecheck'],
    });
    expect(store.getState().tasks?.[0]?.workspace?.delivery).toEqual({
      allowedPaths: ['src/app', 'scripts/tool.py'], forbiddenPaths: ['src/app/forbidden.ts'],
      verificationCommands: ['npm test', 'npm run typecheck'],
    });
  });

  it('派单落进 core 状态，回执含标识 + 角色 + 状态 + 查法', async () => {
    const host = makeHost();
    const data = await callAssign(host, { character: 'ch_kimi', prompt: '  补一条单测  ' });

    expect(data.task_id).toMatch(/^task_/);
    expect(data.status).toBe('queued');
    expect(data.character).toEqual({ id: 'ch_kimi', name: 'Kimi', agent_kind: 'kimi' });
    expect(data.mission_id).toBeNull();
    expect(data.timeout_ms).toBe(600000);
    expect(data.idle_timeout_ms).toBeNull();
    expect(data.max_output_events).toBeNull();
    expect(typeof data.queued_at).toBe('number');
    expect(data.poll).toEqual({
      tool: 'stratix_task_status',
      args: { task_id: data.task_id },
    });

    // 真的派出去了：任务落在 core 的世界态里（core 状态机裁决的结果，不是回执自说自话）。
    const tasks = store.getState().tasks ?? [];
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      id: data.task_id,
      characterId: 'ch_kimi',
      status: 'queued',
      prompt: '补一条单测',
    });
    expect(tasks[0]).not.toHaveProperty('idleTimeoutMs');
    expect(tasks[0]).not.toHaveProperty('maxOutputEvents');
  });

  it('idle_timeout_ms / max_output_events 随派单落地；0 展开为推荐默认值', async () => {
    const host = makeHost();
    const data = await callAssign(host, {
      character: 'ch_kimi',
      prompt: '带 idle 与输出预算的长任务',
      idle_timeout_ms: 0,
      max_output_events: 25,
    });

    expect(data.idle_timeout_ms).toBe(180000);
    expect(data.max_output_events).toBe(25);
    expect(store.getState().tasks?.find((task) => task.id === data.task_id)).toMatchObject({
      idleTimeoutMs: 180000,
      maxOutputEvents: 25,
    });

    const custom = await callAssign(host, {
      character: 'ch_kimi',
      prompt: '自定义 idle，预算也用默认值',
      idle_timeout_ms: 240000,
      max_output_events: 0,
    });
    expect(custom.idle_timeout_ms).toBe(240000);
    expect(custom.max_output_events).toBe(10000);
  });

  it('workspace 经 MCP → runtime → core 落地，缺省 branch/base_ref/retain 可回读', async () => {
    const host = makeHost();
    const data = await callAssign(host, {
      character: 'ch_kimi', prompt: '隔离执行', workspace: { base_ref: 'master', retain: false },
    });
    expect(data.workspace).toEqual({
      base_ref: 'master', branch: `stratix/${data.task_id}`, retain: false,
      allowed_paths: ['src'], forbidden_paths: [], verification_commands: ['npm test'],
    });
    expect(store.getState().tasks?.[0]?.workspace).toEqual({
      baseRef: 'master', retain: false,
      delivery: { allowedPaths: ['src'], forbiddenPaths: [], verificationCommands: ['npm test'] },
    });
    await expect(callStatus(host, { task_id: data.task_id })).resolves.toMatchObject({
      workspace: data.workspace,
    });

    await expect(callAssign(host, {
      character: 'ch_kimi', prompt: '坏参数', workspace: { retain: 'yes' },
    })).rejects.toMatchObject({ code: 'invalid_arguments' });
  });

  it('idle / 输出预算越界 → invalid_arguments，且零派单副作用', async () => {
    const host = makeHost();
    for (const args of [
      { idle_timeout_ms: -1 },
      { idle_timeout_ms: 3_600_001 },
      { max_output_events: -1 },
      { max_output_events: 1_000_001 },
    ]) {
      try {
        await callAssign(host, { character: 'ch_kimi', prompt: '越界护栏', ...args });
        throw new Error('应当抛错');
      } catch (error) {
        expect((error as McpToolError).code).toBe('invalid_arguments');
      }
    }
    expect(store.getState().tasks ?? []).toHaveLength(0);
  });

  it('origin 缺省记 mcp，显式传 agent 记 agent，显式传 ui 被拒', async () => {
    const host = makeHost();

    const defaulted = await callAssign(host, { character: 'ch_kimi', prompt: '单子 A' });
    expect(defaulted.origin).toBe('mcp');

    const explicit = await callAssign(host, {
      character: 'ch_kimi',
      prompt: '单子 B',
      origin: 'agent',
    });
    expect(explicit.origin).toBe('agent');

    await expect(
      callAssign(host, { character: 'ch_kimi', prompt: '单子 C', origin: 'ui' })
    ).rejects.toBeInstanceOf(McpToolError);

    try {
      await callAssign(host, { character: 'ch_kimi', prompt: '单子 D', origin: 'ui' });
      throw new Error('应当抛错');
    } catch (error) {
      expect((error as McpToolError).code).toBe('invalid_arguments');
    }
  });

  it('timeout_ms=1800000 随命令落到任务，回执回显实际值', async () => {
    const host = makeHost();
    const data = await callAssign(host, {
      character: 'ch_kimi',
      prompt: '跑一单长代码修复',
      timeout_ms: 1_800_000,
    });

    expect(data.timeout_ms).toBe(1_800_000);
    expect(store.getState().tasks?.find((task) => task.id === data.task_id)?.timeoutMs).toBe(1_800_000);
    expect(taskAssignTool.inputSchema.properties?.timeout_ms).toMatchObject({
      minimum: 1000,
      maximum: 3_600_000,
      default: 600_000,
    });
  });

  it('timeout_ms 越界 → invalid_arguments，且零派单副作用', async () => {
    const host = makeHost();
    for (const timeoutMs of [999, 3_600_001]) {
      try {
        await callAssign(host, { character: 'ch_kimi', prompt: '越界超时', timeout_ms: timeoutMs });
        throw new Error('应当抛错');
      } catch (error) {
        expect((error as McpToolError).code).toBe('invalid_arguments');
      }
    }
    expect(store.getState().tasks ?? []).toHaveLength(0);
  });

  it('origin 显式传 mcp 也合法（与缺省同义；schema 的 default 必须在 enum 内）', async () => {
    const host = makeHost();

    const explicit = await callAssign(host, {
      character: 'ch_kimi',
      prompt: '显式标 mcp 的单子',
      origin: 'mcp',
    });
    expect(explicit.origin).toBe('mcp');
  });

  it('角色不在档 → unknown_character；未绑 agent → character_unbound', async () => {
    const host = makeHost();

    await expect(
      callAssign(host, { character: 'ch_ghost', prompt: '干活' })
    ).rejects.toBeInstanceOf(McpToolError);

    try {
      await callAssign(host, { character: 'ch_ghost', prompt: '干活' });
      throw new Error('应当抛错');
    } catch (error) {
      expect((error as McpToolError).code).toBe('unknown_character');
    }

    const unboundStore = makeStore({
      characters: [
        {
          id: 'ch_kimi',
          name: 'Kimi',
          persona: '',
          level: 1,
          experience: 0,
          agentKind: null,
        },
      ],
    });
    const unboundHost = createCoreMcpHost({
      store: unboundStore,
      dispatch: emitCommand,
    });
    try {
      await callAssign(unboundHost, { character: 'ch_kimi', prompt: '干活' });
      throw new Error('应当抛错');
    } catch (error) {
      expect((error as McpToolError).code).toBe('character_unbound');
    }
  });

  it('角色离线 → character_offline（可重试），不落到任务里', async () => {
    const offlineStore = makeStore({
      units: [
        {
          id: 'unit_kimi',
          name: 'Kimi',
          status: 'idle',
          missionId: null,
          power: 0,
          characterId: 'ch_kimi',
          online: false,
        },
      ],
    });
    const host = createCoreMcpHost({ store: offlineStore, dispatch: emitCommand });

    try {
      await callAssign(host, { character: 'ch_kimi', prompt: '干活' });
      throw new Error('应当抛错');
    } catch (error) {
      expect((error as McpToolError).code).toBe('character_offline');
      expect((error as McpToolError).retryable).toBe(true);
    }
    expect(offlineStore.getState().tasks ?? []).toHaveLength(0);
  });

  it('命令没人接管时如实报 internal_error，不假装派单成功', async () => {
    // dispatch 换成空实现 = 总线无人消费这条命令（模拟"本进程没挂 core 运行时"）。
    const host = makeHost({ dispatch: () => { /* 无人消费 */ } });

    try {
      await callAssign(host, { character: 'ch_kimi', prompt: '干活' });
      throw new Error('应当抛错');
    } catch (error) {
      expect((error as McpToolError).code).toBe('internal_error');
    }
  });

  it('include_output=false 回摘要，true 回全文（全文不可得时回落摘要并标 truncated）', async () => {
    const host = makeHost();
    const assigned = await callAssign(host, { character: 'ch_kimi', prompt: '干活' });

    // 走 core 状态机把任务推到终态（queued → running → completed）。
    const manager = createTaskManager({ store });
    manager.startTask(assigned.task_id);
    manager.completeTask(assigned.task_id, '这是一次执行结果的摘要');

    const summaryView = await callStatus(host, { task_id: assigned.task_id });
    expect(summaryView.status).toBe('completed');
    expect(summaryView.output).toBe('这是一次执行结果的摘要');
    expect(summaryView.output_truncated).toBe(false);
    expect(summaryView.started_at).not.toBeNull();
    expect(summaryView.ended_at).not.toBeNull();
    expect(summaryView.poll).toEqual({
      tool: 'stratix_task_status',
      args: { task_id: assigned.task_id },
    });

    // 库里没有全文 → 回摘要并如实标出"这是截断的"。
    const missingFull = await callStatus(host, {
      task_id: assigned.task_id,
      include_output: true,
    });
    expect(missingFull.output).toBe('这是一次执行结果的摘要');
    expect(missingFull.output_truncated).toBe(true);

    // 库里有全文 → 回全文。
    fullOutputs.set(assigned.task_id, '全文：包含 SQLite 里才有的执行明细');
    const fullView = await callStatus(host, {
      task_id: assigned.task_id,
      include_output: true,
    });
    expect(fullView.output).toBe('全文：包含 SQLite 里才有的执行明细');
    expect(fullView.output_truncated).toBe(false);
  });

  it('任务不存在 → task_not_found', async () => {
    const host = makeHost();
    try {
      await callStatus(host, { task_id: 'task_ghost' });
      throw new Error('应当抛错');
    } catch (error) {
      expect((error as McpToolError).code).toBe('task_not_found');
    }
  });

  it('同一 idempotencyKey 重复派单返回原 task id，core 只建单一次', async () => {
    const host = makeHost({ findTaskByIdempotencyKey: async () => null });
    const first = await callAssign(host, {
      character: 'ch_kimi', prompt: '只执行一次', idempotencyKey: 'req-20261204-1',
    });
    const second = await callAssign(host, {
      character: 'ch_kimi', prompt: '只执行一次', idempotencyKey: 'req-20261204-1',
    });
    expect(second.task_id).toBe(first.task_id);
    expect(first.idempotent_replay).toBe(false);
    expect(second.idempotent_replay).toBe(true);
    expect(second.idempotency_key).toBe('req-20261204-1');
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  // ── mission_id 存在性校验（@since v3.8 / task_143）──
  it('mission_id 不存在 → mission_not_found（不可重试 + hint 指路），零副作用', async () => {
    const host = makeHost();
    const before = store.getState().tasks ?? [];

    try {
      await callAssign(host, {
        character: 'ch_kimi',
        prompt: '挂在一个不存在的编组任务上',
        mission_id: 'mission_R1_ID',
      });
      throw new Error('应当抛错');
    } catch (error) {
      const failure = error as McpToolError;
      expect(failure.code).toBe('mission_not_found');
      expect(failure.retryable).toBe(false);
      // hint 必须指向"真 id 从哪来"（mission_create 回执 / snapshot），不是一句"参数错了"。
      expect(failure.hint).toContain('stratix_mission_create');
      expect(failure.hint).toContain('stratix_world_snapshot');
    }

    // 零副作用：一条单都没建（不建任务 = 不派 CLI）。
    expect(store.getState().tasks ?? []).toHaveLength(before.length);
  });

  it('mission_id 存在 → 派单落地，回执回显该 id（真链路不回归）', async () => {
    const withMission = makeStore({
      missions: [
        { id: 'mission_ok_1', title: '真编组', phase: 'running', unitIds: [], createdAt: 1 },
      ],
    });
    const runtime = createCoreRuntime({ store: withMission });
    const stop = runtime.start();
    try {
      const host = createCoreMcpHost({ store: withMission, dispatch: emitCommand });
      const data = await callAssign(host, {
        character: 'ch_kimi',
        prompt: '挂在真编组上的单',
        mission_id: 'mission_ok_1',
      });
      expect(data.mission_id).toBe('mission_ok_1');
      // 真的挂上去了（core 状态里的 missionId 与回执一致 —— 不是回执自说自话）。
      expect(withMission.getState().tasks?.find((task) => task.id === data.task_id)?.missionId).toBe(
        'mission_ok_1'
      );
    } finally {
      stop();
    }
  });

  // ── 顶层未知字段运行期拒收（task_201_05 事故回归；task_201_06 起改经统一 schema 门验证：
  //    词表检查已从 handler 收敛到注册表的统一门，测试必须从统一入口进来才打得着那道门）──
  it('未知字段 missionId → 统一门 invalid_arguments，零副作用（事故原样复现：mission 不动、不建单）', async () => {
    // 事故现场：编组任务在跑，调用方把 mission_id 手滑成 camelCase 的 missionId。
    const withMission = makeStore({
      missions: [
        { id: 'mission_live_1', title: '在跑的编组', phase: 'running', unitIds: [], createdAt: 1 },
      ],
    });
    const runtime = createCoreRuntime({ store: withMission });
    const stop = runtime.start();
    try {
      const host = createCoreMcpHost({ store: withMission, dispatch: emitCommand });
      const envelope = await callAssignViaGate(host, {
        character: 'ch_kimi',
        prompt: '手滑传了 camelCase 关联键',
        missionId: 'mission_live_1',
      });
      expect(envelope).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
      const failure = (envelope as { ok: false; error: { code: string; message: string; hint: string } }).error;
      expect(failure.message).toContain('missionId');
      // 话术要把调用方引回正确的键（mission_id 在合法词表里），不是一句干巴巴的"参数错了"。
      expect(failure.hint).toContain('mission_id');
      // 零副作用铁律：一条单都没建（不建任务 = 不派 CLI），mission 原样未动。
      expect(withMission.getState().tasks ?? []).toEqual([]);
      expect(withMission.getState().missions?.[0]).toMatchObject({
        id: 'mission_live_1',
        phase: 'running',
      });
    } finally {
      stop();
    }
  });

  it('其余未知字段（含 camelCase 变体家族）经统一门一律 invalid_arguments，不做静默兼容', async () => {
    const host = makeHost();
    for (const unknownKey of [
      'timeoutMs',
      'idleTimeoutMs',
      'maxOutputEvents',
      'allowedpaths',
      'missionID',
      'foo',
    ]) {
      const envelope = await callAssignViaGate(host, {
        character: 'ch_kimi', prompt: '带私货字段', [unknownKey]: 1,
      });
      expect(envelope).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
      // 报错指名道姓是哪个字段（调用方不用猜哪个键出了问题）。
      expect((envelope as { ok: false; error: { message: string } }).error.message).toContain(unknownKey);
    }
    expect(store.getState().tasks ?? []).toEqual([]);
  });

  it('统一 schema 门不拦合法调用：全字段与 idempotencyKey / idempotency_key 双别名经同一门放行（task_201_06）', async () => {
    // 幂等键走内存查重：显式给空持久层（与既有幂等用例同做法），隔离测试不碰 SQLite。
    const host = makeHost({ findTaskByIdempotencyKey: async () => null });
    const fullFields = {
      character: 'ch_kimi',
      prompt: '统一门放行的全字段合同',
      mission_id: null,
      timeout_ms: 1_100_000,
      idle_timeout_ms: 90_000,
      max_output_events: 300,
      workspace: { base_ref: 'HEAD', branch: 'stratix/gate', retain: true },
      allowedPaths: ['src/app'],
      forbiddenPaths: [],
      verificationCommands: ['npm test'],
      origin: 'agent',
      driver: 'driver_gate',
    };
    // camelCase 幂等键路径（显式双别名合同的一侧 —— 与 missionId 手滑不同类，不得误伤）。
    const viaCamel = await callAssignViaGate(host, { ...fullFields, idempotencyKey: 'req-gate-camel' });
    expect(viaCamel.ok).toBe(true);
    expect((viaCamel as { data: AssignData }).data).toMatchObject({
      status: 'queued',
      origin: 'agent',
      idempotency_key: 'req-gate-camel',
      driver: 'driver_gate',
    });
    // snake_case 别名路径。
    const viaSnake = await callAssignViaGate(host, { ...fullFields, idempotency_key: 'req-gate-snake' });
    expect(viaSnake.ok).toBe(true);
    expect((viaSnake as { data: AssignData }).data).toMatchObject({
      status: 'queued',
      idempotency_key: 'req-gate-snake',
    });
    expect(store.getState().tasks ?? []).toHaveLength(2);
  });

  it('合法全字段一次传入 → 全部生效落地（白名单不漏任何真实字段）', async () => {
    // 幂等键走内存查重：显式给空持久层（与幂等用例同一做法），隔离测试不碰 SQLite。
    const host = makeHost({ findTaskByIdempotencyKey: async () => null });
    const data = await callAssign(host, {
      character: 'ch_kimi',
      prompt: '全字段合同',
      mission_id: null,
      timeout_ms: 1_200_000,
      idle_timeout_ms: 120_000,
      max_output_events: 500,
      workspace: { base_ref: 'HEAD', branch: 'stratix/custom', retain: false },
      allowedPaths: ['src/app'],
      forbiddenPaths: ['src/app/secret.ts'],
      verificationCommands: ['npm test'],
      origin: 'agent',
      idempotency_key: 'req-full-fields-1', // snake_case 别名路径（camelCase 路径由幂等用例覆盖）
      driver: 'driver_alpha',
    });
    expect(data).toMatchObject({
      status: 'queued',
      mission_id: null,
      timeout_ms: 1_200_000,
      idle_timeout_ms: 120_000,
      max_output_events: 500,
      origin: 'agent',
      idempotency_key: 'req-full-fields-1',
      idempotent_replay: false,
      driver: 'driver_alpha',
    });
    expect(data.workspace).toEqual({
      base_ref: 'HEAD',
      branch: 'stratix/custom',
      retain: false,
      allowed_paths: ['src/app'],
      forbidden_paths: ['src/app/secret.ts'],
      verification_commands: ['npm test'],
    });
    const stored = store.getState().tasks?.find((item) => item.id === data.task_id);
    expect(stored).toMatchObject({
      timeoutMs: 1_200_000,
      idleTimeoutMs: 120_000,
      maxOutputEvents: 500,
      driver: 'driver_alpha',
    });
    // mission_id 显式 null = 无关联：core 不落 missionId 键（与 idleTimeoutMs 缺省同一约定，
    // 回执侧归一为 null —— 见上方回执断言）。
    expect(stored).not.toHaveProperty('missionId');
  });

  it('mission 关联存活到终态：completed 后 missionId 仍在任务记录上（app 层终态回报链的钥匙不丢）', async () => {
    const withMission = makeStore({
      missions: [
        { id: 'mission_ok_flow', title: '等回报的编组', phase: 'running', unitIds: [], createdAt: 1 },
      ],
    });
    const runtime = createCoreRuntime({ store: withMission });
    const stop = runtime.start();
    try {
      const host = createCoreMcpHost({ store: withMission, dispatch: emitCommand });
      const data = await callAssign(host, {
        character: 'ch_kimi',
        prompt: '挂在编组上的单，跑完要回报',
        mission_id: 'mission_ok_flow',
      });
      // 走 core 状态机推到终态（queued → running → completed）——
      // app 层回报链（task-service 的 onMissionSettled：completed→completeMission）读的
      // 就是这份记录的 missionId；camelCase 事故的后果正是这个键为空、回报链哑火。
      const manager = createTaskManager({ store: withMission });
      manager.startTask(data.task_id);
      manager.completeTask(data.task_id, '干完了');
      const settled = withMission.getState().tasks?.find((item) => item.id === data.task_id);
      expect(settled?.status).toBe('completed');
      expect(settled?.missionId).toBe('mission_ok_flow');
    } finally {
      stop();
    }
  });

  it('prompt 为空 / 超长 → invalid_arguments', async () => {
    const host = makeHost();
    await expect(callAssign(host, { character: 'ch_kimi', prompt: '   ' })).rejects.toBeInstanceOf(
      McpToolError
    );
    await expect(
      callAssign(host, { character: 'ch_kimi', prompt: 'x'.repeat(20001) })
    ).rejects.toBeInstanceOf(McpToolError);
  });
});

describe('stratix_task_cancel', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
  });

  afterEach(() => {
    stopRuntime();
  });

  const makeHost = (overrides: Partial<CoreMcpHostOptions> = {}): McpHost =>
    createCoreMcpHost({ store, dispatch: emitCommand, ...overrides });

  it('queued 相位可取消：回执带落点、前相位与查法', async () => {
    const host = makeHost();
    const assigned = await callAssign(host, { character: 'ch_kimi', prompt: '派错了的单' });

    const data = await callCancel(host, { task_id: assigned.task_id });
    expect(data.task_id).toBe(assigned.task_id);
    expect(data.status).toBe('cancelled');
    expect(data.previous_status).toBe('queued');
    expect(data.output).toBe('任务在排队时被取消');
    expect(data.poll).toEqual({
      tool: 'stratix_task_status',
      args: { task_id: assigned.task_id },
    });

    // 真的取消了：core 世界态里的相位是 cancelled。
    expect(store.getState().tasks?.find((task) => task.id === assigned.task_id)?.status).toBe(
      'cancelled'
    );
  });

  it('running 相位：不再 task_not_cancellable，改走受控停止（task_252）', async () => {
    const host = makeHost();
    const assigned = await callAssign(host, { character: 'ch_kimi', prompt: '在跑的单' });

    // 走 core 状态机把任务推到 running（queued → running）。
    const manager = createTaskManager({ store });
    manager.startTask(assigned.task_id);

    try {
      await callCancel(host, { task_id: assigned.task_id });
      throw new Error('应当抛错');
    } catch (error) {
      // 不再是"排队口径"的 task_not_cancellable：这个 host 没有执行环（没有 stopTask 端口），
      // 如实报 internal_error —— 不能只改状态而让进程继续跑。
      expect((error as McpToolError).code).toBe('internal_error');
    }
    // 状态没被改写（停不掉就不假装停了）。
    expect(store.getState().tasks?.find((task) => task.id === assigned.task_id)?.status).toBe(
      'running'
    );
  });

  it('终态不可取消：重复取消被状态机拒绝（幂等要求）', async () => {
    const host = makeHost();
    const assigned = await callAssign(host, { character: 'ch_kimi', prompt: '取消两次的单' });
    await callCancel(host, { task_id: assigned.task_id });

    try {
      await callCancel(host, { task_id: assigned.task_id });
      throw new Error('应当抛错');
    } catch (error) {
      expect((error as McpToolError).code).toBe('task_not_cancellable');
    }
    // 不会造出第二个实体。
    expect(store.getState().tasks).toHaveLength(1);
  });

  it('任务不存在 → task_not_found', async () => {
    const host = makeHost();
    try {
      await callCancel(host, { task_id: 'task_ghost' });
      throw new Error('应当抛错');
    } catch (error) {
      expect((error as McpToolError).code).toBe('task_not_found');
    }
  });

  it('命令没人接管时如实报 internal_error（不假装取消成功）', async () => {
    // 先用正常通道派一条单（真的落进状态），再换一条没人消费的通道去取消。
    const assigned = await callAssign(makeHost(), { character: 'ch_kimi', prompt: '没人接的单' });

    const deadHost = makeHost({ dispatch: () => { /* 无人消费 */ } });
    try {
      await callCancel(deadHost, { task_id: assigned.task_id });
      throw new Error('应当抛错');
    } catch (error) {
      expect((error as McpToolError).code).toBe('internal_error');
    }
    // 任务仍在排队（没被"假装"取消）。
    expect(store.getState().tasks?.find((task) => task.id === assigned.task_id)?.status).toBe(
      'queued'
    );
  });
});

// ============================================================================
// 受控停止在跑的任务（task_252）
// ============================================================================

/**
 * 受控停止的真执行环夹具：core 运行时 + 真 task manager + **真 task-service**
 * （transport 挂起到被 abort ⇒ 复刻 cli-transport 的终止路径）。
 *
 * why 用真执行环而不是打桩 stopTask 端口：停止这件事的成败全在
 *   「abort → transport 收尾 → 任务终态 → 队列继续」这条链上 ——
 *   打桩端口只能证明"工具调了端口"，证明不了"worker 真的停了"。
 */
describe('stratix_task_cancel：受控停止在跑的任务（task_252）', () => {
  interface StopHarness {
    readonly host: McpHost;
    readonly store: CoreStore;
    readonly manager: ReturnType<typeof createTaskManager>;
    /** 终态回流记录（每条任务恰好一条）。 */
    readonly settled: TaskPersistRecord[];
    /** 停止口的调用记录（评估自循环边界那条用它证明"没被调用"）。 */
    readonly stopCalls: Array<{ taskId: string; reason: string }>;
    stop(): void;
  }

  function makeStopHarness(options: {
    /** 角色所属副本（缺省 = 默认沙盒）。 */
    readonly characterInstanceId?: string;
    /** 角色的活跃 driver（缺省 = 不接管 ⇒ 活跃 driver 仍是内置副驾）。 */
    readonly activeDriver?: string;
    /**
     * 任务结果读口（评估自循环状态从那儿读）。
     *
     * 缺省 = **读口在、明确回报没有自循环**（与生产同形：生产组合根同时挂 taskResults 与
     * stopTask）⇒ 普通停止放行。
     * `'absent'` = 宿主没挂读口；`'broken'` = 读口抛错 ⇒ 两者都**无法确认**有没有进行中的
     * 自循环 ⇒ fail-closed（task_252 R2：确认不了就不停）。
     */
    readonly taskResults?: TaskResultService | 'absent' | 'broken';
    /** plan-first 人设 ⇒ 计划轮结束即挂起（awaiting_approval）。 */
    readonly planFirst?: boolean;
  } = {}): StopHarness {
    const character = {
      id: 'ch_kimi',
      name: 'Kimi',
      persona: options.planFirst ? '你是 Kimi\n# 行为规则 RULES\n- 先出计划，经批准后再执行' : '你是 Kimi',
      level: 7,
      experience: 120,
      agentKind: 'kimi' as const,
      ...(options.characterInstanceId ? { instanceId: options.characterInstanceId } : {}),
    };
    const store = makeStore({ characters: [character] });
    const runtime = createCoreRuntime({ store });
    const stopRuntime = runtime.start();
    const manager = createTaskManager({ store });
    const settled: TaskPersistRecord[] = [];
    const taskService = createTaskService({
      getState: () => store.getState(),
      taskManager: manager,
      createTransport: () => ({
        spawn: (_prompt: string, spawnOptions?: SpawnOptions): AsyncIterable<TransportEvent> => ({
          async *[Symbol.asyncIterator](): AsyncIterator<TransportEvent> {
            if (options.planFirst) {
              // 计划轮：吐计划 + PLAN_WAIT ⇒ 任务挂起等批准（无 CLI 在跑）。
              yield { type: 'message', text: '一、摸底。\nPLAN_WAIT\n' };
              yield { type: 'done', exitCode: 0, text: '一、摸底。\nPLAN_WAIT\n', sessionId: 'sess-1' };
              return;
            }
            yield { type: 'message', text: '开工了' };
            const signal = spawnOptions?.signal;
            if (!signal) return;
            await new Promise<void>((resolve) => {
              if (signal.aborted) {
                resolve();
                return;
              }
              signal.addEventListener('abort', () => resolve(), { once: true });
            });
            yield { type: 'error', message: '调用被取消，已终止进程', code: 'aborted' };
          },
        }),
      }),
      onTaskSettled: (record) => settled.push(record),
    });
    const stopService = taskService.start();
    const drivers = createTaskDriverService();
    if (options.activeDriver) drivers.claim(DEFAULT_INSTANCE_ID, options.activeDriver);
    const stopCalls: Array<{ taskId: string; reason: string }> = [];
    // 读口装配（task_252 R2）：默认「读口在、明确没有自循环」⇒ 放行；
    // 'absent' = 没挂读口；'broken' = 读口抛错 ⇒ 两者都无法确认 ⇒ fail-closed。
    const taskResultsPort = options.taskResults === undefined
      ? makeTaskResults()
      : options.taskResults === 'absent'
        ? undefined
        : options.taskResults === 'broken'
          ? makeTaskResults({ get: async () => { throw new Error('读口炸了'); } })
          : options.taskResults;
    const host = createCoreMcpHost({
      store,
      dispatch: emitCommand,
      drivers,
      defaultDriver: DEFAULT_EXTERNAL_TASK_DRIVER,
      stopTask: (taskId, reason) => {
        stopCalls.push({ taskId, reason });
        return taskService.stopTask(taskId, reason);
      },
      ...(taskResultsPort ? { taskResults: taskResultsPort } : {}),
    });
    return {
      host,
      store,
      manager,
      settled,
      stopCalls,
      stop: () => {
        stopService();
        stopRuntime();
      },
    };
  }

  /** 让微任务跑几拍（执行环是 fire-and-forget 的异步链路）。 */
  async function flush(times = 24): Promise<void> {
    for (let i = 0; i < times; i += 1) await Promise.resolve();
  }

  /** 调用取消工具并断言它**失败**（拿错误码）。 */
  async function callCancelExpectError(
    host: McpHost,
    args: Record<string, unknown>,
  ): Promise<McpToolError> {
    try {
      await taskCancelTool.handler(args, host);
    } catch (error) {
      expect(error).toBeInstanceOf(McpToolError);
      return error as McpToolError;
    }
    throw new Error('应当抛错');
  }

  it('running 相位：受控停止（不再 task_not_cancellable）→ abort → 收尾 → 终态 failed', async () => {
    const h = makeStopHarness({ activeDriver: DEFAULT_EXTERNAL_TASK_DRIVER });
    const task = h.manager.assignTask({ characterId: 'ch_kimi', prompt: '跑很久的活' });
    expect(task).not.toBeNull();
    await flush();
    expect(h.store.getState().tasks!.find((t) => t.id === task!.id)?.status).toBe('running');

    const data = await callCancel(h.host, { task_id: task!.id });
    expect(data.stopped).toBe(true);
    expect(data.previous_status).toBe('running');
    expect(data.idempotent).toBe(false);
    expect(data.reason).toContain(DEFAULT_EXTERNAL_TASK_DRIVER);
    // 回执带的是**终态**（停止是异步收尾 ⇒ 工具侧有界等它落下来，最多 3s）。
    expect(data.status).toBe('failed');
    expect(data.output).toContain('已中断：');

    await flush();
    const stored = h.store.getState().tasks!.find((t) => t.id === task!.id);
    expect(stored?.status).toBe('failed');
    expect(stored?.output).toContain('已中断：');
    // 收尾恰好一次
    expect(h.settled).toHaveLength(1);
    h.stop();
  });

  it('无权 driver → driver_not_active（不是活跃编排者就停不了）', async () => {
    const h = makeStopHarness({ activeDriver: 'someone:else' });
    const task = h.manager.assignTask({ characterId: 'ch_kimi', prompt: '跑很久的活' });
    await flush();

    const error = await callCancelExpectError(h.host, { task_id: task!.id });
    expect(error.code).toBe('driver_not_active');
    expect(error.retryable).toBe(false);
    // 停止口压根没被调用 ⇒ 任务没被碰
    expect(h.stopCalls).toHaveLength(0);
    expect(h.store.getState().tasks!.find((t) => t.id === task!.id)?.status).toBe('running');
    h.stop();
  });

  it('跨副本的任务 → task_not_found（别的项目的活儿不归这个 driver 管）', async () => {
    const h = makeStopHarness({
      characterInstanceId: 'proj_other',
      activeDriver: DEFAULT_EXTERNAL_TASK_DRIVER,
    });
    const task = h.manager.assignTask({ characterId: 'ch_kimi', prompt: '别的项目在跑的活' });
    await flush();

    const error = await callCancelExpectError(h.host, { task_id: task!.id });
    expect(error.code).toBe('task_not_found');
    expect(h.stopCalls).toHaveLength(0);
    expect(h.store.getState().tasks!.find((t) => t.id === task!.id)?.status).toBe('running');
    h.stop();
  });

  it('重复停止幂等：第二次回 idempotent=true，且只收尾一次', async () => {
    const h = makeStopHarness({ activeDriver: DEFAULT_EXTERNAL_TASK_DRIVER });
    const task = h.manager.assignTask({ characterId: 'ch_kimi', prompt: '跑很久的活' });
    await flush();

    const first = await callCancel(h.host, { task_id: task!.id });
    expect(first.idempotent).toBe(false);
    const second = await callCancel(h.host, { task_id: task!.id });
    expect(second.idempotent).toBe(true);
    expect(second.stopped).toBe(true);

    await flush();
    // 只收尾一次（不双 settle）
    expect(h.settled).toHaveLength(1);
    expect(h.store.getState().tasks!.find((t) => t.id === task!.id)?.status).toBe('failed');
    h.stop();
  });

  it('awaiting_approval：受控停止 → 释放审批占位 → 终态 failed（无 CLI 在跑也不假停）', async () => {
    const h = makeStopHarness({ activeDriver: DEFAULT_EXTERNAL_TASK_DRIVER, planFirst: true });
    const task = h.manager.assignTask({ characterId: 'ch_kimi', prompt: '先出计划' });
    await flush();
    expect(h.store.getState().tasks!.find((t) => t.id === task!.id)?.status).toBe('awaiting_approval');

    const data = await callCancel(h.host, { task_id: task!.id });
    expect(data.stopped).toBe(true);
    expect(data.previous_status).toBe('awaiting_approval');
    await flush();
    expect(h.store.getState().tasks!.find((t) => t.id === task!.id)?.status).toBe('failed');
    h.stop();
  });

  it('挂着进行中的评估自循环 → 拒绝普通停止（自循环的停止仍走既有 evaluation halt）', async () => {
    const taskResults = makeTaskResults({ evaluation: { status: 'running' } });
    const h = makeStopHarness({
      activeDriver: DEFAULT_EXTERNAL_TASK_DRIVER,
      taskResults,
    });
    const task = h.manager.assignTask({ characterId: 'ch_kimi', prompt: '跑很久的活' });
    await flush();

    const error = await callCancelExpectError(h.host, { task_id: task!.id });
    expect(error.code).toBe('task_not_cancellable');
    expect(error.message).toContain('评估自循环');
    // 停止口没被调用 ⇒ 普通取消**没有冒名**自循环的停止
    expect(h.stopCalls).toHaveLength(0);
    expect(h.store.getState().tasks!.find((t) => t.id === task!.id)?.status).toBe('running');
    h.stop();
  });

  it('自循环读口抛错 → fail-closed：拒绝停止（internal_error），停止口零调用', async () => {
    // 首轮口径是"读不到就不拒"（读口抛错 = 当作没查到自循环）⇒ 读口一坏，普通停止照放行
    // ⇒ 自循环还在跑、父任务被打死 ⇒ 半截现场。现在读口明确回报"不知道"就不放行。
    const h = makeStopHarness({
      activeDriver: DEFAULT_EXTERNAL_TASK_DRIVER,
      taskResults: 'broken',
    });
    const task = h.manager.assignTask({ characterId: 'ch_kimi', prompt: '跑很久的活' });
    await flush();
    expect(h.store.getState().tasks!.find((t) => t.id === task!.id)?.status).toBe('running');

    const error = await callCancelExpectError(h.host, { task_id: task!.id });
    expect(error.code).toBe('internal_error');
    // 可读：说清是"读口不可用"，不是"停不掉"
    expect(error.message).toContain('读口不可用');
    expect(error.hint).toContain('evaluation halt');
    // 停止口**零调用** ⇒ 任务没被碰
    expect(h.stopCalls).toHaveLength(0);
    expect(h.store.getState().tasks!.find((t) => t.id === task!.id)?.status).toBe('running');
    h.stop();
  });

  it('自循环读口缺席（宿主没挂 taskResults）→ 同样 fail-closed：停止口零调用', async () => {
    const h = makeStopHarness({
      activeDriver: DEFAULT_EXTERNAL_TASK_DRIVER,
      taskResults: 'absent',
    });
    const task = h.manager.assignTask({ characterId: 'ch_kimi', prompt: '跑很久的活' });
    await flush();

    const error = await callCancelExpectError(h.host, { task_id: task!.id });
    expect(error.code).toBe('internal_error');
    expect(error.message).toContain('读口不可用');
    expect(h.stopCalls).toHaveLength(0);
    expect(h.store.getState().tasks!.find((t) => t.id === task!.id)?.status).toBe('running');
    h.stop();
  });

  it('读口明确回报没有自循环 → 放行（普通停止照走）', async () => {
    const h = makeStopHarness({
      activeDriver: DEFAULT_EXTERNAL_TASK_DRIVER,
      taskResults: makeTaskResults({ evaluation: null }),
    });
    const task = h.manager.assignTask({ characterId: 'ch_kimi', prompt: '跑很久的活' });
    await flush();

    const data = await callCancel(h.host, { task_id: task!.id });
    expect(data.stopped).toBe(true);
    expect(h.stopCalls).toHaveLength(1);
    await flush();
    expect(h.store.getState().tasks!.find((t) => t.id === task!.id)?.status).toBe('failed');
    h.stop();
  });

  it('本进程没有执行环 → internal_error（如实说清，绝不假装停掉了）', async () => {
    const store = makeStore();
    const runtime = createCoreRuntime({ store });
    const stopRuntime = runtime.start();
    const manager = createTaskManager({ store });
    const task = manager.assignTask({ characterId: 'ch_kimi', prompt: '跑很久的活' });
    manager.startTask(task!.id);

    // 这个宿主**同时缺** taskResults 与 stopTask ⇒ 走既有的「无执行环」错误，
    // 不是新增的"读口不可用"分支（不新增状态 / 不新增工具）。
    const host = createCoreMcpHost({ store, dispatch: emitCommand });
    const error = await callCancelExpectError(host, { task_id: task!.id });
    expect(error.code).toBe('internal_error');
    expect(error.message).toContain('执行环');
    // 状态没被改写
    expect(store.getState().tasks!.find((t) => t.id === task!.id)?.status).toBe('running');
    stopRuntime();
  });
});
