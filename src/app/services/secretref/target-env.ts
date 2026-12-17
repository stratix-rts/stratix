/**
 * 文件职责：**SecretRef 的「通道名」推导**（@since task_1797532214727_9 · AGENT-COMPAT §8 P1-2）——
 *   回答一个问题：这个引用取到的值，要**注入子进程的哪个环境变量**？
 *
 * ============ 为什么要「通道名」这一层============
 * `file` / `exec` / `store` 三类的值**不在进程环境里**（不在文件里、不在钥匙串里），
 *   而 dsh 这类 CLI 只认「从环境变量读凭据」⇒ 必须有人把值**搬进**子进程的环境。
 *   搬的过程只有一个出口：**子进程环境变量**（这是 AGENT-COMPAT P1-2 允许的最小通道）。
 *   于是「值从哪来」（SecretRef）与「值送到哪」（通道名）是两件事，本文件只管后者。
 *
 * ============ 通道名的口径============
 *   - `env` 形状 ⇒ 通道名 = 变量名本身（值本来就在环境里 ⇒ **不需要搬**，零行为变更）。
 *   - 其余三类 ⇒ 优先用引用里显式写的 `targetEnv`；
 *     没写 ⇒ **合成**一个（`STRATIX_SECRET_<8 位十六进制>`）。
 *   why 合成而不是报错：合成名是**确定性**的（同一份引用永远得到同一个名字），
 *     ⇒ 覆盖层文件逐字节可复现、测试可断言；而显式 `targetEnv` 留给「必须用某个既定变量名」的部署。
 *   why 不用哈希库：FNV-1a 够用（只求「不同引用不同名」的弱区分），且不引依赖、不引 node 内置。
 *
 * @since task_1797532214727_9
 */

import type { SecretRef } from './types';

/** 合成通道名的前缀（环境变量名 ⇒ 大写字母 + 下划线）。 */
export const SECRET_TARGET_ENV_PREFIX = 'STRATIX_SECRET_';

/**
 * FNV-1a 32 位哈希（十六进制、大写、固定 8 位）。
 * why 自己写：只要「弱区分 + 确定性」，不需要密码学强度，也不想为一个名字引依赖。
 */
function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).toUpperCase().padStart(8, '0');
}

/**
 * 引用的**规范序列化**（喂哈希用）。
 * why 要规范：同一份引用必须得到同一个通道名 ⇒ 键的顺序固定、内容逐字参与。
 */
function canonicalizeRef(ref: SecretRef): string {
  switch (ref.kind) {
    case 'env':
      return `env:${ref.name}`;
    case 'file':
      return `file:${ref.path}:${ref.targetEnv ?? ''}`;
    case 'exec':
      return `exec:${ref.command}:${(ref.args ?? []).join(' ')}:${ref.timeoutMs ?? ''}:${ref.targetEnv ?? ''}`;
    case 'store':
      return `store:${ref.provider ?? ''}:${ref.key}:${ref.targetEnv ?? ''}`;
    default:
      return 'unknown';
  }
}

/**
 * 这个引用取到的值要注入子进程的哪个环境变量。
 *
 * @param ref SecretRef 引用。
 * @returns 环境变量名（`env` 形状 ⇒ 变量名本身；其余 ⇒ 显式 `targetEnv` 或合成名）。
 */
export function secretRefTargetEnv(ref: SecretRef): string {
  if (ref.kind === 'env') return ref.name;
  if (ref.targetEnv !== undefined) return ref.targetEnv;
  return `${SECRET_TARGET_ENV_PREFIX}${fnv1aHex(canonicalizeRef(ref))}`;
}
