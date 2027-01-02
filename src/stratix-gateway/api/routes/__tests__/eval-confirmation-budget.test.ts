/**
 * 文件职责：`POST /api/tasks/:taskId/evaluation/confirmation`（外部活跃 driver 提交副驾裁决）
 *   **回执预算段**的单测（@since task_1798847227494_11）。
 *
 * why 有这条例外：MCP 口 `stratix_eval_confirm` 的回执里，只有真发生过「成本读不出来」时才多一个
 *   `cost_units_unknown: true`（键不存在 = 成本仍可按已知读）。HTTP 口回的是**整份 next state**，
 *   契约上就该把同一个事实原样带给调用方 —— 本用例钉住「不被裁掉」：
 *   未知成本标志在 HTTP 回执里仍在，已知记录里也没有多出来的键。
 *
 * 输入：真 express 路由（真起 app）+ 假自循环服务（decideForTask 回给定 state）。
 * 输出：jest 断言（200 / 回执 JSON 的 budget 键集）。
 * 禁止事项：
 *   1. 不打桩 HTTP 层（要真走 express 的状态码与 JSON 封装）；
 *   2. 不测裁决语义（判定在 service 侧，见 src/app/__tests__/eval-confirm-service.test.ts）；
 *   3. 不改路由实现 —— 本单 HTTP 口原则上零改动。
 */

import express from 'express';
import request from 'supertest';

import type {
  EvalOptimizeBudget,
  EvalOptimizeLoopService,
  EvalOptimizeLoopState,
} from '@stratix/contracts';

import { createTaskResultRoutes } from '../tasks';

/**
 * contracts 的 EvalOptimizeBudget 还没声明 app 侧已持久化的可选事实 `costUnitsUnknown`
 * （contracts 本单禁改）—— 这里用一次窄化类型把「未知成本」这个事实读出来，不改契约。
 */
type BudgetWithUnknown = EvalOptimizeBudget & { readonly costUnitsUnknown?: boolean };
type StateWithUnknown = Omit<EvalOptimizeLoopState, 'budget'> & { readonly budget: BudgetWithUnknown };

/** 一条 needs_driver 的自循环 state（假服务回的就是它）。 */
function loopState(budget: BudgetWithUnknown): StateWithUnknown {
  return {
    version: 1,
    loopId: 'eval_budget_1',
    taskId: 'task_budget_1',
    instanceId: 'wsp_sandbox',
    prompt: '把这块补齐',
    implementerId: 'worker-a',
    reviewerId: 'reviewer-b',
    workspace: { cwd: '/tmp/eval_budget_1', branch: 'main', baseCommit: 'a'.repeat(40) },
    verificationCommands: [],
    status: 'needs_driver',
    currentAttempt: 1,
    maxAttempts: 3,
    createdAt: 1,
    updatedAt: 2,
    endedAt: null,
    budget,
    attempts: [],
    humanAction: null,
    driverAction: {
      driverId: 'copilot-a',
      reason: 'merge_confirmation',
      summary: '自检过了，来确认',
      requestedAt: 2,
      automatic: false,
    },
    confirmations: [],
    audit: [],
  };
}

/** 假自循环服务：decideForTask 回给定 state（其余方法不用，不实现）。 */
function stubLoops(state: StateWithUnknown): Pick<EvalOptimizeLoopService, 'start' | 'decideForTask' | 'haltForTask'> {
  return {
    start: async () => state as EvalOptimizeLoopState,
    decideForTask: async () => state as EvalOptimizeLoopState,
    haltForTask: () => state as EvalOptimizeLoopState,
  };
}

/** 真起 app（确认口不需要 task 结果读面 ⇒ service 传 null）。 */
function appFor(state: StateWithUnknown): express.Express {
  const app = express();
  app.use(express.json());
  app.use('/api/tasks', createTaskResultRoutes(null, stubLoops(state)));
  return app;
}

const KNOWN_BUDGET: BudgetWithUnknown = {
  timeoutMs: 60_000,
  deadlineAt: 0,
  maxOutputEvents: 100,
  usedOutputEvents: 10,
  maxCostUnits: 50,
  usedCostUnits: 7,
};

describe('POST /api/tasks/:taskId/evaluation/confirmation：回执预算段', () => {
  test('真发生过未知成本 ⇒ 回执 budget 带 costUnitsUnknown:true（HTTP 口不裁掉这个事实）', async () => {
    const app = appFor(loopState({ ...KNOWN_BUDGET, usedCostUnits: 0, costUnitsUnknown: true }));
    const response = await request(app)
      .post('/api/tasks/task_budget_1/evaluation/confirmation')
      .send({ driverId: 'copilot-a', decision: 'approve_merge', summary: '批了' })
      .expect(200);
    expect(response.body.success).toBe(true);
    expect(response.body.data.budget.costUnitsUnknown).toBe(true);
    expect(response.body.data.budget.usedCostUnits).toBe(0);
    expect(response.body.data.budget.maxCostUnits).toBe(50);
  });

  test('已知成本记录 ⇒ 回执 budget 里没有多出来的键（costUnitsUnknown 键不存在）', async () => {
    const app = appFor(loopState(KNOWN_BUDGET));
    const response = await request(app)
      .post('/api/tasks/task_budget_1/evaluation/confirmation')
      .send({ driverId: 'copilot-a', decision: 'approve_merge', summary: '批了' })
      .expect(200);
    expect(response.body.success).toBe(true);
    expect(response.body.data.budget).not.toHaveProperty('costUnitsUnknown');
    expect(response.body.data.budget.usedCostUnits).toBe(7);
  });
});
