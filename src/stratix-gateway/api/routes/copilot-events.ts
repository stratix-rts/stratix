/**
 * 文件职责：**副驾事件档案的只读 HTTP 读口**（`GET /api/copilot-events`，SAC D11 ③ / E15）——
 *   让界面与脚本读到与 `<dataDir>/copilot-events.jsonl` **同一份**事件流：
 *   五路「叫副驾」的出口 + goal 爬山的四个状态变化（SAC E15）。
 *
 * 口径：
 *   - **文件是真相**：每次读都重读档案文件（archive.list）—— 不缓存一份列表
 *     （别的进程 / CLI 可能追加过，长驻进程的缓存必然失真）；
 *   - **limit**：query `limit` 缺省 50、上限 500（COPILOT_EVENTS_ARCHIVE_MAX）；
 *     非整数 / 负数按缺省；最新的在前（latestCopilotEventPackets 的口径）；
 *   - **skipped**：坏行计数如实带回（读的人能知道档案里有几行认不了）。
 *
 * 禁止事项：
 *   1. **只读** —— 本文件不提供任何写端点（事件由各出口经 goal-service / 泵追加）；
 *   2. **没接过就 503** —— 宿主未附着档案时如实说「没接」，不返回空列表冒充「没有事件」。
 */

import { Router, type Request, type Response } from 'express';

import type { CopilotEventsArchive } from '../../../app/services/persistence/copilot-events-archive-node';
import { COPILOT_EVENTS_DEFAULT_LIMIT } from '../../../core/needs-you/event-packet';

export interface CopilotEventsRoutesOptions {
  /** 事件档案（未附着 = null ⇒ 恒回 503「读口未附着」）。 */
  readonly archive: CopilotEventsArchive | null;
}

/** `limit` query 的合法上限（= 档案容量 —— 要更多就整档自读）。 */
const MAX_LIMIT_QUERY = 500;

/**
 * 副驾事件档案的只读路由。
 *
 * @param options.archive 事件档案（null = 未附着 ⇒ 503）。
 */
export function createCopilotEventsRoutes(options: CopilotEventsRoutesOptions): Router {
  const router = Router();

  router.get('/', (req: Request, res: Response): void => {
    const archive = options.archive;
    if (!archive) {
      res.status(503).json({
        success: false,
        error: 'copilot-events archive not attached',
        code: 'unavailable',
      });
      return;
    }
    const rawLimit = req.query.limit;
    let limit = COPILOT_EVENTS_DEFAULT_LIMIT;
    if (typeof rawLimit === 'string' && rawLimit.trim() !== '') {
      const parsed = Number(rawLimit);
      if (Number.isInteger(parsed) && parsed > 0) {
        limit = Math.min(parsed, MAX_LIMIT_QUERY);
      }
    }
    void archive
      .list(limit)
      .then(({ packets, skipped }) => {
        res.json({ success: true, data: { events: packets, skipped, limit } });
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

export default createCopilotEventsRoutes;
