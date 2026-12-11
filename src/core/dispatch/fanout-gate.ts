/**
 * 文件职责：**扇出闸**（SAC W1，PLATFORM-DESIGN §3.4）—— 任务树深度上限与每层并发上限的判定纯模块。
 *   任务树无限扇出会烧钱失控（外部实证：codex 标重复未修、claude-code 全失败仍烧钱）：超限的入队被拦
 *   （拦下的调用回 `fanout_blocked`，并发一份副驾事件包），副驾裁决砍枝或提额。
 * 输入：checkFanout —— 父节点的树事实（深度 / 活跃兄弟数）+ 生效上限；resolveFanoutLimits ——
 *   调度策略（A2 的 DispatchPolicy 的最小结构形状）与任务的池提示。
 * 输出：FanoutDecision（放行 / 拦截 + 撞的是哪条上限）；生效上限（逐池覆盖缺省值）。
 * 禁止事项：
 *   1. import 任何东西、碰 IO / 时钟 / 随机 —— 判定是纯函数（core 零 IO 铁律 LAW-2）；同样的输入必得同样的结论；
 *   2. 在这里发事件 / 抛 MCP 错误 —— 拦下之后怎么报（错误码 / 事件包）是调用方（入队口）的事；
 *   3. 第二处深度 / 兄弟数的算法 —— 入队口（MCP 工具层与 core 入队分支）都经 fanoutTreeFacts 取事实，
 *      各自手数一遍迟早两边结论分叉。
 *
 * 上限口径（PLATFORM-DESIGN §3.4，owner 确认的缺省值）：
 *   - 深度：树最多 maxDepth 层（program → wave → task 是缺省 3 的三层）—— 新节点将落在
 *     depthOfParent + 1 层，那一层号 > maxDepth 才拦（= maxDepth 放行，刚好用满预算）；
 *   - 每层并发：一个父节点下最多 maxFanoutPerLevel 个**活跃**子节点 —— 已有 activeSiblingsOfParent 个时
 *     再来一个就是 maxFanoutPerLevel + 1 > 上限，所以「既有个数 ≥ 上限」就拦（放行后恰好不超）。
 *   终态节点不占并发额度（收尾的活不再烧钱），但**算深度**（树的形状是结构事实，不随相位变）。
 *
 * @since SAC W1
 */

/* ------------------------------------------------------------------ *
 * 上限与判定（合同 API，逐字）
 * ------------------------------------------------------------------ */

/** 扇出闸的一组上限：树深上限与单个父节点下的活跃子节点上限。 */
export interface FanoutLimits {
  readonly maxDepth: number;
  readonly maxFanoutPerLevel: number;
}

/** 缺省上限（PLATFORM-DESIGN §3.4，owner 已确认；逐池可在调度策略里覆盖）。 */
export const DEFAULT_FANOUT_LIMITS: FanoutLimits = { maxDepth: 3, maxFanoutPerLevel: 8 };

/** 判定结论：放行；或拦截 —— 撞的是哪条上限（depth / fanout）与那条上限的值。 */
export type FanoutDecision =
  | { readonly action: 'allow' }
  | { readonly action: 'block'; readonly reason: 'depth' | 'fanout'; readonly limit: number };

/** 父节点的树事实：父节点在第几层（根 = 0）、它名下已有几个活跃子节点。 */
export interface FanoutTreeFacts {
  readonly depthOfParent: number;
  readonly activeSiblingsOfParent: number;
}

/**
 * 扇出闸判定：往 depthOfParent 层的父节点下再挂一个子节点，放不放。
 * - 深度先判：新节点将落在第 depthOfParent + 1 层，超过 maxDepth ⇒ block('depth')（拦下时
 *   limit 报的是深度上限 maxDepth）；深度没超再看并发；
 * - 并发：父节点下已有 activeSiblingsOfParent 个活跃子节点，≥ maxFanoutPerLevel ⇒
 *   block('fanout')（limit 报的是并发上限 maxFanoutPerLevel）。
 * 边界：深度 = maxDepth 的父节点下挂子节点会被拦（子节点会到 maxDepth + 1 层）；父节点在
 * maxDepth - 1 层时放行（子节点恰好第 maxDepth 层）。兄弟 = maxFanoutPerLevel - 1 时放行
 * （放行后恰 maxFanoutPerLevel 个）；= maxFanoutPerLevel 时拦。
 */
export const checkFanout = (
  tree: { readonly depthOfParent: number; readonly activeSiblingsOfParent: number },
  limits: FanoutLimits
): FanoutDecision => {
  if (tree.depthOfParent + 1 > limits.maxDepth) {
    return { action: 'block', reason: 'depth', limit: limits.maxDepth };
  }
  if (tree.activeSiblingsOfParent >= limits.maxFanoutPerLevel) {
    return { action: 'block', reason: 'fanout', limit: limits.maxFanoutPerLevel };
  }
  return { action: 'allow' };
};

/* ------------------------------------------------------------------ *
 * 树事实：从世界态的 missions / tasks 取父节点的深度与活跃兄弟数
 * ------------------------------------------------------------------ */

/** 深度回溯要用的任务树节点（WorldState.missions 的最小结构形状）。 */
export interface FanoutTreeMission {
  readonly id: string;
  readonly parentId?: string | null;
}

