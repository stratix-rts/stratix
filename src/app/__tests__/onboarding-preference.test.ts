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

import { Database } from '@/stratix-database/sqlite-adapter';
import {
  DEFAULT_BACKEND_PREFERENCES,
  onboardingSnapshot,
  type BackendPreferencesStore,
} from '../../core/preferences';
import { createStore } from '../../core/store';
import { createPreferencesRoutes } from '../../stratix-gateway/api/routes/preferences';
import { createBackendPreferencesClient } from '../services/backend-preferences-client';
import { createCopilotModelService } from '../services/copilot-model-service';
import { createNodeBackendPreferencesStore } from '../services/persistence/backend-preferences-node';
import {
  ensureCharacterTasksTable,
  upsertTask,
  type PersistedTaskRecord,
} from '../services/persistence/task-record-dao';
import { createNodeTaskResultService } from '../services/task-result-node';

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

/**
 * 轻引导的「老用户」判定（task_281）。
 *
 * 真机事故（2026-12-07）：`GET /api/preferences/onboarding` 的 historyTasks 数的是
 *   **世界态内存集合** ⇒ 重启后清零（重启前 100 → 重启后 0）⇒ 老用户被数成新用户，
 *   轻引导对「换浏览器 / 清过 localStorage、还没落下 tourDone」的老用户多弹一次。
 *
 * 本组钉住两条：
 *   ① 数的是**任务库（持久层）**，不是世界态内存集合；
 *   ② 读不到 / 读抛错 / 读出的数不是非负整数 ⇒ null（不编 0），且 GET 仍 200。
 */
describe('轻引导历史任务计数：读任务库而不是世界态内存集合（task_281）', () => {
  /** 一条任务行（character_tasks 表）。 */
  function libraryTask(patch: Partial<PersistedTaskRecord> & { id: string }): PersistedTaskRecord {
    return {
      characterId: 'ch-old', prompt: '把基地东侧的补给线修好', status: 'completed', output: '好了',
      createdAt: 1_700_000_000_000, startedAt: 1_700_000_001_000, endedAt: 1_700_000_002_000,
      instanceId: 'wsp_old',
      ...patch,
    };
  }

  it('世界态 0 条任务、任务库里有终态任务 ⇒ historyTasks 是任务库的条数', async () => {
    const dir = tempDir();
    try {
      const db = new Database(path.join(dir, 'onboarding-tasks.sqlite'));
      await db.initialize();
      ensureCharacterTasksTable(db);
      upsertTask(db, libraryTask({ id: 'task-old-done' }));
      upsertTask(db, libraryTask({ id: 'task-old-failed', status: 'failed', output: '炸了' }));
      upsertTask(db, libraryTask({ id: 'task-old-cancelled', status: 'cancelled', output: '不干了' }));

      // 世界态内存集合：0 条（重启后的进程就是这样 —— 这正是真机事故的现场）。
      const store = createStore();
      expect(store.getState().tasks ?? []).toEqual([]);

      const results = createNodeTaskResultService({ db, dataDir: dir, store });
      const app = express();
      app.use(express.json());
      app.use('/api/preferences', createPreferencesRoutes({
        preferences: memoryPreferences(),
        model: modelStub,
        countTerminalTasks: () => results.countTerminal?.() ?? null,
      }));

      const res = await request(app).get('/api/preferences/onboarding');
      expect(res.status).toBe(200);
      // 3 条终态在**任务库**里 ⇒ 老用户仍被认成老用户（不是重启后的 0）。
      expect(res.body.data).toEqual({ tourDone: false, historyTasks: 3 });
      db.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('计数口回 null / 抛错 / 回负数或小数 ⇒ historyTasks 为 null 且 GET 仍 200', async () => {
    const counters: Array<() => number | null | Promise<number | null>> = [
      () => null,
      () => { throw new Error('任务库读不出来'); },
      () => -1,
      () => 1.5,
    ];
    for (const counter of counters) {
      const app = express();
      app.use(express.json());
      app.use('/api/preferences', createPreferencesRoutes({
        preferences: memoryPreferences(), model: modelStub, countTerminalTasks: counter,
      }));
      const res = await request(app).get('/api/preferences/onboarding');
      expect(res.status).toBe(200);
      expect(res.body.data.historyTasks).toBeNull();
    }
  });

  it('计数口是异步的也接得住（生产读口就是异步的）', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/preferences', createPreferencesRoutes({
      preferences: memoryPreferences(),
      model: modelStub,
      countTerminalTasks: async () => {
        await Promise.resolve();
        return 4;
      },
    }));
    const res = await request(app).get('/api/preferences/onboarding');
    expect(res.status).toBe(200);
    expect(res.body.data.historyTasks).toBe(4);

    // PUT 走的是同一个计数口 ⇒ 一致。
    const put = await request(app).put('/api/preferences/onboarding').send({ tourDone: true });
    expect(put.status).toBe(200);
    expect(put.body.data).toEqual({ tourDone: true, historyTasks: 4 });
  });
});
