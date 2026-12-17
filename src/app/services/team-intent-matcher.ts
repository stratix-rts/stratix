/**
 * 文件职责：一句话建队③（M2 · mission_1797440650507_23，试锋）—— 意图匹配器。
 * 把一句人话归一化匹配 §2 四类建队模板之一，匹配不上就走**诚实兜底**
 * （不建队、返回结构化原因 + 建议），不硬猜。
 *
 * ============ 队形规格（mission_1797517259944_119 · R2）============
 * 模板定义不再只是标签：这里同时是**队形规格的事实源**（TEAM_TEMPLATE_SPECS）——
 * 每类模板的队形（角色位构成 / 规模）、模板特有护栏条目、任务约束句一次写全，
 * 预览服务按规格生成队形与护栏（不再自己编一套固定 4 人队）。
 * 四类规格互不相同（角色位构成与规模各不相同），护栏集合也互不相同。
 *
 * ============ 边界（合同）============
 * - **纯函数、零 IO、零写操作**：本文件只回答「这句话想按哪种模板建队」，
 *   不建角色、不立任务、不碰 core / bus —— 与 team-request-parser（人数/职责解析）
 *   和 team-plan（名册内执行计划）同域不同事，单一事实源各归各。
 * - **不硬猜**：句子里认不出模板信号 ⇒ `no-template-match`；一句话里认出**两类以上**
 *   模板信号且分不出主次 ⇒ `ambiguous-intent`。兜底一律给「为什么 + 下一步怎么说」，
 *   绝不替用户选一个模板糊弄过去（AGENT-LOOPS §3 反模式：不猜）。
 * - **有界**：输入长度钉上限（与 team-request-parser 同口径 200 码点），防长文撑爆。
 * - 术语按 docs/UBIQUITOUS-LANGUAGE.md：编排者=主控 character（lead）、工人=执行者
 *   （implementer，本链从名册选）、复核者=reviewer；确认建队=用户显式 confirm 后才写。
 */

import { TEAM_REQUEST_MAX_CODEPOINTS } from './team-request-parser';

/** 建队模板四类（AGENT-LOOPS §2）：按步骤来=顺序链 / 几件事一起干=并行 / 你看着分工=编排者-工人 / 做完自己改到通过=评估-优化自循环。 */
export type TeamTemplateId = 'step-by-step' | 'parallel' | 'orchestrator-workers' | 'evaluator-optimizer';

// ============================ 队形规格（模板定义的事实源） ============================

/** 队形里的角色位（与 TeamPreviewMember.role 同名同义）。 */
export type TeamRoleId = 'orchestrator' | 'worker' | 'reviewer';

/** 一类角色位的构成（几个这种位）。 */
export interface TeamTemplateSeat {
  readonly role: TeamRoleId;
  /** 角色中文标签（编排者 / 工人 / 复核者）。 */
  readonly roleLabel: string;
  /** 该角色位的个数。 */
  readonly count: number;
}

/**
 * 模板特有的护栏条目（键随模板不同 ⇒ 四类模板的护栏集合互不相同）。
 *
 * 为什么用「显式可选字段」而不是 Record<string, string|number>：
 *   字段名是契约的一部分（守卫要断言「四类护栏集合互不相同」），
 *   显式字段让「某模板到底带哪几条」在类型层就能看清，不靠字符串魔法。
 */
export interface TeamTemplateGuardrailExtras {
  /** 顺序链：串行门控（上一环节未过不得进入下一环节）。 */
  readonly chainGate?: string;
  /** 并行：同批并行人数上限（= 规格里的工人数）。 */
  readonly parallelBatchLimit?: number;
  /** 编排者-工人：派工策略。 */
  readonly dispatchPolicy?: string;
  /** 评估-优化：返修停止策略（达上限转副驾确认）。 */
  readonly reworkStopPolicy?: string;
}

/**
 * 模板的**队形规格** —— 「选模板 ⇒ 不同队形 + 不同护栏」的事实源（AGENT-LOOPS §2）。
 *
 * 为什么模板不再只是标签：四类模板的差别不在名字，而在**产出什么队伍、带什么护栏**。
 * 这里把每类模板的队形（角色位构成）、模板特有的护栏条目、任务约束句一次写全，
 * 预览服务只负责按规格生成，不再自己编一套常量队形。
 */
