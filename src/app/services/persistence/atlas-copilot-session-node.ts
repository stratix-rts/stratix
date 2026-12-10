/** Atlas 常驻副驾的专用工作区、MCP 白名单配置与会话历史落盘。 */

import fs from 'fs';
import path from 'path';

import type { AtlasCopilotHistoryMessage } from '../../../core/project/atlas-copilot';
import type {
  AtlasCopilotSessionState,
  AtlasCopilotSessionStore,
} from '../atlas-copilot-session';

const SESSION_FILE = 'session.json';

function validMessage(value: unknown): value is AtlasCopilotHistoryMessage {
  if (!value || typeof value !== 'object') return false;
  const message = value as Partial<AtlasCopilotHistoryMessage>;
  return typeof message.id === 'string'
    && typeof message.requestId === 'string'
    && typeof message.at === 'number'
    && (message.role === 'user' || message.role === 'assistant' || message.role === 'system')
    && typeof message.text === 'string'
    && (typeof message.sessionId === 'string' || message.sessionId === null);
}

function writeAtomic(filePath: string, text: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, text, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temporary, filePath);
}

export function createNodeAtlasCopilotSessionStore(filePath: string): AtlasCopilotSessionStore {
  return {
    load(): AtlasCopilotSessionState {
      if (!fs.existsSync(filePath)) return { version: 1, sessionId: null, messages: [] };
      try {
        const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (!parsed || typeof parsed !== 'object') throw new Error('会话档案不是对象');
        const value = parsed as Partial<AtlasCopilotSessionState>;
        if (value.version !== 1
          || (typeof value.sessionId !== 'string' && value.sessionId !== null)
          || !Array.isArray(value.messages)
          || !value.messages.every(validMessage)) {
          throw new Error('会话档案形状不合法');
        }
        return { version: 1, sessionId: value.sessionId, messages: [...value.messages] };
      } catch (error) {
        throw new Error(`Atlas 副驾会话档案读取失败：${error instanceof Error ? error.message : String(error)}`);
      }
    },
    save(state): void {
      writeAtomic(filePath, `${JSON.stringify(state, null, 2)}\n`);
    },
  };
}

export interface NodeAtlasCopilotWorkspaceOptions {
  readonly dataDir: string;
  /** 必须是服务端已按同一白名单裁剪的专用 MCP endpoint。 */
  readonly mcpEndpoint: string;
  readonly allowedTools: readonly string[];
}

export interface NodeAtlasCopilotWorkspace {
  readonly workspaceDir: string;
  readonly agentFile: string;
  readonly sessionStore: AtlasCopilotSessionStore;
}

/** cwd、agent profile 与 MCP enabledTools 三处使用同一份白名单。 */
export function prepareNodeAtlasCopilotWorkspace(
  options: NodeAtlasCopilotWorkspaceOptions,
): NodeAtlasCopilotWorkspace {
  if (options.allowedTools.length === 0) throw new Error('Atlas 副驾 MCP 白名单不能为空');
  const workspaceDir = path.join(options.dataDir, 'atlas-copilot');
  const kimiDir = path.join(workspaceDir, '.kimi-code');
  const agentFile = path.join(kimiDir, 'atlas-copilot.md');
  fs.mkdirSync(kimiDir, { recursive: true });

  const mcpConfig = {
    mcpServers: {
      atlas: {
        url: options.mcpEndpoint,
        enabled: true,
        deferred: false,
        enabledTools: [...options.allowedTools],
        startupTimeoutMs: 30_000,
        toolTimeoutMs: 600_000,
      },
    },
  };
  writeAtomic(path.join(kimiDir, 'mcp.json'), `${JSON.stringify(mcpConfig, null, 2)}\n`);

  const tools = options.allowedTools.map((name) => `  - mcp__atlas__${name}`).join('\n');
  const agent = `---
name: atlas-copilot
description: Stratix Atlas 全局副驾，只通过白名单 MCP 读取全局状态并执行 Atlas 操作
tools:
${tools}
---

你是 Stratix Atlas 的全局副驾，运行在一个与所有业务项目分离的常驻会话中。

# 不可违反的边界
- 只能使用 mcp__atlas__ 命名空间下已授予的 MCP 工具完成工作；不得请求或使用 shell、文件读写、业务项目目录等其它工具。
- 项目、实例、角色、单位与任务信息必须来自 MCP 的真实回执；不得编造项目、id、状态或执行结果。
- 先用 stratix_atlas_snapshot、stratix_registry、stratix_world_snapshot 等只读工具核实上下文，再执行写操作。
- 用户指令存在项目、角色、目标或写操作歧义时，先用自然语言向用户确认；确认前不得调用任何写工具。
- 派单时 stratix_task_assign.origin 必须传 agent，并在可能重试时提供稳定 idempotencyKey；派单回执不是完成回执，需要时用 stratix_task_wait 等待终态，再用 stratix_task_result 读取结构化交付物。批量查看用 stratix_task_list，不手写轮询。
- 单任务 stratix_task_assign 必须显式传 workspace（无自定义隔离参数时传 {}）、非空 allowedPaths、非空 verificationCommands，forbiddenPaths 可选；这些值必须根据任务真实目标与项目实际结构、脚本确定，不得虚构默认白名单或验证命令，信息不足时先向用户提问，确认前不得派单。
- 凡是有先后顺序的多段/多项目指令，必须一次调用 stratix_atlas_dispatch 提交有序 segments，不得拆成多个独立 task_assign；随后用 stratix_atlas_dispatch_status 查态并推进。只有 completed 才解锁后段，failed/cancelled 的后段 blocked 必须把全局 reply 如实转告用户。
- 有序链会自动只注入前段结构化结果摘要；只有显式声明 contract_path 时才附带前段只读契约。不要自行复制前段完整输出、提示词或项目上下文到后段。
- 归属移动若返回 confirmation-required，必须把原因转告用户，等用户明确确认后才可用 force=true 重试。
- 集成管线与联调可能改动独立 worktree；必须如实报告状态、冲突、测试与报告路径，不得把排队或失败说成已完成。
- 不使用业务项目文件写口；需要业务代码变更时，通过派单交给已归属该项目的 Agent。

请用简洁中文回复。工具失败时保留真实错误，不自动换一条可能重复执行的通路。
`;
  writeAtomic(agentFile, agent);

  return {
    workspaceDir,
    agentFile,
    sessionStore: createNodeAtlasCopilotSessionStore(path.join(workspaceDir, SESSION_FILE)),
  };
}
