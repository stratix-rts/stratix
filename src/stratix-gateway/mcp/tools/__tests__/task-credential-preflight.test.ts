/**
 * 单测：派单前通道凭据预检（mission_1797121748846_11）。
 * 缺失/空 requiredEnv ⇒ invalid_arguments，且不 dispatch、不建任务、不占角色；
 * 凭据齐全、无环境凭据要求时仍走原派单路径。dsh 自定义端点按 apiKeyEnv 检查。
 */

import { emitCommand } from '../../../../core/bus';
import { createCoreRuntime } from '../../../../core/runtime';
import { createStore, type CoreStore } from '../../../../core/store';
import type { BuiltinAgentKind, HudCommand, WorldState } from '../../../../core/types';
import { createCoreMcpHost } from '../../context';
import { McpToolError } from '../../envelope';
import type { McpHost, ToolCallResult } from '../../types';
import { taskAssignTool } from '../task';

const ENV_NAMES = [
  'ANTHROPIC_API_KEY',
  'NEWAPI_API_KEY',
  'DEEPSEEK_API_KEY',
  'STRATIX_DSH_MODEL_ENDPOINT',
  'STRATIX_TEST_DSH_KEY',
] as const;

function makeStore(agentKind: BuiltinAgentKind): CoreStore {
  return createStore({
    characters: [{
      id: 'ch_worker',
      name: '凭据预检 worker',
      persona: '按合同执行',
      level: 1,
      experience: 0,
      agentKind,
    }],
    detectedAgents: [{
      kind: agentKind,
      tier: 'T1',
      installed: true,
      status: 'installed',
      version: '1.0.0',
      path: `/usr/local/bin/${agentKind}`,
    }],
    units: [{
      id: 'unit_worker',
      name: '凭据预检 worker',
      status: 'idle',
      missionId: null,
      power: 0,
      characterId: 'ch_worker',
      online: true,
    }],
    tasks: [],
    missions: [],
  } satisfies Partial<WorldState>);
}

