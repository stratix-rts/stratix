/**
 * 文件职责：能力登记表的 Node 落盘（调度代码化 A0）—— <dataDir>/capability-registry.json，原子替换。
 * 输入：dataDir 与纯逻辑（core/capability 的记录校验与排序）。
 * 输出：CapabilityStore 的生产实现（load / save）。
 * 禁止事项：
 *   1. 非原子写 —— 一律同目录临时文件 + rename（照限流熔断快照的落盘实现：
 *      src/app/services/rate-limit-breaker-store-node.ts 的 save，`:80-98`）；进程被杀时不留半截 JSON；
 *   2. 把坏文件读成「登记表是空的」还不吭声 —— 读不出来 / JSON 坏 / 校验不过 ⇒ 降级为空表
 *      **并打日志**（空表意味着所有 worker 都是未知档：失败方向是「少派活」，但日志必须留下）；
 *   3. 写失败还让调用方报成功 —— 写失败清掉临时文件、打日志并**抛错**（工具回执的语义是
 *      「记录已改」，没落盘就不能说改了）；
 *   4. 在这里判档 / 匹配 —— 那是 core/capability 的纯函数，本文件只管读与写。
 *
 * 单机单写：一个 service 进程拥有这份数据目录（与限流熔断快照同一前提），不做跨进程锁。
 * 每次工具调用整份读回（条数、标签数、模板正文都有上限，见 core/capability/registry.ts）——
 * 不设内存缓存，免得缓存与磁盘漂移。
 */

import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';

import {
  MAX_CAPABILITY_RECORDS,
  parseCapabilityRecord,
  sortCapabilityRecords,
  type CapabilityRecord,
  type CapabilityRegistry,
} from '../../../core/capability';

/** 登记表文件名（直接落在 dataDir 下，不建子目录）。 */
export const CAPABILITY_REGISTRY_FILENAME = 'capability-registry.json';

/** 登记表文件版本号（形状演进靠它，旧版本不猜不迁）。 */
export const CAPABILITY_REGISTRY_FILE_VERSION = 1;

/** 落盘文件的样子（版本化：形状演进靠版本号）。 */
export interface CapabilityRegistryFile {
  readonly version: typeof CAPABILITY_REGISTRY_FILE_VERSION;
  /** 写这份文件的时刻（ms；只做审计，不参与裁决）。 */
  readonly savedAt: number;
  readonly records: readonly CapabilityRecord[];
}

/** 登记表 ↔ 落盘之间的最小端口。 */
export interface CapabilityStore {
  /**
   * 读登记表。文件不存在 ⇒ 空表（不记日志：从没登记过是事实，不是故障）；
   * 读不出来 / JSON 坏 / 校验不过 ⇒ 空表并打日志。
   */
  load(): CapabilityRegistry;
  /** 原子写（临时文件 + rename）。写失败：清掉临时文件、打日志、抛错。 */
  save(registry: CapabilityRegistry): void;
}

