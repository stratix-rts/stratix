/**
 * 文件职责：副驾工具栏（@since task_222）的**纯函数模型 + 窄端口** —— 主画布底部工具栏并入副驾入口后，
 *   「谁是副驾 / 这句话交给谁 / 占位文案 / 徽标文案 / 回执投影 / 行 2 摘要」全部在这里现算。
 *   面板（command-panel.ts）只负责把这些文字贴到 DOM 上，自己不写一句文案、不判一次状态。
 *
 * why 独立成文件：这些判定全是「口径」（离线压过外部驱动、降级时收件人叫直派、回执怎么投影），
 *   口径必须能在 node 环境直接单测 —— 塞进面板里就只能靠挂 Shadow DOM 间接验。
 *
 * 输入：WorldState 里的几个字段（activeInstanceId / detectedAgents）+ 端口读数（driver 清单 /
 *   副驾 CLI 种类 / 网关三级态）+ 副驾结果（AtlasCopilotSubmitResult）。
 * 输出：driver 四态、四态文案、回执模型、摘要文字。
 * 禁止事项：
 *   1. DOM / IO —— 本文件零 DOM、零 IO、零异步；
 *   2. 文案散落 —— 四态文案只在这一份（面板不许自己拼）；
 *   3. 认识 HTTP —— CopilotToolbarPort 是契约，实现由组合根用 atlasPort / gatewayLink / copilotAgents 拼。
 */

import type { AtlasCopilotSubmitResult } from '../../core/project/atlas-copilot';
import { DEFAULT_TASK_DRIVER, type ProjectDriverState } from '../../core/task/driver';

import { PHASE_LABELS } from './mission-confirm';

// ============================================================================
// driver 四态
// ============================================================================

/**
 * driver 的四种状态（优先级从高到低：disconnected > external > degraded > ready）。
 * · disconnected —— 网关离线：输入框禁用，不派活。
 * · external     —— 本副本由外部 agent 驱动（driver = 去掉 'external:' 前缀后的名字；裸标识原样）。
 * · degraded     —— 副驾未就绪（最近一次结果降级 / 副驾 CLI 未安装）；输入仍可用，服务端退回规则路由。
 * · ready        —— 内置副驾就绪；agent = 副驾 CLI 种类（kimi / claude-code …），未知为 null。
 */
export type CopilotDriverState =
  | { readonly kind: 'disconnected' }
  | { readonly kind: 'external'; readonly driver: string }
  | { readonly kind: 'degraded'; readonly reason: string }
  | { readonly kind: 'ready'; readonly agent: string | null };

export interface CopilotDriverInput {
  /** null = 没接探测（本地直连）⇒ 当在线。 */
  readonly gateway: 'online' | 'degraded' | 'offline' | null;
  /** null = 读不到。 */
  readonly drivers: readonly ProjectDriverState[] | null;
  /** 本副本 id；null = 在大厅（没有「本副本」）。 */
  readonly instanceId: string | null;
  /** 副驾 CLI 种类；null = 不知道。 */
  readonly copilotAgentKind: string | null;
  /** 副驾 CLI 装没装；null = 不知道。 */
  readonly copilotAgentInstalled: boolean | null;
  /** 最近一次结果里的 degradationReason。 */
  readonly degradedReason: string | null;
}

/** 外部 driver 的前缀（与 core/task/driver 的 DEFAULT_EXTERNAL_TASK_DRIVER 同一形态；只是展示时去掉）。 */
const EXTERNAL_DRIVER_PREFIX = 'external:';

/** 徽标 reason 上限（码点数）。 */
export const COPILOT_REASON_MAX_LENGTH = 12;
/** 降级了却没给原因时的缺省原因。 */
export const DEFAULT_DEGRADED_REASON = '规则路由';
/** 副驾 CLI 未安装时的降级原因（固定文案）。 */
export const COPILOT_CLI_MISSING_REASON = '副驾 CLI 未安装';

/**
 * 截断到 ≤ max 个码点；超长时保留前 max−1 个再加「…」
 * （与面板 deriveTaskTitle 同一写法：截出来的总长仍 ≤ max）。
 */
export function clampCopilotText(text: string, max: number): string {
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  return `${chars.slice(0, max - 1).join('')}…`;
}

/** 单行化（换行 / 连续空白压成一个空格）+ 截断 —— 徽标与摘要位都是单行省略，不许带换行。 */
function clampSingleLine(text: string, max: number): string {
  return clampCopilotText(text.replace(/\s+/g, ' ').trim(), max);
}

/** 首行（trim 后）。 */
function firstLine(text: string): string {
  return (text.split('\n')[0] ?? '').trim();
}

