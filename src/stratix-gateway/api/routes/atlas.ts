/** Atlas V0 HTTP 面：GET 只读投影；目录注册与归档走独立的注册表服务。 */

import { Router, type Request, type Response } from 'express';

import type { AtlasAgentMoveResult, AtlasAgentMoveService } from '../../../app/services/atlas-agent-move-service';
import type { AtlasInstanceResult, AtlasInstanceService } from '../../../app/services/atlas-instance-service';
import type { AtlasProjectionService } from '../../../app/services/atlas-projection-service';

export interface AtlasRouteOptions {
  readonly projection: AtlasProjectionService | null;
  readonly instances: AtlasInstanceService;
  readonly agentMoves?: AtlasAgentMoveService | null;
}

function failureStatus(result: Extract<AtlasInstanceResult, { ok: false }>): number {
  if (result.code === 'not-found') return 404;
  if (result.code === 'forbidden' || result.code === 'capacity') return 409;
  if (result.code === 'persistence') return 500;
  return 400;
}

function sendResult(res: Response, result: AtlasInstanceResult): void {
  if (!result.ok) {
    res.status(failureStatus(result)).json({ success: false, error: result.error, code: result.code });
    return;
  }
  res.json({ success: true, data: { instance: result.instance } });
}

function sendMoveResult(res: Response, result: AtlasAgentMoveResult): void {
  if (result.ok) {
    res.json({ success: true, data: result });
    return;
  }
  const status = result.code === 'not-found' ? 404
    : result.code === 'bad-request' ? 400
      : result.code === 'persistence' ? 500
        : 409;
  res.status(status).json({ success: false, error: result.error, code: result.code, data: result });
}

export function createAtlasRoutes(options: AtlasRouteOptions): Router {
  const router = Router();

  router.get('/', async (_req: Request, res: Response): Promise<void> => {
    if (!options.projection) {
      res.status(503).json({ success: false, error: 'Atlas projection not attached' });
      return;
    }
    try {
      res.json({ success: true, data: await options.projection.snapshot() });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Atlas 摘要读取失败',
      });
    }
  });

  router.post('/instances', (req: Request, res: Response): void => {
    const path = (req.body as { path?: unknown } | undefined)?.path;
    if (typeof path !== 'string') {
      res.status(400).json({ success: false, error: 'path 必须是本机目录字符串', code: 'bad-path' });
      return;
    }
    sendResult(res, options.instances.register(path));
  });

  router.patch('/instances/:instanceId', (req: Request, res: Response): void => {
    const instanceId = String(req.params.instanceId ?? '');
    const archived = (req.body as { archived?: unknown } | undefined)?.archived;
    if (!instanceId || instanceId.length > 256 || typeof archived !== 'boolean') {
      res.status(400).json({ success: false, error: 'instanceId 或 archived 不合法', code: 'bad-path' });
      return;
    }
    sendResult(res, options.instances.setArchived(instanceId, archived));
  });

  router.post('/agents/:unitId/move', async (req: Request, res: Response): Promise<void> => {
    if (!options.agentMoves) {
      res.status(503).json({ success: false, error: 'Atlas Agent 移动未接入数据库', code: 'persistence' });
      return;
    }
    const body = req.body as { targetInstanceId?: unknown; force?: unknown } | undefined;
    const targetInstanceId = body?.targetInstanceId;
    if (
      (typeof targetInstanceId !== 'string' && targetInstanceId !== null)
      || (body?.force !== undefined && typeof body.force !== 'boolean')
    ) {
      res.status(400).json({
        success: false,
        error: 'targetInstanceId 必须是项目 id 或 null，force 必须是布尔值',
        code: 'bad-request',
      });
      return;
    }
    try {
      sendMoveResult(res, await options.agentMoves.move({
        unitId: String(req.params.unitId ?? ''),
        targetInstanceId,
        ...(body?.force === undefined ? {} : { force: body.force }),
      }));
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Agent 移动失败',
        code: 'persistence',
      });
    }
  });

  return router;
}
