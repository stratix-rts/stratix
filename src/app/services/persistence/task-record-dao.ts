/**
 * 文件职责：角色任务的 SQLite DAO（task_037）—— character_tasks 一张表的建表 / upsert / 按角色读最近 N 条。
 *   **只做数据搬运**：序列化、参数绑定、行映射。
 * 输入：一个 better-sqlite3 兼容的数据库连接（SqliteDatabaseLike）+ 持久化记录。
 * 输出：行 ↔ 记录（PersistedTaskRecord）的映射。
 * 禁止事项：
 *   1. import fs / path / electron —— 本文件不知道连接从哪来（生产 = stratix-database 单例，
 *      测试 = 内存/临时文件库），才能同时跑在主进程与单测里；
 *   2. 认识 hud / core 类型 —— 行映射的输入输出是**纯持久化形状**，
 *      「库行 ↔ CharacterTask」的翻译归调用方（task-service 的 TaskPersistRecord 与之同构）；
 *   3. 在这里定业务规则（何时写入、守门拦截）—— 时机与守门归 task-service；
 *   4. 拼 SQL 字符串 —— 一律参数绑定（?），表名常量不出现在插值里。
 *
 * why 独立表而不落 character_chat_messages（task_037 规格二选一，选独立表；表名从 tasks 调整为
 * character_tasks：v1 起已有一张 agent 平台的 tasks 表（task_id 主键），同名必撞）：
 *   任务与聊天是两条审计通道 —— 聊天是「人 ↔ 角色对话」（role 词表 / 会话回执 / 回填抽屉），
 *   任务是「派发 → 执行 → 产出」（状态机时间戳 / 全文输出 / 队列审计）。混进一张表
 *   要么给聊天表加一堆任务专用列（role 词表被撑破），要么把任务输出伪装成 assistant 消息
 *   （聊天历史回填时真假对话混流）。分离后两边各自的窗口、索引、审计语义都干净。
 *
 * 表名 character_tasks（why 不叫 tasks 见 CHARACTER_TASKS_TABLE 注释）。
 * 表结构与 src/stratix-database/StratixDatabase.ts 的 createTables/migrate 保持同构
 * （那边管 schema_version 迁移（v5），这边管 IF NOT EXISTS + 旧 CHECK 重建兜底：DAO 单独在
 * 旧库/测试库上也能就位 —— 四态 CHECK 老表必须先重建，否则 upsert cancelled 会炸约束）。
 *
 * ============ status CHECK 六态迁移（task_049，沿用 047 重建方案）============
 * @since v3.25 在五态之上扩 awaiting_approval（任务审批门）。仍走重建（CHECK 不可 ALTER）：
 *   五态表 → 临时表 character_tasks_v7（六态 CHECK + artifacts + plan 列）→ INSERT SELECT
 *   搬数据（五态都是六态子集，无冲突行；plan 列新建表缺省 ''）→ DROP → RENAME。
 *   指纹：建表 DDL 含 'awaiting_approval'；重建前置条件：artifacts 列已兑底
 *   （ensureArtifactsColumn 先行 —— INSERT SELECT 要引用它）。
 * 老库全谱：v4 四态 →（047 重建）五态 →（048 ALTER）+artifacts →（049 重建）六态+plan；
 *   v5 → 先 ALTER artifacts 再重建六态；v6 → 直接重建六态；v7 新库零成本直过。
 *
 * ============ status CHECK 五态迁移（task_047）============
 * SQLite 的 CHECK 约束不可 ALTER（既不能改也不能删），扩词表只有重建表一条路：
 *   建新表 → INSERT SELECT 搬数据 → DROP 旧表 → RENAME。选**重建时保留 CHECK（五态）**
 *   而不是干脆去掉 CHECK：词表约束是 DAO 的第一道闸（脏 status 在这里就炸，不流进
 *   loadRecentTasks 的词表归一），重建成本一次性、迁移 SQL 与建表 DDL 同构可审。
 * 老表识别：查 sqlite_master 的建表 DDL 是否已含 'cancelled'（只有 CHECK 里会出现这个词），
 *   含则跳过 —— 幂等，新库（createTables 建的五态表）零成本直过。
 *
 * @since v3.16，task_037；v3.23（task_047）status 词表增 cancelled + 旧表重建迁移；
 *   v3.24（task_048）增 artifacts 列（成果物 JSON，'' = 无；ALTER ADD 可加，无需重建）；
 *   v3.25（task_049）status 词表增 awaiting_approval + 重建迁移 + plan 列（计划草稿全文，
 *   '' = 无；随六态重建携带，六态表缺列时 ALTER ADD 兜底）；
 *   v3.26（task_050）增 aggregateTaskStatusCounts（按角色×状态 GROUP BY 聚合，
 *   派发推荐的成功率/平均耗时数据源）；
 *   v3.27（task_051）增 pipeline_id 列（多 agent 流水线的站任务归属标记，'' = 非流水线
 *   任务；ALTER ADD 兑底）。★写入口径：task-service 的相位快照**不带** pipelineId（它不知道
 *   流水线），只有 app 层 pipeline-service 的 stamp 注入件带 —— upsert 的 CASE 守卫保证
 *   「空串不覆盖已标记值」（否则相位快照会把标记抹掉）。站任务的完整站态（序号/相位）
 *   在 pipelines 表的 steps JSON 里，本列只是「这条任务属于哪条线」的最小归属键，
 *   不冗余存站相位（同一真相只在 pipelines 表）。
 *   v3.36（task_076）增可空 mission_id 列（不增 schema_version），随每次任务快照 upsert / 读回。
 *   v3.3（task_198）增可空 instance_id 列（副本维度；design §1.3.2 步 N1）+ 读口按副本过滤
 *   （步 N2 的 COALESCE 命中口径）。⚠️ 该列与 artifacts / plan 的处置**不同**：
 *   它**带数据**（行归属哪个副本）⇒ 重建迁移必须把它**搬过去**（见下方 rebuild 的 DDL 注释）。
 *   task_1796769725970_1 增 loadInFlightTasks / loadRecentTerminalTasks（副本装载「在办优先 + 历史公平」
 *   的两个纯读口；loadRecentTasks 原样不动 —— 其它调用方还在用）。
 */

import {
  DEFAULT_INSTANCE_ID,
  DEFAULT_TASK_TIMEOUT_MS,
  MISSION_PRIORITIES,
  PULL_TASK_UNASSIGNED_CHARACTER_ID,
  TASK_DIFFICULTIES,
  TASK_FAMILIES,
  TASK_RISKS,
  isGoalPhase,
  isLinkState,
  type GoalPhase,
  type LinkState,
  type MissionPriority,
  type ProjectInstanceId,
  type TaskClaim,
  type TaskDifficulty,
  type TaskFamily,
  type TaskGoal,
  type TaskLabels,
  type TaskLinkRecord,
  type TaskPipeline,
  type TaskRisk,
  type TaskSource,
  type TaskSpec,
  type TaskWorkspaceSpec,
} from '../../../core/types';
// 挂起留痕的**形状**（@since task_1798476695694_22 · S3 T4 §6 组 7）—— 纯类型导入（运行期
// 无依赖边）。why 不经 core/types（contracts）： contracts 的类型再导出清单是冻结面，本单
// 合同没批 packages/contracts 扩域（合同回执只批了 task-record-dao.ts），goal-service 对
// TaskGoal 直引引擎包是同一条既有先例。
import type { TaskHoldRecord } from '@stratix-rts/task-engine';
// 模型事实的**形状**（@since task_1797910368377_15）—— 纯类型导入（运行期无依赖边）。
// why 直接用 core 的形状而不是在本文件另立一份「持久化形状」：模型事实是**同一份事实**
//   （服务端合并 → 落库 → 面板投影），另立一份就要两份映射、两处漂移；
//   core 那份是零 import 的纯类型（LAW-2），类型导入不产生运行期依赖边。
import type { ModelFact, ModelSwitchSource } from '../../../core/usage/model-switch';

import type { SqliteDatabaseLike } from './game-save-dao';
import {
  ensureInstanceIdColumn,
  instanceScopeCondition,
  instanceScopeWhere,
  type InstanceReadOptions,
} from './instance-scope';

/** character_tasks 表名（与 StratixDatabase 里的 DDL 同名 —— 改一处必须同步另一处）。
 * why 不叫 tasks：tasks 表自 v1 起就是 agent 平台的任务队列（task_id 主键 / zone 形状），
 * 角色任务表对齐 character_chat_messages 的先例（character_ 前缀 = 游戏存档域），零冲突。 */
export const CHARACTER_TASKS_TABLE = 'character_tasks';

/** 任务状态词表（与表 CHECK 约束一致，即 core/types.ts 的 TaskStatus；@since v3.25 六态）。 */
export type PersistedTaskStatus =
  | 'queued'
  | 'running'
  | 'awaiting_approval'
  | 'completed'
  | 'failed'
  | 'cancelled';

/** character_tasks 表的一行。id 是 core 侧的任务 id（TEXT 主键 —— core 造 id，库不自增）。 */
export interface PersistedTaskRecord {
  readonly id: string;
  readonly characterId: string;
  readonly prompt: string;
  readonly status: PersistedTaskStatus;
  /**
   * completed=执行结果全文；failed=失败原因；queued/running=空串；
   * @since v3.25 awaiting_approval=计划全文（task_049：挂起快照的 output 落全文，便于审计直读）。
   */
  readonly output: string;
  readonly createdAt: number;
  /** 开工时间；未开工（queued 直达 failed 的守门拦截）为 null。 */
  readonly startedAt: number | null;
  /** 收尾时间；未收尾为 null。 */
  readonly endedAt: number | null;
  /**
   * 任务成果物（task_048）：parseTaskArtifacts 产出的 JSON 字符串（files + summary），
   * '' / 缺省 = 无（解析不出 / 老记录 / 非终态快照）。可选而非必填：老调用方
   * （事件快照路径）与老库行都不携带它，upsert 缺省落 ''。
   */
  readonly artifacts?: string;
  /**
   * 计划草稿全文（task_049）：awaiting_approval（含被驳回待重提）/ 批准后完成的记录携带
   * （审批链路存档：驳回的计划、按哪份计划做完的都在）；'' / 缺省 = 无。
   */
  readonly plan?: string;
  /**
   * 流水线归属（task_051）：站任务由 pipeline-service 的 stamp 注入件标记（pipelines.id），
   * '' / 缺省 = 非流水线任务（task-service 的相位快照都不带）。CASE 守卫写入语义见文件头。
   */
  readonly pipelineId?: string;
  /** 关联 mission（task_076）；null / 缺省 = 普通任务。 */
  readonly missionId?: string | null;
  /**
   * 所属副本（`instance_id` 列镜像；@since v3.3，task_207 / M2-10）。
   *
   * why 现在写这一列：读口按副本过滤（`COALESCE(instance_id, 'wsp_sandbox')` ——
   *   步 N2 口径），而 M2-01 只加了列、**写侧一直没写** ⇒ 任务行永远落 NULL
   *   ⇒ 副本里派的任务在本副本**读不回来**（反倒算进默认沙盒的池子）。
   *   与 characters / sessions / session_events 同一套口径（那是 M2-05…M2-08 补齐的）。
   * 缺省 / null = 未归属（老行 / 不带归属的来件）。
   */
  readonly instanceId?: ProjectInstanceId | null;
  /**
   * @since v3.50（task-timeout）任务自身的单轮执行超时（`timeout_ms` 列镜像）。
   * 写入缺省 = NULL；读取时 NULL（含老行）归一为 DEFAULT_TASK_TIMEOUT_MS（600000）。
   */
  readonly timeoutMs?: number;
  /** 可选 idle 超时；NULL / 缺省 = 不启用。 */
  readonly idleTimeoutMs?: number;
  /** 可选输出事件预算；NULL / 缺省 = 不限。 */
  readonly maxOutputEvents?: number;
  /** 可选幂等派单键；`idempotency_key` 上的部分唯一索引负责跨重启去重。 */
  readonly idempotencyKey?: string;
  /** 派单来源；老行 NULL/缺省表示该字段落地前的历史任务。 */
  readonly driver?: string;
  /**
   * worker 会话 id（steer S1，mission_1796770596115_10）：transport 的 session / done 事件回报的
   * 会话 id 镜像（`session_id` 列）。NULL / 缺省 / 老行 = 没有会话（custom agent 无 session 语义、
   * 守门拦截没进 transport、字段落地前的历史任务）。
   */
  readonly sessionId?: string | null;
  /**
   * 任务来源（SAC A1，`source` 列）：pull = 入队等认领；push = 旧的派单式。
   * 老行 NULL ⇒ **不带这个键**（往返保真，与其余可空列同款）；「缺省即 push」的归一在
   * CharacterTask 映射层兑现（instance-loader-node 的 toCharacterTask）。写侧缺字段时 DAO 保留库里的值。
   */
  readonly source?: TaskSource;
  /** 优先级（`priority` 列，P0–P3）；NULL / 缺省 = 未指定（读方按 DEFAULT_MISSION_PRIORITY）。 */
  readonly priority?: MissionPriority;
  /**
   * 拉取式任务的其余字段（`task_meta` 列，一段 JSON）：spec / labels / family / difficulty /
   * needs / risk / poolHint / claim / pipeline，外加 pull 任务的 workspace（交付合同 —— 认领时
   * 要重算互斥、重启后要原样回执）。记录上是**结构化对象**，序列化归本 DAO；
   * 老行 NULL / 坏 JSON ⇒ 这些键一律不带（读口不抛）。
   */
  readonly workspace?: TaskWorkspaceSpec;
  readonly spec?: TaskSpec;
  readonly labels?: TaskLabels;
  readonly family?: TaskFamily;
  readonly difficulty?: TaskDifficulty;
  readonly needs?: readonly string[];
  readonly risk?: TaskRisk;
  readonly poolHint?: readonly string[];
  readonly claim?: TaskClaim;
  readonly pipeline?: TaskPipeline;
  /**
   * goal 爬山循环状态（SAC E15，`goal` 列，一段 JSON）。NULL / 老行 / 坏 JSON ⇒ **不带这个键**
   * （没有 goal 的任务不进爬山循环；读口不抛，粗筛见 parseGoal）。
   */
  readonly goal?: TaskGoal;
  /**
   * 工作链在档记录（SAC E16，`link` 列，一段 JSON）。NULL / 老行 / 坏 JSON ⇒ **不带这个键**
   * （没有链的任务不在任何衔接判定里；读口不抛，粗筛见 parseLink）。
   */
  readonly link?: TaskLinkRecord;
  /**
   * 所属 program（SAC W4，`program_id` 列）：挂了 program 的任务是它的叶子（聚合推进读这里）。
   * NULL / 老行 / 空串 ⇒ **不带这个键**（不属于任何 program；读写口径与 goal / link 一致）。
   */
  readonly programId?: string;
  /**
   * 任务类型（task-214 契约增补①，`kind` 列）：**词表由项目类型包定义**，本 DAO 只搬运。
   * NULL / 缺省 / 空串 = 没给类型（读口按 DEFAULT_TASK_KIND 归一，不炸）。
   */
  readonly kind?: string;
  /**
   * 批准时刻（task-214 契约增补②，`approved_at` 列）：awaiting_approval → running 的那一刻。
   * NULL / 缺省 = 没被批准过（老行按缺省，不炸）。
   */
  readonly approvedAt?: number | null;
  /**
   * 取消时刻（task-214 契约增补②，`cancelled_at` 列）：queued → cancelled 的那一刻。
   * NULL / 缺省 = 没被取消过（老行按缺省，不炸）。
   */
  readonly cancelledAt?: number | null;
  /** 最近一次计划驳回时刻（task-214 契约增补⑦，`rejected_at` 列）。 */
  readonly rejectedAt?: number | null;
  /** 计划重提次数与真实前置依赖（task-214 契约增补⑦⑧，`task_meta` JSON）。 */
  readonly resubmissionCount?: number;
  readonly dependsOn?: readonly string[];
  /**
   * 挂起留痕（@since task_1798476695694_22 · S3 T4 §6 组 7，`task_meta` JSON 的 `hold` 键）：
   * status 原值不动（core 冻结契约），挂起事实在键里 —— heldAt / previousStatus / reason。
   * 没挂起 ⇒ 不带键（老行 / 已恢复的行逐字不变）；读口 parseTaskMeta 按形状粗筛（坏形状丢键）。
   */
  readonly hold?: TaskHoldRecord;
  /**
   * **run 回执**（@since task_1797896411455_20 · Agent 兼容 S4）—— 本条快照所属那一轮的
   *   run 事实：runId + 受理 / 完成两态 + 观测到的 seq 跨度。
   *
   * why 不落 `character_tasks` 的列：那张表的 DDL 与 `src/stratix-database/StratixDatabase.ts`
   *   **同构且两处同步改**（见本文件 CHARACTER_TASKS_DDL 注释），加列要连那份镜像与
   *   「两处 DDL 同构」的断言一起动 —— 那是另一条线的写域。run 回执是**独立表**
   *   （`task_run_receipts`，见下），一行 = 一条任务当前这一轮的受理事实。
   * 缺省 = 这条快照不带 run 上下文（老写方逐字不变 ⇒ 不写回执行）。
   */
  readonly runReceipt?: PersistedTaskRunReceipt;
  /**
   * **模型事实**（@since task_1797910368377_15）—— 本条快照所属任务的**双字段模型读数**：
   *   名义模型（请求的）+ 实跑模型（usage 回执自报的）+ 切换痕迹。
   *
   * why 不落 `character_tasks` 的列：同 run 回执 —— 那张表的 DDL 与
   *   `src/stratix-database/StratixDatabase.ts` 同构且两处同步改（加列要连那份镜像一起动，
   *   那是另一条线的写域）。模型事实是**独立表**（`task_model_facts`，见下）。
   * 缺省 = 这条快照不带模型事实（老写方逐字不变 ⇒ 不写回执行）。
   */
  readonly modelFact?: ModelFact;
}

