/**
 * Atlas 系统级副驾：task_178 主通路为常驻 Kimi 会话 + 白名单 MCP，task_174 规则路由保留为降级。
 *
 * 副驾没有业务项目文件写口；主通路只能经专用 MCP 服务产生 Atlas 副作用，降级通路只有 TaskManager.assignTask。
 * 规则侧歧义计划有十分钟有效期。CLI 已发出工具调用后失败时禁止降级重放，避免重复派单。
 */

import {
  planAtlasCopilot,
  type AtlasCopilotAuditEntry,
  type AtlasCopilotHistoryMessage,
  type AtlasCopilotPlannedSegment,
  type AtlasCopilotProjectContext,
  type AtlasCopilotResultSegment,
  type AtlasCopilotStatusResult,
  type AtlasCopilotSubmitResult,
  type AtlasCopilotResultMetadata,
} from '../../core/project/atlas-copilot';
import type { CoreStore } from '../../core/store';
import type { TaskManager } from '../../core/task';
import {
  DEFAULT_INSTANCE_ID,
  type CharacterTask,
  type CharacterView,
} from '../../core/types';

import type { AtlasCollaborationService } from './atlas-collaboration-service';
import {
  createMemoryAtlasCopilotAudit,
  type AtlasCopilotAuditStore,
} from './atlas-copilot-audit';
import type { AtlasCopilotSessionService } from './atlas-copilot-session';
import type { AtlasJointDebugService } from './atlas-joint-debug-service';
import type { AtlasProjectionService } from './atlas-projection-service';
import type { InstanceRegistry } from './persistence/instance-loader';

export const ATLAS_COPILOT_CONFIRMATION_TTL_MS = 10 * 60 * 1000;
const REQUEST_HISTORY_LIMIT = 100;
const PENDING_CONFIRMATION_LIMIT = 100;
const TERMINAL_STATUSES = new Set(['completed', 'failed', 'cancelled']);

interface PendingConfirmation {
  readonly requestId: string;
  readonly prompt: string;
  readonly createdAt: number;
  readonly segments: readonly AtlasCopilotPlannedSegment[];
  readonly metadata?: AtlasCopilotResultMetadata;
}

interface MutableResultSegment extends AtlasCopilotResultSegment {
  dependsOnTaskId: string | null;
  taskId: string | null;
  characterId: string | null;
  characterName: string | null;
  status: AtlasCopilotResultSegment['status'];
  summary: string;
  settledAuditWritten: boolean;
}

interface RequestRecord {
  readonly requestId: string;
  readonly createdAt: number;
  readonly segments: MutableResultSegment[];
  readonly metadata?: AtlasCopilotResultMetadata;
}

export interface AtlasCopilotServiceOptions {
  readonly store: CoreStore;
  readonly registry: InstanceRegistry;
  readonly projection: AtlasProjectionService;
  readonly tasks: Pick<TaskManager, 'assignTask'>;
  /** 非活跃实例的名册只读口；缺省只读当前 WorldState.characters。 */
  readonly listCharacters?: (instanceId: string) => readonly CharacterView[];
  /** 项目契约描述只读口；缺省读 WorldState.projects。 */
  readonly projectDescription?: (instanceId: string) => string;
  readonly audit?: AtlasCopilotAuditStore;
  /** task_175：副驾显式选择契约/消息时使用的两条窄数据通道。 */
  readonly collaboration?: AtlasCollaborationService;
  /** task_176：显式结构化输入的三段式跨项目联调编排。 */
  readonly jointDebug?: AtlasJointDebugService;
  /** 常驻 CLI + 白名单 MCP 主通路；缺省保留旧嵌入式规则路由。 */
  readonly session?: AtlasCopilotSessionService;
  readonly now?: () => number;
  readonly logger?: (line: string) => void;
}

