/**
 * 单测：拉取式任务字段的落盘往返（SAC A1）—— character_tasks 的 `source` / `priority` / `task_meta`
 *   三列（schema v19）+ 行 ↔ 记录 ↔ CharacterTask 的映射。
 *
 * 覆盖（合同 A1 §验收「enqueue 往返落盘；旧数据读出来 source = push」）：
 *   ① 入队往返：core 造的 pull 任务经真实写路径（taskEventToRecord → upsertTask）落库，
 *      关库重开后读回，拉取式字段（来源 / 优先级 / SPEC / 标签 / 流水线 / 交付合同）逐键相同；
 *   ② 旧数据：字段落地前的行读出来 `source = push`（CharacterTask 层显式归一），其余键不带；
 *   ③ 派单式（push）快照：交付合同 workspace 随快照落进 task_meta（@since task_1797944001849_18
 *      —— 事故 task_1797937065440_7：push 行落 NULL ⇒ 重启后 extra_rw_paths 可写洞蒸发）；
 *      source / priority 列保持 NULL；不带 workspace 的行 task_meta 仍 NULL；
 *   ④ 读口宽容：坏 JSON / 词表外的值 ⇒ 对应键不带，读口不抛；
 *   ⑤ 写口保留：后续快照不带这些键 ⇒ 库里的值不被抹掉；承接人只允许「占位值 → 真实 id」一个方向；
 *   ⑥ 认领后的快照（claim / pipeline / 承接人）落库后读回不变；
 *   ⑦ 副本装载：pull 任务随在办一起进世界态；开机孤儿对账不把它们判成孤儿；
 *   ⑧ 迁移：没有这三列的老表（DAO 兜底 / StratixDatabase v18 → v19）补列，老行保持 NULL。
 *
 * 驱动与既有 DAO/schema 测试一致：真实 sql.js 适配器 + 临时文件库（生产同款），不 mock SQL。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { Database } from '@/stratix-database/sqlite-adapter';
import { StratixDatabase } from '@/stratix-database/StratixDatabase';

import { createQueuedTask } from '../../../core/task';
import {
  DEFAULT_INSTANCE_ID,
  MAX_TASKS,
  PULL_TASK_UNASSIGNED_CHARACTER_ID,
  type CharacterTask,
  type CharacterView,
} from '../../../core/types';
import { taskEventToRecord } from '../../services/task-service';
import { ensureGameSaveTables } from '../../services/persistence/game-save-dao';
import {
  createSqliteInstanceDataSource,
  reconcileOrphanQueuedTasks,
  RESTART_RESUME_WINDOW_MS,
  toCharacterTask,
} from '../../services/persistence/instance-loader-node';
import {
  ensureCharacterTasksTable,
  loadInFlightTasks,
  loadTaskById,
  upsertTask,
  type PersistedTaskRecord,
} from '../../services/persistence/task-record-dao';

const BASE = 1_700_000_000_000;

const DELIVERY = {
  allowedPaths: ['src/app/services/persistence'],
  forbiddenPaths: ['src/stratix-database'],
  verificationCommands: ['npx jest src/app/__tests__/persistence --runInBand'],
};

/** core 造的一条 pull 任务（入队后的形状：queued + source=pull + pipeline.stage=queued）。 */
function pullTask(patch: Partial<CharacterTask> = {}): CharacterTask {
  const queued = createQueuedTask({
    id: 'task_pull_1',
    characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
    prompt: '# 给任务行加 source 列\n\n给 character_tasks 加 source / priority / task_meta 三列。',
    createdAt: BASE,
    instanceId: DEFAULT_INSTANCE_ID,
    driver: 'copilot:main',
    // 显式给出超时：NULL 落库后读口会归一成同一个缺省值，写死它让「入队前后逐键相同」可以直接判。
    timeoutMs: 600_000,
    source: 'pull',
    spec: { text: 'SPEC 全文', version: 1, author: 'copilot', assumptions: ['纯加列不迁历史'] },
    labels: { kind: 'feature', requires: ['lang:ts', 'domain:engine'], excludes: ['skill:review'] },
    family: 'code',
    difficulty: 'medium',
    needs: ['vision'],
    risk: 'medium',
    priority: 'P1',
    poolHint: ['plan-b'],
    pipeline: { stage: 'queued', attempts: 0 },
    workspace: { baseRef: 'origin/master', delivery: DELIVERY },
    ...patch,
  });
  return { ...queued, ...patch };
}

