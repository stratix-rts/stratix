/**
 * 文件职责：一句话建队**幂等账的 Node 落盘实现**（@since task_1798860272026_1 · mission_1798860184562_1）。
 *
 * 输入：`dataDir`（落盘目录归 service 进程管）+ 纯契约（`src/core/team/idempotency.ts`）。
 * 输出：`TeamIdempotencyLedger` 的生产实现（read / begin / finalize）。
 *
 * ============ 为什么落盘 ============
 *   一句话建队是**给人用的写操作**：网络 retries、Gateway 重启或调用方不确定首调结果时，
 *   同一个 `idempotencyKey` 不能复制一支团队。改前台账只在**进程内**（32 条 FIFO），
 *   `reports/design/one-sentence-team-r7.md` 已实测：同 key 跨重启再建一队（名册 7 → 10）。
 *   ⇒ 这份账必须**跨进程重建可恢复**：落在 `host.dataDir` 下，网关重启后同键回放首次完整终回执。
 *
 * ============ 三条纪律 ============
 *   1. **原子写**：一律同目录临时文件 + rename（进程被杀时不留半截 JSON —— 半截 JSON 读回来
 *      就是「账本坏了」⇒ fail-closed ⇒ 建队被拒，比悄悄少记一条安全得多）。
 *   2. **损坏即 fail-closed**：JSON 坏 / 形状不对 ⇒ **抛错**，不降级成「空账本」。
 *      why：降级成空账本 = 把「判不了」当成「没有」⇒ 同键会再建一队（正是本单要消灭的那件事）。
 *      宁可这一次建队被拒（有据可查），也不放行一次重复建队。
 *   3. **不存秘密**：账本里只有建队回执（角色 id / 任务 id / 护栏数值 / program id）与意图摘要，
 *      没有令牌、没有凭据、没有密钥。
 *
 * ============ 边界（如实说清）============
 *   · 作用域 = **实例 id + 幂等键** ⇒ 不同实例用同一个 key 各建各的，互不串回执。
 *   · 记录上限 32 条 FIFO，**只淘汰已完成记录**；未决（pending）记录一条都不丢。
 *   · 本实现是**单机单写**（一个 service 进程拥有这份数据目录），不做跨进程文件锁
 *     —— 与限流熔断快照 / 标签词表同一前提。
 *   · **跨 world_state 与 program DB 的分布式回滚做不了也不假装**：本账只保证
 *     「同键不复制一支队」，不保证「失败建队的半支队被自动收拾干净」。
 *
 * 禁止事项：
 *   1. 非原子写（半截 JSON = 账本坏 = fail-closed = 建队被拒）；
 *   2. 把写失败当成功（工具回执的语义是「台账已记」，没落盘就不能说记了）；
 *   3. 在这里做业务裁决（队形 / 人数 / 护栏 / program 归属）—— 那是工具层的活。
 *
 * @since task_1798860272026_1（mission_1798860184562_1 · 一句话建队幂等跨重启与跨副本持久化）。
 */

import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';

import {
  TEAM_IDEMPOTENCY_MAX_RECORDS,
  TeamIdempotencyError,
  evictTeamIdempotencyRecords,
  findTeamIdempotencyRecord,
  normalizeTeamIdempotencyIntent,
  upsertTeamIdempotencyRecord,
  type TeamIdempotencyIntent,
  type TeamIdempotencyLedger,
  type TeamIdempotencyRecord,
  type TeamIdempotencyScope,
} from '../../core/team/idempotency';

/** 幂等账文件名（直接落在 dataDir 下，不建子目录）。 */
export const TEAM_IDEMPOTENCY_FILENAME = 'team-idempotency.json';

/** 幂等账文件版本号（形状演进靠它，旧版本不猜不迁）。 */
export const TEAM_IDEMPOTENCY_FILE_VERSION = 1;

