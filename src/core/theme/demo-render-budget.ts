/**
 * 文件职责：**演示模式渲染预算的唯一事实源**（@since v3.5，task_1798279589320_105 / mission_1798279560016_128）。
 *
 * 背景（为什么需要这份文件）：
 *   草案要求「遵守既有渲染预算」与「回放不影响正在运行的任务与渲染预算」（盘点报告
 *   reports/demo/demo-mode-inventory-2026-12-26.md:194 逐字引草案 §1.3 / §3），
 *   盘点结论是**这份预算从来不存在** —— 硬顶散落在各文件的常量里，没有一处能回答
 *   「回放期间掉到多少帧算不合格」⇒ 那条验收当前**不可证伪**。
 *   本文件把散落的硬顶收成**一份事实源**，并给它配上**可执行的判定**（evaluateFrameBudget）。
 *
 * 输入：无（纯静态常量 + 纯函数；零 IO、零 DOM、零 import —— 与 visual-spec.ts 同纪律）。
 * 输出：DEMO_RENDER_BUDGET（预算本体）/ DEMO_AVATAR_SLOT_GRID（化身落位网格）
 *      / summarizeFrameTimes（帧时间统计）/ evaluateFrameBudget（预算判定，带原因文案）。
 * 禁止事项：
 *   1. import world / hud / phaser / 任何 DOM —— 本模块是叶子常量，谁都能引，谁都不许它引；
 *   2. 复制第二份预算 —— 门禁脚本（world 仓 scripts/demo-mode-m0-evidence.mjs）只能从这里取阈值；
 *   3. 在本模块里做「按机型分档」的推导 —— 分档是产品决策，改阈值比改推导便宜；
 *   4. 依赖运行时状态 —— 常量必须是常量，判定必须是纯函数（同一批样本必得同一结论）。
 *
 * ★ 路径口径（引用出处时必须分清两个仓 —— R2 的核心事实）：
 *   本文件落在**主仓** /home/hotjp/Work/stratix（= stratix 仓，src/core 是它的 tracked 面）；
 *   消费方（战场 / HUD / 门禁脚本）在**world 仓** /home/hotjp/Work/stratix-world
 *   （src/hud、src/world、scripts 是它的 tracked 面；src/core 被它 .gitignore:42 整体忽略，
 *   磁盘上是主仓 src/core 的物化副本 —— 真源在主仓）。
 *   故下面的出处标注用两条规矩：带 `w:` 前缀 = world 仓路径；不带前缀 = 主仓路径。
 *   （主仓 reports/demo/demo-mode-inventory-2026-12-26.md 用的是同一套 `w:` 约定。）
 *
 * ★ 为什么落在 core/theme/（与 visual-spec.ts 同层）：
 *   这份预算有**两个消费者** —— 战场/HUD 侧（读硬顶：拍数、事件条数、化身槽位、气泡节流）
 *   与门禁脚本侧（读帧时间阈值做判定）。按「通信铁律」两侧不能互相 import，
 *   而 world 只允许认识 core ⇒ 事实源必须落在两侧共用的 core —— 与色值（visual-spec.ts）、
 *   皮肤登记表（skin-registry.ts）同一处境、同一解法。
 *
 * ★ 与 visual-spec.ts 的分工（不合并的理由）：
 *   visual-spec.ts 是**色值 + 尺寸 + 时长**的事实源（Phaser 数字色 / HUD CSS 变量），
 *   它回答「长什么样、多大、多久」；本文件回答「**最多允许多少**」——
 *   两者是不同性质的一类常量（前者是规格，后者是上限），
 *   并进 visual-spec.ts 会让那份已经很长的文件再长一截、且让「预算」淹没在「规格」里。
 *   但**同一个数值不许有两份**：visual-spec.ts 的 REPLAY_METRICS 里那几个与预算同源的数
 *   （bubbleEveryN / maxEntries / slotGrid）改为引用本文件 ⇒ 一处改，处处跟着改。
 */

/**
 * 回放化身的落位网格（列 × 行）。
 *
 * 出处：src/core/theme/visual-spec.ts:1006 `slotGrid: { columns: 8, rows: 6 }`
 *      （规格钦定 8×6 = 48，见 w:src/world/objects/replay-board.ts:61）；
 *      主仓盘点报告 §2.8（reports/demo/demo-mode-inventory-2026-12-26.md:170-172）列为「散落的硬顶」。
 * 阈值依据：w:src/world/objects/replay-board.ts:17 ——「48 个格子，48 个角色以内不会挤爆」
 *      ⇒ 网格容量**就是**在场化身上限（超了就复用哈希位、角色重叠，见 slotFor 的兜底分支）。
 */
