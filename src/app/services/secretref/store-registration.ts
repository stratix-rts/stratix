/**
 * 文件职责：**凭据存储后端的可用性探测与注册**（@since task_1797546394637_3）。
 *
 * ============ 这一层解决什么 ============
 * `store` 形状的凭据来自**系统级钥匙串**（Linux libsecret / Secret Service）——
 *   这类后端**不一定在**：没装 libsecret、没开 d-bus、图形会话外的进程拿不到 Secret Service。
 *   注册表（store.ts）与 libsecret 后端工厂（store.ts）都在，但**组合根不注册 ⇒ 生产上永远是
 *   `capability_unavailable`**（能力确实还没接）。
 *   本模块补上这段：**探测 → 可用才注册 → 不可用就如实说不可用**。
 *
 * ============ 探测口径（本机实测，2026-12-18）============
 * 派单给的口径是「跑一次轻探测，如 `--version`」。实测 `secret-tool --version` 的行为：
 *   **退出码是 2**（打印用法、不是 0）—— 连 `--help` / 无参数 / `lookup` 缺参数也都是 2。
 *   ⇒ 「退出码必须为 0」的判据在本机**恒为不可用**，会把一个**在位的后端**判成缺失。
 *   ⇒ 本实现的判据是「**跑起来过没有**」：
 *       - 有退出码（含非 0）⇒ 二进制在位且可执行 ⇒ 后端可用；
 *       - 没有退出码（压根没起来：没有这个可执行文件 / 不可执行）⇒ 后端不可用；
 *       - 超时（被信号杀掉）⇒ 不可用（不悬挂）。
 *   诚实边界：这条探测只证明「**libsecret 这个工具**在位且可执行」；
 *     **Secret Service（钥匙串守护进程）能不能连上，只有真正取值时才知道** ——
 *     那时由后端自己如实报（store.ts 的 provider 报 not_found / 后端不可用），本模块不猜。
 *
 * ============ 红线 ============
 *   - 探测的 stdout / stderr **绝不**进日志（内容可能是凭据，也可能是无关的用法文本）；
 *   - 探测**不经 shell**（spawnSync 的 `shell:false` 是缺省）；
 *   - 不可用 ⇒ **不注册**（保持 capability 缺失语义），**绝不**静默降级成 env / file。
 *
 * @since task_1797546394637_3
 */

import { createNodeLibsecretStoreProvider } from './node';
import { createNodeSecretExecRunnerSync } from './node-io';
import {
  defaultSecretStoreRegistry,
  LIBSECRET_LOOKUP_COMMAND,
  LIBSECRET_STORE_PROVIDER_ID,
  type SecretStoreProvider,
  type SecretStoreRegistry,
} from './store';
import type { SecretRefExecRequest, SecretRefExecResult } from './types';

/** 探测用的命令参数（`secret-tool --version`）—— 打印用法、**不碰钥匙串**。 */
export const LIBSECRET_PROBE_ARGS: readonly string[] = ['--version'];

/** 探测的超时（ms）—— 探测只 spawn 一个小二进制；超时就当不可用（不悬挂）。 */
export const LIBSECRET_PROBE_TIMEOUT_MS = 2000;

/** 探测结论的原因标签（进日志；**不含任何凭据值**）。 */
export type SecretStoreProbeReason =
  /** 跑起来了且退出码为 0。 */
  | 'ok'
  /** 跑起来了但退出码非 0（`secret-tool --version` 就是这样：退出码 2）⇒ 二进制在位。 */
  | 'nonzero_exit'
  /** 压根没起来（没有这个可执行文件 / 不可执行）⇒ 后端不在。 */
  | 'spawn_failed'
  /** 探测超时（被信号杀掉）⇒ 当不可用。 */
  | 'exec_timeout';

/** 一次探测的结论。 */
export interface SecretStoreProbeOutcome {
  /** 后端**在位**吗（可执行）。 */
  readonly available: boolean;
  /** 结论的原因标签。 */
  readonly reason: SecretStoreProbeReason;
}

/** 探测口（同步；缺省 = 真探测）。 */
export type SecretStoreProbe = () => SecretStoreProbeOutcome;

/**
 * 造 libsecret 的可用性探测口。
 *
 * @param exec 执行器（缺省 = node-io 的**同步**执行器；测试注入假执行器）。
 */
export function createLibsecretAvailabilityProbe(
  exec: (request: SecretRefExecRequest) => SecretRefExecResult = createNodeSecretExecRunnerSync()
): SecretStoreProbe {
  return (): SecretStoreProbeOutcome => {
    const outcome = exec({
      command: LIBSECRET_LOOKUP_COMMAND,
      args: [...LIBSECRET_PROBE_ARGS],
      timeoutMs: LIBSECRET_PROBE_TIMEOUT_MS,
    });
    if (outcome.ok) return { available: true, reason: 'ok' };
    if (outcome.code === 'exec_timeout') return { available: false, reason: 'exec_timeout' };
    // 判据 = **有没有退出码**（口径见文件头：secret-tool 的 --version 退出码是 2，不是 0）。
    if (outcome.exitCode === null) return { available: false, reason: 'spawn_failed' };
    return { available: true, reason: 'nonzero_exit' };
  };
}

