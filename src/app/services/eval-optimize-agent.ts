/**
 * task_186 生产 agent 适配器：复用既有 TaskTransportFactory，不另建 CLI/会话通道。
 * worker 与 reviewer 分别按 characterId 解析真实角色；reviewer 仅接受严格 JSON 摘要。
 * task_209：实现者收集 transport 真实会话 id 并在同任务返修轮续会话；分层上下文只进实现者
 * prompt（人设 → 项目目标 → 父任务 → 已完成兄弟 → 本子任务合同 → 返修差异），reviewer 独立会话。
 * task_1797914438765_3（S3）：reviewer 的最终结果口径**写死**为两条面之一 ——
 *   「schema 面」（绑定的 CLI adapter 声明 inline-schema 能力 ⇒ 生产路径真传
 *   SpawnOptions.responseSchema）或「严格 JSON 校验面」（其余 adapter：不传 schema，
 *   靠本地严格校验 + 修复轮兜底）。判据与决策点只有一个（resolveEvalOptimizeReviewSchemaMode）。
 * mission_1798353012567_32（schema 文件生命周期面）：codex 的 `--output-schema <FILE>`
 *   只吃**文件路径**（0.179.0 help 实读）⇒ schema 面扩成两种装配形态 ——
 *   inline-schema（claude）⇒ 内联真传；file-path（codex）⇒ 调用方层把
 *   SpawnOptions.responseSchema 落成临时文件传 responseSchemaPath
 *   （spawn 前写入、settle/cleanup 后删除、异常与拒收路径也清；helper 见
 *   cli-transport/schema-file.ts）。adapter 仍零 IO，既有接线语义零改动；
 *   判定仍由 adapter 接线声明驱动（不手写白名单）；无 schema 旗标的执行体
 *   （kimi / opencode / openclaw / dsh / minimax + custom）判定与 capability 门禁零变化。
 */

import type { CharacterView } from '../../core/types';

import { CLI_ADAPTER_FACTORIES, type CliAdapterOptions } from './cli-transport/adapters';
import {
  adapterResponseSchemaSupport,
  type CliAdapter,
  type SpawnOptions,
  type TransportErrorCode,
  type TransportEvent,
  type TransportUsage,
} from './cli-transport/transport';
import {
  EvalOptimizeRepairableOutputError,
  type EvalOptimizeImplementer,
  type EvalOptimizeDriverConfirmInput,
  type EvalOptimizeDriverDecision,
  type EvalOptimizePhaseOptions,
  type EvalOptimizeReviewDifference,
  type EvalOptimizeReviewRepair,
  type EvalOptimizeReviewer,
  type EvalOptimizeUsage,
} from './eval-optimize-loop';
import {
  writeEvalReviewSchemaFile,
  type ReviewSchemaFile,
} from './cli-transport/schema-file';
import type { TaskTransportFactory } from './task-service';
import { renderWorkerContext } from './worker-context';

export interface TaskEvalOptimizeAgentOptions {
  readonly createTransport: TaskTransportFactory;
  readonly resolveCharacter: (characterId: string) => CharacterView | undefined;
}

/** task_251：原输出的有界上限（只作格式修复证据，不进审计正文）。 */
const MAX_REPAIR_OUTPUT_LENGTH = 4_000;

/**
 * reviewer 最终结果的 JSON Schema（@since task_1797914438765_3 · S3）——
 *   「schema 面」要交给 CLI 的那份合同（**单一事实源**：与 prompt 里那行 JSON 合同同形）。
 *
 * why 与 prompt 合同同形：CLI 按 schema 约束模型 ⇒ 产出形状与本地严格校验的形状一致；
 *   两层都在（schema 不是本地校验的替代品）—— schema 面少一轮格式返修，严格校验面仍兜底。
 * why `path` 允许 null：合同原文就是「文件路径或 null」。
 */
export const EVAL_OPTIMIZE_REVIEW_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    decision: { type: 'string', enum: ['pass', 'rework'] },
    summary: { type: 'string' },
    differences: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          path: { type: ['string', 'null'] },
          expected: { type: 'string' },
          actual: { type: 'string' },
        },
        required: ['path', 'expected', 'actual'],
        additionalProperties: false,
      },
    },
  },
  required: ['decision', 'summary', 'differences'],
  additionalProperties: false,
};

