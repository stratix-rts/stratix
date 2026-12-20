/**
 * 文件职责：**合同↔验收一致性预检**的受理面单测（stratix_task_assign 真跑）。
 *
 * 钉死的四条口径（SPEC mission_1797725381009_5 §3）：
 *   1. 差集非空 ⇒ 回执带 `contract_acceptance_consistency` 键（findings 逐条点名 +
 *      补合同建议），**不拦派单**（非阻断：派单方可能有正当理由让某文件落在合同外）；
 *   2. 差集为空 ⇒ 零干扰零告警（回执**连键都不带** —— 形状与旧版逐字不变）；
 *   3. `autoExtendAllowedPaths` **缺省关**（不给这个键 ⇒ 合同一个字节都不动）；
 *   4. forbiddenPaths 里的强制触点**永不被预检放宽**（显式 true 也不并）。
 *
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ core 总线（emitCommand）。
 * 禁止事项：
 *   1. 不打桩 core —— 合同改没改要从**真的发出去的那条 task.assign 命令**里读；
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
import type { McpHost, ToolCallResult } from '../types';
import { taskAssignTool } from '../tools/task';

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

describe('stratix_task_assign 的合同↔验收一致性预检', () => {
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
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-contract-acceptance-'));
    host = createCoreMcpHost({ store, dispatch, dataDir });
  });

  afterEach(() => {
    stopRuntime();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  async function assign(args: Record<string, unknown> = {}): Promise<ToolCallResult> {
    return taskAssignTool.handler({
      character: 'ch_kimi',
      prompt: '做点普通改动',
      workspace: {},
      allowedPaths: ['src'],
      verificationCommands: ['npm test'],
      ...args,
    }, host);
  }

  function receiptData(result: ToolCallResult): Record<string, unknown> {
    return (result.structuredContent as { data: Record<string, unknown> }).data;
  }

  /** 真的发出去的那条 task.assign 命令里带的合同（= 落库的那份）。 */
  function dispatchedAllowedPaths(): readonly string[] {
    const command = dispatch.mock.calls
      .map(([value]) => value)
      .find((value) => value.type === 'task.assign') as
      | { workspace?: { delivery?: { allowedPaths?: readonly string[] } } }
      | undefined;
    return command?.workspace?.delivery?.allowedPaths ?? [];
  }

  it('差集为空 ⇒ 零干扰（回执连键都不带）', async () => {
    const result = await assign({
      prompt: '把 src/app/services/team-guardrail-contract.ts 的常量补齐',
      allowedPaths: ['src/app/services'],
      verificationCommands: ['npm test'],
    });
    const data = receiptData(result);
    expect(data.contract_acceptance_consistency).toBeUndefined();
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('差集非空 ⇒ 警告 + 补合同建议（不拦派单），回执带键', async () => {
    const result = await assign({
      prompt: '真机走通一遍，把证据落 reports/live/2026-12-19-demo/ 下（截图 + 状态 JSON）',
      allowedPaths: ['src/app/services'],
      verificationCommands: ['npm test'],
    });
    const data = receiptData(result);
    const gap = data.contract_acceptance_consistency as {
      status: string;
      findings: { path: string; kind: string }[];
      suggested_allowed_paths: string[];
      auto_extended: boolean;
      warning: string;
    };
    expect(gap).toBeDefined();
    expect(gap.status).toBe('warned');
    expect(gap.findings.map((entry) => entry.path)).toContain('reports/live/2026-12-19-demo');
    expect(gap.suggested_allowed_paths).toContain('reports/live/2026-12-19-demo');
    expect(gap.auto_extended).toBe(false);
    expect(gap.warning).toContain('reports/live/2026-12-19-demo');
    // 非阻断：单照派（任务真的建出来了）。
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('★ 开关缺省关：不给 autoExtendAllowedPaths ⇒ 合同一个字节都不动', async () => {
    await assign({
      prompt: '真机走通一遍，把证据落 reports/live/2026-12-19-demo/ 下',
      allowedPaths: ['src/app/services'],
      verificationCommands: ['npm test'],
    });
    expect(dispatchedAllowedPaths()).not.toContain('reports/live/2026-12-19-demo');
  });

  it('显式 autoExtendAllowedPaths=true ⇒ 强制触点并进合同的 allowedPaths', async () => {
    const result = await assign({
      prompt: '真机走通一遍，把证据落 reports/live/2026-12-19-demo/ 下',
      allowedPaths: ['src/app/services'],
      verificationCommands: ['npm test'],
      autoExtendAllowedPaths: true,
    });
    const data = receiptData(result);
    const gap = data.contract_acceptance_consistency as {
      auto_extended: boolean;
      extended_allowed_paths: string[];
    };
    expect(gap.auto_extended).toBe(true);
    expect(gap.extended_allowed_paths).toContain('reports/live/2026-12-19-demo');
    // 合同面真的变了（落库的那份就是并入后的那份）。
    expect(dispatchedAllowedPaths()).toContain('reports/live/2026-12-19-demo');
  });

  it('★ forbidden 永不被放宽：红线里的强制触点只报矛盾，even 显式 true 也不并', async () => {
    const result = await assign({
      prompt: '真机走通一遍，把证据落 reports/live/2026-12-19-demo/ 下',
      allowedPaths: ['src/app/services'],
      forbiddenPaths: ['reports/live'],
      verificationCommands: ['npm test'],
      autoExtendAllowedPaths: true,
    });
    const data = receiptData(result);
    const gap = data.contract_acceptance_consistency as {
      findings: { path: string }[];
      forbidden_conflicts: { path: string }[];
      suggested_allowed_paths: string[];
      auto_extended: boolean;
      warning: string;
    };
    expect(gap.findings.map((entry) => entry.path)).toContain('reports/live/2026-12-19-demo');
    expect(gap.forbidden_conflicts.map((entry) => entry.path)).toContain(
      'reports/live/2026-12-19-demo',
    );
    expect(gap.suggested_allowed_paths).not.toContain('reports/live/2026-12-19-demo');
    expect(gap.auto_extended).toBe(false);
    expect(gap.warning).toContain('合同自相矛盾');
    // 红线原样留在合同里（forbiddenPaths 没被改）。
    expect(dispatchedAllowedPaths()).not.toContain('reports/live/2026-12-19-demo');
  });
});
