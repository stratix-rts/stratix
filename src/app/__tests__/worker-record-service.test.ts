import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { emitWorldEvent, onWorldEvent, resetBus } from '../../core/bus';
import type { CharacterTask, CharacterView, MissionView, WorldEvent } from '../../core/types';

import type { TaskResultEnvelope } from '../services/task-result';
import { computeWorkerRecord, type WorkerRecordSample } from '../services/worker-record';
import {
  createWorkerRecordSample,
  createWorkerRecordService,
  WORKER_RECORD_STALE_INTERVAL_MS,
  type WorkerRecordServiceDeps,
} from '../services/worker-record-service';
import {
  createNodeWorkerRecordStore,
  WORKER_RECORD_FILENAME,
  WORKER_RECORD_SAMPLE_CAP,
  WORKER_RECORD_STALE_AFTER_MS,
  type WorkerRecordFile,
  type WorkerRecordStore,
} from '../services/worker-record-store-node';

const NOW = Date.parse('2026-12-13T12:00:00.000Z');
const CHARACTER_ID = 'char_huilan';
const tempDirs: string[] = [];
let cleanups: (() => void)[] = [];

beforeEach(() => {
  resetBus();
  cleanups = [];
});

afterEach(async () => {
  cleanups.forEach((cleanup) => cleanup());
  resetBus();
  jest.useRealTimers();
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-worker-record-'));
  tempDirs.push(dir);
  return dir;
}

function sample(index: number, patch: Partial<WorkerRecordSample> = {}): WorkerRecordSample {
  return {
    taskId: `task_${index}`,
    status: 'completed',
    failureCode: null,
    firstAttemptPassed: true,
    reworkRounds: 0,
    outOfScope: false,
    timedOut: false,
    durationMs: 200,
    kind: 'bugfix',
    model: 'kimi',
    endedAt: new Date(NOW + index * 60_000).toISOString(),
    ...patch,
  };
}

function task(patch: Partial<CharacterTask> = {}): CharacterTask {
  return {
    id: 'task_1',
    characterId: CHARACTER_ID,
    prompt: '修复重连缺陷',
    status: 'completed',
    createdAt: NOW - 2_000,
    startedAt: NOW - 1_000,
    endedAt: NOW,
    output: 'done',
    missionId: 'mission_1',
    labels: { kind: 'bugfix' },
    ...patch,
  };
}

function mission(patch: Partial<MissionView> = {}): MissionView {
  return {
    id: 'mission_1',
    title: '修复断线重连缺陷',
    phase: 'running',
    unitIds: [],
    createdAt: NOW - 3_000,
    ...patch,
  };
}

function character(): CharacterView {
  return {
    id: CHARACTER_ID,
    name: '绘岚',
    persona: '像素美术',
    level: 3,
    experience: 450,
    agentKind: 'kimi',
  };
}

function result(patch: Partial<TaskResultEnvelope> = {}): TaskResultEnvelope {
  return {
    taskId: 'task_1',
    characterId: CHARACTER_ID,
    instanceId: null,
    driver: null,
    status: 'completed',
    failureCode: null,
    workspace: null,
    changes: { files: [], untracked: [] },
    verification: {
      command: 'npm test',
      exitCode: 0,
      passed: 1,
      failed: 0,
      skipped: 0,
      logPath: null,
    },
    writeScope: {
      status: 'passed',
      allowedPaths: ['src/**'],
      forbiddenPaths: [],
      violations: [],
      auditPath: '/audit/delivery.json',
    },
    g2: {
      status: 'passed',
      failureCode: null,
      baseCommit: 'base',
      headCommit: 'head',
      changes: ['src/a.ts'],
      verification: [],
      auditPath: '/audit/delivery.json',
    },
    postMortem: null,
    artifacts: { reportPath: null, rescueDir: null, diffPath: null, sessionLogPath: null },
    dependsOn: [],
    blockedBy: null,
    segments: [],
    evaluation: null,
    createdAt: NOW - 2_000,
    startedAt: NOW - 1_000,
    endedAt: NOW,
    ...patch,
  };
}

function state(missions: MissionView[] = [mission()]): Pick<WorkerRecordServiceDeps, 'getState'> {
  return { getState: () => ({ characters: [character()], missions }) };
}

async function readState(dataDir: string): Promise<WorkerRecordFile> {
  return JSON.parse(await fs.readFile(path.join(dataDir, WORKER_RECORD_FILENAME), 'utf8')) as WorkerRecordFile;
}

async function seed(dataDir: string, samples: readonly WorkerRecordSample[]): Promise<void> {
  const state: WorkerRecordFile = {
    version: 1,
    characters: {
      [CHARACTER_ID]: {
        samples,
        record: computeWorkerRecord(CHARACTER_ID, samples),
      },
    },
  };
  await fs.writeFile(path.join(dataDir, WORKER_RECORD_FILENAME), `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

describe('WorkerRecord 终态事件与样本映射', () => {
  it('终态事件追加样本、重算 record，并以临时文件 + rename 原子落盘 version 1', async () => {
    const dataDir = await tempDir();
    const recordStore = createNodeWorkerRecordStore({ dataDir });
    const service = createWorkerRecordService({
      recordStore,
      getTaskResult: async () => result(),
      ...state(),
      now: () => NOW,
    });
    cleanups.push(service.start());
    const rename = jest.spyOn(fs, 'rename');
    try {
      emitWorldEvent({ type: 'task.completed', task: task() });
      await service.flush();

      const persisted = await readState(dataDir);
      expect(persisted.version).toBe(1);
      expect(persisted.characters[CHARACTER_ID]?.samples).toEqual([
        expect.objectContaining({
          taskId: 'task_1',
          status: 'completed',
          firstAttemptPassed: true,
          outOfScope: false,
          timedOut: false,
          durationMs: 1_000,
          kind: 'bugfix',
          model: 'kimi',
          endedAt: new Date(NOW).toISOString(),
        }),
      ]);
      expect(persisted.characters[CHARACTER_ID]?.record).toMatchObject({
        characterId: CHARACTER_ID,
        window: { lastN: 20 },
        samples: 1,
        firstPassRate: 1,
        avgDurationMs: 1_000,
        model: 'kimi',
        updatedAt: new Date(NOW).toISOString(),
        stale: false,
      });
      const target = path.join(dataDir, WORKER_RECORD_FILENAME);
      expect(rename.mock.calls.some(([temporary, destination]) =>
        path.dirname(String(temporary)) === dataDir && String(temporary).endsWith('.tmp') && destination === target
      )).toBe(true);
      expect(await fs.readdir(dataDir)).toEqual([WORKER_RECORD_FILENAME]);
    } finally {
      rename.mockRestore();
    }
  });

  it('逐字段映射真实反证；结果信封 agentKind 优先，无编组任务归 other', () => {
    const failedTask = {
      ...task({
        status: 'failed',
        output: '执行超时：超过上限',
        spec: { text: 'SPEC', version: 3 },
        labels: { kind: 'tests', requires: ['db:sqlite'] },
      }),
      agentKind: 'task-agent',
    };
    const failedResult = {
      ...result({
        status: 'failed',
        failureCode: 'timeout',
        writeScope: {
          status: 'failed',
          allowedPaths: ['src/**'],
          forbiddenPaths: [],
          violations: ['outside.ts'],
          auditPath: '/audit/delivery.json',
        },
        g2: {
          status: 'failed',
          failureCode: 'verification_failed',
          baseCommit: 'base',
          headCommit: 'head',
          changes: ['outside.ts'],
          verification: [],
          auditPath: '/audit/delivery.json',
        },
      }),
      agentKind: 'result-agent',
    };

    expect(createWorkerRecordSample({
      task: failedTask,
      result: failedResult,
      state: { characters: [character()], missions: [mission()] },
      now: NOW,
    })).toEqual({
      taskId: 'task_1',
      status: 'failed',
      failureCode: 'timeout',
      firstAttemptPassed: false,
      reworkRounds: 2,
      outOfScope: true,
      timedOut: true,
      durationMs: 1_000,
      kind: 'tests',
      model: 'result-agent',
      endedAt: new Date(NOW).toISOString(),
    });

    const standalone = createWorkerRecordSample({
      task: task({ id: 'task_2', missionId: null, labels: { kind: 'ui' }, spec: undefined }),
      result: null,
      state: { characters: [character()], missions: [] },
      now: NOW,
    });
    expect(standalone).toMatchObject({
      taskId: 'task_2',
      firstAttemptPassed: true,
      reworkRounds: 0,
      kind: 'other',
      model: 'kimi',
    });
  });
});

describe('WorkerRecord Node 持久化', () => {
  it('追加第 51 条后按 endedAt 保留最近 50 条', async () => {
    const dataDir = await tempDir();
    const samples = Array.from({ length: 50 }, (_, index) => sample(index));
    await seed(dataDir, samples);
    const store = createNodeWorkerRecordStore({ dataDir });

    await store.appendSample(CHARACTER_ID, sample(50), NOW + 50 * 60_000);

    const persisted = await readState(dataDir);
    const saved = persisted.characters[CHARACTER_ID]?.samples;
    expect(saved).toHaveLength(WORKER_RECORD_SAMPLE_CAP);
    expect(saved?.[0]?.taskId).toBe('task_1');
    expect(saved?.[49]?.taskId).toBe('task_50');
    expect(saved?.some((item) => item.taskId === 'task_0')).toBe(false);
  });

  it('持久化重算仍只聚合最近 20 条，旧失败与越界样本不混入窗口', async () => {
    const dataDir = await tempDir();
    const samples = Array.from({ length: 25 }, (_, index) => sample(index, index < 5
      ? {
          firstAttemptPassed: false,
          outOfScope: true,
          timedOut: true,
          durationMs: 99_999,
          reworkRounds: 4,
        }
      : {}));
    await seed(dataDir, samples);
    const store = createNodeWorkerRecordStore({ dataDir });

    await store.appendSample(CHARACTER_ID, sample(25), NOW + 25 * 60_000);

    const record = (await readState(dataDir)).characters[CHARACTER_ID]?.record;
    expect(record).toMatchObject({
      window: { lastN: 20 },
      samples: 20,
      firstPassRate: 1,
      avgReworkRounds: 0,
      outOfScopeCount: 0,
      timeoutCount: 0,
      avgDurationMs: 200,
    });
  });

  it('损坏 JSON 整份降级为空，并且同一实例只告警一次', async () => {
    const dataDir = await tempDir();
    await fs.writeFile(path.join(dataDir, WORKER_RECORD_FILENAME), '{broken', 'utf8');
    const lines: string[] = [];
    const store = createNodeWorkerRecordStore({ dataDir, logger: (line) => lines.push(line) });

    await store.appendSample(CHARACTER_ID, sample(1), NOW);
    expect((await readState(dataDir)).characters[CHARACTER_ID]?.samples.map((item) => item.taskId)).toEqual(['task_1']);
    await store.appendSample(CHARACTER_ID, sample(2), NOW);

    expect((await readState(dataDir)).characters[CHARACTER_ID]?.samples.map((item) => item.taskId)).toEqual([
      'task_1',
      'task_2',
    ]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(WORKER_RECORD_FILENAME);
  });

  it('最近样本超过 7 天阈值 ⇒ stale=true 并落盘', async () => {
    const dataDir = await tempDir();
    await seed(dataDir, [sample(0, { endedAt: new Date(NOW - WORKER_RECORD_STALE_AFTER_MS - 1).toISOString() })]);
    const store = createNodeWorkerRecordStore({ dataDir });

    await store.markStale(NOW);

    expect((await readState(dataDir)).characters[CHARACTER_ID]?.record).toMatchObject({
      stale: true,
      updatedAt: new Date(NOW).toISOString(),
    });
  });

  it('最近样本未超阈值 ⇒ 不标 stale，也不重写文件', async () => {
    const dataDir = await tempDir();
    await seed(dataDir, [sample(0, { endedAt: new Date(NOW - WORKER_RECORD_STALE_AFTER_MS + 1).toISOString() })]);
    const filePath = path.join(dataDir, WORKER_RECORD_FILENAME);
    const before = await fs.readFile(filePath, 'utf8');
    const store = createNodeWorkerRecordStore({ dataDir });

    await store.markStale(NOW);

    expect((await readState(dataDir)).characters[CHARACTER_ID]?.record.stale).toBe(false);
    expect(await fs.readFile(filePath, 'utf8')).toBe(before);
  });
});

describe('WorkerRecord 生命周期与旁路纪律', () => {
  it('60 秒定时器只触发 stale 检查，stop 后不再触发', async () => {
    jest.useFakeTimers();
    const markStale = jest.fn(async () => undefined);
    const recordStore: WorkerRecordStore = {
      appendSample: jest.fn(),
      markStale,
    };
    const service = createWorkerRecordService({
      recordStore,
      getTaskResult: async () => null,
      ...state(),
      now: () => NOW,
    });
    const stop = service.start();
    cleanups.push(stop);

    await jest.advanceTimersByTimeAsync(WORKER_RECORD_STALE_INTERVAL_MS);
    await service.flush();
    expect(markStale).toHaveBeenCalledTimes(1);
    expect(markStale).toHaveBeenCalledWith(NOW);

    stop();
    await jest.advanceTimersByTimeAsync(WORKER_RECORD_STALE_INTERVAL_MS * 2);
    expect(markStale).toHaveBeenCalledTimes(1);
  });

  it('重算落盘抛错只记日志，不阻断终态事件主流程', async () => {
    const lines: string[] = [];
    const recordStore: WorkerRecordStore = {
      appendSample: jest.fn(async () => { throw new Error('disk full'); }),
      markStale: jest.fn(async () => undefined),
    };
    const service = createWorkerRecordService({
      recordStore,
      getTaskResult: async () => result(),
      ...state(),
      now: () => NOW,
      logger: (line) => lines.push(line),
    });
    cleanups.push(service.start());
    const observed: WorldEvent[] = [];
    cleanups.push(onWorldEvent((event) => {
      if (event.type === 'task.completed') observed.push(event);
    }));

    expect(() => emitWorldEvent({ type: 'task.completed', task: task() })).not.toThrow();
    expect(observed).toHaveLength(1);
    await expect(service.flush()).resolves.toBeUndefined();

    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('不影响任务收尾');
    expect(lines[0]).toContain('disk full');
  });
});
