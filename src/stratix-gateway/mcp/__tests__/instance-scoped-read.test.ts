/**
 * 文件职责：驾驶面按副本取数（路线 B · task_1797315546311_14 · mission_1797313734725_10）的单测。
 *
 * 事故背景（reports/weak-model/mission_unknown_character_root_cause.md）：
 *   core 的状态层纪律是「一份 store 一次只装一个副本的实体」—— 界面一切副本 / 一退大厅，
 *   `project.enter` / `project.exit` 就把 store **整份替换**（instance-loader 的 `replaceEntities`），
 *   MCP 驾驶面（只读 store 的那一侧）于是把**本副本的角色**换没了：
 *   2026-12-07 真机事故 —— `stratix_task_assign` 连续回 unknown_character。
 *
 * owner 拍板的路线 B：**驾驶面按副本显式取数、缺省默认沙盒**（`wsp_sandbox`）；
 *   界面切副本 / 退大厅不再影响驾驶面读数；**界面投影语义不变**（界面停在别的副本时
 *   仍然只看到那个副本的实体）。
 *
 * 本文件钉四件事（SPEC §2.3）：
 *   ① 缺省 instance = `wsp_sandbox`；
 *   ② 切副本模拟（界面侧整份替换之后）驾驶面读数**仍见沙盒实体**；
 *   ③ 界面投影（store 当前状态）**仍只看到活跃副本**的实体；
 *   ④ 显式指定其它 instance 时读对应**镜像**。
 * 外加一条事故正面的回归：停在别的副本期间，沙盒角色的角色守门**不再**报
 *   `character_not_in_active_instance`（名册不再被换空）。
 *
 * 真实件：真的 instance-loader（真的 `replaceEntities`）、真的 core store、真的 MCP 宿主与工具。
 *   不接数据库与执行环（本轮只做单测级模拟 —— 真机切副本探活由父会话发版后做）。
 */

import { createInstanceLoader, createInMemoryInstanceRegistry } from '../../../app/services/persistence/instance-loader';
import {
  ensureInstanceMirror,
  readInstanceWorldState,
} from '../../../app/services/persistence/instance-loader-mirror';
import { createInitialState, createStore, type CoreStore, type EntitySnapshot } from '../../../core/store';
import {
  DEFAULT_INSTANCE_ID,
  type CharacterView,
  type MissionView,
  type ProjectInstanceId,
  type SessionRecord,
  type UnitView,
  type WorldState,
} from '../../../core/types';
import { createCoreMcpHost } from '../context';
import { guardCharacter, readCharacterWorldState, readWorldState } from '../tools/common';
import { registryTool } from '../tools/registry';

const T0 = 1_700_000_000_000;
const SANDBOX: ProjectInstanceId = DEFAULT_INSTANCE_ID;
const OTHER: ProjectInstanceId = 'wsp_uc_other';

// ── 夹具 ────────────────────────────────────────────────────────────────────

function character(id: string, name: string, instanceId: ProjectInstanceId): CharacterView {
  return {
    id,
    name,
    persona: `${name}的人设`,
    level: 1,
    experience: 0,
    instanceId,
    roleId: null,
    agentKind: 'codex',
  };
}

function unit(id: string, name: string, characterId: string, instanceId: ProjectInstanceId): UnitView {
  return { id, name, status: 'idle', missionId: null, power: 0, characterId, instanceId };
}

function mission(id: string, title: string, instanceId: ProjectInstanceId): MissionView {
  return { id, title, phase: 'pending', unitIds: [], createdAt: T0, instanceId };
}

function task(id: string, characterId: string, instanceId: ProjectInstanceId) {
  return {
    id,
    characterId,
    prompt: '做点事',
    status: 'queued' as const,
    createdAt: T0,
    startedAt: null,
    endedAt: null,
    output: '',
    instanceId,
  };
}

function session(id: string, title: string, instanceId: ProjectInstanceId): SessionRecord {
  return {
    id,
    kind: 'character_chat',
    title,
    participants: [],
    status: 'closed',
    createdAt: T0,
    lastEventAt: T0,
    closedAt: T0,
    eventCount: 1,
    instanceId,
  };
}

/** 某副本的整份实体（切副本时被整份替换的那一份）。 */
function entitiesOf(instanceId: ProjectInstanceId, label: string): EntitySnapshot {
  return {
    characters: [character(`ch_${label}`, label, instanceId)],
    units: [unit(`un_${label}`, label, `ch_${label}`, instanceId)],
    missions: [mission(`ms_${label}`, `${label}的编组任务`, instanceId)],
    tasks: [task(`tk_${label}`, `ch_${label}`, instanceId)],
    sessions: [session(`se_${label}`, `${label}的会话`, instanceId)],
  };
}

