/**
 * 文件职责：**依赖接力光路的纯投影**（task_210_02 / M1②）—— core 真实的任务依赖声明
 *   （MissionView.dependsOn）与拆解审计记录（MissionView.decomposition）→ 「上游 → 下游」
 *   光路边的清单（id / 方向 / 类型 / 状态 / 两端真实坐标）。
 *   方案来源：task_210_02 任务卡「演示 M1②：联调依赖接力光路」。
 * 输入：core/types 的 MissionView[]（编组任务）+ CharacterTask[]（角色任务）+ MapRegion[]
 *   （task_078 的真实区域布局 —— 光路两端坐标的唯一来源，不猜位置），只读。
 * 输出：DependencyFlowEdge[]（每条边带稳定的 id、方向、类型、表现状态与端点坐标），
 *   供 objects/dependency-flow-layer.ts 画到战场上。
 * 禁止事项：
 *   1. import phaser —— 本文件是零渲染依赖的纯投影，node 单测直接打；
 *   2. import hud / app / vue —— 铁律：world 只认识 core/types 与 world 内部；
 *   3. 伪造边 / 伪造坐标 —— 边只来自真实的 dependsOn 与 decomposition.children 声明；
 *      坐标只来自 MapBoard 的真实区域（region id = mission id）；声明了但名册里查不到的
 *      依赖，那一端的坐标就是 null（缺失事实保留，绝不按成功处理、绝不猜位置）；
 *   4. 另造业务门 —— 状态是**表现投影**：成功/断红/灰化只翻译 core 的相位与任务状态，
 *      不在这里判定「任务该不该继续」。
 *
 * ============ 两类边（不能混淆）============
 *   - `dependency`（兄弟依赖边）：来自每个 mission 的 `dependsOn` —— 方向恒为
 *     **前置 → 被阻塞方**（B dependsOn A ⇒ 边 A → B）。拆解物化的 child 之间
 *     物化出的 dependsOn 仍是**兄弟 DAG**（packages/task-engine decomposition.ts），
 *     照常按兄弟依赖投影，不与父子包含关系混画。
 *   - `aggregation`（父子聚合边）：来自父 mission 的 `decomposition.children` —— 这是
 *     core 聚合验收的真实声明（父 complete 需全部子 done），投影为 **child → parent**。
 *     父子「包含」关系只走这一类边，绝不画成兄弟依赖。
 *
 * ============ 表现状态口径（不另造业务门）============
 *   - `flowing`（成功接通）：上游 mission `phase === 'done'` —— 唯一的成功口径；
 *   - `broken`（失败断红）：上游 mission `phase === 'cancelled'`，或上游归属的角色任务
 *     里有 `failed / cancelled`（任务层的失败事实翻红，比相位更早可见）；
 *   - `blocked`（未完成，下游灰化）：上游在场、还没做完也没失败（draft/pending/confirmed/
 *     running 等）—— 光路呈灰，下游还没被放行；
 *   - `missing`（诚实缺失）：声明的依赖 id 或 decomposition 声明的 child 在名册里查不到
 *     —— 缺失就是缺失，**绝不按成功处理**；缺失一端的坐标为 null（可审计，不猜位置）。
 */

import type { CharacterTask, MissionView, Point } from '../../core/types';

import type { MapRegion } from './task-building';

/** 光路边的表现状态（见文件头「表现状态口径」）。 */
export type DependencyFlowState =
  /** 成功接通：上游 phase='done'，光路流动。 */
  | 'flowing'
  /** 失败断红：上游 cancelled，或上游归属角色任务有 failed/cancelled。 */
  | 'broken'
  /** 未完成：上游在场但没做完 —— 下游灰化。 */
  | 'blocked'
  /** 诚实缺失：声明的上游（或聚合 child）不在名册里。 */
  | 'missing';

/** 边的两类来源（见文件头「两类边」）。 */
export type DependencyFlowKind =
  /** 兄弟依赖边：来自 mission.dependsOn，方向 = 前置 → 被阻塞方。 */
  | 'dependency'
  /** 父子聚合边：来自父 mission.decomposition.children，方向 = child → parent。 */
  | 'aggregation';