/** 词表导出给 IPC 校验层用（主进程拒绝表外 status，别让脏词进 CHECK 约束炸 IPC）。 */
/**
 * 七态重建迁移（task_1798476695694_22）—— **CHECK 词表门**（不是 TS 词表）：
 *
 * TS 侧 {@link PersistedTaskStatus} 保持引擎六值联合（冻结契约：instance-loader /
 * task-result-node 等读口按它窄化，多一字会污染整条投影链）；但 character_tasks.status 的
 * CHECK 词表扩到**七态**（+ 'held'）。why 两层不一致是有意的：
 *   - 本仓**没有任何写方**投 'held' 行（挂起事实走 `task_meta.hold` JSON —— status 原值不动
 *     是 core 冻结契约）；门开在 CHECK 是防「手改库 / 外部工具塞脏词」之外的第三类脏源：
 *     老库存量行若已被手工标过 held（真机出现过），六态 CHECK 会让**整表 UPDATE/重建全炸**
 *     （CHECK 对存量行同样生效）—— 七态门让这类行能被迁移与读口剪枝，而不是把整库锁死。
 *   - IPC 校验层（PERSISTED_TASK_STATUSES 导出）保持六值：主进程照旧拒表外词，
 *     「held 不从 IPC 链路进库」的既有口径不变。
 *
 * 迁移本身沿用 task_047/task_049 的 v5/v7 方案（建新表 → INSERT SELECT 搬数据 → DROP → RENAME）；
 * 旧表识别指纹 = DDL 含 'held'；对六态 / 七态都幂等。旧词表六态是新词表子集，数据零丢失。
 */
export const PERSISTED_TASK_STATUSES: readonly PersistedTaskStatus[] = [
  'queued',
  'running',
  'awaiting_approval',
  'completed',
  'failed',
  'cancelled',
];

/**
 * 按角色×状态聚合的一行（task_050）：派发智能推荐的成功率/平均耗时数据源。
 * count = 该角色该相位的条数；avgDurationMs = 该相位下（ended−started）的平均值
 * （started/ended 任一为 NULL 的行被 AVG 自动排除 —— 未开工/未收尾的行没有耗时可言），
 * 无样本 = null（调用方显示「未知」，不编 0）。
 */
export interface PersistedTaskStatRow {
  readonly characterId: string;
  readonly status: PersistedTaskStatus;
  readonly count: number;
  readonly avgDurationMs: number | null;
}

/** 建表 DDL（七态 CHECK + artifacts + plan + pipeline_id + mission_id + instance_id + timeout_ms）
 *  —— 与 StratixDatabase 的 DDL 同构，两处同步改。
 *  ⚠️ 同构镜像（src/stratix-database/StratixDatabase.ts）本单**不在写范围**（合同回执
 *  missing_paths 点名）：status 词表七态是本文件单侧先行 —— 镜像仍建六态表，但本文件在
 *  ensure 链里先跑七态重建迁移（对六态 / 七态都幂等）⇒ 无论表由哪一侧建出，最终形状都是
 *  七态。旧库升级（镜像侧老 DDL）与新库（本文件 DDL）两条来路收敛到同一个 CHECK 词表。
 *  why instance_id 放最后：与 ALTER ADD 落地的列序一致（新建库与老库升级后形状逐列相同）。 */
const CHARACTER_TASKS_DDL = `
  CREATE TABLE IF NOT EXISTS ${CHARACTER_TASKS_TABLE} (
    id TEXT PRIMARY KEY,
    character_id TEXT NOT NULL,
    prompt TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'awaiting_approval', 'completed', 'failed', 'cancelled', 'held')),
    output TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    started_at INTEGER,
    ended_at INTEGER,
    artifacts TEXT NOT NULL DEFAULT '',
    plan TEXT NOT NULL DEFAULT '',
    pipeline_id TEXT NOT NULL DEFAULT '',
    mission_id TEXT,
    instance_id TEXT,
    timeout_ms INTEGER,
    idle_timeout_ms INTEGER,
    max_output_events INTEGER,
    idempotency_key TEXT,
    driver TEXT,
    session_id TEXT,
    source TEXT,
    priority TEXT,
    task_meta TEXT,
    goal TEXT,
    link TEXT,
    program_id TEXT,
    -- task-214 契约增补：任务类型（kind）/ 批准时刻 / 取消时刻。纯加列 ⇒ 老行 = NULL（缺省即没有）。
    kind TEXT,
    approved_at INTEGER,
    cancelled_at INTEGER,
    rejected_at INTEGER
  )`;

/** 五态重建的临时表名（task_047，v4 → v5）。 */
const CHARACTER_TASKS_MIGRATION_TABLE = 'character_tasks_v5';

/** 六态重建的临时表名（task_049，五态 → 六态；沿用 047 方案）。 */
const CHARACTER_TASKS_V7_MIGRATION_TABLE = 'character_tasks_v7';

/** 七态重建的临时表名（task_1798476695694_22，六态 → 七态；沿用 v5/v7 方案 —— CHECK 不可 ALTER）。 */
const CHARACTER_TASKS_V8_MIGRATION_TABLE = 'character_tasks_v8';

/**
 * 旧表识别（task_047）：character_tasks 的建表 DDL 里是否已含五态 CHECK。
 * 'cancelled' 只会出现在 CHECK 词表里，作为指纹足够；DDL 不存在（表还没有）返回 false，
 * 由调用方走 CREATE IF NOT EXISTS 建五态新表。
 */
function hasFiveStatusCheck(db: SqliteDatabaseLike): boolean {
  const row = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(CHARACTER_TASKS_TABLE) as { sql?: string } | undefined;
  return typeof row?.sql === 'string' && row.sql.includes("'cancelled'");
}

/**
 * 四态老表 → 五态重建迁移（task_047）：SQLite 的 CHECK 不可 ALTER，只能重建表
 * （见文件头「status CHECK 五态迁移」的方案取舍）。幂等：已是五态或表不存在时 no-op。
 * 数据零丢失：INSERT SELECT 全字段搬运（老词表四态都是新词表的子集，无冲突行）。
 *
 * ⚠️ instance_id 一并搬运（@since v3.3，task_198）：与 artifacts / plan 不同，
 *   instance_id **带数据**（这行属于哪个副本）⇒ 重建丢它 = 副本归属被静默抹平。
 *   前置条件：调用方已先 ensureInstanceIdColumn（列不在就炸，与 artifacts 同一纪律）。
 */
function migrateTaskStatusCheckToFive(db: SqliteDatabaseLike): void {
  const tables = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(CHARACTER_TASKS_TABLE) as { name?: string } | undefined;
  if (!tables?.name) return; // 表不存在：交给 ensure 的 CREATE IF NOT EXISTS 建五态新表
  if (hasFiveStatusCheck(db)) return; // 已是五态：幂等直过

  db.exec(`
    CREATE TABLE ${CHARACTER_TASKS_MIGRATION_TABLE} (
      id TEXT PRIMARY KEY,
      character_id TEXT NOT NULL,
      prompt TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
      output TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      started_at INTEGER,
      ended_at INTEGER,
      instance_id TEXT,
      timeout_ms INTEGER,
      idle_timeout_ms INTEGER,
      max_output_events INTEGER,
      idempotency_key TEXT,
      driver TEXT
    );
    INSERT INTO ${CHARACTER_TASKS_MIGRATION_TABLE}
      (id, character_id, prompt, status, output, created_at, started_at, ended_at, instance_id, timeout_ms, idle_timeout_ms, max_output_events, idempotency_key, driver)
      SELECT id, character_id, prompt, status, output, created_at, started_at, ended_at, instance_id, timeout_ms, idle_timeout_ms, max_output_events, idempotency_key, driver
      FROM ${CHARACTER_TASKS_TABLE};
    DROP TABLE ${CHARACTER_TASKS_TABLE};
    ALTER TABLE ${CHARACTER_TASKS_MIGRATION_TABLE} RENAME TO ${CHARACTER_TASKS_TABLE};
    CREATE INDEX IF NOT EXISTS idx_tasks_character
      ON ${CHARACTER_TASKS_TABLE}(character_id, created_at);
  `);
}

/**
 * 旧表识别（task_049）：建表 DDL 是否已含六态 CHECK（'awaiting_approval' 指纹）。
 * 同 hasFiveStatusCheck 的口径：DDL 不存在返回 false，由调用方走 CREATE IF NOT EXISTS。
 */
function hasSixStatusCheck(db: SqliteDatabaseLike): boolean {
  const row = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(CHARACTER_TASKS_TABLE) as { sql?: string } | undefined;
  return typeof row?.sql === 'string' && row.sql.includes("'awaiting_approval'");
}

/**
 * 五态表 → 六态重建迁移（task_049，沿用 047 重建方案）：SQLite 的 CHECK 不可 ALTER，
 * 扩词表只有重建一条路。**前置条件：artifacts 列已就位**（ensureArtifactsColumn 先行 ——
 * INSERT SELECT 要搬运它）。幂等：已是六态或表不存在时 no-op。数据零丢失：五态词表是
 * 六态子集；plan 列是新表才有，老行落缺省 ''。
 *
 * ⚠️ instance_id 一并搬运（@since v3.3，task_198）：同 migrateTaskStatusCheckToFive ——
 *   该列带数据（行属于哪个副本），重建丢它 = 副本归属被静默抹平。
 *   前置条件：ensureInstanceIdColumn 先行（列不在就炸，与 artifacts 同一纪律）。
 */