export interface AtlasCopilotService {
  readonly collaboration?: AtlasCollaborationService | null;
  readonly jointDebug?: AtlasJointDebugService | null;
  submit(prompt: string, confirmationId?: string): Promise<AtlasCopilotSubmitResult>;
  status(requestId: string): AtlasCopilotStatusResult | null;
  audit(limit?: number): readonly AtlasCopilotAuditEntry[];
  history(limit?: number): readonly AtlasCopilotHistoryMessage[];
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAffirmative(prompt: string): boolean {
  return /^(?:对|对的|是|是的|好|好的|确认|没错|正确|yes|y)\s*[。！!]*$/i.test(prompt.trim());
}

function statusLabel(status: AtlasCopilotResultSegment['status']): string {
  switch (status) {
    case 'queued': return '排队中';
    case 'running': return '执行中';
    case 'awaiting_approval': return '等待计划批准';
    case 'completed': return '已完成';
    case 'failed': return '失败';
    case 'cancelled': return '已取消';
    case 'missing': return '状态暂不可读';
  }
}

function publicSegment(segment: AtlasCopilotResultSegment): AtlasCopilotResultSegment {
  return {
    ...segment,
    target: { ...segment.target },
  };
}

export function createAtlasCopilotService(options: AtlasCopilotServiceOptions): AtlasCopilotService {
  const now = options.now ?? Date.now;
  const audit = options.audit ?? createMemoryAtlasCopilotAudit();
  const logger = options.logger ?? ((): void => undefined);
  const pending = new Map<string, PendingConfirmation>();
  const requests = new Map<string, RequestRecord>();
  let sequence = 0;

  const nextId = (prefix: string): string => `${prefix}_${now()}_${++sequence}`;
  const record = (
    requestId: string,
    action: AtlasCopilotAuditEntry['action'],
    details: Omit<AtlasCopilotAuditEntry, 'id' | 'requestId' | 'at' | 'action'> = {},
  ): void => {
    try {
      audit.append({ id: nextId('atlas_audit'), requestId, at: now(), action, ...details });
    } catch (error) {
      logger(`[atlas-copilot] 审计写入失败（${requestId}/${action}）：${describe(error)}`);
    }
  };

  const prune = (): void => {
    const cutoff = now() - ATLAS_COPILOT_CONFIRMATION_TTL_MS;
    for (const [id, item] of pending) {
      if (item.createdAt < cutoff) pending.delete(id);
    }
    while (pending.size > PENDING_CONFIRMATION_LIMIT) {
      const oldest = pending.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      pending.delete(oldest);
    }
    while (requests.size > REQUEST_HISTORY_LIMIT) {
      const oldest = requests.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      requests.delete(oldest);
    }
  };

  const contexts = async (): Promise<AtlasCopilotProjectContext[]> => {
    const projection = await options.projection.snapshot();
    const state = options.store.getState();
    return options.registry.list().map((instance) => {
      const summary = projection.instances.find((item) => item.instanceId === instance.instanceId);
      const project = state.projects?.find((item) => item.id === instance.projectId);
      return {
        instance,
        projectName: summary?.projectName || project?.name || instance.title,
        description: options.projectDescription?.(instance.instanceId) || project?.description || '',
        active: summary?.active ?? false,
        activeTaskCount: summary?.activeTaskCount ?? 0,
        lastActivityAt: summary?.lastActivityAt ?? null,
      };
    });
  };

  const charactersFor = (instanceId: string): readonly CharacterView[] => {
    if (options.listCharacters) return options.listCharacters(instanceId);
    const activeInstanceId = options.store.getState().activeInstanceId;
    return options.store.getState().characters.filter((character) =>
      character.instanceId === instanceId
      || (character.instanceId === undefined
        && instanceId === (activeInstanceId ?? DEFAULT_INSTANCE_ID)));
  };

  const chooseCharacter = (instanceId: string): CharacterView | null => {
    const tasks = options.store.getState().tasks ?? [];
    const workload = (characterId: string): number => tasks.filter((task) =>
      task.characterId === characterId && !TERMINAL_STATUSES.has(task.status)).length;
    return [...charactersFor(instanceId)].sort((a, b) =>
      workload(a.id) - workload(b.id) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))[0] ?? null;
  };

