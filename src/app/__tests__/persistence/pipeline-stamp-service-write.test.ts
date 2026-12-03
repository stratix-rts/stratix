/**
 * 单测：流水线站任务标记（pipeline_id）的**写口**（@since task_160）。
 *
 * why 有这条：站任务标记走的是 makePipelineStampPersister —— 它把 pipeline_id 拼进行务快照后
 *   交给「任务写口」。A3 起那条写口是 preload 的 game:saveTask，而该通道早已退役
 *   （preload 直接回「写侧已迁 service」）⇒ 标记写不进去，每次都记一行
 *   「[PipelineRecord] 站任务标记 pipeline_id 被拒」。
 *   本单把写口改指 service 的写 API（与 persistTask 同源 —— 写者只有一个，铁律 6）。
 *
 * 验三面：
 *   1. 标记经 service 写口出去：POST /api/storage/tasks，载荷带 pipelineId；
 *   2. 走 service 写口时**不**记「被拒」那一行（写进去了）；
 *   3. 对照组：仍旧写口（preload 面）时照样记「被拒」—— 证明那行日志是旧路的症状，不是新路。
 *
 * 输入：假 fetch（记调用）+ 假端口。
 * 输出：jest 断言。
 */

import { makePipelineStampPersister } from '../../services/persistence/pipeline-record';
import { createServiceTaskClient, SERVICE_TASKS_PATH } from '../../services/persistence/task-service-client';
import type { TaskPersistRecord } from '../../services/task-service';

interface FetchCall {
  readonly url: string;
  readonly method: string;
  readonly body: Record<string, unknown> | undefined;
}

/** 一条任务快照（相位态）。 */
function snapshot(patch: Partial<TaskPersistRecord> = {}): TaskPersistRecord {
  return {
    id: 'task-stamp-1',
    characterId: 'char-1',
    prompt: '站任务',
    status: 'running',
    output: '',
    createdAt: 1700000000000,
    startedAt: 1700000000500,
    endedAt: null,
    ...patch,
  };
}

/** 造一个假 fetch：记调用 + 回固定响应。 */
function fakeFetch(
  handler: (call: FetchCall) => { status?: number; payload: unknown }
): { fetchImpl: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const call: FetchCall = {
      url: String(input),
      method: init?.method ?? 'GET',
      body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined,
    };
    calls.push(call);
    const { status = 200, payload } = handler(call);
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => JSON.stringify(payload),
    } as Response;
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

/** 等一拍：fire-and-forget 的 promise 链要跑到 .then/.catch 才有日志。 */
async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('站任务标记的写口（task_160：改指 service 写 API）', () => {
  it('标记经 service 写口出去：POST /api/storage/tasks，载荷带 pipelineId', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({ payload: { success: true } }));
    const logs: string[] = [];
    const stamp = makePipelineStampPersister(
      createServiceTaskClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl }),
      (line) => logs.push(line)
    );

    stamp(snapshot(), 'pipeline_demo');
    await flush();

    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('POST');
    expect(calls[0].url).toBe(`http://127.0.0.1:7524${SERVICE_TASKS_PATH}`);
    expect(calls[0].body).toMatchObject({
      id: 'task-stamp-1',
      characterId: 'char-1',
      status: 'running',
      pipelineId: 'pipeline_demo',
    });
  });

  it('走 service 写口时不再记「站任务标记 pipeline_id 被拒」（写进去了）', async () => {
    const { fetchImpl } = fakeFetch(() => ({ payload: { success: true } }));
    const logs: string[] = [];
    const stamp = makePipelineStampPersister(
      createServiceTaskClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl }),
      (line) => logs.push(line)
    );

    stamp(snapshot(), 'pipeline_demo');
    await flush();

    expect(logs.filter((line) => line.includes('站任务标记 pipeline_id 被拒'))).toEqual([]);
    expect(logs).toEqual([]);
  });

  it('对照组：仍旧写口（preload 面，saveTask 已退役）时照样记「被拒」—— 那是旧路的症状', async () => {
    const logs: string[] = [];
    // preload 的 game:saveTask 自 task_158 起不再 invoke，直接回「写侧已迁 service」。
    const retiredPreloadFace = {
      saveTask: async () => ({
        ok: false,
        error: '写侧已迁 service（A4 / task_158）：请经 service 的 /api/storage/tasks 落库',
      }),
    };
    const stamp = makePipelineStampPersister(retiredPreloadFace, (line) => logs.push(line));

    stamp(snapshot(), 'pipeline_demo');
    await flush();

    expect(logs.some((line) => line.includes('站任务标记 pipeline_id 被拒'))).toBe(true);
  });

  it('service 拒收时如实报出来（原因来自 service，不再是「写侧已迁 service」）', async () => {
    const { fetchImpl } = fakeFetch(() => ({ status: 400, payload: { success: false, error: 'bad status: nope' } }));
    const logs: string[] = [];
    const stamp = makePipelineStampPersister(
      createServiceTaskClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl }),
      (line) => logs.push(line)
    );

    stamp(snapshot({ status: 'nope' as never }), 'pipeline_demo');
    await flush();

    expect(logs.some((line) => line.includes('站任务标记 pipeline_id 被拒'))).toBe(true);
    expect(logs.some((line) => line.includes('bad status: nope'))).toBe(true);
  });
});
