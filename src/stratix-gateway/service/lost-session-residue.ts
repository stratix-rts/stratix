/**
 * 文件职责：**会话结束残留清单**（task_1797909300380_12）—— 会话一旦结束，它名下仍在跑的
 *   任务 + 背后可能还趴着的 worker 进程要**立刻 IM 可见**，且**可停**（停止入口说清）。
 *
 * 事故形状：会话关了 / 断了，名下 running 任务没人管 —— 车道占死、进程残留、
 *   事后没人知道「还有哪些活儿在没人看的车上跑」。本模块把「会话结束时那一刻」的
 *   残留面变成一份清单，沿**既有**分级投递面（escalation-chain，二级 → 副驾事件档案 → IM）
 *   投出去；停止仍走既有三入口（session_interrupt / task cancel / 孤儿受控收尾），
 *   **不新增终止语义、不新增 MCP 工具**。
 *
 * 判据只有引擎那一份（@stratix-rts/task-engine 的 classifyExecutionSite 三事实）——本模块
 *   只喂事实、列清单、执行停止、如实回执；进程事实是**注入口**（proc-residue-facts），
 *   判不了就如实标，绝不编一个「没有残留」。
 *
 * 纪律（承 orphan-task-reconcile / escalation-chain）：
 *   - failed_is_truth：停止失败回执**如实**带回失败码与原因，绝不假装成功；
 *   - 不重复判：孤儿归 orphan-task-reconcile 的周期巡检，本模块只在「会话结束」这一拍出手；
 *   - 投递面缺席 = channel_unavailable（升级链既有四态回执），节点不吞不补。
 *
 * @since task_1797909300380_12
 */

import {
  claimLeaseStateOf,
  classifyExecutionSite,
  isOrphanSettlementEligible,
  orphanExecutionFailureText,
  taskRunSessionStateOf,
  type ExecutionSiteFacts,
  type ExecutionSiteState,
} from '@stratix-rts/task-engine';

import type { ProcResidueFacts } from '../../app/services/cli-transport/proc-residue-facts';
import type { CharacterTask, SessionRecord, WorldState } from '../../core/types';

/* ------------------------------------------------------------------ *
 * 纯函数：会话结束检测（store 订阅的前后 diff 用）
 * ------------------------------------------------------------------ */

/**
 * 找出「prev 还非终态、next 已终态」的会话 id（core 不发会话结束事件，唯一不越域的路
 *   就是 store.subscribe 的前后快照 diff）。
 *
 * 终态口径：`status === 'closed' | 'interrupted'`（active / idle 都还活着）。
 */
export function sessionEndTransitions(
  prevSessions: readonly SessionRecord[],
  nextSessions: readonly SessionRecord[],
): readonly string[] {
  const terminal = new Set(['closed', 'interrupted']);
  const prevById = new Map(prevSessions.map((session) => [session.id, session]));
  const ended: string[] = [];
  for (const next of nextSessions) {
    if (!terminal.has(next.status)) continue;
    const prev = prevById.get(next.id);
    // prev 就已终态 = 上一拍之前就结束了（不是本拍的结束转变）；prev 缺 = 新建的终态会话，同理。
    if (prev === undefined || terminal.has(prev.status)) continue;
    ended.push(next.id);
  }
  return ended;
}

/* ------------------------------------------------------------------ *
 * 残留清单（纯函数：给任务全集 + 会话 + 探针口 ⇒ 清单项）
 * ------------------------------------------------------------------ */

/** 停止入口的人话说明（写进清单项与投递 context —— 看见的人要知道从哪停）。 */
export const LOST_SESSION_STOP_ENTRY_HINT =
  '停止入口：stratix_session_interrupt（断会话）/ 任务取消（stratix_task_cancel）/ 孤儿受控收尾（execution_body_lost 落 failed）';

