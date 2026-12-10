/**
 * 文件职责：**评审裁决（ReviewVerdict）的 schema 与解析**（SAC C08，DESIGN §8.2 流水线的 review 站）——
 *   纯函数，只回答三件事：
 *   ① 裁决形状校验：worker 经 stratix_review_submit 显式提交的结构化裁决，或从交付摘要里
 *      解析出来的同款结构 —— 一把尺（decision 必给；findings 每条必含 severity 与 note）；
 *   ② parseVerdictOutput：从 worker 的输出文本里提取裁决 —— 只认结构化 JSON
 *      （```json 围栏块优先，其次裸 JSON 对象），**不猜自由文本**：解析不出就如实报失败，
 *      绝不从「看起来像通过」的散文里编结论；
 *   ③ nextStageOnVerdict / pipelineAfterReviewApproved / 摘要与附注文本：裁决怎么驱动
 *      被评审任务的阶段（approve → review_passed；request_changes → 返修轮按 C07 的
 *      MAX_GATE_ROUNDS 口径，超限转副驾）。
 * 输入：裁决形状（unknown）、worker 输出文本、当前 pipeline、时钟。
 * 输出：校验结论 / 解析结论 / 下一份 pipeline / 附注与摘要文本。
 * 禁止事项：
 *   1. 写状态 / IO / 读钟 —— 裁决的收下与落库只有 app 层 review-service 一处（core 零 IO）；
 *   2. 新增任务相位 —— 相位仍只有六个；评审通过只落 pipeline.stage = review_passed（开放词表新值）；
 *   3. 在这里判「代码好不好」—— 结论只能来自 worker 的显式提交或其输出里的结构化裁决，
 *      本模块不评代码、不给默认裁决；
 *   4. 悄悄截断 —— 超界的 note / findings 如实拒（与 B04 boundedText 同一口径），
 *      让评审者改短重交，而不是丢字后落进 SPEC。
 *
 * @since SAC C08（评审任务类型 + 跨模型规则 + 裁决 schema）。
 */

import { MAX_GATE_ROUNDS } from '../task/worker-result';
import type { TaskPipeline } from '../types';

/* ------------------------------------------------------------------ *
 * 裁决 schema
 * ------------------------------------------------------------------ */

/** 裁决决定（SPEC 两值）：approve = 通过；request_changes = 返修。 */
export const REVIEW_DECISIONS = Object.freeze(['approve', 'request_changes'] as const);
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];

export function isReviewDecision(value: unknown): value is ReviewDecision {
  return typeof value === 'string' && (REVIEW_DECISIONS as readonly unknown[]).includes(value);
}

/** 单条发现的严重度：blocker = 必须返修 / major = 应当返修 / minor = 建议项。 */
export const REVIEW_SEVERITIES = Object.freeze(['blocker', 'major', 'minor'] as const);
export type ReviewVerdictSeverity = (typeof REVIEW_SEVERITIES)[number];

export function isReviewSeverity(value: unknown): value is ReviewVerdictSeverity {
  return typeof value === 'string' && (REVIEW_SEVERITIES as readonly unknown[]).includes(value);
}

/** 单条评审发现：位置可选（给得出就给，返修的人据此定位）；severity 与 note 必给。 */
export interface ReviewVerdictFinding {
  /** 仓库相对路径（advisory：只做非空与长度约束，不做文件系统校验）。 */
  readonly file?: string;
  readonly line?: number;
  readonly severity: ReviewVerdictSeverity;
  readonly note: string;
}

/** 提交面的裁决（stratix_review_submit 入参 / 输出解析产物）：reviewer 与 reviewedAt 由收下的一方落。 */
export interface ReviewVerdictInput {
  readonly decision: ReviewDecision;
  readonly findings: readonly ReviewVerdictFinding[];
  readonly note?: string;
}

/** 收下后的裁决：reviewer = 提交的 worker、reviewedAt = 收下时刻。 */
export interface ReviewVerdict extends ReviewVerdictInput {
  readonly reviewedAt: number;
  readonly reviewer: string;
}

/** findings 条数上限（裁决随任务快照进 WorldState / 落库 / 返修附注 ⇒ 必须有界）。 */
export const MAX_REVIEW_FINDINGS = 32;
/** 单条 finding note 的码点上限。 */
export const MAX_REVIEW_FINDING_NOTE = 600;
/** 总体意见 note 的码点上限（与 C07 提问正文同尺）。 */
export const MAX_REVIEW_NOTE = 2000;
/** finding file 的码点上限（仓库相对路径）。 */
export const MAX_REVIEW_FILE_LENGTH = 300;

export type ReviewVerdictValidation =
  | { readonly ok: true; readonly input: ReviewVerdictInput }
  | { readonly ok: false; readonly problems: readonly string[] };

