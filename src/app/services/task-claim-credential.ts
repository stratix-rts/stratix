/**
 * 文件职责：任务作用域凭据（作用域令牌）—— 签发 / 校验 / 吊销，以及登记表的落盘
 *   `<dataDir>/task-claim-credentials.json`（**只存哈希**）。
 *   背景（SAC A3 · DESIGN §10「隔离与凭据」）：worker 会话只能操作它认领的那一个任务 ——
 *   认领成功时签发一枚 `st_<id>.<secret>`，worker 之后每次 MCP 调用带 `Authorization: Bearer st_…`；
 *   校验结果由中央 scope guard（src/stratix-gateway/mcp/scope-guard.ts）用来判定放不放行。
 * 输入：签发事实（taskId / workerId / characterId? / epoch / ttlMs）；续期事实（taskId / epoch / ttlMs）；
 *   待校验的令牌；要吊销的 taskId。
 * 输出：令牌明文（**只在签发那一次返回**）；校验结果（通过 = 作用域，不通过 = 原因）；本次吊销 / 续期的条数。
 * 禁止事项：
 *   1. 落盘存明文 —— 登记表只存 sha256(token)；明文只出现在签发的返回值里；
 *   2. 留「再取一次令牌」的口子 —— 没有任何方法能把令牌读回来（丢了只能重新签发）；
 *   3. 把坏文件当有效 —— 登记表不是合法 JSON / 形状不对一律降级为空：所有令牌判无效（失败即关门）；
 *   4. 读不出来还覆盖写 —— IO 错（不是内容坏）时签发 / 吊销直接抛，不把读不到的文件冲掉；
 *   5. 让登记表无上限增长 —— 在期凭据有条数上限；过期 / 吊销的记录按保留期与条数裁剪；
 *   6. 跨进程并发写 —— 单机单写（一个 service 进程拥有这份数据目录），不做文件锁；
 *      每次操作都读盘、不缓存 ⇒ 同一进程里建几个实例，读到的都是同一份登记表。
 *
 * 分层：上半段是纯逻辑（令牌形状 / 哈希 / 登记表解析与裁剪），文件尾是 Node 落盘实现。
 * 认领处签发（SAC A1 的 `stratix_task_claim` 回执里的 `scope_token`）由后续切片接。
 */

import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'crypto';
import fs from 'fs';
import path from 'path';

import { hasTaskDriverControlCharacter } from '../../core/task';

/** 作用域令牌前缀 —— `Authorization` 头里的凭据以它开头就是作用域令牌（此后 `st_` 前缀归它专用）。 */
export const TASK_SCOPE_TOKEN_PREFIX = 'st_';

/** 登记表文件名（落在 `<dataDir>` 根下，与 drivers.json 平级）。 */
export const TASK_CLAIM_CREDENTIALS_FILENAME = 'task-claim-credentials.json';

/** 单个标识（taskId / workerId / characterId）的码点上限（与驱动者注册表的 instanceId 同一把尺子）。 */
const MAX_IDENTIFIER_CODE_POINTS = 200;

/** 令牌的 id 段与 secret 段都是 base64url 字符；长度给的是区间（签发现值：id 16 位、secret 43 位）。 */
const TOKEN_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
const TOKEN_SECRET_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;
/** sha256 的十六进制小写（64 位）。 */
const TOKEN_HASH_PATTERN = /^[0-9a-f]{64}$/;

/** 在期（未过期且未吊销）凭据的条数上限：到了就拒绝签发 —— 不悄悄挤掉别人的。 */
export const TASK_CLAIM_CREDENTIAL_MAX_LIVE = 512;

/** 已失效（过期 / 吊销）记录的保留期 —— 留着是为了把「已过期 / 已吊销」与「没签发过」分开说。 */
export const TASK_CLAIM_CREDENTIAL_DEAD_RETENTION_MS = 24 * 60 * 60 * 1000;

