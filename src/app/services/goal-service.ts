/**
 * 文件职责：**goal 爬山循环的服务层**（SAC E15）—— 把 core/goal 的纯裁决接上证据 IO、落库与事件：
 *   ① describeGoal / proposeGoal / advanceGoal：MCP 三工具（goal_get / goal_propose / goal_advance）
 *      的服务面 —— get 只读；propose **只提案不采纳**（提案暂存，采纳权在状态机）；
 *      advance 读证据文件（门禁 gates.json + C08 verdict）→ computeGoalScore → advanceGoalRound →
 *      落库 + 轨迹 jsonl 追加一行 + 事件包；
 *   ② 泵 sink（onGateOutcome / onVerdictApplied / onRoundWithoutVerdict）：任务带 goal 且
 *      phase=climbing 时，一轮结束自动推进 —— 门禁红 / 没证据 ⇒ score 0；门禁绿 ⇒ 等评审裁决
 *      到了再推进（approve → 收敛；request_changes → 按负分采纳或保留）；
 *   ③ 总线订阅 task.failed ⇒ score 0 推进（failPullTask / worker_exited_without_result /
 *      transport 失败都汇到 task.failed，一个订阅口全覆盖）。
 * 输入：core 写面（store）、落库口、dataDir（轨迹与默认证据路径）、事件出口、时钟。
 * 输出：GoalDescribeOutcome / GoalProposeOutcome / GoalAdvanceOutcome + 泵 sink 副作用。
 * 禁止事项：
 *   1. 改任务相位 —— goal.phase 是独立字段；本服务只经 advanceGoalRound 的裁决改 goal，
 *      绝不碰 task.status / pipeline（收尾流程归既有泵）；
 *   2. 编造证据 —— 门禁结果只认 gates.json 的 passed 布尔，verdict 只认 C08 schema 校验过的
 *      结构化裁决；读不了 ⇒ goal_evidence_unreadable（MCP）/ 按红算（泵），绝不猜；
 *   3. 无界增长 —— 提案暂存按条数封顶（64，latest-wins，advance 即消费）；轨迹是 append-only
 *      jsonl（每轮一行，增长与轮次线性，轮次有 maxRounds ≤ 50 上限）；
 *   4. 双重推进 —— 门禁绿的轮只在「裁决应用」或「轮次无裁决收场」之一推进；task.completed
 *      **不**推进（门禁还没跑）；终态 goal（converged / stalled / aborted）一律 no-op。
 *
 * @since SAC E15（goal 爬山循环）。
 */

import { readFileSync, promises as fs } from 'fs';
import { dirname, join } from 'path';

import type { CharacterTask, TaskGoal } from '@stratix-rts/task-engine';

import { onWorldEvent } from '../../core/bus';
import {
  advanceGoalRound,
  computeGoalScore,
  decodeGoalTrailLine,
  encodeGoalTrailLine,
  type GoalGateResult,
  type GoalReviewVerdict,
  type GoalRoundAction,
  type GoalTrailLine,
} from '../../core/goal';
import type { CopilotEventPacket } from '../../core/needs-you/event-packet';
import { buildEventPacket } from '../../core/needs-you/event-packet';
import { validateReviewVerdictInput } from '../../core/review';
import type { TaskManager } from '../../core/task';
import { DEFAULT_GOAL_MAX_ROUNDS, MAX_GOAL_RATIONALE_LEN, MAX_GOAL_ROUNDS, MAX_GOAL_TEXT_LEN } from '../../core/types';

/* ------------------------------------------------------------------ *
 * 形状
 * ------------------------------------------------------------------ */

/** describeGoal 的轨迹尾部条数（只回最近 N 条 —— 全量自己读文件，读口不背包袱）。 */
const TRAIL_TAIL_LINES = 10;

/** 提案暂存的缺省上限（与 review-service 的 MAX_STORED_VERDICTS 同量级的防御值）。 */
const MAX_STORED_PROPOSALS = 64;