/**
 * 校验一份裁决提交（schema 全集）：decision 两值之一；findings 是数组、每条 severity 在词表内、
 * note 非空不超界、file 非空不超界、line 是 ≥1 的整数；条数不超上限；总体意见 note 同尺。
 * findings 里形状不对的条目**整条拒**（列出第几条与问题）—— 不部分收下（返修的人拿到残缺
 * 定位比拿不到更糟）。未知键忽略（模型输出常带多余字段；提交面另有 schema 门拒未声明键）。
 */
export function validateReviewVerdictInput(value: unknown): ReviewVerdictValidation {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, problems: ['裁决必须是一个对象（decision / findings / note?）'] };
  }
  const source = value as Readonly<Record<string, unknown>>;
  const problems: string[] = [];
  if (!isReviewDecision(source.decision)) {
    problems.push(`decision 必须是 ${REVIEW_DECISIONS.join(' / ')} 之一`);
  }
  if (!Array.isArray(source.findings)) {
    problems.push('findings 必须是数组（没有发现也要给空数组）');
  }
  const findings: ReviewVerdictFinding[] = [];
  if (Array.isArray(source.findings)) {
    if (source.findings.length > MAX_REVIEW_FINDINGS) {
      problems.push(`findings 最多 ${MAX_REVIEW_FINDINGS} 条`);
    }
    source.findings.slice(0, MAX_REVIEW_FINDINGS).forEach((item, index) => {
      const verdict = validateReviewFinding(item);
      if (verdict !== null) findings.push(verdict);
      else problems.push(`findings[${index}] 不是合法的发现（severity 必给且在 ${REVIEW_SEVERITIES.join('/')} 内，note 非空）`);
    });
  }
  let note: string | undefined;
  if (source.note !== undefined) {
    if (typeof source.note !== 'string' || source.note.trim().length === 0) {
      problems.push('note 给了就必须是非空字符串');
    } else if (countCodePoints(source.note) > MAX_REVIEW_NOTE) {
      problems.push(`note 超过 ${MAX_REVIEW_NOTE} 字`);
    } else {
      note = source.note;
    }
  }
  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, input: { decision: source.decision as ReviewDecision, findings, ...(note !== undefined ? { note } : {}) } };
}

/** 单条发现的校验：合法回归一后的发现（只留 file / line / severity / note），否则 null。 */
function validateReviewFinding(value: unknown): ReviewVerdictFinding | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const source = value as Readonly<Record<string, unknown>>;
  if (!isReviewSeverity(source.severity)) return null;
  if (typeof source.note !== 'string' || source.note.trim().length === 0) return null;
  if (countCodePoints(source.note) > MAX_REVIEW_FINDING_NOTE) return null;
  let file: string | undefined;
  if (source.file !== undefined) {
    if (typeof source.file !== 'string' || source.file.trim().length === 0) return null;
    if (countCodePoints(source.file) > MAX_REVIEW_FILE_LENGTH) return null;
    file = source.file;
  }
  let line: number | undefined;
  if (source.line !== undefined) {
    if (typeof source.line !== 'number' || !Number.isInteger(source.line) || source.line < 1) return null;
    line = source.line;
  }
  return {
    severity: source.severity,
    note: source.note,
    ...(file !== undefined ? { file } : {}),
    ...(line !== undefined ? { line } : {}),
  };
}

function countCodePoints(text: string): number {
  return Array.from(text).length;
}

/* ------------------------------------------------------------------ *
 * 从输出文本解析裁决
 * ------------------------------------------------------------------ */

export type VerdictParseOutcome =
  | { readonly ok: true; readonly input: ReviewVerdictInput }
  | { readonly ok: false; readonly reason: string };

/** 解析只扫输入的末窗（裁决约定写在输出结尾；超大输出不整段扫）。 */
const PARSE_SCAN_LIMIT = 100_000;
/** 最多尝试多少个候选 JSON 对象（防病态文本把解析拖爆）。 */
const MAX_PARSE_CANDIDATES = 64;

/**
 * 从 worker 输出里提取评审裁决（SPEC：结构化字段，不猜文本）。
 * 候选按出现顺序收集：```json（或 ```）围栏块，其次顶层裸 JSON 对象（花括号配平、识别字符串）；
 * 从**最后**一个候选往前试 —— 约定裁决在结尾，后面的新鲜结论盖过前面的草稿。
 * 每个候选 JSON.parse + validateReviewVerdictInput 双关都过才算数；全失败如实回原因
 * （带上最后一个候选的校验问题，评审者能对着改）。
 */
export function parseVerdictOutput(raw: string): VerdictParseOutcome {
  const text = raw.length > PARSE_SCAN_LIMIT ? raw.slice(-PARSE_SCAN_LIMIT) : raw;
  const candidates = [...fencedBlocks(text), ...topLevelObjects(text)].slice(-MAX_PARSE_CANDIDATES);
  let lastProblems: readonly string[] = [];
  for (let index = candidates.length - 1; index >= 0; index--) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(candidates[index]);
    } catch {
      continue;
    }
    const validation = validateReviewVerdictInput(parsed);
    if (validation.ok) return { ok: true, input: validation.input };
    lastProblems = validation.problems;
  }
  return {
    ok: false,
    reason:
      '输出里没有可识别的评审裁决 JSON（要一段 decision/findings 结构）'
      + (lastProblems.length > 0 ? `；最后一个候选的问题：${lastProblems.join('；')}` : ''),
  };
}

