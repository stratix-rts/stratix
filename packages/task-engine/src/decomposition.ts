import {
  MISSION_BRIEF_FIELDS,
  createMission,
  isTerminalPhase,
  normalizeBrief,
  normalizeUnitIds,
  scopeOf,
} from './mission-machine';
import {
  MAX_DECOMPOSITION_CHILDREN,
  MIN_DECOMPOSITION_CHILDREN,
  type MissionBrief,
  type MissionDecompositionRecord,
  type MissionPriority,
  type MissionTokenBudget,
  type MissionTokenEstimate,
  type MissionView,
  type ProjectInstanceId,
} from './types';

/**
 * 一次动态拆解的结构化失败码。
 *
 * 语义来源：LRA `task_manager.py` 的 `split_task` 只做宽松拼接（非法项悄悄降级成
 * "Part N"），这里按 Stratix 合同改为**结构化拒绝**——所有非法输入都以 issue 返回，
 * 不悄悄丢弃、不产出半棵树。
 */
export type MissionDecompositionIssueCode =
  /** 子任务数量不在 [MIN_DECOMPOSITION_CHILDREN, MAX_DECOMPOSITION_CHILDREN] 区间。 */
  | 'children-count'
  /** key trim 后为空。 */
  | 'missing-key'
  /** key 在本次拆解内重复。 */
  | 'duplicate-key'
  /** title trim 后为空。 */
  | 'missing-title'
  /** brief 四段合同（requirements/acceptance/deliverables/constraints）任一 trim 后为空。 */
  | 'missing-brief'
  /** dependsOnKeys 引用了自身。 */
  | 'self-dependency'
  /** dependsOnKeys 引用了本次拆解外的 key。 */
  | 'unknown-dependency'
  /** dependsOnKeys 内重复引用同一个 key。 */
  | 'duplicate-dependency'
  /** dependsOnKeys 构成环。 */
  | 'circular-dependency'
  /** 父任务已处于终态（done/cancelled），不允许再拆。 */
  | 'parent-terminal'
  /** 父任务已带 decomposition 审计记录，重复拆解。 */
  | 'parent-already-decomposed'
  /** 某个 key 缺少对应的新 mission id（或 id trim 后为空）。 */
  | 'missing-mission-id'
  /** id 映射里出现了计划外的 key。 */
  | 'unknown-mission-id-key'
  /** 两个 key 映射到同一个 mission id。 */
  | 'duplicate-mission-id'
  /** id 映射包含父任务自身 id。 */
  | 'parent-id-in-mapping';

export interface MissionDecompositionIssue {
  readonly code: MissionDecompositionIssueCode;
  /** 违规子任务的客户端 key；计划级/父任务级问题为 null。 */
  readonly key: string | null;
  readonly detail?: string;
}

export interface MissionDecompositionSpec {
  /** 客户端 key：本次拆解内稳定且唯一，trim 后非空。 */
  readonly key: string;
  /** trim 后非空。 */
  readonly title: string;
  /**
   * 子任务的单位名单。**键不出现（undefined）= 继承父任务的单位**，显式空列表仍表示待指派草稿
   * （@since task_1796772010500_5）。继承与对账发生在调用方（core 的 decomposeMission 认得战场上的单位，
   * 包不认识）：它在对账后把确定的名单填进来；本包的归一（validateMissionDecomposition）把缺省
   * 当空列表处理，相位判据仍是 createMission 那一条（名单非空 = pending，空 = draft）。
   */
  readonly unitIds?: readonly string[];
  /** 完整合同：四段 trim 后都非空。 */
  readonly brief: MissionBrief;
  /** 只能引用本次拆解内的其他 key；无环、无自依赖、无重复。 */
  readonly dependsOnKeys?: readonly string[];
  /** 缺省继承父任务 priority。 */
  readonly priority?: MissionPriority;
  /** 缺省继承父任务 instanceId。 */
  readonly instanceId?: ProjectInstanceId | null;
  readonly tokenEstimate?: MissionTokenEstimate;
  readonly tokenBudget?: MissionTokenBudget;
}

export interface MissionDecompositionChild {
  readonly key: string;
  readonly title: string;
  readonly unitIds: readonly string[];
  readonly brief: MissionBrief;
  readonly dependsOnKeys: readonly string[];
  readonly priority?: MissionPriority;
  readonly instanceId?: ProjectInstanceId | null;
  readonly tokenEstimate?: MissionTokenEstimate;
  readonly tokenBudget?: MissionTokenBudget;
}

