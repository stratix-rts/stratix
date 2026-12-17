/** 一句话建队预览 API：POST /api/team-previews（预览零写）+ POST /:id/confirm（确认才写）+ GET /:id 读回。 */

import { Router, type Request, type Response } from 'express';

import {
  TeamPreviewError,
  type TeamPreviewService,
} from '../../../app/services/team-preview-service';

/** 允许的请求字段词表：未知字段一律拒绝（不静默丢弃）。 */
const ALLOWED_FIELDS = new Set(['goal', 'instanceId']);
const ALLOWED_CONFIRM_FIELDS = new Set(['confirmed', 'instanceId', 'driverId', 'idempotencyKey']);

/**
 * 404 分型的**稳定错误码**（网关 → HUD 的跨边界契约码）。
 *
 * why 用 snake_case：跨边界、要被对端按字面消费的稳定码在本仓是 snake_case 口径
 *   （MCP 侧同族先例：task_not_found / task_not_claimable）；
 *   路由内部的临时码（bad-request / unavailable / not-found）才是 kebab-case。
 * why 「不存在」与「已过期」同一码：预览只存在网关进程内存里，进程一重启，
 *   旧预览编号与「从来不存在」的编号在网关眼里**无法区分**（都是查不到），
 *   硬分两码等于让网关去猜一个它没有的事实；同一码 + 人话 hint 才是诚实的。
 */
export const TEAM_PREVIEW_NOT_FOUND_CODE = 'preview_not_found';

/** 404 的人话抬头（不再是裸英文短语）。 */
export const TEAM_PREVIEW_NOT_FOUND_ERROR = '预览不存在或已过期';

/** 404 的人话 hint：说清「为什么会失效」与「下一步怎么办」。 */
export const TEAM_PREVIEW_NOT_FOUND_HINT =
  '预览只存在于网关进程内存里：网关进程重启后，旧的预览编号一律失效 · 请重新生成预览';

/** 404 的统一回执体（两条 404 路径共用同一形状 ⇒ 对端只需认一个码）。 */
function previewNotFoundBody(): {
  readonly success: false;
  readonly error: string;
  readonly code: string;
  readonly hint: string;
} {
  return {
    success: false,
    error: TEAM_PREVIEW_NOT_FOUND_ERROR,
    code: TEAM_PREVIEW_NOT_FOUND_CODE,
    hint: TEAM_PREVIEW_NOT_FOUND_HINT,
  };
}

function bad(res: Response, error: string): void {
  res.status(400).json({ success: false, error, code: 'bad-request' });
}

function parseCreateBody(req: Request): { readonly error: string } | { readonly body: Record<string, unknown> } {
  const body = req.body as unknown;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'request body must be a JSON object' };
  }
  const record = body as Record<string, unknown>;
  const unknown = Object.keys(record).filter((key) => !ALLOWED_FIELDS.has(key));
  if (unknown.length > 0) {
    return { error: `unknown field(s): ${unknown.sort().join(', ')}` };
  }
  if (typeof record.goal !== 'string' || typeof record.instanceId !== 'string') {
    return { error: 'goal and instanceId are required strings' };
  }
  return { body: record };
}

export function createTeamPreviewRoutes(service: TeamPreviewService | null): Router {
  const router = Router();

  // POST /api/team-previews —— 只生成预览（零写；生成 ≠ 建队）。
  router.post('/', (req: Request, res: Response): void => {
    if (!service) {
      res.status(503).json({ success: false, error: 'team preview service not attached', code: 'unavailable' });
      return;
    }
    const parsed = parseCreateBody(req);
    if ('error' in parsed) {
      bad(res, parsed.error);
      return;
    }
    try {
      const preview = service.preview(parsed.body.goal as string, parsed.body.instanceId as string);
      res.status(200).json({ success: true, data: preview });
    } catch (error) {
      if (error instanceof TeamPreviewError) {
        res.status(400).json({
          success: false,
          error: error.message,
          code: error.code,
          ...(error.suggestion ? { suggestion: error.suggestion } : {}),
        });
        return;
      }
      res.status(500).json({ success: false, error: error instanceof Error ? error.message : String(error) });
    }
  });

  // POST /api/team-previews/:id/confirm —— 显式确认后才执行真实写面（预写守门失败按码给 404/400）。
  router.post('/:id/confirm', async (req: Request, res: Response): Promise<void> => {
    if (!service) {
      res.status(503).json({ success: false, error: 'team preview confirm service not attached', code: 'unavailable' });
      return;
    }
    const previewId = String(req.params.id ?? '');
    const body = req.body as unknown;
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(previewId) || !body || typeof body !== 'object' || Array.isArray(body)) {
      bad(res, 'bad preview id or request body');
      return;
    }
    const record = body as Record<string, unknown>;
    const unknown = Object.keys(record).filter((key) => !ALLOWED_CONFIRM_FIELDS.has(key));
    if (unknown.length > 0) {
      bad(res, `unknown field(s): ${unknown.sort().join(', ')}`);
      return;
    }
    if (record.confirmed !== true || typeof record.instanceId !== 'string'
      || typeof record.driverId !== 'string' || typeof record.idempotencyKey !== 'string'
      || !/^[A-Za-z0-9_-]{1,128}$/.test(record.idempotencyKey)) {
      bad(res, 'confirmed=true, instanceId, driverId and a bounded idempotencyKey are required');
      return;
    }
    try {
      const result = await service.confirm(previewId, {
        confirmed: true,
        instanceId: record.instanceId,
        driverId: record.driverId,
        idempotencyKey: record.idempotencyKey,
      });
      res.json({ success: true, data: result });
    } catch (error) {
      if (error instanceof TeamPreviewError) {
        // 404 分型：查不到预览 ⇒ 与 GET /:id 同一个稳定码 + 同一句人话 hint
        // （其余预写守门码的状态码与报文逐字不变）。
        if (error.code === 'not-found') {
          res.status(404).json(previewNotFoundBody());
          return;
        }
        res.status(400).json({ success: false, error: error.message, code: error.code });
        return;
      }
      res.status(500).json({ success: false, error: error instanceof Error ? error.message : String(error) });
    }
  });

  // GET /api/team-previews/:id —— 读回同一份预览（未找到 404，不编造）。
  router.get('/:id', (req: Request, res: Response): void => {
    if (!service) {
      res.status(503).json({ success: false, error: 'team preview service not attached', code: 'unavailable' });
      return;
    }
    const previewId = String(req.params.id ?? '');
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(previewId)) {
      bad(res, 'bad preview id');
      return;
    }
    const preview = service.get(previewId);
    if (!preview) {
      res.status(404).json(previewNotFoundBody());
      return;
    }
    res.json({ success: true, data: preview });
  });

  return router;
}
