/**
 * 文件职责：分级投递台账只读读口（`GET /api/escalation-chain/deliveries`，
 *   task_1797343942365_15 · R3）的路由单测。
 * 输入：真 express 路由（真起 app）+ 假服务（listDeliveries 回给定面 / 可注入失败）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 HTTP 层（要真走 express 的状态码与 JSON 封装）；
 *   2. 不测写端点 —— 本路由**只有读口**（投递口是 service 层 API，本单不开 HTTP 写面）。
 */

import express from 'express';
import request from 'supertest';

import type {
  EscalationChainService,
  EscalationDeliveryListPage,
} from '../../../service/escalation-chain';
import { createEscalationChainRoutes } from '../escalation-chain';

/** 假服务：listDeliveries 回给定面并记录 limit；其余方法给最小实现（路由不用）。 */
function stubService(options: {
  result?: EscalationDeliveryListPage;
  error?: Error;
} = {}): EscalationChainService & { readonly limits: number[] } {
  const limits: number[] = [];
  const result: EscalationDeliveryListPage = options.result ?? { deliveries: [], skipped: 0, limit: 50, file: '/data/x.jsonl' };
  return {
    limits,
    classify: (event) => ({ level: 2, ruleId: 'stub', rationale: event }),
    deliver: async () => {
      throw new Error('stub service: deliver 不该被读口路由调到');
    },
    listDeliveries: async (listOptions) => {
      limits.push(listOptions?.limit ?? 50);
      if (options.error) throw options.error;
      return { ...result, limit: listOptions?.limit ?? result.limit };
    },
  };
}

describe('GET /api/escalation-chain/deliveries（task_1797343942365_15 · R3）', () => {
  test('服务未附着 ⇒ 503（如实说没接，不返回空列表冒充「没有投递」）', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/escalation-chain', createEscalationChainRoutes({ service: null }));

    const response = await request(app).get('/api/escalation-chain/deliveries').expect(503);
    expect(response.body.success).toBe(false);
    expect(response.body.code).toBe('unavailable');
    expect(typeof response.body.error).toBe('string');
  });

  test('已附着 ⇒ 200 + {deliveries, skipped, limit}；limit 缺省 50', async () => {
    const deliveries = [{
      kind: 'escalation_delivery' as const,
      at: 1,
      by: 'qimo',
      level: 1 as const,
      rule_id: 'abi-mismatch',
      rationale: '规则自愈',
      event: 'abi_mismatch',
      task_id: null,
      channels: ['self_heal_ledger'],
      delivered_to: 'escalation-chain-deliveries.jsonl',
      outcome: 'recorded' as const,
    }];
    const service = stubService({ result: { deliveries, skipped: 1, limit: 50, file: '/data/x.jsonl' } });
    const app = express();
    app.use(express.json());
    app.use('/api/escalation-chain', createEscalationChainRoutes({ service }));

    const response = await request(app).get('/api/escalation-chain/deliveries').expect(200);
    expect(response.body.success).toBe(true);
    expect(response.body.data.deliveries).toEqual(deliveries);
    expect(response.body.data.skipped).toBe(1);
    expect(response.body.data.limit).toBe(50);
    expect(service.limits).toEqual([50]);
  });

  test('limit query：正整数生效、上限 500、非法值按缺省', async () => {
    const service = stubService();
    const app = express();
    app.use(express.json());
    app.use('/api/escalation-chain', createEscalationChainRoutes({ service }));

    await request(app).get('/api/escalation-chain/deliveries?limit=7').expect(200);
    await request(app).get('/api/escalation-chain/deliveries?limit=9999').expect(200);
    await request(app).get('/api/escalation-chain/deliveries?limit=abc').expect(200);
    await request(app).get('/api/escalation-chain/deliveries?limit=-3').expect(200);
    expect(service.limits).toEqual([7, 500, 50, 50]);
  });

  test('读口炸了 ⇒ 500（如实报，不拿空列表冒充「没有投递」）', async () => {
    const service = stubService({ error: new Error('ledger unreadable') });
    const app = express();
    app.use(express.json());
    app.use('/api/escalation-chain', createEscalationChainRoutes({ service }));

    const response = await request(app).get('/api/escalation-chain/deliveries').expect(500);
    expect(response.body.success).toBe(false);
    expect(response.body.code).toBe('internal-error');
    expect(response.body.error).toContain('ledger unreadable');
  });
});