/**
 * reviewer 最终结果的两条口径（@since task_1797914438765_3 · S3）—— **写死，不许两可**。
 *
 * - `schema`：**schema 面**。生产路径真传 {@link SpawnOptions.responseSchema}
 *   （adapter 声明 `responseSchemaSupport.form === 'inline-schema'` 时）⇒ CLI 自己按 schema
 *   约束输出形状；本地仍走严格 JSON 校验（两层都在，不是二选一）。
 * - `strict-json`：**严格 JSON 校验面**。不传 schema（adapter 未接线，或它的旗标只吃文件路径
 *   ——本单口径下 reviewer 不在生产路径落盘 schema 文件）⇒ 只靠本地严格 JSON 校验 + 修复轮。
 */
export type EvalOptimizeReviewSchemaMode = 'schema' | 'strict-json';

/**
 * 读某个 agent 种类的 schema 接线声明（**纯函数、零 IO**）。
 *
 * why 从 adapter 注册表反推而不是手写白名单：接不接 schema 是**每家 CLI 自己的事实**，
 *   唯一来源是 adapter 的 `responseSchemaSupport` 声明（transport.ts 有专门的读点）。
 *   动态段（`custom:<id>` / aider）不在内置七家表里 ⇒ 按「未接线」处理（strict-json 面）。
 */
function reviewSchemaSupportOf(
  agentKind: string,
): { readonly flag: string; readonly form: 'inline-schema' | 'file-path' } | null {
  const factories = CLI_ADAPTER_FACTORIES as Readonly<
    Partial<Record<string, (options?: CliAdapterOptions) => CliAdapter>>
  >;
  const factory = factories[agentKind];
  if (!factory) return null;
  return adapterResponseSchemaSupport(factory({}));
}

/**
 * reviewer 的 schema 口径判据（@since task_1797914438765_3 · S3）—— **唯一的决策点**。
 *
 * 判据：绑定的 CLI adapter 声明了 schema 旗标接线（inline-schema **或** file-path）⇒ `schema` 面；
 *   **未接线 ⇒ `strict-json` 面**。
 * why file-path 也算 schema 面（@since mission_1798353012567_32）：codex 的
 *   `--output-schema <FILE>` 吃文件路径（0.179.0 help 实读），装配层现在有真实的落盘
 *   生命周期面（cli-transport/schema-file.ts：spawn 前写入 / settle 后删除 / 异常与
 *   拒收路径也清）⇒ codex 与 claude 同走 schema 面，只是装配形态不同（内联 vs 落盘传路径）。
 * 判定仍由 adapter 接线声明驱动（`reviewSchemaSupportOf` 读 `responseSchemaSupport.form`），
 *   不手写白名单。无 schema 旗标的执行体（kimi / opencode / openclaw / dsh / minimax）
 *   与动态段（custom / aider）仍未接线 ⇒ 判定不变、capability 门禁不变。
 */
export function resolveEvalOptimizeReviewSchemaMode(agentKind: string): EvalOptimizeReviewSchemaMode {
  return reviewSchemaSupportOf(agentKind) !== null ? 'schema' : 'strict-json';
}

/** task_251：有界化原输出（敏感原文按既有 bounded 口径截断）。 */
function boundedOutput(value: string): string {
  const trimmed = value.trim();
  return trimmed.length <= MAX_REPAIR_OUTPUT_LENGTH
    ? trimmed
    : `${trimmed.slice(0, MAX_REPAIR_OUTPUT_LENGTH)}\n[原输出过长已截断]`;
}

/**
 * 读一组真实 token 读数（transport 的 `event.usage`）—— **整组校验**。
 *
 * why 整组校验：transport 的契约是「三个计数不全 ⇒ 事件上就没有这个字段」，
 *   但事件载荷来自 CLI 自报的真机输出 —— 真出现半个读数时，宁可**整组按没报**处理，
 *   也不能把 undefined / NaN 写进审计，更不能用 0 或 outputEvents 顶替
 *   （P1-2：绝不写 0、绝不把 outputEvents 当 token）。
 *
 * @returns 三个计数齐全且合法时返回整组读数；否则返回 null（调用方据此让三个键**不存在**）。
 */
function tokenReadoutOf(usage: TransportUsage | undefined): {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
} | null {
  if (!usage) return null;
  const readings = [usage.input, usage.output, usage.total];
  if (!readings.every((value) => typeof value === 'number' && Number.isFinite(value) && value >= 0)) {
    return null;
  }
  return { inputTokens: usage.input, outputTokens: usage.output, totalTokens: usage.total };
}

