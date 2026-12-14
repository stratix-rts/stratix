import {
  DEFAULT_INSTANCE_ID,
  MAX_MISSION_CHECKPOINTS,
  MAX_MISSION_DEPENDENCIES,
  MAX_MISSION_LABELS,
  MAX_SELECTION_SIZE,
  type ConfirmDecision,
  type MissionBrief,
  type MissionPhase,
  type MissionPriority,
  type MissionTokenBudget,
  type MissionTokenEstimate,
  type MissionView,
  type ProjectInstanceId,
} from './types';
import { WORKSPACE_UNAVAILABLE_FAILURE_CODE, ZERO_CHANGE_FAILURE_CODE } from './result';

export type MissionErrorCode = 'illegal-transition';

export interface MissionTransition {
  readonly next: MissionView;
  readonly changed: boolean;
  readonly error?: MissionErrorCode;
}

export type MissionAction =
  | { type: 'assign'; unitIds: readonly string[] }
  | { type: 'decide'; decision: ConfirmDecision }
  | { type: 'retry-automatic'; limit: number }
  | { type: 'retry-limit'; limit: number }
  | { type: 'release-manual-review' }
  | { type: 'start' }
  /**
   * `settle` —— running → awaiting_review（@since task_1797009318241_10）。
   * why 单独一个动作：任务完成回报**不等于**关单 —— 父会话还要复核（合并 / 发版验证）。
   * 真机证据（**旧口径下的观测**）：2026-12-07 观测到「角色任务 completed 的同一拍编组任务就 done」，
   * 复核与发版都发生在 done 之后 ⇒ 板上 done 不代表已落地 ⇒ 拆成 settle / complete 两拍。
   */
  | { type: 'settle' }
  /**
   * `reopen` —— awaiting_review → running（@since task_1797009318241_10）。
   * why：返修回路。同一条编组任务继续派返修任务时拉回 running，**不取消不重建**
   * （取消会留墓碑、重建会断掉检查点与子任务链）。
   */
  | { type: 'reopen' }
  | { type: 'complete' }
  | { type: 'cancel' };

/** 终态只有 done / cancelled —— `awaiting_review` 是**在办**相位（等父会话复核，不是 worker 的活在制）。 */
const TERMINAL_PHASES: readonly MissionPhase[] = ['done', 'cancelled'];
const COMPLETED_STATUSES: readonly string[] = ['completed', 'success', 'finalized', 'done'];

export function isTerminalPhase(phase: MissionPhase): boolean {
  return TERMINAL_PHASES.includes(phase);
}

export function isDependencyStatusSatisfied(status: string): boolean {
  return COMPLETED_STATUSES.includes(status) || status === 'cancelled';
}

export function canRemoveMission(mission: MissionView): boolean {
  return mission.phase === 'draft' || mission.phase === 'pending';
}

export function isActivePhase(phase: MissionPhase): boolean {
  return !isTerminalPhase(phase);
}

export function normalizeUnitIds(unitIds: readonly string[]): string[] {
  return Array.from(new Set(unitIds.filter((id) => id.length > 0))).slice(0, MAX_SELECTION_SIZE);
}

function sameMembers(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(b);
  return a.every((id) => set.has(id));
}

function reject(current: MissionView): MissionTransition {
  return { next: current, changed: false, error: 'illegal-transition' };
}

function move(
  current: MissionView,
  phase: MissionPhase,
  patch: Partial<MissionView> = {},
): MissionTransition {
  return { next: { ...current, ...patch, phase }, changed: true };
}

export const MISSION_BRIEF_FIELDS = ['requirements', 'acceptance', 'deliverables', 'constraints'] as const;

