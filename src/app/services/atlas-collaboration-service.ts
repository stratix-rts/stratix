/**
 * Atlas 副驾的跨项目契约与消息通道（task_175）。
 *
 * 依赖刻意收窄为实例注册表、目标项目名册、单文件契约读口、信箱和 task.assign。
 * 本服务没有 CoreStore / InstanceDataSource / session / transport 读口，因此结构上
 * 不可能镜像来源项目的全量上下文。
 */

import {
  renderAtlasContractInjection,
  renderAtlasMessageDelivery,
  type AtlasCollaborationFailure,
  type AtlasContractInjectionInput,
  type AtlasContractInjectionResult,
  type AtlasCrossProjectMessage,
  type AtlasCrossProjectMessageInput,
  type AtlasMessageDeliveryInput,
  type AtlasMessageDeliveryResult,
  type AtlasMessageSendResult,
  type AtlasProjectContractSnapshot,
} from '../../core/project/atlas-collaboration';
import { DEFAULT_TASK_DRIVER, type TaskManager } from '../../core/task';
import { MAX_TASK_PROMPT_LEN, type CharacterView } from '../../core/types';

import type { AtlasCrossProjectMessageStore } from './atlas-xproject-message-store';
import type { InstanceRegistry } from './persistence/instance-loader';

export interface AtlasCollaborationServiceOptions {
  readonly registry: InstanceRegistry;
  readonly tasks: Pick<TaskManager, 'assignTask'>;
  /** 只读目标项目名册，用于保证任务真的落在接收方进程/项目。 */
  readonly listCharacters: (instanceId: string) => readonly CharacterView[];
  readonly readContract: (
    sourceInstanceId: string,
    contractPath: string,
  ) => AtlasProjectContractSnapshot;
  readonly verifyContract: (snapshot: AtlasProjectContractSnapshot) => boolean;
  readonly mailbox: AtlasCrossProjectMessageStore;
  readonly now?: () => number;
}

export interface AtlasCollaborationService {
  injectContract(input: AtlasContractInjectionInput): AtlasContractInjectionResult;
  sendMessage(input: AtlasCrossProjectMessageInput): AtlasMessageSendResult;
  listMessages(targetInstanceId: string, limit?: number): readonly AtlasCrossProjectMessage[];
  getMessage(messageId: string): AtlasCrossProjectMessage | null;
  deliverMessage(input: AtlasMessageDeliveryInput): AtlasMessageDeliveryResult;
}

