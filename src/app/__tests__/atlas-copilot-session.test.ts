import type {
  AtlasCopilotHistoryMessage,
} from '../../core/project/atlas-copilot';
import { buildAtlasProjection } from '../../core/project/atlas-projection';
import { createStore, type CoreStore } from '../../core/store';
import { createTaskManager, type TaskManager } from '../../core/task';
import type {
  CharacterView,
  ProjectInstanceView,
  UnitView,
} from '../../core/types';
import {
  createAtlasCopilotService,
  type AtlasCopilotService,
} from '../services/atlas-copilot-service';
import {
  createAtlasCopilotSessionService,
  createMemoryAtlasCopilotSessionStore,
  type AtlasCopilotSessionStore,
} from '../services/atlas-copilot-session';
import type { ChatTransportPort } from '../services/chat-service';
import type { SpawnOptions, TransportEvent } from '../services/cli-transport/transport';
import { createInMemoryInstanceRegistry } from '../services/persistence/instance-loader';
import { createAtlasCopilotMcpServer } from '../../stratix-gateway/mcp/copilot';
import type { McpServer } from '../../stratix-gateway/mcp/server';
import type { McpHost } from '../../stratix-gateway/mcp/types';

const INSTANCE: ProjectInstanceView = {
  instanceId: 'wsp_alpha',
  projectId: 'spx_alpha',
  path: '/business/alpha',
  title: 'Alpha',
  lastOpenedAt: 0,
  pinned: false,
  archived: false,
  status: 'idle',
};
const CHARACTER: CharacterView = {
  id: 'agent-alpha',
  name: 'Alpha Agent',
  persona: '',
  level: 1,
  experience: 0,
  agentKind: 'kimi',
  instanceId: INSTANCE.instanceId,
};
const UNIT: UnitView = {
  id: 'unit_agent-alpha',
  characterId: CHARACTER.id,
  name: CHARACTER.name,
  status: 'idle',
  missionId: null,
  power: 0,
  instanceId: INSTANCE.instanceId,
};

interface Harness {
  readonly service: AtlasCopilotService;
  readonly sessionStore: AtlasCopilotSessionStore;
  readonly store: CoreStore;
  readonly tasks: TaskManager;
  readonly server: McpServer;
  readonly workspaceDir: string;
}

function scriptedTransport(
  run: (prompt: string, options: SpawnOptions | undefined) => AsyncGenerator<TransportEvent>,
): ChatTransportPort {
  return { spawn: (prompt, options) => run(prompt, options) };
}

async function callTool(server: McpServer, name: string, args: Record<string, unknown>): Promise<string> {
  const response = await server.handlePayload({
    jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args },
  });
  expect(response).toMatchObject({ jsonrpc: '2.0', id: 1 });
  if (!response || !('result' in response)) throw new Error(`MCP ${name} 没有返回结果`);
  return JSON.stringify(response.result);
}

