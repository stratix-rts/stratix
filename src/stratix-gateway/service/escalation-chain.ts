/**
 * 文件职责：**三级升级链分级投递服务**（task_1797343942365_15 · R3 返修）——
 *   把三级处理链（任务指令口径；OWNER-REVIEW §二十一-3 在库内无原文，R2 报告 §5 同款备注）
 *   显式成**数据驱动的归级规则表**（ESCALATION_CLASSIFICATION_RULES），每级一个投递口，
 *   每级每次投递落台账（谁 / 何时 / 哪级 / 投到哪 / 结果），读口可查：
 *   - **一级·规则自愈**：流程内可规则自愈（既有纪律：熔断换道、显式 --base-ref 重立），
 *     归级无需人 / 副驾介入；投递 = **自愈动作记录**（投递台账本身即记录面，无外部通道）；
 *   - **二级·需判断升级副驾**：走 question 通道 + 飞书私聊；投递 = 副驾事件档案追加一份
 *     `task_question` 事件包（五路「叫副驾」出口的收敛口；飞书私聊扇出是档案口的既有下游
 *     语义，由仓外 autopilot 侧消费）。既有警觉单机制归本级，不废除、不改语义（本服务
 *     不碰任务相位，警觉单照旧走它自己的路）；
 *   - **三级·产品级严重直报人类**：飞书私聊，附最小事实与可选项；投递 = 写既有**人类通道
 *     落点**（`<dataDir>/escalations/human/<ts>-<event>.jsonl`，与 escalate_report 的
 *     level=human 落点同目录同形状 —— 「待领文件」面不变）。
 * 输入：投递输入（event / by / task_id / context / options / self_heal）+ 宿主依赖
 *   （dataDir、副驾事件档案口）。输出：投递回执（status / level / 归级依据 / 通道 / 落点）
 *   + 投递台账 `<dataDir>/escalation-chain-deliveries.jsonl`（append-only、≤500 行滚动）
 *   与读口 listDeliveries（最新在前、坏行如实计数）。
 * 禁止事项：
 *   1. **不造第二份任务状态** —— 本服务不碰任务相位 / WorldState / SQLite；台账只记
 *      「投递动作」，不是任务信封的第二真相；
 *   2. **不自开 SMTP / HTTP** —— 飞书投递只复用既有通道面（副驾事件档案口 / 人类通道
 *      落点），与 stratix_chat_send 的委托纪律同款：端口缺席 ⇒ 如实报 channel_unavailable，
 *      绝不假装投出去（failed_is_truth）；
 *   3. **不写 escalations.jsonl** —— 那本台账归 escalate_report 工具（整档重写纪律），
 *      第二个写方会造 last-writer-wins 竞态；本服务的投递记录只进自己的台账。三级落点
 *      文件与 R2 同目录同形状，但一事一档、append-only，与该台账零耦合；
 *   4. **归级规则不散落 if** —— 归级只查规则表 + 一个显式缺省档（未登记事件缺省升二级：
 *      不猜自愈、不打扰人；新事件先登记再上线）；
 *   5. **失败不清洗** —— 投递失败 / 通道缺席如实落台账（outcome=failed / channel_unavailable
 *      + 死因），不重试、不静默吞、不假回执。
 *
 * @since task_1797343942365_15
 */

import { promises as fs } from 'fs';
import path from 'path';

import {
  buildEventPacket,
  COPILOT_EVENTS_FILE,
  type CopilotEventPacket,
} from '../../core/needs-you/event-packet';

/* ------------------------------------------------------------------ *
 * 常量与通道名
 * ------------------------------------------------------------------ */

/** 投递台账文件名（`<dataDir>/` 下；append-only，滚动保尾）。 */
export const ESCALATION_CHAIN_DELIVERIES_FILE_NAME = 'escalation-chain-deliveries.jsonl';
/** 投递台账缺省滚动上限行数（与编排审计的 ORCHESTRATION_AUDIT_MAX_LINES 同口径）。 */
export const ESCALATION_CHAIN_LEDGER_MAX_LINES = 500;
/** context 的码点上限（与 escalate_report 的 MAX_ESCALATION_CONTEXT_CODE_POINTS 同口径）。 */
export const MAX_ESCALATION_CHAIN_CONTEXT_CODE_POINTS = 500;
/** event 短标识的码点上限（与 escalate_report 的 schema maxLength 同口径）。 */
export const MAX_ESCALATION_CHAIN_EVENT_CODE_POINTS = 120;
/** 人类通道落点目录（相对 dataDir；与 escalate_report level=human 的落点同一面）。 */
export const HUMAN_CHANNEL_DIR = path.join('escalations', 'human');

