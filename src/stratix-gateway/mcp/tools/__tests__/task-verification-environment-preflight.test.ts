import { execFile } from 'child_process';

import { emitCommand } from '../../../../core/bus';
import { createCoreRuntime } from '../../../../core/runtime';
import { createStore, type CoreStore } from '../../../../core/store';
import type { HudCommand, WorldState } from '../../../../core/types';
import { createCoreMcpHost } from '../../context';
import { McpToolError } from '../../envelope';
import type { McpHost, ToolCallResult } from '../../types';
import { taskAssignTool } from '../task';

jest.mock('child_process', (): unknown => ({
  ...jest.requireActual('child_process') as Record<string, unknown>,
  execFile: jest.fn(),
}));

const execFileMock = execFile as unknown as jest.Mock;
const actualChildProcess = jest.requireActual('child_process') as Record<string, unknown>;
const actualExecFile = actualChildProcess.execFile as (...args: unknown[]) => unknown;

function makeStore(): CoreStore {
  return createStore({
    characters: [{
      id: 'ch_kimi',
      name: 'Kimi',
      persona: '按合同执行',
      level: 7,
      experience: 120,
      agentKind: 'kimi',
    }],
    detectedAgents: [{
      kind: 'kimi',
      tier: 'T1',
      installed: true,
      status: 'installed',
      version: '1.0.0',
      path: '/usr/local/bin/kimi',
    }],
    units: [{
      id: 'unit_kimi',
      name: 'Kimi',
      status: 'idle',
      missionId: null,
      power: 0,
      characterId: 'ch_kimi',
      online: true,
    }],
    tasks: [],
    missions: [],
  } satisfies Partial<WorldState>);
}

