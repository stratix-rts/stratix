/**
 * 泳道编排视图的纯投影（docs/PRODUCT-task-cards.md §5）。
 *
 * 唯一事实源是**既有任务投影**：TaskResultEnvelope（status / dependsOn / segments /
 * blockedBy / verification / changes / workspace）+ WorldState（只补角色与项目显示名）。
 * 本文件不新建任何状态源、不缓存业务态、不猜时间 —— 没有证据就写「未记录」。
 *
 * 为什么泳道的「段」= 一条任务：
 *   编排的两份既有契约都以任务 id 串段 —— 信封的 segments[]（联合调试三段式、Atlas 派单分段）
 *   给每段一个 taskId 与 dependsOnTaskId；信封的 dependsOn[]（工序链「先 A 后 B」）给任务级前置。
 *   两者都落回同一个 taskId 图上，本投影对图做连通分量 ⇒ 一条泳道组 = 一个多段编排。
 *
 * 泳道分组规则（PROJECT-task-cards §5「泳道 = 项目 / 按 Agent 切换」）：
 *   - 组 = 依赖图的连通分量，且组内至少有一条依赖边（单个任务不是编排，不画泳道）；
 *   - 泳道 = 组内各段所属项目（instanceId）或角色（characterId），可切换口径；
 *   - 段间箭头 = 依赖边；上游失败/取消 ⇒ 下游标 blocked 并写明被谁挡住（诚实镜头）。
 */

import type { TaskResultEnvelope } from '../../app/services/task-result';
import type { WorldState } from '../../core/types';

import {
  taskBoardChangesLabel,
  taskBoardTitle,
  taskBoardVerificationLabel,
} from './task-board-catalog';

// ============================================================================
// 词表
// ============================================================================

/**
 * 泳道段的相位词表。
 *
 * why 不复用 TaskStatus：泳道多一个 blocked（依赖阻断）—— 它不是 core 的任务相位，
 *   而是编排态（前段失败导致本段开不了工），必须与「本段自己 failed」区分开。
 */
export type SwimlaneSegmentState =
  | 'queued'
  | 'running'
  | 'awaiting_approval'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'blocked'
  | 'unknown';

export const SWIMLANE_STATE_LABELS: Readonly<Record<SwimlaneSegmentState, string>> = {
  queued: '待完成',
  running: '进行中',
  awaiting_approval: '待审批',
  completed: '已完成',
  failed: '已失败',
  cancelled: '已取消',
  blocked: '依赖阻断',
  unknown: '状态未记录',
};

/** 泳道口径：按项目（默认）或按角色。 */
export type SwimlaneLaneMode = 'project' | 'agent';

export const SWIMLANE_LANE_MODE_LABELS: Readonly<Record<SwimlaneLaneMode, string>> = {
  project: '按项目',
  agent: '按角色',
};

/**
 * 色彩语义图例（第二刀）：状态 ↔ 颜色 token 一一对应。
 *
 * why 放在词表层：卡片左边框的颜色写在 view 的 CSS 里，图例若各写一份字面量，
 *   两边迟早对不上（蓝/绿被调换）⇒ 颜色**名**是唯一事实源，view 只负责把它画成色块。
 * why 只列五色：图例是给眼睛看的读法，不是完整状态表（取消 / 未记录仍在卡片上写明）。
 */
export interface SwimlaneLegendItem {
  readonly state: SwimlaneSegmentState;
  /** 图例上的短标签（状态全称在卡片上）。 */
  readonly label: string;
  /** CSS 颜色 token 名（view 只准用 --srf-* token ⇒ 这里给 token 名，不给字面色值）。 */
  readonly token: string;
}

export const SWIMLANE_LEGEND: readonly SwimlaneLegendItem[] = [
  { state: 'failed', label: '失败', token: '--srf-danger' },
  { state: 'blocked', label: '阻断', token: '--srf-warn' },
  { state: 'running', label: '进行', token: '--srf-accent' },
  { state: 'completed', label: '完成', token: '--srf-success' },
  { state: 'queued', label: '待完成', token: '--srf-border-strong' },
];

