/**
 * 文件职责：**service 进程的存储归一**（前后端分离 A3 / task_079）——
 *   SQLite 在 service 侧的**唯一 owner**：打开 / 初始化 + 三个落库点（任务全文 / chat /
 *   exp_events）的写入 + 读 API 用的读取口。
 * 输入：一个可选的 dataDir（缺省 = 沿用进程内已初始化的库单例，不重复开库）+ 日志口。
 * 输出：ServiceStorage —— { persistTask, persistChatMessage, persistExpEvent,
 *        readTaskOutput, loadChatMessages, loadEarlierChatMessages,
 *        readSessions, readSessionEvents, persistSession, persistSessionEvent }。
 * 禁止事项：
 *   1. 在这里做业务判断（相位裁决 / 等级曲线 / 消息词表合法性）—— 那些真相在 core 与既有
 *      DAO；本模块只负责「把已经裁决好的东西写进库 / 从库里取出来」；
 *   2. 让写失败打断业务回路 —— 落库失败只记一行警告（与渲染侧 persister 同一口径：
 *      任务执行 / 对话回路的可用性优先于历史完整性）；
 *   3. 在 Electron / 渲染进程里 import 本模块 —— 本模块住在 service 侧（铁律 6：
 *      SQLite 只由 service 进程打开写，其余进程经 API 读）；
 *   4. 改表结构 / 加列 —— 三张表（character_tasks / character_chat_messages / exp_events）
 *      结构不变（零数据迁移）；会话两张表（sessions / session_events）是**新表**（task_092），
 *      结构归既有 DAO，本模块只调 DAO；
 *   4b. 认 core 的会话写入面 —— 本模块只认**持久化行**（PersistedSessionRecord /
 *      SessionEventInsert）；core 的会话摘要 / 事件信封 → 行的翻译归 session-persister.ts
 *      （core 是纯逻辑层，翻译不该发生在存储件里）；
 *   5. 在这里缓存历史行做分页 —— 分页口径归 DAO（窗口查询）；缓存会与库漂移。
 *
 * why 单独成模块（而不是让各服务各自 import DAO）：
 *   三个落库点原本散在渲染进程（task-service 收尾 / chat persister / progression 注入件），
 *   经 IPC 落到 Electron main 的 DAO —— 于是「谁开库」变成多进程开同一个文件（隐患）。
 *   本模块把「开库 + 写 + 读」收成一件：service 进程持有它，其余进程经 API 读
 *   （拓扑见 docs/SERVICE-SPLIT-PLAN.md §2 与铁律 6）。
 *
 * ============ 写口语义（与渲染侧 persister 逐条同构）============
 *   ① 同步签名、内部即写（DAO 是同步的）：失败只警告不抛 —— 调用方（task-service /
 *      chat-service / progression-service）的回路不因落库失败而中断；
 *   ② **落库时机不变**：任务全文随相位快照落（completed 带全文）、chat user 即时 /
 *      assistant 收束 / system 失败事件、exp 逐条事件 —— 同表同列同时机，零数据迁移；
 *   ③ **校验口径不变**：原先那道「IPC 是可信度最低的入口，坏形状一律拒」的守卫随直写
 *      路径一起迁到本模块（拒绝 = 不写 + 记一行警告），不让脏行进 CHECK 约束炸库。
 *   例外（@since SAC A1）`persistTaskStrict`：拉取式任务的认领要求「同步落库成功后才回执」
 *      （DESIGN §9.2）⇒ 这一个口**失败就抛、写完同步落盘**（saveAtomically），供认领提交前调用；
 *      它只给 task-service 的认领路径用，不替代上面三条口径。
 *
 * ============ 关于「谁持有 SQLite 连接」============
 *   连接归 stratix-database 的**进程内单例**（谁 initialize 谁持有）。本模块不自己 new
 *   连接，只把单例的句柄包成写口 / 读口；进程退出时连接随进程释放（无需在此 close）。
 *
 * @since v3.42（task_079 / service-split A3）。
 *   v3.43（task_093 / v3.2a S3）追加会话两张表的写口（persistSession / persistSessionEvent）。
 */

import { existsSync, readdirSync, readFileSync } from 'fs';
import path from 'path';

// 时间线版本盖章（task-214 §10-2 · R3）：包/配方版本号随事件落库 —— 与 app 侧写口共用同一份合并实现。
// why 直接取契约包（@since 拆仓 G3 断边）：src/world/** 已物理出树到 stratix-world 仓，
//   server 侧不得再 import World 面的模块（会形成 server→world 的运行时依赖边，
//   拆仓后服务端直接 MODULE_NOT_FOUND）。本体早已下沉到 @stratix/contracts，
//   src/world/objects/replay-priority.ts 只是它的兼容 shim。
import { withTimelineVersionFields } from '@stratix/contracts';

// 账本投影（SAC 域一 L1）：任务落库成功后 best-effort 同步 md 投影（<dataDir>/ledger）。
import {
  createLedgerProjectionService,
  type LedgerProjectionService,
} from '../../app/services/ledger-projection-service';
// 容量守门 + 从属行随行清理（@since v3.3，task_205 / M2-08）：
//   ① 事件追加后按副本口径判容量，超限滚动归档最老（落盘口由组合根注入）；
//   ② 删角色 ⇒ 连同 exp_events / unit_positions 一起删（这两张表无独立池）。
import {
  deleteCharacterCascade,
  filterCharactersWithinCapacity,
} from '../../app/services/persistence/capacity-limits';
import type { ChatPersistInput } from '../../app/services/persistence/chat-history';
import {
  ensureCharacterChatMessagesTable,
  insertChatMessage,
  loadChatMessages,
  loadEarlierChatMessages,
  PERSISTED_CHAT_ROLES,
  type PersistedChatMessage,
} from '../../app/services/persistence/chat-history-dao';
import {
  ensureExpEventsTable,
  insertExpEvent,
  aggregateCharacterActivity,
  loadExpEventsSince,
  PERSISTED_EXP_EVENT_REASONS,
  type PersistedActivityRow,
  type PersistedExpEvent,
} from '../../app/services/persistence/exp-event-dao';
import {
  ensureGameSaveTables,
  upsertCharacters as upsertCharacterRecords,
  type PersistedCharacterRecord,
  type SqliteDatabaseLike,
} from '../../app/services/persistence/game-save-dao';
import type { InstanceReadOptions } from '../../app/services/persistence/instance-scope';
import {
  ensureManualPlacementsTable,
  loadManualPlacements,
  MANUAL_PLACEMENT_SCOPES,
  upsertManualPlacements,
  type PersistedManualPlacement,
} from '../../app/services/persistence/manual-placement-dao';
import {
  ensureSessionsTable,
  listSessionRecords,
  upsertSessionRecord,
  SESSIONS_TABLE,
  type PersistedSessionRecord,
  type SessionListFilter,
} from '../../app/services/persistence/session-dao';
import {
  SESSION_EVENT_ARCHIVE_KIND,
  type SessionEventArchivePayload,
  type SessionEventCapacityGuard,
} from '../../app/services/persistence/session-event-archive';
import {
  ensureSessionEventsTable,
  listSessionEvents,
  listSessionEventsFrom,
  appendSessionEvent,
  lookupSessionInstanceId,
  type PersistedSessionEvent,
  type SessionEventInsert,
  type SessionEventPageOptions,
} from '../../app/services/persistence/session-event-dao';
// 归档读回的视图映射（task_1798406605886_1）：热表行 → core 视图沿用 app 的同一份映射，不另写。
import { toSessionEventView } from '../../app/services/persistence/session-reader';
import type { SessionEventView } from '../../core/session/types';
import {
  aggregateTaskStatusCounts,
  ensureCharacterTasksTable,
  loadRecentTasks,
  upsertTask,
  PERSISTED_TASK_STATUSES,
  type PersistedTaskRecord,
  type PersistedTaskStatRow,
} from '../../app/services/persistence/task-record-dao';
import {
  appendTaskTimelineEntry,
  ensureTaskTimelineTable,
} from '../../app/services/persistence/task-timeline-dao';
// 落库行 → 投影输入行的映射只认 core（同一真相，防两处口径漂移）。
import { ledgerTaskRowFromRecord } from '../../core/ledger/ledger-projection';
import { DEFAULT_INSTANCE_ID, MAX_EXTERNAL_SESSION_ID_LEN } from '../../core/types';
import type { ManualPlacementRecord, ProjectInstanceId, TaskTimelineEntry } from '../../core/types';
import { getDatabase, initializeDatabase } from '../../stratix-database';

import type { StratixExpEventInsert } from './stratix-service';

// ============================================================================
// 端口
// ============================================================================

