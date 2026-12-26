/**
 * 文件职责：**session_tail 尾部的截断口径与读面解析**——
 *   把执行体自己的会话存储尾部压成一条有界的尾（截断规则），并把落库的
 *   session_tail 事件载荷解析成 core 形状（读口）。
 *   依据：reports/design/executor-capability-matrix.md §2.2（schema v1）与 §2.2.1（截断规则）。
 * 输入：尾部条目数组（执行体侧读出来的原始条目）/ 事件流（读口）。
 * 输出：有界的尾部文本 + 条数 + 截断标记；以及 session_tail 载荷的解析结果。
 * 禁止事项：
 *   1. 在 core 里读执行体的存储 —— 本模块**零 IO**（LAW-2）：读执行体存储是 app 层的活；
 *   2. 在这里解压 zstd blob —— 解压属于「读执行体存储」那一步（捕获层），本模块只处理**解压后**的文本；
 *   3. 自己改口径 —— 截断规则抄设计文档 §2.2.1，改口径先改设计文档；
 *   4. 截头留尾（把头部截掉、留下开头）—— 尾部里结论在**末尾**，截头会把结论切掉。
 *
 * ============ 截断规则（v1 口径，逐字抄 §2.2.1）============
 *   - 尾部 N 条（N = 20 缺省；env `SX_SESSION_TAIL_N` 可调 —— env 解析在 app/gateway 层，core 不读 env）；
 *   - 每条：取 type/role + 正文前 200 码点；超出截断并打 `…`；
 *   - 总长上限 8000 码点，超出再截：**从头部丢条、保尾部**。
 */

import {
  DEFAULT_SESSION_TAIL_N,
  MAX_SESSION_AUTHOR_LEN,
  MAX_SESSION_TAIL_ITEM_LEN,
  MAX_SESSION_TAIL_LEN,
  SESSION_TAIL_EVENT_TYPE,
} from './types';
import type { SessionEventView } from './types';

/** 尾部条目（执行体侧读出来的一条；type/role + 正文）。 */
export interface SessionTailItem {
  /** 条目的类型 / 角色（如 'assistant' / 'tool_use'）。 */
  readonly type: string;
  /** 条目正文。 */
  readonly text: string;
}

/** 截断后的尾部（正文 + 条数 + 是否被截）。 */
export interface SessionTailText {
  /** 尾部正文（多行，以 `\n` 分隔）。 */
  readonly text: string;
  /** 实际计入尾部的条数。 */
  readonly count: number;
  /** 是否被截断（单条截断 / 丢条 / 条数超限，任一为真即真）。 */
  readonly truncated: boolean;
}

/** session_tail 事件载荷的**读面**形状（core 形状；坏形状返回 null —— 不编造）。 */
export interface SessionTailPayload {
  /** 执行体标识。 */
  readonly executor: string;
  /** 执行体侧会话引用。 */
  readonly executorSessionRef: string;
  /** 尾部正文。 */
  readonly tail: string;
  /** 计入尾部的条数。 */
  readonly tailCount: number;
  /** 尾事件时间（执行体侧最新事件时间戳 ms）。 */
  readonly sourceTime: number;
  /** 尾部是否被截断。 */
  readonly truncated: boolean;
}

/** 按码点切串（不用 slice —— slice 按 UTF-16 单元切，会把 emoji 切成半个）。 */
function sliceCodePoints(text: string, max: number): string {
  if (max <= 0) return '';
  const points = Array.from(text);
  if (points.length <= max) return text;
  return points.slice(0, max).join('');
}

/**
 * 码点计数（**私有** —— 不导出）。
 *
 * why 不导出：core 里已经有契约名 `countCodePoints`（src/core/capability/text.ts 的注释里
 *   明确记着这条纪律：core 再导出一份同名函数会被 LAW-5「契约单一事实源」判成第二处独立定义）。
 *   本文件的计数口径与它一致（码点，不是 UTF-16 单元），但**不另立契约名**。
 */
function countTextCodePoints(text: string): number {
  return Array.from(text).length;
}

/**
 * 解析尾部条数上限（env `SX_SESSION_TAIL_N`；缺省 / 非法 ⇒ 20）。
 *
 * why 收窄到 [1, 200]：env 是外部输入，配错一个数不该让读口崩掉；
 *   上限 200 是「有界」的硬顶（尾部条数 × 单条 200 码点已经能顶到 4 万码点，
 *   再多就没法当「尾部」用了）。
 *
 * @param env env 来源（调用方注入 —— core 不读 process.env）。
 */
export function resolveSessionTailLimit(
  env: Record<string, string | undefined>,
  fallback: number = DEFAULT_SESSION_TAIL_N
): number {
  const raw = env['SX_SESSION_TAIL_N'];
  if (raw === undefined || raw.trim().length === 0) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > 200) return fallback;
  return parsed;
}

