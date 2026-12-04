/**
 * Atlas 全局副驾的路由契约与纯规划器（task_174）。
 *
 * 这里只把一句自然语言变成「按 Instance 分区的段计划」，不派单、不读库、不写文件。
 * 推断没有唯一证据时返回 confirmation-required；调用方只有收到用户确认后才能采用
 * proposedSegments。activeInstanceId 刻意不在输入里，杜绝默默派给上一个活跃项目。
 */

import type { ProjectInstanceView, TaskStatus } from '../types';

export type AtlasCopilotRouteReason = 'explicit' | 'description' | 'recent-activity' | 'history';

export interface AtlasCopilotProjectContext {
  readonly instance: ProjectInstanceView;
  readonly projectName: string;
  readonly description: string;
  readonly active: boolean;
  readonly activeTaskCount: number;
  readonly lastActivityAt: number | null;
}

export interface AtlasCopilotRouteTarget {
  readonly instanceId: string;
  readonly projectId: string;
  readonly projectName: string;
}

export interface AtlasCopilotPlannedSegment {
  readonly prompt: string;
  readonly target: AtlasCopilotRouteTarget;
  readonly routeReason: AtlasCopilotRouteReason;
  /** 前一段下标；执行层只在它 completed 后解锁本段。 */
  readonly dependsOn: number | null;
  /** 常驻 MCP 结构化派单可点名承接角色；自然语言规则路由缺省自动选。 */
  readonly characterId?: string | null;
  /** 本段需要的前段只读契约路径（相对前段项目 `.stratix/contracts/`）。 */
  readonly contractPath?: string;
}

export interface AtlasCopilotConfirmation {
  readonly question: string;
  readonly candidates: readonly AtlasCopilotRouteTarget[];
  /** 只有用户明确确认后，service 才可执行这份提案。 */
  readonly proposedSegments: readonly AtlasCopilotPlannedSegment[];
}

export type AtlasCopilotPlan =
  | { readonly kind: 'ready'; readonly segments: readonly AtlasCopilotPlannedSegment[] }
  | { readonly kind: 'confirmation-required'; readonly confirmation: AtlasCopilotConfirmation }
  | { readonly kind: 'rejected'; readonly error: string };

export type AtlasCopilotSegmentStatus = TaskStatus | 'missing' | 'blocked';

export interface AtlasCopilotResultSegment extends AtlasCopilotPlannedSegment {
  readonly segmentId: string;
  /** 前一段的 task id；首段或前段尚未建单时为 null。 */
  readonly dependsOnTaskId: string | null;
  readonly taskId: string | null;
  readonly characterId: string | null;
  readonly characterName: string | null;
  readonly status: AtlasCopilotSegmentStatus;
  readonly summary: string;
}

/** 全局文本框的执行通道与降级原因；旧调用方缺省仍可视为规则路由。 */
export interface AtlasCopilotResultMetadata {
  readonly mode?: 'session' | 'rules';
  readonly degraded?: boolean;
  readonly degradationReason?: string;
  /** Kimi 等 CLI 的外部会话 id；用于恢复与审计，不是业务项目会话。 */
  readonly sessionId?: string | null;
}

export type AtlasCopilotSubmitResult =
  | ({
      readonly kind: 'confirmation-required';
      readonly requestId: string;
      readonly question: string;
      readonly candidates: readonly AtlasCopilotRouteTarget[];
      readonly proposedSegments: readonly AtlasCopilotPlannedSegment[];
    } & AtlasCopilotResultMetadata)
  | ({
      readonly kind: 'dispatched';
      readonly requestId: string;
      readonly done: boolean;
      readonly reply: string;
      readonly segments: readonly AtlasCopilotResultSegment[];
    } & AtlasCopilotResultMetadata)
  | ({
      readonly kind: 'responded';
      readonly requestId: string;
      readonly done: true;
      readonly reply: string;
    } & AtlasCopilotResultMetadata)
  | ({
      readonly kind: 'rejected';
      readonly requestId: string;
      readonly error: string;
    } & AtlasCopilotResultMetadata);

export type AtlasCopilotStatusResult = Extract<AtlasCopilotSubmitResult, { kind: 'dispatched' }>;

export type AtlasCopilotAuditAction =
  | 'received'
  | 'route_confirmation'
  | 'route_rejected'
  | 'segment_planned'
  | 'assignment_started'
  | 'task_assigned'
  | 'assignment_failed'
  | 'assignment_blocked'
  | 'task_settled'
  | 'session_message'
  | 'session_restored'
  | 'session_created'
  | 'session_failed'
  | 'mcp_tool_use'
  | 'mcp_tool_result'
  | 'fallback';

