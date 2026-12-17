/**
 * 集成测试：**运行中产出快照落库**（@since task_1797489309069_9，SPEC D2）——
 *   此前 character_tasks.output 列在 running 期恒空串（只有终态才落），
 *   stratix_task_status(include_output:true) 的库面读口在任务跑着时整段空窗。
 *   修复面：派单式回路在「输出活动」既有节流拍（60s）上，把截至此刻的累计产出
 *   （超上限留尾，与 output_tail 同取向）落一条 status 仍 'running' 的快照；
 *   审批续段回路带同口径节流锚（noteContinuationProgress）；拉取式回合同一拍落库。
 * 覆盖验收口径：
 *   1. 节流拍上落运行中快照：status='running'、output=累计产出（起步窗口内不落）；
 *   2. 节流：60s 窗内多条 message 只落一拍；
 *   3. 终态不被盖：完成路径全文是最后一条快照，其后不再出现 running 快照；
 *   4. 无 done 的流自然结束：既有 fallback 立即 failTask（防回归钉）。
 *
 * 总线隔离靠 resetBus()（service 直连 core/bus 单例，与 task-session-events.test.ts 同一手法）；
 * 节流时钟靠 Date.now 打桩（脚本步进 advanceMs —— 生成器惰性求值 ⇒ 推进发生在消息被消费的时刻）。
 */

import { resetBus } from '../../core/bus';
import { createSessionManager, type SessionEvent } from '../../core/session';
import { createTaskManager } from '../../core/task';
import { createStore, type CoreStore } from '../../core/store';
import type { CharacterView, DetectedAgent } from '../../core/types';
import type { SpawnOptions, TransportEvent } from '../services/cli-transport/transport';
import {
  createTaskService,
  type TaskPersistRecord,
  type TaskTransportFactory,
} from '../services/task-service';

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
  externalSessionId: null,
};

const detectedClaude: DetectedAgent = {
  kind: 'claude-code',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '2.1.0',
  path: '/usr/local/bin/claude',
};

/** 脚本步：transport 事件，或 {advanceMs} —— 消费到这一步时把假时钟往前拨。 */
type ScriptStep = TransportEvent | { readonly advanceMs: number };
const isAdvance = (step: ScriptStep): step is { readonly advanceMs: number } =>
  'advanceMs' in step;

/** 假时钟（60s 节流窗的步进由脚本里的 advanceMs 驱动 —— 单测不真睡）。 */
let fakeNow = 1_700_000_035_000;

/** 带时钟步进的打桩 transport：advanceMs 步进发生在生成器被拉到该步的时刻。 */
function clockedFactory(steps: readonly ScriptStep[]): TaskTransportFactory {
  return () => ({
    spawn: (_prompt: string, _options?: SpawnOptions): AsyncIterable<TransportEvent> => {
      const run = async function* (): AsyncGenerator<TransportEvent> {
        for (const step of steps) {
          if (isAdvance(step)) {
            fakeNow += step.advanceMs;
            continue;
          }
          yield step;
        }
      };
      return { [Symbol.asyncIterator]: () => run() };
    },
  });
}

interface Harness {
  readonly store: CoreStore;
  readonly events: SessionEvent[];
  readonly persisted: TaskPersistRecord[];
  readonly service: ReturnType<typeof createTaskService>;
  readonly manager: ReturnType<typeof createTaskManager>;
}

let idSeq = 0;
let sessionSeq = 0;
const stops: Array<() => void> = [];

function makeHarness(options: { readonly script?: ScriptStep[] } = {}): Harness {
  resetBus();
  idSeq = 0;
  sessionSeq = 0;
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [character],
    detectedAgents: [detectedClaude],
    units: [],
  }));
  const events: SessionEvent[] = [];
  const sessions = createSessionManager({
    store,
    now: () => fakeNow,
    createId: (prefix) => `${prefix}_${++sessionSeq}`,
    persist: {
      persistSession: () => undefined,
      persistEvent: (event) => {
        events.push(event);
      },
    },
  });
  const manager = createTaskManager({
    store,
    now: () => fakeNow,
    createId: (prefix) => `${prefix}_${++idSeq}`,
  });
  const persisted: TaskPersistRecord[] = [];
  const service = createTaskService({
    getState: () => store.getState(),
    createTransport: clockedFactory(options.script ?? []),
    taskManager: manager,
    sessions,
    persistTask: (record) => {
      persisted.push(record);
    },
  });
  stops.push(service.start());
  return { store, events, persisted, service, manager };
}