/** 一组编排里最多画多少段（perf：渲染量有界；超出的段折叠成「还有 n 段」）。 */
export const SWIMLANE_MAX_SEGMENTS = 24;

/** 泳道组最多画多少组（perf：视图有界）。 */
export const SWIMLANE_MAX_GROUPS = 12;

/** 未归属项目 / 未归属角色的泳道名（诚实：不编造归属）。 */
export const SWIMLANE_UNASSIGNED_PROJECT = '未归属项目';
export const SWIMLANE_UNASSIGNED_AGENT = '未归属角色';

// ============================================================================
// 视图模型
// ============================================================================

/** 依赖边：from 完成后 to 才能开。 */
export interface SwimlaneEdge {
  readonly id: string;
  readonly fromTaskId: string;
  readonly toTaskId: string;
  /** 箭头旁的等待原因（来自信封里能读到的事实；读不到就是「等待上游完成」）。 */
  readonly reason: string;
}

/** 泳道里的一段 = 一条任务（多段编排中的一段）。 */
export interface SwimlaneSegment {
  readonly taskId: string;
  readonly title: string;
  /**
   * 段标题的**逐字全文**（未截断）。
   *
   * why 卡面用截断过的 `title`（卡面宽度有界），列头要能给出逐字全文（长名截断后仍可读全）：
   *   两者是同一份事实的两种呈现（`title` = `truncate(fullTitle)`），不是两份状态源。
   */
  readonly fullTitle: string;
  readonly state: SwimlaneSegmentState;
  readonly stateLabel: string;
  /** 段自身的状态是否被上游挡住（true 时 state 恒为 'blocked'）。 */
  readonly blocked: boolean;
  /** 被谁挡住 / 为什么挡（读不到就是 null，不编造）。 */
  readonly blockedReason: string | null;
  /** 直接前置任务 id；不在同组内 = 跨组依赖（记 externalDependency）。 */
  readonly dependsOnTaskId: string | null;
  /**
   * 直接前置的**段标题**（第二刀 · 修 R1）。
   *
   * why 标题优先于裸 id：卡面写「依赖上游：task_contract_api」时读者必须回查上一格才知道是谁；
   *   写上游段标题（取不到才退回 id）⇒ 依赖边在卡面上自解释。
   */
  readonly dependsOnTitle: string | null;
  /** 前置在别的编排组里（true 时本段不画箭头，只写明外部依赖）。 */
  readonly externalDependency: boolean;
  /**
   * 本段是否落在编排组的**主产出泳道**之外（消费段 / 集成段）。
   *
   * why 需要这个标记：像「独立集成工作区」这样的泳道，它本身不是编排的产出方，
   *   卡面若不写明归属，看图的人会以为它是另一件独立的差事 ⇒ 这类段标注「归属编排组」。
   */
  readonly crossLane: boolean;
  readonly laneKey: string;
  readonly laneLabel: string;
  /** 组内拓扑序（0 起）——同一泳道内按它排先后。 */
  readonly order: number;
  /** 验证命令（信封 verification.command；取不到就是 null —— 不编命令）。 */
  readonly verificationCommand: string | null;
  /** 结果导向事实：改动量 / 验证 / 交付物。取不到证据就是「未记录」。 */
  readonly changesLabel: string;
  readonly verificationLabel: string;
  readonly deliveryLabel: string;
  /** 该段的证据是否真的取到了（false ⇒ 标签是「未记录」，不是「未运行」）。 */
  readonly evidenceKnown: boolean;
  /** 该段自己的时间标签（信封的 endedAt/startedAt/createdAt；没有就是「未记录」）。 */
  readonly timeLabel: string;
  /**
   * 返修入口的目标任务 id（第三刀）。
   *
   * why 需要它：阻断 / 失败段在图上看得见，但图本身**不给人一个动作** ⇒ 读者只能自己
   *   去别处找那条任务。返修入口就是「这条要返修」与「哪条任务」之间的桥。
   * why 阻断段指向**上游**：阻断段自己没坏（它只是开不了工），坏的是挡住它的那条 ⇒
   *   返修对象是上游；失败段坏的是自己 ⇒ 返修对象是本段。取不到就是 null（不编）。
   */
  readonly reworkTaskId: string | null;
  /** 返修对象是不是本段自己（true = 这段自己坏了；false = 上游坏了，这段只是被挡住）。 */
  readonly reworkSelf: boolean;
}