/** 已失效记录最多留几条（超出从最旧的丢起）。 */
export const TASK_CLAIM_CREDENTIAL_MAX_DEAD = 256;

/** ttlMs 上限 —— 不签发近乎永久的令牌；要更长由调用方续期（extendTaskClaimCredential）。 */
export const TASK_CLAIM_CREDENTIAL_MAX_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface TaskClaimCredentialIssueInput {
  readonly taskId: string;
  readonly workerId: string;
  /** 认领它的角色（pull 任务在认领时才写入 characterId）；没有就传 null / 不传。 */
  readonly characterId?: string | null;
  /** 认领 epoch（每次认领与租约过期都递增，见 DESIGN §9.6）。 */
  readonly epoch: number;
  readonly ttlMs: number;
}

/**
 * 续期入参（SAC FIX2 · F-02「令牌与租约同寿」）：认领续租时，把这条任务、这个 epoch 的在期令牌
 * 一并续到「从此刻起至少再活 ttlMs」。
 */
export interface TaskClaimCredentialExtendInput {
  readonly taskId: string;
  /** 认领 epoch：只续这个 epoch 的令牌（别的 epoch 的在期令牌在签发时已一并吊销，这里也不碰）。 */
  readonly epoch: number;
  /** 从此刻起还要活多久（毫秒）。 */
  readonly ttlMs: number;
}

export interface TaskClaimCredentialIssued {
  /** 令牌明文 —— 只在这一次返回；登记表里只有它的哈希，之后任何口子都取不回来。 */
  readonly token: string;
  /** 令牌的 id 段（登记表的主键；排查问题时用它对账，不是秘密）。 */
  readonly credentialId: string;
  readonly taskId: string;
  readonly workerId: string;
  readonly characterId: string | null;
  readonly epoch: number;
  readonly issuedAt: number;
  readonly expiresAt: number;
}

/** 登记表里的一条（= 落盘形状；**没有明文**）。 */
export interface TaskClaimCredentialRecord {
  readonly id: string;
  readonly taskId: string;
  readonly workerId: string;
  readonly characterId: string | null;
  readonly epoch: number;
  /** sha256(token) 的十六进制小写。 */
  readonly tokenHash: string;
  readonly issuedAt: number;
  /** 过期时刻（epoch 毫秒）；`now >= expiresAt` 即过期。 */
  readonly expiresAt: number;
  /** 吊销时刻（epoch 毫秒）；null = 没吊销过。 */
  readonly revokedAt: number | null;
}

/** 校验不通过的原因。 */
export type TaskClaimCredentialRejection =
  | 'malformed' // 不是 st_<id>.<secret> 的形状
  | 'unknown' // 没签发过 / 哈希不对 / 早已被清理
  | 'expired' // 过了 expiresAt
  | 'revoked' // 已吊销
  | 'unverifiable'; // 登记表读不出来（IO 错）—— 校验不了就不认
  // ↑ 为什么读不出来不并进 unknown：两者给排查者的方向相反 —— 前者查 service 进程与数据目录，后者查签发方。

/** 校验通过后得到的作用域。 */
export interface TaskClaimScope {
  readonly taskId: string;
  readonly workerId: string;
  readonly characterId: string | null;
  readonly epoch: number;
  readonly credentialId: string;
  readonly expiresAt: number;
}

export type TaskClaimCredentialVerification =
  | { readonly ok: true; readonly scope: TaskClaimScope }
  | { readonly ok: false; readonly reason: TaskClaimCredentialRejection; readonly message: string };

