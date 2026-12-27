/**
 * 文件职责：开机把合法 queued 任务重新交给任务泵（task_1796767995938_7）的 **service 接线**单测 ——
 *   验两层接线（app 侧方法本身见 src/app/__tests__/task-service-boot-requeue.test.ts）：
 *     ① 组合根接线：`StratixService` 在 `taskService.start()` 之后紧接着 `requeueOnBoot()` ——
 *        传入的 store 已含 queued 任务时，组合根一建好就交还任务泵（只执行一次）；
 *     ② 真实重启路径：service 拓扑开机是**大厅态**，任务不进内存态（进副本才读库）⇒
 *        开机这一拍交还 0 条；`project.enter` 把库里的 queued 行装载进 store（世界态恢复，
 *        不发 task.queued）之后再交还一次 ⇒ 角色在档的那条被执行一次、库行 queued → completed，
 *        角色不在档的那条已被 task_255 开机对账落 failed、不会被执行；
 *     ③ 切走再切回不重复执行（已收尾的行读回来是 completed，不再是 queued）；
 *        退出副本（project.changed(null)）不是「世界态恢复」，不触发交还。
 * 夹具：真 SQLite + 真 world-snapshot.json + 真 bootStratixService + 真 storage（任务相位真落库，
 *   与生产入口 gateway/index.ts 同一口径）+ 可控的假 transport 工厂。
 *   抄的是：default-sandbox-boot.test.ts 的「孤儿排队任务对账（task_255）」组（快照 / 注册表 / boot）、
 *   character-survives-entity-replace.test.ts（createServiceStorage + getDatabase 单例库 + storage 进 boot）、
 *   boot.test.ts 的 createTransport 用例（假 transport 注入口）。
 * 禁止事项：
 *   1. mock 掉数据库 / boot / storage —— 这里验的就是「真库真开机真装载真落库」这条链；
 *   2. 调真 CLI —— 用只记 prompt 的假 transport（不花 token）。
 */

import * as fs from 'fs';
import * as path from 'path';

import { taskFailureCode } from '@stratix-rts/task-engine';

import type { SpawnOptions, TransportEvent } from '../../../app/services/cli-transport/transport';
import {
  ensureGameSaveTables,
  type SqliteDatabaseLike,
} from '../../../app/services/persistence/game-save-dao';
import { createInMemoryInstanceRegistry } from '../../../app/services/persistence/instance-loader';
import {
  loadTaskById,
  upsertTask,
  type PersistedTaskRecord,
} from '../../../app/services/persistence/task-record-dao';
import type { TaskTransportFactory } from '../../../app/services/task-service';
import { emitCommand, resetBus } from '../../../core/bus';
import { createStore, type CoreStore } from '../../../core/store';
import { createTaskManager } from '../../../core/task';
import { DEFAULT_INSTANCE_ID, PULL_TASK_UNASSIGNED_CHARACTER_ID } from '../../../core/types';

import { destroyDatabase, getDatabase } from '../../../stratix-database';

import { bootStratixService } from '../boot';
import { createStratixService } from '../stratix-service';
import { createServiceStorage, type ServiceStorage } from '../storage';

// ============================================================================
// 夹具
// ============================================================================

const T0 = Date.now();

/**
 * 临时根落在真正的系统 `/tmp`，不用 `os.tmpdir()`（理由见 default-sandbox-boot.test.ts 的
 * task_243 R5 注：OpenClaw 把 TMPDIR 指进另一个 git 工作区内部）。
 */
const SYSTEM_TMP_ROOT = '/tmp';

const noopLogger = (): void => { /* 测试里不往控制台喷 */ };

/** 一条任务行（character_tasks 表 —— service 专用拓扑里真实有写入的那张表）。 */
function taskRow(patch: Partial<PersistedTaskRecord> & { id: string }): PersistedTaskRecord {
  return {
    characterId: 'ch-a',
    prompt: '把基地东侧的补给线修好',
    status: 'completed',
    output: '补给线已修复。',
    createdAt: T0 + 1_000,
    startedAt: T0 + 2_000,
    endedAt: T0 + 60_000,
    ...patch,
  };
}

