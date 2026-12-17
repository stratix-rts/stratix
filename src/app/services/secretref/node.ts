/**
 * 文件职责：**SecretRef 的生产装配面**（@since task_1797532214727_9 · AGENT-COMPAT §8 P1-2）——
 *   把 node 侧的 IO 零件（node-io.ts）与解析服务（resolve.ts）接起来，给调用方一个现成的口。
 *
 * 为什么单独成文件：解析逻辑（resolve.ts）与真 IO（node-io.ts）都不该知道「生产怎么装配」；
 *   这一层只做接线，并给组合根（service/boot.ts）留一个注册 libsecret 后端的口。
 *
 * @since task_1797532214727_9
 */

import { createNodeSecretExecRunner, readSecretTextFile } from './node-io';
import { resolveSecretRef, type SecretRefResolverDeps } from './resolve';
import { createLibsecretStoreProvider, type SecretStoreProvider } from './store';
import type { SecretRef, SecretRefResolution } from './types';

/**
 * 造 node 侧的解析依赖面（生产路径）。
 * @param overrides 覆盖项（测试可注入假读盘 / 假执行器 / 假注册表）。
 */
export function createNodeSecretRefDeps(
  overrides: Partial<SecretRefResolverDeps> = {}
): SecretRefResolverDeps {
  return {
    readTextFile: readSecretTextFile,
    execCommand: createNodeSecretExecRunner(),
    ...overrides,
  };
}

/**
 * 用 node 侧依赖解析一个 SecretRef（生产路径的便捷口）。
 * @param ref 引用。
 * @param overrides 依赖覆盖（测试用）。
 */
export async function resolveSecretRefNode(
  ref: SecretRef,
  overrides: Partial<SecretRefResolverDeps> = {}
): Promise<SecretRefResolution> {
  return resolveSecretRef(ref, createNodeSecretRefDeps(overrides));
}

/** 造一个接在 node 执行器上的 libsecret 后端（**要显式注册**才生效）。 */
export function createNodeLibsecretStoreProvider(
  options: { readonly timeoutMs?: number } = {}
): SecretStoreProvider {
  const exec = createNodeSecretExecRunner();
  return createLibsecretStoreProvider({
    exec: (request) => exec(request),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
  });
}
