import fs from 'fs';
import os from 'os';
import path from 'path';

import express from 'express';
import request from 'supertest';

import { STRATIX_CONTEXT_TOGGLE_KEY } from '../../core/types';
import {
  DEFAULT_BACKEND_PREFERENCES,
  type BackendPreferencesState,
  type BackendPreferencesStore,
} from '../../core/preferences';
import { createPreferencesRoutes } from '../../stratix-gateway/api/routes/preferences';
import { createBackendPreferencesClient } from '../services/backend-preferences-client';
import { createNodeCopilotCredentialStore } from '../services/copilot-credential-store';
import { createCopilotModelService } from '../services/copilot-model-service';
import { createNodeBackendPreferencesStore } from '../services/persistence/backend-preferences-node';

function memoryPreferences(): BackendPreferencesStore & { readonly state: BackendPreferencesState } {
  let state: BackendPreferencesState = {
    ...DEFAULT_BACKEND_PREFERENCES,
    model: { ...DEFAULT_BACKEND_PREFERENCES.model },
    onboarding: { ...DEFAULT_BACKEND_PREFERENCES.onboarding },
  };
  return {
    get state() { return state; },
    load: () => state,
    saveContextEnabled: (enabled) => {
      state = { ...state, contextEnabled: enabled, contextInitialized: true };
      return state;
    },
    saveModel: (model) => { state = { ...state, model }; return state; },
    saveOnboardingTourDone: (done) => {
      state = { ...state, onboarding: { tourDone: done } };
      return state;
    },
  };
}

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('后端上下文偏好：迁移、跨壳与重启', () => {
  it('dataDir 原子落盘，新 store 读到同一值', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-preferences-'));
    try {
      const file = path.join(dir, 'backend-preferences.json');
      const first = createNodeBackendPreferencesStore(file);
      expect(first.load().contextInitialized).toBe(false);
      first.saveContextEnabled(false);
      const restarted = createNodeBackendPreferencesStore(file);
      expect(restarted.load()).toMatchObject({ contextEnabled: false, contextInitialized: true });
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('仅未初始化时迁移旧键一次；第二个壳不再读 localStorage', async () => {
    let server = { contextEnabled: true, initialized: false };
    const calls: Array<{ method: string; body?: unknown }> = [];
    const fetchImpl = async (_url: string, init?: RequestInit): Promise<Response> => {
      calls.push({ method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as { enabled: boolean };
        server = { contextEnabled: body.enabled, initialized: true };
      }
      return response({ success: true, data: server });
    };
    const values = new Map<string, string>([[STRATIX_CONTEXT_TOGGLE_KEY, '0']]);
    const storage = {
      getItem: jest.fn((key: string) => values.get(key) ?? null),
      removeItem: jest.fn((key: string) => { values.delete(key); }),
    } as unknown as Storage;

    const electron = createBackendPreferencesClient({ baseUrl: 'http://service', fetchImpl, legacyStorage: storage });
    expect(await electron.getContext()).toEqual({ contextEnabled: false, initialized: true });
    expect(electron.contextEnabled).toBe(false);
    expect(storage.getItem).toHaveBeenCalledTimes(1);
    expect(calls.map((call) => call.method)).toEqual(['GET', 'PUT']);

    const browser = createBackendPreferencesClient({
      baseUrl: 'http://service', fetchImpl, legacyStorage: storage, contextPollMs: 5,
    });
    expect(await browser.getContext()).toEqual({ contextEnabled: false, initialized: true });
    expect(storage.getItem).toHaveBeenCalledTimes(1);
    expect(calls.map((call) => call.method)).toEqual(['GET', 'PUT', 'GET']);

    const stop = browser.startContextSync();
    try {
      await electron.setContext(true);
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
      expect(browser.contextEnabled).toBe(true);
    } finally {
      stop();
    }
  });
});

describe('模型配置与凭据安全', () => {
  it('secret-tool 的 Key 只经 stdin；argv 没有秘密', async () => {
    const invocations: Array<{ args: readonly string[]; input?: string }> = [];
    const store = createNodeCopilotCredentialStore({
      dataDir: '/private/stratix-data', platform: 'linux',
      runner: async (_command, args, input) => {
        invocations.push({ args, input });
        if (args[0] === 'lookup') return { stdout: `${input ?? 'sk-from-keyring'}\n`, stderr: '' };
        return { stdout: '', stderr: '' };
      },
    });
    await store.save('sk-only-on-stdin');
    expect(invocations[0]?.input).toBe('sk-only-on-stdin');
    expect(invocations[0]?.args.join(' ')).not.toContain('sk-only-on-stdin');
  });

  it('HTTP 配置与自检不回显 Key；最小调用成功及 401 失败都有真实原因', async () => {
    const preferences = memoryPreferences();
    let credential: string | null = null;
    const providerBodies: Array<Record<string, unknown>> = [];
    let fail = false;
    const model = createCopilotModelService({
      preferences,
      mcpEndpoint: 'http://service/mcp/copilot',
      credentials: {
        save: async (key) => { credential = key; },
        load: async () => credential,
        delete: async () => { credential = null; },
        has: async () => credential !== null,
      },
      now: (() => { let at = 10; return () => ++at; })(),
      fetchImpl: async (_url, init) => {
        providerBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        if (fail) return response({ error: { message: 'invalid key sk-server-echo' } }, 401);
        return response({ choices: [{ message: { role: 'assistant', content: 'O' } }] });
      },
    });
    const app = express();
    app.use(express.json());
    app.use('/api/preferences', createPreferencesRoutes({ preferences, model }));

    const saved = await request(app).put('/api/preferences/model').send({
      source: 'custom-api', endpoint: 'https://api.example.test/v1', model: 'model-x', apiKey: 'sk-server-echo',
    });
    expect(saved.status).toBe(200);
    expect(JSON.stringify(saved.body)).not.toContain('sk-server-echo');
    expect(JSON.stringify(preferences.state)).not.toContain('sk-server-echo');
    expect(credential).toBe('sk-server-echo');

    const success = await request(app).post('/api/preferences/model/test');
    expect(success.body.data).toMatchObject({ ok: true, latencyMs: expect.any(Number) });
    expect(providerBodies[0]).toMatchObject({ model: 'model-x', max_tokens: 1 });

    fail = true;
    const failure = await request(app).post('/api/preferences/model/test');
    expect(failure.status).toBe(200);
    expect(failure.body.data.ok).toBe(false);
    expect(failure.body.data.message).toContain('HTTP 401');
    expect(failure.body.data.message).not.toContain('sk-server-echo');
    expect(JSON.stringify(preferences.state)).not.toContain('sk-server-echo');
  });
});
