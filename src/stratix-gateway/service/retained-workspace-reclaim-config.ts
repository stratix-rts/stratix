/**
 * 文件职责：**保留工作区回收（retained workspace reclaim）的配置接线** ——
 *   把 gateway 组合根上的配置面（显式入参 + 环境变量后备）翻译成 boot 参数块
 *   `retainedWorkspaceReclaim`，交给 `bootStratixService`。
 *
 * why 独立成模块（而不是把解析写在 `src/stratix-gateway/index.ts` 里）：
 *   ① index.ts 是**组装根**（1600 行、启动序列全在里面）—— 接线逻辑写在那儿没法单测；
 *   ② 「配置 → boot 参数」这段翻译要能被**双向钉子**盯住（配置 false ⇒ 判据真收到 false；
 *      缺省 ⇒ 一个键都不传、行为逐字不变），纯函数是唯一能钉住它的形状；
 *   ③ 判据本体（`retained-workspace-reclaim.ts`）与 boot 选项定义（`boot.ts`）**一个字不动**
 *      —— 本模块只做接线，不新增任何判定语义。
 *
 * 背景（`reports/ops/workspace-reclaim-stall.md` §4 修法②）：`boot.ts:1467` 早就有
 *   `retainedWorkspaceReclaim.honorExplicitRetain` 选项，但组装根**从不传**这个配置块
 *   ⇒ 开关在真机上是死代码（全仓只有 boot.ts 与它的测试引用它）。
 *
 * 缺省口径（**逐字不变**）：配置与环境变量都没给 ⇒ 返回 undefined ⇒ 组合根**不传**
 *   `retainedWorkspaceReclaim` 这个键 ⇒ boot 走既有缺省（开机跑一次 + 每 30 分钟一次、
 *   静默期 30 分钟、单轮上限 200、认「显式保留 ⇒ 永不动」）。
 *
 * @since task_1797613105450_7（mission_1797586627022_52 修法②）
 */

/**
 * 保留工作区回收的调度参数（gateway 配置面）。
 *
 * why 与 `boot.ts` 的选项块同形状：boot 侧已定义好这组选项，本模块只负责**把它送到** boot ——
 *   两份定义逐字段一致（enabled / intervalMs / graceMs / limit / dryRun / honorExplicitRetain /
 *   branchSweep.deleteBranches），形状漂移由接线处的 TypeScript 编译期兜住
 *   （boot 的选项块是 readonly 结构类型）。
 */
export interface RetainedWorkspaceReclaimConfig {
  /** 完全不跑回收（嵌入式 / 单测用）；缺省 = 跑（开机一轮 + 周期清扫）。 */
  readonly enabled?: boolean;
  /** 清扫周期（毫秒）；缺省 30 分钟；`0` = 只在开机跑一次。 */
  readonly intervalMs?: number;
  /** 静默期（毫秒，收尾后多久才回收）；缺省 30 分钟。 */
  readonly graceMs?: number;
  /** 单轮回收上限；缺省 200。 */
  readonly limit?: number;
  /** 只列清单不删（排障用）。 */
  readonly dryRun?: boolean;
  /**
   * 是否认「显式 retain ⇒ 永不动」这条既有契约（缺省 = 认）。
   *
   * 关掉它 ⇒ 显式 retain:true 的工作区也按「终态 + 证据齐」进回收考察 —— **运维口径开关**，
   *   不是产品行为变更；批量清理是 owner 拍板后的运维动作，本单只接线不启用。
   */
  readonly honorExplicitRetain?: boolean;
  /**
   * 分支清扫删支闸（@since task_1797643767869_3 · mission_1797642147855_13）。
   *
   * why 只收 `deleteBranches`：删支闸缺省关 = **只出清单不删**（设计稿 §4.3），此前判据本体
   *   （`branch-sweep.ts`）与回收器（`retained-workspace-reclaim.ts`）早已支持并透传、
   *   真机却没有配置入口。`branchSweep.limit` / `gate2Enabled` 不从配置面接
   *   （gate2 0 正样本不放闸）；解析不出值时这个键**不进** resolved（缺省零变化）。
   */
  readonly branchSweep?: {
    readonly deleteBranches?: boolean;
  };
}

/**
 * 环境变量后备：`honorExplicitRetain` 的运维口径开关。
 *
 * why 要有环境变量这一路：真机是 systemd 用户级服务（`node dist/stratix-gateway/index.js`），
 *   组合根的显式入参没人传 —— 只有环境变量能让部署方在不改代码的前提下够到这个开关
 *   （与既有 `STRATIX_MCP_TOKEN` 等同一取向：敏感值 / 运维旋钮走进程环境）。
 *
 * 取值口径：`1/true/yes/on` = 开（认显式保留）；`0/false/no/off` = 关（不认）；
 *   其它值 / 空串 = **不配置**（保守：认不出来的值不许改变生产口径），并留一条告警。
 */
export const HONOR_EXPLICIT_RETAIN_ENV_KEY = 'STRATIX_RECLAIM_HONOR_EXPLICIT_RETAIN';

