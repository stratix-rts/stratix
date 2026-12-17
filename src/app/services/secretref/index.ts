/**
 * 文件职责：**SecretRef 模块的对外出口**（@since task_1797532214727_9 · AGENT-COMPAT §8 P1-2）。
 *
 * 模块分层（自底向上）：
 *   types.ts      词汇表（SecretRef 判别联合 / 错误码 / 结果形状）—— 纯类型
 *   parse.ts      形状解析（配置文本 ⇒ 合法引用）—— 纯函数
 *   target-env.ts 通道名推导（值送到哪个环境变量）—— 纯函数
 *   store.ts      后端注册表（可插拔）+ libsecret 后端 —— 纯逻辑
 *   node-io.ts    node 侧 IO 零件（读盘 / 跑命令）—— 生产实现
 *   resolve.ts    解析服务（按 kind 取值）—— 纯逻辑 + 注入
 *   node.ts       生产装配面（把 IO 零件与解析服务接起来）
 *   store-registration.ts 后端可用性探测 + 注册（组合根那一把）—— 纯逻辑 + 注入
 *
 * 禁止事项：
 *   1. 让调用方直接 import 内部文件 —— 出口只有一个；
 *   2. 在这里做业务判断 —— 这里只做转发。
 *
 * @since task_1797532214727_9
 */

export {
  SECRET_ENV_NAME_RE,
  SECRET_REF_KINDS,
  parseSecretRef,
  type SecretRefParseResult,
} from './parse';

export {
  resolveSecretRef,
  DEFAULT_SECRET_EXEC_TIMEOUT_MS,
  MAX_SECRET_EXEC_TIMEOUT_MS,
  type SecretRefResolverDeps,
} from './resolve';

export {
  createLibsecretStoreProvider,
  createSecretStoreRegistry,
  defaultSecretStoreRegistry,
  LIBSECRET_DEFAULT_TIMEOUT_MS,
  LIBSECRET_LOOKUP_COMMAND,
  LIBSECRET_STORE_PROVIDER_ID,
  type LibsecretExecRunner,
  type SecretStoreProvider,
  type SecretStoreRegistry,
} from './store';

export {
  SECRET_TARGET_ENV_PREFIX,
  secretRefTargetEnv,
} from './target-env';

export {
  createNodeSecretExecRunner,
  createNodeSecretExecRunnerSync,
  readSecretTextFile,
  MAX_SECRET_OUTPUT_BYTES,
} from './node-io';

export {
  createLibsecretAvailabilityProbe,
  formatSecretStoreRegistrationLine,
  registerSecretStoreProviders,
  LIBSECRET_PROBE_ARGS,
  LIBSECRET_PROBE_TIMEOUT_MS,
  type SecretStoreProbe,
  type SecretStoreProbeOutcome,
  type SecretStoreProbeReason,
  type SecretStoreRegistrationOptions,
  type SecretStoreRegistrationOutcome,
  type SecretStoreRegistrationReason,
} from './store-registration';

export {
  createNodeLibsecretStoreProvider,
  createNodeSecretRefDeps,
  resolveSecretRefNode,
} from './node';

export type {
  EnvSecretRef,
  ExecSecretRef,
  FileSecretRef,
  SecretRef,
  SecretRefError,
  SecretRefErrorCode,
  SecretRefExecRequest,
  SecretRefExecResult,
  SecretRefKind,
  SecretRefResolution,
  StoreSecretRef,
} from './types';
