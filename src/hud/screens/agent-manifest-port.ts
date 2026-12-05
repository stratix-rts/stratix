/**
 * 文件职责：**Adapter Manifest 的 HUD 窄端口**（@since task_217_03_02）——
 *   角色屏「能力」tab 读 agent 能力清单的**唯一**接口。
 *
 *   事实源只有一个：service 侧 `app/services/cli-transport/manifest.ts` 的 Adapter Manifest
 *   （七家内置，每项能力带证据状态）。③a 已把它投影成 HTTP 只读面
 *   （`GET /api/agents/manifests`，见 stratix-gateway/service/agent-manifest-routes.ts）。
 *   本文件把那条 HTTP 载荷**收敛成 HUD 侧的只读结构化投影** —— HUD 不 import app/service，
 *   屏里也不许另抄一份静态能力表（抄一份 = 证据状态会与真相漂移）。
 *
 * 输入：无（纯类型 + 守卫）。
 * 输出：AgentManifestPort（list 一个方法）+ 投影类型 + 证据状态词表。
 *
 * 禁止事项：
 *   1. import app / service / world —— HUD 铁律（只认注入的端口）；
 *   2. 在这里写死任何能力事实 —— 本文件只有**形状**，事实全在 service 侧；
 *   3. 按模型名做白名单 —— 能不能承担视觉评审只看 vision 的**证据状态**（见 character-screen-templates
 *      的 designReviewEligibility 纯函数），与模型名无关；
 *   4. 在 HUD 侧发 HTTP —— 请求在 app 层 client 里（agent-manifest-client.ts），屏只调端口。
 */

/**
 * 证据状态词表（五值，与 service 侧 manifest.ts 的 CapabilityEvidenceStatus 同形）。
 * 语义互斥：verified 实测 / documented 仅文档 / unknown 未记录 /
 * unsupported 明确没有 / blocked 已知阻塞。
 */
export const AGENT_CAPABILITY_EVIDENCE_STATUSES = [
  'verified',
  'documented',
  'unknown',
  'unsupported',
  'blocked',
] as const;

export type AgentCapabilityEvidenceStatus = (typeof AGENT_CAPABILITY_EVIDENCE_STATUSES)[number];

/** 状态守卫：词表外的值（含形近词）一律不认。 */
export function isAgentCapabilityEvidenceStatus(value: unknown): value is AgentCapabilityEvidenceStatus {
  return (AGENT_CAPABILITY_EVIDENCE_STATUSES as readonly unknown[]).includes(value);
}

/** 一条能力声明：状态必填，口径说明与证据引用可选（都是无秘密的有界文本）。 */
export interface AgentCapabilityClaim {
  readonly status: AgentCapabilityEvidenceStatus;
  /** 口径说明：这个状态到底断言了什么。 */
  readonly note?: string;
  /** 证据引用（fixture / 归档探测 / 文档出处）。 */
  readonly evidence?: readonly string[];
}

/** 带值的能力字段（本机事实：launch path / installSource / version / auth）。 */
export interface AgentManifestValueField extends AgentCapabilityClaim {
  /** 事实值；status ≠ verified 时允许为 null（不编值）。 */
  readonly value: string | null;
}

/** 能力声明组：与 service 侧 AdapterCapabilities 同名同形（少一项 = 形状漂移 = 拒收）。 */
export interface AgentManifestCapabilities {
  /** 可指挥性：headless 非交互能否真跑通。 */
  readonly drivability: AgentCapabilityClaim;
  /** 机器事件：stdout 有没有机器可读事件流。 */
  readonly machineEvents: AgentCapabilityClaim;
  /** 最终结构化输出：终局输出的准确口径。 */
  readonly finalStructuredOutput: AgentCapabilityClaim;
  /** session：外部会话 id 能否拿到并续接。 */
  readonly session: AgentCapabilityClaim;
  /** 视觉（图片输入等）：**设计评审资格的唯一依据**。 */
  readonly vision: AgentCapabilityClaim;
  /** 模型证据：模型归属能否从机器输出 / 证据链确立。 */
  readonly model: AgentCapabilityClaim;
}

/**
 * 一份 Adapter Manifest 的 HUD 侧只读投影（七家同形）。
 *
 * why 是「投影」而不是「原样 import service 的类型」：HUD 不许 import app/service，
 *   而屏要读的是**展示口径**（值 + 证据状态 + 口径说明），不是 service 的内部形状。
 *   结构兼容：app 层的 AdapterManifest 可直接当本类型用（字段名与可选性一一对得上）。
 */
export interface AgentManifestView {
  /** agent 种类（内置七家；自定义段不在本合同内 ⇒ 服务侧不投影）。 */
  readonly kind: string;
  /** 二进制文件名。 */
  readonly binary: string;
  /** 缺省 stdout 形态（text / streamJson / json …）。 */
  readonly outputMode: string;
  /** 实际 launch path（本机事实）。 */
  readonly launchPath: AgentManifestValueField;
  /** 安装来源（本机事实分类）。 */
  readonly installSource: AgentManifestValueField;
  /** 版本（本机事实）。 */
  readonly version: AgentManifestValueField;
  /** 认证方式（现有探测器恒 unknown / blocked —— 不含任何凭据值）。 */
  readonly auth: AgentManifestValueField;
  /** 探测诊断摘要（有界 + 脱敏；干净成功 = 空数组）。 */
  readonly probeDiagnostics: readonly string[];
  /** 能力声明组。 */
  readonly capabilities: AgentManifestCapabilities;
}

/**
 * Agent 能力清单端口（由 app 层实现，组合根注入）。
 *
 * 屏对它的全部依赖就这一个方法：**一次拿到全量清单**（七家固定上限），
 * 于是「32 个角色」也只发一次请求 —— 屏内按 kind 查同一份快照，不按角色各取一次。
 */
export interface AgentManifestPort {
  /**
   * 取回全部 Manifest 快照。
   *
   * 失败口径：**抛错**（503 / 形状不合法 / 网络失败都抛），屏据此显示真实读取失败与重试入口。
   * 绝不用空数组冒充「已探测但一条都没有」—— 那是 service 侧 503 的语义，客户端不许降级成它。
   */
  list(): Promise<readonly AgentManifestView[]>;
}
