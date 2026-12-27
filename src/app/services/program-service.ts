/**
 * 文件职责：**program 级 goal 编组的服务层**（SAC W4）—— 把 core/goal/program-climb 的纯裁决
 *   接上持久化、叶子捞取、人审证据与泵订阅：
 *   ① createProgram / describeProgram / advanceProgram：MCP 三工具（program_create / program_get /
 *      program_advance）的服务面 —— create 建档（climbing、round 0、人审未过）；get 只读快照 +
 *      叶子列表 + 聚合分历史 + 轨迹尾部；advance 读人审证据（可选）→ 捞叶子 → 纯状态机聚合裁决 →
 *      落库 + 轨迹 jsonl 追加一行；
 *   ② attachTask：把一条任务挂成 program 的叶子（store 写 programId + 落库）—— 编组的入口缝
 *      （MCP 面按合同只有三件工具，挂叶子经服务面 / 后续 CLI，不占工具位）；
 *   ③ 泵订阅（bus）：program 下叶子任务结局上报（task.completed / task.failed / task.cancelled）
 *      时自动聚合推进 program（复用 E15 的 goal_advance 模式 —— 结局即聚合时机，人审证据不在
 *      泵面，泵只聚合事实）。
 * 输入：core 写面（store）、落库口、programs 表连接、dataDir（轨迹与叶子分数信号）、时钟。
 * 输出：ProgramCreateOutcome / ProgramDescribeOutcome / ProgramAdvanceOutcome + 泵副作用。
 * 禁止事项：
 *   1. 改任务相位 —— program.goalPhase 复用 E15 的 GoalPhase（独立字段）；本服务只经
 *      advanceProgramRound 的裁决改 program，绝不碰 task.status / pipeline（收尾流程归既有泵）；
 *   2. 编造人审 —— 人审只认人审证据文件（顶层布尔 passed 的 JSON）；读不了 ⇒
 *      program_evidence_unreadable，绝不猜；没给 ref = 不动人审字段（泵面就是没给）；
 *   3. E15 task 级 goal 零改动 —— 叶子分数**只读**叶子的 goal 轨迹最新一行
 *      （readLatestGoalTrailLine），不推进叶子的 goal、不写叶子任何字段；
 *   4. 无界增长 —— scoreHistory 每聚合轮一条（≤ maxRounds ≤ MAX_GOAL_ROUNDS 50 条）、
 *      轨迹 append-only jsonl（每轮一行）、programs 表行数 = 人建的 program 数；
 *   5. 双重推进 —— 终态 program（converged / stalled / aborted）一律 no-op（泵跳过、
 *      MCP advance 报 program_not_climbing）。
 *
 * @since SAC W4（program 级 goal 编组）。
 */

import { readFileSync, promises as fs } from 'fs';
import { dirname, join } from 'path';

import type { CharacterTask } from '@stratix-rts/task-engine';

import { onWorldEvent } from '../../core/bus';
import {
  advanceProgramRound,
  aggregateProgramScore,
  decodeProgramTrailLine,
  encodeProgramTrailLine,
  normalizeProgramGoalText,
  normalizeProgramMaxRounds,
  type ProgramAction,
  type ProgramLeafTask,
  type ProgramState,
  type ProgramTrailLine,
} from '../../core/goal';
import type { TaskManager } from '../../core/task';
import { MAX_GOAL_TEXT_LEN } from '../../core/types';

import { readLatestGoalTrailLine } from './goal-service';
import type { SqliteDatabaseLike } from './persistence/game-save-dao';
import {
  ensureProgramsTable,
  findProgramById,
  upsertProgram,
  type PersistedProgramRecord,
} from './persistence/program-record-dao';

/* ------------------------------------------------------------------ *
 * 形状
 * ------------------------------------------------------------------ */

/** describeProgram 的轨迹尾部条数（与 goal-service 的 TRAIL_TAIL_LINES 同量级 —— 读口不背包袱）。 */
const TRAIL_TAIL_LINES = 10;

/** 一条叶子在回执里的形状：id + 任务相位 + 最新分数信号（没有 goal ⇒ score 缺席）。 */
export interface ProgramLeafView {
  readonly id: string;
  readonly state: string;
  readonly score?: number;
}

/** program_create 的回执：建档后的 program 快照。 */
export interface ProgramCreateOutcome {
  readonly ok: true;
  readonly program: ProgramState;
}

/** program_get 的回执：program 快照 + 叶子列表 + 轨迹尾部。 */
export interface ProgramDescribeOutcome {
  readonly ok: true;
  readonly programId: string;
  readonly program: ProgramState;
  /** 全部叶子（按 program_id 从任务面捞；按 createdAt, id 稳定排序）。 */
  readonly leaves: readonly ProgramLeafView[];
  /** 最近至多 TRAIL_TAIL_LINES 条轨迹（最旧在前；文件缺失 / 全坏行 ⇒ 空数组）。 */
  readonly trailTail: readonly ProgramTrailLine[];
  /** 轨迹文件的解析路径。 */
  readonly trailFile: string;
}

