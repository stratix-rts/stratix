/**
 * 文件职责：看门狗**探活**的汇总口径与逐级判定（@since task_1797480027087_12 · mission_1797470197963_122）。
 *
 * ============ 判死双条件（brief 权威口径：OWNER-REVIEW §三十六-3）============
 *   **输出静默 AND 探活失败** 才判死；探活活着 ⇒ 顺延（记豁免计数，豁免上限防永久悬死）。
 *   与看门狗 R2 的**活性分级互补**：R2 判「树里的子进程算不算活性证据」，
 *   本单判「这个会话此刻是不是还活着」—— 两层都过不了，才是真的挂死。
 *
 * ============ 三级探活（互不替代）============
 *   ① `process-tree`  进程树存活检查 —— 复用 R2 的活性分级快照（proc-activity.ts）；
 *   ② `session-event` 会话事件流最近事件时间 —— CLI 自己写的会话事件流；
 *   ③ `cli-status`    CLI 状态查询 —— CLI 进程自身状态（可选，没有状态源 ⇒ 降级）。
 *
 * ============ 禁止事项 ============
 *   1. **只读观测** —— 不干预会话内容：不写会话文件、不发信号、不改索引、不碰工作区；
 *   2. **不抛错** —— 探活是判死的旁证，坏了就交 `unknown`（= 探活失败 = 照杀）；
 *   3. **不自己判该不该杀** —— 裁决归 runtime 的空闲看门狗，这里只出事实与判定。
 *
 * ============ 为什么是三态而不是二态 ============
 *   「探不到」不等于「死了」。二态会把读不到转写 / 探不到状态源谎报成「进程已死」，
 *   而本模块的结论**直接决定杀不杀** —— 谎报「死了」还好（照杀），谎报「活着」才致命
 *   （真挂死被永久豁免）。所以：只有 `alive` 才算探活成功，`unknown` 一律按失败处理。
 *
 * @since task_1797480027087_12
 */

import {
  classifyStepInSilenceWindow,
  SESSION_EVENT_STEP_TOLERANCE_MS,
} from './session-event-liveness';
import type {
  CliStatusLiveness,
  LivenessAssessment,
  LivenessTierId,
  LivenessTierResult,
  ProcessTreeSnapshot,
  SessionEventLiveness,
} from './transport';

/**
 * 汇总三级探活（@since task_1797480027087_12）。
 *
 * 口径（**任一级活 ⇒ 活**）：
 *   - 任意一级 `alive` ⇒ 整体 `alive`（记下是哪一级判活的）；
 *   - 否则任意一级 `dead` ⇒ 整体 `dead`；
 *   - 全是 `unknown` ⇒ 整体 `unknown`（**仍然算探活失败** —— fail closed）。
 */
export function assessLiveness(tiers: readonly LivenessTierResult[]): LivenessAssessment {
  const alive = tiers.find((tier) => tier.verdict === 'alive');
  if (alive !== undefined) {
    return { verdict: 'alive', tiers, aliveBy: alive.tier };
  }
  const dead = tiers.find((tier) => tier.verdict === 'dead');
  if (dead !== undefined) {
    return { verdict: 'dead', tiers, aliveBy: null };
  }
  return { verdict: 'unknown', tiers, aliveBy: null };
}

