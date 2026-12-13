/**
 * 排队任务可解释（task_1797177269497_6）的守卫测试。
 *
 * 现场（2026-12-07 真机）：给正在干活的观澜派一单 ⇒ 回执 status=queued，
 *   而信封里没有任何字段说**它在等谁**（真因是每角色并发 1，角色被占着）。
 *   副驾只能靠猜，分不清「角色忙（会自己出队）」/「依赖没满足（要人管）」/
 *   「没人会来出队它」。
 *
 * 这里钉住四件事：
 *   ① 角色忙 ⇒ queueReason=character_busy + blockingTaskId 指占位任务 + queueWaitMs 随时钟涨；
 *      且**占位任务结束后这条照常出队**（判据不许把队列卡死）。
 *   ② 依赖没满足 ⇒ queueReason=dependency_not_ready + 说得出缺哪条依赖。
 *   ③ 副本没进入 ⇒ queueReason=instance_not_ready + 说得出缺哪本副本。
 *   ④ 派单后从未出队、滞留超阈值（task_263 那种残单）⇒ queueReason=unknown。
 *   ⑤ 出队守门与读口投影**共用同一份判据**（源码引用可证 + 判据只有一处定义）。
 */

import * as fs from 'fs';
import * as path from 'path';

import { mkdtemp, rm } from 'fs/promises';
import os from 'os';

import { Database } from '@/stratix-database/sqlite-adapter';

import { resetBus } from '../../core/bus';
import { createStore, type CoreStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import { QUEUE_REASON_UNKNOWN_THRESHOLD_MS } from '../../core/task';
import type {
  AgentKind,
  CharacterTask,
  CharacterView,
  DetectedAgent,
  MissionView,
  WorldState,
} from '../../core/types';
import type { SpawnOptions, TransportEvent } from '../services/cli-transport/transport';
import {
  ensureCharacterTasksTable,
  upsertTask,
  type PersistedTaskRecord,
} from '../services/persistence/task-record-dao';
import { createTaskService, type TaskPersistRecord, type TaskTransportFactory } from '../services/task-service';
import { createNodeTaskResultService } from '../services/task-result-node';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const temps: string[] = [];

async function temp(prefix: string): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), prefix));
  temps.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

// ============================================================================
// 读口夹具：真实 SQLite + 真实 store
// ============================================================================

function persisted(patch: Partial<PersistedTaskRecord> & Pick<PersistedTaskRecord, 'id'>): PersistedTaskRecord {
  return {
    characterId: 'ch_1',
    prompt: `任务 ${patch.id}`,
    status: 'queued',
    output: '',
    createdAt: Date.now(),
    startedAt: null,
    endedAt: null,
    instanceId: 'wsp_sandbox',
    ...patch,
  };
}

function coreTask(patch: Partial<CharacterTask> & Pick<CharacterTask, 'id'>): CharacterTask {
  return {
    characterId: 'ch_1',
    prompt: `任务 ${patch.id}`,
    status: 'queued',
    createdAt: Date.now(),
    startedAt: null,
    endedAt: null,
    output: '',
    ...patch,
  };
}

function mission(patch: Partial<MissionView> & Pick<MissionView, 'id'>): MissionView {
  return {
    title: `编组任务 ${patch.id}`,
    phase: 'pending',
    unitIds: [],
    createdAt: Date.now(),
    ...patch,
  };
}

interface ReadHarness {
  readonly service: ReturnType<typeof createNodeTaskResultService>;
  readonly db: Database;
}

/** 起一套读口：真实账本（SQLite）+ 真实世界态（store）。 */
async function makeReadHarness(options: {
  readonly rows: readonly PersistedTaskRecord[];
  readonly tasks?: readonly CharacterTask[];
  readonly missions?: readonly MissionView[];
  readonly activeInstanceId?: string | null;
}): Promise<ReadHarness> {
  const dataDir = await temp('stratix-queue-data-');
  const db = new Database(path.join(dataDir, 'tasks.sqlite'));
  await db.initialize();
  ensureCharacterTasksTable(db);
  for (const row of options.rows) upsertTask(db, row);
  const store: CoreStore = createStore();
  store.setState((state) => ({
    ...state,
    tasks: [...(options.tasks ?? [])],
    missions: [...(options.missions ?? [])],
    ...(options.activeInstanceId !== undefined ? { activeInstanceId: options.activeInstanceId } : {}),
  }));
  return { service: createNodeTaskResultService({ db, dataDir, store }), db };
}

