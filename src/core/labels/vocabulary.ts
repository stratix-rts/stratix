/**
 * 文件职责：受控标签词表（调度代码化 A0）—— 标签形式、解析、校验、起始词表与增删的**纯函数**。
 * 输入：标签字符串 / 词表 / 待校验的标签清单 / 引用计数端口。
 * 输出：解析结果、校验结论、新词表（不改入参）。
 * 禁止事项：
 *   1. IO —— core 零 IO：词表的落盘在 app 层（`src/app/services/persistence/label-store.ts`）；
 *   2. 认识 MCP 信封 —— 这里只回结论（code + 事实），翻译成 `McpToolError` 是工具层的事
 *      （core 的拒绝码与 MCP 错误码是两套词表，只有 `unknown_label` 同名）；
 *   3. 悄悄放宽标签形式 —— 大小写、空白、多余冒号一律不合法（静默 trim 会把拼错的标签洗成另一个）；
 *   4. 原地改词表 —— 增删都返回新对象（调用方「先算后存」，任何一步被拒时磁盘一个字都不动）。
 *
 * 设计背景：research/designs-2026-12-09/sac/DESIGN.md §4.3、§5.1。
 *   标签形式 `<命名空间>:<名字>`；命名空间四种：kind / lang / domain / skill；名字 `[a-z0-9-]+`。
 *   任务要什么、worker 擅长什么，都只能取自这份受控词表 —— 不在词表里的标签一律拒收。
 */

/** 四种命名空间（顺序即清单输出顺序：kind → lang → domain → skill）。 */
export const LABEL_NAMESPACES = ['kind', 'lang', 'domain', 'skill'] as const;

export type LabelNamespace = (typeof LABEL_NAMESPACES)[number];

/** 一个解析后的标签。 */
export interface Label {
  readonly namespace: LabelNamespace;
  readonly name: string;
}

/** 受控词表：每个命名空间各自的名字清单（已去重、按码位序；缺键按空清单处理）。 */
export type LabelVocabulary = Readonly<Record<LabelNamespace, readonly string[]>>;

/** 单个命名空间最多收多少个名字（词表文件体积有界；到了上限再加 ⇒ `label_capacity_exceeded`）。 */
export const MAX_LABELS_PER_NAMESPACE = 128;

const NAMESPACE_PATTERN = LABEL_NAMESPACES.join('|');
const LABEL_PATTERN = new RegExp(`^(${NAMESPACE_PATTERN}):([a-z0-9-]+)$`);
const LABEL_NAME_PATTERN = /^[a-z0-9-]+$/;

