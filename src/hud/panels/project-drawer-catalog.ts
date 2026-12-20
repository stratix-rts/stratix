/**
 * 文件职责：项目抽屉（`<strat-project-drawer>`，见 project-drawer.ts）的**视图模型派生**（纯逻辑，
 *   零 DOM、零 IO、零定时器）。Atlas 页下线后，它独有的管理动作（添加 / 归档 / 进入 / 待分配 /
 *   外部驱动徽标）收进 HUD 浮层「项目抽屉」；本文件把 AtlasProjection + WorldState + 驱动状态
 *   派生成「一行一个项目」的行模型，组件拿到就能画。
 *   依据：design-m4-atlas-to-canvas.md §1.1 / §1.3 / §1.4 / §1.5 / §1.6（mission_1796686831242_3 S6-1）。
 * 输入：AtlasProjection | null（core 的只读摘要）、WorldState | null（只取 activeInstanceId 与待分配单位）、
 *   ProjectDriverState[]（外部驱动）、showArchived（纯展示开关）。
 * 输出：ProjectDrawerModel（view + rows / archivedRows / moveTargets）、findAddedInstanceId、
 *   projectRowAriaLabel。
 * 禁止事项：
 *   1. 触碰 DOM —— 本文件必须能在 node 环境单测，渲染是 project-drawer.ts 的事；
 *   2. import world/、phaser、vue、@/stratix-rts、core/bus —— 铁律，经注入的 adapter 收发；
 *   3. 复制 atlas-catalog 的实现 —— 排序 / 路径缩写 / 归档与可进入判定一律复用
 *      resolveAtlasViewModel，抽屉与画布标记共用同一份口径，不再长出第二份展示状态；
 *   4. 发命令 / 调端口 —— 进入、归档、移动 Agent 都是组件层经注入端口做的事，这里只派生；
 *   5. 造数据 —— 没有投影就没有行；projection / state 为 null 时如实给空，不编造占位行。
 */

import type { AtlasProjection } from '../../core/project/atlas-projection';
import { DEFAULT_TASK_DRIVER, type ProjectDriverState } from '../../core/task';
import type { WorldState } from '../../core/types';

import {
  resolveAtlasViewModel,
  type AtlasCardModel,
  type AtlasViewModel,
} from './atlas-catalog';

/** 低频重读节拍：口径沿用 Atlas 页的 ATLAS_STATIC_REFRESH_MS（只对非活跃项目生效）。 */
export const PROJECT_DRAWER_REFRESH_MS = 30_000;

export interface ProjectDrawerRow {
  readonly card: AtlasCardModel;
  /** 同 Atlas 卡片：有异常 red，否则 active green，否则 gray。 */
  readonly statusColor: 'green' | 'red' | 'gray';
  readonly statusTitle: string;
  /** drivers 里同 instanceId 且 driver !== DEFAULT_TASK_DRIVER ⇒ driver，否则 null。 */
  readonly externalDriver: string | null;
  /** state.activeInstanceId === card.instanceId。 */
  readonly isCurrent: boolean;
  /** 归档 ⇒ 已收起；当前项目 ⇒ 当前；否则 ⇒ 进入。 */
  readonly enterLabel: string;
  /** 只看卡片：!card.enterable || isCurrent；busy 由组件层叠加。 */
  readonly enterDisabled: boolean;
  /** 同 Atlas：默认沙盒不出归档按钮。 */
  readonly canArchive: boolean;
  /**
   * 该项目的「待办 / 排队」任务数（@since task_1797214550031_62 · 项目抽屉打磨）。
   * 来源：`AtlasInstanceSummary.queuedTaskCount`（core 投影口径：status === 'queued' 的任务条数，
   *   与 activeTaskCount 同源切分 —— activeTaskCount = queued + running + awaiting_approval）。
   * why 行模型要带着它：设计规格 §3.2「指标读屏」要求抽屉行 aria-label 汇总
   *   「<项目名>，<分支>，Agent N，活跃任务 N，**待办 N**，<异常列表>」——
   *   而 AtlasCardModel（atlas-catalog.ts）只带了 activeTaskCount，没有待办这一相。
   * 缺省 0：投影里读不到该实例时不编造非零数（同 AtlasProjection 的 own 口径：实体没读到就是 0）。
   */
  readonly queuedTaskCount: number;
}

