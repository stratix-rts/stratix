/**
 * 文件职责：**各副本的实体镜像**（app 层）—— 给「按副本取数」一个可取的地方。
 *
 * why 需要它（mission_1797313734725_10 · 驾驶面失联）：
 *   core 的状态层纪律是「**一份 store 一次只装一个副本的实体**」——
 *   `project.enter` / `project.exit` 走 `store.replaceEntities(...)`（整份替换，
 *   见 instance-loader.ts），于是界面一切副本 / 一退大厅，MCP 驾驶面（只读 store 的那一侧）
 *   就把**别的副本的实体**换没了（2026-12-07 真机事故：MCP 派单回 unknown_character）。
 *   路线 B（owner 拍板两次）的裁决是：**驾驶面按副本显式取数、缺省默认沙盒**，
 *   界面切副本 / 退大厅**不再影响**驾驶面读数；界面投影语义不变（界面停在别的副本时
 *   仍然只看到那个副本的实体）。
 *
 * 为什么镜像落在 app 层而不是 MCP 层：
 *   1. MCP 宿主适配层有明文纪律（mcp/context.ts 的禁止事项 ①）：**不许自己记状态** ——
 *      自己记一张表当缓存，MCP 的视图会和战场漂移，而 MCP 是没有人看的那一侧，漂移没人发现。
 *      本模块记的**不是**第二份真相：它记的是「这份 store 在某个时刻装过的内容」，
 *      活动副本的读数**永远直接来自 store**（零漂移），镜像只服务「store 装不下的第二个副本」。
 *   2. 副本实体归谁管，本来就是 app 层的事（instance-loader 的职责就是这个）。
 *
 * 镜像的纪律（**关键**：谁在什么时候被整份替换，决定了哪个桶能整份覆盖、哪个只能按 id 合并）：
 *   ① **活动副本** = store 当前装的那本 ⇒ 它的实体就是 store 的实体 ⇒ **整份覆盖**（删角色也立刻反映）。
 *   ② **整份替换那一拍**（loader 载入新副本：store 里已是新副本的实体，activeInstanceId 还没换）
 *      ⇒ 新副本的桶 **整份覆盖**（那就是权威快照），旧副本的桶**原样留着**（不再被 store 装 ⇒ 不再更新）。
 *   ③ **其它副本**出现在 store 里（运行期写入落到别的副本的实体）⇒ **按 id 合并**（新的赢），
 *      不整份覆盖（整份覆盖会把该副本名册里没被带过来的角色抹掉）。
 *
 * 纪律④（**删除也要传播**，@since task_1798790227799_10 · mission_1798760742899_13）：
 *   合并**从不删** ⇒ 活 store 里被删掉的实体（撤单 = mission.remove），在**非活动副本**的桶里
 *   那份拷贝还留着 ⇒ 读面（mission_status / mission_ready / world_snapshot 都读桶）报出**幽灵项**，
 *   落盘件（写「活 store ⊕ 桶」）还把它写回 world-snapshot.json ⇒ **重启复活**。
 *   真机事故三面互相打脸：撤单回 removed=true（写面：活 store 里没了）/ status·ready 仍列 pending
 *   （读面：桶里还在）/ halt 回 mission_not_found（写面：活 store 里确实没有）。
 *   ⇒ 本模块多记一份账：**上一拍这副本在 store 内容里有的 id，这一拍没了 ⇒ 它被删了** ⇒ 桶里也删。
 *
 *   删除信号的判据与它的两个例外（**别把「卸载」当「删除」**：卸载 = 切副本 / 退大厅，
 *   那本只是「不在店里了」，名册还在桶里，改天切回来还在 —— 抹掉它就是数据丢失）：
 *   - 副本**整本**从 store 内容里消失时，光看 store 内容分不出「卸载」与「删除」——
 *     两者长得一模一样 ⇒ 靠旁证裁决：① 它还是活动副本 ⇒ 用户正在离开它 ⇒ 卸载（桶原样留着）；
 *     ② loader 显式 publish 了**别的**副本 ⇒ 刚整份替换过 ⇒ 卸载（publishInstanceEntities 里裁决）；
 *     ③ 都不是 ⇒ **删除** ⇒ 桶里跟着删（activeInstanceId 变没变也兜一道，见 resolvePending）。
 *   - 只在 store 内容里**部分**消失（副本还在店里，只是那条实体没了）⇒ 一定是删除 ⇒ 直接删。
 *
 * 禁止事项：
 *   1. import fs / sqlite —— 本模块**零 IO**（与 instance-loader.ts 同款纪律）：它只读 store；
 *   2. 把镜像当成跨副本合并的世界态 —— 每个桶**只装一个副本**的实体（副本隔离）；
 *   3. 无限增长 —— 每个桶按 core 的实体上限截断（MAX_MISSIONS / MAX_TASKS / MAX_SESSIONS / MAX_CHARACTERS），
 *      副本数本身有界（实例注册表）。
 *
 * @since task_1797315546311_14（mission_1797313734725_10 · 路线 B）。
 */

