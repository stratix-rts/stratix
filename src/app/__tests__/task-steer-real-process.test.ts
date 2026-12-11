/**
 * 集成测试（真进程姿势）：追加指令（steer）的端到端一轮。
 *
 * 姿势照真进程用例（task-stop-real-process.test.ts）的同款口径：**假 transport + 真 setTimeout**
 *   —— 一轮真的在时间里跑起来（首轮挂到被中止、续轮真睡一会儿再收尾），
 *   不是靠微任务冲一遍就假装跑完。
 *
 * 覆盖的一条链：任务 running 中受理追加指令 → 首轮 abort → 续轮带着追加指令跑完
 *   → running 全程不变 → 终态 completed，且审计**已落盘**（经 audit node，不是只在内存回调里）。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { resetBus } from '../../core/bus';
import { createStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import type { AgentKind, CharacterView, DetectedAgent } from '../../core/types';
import type { SpawnOptions, TransportEvent } from '../services/cli-transport/transport';
import {
  createNodeTaskSteerAudit,
  TASK_STEER_AUDIT_FILE_NAME,
} from '../services/persistence/task-steer-audit-node';
import { createTaskService, type TaskPersistRecord, type TaskTransportFactory } from '../services/task-service';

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

/** 真等（毫秒）。 */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 轮询到条件成立（真进程用例的等法：不靠微任务，靠时间）。 */
async function waitFor(predicate: () => boolean, label: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await delay(10);
  }
  throw new Error(`等不到：${label}`);
}

interface SpawnCall {
  readonly prompt: string;
  readonly options: SpawnOptions | undefined;
}

/**
 * 假 transport：首轮挂到被中止（真等信号），续轮真睡一会儿再收尾。
 *
 * why 真等：续轮必须在**时间**里跑（首轮 abort → 续轮起 → 续轮 done），
 *   中间任何一步"同步假完成"都会把这条链测成空转。
 */
function makeTransport(): { factory: TaskTransportFactory; calls: SpawnCall[] } {
  const calls: SpawnCall[] = [];
  let round = 0;
  const factory: TaskTransportFactory = (_kind: AgentKind) => ({
    spawn: (prompt: string, options?: SpawnOptions) => {
      round += 1;
      const current = round;
      calls.push({ prompt, options });
      const run = async function* (): AsyncGenerator<TransportEvent> {
        if (current === 1) {
          yield { type: 'session', sessionId: 'sess-real-1' };
          yield { type: 'message', text: '第一轮做到一半' };
          // 真等中止信号（信号可能已经 abort ⇒ 先看一眼状态）；兜底定时器随中止一起清掉
          //   （不清 ⇒ 测试跑完还有一个 8 秒的定时器吊着事件循环）。
          await new Promise<void>((resolve) => {
            const signal = options?.signal;
            if (!signal) {
              setTimeout(resolve, 8_000);
              return;
            }
            if (signal.aborted) {
              resolve();
              return;
            }
            const timer = setTimeout(resolve, 8_000);
            signal.addEventListener('abort', () => {
              clearTimeout(timer);
              resolve();
            }, { once: true });
          });
          yield { type: 'error', code: 'aborted', message: 'aborted' };
          return;
        }
        await delay(30);
        yield { type: 'message', text: '按追加指令做完了' };
        yield { type: 'done', exitCode: 0, text: '按追加指令做完了', sessionId: 'sess-real-1' };
      };
      return { [Symbol.asyncIterator]: () => run() };
    },
  });
  return { factory, calls };
}

let idSeq = 0;
const stops: Array<() => void> = [];
const tempDirs: string[] = [];

beforeEach(() => {
  idSeq = 0;
  resetBus();
  stops.length = 0;
  tempDirs.length = 0;
});

afterEach(() => {
  stops.forEach((stop) => stop());
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

describe('追加指令（真进程姿势）：受理 → 首轮中止 → 续轮跑完 → 审计落盘', () => {
  it('running 全程不变，终态 completed，审计已写进 steer.jsonl', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-steer-real-'));
    tempDirs.push(dataDir);

    const store = createStore();
    store.setState((state) => ({
      ...state,
      characters: [character],
      detectedAgents: [detectedClaude],
    }));
    const manager = createTaskManager({ store, createId: (prefix) => `${prefix}_${++idSeq}` });
    const audit = createNodeTaskSteerAudit({ dataDir });
    const { factory, calls } = makeTransport();
    const persisted: TaskPersistRecord[] = [];
    const service = createTaskService({
      getState: () => store.getState(),
      taskManager: manager,
      createTransport: factory,
      persistTask: (record) => persisted.push(record),
      onTaskSteer: (entry) => audit.append(entry),
    });
    stops.push(service.start());

    const task = manager.assignTask({ characterId: 'ch-1', prompt: '原始任务' });
    expect(task).not.toBeNull();
    const taskId = task!.id;

    // 首轮真的开起来了（拿到会话 id ⇒ 追加指令走 resume 续轮）。
    await waitFor(
      () => persisted.some((record) => record.id === taskId && record.sessionId === 'sess-real-1'),
      '首轮记下会话 id',
    );
    expect(store.getState().tasks!.find((item) => item.id === taskId)).toMatchObject({ status: 'running' });

    // 运行中追加指令 ⇒ 受理（mode = resume：有会话 id）。
    const outcome = await service.steerTask(taskId, '改成往东', 'xunji');
    expect(outcome).toMatchObject({ ok: true, mode: 'resume' });
    if (!outcome.ok) throw new Error(`追加指令未受理：${outcome.code}`);
    // 受理后任务仍是 running（追加指令不改相位）。
    expect(store.getState().tasks!.find((item) => item.id === taskId)).toMatchObject({ status: 'running' });

    // 首轮被中止 ⇒ 续轮在同一作用域起（带会话 id + 追加指令）。
    await waitFor(() => calls.length >= 2, '续轮起跑');
    expect(store.getState().tasks!.find((item) => item.id === taskId)).toMatchObject({ status: 'running' });
    expect(calls[1]!.options?.sessionId).toBe('sess-real-1');
    expect(calls[1]!.prompt).toContain('改成往东');

    // 续轮跑完 ⇒ 终态 completed。
    await waitFor(
      () => store.getState().tasks?.find((item) => item.id === taskId)?.status === 'completed',
      '任务收尾到 completed',
    );
    const finished = store.getState().tasks!.find((item) => item.id === taskId);
    expect(finished).toMatchObject({ status: 'completed', output: '按追加指令做完了' });

    // 审计已落盘（不是只在内存回调里）：磁盘上读回完整 entry。
    const file = path.join(dataDir, 'task-artifacts', taskId, TASK_STEER_AUDIT_FILE_NAME);
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.length > 0);
    expect(lines).toHaveLength(1);
    const entry = JSON.parse(lines[0]!) as {
      taskId: string;
      characterId: string;
      who: string;
      instruction: string;
      at: number;
      mode: string;
    };
    expect(entry).toMatchObject({
      taskId,
      characterId: 'ch-1',
      who: 'xunji',
      instruction: '改成往东',
      mode: 'resume',
    });
    expect(typeof entry.at).toBe('number');
    expect(entry.at).toBeGreaterThan(0);
  });
});