export const DEMO_AVATAR_SLOT_GRID: Readonly<{ columns: number; rows: number }> = Object.freeze({
  columns: 8,
  rows: 6,
});

/**
 * 演示模式渲染预算的字段口径（值在 DEMO_RENDER_BUDGET 里）。
 * why 单列接口：判定函数允许传入**别的**预算实例（单测里换阈值复现不同判定分支），
 * 但不允许调用方自己造一份常量表 —— 造表就是第二份真相。
 */
export interface DemoRenderBudget {
  /** 拍数上限（单个任务回放演多少拍）。 */
  readonly maxReplayBeats: number;
  /** 事件条数上限（回放时间轴最多保留多少条事件）。 */
  readonly maxEventEntries: number;
  /** 在场化身上限（同一时刻场上最多几个回放化身）。 */
  readonly maxOnStageAvatars: number;
  /** 计时器数（推进回放节拍的定时器只许有一个）。 */
  readonly timerCount: number;
  /** 气泡节流（每 N 个可冒泡事件冒一次气泡）。 */
  readonly bubbleEveryN: number;
  /** 帧时间目标档（ms/帧）—— 60fps 一帧的预算。 */
  readonly frameTimeTargetMs: number;
  /** 帧时间降级线（ms/帧）—— 超过即判不合格。 */
  readonly frameTimeDegradeMs: number;
  /** 连续掉帧上限（连续多少帧超过降级线即判不合格）。 */
  readonly consecutiveDropLimit: number;
}

/**
 * 演示模式渲染预算（**唯一事实源**）。
 *
 * why 全是上限、没有一个是「期望值」：预算回答的是「最坏能到多少、超过就不合格」，
 * 期望值归 NORTH-STAR 的性能判据管（docs/north-star/NORTH-STAR.md:291）。
 */