import { scopeOf } from '../../../core/project/entity-scope';
import type { CoreStore, EntitySnapshot } from '../../../core/store';
import {
  DEFAULT_INSTANCE_ID,
  MAX_CHARACTERS,
  MAX_MISSIONS,
  MAX_SESSIONS,
  MAX_TASKS,
  type CharacterTask,
  type CharacterView,
  type MissionView,
  type ProjectInstanceId,
  type SessionRecord,
  type UnitView,
  type WorldState,
} from '../../../core/types';

/** 空快照（某副本一个实体都没有时的占位）。 */
const EMPTY_SNAPSHOT: EntitySnapshot = {
  missions: [],
  tasks: [],
  sessions: [],
  characters: [],
  units: [],
};

/**
 * 每个 store 一份镜像表（按 store 索引 ⇒ store 没了镜像也没了，不泄漏）。
 *
 * why 用 WeakMap 而不是模块级单例：一份镜像必须**贴着它那份 store**（镜像的内容就是那份
 * store 装过的东西）—— 夹具里多份 store 并存时互不串。
 */
const mirrors = new WeakMap<CoreStore, MirrorTable>();

/** 已订阅过的 store（同一个 store 只订阅一次；订阅随 store 一起回收）。 */
const subscribed = new WeakSet<CoreStore>();

/** 实体种类（镜像桶的五类实体 —— 删除信号按种类分别记，不同类的同名 id 不串）。 */
type EntityKind = 'missions' | 'tasks' | 'sessions' | 'characters' | 'units';

const ENTITY_KINDS: readonly EntityKind[] = [
  'missions',
  'tasks',
  'sessions',
  'characters',
  'units',
];

/** 某副本在 store 内容里出现过的实体 id（按种类分）。 */
type SeenIds = Record<EntityKind, Set<string>>;

/** 一本副本「整本从 store 内容里消失」的待裁决记录（卸载 vs 删除）。 */
interface PendingVanish {
  /** 消失的那几本副本。 */
  readonly instanceIds: readonly ProjectInstanceId[];
  /** 它们消失那一刻在 store 内容里的实体 id（裁决为「删除」时按这份清单删）。 */
  readonly ids: ReadonlyMap<ProjectInstanceId, SeenIds>;
  /** 消失那一刻的 activeInstanceId（换副本 ⇒ 它会变 ⇒ 那本是卸载不是删除）。 */
  readonly activeAtCapture: ProjectInstanceId | null;
}

