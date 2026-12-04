/** 默认副驾的 Node 持久化：与 workspaces.json 同目录、同事务外原子替换口径。 */

import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';

import { AGENT_KINDS, type BuiltinAgentKind } from '../../../core/types';

export const DEFAULT_ATLAS_COPILOT_AGENT: BuiltinAgentKind = 'kimi';
export const ATLAS_COPILOT_AGENT_FILENAME = 'copilot-agent.json';

export interface AtlasCopilotAgentStore {
  load(): BuiltinAgentKind;
  save(agentKind: BuiltinAgentKind): void;
}

function isBuiltinAgentKind(value: unknown): value is BuiltinAgentKind {
  return typeof value === 'string' && (AGENT_KINDS as readonly string[]).includes(value);
}

export function createNodeAtlasCopilotAgentStore(filePath: string): AtlasCopilotAgentStore {
  return {
    load(): BuiltinAgentKind {
      if (!fs.existsSync(filePath)) return DEFAULT_ATLAS_COPILOT_AGENT;
      try {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
          version?: unknown;
          agentKind?: unknown;
        };
        if (parsed.version !== 1 || !isBuiltinAgentKind(parsed.agentKind)) {
          throw new Error('配置形状或 agentKind 不合法');
        }
        return parsed.agentKind;
      } catch (error) {
        console.warn('[Atlas] copilot-agent.json 读取失败，按缺省 Kimi 降级', error);
        return DEFAULT_ATLAS_COPILOT_AGENT;
      }
    },

    save(agentKind): void {
      if (!isBuiltinAgentKind(agentKind)) throw new Error(`不支持的副驾 Agent：${String(agentKind)}`);
      const directory = path.dirname(filePath);
      fs.mkdirSync(directory, { recursive: true });
      const temporary = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
      const payload = `${JSON.stringify({ version: 1, agentKind }, null, 2)}\n`;
      try {
        fs.writeFileSync(temporary, payload, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
        fs.renameSync(temporary, filePath);
      } finally {
        if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
      }
    },
  };
}
