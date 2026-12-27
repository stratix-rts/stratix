/**
 * 文件职责：`stratix_queue_status` 派单泵排队可观测读口的契约测试（@since task_1797849834803_21）——
 *   两态钉死：
 *     ① 排队中可读字段齐 —— queued 条目带 task_id / character_id / queued_at / queue_wait_ms /
 *        queue_reason / blocking_task_id / mission_id，池段带 in_flight 与 capacity；
 *     ② running / 终态不在队列段 —— 只有 status==='queued' 的条目进 queue.tasks；
 *     ③ 无排队 ⇒ 空数组（字段恒在，不是缺省）；池段在泵缺席 / 没跑过一拍 ⇒ available:false 如实说明。
 *
 * 输入：真形状夹具 —— TaskResultService 桩回真实投影形状的信封（queueReason 五键成组，
 *   与 task-result-node.project() 的投影同形），泵快照用 PoolView 同形状夹具；
 *   读取走完整工具协议路径（queueStatusTool.handler → McpHost 端口 → 结构化信封）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 queue-reason 判据 —— 信封直接给「投影已经算完」的 queueReason
 *      （工具层本来就不重算判据，测的是读口投影与过滤，不是判据本体）；
 *   2. 不复用全局 worldStore —— createCoreMcpHost 缺省即隔离 store，每用例独立；
 *   3. handler 返回信封一律按结构化信封拆包（structuredContent as …）。
 */

import { scopeOf } from '../../../core/project/entity-scope';
import type { PoolPhase, PoolView } from '../../../core/dispatch/pump';
import { createStore, type CoreStore } from '../../../core/store';
import type { DispatchPumpSnapshot } from '../../../app/services/dispatch-pump-service';
import type { TaskResultService, TaskResultEnvelope } from '@stratix/contracts';
import type { TaskQueueReason } from '@stratix-rts/task-engine';
import { createCoreMcpHost } from '../context';
import { McpToolError, type McpSuccessEnvelope } from '../envelope';
import { queueStatusTool } from '../tools/queue';

// ============================================================================
// 夹具
// ============================================================================

const T0 = 1_700_000_000_000;

/** 排队信封（投影形状与 task-result-node.project() 的 queued 分支一致：五键成组出现）。 */
function queuedEnvelope(patch: {
  readonly taskId: string;
  readonly queueReason?: TaskQueueReason | null;
  readonly blockingTaskId?: string | null;
  readonly queueWaitMs?: number;
  readonly characterId?: string;
}): TaskResultEnvelope {
  return {
    taskId: patch.taskId,
    characterId: patch.characterId ?? 'ch_kimi',
    instanceId: null,
    driver: null,
    status: 'queued',
    failureCode: null,
    workspace: null,
    changes: { files: [], untracked: [] },
    verification: { command: null, exitCode: null, passed: 0, failed: 0, skipped: 0, logPath: null },
    artifacts: { reportPath: null, rescueDir: null, diffPath: null, sessionLogPath: null },
    dependsOn: [],
    blockedBy: null,
    segments: [],
    timing: { queuedAt: T0, startedAt: null, completedAt: null, durationMs: null },
    queueReason: patch.queueReason ?? 'character_busy',
    blockingTaskId: patch.blockingTaskId ?? 'task_running_1',
    queueWaitMs: patch.queueWaitMs ?? 1_500,
    missingDependencyIds: [],
    missingInstanceId: null,
  } as TaskResultEnvelope;
}

/** running / 终态信封（无排队五键 —— 与投影「只对 queued 任务给出」一致）。 */
function activeEnvelope(taskId: string, status: 'running' | 'awaiting_approval'): TaskResultEnvelope {
  return {
    taskId,
    characterId: 'ch_kimi',
    instanceId: null,
    driver: null,
    status,
    failureCode: null,
    workspace: null,
    changes: { files: [], untracked: [] },
    verification: { command: null, exitCode: null, passed: 0, failed: 0, skipped: 0, logPath: null },
    artifacts: { reportPath: null, rescueDir: null, diffPath: null, sessionLogPath: null },
    dependsOn: [],
    blockedBy: null,
    segments: [],
    timing: { queuedAt: T0, startedAt: T0 + 10, completedAt: null, durationMs: null },
  } as TaskResultEnvelope;
}

/** 泵池视图（PoolView 同形状，只留本读口关心的字段）。 */
function poolView(patch: {
  readonly pool: string;
  readonly inFlight: number;
  readonly capacity: number;
  readonly planned?: number;
}): PoolView {
  return {
    pool: patch.pool,
    status: 'closed' as PoolPhase,
    capacity: patch.capacity,
    inFlight: patch.inFlight,
    backoffLevel: 0,
    backoffUntil: 0,
    probeBusy: false,
    breakerUntil: 0,
    throttledUntil: 0,
    spent: 0,
    perHour: null,
    planned: patch.planned ?? 0,
    dispatched: 0,
  };
}