/** 一个 store 的镜像表：桶 + 删除信号的两份账。 */
interface MirrorTable {
  /** 各副本的镜像桶。 */
  readonly buckets: Map<ProjectInstanceId, EntitySnapshot>;
  /** 各副本上一次在 store 内容里出现过的实体 id（删除信号的来源）。 */
  seen: Map<ProjectInstanceId, SeenIds>;
  /** 待裁决的「整本副本从 store 内容里消失」（卸载还是删除）。 */
  pending: PendingVanish | null;
}

/** 实体归一：缺省 / null 的归属 = 默认沙盒（与 core 的 scopeOf、DB 读侧 COALESCE 同款口径）。 */
function ownerOf(instanceId: ProjectInstanceId | null | undefined): ProjectInstanceId {
  return scopeOf(instanceId);
}

/** 按 id 合并两组实体（新的赢；旧组里没被覆盖的留着）。 */
function mergeById<T extends { readonly id: string }>(older: readonly T[], newer: readonly T[]): T[] {
  if (newer.length === 0) return [...older];
  const newerIds = new Set(newer.map((item) => item.id));
  return [...older.filter((item) => !newerIds.has(item.id)), ...newer];
}

/** 按上限截断（留最新的：超限时从**前面**丢）。 */
function cap<T>(items: readonly T[], limit: number): T[] {
  return items.length <= limit ? [...items] : items.slice(items.length - limit);
}

/** 空 id 账（某个副本在 store 内容里没有这类实体）。 */
function emptySeenIds(): SeenIds {
  return {
    missions: new Set<string>(),
    tasks: new Set<string>(),
    sessions: new Set<string>(),
    characters: new Set<string>(),
    units: new Set<string>(),
  };
}

/** 某副本这一拍在 store 内容里的实体 id（按种类）。 */
function seenIdsOf(entities: EntitySnapshot): SeenIds {
  const ids = emptySeenIds();
  for (const mission of entities.missions) ids.missions.add(mission.id);
  for (const task of entities.tasks) ids.tasks.add(task.id);
  for (const session of entities.sessions) ids.sessions.add(session.id);
  for (const character of entities.characters) ids.characters.add(character.id);
  for (const unit of entities.units) ids.units.add(unit.id);
  return ids;
}

/** 两拍之间的删除：上一拍有、这一拍没有的 id（按种类；没有则 null）。 */
function removedIds(previous: SeenIds, current: SeenIds): SeenIds | null {
  let gone: SeenIds | null = null;
  for (const kind of ENTITY_KINDS) {
    const missing = new Set<string>();
    for (const id of previous[kind]) {
      if (!current[kind].has(id)) missing.add(id);
    }
    if (missing.size > 0) {
      gone ??= emptySeenIds();
      gone[kind] = missing;
    }
  }
  return gone;
}

/** 从某副本的桶里删掉给定 id（活 store 里删了的，桶里也不许留 —— 否则读面出幽灵项）。 */
function pruneBucket(table: MirrorTable, instanceId: ProjectInstanceId, gone: SeenIds): void {
  const bucket = table.buckets.get(instanceId);
  if (!bucket) return;
  const keep = <T extends { readonly id: string }>(
    items: readonly T[],
    removed: ReadonlySet<string>
  ): T[] => items.filter((item) => !removed.has(item.id));
  table.buckets.set(instanceId, {
    missions: keep(bucket.missions, gone.missions),
    tasks: keep(bucket.tasks, gone.tasks),
    sessions: keep(bucket.sessions, gone.sessions),
    characters: keep(bucket.characters, gone.characters),
    units: keep(bucket.units, gone.units),
  });
}

/**
 * 裁决「整本副本从 store 内容里消失」：**卸载**（切副本 / 退大厅 ⇒ 桶原样留着）
 * 还是**删除**（桶里跟着删）。
 *
 * why 要裁决：两者在 store 内容上长得一模一样（那本的实体都不在了）——
 *   卸载 = 用户离开那本副本（它只是「不在店里了」，名册还在桶里，改天切回来还在）；
 *   删除 = 那本副本的实体真被删了（桶里必须跟着删，否则读面出幽灵项、落盘件把它写回档 ⇒ 重启复活）。
 *   旁证：① activeInstanceId 变了 ⇒ 换副本 ⇒ 卸载；② loader 显式 publish 了别的副本
 *   ⇒ 刚整份替换过 ⇒ 卸载（publishInstanceEntities 里裁决，**同步**发生 ⇒ 没有窗口）。
 */
