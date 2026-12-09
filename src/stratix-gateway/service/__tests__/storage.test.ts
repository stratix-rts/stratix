/**
 * 文件职责：service 侧存储归一（createServiceStorage，A3 / task_079）的单测 ——
 *   验三件事：
 *     ① 三个落库点（任务全文 / chat / exp_events）真写进库、读得回来；
 *     ② 守卫照旧（IPC 校验层迁过来后的同口径）：坏形状一律拒 —— 不写库、只记一行警告；
 *     ③ 组合根接线：storage 端口给出即接管落库口（exp.gained 落进库）。
 * 输入：无（自足单测；真 SQLite 文件库建在临时目录里，跑完删掉）。
 * 输出：断言失败即红。
 * 禁止事项：
 *   1. mock 掉数据库 —— 这里验的就是「真落库」，mock 掉就什么都没验；
 *   2. 用内存假库代替文件库 —— 落盘路径（关库重开能读回）由冒烟脚本验，单测只管语义。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { loadCharacters, type PersistedCharacterRecord } from '../../../app/services/persistence/game-save-dao';
import { loadTaskById } from '../../../app/services/persistence/task-record-dao';
import { MAX_CHARACTERS_PER_INSTANCE } from '../../../core/capacity';
import { PULL_TASK_UNASSIGNED_CHARACTER_ID } from '../../../core/types';
import { emitWorldEvent, resetBus } from '../../../core/bus';
import { createStore } from '../../../core/store';
import { destroyDatabase, getDatabase } from '../../../stratix-database';
import { createStratixService } from '../stratix-service';
import { createServiceStorage, type ServiceStorage } from '../storage';

/** 读一张表的行数（自报家门：直接从库里数 —— 证明落的是库，不是内存假象）。 */
function countRows(table: string): number {
  const row = getDatabase()
    .getDatabase()
    .prepare(`SELECT COUNT(*) AS n FROM ${table}`)
    .get() as { n?: number } | undefined;
  return Number(row?.n ?? 0);
}

