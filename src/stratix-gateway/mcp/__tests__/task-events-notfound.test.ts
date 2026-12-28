/**
 * 文件职责：stratix_task_events 对**已消失任务 id** 的「读口不炸」钉子（task_1798448674822_3）。
 *
 * 实证（2026-12-28 14:5x，wsp_sandbox 真实例）：
 *   - stratix_task_events，taskIds=[task_1798437556009_43]（记录已不存在）⇒
 *     JSON-RPC -32603 Internal error，data.detail = "Cannot read properties of null (reading taskId)"。
 *   - 同实例后续其它工具调用正常 —— 崩溃只在「events 读已消失 id」的路径上。
 *
 * 根因（源码证据，R2 重查修正 SPEC 猜测）：
 *   - SPEC 猜的 orchestration.ts projectTaskEventEntry 在 HEAD 已有两处 null 守卫：collectTaskEvents
 *     （扫描面）与 readTaskEventsDirectly（直读面）对 null 信封都跳过 —— 猜测与报文不符
 *     （该函数首读是 endedAt，报文应是 reading endedAt）。
 *   - 真炸点在**组合根装饰读口** task-links.ts 的 decorateTaskResultServiceWithLinks：foldLinks
 *     对 get/wait 回 null（任务消失/回收，task-result-node 查无 return null）无守卫，
 *     pickTaskId 里 typeof envelope.taskId 在 null 上解引用 → TypeError → server.ts 协议层包 -32603。
 *   - stratix_task_status 对同 id 正常回 task_not_found，是因它走世界态 + SQLite 同行回读（task.ts），
 *     不经装饰读口 —— 语义对齐就是让 events 与它在「id 不存在」上同归「空页/业务拒绝」，不崩协议层。
 *
 * 修面（合同回执 granted：task-links.ts 已入写范围）：
 *   - foldLinks 与 list 投影各补一处 null 守卫（3 行），orchestration.ts 零改动；
 *   - orchestration.ts 既有逐 id 过滤 null / 空页语义（task_1797332795253_52、
 *     task_1798171189942_1 落的）由本文件用例 1–2 钉住，语义不回退。
 *
 * 装配纪律（SPEC「穿真实装配层」）：不 mock 信封 —— 真 SQLite + 真投影（task-result-node）+
 * 生产同款装饰读口（decorateTaskResultServiceWithLinks，index.ts L947 同一组装）+ 真 MCP server
 * （server.handlePayload，直接锁 -32603 不再出现）。任务行手工 upsert（queue/运行环不参与）。
 * 禁止事项：不调真 CLI、不碰 7724/7725 运行实例、不打桩 git。
 */

import * as fs from 'fs';
import * as path from 'path';

import { decorateTaskResultServiceWithLinks } from '../tools/task-links';
import { createNodeTaskResultService } from '../../../app/services/task-result-node';
import type { TaskResultService } from '../../../app/services/task-result';
import { createStore, type CoreStore } from '../../../core/store';
import { destroyDatabase, getDatabase, initializeDatabase } from '../../../stratix-database';
import type { SqliteDatabaseLike } from '../../../app/services/persistence/game-save-dao';
import {
  ensureCharacterTasksTable,
  upsertTask,
  type PersistedTaskRecord,
} from '../../../app/services/persistence/task-record-dao';

import { createDefaultMcpServer } from '../server';
import { createCoreMcpHost } from '../context';
import type { JsonRpcResponse } from '../types';

const T0 = Date.now();
// 实证里已消失的那条 id（本夹具**不落库** —— 「记录已回收」的现场；存在 id 是另外两条真行）。
const GONE_ID = 'task_1798437556009_43';

/** 真投影的最小终态任务行（completed ⇒ task-result 投影出完整信封）。 */
function persistedRow(id: string, patch: Partial<PersistedTaskRecord> = {}): PersistedTaskRecord {
  return {
    id,
    characterId: 'ch_probe',
    prompt: 'events 读口不炸探针',
    status: 'completed',
    output: '探针任务，无实际交付',
    createdAt: T0 + 1_000,
    startedAt: T0 + 2_000,
    endedAt: T0 + 3_000,
    ...patch,
  };
}

