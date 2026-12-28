/**
 * 文件职责：S3 T4（task_1798476695694_22 · docs/design/mcp-surface-final-spec.md §6 组 5/7）——
 *   编组挂起 / 恢复与角色任务挂起 / 恢复的**受控写面窄口**（生产宿主由 createCoreMcpHost 挂进
 *   McpHost.missionLifecycle / taskLifecycle；工具层只经端口投动作，不自己写 store）。
 *
 * why 是窄口而不是 HudCommand：mission 的 suspend / resume 与 task 的 hold / hold-resume 不在
 *   总线命令对等账本里，新增总线命令要动 core 契约文件（src/core/types.ts，不在本单写范围）——
 *   与 missionWriter（双轨）/ taskWriter（代位拒收）同一条窄口端口纪律：写入语义全在
 *   @stratix-rts/task-engine 的相位机（applyMissionAction / applyTaskAction），这里只做
 *   「找任务 → 投动作 → 原子写回」的接线，不另写相位规则。
 *
 * 纪律（三条，全对齐既有写面）：
 *   1. **先记后迁**：挂起审计检查点（missionHaltedAuditNote）在 suspend 迁移**之前**追加 ——
 *      appendMissionCheckpoint 对终态静默拒，而 halted 非终态 ⇒ 检查点写上 = 非终态 = suspend
 *      必然落地（先记后取消铁律的挂起版）。resume 也补一条恢复检查点（挂起是一场完整插曲）。
 *   2. **单次 setState 原子**：找任务 → 裁决 → 编组迁移 + 级联任务迁移在同一次 updater 里完成
 *      （与 core manager 的 commit 同款）；任一环节拒 ⇒ updater 原样返回 state（零副作用）。
 *   3. **拒绝显式化**：相位机拒 ⇒ outcome 带 code（not-found / illegal-transition /
 *      checkpoint-rejected），工具层据此回 illegal_transition，绝不把静默拒冒充成功
 *      （与 missionReopenTool 的「显式拒绝」同一纪律）。
 *
 * 级联（§6 连坐表）：编组 suspend ⇒ 名下在办角色任务（queued / running / awaiting_approval）
 *   逐条投 hold（status 原值不动 + hold 留痕）；resume ⇒ 名下 hold 在位的任务逐条投 hold-resume。
 *   pending 任务**不投动作**（连坐表：pending/assigned 冻结不派由派发闸管；不连锁）；编组终态
 *   cancelled 的既有语义逐字不动（它今天就不连锁 cancel）。
 *
 * 落库：挂起 / 恢复是生命周期事实，要活过重启 —— persistTask 回调缺省走既有 DAO
 *   （loadTaskById → 改写 → upsertTask，与 goal-cli 同一条窄路）；失败只记日志不改写回执
 *   （快照已在 store）。status 保持引擎六值原词（冻结契约）：hold 留痕走 task_meta JSON
 *   （DAO 读口 parseTaskMeta 原样带回）；DAO 的七态 CHECK 只是防存量脏行炸迁移的门，
 *   本写面**不写 held 行**。
 *
 * @since task_1798476695694_22（S3 T4 · §6 组 5 mission.halt/resume + 组 7 task.hold/resume）。
 */

import type { CharacterTask, MissionView } from '@stratix-rts/task-engine';
import {
  appendMissionCheckpoint,
  applyMissionAction,
  applyTaskAction,
  missionHaltedAuditNote,
  missionHaltTimeoutDecision,
} from '@stratix-rts/task-engine';

import type { SqliteDatabaseLike } from '../../app/services/persistence/game-save-dao';
import { loadTaskById, upsertTask } from '../../app/services/persistence/task-record-dao';
import type { WorldState } from '../../core/types';

/** 挂起 / 恢复写面的统一回执（工具层映射成 MCP data；`code` 只在 ok=false 时在场）。 */
export interface LifecycleOutcome<T> {
  readonly ok: boolean;
  readonly code?: 'not-found' | 'illegal-transition' | 'checkpoint-rejected';
  readonly message?: string;
  /** 迁移后的实体（成功时必在场；拒绝时缺省）。 */
  readonly value?: T;
}

