import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { Database } from '@/stratix-database/sqlite-adapter';

import { resetBus } from '../../core/bus';
import { createStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import type { CharacterView, DetectedAgent } from '../../core/types';
import type { SpawnOptions } from '../services/cli-transport/transport';
import {
  reconcileOrphanedTasks,
  toCharacterTask,
} from '../services/persistence/instance-loader-node';
import {
  ensureCharacterTasksTable,
  upsertTask,
  type PersistedTaskRecord,
} from '../services/persistence/task-record-dao';
import { createResumePumpHandoff } from '../services/resume-pump-handoff';
import { createTaskService } from '../services/task-service';

const NOW = 1_700_000_100_000;

const character: CharacterView = {
  id: 'ch-1',
  name: '续接测试',
  persona: '测试',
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

function task(patch: Partial<PersistedTaskRecord> = {}): PersistedTaskRecord {
  return {
    id: 'task-resume',
    characterId: character.id,
    prompt: '重启后继续',
    status: 'running',
    output: '',
    createdAt: NOW - 2_000,
    startedAt: NOW - 1_000,
    endedAt: null,
    sessionId: 'session-resume',
    ...patch,
  };
}

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > 5_000) throw new Error(`等待超时：${label}`);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

describe('转待续交接泵', () => {
  let root: string;
  let db: Database;
  let stop: (() => void) | null = null;

  beforeEach(async () => {
    resetBus();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-resume-handoff-'));
    db = new Database(path.join(root, 'tasks.sqlite'));
    await db.initialize();
    ensureCharacterTasksTable(db);
  });

  afterEach(() => {
    stop?.();
    stop = null;
    resetBus();
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('对账转 queued 后经组合根交接，start 后泵出队并带落库 sessionId；普通任务不受影响', async () => {
    const resumed = task();
    const fresh = task({
      id: 'task-fresh',
      prompt: '普通排队任务',
      status: 'queued',
      createdAt: NOW - 500,
      startedAt: null,
      sessionId: null,
    });
    upsertTask(db, resumed);
    upsertTask(db, fresh);

    const store = createStore();
    store.setState((state) => ({
      ...state,
      characters: [character],
      detectedAgents: [detectedClaude],
      units: [],
      tasks: [toCharacterTask(fresh)],
    }));
    const manager = createTaskManager({ store, now: () => NOW });
    const spawnOptions: Array<SpawnOptions | undefined> = [];
    const service = createTaskService({
      getState: () => store.getState(),
      taskManager: manager,
      createTransport: () => ({
        spawn: async function* (_prompt: string, options?: SpawnOptions) {
          spawnOptions.push(options);
          yield { type: 'done' as const, exitCode: 0, text: 'ok', sessionId: null };
        },
      }),
    });
    const onTaskRequeued = createResumePumpHandoff({ db, getTaskService: () => service });

    const result = await reconcileOrphanedTasks(db, {
      now: () => NOW,
      onTaskRequeued,
    });

    expect(result.requeuedTaskIds).toEqual([resumed.id]);
    expect(service.queueLength(character.id)).toBe(1);
    expect(spawnOptions).toHaveLength(0);

    stop = service.start();
    service.requeueOnBoot();
    await waitFor(
      () => [resumed.id, fresh.id].every((id) =>
        store.getState().tasks?.some((item) => item.id === id && item.status === 'completed')),
      '续接与普通任务都完成'
    );

    expect(spawnOptions).toHaveLength(2);
    expect(spawnOptions[0]?.sessionId).toBe('session-resume');
    expect(spawnOptions[1]?.sessionId).toBeNull();
  });
});
