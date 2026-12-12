/**
 * 单测：**残单收编**（app/services/persistence/task-world-adoption.ts）。
 *
 * 驱动说明：用**真实的 sql.js 适配器**（生产同款，src/stratix-database/sqlite-adapter.ts）
 * 开临时文件库 —— 收编的难点在「账本口径 vs 世界态口径」的对齐，mock 掉连接等于把题 mock 掉了。
 * 世界态用**真的 core store**（createStore）—— 收编要写的就是它。
 *
 * 钉的口径（mission_1797072108265_46）：
 *   ① 账本里有、世界态里没有、且**仍在办**的行 ⇒ 收编进世界态（残单从此可查可撤）；
 *   ② 终态行**不收编**（历史本就不在世界态里 —— 不是残单）；
 *   ③ 别的副本的行**不收编**（世界态口径按副本）；
 *   ④ 收编**不改账本**（只回填内存态）；
 *   ⑤ 幂等（已在世界态里的 id 不重复装）+ 有界（世界态满了不挤掉别人）。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { Database } from '@/stratix-database/sqlite-adapter';

import { createStore, type CoreStore } from '../../../core/store';
import { MAX_TASKS, type CharacterTask } from '../../../core/types';

import type { SqliteDatabaseLike } from '../../services/persistence/game-save-dao';
import {
  ensureCharacterTasksTable,
  loadTaskById,
  upsertTask,
  type PersistedTaskRecord,
} from '../../services/persistence/task-record-dao';
import { adoptResidualTask } from '../../services/persistence/task-world-adoption';

const T0 = 1_700_000_000_000;

function taskRow(patch: Partial<PersistedTaskRecord> & { id: string }): PersistedTaskRecord {
  return {
    characterId: 'ch-a',
    prompt: '把基地东侧的补给线修好',
    status: 'queued',
    output: '',
    createdAt: T0 + 1_000,
    startedAt: null,
    endedAt: null,
    ...patch,
  };
}

describe('残单收编（task-world-adoption）', () => {
  let dbPath: string;
  let db: Database;
  let store: CoreStore;

  beforeEach(async () => {
    dbPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-adoption-')), 'save.sqlite');
    db = new Database(dbPath);
    await db.initialize();
    ensureCharacterTasksTable(db);
    store = createStore();
  });

  afterEach(() => {
    db.close();
    fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
  });

  const handle = (): SqliteDatabaseLike => db as unknown as SqliteDatabaseLike;

  const tasksInWorld = (): readonly CharacterTask[] => store.getState().tasks ?? [];

  it('账本里有、世界态里没有的 queued 行 ⇒ 收编进世界态（三口径就此对齐）', () => {
    upsertTask(db, taskRow({ id: 'task-zombie', status: 'queued' }));

    expect(tasksInWorld()).toEqual([]);

    const outcome = adoptResidualTask(store, handle(), { taskId: 'task-zombie' });

    expect(outcome.reason).toBe('adopted');
    expect(tasksInWorld()).toHaveLength(1);
    expect(tasksInWorld()[0]).toMatchObject({
      id: 'task-zombie',
      characterId: 'ch-a',
      status: 'queued',
      instanceId: 'wsp_sandbox',
    });
  });

  it('拉取式残单（source=pull / 占位承接人）同样能收编 —— 真机样本的形状', () => {
    upsertTask(
      db,
      taskRow({
        id: 'task_1796958702164_4',
        characterId: 'pool:unclaimed',
        status: 'queued',
        source: 'pull',
        driver: 'external:xunji',
        instanceId: 'wsp_sandbox',
        pipeline: { stage: 'queued', attempts: 0 },
      }),
    );

    const outcome = adoptResidualTask(store, handle(), { taskId: 'task_1796958702164_4' });

    expect(outcome.reason).toBe('adopted');
    expect(tasksInWorld()[0]).toMatchObject({
      id: 'task_1796958702164_4',
      characterId: 'pool:unclaimed',
      status: 'queued',
      source: 'pull',
      driver: 'external:xunji',
      instanceId: 'wsp_sandbox',
    });
  });

  it('收编不改账本 —— 账本那一行一个字都不动（相位裁决权不在这里）', () => {
    upsertTask(db, taskRow({ id: 'task-zombie', status: 'queued' }));

    adoptResidualTask(store, handle(), { taskId: 'task-zombie' });

    expect(loadTaskById(db, 'task-zombie')).toMatchObject({ status: 'queued', output: '' });
  });

  it('终态行不收编 —— 历史不是残单（重启后查不到旧任务是既有口径）', () => {
    upsertTask(db, taskRow({ id: 'task-old', status: 'completed', endedAt: T0 + 60_000 }));

    const outcome = adoptResidualTask(store, handle(), { taskId: 'task-old' });

    expect(outcome.reason).toBe('terminal');
    expect(tasksInWorld()).toEqual([]);
  });

  it('别的副本的行不收编 —— 世界态口径按副本（大厅态 = 默认沙盒）', () => {
    upsertTask(db, taskRow({ id: 'task-other', status: 'queued', instanceId: 'wsp_other' }));

    const outcome = adoptResidualTask(store, handle(), { taskId: 'task-other' });

    expect(outcome.reason).toBe('out_of_scope');
    expect(tasksInWorld()).toEqual([]);
  });

  it('进了对应副本就收编（副本口径跟着当前副本走）', () => {
    upsertTask(db, taskRow({ id: 'task-other', status: 'queued', instanceId: 'wsp_other' }));

    const outcome = adoptResidualTask(store, handle(), {
      taskId: 'task-other',
      instanceId: 'wsp_other',
    });

    expect(outcome.reason).toBe('adopted');
    expect(tasksInWorld()[0]).toMatchObject({ id: 'task-other', instanceId: 'wsp_other' });
  });

  it('库里没有这一行 ⇒ not_found（不编造）', () => {
    const outcome = adoptResidualTask(store, handle(), { taskId: 'task-nope' });

    expect(outcome.reason).toBe('not_found');
    expect(tasksInWorld()).toEqual([]);
  });

  it('幂等：世界态里已有的 id 不重复装', () => {
    upsertTask(db, taskRow({ id: 'task-zombie', status: 'queued' }));

    expect(adoptResidualTask(store, handle(), { taskId: 'task-zombie' }).reason).toBe('adopted');
    const second = adoptResidualTask(store, handle(), { taskId: 'task-zombie' });

    expect(second.reason).toBe('already_present');
    expect(tasksInWorld()).toHaveLength(1);
  });

  it('世界态满了不挤掉别人（MAX_TASKS 上限）', () => {
    upsertTask(db, taskRow({ id: 'task-zombie', status: 'queued' }));
    const filler = Array.from({ length: MAX_TASKS }, (_unused, index) => ({
      id: `task-filler-${index}`,
      characterId: 'ch-a',
      prompt: '占位',
      status: 'running' as const,
      output: '',
      createdAt: T0,
      startedAt: T0,
      endedAt: null,
    }));
    store.setState((state) => ({ ...state, tasks: filler }));

    const outcome = adoptResidualTask(store, handle(), { taskId: 'task-zombie' });

    expect(outcome.reason).toBe('capacity');
    expect(tasksInWorld()).toHaveLength(MAX_TASKS);
  });
});