export interface NodeCapabilityStoreOptions {
  /** Stratix 数据目录（与限流熔断快照、项目级上下文同源）。 */
  readonly dataDir: string;
  /** 日志口（缺省 console.warn，带 `[capability-store]` 前缀）；单测注入收集。 */
  readonly logger?: (line: string) => void;
  /** 时钟（缺省 Date.now）；单测注入固定值。 */
  readonly now?: () => number;
  /**
   * 缺 pool 存量记录的回填池（SAC FIX4b · R3-08：pool 必填的迁移口）。
   * 读到没写 pool 的记录时用它取一个池名回填（组合根给「策略第一个池」），并尽力落盘；
   * 不给 ⇒ 记录原样放行，但读口告警（`pool_required`）说明它们不进调度（不在任何池）。
   */
  readonly defaultPool?: () => string | undefined;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 数值字段：有限且不为负（负数 / NaN / Infinity / 非数一律不合法）。 */
function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/**
 * 把未知 JSON 校验成登记表（纯函数；Node 实现与单测共用同一份口径）。
 *
 * 形状不合法 ⇒ **整份判损坏返回 null**（不半恢复 —— 半张表会让泵以为「没有别的 worker」）：
 *   不是对象 / 版本不是 1 / 缺 savedAt / records 不是数组 / 超条数上限 /
 *   任意一条记录校验不过（见 core/capability 的 parseCapabilityRecord）/ 同一个键出现两次。
 * 认识之外的多余字段不致命（版本号才是形状演进的闸）。返回的记录按 key 码位序。
 */
export function parseCapabilityRegistryFile(raw: unknown): CapabilityRegistry | null {
  if (!isPlainObject(raw)) return null;
  if (raw.version !== CAPABILITY_REGISTRY_FILE_VERSION) return null;
  if (!isNonNegativeNumber(raw.savedAt)) return null;
  if (!Array.isArray(raw.records)) return null;
  if (raw.records.length > MAX_CAPABILITY_RECORDS) return null;
  const records: CapabilityRecord[] = [];
  const seen = new Set<string>();
  for (const item of raw.records as readonly unknown[]) {
    const record = parseCapabilityRecord(item);
    if (record === null) return null;
    // 同一个键出现两次 = 这份表自相矛盾（一个「通道 + 模型」只有一条记录）⇒ 整份判损坏。
    if (seen.has(record.key)) return null;
    seen.add(record.key);
    records.push(record);
  }
  return { records: sortCapabilityRecords(records) };
}

/** 登记表 → 落盘文件（记录按 key 码位序；键序固定：version / savedAt / records）。 */
export function toCapabilityRegistryFile(registry: CapabilityRegistry, savedAt: number): CapabilityRegistryFile {
  return {
    version: CAPABILITY_REGISTRY_FILE_VERSION,
    savedAt,
    records: sortCapabilityRecords(registry.records).map((record) => ({ ...record })),
  };
}

export function createNodeCapabilityStore(options: NodeCapabilityStoreOptions): CapabilityStore {
  const target = path.join(options.dataDir, CAPABILITY_REGISTRY_FILENAME);
  const log = options.logger ?? ((line: string): void => {
    console.warn(`[capability-store] ${line}`);
  });
  const now = options.now ?? ((): number => Date.now());
  /** pool_required 已告警过的记录键集合（读口每拍读一次，同一批缺 pool 的键只刷一次屏；≤64 键，有界）。 */
  const poolRequiredWarned = new Set<string>();

  /** 原子写（临时文件 + rename；load 的迁移与对外 save 走同一条路）。失败：清临时文件、打日志、抛错。 */
  const persist = (registry: CapabilityRegistry): void => {
    const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
    try {
      fs.mkdirSync(options.dataDir, { recursive: true });
      fs.writeFileSync(temporary, `${JSON.stringify(toCapabilityRegistryFile(registry, now()), null, 2)}\n`, {
        encoding: 'utf8',
        flag: 'wx',
      });
      fs.renameSync(temporary, target);
    } catch (error) {
      // 临时文件残留不能让目录留垃圾；清理失败不掩盖原始错误。
      try {
        fs.unlinkSync(temporary);
      } catch {
        // rename 成功时它已不存在；真的清不掉也不盖住原始错误。
      }
      log(`能力登记表落盘失败（${target}）：${describe(error)}`);
      throw new Error(`写能力登记表文件失败（${target}）：${describe(error)}`);
    }
  };

  /**
   * pool 必填的迁移（FIX4b · R3-08）：读到没写 pool 的存量记录 ⇒
   *   有 defaultPool ⇒ 回填 + 尽力落盘（写失败只告警，本次读到的是回填后的表，下一拍再试写回）；
   *   没有 ⇒ 原样放行 + `pool_required` 告警（同一批键只一次）。
   * 为什么不动 parseCapabilityRecord：A0 文件格式的契约在那边，改它会触发整表降级；
   *   「缺 pool 不进调度」由调度侧（workerGroupsOf / prepareTaskPools）执行。
   */
  const migrateMissingPool = (registry: CapabilityRegistry): CapabilityRegistry => {
    const missing = registry.records.filter((record) => record.pool === undefined);
    if (missing.length === 0) return registry;
    const keys = missing.map((record) => record.key).join('、');
    const fallback = options.defaultPool?.();
    if (fallback === undefined || fallback.length === 0) {
      if (!poolRequiredWarned.has(keys)) {
        poolRequiredWarned.add(keys);
        log(
          `pool_required：${missing.length} 条能力记录没写 pool（键=${keys}），视为不在任何池、不进调度；` +
            `给 store 的 defaultPool 可自动回填`
        );
      }
      return registry;
    }
    const migrated: CapabilityRegistry = {
      records: sortCapabilityRecords(
        registry.records.map((record) => (record.pool === undefined ? { ...record, pool: fallback } : record))
      ),
    };
    try {
      persist(migrated);
      log(`pool_required：${missing.length} 条能力记录没写 pool（键=${keys}），已回填默认池「${fallback}」并写回登记表`);
    } catch (error) {
      log(`pool_required 迁移落盘失败（本次按回填后的表运行，下次读再写回）：${describe(error)}`);
    }
    return migrated;
  };

  return {
    load(): CapabilityRegistry {
      let text: string;
      try {
        text = fs.readFileSync(target, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          // 从没写过 = 还没有任何 worker 登记（这是事实，不是故障，不打日志）。
          return { records: [] };
        }
        log(`能力登记表读取失败，按空表启动（${target}）：${describe(error)}`);
        return { records: [] };
      }
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch (error) {
        log(`能力登记表不是合法 JSON，按空表启动（${target}）：${describe(error)}`);
        return { records: [] };
      }
      const registry = parseCapabilityRegistryFile(raw);
      if (registry === null) {
        log(`能力登记表文件校验不过（版本或字段不合法），按空表启动（${target}）`);
        return { records: [] };
      }
      return migrateMissingPool(registry);
    },

    save(registry: CapabilityRegistry): void {
      persist(registry);
    },
  };
}
