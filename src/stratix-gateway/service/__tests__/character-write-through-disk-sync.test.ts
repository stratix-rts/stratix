/**
 * 文件职责：**「返回即已落」落在磁盘**（task_1797199053322_1）的钉住测试 —— R3 复盘的口径修正。
 *
 * 背景（reports/weak-model/release-7d8893dc-verify.md R3）：发布验证在命令返回后立刻拷库文件，
 *   用独立 SQLite 查拷贝，~105ms 内查不到新行 ⇒ 「写穿是同步的」合同被判 FAIL。
 * 复盘结论（reports/weak-model/wal-write-through-verdict.md）：本仓驱动是 sql.js **内存适配器**
 *   （无 WAL / journal，StratixDatabase.ts 不支持），每次 stmt.run 只 scheduleSave() 标脏 +
 *   100ms 防抖落盘 —— 写穿同步进**内存库**，磁盘要等防抖窗（实测 ~103ms 可见）。
 *   ⇒ 这不是 WAL 可见性，是**真异步落盘**；修复：写穿落库点（storage.ts 的 upsertCharacters /
 *   deleteCharacter）照 `persistTaskStrict` 的同一手势补 `saveAtomically()`（export → 临时文件 →
 *   rename，原子替换）。
 *
 * 本文件钉住的是修后合同：**命令返回瞬间，磁盘字节里就能看到新行** —— 两个独立于内存库的读法：
 *   a. 拷走库文件、用另一套 SQLite 引擎（node:sqlite）读拷贝（复刻 R3 的读法）；
 *   b. 对同一路径开第二条连接（同文件、不同连接）。
 * 两个读法在修前都 NOT_FOUND（复现探针 3/3 轮，probeMs≤1ms），修后必须 FOUND。
 *
 * 禁止事项（与 character-write-through.test.ts 同一口径）：
 *   1. mock 数据库 / 内存假库 —— 验的就是磁盘字节；
 *   2. sleep 等防抖窗 —— 那是在测「最终一致」，不是「返回即已落」；本文件全部断言都是同步的，
 *      命令返回后立刻读，不等任何定时器；
 *   3. 直接改 store 造状态 —— 状态必须经总线命令落地。
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { emitCommand, resetBus } from '../../../core/bus';
import { createStore } from '../../../core/store';
import { destroyDatabase } from '../../../stratix-database';
import { createStratixService } from '../stratix-service';
import { createServiceStorage, type ServiceStorage } from '../storage';

/** node:sqlite 无类型声明（@types/node@20 没有 sqlite 模块）—— 形状收窄到本测试用到的口。 */
interface DiskStatement {
  get(...params: unknown[]): unknown;
}
interface DiskConnection {
  prepare(sql: string): DiskStatement;
  close(): void;
}
const DatabaseSync = require('node:sqlite').DatabaseSync as new (p: string) => DiskConnection;

const INSTANCE = 'wsp_disk_sync';

describe('组合根 · 角色写穿「返回即已落」落在磁盘（task_1797199053322_1）', () => {
  let dir: string;
  let storage: ServiceStorage;

  const dbPath = (): string => path.join(dir, 'stratix.db.sqlite');

  /** 读法 a（复刻 R3）：拷走库文件，独立 SQLite 引擎读拷贝 —— 读的是磁盘字节，不碰内存库。 */
  const rowInDiskCopy = (name: string): Record<string, unknown> | undefined => {
    const copyPath = `${dbPath()}.disk-sync-copy`;
    fs.copyFileSync(dbPath(), copyPath);
    const conn = new DatabaseSync(copyPath);
    const row = conn.prepare('SELECT id, name, instance_id FROM characters WHERE name = ?').get(name) as
      | Record<string, unknown>
      | undefined;
    conn.close();
    fs.rmSync(copyPath, { force: true });
    return row;
  };

  /** 读法 b：同一路径开第二条连接（同文件、不同连接）。 */
  const rowViaSecondConnection = (name: string): Record<string, unknown> | undefined => {
    const conn = new DatabaseSync(dbPath());
    const row = conn.prepare('SELECT id, name FROM characters WHERE name = ?').get(name) as
      | Record<string, unknown>
      | undefined;
    conn.close();
    return row;
  };

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-write-through-disk-'));
    storage = await createServiceStorage({ dataDir: dir, logger: () => {} });
  });

  afterAll(() => {
    destroyDatabase();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(() => {
    resetBus();
  });

  afterEach(() => {
    resetBus();
  });

  it('character.create 返回瞬间，磁盘拷贝与第二条连接都能看到新行（无 sleep、不等防抖窗）', () => {
    const store = createStore({ activeInstanceId: INSTANCE });
    const service = createStratixService({ store, storage, logger: () => {} });

    emitCommand({
      type: 'character.create',
      name: '落盘钉',
      agentKind: 'claude-code',
      skinId: 'skin-default',
    });
    const characterId =
      store.getState().characters.find((character) => character.name === '落盘钉')?.id ?? '';
    expect(characterId).not.toBe('');

    // 命令已返回 ⇒ 两个独立读法**此刻**都必须可见（修前这里两读都是 NOT_FOUND）。
    const copyRow = rowInDiskCopy('落盘钉');
    expect(copyRow).toBeDefined();
    expect(copyRow?.id).toBe(characterId);
    expect(copyRow?.instance_id).toBe(INSTANCE);

    const secondConnRow = rowViaSecondConnection('落盘钉');
    expect(secondConnRow).toBeDefined();
    expect(secondConnRow?.id).toBe(characterId);

    service.stop();
  });

  it('character.name.update 返回瞬间，磁盘拷贝里已是新名字（更新路径同一口径）', () => {
    const store = createStore({ activeInstanceId: INSTANCE });
    const service = createStratixService({ store, storage, logger: () => {} });

    emitCommand({
      type: 'character.create',
      name: '落盘钉乙',
      agentKind: 'claude-code',
      skinId: 'skin-default',
    });
    const characterId =
      store.getState().characters.find((character) => character.name === '落盘钉乙')?.id ?? '';
    expect(characterId).not.toBe('');

    emitCommand({ type: 'character.name.update', characterId, name: '落盘钉乙改' });

    // 旧名字消失、新名字就位 —— 同一时刻，磁盘拷贝里查（无 sleep）。
    expect(rowInDiskCopy('落盘钉乙')).toBeUndefined();
    expect(rowInDiskCopy('落盘钉乙改')?.id).toBe(characterId);

    service.stop();
  });

  it('character.delete 返回瞬间，磁盘拷贝里那行已经没了（删除路径同一口径）', () => {
    const store = createStore({ activeInstanceId: INSTANCE });
    const service = createStratixService({ store, storage, logger: () => {} });

    emitCommand({
      type: 'character.create',
      name: '落盘钉丙',
      agentKind: 'claude-code',
      skinId: 'skin-default',
    });
    const characterId =
      store.getState().characters.find((character) => character.name === '落盘钉丙')?.id ?? '';
    expect(characterId).not.toBe('');

    emitCommand({ type: 'character.delete', characterId });

    expect(rowInDiskCopy('落盘钉丙')).toBeUndefined();

    service.stop();
  });
});
