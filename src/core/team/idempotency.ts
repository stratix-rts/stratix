/**
 * 文件职责：一句话建队的**幂等账纯契约**（@since task_1798860272026_1 · mission_1798860184562_1）。
 *
 * ============ 为什么要有这一层 ============
 *   一句话建队是**给人用的写操作**：网络 retries、Gateway 重启或调用方不确定首调结果时，
 *   同一个 `idempotencyKey` 不能复制一支团队。改前 `team-bootstrap.ts` 只有一份 32 条的**进程内 FIFO**
 *   （`reports/design/one-sentence-team-r7.md` 已实测：同 key 跨重启再建一队，名册 7 → 10）。
 *   ⇒ 本文件把「幂等账是什么」定成**纯契约**（无 IO、无 Node 依赖），落盘那一半在
 *   `src/app/services/team-idempotency-store.ts`（Node 文件账，原子替换写）。
 *
 * ============ 纯契约要钉死的三件事 ============
 *   1. **作用域 = 实例 id + 幂等键**：不同实例允许各自用同一个 key，互不串回执
 *      （同 key 在 A 实例建队，B 实例照旧能建自己的队）。
 *   2. **记录有两态**：`pending`（意图已持久化、执行中）与 `completed`（终回执已落）。
 *      pending 是**未决**记录 —— 不得被静默淘汰，也不得让同键再执行一次建队。
 *   3. **保留完整终回执**：记的是**首次调用的完整最终 data**（不是 mission id）⇒
 *      回放是「原样再给一次」，不是「按 id 重建一份近似品」。
 *
 * ============ 淘汰口径（FIFO 的加固版）============
 *   既有 32 条 FIFO 的语义保留（内存有界），但**只淘汰已完成记录**：
 *   未决（pending）记录宁可让账本临时超限也不丢 —— 丢一条 pending = 允许同键再建一队。
 *
 * 禁止事项：
 *   1. 在本文件里 import `fs` / `path` / 任何 Node API —— IO 只在 app 层那一份实现里；
 *   2. 在本文件里放业务裁决（队形 / 人数 / 护栏）—— 那是 `mcp/tools/team-bootstrap.ts` 的活；
 *   3. 把「键」退化成只有 `idempotencyKey`（丢实例作用域 = 跨实例串回执）。
 *
 * @since task_1798860272026_1（mission_1798860184562_1 · 一句话建队幂等跨重启与跨副本持久化）。
 */

/** 幂等账的记录条数上限（沿用既有 32 条 FIFO 的口径；满了淘汰最老的**已完成**记录）。 */
export const TEAM_IDEMPOTENCY_MAX_RECORDS = 32;

/**
 * 幂等作用域：**实例 id + 幂等键**。
 *
 * why 必须带实例：不同项目副本（instance）是各自独立的战场 —— A 副本用 key `k` 建队，
 *   B 副本用同一个 key `k` 建**自己的**队是合法的两件事，不是重复调用。
 *   少了实例作用域，B 副本的同键调用会回放 A 副本的回执（串了）。
 */
export interface TeamIdempotencyScope {
  /** 项目实例 id（工具面传进来的 `instance_id`）。 */
  readonly instanceId: string;
  /** 调用方给的幂等键（工具面传进来的 `idempotency_key`）。 */
  readonly idempotencyKey: string;
}

/** 记录状态：pending = 意图已落、执行中（未决）；completed = 终回执已落（可回放）。 */
export type TeamIdempotencyState = 'pending' | 'completed';

/**
 * 这次建队的**意图摘要**（pending 记录里存的那一份；completed 记录也留着它做审计）。
 *
 * why 存意图：pending 记录本身就是「刚才有人要建队」的证据 —— 只看它就知道
 *   这个键被哪次调用占着、占着多久了。
 */
export interface TeamIdempotencyIntent {
  /** 发起建队的工具名（`stratix_team_bootstrap` / `stratix_team_wizard`）。 */
  readonly tool: string;
  /** 那句人话目标（截断到上限，避免账本无限长）。 */
  readonly goal: string;
}

