/**
 * 轻引导完成标记的后端侧（task_212_01）：存储 / 路由 / 客户端 / 契约。
 * 契约要点：旧文件没有 onboarding 键 ⇒ 按缺省补齐，其它切片原样保留；
 * 形状不合法 ⇒ 整份按缺省降级；historyTasks 读不到写 null，不编 0。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import express from 'express';
import request from 'supertest';

import {
  DEFAULT_BACKEND_PREFERENCES,
  onboardingSnapshot,
  type BackendPreferencesStore,
} from '../../core/preferences';
import { createPreferencesRoutes } from '../../stratix-gateway/api/routes/preferences';
import { createBackendPreferencesClient } from '../services/backend-preferences-client';
import { createCopilotModelService } from '../services/copilot-model-service';
import { createNodeBackendPreferencesStore } from '../services/persistence/backend-preferences-node';

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-onboarding-'));
}

/** 内存 store：与 node store 同契约（saveOnboardingTourDone 保留其它切片）。 */
function memoryPreferences(): BackendPreferencesStore {
  let state = {
    ...DEFAULT_BACKEND_PREFERENCES,
    model: { ...DEFAULT_BACKEND_PREFERENCES.model },
    onboarding: { ...DEFAULT_BACKEND_PREFERENCES.onboarding },
  };
  return {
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

/** 只用于 /onboarding 路由的最小 model 服务桩（该路由不碰模型）。 */
const modelStub = {
  snapshot: async () => ({
    source: 'cli', endpoint: '', model: '', hasApiKey: false, configured: true,
    status: 'configured', statusText: '桩', credentialError: null, lastCheck: null,
  }),
  configure: async () => { throw new Error('本用例不碰模型配置'); },
  test: async () => ({ ok: true, message: '桩', at: 1, latencyMs: 1 }),
} as unknown as Parameters<typeof createPreferencesRoutes>[0]['model'];

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('轻引导偏好存储：旧文件补齐与形状降级', () => {
  it('旧文件没有 onboarding 键 ⇒ 按缺省补齐，其它切片逐字不变', () => {
    const dir = tempDir();
    try {
      const file = path.join(dir, 'backend-preferences.json');
      fs.writeFileSync(file, JSON.stringify({
        version: 1,
        contextEnabled: false,
        contextInitialized: true,
        model: { source: 'custom-api', endpoint: 'https://api.example.test/v1', model: 'model-x' },
      }));
      const state = createNodeBackendPreferencesStore(file).load();
      expect(state.onboarding.tourDone).toBe(false);
      expect(state.contextEnabled).toBe(false);
      expect(state.contextInitialized).toBe(true);
      expect(state.model).toEqual({
        source: 'custom-api', endpoint: 'https://api.example.test/v1', model: 'model-x',
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('onboarding 形状不合法 ⇒ 整份按缺省降级', () => {
    const dir = tempDir();
    try {
      const file = path.join(dir, 'backend-preferences.json');
      fs.writeFileSync(file, JSON.stringify({
        version: 1,
        contextEnabled: false,
        contextInitialized: true,
        model: { source: 'cli', endpoint: '', model: '' },
        onboarding: { tourDone: 'yes' },
      }));
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const state = createNodeBackendPreferencesStore(file).load();
        expect(state).toEqual(DEFAULT_BACKEND_PREFERENCES);
        expect(warn).toHaveBeenCalledTimes(1);
      } finally {
        warn.mockRestore();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('saveOnboardingTourDone 落盘后重开可读回；后续 saveContextEnabled / saveModel 不写丢它', () => {
    const dir = tempDir();
    try {
      const file = path.join(dir, 'backend-preferences.json');
      const store = createNodeBackendPreferencesStore(file);
      expect(store.saveOnboardingTourDone(true).onboarding.tourDone).toBe(true);
      expect(createNodeBackendPreferencesStore(file).load().onboarding.tourDone).toBe(true);

      store.saveContextEnabled(false);
      expect(createNodeBackendPreferencesStore(file).load().onboarding.tourDone).toBe(true);

      store.saveModel({ source: 'cli', endpoint: '', model: '' });
      const reopened = createNodeBackendPreferencesStore(file).load();
      expect(reopened.onboarding.tourDone).toBe(true);
      expect(reopened.contextEnabled).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('读出的 onboarding 不与缺省对象共享引用（改了不污染缺省）', () => {
    const dir = tempDir();
    try {
      const file = path.join(dir, 'backend-preferences.json');
      const state = createNodeBackendPreferencesStore(file).load();
      expect(state.onboarding).not.toBe(DEFAULT_BACKEND_PREFERENCES.onboarding);
      (state.onboarding as { tourDone: boolean }).tourDone = true;
      expect(DEFAULT_BACKEND_PREFERENCES.onboarding.tourDone).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('轻引导偏好路由：读快照与写标记', () => {
  it('未注入计数口 ⇒ historyTasks 为 null；注入 ⇒ 等于返回值', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/preferences', createPreferencesRoutes({
      preferences: memoryPreferences(), model: modelStub,
    }));
    const withoutCounter = await request(app).get('/api/preferences/onboarding');
    expect(withoutCounter.status).toBe(200);
    expect(withoutCounter.body).toEqual({
      success: true, data: { tourDone: false, historyTasks: null },
    });

    const counted = express();
    counted.use(express.json());
    counted.use('/api/preferences', createPreferencesRoutes({
      preferences: memoryPreferences(), model: modelStub, countTerminalTasks: () => 7,
    }));
    const withCounter = await request(counted).get('/api/preferences/onboarding');
    expect(withCounter.body.data.historyTasks).toBe(7);
  });

  it('PUT 形状不合法 ⇒ 400 bad-request；合法 ⇒ 200 且回读一致', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/preferences', createPreferencesRoutes({
      preferences: memoryPreferences(), model: modelStub,
    }));

    const bad = await request(app).put('/api/preferences/onboarding').send({ tourDone: 'yes' });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('bad-request');
    expect(bad.body.success).toBe(false);

    const good = await request(app).put('/api/preferences/onboarding').send({ tourDone: true });
    expect(good.status).toBe(200);
    expect(good.body.data.tourDone).toBe(true);

    const readBack = await request(app).get('/api/preferences/onboarding');
    expect(readBack.body.data.tourDone).toBe(true);
  });
});

describe('轻引导偏好客户端：信封解包与形状校验', () => {
  it('getOnboarding 解包 data；historyTasks 缺字段 ⇒ 抛错；null 原样带出', async () => {
    const calls: Array<{ method: string; url: string; body?: unknown }> = [];
    const fetchImpl = async (url: string, init?: RequestInit): Promise<Response> => {
      calls.push({
        method: init?.method ?? 'GET',
        url,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return response({ success: true, data: { tourDone: false, historyTasks: null } });
    };
    const client = createBackendPreferencesClient({ baseUrl: 'http://service', fetchImpl });
    expect(await client.getOnboarding()).toEqual({ tourDone: false, historyTasks: null });
    expect(calls[0]).toMatchObject({ method: 'GET', url: 'http://service/api/preferences/onboarding' });

    const missing = createBackendPreferencesClient({
      baseUrl: 'http://service',
      fetchImpl: async () => response({ success: true, data: { tourDone: false } }),
    });
    await expect(missing.getOnboarding()).rejects.toThrow(/形状不合法/);
  });

  it('setOnboardingDone 发 PUT，body 恰为 {"tourDone":false}', async () => {
    const calls: Array<{ method: string; body?: unknown }> = [];
    const fetchImpl = async (_url: string, init?: RequestInit): Promise<Response> => {
      calls.push({
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return response({ success: true, data: { tourDone: false, historyTasks: 3 } });
    };
    const client = createBackendPreferencesClient({ baseUrl: 'http://service', fetchImpl });
    const saved = await client.setOnboardingDone(false);
    expect(saved).toEqual({ tourDone: false, historyTasks: 3 });
    expect(calls).toEqual([{ method: 'PUT', body: { tourDone: false } }]);
    expect(JSON.stringify(calls[0].body)).toBe('{"tourDone":false}');
  });
});

describe('轻引导契约：onboardingSnapshot 是纯函数', () => {
  it('同输入同输出；historyTasks 原样透传（含 null）', () => {
    const state = { ...DEFAULT_BACKEND_PREFERENCES, onboarding: { tourDone: true } };
    expect(onboardingSnapshot(state, 5)).toEqual({ tourDone: true, historyTasks: 5 });
    expect(onboardingSnapshot(state, 5)).toEqual(onboardingSnapshot(state, 5));
    expect(onboardingSnapshot(state, null)).toEqual({ tourDone: true, historyTasks: null });
    // 纯函数：不改输入。
    expect(state.onboarding).toEqual({ tourDone: true });
  });
});

describe('轻引导偏好与模型服务并存', () => {
  it('真实 model 服务下 /onboarding 不受影响', async () => {
    const preferences = memoryPreferences();
    const model = createCopilotModelService({
      preferences,
      mcpEndpoint: 'http://service/mcp/copilot',
      credentials: {
        save: async () => {}, load: async () => null, delete: async () => {}, has: async () => false,
      },
      now: () => 1,
    });
    const app = express();
    app.use(express.json());
    app.use('/api/preferences', createPreferencesRoutes({ preferences, model }));
    const res = await request(app).get('/api/preferences/onboarding');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ tourDone: false, historyTasks: null });
  });
});