export interface TeamTemplateSpec {
  readonly template: TeamTemplateId;
  /** 模板的中文标签（§2 的人话；HUD 与兜底文案都用它）。 */
  readonly label: string;
  /** 队形规格：角色位构成（顺序即建档顺序：编排者位 → 工人位 → 复核者位）。 */
  readonly seats: readonly TeamTemplateSeat[];
  /** 队形规模（= 各角色位个数之和）。 */
  readonly size: number;
  /**
   * **可按用户指定人数伸缩**的角色位（null = 整队规模固定）。
   *
   * why 只有工人位可伸缩：编排者位与复核者位是模板语义的**固定对** ——
   *   编排者位（定步骤 / 派工 / 汇总）与复核者位（独立复核、不批自己）各只该有一个；
   *   用户改人数 ⇒ 改的是**干活的位**（工人位），不是把编排者位复制成两个编排者。
   * why 评估-优化模板整队固定：「一名工人实施 + 一名复核者独立评估」是**一对**——
   *   加工人会变成「多实施者 + 单复核者」，复核者无法独立覆盖每一份产出，
   *   实施与复核分离的语义被改写 ⇒ 不许硬改模板语义（该模板人数必须等于 2）。
   * why 顺序链的工人位可伸缩：顺序链的门控是「上一环节未过真实验证不进入下一环节」，
   *   并发度恒为 1（同一时刻只有一名工人在干活）⇒ 多一个工人位只是把链上的环节
   *   分给不同的人，链本身的语义没变。
   */
  readonly elasticSeatRole: TeamRoleId | null;
  /**
   * 队形说明（**随人数变**的那一份）。
   *
   * why 要它：summary 里写着「N 名工人执行」—— 人数一改，那句话就成假话。
   *   队形说明必须跟人数走（说明也是事实源的一部分），不许留在模板默认上。
   *   缺省（模板规模固定）⇒ 直接用 `summary` 原文。
   */
  readonly elasticSummary?: (workerCount: number) => string;
  /** 人话队形说明（进 persona 与 mission brief）。 */
  readonly summary: string;
  /** 模板特有的护栏条目（键随模板不同 ⇒ 四类模板的护栏集合互不相同）。 */
  readonly guardrailExtras: Readonly<TeamTemplateGuardrailExtras>;
  /** 停止条件追加句（与 §3.1 共有基句拼成该模板的停止条件）。 */
  readonly verificationNote: string;
  /** 模板特有的任务约束句（进 mission brief ⇒ plannedCommands 逐字随模板变化）。 */
  readonly constraint: string;
}

/** 编排者-工人队的工人数 N（§2「编排者 + N 工人」的最小完整取值）。 */
export const TEAM_WORKER_COUNT = 2;
/**
 * 并行队的同批工人数。
 *
 * why 是 N+1 而不是另造一个数：并行队没有编排者位，那个位置换成一个额外工人位
 *   （§1 Parallelization = 分片并行 + 汇总；汇总落在 mission 层）。
 */
export const TEAM_PARALLEL_WORKER_COUNT = TEAM_WORKER_COUNT + 1;