/** 作用域凭据端口（McpHost.taskClaimCredentials 接的就是它；认领处签发、guard 校验、收尾处吊销）。 */
export interface TaskClaimCredentialService {
  /** 签发一枚令牌：明文只在返回值里出现这一次。 */
  issueTaskClaimCredential(input: TaskClaimCredentialIssueInput): TaskClaimCredentialIssued;
  /**
   * 续期（SAC FIX2 · F-02）：把某任务、某 epoch 的在期令牌的有效期续到「不早于 此刻 + ttlMs」。
   * **只延不缩**（已经活到更晚的不动）；没有可续的在期令牌（没签发过 / 已过期 / 已吊销 / epoch 不符）
   * ⇒ 不写盘，回 0。返回本次续了的条数。
   * why 续而不重签：令牌明文只在签发那一次返回 —— 重签等于把 worker 手里那枚作废，它就再也调不了工具。
   */
  extendTaskClaimCredential(input: TaskClaimCredentialExtendInput): number;
  /** 校验一枚令牌：过期与吊销都判无效；本函数不抛错（读口异常按 unverifiable 报）。 */
  verifyTaskClaimCredential(token: string): TaskClaimCredentialVerification;
  /** 吊销某任务的全部在期令牌；返回本次吊销的条数（0 = 本来就没有在期的，不写盘）。 */
  revokeTaskClaimCredential(taskId: string): number;
}

/** 登记表的读写口（service 只认这个口；生产实现见文件尾的 Node 落盘）。 */
export interface TaskClaimCredentialStore {
  /**
   * 读全部记录。文件不存在 = `[]`；内容坏了 = `[]`（降级为空，由读口留痕）；
   * **读不出来（IO 错）= 抛错** —— 与「内容坏了」分开，调用方据此决定要不要覆盖写。
   */
  load(): readonly TaskClaimCredentialRecord[];
  save(records: readonly TaskClaimCredentialRecord[]): void;
}

/* ------------------------------------------------------------------ *
 * 纯逻辑：令牌形状与哈希
 * ------------------------------------------------------------------ */

/** sha256(token)，十六进制小写 —— 登记表里存的就只有它。 */
export function hashTaskScopeToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** 令牌形状是否合法（`st_<id>.<secret>`）；合法则回 id 段，否则回 null。 */
export function parseTaskScopeToken(token: string): { readonly id: string } | null {
  if (typeof token !== 'string' || !token.startsWith(TASK_SCOPE_TOKEN_PREFIX)) return null;
  const dot = token.indexOf('.');
  if (dot === -1) return null;
  const id = token.slice(TASK_SCOPE_TOKEN_PREFIX.length, dot);
  const secret = token.slice(dot + 1);
  if (!TOKEN_ID_PATTERN.test(id) || !TOKEN_SECRET_PATTERN.test(secret)) return null;
  return { id };
}

/** 定长比较两枚哈希（长度不同直接判不等，不进 timingSafeEqual）。 */
function tokenHashMatches(record: TaskClaimCredentialRecord, token: string): boolean {
  if (typeof record.tokenHash !== 'string' || !TOKEN_HASH_PATTERN.test(record.tokenHash)) return false;
  const expected = Buffer.from(record.tokenHash, 'hex');
  const actual = Buffer.from(hashTaskScopeToken(token), 'hex');
  return expected.length > 0 && expected.length === actual.length && timingSafeEqual(expected, actual);
}

/* ------------------------------------------------------------------ *
 * 纯逻辑：标识校验、登记表解析与裁剪
 * ------------------------------------------------------------------ */

function isSafeNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** 标识的形状：非空、首尾不带空白、不含控制字符、最长 200 码点。 */
function isIdentifier(value: unknown): value is string {
  return typeof value === 'string'
    && value.length > 0
    && value.trim() === value
    && Array.from(value).length <= MAX_IDENTIFIER_CODE_POINTS
    && !hasTaskDriverControlCharacter(value);
}