/** goal_get 的回执：goal 现状 + 轨迹尾部 + 待消费的提案数。 */
export interface GoalDescribeOutcome {
  readonly ok: true;
  readonly taskId: string;
  readonly goal: TaskGoal;
  /** 最近至多 TRAIL_TAIL_LINES 条轨迹（最旧在前；文件缺失 / 全坏行 ⇒ 空数组）。 */
  readonly trailTail: readonly GoalTrailLine[];
  /** 当前暂存、等下一轮 advance 消费的提案数（0 或 1 —— latest-wins）。 */
  readonly pendingProposals: number;
  /** 轨迹文件的解析路径（goal.trailFile 缺省时的缺省路径规则）。 */
  readonly trailFile: string;
}

/** goal_propose 的回执：只提案不采纳 —— 提案进了暂存，等下一轮 advance 消费。 */
export interface GoalProposeOutcome {
  readonly ok: true;
  readonly taskId: string;
  /** 提案针对的 goal 版本（提案不带版本锁，latest-wins —— 采纳与否下一轮见分晓）。 */
  readonly againstVersion: number;
  /** 附注（超预算截尾后的回显；没给 = null）。 */
  readonly rationale: string | null;
}

/** goal_advance 的回执：一轮推进的裁决 + 迁移后的 goal。 */
export interface GoalAdvanceOutcome {
  readonly ok: true;
  readonly taskId: string;
  readonly action: GoalRoundAction;
  /** 本轮分数（0–100）。 */
  readonly score: number;
  /** 迁移后的 goal 状态（accept 时 text 已是提议文本、version + 1）。 */
  readonly goal: TaskGoal;
}

/** goal_close 的回执：关单后的 goal 快照 + 归档文本（回显给调用方对账）。 */
export interface GoalCloseOutcome {
  readonly ok: true;
  readonly taskId: string;
  /** 关单理由（trim 后；没给 ⇒ null —— 轨迹行的 verdict 同样落 null）。 */
  readonly summary: string | null;
  /** 关单后的 goal（phase=aborted；text=挂载原文；closeSummary=归档的改写方向）。 */
  readonly goal: TaskGoal;
}

/** goal_attach 的回执：挂载后的 goal 快照（@since task_1798493815034_10 · 发版验收缺口 B）。 */
export interface GoalAttachOutcome {
  readonly ok: true;
  readonly taskId: string;
  /** 挂载后的 goal（version=1、phase=climbing、round=0、bestScore=null —— CLI set 同一起点）。 */
  readonly goal: TaskGoal;
}

/** 服务失败的三个码（MCP-SPEC 附录 A 同名）：任务不存在 / 没有 goal ⇒ not_found；非 climbing ⇒ not_climbing。 */
export type GoalServiceFailure =
  | { readonly ok: false; readonly code: 'goal_not_found'; readonly message: string }
  | { readonly ok: false; readonly code: 'goal_not_climbing'; readonly message: string; readonly phase: string }
  | {
      readonly ok: false;
      readonly code: 'goal_evidence_unreadable';
      readonly message: string;
      /** 读不了的证据文件路径（MCP 回执的 details.ref）。 */
      readonly ref: string;
    }
  /**
   * goal_already_climbing / goal_text_invalid 是 attachGoal 的两个拒收码
   * （@since task_1798493815034_10 · 发版验收缺口 B —— 与 app/services/goal-cli.ts 的
   * `set` 判据逐字同源，零第二套裁决）。这两个码是 **app 服务层自有词表**（CLI 已在用），
   * 不进 MCP-SPEC 附录 A：MCP 工具层把它分别投影成目录里的既有码
   * illegal_transition / invalid_arguments（见 tools/goal.ts 的 throwGoalFailure）。
   * already_climbing 带 phase（恒 'climbing'）与既有 goal 快照（不覆盖的**证据**——
   * 调用方可据此走 propose 改方向，而不是硬重挂）。
   */
  | {
      readonly ok: false;
      readonly code: 'goal_already_climbing';
      readonly message: string;
      readonly phase: string;
      readonly goal: TaskGoal;
    }
  | { readonly ok: false; readonly code: 'goal_text_invalid'; readonly message: string };

