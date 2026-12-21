/**
 * 文件职责：`stratix_queue_status` MCP 工具（@since task_1797849834803_21 · 只读读口）——
 *   派单泵视角的排队可观测面：谁在排队（含原因 / 在等谁 / 等了多久）+ 各池现在有多少在办、
 *   上限是多少（泵真实约束的读面）。
 *
 * 输入：`instance`（可选副本 id；缺省 = 本端点服务的那本副本）。数据面 = 两个 McpHost 端口：
 *   - `taskResults`（批量结果信封，queued 条目自带排队原因五键 —— 与 stratix_task_list 同一份投影）；
 *   - `dispatchPumpSnapshot`（泵上一拍的各池视图，在办数 / 上限的权威出处是
 *     src/core/dispatch/pump.ts 的 PoolView / poolCapacityOf；上限源头 = 调度策略的
 *     pools.*.concurrency，见 src/core/dispatch-policy/types.ts）。
 * 输出：统一信封回执（ok.data = 排队清单 + 池容量）或 McpToolError（失败信封）。
 * 禁止事项：
 *   1. 新增错误码 —— 附录 A 总表是关死的（§5.4），本工具只复用
 *      invalid_arguments / internal_error 两个既有码；
 *   2. 工具层零 fs —— 只读内存快照与账本投影，不碰任何文件；
 *   3. 不造默认值 —— 没排队给**空数组**（字段恒在），泵没接 / 没跑过一拍给
 *      `available:false` 如实说明，绝不编一份 0/0 冒充「池空着」。
 */

import { MAX_TASKS } from '../../../core/types';
import { McpToolError, ok, toToolResult } from '../envelope';
import type { McpHost, ToolSpec } from '../types';
import { scopeOf } from '../../../core/project/entity-scope';

/** 排队条目数上限（账本一次分页的硬顶）—— 本工具按上限整页取数，不分页：排队的只有这么多。 */
const QUEUE_PAGE_LIMIT = MAX_TASKS;

/**
 * 池容量投影（@since task_1797849834803_21）：
 *   - `available: true` ⇒ 泵已接且跑过至少一拍，`in_flight` / `capacity` 是上一拍的真实读数
 *     （含逐池明细；汇总 = Σ pools）；
 *   - `available: false` ⇒ 泵没接（宿主没挂端口）或没跑过一拍（`last` 还是 null）——
 *     `reason` 如实说明，**不编数**（0/0 会被读成「池全空随便派」，那是骗人）。
 */
