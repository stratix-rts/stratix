/**
 * 文件职责：**usage 账目的落账与读口薄封装**（SAC L2，PLATFORM-DESIGN §6.2）——
 *   node 侧 IO：把 {@link UsageEvent} 追加进 `<dataDir>/usage/YYYY-MM-DD.jsonl`
 *   （一天一个文件，追加写，一行一事件 —— 原子行），以及把账读回来聚合（只读）。
 * 输入：dataDir + 告警口；UsageEvent（append）。
 * 输出：append（落账，永不抛）/ readDay / readAll / summarize（读口）。
 * 禁止事项：
 *   1. **append 抛错绑架主路径** —— 落账失败只 warn（与 L1 同款纪律）：usage 采集是
 *      旁路记账，写不进账不能把 worker 班次的收尾拖死；
 *   2. 碰 `core/goal` / `core/link` / `core/ledger` 的文件域 —— usage 目录独立
 *      （`<dataDir>/usage/`），不与任何既有账目共用路径；
 *   3. 在这里做聚合逻辑 —— 加总 / 分组 / 命中率全在 core 纯模块 `summarizeUsage`，
 *      这里只做文件 IO 与逐行 parse（坏行跳过不抛）；
 *   4. 无界读 —— 读口按「天文件」读；`readAll` 只在显式要全量时用（文件一天一个、
 *      行很小，量级 = 班次数，日积月累也线性可控）。
 *
 * @since SAC L2（usage 事件：班次 usage 抽取落账 + 汇总读口；合同
 *        designs-2026-12-09/sac/specs/L2-usage-events.md）。
 */

import fs from 'fs';
import path from 'path';

import {
  coerceUsageEvent,
  summarizeUsage,
  usageDayKey,
  type UsageEvent,
  type UsageSummary,
  type UsageSummaryOptions,
} from '../../core/usage/usage-extract';

/** usage 账目录（相对 dataDir 的固定子目录；SPEC：usage 目录独立）。 */
export const USAGE_LEDGER_DIR_NAME = 'usage';

/** usage 账目录绝对路径。 */
export function usageLedgerDir(dataDir: string): string {
  return path.join(dataDir, USAGE_LEDGER_DIR_NAME);
}

/** 某一天的账目文件（`<dataDir>/usage/YYYY-MM-DD.jsonl`）。 */
export function usageDayFile(dataDir: string, day: string): string {
  return path.join(usageLedgerDir(dataDir), `${day}.jsonl`);
}

/** append 的依赖（warn 缺省 console.warn —— 泵把 logger 递进来）。 */
export interface UsageLedgerOptions {
  readonly dataDir: string;
  readonly warn?: (line: string) => void;
}

/** usage 账目的落账 + 读口（append 永不抛；读口对坏行 tolerant）。 */
export interface UsageLedger {
  /** 追加一条事件（同步原子行；失败只 warn，永不抛 —— 主路径不受牵连）。 */
  readonly append: (event: UsageEvent) => void;
  /** 读某一天的事件（文件不存在 / 行坏 ⇒ 空数组 / 跳行）。 */
  readonly readDay: (day: string) => UsageEvent[];
  /** 读全部天文件（按文件名升序 = 时间升序）的事件。 */
  readonly readAll: () => UsageEvent[];
  /** 聚合读口：date 给了只聚那一天；没给聚全量。 */
  readonly summarize: (
    options?: UsageSummaryOptions & { readonly date?: string }
  ) => UsageSummary;
}

/** 单日文件名（`YYYY-MM-DD.jsonl`）；不是这个形状的不读（目录里可能有半截 tmp）。 */
const DAY_FILE_RE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;

/** 读一个账目文件 → 事件数组（缺文件 ⇒ []；坏行跳过；不抛）。 */
function readDayFile(file: string): UsageEvent[] {
  let body: string;
  try {
    body = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const events: UsageEvent[] = [];
  for (const line of body.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    try {
      const event = coerceUsageEvent(JSON.parse(trimmed));
      if (event !== null) events.push(event);
    } catch {
      // 坏行跳过（半截写入 / 手改坏 —— 读口不炸）。
    }
  }
  return events;
}

/** 造 usage 账目（薄封装；聚合逻辑在 core 纯模块，这里只有 IO）。 */
export function createUsageLedger(options: UsageLedgerOptions): UsageLedger {
  const warn = options.warn ?? ((line: string): void => console.warn(line));
  const dir = usageLedgerDir(options.dataDir);
  /** 目录建过没有（append 惰性建一次；读口不建目录）。 */
  let dirEnsured = false;
  const append = (event: UsageEvent): void => {
    try {
      if (!dirEnsured) {
        fs.mkdirSync(dir, { recursive: true });
        dirEnsured = true;
      }
      // 一行一事件、单次 appendFileSync（小行追加是原子行；与泵的 copilot-events 存档同手法）。
      fs.appendFileSync(usageDayFile(options.dataDir, usageDayKey(event.at)), `${JSON.stringify(event)}\n`);
    } catch (error) {
      warn(
        `[usage-ledger] 落账失败（不影响主路径）：${error instanceof Error ? error.message : String(error)}`
      );
    }
  };
  const readDay = (day: string): UsageEvent[] => readDayFile(usageDayFile(options.dataDir, day));
  const readAll = (): UsageEvent[] => {
    let entries: string[];
    try {
      entries = fs.readdirSync(dir);
    } catch {
      return [];
    }
    const days = entries
      .map((name) => DAY_FILE_RE.exec(name)?.[1])
      .filter((day): day is string => day !== undefined)
      .sort();
    const events: UsageEvent[] = [];
    for (const day of days) events.push(...readDayFile(usageDayFile(options.dataDir, day)));
    return events;
  };
  return {
    append,
    readDay,
    readAll,
    summarize: (summarizeOptions = {}) => {
      const { date, ...by } = summarizeOptions;
      const events = date !== undefined ? readDay(date) : readAll();
      return summarizeUsage(events, by);
    },
  };
}