/** 四类模板的队形规格表（唯一事实源；模板 → 队形/护栏/约束）。 */
export const TEAM_TEMPLATE_SPECS: Readonly<Record<TeamTemplateId, TeamTemplateSpec>> = Object.freeze({
  /** 顺序链：一名编排者定步骤顺序 + 一名工人按链串行推进（单人链，不并行）。 */
  'step-by-step': Object.freeze({
    template: 'step-by-step',
    label: '按步骤来（顺序链）',
    seats: Object.freeze([
      Object.freeze({ role: 'orchestrator', roleLabel: '编排者', count: 1 }),
      Object.freeze({ role: 'worker', roleLabel: '工人', count: 1 }),
    ]),
    size: 2,
    elasticSeatRole: 'worker',
    // 说明随人数走（默认人数 1 时逐字等于 summary 原文）。
    elasticSummary: (workerCount: number): string => (
      workerCount === 1
        ? '顺序链：编排者定好步骤顺序，一名工人按链串行推进'
        : `顺序链：编排者定好步骤顺序，${workerCount} 名工人按链串行推进`
    ),
    summary: '顺序链：编排者定好步骤顺序，一名工人按链串行推进',
    guardrailExtras: Object.freeze({
      chainGate: '串行门控：上一环节真实验证通过才进入下一环节',
    }),
    verificationNote: '顺序链上，上一环节未过真实验证不得进入下一环节。',
    constraint: '按顺序链推进：同一时刻只有一名工人在干活，不得并行拉多条线',
  }),
  /** 并行：多工人同批并行，无编排者位、无复核者位（汇总落在 mission 层）。 */
  'parallel': Object.freeze({
    template: 'parallel',
    label: '几件事一起干（并行）',
    seats: Object.freeze([
      Object.freeze({ role: 'worker', roleLabel: '工人', count: TEAM_PARALLEL_WORKER_COUNT }),
    ]),
    size: TEAM_PARALLEL_WORKER_COUNT,
    elasticSeatRole: 'worker',
    elasticSummary: (workerCount: number): string => `并行：${workerCount} 名工人同批并行推进各自分片`,
    summary: `并行：${TEAM_PARALLEL_WORKER_COUNT} 名工人同批并行推进各自分片`,
    guardrailExtras: Object.freeze({
      parallelBatchLimit: TEAM_PARALLEL_WORKER_COUNT,
    }),
    verificationNote: '并行批里任一片未过真实验证，整批都不算完成。',
    constraint: '同批并行：各工人各领一片互不等待；任一片未过真实验证则整批不算完成',
  }),
  /** 编排者-工人：一名编排者按依赖动态派工 + N 名工人执行。 */
  'orchestrator-workers': Object.freeze({
    template: 'orchestrator-workers',
    label: '你看着分工（编排者-工人）',
    seats: Object.freeze([
      Object.freeze({ role: 'orchestrator', roleLabel: '编排者', count: 1 }),
      Object.freeze({ role: 'worker', roleLabel: '工人', count: TEAM_WORKER_COUNT }),
    ]),
    size: TEAM_WORKER_COUNT + 1,
    elasticSeatRole: 'worker',
    elasticSummary: (workerCount: number): string => `编排者-工人：一名编排者按依赖动态派工，${workerCount} 名工人执行`,
    summary: `编排者-工人：一名编排者按依赖动态派工，${TEAM_WORKER_COUNT} 名工人执行`,
    guardrailExtras: Object.freeze({
      dispatchPolicy: '编排者按依赖动态派工与汇总；同一工人同时只领一件活',
    }),
    verificationNote: '编排者汇总的结论也必须由真实验证支撑，不得凭成员自述放行。',
    constraint: '编排者按依赖动态派工与汇总；工人不自行改分工，越界变更由编排者确认',
  }),
  /** 评估-优化：一名工人实施 + 一名复核者独立评估，不通过带差异返修。 */
  'evaluator-optimizer': Object.freeze({
    template: 'evaluator-optimizer',
    label: '做完自己改到通过（评估-优化自循环）',
    seats: Object.freeze([
      Object.freeze({ role: 'worker', roleLabel: '工人', count: 1 }),
      Object.freeze({ role: 'reviewer', roleLabel: '复核者', count: 1 }),
    ]),
    size: 2,
    // 整队固定：不许伸缩（一名工人 + 一名复核者是一对，见 elasticSeatRole 的说明）。
    elasticSeatRole: null,
    summary: '评估-优化：一名工人实施、一名复核者独立评估，不通过带差异返修',
    guardrailExtras: Object.freeze({
      reworkStopPolicy: '达到最大返修轮次转副驾确认；复核者不得放行自己产出的东西',
    }),
    verificationNote: '复核者以真实验证结论为准，未过则带差异返修，不得口头放行。',
    constraint: '实施与复核分离：复核者独立评估，不通过则带差异返修，达上限转副驾确认',
  }),
});

/** 取某类模板的队形规格（未知模板 ⇒ 抛错；模板 id 是封闭联合，调用方先穷举）。 */
export function teamTemplateSpec(template: TeamTemplateId): TeamTemplateSpec {
  const spec = TEAM_TEMPLATE_SPECS[template];
  if (!spec) throw new Error(`未知建队模板: ${template}`);
  return spec;
}

/** 四类模板里最大的队形规模（容量守门用；不是「固定队形人数」）。 */
export const TEAM_MAX_SIZE = Math.max(
  ...Object.values(TEAM_TEMPLATE_SPECS).map((spec) => spec.size),
);