export interface SwimlaneLane {
  readonly key: string;
  readonly label: string;
  readonly segments: readonly SwimlaneSegment[];
}

export interface SwimlaneGroup {
  readonly id: string;
  /** 组标题：优先取编排首段标题，再回退到组内最早创建的任务标题。 */
  readonly title: string;
  /** 组自身的状态：由各段状态汇总（任一 failed ⇒ 组为失败；全完成 ⇒ 完成）。 */
  readonly state: SwimlaneSegmentState;
  readonly stateLabel: string;
  readonly lanes: readonly SwimlaneLane[];
  readonly edges: readonly SwimlaneEdge[];
  readonly segmentCount: number;
  readonly blockedCount: number;
  /** 组内被折叠掉的段数（超出 SWIMLANE_MAX_SEGMENTS）。 */
  readonly hiddenSegmentCount: number;
}

export interface SwimlaneModel {
  readonly groups: readonly SwimlaneGroup[];
  readonly laneMode: SwimlaneLaneMode;
  readonly totalSegments: number;
  readonly blockedSegments: number;
  /** 没有多段编排（不是「加载中」，是「真没有」）。 */
  readonly empty: boolean;
}

// ============================================================================
// 内部工具
// ============================================================================

/** 状态归一：只认 core 的六相位，其余一律 unknown（不猜）。 */
export function swimlaneStateOf(status: string | null | undefined): SwimlaneSegmentState {
  switch (status) {
    case 'queued': return 'queued';
    case 'running': return 'running';
    case 'awaiting_approval': return 'awaiting_approval';
    case 'completed': return 'completed';
    case 'failed': return 'failed';
    case 'cancelled': return 'cancelled';
    default: return 'unknown';
  }
}

/** 终态（不再推进）——上游终态失败/取消才把下游判成阻断。 */
function isTerminal(state: SwimlaneSegmentState): boolean {
  return state === 'completed' || state === 'failed' || state === 'cancelled';
}

function truncate(value: string, max = 28): string {
  const trimmed = value.trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max - 1)}…`;
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** 本地时间标签；没有时间戳就是「未记录」。 */
export function swimlaneTimeLabel(epochMs: number | null | undefined): string {
  if (epochMs === null || epochMs === undefined) return '未记录';
  const date = new Date(epochMs);
  if (Number.isNaN(date.getTime())) return '未记录';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + ` ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 交付物标签：分支 + 短 commit（信封里没有就是「未记录」）。 */
export function swimlaneDeliveryLabel(result: TaskResultEnvelope | null): string {
  const workspace = result?.workspace ?? null;
  const commit = workspace?.headCommit ?? workspace?.wipCommit ?? null;
  const branch = workspace?.branch ?? null;
  if (!branch && !commit) return '未记录';
  const shortCommit = commit && commit.length > 12 ? commit.slice(0, 12) : commit;
  return [branch ?? '分支未记录', shortCommit ?? 'commit 未记录'].join(' · ');
}

/** 角色显示名（WorldState 只补名字，不补状态）。 */
function agentName(state: WorldState | null, characterId: string | null): string | null {
  if (!characterId) return null;
  return state?.characters.find((character) => character.id === characterId)?.name ?? null;
}