function failure(
  code: AtlasCollaborationFailure['code'],
  error: string,
): AtlasCollaborationFailure {
  return { ok: false, code, error };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createAtlasCollaborationService(
  options: AtlasCollaborationServiceOptions,
): AtlasCollaborationService {
  const now = options.now ?? Date.now;
  let sequence = 0;

  const checkProjects = (sourceInstanceId: string, targetInstanceId: string): AtlasCollaborationFailure | null => {
    if (sourceInstanceId === targetInstanceId) {
      return failure('invalid-input', '跨项目通道的来源与目标不能是同一项目');
    }
    const source = options.registry.get(sourceInstanceId);
    const target = options.registry.get(targetInstanceId);
    if (!source || !target) return failure('not-found', '来源或目标项目不在 Atlas 注册表中');
    if (source.archived || source.status === 'archived' || source.status === 'missing'
      || target.archived || target.status === 'archived' || target.status === 'missing') {
      return failure('forbidden', '归档或缺失项目不能使用跨项目通道');
    }
    return null;
  };

  const targetCharacter = (targetInstanceId: string, targetCharacterId: string): CharacterView | null => {
    return options.listCharacters(targetInstanceId)
      .find((character) => character.id === targetCharacterId) ?? null;
  };

  const assign = (targetCharacterId: string, prompt: string, driver = DEFAULT_TASK_DRIVER) => {
    if (prompt.length > MAX_TASK_PROMPT_LEN) {
      return failure('invalid-input', `信封与工作指令超过任务 ${MAX_TASK_PROMPT_LEN} 字上限`);
    }
    const task = options.tasks.assignTask({ characterId: targetCharacterId, prompt, driver });
    return task ?? failure('assignment-failed', '目标任务创建失败，消息/契约未投递');
  };

  return {
    injectContract(input): AtlasContractInjectionResult {
      const invalid = checkProjects(input.sourceInstanceId, input.targetInstanceId);
      if (invalid) return invalid;
      if (!input.prompt.trim()) return failure('invalid-input', '契约注入必须带目标项目工作指令');
      if (!targetCharacter(input.targetInstanceId, input.targetCharacterId)) {
        return failure('forbidden', '承接 Agent 不属于目标项目，拒绝注入');
      }
      let contract: AtlasProjectContractSnapshot;
      try {
        contract = options.readContract(input.sourceInstanceId, input.contractPath);
        if (contract.sourceInstanceId !== input.sourceInstanceId || !contract.readOnly
          || !options.verifyContract(contract)) {
          return failure('invalid-input', '契约快照来源、只读标记或 sha256 校验不合法');
        }
      } catch (error) {
        return failure('invalid-input', `只读契约读取失败：${describe(error)}`);
      }
      const assigned = assign(
        input.targetCharacterId,
        renderAtlasContractInjection(contract, input.prompt),
        input.driver,
      );
      return 'id' in assigned ? { ok: true, contract, task: assigned } : assigned;
    },

    sendMessage(input): AtlasMessageSendResult {
      const invalid = checkProjects(input.sourceInstanceId, input.targetInstanceId);
      if (invalid) return invalid;
      const subject = input.subject.trim();
      const body = input.body.trim();
      const artifactPath = input.artifactPath?.trim() || null;
      if (!subject || !body) return failure('invalid-input', '消息主题与正文不能为空');
      if (subject.length > 200 || body.length > 12_000 || (artifactPath?.length ?? 0) > 4_096) {
        return failure('invalid-input', '消息主题、正文或 artifact 路径超过通道上限');
      }
      try {
        const message = options.mailbox.append({
          id: `atlas_xproject_${now()}_${++sequence}`,
          sourceInstanceId: input.sourceInstanceId,
          targetInstanceId: input.targetInstanceId,
          subject,
          body,
          artifactPath,
          createdAt: now(),
        });
        return { ok: true, message };
      } catch (error) {
        return failure('persistence', `跨项目消息落库失败：${describe(error)}`);
      }
    },

    listMessages(targetInstanceId, limit): readonly AtlasCrossProjectMessage[] {
      return options.mailbox.listByTarget(targetInstanceId, limit);
    },

    getMessage(messageId): AtlasCrossProjectMessage | null {
      return options.mailbox.get(messageId);
    },

    deliverMessage(input): AtlasMessageDeliveryResult {
      const message = options.mailbox.get(input.messageId);
      if (!message) return failure('not-found', '跨项目消息不存在');
      if (message.deliveredTaskId !== null) {
        return failure('already-delivered', `消息已投递到任务 ${message.deliveredTaskId}`);
      }
      if (!targetCharacter(message.targetInstanceId, input.targetCharacterId)) {
        return failure('forbidden', '承接 Agent 不属于消息目标项目，拒绝投递');
      }
      const assigned = assign(
        input.targetCharacterId,
        renderAtlasMessageDelivery(message, input.prompt),
        input.driver,
      );
      if (!('id' in assigned)) return assigned;
      try {
        const delivered = options.mailbox.markDelivered(message.id, assigned.id, now());
        if (!delivered || delivered.deliveredTaskId !== assigned.id) {
          return failure('persistence', '任务已创建，但消息投递回执落库失败，请按任务 id 核查');
        }
        return { ok: true, message: delivered, task: assigned };
      } catch (error) {
        return failure('persistence', `任务 ${assigned.id} 已创建，但投递回执落库失败：${describe(error)}`);
      }
    },
  };
}