/** 字段落地前的一条旧行（没有任何拉取式字段）。 */
function legacyRecord(patch: Partial<PersistedTaskRecord> = {}): PersistedTaskRecord {
  return {
    id: 'task_legacy',
    characterId: 'ch-1',
    prompt: '侦察北门',
    status: 'queued',
    output: '',
    createdAt: BASE,
    startedAt: null,
    endedAt: null,
    ...patch,
  };
}

function openTempDb(): { dir: string; file: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-task-pull-fields-'));
  return { dir, file: path.join(dir, 'tasks.sqlite') };
}

function columnNames(raw: Database, table: string): string[] {
  return (raw.prepare(`PRAGMA table_info(${table})`).all() as Array<Record<string, unknown>>).map((column) =>
    String(column.name)
  );
}

/** 把当前任务表重建成「拉取式三列落地前」的形状（v18），保留既有行。 */
function rebuildWithoutPullColumns(raw: Database): void {
  const row = raw
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'character_tasks'")
    .get() as { sql?: string } | undefined;
  const legacyDdl = String(row?.sql ?? '').replace(/,\s*source TEXT,\s*priority TEXT,\s*task_meta TEXT/, '');
  expect(legacyDdl.length).toBeGreaterThan(0);
  expect(legacyDdl).not.toMatch(/task_meta/);
  raw.exec('CREATE TABLE character_tasks_legacy_shape AS SELECT * FROM character_tasks');
  raw.exec('DROP TABLE character_tasks');
  raw.exec(legacyDdl);
  const columns = (raw.prepare('PRAGMA table_info(character_tasks_legacy_shape)').all() as Array<Record<string, unknown>>)
    .map((column) => String(column.name))
    .filter((name) => name !== 'source' && name !== 'priority' && name !== 'task_meta');
  const columnList = columns.join(', ');
  raw.exec(`INSERT INTO character_tasks (${columnList}) SELECT ${columnList} FROM character_tasks_legacy_shape`);
  raw.exec('DROP TABLE character_tasks_legacy_shape');
}

