/**
 * 文件职责：**失联判死路径上的交付事实信封**（@since task_1798409510735_1）——
 *   把「判死那一刻工作区留下了什么」这项事实，从**判死的那条路**送到**裁决编组相位的那些路**。
 *
 * 背景（为什么需要这层信封 —— 真机实证 task_1798406627999_3 · mission_1798403314022_24）：
 *   - 失联探测判死（`probe-dispatch-disposition.ts`）走的是**直投 core 任务写面**那条窄口：
 *     它**不经**执行环的失败收尾 ⇒ app 侧 `task-service` 的**交付事实换乘表**
 *     （`failedDeliveryStates`）拿不到东西 ⇒ 编组相位的交付状态维输入恒为 `unknown`
 *     ⇒ P3-R2 的 ②-b 档（`idle_timeout` + 非空 WIP ⇒ `hold`）在那条路径上**恒不可达**
 *     ⇒ 编组被连坐烧成 `cancelled` 墓碑（终态不可 reopen）。
 *   - 结算事实是**之后**才补的（app 侧 `task-service.ts` 的收尾路径算 workspace 结算）——
 *     晚了：连坐那一刻已经发生。
 *
 * why 用「失败原因里的信封」承载这条事实（而不是新开一条写路径）：
 *   - 失败原因**本来就是**判死证据的载体（`空闲超时：失联探测判定 timeout（最后活动=…，
 *     判定时刻=…，任务=…）`）—— 交付事实是同一拍取到的同类事实，顺着同一条串走，
 *     **不多开第二个真相源、不多写一份状态**；
 *   - 事实随失败原因一路到底（core 任务行 → app 侧记录 → 编组回报面），
 *     每一跳都不需要新增端口或新增装配（装配面零改动 = 零回归面）。
 *
 * why 判据不在这儿：**判据只有一份**（`./failed-delivery-disposition.ts` 的
 *   `missionDispositionForFailedTask` / `failedWipSnapshotNonEmpty`）。本文件只负责
 *   **搬运事实**（编码 / 解码）+ 把信封还原成 `FailedDeliveryFacts`，
 *   一行判据都不写（写了就是第二份判据 ⇒ 必然漂）。
 *
 * 术语（照 docs/UBIQUITOUS-LANGUAGE.md）：「交付」= 角色任务在托管工作区里留下的成果；
 *   「收尾快照（WIP 快照）」= 任务终态时自动落的 WIP commit；「工作区痕迹」= 判死那一刻
 *   工作区里还没提交的改动（脏文件 / 未跟踪文件）。
 */

import type { FailedDeliveryFacts, FailedDeliveryState } from './failed-delivery-disposition';

/**
 * 信封标记（失败原因里的定位串）。
 *
 * why 固定一个字面量：解码面（app 侧 task-service / gateway 回报面）只认这一个串，
 *   编码面（失联判死处置节点）只写这一个串 ⇒ 一份格式、一处解码。
 */
export const FAILED_DELIVERY_ENVELOPE_MARKER = '[交付事实]';

/** 信封里的交付事实（**只搬事实**，不含任何判据结论）。 */
export interface FailedDeliveryEnvelope {
  /** 交付状态（提交级：`failedDeliveryState(...)` 的结果）。 */
  readonly state: FailedDeliveryState;
  /** 判死那一刻工作区的 head 提交（判不了 = null）。 */
  readonly headCommit: string | null;
  /** 判死那一刻工作区的登记基点（判不了 = null）。 */
  readonly baseCommit: string | null;
  /** 未提交改动（脏文件 / 未跟踪文件）计数；0 = 工作区干净。 */
  readonly dirtyPaths: number;
}

/** 提交指称在信封里的占位符（判不了时写它 —— 不能写空串，空串会被误读成「基点为空」）。 */
const UNKNOWN_COMMIT = 'none';

function encodeCommit(value: string | null | undefined): string {
  const trimmed = (value ?? '').trim();
  return trimmed.length > 0 ? trimmed : UNKNOWN_COMMIT;
}