/** 意图里目标文本的截断上限（码点）—— 账本不是日志，不存整段长文。 */
export const TEAM_IDEMPOTENCY_INTENT_GOAL_LIMIT = 200;

/** 幂等账里的一条记录。 */
export interface TeamIdempotencyRecord {
  /** 作用域（实例 id + 幂等键）—— 记录自己带着，跨实例不串。 */
  readonly instanceId: string;
  readonly idempotencyKey: string;
  /** pending / completed。 */
  readonly state: TeamIdempotencyState;
  /** 意图摘要。 */
  readonly intent: TeamIdempotencyIntent;
  /** 终回执（completed 时 = 首次调用的**完整**最终 data；pending 时 = null）。 */
  readonly data: Readonly<Record<string, unknown>> | null;
  /** 记录创建时刻（ms）。 */
  readonly startedAt: number;
  /** 记录最后更新时刻（ms）。 */
  readonly updatedAt: number;
}

/**
 * 幂等账端口（**协议层 / 工具层只认这个口**）。
 *
 * 生产实现 = `createNodeTeamIdempotencyStore`（app 层 Node 文件账，跨进程重建可恢复）；
 *   缺省宿主（stdio 等没有 dataDir 的）⇒ 工具回落到本文件那份**进程级**内存账
 *   （仅进程级 —— 工具描述里如实写明，不宣称跨重启）。
 *
 * 契约（三条，Node 实现与内存实现同款）：
 *   1. `read` 找不到 ⇒ null；**账本损坏 ⇒ 抛错**（fail-closed：判不了就不许建队，
 *      降级成「空账本」等于放行一次重复建队）；
 *   2. `begin` = 落 pending 意图；写失败 ⇒ 抛错 ⇒ 调用方**零副作用拒收**（一条命令都没发）；
 *   3. `finalize` = 以原子替换写最终完整回执；写失败 ⇒ 抛错 ⇒ pending **保留**，
 *      同键后续调用一律 fail-closed（不得再建一队）。
 */
export interface TeamIdempotencyLedger {
  /** 读同作用域的记录（没有 = null；账本坏 = 抛）。 */
  read(scope: TeamIdempotencyScope): TeamIdempotencyRecord | null;
  /** 落 pending 意图（同作用域已有记录 ⇒ 抛：重复 begin 是调用方的 bug）。 */
  begin(scope: TeamIdempotencyScope, intent: TeamIdempotencyIntent): TeamIdempotencyRecord;
  /** 原子替换写最终完整回执（把 pending 换成 completed）。 */
  finalize(scope: TeamIdempotencyScope, data: Readonly<Record<string, unknown>>): TeamIdempotencyRecord;
}

/** 幂等账的失败（写不落 / 账本坏 / 状态不对）。 */
export class TeamIdempotencyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TeamIdempotencyError';
  }
}

/** 作用域相等（实例 + 键都逐字相等才算同一个）。 */
export function isSameTeamIdempotencyScope(
  left: { readonly instanceId: string; readonly idempotencyKey: string },
  right: { readonly instanceId: string; readonly idempotencyKey: string },
): boolean {
  return left.instanceId === right.instanceId && left.idempotencyKey === right.idempotencyKey;
}

/** 在记录列表里找同作用域的那一条（没有 = null）。 */
export function findTeamIdempotencyRecord(
  records: readonly TeamIdempotencyRecord[],
  scope: TeamIdempotencyScope,
): TeamIdempotencyRecord | null {
  for (const record of records) {
    if (isSameTeamIdempotencyScope(record, scope)) return record;
  }
  return null;
}

/**
 * 把一条记录并进列表（**同作用域替换**，不同作用域追加）。
 *
 * why 追加而不是替换全部：账本是**多键并存**的（不同调用方可能同时用不同 key）。
 */
export function upsertTeamIdempotencyRecord(
  records: readonly TeamIdempotencyRecord[],
  record: TeamIdempotencyRecord,
): readonly TeamIdempotencyRecord[] {
  const index = records.findIndex((item) => isSameTeamIdempotencyScope(item, record));
  if (index < 0) return [...records, record];
  const next = [...records];
  next[index] = record;
  return next;
}

