/**
 * 文件职责：**plan-first 人设的判定面**（@since task-engine-extract-s2）——
 *   「这条 persona 是否声明了『先出计划，批准后执行』」的**唯一判据**。
 * 为什么落在本包（而不是留在 core/character）：任务 prompt 的拼装（buildTaskPrompt 尾部追加
 *   【工作方式】节）要用这个判定，而引擎包**不能反向依赖 core**（包内零 app/core 依赖铁律）
 *   ⇒ 判据归本包，core/character/persona.ts 改为**原样再导出**（消费方 import 路径不变）。
 *   两边各判一次必然漂移：一边追加计划指令、另一边不追加 ⇒ 审批门形同虚设。
 * 输入：persona 文本（纯字符串）。
 * 输出：是否 plan-first（布尔）。
 * 禁止事项：
 *   1. IO / 时钟 / 状态 —— 纯字符串判定；
 *   2. 改判定口径 —— 标记词只此一处（两路识别共用同一个词）。
 *
 * @since v3.25（task_049）原在 src/core/character/persona.ts。
 * @since task-engine-extract-s2 自 core/character/persona.ts 原样迁入本包（判定逐字不变：
 *   标记词与判定函数体一字未改）。
 */

/**
 * @since v3.25（task_049）plan-first 人设的特征标记。人设正文含该短语 → 该角色的任务走
 * 「先出计划，批准后执行」的审批门（app 层 task-service 据此在任务 prompt 尾部追加
 * 计划指令、并在流结束后检测挂起标记）。原定义在 core/character：它属于「persona 的语义
 * 裁决」（与 normalizePersonaPrompt 同一层），两路识别共用这一个词：
 *   ① 手写路径：用户在自由文本里写下「先出计划」（如 RULES 分节里手补一行）；
 *   ② 预设路径：persona-presets 的 plan-first 预设把含该标记的一行写进 RULES 节。
 * 选短语而不是结构标记（如某节标题）：自由文本人设没有可靠结构，字符串包含是唯一
 * 对两条路径都成立的稳定判定（与 stratix-agent 的标记节思路同源，但降为短语级）。
 */
export const PERSONA_PLAN_FIRST_MARKER = '先出计划';

/**
 * @since v3.25（task_049）纯函数：persona 是否声明了「先计划后执行」的工作方式。
 * 含 PERSONA_PLAN_FIRST_MARKER 即认定（见上：两路识别共用同一个词）。空串 / 不含 = false。
 * 导出供单测与 app 层 task-service 复用 —— 判定口径只允许这一处。
 */
export function personaPlanFirst(persona: string): boolean {
  return persona.includes(PERSONA_PLAN_FIRST_MARKER);
}
