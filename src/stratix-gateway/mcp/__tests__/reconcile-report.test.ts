/**
 * 文件职责：`stratix_reconcile_report` 只读读口的守卫（task_1797418339990_4 · §6.3②）——
 *   a. 真对账报告夹具 → 快照投影逐字段如实（deaths / rescues / orphans / reclaim_suggestions
 *      各桶 + stats + 起止时刻）；
 *   b. 只读性守卫 —— 工具 `readOnly===true`，且读取路径 fs 写族零调用（快照是内存投影，
 *      工具层零 fs）；
 *   c. 端口缺席 / 快照为 null ⇒ 如实 internal_error（不回空报告冒充对过账）；
 *   d. 各桶 ≤200 裁最旧 + truncated 如实标注。
 *
 * 输入：**真形状夹具** —— 复用 R2（reconcile-death-channel.test.ts）的 deathReport / deathItem
 *   同款报告构造（六桶形状齐全；方案 a 数据面不碰库，不需要真 SQLite）；
 *   读取走完整工具协议路径（reconcileReportTool.handler，经 McpHost 端口到回执投影）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩快照捕获 —— captureReconcileReportSnapshot 原样调用，投影 / 截断全走真实现；
 *   2. 不复用全局资源 —— fs spy 每用例独立安装 / 还原；
 *   3. handler 返回信封一律按结构化信封拆包（(await …).structuredContent as …）。
 */

import * as fs from 'fs';

import { captureReconcileReportSnapshot, RECONCILE_REPORT_SNAPSHOT_LIMIT } from '../reconcile-report';
import type {
  ReconcileReportSnapshot,
} from '../reconcile-report';
import type { TaskWorkspaceDriftItem } from '../../../app/services/task-workspace-reconcile';
import type {
  TaskWorkspaceReconcileReport,
  TaskWorkspaceReclaimSuggestion,
  TaskWorkspaceRescueOutcome,
} from '../../../app/services/task-workspace-reconcile-node';
import { createCoreMcpHost } from '../context';
import type { McpSuccessEnvelope } from '../envelope';
import { reconcileReportTool } from '../tools/reconcile';

// ============================================================================
// 夹具（与 R2 reconcile-death-channel.test.ts 同款构造，六桶形状齐全）
// ============================================================================

const T0 = 1_700_000_000_000;

/** drift 条目（规则②同款 base：名册在途 running、进程没了、无干活痕迹）。 */
function driftItem(patch: Partial<TaskWorkspaceDriftItem> & { taskId: string }): TaskWorkspaceDriftItem {
  return {
    kind: 'task_live_process_dead',
    status: 'running',
    pid: null,
    sessionId: null,
    directory: null,
    branch: null,
    reason: 'worker_gone_no_wip',
    detail: '登记在途但进程没了，工作区也没有痕迹 ⇒ 判死',
    hasWorkEvidence: false,
    ledgerActive: true,
    ...patch,
  };
}

/** 打捞结果条目（规则①的产物形状）。 */
function rescueOutcome(patch: Partial<TaskWorkspaceRescueOutcome> & { taskId: string }): TaskWorkspaceRescueOutcome {
  return {
    directory: `/tmp/ws/${patch.taskId}`,
    saved: true,
    ...patch,
  };
}

/** 回收建议条目（规则③的产物形状）。 */
function reclaimSuggestion(patch: Partial<TaskWorkspaceReclaimSuggestion> & { taskId: string }): TaskWorkspaceReclaimSuggestion {
  return {
    directory: `/tmp/ws/${patch.taskId}`,
    branch: `stratix/${patch.taskId}`,
    action: 'reclaim_workspace',
    reason: 'merged_done_retention_expired',
    registered: true,
    ...patch,
  };
}

/** 一份最小对账报告（六桶形状：deaths / rescues / orphans / suggestions 各至少一条）。 */
function report(patch: {
  deaths?: TaskWorkspaceDriftItem[];
  rescues?: TaskWorkspaceDriftItem[];
  orphans?: TaskWorkspaceDriftItem[];
  suggestions?: TaskWorkspaceReclaimSuggestion[];
  rescued?: TaskWorkspaceRescueOutcome[];
}): TaskWorkspaceReconcileReport {
  const deaths = patch.deaths ?? [];
  const rescues = patch.rescues ?? [];
  const orphans = patch.orphans ?? [];
  return {
    startedAt: T0,
    finishedAt: T0 + 1_500,
    plan: {
      rescues,
      deaths,
      orphans,
      liveWithoutTask: [],
      deferred: [],
      consistent: [],
      stats: {
        rosterInflight: deaths.length + rescues.length,
        ledgerActive: deaths.length,
        liveWorkers: 1,
        workspaces: deaths.length + rescues.length + orphans.length,
        rescues: rescues.length,
        deaths: deaths.length,
        orphans: orphans.length,
      },
    },
    rescued: patch.rescued ?? [],
    ledgerDead: deaths.map((item) => item.taskId),
    reclaimSuggestions: patch.suggestions ?? [],
    gaps: [],
  };
}

