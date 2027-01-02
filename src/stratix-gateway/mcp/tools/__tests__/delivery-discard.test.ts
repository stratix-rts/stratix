/**
 * 文件职责：**交付废弃标记口**（task_1797304699299_13）的回归 ——
 *   受控标记（stratix_task_discard_delivery）与它的读口 / 账本 / 审计：
 *   - 归属闸：当前端点不是活跃 driver ⇒ driver_not_active，且**一个文件都不落**；
 *   - 任务不存在 ⇒ task_not_found；没跑完 / 已并回 ⇒ illegal_transition（没有可废弃的东西）；
 *   - 标记成功 ⇒ 账本落盘 + 审计一行（who / when / task_id / reason）；
 *   - 重复标记 ⇒ 幂等回执（already_discarded / changed=false），历史标记不改，审计另记一行；
 *   - 读口（stratix_unmerged_deliveries）只收未废弃条（mission_1797525504779_18：废弃是第一类
 *     排除事实 —— 已废弃的整条不出现，排除数如实报），废弃的事实留在账本与审计里；
 *   - 账本有界（超上限淘汰最旧的），审计滚动有界。
 * 输入：真 core store（世界态）+ 真任务结果读口替身 + 真落盘目录（临时目录）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩落盘 —— 「写了什么、写了没写、写了能不能回退」只有真文件验得住；
 *   2. 不断言"没抛" —— 每类失败都要断言错误码；
 *   3. 不动既有测试 —— 本文件只管本单新增的面。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { createTaskDriverService } from '../../../../app/services/task-driver';
import type { TaskResultEnvelope, TaskResultService } from '../../../../app/services/task-result';
import { createStore, type CoreStore } from '../../../../core/store';
import { DEFAULT_INSTANCE_ID } from '../../../../core/types';
import { createCoreMcpHost } from '../../context';
import { McpToolError } from '../../envelope';
import { buildToolRegistry } from '../../registry';
import type { McpHost } from '../../types';
import {
  DELIVERY_DISCARD_AUDIT_FILE_NAME,
  DELIVERY_DISCARDS_FILE_NAME,
  MAX_DELIVERY_DISCARDS,
  deliveryDiscardTool,
  unmergedDeliveriesTool,
} from '../governance';
import { DELIVERY_MERGES_AUDIT_FILE_NAME } from '../orchestration';

const INSTANCE = 'project-a';
const ACTIVE_DRIVER = 'xunji';
const OTHER_DRIVER = 'someone-else';
const REASON = '探针单，结论作废';

interface DiscardData {
  readonly task_id: string;
  readonly status: 'discarded' | 'already_discarded';
  readonly changed: boolean;
  readonly verdict: 'unmerged' | 'unknown';
  readonly discard_scope?: 'stranded_untracked';
  readonly stranded_untracked?: readonly string[];
  readonly head_verdict?: 'merged';
  readonly detail?: string;
  readonly reason: string;
  readonly by: string;
  readonly at: number;
  readonly ledger_file: string;
  readonly audit_file: string;
  readonly poll: { readonly tool: string; readonly args: Record<string, unknown> };
}

/** 工具注册表（走 schema 门 —— 与生产同一道包装）。 */
const registry = buildToolRegistry([deliveryDiscardTool]);

function envelope(id: string, patch: Partial<TaskResultEnvelope> = {}): TaskResultEnvelope {
  return {
    taskId: id,
    characterId: 'ch_a',
    instanceId: INSTANCE,
    driver: ACTIVE_DRIVER,
    status: 'completed',
    failureCode: null,
    workspace: {
      path: `/tmp/ws/${id}`,
      branch: `stratix/${id}`,
      baseCommit: `base-${id}`,
      headCommit: `head-${id}`,
      wipCommit: null,
    },
    changes: { files: [], untracked: [] },
    verification: { command: null, exitCode: null, passed: null, failed: null, skipped: null, logPath: null },
    artifacts: { reportPath: null, rescueDir: null, diffPath: null, sessionLogPath: null },
    dependsOn: [],
    blockedBy: null,
    segments: [],
    createdAt: 100,
    startedAt: 200,
    endedAt: 1_700_000_000_000,
    timing: { queuedAt: 0, startedAt: 0, completedAt: 1_700_000_000_000, durationMs: 0 },
    goalTitle: `探针（${id}）`,
    ...patch,
  } as TaskResultEnvelope;
}