/**
 * 任务失败 → 编组任务的**处置**（@since task_1797096446632_29）。
 *
 * - `abort` —— **既有口径**（逐字不变）：任务 failed ⇒ 编组任务 cancelled（中止语义）。
 *   判据 = 失败分类码不在 hold 名单里；worker 干砸了（含交付门不过、CLI 报错、超时…）都走这条。
 * - `hold` —— **可重派失败**：任务如实落 failed，但**不**把编组任务打成 cancelled ——
 *   编组任务留在原相位（可重派 / 等上层重试）。工作区建不出来不是 worker 干砸了；
 *   零改动交付则没有可复核的交付物，两者都不能推动编组收尾。连带 cancel 还会把同编组下**已完成待复核**的
 *   任务一并打死（真机事故 2026-12-12 22:5x：任务因 `git worktree add -b` 失败即落 failed，
 *   编组任务 mission_1797084794236_11 被连带打成 cancelled，而它下面的 R5 任务已完成待复核）。
 *
 * why 分类码由 result.ts 的前缀表给出（人话前缀 → 机器码）：本函数**只读分类码**，
 * 不自己认人话、不自己判前缀 —— 判据只有一份（`taskFailureCode`）。
 *
 * why 相位词表不变：`hold` 不是新相位 —— 编组任务**不动**（留在原相位），只是**不**触发
 * 那条 failed → cancelled 的转移。检查点 / 审计由上层写（写明「基础设施相位失败，不连带 cancel」）。
 */
export type MissionTaskFailureDisposition = 'abort' | 'hold';

/**
 * 触发 `hold` 的失败分类码名单。
 *
 * why 是名单不是单条 if：可重派失败不止工作区基础设施故障，挂单零改动也没有交付物可复核；
 * 名单是它们的唯一登记处 —— 判据仍然只有 `taskFailureCode` 一份。
 */
const HOLD_ON_TASK_FAILURE_CODES: ReadonlySet<string> = new Set([
  WORKSPACE_UNAVAILABLE_FAILURE_CODE,
  // 挂单任务没有交付物：任务 failed，但编组留在原相位等重派，不得收尾。
  ZERO_CHANGE_FAILURE_CODE,
]);

/**
 * 编组任务对一次任务失败的处置（@since task_1797096446632_29）。
 *
 * @param failureCode 失败分类码（`taskFailureCode(...)` 的结果）；null / 未知码 ⇒ `abort`（既有口径）。
 */
export function missionDispositionForTaskFailure(
  failureCode: string | null
): MissionTaskFailureDisposition {
  if (failureCode === null) return 'abort';
  return HOLD_ON_TASK_FAILURE_CODES.has(failureCode) ? 'hold' : 'abort';
}

/**
 * pending 编组任务的**角色任务挂载闸**（mission_1796755167290_8，治理口径 B）。
 *
 * why 挂不上去：相位机没有 pending ← 任务终态回报 的迁移边 ——
 *   未确认（pending）的编组任务被挂了带 mission_id 的角色任务后，该任务跑完 completed，
 *   回报无处可落（`settle` 只认 running）⇒ 板上永远停在 pending
 *   （真机事故 2026-12-09 02:38，专用实例 master 1363a9c3：mission_1796739446230_10 未 confirm
 *   就被挂了收尾任务 task_1796754678899_10；任务 completed 后 phase 仍 pending）。
 *   治理口径按 docs/MISSION-GOVERNANCE.md §「两条路径」判 B：口径 A 要给 `applyMissionAction`
 *   新增 pending → done / pending → awaiting_review 的迁移边（契约禁止）⇒ B（校验前移、零副作用拒收）。
 *
 * why 判 pending 而不判「非 running」：确认即开工（confirm accept ⇒ running），
 *   awaiting_review 上的挂载是**返修回路**（reopen，MCP 工具说明与治理文档都认它）——
 *   那条合法路径不能被这道闸误伤；draft 同理可挂（`stratix_mission_assign` 先给名单再挂单）。
 *   所以这道闸**只**拦 pending —— 其余相位照旧。
 *
 * 纯函数：只读相位词表，不写状态；写入面（闸门的接线）在 stratix-gateway 的 stratix_task_assign。
 */
export function missionBlocksTaskMount(phase: MissionPhase): boolean {
  return phase === 'pending';
}