/**
 * ① 进程树存活检查（@since task_1797480027087_12）—— 复用 R2 的活性分级快照。
 *
 * 口径（R2 分级逐字沿用，**不放宽**）：
 *   - 快照都没有（没 pid / 非 Linux / 探测抛错）⇒ `unknown`（判不了，不是「死」）；
 *   - 根进程已死 ⇒ `dead`；
 *   - 根活着且名下有**产出型**子进程（`productiveChildren`；老探测口没有分级字段时
 *     退回 `activeChildren`）⇒ `alive`；
 *   - 根活着但名下没有产出型子进程 ⇒ `dead`（**挂起型不算活性证据** ——
 *     `sleep 600` 一类只是「主进程还醒着」，不代表有人在干活；这条正是 R2 的判死门）。
 *
 * ============ 「正在烧 CPU 的后代」也算活性证据（@since task_1797678972802_5）============
 * 分级只看**直接**子进程 ⇒ CLI 的三层形状（CLI → bash 包装壳 → node/tsc 真在跑）里，
 *   真正在干活的那一层不在考察范围里；而包装壳自己 CPU 恒为 0 ⇒ 判「挂起型」
 *   ⇒ 「静默但真在干活」被当成「真静默」（事故 task_1797667133850_3 的近失形态）。
 * 补法：`busyDescendants`（子树里两拍 CPU 时间有增长的进程数）> 0 ⇒ 判活。
 *   why 不放宽判死：挂起型进程不烧 CPU ⇒ 增量恒 0 ⇒ 真静默照旧判死；
 *   且看门狗的豁免封顶不动 ⇒ 判死只推迟、不取消。
 */
export function classifyProcessTreeLiveness(
  snapshot: ProcessTreeSnapshot | null
): LivenessTierResult {
  if (snapshot === null) {
    return {
      tier: 'process-tree',
      verdict: 'unknown',
      detail: '进程树快照探测不了（没有 pid / 非 Linux / 探测抛错）',
    };
  }
  if (!snapshot.rootAlive) {
    return { tier: 'process-tree', verdict: 'dead', detail: 'CLI 主进程已不在（根进程没了）' };
  }
  const evidence = snapshot.productiveChildren ?? snapshot.activeChildren;
  const busy = snapshot.busyDescendants ?? 0;
  if (evidence > 0 || busy > 0) {
    const busyNote = busy > 0 ? `，子树里有 ${busy} 个正在烧 CPU 的后代进程` : '';
    return {
      tier: 'process-tree',
      verdict: 'alive',
      detail: '主进程活着，名下有 ' + evidence + ' 个产出型子进程' + busyNote,
    };
  }
  return {
    tier: 'process-tree',
    verdict: 'dead',
    detail: '主进程活着但名下没有产出型子进程（挂起型不算活性证据）',
  };
}

/**
 * ② 会话事件流最近事件时间（@since task_1797480027087_12）。
 *
 * 口径（**两个条件都满足**才算活）：
 *   ① 最近事件落在**本轮内**（≥ sinceMs − 容差）—— 上一轮的旧事件不许冒领；
 *   ② 最近事件**够新**（距今 ≤ 时效窗）—— 很久没写事件的流不是活性证据。
 * 探不到流（null）⇒ `unknown`；流在但事件陈旧 ⇒ `dead`。
 *
 * ============ 两条边都带容差（@since task_1797504099445_16 · R2 返修）============
 *   两条边的判定口径统一走 {@link classifyStepInSilenceWindow}（**单一事实源**，
 *   在 session-event-liveness.ts 里）—— 容差 = {@link SESSION_EVENT_STEP_TOLERANCE_MS}
 *   （5s，口径同 claude-transcript.ts 的 SINCE_TOLERANCE_MS / kimi-session-log.ts）。
 *   why：窗的两条边都不是整数边界 ——「一步」是 CLI 自己写的，可能落在拉起时刻
 *   **之前**几毫秒（进程拉起 + 会话初始化的零头）；落在窗口起点前后几毫秒，
 *   语义上就是「这一步落在窗口里」。没有容差 ⇒ 这些一步被判成「本轮开始之前」/
 *   「已过时效窗」⇒ **真在干活被误杀**（本单实证：一步落在拉起前 2ms ⇒ 照杀）。
 *   容差**只放宽边界**：「记账条目不算一步」与静默窗长度一个字没动 ⇒ 真静默照样按时杀。
 */
