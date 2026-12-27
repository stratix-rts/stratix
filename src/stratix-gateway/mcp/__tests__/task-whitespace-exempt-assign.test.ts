/**
 * 文件职责：**派单面的内置空白检查豁免登记**（@since task_1797919170023_24）——
 *   `stratix_task_assign` 的可选入参 `whitespaceExemptPaths`（确定性路径前缀数组）
 *   必须真的落进交付合同（此前派单方传了会被归一洗掉/静默丢弃 ⇒ 无法对 G2 内置
 *   空白检查的误杀形态做合同级豁免登记）。
 *
 * 误杀背景：task_1797916649390_17 —— 真机捕获样例（Windows 环境落库的行尾差异）在
 *   已提交内容里带 6 行合法尾随空白，G2 内置检查逐行判罚 ⇒ 整单误判 verification_failed。
 *
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ core 总线（emitCommand）。
 * 输出：jest 断言 —— 合同三态：缺省（不出键）/ 合法值（落合同）/ 非法值（零副作用拒收）
 *   + schema 声明断言。
 * 禁止事项：
 *   1. 不打桩 core —— 拒收必须真的没建单、没占角色（零副作用是本单点的卖点）；
 *   2. 不断言 G2 的豁免判定语义 —— 那是交付面（src/app/services/task-delivery-node.ts）
 *      的职责（contract.whitespaceExemptPaths 命中时它自己摘判罚行并留痕），本单只管接线；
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

describe('stratix_task_assign 的内置空白检查豁免登记接线', () => {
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
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-whitespace-exempt-'));
    host = createCoreMcpHost({ store, dispatch, dataDir });
  });

  afterEach(() => {
    stopRuntime();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  async function assign(args: Record<string, unknown> = {}): Promise<ToolCallResult> {
    return taskAssignTool.handler({
      character: 'ch_kimi',
      prompt: '派单内置空白检查豁免登记接线',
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
    throw new Error('豁免登记应当被拒收，但派单成功了');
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

  it('缺省：合同不带该键（未登记 ≠ 已豁免，行为逐字不变）', async () => {
    await assign();

    const delivery = deliveredContract();
    expect('whitespaceExemptPaths' in delivery).toBe(false);
    expect(delivery.whitespaceExemptPaths).toBeUndefined();
  });

  it('合法条目：落进合同（文件前缀与目录前缀两种形态都可登记）', async () => {
    await assign({
      whitespaceExemptPaths: ['tests/fixtures/capture-20261217.txt', 'tests/fixtures/'],
    });

    expect(deliveredContract().whitespaceExemptPaths)
      .toEqual(['tests/fixtures/capture-20261217.txt', 'tests/fixtures/']);
  });

  it('合法条目在接线缺省补写域触发二次归一后仍然在合同上（贴回不被洗掉）', async () => {
    // allowedPaths: ['src'] 不含组合根接线常客 ⇒ wiringDefaults 非空 ⇒ 走二次归一
    //（normalizeTaskDeliveryContract 是白名单归一，会剥掉未登记的键）。
    await assign({ whitespaceExemptPaths: ['tests/fixtures/capture-20261217.txt'] });

    expect(deliveredContract().whitespaceExemptPaths)
      .toEqual(['tests/fixtures/capture-20261217.txt']);
  });

  it('条目含 ":"：零副作用拒收（不能放进去在交付面静默失效）', async () => {
    const error = await rejection({
      whitespaceExemptPaths: ['tests/fixtures/capture-20261217.txt:3'],
    });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('whitespaceExemptPaths');
    expect(error.message).toContain('":"');
    expectZeroSideEffects();
  });

  it('schema 声明：array of string（minLength 1），缺省无豁免', () => {
    const property = taskAssignTool.inputSchema.properties?.whitespaceExemptPaths;
    expect(property?.type).toBe('array');
    expect(property?.items).toMatchObject({ type: 'string', minLength: 1 });
    expect(property?.description).toContain('缺省不传 = 无豁免');
    expect(property?.description).toContain('":"');
  });
});
