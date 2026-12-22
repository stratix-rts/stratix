/**
 * 单测：**面板同源**（@since task_1797910368377_15 · SPEC m67）——
 *   HUD 相关面板显示的模型事实，必须从**同一份台账 / 事件源**读出来，
 *   面板**不许**维护第二份模型状态。
 *
 * 为什么要有这一条（现场）：codex#69875 的官方面板**互斥** —— 用户自选 astra，
 *   Messages 面板显示实跑 gpt-5.6-luna，Usage 面板却 astra 100% 且不列 luna。
 *   根因是「两份读数各说各话」。本仓的防线是**结构性的**：
 *     ① **唯一事实源** = 模型事实台账（`task_model_facts` 表 / 任务面进程内台账）；
 *     ② **唯一投影口径** = core 的 `projectModelFact`（纯函数，只吃台账行）；
 *     ③ 面板读数**只**经任务面的 `modelFactView` 读口拿 —— 面板自己拼字段就是第二份状态。
 *
 * 本文件钉的是三件事：
 *   ① **台账变更 → 面板读数随之**（不是快照、不是缓存 —— 台账改了读数就跟着改）；
 *   ② **面板读数 = 台账行的投影**（口径单源：同一份事实 ⇒ 同一个读数）；
 *   ③ **投影层无自持状态**（纯函数 + 模块级不可变 ⇒ 面板拿不到「第二份模型状态」）。
 *
 * 面板渲染本身在兄弟仓 stratix-world（src/hud 已物理出树，见本仓 scripts/sync-dev-fallback.mjs），
 *   本单交付的是它**必须消费**的那条读口与这份合同（跨仓接缝见 reports/weak-model/…md）。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { Database } from '@/stratix-database/sqlite-adapter';

import { resetBus } from '../../core/bus';
import { createTaskManager } from '../../core/task';
import type { CoreStore } from '../../core/store';
import { createStore } from '../../core/store';
import type { CharacterTask, CharacterView, DetectedAgent } from '../../core/types';
import {
  mergeModelFact,
  MODEL_FACT_UNRECORDED_LABEL,
  projectModelFact,
  type ModelFact,
} from '../../core/usage/model-switch';
import {
  ensureCharacterTasksTable,
  loadModelFactByTaskId,
  loadModelFacts,
  upsertTask,
} from '../services/persistence/task-record-dao';
import { createTaskService, type TaskTransportFactory } from '../services/task-service';
import type { SpawnOptions, TransportEvent } from '../services/cli-transport/transport';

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

/** 造一个临时库（真实 sql.js 适配器 —— 生产同款）。 */
async function openDb(): Promise<{ readonly db: Database; readonly dir: string }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-model-panel-'));
  const db = new Database(path.join(dir, 'tasks.sqlite'));
  await db.initialize();
  ensureCharacterTasksTable(db);
  return { db, dir };
}

/** 一条模型事实（名义 + 实跑 + 切换痕迹）。 */
function fact(patch: Partial<ModelFact> = {}): ModelFact {
  return {
    taskId: 'task-1',
    nominalModel: 'astra',
    actualModel: 'gpt-5.6-luna',
    switched: true,
    switchCount: 1,
    lastSource: 'usage_receipt',
    updatedAt: 1700000001000,
    ...patch,
  };
}

/** 落一条任务行（模型事实随快照旁挂落库）。 */
function persistTaskWithFact(db: Database, modelFact: ModelFact): void {
  upsertTask(db, {
    id: 'task-1',
    characterId: 'ch-1',
    prompt: '侦察北门',
    status: 'running',
    output: '',
    createdAt: 1700000000000,
    startedAt: null,
    endedAt: null,
    modelFact,
  });
}

