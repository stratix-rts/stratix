/**
 * 集成测试：备忘录块注入派单 prompt（task_1797477892077_1 · 三层分域备忘录 · D2）。
 *
 * 覆盖：首发 prompt 里的 `<stratix-memo>` 块 / **可见性矩阵在派单口的实际效果**
 *   （系统级不进、项目级 audience=copilot 不进、audience=worker 进、任务级进）/
 *   供给口 null·缺省·抛错 ⇒ 无块且任务照常完成 / 与战场现状块互不嵌套（独立标签）。
 *
 * transport 打桩（脚本化事件序列），core 侧用真 store + 真 task manager。
 */

import { resetBus } from '../../core/bus';
import { createTaskManager } from '../../core/task';
import { createStore } from '../../core/store';
import type { CharacterView, DetectedAgent } from '../../core/types';
import type { SpawnOptions, TransportEvent } from '../services/cli-transport/transport';
import { createTaskService, type TaskPersistRecord, type TaskTransportFactory } from '../services/task-service';
import type { MemoContextInput, MemoContextQuery } from '../services/memo-context-block';
import type { MemoRecord } from '../services/memo-context-block';

// ============================================================================
// 夹具
// ============================================================================

const character: CharacterView = {
  id: 'ch-1',
  name: '阿尔法',
  persona: '冷静的战术分析师。',
  level: 1,
  experience: 0,
  agentKind: 'claude-code',
  skinId: null,
};

const detectedClaude: DetectedAgent = {
  kind: 'claude-code',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '2.1.0',
  path: '/usr/local/bin/claude',
};

/** 一次 spawn 的记账（prompt 是断言点）。 */
interface SpawnRecord {
  readonly prompt: string;
  readonly options: SpawnOptions | undefined;
}

type Script = (record: SpawnRecord) => AsyncGenerator<TransportEvent>;

function scripted(...events: TransportEvent[]): Script {
  return async function* script(): AsyncGenerator<TransportEvent> {
    for (const event of events) yield event;
  };
}

function makeFactory(scripts: Script[]): { factory: TaskTransportFactory; calls: SpawnRecord[] } {
  const calls: SpawnRecord[] = [];
  let index = 0;
  const factory: TaskTransportFactory = () => ({
    spawn: (prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> => {
      calls.push({ prompt, options });
      const script = scripts[Math.min(index, scripts.length - 1)];
      index += 1;
      return script({ prompt, options });
    },
  });
  return { factory, calls };
}

function memo(overrides: Partial<MemoRecord> = {}): MemoRecord {
  return {
    scope: 'project:stratix',
    audience: 'worker',
    title: '提交纪律',
    content: '提交前先跑门禁。',
    updated_at: 1_700_000_000_000,
    updated_by: 'copilot',
    ...overrides,
  };
}

interface Harness {
  readonly calls: SpawnRecord[];
  readonly tasks: () => Array<{ readonly status: string }>;
  readonly manager: ReturnType<typeof createTaskManager>;
}

function makeHarness(
  provideMemoContext?: (query: MemoContextQuery) => MemoContextInput | null,
): Harness {
  resetBus();
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [character],
    detectedAgents: [detectedClaude],
    units: [],
  }));
  const manager = createTaskManager({
    store,
    now: () => 1234,
    createId: (prefix) => `${prefix}_1`,
  });
  const { factory, calls } = makeFactory([
    scripted({ type: 'done', exitCode: 0, text: '干完了。', sessionId: null }),
  ]);
  const persisted: TaskPersistRecord[] = [];
  const service = createTaskService({
    getState: () => store.getState(),
    createTransport: factory,
    taskManager: manager,
    persistTask: (record) => persisted.push(record),
    ...(provideMemoContext ? { provideMemoContext } : {}),
  });
  // 订阅总线（不 start 就收不到 task.queued ⇒ 任务不会开跑）。
  service.start();
  return {
    calls,
    manager,
    tasks: () => store.getState().tasks ?? [],
  };
}

async function flush(times = 24): Promise<void> {
  for (let index = 0; index < times; index += 1) await Promise.resolve();
}

// ============================================================================
// 用例
// ============================================================================