export function normalizeBrief(brief: MissionBrief | undefined): MissionBrief | undefined {
  if (!brief) return undefined;
  const next: { -readonly [K in keyof MissionBrief]?: string } = {};
  for (const field of MISSION_BRIEF_FIELDS) {
    const raw = brief[field];
    if (raw === undefined) continue;
    const value = raw.trim();
    if (value.length > 0) next[field] = value;
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

export function normalizeDependsOn(
  dependsOn: readonly string[] | undefined,
  selfId: string,
): string[] | undefined {
  if (!dependsOn || dependsOn.length === 0) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of dependsOn) {
    if (id.length === 0 || id === selfId || seen.has(id)) continue;
    if (out.length >= MAX_MISSION_DEPENDENCIES) break;
    seen.add(id);
    out.push(id);
  }
  return out.length > 0 ? out : undefined;
}

export function createMission(input: {
  readonly id: string;
  readonly title: string;
  readonly unitIds: readonly string[];
  readonly createdAt: number;
  readonly brief?: MissionBrief;
  readonly dependsOn?: readonly string[];
  readonly priority?: MissionPriority;
  readonly labels?: readonly string[];
  readonly instanceId?: ProjectInstanceId | null;
  readonly parentId?: string | null;
  readonly tokenEstimate?: MissionTokenEstimate;
  readonly tokenBudget?: MissionTokenBudget;
}): MissionView {
  const unitIds = normalizeUnitIds(input.unitIds);
  const brief = normalizeBrief(input.brief);
  const dependsOn = normalizeDependsOn(input.dependsOn, input.id);
  const labels = normalizeLabels(input.labels);
  return {
    id: input.id,
    title: input.title,
    unitIds,
    createdAt: input.createdAt,
    phase: unitIds.length > 0 ? 'pending' : 'draft',
    ...(input.priority ? { priority: input.priority } : {}),
    ...(labels ? { labels } : {}),
    ...(brief ? { brief } : {}),
    ...(dependsOn ? { dependsOn } : {}),
    ...(input.instanceId !== undefined && input.instanceId !== null
      ? { instanceId: input.instanceId }
      : {}),
    ...(input.parentId !== undefined && input.parentId !== null
      ? { parentId: input.parentId }
      : {}),
    ...(input.tokenEstimate ? { tokenEstimate: input.tokenEstimate } : {}),
    ...(input.tokenBudget ? { tokenBudget: input.tokenBudget } : {}),
  };
}

/**
 * 任务级标签的归一（@since mission_1797126419047_14 R2）。
 *
 * why **不 trim 标签本体**：词表那一侧（core/labels 的 validateLabels）把「带空白的标签」
 *   判成**不在词表里**（形式不合法），悄悄 trim 会把拼错的标签洗成另一个标签 ——
 *   与 stratix_label_define / stratix_worker_profile_set 同一口径（labels 原样读入）。
 * 这里只做三件不改变语义的事：丢空串、去重、截断到上限（上限有界：标签随任务进状态广播）。
 */
export function normalizeLabels(labels: readonly string[] | undefined): string[] | undefined {
  if (!labels || labels.length === 0) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const label of labels) {
    if (label.trim().length === 0) continue;
    if (seen.has(label)) continue;
    if (out.length >= MAX_MISSION_LABELS) break;
    seen.add(label);
    out.push(label);
  }
  return out.length > 0 ? out : undefined;
}

/** 编组任务的元数据补丁（只碰两个**非相位**字段：priority / labels）。 */
export interface MissionMetadataPatch {
  readonly priority?: MissionPriority;
  readonly labels?: readonly string[];
}

/** 标签清单逐字比对（顺序也算 —— 标签是有序清单，不是集合）。 */
function sameLabelList(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (a.length !== b.length) return false;
  return a.every((label, index) => label === b[index]);
}