/** 字符 id 长度上限（与 Electron main 的 IPC 校验同口径 —— 守卫随直写路径迁移）。 */
const MAX_CHARACTER_ID_LEN = 200;
/** 任务 id 长度上限（同上）。 */
const MAX_TASK_ID_LEN = 64;
/** 正文 / 全文输出体积上限（同上）。 */
const MAX_CONTENT_LEN = 200_000;
/** 成果物 JSON 体积上限（同上）。 */
const MAX_ARTIFACTS_LEN = 100_000;
/**
 * 副本 id 长度上限（@since task_161）。
 * why 与其它 id 列（characterId / pipelineId / missionId）同量级：上限只挡脏行，不表达语义。
 */
const MAX_INSTANCE_ID_LEN = 200;

/**
 * service 侧的存储端口（读写两半）。
 *
 * why 写口是同步签名：DAO 是同步的，service 进程内不需要再绕一圈 IPC；
 *   调用方（task-service / chat-service / progression-service）拿到的注入件形状与
 *   渲染侧 persister **逐条同构** —— 换注入件即接管，业务代码零改动。
 */
export interface ServiceStorage {
  /** 落一条任务快照（character_tasks 表；completed 带全文输出）。 */
  readonly persistTask: (record: PersistedTaskRecord) => void;
  /**
   * 任务快照的**严格**落库口（@since SAC A1）：与 persistTask 写同一张表，区别只有两条 ——
   *   守卫拒绝 / 写入抛错一律**抛**（调用方据此放弃这次提交）；写完**同步落盘**
   *   （saveAtomically：export → 临时文件 → rename），不等防抖保存。拉取式任务认领专用。
   *   落盘是驱动的可选能力（口径同迁移脚本）：没有这项能力 = 只写进了内存库，由防抖保存兜底。
   */
  readonly persistTaskStrict?: (record: PersistedTaskRecord) => void;
  /**
   * 任务账本投影直同步口（SAC FIX6 · L1-M1）：给**不经 persistTask 的旁路写点**用的补口 ——
   *   开机孤儿对账（running / queued）直接 upsert DAO，修前那条写路径漏投影同步，
   *   账本 md 永远停在旧相位（verify 假漂移、救场 CLI 读到旧相位）。
   * 口径与 persistTask 内部的投影跟写完全同一份（`ledgerTaskRowFromRecord` → syncTask，
   *   best-effort 自吞；本件没起投影时是空转）。可选：老调用方 / `ledger:false` 拓扑不接。
   */
  readonly syncTaskProjection?: (record: PersistedTaskRecord) => void;
  /** 落一条对话消息（character_chat_messages 表；role 词表与表 CHECK 一致）。 */
  readonly persistChatMessage: (message: ChatPersistInput) => void;
  /** 落一条经验事件（exp_events 表；append-only）。 */
  readonly persistExpEvent: (insert: StratixExpEventInsert) => void;
  /**
   * 追加一条任务时间线条目（task_timeline 表；append-only、按天分区）。
   *
   * why 单独一个口（task-214 契约增补④）：时间线是**事件流**，任务快照是**当前态** ——
   *   两件事、两张表、两种语义，合成一个口就得让落库方替时间线决定「这条要不要记」。
   */
  readonly persistTimeline: (entry: TaskTimelineEntry) => void;
  /**
   * 落一条**手动摆位**（manual_placements 表；@since mission_102）。
   *
   * why 单独一个口：手动摆位是**事实**（用户把谁摆在哪），
   *   与投影算出来的位置是两种东西（后者不落库 —— 落库就是第二份状态）。
   *   摆位落库才谈得上「回放复现那一刻他被摆在哪」。
   */
  readonly persistManualPlacement: (placement: ManualPlacementRecord) => void;
  /**
   * 读手动摆位（@since mission_102；读口有界，缺省一页 500 条）。
   * options.scope 给了 ⇒ 只读该作用域；options.instanceId 给了 ⇒ 只读该副本。
   */
  readonly loadManualPlacements: (options?: {
    readonly scope?: ManualPlacementRecord['scope'];
    readonly instanceId?: ProjectInstanceId;
    readonly limit?: number;
    readonly offset?: number;
  }) => readonly PersistedManualPlacement[];
  /** 读任务输出全文；库里没有（或 output 为空）返回 null —— 绝不编造。 */
  readonly readTaskOutput: (taskId: string) => string | null;
  /** 读某角色最近 limit 条对话（时间正序；从旧到新）。 */
  readonly loadChatMessages: (characterId: string, limit?: number) => PersistedChatMessage[];
  /** 读 beforeId 之前最近 limit 条（向前翻页；时间正序）。 */
  readonly loadEarlierChatMessages: (
    characterId: string,
    beforeId: number,
    limit?: number
  ) => PersistedChatMessage[];
  /**
   * 读某角色最近 limit 条任务（时间正序；缺省 20 —— 与 game:loadTasks 同口径）。
   * options.instanceId 给了则只读该副本；缺省保持全副本读取。
   * @since task_159_01 —— 读侧切 API 的任务列表读口。
   */
  readonly loadTasks: (
    characterId: string,
    limit?: number,
    options?: InstanceReadOptions
  ) => PersistedTaskRecord[];
  /**
   * 读按角色×状态聚合的任务统计（DAO 的 aggregateTaskStatusCounts 透传）。
   * @since task_159_01 —— 读侧切 API 的任务统计读口。
   */
  readonly loadTaskStats: () => PersistedTaskStatRow[];
  /**
   * 读某角色 sinceMs 之后的经验事件（时间正序）。
   * @since task_159_01 —— 读侧切 API 的经验事件读口。
   */
  readonly loadExpEvents: (characterId: string, sinceMs: number) => PersistedExpEvent[];
  /**
   * 读全场活跃度聚合（DAO 的 aggregateCharacterActivity 透传）。
   * @since task_159_01 —— 读侧切 API 的活跃度读口。
   */
  readonly loadGrowthOverview: () => PersistedActivityRow[];
  /** 读会话摘要列表（kind / status 过滤 + 分页；创建时间倒序）。 */
  readonly readSessions: (filter: SessionListFilter) => PersistedSessionRecord[];
  /**
   * 读某会话的事件流（seq 正序；beforeSeq 游标切片）。
   *
   * 归档读回（@since task_1798406605886_1）：被容量护栏搬进 `.stratix/history/session-events-*.jsonl`
   *   的最老事件从归档落回、按既有窗口语义合并（带 `archived: true`）—— 窗口读不携带报告，
   *   要报告走 {@link readSessionEventsDetailed}。
   */
  readonly readSessionEvents: (
    sessionId: string,
    options: SessionEventPageOptions
  ) => ReadableSessionEvent[];
  /**
   * **向前读**某会话的事件流（seq 大于 afterSeq 的最早 limit 条；seq 正序）。
   * @since v3.48，task_106 —— 长会话压缩取"要折的那一段"用（窗口口径读放大）。
   *   **只读热表**（故意不并归档行：压缩若看见归档行会把它们再折一遍）。
   */
  readonly readSessionEventsAfter: (
    sessionId: string,
    afterSeq: number,
    limit: number
  ) => PersistedSessionEvent[];
  /**
   * 带归档报告的读（@since task_1798406605886_1）：events 与 {@link readSessionEvents} 同一窗口，
   *   `archive` 段如实报告「已归档 + 归档文件路径 + 取回范围 + 取不回的 seq」；
   *   这条会话没碰过归档（或本存储件没接读回端口）⇒ archive=null。
   */
  readonly readSessionEventsDetailed: (
    sessionId: string,
    options?: SessionEventPageOptions
  ) => SessionEventsDetailedRead;
  /** 只取归档报告（MCP 读面在翻页之外单独要这一段时用）。 */
  readonly readSessionEventArchive: (sessionId: string) => SessionEventArchiveReport | null;
  /**
   * 落一条会话摘要快照（sessions 表；upsert 语义）。
   * @since v3.43，task_093 —— 组合根把它包成 core/session 的持久化口注入 SessionManager
   *   （事件信封由 core 生成，"往哪写"归本模块 —— 见 session-persister.ts）。
   */
  readonly persistSession: (record: PersistedSessionRecord) => void;
  /** 落一条会话事件（session_events 表；append-only）。@since v3.43，task_093。 */
  readonly persistSessionEvent: (event: SessionEventInsert) => void;
  /**
   * 删角色时**连同从属行一起删**（@since v3.3，task_205 / M2-08）——
   *   `exp_events`（经验事件流）与 `unit_positions`（战场站位）**无独立池**：
   *   它们的存在意义完全依附于角色 ⇒ 角色没了，它们就该跟着没（否则表照样无界增长）。
   *
   * why 是**可选**方法：存储件没接这个能力时，删角色只动内存态（缺省即缺省范式）。
   */
  readonly deleteCharacter?: (characterId: string) => void;
  /**
   * 角色档案写穿口（@since mission_228 S1）：按 id upsert 一批 `characters` 行。
   *
   * why 需要它：characters 表原先在 service 拓扑里**没有运行期写入点**（只有启动回写
   *   `writeBackRestoredCharacters`）⇒ 运行期建档 / 改名 / 改人设只进 store，切副本或重启就丢。
   *   本口就是那个缺失的写入点。
   *
   * 口径（与 `world-restore.ts` 的 `writeBackRestoredCharacters` 同一份）：
   *   - 先 `ensureGameSaveTables`（幂等兜底，老库缺表也能写）；
   *   - 再 `filterCharactersWithinCapacity`：**新行**超容量拒入，**老行**（改档）照写；
   *   - 坏形状 / 超容量**拒入且不抛**（照本文件既有守卫用例口径：拒绝 = 不写 + 记一行警告）；
   *   - 失败只警告 —— 业务回路（命令返回）不因落库失败而中断。
   *
   * why 是**可选**方法：Electron 拓扑 / 老存储件没接这个能力时，角色只动内存态（缺省即缺省范式）。
   *
   * @returns 实际写入（含更新）的条数；全被拒 / 失败返回 0。
   */
  readonly upsertCharacters?: (records: readonly PersistedCharacterRecord[]) => number;
}

