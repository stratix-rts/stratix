/** kind=xproject 信箱的存储端口与内存实现。生产实现见 persistence/atlas-xproject-message-dao。 */

import type {
  AtlasCrossProjectMessage,
  AtlasCrossProjectMessageInput,
} from '../../core/project/atlas-collaboration';

export interface AtlasNewCrossProjectMessage extends AtlasCrossProjectMessageInput {
  readonly id: string;
  readonly createdAt: number;
}

export interface AtlasCrossProjectMessageStore {
  append(message: AtlasNewCrossProjectMessage): AtlasCrossProjectMessage;
  get(messageId: string): AtlasCrossProjectMessage | null;
  listByTarget(targetInstanceId: string, limit?: number): readonly AtlasCrossProjectMessage[];
  /** 只允许补投递回执，不允许改写来源、目标、主题、正文或 artifact。 */
  markDelivered(messageId: string, taskId: string, deliveredAt: number): AtlasCrossProjectMessage | null;
}

function immutable(message: AtlasCrossProjectMessage): AtlasCrossProjectMessage {
  return Object.freeze({ ...message });
}

export function createMemoryAtlasCrossProjectMessageStore(
  initial: readonly AtlasCrossProjectMessage[] = [],
): AtlasCrossProjectMessageStore {
  const messages = new Map(initial.map((message) => [message.id, immutable(message)]));
  return {
    append(input): AtlasCrossProjectMessage {
      if (messages.has(input.id)) throw new Error(`跨项目消息 id 重复：${input.id}`);
      const message = immutable({
        ...input,
        kind: 'xproject',
        artifactPath: input.artifactPath ?? null,
        deliveredAt: null,
        deliveredTaskId: null,
      });
      messages.set(message.id, message);
      return message;
    },
    get(messageId): AtlasCrossProjectMessage | null {
      return messages.get(messageId) ?? null;
    },
    listByTarget(targetInstanceId, limit = 100): readonly AtlasCrossProjectMessage[] {
      if (!Number.isInteger(limit) || limit <= 0) return [];
      return [...messages.values()]
        .filter((message) => message.targetInstanceId === targetInstanceId)
        .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id))
        .slice(0, Math.min(limit, 200));
    },
    markDelivered(messageId, taskId, deliveredAt): AtlasCrossProjectMessage | null {
      const current = messages.get(messageId);
      if (!current) return null;
      if (current.deliveredTaskId !== null) return current;
      const delivered = immutable({ ...current, deliveredAt, deliveredTaskId: taskId });
      messages.set(messageId, delivered);
      return delivered;
    },
  };
}
