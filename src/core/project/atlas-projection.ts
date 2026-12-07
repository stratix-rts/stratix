/**
 * Atlas 的实例级只读摘要投影（task_170）。
 *
 * 每个输入只包含一个 Instance 的实体，每个输出也只描述这个 Instance；这里不接受、
 * 更不返回一份跨实例合并的 WorldState。调用方可以用这些摘要并排渲染全局地图，
 * 但执行上下文与 activeInstanceId 仍由原有 project.enter / project.exit 独占。
 */

import type {
  CharacterTask,
  ProjectInstanceId,
  ProjectInstanceView,
  SessionRecord,
  UnitView,
} from '../types';

import { countActiveTasks, countQueuedTasks, instanceDisplayName } from './instance-display';

/** 「最近活动」窗口：有未终结任务，或窗口内有任务/会话活动，即为活跃。 */
export const ATLAS_ACTIVITY_WINDOW_MS = 10 * 60 * 1000;

export type AtlasUnitStatus = 'idle' | 'executing' | 'failed' | 'completed' | 'offline';
export type AtlasUnitStatusColor = 'gray' | 'green' | 'red' | 'blue' | 'dark';

export interface AtlasUnitSummary {
  readonly id: string;
  readonly name: string;
  readonly status: AtlasUnitStatus;
  readonly statusColor: AtlasUnitStatusColor;
  /**
   * 该单位**自己**的排队（待办）任务数（@since task_223 / S3）。
   * 来源：{@link summarizeAtlasUnits} 入参 `tasks`（CharacterTask 表）里
   *   `task.characterId === unit.characterId` 且 `status === 'queued'` 的条数；
   *   别的角色的任务一条也不算到它头上。单位没有 characterId（未归属）⇒ **0** ——
   *   未归属单位不认领任何任务，这是「确实为零」，不是未知。
   */
  readonly queuedTaskCount: number;
}

export interface AtlasAnomalyFlags {
  readonly directoryMissing: boolean;
  readonly serviceError: boolean;
  readonly pendingApproval: boolean;
}

/** 单个 Instance 的展示摘要；它是派生快照，不是可写的世界态。 */
export interface AtlasInstanceSummary {
  readonly instanceId: ProjectInstanceId;
  readonly projectId: string;
  readonly projectName: string;
  readonly branch: string | null;
  readonly path: string;
  readonly archived: boolean;
  readonly units: readonly AtlasUnitSummary[];
  readonly activeTaskCount: number;
  /**
   * 该副本的「待办 / 排队」任务数（@since task_223 / S3）。
   * 来源：`AtlasInstanceEntities.tasks`（调用方已按副本 scope 过滤后喂进来的 CharacterTask 表）
   *   里 `status === 'queued'` 的条数，口径 = {@link countQueuedTasks}（只数相态，不判归属）。
   *   与 activeTaskCount 同源切分：activeTaskCount = queued + running + awaiting_approval，
   *   本字段只是其中 queued 那一相。
   * 缺省不编造：实体没读到（数据源失败 ⇒ 调用方给空表）时就是 0，不猜一个非零数；
   *   那种情况看 `anomalies.serviceError`。
   */
  readonly queuedTaskCount: number;
  /**
   * 该副本单位五型各多少个（@since task_223 / S3）。键恰为 {@link AtlasUnitStatus} 的五型
   *   （idle / executing / failed / completed / offline），五个值之和恒等于 `units.length`。
   * 来源：对 `units`（{@link summarizeAtlasUnits} 的结果）逐条按已判好的 `status` 数出来
   *   （{@link countAtlasUnitStatuses}）—— **不另写一套状态判定**。
   * 缺省不编造：没有单位 / 实体没读到 ⇒ 五个 0。
   */
  readonly unitStatusCounts: Readonly<Record<AtlasUnitStatus, number>>;
  /** 当前最新在办任务；Atlas 双击后用它高亮真实任务地块。无在办任务为 null。 */
  readonly currentTaskId: string | null;
  readonly unreadNotificationCount: number;
  readonly active: boolean;
  readonly lastActivityAt: number | null;
  readonly anomalies: AtlasAnomalyFlags;
  readonly hasAnomaly: boolean;
  readonly directoryMissing: boolean;
}

/** 投影所需的最小实体面；missions、选择集等世界态字段刻意不进入 Atlas。 */
export interface AtlasInstanceEntities {
  readonly units: readonly UnitView[];
  readonly tasks: readonly CharacterTask[];
  readonly sessions: readonly SessionRecord[];
}