/** 审计只记录调度动作；copilot 自身没有项目文件写口。 */
export interface AtlasCopilotAuditEntry {
  readonly id: string;
  readonly requestId: string;
  readonly at: number;
  readonly action: AtlasCopilotAuditAction;
  /** 发起这次编排的 driver；老审计行可缺省，新行由 service 固定写入。 */
  readonly driver?: string;
  readonly prompt?: string;
  readonly instanceId?: string;
  readonly segmentId?: string;
  readonly taskId?: string;
  readonly sessionId?: string;
  readonly tool?: string;
  readonly detail?: string;
}

/** 常驻副驾的可回看消息；持久化实现与业务项目档案完全分离。 */
export interface AtlasCopilotHistoryMessage {
  readonly id: string;
  readonly requestId: string;
  readonly at: number;
  readonly role: 'user' | 'assistant' | 'system';
  readonly text: string;
  readonly sessionId: string | null;
}

interface SegmentRouting {
  readonly prompt: string;
  readonly target: AtlasCopilotRouteTarget;
  readonly routeReason: AtlasCopilotRouteReason;
  readonly candidates: readonly AtlasCopilotRouteTarget[];
  readonly ambiguous: boolean;
}

const CONTINUATION_PATTERN = /继续|接着|上次|之前|历史|continue/i;
const COORDINATION_PATTERN = /\s*(?:\n+|[；;]+|然后|接着|并且|同时)\s*/;
const CROSS_PROJECT_PATTERN = /\s*(?:和|与|以及|[，,、+＋])\s*/;

function normalize(value: string): string {
  return value.trim().toLocaleLowerCase();
}

function target(project: AtlasCopilotProjectContext): AtlasCopilotRouteTarget {
  return {
    instanceId: project.instance.instanceId,
    projectId: project.instance.projectId,
    projectName: project.projectName,
  };
}

function aliases(project: AtlasCopilotProjectContext): readonly string[] {
  const pathParts = project.instance.path.replace(/\\/g, '/').split('/').filter(Boolean);
  return [...new Set([
    project.projectName,
    project.instance.title,
    project.instance.projectId,
    project.instance.instanceId,
    pathParts[pathParts.length - 1] ?? '',
  ].map((item) => item.trim()).filter(Boolean))];
}