/** 项目显示名：实例标题 → 项目名 → instanceId（都没有就是 null）。 */
function projectName(state: WorldState | null, instanceId: string | null): string | null {
  if (!instanceId) return null;
  const instance = state?.projectInstances?.find((item) => item.instanceId === instanceId);
  if (instance?.title) return instance.title;
  const project = state?.projects?.find((item) => item.id === instance?.projectId);
  return project?.name ?? null;
}

/** 泳道归属：口径决定泳道 key 与显示名。 */
function laneOf(
  mode: SwimlaneLaneMode,
  instanceId: string | null,
  characterId: string | null,
  state: WorldState | null,
): { key: string; label: string } {
  if (mode === 'project') {
    if (!instanceId) return { key: 'project:none', label: SWIMLANE_UNASSIGNED_PROJECT };
    const name = projectName(state, instanceId);
    return { key: `project:${instanceId}`, label: name ?? instanceId };
  }
  if (!characterId) return { key: 'agent:none', label: SWIMLANE_UNASSIGNED_AGENT };
  const name = agentName(state, characterId);
  return { key: `agent:${characterId}`, label: name ?? characterId };
}

/** 连通分量的并查集（组 = 依赖图的连通分量）。 */
class UnionFind {
  private readonly parent = new Map<string, string>();

  find(id: string): string {
    const seen: string[] = [];
    let current = id;
    while (!this.parent.has(current)) {
      seen.push(current);
      this.parent.set(current, current);
      return current;
    }
    while (this.parent.get(current) !== current) {
      seen.push(current);
      const next = this.parent.get(current) as string;
      current = next;
    }
    // 路径压缩
    for (const node of seen) this.parent.set(node, current);
    return current;
  }

  union(a: string, b: string): void {
    const rootA = this.find(a);
    const rootB = this.find(b);
    if (rootA === rootB) return;
    // 稳定：以字典序小的做根 ⇒ 同样的输入必然得到同样的组序。
    if (rootA < rootB) this.parent.set(rootB, rootA);
    else this.parent.set(rootA, rootB);
  }
}

// ============================================================================
// 投影
// ============================================================================

/** 一段在图里的原始素材。 */
interface RawUnit {
  readonly taskId: string;
  readonly dependsOnTaskId: string | null;
  /** 段摘要（信封 segments 里的 summary）。 */
  readonly summary: string | null;
  readonly segmentStatus: string | null;
  readonly instanceId: string | null;
  readonly characterId: string | null;
}

/** 组的输入素材。 */
interface SwimlaneInput {
  readonly units: Map<string, RawUnit>;
  /** 依赖边（from → to）。 */
  readonly edges: Map<string, string>;
}

