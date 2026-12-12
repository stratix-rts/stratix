/**
 * 文件职责：角色显示名的纯函数裁决面。新建与改名共用同一份人格名规则；
 * 不读状态、不碰 store / bus、不抛异常，重名等名册相关判断仍由 manager 负责。
 */

import { MAX_CHARACTER_NAME_LEN } from '../types';

/** 各池 worker 的模型或 CLI 通道名；这些标识描述执行后端，不是人格局名。 */
export const MODEL_CLI_NAME_ROOTS = [
  'kimi',
  'glm',
  'gpt',
  'qwen',
  'minimax',
  'dsh',
  'claude',
  'deepseek',
  'gemini',
  'llama',
  'mistral',
  'openclaw',
  'cc',
] as const;

/** 能力评价或临时占位词；统一按大小写不敏感子串拒绝，不为英文单词另设边界例外。 */
export const CAPABILITY_PLACEHOLDER_WORDS = [
  '最强',
  '最快',
  '专用',
  '测试',
  '临时',
  'backup',
  'test',
  'dev',
  'draft',
] as const;

export type CharacterNameErrorCode =
  | 'empty-name'
  | 'name-too-long'
  | 'model-or-cli-name'
  | 'capability-or-placeholder'
  | 'model-pattern';

export type CharacterNameValidation =
  | { readonly ok: true; readonly name: string }
  | { readonly ok: false; readonly code: CharacterNameErrorCode };

/** v2 / 4.5 / 35b 三类版本号或参数规模片段，按大小写不敏感子串处理。 */
const VERSION_FRAGMENT = /v\d+|\d+\.\d+|\d+b\b/i;

/** 至多 6 码元的纯 ASCII 大写型号缩写；允许数字与常见分隔符，但至少要有一个大写字母。 */
const UPPERCASE_MODEL_ABBREVIATION = /^(?=.*[A-Z])[A-Z0-9._-]{1,6}$/;

export function validateCharacterName(raw: unknown): CharacterNameValidation {
  if (typeof raw !== 'string') return { ok: false, code: 'empty-name' };
  const name = raw.trim();
  if (name.length === 0) return { ok: false, code: 'empty-name' };
  if (Array.from(name).length > MAX_CHARACTER_NAME_LEN) {
    return { ok: false, code: 'name-too-long' };
  }

  const lowerName = name.toLowerCase();
  if (MODEL_CLI_NAME_ROOTS.some((root) => lowerName.includes(root))) {
    return { ok: false, code: 'model-or-cli-name' };
  }
  if (CAPABILITY_PLACEHOLDER_WORDS.some((word) => lowerName.includes(word.toLowerCase()))) {
    return { ok: false, code: 'capability-or-placeholder' };
  }
  if (VERSION_FRAGMENT.test(name) || UPPERCASE_MODEL_ABBREVIATION.test(name)) {
    return { ok: false, code: 'model-pattern' };
  }
  return { ok: true, name };
}