/**
 * 改编组任务的**非相位字段**（@since mission_1797126419047_14 R2）—— priority / labels。
 *
 * why 与相位机分开：相位迁移由 applyMissionAction 裁决（唯一出处），这里**只**改两个
 *   不参与相位判定的字段 —— 不新增相位、不改任何迁移规则（交付口径：只碰 priority / labels）。
 * 终态（done / cancelled）不改写：与 renameMission 同一纪律 —— 终态历史不重写。
 *
 * @param patch.labels 给空数组 = 清空标签；不给 = 保持原样。
 */
export function applyMissionMetadata<
  T extends {
    readonly phase: MissionPhase;
    readonly priority?: MissionPriority;
    readonly labels?: readonly string[];
  },
>(
  current: T,
  patch: MissionMetadataPatch,
): { readonly next: T; readonly changed: boolean; readonly error?: MissionErrorCode } {
  if (isTerminalPhase(current.phase)) return { next: current, changed: false, error: 'illegal-transition' };
  const priority = patch.priority ?? current.priority;
  const nextLabels =
    patch.labels === undefined
      ? current.labels === undefined
        ? undefined
        : [...current.labels]
      : [...(normalizeLabels(patch.labels) ?? [])];
  const changed = priority !== current.priority || !sameLabelList(nextLabels, current.labels);
  if (!changed) return { next: current, changed: false };
  return {
    next: {
      ...current,
      ...(priority !== undefined ? { priority } : {}),
      ...(nextLabels !== undefined ? { labels: nextLabels } : {}),
    },
    changed: true,
  };
}

export function applyMissionAction(current: MissionView, action: MissionAction): MissionTransition {
  if (isTerminalPhase(current.phase)) return reject(current);

  switch (action.type) {
    case 'assign': {
      if (current.phase !== 'draft' && current.phase !== 'pending') return reject(current);
      const unitIds = normalizeUnitIds(action.unitIds);
      const phase: MissionPhase = unitIds.length > 0 ? 'pending' : 'draft';
      if (sameMembers(current.unitIds, unitIds) && current.phase === phase) {
        return { next: current, changed: false };
      }
      return move(current, phase, { unitIds });
    }
    case 'decide': {
      if (current.phase !== 'pending') return reject(current);
      return action.decision === 'accept'
        ? move(current, 'confirmed')
        : move(current, 'cancelled');
    }
    case 'start': {
      if (current.phase !== 'confirmed') return reject(current);
      return move(current, 'running');
    }
    case 'retry-automatic': {
      if (current.phase !== 'awaiting_review' || current.manualReviewReason) return reject(current);
      return move(current, 'running', {
        automaticReassignCount: (current.automaticReassignCount ?? 0) + 1,
        automaticReassignLimit: action.limit,
      });
    }
    case 'retry-limit': {
      if (current.phase !== 'awaiting_review') return reject(current);
      return move(current, 'awaiting_review', {
        automaticReassignLimit: action.limit,
        manualReviewReason: 'automatic-reassign-limit',
      });
    }
    case 'release-manual-review': {
      if (current.phase !== 'awaiting_review'
        || current.manualReviewReason !== 'automatic-reassign-limit') return reject(current);
      return move(current, 'running', { manualReviewReason: undefined });
    }
    // running → awaiting_review（@since task_1797009318241_10）：任务完成回报只到「待复核」，
    // 关单留给父会话显式做（complete）。running 上直接 complete 是非法迁移 —— 空收尾关单的闸门。
    case 'settle': {
      if (current.phase !== 'running') return reject(current);
      return move(current, 'awaiting_review');
    }
    // awaiting_review → running（@since task_1797009318241_10）：返修回路 —— 继续派返修任务。
    case 'reopen': {
      if (current.phase !== 'awaiting_review') return reject(current);
      return move(current, 'running');
    }
    case 'complete': {
      // 只认 awaiting_review（@since task_1797009318241_10）：done 只认**复核后的显式关闭**。
      if (current.phase !== 'awaiting_review') return reject(current);
      return move(current, 'done');
    }
    case 'cancel': {
      return move(current, 'cancelled');
    }
  }
}

