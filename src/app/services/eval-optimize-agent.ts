/**
 * task_186 生产 agent 适配器：复用既有 TaskTransportFactory，不另建 CLI/会话通道。
 * worker 与 reviewer 分别按 characterId 解析真实角色；reviewer 仅接受严格 JSON 摘要。
 * task_209：实现者收集 transport 真实会话 id 并在同任务返修轮续会话；分层上下文只进实现者
 * prompt（人设 → 项目目标 → 父任务 → 已完成兄弟 → 本子任务合同 → 返修差异），reviewer 独立会话。
 */

import type { CharacterView } from '../../core/types';

import type { SpawnOptions, TransportErrorCode } from './cli-transport/transport';
import {
  EvalOptimizeRepairableOutputError,
  type EvalOptimizeImplementer,
  type EvalOptimizeDriverConfirmInput,
  type EvalOptimizeDriverDecision,
  type EvalOptimizePhaseOptions,
  type EvalOptimizeReviewDifference,
  type EvalOptimizeReviewRepair,
  type EvalOptimizeReviewer,
} from './eval-optimize-loop';
import type { TaskTransportFactory } from './task-service';
import { renderWorkerContext } from './worker-context';

export interface TaskEvalOptimizeAgentOptions {
  readonly createTransport: TaskTransportFactory;
  readonly resolveCharacter: (characterId: string) => CharacterView | undefined;
}

/** task_251：原输出的有界上限（只作格式修复证据，不进审计正文）。 */
const MAX_REPAIR_OUTPUT_LENGTH = 4_000;

/** task_251：有界化原输出（敏感原文按既有 bounded 口径截断）。 */
function boundedOutput(value: string): string {
  const trimmed = value.trim();
  return trimmed.length <= MAX_REPAIR_OUTPUT_LENGTH
    ? trimmed
    : `${trimmed.slice(0, MAX_REPAIR_OUTPUT_LENGTH)}\n[原输出过长已截断]`;
}

interface AgentRunResult {
  readonly text: string;
  /** transport 真实回传的外部会话 id（session / done.sessionId）；没有则为 null。 */
  readonly sessionId: string | null;
  readonly usage: { readonly outputEvents: number; readonly costUnits: number };
}

class AgentRunError extends Error {
  constructor(
    message: string,
    readonly code: TransportErrorCode,
    readonly usage: AgentRunResult['usage'],
  ) {
    super(message);
  }
}

function characterPrompt(character: CharacterView, instruction: string, contextBlock: string | null): string {
  return [
    `你将扮演「${character.name}」执行 Stratix 自循环中的一个角色。`,
    character.persona.trim() ? `【角色设定】\n${character.persona.trim()}` : '',
    // task_209：分层上下文（项目目标 → 父任务 → 已完成兄弟 → 本子任务合同标记 → 只读展开口）
    // 只注入实现者 prompt；reviewer 保持独立复核，绝不注入 worker 上下文。
    contextBlock,
    `【任务指令】\n${instruction}`,
  ].filter(Boolean).join('\n\n');
}

function reviewPrompt(input: Parameters<EvalOptimizeReviewer['review']>[0]): string {
  const envelope = {
    task_id: input.taskId,
    attempt: input.attempt,
    implementer_id: input.implementerId,
    reviewer_id: input.reviewerId,
    workspace: input.workspace,
    implementation_summary: input.implementation.summary,
    changes: input.diff.changes,
    diff: input.diff.patch,
    verification_passed: input.verificationPassed,
    verification: input.verification,
  };
  const evidence = JSON.stringify(envelope, null, 2);
  return [
    '你是独立复核者，不是实现者。只能依据下面的结果信封、真实 diff 和真实验证输出裁决。',
    '不得因为实现者自称完成而 pass；任一验证非零/缺失都必须 rework。',
    '只输出一个 JSON 对象，不要 markdown、不要思维链、不要额外字段：',
    '{"decision":"pass|rework","summary":"不超过 2000 字的结论","differences":[{"path":"文件路径或 null","expected":"应有行为","actual":"实际差异"}]}',
    '[STRATIX_TASK_RESULT]',
    evidence.length <= 96_000 ? evidence : `${evidence.slice(0, 96_000)}\n[证据过长已截断；worktree 与审计文件仍保留]`,
    '[/STRATIX_TASK_RESULT]',
  ].join('\n\n');
}