/** 等微任务跑几拍（runTask 是 fire-and-forget 的 async 链，只能靠微任务推进）。 */
async function flush(times = 64): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

/** status='running' 且 output 非空的落库快照（= 本修复的产物）。 */
function runningSnapshots(persisted: readonly TaskPersistRecord[]): TaskPersistRecord[] {
  return persisted.filter((record) => record.status === 'running' && record.output.length > 0);
}

beforeEach(() => {
  stops.length = 0;
  resetBus();
  fakeNow = 1_700_000_035_000;
  jest.spyOn(Date, 'now').mockImplementation(() => fakeNow);
});

afterEach(() => {
  stops.forEach((stop) => stop());
  stops.length = 0;
  jest.restoreAllMocks();
  resetBus();
});

// ============================================================================
// 用例
// ============================================================================

describe('运行中产出快照落库（D2）', () => {
  test('节流拍上落 running 快照；终态全文是最后一条，其后不再有 running 快照', async () => {
    const h = makeHarness({
      script: [
        { type: 'message', text: '早段' }, // 起步窗口内：不落
        { advanceMs: 61_000 }, // 拨过节流窗
        { type: 'message', text: '晚段——运行中可见' }, // 这一条触发「输出活动」拍 + 快照落库
        { type: 'done', exitCode: 0, text: 'ok', sessionId: 'cli-1' },
      ],
    });

    const task = h.manager.assignTask({ characterId: 'ch-1', prompt: '长任务' });
    expect(task).not.toBeNull();
    await flush();

    const snapshots = runningSnapshots(h.persisted);
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]?.id).toBe(task?.id);
    expect(snapshots[0]?.characterId).toBe('ch-1');
    expect(snapshots[0]?.status).toBe('running');
    expect(snapshots[0]?.output).toBe('早段晚段——运行中可见');

    // 终态全文落库是**最后一条**；其后不再出现 running 快照（终态真相永不被旧摘要盖掉）。
    const last = h.persisted[h.persisted.length - 1];
    expect(last?.status).toBe('completed');
    expect(last?.output).toBe('早段晚段——运行中可见');
    const completedAt = h.persisted.findIndex((record) => record.status === 'completed');
    expect(completedAt).toBeGreaterThanOrEqual(0);
    expect(h.persisted.slice(completedAt + 1).some((record) => record.status === 'running')).toBe(
      false
    );
  });

  test('60s 窗内多条 message 只落一拍（节流，不逐条落库）', async () => {
    const h = makeHarness({
      script: [
        { type: 'message', text: '一' },
        { advanceMs: 61_000 },
        { type: 'message', text: '二' }, // 第一拍：累计「一二」
        { type: 'message', text: '三' }, // 同一拍（时钟未动）：不落
        { advanceMs: 61_000 },
        { type: 'message', text: '四' }, // 第二拍：累计「一二三四」
        { type: 'done', exitCode: 0, text: 'ok', sessionId: 'cli-1' },
      ],
    });
    h.manager.assignTask({ characterId: 'ch-1', prompt: '快活' });
    await flush();

    const snapshots = runningSnapshots(h.persisted);
    expect(snapshots).toHaveLength(2);
    expect(snapshots[0]?.output).toBe('一二');
    expect(snapshots[1]?.output).toBe('一二三四');
  });

  test('起步窗口内不落（短任务零额外快照，事件序列与改动前一致）', async () => {
    const h = makeHarness({
      script: [
        { type: 'message', text: '很快完事' },
        { type: 'done', exitCode: 0, text: 'ok', sessionId: 'cli-1' },
      ],
    });
    h.manager.assignTask({ characterId: 'ch-1', prompt: '短任务' });
    await flush();

    expect(runningSnapshots(h.persisted)).toHaveLength(0);
    const last = h.persisted[h.persisted.length - 1];
    expect(last?.status).toBe('completed');
    expect(last?.output).toBe('很快完事');
  });
});

describe('无 done 的流自然结束：fallback 立即失败（既有行为防回归钉）', () => {
  test('流结束无 done → 立即 failed 落库 + 会话 failed，不悬空', async () => {
    const h = makeHarness({
      script: [{ type: 'message', text: '干了活' }],
    });
    h.manager.assignTask({ characterId: 'ch-1', prompt: '流会断的活' });
    await flush();

    const last = h.persisted[h.persisted.length - 1];
    expect(last?.status).toBe('failed');
    expect(last?.output).toContain('transport 事件流异常结束');
    expect(h.events.some((event) => event.type === 'failed')).toBe(true);
    expect(h.persisted.some((record) => record.status === 'completed')).toBe(false);
  });
});
