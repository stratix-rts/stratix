/**
 * 文件职责：编组任务**归档条目**的 core 端口与模块级登记处 —— 终态迁移落地那一拍，
 *   把名册条目上「被名册挤出后会彻底丢掉的那半」（标题 / brief 建单值 / 名册单位 / 依赖 /
 *   父单 / 建单时刻）追加归档，落 <dataDir>/mission-archive.jsonl（只追加、一行一条）。
 *
 * 背景（reports/design/mission-roster-archive-probe.md 实证）：名册每副本只留 MAX_MISSIONS=100 条，
 *   终态条按「收尾先后」排队，最早收尾的那条被 dropSettledMissions 挤掉 ⇒ 被挤出的编组任务在
 *   missions 数组里彻底消失 ⇒ 它的 title / brief 建单值 / unitIds / dependsOn / parentId
 *   **无处留存**（收尾台账只留 id + 相位 + 收尾时刻，别的都在名册条目上）。
 *   本档案面把「丢的那半」补回来 —— **只补历史**，不改名册语义、不参与任何关单裁决。
 *
 * 分层纪律（core 零 IO，照 settlement.ts 同款）：
 *   - 本文件只有**类型 + 模块级登记处 + 纯装配**——不碰 fs、不落盘；
 *   - 落盘实现在 app/services/persistence/mission-archive-node.ts，经登记处注入；
 *   - 写口（record）由 core 在终态迁移落地时调用（manager.ts 的 enteringTerminal 分支）——
 *     core 只「告知事实」，落不落盘、落到哪，归注入方。
 *
 * why 是模块级而不是构造参数：mission manager 在两个组合根里构造（main-entry / gateway
 *   stratix-service），而归档的落盘实现住在**服务侧**（app/services/persistence）—— 两者不在同一条
 *   构造链上。登记处是**单一真相**：没登记 ⇒ 行为与此前逐字一致（不写归档 ⇒ 不丢命令结果）。
 *
 * 禁止事项：
 *   1. 碰 fs / 网络 / 任何 IO —— 这里是纯 core 模块，落盘由注入方负责；
 *   2. 在这里做「归档条目算不算数」的裁决 —— 归档面**纯只读**，绝不进关单裁决路径
 *      （读回与关单不同源这件事在 docs/DATA-RETENTION.md 里正面写死）；
 *   3. 把归档当名册的真相 —— 双源口径是「名册为准、归档只补历史」（不静默合并）。
 *
 * @since task_1798562255951_13（mission_1798562221891_15 · 名册归档查询面 A+B）
 */

import type { MissionBrief, MissionView } from '../types';

/** 归档条目的终态相位（与收尾台账同一词表：done / cancelled）。 */
export type MissionArchivePhase = 'done' | 'cancelled';

/**
 * 一条归档条目 —— 终态迁移那一拍从名册条目上抄下来的事实。
 *
 * why 这些字段：它们正是探查报告 §2.4 逐字段判定为「挤出后 ❌ 丢」的那半
 *   （title / brief 建单值 / unitIds / dependsOn / parentId / createdAt）。
 *   相位与收尾时刻也在（终态事实的唯一机器可读落点本就是收尾台账 —— 这里随条目一起留一份）。
 */
export interface MissionArchiveEntry {
  /** 编组任务 id。 */
  readonly missionId: string;
  /** 终态相位（done / cancelled）。 */
  readonly phase: MissionArchivePhase;
  /** 收尾时刻（epoch ms）。 */
  readonly settledAt: number;
  /** 副本 id（缺省 = 不知道哪个副本；不编造）。 */
  readonly instanceId?: string | null;
  /** 名册标题（挤出后唯一还能查到标题的地方）。 */
  readonly title?: string;
  /** 名册单位（该单占过哪些战场单位）。 */
  readonly unitIds?: readonly string[];
  /** 建单时刻（epoch ms）。 */
  readonly createdAt?: number;
  /** brief 建单值（requirements / acceptance / deliverables / constraints 四段）。 */
  readonly brief?: MissionBrief;
  /** 依赖的编组任务 id 清单。 */
  readonly dependsOn?: readonly string[];
  /** 父编组任务 id（缺省 / null = 不是子单）。 */
  readonly parentId?: string | null;
}

/**
 * 归档的**读口**：问「这条编组任务的归档条目是什么」。
 *
 * 返回：条目在案 ⇒ 对应条目；不在案 ⇒ null（**不是**「判不了」）。
 */
export type MissionArchiveReader = (missionId: string) => MissionArchiveEntry | null;

/**
 * 归档的**写口**：core 在终态迁移落地时上报（done / cancelled）。
 *
 * 约束：core 只告知事实，**不 await、不重试、不因写口失败改变命令结果** —— 归档是旁路留痕
 *   （与收尾台账同一纪律：写口抛错不许打断本轮 store 写入）。
 */
export type MissionArchiveWriter = (entry: MissionArchiveEntry) => void;

/** 一并注入的读写口（core 登记处与注入方共用这一份形状）。 */
export interface MissionArchivePort {
  readonly read: MissionArchiveReader;
  readonly record: MissionArchiveWriter;
}

let registeredMissionArchive: MissionArchivePort | null = null;

/** 登记默认归档端口（服务侧在拿到落盘实现之后登记；传 null = 撤下）。 */
export function setMissionArchive(port: MissionArchivePort | null): void {
  registeredMissionArchive = port;
}

/** 取默认归档端口（没登记 = null = 归档缺席，命令行为与此前逐字一致）。 */
export function getMissionArchive(): MissionArchivePort | null {
  return registeredMissionArchive;
}

/**
 * 归档读口的**安全取值**（查询面用）：读口抛错按「没有归档条目」处理。
 *
 * why 吞错但不吞语义：归档面是**纯只读旁路** —— 读不出来只是「这一条查不到」，
 *   绝不影响任何裁决（归档根本不进裁决路径）。异常不外抛（旁路炸穿不该打穿主流程）。
 */
export function readMissionArchiveSafe(
  reader: MissionArchiveReader,
  missionId: string
): MissionArchiveEntry | null {
  try {
    return reader(missionId);
  } catch {
    return null;
  }
}

/**
 * **纯装配**：名册条目 → 归档条目（core 零 IO：只搬字段，不落盘）。
 *
 * why 装配在 core：写口只吃「一条归档条目」这个形状，落盘实现（服务侧）不认识 MissionView ——
 *   两边都只认这一份形状 ⇒ 字段清单只有一处，不会两处漂移。
 *
 * @param mission 终态迁移落地后的名册条目。
 * @param phase 终态相位（done / cancelled）—— 由调用方保证（manager 只在 enteringTerminal 分支调）。
 * @param settledAt 收尾时刻（epoch ms）。
 */
export function buildMissionArchiveEntry(
  mission: MissionView,
  phase: MissionArchivePhase,
  settledAt: number
): MissionArchiveEntry {
  return {
    missionId: mission.id,
    phase,
    settledAt,
    instanceId: mission.instanceId ?? null,
    title: mission.title,
    unitIds: [...mission.unitIds],
    createdAt: mission.createdAt,
    ...(mission.brief ? { brief: mission.brief } : {}),
    ...(mission.dependsOn && mission.dependsOn.length > 0
      ? { dependsOn: [...mission.dependsOn] }
      : {}),
    parentId: mission.parentId ?? null,
  };
}