function collectInput(results: readonly TaskResultEnvelope[]): SwimlaneInput {
  const units = new Map<string, RawUnit>();
  const edges = new Map<string, string>();
  const byTaskId = new Map<string, TaskResultEnvelope>();
  for (const result of results) byTaskId.set(result.taskId, result);

  /**
   * 取（或补建）一个段单位。
   *
   * why 要**合并**而不是「先到先得」：一条任务可能先以「别人的依赖端点」出现（那时只有 id，
   *   没有摘要 / 段状态），稍后才带着自己的段摘要与信封到达。先到先得 ⇒ 摘要被永久丢掉，
   *   同一份数据换个取数批次就变成另一个标题 —— 呈现随取数顺序漂移（实测踩过）。
   *   合并规则：已有字段不丢，缺的用后来的 seed 补齐。
   */
  const ensureUnit = (
    taskId: string,
    seed: Partial<RawUnit> = {},
  ): RawUnit => {
    const envelope = byTaskId.get(taskId) ?? null;
    const existing = units.get(taskId);
    const unit: RawUnit = {
      taskId,
      dependsOnTaskId: existing?.dependsOnTaskId ?? seed.dependsOnTaskId ?? envelope?.dependsOn?.[0] ?? null,
      summary: existing?.summary ?? seed.summary ?? null,
      segmentStatus: existing?.segmentStatus ?? seed.segmentStatus ?? null,
      instanceId: existing?.instanceId ?? seed.instanceId ?? envelope?.instanceId ?? null,
      characterId: existing?.characterId ?? seed.characterId ?? envelope?.characterId ?? null,
    };
    units.set(taskId, unit);
    return unit;
  };

  for (const result of results) {
    // 工序链：信封 dependsOn（先 A 后 B）。
    for (const dependency of result.dependsOn ?? []) {
      ensureUnit(dependency);
      ensureUnit(result.taskId, { dependsOnTaskId: dependency });
      edges.set(result.taskId, dependency);
    }
    // 多段编排：信封 segments（联合调试三段式 / Atlas 派单分段）。
    for (const segment of result.segments ?? []) {
      if (!segment.taskId) continue;
      ensureUnit(segment.taskId, {
        summary: segment.summary ?? null,
        segmentStatus: segment.status ?? null,
        instanceId: segment.instanceId ?? null,
        characterId: segment.characterId ?? null,
        dependsOnTaskId: segment.dependsOnTaskId ?? null,
      });
      if (segment.dependsOnTaskId) {
        ensureUnit(segment.dependsOnTaskId);
        edges.set(segment.taskId, segment.dependsOnTaskId);
      }
    }
  }
  return { units, edges };
}

/** 组内拓扑序（DFS；遇环不死循环，退回插入序）。 */
function topologicalOrder(taskIds: readonly string[], edges: ReadonlyMap<string, string>): Map<string, number> {
  const order = new Map<string, number>();
  const visiting = new Set<string>();
  let counter = 0;

  const visit = (taskId: string): void => {
    if (order.has(taskId) || visiting.has(taskId)) return;
    visiting.add(taskId);
    const upstream = edges.get(taskId);
    if (upstream && taskIds.includes(upstream)) visit(upstream);
    visiting.delete(taskId);
    if (!order.has(taskId)) order.set(taskId, counter++);
  };

  for (const taskId of taskIds) visit(taskId);
  return order;
}

/** 组状态汇总：任一段失败 ⇒ 组失败；任一段阻断 ⇒ 组阻断；全完成 ⇒ 完成。 */
function groupState(states: readonly SwimlaneSegmentState[]): SwimlaneSegmentState {
  if (states.length === 0) return 'unknown';
  if (states.includes('failed')) return 'failed';
  if (states.includes('blocked')) return 'blocked';
  if (states.includes('cancelled')) return 'cancelled';
  if (states.includes('running')) return 'running';
  if (states.includes('awaiting_approval')) return 'awaiting_approval';
  if (states.includes('queued')) return 'queued';
  if (states.every((state) => state === 'completed')) return 'completed';
  return 'unknown';
}

export interface ResolveSwimlaneOptions {
  readonly laneMode?: SwimlaneLaneMode;
}

/**
 * 第二道加工：给段补上「上游是谁」与「本段是不是在主产出泳道之外」。
 *
 * why 分两遍：上游段标题要等**所有**段都建好才拿得到（拓扑序不保证上游先被遍历到），
 *   主产出泳道也要等全部段的 laneKey 齐了才知道 ⇒ 一遍建事实、一遍补关系。
 * why 主产出泳道 = 拓扑序最靠前的那一段所在泳道：它就是这段编排的产出方，
 *   别的泳道（消费段 / 独立集成工作区）里的段不是产出方 ⇒ 它们的卡面要标注归属编排组。
 */
