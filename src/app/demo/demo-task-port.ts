/**
 * M0 演示模式只读读取口：GET 结果信封 + GET task_run 会话/事件。
 * 不调用写 API、不持有任务状态；会话不可读时返回明确警告，结果信封仍可独立回放。
 */

import {
  sessionEventToReplayEntry,
} from '../services/day-replay';
import { DEFAULT_SESSION_HISTORY_BASE_URL } from '../services/session-history/session-history';
import type { TaskResultEnvelope } from '../services/task-result';

const SESSION_PAGE_LIMIT = 200;
const MAX_SESSION_PAGES = 5;
const EVENT_PAGE_LIMIT = 200;

interface SessionRow {
  readonly id: string;
  readonly kind: string;
  readonly refId?: string | null;
}

interface EventRow {
  readonly sessionId: string;
  readonly seq: number;
  readonly type: string;
  readonly payload: unknown;
  readonly createdAt: number;
}

export interface DemoTaskSessionEntry {
  readonly at: number;
  readonly kind: 'spawn' | 'work' | 'done' | 'error';
  readonly characterId: string;
  readonly taskId: string;
  readonly label: string;
  readonly sessionId: string;
}

export interface DemoTaskReplayRead {
  readonly result: TaskResultEnvelope;
  readonly entries: readonly DemoTaskSessionEntry[];
  readonly warning?: string;
}

export interface DemoTaskReadPort {
  load(taskId: string): Promise<DemoTaskReplayRead>;
}

export interface DemoTaskPortOptions {
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createDemoTaskPort(options: DemoTaskPortOptions = {}): DemoTaskReadPort {
  const baseUrl = (options.baseUrl ?? DEFAULT_SESSION_HISTORY_BASE_URL).replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl ?? ((input: string, init?: RequestInit) => fetch(input, init));

  const getJson = async (url: string, label: string): Promise<Record<string, unknown>> => {
    const response = await fetchImpl(url, { method: 'GET' });
    if (!response.ok) {
      const suffix = response.status === 404 ? '（任务不存在或结果读口未升级）' : '';
      throw new Error(`${label}失败（HTTP ${response.status}）${suffix}`);
    }
    const body = await response.json() as {
      readonly success?: boolean;
      readonly error?: string;
      readonly data?: unknown;
    };
    if (body.success === false) throw new Error(body.error || `${label}失败`);
    if (!body.data || typeof body.data !== 'object') throw new Error(`${label}返回了空数据`);
    return body.data as Record<string, unknown>;
  };

  const readResult = async (taskId: string): Promise<TaskResultEnvelope> => {
    const data = await getJson(
      `${baseUrl}/api/tasks/${encodeURIComponent(taskId)}/result`,
      '读取任务结果信封',
    );
    return data as unknown as TaskResultEnvelope;
  };

  const readMatchingSessions = async (taskId: string): Promise<SessionRow[]> => {
    const matches: SessionRow[] = [];
    for (let page = 0; page < MAX_SESSION_PAGES; page += 1) {
      const url = new URL(`${baseUrl}/api/storage/sessions`);
      url.searchParams.set('kind', 'task_run');
      url.searchParams.set('limit', String(SESSION_PAGE_LIMIT));
      url.searchParams.set('offset', String(page * SESSION_PAGE_LIMIT));
      const data = await getJson(url.toString(), '读取任务会话');
      const sessions = Array.isArray(data.sessions) ? data.sessions as SessionRow[] : [];
      matches.push(...sessions.filter((session) => session.refId === taskId));
      if (sessions.length < SESSION_PAGE_LIMIT) break;
    }
    return matches;
  };

  const readEntries = async (session: SessionRow, result: TaskResultEnvelope): Promise<DemoTaskSessionEntry[]> => {
    const url = new URL(`${baseUrl}/api/storage/sessions/${encodeURIComponent(session.id)}/events`);
    url.searchParams.set('limit', String(EVENT_PAGE_LIMIT));
    url.searchParams.set('includeRaw', '1');
    const data = await getJson(url.toString(), '读取任务会话事件');
    const events = Array.isArray(data.events) ? data.events as EventRow[] : [];
    const entries: DemoTaskSessionEntry[] = [];
    for (const event of events) {
      const entry = sessionEventToReplayEntry(event, {
        characterId: result.characterId,
        taskId: result.taskId,
      });
      if (entry) entries.push(entry);
    }
    return entries;
  };

  return {
    async load(taskId: string): Promise<DemoTaskReplayRead> {
      const result = await readResult(taskId);
      try {
        const sessions = await readMatchingSessions(taskId);
        // 同一 task 正常只有一条 task_run；若有重试留下的多条，全部按原时刻合并。
        const groups = await Promise.all(sessions.map((session) => readEntries(session, result)));
        return {
          result,
          entries: groups.flat().sort((a, b) => a.at - b.at),
          ...(sessions.length === 0 ? { warning: '结果信封已读取；没有找到对应 task_run 会话，标题/耗时将标为未记录。' } : {}),
        };
      } catch (error) {
        return {
          result,
          entries: [],
          warning: `结果信封已读取；会话回放不可用（${describe(error)}），标题/耗时将标为未记录。`,
        };
      }
    },
  };
}
