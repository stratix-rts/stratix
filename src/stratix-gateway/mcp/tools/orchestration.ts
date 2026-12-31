/**
 * 文件职责：编排原语四件 MCP 工具（@since task_1797327504494_37 · v1.64）——
 *   `stratix_task_events`（终态事件非阻塞清单）/ `stratix_delivery_merge`（门禁证据齐了才并回）、
 *   `stratix_release_deploy`（重启本实例 + health.commit 核对）、`stratix_escalate_report`
 *   （事件向副驾 / 人类通道的受控投递 + 留痕）。
 * 输入：调用方参数（task_ids / instance / cursor / limit / task_id / expected_commit / event /
 *   level / context；merge 的 rescue / merge_failed / supersede / dry_run /
 *   review_override + review_evidence）与 host 端口（taskResults / mergeDelivery / releaseDeploy / dataDir）。
 * 输出：统一信封回执（ok.data）或 McpToolError（失败信封）。
 * 禁止事项：
 *   1. 新增错误码 —— 附录 A 总表是关死的（§5.4：实现与规范同单），本单复用既有码，
 *      新语义走 message + hint + details 说清楚；
 *   2. 在工具层另写门禁判据 —— 门禁证据核对只**读**信封里的现成结论（g2 / verification），
 *      不重新跑 typecheck / jest（那是 G2 门禁自己的事，重跑就把工具变成门禁的平行宇宙）；
 *   3. 合并 / 发版失败的现场不清洗 —— 错误信封如实带死因与现场，不自动重试、不静默回滚
 *      （failed_is_truth）；
 *   4. 审计不记就不算落账 —— discard 同款纪律（审计 append-only ≤500 行滚动、进程内 promise
 *      链串行化）；git 合并 / 发版这类**不可回退**的世界动作（动作已发生）只补记不拦；
 *      纯落盘写口（escalate）仍守「账本先写、审计记不上⇒账本回退」；
 *   5. 不预置 DAG 模板 / 角色流水线 —— 本单只给编排原语，怎么串是调用方（DAG runner）的事。
 *
 * review_override · 假红裁决通道（@since task_1798569526236_40，续 task_1798567595020_35 · R2）：
 *   资格门把 verification_failed 列入显式拒绝（②失败码名单 / ③红证据），而**验收命令自身的缺陷**
 *   也会产出同一个码（实证 task_1798565207495_26）—— 好交付被拒后只能整轮 R2 零内容重交付。
 *   override 给父会话一条**显式、留痕、窄口**的强开通道：只开 verification_failed 形态那一支
 *   （任务失败码与红证据原因都必须是它），其余失败码 / 快照成形 / 落盘侧守卫一条不放宽；
 *   **叠加在 supersede 快速放行道之上**（同一工具的独立入参；与 supersede / rescue / merge_failed
 *   互斥，同给 ⇒ invalid_arguments，照 supersede 先例）；不给 override 时行为逐字不变。
 *   留痕三处（回执键 / 台账 reviewOverride 附加键 / mission checkpoint）+ 落盘侧一行进程日志。
 *
 * @since task_1797327504494_37
 */

import { promises as fs } from 'fs';
import path from 'path';

import { overwriteDeliveryLineageEvidence } from '../../../app/services/task-service';
import {
  FAILED_ABORT_EXEMPT_FAILURE_CODES,
  failedDeliveryState,
} from '../../../core/mission';
import type { TaskResultService } from '../../../app/services/task-result';
import { inInstanceScope } from '../../../core/project/entity-scope';
import { DEFAULT_INSTANCE_ID } from '../../../core/types';
import {
  DELIVERY_HEAD_TIP_DIVERGED_ERROR_CODE,
  DELIVERY_HEAD_TIP_REGUIDE,
  type DeliveryHeadTipVerdict,
  type DeliveryReviewOverrideEvidence,
} from '../../service/delivery-merge-node';
import {
  countCodePoints,
  optionalBoolean,
  optionalInteger,
  optionalObject,
  optionalString,
  optionalStringArray,
  requireString,
} from '../args';
import { McpToolError, ok, toToolResult } from '../envelope';
import type { McpHost, ToolSpec } from '../types';

// 交付合并台账只读读口（@since mission_1797805713196_13）—— failed 窄门要拿台账里的既有账目
//   做幂等判定（同 taskId 已有 merged 账目 ⇒ 不重发动作、不重记账）。
import { readDeliveryMergeLedger } from './delivery-merge-ledger';
// failed 留交付的**正门默认档**小件（@since task_1797989670548_3）：直调默认档的回执来源键、
//   台账终态附加键、未成形交付的可读拒收文案、并回成功的 checkpoint 自动留痕。
import {
  DELIVERED_FROM_FAILED_SOURCE,
  LEDGER_DELIVERED_FROM_FAILED_KEY,
  noteFailedMergeCheckpoint,
  quoteUnformedDeliveryHint,
  quoteUnformedDeliveryRejection,
} from './delivery-merge-failed-default';

// supersede 快速放行道（@since task_1798560169407_3）的收编证据复算件：探针与纯函数都是
//   delivery-convergence.ts 的既有出口（stratix_unmerged_deliveries 同一套 Ecology ——
//   判定口径只此一份，这里只取数复算，不重写判定）；仓库根取数口也是同款（登记处按需读）。
import {
  computeAdoptionEvidence,
  createGitAdoptionProbe,
  readWorkspaceSourceRoots,
} from './delivery-convergence';

// 调用方身份取法（@since task_1797399499333_14）：「driver 入参 → 端点缺省」共用同一份实现
//   （tools/driver-identity.ts；stratix_dispatch_policy_* 两件也用它 —— 判法只此一份）。
import { CALLER_DRIVER_ARG_PROPERTY, resolveCallerDriver } from './driver-identity';
// 纯报告豁免交付的并回重 settle（m30-R2 · task_1797884477841_3）：并回**成功**（merged /
//   already_merged，回执落定之后）对交付挂的编组任务跑一次豁免重评 —— 判据与留痕口径只此一份。
import { settleExemptDeliveriesOnMerge } from './mission-exempt-settle';
import { authorizeDriver } from './pull';

/** 合并审计账本文件名（`<dataDir>/` 下；append-only，500 行滚动）。 */
export const DELIVERY_MERGES_AUDIT_FILE_NAME = 'delivery-merges-audit.jsonl';
/** 发版审计账本文件名（`<dataDir>/` 下；append-only，500 行滚动）。 */
export const RELEASE_DEPLOYS_AUDIT_FILE_NAME = 'release-deploys-audit.jsonl';
/** 升级台账文件名（`<dataDir>/` 下；append-only，500 行滚动）。 */
export const ESCALATIONS_LEDGER_FILE_NAME = 'escalations.jsonl';
/** 升级审计账本文件名（`<dataDir>/` 下；append-only，500 行滚动）。 */
export const ESCALATIONS_AUDIT_FILE_NAME = 'escalations-audit.jsonl';

/** 审计账本滚动上限行数（与 discard 审计同口径）。 */
export const ORCHESTRATION_AUDIT_MAX_LINES = 500;
/** 事件清单单页上限（与 task_list 同口径）。 */
const MAX_TASK_EVENTS_LIMIT = 100;
const DEFAULT_TASK_EVENTS_LIMIT = 20;
/** 升级 context 的码点上限（契约里的长度上限一律按码点算）。 */
export const MAX_ESCALATION_CONTEXT_CODE_POINTS = 500;

/** 合并审计的一行（jsonl；世界动作已发生后补记，审计记不上不拦动作）。 */
export interface DeliveryMergeAuditLine {
  readonly kind: 'delivery_merge';
  readonly at: number;
  /** 调用方自称（driver 身份；审计留痕，不构成信任）。 */
  readonly actor: string;
  readonly taskId: string;
  readonly branch: string;
  readonly baseCommit: string;
  readonly mergeCommit: string | null;
  readonly outcome: 'merged' | 'already_merged' | 'dirty_tree' | 'failed' | 'superseded';
}

/** 发版审计的一行（jsonl；世界动作已发生后补记，审计记不上不拦动作）。 */
export interface ReleaseDeployAuditLine {
  readonly kind: 'release_deploy';
  readonly at: number;
  readonly actor: string;
  readonly expectedCommit: string | null;
  readonly observedCommit: string | null;
  readonly restarted: boolean;
  readonly outcome: 'deployed' | 'verify_only' | 'failed';
}

/** 升级台账的一行（jsonl）。 */
export interface EscalationLedgerLine {
  readonly kind: 'escalation';
  readonly at: number;
  /** 投递通道（copilot = 副驾事件档案 / human = 人类通道台账）。 */
  readonly level: 'copilot' | 'human';
  readonly event: string;
  readonly taskId: string | null;
  readonly context: string | null;
  /** 调用方自称（driver 身份）。 */
  readonly by: string;
  /** 人类通道的投递落点（`<dataDir>/` 下相对路径）；copilot 级 = null。 */
  readonly deliveredTo: string | null;
}

/** 升级审计的一行（jsonl；与台账行同刻同一笔动作）。 */
export interface EscalationAuditLine {
  readonly kind: 'escalation_audit';
  readonly at: number;
  readonly actor: string;
  readonly level: 'copilot' | 'human';
  readonly event: string;
  readonly taskId: string | null;
  /** delivered = 台账与落点都写成了；ledger_failed = 审计记不上（账本已回退）。 */
  readonly outcome: 'delivered' | 'ledger_failed';
}

type JsonRecord = Record<string, unknown>;

/** 端口缺席的统一说法（与 discard 的 host.dataDir / taskResults 同款 hint）。 */
function requirePort<T>(
  port: T | undefined,
  name: string,
  whyMissing: string,
): T {
  if (!port) {
    throw new McpToolError('internal_error', `本进程没有${name}（${whyMissing}）`, {
      hint: '走与 service 同进程的 HTTP /mcp 端点',
    });
  }
  return port;
}

/**
 * 审计账本的统一追加口（discard 的 appendDeliveryDiscardAudit 同款纪律）：
 * append-only、500 行滚动（没滚动 = 纯 appendFile 常态路径 O(1)；滚动 = 整档重写保尾）。
 */