export interface AtlasInstanceProjectionInput {
  readonly instance: ProjectInstanceView;
  readonly entities: AtlasInstanceEntities;
  readonly now: number;
  /** 逻辑项目名；缺省时按既有实例显示名口径回落，不发明第三层身份。 */
  readonly projectName?: string;
  /** 由通知读模型提供；当前没有通知存储时由适配器给 0。 */
  readonly unreadNotificationCount?: number;
  /** 实时路径探测结果优先；缺省才读注册表里的 missing/status 快取。 */
  readonly directoryMissing?: boolean;
  /** 单实例读取失败只标自己的异常，不拖垮其它实例。 */
  readonly serviceError?: boolean;
}

export interface AtlasProjection {
  readonly generatedAt: number;
  readonly activeInstanceCount: number;
  readonly instances: readonly AtlasInstanceSummary[];
}

const UNIT_COLORS: Readonly<Record<AtlasUnitStatus, AtlasUnitStatusColor>> = {
  idle: 'gray',
  executing: 'green',
  failed: 'red',
  completed: 'blue',
  offline: 'dark',
};

function currentTask(entities: AtlasInstanceEntities): CharacterTask | null {
  let current: CharacterTask | null = null;
  for (const task of entities.tasks) {
    if (task.status !== 'queued' && task.status !== 'running' && task.status !== 'awaiting_approval') continue;
    if (!current || taskActivityAt(task) >= taskActivityAt(current)) current = task;
  }
  return current;
}

function taskActivityAt(task: CharacterTask): number {
  return Math.max(task.createdAt, task.startedAt ?? 0, task.endedAt ?? 0);
}

function latestActivityAt(entities: AtlasInstanceEntities): number | null {
  let latest: number | null = null;
  for (const task of entities.tasks) {
    latest = Math.max(latest ?? 0, taskActivityAt(task));
  }
  for (const session of entities.sessions) {
    latest = Math.max(latest ?? 0, session.lastEventAt);
  }
  return latest;
}

function latestTerminalTask(
  unit: UnitView,
  tasks: readonly CharacterTask[]
): CharacterTask | null {
  if (!unit.characterId) return null;
  let latest: CharacterTask | null = null;
  for (const task of tasks) {
    if (task.characterId !== unit.characterId) continue;
    if (task.status !== 'failed' && task.status !== 'completed') continue;
    if (!latest || taskActivityAt(task) >= taskActivityAt(latest)) latest = task;
  }
  return latest;
}

/** UnitStatus.error 是现有单位失败位；completed/failed 则由该角色最新终态任务补出。 */
function resolveAtlasUnitStatus(
  unit: UnitView,
  tasks: readonly CharacterTask[]
): AtlasUnitStatus {
  if (unit.online === false || unit.status === 'offline') return 'offline';
  const ownTasks = unit.characterId
    ? tasks.filter((task) => task.characterId === unit.characterId)
    : [];
  if (unit.status === 'busy' || ownTasks.some((task) => task.status === 'running')) {
    return 'executing';
  }
  if (unit.status === 'error') return 'failed';
  const terminal = latestTerminalTask(unit, tasks);
  if (terminal?.status === 'failed') return 'failed';
  if (terminal?.status === 'completed') return 'completed';
  return 'idle';
}

