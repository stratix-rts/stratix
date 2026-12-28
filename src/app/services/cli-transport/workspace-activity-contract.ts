/**
 * 文件职责：**工作区活动证据的零依赖契约形状**（@since task_1798415958456_27 · R2 返修）。
 *
 * ============ 为什么单独一个文件 ============
 * 失联探测的两个新端口——「工作区进展计入活动」（需求①）与「判死后进程真停」（需求②）——
 *   都要跨层传递**纯事实**：`task-service`（执行环，握执行现场）⇄ `boot`（网关装配层，
 *   握失联探测与判死处置）。契约形状若从实现文件里 import，装配层就得拖进执行环的
 *   整条依赖图；本文件**零 import** ⇒ 谁都能安全引（与 index.ts 的「客户端静态图干净」
 *   纪律同款，参考 cli-transport 既有按类型拆文件先例）。
 *
 * 口径：本文件只有**类型与文档**——没有逻辑、没有 IO、没有状态。
 */

// ============================================================================
// 需求①：工作区活动事实（运行中任务此刻的工作区坐标）
// ============================================================================

/**
 * 一条运行中任务的**工作区活动事实**（读口回执；只读事实，不含任何裁决）。
 *
 * why 需要它：失联探测的①级活动台账此前只认执行体输出 ⇒ 工具调用阶段（读文件 /
 *   跑测试 / git 提交）的真进展不可见 ⇒ 静默干活的 worker 满 600s 被 idle_timeout 误杀
 *   （事故：最后输出 05:36:14，提交作者时间 05:48:05，而失联探测在 05:46:34 判死）。
 *   要判「工作区有进展」就得知道工作区在哪、主进程是谁——只有执行环握着那把租约与 pid。
 */
export interface TaskWorkspaceActivityFacts {
  /**
   * 任务 worktree 的绝对路径（`<dataDir>/task-workspaces/<taskId>/worktree`）；
   * null = 本轮没挂载工作区（普通聊天 / 隔离租约缺席）⇒ git 类信号无证据，pid 信号仍可用。
   */
  readonly workspacePath: string | null;
  /**
   * 本轮 CLI 主进程的 pid（观测到才给；拉起即失败 / 还没绑上 ⇒ null —— **不编造**）。
   */
  readonly pid: number | null;
}

/** 一次「受理执行体中止」的结局（需求②：判死后真停的受理回执）。 */
export interface TaskExecutionAbortOutcome {
  /**
   * true = **本进程确有执行现场**，已受理中止（abort ⇒ transport 杀整棵树）；
   * false = 没有现场（任务不在 / 已终态收尾 / 本进程没接过这单）——**不假装停了**。
   */
  readonly ok: boolean;
  /** 受理时记录的主进程 pid（没观测到 ⇒ null；取证用）。 */
  readonly pid: number | null;
  /** 一行人话（停了 / 为什么没停），留证用。 */
  readonly detail: string;
}

/** 「判死后等进程退出」的等待回执（需求②：停不掉时如实留痕，不伪造已停）。 */
export interface TaskExecutionVerdictOutcome {
  /** true = 在等待预算内观测到主进程退出（proc 事实）；false = 到界仍活着。 */
  readonly exited: boolean;
  /** 主进程 pid（没观测到 ⇒ null）。 */
  readonly pid: number | null;
  /** 实际等待时长（ms；pid 为 null ⇒ 0）。 */
  readonly waitedMs: number;
  /** 一行人话（等到了 / 到界仍活着 = 宣判后仍有写入的证据链一环）。 */
  readonly detail: string;
}
