/** Atlas 副驾审计的 Node 落盘：只追加自己的 JSONL；读取限制在尾部窗口。 */

import fs from 'fs';
import path from 'path';

import type { AtlasCopilotAuditEntry } from '../../../core/project/atlas-copilot';
import { ATLAS_COPILOT_AUDIT_LIMIT, type AtlasCopilotAuditStore } from '../atlas-copilot-audit';

const AUDIT_READ_BYTES = 256 * 1024;

function validEntry(value: unknown): value is AtlasCopilotAuditEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Partial<AtlasCopilotAuditEntry>;
  return typeof entry.id === 'string'
    && typeof entry.requestId === 'string'
    && typeof entry.at === 'number'
    && typeof entry.action === 'string';
}

export function createNodeAtlasCopilotAudit(filePath: string): AtlasCopilotAuditStore {
  return {
    append(entry): void {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.appendFileSync(filePath, `${JSON.stringify(entry)}\n`, { encoding: 'utf8', flag: 'a' });
    },

    list(limit = 50): readonly AtlasCopilotAuditEntry[] {
      const count = Number.isInteger(limit) && limit > 0
        ? Math.min(limit, ATLAS_COPILOT_AUDIT_LIMIT)
        : 0;
      if (count === 0 || !fs.existsSync(filePath)) return [];
      const size = fs.statSync(filePath).size;
      const length = Math.min(size, AUDIT_READ_BYTES);
      const offset = size - length;
      const buffer = Buffer.alloc(length);
      const fd = fs.openSync(filePath, 'r');
      try {
        fs.readSync(fd, buffer, 0, length, offset);
      } finally {
        fs.closeSync(fd);
      }
      let text = buffer.toString('utf8');
      if (offset > 0) text = text.slice(text.indexOf('\n') + 1);
      const entries: AtlasCopilotAuditEntry[] = [];
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        try {
          const parsed: unknown = JSON.parse(line);
          if (validEntry(parsed)) entries.push(parsed);
        } catch {
          // 最后一行若恰逢进程中断，只跳过坏行；绝不改写审计文件。
        }
      }
      return entries.slice(-count).reverse();
    },
  };
}
