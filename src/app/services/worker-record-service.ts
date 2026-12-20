import { onWorldEvent } from '../../core/bus';
import type { CharacterTask, WorldEvent, WorldState } from '../../core/types';

import type { TaskResultEnvelope } from './task-result';
import { taskFailureCode, WALL_CLOCK_TIMEOUT_FAILURE_CODE } from './task-result';
import {
  classifyTaskKind,
  type WorkerRecordSample,
} from './worker-record';
import type { WorkerRecordStore } from './worker-record-store-node';

export const WORKER_RECORD_STALE_INTERVAL_MS = 60_000;
export const WORKER_RECORD_UNKNOWN_MODEL = 'unknown';

export interface WorkerRecordSampleInput {
  readonly task: CharacterTask;
  readonly result: TaskResultEnvelope | null;
  readonly state: Pick<WorldState, 'characters' | 'missions'>;
  readonly now: number;
}

export interface WorkerRecordServiceDeps {
  readonly recordStore: WorkerRecordStore;
  readonly getTaskResult: (taskId: string) => Promise<TaskResultEnvelope | null>;
  readonly getState: () => Pick<WorldState, 'characters' | 'missions'>;
  readonly now?: () => number;
  readonly logger?: (line: string) => void;
}

export interface WorkerRecordService {
  start(): () => void;
  flush(): Promise<void>;
  markStale(): Promise<void>;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function agentKindOf(value: unknown): string | null {
  if (value === null || typeof value !== 'object') return null;
  const agentKind = (value as { readonly agentKind?: unknown }).agentKind;
  return typeof agentKind === 'string' && agentKind.trim().length > 0 ? agentKind : null;
}

function reworkRounds(input: WorkerRecordSampleInput): number {
  const currentAttempt = input.result?.evaluation?.currentAttempt;
  if (typeof currentAttempt === 'number' && Number.isFinite(currentAttempt) && currentAttempt >= 1) {
    return Math.floor(currentAttempt - 1);
  }
  const specVersion = input.task.spec?.version;
  if (typeof specVersion === 'number' && Number.isFinite(specVersion) && specVersion >= 1) {
    return Math.floor(specVersion - 1);
  }
  // 老任务行没有返修轮次；不认领次数冒充返修，缺证据固定记 0。
  return 0;
}

export function createWorkerRecordSample(input: WorkerRecordSampleInput): WorkerRecordSample {
  const { task, result } = input;
  const status = result?.status ?? task.status;
  const outOfScope = (result?.writeScope?.violations.length ?? 0) > 0;
  const rounds = reworkRounds(input);
  const mission = task.missionId
    ? input.state.missions.find((item) => item.id === task.missionId)
    : undefined;
  const labels = task.labels
    ? [task.labels.kind, ...(task.labels.requires ?? []), ...(task.labels.excludes ?? [])]
    : [];
  // endedAt 是终态事件事实；异常旧行缺失时才用本次观察时刻，startedAt 缺失则耗时不编造、记 0。
  const endedAtMs = result?.endedAt ?? task.endedAt ?? input.now;
  const startedAtMs = result?.startedAt ?? task.startedAt;
  const character = input.state.characters.find((item) => item.id === task.characterId);
  // 三处都没有 agentKind 时固定 unknown；不拿角色的具体模型名或 driver 冒充 agent 种类。
  return {
    taskId: task.id,
    status,
    failureCode: result?.failureCode ?? taskFailureCode(task),
    // completed 且没有 G2 失败、越界或返修反证即按一次过；G2 缺席不擅自判失败。
    firstAttemptPassed: status === 'completed' && rounds === 0 && !outOfScope && result?.g2?.status !== 'failed',
    reworkRounds: rounds,
    outOfScope,
    // 超时样本 = **预算用完**（task_1797796927240_3 三态细分）：合同墙钟到点（wall_clock_timeout）
    //   或上游调用超时（timeout）都算；「这单做砸了」的其它死因不算。
    timedOut:
      (result?.failureCode ?? taskFailureCode(task)) === 'timeout' ||
      (result?.failureCode ?? taskFailureCode(task)) === WALL_CLOCK_TIMEOUT_FAILURE_CODE,
    durationMs: startedAtMs === null ? 0 : Math.max(0, endedAtMs - startedAtMs),
    kind: mission ? classifyTaskKind(mission.title, labels) : 'other',
    model: agentKindOf(result) ?? agentKindOf(task) ?? agentKindOf(character) ?? WORKER_RECORD_UNKNOWN_MODEL,
    endedAt: new Date(endedAtMs).toISOString(),
  };
}

export function createWorkerRecordService(deps: WorkerRecordServiceDeps): WorkerRecordService {
  const logger = deps.logger ?? ((): void => undefined);
  const now = deps.now ?? Date.now;
  let pending: Promise<void> = Promise.resolve();
  let activeStop: (() => void) | null = null;

  const enqueue = (operation: () => Promise<void>): Promise<void> => {
    pending = pending.then(operation, operation).catch((error: unknown) => {
      logger(`[worker-record] 后评估重算/落盘失败（不影响任务收尾）：${describe(error)}`);
    });
    return pending;
  };

  const handle = (event: WorldEvent): void => {
    if (event.type !== 'task.completed' && event.type !== 'task.failed' && event.type !== 'task.cancelled') return;
    const task = event.task;
    void enqueue(async () => {
      const result = await deps.getTaskResult(task.id);
      const sample = createWorkerRecordSample({ task, result, state: deps.getState(), now: now() });
      await deps.recordStore.appendSample(task.characterId, sample, now());
    });
  };

  const markStale = (): Promise<void> => enqueue(() => deps.recordStore.markStale(now()));

  return {
    start: () => {
      if (activeStop) return activeStop;
      const unsubscribe = onWorldEvent(handle);
      const timer = setInterval(() => { void markStale(); }, WORKER_RECORD_STALE_INTERVAL_MS);
      timer.unref();
      let stopped = false;
      activeStop = () => {
        if (stopped) return;
        stopped = true;
        clearInterval(timer);
        unsubscribe();
        activeStop = null;
      };
      return activeStop;
    },
    flush: () => pending,
    markStale,
  };
}
