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
import {
  atlasTaskDependencyHandoff,
  evaluateAtlasTaskDependency,
  renderAtlasTaskDependencyPrompt,
} from '../../core/project/atlas-task-dependency';
import type { CoreStore } from '../../core/store';
import { DEFAULT_TASK_DRIVER, normalizeTaskDriver, type TaskManager } from '../../core/task';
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
import type { TaskResultRelation } from './task-result';

export const ATLAS_COPILOT_CONFIRMATION_TTL_MS = 10 * 60 * 1000;
const REQUEST_HISTORY_LIMIT = 100;
const PENDING_CONFIRMATION_LIMIT = 100;
const TERMINAL_STATUSES = new Set(['completed', 'failed', 'cancelled']);
const RESULT_TERMINAL_STATUSES = new Set([...TERMINAL_STATUSES, 'blocked']);
const MAX_STRUCTURED_SEGMENTS = 32;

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
  readonly driver: string;
  readonly segments: MutableResultSegment[];
  readonly metadata?: AtlasCopilotResultMetadata;
}

export interface AtlasCopilotDispatchSegmentInput {
  readonly instanceId: string;
  readonly prompt: string;
  readonly characterId?: string;
  /** 从前一段实例读取并随摘要注入；只允许非首段声明。 */
  readonly contractPath?: string;
}

export interface AtlasCopilotDispatchInput {
  readonly segments: readonly AtlasCopilotDispatchSegmentInput[];
  /** 公共 MCP 外部 agent 的来源；缺省为内置副驾。 */
  readonly driver?: string;
}

export interface AtlasCopilotServiceOptions {
  readonly store: CoreStore;
  readonly registry: InstanceRegistry;
  readonly projection: AtlasProjectionService;
  readonly tasks: Pick<TaskManager, 'assignTask'>;
  /** 与 core manager 同一仲裁口；用于把非活跃 driver 的原因放进编排结果，而非泛化失败。 */
  readonly authorizeDriver?: (instanceId: string, driver: string) => string | null;
  /** 非活跃实例的名册只读口；缺省只读当前 WorldState.characters。 */
  readonly listCharacters?: (instanceId: string) => readonly CharacterView[];
  /** 项目契约描述只读口；缺省读 WorldState.projects。 */
  readonly projectDescription?: (instanceId: string) => string;
  readonly audit?: AtlasCopilotAuditStore;
  /** 缺省 true：独立服务自记 task_assigned；生产 boot 置 false，由 core 事实点统一记，避免双行。 */
  readonly auditTasks?: boolean;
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
  /** 常驻副驾 MCP 的结构化入口；与自然语言降级共用下面的串行依赖执行器。 */
  dispatch(input: AtlasCopilotDispatchInput): Promise<AtlasCopilotStatusResult>;
  status(requestId: string): AtlasCopilotStatusResult | null;
  /** 按已建任务 id 读取既有有序链投影；只读，不推进依赖或派新单。 */
  taskRelation?: (taskId: string) => TaskResultRelation | null;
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
    case 'blocked': return '已阻断';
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
      audit.append({
        id: nextId('atlas_audit'),
        requestId,
        at: now(),
        action,
        driver: requests.get(requestId)?.driver ?? DEFAULT_TASK_DRIVER,
        ...details,
      });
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
    const done = request.segments.every((segment) => RESULT_TERMINAL_STATUSES.has(segment.status));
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

  const blockFollowing = (request: RequestRecord, index: number, reason: string): void => {
    for (let cursor = index; cursor < request.segments.length; cursor += 1) {
      const segment = request.segments[cursor]!;
      if (segment.taskId !== null || segment.settledAuditWritten) continue;
      segment.status = 'blocked';
      segment.summary = reason;
      segment.settledAuditWritten = true;
      record(request.requestId, 'assignment_blocked', {
        instanceId: segment.target.instanceId,
        segmentId: segment.segmentId,
        detail: reason,
      });
    }
  };