export interface MissionDecompositionPlan {
  /** 归一化后的子任务计划，保留输入顺序。 */
  readonly children: readonly MissionDecompositionChild[];
}

export type MissionDecompositionValidation =
  | { readonly ok: true; readonly plan: MissionDecompositionPlan }
  | { readonly ok: false; readonly issues: readonly MissionDecompositionIssue[] };

export type MissionDecompositionMaterialization =
  | { readonly ok: true; readonly parent: MissionView; readonly children: readonly MissionView[] }
  | { readonly ok: false; readonly issues: readonly MissionDecompositionIssue[] };

export interface ParentMissionCompletionDecision {
  readonly allowed: boolean;
  /** ok：全部子单收敛；children-incomplete：存在挡门子单（缺失 / 在办 / 回挂替代单未收）。 */
  readonly reason: 'ok' | 'children-incomplete';
  /**
   * 拒绝时为全部**挡门**子单 id：记录声明但 missions 数组中缺失的 missionId、
   * 在办（pending / running 等）子单、以及回挂替代单尚未收敛时被点名的**替代单 id**。
   * cancelled（无回挂）自 task_1797652285353_5 起视为已结算，**不再**出现在这里。
   * 允许时为空数组。
   */
  readonly incompleteChildIds: readonly string[];
  /**
   * 已结算但不是 done 的子单 id（@since task_1797652285353_5）：cancelled 且无
   * `supersededBy` 回挂的子单是合法终态（叫停 ≠ 还在办），不挡门也不与 done 混算，
   * 显式单列供读回审计（`aggregation.cancelled_child_ids`）。允许 / 拒绝都可能非空 ——
   * 结算只摘掉挡门资格，不改变其余子单的挡门结论。回挂子单按替代单收敛，不列入本表。
   */
  readonly cancelledChildIds: readonly string[];
}

/**
 * 回挂链走查的有界深度（@since task_1797652285353_5）：返修 R1→R2→R3 的链现实上极短，
 * 上限只防数据自环 / 错误标注导致的无界追链 —— 到顶仍未收敛按挡门处理（fail closed）。
 */
export const MAX_SUPERSEDED_CHAIN_DEPTH = 5;

/** 单个子单对父门收敛的裁决结果（判据单源，@since task_1797652285353_5）。 */
export type ParentChildMissionConvergence =
  | { readonly kind: 'converged' }
  /** 已结算但不是 done：cancelled 且无回挂，显式单列。 */
  | { readonly kind: 'cancelled'; readonly childId: string }
  /** 挡门：missing / 在办 / 回挂替代单未收敛（blockerId 可能是替代单 id）。 */
  | { readonly kind: 'blocked'; readonly blockerId: string };

/**
 * 单个子单对父聚合门的收敛裁决（判据单源；证据函数与收敛函数共用）。
 *
 * - `child` 缺失（记录声明但名册里找不到）：仍挡门 —— "看不见就放行"是聚合门红线，不动。
 * - `done`：完成，收敛。
 * - `cancelled`：
 *   - 无 `supersededBy`：cancelled 本身是合法终态（叫停 ≠ 还在办）⇒ 视为已结算，
 *     不挡门，由调用方显式单列；
 *   - 带 `supersededBy`（返修回挂，R2 模式）：沿回挂链向下走查（最多 MAX_SUPERSEDED_CHAIN_DEPTH
 *     跳，环与断链 fail closed）—— 链尾 done ⇒ 整条链收敛；链上任何一环（含链尾）不在办 /
 *     missing / 再无回挂 ⇒ 挡门并点名**最深的下一跳 id**（回挂不是橡皮图章）。
 * - 其余相位（pending / running / awaiting_review 等）：在办，挡门。
 */
export function convergeParentChildMissionPhase(
  childId: string,
  child: MissionView | undefined,
  resolveById: (missionId: string) => MissionView | undefined,
): ParentChildMissionConvergence {
  if (!child) return { kind: 'blocked', blockerId: childId };
  if (child.phase === 'done') return { kind: 'converged' };
  if (child.phase !== 'cancelled') return { kind: 'blocked', blockerId: childId };
  // 无回挂：cancelled 本身就是合法终态（叫停 ≠ 还在办）⇒ 已结算，显式单列不挡门。
  if (!child.supersededBy) return { kind: 'cancelled', childId };
  let cursor = child;
  let nextId: string | undefined = child.supersededBy;
  for (let depth = 0; depth < MAX_SUPERSEDED_CHAIN_DEPTH; depth += 1) {
    if (!nextId) {
      // 走到底都没见到 done：链是断的（或回挂标注悬空）⇒ 点名最深断点（fail closed）。
      return { kind: 'blocked', blockerId: cursor.id };
    }
    const successor = resolveById(nextId);
    if (!successor) return { kind: 'blocked', blockerId: nextId };
    if (successor.phase === 'done') return { kind: 'converged' };
    if (successor.phase === 'cancelled' && successor.supersededBy) {
      cursor = successor;
      nextId = successor.supersededBy;
      continue;
    }
    return { kind: 'blocked', blockerId: successor.id };
  }
  return { kind: 'blocked', blockerId: cursor.id };
}

