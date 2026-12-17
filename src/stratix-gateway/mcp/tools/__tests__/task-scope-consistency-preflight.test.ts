/**
 * 文件职责：派单前**写范围自洽预检**的单测（mission_1797119057482_6）。
 *
 * 事故（2026-12-09，task_1796762516479_22）：派单合同把
 *   `src/stratix-gateway/service/__tests__/character-survives-entity-replace.test.ts`
 * 列进 allowedPaths，同时把前缀 `src/stratix-gateway/service` 列进 forbiddenPaths ——
 * 门禁口径 forbidden 优先 ⇒ worker 怎么写都越界，任务注定失败。
 * 现在这类**自相矛盾**的合同在派单前就被拒（invalid_arguments / 零副作用）。
 *
 * 钉住的口径：
 *   a) 相等矛盾（allowed == forbidden）⇒ 拒；
 *   b) 前缀矛盾（allowed 落在 forbidden 的路径段前缀之下）⇒ 拒；
 *   c) 路径段边界（`src/a/b` vs `src/a/bc`）⇒ **不**算矛盾；
 *   d) 派生 `__tests__` 白名单与 forbidden 矛盾 ⇒ 同样拒（MCP 侧收到的是合并后的清单）；
 *   e) 完全自洽 / 不带 forbiddenPaths ⇒ 回执与现状逐字不变；
 *   f) 脚本层与 MCP 层对同一份合同都拦，且点名文案一致。
 *
 * 禁止事项：不在本文件改门禁语义（forbidden 优先不动）—— 本单只加派单前拦截。
 */

import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { emitCommand } from '../../../../core/bus';
import { DEFAULT_WIRING_SCOPE_PATHS } from '../../../../core/dispatch';
import { createCoreRuntime } from '../../../../core/runtime';
import { createStore, type CoreStore } from '../../../../core/store';
import type { HudCommand, WorldState } from '../../../../core/types';
import { createCoreMcpHost } from '../../context';
import { McpToolError } from '../../envelope';
import type { McpHost, ToolCallResult } from '../../types';
import { taskAssignTool } from '../task';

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

// __tests__ → tools → mcp → stratix-gateway → src → 仓根
const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const DISPATCH_SCRIPT = path.join(REPO_ROOT, 'scripts', 'stratix-dispatch.py');

/** 脚本层 discover 的哨兵：走到这里说明自洽预检**没有**在本地拦下这份合同。 */
const DISCOVER_SENTINEL = 'DISCOVER_REACHED';

interface ScriptRun {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * 跑一次 scripts/stratix-dispatch.py assign，回报退出码与输出。
 *
 * why 不用真 MCP：仓里 7724 端口上**有活着的实例**（真机）—— 本单不碰运行实例。
 * 这里的 discover 被换成哨兵：脚本若走到 discover 就以哨兵文案 + 非 0 退出，
 * 于是「本地拒派」与「没拦下来」两种结果可分辨，且全程零网络。
 */
function runDispatchScript(extraArgs: readonly string[]): ScriptRun {
  const promptFile = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-scope-fixture-')),
    'prompt.md',
  );
  fs.writeFileSync(promptFile, '写范围自洽预检回归合同\n', 'utf8');
  const argv = [
    'assign',
    '--instance', 'wsp_test',
    '--character', 'kimi',
    '--prompt-file', promptFile,
    '--verification-command', 'npm test',
    ...extraArgs,
  ];
  const harness = [
    'import importlib.util, sys',
    `spec = importlib.util.spec_from_file_location("stratix_dispatch", ${JSON.stringify(DISPATCH_SCRIPT)})`,
    'dispatch = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(dispatch)',
    'def _sentinel(*args, **kwargs):',
    `    raise SystemExit(${JSON.stringify(DISCOVER_SENTINEL)})`,
    'dispatch.discover = _sentinel',
    'sys.exit(dispatch.main(sys.argv[1:]))',
  ].join('\n');
  try {
    const result = spawnSync('python3', ['-c', harness, ...argv], {
      encoding: 'utf8',
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    });
    return {
      status: result.status ?? -1,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
    };
  } finally {
    fs.rmSync(path.dirname(promptFile), { recursive: true, force: true });
  }
}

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

