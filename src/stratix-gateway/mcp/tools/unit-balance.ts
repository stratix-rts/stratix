/**
 * 文件职责：**按池均衡派单**（unit balance）—— 派单受理前判「这条单该不该继续压在点名的那一个单位上」。
 *
 * 背景（2026-12-17 owner 09:08「为什么没让 CC 干活」）：
 *   就绪任务被连续钉在同一个单位（试锋 / dsh）上，同一单位的活串行排队（一个角色同时只跑一条），
 *   而四个 claude-code 角色全程 idle —— 车道资源闲置。根因不在执行环，而在**派单面**：
 *   每次派单都点名同一个单位，谁也不去问「这个单位还压着几条、别处有没有空位」。
 *
 * 术语（本文件内一律这么读，勿与别处混用）：
 *   - **单位（unit）** = 一个角色（world state 里的 character）；一个单位同时只跑一条活 ⇒ 活天然串行。
 *   - **通道池（pool）** = 一组可替换的执行位（池归属由**能力画像逐角色**给出：
 *     角色绑了模型 ⇒ 取「<通道>+<模型>」那条记录的池；没绑模型 ⇒ 回退「同通道取池序
 *     最靠前那条记录」的既有折叠；两者皆无 ⇒ 没标注 ⇒ 选路时按 pool ?? kind 回退读
 *     —— kind 当池键的兼容口径逐字保留）。未绑定的单位不进任何池。
 *   - **在办深度（backlog）** = 该单位名下**未终态**（queued / running / awaiting_approval）的活数。
 *
 * 口径（三条，与车道容量限流分层）：
 *   1. **同池可排串行**：点名单位还在深度上限内 ⇒ **不挪**（同一单位串行保依赖的语义逐字不变）。
 *   2. **到上限就溢出**：点名单位的深度到了上限 ⇒ 找**别的空闲单位**（backlog = 0）接着派；
 *      优先同编组名单 → 再**别的通道池**（跨池并行铺开）→ 最后同池内的空闲单位。
 *      跨池铺开的**池序**（@since task_1797954818655_45）：策略挂了就按策略 priority
 *      （byKind 命中 → default → 池名码位序垫底，目标池垫最前）逐池找，不再按单位 id
 *      码位序撞大运；候选的池以**能力画像的 pool 标注**逐字为准（没有标注的单位走
 *      fail-open 兜底，仍可作候选 —— 生产里未登记的车道不被误杀）。
 *   3. **找不到就照旧**（fail-open）：没有可挪的空闲单位 ⇒ 仍派给点名单位 ——
 *      均衡是「别让车道空着」，不是「不许干活」；宁可排队也不把活卡死。
 *
 * 禁止事项：
 *   1. **不新增错误码 / 不新增任务相位 / 不改 MCP 契约** —— 本文件只产出「挪到谁」的决定，
 *      挪不挪由派单工具照着执行（回执里落地的角色就是挪后的那个，字段形状不变）。
 *   2. **不碰车道容量限流**（LANE_TABLE capacity / 车道画像）—— 那是「同车道并发上限」，
 *      本文件是「派给谁」；两层语义独立（见 reports/weak-model/task_1797497594922_5.md）。
 *   3. **不替执行环判「能不能跑」** —— 候选单位必须是「绑定 + 已装 + 在线」的，
 *      通道在熔断冷却 / 不支持本次参考图的一律不作为候选（挪过去再被守门拒 = 白派一次）。
 *   4. **不猜人设** —— 候选只看「通道 + 空闲」两条事实；人设差异不在这层的判据里。
 */

import { poolUsageClassOf } from '../../../core/dispatch-policy';
import type { DispatchPolicy } from '../../../core/dispatch-policy';
import type { AgentKind, CharacterTask, WorldState } from '../../../core/types';

// ── owner 配额令（2026-12-13 22:39）─────────────────────────────────────
//   kimi 通道只接两类活：**钉死 kimi 的任务**（poolHint / 编组名单显式点名 kimi 角色）与
//   **看图评审**（labels.kind 命中策略 byKind 的评审类）。其余任务一律不落 kimi 池——
//   按池均衡挪单也不例外：dsh 深度到上限时宁可排队（留在点名单位），也不把单挪进 kimi。
//   判据与拉取面同一把尺（core/dispatch/match.ts 的 poolUsageAllows → poolUsageClassOf），
//   本文件不另抄一份池用途词表。