/** 清单里的一条残留（序列化友好 —— 投递 context 的一句话就从它拼）。 */
export interface LostSessionResidueItem {
  /** 残留任务 id。 */
  readonly taskId: string;
  /** 所属会话 id（任务台账里的 task_run 会话）。 */
  readonly sessionId: string | null;
  /** 所属会话 kind（task_run 等；判不了 = null）。 */
  readonly sessionKind: string | null;
  /** 已存活毫秒（now - startedAt ?? createdAt；判不了 = null）。 */
  readonly aliveMs: number | null;
  /** 引擎三事实判出的执行体状态（'alive' | 'gone' | 'unknown'）。 */
  readonly executionSite: ExecutionSiteState;
  /** 进程残留事实（探针给了才有；判不了 / 没注 = null，如实标）。 */
  readonly procFacts: ProcResidueFacts | null;
  /** 是否够孤儿受控收尾判据（running 且执行体 gone；引擎唯一判据，不另造）。 */
  readonly orphanSettleEligible: boolean;
  /** 停止入口说明（人人可读的那句话）。 */
  readonly stopEntryHint: string;
}

/** buildLostSessionResidueList 的注入口。 */
export interface LostSessionResidueListOptions {
  /** 在办任务全集（世界态的 tasks 只读视图）。 */
  readonly tasks: readonly CharacterTask[];
  /** 会话全集（世界态的 sessions 只读视图）。 */
  readonly sessions: readonly SessionRecord[];
  /** 刚结束的会话 id（只列它名下的）。 */
  readonly sessionId: string;
  /** 时钟点（存活时长与租约判据都用它）。 */
  readonly now: number;
  /** 执行体在不在的探针（app 层 taskExecutionSite 语义；null = 判不了）。 */
  readonly siteOf: (taskId: string) => ExecutionSiteState | null;
  /** 进程残留事实探针（可选；缺省 = 清单里如实标「进程事实不可得」）。 */
  readonly procFactsOf?: (taskId: string) => ProcResidueFacts | null;
}

/** 任务的 task_run 会话记录（找不到 = null）。 */
function taskRunSessionOf(
  sessions: readonly SessionRecord[],
  taskId: string,
): SessionRecord | null {
  for (const session of sessions) {
    if (session.kind === 'task_run' && session.refId === taskId) return session;
  }
  return null;
}

/** 引擎三事实收齐（与 orphan-task-reconcile 同一款喂法）。 */
function factsOf(
  task: CharacterTask,
  sessions: readonly SessionRecord[],
  site: ExecutionSiteState | null,
  now: number,
): ExecutionSiteFacts {
  return {
    status: task.status,
    inProcessSite: site === 'alive' ? true : site === 'gone' ? false : null,
    claimState: claimLeaseStateOf(task, now),
    sessionState: taskRunSessionStateOf(sessions, task.id),
  };
}

/**
 * 列「刚结束的会话名下仍在跑的任务」清单（纯函数、零 IO —— 单测直接钉形状）。
 *
 * 在跑口径：任务状态非终态（queued / running 等都算 —— queued 的也会随会话死掉没人拉起），
 *   不重复造「在跑」判据；执行体三事实与孤儿判据都归引擎。
 */
export function buildLostSessionResidueList(
  options: LostSessionResidueListOptions,
): readonly LostSessionResidueItem[] {
  const { tasks, sessions, sessionId, now, siteOf, procFactsOf } = options;
  const items: LostSessionResidueItem[] = [];
  for (const task of tasks) {
    const session = taskRunSessionOf(sessions, task.id);
    if (session === null || session.id !== sessionId) continue;
    const site = siteOf(task.id);
    const facts = factsOf(task, sessions, site, now);
    items.push({
      taskId: task.id,
      sessionId: session.id,
      sessionKind: session.kind,
      aliveMs: typeof task.startedAt === 'number' ? Math.max(0, now - task.startedAt) : null,
      executionSite: classifyExecutionSite(facts),
      procFacts: procFactsOf ? procFactsOf(task.id) : null,
      orphanSettleEligible: isOrphanSettlementEligible(facts),
      stopEntryHint: LOST_SESSION_STOP_ENTRY_HINT,
    });
  }
  return items;
}

/* ------------------------------------------------------------------ *
 * 一句话 context（≤500 码点 —— 升级链入口硬校验，这里先裁好）
 * ------------------------------------------------------------------ */