describe('character_tasks 拉取式任务字段（SAC A1，schema v19）', () => {
  // --------------------------------------------------------------------------
  // ① 入队往返落盘
  // --------------------------------------------------------------------------
  it('enqueue 往返：pull 任务经真实写路径落库，关库重开后逐键读回（含交付合同）', async () => {
    const { dir, file } = openTempDb();
    const task = pullTask();
    try {
      const first = new Database(file);
      await first.initialize();
      ensureCharacterTasksTable(first);
      // 真实写路径：task-service 的 task.enqueued → persist(taskEventToRecord(task))。
      upsertTask(first, taskEventToRecord(task));
      await first.save();
      first.close();

      const reopened = new Database(file);
      await reopened.initialize();
      ensureCharacterTasksTable(reopened);
      const record = loadTaskById(reopened, task.id);
      const raw = reopened
        .prepare('SELECT source, priority, task_meta FROM character_tasks WHERE id = ?')
        .get(task.id) as { source?: string | null; priority?: string | null; task_meta?: string | null };
      reopened.close();

      // 列级：三列都落了值。
      expect(raw.source).toBe('pull');
      expect(raw.priority).toBe('P1');
      expect(JSON.parse(String(raw.task_meta))).toMatchObject({
        workspace: { baseRef: 'origin/master', delivery: DELIVERY },
        pipeline: { stage: 'queued', attempts: 0 },
      });

      // 记录级：逐键相同。
      expect(record).toMatchObject({
        id: task.id,
        characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
        status: 'queued',
        source: 'pull',
        priority: 'P1',
        spec: task.spec,
        labels: task.labels,
        family: 'code',
        difficulty: 'medium',
        needs: ['vision'],
        risk: 'medium',
        poolHint: ['plan-b'],
        pipeline: { stage: 'queued', attempts: 0 },
        workspace: { baseRef: 'origin/master', delivery: DELIVERY },
        driver: 'copilot:main',
      });

      // 视图级：装回世界态的任务与入队时的任务逐键相同（不新增相位、不丢字段）。
      // instanceId 例外是既有口径：行 → 视图的映射不带它，副本归属由读口统一盖
      // （createSqliteInstanceDataSource：tasks.map((task) => ({ ...task, instanceId }))）—— 行里存了没有另断言。
      expect(record!.instanceId).toBe(task.instanceId);
      expect(toCharacterTask(record!)).toEqual({ ...task, instanceId: undefined });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('认领后的快照（claim / pipeline.stage=implementing / 承接人）落库后读回不变', async () => {
    const { dir, file } = openTempDb();
    const db = new Database(file);
    try {
      await db.initialize();
      ensureCharacterTasksTable(db);
      const claimed = pullTask({
        characterId: 'ch-9',
        status: 'running',
        startedAt: BASE + 10,
        claim: {
          workerId: 'worker-a',
          characterId: 'ch-9',
          epoch: 1,
          claimedAt: BASE + 10,
          leaseUntil: BASE + 10 + 15 * 60_000,
          wakeTicketId: 'wt_1',
        },
        pipeline: { stage: 'implementing', attempts: 1 },
      });
      // 真实写路径：task-service 的 task.claimed → persist(taskEventToRecord(task))。
      upsertTask(db, taskEventToRecord(claimed));

      expect(loadTaskById(db, claimed.id)).toMatchObject({
        characterId: 'ch-9',
        status: 'running',
        startedAt: BASE + 10,
        source: 'pull',
        claim: claimed.claim,
        pipeline: { stage: 'implementing', attempts: 1 },
      });
      // 视图级：装回世界态的任务与认领后的任务逐键相同（instanceId 同上，由读口盖）。
      expect(toCharacterTask(loadTaskById(db, claimed.id)!)).toEqual({ ...claimed, instanceId: undefined });
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // --------------------------------------------------------------------------
  // ② 旧数据
  // --------------------------------------------------------------------------
  it('旧数据（字段落地前的行）读出来 source = push，且不带任何拉取式键', async () => {
    const { dir, file } = openTempDb();
    const db = new Database(file);
    try {
      await db.initialize();
      ensureCharacterTasksTable(db);
      upsertTask(db, legacyRecord());

      const record = loadTaskById(db, 'task_legacy');
      // 记录层：往返保真 —— 没有键就是没有键（与其余可空列同款）。
      expect(record).not.toHaveProperty('source');
      expect(record).not.toHaveProperty('pipeline');

      // 视图层：缺省即 push（显式归一，读方不必处处 `?? 'push'`）。
      const task = toCharacterTask(record!);
      expect(task.source).toBe('push');
      expect(task).not.toHaveProperty('spec');
      expect(task).not.toHaveProperty('claim');
      expect(task).not.toHaveProperty('workspace');
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // --------------------------------------------------------------------------
  // ③ 派单式（push）快照：合同随车落库；source / priority 身份列保持 NULL
  // --------------------------------------------------------------------------
  it('派单式任务：source / priority 列保持 NULL；workspace 随快照落进 task_meta', async () => {
    const { dir, file } = openTempDb();
    const db = new Database(file);
    try {
      await db.initialize();
      ensureCharacterTasksTable(db);
      const push = createQueuedTask({
        id: 'task_push_1',
        characterId: 'ch-1',
        prompt: '写周报',
        createdAt: BASE,
        source: 'push',
        // 交付合同随快照落库（@since task_1797944001849_18）——事故 task_1797937065440_7：
        //   push 行 task_meta 落 NULL ⇒ 重启回读后 workspace 拿不回来 ⇒
        //   executionOptionsFor 不物化 extraWritableDirs ⇒ bwrap 无可写洞（真机 EROFS）。
        workspace: { baseRef: 'HEAD', delivery: DELIVERY },
      });
      upsertTask(db, taskEventToRecord(push));

      const raw = db
        .prepare('SELECT source, priority, task_meta FROM character_tasks WHERE id = ?')
        .get('task_push_1') as Record<string, unknown>;
      // 身份列：push 的 source 不进独立列（身份不漂，口径不变）。
      expect(raw.source).toBeNull();
      expect(raw.priority).toBeNull();
      // 合同：workspace 随车落进 task_meta（修复点；读回是结构化合同）。
      expect(raw.task_meta).not.toBeNull();
      expect(taskEventToRecord(push).workspace).toEqual({ baseRef: 'HEAD', delivery: DELIVERY });
      const loaded = loadTaskById(db, 'task_push_1');
      expect(loaded?.workspace).toEqual({ baseRef: 'HEAD', delivery: DELIVERY });
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('派单式任务不带 workspace：task_meta 仍 NULL（落库形状逐键不变）', async () => {
    const { dir, file } = openTempDb();
    const db = new Database(file);
    try {
      await db.initialize();
      ensureCharacterTasksTable(db);
      const push = createQueuedTask({
        id: 'task_push_plain',
        characterId: 'ch-1',
        prompt: '写周报',
        createdAt: BASE,
        source: 'push',
      });
      upsertTask(db, taskEventToRecord(push));

      const raw = db
        .prepare('SELECT task_meta FROM character_tasks WHERE id = ?')
        .get('task_push_plain') as Record<string, unknown>;
      expect(raw.task_meta).toBeNull();
      expect(taskEventToRecord(push)).not.toHaveProperty('workspace');
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // --------------------------------------------------------------------------
  // ④ 读口宽容
  // --------------------------------------------------------------------------
  it('读口宽容：坏 JSON / 词表外的 priority / 词表外的 family ⇒ 对应键不带，读口不抛', async () => {
    const { dir, file } = openTempDb();
    const db = new Database(file);
    try {
      await db.initialize();
      ensureCharacterTasksTable(db);
      db.prepare(
        `INSERT INTO character_tasks (id, character_id, prompt, status, created_at, priority, task_meta)
         VALUES ('task_bad', 'ch-1', 'x', 'queued', ?, 'P9', ?)`
      ).run(BASE, '{"family":"nope","difficulty":"hard","needs":["vision",7],"spec":{"text":"ok"},"priority":"P0"}');

      const record = loadTaskById(db, 'task_bad');
      expect(record).toMatchObject({ id: 'task_bad', difficulty: 'hard', spec: { text: 'ok' } });
      expect(record).not.toHaveProperty('family');
      expect(record).not.toHaveProperty('needs');
      expect(record).not.toHaveProperty('priority');
      expect(toCharacterTask(record!).source).toBe('push');

      db.prepare('UPDATE character_tasks SET task_meta = ? WHERE id = ?').run('{not json', 'task_bad');
      expect(loadTaskById(db, 'task_bad')).not.toHaveProperty('spec');
      db.prepare('UPDATE character_tasks SET task_meta = ? WHERE id = ?').run('[1,2]', 'task_bad');
      expect(loadTaskById(db, 'task_bad')).not.toHaveProperty('spec');
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // --------------------------------------------------------------------------
  // ⑤ 写口保留
  // --------------------------------------------------------------------------
  it('写口保留：不带这些键的后续快照不抹库里的值；承接人只允许「占位值 → 真实 id」', async () => {
    const { dir, file } = openTempDb();
    const db = new Database(file);
    try {
      await db.initialize();
      ensureCharacterTasksTable(db);
      upsertTask(db, taskEventToRecord(pullTask()));

      // 旧写方（不认识拉取式字段）推进相位：库里的三列保持原值。
      const snapshot = taskEventToRecord(pullTask({ status: 'running', startedAt: BASE + 1 }));
      upsertTask(db, {
        id: snapshot.id,
        characterId: snapshot.characterId,
        prompt: snapshot.prompt,
        status: snapshot.status,
        output: snapshot.output,
        createdAt: snapshot.createdAt,
        startedAt: snapshot.startedAt,
        endedAt: snapshot.endedAt,
      });
      expect(loadTaskById(db, 'task_pull_1')).toMatchObject({
        status: 'running',
        source: 'pull',
        priority: 'P1',
        workspace: { baseRef: 'origin/master', delivery: DELIVERY },
      });

      // 认领带承接人：占位值 → 真实 id。
      upsertTask(db, taskEventToRecord(pullTask({ characterId: 'ch-9' })));
      expect(loadTaskById(db, 'task_pull_1')?.characterId).toBe('ch-9');

      // 事后到的旧快照（还是占位值）不得把它改回去。
      upsertTask(db, taskEventToRecord(pullTask()));
      expect(loadTaskById(db, 'task_pull_1')?.characterId).toBe('ch-9');

      // 反方向也不放行：已是真实 id 的行不会被另一个 id 改写（N4b 的既有口径）。
      upsertTask(db, taskEventToRecord(pullTask({ characterId: 'ch-7' })));
      expect(loadTaskById(db, 'task_pull_1')?.characterId).toBe('ch-9');
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('loadInFlightTasks：缺省只认名册（口径不变）；includePull 把 pull 行一起读回', async () => {
    const { dir, file } = openTempDb();
    const db = new Database(file);
    try {
      await db.initialize();
      ensureCharacterTasksTable(db);
      upsertTask(db, taskEventToRecord(pullTask()));
      upsertTask(db, taskEventToRecord(pullTask({ id: 'task_pull_2', createdAt: BASE + 5 })));
      upsertTask(db, legacyRecord());

      // 缺省：只认名册 ⇒ pull 行（占位 characterId）读不到。
      expect(loadInFlightTasks(db, { characterIds: ['ch-1'] }).map((task) => task.id)).toEqual(['task_legacy']);
      expect(loadInFlightTasks(db, { characterIds: [] })).toEqual([]);
      expect(loadInFlightTasks(db).map((task) => task.id)).toEqual(['task_legacy', 'task_pull_1', 'task_pull_2']);

      // includePull：名册内 + pull 行，created_at 升序。
      expect(
        loadInFlightTasks(db, { characterIds: ['ch-1'], includePull: true }).map((task) => task.id)
      ).toEqual(['task_legacy', 'task_pull_1', 'task_pull_2']);
      // 空名册 + includePull：只剩 pull 行（不再短路）。
      expect(loadInFlightTasks(db, { characterIds: [], includePull: true }).map((task) => task.id)).toEqual([
        'task_pull_1',
        'task_pull_2',
      ]);
      // 名册里没有的角色 + includePull：它的行照旧不读。
      expect(
        loadInFlightTasks(db, { characterIds: ['ch-none'], includePull: true }).map((task) => task.id)
      ).toEqual(['task_pull_1', 'task_pull_2']);
      // 名册缺省（本就不过滤）+ includePull：全部在办。
      expect(loadInFlightTasks(db, { includePull: true }).map((task) => task.id)).toEqual([
        'task_legacy',
        'task_pull_1',
        'task_pull_2',
      ]);
      // 别的副本的 pull 行不串。
      expect(
        loadInFlightTasks(db, { characterIds: ['ch-1'], includePull: true, instanceId: 'wsp_other' })
      ).toEqual([]);
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // --------------------------------------------------------------------------
  // ⑦ 副本装载 + 开机孤儿对账
  // --------------------------------------------------------------------------
  it('副本装载：pull 任务随在办一起进世界态并带回全部字段；旧的派单式行读出来 source = push', async () => {
    const { dir, file } = openTempDb();
    const db = new Database(file);
    try {
      await db.initialize();
      ensureGameSaveTables(db);
      ensureCharacterTasksTable(db);
      const first = pullTask();
      const claimed = pullTask({
        id: 'task_pull_claimed',
        createdAt: BASE + 5,
        characterId: 'ch-2',
        status: 'running',
        startedAt: BASE + 10,
        claim: {
          workerId: 'worker-a',
          characterId: 'ch-2',
          epoch: 1,
          claimedAt: BASE + 10,
          leaseUntil: BASE + 10 + 15 * 60_000,
          wakeTicketId: 'wt_1',
        },
        pipeline: { stage: 'implementing', attempts: 1 },
      });
      upsertTask(db, taskEventToRecord(first));
      upsertTask(db, taskEventToRecord(claimed));
      upsertTask(db, legacyRecord());

      const roster: CharacterView[] = [
        { id: 'ch-1', name: '甲', persona: '干活的', level: 1, experience: 0 },
        { id: 'ch-2', name: '乙', persona: '干活的', level: 1, experience: 0 },
      ];
      const snapshot = await createSqliteInstanceDataSource(db, { characters: () => roster }).read(
        DEFAULT_INSTANCE_ID
      );
      const byId = new Map(snapshot.tasks.map((task) => [task.id, task]));

      expect([...byId.keys()].sort()).toEqual(['task_legacy', 'task_pull_1', 'task_pull_claimed']);
      expect(byId.get('task_pull_1')).toEqual(first);
      // 已认领的 running 行照**既有**开机规则落 failed（DESIGN §9.8：重启后在办不自动重跑）——
      // 认领记录与流水线阶段随行带回（epoch fencing 的后续切片要用），不会被对账抹掉。
      expect(byId.get('task_pull_claimed')).toMatchObject({
        status: 'failed',
        characterId: 'ch-2',
        claim: claimed.claim,
        pipeline: { stage: 'implementing', attempts: 1 },
      });
      expect(byId.get('task_legacy')?.source).toBe('push');
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('副本装载：pull 任务同样受 MAX_TASKS 封顶（不占历史名额之外的空间）', async () => {
    const { dir, file } = openTempDb();
    const db = new Database(file);
    try {
      await db.initialize();
      ensureGameSaveTables(db);
      ensureCharacterTasksTable(db);
      for (let index = 0; index < MAX_TASKS + 5; index += 1) {
        upsertTask(
          db,
          taskEventToRecord(pullTask({ id: `task_pull_${index}`, createdAt: BASE + index }))
        );
      }
      const snapshot = await createSqliteInstanceDataSource(db, {
        characters: () => [],
      }).read(DEFAULT_INSTANCE_ID);
      // 名册为空 ⇒ 一条不装（既有口径不变：pull 任务也要等世界里有了角色才装）。
      expect(snapshot.tasks).toEqual([]);

      const roster: CharacterView[] = [{ id: 'ch-1', name: '甲', persona: '干活的', level: 1, experience: 0 }];
      const loaded = await createSqliteInstanceDataSource(db, { characters: () => roster }).read(
        DEFAULT_INSTANCE_ID
      );
      expect(loaded.tasks).toHaveLength(MAX_TASKS);
      expect(loaded.tasks.every((task) => task.source === 'pull')).toBe(true);
      // 先入队的先装。
      expect(loaded.tasks[0]?.id).toBe('task_pull_0');
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('开机孤儿对账：窗内 pull 行没有角色是常态 ⇒ 不判孤儿；超窗无标记的 pull 行照收敛；所属副本没了照旧落 failed', async () => {
    const { dir, file } = openTempDb();
    const db = new Database(file);
    try {
      await db.initialize();
      ensureCharacterTasksTable(db);
      upsertTask(db, taskEventToRecord(pullTask()));
      // 窗口内的 pull 行：没有承接角色是常态，不判孤儿（一个不碰）。
      upsertTask(
        db,
        taskEventToRecord(
          pullTask({ id: 'task_pull_fresh', createdAt: RESTART_RESUME_WINDOW_MS + 60_000 })
        )
      );
      // 超窗无标记的 pull 行（真机幽灵形状）：旧口径在此放行，现口径收敛落 failed。
      upsertTask(
        db,
        taskEventToRecord(
          pullTask({
            id: 'task_pull_stale',
            createdAt: 1,
          })
        )
      );
      upsertTask(db, taskEventToRecord(pullTask({ id: 'task_pull_gone', instanceId: 'wsp_gone' })));
      upsertTask(db, legacyRecord({ characterId: 'char-gone' }));

      // 默认沙盒（instance_id = NULL / 缺省）：pull 行留下，角色没了的派单式行照旧落 failed。
      const sandbox = reconcileOrphanQueuedTasks(db, {
        characterExists: () => false,
        instanceExists: () => true,
        now: () => RESTART_RESUME_WINDOW_MS + 120_000,
      });
      // 超窗无标记的 pull 行按 created_at 排在最前，随后是角色没了的 legacy 行。
      expect(sandbox.taskIds).toEqual(['task_pull_stale', 'task_legacy']);
      expect(loadTaskById(db, 'task_pull_1')?.status).toBe('queued');
      expect(loadTaskById(db, 'task_pull_fresh')?.status).toBe('queued');
      // 超窗无标记的 pull 行没有执行环会认领它 ⇒ 收敛（死因写明）。
      expect(loadTaskById(db, 'task_pull_stale')?.status).toBe('failed');
      expect(loadTaskById(db, 'task_pull_stale')?.output).toContain('排队行缺续接标记且超过续接窗口');

      // 已删除的副本：里面的 pull 行也作废（副本没了就没有可认领的世界）。
      const gone = reconcileOrphanQueuedTasks(db, {
        instanceId: 'wsp_gone',
        characterExists: () => true,
        instanceExists: () => false,
        now: () => RESTART_RESUME_WINDOW_MS + 120_000,
      });
      expect(gone.taskIds).toEqual(['task_pull_gone']);
      expect(loadTaskById(db, 'task_pull_gone')?.status).toBe('failed');
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // --------------------------------------------------------------------------
  // ⑧ 迁移
  // --------------------------------------------------------------------------
  it('DAO 兜底：没有这三列的老表补列（可空、无 DEFAULT），老行保持 NULL，重跑不重复', async () => {
    const { dir, file } = openTempDb();
    const db = new Database(file);
    try {
      await db.initialize();
      ensureCharacterTasksTable(db);
      upsertTask(db, legacyRecord());
      rebuildWithoutPullColumns(db);
      expect(columnNames(db, 'character_tasks')).not.toContain('source');

      ensureCharacterTasksTable(db);
      ensureCharacterTasksTable(db);

      const columns = db.prepare('PRAGMA table_info(character_tasks)').all() as Array<Record<string, unknown>>;
      for (const name of ['source', 'priority', 'task_meta']) {
        expect(columns.filter((column) => column.name === name)).toHaveLength(1);
        const column = columns.find((entry) => entry.name === name);
        expect(Number(column?.notnull)).toBe(0);
        expect(column?.dflt_value ?? null).toBeNull();
      }
      expect(
        db.prepare('SELECT source, priority, task_meta FROM character_tasks WHERE id = ?').get('task_legacy')
      ).toMatchObject({ source: null, priority: null, task_meta: null });
      expect(loadTaskById(db, 'task_legacy')).not.toHaveProperty('source');
      // 补列之后新写入的 pull 行照常落值。
      upsertTask(db, taskEventToRecord(pullTask()));
      expect(loadTaskById(db, 'task_pull_1')).toMatchObject({ source: 'pull', priority: 'P1' });
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('StratixDatabase：v18 老库启动 ⇒ 版本升到目标 20、三列补齐、老行 NULL；全新库建表即带三列', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-task-pull-schema-'));
    const db = new StratixDatabase({ dataDir: dir, filename: 'game' });
    try {
      await db.init();
      db.initialize();
      const raw = db.getDatabase();
      upsertTask(raw, legacyRecord());
      // 退回 v18 形状：版本 18 + 没有三列。
      rebuildWithoutPullColumns(raw);
      raw.exec('DELETE FROM schema_version');
      raw.exec('INSERT INTO schema_version (version, applied_at) VALUES (18, 0)');
      expect(columnNames(raw, 'character_tasks')).not.toContain('task_meta');

      db.initialize();

      const version = raw.prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v?: number };
      expect(version.v).toBe(22);
      expect(columnNames(raw, 'character_tasks')).toEqual(
        expect.arrayContaining(['session_id', 'source', 'priority', 'task_meta'])
      );
      expect(
        raw.prepare('SELECT source, priority, task_meta FROM character_tasks WHERE id = ?').get('task_legacy')
      ).toMatchObject({ source: null, priority: null, task_meta: null });
      expect(loadTaskById(raw, 'task_legacy')).not.toHaveProperty('source');
      // 幂等：再启动一次不炸、不再写版本行。
      db.initialize();
      expect((raw.prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v?: number }).v).toBe(22);
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('新建库（StratixDatabase）与 DAO 的建表 DDL 同构：列名集合相同，三列都紧跟在 session_id 之后', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-task-pull-ddl-'));
    const db = new StratixDatabase({ dataDir: dir, filename: 'game' });
    try {
      await db.init();
      db.initialize();
      const viaDatabase = columnNames(db.getDatabase(), 'character_tasks');

      const { dir: dir2, file } = openTempDb();
      const viaDao = new Database(file);
      try {
        await viaDao.initialize();
        ensureCharacterTasksTable(viaDao);
        const viaDaoColumns = columnNames(viaDao, 'character_tasks');
        // 列名集合逐个相同（两条建表路径认同一张表）。
        expect([...viaDaoColumns].sort()).toEqual([...viaDatabase].sort());
        // 尾部列序（增量列按落地次序追加；E16 的 link 在 goal 之后，W4 的 program_id 在 link 之后，
        // task-214 契约增补列在 program_id 之后（含 v1.61 rejected_at），两条路径一致）。
        expect(viaDaoColumns.slice(-11)).toEqual([
          'session_id',
          'source',
          'priority',
          'task_meta',
          'goal',
          'link',
          'program_id',
          'kind',
          'approved_at',
          'cancelled_at',
          'rejected_at',
        ]);
      } finally {
        viaDao.close();
        fs.rmSync(dir2, { recursive: true, force: true });
      }
      // StratixDatabase 这条路径的**列序**本切片之前就不与 DAO 逐列相同（createTables 的建表 DDL
      //   不带 pipeline_id，migrateTasks 在方法尾部 ALTER ADD 补它 ⇒ 它落在最后）；这里只钉本切片
      //   新增的三列：紧跟 session_id、彼此相邻，位置与 ALTER ADD 兜底落地的列序一致。
      expect(viaDatabase.slice(viaDatabase.indexOf('session_id'), viaDatabase.indexOf('session_id') + 4)).toEqual([
        'session_id',
        'source',
        'priority',
        'task_meta',
      ]);
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
