/**
 * 文件职责：**SecretRef 的形状解析**（@since task_1797532214727_9 · AGENT-COMPAT §8 P1-2）——
 *   把「配置里写的东西」变成**合法的判别联合**，或给一句**不含凭据值**的拒绝理由。
 *
 * ============ 口径（为什么这么严）============
 * 1. **字符串 ⇒ `env` 形状**：`apiKeyEnv: "FOO"` 与 `apiKeyEnv: {kind:'env',name:'FOO'}` 等价
 *    （派单口径：「env 形状与现状逐字兼容：字符串 ⇒ 等价 {kind:'env',name}，零回退」）。
 * 2. **未知键一律拒**（点名那个键）：与端点配置解析同一条安全线 ——
 *    手滑把密钥写进引用对象（`{kind:'file', path:'x', apiKey:'sk-…'}`）必须在**配置处**被拒，
 *    而不是被静默忽略后让人以为「配上了」。
 * 3. **错误文案不回显取值**：文案会进日志 ⇒ 只说规则与字段名。
 * 4. **`targetEnv` 走环境变量名字符集**：它是子进程环境变量的名字，
 *    不是自由文本（自由文本会让「注入到哪个变量」变得不可预期）。
 *
 * @since task_1797532214727_9
 */

import type { SecretRef, SecretRefError, SecretRefKind } from './types';

/** 四个 kind（顺序即报错文案里的顺序）。 */
export const SECRET_REF_KINDS: readonly SecretRefKind[] = ['env', 'file', 'exec', 'store'];

/** 环境变量名字符集（与端点配置里 `apiKeyEnv` 的口径同族）。 */
export const SECRET_ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

/** 解析结果：要么给出引用，要么给一句**不含凭据值**的拒绝理由。 */
export type SecretRefParseResult =
  | { readonly ok: true; readonly ref: SecretRef }
  | { readonly ok: false; readonly error: SecretRefError };

/** 造一条失败结果（文案只说规则与字段名，绝不回显取值）。 */
function fail(message: string): SecretRefParseResult {
  return { ok: false, error: { code: 'invalid_ref', message } };
}

/**
 * 把一个键名洗成**可安全进日志**的形状（截断 + 去掉控制字符）。
 * why：未知键的名字本身会进错误文案 ⇒ 不能让它带控制字符 / 超长串撑爆日志行。
 */
function safeKey(key: string): string {
  const cleaned = key.replace(/[^\w.@-]/g, '?');
  return cleaned.length > 40 ? `${cleaned.slice(0, 40)}…` : cleaned;
}

/** 是不是「非空、没有控制字符」的字符串（控制字符会让路径 / 变量名不可预期）。 */
function isPlainText(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) return false;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    // 控制字符（C0 与 DEL）—— why 逐码查而不是用正则：正则里的控制字符类会触发
    //   ESLint 的 no-control-regex（那是一条**真的**该守的规矩：控制字符进日志会毁掉日志行）。
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

/** 取一个可选的非空字符串字段。 */
function optionalText(
  record: Record<string, unknown>,
  key: string
): { readonly ok: true; readonly value?: string } | { readonly ok: false; readonly error: string } {
  if (!(key in record)) return { ok: true };
  const value = record[key];
  if (!isPlainText(value)) return { ok: false, error: `字段「${key}」必须是非空字符串` };
  return { ok: true, value };
}

/** 取一个可选的正整数字段（超时）。 */
function optionalPositiveInteger(
  record: Record<string, unknown>,
  key: string
): { readonly ok: true; readonly value?: number } | { readonly ok: false; readonly error: string } {
  if (!(key in record)) return { ok: true };
  const value = record[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    return { ok: false, error: `字段「${key}」必须是正整数` };
  }
  return { ok: true, value };
}

/** 各 kind 允许出现的键（出现任何**其它**键 ⇒ 拒）。 */
const ALLOWED_KEYS: Readonly<Record<SecretRefKind, readonly string[]>> = {
  env: ['kind', 'name'],
  file: ['kind', 'path', 'targetEnv'],
  exec: ['kind', 'command', 'args', 'timeoutMs', 'targetEnv'],
  store: ['kind', 'key', 'provider', 'targetEnv'],
};