/** 把一份实体装进 store（WorldState 的集合是可变数组，EntitySnapshot 的是只读 —— 展开一份）。 */
function applyEntities(state: WorldState, entities: EntitySnapshot): WorldState {
  return {
    ...state,
    missions: [...entities.missions],
    tasks: [...entities.tasks],
    sessions: [...entities.sessions],
    characters: [...entities.characters],
    units: [...entities.units],
  };
}

/** 装一份「装着某副本实体」的 store（开机恢复后的样子）。 */
function storeWith(instanceId: ProjectInstanceId, label: string): CoreStore {
  const store = createStore();
  store.setState((state) => ({
    ...applyEntities(state, entitiesOf(instanceId, label)),
    activeInstanceId: instanceId,
    // 检出位：角色的守门要过「绑了 agent」与「CLI 已检出」两关（与真机同款口径）。
    detectedAgents: [{ kind: 'codex', tier: 'T1', installed: true, status: 'installed', version: '1', path: '/usr/bin/codex' }],
  }));
  return store;
}

/**
 * 「界面切副本」：走**真的** instance-loader（load = 整份替换 store），
 * 随后照 core 的第三拍把 activeInstanceId 写上去（core/runtime.ts 的 adjudicateProjectEnter）。
 */
async function switchCopy(store: CoreStore, target: ProjectInstanceId, label: string): Promise<void> {
  const registry = createInMemoryInstanceRegistry([
    {
      instanceId: SANDBOX,
      projectId: 'spx_sandbox',
      path: '/tmp/sandbox',
      title: '默认沙盒',
      lastOpenedAt: T0,
      pinned: false,
      archived: false,
      status: 'idle',
      sandbox: true,
    },
    {
      instanceId: OTHER,
      projectId: 'spx_other',
      path: '/tmp/other',
      title: '另一本副本',
      lastOpenedAt: T0,
      pinned: false,
      archived: false,
      status: 'idle',
      sandbox: false,
    },
  ]);
  const loader = createInstanceLoader({
    store,
    registry,
    source: {
      read: async (instanceId) => entitiesOf(instanceId, instanceId === SANDBOX ? 'zhiyun' : 'yanqing'),
    },
    pathExists: () => true,
  });
  const result = await loader.load(target);
  expect(result.ok).toBe(true);
  store.patch({ activeInstanceId: target });
  void label;
}

// ── 用例 ────────────────────────────────────────────────────────────────────

