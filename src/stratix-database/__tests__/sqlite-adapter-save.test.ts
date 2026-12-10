/**
 * 单测：sqlite-adapter 的落盘原子性（SAC FIX6 · L1-M3）。
 *
 * 修前 `save()` 是 writeFileSync 直写目标文件 —— 先截断再写，写一半的窗口里并发读口
 *   （救场 CLI / 运维复制库文件）读到 0 字节或截断库（评审探针实测：任意比例截断都报
 *   `database disk image is malformed`）。修后 save 与 saveAtomically 收敛为同一原子手势
 *   （export → 临时文件 → rename）。
 *
 * 覆盖：
 *   - **反例（修前必红）**：save() 写一半崩进程 ⇒ 目标库文件不被截断，仍是上一次的完整整库
 *     （修前 writeFileSync 直写目标 —— 半截写直接毁掉唯一一份库文件）；
 *   - save() 落盘后目标文件是**整库**（新连接读得回行），同目录无 `.tmp-` 残留；
 *   - 对已存在文件反复 save（覆盖路径）同样干净；
 *   - 防抖保存（scheduleSave）走的同一手势，落盘同样无残留。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import * as fse from 'fs-extra';

import { Database } from '@/stratix-database/sqlite-adapter';

// fs-extra 的导出属性不可重定义（graceful-fs 化），jest.spyOn 会报 Cannot redefine ——
// 改用模块工厂：除 writeFileSync 换成可编排的 jest.fn（默认绑定真实现）外全走真模块。
jest.mock('fs-extra', () => {
  const actual = jest.requireActual('fs-extra') as typeof import('fs-extra');
  return { ...actual, writeFileSync: jest.fn(actual.writeFileSync.bind(actual)) };
});

import {
  ensureCharacterTasksTable,
  upsertTask,
  type PersistedTaskRecord,
} from '@/app/services/persistence/task-record-dao';

jest.setTimeout(30_000);

function record(id: string, patch: Partial<PersistedTaskRecord> = {}): PersistedTaskRecord {
  return {
    id,
    characterId: 'ch_save',
    prompt: `落盘原子性自测 ${id}`,
    status: 'queued',
    output: '',
    createdAt: 1_700_000_000_000,
    startedAt: null,
    endedAt: null,
    ...patch,
  };
}

describe('sqlite-adapter 落盘原子性（SAC FIX6 · L1-M3）', () => {
  let dir: string;
  let db: Database;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'l1-adapter-'));
    db = new Database(path.join(dir, 'stratix.db.sqlite'));
    await db.initialize();
    ensureCharacterTasksTable(db as never);
  });

  afterEach(() => {
    db.close(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const tmpResidues = (): string[] =>
    fs.readdirSync(dir).filter((name) => name.includes('.tmp-'));

  it('写一半崩溃：save() 半截写不碰目标文件，目标库仍是上一次的完整整库（修前目标被截断报废）', async () => {
    upsertTask(db as never, record('task_a1'));
    db.save(); // 第一次：真实完整落盘（此刻磁盘上是一份完整整库）

    // 模拟断电：从现在起 writeFileSync 只落到前 16 字节就「崩进程」（抛错）。
    const realWrite = (jest.requireActual('fs-extra') as typeof import('fs-extra')).writeFileSync;
    const writeMock = fse.writeFileSync as unknown as jest.Mock;
    writeMock.mockImplementation((file: string, data: Buffer) => {
      realWrite(file, data.subarray(0, 16));
      throw new Error('模拟写一半崩溃（SAC FIX6 · L1-M3 反例）');
    });
    upsertTask(db as never, record('task_a2', { status: 'running', startedAt: 1 }));
    expect(() => db.save()).toThrow('模拟写一半崩溃');
    // 精确还原为真实现（mockRestore 对 jest.fn 造的 mock 会清成空实现 —— writeFileSync
    //   变成不写任何东西的 no-op，后续用例的 rename 全 ENOENT）。
    writeMock.mockImplementation(realWrite);
    // 立刻关库（跳过落盘）：崩在写一半 ⇒ dirty 仍挂着防抖定时器 —— 不关的话定时器随后
    //   触发 saveAtomically 会把内存整库（含 a2）补写进目标文件，毁掉「幸存库」的证据面。
    //   关库后 initialized=false，定时器回调里的 save 是安全空转。
    db.close(true);

    // 目标文件幸存：新连接读得回第一次落盘的全部行；崩溃时刻未落盘的行不凭空出现。
    const reopened = new Database(path.join(dir, 'stratix.db.sqlite'));
    await reopened.initialize();
    const like = reopened as never;
    ensureCharacterTasksTable(like);
    const reader = like as unknown as {
      prepare: (sql: string) => { get: (...params: unknown[]) => unknown };
    };
    expect(reader.prepare('SELECT id, status FROM character_tasks WHERE id = ?').get('task_a1'))
      .toMatchObject({ id: 'task_a1', status: 'queued' });
    expect(reader.prepare('SELECT id FROM character_tasks WHERE id = ?').get('task_a2'))
      .toBeUndefined();
    reopened.close(true);
  });

  it('save() 落盘整库可再开、无 tmp 残留；对已存在文件重复 save 同样干净', async () => {
    upsertTask(db as never, record('task_a1'));
    upsertTask(db as never, record('task_a2', { status: 'running', startedAt: 1 }));
    db.save();
    expect(tmpResidues()).toEqual([]);

    // 落盘的是整库：新连接读得回全部行（不是半截库）。
    const reopened = new Database(path.join(dir, 'stratix.db.sqlite'));
    await reopened.initialize();
    const like = reopened as never;
    ensureCharacterTasksTable(like);
    const row = (
      like as { prepare: (sql: string) => { get: (...params: unknown[]) => unknown } }
    )
      .prepare('SELECT id, status FROM character_tasks ORDER BY id')
      .get();
    expect(row).toMatchObject({ id: 'task_a1', status: 'queued' });
    reopened.close(true);

    // 覆盖路径（目标文件已存在）再来一次，同样无残留、可读。
    upsertTask(db as never, record('task_a1', { status: 'completed', endedAt: 2 }));
    db.save();
    expect(tmpResidues()).toEqual([]);
    const again = new Database(path.join(dir, 'stratix.db.sqlite'));
    await again.initialize();
    const likeAgain = again as never;
    ensureCharacterTasksTable(likeAgain);
    const updated = (
      likeAgain as { prepare: (sql: string) => { get: (...params: unknown[]) => unknown } }
    )
      .prepare('SELECT status FROM character_tasks WHERE id = ?')
      .get('task_a1');
    expect(updated).toMatchObject({ status: 'completed' });
    again.close(true);
  });

  it('防抖保存（scheduleSave）走同一原子手势：落盘后无 tmp 残留、整库可读', async () => {
    upsertTask(db as never, record('task_b1'));
    db.scheduleSave();
    // 防抖窗口 100ms，留足余量等落盘。
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(tmpResidues()).toEqual([]);
    const reopened = new Database(path.join(dir, 'stratix.db.sqlite'));
    await reopened.initialize();
    const like = reopened as never;
    ensureCharacterTasksTable(like);
    const row = (
      like as { prepare: (sql: string) => { get: (...params: unknown[]) => unknown } }
    )
      .prepare('SELECT id FROM character_tasks WHERE id = ?')
      .get('task_b1');
    expect(row).toMatchObject({ id: 'task_b1' });
    reopened.close(true);
  });
});
