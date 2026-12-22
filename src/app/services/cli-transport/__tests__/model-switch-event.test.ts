/**
 * 单测：**模型切换事件必达 + 名义/实跑双记录**（@since task_1797910368377_15 · SPEC m67）。
 *
 * 背景（为什么要这一套）：codex#69875 的现场是**官方面板互斥** —— 用户自选 A，
 *   Messages 面板显示实跑 B，Usage 面板却 100% A 且不列 B ⇒「静默路由」成了大众话题。
 *   本仓的对齐口径是三件事：
 *     ① **切换必达**：模型路由 / 降级 / 熔断改道 / fallback 链触发 ⇒ 必产一条切换事件
 *        （进既有会话事件面 + 台账），**不可静默**；
 *     ② **双字段**：同一份事实里同时记**名义模型**（请求的）与**实跑模型**（usage 回执的）；
 *     ③ **同源**：面板读数只从这一份台账投影（另一份用例钉）。
 *
 * 本文件钉的是 ①②（含**落库那一面**）；③ 见 `src/app/__tests__/model-panel-same-source.test.ts`。
 *
 * 覆盖的触发源（四个都要有生产接线，缺一个就是「有词无路」）：
 *   - `usage_receipt`：CLI 自报的实跑模型 ≠ 请求的名义模型（静默路由）；
 *   - `binding_unsupported`：角色绑了模型，但这家 CLI 不支持指定模型（绑定没兑现）；
 *   - `breaker_reroute`：熔断探活放行（通道降级后的改道那一拍）；
 *   - `channel_fallback`：车道预热探针报败但按显式 opt-in 降级放行。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { Database } from '@/stratix-database/sqlite-adapter';

import { resetBus } from '../../../../core/bus';
import { createSessionManager } from '../../../../core/session';
import type { SessionEvent } from '../../../../core/session/types';
import { createTaskManager } from '../../../../core/task';
import type { CoreStore } from '../../../../core/store';
import { createStore } from '../../../../core/store';
import type { AgentKind, CharacterTask, CharacterView, DetectedAgent } from '../../../../core/types';
import {
  isSameModel,
  mergeModelFact,
  MODEL_SWITCH_SOURCE_LABELS,
  noteActualModel,
  projectModelFact,
  resolveModelSwitch,
  type ModelSwitchEvent,
} from '../../../../core/usage/model-switch';
import {
  ensureCharacterTasksTable,
  loadModelFactByTaskId,
  upsertTask,
} from '../../persistence/task-record-dao';
import { parseOpenclawExecOutput } from '../adapters/openclaw';
import type { SpawnOptions, TransportEvent } from '../transport';
import { createTaskService, type TaskPersistRecord, type TaskTransportFactory } from '../../task-service';

// ============================================================================
// 纯模型（core/usage/model-switch.ts）
// ============================================================================

describe('模型切换的纯模型（src/core/usage/model-switch.ts）', () => {
  test('usage_receipt：名义 ≠ 实跑 ⇒ 出事件；两者同一个模型 ⇒ 不出事件（没切换就别刷）', () => {
    const switched = resolveModelSwitch({
      taskId: 't1',
      at: 1000,
      source: 'usage_receipt',
      nominalModel: 'astra',
      actualModel: 'gpt-5.6-luna',
    });
    expect(switched).not.toBeNull();
    // 双字段：名义与实跑**同时**在场。
    expect(switched?.nominalModel).toBe('astra');
    expect(switched?.actualModel).toBe('gpt-5.6-luna');

    const same = resolveModelSwitch({
      taskId: 't1',
      at: 1000,
      source: 'usage_receipt',
      nominalModel: 'astra',
      actualModel: 'astra',
    });
    expect(same).toBeNull();
  });

  test('usage_receipt：名义缺席 ⇒ 判不了（回 null，不拿实跑冒充名义）', () => {
    expect(
      resolveModelSwitch({
        taskId: 't1',
        at: 1000,
        source: 'usage_receipt',
        nominalModel: null,
        actualModel: 'gpt-5.6-luna',
      }),
    ).toBeNull();
  });

  test('binding_unsupported / channel_fallback / breaker_reroute：必产事件（不可静默）', () => {
    for (const source of ['binding_unsupported', 'channel_fallback', 'breaker_reroute'] as const) {
      const event = resolveModelSwitch({
        taskId: 't1',
        at: 1000,
        source,
        nominalModel: 'astra',
        actualModel: null,
      });
      expect(event).not.toBeNull();
      expect(event?.source).toBe(source);
      // 实跑未知就写 null（**不拿 CLI 默认模型冒充**）。
      expect(event?.actualModel).toBeNull();
    }
  });

  test('provider 前缀差异不算换模型（否则满屏假事件）', () => {
    expect(isSameModel('glm-5.4', 'newapi/glm-5.4')).toBe(true);
    expect(isSameModel('glm-5.4', 'glm-5.3-flash')).toBe(false);
    expect(isSameModel(null, 'glm-5.4')).toBe(false);
  });

  test('事实合并：双字段留存 + 切换计数只增 + 实跑可被回执独立填上', () => {
    const event = resolveModelSwitch({
      taskId: 't1',
      at: 1000,
      source: 'usage_receipt',
      nominalModel: 'astra',
      actualModel: 'gpt-5.6-luna',
    }) as ModelSwitchEvent;
    const merged = mergeModelFact(null, event);
    expect(merged.nominalModel).toBe('astra');
    expect(merged.actualModel).toBe('gpt-5.6-luna');
    expect(merged.switched).toBe(true);
    expect(merged.switchCount).toBe(1);
    expect(merged.lastSource).toBe('usage_receipt');

    // 回执到了但没构成切换 ⇒ 只填实跑那一格，不产事件。
    const noted = noteActualModel(merged, { taskId: 't1', at: 2000, actualModel: 'astra' });
    expect(noted.actualModel).toBe('astra');
    expect(noted.switched).toBe(false);
    expect(noted.switchCount).toBe(1);
  });

  test('触发源标签齐全（会话面 / 面板 / 日志共用同一份说法）', () => {
    expect(Object.keys(MODEL_SWITCH_SOURCE_LABELS).sort()).toEqual(
      ['binding_unsupported', 'breaker_reroute', 'channel_fallback', 'usage_receipt'].sort(),
    );
  });
});

// ============================================================================
// 适配器层：usage 回执要带上**实跑模型**
// ============================================================================

describe('适配器层：usage 回执自报的实跑模型（openclaw exec 信封）', () => {
  test('信封顶层的 model ⇒ 事件上的 model 字段（实跑模型进事件流）', () => {
    const envelope = JSON.stringify({
      status: 'ok',
      final: '干完了。',
      usage: { input: 120, output: 30, total: 150 },
      model: 'newapi/glm-5.4',
    });
    const events = parseOpenclawExecOutput(envelope);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'message',
      text: '干完了。',
      usage: { input: 120, output: 30, total: 150 },
      model: 'newapi/glm-5.4',
    });
  });

  test('信封没给 model ⇒ 事件上**没有**这个键（不编一个模型名）', () => {
    const envelope = JSON.stringify({ status: 'ok', final: '干完了。' });
    const events = parseOpenclawExecOutput(envelope);
    expect('model' in (events[0] as unknown as Record<string, unknown>)).toBe(false);
  });
});

// ============================================================================
// 生产接线（task-service）：切换事件必达 + 双记录 + 落库
// ============================================================================

const CHEN: CharacterView = {
  id: 'ch-chen',
  name: '沉舟',
  persona: '测试用角色。',
  level: 1,
  experience: 0,
  agentKind: 'claude-code',
  model: 'astra',
  skinId: null,
  externalSessionId: null,
};

const DETECTED_CLAUDE: DetectedAgent = {
  kind: 'claude-code',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '2.1.0',
  path: '/usr/local/bin/claude',
};

const DETECTED_DSH: DetectedAgent = {
  kind: 'dsh',
  tier: 'T2',
  installed: true,
  status: 'installed',
  version: '0.1.0',
  path: '/usr/local/bin/dsh',
};

interface Harness {
  readonly service: ReturnType<typeof createTaskService>;
  readonly manager: ReturnType<typeof createTaskManager>;
  readonly store: CoreStore;
  readonly persisted: TaskPersistRecord[];
  readonly sessionEvents: () => SessionEvent[];
  seed(prompt: string): CharacterTask;
  statusOf(taskId: string): CharacterTask['status'] | undefined;
}

/** 造一条 transport 事件流（默认：一条 message + 一条 done）。 */
function scripted(events: readonly TransportEvent[]): AsyncGenerator<TransportEvent> {
  return (async function* run(): AsyncGenerator<TransportEvent> {
    for (const event of events) yield event;
  })();
}