/** 编组挂起动作的入参（工具层的可逆挂起：reason / 自动恢复策略只进留痕与 haltPolicy 账）。 */
export interface MissionSuspendInput {
  readonly missionId: string;
  readonly reason?: string;
  readonly haltPolicy?: {
    readonly maxWaitSec: number;
    readonly onTimeout: 'resume' | 'cancel';
  };
  readonly source?: 'mission-suspend' | 'session-interrupt';
}

/** 编组挂起/恢复端口的形状（McpHost.missionLifecycle 的实现面）。 */
export interface MissionLifecycleWriter {
  suspendMission(input: MissionSuspendInput): LifecycleOutcome<MissionView>;
  resumeMission(missionId: string, options?: { readonly reason?: string }): LifecycleOutcome<MissionView>;
  /**
   * halt 超时策略的一拍扫描：对每一 halted 且策略到点（missionHaltTimeoutDecision 判 resume）
   * 的编组执行恢复。@returns 本拍自动恢复的编组 id（编排面据此记日志；空数组 = 没有到点的）。
   */
  sweepHaltTimeouts(now: number): readonly string[];
}

/** 角色任务挂起/恢复端口的形状（McpHost.taskLifecycle 的实现面）。 */
export interface TaskLifecycleWriter {
  holdTask(input: { readonly taskId: string; readonly reason?: string; readonly at?: number }): LifecycleOutcome<CharacterTask>;
  resumeTask(input: { readonly taskId: string; readonly reason?: string; readonly at?: number }): LifecycleOutcome<CharacterTask>;
}

/** 级联的「在跑 task」全集（§6 连坐表；queued = 已派定待开工的冻结对象，pending 不在其列）。 */
const CASCADE_TASK_STATUSES: readonly string[] = ['queued', 'running', 'awaiting_approval'];

/** 挂起面关心的可挂任务相位（hold 动作的源相位全集；与 CASCADE 一致）。 */
const HOLDABLE_STATUSES: readonly string[] = ['queued', 'running', 'awaiting_approval'];

export type LifecyclePersistTask = (task: CharacterTask) => void;

/**
 * 缺省落库通路：WorldState 任务快照 → 改写既有行 → upsertTask（有界字段覆写，行已存在才写）。
 * why 不凭空建行：挂起前没落过库的任务（存档域没这条）不因挂起而生行 —— 与既有读口「查有才写」
 * 同一口径。persistTask 抛错只记日志（快照已在 store，落库是尽力而为的第二落点）。
 */
