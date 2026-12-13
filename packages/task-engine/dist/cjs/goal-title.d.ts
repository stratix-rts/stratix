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
export declare const GOAL_TITLE_MAX = 80;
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
export declare function deriveGoalTitle(goal: string, max?: number): string;
//# sourceMappingURL=goal-title.d.ts.map