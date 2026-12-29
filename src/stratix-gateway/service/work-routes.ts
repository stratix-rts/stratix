/**
 * worker 纯 CLI 的 HTTP 暴露面。传输不是 MCP，业务仍委托同一批 ToolSpec.handler，
 * 因而认领、租约、持有校验、终态与交付门禁都只有一份实现。
 */
import { Router, type Request, type Response } from 'express';

import { McpToolError } from '../mcp/envelope';
import { findTaskSessionId } from '../mcp/tools/ask-progress';
import {
  taskClaimTool,
  taskCompleteTool,
  taskFailTool,
  taskHeartbeatTool,
  taskQuestionTool,
} from '../mcp/tools/pull';
import {
  appendTaskProgress,
  MAX_TASK_PROGRESS_TEXT_CODE_POINTS,
} from '../mcp/tools/task-progress-ledger';
import type { McpHost, ToolSpec } from '../mcp/types';

type Args = Readonly<Record<string, unknown>>;

function bodyOf(req: Request): Args {
  return typeof req.body === 'object' && req.body !== null && !Array.isArray(req.body)
    ? req.body as Args
    : {};
}

function sendToolError(res: Response, error: unknown): void {
  if (error instanceof McpToolError) {
    res.status(200).json(error.toEnvelope());
    return;
  }
  res.status(500).json({
    ok: false,
    error: { code: 'internal_error', message: error instanceof Error ? error.message : String(error), retryable: true },
  });
}

function resultEnvelope(result: Awaited<ReturnType<ToolSpec['handler']>>): Record<string, unknown> {
  return (result.structuredContent ?? { ok: false, error: { code: 'internal_error', message: 'handler 没有结构化回执' } }) as Record<string, unknown>;
}

function answerOfEvent(event: { readonly type: string; readonly payload: unknown; readonly createdAt: number }, after: number): { answer: string; answeredAt: number } | null {
  if (event.type !== 'step' || event.createdAt < after || !event.payload || typeof event.payload !== 'object') return null;
  const payload = event.payload as { label?: unknown; detail?: unknown };
  if (payload.label !== 'task.question_answered' || typeof payload.detail !== 'string') return null;
  try {
    const detail = JSON.parse(payload.detail) as { answer?: unknown };
    return typeof detail.answer === 'string' ? { answer: detail.answer, answeredAt: event.createdAt } : null;
  } catch {
    return null;
  }
}

export function createWorkRoutes(host: McpHost): Router {
  const router = Router();
  const invoke = (tool: ToolSpec) => async (req: Request, res: Response): Promise<void> => {
    try {
      const result = await tool.handler(bodyOf(req), host);
      res.status(200).json(resultEnvelope(result));
    } catch (error) {
      sendToolError(res, error);
    }
  };

  router.post('/claim', invoke(taskClaimTool));
  router.post('/complete', invoke(taskCompleteTool));
  router.post('/fail', invoke(taskFailTool));

  router.post('/progress', async (req, res) => {
    try {
      const args = bodyOf(req);
      const heartbeat = resultEnvelope(await taskHeartbeatTool.handler(args, host));
      if (heartbeat.ok !== true) {
        res.status(200).json(heartbeat);
        return;
      }
      const text = typeof args.text === 'string' ? args.text.trim() : '';
      if (!text || [...text].length > MAX_TASK_PROGRESS_TEXT_CODE_POINTS) {
        res.status(200).json({ ok: false, error: { code: 'invalid_arguments', message: `text 必填且最长 ${MAX_TASK_PROGRESS_TEXT_CODE_POINTS} 码点`, retryable: false } });
        return;
      }
      if (!host.dataDir) throw new Error('本进程没有进度台账目录');
      const at = Date.now();
      const taskId = String(args.task_id ?? args.taskId ?? '');
      const progressId = `progress_${at}_${process.pid}`;
      await appendTaskProgress(host.dataDir, {
        kind: 'task_progress', progress_id: progressId, task_id: taskId, at, text,
        ...(typeof args.wip_commit === 'string' ? { wip_commit: args.wip_commit } : {}),
        ...(typeof args.percent === 'number' ? { percent: args.percent } : {}),
        ...(typeof args.blocked === 'boolean' ? { blocked: args.blocked } : {}),
      });
      const data = (heartbeat.data ?? {}) as Record<string, unknown>;
      res.status(200).json({ ...heartbeat, data: { ...data, progress_id: progressId, progress_at: at, text } });
    } catch (error) {
      sendToolError(res, error);
    }
  });

  router.post('/question', async (req, res) => {
    try {
      const args = bodyOf(req);
      const askedAt = typeof args.asked_at === 'number' ? args.asked_at : Date.now();
      const { asked_at: _ignored, ...toolArgs } = args;
      const envelope = resultEnvelope(await taskQuestionTool.handler(toolArgs, host));
      if (envelope.ok === true) {
        const data = (envelope.data ?? {}) as Record<string, unknown>;
        envelope.data = { ...data, ask_id: `ask_${String(data.task_id)}_${askedAt}`, asked_at: askedAt };
      }
      res.status(200).json(envelope);
    } catch (error) {
      sendToolError(res, error);
    }
  });

  router.get('/question', (req, res) => {
    try {
      const taskId = typeof req.query.task_id === 'string' ? req.query.task_id : '';
      const after = Number(req.query.after ?? 0);
      if (!taskId || !Number.isFinite(after)) {
        res.status(200).json({ ok: false, error: { code: 'invalid_arguments', message: 'task_id 与 after 必填', retryable: false } });
        return;
      }
      const reader = host.readSessions;
      const sessionId = findTaskSessionId(reader, taskId);
      if (!reader || !sessionId) {
        res.status(200).json({ ok: true, data: { task_id: taskId, answer: null } });
        return;
      }
      const events = reader.readSessionEvents(sessionId, { limit: 200 });
      const answers = events.map((event) => answerOfEvent(event, after)).filter((value): value is { answer: string; answeredAt: number } => value !== null);
      const answer = answers[answers.length - 1] ?? null;
      res.status(200).json({ ok: true, data: { task_id: taskId, answer: answer?.answer ?? null, answered_at: answer?.answeredAt ?? null } });
    } catch (error) {
      sendToolError(res, error);
    }
  });

  return router;
}
