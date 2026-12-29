/**
 * 文件职责：**failed 交付的原生并回通道**（`stratix_delivery_merge merge_failed=true`）与
 *   「并回后未并回清单排除该交付」的契约测试（@since task_1797854573942_16）。
 *
 * what：钉住三态里的第三态（并回通道这一侧）+ 交付状态维的第二态在交付面上的落地：
 *   - **快照成形 + 门禁证据绿** ⇒ 本产品直接把 failed 交付并回基线并记台账
 *     （取代「父会话手工 git merge + rescue=true 补台账」两步绕路），回执 source=failed_merged；
 *   - **直调默认档**（@since task_1797989670548_3）：不带 merge_failed / rescue 直调也走同一
 *     资格门并回（回执 source=delivered-from-failed + 台账 deliveredFromFailed:true 终态标记；
 *     显式裁决的账形状逐字不变）；
 *   - 并回**之后**：未并回清单排除该交付（台账 + 血统双证口径，与 completed 交付同一把尺）；
 *   - 资格门缺一不可：没快照 / 门禁红（证据是红的）/ 失败码是门禁红或人为否决 ⇒ 拒收且**零 git 动作**；
 *   - **没有**机器可核的门禁证据 ⇒ 放行（父会话用 `merge_failed=true` 显式裁决，真机 m35 的形态）;
 *   - rescue=true 的既有窄门（补台账）逐字不变。
 *
 * 输入：隔离的 fake McpHost（taskResults / drivers / dataDir / deliveryLineage 探针替身 /
 *   mergeDelivery 替身）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 git —— 拒收路径必须零 git 动作（合并端口被碰即炸）；
 *   2. 不在测试里另写「能不能并」的规则 —— 判据只有实现里那一份。
 */

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { TaskResultEnvelope } from '../../../app/services/task-result';
import { createMemoryTaskDriverStateStore, createTaskDriverService } from '../../../app/services/task-driver';
import { DEFAULT_INSTANCE_ID } from '../../../core/types';
import { createStore } from '../../../core/store';
import type { DeliveryMergeReceipt } from '../../service/delivery-merge-node';
import type { McpHost } from '../types';
import { McpToolError } from '../envelope';
import { unmergedDeliveriesTool } from '../tools/governance';
import { DELIVERY_MERGES_AUDIT_FILE_NAME, deliveryMergeTool } from '../tools/orchestration';

const INSTANCE = DEFAULT_INSTANCE_ID;
const DRIVER = 'xunji';
const BASE_COMMIT = 'a'.repeat(40);
const HEAD_COMMIT = 'b'.repeat(40);
const MERGE_COMMIT = 'c'.repeat(40);
const TASK_ID = 'task_failed_merge';
const BRANCH = 'autopilot/failed-merge';

interface JsonlRow {
  [key: string]: unknown;
}

function readJsonl(dataDir: string, fileName: string): JsonlRow[] {
  return readFileSync(path.join(dataDir, fileName), 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as JsonlRow);
}

/**
 * failed 信封：**留下了交付快照**（head ≠ base）+ 验尸门禁证据绿 + 非门禁红的失败码。
 * 典型形态 = 真机 m35：门禁全绿后死在「写交付报告」步。
 */
function failedEnvelope(patch: Partial<TaskResultEnvelope> = {}): TaskResultEnvelope {
  return {
    taskId: TASK_ID,
    status: 'failed',
    characterId: 'ch_kimi',
    instanceId: INSTANCE,
    driver: DRIVER,
    goalTitle: 'failed 交付的原生并回 fixture',
    createdAt: 1000,
    startedAt: 1100,
    endedAt: 1200,
    failureCode: 'nonzero_exit',
    timing: { durationMs: 100, completedAt: 1200 },
    workspace: {
      path: '/tmp/wsp/failed-merge',
      branch: BRANCH,
      baseCommit: BASE_COMMIT,
      headCommit: HEAD_COMMIT,
      wipCommit: null,
    },
    postMortem: {
      status: 'passed',
      failureCode: null,
      baseCommit: BASE_COMMIT,
      headCommit: HEAD_COMMIT,
      changes: ['reports/delivery.md'],
      verification: [{
        command: 'npm run typecheck',
        exitCode: 0,
        passed: true,
        failed: 0,
        skipped: 0,
        logPath: '/tmp/log',
      }],
      auditPath: '/tmp/post-mortem',
    },
    ...patch,
  } as unknown as TaskResultEnvelope;
}

