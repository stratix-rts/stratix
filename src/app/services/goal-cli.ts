/**
 * 文件职责：**goal 爬山循环（SAC E15）内置命令的逻辑体** —— `stratix goal set / show / abort`
 *   三条命令的可测实现；`scripts/stratix-goal.ts` 只是薄入口（解析 argv + 开库 + 打印 + 退出码）。
 *
 * 输入：SQLite 句柄（sql.js 适配器，与 StratixDatabase 同口径）+ 一条命令的参数
 *   + 可选读口（轨迹文件读口，show 用；缺省 fs 同步读）。
 * 输出：结构化结果（ok / code / message / goal / 轨迹尾部）—— 人读的排版归脚本入口。
 *
 * 语义（SPEC E15 §内置命令）：
 *   - `set`：给任务挂 goal（version=1、phase=climbing、round=0、bestScore=null）。
 *     已有 climbing 的 goal ⇒ 拒（先 abort 再 set；不偷偷覆盖爬到一半的目标）；
 *     终态 goal（converged / stalled / aborted）允许重新挂（新一轮爬山的起点）。
 *     trailFile **不写**（保持缺省）—— 缺省路径规则只在 goal-service 的 trailPathOf 一处。
 *   - `show`：当前 goal 快照 + 轨迹尾部（最多 10 行，最新在后；没有轨迹文件 = 还没跑过轮次）。
 *   - `abort`：置 phase=aborted（abortGoalRound 的裁决落库），其余字段原样保留；
 *     幂等：已是 aborted 再 abort 仍回 ok（如实说明「已是」）。
 *
 * 禁止事项：
 *   1. 在这里排版人读输出 —— 排版归 scripts 入口；这里只回结构化事实；
 *   2. 绕过 DAO 直写 SQL —— goal 的序列化 / 校验 / COALESCE 语义全在 task-record-dao
 *      （serializeGoal / parseGoal / upsertTask），这里 loadTaskById → 改 goal → upsertTask；
 *   3. 在 set 时改任务相位 —— goal.phase 是 goal 自己的字段，任务相位不动（SPEC 铁律）。
 */

import { readFileSync } from 'fs';
import { join } from 'path';

import type { TaskGoal } from '@stratix-rts/task-engine';

import { abortGoalRound } from '../../core/goal';
import { buildEventPacket } from '../../core/needs-you/event-packet';
import { MAX_GOAL_TEXT_LEN } from '../../core/types';

import { normalizeGoalMaxRounds } from './goal-service';
import { createCopilotEventsArchive } from './persistence/copilot-events-archive-node';
import type { SqliteDatabaseLike } from './persistence/game-save-dao';
import { loadTaskById, upsertTask } from './persistence/task-record-dao';

/** 失败码（→ 脚本入口映射退出码：全部 1；用法错误在脚本层就是 2）。 */
export type GoalCliErrorCode =
  | 'task_not_found'
  | 'goal_missing'
  | 'goal_already_climbing'
  | 'goal_text_invalid';

/** 结构化结果（ok = 退出码 0；!ok = 退出码 1，message 说明原因）。 */
export type GoalCliOutcome =
  | {
      readonly ok: true;
      /** 人读的一句话结论（脚本入口原样打印）。 */
      readonly message: string;
      /** 命令作用后的 goal 快照（set / show / abort 都带）。 */
      readonly goal: TaskGoal;
      /** show：轨迹尾部（最多 10 行，文件里最早 → 最新；没跑过轮次 = 空数组）。 */
      readonly trailLines?: readonly string[];
      /**
       * abort：这次调用是否发生了真迁移（climbing → aborted）。幂等 no-op（已是 aborted）
       * 回 false —— 事件包（goal_aborted）只在真迁移时发，重复 abort 不重复广播。
       */
      readonly transitioned?: boolean;
    }
  | {
      readonly ok: false;
      readonly code: GoalCliErrorCode;
      readonly message: string;
    };

export interface GoalSetInput {
  readonly command: 'set';
  readonly taskId: string;
  /** goal 文本（trim 后必须非空、≤ MAX_GOAL_TEXT_LEN）。 */
  readonly text: string;
  /** 触顶上限（非正整数 / 缺省 ⇒ DEFAULT_GOAL_MAX_ROUNDS，上限 MAX_GOAL_ROUNDS）。 */
  readonly maxRounds?: number | null;
}

export interface GoalShowInput {
  readonly command: 'show';
  readonly taskId: string;
}

export interface GoalAbortInput {
  readonly command: 'abort';
  readonly taskId: string;
}

export type GoalCliInput = GoalSetInput | GoalShowInput | GoalAbortInput;

/** 轨迹读口的可选注入口（单测假盘；缺省 fs 同步读，读不到 = 没有轨迹）。 */
export interface GoalCliReadPort {
  readonly readTextFile?: (path: string) => string | null;
  /** dataDir（show 解析缺省轨迹路径用；没给且 goal.trailFile 也没有 = 不读轨迹）。 */
  readonly dataDir?: string;
}

/** show 的轨迹尾部行数（与 goal-service describeGoal 的「尾 10 行」同一口径）。 */
const TRAIL_TAIL_LINES = 10;