async function appendAuditLine(
  dataDir: string,
  fileName: string,
  line: DeliveryMergeAuditLine | ReleaseDeployAuditLine | EscalationAuditLine,
): Promise<void> {
  const target = path.join(dataDir, fileName);
  let existing = '';
  try {
    existing = await fs.readFile(target, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const lines = existing.split('\n').filter((item) => item.trim().length > 0);
  const next = [...lines, JSON.stringify(line)];
  const kept = next.length > ORCHESTRATION_AUDIT_MAX_LINES
    ? next.slice(next.length - ORCHESTRATION_AUDIT_MAX_LINES)
    : next;
  if (kept.length === lines.length + 1) {
    // 没触发滚动：纯追加一行（常态路径 O(1) 写，不整档重写）。
    await fs.appendFile(target, `${JSON.stringify(line)}\n`, { encoding: 'utf8', flag: 'a' });
    return;
  }
  await fs.writeFile(target, `${kept.join('\n')}\n`, { encoding: 'utf8' });
}

/** 读既有台账行（jsonl → 对象数组；缺文件 = 空数组；坏行抛错 —— 不拿空账本覆盖坏数据）。 */
async function readLedgerLines(dataDir: string, fileName: string): Promise<JsonRecord[]> {
  let existing = '';
  try {
    existing = await fs.readFile(path.join(dataDir, fileName), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return [];
  }
  return existing.split('\n').filter((item) => item.trim().length > 0).map((line) => {
    const parsed: unknown = JSON.parse(line);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`${fileName} 里有一行不是 JSON 对象`);
    }
    return parsed as JsonRecord;
  });
}

/** 整档重写台账（同目录临时文件 + rename —— 避免半截文件）。 */
async function writeLedgerLines(
  dataDir: string,
  fileName: string,
  lines: readonly JsonRecord[],
): Promise<void> {
  const target = path.join(dataDir, fileName);
  const temporary = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  const bytes = Buffer.from(`${lines.map((line) => JSON.stringify(line)).join('\n')}\n`, 'utf8');
  await fs.writeFile(temporary, bytes, { flag: 'wx' });
  await fs.rename(temporary, target);
}

/** 进程内串行化链（合并 / 发版 / 升级各一条 —— 同一时刻只有一个写盘 / git 动作在跑）。 */
function serializer<Args extends unknown[], R>(
  body: (...args: Args) => Promise<R>,
): (...args: Args) => Promise<R> {
  let chain: Promise<unknown> = Promise.resolve();
  return (...args: Args) => {
    const run = chain.then(() => body(...args));
    chain = run.then(() => undefined, () => undefined);
    return run;
  };
}

/* ══════════════════ §1 stratix_task_events ══════════════════ */

/** task_events 的自编游标（base64url(json)；keyset = [endedAt, taskId]）。 */
interface TaskEventsCursor {
  readonly e: number;
  readonly id: string;
}

function encodeTaskEventsCursor(cursor: TaskEventsCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function decodeTaskEventsCursor(raw: string): TaskEventsCursor {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw new Error('bad cursor');
  }
  if (!value || typeof value !== 'object') throw new Error('bad cursor');
  const cursor = value as { e?: unknown; id?: unknown };
  if (
    typeof cursor.e !== 'number' || !Number.isSafeInteger(cursor.e) || cursor.e < 0
    || typeof cursor.id !== 'string' || cursor.id.length === 0
  ) {
    throw new Error('bad cursor');
  }
  return { e: cursor.e, id: cursor.id };
}

/** 终态事件条目（信封的收尾面投影；形状与 task_list 的条目同源）。 */
interface TaskEventEntry {
  readonly taskId: string;
  readonly endedAt: number;
  readonly entry: JsonRecord;
}

/**
 * 信封 → 终态事件条目的投影（直读面与扫描面**同一份**，不复制 —— 两路口径不许漂）。
 * 条目里的 id 是下划线键（与扫描路既有条目逐字同形）。
 */
function projectTaskEventEntry(envelope: NonNullable<Awaited<ReturnType<TaskResultService['get']>>>): TaskEventEntry {
  const endedAt = envelope.endedAt ?? envelope.timing?.completedAt ?? 0;
  return {
    taskId: envelope.taskId,
    endedAt,
    entry: {
      task_id: envelope.taskId,
      character_id: envelope.characterId,
      instance_id: envelope.instanceId,
      driver: envelope.driver,
      status: envelope.status,
      failure_code: envelope.failureCode,
      reason: envelope.reason,
      title: envelope.goalTitle,
      created_at: envelope.createdAt,
      started_at: envelope.startedAt,
      ended_at: envelope.endedAt,
      duration_ms: envelope.timing?.durationMs,
      workspace: envelope.workspace,
    },
  };
}

/**
 * 终态事件的归并：done（completed）与 failed（failed + cancelled）各自走服务里的 keyset
 * 翻页（每页内部按 activity 降序），按 [endedAt, taskId] 全局降序归并，从游标（若有）之后
 * 截一页。游标自编（**不透传**服务的内部游标 —— 那是单视图 keyset，跨视图合并不成立）；
 * 服务侧的单视图游标在模块内续着（进程内状态，几字节；两个视图都耗尽 ⇒ next_cursor=null，
 * 调用方不带 cursor 重新起一轮扫 —— 新收尾的任务从新一轮可见）。
 */
const serviceViewCursors = new Map<'done' | 'failed', string | null>();

async function collectTaskEvents(
  host: McpHost,
  filter: { readonly instanceId?: string; readonly limit: number; readonly cursor?: TaskEventsCursor },
): Promise<{ events: readonly JsonRecord[]; nextCursor: string | null }> {
  const taskResults = requirePort(host.taskResults, '任务结果读口', '未接 service 的宿主');
  const batchLimit = Math.max(filter.limit * 2, 20);

  const pull = async (
    view: 'done' | 'failed',
    innerCursor?: string,
  ): Promise<{ envelopes: readonly Awaited<ReturnType<typeof taskResults.get>>[]; next: string | null }> => {
    const page = await taskResults.list({
      view,
      ...(filter.instanceId !== undefined ? { instanceId: filter.instanceId } : {}),
      limit: batchLimit,
      ...(innerCursor ? { cursor: innerCursor } : {}),
    });
    return { envelopes: page.tasks, next: page.nextCursor };
  };

  const pool: TaskEventEntry[] = [];
  let liveViews = 0;
  for (const view of ['done', 'failed'] as const) {
    // 上一轮已耗尽的视图不再重扫（重扫会把已服务的条目再端上来 —— 不重不漏靠这个）。
    if (serviceViewCursors.get(view) === null) continue;
    const stored = serviceViewCursors.get(view);
    const pulled = await pull(view, stored ?? undefined);
    serviceViewCursors.set(view, pulled.next);
    if (pulled.next !== null) liveViews += 1;
    for (const envelope of pulled.envelopes) {
      // 端口的条目允许 null（信封恰好被清走的竞态如实为空）—— 跳过，不编造条目。
      if (!envelope) continue;
      pool.push(projectTaskEventEntry(envelope));
    }
  }

  const sorted = pool.slice().sort((a, b) => {
    if (b.endedAt !== a.endedAt) return b.endedAt - a.endedAt;
    return a.taskId < b.taskId ? -1 : (a.taskId > b.taskId ? 1 : 0);
  });

  const cursor = filter.cursor;
  const start = cursor
    ? sorted.findIndex((item) => item.endedAt < cursor.e
      || (item.endedAt === cursor.e && item.taskId > cursor.id))
    : 0;
  const window = start < 0 ? [] : sorted.slice(start);

  const page = window.slice(0, filter.limit);
  const exhausted = window.length <= filter.limit && liveViews === 0;
  const last = page[page.length - 1];
  return {
    events: page.map((item) => item.entry),
    nextCursor: exhausted || !last ? null : encodeTaskEventsCursor({ e: last.endedAt, id: last.taskId }),
  };
}

/**
 * **直读面**（task_ids 非空时走这条，@since task_1798171189942_1）：对每个 wanted id 直接调
 * `taskResults.get(taskId)` 读终态信封，不再全表扫描后置过滤 —— 扫描面的游标早就越过的任务
 * 从此照样命中（缺陷机制：旧实现在分页**之后**过滤，只滤当前页 ⇒ 游标外的任务恒查不到）。
 * - 终态闸：只保留 status ∈ completed / failed / cancelled 的信封（非终态 / 读不到 = 不在收尾面）；
 * - 条目投影与扫描路共用 {@link projectTaskEventEntry}（同一函数，不复制）；
 * - 按 ended_at 降序排、limit 截断；**next_cursor 恒 null**（直读面无翻页）；
 * - instance 过滤：信封 instanceId 与给定的 instance 一致才保留（信封无 instanceId 视为缺省副本）。
 */
async function readTaskEventsDirectly(
  host: McpHost,
  filter: {
    readonly instanceId?: string;
    readonly limit: number;
    readonly wanted: readonly string[];
  },
): Promise<{ events: readonly JsonRecord[] }> {
  const taskResults = requirePort(host.taskResults, '任务结果读口', '未接 service 的宿主');
  const collected: TaskEventEntry[] = [];
  for (const taskId of filter.wanted) {
    const envelope = await taskResults.get(taskId);
    // 读不到（没这单 / 信封被清走）⇒ 如实不在收尾面，不编造条目。
    if (!envelope) continue;
    if (
      envelope.status !== 'completed' && envelope.status !== 'failed' && envelope.status !== 'cancelled'
    ) continue;
    // instance 过滤：信封没写副本 id 视为缺省副本（与扫描面「本端点服务的那本」同口径）。
    if (
      filter.instanceId !== undefined
      && envelope.instanceId !== null && envelope.instanceId !== filter.instanceId
    ) continue;
    collected.push(projectTaskEventEntry(envelope));
  }
  collected.sort((a, b) => {
    if (b.endedAt !== a.endedAt) return b.endedAt - a.endedAt;
    return a.taskId < b.taskId ? -1 : (a.taskId > b.taskId ? 1 : 0);
  });
  return { events: collected.slice(0, filter.limit).map((item) => item.entry) };
}

export const taskEventsTool: ToolSpec = {
  name: 'stratix_task_events',
  domain: 'task',
  verb: 'events',
  order: 3.45,
  readOnly: true,
  errors: ['invalid_arguments', 'internal_error'],
  description: [
    '终态任务事件的非阻塞清单（对照 stratix_task_wait 的阻塞等单件）：completed / failed / cancelled 三种终态的信封摘要按结束时刻降序翻页，立即返回、绝不等待 —— 编排器要「现在有哪些单子收尾了」时用它，不要挂住等下一单。',
    '何时用：编排循环每轮开头扫一次收尾面（谁完成了 / 谁失败了），决定推进还是升级；何时不用：等某一条特定任务出结果（那是 stratix_task_wait 的活），或在办任务的进度（那是 stratix_task_list view=active 的活）。',
    '怎么用：可选 task_ids 过滤（给了就走**直读面**：按这些 id 直读终态信封，命中即返回、不翻页，next_cursor 恒 null；顺序仍按结束时刻降序，全都不在终态就是空页；cursor 与 task_ids 不可同用，最多 100 个 id）；可选 instance 切副本（缺省 = 本端点服务的那本）；不带 task_ids 时 next_cursor 非空就原样传回继续翻页（游标是跨 completed/failed/cancelled 统一的 [ended_at, task_id] keyset）。',
    '边界：只读 —— 不改相位、不回执、不触发收尾链；条目是信封的收尾面投影（task_id / 状态 / 失败码 / reason / 起止时刻 / workspace 摘要），完整结果仍走 stratix_task_result 单条读口。',
    '错误：invalid_arguments（limit 越界 / cursor 无效或与过滤条件不匹配）/ internal_error（本进程没有任务结果读口 —— stdio 等宿主）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      task_ids: {
        type: 'array',
        items: { type: 'string', minLength: 1 },
        maxItems: MAX_TASK_EVENTS_LIMIT,
        description: '可选：只看这些任务 id 里有终态的（其余忽略；不给 = 全部终态任务）',
      },
      instance: { type: 'string', description: '可选：切到指定项目实例读（缺省 = 本端点服务的那本副本）' },
      cursor: { type: 'string', description: '翻页游标（上一页回执里的 next_cursor 原样传回；与 task_ids 互斥 —— 同给回 invalid_arguments）' },
      limit: { type: 'integer', minimum: 1, maximum: MAX_TASK_EVENTS_LIMIT, default: DEFAULT_TASK_EVENTS_LIMIT },
      debug: { type: 'boolean', description: '可选：诊断开关 —— true 时回执多一个 debug 键（mode / wanted / hit_count；扫描路另带 scan_views），缺省或 false 时整个键不存在' },
    },
    required: [],
  },
  async handler(args, host) {
    const limit = optionalInteger(args, 'limit', { min: 1, max: MAX_TASK_EVENTS_LIMIT })
      ?? DEFAULT_TASK_EVENTS_LIMIT;
    const instanceId = optionalString(args, 'instance');
    const taskIds = optionalStringArray(args, 'task_ids');
    const cursorRaw = optionalString(args, 'cursor');
    const debug = optionalBoolean(args, 'debug', false);
    if (taskIds !== undefined && taskIds.length > MAX_TASK_EVENTS_LIMIT) {
      throw new McpToolError('invalid_arguments', `task_ids 超过 ${MAX_TASK_EVENTS_LIMIT} 个上限（收到 ${taskIds.length} 个）`, {
        hint: `直读面按 id 逐条读信封，不设上限会无界放大 —— 收窄到 ${MAX_TASK_EVENTS_LIMIT} 个以内重试`,
      });
    }
    if (taskIds !== undefined && taskIds.length > 0 && cursorRaw !== undefined) {
      throw new McpToolError('invalid_arguments', 'cursor 与 task_ids 不可同用（直读面不翻页）', {
        hint: '带 task_ids 就别带 cursor；要按游标全表翻页就省略 task_ids',
      });
    }
    let cursor: TaskEventsCursor | undefined;
    if (cursorRaw !== undefined) {
      try {
        cursor = decodeTaskEventsCursor(cursorRaw);
      } catch {
        throw new McpToolError('invalid_arguments', 'cursor 无效或与当前过滤条件不匹配', {
          hint: '只回传上一页 next_cursor 原样的值；要重读就省略 cursor',
        });
      }
    }
    const direct = taskIds !== undefined && taskIds.length > 0;
    const directResult = direct
      ? await readTaskEventsDirectly(host, { ...(instanceId !== undefined ? { instanceId } : {}), limit, wanted: taskIds })
      : null;
    const scanResult = direct ? null : await collectTaskEvents(host, {
      ...(instanceId !== undefined ? { instanceId } : {}),
      limit,
      ...(cursor !== undefined ? { cursor } : {}),
    });
    const events = direct ? directResult!.events : scanResult!.events;
    const nextCursor = direct ? null : scanResult!.nextCursor;
    const payload: Record<string, unknown> = {
      events,
      next_cursor: direct ? null : nextCursor,
      read_scope: {
        instance: instanceId ?? host.getWorldState().activeInstanceId ?? DEFAULT_INSTANCE_ID,
        reachable: host.taskResults !== undefined,
      },
    };
    if (debug) {
      const wanted = direct ? taskIds : [];
      payload.debug = {
        mode: direct ? 'direct' : 'scan',
        wanted,
        hit_count: events.length,
        ...(direct ? {} : { scan_views: (['done', 'failed'] as const).map((view) => ({
          view,
          live: serviceViewCursors.get(view) !== null,
        })) }),
      };
    }
    return toToolResult(ok(payload));
  },
};

/* ══════════════════ §2 stratix_delivery_merge ══════════════════ */

/**
 * 门禁证据核对：g2 段就是 G2 门禁**自己**的结论（status + verification 逐条 exitCode），
 * 工具只读它 —— 有 g2：status='passed' 且 verification 至少一条 exitCode=0；没有 g2：回落
 * 信封 verification.exitCode===0（老信封）。证据不足 = illegal_transition（不重新跑门禁）。
 */
function judgeGateEvidence(envelope: JsonRecord): { passed: boolean; why: string | null } {
  const g2 = envelope.g2 as JsonRecord | null | undefined;
  if (g2 && typeof g2 === 'object') {
    if (g2.status !== 'passed') {
      return { passed: false, why: `G2 门禁结论 ${String(g2.status)}` };
    }
    const verification = Array.isArray(g2.verification) ? g2.verification as JsonRecord[] : [];
    if (verification.length === 0 || !verification.some((item) => item.exitCode === 0)) {
      return { passed: false, why: 'G2 门禁结论 passed 但 verification 里没有一条 exitCode=0 的证据' };
    }
    return { passed: true, why: null };
  }
  const verification = envelope.verification as JsonRecord | null | undefined;
  if (verification && typeof verification === 'object' && verification.exitCode === 0) {
    return { passed: true, why: null };
  }
  return { passed: false, why: '信封里没有 G2 门禁段（g2 缺失或未通过），也没有 exitCode=0 的验证证据' };
}

/**
 * 并回资格门 · **登记头 ↔ 分支 tip 一致性闸**（@since task_1798616313701_50）—— **零副作用**。
 *
 * what：并回的那份东西必须**恰好**是复核 / 登记过的那份（信封 `workspace.headCommit` vs 并回落点里
 *   交付分支 `refs/heads/<branch>` 的 tip）。分叉 ⇒ 拒（并回会把没复核过的提交带进主线）。
 * why：实证 task_1798598851410_1（登记 head=0a334e6a、分支 tip=63e5abc2，tip 独含正式报告与
 *   L0/L3 原始产物）—— 只看登记头的闸会**漏掉正式交付**（`git merge --no-ff <branch>` 并的是
 *   **tip** = 没过复核 / 门禁 / 写范围审计的提交），而台账与复核证据记的却是登记头。
 *
 * 两入口**同尺**：dry_run 预检与真合并共用本闸拿到的**同一个** verdict（判定只有一份，在
 *   @stratix-rts/task-engine；git 探测在 gateway 组合根 —— 工具层零 git 动作）。
 * 判不了 ⇒ **不阻断**（端口缺席 / 探针崩了 / 分支引用不在并回落点 / 信封缺登记头）：
 *   判不了 ≠ 判没了，既有形态不得改变。
 */
function judgeHeadTipGate(
  host: McpHost,
  envelope: JsonRecord,
): { readonly passed: boolean; readonly verdict: DeliveryHeadTipVerdict | null } {
  const probe = host.deliveryHeadTip;
  if (!probe) return { passed: true, verdict: null };
  const workspace = envelope.workspace as JsonRecord | null | undefined;
  const branch = typeof workspace?.branch === 'string' && workspace.branch.length > 0 ? workspace.branch : null;
  const baseCommit = typeof workspace?.baseCommit === 'string' && workspace.baseCommit.length > 0 ? workspace.baseCommit : null;
  const headCommit = typeof workspace?.headCommit === 'string' && workspace.headCommit.length > 0 ? workspace.headCommit : null;
  // 信封缺 branch / baseCommit ⇒ 交给既有的 workspace_formed 闸（形态不变），本闸不重复拒。
  if (branch === null || baseCommit === null) return { passed: true, verdict: null };
  let verdict: DeliveryHeadTipVerdict | null = null;
  try {
    // 承接副本透传（@since task_1798740693928_4）：闸的并回落点按**这条交付登记的事实**选 ——
    //   world 交付拿 server 仓比 tip = 拿错仓的事实当并回落点的事实（同树豁免会误判）。
    const envelopeInstanceId =
      typeof envelope.instanceId === 'string' && envelope.instanceId.trim().length > 0
        ? envelope.instanceId.trim()
        : null;
    verdict = probe({
      branch,
      baseCommit,
      headCommit,
      ...(envelopeInstanceId !== null ? { instanceId: envelopeInstanceId } : {}),
    });
  } catch {
    // 探针崩了 ⇒ 判不了，不阻断（不猜、不误杀）。
    return { passed: true, verdict: null };
  }
  if (!verdict) return { passed: true, verdict: null };
  return { passed: verdict.blocking !== true, verdict };
}