/** 轮询等异步链路落地（执行环 fire-and-forget；`project.enter` 是异步链）。 */
async function waitFor(check: () => boolean, label: string, timeoutMs = 10_000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error(`等待条件超时：${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** 假 transport 工厂：只记每次 spawn 的 prompt，立刻正常收尾（不调真 CLI）。 */
function makeRecordingTransport(): {
  createTransport: TaskTransportFactory;
  prompts: string[];
  spawnOptions: Array<SpawnOptions | undefined>;
} {
  const prompts: string[] = [];
  const spawnOptions: Array<SpawnOptions | undefined> = [];
  const createTransport: TaskTransportFactory = () => ({
    spawn: (prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> => {
      prompts.push(prompt);
      spawnOptions.push(options);
      return {
        [Symbol.asyncIterator]: async function* run(): AsyncGenerator<TransportEvent> {
          yield { type: 'message', text: 'ok' };
          yield { type: 'done', exitCode: 0, text: 'ok', sessionId: null };
        },
      };
    },
  });
  return { createTransport, prompts, spawnOptions };
}

/** 「claude-code 已装」的检出记录（生产由开机探测写入；这里显式写，走真实写入口）。 */
const CLAUDE_DETECTED = {
  kind: 'claude-code' as const,
  tier: 'T1' as const,
  installed: true,
  status: 'installed' as const,
  version: null,
  path: null,
};

// ============================================================================
// 真实重启路径：开机（大厅态）→ 进副本装载 → 交还任务泵
// ============================================================================

describe('service 开机恢复：合法 queued 任务重新交给任务泵（task_1796767995938_7）', () => {
  let root: string;
  let storage: ServiceStorage;
  let snapshotPath: string;

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-boot-requeue-'));
    // 真存储件（开库 + 任务相位落库）—— 与生产入口 gateway/index.ts 同一口径：任务收尾真的写库。
    storage = await createServiceStorage({ dataDir: root, logger: noopLogger });
    ensureGameSaveTables(getDatabase().getDatabase());
    // 快照档：一个角色（角色跨重启只认这份档）⇒ 「在档」的那条 queued 行归它。
    snapshotPath = path.join(root, 'world-snapshot.json');
    fs.writeFileSync(
      snapshotPath,
      JSON.stringify({
        version: 1,
        savedAt: T0,
        missions: [],
        characters: [
          {
            id: 'ch-a',
            name: '拾薪',
            agentKind: 'claude-code',
            persona: '干活的',
            level: 2,
            exp: 30,
            appearanceJson: null,
            bodyType: null,
            skinId: 'skin-default',
            externalSessionId: null,
            contextEnabled: true,
            createdAt: T0,
          },
        ],
      }),
      'utf8'
    );
  });

  afterAll(() => {
    destroyDatabase();
    fs.rmSync(root, { recursive: true, force: true });
  });

  afterEach(() => {
    resetBus();
  });

  const dbHandle = (): SqliteDatabaseLike =>
    getDatabase().getDatabase() as unknown as SqliteDatabaseLike;

  function boot(
    store: CoreStore,
    createTransport: TaskTransportFactory,
    logger: (line: string) => void = noopLogger,
  ): ReturnType<typeof bootStratixService> {
    return bootStratixService({
      store,
      db: getDatabase().getDatabase(),
      storage,
      snapshotPath,
      dataDir: root,
      detectAgents: false,
      logger,
      instanceRegistry: createInMemoryInstanceRegistry([
        {
          instanceId: DEFAULT_INSTANCE_ID,
          projectId: 'spx_sandbox',
          path: root,
          title: '默认沙盒',
          lastOpenedAt: T0,
          pinned: false,
          archived: false,
          status: 'idle',
          sandbox: true,
        },
        {
          instanceId: 'wsp_other',
          projectId: 'spx_other',
          path: path.join(root, 'other'),
          title: '副本 B',
          lastOpenedAt: T0,
          pinned: false,
          archived: false,
          status: 'idle',
        },
      ]),
      createTransport,
    });
  }

  test('角色在档的 queued 行在进副本装载后被执行一次（库行 queued → completed）；角色不在档的被 task_255 落 failed 且没被执行', async () => {
    const db = dbHandle();
    upsertTask(
      db,
      taskRow({
        id: 'task-requeue-live',
        prompt: '重启前就排在队列里的活',
        status: 'queued',
        output: '',
        startedAt: null,
        endedAt: null,
      }),
    );
    upsertTask(
      db,
      taskRow({
        id: 'task-requeue-gone',
        characterId: 'ch-gone',
        prompt: '角色都没了的幽灵排队任务',
        status: 'queued',
        output: '',
        startedAt: null,
        endedAt: null,
        instanceId: 'wsp_gone',
      }),
    );

    const store = createStore();
    store.setDetectedAgents([CLAUDE_DETECTED]);
    const transport = makeRecordingTransport();
    const lines: string[] = [];
    const booted = boot(store, transport.createTransport, (line) => lines.push(line));
    const statusOf = (taskId: string): string | undefined =>
      store.getState().tasks?.find((task) => task.id === taskId)?.status;

    try {
      // ===== task_255：角色不在档的那条开机即作废（同步对账 ⇒ boot 返回时结果已在手）=====
      expect(booted.orphanQueuedReconcile.reconciled).toBe(1);
      expect(booted.orphanQueuedReconcile.taskIds).toEqual(['task-requeue-gone']);
      expect(loadTaskById(db, 'task-requeue-gone')?.status).toBe('failed');

      // ===== 开机这一拍：大厅态，任务不进内存态 ⇒ 交还 0 条（如实，不假装已交还）=====
      expect(store.getState().activeInstanceId).toBeNull();
      expect(statusOf('task-requeue-live')).toBeUndefined();
      expect(transport.prompts).toHaveLength(0);
      expect(lines.some((line) => line.includes('开机重新入队'))).toBe(false);

      // ===== 进副本（重启后客户端重连的必经一步）：库里的 queued 行装载进 store =====
      emitCommand({ type: 'project.enter', instanceId: DEFAULT_INSTANCE_ID });
      await waitFor(() => store.getState().activeInstanceId === DEFAULT_INSTANCE_ID, '进入默认沙盒');

      // ===== 世界态恢复之后：合法 queued 任务被交还任务泵 ⇒ 执行一次、正常收尾、相位落库 =====
      await waitFor(() => statusOf('task-requeue-live') === 'completed', '重新入队的任务收尾');
      await new Promise((resolve) => setImmediate(resolve));
      expect(transport.prompts).toHaveLength(1);
      expect(transport.prompts[0]).toContain('重启前就排在队列里的活');
      expect(loadTaskById(db, 'task-requeue-live')?.status).toBe('completed');

      // 幽灵那条：库已是 failed，没进 transport。
      expect(transport.prompts.some((prompt) => prompt.includes('角色都没了的幽灵排队任务'))).toBe(false);
      expect(loadTaskById(db, 'task-requeue-gone')?.status).toBe('failed');

      // 审计：经 service 的 logger 出来的恰好一行，只出现任务 id。
      expect(lines.filter((line) => line.includes('开机重新入队'))).toEqual([
        '[task-service] 开机重新入队 1 条排队任务：task-requeue-live',
      ]);
    } finally {
      booted.stop();
    }
  });

  test('带 session 证据的 running 行开机转待续，定向交接后被泵接走并续用 session', async () => {
    const db = dbHandle();
    upsertTask(
      db,
      taskRow({
        id: 'task-restart-resume-boot',
        prompt: '重启后续接这一条',
        status: 'running',
        output: '',
        endedAt: null,
        sessionId: 'session-restart-resume-boot',
      }),
    );

    const store = createStore();
    store.setDetectedAgents([CLAUDE_DETECTED]);
    const transport = makeRecordingTransport();
    const booted = boot(store, transport.createTransport);

    try {
      const result = await booted.orphanReconcile;
      expect(result).toMatchObject({
        reconciled: 0,
        requeued: 1,
        requeuedTaskIds: ['task-restart-resume-boot'],
      });
      await waitFor(
        () => loadTaskById(db, 'task-restart-resume-boot')?.status === 'completed',
        '开机待续任务被泵执行并收尾',
      );

      expect(transport.prompts).toHaveLength(1);
      expect(transport.spawnOptions[0]?.sessionId).toBe('session-restart-resume-boot');
      expect(store.getState().tasks?.find((task) => task.id === 'task-restart-resume-boot')?.status)
        .toBe('completed');
    } finally {
      await booted.orphanReconcile;
      booted.stop();
    }
  });

  test('缺 session 证据的 running 行开机照旧 failed，结果分类为 reconciled_after_restart', async () => {
    const db = dbHandle();
    upsertTask(
      db,
      taskRow({
        id: 'task-restart-no-evidence',
        status: 'running',
        output: '',
        endedAt: null,
        sessionId: null,
      }),
    );

    const store = createStore();
    store.setDetectedAgents([CLAUDE_DETECTED]);
    const transport = makeRecordingTransport();
    const booted = boot(store, transport.createTransport);

    try {
      const result = await booted.orphanReconcile;
      expect(result).toMatchObject({
        reconciled: 1,
        taskIds: ['task-restart-no-evidence'],
        requeued: 0,
      });
      const record = loadTaskById(db, 'task-restart-no-evidence');
      expect(record?.status).toBe('failed');
      expect(taskFailureCode({ status: 'failed', output: record?.output ?? '' }))
        .toBe('reconciled_after_restart');
      expect(transport.prompts).toHaveLength(0);
    } finally {
      await booted.orphanReconcile;
      booted.stop();
    }
  });

  test('切走再切回不会重复执行：已收尾的行读回来是 completed，第二次装载不交还', async () => {
    const db = dbHandle();
    upsertTask(
      db,
      taskRow({
        id: 'task-requeue-once',
        prompt: '只该跑一次的活',
        status: 'queued',
        output: '',
        startedAt: null,
        endedAt: null,
      }),
    );

    const store = createStore();
    store.setDetectedAgents([CLAUDE_DETECTED]);
    const transport = makeRecordingTransport();
    const booted = boot(store, transport.createTransport);
    const statusOf = (taskId: string): string | undefined =>
      store.getState().tasks?.find((task) => task.id === taskId)?.status;

    try {
      emitCommand({ type: 'project.enter', instanceId: DEFAULT_INSTANCE_ID });
      await waitFor(() => statusOf('task-requeue-once') === 'completed', '首次装载后执行并收尾');
      expect(transport.prompts).toHaveLength(1);
      expect(loadTaskById(db, 'task-requeue-once')?.status).toBe('completed');

      emitCommand({ type: 'project.exit' });
      await waitFor(() => store.getState().activeInstanceId === null, '退出副本');
      emitCommand({ type: 'project.enter', instanceId: DEFAULT_INSTANCE_ID });
      await waitFor(() => store.getState().activeInstanceId === DEFAULT_INSTANCE_ID, '再次进入默认沙盒');
      await new Promise((resolve) => setImmediate(resolve));

      expect(statusOf('task-requeue-once')).toBe('completed');
      expect(transport.prompts).toHaveLength(1);
    } finally {
      booted.stop();
    }
  });

  test('退出副本（project.changed(null)）不是世界态恢复，不触发交还', async () => {
    const store = createStore();
    store.setDetectedAgents([CLAUDE_DETECTED]);
    const transport = makeRecordingTransport();
    const booted = boot(store, transport.createTransport);
    const taskService = booted.service.taskService;
    if (!taskService) throw new Error('执行环没接上');

    // spy 装在进副本**之前**：先钉「进入会触发」（否则下面的「退出不触发」是空绿），再钉退出。
    const requeue = jest.spyOn(taskService, 'requeueOnBoot');
    const callsAfterBoot = requeue.mock.calls.length;
    try {
      emitCommand({ type: 'project.enter', instanceId: DEFAULT_INSTANCE_ID });
      await waitFor(() => store.getState().activeInstanceId === DEFAULT_INSTANCE_ID, '进入默认沙盒');
      await new Promise((resolve) => setImmediate(resolve));
      expect(requeue.mock.calls.length).toBe(callsAfterBoot + 1);

      emitCommand({ type: 'project.exit' });
      await waitFor(() => store.getState().activeInstanceId === null, '退出副本');
      await new Promise((resolve) => setImmediate(resolve));

      // 退出那一下的 project.changed(null) 没有多调一次。
      expect(requeue.mock.calls.length).toBe(callsAfterBoot + 1);
      expect(transport.prompts).toHaveLength(0);
    } finally {
      requeue.mockRestore();
      booted.stop();
    }
  });

  test('拉取式任务的 queued 行（SAC A1）：装载后不交给旧泵（不开工、留在待领池），承接人不在档也不作废；认领一步到位且同步落盘', async () => {
    const db = dbHandle();
    upsertTask(
      db,
      taskRow({
        id: 'task-pull-pool',
        characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
        prompt: '# 待领的活\n\n给任务行加一列。',
        status: 'queued',
        output: '',
        startedAt: null,
        endedAt: null,
        source: 'pull',
        spec: { text: '给任务行加一列。', version: 1 },
        labels: { kind: 'code' },
        priority: 'P1',
        pipeline: { stage: 'queued', attempts: 0 },
      }),
    );
    upsertTask(
      db,
      taskRow({
        id: 'task-push-boot',
        prompt: '重启前就排在队列里的派单活',
        status: 'queued',
        output: '',
        startedAt: null,
        endedAt: null,
      }),
    );

    const store = createStore();
    store.setDetectedAgents([CLAUDE_DETECTED]);
    const transport = makeRecordingTransport();
    const lines: string[] = [];
    const booted = boot(store, transport.createTransport, (line) => lines.push(line));
    const taskService = booted.service.taskService;
    if (!taskService) throw new Error('执行环没接上');
    const statusOf = (taskId: string): string | undefined =>
      store.getState().tasks?.find((task) => task.id === taskId)?.status;

    try {
      // ===== 开机对账：占位承接人不在档，但拉取式任务不算孤儿（它本来就没归谁）=====
      expect(booted.orphanQueuedReconcile.reconciled).toBe(0);
      expect(loadTaskById(db, 'task-pull-pool')?.status).toBe('queued');

      // ===== 进副本：两条 queued 行都装载进 store；交还任务泵的只有派单那条 =====
      emitCommand({ type: 'project.enter', instanceId: DEFAULT_INSTANCE_ID });
      await waitFor(() => store.getState().activeInstanceId === DEFAULT_INSTANCE_ID, '进入默认沙盒');
      await waitFor(() => statusOf('task-push-boot') === 'completed', '派单任务收尾');
      await new Promise((resolve) => setImmediate(resolve));

      expect(transport.prompts).toHaveLength(1);
      expect(transport.prompts[0]).toContain('重启前就排在队列里的派单活');
      expect(statusOf('task-pull-pool')).toBe('queued');
      expect(store.getState().tasks?.find((task) => task.id === 'task-pull-pool')).toMatchObject({
        status: 'queued',
        source: 'pull',
        pipeline: { stage: 'queued' },
      });
      expect(store.getState().tasks?.find((task) => task.id === 'task-pull-pool')?.claim).toBeUndefined();
      expect(loadTaskById(db, 'task-pull-pool')?.status).toBe('queued');
      expect(lines.filter((line) => line.includes('开机重新入队'))).toEqual([
        '[task-service] 开机重新入队 1 条排队任务：task-push-boot',
      ]);

      // ===== 认领（worker 自报、无票）：一步到位 + 同步落盘 =====
      // 此前的防抖保存先落定，免得把「防抖落盘」误当成「同步落盘」。
      await new Promise((resolve) => setTimeout(resolve, 300));
      const dbFile = path.join(root, 'stratix.db.sqlite');
      const diskBefore = fs.readFileSync(dbFile);
      expect(diskBefore.includes(Buffer.from('worker-boot'))).toBe(false);

      const pending = taskService.claimPullTask({ workerId: 'worker-boot' });
      // 同步段一返回（promise 还没 await）：盘上的库文件已经是认领后的。
      const diskAfter = fs.readFileSync(dbFile);
      expect(diskAfter.equals(diskBefore)).toBe(false);
      expect(diskAfter.includes(Buffer.from('worker-boot'))).toBe(true);

      expect(await pending).toMatchObject({
        ok: true,
        receipt: {
          task_id: 'task-pull-pool',
          identity: 'driver-fallback',
          worker_id: 'worker-boot',
          claim_epoch: 1,
          scope_token: null,
        },
      });
      expect(statusOf('task-pull-pool')).toBe('running');
      expect(loadTaskById(db, 'task-pull-pool')).toMatchObject({
        status: 'running',
        source: 'pull',
        claim: { workerId: 'worker-boot', epoch: 1 },
        pipeline: { stage: 'implementing', attempts: 1 },
      });
      // 认领不开工：旧泵照旧没碰它。
      expect(transport.prompts).toHaveLength(1);
    } finally {
      booted.stop();
    }
  });

  // ===== 账本投影跟写（SAC FIX6 · L1-M1）：开机孤儿对账的旁路写不再漏投影 =====

  test('开机对账把 running 行落 failed 时，账本投影同拍跟上（修前旁路写漏同步 ⇒ md 不存在/停旧相位）', async () => {
    const db = dbHandle();
    // 重启前卡在 running 的行：开机对账（②-b）要把它落 failed —— 这条写**不经 persistTask**，
    //   修前 storage 的投影跟写覆盖不到它 ⇒ <dataDir>/ledger/tasks/<id>.md 不会出现。
    upsertTask(
      db,
      taskRow({
        id: 'task-ledger-orphan',
        prompt: '重启前中断的活',
        status: 'running',
        output: '',
        startedAt: T0,
        endedAt: null,
      }),
    );

    const store = createStore();
    store.setDetectedAgents([CLAUDE_DETECTED]);
    const booted = boot(store, makeRecordingTransport().createTransport);

    try {
      // 库行终态不变量（既有行为）：同步段在 boot 返回前已落。
      expect(loadTaskById(db, 'task-ledger-orphan')?.status).toBe('failed');

      // 反例断言（SAC FIX6 · L1-M1）：投影 md 同拍出现，相位 = failed、正文带结局行。
      //   同步段的投影跟写在 bootStratixService 返回前就发生；waitFor 兜住异步调度抖动。
      //   W3 分域：该行无 instanceId ⇒ 投影落缺省项目域（projects/stratix）。
      const ledgerFile = path.join(root, 'ledger', 'projects', 'stratix', 'tasks', 'task-ledger-orphan.md');
      await waitFor(() => fs.existsSync(ledgerFile), '账本投影 md 落位');
      const content = fs.readFileSync(ledgerFile, 'utf8');
      expect(content).toContain('# task-ledger-orphan');
      expect(content).toContain('- phase: failed');
      expect(content).toContain('- outcome failed at=');
    } finally {
      booted.stop();
    }
  });
});

// ============================================================================
// 组合根接线：taskService.start() 之后紧接着交还
// ============================================================================

describe('service 组合根接线：执行环订阅之后立刻交还已有的 queued 任务（task_1796767995938_7）', () => {
  const temps: string[] = [];

  afterEach(() => {
    resetBus();
    for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  test('传入的 store 已含 queued 任务（世界态已恢复、执行环还没起）⇒ 组合根一建好就交还，只执行一次', async () => {
    const store = createStore();
    store.setState((state) => ({
      ...state,
      characters: [
        {
          id: 'ch-wired',
          name: '接线角色',
          persona: '冷静的战术分析师。',
          level: 1,
          experience: 0,
          agentKind: 'claude-code',
          skinId: null,
          externalSessionId: null,
        },
      ],
      detectedAgents: [CLAUDE_DETECTED],
      units: [],
    }));
    // 「世界态已恢复、执行环还没起」：真 task manager 派一条 ⇒ 它停在 store 的 queued
    //   （总线上没人接 task.queued）。这条任务此后不会再有 task.queued 事件。
    const seeded = createTaskManager({
      store,
      now: () => T0,
      createId: (prefix) => `${prefix}_left-in-queue`,
    }).assignTask({ characterId: 'ch-wired', prompt: '开机前就排在队列里的活' });
    if (!seeded) throw new Error('派发失败');
    expect(seeded.status).toBe('queued');

    const dataDir = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-requeue-wired-'));
    temps.push(dataDir);
    const transport = makeRecordingTransport();
    const service = createStratixService({
      store,
      taskExecution: { createTransport: transport.createTransport, dataDir },
    });
    try {
      await waitFor(
        () => store.getState().tasks?.find((task) => task.id === seeded.id)?.status === 'completed',
        '开机重新入队的任务执行并收尾',
      );
      await new Promise((resolve) => setImmediate(resolve));
      expect(transport.prompts).toHaveLength(1);
      expect(transport.prompts[0]).toContain('开机前就排在队列里的活');
    } finally {
      service.stop();
    }
  });
});