function resolvePending(table: MirrorTable, state: WorldState): void {
  const pending = table.pending;
  if (!pending) return;
  table.pending = null;
  if ((state.activeInstanceId ?? null) !== pending.activeAtCapture) return; // 换副本 ⇒ 卸载
  for (const [instanceId, ids] of pending.ids) pruneBucket(table, instanceId, ids);
}

/** 分组用的可变桶（对外一律以只读的 EntitySnapshot 交出去）。 */
interface MutableBucket {
  missions: MissionView[];
  tasks: CharacterTask[];
  sessions: SessionRecord[];
  characters: CharacterView[];
  units: UnitView[];
}

/** 把 store 当前的世界态按副本归属分组（缺省 / null 归默认沙盒）。 */
function groupByInstance(state: WorldState): Map<ProjectInstanceId, EntitySnapshot> {
  const groups = new Map<ProjectInstanceId, MutableBucket>();
  const bucket = (instanceId: ProjectInstanceId): MutableBucket => {
    const existing = groups.get(instanceId);
    if (existing) return existing;
    const fresh: MutableBucket = { missions: [], tasks: [], sessions: [], characters: [], units: [] };
    groups.set(instanceId, fresh);
    return fresh;
  };
  for (const mission of state.missions) {
    bucket(ownerOf(mission.instanceId)).missions.push(mission);
  }
  for (const task of state.tasks ?? []) {
    bucket(ownerOf(task.instanceId)).tasks.push(task);
  }
  for (const session of state.sessions ?? []) {
    bucket(ownerOf(session.instanceId)).sessions.push(session);
  }
  for (const character of state.characters) {
    bucket(ownerOf(character.instanceId)).characters.push(character);
  }
  for (const unit of state.units) {
    bucket(ownerOf(unit.instanceId)).units.push(unit);
  }
  return new Map(
    [...groups.entries()].map(([instanceId, items]) => [
      instanceId,
      {
        missions: items.missions,
        tasks: items.tasks,
        sessions: items.sessions,
        characters: items.characters,
        units: items.units,
      } satisfies EntitySnapshot,
    ])
  );
}

/** 整份覆盖某副本的桶（该副本的内容被 store 整份替换 / 就是当前活动副本）。 */
function publish(store: CoreStore, instanceId: ProjectInstanceId, entities: EntitySnapshot): void {
  const table = mirrors.get(store);
  if (!table) return;
  table.buckets.set(instanceId, {
    missions: cap(entities.missions, MAX_MISSIONS),
    tasks: cap(entities.tasks, MAX_TASKS),
    sessions: cap(entities.sessions, MAX_SESSIONS),
    characters: cap(entities.characters, MAX_CHARACTERS),
    units: cap(entities.units, MAX_CHARACTERS),
  });
}

/** 按 id 合并进某副本的桶（运行期写落到别的副本时的增量）。 */
function mergeInto(store: CoreStore, instanceId: ProjectInstanceId, entities: EntitySnapshot): void {
  const table = mirrors.get(store);
  if (!table) return;
  const existing = table.buckets.get(instanceId) ?? EMPTY_SNAPSHOT;
  table.buckets.set(instanceId, {
    missions: cap(mergeById<MissionView>(existing.missions, entities.missions), MAX_MISSIONS),
    tasks: cap(mergeById(existing.tasks, entities.tasks), MAX_TASKS),
    sessions: cap(mergeById<SessionRecord>(existing.sessions, entities.sessions), MAX_SESSIONS),
    characters: cap(mergeById<CharacterView>(existing.characters, entities.characters), MAX_CHARACTERS),
    units: cap(mergeById<UnitView>(existing.units, entities.units), MAX_CHARACTERS),
  });
}