/** 泵 sink：task-service / review-service 的最小钩子面（两边都只认这个形状）。 */
export interface GoalPumpHooks {
  /**
   * 交付门禁管线出了裁决（completePullTask 的 fire-and-forget .then）：
   *   - gates_passed ⇒ 本轮门禁绿，等评审裁决（不在这里推进）；
   *   - rework / needs_copilot ⇒ 门禁红，本轮按 score 0 推进；
   *   - skipped / workspace_missing ⇒ 没有门禁证据，fail-closed 按 score 0 推进。
   */
  readonly onGateOutcome: (task: CharacterTask, outcome: { readonly action: string }) => void;
  /** 评审裁决应用到了目标任务（approve 或 request_changes 都算 —— 裁决本身进分数）。 */
  readonly onVerdictApplied: (target: CharacterTask, verdict: GoalReviewVerdict) => void;
  /** 目标任务的一轮在没有可用裁决下收场（评审任务失败 / 裁决读不出转副驾）。 */
  readonly onRoundWithoutVerdict: (target: CharacterTask) => void;
}

export interface GoalServiceDeps {
  /** core 写面（goal 推进只写 store，与 review-service 的 writeTarget 同一先例）。 */
  readonly manager: Pick<TaskManager, 'store'>;
  readonly persistTask: (task: CharacterTask) => void;
  readonly dataDir: string;
  readonly logger?: (line: string) => void;
  readonly now?: () => number;
  /** 事件包出口（组合根挂共享存档；缺省不外发 —— 事件不出进程）。 */
  readonly emitEvent?: (packet: CopilotEventPacket) => void;
  /** 提案暂存上限（缺省 64）。 */
  readonly maxStoredProposals?: number;
  /** 轨迹文件读口（缺省 fs —— 单测注入假盘）。 */
  readonly readTrail?: (path: string) => Promise<string>;
  /** 轨迹追加口（缺省 mkdir + appendFile —— 单测注入假盘）。 */
  readonly appendTrail?: (path: string, line: string) => Promise<void>;
}

export interface GoalService {
  /** goal_get：只读快照 + 轨迹尾部。 */
  describeGoal(taskId: string): Promise<GoalDescribeOutcome | GoalServiceFailure>;
  /** goal_propose：只提案不采纳（暂存 latest-wins，下一轮 advance 消费）。 */
  proposeGoal(
    taskId: string,
    proposedText: string,
    rationale?: string | null,
  ): Promise<GoalProposeOutcome | GoalServiceFailure>;
  /**
   * goal_advance：读证据文件 → 打分 → 状态机裁决 → 落库 + 轨迹 + 事件。
   * gateResultRef 缺省 = 没有门禁证据（fail-closed 按 0 打分）；reviewVerdictRef 缺省 = 本轮无评审结论。
   */
  advanceGoal(
    taskId: string,
    refs?: { readonly gateResultRef?: string | null; readonly reviewVerdictRef?: string | null },
  ): Promise<GoalAdvanceOutcome | GoalServiceFailure>;
  /**
   * goal_close（@since task_1798476695694_22 · S3 T4 §6 组 6）：**外部显式关单** ——
   * 爬山立刻收场，goal.phase 落**既有** aborted（GOAL_PHASES 词表本单不动 —— 合同回执
   * missing_paths 点名 src/core，词表扩值过不了取值域门禁），goal.text **归位任务指令原文**
   * （被关掉的改写方向进 closeSummary 存档，不丢），轨迹追加一行 score=0/accepted=false，
   * 发既有 goal_aborted 事件。closed 之后：propose / advance / 泵全被 `goal_not_climbing` 拒
   * （aborted 不是 climbing，既有闸零改动生效）。
   */
  closeGoal(taskId: string, summary?: string | null): Promise<GoalCloseOutcome | GoalServiceFailure>;
  /**
   * goal_attach（@since task_1798493815034_10 · 发版验收缺口 B）：给任务**挂一条 goal** ——
   * 与 CLI `stratix goal set`（app/services/goal-cli.ts）同一份判据，零第二套裁决：
   * 任务不存在 ⇒ goal_not_found；已有 climbing 的 goal ⇒ goal_already_climbing（不偷偷覆盖
   * 爬到一半的目标）；文本 trim 空白 / 超 MAX_GOAL_TEXT_LEN ⇒ goal_text_invalid；**没挂过 goal
   * 的任务与终态 goal（converged / stalled / aborted）都是合法起点**（终态 = 新一轮爬山的起点）。
   * 成功：version=1、phase=climbing、round=0、bestScore=null、maxRounds 经 normalizeGoalMaxRounds
   * 归一（非法 ⇒ 缺省 5，超上限夹回 50）。trailFile 不写（保持缺省）—— 缺省路径规则只在
   * trailPathOf 一处。goal.phase 是 goal 自己的字段：任务相位不动。
   */
  attachGoal(taskId: string, text: string, maxRounds?: number | null): Promise<GoalAttachOutcome | GoalServiceFailure>;
  /** 泵 sink（组合根把它挂进 task-service / review-service 的 deps）。 */
  pumpHooks: GoalPumpHooks;
  /** 退订总线（进程收尾用）。 */
  stop(): void;
}