/** 单个单位的在办深度上限（缺省 2）：同池可排串行（保依赖），到上限就溢出到别的空闲单位。 */
export const DEFAULT_UNIT_QUEUE_LIMIT = 2;

/** 环境变量：覆盖深度上限；`0` / 负数 = **关闭守门**（派单行为逐字不变）。 */
export const UNIT_QUEUE_LIMIT_ENV = 'STRATIX_UNIT_QUEUE_LIMIT';

/** 未终态 = 还在这个单位的队列里 / 还在跑 / 还占着执行位（审批挂起期间执行位不释放）。 */
const NON_TERMINAL_STATUSES: readonly string[] = ['queued', 'running', 'awaiting_approval'];

/**
 * 深度上限（null = 不限 / 关闭守门）。
 *
 * 口径：环境变量没给或给的不是数 ⇒ 缺省 2；给 `0` 或负数 ⇒ 关闭（null）。
 * why 留这道开关：守门改的是**派给谁**，它一旦判错就会把活派给不该派的单位；
 * 现场要立刻回到旧行为时改一个环境变量即可（不用改代码、不用等发版）。
 */
export function unitQueueLimit(env: Readonly<Record<string, string | undefined>> = process.env): number | null {
  const raw = env[UNIT_QUEUE_LIMIT_ENV];
  if (raw === undefined) return DEFAULT_UNIT_QUEUE_LIMIT;
  const trimmed = raw.trim();
  if (trimmed === '') return DEFAULT_UNIT_QUEUE_LIMIT;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return DEFAULT_UNIT_QUEUE_LIMIT;
  if (parsed <= 0) return null;
  return Math.floor(parsed);
}

/** 一个单位的均衡事实（从世界态投影出来的，只含本文件用得到的字段）。 */
export interface UnitBalanceFact {
  readonly id: string;
  readonly name: string;
  /** 通道池键 = 绑定的 CLI 通道（kind）；未绑定 = null（不进任何池）。 */
  readonly kind: AgentKind | null;
  /**
   * 该单位所在的**策略池**（@since task_1797954818655_45；@since task_1798447289537_53
   * 改为**按角色**解析）—— 出自能力画像记录上的 `pool` 标注（池归属由画像逐字决定，
   * A2-4 口径）：角色**绑了模型** ⇒ 取「<通道>+<模型>」那条记录的池（**按记录绑池**）；
   * 没绑模型 ⇒ 回退「同通道取池序最靠前那条记录」的既有折叠。
   * 两条口径由 **core/capability 的共享解析器**（resolveCharacterPools）算 —— 泵面
   * 与改道面同源（同一个角色在两处解析出同一个池）。
   * 没有标注 = undefined（不在任何已登记的池里；选路时按 `pool ?? kind` 回退读 ——
   * kind 当池键的兼容口径逐字保留，没挂画像的宿主行为不变）。
   */
  readonly pool?: string | null;
  /** 在办深度 = 未终态活数。 */
  readonly backlog: number;
  /** 能不能真的接活：绑定了通道 + 该通道已检出 + 战场单位在线。 */
  readonly runnable: boolean;
}

/** 挪动的理由（进日志 / 报告；不新增回执字段）。 */
export type SpreadReason = 'mission_roster' | 'other_pool' | 'same_pool';

/** 挪单候选的编组任务元数据（assign 入参没有 kind / labels ⇒ 信号只有 mission 关联这一条路）。 */
export interface MissionSpreadMetadata {
  /** 编组任务 labels（`kind:*` 命名空间标签——策略 byKind 的键）。 */
  readonly labels?: readonly string[];
  /** 编组 units 显式点名的角色所在池（名单角色的 agent kind；有它 = 池对这条单「钉死开放」）。 */
  readonly rosterKinds?: readonly string[];
}

/** 一条「为什么被排除」的留痕（进 spread.reason 日志；不新增回执字段）。 */
export interface SpreadExclusion {
  /** 被排除的单位 id。 */
  readonly id: string;
  /** 排除依据（机器可读短词 + 人话，一条字符串）。 */
  readonly reason: string;
}