/**
 * task_251：复核回执的 repair-only prompt。
 *
 * 硬边界：只含格式/schema 错误 + 有界的原输出 + 原 JSON 合同；
 * **不含**实现者上下文、原实施指令、思维链，也不发起新一轮业务 diff 复核
 * （业务证据已经在同一 session 的上下文里，这里只要求把结论按合同重发一次）。
 */
function reviewRepairPrompt(repair: EvalOptimizeReviewRepair): string {
  return [
    '你上一条回复没有通过 JSON 合同校验。这一轮**只做格式修复**：不要重新审查业务、不要重新给结论、不要调用任何工具、不要改动任何文件。',
    `校验错误：${repair.error}`,
    '仍然只输出一个 JSON 对象，不要 markdown、不要思维链、不要额外字段：',
    '{"decision":"pass|rework","summary":"不超过 2000 字的结论","differences":[{"path":"文件路径或 null","expected":"应有行为","actual":"实际差异"}]}',
    '[STRATIX_REVIEW_REPAIR]',
    `你上一条的原输出：\n${boundedOutput(repair.output)}`,
    '[/STRATIX_REVIEW_REPAIR]',
  ].join('\n\n');
}

/** 给当前活跃副驾的确认载荷只含结构化结果，不索取或保存原始思维链。 */
export function buildEvalOptimizeDriverConfirmationPrompt(
  input: EvalOptimizeDriverConfirmInput,
): string {
  const attempt = input.state.attempts[input.state.attempts.length - 1] ?? null;
  const evidence = JSON.stringify({
    task_id: input.taskId,
    loop_id: input.loopId,
    instance_id: input.instanceId,
    driver_id: input.driverId,
    reason: input.reason,
    summary: input.summary,
    current_attempt: input.state.currentAttempt,
    max_attempts: input.state.maxAttempts,
    budget: input.state.budget,
    workspace: input.state.workspace,
    latest_attempt: attempt ? {
      attempt: attempt.attempt,
      status: attempt.status,
      failure_reason: attempt.failureReason,
      implementation: attempt.implementation?.summary ?? null,
      verification: attempt.verification,
      // 审查改造①：证据里带出「批的是哪个 commit」（被复核那一轮的 diff.headCommit）。
      head_commit: attempt.diff?.headCommit ?? null,
      diff: attempt.diff?.patch ?? null,
      review: attempt.review ? {
        reviewer_id: attempt.review.reviewerId,
        decision: attempt.review.effectiveDecision,
        summary: attempt.review.summary,
        differences: attempt.review.differences,
      } : null,
    } : null,
  }, null, 2);
  return [
    '你是该项目当前活跃副驾，必须亲自决策这个评估-优化自循环的确认点；不得让人类成为默认确认者。',
    '你只能输出一个 JSON 对象，不要 markdown、不要思维链、不要调用写工具、不要自行 merge/push。',
    'decision 可取 continue（继续并追加所需轮次/预算）、rework（按摘要返修）、abort（停止并保留现场）、approve_merge（仅 merge_confirmation 可用，表示授权后续合并）。',
    '预算耗尽而 continue/rework 时必须给对应 additional_output_events 或 additional_cost_units 正整数；需要更多实施轮次时给 additional_attempts 正整数。',
    '{"driver_id":"当前活跃 driver id","decision":"continue|rework|abort|approve_merge","summary":"不超过 2000 字的结构化依据","additional_attempts":1,"additional_output_events":10,"additional_cost_units":10}',
    '三个 additional_* 字段均可按需要省略，不要把示例数值当成必须照抄的决策。',
    '[STRATIX_DRIVER_CONFIRMATION]',
    evidence.length <= 96_000 ? evidence : `${evidence.slice(0, 96_000)}\n[证据过长已截断；完整现场与审计仍保留]`,
    '[/STRATIX_DRIVER_CONFIRMATION]',
  ].join('\n\n');
}

/**
 * task_251：副驾回执的 repair-only prompt。
 *
 * 只含格式/schema 错误 + 有界的原输出 + 原 JSON 合同；
 * 不重新发起业务决策、不换 driver、不换确认点。
 */