/** 存活时长的人话（ms → 「x 分 y 秒」；判不了 = 「时长不可得」）。 */
function aliveDurationText(aliveMs: number | null): string {
  if (aliveMs === null) return '时长不可得';
  const totalSeconds = Math.floor(aliveMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes > 0 ? `${minutes} 分 ${seconds} 秒` : `${seconds} 秒`;
}

/** 清单项 → 投递 context 一句话（≤500 码点；超长截尾，绝不因超长被入口拒掉）。 */
export function residueContextLine(item: LostSessionResidueItem): string {
  const siteText =
    item.executionSite === 'alive'
      ? '执行体存活'
      : item.executionSite === 'gone'
        ? '执行体已失联'
        : '执行体判不了';
  const procText = item.procFacts === null
    ? ''
    : `，残留进程 ${item.procFacts.aliveTotal} 个`;
  const line =
    `会话 ${item.sessionId ?? '未知'} 已结束，任务 ${item.taskId} 仍在跑` +
    `（已跑 ${aliveDurationText(item.aliveMs)}，${siteText}${procText}）。${item.stopEntryHint}`;
  const MAX = 500;
  return Array.from(line).length <= MAX ? line : Array.from(line).slice(0, MAX).join('');
}

/* ------------------------------------------------------------------ *
 * 节点：会话结束 → 投清单；stopAndReport → 停 + 如实回执
 * ------------------------------------------------------------------ */

/** 引擎的孤儿收尾失败码（packages/task-engine result.ts 的常量值 —— 字面量对齐写进回执文案）。 */
const ORPHAN_EXECUTION_FAILURE_CODE = 'execution_body_lost';

/** 一次停止 + 回执的结构化结果（节点返回面 —— 调用方 / 测试都看它）。 */
export interface LostSessionStopOutcome {
  readonly taskId: string;
  /** 'stopped'（stopTask 收了）/ 'settled'（执行体已没，孤儿收尾落 failed）/ 'failed'（两条路都没收）。 */
  readonly outcome: 'stopped' | 'settled' | 'failed';
  /** 停止后的任务相位（收掉了才有；失败如实缺）。 */
  readonly status?: string;
  /** 人话死因 / 落定说明（失败与收尾都给 —— 审计可读）。 */
  readonly reason: string;
  /** 停止失败时的失败码（既有词表：not-found / not-running / no-active-run / unknown）。 */
  readonly errorCode?: string;
  /** 回执投递结局（升级链四态；没投 = null —— 如实，不假装投出去了）。 */
  readonly deliveryStatus: 'delivered' | 'recorded' | 'channel_unavailable' | 'failed' | null;
}

/** 停止回执事件包的 context（≤500 码点）。 */
export function stopReceiptDetail(outcome: Omit<LostSessionStopOutcome, 'deliveryStatus'>): string {
  const head = outcome.outcome === 'stopped'
    ? `残留任务 ${outcome.taskId} 已停止`
    : outcome.outcome === 'settled'
      ? `残留任务 ${outcome.taskId} 执行体已没，受控收尾落定`
      : `残留任务 ${outcome.taskId} 停止失败`;
  const tail = outcome.status !== undefined ? `（当前相位 ${outcome.status}）` : '';
  const line = `${head}${tail}：${outcome.reason}`;
  const MAX = 500;
  return Array.from(line).length <= MAX ? line : Array.from(line).slice(0, MAX).join('');
}

/** 节点的装配面（端口 —— 本模块不 import 具体实现，boot 里接线）。 */
export interface LostSessionResidueNodeOptions {
  /** 只读：世界态快照。 */
  readonly getWorldState: () => WorldState;
  /** 只读：执行体在不在（app 层 taskExecutionSite 语义；null = 判不了）。 */
  readonly executionSiteOf: (taskId: string) => ExecutionSiteState | null;
  /** 写：受控收尾（孤儿对账同款 —— running 且执行体 gone ⇒ 落 failed，原因带引擎前缀）。 */
  readonly settleOrphanTask: (taskId: string, reason: string) => boolean;
  /** 投递口（升级链服务面 —— 节点只认 deliver；缺席 = 没人接清单，节点如实留日志）。 */
  readonly deliver: (input: {
    readonly event: string;
    readonly by: string;
    readonly taskId?: string | null;
    readonly context?: string | null;
  }) => Promise<{ readonly status: 'delivered' | 'recorded' | 'channel_unavailable' | 'failed' }>;
  /** 写：直接停（app 层 stopTask —— Promise<TaskStopOutcome>；可选，缺了只剩受控收尾一条路）。 */
  readonly stopTask?: (taskId: string, reason: string) => unknown | Promise<unknown>;
  /** 进程残留事实探针（可选注入口；缺省 = 清单如实标「进程事实不可得」）。 */
  readonly procFactsOf?: (taskId: string) => ProcResidueFacts | null;
  /** 时钟（缺省 Date.now；单测注入）。 */
  readonly now?: () => number;
  /** 日志口（一行一条 ⇒ 审计可见）；缺省丢弃。 */
  readonly logger?: (message: string) => void;
}

/** 节点面（boot 订阅 store；测试直接调方法）。 */
export interface LostSessionResidueNode {
  /** 会话结束转变的入口（store.subscribe 的 prev/next diff 命中后逐个调用）。 */
  onSessionEnded(sessionId: string): Promise<readonly LostSessionResidueItem[]>;
  /** 停一条残留任务并如实回执（IM 可停的那一脚）。 */
  stopAndReport(taskId: string, reason?: string): Promise<LostSessionStopOutcome>;
}

/** 停止结果的引擎写面形状（stopTask 的回执窄化 —— 只认有 status 的成功面）。 */
interface StopTaskOkShape {
  readonly ok: true;
  readonly taskId: string;
  readonly status: string;
}

/**
 * 建会话结束残留节点。
 *
 * why 是节点而不是写在 boot 里：清单 / 停止 / 回执三步都要能单测
 *   （生产链路上没法制造「会话刚结束、任务还在跑」的那一刻）。
 */
export function createLostSessionResidueNode(
  options: LostSessionResidueNodeOptions,
): LostSessionResidueNode {
  const now = options.now ?? (() => Date.now());
  const logger = options.logger ?? (() => undefined);
  const deliver = options.deliver;

  const buildList = (sessionId: string): readonly LostSessionResidueItem[] => {
    const world = options.getWorldState();
    return buildLostSessionResidueList({
      // tasks / sessions 是 WorldState 的可选增补域（契约不破既有构造点）—— 缺省按空处理。
      tasks: world.tasks ?? [],
      sessions: world.sessions ?? [],
      sessionId,
      now: now(),
      siteOf: options.executionSiteOf,
      procFactsOf: options.procFactsOf,
    });
  };

  /** 把停止结果沿同一投递面回执（成功与失败都投 —— 失败更要让人看见）。 */
  const report = async (
    taskId: string,
    outcome: Omit<LostSessionStopOutcome, 'deliveryStatus'>,
  ): Promise<LostSessionStopOutcome> => {
    let deliveryStatus: LostSessionStopOutcome['deliveryStatus'] = null;
    try {
      const receipt = await deliver({
        event: 'lost_session_stop_receipt',
        by: 'stratix-service',
        taskId,
        context: stopReceiptDetail(outcome),
      });
      deliveryStatus = receipt.status;
    } catch (error) {
      logger(
        `[lost-session-residue] 回执投递抛错（task=${taskId}）：${error instanceof Error ? error.message : String(error)}`,
      );
    }
    logger(
      `[lost-session-residue] 停止回执（task=${taskId}）结局：${outcome.outcome}，投递：${deliveryStatus ?? 'not-attempted'}`,
    );
    return { ...outcome, deliveryStatus };
  };

  const onSessionEnded = async (
    sessionId: string,
  ): Promise<readonly LostSessionResidueItem[]> => {
    const items = buildList(sessionId);
    if (items.length === 0) return items;
    logger(`[lost-session-residue] 会话 ${sessionId} 结束，名下残留任务 ${items.length} 条 —— 投递清单`);
    // 逐条投（清单一次一事，回执可对到任务）；投递失败如实留日志，不吞也不假装。
    for (const item of items) {
      try {
        const receipt = await deliver({
          event: 'lost_session_residue',
          by: 'stratix-service',
          taskId: item.taskId,
          context: residueContextLine(item),
        });
        logger(`[lost-session-residue] 清单投递（task=${item.taskId}）结局：${receipt.status}`);
      } catch (error) {
        logger(
          `[lost-session-residue] 清单投递抛错（task=${item.taskId}）：${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return items;
  };

  const stopAndReport = async (
    taskId: string,
    reason = '会话已结束，残留任务受控停止',
  ): Promise<LostSessionStopOutcome> => {
    const world = options.getWorldState();
    const tasks = world.tasks ?? [];
    const sessions = world.sessions ?? [];
    const task = tasks.find((candidate) => candidate.id === taskId) ?? null;
    if (task === null) {
      return report(taskId, {
        taskId,
        outcome: 'failed',
        reason: '任务不在世界态（可能已收尾）',
        errorCode: 'not-found',
      });
    }

    const site = options.executionSiteOf(taskId);
    const facts: ExecutionSiteFacts = {
      status: task.status,
      inProcessSite: site === 'alive' ? true : site === 'gone' ? false : null,
      claimState: claimLeaseStateOf(task, now()),
      sessionState: taskRunSessionStateOf(sessions, taskId),
    };
    // 优先注入的 stopTask（app 层既有停止面 —— 快、且不挑「执行体在不在」）。
    const stopTask = options.stopTask;
    let outcome: Omit<LostSessionStopOutcome, 'deliveryStatus'>;
    if (stopTask !== undefined) {
      try {
        const result = (await stopTask(taskId, reason)) as
          | StopTaskOkShape
          | { ok: false; code?: string; message?: string };
        if (
          result && typeof result === 'object' && 'ok' in result && result.ok === true &&
          typeof (result as StopTaskOkShape).status === 'string'
        ) {
          outcome = {
            taskId,
            outcome: 'stopped',
            status: (result as StopTaskOkShape).status,
            reason: 'stopTask 收尾成功',
          };
        } else {
          // 不 ok 如实带回码与 message（不猜不洗 —— 失败就是失败）。
          const failed = result as { ok?: false; code?: string; message?: string };
          outcome = {
            taskId,
            outcome: 'failed',
            reason: failed.message ?? 'stopTask 未收（如实带回，不假装成功）',
            errorCode: failed.code ?? 'unknown',
          };
        }
      } catch (error) {
        outcome = {
          taskId,
          outcome: 'failed',
          reason: `stopTask 抛错：${error instanceof Error ? error.message : String(error)}`,
          errorCode: 'unknown',
        };
      }
    } else if (isOrphanSettlementEligible(facts)) {
      // 没注 stopTask：执行体确实没了 ⇒ 孤儿受控收尾（引擎唯一判据，原因带引擎前缀
      //   ⇒ taskFailureCode 反推 execution_body_lost —— 闭环回写靠它）。
      const detail = `会话结束残留收尾（会话 ${
        taskRunSessionOf(sessions, taskId)?.id ?? '未知'
      }，执行体失联）`;
      const settled = options.settleOrphanTask(taskId, orphanExecutionFailureText(detail));
      outcome = settled
        ? {
            taskId,
            outcome: 'settled',
            status: 'failed',
            reason: `受控收尾落 failed（${ORPHAN_EXECUTION_FAILURE_CODE}）：${detail}`,
          }
        : {
            taskId,
            outcome: 'failed',
            reason: '受控收尾没落上（相位可能已走动）',
            errorCode: 'no-active-run',
          };
    } else {
      // 两条路都不通：执行体还活着（受控收尾不收活体 —— 走显式任务取消面）或判不了。
      outcome = {
        taskId,
        outcome: 'failed',
        reason:
          facts.inProcessSite === null
            ? '执行体判不了（探针缺席）—— 不硬杀，等显式取消或孤儿巡检'
            : '执行体仍存活 —— 受控收尾不收活体，请走显式任务取消入口',
        errorCode: 'not-running',
      };
    }
    return report(taskId, outcome);
  };

  return { onSessionEnded, stopAndReport };
}
