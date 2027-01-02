/**
 * 文件职责：usage 账目的「与派单记录对账」钉住测试（验收线 3）——
 *   账目有两条写路径：wake-adapter 的 exec 信封逐行捕获（usage-envelope-scan →
 *   extractUsageFromResult），以及 task-service 的 onPullRoundUsage 兼容口（pull 与直接派单
 *   共用 transport 信封的 usage 字段）。两条路径最终落同一份 usage 账（usage-ledger-node），读口
 *   （createUsageLedgerReader + summarizeUsageByDimensions）聚合出的合计必须与两侧各自的
 *   派单记录对上：**账面 = 派单记录之和，一条不多、一条不少**。
 * 输入：派单侧 = 真·dsh 信封形状的逐行 stdout（与 usage-envelope-scan 的行语法同构）；
 *   拉取侧 = onPullRoundUsage 端口收到的 UsageEvent（task-service 测试里已钉住其产生时机）。
 * 输出：jest 断言（两侧合计 / 分组对账 / 缺维如实 unknown）。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  createEnvelopeUsageCapture,
} from '../../core/usage/usage-envelope-scan';
import { extractUsageFromResult, type UsageEvent } from '../../core/usage/usage-extract';
import {
  createUsageLedgerReader,
  summarizeUsageByDimensions,
  type UsageTaskResultsPort,
} from '../services/usage-reading';
import { createUsageLedger } from '../services/usage-ledger-node';

/** 基准时刻（本地 2026-12-14 12:00 —— 同一天，day 键一致）。 */
const AT = new Date(2026, 11, 14, 12, 0, 0).getTime();

/**
 * 派单侧的一轮 exec 信封（openclaw `agent exec --json` 的 pretty JSON 顶部形状 ——
 * 每键一行、缩进 2，正是 usage-envelope-scan 状态机认的行语法；cost 子对象的
 * `input / output` 是美元浮点，深度卡着进不了捕获 —— 这条要由断言顺带钉住）。
 */
function dispatchEnvelopeLines(usage: {
  readonly input: number;
  readonly output: number;
  readonly cacheRead?: number;
  readonly costUsd?: { readonly input: number; readonly output: number };
}): string[] {
  return [
    '{',
    '  "ok": true,',
    '  "status": "success",',
    `  "model": "glm-5.3-flash",`,
    '  "payloads": [',
    '    {',
    '      "text": "交付文本",',
    '      "usage": { "input": 1, "output": 1 }', // 嵌套 usage（depth ≥ 3）：不得误收。
    '    }',
    '  ],',
    '  "usage": {',
    ...(usage.cacheRead !== undefined ? [`    "cacheRead": ${usage.cacheRead},`] : []),
    ...(usage.costUsd !== undefined
      ? [`    "cost": { "input": ${usage.costUsd.input}, "output": ${usage.costUsd.output} },`]
      : []),
    `    "input": ${usage.input},`,
    `    "output": ${usage.output},`,
    '    "totalTokens": 0',
    '  },',
    '  "costUsd": 0.01,',
    '  "sessionId": "sess_dispatch_1"',
    '}',
  ];
}

/** 派单侧结算（与 wake-adapter 的 settleShiftUsage 同一条链路：捕获 → snapshot → 抽取）。 */
function settleDispatchUsage(lines: readonly string[], taskId: string, round: number): UsageEvent | null {
  const capture = createEnvelopeUsageCapture();
  for (const line of lines) capture.feed(line);
  const captured = capture.snapshot();
  if (captured === null) return null;
  return extractUsageFromResult(captured, { taskId, round, at: AT });
}

/** 桩任务结果服务：两条派单任务的信封三维（拉取任务不在 done/failed 视图 ⇒ 维全 unknown）。 */
const taskResults: UsageTaskResultsPort = {
  list: async (args) => ({
    tasks:
      args.view === 'done'
        ? [
            { taskId: 'task_dispatch_a', characterId: 'ch-alpha', instanceId: 'wsp_a' },
            { taskId: 'task_dispatch_b', characterId: 'ch-beta', instanceId: null },
          ]
        : [],
    nextCursor: null,
  }),
};

