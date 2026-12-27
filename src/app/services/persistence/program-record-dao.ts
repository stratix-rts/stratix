/**
 * 文件职责：**programs 表**（SAC W4，schema v22）的 SQLite DAO —— program 级 goal 编组
 *   实体的「表 + 读写」。goal 挂在 program 上（爬山单位 = 目标版本），task 只挂 SPEC 合同、
 *   经 `character_tasks.program_id` 反查归属（那半边在 task-record-dao）。
 *
 * 输入：一个 sql.js 适配器兼容的连接（`SqliteDatabaseLike`：prepare + exec）
 *   + 写入侧的 `PersistedProgramRecord`（program-service 的裁决产物）；读取侧给 program id。
 * 输出：
 *   - `ensureProgramsTable` —— 建表（幂等；与 StratixDatabase 的 migratePrograms 同构）；
 *   - `upsertProgram` —— 幂等写一行（按 id 冲突全字段覆盖 —— 聚合推进每轮写同一条）；
 *   - `findProgramById` —— 一行或 null；
 *   - `parseProgramRecord` —— 行 → 记录（**读口不抛**：坏 JSON / 缺字段 / 词表外相位 /
 *     负轮次 / 非数分数 / 行不存在 ⇒ null，绝不把半截状态泄给消费方）。
 *
 * 禁止事项：
 *   1. 不在这里做聚合裁决 —— 状态机在 core/goal/program-climb（纯模块），这里只存取；
 *   2. 不拼 SQL 字符串 —— 值一律参数绑定（?），表名常量不出现在插值里；
 *   3. 无界增长 —— scoreHistory 每聚合轮一条、轮次 ≤ maxRounds ≤ MAX_GOAL_ROUNDS(50)，
 *      读口对超界分数历史按界内截断（防御性剪枝，正常写方本就有界）。
 *
 * 表结构与 src/stratix-database/StratixDatabase.ts 的 migratePrograms DDL 同构（两处同步改）。
 *
 * @since SAC W4（program 级 goal 编组）。
 */

import type { GoalPhase } from '@stratix-rts/task-engine';

import type { ProgramHumanReview } from '../../../core/goal/program-climb';
import { normalizeProgramPhase } from '../../../core/goal/program-climb';

import type { SqliteDatabaseLike } from './game-save-dao';

/** programs 表名（与 StratixDatabase 里的 DDL 同名 —— 改一处必须同步另一处）。 */
export const PROGRAMS_TABLE = 'programs';

/** goal_phase 的词表（复用 E15 的 GoalPhase；与建表 CHECK 同一份清单）。 */
const PROGRAM_PHASES: readonly GoalPhase[] = ['climbing', 'converged', 'stalled', 'aborted'];

/** scoreHistory 的界（防御性读口剪枝用；正常写方 ≤ maxRounds ≤ 50 条）。 */
const MAX_SCORE_HISTORY = 50;

/**
 * programs 的一行（与 core 的 ProgramState 同构；序列化边界在这里 ——
 * scoreHistory / humanReview 是 JSON 列，其余是标量列）。
 */