// ============================================================================
// 会话事件归档读回（@since task_1798406605886_1 · SPEC m4）
// ============================================================================

/**
 * 读面事件行：热表行原样；从归档落回的行多一个 `archived: true`（**不许伪造未归档假象**）。
 */
export interface ReadableSessionEvent extends PersistedSessionEvent {
  readonly archived?: true;
}

/** core 的事件视图 + archived 标记（MCP 读面透传用；热表行与改动前逐字同形）。 */
export type ArchiveTaggedSessionEventView = SessionEventView & { readonly archived?: true };

/** 一个归档分片的扫描结果（path = 相对副本根的 `.stratix/history/<file>`，与护栏 outcome.archivePath 同口径）。 */
export interface SessionEventArchiveFileReport {
  readonly path: string;
  /** 非空行数。 */
  readonly lines: number;
  /** JSON 坏了 / 是归档事件但形状不对的行数（这些行的事件取不回）。 */
  readonly corrupt_lines: number;
  /** 文件读不了（EACCES 等）时的原因；读到了就没有这个键。 */
  readonly error?: string;
}

/** 一次归档扫描：这条会话在所有归档分片里能找回来的事件 + 分片报告。 */
export interface SessionEventArchiveScan {
  readonly events: readonly ReadableSessionEvent[];
  readonly files: readonly SessionEventArchiveFileReport[];
  /** 归档目录绝对路径（副本根解析不到 ⇒ null：没地方可找）。 */
  readonly archiveDir: string | null;
}

/** 归档读回端口（与容量守门同一纪律：实例根目录是组合根的事，存储件不猜路径）。 */
export interface SessionEventArchiveReader {
  readForSession(sessionId: string, instanceId: ProjectInstanceId): SessionEventArchiveScan;
}

export type SessionEventArchiveStatus = 'recovered' | 'partial' | 'missing';

/**
 * 归档报告（读面显式携带 —— **不许空数组无提示**）：
 *   recovered = 归档行全部取回；partial = 取回一部分（损坏 / 被清理）；missing = 一行都没取回
 *   （归档文件不在了）。缺口按 `unreadable.seqs` 如实列出。
 */
export interface SessionEventArchiveReport {
  readonly status: SessionEventArchiveStatus;
  /** 从归档取回的事件条数。 */
  readonly archived_count: number;
  /** 取回范围（seq 闭区间）；一条都没取回 ⇒ null。 */
  readonly recovered: { readonly from_seq: number; readonly to_seq: number } | null;
  readonly files: readonly SessionEventArchiveFileReport[];
  readonly archive_dir: string | null;
  /** 期望存在（seq 连续：1..expected_max_seq）却既不在热表也不在归档的 seq —— 取不回的那些。 */
  readonly unreadable: { readonly count: number; readonly seqs: readonly number[] } | null;
  /** 期望的最大 seq（热表最大 seq / 会话摘要计数 / 归档最大 seq 三者取大）。 */
  readonly expected_max_seq: number | null;
}

/** 带报告的读（MCP / REST 读面用；窗口读 `readSessionEvents` 只取 events）。 */
export interface SessionEventsDetailedRead {
  readonly events: readonly ReadableSessionEvent[];
  /** null = 这条会话没碰过归档（头部无缺口）或本存储件没接读回端口。 */
  readonly archive: SessionEventArchiveReport | null;
}

/** 报告里最多列多少个取不回的 seq（count 永远是准确数，seqs 只是样本）。 */
export const SESSION_EVENT_ARCHIVE_UNREADABLE_SEQ_CAP = 100;
/** 归档分片文件名（`session-events-YYYYMM.jsonl`，与 session-event-archive.ts 的命名同口径）。 */
const SESSION_EVENT_ARCHIVE_FILE_PATTERN = /^session-events-\d{6}\.jsonl$/;

/** 解析出的一条归档事件（行内 payload 的最小合法形状）。 */
export interface ParsedArchivedEvent {
  readonly sessionId: string;
  readonly seq: number;
  readonly type: string;
  readonly payload: unknown;
  readonly createdAt: number;
}

function parseArchivedEvent(value: unknown): ParsedArchivedEvent | null {
  if (!value || typeof value !== 'object') return null;
  const line = value as { kind?: unknown; payload?: unknown };
  if (line.kind !== SESSION_EVENT_ARCHIVE_KIND) return null;
  const payload = line.payload as Partial<SessionEventArchivePayload> | null | undefined;
  if (!payload || typeof payload !== 'object') return null;
  if (typeof payload.sessionId !== 'string' || payload.sessionId.length === 0) return null;
  if (typeof payload.seq !== 'number' || !Number.isSafeInteger(payload.seq) || payload.seq < 1) return null;
  if (typeof payload.type !== 'string') return null;
  if (typeof payload.createdAt !== 'number' || !Number.isFinite(payload.createdAt)) return null;
  return {
    sessionId: payload.sessionId,
    seq: payload.seq,
    type: payload.type,
    payload: payload.payload,
    createdAt: payload.createdAt,
  };
}

/**
 * 解析一段归档文本（纯函数，零 IO）：每个非空行一条 JSON；`kind` 是归档事件且形状合法 ⇒ 取回，
 * JSON 坏了 / 是归档事件但形状不对 ⇒ 计入 corruptLines（这些行的事件取不回）；
 * 别的 kind（将来扩展）⇒ 不算损坏，跳过。
 */
export function parseSessionEventArchiveText(text: string): {
  readonly events: readonly ParsedArchivedEvent[];
  readonly lines: number;
  readonly corruptLines: number;
} {
  const events: ParsedArchivedEvent[] = [];
  let lines = 0;
  let corruptLines = 0;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.length === 0) continue;
    lines += 1;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      corruptLines += 1;
      continue;
    }
    const looksLikeArchiveEvent =
      !!value && typeof value === 'object' && (value as { kind?: unknown }).kind === SESSION_EVENT_ARCHIVE_KIND;
    const event = parseArchivedEvent(value);
    if (event) events.push(event);
    else if (looksLikeArchiveEvent) corruptLines += 1;
  }
  return { events, lines, corruptLines };
}

/** 读面的有效 limit（与 DAO 的 clampLimit 同口径：缺省 50，收紧到 [1, 200]）。 */
export function effectiveSessionEventWindowLimit(limit: number | undefined): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) return 50;
  return Math.max(1, Math.min(Math.floor(limit), 200));
}

/**
 * 把归档行并进窗口（纯函数）：**既有排序 / 分页语义不变** —— 窗口仍是「seq < beforeSeq 的最新 limit 条」。
 *   归档行只会比热表行更老（护栏搬的是最老的），所以只在热表不足 limit 条时从归档补最新的那几条。
 */
export function mergeArchivedIntoWindow(
  hot: readonly ReadableSessionEvent[],
  archived: readonly ReadableSessionEvent[],
  options: { readonly beforeSeq?: number; readonly limit?: number }
): ReadableSessionEvent[] {
  const limit = effectiveSessionEventWindowLimit(options.limit);
  if (hot.length >= limit || archived.length === 0) return hot.slice();
  const beforeSeq =
    typeof options.beforeSeq === 'number' && Number.isFinite(options.beforeSeq)
      ? Math.floor(options.beforeSeq)
      : null;
  const hotSeqs = new Set(hot.map((event) => event.seq));
  const fill = archived
    .filter((event) => !hotSeqs.has(event.seq) && (beforeSeq === null || event.seq < beforeSeq))
    .slice(-(limit - hot.length));
  return [...fill, ...hot].sort((a, b) => a.seq - b.seq);
}

