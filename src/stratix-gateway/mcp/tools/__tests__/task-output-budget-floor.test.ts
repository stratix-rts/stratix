/**
 * 单测：assign 受理面的**按池输出预算下限**（@since task_1797595459003_1 · R3 返修）。
 *
 * 背景（task_1797584415990_20 · 拾薪 / claude-code）：显式 `max_output_events = 400` 的
 *   合法长任务实跑 26.4 分钟后被 `output_budget_exceeded` 截杀 —— 实测速率 ≈ 15 条/分钟 ⇒
 *   60 分钟合法单最多 ≈ 910 条 ⇒ 400 必然截杀。修法：claude-code 池显式低于 2000 的值在
 *   受理时抬升为 2000（warn 留痕 + 回执回显生效值）；「缺省不限」与「0 → 10000」两条
 *   既有默认逐字不动；其余池不设下限。
 *
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ core 总线（emitCommand）——
 *   不打桩 core（派单必须真的过一遍 core 状态机，与 task-timeout-default-warning.test.ts
 *   同一夹具纪律）。纯函数口径（resolveOutputEventBudget）另有一组直测。
 * 禁止事项：不 mock core；既有测试不删不 skip；门禁不放宽。
 */

import { emitCommand } from '../../../../core/bus';
import { createCoreRuntime } from '../../../../core/runtime';
import { createStore, type CoreStore } from '../../../../core/store';
import { DEFAULT_TASK_MAX_OUTPUT_EVENTS } from '../../../../core/types';
import {
  OUTPUT_EVENT_BUDGET_FLOORS,
  resolveOutputEventBudget,
} from '../output-budget';
import { createCoreMcpHost, type CoreMcpHostOptions } from '../../context';
import { taskAssignTool } from '../task';
import type { McpHost } from '../../types';

interface AssignData {
  task_id: string;
  max_output_events: number | null;
}

function makeStore(): CoreStore {
  return createStore({
    characters: [
      {
        id: 'ch_cc',
        name: '观澜',
        persona: '你是观澜',
        level: 7,
        experience: 120,
        agentKind: 'claude-code',
      },
      {
        id: 'ch_kimi',
        name: 'Kimi',
        persona: '你是 Kimi',
        level: 7,
        experience: 120,
        agentKind: 'kimi',
      },
    ],
    detectedAgents: [
      {
        kind: 'claude-code',
        tier: 'T1',
        installed: true,
        status: 'installed',
        version: '1.0.0',
        path: '/usr/local/bin/claude',
      },
      {
        kind: 'kimi',
        tier: 'T1',
        installed: true,
        status: 'installed',
        version: '1.0.0',
        path: '/usr/local/bin/kimi',
      },
    ],
    units: [
      {
        id: 'unit_cc',
        name: '观澜',
        status: 'idle',
        missionId: null,
        power: 0,
        characterId: 'ch_cc',
        online: true,
      },
      {
        id: 'unit_kimi',
        name: 'Kimi',
        status: 'idle',
        missionId: null,
        power: 0,
        characterId: 'ch_kimi',
        online: true,
      },
    ],
    tasks: [],
    missions: [],
  });
}