/**
 * FIFO 淘汰（**加固版**：只淘汰已完成记录）。
 *
 * 输入按插入顺序（最老在前）。超上限时从最老开始丢**已完成**的；
 *   pending（未决）记录**一条都不丢** —— 宁可临时超限（记账本欠着），也不给同键第二次建队开路。
 *
 * 返回新列表（不改入参）。
 */
export function evictTeamIdempotencyRecords(
  records: readonly TeamIdempotencyRecord[],
  max: number = TEAM_IDEMPOTENCY_MAX_RECORDS,
): readonly TeamIdempotencyRecord[] {
  if (max <= 0) return [];
  if (records.length <= max) return [...records];
  let overflow = records.length - max;
  const kept: TeamIdempotencyRecord[] = [];
  for (const record of records) {
    if (overflow > 0 && record.state === 'completed') {
      overflow -= 1;
      continue;
    }
    kept.push(record);
  }
  return kept;
}

/** 意图里的目标文本截断（纯函数；落盘前与内存实现共用同一份口径）。 */
export function normalizeTeamIdempotencyIntent(intent: TeamIdempotencyIntent): TeamIdempotencyIntent {
  const goal = Array.from(intent.goal.trim()).slice(0, TEAM_IDEMPOTENCY_INTENT_GOAL_LIMIT).join('');
  return { tool: intent.tool, goal };
}

/**
 * **进程级内存幂等账**（纯逻辑，无 IO）。
 *
 * 用途：宿主没有持久账时的兜底（stdio 等无 dataDir 的宿主）—— 它**仅进程级**，
 *   网关重启即清空（工具描述里如实写明，不宣称跨重启）。
 *
 * 语义与 Node 文件账**同款**（同一套纯函数裁决）⇒ 两份实现的边界一致，不会一个能回放另一个不能。
 */
export function createInMemoryTeamIdempotencyLedger(
  options: {
    /** 时钟（缺省 Date.now）；单测注入固定值。 */
    readonly now?: () => number;
    /** 条数上限（缺省 32）。 */
    readonly maxRecords?: number;
  } = {},
): TeamIdempotencyLedger {
  const now = options.now ?? ((): number => Date.now());
  const maxRecords = options.maxRecords ?? TEAM_IDEMPOTENCY_MAX_RECORDS;
  let records: readonly TeamIdempotencyRecord[] = [];

  return {
    read(scope: TeamIdempotencyScope): TeamIdempotencyRecord | null {
      return findTeamIdempotencyRecord(records, scope);
    },

    begin(scope: TeamIdempotencyScope, intent: TeamIdempotencyIntent): TeamIdempotencyRecord {
      if (findTeamIdempotencyRecord(records, scope)) {
        throw new TeamIdempotencyError(
          `幂等键「${scope.idempotencyKey}」在本实例已有记录（不能重复 begin）`,
        );
      }
      const at = now();
      const record: TeamIdempotencyRecord = {
        instanceId: scope.instanceId,
        idempotencyKey: scope.idempotencyKey,
        state: 'pending',
        intent: normalizeTeamIdempotencyIntent(intent),
        data: null,
        startedAt: at,
        updatedAt: at,
      };
      records = evictTeamIdempotencyRecords(upsertTeamIdempotencyRecord(records, record), maxRecords);
      return record;
    },

    finalize(scope: TeamIdempotencyScope, data: Readonly<Record<string, unknown>>): TeamIdempotencyRecord {
      const existing = findTeamIdempotencyRecord(records, scope);
      if (!existing) {
        throw new TeamIdempotencyError(
          `幂等键「${scope.idempotencyKey}」没有未决记录（finalize 之前必须先 begin）`,
        );
      }
      const record: TeamIdempotencyRecord = {
        ...existing,
        state: 'completed',
        data: { ...data },
        updatedAt: now(),
      };
      records = evictTeamIdempotencyRecords(upsertTeamIdempotencyRecord(records, record), maxRecords);
      return record;
    },
  };
}
