import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';

import express from 'express';

import { createAtlasRoutes } from '../../stratix-gateway/api/routes/atlas';
import { createStore } from '../../core/store';
import type { BuiltinAgentKind } from '../../core/types';
import {
  createAtlasCopilotSessionService,
  createMemoryAtlasCopilotSessionStore,
} from '../services/atlas-copilot-session';
import type { ChatTransportPort } from '../services/chat-service';
import { createCopilotAgentClient } from '../services/copilot-agent-client';
import type { AtlasInstanceService } from '../services/atlas-instance-service';
import {
  ATLAS_COPILOT_AGENT_FILENAME,
  createNodeAtlasCopilotAgentStore,
} from '../services/persistence/atlas-copilot-agent-node';

describe('默认副驾：HTTP → dataDir 原子配置 → 重启读取', () => {
  let dir: string;
  let server: http.Server | null = null;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-copilot-choice-'));
  });

  afterEach(async () => {
    if (server) await new Promise<void>((resolve, reject) => {
      server!.close((error) => error ? reject(error) : resolve());
    });
    server = null;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('缺省 Kimi；真实 PUT/GET 落盘，新 store 模拟重启仍读到 Codex', async () => {
    const file = path.join(dir, 'nested', ATLAS_COPILOT_AGENT_FILENAME);
    const store = createNodeAtlasCopilotAgentStore(file);
    expect(store.load()).toBe('kimi');
    expect(fs.existsSync(file)).toBe(false);

    const app = express();
    app.use(express.json());
    app.use('/api/atlas', createAtlasRoutes({
      projection: null,
      instances: {} as AtlasInstanceService,
      copilotAgents: store,
    }));
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server!.once('listening', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('测试 HTTP 地址不可用');
    const client = createCopilotAgentClient({ baseUrl: `http://127.0.0.1:${address.port}` });

    await expect(client.get()).resolves.toEqual({ agentKind: 'kimi' });
    await expect(client.set('codex')).resolves.toEqual({ agentKind: 'codex' });
    await expect(client.get()).resolves.toEqual({ agentKind: 'codex' });
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ version: 1, agentKind: 'codex' });
    expect(fs.readdirSync(path.dirname(file)).filter((name) => name.endsWith('.tmp'))).toEqual([]);

    const restarted = createNodeAtlasCopilotAgentStore(file);
    expect(restarted.load()).toBe('codex');

    const rejected = await fetch(`http://127.0.0.1:${address.port}/api/atlas/copilot-agent`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ agentKind: 'gemini' }),
    });
    expect(rejected.status).toBe(400);
    expect(restarted.load()).toBe('codex');
  });
});

describe('默认副驾：运行中切换常驻会话', () => {
  it('同一 Agent 恢复会话；换 Agent 清掉旧外部 session id 并使用新 transport', async () => {
    let selected: BuiltinAgentKind = 'kimi';
    const store = createStore({
      detectedAgents: [
        { kind: 'kimi', tier: 'T1', installed: true, status: 'installed', version: '2.8.1', path: '/bin/kimi' },
        { kind: 'codex', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/bin/codex' },
      ],
    });
    const calls: Array<{ kind: BuiltinAgentKind; sessionId: string | null | undefined }> = [];
    const sessionStore = createMemoryAtlasCopilotSessionStore();
    const service = createAtlasCopilotSessionService({
      store,
      sessionStore,
      workspaceDir: '/atlas-data/atlas-copilot',
      agentKind: () => selected,
      transport: (kind): ChatTransportPort => ({
        async *spawn(_prompt, options) {
          calls.push({ kind, sessionId: options?.sessionId });
          yield { type: 'session' as const, sessionId: `session_${kind}` };
          yield { type: 'message' as const, text: `${kind} 回复` };
          yield { type: 'done' as const, exitCode: 0, text: `${kind} 回复`, sessionId: `session_${kind}` };
        },
      }),
    });
    const send = (id: string) => service.send({ requestId: id, prompt: id, record: () => undefined });

    await send('one');
    await send('two');
    selected = 'codex';
    const changed = await send('three');

    expect(calls).toEqual([
      { kind: 'kimi', sessionId: null },
      { kind: 'kimi', sessionId: 'session_kimi' },
      { kind: 'codex', sessionId: null },
    ]);
    expect(changed).toMatchObject({ status: 'completed' });
    expect(service.snapshot().sessionId).toBe('session_codex');
    expect(service.history().map((message) => message.text)).toEqual([
      'one', 'kimi 回复', 'two', 'kimi 回复', 'three', 'codex 回复',
    ]);
  });
});
