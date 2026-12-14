/**
 * 文件职责：**人设倾向**的纯判据 —— 角色人设/标签 → 任务类型标签的倾向分与排序。
 *   倾向只影响**选择顺序**，不构成硬门槛：工程型角色也能领创意单，只是排序靠后。
 * 输入：认领者画像（人设文本 + 画像标签，如 `kind:tests`）、任务标签（`labels.kind` / requires / excludes）。
 * 输出：任务类型标签、倾向分、排好序的候选（不排除任何一条）。
 * 禁止事项：
 *   1. 拿倾向当门槛 —— 本模块**永不**返回「不可领」；要挡人请走别处（如写范围互斥、依赖未满足）；
 *   2. 改认领的优先级语义 —— 优先级仍是第一排序键，倾向只在同优先级内改次序（创建时刻、id 兜底）；
 *   3. 猜人设 —— 画像拿不到就当零倾向（排在同优先级最后），不替角色编标签。
 *
 * 任务类型标签（域内词表）：dev（开发）/ test（测试）/ creative（创意）/ design（设计）/
 *   audio_video（音视频）/ research（调研）。
 *
 * @since task_1797240350850_1
 */

/** 任务类型标签词表。 */
export const TASK_TYPE_TAGS = [
  'dev',
  'test',
  'creative',
  'design',
  'audio_video',
  'research',
] as const;

export type TaskTypeTag = (typeof TASK_TYPE_TAGS)[number];

/** 任务类型 ↔ 关键词（中文标签与英文标签同表；匹配用「包含」）。 */
export interface TaskTypeKeywordRule {
  readonly taskType: TaskTypeTag;
  readonly keywords: readonly string[];
}

export const TASK_TYPE_KEYWORD_RULES: readonly TaskTypeKeywordRule[] = [
  {
    taskType: 'dev',
    keywords: [
      'dev', 'feat', 'feature', '实现', '开发', '工程', '重构', '性能', '架构', '接口',
      'backend', 'frontend', 'api', 'bugfix', '修复', '编码',
    ],
  },
  {
    taskType: 'test',
    keywords: [
      'test', '测试', '质量', '回归', '单测', '用例', 'qa', 'bug', '缺陷', '端到端', 'e2e',
      'review', '评审', '验收',
    ],
  },
  {
    taskType: 'creative',
    keywords: [
      'creative', '创意', '创作', '写作', '文案', '内容', '命名', '故事', '剧情', 'slogan',
    ],
  },
  {
    taskType: 'design',
    keywords: [
      'design', '设计', 'ui', 'ux', '视觉', '界面', '交互', '美术', '样式', '图标', '布局',
    ],
  },
  {
    taskType: 'audio_video',
    keywords: [
      'audio', 'video', '音视频', '视频', '音频', '配音', '剪辑', '动画', '多媒体', '播客', '音乐',
    ],
  },
  {
    taskType: 'research',
    keywords: [
      'research', '调研', '研究', '分析', '竞品', '报告', '调查', '取证', '评估', '情报',
    ],
  },
];

/** 人设文本里命中一个关键词的权重（命中即加分；多条命中累加）。 */
export const PERSONA_AFFINITY_KEYWORD_WEIGHT = 2;

/** 画像标签与任务类型同名时的权重（画像说 `kind:tests`、任务也是测试 ⇒ 强倾向）。 */
export const PERSONA_AFFINITY_TAG_WEIGHT = 3;

/** 一份认领者画像：人设文本（自由文本）+ 画像标签（受控词表标签，如 `kind:tests`）。 */
export interface AffinityProfile {
  /** 角色人设提示词（CharacterView.persona 那一类自由文本）。 */
  readonly personaText?: string | null;
  /** 画像标签（`kind:` / `lang:` / `domain:` / `skill:` 形状或裸名）。 */
  readonly tags?: readonly string[] | null;
}

/** 空画像（拿不到人设时的缺省：零倾向，不猜）。 */
export const EMPTY_AFFINITY_PROFILE: AffinityProfile = { personaText: '', tags: [] };

/**
 * 从一串标签里认出任务类型（去重、保序）。
 * 认不出就空数组 —— 零倾向，不是「不可领」。
 */
export function taskTypeTagsOf(tags: readonly string[]): TaskTypeTag[] {
  const found: TaskTypeTag[] = [];
  for (const rule of TASK_TYPE_KEYWORD_RULES) {
    const hit = tags.some((tag) => {
      const needle = tag.trim().toLowerCase();
      if (!needle) return false;
      // 标签形状 `<命名空间>:<名字>` ⇒ 只看名字段（`kind:tests` 里的 tests）。
      const bare = needle.includes(':') ? needle.slice(needle.indexOf(':') + 1) : needle;
      return rule.keywords.some(
        (keyword) => bare.includes(keyword.toLowerCase()) || needle.includes(keyword.toLowerCase()),
      );
    });
    if (hit) found.push(rule.taskType);
  }
  return found;
}

