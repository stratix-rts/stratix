"use strict";
/**
 * 目标标题推导（@since task_267）：任务看板正面短标题的**唯一一份实现**。
 *
 * why 放在包里：任务看板（HUD）此前自己写了一份推导规则，服务端又需要同一份规则
 *   把库行的需求全文折成信封里的目标标题 —— 两份实现迟早漂移，短标题就会在
 *   「服务端算的」和「看板自己算的」之间不一致。这里放一份纯函数，两边都调它。
 *
 * why 是纯函数而不是摘要生成：看板是只读投影，标题必须能从原文机械推导，不能凭空编造。
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.GOAL_TITLE_MAX = void 0;
exports.deriveGoalTitle = deriveGoalTitle;
/** 短标题长度上限（按码位计，不是 UTF-16 单元）。 */
exports.GOAL_TITLE_MAX = 80;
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
 * 从需求全文推导卡片正面用的短标题（渐进披露：正面只放标题，全文放详情）。
 *
 * 规则按顺序：取第一条非空行 → 反复剥掉行首记号 → 在第一个句末标号之前截断 →
 * 超长按码位截到 max 并追加省略号 → 结果为空则回退到需求全文前 max 字 →
 * 需求全文本身是空白就返回空串（绝不用空白当标题）。
 *
 * @param goal 需求全文（任务的原始 prompt）。
 * @param max 长度上限；不是正整数时按 GOAL_TITLE_MAX 处理。
 */
function deriveGoalTitle(goal, max = exports.GOAL_TITLE_MAX) {
    const limit = Number.isInteger(max) && max > 0 ? max : exports.GOAL_TITLE_MAX;
    const line = goal.split('\n').find((item) => item.trim().length > 0)?.trim() ?? '';
    let text = line;
    let previous = '';
    while (text !== previous) {
        previous = text;
        text = text.replace(TITLE_MARKER, '').replace(TITLE_BRACKET_MARKER, '').trim();
    }
    const sentenceEnd = text.search(TITLE_SENTENCE_END);
    if (sentenceEnd >= 0)
        text = text.slice(0, sentenceEnd).trim();
    if (text.length > 0) {
        const chars = Array.from(text);
        return chars.length > limit
            ? `${chars.slice(0, limit).join('')}…`
            : text;
    }
    // 剥完记号后什么都不剩（如正文只有一个 '-'）：回退到需求全文，绝不编造。
    // 需求全文本身只有空白时没有可回退的标题 —— 如实给空串，不拿空白充数。
    if (goal.trim().length === 0)
        return '';
    const fallback = Array.from(goal);
    return fallback.length > limit
        ? `${fallback.slice(0, limit).join('')}…`
        : goal;
}