/**
 * 编码：事实 → 失败原因里的一段（**一行**）。
 *
 * 形状：`[交付事实] state=none;base=<sha|none>;head=<sha|none>;dirty=<n>`
 * why 分号分隔 + 键值等号：解析不依赖空格（失败原因里的人话部分可能带空格 / 标点）。
 */
export function encodeFailedDeliveryEnvelope(envelope: FailedDeliveryEnvelope): string {
  const dirty = Number.isFinite(envelope.dirtyPaths) && envelope.dirtyPaths > 0
    ? Math.floor(envelope.dirtyPaths)
    : 0;
  return `${FAILED_DELIVERY_ENVELOPE_MARKER} state=${envelope.state}`
    + `;base=${encodeCommit(envelope.baseCommit)}`
    + `;head=${encodeCommit(envelope.headCommit)}`
    + `;dirty=${dirty}`;
}

/**
 * 解码：失败原因 → 事实（解不出 = null = **判不了**，绝不猜）。
 *
 * why 找不到标记就返回 null 而不是「零交付」：判不了 ≠ 判没了（本仓既有纪律）——
 *   没有信封的老失败原因按「事实拿不到」处理，判据落回既有口径，一个字不变。
 */
export function decodeFailedDeliveryEnvelope(
  output: string | null | undefined
): FailedDeliveryEnvelope | null {
  if (typeof output !== 'string' || output.length === 0) return null;
  const markerAt = output.indexOf(FAILED_DELIVERY_ENVELOPE_MARKER);
  if (markerAt < 0) return null;
  const tail = output.slice(markerAt + FAILED_DELIVERY_ENVELOPE_MARKER.length);
  const fields = new Map<string, string>();
  // 只取标记后面**第一段**（到第一个空白为止）——失败原因后面还跟人话，不能整段吞。
  const segment = tail.trim().split(/\s/)[0] ?? '';
  for (const part of segment.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    fields.set(part.slice(0, eq), part.slice(eq + 1));
  }
  const state = fields.get('state');
  if (state !== 'none' && state !== 'formed' && state !== 'unknown') return null;
  const dirtyRaw = fields.get('dirty');
  const dirty = dirtyRaw === undefined ? 0 : Number.parseInt(dirtyRaw, 10);
  return {
    state,
    headCommit: decodeCommit(fields.get('head')),
    baseCommit: decodeCommit(fields.get('base')),
    dirtyPaths: Number.isFinite(dirty) && dirty > 0 ? dirty : 0,
  };
}

function decodeCommit(value: string | undefined): string | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed === UNKNOWN_COMMIT) return null;
  return trimmed;
}

/**
 * 信封 → 交付事实（判据的输入形状）。
 *
 * why 内容级给 `true` 而不是 null：信封里的事实是**读出来的**（工作区里有 N 个未提交改动 /
 *   分支长过了提交）⇒ 不是「判不了」，是「有内容」；给 null 会让内容级那把尺退化成判不了。
 *   门禁判红码（`gateFailureCode`）不在信封里 —— 判死那一刻**没跑过复核**，判不了就是判不了。
 */
export function failedDeliveryFactsFromEnvelope(envelope: FailedDeliveryEnvelope): FailedDeliveryFacts {
  const hasChanges = envelope.dirtyPaths > 0 || envelope.state === 'formed';
  return {
    state: envelope.state,
    headCommit: envelope.headCommit,
    gateFailureCode: null,
    hasContent: hasChanges ? true : null,
    workspaceHasChanges: envelope.dirtyPaths > 0,
  };
}

/**
 * 失败原因 → 交付事实（便捷口：解码 + 还原一步到位）。
 *
 * why 有这层便捷口：三个消费面（app 侧 task-service 的终态分支 / gateway 回报面 /
 *   任何只看失败原因的地方）要的形状一样 ⇒ 一处实现，别各写一遍解码。
 * 拿不到信封（老失败原因 / 没这条事实）⇒ null = **判不了**（不是「零交付」）。
 */
export function failedDeliveryFactsFromFailureOutput(
  output: string | null | undefined
): FailedDeliveryFacts | null {
  const envelope = decodeFailedDeliveryEnvelope(output);
  return envelope ? failedDeliveryFactsFromEnvelope(envelope) : null;
}
