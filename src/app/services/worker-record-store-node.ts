import { promises as fs } from 'fs';
import path from 'path';

import type { TaskResultEnvelope } from './task-result';
import {
  computeWorkerRecord,
  WORKER_RECORD_KINDS,
  WORKER_RECORD_WINDOW_LAST_N,
  type WorkerRecord,
  type WorkerRecordKind,
  type WorkerRecordSample,
  type WorkerRecordTier,
} from './worker-record';

export const WORKER_RECORD_FILENAME = 'worker-records.json';
/** 原始样本最多留 50 条，给后续窗口调整留余量；S1 聚合仍只取最近 20 条。 */
export const WORKER_RECORD_SAMPLE_CAP = 50;
/** 一周没有新终态样本即视为陈旧；避免长期不活跃的 worker 沿用旧能力档。 */
export const WORKER_RECORD_STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

export interface WorkerRecordCharacterFile {
  readonly samples: readonly WorkerRecordSample[];
  readonly record: WorkerRecord;
}

export interface WorkerRecordFile {
  readonly version: 1;
  readonly characters: Readonly<Record<string, WorkerRecordCharacterFile>>;
}

export interface WorkerRecordStore {
  appendSample(characterId: string, sample: WorkerRecordSample, now: number): Promise<WorkerRecord>;
  markStale(now: number): Promise<void>;
}

export interface NodeWorkerRecordStoreOptions {
  readonly dataDir: string;
  readonly logger?: (line: string) => void;
}

const TASK_STATUSES: readonly TaskResultEnvelope['status'][] = [
  'queued',
  'running',
  'awaiting_approval',
  'completed',
  'failed',
  'cancelled',
];
const TIERS: readonly WorkerRecordTier[] = ['unproven', 'simple', 'standard', 'advanced'];

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function isSample(value: unknown): value is WorkerRecordSample {
  if (!isObject(value)) return false;
  return typeof value.taskId === 'string' && value.taskId.length > 0 &&
    TASK_STATUSES.includes(value.status as TaskResultEnvelope['status']) &&
    (value.failureCode === null || typeof value.failureCode === 'string') &&
    typeof value.firstAttemptPassed === 'boolean' &&
    isFiniteNumber(value.reworkRounds) && value.reworkRounds >= 0 &&
    typeof value.outOfScope === 'boolean' && typeof value.timedOut === 'boolean' &&
    isFiniteNumber(value.durationMs) && value.durationMs >= 0 &&
    WORKER_RECORD_KINDS.includes(value.kind as WorkerRecordKind) &&
    typeof value.model === 'string' && isTimestamp(value.endedAt);
}

function isRecord(value: unknown, characterId: string): value is WorkerRecord {
  if (!isObject(value)) return false;
  const byKind = value.byKind;
  if (!isObject(value.window) || !isObject(byKind)) return false;
  if (value.characterId !== characterId || value.window.lastN !== WORKER_RECORD_WINDOW_LAST_N) return false;
  if (!isFiniteNumber(value.samples) || !Number.isInteger(value.samples) || value.samples < 0) return false;
  if (!isFiniteNumber(value.firstPassRate) || !isFiniteNumber(value.avgReworkRounds) ||
    !isFiniteNumber(value.outOfScopeCount) || !isFiniteNumber(value.timeoutCount) ||
    !isFiniteNumber(value.avgDurationMs) || !TIERS.includes(value.tier as WorkerRecordTier) ||
    !(value.model === null || typeof value.model === 'string') ||
    !(value.updatedAt === null || isTimestamp(value.updatedAt)) || typeof value.stale !== 'boolean') {
    return false;
  }
  return WORKER_RECORD_KINDS.every((kind) => {
    const stats = byKind[kind];
    return isObject(stats) && isFiniteNumber(stats.n) && Number.isInteger(stats.n) && stats.n >= 0 &&
      isFiniteNumber(stats.firstPassRate);
  });
}

function isWorkerRecordFile(value: unknown): value is WorkerRecordFile {
  if (!isObject(value) || value.version !== 1 || !isObject(value.characters)) return false;
  return Object.entries(value.characters).every(([characterId, entry]) =>
    characterId.length > 0 && isObject(entry) && Array.isArray(entry.samples) &&
    entry.samples.length <= WORKER_RECORD_SAMPLE_CAP && entry.samples.every(isSample) &&
    isRecord(entry.record, characterId)
  );
}

function emptyFile(): WorkerRecordFile {
  return { version: 1, characters: {} };
}

async function writeAtomic(filePath: string, state: WorkerRecordFile): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  try {
    await fs.writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    await fs.rename(temporary, filePath);
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => undefined);
  }
}

export function createNodeWorkerRecordStore(options: NodeWorkerRecordStoreOptions): WorkerRecordStore {
  const filePath = path.join(options.dataDir, WORKER_RECORD_FILENAME);
  const logger = options.logger ?? ((): void => undefined);
  let corruptionWarned = false;
  let mutations: Promise<void> = Promise.resolve();

  const warnCorruption = (detail: string): void => {
    if (corruptionWarned) return;
    corruptionWarned = true;
    logger(`[worker-record] ${WORKER_RECORD_FILENAME} 损坏或不可读，整份降级为空：${detail}`);
  };

  const read = async (): Promise<WorkerRecordFile> => {
    let raw: string;
    try {
      raw = await fs.readFile(filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return emptyFile();
      warnCorruption(describe(error));
      return emptyFile();
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!isWorkerRecordFile(parsed)) throw new Error('文件形状不符合 version 1 契约');
      return parsed;
    } catch (error) {
      warnCorruption(describe(error));
      return emptyFile();
    }
  };

  const mutate = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = mutations.then(operation, operation);
    mutations = result.then(() => undefined, () => undefined);
    return result;
  };

  return {
    appendSample: (characterId, sample, now) => mutate(async () => {
      const state = await read();
      const samples = [...(state.characters[characterId]?.samples ?? []), sample]
        .sort((left, right) => Date.parse(left.endedAt) - Date.parse(right.endedAt) ||
          left.taskId.localeCompare(right.taskId))
        .slice(-WORKER_RECORD_SAMPLE_CAP);
      const record = computeWorkerRecord(characterId, samples, { now });
      await writeAtomic(filePath, {
        version: 1,
        characters: {
          ...state.characters,
          [characterId]: { samples, record },
        },
      });
      return record;
    }),

    markStale: (now) => mutate(async () => {
      const state = await read();
      const characters = { ...state.characters };
      let changed = false;
      for (const [characterId, entry] of Object.entries(state.characters)) {
        const latestEndedAt = entry.samples.reduce(
          (latest, sample) => Math.max(latest, Date.parse(sample.endedAt)),
          Number.NEGATIVE_INFINITY,
        );
        const stale = !Number.isFinite(latestEndedAt) || now - latestEndedAt > WORKER_RECORD_STALE_AFTER_MS;
        if (!stale || entry.record.stale) continue;
        characters[characterId] = {
          samples: entry.samples,
          record: { ...computeWorkerRecord(characterId, entry.samples, { now }), stale: true },
        };
        changed = true;
      }
      if (changed) await writeAtomic(filePath, { version: 1, characters });
    }),
  };
}