function normalizeUnreadCount(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/** 该单位自己的排队任务数（task_223 / S3）：未归属单位（没有 characterId）不认领任何任务 ⇒ 0。 */
function countUnitQueuedTasks(unit: UnitView, tasks: readonly CharacterTask[]): number {
  if (!unit.characterId) return 0;
  return countQueuedTasks(tasks.filter((task) => task.characterId === unit.characterId));
}

/**
 * 单位摘要的唯一派生口。项目格与 Atlas 的「待分配」区共用这一份五色口径，
 * 避免 HUD 为未归属单位另抄一套状态规则。
 */
export function summarizeAtlasUnits(
  unitViews: readonly UnitView[],
  tasks: readonly CharacterTask[]
): readonly AtlasUnitSummary[] {
  return Object.freeze(
    unitViews.map((unit) => {
      const status = resolveAtlasUnitStatus(unit, tasks);
      return Object.freeze({
        id: unit.id,
        name: unit.name,
        status,
        statusColor: UNIT_COLORS[status],
        queuedTaskCount: countUnitQueuedTasks(unit, tasks),
      });
    })
  );
}

/**
 * 把单位摘要按五型数一遍（task_223 / S3）—— `AtlasInstanceSummary.unitStatusCounts` 的唯一出处。
 *
 * 只认每条摘要上**已经判好**的 `status`（判定在 summarizeAtlasUnits / resolveAtlasUnitStatus）：
 * 这里不做任何状态判定，五型口径不会出现第二份。
 * 结果是冻结的普通对象，键恰为五型；五个值之和恒等于入参条数。
 */
export function countAtlasUnitStatuses(
  units: readonly AtlasUnitSummary[]
): Readonly<Record<AtlasUnitStatus, number>> {
  const counts: Record<AtlasUnitStatus, number> = {
    idle: 0,
    executing: 0,
    failed: 0,
    completed: 0,
    offline: 0,
  };
  for (const unit of units) {
    counts[unit.status] += 1;
  }
  return Object.freeze(counts);
}

/** 生成一个 Instance 的冻结摘要；不修改输入，也不读写任何 store。 */
export function projectAtlasInstance(input: AtlasInstanceProjectionInput): AtlasInstanceSummary {
  const { instance, entities } = input;
  const activeTaskCount = countActiveTasks(entities.tasks);
  const queuedTaskCount = countQueuedTasks(entities.tasks);
  const lastActivityAt = latestActivityAt(entities);
  const active =
    activeTaskCount > 0 ||
    (lastActivityAt !== null && lastActivityAt >= input.now - ATLAS_ACTIVITY_WINDOW_MS);
  const directoryMissing =
    input.directoryMissing ?? (instance.missing === true || instance.status === 'missing');
  const anomalies: AtlasAnomalyFlags = Object.freeze({
    directoryMissing,
    serviceError: input.serviceError === true,
    pendingApproval: entities.tasks.some((task) => task.status === 'awaiting_approval'),
  });
  const units = summarizeAtlasUnits(entities.units, entities.tasks);

  return Object.freeze({
    instanceId: instance.instanceId,
    projectId: instance.projectId,
    projectName:
      input.projectName?.trim() || instanceDisplayName(instance, instance.projectId),
    branch: instance.vcs?.branch ?? null,
    path: instance.path,
    archived: instance.archived,
    units,
    activeTaskCount,
    queuedTaskCount,
    unitStatusCounts: countAtlasUnitStatuses(units),
    currentTaskId: currentTask(entities)?.id ?? null,
    unreadNotificationCount: normalizeUnreadCount(input.unreadNotificationCount),
    active,
    lastActivityAt,
    anomalies,
    hasAnomaly: Object.values(anomalies).some(Boolean),
    directoryMissing,
  });
}

/** 聚合的只是摘要数组；各项仍按 instanceId 分区，绝不合并实体。 */
export function buildAtlasProjection(
  inputs: readonly AtlasInstanceProjectionInput[],
  generatedAt: number
): AtlasProjection {
  const instances = Object.freeze(inputs.map(projectAtlasInstance));
  return Object.freeze({
    generatedAt,
    activeInstanceCount: instances.filter((instance) => instance.active).length,
    instances,
  });
}

/**
 * 异常分项文案的唯一出处（@since task_223 / S4a）：顺序固定 目录丢失 → 服务异常 → 待审批；
 * 没有异常 ⇒ 空数组。
 *
 * why 放在 core：项目标记的异常胶囊、抽屉行、文字兜底都要列同一段文案，各抄一遍字面量必然漂移。
 * why 只读不判：「哪些算异常」只在 {@link projectAtlasInstance} 判一次 —— 这里只认摘要上**已经判好**
 *   的三个位（严格的 `=== true`），不在这里再推导一遍异常。目录丢失读的是摘要顶层的
 *   `directoryMissing`（与 `anomalies.directoryMissing` 是同一个值）。
 * 结果是**冻结**的数组（空数组也冻结）；纯函数，不改入参。
 *
 * @param summary 只取 `anomalies` 与 `directoryMissing` 两项（完整摘要，或任何带这两项的对象）。
 * @returns 按固定顺序收集的文案；三项都为假 ⇒ 冻结的 `[]`。
 */
export function atlasAnomalyLabels(
  summary: Pick<AtlasInstanceSummary, 'anomalies' | 'directoryMissing'>,
): readonly string[] {
  const labels: string[] = [];
  if (summary.directoryMissing === true) labels.push('目录丢失');
  if (summary.anomalies.serviceError === true) labels.push('服务异常');
  if (summary.anomalies.pendingApproval === true) labels.push('待审批');
  return Object.freeze(labels);
}
