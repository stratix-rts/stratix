/** Atlas V0 HTTP 面：GET 只读投影；目录注册与归档走独立的注册表服务。 */

import { Router, type Request, type Response } from 'express';

import type { AtlasAgentMoveResult, AtlasAgentMoveService } from '../../../app/services/atlas-agent-move-service';
import type { AtlasCopilotService } from '../../../app/services/atlas-copilot-service';
import type { AtlasInstanceResult, AtlasInstanceService } from '../../../app/services/atlas-instance-service';
import type { AtlasJointDebugStartInput } from '../../../app/services/atlas-joint-debug-service';
import type { AtlasProjectionService } from '../../../app/services/atlas-projection-service';
import type { AtlasCopilotAgentStore } from '../../../app/services/persistence/atlas-copilot-agent-node';
import { AGENT_KINDS, type BuiltinAgentKind } from '../../../core/types';

export interface AtlasRouteOptions {
  readonly projection: AtlasProjectionService | null;
  readonly instances: AtlasInstanceService;
  readonly agentMoves?: AtlasAgentMoveService | null;
  readonly copilot?: AtlasCopilotService | null;
  readonly copilotAgents?: AtlasCopilotAgentStore | null;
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
      // 地图轮询同时驱动串行状态机；响应只带分段摘要，不带任何项目 prompt/完整报告。
      const jointDebug = options.copilot?.jointDebug;
      await jointDebug?.advanceAll();
      const snapshot = await options.projection.snapshot();
      res.json({
        success: true,
        data: jointDebug
          ? { ...snapshot, jointDebugs: jointDebug.list() }
          : snapshot,
      });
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

  router.post('/joint-debug', async (req: Request, res: Response): Promise<void> => {
    const jointDebug = options.copilot?.jointDebug;
    if (!jointDebug) {
      res.status(503).json({ success: false, error: 'Atlas 三段式联调未接入持久化服务', code: 'unavailable' });
      return;
    }
    if (!req.body || typeof req.body !== 'object') {
      res.status(400).json({ success: false, error: '请求体必须是三段式联调结构', code: 'bad-request' });
      return;
    }
    try {
      const state = await jointDebug.start(req.body as AtlasJointDebugStartInput);
      res.json({ success: true, data: state });
    } catch (error) {
      res.status(400).json({
        success: false,
        error: error instanceof Error ? error.message : '三段式联调参数不合法',
        code: 'bad-request',
      });
    }
  });

  router.get('/joint-debug', (_req: Request, res: Response): void => {
    const jointDebug = options.copilot?.jointDebug;
    if (!jointDebug) {
      res.status(503).json({ success: false, error: 'Atlas 三段式联调未接入持久化服务', code: 'unavailable' });
      return;
    }
    res.json({ success: true, data: jointDebug.list() });
  });

  router.get('/joint-debug/:orchestrationId', async (req: Request, res: Response): Promise<void> => {
    const jointDebug = options.copilot?.jointDebug;
    if (!jointDebug) {
      res.status(503).json({ success: false, error: 'Atlas 三段式联调未接入持久化服务', code: 'unavailable' });
      return;
    }
    const orchestrationId = String(req.params.orchestrationId ?? '');
    try {
      const result = await jointDebug.advance(orchestrationId);
      if (!result) {
        res.status(404).json({ success: false, error: '联调编排不存在', code: 'not-found' });
        return;
      }
      res.json({ success: true, data: result });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : '联调状态推进失败',
        code: 'internal',
      });
    }
  });

  router.get('/copilot-agent', (_req: Request, res: Response): void => {
    if (!options.copilotAgents) {
      res.status(503).json({ success: false, error: '副驾设置存储未接入 dataDir', code: 'unavailable' });
      return;
    }
    res.json({ success: true, data: { agentKind: options.copilotAgents.load() } });
  });

  router.put('/copilot-agent', (req: Request, res: Response): void => {
    if (!options.copilotAgents) {
      res.status(503).json({ success: false, error: '副驾设置存储未接入 dataDir', code: 'unavailable' });
      return;
    }
    const agentKind = (req.body as { agentKind?: unknown } | undefined)?.agentKind;
    if (typeof agentKind !== 'string' || !(AGENT_KINDS as readonly string[]).includes(agentKind)) {
      res.status(400).json({ success: false, error: 'agentKind 必须是受支持的内置 Agent', code: 'bad-request' });
      return;
    }
    try {
      options.copilotAgents.save(agentKind as BuiltinAgentKind);
      res.json({ success: true, data: { agentKind: options.copilotAgents.load() } });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : '副驾设置保存失败',
        code: 'persistence',
      });
    }
  });

  router.post('/copilot', async (req: Request, res: Response): Promise<void> => {
    if (!options.copilot) {
      res.status(503).json({ success: false, error: 'Atlas 副驾未接入持久化服务', code: 'unavailable' });
      return;
    }
    const body = req.body as { prompt?: unknown; confirmationId?: unknown } | undefined;
    if (typeof body?.prompt !== 'string'
      || (body.confirmationId !== undefined && typeof body.confirmationId !== 'string')) {
      res.status(400).json({
        success: false,
        error: 'prompt 必须是字符串，confirmationId 只能是字符串',
        code: 'bad-request',
      });
      return;
    }
    try {
      res.json({
        success: true,
        data: await options.copilot.submit(body.prompt, body.confirmationId),
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Atlas 副驾处理失败',
        code: 'internal',
      });
    }
  });

  router.get('/copilot/audit', (req: Request, res: Response): void => {
    if (!options.copilot) {
      res.status(503).json({ success: false, error: 'Atlas 副驾未接入持久化服务', code: 'unavailable' });
      return;
    }
    const rawLimit = req.query.limit;
    const limit = rawLimit === undefined ? 50 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit <= 0 || limit > 200) {
      res.status(400).json({ success: false, error: 'limit 必须是 1..200 的整数', code: 'bad-request' });
      return;
    }
    const driver = req.query.driver === undefined ? null : String(req.query.driver);
    if (driver !== null && (driver.length === 0 || driver.length > 100)) {
      res.status(400).json({ success: false, error: 'driver 不合法', code: 'bad-request' });
      return;
    }
    const entries = driver === null
      ? options.copilot.audit(limit)
      : options.copilot.audit(200).filter((entry) => entry.driver === driver).slice(0, limit);
    res.json({ success: true, data: entries });
  });

  router.get('/copilot/history', (req: Request, res: Response): void => {
    if (!options.copilot) {
      res.status(503).json({ success: false, error: 'Atlas 副驾未接入持久化服务', code: 'unavailable' });
      return;
    }
    const rawLimit = req.query.limit;
    const limit = rawLimit === undefined ? 50 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit <= 0 || limit > 500) {
      res.status(400).json({ success: false, error: 'limit 必须是 1..500 的整数', code: 'bad-request' });
      return;
    }
    res.json({ success: true, data: options.copilot.history(limit) });
  });

  router.get('/copilot/:requestId', (req: Request, res: Response): void => {
    if (!options.copilot) {
      res.status(503).json({ success: false, error: 'Atlas 副驾未接入持久化服务', code: 'unavailable' });
      return;
    }
    const result = options.copilot.status(String(req.params.requestId ?? ''));
    if (!result) {
      res.status(404).json({ success: false, error: '副驾请求不存在', code: 'not-found' });
      return;
    }
    res.json({ success: true, data: result });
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