/** program_advance 的回执：一次聚合的裁决 + 迁移后的 program + 叶子聚合摘要。 */
export interface ProgramAdvanceOutcome {
  readonly ok: true;
  readonly programId: string;
  readonly action: ProgramAction;
  /** 本轮聚合分（0–100；没有可信分数信号 = 0）。 */
  readonly score: number;
  /** 迁移后的 program 状态。 */
  readonly program: ProgramState;
  /** 聚合摘要：叶子总数 / 已收敛数 / 在爬数。 */
  readonly leafSummary: { readonly total: number; readonly converged: number; readonly climbing: number };
}

/** 服务失败的码（MCP-SPEC 附录 A 前三码同名；后两码只在服务面 —— MCP 入参门先拦住对应工况）。 */
export type ProgramServiceFailure =
  | { readonly ok: false; readonly code: 'program_not_found'; readonly message: string }
  | {
      readonly ok: false;
      readonly code: 'program_not_climbing';
      readonly message: string;
      readonly phase: string;
    }
  | {
      readonly ok: false;
      readonly code: 'program_evidence_unreadable';
      readonly message: string;
      /** 读不了的人审证据文件路径（MCP 回执的 details.ref）。 */
      readonly ref: string;
    }
  | { readonly ok: false; readonly code: 'program_text_invalid'; readonly message: string }
  | {
      readonly ok: false;
      readonly code: 'program_task_conflict';
      readonly message: string;
      /** 任务当前挂着的 program id（一棵树只归一个 program）。 */
      readonly attachedTo: string;
    };

export interface ProgramServiceDeps {
  /** core 写面（attach 写 task.programId，与 goal-service 的 writeGoal 同一先例）。 */
  readonly manager: Pick<TaskManager, 'store'>;
  /** 任务落库口（attach 后经它落 character_tasks.program_id 列）。 */
  readonly persistTask: (task: CharacterTask) => void;
  /** programs 表连接（与 StratixDatabase 同一份库；ensure + 读写都在这条连接上）。 */
  readonly db: SqliteDatabaseLike;
  readonly dataDir: string;
  readonly logger?: (line: string) => void;
  readonly now?: () => number;
  /** 轨迹文件读口（缺省 fs —— 单测注入假盘）。 */
  readonly readTrail?: (path: string) => Promise<string>;
  /** 轨迹追加口（缺省 mkdir + appendFile —— 单测注入假盘）。 */
  readonly appendTrail?: (path: string, line: string) => Promise<void>;
}

export interface ProgramService {
  /** program_create：建档（climbing、round 0、goalVersion 1、人审未过）。 */
  createProgram(goalText: string, maxRounds?: number | null): Promise<ProgramCreateOutcome | ProgramServiceFailure>;
  /** program_get：只读快照 + 叶子列表 + 轨迹尾部（终态 program 也可读）。 */
  describeProgram(programId: string): Promise<ProgramDescribeOutcome | ProgramServiceFailure>;
  /**
   * program_advance：读人审证据（可选）→ 捞叶子 → 聚合裁决 → 落库 + 轨迹一行。
   * humanReviewRef 缺省 = 不动人审字段（只聚合叶子事实）；给了读不了 ⇒ program_evidence_unreadable。
   */
  advanceProgram(
    programId: string,
    humanReviewRef?: string | null,
  ): Promise<ProgramAdvanceOutcome | ProgramServiceFailure>;
  /** attachTask：把一条任务挂成 program 的叶子（program 须在 climbing；幂等 —— 重复挂同一条直过）。 */
  attachTask(programId: string, taskId: string): Promise<ProgramServiceFailure | { readonly ok: true; readonly programId: string; readonly taskId: string }>;
  /** 退订总线（进程收尾用）。 */
  stop(): void;
}

/* ------------------------------------------------------------------ *
 * 组装
 * ------------------------------------------------------------------ */

