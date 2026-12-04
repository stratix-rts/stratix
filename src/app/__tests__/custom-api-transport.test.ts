import { createStore } from '../../core/store';
import { createAtlasCopilotSessionService, createMemoryAtlasCopilotSessionStore } from '../services/atlas-copilot-session';
import type { ChatTransportPort } from '../services/chat-service';
import type { TransportEvent } from '../services/cli-transport/transport';
import { createCustomApiTransport } from '../services/custom-api-transport';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('自定义 API 副驾真实工具循环', () => {
  it('chat/completions ↔ Atlas MCP 往返，工具结果回到第二轮模型调用', async () => {
    const providerBodies: Array<Record<string, unknown>> = [];
    const mcpCalls: string[] = [];
    const transport = createCustomApiTransport({
      resolveConfig: async () => ({ endpoint: 'https://api.example.test/v1', model: 'model-x', apiKey: 'sk-real' }),
      mcpEndpoint: 'http://service/mcp/copilot',
      fetchImpl: async (url, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        if (url === 'http://service/mcp/copilot') {
          mcpCalls.push(String(body.method));
          if (body.method === 'tools/list') {
            return json({ jsonrpc: '2.0', id: body.id, result: { tools: [{
              name: 'stratix_atlas_snapshot', description: '读取 Atlas', inputSchema: { type: 'object' },
            }] } });
          }
          return json({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: '项目 Alpha 正常' }] } });
        }
        providerBodies.push(body);
        if (providerBodies.length === 1) {
          expect(body.tools).toBeDefined();
          return json({ choices: [{ message: {
            role: 'assistant', content: null,
            tool_calls: [{ id: 'call-1', function: { name: 'stratix_atlas_snapshot', arguments: '{}' } }],
          } }] });
        }
        return json({ choices: [{ message: { role: 'assistant', content: 'Alpha 正常，已核实。' } }] });
      },
    });
    const events: TransportEvent[] = [];
    for await (const event of transport.spawn('检查 Alpha', { timeoutMs: 1000 })) events.push(event);
    expect(mcpCalls).toEqual(['tools/list', 'tools/call']);
    expect(events.map((event) => event.type)).toEqual(['session', 'tool_use', 'tool_result', 'message', 'done']);
    expect(events.at(-1)).toMatchObject({ type: 'done', exitCode: 0, text: 'Alpha 正常，已核实。' });
    const secondMessages = providerBodies[1]?.messages as Array<{ role: string; content?: string }>;
    expect(secondMessages.some((message) => message.role === 'tool' && message.content === '项目 Alpha 正常')).toBe(true);
  });

  it('模型来源为 custom-api 时不做 CLI 探测，未安装 CLI 也能走自定义 transport', async () => {
    const custom: ChatTransportPort = {
      async *spawn(): AsyncGenerator<TransportEvent> {
        yield { type: 'message', text: '自定义 API 已接管' };
        yield { type: 'done', exitCode: 0, text: '自定义 API 已接管', sessionId: null };
      },
    };
    const session = createAtlasCopilotSessionService({
      store: createStore({ detectedAgents: [] }),
      sessionStore: createMemoryAtlasCopilotSessionStore(),
      workspaceDir: '/atlas-copilot',
      transport: () => { throw new Error('不应创建 CLI transport'); },
      customTransport: custom,
      modelSource: () => 'custom-api',
    });
    const result = await session.send({ requestId: 'req-custom', prompt: '你好', record: () => undefined });
    expect(result.status).toBe('completed');
    if (result.status === 'completed') expect(result.result.reply).toBe('自定义 API 已接管');
  });
});