export function appendMissionCheckpoint(
  current: MissionView,
  note: string,
  at: number,
): MissionTransition {
  if (isTerminalPhase(current.phase)) return reject(current);
  const checkpoints = [...(current.checkpoints ?? []), { at, note }];
  const trimmed = checkpoints.length > MAX_MISSION_CHECKPOINTS
    ? checkpoints.slice(checkpoints.length - MAX_MISSION_CHECKPOINTS)
    : checkpoints;
  return { next: { ...current, checkpoints: trimmed }, changed: true };
}

export function renameMission(current: MissionView, title: string): MissionTransition {
  if (isTerminalPhase(current.phase)) return reject(current);
  const next = title.trim();
  if (next.length === 0) return reject(current);
  if (next === current.title) return { next: current, changed: false };
  return { next: { ...current, title: next }, changed: true };
}

export function isMissionUnlocked(
  mission: MissionView,
  allMissions: readonly MissionView[],
  options?: MissionGateDependencyOptions,
): boolean {
  return findMissingDependencies(mission, allMissions, options).length === 0;
}

/**
 * 门依赖（需求门）的判定信息 —— **可选参数**，缺省 = 现有行为一字不变。
 *
 * why 需要它：需求门（requirement-clarify 需求澄清 / requirement-match 需求对照）挂在**编组任务**上，
 *   门没过（门那条 cancelled / 没收尾）时下游**不许**自动解锁。但「哪些依赖是门」只有需求门账本
 *   （requirement-gates.jsonl）知道 —— 引擎不认识账本、也不该认识 ⇒ 由调用方把门依赖的 id 与种类
 *   喂进来，引擎只管按门判据判满足与否（**不给编组任务加第二份门状态字段**）。
 *
 * why 门判据只认 'done'：普通依赖「cancelled 算满足」（撤了就不挡路），门依赖不一样 ——
 *   门被取消 = 门没过（真机证据 2026-12-08：G0 需求门编组任务被 core 打成 cancelled 后，
 *   依赖它的实施子任务立刻可确认，G0 形同虚设）。所以门依赖 cancelled / awaiting_review /
 *   running / pending 一律不满足，只有显式关单的 'done' 才算门通过。
 */
export interface MissionGateDependencyOptions {
  /** 门依赖的编组任务 id 集合：这些依赖只有 phase='done' 才算满足。 */
  readonly gateDependencyIds?: ReadonlySet<string>;
  /** 门依赖的种类（requirement-clarify / requirement-match）—— 只作机器可读原因用。 */
  readonly gateKinds?: ReadonlyMap<string, string>;
}

/** 门依赖未满足时的机器可读原因（写在依赖明细的 reason 上）。 */
export const GATE_DEPENDENCY_NOT_PASSED = 'gate-not-passed';

export interface MissionDependencyStatus {
  readonly id: string;
  readonly shortId: string;
  readonly title: string | null;
  readonly phase: MissionPhase | null;
  readonly satisfied: boolean;
  /**
   * 未满足的机器可读原因。
   * 门依赖没通过 = 'gate-not-passed'（见 GATE_DEPENDENCY_NOT_PASSED）；
   * 普通依赖**不出现**这个键（它的语义没变，不给它安一个新原因）。
   */
  readonly reason?: string;
  /** 门依赖的种类（门依赖才有这个键；普通依赖不出现）。 */
  readonly gateKind?: string;
}

export function scopeOf(instanceId?: ProjectInstanceId | null): ProjectInstanceId {
  return instanceId ?? DEFAULT_INSTANCE_ID;
}

function filterInstanceScope<T extends { readonly instanceId?: ProjectInstanceId | null }>(
  items: readonly T[],
  instanceId?: ProjectInstanceId | null,
): T[] {
  const scope = scopeOf(instanceId);
  return items.filter((item) => scopeOf(item.instanceId) === scope);
}

