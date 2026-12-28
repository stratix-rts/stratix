/**
 * 文件职责：**失联探测（lost contact probe）的配置接线** ——
 *   把 gateway 组合根上的配置面（显式入参 + 环境变量后备）翻译成 boot 参数块
 *   `lostContactProbe`，交给 `bootStratixService`（probe-dispatch / mission_1797644469925_20）。
 *
 * why 独立成模块（而不是把解析写在 `src/stratix-gateway/index.ts` 或 boot.ts 里）：
 *   ① index.ts 是组装根 —— 接线逻辑写在那儿没法单测；
 *   ② 「配置 → boot 参数」这段翻译要能被双向钉子盯住（配置 false ⇒ 判据真收到 false；
 *      缺省 ⇒ 一个键都不传、行为逐字不变），纯函数是唯一能钉住它的形状；
 *   ③ **验收③的落点**：三类失联判据的阈值缺省值必须「入配置面」（有文档注释的缺省常量 +
 *      显式入参 / 环境变量两条覆盖路径），而不是把魔法数散落在判定处 ——
 *      判定处（`probe-dispatch.ts`）只读自己收到的参数，缺省回落也只在依赖装配一处发生。
 *
 * 缺省口径（**逐字不变**）：配置与环境变量都没给 ⇒ 返回 undefined ⇒ 组合根**不传**
 *   `lostContactProbe` 这个键 ⇒ boot 不起探测器（行为与现状逐字一致 —— 运行态失联探测
 *   是**本单新增**的能力，缺省不开是为了不给既有启动序列添变化；部署方显式配了才起）。
 *
 * @since task_1797645439789_15（mission_1797644469925_20 · probe-dispatch）
 */

/** 失联事件形状（boot 参数块里的 deliver 端口要用；与探测器同一份定义）。 */
export type { LostContactEvent, LostContactKind } from './probe-dispatch.js';

/**
 * 失联探测的调度参数（gateway 配置面，与 boot 参数块逐字段一致）。
 *
 * 各阈值缺省值（判定处不硬编码，缺省回落只发生在探测器依赖装配一处）：
 *   - `sweepIntervalMs`       缺省 60_000（`PROBE_SWEEP_INTERVAL_DEFAULT_MS`，与执行环输出活动节奏同拍）；
 *   - `inactivityTimeoutMs`   缺省 600_000（`PROBE_INACTIVITY_TIMEOUT_DEFAULT_MS`，锚 contracts
 *                             的 `DEFAULT_TASK_TIMEOUT_MS` 缺省任务超时口径）；
 *   - `stalledSweeps`         缺省 3（连续 3 拍无推进才判 stalled）；
 *   - `deliverMaxAttempts`    缺省 3（首次 + 至多 2 次退避重试）；
 *   - `deliverBackoffBaseMs`  缺省 1_000（指数退避基数：1s、2s、4s…）；
 *   - `deadLetterMaxLines`    缺省 500（死信台账滚动保尾）。
 */
export interface LostContactProbeConfig {
  /** 总闸；缺省 = 起（配置块给了就起）。`enabled: false` = 显式关（嵌入式 / 单测用）。 */
  readonly enabled?: boolean;
  /** 巡检周期（毫秒）；缺省 60_000；`0` = 不起周期定时器（只剩 boot 手动触发口）。 */
  readonly sweepIntervalMs?: number;
  /** 非活动阈值（毫秒）；缺省 600_000；任务自带 `idleTimeoutMs` / `timeoutMs` 优先于它。 */
  readonly inactivityTimeoutMs?: number;
  /** 无进展判定的连续巡检拍数；缺省 3。 */
  readonly stalledSweeps?: number;
  /** 直投失败的最大尝试次数；缺省 3。 */
  readonly deliverMaxAttempts?: number;
  /** 重试退避基数（毫秒）；缺省 1_000。 */
  readonly deliverBackoffBaseMs?: number;
  /** 死信台账滚动上限（行）；缺省 500。 */
  readonly deadLetterMaxLines?: number;
  /**
   * timeout 判定后的处置策略（@since task_1798378584096_10）；缺省 `'fail'`。
   * `'fail'` = 探测判定 timeout ⇒ 自动落 failed（`空闲超时：` 前缀 ⇒ idle_timeout 分类码）；
   * `'reassign'` = 处置留痕写明改派意图（动作仍是落 failed，改派由既有改道链承接）。
   */
  readonly timeoutDisposition?: 'fail' | 'reassign';
  /**
   * **执行体活性护栏**（@since task_1798465934725_7 · 长静默命令失联误杀修复）；
   * 缺省 = **护栏生效**（键缺席即开）。
   *
   * what：判死前问一句「这条任务还有没有活着的执行体」—— 有 ⇒ 本次 timeout 判定站不住
   *   （worker 在跑一条无输出的长命令：全量 jest 365s+ ⇒ 事件流静默 ≠ 失联）⇒
   *   不落 failed，活动锚刷新、idle 从新锚起算。
   *
   * why 给开关：护栏把「判死权」从网关这条路径让给传输层看门狗（它有忙树 / 子进程证据）；
   *   部署方若不认可这个让位，可以显式关掉（`false`）⇒ 行为逐字回到护栏之前。
   *   缺省仍是**开**（护栏不生效会让长静默命令继续被误杀）。
   */
  readonly executionLivenessGuard?: boolean;
}