function migrateTaskStatusCheckToSix(db: SqliteDatabaseLike): void {
  const tables = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(CHARACTER_TASKS_TABLE) as { name?: string } | undefined;
  if (!tables?.name) return; // 表不存在：交给 ensure 的 CREATE IF NOT EXISTS 建六态新表
  if (hasSixStatusCheck(db)) return; // 已是六态：幂等直过

  db.exec(`
    CREATE TABLE ${CHARACTER_TASKS_V7_MIGRATION_TABLE} (
      id TEXT PRIMARY KEY,
      character_id TEXT NOT NULL,
      prompt TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'awaiting_approval', 'completed', 'failed', 'cancelled')),
      output TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      started_at INTEGER,
      ended_at INTEGER,
      artifacts TEXT NOT NULL DEFAULT '',
      plan TEXT NOT NULL DEFAULT '',
      instance_id TEXT,
      timeout_ms INTEGER,
      idle_timeout_ms INTEGER,
      max_output_events INTEGER,
      idempotency_key TEXT,
      driver TEXT
    );
    INSERT INTO ${CHARACTER_TASKS_V7_MIGRATION_TABLE}
      (id, character_id, prompt, status, output, created_at, started_at, ended_at, artifacts, instance_id, timeout_ms, idle_timeout_ms, max_output_events, idempotency_key, driver)
      SELECT id, character_id, prompt, status, output, created_at, started_at, ended_at, artifacts, instance_id, timeout_ms, idle_timeout_ms, max_output_events, idempotency_key, driver
      FROM ${CHARACTER_TASKS_TABLE};
    DROP TABLE ${CHARACTER_TASKS_TABLE};
    ALTER TABLE ${CHARACTER_TASKS_V7_MIGRATION_TABLE} RENAME TO ${CHARACTER_TASKS_TABLE};
    CREATE INDEX IF NOT EXISTS idx_tasks_character
      ON ${CHARACTER_TASKS_TABLE}(character_id, created_at);
  `);
}

/**
 * 旧表识别（task_1798476695694_22）：建表 DDL 是否已含七态 CHECK（'held' 指纹）。
 * 同 hasFiveStatusCheck / hasSixStatusCheck 的口径：DDL 不存在返回 false，由调用方走
 * CREATE IF NOT EXISTS（本文件的 DDL 已是七态）。
 */
function hasSevenStatusCheck(db: SqliteDatabaseLike): boolean {
  const row = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(CHARACTER_TASKS_TABLE) as { sql?: string } | undefined;
  return typeof row?.sql === 'string' && row.sql.includes("'held'");
}

/**
 * 六态表 → 七态重建迁移（task_1798476695694_22，沿用 047/049 重建方案）：SQLite 的 CHECK
 * 不可 ALTER，扩词表只有重建一条路。幂等：已是七态或表不存在时 no-op。数据零丢失：
 * 六态词表是七态子集。
 *
 * why 排在 ensure 链**最尾**：这一条要把全列搬走（含 task_meta / goal / link / program_id /
 *   kind / approved_at / cancelled_at / rejected_at）—— 那些列各自的兑底 ALTER 都在链上前段，
 *   跑到这里时列必已就位（缺列的 INSERT SELECT 会炸，与 v5/v7「先补列后重建」同一纪律）。
 *
 * ⚠️ 同构镜像（src/stratix-database/StratixDatabase.ts）本单不在写范围：镜像建出的六态老表
 *   由本迁移统一收口到七态 —— 两条来路（镜像老 DDL / 本文件七态 DDL）最终形状一致。
 */
function migrateTaskStatusCheckToSeven(db: SqliteDatabaseLike): void {
  const tables = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(CHARACTER_TASKS_TABLE) as { name?: string } | undefined;
  if (!tables?.name) return; // 表不存在：交给 ensure 的 CREATE IF NOT EXISTS 建七态新表
  if (hasSevenStatusCheck(db)) return; // 已是七态：幂等直过

  db.exec(`
    CREATE TABLE ${CHARACTER_TASKS_V8_MIGRATION_TABLE} (
      id TEXT PRIMARY KEY,
      character_id TEXT NOT NULL,
      prompt TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'awaiting_approval', 'completed', 'failed', 'cancelled', 'held')),
      output TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      started_at INTEGER,
      ended_at INTEGER,
      artifacts TEXT NOT NULL DEFAULT '',
      plan TEXT NOT NULL DEFAULT '',
      pipeline_id TEXT NOT NULL DEFAULT '',
      mission_id TEXT,
      instance_id TEXT,
      timeout_ms INTEGER,
      idle_timeout_ms INTEGER,
      max_output_events INTEGER,
      idempotency_key TEXT,
      driver TEXT,
      session_id TEXT,
      source TEXT,
      priority TEXT,
      task_meta TEXT,
      goal TEXT,
      link TEXT,
      program_id TEXT,
      kind TEXT,
      approved_at INTEGER,
      cancelled_at INTEGER,
      rejected_at INTEGER
    );
    INSERT INTO ${CHARACTER_TASKS_V8_MIGRATION_TABLE}
      (id, character_id, prompt, status, output, created_at, started_at, ended_at, artifacts, plan, pipeline_id, mission_id, instance_id, timeout_ms, idle_timeout_ms, max_output_events, idempotency_key, driver, session_id, source, priority, task_meta, goal, link, program_id, kind, approved_at, cancelled_at, rejected_at)
      SELECT id, character_id, prompt, status, output, created_at, started_at, ended_at, artifacts, plan, pipeline_id, mission_id, instance_id, timeout_ms, idle_timeout_ms, max_output_events, idempotency_key, driver, session_id, source, priority, task_meta, goal, link, program_id, kind, approved_at, cancelled_at, rejected_at
      FROM ${CHARACTER_TASKS_TABLE};
    DROP TABLE ${CHARACTER_TASKS_TABLE};
    ALTER TABLE ${CHARACTER_TASKS_V8_MIGRATION_TABLE} RENAME TO ${CHARACTER_TASKS_TABLE};
    CREATE INDEX IF NOT EXISTS idx_tasks_character
      ON ${CHARACTER_TASKS_TABLE}(character_id, created_at);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_character_tasks_idempotency
      ON ${CHARACTER_TASKS_TABLE}(idempotency_key) WHERE idempotency_key IS NOT NULL;
  `);
}

/**
 * plan 列兑底（task_049，schema v7）：六态表但缺 plan 列（手改库边角）→ ALTER ADD。
 * 与 artifacts 同理：加列不涉及 CHECK，不用重建。
 */
function ensurePlanColumn(db: SqliteDatabaseLike): void {
  const columns = db.prepare(`PRAGMA table_info(${CHARACTER_TASKS_TABLE})`).all() as Array<{
    name?: string;
  }>;
  if (columns.some((column) => column.name === 'plan')) return;
  db.exec(`ALTER TABLE ${CHARACTER_TASKS_TABLE} ADD COLUMN plan TEXT NOT NULL DEFAULT ''`);
}

/**
 * pipeline_id 列兑底（task_051，schema v8）：v7 及更早的六态表没有该列 → ALTER ADD。
 * 加列不涉及 CHECK（与 artifacts / plan 同理，不重建表）。'' = 非流水线任务。
 */
function ensurePipelineIdColumn(db: SqliteDatabaseLike): void {
  const columns = db.prepare(`PRAGMA table_info(${CHARACTER_TASKS_TABLE})`).all() as Array<{
    name?: string;
  }>;
  if (columns.some((column) => column.name === 'pipeline_id')) return;
  db.exec(`ALTER TABLE ${CHARACTER_TASKS_TABLE} ADD COLUMN pipeline_id TEXT NOT NULL DEFAULT ''`);
}

/** session_id 列兑底（steer S1，mission_1796770596115_10）：可空、无 DEFAULT，纯加列无需重建；老行保持 NULL。 */
function ensureSessionIdColumn(db: SqliteDatabaseLike): void {
  const columns = db.prepare(`PRAGMA table_info(${CHARACTER_TASKS_TABLE})`).all() as Array<{
    name?: string;
  }>;
  if (columns.some((column) => column.name === 'session_id')) return;
  db.exec(`ALTER TABLE ${CHARACTER_TASKS_TABLE} ADD COLUMN session_id TEXT`);
}

/**
 * 拉取式任务三列兑底（SAC A1，schema v19）：`source` / `priority` / `task_meta`。
 * 可空、无 DEFAULT，纯加列无需重建；老行保持 NULL（读口按缺省归一：source = push、其余不带键）。
 * 与 StratixDatabase 的 migrateTaskExecutionColumns 同构（两处同步改）。
 */
function ensurePullTaskColumns(db: SqliteDatabaseLike): void {
  const columns = db.prepare(`PRAGMA table_info(${CHARACTER_TASKS_TABLE})`).all() as Array<{
    name?: string;
  }>;
  if (columns.length === 0) return;
  const names = new Set(columns.map((column) => column.name));
  if (!names.has('source')) {
    db.exec(`ALTER TABLE ${CHARACTER_TASKS_TABLE} ADD COLUMN source TEXT`);
  }
  if (!names.has('priority')) {
    db.exec(`ALTER TABLE ${CHARACTER_TASKS_TABLE} ADD COLUMN priority TEXT`);
  }
  if (!names.has('task_meta')) {
    db.exec(`ALTER TABLE ${CHARACTER_TASKS_TABLE} ADD COLUMN task_meta TEXT`);
  }
}

/**
 * goal 爬山循环列兑底（SAC E15，schema v20）：`goal`。
 * 可空、无 DEFAULT，纯加列无需重建（status 的 CHECK 词表一个字不动）；老行保持 NULL。
 * 与 StratixDatabase 的 migrateTaskExecutionColumns 同构（两处同步改）。
 */
function ensureGoalColumn(db: SqliteDatabaseLike): void {
  const columns = db.prepare(`PRAGMA table_info(${CHARACTER_TASKS_TABLE})`).all() as Array<{
    name?: string;
  }>;
  if (columns.length === 0) return;
  if (columns.some((column) => column.name === 'goal')) return;
  db.exec(`ALTER TABLE ${CHARACTER_TASKS_TABLE} ADD COLUMN goal TEXT`);
}

/**
 * link 工作链列兑底（SAC E16，schema v21）：`link`。
 * 可空、无 DEFAULT，纯加列无需重建（status 的 CHECK 词表一个字不动）；老行保持 NULL。
 * 与 StratixDatabase 的 migrateTaskExecutionColumns 同构（两处同步改）。
 */
function ensureLinkColumn(db: SqliteDatabaseLike): void {
  const columns = db.prepare(`PRAGMA table_info(${CHARACTER_TASKS_TABLE})`).all() as Array<{
    name?: string;
  }>;
  if (columns.length === 0) return;
  if (columns.some((column) => column.name === 'link')) return;
  db.exec(`ALTER TABLE ${CHARACTER_TASKS_TABLE} ADD COLUMN link TEXT`);
}

/**
 * program 编组归属列兑底（SAC W4，schema v22）：`program_id`。
 * 可空、无 DEFAULT，纯加列无需重建（status 的 CHECK 词表一个字不动）；老行保持 NULL。
 * 与 StratixDatabase 的 migrateTaskExecutionColumns 同构（两处同步改）。
 */
function ensureProgramIdColumn(db: SqliteDatabaseLike): void {
  const columns = db.prepare(`PRAGMA table_info(${CHARACTER_TASKS_TABLE})`).all() as Array<{
    name?: string;
  }>;
  if (columns.length === 0) return;
  if (columns.some((column) => column.name === 'program_id')) return;
  db.exec(`ALTER TABLE ${CHARACTER_TASKS_TABLE} ADD COLUMN program_id TEXT`);
}

/** mission_id 列兑底（task_076，不增 schema_version）：可空关联键，纯加列无需重建。 */
function ensureMissionIdColumn(db: SqliteDatabaseLike): void {
  const columns = db.prepare(`PRAGMA table_info(${CHARACTER_TASKS_TABLE})`).all() as Array<{
    name?: string;
  }>;
  if (columns.some((column) => column.name === 'mission_id')) return;
  db.exec(`ALTER TABLE ${CHARACTER_TASKS_TABLE} ADD COLUMN mission_id TEXT`);
}

/**
 * 执行护栏三列兑底：可空、无 DEFAULT，纯 ALTER ADD。老行保持 NULL；
 * 两次 CHECK 重建前先补列并随 INSERT SELECT 搬运，避免丢值。
 */
function ensureTaskExecutionColumns(db: SqliteDatabaseLike): void {
  const columns = db.prepare(`PRAGMA table_info(${CHARACTER_TASKS_TABLE})`).all() as Array<{
    name?: string;
  }>;
  if (columns.length === 0) return;
  const names = new Set(columns.map((column) => column.name));
  if (!names.has('timeout_ms')) {
    db.exec(`ALTER TABLE ${CHARACTER_TASKS_TABLE} ADD COLUMN timeout_ms INTEGER`);
  }
  if (!names.has('idle_timeout_ms')) {
    db.exec(`ALTER TABLE ${CHARACTER_TASKS_TABLE} ADD COLUMN idle_timeout_ms INTEGER`);
  }
  if (!names.has('max_output_events')) {
    db.exec(`ALTER TABLE ${CHARACTER_TASKS_TABLE} ADD COLUMN max_output_events INTEGER`);
  }
  if (!names.has('idempotency_key')) {
    db.exec(`ALTER TABLE ${CHARACTER_TASKS_TABLE} ADD COLUMN idempotency_key TEXT`);
  }
  if (!names.has('driver')) {
    db.exec(`ALTER TABLE ${CHARACTER_TASKS_TABLE} ADD COLUMN driver TEXT`);
  }
}

/**
 * 建表 + 索引（幂等，旧库新库都能直接调）：
 * 老库全谱就位 —— 补 instance_id 列（task_198；重建要搬它 ⇒ 必须最先）→ 四态重建五态（047）→ CREATE IF NOT EXISTS（新库直接建六态全列表）→
 * 补 artifacts 列（048，六态重建的前置）→ 五态重建六态（049）→ 补 plan 列（兑底）。
 * 与 StratixDatabase 的 DDL 同构；那边负责 schema_version 迁移记录（v7），这里是 DAO 自立兑底。
 * upsert 语义（core 会按相位推进同一条任务：queued → running → awaiting → 终态）要求
 * id 冲突时全字段覆盖。
 */