describe('驾驶面按副本取数（路线 B）', () => {
  it('① 缺省 instance = wsp_sandbox：即使 store 装着别的副本，缺省读数读的是沙盒', async () => {
    const store = storeWith(OTHER, 'yanqing');
    ensureInstanceMirror(store);
    const host = createCoreMcpHost({ store });

    // 先把沙盒那份实体放进镜像（模拟「沙盒先被装过」—— 组合根开机即装）。
    store.setState((state) => ({
      ...applyEntities(state, entitiesOf(SANDBOX, 'zhiyun')),
      activeInstanceId: SANDBOX,
    }));
    store.patch({ activeInstanceId: OTHER });

    // 缺省读的那一份 = 沙盒的实体（不是 store 当前装的那本）。
    const view = readWorldState(host);
    expect(view.characters.map((item) => item.id)).toEqual(['ch_zhiyun']);
    expect(view.units.map((item) => item.id)).toEqual(['un_zhiyun']);
    // activeInstanceId 是进程级事实（界面站在哪本副本）—— 不随读数口径变。
    expect(view.activeInstanceId).toBe(OTHER);
  });

  it('② 切副本之后驾驶面读数仍见沙盒实体（stratix_registry 名册不再被换空）', async () => {
    const store = storeWith(SANDBOX, 'zhiyun');
    const host = createCoreMcpHost({ store });
    await switchCopy(store, OTHER, '另一本副本');

    // 界面侧：store 当前装的是另一本副本。
    expect(store.getState().characters.map((item) => item.id)).toEqual(['ch_yanqing']);

    // 驾驶面：名册仍是沙盒的角色（事故正面 —— 2026-12-07 的 unknown_character 由此不再发生）。
    const result = await registryTool.handler({}, host);
    const payload = JSON.parse((result.content[0] as { text: string }).text) as {
      data: { characters: { id: string }[]; active_instance_id: string | null };
    };
    expect(payload.data.characters.map((item) => item.id)).toEqual(['ch_zhiyun']);
    // active_instance_id 报的是**界面当前所在的副本**（进程级事实，逐字不变）。
    expect(payload.data.active_instance_id).toBe(OTHER);
  });

  it('③ 界面投影仍只看到活跃副本实体（投影语义不变）', async () => {
    const store = storeWith(SANDBOX, 'zhiyun');
    const host = createCoreMcpHost({ store });
    await switchCopy(store, OTHER, '另一本副本');

    // 界面读的那一份（store 当前状态）= 活跃副本的内容，一件沙盒实体都不带。
    const projection: WorldState = store.getState();
    expect(projection.activeInstanceId).toBe(OTHER);
    expect(projection.characters.map((item) => item.id)).toEqual(['ch_yanqing']);
    expect(projection.units.map((item) => item.id)).toEqual(['un_yanqing']);
    expect(projection.missions.map((item) => item.id)).toEqual(['ms_yanqing']);
    // 驾驶面读的那一份 = 沙盒的内容（两端口各读各的，互不串）。
    expect(readWorldState(host).characters.map((item) => item.id)).toEqual(['ch_zhiyun']);
  });

  it('④ 显式指定其它 instance 时读对应镜像', async () => {
    const store = storeWith(SANDBOX, 'zhiyun');
    const host = createCoreMcpHost({ store });
    await switchCopy(store, OTHER, '另一本副本');

    const other = readWorldState(host, OTHER);
    expect(other.characters.map((item) => item.id)).toEqual(['ch_yanqing']);
    expect(other.missions.map((item) => item.id)).toEqual(['ms_yanqing']);

    // 显式读沙盒 = 缺省读的那一份（镜像里的沙盒那份）。
    const sandbox = readWorldState(host, SANDBOX);
    expect(sandbox.characters.map((item) => item.id)).toEqual(['ch_zhiyun']);
  });

  it('⑤ 停在别的副本期间，沙盒角色的守门不再报「不在活跃副本」（名册不再被换空）', async () => {
    const store = storeWith(SANDBOX, 'zhiyun');
    const host = createCoreMcpHost({ store });
    await switchCopy(store, OTHER, '另一本副本');

    // 守门读**角色归属副本**那份（缺省沙盒）⇒ 沙盒角色在名册里。
    expect(() => guardCharacter(readCharacterWorldState(host, 'ch_zhiyun'), 'ch_zhiyun', 'assign')).not.toThrow();
    // 界面侧那一份（活跃副本）里没有它 —— 事实照旧，只是驾驶面不再跟着它走。
    expect(() => guardCharacter(store.getState(), 'ch_zhiyun', 'assign')).toThrow();
  });

  it('⑥ 守门按角色归属副本取数：活跃副本的角色与沙盒的角色都还能过守门（零漂移 + 事故修复并存）', async () => {
    const store = storeWith(SANDBOX, 'zhiyun');
    const host = createCoreMcpHost({ store });
    await switchCopy(store, OTHER, '另一本副本');

    // 界面当前装的那本副本里的角色 ⇒ 读它归属的副本（活 store 就是它 ⇒ 逐字不变）。
    expect(() => guardCharacter(readCharacterWorldState(host, 'ch_yanqing'), 'ch_yanqing', 'assign')).not.toThrow();
    // 沙盒角色 ⇒ 读沙盒那份（事故正面：不再 unknown_character）。
    expect(() => guardCharacter(readCharacterWorldState(host, 'ch_zhiyun'), 'ch_zhiyun', 'assign')).not.toThrow();
    // 完全不存在的角色 ⇒ 守门照旧报 unknown_character（不放宽守门）。
    expect(() => guardCharacter(readCharacterWorldState(host, 'ch_nobody'), 'ch_nobody', 'assign')).toThrow();
  });

  it('⑦ 活动副本的读数就是活 store（零漂移）', () => {
    const store = storeWith(SANDBOX, 'zhiyun');
    ensureInstanceMirror(store);

    // 活动副本 = store 当前装的那本 ⇒ 直接给活状态（不是镜像副本）。
    expect(readInstanceWorldState(store, SANDBOX)).toBe(store.getState());
    // 未装过的副本 = 空快照（不编造实体）。
    expect(readInstanceWorldState(store, OTHER).characters).toEqual([]);
  });
});
