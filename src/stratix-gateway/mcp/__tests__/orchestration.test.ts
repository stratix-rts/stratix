/**
 * 文件职责：编排原语四件的单测（task_1797332795253_52 · v1.64）——
 *   `stratix_task_events` / `stratix_delivery_merge` / `stratix_release_deploy` / `stratix_escalate_report`。
 * 输入：隔离的 fake McpHost（taskResults / mergeDelivery / releaseDeploy / dataDir / defaultDriver）
 *   + 临时 dataDir（真实落盘断言审计与台账）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 git —— 合并 / 发版的**世界动作**由端口 fake 承担（它的回执形状就是契约）；
 *      工具层的职责（门禁证据判定、信封映射、审计落账、现场保留语义）逐条断言；
 *   2. 不在测试里另写「门禁过了没有」的规则 —— 判据只有工具里那一份（judgeGateEvidence）。
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  DELIVERY_MERGES_AUDIT_FILE_NAME,
  ESCALATIONS_AUDIT_FILE_NAME,
  ESCALATIONS_LEDGER_FILE_NAME,
  deliveryMergeTool,
  escalateReportTool,
  releaseDeployTool,
  taskEventsTool,
} from '../tools/orchestration';
import { McpToolError } from '../envelope';
import type { TaskResultEnvelope } from '../../../app/services/task-result';
import { createDeliveryMergeNode, DELIVERY_HEAD_TIP_DIVERGED_ERROR_CODE } from '../../service/delivery-merge-node';
import type { DeliveryMergeReceipt } from '../../service/delivery-merge-node';
import type { ReleaseDeployReceipt } from '../../service/release-deploy-node';
import type { McpHost } from '../types';

/** 组一份最小信封（只给工具层读的字段；其余缺省）。 */
function makeEnvelope(patch: Partial<TaskResultEnvelope> = {}): TaskResultEnvelope {
  return {
    taskId: 'task_1',
    status: 'completed',
    characterId: 'ch_kimi',
    instanceId: 'wsp_sandbox',
    driver: 'atlas-copilot',
    goalTitle: '把收尾三步走通',
    createdAt: 1000,
    startedAt: 1100,
    endedAt: 1200,
    timing: { durationMs: 100, completedAt: 1200 },
    workspace: {
      path: '/tmp/wsp/task_1',
      branch: 'autopilot/task_1',
      baseCommit: 'a'.repeat(40),
      headCommit: 'b'.repeat(40),
      wipCommit: null,
    },
    ...patch,
  } as TaskResultEnvelope;
}

/** 给信封挂一段「过了」的 G2 门禁证据（status=passed + verification 至少一条 exitCode=0）。 */
function withPassedG2(envelope: TaskResultEnvelope): TaskResultEnvelope {
  return {
    ...envelope,
    g2: {
      status: 'passed',
      failureCode: null,
      baseCommit: 'a'.repeat(40),
      headCommit: 'b'.repeat(40),
      changes: [],
      verification: [{ command: 'npm run typecheck', exitCode: 0, passed: true, failed: 0, skipped: 0, logPath: '/tmp/log' }],
      auditPath: '/tmp/g2-audit',
    },
  } as unknown as TaskResultEnvelope;
}

interface JsonlRow {
  [key: string]: unknown;
}

/**
 * task_events 的服务视图游标是**模块内进程态**（orchestration.ts 的 serviceViewCursors）——
 * 每个用例换一份新模块实例，互不串账（真实服务里它本来就活在进程内，测试隔离同理）。
 */
function loadFreshTaskEventsTool(): typeof taskEventsTool {
  let fresh: typeof taskEventsTool | undefined;
  jest.isolateModules(() => {
    fresh = require('../tools/orchestration').taskEventsTool as typeof taskEventsTool;
  });
  return fresh as typeof taskEventsTool;
}

function readJsonl(dataDir: string, fileName: string): JsonlRow[] {
  return readFileSync(path.join(dataDir, fileName), 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as JsonlRow);
}

/** 台账文件还没落盘时如实报「零行」（读不存在的文件 = 没有行，不是读失败）。 */
function readJsonlIfExists(dataDir: string, fileName: string): JsonlRow[] {
  return existsSync(path.join(dataDir, fileName)) ? readJsonl(dataDir, fileName) : [];
}

function makeHost(patch: Partial<McpHost> = {}): McpHost {
  return {
    getWorldState: () => ({
      units: [],
      missions: [],
      selection: { unitIds: [], previewUnitIds: [], revision: 0 },
      characters: [],
      notices: [],
      links: [],
      messages: [],
      tasks: [],
      activeInstanceId: 'wsp_sandbox',
    }),
    taskResults: {
      wait: async () => null,
      get: async () => null,
      list: async () => ({ tasks: [], nextCursor: null }),
    },
    dataDir: makeTempDir('stratix-orchestration-test-'),
    defaultDriver: 'atlas-copilot',
    ...patch,
  } as McpHost;
}