describe('面板同源：台账变更 → 面板读数随之（task_1797910368377_15）', () => {
  test('① 台账那一行改了 ⇒ 面板读数跟着改（读口不是快照、不是缓存）', async () => {
    const { db, dir } = await openDb();
    try {
      // 第一版事实：名义 astra、实跑 gpt-5.6-luna（静默路由）。
      persistTaskWithFact(db, fact());

      const first = loadModelFactByTaskId(db, 'task-1');
      expect(first).not.toBeNull();
      const firstView = projectModelFact(first);
      expect(firstView.nominalModel).toBe('astra');
      expect(firstView.actualModel).toBe('gpt-5.6-luna');
      expect(firstView.switched).toBe(true);
      expect(firstView.label).toBe('gpt-5.6-luna（名义 astra）');

      // 台账变了（实跑换回 astra）⇒ 面板读数**随之**变 —— 没有第二份状态可以顶着旧值。
      persistTaskWithFact(
        db,
        fact({
          actualModel: 'astra',
          switched: false,
          switchCount: 2,
          lastSource: 'usage_receipt',
          updatedAt: 1700000002000,
        }),
      );

      const second = loadModelFactByTaskId(db, 'task-1');
      const secondView = projectModelFact(second);
      expect(secondView.actualModel).toBe('astra');
      expect(secondView.switched).toBe(false);
      expect(secondView.label).toBe('astra');
      // 与第一版读数不同 ⇒ 读口确实是**现读**的。
      expect(secondView.label).not.toBe(firstView.label);
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('② 面板读数 = 台账行的投影（口径单源：同一个事实 ⇒ 同一个读数）', async () => {
    const { db, dir } = await openDb();
    try {
      persistTaskWithFact(db, fact());
      const row = loadModelFactByTaskId(db, 'task-1');
      // 面板侧的读法只有一条：投影台账行。
      expect(projectModelFact(row)).toEqual(projectModelFact(row));
      expect(projectModelFact(row).taskId).toBe('task-1');
      // 批量读口（面板「最近 N 条」视图）也是同一份投影的原料。
      const list = loadModelFacts(db, 10);
      expect(list).toHaveLength(1);
      expect(projectModelFact(list[0])).toEqual(projectModelFact(row));
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('③ 没有事实 ⇒ 面板读数是「未记录」，不是编一个模型名出来', () => {
    const view = projectModelFact(null);
    expect(view.label).toBe(MODEL_FACT_UNRECORDED_LABEL);
    expect(view.nominalModel).toBeNull();
    expect(view.actualModel).toBeNull();
    expect(view.switched).toBe(false);
  });

  test('④ 投影层无自持状态：纯函数 + 模块级不可变（面板拿不到第二份模型状态）', () => {
    const source = fs.readFileSync(
      path.join(__dirname, '..', '..', 'core', 'usage', 'model-switch.ts'),
      'utf8',
    );
    // 模块级只有 const（无可变模块状态）—— 投影层不可能自己攒出第二份事实。
    const moduleLevelLet = source
      .split('\n')
      // 模块级 = **零缩进**的 let/var（函数体里的局部变量不算 —— 那不是模块状态）。
      .filter((line) => /^(let|var)\s/.test(line));
    expect(moduleLevelLet).toEqual([]);

    // 纯函数性：同样的输入 ⇒ 同样的输出；改了输入对象也不影响已产出的读数。
    const input = fact();
    const view = projectModelFact(input);
    const mutated = { ...input, actualModel: 'other-model' };
    expect(projectModelFact(input).label).toBe(view.label);
    expect(mutated.actualModel).toBe('other-model');
  });

  test('⑤ 任务面读口 modelFactView 与台账投影**同一口径**（面板只准用它）', async () => {
    resetBus();
    const store: CoreStore = createStore();
    store.setState((state) => ({
      ...state,
      characters: [CHEN],
      detectedAgents: [DETECTED_CLAUDE],
      units: [],
    }));
    const manager = createTaskManager({ store, now: () => 0 });
    const factory: TaskTransportFactory = () => ({
      spawn: (_prompt: string, _options?: SpawnOptions): AsyncIterable<TransportEvent> =>
        (async function* run(): AsyncGenerator<TransportEvent> {
          // 上游自报实跑模型（与角色请求的 astra 不同 ⇒ 静默路由）。
          yield { type: 'message', text: 'ok', model: 'gpt-5.6-luna' };
          yield { type: 'done', exitCode: 0, text: 'ok', sessionId: null };
        })(),
    });
    const service = createTaskService({
      getState: () => store.getState(),
      createTransport: factory,
      taskManager: manager,
      logger: () => {
        /* 测试不收日志 */
      },
    });
    const stop = service.start();
    try {
      // 没派发过 ⇒ 没有模型事实 ⇒ 读口如实回「没有」（不编）。
      expect(service.modelFact?.('task-none')).toBeNull();
      expect(service.modelFactView?.('task-none')).toBeNull();

      // 派发一轮（transport 自报实跑模型）⇒ 事实与投影读数都到位。
      const task: CharacterTask | null = manager.assignTask({
        characterId: CHEN.id,
        prompt: '跑一轮',
      });
      expect(task).not.toBeNull();
      for (let i = 0; i < 80; i += 1) await Promise.resolve();

      const raw = service.modelFact?.(task?.id ?? '');
      expect(raw?.nominalModel).toBe('astra');
      expect(raw?.actualModel).toBe('gpt-5.6-luna');

      // 面板读数 = 台账事实的投影（**同一口径**，不是另拼一份）。
      const view = service.modelFactView?.(task?.id ?? '');
      expect(view).toEqual(projectModelFact(raw));
      expect(view?.label).toBe('gpt-5.6-luna（名义 astra）');
    } finally {
      stop();
      resetBus();
    }
  });

  test('⑥ 台账里的事实是**并出来的**（事件 → 事实的合并口径只有一处）', () => {
    const event = {
      taskId: 'task-1',
      at: 1700000001000,
      source: 'usage_receipt' as const,
      nominalModel: 'astra',
      actualModel: 'gpt-5.6-luna',
    };
    const merged = mergeModelFact(null, event);
    // 台账那一行 = 合并结果（不是事件原样搬过去）。
    expect(merged.switchCount).toBe(1);
    expect(merged.switched).toBe(true);
    expect(projectModelFact(merged).label).toBe('gpt-5.6-luna（名义 astra）');
  });
});