/** 码位序比较（不用 localeCompare：locale 相关排序跨环境不稳定）。 */
function compareByName(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * 解析一个标签字符串：`<命名空间>:<名字>`。
 * 不合法返回 null（不猜、不 trim、不改大小写）。
 */
export function parseLabel(raw: string): Label | null {
  if (typeof raw !== 'string') return null;
  const matched = LABEL_PATTERN.exec(raw);
  if (!matched) return null;
  return { namespace: matched[1] as LabelNamespace, name: matched[2] as string };
}

/** 是不是一个形式合法的标签（只查形状，不查词表 —— 词表里有没有用 `hasLabel`）。 */
export function isLabel(raw: string): boolean {
  return parseLabel(raw) !== null;
}

/** 标签的字符串形式（`parseLabel` 的逆运算）。 */
export function formatLabel(label: Label): string {
  return `${label.namespace}:${label.name}`;
}

/** 四个命名空间都是空清单的词表。 */
export function emptyVocabulary(): LabelVocabulary {
  return { kind: [], lang: [], domain: [], skill: [] };
}

/**
 * 归一：丢掉不合法与重复的名字，每个命名空间按码位序排好。
 * why 丢而不是拒：它是「读进来的一道筛」（落盘文件、手工编辑、跨版本旧文件都经这里）——
 *   形状不对的名字留在词表里只会让下游每用一次判一次。
 */
export function normalizeVocabulary(vocabulary: LabelVocabulary | null | undefined): LabelVocabulary {
  const next: Record<LabelNamespace, string[]> = { kind: [], lang: [], domain: [], skill: [] };
  for (const namespace of LABEL_NAMESPACES) {
    const names = vocabulary?.[namespace] ?? [];
    const seen = new Set<string>();
    const valid: string[] = [];
    for (const name of names) {
      if (typeof name !== 'string' || !LABEL_NAME_PATTERN.test(name) || seen.has(name)) continue;
      seen.add(name);
      valid.push(name);
    }
    next[namespace] = valid.sort(compareByName);
  }
  return next;
}

/** 词表里的全部标签（命名空间顺序 → 名字码位序；同一份词表两次读到的顺序必须一致）。 */
export function listLabels(vocabulary: LabelVocabulary): string[] {
  return LABEL_NAMESPACES.flatMap((namespace) =>
    (vocabulary[namespace] ?? []).map((name) => `${namespace}:${name}`)
  );
}

/** 词表里有没有这个标签（形式不合法 ⇒ false）。 */
export function hasLabel(vocabulary: LabelVocabulary, label: string): boolean {
  const parsed = parseLabel(label);
  if (!parsed) return false;
  return (vocabulary[parsed.namespace] ?? []).includes(parsed.name);
}

/** 词表里一共多少个标签。 */
export function countLabels(vocabulary: LabelVocabulary): number {
  return LABEL_NAMESPACES.reduce((total, namespace) => total + (vocabulary[namespace] ?? []).length, 0);
}

/**
 * 起始词表（DESIGN.md 附录 A「起始词表」）。
 * 它是内置基线，不是「从磁盘读出来的」：落盘文件不存在时 store 以它为起点（见 label-store.ts）。
 * 已归一（去重、码位序）；引用它的地方只读不写 —— 要一份可改的用 `createInitialVocabulary()`。
 */
export const INITIAL_LABEL_VOCABULARY: LabelVocabulary = normalizeVocabulary({
  kind: ['bugfix', 'tests', 'docs', 'ui-tweak', 'feature', 'evidence', 'review', 'integration', 'release-verify'],
  lang: ['ts', 'python', 'css'],
  domain: ['hud', 'gateway', 'engine', 'mcp', 'docs'],
  skill: ['review', 'integration', 'release', 'vision'],
});

/** 起始词表的一份新拷贝（每次调用都是新对象，调用方改不到常量）。 */
export function createInitialVocabulary(): LabelVocabulary {
  return normalizeVocabulary(INITIAL_LABEL_VOCABULARY);
}

/** 校验结论：要么全部在词表里，要么报出不在词表里的那几个（`code` 与 MCP 错误码同名）。 */
export type LabelValidation =
  | { readonly valid: true }
  | {
      readonly valid: false;
      readonly code: 'unknown_label';
      /** 不在词表里的标签（保持调用方给的顺序，已去重）。
       *  形式不合法的标签也在这里 —— 它们同样「不在词表里」，且加不进去（加标签先过形状）。 */
      readonly unknown: readonly string[];
    };

/**
 * 校验一组标签是否都在词表里。
 * 任务入队、画像声明标签都走它：不在词表的回 `unknown_label` 并列出是哪些（DESIGN.md §5.1）。
 */
export function validateLabels(
  vocabulary: LabelVocabulary,
  labels: readonly string[]
): LabelValidation {
  const unknown: string[] = [];
  for (const label of labels) {
    if (hasLabel(vocabulary, label)) continue;
    if (!unknown.includes(label)) unknown.push(label);
  }
  return unknown.length === 0 ? { valid: true } : { valid: false, code: 'unknown_label', unknown };
}

/** 一个标签被引用了多少次：`tasks` = 带这个标签的任务数，`profiles` = 带这个标签的画像数。 */
export interface LabelReferenceCount {
  readonly tasks: number;
  readonly profiles: number;
}

/** 引用计数端口：移除标签前查「还有没有人用」（由后续切片接真实计数）。 */
export type LabelReferenceCounter = (label: string) => LabelReferenceCount;

/**
 * 引用计数的缺省实现：恒回 0（SAC A0 —— 任务字段与画像引用由后续切片接上）。
 * why 先给缺省：A0 只做数据与工具，任务记录（A1）还没带标签，没有真实计数可查；
 *   端口先立在这里，组合根把真实实现注入到 `McpHost.countLabelReferences` 即可生效，工具层不用改。
 */
export const noLabelReferences: LabelReferenceCounter = (): LabelReferenceCount => ({
  tasks: 0,
  profiles: 0,
});

/** 词表增删的拒绝码（core 侧词表；工具层把它翻译成 MCP 错误码）。 */
export type LabelEditFailureCode =
  /** 形式不合法（命名空间 / 名字不符）。 */
  | 'invalid_label'
  /** 要加的标签已经在词表里。 */
  | 'duplicate_label'
  /** 这个命名空间已到上限。 */
  | 'label_capacity_exceeded'
  /** 要移除的标签不在词表里。 */
  | 'unknown_label'
  /** 要移除的标签仍有引用（任务 / 画像）。 */
  | 'label_in_use';

export type LabelEditResult =
  | { readonly ok: true; readonly vocabulary: LabelVocabulary }
  | {
      readonly ok: false;
      readonly code: LabelEditFailureCode;
      /** 被拒的那个标签（原样回显）。 */
      readonly label: string;
      /** 面向人的一句话（可直接转述）。 */
      readonly message: string;
      /** 仅 `label_in_use`：引用计数。 */
      readonly references?: LabelReferenceCount;
    };

function withNamespace(
  vocabulary: LabelVocabulary,
  namespace: LabelNamespace,
  names: string[]
): LabelVocabulary {
  return { ...vocabulary, [namespace]: names };
}

function describeLabelForm(): string {
  return '形式必须是 <命名空间>:<名字>，命名空间只能是 kind / lang / domain / skill，名字只能是小写字母、数字、连字符';
}

/**
 * 往词表里加一个标签。已在词表里 ⇒ 拒（`duplicate_label`）—— 重复的写调用不产生第二个实体，
 * 要么第一次生效、要么明确被拒，不静默当成成功。
 */
export function addLabel(vocabulary: LabelVocabulary, raw: string): LabelEditResult {
  const label = parseLabel(raw);
  if (!label) {
    return {
      ok: false,
      code: 'invalid_label',
      label: raw,
      message: `「${raw}」不是合法标签：${describeLabelForm()}`,
    };
  }
  const names = vocabulary[label.namespace] ?? [];
  if (names.includes(label.name)) {
    return {
      ok: false,
      code: 'duplicate_label',
      label: raw,
      message: `标签「${raw}」已在词表里`,
    };
  }
  if (names.length >= MAX_LABELS_PER_NAMESPACE) {
    return {
      ok: false,
      code: 'label_capacity_exceeded',
      label: raw,
      message: `命名空间「${label.namespace}」已有 ${names.length} 个标签，到了上限（${MAX_LABELS_PER_NAMESPACE}）`,
    };
  }
  return {
    ok: true,
    vocabulary: withNamespace(vocabulary, label.namespace, [...names, label.name].sort(compareByName)),
  };
}

/**
 * 从词表里移除一个标签。移除前先查引用计数：还有任务或画像在用它 ⇒ 拒（`label_in_use`）——
 * 移掉一个在用的标签，那些任务 / 画像上的标签就成了词表查不到的悬空引用。
 */
export function removeLabel(
  vocabulary: LabelVocabulary,
  raw: string,
  countReferences: LabelReferenceCounter
): LabelEditResult {
  const label = parseLabel(raw);
  if (!label) {
    return {
      ok: false,
      code: 'invalid_label',
      label: raw,
      message: `「${raw}」不是合法标签：${describeLabelForm()}`,
    };
  }
  const names = vocabulary[label.namespace] ?? [];
  if (!names.includes(label.name)) {
    return {
      ok: false,
      code: 'unknown_label',
      label: raw,
      message: `标签「${raw}」不在词表里`,
    };
  }
  const references = countReferences(raw);
  if (references.tasks > 0 || references.profiles > 0) {
    return {
      ok: false,
      code: 'label_in_use',
      label: raw,
      message: `标签「${raw}」仍被 ${references.tasks} 条任务、${references.profiles} 份画像引用，不能移除`,
      references: { tasks: references.tasks, profiles: references.profiles },
    };
  }
  return {
    ok: true,
    vocabulary: withNamespace(
      vocabulary,
      label.namespace,
      (vocabulary[label.namespace] ?? []).filter((name) => name !== label.name)
    ),
  };
}
