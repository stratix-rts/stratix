/**
 * 文件职责：提示词模板正文（章程 / 剧本）的形状判据（调度代码化 A0）—— 非空白、不超码点上限。
 * 输入：未知 JSON 值、码点上限。
 * 输出：是不是一段合法的模板正文。
 * 禁止事项：
 *   1. 在这里 trim 正文 —— 提示词的缩进与换行是作者的事，这里只判「有没有、够不够短」；
 *   2. 把码点计数导出成 `countCodePoints` —— 那是 MCP 侧 `src/stratix-gateway/mcp/args.ts` 的契约名，
 *      core 里再导出一份同名函数会被架构铁律 LAW-5（契约单一事实源）判成「第二处独立定义」。
 *      本文件只导出 `isTemplateText`，计数在文件内私有；registry.ts 与 patch.ts 共用这一个判据，
 *      不各自再写一份。
 *
 * 设计背景：research/designs-2026-12-09/sac/DESIGN.md §4.5（章程 + 剧本）。
 */

/** 码点数（长度上限一律按码点算，与 MCP 侧 schema / handler 同一把尺子）。 */
function countTextCodePoints(text: string): number {
  return [...text].length;
}

/** 模板正文：非空白、不超码点上限的字符串。 */
export function isTemplateText(value: unknown, maxCodePoints: number): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    countTextCodePoints(value) <= maxCodePoints
  );
}