/**
 * 归档报告（纯函数）：把「期望存在的 seq（1..expectedMax）」减去「热表有的 ∪ 归档取回的」，
 *   剩下的就是取不回的；有归档行且没缺口 = recovered，有归档行但有缺口 = partial，
 *   一行都没取回但有缺口 = missing（归档文件被清理 / 从未落盘）。两者皆无 ⇒ null（没什么可报）。
 */
export function buildSessionEventArchiveReport(input: {
  readonly scan: SessionEventArchiveScan;
  readonly hotSeqs: ReadonlySet<number>;
  readonly expectedMax: number;
}): SessionEventArchiveReport | null {
  let archivedMin = 0;
  let archivedMax = 0;
  const have = new Set<number>(input.hotSeqs);
  for (const event of input.scan.events) {
    have.add(event.seq);
    if (archivedMin === 0 || event.seq < archivedMin) archivedMin = event.seq;
    if (event.seq > archivedMax) archivedMax = event.seq;
  }
  const archivedCount = input.scan.events.length;
  const expectedMax = Math.max(0, Math.floor(input.expectedMax), archivedMax);
  const missing: number[] = [];
  for (let seq = 1; seq <= expectedMax; seq += 1) {
    if (!have.has(seq)) missing.push(seq);
  }
  if (archivedCount === 0 && missing.length === 0) return null;
  return {
    status: archivedCount > 0 ? (missing.length > 0 ? 'partial' : 'recovered') : 'missing',
    archived_count: archivedCount,
    recovered: archivedCount > 0 ? { from_seq: archivedMin, to_seq: archivedMax } : null,
    files: input.scan.files,
    archive_dir: input.scan.archiveDir,
    unreadable:
      missing.length > 0
        ? { count: missing.length, seqs: missing.slice(0, SESSION_EVENT_ARCHIVE_UNREADABLE_SEQ_CAP) }
        : null,
    expected_max_seq: expectedMax > 0 ? expectedMax : null,
  };
}

/**
 * node 侧归档读回件：扫副本根下 `.stratix/history/session-events-YYYYMM.jsonl` 的**全部分片**
 *   （同一会话的事件可能跨月落在不同分片），只取这条会话的行（seq 正序）。
 *   why 读全部分片而不记索引：归档是 append-only 账本，索引是第二份真相（会漂）；分片数按月有界。
 *   读不了的文件如实记在 files[].error 里；目录都读不了 ⇒ 记一条目录级的 error 条目。
 */
export function createNodeSessionEventArchiveReader(deps: {
  readonly resolveInstanceRoot: (instanceId: ProjectInstanceId) => string | undefined;
}): SessionEventArchiveReader {
  return {
    readForSession(sessionId, instanceId) {
      const root = deps.resolveInstanceRoot(instanceId);
      // 副本根解析不到 ⇒ 没地方可找：如实回空（archiveDir=null），不猜路径（与守门同一纪律）。
      if (!root) return { events: [], files: [], archiveDir: null };
      const dir = path.join(root, '.stratix', 'history');
      const events: ReadableSessionEvent[] = [];
      const files: SessionEventArchiveFileReport[] = [];
      let names: string[];
      try {
        names = existsSync(dir)
          ? readdirSync(dir).filter((name) => SESSION_EVENT_ARCHIVE_FILE_PATTERN.test(name)).sort()
          : [];
      } catch (error) {
        files.push({
          path: '.stratix/history/',
          lines: 0,
          corrupt_lines: 0,
          error: error instanceof Error ? error.message : String(error),
        });
        return { events, files, archiveDir: dir };
      }
      for (const name of names) {
        const relative = `.stratix/history/${name}`;
        let text: string;
        try {
          text = readFileSync(path.join(dir, name), 'utf8');
        } catch (error) {
          files.push({
            path: relative,
            lines: 0,
            corrupt_lines: 0,
            error: error instanceof Error ? error.message : String(error),
          });
          continue;
        }
        const parsed = parseSessionEventArchiveText(text);
        files.push({ path: relative, lines: parsed.lines, corrupt_lines: parsed.corruptLines });
        for (const event of parsed.events) {
          if (event.sessionId !== sessionId) continue;
          events.push({
            sessionId: event.sessionId,
            seq: event.seq,
            type: event.type,
            payload: event.payload,
            createdAt: event.createdAt,
            archived: true,
          });
        }
      }
      events.sort((a, b) => a.seq - b.seq);
      return { events, files, archiveDir: dir };
    },
  };
}

/** 持久化行 → core 视图（archived 标记透传；热表行与改动前逐字同形）。 */
export function toReadableSessionEventView(row: ReadableSessionEvent): ArchiveTaggedSessionEventView {
  return { ...toSessionEventView(row), ...(row.archived === true ? { archived: true as const } : {}) };
}

/** 存储件的创建参数。 */
export interface ServiceStorageOptions {
  /**
   * 数据目录（库文件所在处）。缺省 = 沿用进程内已初始化的库单例；
   * 给出 = 用它初始化（单例已存在时该次调用不生效 —— 单例只开一次，不重复开库）。
   */
  readonly dataDir?: string;
  /** 日志口（落库被拒 / 失败各记一行）。缺省 = console.warn。 */
  readonly logger?: (line: string) => void;
  /**
   * 会话事件的**容量守门**（可选；@since v3.3，task_205 / M2-08）——
   *   追加一条事件后调一次：按副本口径判容量，超限则滚动归档最老的事件到 `history/`。
   *
   * why 是注入口而不是存储件自己造：归档要**实例根目录**（`.stratix/history` 在副本根下），
   *   那是组合根（知道实例注册表）的事 —— 存储件不该自己猜路径。
   * 缺省 = 不归档（缺省即缺省范式：单测与嵌入式用法不写文件）。
   */
  readonly sessionEventGuard?: SessionEventCapacityGuard;
  /**
   * 会话事件的**归档读回**（可选；@since task_1798406605886_1）—— 与守门件成对：守门把最老的事件
   *   搬进 `history/`，读回件把它们落回读面。why 是注入口：与守门同一条纪律（实例根目录归组合根）。
   *   缺省 = 不读回（与改动前逐字一致：只有热表行）。
   */
  readonly sessionEventArchive?: SessionEventArchiveReader;
  /**
   * 任务账本投影（SAC 域一 L1）：任务落库成功后 best-effort 重渲染 `<dataDir>/ledger/tasks/<id>.md`。
   * 缺省 = dataDir 给了就起（`<dataDir>/ledger`，owner 已定 dataDir 不进 git）；`false` = 显式关
   * （单测 / 不想要投影的嵌入式用法）；显式注入（测试打桩）优先于缺省构造。
   */
  readonly ledger?: LedgerProjectionService | false;
}

// ============================================================================
// 守卫（从 Electron main 的 IPC 校验层迁来 —— 同一口径，坏形状一律拒）
// ============================================================================

/**
 * 一行坏形状的说明（null = 形状没问题）。
 *
 * why 导出（@since task_158）：写 API 路由（service/storage-write-routes.ts）要在**落库前**
 *   先判形状 —— 否则存储件只会记一行警告就返回，路由会回 200「写成功」= 假装成功（铁律 4）。
 */
export type GuardResult = string | null;

function guardCharacterId(value: unknown): GuardResult {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_CHARACTER_ID_LEN) {
    return 'bad characterId';
  }
  return null;
}

function guardTimestamp(value: unknown): GuardResult {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'bad timestamp';
  return null;
}

function guardOptionalTimestamp(value: unknown): GuardResult {
  if (value == null) return null;
  return guardTimestamp(value);
}

/**
 * 任务快照守卫：与 Electron main 的 game:saveTask 校验同构（含成果物 JSON 可解析）。
 *
 * why 导出（@since task_158）：写 API 路由要复用它（同一口径，见 guardChatMessage）。
 */