/** 缺失的一端；null = 两端都在名册里（不缺失）。 */
export type DependencyFlowMissingEnd = 'from' | 'to' | 'both' | null;

/** 一个区域的锚点（真实区域矩形换算：中心 + 半宽半高）。 */
export interface RegionAnchor {
  /** 区域 id（= mission id；空地区域为 FREE_REGION_ID，不参与依赖投影）。 */
  readonly id: string;
  /** 区域中心（世界坐标）。 */
  readonly centerX: number;
  readonly centerY: number;
  /** 半宽 / 半高（世界坐标）。 */
  readonly halfWidth: number;
  readonly halfHeight: number;
}

/** 一条光路边（上游 → 下游）的投影结果。 */
export interface DependencyFlowEdge {
  /**
   * 稳定边 id：`<kind>:<fromId>-><toId>`。由数据声明决定，与同步次数无关
   * （渲染层据此对账显示节点，重复同步不漂移）。
   */
  readonly id: string;
  /** 边类型（兄弟依赖 / 父子聚合）。 */
  readonly kind: DependencyFlowKind;
  /** 上游 mission id（前置任务 / 被聚合的 child）。 */
  readonly fromId: string;
  /** 下游 mission id（被阻塞方 / 聚合父）。 */
  readonly toId: string;
  /**
   * 上游端点（上游区域中心，世界坐标）；null = 上游在名册缺失 —— 坐标不可知，
   * 渲染层**不得**据此端画线（不猜位置）。
   */
  readonly from: Point | null;
  /** 下游端点（下游区域中心）；null = 下游缺失（同上）。 */
  readonly to: Point | null;
  /**
   * 修剪后的可画线段（两端收进区域边界再外扩 EDGE_PAD_PX）；任一端缺失时为 null
   * —— 渲染层不得据此端画线（不猜位置）。几何换算在纯侧完成（可单测），
   * 渲染层拿到的就是可直接画的两点。
   */
  readonly segment: FlowSegment | null;
  /** 表现状态（见文件头「表现状态口径」）。 */
  readonly state: DependencyFlowState;
  /** 哪一端缺失；null = 两端齐全。 */
  readonly missingEnd: DependencyFlowMissingEnd;
}

/** 修剪后的可画线段（两端收进区域边界 + 外扩 pad，不让线头压在建筑正下）。 */
export interface FlowSegment {
  readonly from: Point;
  readonly to: Point;
}

/**
 * 光路线段两端的外扩量（世界坐标 px）：从区域边界再向外让一点，线头不贴着街区边。
 * why 常量落纯侧：修剪几何在纯侧算（可单测），渲染层与投影共用同一口径。
 */
export const DEPENDENCY_FLOW_EDGE_PAD_PX = 10;

/**
 * 区域 → 锚点（真实坐标换算，只有一个口径）。
 * why 中心锚点：MapBoard 的建筑就排在区域中心线上（task-building.ts 的位次布局），
 *   用区域中心做光路端点与「楼在街区里」的画面语义一致。
 */
export function regionAnchorOf(region: MapRegion): RegionAnchor {
  return {
    id: region.id,
    centerX: region.x + region.width / 2,
    centerY: region.y + region.height / 2,
    halfWidth: region.width / 2,
    halfHeight: region.height / 2,
  };
}

/** 区域清单 → 锚点索引（region id = mission id，重复 id 取先到者）。 */
export function regionAnchorIndex(
  regions: readonly MapRegion[]
): Map<string, RegionAnchor> {
  const anchors = new Map<string, RegionAnchor>();
  for (const region of regions) {
    if (region.id.length === 0 || anchors.has(region.id)) continue;
    anchors.set(region.id, regionAnchorOf(region));
  }
  return anchors;
}

/**
 * 线段离开矩形边界的参数 t（∈ (0, +∞)；锚点是矩形中心，t = 半边长 / |方向分量| 的较小者）。
 * why 只对中心锚成立：锚恒为区域中心（regionAnchorOf 保证），故边界交点有闭式解，无需逐边求交。
 */