/** 泵快照（DispatchPumpSnapshot 同形状，只留本读口关心的字段）。 */
function pumpSnapshot(pools: readonly PoolView[]): DispatchPumpSnapshot {
  return {
    running: true,
    leader: true,
    holderId: 'test-holder',
    intervalMs: 1_000,
    ticks: 3,
    skippedTicks: 0,
    last: {
      at: T0 + 3_000,
      leader: true,
      lease: 'renew',
      retryAt: null,
      decision: null,
      plans: [],
      unmatched: [],
      unmatchedNew: 0,
      wakeFailed: 0,
      pools: [...pools],
      problem: null,
    },
    events: [],
  };
}

/** TaskResultService 桩：list 回给定的信封页（get / wait / aggregate 本读口不碰）。 */
function makeTaskResults(tasks: readonly TaskResultEnvelope[]): TaskResultService {
  return {
    get: async () => null,
    list: async () => ({ tasks: [...tasks], nextCursor: null }),
    wait: async () => null,
  } as unknown as TaskResultService;
}

/** 测试宿主参数（与 createCoreMcpHost 同形；store 换桩走 readQueueViaTool 第三参）。 */
type TestHostOptions = Parameters<typeof createCoreMcpHost>[0];

interface QueueStatusData {
  readonly queue: {
    readonly instance: string;
    readonly tasks: ReadonlyArray<{
      readonly task_id: string;
      readonly character_id: string;
      readonly queued_at: number | null;
      readonly queue_wait_ms: number | null;
      readonly queue_reason: string | null;
      readonly blocking_task_id: string | null;
      readonly mission_id: string | null;
    }>;
    readonly pools: {
      readonly available: boolean;
      readonly reason?: string;
      readonly pools?: ReadonlyArray<{ readonly pool: string; readonly in_flight: number; readonly capacity: number }>;
      readonly in_flight?: number;
      readonly capacity?: number;
    };
  };
  readonly read_scope: { readonly instance: string; readonly status_reachable: boolean };
  readonly generated_at: number;
}

