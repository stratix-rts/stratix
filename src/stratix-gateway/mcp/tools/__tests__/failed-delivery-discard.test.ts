/**
 * 文件职责：**failed 终态的交付废弃出路**（task_1797320297060_32）的四钉回归 ——
 *   ① failed + 失败现场已落盘 ⇒ discard 成功入账本（账本结构与 completed 废弃**同构**）；
 *   ② failed + 失败现场没落盘 ⇒ 仍拒（illegal_transition）+ hint 指路「先落证」，一个文件都不落；
 *   ③ failed→discard 后同角色续派 ⇒ 续 WIP 预检放行（保留工作区不再计入越界触点）；
 *   ④ 已废弃交付的工作区不再出现在 foreign 列表（钉 2026-12-15 15:22 那条证据的语义）。
 *
 * 背景（三条实证，见任务合同 §0）：
 *   - failed 交付也留着一份**保留工作区**，同样压着同 base 的下一单（续 WIP 预检判
 *     wip_touched_outside_allowed），但它连废弃口都进不去（completed 之外一律 illegal_transition）
 *     —— 父会话只剩「派单方 allowForeign=true 硬豁免」一条路；
 *   - 2026-12-15 15:22 的「废弃交付的触点疑似仍被枚举」：考据结论是**废弃跳过本身是生效的**
 *     （真机复现：discardedSkipped=1，被废弃那条的工作区根本没进 sources）——
 *     残留的 foreign 来自**另一条**没被废弃的登记条目（一条 failed 的保留工作区）。
 *     本文件把这条语义钉死：废弃 ⇒ 它的触点不再出现在 foreign 列表里。
 *
 * 输入：真 core store（世界态）+ 真任务结果读口替身 + 真落盘目录（临时目录）+ 真 WIP 探针
 *      （git 运行口注入替身 —— 触点清单打进去，判据注入）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩落盘 —— 「写了什么、写了没写」只有真文件验得住；
 *   2. 不断言"没抛" —— 每类失败都要断言错误码；
 *   3. 不动既有测试 —— 本文件只管本单新增的面。
 */

import { existsSync } from 'fs';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { emitCommand } from '../../../../core/bus';
import { createCoreRuntime } from '../../../../core/runtime';
import { createStore, type CoreStore } from '../../../../core/store';
import type { WorldState } from '../../../../core/types';
import { createTaskDriverService } from '../../../../app/services/task-driver';
import type { TaskResultEnvelope, TaskResultService } from '../../../../app/services/task-result';
import { createCoreMcpHost } from '../../context';
import { McpToolError } from '../../envelope';
import { buildToolRegistry } from '../../registry';
import type { McpHost } from '../../types';
import { createWipTouchedFilesProbeNode } from '../../../service/wip-touched-files';
import { taskAssignTool } from '../task';
import {
  DELIVERY_DISCARD_AUDIT_FILE_NAME,
  DELIVERY_DISCARDS_FILE_NAME,
  deliveryDiscardTool,
} from '../governance';

const INSTANCE = 'project-a';
const ACTIVE_DRIVER = 'xunji';
const CHARACTER = 'ch_kimi';
const REASON = '失败交付的保留工作区挡住下一单，宣告作废';
const BASE = 'BASE';

/** 工具注册表（走 schema 门 —— 与生产同一道包装）。 */
const registry = buildToolRegistry([deliveryDiscardTool]);