interface HostOptions {
  readonly envelope: TaskResultEnvelope;
  /** 合并端口替身：记下被调了几次、拿什么参数调的（拒收路径必须一次都不许被调）。 */
  readonly mergeCalls?: Array<{ branch: string; baseCommit: string; headCommit: string | null }>;
}

function makeHost(options: HostOptions): { readonly host: McpHost; readonly dataDir: string } {
  const drivers = createTaskDriverService({ store: createMemoryTaskDriverStateStore() });
  drivers.claim(INSTANCE, DRIVER);
  const store = createStore({ activeInstanceId: INSTANCE });
  const dataDir = makeTempDir('stratix-failed-merge-');
  const mergeCalls = options.mergeCalls ?? [];
  const host = {
    getWorldState: () => store.getState(),
    drivers,
    defaultDriver: DRIVER,
    dataDir,
    // 血统探针替身：交付头不在血统（未并回）；台账里的并回提交在血统（已并回）。
    deliveryLineage: (head: string, base: string): boolean | null => {
      if (head === HEAD_COMMIT && base === BASE_COMMIT) return false;
      if (head === MERGE_COMMIT && base === BASE_COMMIT) return true;
      return null;
    },
    mergeDelivery: async (input: { branch: string; baseCommit: string; headCommit?: string | null }) => {
      mergeCalls.push({
        branch: input.branch,
        baseCommit: input.baseCommit,
        headCommit: input.headCommit ?? null,
      });
      return {
        outcome: 'merged',
        mergeCommit: MERGE_COMMIT,
        branch: input.branch,
        baseCommit: input.baseCommit,
        detail: null,
        scene: null,
      } satisfies DeliveryMergeReceipt;
    },
    taskResults: {
      wait: async () => null,
      get: async (taskId: string) => (taskId === options.envelope.taskId ? options.envelope : null),
      // 读侧扫描窗：done 视图空（这批是 failed 交付），failed 视图给这份信封 ——
      //   未并回清单要看得见「failed 但留下了交付快照」那笔悬空交付。
      list: async (filter: { view?: string }) =>
        filter.view === 'failed'
          ? { tasks: [options.envelope], nextCursor: null }
          : { tasks: [], nextCursor: null },
    },
  } as unknown as McpHost;
  return { host, dataDir };
}

async function callData(
  tool: { handler(args: Record<string, unknown>, host: McpHost): Promise<unknown> | unknown },
  host: McpHost,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const result = (await tool.handler(args, host)) as {
    structuredContent: { ok: boolean; data: Record<string, unknown> };
  };
  expect(result.structuredContent.ok).toBe(true);
  return result.structuredContent.data;
}

/**
 * @since task_1798585993122_3（mission_1798580513017_12）：夹具临时目录登记处。
 * 此前 afterEach 删的是不带随机后缀的字面前缀（force:true 静默成功）⇒ 每跑一轮漏一棵
 * （/tmp 实测积 1,938 棵）。现在删的就是建出来的那棵。
 */
const CREATED_TMP_DIRS: string[] = [];

function makeTempDir(prefix: string): string {
  const directory = mkdtempSync(path.join(tmpdir(), prefix));
  CREATED_TMP_DIRS.push(directory);
  return directory;
}