export function guardTaskRecord(record: PersistedTaskRecord): GuardResult {
  if (typeof record?.id !== 'string' || record.id.length === 0 || record.id.length > MAX_TASK_ID_LEN) {
    return 'bad id';
  }
  const characterId = guardCharacterId(record.characterId);
  if (characterId) return characterId;
  if (typeof record.prompt !== 'string' || record.prompt.length === 0 || record.prompt.length > MAX_CONTENT_LEN) {
    return 'bad prompt';
  }
  if (
    typeof record.status !== 'string' ||
    !(PERSISTED_TASK_STATUSES as readonly string[]).includes(record.status)
  ) {
    return `bad status: ${String(record?.status)}`;
  }
  if (typeof record.output !== 'string' || record.output.length > MAX_CONTENT_LEN) return 'bad output';
  const createdAt = guardTimestamp(record.createdAt);
  if (createdAt) return createdAt;
  const startedAt = guardOptionalTimestamp(record.startedAt);
  if (startedAt) return startedAt;
  const endedAt = guardOptionalTimestamp(record.endedAt);
  if (endedAt) return endedAt;
  if (record.artifacts != null) {
    if (typeof record.artifacts !== 'string' || record.artifacts.length > MAX_ARTIFACTS_LEN) {
      return 'bad artifacts';
    }
    try {
      JSON.parse(record.artifacts);
    } catch {
      return 'bad artifacts (not JSON)';
    }
  }
  if (record.plan != null && (typeof record.plan !== 'string' || record.plan.length > MAX_CONTENT_LEN)) {
    return 'bad plan';
  }
  if (record.pipelineId != null && (typeof record.pipelineId !== 'string' || record.pipelineId.length > MAX_CHARACTER_ID_LEN)) {
    return 'bad pipelineId';
  }
  if (record.missionId != null && (typeof record.missionId !== 'string' || record.missionId.length > MAX_CHARACTER_ID_LEN)) {
    return 'bad missionId';
  }
  // 副本归属（@since task_161）：带了归属就得是**像样的归属** ——
  //   非串 / 空串 / 超长一律 400，不静默洗成 NULL（洗掉 = 归属丢了却没人知道，
  //   那正是「任务行永远落 NULL」这个病本身）。
  //   why 空串也要拒：instance_id 落 '' 时，读口的 COALESCE(instance_id, 'wsp_sandbox')
  //   只替 NULL、不替 '' ⇒ 那行对**任何**副本都不可见（比 NULL 更糟：NULL = 未归属 = 沙盒可见）。
  if (record.instanceId != null) {
    if (
      typeof record.instanceId !== 'string' ||
      record.instanceId.length === 0 ||
      record.instanceId.length > MAX_INSTANCE_ID_LEN
    ) {
      return 'bad instanceId';
    }
  }
  if (record.idempotencyKey != null
    && (typeof record.idempotencyKey !== 'string'
      || record.idempotencyKey.length === 0
      || record.idempotencyKey.length > 200)) {
    return 'bad idempotencyKey';
  }
  if (record.driver != null
    && (typeof record.driver !== 'string'
      || record.driver.length === 0
      || record.driver.length > 100)) {
    return 'bad driver';
  }
  return null;
}

/**
 * 对话消息守卫：与 Electron main 的 game:saveChatMessage 校验同构。
 *
 * why 导出（@since task_158）：写 API 路由要复用它（路由与存储件同一口径 ——
 *   改一处必须同步另一处的漂移是真实事故源）。
 */
export function guardChatMessage(message: ChatPersistInput): GuardResult {
  const characterId = guardCharacterId(message.characterId);
  if (characterId) return characterId;
  if (typeof message.role !== 'string' || !(PERSISTED_CHAT_ROLES as readonly string[]).includes(message.role)) {
    return `bad role: ${String(message?.role)}`;
  }
  if (typeof message.text !== 'string' || message.text.length === 0 || message.text.length > MAX_CONTENT_LEN) {
    return 'bad content';
  }
  if (
    message.sessionRef != null &&
    (typeof message.sessionRef !== 'string' || message.sessionRef.length > MAX_EXTERNAL_SESSION_ID_LEN)
  ) {
    return 'bad sessionRef';
  }
  return null;
}

/**
 * 角色档案守卫（@since mission_228 S1）：坏形状一律拒（不写库 + 记一行警告）。
 *
 * why 只判**形状**不判业务：名字长度 / 等级曲线 / 建档合法性那些真相在 core
 *   （profile.ts），存储件不该重判一遍（否则两处口径必然漂移 —— 见本文件禁止事项第 1 条）。
 *   这里只挡「会让 CHECK 约束炸库 / 会让读侧解不出视图」的脏行：
 *   - id / name 为空 ⇒ 读侧 `recordToCharacterView` 判脏数据返回 null（写了也读不回来）；
 *   - level / exp / createdAt 非有限数 ⇒ 落库后是脏数值；
 *   - instanceId 空串 ⇒ 读口 `COALESCE(instance_id, 'wsp_sandbox')` 只替 NULL 不替 ''，
 *     那行对**任何**副本都不可见（比 NULL 更糟），与任务行的 `bad instanceId` 同一口径。
 */
export function guardCharacterRecord(record: PersistedCharacterRecord): GuardResult {
  const characterId = guardCharacterId(record?.id);
  if (characterId) return characterId;
  if (typeof record.name !== 'string' || record.name.length === 0) return 'bad name';
  if (typeof record.persona !== 'string' || record.persona.length > MAX_CONTENT_LEN) {
    return 'bad persona';
  }
  if (typeof record.level !== 'number' || !Number.isFinite(record.level)) return 'bad level';
  if (typeof record.exp !== 'number' || !Number.isFinite(record.exp)) return 'bad exp';
  if (typeof record.contextEnabled !== 'boolean') return 'bad contextEnabled';
  const createdAt = guardTimestamp(record.createdAt);
  if (createdAt) return createdAt;
  if (
    record.appearanceJson != null &&
    (typeof record.appearanceJson !== 'string' || record.appearanceJson.length > MAX_ARTIFACTS_LEN)
  ) {
    return 'bad appearanceJson';
  }
  if (record.agentKind != null && typeof record.agentKind !== 'string') return 'bad agentKind';
  if (record.bodyType != null && typeof record.bodyType !== 'string') return 'bad bodyType';
  if (record.skinId != null && typeof record.skinId !== 'string') return 'bad skinId';
  if (record.externalSessionId != null && typeof record.externalSessionId !== 'string') {
    return 'bad externalSessionId';
  }
  if (record.instanceId != null) {
    if (
      typeof record.instanceId !== 'string' ||
      record.instanceId.length === 0 ||
      record.instanceId.length > MAX_INSTANCE_ID_LEN
    ) {
      return 'bad instanceId';
    }
  }
  return null;
}

/**
 * 经验事件守卫：与 Electron main 的 game:saveExpEvent 校验同构（level 语义收敛在一处）。
 *
 * why 导出（@since task_158）：写 API 路由要复用它（同一口径，见 guardChatMessage）。
 */
export function guardExpEvent(insert: StratixExpEventInsert): GuardResult {
  const characterId = guardCharacterId(insert.characterId);
  if (characterId) return characterId;
  if (typeof insert.delta !== 'number' || !Number.isInteger(insert.delta) || insert.delta < 0) return 'bad delta';
  if (
    typeof insert.reason !== 'string' ||
    !(PERSISTED_EXP_EVENT_REASONS as readonly string[]).includes(insert.reason)
  ) {
    return `bad reason: ${String(insert?.reason)}`;
  }
  const isLevelUp = insert.reason === 'level_up';
  if (isLevelUp && (typeof insert.level !== 'number' || !Number.isInteger(insert.level) || insert.level < 1)) {
    return 'bad level';
  }
  if (!isLevelUp && insert.level != null) return 'level only allowed on level_up rows';
  return guardTimestamp(insert.createdAt);
}

// ============================================================================
// 读口（与 DAO 同源）
// ============================================================================

/**
 * 从库里读任务输出全文（纯读；表不存在 / 查询失败由调用方兜底）。
 *
 * why 单独成函数：MCP 侧（同进程直读，见 mcp/context.ts）与读 API 两条路共用同一句 SQL，
 *   不各写一份（改一处必须同步另一处的漂移是真实事故源）。
 */
/**
 * 手动摆位的形状守卫（@since mission_102）。
 *
 * why 词表外的 scope 一律拒：摆位作用域只有 unit / building 两种，
 *   塞第三种就是在编造一个不存在的摆位（读口会把它整条丢掉 ⇒ 静默丢数据）。
 * why 坐标必须是有限数：NaN / Infinity 落进库里就是一条「站位在宇宙尽头」的行，
 *   投影读出来会把角色放丢。
 *
 * @returns 形状问题的说明；null = 形状没问题。
 */
export function guardManualPlacement(placement: ManualPlacementRecord): GuardResult {
  const scope = String(placement?.scope ?? '');
  if (!MANUAL_PLACEMENT_SCOPES.includes(scope as ManualPlacementRecord['scope'])) {
    return `未知的摆位作用域：${scope || '(空)'}`;
  }
  const targetId = String(placement?.targetId ?? '');
  if (targetId.length === 0) return '摆位缺少目标 id';
  if (targetId.length > MAX_CHARACTER_ID_LEN) return `摆位目标 id 过长（上限 ${MAX_CHARACTER_ID_LEN}）`;
  if (!Number.isFinite(placement?.x) || !Number.isFinite(placement?.y)) {
    return '摆位坐标必须是有限数';
  }
  if (!Number.isFinite(placement?.at)) return '摆位缺少合法的时刻';
  return null;
}

