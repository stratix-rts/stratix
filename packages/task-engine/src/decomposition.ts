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
  /** ok：无子任务或全部子任务 done；children-incomplete：存在未 done 的子任务。 */
  readonly reason: 'ok' | 'children-incomplete';
  /**
   * 拒绝时为全部未完成子任务 id（cancelled 不算完成）；带 decomposition
   * 记录的父任务还包括记录声明但 missions 数组中缺失的 missionId。允许时为空数组。
   */
  readonly incompleteChildIds: readonly string[];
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
 *   合法子任务同样计入；记录声明的子任务缺失或 `phase !== 'done'`（含 cancelled）
 *   一律拒绝，缺失的 missionId 也列入 `incompleteChildIds`，不"看不见就放行"。
 *   `parentId` 指向父任务但不在记录中的其他 mission 不影响物化父门。
 * - 无分解记录的 legacy 父任务保持既有口径：与父任务同 instance（缺省按
 *   `DEFAULT_INSTANCE_ID` 归一）且 `parentId === 父 id` 的 mission 视为子任务；
 *   其余忽略。
 * - 无子任务的既有 mission 保持可完成，行为不变。
 * - 存在子任务时必须全部 `phase === 'done'` 才允许聚合验收；`cancelled` 不算完成。
 * - 拒绝时返回全部未完成子任务 id，供上层形成 `children-incomplete` 证据；不改任何 phase。
 */
export function evaluateParentMissionCompletion(
  parent: MissionView,
  missions: readonly MissionView[],
): ParentMissionCompletionDecision {
  const recordChildren = parent.decomposition?.children;
  if (recordChildren && recordChildren.length > 0) {
    const missionById = new Map(missions.map((mission) => [mission.id, mission]));
    const incompleteChildIds = recordChildren
      .filter((child) => missionById.get(child.missionId)?.phase !== 'done')
      .map((child) => child.missionId);
    return incompleteChildIds.length > 0
      ? { allowed: false, reason: 'children-incomplete', incompleteChildIds }
      : { allowed: true, reason: 'ok', incompleteChildIds: [] };
  }
  const parentScope = scopeOf(parent.instanceId);
  const incompleteChildIds = missions
    .filter((mission) => mission.parentId === parent.id && scopeOf(mission.instanceId) === parentScope)
    .filter((mission) => mission.phase !== 'done')
    .map((mission) => mission.id);
  return incompleteChildIds.length > 0
    ? { allowed: false, reason: 'children-incomplete', incompleteChildIds }
    : { allowed: true, reason: 'ok', incompleteChildIds: [] };
}