function requireIdentifier(value: unknown, field: string): string {
  if (!isIdentifier(value)) {
    throw new Error(
      `${field} 必须是非空字符串、首尾不带空白、不含控制字符，且最长 ${MAX_IDENTIFIER_CODE_POINTS} 字`
    );
  }
  return value;
}

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 一条登记表记录的形状闸（读盘与裁剪都过它）。 */
function isCredentialRecord(value: unknown): value is TaskClaimCredentialRecord {
  if (!isPlainRecord(value)) return false;
  return typeof value.id === 'string'
    && TOKEN_ID_PATTERN.test(value.id)
    && isIdentifier(value.taskId)
    && isIdentifier(value.workerId)
    && (value.characterId === null || isIdentifier(value.characterId))
    && isSafeNonNegativeInteger(value.epoch)
    && typeof value.tokenHash === 'string'
    && TOKEN_HASH_PATTERN.test(value.tokenHash)
    && isSafeNonNegativeInteger(value.issuedAt)
    && isSafeNonNegativeInteger(value.expiresAt)
    && (value.revokedAt === null || isSafeNonNegativeInteger(value.revokedAt));
}

export interface TaskClaimCredentialFileParseResult {
  readonly records: readonly TaskClaimCredentialRecord[];
  /** true = 文件坏了，已降级为空（此时 records 必为 `[]`）。 */
  readonly degraded: boolean;
  /** 坏在哪（degraded=false 时为 null）。 */
  readonly reason: string | null;
}

function degradedFile(reason: string): TaskClaimCredentialFileParseResult {
  return { records: [], degraded: true, reason };
}

/**
 * 解析登记表全文。**任何一处不对都整份降级为空**（不留「好的那几条」）：
 * 凭据登记表是安全面，半份可读的文件说明它被外力动过，这时最稳的做法是一枚都不认。
 */