function makeStore(): CoreStore {
  return createStore({
    activeInstanceId: INSTANCE,
    characters: [
      {
        id: CHARACTER,
        name: 'Kimi',
        persona: '你是 Kimi',
        level: 7,
        experience: 120,
        agentKind: 'kimi',
      },
    ],
    detectedAgents: [
      { kind: 'kimi', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/usr/local/bin/kimi' },
    ],
    units: [
      {
        id: 'unit_kimi',
        name: 'Kimi',
        status: 'idle',
        missionId: null,
        power: 0,
        characterId: CHARACTER,
        online: true,
      },
    ],
    tasks: [],
    missions: [],
  } satisfies Partial<WorldState>);
}

/** 失败交付的信封（failed 终态；工作区留着未提交改动 —— 保留工作区的典型形态）。 */
function failedEnvelope(taskId: string, patch: Partial<TaskResultEnvelope> = {}): TaskResultEnvelope {
  return {
    taskId,
    characterId: CHARACTER,
    instanceId: INSTANCE,
    driver: ACTIVE_DRIVER,
    status: 'failed',
    failureCode: 'write_scope_violation',
    workspace: {
      path: `/tmp/ws/${taskId}`,
      branch: `stratix/${taskId}`,
      baseCommit: 'base-commit',
      headCommit: 'base-commit',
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
    goalTitle: `探针（${taskId}）`,
    ...patch,
  } as TaskResultEnvelope;
}

interface Fixture {
  readonly dataDir: string;
  /** 失败交付的保留工作区目录（登记处条目 directory 指向它）。 */
  readonly failedWorktree: string;
  /** 另一条**没被废弃**的同 base 保留工作区（证据 2 的残留在真机上就来自这种条目）。 */
  readonly aliveWorktree: string;
}

/**
 * 铺一份现场：登记处两条同 base 条目（一条待废弃的失败交付 + 一条活着的）+ 可选失败现场文件。
 */
async function makeFixture(options: {
  readonly failureScene?: 'delivery' | 'diff' | 'none';
  readonly failedTaskId?: string;
  readonly aliveTaskId?: string;
}): Promise<Fixture> {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'failed-discard-'));
  const failedTaskId = options.failedTaskId ?? 'task_failed';
  const aliveTaskId = options.aliveTaskId ?? 'task_alive';
  const failedWorktree = path.join(dataDir, failedTaskId, 'worktree');
  const aliveWorktree = path.join(dataDir, aliveTaskId, 'worktree');
  await fs.mkdir(failedWorktree, { recursive: true });
  await fs.mkdir(aliveWorktree, { recursive: true });
  await fs.mkdir(path.join(dataDir, 'task-workspaces'), { recursive: true });
  await fs.writeFile(
    path.join(dataDir, 'task-workspaces', 'registry.json'),
    JSON.stringify({
      version: 1,
      tasks: [
        {
          taskId: failedTaskId,
          sourceRoot: dataDir,
          directory: failedWorktree,
          branch: `stratix/${failedTaskId}`,
          baseRef: 'HEAD',
          baseCommit: BASE,
          retainRequested: true,
          retainExplicit: true,
          state: 'retained',
          outcome: 'failed',
          createdAt: '2026-12-15T06:42:59.706Z',
        },
        {
          taskId: aliveTaskId,
          sourceRoot: dataDir,
          directory: aliveWorktree,
          branch: `stratix/${aliveTaskId}`,
          baseRef: 'HEAD',
          baseCommit: BASE,
          retainRequested: true,
          state: 'retained',
          createdAt: '2026-12-15T07:07:42.448Z',
        },
      ],
    })
  );
  if (options.failureScene !== 'none') {
    const sceneDir = path.join(dataDir, 'task-artifacts', failedTaskId);
    await fs.mkdir(sceneDir, { recursive: true });
    if (options.failureScene === 'delivery') {
      await fs.writeFile(
        path.join(sceneDir, 'delivery.json'),
        JSON.stringify({
          version: 1,
          taskId: failedTaskId,
          status: 'failed',
          failureCode: 'write_scope_violation',
          baseCommit: BASE,
          headCommit: BASE,
          changes: ['docs/dead-delivery-wip.md'],
        })
      );
    } else {
      await fs.writeFile(path.join(sceneDir, 'workspace.diff'), 'diff --git a/docs/dead-delivery-wip.md b/docs/dead-delivery-wip.md\n');
    }
  }
  return { dataDir, failedWorktree, aliveWorktree };
}

/** 废弃口的宿主（真落盘 + 真任务结果读口替身 + 归属闸）。 */
function discardHost(dataDir: string, results: readonly TaskResultEnvelope[]): McpHost {
  const store = createStore({ activeInstanceId: INSTANCE });
  const taskResults: TaskResultService = {
    get: async (taskId) => results.find((item) => item.taskId === taskId) ?? null,
    list: async (filter) => {
      const offset = filter.cursor ? Number.parseInt(filter.cursor, 10) : 0;
      const tasks = filter.view === 'done' ? results.slice(offset, offset + (filter.limit ?? 20)) : [];
      const nextOffset = offset + tasks.length;
      return {
        tasks,
        nextCursor: filter.view === 'done' && nextOffset < results.length ? String(nextOffset) : null,
      };
    },
    wait: async () => null,
  };
  const drivers = createTaskDriverService();
  drivers.claim(INSTANCE, ACTIVE_DRIVER);
  return {
    ...createCoreMcpHost({ store, dispatch: () => undefined, dataDir, drivers, defaultDriver: ACTIVE_DRIVER }),
    taskResults,
    // failed 交付没有血统判定资格（判据只认 completed）⇒ 探针给什么都不会并回。
    deliveryLineage: () => false,
  };
}