describe('派单前验收命令环境预检', () => {
  let store: CoreStore;
  let stopRuntime: () => void;
  let dispatch: jest.Mock<void, [HudCommand]>;
  let host: McpHost;

  beforeEach(() => {
    execFileMock.mockImplementation((...args: unknown[]) => Reflect.apply(actualExecFile, undefined, args));
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    dispatch = jest.fn((command: HudCommand) => emitCommand(command));
    host = createCoreMcpHost({ store, dispatch });
  });

  afterEach(() => {
    stopRuntime();
    execFileMock.mockReset();
    jest.restoreAllMocks();
  });

  async function assign(args: Record<string, unknown> = {}): Promise<ToolCallResult> {
    return taskAssignTool.handler({
      character: 'ch_kimi',
      prompt: '验收命令环境预检回归合同',
      workspace: {},
      allowedPaths: ['src'],
      verificationCommands: ['python3 -m json.tool --help'],
      ...args,
    }, host);
  }

  async function rejection(args: Record<string, unknown>): Promise<McpToolError> {
    try {
      await assign(args);
    } catch (error) {
      expect(error).toBeInstanceOf(McpToolError);
      return error as McpToolError;
    }
    throw new Error('环境不可行的合同应当被拒收，但派单成功了');
  }

  function expectZeroSideEffects(): void {
    expect(dispatch).not.toHaveBeenCalled();
    expect(store.getState().tasks ?? []).toEqual([]);
    expect(store.getState().units.every((unit) => unit.status === 'idle')).toBe(true);
  }

  it('首词解释器不存在：点名命令序号与缺失物，拒派且零副作用', async () => {
    const missing = '__stratix_missing_python_1797135399228__';
    const error = await rejection({
      verificationCommands: ['node -e "process.exit(0)"', `${missing} -m pytest`],
    });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('第 2 条验收命令');
    expect(error.message).toContain(missing);
    expect(error.details).toEqual({
      reason: 'verification_environment_unavailable',
      commandIndex: 2,
      segmentIndex: 1,
      missing,
    });
    expectZeroSideEffects();
  });

  it('Python -m 模块不可导入：拒派且 details 形状精确', async () => {
    const missing = '__stratix_missing_pytest_1797135399228__';
    const error = await rejection({ verificationCommands: [`python3 -m ${missing}`] });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('第 1 条验收命令');
    expect(error.message).toContain('-m 模块');
    expect(error.message).toContain(missing);
    expect(error.details).toEqual({
      reason: 'verification_environment_unavailable',
      commandIndex: 1,
      segmentIndex: 1,
      missing,
    });
    expectZeroSideEffects();
  });

  it('事故三段链：中间段 Python -m 模块缺失，点名段序号且零副作用', async () => {
    const missing = '__stratix_missing_pytest_1797136462659__';
    const command = `python3 -m json.tool --help && python3 -m ${missing} -q && node -e "process.exit(0)"`;
    const error = await rejection({ verificationCommands: [command] });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('第 1 条验收命令第 2 段环境不可行');
    expect(error.message).toContain('-m 模块');
    expect(error.message).toContain(missing);
    expect(error.details).toEqual({
      reason: 'verification_environment_unavailable',
      commandIndex: 1,
      segmentIndex: 2,
      missing,
    });
    expect(execFileMock.mock.calls.map((call) => (call[1] as string[]).at(-1))).toEqual(['json.tool', missing]);
    expectZeroSideEffects();
  });

  it('复合命令后续段首词缺失：逐段 PATH 检查并点名第三段', async () => {
    const missing = '__stratix_missing_node_1797136462659__';
    const command = `node -e "process.exit(0)"; node -e "process.exit(0)" || ${missing} --version`;
    const error = await rejection({ verificationCommands: [command] });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('第 1 条验收命令第 3 段环境不可行');
    expect(error.details).toEqual({
      reason: 'verification_environment_unavailable',
      commandIndex: 1,
      segmentIndex: 3,
      missing,
    });
    expectZeroSideEffects();
  });

  it('单双引号内的 && 不切段，引号外的 && 正常切段', async () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const command = 'node -e "console.log(\'&&\')" && node -e \'console.log("&&")\'';
    const result = await assign({ verificationCommands: [command] });

    expect((result.structuredContent as { ok: boolean }).ok).toBe(true);
    expect(warning).not.toHaveBeenCalled();
    expect(execFileMock).not.toHaveBeenCalled();
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('转义后的 && 不切段，未支持字面操作符按单段 skipped 放行', async () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const command = 'node -e "process.exit(0)" \\&\\&';
    const result = await assign({ verificationCommands: [command] });

    expect((result.structuredContent as { ok: boolean }).ok).toBe(true);
    expect(warning).toHaveBeenCalledTimes(1);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('第 1 条验收命令环境预检 skipped：unsupported_shell_form'));
    expect(execFileMock).not.toHaveBeenCalled();
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('&&、;、|| 各段可行：原命令进入回执，模块逐段探测', async () => {
    const command = 'python3 -m json.tool --help && node -e "process.exit(0)"; python3 -m json.tool --help || node -e "process.exit(0)"';
    const result = await assign({ verificationCommands: [command] });
    const envelope = result.structuredContent as {
      ok: boolean;
      data: Record<string, unknown> & { workspace: Record<string, unknown> };
    };

    expect(envelope.ok).toBe(true);
    expect(envelope.data).not.toHaveProperty('environmentPreflight');
    expect(envelope.data.workspace.verification_commands).toEqual([command]);
    expect(execFileMock.mock.calls.map((call) => (call[1] as string[]).at(-1))).toEqual(['json.tool', 'json.tool']);
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('空段与连续操作符：逐段记 skipped，不崩溃也不误拒', async () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const command = 'node -e "process.exit(0)" && && || ;';
    const result = await assign({ verificationCommands: [command] });

    expect((result.structuredContent as { ok: boolean }).ok).toBe(true);
    expect(warning).toHaveBeenCalledTimes(4);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('第 2 段环境预检 skipped：unsupported_shell_form'));
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('第 5 段环境预检 skipped：unsupported_shell_form'));
    expect(execFileMock).not.toHaveBeenCalled();
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('未闭合引号：该段解析失败记 skipped，不把后续文本误报成缺失首词', async () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const command = 'node -e "process.exit(0)" && __stratix_missing_unclosed_quote__ \'unterminated';
    const result = await assign({ verificationCommands: [command] });

    expect((result.structuredContent as { ok: boolean }).ok).toBe(true);
    expect(warning).toHaveBeenCalledTimes(1);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('第 2 段环境预检 skipped：unsupported_shell_form'));
    expect(execFileMock).not.toHaveBeenCalled();
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('环境可行：受理回执与派单命令保持原形状', async () => {
    const command = 'python3 -m json.tool --help';
    const result = await assign({ verificationCommands: [command] });
    const envelope = result.structuredContent as {
      ok: boolean;
      data: Record<string, unknown> & { workspace: Record<string, unknown> };
    };

    expect(envelope.ok).toBe(true);
    expect(Object.keys(envelope.data).sort()).toEqual([
      // task_1798514396126_81：受理回执 queued 时新增 queueReason 五键（键入列同步，断言机制不动）。
      'blocking_task_id',
      'character', 'driver',
      // task_1797908333930_10：扇出前成本预估 + 累计消耗口径（受理面恒带这两段）。
      'fanout_budget', 'fanout_cost_estimate',
      'idempotency_key', 'idempotent_replay', 'idle_timeout_ms',
      'max_output_events', 'missing_dependency_ids', 'missing_instance_id', 'mission_id',
      'origin', 'poll',
      // task_1798591680085_7：受理回执恒带 provision_timeout_ms（没点名 ⇒ null）——键入列同步。
      'provision_timeout_ms',
      'queue_reason', 'queue_wait_ms', 'queued_at', 'status', 'task_id',
      // task_1797313713300_6：本夹具派单未显式传 timeout_ms ⇒ 受理回执新带 timeout_default_warning
      //   （缺省超时误杀防御）。键入列本身是这条特性的合法同步点 —— 断言机制（精确清单）不动。
      'timeout_default_warning', 'timeout_ms', 'title', 'wait', 'workspace',
    ]);
    expect(Object.keys(envelope.data.workspace).sort()).toEqual([
      'allowed_paths', 'base_ref', 'branch', 'forbidden_paths', 'retain', 'verification_commands',
    ]);
    expect(envelope.data.workspace.verification_commands).toEqual([command]);
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'task.assign',
      workspace: expect.objectContaining({
        delivery: expect.objectContaining({ verificationCommands: [command] }),
      }),
    }));
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('模块探测子进程超时：记 skipped 并放行，不误杀', async () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    execFileMock.mockImplementation((...args: unknown[]) => {
      const callback = args[args.length - 1] as (error: Error | null, stdout: string, stderr: string) => void;
      queueMicrotask(() => callback(Object.assign(new Error('probe timeout'), {
        killed: true,
        signal: 'SIGTERM',
      }), '', ''));
      return undefined;
    });

    const result = await assign({ verificationCommands: ['python3 -m pytest'] });

    expect((result.structuredContent as { ok: boolean }).ok).toBe(true);
    expect(execFileMock.mock.calls[0][2]).toEqual(expect.objectContaining({ timeout: 10_000 }));
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('skipped：module_probe_timeout'));
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('模块探测同步异常：记 skipped 并放行', async () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    execFileMock.mockImplementation(() => {
      throw new Error('spawn unavailable');
    });

    const result = await assign({ verificationCommands: ['python3 -m pytest'] });

    expect((result.structuredContent as { ok: boolean }).ok).toBe(true);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('skipped：spawn unavailable'));
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('环境变量前缀属于未支持 shell 形态：跳过而不把赋值误报成缺失解释器', async () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const command = 'PYTHONDONTWRITEBYTECODE=1 python3 -m pytest';

    const result = await assign({ verificationCommands: [command] });

    expect((result.structuredContent as { ok: boolean }).ok).toBe(true);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('skipped：unsupported_shell_form'));
    expect(execFileMock).not.toHaveBeenCalled();
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('总预算耗尽：记 skipped 并放行，回执不增加预检字段', async () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Date, 'now')
      .mockReturnValueOnce(0)
      .mockReturnValueOnce(0)
      .mockReturnValue(30_000);

    const result = await assign({ verificationCommands: ['python3 -m pytest'] });
    const envelope = result.structuredContent as { ok: boolean; data: Record<string, unknown> };

    expect(envelope.ok).toBe(true);
    expect(envelope.data).not.toHaveProperty('environmentPreflight');
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('skipped：total_budget_exhausted'));
    expect(execFileMock).not.toHaveBeenCalled();
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });
});