const harnessStops: Array<() => void> = [];

function makeHarness(options: {
  readonly character?: CharacterView;
  readonly detected?: readonly DetectedAgent[];
  readonly events?: readonly TransportEvent[];
  readonly breakerNow?: () => number;
}): Harness {
  resetBus();
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [options.character ?? CHEN],
    detectedAgents: [...(options.detected ?? [DETECTED_CLAUDE])],
    units: [],
  }));
  const manager = createTaskManager({ store, now: () => 0 });
  const persisted: TaskPersistRecord[] = [];
  const sessionEvents: SessionEvent[] = [];
  const sessionManager = createSessionManager({
    store,
    persist: {
      persistSession: () => undefined,
      persistEvent: (event) => {
        sessionEvents.push(event);
      },
    },
  });
  const factory: TaskTransportFactory = (_kind: AgentKind) => ({
    spawn: (_prompt: string, _options?: SpawnOptions): AsyncIterable<TransportEvent> => {
      const run = scripted(
        options.events ?? [
          { type: 'message', text: 'ok' },
          { type: 'done', exitCode: 0, text: 'ok', sessionId: null },
        ],
      );
      return { [Symbol.asyncIterator]: () => run };
    },
  });
  const service = createTaskService({
    getState: () => store.getState(),
    createTransport: factory,
    taskManager: manager,
    persistTask: (record) => {
      persisted.push(record);
    },
    sessions: sessionManager,
    logger: () => {
      /* 测试不收日志 */
    },
    ...(options.breakerNow
      ? { rateLimitBreaker: { now: options.breakerNow, baseCooldownMs: 1_000 } }
      : {}),
  });
  harnessStops.push(service.start());
  return {
    service,
    manager,
    store,
    persisted,
    sessionEvents: () => [...sessionEvents],
    seed: (prompt: string) => {
      const task = manager.assignTask({ characterId: (options.character ?? CHEN).id, prompt });
      if (!task) throw new Error(`派发失败：${prompt}`);
      return task;
    },
    statusOf: (taskId) => store.getState().tasks?.find((task) => task.id === taskId)?.status,
  };
}

