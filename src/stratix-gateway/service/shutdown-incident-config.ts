/**
 * 文件职责：**停机事故件**的配置接线 —— 把 gateway 组合根的配置面（显式入参 + 环境变量后备）
 *   翻译成 boot 参数块 `shutdownIncident`，交给 `bootStratixService`。
 *
 * why 独立成模块（与 `retained-workspace-reclaim-config.ts` 同款纪律）：
 *   ① `src/stratix-gateway/index.ts` 是**组装根**（2000 行、启动序列全在里面）——
 *      接线逻辑写在那儿没法单测；
 *   ② 「配置 → boot 参数」这段翻译要能被钉住（显式值真收到；环境变量真生效）——
 *      纯函数是唯一能钉住它的形状；
 *   ③ 判据本体（`app/services/shutdown-incident.ts`）与 boot 选项定义（`boot.ts`）**一个字不动** ——
 *      本模块只做接线，不新增任何判定语义。
 *
 * 优先级：**显式入参 > 环境变量 > 缺省**（与既有配置面同口径）。
 *
 * 环境变量口径：
 *   - `STRATIX_HEARTBEAT_INTERVAL_MS`  心跳窗口（毫秒，正整数；认不出来 ⇒ 不配置 ⇒ 走缺省 30 秒）；
 *   - `STRATIX_SHUTDOWN_STALE_AFTER_MS` 心跳过期阈值（毫秒，正整数；缺省 90 秒）；
 *   - `STRATIX_SHUTDOWN_INCIDENT`        总开关（`1/true/yes/on` = 开；`0/false/no/off` = 关）。
 *
 * why 要有环境变量这一路：真机是 systemd 用户级服务（`node dist/stratix-gateway/index.js`），
 *   组合根的显式入参没人传 —— 只有环境变量能让部署方在不改代码的前提下调心跳窗口
 *   （与既有 `STRATIX_MCP_TOKEN` 等同一取向：运维旋钮走进程环境）。
 *
 * 认不出来的值 ⇒ **不配置**（保守：认不出来的值不许悄悄改变生产口径），并留一条告警。
 */

import { parseBooleanEnv } from './retained-workspace-reclaim-config';

/** 心跳窗口的环境变量键。 */
export const HEARTBEAT_INTERVAL_ENV_KEY = 'STRATIX_HEARTBEAT_INTERVAL_MS';
/** 心跳过期阈值的环境变量键。 */
export const STALE_AFTER_ENV_KEY = 'STRATIX_SHUTDOWN_STALE_AFTER_MS';
/** 总开关的环境变量键。 */
export const SHUTDOWN_INCIDENT_ENABLED_ENV_KEY = 'STRATIX_SHUTDOWN_INCIDENT';

/**
 * 停机事故件的配置面（与 `boot.ts` 的选项块同形状 —— 两份定义逐字段一致，
 * 形状漂移由接线处的 TypeScript 编译期兜住）。
 */
export interface ShutdownIncidentConfig {
  /** 完全不装这个面（嵌入式 / 单测用）；缺省 = 装。 */
  readonly enabled?: boolean;
  /** 心跳窗口（毫秒）；缺省 30 秒。 */
  readonly heartbeatIntervalMs?: number;
  /** 心跳过期阈值（毫秒）；缺省 90 秒。 */
  readonly staleAfterMs?: number;
}

/** 接线解析的入参。 */
export interface ResolveShutdownIncidentConfigInput {
  /** 组合根的显式配置（`GatewayServiceOptions.shutdownIncident`）。 */
  readonly config?: ShutdownIncidentConfig;
  /** 环境变量来源（进程环境；测试可注入）。 */
  readonly env?: Record<string, string | undefined>;
  /** 告警口（认不出来的环境变量值会留一条）。 */
  readonly logger?: (line: string) => void;
}

/**
 * 解析正整数毫秒值。
 *
 * 认不出来（非数字 / ≤ 0 / 非整数）⇒ undefined（= 没配），**不猜**：猜错会让心跳拍得过密
 *   （把数据目录写爆）或过疏（事故检不出来）。
 */
function parsePositiveMillis(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const value = raw.trim();
  if (value === '') return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed <= 0) return undefined;
  return parsed;
}

/**
 * 把配置面翻译成 boot 参数块。
 *
 * 返回 undefined = **一个键都不传** ⇒ boot 走既有缺省（心跳窗口 30 秒 / 过期阈值 90 秒 / 装着）。
 *
 * 优先级：**显式入参 > 环境变量**（显式入参是「这次启动就按这个来」，环境变量是部署面默认）。
 */
export function resolveShutdownIncidentConfig(
  input: ResolveShutdownIncidentConfigInput,
): ShutdownIncidentConfig | undefined {
  const config = input.config;
  const env = input.env ?? {};
  const logger = input.logger ?? ((): void => undefined);

  const rawInterval = env[HEARTBEAT_INTERVAL_ENV_KEY];
  const envInterval = parsePositiveMillis(rawInterval);
  if (rawInterval !== undefined && envInterval === undefined) {
    logger(
      `[shutdown-incident-config] ${HEARTBEAT_INTERVAL_ENV_KEY} 的值认不出来（${JSON.stringify(rawInterval)}）` +
        ' ⇒ 按「没配置」处理（心跳窗口仍走缺省）',
    );
  }
  const rawStale = env[STALE_AFTER_ENV_KEY];
  const envStale = parsePositiveMillis(rawStale);
  if (rawStale !== undefined && envStale === undefined) {
    logger(
      `[shutdown-incident-config] ${STALE_AFTER_ENV_KEY} 的值认不出来（${JSON.stringify(rawStale)}）` +
        ' ⇒ 按「没配置」处理（过期阈值仍走缺省）',
    );
  }
  const rawEnabled = env[SHUTDOWN_INCIDENT_ENABLED_ENV_KEY];
  const envEnabled = parseBooleanEnv(rawEnabled);
  if (rawEnabled !== undefined && envEnabled === undefined) {
    logger(
      `[shutdown-incident-config] ${SHUTDOWN_INCIDENT_ENABLED_ENV_KEY} 的值认不出来（${JSON.stringify(rawEnabled)}）` +
        ' ⇒ 按「没配置」处理（事故件面仍装着）',
    );
  }

  const heartbeatIntervalMs =
    config?.heartbeatIntervalMs !== undefined ? config.heartbeatIntervalMs : envInterval;
  const staleAfterMs = config?.staleAfterMs !== undefined ? config.staleAfterMs : envStale;
  const enabled = config?.enabled !== undefined ? config.enabled : envEnabled;

  const resolved: ShutdownIncidentConfig = {
    ...(enabled !== undefined ? { enabled } : {}),
    ...(heartbeatIntervalMs !== undefined ? { heartbeatIntervalMs } : {}),
    ...(staleAfterMs !== undefined ? { staleAfterMs } : {}),
  };
  // 一个键都没有 ⇒ 返回 undefined（组合根据此**不传**该配置块）⇒ boot 走既有缺省。
  return Object.keys(resolved).length > 0 ? resolved : undefined;
}
