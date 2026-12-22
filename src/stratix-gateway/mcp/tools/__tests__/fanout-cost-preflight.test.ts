/**
 * 契约测试：**扇出前成本预估 + 两道闸**（@since task_1797908333930_10 · mission_1797901872889_63）。
 *
 * 钉三行为（合同原文逐条对应）：
 *   ① **两档计价** —— 受理回执回显「缓存命中 / 未命中」两档单价算出来的预估数字；
 *   ② **80% 预算阈值** —— 本实例累计消耗达阈值 ⇒ 零副作用阻断 + 经既有询问通道请示 owner；
 *   ③ **超扇出询问** —— 单 prompt 扇出子 agent 数超上限 ⇒ 同一通道询问 owner。
 *
 * 外加两条审计面断言：预估落进 usage 账本（同一事实源）、stratix_usage_list 查得到
 * 「当时预估 vs 后续实耗」。
 *
 * 夹具纪律：受理面用**真实 core 运行时**（createCoreRuntime + createStore）+ core 总线
 *   （emitCommand）—— 不打桩 core（派单必须真的过一遍 core 状态机，与
 *   task-output-budget-floor.test.ts 同一夹具纪律）。纯函数口径另有一组直测。
 * 禁止事项：不 mock core；既有测试不删不 skip；门禁不放宽。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { createUsageLedger } from '../../../../app/services/usage-ledger-node';
import { emitCommand } from '../../../../core/bus';
import type { CopilotEventPacket } from '../../../../core/needs-you/event-packet';
import { createCoreRuntime } from '../../../../core/runtime';
import { createStore, type CoreStore } from '../../../../core/store';
import {
  DEFAULT_FANOUT_BUDGET_THRESHOLD_PERCENT,
  DEFAULT_FANOUT_MAX_SUBAGENTS,
  DEFAULT_FANOUT_UNIT_PRICES,
  detectDeclaredFanoutCount,
  estimateFanoutCost,
  evaluateFanoutBudgetGate,
  evaluateFanoutCountGate,
} from '../../../../core/usage/fanout-cost';
import { createCoreMcpHost, type CoreMcpHostOptions } from '../../context';
import { planDialect } from '../../dialect';
import { McpToolError } from '../../envelope';
import { taskAssignTool } from '../task';
import { usageListTool } from '../usage';
import type { McpHost } from '../../types';

/** 受理回执里本单关心的那一段（其余字段用 toMatchObject 局部断言）。 */
interface FanoutReceiptShape {
  task_id: string;
  fanout_cost_estimate: {
    subagent_count: number;
    count_source: string;
    unit_prices: { cached_hit_tokens: number; cache_miss_tokens: number };
    estimated_cached_hit_tokens: number;
    estimated_cache_miss_tokens: number;
    estimated_total_tokens: number;
  };
  fanout_budget: {
    scope: string;
    instance_id: string;
    window_days: number;
    consumed_tokens: number;
    budget_tokens: number;
    threshold_percent: number;
    ratio: number;
    status: string;
  };
  fanout_gate?: { status: string; gate: string; detail: string };
}

function makeStore(): CoreStore {
  return createStore({
    characters: [
      { id: 'ch_cc', name: '观澜', persona: '你是观澜', level: 7, experience: 120, agentKind: 'claude-code' },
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
    ],
    tasks: [],
    missions: [],
  });
}