export function enrichSegments(segments: readonly SwimlaneSegment[]): SwimlaneSegment[] {
  const byTaskId = new Map(segments.map((segment) => [segment.taskId, segment]));
  const primaryLaneKey = [...segments]
    .sort((a, b) => a.order - b.order || a.taskId.localeCompare(b.taskId))[0]?.laneKey ?? null;
  return segments.map((segment) => {
    const upstream = segment.dependsOnTaskId ? byTaskId.get(segment.dependsOnTaskId) : undefined;
    return {
      ...segment,
      dependsOnTitle: upstream ? upstream.title : null,
      crossLane: primaryLaneKey !== null && segment.laneKey !== primaryLaneKey,
    };
  });
}

/**
 * 主投影：既有任务信封 + WorldState ⇒ 泳道模型。
 *
 * @param results 既有任务投影（与任务看板同一批信封 —— 不另取一份数据）。
 * @param state   世界状态（只补显示名）。
 */
export function resolveSwimlane(
  results: readonly TaskResultEnvelope[],
  state: WorldState | null,
  options: ResolveSwimlaneOptions = {},
): SwimlaneModel {
  const laneMode: SwimlaneLaneMode = options.laneMode ?? 'project';
  const byTaskId = new Map<string, TaskResultEnvelope>();
  for (const result of results) byTaskId.set(result.taskId, result);

  const { units, edges } = collectInput(results);
  if (units.size === 0 || edges.size === 0) {
    return { groups: [], laneMode, totalSegments: 0, blockedSegments: 0, empty: true };
  }

  // 连通分量 ⇒ 组。
  const uf = new UnionFind();
  for (const taskId of units.keys()) uf.find(taskId);
  for (const [to, from] of edges) uf.union(to, from);

  const components = new Map<string, string[]>();
  for (const taskId of units.keys()) {
    const root = uf.find(taskId);
    const bucket = components.get(root);
    if (bucket) bucket.push(taskId);
    else components.set(root, [taskId]);
  }

  const groups: SwimlaneGroup[] = [];
  let totalSegments = 0;
  let blockedSegments = 0;

  for (const [root, taskIds] of components) {
    // 只有一组里有依赖边才算「编排」；孤立任务不是多段编排，不画泳道。
    const hasEdge = taskIds.some((taskId) => edges.has(taskId));
    if (!hasEdge || taskIds.length < 2) continue;

    const memberSet = new Set(taskIds);
    const order = topologicalOrder(taskIds, edges);

    // 逐段读事实：信封优先，段摘要兜底。
    const rawSegments: SwimlaneSegment[] = [];
    for (const taskId of taskIds) {
      const unit = units.get(taskId);
      if (!unit) continue;
      const envelope = byTaskId.get(taskId) ?? null;
      const upstreamId = unit.dependsOnTaskId;
      const upstreamUnit = upstreamId ? units.get(upstreamId) : undefined;
      const upstreamEnvelope = upstreamId ? byTaskId.get(upstreamId) ?? null : null;
      const upstreamSegment = upstreamUnit
        ? units.get(upstreamUnit.taskId)
        : undefined;

      // 本段相位：信封的状态优先（它是任务真相）；没有信封才用段摘要里的状态。
      const rawState = envelope ? swimlaneStateOf(envelope.status) : swimlaneStateOf(unit.segmentStatus);
      // 上游失败/取消 ⇒ 本段开不了工（编排态 blocked，不是本段 failed）。
      const upstreamState = upstreamEnvelope
        ? swimlaneStateOf(upstreamEnvelope.status)
        : upstreamSegment ? swimlaneStateOf(upstreamSegment.segmentStatus) : 'unknown';
      const upstreamFailed = upstreamId !== null && isTerminal(upstreamState)
        && upstreamState !== 'completed';
      const selfBlocked = envelope?.blockedBy != null;

      let segmentState: SwimlaneSegmentState = rawState;
      let blockedReason: string | null = null;
      if (selfBlocked) {
        segmentState = 'blocked';
        blockedReason = envelope?.blockedBy?.summary?.trim() || '前置任务未完成';
      } else if (upstreamFailed) {
        segmentState = 'blocked';
        blockedReason = upstreamEnvelope?.blockedBy?.summary?.trim()
          || `前置任务 ${upstreamId ?? ''} 未完成`;
      }

      const title = truncate(
        unit.summary?.trim()
        || envelope?.goalTitle?.trim()
        || (envelope ? taskBoardTitle(envelope.taskId) : ''),
      ) || taskId;

      // 列头要能给出逐字全文（卡面用截断过的标题，列头悬停/展开给全文）。
      const fullTitle = (
        unit.summary?.trim()
        || envelope?.goalTitle?.trim()
        || (envelope ? taskBoardTitle(envelope.taskId) : '')
      ) || taskId;

      // 返修对象（第三刀）：失败段 = 本段；阻断段 = 挡住它的那条（上游 / blockedBy）。
      // why 阻断段指向上游而不是自己：本段没坏，它只是开不了工 —— 返修的是坏掉的那条。
      let reworkTaskId: string | null = null;
      let reworkSelf = false;
      if (segmentState === 'blocked') {
        reworkTaskId = envelope?.blockedBy?.taskId ?? upstreamId ?? null;
      } else if (segmentState === 'failed') {
        reworkTaskId = taskId;
        reworkSelf = true;
      }

      const lane = laneOf(laneMode, unit.instanceId, unit.characterId, state);

      rawSegments.push({
        taskId,
        title,
        fullTitle,
        state: segmentState,
        stateLabel: SWIMLANE_STATE_LABELS[segmentState],
        blocked: segmentState === 'blocked',
        blockedReason,
        dependsOnTaskId: upstreamId,
        dependsOnTitle: null,
        externalDependency: upstreamId !== null && !memberSet.has(upstreamId),
        crossLane: false,
        laneKey: lane.key,
        laneLabel: lane.label,
        order: order.get(taskId) ?? taskIds.indexOf(taskId),
        verificationCommand: envelope?.verification?.command ?? null,
        changesLabel: envelope ? taskBoardChangesLabel(envelope) : '未记录',
        verificationLabel: envelope ? taskBoardVerificationLabel(envelope) : '证据未取回',
        deliveryLabel: swimlaneDeliveryLabel(envelope),
        evidenceKnown: envelope !== null,
        timeLabel: swimlaneTimeLabel(envelope?.endedAt ?? envelope?.startedAt ?? envelope?.createdAt ?? null),
        reworkTaskId,
        reworkSelf,
      });
    }

    if (rawSegments.length === 0) continue;

    // 第二道加工：上游段标题（R1）+ 主产出泳道之外的段标记（归属编排组）。
    const segments = enrichSegments(rawSegments);

    // 依赖边（只画组内的；跨组的记在段的 externalDependency 上）。
    const swimlaneEdges: SwimlaneEdge[] = [];
    for (const segment of segments) {
      const from = segment.dependsOnTaskId;
      if (!from || !memberSet.has(from)) continue;
      swimlaneEdges.push({
        id: `edge:${root}:${from}->${segment.taskId}`,
        fromTaskId: from,
        toTaskId: segment.taskId,
        reason: segment.blockedReason ?? '等待上游完成',
      });
    }

    // 泳道（按口径分组；段在泳道内按拓扑序排）。
    const laneMap = new Map<string, SwimlaneLane>();
    for (const segment of [...segments].sort((a, b) => a.order - b.order || a.taskId.localeCompare(b.taskId))) {
      const lane = laneMap.get(segment.laneKey);
      if (lane) {
        laneMap.set(segment.laneKey, { ...lane, segments: [...lane.segments, segment] });
      } else {
        laneMap.set(segment.laneKey, {
          key: segment.laneKey,
          label: segment.laneLabel,
          segments: [segment],
        });
      }
    }
    // 泳道之间按「本泳道最早的一段」的拓扑序排 —— 不按到达序。
    // why：到达序随批量视图的取数顺序变（active 先到、done 后到）⇒ 用它排会让同一份数据
    //   在不同取数批次下画出不同的泳道次序（用户看到的是「顺序在跳」）。

    const visible = segments.slice(0, SWIMLANE_MAX_SEGMENTS);
    const hiddenSegmentCount = segments.length - visible.length;
    const visibleIds = new Set(visible.map((segment) => segment.taskId));
    const lanes = [...laneMap.values()]
      .map((lane) => ({
        ...lane,
        segments: lane.segments.filter((segment) => visibleIds.has(segment.taskId)),
      }))
      .filter((lane) => lane.segments.length > 0)
      .sort((a, b) => {
        const aFirst = Math.min(...a.segments.map((segment) => segment.order));
        const bFirst = Math.min(...b.segments.map((segment) => segment.order));
        if (aFirst !== bFirst) return aFirst - bFirst;
        return a.key.localeCompare(b.key);
      });

    const states = visible.map((segment) => segment.state);
    const blockedCount = visible.filter((segment) => segment.blocked).length;
    totalSegments += visible.length;
    blockedSegments += blockedCount;

    // 组标题 = 拓扑序最靠前的一段（上游第一段），不取「先到的那条」。
    // why：到达序随取数批次变（active / done / failed 三个视图分批到）⇒ 用到达序取标题，
    //   同一份数据会时而叫「接口与契约定义」、时而叫「按契约改调用方」。
    const titleSource = [...visible]
      .sort((a, b) => a.order - b.order || a.taskId.localeCompare(b.taskId))[0];
    const title = titleSource?.title ?? root;

    groups.push({
      id: `group:${root}`,
      title,
      state: groupState(states),
      stateLabel: SWIMLANE_STATE_LABELS[groupState(states)],
      lanes,
      edges: swimlaneEdges.filter((edge) => visibleIds.has(edge.fromTaskId) && visibleIds.has(edge.toTaskId)),
      segmentCount: segments.length,
      blockedCount,
      hiddenSegmentCount,
    });
  }

  // 组序：最近活动优先（读不到时间就按组 id 稳定排）。
  groups.sort((a, b) => {
    const aTime = latestActivity(a, byTaskId);
    const bTime = latestActivity(b, byTaskId);
    if (aTime !== bTime) return bTime - aTime;
    return a.id.localeCompare(b.id);
  });

  return {
    groups: groups.slice(0, SWIMLANE_MAX_GROUPS),
    laneMode,
    totalSegments,
    blockedSegments,
    empty: groups.length === 0,
  };
}

