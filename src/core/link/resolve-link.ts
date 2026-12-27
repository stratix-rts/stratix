/**
 * 文件职责：**工作链判定器**（SAC E16 · 会话衔接，PLATFORM-DESIGN §6.4）—— 泵每次派单前做链判定，
 *   三分支：CONTINUE（同任务同思路，续链上的会话）/ REAPPROACH（关链开新链：换思路或连续无果）/
 *   FRESH（无链，交给 E14 的池级决策器决定 reuse / fork / cold）。
 *   纯函数，无 IO，输入输出全显式 —— 与 core/dispatch/session-reuse.ts（E14 池级决策器）同款纪律。
 * 输入：任务的在档链（含已关的；判定只挑 open）+ 本单的动作（taskId + 思路指纹 + 可选的本轮分数）+
 *   终止判据的轮数（REWORK_KILL_ROUNDS，缺省 {@link DEFAULT_KILL_ROUNDS}）。
 * 输出：{@link LinkDecision} 三分支之一。
 * 禁止事项：
 *   1. 在这里读环境 / 文件 / 时钟 / 生成随机数 —— 链记录、分数、时刻全由调用方给全（本文件可全量单测）；
 *   2. 在这里落账 —— 判定只产出决策；链记录的推进 / 关闭 / 开链由调用方按决策写（落账点在结算位）；
 *   3. 猜思路指纹 —— 指纹是方案文本的哈希，由调用方用 {@link approachFingerprintOf} 算好带来；
 *      angle-change 的结构化来源是**调用方显式声明**（评审换批次、副驾裁换角度时传不同指纹即可，
 *      模型不猜 —— 合同原文）；
 *   4. 动 goal 状态机 —— 链的 approach 指纹输入将来可来自 goal 版本，本切片用方案文本哈希；
 *      E15 的爬山相位（GOAL_PHASES）与本文件的链状态（LINK_STATES）是两套词表，零交集。
 *
 * ============ 模型（合同，designs-2026-12-09/sac/specs/E16-session-linkage.md）============
 * 一次班次结束后，会话里沉淀两类东西：
 *   - **任务资产**：对这条链的后续步骤有用的私有上下文（做过的决定、走过的弯路、隐含约束）——
 *     评审意见包只能给结论给不出推理路径，外部不可重建；
 *   - **思路包袱**：同一思路的惯性、锚定、过时假设 —— 对延续这条思路的下一步是资产，
 *     对换一条思路的下一步是纯包袱。
 * 会话保留与否，取决于下一动作属于哪种衔接 —— 这就是全部逻辑。判定顺序见 {@link resolveLink}。
 *
 * @since SAC E16（工作链会话衔接）。
 */

import { isLinkState, LINK_STATES, type LinkState, type TaskLinkRecord } from '@stratix-rts/task-engine';

// ============================================================================
// 形状（合同面）
// ============================================================================

/**
 * 判定器的链输入视图（合同形状）。{@link TaskLinkRecord}（落账记录）结构兼容它：
 * 多出的 createdAt / closedAt 不影响判定，落账记录可直接传入。
 */
export interface OpenLink {
  readonly linkId: string;
  /** 链挂在任务上（v1；program 级是后续）。 */
  readonly taskId: string;
  /** 思路指纹（方案文本的哈希）。 */
  readonly approachFingerprint: string;
  /** 复用的会话 id；还没有 = 链刚开，衔接按 fresh 处理并注明。 */
  readonly sessionId?: string;
  /** 每轮分数。 */
  readonly scoreHistory: readonly number[];
  readonly rounds: number;
  /** 链状态（判定只挑 `open`；stalled / closed 是历史，不参与衔接）。 */
  readonly state: LinkState;
}

/** 本单的动作（调用方在派单前拼好带来）。 */
export interface LinkAction {
  readonly taskId: string;
  /** 本单的思路指纹（方案文本的哈希；与在档链不同 = 调用方显式声明换角度）。 */
  readonly approachFingerprint: string;
  /** 本轮分数（有分数信号时 —— 上一完结轮的打分；没有 = 无客观失效信号，判据 1 不看）。 */
  readonly score?: number;
}

/**
 * 链判定结果（合同三分支）。
 * `fresh` 的 `note` 是合同「没有 sessionId 的链按 fresh 处理**并注明**」的落点：判 fresh 的
 * 具体原因（无链 / 链上还没有会话凭证），调用方原样进决策日志。其余两个变体与合同逐字一致。
 */
export type LinkDecision =
  | { readonly action: 'continue'; readonly linkId: string; readonly sessionId: string }
  | { readonly action: 'reapproach'; readonly closedLinkId: string; readonly reason: 'stalled' | 'angle-change' }
  | { readonly action: 'fresh'; readonly note?: string };

/** REWORK_KILL_ROUNDS 的缺省值（合同：连续 2 轮无提升才关链 —— owner 2026-12-10 16:44 定案）。 */
export const DEFAULT_KILL_ROUNDS = 2;

// ============================================================================
// 工具：思路指纹（方案文本的哈希）
// ============================================================================

/**
 * 思路指纹（**纯函数**，FNV-1a 32 位，定长 8 位 hex）：方案文本 → 稳定摘要。
 * 只求「同文本同值、异文本几乎必异值」—— 指纹是比对键，不是密码学摘要。
 * 「方案文本」v1 = 任务的合同文本（`task.spec?.text ?? task.prompt`，同任务跨轮稳定；
 * wake prompt 里的票 id / 密钥每单都换，**不能**进指纹，否则每单都是 angle-change）。
 */