describe('扇出前成本预估：两档计价与两道闸的纯函数口径', () => {
  it('缺省两档单价 = 7000 / 98000 token（需求监测第 6 期 §5 实测量级）', () => {
    expect(DEFAULT_FANOUT_UNIT_PRICES).toEqual({ cachedHitTokens: 7_000, cacheMissTokens: 98_000 });
  });

  it('两档分别计价：8 个子 agent ⇒ 命中档 56k / 未命中档 784k，总数取未命中档', () => {
    const estimate = estimateFanoutCost({ subagentCount: 8, countSource: 'explicit' });
    expect(estimate.estimatedCachedHitTokens).toBe(56_000);
    expect(estimate.estimatedCacheMissTokens).toBe(784_000);
    expect(estimate.estimatedTotalTokens).toBe(784_000);
  });

  it('提示词里的显式扇出声明能被扫到；普通数字不误判', () => {
    expect(detectDeclaredFanoutCount('把调研拆成 12 个子 agent 并行跑')).toBe(12);
    expect(detectDeclaredFanoutCount('spawn 7 subagents')).toBe(7);
    expect(detectDeclaredFanoutCount('跑 5 个测试、分 3 档')).toBeNull();
  });

  it('80% 阈值闸：达阈（≥）阻断、未达放行、闸关闭放行、读不到放行', () => {
    const base = {
      scope: { scope: 'instance', instanceId: 'wsp_sandbox', windowDays: 7 },
      budgetTokens: 1000,
      thresholdPercent: DEFAULT_FANOUT_BUDGET_THRESHOLD_PERCENT,
      available: true,
    } as const;
    expect(evaluateFanoutBudgetGate({ ...base, consumedTokens: 800 }).action).toBe('block');
    expect(evaluateFanoutBudgetGate({ ...base, consumedTokens: 799 }).action).toBe('allow');
    expect(evaluateFanoutBudgetGate({ ...base, consumedTokens: 800, budgetTokens: 0 }).action).toBe('allow');
    expect(evaluateFanoutBudgetGate({ ...base, consumedTokens: 800, available: false }).action).toBe('allow');
  });

  it('超扇出闸：> 5 阻断、= 5 放行、闸关闭放行', () => {
    expect(evaluateFanoutCountGate(6, DEFAULT_FANOUT_MAX_SUBAGENTS).action).toBe('block');
    expect(evaluateFanoutCountGate(5, DEFAULT_FANOUT_MAX_SUBAGENTS).action).toBe('allow');
    expect(evaluateFanoutCountGate(6, 0).action).toBe('allow');
  });
});