/** 单字符英文项目名必须按词边界命中，避免项目「A」匹配到所有英文句子。 */
function includesAlias(prompt: string, alias: string): boolean {
  const haystack = normalize(prompt);
  const needle = normalize(alias);
  if (!needle) return false;
  if (needle.length > 1 || /[^a-z0-9_-]/.test(needle)) return haystack.includes(needle);
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9_-])${escaped}($|[^a-z0-9_-])`, 'i').test(prompt);
}

function explicitMatches(
  prompt: string,
  projects: readonly AtlasCopilotProjectContext[],
): AtlasCopilotProjectContext[] {
  return projects.filter((project) => aliases(project).some((alias) => includesAlias(prompt, alias)));
}

function available(project: AtlasCopilotProjectContext): boolean {
  return !project.instance.archived
    && project.instance.status !== 'archived'
    && project.instance.status !== 'missing'
    && project.instance.missing !== true;
}

/** 先按显式连接词拆；只有一段里出现多个不同项目名时，才补拆「和/与/逗号」。 */
function splitSegments(prompt: string, projects: readonly AtlasCopilotProjectContext[]): string[] {
  const output: string[] = [];
  for (const base of prompt.split(COORDINATION_PATTERN)) {
    const trimmed = base.trim();
    if (!trimmed) continue;
    const matches = explicitMatches(trimmed, projects);
    const distinctNames = new Set(matches.map((project) => normalize(project.projectName)));
    if (distinctNames.size > 1) {
      output.push(...trimmed.split(CROSS_PROJECT_PATTERN).map((part) => part.trim()).filter(Boolean));
    } else {
      output.push(trimmed);
    }
  }
  return output;
}

/** 中文取二元字组，英文/数字取完整词；只用于同级项目描述的可解释匹配。 */
function terms(value: string): Set<string> {
  const result = new Set<string>();
  for (const word of normalize(value).match(/[a-z0-9_-]+/g) ?? []) {
    if (word.length >= 2) result.add(word);
  }
  for (const run of normalize(value).match(/[\p{Script=Han}]+/gu) ?? []) {
    const chars = Array.from(run);
    if (chars.length === 1) result.add(chars[0]!);
    for (let index = 0; index < chars.length - 1; index += 1) {
      result.add(`${chars[index]}${chars[index + 1]}`);
    }
  }
  return result;
}

function descriptionScore(promptTerms: ReadonlySet<string>, project: AtlasCopilotProjectContext): number {
  let score = 0;
  for (const term of terms(project.description)) {
    if (promptTerms.has(term)) score += 1;
  }
  return score;
}

function compareCandidates(
  a: AtlasCopilotProjectContext,
  b: AtlasCopilotProjectContext,
  scores: ReadonlyMap<string, number>,
): number {
  return (scores.get(b.instance.instanceId) ?? 0) - (scores.get(a.instance.instanceId) ?? 0)
    || b.activeTaskCount - a.activeTaskCount
    || (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0)
    || b.instance.lastOpenedAt - a.instance.lastOpenedAt
    || a.projectName.localeCompare(b.projectName)
    || a.instance.instanceId.localeCompare(b.instance.instanceId);
}

function routeSegment(
  prompt: string,
  projects: readonly AtlasCopilotProjectContext[],
): SegmentRouting | { readonly error: string } {
  const explicitAll = explicitMatches(prompt, projects);
  const explicit = explicitAll.filter(available);
  if (explicitAll.length > 0 && explicit.length === 0) {
    return { error: `点名的项目已归档或目录不可达：${explicitAll.map((item) => item.projectName).join('、')}` };
  }
  if (explicit.length === 1) {
    return { prompt, target: target(explicit[0]!), routeReason: 'explicit', candidates: [target(explicit[0]!)], ambiguous: false };
  }
  if (explicit.length > 1) {
    const candidates = explicit.map(target);
    return { prompt, target: candidates[0]!, routeReason: 'explicit', candidates, ambiguous: true };
  }

  const eligible = projects.filter(available);
  if (eligible.length === 0) return { error: '当前没有可接收任务的项目' };
  const scores = new Map(eligible.map((project) => [project.instance.instanceId, 0]));
  const promptTerms = terms(prompt);
  for (const project of eligible) {
    scores.set(project.instance.instanceId, descriptionScore(promptTerms, project));
  }
  const ranked = [...eligible].sort((a, b) => compareCandidates(a, b, scores));
  const bestScore = scores.get(ranked[0]!.instance.instanceId) ?? 0;
  const tied = ranked.filter((project) => (scores.get(project.instance.instanceId) ?? 0) === bestScore);
  if (bestScore > 0 && tied.length === 1) {
    return { prompt, target: target(ranked[0]!), routeReason: 'description', candidates: [target(ranked[0]!)], ambiguous: false };
  }

  // 活跃只能作为「唯一近期活跃」证据；有多个活跃或只有 lastOpenedAt 时绝不直派。
  if (bestScore === 0) {
    const active = eligible.filter((project) => project.active || project.activeTaskCount > 0);
    if (active.length === 1) {
      return { prompt, target: target(active[0]!), routeReason: 'recent-activity', candidates: [target(active[0]!)], ambiguous: false };
    }
    if (CONTINUATION_PATTERN.test(prompt)) {
      const withHistory = ranked.filter((project) => project.lastActivityAt !== null);
      if (withHistory.length > 0
        && (withHistory.length === 1 || withHistory[0]!.lastActivityAt !== withHistory[1]!.lastActivityAt)) {
        return { prompt, target: target(withHistory[0]!), routeReason: 'history', candidates: [target(withHistory[0]!)], ambiguous: false };
      }
    }
  }

  const candidates = ranked.map(target);
  return { prompt, target: candidates[0]!, routeReason: 'description', candidates, ambiguous: true };
}

function brief(prompt: string): string {
  const compact = prompt.replace(/\s+/g, ' ').trim();
  return compact.length <= 60 ? compact : `${compact.slice(0, 59)}…`;
}

/** 生成无 IO 的路由计划；任何一段歧义都会冻结整份计划，不能先派掉无歧义的那几段。 */
export function planAtlasCopilot(
  rawPrompt: string,
  projects: readonly AtlasCopilotProjectContext[],
): AtlasCopilotPlan {
  const prompt = rawPrompt.trim();
  if (!prompt) return { kind: 'rejected', error: '请输入要完成的工作' };
  if (prompt.startsWith('/')) {
    return { kind: 'rejected', error: 'Atlas 副驾接收自然语言；/ 命令仍在项目内命令面板直发' };
  }
  const pieces = splitSegments(prompt, projects);
  if (pieces.length === 0) return { kind: 'rejected', error: '请输入要完成的工作' };

  const routed: SegmentRouting[] = [];
  for (const piece of pieces) {
    const route = routeSegment(piece, projects);
    if ('error' in route) return { kind: 'rejected', error: route.error };
    routed.push(route);
  }
  const segments = routed.map((route, index) => ({
    prompt: route.prompt,
    target: route.target,
    routeReason: route.routeReason,
    dependsOn: index === 0 ? null : index - 1,
  }));
  if (routed.some((route) => route.ambiguous)) {
    const candidates = [...new Map(routed.flatMap((route) => route.candidates)
      .map((candidate) => [candidate.instanceId, candidate])).values()];
    return {
      kind: 'confirmation-required',
      confirmation: {
        question: `我理解为 ${segments.map((segment) => `${segment.target.projectName}项目的「${brief(segment.prompt)}」`).join(' + ')}，对吗？`,
        candidates,
        proposedSegments: segments,
      },
    };
  }
  return { kind: 'ready', segments };
}