/* ------------------------------------------------------------------ *
 * 组装
 * ------------------------------------------------------------------ */

export function createGoalService(deps: GoalServiceDeps): GoalService {
  const logger = deps.logger ?? ((): void => undefined);
  const now = deps.now ?? ((): number => Date.now());
  const readTrail = deps.readTrail ?? ((path: string) => fs.readFile(path, 'utf8'));
  const appendTrail =
    deps.appendTrail ??
    (async (path: string, line: string): Promise<void> => {
      await fs.mkdir(dirname(path), { recursive: true });
      await fs.appendFile(path, `${line}\n`, 'utf8');
    });
  const maxProposals = deps.maxStoredProposals ?? MAX_STORED_PROPOSALS;
  /** 提案暂存（taskId → 提案）：latest-wins，advance 即消费。 */
  const proposals = new Map<string, { readonly proposedText: string; readonly rationale: string | null }>();

  const findTask = (taskId: string): CharacterTask | null =>
    deps.manager.store.getState().tasks?.find((item) => item.id === taskId) ?? null;

  /** goal 推进的统一写面（store.setState + persistTask 回调；写失败只记日志不抛 —— 快照已在 store）。 */
  const writeGoal = (taskId: string, goal: TaskGoal): CharacterTask | null => {
    const next = deps.manager.store.setState((state) => ({
      ...state,
      tasks: state.tasks ? state.tasks.map((item) => (item.id === taskId ? { ...item, goal } : item)) : state.tasks,
    }));
    const updated = next.tasks?.find((item) => item.id === taskId) ?? null;
    if (updated) {
      try {
        deps.persistTask(updated);
      } catch (error) {
        logger(`[goal] ${taskId} 落库回调抛错：${describeError(error)}`);
      }
    }
    return updated;
  };

  /** 轨迹路径：goal.trailFile 缺省 ⇒ `<dataDir>/task-artifacts/<taskId>/goal-trail.jsonl`（规则只有一份）。 */
  const trailPathOf = (taskId: string, goal: TaskGoal): string =>
    goal.trailFile ?? join(deps.dataDir, 'task-artifacts', taskId, 'goal-trail.jsonl');

  /** not_found / not_climbing 的前置检查（get / propose / advance 三口共用）。 */
  const climbingGoalOf = (taskId: string): { goal: TaskGoal } | GoalServiceFailure => {
    const task = findTask(taskId);
    if (!task || task.goal === undefined) {
      return { ok: false, code: 'goal_not_found', message: `任务 ${taskId} 不存在或没有 goal` };
    }
    if (task.goal.phase !== 'climbing') {
      return {
        ok: false,
        code: 'goal_not_climbing',
        message: `任务 ${taskId} 的 goal 已不在爬山（phase=${task.goal.phase}）`,
        phase: task.goal.phase,
      };
    }
    return { goal: task.goal };
  };

  /** 门禁证据装载：gates.json → {passed}；读不了 / 形状不对 ⇒ null（调用方定夺回执或按红算）。 */
  const loadGateEvidence = (ref: string): { passed: boolean } | null => {
    let raw: string;
    try {
      // 同步读：证据是门禁管线刚落盘的小文件（gates.json），advance 的同步面简单可控。
      raw = readFileSync(ref, 'utf8');
    } catch {
      return null;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
      const passed = (parsed as Record<string, unknown>).passed;
      return typeof passed === 'boolean' ? { passed } : null;
    } catch {
      return null;
    }
  };

  /** 评审证据装载：C08 verdict JSON → 结构化裁决；读不了 / 校验不过 ⇒ null。 */
  const loadVerdictEvidence = (ref: string): GoalReviewVerdict | null => {
    let raw: string;
    try {
      raw = readFileSync(ref, 'utf8');
    } catch {
      return null;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      const validated = validateReviewVerdictInput(parsed);
      return validated.ok ? validated.input : null;
    } catch {
      return null;
    }
  };

  const emitGoalEvent = (
    taskId: string,
    goal: TaskGoal,
    action: GoalRoundAction,
    score: number,
    specExcerpt: string | undefined,
  ): void => {
    if (deps.emitEvent === undefined) return;
    // reject-keep 不发事件：四个 kind 的口径是 goal 的**状态变化**（采纳 / 收敛 / 触顶 / 取消），
    //   保留原文的轮 text / version / phase 全没变 —— 轮次事实记在轨迹行里（不丢），但不当状态变化广播。
    if (action === 'reject-keep') return;
    const kind =
      action === 'accept'
        ? ('goal_accepted' as const)
        : action === 'converged'
          ? ('goal_converged' as const)
          : action === 'stalled'
            ? ('goal_stalled' as const)
            : ('goal_aborted' as const);
    const detail =
      action === 'accept'
        ? `第 ${goal.round} 轮打分 ${score}，改写被采纳（goal v${goal.version}）`
        : action === 'converged'
          ? `第 ${goal.round} 轮打分 ${score}，goal 达成收敛（v${goal.version}）`
          : action === 'stalled'
            ? `第 ${goal.round} 轮打分 ${score}，触顶仍未达标（最优 ${goal.bestScore ?? 0}）`
            : `goal 爬山被外部取消（v${goal.version}）`;
    deps.emitEvent(
      buildEventPacket(
        {
          kind,
          taskId,
          detail,
          round: goal.round,
          goalVersion: goal.version,
          score,
          ...(specExcerpt !== undefined ? { spec: specExcerpt } : {}),
        },
        now(),
      ),
    );
  };

  /**
   * 一轮推进：打分 → 暂存提案消费 → 状态机裁决 → 落库 → 轨迹一行 → 事件包。
   * evidence 是**已在手**的证据（MCP 口先经 loadXxxEvidence 装载；泵口直接拿得到），
   * 门禁证据缺省（null）= fail-closed 按 0 打分。
   */
  const advanceScored = (
    taskId: string,
    evidence: {
      readonly gateResult: GoalGateResult | null;
      readonly reviewVerdict?: GoalReviewVerdict | null;
      readonly verdictLabel?: string | null;
    },
  ): GoalAdvanceOutcome | GoalServiceFailure => {
    const where = climbingGoalOf(taskId);
    if (!('goal' in where)) return where;
    const score = computeGoalScore(evidence.gateResult, evidence.reviewVerdict);
    const proposal = proposals.get(taskId);
    proposals.delete(taskId);
    const decision = advanceGoalRound({
      goal: where.goal,
      score,
      ...(proposal !== undefined ? { proposedText: proposal.proposedText } : {}),
    });
    const goal = decision.next;
    writeGoal(taskId, goal);
    logger(
      `[goal] ${taskId} 第 ${goal.round} 轮：${decision.action}` +
        `（score=${score}，v${goal.version}，best=${goal.bestScore ?? '—'}）`,
    );
    const line: GoalTrailLine = {
      round: goal.round,
      goalVersion: goal.version,
      score,
      verdict: evidence.verdictLabel ?? null,
      accepted: decision.action === 'accept',
      at: now(),
    };
    const trailFile = trailPathOf(taskId, goal);
    void appendTrail(trailFile, encodeGoalTrailLine(line)).catch((error: unknown) =>
      logger(`[goal] ${taskId} 轨迹落盘失败（${trailFile}）：${describeError(error)}`)
    );
    emitGoalEvent(taskId, goal, decision.action, score, findTask(taskId)?.prompt);
    return { ok: true, taskId, action: decision.action, score, goal };
  };

  // —— 总线订阅：goal 任务失败 ⇒ 本轮按 score 0 推进（门禁证据都没有，fail-closed）。
  // 先订阅再返回；退订口给进程收尾。消费是同步推进：失败只记日志，不回灌总线。
  const unsubscribe = onWorldEvent((event) => {
    if (event.type !== 'task.failed') return;
    const task = event.task;
    if (!task || task.goal === undefined || task.goal.phase !== 'climbing') return;
    const advanced = advanceScored(task.id, { gateResult: null });
    if (advanced.ok) return;
    logger(`[goal] ${task.id} 失败轮推进失败：${advanced.code}`);
  });

  return {
    describeGoal: async (taskId) => {
      const task = findTask(taskId);
      if (!task || task.goal === undefined) {
        return { ok: false, code: 'goal_not_found', message: `任务 ${taskId} 不存在或没有 goal` };
      }
      const goal = task.goal;
      const trailFile = trailPathOf(taskId, goal);
      const trailTail: GoalTrailLine[] = [];
      try {
        const raw = await readTrail(trailFile);
        for (const line of raw.split('\n').slice(-TRAIL_TAIL_LINES)) {
          if (line.trim() === '') continue;
          const decoded = decodeGoalTrailLine(line);
          if (decoded) trailTail.push(decoded);
        }
      } catch {
        // 轨迹还没落（挂载后没跑过轮）或读不了：如实回空尾部，不影响 goal 本体的可读性。
      }
      return {
        ok: true,
        taskId,
        goal,
        trailTail,
        pendingProposals: proposals.has(taskId) ? 1 : 0,
        trailFile,
      };
    },

    proposeGoal: async (taskId, proposedText, rationale) => {
      const where = climbingGoalOf(taskId);
      if (!('goal' in where)) return where;
      // 提案文本不在这里再裁剪（空白 / 超长由状态机的 normalizeProposal 兜：空白 = 没有提议）；
      // 附注只进回执与日志（轨迹行的字段面是冻结的，不塞附注），按码点预算截尾。
      const note =
        typeof rationale === 'string' && rationale.trim() !== ''
          ? Array.from(rationale.trim()).slice(0, MAX_GOAL_RATIONALE_LEN).join('')
          : null;
      proposals.delete(taskId);
      proposals.set(taskId, { proposedText, rationale: note });
      while (proposals.size > maxProposals) {
        const oldest = proposals.keys().next().value;
        if (oldest === undefined) break;
        proposals.delete(oldest);
      }
      logger(
        `[goal] ${taskId} 收到提案（against v${where.goal.version}` +
          `${note === null ? '' : `，附注：${note.slice(0, 60)}`}）—— 只提案，采纳权在状态机`,
      );
      return { ok: true, taskId, againstVersion: where.goal.version, rationale: note };
    },

    advanceGoal: async (taskId, refs) => {
      const gateRef = refs?.gateResultRef ?? null;
      const verdictRef = refs?.reviewVerdictRef ?? null;
      let gateResult: GoalGateResult | null = null;
      if (gateRef !== null) {
        gateResult = loadGateEvidence(gateRef);
        if (gateResult === null) {
          return {
            ok: false,
            code: 'goal_evidence_unreadable',
            message: `门禁证据读不了或形状不对：${gateRef}`,
            ref: gateRef,
          };
        }
      }
      let verdict: GoalReviewVerdict | null = null;
      if (verdictRef !== null) {
        verdict = loadVerdictEvidence(verdictRef);
        if (verdict === null) {
          return {
            ok: false,
            code: 'goal_evidence_unreadable',
            message: `评审裁决读不了或过不了 C08 校验：${verdictRef}`,
            ref: verdictRef,
          };
        }
      }
      return advanceScored(taskId, {
        gateResult,
        reviewVerdict: verdict,
        verdictLabel: verdict?.decision ?? null,
      });
    },

    closeGoal: async (taskId, summary) => {
      const task = findTask(taskId);
      if (!task || task.goal === undefined) {
        return { ok: false, code: 'goal_not_found', message: `任务 ${taskId} 不存在或没有 goal` };
      }
      const current = task.goal;
      if (current.phase !== 'climbing') {
        return {
          ok: false,
          code: 'goal_not_climbing',
          message: `任务 ${taskId} 的 goal 已不在爬山（phase=${current.phase}），关单只对在爬的 goal 生效`,
          phase: current.phase,
        };
      }
      const trimmed = typeof summary === 'string' ? summary.trim() : '';
      const archive = trimmed.length > 0
        ? Array.from(trimmed).slice(0, MAX_GOAL_RATIONALE_LEN).join('')
        : null;
      // 关单 = 爬山立刻收场：phase 落**既有** aborted（词表不动，见接口注释）；goal.text 归位
      //   任务指令原文（advance 采纳过的改写不再代表方向），被关掉的改写进 closeSummary 存档；
      //   轮次 / 最优分原样保留（爬过几轮是事实，不因关单清零）。
      const closed: TaskGoal = {
        ...current,
        text: task.prompt,
        phase: 'aborted',
        ...(archive !== null ? { closeSummary: archive } : {}),
      };
      const updated = writeGoal(taskId, closed);
      if (!updated) {
        return { ok: false, code: 'goal_not_found', message: `任务 ${taskId} 在关单写面时消失了` };
      }
      const at = now();
      const line: GoalTrailLine = {
        round: closed.round,
        goalVersion: closed.version,
        score: 0,
        verdict: archive,
        accepted: false,
        at,
      };
      const trailFile = trailPathOf(taskId, closed);
      void appendTrail(trailFile, encodeGoalTrailLine(line)).catch((error: unknown) =>
        logger(`[goal] ${taskId} 关单轨迹落盘失败（${trailFile}）：${describeError(error)}`)
      );
      emitGoalEvent(taskId, closed, 'aborted', 0, task.prompt);
      proposals.delete(taskId);
      logger(`[goal] ${taskId} goal 已关单（aborted${archive === null ? '' : `，理由：${archive.slice(0, 60)}`}）`);
      return { ok: true, taskId, summary: archive, goal: closed };
    },

    attachGoal: async (taskId, text, maxRounds) => {
      // 判据与 CLI `stratix goal set`（goal-cli.ts runGoalCli）逐字同源：先查任务，再裁 goal 相位，
      //   再裁文本，最后按同一起点形状落库 —— 本服务只换写面（store + persistTask），不立第二套裁决。
      const task = findTask(taskId);
      if (!task) {
        return { ok: false, code: 'goal_not_found', message: `任务不存在：${taskId}` };
      }
      // 没挂过 goal 的任务是 attach 的**主起点**（goal===undefined 走这里，不是 not_found）；
      //   已有 climbing 的 goal 拒（不偷偷覆盖爬到一半的目标）；终态 goal 是新一轮爬山的合法起点。
      const existing = task.goal;
      if (existing !== undefined && existing.phase === 'climbing') {
        return {
          ok: false,
          code: 'goal_already_climbing',
          message:
            `任务 ${taskId} 已有 climbing 的 goal（version=${existing.version}）：` +
            '先 close 再 attach，不偷偷覆盖爬到一半的目标（要改方向走 propose）',
          phase: existing.phase,
          goal: existing,
        };
      }
      const trimmed = typeof text === 'string' ? text.trim() : '';
      if (trimmed.length === 0 || trimmed.length > MAX_GOAL_TEXT_LEN) {
        return {
          ok: false,
          code: 'goal_text_invalid',
          message: `goal 文本不合法（trim 后必须非空且 ≤ ${MAX_GOAL_TEXT_LEN} 字符）`,
        };
      }
      const goal: TaskGoal = {
        text: trimmed,
        version: 1,
        phase: 'climbing' as const,
        maxRounds: normalizeGoalMaxRounds(maxRounds ?? null),
        round: 0,
        bestScore: null,
      };
      const updated = writeGoal(taskId, goal);
      if (!updated) {
        return { ok: false, code: 'goal_not_found', message: `任务 ${taskId} 在挂载写面时消失了` };
      }
      // trailFile 不写（保持缺省）—— 缺省路径规则只在 trailPathOf 一处（CLI set 同一口径）。
      logger(`[goal] ${taskId} goal 已挂载（v1 climbing，maxRounds=${goal.maxRounds}）`);
      return { ok: true, taskId, goal };
    },

    pumpHooks: {
      onGateOutcome: (task, outcome) => {
        if (task.goal === undefined || task.goal.phase !== 'climbing') return;
        if (outcome.action === 'gates_passed') return; // 门禁绿：等评审裁决（裁决口推进）
        const advanced = advanceScored(task.id, {
          gateResult:
            outcome.action === 'rework' || outcome.action === 'needs_copilot' ? { passed: false } : null,
        });
        if (advanced.ok) return;
        logger(`[goal] ${task.id} 门禁红轮推进失败：${advanced.code}`);
      },

      onVerdictApplied: (target, verdict) => {
        if (target.goal === undefined || target.goal.phase !== 'climbing') return;
        // 裁决能应用的前提是目标任务停在 gates_passed（review-service 的阶段守卫）⇒ 门禁绿是事实。
        const advanced = advanceScored(target.id, {
          gateResult: { passed: true },
          reviewVerdict: verdict,
          verdictLabel: verdict.decision,
        });
        if (advanced.ok) return;
        logger(`[goal] ${target.id} 裁决轮推进失败：${advanced.code}`);
      },

      onRoundWithoutVerdict: (target) => {
        if (target.goal === undefined || target.goal.phase !== 'climbing') return;
        // 门禁绿已由 drivableTargetOf 守卫（评审只对 gates_passed 的目标派）⇒ 只算基座。
        const advanced = advanceScored(target.id, { gateResult: { passed: true }, reviewVerdict: null });
        if (advanced.ok) return;
        logger(`[goal] ${target.id} 无裁决收场轮推进失败：${advanced.code}`);
      },
    },

    stop: (): void => {
      unsubscribe();
    },
  };
}

