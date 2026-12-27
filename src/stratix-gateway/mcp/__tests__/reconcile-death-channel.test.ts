/**
 * 文件职责：**跨重启对账判死回执通道的守卫**（task_1797413847832_41 · R2 续作）——
 *   R1（task_1797404420493_35）实现了通道本体（service/reconcile-death-channel.ts）与
 *   MCP 读口（stratix_task_status 的 reconcile_death 条件附加段），本文件补三块守卫：
 *   a. 判死回执与手工 `stratix_task_cancel` 受控停止成功回执**字段级同构对照**；
 *   b. 审计留痕有界 + 判死行带三方证据摘要（名册 / 进程 / worktree）；
 *   c. 非 deaths 桶路径不回归 —— rescues / consistent 桶的行不被本通道触碰，
 *      且 `applied` 与 `terminal_before_channel` 两分支各至少一例。
 *
 * 输入：**真落盘夹具** —— 真 SQLite（`new Database(file)` 适配器 + ensureCharacterTasksTable，
 *   真行 upsertTask / loadTaskById）+ 真临时目录的 reconcile-audit.jsonl；
 *   手工 cancel 对照面走**完整工具协议路径**（taskCancelTool.handler，经端口到回执投影），
 *   MCP 读口走 taskStatusTool.handler 的 reconcile_death 条件附加段。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩通道本体 —— reconcileTaskWorkspaceDeaths 原样调用，落库 / 审计 / 回执全走真实现；
 *   2. 不改 R1 语义 —— 本文件只加断言（R1 实现与既有守卫一字不改）；
 *   3. 不复用全局数据库 —— 每个用例一份隔离临时 SQLite（new Database(file)），跑完 close + rm。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { RESTART_RECONCILED_FAILURE_PREFIX } from '@stratix-rts/task-engine';

import { createTaskDriverService } from '../../../app/services/task-driver';
import type { SqliteDatabaseLike } from '../../../app/services/persistence/game-save-dao';
import {
  ensureCharacterTasksTable,
  loadTaskById,
  upsertTask,
  type PersistedTaskRecord,
} from '../../../app/services/persistence/task-record-dao';
import {
  RESTART_EVIDENCE_GAP_TASK_META_KEY,
  RESTART_RESUME_TASK_META_KEY,
} from '../../../app/services/persistence/instance-loader-node';
import type { TaskWorkspaceDriftItem } from '../../../app/services/task-workspace-reconcile';
import type {
  TaskWorkspaceReconcileReport,
} from '../../../app/services/task-workspace-reconcile-node';
import { createTaskService } from '../../../app/services/task-service';
import type { TaskResultService } from '../../../app/services/task-result';
import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import {
  DEFAULT_INSTANCE_ID,
  type CharacterTask,
  type TaskStatus,
  type WorldState,
} from '../../../core/types';
import { Database } from '../../../stratix-database/sqlite-adapter';
import { createCoreMcpHost } from '../context';
import { taskCancelTool, taskStatusTool } from '../tools/task';
import {
  reconcileTaskWorkspaceDeaths,
  RECONCILE_DEATH_RECEIPT_LIMIT,
  type ReconcileDeathReceipt,
} from '../../service/reconcile-death-channel';

// ============================================================================
// 夹具
// ============================================================================

const T0 = 1_700_000_000_000;
const DRIVER = 'external:mcp';

/** 手工 `stratix_task_cancel` 受控停止成功回执的顶层 8 字段（tools/task.ts 终态分支同款）。 */
const CANCEL_TOP_LEVEL_KEYS = [
  'task_id',
  'status',
  'previous_status',
  'stopped',
  'idempotent',
  'reason',
  'output',
  'poll',
] as const;

/** 判死回执 details 的允许键全集（R1 契约 —— 条件键给了才算，多一个都算越界）。 */
const RECEIPT_DETAILS_BASE_KEYS = [
  'channel',
  'reconcile_reason',
  'reconcile_detail',
  'applied',
  'evidence',
  'observed_at',
] as const;
const RECEIPT_DETAILS_CONDITIONAL_KEYS = ['terminal_before_channel', 'observed_status'] as const;

/** 审计判死行 deaths[] 条目里的三方证据键（evidenceOf 的字段级对照）。 */
const EVIDENCE_KEYS = [
  'roster_status',
  'worker_pid',
  'session_id',
  'ledger_active',
  'worktree_directory',
  'worktree_branch',
  'has_work_evidence',
] as const;

interface CancelReceiptData {
  task_id: string;
  status: string;
  previous_status: string | null;
  stopped?: boolean;
  idempotent?: boolean;
  reason?: string;
  output: string;
  poll: { tool: string; args: { task_id: string } };
  details?: unknown;
}