async function recordMergeAudit(
  host: McpHost,
  line: DeliveryMergeAuditLine,
  /** 台账行的附加键（delivered-from-failed 等终态标记；completed 主路不带，逐字不变）。 */
  extraKeys: Record<string, unknown> = {},
): Promise<void> {
  if (!host.dataDir) return;
  try {
    await appendAuditLine(host.dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME, { ...line, ...extraKeys });
  } catch (error) {
    // 合并 / 合并失败都是**已发生**的 git 世界动作（回退不了）—— 审计缺记只告警不拦动作
    //   （与 discard「先写后审计、审计败回退」相反侧的固有不对应性，文件头 §4 已写明）。
    console.warn(`[Stratix][gateway] 交付合并审计记不上（${error instanceof Error ? error.message : String(error)}）—— git 动作不回退`);
  }
}

/**
 * **failed 交付的门禁证据核对**（@since task_1797854573942_16）—— 原生并回通道的资格门。
 *
 * what：failed 任务**通常没有**绿门禁证据 —— 交付复核（g2）跑在收尾**之前**，而失败任务
 *   多半死在复核之前（真机 m35：「门禁已全绿」是 worker 自跑的，G2 段压根没跑）⇒ 信封里
 *   既没有 g2 段也没有验尸段（postMortem 只在崩溃类失败时跑）。
 *   所以这一档的门是「**没有红的门禁证据**」，不是「有绿的门禁证据」：
 *   - 有证据且是红的（g2 / postMortem 的 `status !== 'passed'`）⇒ **拒**（这份交付被门禁判死了）；
 *   - 有证据且是绿的 ⇒ 放行（最强证据）；
 *   - **没有证据** ⇒ 放行，但由**父会话显式裁决**（`merge_failed=true` 就是那个显式动作）——
 *     这正是本通道要取代的「父会话手工 git merge + rescue=true 补台账」两步绕路
 *     （m35 当时的证据链：worker 自跑门禁全绿，但信封里没有机器可核的门禁段）。
 *
 * why 不是「必须绿」：failed 的定义就是「没通过交付验收」—— 门禁绿的任务会走 completed 主路。
 *   要求 failed 交付也得有绿门禁证据，等于把本通道变成永远走不到的死路
 *   （真机 m35 的交付就没有机器可核的门禁段）。
 *
 * why 红的仍拒：红的证据是「这份交付**不可接受**」的结论（门禁自己判死的）——
 *   那不是「没验过」，是「验过且没过」，父会话不该把它并回主线。
 *
 * 与 {@link judgeGateEvidence}（completed 主路）的差别：主路要**绿证据**
 *   （g2 passed 且至少一条 verification exitCode=0，老信封回落 `verification.exitCode === 0`），
 *   这一档只拦**红证据**；主路逐字不变。
 */
function judgeFailedGateEvidence(envelope: JsonRecord): { passed: boolean; why: string | null } {
  const g2 = envelope.g2 as JsonRecord | null | undefined;
  if (g2 && typeof g2 === 'object') {
    if (g2.status !== 'passed') {
      return { passed: false, why: `G2 门禁结论 ${String(g2.status)}` };
    }
    return { passed: true, why: null };
  }
  const postMortem = envelope.postMortem as JsonRecord | null | undefined;
  if (postMortem && typeof postMortem === 'object') {
    if (postMortem.status !== 'passed') {
      return { passed: false, why: `验尸门禁结论 ${String(postMortem.status)}` };
    }
    return { passed: true, why: null };
  }
  // 没有机器可核的门禁段 —— 放行（父会话显式裁决），但不谎称「门禁已过」。
  return { passed: true, why: null };
}

/* ══════════════════ review_override · 假红裁决通道（@since task_1798569526236_40 · R2） ══════════════════ */

/** review_override 复核证据三个字段各自的码点上限（schema / 台账行 / checkpoint 备注共用，封顶防爆账）。 */
export const MAX_REVIEW_EVIDENCE_CODE_POINTS = 500;
/** 回执与台账里 override 事实的来源标记（单一出处）。 */
export const REVIEW_OVERRIDE_SOURCE = 'review_override';
/** override 唯一能强开的失败码（资格门其余失败码不放宽 —— 那是交付本身被否定，不是验收命令的毛病）。 */
const REVIEW_OVERRIDE_FAILURE_CODE = 'verification_failed';

/** 复核证据三个字段（内部键；wire 键 = snake：sampled_scope，方言层驼峰 ↔ 下划线双拼写）。 */
const REVIEW_EVIDENCE_FIELDS = ['reviewer', 'sampled_scope', 'reason'] as const;

/**
 * 读 `review_override` + `review_evidence`（@since task_1798569526236_40）—— 形状把关只在这里：
 *   - 两个都不给（缺省）⇒ undefined ⇒ 后续路径与不给 override 时**逐字不变**；
 *   - `review_override=true` ⇒ `review_evidence` 必须是对象且 reviewer / sampled_scope / reason
 *     三字段 trim 后非空、各 ≤500 码点，**不许带表外键**（不静默丢数据）；缺一样当场 invalid_arguments；
 *   - 只给 `review_evidence` 不给 `review_override`（或给了 false）⇒ invalid_arguments（证据没有
 *     开关可开 —— 不悄悄当「没给」处理）。
 */
function readReviewOverride(args: Readonly<Record<string, unknown>>): DeliveryReviewOverrideEvidence | undefined {
  const flag = optionalBoolean(args, 'review_override', false);
  const rawEvidence = optionalObject(args, 'review_evidence');
  if (!flag) {
    if (rawEvidence !== undefined) {
      throw new McpToolError('invalid_arguments', '给了 review_evidence 却没给 review_override=true —— 复核证据没有开关可开', {
        hint: '要显式强开资格门就同给 review_override=true；普通并回两个都不给',
      });
    }
    return undefined;
  }
  if (rawEvidence === undefined) {
    throw new McpToolError('invalid_arguments', 'review_override=true 必须带 review_evidence（复核人 / 抽查范围 / 理由）', {
      hint: 'review_evidence 是对象：{ "reviewer": 复核人, "sampled_scope": 抽查范围, "reason": 理由 }，三字段 trim 后非空',
    });
  }
  const unknownKeys = Object.keys(rawEvidence).filter((key) => !(REVIEW_EVIDENCE_FIELDS as readonly string[]).includes(key));
  if (unknownKeys.length > 0) {
    throw new McpToolError('invalid_arguments', `review_evidence 带了表外键：${unknownKeys.join('、')}（只认 reviewer / sampled_scope / reason）`, {
      hint: '去掉表外键重试；证据三字段之外的附注请写进 reason',
    });
  }
  const read = (key: (typeof REVIEW_EVIDENCE_FIELDS)[number]): string => {
    const value = rawEvidence[key];
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new McpToolError('invalid_arguments', `review_evidence.${key} 缺失或为空（trim 后必须非空）`, {
        hint: '复核证据三字段都要写：复核人 / 抽查范围 / 理由 —— 台账与任务事件要逐字落它',
      });
    }
    const trimmed = value.trim();
    if (countCodePoints(trimmed) > MAX_REVIEW_EVIDENCE_CODE_POINTS) {
      throw new McpToolError('invalid_arguments', `review_evidence.${key} 超过 ${MAX_REVIEW_EVIDENCE_CODE_POINTS} 码点上限`, {
        hint: '压短后重试（证据会逐字落台账与任务事件）',
      });
    }
    return trimmed;
  };
  return {
    reviewer: read('reviewer'),
    sampledScope: read('sampled_scope'),
    reason: read('reason'),
  };
}

/**
 * 红的门禁证据段自己标的失败码（与 {@link judgeFailedGateEvidence} 的选段顺序同源：有 g2 看 g2，
 * 否则看验尸段；都不是对象 ⇒ null）。override 只认这一格是 verification_failed 的红。
 */
function redGateEvidenceFailureCode(envelope: JsonRecord): string | null {
  const g2 = envelope.g2 as JsonRecord | null | undefined;
  if (g2 && typeof g2 === 'object') return typeof g2.failureCode === 'string' ? g2.failureCode : null;
  const postMortem = envelope.postMortem as JsonRecord | null | undefined;
  if (postMortem && typeof postMortem === 'object') {
    return typeof postMortem.failureCode === 'string' ? postMortem.failureCode : null;
  }
  return null;
}

/**
 * review_override 能不能打开这条 failed 交付的资格门（@since task_1798569526236_40）。
 *
 * 资格门 ②（失败码）与 ③（门禁证据）里**只有 verification_failed 形态那一支**能被强开：
 *   - ②：任务失败码必须是 verification_failed（write_scope_violation / delivery_evidence_incomplete /
 *     size_limit_exceeded / proxy_rejected / aborted 等其余码一律不放宽 —— 那是交付本身被否定，
 *     不是「验收命令自己的毛病」）；
 *   - ③：门禁证据段本来就绿 ⇒ 无需强开；红的 ⇒ 红的原因必须也是 verification_failed
 *     （g2 / 验尸段自己标的 failureCode —— 依据 G2 的失败码优先级链，failureCode 落到
 *     verification_failed 就意味着写范围与体积守卫都已过，红的只有验收命令本身）。
 * 返回 `opens=false` 时 `why` 写明是哪一条不满足（拒收信封 details 带出，错误正文不变）。
 * 资格门 ①（快照成形）不在这里 —— 它不因 override 放宽，也不需要：没有快照就没有交付可谈。
 */
function judgeReviewOverrideGate(
  envelope: JsonRecord,
  failureCode: string | null,
  gate: { passed: boolean; why: string | null },
): { opens: boolean; why: string } {
  if (failureCode !== REVIEW_OVERRIDE_FAILURE_CODE) {
    return {
      opens: false,
      why: `失败码是 ${failureCode ?? '(未标注)'} —— ${REVIEW_OVERRIDE_SOURCE} 只对 ${REVIEW_OVERRIDE_FAILURE_CODE} 形态开放，其余失败码（门禁红 / 人为否决）不放宽`,
    };
  }
  if (gate.passed) {
    return {
      opens: true,
      why: `失败码是 ${REVIEW_OVERRIDE_FAILURE_CODE}；门禁证据段本身不是红的 —— 资格门 ②（失败码）由 ${REVIEW_OVERRIDE_SOURCE} 强开`,
    };
  }
  if (redGateEvidenceFailureCode(envelope) === REVIEW_OVERRIDE_FAILURE_CODE) {
    return {
      opens: true,
      why: `门禁证据红（${gate.why}；failureCode=${REVIEW_OVERRIDE_FAILURE_CODE}）—— 资格门 ②③ 由 ${REVIEW_OVERRIDE_SOURCE} 强开`,
    };
  }
  return {
    opens: false,
    why: `门禁证据红的原因不是 ${REVIEW_OVERRIDE_FAILURE_CODE}（${redGateEvidenceFailureCode(envelope) ?? '未标注'}）—— ${REVIEW_OVERRIDE_SOURCE} 不适用`,
  };
}

/**
 * override 事实的留痕投影（回执键，wire 口径 = 下划线；只在 override **真的开了门**时出现）。
 */
function projectReviewOverrideReceipt(evidence: DeliveryReviewOverrideEvidence): Record<string, unknown> {
  return {
    source: REVIEW_OVERRIDE_SOURCE,
    reviewer: evidence.reviewer,
    sampled_scope: evidence.sampledScope,
    reason: evidence.reason,
    override_failure_code: REVIEW_OVERRIDE_FAILURE_CODE,
  };
}

/** 台账行的 override 附加键（与 deliveredFromFailed 同一张台账、同一套附加键纪律；内部键驼峰）。 */
function reviewOverrideLedgerKeys(evidence: DeliveryReviewOverrideEvidence): Record<string, unknown> {
  return {
    reviewOverride: {
      source: REVIEW_OVERRIDE_SOURCE,
      reviewer: evidence.reviewer,
      sampledScope: evidence.sampledScope,
      reason: evidence.reason,
      overrideFailureCode: REVIEW_OVERRIDE_FAILURE_CODE,
    },
  };
}

/**
 * override 并回的任务事件留痕（@since task_1798569526236_40）：并回**真的并上了**（mergeCommit 非空）
 * 才留痕 —— 与 `noteFailedMergeCheckpoint` 同一条命令通路（`mission.checkpoint`）、同一套零放大
 * 纪律（镜像里查不到归属 / 没挂编组 ⇒ 静默跳过）。行首**不用** `交付血统检查：` / `血统重评自动关单`
 * （防撞既有血统检查点行首标记，读侧判据见 core/mission/lineage.ts）。
 */
function noteReviewOverrideCheckpoint(
  host: McpHost,
  taskId: string,
  mergeCommit: string | null,
  evidence: DeliveryReviewOverrideEvidence,
): void {
  if (mergeCommit === null) return;
  const tasks = host.getWorldState().tasks;
  if (!tasks || tasks.length === 0) return;
  const hits = tasks.filter((task) => task.id === taskId);
  if (hits.length !== 1) return;
  const missionId = hits[0].missionId ?? null;
  if (!missionId) return;
  host.dispatchCommand({
    type: 'mission.checkpoint',
    missionId,
    note: `${REVIEW_OVERRIDE_SOURCE} 显式裁决并回：任务=${taskId} 并回提交=${mergeCommit}；` +
      `复核人=${evidence.reviewer}；抽查范围=${evidence.sampledScope}；理由=${evidence.reason}；` +
      `资格门因 ${REVIEW_OVERRIDE_FAILURE_CODE} 拒收、父会话复核 diff 后强开（failed_is_truth：任务保持 failed）`,
  });
}

/**
 * supersede 放行道的收编证据复算（@since task_1798560169407_3）—— **只复算，不重写判定**：
 *   判定口径是 delivery-convergence.ts 的既有探针与纯函数（stratix_unmerged_deliveries 同一套），
 *   这里只按单条交付的形状取数调用。探不了（缺登记处 / 缺提交指称 / git 跑不通）⇒ verdict=unknown
 *   不猜 —— 证据只是回执里的参考信号（裁决权在调用方），**不构成门禁**。
 */
async function supersedeAdoptionEvidence(
  host: McpHost,
  taskId: string,
  envelope: JsonRecord,
): Promise<Record<string, unknown>> {
  const workspace = envelope.workspace as JsonRecord | null | undefined;
  const head = typeof workspace?.headCommit === 'string' && workspace.headCommit.length > 0 ? workspace.headCommit : null;
  const base = typeof workspace?.baseCommit === 'string' && workspace.baseCommit.length > 0 ? workspace.baseCommit : null;
  const repoRoot = host.dataDir
    ? (await readWorkspaceSourceRoots(host.dataDir, new Set([taskId]))).get(taskId) ?? null
    : null;
  const files = Array.isArray(envelope.changes)
    ? (envelope.changes as readonly unknown[]).map((item) =>
        typeof item === 'string'
          ? item
          : typeof item === 'object' && item !== null && typeof (item as JsonRecord).path === 'string'
            ? (item as JsonRecord).path as string
            : '',
      ).filter((file) => file.length > 0)
    : [];
  const gitEvidence = repoRoot !== null && head !== null && base !== null
    ? createGitAdoptionProbe()({ repoRoot, headCommit: head, baseCommit: base, files })
    : null;
  const adoption = computeAdoptionEvidence({ git: gitEvidence });
  return {
    verdict: adoption.verdict,
    signals: adoption.signals.map((signal) => ({ kind: signal.kind, detail: signal.detail })),
  };
}

