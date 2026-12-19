/**
 * 文件职责：一句话建队向导（AGENT-LOOPS §2 M2）的 **HUD 侧契约** ——
 *   「团队预览」与「确认建队」两条读写的**形状**与**端口**。
 *
 * ============ 为什么契约住在 HUD ============
 *   后端（app/services/team-preview-service.ts + gateway/api/routes/team-previews.ts）
 *   是**真相源**：意图匹配、队形、护栏、plannedCommands 逐字载荷都在那边算。
 *   HUD 只做**展示**：把后端回执里的队形 / 护栏 / 载荷摘要画出来，
 *   并在用户显式确认后把确认请求打回后端。
 *   ⇒ 本文件只声明「HUD 需要什么形状」，**不复刻**任何业务判定
 *   （四类模板的信号词表在 HUD 侧一个字都没有 —— 匹配只走后端）。
 *
 * ============ 禁止事项 ============
 *   1. 在 HUD 侧复刻意图匹配 / 本地正则兜底 —— 前端二次猜测 = 编造（AGENT-LOOPS §3 反模式）；
 *   2. 在 HUD 侧改写后端的 message / suggestion —— 兜底文案**原样透出**；
 *   3. 在 HUD 侧直接写库 / 直接派 core 命令 —— 写面只有后端 confirm 端点；
 *   4. import app / service / world —— HUD 只认注入的端口与 core 类型。
 */

/**
 * 意图匹配的四类兜底码（后端 §2 词表口径）。
 *
 * why 前端要认这四个码：**不是**为了在前端判该怎么办（前端不判），
 *   而是为了把「这是后端的诚实兜底」与「这是链路故障」区分开 ——
 *   前者给 suggestion（后端已经写好了怎么改），后者给重试入口。
 */
export type TeamWizardFallbackCode =
  /** 输入是空的 / 只有空白。 */
  | 'empty-request'
  /** 输入超长。 */
  | 'request-too-long'
  /** 认不出任何模板信号（无关句）。 */
  | 'no-template-match'
  /** 认出多类模板信号且分不出主次（歧义句）。 */
  | 'ambiguous-intent';

/** 预览阶段守门码（后端预览侧拒建队的口径）。 */
export type TeamWizardPreviewGuardCode =
  | 'no-orchestrator'
  | 'roster-full'
  | 'no-driver'
  | 'bad-goal'
  | 'preview-store-full';

/** 确认阶段预写守门码（后端确认侧拒写的口径）。 */
export type TeamWizardConfirmGuardCode =
  | 'not-found'
  | 'bad-confirmation'
  | 'instance-mismatch'
  | 'preview-not-draft'
  | 'driver-mismatch'
  | 'name-conflict';

/**
 * 预览过期 / 不存在的**稳定错误码**（网关 404 分型码，跨边界契约）。
 *
 * why 单独成码而不复用确认阶段的 'not-found'：网关那侧的 404 分型码是要被对端
 *   **按字面消费**的稳定码（网关 → HUD），必须与「网关内部预写守门码」分属两族；
 *   HUD 侧凭它认出「这是预览过期」，而不是「别的什么失败」。
 */
export type TeamWizardExpiredCode = 'preview_not_found';

/** 传输层与路由层的失败码（本端口新增，**不是**后端业务码）。 */
export type TeamWizardTransportCode =
  /** 网络不可达 / 请求没发出去。 */
  | 'network-error'
  /** 响应不是 JSON。 */
  | 'invalid-response'
  /** HTTP 失败但后端没给结构化错误体。 */
  | 'http-error'
  /** 后端服务未附着（503）。 */
  | 'unavailable'
  /** 请求体不合口径（400 bad-request）。 */
  | 'bad-request';

export type TeamWizardErrorCode =
  | TeamWizardFallbackCode
  | TeamWizardPreviewGuardCode
  | TeamWizardConfirmGuardCode
  | TeamWizardExpiredCode
  | TeamWizardTransportCode;

/**
 * 过期码的字面值（网关 404 分型码）。
 *
 * why HUD 与网关各写一份字面值而不是互相 import：HUD 侧不 import 后端模块
 *   （本文件第 4 条禁止事项）—— 跨边界的码靠**两侧各写一份 + 守卫钉住**来对齐。
 */