/** 经完整工具协议路径读排队面（handler → 端口 → 结构化信封）。 */
async function readQueueViaTool(
  hostOptions: TestHostOptions,
  args: Record<string, unknown> = {},
  store?: CoreStore,
): Promise<QueueStatusData> {
  const host = createCoreMcpHost(
    store
      ? { ...hostOptions, store } as Parameters<typeof createCoreMcpHost>[0]
      : hostOptions as Parameters<typeof createCoreMcpHost>[0],
  );
  const result = (await queueStatusTool.handler(args, host)) as {
    structuredContent: McpSuccessEnvelope<QueueStatusData>;
  };
  const envelope = result.structuredContent as unknown as { ok: boolean; data: QueueStatusData };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

// ============================================================================
// ① 排队中可读字段齐
// ============================================================================

describe('stratix_queue_status：排队态（task_1797849834803_21）', () => {
  it('queued 条目可读字段齐：task_id / queued_at / queue_wait_ms / queue_reason / blocking_task_id / mission_id + 池在办与上限', async () => {
    // 真 store 夹具：任务入 store（不标 instanceId = 归默认沙盒）→ context 挂实例镜像 →
    // 工具经 getWorldStateForInstance 读到 —— mission_id 补齐链路在测试里真实走通。
    const store = createStore() as CoreStore;
    store.patch({
      tasks: [
        {
          id: 'task_q1',
          characterId: 'ch_kimi',
          prompt: '排队的活',
          status: 'queued',
          createdAt: T0,
          startedAt: null,
          endedAt: null,
          output: '',
          missionId: 'mission_a',
          // 不标 instanceId = 归默认沙盒（COALESCE 口径）；缺省副本读面正好读到它。
        },
      ],
    });
    const data = await readQueueViaTool({
      taskResults: makeTaskResults([
        queuedEnvelope({ taskId: 'task_q1', queueWaitMs: 42_000 }),
        activeEnvelope('task_r1', 'running'),
      ]),
      dispatchPumpSnapshot: () => pumpSnapshot([
        poolView({ pool: 'pool_a', inFlight: 2, capacity: 4 }),
        poolView({ pool: 'pool_b', inFlight: 0, capacity: 1 }),
      ]),
    }, {}, store);
    // —— 排队清单：running 不在，queued 字段齐 ——
    expect(data.queue.tasks).toHaveLength(1);
    const item = data.queue.tasks[0]!;
    expect(item.task_id).toBe('task_q1');
    expect(item.character_id).toBe('ch_kimi');
    expect(item.queued_at).toBe(T0);
    expect(item.queue_wait_ms).toBe(42_000);
    expect(item.queue_reason).toBe('character_busy');
    expect(item.blocking_task_id).toBe('task_running_1');
    expect(item.mission_id).toBe('mission_a');
    // —— 池容量：逐池明细 + 汇总（活跃槽位 = Σ inFlight，上限 = Σ capacity）——
    const pools = data.queue.pools;
    expect(pools.available).toBe(true);
    expect(pools.in_flight).toBe(2);
    expect(pools.capacity).toBe(5);
    expect(pools.pools).toEqual([
      { pool: 'pool_a', in_flight: 2, capacity: 4, planned: 0 },
      { pool: 'pool_b', in_flight: 0, capacity: 1, planned: 0 },
    ]);
  });
});

// ============================================================================
// ② running / 终态不在队列段 + ③ 无排队 ⇒ 空数组 + 泵缺席投影
// ============================================================================

describe('stratix_queue_status：非排队态（task_1797849834803_21）', () => {
  it('running / awaiting_approval / 终态一律不进 queue.tasks；无排队 ⇒ tasks 是空数组（字段恒在）', async () => {
    const doneEnvelope = {
      ...queuedEnvelope({ taskId: 'task_done1' }),
      status: 'completed',
      queueReason: undefined,
      blockingTaskId: undefined,
      queueWaitMs: undefined,
      timing: { queuedAt: T0, startedAt: T0 + 10, completedAt: T0 + 900, durationMs: 890 },
    } as TaskResultEnvelope;
    const data = await readQueueViaTool({
      taskResults: makeTaskResults([
        activeEnvelope('task_r1', 'running'),
        activeEnvelope('task_a1', 'awaiting_approval'),
        doneEnvelope,
      ]),
    });
    expect(data.queue.tasks).toEqual([]);
    expect('tasks' in data.queue).toBe(true);
    expect(data.queue.pools.available).toBe(false);
    expect(typeof data.queue.pools.reason).toBe('string');
  });

  it('泵没接（端口缺席）与没跑过一拍（last=null）都给 available:false + 如实 reason（不编 0/0）', async () => {
    // 端口缺席
    const absent = await readQueueViaTool({
      taskResults: makeTaskResults([]),
    });
    expect(absent.queue.pools.available).toBe(false);
    expect(absent.queue.pools.reason).toContain('没接调度泵');
    // 端口在、但泵一拍没跑（快照 last = null）
    const notTicked = await readQueueViaTool({
      taskResults: makeTaskResults([]),
      dispatchPumpSnapshot: () => ({ ...pumpSnapshot([]), last: null }),
    });
    expect(notTicked.queue.pools.available).toBe(false);
    expect(notTicked.queue.pools.reason).toContain('没跑过一拍');
  });

  it('缺省副本 = 本端点服务的那本副本（scopeOf 口径）；显式 instance 覆盖', async () => {
    const seen: string[] = [];
    const listProbe: TaskResultService = {
      get: async () => null,
      list: async (filter: { readonly instanceId?: string }) => {
        seen.push(filter.instanceId ?? '<undefined>');
        return { tasks: [], nextCursor: null };
      },
      wait: async () => null,
    } as unknown as TaskResultService;
    // 缺省：scopeOf(undefined) = 默认沙盒
    await readQueueViaTool({ taskResults: listProbe });
    expect(seen[0]).toBe(scopeOf(undefined));
    // 显式 instance
    await readQueueViaTool({ taskResults: listProbe }, { instance: 'wsp_other' });
    expect(seen[1]).toBe('wsp_other');
  });

  it('只读工具协议契约：readOnly=true、schema 关死未知键、注册进默认注册表（DEFAULT_MCP_TOOLS）', async () => {
    expect(queueStatusTool.readOnly).toBe(true);
    expect(queueStatusTool.inputSchema.additionalProperties).toBe(false);
    const { DEFAULT_MCP_TOOLS } = await import('../server');
    const { buildToolRegistry } = await import('../registry');
    const registry = buildToolRegistry(DEFAULT_MCP_TOOLS);
    const registered = registry.getTool('stratix_queue_status');
    expect(registered).toBeDefined();
    expect(registered?.readOnly).toBe(true);
  });

  it('stdio 等宿主没接 taskResults ⇒ 如实 internal_error（不回空队列冒充没排队）', async () => {
    const host = createCoreMcpHost({});
    const error: unknown = await Promise.resolve(queueStatusTool.handler({}, host)).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(McpToolError);
    expect((error as McpToolError).code).toBe('internal_error');
  });
});
