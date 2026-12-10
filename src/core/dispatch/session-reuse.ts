/**
 * 文件职责：**会话复用决策器**（SAC E14 · cache-aware dispatch）—— 派单泵给 worker 起会话前，
 *   判这一单该「冷启动 / 复用上一会话 / fork 新会话」。纯函数，无 IO，输入输出全显式。
 * 输入：上一会话的登记（sessionId + 已完结任务数 + 累计产出字符粗估）+ 本单增量 brief 字符数
 *   + 冷启动头部字符估算 + 当前时刻。
 * 输出：{@link SessionReuseDecision} —— 三个动作之一。
 * 禁止事项：
 *   1. 在这里读环境 / 文件 / 时钟 —— 决策输入由调用方给全（`now` 也一样），本文件可全量单测；
 *   2. 产 `mid-task` fork —— 中态不进决策器：worker 异常退出的会话由 adapter 侧直接抹登记
 *      （下一单自然 cold），调用方只传「边界完结」的会话（合同见 docs/SAC-SESSION-REUSE.md）；
 *   3. 把决策做成有状态 —— 每次调用只看本次输入；跨拍的会话登记是 adapter 的职责。
 *
 * 缓存结构（五槽，详见 docs/SAC-SESSION-REUSE.md）：① 系统提示 ② 角色与技能 —— 冻结；
 *   ③ 任务合同 ④ 过程记录 ⑤ 收尾指令 —— 任务边界追加。复用会话让 ①② 跨任务吃 prompt cache；
 *   本决策器只回答「这一单接不接」，槽位纪律由 brief 的写法保证（adapter 只传增量）。
 */

/** 上一会话的登记（adapter 侧维护；决策器只读）。 */
export interface PrevSessionInfo {
  readonly sessionId: string;
  /** 本会话已完结任务数（认领过且已给出结局的轮次，complete / fail 都算「边界完结」）。 */
  readonly tasksDone: number;
  /** 会话累计产出字符的粗估（启发式；worker 各轮 stdout / 信封文本的字符量级）。 */
  readonly approxChars: number;
}

/** 决策输入。 */
export interface SessionReuseInput {
  /** 上一会话登记；缺省 / 未登记 ⇒ 必然冷启动。 */
  readonly prev?: PrevSessionInfo;
  /** 本单增量 brief 字符数（复用时只追加这一段；冷启动时是整份开工 prompt）。 */
  readonly incomingBriefChars: number;
  /** 冷启动头部字符数（系统提示 + 角色合同的估算；复用划算与否的基准量）。 */
  readonly coldStartChars: number;
  /**
   * 当前时刻（毫秒）。当前判定顺序用不到它 —— 为「usage 事件接上后决策输入升级」预留
   * （后续按会话闲置时长 / 票租期收紧复用条件，届时不用改调用方签名）。
   */
  readonly now: number;
}

/** 决策结果：cold = 冷启动；reuse = 续接该会话；fork = 弃旧开新（带原因）。 */
export type SessionReuseDecision =
  | { readonly action: 'cold' }
  | { readonly action: 'reuse'; readonly sessionId: string }
  | { readonly action: 'fork'; readonly reason: 'mid-task' | 'tail-growth' | 'task-cap' };

/**
 * 尾部增长的 fork 阈值（比值，无量纲）：本单增量 brief 字符数 > 冷启动头部字符数 × 此比值 ⇒ fork。
 * why：复用会话的「尾巴」（⑤ 收尾 + ③④ 累计）每任务都在长，边际成本随尾巴变大；
 *   一单的增量本身就要比重新付一次头部（①② 冻结段的缓存重算）还贵到一定比例时，
 *   fork 比复用划算。0.6 = 增量接近头部六成就别续了 —— 留 40% 余量给「尾部还会再长」。
 * 调法：模型单价越贵 / 缓存折扣越小，这个值该越小（更早 fork）；缓存折扣越大可调大。
 */
export const FORK_TAIL_RATIO = 0.6;

/**
 * 单会话任务数上限：一个会话连续完结满这个数就 fork。
 * why：字符启发式挡不住「尾巴慢性增长」（每单都不大但一直在长），任务数是硬护栏；
 *   8 = 一个工作日的量级（每单按半小时算），到点换新会话，尾部从零起算。
 * 调法：任务普遍很轻（产出短）可调大；任务普遍重（单份产出长）可调小。
 */
export const MAX_TASKS_PER_SESSION = 8;

/**
 * 会话复用判定（**纯函数**）。判定顺序即成本逻辑，自上而下短路：
 *   1. `prev` 缺失 → `cold`（没有可续的东西；第一单 / 登记被抹后都是这条路）；
 *   2. 中态（上一任务未在边界完结）**不在这里判** —— 调用方只传边界完结的会话；worker 异常退出的
 *      会话由 adapter 抹登记，`mid-task` 枚举保留给未来把中态判定上收的切片（当前无人产它）；
 *   3. `incomingBriefChars > coldStartChars * FORK_TAIL_RATIO` → `fork`（`tail-growth`）：
 *      这一单的增量本身快赶上重付一次头部了，续下去尾巴只会更长；
 *   4. `prev.tasksDone >= MAX_TASKS_PER_SESSION` → `fork`（`task-cap`）：任务数硬护栏到点；
 *   5. 其余 → `reuse`。
 * 注意 3 与 4 的次序：tail-growth 先判 —— 它是「这一单」的成本判据，task-cap 是「这一辈子」的
 *   护栏；单条决策里成本判据优先于护栏（护栏只是兜底）。
 */
export const decideSessionReuse = (input: SessionReuseInput): SessionReuseDecision => {
  const { prev } = input;
  // 1. 没有既往会话 ⇒ 必然冷启动。
  if (prev === undefined) return { action: 'cold' };
  // 3. 尾部增长：增量比头部六成还大 ⇒ fork（比复用划算）。
  if (input.incomingBriefChars > input.coldStartChars * FORK_TAIL_RATIO) {
    return { action: 'fork', reason: 'tail-growth' };
  }
  // 4. 任务数到点 ⇒ fork。
  if (prev.tasksDone >= MAX_TASKS_PER_SESSION) {
    return { action: 'fork', reason: 'task-cap' };
  }
  // 5. 其余 ⇒ 复用。
  return { action: 'reuse', sessionId: prev.sessionId };
};