/** goal 缺省轨迹路径（与 goal-service 的 trailPathOf 同一条规则；规则值只有一份的另一半）。 */
export function goalDefaultTrailPath(dataDir: string, taskId: string): string {
  return join(dataDir, 'task-artifacts', taskId, 'goal-trail.jsonl');
}

/** 轨迹文件 → 尾部 N 行（原文；坏行原样带出 —— parse 的粗筛在 decodeGoalTrailLine，这里不筛）。 */
function trailTail(
  goal: TaskGoal,
  taskId: string,
  deps: GoalCliReadPort
): readonly string[] {
  const path = goal.trailFile ?? (deps.dataDir ? goalDefaultTrailPath(deps.dataDir, taskId) : null);
  if (path === null) return [];
  const read = deps.readTextFile ?? ((p: string): string | null => {
    try {
      return readFileSync(p, 'utf8');
    } catch {
      return null;
    }
  });
  const raw = read(path);
  if (typeof raw !== 'string' || raw.length === 0) return [];
  const lines = raw.split('\n').filter((line) => line.trim() !== '');
  return lines.slice(-TRAIL_TAIL_LINES);
}

/**
 * abort 成功后发一条 `goal_aborted` 事件包进共享档案（SAC E15 的 D11 衔接）：
 * CLI 是离线面（直写 SQLite、不经进程内 emitEvent），事件直接追加 `<dataDir>/copilot-events.jsonl`
 * —— 与网关共享存档实例同一个文件、同一套滚动纪律（文件是真相，跨进程追加读档时重读）。
 * 返回是否追加成功；失败只回 false（旁路观测面，不拦 abort 本身 —— abort 已落库）。
 */
export async function emitGoalAbortedEvent(options: {
  readonly dataDir: string;
  readonly taskId: string;
  readonly goal: TaskGoal;
  readonly now?: number;
}): Promise<boolean> {
  try {
    const archive = createCopilotEventsArchive(options.dataDir);
    await archive.append(
      buildEventPacket(
        {
          kind: 'goal_aborted',
          taskId: options.taskId,
          // CLI 的 abort 不带分数与轮次快照事实（半轮取消，分数无从谈起）—— 对应键不出现。
          score: null,
          round: null,
          goalVersion: options.goal.version,
        },
        options.now,
      ),
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * 跑一条 goal 命令（同步 —— sql.js 适配器与 DAO 都是同步面）。
 * 读-改-写之间没有 await 点 ⇒ 不存在并发撕单（CLI 与网关同开一个库文件的并发语义
 * 见报告：CLI 挂 goal 后需重启网关才进泵视野）。
 */
export function runGoalCli(
  db: SqliteDatabaseLike,
  input: GoalCliInput,
  deps: GoalCliReadPort = {}
): GoalCliOutcome {
  const record = loadTaskById(db, input.taskId);
  if (!record) {
    return { ok: false, code: 'task_not_found', message: `任务不存在：${input.taskId}` };
  }

  if (input.command === 'set') {
    const existing = record.goal;
    if (existing !== undefined && existing.phase === 'climbing') {
      return {
        ok: false,
        code: 'goal_already_climbing',
        message: `任务 ${input.taskId} 已有 climbing 的 goal（version=${existing.version}）：先 abort 再 set，不偷偷覆盖爬到一半的目标`,
      };
    }
    const text = typeof input.text === 'string' ? input.text.trim() : '';
    if (text.length === 0 || text.length > MAX_GOAL_TEXT_LEN) {
      return {
        ok: false,
        code: 'goal_text_invalid',
        message: `goal 文本不合法（trim 后必须非空且 ≤ ${MAX_GOAL_TEXT_LEN} 字符）`,
      };
    }
    const goal: TaskGoal = {
      text,
      version: 1,
      phase: 'climbing' as const,
      maxRounds: normalizeGoalMaxRounds(input.maxRounds ?? null),
      round: 0,
      bestScore: null,
    };
    upsertTask(db, { ...record, goal });
    return {
      ok: true,
      message: `goal 已挂到 ${input.taskId}（version=1 phase=climbing maxRounds=${goal.maxRounds}）`,
      goal,
    };
  }

  const goal = record.goal;
  if (goal === undefined) {
    return {
      ok: false,
      code: 'goal_missing',
      message: `任务 ${input.taskId} 没有 goal（先用 goal set 挂一个）`,
    };
  }

  if (input.command === 'show') {
    return {
      ok: true,
      message:
        goal.phase === 'climbing'
          ? `climbing：round ${goal.round}/${goal.maxRounds}，bestScore=${String(goal.bestScore)}，version=${goal.version}`
          : `${goal.phase}：round ${goal.round}/${goal.maxRounds}，bestScore=${String(goal.bestScore)}，version=${goal.version}`,
      goal,
      trailLines: trailTail(goal, input.taskId, deps),
    };
  }

  // abort：abortGoalRound 只置 phase，其余字段原样保留；幂等（再 abort 仍 ok，但不重复发事件）。
  const decision = abortGoalRound(goal);
  const next = decision.next;
  if (goal.phase !== 'aborted') {
    upsertTask(db, { ...record, goal: next });
    return { ok: true, message: `goal 已置 aborted（${input.taskId}）`, goal: next, transitioned: true };
  }
  return { ok: true, message: `goal 已是 aborted（${input.taskId}，幂等 no-op）`, goal: next, transitioned: false };
}