/** ```json … ```（或裸 ``` … ```）围栏块的内容，按出现顺序。 */
function fencedBlocks(text: string): readonly string[] {
  const blocks: string[] = [];
  const pattern = /```(?:json)?[ \t]*\r?\n?([\s\S]*?)```/gi;
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    blocks.push(match[1]);
    if (blocks.length >= MAX_PARSE_CANDIDATES) break;
  }
  return blocks;
}

/** 顶层（深度 0）花括号对象的文本切片；字符串字面量里的引号与花括号不参与配平。 */
function topLevelObjects(text: string): readonly string[] {
  const spans: Array<{ readonly start: number; readonly end: number }> = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') {
      inString = true;
      continue;
    }
    if (character === '{') {
      if (depth === 0) start = index;
      depth++;
      continue;
    }
    if (character === '}' && depth > 0) {
      depth--;
      if (depth === 0 && start >= 0) {
        spans.push({ start, end: index + 1 });
        start = -1;
      }
    }
  }
  return spans
    .slice(-MAX_PARSE_CANDIDATES)
    .map((span) => text.slice(span.start, span.end));
}

/* ------------------------------------------------------------------ *
 * 裁决 → 被评审任务的下一站
 * ------------------------------------------------------------------ */

/** 评审通过的阶段词（开放词表新值：G1 门禁过 → 跨模型评审过，下一站才是 G2 集成）。 */
export const PIPELINE_STAGE_REVIEW_PASSED = 'review_passed';

export type ReviewNextStage =
  | { readonly action: 'approve'; readonly stage: typeof PIPELINE_STAGE_REVIEW_PASSED }
  | { readonly action: 'rework' }
  | { readonly action: 'needs_copilot' };

/**
 * 裁决怎么驱动被评审任务（SPEC：approve ⇒ review_passed；request_changes ⇒ 返修，
 * `attempts + 1 ≤ 2` 才开新一轮 —— 与 C07 门禁返修同一把尺（MAX_GATE_ROUNDS），
 * 超限转副驾。attempts 与 C07 同义：状态机在每次认领时 +1，「轮」= 认领并交付的一轮）。
 */
export function nextStageOnVerdict(
  verdict: Pick<ReviewVerdict, 'decision'>,
  attempts: number,
): ReviewNextStage {
  if (verdict.decision === 'approve') return { action: 'approve', stage: PIPELINE_STAGE_REVIEW_PASSED };
  return { action: attempts + 1 <= MAX_GATE_ROUNDS ? 'rework' : 'needs_copilot' };
}

/** 评审通过：阶段 review_passed（其余字段原样保留 —— lastGateRun 等现场不抹）。 */
export function pipelineAfterReviewApproved(pipeline: TaskPipeline | undefined): TaskPipeline {
  return { ...pipeline, stage: PIPELINE_STAGE_REVIEW_PASSED, attempts: pipeline?.attempts ?? 0 };
}

/* ------------------------------------------------------------------ *
 * 摘要与附注文本
 * ------------------------------------------------------------------ */

/** 一条发现落进 spec 附注的一行：`[severity] file:line note`（无位置就只 `[severity] note`）。 */
export function reviewFindingNote(finding: ReviewVerdictFinding, maxCodePoints = MAX_REVIEW_FINDING_NOTE): string {
  const place = finding.file !== undefined
    ? `${finding.file}${finding.line !== undefined ? `:${finding.line}` : ''} `
    : '';
  return clampCodePoints(`[${finding.severity}] ${place}${finding.note}`, maxCodePoints);
}

/**
 * 裁决的一行摘要（pipeline.lastError / 副驾提问正文用）：决定 + 分级计数 + 意见或首条发现。
 * approve 也有摘要（评审记录里「谁在何时放行」的同伴信息在 verdict 本体，不进 lastError）。
 */
export function reviewVerdictSummary(
  verdict: Pick<ReviewVerdict, 'decision' | 'findings'> & { readonly note?: string },
  budget = 600,
): string {
  const counts = { blocker: 0, major: 0, minor: 0 };
  for (const finding of verdict.findings) counts[finding.severity] += 1;
  const head =
    `评审 ${verdict.decision}`
    + `（blocker ${counts.blocker} / major ${counts.major} / minor ${counts.minor}）`;
  const tail = verdict.note?.trim() || verdict.findings[0]?.note || '';
  return clampCodePoints(tail.length > 0 ? `${head} —— ${tail}` : head, budget);
}

/** 按码点截尾（不切坏代理对；与 C07 执行器同一手法）。 */
function clampCodePoints(text: string, budget: number): string {
  const points = Array.from(text);
  return points.length <= budget ? text : points.slice(0, budget).join('');
}