/** 生产同款读口组装（index.ts L947：真投影 + 装饰读口；不 mock 信封）。 */
function makeProductionTaskResults(dataDir: string, store: CoreStore): TaskResultService {
  return decorateTaskResultServiceWithLinks(createNodeTaskResultService({
    db: getDatabase().getDatabase() as unknown as SqliteDatabaseLike,
    dataDir,
    store,
  }), { dataDir }) as TaskResultService;
}

interface ToolCallOutcome {
  readonly ok: boolean;
  readonly data?: Record<string, unknown>;
  readonly error?: { readonly code: unknown; readonly message?: string };
}

/** 真实 MCP 协议往返（server.handlePayload → tools/call），回业务信封或 JSON-RPC 错误面。 */
async function callTool(
  server: ReturnType<typeof createDefaultMcpServer>,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolCallOutcome> {
  const response = (await server.handlePayload({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args },
  })) as JsonRpcResponse | null;
  if (response === null) throw new Error('tools/call 必须回包');
  if ('error' in response) {
    return { ok: false, error: response.error as ToolCallOutcome['error'] };
  }
  const result = (response as {
    result?: { structuredContent?: { ok?: boolean; data?: Record<string, unknown>; error?: ToolCallOutcome['error'] } };
  }).result;
  const envelope = result?.structuredContent;
  if (!envelope) throw new Error(`tools/call 缺信封：${JSON.stringify(result)}`);
  return envelope.ok
    ? { ok: true, data: envelope.data }
    : { ok: false, error: envelope.error };
}

describe('stratix_task_events · 已消失任务 id 不炸（task_1798448674822_3）', () => {
  let root: string;
  let dataDir: string;
  let store: CoreStore;

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join('/tmp', 'stratix-task-events-notfound-'));
    dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    await initializeDatabase({ dataDir: root });
    ensureCharacterTasksTable(getDatabase().getDatabase());
    store = createStore();
    const db = getDatabase().getDatabase() as unknown as Parameters<typeof upsertTask>[0];
    upsertTask(db, persistedRow('task_alive_1'));
    upsertTask(db, persistedRow('task_alive_2', { endedAt: T0 + 5_000 }));
  });

  afterAll(() => {
    destroyDatabase();
    fs.rmSync(root, { recursive: true, force: true });
  });

  /** 生产同款装配：真 host + 真装饰读口 + 真主面 server（每用例一份，互不串协议态）。 */
  function makeServer() {
    const host = createCoreMcpHost({
      store,
      taskResults: makeProductionTaskResults(dataDir, store),
      dataDir,
    });
    return createDefaultMcpServer(host);
  }

  it('① 不存在的 id：不抛 -32603，返回空事件清单（直读面逐 id 如实过滤，与 task_status 的业务拒绝语义对齐）', async () => {
    const outcome = await callTool(makeServer(), 'stratix_task_events', { task_ids: [GONE_ID] });
    // 「读口不炸」是主断言（到这 = 没有 -32603）；空页逐键断言，既有键（read_scope）不被误伤。
    expect(outcome.ok).toBe(true);
    expect(outcome.data?.events).toEqual([]);
    // 直读面 next_cursor 恒 null；默认 compact 投影按纪律丢 null 键（compact.ts）——
    // 线上「键缺席」与 null 同义，断言按可观测面写。
    expect(outcome.data?.next_cursor ?? null).toBe(null);
  });

  it('② 存在 + 不存在混合：存在 id 的事件正常返回（按结束时刻降序），不存在 id 不影响整页', async () => {
    const outcome = await callTool(makeServer(), 'stratix_task_events', {
      task_ids: ['task_alive_1', GONE_ID, 'task_alive_2'],
    });
    expect(outcome.ok).toBe(true);
    const events = (outcome.data as { events: Array<Record<string, unknown>> }).events;
    expect(events.map((event) => event.task_id)).toEqual(['task_alive_2', 'task_alive_1']);
    for (const event of events) {
      expect(event.status).toBe('completed');
      expect(typeof event.ended_at).toBe('number');
    }
  });

  it('③ 回归钉：stratix_task_status 对同一不存在 id 仍回 task_not_found 业务错误（语义不回退，且不是 -32603）', async () => {
    const outcome = await callTool(makeServer(), 'stratix_task_status', { task_id: GONE_ID });
    expect(outcome.ok).toBe(false);
    expect(outcome.error?.code).toBe('task_not_found');
    expect(JSON.stringify(outcome.error?.message)).toContain(GONE_ID);
  });
});
