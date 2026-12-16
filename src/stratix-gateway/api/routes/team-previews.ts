/** 一句话建队预览 API：POST /api/team-previews（预览零写）+ POST /:id/confirm（确认才写）+ GET /:id 读回。 */

import { Router, type Request, type Response } from 'express';

import {
  TeamPreviewError,
  type TeamPreviewService,
} from '../../../app/services/team-preview-service';

/** 允许的请求字段词表：未知字段一律拒绝（不静默丢弃）。 */
const ALLOWED_FIELDS = new Set(['goal', 'instanceId']);
const ALLOWED_CONFIRM_FIELDS = new Set(['confirmed', 'instanceId', 'driverId', 'idempotencyKey']);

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
        const status = error.code === 'not-found' ? 404 : 400;
        res.status(status).json({ success: false, error: error.message, code: error.code });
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
      res.status(404).json({ success: false, error: 'team preview not found', code: 'not-found' });
      return;
    }
    res.json({ success: true, data: preview });
  });

  return router;
}
