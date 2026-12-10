import fs from 'fs';
import os from 'os';
import path from 'path';

import { ATLAS_COPILOT_MCP_TOOL_NAMES } from '../../stratix-gateway/mcp/copilot';
import { ATLAS_COPILOT_KIMI_ENV } from '../services/atlas-copilot-session';
import {
  createKimiAdapter,
  parseKimiStreamJsonLine,
} from '../services/cli-transport/adapters/kimi';
import {
  createNodeAtlasCopilotSessionStore,
  prepareNodeAtlasCopilotWorkspace,
} from '../services/persistence/atlas-copilot-session-node';

describe('Atlas 副驾专用工作区与 Kimi 会话契约', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-copilot-session-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('cwd 是独立工作区；MCP enabledTools 与 agent 工具白名单同源，无文件/shell 工具', async () => {
    const businessDir = path.join(dir, 'business-project');
    fs.mkdirSync(businessDir);
    const businessFile = path.join(businessDir, 'source.ts');
    fs.writeFileSync(businessFile, 'export const untouched = true;\n');
    const workspace = prepareNodeAtlasCopilotWorkspace({
      dataDir: dir,
      mcpEndpoint: 'http://127.0.0.1:7524/mcp/copilot',
      allowedTools: ATLAS_COPILOT_MCP_TOOL_NAMES,
    });

    expect(workspace.workspaceDir).toBe(path.join(dir, 'atlas-copilot'));
    expect(workspace.workspaceDir).not.toBe(businessDir);
    const config = JSON.parse(fs.readFileSync(
      path.join(workspace.workspaceDir, '.kimi-code', 'mcp.json'), 'utf8',
    )) as { mcpServers: { atlas: { enabledTools: string[] } } };
    expect(config.mcpServers.atlas.enabledTools).toEqual(ATLAS_COPILOT_MCP_TOOL_NAMES);
    const agent = fs.readFileSync(workspace.agentFile, 'utf8');
    const frontmatter = agent.split('---')[1] ?? '';
    for (const name of ATLAS_COPILOT_MCP_TOOL_NAMES) {
      expect(frontmatter).toContain(`- mcp__atlas__${name}`);
    }
    expect(frontmatter).not.toMatch(/- (?:Bash|Read|Write|Edit|Shell)(?:\s|$)/);
    expect(agent).toContain('不得编造项目');
    expect(agent).toContain('歧义');
    expect(fs.readFileSync(businessFile, 'utf8')).toBe('export const untouched = true;\n');

    const adapter = createKimiAdapter({
      agentFile: workspace.agentFile,
      streamJson: true,
      env: ATLAS_COPILOT_KIMI_ENV,
    });
    const firstArgs = adapter.buildArgs('查项目', { cwd: workspace.workspaceDir });
    expect(firstArgs).toEqual(expect.arrayContaining(['--agent-file', workspace.agentFile, '--output-format', 'stream-json']));
    const resumedArgs = adapter.buildArgs('继续', { sessionId: 'session_saved', cwd: workspace.workspaceDir });
    expect(resumedArgs).toContain('--session');
    expect(resumedArgs).not.toContain('--agent-file');
    await expect(adapter.prepare?.({})).resolves.toMatchObject({
      env: { KIMI_CODE_TRUST_WORKSPACE: '1' },
    });
  });

  it('会话档案真实落盘并跨 store 实例恢复用户/助手历史', () => {
    const file = path.join(dir, 'nested', 'session.json');
    const store = createNodeAtlasCopilotSessionStore(file);
    store.save({
      version: 1,
      sessionId: 'session_disk',
      messages: [{
        id: 'm1', requestId: 'r1', at: 1, role: 'user', text: '查 Alpha', sessionId: null,
      }, {
        id: 'm2', requestId: 'r1', at: 2, role: 'assistant', text: 'Alpha 空闲', sessionId: 'session_disk',
      }],
    });

    const restored = createNodeAtlasCopilotSessionStore(file).load();
    expect(restored.sessionId).toBe('session_disk');
    expect(restored.messages.map((message) => message.text)).toEqual(['查 Alpha', 'Alpha 空闲']);
  });

  it('解析 Kimi 2.8.1 实测事件与工具审计事件', () => {
    expect(parseKimiStreamJsonLine(
      '{"role":"meta","type":"session.resume_hint","session_id":"session_real","content":"To resume…"}',
    )).toEqual([{ type: 'session', sessionId: 'session_real' }]);
    expect(parseKimiStreamJsonLine('{"role":"assistant","content":"pong"}')).toEqual([
      { type: 'message', text: 'pong' },
    ]);
    expect(parseKimiStreamJsonLine(JSON.stringify({
      role: 'assistant', type: 'tool_call', tool_name: 'mcp__atlas__stratix_atlas_snapshot', arguments: {}, id: 'call1',
    }))).toEqual(expect.arrayContaining([
      { type: 'tool_use', tool: 'mcp__atlas__stratix_atlas_snapshot', input: {}, id: 'call1' },
    ]));
  });
});