/**
 * 解析一个 SecretRef 引用。
 *
 * @param input 字符串（⇒ `env` 形状）或对象（四种 kind 之一）。
 * @returns 形状不合法 ⇒ `invalid_ref`（文案只说规则，不回显取值）。
 */
export function parseSecretRef(input: unknown): SecretRefParseResult {
  // —— 字符串 ⇒ env 形状（旧形状的等价写法）——
  if (typeof input === 'string') {
    if (!isPlainText(input)) return fail('SecretRef 字符串必须是非空文本（环境变量名）');
    return { ok: true, ref: { kind: 'env', name: input } };
  }
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return fail('SecretRef 必须是字符串（环境变量名）或对象（kind = env / file / exec / store）');
  }

  const record = input as Record<string, unknown>;
  const kind = record['kind'];
  if (typeof kind !== 'string' || !SECRET_REF_KINDS.includes(kind as SecretRefKind)) {
    return fail(`字段「kind」只能是 ${SECRET_REF_KINDS.join(' / ')}`);
  }
  const kindKey = kind as SecretRefKind;

  for (const key of Object.keys(record)) {
    if (!ALLOWED_KEYS[kindKey].includes(key)) {
      return fail(`未知字段「${safeKey(key)}」——SecretRef 不许带多余字段`);
    }
  }

  // —— targetEnv（可选）：子进程环境变量名 ——
  const targetEnv = optionalText(record, 'targetEnv');
  if (!targetEnv.ok) return fail(targetEnv.error);
  if (targetEnv.value !== undefined && !SECRET_ENV_NAME_RE.test(targetEnv.value)) {
    return fail('字段「targetEnv」不合法：必须是环境变量名（字母或下划线开头，只含字母数字下划线，长度 ≤128）');
  }

  switch (kindKey) {
    case 'env': {
      const name = record['name'];
      if (!isPlainText(name)) return fail('字段「name」必须是非空字符串（环境变量名）');
      return { ok: true, ref: { kind: 'env', name } };
    }
    case 'file': {
      const filePath = record['path'];
      if (!isPlainText(filePath)) return fail('字段「path」必须是非空字符串（文件路径）');
      return {
        ok: true,
        ref: {
          kind: 'file',
          path: filePath,
          ...(targetEnv.value !== undefined ? { targetEnv: targetEnv.value } : {}),
        },
      };
    }
    case 'exec': {
      const command = record['command'];
      if (!isPlainText(command)) return fail('字段「command」必须是非空字符串（要跑的命令）');
      let args: readonly string[] | undefined;
      if ('args' in record) {
        const raw = record['args'];
        if (!Array.isArray(raw) || raw.some((item) => typeof item !== 'string')) {
          return fail('字段「args」必须是字符串数组（逐个 argv 元素，不进 shell）');
        }
        args = raw as readonly string[];
      }
      const timeoutMs = optionalPositiveInteger(record, 'timeoutMs');
      if (!timeoutMs.ok) return fail(timeoutMs.error);
      return {
        ok: true,
        ref: {
          kind: 'exec',
          command,
          ...(args !== undefined ? { args } : {}),
          ...(timeoutMs.value !== undefined ? { timeoutMs: timeoutMs.value } : {}),
          ...(targetEnv.value !== undefined ? { targetEnv: targetEnv.value } : {}),
        },
      };
    }
    case 'store': {
      const key = record['key'];
      if (!isPlainText(key)) return fail('字段「key」必须是非空字符串（后端里的键）');
      const provider = optionalText(record, 'provider');
      if (!provider.ok) return fail(provider.error);
      return {
        ok: true,
        ref: {
          kind: 'store',
          key,
          ...(provider.value !== undefined ? { provider: provider.value } : {}),
          ...(targetEnv.value !== undefined ? { targetEnv: targetEnv.value } : {}),
        },
      };
    }
    default:
      return fail(`字段「kind」只能是 ${SECRET_REF_KINDS.join(' / ')}`);
  }
}
