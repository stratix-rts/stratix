import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { emitCommand } from '../../../../core/bus';
import { createCoreRuntime } from '../../../../core/runtime';
import { createStore, type CoreStore } from '../../../../core/store';
import type { HudCommand, WorldState } from '../../../../core/types';
import { createCoreMcpHost } from '../../context';
import { McpToolError } from '../../envelope';
import { createDefaultMcpServer } from '../../server';
import type { JsonRpcSuccessResponse, McpHost, ToolCallResult } from '../../types';
import { taskAssignTool } from '../task';

const INCIDENT_COMMANDS = [
  {
    round: 'R3',
    command: 'npx eslint --max-warnings 0 src/hud/screens/atlas-screen.ts src/hud/__tests__/atlas-screen.test.ts',
    ignoredPath: 'src/hud/__tests__/atlas-screen.test.ts',
  },
  {
    round: 'R4',
    command: 'npx eslint --max-warnings 0 src/hud/panels/command-panel.ts src/hud/__tests__/command-panel-copilot.test.ts',
    ignoredPath: 'src/hud/__tests__/command-panel-copilot.test.ts',
  },
];

function makeStore(): CoreStore {
  return createStore({
    characters: [{
      id: 'ch_kimi',
      name: 'Kimi',
      persona: '你是 Kimi',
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

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, encoding: 'utf8' });
}

describe('派单前验收命令基线预检', () => {
  const originalCwd = process.cwd();
  let baselineRoot: string;
  let store: CoreStore;
  let stopRuntime: () => void;
  let dispatch: jest.Mock<void, [HudCommand]>;
  let host: McpHost;

  beforeAll(() => {
    baselineRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-preflight-contract-'));
    fs.writeFileSync(path.join(baselineRoot, 'package.json'), JSON.stringify({
      name: 'stratix-preflight-contract-fixture',
      version: '1.0.0',
    }), 'utf8');
    fs.writeFileSync(path.join(baselineRoot, '.eslintrc.cjs'), `module.exports = {
  ignorePatterns: ['node_modules', '**/*.test.ts', '**/__tests__/**'],
};
`, 'utf8');
    for (const file of [
      'src/index.ts',
      'src/hud/screens/atlas-screen.ts',
      'src/hud/panels/command-panel.ts',
      'src/hud/__tests__/atlas-screen.test.ts',
      'src/hud/__tests__/command-panel-copilot.test.ts',
    ]) {
      const target = path.join(baselineRoot, ...file.split('/'));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, 'export {};\n', 'utf8');
    }
    git(baselineRoot, ['init', '-q', '-b', 'main']);
    git(baselineRoot, ['config', 'user.email', 'preflight@example.invalid']);
    git(baselineRoot, ['config', 'user.name', 'Preflight Fixture']);
    git(baselineRoot, ['add', '.']);
    git(baselineRoot, ['commit', '-q', '-m', 'baseline']);
    process.chdir(baselineRoot);
  });

  afterAll(() => {
    process.chdir(originalCwd);
    fs.rmSync(baselineRoot, { recursive: true, force: true });
  });

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    dispatch = jest.fn((command: HudCommand) => emitCommand(command));
    host = createCoreMcpHost({ store, dispatch });
  });

  afterEach(() => {
    stopRuntime();
  });

  async function assign(args: Record<string, unknown>): Promise<ToolCallResult> {
    return taskAssignTool.handler({
      character: 'ch_kimi',
      prompt: '基线预检回归合同',
      workspace: {},
      allowedPaths: ['src'],
      verificationCommands: ['node -e "process.exit(0)"'],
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
    throw new Error('合同应当被拒收，但派单成功了');
  }

  function expectZeroSideEffects(): void {
    expect(dispatch).not.toHaveBeenCalled();
    expect(store.getState().tasks ?? []).toEqual([]);
    expect(store.getState().units.every((unit) => unit.status === 'idle')).toBe(true);
  }

  it.each(INCIDENT_COMMANDS)('$round 事故合同原文被静态预检拒派，零副作用', async ({ command, ignoredPath }) => {
    const error = await rejection({
      verificationCommands: ['git diff --check', command],
    });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('第 2 条验收命令');
    expect(error.message).toContain(ignoredPath);
    expect(error.message).toContain('.eslintrc.cjs');
    expect(error.message).toContain('**/__tests__/**');
    expect(error.details).toMatchObject({
      reason: 'verification_command_statically_ignored',
      commandType: 'eslint',
      commandIndex: 2,
      command,
      referencedPath: ignoredPath,
    });
    expectZeroSideEffects();
  });

  it('合法 ESLint 合同照常派出，回执形状不变', async () => {
    const command = 'npx eslint --max-warnings 0 src/index.ts';
    const result = await assign({ verificationCommands: [command] });
    const envelope = result.structuredContent as {
      ok: boolean;
      data: { task_id: string; workspace: { verification_commands: string[] } };
    };

    expect(envelope.ok).toBe(true);
    expect(envelope.data.task_id).toMatch(/^task_/);
    expect(envelope.data.workspace.verification_commands).toEqual([command]);
    expect(envelope.data).not.toHaveProperty('baselinePreflight');
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('baselinePreflight 缺省关闭：非 0 命令不在派单前实跑', async () => {
    const result = await assign({ verificationCommands: ['node -e "process.exit(9)"'] });

    expect((result.structuredContent as { ok: boolean }).ok).toBe(true);
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('baselinePreflight 开启且基线红：附全部命令退出码并拒派', async () => {
    const commands = [
      'node -e "process.exit(0)"',
      'node -e "process.exit(7)"',
      'node -e "process.exit(0)"',
    ];
    const error = await rejection({ baselinePreflight: true, verificationCommands: commands });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('第 1 条=0');
    expect(error.message).toContain('第 2 条=7');
    expect(error.message).toContain('第 3 条=0');
    expect(error.details).toMatchObject({
      reason: 'baseline_verification_failed',
      results: [
        { commandIndex: 1, command: commands[0], exitCode: 0, timedOut: false },
        { commandIndex: 2, command: commands[1], exitCode: 7, timedOut: false },
        { commandIndex: 3, command: commands[2], exitCode: 0, timedOut: false },
      ],
    });
    expectZeroSideEffects();
    expect(git(baselineRoot, ['worktree', 'list', '--porcelain'])).not.toContain('stratix-baseline-preflight-');
  });

  it('baselinePreflight 开启且基线绿：照常派出，临时产物与工作区清理', async () => {
    const before = git(baselineRoot, ['worktree', 'list', '--porcelain']);
    const result = await assign({
      baselinePreflight: true,
      verificationCommands: [
        'node -e "require(\'fs\').writeFileSync(\'preflight-artifact.txt\', \'temporary\')"',
        'node -e "process.exit(0)"',
      ],
    });

    expect((result.structuredContent as { ok: boolean }).ok).toBe(true);
    expect(store.getState().tasks ?? []).toHaveLength(1);
    expect(fs.existsSync(path.join(baselineRoot, 'preflight-artifact.txt'))).toBe(false);
    expect(git(baselineRoot, ['worktree', 'list', '--porcelain'])).toBe(before);
  });

  it('不带 verificationCommands：沿用既有 invalid_arguments，不进入预检', async () => {
    const error = await rejection({ verificationCommands: undefined });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toBe('verificationCommands 必须是非空命令数组');
    expect(error.hint).toBe('给出会在任务 worktree 内真实执行的验收命令，例如 verificationCommands:["npm test -- --runInBand"]');
    expectZeroSideEffects();
  });

  it('baselinePreflight 参数进入 tools/list 广播 schema', async () => {
    const server = createDefaultMcpServer(host);
    const response = await server.handlePayload({
      jsonrpc: '2.0',
      id: 'preflight-tools-list',
      method: 'tools/list',
      params: {},
    }) as JsonRpcSuccessResponse;
    const tools = (response.result as { tools: Array<{ name: string; inputSchema: Record<string, unknown> }> }).tools;
    const assignTool = tools.find((tool) => tool.name === 'stratix_task_assign');
    const properties = assignTool?.inputSchema.properties as Record<string, unknown>;

    expect(properties.baselinePreflight).toMatchObject({ type: 'boolean', default: false });
  });
});