/**
 * 校验一次动态拆解合同并返回归一化计划。
 *
 * 规则：
 * - 子任务数量必须在 `[MIN_DECOMPOSITION_CHILDREN, MAX_DECOMPOSITION_CHILDREN]`（2..6）。
 * - 每个子任务需要稳定唯一 key、非空 title、完整四段 brief；`unitIds` 允许为空（待指派草稿），
 *   缺省（undefined）按空列表归一 —— 「缺省 = 继承父任务单位」由调用方在对账后填入（core 侧）。
 * - `dependsOnKeys` 只能引用本次拆解内的其他 key，禁止自依赖、重复依赖、未知依赖与环。
 * - 所有非法输入一次性聚合成结构化 issues 返回，不悄悄丢弃。
 * - 归一化保留输入顺序；key/title/brief 段落 trim，unitIds 去重去空并截断到既有上限。
 */
export function validateMissionDecomposition(
  specs: readonly MissionDecompositionSpec[],
): MissionDecompositionValidation {
  const list = specs ?? [];
  const issues: MissionDecompositionIssue[] = [];
  if (list.length < MIN_DECOMPOSITION_CHILDREN || list.length > MAX_DECOMPOSITION_CHILDREN) {
    issues.push({
      code: 'children-count',
      key: null,
      detail: `${list.length} (allowed ${MIN_DECOMPOSITION_CHILDREN}..${MAX_DECOMPOSITION_CHILDREN})`,
    });
  }

  const seenKeys = new Set<string>();
  const children: MissionDecompositionChild[] = [];
  for (const [index, item] of list.entries()) {
    const raw = item ?? ({} as MissionDecompositionSpec);
    const key = (raw.key ?? '').trim();
    const title = (raw.title ?? '').trim();
    if (key.length === 0) {
      issues.push({ code: 'missing-key', key: null, detail: `index ${index}` });
    } else if (seenKeys.has(key)) {
      issues.push({ code: 'duplicate-key', key, detail: `index ${index}` });
    } else {
      seenKeys.add(key);
    }
    if (title.length === 0) {
      issues.push({ code: 'missing-title', key: key.length > 0 ? key : null, detail: `index ${index}` });
    }
    const brief = normalizeBrief(raw.brief) ?? {};
    const missingSegments = MISSION_BRIEF_FIELDS.filter((field) => !brief[field]);
    if (missingSegments.length > 0) {
      issues.push({
        code: 'missing-brief',
        key: key.length > 0 ? key : null,
        detail: missingSegments.join(','),
      });
    }
    children.push({
      key,
      title,
      unitIds: normalizeUnitIds(raw.unitIds ?? []),
      brief,
      dependsOnKeys: (raw.dependsOnKeys ?? []).map((dep) => (dep ?? '').trim()),
      ...(raw.priority ? { priority: raw.priority } : {}),
      ...(raw.instanceId !== undefined && raw.instanceId !== null
        ? { instanceId: raw.instanceId }
        : {}),
      ...(raw.tokenEstimate ? { tokenEstimate: raw.tokenEstimate } : {}),
      ...(raw.tokenBudget ? { tokenBudget: raw.tokenBudget } : {}),
    });
  }

  for (const child of children) {
    const seenDeps = new Set<string>();
    for (const dep of child.dependsOnKeys) {
      if (dep === child.key) {
        issues.push({ code: 'self-dependency', key: child.key, detail: dep });
      } else if (!seenKeys.has(dep)) {
        issues.push({ code: 'unknown-dependency', key: child.key, detail: dep });
      } else if (seenDeps.has(dep)) {
        issues.push({ code: 'duplicate-dependency', key: child.key, detail: dep });
      }
      seenDeps.add(dep);
    }
  }
  issues.push(...collectCircularDependencyIssues(children));

  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, plan: { children } };
}

