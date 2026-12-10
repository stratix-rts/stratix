/**
 * 单测：副本任务装载的 **在办优先 + 历史公平**（`createSqliteInstanceDataSource().read` 的任务段，
 * instance-loader-node.ts，task_1796769725970_1）。
 *
 * 真机事故（2026-12-09，专用实例 master d19c3a44）：旧装载「按名册顺序逐角色取最近 taskWindow 条、
 *   总量一到 MAX_TASKS 就停」⇒ 名册前几个角色的历史把 100 个名额占满，第 8 位起全是 0 条 ——
 *   靠后角色的 queued 任务装不进世界态（上一单的 requeueOnBoot 扫不到它）、历史任务查不到。
 *
 * 覆盖：
 *   ① 真机形状（18 角色 × 20 条终态 + 第 17 位 1 条 queued + 第 3 位 1 条 awaiting_approval）：
 *      两条在办都在、每个角色至少 1 条、逐角色条数等于手算值、整份清单的成员与顺序确定；
 *   ② 在办任务永远不被历史挤掉：在办比该角色公平窗口里的终态都旧（跌出最近窗口）也照装；
 *   ③ 公平窗口下限 1：在办把名额占到「每角色不足 1 条」时窗口取 1，不取 0；
 *   ④ 只装名册内角色：名册外角色（如已删除的角色）的任务不进世界态，余量再多也不补它；名册为空 ⇒ 一条不装；
 *   ⑤ 回归对照（角色数 ≤ 5）：与旧装载的结果逐条相同 —— 期望值在基线 d19c3a44 上实跑核对过
 *      （两条「逐条相同」在基线上直接通过；「交错」那条在基线上的实跑输出是按名册分组的旧顺序）。
 *
 * 夹具：真 sql.js 适配器临时文件库（生产同款），行真写进去再读回来；名册只走 `characters` 口
 *   （专用服务拓扑里角色的真相源是 world-snapshot 水合进 store 的那份，characters 表没有写入点）。
 *   时间戳两种排法：**交错**（照真实派发：一轮里名册靠后的角色略晚）用于公平性用例；
 *   **不交错**（角色 n 的时间带整体早于角色 n+1）用于「与旧装载逐条相同」的回归用例 ——
 *   旧装载按名册分组，只有不交错时「按名册分组」与「全局 created_at 升序」才是同一个顺序。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { Database } from '@/stratix-database/sqlite-adapter';

import { DEFAULT_INSTANCE_ID, MAX_TASKS, type CharacterView } from '../../../core/types';
import {
  ensureGameSaveTables,
  type SqliteDatabaseLike,
} from '../../services/persistence/game-save-dao';
import { createSqliteInstanceDataSource } from '../../services/persistence/instance-loader-node';
import {
  ensureCharacterTasksTable,
  upsertTask,
  type PersistedTaskRecord,
} from '../../services/persistence/task-record-dao';

// ============================================================================
// 夹具
// ============================================================================

const BASE = 1_700_000_000_000;

const pad = (n: number): string => String(n).padStart(2, '0');
const charId = (n: number): string => `ch-${pad(n)}`;
/** 角色 n 的第 k 条终态任务（k = 0 最旧）。 */
const terminalId = (n: number, k: number): string => `t-${pad(n)}-${pad(k)}`;
/** 交错排法：第 k 轮里角色 n 的时间戳 = BASE + k×1000 + n（全局顺序 = 先比轮次、再比名册倒序）。 */
const interleavedAt = (n: number, k: number): number => BASE + k * 1000 + n;
/** 不交错排法：角色 n 的时间带整体早于角色 n+1 ⇒ BASE + n×1000 + k（k < 1000 时全局唯一）。 */
const bandedAt = (n: number, k: number): number => BASE + n * 1000 + k;

