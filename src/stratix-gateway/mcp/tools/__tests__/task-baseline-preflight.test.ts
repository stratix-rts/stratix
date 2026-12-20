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
import { isFastBaselineCommand, taskAssignTool } from '../task';

const SLOW_BASELINE_COMMAND = 'node -e "setTimeout(() => process.exit(0), 1500)"';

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
  const originalPath = process.env.PATH ?? '';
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
      scripts: { typecheck: 'node -e "process.exit(0)"' },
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
    // 伪 bin：快速档预检实跑需要确定性红/绿，不依赖真 tsc / eslint（也不让单测碰网络）。
    // 前置到 PATH，仅本测试文件的生命周期内生效（jest 每个测试文件独立进程，不会外泄）。
    const fakeBin = path.join(baselineRoot, '.fake-bin');
    fs.mkdirSync(fakeBin, { recursive: true });
    fs.writeFileSync(path.join(fakeBin, 'tsc'), '#!/usr/bin/env sh\nexit 7\n', 'utf8');
    fs.writeFileSync(path.join(fakeBin, 'eslint'), '#!/usr/bin/env sh\nexit 0\n', 'utf8');
    fs.chmodSync(path.join(fakeBin, 'tsc'), 0o755);
    fs.chmodSync(path.join(fakeBin, 'eslint'), 0o755);
    process.env.PATH = `${fakeBin}${path.delimiter}${originalPath}`;
    git(baselineRoot, ['init', '-q', '-b', 'main']);
    git(baselineRoot, ['config', 'user.email', 'preflight@example.invalid']);
    git(baselineRoot, ['config', 'user.name', 'Preflight Fixture']);
    git(baselineRoot, ['add', '.']);
    git(baselineRoot, ['commit', '-q', '-m', 'baseline']);
    process.chdir(baselineRoot);
  });

  afterAll(() => {
    process.chdir(originalCwd);
    process.env.PATH = originalPath;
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

  it('合法 ESLint 合同（off 档只过静态预检）照常派出，回执形状不变', async () => {
    const command = 'npx eslint --max-warnings 0 src/index.ts';
    const result = await assign({ baselinePreflight: 'off', verificationCommands: [command] });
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

  it('baselinePreflight 缺省 fast：jest 类命令（非快速档）不被预跑，零副作用照常派单', async () => {
    const result = await assign({ verificationCommands: ['node -e "process.exit(9)"'] });

    expect((result.structuredContent as { ok: boolean }).ok).toBe(true);
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('baselinePreflight=fast：typecheck 类命令基线红时拒派，附各条退出码', async () => {
    const commands = [
      'npm run typecheck',
      'tsc --noEmit',
    ];
    const error = await rejection({ baselinePreflight: 'fast', verificationCommands: commands });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('baselinePreflight 基线实跑未通过');
    expect(error.message).toContain('第 1 条=退出码 0');
    expect(error.message).toContain('第 2 条=退出码 7');
    expect(error.details).toMatchObject({
      reason: 'baseline_verification_failed',
      results: [
        { commandIndex: 1, command: commands[0], exitCode: 0, timedOut: false },
        { commandIndex: 2, command: commands[1], exitCode: 7, timedOut: false },
      ],
    });
    expectZeroSideEffects();
    expect(git(baselineRoot, ['worktree', 'list', '--porcelain'])).not.toContain('stratix-baseline-preflight-');
  });

  it('baselinePreflight=fast：快速档基线绿照常派出，临时基线 worktree 清理', async () => {
    const before = git(baselineRoot, ['worktree', 'list', '--porcelain']);
    const result = await assign({
      baselinePreflight: 'fast',
      verificationCommands: ['npm run typecheck', 'eslint src/index.ts'],
    });

    expect((result.structuredContent as { ok: boolean }).ok).toBe(true);
    expect(store.getState().tasks ?? []).toHaveLength(1);
    expect(git(baselineRoot, ['worktree', 'list', '--porcelain'])).toBe(before);
  });

  it('baselinePreflight=all：jest 类命令也被预跑，基线红拒派', async () => {
    const commands = [
      'node -e "process.exit(0)"',
      'node -e "process.exit(7)"',
      'node -e "process.exit(0)"',
    ];
    const error = await rejection({ baselinePreflight: 'all', verificationCommands: commands });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('第 1 条=退出码 0');
    expect(error.message).toContain('第 2 条=退出码 7');
    expect(error.message).toContain('第 3 条=退出码 0');
    expect(error.message).not.toContain('命令超时');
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

  it('baselinePreflight=all：全部实跑基线绿照常派出，临时产物与工作区清理', async () => {
    const before = git(baselineRoot, ['worktree', 'list', '--porcelain']);
    const result = await assign({
      baselinePreflight: 'all',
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

  it('baseline_command_timeout_ms：慢命令在足够限时下预检通过', async () => {
    const result = await assign({
      baselinePreflight: 'all',
      baseline_command_timeout_ms: 5_000,
      verificationCommands: [SLOW_BASELINE_COMMAND],
    });

    expect((result.structuredContent as { ok: boolean }).ok).toBe(true);
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('baseline_command_timeout_ms：同一慢命令超时，零副作用拒收且 timedOut=true', async () => {
    const error = await rejection({
      baselinePreflight: 'all',
      baseline_command_timeout_ms: 1_000,
      verificationCommands: [SLOW_BASELINE_COMMAND],
    });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('第 1 条=命令超时');
    expect(error.message).not.toContain('第 1 条=退出码');
    expect(error.details).toMatchObject({
      reason: 'baseline_verification_failed',
      results: [{
        commandIndex: 1,
        command: SLOW_BASELINE_COMMAND,
        exitCode: -1,
        timedOut: true,
      }],
    });
    expectZeroSideEffects();
  });

  it.each([0, -1, 600_001, 1.5])('baseline_command_timeout_ms=%p 非法，零副作用拒收', async (timeoutMs) => {
    const error = await rejection({ baseline_command_timeout_ms: timeoutMs });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('baseline_command_timeout_ms');
    expectZeroSideEffects();
  });

  it('baselinePreflight=off：完全不预跑，快速档红命令也照常派单（回退口径）', async () => {
    const result = await assign({
      baselinePreflight: 'off',
      verificationCommands: ['tsc --noEmit'],
    });

    expect((result.structuredContent as { ok: boolean }).ok).toBe(true);
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it.each([true, false])('baselinePreflight 旧拼写 %p 按未知值拒收', async (legacyValue) => {
    const error = await rejection({ baselinePreflight: legacyValue });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toBe('参数 baselinePreflight 只能是：fast / all / off');
    expectZeroSideEffects();
  });

  it('schema 门同样拒收旧拼写 true（server 层，业务 handler 零执行）', async () => {
    const server = createDefaultMcpServer(host);
    const response = await server.handlePayload({
      jsonrpc: '2.0',
      id: 'preflight-legacy-true',
      method: 'tools/call',
      params: {
        name: 'stratix_task_assign',
        arguments: {
          character: 'ch_kimi',
          prompt: '基线预检回归合同',
          workspace: {},
          allowedPaths: ['src'],
          verificationCommands: ['node -e "process.exit(0)"'],
          baselinePreflight: true,
        },
      },
    }) as JsonRpcSuccessResponse;
    const envelope = (response.result as ToolCallResult).structuredContent as {
      ok: boolean;
      error?: { code: string; message: string };
    };

    expect(envelope.ok).toBe(false);
    expect(envelope.error?.code).toBe('invalid_arguments');
    expect(envelope.error?.message).toContain('baselinePreflight');
    expectZeroSideEffects();
  });

  it('不带 verificationCommands：沿用既有 invalid_arguments，不进入预检', async () => {
    const error = await rejection({ verificationCommands: undefined });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toBe('verificationCommands 必须是非空命令数组');
    expect(error.hint).toBe('给出会在任务 worktree 内真实执行的验收命令，例如 verificationCommands:["npm test -- --runInBand"]');
    expectZeroSideEffects();
  });

  it('baselinePreflight 参数进入 tools/list 广播 schema（string 枚举，缺省 fast）', async () => {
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

    expect(properties.baselinePreflight).toMatchObject({
      type: 'string',
      enum: ['fast', 'all', 'off'],
      default: 'fast',
    });
    expect(properties.baselineCommandTimeoutMs).toMatchObject({
      type: 'integer',
      minimum: 1_000,
      maximum: 600_000,
      default: 300_000,
    });
    expect(properties).not.toHaveProperty('baseline_command_timeout_ms');
  });
});

describe('快速档前缀表（确定性整词前缀，测试逐项钉住）', () => {
  it.each([
    'npm run typecheck',
    'npm run typecheck -- --pretty false',
    '  npm run typecheck  ',
    'tsc',
    'tsc --noEmit',
    '  tsc --noEmit\t',
    'npx tsc --noEmit',
    'npx eslint src/a.ts',
    'eslint',
    'eslint --max-warnings 0 src/index.ts',
  ])('快速档：%p', (command) => {
    expect(isFastBaselineCommand(command)).toBe(true);
  });

  it.each([
    // 整词边界：只共享前缀字符不算（脚本名词表开放，秒级无法静态担保）。
    'npm run typecheck:clean',
    'npm run typecheckx',
    'tsclint --fix',
    // 其它 npm scripts / 长套件 / 构建一律不算。
    'npm run lint',
    'npm test',
    'npm run build',
    'npx jest --silent',
    'npx vue-tsc --noEmit',
    'node -e "process.exit(9)"',
    'node scripts/check.js',
    'jest --ci',
    '',
  ])('非快速档：%p', (command) => {
    expect(isFastBaselineCommand(command)).toBe(false);
  });
});
