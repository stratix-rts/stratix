/**
 * 按池（agentKind）的输出事件预算下限表（@since task_1797595459003_1 · R3 返修）。
 *
 * 事故背景（task_1797584415990_20 · 拾薪 / claude-code）：显式 `max_output_events = 400`
 *   的合法长任务在实跑 1,585,803ms（≈ 26.4 分钟）后被 `output_budget_exceeded` 截杀 ——
 *   实测速率 ≈ 400 条 / 26.4 分钟 ≈ 15.1 条/分钟 ⇒ 60 分钟合法单最多 ≈ 910 条 ⇒
 *   400 的预算必然截杀合法长任务（交付 36 文件随单阵亡）。
 *
 * 口径（任务原文「按池分默认」的落点）：
 *   - **只抬显式小预算，不动既有默认**：调用方显式传了正数且低于该池下限 ⇒ 抬升到下限；
 *     「缺省不限」与「0 → DEFAULT_TASK_MAX_OUTPUT_EVENTS(10000)」两条既有默认逐字不动。
 *   - **按池登记**：只有实证过误杀的池才登记下限（当前仅 claude-code）；未登记池 /
 *     agentKind 判不出（null）⇒ 一律不抬（fail-open，不误伤未知池）。
 *   - **抬升必须留痕**：console.warn 一行（谁、从多少抬到多少）；受理回执的
 *     `max_output_events` 是落库的生效值 —— 调用方从回执就能看出实际预算。
 *   - **上限不变**：受理面的 `MAX_TASK_OUTPUT_EVENTS`（1000000）校验在前，本表不放宽它。
 *
 * why 受理面（MCP）而不是执行面（runtime）：预算是派单合同的一部分 —— 受理时定死、
 *   落库、回执回显，执行面原样强制；执行面再改值会让「回执说的」与「跑的」对不上。
 */

/** 按池的输出事件预算下限（条）。只登记实证过误杀的池；未登记池不抬。 */
export const OUTPUT_EVENT_BUDGET_FLOORS: Readonly<Record<string, number>> = {
  // claude-code：400 条 ≈ 26.4 分钟即截杀（见文件头）；下限 2000 ≈ 60 分钟合法单
  //   （≈ 910 条）的 2.2 倍余量。
  'claude-code': 2000,
};

export interface OutputEventBudgetResolution {
  /** 调用方请求值（归一后：undefined = 不限，0 已展开为默认，> 0 自定义）。 */
  readonly requested: number | undefined;
  /** 生效值（落库 / 回执显示的就是它）。 */
  readonly effective: number | undefined;
  /** 发生抬升时的原值；未抬升为 null。 */
  readonly liftedFrom: number | null;
}

/**
 * 按池裁决输出事件预算的生效值 —— 纯函数、零 IO。
 *
 * @param requested 归一后的请求值（`task.ts` 既有归一之后：undefined / 0 已展开 / 正数）
 * @param agentKind 落点单位的通道种类（按池均衡挪完单位之后的定稿值；判不出传 null）
 */
export function resolveOutputEventBudget(
  requested: number | undefined,
  agentKind: string | null,
): OutputEventBudgetResolution {
  if (requested === undefined || requested <= 0) {
    // 缺省不限（undefined）与默认展开（10000）都不在本表管辖内 —— 既有默认逐字不动。
    return { requested, effective: requested, liftedFrom: null };
  }
  const floor = agentKind === null ? undefined : OUTPUT_EVENT_BUDGET_FLOORS[agentKind];
  if (floor === undefined || requested >= floor) {
    return { requested, effective: requested, liftedFrom: null };
  }
  return { requested, effective: floor, liftedFrom: requested };
}

/** 抬升留痕的一行文案（console.warn 用）—— 纯函数，测试逐字钉住。 */
export function formatOutputEventBudgetLift(
  taskIdHint: string,
  agentKind: string,
  liftedFrom: number,
  effective: number,
): string {
  return (
    `[stratix_task_assign] 输出预算下限抬升：单位通道 ${agentKind} 的合法长任务实证需要更大预算 ` +
    `（task_1797584415990_20：400 条 ≈ 26.4 分钟即截杀），` +
    `本单（${taskIdHint}）显式传入的 ${liftedFrom} 已抬升为 ${effective}`
  );
}
