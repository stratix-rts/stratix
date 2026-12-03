import fs from 'fs';
import os from 'os';
import path from 'path';

import type { AtlasCopilotAuditEntry } from '../../../core/project/atlas-copilot';
import { createNodeAtlasCopilotAudit } from '../../services/persistence/atlas-copilot-audit-node';

describe('Atlas 副驾 JSONL 审计', () => {
  it('只追加自己的审计文件，重启读取仍保留调度记录并限制窗口', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-copilot-audit-'));
    const file = path.join(dir, 'atlas-copilot-audit.jsonl');
    const projectFile = path.join(dir, 'business.ts');
    fs.writeFileSync(projectFile, 'export const untouched = true;\n');
    try {
      const audit = createNodeAtlasCopilotAudit(file);
      for (let index = 0; index < 3; index += 1) {
        const entry: AtlasCopilotAuditEntry = {
          id: `audit_${index}`,
          requestId: 'request_1',
          at: index,
          action: index === 2 ? 'task_assigned' : 'segment_planned',
          taskId: index === 2 ? 'task_1' : undefined,
        };
        audit.append(entry);
      }
      expect(createNodeAtlasCopilotAudit(file).list(2).map((entry) => entry.id)).toEqual([
        'audit_2', 'audit_1',
      ]);
      expect(fs.readFileSync(projectFile, 'utf8')).toBe('export const untouched = true;\n');
      expect(fs.readdirSync(dir).sort()).toEqual(['atlas-copilot-audit.jsonl', 'business.ts']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