/**
 * 环境变量后备：探测器总闸。
 * 取值口径：`1/true/yes/on` = 起；`0/false/no/off` = 不起；其它值 / 空串 = **不配置**（不猜）。
 */
export const PROBE_ENABLED_ENV_KEY = 'STRATIX_PROBE_ENABLED';

/** 环境变量后备：`sweepIntervalMs`（正整数毫秒；`0` = 不起周期定时器；认不出 = 不配置）。 */
export const PROBE_SWEEP_INTERVAL_MS_ENV_KEY = 'STRATIX_PROBE_SWEEP_INTERVAL_MS';
/** 环境变量后备：`inactivityTimeoutMs`（正整数毫秒；认不出 = 不配置）。 */
export const PROBE_INACTIVITY_TIMEOUT_MS_ENV_KEY = 'STRATIX_PROBE_INACTIVITY_TIMEOUT_MS';
/** 环境变量后备：`stalledSweeps`（≥1 的整数；认不出 = 不配置）。 */
export const PROBE_STALLED_SWEEPS_ENV_KEY = 'STRATIX_PROBE_STALLED_SWEEPS';
/** 环境变量后备：`deliverMaxAttempts`（≥1 的整数；认不出 = 不配置）。 */
export const PROBE_DELIVER_MAX_ATTEMPTS_ENV_KEY = 'STRATIX_PROBE_DELIVER_MAX_ATTEMPTS';
/** 环境变量后备：`deliverBackoffBaseMs`（正整数毫秒；认不出 = 不配置）。 */
export const PROBE_DELIVER_BACKOFF_BASE_MS_ENV_KEY = 'STRATIX_PROBE_DELIVER_BACKOFF_BASE_MS';
/** 环境变量后备：`deadLetterMaxLines`（≥1 的整数；认不出 = 不配置）。 */
export const PROBE_DEAD_LETTER_MAX_LINES_ENV_KEY = 'STRATIX_PROBE_DEAD_LETTER_MAX_LINES';
/** 环境变量后备：`timeoutDisposition`（只认 `fail` / `reassign`；认不出 = 不配置 = 走缺省 fail）。 */
export const PROBE_TIMEOUT_DISPOSITION_ENV_KEY = 'STRATIX_PROBE_TIMEOUT_DISPOSITION';
/**
 * 环境变量后备：`executionLivenessGuard`（@since task_1798465934725_7）
 * —— 执行体活性护栏总闸；`1/true/yes/on` = 开（缺省同值）；`0/false/no/off` = 关；
 * 认不出 = **不配置** = 走缺省（护栏生效）。
 */
export const PROBE_EXECUTION_LIVENESS_GUARD_ENV_KEY = 'STRATIX_PROBE_EXECUTION_LIVENESS_GUARD';

const TRUTHY_ENV_VALUES: ReadonlySet<string> = new Set(['1', 'true', 'yes', 'on']);
const FALSY_ENV_VALUES: ReadonlySet<string> = new Set(['0', 'false', 'no', 'off']);

/**
 * 解析布尔型环境变量。
 *
 * 认不出来的值 ⇒ undefined（= 没配置），**不猜**：猜错会把生产上的探测总闸悄悄翻掉 ——
 *   宁可这次没生效（走缺省），也不猜（与 retained-workspace-reclaim-config 同款纪律）。
 */
export function parseProbeBooleanEnv(raw: string | undefined): boolean | undefined {
  if (raw === undefined) return undefined;
  const value = raw.trim().toLowerCase();
  if (value === '') return undefined;
  if (TRUTHY_ENV_VALUES.has(value)) return true;
  if (FALSY_ENV_VALUES.has(value)) return false;
  return undefined;
}

/** 数值环境变量的下界约束（`sweepIntervalMs` 允许 0 = 不起定时器；其余 ≥ 1）。 */
type ProbeNumberEnvBounds = { readonly min: number; readonly allowZero?: boolean };

/**
 * 解析数值型环境变量（严格整数口径）。
 *
 * 只认 `^\d+$`（十进制非负整数）且落在约束内；其它值 / 越界 ⇒ undefined（= 没配置）**不猜**
 *   —— 阈值是失联判定的心跳，猜错一个数量级就是误报洪水或永远不报。
 */
