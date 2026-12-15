/**
 * 文件职责：工具返回值的 **compact 投影**（默认形态）与 **debug 全量投影**（`debug: true` 取回）。
 * 输入：工具 handler 的返回值（ToolCallResult；信封在 structuredContent，文本块是同一份信封的 JSON）。
 * 输出：投影后的 ToolCallResult（文本块与 structuredContent 仍是同一份事实）。
 * 禁止事项：
 *   1. 改信封的**形状** —— ok / error 四元组 / 错误码一个不动；投影只动**载荷里的字段**；
 *   2. 改成功失败的分型 —— isError 与 ok 同步（不能投影出"成功信封里带失败"）；
 *   3. 删掉调用方要靠它做判断的字段 —— 删的都是**可推导 / 回显**类字段（见 COMPACT_DROPPED_KEYS）；
 *   4. 在这里做业务判断 —— 投影是纯函数：同一份载荷投影两次必得同一份结果。
 *
 * why 默认投影（mcp-interface-layering-r1）：
 *   - 一条工具回执里塞着 poll 回显、null 占位与派生计数，agent 读一遍的 token 成本比读结论高得多；
 *   - 派生字段（unit_count 这类"再数一遍就有"的量）会让调用方以为它是权威口径；
 *   - 但**排障时**要全量 —— 所以留一个 `debug: true` 开关原样取回，不做两套实现。
 *
 * @since mcp-interface-layering-r1（2026-12-15）。
 */

import type { ToolCallResult } from './types';

/**
 * 投影时丢掉的字段名（顶层与嵌套同款）。
 *
 * - `poll`：回执里的"查法回显"（该调哪个工具再查一遍）—— 调用方已经知道结果了，回显只是噪音；
 * - `from_store`：状态是从库里读的还是从世界态读的 —— 内部实现细节，agent 不该据此改判断；
 * - `unit_count` / `automatic_reassign_limit`：派生量（再数一遍就有），与列表长度重复；
 * - `null` 值：占位空位（"没有" 写成 null 与不写等价）—— 一律丢键，不留空壳。
 */
export const COMPACT_DROPPED_KEYS: readonly string[] = [
  'poll',
  'from_store',
  'unit_count',
  'automatic_reassign_limit',
];

/** 纯对象判据（对象且非 null 且非数组）。 */
function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 递归投影一个值：丢 null 字段、丢回显/派生字段，数组逐项处理。 */
export function compactValue(value: unknown, depth = 0): unknown {
  if (depth > 12) return value;
  if (Array.isArray(value)) {
    let changed = false;
    const items = value.map((item) => {
      const next = compactValue(item, depth + 1);
      if (next !== item) changed = true;
      return next;
    });
    return changed ? items : value;
  }
  if (!isPlainObject(value)) return value;
  const out: Record<string, unknown> = {};
  let changed = false;
  for (const [key, item] of Object.entries(value)) {
    if (item === null || COMPACT_DROPPED_KEYS.includes(key)) {
      changed = true;
      continue;
    }
    const next = compactValue(item, depth + 1);
    if (next !== item) changed = true;
    out[key] = next;
  }
  // 没丢任何字段 ⇒ 原样返回（不复制）：载荷里没有可投影的东西时，投影不该改变对象身份
  //   （引用变了会让「同一份常量」这类事实变得不可比 —— 例如策略里的默认档位表）。
  return changed ? out : value;
}

/**
 * 投影一件工具结果（默认 compact）。
 *
 * why 从 structuredContent 出发再回填文本块：信封的文本块与结构化内容是**同一份**（envelope.ts
 *   的约定），只改一份会让两种读法的 client 拿到不一致的事实。
 */
export function compactToolResult(result: ToolCallResult): ToolCallResult {
  const structured = result.structuredContent;
  if (isPlainObject(structured)) {
    const compacted = compactValue(structured) as ToolCallResult['structuredContent'];
    return {
      ...result,
      content: result.content.map((block) =>
        block.type === 'text' ? { ...block, text: JSON.stringify(compacted) } : block,
      ),
      ...(compacted === undefined ? {} : { structuredContent: compacted }),
    };
  }
  // 没有结构化内容的老式回执：文本块若是 JSON 就投影它，不是 JSON 就原样交出（不猜内容）。
  return {
    ...result,
    content: result.content.map((block) => {
      if (block.type !== 'text') return block;
      try {
        const parsed: unknown = JSON.parse(block.text);
        if (!isPlainObject(parsed) && !Array.isArray(parsed)) return block;
        return { ...block, text: JSON.stringify(compactValue(parsed)) };
      } catch {
        return block;
      }
    }),
  };
}
