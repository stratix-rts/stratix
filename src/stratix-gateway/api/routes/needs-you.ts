/**
 * 文件职责：**「需要你」收件箱的只读 HTTP 读口**（`GET /api/needs-you`，@since task_1796779191256_3）——
 *   让界面读到与副驾（`stratix_copilot_status` 的 `needs_you` 段）**同一份**收件箱：
 *   什么在等人、哪类阻塞、等了多久、该用哪条命令处理。
 *
 * 口径：
 *   - **同一份拼装**：数据出自 `readNeedsYou`（mcp/tools/governance.ts）—— 与 MCP 工具的 handler
 *     调的是同一个 `needsYouSection`；这里不另拼一份（两处各写一份必然漂移）；
 *   - **副本**：query `instance_id` 缺省 / 空串 ⇒ 活跃副本（`activeInstanceId ?? DEFAULT_INSTANCE_ID`，
 *     与 MCP 工具的 readInstanceId 同一句）；给了就按它过滤（必须是字符串、trim 后 ≤ 128 码点）；
 *   - **时间**：`generatedAt` 取读这一刻的 `Date.now()` —— 每次读都是当下的一份快照。
 *
 * 禁止事项：
 *   1. **只读** —— 本文件不提供任何写端点（处理待办走既有命令口 / MCP，不从这里开洞）；
 *   2. **不另存、不缓存** —— 数据全部来自宿主当下的世界态与账本读口，本模块不留任何一份；
 *   3. **没接过就 503** —— 宿主未附着时如实说「没接」，不返回空收件箱冒充「没有在等你的事」。
 */

import { Router, type Request, type Response } from 'express';

import { DEFAULT_INSTANCE_ID } from '../../../core/types';
import { readNeedsYou, type NeedsYouReadHost } from '../../mcp/tools/governance';

export interface NeedsYouRoutesOptions {
  /** 「需要你」读口的最小只读端口（未附着 = null ⇒ 恒回 503「读口未附着」）。 */
  readonly host: NeedsYouReadHost | null;
}

/** `instance_id` 的码点上限（trim 之后计）。 */
const MAX_INSTANCE_ID_LENGTH = 128;

type InstanceIdQuery =
  | { readonly ok: true; readonly value: string | null }
  | { readonly ok: false; readonly error: string };

/**
 * 解析 query `instance_id`：缺省 / 空串（含纯空白）⇒ null（= 用活跃副本）；
 * 给了就必须是字符串、trim 后 ≤ 128 码点，否则给出中文原因（调用方回 400）。
 * why 按码点数而不是 UTF-16 码元：上限说的是「字符数」，一个增补平面字符是一个字符、占两个码元。
 * why trim 后为空也算缺省：与 MCP 工具的 optionalString 同一口径（纯空白 = 没给），不拿空白串去匹配副本。
 */
function parseInstanceIdQuery(raw: unknown): InstanceIdQuery {
  if (raw === undefined) return { ok: true, value: null };
  if (typeof raw !== 'string') {
    return { ok: false, error: 'instance_id 必须是字符串' };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { ok: true, value: null };
  if ([...trimmed].length > MAX_INSTANCE_ID_LENGTH) {
    return { ok: false, error: `instance_id 不得超过 ${MAX_INSTANCE_ID_LENGTH} 个字符` };
  }
  return { ok: true, value: trimmed };
}

/**
 * 「需要你」收件箱的只读路由。
 *
 * @param options.host 最小只读端口（null = 未附着 ⇒ 503）。
 */
export function createNeedsYouRoutes(options: NeedsYouRoutesOptions): Router {
  const router = Router();

  router.get('/', (req: Request, res: Response): void => {
    const host = options.host;
    if (!host) {
      res.status(503).json({
        success: false,
        error: 'needs-you host not attached',
        code: 'unavailable',
      });
      return;
    }
    const parsed = parseInstanceIdQuery(req.query.instance_id);
    if (!parsed.ok) {
      res.status(400).json({ success: false, error: parsed.error, code: 'bad-request' });
      return;
    }
    // 缺省 / 空串 ⇒ 活跃副本（与 MCP 工具的 readInstanceId 同一句，不另写一版比较）。
    const instanceId = parsed.value ?? host.getWorldState().activeInstanceId ?? DEFAULT_INSTANCE_ID;
    // 每次读都是当下的一份快照（**不缓存**）：拼装与 MCP 工具走同一个函数。
    // async（@since task_1797175679268_3）：未并回交付一路要翻任务结果的 done 视图（Promise 读口）——
    // 读抛错按 express 惯例交给错误中间件，不在这里吞成「空收件箱」。
    void readNeedsYou(host, instanceId)
      .then((section) => {
        res.json({ success: true, data: section });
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

export default createNeedsYouRoutes;