// ============================================================================
// 任务泵夹具（照 task-service-boot-requeue.test.ts 的写法：假 transport + 真 store / 真 manager）
// ============================================================================

const alpha: CharacterView = {
  id: 'ch-a',
  name: '阿尔法',
  persona: '冷静的战术分析师。',
  level: 1,
  experience: 0,
  agentKind: 'claude-code',
  skinId: null,
  externalSessionId: null,
};

const detectedClaude: DetectedAgent = {
  kind: 'claude-code',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '2.1.0',
  path: '/usr/local/bin/claude',
};

const DONE: TransportEvent = { type: 'done', exitCode: 0, text: 'ok', sessionId: null };

interface SpawnRecord {
  readonly prompt: string;
  readonly kind: AgentKind;
  readonly options?: SpawnOptions;
}

type Script = (record: SpawnRecord) => AsyncGenerator<TransportEvent>;

function scripted(...events: TransportEvent[]): Script {
  return async function* script(): AsyncGenerator<TransportEvent> {
    for (const event of events) yield event;
  };
}

/** 挂起脚本：先吐 head，等外部 release 再吐 tail（把执行「卡在半路」验并发纪律）。 */
function gated(head: TransportEvent[], tail: TransportEvent[] = []): {
  script: Script;
  release(): void;
} {
  let resolveRelease: () => void = () => { /* 占位，start 后替换 */ };
  const released = new Promise<void>((resolve) => {
    resolveRelease = resolve;
  });
  const script: Script = async function* script(): AsyncGenerator<TransportEvent> {
    for (const event of head) yield event;
    await released;
    for (const event of tail) yield event;
  };
  return { script, release: () => resolveRelease() };
}

function makeFactory(scripts: Script[]): { factory: TaskTransportFactory; calls: SpawnRecord[] } {
  const calls: SpawnRecord[] = [];
  let index = 0;
  const factory: TaskTransportFactory = (kind: AgentKind) => ({
    spawn: (prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> => {
      calls.push({ prompt, kind, options });
      const script = scripts[Math.min(index, scripts.length - 1)];
      index += 1;
      const run = script(calls[calls.length - 1]!);
      return { [Symbol.asyncIterator]: () => run };
    },
  });
  return { factory, calls };
}

interface PumpHarness {
  readonly service: ReturnType<typeof createTaskService>;
  readonly manager: ReturnType<typeof createTaskManager>;
  readonly store: CoreStore;
  readonly calls: SpawnRecord[];
  /** 落库口收到的任务快照（真机就是这样落的账本行）。 */
  persistedRecords(): readonly TaskPersistRecord[];
  start(): void;
  seed(characterId: string, prompt: string): CharacterTask;
  statusOf(taskId: string): CharacterTask['status'] | undefined;
}

const pumpStops: Array<() => void> = [];

function makePumpHarness(scripts: Script[]): PumpHarness {
  resetBus();
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [alpha],
    detectedAgents: [detectedClaude],
    units: [],
  }));
  const manager = createTaskManager({
    store,
    now: () => Date.now(),
    createId: (prefix) => `${prefix}_${Math.random().toString(36).slice(2, 8)}`,
  });
  const { factory, calls } = makeFactory(scripts);
  const persisted: TaskPersistRecord[] = [];
  const service = createTaskService({
    getState: () => store.getState(),
    createTransport: factory,
    taskManager: manager,
    persistTask: (record) => {
      persisted.push(record);
    },
    logger: () => { /* 本用例不看日志 */ },
  });
  return {
    service,
    manager,
    store,
    calls,
    persistedRecords: () => persisted,
    start: () => {
      pumpStops.push(service.start());
    },
    seed: (characterId, prompt) => {
      const task = manager.assignTask({ characterId, prompt });
      if (!task) throw new Error(`派发失败：${characterId} / ${prompt}`);
      return task;
    },
    statusOf: (taskId) => store.getState().tasks?.find((task) => task.id === taskId)?.status,
  };
}

