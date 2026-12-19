/**
 * 文件职责：编组任务收尾台账的 Node 落盘 —— <dataDir>/mission-settlements.jsonl，
 *   一行一条收尾记录（只追加）；启动时全量读回合并成内存视图，之后写侧只追加、读侧吃内存。
 *
 * 输入：dataDir 与纯逻辑（../mission-settlement-ledger）。
 * 输出：MissionSettlementLedgerPort 的生产实现（core 的聚合关单门经登记处吃它）。
 *
 * 禁止事项：
 *   1. 改写 / 截断账本 —— 只追加（appendFileSync flag:'a'）；半行 / 坏行由宽容解析逐行丢弃，
 *      **绝不回写修正**；
 *   2. 让写失败打断终态迁移 —— record 不向外抛（core 侧还有一层兜底 try/catch），
 *      失败留 lastWriteError 给日志；
 *   3. 在这里做「算不算已结算」的裁决 —— 裁决在 core（machine.ts 的聚合门）。
 *
 * 并发口径：与 gap-ledger-node 同款 —— 同进程内的追加是串行的（Node 单线程），
 *   进程间不共享写（专用服务拓扑里 service 进程是唯一写者，与 world-snapshot.json 同一口径）。
 *
 * @since task_1797631872009_1
 */

import fs from 'fs';
import path from 'path';

import {
  MISSION_SETTLEMENT_FILE_NAME,
  mergeMissionSettlements,
  normalizeMissionSettlement,
  parseMissionSettlementText,
  serializeMissionSettlement,
  type MissionSettlementLedgerView,
  type MissionSettlementInput,
} from '../mission-settlement-ledger';
import type {
  MissionSettlementLedgerPort,
  MissionSettlementRecord,
} from '../../../core/mission/settlement';

export interface NodeMissionSettlementLedgerOptions {
  readonly dataDir: string;
  /** 时钟（缺省 Date.now）；单测注入可控时刻。 */
  readonly now?: () => number;
  /** 写失败时的告警口（缺省 console.warn）；单测注入收集。 */
  readonly warn?: (message: string) => void;
  /**
   * 旧档终态回填的**种子记录**（@since task_1797631872009_1）：快照 missions 里早已是终态、
   * 但台账（本单新建）还没有它们那一条的任务，按「先创建先记」给进来。
   * 创建时归一合并，**只追加台账里还没有的键**（(missionId, phase) 已存在的不重复追加）；
   * settledAt 用调用方给的（回填时刻没有证据价值 —— 证据是快照里它已终态这个事实本身）。
   */
  readonly seed?: readonly MissionSettlementInput[];
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 造收尾台账：读旧档 → 合并种子（旧档终态回填）→ 内存视图；返回 core 端口形状（read / record）
 * + 只读全量面。seed 只追加台账里还没有的 (missionId, phase) 键 —— 重启不产生重复行。
 */
export function createNodeMissionSettlementLedger(
  options: NodeMissionSettlementLedgerOptions
): MissionSettlementLedgerPort &
  MissionSettlementLedgerView & {
    lastWriteError(): string | null;
    /**
     * 迟到补种（R3 @since task_1797639092291_1）：state 载入后把**此刻**快照里早已终态的
     * missions 补进台账。与 options.seed 走同一份 applySeed —— 只补缺的 (missionId, phase)
     * 键，重复调用 / 与实时 record 撞车都零重复行（幂等）。
     */
    reseed(inputs: readonly MissionSettlementInput[]): void;
  } {
  const now = options.now ?? ((): number => Date.now());
  const warn = options.warn ?? ((message: string): void => {
    console.warn(`[mission-settlement] ${message}`);
  });
  const filePath = path.join(options.dataDir, MISSION_SETTLEMENT_FILE_NAME);

  // —— 读旧档：文件不存在 = 还没有任何收尾记录（这是事实，不是错误）——
  let text = '';
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      warn(`读收尾台账失败，按空档起步（${filePath}）：${describe(error)}`);
    }
  }
  const parsed = parseMissionSettlementText(text);
  if (parsed.droppedLines > 0) {
    warn(`收尾台账有 ${parsed.droppedLines} 行坏行被丢弃（${filePath}）`);
  }
  let records: readonly MissionSettlementRecord[] = parsed.records;

  let lastWriteError: string | null = null;

  const append = (record: MissionSettlementRecord): boolean => {
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.appendFileSync(filePath, serializeMissionSettlement(record), { encoding: 'utf8', flag: 'a' });
      lastWriteError = null;
      return true;
    } catch (error) {
      lastWriteError = `写收尾台账失败（${filePath}）：${describe(error)}`;
      warn(lastWriteError);
      return false;
    }
  };

  // —— 旧档终态回填：只补台账里还没有的键（幂等：重启 / 换目录 / 重复调用不产生重复追加）——
  // R3（@since task_1797639092291_1）：构造期 seed 循环抽成 applySeed —— 同一份幂等逻辑
  //   既服务创建时的 options.seed，也服务组合根 wrapper 在 state 载入后的迟到补种（reseed 口）。
  const applySeed = (inputs: readonly MissionSettlementInput[]): void => {
    for (const input of inputs) {
      const normalized = normalizeMissionSettlement({ ...input, settledAt: input.settledAt ?? now() });
      if (!normalized) continue;
      const exists = records.some(
        (record) => record.missionId === normalized.missionId && record.phase === normalized.phase
      );
      if (exists) continue;
      records = mergeMissionSettlements(records, [normalized]);
      append(normalized);
    }
  };
  applySeed(options.seed ?? []);

  return {
    // —— core 读口：内存视图 O(1) 查询 ——
    read(missionId: string): MissionSettlementRecord | null {
      // 同一 id 可能有多条（done 后重开再 cancelled）：取 settledAt 最早的一条 —— 收尾时刻是事实。
      let earliest: MissionSettlementRecord | null = null;
      for (const record of records) {
        if (record.missionId !== missionId) continue;
        if (!earliest || record.settledAt < earliest.settledAt) earliest = record;
      }
      return earliest;
    },
    readAll(): readonly MissionSettlementRecord[] {
      return records;
    },
    // —— core 写口：归一 → 内存视图更新 → 追加落盘（写失败只告警，不抛）——
    record(input: MissionSettlementInput): void {
      const normalized = normalizeMissionSettlement({ ...input, settledAt: input.settledAt ?? now() });
      if (!normalized) {
        warn(`收尾台账收到不合法的记账事实（missionId=${String(input.missionId)}）—— 丢弃`);
        return;
      }
      records = mergeMissionSettlements(records, [normalized]);
      append(normalized);
    },
  // 诊断口：最近一次追加失败的原因（成功后清空）—— 落盘失败不打断命令，但必须可查。
  lastWriteError(): string | null {
    return lastWriteError;
  },
  // —— 迟到补种口：与构造期 seed 同一份幂等循环（见上方 applySeed）——
  reseed(inputs: readonly MissionSettlementInput[]): void {
    applySeed(inputs);
  },
};
}