interface DiscardData {
  readonly task_id: string;
  readonly status: 'discarded' | 'already_discarded';
  readonly changed: boolean;
  readonly verdict: 'unmerged' | 'unknown';
  readonly reason: string;
  readonly by: string;
  readonly at: number;
  readonly ledger_file: string;
  readonly audit_file: string;
  readonly task_status?: string;
}

async function discardCall(host: McpHost, args: Record<string, unknown>): Promise<DiscardData> {
  const tool = registry.getTool(deliveryDiscardTool.name)!;
  const result = await tool.handler(args, host);
  return (result.structuredContent as { ok: boolean; data: DiscardData }).data;
}

async function discardError(host: McpHost, args: Record<string, unknown>): Promise<McpToolError> {
  try {
    await discardCall(host, args);
  } catch (error) {
    return error as McpToolError;
  }
  throw new Error('预期废弃标记被拒，但受理成功了');
}

async function readLedger(dataDir: string): Promise<{
  readonly discards: Record<string, { readonly task_id: string; readonly at: number; readonly by: string; readonly reason: string }>;
}> {
  return JSON.parse(await fs.readFile(path.join(dataDir, DELIVERY_DISCARDS_FILE_NAME), 'utf8'));
}

async function readAudit(dataDir: string): Promise<Array<Record<string, unknown>>> {
  const raw = await fs.readFile(path.join(dataDir, DELIVERY_DISCARD_AUDIT_FILE_NAME), 'utf8');
  return raw
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

/**
 * 派单门（续 WIP 预检）的宿主：真 core store + 真 WIP 探针（git 运行口注入触点清单）。
 */
function assignHost(
  store: CoreStore,
  dataDir: string,
  fixture: Fixture,
  touched: Readonly<Record<string, readonly string[]>>
): McpHost {
  const wipTouchedFiles = createWipTouchedFilesProbeNode({
    repoCwd: () => dataDir,
    dataDir: () => dataDir,
    // 同角色续用范围：两条登记条目都属于本角色（真机上残留的越界触点就是这么来的）。
    resolveTaskCharacterId: (taskId) => (taskId === 'task_failed' || taskId === 'task_alive' ? CHARACTER : undefined),
    gitRunner: (args, cwd) => {
      if (args[0] === 'rev-parse' && args[2] === '--end-of-options') {
        return { status: 0, stdout: `${BASE}\n` };
      }
      if (args[0] === 'diff' && cwd === fixture.failedWorktree) {
        return { status: 0, stdout: `${(touched['task_failed'] ?? []).join('\0')}\0` };
      }
      if (args[0] === 'diff' && cwd === fixture.aliveWorktree) {
        return { status: 0, stdout: `${(touched['task_alive'] ?? []).join('\0')}\0` };
      }
      if (args[0] === 'ls-files') return { status: 0, stdout: '' };
      return { status: 1, stdout: '' };
    },
  });
  return createCoreMcpHost({ store, dispatch: emitCommand, wipTouchedFiles, dataDir });
}

async function assignCall(host: McpHost, args: Record<string, unknown>) {
  return taskAssignTool.handler(
    {
      workspace: {},
      allowedPaths: ['src'],
      // 交集化（@since task_1797377409906_4）：本套件钉的续 WIP 预检叙事走的是
      //   「骑线混合」（既有触点落在合同内 + 合同外并存）—— docs/reports 前缀列为
      //   forbidden，越界的触点才既与本单合同相交、又构成越界，预检照旧拒。
      forbiddenPaths: ['docs', 'reports'],
      verificationCommands: ['npm test'],
      ...args,
    },
    host
  );
}

describe('failed 终态的交付废弃出路（task_1797320297060_32）', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
  });

  afterEach(() => {
    stopRuntime();
  });

  // ── 钉 ①：failed + 失败现场已落盘 ⇒ discard 成功入账本（结构与 completed 同构）──
  it('failed + 失败现场已落盘 ⇒ discard 成功入账本（账本结构与 completed 废弃同构）', async () => {
    const fixture = await makeFixture({ failureScene: 'delivery' });
    try {
      const host = discardHost(fixture.dataDir, [failedEnvelope('task_failed')]);

      const data = await discardCall(host, { taskId: 'task_failed', reason: REASON });

      expect(data.task_id).toBe('task_failed');
      expect(data.status).toBe('discarded');
      expect(data.changed).toBe(true);
      // 失败交付没有血统判定资格（判据只认 completed）⇒ 如实标 unknown（不猜）。
      expect(data.verdict).toBe('unknown');
      expect(data.by).toBe(ACTIVE_DRIVER);
      expect(data.reason).toBe(REASON);
      // 废弃的是失败交付 —— 回执里说清楚（completed 的回执形状不受影响）。
      expect(data.task_status).toBe('failed');
      expect(data.ledger_file).toBe(DELIVERY_DISCARDS_FILE_NAME);
      expect(data.audit_file).toBe(DELIVERY_DISCARD_AUDIT_FILE_NAME);

      // 账本：与 completed 废弃**同构**（task_id / at / by / reason 四个键，不多不少）。
      const ledger = await readLedger(fixture.dataDir);
      expect(Object.keys(ledger.discards)).toEqual(['task_failed']);
      expect(ledger.discards['task_failed']).toMatchObject({
        task_id: 'task_failed',
        by: ACTIVE_DRIVER,
        reason: REASON,
      });
      expect(typeof ledger.discards['task_failed']?.at).toBe('number');
      expect(Object.keys(ledger.discards['task_failed'] ?? {}).sort()).toEqual(['at', 'by', 'reason', 'task_id']);

      // 审计：一行（who / when / task_id / reason / outcome）。
      const audit = await readAudit(fixture.dataDir);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        actor: ACTIVE_DRIVER,
        // 审计行是落盘的账本事实（字段名不在入参方言面里）：仍是下划线形状。
        task_id: 'task_failed',
        reason: REASON,
        outcome: 'discarded',
      });
    } finally {
      await fs.rm(fixture.dataDir, { recursive: true, force: true });
    }
  });

  // ── 钉 ②：failed 但失败现场没落盘 ⇒ 仍拒 + hint 指路「先落证」──
  it('failed + 失败现场没落盘 ⇒ 仍拒（illegal_transition）且 hint 指路先落证，账本与审计都不落', async () => {
    const fixture = await makeFixture({ failureScene: 'none' });
    try {
      const host = discardHost(fixture.dataDir, [failedEnvelope('task_failed')]);

      const thrown = await discardError(host, { taskId: 'task_failed', reason: REASON });

      expect(thrown).toBeInstanceOf(McpToolError);
      expect(thrown.code).toBe('illegal_transition');
      expect(String(thrown.message)).toContain('失败现场');
      expect(String(thrown.hint)).toContain('先落证');
      expect(String(thrown.hint)).toContain('task-artifacts');
      // 一个文件都不落（不许「拒绝但已经记上账」）。
      expect(existsSync(path.join(fixture.dataDir, DELIVERY_DISCARDS_FILE_NAME))).toBe(false);
      expect(existsSync(path.join(fixture.dataDir, DELIVERY_DISCARD_AUDIT_FILE_NAME))).toBe(false);
    } finally {
      await fs.rm(fixture.dataDir, { recursive: true, force: true });
    }
  });

  // ── 钉 ③：failed→discard 后同角色续派 ⇒ 续 WIP 预检放行 ──
  it('failed→discard 后同角色续派 ⇒ 续 WIP 预检放行（保留工作区不再计入越界触点）', async () => {
    const fixture = await makeFixture({ failureScene: 'delivery' });
    try {
      const deadTouch = { 'task_failed': ['docs/dead-delivery-wip.md'] } as const;
      const host = assignHost(store, fixture.dataDir, fixture, deadTouch);

      // 前置：没废弃之前，同角色的续派被续 WIP 预检拒（wip_touched_outside_allowed）。
      let blocked: McpToolError | null = null;
      try {
        await assignCall(host, { character: CHARACTER, prompt: '废弃前的续派' });
      } catch (error) {
        blocked = error as McpToolError;
      }
      expect(blocked?.code).toBe('invalid_arguments');
      expect(blocked?.details?.reason).toBe('wip_touched_outside_allowed');
      expect(blocked?.details?.foreign).toEqual(['docs/dead-delivery-wip.md']);
      expect(store.getState().tasks ?? []).toHaveLength(0);

      // 废弃那条失败交付（真写账本）。
      const discarded = await discardCall(discardHost(fixture.dataDir, [failedEnvelope('task_failed')]), {
        taskId: 'task_failed',
        reason: REASON,
      });
      expect(discarded.status).toBe('discarded');

      // 后置：同角色续派放行（预检不再把已废弃交付的保留工作区算成越界触点）。
      const result = await assignCall(host, { character: CHARACTER, prompt: '废弃后的续派' });
      const data = (result.structuredContent as { ok: boolean; data: Record<string, unknown> }).data;
      expect(data.task_id).toBeTruthy();
      const wip = data.wipPreflight as Record<string, unknown>;
      expect(wip.status).toBe('covered');
      expect(wip.foreign).toEqual([]);
      expect(wip.touchedCount).toBe(0);
      // 跳过了几条要如实说（被废弃的那条工作区不算触点）。
      expect(wip.discardedSkipped).toBe(1);
      expect(store.getState().tasks ?? []).toHaveLength(1);
    } finally {
      await fs.rm(fixture.dataDir, { recursive: true, force: true });
    }
  });

  // ── 钉 ④：已废弃交付的工作区不再出现在 foreign 列表（钉 2026-12-15 15:22 那条证据）──
  it('已废弃交付的工作区不再出现在 foreign 列表（残留的越界触点只来自还没废弃的那条）', async () => {
    const fixture = await makeFixture({ failureScene: 'diff' });
    try {
      // 两条同 base 的保留工作区：失败的那条（待废弃）+ 活着的那条。
      const touched = {
        'task_failed': ['docs/dead-delivery-wip.md', 'reports/weak-model/dead-report.md'],
        'task_alive': ['docs/alive-delivery-wip.md'],
      };
      const host = assignHost(store, fixture.dataDir, fixture, touched);

      // 废弃之前：两条的触点都在 foreign 里（失败的那条没有废弃出路 —— 这就是主诉）。
      let blocked: McpToolError | null = null;
      try {
        await assignCall(host, { character: CHARACTER, prompt: '废弃前的续派' });
      } catch (error) {
        blocked = error as McpToolError;
      }
      expect(blocked?.code).toBe('invalid_arguments');
      expect(blocked?.details?.foreign).toEqual(
        expect.arrayContaining(['docs/dead-delivery-wip.md', 'reports/weak-model/dead-report.md', 'docs/alive-delivery-wip.md'])
      );

      // 废弃那条失败交付。
      await discardCall(discardHost(fixture.dataDir, [failedEnvelope('task_failed')]), {
        taskId: 'task_failed',
        reason: REASON,
      });

      // 废弃之后：失败交付的工作区一个字节都不进 foreign（它已被跳过）；
      //   活着的交付照旧计入（既有语义逐字不变：只有废弃标记才跳过）——
      //   所以这一单仍被拒（活着的越界触点还在），但越界清单里**只剩活着的那些**。
      let stillBlocked: McpToolError | null = null;
      try {
        await assignCall(host, { character: CHARACTER, prompt: '废弃后的续派' });
      } catch (error) {
        stillBlocked = error as McpToolError;
      }
      expect(stillBlocked?.code).toBe('invalid_arguments');
      expect(stillBlocked?.details?.reason).toBe('wip_touched_outside_allowed');
      const foreign = stillBlocked?.details?.foreign as readonly string[];
      expect(foreign).toEqual(['docs/alive-delivery-wip.md']);
      expect(foreign).not.toContain('docs/dead-delivery-wip.md');
      expect(foreign).not.toContain('reports/weak-model/dead-report.md');
    } finally {
      await fs.rm(fixture.dataDir, { recursive: true, force: true });
    }
  });

  // ── 边界：running / queued 逐字不变（没跑完就是没跑完，不许借 failed 的口子放行）──
  it('running / queued 仍 illegal_transition（逐字不变），cancelled 也照旧拒', async () => {
    const fixture = await makeFixture({ failureScene: 'delivery' });
    try {
      const host = discardHost(fixture.dataDir, [
        failedEnvelope('task_running', { status: 'running', failureCode: null }),
        failedEnvelope('task_queued', { status: 'queued', failureCode: null }),
        failedEnvelope('task_cancelled', { status: 'cancelled', failureCode: null }),
      ]);

      for (const taskId of ['task_running', 'task_queued', 'task_cancelled']) {
        const thrown = await discardError(host, { taskId: taskId, reason: REASON });
        expect(thrown.code).toBe('illegal_transition');
        expect(String(thrown.message)).toContain('还没跑完');
      }
      expect(existsSync(path.join(fixture.dataDir, DELIVERY_DISCARDS_FILE_NAME))).toBe(false);
    } finally {
      await fs.rm(fixture.dataDir, { recursive: true, force: true });
    }
  });
});