/**
 * 环境变量后备：`branchSweep.deleteBranches` 的删支闸开关（@since task_1797643767869_3）。
 *
 * 取值口径与 `HONOR_EXPLICIT_RETAIN_ENV_KEY` 同款：`1/true/yes/on` = 开（真删分支）；
 *   `0/false/no/off` = 关（只出清单不删）；其它值 / 空串 = **不配置**（保守：认不出来的值
 *   不许在生产上悄悄放闸），并留一条告警。
 */
export const BRANCH_SWEEP_DELETE_ENV_KEY = 'STRATIX_RECLAIM_BRANCH_SWEEP_DELETE';

const TRUTHY_ENV_VALUES: ReadonlySet<string> = new Set(['1', 'true', 'yes', 'on']);
const FALSY_ENV_VALUES: ReadonlySet<string> = new Set(['0', 'false', 'no', 'off']);

/**
 * 解析布尔型环境变量。
 *
 * 认不出来的值 ⇒ undefined（= 没配），**不猜**：猜错会把「显式保留永不动」这条既有契约
 *   在生产上悄悄翻掉 —— 宁可这次没生效（缺省仍 true），也不猜。
 */
export function parseBooleanEnv(raw: string | undefined): boolean | undefined {
  if (raw === undefined) return undefined;
  const value = raw.trim().toLowerCase();
  if (value === '') return undefined;
  if (TRUTHY_ENV_VALUES.has(value)) return true;
  if (FALSY_ENV_VALUES.has(value)) return false;
  return undefined;
}

/** 接线解析的入参。 */
export interface ResolveRetainedWorkspaceReclaimConfigInput {
  /** 组合根的显式配置（`GatewayServiceOptions.retainedWorkspaceReclaim`）。 */
  readonly config?: RetainedWorkspaceReclaimConfig;
  /** 环境变量来源（进程环境；测试可注入）。 */
  readonly env?: Record<string, string | undefined>;
  /** 告警口（认不出来的环境变量值会留一条）。 */
  readonly logger?: (line: string) => void;
}

/**
 * 把配置面翻译成 boot 参数块。
 *
 * 返回 undefined = **一个键都不传** ⇒ boot 走既有缺省，行为与现状逐字一致。
 *
 * 优先级：**显式入参 > 环境变量**（与既有配置面同口径：`mcpAuthToken` 显式入参优先于
 *   `STRATIX_MCP_TOKEN`）—— 显式入参是「这次启动就按这个来」，环境变量是部署面默认。
 */
export function resolveRetainedWorkspaceReclaimConfig(
  input: ResolveRetainedWorkspaceReclaimConfigInput
): RetainedWorkspaceReclaimConfig | undefined {
  const config = input.config;
  const env = input.env ?? {};
  const rawEnvHonor = env[HONOR_EXPLICIT_RETAIN_ENV_KEY];
  const envHonor = parseBooleanEnv(rawEnvHonor);
  if (rawEnvHonor !== undefined && envHonor === undefined) {
    const logger = input.logger ?? ((): void => undefined);
    logger(
      `[reclaim-config] ${HONOR_EXPLICIT_RETAIN_ENV_KEY} 的值认不出来（${JSON.stringify(rawEnvHonor)}）` +
        ' ⇒ 按「没配置」处理（honorExplicitRetain 仍走缺省 = 认显式保留）'
    );
  }
  const rawEnvBranchDelete = env[BRANCH_SWEEP_DELETE_ENV_KEY];
  const envBranchDelete = parseBooleanEnv(rawEnvBranchDelete);
  if (rawEnvBranchDelete !== undefined && envBranchDelete === undefined) {
    const logger = input.logger ?? ((): void => undefined);
    logger(
      `[reclaim-config] ${BRANCH_SWEEP_DELETE_ENV_KEY} 的值认不出来（${JSON.stringify(rawEnvBranchDelete)}）` +
        ' ⇒ 按「没配置」处理（branchSweep 仍走缺省 = 删支闸关，只出清单不删）'
    );
  }
  const honorExplicitRetain =
    config?.honorExplicitRetain !== undefined ? config.honorExplicitRetain : envHonor;
  // 优先级同既有口径：显式入参 > 环境变量；两边都没有 ⇒ undefined ⇒ branchSweep 键不进 resolved。
  const deleteBranches =
    config?.branchSweep?.deleteBranches !== undefined
      ? config.branchSweep.deleteBranches
      : envBranchDelete;
  const resolved: RetainedWorkspaceReclaimConfig = {
    ...(config?.enabled !== undefined ? { enabled: config.enabled } : {}),
    ...(config?.intervalMs !== undefined ? { intervalMs: config.intervalMs } : {}),
    ...(config?.graceMs !== undefined ? { graceMs: config.graceMs } : {}),
    ...(config?.limit !== undefined ? { limit: config.limit } : {}),
    ...(config?.dryRun !== undefined ? { dryRun: config.dryRun } : {}),
    ...(honorExplicitRetain !== undefined ? { honorExplicitRetain } : {}),
    ...(deleteBranches !== undefined ? { branchSweep: { deleteBranches } } : {}),
  };
  // 一个键都没有 ⇒ 返回 undefined（组合根据此**不传**该配置块）⇒ boot 走既有缺省。
  return Object.keys(resolved).length > 0 ? resolved : undefined;
}