// ==================== 来源标注（人数 / 职责从哪来） ====================

/**
 * 人数来源：用户指定的 / 模板默认的。
 *
 * why 要标：用户说「三人队」而模板默认是两人 —— 回执不说清楚，
 *   用户就不知道自己的话到底生效了没有（那正是「说了不算」的缺口）。
 */
export type TeamHeadcountOrigin = 'user-specified' | 'template-default';

/** 职责来源：用户指定的 / 模板默认的。 */
export type TeamDutyOrigin = 'user-specified' | 'template-default';

/**
 * 人数来源标注（预览回执里说清「这个人数是用户说的，还是模板定的」）。
 *
 * why 放在队形事实源这一层：预览服务（后端）与 HUD 展示（前端）都要读它，
 *   两边各写一份形状 = 第二份事实源（术语漂移的起点）。
 */
export interface TeamHeadcountSource {
  /** 来源（机器可判）。 */
  readonly origin: TeamHeadcountOrigin;
  /** 人话标签（回执直接显示）。 */
  readonly label: '用户指定人数' | '模板默认人数';
  /**
   * 用户说清的人数（明说或从职责数反推；用户完全没说 = null）。
   *
   * why 与 `basis` 分开：数值说「几个」，basis 说「哪来的」——
   *   「三人队」（明说）与「负责前端和后端」（反推 2）数值不同、来源也不同。
   */
  readonly requested: number | null;
  /** 人数依据：明说 / 从职责数反推 / 模板默认。 */
  readonly basis: 'explicit' | 'derived-from-duties' | 'template-default';
  /** 实际应用的队形人数。 */
  readonly applied: number;
  /** 模板默认人数（对照用）。 */
  readonly templateDefault: number;
  /** 是否被单次建队上限钳制过（钳制发生在预览层，见 team-preview-service）。 */
  readonly clamped: boolean;
  /** 钳制前的原数（没钳制 = null）。 */
  readonly clampedFrom: number | null;
  /** 人话说明（回执用）。 */
  readonly note: string;
}

/**
 * 职责来源标注（每个成员位一份）。
 *
 * why 要标：parser 兜底补的通用成员**不是**用户说的职责 ——
 *   不标就等于把兜底成员装成用户指定的（编造）。
 */
export interface TeamDutySource {
  /** 来源（机器可判）。 */
  readonly origin: TeamDutyOrigin;
  /** 人话标签（回执直接显示）。 */
  readonly label: '用户指定职责' | '模板默认';
  /** 用户指定的职责词（用户没点名 = null）。 */
  readonly duty: string | null;
  /** true = 用户没点名这个人的职责（兜底通用成员）。 */
  readonly generic: boolean;
  /** 人话说明（回执用）。 */
  readonly note: string;
}

/** 意图匹配器的结构化拒绝码（诚实兜底，每码都有人话说明与建议）。 */
export type TeamIntentErrorCode =
  /** 输入是空的 / 只有空白。 */
  | 'empty-request'
  /** 输入超长（> TEAM_REQUEST_MAX_CODEPOINTS 码点）。 */
  | 'request-too-long'
  /** 认不出任何模板信号（无关句）。 */
  | 'no-template-match'
  /** 认出多类模板信号且分不出主次（歧义句）—— 让用户说清，不替他选。 */
  | 'ambiguous-intent';