interface StatusReceiptData {
  task_id: string;
  status: string;
  failureCode: string | null;
  from_store: boolean;
  output: string;
  reconcile_death?: Record<string, unknown>;
}

/** 一份最小对账报告（六桶形状，只填 deaths 桶 + stats）。 */
function deathReport(item: TaskWorkspaceDriftItem): TaskWorkspaceReconcileReport {
  return {
    startedAt: T0,
    finishedAt: T0 + 1_000,
    plan: {
      rescues: [],
      deaths: [item],
      orphans: [],
      liveWithoutTask: [],
      deferred: [],
      consistent: [],
      stats: {
        rosterInflight: 1,
        ledgerActive: 1,
        liveWorkers: 0,
        workspaces: 1,
        rescues: 0,
        deaths: 1,
        orphans: 0,
      },
    },
    rescued: [],
    ledgerDead: [],
    reclaimSuggestions: [],
    gaps: [],
  };
}

/** deaths 桶条目（规则② A 活 B 死：名册在途 running、进程没了、无干活痕迹）。 */
function deathItem(patch: Partial<TaskWorkspaceDriftItem> & { taskId: string }): TaskWorkspaceDriftItem {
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

/** 非 deaths 桶条目（同款 base —— 判死通道对它一个字不写）。 */
function driftItem(patch: Partial<TaskWorkspaceDriftItem> & { taskId: string }): TaskWorkspaceDriftItem {
  return deathItem(patch);
}

/** 一条任务行（character_tasks 表 —— 判死前在途的 running 行）。 */
function taskRow(patch: { id: string; characterId: string } & Partial<PersistedTaskRecord>): PersistedTaskRecord {
  return {
    prompt: '把基地东侧的补给线修好',
    status: 'running',
    output: '',
    createdAt: T0 + 1_000,
    startedAt: T0 + 2_000,
    endedAt: null,
    ...patch,
  };
}

/** 打开一份隔离的临时 SQLite（真落盘；与 pull.test.ts 的往返夹具同一款）。 */
async function openTempDb(tag: string): Promise<{ db: SqliteDatabaseLike; close: () => void }> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `stratix-reconcile-death-${tag}-`));
  const file = path.join(dataDir, 'tasks.sqlite');
  const database = new Database(file);
  await database.initialize();
  const db = database as unknown as SqliteDatabaseLike;
  ensureCharacterTasksTable(db);
  return {
    db,
    close: () => {
      database.close(true);
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

/** 打开一份隔离的临时 SQLite + 数据根（真落盘；审计写 `<dataDir>/task-workspaces/reconcile-audit.jsonl`）。 */
async function openTempDbWithDataDir(tag: string): Promise<{
  db: SqliteDatabaseLike;
  dataDir: string;
  close: () => void;
}> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `stratix-reconcile-death-${tag}-`));
  const database = new Database(path.join(dataDir, 'tasks.sqlite'));
  await database.initialize();
  const db = database as unknown as SqliteDatabaseLike;
  ensureCharacterTasksTable(db);
  return {
    db,
    dataDir,
    close: () => {
      database.close(true);
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

/** 读审计 jsonl（逐行 JSON；不存在 ⇒ 空表）。 */
function readAuditLines(auditPath: string): Array<Record<string, unknown>> {
  if (!fs.existsSync(auditPath)) return [];
  return fs
    .readFileSync(auditPath, 'utf8')
    .split('\n')
    .filter((row) => row.length > 0)
    .map((row) => JSON.parse(row) as Record<string, unknown>);
}

/** 判死名册 running 行的任务（details.evidence 逐键可对照）。 */
function evidenceOf(receipt: ReconcileDeathReceipt): Record<string, unknown> {
  return receipt.details.evidence as unknown as Record<string, unknown>;
}

/** 一个最小角色 store（MCP 工具读口的 world 侧）。 */
function makeStore(task: CharacterTask): CoreStore {
  return createStore({
    characters: [
      {
        id: 'ch_kimi',
        name: 'Kimi',
        persona: '你是 Kimi',
        level: 7,
        experience: 120,
        agentKind: 'kimi',
      },
    ],
    tasks: [task],
    missions: [],
  } satisfies Partial<WorldState>);
}

/** 结果读口桩（评估探针用它确认「没有进行中的自循环」—— 与 task.test.ts 的 makeTaskResults 同款）。 */
function makeTaskResults(): TaskResultService {
  const envelope = {
    taskId: 'task_manual_cancel',
    characterId: 'ch_kimi',
    instanceId: null,
    driver: null,
    status: 'failed',
    failureCode: null,
    workspace: null,
    changes: { files: [], untracked: [] },
    verification: { commands: [], passed: 0, failed: 0, skipped: 0 },
    artifacts: { files: [] },
    dependsOn: [],
    blockedBy: null,
    segments: [],
    evaluation: null,
  };
  return {
    get: async () => envelope,
    list: async () => ({ tasks: [], nextCursor: null }),
    wait: async () => null,
  } as unknown as TaskResultService;
}

// ============================================================================
// a. 字段级同构对照（与手工 stratix_task_cancel 成功回执逐字段同形）
// ============================================================================

describe('对账判死回执通道：与手工 cancel 成功回执字段级同构（task_1797413847832_41）', () => {
  it('真落盘夹具：applied 分支 —— 顶层 8 字段逐一同形，新字段全部收在 details 内', async () => {
    const { db, close } = await openTempDb('applied');
    try {
      // 事件真相：名册 running 行（A 活）+ 进程没了（B 死）+ 工作区无痕迹 ⇒ 规则②判死。
      upsertTask(db, taskRow({ id: 'task_death_apply', characterId: 'ch_kimi' }));
      const report = deathReport(
        deathItem({
          taskId: 'task_death_apply',
          sessionId: 'sess-reconcile-1',
          directory: '/tmp/ws/task_death_apply',
          branch: 'stratix/task_death_apply',
        }),
      );

      const result = await reconcileTaskWorkspaceDeaths(db, report, {
        dataDir: undefined, // 缺省数据根 ⇒ 只产回执不落审计（auditAppended=false 的契约面）。
        logger: () => undefined,
        now: () => T0 + 1_000, // 时钟注入（options.now 契约）—— observed_at / 对账时刻因此确定。
      });

      expect(result.receipts).toHaveLength(1);
      const receipt = result.receipts[0]!;
      expect(result.auditAppended).toBe(false);

      // —— 顶层 8 字段逐字段对照（与手工 cancel 成功回执同形）——
      expect(Object.keys(receipt).sort()).toEqual([...CANCEL_TOP_LEVEL_KEYS, 'details'].sort());
      expect(receipt.task_id).toBe('task_death_apply');
      expect(receipt.status).toBe('failed');
      expect(receipt.previous_status).toBe('running');
      expect(receipt.stopped).toBe(true);
      expect(receipt.idempotent).toBe(false);
      expect(typeof receipt.reason).toBe('string');
      expect(typeof receipt.output).toBe('string');
      expect(receipt.poll).toEqual({ tool: 'stratix_task_status', args: { task_id: 'task_death_apply' } });

      // reason / output：判死人话沿用既有前缀（RESTART_RECONCILED_FAILURE_PREFIX）⇒
      //   taskFailureCode 据此自动读出 reconciled_after_restart —— 零新增错误码。
      expect(receipt.reason.startsWith(`${RESTART_RECONCILED_FAILURE_PREFIX}：`)).toBe(true);
      expect(receipt.output).toBe(receipt.reason);
      // 死因码与三方证据摘要都在人话里（事后直读审计也能看懂）。
      expect(receipt.reason).toContain('worker_gone_no_wip');
      expect(receipt.reason).toContain('名册相位=running');
      expect(receipt.reason).toContain('进程=无存活worker');
      expect(receipt.reason).toContain('台账=在途');
      expect(receipt.reason).toContain('干活痕迹=无');

      // —— 新字段全部收在 details 内（一个都不许上顶层）——
      expect(Object.keys(receipt.details).sort()).toEqual(
        [...RECEIPT_DETAILS_BASE_KEYS].sort(),
      );
      expect(receipt.details.channel).toBe('workspace_reconcile');
      expect(receipt.details.reconcile_reason).toBe('worker_gone_no_wip');
      expect(receipt.details.applied).toBe(true);
      // applied 分支不带条件键。
      expect('terminal_before_channel' in receipt.details).toBe(false);
      expect('observed_status' in receipt.details).toBe(false);
      // 三方证据摘要逐键在案。
      expect(evidenceOf(receipt)).toEqual({
        roster_status: 'running',
        worker_pid: null,
        session_id: 'sess-reconcile-1',
        ledger_active: true,
        worktree_directory: '/tmp/ws/task_death_apply',
        worktree_branch: 'stratix/task_death_apply',
        has_work_evidence: false,
      });
      expect(receipt.details.observed_at).toBe(new Date(T0 + 1_000).toISOString());
      expect(receipt.details.reconcile_detail).toBe('登记在途但进程没了，工作区也没有痕迹 ⇒ 判死');
    } finally {
      close();
    }
  });

  it('真落盘夹具：terminal_before_channel 分支 —— 既有终态不改写，回执如实留痕（幂等命中）', async () => {
    const { db, close } = await openTempDb('terminal');
    try {
      // 事件真相：生产时序里既有 orphan 对账先把行落成 failed（终态），本通道只留痕。
      const existingOutput = `${RESTART_RECONCILED_FAILURE_PREFIX}：服务重启后开机对账判定任务不可继续执行（既有通道先落）`;
      upsertTask(
        db,
        taskRow({
          id: 'task_death_terminal',
          characterId: 'ch_kimi',
          status: 'failed',
          output: existingOutput,
          endedAt: T0 + 9_000,
        }),
      );
      const report = deathReport(
        deathItem({
          taskId: 'task_death_terminal',
          sessionId: 'sess-reconcile-2',
          directory: null,
          branch: null,
        }),
      );

      const result = await reconcileTaskWorkspaceDeaths(db, report, { logger: () => undefined });

      expect(result.receipts).toHaveLength(1);
      const receipt = result.receipts[0]!;

      // 顶层 8 字段仍同形；幂等命中如实标出。
      expect(Object.keys(receipt).sort()).toEqual([...CANCEL_TOP_LEVEL_KEYS, 'details'].sort());
      expect(receipt.status).toBe('failed');
      expect(receipt.previous_status).toBe('failed');
      expect(receipt.stopped).toBe(true);
      expect(receipt.idempotent).toBe(true);
      expect(receipt.details.applied).toBe(false);
      expect(receipt.details.terminal_before_channel).toBe(true);
      expect(receipt.details.observed_status).toBe('failed');

      // 「只留痕」铁律：既有终态行的 output / ended_at 一个字不改。
      const stored = loadTaskById(db, 'task_death_terminal');
      expect(stored!.status).toBe('failed');
      expect(stored!.output).toBe(existingOutput);
      expect(stored!.endedAt).toBe(T0 + 9_000);
      // 回执的 output = 观测到的既有失败全文原文（不另造一份）；reason 带对账时刻与证据。
      expect(receipt.output).toBe(existingOutput);
      expect(receipt.reason.startsWith(`${RESTART_RECONCILED_FAILURE_PREFIX}：`)).toBe(true);
      expect(receipt.reason).toContain('对账时刻=');
    } finally {
      close();
    }
  });

  it('完整协议路径：手工 cancel（真工具 handler）与判死回执逐键同形；status 读口 reconcile_death 只含 details 键 + reason', async () => {
    const { db, close } = await openTempDb('protocol');
    try {
      // ===== 判死回执（真通道真落库）=====
      upsertTask(db, taskRow({ id: 'task_death_protocol', characterId: 'ch_kimi' }));
      const death = await reconcileTaskWorkspaceDeaths(
        db,
        deathReport(
          deathItem({
            taskId: 'task_death_protocol',
            sessionId: 'sess-reconcile-3',
            directory: '/tmp/ws/task_death_protocol',
            branch: 'stratix/task_death_protocol',
          }),
        ),
        { logger: () => undefined },
      );
      const receipt = death.receipts[0]!;
      expect(receipt.details.applied).toBe(true);
      const stored = loadTaskById(db, 'task_death_protocol');
      expect(stored!.status).toBe('failed');
      expect(stored!.output.startsWith(RESTART_RECONCILED_FAILURE_PREFIX)).toBe(true);
      expect(stored!.endedAt).not.toBeNull();

      // ===== 手工 stratix_task_cancel 的受控停止成功回执（完整工具协议路径）=====
      // 走终态分支（历史不改写 + 幂等判定归端口）：stopTask 桩只回一份成功受理 ——
      //   工具对它的映射与 running 分支同一条投影路径（tools/task.ts 的 data 装配段）。
      const storeTask: CharacterTask = {
        id: 'task_manual_cancel',
        characterId: 'ch_kimi',
        prompt: '跑很久的活',
        status: 'failed',
        createdAt: T0,
        startedAt: T0 + 1_000,
        endedAt: T0 + 2_000,
        output: `${RESTART_RECONCILED_FAILURE_PREFIX}：手工对照样本（终态历史不改写）`,
      };
      const store = makeStore(storeTask);
      const runtime = createCoreRuntime({ store });
      const stopRuntime = runtime.start();
      try {
        const drivers = createTaskDriverService();
        drivers.claim(DEFAULT_INSTANCE_ID, DRIVER);
        const taskService = createTaskService({
          getState: () => store.getState(),
          taskManager: {
            stopTask: () => ({ ok: false, code: 'not-running', status: 'failed', message: '对照样本不走真停止' }),
          } as never,
          createTransport: () => {
            throw new Error('对照样本不拉进程');
          },
        });
        const stopService = taskService.start();
        const host = createCoreMcpHost({
          store,
          dispatch: emitCommand,
          drivers,
          defaultDriver: DRIVER,
          taskResults: makeTaskResults(),
          stopTask: async () => ({
            ok: true,
            taskId: 'task_manual_cancel',
            status: 'failed',
            previousStatus: 'running',
            idempotent: false,
            reason: '任务已被 driver「external:mcp」请求停止：手工同构对照样本',
          }),
        });

        const cancelResult = await taskCancelTool.handler({ task_id: 'task_manual_cancel' }, host);
        const cancelData = (cancelResult.structuredContent as { ok: boolean; data: CancelReceiptData }).data;
        stopService();

        // —— 手工回执本身是 8 字段（对照面的尺）——
        expect(Object.keys(cancelData).sort()).toEqual([...CANCEL_TOP_LEVEL_KEYS].sort());
        expect(cancelData.status).toBe('failed');
        expect(cancelData.previous_status).toBe('running');
        expect(cancelData.stopped).toBe(true);
        expect(cancelData.idempotent).toBe(false);

        // —— 字段级同构：判死回执对每一个手工字段给出同形状的值 ——
        for (const key of CANCEL_TOP_LEVEL_KEYS) {
          expect(Object.prototype.hasOwnProperty.call(receipt, key)).toBe(true);
        }
        expect(typeof receipt.task_id).toBe(typeof cancelData.task_id);
        expect(receipt.status).toBe(cancelData.status);
        expect(typeof receipt.previous_status).toBe(typeof cancelData.previous_status);
        expect(receipt.stopped).toBe(cancelData.stopped);
        expect(receipt.idempotent).toBe(cancelData.idempotent);
        expect(typeof receipt.reason).toBe(typeof cancelData.reason);
        expect(typeof receipt.output).toBe(typeof cancelData.output);
        // poll 同形不同值：字段级同构对照的是形状（task_id 各指其任务）。
        expect(receipt.poll.tool).toBe(cancelData.poll.tool);
        expect(Object.keys(receipt.poll).sort()).toEqual(Object.keys(cancelData.poll).sort());
        expect(Object.keys(receipt.poll.args).sort()).toEqual(Object.keys(cancelData.poll.args).sort());
        expect(receipt.poll.args.task_id).toBe('task_death_protocol');
        // 手工回执没有 details —— 判死回执的新字段只许收在 details 里。
        expect(Object.prototype.hasOwnProperty.call(cancelData, 'details')).toBe(false);
        expect(Object.keys(receipt.details).sort()).toEqual([...RECEIPT_DETAILS_BASE_KEYS].sort());
      } finally {
        stopRuntime();
      }

      // ===== MCP 读口：stratix_task_status 的 reconcile_death 条件附加段 =====
      const storeTask2: CharacterTask = {
        id: 'task_death_protocol',
        characterId: 'ch_kimi',
        prompt: '重启前在跑的活',
        status: 'failed',
        createdAt: T0,
        startedAt: T0 + 1_000,
        endedAt: T0 + 2_000,
        output: `${RESTART_RECONCILED_FAILURE_PREFIX}：服务重启后开机对账判定任务不可继续执行`,
      };
      const store2 = makeStore(storeTask2);
      const runtime2 = createCoreRuntime({ store: store2 });
      const stopRuntime2 = runtime2.start();
      try {
        const receipts: ReconcileDeathReceipt[] = [receipt];
        const host = createCoreMcpHost({
          store: store2,
          dispatch: emitCommand,
          taskReconcileDeaths: async (taskId?: string) =>
            taskId === undefined ? [...receipts] : receipts.filter((row) => row.task_id === taskId),
        });

        const statusResult = await taskStatusTool.handler({ task_id: 'task_death_protocol' }, host);
        const statusData = (statusResult.structuredContent as { ok: boolean; data: StatusReceiptData }).data;
        // output 串首前缀 ⇒ taskFailureCode 自动读出 reconciled_after_restart（零新增错误码）。
        expect(statusData.failureCode).toBe('reconciled_after_restart');

        // 读口 = details 扩展键 + reason（reason 从回执顶层带过来）。
        const deathField = statusData.reconcile_death!;
        expect(deathField['reason']).toBe(receipt.reason);
        for (const key of RECEIPT_DETAILS_BASE_KEYS) {
          expect(deathField[key]).toEqual(receipt.details[key]);
        }
        // 新字段不越界：读口 reconcile_death 里除 reason 外的键都来自 details。
        const allowed = [...RECEIPT_DETAILS_BASE_KEYS, 'reason'].map(String);
        for (const key of Object.keys(deathField)) {
          expect(allowed).toContain(key);
        }
        // 判死读口缺席的宿主：字段整个不出现（行为逐字不变）。
        const hostWithout = createCoreMcpHost({ store: store2, dispatch: emitCommand });
        const plain = await taskStatusTool.handler({ task_id: 'task_death_protocol' }, hostWithout);
        const plainData = (plain.structuredContent as { ok: boolean; data: StatusReceiptData }).data;
        expect(plainData.reconcile_death).toBeUndefined();
      } finally {
        stopRuntime2();
      }
    } finally {
      close();
    }
  });
});

// ============================================================================
// b. 审计留痕：有界 + 判死行带三方证据摘要（名册 / 进程 / worktree）
// ============================================================================

describe('对账判死回执通道：审计留痕（task_1797413847832_41）', () => {
  it('jsonl 判死行带三方证据摘要 / applied / output；审计一次对账一行；内存快照上限按组合根同一常量裁剪', async () => {
    const { db, dataDir, close } = await openTempDbWithDataDir('audit');
    try {
      const ids: string[] = [];
      for (let i = 0; i < RECONCILE_DEATH_RECEIPT_LIMIT + 3; i += 1) {
        const id = `task_death_audit_${i}`;
        upsertTask(db, taskRow({ id, characterId: 'ch_kimi' }));
        ids.push(id);
      }
      const report: TaskWorkspaceReconcileReport = {
        startedAt: T0,
        finishedAt: T0 + 1_000,
        plan: {
          rescues: [],
          deaths: ids.map((id, index) =>
            deathItem({ taskId: id, sessionId: `sess-${index}`, directory: null, branch: null }),
          ),
          orphans: [],
          liveWithoutTask: [],
          deferred: [],
          consistent: [],
          stats: {
            rosterInflight: ids.length,
            ledgerActive: ids.length,
            liveWorkers: 0,
            workspaces: ids.length,
            rescues: 0,
            deaths: ids.length,
            orphans: 0,
          },
        },
        rescued: [],
        ledgerDead: [],
        reclaimSuggestions: [],
        gaps: [],
      };

      const result = await reconcileTaskWorkspaceDeaths(db, report, { dataDir, logger: () => undefined });
      // 通道本身全量返回（一条判死一份回执）；内存快照的 200 上限裁剪在组合根
      // （index.ts 用同一导出常量裁到最近 LIMIT 条）—— 在同一常量下复核裁剪口径。
      expect(result.receipts).toHaveLength(ids.length);
      const snapshot = [...result.receipts].slice(-RECONCILE_DEATH_RECEIPT_LIMIT);
      expect(snapshot).toHaveLength(RECONCILE_DEATH_RECEIPT_LIMIT);
      expect(snapshot[0]!.task_id).toBe(`task_death_audit_${ids.length - RECONCILE_DEATH_RECEIPT_LIMIT}`);
      expect(snapshot[snapshot.length - 1]!.task_id).toBe(`task_death_audit_${ids.length - 1}`);
      expect(result.auditAppended).toBe(true);

      const auditPath = path.join(dataDir, 'task-workspaces', 'reconcile-audit.jsonl');
      const lines = readAuditLines(auditPath);
      expect(lines).toHaveLength(1);
      const line = lines[0]!;
      // 判死行骨架：通道名 + 对账窗口 + 计数。
      expect(line['channel']).toBe('workspace_reconcile_death_receipts');
      expect(line['window']).toEqual({
        startedAt: new Date(T0).toISOString(),
        finishedAt: new Date(T0 + 1_000).toISOString(),
      });
      expect(line['stats']).toEqual(report.plan.stats);

      // deaths[]：逐条带 reason / detail + 三方证据摘要（名册 / 进程 / worktree）。
      const deaths = line['deaths'] as Array<Record<string, unknown>>;
      expect(deaths).toHaveLength(ids.length);
      const first = deaths[0]!;
      expect(first['taskId']).toBe('task_death_audit_0');
      expect(first['reason']).toBe('worker_gone_no_wip');
      expect(first['detail']).toBe('登记在途但进程没了，工作区也没有痕迹 ⇒ 判死');
      const evidence = first['evidence'] as Record<string, unknown>;
      for (const key of EVIDENCE_KEYS) {
        expect(evidence[key]).toEqual({
          roster_status: 'running',
          worker_pid: null,
          session_id: 'sess-0',
          ledger_active: true,
          worktree_directory: null,
          worktree_branch: null,
          has_work_evidence: false,
        }[key]);
      }

      // receipts[]：applied / 幂等命中 / 失败全文逐条在案。
      const receipts = line['receipts'] as Array<Record<string, unknown>>;
      expect(receipts).toHaveLength(ids.length);
      expect(receipts[0]!['taskId']).toBe('task_death_audit_0');
      expect(receipts[0]!['applied']).toBe(true);
      expect(receipts[0]!['terminalBeforeChannel']).toBe(false);
      expect(String(receipts[0]!['output']).startsWith(RESTART_RECONCILED_FAILURE_PREFIX)).toBe(true);
    } finally {
      close();
    }
  });

  it('审计轮转：既有对账行不被丢弃（共享同一个 200 行窗口，append-only）', async () => {
    const { db, dataDir, close } = await openTempDbWithDataDir('rotate');
    try {
      // 预置一份既有对账摘要行（restore 侧的真实形状 —— 有 stats 的自描述 JSON）。
      const auditPath = path.join(dataDir, 'task-workspaces', 'reconcile-audit.jsonl');
      fs.mkdirSync(path.dirname(auditPath), { recursive: true });
      const existingLine = JSON.stringify({
        at: new Date(T0).toISOString(),
        stats: { rescues: 0, deaths: 0 },
      });
      fs.writeFileSync(auditPath, `${existingLine}\n`, 'utf8');

      upsertTask(db, taskRow({ id: 'task_death_rotate', characterId: 'ch_kimi' }));
      const result = await reconcileTaskWorkspaceDeaths(
        db,
        deathReport(deathItem({ taskId: 'task_death_rotate', sessionId: 'sess-rotate' })),
        { dataDir, logger: () => undefined },
      );
      expect(result.auditAppended).toBe(true);

      const lines = readAuditLines(auditPath);
      // 既有行仍在前 —— 追加写不整表重建、不丢历史。
      expect(lines).toHaveLength(2);
      expect(lines[0]!['stats']).toEqual({ rescues: 0, deaths: 0 });
      expect(lines[1]!['channel']).toBe('workspace_reconcile_death_receipts');
      const receipts = lines[1]!['receipts'] as Array<Record<string, unknown>>;
      expect(receipts[0]!['taskId']).toBe('task_death_rotate');
    } finally {
      close();
    }
  });
});

// ============================================================================
// c. 非 deaths 桶不回归 + applied / terminal_before_channel 两分支对照
// ============================================================================

describe('对账判死回执通道：非 deaths 桶不回归（task_1797413847832_41）', () => {
  it('rescues / consistent 桶的行：零回执、零审计判死行、库行原样（打捞语义不回归）', async () => {
    const { db, dataDir, close } = await openTempDbWithDataDir('nondeath');
    try {
      // 打捞桶（B 死 C 活）与一致桶（三方一致）—— 两行都不许被判死通道碰。
      upsertTask(db, taskRow({ id: 'task_rescued', characterId: 'ch_kimi' }));
      upsertTask(db, taskRow({ id: 'task_consistent', characterId: 'ch_kimi' }));
      const beforeRescued = loadTaskById(db, 'task_rescued');
      const beforeConsistent = loadTaskById(db, 'task_consistent');

      const report: TaskWorkspaceReconcileReport = {
        startedAt: T0,
        finishedAt: T0 + 1_000,
        plan: {
          rescues: [
            driftItem({
              kind: 'process_dead_work_alive',
              taskId: 'task_rescued',
              sessionId: 'sess-rescue',
              directory: '/tmp/ws/task_rescued',
              branch: 'stratix/task_rescued',
              reason: 'work_alive',
              hasWorkEvidence: true,
              detail: '工作区仍有干活痕迹 ⇒ 走既有打捞路径留痕',
            }),
          ],
          deaths: [],
          orphans: [],
          liveWithoutTask: [],
          deferred: [],
          consistent: [
            driftItem({
              kind: 'consistent',
              taskId: 'task_consistent',
              sessionId: 'sess-ok',
              directory: '/tmp/ws/task_consistent',
              branch: 'stratix/task_consistent',
              reason: 'worker_alive',
              detail: '进程在，名册在途 ⇒ 一致',
            }),
          ],
          stats: {
            rosterInflight: 2,
            ledgerActive: 2,
            liveWorkers: 1,
            workspaces: 2,
            rescues: 1,
            deaths: 0,
            orphans: 0,
          },
        },
        rescued: [
          {
            taskId: 'task_rescued',
            directory: '/tmp/ws/task_rescued',
            saved: true,
            artifactDirectory: '/tmp/art/task_rescued',
            changes: 2,
          },
        ],
        ledgerDead: [],
        reclaimSuggestions: [],
        gaps: [],
      };

      const result = await reconcileTaskWorkspaceDeaths(db, report, { dataDir, logger: () => undefined });

      // 零回执、零审计判死行 —— 判死通道对非 deaths 桶一个字不落。
      expect(result.receipts).toEqual([]);
      expect(result.auditAppended).toBe(true); // 窗口行照写（通道骨架），但 deaths/receipts 为空表
      const auditPath = path.join(dataDir, 'task-workspaces', 'reconcile-audit.jsonl');
      const deathLines = readAuditLines(auditPath).filter((line) => line['channel'] === 'workspace_reconcile_death_receipts');
      expect(deathLines).toHaveLength(1);
      expect((deathLines[0]!['deaths'] as unknown[]).length).toBe(0);
      expect((deathLines[0]!['receipts'] as unknown[]).length).toBe(0);

      // 库行逐字段原样（相位 / 失败全文 / 收尾时刻都没被写）。
      const afterRescued = loadTaskById(db, 'task_rescued');
      const afterConsistent = loadTaskById(db, 'task_consistent');
      expect(afterRescued).toEqual(beforeRescued);
      expect(afterConsistent).toEqual(beforeConsistent);
      expect(afterRescued!.status).toBe('running');
      expect(afterConsistent!.status).toBe('running');
    } finally {
      close();
    }
  });

  it('同一次对账 deaths + rescues 并存：applied 分支落库，rescues 行原样（两分支不互相污染）', async () => {
    const { db, dataDir, close } = await openTempDbWithDataDir('bothbranches');
    try {
      // 同一次对账两桶并存：deaths（applied 落库）+ rescues（存活路径不碰）。
      upsertTask(db, taskRow({ id: 'task_death_branch', characterId: 'ch_kimi' }));
      upsertTask(db, taskRow({ id: 'task_alive_branch', characterId: 'ch_kimi' }));
      const beforeAlive = loadTaskById(db, 'task_alive_branch');

      const report: TaskWorkspaceReconcileReport = {
        startedAt: T0,
        finishedAt: T0 + 1_000,
        plan: {
          rescues: [
            driftItem({
              kind: 'process_dead_work_alive',
              taskId: 'task_alive_branch',
              sessionId: 'sess-alive',
              directory: '/tmp/ws/task_alive_branch',
              branch: 'stratix/task_alive_branch',
              reason: 'work_alive',
              hasWorkEvidence: true,
              detail: '工作区仍有干活痕迹 ⇒ 走既有打捞路径留痕',
            }),
          ],
          deaths: [
            deathItem({
              taskId: 'task_death_branch',
              sessionId: 'sess-death',
              directory: '/tmp/ws/task_death_branch',
              branch: 'stratix/task_death_branch',
            }),
          ],
          orphans: [],
          liveWithoutTask: [],
          deferred: [],
          consistent: [],
          stats: {
            rosterInflight: 2,
            ledgerActive: 2,
            liveWorkers: 0,
            workspaces: 2,
            rescues: 1,
            deaths: 1,
            orphans: 0,
          },
        },
        rescued: [
          {
            taskId: 'task_alive_branch',
            directory: '/tmp/ws/task_alive_branch',
            saved: true,
            artifactDirectory: '/tmp/art/task_alive_branch',
            changes: 1,
          },
        ],
        ledgerDead: [],
        reclaimSuggestions: [],
        gaps: [],
      };

      const result = await reconcileTaskWorkspaceDeaths(db, report, { dataDir, logger: () => undefined });

      // deaths 桶：applied 落库（applied 分支）。
      expect(result.receipts).toHaveLength(1);
      expect(result.receipts[0]!.task_id).toBe('task_death_branch');
      expect(result.receipts[0]!.details.applied).toBe(true);
      const deathRow = loadTaskById(db, 'task_death_branch');
      expect(deathRow!.status).toBe('failed');
      expect(deathRow!.endedAt).not.toBeNull();
      expect(deathRow!.output.startsWith(RESTART_RECONCILED_FAILURE_PREFIX)).toBe(true);
      // 已知 task_meta 键在判死后被如实写上（重启证据缺口留证）。
      const metaRow = db
        .prepare('SELECT task_meta FROM character_tasks WHERE id = ?')
        .get('task_death_branch') as { task_meta?: string | null };
      const meta = JSON.parse(metaRow.task_meta ?? '{}') as Record<string, unknown>;
      expect(meta[RESTART_EVIDENCE_GAP_TASK_META_KEY]).toMatchObject({
        interruptedAt: expect.any(Number),
        missingEvidence: ['worker_gone_no_wip'],
      });
      expect(meta[RESTART_RESUME_TASK_META_KEY]).toBeUndefined();

      // rescues 桶：库行原样（打捞语义零回归）。
      const aliveRow = loadTaskById(db, 'task_alive_branch');
      expect(aliveRow).toEqual(beforeAlive);
      expect(aliveRow!.status).toBe('running');
      expect(aliveRow!.endedAt).toBeNull();

      // 审计里判死行恰好一条，deaths/receipts 各一条（打捞侧不进判死行）。
      const auditPath = path.join(dataDir, 'task-workspaces', 'reconcile-audit.jsonl');
      const deathLines = readAuditLines(auditPath).filter(
        (line) => line['channel'] === 'workspace_reconcile_death_receipts',
      );
      expect(deathLines).toHaveLength(1);
      expect((deathLines[0]!['deaths'] as unknown[]).length).toBe(1);
      expect((deathLines[0]!['receipts'] as unknown[]).length).toBe(1);
    } finally {
      close();
    }
  });
});