export const approachFingerprintOf = (text: string): string => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
};

// ============================================================================
// 工具：链记录的推进（结算位落账用；判定本身不写，调用方按决策推进）
// ============================================================================

/**
 * 推进一条 open 链（**纯函数**，结算位用）：轮数 +1；给了有限分数就追加进分数史
 * （没有分数信号的轮不追加 —— 判据只在有分数时看，史与轮数不必等长）。
 * 分数出界不管（打分方的归一在打分侧，这里只收「是不是有限数」这一个形状问题）。
 */
export const advanceLinkRound = (link: TaskLinkRecord, score: number | undefined): TaskLinkRecord => {
  const finite = typeof score === 'number' && Number.isFinite(score);
  return {
    ...link,
    rounds: link.rounds + 1,
    scoreHistory: finite ? [...link.scoreHistory, score as number] : link.scoreHistory,
  };
};

// ============================================================================
// 判定
// ============================================================================

/** killRounds 归一：非有限 / <1 的值按缺省跑（调用方传歪了不放大成「永不关链」或「一轮就杀」）。 */
const normalizeKillRounds = (killRounds: number): number =>
  typeof killRounds === 'number' && Number.isFinite(killRounds) && killRounds >= 1
    ? Math.floor(killRounds)
    : DEFAULT_KILL_ROUNDS;

/** 本轮分数归一：非有限数 = 没有分数信号（fail-silent，判据 1 跳过 —— 与「没给分数」同口径）。 */
const normalizeScore = (score: number | undefined): number | undefined =>
  typeof score === 'number' && Number.isFinite(score) ? score : undefined;

/**
 * 终止判据（判据 1 · 客观失效）：分数史尾部连续 `killRounds` 轮无提升。
 * 「无提升」= 不高于此前所有轮的最高分（爬山语义：严格更优才算提升，与 E15 的 accept 判据同口径）；
 * 「本轮 score 不高于前高」即尾部队列的最后一项，已含在这条判据里。
 * 史长不足 `killRounds + 1`（连一个「前高」都凑不齐）⇒ 不算 stalled。
 */
const tailIsStalled = (history: readonly number[], killRounds: number): boolean => {
  if (killRounds < 1) return false;
  if (history.length < killRounds + 1) return false;
  let runningMax = -Infinity;
  for (const value of history.slice(0, history.length - killRounds)) {
    if (value > runningMax) runningMax = value;
  }
  for (const value of history.slice(history.length - killRounds)) {
    if (value > runningMax) return false; // 尾部里有提升 ⇒ 邻域还没耗尽
    // 尾部无提升的值 ≤ runningMax，不抬高前高（下一轮仍与同一前高比）。
  }
  return true;
};

/**
 * 链判定（**纯函数**）。判定顺序即合同，自上而下短路：
 *   1. 找 taskId 匹配的 **open** 链（并存取最新：多条 open 时取数组序最后一条 —— 调用方按
 *      创建次序追加）；找不到 ⇒ `fresh`（交给 E14 池级决策器）；
 *   2. 找到了但 approachFingerprint 不同 ⇒ 调用方显式声明换角度：关旧链（state=closed）⇒
 *      `reapproach(angle-change)`；
 *   3. 同思路：看终止判据 —— 有分数信号且尾部连续 `killRounds` 轮无提升 ⇒ 关旧链
 *      （state=stalled）⇒ `reapproach(stalled)`；
 *   4. 否则（无分数信号 / 尾部还有提升）⇒ `continue`（沿用链上的 sessionId）；
 *      链上还没有 sessionId ⇒ 按 `fresh` 处理并注明（note）—— 没有可续的会话凭证，
 *      这条 fresh 交 E14 走池级决策，链记录保留（结算时会回填 sessionId）。
 */
export const resolveLink = (
  links: readonly OpenLink[],
  action: LinkAction,
  opts: { readonly killRounds: number }
): LinkDecision => {
  const killRounds = normalizeKillRounds(opts.killRounds);
  const score = normalizeScore(action.score);

  // 1. 找 taskId 匹配的 open 链（并存取最新：数组序后者覆盖前者）。
  let open: OpenLink | undefined;
  for (const link of links) {
    if (link.taskId !== action.taskId) continue;
    if (!isLinkState(link.state) || link.state !== 'open') continue;
    open = link;
  }
  if (open === undefined) {
    return { action: 'fresh', note: '无 open 链' };
  }

  // 2. 换思路：调用方显式声明（指纹不同）⇒ 关旧链开新链。
  if (open.approachFingerprint !== action.approachFingerprint) {
    return { action: 'reapproach', closedLinkId: open.linkId, reason: 'angle-change' };
  }

  // 3. 同思路：终止判据（判据 1 · 客观失效；判据 2 · 主观失效 = 这里的 angle-change 入口）。
  if (score !== undefined && tailIsStalled([...open.scoreHistory, score], killRounds)) {
    return { action: 'reapproach', closedLinkId: open.linkId, reason: 'stalled' };
  }

  // 4. 续链：沿用 sessionId；没有凭证的链按 fresh 处理并注明（链记录保留，结算回填凭证）。
  if (open.sessionId === undefined || open.sessionId.length === 0) {
    return { action: 'fresh', note: `链 ${open.linkId} 还没有会话凭证，按 fresh 处理（链记录保留）` };
  }
  return { action: 'continue', linkId: open.linkId, sessionId: open.sessionId };
};

/** 链状态词表再导出（app 层只认本模块 + task-engine 契约，别跨层 import 子文件）。 */
export { isLinkState, LINK_STATES };
export type { LinkState, TaskLinkRecord };