interface ReconcileReceiptData {
  ok: boolean;
  data: ReconcileReportSnapshot;
}

/** 经完整工具协议路径读快照（handler → 端口 → 结构化信封）。 */
async function readReportViaTool(
  snapshot: ReconcileReportSnapshot | null,
  hostOptions?: Parameters<typeof createCoreMcpHost>[0],
): Promise<ReconcileReportSnapshot> {
  const host = createCoreMcpHost({
    ...hostOptions,
    taskReconcileReport: () => Promise.resolve(snapshot),
  } as Parameters<typeof createCoreMcpHost>[0]);
  const result = (await reconcileReportTool.handler({}, host)) as {
    structuredContent: McpSuccessEnvelope<ReconcileReceiptData>;
  };
  const envelope = result.structuredContent as unknown as {
    ok: boolean;
    data: ReconcileReportSnapshot;
  };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

// ============================================================================
// a. 真报告夹具 → 快照投影逐字段如实
// ============================================================================

describe('stratix_reconcile_report：真对账报告快照投影（task_1797418339990_4）', () => {
  it('四桶各至少一条逐字段如实返回 + stats + 起止时刻（snake_case 投影）', async () => {
    const source = report({
      deaths: [
        driftItem({ taskId: 'task_death_a', sessionId: 'sess-1', directory: '/tmp/ws/a', branch: 'stratix/a' }),
      ],
      rescues: [
        driftItem({
          taskId: 'task_rescue_a',
          kind: 'process_dead_work_alive',
          status: 'running',
          pid: 4321,
          reason: 'workspace_back_with_worker',
          hasWorkEvidence: true,
          ledgerActive: false,
        }),
      ],
      orphans: [
        driftItem({
          taskId: 'task_orphan_a',
          kind: 'orphan_workspace',
          status: null,
          reason: 'unregistered_workspace',
          ledgerActive: false,
        }),
      ],
      suggestions: [reclaimSuggestion({ taskId: 'task_orphan_a' })],
      rescued: [rescueOutcome({ taskId: 'task_rescue_a', changes: 3 })],
    });
    const snapshot = captureReconcileReportSnapshot(source);
    const data = await readReportViaTool(snapshot);

    // 起止时刻：毫秒时间戳 → ISO 8601。
    expect(data.started_at).toBe(new Date(T0).toISOString());
    expect(data.finished_at).toBe(new Date(T0 + 1_500).toISOString());

    // stats：逐字段 snake_case 投影。
    expect(data.stats).toEqual({
      roster_inflight: 2,
      ledger_active: 1,
      live_workers: 1,
      workspaces: 3,
      rescues: 1,
      deaths: 1,
      orphans: 1,
    });

    // deaths 桶：逐字段投影（kind / task_id / status / pid / session_id / directory / branch /
    //   reason / detail / has_work_evidence / ledger_active）。
    expect(data.deaths).toHaveLength(1);
    const death = data.deaths[0]!;
    expect(death).toEqual({
      kind: 'task_live_process_dead',
      task_id: 'task_death_a',
      status: 'running',
      pid: null,
      session_id: 'sess-1',
      directory: '/tmp/ws/a',
      branch: 'stratix/a',
      reason: 'worker_gone_no_wip',
      detail: '登记在途但进程没了，工作区也没有痕迹 ⇒ 判死',
      has_work_evidence: false,
      ledger_active: true,
    });

    // rescues 桶（进程活着的打捞条目 —— pid 如实带出）。
    expect(data.rescues).toHaveLength(1);
    expect(data.rescues[0]).toMatchObject({ task_id: 'task_rescue_a', pid: 4321, has_work_evidence: true });

    // orphans 桶（名册查不到 ⇒ status 如实 null）。
    expect(data.orphans).toHaveLength(1);
    expect(data.orphans[0]).toMatchObject({ task_id: 'task_orphan_a', status: null, ledger_active: false });

    // reclaim_suggestions 桶：既有回收判据给的动作 / 原因如实带出（只是建议，不是动作）。
    expect(data.reclaim_suggestions).toHaveLength(1);
    expect(data.reclaim_suggestions[0]).toEqual({
      task_id: 'task_orphan_a',
      directory: '/tmp/ws/task_orphan_a',
      branch: 'stratix/task_orphan_a',
      action: 'reclaim_workspace',
      reason: 'merged_done_retention_expired',
      detail: null,
      registered: true,
    });

    // 没有桶被裁 ⇒ truncated 如实 false。
    expect(data.truncated).toBe(false);
    // rescued 桶（打捞动作的真实落点）：saved / 现场目录 / 条数 / 缺口逐字段投影。
    expect(data.rescued).toHaveLength(1);
    expect(data.rescued[0]).toEqual({
      task_id: 'task_rescue_a',
      directory: '/tmp/ws/task_rescue_a',
      saved: true,
      artifact_directory: null,
      changes: 3,
      gap: null,
    });
  });

  it('或然字段如实 null：saved=false 的打捞 / detail 缺省的建议（不造默认值）', async () => {
    const source = report({
      rescues: [driftItem({ taskId: 'task_rescue_b', kind: 'process_dead_work_alive' })],
      rescued: [rescueOutcome({ taskId: 'task_rescue_b', saved: false, gap: '没有可存的东西' })],
      suggestions: [reclaimSuggestion({ taskId: 'task_rescue_b', detail: '已合并且过了保留期' })],
    });
    const data = await readReportViaTool(captureReconcileReportSnapshot(source));
    expect(data.rescued).toHaveLength(1);
    expect(data.rescued[0]).toEqual({
      task_id: 'task_rescue_b',
      directory: '/tmp/ws/task_rescue_b',
      saved: false,
      artifact_directory: null,
      changes: null,
      gap: '没有可存的东西',
    });
    expect(data.reclaim_suggestions[0]).toMatchObject({ detail: '已合并且过了保留期' });
    expect(data.truncated).toBe(false);
  });
});

// ============================================================================
// b. 只读性守卫
// ============================================================================

describe('stratix_reconcile_report：只读性（task_1797418339990_4）', () => {
  it('工具声明 readOnly=true，且读取路径 fs 写族零调用（内存快照，工具层零 fs）', async () => {
    expect(reconcileReportTool.readOnly).toBe(true);

    const writeCalls: string[] = [];
    const spied: Array<{ method: string; original: unknown }> = [];
    const writeMethods = [
      'writeFile',
      'appendFile',
      'mkdir',
      'rm',
      'rmdir',
      'unlink',
      'truncate',
    ] as const;
    for (const method of writeMethods) {
      spied.push({ method, original: fs.promises[method] });
      jest
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .spyOn(fs.promises, method as any)
        .mockImplementation(((...args: unknown[]) => {
          writeCalls.push(`${method}:${String(args[0])}`);
          throw new Error(`只读守卫：${method} 不该被对账报告读口调用（${String(args[0])}）`);
        }) as never);
    }
    try {
      const source = report({
        deaths: [driftItem({ taskId: 'task_readonly_death' })],
        rescues: [driftItem({ taskId: 'task_readonly_rescue', kind: 'process_dead_work_alive' })],
      });
      const data = await readReportViaTool(captureReconcileReportSnapshot(source));
      expect(data.deaths).toHaveLength(1);
      expect(data.rescues).toHaveLength(1);
      expect(writeCalls).toEqual([]);
    } finally {
      for (const { method, original } of spied) {
        (fs.promises as Record<string, unknown>)[method] = original;
      }
    }
  });
});

// ============================================================================
// c. 端口缺席 / 快照 null ⇒ 如实 internal_error
// ============================================================================

describe('stratix_reconcile_report：缺口如实（task_1797418339990_4）', () => {
  it('宿主没挂端口（stdio 等宿主）⇒ internal_error，不回空报告', async () => {
    const host = createCoreMcpHost(); // 不给 taskReconcileReport
    // 失败以 McpToolError 抛出（server.ts 捕获后转 isError=true 的失败信封）。
    await expect(reconcileReportTool.handler({}, host)).rejects.toMatchObject({
      code: 'internal_error',
      hint: expect.stringContaining('不冒充'),
    });
  });

  it('端口挂了但还没跑过对账（快照 null）⇒ internal_error，不回空报告', async () => {
    const host = createCoreMcpHost({
      taskReconcileReport: () => Promise.resolve(null),
    } as Parameters<typeof createCoreMcpHost>[0]);
    await expect(reconcileReportTool.handler({}, host)).rejects.toMatchObject({
      code: 'internal_error',
      hint: expect.stringContaining('不回空报告'),
    });
  });
});

// ============================================================================
// d. 各桶 ≤200 裁最旧 + truncated 如实标注
// ============================================================================

describe('stratix_reconcile_report：快照有界（task_1797418339990_4）', () => {
  it('deaths 桶超 200 ⇒ 保留最后 200 条（裁最旧），truncated=true；工具回执与快照一致', async () => {
    const total = RECONCILE_REPORT_SNAPSHOT_LIMIT + 30;
    const deaths = Array.from({ length: total }, (_, i) =>
      driftItem({ taskId: `task_bulk_${String(i).padStart(4, '0')}` }),
    );
    const snapshot = captureReconcileReportSnapshot(report({ deaths }));
    expect(snapshot.truncated).toBe(true);
    expect(snapshot.deaths).toHaveLength(RECONCILE_REPORT_SNAPSHOT_LIMIT);
    // 裁最旧：最旧的 task_bulk_0000 不在，最后一条 task_bulk_0229 在。
    expect(snapshot.deaths.some((item) => item.task_id === 'task_bulk_0000')).toBe(false);
    expect(snapshot.deaths.at(-1)?.task_id).toBe(`task_bulk_${String(total - 1).padStart(4, '0')}`);

    // 工具回执拿到的是同一份快照（组合根只持有最近一份）。
    const data = await readReportViaTool(snapshot);
    expect(data.truncated).toBe(true);
    expect(data.deaths).toHaveLength(RECONCILE_REPORT_SNAPSHOT_LIMIT);
  });
});