interface AgentRunResult {
  readonly text: string;
  /** 逐条 message 事件文本（schema 面下「终局结构化输出」是最后一条）。 */
  readonly messages: readonly string[];
  /** 本轮实际走的 reviewer 口径（实现者为 null）。 */
  readonly schemaMode: EvalOptimizeReviewSchemaMode | null;
  /** transport 真实回传的外部会话 id（session / done.sessionId）；没有则为 null。 */
  readonly sessionId: string | null;
  /**
   * 本轮真实用量（**复用** loop 的 {@link EvalOptimizeUsage} 契约）。
   *
   * why 复用而不是另立一份形状：implementation / review / repair 三条路径都经
   *   loop 的 `charge` 与 `detail.usage` 搬运，两边形状必须逐字一致才不丢读数。
   */
  readonly usage: EvalOptimizeUsage;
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
    wantsReviewSchema: boolean,
  ): Promise<AgentRunResult> => {
    const character = options.resolveCharacter(characterId);
    if (!character) throw new Error(`找不到自循环角色：${characterId}`);
    if (!character.agentKind) throw new Error(`自循环角色未绑定 CLI agent：${characterId}`);
    const transport = options.createTransport(character.agentKind);
    // reviewer 的 schema 口径（写死的单一决策点，@since task_1797914438765_3 · S3；
    //   @since mission_1798353012567_32 扩成两种装配形态）：
    //   绑定的 adapter 声明了 schema 旗标接线 ⇒ schema 面（inline-schema 真传 responseSchema、
    //   file-path 落盘传 responseSchemaPath）；未接线 ⇒ strict-json 面（不传 schema，
    //   靠本地严格校验 + 修复轮）。
    const schemaMode = wantsReviewSchema
      ? resolveEvalOptimizeReviewSchemaMode(character.agentKind)
      : null;
    // mission_1798353012567_32：file-path 形态的落盘装配（codex ⇒ responseSchemaPath）。
    //   生命周期面：spawn 前写入（唯一临时目录、目录 0700 + 文件 0600）⇒ settle/cleanup
    //   后删除；异常与拒收路径也要清 ⇒ try/finally 包住整条 spawn 链（spawn 抛错、
    //   transport 直接抛错面、事件流 error / 非零退出，只要离开 spawn 链就 dispose）。
    //   inline-schema 形态（claude）不落盘；strict-json 面 / 实现者 ⇒ 两个 schema 键都
    //   不存在 ⇒ argv 与接线前逐字相同（增强缺席 = 零行为变更）。
    const schemaFile: ReviewSchemaFile | null =
      schemaMode === 'schema'
      && reviewSchemaSupportOf(character.agentKind)?.form === 'file-path'
        ? writeEvalReviewSchemaFile(EVAL_OPTIMIZE_REVIEW_SCHEMA)
        : null;
    const spawnOptions: SpawnOptions = {
      // task_209：会话凭据由 loop 按「同一 task 上一轮实现者会话 id」显式传入；
      // 首轮 / 跨 task、loop / reviewer 一律 null，这里不做任何按 characterId 的跨任务复用。
      sessionId,
      signal: phase.signal,
      timeoutMs: phase.remainingMs,
      ...(phase.remainingOutputEvents !== null ? { maxOutputEvents: phase.remainingOutputEvents } : {}),
      cwd,
      // schema 面（inline-schema 形态，claude）：生产路径真传 SpawnOptions.responseSchema。
      //   strict-json 面 / 实现者 ⇒ 这个键**不存在** ⇒ argv 与接线前逐字相同。
      ...(schemaMode === 'schema' && schemaFile === null
        ? { responseSchema: EVAL_OPTIMIZE_REVIEW_SCHEMA }
        : {}),
      // schema 面（file-path 形态，codex）：调用方层落盘后传路径 —— adapter 仍零 IO，
      //   只把路径原样拼进 `--output-schema <FILE>`。同一时刻只传一个键（两项同传是
      //   契约错配 ⇒ runtime 拒收）。
      ...(schemaFile !== null ? { responseSchemaPath: schemaFile.path } : {}),
    };
    let text = '';
    const messages: string[] = [];
    let capturedSessionId: string | null = null;
    let outputEvents = 0;
    // task_1798827839442_4：真实用量透传 —— 只搬运上游（cli-transport）自报的读数，
    //   口径与 cli-transport 的「最后见到」一致（runtime.ts 的 noteUsage 同款：
    //   上游在最后一条事件上给的数最准，中途的读数是累计中的）。
    let seenUsage: TransportUsage | undefined;
    let seenModel: string | undefined;
    /**
     * 记一条事件上的读数（message / error / done 都算）。
     *
     * why 只在「见过」时记：没见过的读数**没有值**，缺省即缺省（绝不写 0）。
     * why model 要非空：空串不是模型；上游报了空串等于没报 ⇒ 该键不存在。
     */
    const noteUsage = (event: TransportEvent): void => {
      if (event.type !== 'message' && event.type !== 'error' && event.type !== 'done') return;
      if (event.usage !== undefined) seenUsage = event.usage;
      if (typeof event.model === 'string' && event.model.trim()) seenModel = event.model.trim();
    };
    /**
     * 本轮用量的对外形状（成功与失败两条路径共用同一份）。
     *
     * why 三个 token 键同进同出：上游没给 ⇒ 三个键**都不存在**
     *   （不写 0、不拿 outputEvents 顶、不拿请求模型冒充实跑模型）。
     */
    const usage = (): EvalOptimizeUsage => {
      const tokens = tokenReadoutOf(seenUsage);
      return {
        outputEvents,
        // 不再编造 costUnits=0：transport 没有同口径的成本读数（costUsd 是美元口径，
        // 本单不引入美元/价格/新费用中心）⇒ 缺省即 unknown，由 loop 侧 charge 按
        // budget.costUnitsUnknown 持久记录；显式 costUnits: 0 留给自定义适配器自报。
        ...(tokens ?? {}),
        ...(seenModel !== undefined ? { model: seenModel } : {}),
      };
    };
    try {
      try {
        for await (const event of transport.spawn(characterPrompt(character, instruction, contextBlock), spawnOptions)) {
          if (event.type !== 'done') outputEvents += 1;
          // task_1798827839442_4：**先采集读数再分支** —— error / 非零退出都要把已见到的
          //   usage 与实跑 model 带进失败回执（抛错路径不许丢）。
          noteUsage(event);
          if (event.type === 'message') {
            text += event.text;
            messages.push(event.text);
          }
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
      return { text, messages, schemaMode, sessionId: capturedSessionId, usage: usage() };
    } finally {
      // mission_1798353012567_32 · 生命周期收口：settle/cleanup 后删除（幂等）——
      //   成功、事件流 error / 非零退出、spawn 抛错、transport 直接抛错面（如门禁拒收），
      //   只要离开 spawn 链就整树清盘，临时 schema 文件绝不跨轮残留。
      schemaFile?.dispose();
    }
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
        false,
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
      const result = await runAgent(
        input.reviewerId, instruction, input, input.workspace.cwd, sessionId, null,
        // reviewer 要 schema 面（判据在 runAgent 内按绑定的 adapter 能力裁决）。
        true,
      );
      // 交付物的取法随口径而变（**严格性不减**：候选仍要过 parseReview 全量校验）：
      //   schema 面：CLI 的终局结构化输出是**最后一条 message**（claude adapter 把 result 信封里的
      //     structured_output 上送成最后一条 message；真机证据见 adapters/__fixtures__/task-1797914438765_3）。
      //     从后往前找第一条满足合同的 —— 不把模型的散文当交付物，也不因前面有半句 JSON 就整轮作废。
      //   strict-json 面：既有口径（全文拼接后整段解析），逐字不变。
      const candidates = result.schemaMode === 'schema'
        ? [...result.messages].reverse()
        : [result.text];
      let parsed: ReturnType<typeof parseReview> | null = null;
      let failure: string | null = null;
      for (const candidate of candidates) {
        try {
          parsed = parseReview(candidate);
          break;
        } catch (error) {
          // 只记**第一条**失败（最新那条候选 = 真正的终局输出）的错因。
          if (failure === null) failure = error instanceof Error ? error.message : String(error);
        }
      }
      if (!parsed) {
        // 只有「已收到文本但纯 JSON / schema 校验没过」才是可修复的结构化坏输出；
        // 传输类失败（spawn / 非零退出 / abort / 预算耗尽）在 runAgent 里就抛了，不是修复机会。
        const message = failure ?? '独立复核者未返回纯 JSON，拒绝放行';
        // 修复轮看到的原输出：schema 面 = CLI 的终局输出（最后一条 message）；
        //   strict-json 面 = 全文拼接（既有口径，逐字不变）。
        const lastOutput = result.schemaMode === 'schema'
          ? (result.messages[result.messages.length - 1] ?? result.text)
          : result.text;
        throw new EvalOptimizeRepairableOutputError(message, {
          kind: 'review',
          error: message,
          output: boundedOutput(lastOutput),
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