export const TEAM_WIZARD_EXPIRED_CODE: TeamWizardExpiredCode = 'preview_not_found';

/**
 * 过期专属文案（错误段落显示的那一句）。
 *
 * why 后端的 404 报文只说「预览不存在或已过期」+ hint；对端适配器当前只透传
 *   error / suggestion / code 三项，hint 字段到不了屏 ⇒ 屏上这句得自带完整指引，
 *   否则用户仍然只看到一句没有下一步的短语。
 */
export const TEAM_WIZARD_EXPIRED_MESSAGE =
  '预览已过期：预览编号不存在（预览只存在于网关进程内存里，网关进程重启后旧的预览编号一律失效）· 请重新生成预览';

/** 过期指引（过期块里告诉用户下一步怎么做）。 */
export const TEAM_WIZARD_EXPIRED_GUIDANCE =
  '同一句话再点一次「生成预览」，就会拿到新的预览编号（旧的编号永远失效）。';

/** 四类兜底码的词表（守卫用）。 */
const FALLBACK_CODES: readonly TeamWizardFallbackCode[] = Object.freeze([
  'empty-request',
  'request-too-long',
  'no-template-match',
  'ambiguous-intent',
]);

/** 这个错误码是不是「后端意图匹配的诚实兜底」。 */
export function isTeamWizardFallbackCode(code: string): code is TeamWizardFallbackCode {
  return (FALLBACK_CODES as readonly string[]).includes(code);
}

/** 这个错误码是不是「预览过期 / 不存在」（网关 404 分型码）。 */
export function isTeamWizardExpiredCode(code: string): code is TeamWizardExpiredCode {
  return code === TEAM_WIZARD_EXPIRED_CODE;
}

/**
 * 错误码 → 屏上文案。
 *
 * why 只有过期码有专属文案：其余码一律**原样透出**后端 message（不重写、不美化、
 *   不吞掉）；过期码是唯一例外 —— 裸 404 短语对人没有指引，
 *   而「预览随网关进程重启失效、该重新生成」这件事只有知道上下文的向导说得清。
 */
export function teamWizardErrorCopy(code: string, backendMessage: string): string {
  return isTeamWizardExpiredCode(code) ? TEAM_WIZARD_EXPIRED_MESSAGE : backendMessage;
}

/**
 * 一句话建队的**请求失败**（结构化）。
 *
 * why 带 code / suggestion 而不是只带一句话：向导要**原样**显示后端给的
 *   message 与 suggestion（歧义/无关/空/超长四类兜底各自带「怎么改说」），
 *   同时把「链路坏了（网络/400/404）」与「后端兜底」分开显示 —— 不吞错、不硬猜。
 */
export class TeamWizardRequestError extends Error {
  /** 后端给出的结构化错误码（兜底码 / 守门码 / 传输层码）。 */
  readonly code: string;
  /** 后端给的建议（没有就 null —— 不编）。 */
  readonly suggestion: string | null;
  /** HTTP 状态码（网络失败等无响应场景为 null）。 */
  readonly status: number | null;

  constructor(code: string, message: string, suggestion: string | null = null, status: number | null = null) {
    super(message);
    this.name = 'TeamWizardRequestError';
    this.code = code;
    this.suggestion = suggestion;
    this.status = status;
  }
}

/** 预览成员位（编排者 / 工人 / 复核者）。字段口径与后端逐字同形。 */
export interface TeamWizardMember {
  readonly role: 'orchestrator' | 'worker' | 'reviewer';
  /** 角色中文标签（后端给的「编排者」/「工人」/「复核者」）。 */
  readonly roleLabel: string;
  readonly name: string;
  readonly agentKind: string;
  readonly skinId: string;
  readonly persona: string;
}