/**
 * 门依赖的满足判据：**只有 'done' 才算门通过**。
 *
 * why 门判据与普通依赖不同：普通依赖「cancelled 算满足」（前置撤了就不挡路），
 *   门依赖撤了 / 失败了 = **门没过**（真机证据 2026-12-08 10:41，master 5e8fe523：
 *   G0 需求门编组任务被 core 打成 cancelled 后，依赖它的实施子任务立刻可确认）。
 *   门那条编组任务没有 'failed' 相位（任务 failed ⇒ 编组任务 cancelled），
 *   所以「失败来源」与「直接取消来源」在判定层都到达 phase='cancelled' —— 判据只有一条。
 * why 找不到门任务也不算过：门那条被撤下 / 删了 ≠ 门过了，账本里的门还在，只是没人收尾。
 */
export function isGateDependencySatisfied(phase: MissionPhase | null): boolean {
  return phase === 'done';
}

export function resolveMissionDependencies(
  mission: MissionView,
  allMissions: readonly MissionView[],
  options?: MissionGateDependencyOptions,
): MissionDependencyStatus[] {
  const dependsOn = mission.dependsOn ?? [];
  if (dependsOn.length === 0) return [];
  const byId = new Map(
    filterInstanceScope(allMissions, scopeOf(mission.instanceId)).map((item) => [item.id, item]),
  );
  const gateIds = options?.gateDependencyIds;
  const gateKinds = options?.gateKinds;
  return dependsOn.map((depId) => {
    const dep = byId.get(depId);
    const isGate = gateIds?.has(depId) === true;
    const satisfied = depId === mission.id
      ? false
      : isGate
        ? isGateDependencySatisfied(dep?.phase ?? null)
        : dep
          ? isDependencyStatusSatisfied(dep.phase)
          : true;
    const gateKind = isGate ? gateKinds?.get(depId) : undefined;
    return {
      id: depId,
      shortId: shortMissionId(depId),
      title: dep?.title ?? null,
      phase: dep?.phase ?? null,
      satisfied,
      // 普通依赖的形状逐字不变（不给它安新原因、不给它加门字段）。
      ...(isGate && gateKind !== undefined ? { gateKind } : {}),
      ...(isGate && !satisfied ? { reason: GATE_DEPENDENCY_NOT_PASSED } : {}),
    };
  });
}

export function findMissingDependencies(
  mission: MissionView,
  allMissions: readonly MissionView[],
  options?: MissionGateDependencyOptions,
): string[] {
  return resolveMissionDependencies(mission, allMissions, options)
    .filter((dep) => !dep.satisfied)
    .map((dep) => dep.id);
}

export function shortMissionId(id: string): string {
  const trimmed = id.trim();
  const parts = trimmed.split('_');
  if (parts.length < 2) return trimmed;
  const head = parts[0];
  const tail = parts[parts.length - 1];
  if (!head || !tail) return trimmed;
  return `${head}_${tail}`;
}

export function collectNewlyUnlocked(
  before: readonly MissionView[],
  after: readonly MissionView[],
  finishedId: string,
  options?: MissionGateDependencyOptions,
): MissionView[] {
  const beforeById = new Map(before.map((mission) => [mission.id, mission]));
  const unlocked: MissionView[] = [];
  for (const mission of after) {
    if (mission.id === finishedId) continue;
    if (!(mission.dependsOn ?? []).includes(finishedId)) continue;
    const previous = beforeById.get(mission.id);
    const wasUnlocked = previous ? isMissionUnlocked(previous, before, options) : false;
    if (wasUnlocked) continue;
    if (isMissionUnlocked(mission, after, options)) unlocked.push(mission);
  }
  return unlocked;
}

export function dropSettledMissions(
  missions: readonly MissionView[],
  keep: number,
): MissionView[] {
  const drop = new Set<number>();
  let remaining = missions.length;
  for (let i = 0; i < missions.length && remaining > keep; i += 1) {
    if (isTerminalPhase(missions[i].phase)) {
      drop.add(i);
      remaining -= 1;
    }
  }
  return drop.size === 0 ? missions.slice() : missions.filter((_, i) => !drop.has(i));
}