/** 一次挪动的决定。 */
export interface SpreadDecision {
  /** 原先点名的单位。 */
  readonly from: string;
  /** 实际落到的单位。 */
  readonly to: string;
  readonly reason: SpreadReason;
}

/** 一个单位的在办深度（未终态活数）。 */
export function unitBacklog(tasks: readonly CharacterTask[] | undefined, characterId: string): number {
  if (!tasks) return 0;
  let count = 0;
  for (const task of tasks) {
    if (task.characterId !== characterId) continue;
    if (NON_TERMINAL_STATUSES.includes(task.status)) count += 1;
  }
  return count;
}

/**
 * 世界态 → 每个单位的均衡事实。
 *
 * 口径：
 *   - 在办深度 = 该单位名下未终态的活数（queued / running / awaiting_approval）；
 *   - 可接活 = 绑定了通道 + 该通道在检出清单里且已装 + 它的战场单位没离线
 *     （判据与 tools/common.ts 的 guardCharacter 同一把尺：未绑定 / 未装 / 离线都算不可接）；
 *   - 没有战场单位的角色：按**在线**处理（guardCharacter 那一档只在「有单位且离线」时报离线）。
 *   - 池标注：按**角色 id** 从传入的映射里查（characterPools = 角色 id ⇒ 池，由
 *     core/capability 的共享解析器 resolveCharacterPools 算 —— 泵面与改道面同源）；
 *     没传映射 / 没标注 ⇒ undefined（选路时回退 kind 兼容口径）。
 */
export function unitBalanceFacts(
  state: WorldState,
  characterPools?: ReadonlyMap<string, string>,
): UnitBalanceFact[] {
  const installedKinds = new Set(
    (state.detectedAgents ?? []).filter((agent) => agent.installed).map((agent) => agent.kind)
  );
  const offlineCharacterIds = new Set(
    (state.units ?? [])
      .filter((unit) => unit.online === false && unit.characterId)
      .map((unit) => unit.characterId as string)
  );
  return (state.characters ?? []).map((character) => {
    const kind = character.agentKind ?? null;
    return {
      id: character.id,
      name: character.name,
      kind,
      // 池标注按键查映射 —— 调用方给**角色 id → 池**映射（core/capability 的共享解析器
      //   resolveCharacterPools：按记录绑池 + 同通道回退折叠）。键位统一为**角色 id**
      //   （@since task_1798447289537_53 —— 按通道折叠会让同通道的两个角色挤进同一个池），
      //   名字保留 characterPools（param 名不进类型面，改动面最小）。
      pool: kind !== null ? characterPools?.get(character.id) : undefined,
      backlog: unitBacklog(state.tasks, character.id),
      runnable:
        kind !== null &&
        installedKinds.has(kind) &&
        !offlineCharacterIds.has(character.id),
    };
  });
}

/**
 * 这次挪单的**策略池序**（@since task_1797954818655_45 —— 见文件头口径 2）。
 *
 * 口径（与拉取面 effectivePoolOrder 的**读法同源**、职责不同面 —— 那是调度泵的认领序，
 *   这是均衡挪单的选路序，两边都只读策略、不另写判据）：
 *   1. mission labels 的 `kind:*` 命中 `priority.byKind` ⇒ 用那份序（评审类任务先评审池）；
 *      没命中 ⇒ 用 `priority.default`。两处都没挂 ⇒ 空序，由下面的垫底兜住。
 *   2. 序里**策略 pools 没定义的池名丢弃**（顺序保留）；再把 pools 里没排到的池按
 *      **池名码位序**垫底（确定性：同一份策略永远同一个次序）。
 *   3. 目标池（点名单位所在池）在序里时垫**最前** —— 「先铺开别的池、最后才回同池」的
 *      既有语义不因策略序而变（同池兜底仍在最后）。
 */