/** 未知错误 → 一句话（日志用）。 */
function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 最新轨迹行的读口回执：分数 + 轨迹行的时刻指纹（`at` —— E16 链记账的「这行消费过没有」判据）。 */
export interface LatestGoalTrailLine {
  readonly score: number;
  readonly at: number;
}

/**
 * 读任务 goal 轨迹的**最新一行**（SAC E16 链判定的分数信号来源；同步读 —— 判定位在派单路径上，
 * 轨迹是每轮一行的小文件，读尾不从头部全量扫）。从文件尾往回找第一条可解码且分数有限的行；
 * 文件缺失 / 全坏行 / 没有 goal ⇒ null（没有分数信号，链判据 1 跳过）。**只读，不写不抛**。
 * 路径规则与 trailPathOf 同一份：goal.trailFile 缺省 ⇒ `<dataDir>/task-artifacts/<taskId>/goal-trail.jsonl`。
 */
export function readLatestGoalTrailLine(
  dataDir: string,
  task: Pick<CharacterTask, 'id' | 'goal'>,
): LatestGoalTrailLine | null {
  if (task.goal === undefined) return null;
  const trailFile = task.goal.trailFile ?? join(dataDir, 'task-artifacts', task.id, 'goal-trail.jsonl');
  let raw: string;
  try {
    raw = readFileSync(trailFile, 'utf8');
  } catch {
    return null; // 轨迹还没落（挂载后没跑过轮）：如实回没有信号
  }
  const lines = raw.split('\n');
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index] ?? '';
    if (line.trim() === '') continue;
    const decoded = decodeGoalTrailLine(line);
    if (decoded && Number.isFinite(decoded.score)) {
      return { score: decoded.score, at: decoded.at };
    }
  }
  return null;
}

/** 触顶上限的合法化（CLI / 服务共用的小面）：非法值 ⇒ 缺省，超上限夹回。 */
export function normalizeGoalMaxRounds(value: number | null | undefined): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) return DEFAULT_GOAL_MAX_ROUNDS;
  return Math.min(value, MAX_GOAL_ROUNDS);
}
