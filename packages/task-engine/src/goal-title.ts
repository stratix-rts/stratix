/**
 * 目标标题推导（@since task_267）：任务看板正面短标题的**唯一一份实现**。
 *
 * why 放在包里：任务看板（HUD）此前自己写了一份推导规则，服务端又需要同一份规则
 *   把库行的需求全文折成信封里的目标标题 —— 两份实现迟早漂移，短标题就会在
 *   「服务端算的」和「看板自己算的」之间不一致。这里放一份纯函数，两边都调它。
 *
 * why 是纯函数而不是摘要生成：看板是只读投影，标题必须能从原文机械推导，不能凭空编造。
 */

/** 短标题长度上限（按码位计，不是 UTF-16 单元）。 */
export const GOAL_TITLE_MAX = 80;

/** 行首记号：连续的 # / > / - / *，以及「数字 + . 或 、」。循环剥掉这些记号。 */
const TITLE_MARKER = /^(?:#+|>+|-+|\*+|\d+[.、])\s*/;

/**
 * 行首方括号全大写记号，如 `[STRATIX_TEAM_PLAN]`。
 *
 * why 要剥：这是机器/队伍标签，不是需求本身，留在短标题里既占宽度又没有信息量。
 * 只认「方括号 + 全大写字母数字下划线」的形态，避免误伤 `[TODO]` 这类正文内容。
 */
const TITLE_BRACKET_MARKER = /^\[[A-Z][A-Z0-9_]{1,40}\]\s*/;

/** 句末标号：标题在第一个句末标号之前截断（标号本身不保留）。 */
const TITLE_SENTENCE_END = /[。！？!?]/;

/**
 * 行首 Markdown 标题记号（ATX heading）：一或多个 # 后接空白，或整行恰好只有 #（如 `###`）。
 *
 * why 单独认它（@since task_1797199111114_3，owner 2026-12-07 21:43 拍板口径）：
 * stratix_task_assign 带 title 时落库形态是「# <标题> + 空行 + prompt 原文」，首行就是标题 ——
 * 这种需求全文的首行走**逐字分支**：只剥行首 # 记号与首尾空白，句末标号、行内记号
 * （> - * 数字. 、`[大写标签]`）一律保留，超长截断也不追加省略号（样式侧 CSS
 * text-overflow 负责）；剥完为空（整行只有 #）时沿用下方回退分支，行为与现状一致。
 */
const TITLE_HEADING_MARKER = /^#{1,}\s/;
const TITLE_HEADING_ONLY = /^#+$/;

/**
 * 从需求全文推导卡片正面用的短标题（渐进披露：正面只放标题，全文放详情）。
 *
 * 规则按顺序：取第一条非空行 →
 * - 首行是 Markdown 标题（行首一或多个 # 后接空白，或整行只有 #）：逐字分支 ——
 *   只剥行首 # 记号与首尾空白，不做句末标号截断、不剥其它行首记号；按码位超长截到
 *   limit，**不追加**省略号；剥完为空则落到下方回退分支。
 * - 否则（现行规则，一字不改）：反复剥掉行首记号 → 在第一个句末标号之前截断 →
 *   超长按码位截到 max 并追加省略号 → 结果为空则回退到需求全文前 max 字。
 *
 * 需求全文本身是空白就返回空串（绝不用空白当标题）。
 *
 * @param goal 需求全文（任务的原始 prompt）。
 * @param max 长度上限；不是正整数时按 GOAL_TITLE_MAX 处理。
 */
export function deriveGoalTitle(goal: string, max: number = GOAL_TITLE_MAX): string {
  const limit = Number.isInteger(max) && max > 0 ? max : GOAL_TITLE_MAX;
  const line = goal.split('\n').find((item) => item.trim().length > 0)?.trim() ?? '';
  if (TITLE_HEADING_MARKER.test(line) || TITLE_HEADING_ONLY.test(line)) {
    // Markdown 标题逐字分支：只剥行首 # 记号与空白，其余原样保留。
    const heading = line.replace(/^#+\s*/, '').trim();
    if (heading.length > 0) {
      const chars = Array.from(heading);
      return chars.length > limit ? chars.slice(0, limit).join('') : heading;
    }
    // 整行只有 # 记号（如 `###`）：剥完什么都不剩，落到下方回退分支，行为与现状一致。
  } else {
    let text = line;
    let previous = '';
    while (text !== previous) {
      previous = text;
      text = text.replace(TITLE_MARKER, '').replace(TITLE_BRACKET_MARKER, '').trim();
    }
    const sentenceEnd = text.search(TITLE_SENTENCE_END);
    if (sentenceEnd >= 0) text = text.slice(0, sentenceEnd).trim();
    if (text.length > 0) {
      const chars = Array.from(text);
      return chars.length > limit
        ? `${chars.slice(0, limit).join('')}…`
        : text;
    }
  }
  // 剥完记号后什么都不剩（如正文只有一个 '-'、标题行只有 '###'）：回退到需求全文，绝不编造。
  // 需求全文本身只有空白时没有可回退的标题 —— 如实给空串，不拿空白充数。
  if (goal.trim().length === 0) return '';
  const fallback = Array.from(goal);
  return fallback.length > limit
    ? `${fallback.slice(0, limit).join('')}…`
    : goal;
}