/** 一级通道名：只记录 —— 投递台账本身即记录面（无外部通道）。 */
export const ESCALATION_CHANNEL_SELF_HEAL_LEDGER = 'self_heal_ledger';
/** 二级通道名：副驾事件档案（飞书私聊扇出是档案口的既有下游语义）。 */
export const ESCALATION_CHANNEL_COPILOT_ARCHIVE = 'copilot_events_archive';
/** 三级通道名：人类通道落点文件（飞书私聊由 autopilot 侧从落点消费）。 */
export const ESCALATION_CHANNEL_HUMAN_LANDING = 'human_channel_landing';

/* ------------------------------------------------------------------ *
 * 归级规则表（数据驱动 —— 归级只查这张表，不散落 if）
 * ------------------------------------------------------------------ */

/** 升级链的三级：1 = 规则自愈；2 = 升级副驾；3 = 直报人类。 */
export type EscalationLevel = 1 | 2 | 3;

/** 归级规则的一行：命中事件 → 级 + 归级依据（人话，逐字落台账）。 */
export interface EscalationClassRule {
  readonly id: string;
  readonly level: EscalationLevel;
  /** 命中本规则的事件短标识（归一化后精确匹配：trim + 小写；不做模糊匹配）。 */
  readonly events: readonly string[];
  /** 归级依据：为什么是这一级（验收四样例的依据都在这一栏）。 */
  readonly rationale: string;
}

/**
 * 三级归级规则表（验收四样例的归级依据逐条在列）：
 *   - ABI 失配 ⇒ 一级：流程内可规则自愈（显式 --base-ref 重立 / 熔断换道），无需人 / 副驾介入；
 *   - 白名单漏项 ⇒ 二级：补不补是策略判断，规则不该自己猜 —— 升级副驾；
 *   - 发版失败 ⇒ 二级：重试还是人工介入要判断（现场保留、不自动回滚）—— 升级副驾；
 *   - 数据丢失 ⇒ 三级：产品级严重，规则自愈不了、副驾裁决不了恢复 —— 直报人类。
 * 另登记 self_heal_failed ⇒ 二级：自愈动作失败 = 规则路径用尽，接下来怎么办要判断。
 */
export const ESCALATION_CLASSIFICATION_RULES: readonly EscalationClassRule[] = Object.freeze([
  Object.freeze({
    id: 'abi-mismatch',
    level: 1,
    events: ['abi_mismatch'],
    rationale: 'ABI 失配属流程内可规则自愈（显式 --base-ref 重立工作区 / 熔断换道重试），归级无需人 / 副驾介入',
  }),
  Object.freeze({
    id: 'whitelist-gap',
    level: 2,
    events: ['whitelist_missing', 'allowlist_gap'],
    rationale: '白名单漏项需判断：补项还是拒绝是策略决定，规则不该自己猜 —— 升级副驾（question 通道 + 飞书私聊）',
  }),
  Object.freeze({
    id: 'release-failure',
    level: 2,
    events: ['release_failed', 'release_verify_mismatch'],
    rationale: '发版失败需判断重试还是人工介入（现场保留、不自动回滚）—— 升级副驾（question 通道 + 飞书私聊）',
  }),
  Object.freeze({
    id: 'data-loss',
    level: 3,
    events: ['data_loss', 'ledger_unrecoverable'],
    rationale: '数据丢失属产品级严重事件：规则自愈不了、副驾裁决不了恢复 —— 直报人类（飞书私聊，附最小事实与可选项）',
  }),
  Object.freeze({
    id: 'self-heal-failed',
    level: 2,
    events: ['self_heal_failed'],
    rationale: '自愈动作失败 = 规则路径用尽，接下来怎么办需要判断 —— 升级副驾（question 通道 + 飞书私聊）',
  }),
  // 会话结束残留（task_1797909300380_12）：会话关了、名下还在跑的任务要 IM 可见可停 ——
  //   看见了才停得掉、收尾结果要能回到人眼前，都是「需要判断/需要知情」的二级面。
  Object.freeze({
    id: 'lost-session-residue',
    level: 2,
    events: ['lost_session_residue'],
    rationale: '会话已结束但其名下任务仍在跑：停不停、怎么停需要知情与判断 —— 升级副驾（question 通道 + 飞书私聊）',
  }),
  Object.freeze({
    id: 'lost-session-stop-receipt',
    level: 2,
    events: ['lost_session_stop_receipt'],
    rationale: '残留任务的停止回执（成功或如实失败）要让发起方与副驾可查 —— 升级副驾（question 通道 + 飞书私聊）',
  }),
]);