export function buildEvalOptimizeDriverDecisionRepairPrompt(
  input: EvalOptimizeDriverConfirmInput,
): string {
  const repair = input.repair;
  if (!repair) return buildEvalOptimizeDriverConfirmationPrompt(input);
  return [
    '你上一条回执没有通过 JSON 合同校验。这一轮**只做格式修复**：保留你原来的决策内容，不要重新决策、不要调用任何工具、不要自行 merge/push。',
    `校验错误：${repair.error}`,
    '仍然只输出一个 JSON 对象，不要 markdown、不要思维链：',
    '{"driver_id":"当前活跃 driver id","decision":"continue|rework|abort|approve_merge","summary":"不超过 2000 字的结构化依据","additional_attempts":1,"additional_output_events":10,"additional_cost_units":10}',
    `driver_id 必须与你的 driver id 完全一致（本确认点为 ${input.driverId}）；additional_* 字段可按需要省略。`,
    '[STRATIX_DRIVER_REPAIR]',
    `你上一条的原输出：\n${boundedOutput(repair.output)}`,
    '[/STRATIX_DRIVER_REPAIR]',
  ].join('\n\n');
}

export function parseEvalOptimizeDriverDecisionOutput(
  text: string,
  expectedDriverId: string,
): EvalOptimizeDriverDecision {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(trimmed);
  let value: unknown;
  try {
    value = JSON.parse(fenced?.[1] ?? trimmed);
  } catch {
    throw new Error('活跃副驾未返回纯 JSON，拒绝代其决策');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('活跃副驾决策必须是 JSON 对象');
  }
  const decision = value as Record<string, unknown>;
  if (decision.driver_id !== expectedDriverId) throw new Error('活跃副驾决策的 driver_id 不匹配');
  if (!['continue', 'rework', 'abort', 'approve_merge'].includes(String(decision.decision))
    || typeof decision.summary !== 'string' || !decision.summary.trim()) {
    throw new Error('活跃副驾 JSON 必须含合法 decision/summary');
  }
  const numeric = (key: string): number | undefined => {
    const item = decision[key];
    if (item === undefined) return undefined;
    if (typeof item !== 'number') throw new Error(`活跃副驾 ${key} 必须是数字`);
    return item;
  };
  const additionalAttempts = numeric('additional_attempts');
  const additionalOutputEvents = numeric('additional_output_events');
  const additionalCostUnits = numeric('additional_cost_units');
  return {
    driverId: expectedDriverId,
    decision: decision.decision as EvalOptimizeDriverDecision['decision'],
    summary: decision.summary.trim(),
    ...(additionalAttempts !== undefined ? { additionalAttempts } : {}),
    ...(additionalOutputEvents !== undefined ? { additionalOutputEvents } : {}),
    ...(additionalCostUnits !== undefined ? { additionalCostUnits } : {}),
  };
}

function parseDifference(value: unknown): EvalOptimizeReviewDifference {
  if (!value || typeof value !== 'object') throw new Error('review differences 含非对象项');
  const item = value as Record<string, unknown>;
  if (!(typeof item.path === 'string' || item.path === null)
    || typeof item.expected !== 'string' || typeof item.actual !== 'string') {
    throw new Error('review difference 必须含 path/expected/actual');
  }
  return { path: item.path, expected: item.expected, actual: item.actual };
}

/** 严格解析 reviewer 的唯一交付物；自由文本、自批字段和额外推理一律不进入审计。 */
export function parseEvalOptimizeReviewOutput(
  text: string,
): Pick<ReturnType<typeof parseReview>, 'decision' | 'summary' | 'differences'> {
  return parseReview(text);
}