/**
 * 收一轮 store 广播：把这一拍的世界态记进各副本的桶（纪律见文件头 ①②③）。
 *
 * why 「整份替换那一拍」认「新副本整份覆盖」：loader 载入时 store 里已经是**新副本**的实体
 * （实体带 instanceId 归属，见 instance-loader-node.ts 的 read 出口）—— 那就是该副本的权威快照；
 * 此刻 activeInstanceId 还没换（core 在 load 成功后才写），所以不能只看 activeInstanceId。
 */
function capture(store: CoreStore, state: WorldState): void {
  const table = mirrors.get(store);
  if (!table) return;
  // 上一拍留下的「整本副本消失」先裁决（换副本 ⇒ 卸载 ⇒ 桶原样留着；删除 ⇒ 桶里也删）。
  resolvePending(table, state);

  const groups = groupByInstance(state);
  const active = state.activeInstanceId ?? null;
  const single = groups.size === 1 ? [...groups.keys()][0] : null;

  // ===== 删除传播（纪律④）=====
  // 各副本这一拍在 store 内容里的实体 id（按种类）。
  const current = new Map<ProjectInstanceId, SeenIds>();
  for (const [instanceId, entities] of groups) current.set(instanceId, seenIdsOf(entities));

  // ① 副本**还在**店里，只是那条实体没了 ⇒ 一定是删除（撤单 / 删角色）⇒ 桶里也删。
  //    why 一定：副本还在店里 ⇒ store 装着的它就是它的名册 ⇒ 名册里少的那条只能是删的。
  for (const [instanceId, previous] of table.seen) {
    const now = current.get(instanceId);
    if (!now) continue;
    const gone = removedIds(previous, now);
    if (gone) pruneBucket(table, instanceId, gone);
  }

  // ② 副本**整本**从 store 内容里消失 ⇒ 卸载还是删除？分两路：
  //    - 它还是活动副本 ⇒ 用户正在离开它（退大厅 / 切副本）⇒ 卸载 ⇒ 桶原样留着（不改它的桶）。
  //    - 不是活动副本 ⇒ 记待裁决：loader 显式 publish 了别的副本 ⇒ 刚整份替换过 ⇒ 卸载；
  //      否则（换副本的 activeInstanceId 也没变）⇒ 删除 ⇒ 桶里跟着删。
  const vanished = [...table.seen.keys()].filter((instanceId) => !current.has(instanceId));
  const deleted = vanished.filter((instanceId) => instanceId !== active);
  if (deleted.length > 0) {
    table.pending = {
      instanceIds: deleted,
      ids: new Map(
        deleted.map((instanceId) => [instanceId, table.seen.get(instanceId) ?? emptySeenIds()])
      ),
      activeAtCapture: active,
    };
  }
  table.seen = current;

  for (const [instanceId, entities] of groups) {
    if (instanceId === active || instanceId === single) {
      publish(store, instanceId, entities);
    } else {
      mergeInto(store, instanceId, entities);
    }
  }
  // ★ 这里**不**做「活动副本被清空 ⇒ 整份覆盖成空」：loader 换副本那一拍，store 里已经是
  //   **新副本**的内容（可能一个实体都没有），而 activeInstanceId 还停在**旧副本**上 ——
  //   那一拍若按「活动副本被清空」处理，旧副本的桶会被误清空（真机复现：切到别的副本后，
  //   沙盒那份名册在镜像里空了 —— 正是本轮要修的那件事自己被踩了一脚）。
  //   换副本的权威内容由 loader 显式publish（publishInstanceEntities），这里不猜。
}