/** §3 护栏（全带；数值引用既有常量，后端给的什么就显示什么）。 */
export interface TeamWizardGuardrails {
  readonly verificationStopCondition: string;
  readonly maxReworkRounds: number;
  readonly timeoutMs: number;
  readonly maxOutputEvents: number;
  readonly wipLimit: number;
  readonly singleDriver: boolean;
  /** 确认者（= 预览时的活跃 driver 快照）。 */
  readonly confirmedBy: string;
  readonly haltEndpoint: string;
  /**
   * 验收命令（@since task_1797684978433_28 · R4）。
   *
   * why 前端要认这个形状：护栏合同（验收命令 / 写范围 / 在制品上限）随队生成后
   *   落进**世界态**（编组任务的 brief），屏上要能让人**看见**这份合同 ——
   *   但合同的形状由后端定（单一事实源），前端只按后端给的字段名渲染，不复刻、不换算。
   *
   * why **可选**：HUD 可能对着**旧网关**跑（没带这两个字段的预览）⇒ 缺省按「未带」显示，
   *   不当成 0 条 / 不当成空范围（缺字段 ≠ 空集合）。
   */
  readonly verificationCommands?: readonly { readonly name: string; readonly command: string }[];
  /**
   * 写范围（@since task_1797684978433_28 · R4）—— 允许白名单 + 禁改红线。
   * 允许白名单**可能为空**（后端不虚构默认白名单）⇒ 空数组如实显示成「未预设」。
   */
  readonly writeScope?: {
    readonly allowedPaths: readonly string[];
    readonly forbiddenPaths: readonly string[];
  };
}

/** 确认后将派发的真实命令（摘要展示；载荷逐字在后端）。 */
export interface TeamWizardPlannedCommand {
  readonly key: string;
  readonly command: string;
  readonly payload: Record<string, unknown>;
}

/** 团队预览（草稿合同；确认前零写）。 */
export interface TeamWizardPreview {
  readonly version: 1;
  readonly previewId: string;
  /** draft = 待确认（零写）；confirmed = 已落库。 */
  readonly status: 'draft' | 'confirmed';
  readonly goal: string;
  readonly template: string;
  readonly templateLabel: string;
  readonly instanceId: string;
  readonly createdAt: number;
  readonly orchestrator: TeamWizardMember;
  readonly workers: readonly TeamWizardMember[];
  readonly reviewer: TeamWizardMember;
  readonly guardrails: TeamWizardGuardrails;
  readonly plannedCommands: readonly TeamWizardPlannedCommand[];
}

/** 确认后的真实回执（写后失败如实回执：不回滚、不编造 id）。 */
export interface TeamWizardConfirmResult {
  readonly previewId: string;
  readonly instanceId: string;
  readonly idempotencyKey: string;
  readonly status: 'succeeded' | 'failed';
  readonly steps: readonly {
    readonly key: string;
    readonly command: string;
    readonly executed: boolean;
    readonly ref: { readonly kind: 'character' | 'mission'; readonly id: string } | null;
  }[];
  /** 建档成功的角色 id（半失败时只含已成功的，如实）。 */
  readonly characterIds: readonly string[];
  /** 立任务（编组）id；未立为 null，不编造。 */
  readonly missionId: string | null;
  readonly failedKey: string | null;
  readonly error: string | null;
}

/**
 * 一句话建队的**写面端口**（由 app / bridge 层实现，HUD 只调它）。
 *
 * 三条方法对应后端三条端点：
 *   · preview → POST /api/team-previews        （生成零写预览）
 *   · confirm → POST /api/team-previews/:id/confirm （显式确认才写）
 *   · read   → GET  /api/team-previews/:id     （读回同一份预览）
 *
 * 失败口径：**抛 TeamWizardRequestError**（网络失败 / 400 / 404 都不降级成空值），
 *   屏据此显示真实失败原因与 suggestion。
 */
export interface TeamWizardPort {
  /** 生成预览（零写）。 */
  preview(goal: string, instanceId: string): Promise<TeamWizardPreview>;
  /** 显式确认建队（唯一写入口）。driverId 必须是预览时的活跃 driver 快照。 */
  confirm(
    previewId: string,
    input: { readonly instanceId: string; readonly driverId: string; readonly idempotencyKey: string },
  ): Promise<TeamWizardConfirmResult>;
  /** 读回同一份预览（未找到抛 404 口径的错，不编造）。 */
  read(previewId: string): Promise<TeamWizardPreview>;
}