/**
 * 把尾部条目压成一条有界的尾（§2.2.1 的截断规则，逐条实现）。
 *
 * @param items 尾部条目（**从旧到新**；超出 limit 时丢**头部**、保尾部）。
 * @param options.limit 尾部条数上限（缺省 20）。
 * @param options.maxTotal 尾部总长上限（码点；缺省 8000）。
 */
export function buildSessionTailText(
  items: readonly SessionTailItem[],
  options: { readonly limit?: number; readonly maxTotal?: number } = {}
): SessionTailText {
  const limit = options.limit ?? DEFAULT_SESSION_TAIL_N;
  const maxTotal = options.maxTotal ?? MAX_SESSION_TAIL_LEN;
  if (items.length === 0) return { text: '', count: 0, truncated: false };

  // ① 条数超限：丢**头部**、保尾部（结论在末尾）。
  const kept = items.length > limit ? items.slice(items.length - limit) : items.slice();
  let truncated = kept.length !== items.length;

  // ② 单条：type/role + 正文前 200 码点，超出打 `…`。
  //   前缀（type/role）也夹长度（MAX_SESSION_AUTHOR_LEN）：它同样来自执行体侧，
  //   不夹的话一个超长的 type 就能把单条撑到 8000 码点上限之外（总长上限就形同虚设）。
  const lines = kept.map((item) => {
    const body = item.text.trim();
    const capped = sliceCodePoints(body, MAX_SESSION_TAIL_ITEM_LEN);
    const cut = countTextCodePoints(capped) < countTextCodePoints(body);
    if (cut) truncated = true;
    const rawHead = item.type.trim();
    const head = sliceCodePoints(rawHead, MAX_SESSION_AUTHOR_LEN);
    const headCut = countTextCodePoints(head) < countTextCodePoints(rawHead);
    if (headCut) truncated = true;
    const prefix = head.length > 0 ? `${head}${headCut ? '…' : ''}: ` : '';
    return `${prefix}${capped}${cut ? '…' : ''}`;
  });

  // ③ 总长超限：从**头部丢条**、保尾部（不切半条 —— 半条是残句，比少一条更难读）。
  //   长度按**码点**算（与 §2.2.1 的口径一致）—— 按 UTF-16 单元算会把 emoji 算成两个。
  let start = 0;
  while (start < lines.length - 1 && countTextCodePoints(lines.slice(start).join('\n')) > maxTotal) {
    start += 1;
    truncated = true;
  }
  const text = lines.slice(start).join('\n');
  if (countTextCodePoints(text) > maxTotal) {
    // 只剩一条还超长（单条正文已 ≤200 码点 + 前缀，不会发生；真发生了也不静默超限）。
    truncated = true;
  }

  return { text, count: lines.length - start, truncated };
}

/**
 * 解析一条 session_tail 事件的载荷（坏形状 ⇒ null —— **不编造**）。
 *
 * why 逐字段校验：读面拿到的是「库里存什么就回什么」；脏行（老版本写的、手改的）不能让
 *   整个读口炸掉，也不能被当成有内容 —— 宁可说「没有尾部」。
 */
export function parseSessionTailPayload(payload: unknown): SessionTailPayload | null {
  if (!payload || typeof payload !== 'object') return null;
  const raw = payload as Record<string, unknown>;
  const executor = raw['executor'];
  const executorSessionRef = raw['executorSessionRef'];
  const tail = raw['tail'];
  const tailCount = raw['tailCount'];
  const sourceTime = raw['sourceTime'];
  const truncated = raw['truncated'];
  if (typeof executor !== 'string' || executor.length === 0) return null;
  if (typeof executorSessionRef !== 'string') return null;
  if (typeof tail !== 'string') return null;
  if (typeof tailCount !== 'number' || !Number.isFinite(tailCount)) return null;
  if (typeof sourceTime !== 'number' || !Number.isFinite(sourceTime)) return null;
  return {
    executor,
    executorSessionRef,
    tail,
    tailCount,
    sourceTime,
    truncated: truncated === true,
  };
}

/** 读口命中的一条 session_tail（事件 + 解析后的载荷）。 */
export interface LatestSessionTail {
  readonly event: SessionEventView;
  readonly payload: SessionTailPayload;
}

/**
 * 从一条会话的事件流里挑**最新**的一条 session_tail（没有 ⇒ null）。
 *
 * why 取最新而不是全部：尾部快照是**时点事实**（读尾那一刻的样子），
 *   多条并存时旧的已被新的取代 —— 全给模型等于给同一件事的多个版本。
 */
export function pickLatestSessionTail(
  events: readonly SessionEventView[]
): LatestSessionTail | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!;
    if (event.type !== SESSION_TAIL_EVENT_TYPE) continue;
    const payload = parseSessionTailPayload(event.payload);
    if (payload) return { event, payload };
  }
  return null;
}