export function parseProbeNumberEnv(
  raw: string | undefined,
  bounds: ProbeNumberEnvBounds
): number | undefined {
  if (raw === undefined) return undefined;
  const value = raw.trim();
  if (value === '' || !/^\d+$/.test(value)) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return undefined;
  if (parsed === 0) return bounds.allowZero === true ? 0 : undefined;
  if (parsed < bounds.min) return undefined;
  return parsed;
}

/** timeout 处置策略的合法词表（超出词表 = 没配置，不猜）。 */
const PROBE_TIMEOUT_DISPOSITION_VALUES: ReadonlySet<string> = new Set(['fail', 'reassign']);

/**
 * 解析 timeout 处置策略环境变量（`fail` / `reassign`，大小写不敏感）。
 *
 * 认不出来的值 ⇒ undefined（= 没配置 = 走缺省 `'fail'`），**不猜**：处置策略决定
 *   判死之后走哪条改道面，猜错一个词就是另一条结算路径。
 */
export function parseProbeTimeoutDispositionEnv(
  raw: string | undefined
): 'fail' | 'reassign' | undefined {
  if (raw === undefined) return undefined;
  const value = raw.trim().toLowerCase();
  if (value === '') return undefined;
  return PROBE_TIMEOUT_DISPOSITION_VALUES.has(value)
    ? (value as 'fail' | 'reassign')
    : undefined;
}

/** 接线解析的入参。 */
export interface ResolveLostContactProbeConfigInput {
  /** 组合根的显式配置（`GatewayServiceOptions.lostContactProbe`）。 */
  readonly config?: LostContactProbeConfig;
  /** 环境变量来源（进程环境；测试可注入）。 */
  readonly env?: Record<string, string | undefined>;
  /** 告警口（认不出来的环境变量值会留一条）。 */
  readonly logger?: (line: string) => void;
}

/**
 * 把配置面翻译成 boot 参数块。
 *
 * 返回 undefined = **一个键都不传** ⇒ boot 不起探测器（缺省零变化）。
 *
 * 优先级：**显式入参 > 环境变量**（与既有配置面同口径）；两边都没有 ⇒ 该键不进 resolved。
 */
