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

/* ── 外部归宿（跨仓收割型交付的落点证据）────────────────────────────────────
 *
 * @since task_1798116805342_53（mission_1798093192502_34）
 *
 * 背景（实证两案）：跨仓收割型交付的实物落进了**外部仓**（stratix-sprites），
 *   交付分支含凭据副本依法**不并回**本仓 master ⇒ 交付血统门的探针恒判「不在 master 血统上」
 *   ⇒ 编组任务永远关不了单（真机：stratix_mission_complete 仍 illegal_transition）。
 *   既有豁免道只有「纯报告交付」（见 gateway 侧 mission-exempt-settle.ts）——
 *   跨仓外部归宿**没有出口**（本仓 src 内零处引用废弃台账）。
 *
 * 口径（为什么不是一个新门，而是血统门上的一个出口）：
 *   1. **不放宽既有门**：真未收割（没有外部归宿证据）的交付照样判越线、照样拒关；
 *   2. **双证才给出口**：外部归宿证据 = ① 编组任务上的「外部归宿」检查点（点名任务 + 外部仓 + 外部提交）
 *      ＋ ② gateway 废弃台账里这条交付已被宣告废弃（「明知作废」而非「不明不白丢了」）；
 *   3. **证据进留痕**：外部归宿落点（外部仓 + 外部 commit）写进关单检查点 ⇒ 事后可审计。
 *
 * 分层（core 零 IO 铁律不变）：本文件只定义**类型 + 登记处 + 纯装配**——
 *   台账与检查点的 IO 全在注入方（服务侧读 gateway 的废弃台账、world 态里的检查点）。
 */

import type { MissionView } from '../types';

/** 子任务收尾相位的词表 —— 与 `@stratix-rts/task-engine` 的 TERMINAL_PHASES（done / cancelled）同源。 */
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
  /**
   * 全量读回（**可选**，@since task_1798562255951_13）：列式读面要的不只是「问一条」。
   *
   * why 是可选而不是必填：既有注入方（聚合关单门）只需要问一条；把全量读回做成必填会
   *   把所有实现方（含单测里的窄桩）都逼成必须实现它 —— 那是**改既有契约**，不该由本单做。
   *   缺省（没给）⇒ 列式读面走**同一份文件**的只读读口兜底（mission-settlement-ledger-node 的
   *   Node 实现，格式与行逐字相同），**不静默返回空集**。
   */
  readonly readAll?: () => readonly MissionSettlementRecord[];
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

/* ── 外部归宿：类型 / 登记处 / 安全取值 / 纯装配 ─────────────────────────── */

/**
 * 一次**跨仓收割**的落点证据（@since task_1798116805342_53）——
 *   「这条交付不在本仓 master 血统上，但它落在外部仓的哪个提交上」。
 *
 * why 这份证据必须**带 commit**：只有仓名没有提交 = 「听说收割过」，不可审计；
 *   带提交（外部仓上可复算的锚点）才够格放行血统门。
 */
export interface MissionExternalHomeEvidence {
  /** 交付这条的角色任务 id（关单留痕要逐条点名）。 */
  readonly taskId: string;
  /** 外部归宿仓（例：stratix-sprites）。 */
  readonly externalRepo: string;
  /** 外部仓上的落地提交（外部仓里可复算的锚点）。 */
  readonly externalCommit: string;
  /** 证据来源（废弃台账 / 外部归宿检查点 / 两者双证）。 */
  readonly via: 'discard' | 'checkpoint' | 'discard+checkpoint';
}

/**
 * 外部归宿**读口**：问「这条角色任务的交付有没有外部归宿落点」。
 *
 * 返回 null = 没有外部归宿（血统门照旧判越线）——**不是**「判不了」。
 *
 * why 同步：血统门是关单那一刻的同步命令（core 相位机 + 守门端口都是同步语义），
 *   读口必须同步（一次小文件读，毫秒级）。
 */
export type MissionExternalHomeReader = (taskId: string) => MissionExternalHomeEvidence | null;

let registeredExternalHomeReader: MissionExternalHomeReader | null = null;

/**
 * 登记默认外部归宿读口（服务侧装配；传 null = 撤下）。
 *
 * why 模块级而不是构造参数：与 lineage.ts 的守门登记处同一款理由 ——
 *   mission manager 在两个组合根里构造，而证据（废弃台账 + world 态检查点）住在**服务侧**，
 *   两者不在同一条构造链上；登记处是**单一真相**（缺省才问登记处，没登记 ⇒ 血统门行为与此前逐字一致）。
 */
export function setMissionExternalHomeReader(reader: MissionExternalHomeReader | null): void {
  registeredExternalHomeReader = reader;
}

/** 取默认外部归宿读口（没登记 = null = 没有外部归宿出口，行为与此前逐字一致）。 */
export function getMissionExternalHomeReader(): MissionExternalHomeReader | null {
  return registeredExternalHomeReader;
}

/**
 * 外部归宿读口的**安全取值**（血统门用）：读口抛错按「没有外部归宿」处理（fail closed）。
 *
 * why 这里 fail closed 与血统门整体「判不了就不误杀」的纪律**不冲突**：
 *   血统门 fail open 说的是「探针判不出是否在 master 血统上 ⇒ 跳过不误杀」；
 *   本读口判的是「**有没有外部归宿出口**」—— 判不出就不给出口（不给 = 维持既有判越线），
 *   绝不因为读口炸了就凭空放行一次越线交付。
 */