export function ensureCharacterTasksTable(db: SqliteDatabaseLike): void {
  // 执行护栏列与 instance_id 一样带数据：CHECK 重建前先补列，临时表 INSERT SELECT 才能搬它们。
  ensureTaskExecutionColumns(db);
  // instance_id 先行（task_198）：两次重建的 INSERT SELECT 都要搬它（列带数据，不能丢）。
  ensureInstanceIdColumn(db, CHARACTER_TASKS_TABLE);
  migrateTaskStatusCheckToFive(db);
  db.exec(`
    ${CHARACTER_TASKS_DDL};
    CREATE INDEX IF NOT EXISTS idx_tasks_character
      ON ${CHARACTER_TASKS_TABLE}(character_id, created_at);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_character_tasks_idempotency
      ON ${CHARACTER_TASKS_TABLE}(idempotency_key) WHERE idempotency_key IS NOT NULL;
  `);
  ensureArtifactsColumn(db);
  migrateTaskStatusCheckToSix(db);
  ensurePlanColumn(db);
  // pipeline_id 兑底（task_051，v8）：六态重建的临时表 DDL 冻结在 v7 形状（不带它），
  // 老库 / 刚重建过的库都在这里补齐 —— 新库（上面的全列 DDL）零成本直过。
  ensurePipelineIdColumn(db);
  ensureMissionIdColumn(db);
  ensureSessionIdColumn(db);
  // 拉取式任务三列兑底（SAC A1）：排在最后 —— 上面的两次 CHECK 重建只搬临时表 DDL 里的列。
  ensurePullTaskColumns(db);
  // goal 爬山循环列兑底（SAC E15）：同样排在重建之后（纯加列，不参与 INSERT SELECT 搬运）。
  ensureGoalColumn(db);
  // link 工作链列兑底（SAC E16）：同 goal —— 纯加列，排在重建之后。
  ensureLinkColumn(db);
  // program 编组归属列兑底（SAC W4）：同 goal / link —— 纯加列，排在重建之后。
  ensureProgramIdColumn(db);
  // task-214 契约增补列（kind / approved_at / cancelled_at / rejected_at）：纯加列，排在重建之后。
  ensureCoreContractColumns(db);
+  // 七态 CHECK 重建（S3 T4，task_1798476695694_22）：排在链尾 —— 全列兜底已完成，重建搬运
+  //   才搬得全（缺列的 INSERT SELECT 会炸）。对六态（镜像老 DDL 建出的表）与本文件七态 DDL 都幂等。
+  migrateTaskStatusCheckToSeven(db);
 }

/**
 * task-214 契约增补列兑底（kind / approved_at / cancelled_at / rejected_at）：纯加列，可空、无 DEFAULT，
 * 老行保持 NULL（读口按缺省归一，不迁历史）—— 与 session_id 同款纪律（不占 schema 版本号）。
 */
function ensureCoreContractColumns(db: SqliteDatabaseLike): void {
  const columns = db.prepare(`PRAGMA table_info(${CHARACTER_TASKS_TABLE})`).all() as Array<{
    name?: string;
  }>;
  if (columns.length === 0) return;
  const names = new Set(columns.map((column) => column.name));
  if (!names.has('kind')) {
    db.exec(`ALTER TABLE ${CHARACTER_TASKS_TABLE} ADD COLUMN kind TEXT`);
  }
  if (!names.has('approved_at')) {
    db.exec(`ALTER TABLE ${CHARACTER_TASKS_TABLE} ADD COLUMN approved_at INTEGER`);
  }
  if (!names.has('cancelled_at')) {
    db.exec(`ALTER TABLE ${CHARACTER_TASKS_TABLE} ADD COLUMN cancelled_at INTEGER`);
  }
  if (!names.has('rejected_at')) {
    db.exec(`ALTER TABLE ${CHARACTER_TASKS_TABLE} ADD COLUMN rejected_at INTEGER`);
  }
}

/**
 * artifacts 列兑底（task_048，schema v6）：老表（v5 及更早建的、没有该列）→ ALTER ADD。
 * 加列不涉及 CHECK 约束（SQLite 的 ALTER ADD COLUMN 足够），不用重建表 —— 与五态迁移
 * 的重建方案不同（那边是被 CHECK 逼的）。PRAGMA 不支持参数绑定，表名是内部常量非外部输入。
 */
function ensureArtifactsColumn(db: SqliteDatabaseLike): void {
  const columns = db.prepare(`PRAGMA table_info(${CHARACTER_TASKS_TABLE})`).all() as Array<{
    name?: string;
  }>;
  if (columns.some((column) => column.name === 'artifacts')) return;
  db.exec(`ALTER TABLE ${CHARACTER_TASKS_TABLE} ADD COLUMN artifacts TEXT NOT NULL DEFAULT ''`);
}

/**
 * upsert 一条任务（按 id 冲突时全字段覆盖 —— core 的相位推进会多次写同一条任务：
 * queued 落一次、running 落一次、终态落一次（终态带全文输出））。
 * pipeline_id 用 CASE 守卫只允许非空值改写（task_051）：相位快照不抹掉 stamp 注入件归属。
 * 执行护栏列 / instance_id 用 COALESCE：缺字段的旧写方不会清掉已经持久化的值。
 * 拉取式任务三列（SAC A1）同款 COALESCE；`character_id` **平时从不改写**（插入后即不可变 ——
 *   N4b 的 id 重写直接改库，事后到的旧快照不得把它改回去），唯一的例外是拉取式认领：
 *   库里还是占位值、来件带了真实承接人 ⇒ 跟着走。CASE 守卫只放行「占位值 → 真实 id」这一个方向。
 */
export function upsertTask(db: SqliteDatabaseLike, record: PersistedTaskRecord): void {
  db.prepare(`
    INSERT INTO ${CHARACTER_TASKS_TABLE}
      (id, character_id, prompt, status, output, created_at, started_at, ended_at, artifacts, plan, pipeline_id, mission_id, instance_id, timeout_ms, idle_timeout_ms, max_output_events, idempotency_key, driver, session_id, source, priority, task_meta, goal, link, program_id, kind, approved_at, cancelled_at, rejected_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      character_id = CASE WHEN ${CHARACTER_TASKS_TABLE}.character_id = '${PULL_TASK_UNASSIGNED_CHARACTER_ID}'
          AND excluded.character_id <> '${PULL_TASK_UNASSIGNED_CHARACTER_ID}'
        THEN excluded.character_id ELSE ${CHARACTER_TASKS_TABLE}.character_id END,
      status = excluded.status,
      output = excluded.output,
      started_at = excluded.started_at,
      ended_at = excluded.ended_at,
      artifacts = excluded.artifacts,
      plan = excluded.plan,
      pipeline_id = CASE WHEN excluded.pipeline_id <> '' THEN excluded.pipeline_id ELSE ${CHARACTER_TASKS_TABLE}.pipeline_id END,
      mission_id = excluded.mission_id,
      instance_id = COALESCE(excluded.instance_id, ${CHARACTER_TASKS_TABLE}.instance_id),
      timeout_ms = COALESCE(excluded.timeout_ms, ${CHARACTER_TASKS_TABLE}.timeout_ms),
      idle_timeout_ms = COALESCE(excluded.idle_timeout_ms, ${CHARACTER_TASKS_TABLE}.idle_timeout_ms),
      max_output_events = COALESCE(excluded.max_output_events, ${CHARACTER_TASKS_TABLE}.max_output_events),
      idempotency_key = COALESCE(excluded.idempotency_key, ${CHARACTER_TASKS_TABLE}.idempotency_key),
      driver = COALESCE(excluded.driver, ${CHARACTER_TASKS_TABLE}.driver),
      session_id = COALESCE(excluded.session_id, ${CHARACTER_TASKS_TABLE}.session_id),
      source = COALESCE(excluded.source, ${CHARACTER_TASKS_TABLE}.source),
      priority = COALESCE(excluded.priority, ${CHARACTER_TASKS_TABLE}.priority),
      task_meta = COALESCE(excluded.task_meta, ${CHARACTER_TASKS_TABLE}.task_meta),
      goal = COALESCE(excluded.goal, ${CHARACTER_TASKS_TABLE}.goal),
      link = COALESCE(excluded.link, ${CHARACTER_TASKS_TABLE}.link),
      program_id = COALESCE(excluded.program_id, ${CHARACTER_TASKS_TABLE}.program_id),
      kind = COALESCE(excluded.kind, ${CHARACTER_TASKS_TABLE}.kind),
      approved_at = COALESCE(excluded.approved_at, ${CHARACTER_TASKS_TABLE}.approved_at),
      cancelled_at = COALESCE(excluded.cancelled_at, ${CHARACTER_TASKS_TABLE}.cancelled_at),
      rejected_at = COALESCE(excluded.rejected_at, ${CHARACTER_TASKS_TABLE}.rejected_at)
  `).run(
    record.id,
    record.characterId,
    record.prompt,
    record.status,
    record.output,
    record.createdAt,
    record.startedAt,
    record.endedAt,
    record.artifacts ?? '',
    record.plan ?? '',
    record.pipelineId ?? '',
    record.missionId ?? null,
    record.instanceId ?? null,
    record.timeoutMs ?? null,
    record.idleTimeoutMs ?? null,
    record.maxOutputEvents ?? null,
    record.idempotencyKey ?? null,
    record.driver ?? null,
    record.sessionId ?? null,
    record.source ?? null,
    record.priority ?? null,
    serializeTaskMeta(record),
    serializeGoal(record),
    serializeLink(record),
    typeof record.programId === 'string' && record.programId.length > 0 ? record.programId : null,
    typeof record.kind === 'string' && record.kind.length > 0 ? record.kind : null,
    record.approvedAt ?? null,
    record.cancelledAt ?? null,
    record.rejectedAt ?? null
  );
  // —— run 回执（@since S4）——
  //   随任务快照**旁挂**落一行（一任务一行，覆盖写；见 TASK_RUN_RECEIPTS_TABLE 注释）。
  //   why 形状不对就跳过而不是抛：任务行已经落成功，回执是**辅助事实** ——
  //   宁可没有回执（读口按缺省），也不要把任务快照的落库判成失败。
  if (record.runReceipt !== undefined) {
    const receipt = normalizeRunReceipt(record.runReceipt);
    if (receipt !== null) upsertTaskRunReceipt(db, receipt);
  }
  // —— 模型事实（@since task_1797910368377_15）——
  //   随任务快照**旁挂**落一行（一任务一行，覆盖写；见 TASK_MODEL_FACTS_TABLE 注释）。
  //   why 形状不对就跳过而不是抛：与 run 回执同一条纪律 —— 任务行已经落成功，
  //   模型事实是**辅助事实**（宁可没有，也不把任务快照的落库判成失败）。
  if (record.modelFact !== undefined) {
    const fact = normalizeModelFact(record.modelFact);
    if (fact !== null) upsertTaskModelFact(db, fact);
  }
}

// ============================================================================
// 模型事实（@since task_1797910368377_15）
// ============================================================================

/**
 * **模型事实表** —— 一行 = 一条任务的**双字段模型读数**（名义 / 实跑 / 切换痕迹）。
 *
 * why 独立表：同 run 回执 —— `character_tasks` 的 DDL 与
 *   `src/stratix-database/StratixDatabase.ts` 同构且两处同步改（加列要连那份镜像一起动，
 *   那是另一条线的写域）；模型事实是**旁挂**事实（一任务一行、可独立回查、可独立投影给面板）。
 * why 一任务一行：一条任务可能有多轮 / 多次切换 ⇒ 按事件落行会**随切换次数无界增长**
 *   （性能红线：数据不许无限长）；按任务落行 ⇒ 行数上界 = 任务数，
 *   切换次数以 `switch_count` 计数（只增不减），最后一次触发源记 `last_source`。
 *
 * 建表口径：IF NOT EXISTS + **懒建**（第一次写模型事实时才建）——
 *   不进 `ensureCharacterTasksTable` 的开机路径 ⇒ 不用模型事实的库**表结构逐字不变**。
 */
export const TASK_MODEL_FACTS_TABLE = 'task_model_facts';

/** 模型事实的形状校验（写侧闸）：形状不对 ⇒ 不落（宁可没有，不要半条事实）。 */
function normalizeModelFact(value: unknown): ModelFact | null {
  if (value === null || typeof value !== 'object') return null;
  const raw = value as Partial<ModelFact>;
  if (typeof raw.taskId !== 'string' || raw.taskId.length === 0) return null;
  const nominalModel =
    typeof raw.nominalModel === 'string' && raw.nominalModel.length > 0 ? raw.nominalModel : null;
  const actualModel =
    typeof raw.actualModel === 'string' && raw.actualModel.length > 0 ? raw.actualModel : null;
  const lastSource =
    typeof raw.lastSource === 'string' && raw.lastSource.length > 0
      ? (raw.lastSource as ModelSwitchSource)
      : null;
  const switchCount =
    typeof raw.switchCount === 'number' && Number.isFinite(raw.switchCount) && raw.switchCount > 0
      ? Math.floor(raw.switchCount)
      : 0;
  const updatedAt = typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0;
  return {
    taskId: raw.taskId,
    nominalModel,
    actualModel,
    switched: raw.switched === true,
    switchCount,
    lastSource,
    ...(typeof raw.lastDetail === 'string' && raw.lastDetail.length > 0
      ? { lastDetail: raw.lastDetail }
      : {}),
    updatedAt,
  };
}