const serializedMerge = serializer(async (
  host: McpHost,
  envelope: JsonRecord,
  taskId: string,
  driver: string,
  options: {
    /**
     * 门禁证据结论（@since task_1797854573942_16）：缺省 = 现成口径 `judgeGateEvidence(envelope)`
     *   （completed 主路，逐字不变）；failed 原生并回通道传自己那份 `judgeFailedGateEvidence`。
     */
    readonly gateEvidence?: { passed: boolean; why: string | null };
    /** 回执的来源标记（@since task_1797854573942_16）：completed 主路**不带**这个键（逐字不变）。 */
    readonly receiptSource?: string;
    /** 回执里「接下来看哪儿」的指针（completed 主路 = 看任务结果；failed 并回 = 看未并回清单）。 */
    readonly pollTool?: string;
    /**
     * 台账行的附加键（@since task_1797989670548_3）：failed 正门并回带
     *   `deliveredFromFailed: true`（delivered-from-failed 终态的可机读标记）；
     *   completed 主路**不带**（台账行逐字不变）。
     */
    readonly ledgerExtraKeys?: Record<string, unknown>;
    /**
     * supersede 快速放行道（@since task_1798560169407_3）：调用方已显式裁决「不做真合并，
     *   记 superseded 终态」—— 落盘侧端口收 supersede:true 零 git 动作直接回 superseded
     *   回执，工具层随后把排除事实落**废弃账本**（markDeliveryDiscard，动态 import：
     *   governance → orchestration 已有静态依赖方向，反向静态引会成环）。未给 ⇒ 既有并回行为逐字不变。
     */
    readonly supersede?: boolean;
    /** superseded 回执里附带的 adoption 证据（复算件产出；只作参考，不构成门禁）。 */
    readonly adoptionNote?: Record<string, unknown>;
    /**
     * 复核裁决证据（@since task_1798569526236_40）：review_override **真的开了门**时才传 ——
     *   随入参透传给落盘侧（守卫不因它放宽，只留一行进程日志）、台账行多一个 reviewOverride 附加键、
     *   回执多一个 review_override 键；不传 ⇒ 三处逐字不变。
     */
    readonly reviewOverride?: DeliveryReviewOverrideEvidence;
  } = {},
): Promise<ReturnType<typeof toToolResult>> => {
  const mergePort = requirePort(host.mergeDelivery, '合并端口', '未接执行环的宿主');
  const workspace = envelope.workspace as JsonRecord | null | undefined;
  const branch = typeof workspace?.branch === 'string' && workspace.branch.length > 0 ? workspace.branch : null;
  const baseCommit = typeof workspace?.baseCommit === 'string' && workspace.baseCommit.length > 0 ? workspace.baseCommit : null;
  // 交付头提交（@since task_1797523891956_9）—— 透传给落盘侧做**同树幂等**判定
  //   （交付头树 == 当前 HEAD 树 ⇒ already_merged，不产同树的空合并提交）。
  //   判定逻辑只在落盘侧一份 —— 工具层只做信封取值与错误信封映射，不复制判定。
  const headCommit = typeof workspace?.headCommit === 'string' && workspace.headCommit.length > 0
    ? workspace.headCommit
    : null;
  if (!branch || !baseCommit) {
    throw new McpToolError('illegal_transition', `任务 ${taskId} 的信封里没有可判定的分支与基线提交（workspace 段缺失）`, {
      hint: '用 stratix_task_result 看这条任务的 workspace 段；没有 workspace 就没有「并回」可言',
    });
  }
  const gate = options.gateEvidence ?? judgeGateEvidence(envelope);
  // review_override（@since task_1798569526236_40）：handler 已裁决 override 强开了这道门 ⇒ 这里不再
  //   二次拒收。门禁证据**仍是红的**（gate 不改写、不谎称已过）—— 留痕里写的是 override 事实，
  //   不是「门禁绿」。不给 override ⇒ 这一行与既有路径逐字一致。
  if (!gate.passed && !options.reviewOverride) {
    throw new McpToolError('illegal_transition', `任务 ${taskId} 没过交付门禁 —— 不给并回（${gate.why}）`, {
      hint: '先让交付门禁过（typecheck / jest 有 exitCode=0 的证据），再回来并',
    });
  }
  // 并回资格门 · **登记头 ↔ 分支 tip 一致性闸**（@since task_1798616313701_50）——
  //   **在动手之前**问一次：并回的是不是登记过的那份（信封 workspace.headCommit vs 分支 tip）。
  //   分叉 ⇒ 拒（**零 git 副作用、零台账行**：这里在任何 merge / 台账写入 / 任务·编组状态变化之前 ——
  //   台账行、mission checkpoint、豁免重 settle 都还没发生）。**不自动采纳未过门的 tip** ——
  //   处置权在人 / 父会话（重新包装 / 登记最终交付后再试）。
  //   supersede 快速放行道**不走**这道门（显式裁决「不做真合并」，零 git 动作，形态不变）。
  if (options.supersede !== true) {
    const headTip = judgeHeadTipGate(host, envelope);
    if (!headTip.passed && headTip.verdict !== null) {
      const verdict = headTip.verdict;
      throw new McpToolError(
        'illegal_transition',
        `任务 ${taskId} 的交付登记头与分支 tip 分叉 —— 不给并回（${verdict.why}）`,
        {
          hint: DELIVERY_HEAD_TIP_REGUIDE,
          details: {
            task_id: taskId,
            branch,
            base_commit: baseCommit,
            registered_head: verdict.registeredHead,
            branch_tip: verdict.branchTip,
            unique_commit_count: verdict.uniqueCommitCount,
            changed_files: verdict.changedFiles === null ? null : [...verdict.changedFiles],
            // rebase 重写链窄豁免的结论（@since task_1798621012056_77 · R3）—— 与 dry_run 的
            //   head_tip 段**同一组事实**（两入口同尺）：走到这里 = 不等价（或判不了）⇒ 照旧拒。
            rebased_chain: verdict.rebasedChain === undefined || verdict.rebasedChain === null
              ? null
              : {
                equivalent: verdict.rebasedChain.equivalent,
                registered_commit_count: verdict.rebasedChain.registeredCommitCount,
                tip_commit_count: verdict.rebasedChain.tipCommitCount,
              },
            error_code: DELIVERY_HEAD_TIP_DIVERGED_ERROR_CODE,
          },
        },
      );
    }
  }
  // 审计 actor = **过鉴权的那个身份**（@since task_1797399499333_14）：入参给了 driver 就是它，
  //   没给就是端点缺省身份 —— 留痕要看出是谁并的，不能只记端点。
  const actor = driver;
  const reviewOverride = options.reviewOverride;
  // **承接副本 / 目标仓声明透传**（@since task_1798740693928_4）—— 并回根按「**任务登记的
  //   目标仓事实**」选：任务行上持久化的是承接 instance（信封 instanceId = 落库那份
  //   `character_tasks.instance_id`），显式 `target_repo` 声明没落任务记录 ⇒ 下游面靠
  //   instance + 项目注册表反推目标仓与那份登记检出（world ⇒ 并回 world 检出）。
  //   不透传 ⇒ 落盘侧只能按「活跃实例的项目根」选根 ⇒ world 交付被并回 server 集成根
  //   （真机症状：scene=/home/hotjp/Work/stratix-autopilot + 「分支不是可合并物」）。
  const envelopeInstanceId =
    typeof envelope.instanceId === 'string' && envelope.instanceId.trim().length > 0
      ? envelope.instanceId.trim()
      : null;
  const receipt = await mergePort({
    branch,
    baseCommit,
    headCommit,
    ...(envelopeInstanceId !== null ? { instanceId: envelopeInstanceId } : {}),
    ...(options.supersede ? { supersede: true } : {}),
    ...(reviewOverride ? { reviewOverride } : {}),
  });
  // supersede 快速放行道（@since task_1798560169407_3）：落盘侧零 git 动作直接回 superseded
  //   ⇒ 先把**排除事实**落废弃账本（unmerged 清单第一类排除事实，立即生效），再照旧记合并
  //   台账行（outcome=superseded —— 台账读口只认 merged/already_merged，superseded 行不产生
  //   第二类排除事实，排除单一来源仍是废弃账本），最后出结构化回执（source=superseded、
  //   poll 指向未并回清单）。废弃落不上 ⇒ internal_error 拦住（这里没发生过任何 git 动作，
  //   拦得住就该拦 —— 不把「记没记上」含糊掉）。
  if (receipt.outcome === 'superseded') {
    const dataDir = host.dataDir;
    if (!dataDir) {
      throw new McpToolError('internal_error', 'supersede 放行道需要废弃账本写口（本进程没接 dataDir）—— 排除事实落不了，不放行', {
        hint: '走与 service 同进程的 HTTP /mcp 端点（那边接了 dataDir）',
      });
    }
    // 动态 import 防环（governance → orchestration 静态方向已存在）：markDeliveryDiscard
    //   是废弃账本的既有受控写口（幂等、审计与账本一致性），reason 上限常量同源取 ——
    //   不重写第二套，也不为它开反向静态依赖。
    const { markDeliveryDiscard, MAX_DELIVERY_DISCARD_REASON_CODE_POINTS } = await import('./governance');
    const supersedeReason =
      `superseded：调用方（${driver}）显式裁决本交付不做真合并、按已收编终态快速放行`
      + `（stratix_delivery_merge supersede=true；合并台账 ${DELIVERY_MERGES_AUDIT_FILE_NAME} 同刻补 outcome=superseded 行）`;
    if (countCodePoints(supersedeReason) > MAX_DELIVERY_DISCARD_REASON_CODE_POINTS) {
      throw new McpToolError('internal_error', 'supersede 废弃理由超出废弃账本的码点上限（内部形状失控）', {
        hint: '这是实现侧的形状错误，不是调用方可修的入参问题 —— 带 service 日志上报',
      });
    }
    let discardResult: 'discarded' | 'already_discarded';
    try {
      const marked = await markDeliveryDiscard({ dataDir, taskId, reason: supersedeReason, by: driver });
      discardResult = marked.status;
    } catch (error) {
      throw new McpToolError('internal_error', `supersede 排除事实落废弃账本失败：${error instanceof Error ? error.message : String(error)}`, {
        hint: '废弃账本没写上就不算放行完成 —— 排查 <dataDir>/delivery-discards.json 的读写后重试（本回执零 git 动作，重试无副作用）',
      });
    }
    await recordMergeAudit(
      host,
      {
        kind: 'delivery_merge',
        at: Date.now(),
        actor: driver,
        taskId,
        branch,
        baseCommit,
        mergeCommit: null,
        outcome: 'superseded',
      },
      { supersede: true, discard: discardResult },
    );
    return toToolResult(ok({
      task_id: taskId,
      status: 'superseded' as const,
      source: 'superseded',
      branch,
      base_commit: baseCommit,
      merge_commit: null,
      detail: receipt.detail,
      scene: null,
      discard: discardResult,
      ...(options.adoptionNote ? { adoption: options.adoptionNote } : {}),
      audit_file: DELIVERY_MERGES_AUDIT_FILE_NAME,
      poll: { tool: 'stratix_unmerged_deliveries', args: {} },
    }));
  }
  await recordMergeAudit(
    host,
    {
      kind: 'delivery_merge',
      at: Date.now(),
      actor,
      taskId,
      branch,
      baseCommit,
      mergeCommit: receipt.outcome === 'merged' ? receipt.mergeCommit : null,
      outcome: receipt.outcome,
    },
    { ...options.ledgerExtraKeys, ...(reviewOverride ? reviewOverrideLedgerKeys(reviewOverride) : {}) },
  );
  if (receipt.outcome === 'failed') {
    throw new McpToolError('illegal_transition', `任务 ${taskId} 的合并失败：${receipt.detail ?? '未知死因'}`, {
      retryable: false,
      hint: '现场已保留（绝不自动 reset / stash / checkout）；人工接手后重试',
      details: {
        task_id: taskId,
        branch,
        base_commit: baseCommit,
        ...(receipt.scene ? { scene: receipt.scene } : {}),
        // 结构化死因码透传（@since task_1798577558521_1）：落盘侧窄门判出的死因（当前唯一取值
        //   branch_ref_not_in_merge_root）随 error_code 带出 —— 调用方可机读处置（搬 ref 后重发），
        //   工具层不据码改任何裁决。git 通用失败不带码 ⇒ 键整体缺席（回执形状与引入前逐字一致）。
        ...(receipt.errorCode ? { error_code: receipt.errorCode } : {}),
      },
    });
  }
  // 血统证据**覆盖回写**（@since mission_1798120739837_122）：并回成功 ⇒ 把该任务的血统证据按
  //   **实际并入基线的末端提交**覆盖回写。
  // why：父会话收割的常规流程是「worker 分支先 rebase 到最新 master，再并回」—— 并回 master 的
  //   是 **rebase 后的重写链**，而台账记的是 **rebase 前**的 settle commit；那个旧 sha 永远不在
  //   master 血统上 ⇒ 关单探针判越线 ⇒ `stratix_mission_complete` 误拒（真机 2026-12-24 两案：
  //   mission_97 / mission_34 R4，父会话被迫 `git merge -s ours` 手工补谱）。
  // 口径：只并回成功（outcome=merged）才回写；already_merged / dirty_tree / failed 一律不动台账
  //   （没有「并回成功」这个事实就不许改证据 —— 守门不被放松）。
  // 回写失败只告警：git 动作不可回退，绝不因回写失败把并回判成失败（同审计缺记的口径）。
  if (receipt.outcome === 'merged') {
    try {
      overwriteDeliveryLineageEvidence({ taskId, branch, mergeCommit: receipt.mergeCommit });
    } catch (error) {
      console.warn(
        `[Stratix][gateway] 血统证据覆盖回写失败（任务 ${taskId}）：${error instanceof Error ? error.message : String(error)}` +
        '—— 并回已发生（git 动作不回退），关单门仍按台账原值判',
      );
    }
  }
  return toToolResult(ok({
    task_id: taskId,
    status: receipt.outcome,
    // 来源标记（@since task_1797854573942_16）：completed 主路**不带**这个键（逐字不变）；
    //   failed 原生并回通道带 source=failed_merged（与救援补录的 failed_rescued 区分开：
    //   那条是「账补上了」，这条是「并回这件事本产品自己做的」）。
    ...(options.receiptSource ? { source: options.receiptSource } : {}),
    // override 事实（@since task_1798569526236_40）：只在 review_override 真的开了门时带键
    //   （不给 override 的回执形状逐字不变）。
    ...(reviewOverride ? { review_override: projectReviewOverrideReceipt(reviewOverride) } : {}),
    branch,
    base_commit: baseCommit,
    merge_commit: receipt.mergeCommit,
    detail: receipt.detail,
    scene: receipt.scene,
    audit_file: DELIVERY_MERGES_AUDIT_FILE_NAME,
    poll: {
      tool: options.pollTool ?? 'stratix_task_result',
      args: options.pollTool ? {} : { task_id: taskId },
    },
  }));
});

