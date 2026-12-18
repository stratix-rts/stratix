/**
 * 文件职责：派单预检的两处修正的守卫测试 ——
 *   ① **shell 词法**：操作符（`!` `>` `>>` `2>` `|` `&&` `;`）与**重定向目标**
 *      不进「可执行文件 / 仓内路径」校验（task_1797569090089_52）；
 *   ② **.gitignore 冲突警告**：allowedPaths 命中仓库忽略规则时回执带**非阻断**警告
 *      （task_1797569090089_52；事故 task_1797561107765_5：交付落点落在整目录忽略内，
 *      worker 写完无法提交 ⇒ idle 判死）。
 *
 * 三处误判（SPEC §0，同日实测）：
 *   A. verification-command 首词 `!`（shell 逻辑非）被当可执行文件名 ⇒ 拒单；
 *   B. 重定向目标 `2>/dev/null` 被当仓内路径 ⇒ 要求补进 allowedPaths ⇒ 又一次冤杀；
 *   C. allowedPaths 与 .gitignore 语义冲突时静默放行 ⇒ worker 提交不了却没人提示。
 *
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ core 总线（emitCommand）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 派单必须真的建单（放行/拦截都要在真链路上验证）；
 *   2. 不复用全局 worldStore —— 每个用例一份隔离的 store，跑完即弃。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { HudCommand, WorldState } from '../../../core/types';
import { createCoreMcpHost } from '../context';
import { McpToolError } from '../envelope';
import type { McpHost, ToolCallResult } from '../types';
import { taskAssignTool } from '../tools/task';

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

/** 不属于快速档的验收命令 —— 不进基线实跑（基线 worktree 里没有 node_modules，跑 typecheck 必红）。 */
const NEUTRAL_COMMAND = 'node -e "process.exit(0)"';

describe('派单前验收命令预检：操作符与重定向目标不进校验', () => {
  let store: CoreStore;
  let stopRuntime: () => void;
  let dispatch: jest.Mock<void, [HudCommand]>;
  let host: McpHost;
  let dataDir: string;

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    dispatch = jest.fn((command: HudCommand) => emitCommand(command));
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-precheck-shell-'));
    host = createCoreMcpHost({ store, dispatch, dataDir });
  });

  afterEach(() => {
    stopRuntime();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  async function assign(args: Record<string, unknown> = {}): Promise<ToolCallResult> {
    return taskAssignTool.handler({
      character: 'ch_kimi',
      prompt: '派单预检的 shell 词法与 .gitignore 冲突守卫',
      workspace: {},
      allowedPaths: ['src/app'],
      verificationCommands: [NEUTRAL_COMMAND],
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
    throw new Error('预检应当拒派，但派单成功了');
  }

  it('首词 `!`（shell 逻辑非）：不当可执行文件名，照派', async () => {
    const result = await assign({ verificationCommands: ['! node -e "process.exit(0)"'] });

    expect((result.structuredContent as { ok: boolean }).ok).toBe(true);
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('首词 `!` 且后续是 python -m：模块探测照常（不是「缺失首词」拒单）', async () => {
    const result = await assign({ verificationCommands: ['! python3 -m json.tool --help'] });

    expect((result.structuredContent as { ok: boolean }).ok).toBe(true);
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('重定向目标 `2>/dev/null`：不是仓内路径引用，不要求补进 allowedPaths', async () => {
    const result = await assign({
      verificationCommands: ['npx jest src/app/__tests__/x.test.ts 2>/dev/null'],
      allowedPaths: ['src/app'],
    });

    expect((result.structuredContent as { ok: boolean }).ok).toBe(true);
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('重定向目标在引用之前：照样提取真正的引用路径，不误判成越界', async () => {
    const result = await assign({
      verificationCommands: ['npx jest 2>/dev/null src/app/__tests__/x.test.ts'],
      allowedPaths: ['src/app'],
    });

    expect((result.structuredContent as { ok: boolean }).ok).toBe(true);
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('真越界的引用仍然拒派（重定向修正不放宽覆盖判定）', async () => {
    const error = await rejection({
      verificationCommands: ['npx jest src/other/x.test.ts 2>/dev/null'],
      allowedPaths: ['src/app'],
    });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('src/other/x.test.ts');
    expect(dispatch).not.toHaveBeenCalled();
    expect(store.getState().tasks ?? []).toEqual([]);
  });
});

describe('派单前 .gitignore 冲突警告（非阻断）', () => {
  let store: CoreStore;
  let stopRuntime: () => void;
  let dispatch: jest.Mock<void, [HudCommand]>;
  let host: McpHost;
  let dataDir: string;

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    dispatch = jest.fn((command: HudCommand) => emitCommand(command));
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-gitignore-conflict-'));
    host = createCoreMcpHost({ store, dispatch, dataDir });
  });

  afterEach(() => {
    stopRuntime();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  async function assign(args: Record<string, unknown> = {}): Promise<ToolCallResult> {
    return taskAssignTool.handler({
      character: 'ch_kimi',
      prompt: '派单预检的 .gitignore 冲突守卫',
      workspace: {},
      allowedPaths: ['src/app'],
      verificationCommands: [NEUTRAL_COMMAND],
      ...args,
    }, host);
  }

  it('allowedPaths 落在被忽略的目录内：回执带非阻断警告，派单照旧成立', async () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const result = await assign({ allowedPaths: ['reports/release-acceptance'] });
    const data = (result.structuredContent as { data: Record<string, unknown> }).data;

    const conflict = data.gitignore_conflict as {
      status: string;
      findings: Array<{ path: string; kind: string; rule_source: string; rule_pattern: string }>;
      warning: string;
    };
    expect(conflict).toBeDefined();
    expect(conflict.status).toBe('warned');
    expect(conflict.findings.map((finding) => finding.path)).toContain('reports/release-acceptance');
    const finding = conflict.findings.find((item) => item.path === 'reports/release-acceptance');
    expect(finding?.kind).toBe('inside_ignored');
    // 规则出处是**仓库真实规则**（git check-ignore -v 的原文），不是复制的语义。
    expect(finding?.rule_source).toMatch(/^\.gitignore:\d+$/);
    expect(finding?.rule_pattern.length ?? 0).toBeGreaterThan(0);
    expect(conflict.warning).toContain('reports/release-acceptance');
    // 非阻断：单照样建、角色照样不占。
    expect(warning).toHaveBeenCalled();
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('没有冲突：回执不带该键（零命中时形状不变）', async () => {
    const result = await assign({ allowedPaths: ['src/app'] });
    const data = (result.structuredContent as { data: Record<string, unknown> }).data;

    expect(data.gitignore_conflict).toBeUndefined();
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });
});
