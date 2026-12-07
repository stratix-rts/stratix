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

/**
 * 码点长度（不是 UTF-16 code unit）—— 与 core 的 assignTask、MCP 工具的 countCodePoints
 * 同一把尺子（MAX_TASK_PROMPT_LEN 的单位就是码点，@since task_272）。
 * why 自己写一份而不从 core import：core 的 codePointLength 没有导出，app → core 的分层
 *   允许 import，但为一个 3 行纯函数开 core 的导出面不值（core/task/manager.ts 同理）。
 */
function codePointLength(text: string): number {
  return Array.from(text).length;
}

/**
 * 长度守门的失败信封 —— 文案写「码点」：上限的单位就是码点（此前这里写「字」，与实际口径不符）。
 */
function tooLong(): AtlasCollaborationFailure {
  return failure('invalid-input', `信封与工作指令超过任务 ${MAX_TASK_PROMPT_LEN} 码点上限`);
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

  /**
   * 派单闸门。
   * @param prompt 工作指令（副驾/用户给的内容）—— 长度上限按**它**判。
   * @param taskPrompt 实际投给 core 的任务提示（信封 + 指令）—— 由 core 再守一道。
   */
  const assign = (
    targetCharacterId: string,
    prompt: string,
    taskPrompt: string,
    driver = DEFAULT_TASK_DRIVER,
  ) => {
    // 长度上限按**码点**判（@since task_276）—— 与 core 的 assignTask、MCP 工具的
    //   countCodePoints 同一把尺子（MAX_TASK_PROMPT_LEN 的单位就是码点）。
    // why 改口径：此前这里按 UTF-16 code unit 判（prompt.length）—— 一个星平面字符
    //   （emoji 等）占 2 个单元，于是「19999 个 emoji」的指令在 core / MCP（按码点）放行、
    //   在这里（按单元）被拒，同一批输入两个入口结论相反（task_272 §4 遗留）。
    // why 量的是**工作指令**而不是「信封 + 指令」：core 的 assignTask 在直派路径上量的
    //   就是指令本身（且量的是 trim 后的那一份，这里同样量 trim 后的指令）⇒ 同一条指令
    //   在两个入口的结论一致。信封是本服务加的固定开销，「信封 + 指令」的合计上限由
    //   core 兜底（见下面 assignTask 失败分支）。
    if (codePointLength(prompt) > MAX_TASK_PROMPT_LEN) {
      return tooLong();
    }
    const task = options.tasks.assignTask({ characterId: targetCharacterId, prompt: taskPrompt, driver });
    if (!task) {
      // core 拒收时先分清「太长」与「其它原因」：合计超上限时如实报长度（口径同为码点），
      //   别把「超上限」误报成「创建失败」（此前这一区间报的就是长度错误，别退回去）。
      if (codePointLength(taskPrompt) > MAX_TASK_PROMPT_LEN) {
        return tooLong();
      }
      return failure('assignment-failed', '目标任务创建失败，消息/契约未投递');
    }
    return task;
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
        input.prompt.trim(),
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
        (input.prompt ?? '').trim(),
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