/** 显式缺省归级：规则表未登记的事件缺省升二级（不猜自愈、不打扰人）。 */
export const DEFAULT_ESCALATION_CLASSIFICATION: Readonly<EscalationClassification> = Object.freeze({
  level: 2,
  ruleId: 'default-escalate-copilot',
  rationale: '事件未登记在归级规则表 —— 缺省升级副驾判断（不猜自愈、不打扰人；人工确认后把事件登记进 ESCALATION_CLASSIFICATION_RULES）',
});

/** 一次归级的结果：级 + 命中的规则号 + 归级依据。 */
export interface EscalationClassification {
  readonly level: EscalationLevel;
  readonly ruleId: string;
  readonly rationale: string;
}

/** 事件短标识归一化：trim + 小写（机器可读标识不区分大小写；匹配仍精确，不模糊）。 */
function normalizeEventCode(event: string): string {
  return event.trim().toLowerCase();
}

/** 归级 = 查表（纯函数、零 IO）：规则表精确命中；未命中 ⇒ 显式缺省档。 */
export function classifyEscalationEvent(event: string): EscalationClassification {
  const normalized = normalizeEventCode(event);
  for (const rule of ESCALATION_CLASSIFICATION_RULES) {
    if (rule.events.includes(normalized)) {
      return { level: rule.level, ruleId: rule.id, rationale: rule.rationale };
    }
  }
  return {
    level: DEFAULT_ESCALATION_CLASSIFICATION.level,
    ruleId: DEFAULT_ESCALATION_CLASSIFICATION.ruleId,
    rationale: DEFAULT_ESCALATION_CLASSIFICATION.rationale,
  };
}

/* ------------------------------------------------------------------ *
 * 投递输入 / 回执 / 台账行
 * ------------------------------------------------------------------ */

/** 一级投递的自愈动作记录（既有纪律的动作面：熔断换道、显式 --base-ref 重立等）。 */
export interface EscalationSelfHealRecord {
  /** 动作短标识（机器可读，如 base_ref_reanchor / breaker_lane_switch）。 */
  readonly action: string;
  /** 动作结局；缺省 = 未声明（台账如实不编造）。 */
  readonly outcome?: 'applied' | 'failed' | 'not_applicable';
  /** 一句话动作细节（可选）。 */
  readonly detail?: string;
}

/** 一次投递的输入。 */
export interface EscalationDeliveryInput {
  /** 机器可读的事件短标识（≤120 码点；归级查表用）。 */
  readonly event: string;
  /** 谁（driver 身份；台账留痕，不构成信任 —— 与编排审计同一口径）。 */
  readonly by: string;
  /** 归属任务号（可选；二级事件包带上它，副驾能顺着找现场）。 */
  readonly taskId?: string | null;
  /** 面向人的一句话死因 / 最小事实（≤500 码点；逐字落台账与投递面）。 */
  readonly context?: string | null;
  /** 可选项（三级的「附可选项」面；缺省 = 不带键，不编造选项）。 */
  readonly options?: readonly string[] | null;
  /** 一级投递的自愈动作记录（可选；二级 / 三级给了也如实落台账，不拦）。 */
  readonly selfHeal?: EscalationSelfHealRecord | null;
}