  const assignSegment = (request: RequestRecord, segment: MutableResultSegment): void => {
    const driverRejection = options.authorizeDriver?.(segment.target.instanceId, request.driver);
    if (driverRejection) {
      segment.status = 'failed';
      segment.summary = driverRejection;
      record(request.requestId, 'assignment_failed', {
        instanceId: segment.target.instanceId,
        segmentId: segment.segmentId,
        detail: driverRejection,
      });
      return;
    }
    const predecessor = segment.dependsOn === null ? null : request.segments[segment.dependsOn];
    const sourceTask = predecessor?.taskId
      ? (options.store.getState().tasks ?? []).find((task) => task.id === predecessor.taskId)
      : null;
    if (predecessor && (!sourceTask || sourceTask.status !== 'completed')) {
      segment.status = 'blocked';
      segment.summary = '前序任务尚未 completed，本段未派单';
      return;
    }
    const character = segment.characterId
      ? charactersFor(segment.target.instanceId).find((item) => item.id === segment.characterId) ?? null
      : chooseCharacter(segment.target.instanceId);
    if (!character) {
      segment.status = 'failed';
      segment.summary = segment.characterId
        ? `点名的 Agent 不属于该项目或不存在：${segment.characterId}，未派单`
        : '该项目没有可承接的 Agent，未派单';
      record(request.requestId, 'assignment_failed', {
        instanceId: segment.target.instanceId,
        segmentId: segment.segmentId,
        detail: segment.summary,
      });
      return;
    }
    segment.characterId = character.id;
    segment.characterName = character.name;
    record(request.requestId, 'assignment_started', {
      prompt: segment.prompt,
      instanceId: segment.target.instanceId,
      segmentId: segment.segmentId,
      detail: `character=${character.id}`,
    });

    const prompt = predecessor && sourceTask
      ? renderAtlasTaskDependencyPrompt(
          atlasTaskDependencyHandoff(sourceTask, predecessor.target.instanceId),
          segment.prompt,
        )
      : segment.prompt;
    let task: CharacterTask | null = null;
    try {
      if (segment.contractPath && predecessor) {
        if (!options.collaboration) throw new Error('只读契约交接服务未接入');
        const injected = options.collaboration.injectContract({
          sourceInstanceId: predecessor.target.instanceId,
          targetInstanceId: segment.target.instanceId,
          targetCharacterId: character.id,
          contractPath: segment.contractPath,
          prompt,
          driver: request.driver,
        });
        if (!injected.ok) throw new Error(injected.error);
        task = injected.task;
      } else {
        task = options.tasks.assignTask({ characterId: character.id, prompt, driver: request.driver });
      }
    } catch (error) {
      segment.status = 'failed';
      segment.summary = `派单失败：${describe(error)}`;
    }
    if (!task) {
      if (segment.status !== 'failed') segment.summary = '派单被 core 拒绝，未创建任务';
      segment.status = 'failed';
      record(request.requestId, 'assignment_failed', {
        instanceId: segment.target.instanceId,
        segmentId: segment.segmentId,
        detail: segment.summary,
      });
      return;
    }
    segment.taskId = task.id;
    segment.status = task.status;
    segment.summary = '';
    if (options.auditTasks !== false) {
      record(request.requestId, 'task_assigned', {
        instanceId: segment.target.instanceId,
        segmentId: segment.segmentId,
        taskId: task.id,
        detail: `character=${character.id}; dependsOnTaskId=${segment.dependsOnTaskId ?? 'none'}; contract=${segment.contractPath ?? 'none'}`,
      });
    }
  };

  /** 每次调用最多沿真实终态向前推进；任何等待/失败都会阻止更后面的段建单。 */
  const refresh = (request: RequestRecord): void => {
    const tasks = options.store.getState().tasks ?? [];
    for (let index = 0; index < request.segments.length; index += 1) {
      const segment = request.segments[index]!;
      if (segment.taskId !== null) {
        const task = tasks.find((item) => item.id === segment.taskId);
        if (!task) {
          segment.status = 'missing';
          segment.summary = '任务不在当前世界态中，请从任务历史核查';
        } else {
          segment.status = task.status;
          segment.summary = task.output;
          if (TERMINAL_STATUSES.has(task.status) && !segment.settledAuditWritten) {
            segment.settledAuditWritten = true;
            record(request.requestId, 'task_settled', {
              instanceId: segment.target.instanceId,
              segmentId: segment.segmentId,
              taskId: task.id,
              detail: `status=${task.status}; summary=${task.output}`,
            });
          }
        }
      }
      if (segment.status === 'completed') continue;
      const next = request.segments[index + 1];
      if (next?.dependsOn === index) next.dependsOnTaskId = segment.taskId;
      if (segment.status === 'failed' || segment.status === 'cancelled') {
        const label = segment.status === 'failed' ? '失败' : '已取消';
        blockFollowing(request, index + 1, `前序任务 ${segment.taskId ?? segment.segmentId} ${label}，本段未派单`);
        break;
      }
      if (segment.status === 'blocked' && segment.settledAuditWritten) break;

      if (segment.taskId === null) {
        const predecessor = segment.dependsOn === null ? null : request.segments[segment.dependsOn];
        if (!predecessor) {
          segment.status = 'queued';
          assignSegment(request, segment);
        } else {
          segment.dependsOnTaskId = predecessor.taskId;
          if (predecessor.status === 'completed') {
            segment.status = 'queued';
            assignSegment(request, segment);
          } else if (predecessor.status === 'failed' || predecessor.status === 'cancelled'
            || (predecessor.status === 'blocked' && predecessor.settledAuditWritten)) {
            blockFollowing(request, index, predecessor.summary || '前序段未成功完成，本段未派单');
          } else {
            const sourceTask = predecessor.taskId
              ? tasks.find((task) => task.id === predecessor.taskId)
              : null;
            const decision = evaluateAtlasTaskDependency(sourceTask);
            segment.status = 'blocked';
            segment.summary = decision.kind === 'blocked' ? decision.summary : decision.kind === 'wait'
              ? decision.summary
              : '等待前序任务完成后派单';
          }
        }
      }
      const assignedStatus = segment.status as AtlasCopilotResultSegment['status'];
      const dependent = request.segments[index + 1];
      if (dependent?.dependsOn === index) dependent.dependsOnTaskId = segment.taskId;
      if (assignedStatus === 'failed' || assignedStatus === 'cancelled') {
        blockFollowing(request, index + 1, `前序段 ${segment.segmentId} 未成功完成，本段未派单`);
      }
      if (assignedStatus !== 'completed') break;
    }
  };

