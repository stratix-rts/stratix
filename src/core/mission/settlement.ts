/**
 * 文件职责：编组任务**收尾台账**的 core 端口与模块级登记处 ——
 *   聚合关单门（machine.ts）对「名册里已找不到」的子任务问它：台账上有没有它的收尾记录。
 *
 * 背景（task_1797631872009_1 / 实证 mission_1796617743715_1）：名册每副本只留 MAX_MISSIONS=100 条，
 *   超限丢**最早收尾**的终态条（dropSettledMissions）。被挤出的子任务在 missions 数组里彻底消失，
 *   聚合关单门（记录权威判定）把它永远当「审计记录声明但缺失 ⇒ 未收尾」⇒ 父任务永远关不了单。
 *
 * 修法（口径）：被挤出的子任务若有**持久收尾台账**（记录 id + phase(done/cancelled) + 收尾时刻）
 *   ⇒ 计入已结算；台账上也没有 ⇒ **仍拒绝并点名 missing**（missing 不能当 done ——
 *   「看不见就放行」是 v1.14 以来的既有铁律，本单不改）。
 *
 * 分层纪律（core 零 IO）：
 *   - 本文件只有**类型 + 模块级登记处**（照 lineage.ts 的守门登记处同款）——不碰 fs、不落盘；
 *   - 落盘实现在 app/services 侧（mission-settlement-ledger-node），经登记处注入；
 *   - 写口（record）同样从 core 侧上报终态迁移时调用（manager.ts 的 commit() enteringTerminal
 *     分支）—— core 只「告知事实」，落不落盘、落到哪，归注入方。
 *
 * why 是模块级而不是构造参数：mission manager 在两个组合根里构造（main-entry / gateway
 *   stratix-service），而台账的读写实现住在**服务侧**（app/services）—— 两者不在同一条构造链上，
 *   硬塞构造参数就得改两个组合根（都不在本次写范围内）。登记处是**单一真相**：
 *   manager / machine 优先用构造参数（若给了），缺省才问登记处；没登记 ⇒ 行为与此前逐字一致。
 *
 * 禁止事项：
 *   1. 碰 fs / 网络 / 任何 IO —— 这里是纯 core 模块，落盘由注入方负责；
 *   2. 让「读口抛错」被当成「台账没有」—— machine.ts 侧按 fail closed 处理（照常挡门）；
 *   3. 在这里做「算不算已结算」的裁决 —— 裁决在 machine.ts（包函数证据 + 台账读口补证）。
 *
 * @since task_1797631872009_1
 */

/** 子任务收尾相位的词表 —— 与 `@stratix/task-engine` 的 TERMINAL_PHASES（done / cancelled）同源。 */
export type MissionSettlementPhase = 'done' | 'cancelled';

/** 台账里的一条收尾记录（core 侧只定义**形状**，序列化与落盘归注入方）。 */
export interface MissionSettlementRecord {
  readonly missionId: string;
  readonly phase: MissionSettlementPhase;
  /** 收尾时刻（epoch ms）。 */
  readonly settledAt: number;
}

/**
 * 收尾台账的**读口**：问「这条编组任务的持久收尾记录是什么」。
 *
 * 返回：
 *   - 记录在案 ⇒ 对应记录（phase + settledAt）；
 *   - 台账上没有 ⇒ null。
 *
 * 约束（machine.ts 侧的纪律）：**抛错 = fail closed**（照常挡门，绝不把读失败当「已结算」）。
 */
export type MissionSettlementLedgerReader = (
  missionId: string
) => MissionSettlementRecord | null;

/**
 * 收尾台账的**写口**：core 在终态迁移落地时上报（done / cancelled）。
 *
 * 约束：core 只告知事实，**不 await、不重试、不因写口失败改变命令结果** ——
 *   台账是旁路留痕（与命令总线同一纪律：写口抛错不许打断本轮 store 写入）。
 */
export type MissionSettlementLedgerWriter = (record: MissionSettlementRecord) => void;

/** 一并注入的读写口（manager 构造参数 / machine 登记处共用这一份形状）。 */
export interface MissionSettlementLedgerPort {
  readonly read: MissionSettlementLedgerReader;
  readonly record: MissionSettlementLedgerWriter;
}

let registeredSettlementLedger: MissionSettlementLedgerPort | null = null;

/** 登记默认收尾台账（服务侧在拿到落盘实现之后登记；传 null = 撤下）。 */
export function setMissionSettlementLedger(port: MissionSettlementLedgerPort | null): void {
  registeredSettlementLedger = port;
}

/** 取默认收尾台账（没登记 = null = 台账缺席，聚合门行为与此前逐字一致）。 */
export function getMissionSettlementLedger(): MissionSettlementLedgerPort | null {
  return registeredSettlementLedger;
}

/**
 * 收尾台账读口的**安全取值**（machine.ts 用）：读口抛错按「没有台账」处理（fail closed）。
 *
 * why 吞错但不吞语义：抛错时返回 null ⇒ machine 侧的口径「台账上也没有 ⇒ 仍拒绝」恰好就是
 *   fail closed —— 读失败绝不会被当成「已结算」放行。留 warn 由调用方（machine 不发通知，
 *   由 manager 侧的拒绝路径如实带上原因）。
 */
export function readSettlementRecordSafe(
  reader: MissionSettlementLedgerReader,
  missionId: string
): MissionSettlementRecord | null {
  try {
    return reader(missionId);
  } catch {
    // fail closed：读不出来 ≠ 已结算。异常本身不再外抛（门的裁决不被旁路炸穿）。
    return null;
  }
}