function harness(options: {
  readonly detected?: boolean;
  readonly transport: ChatTransportPort;
  readonly sessionStore?: AtlasCopilotSessionStore;
  readonly serverAudited?: boolean;
}): Harness {
  const store = createStore({
    activeInstanceId: null,
    projects: [{ id: INSTANCE.projectId, name: INSTANCE.title, description: '订单接口', formatVersion: 1 }],
    projectInstances: [INSTANCE],
    characters: [CHARACTER],
    units: [UNIT],
    tasks: [],
    detectedAgents: options.detected === false ? [] : [{
      kind: 'kimi', tier: 'T1', installed: true, status: 'installed', version: '2.8.1', path: '/usr/bin/kimi',
    }],
  });
  const registry = createInMemoryInstanceRegistry([INSTANCE]);
  let clock = 1_700_000_000_000;
  const tasks = createTaskManager({ store, now: () => ++clock });
  const projection = {
    snapshot: async () => buildAtlasProjection([{
      instance: INSTANCE,
      projectName: INSTANCE.title,
      now: clock,
      entities: {
        units: store.getState().units,
        tasks: store.getState().tasks ?? [],
        sessions: [],
      },
    }], clock),
  };
  const host: McpHost = {
    getWorldState: store.getState,
    dispatchCommand: (command) => {
      if (command.type === 'task.assign') tasks.assignTask(command);
    },
    atlas: {
      projection,
      dispatch: async () => { throw new Error('not used'); },
      dispatchStatus: () => null,
      moveAgent: async () => { throw new Error('not used'); },
      startJointDebug: async () => { throw new Error('not used'); },
      advanceJointDebug: async () => null,
      getJointDebug: () => null,
      listJointDebug: () => [],
      runIntegration: async () => { throw new Error('not used'); },
    },
  };
  const workspaceDir = '/atlas-data/atlas-copilot';
  const sessionStore = options.sessionStore ?? createMemoryAtlasCopilotSessionStore();
  const session = createAtlasCopilotSessionService({
    store,
    sessionStore,
    workspaceDir,
    transport: options.transport,
    mcpAuditedAtServer: options.serverAudited,
    now: () => ++clock,
  });
  const server = createAtlasCopilotMcpServer(host, options.serverAudited
    ? { observe: (event) => session.recordMcpCall(event) }
    : {});
  const service = createAtlasCopilotService({
    store,
    registry,
    projection,
    tasks,
    session,
    now: () => ++clock,
  });
  return { service, sessionStore, store, tasks, server, workspaceDir };
}