/** 投递结局：投出去了 / 只记录 / 通道不可用 / 失败（failed_is_truth，四态如实）。 */
export type EscalationDeliveryOutcome = 'delivered' | 'recorded' | 'channel_unavailable' | 'failed';

/** 投递回执（给调用方 / HTTP 面的结构化结果）。 */
export interface EscalationDeliveryReceipt {
  readonly status: EscalationDeliveryOutcome;
  readonly level: EscalationLevel;
  readonly ruleId: string;
  readonly rationale: string;
  readonly event: string;
  readonly taskId: string | null;
  /** 本次实际写入的通道名（一级 = 台账记录面；未投出去 = 空表）。 */
  readonly channels: readonly string[];
  /** 投递落点（台账文件名 / 档案文件名 / 落点文件相对路径）；没投出去 = null。 */
  readonly deliveredTo: string | null;
  /** 一句话死因（channel_unavailable / failed 时给）；成功 = null。 */
  readonly detail: string | null;
  readonly at: number;
  /** 投递台账文件名（读口 listDeliveries / GET 路由读的是同一份）。 */
  readonly ledgerFile: string;
}

/**
 * 投递台账的一行（jsonl 线形状 —— 键名即线格式，snake_case 与既有台账一致；
 * 可选键缺省不出现，仓库惯例）。谁 / 何时 / 哪级 / 投到哪 / 结果，五项俱全。
 */
export interface EscalationDeliveryLedgerLine {
  readonly kind: 'escalation_delivery';
  readonly at: number;
  readonly by: string;
  readonly level: EscalationLevel;
  readonly rule_id: string;
  readonly rationale: string;
  readonly event: string;
  readonly task_id: string | null;
  readonly channels: readonly string[];
  readonly delivered_to: string | null;
  readonly outcome: EscalationDeliveryOutcome;
  readonly context?: string;
  readonly options?: readonly string[];
  readonly self_heal?: {
    readonly action: string;
    readonly outcome?: 'applied' | 'failed' | 'not_applicable';
    readonly detail?: string;
  };
  readonly detail?: string;
}

/* ------------------------------------------------------------------ *
 * 小工具
 * ------------------------------------------------------------------ */

/** 码点计数（与 mcp/args 的 countCodePoints 同口径；service 层不跨层 import mcp，本地一份）。 */
function countCodePoints(text: string): number {
  return Array.from(text).length;
}