/**
 * 在客户端 key 的 DAG 上检测环（自依赖已在上面单独上报，这里跳过自环避免重复报）。
 * 返回的 issue 按输入顺序排列，每个位于环上的 key 一条，detail 为该 key 所在的环路。
 */
function collectCircularDependencyIssues(
  children: readonly MissionDecompositionChild[],
): MissionDecompositionIssue[] {
  const keySet = new Set(children.map((child) => child.key));
  const edges = new Map<string, string[]>();
  for (const child of children) {
    edges.set(
      child.key,
      [...new Set(child.dependsOnKeys.filter((dep) => dep !== child.key && keySet.has(dep)))],
    );
  }
  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;
  const colors = new Map<string, number>();
  const stack: string[] = [];
  const cyclePaths = new Map<string, string>();
  const visit = (node: string): void => {
    colors.set(node, GRAY);
    stack.push(node);
    for (const dep of edges.get(node) ?? []) {
      const color = colors.get(dep) ?? WHITE;
      if (color === GRAY) {
        const from = stack.indexOf(dep);
        const path = [...stack.slice(from), dep].join(' -> ');
        for (const member of stack.slice(from)) {
          if (!cyclePaths.has(member)) cyclePaths.set(member, path);
        }
      } else if (color === WHITE) {
        visit(dep);
      }
    }
    stack.pop();
    colors.set(node, BLACK);
  };
  for (const child of children) {
    if ((colors.get(child.key) ?? WHITE) === WHITE) visit(child.key);
  }
  const reported = new Set<string>();
  const out: MissionDecompositionIssue[] = [];
  for (const child of children) {
    const path = cyclePaths.get(child.key);
    if (path === undefined || reported.has(child.key)) continue;
    reported.add(child.key);
    out.push({ code: 'circular-dependency', key: child.key, detail: path });
  }
  return out;
}

/**
 * 物化纯函数：给定父任务、合法计划、每个 key 对应的新 mission id 与同一时间戳，
 * 返回"更新后的父任务 + 新子 MissionView 列表"，不改任何传入对象。
 *
 * - 子任务经既有 `createMission` 构造：带 `parentId`，缺省继承父任务 instanceId/priority，
 *   同一 `createdAt`；`dependsOnKeys` 映射成真实 `dependsOn` mission id。
 * - 父任务带上可审计 `decomposition` 记录（拆解时间戳 + 按输入顺序的 key/missionId 映射）。
 * - 结构化拒绝：终态父任务、重复拆解、非法计划、id 映射缺失/多余/重复/含父 id——
 *   任一命中都不产出半棵树。父任务不存在由上层负责。
 */
export function materializeMissionDecomposition(input: {
  readonly parent: MissionView;
  readonly plan: MissionDecompositionPlan;
  readonly missionIds: Readonly<Record<string, string>>;
  readonly at: number;
}): MissionDecompositionMaterialization {
  const issues: MissionDecompositionIssue[] = [];
  if (isTerminalPhase(input.parent.phase)) {
    issues.push({ code: 'parent-terminal', key: null, detail: input.parent.phase });
  }
  if (input.parent.decomposition) {
    issues.push({ code: 'parent-already-decomposed', key: null, detail: input.parent.id });
  }

  const planValidation = validateMissionDecomposition(input.plan?.children ?? []);
  if (!planValidation.ok) return { ok: false, issues: [...issues, ...planValidation.issues] };
  const planChildren = planValidation.plan.children;

  const missionIds = input.missionIds ?? {};
  const keySet = new Set(planChildren.map((child) => child.key));
  const uniqueKeys = [...keySet];
  const idOf = (key: string): string => {
    const raw = missionIds[key];
    return typeof raw === 'string' ? raw.trim() : '';
  };

  for (const key of uniqueKeys) {
    if (idOf(key).length === 0) {
      issues.push({ code: 'missing-mission-id', key, detail: key });
    }
  }
  for (const mappingKey of Object.keys(missionIds)) {
    if (!keySet.has(mappingKey)) {
      issues.push({ code: 'unknown-mission-id-key', key: mappingKey });
    }
  }
  const idOwners = new Map<string, string[]>();
  for (const key of uniqueKeys) {
    const id = idOf(key);
    if (id.length === 0) continue;
    if (id === input.parent.id) {
      issues.push({ code: 'parent-id-in-mapping', key, detail: id });
    }
    const owners = idOwners.get(id);
    if (owners) owners.push(key);
    else idOwners.set(id, [key]);
  }
  for (const [id, owners] of idOwners) {
    if (owners.length > 1) {
      issues.push({ code: 'duplicate-mission-id', key: owners[0], detail: `${id} <- ${owners.join(', ')}` });
    }
  }
  if (issues.length > 0) return { ok: false, issues };

  const children = planChildren.map((child) =>
    createMission({
      id: idOf(child.key),
      title: child.title,
      unitIds: child.unitIds,
      createdAt: input.at,
      brief: child.brief,
      dependsOn: child.dependsOnKeys.map(idOf),
      priority: child.priority ?? input.parent.priority,
      instanceId: child.instanceId ?? input.parent.instanceId,
      parentId: input.parent.id,
      ...(child.tokenEstimate ? { tokenEstimate: child.tokenEstimate } : {}),
      ...(child.tokenBudget ? { tokenBudget: child.tokenBudget } : {}),
    }),
  );
  const record: MissionDecompositionRecord = {
    at: input.at,
    children: planChildren.map((child) => ({ key: child.key, missionId: idOf(child.key) })),
  };
  return { ok: true, parent: { ...input.parent, decomposition: record }, children };
}