export function readExternalHomeSafe(
  reader: MissionExternalHomeReader,
  taskId: string
): MissionExternalHomeEvidence | null {
  try {
    const evidence = reader(taskId);
    if (!evidence) return null;
    if (evidence.taskId.trim() !== taskId.trim()) return null; // 读口串了任务号 ⇒ 不认
    if (evidence.externalRepo.trim().length === 0) return null; // 没有仓名 ⇒ 不是落点
    if (!isCommitLike(evidence.externalCommit)) return null; // 没有可复算的提交 ⇒ 不是落点
    return evidence;
  } catch {
    return null;
  }
}

/** 提交形状（7..40 位十六进制）—— 外部仓上的锚点必须是可复算的提交号。 */
export function isCommitLike(raw: string): boolean {
  const value = raw.trim();
  return /^[0-9a-f]{7,40}$/i.test(value);
}

/**
 * 外部归宿检查点的**行首标记**（写侧与读侧共用一份）。
 *
 * why 单独一个常量：检查点的形状只有 `{ at, note }`（core 契约不扩字段）⇒ 只能靠**行首标记**认
 *   「哪一条检查点记的是外部归宿」；写侧（父会话）与读侧（血统门）共用这一份 ⇒ 改了文案不会
 *   把读侧认成别的检查点（与 lineage.ts 的血统检查点标记表同款纪律）。
 */
export const MISSION_EXTERNAL_HOME_CHECKPOINT_PREFIX = '外部归宿：';

/**
 * 外部归宿检查点的**严格格式**（@since task_1798116805342_53）：
 *   `外部归宿：task=<任务号> repo=<外部仓> commit=<外部仓提交>`
 *
 * why 严格格式（不做自由文本猜测）：外部仓名与提交号是要进审计的锚点 ——
 *   猜错一次就等于把别的提交记成落点（审计失真）。宁可认不出（= 不给出口，维持越线判）也不猜。
 */
const EXTERNAL_HOME_NOTE_PATTERN =
  /^外部归宿：\s*task=([^\s]+)\s+repo=([^\s]+)\s+commit=([0-9a-f]{7,40})\s*$/i;

/** 一条外部归宿检查点解析出来的落点（taskId + 外部仓 + 外部提交）。 */
export interface MissionExternalHomeCheckpoint {
  readonly taskId: string;
  readonly externalRepo: string;
  readonly externalCommit: string;
}

/**
 * 解析一条外部归宿检查点（不是这个格式 ⇒ null）。
 *
 * @param note 检查点原文（行首必须是 {@link MISSION_EXTERNAL_HOME_CHECKPOINT_PREFIX}）。
 */
export function parseMissionExternalHomeCheckpoint(note: string): MissionExternalHomeCheckpoint | null {
  const value = (note ?? '').trim();
  if (!value.startsWith(MISSION_EXTERNAL_HOME_CHECKPOINT_PREFIX)) return null;
  const matched = EXTERNAL_HOME_NOTE_PATTERN.exec(value);
  if (!matched) return null;
  const [, taskId, externalRepo, externalCommit] = matched;
  if (!taskId || !externalRepo || !externalCommit) return null;
  if (!isCommitLike(externalCommit)) return null;
  return { taskId, externalRepo, externalCommit };
}

/**
 * **纯装配**：把两个 IO 口拼成外部归宿读口（core 零 IO：IO 全在注入方）。
 *
 * @param deps.readDiscardedTaskIds 读 gateway 废弃台账里「已宣告废弃」的任务号集合
 *   （缺项 = 没有废弃过 ⇒ 不给出口）。
 * @param deps.listMissions 读 world 态里的编组任务（外部归宿检查点挂在上面）。
 */
export function createMissionExternalHomeReader(deps: {
  readonly readDiscardedTaskIds: () => ReadonlySet<string>;
  readonly listMissions: () => readonly MissionView[];
}): MissionExternalHomeReader {
  return (taskId: string): MissionExternalHomeEvidence | null => {
    const wanted = taskId.trim();
    if (wanted.length === 0) return null;
    // ① 外部归宿检查点：编组任务的检查点里点名这条任务的落点。
    let repo = '';
    let commit = '';
    for (const mission of deps.listMissions() ?? []) {
      for (const checkpoint of mission.checkpoints ?? []) {
        const parsed = parseMissionExternalHomeCheckpoint(checkpoint.note);
        if (!parsed || parsed.taskId !== wanted) continue;
        repo = parsed.externalRepo;
        commit = parsed.externalCommit;
        break;
      }
      if (repo.length > 0) break;
    }
    if (repo.length === 0) return null;
    // ② 废弃台账双证：这条交付必须已被宣告废弃（明知作废，而非不明不白丢了）。
    let discarded: ReadonlySet<string>;
    try {
      discarded = deps.readDiscardedTaskIds();
    } catch {
      return null;
    }
    if (!discarded || !discarded.has(wanted)) return null;
    return {
      taskId: wanted,
      externalRepo: repo,
      externalCommit: commit,
      via: 'discard+checkpoint',
    };
  };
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
