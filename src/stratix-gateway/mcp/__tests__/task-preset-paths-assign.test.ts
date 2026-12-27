/**
 * 文件职责：**派单面的预置目录登记接线**（@since task_1798177939438_15）——
 *   `stratix_task_assign` 的可选入参 `presetPaths`（repo-relative 目录前缀数组）
 *   必须真的落进交付合同，且派单面自动把条目并入 allowedPaths（预置目录是父会话
 *   预复制进任务 worktree 的运行时依赖，任务期间必然写动，不并入 ⇒ 任务必撞越界）。
 *
 * 口径（与 whitespaceExemptPaths 接线测试同款三态）：
 *   缺省（不出键）/ 合法值（落合同 + 并入 allowedPaths + 归一形态）/ 非法值（零副作用拒收）
 *   + schema 声明断言。
 * 禁止事项：
 *   1. 不打桩 core —— 拒收必须真的没建单、没占角色（零副作用是接线面的卖点）；
 *   2. 不断言 G2 / 集成合并的排除判定语义 —— 那是交付面与合并面的职责，本单只管接线；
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

describe('stratix_task_assign 的预置目录登记接线（presetPaths）', () => {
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
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-preset-paths-'));
    host = createCoreMcpHost({ store, dispatch, dataDir });
  });

  afterEach(() => {
    stopRuntime();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  async function assign(args: Record<string, unknown> = {}): Promise<ToolCallResult> {
    return taskAssignTool.handler({
      character: 'ch_kimi',
      prompt: '派单预置目录登记接线',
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
    throw new Error('预置目录登记应当被拒收，但派单成功了');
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

  it('缺省：合同不带该键，allowedPaths 原样（未登记 = 两层闸门零动作，行为逐字不变）', async () => {
    await assign();

    const delivery = deliveredContract();
    expect('presetPaths' in delivery).toBe(false);
    expect(delivery.presetPaths).toBeUndefined();
    expect(delivery.allowedPaths).toEqual(['src']);
  });

  it('合法条目：落进合同（归一形态）+ 自动并入 allowedPaths（去重保序）', async () => {
    // allowedPaths: ['src'] 不含组合根接线常客 ⇒ wiringDefaults 非空 ⇒ 走二次归一；
    // presetPaths 已入归一白名单 ⇒ 键不洗、并入也保留（接线面一次证两道归一）。
    await assign({ presetPaths: ['.kling-home/', '.kling-home', '.cache-run'] });

    const delivery = deliveredContract();
    expect(delivery.presetPaths).toEqual(['.kling-home', '.kling-home', '.cache-run']);
    // 自动并入（supplementTaskAllowedPaths 口径）：归一去尾斜杠、跳过已有条目 ——
    // allowedPaths 同时含派单方显式条目与全部预置目录，且无重复。
    expect(delivery.allowedPaths).toContain('src');
    expect(delivery.allowedPaths).toContain('.kling-home');
    expect(delivery.allowedPaths).toContain('.cache-run');
    expect(new Set(delivery.allowedPaths).size).toBe(delivery.allowedPaths.length);
  });

  it('forbidden 压住预置目录 ⇒ 合同自相矛盾零副作用拒收（红线不因登记而放宽）', async () => {
    const error = await rejection({
      allowedPaths: ['src'],
      forbiddenPaths: ['.kling-home'],
      presetPaths: ['.kling-home'],
    });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('forbiddenPaths');
    expectZeroSideEffects();
  });

  it('非法条目（绝对路径 / .. 段 / 空串 / .git 段）：随合同归一零副作用拒收', async () => {
    for (const invalid of ['/abs/.kling-home', '../escape', '', '.git/config']) {
      const error = await rejection({ presetPaths: [invalid] });
      expect(error.code).toBe('invalid_arguments');
      expectZeroSideEffects();
    }
  });

  it('schema 声明：array of string（minLength 1），缺省未登记', () => {
    const property = taskAssignTool.inputSchema.properties?.presetPaths;
    expect(property?.type).toBe('array');
    expect(property?.items).toMatchObject({ type: 'string', minLength: 1 });
    expect(property?.description).toContain('缺省不传 = 未登记');
    expect(property?.description).toContain('allowedPaths');
  });
});