/**
 * 判定 driver 四态。优先级从高到低：
 *   ① 网关离线 ⇒ disconnected（什么都发不出去，压过一切）；
 *   ② **本副本**的 driver 不是内置副驾（≠ DEFAULT_TASK_DRIVER）⇒ external（别的副本的外部驱动不影响本副本）；
 *   ③ 最近一次结果降级，或副驾 CLI 确认未安装 ⇒ degraded；
 *   ④ 其余 ⇒ ready。
 * why 网关 degraded（HTTP 通、WS 断）不算离线：副驾提交走 HTTP，照常可用。
 * why CLI「未安装」只认 false：null = 不知道（没探测 / 探测超时），不知道不等于没装。
 * why 外部的判据是「不是内置」而不只看 'external:' 前缀：driver 是调用方的**稳定标识**
 *   （stratix_driver_claim 的口径：例如 xunji 或 openclaw:main），不带前缀的裸标识同样是外部 agent；
 *   服务端 stratix_driver_status 也是按 `driver !== 'ui-copilot'` 判 external。前缀只在展示时去掉。
 */
export function resolveCopilotDriverState(input: CopilotDriverInput): CopilotDriverState {
  if ((input.gateway ?? 'online') === 'offline') return { kind: 'disconnected' };

  if (input.instanceId !== null) {
    const own = (Array.isArray(input.drivers) ? input.drivers : []).find((state) => state.instanceId === input.instanceId);
    if (own && own.driver !== DEFAULT_TASK_DRIVER) {
      const stripped = own.driver.startsWith(EXTERNAL_DRIVER_PREFIX)
        ? own.driver.slice(EXTERNAL_DRIVER_PREFIX.length).trim()
        : '';
      return { kind: 'external', driver: stripped.length > 0 ? stripped : own.driver };
    }
  }

  if (input.degradedReason) return { kind: 'degraded', reason: clampSingleLine(input.degradedReason, COPILOT_REASON_MAX_LENGTH) };
  if (input.copilotAgentInstalled === false) return { kind: 'degraded', reason: COPILOT_CLI_MISSING_REASON };

  return { kind: 'ready', agent: typeof input.copilotAgentKind === 'string' ? input.copilotAgentKind : null };
}

// ============================================================================
// 四态文案
// ============================================================================

/** 行 2 徽标文字（≤10 字为目标，超出由 CSS 单行省略）。 */
export function copilotBadgeText(state: CopilotDriverState): string {
  switch (state.kind) {
    case 'disconnected':
      return '网关离线';
    case 'external':
      return `外部驱动 · ${state.driver}`;
    case 'degraded':
      return `未就绪 · ${state.reason}`;
    case 'ready':
      return state.agent === null ? '副驾' : `副驾 · ${state.agent}`;
  }
}

/** 输入框左内壁的收件人徽标（≤2 字）。 */
export function copilotRecipientLabel(state: CopilotDriverState): string {
  switch (state.kind) {
    case 'ready':
      return '副驾';
    case 'external':
      return '外部';
    case 'degraded':
      return '直派';
    case 'disconnected':
      return '离线';
  }
}

/** 占位文案（设计稿 F5）。 */
export function copilotPlaceholder(state: CopilotDriverState): string {
  switch (state.kind) {
    case 'ready':
      return '跟副驾说一句话，回车派活（/ 开头走命令）…';
    case 'external':
      return `外部驱动「${state.driver}」在听，回车派活（/ 开头走命令）…`;
    case 'degraded':
      return `副驾未就绪（${state.reason}），回车直接发起任务（/ 开头走命令）…`;
    case 'disconnected':
      return '网关离线，暂时无法派活';
  }
}

/**
 * 徽标的悬停提示（设计稿 D 表「悬停提示文案」四句）。
 * · agent 未知时省掉种类那一段（不写「内置副驾 null」）；
 * · 降级句里设计稿的「还剩约 40 秒」没有数据源（结果里不带剩余时间），如实不写。
 */
export function copilotBadgeTitle(state: CopilotDriverState): string {
  switch (state.kind) {
    case 'ready': {
      const who = state.agent === null ? '内置副驾' : `内置副驾 ${state.agent} `;
      return `${who}已就绪。你在这里打的话会交给它，它可以直接回答、拆单派发，或先反问你。`;
    }
    case 'external':
      return `副驾由外部 agent「${state.driver}」担任，输入照常发给它。点「收回」把副驾交还内置。`;
    case 'degraded':
      return `副驾未就绪（${state.reason}）。现在输入会退回「直接发起任务」，不经过副驾。`;
    case 'disconnected':
      return '网关离线，暂时无法派活。恢复后自动回到副驾。';
  }
}