export function classifySessionEventLiveness(
  fact: SessionEventLiveness | null,
  query: {
    readonly nowMs: number;
    readonly sinceMs: number;
    readonly freshnessWindowMs: number;
    /** 时效容差（ms）：本轮起点再往前让一点（口径同 claude-transcript.ts 的 5s）。 */
    readonly toleranceMs?: number;
  }
): LivenessTierResult {
  if (fact === null) {
    return {
      tier: 'session-event',
      verdict: 'unknown',
      detail: '会话事件流探不到（该通道没有读口 / 定位不到会话 / 读不动）',
    };
  }
  const lastEventAtMs = fact.lastEventAtMs;
  if (lastEventAtMs === null) {
    return {
      tier: 'session-event',
      verdict: 'dead',
      detail: '会话事件流（' + fact.source + '）里没有可用的事件时间戳',
    };
  }
  const toleranceMs = query.toleranceMs ?? SESSION_EVENT_STEP_TOLERANCE_MS;
  // 「落在静默窗内没有」= 单一事实源（session-event-liveness.ts 的口径）。
  const position = classifyStepInSilenceWindow(lastEventAtMs, {
    nowMs: query.nowMs,
    sinceMs: query.sinceMs,
    windowMs: query.freshnessWindowMs,
    toleranceMs,
  });
  if (position === 'before-round') {
    return {
      tier: 'session-event',
      verdict: 'dead',
      detail: '会话事件流（' + fact.source + '）最近事件在本轮开始之前（不冒领旧事件）',
    };
  }
  const ageMs = query.nowMs - lastEventAtMs;
  if (position === 'stale') {
    return {
      tier: 'session-event',
      verdict: 'dead',
      detail:
        '会话事件流（' + fact.source + '）最近事件 ' + formatAge(ageMs) + ' 前，已过时效窗 ' +
        query.freshnessWindowMs + 'ms',
    };
  }
  return {
    tier: 'session-event',
    verdict: 'alive',
    detail: '会话事件流（' + fact.source + '）最近事件 ' + formatAge(ageMs) + ' 前',
  };
}

/**
 * ③ CLI 状态查询（@since task_1797480027087_12）。
 *
 * 口径：进程没了 ⇒ `dead`；进程还在且 **CPU 时间在长** ⇒ `alive`；
 *   进程还在但 CPU 没长 ⇒ `unknown`（判不了 —— 它可能在等网络 / 在等锁，
 *   这不是「死了」的证据，让它去问别的级别）。
 * 探不到（无状态源 / 非 Linux）⇒ `unknown`。
 */
export function classifyCliStatusLiveness(
  fact: CliStatusLiveness | null
): LivenessTierResult {
  if (fact === null) {
    return {
      tier: 'cli-status',
      verdict: 'unknown',
      detail: 'CLI 状态查询不可用（没有状态源 / 非 Linux / 没 pid）',
    };
  }
  if (!fact.processAlive) {
    return { tier: 'cli-status', verdict: 'dead', detail: 'CLI 进程已不在（' + fact.source + '）' };
  }
  if (fact.cpuAdvanced) {
    return {
      tier: 'cli-status',
      verdict: 'alive',
      detail: 'CLI 进程还在且 CPU 时间在长（' + fact.source + '）',
    };
  }
  return {
    tier: 'cli-status',
    verdict: 'unknown',
    detail: 'CLI 进程还在但 CPU 时间没长（' + fact.source + '）',
  };
}

/** 把「多久之前」写成人话（留证用）。 */
function formatAge(ageMs: number): string {
  if (!Number.isFinite(ageMs)) return '未知';
  const seconds = Math.max(0, Math.round(ageMs / 1000));
  if (seconds < 60) return seconds + 's';
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return minutes > 0 ? minutes + 'm' + String(rest).padStart(2, '0') + 's' : seconds + 's';
}

/**
 * 把探活汇总写成人话（留证 / 日志行用）。
 *
 * 口径：逐级列 verdict，最后给汇总 —— 「为什么没杀」在日志里一眼看得懂。
 */
export function formatLivenessAssessment(assessment: LivenessAssessment): string {
  const tiers = assessment.tiers
    .map((tier) => tier.tier + '=' + tier.verdict)
    .join(' / ');
  const aliveBy: LivenessTierId | null = assessment.aliveBy;
  const head =
    aliveBy === null
      ? '探活=' + assessment.verdict
      : '探活=' + assessment.verdict + '（' + aliveBy + ' 判活）';
  return head + '[' + tiers + ']';
}
