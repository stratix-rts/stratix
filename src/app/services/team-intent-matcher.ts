/**
 * 文件职责：一句话建队③（M2 · mission_1797440650507_23，试锋）—— 意图匹配器。
 * 把一句人话归一化匹配 §2 四类建队模板之一，匹配不上就走**诚实兜底**
 * （不建队、返回结构化原因 + 建议），不硬猜。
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

/** 模板信号词表：中文按子串匹配，英文按词边界匹配（归一化后无空格，取词根防误伤）。 */
const TEMPLATE_PATTERNS: readonly {
  readonly template: TeamTemplateId;
  readonly label: string;
  readonly patterns: readonly string[];
}[] = Object.freeze([
  {
    template: 'step-by-step',
    label: '按步骤来（顺序链）',
    patterns: ['按步骤来', '按步骤', '一步步', '一步一步', '分步骤', '顺序', '依次', '先…再', 'stepbystep'],
  },
  {
    template: 'parallel',
    label: '几件事一起干（并行）',
    patterns: ['几件事一起干', '一起干', '同时干', '并行', '同时进行', '同时做', '一起做', '分头', '同步推进'],
  },
  {
    template: 'orchestrator-workers',
    label: '你看着分工（编排者-工人）',
    patterns: ['你看着分工', '看着分工', '你看着安排', '你分工', '帮我分工', '自动分工', '编排', '你来安排', 'orches'],
  },
  {
    template: 'evaluator-optimizer',
    label: '做完自己改到通过（评估-优化自循环）',
    patterns: [
      '做完自己改到通过', '自己改到通过', '改到通过', '自己检查', '自己改',
      '不通过就改', '不过就改', '自查', '自循环', '反复改', '改到绿', '评估优化', '自我修正',
    ],
  },
]);

/** 匹配结果：命中了哪个模板 + 靠哪句原话（读回给人看）。 */
export interface TeamIntentMatch {
  readonly template: TeamTemplateId;
  /** 模板的中文标签（§2 的人话）。 */
  readonly label: string;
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
    if (signals.length > 0) hits.push({ template: entry.template, label: entry.label, signals });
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
  return { ok: true, match: { template: only.template, label: only.label, signals: only.signals } };
}