function poolCapacityProjection(
  host: McpHost,
): Record<string, unknown> {
  const readSnapshot = host.dispatchPumpSnapshot;
  if (!readSnapshot) {
    return {
      available: false,
      reason: '本进程没接调度泵（没起执行环 / 泵被显式关闭），池容量不可知',
    };
  }
  let snapshot: ReturnType<NonNullable<McpHost['dispatchPumpSnapshot']>> | null = null;
  try {
    snapshot = readSnapshot();
  } catch (error) {
    return {
      available: false,
      reason: `泵快照读口抛错：${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (!snapshot || !snapshot.last) {
    return {
      available: false,
      reason: !snapshot
        ? '本进程没接调度泵（没起执行环 / 泵被显式关闭），池容量不可知'
        : '调度泵还没跑过一拍，各池在办数与上限还没有读数',
    };
  }
  const pools = snapshot.last.pools.map((pool) => ({
    pool: pool.pool,
    in_flight: pool.inFlight,
    capacity: pool.capacity,
    // 这一拍按上限被挡下的派单数（pool_full；口径 = core/dispatch/match.ts 的同名硬门）——
    // 「池为什么满」的旁证，只读数不解释。
    planned: pool.planned,
  }));
  return {
    available: true,
    pools,
    in_flight: pools.reduce((sum, pool) => sum + pool.in_flight, 0),
    capacity: pools.reduce((sum, pool) => sum + pool.capacity, 0),
  };
}

export const queueStatusTool: ToolSpec = {
  name: 'stratix_queue_status',
  domain: 'task',
  verb: 'status',
  order: 3.47,
  readOnly: true,
  errors: ['invalid_arguments', 'internal_error'],
  argumentContract: 'instance：可选，副本 id；缺省 = 本端点服务的那本副本。无必填参数。',
  description: [
    '读取派单泵视角的排队可观测面：排队中的任务清单（排队原因 / 占着执行位的任务 / 已等待毫秒）加各池在办数与并发上限。',
    '何时用：派单前想看「现在谁在排队、为什么还没派出去、池还有没有位置」时用它；何时不用：单条任务的完整结果信封用 stratix_task_result / stratix_task_status，编组任务的在制占用（谁占着 WIP 名额）用 stratix_mission_ready —— 本工具只回答「队列与池」这一件事。',
    '怎么用：可选传 instance 指定副本（缺省 = 本端点服务的那本副本），直接调；queue.tasks 是排队中（status=queued）的条目，queue.pools 是泵上一拍的逐池读数（active_slots 汇总在办、capacity_total 汇总上限，含义见各字段注释）；没有任何排队任务时 queue.tasks 是空数组（字段恒在，不是缺省）。',
    '边界：只读 —— 不触发泵拍、不改变任何队列或相位；池容量来自泵**上一拍**的视图（拍间有间隔，读数是快照不是实时流）；泵没接 / 还没跑过一拍时 pools.available=false 如实说明（不编 0/0）；逐池在办数含没消费的唤醒票（泵的口径，见 src/core/dispatch/pump.ts PoolView.inFlight）。',
    '错误：invalid_arguments（instance 不合法）、internal_error（本进程没有任务账本读口 —— stdio 等宿主）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      instance: {
        type: 'string',
        description: '可选：副本 id；缺省 = 本端点服务的那本副本（当前活跃副本；大厅态 = 默认沙盒）。',
      },
    },
    required: [],
  },
  async handler(args, host) {
    const instanceId = typeof args.instance === 'string' && args.instance.trim().length > 0
      ? args.instance.trim()
      : undefined;
    if (!host.taskResults) {
      throw new McpToolError('internal_error', '任务结果读口未接入本进程', {
        hint: '需要与 service 同进程的 gateway MCP 端点',
      });
    }
    // 本端点服务的那本副本（大厅态 ⇒ 默认沙盒）—— 与 stratix_task_list 缺省收窄同一套口径。
    const effectiveInstance = instanceId ?? scopeOf(host.getWorldState().activeInstanceId);
    // 整页取数（上限 = MAX_TASKS 的硬顶）：排队条目天然有界，不需要翻页协议。
    const page = await host.taskResults.list({
      view: 'active',
      limit: QUEUE_PAGE_LIMIT,
      instanceId: effectiveInstance,
    });
    const now = Date.now();
    // 排队清单：active 视图 = queued/running/awaiting_approval，这里只留 queued。
    // 排队原因五键与 stratix_task_list 同一份投影（queueInfoOf 判据只有一份，不各判一次）；
    // missionId 不在结果信封上 ⇒ 从世界态按副本补（镜像读是纯内存的；生产 host 恒挂，
    // 测试桩缺席 ⇒ mission_id 如实 null —— 不编造）。
    const worldTasks = host.getWorldStateForInstance?.(effectiveInstance).tasks ?? [];
    const missionIdOfTask = new Map(worldTasks.map((task) => [task.id, task.missionId ?? null]));
    const queuedTasks = page.tasks
      .filter((task) => task.status === 'queued')
      .map((task) => ({
        task_id: task.taskId,
        character_id: task.characterId,
        queued_at: task.timing?.queuedAt ?? null,
        queue_wait_ms: task.queueWaitMs ?? null,
        queue_reason: task.queueReason ?? null,
        blocking_task_id: task.blockingTaskId ?? null,
        mission_id: missionIdOfTask.get(task.taskId) ?? null,
      }));
    return toToolResult(ok({
      queue: {
        instance: effectiveInstance,
        tasks: queuedTasks,
        pools: poolCapacityProjection(host),
      },
      read_scope: {
        instance: effectiveInstance,
        status_reachable: true,
      },
      generated_at: now,
    }));
  },
};