/**
 * failed 交付的救援补录判定（@since task_1797812968636_3）：failed 信封 + 「已并回基线」可证
 *   ⇒ 这笔并回已是既成事实，放行补录。已并回证据**两梯**（@since task_1797822358372_3，鸡蛋
 *   死锁修复）：
 *   - 梯一（台账）：台账里已有该 taskId 的 merged 账目 + 探针证实「台账 mergeCommit 在当前
 *     基线血统上」⇒ 采台账的 mergeCommit（既有口径，逐字不变）；
 *   - 梯二（探针直证，本单新增）：台账**没账**（手工并回的 failed 交付全宇宙没有产生首行账的
 *     路径 —— 台账写口只通 completed 主路与 rescue 成功后，rescue 要首行账才能开 ⇒ 恒死锁）
 *     时，对信封 workspace.headCommit（交付分支头 commit）跑同一血统探针：交付 commit 在
 *     当前基线血统上 ⇒ git 事实「已并回」可证，视为已并回，mergeCommit 用探得的 head
 *     （真 merge --no-ff 并回后信封 head 本身就在基线血统上 —— 2026-12-21 git 级实证；
 *     cherry-pick 形态信封 head 恰在血统上，同样走这条梯）。
 *   两梯共守：探针证不出（false / null）⇒ null ⇒ 调用方拒收文案逐字不变。
 *
 * why 探针再证一遍而不是光信台账：台账是**人写的账**，账上写了不等于仓里真有 —— 与未并回清单
 *   「台账 + 血统双证才排除」同一把尺（governance.ts 未并回扫描），宁可拒收也不把没并回的
 *   failed 交付记成已并回。
 *
 * 双消费方（判定只此一份，两处不各写各的）：
 *   - orchestration.ts 的 stratix_delivery_merge handler（rescue=true 窄门）⇒ 拿结果补台账；
 *   - governance.ts 的 stratix_task_discard_delivery handler ⇒ 拿「非 null」直接给台账冲突拒收。
 *
 * 返回 null = 没有可补的账（缺探针 / 台账读不动 / 两梯都证不出 / 信封缺 workspace
 *   —— 调用方按各自场景给拒收文案，判定与文案分层）。信封取 unknown：JsonRecord 是
 *   orchestration.ts 的文件私型，governance 的信封形状来自 @stratix/contracts，同一函数两侧通用。
 */
export async function judgeFailedRescue(
  host: McpHost,
  envelope: unknown,
  taskId: string,
): Promise<{ branch: string; baseCommit: string; mergeCommit: string } | null> {
  // 信封形状两侧不同源（orchestration 的 JsonRecord vs governance 的 contracts 信封），
  //   只按形状取 workspace 段 —— 不判 status（调用方各自已把 failed 挡在前面）。
  const envelopeRecord = typeof envelope === 'object' && envelope !== null ? envelope as Record<string, unknown> : null;
  const workspace = envelopeRecord?.workspace;
  if (!workspace || typeof workspace !== 'object' || Array.isArray(workspace)) return null;
  const ws = workspace as Record<string, unknown>;
  const branch = typeof ws.branch === 'string' && ws.branch.length > 0 ? ws.branch : null;
  const baseCommit = typeof ws.baseCommit === 'string' && ws.baseCommit.length > 0 ? ws.baseCommit : null;
  if (!branch || !baseCommit) return null;
  // 探针缺席（stdio 等宿主）= 两梯都开不了 ⇒ null（调用方照旧拒）。
  if (!host.deliveryLineage) return null;
  const probe = host.deliveryLineage;
  // **这条交付自己的仓根**（@since task_1798740693928_4）—— 血统事实问的是「这个提交在
  //   **它自己那条线**的基线上吗」：world 交付的提交在 world 仓里，拿 server 仓问 merge-base
  //   ⇒ 探针返 null ⇒ **rescue 永远打不开**（真机：World PR#12 已真实合并，rescue 仍报
  //   「证不出并回」）。仓根事实源 = 工作区登记条目的 sourceRoot（就是那条工作区物化时的仓）。
  const repoRoot = host.dataDir
    ? (await readWorkspaceSourceRoots(host.dataDir, new Set([taskId]))).get(taskId) ?? null
    : null;
  // 梯一（台账）：台账读不动 = degraded = 整档坏 ⇒ 没有可信的账，不拿坏账当「没账」。
  //   有账才走台账梯；台账没账（missing 或该任务无记录）落到梯二 —— 手工并回的 failed 交付
  //   全宇宙没有产生首行账的路径（台账写口只通 completed 主路与 rescue 成功后），只认台账
  //   就是鸡蛋死锁（rescue 要首行账才能开，而首行账只有 rescue 能写）。
  if (host.dataDir) {
    const ledger = await readDeliveryMergeLedger(host.dataDir);
    if (ledger.state === 'ok') {
      const record = ledger.records.get(taskId);
      // mergeCommit 非空由台账读口把关（toLedgerEntry 拒空），这里不再重复判。
      if (record) {
        // 探针第二参 = 交付自己的 baseCommit（与未并回扫描的 mergeSubject 同款取法）—— 生产探针
        //   对照**当前基线**判「已并回」，不取第二参当基线（delivery-merge-node.ts 口径修正段：
        //   第二参只是契约形状位）；测试替身探针按 (head, base) 键判。
        const merged = probe(record.mergeCommit, baseCommit, repoRoot);
        return merged === true ? { branch, baseCommit, mergeCommit: record.mergeCommit } : null;
      }
    }
  }
  // 梯二（探针直证，@since task_1797822358372_3）：台账没账 ⇒ 对信封 workspace.headCommit
  //   （交付分支头 commit）跑同一血统探针 —— 证得「交付 commit 在当前基线血统上」就是已并回的
  //   git 事实，不欠账也能救（cherry-pick 形态的并回信封 head 恰在血统上，正走这条梯）。
  //   证不出（false / null）照旧 null —— 拒收文案逐字不变。
  const headCommit = typeof ws.headCommit === 'string' && ws.headCommit.trim().length > 0 ? ws.headCommit.trim() : null;
  if (!headCommit) return null;
  return probe(headCommit, baseCommit, repoRoot) === true
    ? { branch, baseCommit, mergeCommit: headCommit }
    : null;
}

/**
 * 救援补录动作（@since task_1797812968636_3）：给一笔**已并回但任务已 failed** 的交付补台账行。
 * 台账行形状与 serializedMerge 记的同构（kind/actor/taskId/branch/baseCommit/mergeCommit/outcome），
 * outcome 取 'merged' —— 既有台账读口（delivery-merge-ledger.ts）原样认账，**排除事实立即生效**。
 */
async function recordRescueMergeAudit(
  host: McpHost,
  line: DeliveryMergeAuditLine,
): Promise<void> {
  if (!host.dataDir) return;
  try {
    await appendAuditLine(host.dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME, line);
  } catch (error) {
    // 台账写失败 ⇒ 救援没落账 —— **要拦**（与 serializedMerge 的「git 动作不回退、审计缺记只告警」
    //   反侧）：这里没有任何 git 动作发生，拦得住就该拦，不把「记没记上」含糊掉。
    throw new McpToolError('internal_error', `救援台账记不上：${error instanceof Error ? error.message : String(error)}`, {
      hint: '查 service 进程日志确认 dataDir 是否可读写；没记上账就不算补录完成',
    });
  }
}