function exitParam(anchor: RegionAnchor, dx: number, dy: number): number {
  const tx = dx !== 0 ? anchor.halfWidth / Math.abs(dx) : Number.POSITIVE_INFINITY;
  const ty = dy !== 0 ? anchor.halfHeight / Math.abs(dy) : Number.POSITIVE_INFINITY;
  return Math.min(tx, ty);
}

/**
 * 两区域锚点之间的可画线段：从源区域边界出线（外扩 padPx）、到目标区域边界收线（提前 padPx）。
 * 区域重叠 / 距离过近时两端收敛到中点（钳制在 [0, 0.5] 与 [0.5, 1]，恒有 from 在 to 之前，
 * 不会画出倒退的线）。零渲染依赖 —— 渲染层拿到的就是可直接画的两点。
 */
export function flowSegmentBetween(
  from: RegionAnchor,
  to: RegionAnchor,
  padPx: number
): FlowSegment {
  const dx = to.centerX - from.centerX;
  const dy = to.centerY - from.centerY;
  const length = Math.hypot(dx, dy);
  const safePad = Number.isFinite(padPx) && padPx > 0 ? padPx : 0;
  if (length === 0) {
    // 完全重叠（防御，正常布局不会发生）：退化为零长线段，渲染层画不出东西也不报错。
    const point = { x: from.centerX, y: from.centerY };
    return { from: point, to: { x: point.x, y: point.y } };
  }
  const padT = safePad / length;
  // 出发点：离开源矩形 + pad；到达点：进入目标矩形前 - pad。各钳到半程，重叠也不交叉。
  const t0 = Math.min(Math.max(exitParam(from, dx, dy) + padT, 0), 0.5);
  const t1 = Math.max(Math.min(1 - exitParam(to, dx, dy) - padT, 1), 0.5);
  return {
    from: { x: from.centerX + dx * t0, y: from.centerY + dy * t0 },
    to: { x: from.centerX + dx * t1, y: from.centerY + dy * t1 },
  };
}

/**
 * 上游 mission 的表现状态（不另造业务门）：
 *   done → flowing；cancelled → broken；其归属角色任务有 failed/cancelled → broken；
 *   其余（在场未完成）→ blocked。mission 不在场（undefined）由调用方按 missing 处理。
 */
export function upstreamFlowState(
  mission: MissionView,
  tasksByMissionId: ReadonlyMap<string, readonly CharacterTask[]>
): DependencyFlowState {
  if (mission.phase === 'done') return 'flowing';
  if (mission.phase === 'cancelled') return 'broken';
  const tasks = tasksByMissionId.get(mission.id);
  if (tasks) {
    for (const task of tasks) {
      if (task.status === 'failed' || task.status === 'cancelled') return 'broken';
    }
  }
  return 'blocked';
}

/**
 * 依赖接力光路投影（task_210_02 的主入口）。
 *
 * @param missions 编组任务（桥接层已按副本过滤的名册）。
 * @param tasks 角色任务（同一名册口径；按 missionId 归属上游，用于失败断红判定）。
 * @param regions MapBoard 本次同步的真实区域（光路两端坐标的唯一来源）。
 * @returns 光路边清单（依赖边在前、聚合边在后，均为名册顺序；同名边去重；空输入 → 空清单）。
 *
 * why 每次全量重投影而不增量维护：输入就是全量快照（与 MapBoard 同口径），
 *   纯函数无内部状态 ⇒ 场景 init() 无需清理、重复同步幂等、测试无需时钟。
 */