  const resultFor = (request: RequestRecord): AtlasCopilotStatusResult => {
    const segments = request.segments.map(publicSegment);
    const done = request.segments.every((segment) => TERMINAL_STATUSES.has(segment.status));
    const lines = request.segments.map((segment) => {
      const summary = segment.summary.trim() || statusLabel(segment.status);
      return `- ${segment.target.projectName}（${statusLabel(segment.status)}）：${summary}`;
    });
    return {
      ...request.metadata,
      kind: 'dispatched',
      requestId: request.requestId,
      done,
      reply: `Atlas 全局回复（${done ? '已汇总' : '执行中'}）\n${lines.join('\n')}`,
      segments,
    };
  };

  const dispatch = (
    requestId: string,
    plans: readonly AtlasCopilotPlannedSegment[],
    metadata?: AtlasCopilotResultMetadata,
  ): AtlasCopilotStatusResult => {
    const segments: MutableResultSegment[] = plans.map((plan, index) => ({
      ...plan,
      segmentId: `${requestId}_segment_${index + 1}`,
      dependsOnTaskId: null,
      taskId: null,
      characterId: null,
      characterName: null,
      status: 'queued',
      summary: '',
      settledAuditWritten: false,
    }));
    const request: RequestRecord = { requestId, createdAt: now(), segments, ...(metadata ? { metadata } : {}) };
    requests.delete(requestId);
    requests.set(requestId, request);
    prune();

    segments.forEach((segment, index) => {
      record(requestId, 'segment_planned', {
        prompt: segment.prompt,
        instanceId: segment.target.instanceId,
        segmentId: segment.segmentId,
        detail: `route=${segment.routeReason}; dependsOn=${segment.dependsOn ?? 'none'}`,
      });
      const character = chooseCharacter(segment.target.instanceId);
      if (!character) {
        segment.status = 'failed';
        segment.summary = '该项目没有可承接的 Agent，未派单';
        record(requestId, 'assignment_failed', {
          instanceId: segment.target.instanceId,
          segmentId: segment.segmentId,
          detail: segment.summary,
        });
        return;
      }
      segment.characterId = character.id;
      segment.characterName = character.name;
      record(requestId, 'assignment_started', {
        prompt: segment.prompt,
        instanceId: segment.target.instanceId,
        segmentId: segment.segmentId,
        detail: `character=${character.id}`,
      });
      let task: CharacterTask | null = null;
      try {
        task = options.tasks.assignTask({ characterId: character.id, prompt: segment.prompt });
      } catch (error) {
        segment.status = 'failed';
        segment.summary = `派单失败：${describe(error)}`;
      }
      if (!task) {
        if (segment.status !== 'failed') segment.summary = '派单被 core 拒绝，未创建任务';
        segment.status = 'failed';
        record(requestId, 'assignment_failed', {
          instanceId: segment.target.instanceId,
          segmentId: segment.segmentId,
          detail: segment.summary,
        });
        return;
      }
      segment.taskId = task.id;
      segment.status = task.status;
      segment.dependsOnTaskId = index > 0 ? segments[index - 1]?.taskId ?? null : null;
      record(requestId, 'task_assigned', {
        instanceId: segment.target.instanceId,
        segmentId: segment.segmentId,
        taskId: task.id,
        detail: `character=${character.id}; dependsOnTaskId=${segment.dependsOnTaskId ?? 'none'}`,
      });
    });
    return resultFor(request);
  };