export interface PersistedProgramRecord {
  readonly id: string;
  readonly goalText: string;
  readonly goalVersion: number;
  readonly goalPhase: GoalPhase;
  readonly maxRounds: number;
  readonly round: number;
  readonly scoreHistory: readonly number[];
  readonly humanReview: ProgramHumanReview;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/**
 * 建表（IF NOT EXISTS：幂等，旧库新库都能直接调）。
 * 与 StratixDatabase 的 migratePrograms DDL 同构；那边负责 schema_version 迁移记录，
 * 这里是 DAO 自立兜底（CLI / 独立开库路径不经 StratixDatabase 的迁移链）。
 */
export function ensureProgramsTable(db: SqliteDatabaseLike): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ${PROGRAMS_TABLE} (
      id TEXT PRIMARY KEY,
      goal_text TEXT NOT NULL,
      goal_version INTEGER NOT NULL,
      goal_phase TEXT NOT NULL CHECK (goal_phase IN ('climbing', 'converged', 'stalled', 'aborted')),
      max_rounds INTEGER NOT NULL,
      round INTEGER NOT NULL,
      score_history TEXT NOT NULL DEFAULT '[]',
      human_review TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `);
}

/**
 * 写一条 program（幂等 upsert：按 id 冲突全字段覆盖 —— 聚合推进每轮写同一条，
 * 最后一次写 = 当前状态）。
 */
export function upsertProgram(db: SqliteDatabaseLike, record: PersistedProgramRecord): void {
  db.prepare(`
    INSERT INTO ${PROGRAMS_TABLE}
      (id, goal_text, goal_version, goal_phase, max_rounds, round, score_history, human_review, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      goal_text = excluded.goal_text,
      goal_version = excluded.goal_version,
      goal_phase = excluded.goal_phase,
      max_rounds = excluded.max_rounds,
      round = excluded.round,
      score_history = excluded.score_history,
      human_review = excluded.human_review,
      created_at = excluded.created_at,
      updated_at = excluded.updated_at
  `).run(
    record.id,
    record.goalText,
    record.goalVersion,
    record.goalPhase,
    record.maxRounds,
    record.round,
    JSON.stringify(record.scoreHistory),
    JSON.stringify(record.humanReview),
    record.createdAt,
    record.updatedAt,
  );
}

/** 按 id 读一条 program；不存在 / 形状不对 ⇒ null（读口不抛）。 */
export function findProgramById(
  db: SqliteDatabaseLike,
  programId: string,
): PersistedProgramRecord | null {
  const row = db
    .prepare(
      `SELECT id, goal_text, goal_version, goal_phase, max_rounds, round, score_history, human_review, created_at, updated_at
       FROM ${PROGRAMS_TABLE}
       WHERE id = ?
       LIMIT 1`
    )
    .get(programId) as Record<string, unknown> | undefined;
  return row ? parseProgramRecord(row) : null;
}

/**
 * 行 → 记录。**读口不抛**：任何一处形状不对（缺字段 / 类型不符 / 词表外相位 / 负轮次 /
 * 非数分数历史 / 坏人审 JSON）⇒ 整行判 null —— 与 task-record-dao 的 parseGoal / parseLink
 * 同一口径（绝不把半截状态泄给消费方）。
 */
export function parseProgramRecord(row: Record<string, unknown>): PersistedProgramRecord | null {
  const id = row.id;
  const goalText = row.goal_text;
  const goalVersion = row.goal_version;
  const goalPhase = normalizeProgramPhase(row.goal_phase);
  if (
    typeof id !== 'string' ||
    id.length === 0 ||
    typeof goalText !== 'string' ||
    goalText.length === 0 ||
    typeof goalVersion !== 'number' ||
    !Number.isInteger(goalVersion) ||
    goalVersion < 1
  ) {
    return null;
  }
  // 词表外的原值进不了归一结果（normalizeProgramPhase 把它们归成 climbing）——
  // 只有原值就在词表内才认这一行（坏值按「没有这条 program」处理，不静默改写历史）。
  if (!(PROGRAM_PHASES as readonly unknown[]).includes(row.goal_phase)) return null;
  const maxRounds = row.max_rounds;
  const round = row.round;
  if (
    typeof maxRounds !== 'number' ||
    !Number.isInteger(maxRounds) ||
    maxRounds < 1 ||
    typeof round !== 'number' ||
    !Number.isInteger(round) ||
    round < 0
  ) {
    return null;
  }
  const scoreHistory = parseScoreHistory(row.score_history);
  if (scoreHistory === null) return null;
  const humanReview = parseHumanReview(row.human_review);
  if (humanReview === null) return null;
  const createdAt = row.created_at;
  const updatedAt = row.updated_at;
  if (
    typeof createdAt !== 'number' ||
    !Number.isFinite(createdAt) ||
    typeof updatedAt !== 'number' ||
    !Number.isFinite(updatedAt)
  ) {
    return null;
  }
  return {
    id,
    goalText,
    goalVersion,
    goalPhase,
    maxRounds,
    round,
    scoreHistory,
    humanReview,
    createdAt,
    updatedAt,
  };
}

/** `score_history` JSON 数组 → 分数数组（非数 / 超界 / 坏 JSON ⇒ null；防御性截到前 50 条）。 */
function parseScoreHistory(raw: unknown): readonly number[] | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  if (parsed.some((score) => typeof score !== 'number' || !Number.isFinite(score))) return null;
  return parsed.slice(0, MAX_SCORE_HISTORY);
}

/** `human_review` JSON → 人审节点（缺列 = 没人审过；形状不对 ⇒ null）。 */
function parseHumanReview(raw: unknown): ProgramHumanReview | null {
  if (raw === null || raw === undefined) return { passed: false };
  if (typeof raw !== 'string' || raw.length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const source = parsed as Record<string, unknown>;
  if (typeof source.passed !== 'boolean') return null;
  if (source.at !== undefined && (typeof source.at !== 'number' || !Number.isFinite(source.at))) {
    return null;
  }
  return source.at === undefined
    ? { passed: source.passed }
    : { passed: source.passed, at: source.at };
}
