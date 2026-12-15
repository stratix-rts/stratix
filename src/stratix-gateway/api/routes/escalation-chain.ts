/**
 * 文件职责：**分级投递台账的只读 HTTP 读口**（`GET /api/escalation-chain/deliveries`，
 *   task_1797343942365_15 · R3）—— 让界面 / 脚本 / autopilot 侧读到与
 *   `<dataDir>/escalation-chain-deliveries.jsonl` **同一份**投递台账：三级升级链每级
 *   每次投递（谁 / 何时 / 哪级 / 投到哪 / 结果）都可查。
 * 口径（与 copilot-events 读口同款）：
 *   - **文件是真相**：每次读都重读台账文件 —— 不缓存（长驻进程的缓存必然失真）；
 *   - **limit**：query `limit` 缺省 50、上限 500；非整数 / 负数按缺省；最新的在前；
 *   - **skipped**：坏行计数如实带回（读的人能知道台账里有几行认不了）。
 * 禁止事项：
 *   1. **只读** —— 本路由不提供任何写端点（投递口是 service 层 API：createEscalationChainService
 *      的 deliver；本单不加 MCP 工具面、也不新开 HTTP 写面 —— 外部触发面由后续单按需求接）；
 *   2. 不在这里归级 / 投递 —— 归级规则只有一份（service/escalation-chain.ts 的规则表）。
 *
 * @since task_1797343942365_15
 */

import { Router, type Request, type Response } from 'express';

import type { EscalationChainService } from '../../service/escalation-chain';

export interface EscalationChainRoutesOptions {
  /** 分级投递服务（未附着 = null ⇒ 恒回 503「读口未附着」，不返回空列表冒充「没有投递」）。 */
  readonly service: EscalationChainService | null;
}

/** `limit` query 的合法上限（与台账滚动上限同量级 —— 要更多就整档自读）。 */
const MAX_LIMIT_QUERY = 500;

/**
 * 分级投递台账的只读路由。
 *
 * @param options.service 分级投递服务（null = 未附着 ⇒ 503）。
 */
export function createEscalationChainRoutes(options: EscalationChainRoutesOptions): Router {
  const router = Router();

  router.get('/deliveries', (req: Request, res: Response): void => {
    const service = options.service;
    if (!service) {
      res.status(503).json({
        success: false,
        error: 'escalation-chain service not attached',
        code: 'unavailable',
      });
      return;
    }
    const rawLimit = req.query.limit;
    let limit = 50;
    if (typeof rawLimit === 'string' && rawLimit.trim() !== '') {
      const parsed = Number(rawLimit);
      if (Number.isInteger(parsed) && parsed > 0) {
        limit = Math.min(parsed, MAX_LIMIT_QUERY);
      }
    }
    void service
      .listDeliveries({ limit })
      .then((page) => {
        res.json({ success: true, data: { deliveries: page.deliveries, skipped: page.skipped, limit } });
      })
      .catch((error: unknown) => {
        res.status(500).json({
          success: false,
          error: error instanceof Error ? error.message : String(error),
          code: 'internal-error',
        });
      });
  });

  return router;
}

export default createEscalationChainRoutes;