export function createProgramService(deps: ProgramServiceDeps): ProgramService {
  const logger = deps.logger ?? ((): void => undefined);
  const now = deps.now ?? ((): number => Date.now());
  const readTrail = deps.readTrail ?? ((path: string) => fs.readFile(path, 'utf8'));
  const appendTrail =
    deps.appendTrail ??
    (async (path: string, line: string): Promise<void> => {
      await fs.mkdir(dirname(path), { recursive: true });
      await fs.appendFile(path, `${line}\n`, 'utf8');
    });

  /** 建表兜底（幂等；StratixDatabase 的迁移链已在组合根跑过同一份 DDL，这里对独立开库路径兜底）。 */
  ensureProgramsTable(deps.db);

  let seq = 0;

  const findTask = (taskId: string): CharacterTask | null =>
    deps.manager.store.getState().tasks?.find((item) => item.id === taskId) ?? null;

  const findProgram = (programId: string): PersistedProgramRecord | null =>
    findProgramById(deps.db, programId);

  /** 轨迹路径：`<dataDir>/program-artifacts/<programId>/program-trail.jsonl`（规则只有一份）。 */
  const trailPathOf = (programId: string): string =>
    join(deps.dataDir, 'program-artifacts', programId, 'program-trail.jsonl');

  /** 捞叶子：store 里 programId 命中的全部任务 → 叶子快照（state = 任务相位原文；分数读 goal 轨迹）。 */
  const collectLeaves = (programId: string): readonly ProgramLeafTask[] => {
    const tasks = (deps.manager.store.getState().tasks ?? []).filter((item) => item.programId === programId);
    return tasks.map((task) => {
      const latest = readLatestGoalTrailLine(deps.dataDir, task);
      return {
        id: task.id,
        state: task.status,
        ...(latest ? { score: latest.score } : {}),
      };
    });
  };

  /** 人审证据装载：人审 JSON（顶层布尔 passed，可选数 at）→ 结构；读不了 / 形状不对 ⇒ null。 */
  const loadHumanReviewEvidence = (
    ref: string,
  ): { readonly passed: boolean; readonly at?: number } | null => {
    let raw: string;
    try {
      raw = readFileSync(ref, 'utf8');
    } catch {
      return null;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
      const source = parsed as Record<string, unknown>;
      if (typeof source.passed !== 'boolean') return null;
      if (source.at !== undefined && (typeof source.at !== 'number' || !Number.isFinite(source.at))) {
        return null;
      }
      return source.at === undefined
        ? { passed: source.passed }
        : { passed: source.passed, at: source.at };
    } catch {
      return null;
    }
  };

  /** not_found / not_climbing 的前置检查（advance / attach 两口共用）。 */
  const climbingProgramOf = (
    programId: string,
  ): { program: PersistedProgramRecord } | ProgramServiceFailure => {
    const program = findProgram(programId);
    if (!program) {
      return { ok: false, code: 'program_not_found', message: `program ${programId} 不存在` };
    }
    if (program.goalPhase !== 'climbing') {
      return {
        ok: false,
        code: 'program_not_climbing',
        message: `program ${programId} 已不在推进（phase=${program.goalPhase}）`,
        phase: program.goalPhase,
      };
    }
    return { program };
  };

  /** 聚合推进的统一写面：纯裁决 → 盖 updatedAt → 落库 + 轨迹一行 → 回执。 */
  const aggregateAndPersist = (
    program: PersistedProgramRecord,
    leaves: readonly ProgramLeafTask[],
  ): ProgramAdvanceOutcome => {
    const decision = advanceProgramRound({ program, leafTasks: leaves });
    // updatedAt 由服务层盖（纯模块零时钟 —— E15 同一口径：时间戳归 IO 边界）。
    const next: ProgramState = { ...decision.next, updatedAt: now() };
    upsertProgram(deps.db, next);
    const trailFile = trailPathOf(program.id);
    const line: ProgramTrailLine = {
      round: next.round,
      goalVersion: next.goalVersion,
      score: aggregateProgramScore(leaves),
      action: decision.action,
      leaves: leaves.length,
      converged: leaves.filter((leaf) => leaf.state === 'completed').length,
      at: next.updatedAt,
    };
    void appendTrail(trailFile, encodeProgramTrailLine(line)).catch((error: unknown) =>
      logger(`[program] ${program.id} 轨迹落盘失败（${trailFile}）：${describeError(error)}`)
    );
    logger(
      `[program] ${program.id} 第 ${next.round} 轮聚合：${decision.action}` +
        `（score=${line.score}，叶子 ${line.converged}/${line.leaves} 收敛，phase=${next.goalPhase}）`
    );
    return {
      ok: true,
      programId: program.id,
      action: decision.action,
      score: line.score,
      program: next,
      leafSummary: {
        total: leaves.length,
        converged: line.converged,
        climbing: leaves.filter((leaf) => leaf.state === 'queued' || leaf.state === 'running' || leaf.state === 'awaiting_approval').length,
      },
    };
  };

  /** 聚合分（回执 / 轨迹行用）：core 的 aggregateProgramScore 是唯一实现（W5 单一事实源同一课）。 */

  // —— 泵订阅：叶子任务结局上报（completed / failed / cancelled）⇒ 聚合推进所属 program。
  // 人审证据不在泵面（泵只聚合叶子事实 —— 卡人审的轮如实落 blocked-human-review，等人审证据）。
  const unsubscribe = onWorldEvent((event) => {
    if (event.type !== 'task.completed' && event.type !== 'task.failed' && event.type !== 'task.cancelled') {
      return;
    }
    const task = event.task;
    if (!task || task.programId === undefined) return;
    const program = findProgram(task.programId);
    if (!program || program.goalPhase !== 'climbing') return;
    const leaves = collectLeaves(task.programId);
    aggregateAndPersist(program, leaves);
  });

  return {
    createProgram: async (goalText, maxRounds) => {
      const text = normalizeProgramGoalText(goalText);
      if (text === null || Array.from(text).length > MAX_GOAL_TEXT_LEN) {
        return {
          ok: false,
          code: 'program_text_invalid',
          message: `goal 文本必须是 1–${MAX_GOAL_TEXT_LEN} 码点的非空白字符串`,
        };
      }
      const stamp = now();
      const program: ProgramState = {
        id: `program_${stamp}_${++seq}`,
        goalText: text,
        goalVersion: 1,
        goalPhase: 'climbing',
        maxRounds: normalizeProgramMaxRounds(maxRounds ?? null),
        round: 0,
        scoreHistory: [],
        humanReview: { passed: false },
        createdAt: stamp,
        updatedAt: stamp,
      };
      upsertProgram(deps.db, program);
      logger(`[program] ${program.id} 建档（maxRounds=${program.maxRounds}）—— 叶子经 attachTask 挂入`);
      return { ok: true, program };
    },

    describeProgram: async (programId) => {
      const program = findProgram(programId);
      if (!program) {
        return { ok: false, code: 'program_not_found', message: `program ${programId} 不存在` };
      }
      const leaves = collectLeaves(programId);
      const trailFile = trailPathOf(programId);
      const trailTail: ProgramTrailLine[] = [];
      try {
        const raw = await readTrail(trailFile);
        for (const line of raw.split('\n').slice(-TRAIL_TAIL_LINES)) {
          if (line.trim() === '') continue;
          const decoded = decodeProgramTrailLine(line);
          if (decoded) trailTail.push(decoded);
        }
      } catch {
        // 轨迹还没落（建档后没聚合过）或读不了：如实回空尾部，不影响 program 本体的可读性。
      }
      return { ok: true, programId, program, leaves, trailTail, trailFile };
    },

    advanceProgram: async (programId, humanReviewRef) => {
      const where = climbingProgramOf(programId);
      if (!('program' in where)) return where;
      let program = where.program;
      if (typeof humanReviewRef === 'string' && humanReviewRef.length > 0) {
        const evidence = loadHumanReviewEvidence(humanReviewRef);
        if (evidence === null) {
          return {
            ok: false,
            code: 'program_evidence_unreadable',
            message: `人审证据读不了或形状不对（要一份顶层布尔 passed 的 JSON）：${humanReviewRef}`,
            ref: humanReviewRef,
          };
        }
        // 证据落档：passed=true 时翻人审节点（at 取证据里的，缺省取当前时钟）；passed=false
        // 只如实记录「审过但没过」（节点保持未过 —— 下一轮聚合照样 blocked-human-review）。
        program =
          evidence.passed && program.humanReview.passed !== true
            ? {
                ...program,
                humanReview: { passed: true, ...(evidence.at !== undefined ? { at: evidence.at } : { at: now() }) },
              }
            : program;
        upsertProgram(deps.db, program);
      }
      const leaves = collectLeaves(programId);
      return aggregateAndPersist(program, leaves);
    },

    attachTask: async (programId, taskId) => {
      const where = climbingProgramOf(programId);
      if (!('program' in where)) return where;
      const task = findTask(taskId);
      if (!task) {
        return { ok: false, code: 'program_not_found', message: `任务 ${taskId} 不存在` };
      }
      if (task.programId === programId) {
        return { ok: true, programId, taskId }; // 幂等：已挂在本 program 下，直过
      }
      if (task.programId !== undefined) {
        return {
          ok: false,
          code: 'program_task_conflict',
          message: `任务 ${taskId} 已挂在 program ${task.programId} 下（一棵树只归一个 program）`,
          attachedTo: task.programId,
        };
      }
      const next = deps.manager.store.setState((state) => ({
        ...state,
        tasks: state.tasks ? state.tasks.map((item) => (item.id === taskId ? { ...item, programId } : item)) : state.tasks,
      }));
      const updated = next.tasks?.find((item) => item.id === taskId) ?? null;
      if (updated) {
        try {
          deps.persistTask(updated);
        } catch (error) {
          logger(`[program] ${taskId} 落库回调抛错：${describeError(error)}`);
        }
      }
      logger(`[program] ${programId} 挂入叶子 ${taskId}`);
      return { ok: true, programId, taskId };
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