  const submitRules = async (
    rawPrompt: string,
    confirmationId?: string,
    fallback?: { readonly requestId: string; readonly reason: string },
  ): Promise<AtlasCopilotSubmitResult> => {
      prune();
      const prompt = typeof rawPrompt === 'string' ? rawPrompt.trim() : '';
      const metadata: AtlasCopilotResultMetadata | undefined = fallback
        ? { mode: 'rules', degraded: true, degradationReason: fallback.reason }
        : undefined;
      if (confirmationId !== undefined) {
        const waiting = pending.get(confirmationId);
        if (!waiting) {
          return { ...metadata, kind: 'rejected', requestId: confirmationId, error: '确认已过期或不存在，请重新输入完整指令' };
        }
        if (!isAffirmative(prompt)) {
          return { ...metadata, kind: 'rejected', requestId: confirmationId, error: '尚未确认；请回复「对」，或重新输入点名项目的完整指令' };
        }
        pending.delete(confirmationId);
        record(confirmationId, 'received', { prompt, detail: 'confirmation accepted' });
        return dispatch(confirmationId, waiting.segments, waiting.metadata);
      }

      const requestId = fallback?.requestId ?? nextId('atlas_copilot');
      record(requestId, 'received', { prompt });
      let plan: ReturnType<typeof planAtlasCopilot>;
      try {
        plan = planAtlasCopilot(prompt, await contexts());
      } catch (error) {
        const message = `项目路由信息读取失败：${describe(error)}`;
        record(requestId, 'route_rejected', { detail: message });
        return { ...metadata, kind: 'rejected', requestId, error: message };
      }
      if (plan.kind === 'rejected') {
        record(requestId, 'route_rejected', { detail: plan.error });
        return { ...metadata, kind: 'rejected', requestId, error: plan.error };
      }
      if (plan.kind === 'confirmation-required') {
        pending.set(requestId, {
          requestId,
          prompt,
          createdAt: now(),
          segments: plan.confirmation.proposedSegments,
          ...(metadata ? { metadata } : {}),
        });
        record(requestId, 'route_confirmation', {
          prompt,
          detail: plan.confirmation.candidates.map((candidate) => candidate.instanceId).join(','),
        });
        return {
          ...metadata,
          kind: 'confirmation-required',
          requestId,
          question: plan.confirmation.question,
          candidates: plan.confirmation.candidates,
          proposedSegments: plan.confirmation.proposedSegments,
        };
      }
      return dispatch(requestId, plan.segments, metadata);
  };

  return {
    collaboration: options.collaboration ?? null,
    jointDebug: options.jointDebug ?? null,

    async submit(rawPrompt, confirmationId): Promise<AtlasCopilotSubmitResult> {
      const prompt = typeof rawPrompt === 'string' ? rawPrompt.trim() : '';
      // 已有规则确认单必须沿原通道收尾；/ 命令也保持旧语义，不送模型。
      if (!options.session || confirmationId !== undefined || prompt.length === 0 || prompt.startsWith('/')) {
        return submitRules(rawPrompt, confirmationId);
      }
      const requestId = nextId('atlas_copilot');
      record(requestId, 'received', { prompt, detail: 'channel=persistent-session' });
      const turn = await options.session.send({
        requestId,
        prompt,
        record: (action, details = {}) => record(requestId, action, details),
      });
      if (turn.status === 'completed') return turn.result;
      if (turn.status === 'busy') {
        return { kind: 'rejected', requestId, error: turn.reason, mode: 'session' };
      }
      if (!turn.safeToFallback) {
        return {
          kind: 'rejected',
          requestId,
          error: `${turn.reason}\n本轮已产生工具调用，为避免重复执行，未启用规则路由重放。请查看审计与任务状态后继续。`,
          mode: 'session',
        };
      }
      record(requestId, 'fallback', { detail: turn.reason });
      return submitRules(prompt, undefined, { requestId, reason: turn.reason });
    },

    status(requestId): AtlasCopilotStatusResult | null {
      prune();
      const request = requests.get(requestId);
      if (!request) return null;
      const tasks = options.store.getState().tasks ?? [];
      for (const segment of request.segments) {
        if (segment.taskId === null) continue;
        const task = tasks.find((item) => item.id === segment.taskId);
        if (!task) {
          segment.status = 'missing';
          segment.summary = '任务不在当前世界态中，请从任务历史核查';
          continue;
        }
        segment.status = task.status;
        segment.summary = task.output;
        if (TERMINAL_STATUSES.has(task.status) && !segment.settledAuditWritten) {
          segment.settledAuditWritten = true;
          record(requestId, 'task_settled', {
            instanceId: segment.target.instanceId,
            segmentId: segment.segmentId,
            taskId: task.id,
            detail: `status=${task.status}; summary=${task.output}`,
          });
        }
      }
      return resultFor(request);
    },

    audit(limit): readonly AtlasCopilotAuditEntry[] {
      return audit.list(limit);
    },

    history(limit): readonly AtlasCopilotHistoryMessage[] {
      return options.session?.history(limit) ?? [];
    },
  };
}