export function readTaskOutputFromDb(db: SqliteDatabaseLike, taskId: string): string | null {  const row = db
    .prepare('SELECT output FROM character_tasks WHERE id = ?')
    .get(taskId) as { output?: string } | undefined;
  const output = row?.output;
  return typeof output === 'string' && output.length > 0 ? output : null;
}

// ============================================================================
// 工厂
// ============================================================================

/**
 * 造一个 service 侧的存储件（开库 + 三个落库点 + 读口）。
 *
 * 开库语义：`initializeDatabase` 是**进程内单例**（谁先 initialize 谁持有连接）——
 *   给出 dataDir 时用它初始化（单例已存在则不生效，不重复开同一个文件）；
 *   缺省时沿用进程内已初始化的单例（未初始化则按库默认目录初始化）。
 *
 * 三张表的建表 / 兜底（ensure*）在创建时各跑一次：DAO 自立兜底（幂等），
 *   老库缺列 / 缺表也能直接用 —— 落库路径不依赖库是新建的还是迁移来的。
 */
export async function createServiceStorage(options: ServiceStorageOptions = {}): Promise<ServiceStorage> {
  const logger = options.logger ?? ((line: string): void => console.warn(line));

  await initializeDatabase(options.dataDir ? { dataDir: options.dataDir } : undefined);
  const db = getDatabase().getDatabase() as unknown as SqliteDatabaseLike;

  // 三张表就位（幂等）：character_tasks / character_chat_messages / exp_events。
  ensureCharacterTasksTable(db);
  ensureCharacterChatMessagesTable(db);
  ensureExpEventsTable(db);
  // 会话两张表就位（幂等，task_092）：sessions（摘要快照）/ session_events（事件流）。
  ensureSessionsTable(db);
  ensureSessionEventsTable(db);
  // 任务时间线就位（幂等，task-214 契约增补④）：task_timeline（append-only、按天分区）。
  ensureTaskTimelineTable(db);
  // 手动摆位就位（幂等，mission_102）：manual_placements（用户手动摆的位 ⇒ 压过投影）。
  ensureManualPlacementsTable(db);

  // ===== 任务账本投影（SAC 域一 L1）=====
  // 显式注入优先（测试打桩）；缺省 dataDir 给了就起（<dataDir>/ledger）；false = 显式关。
  // why 挂在这里：本模块是 SQLite 的唯一 owner，任务快照的全部写路径（相位快照 / 认领 strict 口 /
  //   门禁管线回写）都从下面两个口过 —— 接线点选已有写路径，不造重复事件。
  const ledger: LedgerProjectionService | null =
    options.ledger === false
      ? null
      : (options.ledger ??
        (options.dataDir
          ? createLedgerProjectionService({
              ledgerDir: path.join(options.dataDir, 'ledger'),
              db,
              logger,
            })
          : null));

  /** 投影同步 best-effort 口：syncTask 契约 no-throw，这里仍兜一层（异形态与落库失败分开记）。 */
  const syncLedgerProjection = (record: PersistedTaskRecord): void => {
    if (!ledger) return;
    try {
      // W3 分域：project = 行自带的 instanceId（缺省 undefined → 投影层落 default 域）。
      ledger.syncTask(ledgerTaskRowFromRecord(record), record.instanceId ?? undefined);
    } catch (error: unknown) {
      logger(
        `[ServiceStorage] 账本投影同步失败（${record.id}）：${error instanceof Error ? error.message : String(error)}`
      );
    }
  };

  const persistTask = (record: PersistedTaskRecord): void => {
    try {
      const problem = guardTaskRecord(record);
      if (problem) {
        logger(`[ServiceStorage] 任务落库被拒（${record?.id ?? 'unknown'}）：${problem}`);
        return;
      }
      upsertTask(db, record);
      // 账本投影（SAC 域一 L1）：**落库成功之后** best-effort 同步 —— fire-and-forget，
      //   投影失败只警告，绝不影响主事务（稳定性红线；syncTask 内部 no-throw，见其文件头）。
      syncLedgerProjection(record);
    } catch (error: unknown) {
      logger(
        `[ServiceStorage] 任务落库失败（${record?.id ?? 'unknown'}）：${error instanceof Error ? error.message : String(error)}`
      );
    }
  };

  // 时间线追加（task-214 契约增补④）：append-only —— 只 INSERT，没有改写口。
  //   失败只记日志：时间线漏一条不该让任务收尾失败（与 persistTask 的 best-effort 同一纪律）。
  const persistTimeline = (entry: TaskTimelineEntry): void => {
    try {
      // 包/配方版本随事件落库（task-214 §10-2）：写侧统一盖章（既有 payload 键一个不丢）。
      appendTaskTimelineEntry(db, withTimelineVersionFields(entry));
    } catch (error: unknown) {
      logger(
        `[ServiceStorage] 时间线追加失败（${entry?.taskId ?? 'unknown'}/${entry?.type ?? 'unknown'}）：${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
  };

  // 手动摆位落库（@since mission_102）：upsert（同一目标再摆一次 = 覆盖坐标）。
  //   坏形状拒入且只记一行警告（与 persistTask 同一纪律 —— 不假装写成功）。
  const persistManualPlacement = (placement: ManualPlacementRecord): void => {
    try {
      const problem = guardManualPlacement(placement);
      if (problem) {
        logger(
          `[ServiceStorage] 手动摆位落库被拒（${placement?.targetId ?? 'unknown'}）：${problem}`
        );
        return;
      }
      ensureManualPlacementsTable(db);
      upsertManualPlacements(db, [placement]);
    } catch (error: unknown) {
      logger(
        `[ServiceStorage] 手动摆位落库失败（${placement?.targetId ?? 'unknown'}）：${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
  };

  // 手动摆位读口（@since mission_102）：读面有界（DAO 侧钳位），失败按「空」处理
  //   （读失败不打断调用方 —— 与本文件既有读口同一口径）。
  const readManualPlacements = (options: {
    readonly scope?: ManualPlacementRecord['scope'];
    readonly instanceId?: ProjectInstanceId;
    readonly limit?: number;
    readonly offset?: number;
  } = {}): readonly PersistedManualPlacement[] => {
    try {
      return loadManualPlacements(db, options);
    } catch (error: unknown) {
      logger(`[ServiceStorage] 手动摆位读取失败：${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  };

  // 严格口（@since SAC A1）：认领的读-判-写在提交前调它 —— 抛错 = 没落上，认领作废。
  //   先写行，再把整库**原子**落盘（export → 临时文件 → rename；崩溃也不留半截文件），不等防抖保存。
  //   落盘能力按可选处理（与迁移脚本同一口径：原子优先；驱动没有这项能力 = 只写进了内存库）。
  const persistTaskStrict = (record: PersistedTaskRecord): void => {
    const problem = guardTaskRecord(record);
    if (problem) throw new Error(`任务落库被拒：${problem}`);
    upsertTask(db, record);
    (db as { saveAtomically?: () => void }).saveAtomically?.();
    // 投影同步在落盘之后（同一 fire-and-forget 口径）：认领路径抛出的异常是「没落上」的
    //   裁决信号，投影失败绝不能混进那个语义（syncLedgerProjection 内部自吞）。
    syncLedgerProjection(record);
  };

  const persistChatMessage = (message: ChatPersistInput): void => {
    try {
      const problem = guardChatMessage(message);
      if (problem) {
        logger(`[ServiceStorage] 消息落库被拒（${message?.characterId ?? 'unknown'}）：${problem}`);
        return;
      }
      insertChatMessage(db, {
        characterId: message.characterId,
        role: message.role,
        content: message.text,
        sessionRef: message.sessionRef ?? null,
        // 时间戳在本层统一盖章：user 与 assistant 的先后即调用先后（与渲染侧同一口径）。
        createdAt: Date.now(),
      });
    } catch (error: unknown) {
      logger(
        `[ServiceStorage] 消息落库失败（${message?.characterId ?? 'unknown'}）：${error instanceof Error ? error.message : String(error)}`
      );
    }
  };

  const persistExpEvent = (insert: StratixExpEventInsert): void => {
    try {
      const problem = guardExpEvent(insert);
      if (problem) {
        logger(`[ServiceStorage] 经验事件落库被拒（${insert?.characterId ?? 'unknown'}）：${problem}`);
        return;
      }
      // level_up 里程碑行的 delta 恒 0（语义收敛在一处 —— 与 Electron main 的 IPC 校验同口径）。
      insertExpEvent(db, insert.reason === 'level_up' ? { ...insert, delta: 0 } : insert);
    } catch (error: unknown) {
      logger(
        `[ServiceStorage] 经验事件落库失败（${insert?.characterId ?? 'unknown'}）：${error instanceof Error ? error.message : String(error)}`
      );
    }
  };

  const readTaskOutput = (taskId: string): string | null => {
    try {
      return readTaskOutputFromDb(db, taskId);
    } catch (error: unknown) {
      // 读失败按「没有全文」处理（绝不打断调用方 —— 与 MCP 侧同一口径）。
      logger(`[ServiceStorage] 任务全文读取失败（${taskId}）：${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  };

  const readChatMessages = (characterId: string, limit?: number): PersistedChatMessage[] => {
    try {
      return loadChatMessages(db, characterId, limit);
    } catch (error: unknown) {
      logger(
        `[ServiceStorage] 对话历史读取失败（${characterId}）：${error instanceof Error ? error.message : String(error)}`
      );
      return [];
    }
  };

  const readEarlierChatMessages = (
    characterId: string,
    beforeId: number,
    limit?: number
  ): PersistedChatMessage[] => {
    try {
      return loadEarlierChatMessages(db, characterId, beforeId, limit);
    } catch (error: unknown) {
      logger(
        `[ServiceStorage] 对话历史翻页读取失败（${characterId}/${beforeId}）：${error instanceof Error ? error.message : String(error)}`
      );
      return [];
    }
  };

  // ===== 读侧新四条（@since task_159_01，B 轨收尾：exp / task 的读也归 service）=====
  // why 复用 DAO 的现成查询（纯函数、接受 db）：不复制粘贴 SQL —— 改一处必须同步另一处的
  //   漂移是真实事故源（口径散成两份 = 同一个库两处读出不同的数）。
  // why 读失败**不**吞成空结果（与上面几条读口刻意不同）：这四条是 HTTP 读 API 的数据源，
  //   「读口炸了」与「库里没有」必须分得开 —— 前者回 500（铁律 4：不假装成功），
  //   后者才是空列表。上面几条之所以吞掉，是因为它们的消费方（MCP 上下文 / 会话面板）
  //   要的是「不打断调用方」的降级口径，不是本条读 API 的契约。
  const readTasks = (
    characterId: string,
    limit?: number,
    options: InstanceReadOptions = {}
  ): PersistedTaskRecord[] => {
    try {
      return loadRecentTasks(db, characterId, limit, options);
    } catch (error: unknown) {
      logger(
        `[ServiceStorage] 任务列表读取失败（${characterId}）：${error instanceof Error ? error.message : String(error)}`
      );
      throw error;
    }
  };

  const readTaskStats = (): PersistedTaskStatRow[] => {
    try {
      return aggregateTaskStatusCounts(db);
    } catch (error: unknown) {
      logger(`[ServiceStorage] 任务统计读取失败：${error instanceof Error ? error.message : String(error)}`);
      throw error;
    }
  };

  const readExpEvents = (characterId: string, sinceMs: number): PersistedExpEvent[] => {
    try {
      return loadExpEventsSince(db, characterId, sinceMs);
    } catch (error: unknown) {
      logger(
        `[ServiceStorage] 经验事件读取失败（${characterId}）：${error instanceof Error ? error.message : String(error)}`
      );
      throw error;
    }
  };

  const readGrowthOverview = (): PersistedActivityRow[] => {
    try {
      return aggregateCharacterActivity(db);
    } catch (error: unknown) {
      logger(`[ServiceStorage] 活跃度聚合读取失败：${error instanceof Error ? error.message : String(error)}`);
      throw error;
    }
  };

  // 会话读口（task_092）：摘要列表 + 事件流；失败按「空」处理（读失败不打断 client，
  // 与既有读口同一口径 —— 路由层拿不到数据时如实返回空列表，不编造内容）。
  const readSessions = (filter: SessionListFilter): PersistedSessionRecord[] => {
    try {
      return listSessionRecords(db, filter);
    } catch (error: unknown) {
      logger(
        `[ServiceStorage] 会话列表读取失败（${filter?.kind ?? 'all'}/${filter?.status ?? 'all'}）：${
          error instanceof Error ? error.message : String(error)
        }`
      );
      return [];
    }
  };

  // ── 会话事件归档读回（@since task_1798406605886_1 · SPEC m4）──────────────────────────
  //   事故：task_1798366969699_57 在途 run 的 event_count 1→16，读面回空数组 —— 最老行被容量护栏
  //   搬进 history/ 后没人读得回来。读回只在「热表头部有缺口（或热表空而摘要计数 > 0）」时才翻
  //   归档文件：没归档过的会话零文件 IO（闸门按缺口开，不按会话开）。
  //   向前读（readSessionEventsAfter）**故意不并归档行**：压缩取料若看见归档行会把它们再折一遍。
  const sessionEventArchive = options.sessionEventArchive ?? null;

  /** 会话在热表里的 seq 范围（lo / hi；没有行 ⇒ null）。 */
  const hotSeqRange = (sessionId: string): { lo: number | null; hi: number | null } => {
    const row = db
      .prepare(`SELECT MIN(seq) AS lo, MAX(seq) AS hi FROM session_events WHERE session_id = ?`)
      .get(sessionId) as { lo?: number | null; hi?: number | null } | undefined;
    return {
      lo: row?.lo === null || row?.lo === undefined ? null : Number(row.lo),
      hi: row?.hi === null || row?.hi === undefined ? null : Number(row.hi),
    };
  };

  /** 会话在热表里的全部 seq（头部有缺口时才调；每会话上限 512 行，有界）。 */
  const hotSeqSet = (sessionId: string): Set<number> => {
    const rows = db
      .prepare(`SELECT seq FROM session_events WHERE session_id = ? ORDER BY seq ASC`)
      .all(sessionId) as Array<{ seq?: number | null }>;
    return new Set(rows.map((row) => Number(row.seq)));
  };

  /** 会话摘要计数（sessions.event_count；seq 连续 ⇒ 它就是期望的最大 seq）。 */
  const summaryEventCount = (sessionId: string): number => {
    const row = db.prepare(`SELECT event_count AS n FROM ${SESSIONS_TABLE} WHERE id = ?`).get(sessionId) as {
      n?: number | null;
    } | undefined;
    return Number(row?.n ?? 0);
  };

  /**
   * 该不该翻归档、翻了拿到什么：头部无缺口 ⇒ null（零 IO）；有缺口 ⇒ 扫描结果 + 报告。
   *   归属口径与守门同一条（会话归属 ?? 默认沙盒）。
   */
  const consultSessionArchive = (
    sessionId: string,
    scopeInstanceId: ProjectInstanceId | null | undefined
  ): { scan: SessionEventArchiveScan; report: SessionEventArchiveReport | null } | null => {
    if (!sessionEventArchive) return null;
    const range = hotSeqRange(sessionId);
    const expectedMax = Math.max(range.hi ?? 0, summaryEventCount(sessionId));
    // 热表空：摘要计数 > 0 才可能有事件被整段搬走；热表非空：最老一行不是 seq 1 就是头部缺了。
    const hasHeadGap = range.lo === null ? expectedMax > 0 : range.lo > 1;
    if (!hasHeadGap) return null;
    const instanceId = lookupSessionInstanceId(db, sessionId) ?? DEFAULT_INSTANCE_ID;
    // 显式副本过滤与这条会话的归属不同 ⇒ 热表行本来就为空，归档行也不并（与 instanceScopeWhere
    //   同一口径：不串副本）。归档按会话归属落在它自己副本的 history/ 下，读回也只认那一处。
    if (scopeInstanceId !== undefined && scopeInstanceId !== null && scopeInstanceId !== instanceId) return null;
    let scan: SessionEventArchiveScan;
    try {
      scan = sessionEventArchive.readForSession(sessionId, instanceId);
    } catch (error: unknown) {
      // 读回炸了不许绑架读面：热表行照回，报告如实说归档没读成（与读口其余失败同一口径）。
      logger(
        `[ServiceStorage] 会话事件归档读取失败（${sessionId}）：${error instanceof Error ? error.message : String(error)}`
      );
      scan = { events: [], files: [], archiveDir: null };
    }
    return {
      scan,
      report: buildSessionEventArchiveReport({
        scan,
        hotSeqs: hotSeqSet(sessionId),
        expectedMax,
      }),
    };
  };

  const readHotSessionEvents = (sessionId: string, options: SessionEventPageOptions): ReadableSessionEvent[] => {
    try {
      return listSessionEvents(db, sessionId, options);
    } catch (error: unknown) {
      logger(
        `[ServiceStorage] 会话事件读取失败（${sessionId}）：${error instanceof Error ? error.message : String(error)}`
      );
      return [];
    }
  };

  // 窗口读：热表窗口已满 ⇒ 归档行只会更老、不在窗口内，连锁门查询都省掉（与改动前同一工作量）。
  const readSessionEvents = (
    sessionId: string,
    options: SessionEventPageOptions
  ): ReadableSessionEvent[] => {
    const hot = readHotSessionEvents(sessionId, options);
    if (!sessionEventArchive || hot.length >= effectiveSessionEventWindowLimit(options.limit)) return hot;
    const consulted = consultSessionArchive(sessionId, options.instanceId);
    if (!consulted) return hot;
    return mergeArchivedIntoWindow(hot, consulted.scan.events, options);
  };

  // 带报告的读：窗口 + 「已归档 / 归档路径 / 取回范围 / 取不回的 seq」（MCP / REST 读面用）。
  const readSessionEventsDetailed = (
    sessionId: string,
    options: SessionEventPageOptions = {}
  ): SessionEventsDetailedRead => {
    const hot = readHotSessionEvents(sessionId, options);
    const consulted = consultSessionArchive(sessionId, options.instanceId);
    if (!consulted) return { events: hot, archive: null };
    return {
      events: mergeArchivedIntoWindow(hot, consulted.scan.events, options),
      archive: consulted.report,
    };
  };

  // 只取报告（不并窗口）：读面在翻页之外单独要这一段时用。
  const readSessionEventArchive = (sessionId: string): SessionEventArchiveReport | null =>
    consultSessionArchive(sessionId, undefined)?.report ?? null;

  // 向前读（@since v3.48 / task_106）：长会话压缩取"要折的那一段"用 ——
  //   窗口口径（取最后 limit 条）得从最新往回翻页穿过整段历史（读量随会话长度增长）。
  const readSessionEventsAfter = (
    sessionId: string,
    afterSeq: number,
    limit: number
  ): PersistedSessionEvent[] => {
    try {
      return listSessionEventsFrom(db, sessionId, afterSeq, limit);
    } catch (error: unknown) {
      logger(
        `[ServiceStorage] 会话事件向前读取失败（${sessionId}）：${error instanceof Error ? error.message : String(error)}`
      );
      return [];
    }
  };

  // 会话写口（task_093）：摘要 upsert + 事件 append。失败只记一行警告
  // （会话域的可用性优先于历史完整性 —— 与其余三个写口同一口径）。
  const persistSession = (record: PersistedSessionRecord): void => {
    try {
      upsertSessionRecord(db, record);
    } catch (error: unknown) {
      logger(
        `[ServiceStorage] 会话摘要落库失败（${record?.id ?? 'unknown'}）：${error instanceof Error ? error.message : String(error)}`
      );
    }
  };

  const persistSessionEvent = (event: SessionEventInsert): void => {
    try {
      appendSessionEvent(db, event);
    } catch (error: unknown) {
      logger(
        `[ServiceStorage] 会话事件落库失败（${event?.sessionId ?? 'unknown'}/${event?.seq ?? '?'}）：${
          error instanceof Error ? error.message : String(error)
        }`
      );
      return;
    }
    // 容量守门（@since v3.3，task_205 / M2-08）：写完立刻判容量 —— 超限就把**最老**的
    //   那几行滚动归档到 `history/`（先落盘、后删行；守门内部保证次序）。
    //   why 在写口判：写入路径就是「触发点」（design §1.4 M2 行）。
    if (!options.sessionEventGuard) return;
    try {
      const outcome = options.sessionEventGuard.enforce({
        sessionId: event?.sessionId ?? '',
        instanceId: event?.instanceId ?? null,
      });
      if (outcome.archived > 0) {
        logger(
          `[ServiceStorage] 会话事件容量护栏：归档最老事件 ${outcome.archived} 条（${outcome.archivePath ?? '未知路径'}）`
        );
      } else if (outcome.reason) {
        logger(`[ServiceStorage] 会话事件容量护门未归档（${outcome.reason}）`);
      }
    } catch (error: unknown) {
      // 守门失败**不影响**事件落库（事件已经写进去了 —— 历史完整优先于容量整洁）。
      logger(
        `[ServiceStorage] 会话事件容量守门异常（事件已落库）：${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
  };

  // 角色删除 ⇒ 从属行随行清理（@since v3.3，task_205 / M2-08）：
  //   exp_events / unit_positions 无独立池 ⇒ 角色没了它们跟着没（一个事务，不留半截状态）。
  const deleteCharacter = (characterId: string): void => {
    try {
      const result = deleteCharacterCascade(db, [characterId]);
      // 返回即已落（task_1797199053322_1）：与 upsertCharacters 同一口径 —— 级联的手工事务
      //   （BEGIN/COMMIT 走 db.exec）不会触发 adapter 的同步落盘，补同一原子手势收掉防抖窗。
      (db as { saveAtomically?: () => void }).saveAtomically?.();
      logger(
        `[ServiceStorage] 角色 ${characterId} 已从落库侧清理（characters=${result.characters} exp_events=${result.expEvents} unit_positions=${result.unitPositions}）`
      );
    } catch (error: unknown) {
      logger(
        `[ServiceStorage] 角色 ${characterId} 的落库清理失败：${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
  };

  // 角色档案写穿口（@since mission_228 S1）：坏形状 / 超容量拒入且不抛。
  //   why 在存储件里做守门而不是让调用方自己判：调用方（组合根写穿包装）只管「把裁决好的
  //   视图交给存储」，坏形状与容量是**存储语义**，与本文件其余写口同一口径。
  const upsertCharacters = (records: readonly PersistedCharacterRecord[]): number => {
    if (records.length === 0) return 0;
    try {
      // 建表兜底（幂等）：老库缺表 / 缺列也能写 —— 与启动回写同一口径。
      ensureGameSaveTables(db);
      // 坏形状先筛（不写库 + 逐条记一行警告）；形状没问题的才进容量守门。
      const wellFormed: PersistedCharacterRecord[] = [];
      for (const record of records) {
        const problem = guardCharacterRecord(record);
        if (problem) {
          logger(`[ServiceStorage] 角色落库被拒（${record?.id ?? 'unknown'}）：${problem}`);
          continue;
        }
        wellFormed.push(record);
      }
      if (wellFormed.length === 0) return 0;

      const { accepted, rejected } = filterCharactersWithinCapacity(db, wellFormed);
      if (rejected.length > 0) {
        logger(
          `[ServiceStorage] 角色落库被拒（超容量上限，新行不入库）：${rejected.join(', ')}`
        );
      }
      if (accepted.length === 0) return 0;
      upsertCharacterRecords(db, accepted);
      // 返回即已落（task_1797199053322_1，真异步落盘的修复）：驱动是 sql.js 内存适配器
      //   （sqlite-adapter.ts），每次 stmt.run 只 scheduleSave() 标脏 + 100ms 防抖落盘 ——
      //   命令返回时内存库可见，磁盘文件却要等防抖窗（实测 ~103ms 可见，R3 观察到 105ms）。
      //   「命令返回时库已落」承诺的是磁盘：这里照 `persistTaskStrict` 的同一手势补**原子落盘**
      //   （saveAtomically：export → 临时文件 → rename，POSIX rename 原子替换，崩溃不留半截文件），
      //   把防抖窗口从写穿路径上收掉。能力按可选处理（与 persistTaskStrict 同一口径）：
      //   驱动没有这项能力 = 只写进了内存库。
      (db as { saveAtomically?: () => void }).saveAtomically?.();
      return accepted.length;
    } catch (error: unknown) {
      logger(
        `[ServiceStorage] 角色落库失败（不影响业务回路）：${
          error instanceof Error ? error.message : String(error)
        }`
      );
      return 0;
    }
  };

  return {
    persistTask,
    persistTaskStrict,
    // 旁路写点的投影补口（SAC FIX6 · L1-M1）：闭包内部在未起投影时空转，恒可给。
    syncTaskProjection: syncLedgerProjection,
    persistChatMessage,
    persistExpEvent,
    // 时间线追加（task-214 契约增补④）：append-only、按天分区。
    persistTimeline,
    // 手动摆位（mission_102）：落库 = 事实；读口喂 worldAt(t) 的投影输入。
    persistManualPlacement,
    loadManualPlacements: readManualPlacements,
    readTaskOutput,
    loadChatMessages: readChatMessages,
    loadEarlierChatMessages: readEarlierChatMessages,
    loadTasks: readTasks,
    loadTaskStats: readTaskStats,
    loadExpEvents: readExpEvents,
    loadGrowthOverview: readGrowthOverview,
    readSessions: readSessions,
    readSessionEvents: readSessionEvents,
    readSessionEventsDetailed: readSessionEventsDetailed,
    readSessionEventArchive: readSessionEventArchive,
    readSessionEventsAfter: readSessionEventsAfter,
    persistSession,
    persistSessionEvent,
    deleteCharacter,
    upsertCharacters,
  };
}