/** 是否把自由文本交给副驾：除 disconnected 外都是 true（降级时仍交给副驾端口，由服务端退回规则路由）。 */
export function routesToCopilot(state: CopilotDriverState): boolean {
  return state.kind !== 'disconnected';
}

// ============================================================================
// 回执模型
// ============================================================================

/** 回执浮层的数据模型。 */
export type CopilotReceipt =
  | { readonly kind: 'responded'; readonly text: string }
  | {
      readonly kind: 'dispatched';
      readonly count: number;
      readonly segments: readonly { readonly title: string; readonly status: string }[];
      readonly reply: string;
    }
  | {
      readonly kind: 'confirmation';
      readonly question: string;
      readonly candidates: readonly { readonly index: number; readonly label: string }[];
      readonly requestId: string;
    }
  | { readonly kind: 'rejected'; readonly reason: string }
  | { readonly kind: 'notice'; readonly text: string };

/** 派单回执里段标题的上限（prompt 首行截 30 字，与面板 deriveTaskTitle 同口径）。 */
export const COPILOT_SEGMENT_TITLE_MAX_LENGTH = 30;
/** 行 2 摘要里直答首行的上限。 */
const SUMMARY_LINE_MAX_LENGTH = 40;
/** 行 2 摘要里拒绝原因的上限。 */
const SUMMARY_REASON_MAX_LENGTH = 24;

/**
 * 在办任务摘要（@since task_222 R2）：行 2 常驻之后，「在办任务」的内容进摘要位。
 * why 单独一份类型：摘要位是**单行**（CSS 省略号），标题不截断 —— 完整文本进 title 属性，
 *   显示层自己省略；截断在这里做会把 title 也截短（悬停看不到全名）。
 */
export interface CopilotMissionSummary {
  /** 任务标题（原文）。 */
  readonly title: string;
  /** 相位文案（PHASE_LABELS 的中文词，调用方给 —— 词表只有这一份）。 */
  readonly phaseLabel: string;
}

/** 在办任务摘要文案：`在办任务 · <标题> · <相位>`（与任务条同一份数据源、同一套措辞）。 */
export function copilotMissionSummaryText(mission: CopilotMissionSummary): string {
  return `在办任务 · ${mission.title} · ${mission.phaseLabel}`;
}

/**
 * 摘要位的兜底来源（@since task_222 R2）。
 * · pendingCount —— 还有几条待确认（>0 ⇒ 摘要位报「待确认」，压过回执摘要）。
 * · mission —— 在办任务摘要（最后兜底；没有在办任务时为 null）。
 */
export interface CopilotSummaryFallback {
  readonly pendingCount: number;
  readonly mission: string | null;
}
/** 端口 reject 时错误消息的上限。 */
export const COPILOT_ERROR_MAX_LENGTH = 60;

/**
 * 段状态的中文词表 —— 只补 PHASE_LABELS **没有**的那些键。
 * why 需要它：段的 status 是 TaskStatus（queued / awaiting_approval / completed / failed / missing /
 *   blocked …），而 PHASE_LABELS 是 MissionPhase 词表（draft / pending / confirmed / running / done /
 *   cancelled），两张表只有 running / cancelled 两个键重合 —— 只查 PHASE_LABELS 的话，
 *   「排队中 / 已完成 / 失败」这些段会原样显示英文。用词与服务端 atlas-copilot-service 的
 *   statusLabel 对齐（HUD 不许 import app 层，所以这里是一份同词的只读表，不是转发）。
 */
const SEGMENT_STATUS_LABELS: Readonly<Record<string, string>> = {
  queued: '排队中',
  running: '执行中',
  awaiting_approval: '等待计划批准',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
  blocked: '已阻断',
  missing: '状态暂不可读',
};

/** 段状态 → 中文：先查 PHASE_LABELS（合同口径），缺省时查本表，再缺省才原样。 */
export function copilotSegmentStatusLabel(status: string): string {
  const phase = (PHASE_LABELS as Readonly<Record<string, string>>)[status];
  if (phase !== undefined) return phase;
  return SEGMENT_STATUS_LABELS[status] ?? status;
}