/** 落盘文件的样子（版本化）。 */
export interface TeamIdempotencyFile {
  readonly version: typeof TEAM_IDEMPOTENCY_FILE_VERSION;
  /** 写这份文件的时刻（ms；只做审计，不参与裁决）。 */
  readonly updatedAt: number;
  /** 记录列表（**按插入顺序**：最老在前 —— FIFO 淘汰靠这个次序）。 */
  readonly records: readonly TeamIdempotencyRecord[];
}

export interface NodeTeamIdempotencyStoreOptions {
  /** Stratix 数据目录（与标签词表 / 缺口账本 / 调度策略同源）。 */
  readonly dataDir: string;
  /** 日志口（缺省 console.warn，带 `[team-idempotency]` 前缀）；单测注入收集。 */
  readonly logger?: (line: string) => void;
  /** 时钟（缺省 Date.now）；单测注入固定值。 */
  readonly now?: () => number;
  /** 条数上限（缺省 32）。 */
  readonly maxRecords?: number;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 数值字段：有限且不为负。 */
function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/** 非空字符串字段。 */
function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/**
 * 把未知 JSON 校验成一条记录（纯函数）。
 *
 * 返回 null = 这条记录损坏（由实现方 fail-closed）。
 * 认识之外的多余字段不致命（版本号才是形状演进的闸）。
 */
export function parseTeamIdempotencyRecord(raw: unknown): TeamIdempotencyRecord | null {
  if (!isPlainObject(raw)) return null;
  if (!isNonEmptyString(raw.instanceId)) return null;
  if (!isNonEmptyString(raw.idempotencyKey)) return null;
  if (raw.state !== 'pending' && raw.state !== 'completed') return null;
  if (!isPlainObject(raw.intent)) return null;
  if (!isNonEmptyString(raw.intent.tool)) return null;
  if (typeof raw.intent.goal !== 'string') return null;
  if (!isNonNegativeNumber(raw.startedAt)) return null;
  if (!isNonNegativeNumber(raw.updatedAt)) return null;
  // data：pending ⇒ 必须是 null；completed ⇒ 必须是对象（终回执的完整 data）。
  if (raw.state === 'pending') {
    if (raw.data !== null && raw.data !== undefined) return null;
  } else if (!isPlainObject(raw.data)) {
    return null;
  }
  return {
    instanceId: raw.instanceId,
    idempotencyKey: raw.idempotencyKey,
    state: raw.state,
    intent: { tool: raw.intent.tool, goal: raw.intent.goal },
    data: raw.state === 'completed' ? (raw.data as Readonly<Record<string, unknown>>) : null,
    startedAt: raw.startedAt,
    updatedAt: raw.updatedAt,
  };
}

/**
 * 把未知 JSON 校验成账本文件（纯函数）。
 *
 * 返回 null = 这份文件损坏（由实现方 fail-closed 抛错，不降级成空账本）。
 */
export function parseTeamIdempotencyFile(raw: unknown): TeamIdempotencyFile | null {
  if (!isPlainObject(raw)) return null;
  if (raw.version !== TEAM_IDEMPOTENCY_FILE_VERSION) return null;
  if (!isNonNegativeNumber(raw.updatedAt)) return null;
  if (!Array.isArray(raw.records)) return null;
  const records: TeamIdempotencyRecord[] = [];
  for (const item of raw.records as readonly unknown[]) {
    const record = parseTeamIdempotencyRecord(item);
    if (record === null) return null;
    records.push(record);
  }
  return { version: TEAM_IDEMPOTENCY_FILE_VERSION, updatedAt: raw.updatedAt, records };
}

/** 记录列表 → 落盘文件（键序固定：version / updatedAt / records）。 */
export function toTeamIdempotencyFile(
  records: readonly TeamIdempotencyRecord[],
  updatedAt: number,
): TeamIdempotencyFile {
  return {
    version: TEAM_IDEMPOTENCY_FILE_VERSION,
    updatedAt,
    records: records.map((record) => ({
      instanceId: record.instanceId,
      idempotencyKey: record.idempotencyKey,
      state: record.state,
      intent: { tool: record.intent.tool, goal: record.intent.goal },
      data: record.data,
      startedAt: record.startedAt,
      updatedAt: record.updatedAt,
    })),
  };
}

/**
 * Node 落盘幂等账（生产实现）。
 *
 * 语义与进程级内存账**同款**（同一套纯函数裁决：`findTeamIdempotencyRecord` /
 * `upsertTeamIdempotencyRecord` / `evictTeamIdempotencyRecords`）⇒ 两份实现的边界一致。
 */
export function createNodeTeamIdempotencyStore(options: NodeTeamIdempotencyStoreOptions): TeamIdempotencyLedger {
  const target = path.join(options.dataDir, TEAM_IDEMPOTENCY_FILENAME);
  const maxRecords = options.maxRecords ?? TEAM_IDEMPOTENCY_MAX_RECORDS;
  const log = options.logger ?? ((line: string): void => {
    console.warn(`[team-idempotency] ${line}`);
  });
  const now = options.now ?? ((): number => Date.now());

  /** 读账本；不存在 ⇒ 空账本；坏 ⇒ 抛（fail-closed）。 */
  const load = (): TeamIdempotencyFile => {
    let text: string;
    try {
      text = fs.readFileSync(target, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        // 从没写过 = 还没有任何记录（这是事实，不是故障，不打日志）。
        return { version: TEAM_IDEMPOTENCY_FILE_VERSION, updatedAt: now(), records: [] };
      }
      log(`幂等账读取失败（${target}）：${describe(error)}`);
      throw new TeamIdempotencyError(`读幂等账失败（${target}）：${describe(error)}`);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (error) {
      log(`幂等账不是合法 JSON（${target}）：${describe(error)}`);
      throw new TeamIdempotencyError(`幂等账文件不是合法 JSON（${target}）· 判不了账本状态，不放行建队`);
    }
    const file = parseTeamIdempotencyFile(raw);
    if (file === null) {
      log(`幂等账文件校验不过（版本或字段不合法，${target}）`);
      throw new TeamIdempotencyError(`幂等账文件校验不过（${target}）· 判不了账本状态，不放行建队`);
    }
    return file;
  };

  /** 原子写（临时文件 + rename）。写失败：清临时文件、打日志、抛错。 */
  const save = (records: readonly TeamIdempotencyRecord[]): void => {
    const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
    try {
      fs.mkdirSync(options.dataDir, { recursive: true });
      fs.writeFileSync(temporary, `${JSON.stringify(toTeamIdempotencyFile(records, now()), null, 2)}\n`, {
        encoding: 'utf8',
        flag: 'wx',
      });
      fs.renameSync(temporary, target);
    } catch (error) {
      try {
        fs.unlinkSync(temporary);
      } catch {
        // rename 成功时它已不存在；真的清不掉也不盖住原始错误。
      }
      log(`幂等账落盘失败（${target}）：${describe(error)}`);
      throw new TeamIdempotencyError(`写幂等账文件失败（${target}）：${describe(error)}`);
    }
  };

  return {
    read(scope: TeamIdempotencyScope): TeamIdempotencyRecord | null {
      return findTeamIdempotencyRecord(load().records, scope);
    },

    begin(scope: TeamIdempotencyScope, intent: TeamIdempotencyIntent): TeamIdempotencyRecord {
      const file = load();
      if (findTeamIdempotencyRecord(file.records, scope)) {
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
      save(evictTeamIdempotencyRecords(upsertTeamIdempotencyRecord(file.records, record), maxRecords));
      return record;
    },

    finalize(scope: TeamIdempotencyScope, data: Readonly<Record<string, unknown>>): TeamIdempotencyRecord {
      const file = load();
      const existing = findTeamIdempotencyRecord(file.records, scope);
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
      save(evictTeamIdempotencyRecords(upsertTeamIdempotencyRecord(file.records, record), maxRecords));
      return record;
    },
  };
}