/** 让微任务跑几拍（执行环是 fire-and-forget 的异步链路）。 */
async function flush(times = 60): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

/** 等条件成立（带超时 —— 条件不成立时给一句人话，不挂死）。 */
async function waitFor(predicate: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error(`等待超时：${label}`);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

/** 会话里那条「模型切换」step 埋点。 */
function modelSwitchSteps(events: readonly SessionEvent[]): string[] {
  return events
    .filter((event) => event.type === 'step')
    .map((event) => event.payload)
    .filter((payload) => payload.label === '模型切换')
    .map((payload) => payload.detail ?? '');
}

describe('生产接线：切换事件必达 + 双字段（task_1797910368377_15）', () => {
  afterEach(() => {
    harnessStops.splice(0).forEach((stop) => stop());
    resetBus();
  });

  test('usage_receipt：实跑模型 ≠ 名义模型 ⇒ 必产事件（会话埋点 + 台账双字段）', async () => {
    const h = makeHarness({
      events: [
        // 上游自报实跑模型 —— 与角色请求的「astra」不是同一个（静默路由）。
        { type: 'message', text: 'ok', model: 'gpt-5.6-luna' },
        { type: 'done', exitCode: 0, text: 'ok', sessionId: null },
      ],
    });

    const task = h.seed('跑一轮');
    await waitFor(() => h.statusOf(task.id) === 'completed', '任务收尾');

    // ① 事件必达：既有会话事件面上一条「模型切换」埋点。
    const steps = modelSwitchSteps(h.sessionEvents());
    expect(steps.length).toBeGreaterThan(0);
    expect(steps[0]).toContain('名义模型 astra');
    expect(steps[0]).toContain('实跑模型 gpt-5.6-luna');

    // ② 双字段：进程内事实里名义与实跑**同时**在场。
    const fact = h.service.modelFact?.(task.id) ?? null;
    expect(fact).not.toBeNull();
    expect(fact?.nominalModel).toBe('astra');
    expect(fact?.actualModel).toBe('gpt-5.6-luna');
    expect(fact?.switched).toBe(true);
    expect(fact?.lastSource).toBe('usage_receipt');

    // ③ 快照上带着同一份事实（随既有 persistTask 通道落库 —— 不另开写路径）。
    const withFact = h.persisted.filter((record) => record.modelFact !== undefined);
    expect(withFact.length).toBeGreaterThan(0);
    expect(withFact[withFact.length - 1]?.modelFact?.actualModel).toBe('gpt-5.6-luna');
  });

  test('usage_receipt：实跑 == 名义 ⇒ 不产切换事件，但「实跑」那一格照样填上', async () => {
    const h = makeHarness({
      events: [
        { type: 'message', text: 'ok', model: 'astra' },
        { type: 'done', exitCode: 0, text: 'ok', sessionId: null },
      ],
    });

    const task = h.seed('跑一轮');
    await waitFor(() => h.statusOf(task.id) === 'completed', '任务收尾');

    // 没切换 ⇒ 不刷事件（不可静默 ≠ 制造噪声）。
    expect(modelSwitchSteps(h.sessionEvents())).toHaveLength(0);
    const fact = h.service.modelFact?.(task.id) ?? null;
    expect(fact?.nominalModel).toBe('astra');
    expect(fact?.actualModel).toBe('astra');
    expect(fact?.switched).toBe(false);
    expect(fact?.switchCount).toBe(0);
  });

  test('binding_unsupported：角色绑了模型但 CLI 不支持指定模型 ⇒ 必产事件（实跑未回报）', async () => {
    const dshCharacter: CharacterView = { ...CHEN, agentKind: 'dsh', model: 'glm-5.4' };
    const h = makeHarness({ character: dshCharacter, detected: [DETECTED_DSH] });

    const task = h.seed('跑一轮');
    await waitFor(() => h.statusOf(task.id) === 'completed', '任务收尾');

    const steps = modelSwitchSteps(h.sessionEvents());
    expect(steps.length).toBeGreaterThan(0);
    expect(steps[0]).toContain('名义模型 glm-5.4');
    // 实跑没回报就写「未回报」—— 不拿 CLI 默认模型冒充。
    expect(steps[0]).toContain('实跑模型 未回报');

    const fact = h.service.modelFact?.(task.id) ?? null;
    expect(fact?.nominalModel).toBe('glm-5.4');
    expect(fact?.actualModel).toBeNull();
    expect(fact?.lastSource).toBe('binding_unsupported');
  });

  test('breaker_reroute：熔断探活放行那一拍 ⇒ 必产事件（路由变了要说出来）', async () => {
    let clock = 1_000;
    const h = makeHarness({
      breakerNow: () => clock,
      events: [
        // 第一轮：上游限流 ⇒ 熔断开闸（通道 open）。
        { type: 'error', message: 'API Error: Request rejected (429)', code: 'rate_limited' },
      ],
    });

    const first = h.seed('第一轮（撞限流）');
    await waitFor(() => h.statusOf(first.id) === 'failed', '第一轮失败收尾');

    // 冷却到期（baseCooldownMs = 1000）⇒ 下一轮走**探活放行**（half_open）= 改道那一拍。
    clock += 2_000;
    const second = h.seed('第二轮（探活放行）');
    await waitFor(() => h.statusOf(second.id) !== undefined, '第二轮起跑');

    const fact = h.service.modelFact?.(second.id) ?? null;
    expect(fact).not.toBeNull();
    expect(fact?.lastSource).toBe('breaker_reroute');
    expect(fact?.nominalModel).toBe('astra');
    // 探活那一拍实跑还没回报 ⇒ null（不编）。
    expect(fact?.actualModel).toBeNull();
  });

  test('落库那一面：模型事实两列都在（名义 + 实跑），一行一任务', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-model-fact-'));
    const db = new Database(path.join(dir, 'tasks.sqlite'));
    try {
      await db.initialize();
      ensureCharacterTasksTable(db);
      upsertTask(db, {
        id: 'task-1',
        characterId: 'ch-1',
        prompt: '侦察北门',
        status: 'running',
        output: '',
        createdAt: 1700000000000,
        startedAt: null,
        endedAt: null,
      });

      const fact = mergeModelFact(null, {
        taskId: 'task-1',
        at: 1700000001000,
        source: 'usage_receipt',
        nominalModel: 'astra',
        actualModel: 'gpt-5.6-luna',
      });
      upsertTask(db, {
        id: 'task-1',
        characterId: 'ch-1',
        prompt: '侦察北门',
        status: 'running',
        output: '',
        createdAt: 1700000000000,
        startedAt: null,
        endedAt: null,
        modelFact: fact,
      });

      const loaded = loadModelFactByTaskId(db, 'task-1');
      expect(loaded?.nominalModel).toBe('astra');
      expect(loaded?.actualModel).toBe('gpt-5.6-luna');
      expect(loaded?.switched).toBe(true);
      expect(loaded?.switchCount).toBe(1);
      expect(loaded?.lastSource).toBe('usage_receipt');

      // 面板读数投影只吃台账行 ⇒ 与库里那一份同源。
      expect(projectModelFact(loaded).label).toBe('gpt-5.6-luna（名义 astra）');
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