/** 把一次副驾结果投影成回执。 */
export function receiptFromResult(result: AtlasCopilotSubmitResult): CopilotReceipt {
  switch (result.kind) {
    case 'responded':
      return { kind: 'responded', text: result.reply };
    case 'dispatched':
      return {
        kind: 'dispatched',
        count: result.segments.length,
        segments: result.segments.map((segment) => ({
          title: clampCopilotText(firstLine(segment.prompt), COPILOT_SEGMENT_TITLE_MAX_LENGTH),
          status: copilotSegmentStatusLabel(segment.status),
        })),
        reply: result.reply,
      };
    case 'confirmation-required':
      return {
        kind: 'confirmation',
        question: result.question,
        candidates: result.candidates.map((candidate, index) => ({
          index,
          label: candidate.projectName,
        })),
        requestId: result.requestId,
      };
    case 'rejected':
      return { kind: 'rejected', reason: result.error };
    default:
      // 运行时形状不合法（正常到不了：端口实现已校验结果形状）⇒ 如实说一句，不让浮层拿到 undefined
      return { kind: 'rejected', reason: '副驾返回了无法识别的结果' };
  }
}

/** 端口 reject（网络 / 服务不可达 / 结果形状不合法）⇒ 拒绝回执，原因 = 错误消息（截 60 字）。 */
export function receiptFromError(error: unknown): CopilotReceipt {
  const message = error instanceof Error ? error.message : String(error);
  return { kind: 'rejected', reason: clampSingleLine(message, COPILOT_ERROR_MAX_LENGTH) };
}

/** 回执各态的自动收起毫秒数；null = 不自动收起（待确认）。 */
export const RECEIPT_AUTO_COLLAPSE_MS: Readonly<Record<CopilotReceipt['kind'], number | null>> = {
  responded: 8_000,
  dispatched: 12_000,
  confirmation: null,
  rejected: 8_000,
  notice: 8_000,
};

/**
 * 行 2 摘要位的文字（busySeconds 非 null = 忙碌中，压过一切回执）。空串 = 没有内容。
 *
 * 优先级（@since task_222 R2，设计稿「谁让位」一节）：
 *   忙碌 > 待确认 > 最近一条回执摘要 > 在办任务摘要 > 空。
 * why 待确认压过回执摘要：待确认是要用户动手的活儿，回执摘要只是事后的一句话。
 *   但当回执本身就是那条确认回执时，摘要位仍用回执自己的文案（「副驾需要你确认」）——
 *   两处口径同一个词，用户看到的是一句话而不是两套说法。
 */
export function copilotSummaryText(
  receipt: CopilotReceipt | null,
  busySeconds: number | null,
  fallback?: CopilotSummaryFallback
): string {
  if (busySeconds !== null) return `副驾正在处理… ${busySeconds}s`;
  const pending = fallback?.pendingCount ?? 0;
  if (pending > 0 && (receipt === null || receipt.kind !== 'confirmation')) {
    return `副驾需要你确认（${pending} 项）`;
  }
  if (receipt === null) return fallback?.mission ?? '';
  switch (receipt.kind) {
    case 'responded':
      return `副驾：${clampCopilotText(firstLine(receipt.text), SUMMARY_LINE_MAX_LENGTH)}`;
    case 'dispatched':
      return `副驾已派单 ${receipt.count} 段`;
    case 'confirmation':
      return '副驾需要你确认';
    case 'rejected':
      return `副驾拒绝：${clampSingleLine(receipt.reason, SUMMARY_REASON_MAX_LENGTH)}`;
    case 'notice':
      return receipt.text;
  }
}

/** 结果里 degraded=true ⇒ 返回 degradationReason（截 12 字，缺省「规则路由」）；否则 null。 */
export function degradedReasonFromResult(result: AtlasCopilotSubmitResult): string | null {
  if (result.degraded !== true) return null;
  return clampSingleLine(result.degradationReason?.trim() || DEFAULT_DEGRADED_REASON, COPILOT_REASON_MAX_LENGTH);
}

// ============================================================================
// 窄端口
// ============================================================================

/**
 * 主屏副驾工具栏的端口：由组合根用 atlasPort + gatewayLink + copilotAgents 拼出来；HUD 不认识 HTTP。
 * · drivers() 读不到 ⇒ 调用方按 null 处理（实现可以 reject，也可以回空数组）。
 */
export interface CopilotToolbarPort {
  submit(prompt: string, confirmationId?: string): Promise<AtlasCopilotSubmitResult>;
  /** 当前各副本的 driver；读不到 ⇒ 空数组。 */
  drivers(): Promise<readonly ProjectDriverState[]>;
  /** 收回：把副本的 driver 交还内置副驾（DEFAULT_TASK_DRIVER）。 */
  reclaim(instanceId: string): Promise<void>;
  /** 内置副驾的 CLI 种类（设置里的选择）；读不到 ⇒ null。 */
  agentKind(): Promise<string | null>;
  /** 网关三级态的同步读。 */
  gatewayState(): 'online' | 'degraded' | 'offline';
}