export function parseTaskClaimCredentialFile(text: string): TaskClaimCredentialFileParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return degradedFile(`不是合法 JSON：${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isPlainRecord(raw) || raw.version !== 1 || !Array.isArray(raw.credentials)) {
    return degradedFile('顶层形状不合法（应为 { version: 1, credentials: [...] }）');
  }
  const records: TaskClaimCredentialRecord[] = [];
  const seenIds = new Set<string>();
  for (const item of raw.credentials) {
    if (!isCredentialRecord(item)) return degradedFile('含形状不合法的凭据记录');
    // id 重复 = 坏文件：同一个 id 两份记录会让校验结果取决于数组顺序。
    if (seenIds.has(item.id)) return degradedFile(`含重复的凭据 id：${item.id}`);
    seenIds.add(item.id);
    records.push({
      id: item.id,
      taskId: item.taskId,
      workerId: item.workerId,
      characterId: item.characterId,
      epoch: item.epoch,
      tokenHash: item.tokenHash,
      issuedAt: item.issuedAt,
      expiresAt: item.expiresAt,
      revokedAt: item.revokedAt,
    });
  }
  return { records, degraded: false, reason: null };
}

/** 登记表全文（原子替换时写出去的那一份；字段顺序固定，diff 友好）。 */
export function serializeTaskClaimCredentialFile(records: readonly TaskClaimCredentialRecord[]): string {
  const credentials = records.map((record) => ({
    id: record.id,
    taskId: record.taskId,
    workerId: record.workerId,
    characterId: record.characterId,
    epoch: record.epoch,
    tokenHash: record.tokenHash,
    issuedAt: record.issuedAt,
    expiresAt: record.expiresAt,
    revokedAt: record.revokedAt,
  }));
  return `${JSON.stringify({ version: 1, credentials }, null, 2)}\n`;
}

function isLive(record: TaskClaimCredentialRecord, at: number): boolean {
  return record.revokedAt === null && record.expiresAt > at;
}

/** 失效时刻（吊销优先于过期：先吊销的按吊销时刻算）。 */
function diedAt(record: TaskClaimCredentialRecord): number {
  return record.revokedAt ?? record.expiresAt;
}

/**
 * 裁剪登记表（每次写盘前过一遍，保证文件有界）：
 * 在期的全留；已失效的只留「失效未超过保留期」的那些，且最多 MAX_DEAD 条（超出从最旧的丢起）。
 */
export function compactTaskClaimCredentials(
  records: readonly TaskClaimCredentialRecord[],
  at: number,
): TaskClaimCredentialRecord[] {
  const live: TaskClaimCredentialRecord[] = [];
  const dead: TaskClaimCredentialRecord[] = [];
  for (const record of records) {
    if (!isCredentialRecord(record)) continue;
    if (isLive(record, at)) {
      live.push(record);
    } else if (diedAt(record) + TASK_CLAIM_CREDENTIAL_DEAD_RETENTION_MS > at) {
      dead.push(record);
    }
  }
  dead.sort((a, b) => diedAt(a) - diedAt(b));
  const retainedDead = dead.slice(Math.max(0, dead.length - TASK_CLAIM_CREDENTIAL_MAX_DEAD));
  return [...live, ...retainedDead];
}

/* ------------------------------------------------------------------ *
 * 服务：签发 / 校验 / 吊销
 * ------------------------------------------------------------------ */

export interface TaskClaimCredentialServiceOptions {
  readonly store: TaskClaimCredentialStore;
  /** 时钟（epoch 毫秒）；缺省 Date.now。 */
  readonly now?: () => number;
}

function rejected(reason: TaskClaimCredentialRejection, message: string): TaskClaimCredentialVerification {
  return { ok: false, reason, message };
}

function toIso(epochMs: number): string {
  return new Date(epochMs).toISOString();
}

/**
 * 装配作用域凭据服务。
 *
 * why 每次操作都读盘而不是启动时读一次缓存：签发（认领处）、校验（MCP guard）、吊销（收尾处）
 * 可能落在同一进程的不同宿主对象上（公共端点与副驾端点各持一个 McpHost）—— 读盘让它们看到的
 * 永远是同一份登记表，不存在「A 实例签发、B 实例不认」的缓存漂移；文件很小（有上限），读得起。
 */
export function createTaskClaimCredentialService(
  options: TaskClaimCredentialServiceOptions,
): TaskClaimCredentialService {
  const now = options.now ?? Date.now;

  return {
    issueTaskClaimCredential(input: TaskClaimCredentialIssueInput): TaskClaimCredentialIssued {
      const issuedAt = now();
      const taskId = requireIdentifier(input.taskId, 'taskId');
      const workerId = requireIdentifier(input.workerId, 'workerId');
      const characterId = input.characterId == null ? null : requireIdentifier(input.characterId, 'characterId');
      const epoch = input.epoch;
      if (!isSafeNonNegativeInteger(epoch)) throw new Error('epoch 必须是非负安全整数');
      const ttlMs = input.ttlMs;
      if (!isSafeNonNegativeInteger(ttlMs) || ttlMs <= 0) throw new Error('ttlMs 必须是正整数毫秒');
      if (ttlMs > TASK_CLAIM_CREDENTIAL_MAX_TTL_MS) {
        throw new Error(`ttlMs 不能超过 ${TASK_CLAIM_CREDENTIAL_MAX_TTL_MS} 毫秒（要更长由调用方续签）`);
      }

      const records = compactTaskClaimCredentials(options.store.load(), issuedAt);
      const liveCount = records.filter((record) => isLive(record, issuedAt)).length;
      if (liveCount >= TASK_CLAIM_CREDENTIAL_MAX_LIVE) {
        throw new Error(`在期作用域凭据已达上限 ${TASK_CLAIM_CREDENTIAL_MAX_LIVE}，拒绝签发`);
      }

      let id = randomBytes(12).toString('base64url');
      while (records.some((record) => record.id === id)) id = randomBytes(12).toString('base64url');
      const token = `${TASK_SCOPE_TOKEN_PREFIX}${id}.${randomBytes(32).toString('base64url')}`;
      const record: TaskClaimCredentialRecord = {
        id,
        taskId,
        workerId,
        characterId,
        epoch,
        tokenHash: hashTaskScopeToken(token),
        issuedAt,
        expiresAt: issuedAt + ttlMs,
        revokedAt: null,
      };
      // epoch 换代：同一任务其它在期凭据若绑的是别的 epoch，一并吊销
      // （DESIGN §9.6：租约过期后 epoch 递增，旧 epoch 的令牌一律拒 —— 在这里兜住，不指望调用方记得先吊销）。
      const next = records.map((existing) =>
        existing.taskId === taskId && existing.epoch !== epoch && isLive(existing, issuedAt)
          ? { ...existing, revokedAt: issuedAt }
          : existing,
      );
      // 先持久化再返回：写盘失败时这枚令牌等于没签发过（调用方拿不到它，登记表也没变）。
      options.store.save([...next, record]);
      return {
        token,
        credentialId: id,
        taskId,
        workerId,
        characterId,
        epoch,
        issuedAt,
        expiresAt: record.expiresAt,
      };
    },

    extendTaskClaimCredential(input) {
      const at = now();
      const taskId = requireIdentifier(input.taskId, 'taskId');
      const epoch = input.epoch;
      if (!isSafeNonNegativeInteger(epoch)) throw new Error('epoch 必须是非负安全整数');
      const ttlMs = input.ttlMs;
      if (!isSafeNonNegativeInteger(ttlMs) || ttlMs <= 0) throw new Error('ttlMs 必须是正整数毫秒');
      if (ttlMs > TASK_CLAIM_CREDENTIAL_MAX_TTL_MS) {
        throw new Error(`ttlMs 不能超过 ${TASK_CLAIM_CREDENTIAL_MAX_TTL_MS} 毫秒`);
      }
      const records = compactTaskClaimCredentials(options.store.load(), at);
      let extended = 0;
      const next = records.map((record) => {
        if (record.taskId !== taskId || record.epoch !== epoch || !isLive(record, at)) return record;
        const expiresAt = Math.max(record.expiresAt, at + ttlMs);
        if (expiresAt === record.expiresAt) return record;
        extended += 1;
        return { ...record, expiresAt };
      });
      // 没有可续的在期令牌（没签发过 / 早已过期或吊销 / epoch 不符 / 本来就活到更晚）：不写盘。
      if (extended === 0) return 0;
      options.store.save(next);
      return extended;
    },

    verifyTaskClaimCredential(token: string): TaskClaimCredentialVerification {
      const parsed = parseTaskScopeToken(token);
      if (!parsed) {
        return rejected('malformed', `作用域令牌格式不合法（应为 ${TASK_SCOPE_TOKEN_PREFIX}<id>.<secret>）`);
      }
      let records: readonly TaskClaimCredentialRecord[];
      try {
        records = options.store.load();
      } catch {
        // 读不出来就不认（失败即关门）：校验不了的一律不放行，也不替它猜。
        return rejected('unverifiable', '作用域凭据登记表读不出来，无法校验这枚作用域令牌');
      }
      const record = records.find((candidate) => candidate.id === parsed.id);
      // 「没这枚 id」与「哈希不对」回同一个说法 —— 不向调用方透露某个 id 签发过。
      if (!record || !tokenHashMatches(record, token)) {
        return rejected('unknown', '作用域令牌无效：没有签发过这枚令牌，或它早已失效并被清理');
      }
      if (record.revokedAt !== null) {
        return rejected(
          'revoked',
          `作用域令牌已吊销（任务「${record.taskId}」的令牌于 ${toIso(record.revokedAt)} 被撤销），不能再用它调用`,
        );
      }
      if (now() >= record.expiresAt) {
        return rejected(
          'expired',
          `作用域令牌已过期（任务「${record.taskId}」的令牌过期于 ${toIso(record.expiresAt)}），不能再用它调用`,
        );
      }
      return {
        ok: true,
        scope: {
          taskId: record.taskId,
          workerId: record.workerId,
          characterId: record.characterId,
          epoch: record.epoch,
          credentialId: record.id,
          expiresAt: record.expiresAt,
        },
      };
    },

    revokeTaskClaimCredential(taskId: string): number {
      const target = requireIdentifier(taskId, 'taskId');
      const at = now();
      const records = compactTaskClaimCredentials(options.store.load(), at);
      const revoked = new Set<string>();
      for (const record of records) {
        if (record.taskId === target && isLive(record, at)) revoked.add(record.id);
      }
      // 没有在期的可吊销（没签发过 / 早就失效）：不写盘，幂等。
      if (revoked.size === 0) return 0;
      options.store.save(
        records.map((record) => (revoked.has(record.id) ? { ...record, revokedAt: at } : record)),
      );
      return revoked.size;
    },
  };
}

/** 内存登记表（单测与不需要落盘的宿主用）。 */
export function createMemoryTaskClaimCredentialStore(
  initial: readonly TaskClaimCredentialRecord[] = [],
): TaskClaimCredentialStore {
  let records: TaskClaimCredentialRecord[] = initial.map((record) => ({ ...record }));
  return {
    load: () => records.map((record) => ({ ...record })),
    save(next) {
      records = next.map((record) => ({ ...record }));
    },
  };
}

/* ------------------------------------------------------------------ *
 * Node 落盘：<dataDir>/task-claim-credentials.json
 * ------------------------------------------------------------------ */

export interface NodeTaskClaimCredentialStoreOptions {
  /** Stratix 数据目录（service 进程管；与 drivers.json、gap-ledger.jsonl 同源）。 */
  readonly dataDir: string;
  /** 日志口；缺省静默。只用来留「登记表坏了，已降级为空」这一类痕迹。 */
  readonly logger?: (line: string) => void;
}

/**
 * 登记表的 Node 落盘实现。
 *
 * - **原子替换**：先写同目录临时文件再 rename ⇒ 进程被杀时不会留下半截 JSON
 *   （半截 JSON 会被读成「坏文件 ⇒ 全部失效」，原子写让「坏」只来自真正的外力）；
 * - **文件权限 0600**：里面虽只有哈希，它仍然是凭据登记表，不给同机其它用户读；
 * - **单机单写**：一个 service 进程拥有这份数据目录，不做跨进程锁。
 */
export function createNodeTaskClaimCredentialStore(
  options: NodeTaskClaimCredentialStoreOptions,
): TaskClaimCredentialStore {
  const filePath = path.join(options.dataDir, TASK_CLAIM_CREDENTIALS_FILENAME);
  return {
    load(): readonly TaskClaimCredentialRecord[] {
      let text: string;
      try {
        text = fs.readFileSync(filePath, 'utf8');
      } catch (error) {
        // 文件还没建过 = 空登记表（不是坏文件）。
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      }
      const parsed = parseTaskClaimCredentialFile(text);
      if (parsed.degraded) {
        options.logger?.(
          `[task-claim-credential] 凭据登记表坏了，按空处理（所有作用域令牌判无效）：${parsed.reason}（${filePath}）`,
        );
      }
      return parsed.records;
    },

    save(records): void {
      const temporary = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
      try {
        fs.mkdirSync(options.dataDir, { recursive: true });
        fs.writeFileSync(temporary, serializeTaskClaimCredentialFile(records), {
          encoding: 'utf8',
          flag: 'wx',
          mode: 0o600,
        });
        fs.renameSync(temporary, filePath);
      } finally {
        // 临时文件残留不能留垃圾（rename 成功时它已不存在）。
        try {
          if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
        } catch {
          // 清理临时文件失败不掩盖原始结果。
        }
      }
    },
  };
}

/** 生产装配：落盘登记表 + 服务（组合根给 dataDir 即可）。 */
export function createNodeTaskClaimCredentialService(
  options: NodeTaskClaimCredentialStoreOptions & Pick<TaskClaimCredentialServiceOptions, 'now'>,
): TaskClaimCredentialService {
  return createTaskClaimCredentialService({
    store: createNodeTaskClaimCredentialStore(options),
    ...(options.now ? { now: options.now } : {}),
  });
}
