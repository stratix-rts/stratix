/**
 * 文件职责：**派单面的依赖形态登记**（豁免链第三段）——
 *   `stratix_task_assign` 的可选入参 `nodeModulesDependency`（symlink / exempt_real）
 *   必须真的落进交付合同（此前派单方传了被**静默丢弃**，合同面看不到 ⇒ 派单方无从声明豁免）。
 *
 * 事故背景：task_1797561094788_x（node_modules symlink 布局单）因派单无法声明豁免而被迫绕路。
 *
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ core 总线（emitCommand）。
 * 输出：jest 断言 —— 合同三态：缺省（不出键）/ 合法值（落合同）/ 非法值（零副作用拒收）。
 * 禁止事项：
 *   1. 不打桩 core —— 拒收必须真的没建单、没占角色（零副作用是本单点的卖点）；
 *   2. 不断言 G2 回执的 `exemption` 语义 —— 那是交付面（src/app/services/task-delivery-node.ts）
 *      的既有职责（contract.nodeModulesDependency === 'exempt_real' 时它自己留痕），本单只管接线；
 *   3. 不断言其它交付门检查 —— 写范围 / 验收命令 / 预检口径一字不动。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import type { TaskDeliveryContract } from '@stratix-rts/task-engine';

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

describe('stratix_task_assign 的依赖形态登记接线', () => {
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
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-node-modules-dep-'));
    host = createCoreMcpHost({ store, dispatch, dataDir });
  });

  afterEach(() => {
    stopRuntime();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  async function assign(args: Record<string, unknown> = {}): Promise<ToolCallResult> {
    return taskAssignTool.handler({
      character: 'ch_kimi',
      prompt: '派单依赖形态登记接线',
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
    throw new Error('依赖形态登记应当被拒收，但派单成功了');
  }

  /** 落库任务快照上的交付合同（派单方真正能看见的那一份）。 */
  function deliveredContract(): TaskDeliveryContract {
    const tasks = store.getState().tasks ?? [];
    expect(tasks).toHaveLength(1);
    const delivery = tasks[0].workspace?.delivery;
    expect(delivery).toBeDefined();
    return delivery as TaskDeliveryContract;
  }

  function expectZeroSideEffects(): void {
    expect(dispatch).not.toHaveBeenCalled();
    expect(store.getState().tasks ?? []).toEqual([]);
    expect(store.getState().units.every((unit) => unit.status === 'idle')).toBe(true);
  }

  it('缺省：合同不带该键（未登记 ≠ 已豁免）', async () => {
    await assign();

    const delivery = deliveredContract();
    expect('nodeModulesDependency' in delivery).toBe(false);
    expect(delivery.nodeModulesDependency).toBeUndefined();
  });

  it('合法值 exempt_real：落进合同（派单方能声明豁免了）', async () => {
    await assign({ nodeModulesDependency: 'exempt_real' });

    expect(deliveredContract().nodeModulesDependency).toBe('exempt_real');
  });

  it('合法值 symlink：落进合同（形态登记不构成豁免，但也不能被吞掉）', async () => {
    await assign({ nodeModulesDependency: 'symlink' });

    expect(deliveredContract().nodeModulesDependency).toBe('symlink');
  });

  it('非法值：零副作用拒收（不能悄悄当成「未登记」）', async () => {
    const error = await rejection({ nodeModulesDependency: 'exempt' });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('nodeModulesDependency');
    expect(error.message).toContain('exempt_real');
    expectZeroSideEffects();
  });

  it('schema 声明的词表与合同词表一致（两处枚举同源）', () => {
    const property = taskAssignTool.inputSchema.properties?.nodeModulesDependency;
    expect(property?.type).toBe('string');
    expect(property?.enum).toEqual(['symlink', 'exempt_real']);
  });
});