export const DEMO_RENDER_BUDGET: Readonly<DemoRenderBudget> = Object.freeze({
  /**
   * 拍数上限（单个任务回放演多少拍）。
   *
   * 出处：w:src/hud/components/demo-mode/demo-task-replay.ts:94 `MAX_DEMO_PROCESS_STEPS = 24`
   *      （原注释明写「避免渲染预算失控」）；主仓盘点报告 §2.8
   *      （reports/demo/demo-mode-inventory-2026-12-26.md:172）把它列为散落硬顶之一。
   * 阈值依据：过程日志先被**均匀抽样**再演出（demo-task-replay.ts:187 算预算、
   *      :195 / :202 两处 `sample(...)` 抽样），24 拍足够演完
   *      「接单 → 施工 → 验证 → 完工」四段（demo-task-replay.ts:77 的 DemoReplayStage 四态）
   *      而不撑爆预算。
   */
  maxReplayBeats: 24,

  /**
   * 事件条数上限（回放时间轴最多保留多少条事件）。
   *
   * 出处：src/core/theme/visual-spec.ts:1004 `REPLAY_METRICS.maxEntries = 600`
   *      （原注释「数据不许无限增长」）；主仓盘点报告 §2.8
   *      （reports/demo/demo-mode-inventory-2026-12-26.md:170）。
   * 阈值依据：时间轴/热力条按条目绘制（visual-spec.ts:983 heatBuckets = 96），
   *      600 条 ≈ 6 桶的密度上限，再多对观众没有信息增量，只有渲染成本。
   */
  maxEventEntries: 600,

  /**
   * 在场化身上限（同一时刻场上最多几个回放化身）。
   *
   * 出处：src/core/theme/visual-spec.ts:1006 `slotGrid` 8×6 = 48；
   *      w:src/world/objects/replay-board.ts:17「48 个格子，48 个角色以内不会挤爆」。
   * 阈值依据：化身落位用**哈希槽位 + 线性探测**（replay-board.ts:167-182 slotFor），
   *      容量用尽后的兜底是「复用哈希位、宁可重叠也不丢角色」（replay-board.ts:180-182）
   *      ⇒ 上限必须等于槽位总数，多一个就会让两个化身压在同一格上。
   */
  maxOnStageAvatars: DEMO_AVATAR_SLOT_GRID.columns * DEMO_AVATAR_SLOT_GRID.rows,

  /**
   * 计时器数（推进回放节拍的定时器只许有一个）。
   *
   * 出处：w:src/hud/components/demo-mode/demo-replay-controller.ts:2「一个计时器」，
   *      实现见同文件 :192（单次 setTimeout）与 :144-147（clearTimer 收口）；
   *      主仓盘点报告 §2.8 C（reports/demo/demo-mode-inventory-2026-12-26.md:186）列为纪律型预算。
   * 阈值依据：多个计时器 ⇒ 停表/退场时漏收 ⇒ 半路多跳一拍的幽灵推进（demo-replay-controller.ts:189-210）。
   */
  timerCount: 1,

  /**
   * 气泡节流（每 N 个可冒泡事件冒一次气泡；N=2 = 频率减半）。
   *
   * 出处：src/core/theme/visual-spec.ts:992 `bubbleEveryN = 2`（「频率减半」）；
   *      消费点 w:src/world/scenes/BattlefieldScene.ts:1477；主仓盘点报告 §2.8
   *      （reports/demo/demo-mode-inventory-2026-12-26.md:171）。
   * 阈值依据：气泡是屏幕上最吵的元素（叠在单位头顶），减半后仍能跟上叙事又不糊画面。
   */
  bubbleEveryN: 2,

  /**
   * 帧时间目标档（ms/帧）—— 60fps 一帧的预算。
   *
   * 出处：主仓盘点报告 §3.3 M1 完成判据
   *      （reports/demo/demo-mode-inventory-2026-12-26.md:239
   *      「建议目标 16.7ms / 降级线 33ms」）；同文 §3.4 待决项（:250）。
   * 阈值依据：docs/north-star/NORTH-STAR.md:291 ——「连续缩放过程中 p95 帧时间 ≤ 16.7 ms（60fps），
   *      判据先定后测」。本仓无 GPU 的软件光栅环境取不到绝对 60fps，
   *      故 16.7ms 落在**目标档**（超了记降级、不判不合格），判不合格用降级线。
   */
  frameTimeTargetMs: 16.7,

  /**
   * 帧时间降级线（ms/帧）—— 超过即判不合格（硬顶）。
   *
   * 出处：主仓盘点报告 §3.3（reports/demo/demo-mode-inventory-2026-12-26.md:239「降级线 33ms」）、
   *      §3.4（:250）；阈值锚点＝本仓回放同频：
   *      w:src/world/objects/replay-layer.ts:38 `TICK_MS = 33`（30fps 足够）
   *      与 w:src/world/objects/speech-bubble-layer.ts:44（同为 33）。
   * 阈值依据：回放化身动画的 tick 间隔本身就是 33ms ⇒ 一帧耗时超过 33ms
   *      就等于**至少丢了一个 tick**（动画变慢/跳拍），再宽就看不出「掉帧」了。
   */
  frameTimeDegradeMs: 33,

  /**
   * 连续掉帧上限（连续多少帧超过降级线即判不合格）。
   *
   * 出处：主仓盘点报告 §3.3（reports/demo/demo-mode-inventory-2026-12-26.md:239
   *      「且在办任务不掉帧」——**未给具体条数**，本条是推导值）；推导依据：
   *      w:src/world/scenes/spike/lod/lod-main.ts:43 `FRAME_BUDGET_MS = 66`
   *      （原注释「60fps 的 2 帧余量」，按 p95 判）。
   * 阈值依据：连续 2 帧超 33ms ⇒ 单次卡顿 ≥ 66ms = LOD spike 认定的帧预算上限；
   *      取 2 是「一次可感知的卡顿」与「偶发抖动」的分界。
   * why 需要它：p95 是**分布量**，少数几帧的长卡顿不一定推高 p95（burst 占比 <5% 时）
   *      ⇒ 单靠 p95 会漏掉「肉眼可见的一顿」，这条规则补上那个洞。
   */
  consecutiveDropLimit: 2,
});

/** 帧时间统计摘要（把一批帧间隔压成可比的数）。 */
export interface FrameTimeSummary {
  /** 参与统计的样本数（剔掉不可用样本后的条数）。 */
  readonly samples: number;
  /** 平均帧时间（ms）。 */
  readonly meanFrameMs: number;
  /** p95 帧时间（ms）—— 门禁的主判据。 */
  readonly p95FrameMs: number;
}

/** 渲染预算判定结果（含**为什么**判成这样的原因文案）。 */
export interface FrameBudgetVerdict extends FrameTimeSummary {
  /** 是否合格（false ⇒ 门禁必须非零退出）。 */
  readonly ok: boolean;
  /** 是否已越过目标档（超了但未过降级线 ⇒ 记降级，仍算合格）。 */
  readonly degraded: boolean;
  /** 目标档（ms/帧）。 */
  readonly targetMs: number;
  /** 降级线（ms/帧）。 */
  readonly degradeMs: number;
  /** 连续掉帧上限（帧）。 */
  readonly consecutiveLimit: number;
  /** 实测最长连续超降级线的帧数。 */
  readonly maxConsecutiveOverDegrade: number;
  /** 原因文案（不合格项在前，降级提示在后）。 */
  readonly reasons: readonly string[];
}