export const deliveryMergeTool: ToolSpec = {
  name: 'stratix_delivery_merge',
  domain: 'task',
  verb: 'merge',
  order: 3.55,
  readOnly: false,
  errors: ['invalid_arguments', 'task_not_found', 'illegal_transition', 'driver_not_active', 'internal_error'],
  description: [
    '把一条已交付任务的分支并回基线（git merge --no-ff）：先核对信封里的 G2 门禁证据（status=passed 且 verification 有 exitCode=0 的记录），过了才真正动手 —— 证据不足就拒收，绝不并没验过的交付。',
    '何时用：任务 completed、交付门禁已过、要把成果收进主线时（编排链的收尾步）；何时不用：任务还在跑或刚失败（先 stratix_task_result 看证据）、门禁证据缺失或未过（那是 illegal_transition，要先补验）、或只是想看并没并回（用 stratix_unmerged_deliveries 只读清单）。',
    '怎么用：task_id 必填；working tree 不干净（有未提交改动）会回 status=dirty_tree 拒收 —— 先处理现场再来；已并回回 status=already_merged（幂等回执，动作不重发）；交付内容已在基线里（交付头树与当前 HEAD 树同树）也回 already_merged（不产同树的空合并提交）。',
    '救援窄门（@since task_1797812968636_3，rescue=true；两梯证据 @since task_1797822358372_3）：任务已 failed 但交付**已被并回基线** —— 传 rescue=true 允许**补台账**（不重跑 git merge），证据两梯任一证得即放行 —— 梯一：合并台账里有该任务 outcome=merged 的账目且探针证实台账提交在当前基线血统上（merge_commit 采台账那笔）；梯二：台账没账时对信封 workspace.headCommit（交付分支头）跑同一血统探针，交付 commit 在当前基线血统上 ⇒ 已并回的 git 事实可证（merge_commit 采信封 head —— cherry-pick 手工并回的 failed 交付走这条梯，正是台账永远欠着首行账的那批）⇒ 记一笔 outcome=merged 的台账行（台账读口原样认账，未并回清单的排除立即生效），回执带 source=failed_rescued；探针证不出（不在血统 / 判不了）或信封缺 workspace 照旧拒 —— 补录不跑 git、不猜结论，git 里证不出的并回这里救不了。',
    '原生并回通道（@since task_1797854573942_16，merge_failed=true）：任务已 failed 但这次失败**留下了交付快照**（工作区分支长出过提交）⇒ 交付是可以并回基线的（典型形态：门禁全绿后死在「写交付报告」步）—— 传 merge_failed=true，本产品直接把交付并回基线并记台账，**取代**「父会话手工 git merge + rescue=true 补台账」两步绕路，回执带 source=failed_merged。资格门三道缺一不可：① 快照成形（信封 workspace.headCommit ≠ baseCommit）；② 门禁证据**不是红的**（信封里有 g2 / postMortem 段且 status ≠ passed ⇒ 拒；没有门禁段 ⇒ 放行，由你显式裁决 —— failed 任务多半死在交付复核之前，压根没有机器可核的门禁段）；③ 失败分类码不是门禁红 / 人为否决（verification_failed / write_scope_violation / delivery_evidence_incomplete / size_limit_exceeded / proxy_rejected / aborted）。任一不满足即拒（illegal_transition）—— 被门禁判死的交付绝不进主线。',
    '正门默认档（@since task_1797989670548_3）：任务已 failed 时**不传** merge_failed / rescue 也能把留交付并回 —— 快照已成形（信封 workspace.headCommit ≠ baseCommit）⇒ 默认按交付快照处置，资格门三道与 merge_failed 全量同门（一处不绕），回执带 source=delivered-from-failed，台账行 outcome=merged 外加 deliveredFromFailed:true 的终态标记（读侧台账读口原样认账，未并回清单的排除立即生效），mission checkpoint 自动留痕并回 commit（任务仍保持 failed，failed_is_truth 不动）；快照未成形（无 headCommit / head == base / 指称不可用）⇒ 照旧拒，报错写明「没留下交付快照 —— 没有可并回的交付」。rescue 与 merge_failed 不能同时传 true（两套证据口径，同时传按 invalid_arguments 拒）。',
    '假红裁决通道（@since task_1798569526236_40 · R2，review_override=true + review_evidence）：failed 交付被资格门以 **verification_failed** 拒收、而父会话复核 diff 确认交付完好（典型：验收命令自身在 worker 提交后恒空 / 恒真 ⇒ 假红。实证 task_1798565207495_26：验收命令 `test -n "$(git status --porcelain docs/ reports/)"` 在 worker 按合同提交后恒空 ⇒ verification_failed，好交付被迫整轮 R2 零内容重交付）⇒ 只带 review_override=true + review_evidence（对象：reviewer 复核人 / sampled_scope 抽查范围 / reason 理由；三字段 trim 后非空、各 ≤500 码点、不许表外键）直调 —— failed 交付快照已成形 ⇒ 走正门默认档原生并回，资格门 ②③ 由 override 强开并留痕。**开门范围只有 verification_failed 形态那一支**：资格门 ② 的任务失败码必须是 verification_failed（write_scope_violation / delivery_evidence_incomplete / size_limit_exceeded / proxy_rejected / aborted 等其余码一律不放宽），资格门 ③ 的红证据自己标的 failureCode 也必须是 verification_failed；快照成形（①）与落盘侧全部守卫（dirty tree / detached / docs 路由 / 幂等门）不因它放宽。override 不适用时照拒（错误正文与不给 override 时逐字相同，details.review_override 带出不适用原因）；**不给 override 时行为逐字不变**。留痕三处：回执带 review_override（source=review_override / 复核人 / 抽查范围 / 理由 / 被强开的失败码）、台账行多一个 reviewOverride 附加键、任务挂了编组时自动记一条 checkpoint（并回提交 + 证据）；任务保持 failed（failed_is_truth，completed/failed 状态机不动）。review_override 与 rescue=true / merge_failed=true / supersede=true 互斥（照 supersede 先例：三类既有处置裁决与复核强开同给就是自相矛盾，同给按 invalid_arguments 拒）；review_evidence 不能单独给（同样 invalid_arguments）；dry_run 预检不消费 override（它如实报红证据）；两道门本来就放行时 override 不被消费、不留痕（留痕只记「真的开了门」的事实）。',
    '边界：只在 working tree 干净时动手 —— 绝不 stash / checkout / reset 别人的现场；不 push、不改引用、不重写历史；合并失败的现场（冲突 / 未合并路径）原样保留，错误信封带 detail + scene（现场目录），人工接手后重试；同一时刻只放一个合并进仓（进程内串行化）。',
    '边界二（@since task_1797523891956_9）：HEAD 不在分支上（detached，发版部署后的项目根就是）⇒ 已并回的交付照回 already_merged 幂等（幂等判定零副作用，先问幂等再拒 @since task_1798154863587_1）；真未并回才拒收（不产没有引用指向的孤儿合并提交），死因写明回落根变量名 STRATIX_DELIVERY_MERGE_DEV_CHECKOUT 与修复线索。',
    '边界三 · docs 线交付（@since task_1798415991026_31）：交付分叉点（信封 base_commit）在 docs/product-atlas 血统上且不在 master 血统上 ⇒ 按文档线处置，**绝不并回 master**（文档线的整条分叉并进 master 就是落错仓）：配了 docs 检出（STRATIX_DOCS_PATH，缺省探主仓兄弟目录 stratix-docs）且其 HEAD 在 docs/product-atlas 上 ⇒ 在该检出里跑同一套守卫 + no-ff 合并，回执 scene 写实际合并根；没配 / 检出不在那条分支上 ⇒ 先问幂等（交付头已在 docs/product-atlas 血统上 ⇒ already_merged），真未并回才 illegal_transition，死因写明 STRATIX_DOCS_PATH 与人工并回指引。识别靠 git 事实（两条 merge-base 探针），判不了按普通交付落回既有路径。血统探针对照基线表（origin/master ∪ origin/docs/product-atlas）：文档线交付并回 + push 后判「已并回」（审计点名是哪条线），不再误报「不在 master 血统」。',
    '边界四 · 分支引用缺席窄门（@since task_1798577558521_1）：合并根里没有 refs/heads/<branch>（交付 worktree 是自含 git 仓，引用落在工作区自己的 git 目录里）时，合并前即拒 —— illegal_transition 的 details 带 error_code=branch_ref_not_in_merge_root + scene=合并根，死因含搬 ref 指引（先在合并根执行 git fetch \'<worktree目录>\' <branch> 把引用搬进来再重发本工具；worktree 被检出保护拒收时改走 pack-objects / bundle 出包入根 —— **只指引，工具不自动改任何引用**）。git 自身的通用合并失败不带 error_code 键（形状与引入前逐字一致）。',
    '边界五 · 登记头↔分支 tip 一致性闸（@since task_1798616313701_50）：并回的那份东西必须**恰好**是复核 / 登记过的那份 —— 动手前在合并根解析交付分支 refs/heads/<branch> 的 tip，与信封 workspace.headCommit 比；**分叉即拒**（并回会把没复核过的提交带进主线：git merge --no-ff 并的是 **tip**，而台账与复核证据记的是登记头 —— 实证 task_1798598851410_1 登记 head=0a334e6a、分支 tip=63e5abc2，tip 独含正式报告与 L0/L3 原始产物）。拒绝在**任何 merge / 台账写入 / 任务·编组状态变化之前**发生（零 git 副作用、零台账行），details 带 error_code=delivery_head_tip_diverged + 两个完整 sha + tip 相对登记头的独有提交数 + 改动文件清单，指引重新包装 / 登记最终交付后再试（**不自动采纳未过门的 tip**）。dry_run 预检同一把尺子：分叉 ⇒ mergeable=false、checks 里 head_tip_consistency 打红、head_tip 段带同一组事实。head=tip / 分支引用不在合并根 / 已并回 / 缺登记头等既有形态逐字不变（判不了 ≠ 判没了，不阻断）。',
    '鉴权：与 stratix_task_assign 同一把尺 —— 行使身份必须是本项目的活跃 driver，否则 driver_not_active（不可重试；身份取「driver 入参 → 端点的缺省 driver」，都没给按公共端点 external:mcp 算；审计行的 actor 就是过鉴权的那个身份）；任务信封不在当前副本作用域（instance 对不上）按 task_not_found 拒收。',
    '错误：driver_not_active（当前端点不是活跃 driver）/ task_not_found（没有这条任务，或它不在当前副本作用域）/ illegal_transition（任务没跑完 / 门禁证据不足 / 信封缺 workspace / 合并失败 —— 现场保留）/ invalid_arguments（task_id 缺失）/ internal_error（本进程没有合并端口或任务结果读口 —— stdio 等宿主）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      task_id: { type: 'string', minLength: 1, description: '要并回的交付的任务号（stratix_unmerged_deliveries 清单里的 task_id）' },
      // rescue 入参（@since task_1797812968636_3）：failed + 已并回事实的台账补录窄门 —— 缺省 false，
      //   既有调用方（completed 主路）不传它，行为与回执形状逐字不变。
      rescue: { type: 'boolean', description: '可选：true = failed 交付的救援补录（血统探针证得「已并回」才放行 —— 台账有账，或台账没账时信封交付分支头在当前基线血统上；只补台账不重跑 git）', default: false },
      // supersede 入参（@since task_1798560169407_3）：supersede 快速放行道 —— 调用方显式
      //   裁决「这份交付不做真合并，直接记已收编/superseded 终态」。缺省 false（既有调用方
      //   行为与回执形状逐字不变）。
      supersede: { type: 'boolean', description: '可选：true = supersede 快速放行（不做真合并）：交付内容已随其它交付落库（stratix_unmerged_deliveries 的 adoption 判定 partially_adopted 是典型形态）或你已裁决不再重放 diff 时用 —— 零 git 动作，直接把该交付记成 superseded 终态并把排除事实落废弃账本（未并回清单不再列它），回执 status=superseded、source=superseded。failed 交付限门禁未判死、失败码未否决两道门；与 rescue / merge_failed 互斥', default: false },
      // merge_failed 入参（@since task_1797854573942_16）：failed 交付的**原生并回**通道 ——
      //   快照已成形 + 门禁证据绿 ⇒ 本产品自己把交付并回基线（取代「父会话手工 merge +
      //   rescue=true 补台账」两步绕路）。缺省 false（既有调用方行为逐字不变）。
      merge_failed: { type: 'boolean', description: '可选：true = failed 交付的原生并回（这次失败留下了交付快照 ⇒ 直接并回基线并记台账；没快照 / 门禁判死 / 失败码被门禁或人工否决一律拒）。缺省（false）且任务已 failed ⇒ 走正门默认档：快照成形 ⇒ 并回（回执 source=delivered-from-failed、台账带 deliveredFromFailed:true、checkpoint 留痕）；快照未成形 ⇒ 拒（报错写明没有可并回的交付）', default: false },
      // dry_run 入参（@since task_1798470703170_16 · S3 T3 组 9「merge dryRun」）：零 git 动作的预检 ——
      //   过一遍并回前的全部读闸（信封 / 副本作用域 / 门禁证据 / 血统探针），回 mergeable 与逐闸结论。
      dry_run: { type: 'boolean', description: '可选：true = 只预检不并回（零 git 动作、零台账行）：过一遍信封 / 副本作用域 / 门禁证据 / 血统探针各道读闸，回 mergeable 与逐闸结论（gate_evidence / lineage_probe / workspace / checks）。completed / failed 两路同一份预检；真并回去掉 dry_run 再调一次', default: false },
      // 假红裁决通道（@since task_1798569526236_40 · R2）：review_override + review_evidence ——
      //   缺省 false / 不给 ⇒ 既有调用方行为与拒收文案逐字不变；与 supersede / rescue / merge_failed 互斥。
      review_override: { type: 'boolean', description: '可选：true = 假红显式裁决 —— 资格门因 verification_failed 拒收、父会话复核 diff 确认交付完好时强行并回并留痕（只对 verification_failed 形态开放：任务失败码与红证据原因都必须是它；其余失败码 / 落盘侧守卫照旧不放宽）。必须与 review_evidence 同给；与 rescue / merge_failed / supersede 互斥；缺省 false（不给 ⇒ 行为与错误信息逐字不变）', default: false },
      review_evidence: {
        type: 'object',
        additionalProperties: false,
        description: '可选：review_override 的复核证据（只在 review_override=true 时给；三字段 trim 后非空）',
        properties: {
          reviewer: { type: 'string', minLength: 1, maxLength: MAX_REVIEW_EVIDENCE_CODE_POINTS, description: '复核人（谁复核的 diff）' },
          sampled_scope: { type: 'string', minLength: 1, maxLength: MAX_REVIEW_EVIDENCE_CODE_POINTS, description: '抽查范围（看过哪些文件 / 哪段 diff）' },
          reason: { type: 'string', minLength: 1, maxLength: MAX_REVIEW_EVIDENCE_CODE_POINTS, description: '理由（为什么判这条红是验收命令自身的缺陷、不是交付缺陷）' },
        },
        required: ['reviewer', 'sampled_scope', 'reason'],
      },
      instance: { type: 'string', description: '可选：切到指定项目实例的作用域（缺省 = 本端点服务的那本副本）' },
      // driver 入参（@since task_1797399499333_14）：身份取「driver 入参 → 端点缺省」——
      //   端点缺省身份是**端点属性**，不是调用方属性（公共端点 external:mcp 被外部 agent 复用时，
      //   它不是项目的活跃 driver ⇒ 真实调用方被挡死，2026-12-16 真机事故同一形态）。
      driver: CALLER_DRIVER_ARG_PROPERTY,
    },
    required: ['task_id'],
  },
  async handler(args, host) {
    // 先鉴权、后干活（零副作用的先拒）：身份取「driver 入参 → 端点缺省」
    //   （@since task_1797399499333_14，与 stratix_dispatch_policy_* 同一把尺）——
    //   形状不合规当场 invalid_arguments（不静默回落），非活跃身份 driver_not_active（不可重试）。
    const driver = resolveCallerDriver(args, host);
    authorizeDriver(host, driver);
    const taskId = requireString(args, 'task_id');
    // 两梯窄门互斥（@since task_1797989670548_3）：rescue（补录已发生并回）与 merge_failed
    //   （原生并回）是两套证据口径，不给并行 —— 双 true 当场 invalid_arguments（不猜意图）。
    if (args.rescue === true && args.merge_failed === true) {
      throw new McpToolError('invalid_arguments', 'rescue 与 merge_failed 不能同时传 true —— 补录与原生并回是两套证据口径', {
        hint: '并回已发生只欠台账走 rescue=true；要本产品直接动手并回走 merge_failed=true 或直调默认档',
      });
    }
    // supersede 快速放行道（@since task_1798560169407_3）：与 rescue / merge_failed 三门互斥
    //   （supersede 是「不并、记已收编终态」的处置裁决，rescue / merge_failed 是「并」的两套
    //   证据口径 —— 同时给就是自相矛盾，当场 invalid_arguments 不猜意图）。
    if (args.supersede === true && (args.rescue === true || args.merge_failed === true)) {
      throw new McpToolError('invalid_arguments', 'supersede 与 rescue / merge_failed 不能同时传 true —— 「不并、记 superseded 终态」与「并回」是互斥的处置裁决', {
        hint: '要快速放行走 supersede=true；要真并回走 merge_failed=true（或直调默认档）；补录已发生的并回走 rescue=true',
      });
    }
    // review_override 入参形状把关（@since task_1798569526236_40 · R2）：放在碰信封之前 —— 形状不合规
    //   当场 invalid_arguments（零 IO）；缺省不给 ⇒ undefined ⇒ 下面全部路径与不给时逐字一致。
    //   互斥照 supersede 先例同形收口（SPEC 原文：override 与 supersede / rescue / merge_failed
    //   同给 ⇒ invalid_arguments）—— override 是「复核后强开」的第四类处置裁决，与既有三类
    //   （补录 / 原生并回显式档 / 快速放行）同给就是自相矛盾；强开走法是**只带** override 直调
    //   （failed 快照成形 ⇒ 正门默认档）。
    const reviewOverride = readReviewOverride(args);
    if (reviewOverride !== undefined && (args.rescue === true || args.merge_failed === true || args.supersede === true)) {
      throw new McpToolError('invalid_arguments', 'review_override 与 rescue / merge_failed / supersede 不能同时给 —— 「复核后强开并回」与补录 / 原生并回显式档 / 快速放行是互斥的处置裁决', {
        hint: '资格门因 verification_failed 拒收要强开就只带 review_override=true + review_evidence 直调（failed 快照成形 ⇒ 正门默认档）；补录走 rescue=true；显式原生并回走 merge_failed=true；快速放行走 supersede=true',
      });
    }
    const taskResults = requirePort(host.taskResults, '任务结果读口', '未接 service 的宿主');
    const envelope = await taskResults.get(taskId);
    if (!envelope) {
      throw new McpToolError('task_not_found', `任务 ${taskId} 不存在（或没有结果信封）`, {
        hint: '用 stratix_unmerged_deliveries 查清单里的 task_id',
      });
    }
    const instanceId = optionalString(args, 'instance');
    if (!inInstanceScope(envelope, instanceId ?? null)) {
      throw new McpToolError('task_not_found', `任务 ${taskId} 不在当前副本作用域 —— 没有可合并的交付`, {
        hint: '切到那条交付所属的副本再并；本工具不跨副本动手',
      });
    }
    // ── dry_run 预检（@since task_1798470703170_16 · S3 T3 组 9）：到这里（信封在 + 作用域对）之后
    //   全是**读**闸 —— 不派 git、不写台账，逐闸给结论。放在 completed / failed 两路的分岔之前 ⇒
    //   两路同一份预检；探针判不了（false/null 且探针缺席）如实报 unknown（判不了 ≠ 判没了，不猜）。
    if (optionalBoolean(args, 'dry_run', false) === true) {
      const record = envelope as JsonRecord;
      const workspace = record.workspace as JsonRecord | null | undefined;
      const branch = typeof workspace?.branch === 'string' && workspace.branch.length > 0 ? workspace.branch : null;
      const baseCommit = typeof workspace?.baseCommit === 'string' && workspace.baseCommit.length > 0 ? workspace.baseCommit : null;
      const headCommit = typeof workspace?.headCommit === 'string' && workspace.headCommit.length > 0 ? workspace.headCommit : null;
      const workspaceOk = branch !== null && baseCommit !== null && headCommit !== null;
      const gate = envelope.status === 'failed' ? judgeFailedGateEvidence(record) : judgeGateEvidence(record);
      const probe = host.deliveryLineage;
      // **这条交付自己的仓根**（@since task_1798740693928_4）—— 血统事实要在**它自己那条线**
      //   的仓里问（world 交付拿 server 仓问 ⇒ 恒判不出 ⇒ 预检永远说「不在基线上」）。
      const dryRunRepoRoot = host.dataDir
        ? (await readWorkspaceSourceRoots(host.dataDir, new Set([taskId]))).get(taskId) ?? null
        : null;
      // 探针缺席（stdio 等宿主）或快照没成形（拿不到 head / base）都如实报 unknown —— 判不了 ≠ 判没了。
      const lineage = !probe || !headCommit || !baseCommit
        ? 'unknown'
        : probe(headCommit, baseCommit, dryRunRepoRoot) === true
          ? 'on_baseline'
          : probe(headCommit, baseCommit, dryRunRepoRoot) === false
            ? 'off_baseline'
            : 'unknown';
      // 登记头 ↔ 分支 tip 一致性闸（@since task_1798616313701_50）—— 与真合并**同一把尺子**
      //   （同一个 verdict；判不了 ⇒ 不阻断，见 judgeHeadTipGate）。
      const headTip = judgeHeadTipGate(host, record);
      const checks: readonly { readonly check: string; readonly ok: boolean; readonly why: string }[] = [
        {
          check: 'workspace_formed',
          ok: workspaceOk,
          why: workspaceOk
            ? `交付快照成形（branch=${branch}，base=${String(baseCommit).slice(0, 8)}…，head=${String(headCommit).slice(0, 8)}…）`
            : '信封缺 workspace 段的 branch / baseCommit / headCommit（并回需要这三样）',
        },
        {
          check: 'gate_evidence',
          ok: gate.passed,
          why: gate.why ?? (envelope.status === 'failed'
            ? '无红的门禁证据（failed 档只拦红证据，没判 ≠ 判死）'
            : '门禁证据绿（G2 passed 且有 exitCode=0 的验证记录）'),
        },
        {
          check: 'head_tip_consistency',
          ok: headTip.passed,
          why: headTip.verdict?.why ?? '登记头 / 分支 tip 一致性探针缺席（判不了，不阻断）',
        },
      ];
      const mergeable = checks.every((item) => item.ok);
      return toToolResult(ok({
        task_id: taskId,
        dry_run: true,
        status: envelope.status,
        mergeable,
        gate_evidence: gate.passed ? 'green' : 'red',
        lineage_probe: lineage,
        workspace: { branch, base_commit: baseCommit, head_commit: headCommit },
        head_tip: headTip.verdict === null ? null : {
          status: headTip.verdict.kind,
          branch: headTip.verdict.branch,
          registered_head: headTip.verdict.registeredHead,
          branch_tip: headTip.verdict.branchTip,
          unique_commit_count: headTip.verdict.uniqueCommitCount,
          changed_files: headTip.verdict.changedFiles === null ? null : [...headTip.verdict.changedFiles],
          blocking: headTip.verdict.blocking,
          // rebase 重写链窄豁免的结论（@since task_1798621012056_77 · R3）：null = 本次没问；
          //   equivalent=true ⇒ tip 侧重写链与登记交付**逐提交 patch 等价**（并回不引入新内容）。
          rebased_chain: headTip.verdict.rebasedChain === undefined || headTip.verdict.rebasedChain === null
            ? null
            : {
              equivalent: headTip.verdict.rebasedChain.equivalent,
              registered_commit_count: headTip.verdict.rebasedChain.registeredCommitCount,
              tip_commit_count: headTip.verdict.rebasedChain.tipCommitCount,
            },
          why: headTip.verdict.why,
        },
        checks,
        next: mergeable
          ? '预检通过：去掉 dry_run 再调一次即真正并回（git 动作在落盘侧，失败现场保留纪律不变）'
          : '预检不通过：先过红的那道闸（workspace 段 / 门禁证据 / 登记头↔分支 tip 一致性）再回来',
      }));
    }
    // supersede 窄门（@since task_1798560169407_3）：统一分支，**completed / failed /
    //   cancelled 三个终态相位都放行** —— supersede 的语义是「这份交付不再并回、按已收编
    //   终态关闭」，它的输入是**交付**（信封 workspace 段的 branch / base），不是任务相位：
    //   failed 留快照的交付同样适用（内容已随其它交付落库的失败快照，重放只会撞冲突 ——
    //   真机 task_1798494336084_12 形态）。资格门（不绕）：
    //   ① 任务必须已到终态（没跑完的没有「不再并回」可言）；
    //   ② 门禁证据**不是红的**（g2 / 验尸段存在且 status ≠ passed ⇒ 拒 —— 被门禁判死的
    //      交付不许记成已收编；没有门禁段 ⇒ 放行，由本次显式 supersede 裁决，与 failed
    //      并回通道同一口径）；
    //   ③ 失败码不是门禁红 / 人为否决（同 failed 并回通道的否定名单 —— 否定裁决优先于放行）。
    //   过了就经 serializedMerge（进程内串行化同一把锁）落 superseded 分岔：落盘侧零 git
    //   动作回 superseded 回执，排除事实落废弃账本，回执带 adoption 复算证据（只作参考，
    //   不构成门禁 —— 裁决权在调用方）。gateEvidence 显式传「已过」：绿门检查
    //   （judgeGateEvidence）是**真并回**的资格门，supersede 不重放 diff 就不问它 ——
    //   红证据已在 ② 拦掉。
    if (args.supersede === true) {
      if (envelope.status !== 'completed' && envelope.status !== 'failed' && envelope.status !== 'cancelled') {
        throw new McpToolError('illegal_transition', `任务 ${taskId} 还没跑完（当前状态 ${envelope.status}）—— 交付还没成形，无从 supersede`, {
          hint: '等它到终态再处置；正在跑的任务没有「不再并回」可言',
        });
      }
      const record = envelope as JsonRecord;
      const gate = judgeFailedGateEvidence(record);
      if (!gate.passed) {
        throw new McpToolError('illegal_transition', `任务 ${taskId} 的交付被门禁判死 —— 不给 supersede 放行（${gate.why ?? '门禁证据是红的'}）`, {
          hint: '被门禁判死的交付不许记成已收编 —— 先让 worker 补齐交付物再重派，或人工核对后另行处置',
        });
      }
      const failureCode = typeof record.failureCode === 'string' ? record.failureCode : null;
      if (failureCode !== null && FAILED_ABORT_EXEMPT_FAILURE_CODES.has(failureCode)) {
        throw new McpToolError('illegal_transition', `任务 ${taskId} 的交付被门禁或人工否决（${failureCode}）—— 不给 supersede 放行`, {
          hint: '被否决的交付不许记成已收编 —— 否定裁决优先于快速放行',
        });
      }
      const receipt = await serializedMerge(host, record, taskId, driver, {
        supersede: true,
        gateEvidence: { passed: true, why: null },
        adoptionNote: await supersedeAdoptionEvidence(host, taskId, record),
      });
      // 豁免重 settle（m30-R2）：superseded 也是一条处置终态 —— 若该交付实质早已并回
      //   （adoption 内容级证据），这次重评正好把挂着它的纯报告豁免编组受控关单；
      //   判不了 / 未并回 ⇒ 相位不动（与既有失败路径同一纪律）。
      await settleExemptDeliveriesOnMerge(host, taskId);
      return receipt;
    }
    if (envelope.status !== 'completed') {
      // failed 窄门（@since task_1797812968636_3）：任务已 failed、但交付**已被并回基线**
      //   （父会话手工 merge、stratix_delivery_merge 因 failed 拒收过 ⇒ 台账没记）—— 这笔并回
      //   已是无法回退的 git 世界动作，只欠一笔台账。允许**补录**（不重新跑 git merge）：
      //   探针证实「交付 head 在当前基线血统上」才放行，证不出照旧拒（failed_is_truth：宁可拒
      //   也不把没并回的 failed 交付记成已并回）。其它非终态照旧逐字拒 —— completed 路径
      //   一个字不动（本门只在 status !== 'completed' 里走）。
      if (envelope.status === 'failed' && args.rescue === true) {
        const rescue = await judgeFailedRescue(host, envelope as JsonRecord, taskId);
        if (rescue) {
          await recordRescueMergeAudit(host, {
            kind: 'delivery_merge',
            at: Date.now(),
            actor: driver,
            taskId,
            branch: rescue.branch,
            baseCommit: rescue.baseCommit,
            mergeCommit: rescue.mergeCommit,
            outcome: 'merged',
          });
          // 豁免重 settle（m30-R2）：账补上了（= 并回成功）就评一次交付挂的编组任务 ——
          //   纯报告豁免单在这里就能受控关单（判不了 ⇒ 相位不动）。
          const rescueReceipt = toToolResult(ok({
            task_id: taskId,
            status: 'merged' as const,
            source: 'failed_rescued',
            branch: rescue.branch,
            base_commit: rescue.baseCommit,
            merge_commit: rescue.mergeCommit,
            detail: 'failed 交付的并回已是既成事实（基线血统证实），本回执只补台账、未重跑 git merge',
            scene: null,
            audit_file: DELIVERY_MERGES_AUDIT_FILE_NAME,
            poll: { tool: 'stratix_unmerged_deliveries', args: {} },
          }));
          await settleExemptDeliveriesOnMerge(host, taskId);
          return rescueReceipt;
        }
        // 走到这 = 三块证缺了一块（台账没账 / 探针判不出 / 信封缺 workspace）—— 照旧拒。
        //   文案与既有拒绝同型：failed 但没证实「已并回」⇒ 没有可合并的交付。
        throw new McpToolError('illegal_transition', `任务 ${taskId} 已 failed，且没有「交付已并回基线」的证据 —— 没有可补录的账`, {
          hint: '补录的前提是并回**真的发生过**（合并台账有账且探针证实血统）——没并回的失败交付走 stratix_task_discard_delivery 废弃',
        });
      }
      // —— failed 两档（@since task_1797854573942_16 显式 merge_failed=true；
      //   @since task_1797989670548_3 直调默认档）——
      //   任务已 failed，但这次失败**留下了交付快照**（工作区分支长出过提交）⇒ 交付是**可并回**的
      //   （真机 m35：门禁全绿后死在「写交付报告」步）。显式裁决走 merge_failed=true；
      //   直调（两个窄门都没传）= 默认按交付快照处置 —— 这正是本次要补的正门：
      //   账面（mission checkpoint「交付可经 stratix_delivery_merge 并回」）与工具行为
      //   （「还没跑完」拒收）互相矛盾，直调永远撞死。两档共用同一套资格门与落盘侧，
      //   不新增第二套 merge 管线。
      // 资格门三道（缺一不可，宁可拒也不把**被否定**的交付塞进主线）：
      //   ① **快照成形**（交付状态维的判据单源：core 侧 failed-delivery-disposition.ts）；
      //   ② **没有红的门禁证据**（g2 / 验尸段存在且 status ≠ passed ⇒ 拒；没有证据 ⇒ 放行，
      //      由父会话裁决 —— 显式 merge_failed=true 是裁决动作；直调默认档沿用同一道门的
      //      同一判据，门禁**没判** ≠ 门禁判死）；
      //   ③ **失败码不是门禁红 / 人为否决**（交付本身被否定的，不许并回）。
      if (envelope.status === 'failed') {
        const record = envelope as JsonRecord;
        const workspace = record.workspace as JsonRecord | null | undefined;
        const headCommit = typeof workspace?.headCommit === 'string' && workspace.headCommit.trim().length > 0
          ? workspace.headCommit.trim()
          : null;
        const baseCommit = typeof workspace?.baseCommit === 'string' && workspace.baseCommit.trim().length > 0
          ? workspace.baseCommit.trim()
          : null;
        if (failedDeliveryState({ headCommit, baseCommit }) !== 'formed') {
          throw new McpToolError('illegal_transition', quoteUnformedDeliveryRejection(taskId), {
            hint: quoteUnformedDeliveryHint(),
          });
        }
        const failureCode = typeof record.failureCode === 'string' ? record.failureCode : null;
        const gate = judgeFailedGateEvidence(record);
        // review_override（@since task_1798569526236_40 · R2）：只在 ②③ 两道因 verification_failed
        //   拒收时强开。不给 ⇒ overrideVerdict=null ⇒ 下面两条拒收与既有路径逐字一致（判序也一致：
        //   先 ② 后 ③；judgeFailedGateEvidence 是纯函数，提前算不改任何行为）。给了但不适用 ⇒ 照拒，
        //   错误正文不变、details.review_override 带出不适用原因。
        const overrideVerdict = reviewOverride !== undefined
          ? judgeReviewOverrideGate(record, failureCode, gate)
          : null;
        const overrideOpens = overrideVerdict?.opens === true;
        if (failureCode !== null && FAILED_ABORT_EXEMPT_FAILURE_CODES.has(failureCode) && !overrideOpens) {
          throw new McpToolError('illegal_transition', `任务 ${taskId} 的交付被门禁或人工否决（${failureCode}）—— 不给并回`, {
            hint: '门禁红 / 人为否决的交付不进主线；先让 worker 补齐交付物再重派',
            ...(overrideVerdict ? { details: { review_override: { applied: false, why: overrideVerdict.why } } } : {}),
          });
        }
        if (!gate.passed && !overrideOpens) {
          throw new McpToolError('illegal_transition', `任务 ${taskId} 的交付被门禁判死 —— 不给并回（${gate.why}）`, {
            hint: '门禁判死的交付不进主线；先让 worker 补齐交付物再重派（或走 stratix_task_discard_delivery 废弃）',
            ...(overrideVerdict ? { details: { review_override: { applied: false, why: overrideVerdict.why } } } : {}),
          });
        }
        // override 真的被消费 = 两道门里至少有一道是靠它开的（两道本来就都放行 ⇒ 不算、不留痕）。
        const overrideUsed = overrideOpens
          && ((failureCode !== null && FAILED_ABORT_EXEMPT_FAILURE_CODES.has(failureCode)) || !gate.passed);
        // 两档分岔只影响**回执来源键 / 台账附加键**（资格门与落盘侧一处不绕）：
        //   显式裁决 = 回执 source=failed_merged（既有形状逐字不变）；
        //   直调默认档 = 回执 source=delivered-from-failed + 台账行带 deliveredFromFailed:true
        //   （「不再永远挂 failed」的终态标记；读侧台账读口原样认 outcome=merged）。
        const explicitRuling = args.merge_failed === true;
        // 并回动作（serializedMerge 失败时抛 McpToolError，走不到 settle / 留痕 ——
        //   失败现场不评、不关单、不留痕）。
        const receipt = await serializedMerge(host, record, taskId, driver, {
          gateEvidence: gate,
          receiptSource: explicitRuling ? 'failed_merged' : DELIVERED_FROM_FAILED_SOURCE,
          pollTool: 'stratix_unmerged_deliveries',
          ...(explicitRuling ? {} : { ledgerExtraKeys: { [LEDGER_DELIVERED_FROM_FAILED_KEY]: true } }),
          ...(overrideUsed && reviewOverride ? { reviewOverride } : {}),
        });
        // checkpoint 自动留痕并回 commit（@since task_1797989670548_3，SPEC ②）：镜像里查不到
        //   归属 ⇒ 静默跳过（零放大）；already_merged / dirty_tree（status ≠ merged）不留痕、
        //   如实跳过 —— 留痕只记「真的并上了」的事实。
        const receiptEnvelope = receipt.structuredContent as
          | { ok: boolean; data?: { status?: string; merge_commit?: string | null } }
          | undefined;
        const mergeCommit = receiptEnvelope?.ok === true && receiptEnvelope.data?.status === 'merged'
          ? receiptEnvelope.data.merge_commit ?? null
          : null;
        noteFailedMergeCheckpoint(host, taskId, mergeCommit);
        // override 事实的任务事件留痕（@since task_1798569526236_40 · R2）：只在 override 真的开了门
        //   且真的并上了时记（already_merged / dirty_tree 不记 —— 留痕只记事实）。
        if (overrideUsed && reviewOverride) noteReviewOverrideCheckpoint(host, taskId, mergeCommit, reviewOverride);
        // 豁免重 settle（m30-R2）：并回成功后再评一次交付挂的编组任务。
        await settleExemptDeliveriesOnMerge(host, taskId);
        return receipt;
      }
      throw new McpToolError('illegal_transition', `任务 ${taskId} 还没跑完（当前状态 ${envelope.status}）—— 交付还没成形`, {
        hint: '等它到 completed 再并；失败交付走 stratix_task_discard_delivery',
      });
    }
    // 豁免重 settle（m30-R2）：completed 主路并回成功后再评一次交付挂的编组任务 ——
    //   serializedMerge 失败时抛 McpToolError，走不到这里（失败不评、不关单）。
    const receipt = await serializedMerge(host, envelope as JsonRecord, taskId, driver);
    await settleExemptDeliveriesOnMerge(host, taskId);
    return receipt;
  },
};