async function callAssign(host: McpHost, args: Record<string, unknown> = {}): Promise<AssignData> {
  const result = await taskAssignTool.handler({
    character: 'ch_cc',
    prompt: '按池预算下限验证单',
    workspace: {},
    allowedPaths: ['src'],
    verificationCommands: ['npm test'],
    ...args,
  }, host);
  const envelope = result.structuredContent as { ok: boolean; data: AssignData };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

function taskOf(store: CoreStore, taskId: string): { maxOutputEvents?: number } | undefined {
  return (store.getState().tasks ?? []).find((item) => item.id === taskId);
}

describe('resolveOutputEventBudget 纯函数口径（按池下限表）', () => {
  it('下限表只登记 claude-code，值 = 2000', () => {
    expect(Object.keys(OUTPUT_EVENT_BUDGET_FLOORS)).toEqual(['claude-code']);
    expect(OUTPUT_EVENT_BUDGET_FLOORS['claude-code']).toBe(2000);
  });

  it.each([
    // [说明, requested, agentKind, 期望 effective, 期望 liftedFrom]
    ['缺省不限（undefined）原样放行', undefined, 'claude-code', undefined, null],
    ['归一后的默认 10000（0 已在 task.ts 展开）原样放行', 10_000, 'claude-code', 10_000, null],
    ['claude-code 显式 400 ⇒ 抬升 2000', 400, 'claude-code', 2000, 400],
    ['claude-code 恰在下限（2000）⇒ 原样', 2000, 'claude-code', 2000, null],
    ['claude-code 高于下限（5000）⇒ 原样', 5000, 'claude-code', 5000, null],
    ['未登记池（kimi）显式 400 ⇒ 不抬', 400, 'kimi', 400, null],
    ['agentKind 判不出（null）⇒ 不抬（fail-open）', 400, null, 400, null],
  ])('%s', (_label, requested, agentKind, effective, liftedFrom) => {
    expect(resolveOutputEventBudget(requested, agentKind)).toEqual({ requested, effective, liftedFrom });
  });
});

describe('assign 受理面：按池下限抬升（真实 core 夹具）', () => {
  let store: CoreStore;
  let stopRuntime: () => void;
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    stopRuntime();
    warnSpy.mockRestore();
  });

  const liftWarns = (): string[] =>
    warnSpy.mock.calls
      .map((call) => String(call[0]))
      .filter((text) => text.includes('输出预算下限抬升'));

  const makeHost = (overrides: Partial<CoreMcpHostOptions> = {}): McpHost =>
    createCoreMcpHost({ store, dispatch: emitCommand, ...overrides });

  it('claude-code 显式 400 ⇒ 受理抬升 2000：落库 + 回执生效值 + warn 留痕', async () => {
    const host = makeHost();
    const data = await callAssign(host, { character: 'ch_cc', max_output_events: 400 });

    // 回执回显的是落库生效值（调用方从回执就能看出实际预算）。
    expect(data.max_output_events).toBe(2000);
    // core 快照里也是生效值（执行面原样强制的就是它）。
    expect(taskOf(store, data.task_id)?.maxOutputEvents).toBe(2000);
    // 留痕一行：谁（通道）、从多少、抬到多少。
    const warns = liftWarns();
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain('[stratix_task_assign]');
    expect(warns[0]).toContain('claude-code');
    expect(warns[0]).toContain('400');
    expect(warns[0]).toContain('2000');
  });

  it('claude-code 显式 5000（高于下限）⇒ 原样生效，零 warn', async () => {
    const host = makeHost();
    const data = await callAssign(host, { character: 'ch_cc', max_output_events: 5000 });

    expect(data.max_output_events).toBe(5000);
    expect(taskOf(store, data.task_id)?.maxOutputEvents).toBe(5000);
    expect(liftWarns()).toHaveLength(0);
  });

  it('claude-code 缺省（不传键）⇒ 不限（null）零变化，零 warn', async () => {
    const host = makeHost();
    const data = await callAssign(host, { character: 'ch_cc' });

    expect(data.max_output_events).toBeNull();
    expect(taskOf(store, data.task_id)?.maxOutputEvents).toBeUndefined();
    expect(liftWarns()).toHaveLength(0);
  });

  it('claude-code 传 0 ⇒ 默认 10000（既有默认展开不动），零 warn', async () => {
    const host = makeHost();
    const data = await callAssign(host, { character: 'ch_cc', max_output_events: 0 });

    expect(data.max_output_events).toBe(DEFAULT_TASK_MAX_OUTPUT_EVENTS);
    expect(taskOf(store, data.task_id)?.maxOutputEvents).toBe(DEFAULT_TASK_MAX_OUTPUT_EVENTS);
    expect(liftWarns()).toHaveLength(0);
  });

  it('未登记池（kimi）显式 400 ⇒ 原样生效不抬，零 warn', async () => {
    const host = makeHost();
    const data = await callAssign(host, { character: 'ch_kimi', max_output_events: 400 });

    expect(data.max_output_events).toBe(400);
    expect(taskOf(store, data.task_id)?.maxOutputEvents).toBe(400);
    expect(liftWarns()).toHaveLength(0);
  });

  it('契约文案三方一致：description 与 schema description 同一口径（claude-code 池 2000 下限）', () => {
    expect(taskAssignTool.description).toContain('低于 2000');
    expect(taskAssignTool.description).toContain('claude-code');

    const schema = taskAssignTool.inputSchema.properties?.max_output_events as Record<string, unknown>;
    expect(String(schema.description)).toContain('低于 2000');
    expect(schema.maximum).toBe(1_000_000);
  });
});