export function policyPoolOrderOf(input: {
  /** 当前生效策略（调用方保证已挂 —— 策略没挂的旧路径不走这里）。 */
  readonly policy: DispatchPolicy;
  /** 编组任务元数据（可空 = 无 mission 关联 ⇒ 用 default 序）。 */
  readonly mission?: MissionSpreadMetadata;
  /** 点名单位所在池（可空 = 未绑定 / 无从判定 ⇒ 不垫前）。 */
  readonly targetPool?: string | null;
}): readonly string[] {
  const { policy, mission, targetPool } = input;
  let base: readonly string[] = policy.priority.default ?? [];
  for (const label of mission?.labels ?? []) {
    if (!label.startsWith('kind:')) continue;
    const byKind = policy.priority.byKind[label.slice('kind:'.length)];
    if (byKind !== undefined && byKind.length > 0) {
      base = byKind;
      break;
    }
  }
  const ordered: string[] = [];
  for (const pool of base) {
    if (policy.pools[pool] !== undefined && !ordered.includes(pool)) ordered.push(pool);
  }
  for (const pool of Object.keys(policy.pools).sort()) {
    if (!ordered.includes(pool)) ordered.push(pool);
  }
  if (targetPool !== null && targetPool !== undefined && ordered.includes(targetPool)) {
    return [targetPool, ...ordered.filter((pool) => pool !== targetPool)];
  }
  return ordered;
}

/** 候选的池键读法：画像标注优先，没有标注回退 kind（兼容口径逐字保留）。 */
function poolKeyOf(fact: UnitBalanceFact): string | null {
  return fact.pool ?? fact.kind ?? null;
}

/** 编组任务名单上的角色 id（mission.unitIds → 单位的 characterId）。 */
export function missionRosterCharacterIds(state: WorldState, missionId: string | null): string[] {
  if (!missionId) return [];
  const mission = (state.missions ?? []).find((item) => item.id === missionId);
  if (!mission) return [];
  const byUnit = new Map((state.units ?? []).map((unit) => [unit.id, unit.characterId ?? null]));
  const ids: string[] = [];
  for (const unitId of mission.unitIds ?? []) {
    const characterId = byUnit.get(unitId);
    if (characterId) ids.push(characterId);
  }
  return ids;
}

/**
 * 这个候选单位所在的池，这次挪单**进不进候选**（按池均衡面的 pinned-only 闸）。
 *
 * 口径与拉取面同一把尺（core/dispatch/match.ts:337 poolUsageAllows 的均衡面孪生判据）：
 *   - 策略没挂 / 池名不在策略里 ⇒ 不设闸（fail-open，挪单行为逐字不变 —— 宿主缺省不挂策略服务）；
 *   - 池用途是 standard / vision-review ⇒ 照旧可入候选；
 *   - 池用途是 **pinned-only** ⇒ 默认不挪进去（owner 配额令 2026-12-13 22:39），
 *     除非满足下面任一条「显式点名」：
 *     ① **编组 units 显式含该池角色** —— 名单角色的池（rosterKinds）里含该 kind；
 *     ② **任务按 byKind 命中其评审类** —— labels 里有 `kind:<k>`，且策略
 *        `priority.byKind[k]` 含该池（如 kind:ui → [glm, kimi] ⇒ kimi 池对这类活开放）。
 *   - why 不看 poolHint：assign 入参没有 kind / labels / poolHint 字段（inputSchema 已核对，
 *     additionalProperties:false），均衡面能拿到的任务侧信号只有 mission 关联这一条路。
 */
export function pinnedOnlyEligibleForSpread(input: {
  /** 候选单位绑定的通道（池键）；未绑定 = null（不进任何池，无闸可言）。 */
  readonly kind: AgentKind | null;
  /** 当前生效策略（可空 = 策略没挂 ⇒ fail-open）。 */
  readonly policy?: DispatchPolicy;
  /** 编组任务元数据（可空 = 无 mission 关联 ⇒ 无「显式点名」依据）。 */
  readonly mission?: MissionSpreadMetadata;
}): boolean {
  const { kind, policy, mission } = input;
  if (kind === null || !policy) return true; // 未绑定 / 策略没挂 ⇒ 无闸（fail-open）。
  const usageClass = poolUsageClassOf(kind, policy);
  if (usageClass !== 'pinned-only') return true; // standard / vision-review 池照旧。
  // ① 编组 units 显式含该池角色 ⇒ 池对这条单「钉死开放」（与 poolHint 同义的均衡面读法）。
  if ((mission?.rosterKinds ?? []).includes(kind)) return true;
  // ② labels 的 kind:* 命中策略 byKind ⇒ byKind 把该池对这类活开放（评审类）。
  for (const label of mission?.labels ?? []) {
    if (!label.startsWith('kind:')) continue;
    const byKind = policy.priority.byKind[label.slice('kind:'.length)];
    if (byKind?.includes(kind)) return true;
  }
  return false;
}