/** 归一化用的小工具：小写化 + 去空白/标点/全半角差异。 */
function normalize(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[，,。.、；;：:！!？?~～""'（）()【】\[\]！!]+/g, '');
}

/**
 * 模板信号词表：中文按子串匹配，英文按词边界匹配（归一化后无空格，取词根防误伤）。
 *
 * 标签不在这儿写死 —— 取自队形规格表（TEAM_TEMPLATE_SPECS），
 * 免得「标签」与「队形规格」分家（模板标签只有一处事实源）。
 */
const TEMPLATE_PATTERNS: readonly {
  readonly template: TeamTemplateId;
  readonly patterns: readonly string[];
}[] = Object.freeze([
  {
    template: 'step-by-step',
    patterns: ['按步骤来', '按步骤', '一步步', '一步一步', '分步骤', '顺序', '依次', '先…再', 'stepbystep'],
  },
  {
    template: 'parallel',
    patterns: ['几件事一起干', '一起干', '同时干', '并行', '同时进行', '同时做', '一起做', '分头', '同步推进'],
  },
  {
    template: 'orchestrator-workers',
    patterns: ['你看着分工', '看着分工', '你看着安排', '你分工', '帮我分工', '自动分工', '编排', '你来安排', 'orches'],
  },
  {
    template: 'evaluator-optimizer',
    patterns: [
      '做完自己改到通过', '自己改到通过', '改到通过', '自己检查', '自己改',
      '不通过就改', '不过就改', '自查', '自循环', '反复改', '改到绿', '评估优化', '自我修正',
    ],
  },
]);

/** 匹配结果：命中了哪个模板 + 该模板的队形规格 + 靠哪句原话（读回给人看）。 */
export interface TeamIntentMatch {
  readonly template: TeamTemplateId;
  /** 模板的中文标签（§2 的人话）。 */
  readonly label: string;
  /**
   * 该模板的**队形规格**（角色位构成 / 规模 / 模板特有护栏 / 约束句）。
   *
   * why 不再只给标签：预览的队形与护栏必须由规格生成 —— 只回标签的话，
   *   下游只能自己编一套固定队形（那正是 G1 缺口）。
   */
  readonly spec: TeamTemplateSpec;
  /** 命中的信号词（诊断用，读回可讲清「为什么这么归类」）。 */
  readonly signals: readonly string[];
}

export type TeamIntentResult =
  | { readonly ok: true; readonly match: TeamIntentMatch }
  | { readonly ok: false; readonly code: TeamIntentErrorCode; readonly message: string; readonly suggestion: string };

/**
 * 归一化一句话 → 匹配四类模板之一；匹配不上走诚实兜底。
 *
 * 口径（顺序即优先级）：
 *   1. 空 / 超长先拒（与 team-request-parser 同口径）。
 *   2. 按词表扫信号：只命中一类 ⇒ ok；命中两类以上 ⇒ ambiguous-intent
 *      （诚实兜底：不同模板产出的队伍形态与护栏消费方式不同，替用户猜等于编造）；
 *      一类都没有 ⇒ no-template-match。
 */
export function matchTeamIntent(raw: string): TeamIntentResult {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (text.length === 0) {
    return {
      ok: false,
      code: 'empty-request',
      message: '请先写一句话，例如「做完自己改到通过」',
      suggestion: '四类说法：按步骤来 / 几件事一起干 / 你看着分工 / 做完自己改到通过',
    };
  }
  if (Array.from(text).length > TEAM_REQUEST_MAX_CODEPOINTS) {
    return {
      ok: false,
      code: 'request-too-long',
      message: `这句话太长了（上限 ${TEAM_REQUEST_MAX_CODEPOINTS} 字）· 请一句话说清建队方式`,
      suggestion: '例如「按步骤来」「几件事一起干」',
    };
  }
  const normalized = normalize(text);
  const hits: { readonly template: TeamTemplateId; readonly label: string; readonly signals: string[] }[] = [];
  for (const entry of TEMPLATE_PATTERNS) {
    const signals: string[] = [];
    for (const pattern of entry.patterns) {
      const probe = pattern.replace('…', '');
      if (normalized.includes(probe) && !signals.includes(pattern)) signals.push(pattern);
    }
    if (signals.length > 0) {
      hits.push({ template: entry.template, label: teamTemplateSpec(entry.template).label, signals });
    }
  }
  if (hits.length > 1) {
    return {
      ok: false,
      code: 'ambiguous-intent',
      message: `这句话同时认出了 ${hits.length} 类建队方式（${hits.map((h) => h.label).join('、')}）· 不同方式产出的队伍不一样，请选一种说清`,
      suggestion: `只保留一种说法，例如「${hits[0].label}」`,
    };
  }
  if (hits.length === 0) {
    return {
      ok: false,
      code: 'no-template-match',
      message: '这句话里没认出建队方式 · 没把握就不硬猜，先不建队',
      suggestion: '四类说法任选其一：按步骤来 / 几件事一起干 / 你看着分工 / 做完自己改到通过',
    };
  }
  const only = hits[0];
  const spec = teamTemplateSpec(only.template);
  return {
    ok: true,
    match: { template: only.template, label: only.label, spec, signals: only.signals },
  };
}