/**
 * 给某个 store 装上镜像（幂等：同一个 store 只订阅一次）。
 *
 * why 幂等：组合根（boot.ts）与读数层（MCP 宿主）都会碰它 —— 装两次就是两次订阅，
 * 每次广播白跑一遍（夹具里 store 复用，订阅会累积）。
 */
export function ensureInstanceMirror(store: CoreStore): void {
  if (subscribed.has(store)) return;
  subscribed.add(store);
  mirrors.set(store, { buckets: new Map(), seen: new Map(), pending: null });
  // 先收当前这一拍（开机恢复后的内容：大厅态恢复的名册 / 编组任务就靠它进镜像），
  // 再订阅后续广播。
  capture(store, store.getState());
  store.subscribe((state) => capture(store, state));
}

/**
 * 显式 publish 某副本的权威实体快照（loader 换副本时调用）。
 *
 * why 需要它：换副本那一拍 store 里装的是**新副本**的内容，订阅回调按「新副本整份覆盖」处理；
 *   新副本**一个实体都没有**时（切进空副本），订阅回调看不出「这是整份替换」——
 *   此刻若不显式 publish，新副本的桶会留着上一次访问时的旧内容（串副本）。
 *   loader 手上有这份快照（它刚读出来的）⇒ 由它显式 publish，权威且不多不少。
 *
 * 附带裁决（纪律④）：显式 publish 了**别的**副本 ⇒ store 的内容刚刚被整份替换过
 *   ⇒ 上一拍「整本消失」的那本是**卸载**（切副本）不是删除 ⇒ 它的桶原样留着。
 *   why 这里能当旁证：loader 换副本时是「replaceEntities（同步广播）→ publish（紧接着同步）」
 *   —— 中间没有 await ⇒ 裁决**同步**落地，不存在「读数撞在窗口里」的缝。
 */
export function publishInstanceEntities(
  store: CoreStore,
  instanceId: ProjectInstanceId,
  entities: EntitySnapshot
): void {
  publish(store, instanceId, entities);
  const table = mirrors.get(store);
  if (!table?.pending) return;
  if (!table.pending.instanceIds.includes(instanceId)) table.pending = null;
}

/**
 * 读某副本的**镜像**实体（该副本在镜像里没有记录 ⇒ 空快照）。
 *
 * why 公开它：测试与「该副本有没有被装过」的事实核对（不猜、不编）。
 */
export function readInstanceEntities(
  store: CoreStore,
  instanceId: ProjectInstanceId
): EntitySnapshot {
  const table = mirrors.get(store);
  if (!table) return EMPTY_SNAPSHOT;
  // 读之前先裁决待裁决的「整本消失」（删除信号不许等到下一次广播才生效 —— 读面此刻就该是真相）。
  resolvePending(table, store.getState());
  return table.buckets.get(instanceId) ?? EMPTY_SNAPSHOT;
}

/**
 * 全部副本的镜像实体（按副本分组）。
 *
 * why 需要它（@since task_1798705582170_1）：落盘件要写的是**跨副本的恢复事实**，
 *   不是「当前界面装的那本副本」的投影 —— 后者一换副本就把别的副本从持久事实里抹掉
 *   （2026-12-31 真机事故：生产 world-snapshot.json 的 missions 被覆盖成 []）。
 *   各副本的实体只在镜像里齐（store 一次只装一本副本）⇒ 落盘侧按副本分组取数。
 */
export function readInstanceEntityGroups(
  store: CoreStore
): readonly { readonly instanceId: ProjectInstanceId; readonly entities: EntitySnapshot }[] {
  const table = mirrors.get(store);
  if (!table) return [];
  // 同上：落盘前先裁决（落盘件写的就是持久事实 —— 幽灵项不许被写进去）。
  resolvePending(table, store.getState());
  return [...table.buckets.entries()].map(([instanceId, entities]) => ({
    instanceId,
    entities,
  }));
}