/**
 * 该不该挪、挪给谁。
 *
 * @param facts 各单位的均衡事实（同一本副本）。
 * @param targetId 点名的单位。
 * @param limit 在办深度上限（null = 不限 ⇒ 永不挪）。
 * @param rosterIds 同编组任务名单上的角色（可空）。
 * @param excludedIds 明确不作为候选的单位（可空；如熔断冷却中 / 不支持本次参考图的通道）。
 * @param policy 当前生效策略（可空 = 策略没挂 ⇒ 不设 pinned-only 闸，行为逐字不变）。
 * @param mission 编组任务元数据（labels / 名单角色 id；pinned-only 池的「显式点名」判据）。
 * @param onExcluded pinned-only 闸排除候选时的留痕回调（可空；不新增回执字段）。
 * @returns 挪的决定；不挪 = null。
 *
 * @since task_1797954818655_45 两处收紧（实证事故 2026-12-22 23:10：dsh 满载改道按 id
 *   码位序选中 codex 车道的织素 —— 该 kind 不在任何策略池里且缺 NEWAPI_API_KEY，
 *   两轮派单全废）：
 *   ① 候选带**画像池标注**（fact.pool 有值）而标注池不在策略 pools 里 ⇒ 不作候选
 *      （留痕 reason 含「非策略池」）—— 落进策略之外的池从根上消失；
 *      没有标注的单位不设这道闸（fail-open：未登记的车道仍可兜底，旧行为逐字保留）。
 *   ② 策略挂了 ⇒ 跨池铺开按 policyPoolOrderOf 的池序逐池找；策略没挂 ⇒ 旧码位序
 *      （other_pool → same_pool）逐字不变。
 */