describe('assign 受理面：扇出前成本预估与两道闸（真实 core 夹具）', () => {
  let store: CoreStore;
  let stopRuntime: () => void;
  let dataDir: string;
  let packets: CopilotEventPacket[];
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-fanout-cost-'));
    packets = [];
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    stopRuntime();
    warnSpy.mockRestore();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const makeHost = (overrides: Partial<CoreMcpHostOptions> = {}): McpHost =>
    createCoreMcpHost({
      store,
      dispatch: emitCommand,
      dataDir,
      copilotEvents: { append: async (packet: CopilotEventPacket) => { packets.push(packet); } },
      readUsageLedger: async () => ({
        events: createUsageLedger({ dataDir }).readAll(),
        taskIndex: new Map(),
      }),
      ...overrides,
    });

  const assignArgs = (args: Record<string, unknown> = {}): Record<string, unknown> => ({
    character: 'ch_cc',
    prompt: '扇出成本闸验证单',
    workspace: {},
    allowedPaths: ['src'],
    verificationCommands: ['npm test'],
    ...args,
  });

  const assign = async (
    host: McpHost,
    args: Record<string, unknown> = {},
  ): Promise<FanoutReceiptShape> => {
    const result = await taskAssignTool.handler(assignArgs(args), host);
    const envelope = result.structuredContent as { ok: boolean; data: FanoutReceiptShape };
    expect(envelope.ok).toBe(true);
    return envelope.data;
  };

  const assignExpectError = async (
    host: McpHost,
    args: Record<string, unknown> = {},
  ): Promise<McpToolError> => {
    try {
      await taskAssignTool.handler(assignArgs(args), host);
    } catch (error) {
      expect(error).toBeInstanceOf(McpToolError);
      return error as McpToolError;
    }
    throw new Error('应当抛错');
  };

  /** 往账本里补一笔历史消耗（模拟这周已经烧掉的量）。 */
  const seedConsumption = (tokens: number): void => {
    createUsageLedger({ dataDir }).append({
      taskId: 'task_prev',
      round: 1,
      inputTokens: tokens,
      outputTokens: 0,
      at: Date.now(),
    });
  };

  it('① 两档计价：受理回执回显两档单价与两档预估（缺省 7000 / 98000）', async () => {
    const host = makeHost();
    // max_subagents 抬到 20：这单只验计价，不验闸（闸的行为在下面两组用例里单独钉）。
    const data = await assign(host, { fanout: { subagent_count: 8, max_subagents: 20 } });

    expect(data.fanout_cost_estimate).toEqual({
      subagent_count: 8,
      count_source: 'explicit',
      unit_prices: { cached_hit_tokens: 7_000, cache_miss_tokens: 98_000 },
      estimated_cached_hit_tokens: 56_000,
      estimated_cache_miss_tokens: 784_000,
      estimated_total_tokens: 784_000,
    });
    // 累计消耗口径**显式声明**在回执里（实例口径 + 窗口 + 阈值）。
    expect(data.fanout_budget.scope).toBe('instance');
    expect(data.fanout_budget.threshold_percent).toBe(80);
    expect(data.fanout_budget.window_days).toBe(7);
    expect(data.fanout_budget.status).toBe('within_budget');
    // 没撞闸时**不带** fanout_gate 键（零命中不带键）。
    expect(data.fanout_gate).toBeUndefined();
  });

  it('① 两档计价：提示词里的扇出声明也能扫出来（count_source=prompt_scan）', async () => {
    const host = makeHost();
    const data = await assign(host, {
      prompt: '把这次深研拆成 12 个子 agent 并行跑',
      fanout: { max_subagents: 20 },
    });

    expect(data.fanout_cost_estimate.subagent_count).toBe(12);
    expect(data.fanout_cost_estimate.count_source).toBe('prompt_scan');
    expect(data.fanout_cost_estimate.estimated_cache_miss_tokens).toBe(12 * 98_000);
  });

  it('② 80% 阈值：累计消耗达阈 ⇒ 零副作用阻断 + 经既有询问通道请示 owner', async () => {
    seedConsumption(800);
    const host = makeHost();

    const error = await assignExpectError(host, { fanout: { budget_tokens: 1000 } });

    expect(error.code).toBe('invalid_arguments');
    expect(error.details?.reason).toBe('fanout_budget_threshold_reached');
    expect(error.details?.consumedTokens).toBe(800);
    expect(error.details?.budgetTokens).toBe(1000);
    expect(error.details?.thresholdPercent).toBe(80);
    // 零副作用：一条单都没建。
    expect(store.getState().tasks ?? []).toHaveLength(0);
    // 询问走**既有**通道：副驾事件档案的 question 包。
    expect(packets).toHaveLength(1);
    expect(packets[0].kind).toBe('task_question');
    expect(packets[0].reason).toContain('80.0%');
    expect(packets[0].context.question).toContain('800');
  });

  it('② 80% 阈值：未达阈放行，回执里能看到当时的累计消耗', async () => {
    seedConsumption(799);
    const host = makeHost();

    const data = await assign(host, { fanout: { budget_tokens: 1000 } });

    expect(data.fanout_budget.consumed_tokens).toBe(799);
    expect(data.fanout_budget.status).toBe('within_budget');
    expect(store.getState().tasks ?? []).toHaveLength(1);
    expect(packets).toHaveLength(0);
  });

  it('② 80% 阈值：预算传 0 ⇒ 闸关闭（可关），不阻断', async () => {
    seedConsumption(9_999_999);
    const host = makeHost();

    const data = await assign(host, { fanout: { budget_tokens: 0 } });

    expect(data.fanout_budget.status).toBe('disabled');
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('③ 超扇出：单 prompt 扇出子 agent 数超上限 ⇒ 询问 owner（同一通道）+ 零副作用阻断', async () => {
    const host = makeHost();

    const error = await assignExpectError(host, { fanout: { subagent_count: 8 } });

    expect(error.code).toBe('invalid_arguments');
    expect(error.details?.reason).toBe('fanout_limit_exceeded');
    expect(error.details?.subagentCount).toBe(8);
    expect(error.details?.limit).toBe(5);
    expect(store.getState().tasks ?? []).toHaveLength(0);
    expect(packets).toHaveLength(1);
    expect(packets[0].kind).toBe('task_question');
    expect(packets[0].reason).toContain('8 个子 agent');
  });

  it('③ 超扇出：逃生门 allow_overrun 放行，但**必须留痕**（warn + 回执 fanout_gate 键）', async () => {
    const host = makeHost();

    const data = await assign(host, { fanout: { subagent_count: 8, allow_overrun: true } });

    expect(data.fanout_gate).toMatchObject({ status: 'overridden', gate: 'fanout_count' });
    expect(store.getState().tasks ?? []).toHaveLength(1);
    const warns = warnSpy.mock.calls.map((call) => String(call[0]));
    expect(warns.some((line) => line.includes('扇出成本闸被逃生门放行'))).toBe(true);
  });

  it('可配置：环境变量能把超扇出上限调到 2（部署级第二层配置面）', async () => {
    process.env.STRATIX_FANOUT_MAX_SUBAGENTS = '2';
    try {
      const host = makeHost();
      const error = await assignExpectError(host, { fanout: { subagent_count: 3 } });
      expect(error.details?.reason).toBe('fanout_limit_exceeded');
      expect(error.details?.limit).toBe(2);
      expect(store.getState().tasks ?? []).toHaveLength(0);
    } finally {
      delete process.env.STRATIX_FANOUT_MAX_SUBAGENTS;
    }
  });

  it('fanout 段未知字段拒收（配了没生效比没配更糟）', async () => {
    const host = makeHost();
    const error = await assignExpectError(host, { fanout: { subagent_counts: 8 } });
    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('未知字段');
    expect(store.getState().tasks ?? []).toHaveLength(0);
  });

  it('方言层：fanout 段的驼峰拼写能进到实现内部（下划线口径）', () => {
    const plan = planDialect(taskAssignTool);
    expect(plan.toInternal({ fanout: { subagentCount: 8, budgetTokens: 1000 } })).toEqual({
      fanout: { subagent_count: 8, budget_tokens: 1000 },
    });
  });

  it('④ 审计面：预估落进 usage 账本，stratix_usage_list 查得到「当时预估 vs 后续实耗」', async () => {
    const host = makeHost();
    const data = await assign(host, { fanout: { subagent_count: 8, max_subagents: 20 } });

    // 预估落账（同一本 usage 账 —— 同一事实源）：一条带 estimate 的记录。
    const events = createUsageLedger({ dataDir }).readAll();
    const estimateEvents = events.filter((event) => event.estimate !== undefined);
    expect(estimateEvents).toHaveLength(1);
    expect(estimateEvents[0].taskId).toBe(data.task_id);
    expect(estimateEvents[0].estimate?.estimatedTotalTokens).toBe(784_000);
    // 预估记录**不算消耗**（实耗合计仍是 0，事件条数也不被撑大）。
    expect(events.reduce((sum, event) => sum + event.inputTokens + event.outputTokens, 0)).toBe(0);

    // 后续实耗落账（模拟班次收尾那条真事件）⇒ 读口把两面并排给出来。
    createUsageLedger({ dataDir }).append({
      taskId: data.task_id,
      round: 1,
      inputTokens: 700_000,
      cachedTokens: 20_000,
      outputTokens: 30_000,
      at: Date.now(),
    });

    const usageResult = await usageListTool.handler({ group_by: 'task' }, host);
    const usageEnvelope = usageResult.structuredContent as {
      ok: boolean;
      data: {
        estimates: {
          items: Array<{
            task_id: string;
            estimated_total_tokens: number;
            actual_total_tokens: number;
            actual_found: boolean;
            delta_tokens: number;
          }>;
        };
      };
    };
    expect(usageEnvelope.ok).toBe(true);
    const item = usageEnvelope.data.estimates.items.find((entry) => entry.task_id === data.task_id);
    expect(item).toBeDefined();
    expect(item?.estimated_total_tokens).toBe(784_000);
    expect(item?.actual_total_tokens).toBe(750_000);
    expect(item?.actual_found).toBe(true);
    expect(item?.delta_tokens).toBe(-34_000);
  });
});