function parseReview(text: string): {
  readonly decision: 'pass' | 'rework';
  readonly summary: string;
  readonly differences: readonly EvalOptimizeReviewDifference[];
} {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(trimmed);
  const candidate = fenced?.[1] ?? trimmed;
  let value: unknown;
  try {
    value = JSON.parse(candidate);
  } catch {
    throw new Error('独立复核者未返回纯 JSON，拒绝放行');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('独立复核结果必须是 JSON 对象');
  const review = value as Record<string, unknown>;
  if ((review.decision !== 'pass' && review.decision !== 'rework')
    || typeof review.summary !== 'string' || !review.summary.trim()
    || !Array.isArray(review.differences)) {
    throw new Error('独立复核 JSON 必须含 decision/summary/differences');
  }
  return {
    decision: review.decision,
    summary: review.summary.trim(),
    differences: review.differences.map(parseDifference),
  };
}

export function createTaskEvalOptimizeAgent(
  options: TaskEvalOptimizeAgentOptions,
): EvalOptimizeImplementer & EvalOptimizeReviewer {
  const runAgent = async (
    characterId: string,
    instruction: string,
    phase: EvalOptimizePhaseOptions,
    cwd: string,
    sessionId: string | null,
    contextBlock: string | null,
  ): Promise<AgentRunResult> => {
    const character = options.resolveCharacter(characterId);
    if (!character) throw new Error(`找不到自循环角色：${characterId}`);
    if (!character.agentKind) throw new Error(`自循环角色未绑定 CLI agent：${characterId}`);
    const transport = options.createTransport(character.agentKind);
    const spawnOptions: SpawnOptions = {
      // task_209：会话凭据由 loop 按「同一 task 上一轮实现者会话 id」显式传入；
      // 首轮 / 跨 task、loop / reviewer 一律 null，这里不做任何按 characterId 的跨任务复用。
      sessionId,
      signal: phase.signal,
      timeoutMs: phase.remainingMs,
      ...(phase.remainingOutputEvents !== null ? { maxOutputEvents: phase.remainingOutputEvents } : {}),
      cwd,
    };
    let text = '';
    let capturedSessionId: string | null = null;
    let outputEvents = 0;
    const usage = (): AgentRunResult['usage'] => ({ outputEvents, costUnits: 0 });
    try {
      for await (const event of transport.spawn(characterPrompt(character, instruction, contextBlock), spawnOptions)) {
        if (event.type !== 'done') outputEvents += 1;
        if (event.type === 'message') text += event.text;
        // task_209：session / done.sessionId 的真实会话 id 原样收集，作为该轮实现者会话凭据；
        // done.sessionId 是收尾值，优先于流中的 session 事件。
        if (event.type === 'session' && event.sessionId.trim()) capturedSessionId = event.sessionId.trim();
        if (event.type === 'done' && event.sessionId?.trim()) capturedSessionId = event.sessionId.trim();
        if (event.type === 'error') throw new AgentRunError(event.message, event.code, usage());
        if (event.type === 'done' && event.exitCode !== 0) {
          throw new AgentRunError(`CLI 非零退出：${event.exitCode}`, 'nonzero_exit', usage());
        }
      }
    } catch (error) {
      if (error instanceof AgentRunError) throw error;
      throw new AgentRunError(error instanceof Error ? error.message : String(error), 'cli_error', usage());
    }
    return { text, sessionId: capturedSessionId, usage: usage() };
  };

  return {
    async run(input) {
      // task_209：实现者 prompt 顺序 = 人设 → 分层上下文（项目目标/父任务/已完成兄弟/本子任务合同）
      // → 【任务指令】（首轮为合同原文，返修轮为含上轮差异的 [STRATIX_EVAL_REWORK] 载荷）。
      const contextBlock = input.workerContext
        ? renderWorkerContext(input.workerContext, input.taskId)
        : null;
      const result = await runAgent(
        input.implementerId, input.prompt, input, input.workspace.cwd, input.sessionId, contextBlock,
      );
      return {
        summary: result.text.trim() || 'CLI 已结束，但没有文本摘要；以 diff 与真实验证为准',
        usage: result.usage,
        claimedCompleted: true,
        sessionId: result.sessionId,
      };
    },

    async review(input) {
      // task_209：reviewer 每轮都是独立会话（sessionId 恒 null），不注入实现者上下文，避免污染独立复核。
      // task_251：**修复轮**例外 —— 续初次那一轮的真实 sessionId 续同一个 reviewer 会话，
      //   且只带格式错误 + 有界原输出 + 原 JSON 合同；不重新审业务、不注入实现者上下文。
      const repair = input.repair ?? null;
      const instruction = repair ? reviewRepairPrompt(repair) : reviewPrompt(input);
      const sessionId = repair ? repair.sessionId : null;
      const result = await runAgent(input.reviewerId, instruction, input, input.workspace.cwd, sessionId, null);
      let parsed: ReturnType<typeof parseReview>;
      try {
        parsed = parseReview(result.text);
      } catch (error) {
        // 只有「已收到文本但纯 JSON / schema 校验没过」才是可修复的结构化坏输出；
        // 传输类失败（spawn / 非零退出 / abort / 预算耗尽）在 runAgent 里就抛了，不是修复机会。
        const message = error instanceof Error ? error.message : String(error);
        throw new EvalOptimizeRepairableOutputError(message, {
          kind: 'review',
          error: message,
          output: boundedOutput(result.text),
          sessionId: result.sessionId,
          usage: result.usage,
        });
      }
      return {
        reviewerId: input.reviewerId,
        decision: parsed.decision,
        summary: parsed.summary,
        differences: parsed.differences,
        usage: result.usage,
        sessionId: result.sessionId,
      };
    },
  };
}