export function chooseSpreadUnit(input: {
  readonly facts: readonly UnitBalanceFact[];
  readonly targetId: string;
  readonly limit: number | null;
  readonly rosterIds?: readonly string[];
  readonly excludedIds?: readonly string[];
  readonly policy?: DispatchPolicy;
  readonly mission?: MissionSpreadMetadata;
  readonly onExcluded?: (exclusion: SpreadExclusion) => void;
}): SpreadDecision | null {
  const { facts, targetId, limit } = input;
  if (limit === null) return null; // 守门关闭 ⇒ 逐字旧行为。
  const target = facts.find((fact) => fact.id === targetId);
  if (!target) return null; // 点名的单位不在事实里 ⇒ 不猜、不挪。
  if (target.backlog < limit) return null; // 同池可排串行（保依赖）—— 不挪。

  const excluded = new Set(input.excludedIds ?? []);
  const roster = new Set(input.rosterIds ?? []);
  const targetPool = poolKeyOf(target);
  // 候选 = 别的单位 + 空闲（backlog = 0）+ 可接活 + 没被排除 + 过得了 pinned-only 闸。
  const candidates = facts.filter(
    (fact) => {
      if (
        fact.id === targetId ||
        fact.backlog !== 0 ||
        !fact.runnable ||
        excluded.has(fact.id)
      ) {
        return false;
      }
      if (
        !pinnedOnlyEligibleForSpread({
          kind: fact.kind,
          policy: input.policy,
          mission: input.mission,
        })
      ) {
        input.onExcluded?.({
          id: fact.id,
          reason: `pinned-only 池（${fact.kind}）未显式点名：owner 配额令（2026-12-13 22:39）只放行钉死该池的任务与按 byKind 命中其评审类的任务 —— 本单都不沾，宁可排队不挪`,
        });
        return false;
      }
      // 画像标注了池而该池不在策略里（非策略池）⇒ 不作候选（只闸**有标注**的：
      //   池归属以画像逐字为准；没画像标注的单位无从判定，fail-open 照旧放行）。
      if (
        fact.pool !== undefined &&
        fact.pool !== null &&
        input.policy &&
        input.policy.pools[fact.pool] === undefined
      ) {
        input.onExcluded?.({
          id: fact.id,
          reason: `画像标注池「${fact.pool}」不在策略 pools 里（非策略池）：池归属以能力画像逐字为准，落进去 = 派给策略外的车道 —— 本单不挪`,
        });
        return false;
      }
      return true;
    }
  );
  if (candidates.length === 0) return null; // 没有可挪的 ⇒ 照旧派给点名单位（fail-open）。

  // 选谁：同编组名单 → 别的通道池 → 同池内的空闲单位。
  // 同份输入永远同一个次序（按 id 码位序兜底）。
  const ordered = [...candidates].sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  const inRoster = ordered.find((fact) => roster.has(fact.id));
  if (inRoster) return { from: targetId, to: inRoster.id, reason: 'mission_roster' };
  const others = ordered.filter((fact) => poolKeyOf(fact) !== targetPool);
  if (others.length > 0) {
    if (input.policy) {
      // 策略挂了 ⇒ 按策略池序逐池找（byKind 命中 → default → 池名码位序垫底；
      //   目标池垫前但这里跳过 —— 它留给同池兜底，先铺开别的池的语义不变）。
      const poolOrder = policyPoolOrderOf({ policy: input.policy, mission: input.mission, targetPool });
      for (const poolName of poolOrder) {
        if (poolName === targetPool) continue;
        const pick = others.find((fact) => poolKeyOf(fact) === poolName);
        if (pick) return { from: targetId, to: pick.id, reason: 'other_pool' };
      }
      // 策略序没接住 ⇒ 只放行**没有画像标注**的候选（fail-open 兜底；有标注的都已
      //   在策略序里被找过一遍，再按码位序捡会绕过策略序 —— 不捡）。
      const unannotated = others.find((fact) => fact.pool === undefined || fact.pool === null);
      if (unannotated) return { from: targetId, to: unannotated.id, reason: 'other_pool' };
    } else {
      // 策略没挂 ⇒ 旧行为逐字：候选里码位序第一个「别的池」。
      const otherPool = others[0];
      if (otherPool) return { from: targetId, to: otherPool.id, reason: 'other_pool' };
    }
  }
  const samePoolCandidates = ordered.filter((fact) => poolKeyOf(fact) === targetPool);
  const samePool =
    samePoolCandidates.find(
      (fact) =>
        fact.pool === undefined ||
        fact.pool === null ||
        !input.policy ||
        input.policy.pools[fact.pool] !== undefined,
    ) ?? samePoolCandidates[0];
  if (samePool) return { from: targetId, to: samePool.id, reason: 'same_pool' };
  return null;
}

/**
 * 点名单位是不是**已经忙了**（在办深度到上限）—— 改道策略三档的事实判据
 *   （@since task_1798037696563_18 · mission_1797999789279_35）。
 *
 * why 单独成函数（而不是让调用方自己数 backlog）：改道三档（allow_reroute / queue / reject）
 *   都要先判「点名角色忙不忙」，判据只有这一份 —— 抄一份必然漂移（漂了就是「闸说忙、
 *   均衡说不忙」这种没法自证的场面）。
 *
 * 口径：
 *   - limit = null（守门关闭）⇒ **永不判忙**（逐字旧行为：均衡整体不生效）；
 *   - 点名的单位不在事实里 ⇒ 不猜、不判忙（与 chooseSpreadUnit 的同一纪律）；
 *   - backlog >= limit ⇒ 忙（**恰好等于上限也算忙** —— 再来一条就超了）。
 *
 * why 与 chooseSpreadUnit 的差别：chooseSpreadUnit 判的是「忙 **且** 有别的空闲单位可挪」；
 *   本函数只判「忙不忙」—— reject 档要的是「忙就显式报错」，哪怕一个候选都没有也该报。
 */
export function spreadTargetSaturated(
  facts: readonly UnitBalanceFact[],
  targetId: string,
  limit: number | null
): boolean {
  if (limit === null) return false; // 守门关闭 ⇒ 逐字旧行为。
  const target = facts.find((fact) => fact.id === targetId);
  if (!target) return false; // 点名的单位不在事实里 ⇒ 不猜。
  return target.backlog >= limit;
}