/** 活跃兄弟计数要用的任务（WorldState.tasks 的最小结构形状）。 */
export interface FanoutTreeTask {
  readonly missionId?: string | null;
  readonly status: string;
}

/** 终态任务相位（收尾的活不占并发额度 —— 与 core/task 的 machine 同一张词表）。 */
const TERMINAL_TASK_STATUSES: ReadonlySet<string> = new Set(['completed', 'failed', 'cancelled']);

/**
 * 一条任务（编组任务）在任务树里的深度：根任务（没有 parentId）= 0，子任务 = 父深度 + 1。
 * id 不在名册里、链断了（parentId 指着不存在的任务）或成环 ⇒ null（调用方据此不设闸 ——
 * 数不出来的深度不拿来拦人；结构性坏档另有校验口管）。
 * 防环：链上节点最多走 missions.length 步（再多必有环）；终态与否不影响深度（深度是结构事实）。
 */
export function missionTreeDepth(
  missions: readonly FanoutTreeMission[],
  missionId: string
): number | null {
  const byId = new Map(missions.map((mission) => [mission.id, mission]));
  let current = byId.get(missionId);
  if (!current) return null;
  let depth = 0;
  let hops = missions.length;
  while (hops > 0) {
    hops -= 1;
    const parentId = current.parentId;
    if (parentId === undefined || parentId === null || parentId === '') return depth;
    const parent = byId.get(parentId);
    if (!parent) return null; // 链断了：父 id 指着不存在的任务（坏档不猜）
    depth += 1;
    current = parent;
  }
  return null; // 走满 missions.length 步还没到根 = 环
}

/**
 * 父节点下的**活跃**子任务数：挂在 missionId 名下、相位还没收尾的任务条数
 * （入队式与派单式都算 —— 兄弟看的是「这条父任务名下还有几件在烧钱的活」，不看它从哪个口进来的）。
 */
export function activeFanoutSiblings(tasks: readonly FanoutTreeTask[], missionId: string): number {
  let count = 0;
  for (const task of tasks) {
    if (task.missionId === missionId && !TERMINAL_TASK_STATUSES.has(task.status)) count += 1;
  }
  return count;
}

/**
 * 入队口的树事实：新任务将挂在 missionId 名下 —— 父节点的深度与它名下已有的活跃子任务数。
 * 父任务不存在（或深度数不出来）⇒ null（调用方不设闸：存在性先验在扇出闸之前，正常路径到不了 null）。
 */
export function fanoutTreeFacts(
  missions: readonly FanoutTreeMission[],
  tasks: readonly FanoutTreeTask[],
  missionId: string
): FanoutTreeFacts | null {
  const depthOfParent = missionTreeDepth(missions, missionId);
  if (depthOfParent === null) return null;
  return { depthOfParent, activeSiblingsOfParent: activeFanoutSiblings(tasks, missionId) };
}

/* ------------------------------------------------------------------ *
 * 生效上限：调度策略的逐池覆盖
 * ------------------------------------------------------------------ */

/**
 * 调度策略里的扇出闸段（DispatchPolicy.fanout 的形状 —— 可选段：不写 = 用 DEFAULT_FANOUT_LIMITS）。
 * maxDepth / maxFanoutPerLevel 必填（写了 fanout 就把缺省值写全，不做半截覆盖）；byPool 逐池整组覆盖。
 * 形状在此声明一份，core/dispatch-policy 的类型经 import 引用（契约单一事实源，LAW-5）。
 */
export interface FanoutPolicyFanout {
  readonly maxDepth: number;
  readonly maxFanoutPerLevel: number;
  /** 池名 → 该池的上限整组覆盖；没列的池用 maxDepth / maxFanoutPerLevel。 */
  readonly byPool?: Readonly<Record<string, FanoutLimits>>;
}

/** 策略的最小结构形状（DispatchPolicy 满足它；不 import 策略类型 —— 判定模块保持零依赖）。 */
export interface FanoutPolicySource {
  readonly fanout?: FanoutPolicyFanout;
}

/** 只认自有键（池名虽经校验，取值口径与 core/dispatch-policy 一致：不走原型链）。 */
function hasOwn(record: Readonly<Record<string, FanoutLimits>>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/**
 * 一次入队生效的扇出上限（A2 风格的策略读取口）：策略没带 fanout 段 ⇒ DEFAULT_FANOUT_LIMITS；
 * 带了 ⇒ 用它的 maxDepth / maxFanoutPerLevel 当基线，再按任务的池提示逐池覆盖 ——
 * 提示**按序**找第一个在 byPool 里有覆盖的池（提示次序 = 池偏好次序，与 match 的 hint 口径一致）；
 * 没有提示或提示都没覆盖 ⇒ 基线。上限值不做合法性兜底（策略过校验才到得了这里 —— 缺字段不补缺省）。
 */
export function resolveFanoutLimits(
  policy: FanoutPolicySource | null | undefined,
  poolHints?: readonly (string | null | undefined)[]
): FanoutLimits {
  const section = policy?.fanout;
  const base: FanoutLimits = section
    ? { maxDepth: section.maxDepth, maxFanoutPerLevel: section.maxFanoutPerLevel }
    : DEFAULT_FANOUT_LIMITS;
  const byPool = section?.byPool;
  if (!byPool) return base;
  for (const hint of poolHints ?? []) {
    if (typeof hint === 'string' && hint !== '' && hasOwn(byPool, hint)) return byPool[hint];
  }
  return base;
}