/**
 * 可用帧间隔：剔掉不可用样本（≤0 / 非有限）与第一帧。
 *
 * why 剔第一帧：首帧的间隔量的是「等到第一帧回调」的等待（含页面启动/布局成本），
 *   不是帧与帧之间的间隔 —— 原 world 仓 scripts/demo-mode-m0-evidence.mjs:79 同口径（filter 后 slice(1)）。
 */
export function usableFrameTimes(frameTimesMs: readonly number[]): number[] {
  return frameTimesMs.filter((value) => Number.isFinite(value) && value > 0).slice(1);
}

/**
 * 帧时间统计（p95 口径与原脚本一致：排序后取第 floor(n×0.95) 个，末位兜底）。
 */
export function summarizeFrameTimes(frameTimesMs: readonly number[]): FrameTimeSummary {
  const usable = usableFrameTimes(frameTimesMs);
  const mean = usable.reduce((sum, value) => sum + value, 0) / (usable.length || 1);
  const sorted = [...usable].sort((a, b) => a - b);
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? mean;
  return {
    samples: usable.length,
    meanFrameMs: Math.round(mean * 100) / 100,
    p95FrameMs: Math.round(p95 * 100) / 100,
  };
}

/**
 * 渲染预算判定（**纯函数** —— 同一批样本必得同一结论）。
 *
 * 判定规则（阈值全部来自 DEMO_RENDER_BUDGET，调用方不许自己再写一份）：
 *   1. p95 帧时间 > 降级线 ⇒ **不合格**（掉到 30fps 以下）；
 *   2. 连续 N 帧（> 降级线）≥ 连续掉帧上限 ⇒ **不合格**（在办任务掉帧）；
 *   3. p95 > 目标档但未过降级线 ⇒ **降级**（记下来，仍算合格）；
 *   4. 一条可用样本都没有 ⇒ **不合格**（没有证据就不许说「通过」——不落假绿）。
 */
export function evaluateFrameBudget(
  frameTimesMs: readonly number[],
  budget: Readonly<DemoRenderBudget> = DEMO_RENDER_BUDGET,
): FrameBudgetVerdict {
  const summary = summarizeFrameTimes(frameTimesMs);
  const failures: string[] = [];
  const warnings: string[] = [];

  // 连续掉帧：只看**真实帧间隔**（跳过第一帧 —— 它量的是启动等待，不是帧间隔）；
  // 采样抖动（≤0 / 非有限）算「断连」⇒ 打断连击而不是把两段卡顿连成一段。
  let streak = 0;
  let maxStreak = 0;
  for (const value of frameTimesMs.slice(1)) {
    if (Number.isFinite(value) && value > budget.frameTimeDegradeMs) {
      streak += 1;
      maxStreak = Math.max(maxStreak, streak);
    } else {
      streak = 0;
    }
  }

  if (summary.samples === 0) {
    failures.push(`没有可用帧样本（采样 ${frameTimesMs.length} 条，剔除后 0 条）—— 无证据不判通过`);
  }
  if (summary.p95FrameMs > budget.frameTimeDegradeMs) {
    failures.push(
      `p95 帧时间 ${summary.p95FrameMs}ms 超降级线 ${budget.frameTimeDegradeMs}ms`
      + `（目标档 ${budget.frameTimeTargetMs}ms，采样 ${summary.samples} 帧）`,
    );
  }
  if (maxStreak >= budget.consecutiveDropLimit) {
    failures.push(
      `连续 ${maxStreak} 帧超降级线 ${budget.frameTimeDegradeMs}ms`
      + `（上限 ${budget.consecutiveDropLimit} 帧，采样 ${summary.samples} 帧）—— 在办任务掉帧`,
    );
  }
  const degraded =
    summary.samples > 0
    && summary.p95FrameMs > budget.frameTimeTargetMs
    && summary.p95FrameMs <= budget.frameTimeDegradeMs;
  if (degraded) {
    warnings.push(
      `p95 帧时间 ${summary.p95FrameMs}ms 超目标档 ${budget.frameTimeTargetMs}ms`
      + `（未过降级线 ${budget.frameTimeDegradeMs}ms）—— 记降级`,
    );
  }

  return {
    ...summary,
    ok: failures.length === 0,
    degraded,
    targetMs: budget.frameTimeTargetMs,
    degradeMs: budget.frameTimeDegradeMs,
    consecutiveLimit: budget.consecutiveDropLimit,
    maxConsecutiveOverDegrade: maxStreak,
    reasons: [...failures, ...warnings],
  };
}
