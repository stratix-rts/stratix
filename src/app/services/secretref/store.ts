/**
 * 文件职责：**凭据存储后端的可插拔注册表**（@since task_1797532214727_9 · AGENT-COMPAT §8 P1-2）。
 *
 * ============ 为什么要「可插拔 + 能力缺失就报」============
 * `store` 形状的凭据来自**系统级钥匙串**（Linux libsecret / Secret Service 等）——
 *   这类后端**不一定在**：没装 libsecret、没开 d-bus、图形会话外的进程拿不到 Secret Service。
 *   口径（派单原文）：**能力不在就明确报「capability 缺失」，不猜、不静默降级**。
 *   ⇒ 缺后端时**不许**偷偷回落到「读文件」或「读某个环境变量」——
 *     静默降级会让「我以为用的是钥匙串」变成「其实用的是别的东西」，这是最坏的一种失败。
 *
 * ============ 注册表的两层============
 *   - `createSecretStoreRegistry()`：**实例化**注册表（测试与多租户场景用，天然隔离）。
 *   - `defaultSecretStoreRegistry`：**进程级**注册表 —— 组合根（service/boot.ts）在那里注册真后端。
 *     本仓当前**没有**组合根改动（不在本单写范围）⇒ 生产上 `store` 形状会明确报 capability 缺失
 *     （这是**如实**，不是缺陷：能力确实还没接）。
 *
 * @since task_1797532214727_9
 */

import type { SecretRefExecRequest, SecretRefExecResult, SecretRefResolution } from './types';

/**
 * 凭据存储后端（一个可插拔实现）。
 *
 * 契约：`get(key)` 返回**值**或**结构化错误**；
 *   **实现方也必须遵守「错误文案不回显凭据值」**（本仓的 libsecret 实现照此办）。
 */
export interface SecretStoreProvider {
  /** 后端 id（引用里 `provider` 字段按它取后端）。 */
  readonly id: string;
  /** 取一个键的值。 */
  get(key: string): Promise<SecretRefResolution>;
}

/** 注册表：按 id 存后端，另有一个「缺省后端」。 */
export interface SecretStoreRegistry {
  /** 注册一个后端；`options.default` 为真 ⇒ 它成为缺省后端（只允许一个）。 */
  register(provider: SecretStoreProvider, options?: { readonly default?: boolean }): void;
  /** 注销一个后端（按 id）。 */
  unregister(id: string): void;
  /**
   * 取后端。
   * @param id 后端 id；缺省 ⇒ 缺省后端。
   * @returns 找不到 ⇒ undefined（**调用方据此报 capability 缺失**，不许静默降级）。
   */
  get(id?: string): SecretStoreProvider | undefined;
  /** 已注册的后端 id 列表（排序后；诊断用）。 */
  list(): readonly string[];
}

/** 造一个空注册表。 */
export function createSecretStoreRegistry(): SecretStoreRegistry {
  const providers = new Map<string, SecretStoreProvider>();
  let defaultId: string | undefined;

  return {
    register(provider: SecretStoreProvider, options: { readonly default?: boolean } = {}): void {
      providers.set(provider.id, provider);
      if (options.default === true) defaultId = provider.id;
    },
    unregister(id: string): void {
      providers.delete(id);
      if (defaultId === id) defaultId = undefined;
    },
    get(id?: string): SecretStoreProvider | undefined {
      if (id === undefined) {
        if (defaultId !== undefined) return providers.get(defaultId);
        // 没有显式缺省 ⇒ 只注册了一个后端时用它（省掉「注册两次」的仪式感）。
        if (providers.size === 1) return [...providers.values()][0];
        return undefined;
      }
      return providers.get(id);
    },
    list(): readonly string[] {
      return [...providers.keys()].sort();
    },
  };
}

/** 进程级注册表（组合根注册真后端的地方）。 */
export const defaultSecretStoreRegistry: SecretStoreRegistry = createSecretStoreRegistry();

/** libsecret 后端的 id（引用里 `provider: 'libsecret'`）。 */
export const LIBSECRET_STORE_PROVIDER_ID = 'libsecret';

/** libsecret 取值用的命令（libsecret 的 `secret-tool`）。 */
export const LIBSECRET_LOOKUP_COMMAND = 'secret-tool';

/** libsecret 取值的缺省超时（ms）。 */
export const LIBSECRET_DEFAULT_TIMEOUT_MS = 5000;

/** libsecret 后端的可插拔执行器（测试注入假执行器 ⇒ 不真碰系统钥匙串）。 */
export type LibsecretExecRunner = (
  request: SecretRefExecRequest
) => Promise<SecretRefExecResult>;

/** 造 libsecret 后端（Linux 可选能力；**要显式注册**才生效）。 */
export function createLibsecretStoreProvider(
  options: {
    /** 执行器（缺省 = 生产实现，由 node.ts 注入）。 */
    readonly exec?: LibsecretExecRunner;
    /** 超时（ms）。 */
    readonly timeoutMs?: number;
  } = {}
): SecretStoreProvider {
  const timeoutMs = options.timeoutMs ?? LIBSECRET_DEFAULT_TIMEOUT_MS;
  return {
    id: LIBSECRET_STORE_PROVIDER_ID,
    async get(key: string): Promise<SecretRefResolution> {
      if (options.exec === undefined) {
        return {
          ok: false,
          error: {
            code: 'capability_unavailable',
            message: '凭据存储后端「libsecret」不可用（capability 缺失：本进程未装配执行器）',
          },
        };
      }
      const outcome = await options.exec({
        command: LIBSECRET_LOOKUP_COMMAND,
        args: ['lookup', 'service', key],
        timeoutMs,
      });
      if (!outcome.ok) {
        if (outcome.code === 'exec_timeout') {
          return {
            ok: false,
            error: {
              code: 'exec_timeout',
              message: `凭据存储后端「libsecret」取值超时（上限 ${timeoutMs}ms）`,
            },
          };
        }
        // libsecret 的 `secret-tool lookup` 找不到键时退出码非 0 ⇒ 这里一律按「没有这个键」报。
        return {
          ok: false,
          error: {
            code: 'not_found',
            message: '凭据存储后端「libsecret」里没有这个键（或后端不可用）',
          },
        };
      }
      const value = outcome.stdout.trim();
      if (value.length === 0) {
        return {
          ok: false,
          error: { code: 'empty_value', message: '凭据存储后端「libsecret」返回了空值' },
        };
      }
      return { ok: true, value };
    },
  };
}