/* ══════════════════ §3 stratix_release_deploy ══════════════════ */

const serializedDeploy = serializer(async (
  host: McpHost,
  expectedCommit: string | undefined,
  driver: string,
): Promise<ReturnType<typeof toToolResult>> => {
  const deployPort = requirePort(host.releaseDeploy, '发版端口', '未接执行环的宿主');
  // 审计 actor = **过鉴权的那个身份**（@since task_1797399499333_14）。
  const actor = driver;
  const receipt = await deployPort({
    ...(expectedCommit !== undefined ? { expectedCommit } : {}),
    actor,
    projectRoot: process.cwd(),
  });
  if (host.dataDir) {
    try {
      await appendAuditLine(host.dataDir, RELEASE_DEPLOYS_AUDIT_FILE_NAME, {
        kind: 'release_deploy',
        at: Date.now(),
        actor,
        expectedCommit: expectedCommit ?? null,
        observedCommit: receipt.observedCommit ?? null,
        restarted: receipt.restarted,
        outcome: receipt.outcome,
      });
    } catch (error) {
      // 重启通道 / 核对都是**已发生**的世界动作（回退不了）—— 审计缺记只告警不拦（文件头 §4）。
      console.warn(`[Stratix][gateway] 发版审计记不上（${error instanceof Error ? error.message : String(error)}）—— 发版动作不回退`);
    }
  }
  if (receipt.outcome === 'failed') {
    throw new McpToolError('internal_error', `发版没成：${receipt.detail ?? '未知死因'}`, {
      retryable: false,
      hint: receipt.restarted
        ? '重启通道已发、核对没过 —— 现场保留，人工核对后重试或用进程管理器重启'
        : '重启通道没发出去 —— 用你的进程管理器重启（如 npm run dev:stop 后 npm run dev），再回来核对',
      details: {
        restarted: receipt.restarted,
        observed_commit: receipt.observedCommit,
        ...(expectedCommit !== undefined ? { expected_commit: expectedCommit } : {}),
        ...(receipt.detail ? { detail: receipt.detail } : {}),
      },
    });
  }
  return toToolResult(ok({
    status: receipt.outcome,
    restarted: receipt.restarted,
    observed_commit: receipt.observedCommit,
    commit_matched: receipt.commitMatched,
    elapsed_ms: receipt.elapsedMs,
    ...(receipt.detail ? { detail: receipt.detail } : {}),
    audit_file: RELEASE_DEPLOYS_AUDIT_FILE_NAME,
  }));
});

