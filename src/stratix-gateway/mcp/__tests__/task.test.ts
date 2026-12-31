/**
 * 文件职责：`stratix_task_assign` / `stratix_task_status` / `stratix_task_cancel` 的单测 ——
 *   受理回执、origin 标注、守门前置、include_output 两档、排队取消的相位限制。
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ core 总线（emitCommand）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 派单必须真的过一遍 core 状态机（否则测的是"回执长得对"，不是"派单真的发生了"）；
 *   2. 不复用全局 worldStore —— 每个用例一份隔离的 store，跑完即弃。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { GOAL_TITLE_MAX, PARENT_CANCEL_TASK_OUTPUT_PREFIX } from '@stratix-rts/task-engine';

import { emitCommand, onWorldEvent } from '../../../core/bus';
import { DEFAULT_WIRING_SCOPE_PATHS } from '../../../core/dispatch';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import { createTaskManager } from '../../../core/task';
import { DEFAULT_EXTERNAL_TASK_DRIVER } from '../../../core/task';
import { DEFAULT_INSTANCE_ID, MAX_TASK_PROMPT_LEN, MAX_TASKS, type AgentKind, type CharacterTask, type HudCommand, type WorldState } from '../../../core/types';
import type { PersistedTaskRecord } from '../../../app/services/persistence/task-record-dao';
import type { SpawnOptions, TransportEvent } from '../../../app/services/cli-transport/transport';
import { createTaskDriverService } from '../../../app/services/task-driver';
import type { TaskResultService } from '../../../app/services/task-result';
import { createTaskService, type TaskPersistRecord } from '../../../app/services/task-service';
import { createNodeTaskReferenceFileProbe } from '../../../app/services/task-reference-files-node';
import { ATLAS_COPILOT_MCP_TOOL_NAMES, createAtlasCopilotMcpServer } from '../copilot';
import { createCoreMcpHost, type CoreMcpHostOptions } from '../context';
import { countCodePoints } from '../args';
import { McpToolError, type McpEnvelope } from '../envelope';
import { createDefaultMcpServer } from '../server';
import { assertToolInputMatchesSchema } from '../validation';
import {
  taskAssignTool,
  taskCancelTool,
  taskResultTool,
  taskStatusTool,
  taskSteerTool,
  MAX_REFERENCE_FILES,
  MAX_REFERENCE_FILE_BYTES,
  MAX_REFERENCE_FILES_TOTAL_BYTES,
} from '../tools/task';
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
  /** 派单方给的目标标题（trim 后）；没给为 null（task_267_02）。 */
  title: string | null;
  mission_id: string | null;
  origin: string;
  timeout_ms: number;
  idle_timeout_ms: number | null;
  /** 受理段窗口回显（@since task_1798591680085_7）：恒带键；没点名 ⇒ null。 */
  provision_timeout_ms: number | null;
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

/**
 * 生效写范围 = 显式条目 + **未被显式盖住**的组合根接线缺省条目（@since task_1797513034002_65）。
 *
 * why 要按「未被显式盖住」筛：显式清单里已有条目盖住某条缺省条目时不再重复追加（幂等）。
 */