/** 组的最近活动时间（毫秒；读不到就是 0）。 */
function latestActivity(group: SwimlaneGroup, byTaskId: ReadonlyMap<string, TaskResultEnvelope>): number {
  let latest = 0;
  for (const lane of group.lanes) {
    for (const segment of lane.segments) {
      const envelope = byTaskId.get(segment.taskId);
      const time = envelope?.endedAt ?? envelope?.startedAt ?? envelope?.createdAt ?? 0;
      if (time > latest) latest = time;
    }
  }
  return latest;
}

/**
 * 渲染签名：只纳入**影响呈现的元数据**。
 *
 * why 不含 core 相位：相位由信封携带，相位一变就该重新拉信封 —— 那是取数触发，不是重画触发
 *   （与 task-board-catalog 的 taskBoardMetadataSignature 同一纪律）。
 */
export function swimlaneSignature(state: WorldState | null): string {
  if (!state) return '';
  const characters = state.characters.map((character) => `${character.id}:${character.name}`);
  const instances = (state.projectInstances ?? []).map((instance) =>
    `${instance.instanceId}:${instance.projectId}:${instance.title}`,
  );
  const projects = (state.projects ?? []).map((project) => `${project.id}:${project.name}`);
  return [...characters, ...instances, ...projects].join('|');
}