export const releaseDeployTool: ToolSpec = {
  name: 'stratix_release_deploy',
  domain: 'release',
  verb: 'deploy',
  order: 33,
  readOnly: false,
  errors: ['invalid_arguments', 'illegal_transition', 'driver_not_active', 'internal_error'],
  description: [
    '把当前运行中的实例推成一次「发版」：重启通道（读显式注册的 pid 登记文件；**自己的 pid 永不杀** —— 重启自己不可能）→ health.commit 固定预算核对 → 结构化回执；核对失败现场保留、绝不自动回滚。',
    '何时用：编排链的终步 —— 任务交付都并回了，要把运行中的实例切到新提交上并留下核对回执；何时不用：只想看现在跑的是哪个提交（GET /api/health 就有，不用发版）、或没把握这次改动能健康起得来（先在别处验证）。',
    '怎么用：expected_commit 可选（给了就必须核对上才算 deployed；不给 = 核对可达性）；instance 可选（缺省 = 本实例；**别的实例本原语不覆盖** —— 每本副本走自己的端点，跨实例批量是编排器的事）；健康实例只回 status=verify_only（幂等：健康实例绝不杀；要真重启先在进程管理器里停掉它）。',
    '边界：重启通道只走显式注册的 pid 登记文件（scripts/dev.mjs 的 dev-processes.json）；health 不可达且没有登记文件就如实报 failed（绝不自作主张 SIGKILL 别的进程或猜 pid）；SIGTERM 是唯一信号（预算内没退完就如实报，不升级信号）；pid 登记文件属于别的仓根也不动；health 轮询固定预算（缺省 10s/500ms），拿到 commit 才比对。',
    '鉴权：与 stratix_task_assign 同一把尺 —— 行使身份必须是本项目的活跃 driver，否则 driver_not_active（不可重试；身份取「driver 入参 → 端点的缺省 driver」，都没给按公共端点 external:mcp 算；审计行的 actor 就是过鉴权的那个身份）。',
    '错误：driver_not_active（当前端点不是活跃 driver）/ illegal_transition（instance 不是本端点服务的副本 —— 本原语不跨实例动手）/ internal_error（通道缺席 / health 不可达 / commit 核对不一致 / 本进程没有发版端口 —— 回执 details 带 restarted / observed_commit）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      instance: { type: 'string', description: '可选：目标实例 id（缺省 = 本实例；别的实例本原语不覆盖）' },
      expected_commit: { type: 'string', description: '可选：期望的运行中提交（40 位或短 SHA；给了就必须核对上）' },
      // driver 入参（@since task_1797399499333_14）：身份取「driver 入参 → 端点缺省」（同上）。
      driver: CALLER_DRIVER_ARG_PROPERTY,
    },
    required: [],
  },
  async handler(args, host) {
    // 先鉴权、后干活（零副作用的先拒）：身份取「driver 入参 → 端点缺省」（@since task_1797399499333_14）。
    const driver = resolveCallerDriver(args, host);
    authorizeDriver(host, driver);
    const expectedCommit = optionalString(args, 'expected_commit');
    const instance = optionalString(args, 'instance');
    if (instance !== undefined) {
      const endpointScope = host.getWorldState().activeInstanceId ?? DEFAULT_INSTANCE_ID;
      if (instance !== endpointScope) {
        throw new McpToolError('illegal_transition', `实例 ${instance} 的发版不归本端点管 —— 本原语只覆盖本端点服务的副本（每本副本走自己的 /mcp 端点；跨实例批量是编排器的事）`, {
          hint: '切到那本副本的 /mcp 端点再发，或由编排器逐实例调用',
        });
      }
    }
    return serializedDeploy(host, expectedCommit, driver);
  },
};

/* ══════════════════ §4 stratix_escalate_report ══════════════════ */

/**
 * 升级台账 + 审计的一致性写口（discard 的 markDeliveryDiscard 同款纪律）：
 * 账本先写、审计后记；审计记不上 ⇒ **账本回退**（把刚追加的那行撤掉，历史行不受影响）
 * 并抛 internal_error —— 投递没落账就不算投出去（不静默吞掉）。
 */
const serializedEscalate = serializer(async (
  host: McpHost,
  input: {
    readonly event: string;
    readonly level: 'copilot' | 'human';
    readonly taskId: string | null;
    readonly context: string | null;
    readonly by: string;
  },
): Promise<ReturnType<typeof toToolResult>> => {
  const dataDir = requirePort(host.dataDir, '落盘目录', '未接 dataDir 的宿主');
  const at = Date.now();
  // 升级号铸造（@since task_1798470703170_16 · S3 T3 组 8「escalate_get/wait + question 关联 escalateId」）：
  //   `esc_<at>_<序号>` —— 序号 = 本次投递时台账已有行数 + 1（同毫秒多次投递也不撞：序号单调递增）。
  //   台账行与回执带同一个号（get / wait / question 关联都按它读回）；老台账行（本单之前落的）没有
  //   这个键 ⇒ get/wait 按 task_not_found 拒（提示文案已写明是老行）—— 不回填历史，历史不改写。
  const previous = await readLedgerLines(dataDir, ESCALATIONS_LEDGER_FILE_NAME);
  const escalateId = `esc_${at}_${previous.length + 1}`;
  const deliveredTo = input.level === 'human'
    ? path.join('escalations', 'human', `${at}-${input.event}.jsonl`)
    : null;

  const ledgerLine: JsonRecord = {
    kind: 'escalation',
    escalate_id: escalateId,
    at,
    level: input.level,
    event: input.event,
    task_id: input.taskId,
    context: input.context,
    by: input.by,
    ...(deliveredTo !== null ? { delivered_to: deliveredTo } : {}),
  };
  const auditLine: EscalationAuditLine = {
    kind: 'escalation_audit',
    at,
    actor: input.by,
    level: input.level,
    event: input.event,
    taskId: input.taskId,
    outcome: 'delivered',
  };

  try {
    await writeLedgerLines(
      dataDir,
      ESCALATIONS_LEDGER_FILE_NAME,
      [...previous, ledgerLine].slice(-ORCHESTRATION_AUDIT_MAX_LINES),
    );
  } catch (error) {
    // 台账首写都没成 ⇒ 投递没落账（与审计失败同一句话 —— 不算投出去，不静默吞）。
    throw new McpToolError('internal_error', `升级投递落盘失败：${error instanceof Error ? error.message : String(error)}`, {
      hint: '查 service 进程日志确认 dataDir 是否可读写',
    });
  }
  try {
    await appendAuditLine(dataDir, ESCALATIONS_AUDIT_FILE_NAME, auditLine);
    if (deliveredTo !== null) {
      // 人类通道的投递落点：一行 jsonl（台账行的同形状落点文件）—— 有「投到哪了」可指。
      const target = path.join(dataDir, deliveredTo);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.appendFile(target, `${JSON.stringify(ledgerLine)}\n`, { encoding: 'utf8', flag: 'a' });
    }
  } catch (error) {
    // 审计记不上 ⇒ 账本回退（把刚追加的那行撤掉；历史行不受影响 —— discard 同款）。
    try {
      await writeLedgerLines(dataDir, ESCALATIONS_LEDGER_FILE_NAME, previous.slice(-ORCHESTRATION_AUDIT_MAX_LINES));
    } catch { /* 回退也失败：失败审计如实喊一声（下面），不再静默吞 */ }
    try {
      await appendAuditLine(dataDir, ESCALATIONS_AUDIT_FILE_NAME, {
        kind: 'escalation_audit',
        at,
        actor: input.by,
        level: input.level,
        event: input.event,
        taskId: input.taskId,
        outcome: 'ledger_failed',
      });
    } catch { /* 连失败审计都记不上：没有第三落点，只能靠进程日志 */ }
    throw new McpToolError('internal_error', `升级投递落盘失败：${error instanceof Error ? error.message : String(error)}`, {
      hint: '查 service 进程日志确认 dataDir 是否可读写；账本回退已做（历史行不受影响）',
    });
  }
  return toToolResult(ok({
    status: 'delivered',
    escalate_id: escalateId,
    level: input.level,
    event: input.event,
    task_id: input.taskId,
    delivered_to: deliveredTo,
    escalation_file: ESCALATIONS_LEDGER_FILE_NAME,
    audit_file: ESCALATIONS_AUDIT_FILE_NAME,
    at,
    by: input.by,
  }));
});

export const escalateReportTool: ToolSpec = {
  name: 'stratix_escalate_report',
  domain: 'escalate',
  verb: 'report',
  order: 34,
  readOnly: false,
  errors: ['invalid_arguments', 'driver_not_active', 'internal_error'],
  description: [
    '把一条编排事件按 level 投递出去并留痕：level=copilot 走副驾事件档案的追加口（copilot-events.jsonl 同一面，事件包 append 是 fire-and-forget），level=human 落人类通道台账（escalations.jsonl + escalations/human/ 落点文件）；回执带台账 / 审计文件名与落点，可追溯。',
    '何时用：编排循环里判出「要升级」的事件（任务反复失败 / 门禁不过 / 发版核对不一致 / 依赖死锁）；何时不用：日常进度汇报（那是事件档案自己的事，不走这个口）—— 分级**规则**（哪类事件该升到哪级）不在本工具里，它属于编排策略（调用方自己判）。',
    '怎么用：event 必填（一个机器可读的短标识，如 verification_loop_failed）；level 必填（copilot / human）；task_id 可选（升级归属的任务号）；context 可选（面向人的一句话死因，≤500 码点，逐字落台账）。',
    '边界：只做**投递动作与留痕** —— 不做重试策略、不做分级规则、不阻塞调用方（投递失败如实报 internal_error，账本回退，不静默吞掉）；level=copilot 时事件包只记档案（扇出给副驾是档案口的既有语义），level=human 时另落一份人类可读的落点文件。',
    '鉴权：与 stratix_task_assign 同一把尺 —— 行使身份必须是本项目的活跃 driver，否则 driver_not_active（不可重试；身份取「driver 入参 → 端点的缺省 driver」，都没给按公共端点 external:mcp 算；审计行的 actor 就是过鉴权的那个身份）。',
    '错误：driver_not_active（当前端点不是活跃 driver）/ invalid_arguments（event / level 缺失或形状不对 / context 超长）/ internal_error（本进程没有落盘目录，或写台账 / 审计失败 —— 账本已回退）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      event: { type: 'string', minLength: 1, maxLength: 120, description: '机器可读的事件短标识（如 verification_loop_failed）' },
      level: { type: 'string', enum: ['copilot', 'human'], description: '投递通道：copilot = 副驾事件档案；human = 人类通道台账 + 落点文件' },
      task_id: { type: 'string', description: '可选：升级归属的任务号' },
      context: { type: 'string', maxLength: MAX_ESCALATION_CONTEXT_CODE_POINTS, description: `可选：面向人的一句话死因（≤${MAX_ESCALATION_CONTEXT_CODE_POINTS} 码点，逐字落台账）` },
      // driver 入参（@since task_1797399499333_14）：身份取「driver 入参 → 端点缺省」（同上）。
      driver: CALLER_DRIVER_ARG_PROPERTY,
    },
    required: ['event', 'level'],
  },
  async handler(args, host) {
    // 先鉴权、后干活（零副作用的先拒）：身份取「driver 入参 → 端点缺省」（@since task_1797399499333_14）。
    const driver = resolveCallerDriver(args, host);
    authorizeDriver(host, driver);
    const event = requireString(args, 'event');
    const level = optionalString(args, 'level');
    if (level !== 'copilot' && level !== 'human') {
      throw new McpToolError('invalid_arguments', 'level 只能是 copilot / human');
    }
    const taskId = optionalString(args, 'task_id') ?? null;
    const contextRaw = optionalString(args, 'context');
    if (contextRaw !== undefined && countCodePoints(contextRaw) > MAX_ESCALATION_CONTEXT_CODE_POINTS) {
      throw new McpToolError('invalid_arguments', `context 超过 ${MAX_ESCALATION_CONTEXT_CODE_POINTS} 码点上限`, {
        hint: '把死因压短后重试（context 会逐字落台账）',
      });
    }
    return serializedEscalate(host, {
      event,
      level,
      taskId,
      context: contextRaw ?? null,
      // 留痕记**过鉴权的那个身份**（@since task_1797399499333_14）：台账行的 by 与审计行的 actor 同源。
      by: driver,
    });
  },
};