/** 按条件数一张表的行数（与 countRows 同源：直接从库里数）。 */
function countRowsWhere(table: string, where: string, ...params: unknown[]): number {
  const row = getDatabase()
    .getDatabase()
    .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`)
    .get(...params) as { n?: number } | undefined;
  return Number(row?.n ?? 0);
}

describe('service 侧存储归一（createServiceStorage）', () => {
  let dir: string;
  let storage: ServiceStorage;
  let logs: string[];

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-service-storage-'));
    logs = [];
    storage = await createServiceStorage({ dataDir: dir, logger: (line) => logs.push(line) });
  });

  afterAll(() => {
    destroyDatabase();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(() => {
    logs.length = 0;
  });

  it('任务全文：落库 + 读回（completed 带输出全文）', () => {
    storage.persistTask({
      id: 'task-1',
      characterId: 'char-1',
      prompt: '干活',
      status: 'completed',
      output: '干完了：这是输出全文',
      createdAt: 1,
      startedAt: 2,
      endedAt: 3,
    });

    expect(storage.readTaskOutput('task-1')).toBe('干完了：这是输出全文');
    expect(countRows('character_tasks')).toBe(1);
  });

  it('任务全文：库里没有这条时返回 null（绝不编造）', () => {
    expect(storage.readTaskOutput('task-does-not-exist')).toBeNull();
  });

  it('对话消息：落库 + 读回（时间正序：user 在前）', () => {
    storage.persistChatMessage({ characterId: 'char-2', role: 'user', text: '在吗', sessionRef: null });
    storage.persistChatMessage({ characterId: 'char-2', role: 'assistant', text: '在', sessionRef: 'sess-9' });

    const messages = storage.loadChatMessages('char-2', 50);
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({ role: 'user', content: '在吗' });
    expect(messages[1]).toMatchObject({ role: 'assistant', content: '在', sessionRef: 'sess-9' });
  });

  it('对话历史：beforeId 游标向前翻页（取更早的一段）', () => {
    storage.persistChatMessage({ characterId: 'char-3', role: 'user', text: '一', sessionRef: null });
    storage.persistChatMessage({ characterId: 'char-3', role: 'user', text: '二', sessionRef: null });
    storage.persistChatMessage({ characterId: 'char-3', role: 'user', text: '三', sessionRef: null });

    const all = storage.loadChatMessages('char-3', 50);
    expect(all).toHaveLength(3);
    const earlier = storage.loadEarlierChatMessages('char-3', all[2].id, 50);
    expect(earlier.map((row) => row.content)).toEqual(['一', '二']);
  });

  it('经验事件：落库 + 读回；level_up 行的 delta 强制 0', () => {
    storage.persistExpEvent({
      characterId: 'char-4',
      delta: 5,
      reason: 'chat_round',
      level: null,
      createdAt: 10,
    });
    storage.persistExpEvent({ characterId: 'char-4', delta: 7, reason: 'level_up', level: 2, createdAt: 11 });

    const rows = getDatabase()
      .getDatabase()
      .prepare('SELECT reason, delta, level FROM exp_events WHERE character_id = ? ORDER BY id')
      .all('char-4') as Array<{ reason: string; delta: number; level: number | null }>;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ reason: 'chat_round', delta: 5, level: null });
    // level_up 是里程碑行：delta 恒 0（语义收敛在一处）。
    expect(rows[1]).toMatchObject({ reason: 'level_up', delta: 0, level: 2 });
  });

  it('守卫：坏形状一律拒（不写库 + 记一行警告）', () => {
    const before = countRows('character_tasks');

    storage.persistTask({
      id: 'task-bad',
      characterId: 'char-1',
      prompt: '干活',
      status: 'not-a-status' as never,
      output: '',
      createdAt: 1,
      startedAt: null,
      endedAt: null,
    });

    expect(countRows('character_tasks')).toBe(before);
    expect(logs.some((line) => line.includes('bad status'))).toBe(true);
  });

  it('严格落库口 persistTaskStrict（SAC A1）：认领快照写完立刻原子落盘（同一个同步段里盘上就有了）；坏形状抛错且不写', () => {
    const strict = storage.persistTaskStrict;
    if (!strict) throw new Error('严格落库口没接上');
    const dbFile = path.join(dir, 'stratix.db.sqlite');
    const claimed = {
      id: 'task-strict-claim',
      characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
      prompt: '# 待领的活\n\n正文',
      status: 'running' as const,
      output: '',
      createdAt: 10,
      startedAt: 11,
      endedAt: null,
      source: 'pull' as const,
      claim: { workerId: 'worker-strict', epoch: 1, claimedAt: 11, leaseUntil: 20 },
      pipeline: { stage: 'implementing' as const, attempts: 1 },
    };

    // 调用一返回（没等 100ms 防抖保存）：库里有、盘上的库文件里也有这次写入的标记。
    expect(fs.readFileSync(dbFile).includes(Buffer.from('worker-strict'))).toBe(false);
    strict(claimed);
    expect(fs.readFileSync(dbFile).includes(Buffer.from('worker-strict'))).toBe(true);
    expect(loadTaskById(getDatabase().getDatabase() as never, 'task-strict-claim')).toMatchObject({
      status: 'running',
      source: 'pull',
      claim: { workerId: 'worker-strict', epoch: 1 },
      pipeline: { stage: 'implementing', attempts: 1 },
    });

    // 守卫口径与尽力口一致（坏形状不写库）；区别是这里**抛错**——调用方据此判「没落上」。
    const before = countRows('character_tasks');
    expect(() => strict({ ...claimed, id: 'task-strict-bad', status: 'not-a-status' as never })).toThrow(
      /bad status/
    );
    expect(countRows('character_tasks')).toBe(before);
  });

  it('守卫：非 level_up 行带 level 被拒；消息角色词表外被拒', () => {
    const beforeExp = countRows('exp_events');
    const beforeChat = countRows('character_chat_messages');

    storage.persistExpEvent({
      characterId: 'char-5',
      delta: 1,
      reason: 'chat_round',
      level: 3,
      createdAt: 12,
    });
    storage.persistChatMessage({
      characterId: 'char-5',
      role: 'narrator' as never,
      text: '越权角色',
      sessionRef: null,
    });

    expect(countRows('exp_events')).toBe(beforeExp);
    expect(countRows('character_chat_messages')).toBe(beforeChat);
    expect(logs.some((line) => line.includes('level only allowed on level_up rows'))).toBe(true);
    expect(logs.some((line) => line.includes('bad role'))).toBe(true);
  });

  it('组合根接线：storage 端口给出即接管经验事件落库口', () => {
    resetBus();
    const service = createStratixService({ store: createStore(), storage });
    const created = service.character.createCharacter({
      name: '存储测试角色',
      agentKind: 'claude-code',
      skinId: 'skin-default',
    });
    expect(created.ok).toBe(true);
    const characterId = created.ok ? created.character.id : '';

    const before = countRows('exp_events');
    emitWorldEvent({
      type: 'exp.gained',
      characterId,
      source: 'chat_round',
      amount: 3,
    });

    expect(countRows('exp_events')).toBe(before + 1);

    service.stop();
    resetBus();
  });

  // ===== 角色档案写穿口（@since mission_228 S1）=====
  //   验三件事：新端口真落库且读得回来；坏形状拒入且不抛；超容量拒入（老行改档照写）。

  /** 造一条形状合法的角色记录（缺省归 `wsp_wt` 副本）。 */
  const characterRecord = (
    overrides: Partial<PersistedCharacterRecord> = {}
  ): PersistedCharacterRecord => ({
    id: 'char-wt-1',
    name: '写穿角色',
    agentKind: 'claude-code',
    persona: '人设',
    level: 2,
    exp: 30,
    appearanceJson: JSON.stringify({ bodyType: 'male', parts: { body: 'light' } }),
    bodyType: 'male',
    skinId: 'skin-default',
    externalSessionId: null,
    contextEnabled: false,
    createdAt: 1234,
    instanceId: 'wsp_wt',
    ...overrides,
  });

  it('角色写穿口：落库 + 读回（instance_id 随记录落，created_at 首次入库）', () => {
    const written = storage.upsertCharacters?.([characterRecord()]);
    expect(written).toBe(1);

    const rows = loadCharacters(getDatabase().getDatabase() as never, { instanceId: 'wsp_wt' });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: 'char-wt-1',
      name: '写穿角色',
      agentKind: 'claude-code',
      persona: '人设',
      level: 2,
      exp: 30,
      bodyType: 'male',
      skinId: 'skin-default',
      contextEnabled: false,
      createdAt: 1234,
      instanceId: 'wsp_wt',
    });
    // 别的副本读不到这一行（副本隔离靠 instance_id 列）。
    expect(loadCharacters(getDatabase().getDatabase() as never, { instanceId: 'wsp_other' })).toEqual(
      []
    );
  });

  it('守卫：角色档案坏形状一律拒（不写库 + 记一行警告，不抛）', () => {
    const before = countRows('characters');

    const written = storage.upsertCharacters?.([
      characterRecord({ id: 'char-bad-name', name: '' }),
      characterRecord({ id: 'char-bad-level', level: Number.NaN }),
      characterRecord({ id: 'char-bad-instance', instanceId: '' }),
    ]);

    expect(written).toBe(0);
    expect(countRows('characters')).toBe(before);
    expect(logs.some((line) => line.includes('bad name'))).toBe(true);
    expect(logs.some((line) => line.includes('bad level'))).toBe(true);
    expect(logs.some((line) => line.includes('bad instanceId'))).toBe(true);
  });

  it('容量守门：新行超每副本上限拒入（老行改档照写）', () => {
    const instanceId = 'wsp_cap';
    const batch = Array.from({ length: MAX_CHARACTERS_PER_INSTANCE }, (_, index) =>
      characterRecord({ id: `char-cap-${index}`, name: `容量角色${index}`, instanceId })
    );
    expect(storage.upsertCharacters?.(batch)).toBe(MAX_CHARACTERS_PER_INSTANCE);

    // 第 65 个**新行**：拒入（不写库 + 记一行警告）。
    expect(
      storage.upsertCharacters?.([
        characterRecord({ id: 'char-cap-over', name: '超容量', instanceId }),
      ])
    ).toBe(0);
    expect(
      countRowsWhere('characters', 'instance_id = ?', instanceId)
    ).toBe(MAX_CHARACTERS_PER_INSTANCE);
    expect(logs.some((line) => line.includes('超容量上限'))).toBe(true);

    // **老行**改档不受容量限制（否则副本满位时改个名字都写不进去）。
    expect(
      storage.upsertCharacters?.([
        characterRecord({ id: 'char-cap-0', name: '满位后改名', instanceId }),
      ])
    ).toBe(1);
    const renamed = loadCharacters(getDatabase().getDatabase() as never, { instanceId }).find(
      (row) => row.id === 'char-cap-0'
    );
    expect(renamed?.name).toBe('满位后改名');
  });
});