describe('派单前写范围自洽预检', () => {
  let store: CoreStore;
  let stopRuntime: () => void;
  let dispatch: jest.Mock<void, [HudCommand]>;
  let host: McpHost;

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
      prompt: '写范围自洽预检回归合同',
      workspace: {},
      allowedPaths: ['src'],
      verificationCommands: ['npm test'],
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

  it('事故合同原文（allowed 在 forbidden 前缀之下）被拒派，零副作用', async () => {
    const error = await rejection({
      allowedPaths: ['src/stratix-gateway/service/__tests__/character-survives-entity-replace.test.ts'],
      forbiddenPaths: ['src/stratix-gateway/service'],
    });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain(
      'allowedPaths「src/stratix-gateway/service/__tests__/character-survives-entity-replace.test.ts」',
    );
    expect(error.message).toContain('forbiddenPaths「src/stratix-gateway/service」');
    expect(error.message).toContain('本次不派单');
    expect(error.details).toMatchObject({
      reason: 'scope_consistency_conflict',
      allowedPath: 'src/stratix-gateway/service/__tests__/character-survives-entity-replace.test.ts',
      forbiddenPath: 'src/stratix-gateway/service',
    });
    expectZeroSideEffects();
  });

  it('相等矛盾（allowed == forbidden）被拒派，零副作用', async () => {
    const error = await rejection({
      allowedPaths: ['src/app'],
      forbiddenPaths: ['src/app'],
    });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('allowedPaths「src/app」');
    expect(error.message).toContain('forbiddenPaths「src/app」');
    expect(error.details).toMatchObject({
      reason: 'scope_consistency_conflict',
      allowedPath: 'src/app',
      forbiddenPath: 'src/app',
    });
    expectZeroSideEffects();
  });

  it('目录前缀矛盾（allowed 是 forbidden 目录下的子路径）被拒派', async () => {
    const error = await rejection({
      allowedPaths: ['src/a/b/c'],
      forbiddenPaths: ['src/a/b'],
    });

    expect(error.code).toBe('invalid_arguments');
    expect(error.details).toMatchObject({
      reason: 'scope_consistency_conflict',
      allowedPath: 'src/a/b/c',
      forbiddenPath: 'src/a/b',
    });
    expectZeroSideEffects();
  });

  it('路径段边界不算矛盾（src/a/b 与 src/a/bc 各自成对）', async () => {
    const result = await assign({
      allowedPaths: ['src/a/b'],
      forbiddenPaths: ['src/a/bc'],
    });

    const envelope = result.structuredContent as {
      ok: boolean;
      data: { task_id: string; workspace: { allowed_paths: string[]; forbidden_paths: string[] } };
    };
    expect(envelope.ok).toBe(true);
    expect(envelope.data.task_id).toMatch(/^task_/);
    // 生效写范围 = 显式条目 + 组合根接线缺省条目（@since task_1797513034002_65）。
    expect(envelope.data.workspace.allowed_paths).toEqual(effectiveAllowedPaths(['src/a/b']));
    expect(envelope.data.workspace.forbidden_paths).toEqual(['src/a/bc']);
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('forbidden 落在 allowed 之内（收窄写范围）不算矛盾，照旧派出', async () => {
    const result = await assign({
      allowedPaths: ['src/app'],
      forbiddenPaths: ['src/app/secret.ts'],
    });

    const envelope = result.structuredContent as { ok: boolean };
    expect(envelope.ok).toBe(true);
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('归一后相等也算矛盾（allowed 带尾斜杠、forbidden 不带）', async () => {
    const error = await rejection({
      allowedPaths: ['src/app/'],
      forbiddenPaths: ['src/app'],
    });

    expect(error.code).toBe('invalid_arguments');
    expect(error.details).toMatchObject({
      reason: 'scope_consistency_conflict',
      allowedPath: 'src/app',
      forbiddenPath: 'src/app',
    });
    expectZeroSideEffects();
  });

  it('非法路径仍按路径合法性拒（不被自相矛盾抢先）', async () => {
    const error = await rejection({
      allowedPaths: ['../outside'],
      forbiddenPaths: ['src/app'],
    });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('路径不能包含空段、. 或 ..');
    // 路径合法性的裁决在自洽预检**之前**（归一那一步就抛）—— 报的不是「自相矛盾」。
    expect(error.details?.reason).not.toBe('scope_consistency_conflict');
    expectZeroSideEffects();
  });

  it('派生 __tests__ 白名单与 forbidden 矛盾时同样被拒（MCP 侧看到合并后的清单）', async () => {
    const error = await rejection({
      // 脚本层派单时会把显式条目与派生条目合并后送过来 ——
      // src/stratix-gateway/service ⇒ 派生 src/stratix-gateway/__tests__；
      // 派生条目正落在 forbidden 之下 ⇒ 合并后的清单同样自相矛盾。
      allowedPaths: ['src/stratix-gateway/service', 'src/stratix-gateway/__tests__'],
      forbiddenPaths: ['src/stratix-gateway/__tests__'],
    });

    expect(error.code).toBe('invalid_arguments');
    expect(error.details).toMatchObject({
      reason: 'scope_consistency_conflict',
      allowedPath: 'src/stratix-gateway/__tests__',
      forbiddenPath: 'src/stratix-gateway/__tests__',
    });
    expectZeroSideEffects();
  });

  it('不带 forbiddenPaths：回执与现状逐字不变', async () => {
    const result = await assign({ allowedPaths: ['src/app'] });

    const envelope = result.structuredContent as {
      ok: boolean;
      data: { task_id: string; workspace: { allowed_paths: string[] | null; forbidden_paths: string[] | null } };
    };
    expect(envelope.ok).toBe(true);
    expect(envelope.data.task_id).toMatch(/^task_/);
    // 生效写范围 = 显式条目 + 组合根接线缺省条目（@since task_1797513034002_65）。
    expect(envelope.data.workspace.allowed_paths).toEqual(effectiveAllowedPaths(['src/app']));
    expect(envelope.data.workspace.forbidden_paths).toEqual([]);
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('完全自洽的合同：回执形状与现状逐字不变（不多不少一个字段）', async () => {
    const result = await assign({
      allowedPaths: ['src/app', 'scripts/tool.py'],
      forbiddenPaths: ['src/app/forbidden.ts'],
    });

    const envelope = result.structuredContent as {
      ok: boolean;
      data: { workspace: Record<string, unknown> };
    };
    expect(envelope.ok).toBe(true);
    expect(Object.keys(envelope.data.workspace).sort()).toEqual([
      'allowed_paths',
      'base_ref',
      'branch',
      'forbidden_paths',
      'retain',
      'verification_commands',
    ]);
    expect(envelope.data.workspace.allowed_paths).toEqual(effectiveAllowedPaths(['src/app', 'scripts/tool.py']));
    expect(envelope.data.workspace.forbidden_paths).toEqual(['src/app/forbidden.ts']);
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('脚本层与 MCP 层对同一份矛盾合同都拦，点名文案一致', async () => {
    const allowed = 'src/stratix-gateway/service/__tests__/character-survives-entity-replace.test.ts';
    const forbidden = 'src/stratix-gateway/service';

    const error = await rejection({
      allowedPaths: [allowed],
      forbiddenPaths: [forbidden],
    });

    const script = runDispatchScript(['--allowed-path', allowed, '--forbidden-path', forbidden]);

    expect(script.status).not.toBe(0);
    expect(script.stderr).toContain(
      `写范围合同自相矛盾：allowedPaths「${allowed}」被 forbiddenPaths「${forbidden}」压住 —— 本次不派单`,
    );
    // 拒派发生在 discover **之前** —— 哨兵没被触发（没走到派单流程）。
    expect(script.stderr).not.toContain(DISCOVER_SENTINEL);
    // 两层给同一句点名（脚本层多一层 argparse 的 "error: " 前缀）。
    expect(script.stderr).toContain(error.message);
  });

  it('脚本层：派生 __tests__ 白名单与 forbidden 矛盾时也本地拒派', () => {
    // 显式条目 src/stratix-gateway/service ⇒ 脚本自动派生 src/stratix-gateway/__tests__；
    // 派生条目正落在 forbidden 之下 ⇒ 合并后的清单自相矛盾 ⇒ 本地拒派。
    const script = runDispatchScript([
      '--allowed-path', 'src/stratix-gateway/service',
      '--forbidden-path', 'src/stratix-gateway/__tests__',
    ]);

    expect(script.status).not.toBe(0);
    expect(script.stderr).toContain(
      '写范围合同自相矛盾：allowedPaths「src/stratix-gateway/__tests__」被 ' +
      'forbiddenPaths「src/stratix-gateway/__tests__」压住 —— 本次不派单',
    );
    expect(script.stderr).not.toContain(DISCOVER_SENTINEL);
  });

  it('脚本层：自洽合同不因自洽预检被误拒（放行到 discover 之后的派单流程）', () => {
    const script = runDispatchScript([
      '--allowed-path', 'src/a/b',
      '--forbidden-path', 'src/a/bc',
    ]);

    expect(script.stderr).not.toContain('写范围合同自相矛盾');
    // 放行 ⇒ 走到了 discover（本测试里被哨兵拦下，证明预检没误拒）。
    expect(script.stderr).toContain(DISCOVER_SENTINEL);
  });
});