afterEach(() => {
  for (const directory of CREATED_TMP_DIRS.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('failed 交付的原生并回通道（merge_failed=true）', () => {
  it('快照成形 + 门禁证据绿 ⇒ 原生并回（回执 source=failed_merged）+ 台账落一行 merged', async () => {
    const mergeCalls: Array<{ branch: string; baseCommit: string; headCommit: string | null }> = [];
    const { host, dataDir } = makeHost({ envelope: failedEnvelope(), mergeCalls });

    const data = await callData(deliveryMergeTool, host, { task_id: TASK_ID, merge_failed: true });

    expect(data).toEqual(expect.objectContaining({
      task_id: TASK_ID,
      status: 'merged',
      source: 'failed_merged',
      branch: BRANCH,
      base_commit: BASE_COMMIT,
      merge_commit: MERGE_COMMIT,
      audit_file: DELIVERY_MERGES_AUDIT_FILE_NAME,
    }));
    // 并回真的发生了（合并端口被调，参数带交付头 —— 落盘侧据此判同树幂等）。
    expect(mergeCalls).toEqual([{ branch: BRANCH, baseCommit: BASE_COMMIT, headCommit: HEAD_COMMIT }]);
    // 台账落一行 outcome=merged（未并回清单的排除事实立即生效）。
    const rows = readJsonl(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual(expect.objectContaining({
      kind: 'delivery_merge',
      actor: DRIVER,
      taskId: TASK_ID,
      mergeCommit: MERGE_COMMIT,
      outcome: 'merged',
    }));
  });

  it('并回之后：未并回清单排除该交付（台账 + 血统双证口径，与 completed 交付同一把尺）', async () => {
    const { host, dataDir } = makeHost({ envelope: failedEnvelope() });

    // 并回前：failed 但有快照的交付在清单里（悬空交付要有人管）。
    const before = await callData(unmergedDeliveriesTool, host, {});
    expect((before.items as Array<{ task_id: string }>).map((item) => item.task_id)).toEqual([TASK_ID]);
    expect(before.unmerged_count).toBe(1);

    await callData(deliveryMergeTool, host, { task_id: TASK_ID, merge_failed: true });

    // 并回后：台账记了 merged 且台账提交在基线血统上 ⇒ 排除出清单（不假绿：血统探针为真）。
    const after = await callData(unmergedDeliveriesTool, host, {});
    expect(after.items).toEqual([]);
    expect(after.unmerged_count).toBe(0);
    expect(after.merged_excluded_count).toBe(1);
    expect(after.merge_ledger_state).toBe('ok');
    expect(existsSync(path.join(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME))).toBe(true);
  });

  it('没有机器可核的门禁证据 ⇒ 放行（父会话显式裁决）⇒ 原生并回（真机 m35 的形态）', async () => {
    const mergeCalls: Array<{ branch: string; baseCommit: string; headCommit: string | null }> = [];
    const { host, dataDir } = makeHost({
      // 去掉验尸段：failed 交付既没有 g2 也没有 postMortem ⇒ 没有可核的门禁证据。
      // 这一档**不拒**（failed 多半死在交付复核之前，压根没有门禁段）⇒ 由父会话显式裁决。
      envelope: failedEnvelope({ postMortem: null } as Partial<TaskResultEnvelope>),
      mergeCalls,
    });

    const data = await callData(deliveryMergeTool, host, { task_id: TASK_ID, merge_failed: true });

    expect(data).toEqual(expect.objectContaining({
      task_id: TASK_ID,
      status: 'merged',
      source: 'failed_merged',
      merge_commit: MERGE_COMMIT,
    }));
    expect(mergeCalls).toEqual([{ branch: BRANCH, baseCommit: BASE_COMMIT, headCommit: HEAD_COMMIT }]);
    const rows = readJsonl(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual(expect.objectContaining({ outcome: 'merged', mergeCommit: MERGE_COMMIT }));
  });

  it('门禁证据是红的（g2 status ≠ passed）⇒ 拒收（被门禁判死的交付不进主线）+ 零 git 动作', async () => {
    const mergeCalls: Array<{ branch: string; baseCommit: string; headCommit: string | null }> = [];
    const { host, dataDir } = makeHost({
      envelope: failedEnvelope({
        postMortem: null,
        g2: {
          status: 'failed',
          failureCode: 'verification_failed',
          baseCommit: BASE_COMMIT,
          headCommit: HEAD_COMMIT,
          changes: [],
          verification: [],
          auditPath: '/tmp/g2',
        },
      } as Partial<TaskResultEnvelope>),
      mergeCalls,
    });

    let caught: unknown = null;
    try {
      await deliveryMergeTool.handler({ task_id: TASK_ID, merge_failed: true }, host);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(McpToolError);
    expect((caught as McpToolError).code).toBe('illegal_transition');
    expect((caught as McpToolError).message).toContain('被门禁判死');
    // 零 git 动作 + 零台账落盘。
    expect(mergeCalls).toHaveLength(0);
    expect(existsSync(path.join(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME))).toBe(false);
  });

  it('门禁证据是红的（验尸 status ≠ passed）⇒ 拒收 + 零 git 动作', async () => {
    const mergeCalls: Array<{ branch: string; baseCommit: string; headCommit: string | null }> = [];
    const { host } = makeHost({
      envelope: failedEnvelope({
        postMortem: {
          status: 'failed',
          failureCode: 'verification_failed',
          baseCommit: BASE_COMMIT,
          headCommit: HEAD_COMMIT,
          changes: [],
          verification: [],
          auditPath: '/tmp/post-mortem',
        },
      } as Partial<TaskResultEnvelope>),
      mergeCalls,
    });

    let caught: unknown = null;
    try {
      await deliveryMergeTool.handler({ task_id: TASK_ID, merge_failed: true }, host);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(McpToolError);
    expect((caught as McpToolError).code).toBe('illegal_transition');
    expect((caught as McpToolError).message).toContain('被门禁判死');
    expect(mergeCalls).toHaveLength(0);
  });

  it('这次失败没留下交付快照 ⇒ 拒收（没有可并回的交付）+ 零 git 动作', async () => {
    const mergeCalls: Array<{ branch: string; baseCommit: string; headCommit: string | null }> = [];
    const { host } = makeHost({
      envelope: failedEnvelope({
        workspace: {
          path: '/tmp/wsp/failed-merge',
          branch: BRANCH,
          baseCommit: BASE_COMMIT,
          headCommit: BASE_COMMIT,
          wipCommit: null,
        },
      } as Partial<TaskResultEnvelope>),
      mergeCalls,
    });

    let caught: unknown = null;
    try {
      await deliveryMergeTool.handler({ task_id: TASK_ID, merge_failed: true }, host);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(McpToolError);
    expect((caught as McpToolError).code).toBe('illegal_transition');
    expect((caught as McpToolError).message).toContain('没留下交付快照');
    expect(mergeCalls).toHaveLength(0);
  });

  it('交付被门禁 / 人工否决（verification_failed）⇒ 拒收：被否定的交付不进主线', async () => {
    const mergeCalls: Array<{ branch: string; baseCommit: string; headCommit: string | null }> = [];
    const { host } = makeHost({
      envelope: failedEnvelope({ failureCode: 'verification_failed' } as Partial<TaskResultEnvelope>),
      mergeCalls,
    });

    let caught: unknown = null;
    try {
      await deliveryMergeTool.handler({ task_id: TASK_ID, merge_failed: true }, host);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(McpToolError);
    expect((caught as McpToolError).code).toBe('illegal_transition');
    expect((caught as McpToolError).message).toContain('verification_failed');
    expect(mergeCalls).toHaveLength(0);
  });

  it('直调（不带窄门入参）⇒ 正门默认档并回成功（source=delivered-from-failed）+ 台账 deliveredFromFailed:true', async () => {
    const mergeCalls: Array<{ branch: string; baseCommit: string; headCommit: string | null }> = [];
    const { host, dataDir } = makeHost({ envelope: failedEnvelope(), mergeCalls });

    const data = await callData(deliveryMergeTool, host, { task_id: TASK_ID });

    expect(data).toEqual(expect.objectContaining({
      task_id: TASK_ID,
      status: 'merged',
      source: 'delivered-from-failed',
      merge_commit: MERGE_COMMIT,
    }));
    expect(mergeCalls).toEqual([{ branch: BRANCH, baseCommit: BASE_COMMIT, headCommit: HEAD_COMMIT }]);
    const rows = readJsonl(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual(expect.objectContaining({
      outcome: 'merged',
      mergeCommit: MERGE_COMMIT,
      deliveredFromFailed: true,
    }));
  });
});
