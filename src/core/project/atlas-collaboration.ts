/**
 * Atlas 跨项目显式数据通道（task_175）。
 *
 * 这里只定义信封与渲染规则，不读文件、不读库，也不持有 WorldState。来源项目能够
 * 进入目标项目的只有：一份被点名的契约快照，或一封 kind=xproject 的结构化消息。
 */

import type { CharacterTask } from '../types';

export interface AtlasProjectContractSnapshot {
  readonly sourceInstanceId: string;
  /** 相对于来源项目 `.stratix/contracts/` 的 POSIX 路径。 */
  readonly contractPath: string;
  readonly content: string;
  readonly sha256: string;
  readonly readOnly: true;
}

export interface AtlasContractInjectionInput {
  readonly sourceInstanceId: string;
  readonly targetInstanceId: string;
  readonly targetCharacterId: string;
  readonly contractPath: string;
  /** 目标项目自己的工作指令；不是来源项目的任务或会话上下文。 */
  readonly prompt: string;
  /** 发起这次投递的编排者；缺省 ui-copilot。 */
  readonly driver?: string;
}

export interface AtlasCrossProjectMessage {
  readonly id: string;
  readonly kind: 'xproject';
  readonly sourceInstanceId: string;
  readonly targetInstanceId: string;
  readonly subject: string;
  readonly body: string;
  /** 仅保存路径引用；投递过程不读取该 artifact，更不打包来源目录。 */
  readonly artifactPath: string | null;
  readonly createdAt: number;
  readonly deliveredAt: number | null;
  readonly deliveredTaskId: string | null;
}

export interface AtlasCrossProjectMessageInput {
  readonly sourceInstanceId: string;
  readonly targetInstanceId: string;
  readonly subject: string;
  readonly body: string;
  readonly artifactPath?: string | null;
}

export interface AtlasMessageDeliveryInput {
  readonly messageId: string;
  readonly targetCharacterId: string;
  /** 可选的目标项目处理指令，缺省只要求阅读并回复这封信。 */
  readonly prompt?: string;
  readonly driver?: string;
}

export type AtlasCollaborationFailureCode =
  | 'invalid-input'
  | 'not-found'
  | 'forbidden'
  | 'already-delivered'
  | 'assignment-failed'
  | 'persistence';

export interface AtlasCollaborationFailure {
  readonly ok: false;
  readonly code: AtlasCollaborationFailureCode;
  readonly error: string;
}

export type AtlasContractInjectionResult =
  | {
      readonly ok: true;
      readonly contract: AtlasProjectContractSnapshot;
      readonly task: CharacterTask;
    }
  | AtlasCollaborationFailure;

export type AtlasMessageSendResult =
  | { readonly ok: true; readonly message: AtlasCrossProjectMessage }
  | AtlasCollaborationFailure;

export type AtlasMessageDeliveryResult =
  | {
      readonly ok: true;
      readonly message: AtlasCrossProjectMessage;
      readonly task: CharacterTask;
    }
  | AtlasCollaborationFailure;

/** 契约正文与摘要在同一个不可变信封里，调用方可独立重算 sha256 校验。 */
export function renderAtlasContractInjection(
  contract: AtlasProjectContractSnapshot,
  prompt: string,
): string {
  return [
    '[ATLAS_PROJECT_CONTRACT]',
    '以下仅是副驾显式选择的只读契约，不是来源项目上下文。不得修改来源文件。',
    `sourceInstanceId: ${contract.sourceInstanceId}`,
    `contractPath: ${contract.contractPath}`,
    `readOnly: true`,
    `sha256: ${contract.sha256}`,
    '--- CONTRACT BEGIN ---',
    contract.content,
    '--- CONTRACT END ---',
    '[/ATLAS_PROJECT_CONTRACT]',
    '',
    prompt.trim(),
  ].join('\n');
}

/** 只渲染消息自己的字段；禁止在此拼接来源任务输出、会话、角色上下文或项目快照。 */
export function renderAtlasMessageDelivery(
  message: AtlasCrossProjectMessage,
  prompt?: string,
): string {
  return [
    '[ATLAS_XPROJECT_MESSAGE]',
    '这是一封跨项目来信，不是来源项目的完整上下文。请只依据信封内的数据处理。',
    `kind: ${message.kind}`,
    `messageId: ${message.id}`,
    `sourceInstanceId: ${message.sourceInstanceId}`,
    `targetInstanceId: ${message.targetInstanceId}`,
    `subject: ${message.subject}`,
    `artifactPath: ${message.artifactPath ?? '(none)'}`,
    '--- MESSAGE BODY BEGIN ---',
    message.body,
    '--- MESSAGE BODY END ---',
    '[/ATLAS_XPROJECT_MESSAGE]',
    '',
    prompt?.trim() || '请阅读这封来信，并在当前项目内处理或回复。',
  ].join('\n');
}