async function callData(
  tool: typeof taskEventsTool | typeof deliveryMergeTool | typeof releaseDeployTool | typeof escalateReportTool,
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
 * 此前 afterEach 删的是**不带随机后缀的字面前缀**（stratix-orchestration-test-），而 mkdtemp 建出来的是
 * `…-AbC123`；force:true 对不存在的路径静默成功 ⇒ 每跑一轮漏一棵（/tmp 实测积 7,260 棵，tmpfs inode 打满的
 * 元凶之一）。现在删的就是建出来的那棵。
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

describe('stratix_task_events（§2.63 · 只读清单）', () => {
  it('归并 done 与 failed 两视图、按结束时刻降序返回终态摘要', async () => {
    const taskEventsTool = loadFreshTaskEventsTool();
    const doneEnvelope = makeEnvelope({ taskId: 'task_done', status: 'completed', endedAt: 2000 });
    const failedEnvelope = makeEnvelope({
      taskId: 'task_fail',
      status: 'failed',
      failureCode: 'model_error',
      reason: '模型通道超时',
      endedAt: 3000,
    });
    const host = makeHost({
      taskResults: {
        wait: async () => null,
        get: async () => null,
        list: async (filter: { view?: string }) =>
          filter.view === 'done'
            ? { tasks: [doneEnvelope], nextCursor: null }
            : { tasks: [failedEnvelope], nextCursor: null },
      },
    });
    const data = await callData(taskEventsTool, host, {});
    expect(data.events).toEqual([
      expect.objectContaining({ task_id: 'task_fail', status: 'failed', failure_code: 'model_error', ended_at: 3000 }),
      expect.objectContaining({ task_id: 'task_done', status: 'completed', ended_at: 2000 }),
    ]);
    expect(data.read_scope).toEqual({ instance: 'wsp_sandbox', reachable: true });
  });

  it('task_ids 过滤：只留清单里的 id，顺序仍按结束时刻降序', async () => {
    const taskEventsTool = loadFreshTaskEventsTool();
    const host = makeHost({
      taskResults: {
        wait: async () => null,
        // taskIds 直读面（task_1798171189942_1）：过滤走单条读口 —— 夹具补上信封。
        get: async (taskId: string) =>
          taskId === 'task_a' ? makeEnvelope({ taskId: 'task_a', endedAt: 1000 }) : null,
        list: async (filter: { view?: string }) =>
          filter.view === 'done'
            ? {
              tasks: [makeEnvelope({ taskId: 'task_a', endedAt: 1000 }), makeEnvelope({ taskId: 'task_b', endedAt: 2000 })],
              nextCursor: null,
            }
            : { tasks: [], nextCursor: null },
      },
    });
    const data = await callData(taskEventsTool, host, { task_ids: ['task_a'] });
    expect((data.events as Record<string, unknown>[]).map((event) => event.task_id)).toEqual(['task_a']);
  });

  it('host 没挂任务结果读口 ⇒ internal_error（stdio 宿主如实报，不编空清单）', async () => {
    const host = makeHost({ taskResults: undefined });
    await expect(taskEventsTool.handler({}, host)).rejects.toMatchObject({
      code: 'internal_error',
    });
  });
});

describe('stratix_task_events taskIds 直读面（task_1798171189942_1 · R1 修复）', () => {
  /** 有终态信封的服务读口 fake（get 按 id 查表，list 恒空页 —— 直读面不该碰 list）。 */
  function makeDirectHost(envelopes: TaskResultEnvelope[]): { host: McpHost; listCalls: () => number } {
    let listCalls = 0;
    const byId = new Map(envelopes.map((envelope) => [envelope.taskId, envelope]));
    const host = makeHost({
      taskResults: {
        wait: async () => null,
        get: async (taskId: string) => byId.get(taskId) ?? null,
        list: async () => {
          listCalls += 1;
          return { tasks: [], nextCursor: null };
        },
      },
    });
    return { host, listCalls: () => listCalls };
  }

  it('① 有终态信封的 taskIds 直读返回非空，首条属于该任务且走 get 不走 list', async () => {
    const taskEventsTool = loadFreshTaskEventsTool();
    const envelope = makeEnvelope({ taskId: 'task_hit', status: 'completed', endedAt: 5000 });
    const { host, listCalls } = makeDirectHost([envelope]);
    const data = await callData(taskEventsTool, host, { task_ids: ['task_hit'] });
    const events = data.events as Record<string, unknown>[];
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual(expect.objectContaining({
      task_id: 'task_hit',
      status: 'completed',
      character_id: 'ch_kimi',
      ended_at: 5000,
    }));
    // 直读面：逐 id 调 get，不再全表扫描（list 零调用）。
    expect(listCalls()).toBe(0);
    expect(data.next_cursor).toBe(null);
  });

  it('② 扫描游标早已越过的任务直读仍命中（钉死缺陷机制：旧实现恒空）', async () => {
    const taskEventsTool = loadFreshTaskEventsTool();
    // 先跑一次无过滤扫描，把模块内 serviceViewCursors 推进（模拟编排器早前扫过）。
    const scanHost = makeHost({
      taskResults: {
        wait: async () => null,
        get: async () => null,
        list: async () => ({ tasks: [], nextCursor: null }),
      },
    });
    await callData(taskEventsTool, scanHost, {});
    // 之后指向「早已扫过」任务的 taskIds 查询 —— 旧实现在这条路上恒空。
    const envelope = makeEnvelope({ taskId: 'task_past', status: 'failed', failureCode: 'timeout', endedAt: 900 });
    const { host } = makeDirectHost([envelope]);
    const data = await callData(taskEventsTool, host, { task_ids: ['task_past'] });
    const events = data.events as Record<string, unknown>[];
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual(expect.objectContaining({ task_id: 'task_past', failure_code: 'timeout' }));
    expect(data.next_cursor).toBe(null);
  });

  it('③ 全都不在终态 ⇒ 空页 + next_cursor=null（不回扫、list 零调用）', async () => {
    const taskEventsTool = loadFreshTaskEventsTool();
    const { host, listCalls } = makeDirectHost([]);
    const data = await callData(taskEventsTool, host, { task_ids: ['task_absent'] });
    expect(data.events).toEqual([]);
    expect(data.next_cursor).toBe(null);
    expect(listCalls()).toBe(0);
  });

  it('④ 非终态信封（running）不进收尾面；cursor 与 task_ids 同给 ⇒ invalid_arguments', async () => {
    const taskEventsTool = loadFreshTaskEventsTool();
    const { host } = makeDirectHost([
      makeEnvelope({ taskId: 'task_running', status: 'running', endedAt: 7000 }),
    ]);
    const data = await callData(taskEventsTool, host, { task_ids: ['task_running'] });
    expect(data.events).toEqual([]);
    await expect(taskEventsTool.handler({ task_ids: ['task_x'], cursor: 'ab' }, host)).rejects.toMatchObject({
      code: 'invalid_arguments',
    });
  });

  it('⑤ debug=true 出 debug 键（直读/扫描两形）；缺省时整个键不存在（键集逐字不变）', async () => {
    const taskEventsTool = loadFreshTaskEventsTool();
    const envelope = makeEnvelope({ taskId: 'task_dbg', status: 'completed', endedAt: 100 });
    const { host } = makeDirectHost([envelope]);
    const withDebug = await callData(taskEventsTool, host, { task_ids: ['task_dbg'], debug: true });
    expect(withDebug.debug).toEqual({ mode: 'direct', wanted: ['task_dbg'], hit_count: 1 });
    // 缺省：键集与既有形状逐字一致（events / next_cursor / read_scope，无 debug）。
    const plain = await callData(taskEventsTool, host, { task_ids: ['task_dbg'] });
    expect(Object.keys(plain).sort()).toEqual(['events', 'next_cursor', 'read_scope']);
    // 扫描路 debug：带 scan_views（两视图活游标态）。
    const scanHost = makeHost({
      taskResults: {
        wait: async () => null,
        get: async () => null,
        list: async (filter: { view?: string }) =>
          filter.view === 'done'
            ? { tasks: [envelope], nextCursor: null }
            : { tasks: [], nextCursor: null },
      },
    });
    const scanDebug = await callData(taskEventsTool, scanHost, { debug: true });
    expect(scanDebug.debug).toEqual(expect.objectContaining({
      mode: 'scan',
      wanted: [],
      hit_count: 1,
    }));
    expect((scanDebug.debug as { scan_views?: unknown }).scan_views).toEqual([
      { view: 'done', live: false },
      { view: 'failed', live: false },
    ]);
  });

  it('⑥ task_ids 超过上限 ⇒ invalid_arguments（直读面不无界放大）', async () => {
    const taskEventsTool = loadFreshTaskEventsTool();
    const { host } = makeDirectHost([]);
    const tooMany = Array.from({ length: 101 }, (_, index) => `task_${index}`);
    await expect(taskEventsTool.handler({ task_ids: tooMany }, host)).rejects.toMatchObject({
      code: 'invalid_arguments',
    });
  });
});

describe('stratix_delivery_merge（§2.64 · 并回动作口）', () => {
  it('门禁证据齐 + 端口回 merged ⇒ 真合并，回执带 merge_commit，审计落一行 outcome=merged', async () => {
    const receipts: DeliveryMergeReceipt[] = [
      {
        outcome: 'merged',
        mergeCommit: 'c'.repeat(40),
        branch: 'autopilot/task_1',
        baseCommit: 'a'.repeat(40),
        detail: null,
        scene: null,
      },
    ];
    const host = makeHost({
      taskResults: {
        wait: async () => null,
        get: async () => withPassedG2(makeEnvelope()),
        list: async () => ({ tasks: [], nextCursor: null }),
      },
      mergeDelivery: async () => receipts.shift() as DeliveryMergeReceipt,
    });
    const data = await callData(deliveryMergeTool, host, { task_id: 'task_1' });
    expect(data).toEqual(expect.objectContaining({
      task_id: 'task_1',
      status: 'merged',
      branch: 'autopilot/task_1',
      merge_commit: 'c'.repeat(40),
      audit_file: DELIVERY_MERGES_AUDIT_FILE_NAME,
    }));
    const audit = readJsonl(host.dataDir as string, DELIVERY_MERGES_AUDIT_FILE_NAME);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toEqual(expect.objectContaining({
      kind: 'delivery_merge',
      taskId: 'task_1',
      branch: 'autopilot/task_1',
      mergeCommit: 'c'.repeat(40),
      outcome: 'merged',
    }));
  });

  it('信封 workspace.headCommit 透传给合并端口（判定只在落盘侧一份，工具层不复制判定）', async () => {
    const seen: Array<{ branch: string; baseCommit: string; headCommit?: string | null }> = [];
    const host = makeHost({
      taskResults: {
        wait: async () => null,
        get: async () => withPassedG2(makeEnvelope()),
        list: async () => ({ tasks: [], nextCursor: null }),
      },
      mergeDelivery: async (input) => {
        seen.push({ branch: input.branch, baseCommit: input.baseCommit, headCommit: input.headCommit });
        return {
          outcome: 'already_merged',
          mergeCommit: null,
          branch: input.branch,
          baseCommit: input.baseCommit,
          detail: '交付头树与当前 HEAD 树一致（同树，已并回）',
          scene: null,
        };
      },
    });
    const data = await callData(deliveryMergeTool, host, { task_id: 'task_1' });
    expect(seen).toEqual([{
      branch: 'autopilot/task_1',
      baseCommit: 'a'.repeat(40),
      headCommit: 'b'.repeat(40),
    }]);
    expect(data).toEqual(expect.objectContaining({ status: 'already_merged', merge_commit: null }));
    // 同树幂等也要进账本：outcome=already_merged（账本里不出现 merged）。
    const audit = readJsonl(host.dataDir as string, DELIVERY_MERGES_AUDIT_FILE_NAME);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toEqual(expect.objectContaining({ outcome: 'already_merged', mergeCommit: null }));
  });

  it('落盘侧回 failed（detached 守卫）⇒ illegal_transition，账本记 outcome=failed（不再出现 merged 行）', async () => {
    const host = makeHost({
      taskResults: {
        wait: async () => null,
        get: async () => withPassedG2(makeEnvelope()),
        list: async () => ({ tasks: [], nextCursor: null }),
      },
      mergeDelivery: async (input) => ({
        outcome: 'failed',
        mergeCommit: null,
        branch: input.branch,
        baseCommit: input.baseCommit,
        detail: 'HEAD 不在分支上（detached at 855ffa74），现场不清洗',
        scene: '/tmp/scene/detached',
      }),
    });
    await expect(deliveryMergeTool.handler({ task_id: 'task_1' }, host)).rejects.toMatchObject({
      code: 'illegal_transition',
      retryable: false,
      details: expect.objectContaining({ task_id: 'task_1', scene: '/tmp/scene/detached' }),
    });
    const audit = readJsonl(host.dataDir as string, DELIVERY_MERGES_AUDIT_FILE_NAME);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toEqual(expect.objectContaining({ outcome: 'failed', mergeCommit: null }));
    // 「merged 但无引用指向」的组合从此不出现：账本里既没有 merged 行，也没有 mergeCommit。
    expect(audit.some((row) => row.outcome === 'merged')).toBe(false);
  });

  it('G2 证据不足（g2.status=failed）⇒ illegal_transition 拒收，零 git 动作、零审计', async () => {
    let mergeCalls = 0;
    const host = makeHost({
      taskResults: {
        wait: async () => null,
        get: async () =>
          ({
            ...makeEnvelope(),
            g2: {
              status: 'failed',
              failureCode: 'verification_failed',
              baseCommit: 'a'.repeat(40),
              headCommit: 'b'.repeat(40),
              changes: [],
              verification: [{ command: 'npm test', exitCode: 1, passed: false, failed: 1, skipped: 0, logPath: '/tmp/log' }],
              auditPath: '/tmp/g2-audit',
            },
          }) as unknown as TaskResultEnvelope,
        list: async () => ({ tasks: [], nextCursor: null }),
      },
      mergeDelivery: async () => {
        mergeCalls += 1;
        throw new Error('不该动手');
      },
    });
    await expect(deliveryMergeTool.handler({ task_id: 'task_1' }, host)).rejects.toMatchObject({
      code: 'illegal_transition',
    });
    expect(mergeCalls).toBe(0);
    // 零审计：拒收路径连审计文件都不落（没动手就没账）。
    expect(existsSync(path.join(host.dataDir as string, DELIVERY_MERGES_AUDIT_FILE_NAME))).toBe(false);
  });

  it('合并失败（端口回 failed + scene）⇒ illegal_transition 且 details 带现场，审计记 outcome=failed（现场保留语义）', async () => {
    const host = makeHost({
      taskResults: {
        wait: async () => null,
        get: async () => withPassedG2(makeEnvelope()),
        list: async () => ({ tasks: [], nextCursor: null }),
      },
      mergeDelivery: async (): Promise<DeliveryMergeReceipt> => ({
        outcome: 'failed',
        mergeCommit: null,
        branch: 'autopilot/task_1',
        baseCommit: 'a'.repeat(40),
        detail: 'conflict in src/foo.ts',
        scene: '/tmp/scene/task_1',
      }),
    });
    await expect(deliveryMergeTool.handler({ task_id: 'task_1' }, host)).rejects.toMatchObject({
      code: 'illegal_transition',
      retryable: false,
      details: expect.objectContaining({ task_id: 'task_1', branch: 'autopilot/task_1', scene: '/tmp/scene/task_1' }),
    });
    const audit = readJsonl(host.dataDir as string, DELIVERY_MERGES_AUDIT_FILE_NAME);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toEqual(expect.objectContaining({ outcome: 'failed', mergeCommit: null }));
  });

  it('任务不在当前副本作用域 ⇒ task_not_found；还没跑完 ⇒ illegal_transition（先查归属再查相位）', async () => {
    const host = makeHost({
      taskResults: {
        wait: async () => null,
        get: async () => makeEnvelope({ instanceId: 'wsp_elsewhere' }),
        list: async () => ({ tasks: [], nextCursor: null }),
      },
      mergeDelivery: async () => {
        throw new Error('不该动手');
      },
    });
    await expect(deliveryMergeTool.handler({ task_id: 'task_1' }, host)).rejects.toMatchObject({
      code: 'task_not_found',
    });
    const scopedHost = makeHost({
      taskResults: {
        wait: async () => null,
        get: async () => makeEnvelope({ status: 'running' }),
        list: async () => ({ tasks: [], nextCursor: null }),
      },
      mergeDelivery: async () => {
        throw new Error('不该动手');
      },
    });
    await expect(deliveryMergeTool.handler({ task_id: 'task_1' }, scopedHost)).rejects.toMatchObject({
      code: 'illegal_transition',
    });
  });

  it('host 没挂合并端口 ⇒ internal_error（hint 指向 HTTP /mcp 端点）', async () => {
    const host = makeHost({
      taskResults: {
        wait: async () => null,
        get: async () => withPassedG2(makeEnvelope()),
        list: async () => ({ tasks: [], nextCursor: null }),
      },
      mergeDelivery: undefined,
    });
    let caught: unknown = null;
    try {
      await deliveryMergeTool.handler({ task_id: 'task_1' }, host);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(McpToolError);
    expect((caught as McpToolError).code).toBe('internal_error');
    expect((caught as McpToolError).hint).toContain('/mcp');
  });
});

describe('stratix_release_deploy（§2.65 · 发版动作口）', () => {
  it('端口回 deployed + commit 核对上 ⇒ 回执带 observed_commit，审计落一行 outcome=deployed', async () => {
    const host = makeHost({
      releaseDeploy: async (): Promise<ReleaseDeployReceipt> => ({
        outcome: 'deployed',
        restarted: true,
        observedCommit: 'd'.repeat(40),
        commitMatched: true,
        elapsedMs: 2100,
        detail: null,
      }),
    });
    const data = await callData(releaseDeployTool, host, { expected_commit: 'd'.repeat(40) });
    expect(data).toEqual(expect.objectContaining({
      status: 'deployed',
      restarted: true,
      observed_commit: 'd'.repeat(40),
      commit_matched: true,
      audit_file: 'release-deploys-audit.jsonl',
    }));
    const audit = readJsonl(host.dataDir as string, 'release-deploys-audit.jsonl');
    expect(audit).toHaveLength(1);
    expect(audit[0]).toEqual(expect.objectContaining({
      kind: 'release_deploy',
      expectedCommit: 'd'.repeat(40),
      observedCommit: 'd'.repeat(40),
      restarted: true,
      outcome: 'deployed',
    }));
  });

  it('端口回 verify_only（实例本来就健康）⇒ 幂等回执，审计 outcome=verify_only', async () => {
    const host = makeHost({
      releaseDeploy: async (): Promise<ReleaseDeployReceipt> => ({
        outcome: 'verify_only',
        restarted: false,
        observedCommit: 'e'.repeat(40),
        commitMatched: null,
        elapsedMs: 12,
        detail: null,
      }),
    });
    const data = await callData(releaseDeployTool, host, {});
    expect(data).toEqual(expect.objectContaining({ status: 'verify_only', restarted: false }));
    expect(readJsonl(host.dataDir as string, 'release-deploys-audit.jsonl')[0]).toEqual(
      expect.objectContaining({ outcome: 'verify_only', restarted: false }),
    );
  });

  it('核对失败（端口回 failed）⇒ internal_error + retryable=false，details 带现场；instance 不归本端点 ⇒ illegal_transition', async () => {
    const host = makeHost({
      releaseDeploy: async (): Promise<ReleaseDeployReceipt> => ({
        outcome: 'failed',
        restarted: true,
        observedCommit: null,
        commitMatched: null,
        elapsedMs: 10000,
        detail: 'health 不可达',
      }),
    });
    await expect(releaseDeployTool.handler({ expected_commit: 'f'.repeat(40) }, host)).rejects.toMatchObject({
      code: 'internal_error',
      retryable: false,
      details: expect.objectContaining({ restarted: true, observed_commit: null, expected_commit: 'f'.repeat(40) }),
    });
    const scopedHost = makeHost({
      getWorldState: () => ({
        units: [],
        missions: [],
        selection: { unitIds: [], previewUnitIds: [], revision: 0 },
        characters: [],
        notices: [],
        links: [],
        messages: [],
        tasks: [],
        activeInstanceId: 'wsp_sandbox',
      }),
    });
    await expect(releaseDeployTool.handler({ instance: 'wsp_elsewhere' }, scopedHost)).rejects.toMatchObject({
      code: 'illegal_transition',
    });
  });

  it('host 没挂发版端口 ⇒ internal_error（stdio 宿主如实报）', async () => {
    const host = makeHost({ releaseDeploy: undefined });
    await expect(releaseDeployTool.handler({}, host)).rejects.toMatchObject({ code: 'internal_error' });
  });
});

describe('stratix_escalate_report（§2.66 · 升级上报）', () => {
  it('level=human ⇒ 台账 + 审计 + 落点文件三落，回执带 delivered_to', async () => {
    const host = makeHost();
    const data = await callData(escalateReportTool, host, {
      event: 'verification_loop_failed',
      level: 'human',
      task_id: 'task_1',
      context: '门禁连续三轮不过',
    });
    expect(data).toEqual(expect.objectContaining({
      status: 'delivered',
      level: 'human',
      event: 'verification_loop_failed',
      escalation_file: ESCALATIONS_LEDGER_FILE_NAME,
      audit_file: ESCALATIONS_AUDIT_FILE_NAME,
    }));
    const ledger = readJsonl(host.dataDir as string, ESCALATIONS_LEDGER_FILE_NAME);
    const audit = readJsonl(host.dataDir as string, ESCALATIONS_AUDIT_FILE_NAME);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toEqual(expect.objectContaining({
      kind: 'escalation',
      level: 'human',
      event: 'verification_loop_failed',
      task_id: 'task_1',
      context: '门禁连续三轮不过',
      by: 'atlas-copilot',
    }));
    expect(String(ledger[0].delivered_to)).toContain('escalations/human/');
    expect(audit).toHaveLength(1);
    expect(audit[0]).toEqual(expect.objectContaining({ kind: 'escalation_audit', outcome: 'delivered' }));
    // 落点文件：台账行同形状，落在 escalations/human/ 下。
    const deliveredTo = String(ledger[0].delivered_to);
    const landing = readJsonl(host.dataDir as string, deliveredTo);
    expect(landing).toHaveLength(1);
    expect(landing[0]).toEqual(expect.objectContaining({ kind: 'escalation', event: 'verification_loop_failed' }));
  });

  it('level=copilot ⇒ 只记台账与审计，无落点文件（delivered_to=null）', async () => {
    const host = makeHost();
    const data = await callData(escalateReportTool, host, { event: 'dependency_deadlock', level: 'copilot' });
    expect(data).toEqual(expect.objectContaining({ status: 'delivered', level: 'copilot', delivered_to: null }));
    expect(readJsonl(host.dataDir as string, ESCALATIONS_LEDGER_FILE_NAME)).toHaveLength(1);
    expect(readJsonl(host.dataDir as string, ESCALATIONS_AUDIT_FILE_NAME)).toHaveLength(1);
  });

  it('审计写不上 ⇒ internal_error 且台账回退（历史行不受影响 —— 投递没落账就不算投出去）', async () => {
    const host = makeHost();
    // 先落一行历史台账（模拟既有投递）。
    writeFileSync(
      path.join(host.dataDir as string, ESCALATIONS_LEDGER_FILE_NAME),
      `${JSON.stringify({ kind: 'escalation', at: 1, level: 'copilot', event: 'old', task_id: null, context: null, by: 'x' })}\n`,
      'utf8',
    );
    // 把 audit 文件顶成目录 ⇒ appendAuditLine 必败（EISDIR）。
    const auditPath = path.join(host.dataDir as string, ESCALATIONS_AUDIT_FILE_NAME);
    rmSync(auditPath, { force: true });
    mkdirSync(path.dirname(auditPath), { recursive: true });
    mkdirSync(auditPath);
    await expect(escalateReportTool.handler({ event: 'fresh', level: 'human' }, host)).rejects.toMatchObject({
      code: 'internal_error',
    });
    // 账本回退：历史行还在，新行没进。
    const ledger = readJsonl(host.dataDir as string, ESCALATIONS_LEDGER_FILE_NAME);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toEqual(expect.objectContaining({ event: 'old' }));
  });

  it('台账首写失败 ⇒ internal_error（结构化信封，不是裸 Error）', async () => {
    const host = makeHost({ dataDir: path.join(tmpdir(), 'stratix-orchestration-missing-', 'no-such-dir') });
    await expect(escalateReportTool.handler({ event: 'x', level: 'human' }, host)).rejects.toMatchObject({
      code: 'internal_error',
    });
  });

  it('level 非法 ⇒ invalid_arguments', async () => {
    const host = makeHost();
    await expect(
      escalateReportTool.handler({ event: 'x', level: 'boss' }, host),
    ).rejects.toMatchObject({ code: 'invalid_arguments' });
  });
});

/**
 * 交付**登记头 ↔ 分支 tip 一致性闸**的工具层套件（@since task_1798616313701_50）——
 *   dry_run 预检与真合并**两个入口同尺**，且真拒绝**零副作用**。
 *
 * 钉住四件事：
 *   1. **dry_run 报红**：mergeable=false、checks 里 head_tip_consistency 打红、head_tip 段带
 *      两个完整 sha / 独有提交数 / 改动文件清单（实证 task_1798598851410_1 的形状）；
 *   2. **真合并在动手前拒绝**：illegal_transition + details.error_code=delivery_head_tip_diverged，
 *      带同一组事实与重新登记的修复指引；
 *   3. **零副作用**：拒绝发生在任何 merge / 台账写入 / 任务·编组状态变化之前 ——
 *      合并端口**零调用**、合并台账**零行**、分支 HEAD / 引用 / 工作树一律不变；
 *   4. **两入口同尺**：dry_run 的 head_tip 事实与真合并拒绝时的 details 逐字一致
 *      （同一个探针 ⇒ 同一个 verdict）。
 *
 * 夹具纪律：不打桩 git —— 判据真跑一遍（临时 git 仓 + 真实的落盘侧 node）；临时仓用完即删。
 */
describe('stratix_delivery_merge · 登记头 ↔ 分支 tip 一致性闸（@since task_1798616313701_50）', () => {
  const BRANCH = 'stratix/task_head_tip';
  /** 已并回形态（R2）用的交付分支 —— 与上面的分叉形态分开，避免两套夹具互相污染。 */
  const MERGED_BRANCH = 'stratix/task_head_tip_merged';

  interface HeadTipFixture {
    readonly dir: string;
    /** master 的提交（基线）。 */
    readonly base: string;
    /** 登记头（worker 登记的那份，停在 WIP）。 */
    readonly registeredHead: string;
    /** 分支 tip（worker 后续补的正式交付）。 */
    readonly tip: string;
  }

  function git(cwd: string, args: readonly string[]): string {
    return execFileSync('git', [...args], { cwd, encoding: 'utf8' }).trim();
  }

  /**
   * 分叉形状的临时仓（复刻实证 task_1798598851410_1）：
   *   master（A）→ 交付分支（W 登记头 · wip.txt / T tip 独有 · report.md）
   * 全程 plumbing（临时索引 + commit-tree + update-ref）—— 测试自身不 checkout / reset / stash。
   */
  function makeHeadTipFixture(): HeadTipFixture {
    const dir = mkdtempSync(path.join(tmpdir(), 'stratix-orchestration-headtip-'));
    CREATED_TMP_DIRS.push(dir);
    git(dir, ['init', '-q', '-b', 'master']);
    git(dir, ['config', 'user.email', 'stratix@example.invalid']);
    git(dir, ['config', 'user.name', 'Stratix Test']);
    writeFileSync(path.join(dir, 'README.md'), 'base\n', 'utf8');
    git(dir, ['add', 'README.md']);
    git(dir, ['commit', '-q', '-m', 'base']);
    const base = git(dir, ['rev-parse', 'HEAD']);
    const index = path.join(dir, '.git', 'headtip-index');
    const withIndex = (args: readonly string[]): string =>
      execFileSync('git', [...args], {
        cwd: dir,
        encoding: 'utf8',
        env: { ...process.env, GIT_INDEX_FILE: index },
      }).trim();
    const commitOn = (parent: string, file: string, content: string, message: string): string => {
      const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], {
        cwd: dir,
        encoding: 'utf8',
        input: content,
      }).trim();
      withIndex(['read-tree', parent]);
      withIndex(['update-index', '--add', '--cacheinfo', '100644', blob, file]);
      const tree = withIndex(['write-tree']);
      return execFileSync('git', ['commit-tree', tree, '-p', parent, '-m', message], {
        cwd: dir,
        encoding: 'utf8',
      }).trim();
    };
    const registeredHead = commitOn(base, 'wip.txt', 'wip\n', 'W wip');
    const tip = commitOn(registeredHead, 'report.md', 'report\n', 'T final report');
    git(dir, ['update-ref', `refs/heads/${BRANCH}`, tip]);
    rmSync(index, { force: true });
    return { dir, base, registeredHead, tip };
  }

  /** 装配一份「登记头停在 WIP」的 completed 主路信封（G2 全绿 ⇒ 只被一致性闸拦）。 */
  function divergedEnvelope(fx: HeadTipFixture): TaskResultEnvelope {
    return withPassedG2(makeEnvelope({
      taskId: 'task_head_tip',
      workspace: {
        path: '/tmp/wsp/task_head_tip',
        branch: BRANCH,
        baseCommit: fx.base,
        headCommit: fx.registeredHead,
        wipCommit: null,
      },
    } as Partial<TaskResultEnvelope>));
  }

  function makeHeadTipHost(fx: HeadTipFixture): { host: McpHost; mergeCalls: jest.Mock } {
    const node = createDeliveryMergeNode({ cwd: fx.dir, timeoutMs: 15_000 });
    const mergeCalls = jest.fn(async (input: { branch: string; baseCommit: string; headCommit?: string | null }) =>
      node.merge({
        branch: input.branch,
        baseCommit: input.baseCommit,
        headCommit: input.headCommit ?? null,
      }));
    const host = makeHost({
      taskResults: {
        wait: async () => null,
        get: async () => divergedEnvelope(fx),
        list: async () => ({ tasks: [], nextCursor: null }),
      },
      // 真实落盘侧探针（组合根的生产接线就是这个形状）—— 判据真跑，不打桩 git。
      deliveryHeadTip: (input) => node.checkHeadTip(input),
      mergeDelivery: mergeCalls as unknown as McpHost['mergeDelivery'],
    });
    return { host, mergeCalls };
  }

  it('① dry_run：分叉 ⇒ mergeable=false，head_tip 段带两个完整 sha / 独有提交数 / 改动文件清单', async () => {
    const fx = makeHeadTipFixture();
    const { host, mergeCalls } = makeHeadTipHost(fx);

    const data = await callData(deliveryMergeTool, host, { task_id: 'task_head_tip', dry_run: true });

    expect(data.mergeable).toBe(false);
    expect(data.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ check: 'head_tip_consistency', ok: false }),
    ]));
    expect(data.head_tip).toEqual(expect.objectContaining({
      status: 'diverged',
      registered_head: fx.registeredHead,
      branch_tip: fx.tip,
      unique_commit_count: 1,
      changed_files: ['report.md'],
      blocking: true,
    }));
    // 检查详情逐字带两个完整 sha 与重新登记的修复指引。
    const why = String((data.head_tip as { why: string }).why);
    expect(why).toContain(fx.registeredHead);
    expect(why).toContain(fx.tip);
    expect(why).toContain('report.md');
    // dry_run 零 git 动作、零台账行。
    expect(mergeCalls).not.toHaveBeenCalled();
    expect(readJsonlIfExists(host.dataDir as string, DELIVERY_MERGES_AUDIT_FILE_NAME)).toHaveLength(0);
    expect(git(fx.dir, ['rev-parse', 'HEAD'])).toBe(fx.base);
  });

  it('② 真合并：分叉 ⇒ 动手前拒绝（illegal_transition + error_code + 修复指引），零 git 副作用、零台账行', async () => {
    const fx = makeHeadTipFixture();
    const { host, mergeCalls } = makeHeadTipHost(fx);

    let caught: unknown = null;
    try {
      await deliveryMergeTool.handler({ task_id: 'task_head_tip' }, host);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(McpToolError);
    const error = caught as McpToolError;
    expect(error.code).toBe('illegal_transition');
    expect(error.details).toEqual(expect.objectContaining({
      error_code: DELIVERY_HEAD_TIP_DIVERGED_ERROR_CODE,
      registered_head: fx.registeredHead,
      branch_tip: fx.tip,
      unique_commit_count: 1,
      changed_files: ['report.md'],
    }));
    expect(String(error.message)).toContain(fx.registeredHead);
    expect(String(error.message)).toContain(fx.tip);
    expect(String(error.hint)).toContain('登记');

    // 零副作用：合并端口零调用（没有任何 merge 动作）、台账零行、
    // 分支 HEAD / 引用 / 工作树一律不变。
    expect(mergeCalls).not.toHaveBeenCalled();
    expect(readJsonlIfExists(host.dataDir as string, DELIVERY_MERGES_AUDIT_FILE_NAME)).toHaveLength(0);
    expect(git(fx.dir, ['rev-parse', 'HEAD'])).toBe(fx.base);
    expect(git(fx.dir, ['rev-parse', `refs/heads/${BRANCH}`])).toBe(fx.tip);
    expect(git(fx.dir, ['status', '--porcelain'])).toBe('');
    expect(git(fx.dir, ['stash', 'list'])).toBe('');
  });

  it('③ 两个入口同尺：dry_run 报的分叉事实 == 真合并拒绝时的事实（同一个 verdict）', async () => {
    const fx = makeHeadTipFixture();
    const { host } = makeHeadTipHost(fx);

    const dry = await callData(deliveryMergeTool, host, { task_id: 'task_head_tip', dry_run: true });
    let caught: unknown = null;
    try {
      await deliveryMergeTool.handler({ task_id: 'task_head_tip' }, host);
    } catch (error) {
      caught = error;
    }
    const details = (caught as McpToolError).details as Record<string, unknown>;
    const headTip = dry.head_tip as Record<string, unknown>;
    expect(details.registered_head).toBe(headTip.registered_head);
    expect(details.branch_tip).toBe(headTip.branch_tip);
    expect(details.unique_commit_count).toBe(headTip.unique_commit_count);
    expect(details.changed_files).toEqual(headTip.changed_files);
    expect(details.error_code).toBe(DELIVERY_HEAD_TIP_DIVERGED_ERROR_CODE);
  });

  it('④ 反向钉：登记头 == tip ⇒ 不阻断（既有形态不变），真合并照旧并回', async () => {
    const fx = makeHeadTipFixture();
    const node = createDeliveryMergeNode({ cwd: fx.dir, timeoutMs: 15_000 });
    const envelope = withPassedG2(makeEnvelope({
      taskId: 'task_head_tip_ok',
      workspace: {
        path: '/tmp/wsp/task_head_tip_ok',
        branch: BRANCH,
        baseCommit: fx.base,
        headCommit: fx.tip,
        wipCommit: null,
      },
    } as Partial<TaskResultEnvelope>));
    const host = makeHost({
      taskResults: {
        wait: async () => null,
        get: async () => envelope,
        list: async () => ({ tasks: [], nextCursor: null }),
      },
      deliveryHeadTip: (input) => node.checkHeadTip(input),
      mergeDelivery: async (input: { branch: string; baseCommit: string; headCommit?: string | null }) =>
        node.merge({
          branch: input.branch,
          baseCommit: input.baseCommit,
          headCommit: input.headCommit ?? null,
        }),
    });

    const dry = await callData(deliveryMergeTool, host, { task_id: 'task_head_tip_ok', dry_run: true });
    expect(dry.mergeable).toBe(true);
    expect(dry.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ check: 'head_tip_consistency', ok: true }),
    ]));

    const data = await callData(deliveryMergeTool, host, { task_id: 'task_head_tip_ok' });
    expect(data.status).toBe('merged');
  });

  /**
   * 已并回形态的临时仓（@since task_1798618741865_69 · R2 · 父会话真仓复现的现场）：
   *   master（A）→ 交付分支（W 登记头 · wip.txt / T tip · report.md），
   *   master **no-ff 并回 T** 之后主线**又前进一个独立提交**（next.txt）。
   *   ⇒ tip 是并回落点 HEAD 的祖先，却**不是**原始分叉点 A 的祖先 —— R1 口径的「已并回」豁免
   *     永远判不出来 ⇒ 已并回的交付被误判成「分叉未并回」而阻断。
   */
  function makeMergedHeadTipFixture(): HeadTipFixture & { readonly head: string } {
    const dir = mkdtempSync(path.join(tmpdir(), 'stratix-orchestration-headtip-merged-'));
    CREATED_TMP_DIRS.push(dir);
    git(dir, ['init', '-q', '-b', 'master']);
    git(dir, ['config', 'user.email', 'stratix@example.invalid']);
    git(dir, ['config', 'user.name', 'Stratix Test']);
    writeFileSync(path.join(dir, 'README.md'), 'base\n', 'utf8');
    git(dir, ['add', 'README.md']);
    git(dir, ['commit', '-q', '-m', 'base']);
    const base = git(dir, ['rev-parse', 'HEAD']);
    git(dir, ['checkout', '-q', '-b', MERGED_BRANCH]);
    writeFileSync(path.join(dir, 'wip.txt'), 'wip\n', 'utf8');
    git(dir, ['add', 'wip.txt']);
    git(dir, ['commit', '-q', '-m', 'W wip']);
    const registeredHead = git(dir, ['rev-parse', 'HEAD']);
    writeFileSync(path.join(dir, 'report.md'), 'report\n', 'utf8');
    git(dir, ['add', 'report.md']);
    git(dir, ['commit', '-q', '-m', 'T final report']);
    const tip = git(dir, ['rev-parse', 'HEAD']);
    git(dir, ['checkout', '-q', 'master']);
    git(dir, ['merge', '--no-ff', '--no-edit', MERGED_BRANCH]);
    writeFileSync(path.join(dir, 'next.txt'), 'next\n', 'utf8');
    git(dir, ['add', 'next.txt']);
    git(dir, ['commit', '-q', '-m', 'master advances']);
    const head = git(dir, ['rev-parse', 'HEAD']);
    return { dir, base, registeredHead, tip, head };
  }

  it('⑤ 已并回形态（R2）：tip 已并回主线且主线又前进 ⇒ dry_run **不拒**（mergeable=true / head_tip_consistency ok=true / blocking=false），真合并走既有幂等路回 already_merged（零副作用）', async () => {
    const fx = makeMergedHeadTipFixture();
    const node = createDeliveryMergeNode({ cwd: fx.dir, timeoutMs: 15_000 });
    const envelope = withPassedG2(makeEnvelope({
      taskId: 'task_head_tip_merged',
      workspace: {
        path: '/tmp/wsp/task_head_tip_merged',
        branch: MERGED_BRANCH,
        baseCommit: fx.base,
        headCommit: fx.registeredHead,
        wipCommit: null,
      },
    } as Partial<TaskResultEnvelope>));
    const mergeCalls = jest.fn(async (input: { branch: string; baseCommit: string; headCommit?: string | null }) =>
      node.merge({
        branch: input.branch,
        baseCommit: input.baseCommit,
        headCommit: input.headCommit ?? null,
      }));
    const host = makeHost({
      taskResults: {
        wait: async () => null,
        get: async () => envelope,
        list: async () => ({ tasks: [], nextCursor: null }),
      },
      // 真实落盘侧探针（组合根的生产接线就是这个形状）—— 判据真跑，不打桩 git。
      deliveryHeadTip: (input) => node.checkHeadTip(input),
      mergeDelivery: mergeCalls as unknown as McpHost['mergeDelivery'],
    });

    // dry_run：**不拒** —— 分叉事实照旧如实透出（父会话看得见登记头与 tip 不一致），但不阻断。
    const dry = await callData(deliveryMergeTool, host, { task_id: 'task_head_tip_merged', dry_run: true });
    expect(dry.mergeable).toBe(true);
    expect(dry.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ check: 'head_tip_consistency', ok: true }),
    ]));
    expect(dry.head_tip).toEqual(expect.objectContaining({
      status: 'diverged',
      registered_head: fx.registeredHead,
      branch_tip: fx.tip,
      blocking: false,
    }));
    // dry_run 零 git 动作、零台账行。
    expect(mergeCalls).not.toHaveBeenCalled();
    expect(readJsonlIfExists(host.dataDir as string, DELIVERY_MERGES_AUDIT_FILE_NAME)).toHaveLength(0);

    // 真合并：已并回 ⇒ 走既有幂等路（already_merged），不是 merged、也不是失败。
    const commitsBefore = Number(git(fx.dir, ['rev-list', '--all', '--count']));
    const refsBefore = git(fx.dir, ['for-each-ref', '--format=%(refname) %(objectname)']);
    const data = await callData(deliveryMergeTool, host, { task_id: 'task_head_tip_merged' });
    expect(data.status).toBe('already_merged');
    // 零副作用：HEAD / 引用 / 全仓提交数 / 工作树一律不变。
    expect(git(fx.dir, ['rev-parse', 'HEAD'])).toBe(fx.head);
    expect(git(fx.dir, ['for-each-ref', '--format=%(refname) %(objectname)'])).toBe(refsBefore);
    expect(Number(git(fx.dir, ['rev-list', '--all', '--count']))).toBe(commitsBefore);
    expect(git(fx.dir, ['status', '--porcelain'])).toBe('');
    expect(git(fx.dir, ['stash', 'list'])).toBe('');
  });
});
