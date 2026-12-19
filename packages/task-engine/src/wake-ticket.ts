/**
 * 文件职责：**拉取式任务的唤醒票**（SAC A1，DESIGN §9.3 / §9.4 / §10）—— 泵唤醒 worker 时签发的
 *   一次性凭据，连同它的**内存票台**（签发 / 查票 / 消费 / 首选任务软预留 / 回收）。
 * 输入：签发参数（workerId、任务提示、有效期）；注入的时钟与随机源。
 * 输出：票面 `{ id, secret, expiresAt }` —— secret 是凭据（只回给签发方）；id 是幂等键，不是秘密。
 * 禁止事项：
 *   1. IO —— 票台纯内存、零 IO（core 铁律）。**落盘后置**：进程重启票台清空，在途票作废
 *      （worker 拿旧票认领得 wake_ticket_invalid，重新等泵叫号）；
 *   2. 用可预测的随机源造 secret —— 凭据必须密码学随机；没有随机源就报错，不降级到 Math.random；
 *   3. 无界增长 —— 票台有上限（MAX_WAKE_TICKETS），每次签发顺带回收过期票；换过任务的票的留档另有上限
 *      （MAX_RETIRED_WAKE_TICKETS，SAC FIX2 · F-23）；
 *   4. 在这里判「这张票能不能领到任务」—— 那是 claim.ts 的事；票台只回答票本身的事实；
 *   5. 起定时器 —— core 不持长驻资源，回收由调用方顺带触发（sweep）。
 *
 * ============ 一次性与幂等 ============
 * 一次性：一张票只允许**认领成功**一次（consumeWakeTicket 记下 consumedForTaskId）。
 * 幂等（键 = 票 id）：认领失败（冲突 / 无可领）**不消费**票 —— worker 拿同一张票按 next_candidate
 *   再试；认领成功后同一张票再来，查到的是「这张票已换成哪条任务」，调用方据此回同一份回执。
 *
 * ============ 换过任务的票：过期不丢（SAC FIX2 · F-23）============
 *   票过期只意味着「不能再拿它认领」；换过任务的票（consumedForTaskId 已记）过期后进**留档**
 *   （有上限，超出从最旧的丢起），`recallConsumedWakeTicket` 照样查得到它换成了哪条任务、哪个 epoch ——
 *   worker 干了十几分钟才来报结局时，不会因为「票过了 10 分钟」被拒。没换过任务的票过期即丢（与此前一致）。
 *
 * ============ 首选任务软预留（DESIGN §9.4）============
 * 票面第一条任务提示是这张票的首选：签发起 WAKE_TICKET_HOLD_MS 内，别的 worker 认领时把这条
 *   任务视作「被别人占着」（claim.ts 的 held_for_other）。软预留**不硬拦**：到点自动失效，
 *   票被消费（持票人已领走别的任务）/ 过票时一并失效；进程重启即清空。
 *
 * @since SAC A1（任务字段 + stratix_task_enqueue + 原子认领）。
 * @since task-engine-extract-s2：本模块自 core/task/wake-ticket.ts **原样迁入**本包
 *   （纯内存票台：签发 / 查票 / 消费 / 首选任务软预留 / 回收；零 IO、逻辑逐字未动）。
 */

/** 票的有效期缺省（10 分钟，DESIGN §9.3）。 */
export const DEFAULT_WAKE_TICKET_TTL_MS = 10 * 60_000;
/** 首选任务软预留时长（90 秒，DESIGN §9.4）。 */
export const WAKE_TICKET_HOLD_MS = 90_000;
/** 票台在册上限（含已消费、未过期的票 —— 它们撑着幂等窗口）。 */
export const MAX_WAKE_TICKETS = 512;
/** 一张票最多带几条任务提示（首选 + 备选）。 */
export const MAX_WAKE_TICKET_HINTS = 8;
/**
 * 换过任务的票过期后的留档上限（SAC FIX2 · F-23）。与在册上限分开计：留档再满也不挤占在册的活票。
 * 一条任务持有多久没有上限（心跳可以一直续租），所以留档只能有界 + 从最旧的丢起 —— 被丢掉的那张
 * 再来报结局会回到 wake_ticket_invalid（极端 churn 下才会发生；带作用域令牌 / worker_id + claim_epoch 不受影响）。
 */
