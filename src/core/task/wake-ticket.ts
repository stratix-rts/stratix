/**
 * 文件职责：**拉取式任务的唤醒票**（SAC A1，DESIGN §9.3 / §9.4 / §10）—— 泵唤醒 worker 时签发的
 *   一次性凭据，连同它的**内存票台**（签发 / 查票 / 消费 / 首选任务软预留 / 回收）。
 * 输入：签发参数（workerId、任务提示、有效期）；注入的时钟与随机源。
 * 输出：票面 `{ id, secret, expiresAt }` —— secret 是凭据（只回给签发方）；id 是幂等键，不是秘密。
 * 禁止事项：
 *   1. IO —— 票台纯内存、零 IO（core 铁律）。**落盘后置**：进程重启票台清空，在途票作废
 *      （worker 拿旧票认领得 wake_ticket_invalid，重新等泵叫号）；
 *   2. 用可预测的随机源造 secret —— 凭据必须密码学随机；没有随机源就报错，不降级到 Math.random；
 *   3. 无界增长 —— 票台有上限（MAX_WAKE_TICKETS），每次签发顺带回收过期票；
 *   4. 在这里判「这张票能不能领到任务」—— 那是 claim.ts 的事；票台只回答票本身的事实；
 *   5. 起定时器 —— core 不持长驻资源，回收由调用方顺带触发（sweep）。
 *
 * ============ 一次性与幂等 ============
 * 一次性：一张票只允许**认领成功**一次（consumeWakeTicket 记下 consumedForTaskId）。
 * 幂等（键 = 票 id）：认领失败（冲突 / 无可领）**不消费**票 —— worker 拿同一张票按 next_candidate
 *   再试；认领成功后同一张票再来，查到的是「这张票已换成哪条任务」，调用方据此回同一份回执。
 *
 * ============ 首选任务软预留（DESIGN §9.4）============
 * 票面第一条任务提示是这张票的首选：签发起 WAKE_TICKET_HOLD_MS 内，别的 worker 认领时把这条
 *   任务视作「被别人占着」（claim.ts 的 held_for_other）。软预留**不硬拦**：到点自动失效，
 *   票被消费（持票人已领走别的任务）/ 过票时一并失效；进程重启即清空。
 *
 * @since SAC A1（任务字段 + stratix_task_enqueue + 原子认领）。
 */

/** 票的有效期缺省（10 分钟，DESIGN §9.3）。 */
export const DEFAULT_WAKE_TICKET_TTL_MS = 10 * 60_000;
/** 首选任务软预留时长（90 秒，DESIGN §9.4）。 */
export const WAKE_TICKET_HOLD_MS = 90_000;
/** 票台在册上限（含已消费、未过期的票 —— 它们撑着幂等窗口）。 */
export const MAX_WAKE_TICKETS = 512;
/** 一张票最多带几条任务提示（首选 + 备选）。 */
export const MAX_WAKE_TICKET_HINTS = 8;
/** secret 的随机字节数（256 位）。 */
const WAKE_TICKET_SECRET_BYTES = 32;

/** 票面（票台里的在册记录；不含 secret）。 */
export interface WakeTicketRecord {
  readonly id: string;
  readonly workerId: string;
  /** 任务提示：第一条是首选，其后是备选。 */
  readonly taskHints: readonly string[];
  readonly issuedAt: number;
  readonly expiresAt: number;
  /** 这张票已换成哪条任务（一次性：只在认领成功时记下；之后同一张票再来 = 回同一结果）。 */
  readonly consumedForTaskId?: string;
}

/** 签发回执：secret 是凭据，worker 认领时原样带回。 */
export interface IssuedWakeTicket {
  readonly id: string;
  readonly secret: string;
  readonly expiresAt: number;
}

/** 首选任务的软预留：heldFor 之外的人在这段时间里不能领这条任务。 */
export interface WakeTicketHold {
  readonly taskId: string;
  readonly heldFor: string;
  readonly holdUntil: number;
}

export interface WakeTicketTable {
  /** 签发一张票（每次泵唤醒签一张；同一 worker 可持多张）。 */
  issueWakeTicket(input: {
    readonly workerId: string;
    readonly taskHints: readonly string[];
    readonly ttlMs?: number;
  }): IssuedWakeTicket;
  /**
   * 查票（不消费）：按 secret 查**仍在有效期内**的票；未知 / 已过期 / 已回收 ⇒ null。
   * 已消费的票照样返回（带 consumedForTaskId）—— 幂等窗口的有效期内同一张票回同一结果。
   */
  peekWakeTicket(secret: string): WakeTicketRecord | null;
  /** 消费（一次性）：把这张票记成「换成了 taskId」。未知 / 过期 / 已消费 ⇒ false。 */
  consumeWakeTicket(secret: string, taskId: string): boolean;
  /** 当前仍生效的软预留，按任务 id 归并（同一条任务被多张票点作首选时，先签发的那张说了算）。 */
  listWakeTicketHolds(): ReadonlyMap<string, WakeTicketHold>;
  /** 回收过期票（未用的连同它的软预留；已用的连同它的幂等窗口）。返回回收后的在册数。 */
  sweep(): number;
  /** 在册票数（测试 / 观测用）。 */
  readonly size: number;
}

