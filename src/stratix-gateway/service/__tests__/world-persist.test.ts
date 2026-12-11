/**
 * 文件职责：世界态快照落盘（world-persist / world-snapshot，task_133）的单测 ——
 *   验四件事：
 *     ① **往返**：missions（含正文与检查点）+ 角色名册落盘后能被读回并恢复进另一个 store；
 *     ② **防抖**：写侧不每事件同步写盘 —— 一串快速变化合并成一次落盘；
 *     ③ **相位一致**：done / cancelled 的任务重启后仍是终态（不是回到 pending）；
 *     ④ **坏档降级**：快照文件是坏 JSON 时读档降级成空态 + 一行警告，**不抛**（服务照常起）；
 *   ⑤ **模型绑定随档**（schema v18 / mission_1796737326195_6 S2）：带 model ⇄ 不带 model 的角色真实写盘后
 *     原样读回（没绑定 / 解绑过的不带 `model` 键）；老档（角色记录里没有 model 键）读回后视图不带
 *     model、不抛。
 * 输入：无（自足单测；真文件落在临时目录里，跑完删掉）。
 * 输出：断言失败即红。
 * 禁止事项：
 *   1. mock 掉文件系统 —— 这里验的就是「真文件真往返」，mock 掉就什么都没验；
 *   2. 直接往 store 里塞 mission 字面量来「造」任务 —— 任务必须经 core 的写入面进来
 *      （否则测的不是真实链路的相位与正文归一）。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { createCharacterManager } from '../../../core/character';
import {
  createMissionManager,
  missionPriorityOf,
  type MissionDecompositionSpec,
} from '../../../core/mission';
import { createStore } from '../../../core/store';

import { createWorldPersister, readWorldSnapshotFile } from '../world-persist';
import { restoreWorldFromSnapshot } from '../world-snapshot';

describe('世界态快照落盘（missions + characters）', () => {
  let dir: string;
  let filePath: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-world-snapshot-'));
    filePath = path.join(dir, 'world-snapshot.json');
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('往返：任务（正文 + 检查点）与角色名册都能读回来', () => {
    // ---- 第一次进程：建角色 + 建任务 + 记两条检查点，然后落盘 ----
    const store = createStore();
    const characters = createCharacterManager({ store });
    const missions = createMissionManager({ store });

    const created = characters.createCharacter({
      name: '工头',
      agentKind: 'claude-code',
      skinId: 'default',
      persona: '专盯验收标准',
    });
    expect(created.ok).toBe(true);
    const character = created.ok ? created.character : null;
    expect(character).not.toBeNull();

    const mission = missions.createMission({
      title: '加固城墙',
      unitIds: [],
      priority: 'P0',
      brief: { requirements: '把墙修到 3 格高', acceptance: '截图里墙高 ≥ 3' },
    });
    expect(mission).not.toBeNull();
    expect(missions.checkpointMission(mission!.id, '第一步：脚手架搭好')).not.toBeNull();
    expect(missions.checkpointMission(mission!.id, '第二步：砖砌到 2 格')).not.toBeNull();

    const persister = createWorldPersister({ store, filePath, debounceMs: 0 });
    persister.start();
    persister.flush();
    persister.stop();

    expect(fs.existsSync(filePath)).toBe(true);

    // ---- 第二个进程：读回快照 → 恢复进一个空 store ----
    const snapshot = readWorldSnapshotFile(filePath);
    expect(snapshot).not.toBeNull();

    const restoredStore = createStore();
    const result = restoreWorldFromSnapshot(restoredStore, snapshot!);
    expect(result.characters).toBe(1);
    expect(result.missions).toBe(1);

    const restoredMission = restoredStore.getState().missions[0];
    expect(restoredMission?.title).toBe('加固城墙');
    expect(restoredMission?.priority).toBe('P0');
    expect(restoredMission?.brief?.requirements).toBe('把墙修到 3 格高');
    expect(restoredMission?.brief?.acceptance).toBe('截图里墙高 ≥ 3');
    expect(restoredMission?.checkpoints?.map((c) => c.note)).toEqual([
      '第一步：脚手架搭好',
      '第二步：砖砌到 2 格',
    ]);

    const restoredCharacter = restoredStore.getState().characters[0];
    expect(restoredCharacter?.name).toBe('工头');
    expect(restoredCharacter?.persona).toBe('专盯验收标准');
    expect(restoredCharacter?.agentKind).toBe('claude-code');
    // 建档即上场：角色单位也要恢复出来（单位 id 与建档时同一投影口径）。
    expect(restoredStore.getState().units.length).toBe(1);
  });

  it('防抖：一串快速变化只落一次盘', () => {
    const store = createStore();
    const missions = createMissionManager({ store });
    let writes = 0;
    const persister = createWorldPersister({
      store,
      filePath,
      debounceMs: 50,
      writeSnapshot: (_path, contents) => {
        writes += 1;
        fs.writeFileSync(filePath, contents, 'utf8');
      },
    });
    persister.start();

    missions.createMission({ title: 'A', unitIds: [] });
    missions.createMission({ title: 'B', unitIds: [] });
    missions.createMission({ title: 'C', unitIds: [] });

    persister.flush();
    expect(writes).toBe(1);
    persister.stop();
  });

  it('相位一致：done / cancelled 的任务重启后仍是终态', () => {
    const store = createStore();
    const characters = createCharacterManager({ store });
    const missions = createMissionManager({ store });

    // 有个单位才能把任务推进到 pending（指派名单非空才进 pending —— 见 core/mission/machine.ts）。
    characters.createCharacter({ name: '干活的', agentKind: 'claude-code', skinId: 'default' });
    const unitId = store.getState().units[0]?.id;
    expect(unitId).toBeTruthy();

    const done = missions.createMission({ title: '已收尾', unitIds: [unitId!] });
    expect(done).not.toBeNull();
    expect(done!.phase).toBe('pending');
    expect(missions.decideMission(done!.id, 'accept')).not.toBeNull();
    // @since task_1797009318241_10：完成任务先落待复核（settle），再显式关单（complete）。
    expect(missions.settleMission(done!.id)).not.toBeNull();
    expect(missions.completeMission(done!.id)).not.toBeNull();

    const cancelled = missions.createMission({ title: '已叫停', unitIds: [unitId!] });
    expect(cancelled).not.toBeNull();
    expect(missions.cancelMission(cancelled!.id)).not.toBeNull();

    const persister = createWorldPersister({ store, filePath, debounceMs: 0 });
    persister.start();
    persister.flush();
    persister.stop();

    const snapshot = readWorldSnapshotFile(filePath);
    const restoredStore = createStore();
    restoreWorldFromSnapshot(restoredStore, snapshot!);

    const phases = new Map(
      restoredStore.getState().missions.map((mission) => [mission.title, mission.phase])
    );
    expect(phases.get('已收尾')).toBe('done');
    expect(phases.get('已叫停')).toBe('cancelled');
  });

  it('坏档降级：坏 JSON 读档降级成空态 + 警告，不抛', () => {
    fs.writeFileSync(filePath, '{ this is not json', 'utf8');
    const warnings: string[] = [];
    const snapshot = readWorldSnapshotFile(filePath, (line) => warnings.push(line));

    expect(snapshot).toBeNull();
    expect(warnings.length).toBeGreaterThan(0);
    expect(warnings.join('\n')).toContain('降级为空世界');

    // 空档恢复进 store 不炸（世界态为空，服务照常起）。
    const store = createStore();
    const result = restoreWorldFromSnapshot(store, {
      version: 1,
      savedAt: 0,
      missions: [],
      characters: [],
    });
    expect(result.missions).toBe(0);
    expect(store.getState().missions).toEqual([]);
  });

  it('坏档降级：结构不对的档（版本不认识）也降级成空态', () => {
    fs.writeFileSync(filePath, JSON.stringify({ version: 999, missions: [], characters: [] }), 'utf8');
    const warnings: string[] = [];
    const snapshot = readWorldSnapshotFile(filePath, (line) => warnings.push(line));
    expect(snapshot).toBeNull();
    expect(warnings.length).toBeGreaterThan(0);
  });

  it('单条脏数据只丢那一条（整档仍可用）', () => {
    fs.writeFileSync(
      filePath,
      JSON.stringify({
        version: 1,
        savedAt: 1,
        missions: [
          { id: 'm1', title: '好的', phase: 'running', unitIds: [], createdAt: 1 },
          { id: '', title: '没 id', phase: 'running', unitIds: [], createdAt: 1 },
          { id: 'm3', title: '相位非法', phase: '乱写', unitIds: [], createdAt: 1 },
        ],
        characters: [],
      }),
      'utf8'
    );
    const snapshot = readWorldSnapshotFile(filePath);
    expect(snapshot).not.toBeNull();
    expect(snapshot!.missions.map((m) => m.id)).toEqual(['m1']);
    expect(missionPriorityOf(snapshot!.missions[0])).toBe('P2');
  });

  it('往返（schema v18 / S2）：带 model ⇄ 不带 model 的角色，真实写盘后原样读回', () => {
    // ---- 第一次进程：一个绑定模型、一个从没绑定、一个绑定后又解绑，然后真实落盘 ----
    const store = createStore();
    const characters = createCharacterManager({ store });
    const bound = characters.createCharacter({
      name: '绑模型的',
      agentKind: 'claude-code',
      skinId: 'default',
      model: 'newapi/qwen4-35b-a3b',
    });
    expect(bound.ok).toBe(true);
    expect(
      characters.createCharacter({ name: '没绑的', agentKind: 'claude-code', skinId: 'default' }).ok
    ).toBe(true);
    const unbound = characters.createCharacter({
      name: '解绑过的',
      agentKind: 'claude-code',
      skinId: 'default',
      model: 'newapi/glm-5.3-flash',
    });
    expect(unbound.ok).toBe(true);
    expect(characters.updateModel(unbound.ok ? unbound.character.id : '', null).ok).toBe(true);

    const persister = createWorldPersister({ store, filePath, debounceMs: 0 });
    persister.start();
    persister.flush();
    persister.stop();
    expect(fs.existsSync(filePath)).toBe(true);

    // ---- 第二个进程：读回快照 → 恢复进一个空 store ----
    const snapshot = readWorldSnapshotFile(filePath);
    expect(snapshot).not.toBeNull();
    const recordsByName = new Map(snapshot!.characters.map((record) => [record.name, record]));
    // 绑定的读回带 model；没绑定的读回**不带** model 键（不拿 null / 空串冒充绑定）。
    expect(recordsByName.get('绑模型的')).toHaveProperty('model', 'newapi/qwen4-35b-a3b');
    expect(recordsByName.get('没绑的')).toBeDefined();
    expect('model' in recordsByName.get('没绑的')!).toBe(false);
    // 解绑过（视图上是显式 null）⇒ 与从没绑定同款：不带 model 键。
    expect(recordsByName.get('解绑过的')).toBeDefined();
    expect('model' in recordsByName.get('解绑过的')!).toBe(false);

    const restoredStore = createStore();
    expect(restoreWorldFromSnapshot(restoredStore, snapshot!).characters).toBe(3);
    const viewsByName = new Map(
      restoredStore.getState().characters.map((character) => [character.name, character])
    );
    expect(viewsByName.get('绑模型的')?.model).toBe('newapi/qwen4-35b-a3b');
    expect('model' in viewsByName.get('没绑的')!).toBe(false);
    expect('model' in viewsByName.get('解绑过的')!).toBe(false);
  });

  it('老档（角色记录里没有 model 键）读回后视图不带 model、不抛', () => {
    // S2 之前落的档：角色记录没有 model 键；外加几种脏值（null / 空串 / 非字符串）——
    //   一律当未绑定，不把脏值修补成一个「看起来像绑定」的值。
    const ids = ['legacy-missing', 'legacy-null', 'legacy-empty', 'legacy-number'];
    const legacyCharacter = (id: string, name: string, extra: Record<string, unknown>) => ({
      id,
      name,
      agentKind: 'claude-code',
      persona: '',
      level: 1,
      exp: 0,
      skinId: 'default',
      contextEnabled: true,
      createdAt: 1,
      ...extra,
    });
    fs.writeFileSync(
      filePath,
      JSON.stringify({
        version: 1,
        savedAt: 1,
        missions: [],
        characters: [
          legacyCharacter(ids[0], '老档缺键', {}),
          legacyCharacter(ids[1], '老档null', { model: null }),
          legacyCharacter(ids[2], '老档空串', { model: '' }),
          legacyCharacter(ids[3], '老档数字', { model: 123 }),
        ],
      }),
      'utf8'
    );

    // 读档不抛；整档可用，四条角色记录都在。
    expect(() => readWorldSnapshotFile(filePath)).not.toThrow();
    const snapshot = readWorldSnapshotFile(filePath);
    expect(snapshot).not.toBeNull();
    expect(snapshot!.characters.map((record) => record.id)).toEqual(ids);
    // 解析层：四种形态都不带 model 键。
    for (const record of snapshot!.characters) {
      expect('model' in record).toBe(false);
    }

    // 恢复不抛；恢复出来的视图不带 model 键（= 未绑定，与老档「字段缺省」同义）。
    const restoredStore = createStore();
    let restoreResult: ReturnType<typeof restoreWorldFromSnapshot> | undefined;
    expect(() => {
      restoreResult = restoreWorldFromSnapshot(restoredStore, snapshot!);
    }).not.toThrow();
    expect(restoreResult?.characters).toBe(4);
    const restored = restoredStore.getState().characters;
    expect(restored.map((character) => character.id)).toEqual(ids);
    for (const character of restored) {
      expect('model' in character).toBe(false);
    }
  });
});

// ============================================================================
// 拆解关系入档（@since task_201_02）：parentId / decomposition / dependsOn / instanceId
// 真实写盘 → 重读 → 恢复；恢复后的父任务聚合验收门仍按原子任务关系工作。
// ============================================================================

/** 合法四段 brief（拆解合同要求全段非空）。 */
const CHILD_BRIEF = {
  requirements: '做子任务',
  acceptance: '子任务可验收',
  deliverables: '子任务交付物',
  constraints: '子任务约束',
};