describe('Atlas 常驻 CLI + 全局 MCP 副驾', () => {
  it('自然语言经真实 MCP 查询 Atlas 并派单，回复与工具调用回到服务结果和审计', async () => {
    const toolCalls: string[] = [];
    let observedCwd: string | undefined;
    const h = harness({
      serverAudited: true,
      transport: scriptedTransport(async function* (prompt, spawnOptions) {
        expect(prompt).toBe('让 Alpha 修复接口');
        observedCwd = spawnOptions?.cwd;
        const snapshot = await callTool(h.server, 'stratix_atlas_snapshot', {});
        toolCalls.push('stratix_atlas_snapshot');
        yield { type: 'tool_use', tool: 'mcp__atlas__stratix_atlas_snapshot', input: {} };
        yield { type: 'tool_result', tool: 'mcp__atlas__stratix_atlas_snapshot', text: snapshot };
        expect(snapshot).toContain('wsp_alpha');
        const assignment = {
          character: CHARACTER.id,
          prompt,
          origin: 'agent',
          workspace: {},
          allowedPaths: ['src/app'],
          verificationCommands: ['npm test -- --runInBand'],
        };
        const assigned = await callTool(h.server, 'stratix_task_assign', assignment);
        expect(assigned).toContain('\"origin\":\"agent\"');
        toolCalls.push('stratix_task_assign');
        yield { type: 'tool_use', tool: 'mcp__atlas__stratix_task_assign', input: assignment };
        yield { type: 'tool_result', tool: 'mcp__atlas__stratix_task_assign', text: assigned };
        yield { type: 'session', sessionId: 'session_atlas_live' };
        yield { type: 'message', text: `已查询 Alpha 并派单：${assigned}` };
        yield { type: 'done', exitCode: 0, text: null, sessionId: 'session_atlas_live' };
      }),
    });

    const result = await h.service.submit('让 Alpha 修复接口');
    expect(result).toMatchObject({
      kind: 'responded', mode: 'session', done: true, sessionId: 'session_atlas_live',
    });
    if (result.kind !== 'responded') return;
    expect(result.reply).toContain('已查询 Alpha 并派单');
    expect(result.reply).toContain(h.store.getState().tasks?.[0]?.id ?? 'missing-task');
    expect(observedCwd).toBe(h.workspaceDir);
    expect(observedCwd).not.toBe(INSTANCE.path);
    expect(toolCalls).toEqual(['stratix_atlas_snapshot', 'stratix_task_assign']);
    expect(h.store.getState().tasks).toHaveLength(1);
    expect(h.store.getState().tasks?.[0]).toMatchObject({
      characterId: CHARACTER.id, instanceId: INSTANCE.instanceId, prompt: '让 Alpha 修复接口',
    });
    expect(h.service.audit().map((entry) => entry.action)).toEqual(expect.arrayContaining([
      'session_created', 'session_message', 'mcp_tool_use', 'mcp_tool_result',
    ]));
    expect(h.service.audit().filter((entry) => entry.action === 'mcp_tool_use')).toHaveLength(2);
    expect(h.service.audit().filter((entry) => entry.action === 'mcp_tool_result')).toHaveLength(2);
    expect(h.service.audit().find((entry) => entry.action === 'mcp_tool_use')).toMatchObject({
      tool: 'mcp__atlas__stratix_task_assign', detail: expect.stringContaining('agent-alpha'),
    });
    expect(h.service.history().map((message) => message.role)).toEqual(['user', 'assistant']);
  });

  it('专用 MCP 服务端白名单拒绝未授权工具', async () => {
    const h = harness({ transport: scriptedTransport(async function* () { /* not called */ }) });
    const listed = await h.server.handlePayload({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    const listedNames = listed && 'result' in listed
      ? (listed.result as { tools: Array<{ name: string }> }).tools.map((tool) => tool.name)
      : [];
    expect(listedNames).toContain('stratix_atlas_snapshot');
    expect(listedNames).not.toContain('stratix_chat_send');
    const denied = await h.server.handlePayload({
      jsonrpc: '2.0', id: 2, method: 'tools/call',
      params: { name: 'stratix_chat_send', arguments: { character: CHARACTER.id, message: 'x' } },
    });
    expect(denied).toMatchObject({ error: { code: -32602 } });
  });

  it('持久化外部 session id 与历史，下一条消息复用同一常驻会话', async () => {
    const seenSessionIds: Array<string | null | undefined> = [];
    const sessionStore = createMemoryAtlasCopilotSessionStore();
    const transport = scriptedTransport(async function* (_prompt, options) {
      seenSessionIds.push(options?.sessionId);
      yield { type: 'session', sessionId: 'session_persistent' };
      yield { type: 'message', text: '好的' };
      yield { type: 'done', exitCode: 0, text: '好的', sessionId: 'session_persistent' };
    });
    const first = harness({ transport, sessionStore });
    await first.service.submit('第一句');
    // 新建 service 模拟进程重启；持久化 store 是唯一的恢复线索。
    const second = harness({ transport, sessionStore });
    await second.service.submit('第二句');

    expect(seenSessionIds).toEqual([null, 'session_persistent']);
    const history = second.service.history();
    expect(history.map((message: AtlasCopilotHistoryMessage) => [message.role, message.text])).toEqual([
      ['user', '第一句'], ['assistant', '好的'], ['user', '第二句'], ['assistant', '好的'],
    ]);
    expect(second.service.audit().some((entry) => entry.action === 'session_restored')).toBe(true);
  });

  it('CLI 不可用时明确标注降级，规则路由仍可派单', async () => {
    const h = harness({
      detected: false,
      transport: scriptedTransport(async function* () { throw new Error('不应拉起 CLI'); }),
    });
    const result = await h.service.submit('让 Alpha 修复接口');
    expect(result).toMatchObject({
      kind: 'dispatched', mode: 'rules', degraded: true,
      degradationReason: expect.stringContaining('Kimi CLI'),
    });
    expect(h.store.getState().tasks).toHaveLength(1);
    expect(h.service.audit().some((entry) => entry.action === 'fallback')).toBe(true);
  });

  it('工具调用后 CLI 失败时不走规则重放，避免重复派单', async () => {
    const h = harness({
      transport: scriptedTransport(async function* () {
        yield { type: 'tool_use', tool: 'mcp__atlas__stratix_task_assign', input: { character: CHARACTER.id } };
        yield { type: 'error', code: 'nonzero_exit', message: 'connection lost' };
      }),
    });
    const result = await h.service.submit('让 Alpha 修复接口');
    expect(result).toMatchObject({ kind: 'rejected', mode: 'session' });
    if (result.kind === 'rejected') expect(result.error).toContain('未启用规则路由重放');
    expect(h.store.getState().tasks).toEqual([]);
  });
});