interface HostOptions {
  readonly dataDir: string;
  readonly results?: readonly TaskResultEnvelope[];
  readonly defaultDriver?: string;
  readonly activeDriver?: string;
  /** 并回判定：true = 已并回；false = 未并回；null = 判不了。 */
  readonly merged?: boolean | null;
  readonly withDrivers?: boolean;
}

function makeHost(options: HostOptions): McpHost {
  const store: CoreStore = createStore({ activeInstanceId: INSTANCE });
  const results = options.results ?? [];
  const taskResults: TaskResultService = {
    get: async (taskId) => results.find((item) => item.taskId === taskId) ?? null,
    list: async (filter) => {
      const offset = filter.cursor ? Number.parseInt(filter.cursor, 10) : 0;
      const viewResults = filter.view === 'failed'
        ? results.filter((item) => item.status === 'failed' || item.status === 'cancelled')
        : results.filter((item) => item.status === 'completed');
      const tasks = filter.view === 'done' || filter.view === 'failed'
        ? viewResults.slice(offset, offset + (filter.limit ?? 20))
        : [];
      const nextOffset = offset + tasks.length;
      return {
        tasks,
        nextCursor: (filter.view === 'done' || filter.view === 'failed') && nextOffset < viewResults.length
          ? String(nextOffset)
          : null,
      };
    },
    wait: async () => null,
  };
  const drivers = createTaskDriverService();
  drivers.claim(INSTANCE, options.activeDriver ?? ACTIVE_DRIVER);
  const merged = options.merged ?? false;
  return {
    ...createCoreMcpHost({
      store,
      dispatch: () => undefined,
      dataDir: options.dataDir,
      ...(options.withDrivers === false ? {} : { drivers }),
      defaultDriver: options.defaultDriver ?? ACTIVE_DRIVER,
    }),
    taskResults,
    deliveryLineage: () => merged,
  };
}

async function discardCall(host: McpHost, args: Record<string, unknown>): Promise<DiscardData> {
  const tool = registry.getTool(deliveryDiscardTool.name)!;
  const result = await tool.handler(args, host);
  const structured = result.structuredContent as { ok: boolean; data: DiscardData };
  return structured.data;
}

async function discardError(host: McpHost, args: Record<string, unknown>): Promise<McpToolError> {
  try {
    await discardCall(host, args);
  } catch (error) {
    return error as McpToolError;
  }
  throw new Error('预期废弃标记被拒，但受理成功了');
}

function readLedger(dataDir: string): { readonly discards: Record<string, { readonly task_id: string; readonly at: number; readonly by: string; readonly reason: string }> } {
  return JSON.parse(fs.readFileSync(path.join(dataDir, DELIVERY_DISCARDS_FILE_NAME), 'utf8'));
}

function readAudit(dataDir: string): Array<Record<string, unknown>> {
  return fs
    .readFileSync(path.join(dataDir, DELIVERY_DISCARD_AUDIT_FILE_NAME), 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function plantScene(taskId: string, fileName: 'delivery.json' | 'workspace.diff'): void {
  const directory = path.join(dataDir, 'task-artifacts', taskId);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, fileName), '{}\n', 'utf8');
}

function plantMergeLedger(taskId: string, mergeCommit: string): void {
  fs.writeFileSync(path.join(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME), `${JSON.stringify({
    kind: 'delivery_merge',
    at: 1_700_000_000_000,
    actor: 'father-session',
    taskId,
    branch: `stratix/${taskId}`,
    baseCommit: mergeCommit,
    mergeCommit,
    outcome: 'merged',
  })}\n`, 'utf8');
}

async function listUnmerged(host: McpHost): Promise<{
  readonly items: ReadonlyArray<{ readonly task_id: string; readonly stranded_untracked?: readonly string[] }>;
  readonly discarded_excluded_count: number;
  readonly unmerged_count: number;
  readonly discard_ledger_state: string;
}> {
  const listed = await unmergedDeliveriesTool.handler({ instance_id: INSTANCE }, host);
  return (listed.structuredContent as {
    ok: boolean;
    data: {
      readonly items: ReadonlyArray<{ readonly task_id: string }>;
      readonly discarded_excluded_count: number;
      readonly unmerged_count: number;
      readonly discard_ledger_state: string;
    };
  }).data;
}

let dataDir: string;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-delivery-discard-'));
});

afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('受控废弃标记口 · stratix_task_discard_delivery', () => {
  it('归属闸：当前端点不是活跃 driver ⇒ driver_not_active，且账本与审计都不出现', async () => {
    const host = makeHost({
      dataDir,
      results: [envelope('task-a')],
      defaultDriver: OTHER_DRIVER,
      activeDriver: ACTIVE_DRIVER,
    });

    const thrown = await discardError(host, { taskId: 'task-a', reason: REASON });

    expect(thrown).toBeInstanceOf(McpToolError);
    expect(thrown.code).toBe('driver_not_active');
    expect(fs.existsSync(path.join(dataDir, DELIVERY_DISCARDS_FILE_NAME))).toBe(false);
    expect(fs.existsSync(path.join(dataDir, DELIVERY_DISCARD_AUDIT_FILE_NAME))).toBe(false);
  });

  it('任务不存在 ⇒ task_not_found（明确说没有可废弃的交付）', async () => {
    const host = makeHost({ dataDir, results: [] });

    const thrown = await discardError(host, { taskId: 'task-missing', reason: REASON });

    expect(thrown.code).toBe('task_not_found');
    expect(String(thrown.message)).toContain('task-missing');
    expect(fs.existsSync(path.join(dataDir, DELIVERY_DISCARDS_FILE_NAME))).toBe(false);
  });

  it('交付已并回基线 ⇒ illegal_transition（没有可废弃的东西），什么都不落', async () => {
    const host = makeHost({ dataDir, results: [envelope('task-a')], merged: true });

    const thrown = await discardError(host, { taskId: 'task-a', reason: REASON });

    expect(thrown.code).toBe('illegal_transition');
    expect(String(thrown.message)).toContain('已并回');
    expect(fs.existsSync(path.join(dataDir, DELIVERY_DISCARDS_FILE_NAME))).toBe(false);
  });

  it('failed 头已并回 + stranded 残留 ⇒ 只废弃残留，幂等收敛且不删文件、不改相位与合并账', async () => {
    const taskId = 'task-stranded-merged';
    const commit = 'c36fe238c36fe238c36fe238c36fe238c36fe238';
    const workspacePath = path.join(dataDir, 'workspace');
    const strandedFile = path.join(workspacePath, 'stranded.txt');
    fs.mkdirSync(workspacePath, { recursive: true });
    fs.writeFileSync(strandedFile, '保留救援证据\n', 'utf8');
    const result = envelope(taskId, {
      status: 'failed',
      failureCode: 'write_scope_violation',
      workspace: {
        path: workspacePath,
        branch: `stratix/${taskId}`,
        baseCommit: commit,
        headCommit: commit,
        wipCommit: null,
      },
      outOfScopeUntracked: ['stranded.txt'],
    });
    const host = makeHost({ dataDir, results: [result], merged: true });
    plantScene(taskId, 'delivery.json');
    plantMergeLedger(taskId, commit);
    const mergeLedgerBefore = fs.readFileSync(path.join(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME), 'utf8');
    const worldBefore = host.getWorldState();

    const before = await listUnmerged(host);
    expect(before.items).toHaveLength(1);
    expect(before.items[0]).toMatchObject({ task_id: taskId, stranded_untracked: ['stranded.txt'] });

    const first = await discardCall(host, { taskId, reason: '头已并回，只废弃未提交残留' });

    expect(first).toMatchObject({
      task_id: taskId,
      status: 'discarded',
      changed: true,
      verdict: 'unmerged',
      discard_scope: 'stranded_untracked',
      stranded_untracked: ['stranded.txt'],
      head_verdict: 'merged',
    });
    expect(first.detail).toContain('已并回');
    expect(first.detail).toContain('未提交残留');
    expect(fs.readFileSync(strandedFile, 'utf8')).toBe('保留救援证据\n');
    expect(fs.existsSync(path.join(dataDir, 'task-artifacts', taskId, 'delivery.json'))).toBe(true);
    expect(result.status).toBe('failed');
    expect(host.getWorldState()).toEqual(worldBefore);
    expect(fs.readFileSync(path.join(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME), 'utf8')).toBe(mergeLedgerBefore);
    const firstRecord = readLedger(dataDir).discards[taskId];

    const second = await discardCall(host, { taskId, reason: '重复清理仍幂等' });
    expect(second).toMatchObject({
      status: 'already_discarded',
      changed: false,
      discard_scope: 'stranded_untracked',
      stranded_untracked: ['stranded.txt'],
      head_verdict: 'merged',
      reason: '头已并回，只废弃未提交残留',
    });
    expect(readLedger(dataDir).discards[taskId]).toEqual(firstRecord);
    expect(readAudit(dataDir).map((line) => line.outcome)).toEqual(['discarded', 'already_discarded']);
    expect(fs.readFileSync(strandedFile, 'utf8')).toBe('保留救援证据\n');
    expect(fs.readFileSync(path.join(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME), 'utf8')).toBe(mergeLedgerBefore);

    const restartedHost = makeHost({ dataDir, results: [result], merged: true });
    const afterRestart = await listUnmerged(restartedHost);
    expect(afterRestart.items).toEqual([]);
    expect(afterRestart.unmerged_count).toBe(0);
    expect(afterRestart.discarded_excluded_count).toBe(1);
  });

  it('completed 头已并回 + stranded 残留 ⇒ 回执同样只声明废弃残留', async () => {
    const taskId = 'task-completed-stranded';
    const host = makeHost({
      dataDir,
      results: [envelope(taskId, { untrackedNotCommitted: ['allowed-but-untracked.txt'] })],
      merged: true,
    });

    const data = await discardCall(host, { taskId, reason: '提交头保留，只废弃未提交残留' });

    expect(data).toMatchObject({
      status: 'discarded',
      verdict: 'unmerged',
      discard_scope: 'stranded_untracked',
      stranded_untracked: ['allowed-but-untracked.txt'],
      head_verdict: 'merged',
    });
  });

  it('failed 头已并回 + 无 stranded 残留 ⇒ 仍 illegal_transition，零废弃落账', async () => {
    const taskId = 'task-merged-no-stranded';
    const commit = 'c36fe238c36fe238c36fe238c36fe238c36fe238';
    const host = makeHost({
      dataDir,
      results: [envelope(taskId, {
        status: 'failed',
        workspace: {
          path: `/tmp/ws/${taskId}`,
          branch: `stratix/${taskId}`,
          baseCommit: commit,
          headCommit: commit,
          wipCommit: null,
        },
      })],
      merged: true,
    });
    plantScene(taskId, 'delivery.json');
    plantMergeLedger(taskId, commit);

    const thrown = await discardError(host, { taskId, reason: '没有残留时不得废弃已并回头部' });

    expect(thrown.code).toBe('illegal_transition');
    expect(String(thrown.message)).toContain('已并回');
    expect(fs.existsSync(path.join(dataDir, DELIVERY_DISCARDS_FILE_NAME))).toBe(false);
    expect(fs.existsSync(path.join(dataDir, DELIVERY_DISCARD_AUDIT_FILE_NAME))).toBe(false);
  });

  it.each(['failed', 'cancelled'] as const)('%s 头未并回 + stranded 残留 ⇒ 原失败/取消现场资格门不放宽', async (status) => {
    const taskId = `task-${status}-unmerged-stranded-no-scene`;
    const host = makeHost({
      dataDir,
      results: [envelope(taskId, {
        status,
        failureCode: null,
        outOfScopeUntracked: ['stranded.txt'],
      })],
      merged: false,
    });

    const thrown = await discardError(host, { taskId, reason: '现场未落盘仍不得废弃' });

    expect(thrown.code).toBe('illegal_transition');
    expect(String(thrown.message)).toContain('取消/失败现场未落盘');
    expect(fs.existsSync(path.join(dataDir, DELIVERY_DISCARDS_FILE_NAME))).toBe(false);
    expect(fs.existsSync(path.join(dataDir, DELIVERY_DISCARD_AUDIT_FILE_NAME))).toBe(false);
  });

  it('任务还没跑完 ⇒ illegal_transition（交付还没成形）', async () => {
    const host = makeHost({
      dataDir,
      results: [envelope('task-a', { status: 'running' })],
    });

    const thrown = await discardError(host, { taskId: 'task-a', reason: REASON });

    expect(thrown.code).toBe('illegal_transition');
    expect(String(thrown.message)).toContain('还没跑完');
  });

  it('cancelled 空交付 + 现场已落盘 + base=head/合同外残留 ⇒ discarded，账本与审计齐，重启读面不再列', async () => {
    const taskId = 'task-cancelled-empty';
    const result = envelope(taskId, {
      status: 'cancelled',
      failureCode: null,
      workspace: {
        path: `/tmp/ws/${taskId}`,
        branch: `stratix/${taskId}`,
        baseCommit: 'f11a1900',
        headCommit: 'f11a1900',
        wipCommit: null,
      },
      outOfScopeUntracked: ['tc-shared.txt', 'tc-worktree.txt'],
    });
    const host = makeHost({ dataDir, results: [result] });
    plantScene(taskId, 'delivery.json');

    const before = await listUnmerged(host);
    expect(before.items.map((item) => item.task_id)).toEqual([taskId]);

    const data = await discardCall(host, { taskId, reason: '取消后的空交付，宣告作废' });

    expect(data).toMatchObject({
      task_id: taskId,
      status: 'discarded',
      changed: true,
      verdict: 'unmerged',
      by: ACTIVE_DRIVER,
      reason: '取消后的空交付，宣告作废',
    });
    expect(readLedger(dataDir).discards[taskId]).toMatchObject({
      task_id: taskId,
      by: ACTIVE_DRIVER,
      reason: '取消后的空交付，宣告作废',
    });
    expect(readAudit(dataDir)).toHaveLength(1);
    expect(readAudit(dataDir)[0]).toMatchObject({ task_id: taskId, outcome: 'discarded' });

    const restartedHost = makeHost({ dataDir, results: [result] });
    const afterRestart = await listUnmerged(restartedHost);
    expect(afterRestart.items).toEqual([]);
    expect(afterRestart.unmerged_count).toBe(0);
    expect(afterRestart.discarded_excluded_count).toBe(1);
    expect(afterRestart.discard_ledger_state).toBe('ok');
  });

  it('cancelled + 有未并回 commit + 现场已落盘 ⇒ 按血统判 unmerged 并允许废弃', async () => {
    const taskId = 'task-cancelled-commit';
    const host = makeHost({ dataDir, results: [envelope(taskId, { status: 'cancelled', failureCode: null })] });
    plantScene(taskId, 'workspace.diff');

    const data = await discardCall(host, { taskId, reason: '取消后留下的未并回提交，宣告作废' });

    expect(data.status).toBe('discarded');
    expect(data.verdict).toBe('unmerged');
    expect(readLedger(dataDir).discards[taskId]?.task_id).toBe(taskId);
  });

  it('cancelled + 现场缺失 ⇒ illegal_transition，明确取消/失败现场未落盘且零落账', async () => {
    const taskId = 'task-cancelled-no-scene';
    const host = makeHost({ dataDir, results: [envelope(taskId, { status: 'cancelled', failureCode: null })] });

    const thrown = await discardError(host, { taskId, reason: '缺少取消现场' });

    expect(thrown.code).toBe('illegal_transition');
    expect(String(thrown.message)).toContain('取消/失败现场未落盘');
    expect(String(thrown.hint)).toContain('task-artifacts/');
    expect(fs.existsSync(path.join(dataDir, DELIVERY_DISCARDS_FILE_NAME))).toBe(false);
    expect(fs.existsSync(path.join(dataDir, DELIVERY_DISCARD_AUDIT_FILE_NAME))).toBe(false);
  });

  it('cancelled + 已并回 + 现场已落盘 ⇒ 仍 illegal_transition，零落账', async () => {
    const taskId = 'task-cancelled-merged';
    const host = makeHost({
      dataDir,
      results: [envelope(taskId, { status: 'cancelled', failureCode: null })],
      merged: true,
    });
    plantScene(taskId, 'delivery.json');

    const thrown = await discardError(host, { taskId, reason: '试着废弃已并回的取消交付' });

    expect(thrown.code).toBe('illegal_transition');
    expect(String(thrown.message)).toContain('已并回');
    expect(fs.existsSync(path.join(dataDir, DELIVERY_DISCARDS_FILE_NAME))).toBe(false);
    expect(fs.existsSync(path.join(dataDir, DELIVERY_DISCARD_AUDIT_FILE_NAME))).toBe(false);
  });

  it('标记成功：账本落盘 + 审计一行（who / when / task_id / reason），回执带受理信息与查法', async () => {
    const host = makeHost({ dataDir, results: [envelope('task-a')] });

    const data = await discardCall(host, { taskId: 'task-a', reason: REASON });

    expect(data.task_id).toBe('task-a');
    expect(data.status).toBe('discarded');
    expect(data.changed).toBe(true);
    expect(data.verdict).toBe('unmerged');
    expect(data.by).toBe(ACTIVE_DRIVER);
    expect(data.reason).toBe(REASON);
    expect(typeof data.at).toBe('number');
    expect(data.ledger_file).toBe(DELIVERY_DISCARDS_FILE_NAME);
    expect(data.audit_file).toBe(DELIVERY_DISCARD_AUDIT_FILE_NAME);
    expect(data.poll.tool).toBe('stratix_unmerged_deliveries');

    const ledger = readLedger(dataDir);
    expect(ledger.discards['task-a']).toMatchObject({
      task_id: 'task-a',
      by: ACTIVE_DRIVER,
      reason: REASON,
    });
    const audit = readAudit(dataDir);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actor: ACTIVE_DRIVER,
      // 审计行是落盘的账本事实（字段名不在入参方言面里）：仍是下划线形状。
      task_id: 'task-a',
      reason: REASON,
      outcome: 'discarded',
    });
    expect(typeof audit[0]?.at).toBe('number');
  });

  it('重复标记 ⇒ 幂等回执（already_discarded / changed=false）：历史标记不改，审计另记一行', async () => {
    const host = makeHost({ dataDir, results: [envelope('task-a')] });

    const first = await discardCall(host, { taskId: 'task-a', reason: REASON });
    const second = await discardCall(host, { taskId: 'task-a', reason: '换个说法再标一次' });

    expect(first.status).toBe('discarded');
    expect(second.status).toBe('already_discarded');
    expect(second.changed).toBe(false);
    // 历史不改：时刻、归属、理由都是第一次那一份。
    expect(second.at).toBe(first.at);
    expect(second.by).toBe(first.by);
    expect(second.reason).toBe(REASON);
    const ledger = readLedger(dataDir);
    expect(ledger.discards['task-a']?.reason).toBe(REASON);
    // 审计两行：一次真标记、一次重复标记（追得到谁又标了一次）。
    const audit = readAudit(dataDir);
    expect(audit.map((line) => line.outcome)).toEqual(['discarded', 'already_discarded']);
  });

  it('入参形状不对（缺 reason / 未知字段）⇒ invalid_arguments，什么都不落', async () => {
    const host = makeHost({ dataDir, results: [envelope('task-a')] });

    const missing = await discardError(host, { taskId: 'task-a' });
    expect(missing.code).toBe('invalid_arguments');
    expect(String(missing.message)).toContain('reason');

    const unknown = await discardError(host, { taskId: 'task-a', reason: REASON, force: true });
    expect(unknown.code).toBe('invalid_arguments');

    expect(fs.existsSync(path.join(dataDir, DELIVERY_DISCARDS_FILE_NAME))).toBe(false);
  });

  it('读口收窄：已废弃的交付不再照列（第一类排除事实，无论 reason）—— 只剩未废弃条，排除数如实报', async () => {
    const results = [envelope('task-dead'), envelope('task-alive')];
    const host = makeHost({ dataDir, results });
    await discardCall(host, { taskId: 'task-dead', reason: REASON });

    const listed = await unmergedDeliveriesTool.handler({ instance_id: INSTANCE }, host);
    const data = (listed.structuredContent as {
      ok: boolean;
      data: {
        readonly items: ReadonlyArray<{ readonly task_id: string; readonly discarded: boolean }>;
        readonly discarded_excluded_count: number;
        readonly unmerged_count: number;
        readonly discard_ledger_state: string;
      };
    }).data;

    // 已废弃的整条不出现（不是「照列带状态位」）；废弃的事实留在账本与审计里，不丢。
    expect(data.items.map((item) => item.task_id)).toEqual(['task-alive']);
    // 未废弃条的状态位恒 false（回执形状逐字兼容，@since mission_1797525504779_18）。
    expect(data.items[0]?.discarded).toBe(false);
    // 本轮排除 1 条，剩余清单只剩 task-alive。
    expect(data.discarded_excluded_count).toBe(1);
    expect(data.unmerged_count).toBe(1);
    expect(data.discard_ledger_state).toBe('ok');
  });

  it('账本有界：条数超上限按标记时刻淘汰最旧的（不无限长）', async () => {
    const results = Array.from({ length: MAX_DELIVERY_DISCARDS + 5 }, (_, index) => envelope(`task-${index}`));
    const host = makeHost({ dataDir, results });
    for (const item of results) {
      await discardCall(host, { taskId: item.taskId, reason: REASON });
    }

    const ledger = readLedger(dataDir);
    const kept = Object.keys(ledger.discards);
    expect(kept.length).toBe(MAX_DELIVERY_DISCARDS);
    // 淘汰的是**最早**标记的那几条（后标的不该被踢）。
    expect(kept).not.toContain('task-0');
    expect(kept).toContain(`task-${MAX_DELIVERY_DISCARDS + 4}`);
  });
});