describe('usage 账目与派单记录对账（SAC L2 · v1.60）', () => {
  test('两侧写路径落同一份账：读口聚合合计 = 派单记录之和（一条不多、一条不少）', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-usage-reconcile-'));
    try {
      const ledger = createUsageLedger({ dataDir });

      // 派单侧：两轮班次（信封捕获 → 抽取 → 落账）。A 带缓存命中；B 的信封故意带 cost 子对象
      //   （美元浮点与 token 计数同名）—— 深度卡着不许混进 token 计数（token-only 红线）。
      const dispatchA = settleDispatchUsage(
        dispatchEnvelopeLines({ input: 120, output: 40, cacheRead: 80, costUsd: { input: 0.5, output: 0.25 } }),
        'task_dispatch_a',
        1,
      );
      const dispatchB = settleDispatchUsage(
        dispatchEnvelopeLines({ input: 300, output: 60 }),
        'task_dispatch_b',
        3,
      );
      expect(dispatchA).toEqual({
        taskId: 'task_dispatch_a',
        round: 1,
        inputTokens: 120,
        cachedTokens: 80,
        outputTokens: 40,
        at: AT,
        model: 'glm-5.3-flash',
      });
      expect(dispatchB).toMatchObject({ taskId: 'task_dispatch_b', inputTokens: 300, outputTokens: 60 });
      expect(dispatchB).not.toHaveProperty('cachedTokens'); // B 的信封没带 cacheRead ⇒ 不编造。
      expect(dispatchA).not.toHaveProperty('costUsd'); // token-only：账面不收成本字段。
      ledger.append(dispatchA!);
      ledger.append(dispatchB!);

      // 拉取侧：一轮回合（task-service 的 onPullRoundUsage 端口产物 → 同一份账）。
      const pullRound: UsageEvent = {
        taskId: 'task_pull_1',
        round: 1,
        inputTokens: 7,
        outputTokens: 3,
        at: AT,
      };
      ledger.append(pullRound);

      // 读口（与 stratix_usage_list 同一数据面）聚合 → 对账。
      const reader = createUsageLedgerReader({ dataDir, taskResults });
      const { events, taskIndex } = await reader.readUsageLedger();
      expect(events).toHaveLength(3);

      const report = summarizeUsageByDimensions(events, taskIndex);
      // 总账对上：3 条事件，输入 / 缓存 / 输出各自等于两侧派单记录之和。
      expect(report.count).toBe(3);
      expect(report.totalInput).toBe(120 + 300 + 7);
      expect(report.totalCached).toBe(80);
      expect(report.totalOutput).toBe(40 + 60 + 3);
      // 任务维分组逐条对上派单记录（键 = taskId，条数一条不多）。
      const taskGroups = report.groups.filter((group) => group.kind === 'task');
      expect(taskGroups.map((group) => [group.key, group.count, group.totalInput])).toEqual([
        ['task_dispatch_a', 1, 120],
        ['task_dispatch_b', 1, 300],
        ['task_pull_1', 1, 7],
      ]);
      // 角色维对上信封 join：A → ch-alpha；B 的信封缺 instance（null）如实 unknown，不并入 A。
      // 组键码位序：'(unknown)'（0x28）< 字母，排最前 —— 与 usage-reading.test.ts 同一口径。
      const characterGroups = report.groups.filter((group) => group.kind === 'character');
      expect(characterGroups.map((group) => [group.key, group.totalInput])).toEqual([
        ['(unknown)', 7], // 拉取任务不在任务结果视图里 ⇒ 维如实 unknown。
        ['ch-alpha', 120],
        ['ch-beta', 300],
      ]);
      // day 键对上：三份记录同一天，day 过滤后一条不少（day 口径账落两方共用同一把尺）。
      const dayAll = events.filter((event) => new Date(event.at).toDateString() === new Date(AT).toDateString());
      expect(dayAll).toHaveLength(3);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test('对账缺口如实显形：信封没带 usage（或拉取回合没带）⇒ 账面少记而不是编造', async () => {
    // 派单侧：stdout 没有顶层 usage 块 ⇒ 捕获 snapshot 为 null ⇒ 不落账（wake-adapter 同款）。
    expect(settleDispatchUsage(['{', '  "ok": true,', '  "status": "success"', '}'], 'task_x', 1)).toBeNull();
    // 拉取侧：transport 信封没带 usage ⇒ onPullRoundUsage 不被调（task-service.test.ts 已钉），
    //   账面同样少记 —— 两侧「取不到不编造」同一纪律，对账时缺口显形而不是被 0 掩盖。
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-usage-reconcile-'));
    try {
      const ledger = createUsageLedger({ dataDir });
      const only = settleDispatchUsage(dispatchEnvelopeLines({ input: 10, output: 2 }), 'task_dispatch_a', 1);
      if (only) ledger.append(only);
      const { events } = await createUsageLedgerReader({ dataDir }).readUsageLedger();
      expect(events).toHaveLength(1);
      const report = summarizeUsageByDimensions(events);
      expect(report.totalInput).toBe(10); // 只有派单侧那一轮：少记如实可见。
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test('拉取侧 cached 对账：拉取回合带 cachedTokens ⇒ 账面 totalCached 把它与派单记录一并计入（同一份账）', async () => {
    // @since task_1798833566736_16：拉取式回合的 usage 现在能带缓存命中（transport usage.cached
    //   ⇒ task-service 上报 cachedTokens）—— 对账线钉住：两侧命中进同一个 totalCached，一条不多、一条不少。
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-usage-reconcile-cached-'));
    try {
      const ledger = createUsageLedger({ dataDir });
      // 派单侧：一轮带缓存命中（信封 cacheRead=80 ⇒ cachedTokens=80，与既有口径同链路）。
      const dispatch = settleDispatchUsage(
        dispatchEnvelopeLines({ input: 100, output: 20, cacheRead: 80 }),
        'task_dispatch_a',
        1,
      );
      expect(dispatch).not.toBeNull();
      ledger.append(dispatch!);
      // 拉取侧：一轮带 cached（task-service 上报口在 usage.cached 有值时的产物形状）。
      ledger.append({
        taskId: 'task_pull_1',
        round: 1,
        inputTokens: 50,
        cachedTokens: 30,
        outputTokens: 10,
        at: AT,
      });

      const { events } = await createUsageLedgerReader({ dataDir }).readUsageLedger();
      expect(events).toHaveLength(2);
      const report = summarizeUsageByDimensions(events);
      // 两侧缓存命中共进 totalCached：80 + 30 = 110（账面 = 两侧记录之和）。
      expect(report.count).toBe(2);
      expect(report.totalCached).toBe(110);
      expect(report.totalInput).toBe(100 + 50);
      expect(report.totalOutput).toBe(20 + 10);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