describe('备忘录块注入派单 prompt（D2 接线 + D4 可见性矩阵在派单口的实际效果）', () => {
  it('首发 prompt 含 <stratix-memo> 块，且位置在角色设定之后、任务指令之前', async () => {
    const h = makeHarness(() => ({
      memos: [memo({ title: '代码风格', content: '注释用中文' })],
    }));
    h.manager.assignTask({ characterId: 'ch-1', prompt: '干活' });
    await flush();

    const prompt = h.calls[0]?.prompt ?? '';
    expect(prompt).toContain('<stratix-memo>');
    expect(prompt).toContain('</stratix-memo>');
    expect(prompt).toContain('注释用中文');
    expect(prompt.indexOf('【角色设定】')).toBeLessThan(prompt.indexOf('<stratix-memo>'));
    expect(prompt.indexOf('<stratix-memo>')).toBeLessThan(prompt.indexOf('【任务指令】'));
  });

  it('系统级不进派单 prompt（副驾操作记忆绝不注入 worker）', async () => {
    const h = makeHarness(() => ({
      memos: [memo({ scope: 'system', title: '车道画像', content: '本机车道：claude-code 主力' })],
    }));
    h.manager.assignTask({ characterId: 'ch-1', prompt: '干活' });
    await flush();

    const prompt = h.calls[0]?.prompt ?? '';
    expect(prompt).not.toContain('<stratix-memo>');
    expect(prompt).not.toContain('本机车道');
  });

  it('项目级 audience=copilot（编排面）不进派单 prompt；audience=worker 进', async () => {
    const copilotOnly = makeHarness(() => ({
      memos: [memo({ audience: 'copilot', title: '本周进展', content: '进展与决策记录' })],
    }));
    copilotOnly.manager.assignTask({ characterId: 'ch-1', prompt: '干活' });
    await flush();
    expect(copilotOnly.calls[0]?.prompt ?? '').not.toContain('进展与决策记录');

    const workerScoped = makeHarness(() => ({
      memos: [memo({ title: '代码风格', content: '注释用中文' })],
    }));
    workerScoped.manager.assignTask({ characterId: 'ch-1', prompt: '干活' });
    await flush();
    expect(workerScoped.calls[0]?.prompt ?? '').toContain('注释用中文');
  });

  it('任务级条目进派单 prompt', async () => {
    const h = makeHarness(() => ({
      memos: [memo({ scope: 'task:task_1', title: '本任务要求', content: '只改 memo 相关文件' })],
    }));
    h.manager.assignTask({ characterId: 'ch-1', prompt: '干活' });
    await flush();
    expect(h.calls[0]?.prompt ?? '').toContain('只改 memo 相关文件');
  });

  it('供给口 null / 缺省 / 抛错 ⇒ 无块，且任务照常完成（上下文是增强不是依赖）', async () => {
    const providers = [
      undefined,
      (): null => null,
      (): MemoContextInput => {
        throw new Error('boom');
      },
    ];
    for (const provideMemoContext of providers) {
      const h = makeHarness(provideMemoContext as never);
      h.manager.assignTask({ characterId: 'ch-1', prompt: '干活' });
      await flush();
      expect(h.calls[0]?.prompt ?? '').not.toContain('<stratix-memo>');
      expect(h.tasks()[0]?.status).toBe('completed');
    }
  });

  it('与战场现状块互不嵌套（两块都是独立标签）', async () => {
    resetBus();
    const store = createStore();
    store.setState((state) => ({
      ...state,
      characters: [character],
      detectedAgents: [detectedClaude],
      units: [],
    }));
    const manager = createTaskManager({ store, now: () => 1234, createId: (prefix) => `${prefix}_1` });
    const { factory, calls } = makeFactory([
      scripted({ type: 'done', exitCode: 0, text: '干完了。', sessionId: null }),
    ]);
    const service = createTaskService({
      getState: () => store.getState(),
      createTransport: factory,
      taskManager: manager,
      persistTask: () => undefined,
      provideContext: () => ({
        characterId: 'ch-1',
        characterName: '阿尔法',
        profileSummary: 'Lv.1 · EXP 0 · claude-code',
        peers: [],
        recentTasks: [],
        lastTopic: null,
      }),
      provideMemoContext: () => ({ memos: [memo({ content: '注释用中文' })] }),
    });
    service.start();
    manager.assignTask({ characterId: 'ch-1', prompt: '干活' });
    await flush();

    const prompt = calls[0]?.prompt ?? '';
    expect(prompt).toContain('<stratix-context>');
    expect(prompt).toContain('<stratix-memo>');
    const memoSection = prompt.slice(
      prompt.indexOf('<stratix-memo>'),
      prompt.indexOf('</stratix-memo>') + '</stratix-memo>'.length,
    );
    expect(memoSection).not.toContain('<stratix-context>');
    const contextSection = prompt.slice(
      prompt.indexOf('<stratix-context>'),
      prompt.indexOf('</stratix-context>') + '</stratix-context>'.length,
    );
    expect(contextSection).not.toContain('<stratix-memo>');
  });
});
