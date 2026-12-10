/** 后端运行偏好 HTTP 面。响应只含非敏感配置与 hasApiKey 布尔位。 */

import { Router, type Request, type Response } from 'express';

import {
  contextSnapshot,
  isCopilotModelSource,
  onboardingSnapshot,
  type BackendPreferencesStore,
} from '../../../app/services/backend-preferences';
import {
  CopilotModelConfigurationError,
  type CopilotModelService,
} from '../../../app/services/copilot-model-service';

export interface PreferencesRouteOptions {
  readonly preferences: BackendPreferencesStore;
  readonly model: CopilotModelService;
  /**
   * 可选的计数口：**任务库（持久层）**里已到终态的任务数。
   * 不注入 ⇒ GET /onboarding 的 historyTasks 回 null（读不到不编 0）。
   * 可同步可异步（生产读口是异步的 —— 一条 SQL COUNT）。
   */
  readonly countTerminalTasks?: () => number | null | Promise<number | null>;
}

function sendError(res: Response, error: unknown): void {
  const status = error instanceof CopilotModelConfigurationError ? error.status : 500;
  res.status(status).json({
    success: false,
    error: error instanceof Error ? error.message : '偏好服务操作失败',
    code: status === 503 ? 'credential-unavailable' : status === 400 ? 'bad-request' : 'internal',
  });
}

export function createPreferencesRoutes(options: PreferencesRouteOptions): Router {
  const router = Router();

  /**
   * 终态任务计数：没注入计数口 ⇒ null；注入但读出的数不是非负有限整数 ⇒ null。
   * 计数口抛错也不许把整个轻引导读取拖挂 —— 计数是附加信息，读不到就写 null。
   * 计数口可同步可异步（生产读口异步：一条 SQL COUNT 打在持久层任务库上）。
   */
  const historyTasks = async (): Promise<number | null> => {
    if (!options.countTerminalTasks) return null;
    try {
      const value = await options.countTerminalTasks();
      return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
    } catch {
      return null;
    }
  };

  router.get('/', async (_req: Request, res: Response): Promise<void> => {
    try {
      res.json({
        success: true,
        data: { context: contextSnapshot(options.preferences.load()), model: await options.model.snapshot() },
      });
    } catch (error) {
      sendError(res, error);
    }
  });

  router.get('/context', (_req: Request, res: Response): void => {
    res.json({ success: true, data: contextSnapshot(options.preferences.load()) });
  });

  router.put('/context', (req: Request, res: Response): void => {
    const enabled = (req.body as { enabled?: unknown } | undefined)?.enabled;
    if (typeof enabled !== 'boolean') {
      res.status(400).json({ success: false, error: 'enabled 必须是 boolean', code: 'bad-request' });
      return;
    }
    try {
      res.json({ success: true, data: contextSnapshot(options.preferences.saveContextEnabled(enabled)) });
    } catch (error) {
      sendError(res, error);
    }
  });

  router.get('/onboarding', async (_req: Request, res: Response): Promise<void> => {
    try {
      res.json({
        success: true,
        data: onboardingSnapshot(options.preferences.load(), await historyTasks()),
      });
    } catch (error) {
      sendError(res, error);
    }
  });

  router.put('/onboarding', async (req: Request, res: Response): Promise<void> => {
    const body = req.body as { tourDone?: unknown } | undefined;
    if (typeof body?.tourDone !== 'boolean') {
      res.status(400).json({ success: false, error: 'tourDone 必须是 boolean', code: 'bad-request' });
      return;
    }
    try {
      options.preferences.saveOnboardingTourDone(body.tourDone);
      res.json({
        success: true,
        data: onboardingSnapshot(options.preferences.load(), await historyTasks()),
      });
    } catch (error) {
      sendError(res, error);
    }
  });

  router.get('/model', async (_req: Request, res: Response): Promise<void> => {
    try {
      res.json({ success: true, data: await options.model.snapshot() });
    } catch (error) {
      sendError(res, error);
    }
  });

  router.put('/model', async (req: Request, res: Response): Promise<void> => {
    const body = req.body as {
      source?: unknown; endpoint?: unknown; model?: unknown; apiKey?: unknown;
    } | undefined;
    if (!isCopilotModelSource(body?.source)
      || (body?.endpoint !== undefined && typeof body.endpoint !== 'string')
      || (body?.model !== undefined && typeof body.model !== 'string')
      || (body?.apiKey !== undefined && typeof body.apiKey !== 'string')) {
      res.status(400).json({ success: false, error: '模型配置字段形状不合法', code: 'bad-request' });
      return;
    }
    try {
      const saved = await options.model.configure({
        source: body.source,
        ...(body.endpoint !== undefined ? { endpoint: body.endpoint } : {}),
        ...(body.model !== undefined ? { model: body.model } : {}),
        ...(body.apiKey !== undefined ? { apiKey: body.apiKey } : {}),
      });
      // saved 契约没有 apiKey；不要在这里透传 req.body。
      res.json({ success: true, data: saved });
    } catch (error) {
      sendError(res, error);
    }
  });

  router.post('/model/test', async (_req: Request, res: Response): Promise<void> => {
    try {
      // 自检失败是真实结果（data.ok=false），不是传输错误；UI 应直接展示失败原因。
      res.json({ success: true, data: await options.model.test() });
    } catch (error) {
      sendError(res, error);
    }
  });

  return router;
}