export function projectDependencyFlows(
  missions: readonly MissionView[],
  tasks: readonly CharacterTask[],
  regions: readonly MapRegion[]
): DependencyFlowEdge[] {
  const anchors = regionAnchorIndex(regions);
  const missionById = new Map<string, MissionView>();
  for (const mission of missions) {
    if (mission.id.length === 0 || missionById.has(mission.id)) continue;
    missionById.set(mission.id, mission);
  }
  // 锚点只认**名册内的 mission**：region id = mission id（MapBoard 口径），但名册里没有的
  //   id（含未归属空地 FREE_REGION_ID）不配当光路端点 —— 把边锚到非 mission 的区域上
  //   等于给「查无此任务」的声明伪造了一个落点。名册 mission 理论上都有区域（MapBoard 为
  //   每个入册 mission 建区域）；万一契约失配缺了区域，按坐标缺失处理（诚实，不猜位置）。
  const anchorByMissionId = new Map<string, RegionAnchor>();
  for (const id of missionById.keys()) {
    const anchor = anchors.get(id);
    if (anchor) anchorByMissionId.set(id, anchor);
  }
  const tasksByMissionId = new Map<string, CharacterTask[]>();
  for (const task of tasks) {
    const missionId = task.missionId ?? null;
    if (missionId === null || missionId.length === 0) continue;
    const bucket = tasksByMissionId.get(missionId);
    if (bucket) bucket.push(task);
    else tasksByMissionId.set(missionId, [task]);
  }

  const edges: DependencyFlowEdge[] = [];
  const seen = new Set<string>();
  const push = (kind: DependencyFlowKind, fromId: string, toId: string): void => {
    // 防御（正常数据由 normalizeDependsOn / 物化校验保证）：空 id、自依赖、重复声明不产生边。
    if (fromId.length === 0 || toId.length === 0 || fromId === toId) return;
    const id = `${kind}:${fromId}->${toId}`;
    if (seen.has(id)) return;
    seen.add(id);

    const fromAnchor = anchorByMissionId.get(fromId) ?? null;
    const toAnchor = anchorByMissionId.get(toId) ?? null;
    const missingEnd: DependencyFlowMissingEnd =
      fromAnchor === null && toAnchor === null
        ? 'both'
        : fromAnchor === null
          ? 'from'
          : toAnchor === null
            ? 'to'
            : null;
    // 任何一端缺失 → missing（缺失事实保留，绝不按成功处理）；两端齐全时上游必在名册
    //   （anchorByMissionId 只收名册 mission）⇒ 状态翻译不会踩空。
    const upstream = missionById.get(fromId) ?? null;
    const state: DependencyFlowState =
      missingEnd !== null || upstream === null
        ? 'missing'
        : upstreamFlowState(upstream, tasksByMissionId);

    edges.push({
      id,
      kind,
      fromId,
      toId,
      from: fromAnchor === null ? null : { x: fromAnchor.centerX, y: fromAnchor.centerY },
      to: toAnchor === null ? null : { x: toAnchor.centerX, y: toAnchor.centerY },
      segment:
        fromAnchor !== null && toAnchor !== null
          ? flowSegmentBetween(fromAnchor, toAnchor, DEPENDENCY_FLOW_EDGE_PAD_PX)
          : null,
      state,
      missingEnd,
    });
  };

  // 第一遍：兄弟依赖边（dependsOn，方向 = 前置 → 被阻塞方）。
  for (const mission of missionById.values()) {
    for (const depId of mission.dependsOn ?? []) {
      push('dependency', depId, mission.id);
    }
  }
  // 第二遍：父子聚合边（decomposition.children，方向 = child → parent）。
  // why 只信 decomposition 记录：它是 core 聚合验收的**权威声明**（跨副本的合法 child
  //   也计入验收）⇒ 名册里查不到的 child missionId 照样投影为 missing，不静默丢边。
  for (const mission of missionById.values()) {
    for (const child of mission.decomposition?.children ?? []) {
      push('aggregation', child.missionId, mission.id);
    }
  }
  return edges;
}

/**
 * 光路 id → 流光相位（ms，∈ [0, periodMs)）。
 * why 不用 Math.random：多条流光的相位要错开，但必须可复现（测试可断言、回放可重演）；
 *   FNV-1a 哈希把 id 摊开到相位环上 —— 同一 id 恒定，不同 id 大概率错开
 *   （与 building-layer 的 smokePhaseForId 同一套口径，但职责不同、各自独立成函数）。
 */
export function flowPhaseForId(id: string, periodMs: number): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < id.length; index += 1) {
    hash ^= id.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return Math.abs(hash | 0) % periodMs;
}