/** 一条任务行（缺省在档、未开工未收尾）。 */
function row(
  id: string,
  character: number,
  status: PersistedTaskRecord['status'],
  createdAt: number
): PersistedTaskRecord {
  return {
    id,
    characterId: charId(character),
    prompt: id,
    status,
    output: '',
    createdAt,
    startedAt: null,
    endedAt: null,
  };
}

/** 名册：count 个角色（数组顺序 = 名册顺序）。 */
function roster(count: number): CharacterView[] {
  return Array.from({ length: count }, (_, index) => ({
    id: charId(index + 1),
    name: `角色${index + 1}`,
    persona: '干活的',
    level: 1,
    experience: 0,
  }));
}

/** 造「真机形状」的历史：角色 1..owners 各 perCharacter 条终态任务（三种终态轮着来，k 从 0 起）。 */
function seedTerminalHistory(
  db: SqliteDatabaseLike,
  owners: number,
  perCharacter: number,
  at: (n: number, k: number) => number = interleavedAt
): void {
  const statuses: readonly PersistedTaskRecord['status'][] = ['completed', 'failed', 'cancelled'];
  for (let n = 1; n <= owners; n += 1) {
    for (let k = 0; k < perCharacter; k += 1) {
      upsertTask(db, row(terminalId(n, k), n, statuses[k % statuses.length], at(n, k)));
    }
  }
}

interface InFlightSeed {
  readonly id: string;
  readonly character: number;
  readonly status: 'queued' | 'awaiting_approval';
  /**
   * 时间戳所在的「轮次」（交错排法）：20 = 比所有终态（k ≤ 19）都新，照真机「占位任务收尾后才派 B」；
   * -1 = 比该角色最旧的终态还旧。
   */
  readonly round: number;
}

function seedInFlight(db: SqliteDatabaseLike, rows: readonly InFlightSeed[]): void {
  for (const entry of rows) {
    upsertTask(
      db,
      row(entry.id, entry.character, entry.status, BASE + entry.round * 1000 + entry.character)
    );
  }
}

/** 按 created_at 升序、同刻按 id 字典序排出 id 清单（夹具里时间戳全局唯一 ⇒ 无平局）。 */
function idsByCreatedAt(rows: readonly { id: string; createdAt: number }[]): string[] {
  return [...rows]
    .sort((left, right) =>
      left.createdAt - right.createdAt || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
    )
    .map((entry) => entry.id);
}