/** 注册结论的原因。 */
export type SecretStoreRegistrationReason =
  /** 本次注册成功。 */
  | 'registered'
  /** 已经在注册表里（幂等：本次**没探测、没注册**）。 */
  | 'already_registered'
  /** 探测结论 = 后端不可用 ⇒ **没注册**。 */
  | 'probe_unavailable'
  /** 探测抛错 ⇒ **没注册**。 */
  | 'probe_failed';

/** 注册结论（可观察：组合根把它交出来 ⇒ 调用方能证明「注册了没、为什么」）。 */
export interface SecretStoreRegistrationOutcome {
  /** 注册表里**现在**有没有这个后端。 */
  readonly registered: boolean;
  /** 后端 id。 */
  readonly providerId: string;
  /** 结论的原因。 */
  readonly reason: SecretStoreRegistrationReason;
  /** 探测结论（`already_registered` 时为 null —— 那次**没探测**）。 */
  readonly probe: SecretStoreProbeOutcome | null;
  /** 探测抛错时的说明（**不含凭据值**：只是 spawn 失败的来由）。 */
  readonly detail?: string;
}

/** 注册的口（全部可注入 ⇒ 单测不碰系统钥匙串）。 */
export interface SecretStoreRegistrationOptions {
  /** 探测口（缺省 = 真探测：spawnSync 跑一次 `secret-tool --version`）。 */
  readonly probe?: SecretStoreProbe;
  /** 注册表（缺省 = 进程级 `defaultSecretStoreRegistry`）。 */
  readonly registry?: SecretStoreRegistry;
  /** 后端工厂（缺省 = 生产实现：接 node 执行器的 libsecret 后端）。 */
  readonly createProvider?: () => SecretStoreProvider;
}

/**
 * 探测并注册凭据存储后端（组合根那一把）。
 *
 * ============ 口径 ============
 *   - 探测可用 ⇒ 注册（**并设为缺省后端**）⇒ `store` 形状能取到值；
 *   - 探测不可用 / 探测抛错 ⇒ **不注册** ⇒ `store` 形状照旧报 `capability_unavailable`
 *     （**不猜、不静默降级**成 env / file）；
 *   - **幂等**：注册表按 id 存 ⇒ 已注册过就直接返回（**不重复探测、不重复注册**）。
 *
 * @param options 口（全可注入）。
 * @returns 注册结论（不抛错 —— 探测失败是**常态之一**，不是异常）。
 */
export function registerSecretStoreProviders(
  options: SecretStoreRegistrationOptions = {}
): SecretStoreRegistrationOutcome {
  const registry = options.registry ?? defaultSecretStoreRegistry;
  const providerId = LIBSECRET_STORE_PROVIDER_ID;

  // 幂等（进程级单例）：已注册 ⇒ 不重复探测、不重复注册（注册表按 id 存，重复注册也只是覆盖）。
  if (registry.get(providerId) !== undefined) {
    return {
      registered: true,
      providerId,
      reason: 'already_registered',
      probe: null,
    };
  }

  const probe = options.probe ?? createLibsecretAvailabilityProbe();
  let outcome: SecretStoreProbeOutcome;
  try {
    outcome = probe();
  } catch (error) {
    // 探测抛错 ⇒ 当不可用（**不注册**）：能力到底在不在，此时**不知道** ⇒ 如实说不知道。
    return {
      registered: false,
      providerId,
      reason: 'probe_failed',
      probe: { available: false, reason: 'spawn_failed' },
      detail: error instanceof Error ? error.message : String(error),
    };
  }

  if (!outcome.available) {
    return {
      registered: false,
      providerId,
      reason: 'probe_unavailable',
      probe: outcome,
    };
  }

  const provider = (options.createProvider ?? ((): SecretStoreProvider => createNodeLibsecretStoreProvider()))();
  registry.register(provider, { default: true });
  return {
    registered: true,
    providerId,
    reason: 'registered',
    probe: outcome,
  };
}

/**
 * 把注册结论写成**一行**结构化日志（组合根用；**不含凭据值、不含探测输出**）。
 *
 * @param outcome 注册结论。
 */
export function formatSecretStoreRegistrationLine(outcome: SecretStoreRegistrationOutcome): string {
  if (outcome.registered && outcome.reason === 'registered') {
    const why = outcome.probe?.reason ?? 'ok';
    return `SecretRef store 后端已注册：${outcome.providerId}（探测=${why}）`;
  }
  if (outcome.reason === 'already_registered') {
    return `SecretRef store 后端已注册：${outcome.providerId}（此前已注册，本次未重复注册）`;
  }
  const why = outcome.probe?.reason ?? 'unknown';
  const detail = outcome.detail !== undefined ? `；${outcome.detail}` : '';
  return `SecretRef store 后端未注册：${outcome.providerId}（capability 缺失：探测=${why}${detail}）`;
}