export interface ProjectDrawerModel {
  readonly view: AtlasViewModel;
  /** 与 view.cards 一一对应。 */
  readonly rows: readonly ProjectDrawerRow[];
  /** 与 view.archivedCards 一一对应（只在 showArchived = true 时非空）。 */
  readonly archivedRows: readonly ProjectDrawerRow[];
  /** 未归档且 enterable 的项目，顺序同 view.cards；只给待分配区的「移入」下拉用。 */
  readonly moveTargets: readonly { readonly instanceId: string; readonly projectName: string }[];
}

function buildRow(
  card: AtlasCardModel,
  state: WorldState | null,
  drivers: readonly ProjectDriverState[],
  queuedTaskCount: number,
): ProjectDrawerRow {
  const isCurrent = state !== null && state.activeInstanceId === card.instanceId;
  const external = drivers.find(
    (item) => item.instanceId === card.instanceId && item.driver !== DEFAULT_TASK_DRIVER,
  );
  return {
    card,
    statusColor: card.anomalyLabels.length > 0 ? 'red' : card.active ? 'green' : 'gray',
    statusTitle: card.active ? '近期活跃' : '空闲',
    externalDriver: external?.driver ?? null,
    isCurrent,
    enterLabel: card.archived ? '已收起' : isCurrent ? '当前' : '进入',
    enterDisabled: !card.enterable || isCurrent,
    canArchive: !card.sandbox,
    queuedTaskCount,
  };
}

export function buildProjectDrawerModel(
  projection: AtlasProjection | null,
  state: WorldState | null,
  drivers: readonly ProjectDriverState[],
  showArchived: boolean,
): ProjectDrawerModel {
  const view = resolveAtlasViewModel(projection, state, showArchived);
  // 待办数从投影的实例摘要取（AtlasCardModel 不带这一相，见 ProjectDrawerRow.queuedTaskCount）。
  const queuedByInstance = new Map<string, number>();
  for (const summary of projection?.instances ?? []) {
    queuedByInstance.set(summary.instanceId, summary.queuedTaskCount);
  }
  const queuedOf = (instanceId: string): number => queuedByInstance.get(instanceId) ?? 0;
  return {
    view,
    rows: view.cards.map((card) => buildRow(card, state, drivers, queuedOf(card.instanceId))),
    archivedRows: view.archivedCards.map((card) => buildRow(card, state, drivers, queuedOf(card.instanceId))),
    moveTargets: view.cards
      .filter((card) => card.enterable)
      .map((card) => ({ instanceId: card.instanceId, projectName: card.projectName })),
  };
}

/** 添加项目后找出新行：after 比 before 多出的 instanceId 恰好一个 ⇒ 返回它；0 个或多个 ⇒ null。 */
export function findAddedInstanceId(before: readonly string[], after: readonly string[]): string | null {
  const known = new Set(before);
  const added: string[] = [];
  for (const instanceId of after) {
    if (!known.has(instanceId) && !added.includes(instanceId)) added.push(instanceId);
  }
  return added.length === 1 ? added[0] ?? null : null;
}

/**
 * 抽屉行的读屏文案：「<项目名>，<分支>，Agent N，活跃任务 N，待办 N」+（有异常时追加「，<异常用、连接>」）。
 * why 加「待办 N」（@since task_1797214550031_62 · 项目抽屉打磨）：设计规格 §3.2「指标读屏」行写死
 *   「<项目名>，<分支>，Agent N，活跃任务 N，待办 N，<异常列表>」——原实现少了「待办」这一相
 *   （读屏用户听不出排队量）；待办数取 ProjectDrawerRow.queuedTaskCount（投影同源切分）。
 */
export function projectRowAriaLabel(row: ProjectDrawerRow): string {
  const card = row.card;
  const base = `${card.projectName}，${card.branch}，Agent ${card.units.length}，活跃任务 ${card.activeTaskCount}，待办 ${row.queuedTaskCount}`;
  return card.anomalyLabels.length > 0 ? `${base}，${card.anomalyLabels.join('、')}` : base;
}