/**
 * 画像 → 任务类型的倾向分（越高越像）。
 * 规则：画像标签命中某类型 ⇒ 加 `PERSONA_AFFINITY_TAG_WEIGHT`；人设文本命中该类型的关键词 ⇒ 加
 * `PERSONA_AFFINITY_KEYWORD_WEIGHT`。画像为空 ⇒ 0 分（不编造人设）。
 */
export function affinityScore(
  profile: AffinityProfile,
  taskTypeTags: readonly TaskTypeTag[],
): number {
  if (taskTypeTags.length === 0) return 0;
  const text = (profile.personaText ?? '').toLowerCase();
  const tags = (profile.tags ?? []).map((tag) => tag.trim().toLowerCase()).filter((tag) => tag.length > 0);
  let score = 0;
  for (const rule of TASK_TYPE_KEYWORD_RULES) {
    if (!taskTypeTags.includes(rule.taskType)) continue;
    for (const keyword of rule.keywords) {
      const needle = keyword.toLowerCase();
      if (tags.some((tag) => tag.includes(needle) || (tag.includes(':') && tag.slice(tag.indexOf(':') + 1).includes(needle)))) {
        score += PERSONA_AFFINITY_TAG_WEIGHT;
      }
      if (text.includes(needle)) score += PERSONA_AFFINITY_KEYWORD_WEIGHT;
    }
  }
  return score;
}

/**
 * 人设文本 → 任务类型的倾向分（只要人设、不要标签时的窄口）。
 * 与 `affinityScore({ personaText, tags: [] }, types)` 同一口径。
 */
export function personaAffinityScore(
  personaText: string,
  taskTypeTags: readonly TaskTypeTag[],
): number {
  return affinityScore({ personaText, tags: [] }, taskTypeTags);
}

/** 一条候选任务的类型标签 + 倾向分。 */
export interface PersonaAffinity {
  readonly taskTypeTags: readonly TaskTypeTag[];
  readonly score: number;
}

/** 候选的标签来源（三种都吃，缺省全空）。 */
export interface PersonaAffinable {
  readonly id: string;
  /** 任务标签：字符串数组或带 kind 的对象都吃。 */
  readonly labels?: readonly string[] | { readonly kind?: string } | null;
  /** 显式声明的任务类型标签（优先）。 */
  readonly taskTypeTags?: readonly string[] | null;
  readonly createdAt?: number;
}

/** 取出候选身上的标签（显式类型标签 + labels.kind / labels 数组 / requires / excludes）。 */
export function affinityTagsOf(item: PersonaAffinable): string[] {
  const tags: string[] = [];
  for (const tag of item.taskTypeTags ?? []) tags.push(tag);
  const labels = item.labels;
  if (Array.isArray(labels)) {
    for (const tag of labels) if (typeof tag === 'string') tags.push(tag);
  } else if (labels && typeof labels === 'object') {
    const kind = (labels as { readonly kind?: string }).kind;
    if (typeof kind === 'string') tags.push(kind);
    for (const extra of ['requires', 'excludes'] as const) {
      const list = (labels as { readonly [key: string]: unknown })[extra];
      if (!Array.isArray(list)) continue;
      for (const tag of list) if (typeof tag === 'string') tags.push(tag);
    }
  }
  return tags;
}

/** 一条候选的倾向（类型标签 + 分）。 */
export function affinityOf(
  item: PersonaAffinable,
  profile: AffinityProfile,
): PersonaAffinity {
  const taskTypeTags = taskTypeTagsOf(affinityTagsOf(item));
  return { taskTypeTags, score: affinityScore(profile, taskTypeTags) };
}

/**
 * 倾向排序：**只改次序，不排除任何一条**。
 * 主键 = 优先级（缺省按给定的主键函数；不给则全等价）；
 * 次键 = 倾向分（高者在前）；再按创建时刻、id 兜底（同样输入 → 同样结果）。
 */
export function rankByPersonaAffinity<T extends PersonaAffinable>(
  items: readonly T[],
  profile: AffinityProfile,
  options?: {
    /** 主键：小的在前（返回数值即可；不给 = 全部等价，主键不参与排序）。 */
    readonly primaryRankOf?: (item: T) => number;
  },
): T[] {
  const primary = options?.primaryRankOf;
  return items
    .map((item, index) => ({ item, index, affinity: affinityOf(item, profile) }))
    .sort((left, right) => {
      if (primary) {
        const byPrimary = primary(left.item) - primary(right.item);
        if (byPrimary !== 0) return byPrimary;
      }
      if (left.affinity.score !== right.affinity.score) {
        return right.affinity.score - left.affinity.score;
      }
      const leftCreated = left.item.createdAt ?? 0;
      const rightCreated = right.item.createdAt ?? 0;
      if (leftCreated !== rightCreated) return leftCreated - rightCreated;
      if (left.item.id !== right.item.id) return left.item.id < right.item.id ? -1 : 1;
      return left.index - right.index;
    })
    .map((entry) => entry.item);
}