function effectiveAllowedPaths(explicit: readonly string[]): string[] {
  const covers = (prefix: string, target: string): boolean =>
    prefix === target || target.startsWith(`${prefix}/`);
  return [
    ...explicit,
    ...DEFAULT_WIRING_SCOPE_PATHS.filter(
      (entry) => !explicit.some((prefix) => covers(prefix, entry)),
    ),
  ];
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
      // baselinePreflight 缺省 fast 会对 npm run typecheck 起临时基线 worktree 实跑；
      // 本用例钉的是合同落库形状（不涉预检语义），显式 off 保持用例聚焦。
      baselinePreflight: 'off',
      verificationCommands: ['npm test', 'npm run typecheck'],
    });
    expect(data.workspace).toMatchObject({
      // 生效写范围 = 显式条目 + 组合根接线缺省条目（@since task_1797513034002_65）。
      allowed_paths: effectiveAllowedPaths(['src/app', 'scripts/tool.py']),
      forbidden_paths: ['src/app/forbidden.ts'],
      verification_commands: ['npm test', 'npm run typecheck'],
    });
    expect(store.getState().tasks?.[0]?.workspace?.delivery).toEqual({
      allowedPaths: effectiveAllowedPaths(['src/app', 'scripts/tool.py']),
      forbiddenPaths: ['src/app/forbidden.ts'],
      verificationCommands: ['npm test', 'npm run typecheck'],
    });
  });

  it('G1 合同只展开结尾 dir/**，其它通配形态点名拒收', async () => {
    const host = makeHost();
    const data = await callAssign(host, {
      character: 'ch_kimi', prompt: '展开目录 glob', workspace: {},
      allowedPaths: ['packages/task-engine/tests/**'],
      forbiddenPaths: ['packages/task-engine/tests/fixtures/**'],
      verificationCommands: ['npm test'],
    });
    expect(data.workspace).toMatchObject({
      // 生效写范围 = 显式条目 + 组合根接线缺省条目（@since task_1797513034002_65）。
      allowed_paths: effectiveAllowedPaths(['packages/task-engine/tests']),
      forbidden_paths: ['packages/task-engine/tests/fixtures'],
    });
    expect(store.getState().tasks?.[0]?.workspace?.delivery).toMatchObject({
      allowedPaths: effectiveAllowedPaths(['packages/task-engine/tests']),
      forbiddenPaths: ['packages/task-engine/tests/fixtures'],
    });

    await expect(taskAssignTool.handler({
      character: 'ch_kimi', prompt: '拒收跨段 glob', workspace: {},
      allowedPaths: ['src/app/*.ts'], forbiddenPaths: [], verificationCommands: ['npm test'],
    }, host)).rejects.toMatchObject({
      code: 'invalid_arguments',
      message: expect.stringContaining('src/app/*.ts'),
      hint: expect.stringContaining('dir/**'),
    });
    expect(store.getState().tasks).toHaveLength(1);
    expect(taskAssignTool.description).toContain('dir/**');
    expect(taskAssignTool.inputSchema.properties?.allowedPaths?.description).toContain('dir/**');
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

    expect(data.idle_timeout_ms).toBe(900000);
    expect(data.max_output_events).toBe(25);
    expect(store.getState().tasks?.find((task) => task.id === data.task_id)).toMatchObject({
      idleTimeoutMs: 900000,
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

  it('provision_timeout_ms 随派单落地（core 快照带 provisionTimeoutMs、回执恒带回显）；缺省无键零变化', async () => {
    const host = makeHost();
    const data = await callAssign(host, {
      character: 'ch_kimi',
      prompt: '受理段窗口放宽的长任务',
      provision_timeout_ms: 300000,
    });

    // 回执恒带（与 idle_timeout_ms 同款）：显式值原样回显。
    expect(data.provision_timeout_ms).toBe(300000);
    // core 快照真的带上了（这是接线的实质：per-task 值要进任务快照，才有后续执行链）。
    expect(store.getState().tasks?.find((task) => task.id === data.task_id)).toMatchObject({
      provisionTimeoutMs: 300000,
    });

    // 缺省（不给键）⇒ 回执 null（恒带键）、core 快照无键 —— 缺省语义零变化钉子。
    const defaulted = await callAssign(host, {
      character: 'ch_kimi',
      prompt: '缺省不带受理段窗口',
    });
    expect(defaulted.provision_timeout_ms).toBeNull();
    expect(
      store.getState().tasks?.find((task) => task.id === defaulted.task_id)
    ).not.toHaveProperty('provisionTimeoutMs');
  });

  it('provision_timeout_ms 越界 → invalid_arguments，零派单副作用', async () => {
    const host = makeHost();
    for (const args of [
      { provision_timeout_ms: 0 },
      { provision_timeout_ms: -1 },
      { provision_timeout_ms: 3_600_001 },
    ]) {
      try {
        await callAssign(host, { character: 'ch_kimi', prompt: '受理段窗口越界护栏', ...args });
        throw new Error('应当抛错');
      } catch (error) {
        expect((error as McpToolError).code).toBe('invalid_arguments');
      }
    }
    expect(store.getState().tasks ?? []).toHaveLength(0);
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
  //    task_1797576437869_4 起拼写归一层在门之前收下划线拼写：`mission_id` 是 `missionId` 的
  //    等价写法（归一成驼峰后进实现）⇒ 事故的正解不是"拒掉它"，而是"关联键真的落库"。
  it('下划线 mission_id 不再被静默忽略 —— 归一成 missionId 后关联键真的落库（task_201_05 事故的正解）', async () => {
    // 事故现场：编组任务在跑，调用方把驼峰关联键手滑成下划线的 mission_id。
    // 事故当时的形态是「键被静默忽略 ⇒ 任务照派、mission 关联键从未落库 ⇒ 父聚合永远等不到终态回报」。
    // 现在的形态：拼写归一层把它归一成 missionId ⇒ 关联键**真的落库**（不是"看着成功其实没生效"）。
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
        prompt: '手滑传了 snake_case 关联键',
        mission_id: 'mission_live_1',
      });
      expect(envelope.ok).toBe(true);
      const data = (envelope as { ok: true; data: AssignData }).data;
      expect(data.mission_id).toBe('mission_live_1');
      // 铁律：关联键真的落到 core 状态里（不是回执自说自话）。
      expect(withMission.getState().tasks?.find((task) => task.id === data.task_id)?.missionId).toBe(
        'mission_live_1',
      );
      // 编组任务原样未动（挂载不改相位）。
      expect(withMission.getState().missions?.[0]).toMatchObject({
        id: 'mission_live_1',
        phase: 'running',
      });
    } finally {
      stop();
    }
  });

  it('真未知字段经统一门一律 invalid_arguments，零副作用（mission 不动、不建单）', async () => {
    // 归一层只认「已声明驼峰键的下划线写法」这一个别名口径 —— 表外的键原样透传，由门拒收。
    const withMission = makeStore({
      missions: [
        { id: 'mission_live_1', title: '在跑的编组', phase: 'running', unitIds: [], createdAt: 1 },
      ],
    });
    const runtime = createCoreRuntime({ store: withMission });
    const stop = runtime.start();
    try {
      const host = createCoreMcpHost({ store: withMission, dispatch: emitCommand });
      for (const unknownKey of ['allowedpaths', 'missionID', 'mission_ids', 'foo']) {
        const envelope = await callAssignViaGate(host, {
          character: 'ch_kimi', prompt: '带私货字段', [unknownKey]: 1,
        });
        expect(envelope).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
        // 报错指名道姓是哪个字段（调用方不用猜哪个键出了问题）。
        expect((envelope as { ok: false; error: { message: string } }).error.message).toContain(unknownKey);
      }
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

  it('已声明键的下划线写法经统一门放行（拼写归一层：timeout_ms / idle_timeout_ms / max_output_events）', async () => {
    const host = makeHost();
    // 下划线拼写是这些键的等价写法 —— 归一成驼峰后真的生效（回执回显生效值）。
    const envelope = await callAssignViaGate(host, {
      character: 'ch_kimi',
      prompt: '下划线拼写的预算参数',
      timeout_ms: 1_100_000,
      idle_timeout_ms: 90_000,
      max_output_events: 300,
    });
    expect(envelope.ok).toBe(true);
    const data = (envelope as { ok: true; data: AssignData }).data;
    expect(data.timeout_ms).toBe(1_100_000);
    expect(data.idle_timeout_ms).toBe(90_000);
    expect(data.max_output_events).toBe(300);
  });

  it('统一 schema 门不拦合法调用：全字段与 idempotencyKey 经同一门放行；下划线拼写 idempotency_key 同样放行（task_201_06 · mcp-interface-layering-r1 · task_1797576437869_4）', async () => {
    // 幂等键走内存查重：显式给空持久层（与既有幂等用例同做法），隔离测试不碰 SQLite。
    const host = makeHost({ findTaskByIdempotencyKey: async () => null });
    const fullFields = {
      character: 'ch_kimi',
      prompt: '统一门放行的全字段合同',
      missionId: null,
      timeoutMs: 1_100_000,
      idleTimeoutMs: 90_000,
      maxOutputEvents: 300,
      workspace: { baseRef: 'HEAD', branch: 'stratix/gate', retain: true },
      allowedPaths: ['src/app'],
      forbiddenPaths: [],
      verificationCommands: ['npm test'],
      origin: 'agent',
      driver: 'driver_gate',
    };
    // 驼峰幂等键（对外口径）。
    const viaCamel = await callAssignViaGate(host, { ...fullFields, idempotencyKey: 'req-gate-camel' });
    expect(viaCamel.ok).toBe(true);
    expect((viaCamel as { data: AssignData }).data).toMatchObject({
      status: 'queued',
      origin: 'agent',
      idempotency_key: 'req-gate-camel',
      driver: 'driver_gate',
    });
    // 下划线拼写：拼写归一层归一成 idempotencyKey ⇒ 同样放行，且幂等键**真的生效**。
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
      idempotencyKey: 'req-full-fields-1', // 直调 handler 走的是实现内部键（幂等键内部口径就是驼峰）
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
      allowed_paths: effectiveAllowedPaths(['src/app']),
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

  // ── task_272：prompt 长度一把尺子（码点）+ core 拒收原因如实透出 ──

  it('星平面字符（😀）按码点算长度：19999 个照常派单成功（此前被 core 按 UTF-16 单元拒收 → 误报 internal_error）', async () => {
    const host = makeHost();
    // 19999 个 emoji = 19999 码点（UTF-16 单元则是 39998）。
    // task_272 之前：工具按码点放行、core 按单元拒收 ⇒ 工具回读发现没落地 ⇒ 误报
    //   internal_error「本进程没有 core 运行时接管这条命令」（排查方向被带偏）。
    // task_272 之后：core 与工具同尺 ⇒ 真落地、真成功。
    // 走真实 MCP 分发路径（统一 schema 门 → handler）：schema 的 maxLength 同样按码点判
    //   （validation.ts 用 countCodePoints），三条路径必须给出同一个结论。
    const envelope = await callAssignViaGate(host, {
      character: 'ch_kimi', prompt: '😀'.repeat(19999),
    });
    if (!envelope.ok) throw new Error(`应当派单成功：${JSON.stringify(envelope.error)}`);
    const data = envelope.data;

    expect(data.status).toBe('queued');
    const tasks = store.getState().tasks ?? [];
    expect(tasks).toHaveLength(1);
    expect(countCodePoints(tasks[0].prompt)).toBe(19999);
    // 没有「core 拒收」的痕迹：不存在 warn 级「任务指令过长」Notice
    expect(
      store.getState().notices.some((n) => n.level === 'warn' && n.text.includes('任务指令过长'))
    ).toBe(false);
  });

  it('core 拒收（派单时发「任务指令过长」Notice 且不建单）→ 工具回 invalid_arguments 并透出 core 原句', async () => {
    // 夹具：模拟 core 的 assignTask 拒收 —— 发一条 warn Notice、不建单。
    // why 用夹具而不是真派单：task_272 之后工具与 core 同尺（都按码点判），
    //   真派单时**工具先拒**（零副作用），core 根本收不到这条命令 ——
    //   「core 拒了但工具没拦住」这个局面只能由夹具制造。
    const rejectText = `任务指令过长（上限 ${MAX_TASK_PROMPT_LEN} 码点）`;
    const host = makeHost({
      dispatch: () => {
        store.pushNotice({
          id: 'notice_core_reject',
          level: 'warn',
          text: rejectText,
          createdAt: Date.now(),
          expiresAt: Date.now() + 60_000,
          source: 'core/task',
        });
      },
    });

    try {
      await callAssign(host, { character: 'ch_kimi', prompt: '干活' });
      throw new Error('应当抛错');
    } catch (error) {
      expect(error).toBeInstanceOf(McpToolError);
      expect((error as McpToolError).code).toBe('invalid_arguments');
      // message 是 core 那句原文（调用方据此知道是「指令超限」而不是「运行时没起来」）
      expect((error as McpToolError).message).toContain(rejectText);
      expect((error as McpToolError).hint).toContain('缩短 prompt');
    }
    expect(store.getState().tasks ?? []).toHaveLength(0);
  });

  it('派单前就有的旧「任务指令过长」Notice 不当成本次的拒收原因：这次派单正常落地 ⇒ 不受影响', async () => {
    // 先在世界里留一条**旧**的「任务指令过长」Notice（几分钟前 core 拒的）。
    store.pushNotice({
      id: 'notice_old_reject',
      level: 'warn',
      text: `任务指令过长（上限 ${MAX_TASK_PROMPT_LEN} 码点）`,
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
      source: 'core/task',
    });
    const host = makeHost();

    const data = await callAssign(host, { character: 'ch_kimi', prompt: '正常的一条单' });

    expect(data.status).toBe('queued');
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('「本次派单刚产生」的判定有界：旧 Notice 在场、这次没落地且无新 Notice ⇒ 仍是 internal_error（不误判成 core 拒收）', async () => {
    store.pushNotice({
      id: 'notice_old_reject',
      level: 'warn',
      text: `任务指令过长（上限 ${MAX_TASK_PROMPT_LEN} 码点）`,
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
      source: 'core/task',
    });
    // dispatch 换成空实现 = 总线无人消费这条命令（这次没落地，也没有新 Notice）。
    const host = makeHost({ dispatch: () => { /* 无人消费 */ } });

    try {
      await callAssign(host, { character: 'ch_kimi', prompt: '干活' });
      throw new Error('应当抛错');
    } catch (error) {
      expect(error).toBeInstanceOf(McpToolError);
      expect((error as McpToolError).code).toBe('internal_error');
    }
  });

  // ── task_267_02：stratix_task_assign 增 title（目标标题作为需求全文首行标题随 prompt 落库）──

  /** title 三条业务校验各自的 hint（与实现逐字对齐 —— hint 是给模型的下一步，改了要过这里）。 */
  const TITLE_HINTS = {
    blank: 'title 要么不给，要么给一句不超过 80 码点的短标题',
    newline: 'title 是**一行**短标题；展开的内容请写进 prompt 正文',
    tooLong: '把标题压到 80 码点以内；细节写进 prompt',
  } as const;

  /**
   * 带派单命令记录的 host：dispatch 既记下每条命令，又真的发给 core 总线。
   * why 两头都要：只记不发 ⇒ 测的是「命令长得对」；只发不记 ⇒ 「零派单命令」只能靠数任务间接猜。
   */
  const makeRecordingHost = (overrides: Partial<CoreMcpHostOptions> = {}) => {
    const dispatched: HudCommand[] = [];
    const host = makeHost({
      ...overrides,
      dispatch: (command) => {
        dispatched.push(command);
        emitCommand(command);
      },
    });
    return { host, dispatched };
  };

  /** 记录下来的派单命令（task.assign）—— 它的 prompt 就是「真的派出去的需求全文」。 */
  const assignCommands = (dispatched: readonly HudCommand[]) =>
    dispatched.filter(
      (command): command is Extract<HudCommand, { type: 'task.assign' }> =>
        command.type === 'task.assign'
    );

  /** 业务错误的可比对快照（码 / 文案 / hint / 可重试性）。 */
  const failureSnapshot = (failure: McpToolError) => ({
    code: failure.code,
    message: failure.message,
    hint: failure.hint,
    retryable: failure.retryable,
  });

  /** 派单必须失败：抓下业务错误；没抛就当场失败（不许「没报错也过」），非业务错误原样抛出。 */
  const captureAssignFailure = async (
    host: McpHost,
    args: Record<string, unknown>
  ): Promise<McpToolError> => {
    try {
      await callAssign(host, args);
    } catch (error) {
      if (!(error instanceof McpToolError)) throw error;
      return error;
    }
    throw new Error(`应当拒单：${JSON.stringify(args)}`);
  };

  it('title 给了：派单命令的 prompt = "# <标题>" + 空行 + prompt 原文，回执 title 回显 trim 后的标题', async () => {
    const { host, dispatched } = makeRecordingHost();
    const body =
      '你是 Stratix worker，执行 task_267_02：给 stratix_task_assign 补测试。\n\n先读、再改、再跑验证。';
    const expectedPrompt = `# 熔断可观测口\n\n${body}`;

    const data = await callAssign(host, {
      character: 'ch_kimi', prompt: body, title: '  熔断可观测口  ',
    });

    // 派单命令带的是拼接后的需求全文（标题已 trim、正文是入参原文）。
    const sent = assignCommands(dispatched);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: 'task.assign', characterId: 'ch_kimi' });
    expect(sent[0].prompt).toBe(expectedPrompt);
    // 回执顶层 title = 调用方给的标题（trim 后）。
    expect(data.title).toBe('熔断可观测口');
    expect(data).toMatchObject({ status: 'queued', idempotent_replay: false });
    // 落库的需求全文 = 派单命令的 prompt（core 原样落库，不是回执自说自话）。
    expect(store.getState().tasks?.find((task) => task.id === data.task_id)?.prompt).toBe(expectedPrompt);
  });

  it('title 不给（缺省或显式 undefined）：派单命令的 prompt 与入参原文（trim 后）逐字节相等，回执 title 为 null', async () => {
    const { host, dispatched } = makeRecordingHost();
    const raw = '\n  你是 Stratix worker，执行 task_267_02。  \n\n先读、再改、再跑验证。\n';
    const expectedPrompt = raw.trim();

    const omitted = await callAssign(host, { character: 'ch_kimi', prompt: raw });
    const explicitUndefined = await callAssign(host, {
      character: 'ch_kimi', prompt: raw, title: undefined,
    });

    expect(omitted.title).toBeNull();
    expect(explicitUndefined.title).toBeNull();
    const sent = assignCommands(dispatched);
    expect(sent).toHaveLength(2);
    for (const { prompt } of sent) {
      expect(prompt).toBe(expectedPrompt);
      // 逐字节：UTF-8 字节序列相等（不是「看起来一样」）。
      expect(Buffer.from(prompt, 'utf8').equals(Buffer.from(expectedPrompt, 'utf8'))).toBe(true);
    }
    for (const task of store.getState().tasks ?? []) {
      expect(task.prompt).toBe(expectedPrompt);
    }
  });

  it('title 非法（trim 后为空 / 含换行 / 超 80 码点）→ invalid_arguments 且文案逐字如合同，零派单命令、零建单', async () => {
    const { host, dispatched } = makeRecordingHost();
    const cases: ReadonlyArray<{
      readonly label: string;
      readonly title: string;
      readonly message: string;
      readonly hint: string;
    }> = [
      { label: '空白标题', title: '   ', message: 'title 不能为空', hint: TITLE_HINTS.blank },
      { label: '中间换行', title: '熔断\n可观测口', message: 'title 不能含换行', hint: TITLE_HINTS.newline },
      { label: '回车符', title: '熔断\r可观测口', message: 'title 不能含换行', hint: TITLE_HINTS.newline },
      // 尾随换行 trim 后看不见 —— 仍按**原值**拒：调用方没把标题当一行写。
      { label: '尾随换行', title: '熔断可观测口\n', message: 'title 不能含换行', hint: TITLE_HINTS.newline },
      { label: '81 个汉字', title: '汉'.repeat(81), message: 'title 超过 80 码点上限', hint: TITLE_HINTS.tooLong },
    ];

    for (const { label, title, message, hint } of cases) {
      const failure = await captureAssignFailure(host, { character: 'ch_kimi', prompt: '合规正文', title });
      // label 两边都带：失败时 diff 里直接看得出是哪一条入参。
      expect({ label, ...failureSnapshot(failure) }).toEqual({
        label, code: 'invalid_arguments', message, hint, retryable: false,
      });
    }

    // 零副作用：一条派单命令都没发、一条单都没建。
    expect(dispatched).toHaveLength(0);
    expect(store.getState().tasks ?? []).toEqual([]);
  });

  it('title 非法经真实 MCP 分发路径（统一 schema 门 → handler）同样拒收：invalid_arguments、零派单命令', async () => {
    const { host, dispatched } = makeRecordingHost();
    // 门在前、handler 在后，谁先拒就报谁的文案：
    //   空白 / 换行 / 超长都是**业务规则**（schema 表达不了「trim 后 1..80 码点」这一条）
    //   ⇒ 过门之后由 handler 拒，文案即合同原文。
    // @since task_271：schema 不再声明 title 的 minLength / maxLength ——
    //   长度裁决只在 handler 做一次（按 trim 后的码点），两条路径（真实分发 / 直调 handler）
    //   对同一批输入的结论因此一致；此前 81 码点由门先拒、文案带「参数」前缀。
    const cases: ReadonlyArray<{ readonly title: string; readonly message: string; readonly hint: string }> = [
      { title: '   ', message: 'title 不能为空', hint: TITLE_HINTS.blank },
      { title: '熔断\n可观测口', message: 'title 不能含换行', hint: TITLE_HINTS.newline },
      {
        title: '汉'.repeat(81),
        message: 'title 超过 80 码点上限',
        hint: TITLE_HINTS.tooLong,
      },
    ];

    for (const { title, message, hint } of cases) {
      const envelope = await callAssignViaGate(host, { character: 'ch_kimi', prompt: '合规正文', title });
      expect(envelope).toMatchObject({ ok: false, error: { code: 'invalid_arguments', message, hint } });
    }

    expect(dispatched).toHaveLength(0);
    expect(store.getState().tasks ?? []).toEqual([]);
  });

  it('title + 接近上限的 prompt：拼接后超过 MAX_TASK_PROMPT_LEN → invalid_arguments（信息含「拼接」），零派单；恰好等于上限则放行', async () => {
    const { host, dispatched } = makeRecordingHost();
    // 用 BMP 字符填充：这里测的是本工具的拼接口径。core 的 assignTask 按 UTF-16 单元判长
    // （manager.ts），与 MCP 侧的码点尺子不是一把 —— 星平面字符会掺进那个既有差异，故不用。
    const title = 'T'; // 拼接头 '# T\n\n' 占 5 码点
    const nearLimit = 'x'.repeat(MAX_TASK_PROMPT_LEN);

    // 不带 title 时它恰好卡在上限内；带上 title 就超了 —— 说清是「拼接后」超的。
    const failure = await captureAssignFailure(host, { character: 'ch_kimi', prompt: nearLimit, title });
    expect(failureSnapshot(failure)).toEqual({
      code: 'invalid_arguments',
      message: `prompt 拼接标题后超过 ${MAX_TASK_PROMPT_LEN} 码点上限`,
      hint: '缩短 title 或 prompt 后重试',
      retryable: false,
    });
    expect(failure.message).toContain('拼接');
    expect(dispatched).toHaveLength(0);

    // 拼接后恰好等于上限（19995 + 5）放行，派出去的需求全文正是 MAX_TASK_PROMPT_LEN 码点。
    const exact = await callAssign(host, {
      character: 'ch_kimi', prompt: 'x'.repeat(MAX_TASK_PROMPT_LEN - 5), title,
    });
    const sent = assignCommands(dispatched);
    expect(sent).toHaveLength(1);
    expect(countCodePoints(sent[0].prompt)).toBe(MAX_TASK_PROMPT_LEN);
    expect(exact.title).toBe('T');
    expect(store.getState().tasks?.find((task) => task.id === exact.task_id)?.prompt).toBe(sent[0].prompt);

    // 不带 title 的既有文案逐字不变（不提「拼接」）。
    const noTitle = await captureAssignFailure(host, {
      character: 'ch_kimi', prompt: 'x'.repeat(MAX_TASK_PROMPT_LEN + 1),
    });
    expect(failureSnapshot(noTitle)).toEqual({
      code: 'invalid_arguments',
      message: `prompt 超过 ${MAX_TASK_PROMPT_LEN} 码点上限`,
      hint: '把指令拆短后重试',
      retryable: false,
    });
    expect(assignCommands(dispatched)).toHaveLength(1);
  });

  it('inputSchema：title 是可选字符串（type: string），长度不在 schema 里判，required 里没有 title', () => {
    const schema = taskAssignTool.inputSchema;
    // @since task_271：schema 不再声明 minLength / maxLength ——
    //   schema 的长度词只能按**原值**判（门按原值数码点），而合同的尺子是「trim 后 1..80 码点」，
    //   两把尺子不一致 ⇒ 同一批输入在两条路径上结论不同。长度裁决因此只在 handler 做一次。
    expect(schema.properties?.title).toMatchObject({ type: 'string' });
    expect(schema.properties?.title?.minLength).toBeUndefined();
    expect(schema.properties?.title?.maxLength).toBeUndefined();
    // required 是真清单（prompt 在里面），而 title 不在 —— title 是可选字段。
    expect(schema.required).toContain('prompt');
    expect(schema.required).not.toContain('title');
  });

  // ── task_271：门与 handler 同一把尺子（长度按 trim 后的码点裁决，只在 handler 做一次）──

  it('门与 handler 同一把尺子：同一批边界输入在「真实 MCP 分发」与「直调 handler」两条路径上结论一致', async () => {
    const { host, dispatched } = makeRecordingHost();
    // 这批输入就是 task_267_02 报告里的边界组：空白 / 中间换行 / 尾随换行 / 81 汉字 /
    // 80 与 81 个 emoji / 首尾空白 + 78 汉字。
    // 此前两条路径结论不一致（schema 门按**原值**数码点判、handler 按 trim 后判）：
    //   '  ' + 78 汉字 + '  '（原值 82 码点）经真实路径被门拒、直调 handler 却放行。
    // 现在长度只在 handler 裁决（trim 后 1..80 码点）⇒ 两条路径必须给出同一个结论。
    const rejected: ReadonlyArray<{
      readonly label: string;
      readonly title: string;
      readonly message: string;
      readonly hint: string;
    }> = [
      { label: '空白标题', title: '   ', message: 'title 不能为空', hint: TITLE_HINTS.blank },
      { label: '中间换行', title: '熔断\n可观测口', message: 'title 不能含换行', hint: TITLE_HINTS.newline },
      { label: '尾随换行', title: '熔断可观测口\n', message: 'title 不能含换行', hint: TITLE_HINTS.newline },
      { label: '81 个汉字', title: '汉'.repeat(81), message: 'title 超过 80 码点上限', hint: TITLE_HINTS.tooLong },
      { label: '81 个 emoji', title: '😀'.repeat(81), message: 'title 超过 80 码点上限', hint: TITLE_HINTS.tooLong },
    ];

    for (const { label, title, message, hint } of rejected) {
      const direct = await captureAssignFailure(host, { character: 'ch_kimi', prompt: '合规正文', title });
      const gated = await callAssignViaGate(host, { character: 'ch_kimi', prompt: '合规正文', title });
      // 两条路径：同一个码、同一条文案、同一个 hint（结论一致 = 文案逐字也一致）。
      expect({ label, direct: failureSnapshot(direct) }).toEqual({
        label,
        direct: { code: 'invalid_arguments', message, hint, retryable: false },
      });
      if (gated.ok) throw new Error(`应当拒收：${label}`);
      expect({ label, gated: gated.error }).toMatchObject({
        label, gated: { code: 'invalid_arguments', message, hint },
      });
    }

    // 放行组：80 个 emoji（恰好到上限）、首尾空白包着 78 个汉字（trim 后 78 码点）。
    const accepted: ReadonlyArray<{ readonly label: string; readonly title: string; readonly trimmed: string }> = [
      { label: '80 个 emoji', title: '😀'.repeat(80), trimmed: '😀'.repeat(80) },
      { label: '首尾空白 + 78 汉字', title: `  ${'汉'.repeat(78)}  `, trimmed: '汉'.repeat(78) },
    ];

    for (const { label, title, trimmed } of accepted) {
      // @since task_1798051473178_18：同名角色连派多条 ⇒ 显式授权「排队不换人」
      //   （缺省档翻成拒收；本用例钉的是门与 handler 的同尺口径，与均衡无关）。
      const direct = await callAssign(host, {
        character: 'ch_kimi', prompt: '合规正文', title, reroute_policy: 'queue',
      });
      const gated = await callAssignViaGate(host, {
        character: 'ch_kimi', prompt: '合规正文', title, reroute_policy: 'queue',
      });
      if (!gated.ok) throw new Error(`应当放行：${label}`);
      expect({ label, direct: direct.title, gated: gated.data.title }).toEqual({
        label, direct: trimmed, gated: trimmed,
      });
    }

    // 拒的没派出去、放行的派了（每条放行输入走两条路径 ⇒ 两条派单命令）——
    // 零副作用只对被拒的那批成立。
    expect(assignCommands(dispatched)).toHaveLength(accepted.length * 2);
  });

  it('目标标题上限是单一来源：GOAL_TITLE_MAX（= 80）即派单标题上限，schema 不再自带一份', async () => {
    // 钉住数值：GOAL_TITLE_MAX 一旦被改成别的数，这条先红（上限只有一个事实源）。
    expect(GOAL_TITLE_MAX).toBe(80);
    // schema 不再声明长度 ⇒ 上限没有第二份副本（此前 schema 的 maxLength 与 handler 各一份，且尺子不同）。
    expect(taskAssignTool.inputSchema.properties?.title?.maxLength).toBeUndefined();
    expect(taskAssignTool.inputSchema.properties?.title?.minLength).toBeUndefined();

    const host = makeHost();
    // handler 的边界跟着常量走：恰好 GOAL_TITLE_MAX 码点放行、+1 拒。
    const atLimit = await callAssign(host, {
      character: 'ch_kimi', prompt: '合规正文', title: '汉'.repeat(GOAL_TITLE_MAX),
    });
    expect(atLimit.title).toBe('汉'.repeat(GOAL_TITLE_MAX));

    const overLimit = await captureAssignFailure(host, {
      character: 'ch_kimi', prompt: '合规正文', title: '汉'.repeat(GOAL_TITLE_MAX + 1),
    });
    expect(failureSnapshot(overLimit)).toEqual({
      code: 'invalid_arguments',
      message: `title 超过 ${GOAL_TITLE_MAX} 码点上限`,
      hint: TITLE_HINTS.tooLong,
      retryable: false,
    });
  });

  it('title 给了但 prompt 是空白 → 仍报 prompt 不能为空（与不带 title 时同一条错误、同一 hint），零派单命令', async () => {
    const { host, dispatched } = makeRecordingHost();
    const withTitle = await captureAssignFailure(host, {
      character: 'ch_kimi', title: '只有标题', prompt: '   ',
    });
    const withoutTitle = await captureAssignFailure(host, { character: 'ch_kimi', prompt: '   ' });

    // 现有文案来自 requireString（「参数 prompt 不能为空」），hint 是 invalid_arguments 的目录缺省值。
    expect(failureSnapshot(withTitle)).toEqual({
      code: 'invalid_arguments',
      message: '参数 prompt 不能为空',
      hint: '按工具 description 里的边界改参数后重试',
      retryable: false,
    });
    expect(withTitle.message).toContain('prompt 不能为空');
    // 「仍然」：带不带 title，空 prompt 报的是同一条错误（标题不能把空正文带过去）。
    expect(failureSnapshot(withTitle)).toEqual(failureSnapshot(withoutTitle));

    // 真实分发路径同理：门放行（title 是字符串就过门），handler 以同一条错误拒收。
    const envelope = await callAssignViaGate(host, {
      character: 'ch_kimi', title: '只有标题', prompt: '   ',
    });
    expect(envelope).toMatchObject({
      ok: false, error: { code: 'invalid_arguments', message: '参数 prompt 不能为空' },
    });

    expect(dispatched).toHaveLength(0);
    expect(store.getState().tasks ?? []).toEqual([]);
  });

  it('title 给了但不是字符串（显式 null / 数字 / 布尔 / 对象 / 数组）→ invalid_arguments，零派单命令', async () => {
    const { host, dispatched } = makeRecordingHost();
    for (const title of [null, 123, true, {}, []]) {
      // 直调 handler：读取器自己拒（不靠门）。
      const failure = await captureAssignFailure(host, { character: 'ch_kimi', prompt: '合规正文', title });
      expect({ title, ...failureSnapshot(failure) }).toEqual({
        title, code: 'invalid_arguments', message: '参数 title 必须是字符串',
        hint: '按工具 description 里的边界改参数后重试', retryable: false,
      });
      // 经门：schema 的 type: string 先拒，文案同款。
      const envelope = await callAssignViaGate(host, { character: 'ch_kimi', prompt: '合规正文', title });
      expect(envelope).toMatchObject({
        ok: false, error: { code: 'invalid_arguments', message: '参数 title 必须是字符串' },
      });
    }

    expect(dispatched).toHaveLength(0);
    expect(store.getState().tasks ?? []).toEqual([]);
  });

  it('title 长度按码点算且 trim 后回显：80 个汉字 / 80 个 emoji 放行，81 个 emoji 拒', async () => {
    const host = makeHost();

    // @since task_1798051473178_18：同名角色连派多条 ⇒ 点名角色在办达上限时**缺省拒收**；
    //   本用例钉的是标题口径 ⇒ 显式授权「排队不换人」（reroute_policy=queue）。
    const han80 = await callAssign(host, {
      character: 'ch_kimi', prompt: '汉字边界', title: '汉'.repeat(80), reroute_policy: 'queue',
    });
    expect(han80.title).toBe('汉'.repeat(80));

    // emoji 是星平面字符（1 码点 = 2 个 UTF-16 单元）：80 个是 80 码点 / 160 个 UTF-16 单元 —— 按码点放行。
    const emoji80 = await callAssign(host, {
      character: 'ch_kimi', prompt: '码点口径', title: '😀'.repeat(80), reroute_policy: 'queue',
    });
    expect(emoji80.title).toBe('😀'.repeat(80));
    const emoji81 = await captureAssignFailure(host, { character: 'ch_kimi', prompt: '码点口径', title: '😀'.repeat(81) });
    expect(emoji81).toMatchObject({
      code: 'invalid_arguments', message: 'title 超过 80 码点上限', hint: TITLE_HINTS.tooLong,
    });

    // 首尾空白不进标题（trim 后回显），正文不受影响。
    const padded = await callAssign(host, {
      character: 'ch_kimi', prompt: 'trim 口径', title: '\t 熔断可观测口 \t', reroute_policy: 'queue',
    });
    expect(padded.title).toBe('熔断可观测口');
    expect(store.getState().tasks?.find((task) => task.id === padded.task_id)?.prompt).toBe(
      '# 熔断可观测口\n\ntrim 口径'
    );
  });

  it('幂等重放同样回显本次调用给的 title：带同样标题回显；重放时不带就如实回 null；core 只建单一次', async () => {
    const { host, dispatched } = makeRecordingHost({ findTaskByIdempotencyKey: async () => null });
    const key = 'req-title-replay-1';
    const prompt = '只执行一次';

    const first = await callAssign(host, {
      character: 'ch_kimi', prompt, idempotencyKey: key, title: '带标题的幂等单',
    });
    const replaySameTitle = await callAssign(host, {
      character: 'ch_kimi', prompt, idempotencyKey: key, title: '带标题的幂等单',
    });
    const replayWithoutTitle = await callAssign(host, { character: 'ch_kimi', prompt, idempotencyKey: key });
    const replayOtherTitle = await callAssign(host, {
      character: 'ch_kimi', prompt, idempotencyKey: key, title: '重放时换了个标题',
    });

    expect(first).toMatchObject({ title: '带标题的幂等单', idempotent_replay: false });
    expect(replaySameTitle).toMatchObject({
      task_id: first.task_id, title: '带标题的幂等单', idempotent_replay: true,
    });
    expect(replayWithoutTitle).toMatchObject({
      task_id: first.task_id, title: null, idempotent_replay: true,
    });
    // 回执只说**本次调用**说了什么，不替既有任务编标题。
    expect(replayOtherTitle).toMatchObject({
      task_id: first.task_id, title: '重放时换了个标题', idempotent_replay: true,
    });
    expect(store.getState().tasks ?? []).toHaveLength(1);
    // 落库的需求全文始终是首次派单的那份（重放不改写既有任务），派单命令也只发过一次。
    expect(store.getState().tasks?.[0]?.prompt).toBe('# 带标题的幂等单\n\n只执行一次');
    expect(assignCommands(dispatched)).toHaveLength(1);

    // 重放时标题非法 → 仍然拒收（校验先于幂等查重），不建单。
    const invalid = await captureAssignFailure(host, {
      character: 'ch_kimi', prompt, idempotencyKey: key, title: '   ',
    });
    expect(invalid).toMatchObject({ code: 'invalid_arguments', message: 'title 不能为空' });
    expect(store.getState().tasks ?? []).toHaveLength(1);
    expect(assignCommands(dispatched)).toHaveLength(1);
  });

  it('幂等重放走持久层读口（内存快照里没有那条任务）时同样回显本次调用给的 title，且不发派单命令', async () => {
    const persisted: PersistedTaskRecord = {
      id: 'task_persisted_1',
      characterId: 'ch_kimi',
      prompt: '# 重启前的标题\n\n重启前派的单',
      status: 'completed',
      output: '',
      createdAt: 1,
      startedAt: 2,
      endedAt: 3,
      idempotencyKey: 'req-title-persisted-1',
    };
    const { host, dispatched } = makeRecordingHost({
      findTaskByIdempotencyKey: async (key) => (key === persisted.idempotencyKey ? persisted : null),
    });

    const withTitle = await callAssign(host, {
      character: 'ch_kimi', prompt: '重启前派的单', idempotencyKey: 'req-title-persisted-1', title: '重启前的标题',
    });
    const withoutTitle = await callAssign(host, {
      character: 'ch_kimi', prompt: '重启前派的单', idempotencyKey: 'req-title-persisted-1',
    });

    expect(withTitle).toMatchObject({
      task_id: 'task_persisted_1', status: 'completed', title: '重启前的标题', idempotent_replay: true,
    });
    expect(withoutTitle).toMatchObject({
      task_id: 'task_persisted_1', title: null, idempotent_replay: true,
    });
    expect(dispatched).toHaveLength(0);
  });

  it('统一 schema 门不拦 title：全字段（含 title）经真实 MCP 分发路径放行，落库的需求全文首行是标题', async () => {
    // 幂等键走内存查重：显式给空持久层（与既有幂等用例同做法），隔离测试不碰 SQLite。
    const host = makeHost({ findTaskByIdempotencyKey: async () => null });
    const body = '经真实分发路径派出的全字段合同';

    const envelope = await callAssignViaGate(host, {
      character: 'ch_kimi',
      prompt: body,
      title: '门放行的标题',
      missionId: null,
      timeoutMs: 1_100_000,
      idleTimeoutMs: 90_000,
      maxOutputEvents: 300,
      workspace: { baseRef: 'HEAD', branch: 'stratix/gate-title', retain: true },
      allowedPaths: ['src/app'],
      forbiddenPaths: [],
      verificationCommands: ['npm test'],
      origin: 'agent',
      driver: 'driver_gate',
      idempotencyKey: 'req-gate-title',
    });

    expect(envelope.ok).toBe(true);
    const data = (envelope as { data: AssignData }).data;
    expect(data).toMatchObject({
      status: 'queued',
      title: '门放行的标题',
      origin: 'agent',
      idempotency_key: 'req-gate-title',
      idempotent_replay: false,
    });
    expect(data.workspace).toMatchObject({
      base_ref: 'HEAD', branch: 'stratix/gate-title', retain: true,
    });
    // 门没把 title 当未知字段拒掉，也没把它吞掉：落库的需求全文带着标题首行。
    expect(store.getState().tasks?.find((task) => task.id === data.task_id)?.prompt).toBe(
      `# 门放行的标题\n\n${body}`
    );
  });
});

// ============================================================================
// 容量守门与 core 同一把尺子（@since task_277）
//
// 真机事故（2026-12-07）：服务重启后世界态里有 100 条任务（63 completed + 36 failed +
//   1 running），经 MCP 派单被拒 task_capacity_exceeded「任务队列已满（上限 100）」——
//   但 99 条是**终态历史**，core 的 assignTask 本来就会先腾位子（只丢终态历史）再建单。
//   ⇒ 是 MCP 工具的**前置守门**把终态历史也算进了容量，命令根本没发到 core。
//   开机恢复每次都把世界态装满到上限 ⇒ 每次重启之后 MCP 派单入口都是死的，重启也解不开。
//
// 本块断言的是**同一把尺子**：容量 = 在办任务数（终态历史不算数），
//   且上限是**每副本**的（别的副本的任务不占本副本的位子）。
// ============================================================================

describe('stratix_task_assign：容量守门与 core 同一把尺子（task_277）', () => {
  let store: CoreStore;
  let stopRuntime: (() => void) | undefined;
  let dispatched: HudCommand[];

  /** 另一个物理副本的 id（与本副本的 activeInstanceId 不同）。 */
  const OTHER_INSTANCE = 'wsp_other';

  /**
   * 造一批终态历史任务（completed / failed 混合 —— 真机事故就是这两种占绝大多数）。
   * 终态历史**不占位子**：它们只是世界态里的旧记录。
   */
  const settledTasks = (count: number, tag: string, instanceId?: string): CharacterTask[] =>
    Array.from({ length: count }, (_, i): CharacterTask => ({
      id: `task_settled_${tag}_${i}`,
      characterId: 'ch_kimi',
      prompt: `历史任务 ${tag} ${i}`,
      status: i % 2 === 0 ? 'completed' : 'failed',
      createdAt: 1000 + i,
      startedAt: 1100 + i,
      endedAt: 1200 + i,
      output: '收尾了',
      ...(instanceId ? { instanceId } : {}),
    }));

  /**
   * 造一批**在办**任务（running / queued 混合）—— 这才是真正占位子的那种。
   */
  const activeTasks = (count: number, tag: string, instanceId?: string): CharacterTask[] =>
    Array.from({ length: count }, (_, i): CharacterTask => ({
      id: `task_active_${tag}_${i}`,
      characterId: 'ch_kimi',
      prompt: `在办任务 ${tag} ${i}`,
      status: i % 2 === 0 ? 'running' : 'queued',
      createdAt: 1000 + i,
      startedAt: i % 2 === 0 ? 1100 + i : null,
      endedAt: null,
      output: '',
      ...(instanceId ? { instanceId } : {}),
    }));

  /**
   * 起一份隔离的世界态：真 core 运行时 + 真总线（派单真的过一遍 core 状态机）。
   *
   * why 先停掉上一个运行时：core runtime 订阅的是**进程内全局总线** ——
   *   两个 runtime 同时在跑时，一条派单命令会被两个 store 都接走（串台）。
   */
  const bootWorld = (tasks: CharacterTask[], activeInstanceId?: string): McpHost => {
    stopRuntime?.();
    store = makeStore({
      tasks,
      ...(activeInstanceId ? { activeInstanceId } : {}),
    });
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    dispatched = [];
    return createCoreMcpHost({
      store,
      dispatch: (command) => {
        dispatched.push(command);
        emitCommand(command);
      },
    });
  };

  beforeEach(() => {
    dispatched = [];
  });

  afterEach(() => {
    stopRuntime?.();
  });

  /** 记录下来的派单命令（task.assign）—— 数它就知道命令到底发出去没有。 */
  const assignCommands = (): HudCommand[] =>
    dispatched.filter((command) => command.type === 'task.assign');

  /** 派单必须失败：抓下业务错误；没抛就当场失败（不许「没报错也过」）。 */
  const captureAssignFailure = async (
    host: McpHost,
    args: Record<string, unknown>
  ): Promise<McpToolError> => {
    try {
      await callAssign(host, args);
    } catch (error) {
      if (!(error instanceof McpToolError)) throw error;
      return error;
    }
    throw new Error(`应当拒单：${JSON.stringify(args)}`);
  };

  it('事故复现：99 条终态历史 + 1 条在办 ⇒ 派单成功（终态历史不算占位子）', async () => {
    // 真机事故原样：63 completed + 36 failed + 1 running = 100 条（正好顶到上限）。
    const host = bootWorld([
      ...settledTasks(63, 'a'),
      ...settledTasks(36, 'b'),
      ...activeTasks(1, 'run'),
    ]);
    expect(store.getState().tasks).toHaveLength(100);

    const data = await callAssign(host, { character: 'ch_kimi', prompt: '重启后也要能派单' });

    // 命令真的发出去了（不再被前置守门拦在门外）。
    expect(assignCommands()).toHaveLength(1);
    // 任务真的落库了（core 腾位子后建的，不只是回执自说自话）。
    const created = store.getState().tasks?.find((task) => task.id === data.task_id);
    expect(created).toMatchObject({ characterId: 'ch_kimi', status: 'queued', prompt: '重启后也要能派单' });
  });

  it('真的满了仍拒：100 条在办任务（running / queued）⇒ task_capacity_exceeded，零派单命令', async () => {
    const host = bootWorld(activeTasks(100, 'full'));

    const failure = await captureAssignFailure(host, { character: 'ch_kimi', prompt: '真满了就该拒' });

    expect(failure.code).toBe('task_capacity_exceeded');
    expect(failure.message).toBe(`任务队列已满（上限 ${MAX_TASKS}）`);
    expect(failure.hint).toBe('等在办任务收尾后重试');
    // 命令一条都没发出去（拒单零副作用）。
    expect(assignCommands()).toHaveLength(0);
    expect(store.getState().tasks).toHaveLength(100);
  });

  it('副本口径：别的副本的任务（终态或在办各验一组）不占本副本的位子 ⇒ 派单成功', async () => {
    // 本副本是空的；100 条在办任务全在别的副本上 ⇒ 本副本的位子一个没被占。
    const host = bootWorld(activeTasks(100, 'other', OTHER_INSTANCE), DEFAULT_INSTANCE_ID);

    const data = await callAssign(host, { character: 'ch_kimi', prompt: '别的副本满不算我满' });

    expect(assignCommands()).toHaveLength(1);
    expect(store.getState().tasks?.find((task) => task.id === data.task_id)).toMatchObject({
      status: 'queued',
    });
  });

  it('副本口径：别的副本的 100 条**终态历史**也不占本副本的位子 ⇒ 派单成功', async () => {
    const host = bootWorld(settledTasks(100, 'other', OTHER_INSTANCE), DEFAULT_INSTANCE_ID);

    const data = await callAssign(host, { character: 'ch_kimi', prompt: '别的副本的历史也不算我满' });

    expect(assignCommands()).toHaveLength(1);
    expect(store.getState().tasks?.find((task) => task.id === data.task_id)).toMatchObject({
      status: 'queued',
    });
  });

  it('边界：99 条在办 + 0 条终态 ⇒ 成功（腾位子后 99 < 100）；100 条在办 ⇒ 拒', async () => {
    // 99 条在办：还没顶到上限 ⇒ 放行。
    const okHost = bootWorld(activeTasks(99, 'edge'));
    // @since task_1798051473178_18：点名角色已满载（99 条在办）⇒ 改道必须**显式授权**
    //   （缺省档翻成拒收）；本用例钉的是**容量守门**的口径，故显式授权后照旧派到点名角色。
    const data = await callAssign(okHost, {
      character: 'ch_kimi',
      prompt: '九十九条还能派',
      allow_reroute: true,
    });
    expect(assignCommands()).toHaveLength(1);
    expect(store.getState().tasks?.find((task) => task.id === data.task_id)).toMatchObject({
      status: 'queued',
    });

    // 100 条在办：正好顶到上限 ⇒ 拒。
    const fullHost = bootWorld(activeTasks(100, 'edge_full'));
    const failure = await captureAssignFailure(fullHost, { character: 'ch_kimi', prompt: '一百条就得拒' });
    expect(failure.code).toBe('task_capacity_exceeded');
    expect(assignCommands()).toHaveLength(0);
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
    /**
     * 终态回流记录（**失败/完成**收尾各一条）。
     *
     * why 撤单面恒为空：取消不算「跑过」⇒ `task.cancelled` 事件处理器不触发
     * `onTaskSettled` 回流（app/services/task-service.ts「取消的队列纪律」）——
     * 撤单是「这单不要了」，不是「这单做砸了」，不进失败 machinery。
     */
    readonly settled: TaskPersistRecord[];
    /**
     * 终态迁移事件（`task.cancelled`）—— 「只收尾一次」的判据。
     *
     * why 不用 `settled` 数撤单：撤单面不回流失败收尾 ⇒ 计数恒 0 ⇒ 钉不住
     * 「不双 settle」。终态迁移（task.cancelled）才是撤单面的收尾拍：迁移一次 = 收尾一次；
     * 幂等重入（重复取消）只观测、不再迁移 ⇒ 计数不涨。
     */
    readonly cancelEvents: Array<{ taskId: string }>;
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
    // 终态迁移计数（「只收尾一次」的判据，撤单面专用）：task.cancelled 发一次 = 收尾一次。
    // why 订阅总线而不是数 settled：取消不算「跑过」⇒ 不回流失败收尾（settled 恒空）。
    const cancelEvents: Array<{ taskId: string }> = [];
    const offWorld = onWorldEvent((event) => {
      if (event.type === 'task.cancelled') cancelEvents.push({ taskId: event.task.id });
    });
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
      cancelEvents,
      stopCalls,
      stop: () => {
        offWorld();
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

  it('running 相位：受控停止（不再 task_not_cancellable）→ abort → 收尾 → 终态 cancelled（父会话撤单面）', async () => {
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
    // 终态 = cancelled（父会话撤单面，@since task_1798237110467_6）：在办分支给停止原因
    // 加判据前缀「父会话撤单：」⇒ app 层判「这次收尾是父会话撤单，不是跑砸了」
    // ⇒ 落既有终态 cancelled（编组不连坐）。判据与文案单源 = @stratix-rts/task-engine 的
    // task-cancel.ts（PARENT_CANCEL_TASK_OUTPUT_PREFIX / parentCancelTaskOutput）。
    expect(data.status).toBe('cancelled');
    expect(data.output).toContain(PARENT_CANCEL_TASK_OUTPUT_PREFIX);

    await flush();
    const stored = h.store.getState().tasks!.find((t) => t.id === task!.id);
    expect(stored?.status).toBe('cancelled');
    expect(stored?.output).toContain(PARENT_CANCEL_TASK_OUTPUT_PREFIX);
    // 撤单不跑失败 machinery ⇒ **不回流**失败收尾记录（取消不算「跑过」⇒ 无 onTaskSettled）。
    expect(h.settled).toHaveLength(0);
    // 收尾恰好一次：撤单面的收尾拍 = 终态迁移（task.cancelled 只发一次 ⇒ 不双 settle）。
    expect(h.cancelEvents).toHaveLength(1);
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
    // 只收尾一次（不双 settle）：撤单面的收尾拍 = 终态迁移 ⇒ task.cancelled 只发一次
    // （幂等重入只观测、不再迁移 ⇒ 计数不涨）。
    expect(h.cancelEvents).toHaveLength(1);
    // 撤单不算「跑过」⇒ 不回流失败收尾记录。
    expect(h.settled).toHaveLength(0);
    // 终态 = cancelled（父会话撤单面）。
    expect(h.store.getState().tasks!.find((t) => t.id === task!.id)?.status).toBe('cancelled');
    h.stop();
  });

  it('awaiting_approval：受控停止 → 释放审批占位 → 终态 cancelled（无 CLI 在跑也不假停 · 撤单面）', async () => {
    const h = makeStopHarness({ activeDriver: DEFAULT_EXTERNAL_TASK_DRIVER, planFirst: true });
    const task = h.manager.assignTask({ characterId: 'ch_kimi', prompt: '先出计划' });
    await flush();
    expect(h.store.getState().tasks!.find((t) => t.id === task!.id)?.status).toBe('awaiting_approval');

    const data = await callCancel(h.host, { task_id: task!.id });
    expect(data.stopped).toBe(true);
    expect(data.previous_status).toBe('awaiting_approval');
    await flush();
    // 终态 = cancelled（父会话撤单面）：awaiting_approval 分支同样按判据前缀分岔
    // ⇒ 落 cancelled + 释放审批占位（task.cancelled 事件处理器统一做）。
    expect(h.store.getState().tasks!.find((t) => t.id === task!.id)?.status).toBe('cancelled');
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

  it('读口明确回报没有自循环 → 放行（撤单面照走，落 cancelled）', async () => {
    const h = makeStopHarness({
      activeDriver: DEFAULT_EXTERNAL_TASK_DRIVER,
      taskResults: makeTaskResults({ evaluation: null }),
    });
    const task = h.manager.assignTask({ characterId: 'ch_kimi', prompt: '跑很久的活' });
    await flush();

    const data = await callCancel(h.host, { task_id: task!.id });
    expect(data.stopped).toBe(true);
    expect(h.stopCalls).toHaveLength(1);
    // 路径结论：本用例走的是 `stratix_task_cancel` **在办分支** ⇒ 停止原因带判据前缀
    // 「父会话撤单：」⇒ **已并入撤单面**（不是普通停止）⇒ 终态落 cancelled。
    expect(h.stopCalls[0]?.reason).toContain(PARENT_CANCEL_TASK_OUTPUT_PREFIX);
    await flush();
    expect(h.store.getState().tasks!.find((t) => t.id === task!.id)?.status).toBe('cancelled');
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

/**
 * 「在档但被换出活跃副本」⇒ character_not_in_active_instance（mission_1796650494948_11 R2）。
 *
 * 背景：进出副本走 store.replaceEntities **整份替换** —— 有界面客户端进了别的副本之后，
 * 本副本的角色对只认 state.characters 的守门就是 unknown_character（2026-12-07 事故：
 * 21:25–21:31 派单连续「未找到角色」，21:38 重启后恢复）。宿主挂了 findCharacterRecord
 * （store 里没有 ⇒ characters 表）之后，这一档与「不存在」分开报；守门照旧拒绝，不放宽。
 */
describe('stratix_task_assign：在档但被换出活跃副本 ⇒ character_not_in_active_instance（mission_1796650494948_11 R2）', () => {
  const ACTIVE = 'wsp_uc_active';
  const OWNER = 'wsp_uc_swapped';

  /** 在档、但被换出当前活跃副本世界态的角色（只在 characters 表那一侧）。 */
  const swappedRecord = makeStore().getState().characters[0];
  const swapped = { ...swappedRecord, id: 'ch_swp', name: '被换出的人', instanceId: OWNER };

  function makeGateHost(
    overrides: Partial<CoreMcpHostOptions>,
    stateOverrides: Partial<WorldState> = {}
  ): { host: McpHost; dispatched: unknown[] } {
    const dispatched: unknown[] = [];
    // 世界态 = 活跃副本的那一份：名册里一个角色都没有（都被换出了）。
    const gateStore = makeStore({ characters: [], units: [], ...stateOverrides });
    const host = createCoreMcpHost({ store: gateStore, dispatch: (command) => dispatched.push(command), ...overrides });
    return { host, dispatched };
  }

  /** 走完整分发路径（协议层 → 注册表 → handler），取失败信封本体。 */
  async function assignFailure(host: McpHost, character: string): Promise<Record<string, unknown>> {
    const server = createDefaultMcpServer(host);
    const response = (await server.handlePayload({
      jsonrpc: '2.0',
      id: 'uc-r2',
      method: 'tools/call',
      params: {
        name: 'stratix_task_assign',
        arguments: { character, prompt: '干活', workspace: {}, allowedPaths: ['src'], verificationCommands: ['npm test'] },
      },
    })) as JsonRpcSuccessResponse;
    const result = response.result as ToolCallResult;
    expect(result.isError).toBe(true);
    return (JSON.parse(result.content[0]?.text ?? '{}') as { error: Record<string, unknown> }).error;
  }

  it('① 宿主挂了 findCharacterRecord、角色在档但不在 state.characters ⇒ character_not_in_active_instance（details 三字段 + message 逐字）', async () => {
    const { host, dispatched } = makeGateHost(
      { resolveCharacter: (characterId) => (characterId === 'ch_swp' ? swapped : undefined) },
      { activeInstanceId: ACTIVE }
    );

    const error = await assignFailure(host, 'ch_swp');

    expect(error).toEqual({
      code: 'character_not_in_active_instance',
      message:
        '角色「ch_swp」在档，但不在当前活跃副本的世界态里（活跃副本：wsp_uc_active；角色归属：wsp_uc_swapped）'
        + '—— 世界态跟着界面进入的副本走，有客户端切走了副本',
      retryable: false,
      hint: '让界面切回该角色所在的副本，或重启服务（开机会从快照与库整份恢复名册）；不要换 id 重试',
      details: { character_id: 'ch_swp', character_instance: 'wsp_uc_swapped', active_instance: 'wsp_uc_active' },
    });
    // 守门照旧拒绝：一条命令都没发出去（零副作用）。
    expect(dispatched).toEqual([]);
  });

  it('大厅态（活跃副本为 null）：message 写「大厅」；details 里的 null 字段在 compact 投影下整键丢掉', async () => {
    const { host, dispatched } = makeGateHost(
      { resolveCharacter: (characterId) => (characterId === 'ch_swp' ? swapped : undefined) },
      { activeInstanceId: null }
    );

    const error = await assignFailure(host, 'ch_swp');

    expect(error.code).toBe('character_not_in_active_instance');
    expect(error.message).toBe(
      '角色「ch_swp」在档，但不在当前活跃副本的世界态里（活跃副本：大厅；角色归属：wsp_uc_swapped）'
      + '—— 世界态跟着界面进入的副本走，有客户端切走了副本'
    );
    // compact 投影（mcp-interface-layering-r1）：null 字段整键丢掉 —— active_instance = null
    //   在回执里没有这个键（「没有活跃副本」这件事由 message 里的「大厅」说清）。
    expect(error.details).toEqual({
      character_id: 'ch_swp',
      character_instance: 'wsp_uc_swapped',
    });
    expect(error.details).not.toHaveProperty('active_instance');
    expect(dispatched).toEqual([]);
  });

  it('② 两处都没有（store 与 characters 表都查不到）⇒ 仍是 unknown_character，文案与今天逐字相同（对照）', async () => {
    const { host, dispatched } = makeGateHost({ resolveCharacter: () => undefined }, { activeInstanceId: ACTIVE });

    const error = await assignFailure(host, 'ch_ghost');

    expect(error).toEqual({
      code: 'unknown_character',
      message: '未找到角色「ch_ghost」的档案',
      retryable: false,
      hint: '用 stratix_registry 查可用的角色 id',
    });
    expect(dispatched).toEqual([]);
  });

  it('③ 宿主没挂 findCharacterRecord ⇒ 被换出的角色仍回 unknown_character（旧行为逐字不变）', async () => {
    const { host, dispatched } = makeGateHost({}, { activeInstanceId: ACTIVE });
    expect('findCharacterRecord' in host).toBe(false);

    const error = await assignFailure(host, 'ch_swp');

    expect(error).toEqual({
      code: 'unknown_character',
      message: '未找到角色「ch_swp」的档案',
      retryable: false,
      hint: '用 stratix_registry 查可用的角色 id',
    });
    expect(dispatched).toEqual([]);
  });
});

// ============================================================================
// 作用域令牌入参载体（SAC FIX5 · R3-03 半边收口）：白名单里已实现的只读任务工具声明 scope_token，
// 带令牌的 worker 查状态 / 读结果不再被 schema 门（additionalProperties:false）拒成 invalid_arguments。
// ============================================================================

describe('stratix_task_status / stratix_task_result · scope_token 入参声明（SAC FIX5 · R3-03 半边）', () => {
  it('inputSchema：两件工具都收可选的 scope_token（B05b 同一形状）；task_id 不再必填（带作用域令牌时可省）', () => {
    for (const spec of [taskStatusTool, taskResultTool]) {
      const schema = spec.inputSchema as { properties?: Record<string, unknown>; required?: readonly string[]; additionalProperties?: boolean };
      expect(schema.properties?.scope_token).toMatchObject({ type: 'string', minLength: 1 });
      // 必填最小化（mcp-interface-layering-r1）：带作用域令牌时 task_id 能从上下文推导 ⇒ 不再必填。
      expect(schema.required ?? []).toEqual([]);
      expect(schema.additionalProperties).toBe(false);
    }
  });
});

// ============================================================================
// referenceFiles（参考图）：派单前零副作用拒收（mission_1796617749404_46 · S1）
//
// 口径：**任何**不合法（形状 / 路径 / 目录 / 存在 / 类型 / 体积 / 宿主端口缺失）都在建单前
//   invalid_arguments 拒收，零副作用（不建单、不派活、不动 mission）。
// why 要这么严：参考图路径是**调用方给的字符串**，直接递给执行侧等于把宿主文件系统
//   的读能力暴露出去（软链能指向 /etc/shadow）—— 校验必须在派单前做完。
// ============================================================================

describe('stratix_task_assign：referenceFiles（参考图）派单前零副作用拒收', () => {
  let store: CoreStore;
  let stopRuntime: () => void;
  let dataDir: string;

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-ref-mcp-'));
    fs.mkdirSync(path.join(dataDir, 'task-artifacts'));
    fs.mkdirSync(path.join(dataDir, 'textures'));
  });

  afterEach(() => {
    stopRuntime();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  /** 派单命令记录器：既记又发（两头都要 —— 见上文 makeRecordingHost 的理由）。 */
  const makeRecordingHost = (overrides: Partial<CoreMcpHostOptions> = {}) => {
    const dispatched: HudCommand[] = [];
    const host = createCoreMcpHost({
      store,
      dispatch: (command) => {
        dispatched.push(command);
        emitCommand(command);
      },
      ...overrides,
    });
    return { host, dispatched };
  };

  /** 真校验口（node 实现 + 临时数据目录）。 */
  const realProbe = () =>
    createNodeTaskReferenceFileProbe({
      dataDir,
      maxFileBytes: MAX_REFERENCE_FILE_BYTES,
      maxTotalBytes: MAX_REFERENCE_FILES_TOTAL_BYTES,
    });

  const bindAgent = (agentKind: AgentKind): void => {
    store.setState((state) => ({
      ...state,
      characters: state.characters.map((item) => item.id === 'ch_kimi' ? { ...item, agentKind } : item),
      detectedAgents: [{
        kind: agentKind, tier: 'T1', installed: true, status: 'installed', version: '1', path: '/fake/cli',
      }],
    }));
  };

  const assignCommands = (dispatched: readonly HudCommand[]) =>
    dispatched.filter(
      (command): command is Extract<HudCommand, { type: 'task.assign' }> =>
        command.type === 'task.assign'
    );

  const captureAssignFailure = async (
    host: McpHost,
    args: Record<string, unknown>
  ): Promise<McpToolError> => {
    try {
      await callAssign(host, args);
    } catch (error) {
      if (!(error instanceof McpToolError)) throw error;
      return error;
    }
    throw new Error(`应当拒单：${JSON.stringify(args)}`);
  };

  /** 造一张「像图片」的文件。 */
  const writeImage = (dir: string, name: string): string => {
    const target = path.join(dir, name);
    fs.writeFileSync(target, Buffer.alloc(8, 1));
    return target;
  };

  it('缺省（不给 referenceFiles）：派单命令逐字不变 —— 连键都不带（零变化钉子）', async () => {
    const { host, dispatched } = makeRecordingHost();

    const data = await callAssign(host, { character: 'ch_kimi', prompt: '合规正文' });

    expect(data.status).toBe('queued');
    const sent = assignCommands(dispatched);
    expect(sent).toHaveLength(1);
    // 缺省时命令上**没有** referenceFiles 这个键（不是 undefined 值 —— 键本身不存在）。
    expect('referenceFiles' in sent[0]).toBe(false);
    // 落库的任务快照上同样没有这个键。
    const stored = store.getState().tasks?.find((task) => task.id === data.task_id);
    expect(stored && 'referenceFiles' in stored).toBe(false);
  });

  it('合法路径：minimax 派单命令带上**归一后**的 referenceFiles', async () => {
    bindAgent('minimax');
    const { host, dispatched } = makeRecordingHost({ taskReferenceFiles: realProbe() });
    const target = writeImage(path.join(dataDir, 'textures'), 'ref.png');
    const expected = fs.realpathSync(target);

    const data = await callAssign(host, {
      character: 'ch_kimi', prompt: '合规正文', referenceFiles: [target],
    });

    expect(data.status).toBe('queued');
    const sent = assignCommands(dispatched);
    expect(sent).toHaveLength(1);
    expect(sent[0].referenceFiles).toEqual([expected]);
    // core manager 的字段落法由 src/core/__tests__/task-reference-files.test.ts 直调覆盖。
    // runtime 的 task.assign 显式映射是否携带该字段不在本测试中断言（G1 禁止修改 core/runtime.ts）。
  });

  it('其余 7 类 adapter：合法图片也在建单前 unsupported_kind 拒收，错误码/hint 稳定且零副作用', async () => {
    const target = writeImage(path.join(dataDir, 'textures'), 'unsupported.png');
    const unsupportedKinds = [
      'claude-code', 'codex', 'opencode', 'kimi', 'openclaw', 'dsh', 'custom:visionless',
    ] as const;

    for (const agentKind of unsupportedKinds) {
      bindAgent(agentKind);
      const { host, dispatched } = makeRecordingHost({ taskReferenceFiles: realProbe() });
      const failure = await captureAssignFailure(host, {
        character: 'ch_kimi', prompt: '看图评审', referenceFiles: [target],
      });

      expect(failure.code).toBe('unsupported_kind');
      expect(failure.retryable).toBe(false);
      expect(failure.message).toContain(agentKind);
      expect(failure.hint).toContain('minimax');
      expect(failure.details).toMatchObject({
        reason: 'reference_files_unsupported', agentKind,
        supportedKinds: ['minimax'], referenceFileCount: 1,
      });
      expect(dispatched).toEqual([]);
      expect(store.getState().tasks ?? []).toEqual([]);
    }
  });

  it('形状不合法（非数组 / 空数组 / 元素非字符串）→ invalid_arguments，零派单命令、零建单', async () => {
    const { host, dispatched } = makeRecordingHost({ taskReferenceFiles: realProbe() });
    const cases: ReadonlyArray<{ readonly label: string; readonly value: unknown }> = [
      { label: '非数组', value: '/tmp/a.png' },
      { label: '显式 null', value: null },
      { label: '空数组', value: [] },
      { label: '元素不是字符串', value: [123] },
      { label: '元素是空串', value: ['  '] },
    ];

    for (const { label, value } of cases) {
      const failure = await captureAssignFailure(host, {
        character: 'ch_kimi', prompt: '合规正文', referenceFiles: value,
      });
      expect({ label, code: failure.code }).toEqual({ label, code: 'invalid_arguments' });
    }

    expect(dispatched).toHaveLength(0);
    expect(store.getState().tasks ?? []).toEqual([]);
  });

  it('超过条数上限 → invalid_arguments（零副作用）', async () => {
    const { host, dispatched } = makeRecordingHost({ taskReferenceFiles: realProbe() });
    const dir = path.join(dataDir, 'textures');
    const files = Array.from({ length: MAX_REFERENCE_FILES + 1 }, (_, i) => writeImage(dir, `f${i}.png`));

    const failure = await captureAssignFailure(host, {
      character: 'ch_kimi', prompt: '合规正文', referenceFiles: files,
    });

    expect(failure.code).toBe('invalid_arguments');
    expect(failure.message).toContain(String(MAX_REFERENCE_FILES));
    expect(dispatched).toHaveLength(0);
    expect(store.getState().tasks ?? []).toEqual([]);
  });

  it('路径不合法（相对路径 / 不存在 / 目录外 / 非图片 / 软链逃逸）→ invalid_arguments，零副作用', async () => {
    const { host, dispatched } = makeRecordingHost({ taskReferenceFiles: realProbe() });
    const outside = path.join(dataDir, 'outside.png');
    fs.writeFileSync(outside, Buffer.alloc(8, 1));
    const link = path.join(dataDir, 'textures', 'link.png');
    fs.symlinkSync(outside, link);
    const notImage = writeImage(path.join(dataDir, 'textures'), 'note.txt');

    const cases: ReadonlyArray<{ readonly label: string; readonly value: string }> = [
      { label: '相对路径', value: 'textures/a.png' },
      { label: '不存在', value: path.join(dataDir, 'textures', 'nope.png') },
      { label: '目录外', value: outside },
      { label: '非图片扩展名', value: notImage },
      { label: '软链逃逸', value: link },
    ];

    for (const { label, value } of cases) {
      const failure = await captureAssignFailure(host, {
        character: 'ch_kimi', prompt: '合规正文', referenceFiles: [value],
      });
      expect({ label, code: failure.code }).toEqual({ label, code: 'invalid_arguments' });
    }

    expect(dispatched).toHaveLength(0);
    expect(store.getState().tasks ?? []).toEqual([]);
  });

  it('宿主没接校验端口 → invalid_arguments「当前宿主不支持 referenceFiles」（fail-closed，不放行）', async () => {
    const { host, dispatched } = makeRecordingHost();
    const target = writeImage(path.join(dataDir, 'textures'), 'ref.png');

    const failure = await captureAssignFailure(host, {
      character: 'ch_kimi', prompt: '合规正文', referenceFiles: [target],
    });

    expect(failure.code).toBe('invalid_arguments');
    expect(failure.message).toContain('当前宿主不支持 referenceFiles');
    expect(dispatched).toHaveLength(0);
    expect(store.getState().tasks ?? []).toEqual([]);
  });

  it('端口校验失败 → invalid_arguments 并透出原因（零副作用）', async () => {
    const { host, dispatched } = makeRecordingHost({
      taskReferenceFiles: { probe: () => ({ ok: false, reason: 'referenceFiles[0] 不存在' }) },
    });

    const failure = await captureAssignFailure(host, {
      character: 'ch_kimi', prompt: '合规正文', referenceFiles: ['/tmp/a.png'],
    });

    expect(failure.code).toBe('invalid_arguments');
    expect(failure.message).toContain('referenceFiles[0] 不存在');
    expect(dispatched).toHaveLength(0);
  });

  it('经真实 MCP 分发路径（统一 schema 门 → handler）同样拒收：invalid_arguments、零派单命令', async () => {
    const { host, dispatched } = makeRecordingHost({ taskReferenceFiles: realProbe() });

    const envelope = await callAssignViaGate(host, {
      character: 'ch_kimi', prompt: '合规正文', referenceFiles: [],
    });

    expect(envelope).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
    expect(dispatched).toHaveLength(0);
    expect(store.getState().tasks ?? []).toEqual([]);
  });

  it('inputSchema：referenceFiles 是可选的字符串数组，required 里没有它', () => {
    const schema = taskAssignTool.inputSchema as {
      properties?: Record<string, { type?: string; items?: { type?: string; minLength?: number } }>;
      required?: readonly string[];
    };
    expect(schema.properties?.referenceFiles).toMatchObject({
      type: 'array',
      items: { type: 'string', minLength: 1 },
    });
    expect(schema.required).not.toContain('referenceFiles');
    expect(taskAssignTool.description).toContain('unsupported_kind');
    expect(taskAssignTool.description).toContain('仅 minimax（mcode）支持图像透传');
  });
});

// ============================================================================
// 运行中追加指令（mission_1797008960193_18 S3 · stratix_task_steer）
// ============================================================================

/**
 * 追加指令的真执行环夹具：core 运行时 + 真 task manager + **真 task-service**
 * （transport 挂起到被 abort ⇒ 复刻 cli-transport 的终止路径）+ 宿主端口 `steerTask`。
 *
 * why 用真执行环而不是打桩端口：追加这件事的成败全在
 *   「当前轮被 abort → 续轮接手 → 相位仍是 running」这条链上 ——
 *   打桩端口只能证明"工具调了端口"，证明不了"worker 真的换了口径再跑一轮"。
 */
describe('stratix_task_steer：运行中追加指令（mission_1797008960193_18 S3）', () => {
  const STEER_DRIVER = DEFAULT_EXTERNAL_TASK_DRIVER;

  interface SteerHarness {
    readonly host: McpHost;
    readonly store: CoreStore;
    readonly manager: ReturnType<typeof createTaskManager>;
    /** 执行环服务（task_1797364262794_1）：投递结局读口的真身，排队中途叫停要用。 */
    readonly taskService: ReturnType<typeof createTaskService>;
    stop(): void;
  }

  function makeSteerHarness(options: {
    /** 角色所属副本（缺省 = 默认沙盒；给别的 id ⇒ 归属闸按「不在当前副本」拒）。 */
    readonly characterInstanceId?: string;
    /** 活跃 driver 是否已接管（缺省 = 已接管 STEER_DRIVER）。 */
    readonly claimDriver?: boolean;
    /**
     * 通道在运行中回报的会话 id（缺省 = 不回报 ⇒ 没有会话 id ⇒ 续轮走 restart）。
     * 回报了 ⇒ 同会话续一轮（resume）。
     */
    readonly sessionId?: string;
    /**
     * 那一轮跑成什么样：
     * - `'hang'`（缺省）：一直挂着（被 abort 才收尾）—— 用来打「正在跑」这一档；
     * - `'done'`：立刻收尾（⇒ 任务落终态）；
     * - `'plan'`：吐计划后 PLAN_WAIT（⇒ 任务挂 awaiting_approval）。
     */
    readonly round?: 'hang' | 'done' | 'plan';
    /**
     * 续轮（追加指令之后每一轮）的事件脚本（task_1797364262794_1）：给了就照单吐
     * （每次重投同一份），吐完挂到被 abort —— 用来造 busy 拒绝 / 窗口耗尽的投递现场。
     */
    readonly roundScript?: TransportEvent[];
    /** 是否给 host 挂投递结局读口（缺省挂上，与生产组合根同款；false ⇒ 回执如实 null）。 */
    readonly withOutcomeReader?: boolean;
  } = {}): SteerHarness {
    const character = {
      id: 'ch_kimi',
      name: 'Kimi',
      // plan-first 人设 ⇒ 计划轮结束即挂起（awaiting_approval）—— 与受控停止那组夹具同款。
      persona: options.round === 'plan'
        ? '你是 Kimi\n# 行为规则 RULES\n- 先出计划，经批准后再执行'
        : '你是 Kimi',
      level: 7,
      experience: 120,
      agentKind: 'kimi' as const,
      ...(options.characterInstanceId ? { instanceId: options.characterInstanceId } : {}),
    };
    const store = makeStore({ characters: [character] });
    const runtime = createCoreRuntime({ store });
    const stopRuntime = runtime.start();
    const manager = createTaskManager({ store });
    // 投递现场（task_1797364262794_1）：第几次投递（1 = 首轮，2+ = 续轮重投）。
    let roundCount = 0;
    const taskService = createTaskService({
      getState: () => store.getState(),
      taskManager: manager,
      createTransport: () => ({
        spawn: (_prompt: string, spawnOptions?: SpawnOptions): AsyncIterable<TransportEvent> => ({
          async *[Symbol.asyncIterator](): AsyncIterator<TransportEvent> {
            roundCount += 1;
            if (options.round === 'done') {
              yield { type: 'message', text: '干完了' };
              yield { type: 'done', exitCode: 0, text: '干完了', sessionId: null };
              return;
            }
            if (options.round === 'plan') {
              // 计划轮：吐计划 + PLAN_WAIT ⇒ 任务挂起等批准（awaiting_approval）。
              yield { type: 'message', text: '一、摸底。\nPLAN_WAIT\n' };
              yield { type: 'done', exitCode: 0, text: '一、摸底。\nPLAN_WAIT\n', sessionId: null };
              return;
            }
            if (options.roundScript && roundCount > 1) {
              // 指定脚本：每次投递（含重投）都照单吐一遍，吐完挂到被 abort（与 hang 同收尾）。
              yield* options.roundScript;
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
              return;
            }
            // 通道在运行中回报会话 id ⇒ 续轮可 resume（无会话 id 时是 restart）。
            //   放在 roundScript 分支之后：脚本接管续轮现场时由脚本全权代言（busy 现场
            //   不该先报会话 id —— session 一到就 settle delivered，会盖掉排队事实）。
            if (options.sessionId) yield { type: 'session', sessionId: options.sessionId };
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
    });
    const stopService = taskService.start();
    const drivers = createTaskDriverService();
    if (options.claimDriver !== false) drivers.claim(DEFAULT_INSTANCE_ID, STEER_DRIVER);
    const host: McpHost = {
      ...createCoreMcpHost({
        store,
        dispatch: emitCommand,
        drivers,
        defaultDriver: DEFAULT_EXTERNAL_TASK_DRIVER,
      }),
      steerTask: (taskId: string, instruction: string, by: string) =>
        taskService.steerTask(taskId, instruction, by),
      // 投递结局读口（task_1797364262794_1）：缺省挂上（生产组合根同款——数据面 = 执行环
      //   TaskService 的同名读口）；显式关掉 ⇒ 工具回执 deliveryOutcome 如实 null。
      ...(options.withOutcomeReader === false
        ? {}
        : { steerDeliveryOutcome: (taskId: string) => taskService.steerDeliveryOutcome(taskId) }),
    };
    return {
      host,
      store,
      manager,
      taskService,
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

  interface SteerData {
    readonly taskId: string;
    readonly mode: 'resume' | 'restart';
    readonly at: number;
    readonly instructionChars: number;
    /** 投递结局（可空）：delivered / queued / bounced；null = 无结局可报。 */
    readonly deliveryOutcome?: 'delivered' | 'queued' | 'bounced' | null;
    /** 既有轮询指引（逐字不动）。 */
    readonly poll: { readonly tool: string; readonly args: { readonly task_id: string } };
  }

  async function callSteer(
    host: McpHost,
    args: Record<string, unknown>,
  ): Promise<SteerData> {
    const result = await taskSteerTool.handler(args, host);
    const envelope = result.structuredContent as { ok: boolean; data: SteerData };
    expect(envelope.ok).toBe(true);
    return envelope.data;
  }

  async function callSteerExpectError(
    host: McpHost,
    args: Record<string, unknown>,
  ): Promise<McpToolError> {
    try {
      await taskSteerTool.handler(args, host);
    } catch (error) {
      expect(error).toBeInstanceOf(McpToolError);
      return error as McpToolError;
    }
    throw new Error('应当抛错');
  }

  it('running 相位：受理追加指令 → 回执带 mode / at / instructionChars（有会话 id ⇒ resume）', async () => {
    const h = makeSteerHarness({ sessionId: 'sess-steer-1' });
    try {
      const task = h.manager.assignTask({ characterId: 'ch_kimi', prompt: '跑很久的活' });
      expect(task).not.toBeNull();
      await flush();
      expect(h.store.getState().tasks!.find((t) => t.id === task!.id)?.status).toBe('running');

      const data = await callSteer(h.host, {
        task_id: task!.id,
        instruction: '改成往东走',
        by: STEER_DRIVER,
      });
      expect(data.taskId).toBe(task!.id);
      expect(data.mode).toBe('resume');
      expect(data.instructionChars).toBe('改成往东走'.length);
      expect(data.at).toBeGreaterThan(0);
      // 既有字段逐字不动（task_1797364262794_1）：字段集 = 原五件 + 新增 deliveryOutcome
      //   （poll 是既有轮询指引，本就有）—— 不许夹带别的键。
      expect(Object.keys(data).sort()).toEqual([
        'at',
        'deliveryOutcome',
        'instructionChars',
        'mode',
        'poll',
        'taskId',
      ]);
      expect(data.poll).toEqual({ tool: 'stratix_task_status', args: { task_id: task!.id } });
      // 相位不变：全程 running（不新增状态词）。
      expect(h.store.getState().tasks!.find((t) => t.id === task!.id)?.status).toBe('running');
    } finally {
      h.stop();
    }
  });

  it('没有会话 id 时 mode = restart（重发原合同那一档）', async () => {
    const h = makeSteerHarness();
    try {
      const task = h.manager.assignTask({ characterId: 'ch_kimi', prompt: '跑很久的活' });
      await flush();
      expect(h.store.getState().tasks!.find((t) => t.id === task!.id)?.status).toBe('running');

      const data = await callSteer(h.host, {
        task_id: task!.id,
        instruction: '改成往西走',
        by: STEER_DRIVER,
      });
      expect(data.mode).toBe('restart');
    } finally {
      h.stop();
    }
  });

  it('任务不存在 → task_not_found', async () => {
    const h = makeSteerHarness();
    try {
      const error = await callSteerExpectError(h.host, {
        task_id: 'task_ghost',
        instruction: '换个方向',
        by: STEER_DRIVER,
      });
      expect(error.code).toBe('task_not_found');
    } finally {
      h.stop();
    }
  });

  it('不在当前副本的任务 → task_not_found（归属闸，与 task_cancel 同一口径）', async () => {
    const h = makeSteerHarness({ characterInstanceId: 'wsp_other' });
    try {
      const task = h.manager.assignTask({ characterId: 'ch_kimi', prompt: '别的副本的活' });
      await flush();
      const error = await callSteerExpectError(h.host, {
        task_id: task!.id,
        instruction: '换个方向',
        by: STEER_DRIVER,
      });
      expect(error.code).toBe('task_not_found');
    } finally {
      h.stop();
    }
  });

  it('追加方不是该项目的活跃 driver → driver_not_active', async () => {
    const h = makeSteerHarness({ claimDriver: false });
    try {
      const task = h.manager.assignTask({ characterId: 'ch_kimi', prompt: '跑很久的活' });
      await flush();
      const error = await callSteerExpectError(h.host, {
        task_id: task!.id,
        instruction: '换个方向',
        by: STEER_DRIVER,
      });
      expect(error.code).toBe('driver_not_active');
    } finally {
      h.stop();
    }
  });

  it('allowed_paths 分路只调补授权端口：透传理由与路径，返回同一工作区的 G2 复验结果', async () => {
    const h = makeSteerHarness();
    try {
      const task = h.manager.assignTask({ characterId: 'ch_kimi', prompt: '跑很久的活' });
      await flush();
      const calls: unknown[] = [];
      const authorizeTaskPaths: NonNullable<McpHost['authorizeTaskPaths']> = async (input) => {
        calls.push(input);
        return {
          ok: true,
          taskId: input.taskId,
          taskStatus: 'running',
          addedPaths: ['src/app/__tests__/helpers'],
          allowedPaths: ['src/app', 'src/app/__tests__/helpers'],
          forbiddenPaths: [],
          at: 1234,
          auditPath: '/data/task-artifacts/task/path-authorizations.jsonl',
          workspace: { path: '/data/worktree', branch: 'stratix/task', baseCommit: 'abc123' },
          g2: null,
          // 补授权受理后的墙钟续期留痕（@since task_1798167182871_1）：本替身宿主没接续期执行环
          //   ⇒ 如实记 skipped / no-port（不是「续上了」；也不弱化既有断言）。
          timeoutRenewal: {
            status: 'skipped',
            code: 'no-port',
            addedMs: null,
            requestedMs: null,
            oldDeadlineAt: null,
            newDeadlineAt: null,
            clamped: false,
            message: null,
          },
        };
      };
      const host: McpHost = {
        ...h.host,
        steerTask: async () => { throw new Error('补授权不得中止执行轮'); },
        authorizeTaskPaths,
      };
      const result = await taskSteerTool.handler({
        task_id: task!.id,
        allowed_paths: ['src/app/__tests__/helpers'],
        reason: 'SPEC 漏授权共享夹具',
        by: STEER_DRIVER,
      }, host);
      expect(result.structuredContent).toMatchObject({
        ok: true,
        data: {
          taskId: task!.id,
          taskStatus: 'running',
          addedPaths: ['src/app/__tests__/helpers'],
          at: 1234,
          workspace: { path: '/data/worktree' },
          g2: null,
        },
      });
      expect(calls).toEqual([{
        taskId: task!.id,
        allowedPaths: ['src/app/__tests__/helpers'],
        reason: 'SPEC 漏授权共享夹具',
        by: STEER_DRIVER,
      }]);
      expect(h.store.getState().tasks?.[0].status).toBe('running');
    } finally {
      h.stop();
    }
  });

  it('补授权参数互斥且理由必填；宿主没接端口时如实 internal_error', async () => {
    const h = makeSteerHarness();
    try {
      const task = h.manager.assignTask({ characterId: 'ch_kimi', prompt: '跑很久的活' });
      await flush();
      const mixed = await callSteerExpectError(h.host, {
        task_id: task!.id,
        instruction: '同时给两种操作',
        allowed_paths: ['src/shared'],
        reason: '不应受理',
        by: STEER_DRIVER,
      });
      expect(mixed.code).toBe('invalid_arguments');
      const missingReason = await callSteerExpectError(h.host, {
        task_id: task!.id,
        allowed_paths: ['src/shared'],
        by: STEER_DRIVER,
      });
      expect(missingReason.code).toBe('invalid_arguments');
      const missingPort = await callSteerExpectError(h.host, {
        task_id: task!.id,
        allowed_paths: ['src/shared'],
        reason: '补授权',
        by: STEER_DRIVER,
      });
      expect(missingPort.code).toBe('internal_error');
      expect(missingPort.message).toContain('补授权');
    } finally {
      h.stop();
    }
  });

  it('timeout_ms 分路只调墙钟延长端口：受理回执带新旧期限，合同只延不缩且落审计', async () => {
    const h = makeSteerHarness();
    try {
      const task = h.manager.assignTask({ characterId: 'ch_kimi', prompt: '跑很久的活', timeoutMs: 3000 });
      await flush();
      const calls: unknown[] = [];
      const extendTaskTimeout: NonNullable<McpHost['extendTaskTimeout']> = async (taskId, timeoutMs, reason, by) => {
        calls.push({ taskId, timeoutMs, reason, by });
        return {
          ok: true,
          taskId,
          taskStatus: 'running',
          oldDeadlineAt: 1000,
          newDeadlineAt: 1000 + timeoutMs,
          addedMs: timeoutMs,
          at: 1234,
        };
      };
      const host: McpHost = {
        ...h.host,
        steerTask: async () => { throw new Error('墙钟延长不得中止执行轮'); },
        extendTaskTimeout,
      };
      const result = await taskSteerTool.handler({
        task_id: task!.id,
        timeout_ms: 1000,
        reason: 'worker 还在干活，墙钟不够',
        by: STEER_DRIVER,
      }, host);
      expect(result.structuredContent).toMatchObject({
        ok: true,
        data: {
          taskId: task!.id,
          taskStatus: 'running',
          oldDeadlineAt: 1000,
          newDeadlineAt: 2000,
          addedMs: 1000,
          at: 1234,
          poll: { tool: 'stratix_task_status', args: { task_id: task!.id } },
        },
      });
      expect(calls).toEqual([{
        taskId: task!.id,
        timeoutMs: 1000,
        reason: 'worker 还在干活，墙钟不够',
        by: STEER_DRIVER,
      }]);
    } finally {
      h.stop();
    }
  });

  it('墙钟延长参数互斥且理由必填；宿主没接端口与没在跑的任务都如实拒', async () => {
    const h = makeSteerHarness();
    try {
      const task = h.manager.assignTask({ characterId: 'ch_kimi', prompt: '跑很久的活' });
      await flush();
      const mixed = await callSteerExpectError(h.host, {
        task_id: task!.id,
        instruction: '同时给两种操作',
        timeout_ms: 1000,
        reason: '不应受理',
        by: STEER_DRIVER,
      });
      expect(mixed.code).toBe('invalid_arguments');
      const mixedPaths = await callSteerExpectError(h.host, {
        task_id: task!.id,
        allowed_paths: ['src/shared'],
        timeout_ms: 1000,
        reason: '不应受理',
        by: STEER_DRIVER,
      });
      expect(mixedPaths.code).toBe('invalid_arguments');
      const missingReason = await callSteerExpectError(h.host, {
        task_id: task!.id,
        timeout_ms: 1000,
        by: STEER_DRIVER,
      });
      expect(missingReason.code).toBe('invalid_arguments');
      const missingPort = await callSteerExpectError(h.host, {
        task_id: task!.id,
        timeout_ms: 1000,
        reason: '续命',
        by: STEER_DRIVER,
      });
      expect(missingPort.code).toBe('internal_error');
      expect(missingPort.message).toContain('墙钟');
      const notRunning = await callSteerExpectError(
        { ...h.host, extendTaskTimeout: async () => ({
          ok: false as const,
          code: 'not-running' as const,
          status: 'queued' as const,
          message: '任务「x」当前是 queued 相位，只有运行中的任务能延长墙钟',
        }) },
        { task_id: task!.id, timeout_ms: 1000, reason: '续命', by: STEER_DRIVER },
      );
      expect(notRunning.code).toBe('task_not_steerable');
      expect(notRunning.details?.code).toBe('not-running');
    } finally {
      h.stop();
    }
  });

  it('入参非法各档一律 invalid_arguments（缺 instruction / 空白 / 超 8000 码点 / by 缺失 / by 含空白）', async () => {
    const h = makeSteerHarness();
    try {
      const task = h.manager.assignTask({ characterId: 'ch_kimi', prompt: '跑很久的活' });
      await flush();
      const base = { task_id: task!.id, instruction: '换个方向', by: STEER_DRIVER };
      const cases: Array<Record<string, unknown>> = [
        { ...base, instruction: undefined },
        { ...base, instruction: '   ' },
        { ...base, instruction: 'x'.repeat(8001) },
        { ...base, by: undefined },
        { ...base, by: '   ' },
        { ...base, by: 'has space' },
        { ...base, task_id: undefined },
      ];
      for (const args of cases) {
        const error = await callSteerExpectError(h.host, args);
        expect(error.code).toBe('invalid_arguments');
      }
    } finally {
      h.stop();
    }
  });

  it('没在跑的任务（awaiting_approval）→ task_not_steerable（details 带拒因原文）', async () => {
    const h = makeSteerHarness({ round: 'plan' });
    try {
      const task = h.manager.assignTask({ characterId: 'ch_kimi', prompt: '先出计划的活' });
      await flush();
      expect(h.store.getState().tasks!.find((t) => t.id === task!.id)?.status).toBe(
        'awaiting_approval',
      );
      const error = await callSteerExpectError(h.host, {
        task_id: task!.id,
        instruction: '换个方向',
        by: STEER_DRIVER,
      });
      expect(error.code).toBe('task_not_steerable');
      expect(error.details?.code).toBe('not-running');
      expect(String(error.details?.reason)).toContain('awaiting_approval');
    } finally {
      h.stop();
    }
  });

  it('已终态的任务 → task_not_steerable（终态不改写历史）', async () => {
    const h = makeSteerHarness({ round: 'done' });
    try {
      const task = h.manager.assignTask({ characterId: 'ch_kimi', prompt: '一轮就完的活' });
      await flush();
      const status = h.store.getState().tasks!.find((t) => t.id === task!.id)?.status;
      expect(['completed', 'failed']).toContain(status);
      const error = await callSteerExpectError(h.host, {
        task_id: task!.id,
        instruction: '换个方向',
        by: STEER_DRIVER,
      });
      expect(error.code).toBe('task_not_steerable');
      expect(error.details?.code).toBe('not-running');
      expect(String(error.details?.reason)).toContain(status);
    } finally {
      h.stop();
    }
  });

  it('宿主没有执行环（没接 steerTask 端口）→ internal_error（不假装追加成功）', async () => {
    const h = makeSteerHarness();
    try {
      const task = h.manager.assignTask({ characterId: 'ch_kimi', prompt: '跑很久的活' });
      await flush();
      const bare: McpHost = {
        ...createCoreMcpHost({ store: h.store, dispatch: emitCommand }),
      };
      const error = await callSteerExpectError(bare, {
        task_id: task!.id,
        instruction: '换个方向',
        by: STEER_DRIVER,
      });
      expect(error.code).toBe('internal_error');
      // 拒因要说清是"本进程没有执行环"（不是"任务不行"）—— R2 接线前真机回的就是这句。
      expect(error.message).toContain('执行环');
    } finally {
      h.stop();
    }
  });

  it('副驾白名单放行：stratix_task_steer 在白名单里，副驾端点也装配得出（无悬空项）', () => {
    expect(ATLAS_COPILOT_MCP_TOOL_NAMES).toContain('stratix_task_steer');
    // copilot.ts 装配时校验白名单 ⊆ 默认工具面 ∪ Atlas 工具面 —— 悬空项直接抛错。
    const host: McpHost = {
      getWorldState: () => ({
        units: [],
        missions: [],
        selection: { unitIds: [], previewUnitIds: [], revision: 0 },
        characters: [],
        tasks: [],
        notices: [],
        worldTime: 0,
        selectionGroups: new Map(),
      } as unknown as WorldState),
      dispatchCommand: () => { /* 单测不投命令 */ },
    };
    const server = createAtlasCopilotMcpServer(host);
    expect(server).toBeDefined();
  });

// ============================================================================
// 回执投递结局（task_1797364262794_1）：stratix_task_steer 受理回执带 deliveryOutcome
//   （delivered / queued / bounced / null）—— 数据面 = 执行环 TaskService 的同名读口
//   （受理登记 → 续轮投递现场落账），工具层有界轮询（4s / 50ms）等它说话。
//   host 没接读口 ⇒ 不等待、如实 null；bounced 时回执附退回原因 + 重投指引。
// ============================================================================

describe('stratix_task_steer 回执投递结局（task_1797364262794_1）', () => {
  const STEER_DRIVER = DEFAULT_EXTERNAL_TASK_DRIVER;
  /** busy 指纹（首投必被拒的那句，投递队列模块同款）。 */
  const BUSY_TEXT = 'Session already has an active Turn. Use queue send to deliver the message after it.';

  it('delivered：续轮 CLI 真接了（吐文本）⇒ 回执 deliveryOutcome = delivered', async () => {
    jest.useFakeTimers({ now: 1234, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    const h = makeSteerHarness({
      sessionId: 'sess-a',
      roundScript: [{ type: 'message', text: '追加指令收到，这就办' }],
    });
    try {
      const task = h.manager.assignTask({ characterId: 'ch_kimi', prompt: '跑很久的活' });
      await flush();
      // 回执挂在轮询里；假时钟喂它的 50ms 轮询拍（真实微任务照跑：中止首轮 → 续轮投递）。
      const receipt = callSteer(h.host, {
        task_id: task!.id,
        instruction: '改成往东走',
        by: STEER_DRIVER,
      });
      for (let i = 0; i < 40; i += 1) {
        await flush(30);
        jest.advanceTimersByTime(100);
        await flush(30);
      }
      const data = await receipt;
      expect(data.deliveryOutcome).toBe('delivered');
    } finally {
      jest.useRealTimers();
      h.stop();
    }
  }, 20_000);

  it('queued：进 busy 等待队列后任务被停 ⇒ 最终档不会来 ⇒ 回执如实回 queued', async () => {
    jest.useFakeTimers({ now: 1234, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    const h = makeSteerHarness({
      sessionId: 'sess-a',
      // 脚本照单全吐 ⇒ 12 次重投每次都再被 busy 拒；排队中途把任务停掉，
      //   投递没有最终下文（bounced 不发生）⇒ 回执窗口收口交还 queued。
      roundScript: [{ type: 'error', message: BUSY_TEXT, code: 'nonzero_exit' }],
    });
    try {
      const task = h.manager.assignTask({ characterId: 'ch_kimi', prompt: '跑很久的活' });
      await flush();
      const receipt = callSteer(h.host, {
        task_id: task!.id,
        instruction: '改成往东走',
        by: STEER_DRIVER,
      });
      // 与 app 层 R4 同手法：2s 小步 × 45 ≥ 80s 回执窗口（也不跳过尚未注册的退避定时器）；
      //   第 3 拍（~6s）把任务停掉 —— 排队现场被 abort，投递从此没有最终下文。
      for (let i = 0; i < 45; i += 1) {
        if (i === 3) await h.taskService.stopTask(task!.id, 'queued 回执口径：排队中途叫停');
        await flush(30);
        jest.advanceTimersByTime(2_000);
        await flush(30);
      }
      const data = await receipt;
      expect(data.deliveryOutcome).toBe('queued');
      // queued 是中间态兜底：不附 bounced 的退回诊断。
      expect((data as unknown as { details?: unknown }).details).toBeUndefined();
    } finally {
      jest.useRealTimers();
      h.stop();
    }
  }, 20_000);

  it('bounced：重投窗口耗尽、指令退回受理表 ⇒ 回执带 bounced + 退回原因 + 重投指引', async () => {
    jest.useFakeTimers({ now: 1234, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    const h = makeSteerHarness({
      sessionId: 'sess-a',
      // 脚本照单全吐 ⇒ 12 次重投每次都再被 busy 拒 ⇒ 窗口（1s→2s→4s→8s 封顶，约 77s）耗尽。
      roundScript: [{ type: 'error', message: BUSY_TEXT, code: 'nonzero_exit' }],
    });
    try {
      const task = h.manager.assignTask({ characterId: 'ch_kimi', prompt: '跑很久的活' });
      await flush();
      // 回执挂在轮询里（结局未定 = null，读口无副作用，轮询空转无害）；
      //   下面的假时钟推进同时喂它的 50ms 轮询与投递队列的退避定时器。
      const receipt = callSteer(h.host, {
        task_id: task!.id,
        instruction: '改成往东走',
        by: STEER_DRIVER,
      });
      // 与 app 层 R4 同手法：2s 小步 × 45 ≥ 77s 窗口，不跳过尚未注册的退避定时器。
      for (let i = 0; i < 45; i += 1) {
        await flush(30);
        jest.advanceTimersByTime(2_000);
        await flush(30);
      }
      const data = await receipt;
      expect(data.deliveryOutcome).toBe('bounced');
      // SPEC：bounced 时回执 data 附退回原因 + 重投指引（下一拍重投 / 改用 chat_send）。
      const details = (data as unknown as { details?: { code?: string; reason?: string; redeliveryHint?: string } }).details;
      expect(details?.code).toBe('delivery-bounced');
      expect(details?.reason).toContain('窗口耗尽');
      expect(details?.redeliveryHint).toContain('stratix_task_steer');
      expect(details?.redeliveryHint).toContain('stratix_chat_send');
      // 任务保持 running（绝不判死）；spawn 总数有界 = 首投 + 12 次重投（防无界时钟）。
      expect(h.store.getState().tasks!.find((t) => t.id === task!.id)?.status).toBe('running');
    } finally {
      jest.useRealTimers();
      h.stop();
    }
  }, 60_000);

  it('host 没接读口 ⇒ 不等待、回执 deliveryOutcome 如实 null（可空字段，不造默认值）', async () => {
    const h = makeSteerHarness({
      sessionId: 'sess-a',
      withOutcomeReader: false,
      roundScript: [{ type: 'message', text: '追加指令收到' }],
    });
    try {
      const task = h.manager.assignTask({ characterId: 'ch_kimi', prompt: '跑很久的活' });
      await flush();
      const data = await callSteer(h.host, {
        task_id: task!.id,
        instruction: '改成往东走',
        by: STEER_DRIVER,
      });
      expect(data.deliveryOutcome).toBeNull();
    } finally {
      h.stop();
    }
  }, 20_000);
});
});

// ============================================================================
// 组装根断言（mission_1797017875280_20 R4）：createCoreMcpHost 挂不挂 steerTask 键
// 跟着 options 走。工具层「本进程没有任务执行环」的 internal_error 路径就靠这个键
// 的有无判定 —— 组装不钉住，接线可以悄悄回退（发版 4dd58214 真机就是这个症状）。
// 口径照本文件 `expect('findCharacterRecord' in host).toBe(false)` 同款写法。
// ============================================================================

describe('createCoreMcpHost 组装断言：steerTask 键挂 / 不挂（mission_1797017875280_20 R4）', () => {
  it('options 给了 steerTask ⇒ host 有该键（且就是同一个函数引用）', () => {
    const store = makeStore();
    const steerPort: CoreMcpHostOptions['steerTask'] = async () => {
      throw new Error('组装断言不该调用端口');
    };
    const host = createCoreMcpHost({ store, dispatch: emitCommand, steerTask: steerPort });
    expect('steerTask' in host).toBe(true);
    expect(host.steerTask).toBe(steerPort);
  });

  it('options 没给 steerTask ⇒ host 没有该键（工具据此如实报 internal_error）', () => {
    const store = makeStore();
    const host = createCoreMcpHost({ store, dispatch: emitCommand });
    expect('steerTask' in host).toBe(false);
  });

  it('authorizeTaskPaths 端口同样按 options 透传，缺省不伪装可用', () => {
    const store = makeStore();
    const authorizeTaskPaths: NonNullable<CoreMcpHostOptions['authorizeTaskPaths']> = async () => {
      throw new Error('组装断言不该调用端口');
    };
    const wired = createCoreMcpHost({ store, dispatch: emitCommand, authorizeTaskPaths });
    expect(wired.authorizeTaskPaths).toBe(authorizeTaskPaths);
    const bare = createCoreMcpHost({ store, dispatch: emitCommand });
    expect('authorizeTaskPaths' in bare).toBe(false);
  });
});

// ============================================================================
// argumentContract（mission_1797294524849_7）：每一次 invalid_arguments 都带全量参数契约 ——
//   实证（2026-12-15 08:1x）：传 message（未知字段）、缺 by、instruction 与 allowed_paths
//   同给三连拒，hint 每次只说一条，派单方试错三轮才对。三个场景逐字钉住：
//   前两发发生在 schema 门（assertToolInputMatchesSchema，handler 不可见），第三发在 handler。
// ============================================================================

describe('stratix_task_steer：invalid_arguments 一次性带全参数契约（mission_1797294524849_7）', () => {
  /** 契约全文与 task.ts 的 STEER_ARGUMENT_CONTRACT 同源（经 spec.argumentContract 透传）。 */
  const contractOf = () => {
    if (!taskSteerTool.argumentContract) throw new Error('taskSteerTool 必须声明 argumentContract');
    return taskSteerTool.argumentContract;
  };

  /**
   * 本工具这一层只收的键 = **广播 schema 的 properties**（与门禁层同源）。
   *
   * why 不抄一份清单进断言（task_1798733130055_10 R3 红②的成因）：门禁层
   *   `validation.ts` 就是 `Object.keys(properties).join(' / ')` 列的 ⇒ 断言里再抄一份
   *   就是**第二份真相**，schema 加了参数（instance_id）而清单没跟上 ⇒ 红，
   *   而那条红跟功能无关（hint 本身是对的）。这里从 schema 推 ⇒ 漂移不可能发生。
   */
  const knownKeysOf = () => Object.keys(taskSteerTool.inputSchema.properties ?? {});

  it('场景一：字段名写错（message ≠ instruction）→ 未知字段 hint + 全量契约同发', () => {
    expect(() => assertToolInputMatchesSchema(taskSteerTool, { task_id: 't1', message: '改口径' }))
      .toThrow(McpToolError);
    try {
      assertToolInputMatchesSchema(taskSteerTool, { task_id: 't1', message: '改口径' });
      throw new Error('应当拒收');
    } catch (error) {
      const err = error as McpToolError;
      expect(err.code).toBe('invalid_arguments');
      expect(err.message).toBe('参数 message 不是已知字段');
      // 逐字断言：首因（这一层只收哪些键）在前、契约全文在后 —— 同一条 hint 里不用二次请求。
      expect(err.hint).toBe(
        `本工具这一层只接受这些参数：${knownKeysOf().join(' / ')}；`
        + `键名按 tools/list 广播的 schema 写（驼峰口径；对应的下划线拼写会被归一接受，不在这一层的就是未知字段）；${contractOf()}`,
      );
      // 键清单本身仍要钉住（不然「从 schema 推」会把断言变成同义反复）：
      //   清单是**契约面**（tools/list 广播什么键），增删参数要显式改这里。
      expect(knownKeysOf()).toEqual([
        'task_id',
        'instruction',
        'allowed_paths',
        'reason',
        'by',
        'timeout_ms',
        'instance_id',
      ]);
      // 契约里必须同时说清必填与互斥 —— 三轮试错的另两问都在第一发答完。
      expect(contractOf()).toContain('必填 taskId、by');
      expect(contractOf()).toContain('不可同时给出');
    }
  });

  it('场景二：缺必填 by → 缺失 hint + 全量契约同发', () => {
    try {
      assertToolInputMatchesSchema(taskSteerTool, { task_id: 't1', instruction: '改口径' });
      throw new Error('应当拒收');
    } catch (error) {
      const err = error as McpToolError;
      expect(err.code).toBe('invalid_arguments');
      expect(err.message).toBe('参数 by 缺失');
      expect(err.hint).toBe(`补齐必填参数 by 后重试；${contractOf()}`);
    }
  });

  it('场景三：instruction 与 allowed_paths 同给 → handler 拒收带全量契约（不再只说互斥）', async () => {
    const host = { getWorldState: () => { throw new Error('互斥检查在碰世界态之前，不该读到这里'); } };
    try {
      await taskSteerTool.handler(
        { task_id: 't1', by: 'external:test', instruction: '改口径', allowed_paths: ['src/a'], reason: '补授权' },
        host as unknown as McpHost,
      );
      throw new Error('应当拒收');
    } catch (error) {
      const err = error as McpToolError;
      expect(err.code).toBe('invalid_arguments');
      expect(err.message).toBe('instruction 与 allowed_paths 不能同时给出');
      expect(err.hint).toBe(contractOf());
    }
  });

  it('契约与 tools/list description 同口径：description 明写必填与二选一', () => {
    expect(taskSteerTool.description).toContain('必填 taskId、by');
    expect(taskSteerTool.description).toContain('二选一不可同给');
  });
});
