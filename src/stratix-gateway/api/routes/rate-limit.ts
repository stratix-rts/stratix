/**
 * 文件职责：**限流熔断的只读 HTTP 读口**（@since task_264）——
 *   把「熔断器现在是什么状态」以 JSON 暴露出来（运维 / 排障时不必翻日志）。
 *
 * 口径（与统一语言一致）：
 *   - **熔断（breaker）**：上游限流后把一条**通道**封住的那道闸；
 *   - **通道（channel）**：一条 kind（或一个配额分组的整组 kind）对应的闸状态；
 *   - **配额分组（quota group）**：共用同一份额度的 kind 集合（task_260）⇒ 同组共用一条通道。
 *
 * 禁止事项：
 *   1. **只读** —— 本文件不提供任何写端点（不许「远程解封」这种口子：
 *      解封的唯一合法入口是上游真的恢复了、下一轮任务结算成功）；
 *   2. **不另存状态** —— 数据全部来自 task-service 的熔断快照投影（既有熔断器的真实状态），
 *      不在本模块缓存任何一份；
 *   3. **没接过就 503** —— 服务未附着时如实说「没接」，不返回空列表冒充「一切正常」。
 */

import { Router, type Request, type Response } from 'express';

import type { TaskService } from '../../../app/services/task-service';

/**
 * 路由依赖的**最小只读端口**（@since task_264）。
 *
 * why 不用整个 TaskService：读口只需要「读快照」这一件事
 *   —— 端口越小，误接写能力的机会越小（只读口就只该有只读面）。
 */
export type RateLimitSnapshotPort = Pick<TaskService, 'rateLimitSnapshot'>;

export interface RateLimitRoutesOptions {
  /** task-service（未附着 = null ⇒ 恒回 503「服务未接」）。 */
  readonly taskService: RateLimitSnapshotPort | null;
}

/** 通道在 HTTP 上的形状（把熔断视图摊平 + 补一个「还剩多少毫秒」）。 */
interface RateLimitChannelPayload {
  readonly key: string;
  readonly kinds: readonly string[];
  readonly status: string;
  readonly cooldownUntil: number;
  readonly remainingMs: number;
  readonly failures: number;
  readonly quotaFailures: number;
  readonly lastKind: string | null;
  readonly generation: number;
  /** 这条通道的熔断态是不是重启后从快照恢复来的（false = 本进程新建的 / 从没熔断过）。 */
  readonly restored: boolean;
}

/**
 * 限流熔断的只读路由。
 *
 * @param options.taskService task-service（null = 未附着 ⇒ 503）。
 */
export function createRateLimitRoutes(options: RateLimitRoutesOptions): Router {
  const router = Router();

  router.get('/channels', (_req: Request, res: Response): void => {
    const service = options.taskService;
    if (!service) {
      res.status(503).json({
        success: false,
        error: 'rate limit service not attached',
        code: 'unavailable',
      });
      return;
    }
    // 快照 = 熔断器的投影（唯一真相源）；**不缓存** ⇒ 每次读都是当下状态。
    const snapshot = service.rateLimitSnapshot();
    const channels: RateLimitChannelPayload[] = snapshot.channels.map((channel) => ({
      key: channel.key,
      kinds: channel.kinds,
      status: channel.view.status,
      cooldownUntil: channel.view.cooldownUntil,
      // 剩余 = 冷却点 - 读这一刻；已过期就是 0（**不编成负数**）。
      remainingMs: Math.max(0, channel.view.cooldownUntil - snapshot.now),
      failures: channel.view.failures,
      quotaFailures: channel.view.quotaFailures,
      // 上游从没限流过 = 没有分类 ⇒ null（不是 ''、不是 'transient'）。
      lastKind: channel.view.lastKind ?? null,
      generation: channel.view.generation,
      // 恢复来的（true）还是本进程新建的（false）—— 读口要能看出状态是哪一种。
      restored: channel.view.restored,
    }));
    res.json({
      success: true,
      data: {
        now: snapshot.now,
        quotaGroups: snapshot.quotaGroups,
        channels,
      },
    });
  });

  return router;
}

export default createRateLimitRoutes;