/** 任务号归一：trim 后非空才算有；空白 / 缺省 = null（不拿空串冒充有任务）。 */
function taskIdOf(input: Pick<EscalationDeliveryInput, 'taskId'>): string | null {
  return typeof input.taskId === 'string' && input.taskId.trim() !== '' ? input.taskId.trim() : null;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 台账行的统一追加口（R2 appendAuditLine 同款纪律）：append-only、滚动保尾 ——
 * 没滚动 = 纯 appendFile 常态路径 O(1)；滚动 = 整档重写保尾（本服务是台账唯一写方，
 * 且投递经进程内串行化链，整档重写无并发踩尾）。
 */
async function appendLedgerLine(
  dataDir: string,
  fileName: string,
  maxLines: number,
  line: EscalationDeliveryLedgerLine,
): Promise<void> {
  const target = path.join(dataDir, fileName);
  let existing = '';
  try {
    existing = await fs.readFile(target, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const lines = existing.split('\n').filter((item) => item.trim().length > 0);
  const next = [...lines, JSON.stringify(line)];
  const kept = next.length > maxLines ? next.slice(next.length - maxLines) : next;
  if (kept.length === lines.length + 1) {
    await fs.appendFile(target, `${JSON.stringify(line)}\n`, { encoding: 'utf8', flag: 'a' });
    return;
  }
  await fs.writeFile(target, `${kept.join('\n')}\n`, { encoding: 'utf8' });
}

/* ------------------------------------------------------------------ *
 * 服务
 * ------------------------------------------------------------------ */

export interface EscalationChainServiceDeps {
  /** 落盘目录（台账 / 人类通道落点都落这里；与编排审计同一个 dataDir）。 */
  readonly dataDir: string;
  /**
   * 副驾事件档案口（与 McpHost.copilotEvents 同形；生产 = createCopilotEventsArchive
   * 的同一个实例 —— 不另起档案）。缺省 / null = 二级通道不可用（如实报，不假装投出去）。
   */
  readonly copilotEvents?: { readonly append: (packet: CopilotEventPacket) => Promise<void> } | null;
  /** 时钟注入口；缺省 Date.now()。 */
  readonly now?: () => number;
  /** 台账滚动上限行数（缺省 500；测试注入口）。 */
  readonly maxLedgerLines?: number;
  /** 日志口（台账记不上等如实喊一声的地方）；缺省丢弃。 */
  readonly logger?: (line: string) => void;
}

/** 台账读口的一页结果（最新在前；坏行如实计数，不拿空账本冒充干净）。 */
export interface EscalationDeliveryListPage {
  readonly deliveries: readonly EscalationDeliveryLedgerLine[];
  /** 坏行计数（认不了的行跳过并如实带回）。 */
  readonly skipped: number;
  readonly limit: number;
  /** 台账文件绝对路径（读口自证）。 */
  readonly file: string;
}

export interface EscalationChainService {
  /** 归级（纯查表；不经投递口也能单独问「这事归哪级」）。 */
  classify(event: string): EscalationClassification;
  /** 分级投递：归级 → 按级投递 → 落台账 → 回执（进程内串行化，一次一个投递在跑）。 */
  deliver(input: EscalationDeliveryInput): Promise<EscalationDeliveryReceipt>;
  /** 台账读口：最近至多 limit 条（最新在前）；缺文件 = 空页。 */
  listDeliveries(options?: { readonly limit?: number }): Promise<EscalationDeliveryListPage>;
}

const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 500;

/**
 * 建分级投递服务。投递经进程内 promise 链串行化（与 R2 的 serializedEscalate 同款）——
 * 同一时刻只有一个投递在跑，台账整档重写不踩别人的尾。
 */
export function createEscalationChainService(deps: EscalationChainServiceDeps): EscalationChainService {
  const now = deps.now ?? (() => Date.now());
  const logger = deps.logger ?? (() => undefined);
  const maxLedgerLines = deps.maxLedgerLines ?? ESCALATION_CHAIN_LEDGER_MAX_LINES;
  const ledgerFile = ESCALATION_CHAIN_DELIVERIES_FILE_NAME;

  const classify = (event: string): EscalationClassification => classifyEscalationEvent(event);

  /** 一级：自愈动作记录（无外部通道 —— 台账即记录面）。 */
  const deliverSelfHeal = (
    input: EscalationDeliveryInput,
  ): Pick<EscalationDeliveryReceipt, 'status' | 'channels' | 'deliveredTo' | 'detail'> => ({
    status: 'recorded',
    channels: [ESCALATION_CHANNEL_SELF_HEAL_LEDGER],
    deliveredTo: ledgerFile,
    detail: input.selfHeal
      ? `自愈动作已记录：${input.selfHeal.action}${input.selfHeal.outcome ? `（${input.selfHeal.outcome}）` : ''}`
      : '只记录（未附自愈动作明细；归级无需人 / 副驾介入）',
  });

  /** 二级：question 通道 + 飞书私聊（副驾事件档案追加 task_question 包；扇出是档案口下游既有语义）。 */
  const deliverToCopilot = async (
    input: EscalationDeliveryInput,
    classification: EscalationClassification,
    at: number,
  ): Promise<Pick<EscalationDeliveryReceipt, 'status' | 'channels' | 'deliveredTo' | 'detail'>> => {
    const port = deps.copilotEvents;
    if (!port) {
      // 端口缺席是确定性缺口 —— 如实报 channel_unavailable，绝不假装投出去（stratix_chat_send 同款纪律）。
      return {
        status: 'channel_unavailable',
        channels: [],
        deliveredTo: null,
        detail: '副驾事件档案口未接 —— 二级投递不可用（如实报，不假装投出去）',
      };
    }
    const reason = input.context ?? classification.rationale;
    const packetTaskId = taskIdOf(input);
    const packet = buildEventPacket(
      {
        kind: 'task_question',
        ...(packetTaskId !== null ? { taskId: packetTaskId } : {}),
        title: `升级判断（二级·需判断升级副驾）：${normalizeEventCode(input.event)}`,
        detail: reason,
        question: { text: reason },
      },
      at,
    );
    try {
      await port.append(packet);
      return {
        status: 'delivered',
        channels: [ESCALATION_CHANNEL_COPILOT_ARCHIVE],
        deliveredTo: COPILOT_EVENTS_FILE,
        detail: null,
      };
    } catch (error) {
      return {
        status: 'failed',
        channels: [],
        deliveredTo: null,
        detail: `副驾事件档案追加失败：${describeError(error)}`,
      };
    }
  };

  /** 三级：直报人类（既有落点面：escalations/human/<ts>-<event>.jsonl，与 R2 落点同目录同形状 + 可选 options 键）。 */
  const deliverToHuman = async (
    input: EscalationDeliveryInput,
    at: number,
  ): Promise<Pick<EscalationDeliveryReceipt, 'status' | 'channels' | 'deliveredTo' | 'detail'>> => {
    const relative = path.join(HUMAN_CHANNEL_DIR, `${at}-${normalizeEventCode(input.event)}.jsonl`);
    const target = path.join(deps.dataDir, relative);
    // 落点行 = escalate_report 台账行的同形状（kind/at/level/event/task_id/context/by/delivered_to）
    //   + 可选 options 键（三级的「附可选项」面；缺省不出现键）。读方按同一份形状解析。
    const landingLine: Record<string, unknown> = {
      kind: 'escalation',
      at,
      level: 'human',
      event: normalizeEventCode(input.event),
      task_id: taskIdOf(input),
      context: input.context ?? null,
      by: input.by,
      delivered_to: relative,
    };
    if (input.options && input.options.length > 0) {
      landingLine.options = [...input.options];
    }
    try {
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.appendFile(target, `${JSON.stringify(landingLine)}\n`, { encoding: 'utf8', flag: 'a' });
      return {
        status: 'delivered',
        channels: [ESCALATION_CHANNEL_HUMAN_LANDING],
        deliveredTo: relative,
        detail: null,
      };
    } catch (error) {
      // 落点写不进去 = 直报人类没成 —— 现场如实报（failed_is_truth），不重试不清洗。
      return {
        status: 'failed',
        channels: [],
        deliveredTo: null,
        detail: `人类通道落点写入失败：${describeError(error)}`,
      };
    }
  };

  const deliverRaw = async (input: EscalationDeliveryInput): Promise<EscalationDeliveryReceipt> => {
    // ── 入口校验（端口边缘一次校验完；超长 / 空值如实拒，不截断混过去）──
    const event = typeof input.event === 'string' ? input.event.trim() : '';
    if (event.length === 0) {
      throw new Error('escalation-chain: event 不能为空');
    }
    if (countCodePoints(event) > MAX_ESCALATION_CHAIN_EVENT_CODE_POINTS) {
      throw new Error(`escalation-chain: event 超过 ${MAX_ESCALATION_CHAIN_EVENT_CODE_POINTS} 码点上限`);
    }
    const by = typeof input.by === 'string' ? input.by.trim() : '';
    if (by.length === 0) {
      throw new Error('escalation-chain: by 不能为空（台账要留「谁」）');
    }
    if (input.context !== undefined && input.context !== null
      && countCodePoints(input.context) > MAX_ESCALATION_CHAIN_CONTEXT_CODE_POINTS) {
      throw new Error(`escalation-chain: context 超过 ${MAX_ESCALATION_CHAIN_CONTEXT_CODE_POINTS} 码点上限`);
    }
    // 任务号归一：空白 = 没有（台账与事件包都不带键，不拿空串冒充有）。
    const taskId = taskIdOf(input);
    // 自愈动作记录给了就验形：action 非空（记不了「谁干了什么」的记录不如不记）。
    if (input.selfHeal !== undefined && input.selfHeal !== null
      && (typeof input.selfHeal.action !== 'string' || input.selfHeal.action.trim() === '')) {
      throw new Error('escalation-chain: selfHeal.action 不能为空');
    }

    const classification = classify(event);
    const at = now();
    const delivered = classification.level === 1
      ? deliverSelfHeal(input)
      : classification.level === 2
        ? await deliverToCopilot(input, classification, at)
        : await deliverToHuman(input, at);

    // ── 台账（每级每次投递都落：谁 / 何时 / 哪级 / 投到哪 / 结果）──
    const line: EscalationDeliveryLedgerLine = {
      kind: 'escalation_delivery',
      at,
      by,
      level: classification.level,
      rule_id: classification.ruleId,
      rationale: classification.rationale,
      event: normalizeEventCode(event),
      task_id: taskId,
      channels: [...delivered.channels],
      delivered_to: delivered.deliveredTo,
      outcome: delivered.status,
      ...(input.context !== undefined && input.context !== null ? { context: input.context } : {}),
      ...(input.options && input.options.length > 0 ? { options: [...input.options] } : {}),
      ...(input.selfHeal
        ? {
            self_heal: {
              action: input.selfHeal.action,
              ...(input.selfHeal.outcome !== undefined ? { outcome: input.selfHeal.outcome } : {}),
              ...(input.selfHeal.detail !== undefined && input.selfHeal.detail !== null
                ? { detail: input.selfHeal.detail }
                : {}),
            },
          }
        : {}),
      ...(delivered.detail !== null ? { detail: delivered.detail } : {}),
    };
    try {
      await appendLedgerLine(deps.dataDir, ledgerFile, maxLedgerLines, line);
    } catch (error) {
      // 台账记不上：投递动作本身的结局如实保留在回执里，但「没落账就不算数」——
      // status 如实降为 failed，死因写清投递面结局（与编排审计的「补记不拦」不同侧：
      // 本台账是投递的唯一记录面，记不上 = 这次投递不可查 = 不算投出去）。
      logger(`[escalation-chain] 投递台账记不上（${describeError(error)}）—— 本次投递不作数（投递面结局：${delivered.status}）`);
      return {
        ...delivered,
        status: 'failed',
        channels: [],
        deliveredTo: null,
        detail: `投递台账记不上：${describeError(error)}（投递面结局：${delivered.status}${delivered.detail ? `，${delivered.detail}` : ''}）`,
        level: classification.level,
        ruleId: classification.ruleId,
        rationale: classification.rationale,
        event: normalizeEventCode(event),
        taskId,
        at,
        ledgerFile,
      };
    }
    return {
      status: delivered.status,
      level: classification.level,
      ruleId: classification.ruleId,
      rationale: classification.rationale,
      event: normalizeEventCode(event),
      taskId,
      channels: delivered.channels,
      deliveredTo: delivered.deliveredTo,
      detail: delivered.detail,
      at,
      ledgerFile,
    };
  };

  // 进程内串行化链（与 R2 的 serializer 同款）：同一时刻只有一个投递在跑。
  let chain: Promise<unknown> = Promise.resolve();
  const deliver = (input: EscalationDeliveryInput): Promise<EscalationDeliveryReceipt> => {
    const run = chain.then(() => deliverRaw(input));
    chain = run.then(() => undefined, () => undefined);
    return run;
  };

  const listDeliveries = async (
    options?: { readonly limit?: number },
  ): Promise<EscalationDeliveryListPage> => {
    const requested = options?.limit;
    const limit = typeof requested === 'number' && Number.isFinite(requested) && requested > 0
      ? Math.min(Math.floor(requested), MAX_LIST_LIMIT)
      : DEFAULT_LIST_LIMIT;
    const file = path.join(deps.dataDir, ledgerFile);
    let raw = '';
    try {
      raw = await fs.readFile(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return { deliveries: [], skipped: 0, limit, file };
    }
    const deliveries: EscalationDeliveryLedgerLine[] = [];
    let skipped = 0;
    for (const line of raw.split('\n')) {
      if (line.trim().length === 0) continue;
      try {
        const parsed: unknown = JSON.parse(line);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          skipped += 1;
          continue;
        }
        deliveries.push(parsed as EscalationDeliveryLedgerLine);
      } catch {
        skipped += 1;
      }
    }
    // 台账按时间序追加 ⇒ 最新在尾部；读口最新在前（与 copilot-events 读口同口径）。
    return { deliveries: deliveries.reverse().slice(0, limit), skipped, limit, file };
  };

  return { classify, deliver, listDeliveries };
}