async function flush(times = 24): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error(`等待超时：${label}`);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

afterEach(() => {
  pumpStops.splice(0).forEach((stop) => stop());
  resetBus();
});

// ============================================================================
// 用例
// ============================================================================

describe('排队任务可解释：queueReason / blockingTaskId / queueWaitMs', () => {
  it('① 角色执行位被占 ⇒ character_busy + 说得出占着谁 + 等了多久随时钟涨', async () => {
    const createdAt = Date.now() - 5_000;
    const harness = await makeReadHarness({
      rows: [persisted({ id: 'task_waiting', createdAt })],
      tasks: [
        coreTask({
          id: 'task_occupying',
          characterId: 'ch_1',
          status: 'running',
          startedAt: createdAt + 100,
        }),
      ],
      activeInstanceId: 'wsp_sandbox',
    });

    const first = await harness.service.get('task_waiting');
    expect(first?.status).toBe('queued');
    expect(first?.queueReason).toBe('character_busy');
    expect(first?.blockingTaskId).toBe('task_occupying');
    expect(first?.queueWaitMs).toBeGreaterThan(4_000);

    await new Promise((resolve) => setTimeout(resolve, 30));
    const second = await harness.service.get('task_waiting');
    expect(second?.queueWaitMs).toBeGreaterThan(first!.queueWaitMs!);
    // 等待时长就是「入队到现在」，不编数。
    expect(Math.abs(second!.queueWaitMs! - (Date.now() - createdAt))).toBeLessThan(5_000);
    harness.db.close();
  });

  it('② 依赖没满足 ⇒ dependency_not_ready + 说得出缺哪条依赖', async () => {
    const harness = await makeReadHarness({
      rows: [persisted({ id: 'task_pull', source: 'pull', missionId: 'mission_1' })],
      missions: [
        mission({ id: 'mission_1', dependsOn: ['mission_0'] }),
        mission({ id: 'mission_0', phase: 'pending' }),
      ],
      activeInstanceId: 'wsp_sandbox',
    });

    const result = await harness.service.get('task_pull');
    expect(result?.status).toBe('queued');
    expect(result?.queueReason).toBe('dependency_not_ready');
    expect(result?.missingDependencyIds).toEqual(['mission_0']);
    expect(result?.blockingTaskId).toBeNull();
    harness.db.close();
  });

  it('③ 副本没进入 ⇒ instance_not_ready + 说得出缺哪本副本', async () => {
    const harness = await makeReadHarness({
      rows: [persisted({ id: 'task_elsewhere', instanceId: 'wsp_other' })],
      activeInstanceId: 'wsp_sandbox',
    });

    const result = await harness.service.get('task_elsewhere');
    expect(result?.status).toBe('queued');
    expect(result?.queueReason).toBe('instance_not_ready');
    expect(result?.missingInstanceId).toBe('wsp_other');
    harness.db.close();
  });

  it('④ 派单后从未出队、滞留超阈值（task_263 那种残单）⇒ unknown', async () => {
    const createdAt = Date.now() - QUEUE_REASON_UNKNOWN_THRESHOLD_MS - 60_000;
    const harness = await makeReadHarness({
      rows: [persisted({ id: 'task_stuck', createdAt })],
      activeInstanceId: 'wsp_sandbox',
    });

    const result = await harness.service.get('task_stuck');
    expect(result?.status).toBe('queued');
    expect(result?.queueReason).toBe('unknown');
    expect(result?.queueWaitMs).toBeGreaterThan(QUEUE_REASON_UNKNOWN_THRESHOLD_MS);
    expect(result?.blockingTaskId).toBeNull();
    harness.db.close();
  });

  it('⑤ 出队守门与读口投影共用同一份判据（源码引用可证）', () => {
    const gate = fs.readFileSync(path.join(REPO_ROOT, 'src/app/services/task-service.ts'), 'utf8');
    const projection = fs.readFileSync(path.join(REPO_ROOT, 'src/app/services/task-result-node.ts'), 'utf8');
    const barrel = fs.readFileSync(path.join(REPO_ROOT, 'src/core/task/index.ts'), 'utf8');
    const shared = path.join(REPO_ROOT, 'src/core/task/queue-reason.ts');

    // 两边都从 core/task 这个出口取同一份判据。
    expect(gate).toMatch(/import\s*\{[^}]*taskQueueReasonOf[^}]*\}\s*from\s*'\.\.\/\.\.\/core\/task'/);
    expect(projection).toMatch(/import\s*\{[^}]*taskQueueReasonOf[^}]*\}\s*from\s*'\.\.\/\.\.\/core\/task'/);
    expect(barrel).toContain("export * from './queue-reason'");
    // 守门**真的**用它的结论决定出不出队（不是import了不用）。
    expect(gate).toContain('queueHoldReasonOf(head).reason === \'character_busy\'');
    expect(gate).toMatch(/queueHoldReasonOf\s*=\s*\(task: CharacterTask\)[\s\S]*?taskQueueReasonOf\(/);
    // 判据只有一处定义（契约单一事实源）。
    const definitions = fs.readdirSync(path.join(REPO_ROOT, 'src'), { recursive: true, encoding: 'utf8' })
      .filter((name) => name.endsWith('.ts') && !name.includes('__tests__') && !name.endsWith('.test.ts'))
      .map((name) => path.join(REPO_ROOT, 'src', name))
      .filter((file) => fs.readFileSync(file, 'utf8').includes('export function taskQueueReasonOf'));
    expect(definitions).toEqual([shared]);
  });

  it('⑥ 角色忙时排队的任务不出队；占位任务结束后照常出队（判据不许把队列卡死）', async () => {
    const gate = gated([{ type: 'message', text: '开工' }], [DONE]);
    const harness = makePumpHarness([gate.script, scripted(DONE)]);
    harness.start();

    const running = harness.seed('ch-a', '占着执行位的那条');
    await waitFor(() => harness.statusOf(running.id) === 'running', '第一条开跑');
    expect(harness.calls).toHaveLength(1);

    const waiting = harness.seed('ch-a', '排在后面的那条');
    await flush();
    // 角色被占着 ⇒ 第二条还排在队里（没进 transport）。
    expect(harness.statusOf(waiting.id)).toBe('queued');
    expect(harness.calls).toHaveLength(1);

    // —— 真机现场（2026-12-07）：这条排队任务在信封里说不清在等谁 ——
    //   现在读口能说：角色执行位被占，占着的是第一条。
    const dataDir = await temp('stratix-queue-pump-');
    const db = new Database(path.join(dataDir, 'tasks.sqlite'));
    await db.initialize();
    ensureCharacterTasksTable(db);
    for (const record of harness.persistedRecords()) {
      upsertTask(db, {
        id: record.id,
        characterId: record.characterId,
        prompt: record.prompt,
        status: record.status,
        output: record.output,
        createdAt: record.createdAt,
        startedAt: record.startedAt,
        endedAt: record.endedAt,
        instanceId: record.instanceId ?? null,
        ...(record.source ? { source: record.source } : {}),
      });
    }
    const reader = createNodeTaskResultService({ db, dataDir, store: harness.store });
    const envelope = await reader.get(waiting.id);
    expect(envelope?.status).toBe('queued');
    expect(envelope?.queueReason).toBe('character_busy');
    expect(envelope?.blockingTaskId).toBe(running.id);
    expect(envelope?.queueWaitMs).toBeGreaterThanOrEqual(0);

    // 占位任务结束后 ⇒ 排队的那条照常出队（判据不卡队列）。
    gate.release();
    await waitFor(() => harness.statusOf(waiting.id) === 'completed', '第二条出队收尾');
    expect(harness.calls).toHaveLength(2);
    expect(harness.calls[1]?.prompt).toContain('排在后面的那条');
    db.close();
  });
});