describe('副本任务装载：在办优先 + 历史公平（task_1796769725970_1）', () => {
  let dbPath: string;
  let db: Database;

  beforeEach(async () => {
    dbPath = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-load-inflight-')),
      'loader.sqlite'
    );
    db = new Database(dbPath);
    await db.initialize();
    ensureGameSaveTables(db);
    ensureCharacterTasksTable(db);
  });

  afterEach(() => {
    db.close();
    fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
  });

  /** 走真实读口：名册从 `characters` 口给，读默认沙盒（任务行 instance_id = NULL ⇒ COALESCE 命中）。 */
  async function readTasks(characters: CharacterView[]) {
    const snapshot = await createSqliteInstanceDataSource(db, {
      characters: () => characters,
    }).read(DEFAULT_INSTANCE_ID);
    return snapshot.tasks;
  }

  /** 逐角色条数（键 = 角色 id，按名册顺序）。 */
  function countByCharacter(tasks: readonly { characterId: string }[]): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const task of tasks) counts[task.characterId] = (counts[task.characterId] ?? 0) + 1;
    return counts;
  }

  // --------------------------------------------------------------------------
  // ① 真机形状
  // --------------------------------------------------------------------------
  test('真机形状：18 角色 × 20 条终态 + 第 17 位 1 条 queued + 第 3 位 1 条 awaiting_approval ⇒ 两条在办都在、每个角色都有、逐角色条数与整份清单等于手算值', async () => {
    seedTerminalHistory(db, 18, 20);
    // 照真机：B（queued）是第 17 位最新的任务；第 3 位的 awaiting_approval 则已经等了很久 ——
    //   跌出该角色最近的 5 条之外（后来派的单被守门直接判 failed / 取消，都能在它之后收尾）。
    //   后者让本用例自己就能杀死「去掉在办优先（在办也走逐角色窗口）」的变异。
    seedInFlight(db, [
      { id: 'q-17', character: 17, status: 'queued', round: 20 },
      { id: 'a-03', character: 3, status: 'awaiting_approval', round: -1 },
    ]);

    const tasks = await readTasks(roster(18));
    const ids = tasks.map((task) => task.id);

    // 总量：库里有 362 条，名额只有 MAX_TASKS ⇒ 恰好吃满，且不超过上限。
    expect(tasks).toHaveLength(MAX_TASKS);
    expect(tasks.length).toBeLessThanOrEqual(MAX_TASKS);

    // 在办优先：两条在办都在（旧装载下前 5 个角色占满名额，第 17 位的 queued 一条都进不来）。
    expect(tasks.find((task) => task.id === 'q-17')).toMatchObject({
      characterId: 'ch-17',
      status: 'queued',
    });
    expect(tasks.find((task) => task.id === 'a-03')).toMatchObject({
      characterId: 'ch-03',
      status: 'awaiting_approval',
    });

    // 手算（合同 §2.B 的公式；时间戳交错：第 k 轮 = BASE + k×1000 + n）：
    //   在办 = 2 条 ⇒ 剩余名额 = 100 − 2 = 98；
    //   公平窗口 = min(taskWindow 20, max(1, floor(98 ÷ 18))) = min(20, max(1, 5)) = 5；
    //   公平轮：18 个角色 × 5 条最近终态（k = 15..19）= 90 条，累计 92；
    //   余量 = 100 − 92 = 8 ⇒ 按全局最近补 8 条未装的终态：未装的里最新的一轮是 k = 14，
    //   该轮按时间倒序 = 角色 18、17、…、11 ⇒ 这 8 个角色各补 1 条。
    // 逐角色条数 = 公平轮 5 + 在办 + 补齐：角色 17 = 5 + 1 + 1 = 7；角色 3 = 5 + 1 = 6；
    //   角色 11–16、18 = 5 + 1 = 6；角色 1、2、4–10 = 5。合计 50 + 48 + 2 = 100。
    const FAIR_WINDOW = 5;
    const FILL = 8;
    const counts = countByCharacter(tasks);
    for (let n = 1; n <= 18; n += 1) {
      // 每个角色至少 1 条，且公平轮的份额一个不少（在办与补齐只会在它之上加）。
      expect(counts[charId(n)]).toBeGreaterThanOrEqual(FAIR_WINDOW);
      // 上界 = 公平窗口 + 余量（补齐只动余量那 8 个名额）。
      expect(counts[charId(n)]).toBeLessThanOrEqual(FAIR_WINDOW + FILL);
    }
    const expectedCounts: Record<string, number> = {};
    for (let n = 1; n <= 18; n += 1) {
      expectedCounts[charId(n)] = n === 17 ? 7 : n === 3 || n >= 11 ? 6 : 5;
    }
    expect(counts).toEqual(expectedCounts);

    // 整份清单的成员与顺序（created_at 升序；夹具时间戳全局唯一 ⇒ 无平局）。
    const expectedRows: Array<{ id: string; createdAt: number }> = [
      { id: 'a-03', createdAt: BASE - 1 * 1000 + 3 },
      { id: 'q-17', createdAt: BASE + 20 * 1000 + 17 },
    ];
    for (let n = 1; n <= 18; n += 1) {
      for (let k = 15; k <= 19; k += 1) {
        expectedRows.push({ id: terminalId(n, k), createdAt: interleavedAt(n, k) });
      }
      if (n >= 11) {
        expectedRows.push({ id: terminalId(n, 14), createdAt: interleavedAt(n, 14) });
      }
    }
    expect(ids).toEqual(idsByCreatedAt(expectedRows));
  });

  // --------------------------------------------------------------------------
  // ② 在办永远不被历史挤掉
  // --------------------------------------------------------------------------
  test('在办任务跌出该角色的最近窗口（比公平窗口里的终态都旧）也照装，且不占该角色的历史份额', async () => {
    seedTerminalHistory(db, 18, 20);
    seedInFlight(db, [
      { id: 'a-18-old', character: 18, status: 'awaiting_approval', round: -1 },
      { id: 'q-01-old', character: 1, status: 'queued', round: -1 },
    ]);

    const tasks = await readTasks(roster(18));
    const ids = tasks.map((task) => task.id);

    // 两条在办都比各自角色最旧的终态还旧 ⇒ 走「逐角色最近 N 条」的口径必然漏掉它们。
    expect(ids).toContain('a-18-old');
    expect(ids).toContain('q-01-old');
    // 在办不占历史份额：角色 1 与角色 18 的 5 条最近终态（k = 15..19）仍然都在。
    for (const n of [1, 18]) {
      for (let k = 15; k <= 19; k += 1) expect(ids).toContain(terminalId(n, k));
    }
    expect(tasks).toHaveLength(MAX_TASKS);
  });

  // --------------------------------------------------------------------------
  // ③ 公平窗口下限 1
  // --------------------------------------------------------------------------
  test('在办把名额占得只剩 10 个、角色 18 个 ⇒ 公平窗口取下限 1：按名册顺序前 10 个角色各 1 条，不取 0', async () => {
    seedTerminalHistory(db, 18, 20);
    // 90 条 queued（角色 1..5 各 18 条），全部在档 ⇒ 在办优先全部装进来。
    for (let n = 1; n <= 5; n += 1) {
      for (let j = 0; j < 18; j += 1) {
        upsertTask(db, row(`bulk-${pad(n)}-${pad(j)}`, n, 'queued', BASE + (20 + j) * 1000 + n));
      }
    }

    const tasks = await readTasks(roster(18));
    const ids = tasks.map((task) => task.id);

    // 手算：在办 90 条 ⇒ 剩余 10；floor(10 ÷ 18) = 0 ⇒ max(1, 0) = 1 ⇒ min(20, 1) = 1。
    //   公平轮按名册顺序：角色 1..10 各拿自己最近的 1 条终态（k = 19），累计 100 ⇒ 无余量。
    expect(tasks).toHaveLength(MAX_TASKS);
    expect(tasks.filter((task) => task.status === 'queued')).toHaveLength(90);
    const terminal = tasks.filter((task) => task.status !== 'queued').map((task) => task.id);
    expect([...terminal].sort()).toEqual(
      Array.from({ length: 10 }, (_, index) => terminalId(index + 1, 19)).sort()
    );
    // 第 11 位起没有拿到历史份额（名额已被在办与前 10 个角色占满）—— 如实，不编造。
    for (let n = 11; n <= 18; n += 1) expect(ids).not.toContain(terminalId(n, 19));
  });

  // --------------------------------------------------------------------------
  // ④ 只装名册内角色（旧不变量：没有角色档案时任务不进内存 —— task_243 的用例钉着它）
  // --------------------------------------------------------------------------
  test('名册外角色（如已删除的角色）的任务不进世界态：在办与历史都不进，余量再多也不补它；名册为空 ⇒ 一条不装', async () => {
    seedTerminalHistory(db, 2, 3, bandedAt);
    // 已删除角色的遗留行：两条在办 + 三条终态，都比名册内的任务新（整批读若不限名册，最先装到的就是它们）。
    const gone = (
      id: string,
      status: PersistedTaskRecord['status'],
      createdAt: number
    ): PersistedTaskRecord => ({ ...row(id, 0, status, createdAt), characterId: 'ch-gone' });
    upsertTask(db, gone('gone-q', 'queued', BASE + 50 * 1000));
    upsertTask(db, gone('gone-a', 'awaiting_approval', BASE + 50 * 1000 + 1));
    for (let k = 0; k < 3; k += 1) {
      upsertTask(db, gone(`gone-t-${k}`, 'completed', BASE + 50 * 1000 + 10 + k));
    }

    const tasks = await readTasks(roster(2));

    const expected: string[] = [];
    for (const n of [1, 2]) {
      for (let k = 0; k < 3; k += 1) expected.push(terminalId(n, k));
    }
    expect(tasks.map((task) => task.id)).toEqual(expected);
    expect(tasks.every((task) => task.characterId !== 'ch-gone')).toBe(true);

    // 名册为空 ⇒ 世界里没有角色 ⇒ 一条不装（库里其实有 11 条）。
    expect(await readTasks([])).toEqual([]);
  });

  // --------------------------------------------------------------------------
  // ⑤ 回归对照：角色数 ≤ 5 时与旧装载逐条相同
  // --------------------------------------------------------------------------
  test('回归对照：2 个角色各 3 条任务（1 条 queued）⇒ 与旧装载逐条相同（期望值 = 基线 d19c3a44 的实跑输出）', async () => {
    upsertTask(db, row('r-1', 1, 'completed', BASE + 1));
    upsertTask(db, row('r-2', 1, 'failed', BASE + 2));
    upsertTask(db, row('r-3', 1, 'completed', BASE + 3));
    upsertTask(db, row('r-4', 2, 'queued', BASE + 11));
    upsertTask(db, row('r-5', 2, 'cancelled', BASE + 12));
    upsertTask(db, row('r-6', 2, 'completed', BASE + 13));

    const tasks = await readTasks(roster(2));

    expect(tasks.map((task) => [task.id, task.characterId, task.status, task.createdAt])).toEqual([
      ['r-1', 'ch-01', 'completed', BASE + 1],
      ['r-2', 'ch-01', 'failed', BASE + 2],
      ['r-3', 'ch-01', 'completed', BASE + 3],
      ['r-4', 'ch-02', 'queued', BASE + 11],
      ['r-5', 'ch-02', 'cancelled', BASE + 12],
      ['r-6', 'ch-02', 'completed', BASE + 13],
    ]);
  });

  test('回归对照：5 个角色各 25 条终态 ⇒ 公平窗口 = min(20, floor(100 ÷ 5)) = 20，与旧装载逐条相同（每角色最近 20 条）', async () => {
    seedTerminalHistory(db, 5, 25, bandedAt);

    const ids = (await readTasks(roster(5))).map((task) => task.id);

    const expected: string[] = [];
    for (let n = 1; n <= 5; n += 1) {
      for (let k = 5; k <= 24; k += 1) expected.push(terminalId(n, k));
    }
    expect(ids).toEqual(expected);
  });

  test('回归对照（时间戳跨角色交错）：成员与旧装载相同，顺序按合同 §2.B-4 改为全局 created_at 升序', async () => {
    upsertTask(db, row('i-1', 1, 'completed', BASE + 1));
    upsertTask(db, row('i-2', 1, 'failed', BASE + 4));
    upsertTask(db, row('i-3', 1, 'completed', BASE + 6));
    upsertTask(db, row('i-4', 2, 'queued', BASE + 2));
    upsertTask(db, row('i-5', 2, 'cancelled', BASE + 3));
    upsertTask(db, row('i-6', 2, 'completed', BASE + 5));

    const ids = (await readTasks(roster(2))).map((task) => task.id);

    // 旧装载（基线 d19c3a44 实跑输出）：按名册分组、组内升序 = i-1 i-2 i-3 i-4 i-5 i-6。
    //   成员相同；顺序是合同点名的改动（最终列表按 created_at 升序），不是逐条相同 —— 如实钉住。
    expect([...ids].sort()).toEqual(['i-1', 'i-2', 'i-3', 'i-4', 'i-5', 'i-6']);
    expect(ids).toEqual(['i-1', 'i-4', 'i-5', 'i-2', 'i-6', 'i-3']);
  });
});