/** 在办相位（与 core 裁决的「活执行」口径同款：running / awaiting_approval）。 */
function isInFlightStatus(status: CharacterTask['status']): boolean {
  return status === 'running' || status === 'awaiting_approval';
}

/**
 * 某副本的**在办任务 id**（本进程还认得它在办的那几条）。
 *
 * why 需要它（@since task_1798705582170_1，导航不许判活任务死）：`project.enter` 的读口
 *   会对账 running 行 —— 把「进程重启后没人接手的 running」判死（既有语义，不动）。
 *   但**导航不是重启**：切副本时那条任务可能正在本进程里跑着（2026-12-31 真机事故：
 *   在途任务被写成 `reconciled_after_restart`）。判据只能是「本进程还认得它在办」，
 *   而认得它的事实有两份：① 活动 store 的在办面（零漂移）；② 该副本的镜像桶
 *   （store 装不下第二个副本时，唯一还记得它的地方）。
 *
 * why 不用「库里写着 running」当判据：库里那行**分不出**「正在跑」与「重启后没人接手」
 *   —— 两者都是 running ⇒ 导航若拿它当活证据，就把两类混成了一类（正是事故的成因）。
 */
export function readInstanceLiveTaskIds(
  store: CoreStore,
  instanceId: ProjectInstanceId
): ReadonlySet<string> {
  const target = scopeOf(instanceId);
  const ids = new Set<string>();
  const live = store.getState();
  for (const task of live.tasks ?? []) {
    if (scopeOf(task.instanceId) === target && isInFlightStatus(task.status)) ids.add(task.id);
  }
  for (const task of readInstanceEntities(store, instanceId).tasks) {
    if (isInFlightStatus(task.status)) ids.add(task.id);
  }
  return ids;
}

/**
 * 按副本读世界态（**驾驶面读数口**）：
 *   - 活动副本 ⇒ 直接给 store 的当前状态（零漂移：不复制、不缓存、不落后）；
 *   - 其它副本 ⇒ 实体取镜像（store 装不下第二个副本时的唯一去处），
 *     其余字段（notices / links / messages / detectedAgents …）沿用当前状态
 *     —— 它们是**进程级**事实，不属于某一副本。
 *
 * 返回值里**只有实体集合**换成本副本的（missions / tasks / sessions / characters / units）；
 * 其余字段（notices / links / messages / detectedAgents / activeInstanceId …）是**进程级事实**，
 * 照旧取当前状态 —— 作用域判据与错误信封因此逐字不变。
 *
 * 本次读的是哪本副本由调用方自己知道（它传的 instanceId）：工具层缺省传默认沙盒
 * （MCP 不持有「当前项目」视图态：各工具按副本显式取数 —— 见 docs/COMMAND-PARITY.md 的
 * project.enter / exit 裁决）。
 */
export function readInstanceWorldState(
  store: CoreStore,
  instanceId: ProjectInstanceId
): WorldState {
  const live = store.getState();
  if ((live.activeInstanceId ?? null) === instanceId) return live;
  const mirror = readInstanceEntities(store, instanceId);
  return {
    ...live,
    missions: [...mirror.missions],
    tasks: [...mirror.tasks],
    sessions: [...mirror.sessions],
    characters: [...mirror.characters],
    units: [...mirror.units],
    // ★ activeInstanceId **不动**：它是进程级事实（界面当前站在哪本副本），
    //   不是「本次读的副本」。作用域判据（驱动权归属、交付归属、端点作用域）据此原口径不变，
    //   错误信封（character_not_in_active_instance 的 details.active_instance）也逐字不变。
    //   本次读的是哪本副本，由调用方自己知道（它传的 instanceId）。
  };
}

/** 默认沙盒的 id（MCP 驾驶面缺省读的副本）。 */
export const DEFAULT_DRIVING_INSTANCE_ID: ProjectInstanceId = DEFAULT_INSTANCE_ID;
