/**
 * Atlas 副驾审计口。默认内存实现用于嵌入式与单测；生产由 node 适配器追加 JSONL。
 * 审计覆盖规则路由、常驻会话消息与 MCP 调用；服务工作区仍不提供业务文件写能力。
 */

import type { AtlasCopilotAuditEntry } from '../../core/project/atlas-copilot';

export const ATLAS_COPILOT_AUDIT_LIMIT = 200;

export interface AtlasCopilotAuditStore {
  append(entry: AtlasCopilotAuditEntry): void;
  list(limit?: number): readonly AtlasCopilotAuditEntry[];
}

function boundedLimit(limit: number | undefined): number {
  if (limit === undefined) return 50;
  if (!Number.isInteger(limit) || limit <= 0) return 0;
  return Math.min(limit, ATLAS_COPILOT_AUDIT_LIMIT);
}

export function createMemoryAtlasCopilotAudit(
  initial: readonly AtlasCopilotAuditEntry[] = [],
): AtlasCopilotAuditStore {
  let entries = [...initial];
  return {
    append(entry): void {
      entries.push(Object.freeze({ ...entry }));
      if (entries.length > ATLAS_COPILOT_AUDIT_LIMIT) {
        entries = entries.slice(entries.length - ATLAS_COPILOT_AUDIT_LIMIT);
      }
    },
    list(limit): readonly AtlasCopilotAuditEntry[] {
      const count = boundedLimit(limit);
      return count === 0 ? [] : entries.slice(-count).reverse();
    },
  };
}