export const MAX_RETIRED_WAKE_TICKETS = 512;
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
  /**
   * 票绑定的任务（SAC FIX5 · R4-01 回执唯一绑定）：泵签票时点名的那条首选任务。
   * 认领入口据此校验「回执只能是这条任务」—— 票被换成了别的任务 ⇒ 回执作废（回 wake_receipt_mismatch，
   * 票不消费、worker 不受罚 —— 错在票不在人）。没绑定的票（A1 旧形状 / 手工签发）不做这道校验。
   */
  readonly bindTaskId?: string;
  /** 这张票已换成哪条任务（一次性：只在认领成功时记下；之后同一张票再来 = 回同一结果）。 */
  readonly consumedForTaskId?: string;
  /** 这张票换来的那次认领的 epoch（消费时记下）：票过期后报结局，拿它当缺省的 fencing epoch（SAC FIX2 · F-23）。 */
  readonly consumedEpoch?: number;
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
    /** 票绑定的任务（SAC FIX5 · R4-01）：泵点名的那条首选任务；给了它，认领入口就按它校验回执。 */
    readonly bindTaskId?: string;
  }): IssuedWakeTicket;
  /**
   * 查票（不消费）：按 secret 查**仍在有效期内**的票；未知 / 已过期 / 已回收 ⇒ null。
   * 已消费的票照样返回（带 consumedForTaskId）—— 幂等窗口的有效期内同一张票回同一结果。
   */
  peekWakeTicket(secret: string): WakeTicketRecord | null;
  /**
   * 消费（一次性）：把这张票记成「换成了 taskId」，并记下这次认领的 epoch（给了才记）。
   * 未知 / 过期 / 已消费 ⇒ false。
   */
  consumeWakeTicket(secret: string, taskId: string, epoch?: number): boolean;
  /**
   * 回想一张**换过任务**的票（不消费、不看有效期）：在册的与过期后留档的都算（SAC FIX2 · F-23）。
   * 没换过任务 / 没签发过 / 留档已淘汰 ⇒ null。
   */
  recallConsumedWakeTicket(secret: string): WakeTicketRecord | null;
  /** 当前仍生效的软预留，按任务 id 归并（同一条任务被多张票点作首选时，先签发的那张说了算）。 */
  listWakeTicketHolds(): ReadonlyMap<string, WakeTicketHold>;
  /** 回收过期票（未用的连同它的软预留；已用的离开在册、转进留档）。返回回收后的在册数。 */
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
  /** secret → 过期后留档的「换过任务的票」（SAC FIX2 · F-23）；Map 的插入序 = 留档序（满了从最旧的丢）。 */
  const retired = new Map<string, WakeTicketRecord>();
  let seq = 0;

  const isLive = (record: WakeTicketRecord): boolean => record.expiresAt > now();

  /** 一张换过任务的票过期了：转进留档（有上限）。 */
  const retire = (secret: string, record: WakeTicketRecord): void => {
    if (record.consumedForTaskId === undefined) return;
    retired.set(secret, record);
    while (retired.size > MAX_RETIRED_WAKE_TICKETS) {
      const oldest = retired.keys().next();
      if (oldest.done) break;
      retired.delete(oldest.value);
    }
  };

  const sweep = (): number => {
    const at = now();
    for (const [secret, record] of records) {
      if (record.expiresAt > at) continue;
      records.delete(secret);
      retire(secret, record);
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
          // 被挤掉的那张若已换成任务：转进留档 —— 换过任务的票不因票台满而失去报结局的凭据（SAC FIX2 · F-23）。
          const evicted = records.get(oldest.value);
          records.delete(oldest.value);
          if (evicted) retire(oldest.value, evicted);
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
        ...(input.bindTaskId !== undefined ? { bindTaskId: input.bindTaskId } : {}),
      };
      records.set(secret, record);
      return { id: record.id, secret, expiresAt: record.expiresAt };
    },
    peekWakeTicket(secret) {
      if (typeof secret !== 'string' || secret.length === 0) return null;
      const record = records.get(secret);
      return record && isLive(record) ? record : null;
    },
    consumeWakeTicket(secret, taskId, epoch) {
      const record = records.get(secret);
      if (!record || !isLive(record) || record.consumedForTaskId !== undefined) return false;
      records.set(secret, { ...record, consumedForTaskId: taskId, ...(epoch !== undefined ? { consumedEpoch: epoch } : {}) });
      return true;
    },
    recallConsumedWakeTicket(secret) {
      if (typeof secret !== 'string' || secret.length === 0) return null;
      const record = records.get(secret) ?? retired.get(secret);
      return record && record.consumedForTaskId !== undefined ? record : null;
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