function childSpec(
  key: string,
  patch: Partial<MissionDecompositionSpec> = {}
): MissionDecompositionSpec {
  return { key, title: `子任务 ${key}`, unitIds: [], brief: CHILD_BRIEF, ...patch };
}

describe('世界态快照：拆解关系的落盘与恢复（task_201_02）', () => {
  let dir: string;
  let filePath: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-world-decompose-'));
    filePath = path.join(dir, 'world-snapshot.json');
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('往返：parentId / decomposition / 真实 dependsOn / instanceId 真实写盘后原样读回', () => {
    // ---- 第一次进程：建 3 个角色（3 个单位），拆一棵父子树，然后真实落盘 ----
    const store = createStore();
    const characters = createCharacterManager({ store });
    for (const name of ['工头', '子工甲', '子工乙']) {
      expect(characters.createCharacter({ name, agentKind: 'claude-code', skinId: 'default' }).ok).toBe(true);
    }
    const units = store.getState().units.map((unit) => unit.id);
    expect(units.length).toBe(3);

    const missions = createMissionManager({ store });
    const parent = missions.createMission({ title: '父任务', unitIds: [] })!;
    const result = missions.decomposeMission(parent.id, [
      childSpec('a', { unitIds: [units[0]], dependsOnKeys: ['b'] }),
      childSpec('b', { unitIds: [units[2]], instanceId: 'wsp_other' }),
    ]);
    expect(result).not.toBeNull();
    // 父任务推进 running、子任务 a 接单开工（快照定格在"父门应当拒绝"的中间态）
    missions.assignMission(parent.id, [units[1]]);
    missions.decideMission(parent.id, 'accept');
    missions.decideMission(result!.children[0].id, 'accept');

    const persister = createWorldPersister({ store, filePath, debounceMs: 0 });
    persister.start();
    persister.flush();
    persister.stop();
    expect(fs.existsSync(filePath)).toBe(true);

    // ---- 第二个进程：读回快照 → 恢复进一个空 store ----
    const snapshot = readWorldSnapshotFile(filePath);
    expect(snapshot).not.toBeNull();
    const restoredStore = createStore();
    const restoreResult = restoreWorldFromSnapshot(restoredStore, snapshot!);
    expect(restoreResult.missions).toBe(3);

    const restored = restoredStore.getState().missions;
    const restoredParent = restored.find((m) => m.id === parent.id)!;
    const restoredA = restored.find((m) => m.id === result!.children[0].id)!;
    const restoredB = restored.find((m) => m.id === result!.children[1].id)!;
    // 父子关系与审计映射原样
    expect(restoredParent.decomposition).toEqual({
      at: expect.any(Number),
      children: [
        { key: 'a', missionId: restoredA.id },
        { key: 'b', missionId: restoredB.id },
      ],
    });
    expect(restoredA.parentId).toBe(restoredParent.id);
    expect(restoredB.parentId).toBe(restoredParent.id);
    // 客户端键依赖映射成真实 id，且跨副本归属（instanceId）不串 scope
    expect(restoredA.dependsOn).toEqual([restoredB.id]);
    expect(restoredA.instanceId).toBe('wsp_sandbox'); // 缺省继承父任务归属
    expect(restoredB.instanceId).toBe('wsp_other');
    // 相位也按快照定格恢复（running / running / pending）
    expect(restoredParent.phase).toBe('running');
    expect(restoredA.phase).toBe('running');
    expect(restoredB.phase).toBe('pending');

    // ---- 恢复后的父门仍按原子任务关系工作 ----
    const restoredMissions = createMissionManager({ store: restoredStore });
    // 子任务 a running、b pending → 父任务不能收尾
    // （@since task_1797009318241_10：complete 的相位守门只认 awaiting_review ⇒ 先落待复核）
    expect(restoredMissions.settleMission(restoredParent.id)).not.toBeNull();
    expect(restoredMissions.completeMission(restoredParent.id)).toBeNull();
    expect(
      restoredStore.getState().notices.some((n) => n.text.includes('聚合验收未过')),
    ).toBe(true);
    // 子任务全部收尾（b 先收：a 依赖它）→ 父任务放行
    expect(restoredMissions.decideMission(restoredB.id, 'accept')).not.toBeNull();
    expect(restoredMissions.settleMission(restoredB.id)).not.toBeNull();
    expect(restoredMissions.completeMission(restoredB.id)).not.toBeNull();
    expect(restoredMissions.settleMission(restoredA.id)).not.toBeNull();
    expect(restoredMissions.completeMission(restoredA.id)).not.toBeNull();
    expect(restoredMissions.completeMission(restoredParent.id)?.phase).toBe('done');
  });

  it('坏 decomposition 不崩溃也不伪造成合法审计：坏形状整条丢弃，好形状照常守门', () => {
    const good = { at: 1000, children: [{ key: 'a', missionId: 'child-a' }, { key: 'b', missionId: 'child-b' }] };
    fs.writeFileSync(
      filePath,
      JSON.stringify({
        version: 1,
        savedAt: 1,
        missions: [
          { id: 'parent-ok', title: '好父任务', phase: 'running', unitIds: [], createdAt: 1, decomposition: good },
          { id: 'bad-not-object', title: '坏1', phase: 'running', unitIds: [], createdAt: 1, decomposition: 'nope' },
          { id: 'bad-at', title: '坏2', phase: 'running', unitIds: [], createdAt: 1, decomposition: { at: 'x', children: good.children } },
          { id: 'bad-empty', title: '坏3', phase: 'running', unitIds: [], createdAt: 1, decomposition: { at: 1, children: [] } },
          {
            id: 'bad-too-many',
            title: '坏4',
            phase: 'running',
            unitIds: [],
            createdAt: 1,
            decomposition: {
              at: 1,
              children: Array.from({ length: 7 }, (_, i) => ({ key: `k${i}`, missionId: `m${i}` })),
            },
          },
          { id: 'bad-missing-key', title: '坏5', phase: 'running', unitIds: [], createdAt: 1, decomposition: { at: 1, children: [{ missionId: 'x' }] } },
          { id: 'bad-dup-mission-id', title: '坏6', phase: 'running', unitIds: [], createdAt: 1, decomposition: { at: 1, children: [{ key: 'a', missionId: 'x' }, { key: 'b', missionId: 'x' }] } },
          { id: 'bad-dup-key', title: '坏7', phase: 'running', unitIds: [], createdAt: 1, decomposition: { at: 1, children: [{ key: 'a', missionId: 'x' }, { key: 'a', missionId: 'y' }] } },
          { id: 'legacy', title: '老任务', phase: 'pending', unitIds: [], createdAt: 1, dependsOn: ['parent-ok'] },
        ],
        characters: [],
      }),
      'utf8'
    );

    const snapshot = readWorldSnapshotFile(filePath);
    expect(snapshot).not.toBeNull();
    const byId = new Map(snapshot!.missions.map((mission) => [mission.id, mission]));
    // 全部条目都在（坏记录不拖垮任务本身）
    expect(snapshot!.missions).toHaveLength(9);

    // 好记录原样保留（不截断、不修补）
    expect(byId.get('parent-ok')!.decomposition).toEqual(good);
    // 坏记录整条丢弃 —— 恢复出来的任务不带 decomposition 键（不伪造合法审计）
    const badIds = [
      'bad-not-object',
      'bad-at',
      'bad-empty',
      'bad-too-many',
      'bad-missing-key',
      'bad-dup-mission-id',
      'bad-dup-key',
    ];
    for (const id of badIds) {
      expect(byId.get(id)).toBeDefined();
    }
    for (const id of badIds) {
      expect('decomposition' in byId.get(id)!).toBe(false);
    }
    // 老档没有新字段 → 字段不出现（行为与过去一致）
    const legacy = byId.get('legacy')!;
    expect('decomposition' in legacy).toBe(false);
    expect('parentId' in legacy).toBe(false);
    expect('instanceId' in legacy).toBe(false);
    expect(legacy.dependsOn).toEqual(['parent-ok']);

    // 恢复进空 store：好记录的父任务照常守门 —— 记录声明两个 child 都缺失 → 拒绝收尾
    const restoredStore = createStore();
    expect(restoreWorldFromSnapshot(restoredStore, snapshot!).missions).toBe(9);
    const restoredMissions = createMissionManager({ store: restoredStore });
    expect(restoredMissions.settleMission('parent-ok')).not.toBeNull();
    expect(restoredMissions.completeMission('parent-ok')).toBeNull();
    const notice = restoredStore.getState().notices.find((n) => n.text.includes('聚合验收未过'));
    expect(notice).toBeDefined();
    expect(notice!.text).toContain('child-a');
    expect(notice!.text).toContain('child-b');
  });
});