export function createDefaultTaskPersist(
  db: SqliteDatabaseLike,
  logger?: (line: string) => void,
): LifecyclePersistTask {
  return (task) => {
    try {
      const existing = loadTaskById(db, task.id);
      if (!existing) return;
      upsertTask(db, {
        ...existing,
        status: task.status,
        output: task.output,
        startedAt: task.startedAt,
        endedAt: task.endedAt,
        // 结构化字段以**当前世界态**为准覆写（挂起那拍世界态是真相源；读口 parseTaskMeta 原样带回）。
        ...(task.goal !== undefined ? { goal: task.goal } : {}),
        ...(task.link !== undefined ? { link: task.link } : {}),
      });
    } catch (error) {
      logger?.(`[task-lifecycle] ${task.id} 挂起留痕落库失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };
}

/** store 的最小形状（core store 的结构子集；单测注入 createStore 产物）。 */
interface LifecycleStore {
  getState(): WorldState;
  setState(updater: (state: WorldState) => WorldState): WorldState;
}

/**
 * 构造角色任务挂起/恢复窄口（生产宿主挂 McpHost.taskLifecycle；与编组窄口共用同一份 store）。
 * hold 只动 hold 字段（status 原值不动），hold-resume 清账回原态 —— 裁决全在相位机。
 */
export function createTaskLifecycleWriter(options: {
  readonly store: LifecycleStore;
  readonly persistTask?: LifecyclePersistTask;
  readonly now?: () => number;
}): TaskLifecycleWriter {
  const now = options.now ?? ((): number => Date.now());
  const apply = (
    taskId: string,
    action: { type: 'hold'; at: number; reason?: string } | { type: 'hold-resume'; at: number },
    rejectMessage: (task: CharacterTask | undefined) => string,
  ): LifecycleOutcome<CharacterTask> => {
    const outcome: { task?: CharacterTask; code?: 'not-found' | 'illegal-transition' } = {};
    options.store.setState((state) => {
      const tasks = state.tasks ?? [];
      const index = tasks.findIndex((item) => item.id === taskId);
      if (index < 0) {
        outcome.code = 'not-found';
        return state;
      }
      const step = applyTaskAction(tasks[index], action);
      if (step.error || !step.changed) {
        outcome.code = 'illegal-transition';
        return state;
      }
      const next = tasks.slice();
      next[index] = step.next;
      outcome.task = step.next;
      return { ...state, tasks: next };
    });
    const task = outcome.task;
    if (!task) {
      const code = outcome.code ?? 'illegal-transition';
      const existing = (options.store.getState().tasks ?? []).find((item) => item.id === taskId);
      return { ok: false, code, message: rejectMessage(existing) };
    }
    options.persistTask?.(task);
    return { ok: true, value: task };
  };

  return {
    holdTask: (input) =>
      apply(
        input.taskId,
        { type: 'hold', at: input.at ?? now(), ...(input.reason !== undefined ? { reason: input.reason } : {}) },
        (task) => `任务「${task?.id ?? input.taskId}」当前相位（${task?.status ?? '未知'}）不接受挂起（终态不可挂；已挂起不重复挂）`,
      ),
    resumeTask: (input) =>
      apply(
        input.taskId,
        { type: 'hold-resume', at: input.at ?? now() },
        (task) => `任务「${task?.id ?? input.taskId}」没有在位的挂起（hold 账不在），无从恢复`,
      ),
  };
}

/**
 * 构造编组挂起/恢复窄口（生产宿主挂 McpHost.missionLifecycle；单测注入假时钟）。
 * 级联与落库共用同一份 store / persistTask：编组迁移 + 任务级联在同一次 setState 内完成（零半棵树）。
 */
export function createMissionLifecycleWriter(options: {
  readonly store: LifecycleStore;
  readonly persistTask?: LifecyclePersistTask;
  readonly now?: () => number;
  readonly cascade?: { readonly cascadeTasks?: boolean };
}): MissionLifecycleWriter {
  const now = options.now ?? ((): number => Date.now());
  const cascadeTasks = options.cascade?.cascadeTasks !== false;

  /** 级联挂起：名下在办任务逐条投 hold（status 原值不动 + hold 留痕）。 */
  const cascadeHold = (state: WorldState, missionId: string, at: number, reason?: string): CharacterTask[] => {
    return (state.tasks ?? []).map((task) => {
      if (task.missionId !== missionId) return task;
      if (!CASCADE_TASK_STATUSES.includes(task.status)) return task;
      const cascaded = applyTaskAction(task, {
        type: 'hold',
        at,
        ...(reason !== undefined ? { reason } : {}),
      });
      return cascaded.error || !cascaded.changed ? task : cascaded.next;
    });
  };

  /** 级联恢复：名下 hold 在位的任务逐条投 hold-resume（status 回原值，账清掉）。 */
  const cascadeResume = (state: WorldState, missionId: string, at: number): CharacterTask[] => {
    return (state.tasks ?? []).map((task) => {
      if (task.missionId !== missionId || task.hold === undefined) return task;
      const resumed = applyTaskAction(task, { type: 'hold-resume', at });
      return resumed.error || !resumed.changed ? task : resumed.next;
    });
  };

  const writer: MissionLifecycleWriter = {
    suspendMission: (input) => {
      const at = now();
      const source = input.source ?? 'mission-suspend';
      const outcome: { mission?: MissionView; code?: 'not-found' | 'illegal-transition' | 'checkpoint-rejected' } = {};
      options.store.setState((state) => {
        const index = state.missions.findIndex((mission) => mission.id === input.missionId);
        if (index < 0) {
          outcome.code = 'not-found';
          return state;
        }
        const current = state.missions[index];
        // 先记后迁（挂起版铁律）：检查点写上 = 非终态 ⇒ suspend 必然落地，不留孤账。
        const checkpoint = appendMissionCheckpoint(current, missionHaltedAuditNote({ source, reason: input.reason }), at);
        if (checkpoint.error || !checkpoint.changed) {
          outcome.code = 'checkpoint-rejected';
          return state;
        }
        const step = applyMissionAction(checkpoint.next, {
          type: 'suspend',
          at,
          ...(input.reason !== undefined ? { reason: input.reason } : {}),
          ...(input.haltPolicy !== undefined ? { haltPolicy: input.haltPolicy } : {}),
        });
        if (step.error || !step.changed) {
          outcome.code = 'illegal-transition';
          return state;
        }
        const missions = state.missions.slice();
        missions[index] = step.next;
        const tasks = cascadeTasks ? cascadeHold(state, input.missionId, at, input.reason) : state.tasks;
        outcome.mission = step.next;
        return { ...state, missions, tasks };
      });
      const mission = outcome.mission;
      if (!mission) {
        const code = outcome.code ?? 'illegal-transition';
        const existing = options.store.getState().missions.find((item) => item.id === input.missionId);
        const message = code === 'not-found'
          ? `编组任务「${input.missionId}」不存在`
          : code === 'checkpoint-rejected'
            ? `编组任务「${existing?.title ?? input.missionId}」已收尾，不能挂起`
            : `编组任务「${existing?.title ?? input.missionId}」当前相位（${existing?.phase ?? '未知'}）不接受挂起（只认 confirmed / running / awaiting_review）`;
        return { ok: false, code, message };
      }
      // 级联落库：挂起那拍被 hold 的任务逐条走既有 DAO（hold 留痕要活过重启）。
      if (options.persistTask) {
        for (const task of options.store.getState().tasks ?? []) {
          if (task.missionId === input.missionId && task.hold !== undefined) options.persistTask(task);
        }
      }
      return { ok: true, value: mission };
    },

    resumeMission: (missionId, resumeOptions) => {
      const at = now();
      const outcome: { mission?: MissionView; code?: 'not-found' | 'illegal-transition' | 'checkpoint-rejected' } = {};
      options.store.setState((state) => {
        const index = state.missions.findIndex((mission) => mission.id === missionId);
        if (index < 0) {
          outcome.code = 'not-found';
          return state;
        }
        const current = state.missions[index];
        const step = applyMissionAction(current, { type: 'resume', at });
        if (step.error || !step.changed) {
          outcome.code = 'illegal-transition';
          return state;
        }
        // 恢复检查点（挂起是一场完整插曲：履历要能看到「什么时候复活回哪个相位」）。
        const reasonText = resumeOptions?.reason?.trim();
        const checkpoint = appendMissionCheckpoint(
          step.next,
          `挂起恢复（resume）：回到=${step.next.phase}；原因=${reasonText ? reasonText : '未提供原因（默认标注：调用方未携带）'}；任务=-；操作者=driver`,
          at,
        );
        const resumed = !checkpoint.error && checkpoint.changed ? checkpoint.next : step.next;
        const missions = state.missions.slice();
        missions[index] = resumed;
        const tasks = cascadeTasks ? cascadeResume(state, missionId, at) : state.tasks;
        outcome.mission = resumed;
        return { ...state, missions, tasks };
      });
      const mission = outcome.mission;
      if (!mission) {
        const code = outcome.code ?? 'illegal-transition';
        const existing = options.store.getState().missions.find((item) => item.id === missionId);
        const message = code === 'not-found'
          ? `编组任务「${missionId}」不存在`
          : `编组任务「${existing?.title ?? missionId}」当前相位（${existing?.phase ?? '未知'}）不是 halted，没有可恢复的挂起`;
        return { ok: false, code, message };
      }
      if (options.persistTask) {
        for (const task of options.store.getState().tasks ?? []) {
          if (task.missionId === missionId) options.persistTask(task);
        }
      }
      return { ok: true, value: mission };
    },

    sweepHaltTimeouts: (at) => {
      const resumed: string[] = [];
      for (const mission of options.store.getState().missions) {
        if (missionHaltTimeoutDecision(mission, at) !== 'resume') continue;
        // 复用同一写面的 resumeMission（同一份裁决 / 检查点 / 级联）；扫到点的那拍才恢复。
        const outcome = writer.resumeMission(mission.id, { reason: '挂起超时自动恢复（haltPolicy.maxWaitSec 到点）' });
        if (outcome.ok && mission.phase === 'halted') resumed.push(mission.id);
      }
      return resumed;
    },
  };
  return writer;
}
