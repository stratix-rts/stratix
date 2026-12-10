/**
 * 文件职责：**组合根角色写穿**（mission_228 S2）的单测 —— 验「运行期角色写命令不再只进 store」：
 *   ① 五条写命令（建档 / 改名 / 改人设 / 改形象 / 上下文开关）各一条：命令返回后**立即**查库，
 *      库行与 store 视图一致、`instance_id` 正确（同步写穿，不依赖 500ms 防抖窗口）；
 *   ①-b 改绑 / 解绑（character.model.update，schema v18 / mission_1796737326195_6 S2）：同一严格口径 ——
 *      命令返回后库行 model 立即与新绑定一致；被拒 ⇒ 不落库；
 *   ①-c 世界态快照的角色记录带 model（重启按快照优先恢复）：序列化 → 反序列化后恢复出来的视图仍带绑定；
 *   ② 写命令被 core 拒 ⇒ **不落库**（被拒 = 状态没变，一行都不许落）；
 *   ③ storage 缺席（Electron 拓扑）⇒ 五条命令照常工作、不报错、不落库；
 *   ④ 多副本不串写：在副本 B 建角色 ⇒ 库里 `instance_id` = B，切到 A 读不到 B 的行。
 * 输入：无（自足单测；真 SQLite 文件库建在临时目录里，跑完删掉）。
 * 输出：断言失败即红。
 * 禁止事项：
 *   1. mock 掉数据库 / 用内存假库 —— 这里验的就是「真落库」；
 *   2. 直接改 store 来"造"状态 —— 状态必须经总线命令落地（否则测的不是真实通路）；
 *   3. 在这里复制第二份「视图 ↔ 记录」翻译 —— 期望行由 character-record 的
 *      `characterViewToRecord` 推出来（翻译只有那一处）。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  characterViewToRecord,
  recordToCharacterView,
} from '../../../app/services/persistence/character-record';
import {
  loadCharacters,
  type SqliteDatabaseLike,
} from '../../../app/services/persistence/game-save-dao';
import { emitCommand, resetBus } from '../../../core/bus';
import { createStore, type CoreStore } from '../../../core/store';
import { destroyDatabase, getDatabase } from '../../../stratix-database';
import { createStratixService } from '../stratix-service';
import { createServiceStorage, type ServiceStorage } from '../storage';
import {
  buildSnapshotInjection,
  buildWorldSnapshot,
  parseWorldSnapshot,
} from '../world-snapshot';

const INSTANCE_A = 'wsp_wt_a';
const INSTANCE_B = 'wsp_wt_b';

describe('组合根 · 角色写穿（mission_228 S2）', () => {
  let dir: string;
  let storage: ServiceStorage;
  let logs: string[];
  const db = (): SqliteDatabaseLike => getDatabase().getDatabase() as unknown as SqliteDatabaseLike;

  /** 某角色在库里的那一行（没有 ⇒ undefined）。 */
  const rowOf = (characterId: string): Record<string, unknown> | undefined =>
    db().prepare('SELECT * FROM characters WHERE id = ?').get(characterId) as
      | Record<string, unknown>
      | undefined;

  /**
   * 断言「库里那一行 == store 里那份视图」（用唯一的翻译推期望行，不在这里抄第二份映射）。
   */
  const expectRowMatchesView = (store: CoreStore, characterId: string): void => {
    const view = store.getState().characters.find((character) => character.id === characterId);
    expect(view).toBeDefined();
    if (!view) return;
    const expected = characterViewToRecord(view, Number(rowOf(characterId)?.created_at ?? 0));
    expect(rowOf(characterId)).toMatchObject({
      id: expected.id,
      name: expected.name,
      kind: expected.agentKind,
      persona: expected.persona,
      level: expected.level,
      exp: expected.exp,
      appearance: expected.appearanceJson,
      body_type: expected.bodyType,
      skin_id: expected.skinId,
      external_session_id: expected.externalSessionId,
      context_enabled: expected.contextEnabled ? 1 : 0,
      instance_id: expected.instanceId ?? null,
      // schema v18（mission_1796737326195_6）：角色级模型绑定落库；未绑定 = NULL（不编默认模型）。
      model: expected.model ?? null,
    });
  };

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-character-write-through-'));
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

  afterEach(() => {
    resetBus();
  });

  it('五条写命令：命令返回后立即查库，库行与视图一致且 instance_id 正确', () => {
    const store = createStore({ activeInstanceId: INSTANCE_A });
    const service = createStratixService({ store, storage, logger: (line) => logs.push(line) });

    // ① 建档 —— 命令返回即查库（同步写穿，不等防抖窗口）。
    emitCommand({
      type: 'character.create',
      name: '写穿甲',
      agentKind: 'claude-code',
      skinId: 'skin-default',
      persona: '初始人设',
      appearance: { bodyType: 'male', parts: { body: 'light' } },
    });
    const characterId = store.getState().characters[0]?.id ?? '';
    expect(characterId).not.toBe('');
    expect(rowOf(characterId)).toBeDefined();
    expect(rowOf(characterId)?.instance_id).toBe(INSTANCE_A);
    expectRowMatchesView(store, characterId);
    const createdAt = rowOf(characterId)?.created_at;

    // ② 改名
    emitCommand({ type: 'character.name.update', characterId, name: '写穿乙' });
    expect(rowOf(characterId)?.name).toBe('写穿乙');
    expectRowMatchesView(store, characterId);

    // ③ 改人设
    emitCommand({ type: 'character.persona.update', characterId, prompt: '更稳一些' });
    expect(rowOf(characterId)?.persona).toBe('更稳一些');
    expectRowMatchesView(store, characterId);

    // ④ 改形象
    emitCommand({
      type: 'character.appearance.update',
      characterId,
      appearance: { bodyType: 'female', parts: { body: 'dark' } },
    });
    expect(rowOf(characterId)?.body_type).toBe('female');
    expectRowMatchesView(store, characterId);

    // ⑤ 上下文开关（结果面只有 enabled ⇒ 包装层从 store 按 id 取档案）
    emitCommand({ type: 'character.contextEnabled.update', characterId, enabled: false });
    expect(rowOf(characterId)?.context_enabled).toBe(0);
    expectRowMatchesView(store, characterId);

    // 全程只写这一个角色 id；created_at 由 DAO 冲突不改（首见时刻沿用）。
    expect(rowOf(characterId)?.created_at).toBe(createdAt);
    expect(loadCharacters(db(), { instanceId: INSTANCE_A }).map((row) => row.id)).toEqual([
      characterId,
    ]);

    // ⑥（追加，schema v18 / mission_1796737326195_6）建档带 model —— 命令返回即查库：
    //    model 列已是新值（同步写穿，不是最终一致）。
    //    改绑 / 解绑的同类严格断言见文末「改绑 / 解绑」用例（S2 接线后由写穿包装层保证）。
    emitCommand({
      type: 'character.create',
      name: '写穿丙',
      agentKind: 'claude-code',
      skinId: 'skin-default',
      model: 'newapi/qwen4-35b-a3b',
    });
    const boundId =
      store.getState().characters.find((character) => character.name === '写穿丙')?.id ?? '';
    expect(boundId).not.toBe('');
    expect(rowOf(boundId)?.model).toBe('newapi/qwen4-35b-a3b');
    expectRowMatchesView(store, boundId);

    service.stop();
  });

  it('写命令被 core 拒 ⇒ 不落库', () => {
    const store = createStore({ activeInstanceId: INSTANCE_A });
    // 先让一个 **storage 缺席** 的服务建档：角色进了 store，库里没有它的行
    // （storage 缺席 ⇒ 不写穿，这是合同里写明的行为）。
    const bare = createStratixService({ store, logger: (line) => logs.push(line) });
    emitCommand({
      type: 'character.create',
      name: '被拒角色',
      agentKind: 'claude-code',
      skinId: 'skin-default',
    });
    const characterId = store.getState().characters[0]?.id ?? '';
    expect(rowOf(characterId)).toBeUndefined();
    bare.stop();
    resetBus();

    const service = createStratixService({ store, storage, logger: (line) => logs.push(line) });

    // core 拒（empty-name）：状态不变 ⇒ **一行都不许落库**。
    emitCommand({ type: 'character.name.update', characterId, name: '   ' });
    expect(store.getState().characters[0]?.name).toBe('被拒角色');
    expect(rowOf(characterId)).toBeUndefined();

    // core 拒（not-found）：库里更不该凭空多一行。
    emitCommand({ type: 'character.name.update', characterId: 'c-ghost', name: '幽灵' });
    expect(rowOf('c-ghost')).toBeUndefined();

    // core 拒的建档（同名）同样不落库。
    emitCommand({
      type: 'character.create',
      name: '被拒角色',
      agentKind: 'claude-code',
      skinId: 'skin-default',
    });
    expect(store.getState().characters).toHaveLength(1);

    service.stop();
  });

  it('storage 缺席（Electron 拓扑）⇒ 五条命令照常工作、不报错、不落库', () => {
    const store = createStore({ activeInstanceId: INSTANCE_A });
    const service = createStratixService({ store, logger: (line) => logs.push(line) });

    expect(() => {
      emitCommand({
        type: 'character.create',
        name: '无存储角色',
        agentKind: 'claude-code',
        skinId: 'skin-default',
        appearance: { bodyType: 'male', parts: { body: 'light' } },
      });
      const characterId = store.getState().characters[0]?.id ?? '';
      emitCommand({ type: 'character.name.update', characterId, name: '无存储改名' });
      emitCommand({ type: 'character.persona.update', characterId, prompt: '无存储人设' });
      emitCommand({
        type: 'character.appearance.update',
        characterId,
        appearance: { bodyType: 'female', parts: { body: 'dark' } },
      });
      emitCommand({ type: 'character.contextEnabled.update', characterId, enabled: false });
    }).not.toThrow();

    // 内存态照常落地（行为与今天逐字相同），库里一行都没有。
    const characterId = store.getState().characters[0]?.id ?? '';
    expect(store.getState().characters[0]).toMatchObject({
      name: '无存储改名',
      persona: '无存储人设',
      contextEnabled: false,
    });
    expect(rowOf(characterId)).toBeUndefined();

    service.stop();
  });

  it('多副本不串写：副本 B 建的角色落 instance_id = B，切到 A 读不到', () => {
    const store = createStore({ activeInstanceId: INSTANCE_B });
    const service = createStratixService({ store, storage, logger: (line) => logs.push(line) });

    emitCommand({
      type: 'character.create',
      name: '副本B角色',
      agentKind: 'claude-code',
      skinId: 'skin-default',
    });
    const characterId = store.getState().characters[0]?.id ?? '';

    // 库行自己说清了归属 = B；视图也盖章了（core 建档时盖的）。
    expect(rowOf(characterId)?.instance_id).toBe(INSTANCE_B);
    expect(store.getState().characters[0]?.instanceId).toBe(INSTANCE_B);

    // 切到 A 读不到 B 的行（读口按 COALESCE(instance_id) 过滤）；本文件共用一个库，
    //   A 名下可能已有前一个用例落的行 —— 断言的是「B 的那一行不在 A 的读结果里」。
    expect(loadCharacters(db(), { instanceId: INSTANCE_A }).map((row) => row.id)).not.toContain(
      characterId
    );
    expect(loadCharacters(db(), { instanceId: INSTANCE_B }).map((row) => row.id)).toEqual([
      characterId,
    ]);

    // 只动那一个 id：改 B 的角色名后，归属仍是 B，且 A 的行一个都没被碰。
    const rowsInA = loadCharacters(db(), { instanceId: INSTANCE_A });
    emitCommand({ type: 'character.name.update', characterId, name: '副本B改名' });
    expect(rowOf(characterId)?.name).toBe('副本B改名');
    expect(rowOf(characterId)?.instance_id).toBe(INSTANCE_B);
    expect(loadCharacters(db(), { instanceId: INSTANCE_A })).toEqual(rowsInA);

    service.stop();
  });

  // ============================================================================
  // 改绑 / 解绑写穿 + 快照带 model（schema v18，mission_1796737326195_6；S2 接线 task_1796750621014_6）：
  // S1 只做了落库层，这两处接线当时不在写范围内、由两条【现状缺口】用例钉着 bug 现状；
  // 接线补齐后翻成严格口径 —— 改完库行立即是新值、按快照恢复回来的视图仍带绑定。
  // ============================================================================

  it('改绑 / 解绑（character.model.update）接同步写穿：命令返回后库行 model 立即与新绑定一致', () => {
    const store = createStore({ activeInstanceId: INSTANCE_A });
    const service = createStratixService({ store, storage, logger: (line) => logs.push(line) });

    // 建档带 model：五条写命令之一，写穿已接 ⇒ 库行立即是新值。
    emitCommand({
      type: 'character.create',
      name: '写穿改绑',
      agentKind: 'claude-code',
      skinId: 'skin-default',
      model: 'newapi/qwen4-35b-a3b',
    });
    const characterId = store.getState().characters[0]?.id ?? '';
    expect(rowOf(characterId)?.model).toBe('newapi/qwen4-35b-a3b');
    expectRowMatchesView(store, characterId);

    // 改绑：命令返回即查库 —— 库行已是新模型（同步写穿，不等防抖窗口）。
    emitCommand({ type: 'character.model.update', characterId, model: 'newapi/glm-5.3-flash' });
    expect(store.getState().characters[0]?.model).toBe('newapi/glm-5.3-flash');
    expect(rowOf(characterId)?.model).toBe('newapi/glm-5.3-flash');
    expectRowMatchesView(store, characterId);

    // 解绑：视图 model 为显式 null ⇒ 库行 NULL（解绑必须能落库，不能被当成「没带」而留着旧模型）。
    emitCommand({ type: 'character.model.update', characterId, model: null });
    expect(store.getState().characters[0]?.model).toBeNull();
    expect(rowOf(characterId)?.model).toBeNull();
    expectRowMatchesView(store, characterId);
    // 读口同源：读回的记录不带 model 键（NULL = 未绑定，不编默认模型）。
    expect(
      loadCharacters(db(), { instanceId: INSTANCE_A }).find((row) => row.id === characterId)
    ).not.toHaveProperty('model');

    service.stop();
  });

  it('改绑 / 解绑被 core 拒 ⇒ 不落库（角色不在档 / 标识形状非法）', () => {
    const store = createStore({ activeInstanceId: INSTANCE_A });
    const service = createStratixService({ store, storage, logger: (line) => logs.push(line) });

    emitCommand({
      type: 'character.create',
      name: '被拒改绑',
      agentKind: 'claude-code',
      skinId: 'skin-default',
      model: 'newapi/qwen4-35b-a3b',
    });
    const characterId = store.getState().characters[0]?.id ?? '';

    // 标识形状非法（空白串）：core 拒 ⇒ 状态不变 ⇒ 库行还是旧模型（被拒 = 一行都不许落）。
    emitCommand({ type: 'character.model.update', characterId, model: '   ' });
    expect(store.getState().characters[0]?.model).toBe('newapi/qwen4-35b-a3b');
    expect(rowOf(characterId)?.model).toBe('newapi/qwen4-35b-a3b');

    // 角色不在档：库里更不该凭空多一行。
    emitCommand({
      type: 'character.model.update',
      characterId: 'c-ghost-model',
      model: 'newapi/glm-5.3-flash',
    });
    expect(rowOf('c-ghost-model')).toBeUndefined();

    service.stop();
  });

  it('world-snapshot 的角色记录带 model：序列化 → 反序列化后，恢复出来的视图仍带绑定', () => {
    const store = createStore({ activeInstanceId: INSTANCE_A });
    const service = createStratixService({ store, storage, logger: (line) => logs.push(line) });
    emitCommand({
      type: 'character.create',
      name: '写穿快照',
      agentKind: 'claude-code',
      skinId: 'skin-default',
      model: 'newapi/qwen4-35b-a3b',
    });
    const characterId = store.getState().characters[0]?.id ?? '';
    expect(store.getState().characters[0]?.model).toBe('newapi/qwen4-35b-a3b');

    // 世界态快照（重启时优先于库恢复，boot.ts ②）：运行态带着绑定，快照里也带。
    const snapshot = buildWorldSnapshot({
      state: store.getState(),
      now: 1,
      characterCreatedAt: () => 1,
    });
    expect(snapshot.characters.map((row) => row.id)).toEqual([characterId]);
    expect(snapshot.characters[0]).toHaveProperty('model', 'newapi/qwen4-35b-a3b');

    // 写文件再读回的同一份翻译：JSON 往返（序列化 → parseWorldSnapshot / parseCharacterRecord）
    //   之后 model 仍在。
    const reparsed = parseWorldSnapshot(JSON.parse(JSON.stringify(snapshot)));
    expect(reparsed).not.toBeNull();
    expect(reparsed?.characters[0]).toHaveProperty('model', 'newapi/qwen4-35b-a3b');

    // 恢复出来的视图带 model（buildSnapshotInjection 与 recordToCharacterView 是同一份翻译）。
    expect(buildSnapshotInjection(reparsed!).characters[0]?.model).toBe('newapi/qwen4-35b-a3b');
    expect(recordToCharacterView(reparsed!.characters[0])?.model).toBe('newapi/qwen4-35b-a3b');

    service.stop();
  });
});