export function resolveLostContactProbeConfig(
  input: ResolveLostContactProbeConfigInput
): LostContactProbeConfig | undefined {
  const config = input.config;
  const env = input.env ?? {};
  const logger = input.logger ?? ((): void => undefined);

  const booleanKeys: ReadonlyArray<{
    readonly envKey: string;
    readonly warnWhat: string;
  }> = [
    { envKey: PROBE_ENABLED_ENV_KEY, warnWhat: '总闸仍走缺省 = 配置块给了就起' },
  ];
  for (const { envKey, warnWhat } of booleanKeys) {
    const raw = env[envKey];
    const parsed = parseProbeBooleanEnv(raw);
    if (raw !== undefined && parsed === undefined) {
      logger(
        `[probe-config] ${envKey} 的值认不出来（${JSON.stringify(raw)}）⇒ 按「没配置」处理（${warnWhat}）`
      );
    }
  }

  const numberKeys: ReadonlyArray<{
    readonly envKey: string;
    readonly bounds: ProbeNumberEnvBounds;
    readonly warnWhat: string;
  }> = [
    {
      envKey: PROBE_SWEEP_INTERVAL_MS_ENV_KEY,
      bounds: { min: 1, allowZero: true },
      warnWhat: '巡检周期仍走缺省 60000ms',
    },
    {
      envKey: PROBE_INACTIVITY_TIMEOUT_MS_ENV_KEY,
      bounds: { min: 1 },
      warnWhat: '非活动阈值仍走缺省 600000ms',
    },
    {
      envKey: PROBE_STALLED_SWEEPS_ENV_KEY,
      bounds: { min: 1 },
      warnWhat: '无进展拍数仍走缺省 3',
    },
    {
      envKey: PROBE_DELIVER_MAX_ATTEMPTS_ENV_KEY,
      bounds: { min: 1 },
      warnWhat: '直投尝试次数仍走缺省 3',
    },
    {
      envKey: PROBE_DELIVER_BACKOFF_BASE_MS_ENV_KEY,
      bounds: { min: 1 },
      warnWhat: '退避基数仍走缺省 1000ms',
    },
    {
      envKey: PROBE_DEAD_LETTER_MAX_LINES_ENV_KEY,
      bounds: { min: 1 },
      warnWhat: '死信台账滚动上限仍走缺省 500 行',
    },
  ];
  for (const { envKey, bounds, warnWhat } of numberKeys) {
    const raw = env[envKey];
    const parsed = parseProbeNumberEnv(raw, bounds);
    if (raw !== undefined && parsed === undefined) {
      logger(
        `[probe-config] ${envKey} 的值认不出来（${JSON.stringify(raw)}）⇒ 按「没配置」处理（${warnWhat}）`
      );
    }
  }

  /** 显式入参 > 环境变量；两边都没有 ⇒ undefined ⇒ 键不进 resolved。 */
  const firstOf = <T>(explicit: T | undefined, fallback: T | undefined): T | undefined =>
    explicit !== undefined ? explicit : fallback;
  const enabled = firstOf(
    config?.enabled,
    parseProbeBooleanEnv(env[PROBE_ENABLED_ENV_KEY])
  );
  const sweepIntervalMs = firstOf(
    config?.sweepIntervalMs,
    parseProbeNumberEnv(env[PROBE_SWEEP_INTERVAL_MS_ENV_KEY], { min: 1, allowZero: true })
  );
  const inactivityTimeoutMs = firstOf(
    config?.inactivityTimeoutMs,
    parseProbeNumberEnv(env[PROBE_INACTIVITY_TIMEOUT_MS_ENV_KEY], { min: 1 })
  );
  const stalledSweeps = firstOf(
    config?.stalledSweeps,
    parseProbeNumberEnv(env[PROBE_STALLED_SWEEPS_ENV_KEY], { min: 1 })
  );
  const deliverMaxAttempts = firstOf(
    config?.deliverMaxAttempts,
    parseProbeNumberEnv(env[PROBE_DELIVER_MAX_ATTEMPTS_ENV_KEY], { min: 1 })
  );
  const deliverBackoffBaseMs = firstOf(
    config?.deliverBackoffBaseMs,
    parseProbeNumberEnv(env[PROBE_DELIVER_BACKOFF_BASE_MS_ENV_KEY], { min: 1 })
  );
  const deadLetterMaxLines = firstOf(
    config?.deadLetterMaxLines,
    parseProbeNumberEnv(env[PROBE_DEAD_LETTER_MAX_LINES_ENV_KEY], { min: 1 })
  );
  const timeoutDispositionRaw = env[PROBE_TIMEOUT_DISPOSITION_ENV_KEY];
  const timeoutDisposition = firstOf(
    config?.timeoutDisposition,
    parseProbeTimeoutDispositionEnv(timeoutDispositionRaw)
  );
  if (timeoutDispositionRaw !== undefined && timeoutDisposition === undefined) {
    logger(
      `[probe-config] ${PROBE_TIMEOUT_DISPOSITION_ENV_KEY} 的值认不出来（${JSON.stringify(timeoutDispositionRaw)}）⇒ 按「没配置」处理（处置策略仍走缺省 fail）`
    );
  }
  // 执行体活性护栏（@since task_1798465934725_7）：显式入参 > 环境变量；
  // 两边都没给 ⇒ 键**不进 resolved**（缺省由 boot 侧按「护栏生效」解读 ⇒ 行为不缺省）。
  const executionLivenessGuardRaw = env[PROBE_EXECUTION_LIVENESS_GUARD_ENV_KEY];
  const executionLivenessGuard = firstOf(
    config?.executionLivenessGuard,
    parseProbeBooleanEnv(executionLivenessGuardRaw)
  );
  if (executionLivenessGuardRaw !== undefined && executionLivenessGuard === undefined) {
    logger(
      `[probe-config] ${PROBE_EXECUTION_LIVENESS_GUARD_ENV_KEY} 的值认不出来（${JSON.stringify(executionLivenessGuardRaw)}）⇒ 按「没配置」处理（活性护栏仍走缺省 = 生效）`
    );
  }
  const resolved: LostContactProbeConfig = {
    ...(enabled !== undefined ? { enabled } : {}),
    ...(sweepIntervalMs !== undefined ? { sweepIntervalMs } : {}),
    ...(inactivityTimeoutMs !== undefined ? { inactivityTimeoutMs } : {}),
    ...(stalledSweeps !== undefined ? { stalledSweeps } : {}),
    ...(deliverMaxAttempts !== undefined ? { deliverMaxAttempts } : {}),
    ...(deliverBackoffBaseMs !== undefined ? { deliverBackoffBaseMs } : {}),
    ...(deadLetterMaxLines !== undefined ? { deadLetterMaxLines } : {}),
    ...(timeoutDisposition !== undefined ? { timeoutDisposition } : {}),
    ...(executionLivenessGuard !== undefined ? { executionLivenessGuard } : {}),
  };
  // 一个键都没有 ⇒ 返回 undefined（组合根据此不传该配置块）⇒ boot 不起探测器。
  return Object.keys(resolved).length > 0 ? resolved : undefined;
}