/**
 * 父任务聚合验收门。
 *
 * - 带可审计 `decomposition` 记录的父任务（本包物化产物）：**记录权威**判定——按
 *   记录中的 `missionId` 全局查找子任务，跨副本（`instanceId` 不同于父任务）的
 *   合法子任务同样计入；记录声明的子任务缺失一律拒绝，缺失的 missionId 也列入
 *   `incompleteChildIds`，不"看不见就放行"。`parentId` 指向父任务但不在记录中的
 *   其他 mission 不影响物化父门。
 * - 无分解记录的 legacy 父任务保持既有口径：与父任务同 instance（缺省按
 *   `DEFAULT_INSTANCE_ID` 归一）且 `parentId === 父 id` 的 mission 视为子任务；
 *   其余忽略。
 * - 无子任务的既有 mission 保持可完成，行为不变。
 * - 存在子任务时按 {@link convergeParentChildMissionPhase} 逐个收敛：done 与
 *   cancelled（无回挂）都算已结算；cancelled 带回挂时按替代单相位收敛；missing 与
 *   在办子单仍挡门（fail closed 不变）。`cancelled` 的旧口径（"不算完成"）自
 *   task_1797652285353_5 起废止 —— 叫停 ≠ 还在办，已叫停的子单不再卡死父门。
 * - 拒绝时返回全部挡门子单 id（回挂场景点名替代单 id），同时把结算但非 done 的
 *   cancelled 子单显式单列进 `cancelledChildIds` 供读回审计；不改任何 phase。
 */
export function evaluateParentMissionCompletion(
  parent: MissionView,
  missions: readonly MissionView[],
): ParentMissionCompletionDecision {
  const missionById = new Map(missions.map((mission) => [mission.id, mission]));
  const resolveById = (missionId: string) => missionById.get(missionId);
  const recordChildren = parent.decomposition?.children;
  // 保序去重（@since task_1797652285353_5）：回挂链点名的替代单可能同时也是 legacy 口径
  // 下的一个子单条目（同一 id 两个来源），点名一次就够 —— 审计读回不重复计账。
  const seenIncomplete = new Set<string>();
  const incompleteChildIds: string[] = [];
  const seenCancelled = new Set<string>();
  const cancelledChildIds: string[] = [];
  const absorb = (childId: string, child: MissionView | undefined): void => {
    const outcome = convergeParentChildMissionPhase(childId, child, resolveById);
    if (outcome.kind === 'converged') return;
    if (outcome.kind === 'cancelled') {
      if (seenCancelled.has(outcome.childId)) return;
      seenCancelled.add(outcome.childId);
      cancelledChildIds.push(outcome.childId);
      return;
    }
    if (seenIncomplete.has(outcome.blockerId)) return;
    seenIncomplete.add(outcome.blockerId);
    incompleteChildIds.push(outcome.blockerId);
  };
  if (recordChildren && recordChildren.length > 0) {
    for (const child of recordChildren) absorb(child.missionId, missionById.get(child.missionId));
  } else {
    const parentScope = scopeOf(parent.instanceId);
    for (const mission of missions) {
      if (mission.parentId !== parent.id || scopeOf(mission.instanceId) !== parentScope) continue;
      absorb(mission.id, mission);
    }
  }
  return incompleteChildIds.length > 0
    ? { allowed: false, reason: 'children-incomplete', incompleteChildIds, cancelledChildIds }
    : { allowed: true, reason: 'ok', incompleteChildIds: [], cancelledChildIds };
}