/** 建模型事实表（IF NOT EXISTS：幂等；懒建 ⇒ 只有真写过模型事实的库才有这张表）。 */
export function ensureTaskModelFactsTable(db: SqliteDatabaseLike): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ${TASK_MODEL_FACTS_TABLE} (
      task_id TEXT PRIMARY KEY,
      nominal_model TEXT,
      actual_model TEXT,
      switched INTEGER NOT NULL DEFAULT 0,
      switch_count INTEGER NOT NULL DEFAULT 0,
      last_source TEXT,
      last_detail TEXT,
      updated_at INTEGER NOT NULL
    )`);
}

/**
 * 落一条模型事实（一任务一行 ⇒ 覆盖写）。
 *
 * why 覆盖写：模型事实是**当前读数**（不是流水）—— 服务侧已经把事件并进事实了
 *   （`mergeModelFact`），落库这份就只是「当前读数」的持久化。
 */
export function upsertTaskModelFact(db: SqliteDatabaseLike, fact: ModelFact): void {
  const normalized = normalizeModelFact(fact);
  if (normalized === null) throw new Error('模型事实形状非法');
  ensureTaskModelFactsTable(db);
  db.prepare(`
    INSERT INTO ${TASK_MODEL_FACTS_TABLE}
      (task_id, nominal_model, actual_model, switched, switch_count, last_source, last_detail, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(task_id) DO UPDATE SET
      nominal_model = excluded.nominal_model,
      actual_model = excluded.actual_model,
      switched = excluded.switched,
      switch_count = excluded.switch_count,
      last_source = excluded.last_source,
      last_detail = excluded.last_detail,
      updated_at = excluded.updated_at
  `).run(
    normalized.taskId,
    normalized.nominalModel,
    normalized.actualModel,
    normalized.switched ? 1 : 0,
    normalized.switchCount,
    normalized.lastSource,
    normalized.lastDetail ?? null,
    normalized.updatedAt,
  );
}

/** 模型事实行 → 事实（读口宽容：坏行按缺省字段归一，不抛）。 */
function toModelFactRow(row: unknown): ModelFact | null {
  if (row === null || typeof row !== 'object') return null;
  const raw = row as Record<string, unknown>;
  if (typeof raw.task_id !== 'string' || raw.task_id.length === 0) return null;
  return {
    taskId: raw.task_id,
    nominalModel: typeof raw.nominal_model === 'string' && raw.nominal_model.length > 0 ? raw.nominal_model : null,
    actualModel: typeof raw.actual_model === 'string' && raw.actual_model.length > 0 ? raw.actual_model : null,
    switched: raw.switched === 1 || raw.switched === true,
    switchCount: typeof raw.switch_count === 'number' ? raw.switch_count : 0,
    lastSource:
      typeof raw.last_source === 'string' && raw.last_source.length > 0
        ? (raw.last_source as ModelSwitchSource)
        : null,
    ...(typeof raw.last_detail === 'string' && raw.last_detail.length > 0
      ? { lastDetail: raw.last_detail }
      : {}),
    updatedAt: typeof raw.updated_at === 'number' ? raw.updated_at : 0,
  };
}

/**
 * 按任务 id 读模型事实（读口宽容：表还没建 / 读失败 ⇒ null，不抛）。
 *
 * why 不抛：模型事实是**旁挂**事实 —— 读不到不该把调用方的回路打断
 *   （与本文件其余读口「坏数据按缺省」同一条纪律）。
 */
export function loadModelFactByTaskId(db: SqliteDatabaseLike, taskId: string): ModelFact | null {
  try {
    const row = db.prepare(`SELECT * FROM ${TASK_MODEL_FACTS_TABLE} WHERE task_id = ?`).get(taskId);
    return toModelFactRow(row);
  } catch {
    return null;
  }
}

/**
 * 读一批模型事实（面板读数投影的原料）—— **有界**（`limit` 封顶 + 默认值）。
 *
 * why 要上限：面板可能要看「最近 N 条任务」—— 不封顶就变成全表扫（性能红线）。
 * 排序：最近更新的在前（`updated_at` 降序）—— 面板关心的是「刚发生的那批」。
 */
export function loadModelFacts(db: SqliteDatabaseLike, limit = 50): ModelFact[] {
  const bounded = Math.max(1, Math.min(500, Math.floor(limit)));
  try {
    const rows = db
      .prepare(`SELECT * FROM ${TASK_MODEL_FACTS_TABLE} ORDER BY updated_at DESC LIMIT ?`)
      .all(bounded);
    return rows
      .map((row) => toModelFactRow(row))
      .filter((fact): fact is ModelFact => fact !== null);
  } catch {
    return [];
  }
}

// ============================================================================
// run 回执（@since task_1797896411455_20 · Agent 兼容 S4）
// ============================================================================

/**
 * **run 回执表**（Agent 兼容 S4）—— 一行 = 一条任务**当前这一轮**的 run 受理事实。
 *
 * why 独立表而不给 `character_tasks` 加列：那张表的 DDL 与
 *   `src/stratix-database/StratixDatabase.ts` **同构且两处同步改**（加列要连那份镜像一起动，
 *   那是另一条线的写域）；run 回执是**旁挂**事实（一任务一行、可独立回查），塞进任务行
 *   会把「任务快照」与「run 受理记录」两种语义搅在一行。
 * why 一任务一行（不是一行一个 run）：一条任务可能有多轮（首发 / 续段 / steer / 拉取回合），
 *   一轮一个 run ⇒ 按 run 落行会**随轮次无界增长**（性能红线：数据不许无限长）。
 *   按任务落行 ⇒ 行数上界 = 任务数；每轮覆盖同一行（run_id / state / seq 跨度刷新）。
 *
 * 建表口径：IF NOT EXISTS + **懒建**（第一次写回执时才建）——
 *   不进 `ensureCharacterTasksTable` 的开机路径 ⇒ 不带 run 上下文的库**表结构逐字不变**
 *   （零回退：不启用 run 上下文的老库连多一张表都没有）。
 */
export const TASK_RUN_RECEIPTS_TABLE = 'task_run_receipts';

/**
 * run 回执的终态词表（@since S4）——
 *   `accepted` = **已受理**（进程已拉起、本轮在跑，**≠ 完成**）；
 *   `done` = **已完成**（本轮成功收尾）；`error` = 出错收尾。
 * why 这三个值：与传输层事件词表逐字同源（`accepted` / `done` / `error`）——
 *   受理 ≠ 完成是 AGENT-COMPAT §7.3 的硬口径，回执面不许另造近义词。
 */
export const TASK_RUN_STATES = ['accepted', 'done', 'error'] as const;

/** run 回执的终态（见 {@link TASK_RUN_STATES}）。 */
export type TaskRunState = (typeof TASK_RUN_STATES)[number];

/** run 回执表的一行（= 一条任务当前这一轮的受理事实）。 */
export interface PersistedTaskRunReceipt {
  /** 任务 id（行键）。 */
  readonly taskId: string;
  /** 本轮（最近一次派发）的 runId —— 传输层事件上的 runId 就是它。 */
  readonly runId: string;
  /**
   * 该任务**首次**派发的 runId（幂等重放口径：AGENT-COMPAT §7.6「同一 idempotencyKey
   *   重放返回首次 task/run」⇒ 回查要能指回**原 run**，不是最新那次）。
   */
  readonly firstRunId: string;
  /** 幂等派单键（回查索引列）；缺省 = 这条任务没有幂等键。 */
  readonly idempotencyKey?: string;
  /** agent 种类（受理时的 adapter 种类）。 */
  readonly kind: string;
  /** 终态：accepted = 已受理（≠ 完成）/ done = 已完成 / error = 出错收尾。 */
  readonly state: TaskRunState;
  /** 该 run 观测到的最大 seq（流内从 1 连续递增 —— 传输层保证）。 */
  readonly seqMax: number;
  /** 该 run 观测到的事件条数。 */
  readonly eventCount: number;
  /** 受理时刻（accepted 回执的 startedAt）。 */
  readonly acceptedAt?: number;
  /** 收尾时刻（done / error 被观测到的时刻）。 */
  readonly settledAt?: number;
  /** 回执更新时间（落库时刻）。 */
  readonly updatedAt: number;
}

/** run 回执的形状校验（写侧闸）：形状不对 ⇒ 不落（宁可没有回执，不要半条回执）。 */
function normalizeRunReceipt(value: unknown): PersistedTaskRunReceipt | null {
  if (value === null || typeof value !== 'object') return null;
  const raw = value as Partial<PersistedTaskRunReceipt>;
  if (typeof raw.taskId !== 'string' || raw.taskId.length === 0) return null;
  if (typeof raw.runId !== 'string' || raw.runId.length === 0) return null;
  if (typeof raw.firstRunId !== 'string' || raw.firstRunId.length === 0) return null;
  if (typeof raw.state !== 'string' || !(TASK_RUN_STATES as readonly string[]).includes(raw.state)) return null;
  const state = raw.state as TaskRunState;
  const seqMax = typeof raw.seqMax === 'number' && Number.isFinite(raw.seqMax) ? raw.seqMax : 0;
  const eventCount =
    typeof raw.eventCount === 'number' && Number.isFinite(raw.eventCount) ? raw.eventCount : 0;
  const updatedAt = typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0;
  return {
    taskId: raw.taskId,
    runId: raw.runId,
    firstRunId: raw.firstRunId,
    ...(typeof raw.idempotencyKey === 'string' && raw.idempotencyKey.length > 0
      ? { idempotencyKey: raw.idempotencyKey }
      : {}),
    kind: typeof raw.kind === 'string' ? raw.kind : '',
    state,
    seqMax,
    eventCount,
    ...(typeof raw.acceptedAt === 'number' && Number.isFinite(raw.acceptedAt)
      ? { acceptedAt: raw.acceptedAt }
      : {}),
    ...(typeof raw.settledAt === 'number' && Number.isFinite(raw.settledAt)
      ? { settledAt: raw.settledAt }
      : {}),
    updatedAt,
  };
}

/** 建回执表 + 回查索引（IF NOT EXISTS：幂等；懒建 ⇒ 只有真跑过 run 的库才有这张表）。 */
export function ensureTaskRunReceiptsTable(db: SqliteDatabaseLike): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ${TASK_RUN_RECEIPTS_TABLE} (
      task_id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      first_run_id TEXT NOT NULL,
      idempotency_key TEXT,
      kind TEXT NOT NULL DEFAULT '',
      state TEXT NOT NULL CHECK (state IN ('accepted', 'done', 'error')),
      seq_max INTEGER NOT NULL DEFAULT 0,
      event_count INTEGER NOT NULL DEFAULT 0,
      accepted_at INTEGER,
      settled_at INTEGER,
      updated_at INTEGER NOT NULL
    )`);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_${TASK_RUN_RECEIPTS_TABLE}_idempotency
    ON ${TASK_RUN_RECEIPTS_TABLE} (idempotency_key)`);
}

/**
 * 落一条 run 回执（一任务一行 ⇒ 覆盖写）。
 *
 * why 覆盖写而不是追加：同一任务多轮共用一行（见本节表注释的「一任务一行」口径）。
 * why `first_run_id` 用 COALESCE 口径外的直写：它**只增不改**（首次派发那一轮定下的），
 *   写方带的就是首次值 ⇒ 直写即可（写方缺这个键时保留旧值）。
 */
export function upsertTaskRunReceipt(db: SqliteDatabaseLike, receipt: PersistedTaskRunReceipt): void {
  const normalized = normalizeRunReceipt(receipt);
  if (normalized === null) throw new Error('run 回执形状非法');
  ensureTaskRunReceiptsTable(db);
  db.prepare(`
    INSERT INTO ${TASK_RUN_RECEIPTS_TABLE}
      (task_id, run_id, first_run_id, idempotency_key, kind, state, seq_max, event_count, accepted_at, settled_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(task_id) DO UPDATE SET
      run_id = excluded.run_id,
      first_run_id = CASE WHEN excluded.first_run_id <> '' THEN excluded.first_run_id
        ELSE ${TASK_RUN_RECEIPTS_TABLE}.first_run_id END,
      idempotency_key = COALESCE(excluded.idempotency_key, ${TASK_RUN_RECEIPTS_TABLE}.idempotency_key),
      kind = excluded.kind,
      state = excluded.state,
      seq_max = excluded.seq_max,
      event_count = excluded.event_count,
      accepted_at = COALESCE(excluded.accepted_at, ${TASK_RUN_RECEIPTS_TABLE}.accepted_at),
      settled_at = excluded.settled_at,
      updated_at = excluded.updated_at
  `).run(
    normalized.taskId,
    normalized.runId,
    normalized.firstRunId,
    normalized.idempotencyKey ?? null,
    normalized.kind,
    normalized.state,
    normalized.seqMax,
    normalized.eventCount,
    normalized.acceptedAt ?? null,
    normalized.settledAt ?? null,
    normalized.updatedAt,
  );
}

/** 回执行 → 记录（读口宽容：坏行按缺省字段归一，不抛）。 */
function toRunReceiptRow(row: unknown): PersistedTaskRunReceipt | null {
  if (row === null || typeof row !== 'object') return null;
  const raw = row as Record<string, unknown>;
  if (typeof raw.task_id !== 'string' || typeof raw.run_id !== 'string') return null;
  const state = typeof raw.state === 'string' && (TASK_RUN_STATES as readonly string[]).includes(raw.state)
    ? (raw.state as TaskRunState)
    : 'accepted';
  return {
    taskId: raw.task_id,
    runId: raw.run_id,
    firstRunId: typeof raw.first_run_id === 'string' ? raw.first_run_id : raw.run_id,
    ...(typeof raw.idempotency_key === 'string' && raw.idempotency_key.length > 0
      ? { idempotencyKey: raw.idempotency_key }
      : {}),
    kind: typeof raw.kind === 'string' ? raw.kind : '',
    state,
    seqMax: typeof raw.seq_max === 'number' ? raw.seq_max : 0,
    eventCount: typeof raw.event_count === 'number' ? raw.event_count : 0,
    ...(typeof raw.accepted_at === 'number' ? { acceptedAt: raw.accepted_at } : {}),
    ...(typeof raw.settled_at === 'number' ? { settledAt: raw.settled_at } : {}),
    updatedAt: typeof raw.updated_at === 'number' ? raw.updated_at : 0,
  };
}

/**
 * 按任务 id 读 run 回执（读口宽容：表还没建 / 读失败 ⇒ null，不抛）。
 *
 * why 不抛：回执是**旁挂**事实 —— 读不到回执不该把调用方的回路打断
 *   （与本文件其余读口「坏数据按缺省」同一条纪律）。
 */
export function loadRunReceiptByTaskId(
  db: SqliteDatabaseLike,
  taskId: string,
): PersistedTaskRunReceipt | null {
  try {
    const row = db
      .prepare(`SELECT * FROM ${TASK_RUN_RECEIPTS_TABLE} WHERE task_id = ?`)
      .get(taskId);
    return toRunReceiptRow(row);
  } catch {
    return null;
  }
}

/**
 * 按**幂等派单键**读 run 回执（AGENT-COMPAT §7.6「受理结果未知时查原 run」的可执行落点）。
 *
 * 口径：命中**该幂等键下最早落的那条**（原 run）—— 重放按「首次 task/run」返回，
 *   回查也要能指回同一个 run，不是最新那次。
 */
export function loadRunReceiptByIdempotencyKey(
  db: SqliteDatabaseLike,
  idempotencyKey: string,
): PersistedTaskRunReceipt | null {
  try {
    const row = db
      .prepare(
        `SELECT * FROM ${TASK_RUN_RECEIPTS_TABLE} WHERE idempotency_key = ? ORDER BY rowid ASC LIMIT 1`,
      )
      .get(idempotencyKey);
    return toRunReceiptRow(row);
  } catch {
    return null;
  }
}

/** `task_meta` 列的键集（SAC A1）：记录上的结构化字段 ↔ 一段可空 JSON。 */
const TASK_META_KEYS = [
  'workspace',
  'spec',
  'labels',
  'family',
  'difficulty',
  'needs',
  'risk',
  'poolHint',
  'claim',
  'pipeline',
  'resubmissionCount',
  'dependsOn',
  'hold',
] as const;

type TaskMetaRecord = Pick<PersistedTaskRecord, (typeof TASK_META_KEYS)[number]>;

/**
 * 记录 → `task_meta` JSON（SAC A1）：只带**有值**的键；一个都没有 ⇒ NULL（旧的派单式行保持 NULL，
 * 与字段落地前的历史行逐列相同）。纯序列化 —— 不判业务（何时期写入归 task-service）。
 */
function serializeTaskMeta(record: PersistedTaskRecord): string | null {
  let meta: Record<string, unknown> | null = null;
  for (const key of TASK_META_KEYS) {
    const value = record[key];
    if (value === undefined || value === null) continue;
    meta ??= {};
    meta[key] = value;
  }
  return meta === null ? null : JSON.stringify(meta);
}

/** `task_meta` 里的对象键 / 数组键 / 有限词表键（读口按形状粗筛，坏形状的键丢弃而不是抛）。 */
const TASK_META_OBJECT_KEYS = ['workspace', 'spec', 'labels', 'claim', 'pipeline', 'hold'] as const;
const TASK_META_ARRAY_KEYS = ['needs', 'poolHint', 'dependsOn'] as const;
const TASK_META_NUMBER_KEYS = ['resubmissionCount'] as const;
const TASK_META_ENUM_KEYS = { family: TASK_FAMILIES, difficulty: TASK_DIFFICULTIES, risk: TASK_RISKS } as const;

/**
 * `task_meta` JSON → 记录上的结构化字段（SAC A1）。**读口不抛**：NULL / 坏 JSON / 非对象 ⇒ 空对象；
 * 只认键集里的键，值按形状粗筛（对象键要非数组对象、数组键要字符串数组、词表键要在词表内）——
 * 老行与被手改过的行读出来至多是「少几个键」，绝不把脏形状泄给消费方。
 */
function parseTaskMeta(raw: unknown): TaskMetaRecord {
  const meta: TaskMetaRecord = {};
  if (typeof raw !== 'string' || raw.length === 0) return meta;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return meta;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return meta;
  const source = parsed as Record<string, unknown>;
  for (const key of TASK_META_OBJECT_KEYS) {
    const value = source[key];
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      (meta as Record<string, unknown>)[key] = value;
    }
  }
  for (const key of TASK_META_ARRAY_KEYS) {
    const value = source[key];
    if (Array.isArray(value) && value.every((item) => typeof item === 'string')) {
      (meta as Record<string, unknown>)[key] = value;
    }
  }
  for (const key of TASK_META_NUMBER_KEYS) {
    const value = source[key];
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
      (meta as Record<string, unknown>)[key] = value;
    }
  }
  for (const key of Object.keys(TASK_META_ENUM_KEYS) as Array<keyof typeof TASK_META_ENUM_KEYS>) {
    const value = source[key];
    if (typeof value === 'string' && (TASK_META_ENUM_KEYS[key] as readonly string[]).includes(value)) {
      (meta as Record<string, unknown>)[key] = value;
    }
  }
  return meta;
}

/**
 * 记录 → `goal` 列 JSON（SAC E15）：整份 TaskGoal 一段 JSON；没带 goal ⇒ NULL（没有 goal 的任务
 * 保持 NULL，与字段落地前的历史行逐列相同）。纯序列化 —— 何时写入归 task-service / goal-service。
 */
function serializeGoal(record: PersistedTaskRecord): string | null {
  return record.goal === undefined || record.goal === null ? null : JSON.stringify(record.goal);
}

/**
 * `goal` 列 JSON → 记录上的 goal（SAC E15）。**读口不抛**：NULL / 坏 JSON / 形状不对 ⇒ 不带键
 * （「没有 goal」），绝不把半截状态泄给消费方：
 *   - text / version / phase / maxRounds / round / bestScore 六个字段全部在场且类型合规才收，
 *     其中 phase 必须在 GOAL_PHASES 词表内、maxRounds/round/version 必须整数；
 *   - bestScore 允许 null（还没有任何一轮打分）或有限数；
 *   - trailFile 可选，只收非空字符串；未知键丢弃。
 */
function parseGoal(raw: unknown): { goal?: TaskGoal } {
  if (typeof raw !== 'string' || raw.length === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
  const source = parsed as Record<string, unknown>;
  if (typeof source.text !== 'string' || source.text.length === 0) return {};
  if (typeof source.version !== 'number' || !Number.isInteger(source.version) || source.version < 1) return {};
  if (!isGoalPhase(source.phase)) return {};
  if (typeof source.maxRounds !== 'number' || !Number.isInteger(source.maxRounds) || source.maxRounds < 1) return {};
  if (typeof source.round !== 'number' || !Number.isInteger(source.round) || source.round < 0) return {};
  if (source.bestScore !== null && (typeof source.bestScore !== 'number' || !Number.isFinite(source.bestScore))) return {};
  if (source.trailFile !== undefined && typeof source.trailFile !== 'string') return {};
  const goal: TaskGoal = {
    text: source.text,
    version: source.version,
    phase: source.phase as GoalPhase,
    maxRounds: source.maxRounds,
    round: source.round,
    bestScore: source.bestScore as number | null,
    ...(typeof source.trailFile === 'string' && source.trailFile.length > 0 ? { trailFile: source.trailFile } : {}),
  };
  return { goal };
}

/**
 * 记录 → `link` 列 JSON（SAC E16）：整份 TaskLinkRecord 一段 JSON；没带 link ⇒ NULL
 * （没有链的任务保持 NULL，与字段落地前的历史行逐列相同）。纯序列化 —— 链的推进与
 * 关闭的时机归结算位（wake adapter / 组合根），这里只搬数据。
 */
function serializeLink(record: PersistedTaskRecord): string | null {
  return record.link === undefined || record.link === null ? null : JSON.stringify(record.link);
}

/**
 * `link` 列 JSON → 记录上的 link（SAC E16）。**读口不抛**：NULL / 坏 JSON / 形状不对 ⇒ 不带键
 * （「没有链」），绝不把半截状态泄给衔接判定（判定拿到半截链会误判 reapproach）：
 *   - linkId / taskId / approachFingerprint 三个标识字段非空字符串才收；
 *   - state 必须在 LINK_STATES 词表内；rounds / createdAt 必须有限（rounds 非负整数）；
 *   - scoreHistory 必须是有限数数组（可以是空的 —— 链刚开、还没轮次打分）；
 *   - sessionId / closedAt 可选，只收非空字符串 / 有限数；未知键丢弃。
 */
function parseLink(raw: unknown): { link?: TaskLinkRecord } {
  if (typeof raw !== 'string' || raw.length === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
  const source = parsed as Record<string, unknown>;
  if (typeof source.linkId !== 'string' || source.linkId.length === 0) return {};
  if (typeof source.taskId !== 'string' || source.taskId.length === 0) return {};
  if (typeof source.approachFingerprint !== 'string' || source.approachFingerprint.length === 0) return {};
  if (!isLinkState(source.state)) return {};
  if (typeof source.rounds !== 'number' || !Number.isInteger(source.rounds) || source.rounds < 0) return {};
  if (typeof source.createdAt !== 'number' || !Number.isFinite(source.createdAt)) return {};
  if (!Array.isArray(source.scoreHistory) || !source.scoreHistory.every((value) => typeof value === 'number' && Number.isFinite(value))) return {};
  const link: TaskLinkRecord = {
    linkId: source.linkId,
    taskId: source.taskId,
    approachFingerprint: source.approachFingerprint,
    state: source.state as LinkState,
    rounds: source.rounds,
    createdAt: source.createdAt,
    scoreHistory: source.scoreHistory as number[],
    ...(typeof source.sessionId === 'string' && source.sessionId.length > 0 ? { sessionId: source.sessionId } : {}),
    ...(typeof source.closedAt === 'number' && Number.isFinite(source.closedAt) ? { closedAt: source.closedAt } : {}),
  };
  return { link };
}

/** 按稳定任务 id 读取单个快照，供 Atlas 串行编排跨副本推进；不装载任何项目上下文。 */
export function loadTaskById(
  db: SqliteDatabaseLike,
  taskId: string,
): PersistedTaskRecord | null {
  const row = db
    .prepare(
      `SELECT id, character_id, prompt, status, output, created_at, started_at, ended_at, artifacts, plan, pipeline_id, mission_id, instance_id, timeout_ms, idle_timeout_ms, max_output_events, idempotency_key, driver, session_id, source, priority, task_meta, goal, link, program_id, kind, approved_at, cancelled_at, rejected_at
       FROM ${CHARACTER_TASKS_TABLE}
       WHERE id = ?
       LIMIT 1`
    )
    .get(taskId) as Record<string, unknown> | undefined;
  return row ? toPersistedTaskRecord(row) : null;
}

/** 按调用方幂等键反查首次任务；键不存在返回 null。 */
export function loadTaskByIdempotencyKey(
  db: SqliteDatabaseLike,
  idempotencyKey: string,
): PersistedTaskRecord | null {
  const row = db
    .prepare(
      `SELECT id, character_id, prompt, status, output, created_at, started_at, ended_at, artifacts, plan, pipeline_id, mission_id, instance_id, timeout_ms, idle_timeout_ms, max_output_events, idempotency_key, driver, session_id, source, priority, task_meta, goal, link, program_id, kind, approved_at, cancelled_at, rejected_at
       FROM ${CHARACTER_TASKS_TABLE}
       WHERE idempotency_key = ?
       LIMIT 1`
    )
    .get(idempotencyKey) as Record<string, unknown> | undefined;
  return row ? toPersistedTaskRecord(row) : null;
}

export type TaskResultView = 'active' | 'done' | 'failed';

/** 批量读口的稳定 keyset 游标（最近活动优先；同毫秒用 id 打破平局）。 */
export interface TaskPageCursor {
  readonly activityAt: number;
  readonly id: string;
}

export interface TaskPageFilter {
  readonly view: TaskResultView;
  readonly instanceId?: string;
  readonly driver?: string;
  readonly cursor?: TaskPageCursor;
  readonly limit?: number;
}

export interface TaskPage {
  readonly tasks: readonly PersistedTaskRecord[];
  readonly nextCursor: TaskPageCursor | null;
}

/**
 * Agent 批量任务读口：状态/副本过滤 + keyset 翻页，避免 offset 在新任务插入时重复或漏行。
 * failed 视图含 cancelled（两者都是异常终态）；blocked 是未建单的编排段，不伪造 task 行。
 */
export function listTaskPage(db: SqliteDatabaseLike, filter: TaskPageFilter): TaskPage {
  const limit = Math.max(1, Math.min(filter.limit ?? 20, 100));
  const statuses = filter.view === 'active'
    ? "('queued', 'running', 'awaiting_approval')"
    : filter.view === 'done' ? "('completed')" : "('failed', 'cancelled')";
  const scope = instanceScopeCondition(filter.instanceId);
  const conditions = [`status IN ${statuses}`];
  const params: unknown[] = [];
  if (scope.sql) {
    conditions.push(scope.sql);
    params.push(...scope.params);
  }
  if (filter.driver !== undefined) {
    conditions.push('driver = ?');
    params.push(filter.driver);
  }
  const activity = 'COALESCE(ended_at, started_at, created_at)';
  if (filter.cursor) {
    conditions.push(`(${activity} < ? OR (${activity} = ? AND id < ?))`);
    params.push(filter.cursor.activityAt, filter.cursor.activityAt, filter.cursor.id);
  }
  const rows = db.prepare(
    `SELECT id, character_id, prompt, status, output, created_at, started_at, ended_at, artifacts, plan, pipeline_id, mission_id, instance_id, timeout_ms, idle_timeout_ms, max_output_events, idempotency_key, driver, session_id, source, priority, task_meta, goal, link, program_id, kind, approved_at, cancelled_at, rejected_at,
            ${activity} AS activity_at
     FROM ${CHARACTER_TASKS_TABLE}
     WHERE ${conditions.join(' AND ')}
     ORDER BY ${activity} DESC, id DESC
     LIMIT ?`
  ).all(...params, limit + 1) as Array<Record<string, unknown>>;
  const pageRows = rows.slice(0, limit);
  const last = pageRows[pageRows.length - 1];
  return {
    tasks: pageRows.map(toPersistedTaskRecord),
    nextCursor: rows.length > limit && last
      ? { activityAt: Number(last.activity_at), id: String(last.id) }
      : null,
  };
}

// ============================================================================
// 跨副本聚合（@since task_1797322410195_8 · mission_1797235013353_49）
// 「N 实例统一调度面」的数据面：按项目实例分组数任务（一条 SQL，不把整库搬进内存）。
// ============================================================================

/** 一个项目实例上的任务三档计数。 */
export interface TaskInstanceCounts {
  /** 项目实例 id（COALESCE 归一后的：旧行 instance_id IS NULL ⇒ 默认沙盒）。 */
  readonly instanceId: string;
  /** 在办（running / awaiting_approval）—— 此刻正占着资源的那批。 */
  readonly inFlight: number;
  /** 就绪（queued）—— 排着队等被领的那批。 */
  readonly ready: number;
  /** 终态（completed / failed / cancelled）—— 历史沉淀。 */
  readonly terminal: number;
}

/**
 * 按项目实例分组的任务计数（一条 GROUP BY，不把整库任务读进内存再数）。
 *
 * why 不在内存里数：任务库是**无界增长**的（每条派单一行，历史全留）——
 *   读进内存再 filter = 把整库搬进进程（perf 红线），且副本一多就成倍放大。
 *
 * 副本口径：COALESCE(instance_id, 'wsp_sandbox') —— 与 instance-scope.ts 同一把尺子
 *   （旧行归默认沙盒，老数据照常看得见，不会「切副本后集体消失」）。
 *
 * 三档口径与既有读口一致：active 视图 = queued / running / awaiting_approval；
 *   done = completed；failed = failed + cancelled（见 listTaskPage 的 statuses）。
 *
 * why GROUP BY 1（按输出列序号分组）而不是 GROUP BY instance_id：按**原列**分组会把
 *   「instance_id IS NULL 的旧行」与「instance_id = 'wsp_sandbox' 的新行」分成两组，
 *   两组 SELECT 出来又都叫 wsp_sandbox ⇒ 计数被拆成两半（取第一条就少算）。
 *   按 COALESCE 后的输出列分组才是同一本副本的一行。
 */
export function countTasksByInstance(
  db: SqliteDatabaseLike,
  driver?: string
): readonly TaskInstanceCounts[] {
  const rows = db
    .prepare(
      `SELECT COALESCE(instance_id, ?) AS instance_id,
              SUM(CASE WHEN status IN ('running', 'awaiting_approval') THEN 1 ELSE 0 END) AS in_flight,
              SUM(CASE WHEN status = 'queued' THEN 1 ELSE 0 END) AS ready,
              SUM(CASE WHEN status IN ('completed', 'failed', 'cancelled') THEN 1 ELSE 0 END) AS terminal
       FROM ${CHARACTER_TASKS_TABLE}
       ${driver === undefined ? '' : 'WHERE driver = ?'}
       GROUP BY 1`
    )
    .all(...(driver === undefined ? [DEFAULT_INSTANCE_ID] : [DEFAULT_INSTANCE_ID, driver])) as Array<
    Record<string, unknown>
  >;
  return rows
    .map((row) => ({
      instanceId: String(row.instance_id ?? DEFAULT_INSTANCE_ID),
      inFlight: Number(row.in_flight ?? 0),
      ready: Number(row.ready ?? 0),
      terminal: Number(row.terminal ?? 0),
    }))
    .sort((left, right) => (left.instanceId < right.instanceId ? -1 : left.instanceId > right.instanceId ? 1 : 0));
}

/**
 * 跨副本的**在办**任务（running / awaiting_approval）—— 池错峰判据的数据源
 * （@since task_1797322410195_8 · mission_1797235013353_49）。
 *
 * why 单独一个读口：错峰判据要的是「**每个池**此刻被几本副本占着」，
 *   而 listTaskPage 是「一页信封」（单副本 / 翻页）—— 形状与用法都不同。
 *
 * why 有上限：在办集合理论上无界（部署里同时在跑多少条取决于配置），
 *   读口必须封顶（perf：读出来的量必须有界）。超出部分不报错 —— 判据按「看到的算」
 *   走（宁可少算也不误杀），且这条读口只喂**先拒**判据，不参与落库。
 */
export function listInFlightTasksAcrossInstances(
  db: SqliteDatabaseLike,
  limit: number
): readonly PersistedTaskRecord[] {
  const bounded = Math.max(1, Math.min(limit, 500));
  const rows = db
    .prepare(
      `SELECT id, character_id, prompt, status, output, created_at, started_at, ended_at, artifacts, plan, pipeline_id, mission_id, instance_id, timeout_ms, idle_timeout_ms, max_output_events, idempotency_key, driver, session_id, source, priority, task_meta, goal, link, program_id, kind, approved_at, cancelled_at, rejected_at
       FROM ${CHARACTER_TASKS_TABLE}
       WHERE status IN ('running', 'awaiting_approval')
       ORDER BY COALESCE(ended_at, started_at, created_at) DESC, id DESC
       LIMIT ?`
    )
    .all(bounded) as Array<Record<string, unknown>>;
  return rows.map(toPersistedTaskRecord);
}

/**
 * 聚合视图要的那几条任务（**在办 + 就绪**，跨副本，按最近活动倒序）。
 *
 * why 只取在办 / 就绪：终态那批在聚合视图里只报计数（明细走 stratix_task_list 的
 *   done / failed 视图 + instance 过滤）—— 聚合视图是「现在谁在忙、谁在等」的调度面，
 *   不是历史流水（带全量历史会把回执撑爆，也拖慢每次调用）。
 *
 * why 有上限：调用方给的 limit 是**总量**上限（不是每副本）—— 副本数会变，
 *   总量封顶才能保证回执体积有界（perf：广播/回执体积必须有界）。
 */
export function listActiveTasksAcrossInstances(
  db: SqliteDatabaseLike,
  limit: number,
  driver?: string
): readonly PersistedTaskRecord[] {
  const bounded = Math.max(1, Math.min(limit, 500));
  const activity = 'COALESCE(ended_at, started_at, created_at)';
  const conditions = ["status IN ('queued', 'running', 'awaiting_approval')"];
  const params: unknown[] = [];
  if (driver !== undefined) {
    conditions.push('driver = ?');
    params.push(driver);
  }
  const rows = db
    .prepare(
      `SELECT id, character_id, prompt, status, output, created_at, started_at, ended_at, artifacts, plan, pipeline_id, mission_id, instance_id, timeout_ms, idle_timeout_ms, max_output_events, idempotency_key, driver, session_id, source, priority, task_meta, goal, link, program_id, kind, approved_at, cancelled_at, rejected_at,
              ${activity} AS activity_at
       FROM ${CHARACTER_TASKS_TABLE}
       WHERE ${conditions.join(' AND ')}
       ORDER BY ${activity} DESC, id DESC
       LIMIT ?`
    )
    .all(...params, bounded) as Array<Record<string, unknown>>;
  return rows.map(toPersistedTaskRecord);
}

/**
 * 任务库里的终态任务计数（task_281）：**一条 SQL 数出来** —— 不把整库任务读进内存再 filter。
 *
 * 终态口径与 core/task 的任务状态机一致：completed / failed / cancelled 三态合计
 *   （与 task_212_01 原来的注入处同口径 —— 变的只是「数哪一份」，不是「算什么」）。
 * 副本范围沿用 instanceScopeCondition：缺省 = 不过滤（与 listTaskPage 的默认口径相同）；
 *   给了副本 ⇒ 按步 N2 的 COALESCE 命中口径数那一副本的行。
 */
export function countTerminalTasks(
  db: SqliteDatabaseLike,
  options: InstanceReadOptions = {},
): number {
  const scope = instanceScopeCondition(options.instanceId);
  const conditions = ["status IN ('completed', 'failed', 'cancelled')"];
  const params: unknown[] = [];
  if (scope.sql) {
    conditions.push(scope.sql);
    params.push(...scope.params);
  }
  const row = db.prepare(
    `SELECT COUNT(*) AS total FROM ${CHARACTER_TASKS_TABLE} WHERE ${conditions.join(' AND ')}`
  ).get(...params) as { readonly total?: number } | undefined;
  return Number(row?.total ?? 0);
}

/**
 * 读某角色最近 limit 条任务（按 created_at 倒序取窗口后反转为时间正序 —— 与
 * loadChatMessages 同一口径：窗口是「尾部 N 条」，顺序是「从旧到新」）。
 * limit 缺省 20（038 的队列可见性量级；聊天窗口是 50，任务没有回填流只看列表，20 够）。
 *
 * @param options.instanceId 给了 ⇒ 只读该副本的任务行（步 N2 的 COALESCE 命中口径：
 *   默认沙盒命中旧行即 instance_id IS NULL 的行）。
 */
export function loadRecentTasks(
  db: SqliteDatabaseLike,
  characterId: string,
  limit = 20,
  options: InstanceReadOptions = {}
): PersistedTaskRecord[] {
  // 副本过滤（task_198，步 N2）：COALESCE 命中 ⇒ 默认沙盒拿到旧行（instance_id IS NULL）。
  const scope = instanceScopeWhere(options.instanceId, 'AND ');
  const rows = db
    .prepare(
      `SELECT id, character_id, prompt, status, output, created_at, started_at, ended_at, artifacts, plan, pipeline_id, mission_id, instance_id, timeout_ms, idle_timeout_ms, max_output_events, idempotency_key, driver, session_id, source, priority, task_meta, goal, link, program_id, kind, approved_at, cancelled_at, rejected_at
       FROM ${CHARACTER_TASKS_TABLE}
       WHERE character_id = ?${scope.sql}
       ORDER BY created_at DESC, id DESC
       LIMIT ?`
    )
    .all(characterId, ...scope.params, limit) as Array<Record<string, unknown>>;
  return rows.map(toPersistedTaskRecord).reverse();
}

/** SQLite 行 → 持久化任务记录；所有读口共用一份映射，避免孤儿对账与历史窗口字段漂移。 */
function toPersistedTaskRecord(row: Record<string, unknown>): PersistedTaskRecord {
  return {
    id: String(row.id),
    characterId: String(row.character_id),
    prompt: String(row.prompt ?? ''),
    status: (PERSISTED_TASK_STATUSES as readonly string[]).includes(String(row.status))
      ? (String(row.status) as PersistedTaskStatus)
      : 'failed', // CHECK 约束兜底：词表外的 status 理论上进不来，防御性归一不抛
    output: String(row.output ?? ''),
    createdAt: Number(row.created_at ?? 0),
    startedAt: row.started_at === null || row.started_at === undefined ? null : Number(row.started_at),
    endedAt: row.ended_at === null || row.ended_at === undefined ? null : Number(row.ended_at),
    // 老库行（v5 及以前）没有该列 → undefined（消费方口径：undefined = 无成果物，降级纯文本）。
    artifacts: typeof row.artifacts === 'string' && row.artifacts.length > 0 ? row.artifacts : undefined,
    // 计划草稿（task_049）：同 artifacts 口径 —— 老库行 / 非审批任务 → undefined。
    plan: typeof row.plan === 'string' && row.plan.length > 0 ? row.plan : undefined,
    // 流水线归属（task_051）：老库行（v7 及以前）/ 非流水线任务 → undefined。
    pipelineId: typeof row.pipeline_id === 'string' && row.pipeline_id.length > 0 ? row.pipeline_id : undefined,
    missionId: typeof row.mission_id === 'string' && row.mission_id.length > 0 ? row.mission_id : undefined,
    // 副本归属镜像（task_207 / M2-10）：NULL = 未归属（老行）⇒ 不带这个键（往返保真）。
    ...(row.instance_id === null || row.instance_id === undefined
      ? {}
      : { instanceId: String(row.instance_id) }),
    // NULL = 老行 / 未显式指定：读口统一兑现为既有默认 10 分钟，不把 null 泄漏给消费方。
    timeoutMs:
      row.timeout_ms === null || row.timeout_ms === undefined
        ? DEFAULT_TASK_TIMEOUT_MS
        : Number(row.timeout_ms),
    ...(row.idle_timeout_ms === null || row.idle_timeout_ms === undefined
      ? {}
      : { idleTimeoutMs: Number(row.idle_timeout_ms) }),
    ...(row.max_output_events === null || row.max_output_events === undefined
      ? {}
      : { maxOutputEvents: Number(row.max_output_events) }),
    ...(typeof row.idempotency_key === 'string' && row.idempotency_key.length > 0
      ? { idempotencyKey: row.idempotency_key }
      : {}),
    ...(typeof row.driver === 'string' && row.driver.length > 0
      ? { driver: row.driver }
      : {}),
    // worker 会话 id（steer S1）：NULL / 老行 / 不带该列的查询 ⇒ 不带这个键（往返保真）。
    ...(typeof row.session_id === 'string' && row.session_id.length > 0
      ? { sessionId: row.session_id }
      : {}),
    // 拉取式任务（SAC A1）：source 老行 NULL ⇒ 不带键（缺省即 push 式，归一在 CharacterTask 映射层）；
    //   priority 只认词表内的值；task_meta 坏形状 ⇒ 整体按「没有这些字段」处理（读口不抛）。
    ...(row.source === 'pull' ? { source: 'pull' as const } : {}),
    ...(typeof row.priority === 'string' && (MISSION_PRIORITIES as readonly string[]).includes(row.priority)
      ? { priority: row.priority as MissionPriority }
      : {}),
    ...parseTaskMeta(row.task_meta),
    ...parseGoal(row.goal),
    ...parseLink(row.link),
    // program 编组归属（SAC W4）：NULL / 老行 / 空串 ⇒ 不带键（往返保真，与其余可空列同款）。
    ...(typeof row.program_id === 'string' && row.program_id.length > 0
      ? { programId: row.program_id }
      : {}),
    // task-214 契约增补：任务类型 / 批准时刻 / 取消时刻 —— NULL / 老行 ⇒ 不带键（读口按缺省归一）。
    ...(typeof row.kind === 'string' && row.kind.length > 0 ? { kind: row.kind } : {}),
    ...(row.approved_at === null || row.approved_at === undefined
      ? {}
      : { approvedAt: Number(row.approved_at) }),
    ...(row.cancelled_at === null || row.cancelled_at === undefined
      ? {}
      : { cancelledAt: Number(row.cancelled_at) }),
    ...(row.rejected_at === null || row.rejected_at === undefined
      ? {}
      : { rejectedAt: Number(row.rejected_at) }),
  };
}

/**
 * 读某副本内全部 running 任务（启动恢复对账用）。故意不经角色 / 最近窗口：
 * 即使角色行已缺失、或任务跌出历史窗口，遗留 running 行也必须拿到终态。
 */
export function loadRunningTasks(
  db: SqliteDatabaseLike,
  options: InstanceReadOptions = {}
): PersistedTaskRecord[] {
  const scope = instanceScopeWhere(options.instanceId, 'AND ');
  const rows = db
    .prepare(
      `SELECT id, character_id, prompt, status, output, created_at, started_at, ended_at, artifacts, plan, pipeline_id, mission_id, instance_id, timeout_ms, idle_timeout_ms, max_output_events, idempotency_key, driver, session_id, source, priority, task_meta, goal, link, program_id, kind, approved_at, cancelled_at, rejected_at
       FROM ${CHARACTER_TASKS_TABLE}
       WHERE status = 'running'${scope.sql}
       ORDER BY created_at, id`
    )
    .all(...scope.params) as Array<Record<string, unknown>>;
  return rows.map(toPersistedTaskRecord);
}

/**
 * 读某副本内全部 queued 任务（@since task_255：孤儿排队任务对账用）。
 *
 * 与 `loadRunningTasks` **同构**：同一列清单、同一副本口径（`instanceScopeWhere`）、
 *   同一 `toPersistedTaskRecord` 映射，只换 WHERE 里的状态词与 ORDER BY。
 * why 单独一个读口而不是给 `loadRunningTasks` 加参数：两个对账件的语义独立
 *   （running = 执行进程已消失；queued = 角色/副本已消失），口径一旦合并就会漂移。
 */
export function loadQueuedTasks(
  db: SqliteDatabaseLike,
  options: InstanceReadOptions = {}
): PersistedTaskRecord[] {
  const scope = instanceScopeWhere(options.instanceId, 'AND ');
  const rows = db
    .prepare(
      `SELECT id, character_id, prompt, status, output, created_at, started_at, ended_at, artifacts, plan, pipeline_id, mission_id, instance_id, timeout_ms, idle_timeout_ms, max_output_events, idempotency_key, driver, session_id, source, priority, task_meta, goal, link, program_id, kind, approved_at, cancelled_at, rejected_at
       FROM ${CHARACTER_TASKS_TABLE}
       WHERE status = 'queued'${scope.sql}
       ORDER BY created_at, id`
    )
    .all(...scope.params) as Array<Record<string, unknown>>;
  return rows.map(toPersistedTaskRecord);
}

/** 装载读口的条数上限缺省（与 loadRecentTasks 的缺省窗口同量级；DAO 不反向 import task-record.ts）。 */
const TASK_READ_LIMIT = 20;

/** 条数上限归一：缺省 / 非有限值 ⇒ 缺省；否则取不小于 0 的整数（0 = 不读）。 */
function normalizeTaskReadLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return TASK_READ_LIMIT;
  return Math.max(0, Math.trunc(limit));
}

/**
 * 名册过滤片段：` AND character_id IN (?, …)`（占位符个数 = 名册长度，值一律绑定，不拼值）。
 * 名册缺省 ⇒ 空串（不过滤）；空名册 ⇒ null（调用方直接回空：`IN ()` 是语法错，且空名册本就不该读到东西）。
 * 绑参顺序约定（两个读口的 .all(...) 同序）：范围参数 → 名册参数 → LIMIT。
 */
function rosterFilterOf(characterIds: readonly string[] | undefined): string | null {
  if (characterIds === undefined) return '';
  if (characterIds.length === 0) return null;
  return ` AND character_id IN (${characterIds.map(() => '?').join(', ')})`;
}

/**
 * 副本装载读口的公共选项（@since task_1796769725970_1）：副本范围（步 N2 的 COALESCE 口径 ——
 * 与 loadRecentTasks / loadRunningTasks / loadQueuedTasks 同一个 instanceScopeWhere）+ 条数上限。
 */
export interface TaskWindowReadOptions extends InstanceReadOptions {
  /**
   * 最多回多少条；缺省 20（与 loadRecentTasks 的缺省窗口同量级），0 = 不读。
   * 非有限值（NaN / Infinity）按缺省处理 —— 不把脏数值绑进 LIMIT。
   */
  readonly limit?: number;
  /**
   * 只读这些角色的任务（装载传名册）；缺省 = 范围内全部角色，空数组 = 不读。
   * why 装载必须带名册：世界里没有的角色，它的任务不该出现在世界态里（characterId 悬空）——
   *   旧口径逐角色读天然如此；整批读不带名册，名册为空时会灌进一批悬空任务。
   */
  readonly characterIds?: readonly string[];
  /**
   * 连拉取式任务（`source = 'pull'`，SAC A1）一起读；缺省 false = 只读名册内角色（口径不变）。
   * why 单独一个开关而不是并进名册：拉取式任务的 character_id 是入队占位值，不在任何名册里；
   *   只有副本装载的「在办优先」那一轮要它们，其余调用方照旧只认名册。
   */
  readonly includePull?: boolean;
}

/**
 * 归属过滤片段（名册过滤 + 拉取式任务放行）：回 null = 调用方直接回空（空名册且不带拉取式任务）。
 * 绑参顺序不变：范围参数 → 名册参数 → LIMIT（拉取式任务走 `source = 'pull'`，不占占位符）。
 */
function ownerFilterOf(
  characterIds: readonly string[] | undefined,
  includePull: boolean | undefined
): string | null {
  const rosterFilter = rosterFilterOf(characterIds);
  if (!includePull) return rosterFilter;
  if (characterIds === undefined) return ''; // 名册缺省 = 本就不过滤 ⇒ 拉取式任务天然在内
  if (characterIds.length === 0) return " AND source = 'pull'";
  return ` AND (character_id IN (${characterIds.map(() => '?').join(', ')}) OR source = 'pull')`;
}

export interface RecentTerminalTaskReadOptions extends TaskWindowReadOptions {
  /**
   * 剔除这些任务 id（装载时「已装的不再装」）。
   * 剔除后**条数仍然确定**：SQL 多取 excludeIds 的条数再在 JS 里过滤 ⇒ 范围内够数时恒回 limit 条
   * （前 limit + excludeIds 条里至多 excludeIds 条被剔 ⇒ 剩下的不少于 limit 条），不够时有多少回多少。
   */
  readonly excludeIds?: readonly string[];
}

/**
 * 读某副本内的**在办**任务（可限定到名册内角色；@since task_1796769725970_1：副本装载「在办优先」
 * 的数据源）。
 *
 * 在办 = queued / running / awaiting_approval 三态（与 listTaskPage 的 active 视图同一词表）。
 * why 单独一个读口而不是按角色走 loadRecentTasks：在办任务必须**先于**历史整批拿到 ——
 *   按角色取「最近 N 条」时，在办会被同角色的历史挤出窗口（真机事故：名册靠后角色的 queued
 *   任务装不进世界态，requeueOnBoot 扫不到 ⇒ 永远没人执行）。
 *
 * 与 loadRunningTasks / loadQueuedTasks 同构：同一列清单、同一副本口径、同一行映射；
 *   ORDER BY created_at, id（升序，同刻按 id 升序）⇒ 先排队的先回来。
 * 纯读：零写入。
 */
export function loadInFlightTasks(
  db: SqliteDatabaseLike,
  options: TaskWindowReadOptions = {}
): PersistedTaskRecord[] {
  const limit = normalizeTaskReadLimit(options.limit);
  if (limit === 0) return [];
  // 拉取式任务（SAC A1）：带 includePull 时空名册不再短路 —— 它们的 character_id 是占位值，本就不靠名册命中。
  const ownerFilter = ownerFilterOf(options.characterIds, options.includePull);
  if (ownerFilter === null) return [];
  const rosterParams = options.characterIds ?? [];
  const scope = instanceScopeWhere(options.instanceId, 'AND ');
  const rows = db
    .prepare(
      `SELECT id, character_id, prompt, status, output, created_at, started_at, ended_at, artifacts, plan, pipeline_id, mission_id, instance_id, timeout_ms, idle_timeout_ms, max_output_events, idempotency_key, driver, session_id, source, priority, task_meta, goal, link, program_id, kind, approved_at, cancelled_at, rejected_at
       FROM ${CHARACTER_TASKS_TABLE}
       WHERE status IN ('queued', 'running', 'awaiting_approval')${scope.sql}${ownerFilter}
       ORDER BY created_at, id
       LIMIT ?`
    )
    .all(...scope.params, ...rosterParams, limit) as Array<Record<string, unknown>>;
  return rows.map(toPersistedTaskRecord);
}

/**
 * 读某副本内最近的 **limit 条终态任务**（可限定到名册内角色；@since task_1796769725970_1：
 * 副本装载「历史公平」的每角色窗口（名册 = 单个角色）+ 「余量补齐」的名册内全局最近，两处共用）。
 *
 * 终态 = completed / failed / cancelled 三态（与 core/task 的任务状态机、countTerminalTasks 同口径）。
 * why 只认终态：在办任务已由 loadInFlightTasks 整批先装 —— 历史窗口里再混进在办，
 *   就等于让在办吃掉该角色的历史份额（份额按「剩余名额 ÷ 角色数」算，口径必须单一）。
 *
 * 顺序：created_at 降序、同刻 id 降序 —— 与 loadRecentTasks 的「尾部 N 条」窗口同一取法
 * （窗口成员逐条相同，只是这里不反转成升序）。excludeIds 的条数确定性见选项注释。
 * 纯读：零写入。
 */
export function loadRecentTerminalTasks(
  db: SqliteDatabaseLike,
  options: RecentTerminalTaskReadOptions = {}
): PersistedTaskRecord[] {
  const limit = normalizeTaskReadLimit(options.limit);
  if (limit === 0) return [];
  const rosterFilter = rosterFilterOf(options.characterIds);
  if (rosterFilter === null) return [];
  const rosterParams = options.characterIds ?? [];
  const scope = instanceScopeWhere(options.instanceId, 'AND ');
  const excluded = new Set(options.excludeIds ?? []);
  const rows = db
    .prepare(
      `SELECT id, character_id, prompt, status, output, created_at, started_at, ended_at, artifacts, plan, pipeline_id, mission_id, instance_id, timeout_ms, idle_timeout_ms, max_output_events, idempotency_key, driver, session_id, source, priority, task_meta, goal, link, program_id, kind, approved_at, cancelled_at, rejected_at
       FROM ${CHARACTER_TASKS_TABLE}
       WHERE status IN ('completed', 'failed', 'cancelled')${scope.sql}${rosterFilter}
       ORDER BY created_at DESC, id DESC
       LIMIT ?`
    )
    // 多取被剔除条的条数：前 limit + excludeIds 条里至多 excludeIds 条会被过滤掉 ⇒ 够数时恒回 limit 条。
    .all(...scope.params, ...rosterParams, limit + excluded.size) as Array<Record<string, unknown>>;
  const picked: PersistedTaskRecord[] = [];
  for (const row of rows) {
    if (excluded.has(String(row.id))) continue;
    picked.push(toPersistedTaskRecord(row));
    if (picked.length >= limit) break;
  }
  return picked;
}

/**
 * 按角色×状态聚合统计（@since v3.26，task_050）：SQL GROUP BY character_id, status ——
 * 派发智能推荐的历史成功率（completed/(completed+failed)）与平均完成时长（completed+failed
 * 的 ended−started 均值）的数据源。一条 SQL 出全量（角色数有限、状态六枚，行数天然有界），
 * 不在 JS 里拉全表再数 —— 统计口径交给数据库，DAO 只做行映射（与文件头「只做数据搬运」一致）。
 * 词表外 status（理论不可能，CHECK 兜底）防御性归一为 failed —— 与 loadRecentTasks 同口径不抛。
 * 空表 / 无终态行 → 空数组（调用方按「无历史」处理，不退全 0）。
 */
export function aggregateTaskStatusCounts(
  db: SqliteDatabaseLike,
  options: InstanceReadOptions = {}
): PersistedTaskStatRow[] {
  const scope = instanceScopeWhere(options.instanceId);
  const rows = db
    .prepare(
      `SELECT character_id, status, COUNT(*) AS cnt, AVG(ended_at - started_at) AS avg_ms
       FROM ${CHARACTER_TASKS_TABLE}
       ${scope.sql}
       GROUP BY character_id, status`
    )
    .all(...scope.params) as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    characterId: String(row.character_id),
    status: (PERSISTED_TASK_STATUSES as readonly string[]).includes(String(row.status))
      ? (String(row.status) as PersistedTaskStatRow['status'])
      : 'failed',
    count: Number(row.cnt ?? 0),
    avgDurationMs: row.avg_ms === null || row.avg_ms === undefined ? null : Number(row.avg_ms),
  }));
}