describe('派单前通道凭据预检', () => {
  const originalEnv = new Map<string, string | undefined>();
  let store: CoreStore;
  let stopRuntime: (() => void) | undefined;
  let dispatch: jest.Mock<void, [HudCommand]>;
  let host: McpHost;

  beforeEach(() => {
    for (const name of ENV_NAMES) {
      originalEnv.set(name, process.env[name]);
      delete process.env[name];
    }
  });

  afterEach(() => {
    stopRuntime?.();
    stopRuntime = undefined;
    for (const name of ENV_NAMES) {
      const value = originalEnv.get(name);
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    originalEnv.clear();
  });

  function setup(agentKind: BuiltinAgentKind = 'codex'): void {
    store = makeStore(agentKind);
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    dispatch = jest.fn((command: HudCommand) => emitCommand(command));
    host = createCoreMcpHost({ store, dispatch });
  }

  async function assign(args: Record<string, unknown> = {}): Promise<ToolCallResult> {
    return taskAssignTool.handler({
      character: 'ch_worker',
      prompt: '凭据预检回归合同',
      workspace: {},
      allowedPaths: ['src'],
      verificationCommands: ['npm test'],
      ...args,
    }, host);
  }

  async function rejection(args: Record<string, unknown> = {}): Promise<McpToolError> {
    try {
      await assign(args);
    } catch (error) {
      expect(error).toBeInstanceOf(McpToolError);
      return error as McpToolError;
    }
    throw new Error('缺凭据合同应当被拒收，但派单成功了');
  }

  function expectZeroSideEffects(): void {
    expect(dispatch).not.toHaveBeenCalled();
    expect(store.getState().tasks ?? []).toEqual([]);
    expect(store.getState().units.every((unit) => unit.status === 'idle')).toBe(true);
  }

  it.each([undefined, ''])('codex 缺 NEWAPI_API_KEY（值=%p）⇒ 点名拒派且零副作用', async (value) => {
    setup();
    if (value !== undefined) process.env.NEWAPI_API_KEY = value;

    const error = await rejection();

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('CLI 通道「codex」');
    expect(error.message).toContain('NEWAPI_API_KEY');
    expect(error.message).toContain('本次不派单');
    expect(error.details).toMatchObject({
      reason: 'missing_required_env',
      agentKind: 'codex',
      requiredEnv: ['NEWAPI_API_KEY'],
    });
    expectZeroSideEffects();
  });

  it('codex 凭据齐全 ⇒ 原受理回执形状与派单命令不变', async () => {
    setup();
    process.env.NEWAPI_API_KEY = 'test-only-placeholder';

    const result = await assign();
    const envelope = result.structuredContent as {
      ok: boolean;
      data: Record<string, unknown> & {
        task_id: string;
        character: { id: string; agent_kind: string };
        status: string;
      };
    };

    expect(envelope.ok).toBe(true);
    expect(envelope.data.task_id).toMatch(/^task_/);
    expect(envelope.data.character).toMatchObject({ id: 'ch_worker', agent_kind: 'codex' });
    expect(envelope.data.status).toBe('queued');
    expect(Object.keys(envelope.data).sort()).toEqual([
      // task_1798514396126_81：受理回执 queued 时新增 queueReason 五键（键入列同步，断言机制不动）。
      'blocking_task_id',
      'character',
      'driver',
      // task_1797908333930_10：扇出前成本预估（两档计价）+ 累计消耗口径（显式声明）——
      //   受理面恒带这两段（回执要把「这单大约要花多少、累计烧到哪了」说出口）。
      //   键入列本身是这条特性的合法同步点 —— 断言机制（精确清单）不动。
      'fanout_budget',
      'fanout_cost_estimate',
      'idempotency_key',
      'idempotent_replay',
      'idle_timeout_ms',
      'max_output_events',
      'missing_dependency_ids',
      'missing_instance_id',
      'mission_id',
      'origin',
      'poll',
      // task_1798591680085_7：受理回执恒带受理段窗口回显（provision_timeout_ms，没点名 ⇒ null）。
      //   键入列本身是这条特性的合法同步点 —— 断言机制（精确清单）不动。
      'provision_timeout_ms',
      'queue_reason',
      'queue_wait_ms',
      'queued_at',
      'status',
      'task_id',
      // task_1797313713300_6：本夹具派单未显式传 timeout_ms ⇒ 受理回执新带 timeout_default_warning
      //   （缺省超时误杀防御）。键入列本身是这条特性的合法同步点 —— 断言机制（精确清单）不动。
      'timeout_default_warning',
      'timeout_ms',
      'title',
      'wait',
      'workspace',
    ]);
    expect(dispatch).toHaveBeenCalledWith({
      type: 'task.assign',
      characterId: 'ch_worker',
      prompt: '凭据预检回归合同',
      missionId: null,
      timeoutMs: undefined,
      idleTimeoutMs: undefined,
      provisionTimeoutMs: undefined,
      maxOutputEvents: undefined,
      idempotencyKey: undefined,
      driver: 'external:mcp',
      workspace: {
        // task_1797610162708_9：缺省保留**不物化** ⇒ 请求里不出现 retain 键。
        //   （过去这里被物化成 retain: true ⇒ 登记处记成「显式保留」⇒ 回收判据误伤整批工作区；
        //   收尾行为一点不变：有效缺省仍是保留目录，见 workspace.retain ?? true。）
        delivery: {
          allowedPaths: ['src'],
          forbiddenPaths: [],
          verificationCommands: ['npm test'],
        },
      },
    });
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('kimi 无环境凭据要求 ⇒ 不检查其它通道变量，照旧受理', async () => {
    setup('kimi');

    const result = await assign();

    expect((result.structuredContent as { ok: boolean }).ok).toBe(true);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('dsh 自定义端点按 apiKeyEnv 拒派；该变量补齐后受理', async () => {
    setup('dsh');
    process.env.DEEPSEEK_API_KEY = 'default-route-placeholder';
    process.env.STRATIX_DSH_MODEL_ENDPOINT = JSON.stringify({
      provider: 'test-route',
      api: 'openai-completions',
      baseURL: 'https://gateway.example/v1',
      model: 'test-model',
      apiKeyEnv: 'STRATIX_TEST_DSH_KEY',
    });

    const error = await rejection();
    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('STRATIX_TEST_DSH_KEY');
    expect(error.message).not.toContain('DEEPSEEK_API_KEY');
    expect(error.details).toMatchObject({
      reason: 'missing_required_env',
      agentKind: 'dsh',
      requiredEnv: ['STRATIX_TEST_DSH_KEY'],
    });
    expectZeroSideEffects();

    process.env.STRATIX_TEST_DSH_KEY = 'test-only-placeholder';
    const result = await assign();
    expect((result.structuredContent as { ok: boolean }).ok).toBe(true);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });
});