export interface WakeTicketTableOptions {
  readonly now?: () => number;
  readonly createId?: (prefix: string) => string;
  /** secret 随机源；缺省用 globalThis.crypto（Web Crypto）。 */
  readonly createSecret?: () => string;
}

function defaultCreateSecret(): string {
  const source = globalThis.crypto;
  if (!source || typeof source.getRandomValues !== 'function') {
    throw new Error('唤醒票签发缺少密码学随机源：请注入 createSecret');
  }
  const bytes = new Uint8Array(WAKE_TICKET_SECRET_BYTES);
  source.getRandomValues(bytes);
  let secret = '';
  for (const byte of bytes) secret += byte.toString(16).padStart(2, '0');
  return secret;
}

/** 去空、去重、截到上限（顺序不变：第一条仍是首选）。 */
function normalizeTaskHints(taskHints: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const raw of taskHints) {
    const hint = raw.trim();
    if (hint.length === 0 || seen.has(hint)) continue;
    seen.add(hint);
    if (seen.size >= MAX_WAKE_TICKET_HINTS) break;
  }
  return [...seen];
}

/**
 * 建一张票台（纯内存）。时钟 / id / 随机源都可注入；缺省时钟 = Date.now、随机源 = Web Crypto。
 */
export function createWakeTicketTable(options: WakeTicketTableOptions = {}): WakeTicketTable {
  const now = options.now ?? ((): number => Date.now());
  const createId = options.createId ?? ((prefix: string): string => `${prefix}_${now()}_${++seq}`);
  const createSecret = options.createSecret ?? defaultCreateSecret;
  /** secret → 票面；Map 的插入序 = 签发序（回收时从最老的票开始清）。 */
  const records = new Map<string, WakeTicketRecord>();
  let seq = 0;

  const isLive = (record: WakeTicketRecord): boolean => record.expiresAt > now();

  const sweep = (): number => {
    const at = now();
    for (const [secret, record] of records) {
      if (record.expiresAt <= at) records.delete(secret);
    }
    return records.size;
  };

  return {
    issueWakeTicket(input) {
      const issuedAt = now();
      // 先回收：票台满了先清过期票；清完还满 ⇒ 最老的票让位（它是幂等键，挤掉只影响那一次重放）。
      if (records.size >= MAX_WAKE_TICKETS) {
        sweep();
        while (records.size >= MAX_WAKE_TICKETS) {
          const oldest = records.keys().next();
          if (oldest.done) break;
          records.delete(oldest.value);
        }
      }
      const secret = createSecret();
      if (secret.length === 0) throw new Error('唤醒票 secret 不能为空');
      const record: WakeTicketRecord = {
        id: createId('wt'),
        workerId: input.workerId,
        taskHints: normalizeTaskHints(input.taskHints),
        issuedAt,
        expiresAt: issuedAt + (input.ttlMs ?? DEFAULT_WAKE_TICKET_TTL_MS),
      };
      records.set(secret, record);
      return { id: record.id, secret, expiresAt: record.expiresAt };
    },
    peekWakeTicket(secret) {
      if (typeof secret !== 'string' || secret.length === 0) return null;
      const record = records.get(secret);
      return record && isLive(record) ? record : null;
    },
    consumeWakeTicket(secret, taskId) {
      const record = records.get(secret);
      if (!record || !isLive(record) || record.consumedForTaskId !== undefined) return false;
      records.set(secret, { ...record, consumedForTaskId: taskId });
      return true;
    },
    listWakeTicketHolds() {
      const at = now();
      const holds = new Map<string, WakeTicketHold>();
      for (const record of records.values()) {
        if (!isLive(record) || record.consumedForTaskId !== undefined) continue;
        const taskId = record.taskHints[0];
        if (taskId === undefined || holds.has(taskId)) continue;
        const holdUntil = Math.min(record.issuedAt + WAKE_TICKET_HOLD_MS, record.expiresAt);
        if (holdUntil <= at) continue;
        holds.set(taskId, { taskId, heldFor: record.workerId, holdUntil });
      }
      return holds;
    },
    sweep,
    get size() {
      return records.size;
    },
  };
}