  const dispatch = (
    requestId: string,
    plans: readonly AtlasCopilotPlannedSegment[],
    metadata?: AtlasCopilotResultMetadata,
    driver = DEFAULT_TASK_DRIVER,
  ): AtlasCopilotStatusResult => {
    const segments: MutableResultSegment[] = plans.map((plan, index) => ({
      ...plan,
      segmentId: `${requestId}_segment_${index + 1}`,
      dependsOnTaskId: null,
      taskId: null,
      characterId: plan.characterId ?? null,
      characterName: null,
      status: plan.dependsOn === null ? 'queued' : 'blocked',
      summary: plan.dependsOn === null ? '' : '等待前序任务 completed 后派单',
      settledAuditWritten: false,
    }));
    const request: RequestRecord = {
      requestId,
      createdAt: now(),
      driver,
      segments,
      ...(metadata ? { metadata } : {}),
    };
    requests.delete(requestId);
    requests.set(requestId, request);
    prune();
    for (const segment of segments) {
      record(requestId, 'segment_planned', {
        prompt: segment.prompt,
        instanceId: segment.target.instanceId,
        segmentId: segment.segmentId,
        detail: `route=${segment.routeReason}; dependsOn=${segment.dependsOn ?? 'none'}`,
      });
    }
    refresh(request);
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

    async dispatch(input): Promise<AtlasCopilotStatusResult> {
      const driver = normalizeTaskDriver(input.driver ?? DEFAULT_TASK_DRIVER);
      if (!driver) throw new Error('driver 不能含空白或控制字符，且最长 100 字');
      if (!Array.isArray(input.segments) || input.segments.length === 0
        || input.segments.length > MAX_STRUCTURED_SEGMENTS) {
        throw new Error(`有序派单需要 1-${MAX_STRUCTURED_SEGMENTS} 个任务段`);
      }
      const available = await contexts();
      const plans = input.segments.map((segment, index): AtlasCopilotPlannedSegment => {
        const project = available.find((item) => item.instance.instanceId === segment.instanceId);
        if (!project || project.instance.archived || project.instance.status === 'archived'
          || project.instance.status === 'missing' || project.instance.missing === true) {
          throw new Error(`任务段 ${index + 1} 的项目不存在、已归档或目录缺失：${segment.instanceId}`);
        }
        const prompt = typeof segment.prompt === 'string' ? segment.prompt.trim() : '';
        if (!prompt) throw new Error(`任务段 ${index + 1} 的 prompt 不能为空`);
        const contractPath = segment.contractPath?.trim();
        if (index === 0 && contractPath) throw new Error('首段没有前序项目，不能声明 contractPath');
        if (contractPath && input.segments[index - 1]?.instanceId === segment.instanceId) {
          throw new Error('contractPath 只用于跨项目只读契约交接；同项目请直接在工作指令中说明路径');
        }
        return {
          prompt,
          target: {
            instanceId: project.instance.instanceId,
            projectId: project.instance.projectId,
            projectName: project.projectName,
          },
          routeReason: 'explicit',
          dependsOn: index === 0 ? null : index - 1,
          ...(segment.characterId ? { characterId: segment.characterId } : {}),
          ...(contractPath ? { contractPath } : {}),
        };
      });
      const requestId = nextId('atlas_copilot');
      record(requestId, 'received', { detail: `channel=structured-mcp; segments=${plans.length}`, driver });
      return dispatch(requestId, plans, { mode: 'session' }, driver);
    },

    status(requestId): AtlasCopilotStatusResult | null {
      prune();
      const request = requests.get(requestId);
      if (!request) return null;
      refresh(request);
      return resultFor(request);
    },

    taskRelation(taskId): TaskResultRelation | null {
      const tasks = options.store.getState().tasks ?? [];
      for (const request of requests.values()) {
        const selected = request.segments.find((segment) => segment.taskId === taskId);
        if (!selected) continue;
        const segments = request.segments.map((segment) => {
          const current = segment.taskId ? tasks.find((task) => task.id === segment.taskId) : null;
          return {
            source: 'atlas_dispatch' as const,
            requestId: request.requestId,
            segmentId: segment.segmentId,
            instanceId: segment.target.instanceId,
            characterId: segment.characterId,
            taskId: segment.taskId,
            status: current?.status ?? segment.status,
            summary: current?.output ?? segment.summary,
            dependsOnTaskId: segment.dependsOnTaskId,
          };
        });
        return {
          dependsOn: selected.dependsOnTaskId ? [selected.dependsOnTaskId] : [],
          segments,
        };
      }
      return null;
    },

    audit(limit): readonly AtlasCopilotAuditEntry[] {
      return audit.list(limit);
    },

    history(limit): readonly AtlasCopilotHistoryMessage[] {
      return options.session?.history(limit) ?? [];
    },
  };
}
