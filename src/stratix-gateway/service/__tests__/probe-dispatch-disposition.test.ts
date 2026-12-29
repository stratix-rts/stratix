/**
 * 文件职责：失联探测 **timeout 判定后的自动处置节点**（probe-dispatch-disposition，
 *   @since task_1798378584096_10）单测 —— 验三件事：
 *
 *     ① 处置动作：timeout ⇒ failTask 被调（理由串首 `空闲超时：` = 引擎 idle_timeout
 *        分类码判据 + 「最后活动 / 判定时刻」两个时间戳证据）；检查点留痕**先于**落失败，
 *        且含判定证据、不冒充既有阻断检查点语义（lineage BLOCKING_CHECKPOINT_RULES 自验）；
 *     ② 边界与幂等：stalled / session_vanished ⇒ 零处置；任务不在 / 已终态 ⇒ skipped；
 *        同任务只处置一次；checkpoint 口缺席 ⇒ 仍落失败不炸；处置抛错不上抛（不挡巡检）；
 *        policy='reassign' ⇒ 留痕写明改派意图（动作仍是落 failed，改派由既有改道链承接）；
 *     ③ 集成：真执行环（假 transport 钉任务半路）+ 探测器 + deliver 包装挂处置节点
 *        （failTask 走 core 任务写面，与 boot 接线同款）⇒ sweep 判定 timeout ⇒
 *        任务自动落 failed，output 串首 `空闲超时：` ⇒ taskFailureCode 反推 =
 *        `idle_timeout`（既有改道链可承接的分类码）。
 *     ④ 长静默命令的**活性护栏**（@since task_1798465934725_7）：真机事故
 *        task_1798459232087_12 —— worker 正在跑全量 jest（365s+ 无输出）⇒ 事件流静默
 *        ⇒ 900s idle 宽限到点 ⇒ 网关这条路径把**活着的 worker** 落了 failed。
 *        护栏口径：执行体仍在 **且** 任务自带 idle 尺（执行层看门狗用同一把尺武装着
 *        ⇒ 让位是移交不是弃权）⇒ 不落 failed、活动锚刷到判定时刻（idle 从新锚起算）；
 *        执行体不在 / 判不了 / 没带尺 / 刷不了锚 ⇒ 照旧判死（护栏不放宽判死面、
 *        判死权不外流）。
 *
 * 禁止事项：
 *   1. mock 掉探测器 / 处置节点本体 —— 这里验的就是处置链路，mock 掉就什么都没验；
 *   2. 用真实墙钟钉阈值 —— 全部用注入时钟（集成里任务 startedAt 是 Date.now() 口径，
 *      时钟起点同源取真实 epoch）。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { taskFailureCode } from '@stratix-rts/task-engine';

import type { TransportEvent } from '../../../app/services/cli-transport/transport';
import type { TaskTransportFactory } from '../../../app/services/task-service';
import { resetBus } from '../../../core/bus';
import { createStore } from '../../../core/store';
import { createTaskManager } from '../../../core/task';

import { createLostContactProbe, type LostContactEvent } from '../probe-dispatch';
import { createLostContactTimeoutDispositionNode } from '../probe-dispatch-disposition';
import { createStratixService } from '../stratix-service';

// ============================================================================
// 夹具
// ============================================================================

/** 可控时钟：手动拨针（阈值边界全部钉在确定时刻上，不吃真实墙钟）。 */
function makeClock(startAt = 1_000_000): { now: () => number; advance: (ms: number) => void } {
  let current = startAt;
  return {
    now: (): number => current,
    advance: (ms: number): void => {
      current += ms;
    },
  };
}

const noopLogger = (): void => undefined;

/** timeout 失联事件夹具（字段口径与探测器产出一致）。 */
function timeoutEvent(overrides: Partial<LostContactEvent> = {}): LostContactEvent {
  return {
    task_id: 'task-1',
    type: 'timeout',
    last_activity_at: 1_000_000,
    detected_at: 1_061_000,
    detail: '非活动 61s 超过阈值 60s',
    ...overrides,
  };
}

/** 记账 failTask：只记每次调用（返回 null = 相位没走动的口径由真实链路验）。 */
function makeFailRecorder(): {
  readonly calls: Array<{ taskId: string; reason: string }>;
  readonly failTask: (taskId: string, reason: string) => null;
} {
  const calls: Array<{ taskId: string; reason: string }> = [];
  return {
    calls,
    failTask: (taskId: string, reason: string): null => {
      calls.push({ taskId, reason });
      return null;
    },
  };
}

/** 轮询等异步链路落地（执行环 fire-and-forget）。 */
async function waitFor(check: () => boolean, label: string, timeoutMs = 10_000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error(`等待条件超时：${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

// ============================================================================
// ① 处置动作：timeout ⇒ 落 failed（判据前缀 + 时间戳证据 + 留痕先行）
// ============================================================================

describe('处置节点：timeout ⇒ 落 failed', () => {
  it('timeout ⇒ failTask 被调：理由串首「空闲超时：」，含最后活动与判定时刻两个时间戳', () => {
    const fail = makeFailRecorder();
    const node = createLostContactTimeoutDispositionNode({
      getState: () => ({ tasks: [{ id: 'task-1', status: 'running', missionId: 'm-1' }] }),
      failTask: fail.failTask,
      checkpoint: () => undefined,
      logger: noopLogger,
    });

    const result = node.handle(timeoutEvent());

    expect(result.action).toBe('failed');
    expect(fail.calls).toHaveLength(1);
    expect(fail.calls[0]!.taskId).toBe('task-1');
    const reason = fail.calls[0]!.reason;
    // 分类码判据前缀：逐字串首（引擎按它反推 idle_timeout，改道链靠它承接）。
    expect(reason.startsWith('空闲超时：')).toBe(true);
    // 判定证据：两个时间戳都在（事后查得出是哪一拍、凭什么判死）。
    expect(reason).toContain('最后活动=1000000');
    expect(reason).toContain('判定时刻=1061000');
    expect(reason).toContain('task-1');
  });

  it('检查点留痕先于落失败，含判定证据，且不冒充既有阻断检查点语义', () => {
    const order: string[] = [];
    let note = '';
    const node = createLostContactTimeoutDispositionNode({
      getState: () => ({ tasks: [{ id: 'task-1', status: 'running', missionId: 'm-1' }] }),
      failTask: (taskId) => {
        order.push(`fail:${taskId}`);
        return null;
      },
      checkpoint: (missionId, checkpointNote) => {
        order.push(`checkpoint:${missionId}`);
        note = checkpointNote;
      },
      logger: noopLogger,
    });

    node.handle(timeoutEvent());

    // 先留痕（判死的证据）再落失败（判死的结果）。
    expect(order).toEqual(['checkpoint:m-1', 'fail:task-1']);
    expect(note).toContain('失联处置（timeout）');
    expect(note).toContain('最后活动=1000000');
    expect(note).toContain('判定时刻=1061000');
    expect(note).toContain('task-1');
    // lineage BLOCKING_CHECKPOINT_RULES 词表自验：不冒充既有阻断语义（逐条 startsWith 口径）。
    expect(note.startsWith('[需求门')).toBe(false);
    expect(note.startsWith('角色任务')).toBe(false);
    expect(note.startsWith('基础设施相位失败')).toBe(false);
    expect(note.startsWith('零改动交付')).toBe(false);
    expect(note.startsWith('转人工评审')).toBe(false);
    expect(note.startsWith('自动重派已达上限')).toBe(false);
  });

  it('policy=reassign ⇒ 留痕写明改派意图（动作仍是落 failed，不做第二套改派）', () => {
    const fail = makeFailRecorder();
    let note = '';
    const node = createLostContactTimeoutDispositionNode({
      getState: () => ({ tasks: [{ id: 'task-1', status: 'running', missionId: 'm-1' }] }),
      failTask: fail.failTask,
      checkpoint: (_missionId, checkpointNote) => {
        note = checkpointNote;
      },
      policy: 'reassign',
      logger: noopLogger,
    });

    const result = node.handle(timeoutEvent());

    expect(result.action).toBe('failed');
    expect(fail.calls).toHaveLength(1); // 动作仍是 failTask —— 改派由既有改道链承接。
    expect(fail.calls[0]!.reason.startsWith('空闲超时：')).toBe(true);
    expect(fail.calls[0]!.reason).toContain('改派');
    expect(note).toContain('改派');
  });
});

// ============================================================================
// ② 边界与幂等
// ============================================================================

describe('处置节点：边界与幂等', () => {
  it('stalled / session_vanished ⇒ 零处置（只认 timeout）', () => {
    const fail = makeFailRecorder();
    let checkpointed = 0;
    const node = createLostContactTimeoutDispositionNode({
      getState: () => ({ tasks: [{ id: 'task-1', status: 'running', missionId: 'm-1' }] }),
      failTask: fail.failTask,
      checkpoint: () => {
        checkpointed += 1;
      },
      logger: noopLogger,
    });

    const stalled = node.handle(timeoutEvent({ type: 'stalled' }));
    const vanished = node.handle(timeoutEvent({ type: 'session_vanished', session_id: 's-1', session_status: 'interrupted' }));

    expect(stalled.action).toBe('skipped');
    expect(vanished.action).toBe('skipped');
    expect(fail.calls).toHaveLength(0);
    expect(checkpointed).toBe(0);
  });

  it('任务不在世界态 / 已是终态 ⇒ skipped（不猜不重写）', () => {
    const fail = makeFailRecorder();
    let tasks: Array<{ id: string; status: string; missionId?: string | null }> = [];
    const node = createLostContactTimeoutDispositionNode({
      getState: () => ({ tasks }),
      failTask: fail.failTask,
      logger: noopLogger,
    });

    tasks = [];
    expect(node.handle(timeoutEvent()).action).toBe('skipped');

    tasks = [{ id: 'task-1', status: 'failed' }];
    const terminal = node.handle(timeoutEvent());
    expect(terminal.action).toBe('skipped');
    expect(terminal.reason).toContain('终态');

    tasks = [{ id: 'task-1', status: 'completed' }];
    expect(node.handle(timeoutEvent()).action).toBe('skipped');

    expect(fail.calls).toHaveLength(0);
  });

  it('同一任务只处置一次（幂等防重）；不同任务互不影响', () => {
    const fail = makeFailRecorder();
    const node = createLostContactTimeoutDispositionNode({
      getState: () => ({
        tasks: [
          { id: 'task-1', status: 'running' },
          { id: 'task-2', status: 'running' },
        ],
      }),
      failTask: fail.failTask,
      logger: noopLogger,
    });

    expect(node.handle(timeoutEvent()).action).toBe('failed');
    expect(node.handle(timeoutEvent()).action).toBe('skipped'); // 重复事件不重复处置。
    expect(node.handle(timeoutEvent({ task_id: 'task-2' })).action).toBe('failed');
    expect(fail.calls.map((call) => call.taskId)).toEqual(['task-1', 'task-2']);
  });

  it('checkpoint 口缺席 ⇒ 仍落 failed 不炸（留痕缺失不挡处置）', () => {
    const fail = makeFailRecorder();
    const node = createLostContactTimeoutDispositionNode({
      getState: () => ({ tasks: [{ id: 'task-1', status: 'running', missionId: 'm-1' }] }),
      failTask: fail.failTask,
      logger: noopLogger,
    });

    const result = node.handle(timeoutEvent());

    expect(result.action).toBe('failed');
    expect(fail.calls).toHaveLength(1);
  });

  it('处置抛错不上抛（deliver 直投路径不挡巡检）', () => {
    const node = createLostContactTimeoutDispositionNode({
      getState: () => ({ tasks: [{ id: 'task-1', status: 'running' }] }),
      failTask: () => {
        throw new Error('写面炸了');
      },
      logger: noopLogger,
    });

    expect(() => node.handle(timeoutEvent())).not.toThrow();
    expect(node.handle(timeoutEvent()).action).toBe('skipped');
  });
});

// ============================================================================
// ③ 长静默命令的活性护栏（@since task_1798465934725_7）
// ============================================================================

/**
 * 长静默命令的失联误杀修复（真机事故 task_1798459232087_12）：
 * worker 正在跑全量 jest（365s+ 无输出）⇒ 事件流静默 ⇒ 900s idle 宽限到点
 * ⇒ 网关这条判死路径落 failed ⇒ **活的 worker 被冤杀**（传输层看门狗此时正按忙树证据顺延）。
 *
 * 本块钉两形（判死是最后一道闸，护栏拦在这里）：
 *   ① 长静默命令结束前的判死事件 ⇒ **不落 failed** + 活动锚刷到判定时刻（idle 从新锚起算）；
 *   ② 锚刷新语义回归防护 —— 执行体不在 / 判不了 / 任务没带 idle 尺 / 刷不了锚
 *      ⇒ **照旧判死**（护栏不放宽判死面、也不让判死权外流）+ 锚不刷新。
 */

/** 记账活动锚刷新口（钉「刷到哪一刻」）。 */
function makeAnchorRecorder(): {
  readonly calls: Array<{ taskId: string; at?: number }>;
  readonly refresh: (taskId: string, at?: number) => void;
} {
  const calls: Array<{ taskId: string; at?: number }> = [];
  return {
    calls,
    refresh: (taskId: string, at?: number): void => {
      calls.push({ taskId, at });
    },
  };
}

/** 长静默命令夹具：静默 901s（≥ 900s 宽限），判定时刻 = 锚 + 901s。 */
function longSilenceEvent(overrides: Partial<LostContactEvent> = {}): LostContactEvent {
  return timeoutEvent({
    last_activity_at: 1_000_000,
    detected_at: 1_901_000,
    detail: '距最后活动已 901000ms（阈值 900000ms）',
    ...overrides,
  });
}

/**
 * 带尺的任务行（任务自带 idleTimeoutMs ⇒ 传输层看门狗用**同一把尺**武装着
 * ⇒ 让位是「移交」而不是「弃权」；见 `hasExecutionIdleRuler`）。
 */
function rulerTaskRow(): {
  readonly id: string;
  readonly status: string;
  readonly missionId: string;
  readonly idleTimeoutMs: number;
} {
  return { id: 'task-1', status: 'running', missionId: 'm-1', idleTimeoutMs: 900_000 };
}

describe('处置节点：长静默命令的活性护栏（@since task_1798465934725_7）', () => {
  it('① 长静默命令（901s 静默）判死事件到闸时执行体仍在 ⇒ 不落 failed + 活动锚刷到判定时刻 + 留痕写明顺延', () => {
    const fail = makeFailRecorder();
    const anchor = makeAnchorRecorder();
    let note = '';
    const node = createLostContactTimeoutDispositionNode({
      getState: () => ({ tasks: [rulerTaskRow()] }),
      failTask: fail.failTask,
      checkpoint: (_missionId, checkpointNote) => {
        note = checkpointNote;
      },
      readExecutionLiveness: () => 'alive',
      refreshActivityAnchor: anchor.refresh,
      logger: noopLogger,
    });

    const result = node.handle(longSilenceEvent());

    // 冤杀被拦下：任务不落 failed（真机事故形态：活的 worker 被网关先落终态）。
    expect(result.action).toBe('skipped');
    expect(result.reason).toContain('顺延');
    expect(fail.calls).toHaveLength(0);

    // 活动锚刷到**判定时刻**（不是陈旧的锚、也不是别的时刻）⇒ idle 从新锚起算。
    expect(anchor.calls).toHaveLength(1);
    expect(anchor.calls[0]!.taskId).toBe('task-1');
    expect(anchor.calls[0]!.at).toBe(1_901_000);

    // 留痕写明「执行体仍在 ⇒ 顺延」（事后查得出「凭什么没判死」）。
    expect(note).toContain('执行体仍在');
    expect(note).toContain('顺延');
    expect(note).toContain('活动锚');
    expect(note).toContain('判定时刻=1901000');
  });

  it('② 锚刷新语义回归防护：执行体不在（absent）⇒ 照旧判死 + 锚不刷新（护栏不放宽判死面）', () => {
    const fail = makeFailRecorder();
    const anchor = makeAnchorRecorder();
    const node = createLostContactTimeoutDispositionNode({
      getState: () => ({ tasks: [rulerTaskRow()] }),
      failTask: fail.failTask,
      checkpoint: () => undefined,
      readExecutionLiveness: () => 'absent',
      refreshActivityAnchor: anchor.refresh,
      logger: noopLogger,
    });

    const result = node.handle(longSilenceEvent());

    expect(result.action).toBe('failed');
    expect(fail.calls).toHaveLength(1);
    expect(fail.calls[0]!.reason.startsWith('空闲超时：')).toBe(true);
    // 锚不被无证据地推后（真失联 ⇒ 锚就是判定依据，不刷新）。
    expect(anchor.calls).toHaveLength(0);
  });

  it('② 活性判不了（unknown / 读口抛错）⇒ 照旧判死（判不了不等于活），且不炸', () => {
    const fail = makeFailRecorder();
    const anchor = makeAnchorRecorder();
    const node = createLostContactTimeoutDispositionNode({
      getState: () => ({ tasks: [rulerTaskRow()] }),
      failTask: fail.failTask,
      checkpoint: () => undefined,
      readExecutionLiveness: () => {
        throw new Error('活性读口炸了');
      },
      refreshActivityAnchor: anchor.refresh,
      logger: noopLogger,
    });

    const result = node.handle(longSilenceEvent());

    expect(result.action).toBe('failed');
    expect(fail.calls).toHaveLength(1);
    expect(anchor.calls).toHaveLength(0);
  });

  it('② 任务没带 idle 尺（没人替我们收尸）⇒ 照旧判死 + 锚不刷新（判死权不外流）', () => {
    const fail = makeFailRecorder();
    const anchor = makeAnchorRecorder();
    const node = createLostContactTimeoutDispositionNode({
      // 任务行**不带** idleTimeoutMs ⇒ 传输层看门狗可能压根没武装 ⇒ 网关自己判死。
      getState: () => ({ tasks: [{ id: 'task-1', status: 'running', missionId: 'm-1' }] }),
      failTask: fail.failTask,
      checkpoint: () => undefined,
      readExecutionLiveness: () => 'alive',
      refreshActivityAnchor: anchor.refresh,
      logger: noopLogger,
    });

    const result = node.handle(longSilenceEvent());

    expect(result.action).toBe('failed');
    expect(fail.calls).toHaveLength(1);
    expect(anchor.calls).toHaveLength(0);
  });

  it('② 刷不了锚（未注入刷新口）⇒ 照旧判死（让位必须有新的 idle 起点，否则永不改死）', () => {
    const fail = makeFailRecorder();
    const node = createLostContactTimeoutDispositionNode({
      getState: () => ({ tasks: [rulerTaskRow()] }),
      failTask: fail.failTask,
      checkpoint: () => undefined,
      readExecutionLiveness: () => 'alive',
      logger: noopLogger,
    });

    const result = node.handle(longSilenceEvent());

    expect(result.action).toBe('failed');
    expect(fail.calls).toHaveLength(1);
  });

  it('② 顺延不占幂等防重表：顺延之后真失联（执行体没了）仍能被处置（不会永不再判死）', () => {
    const fail = makeFailRecorder();
    let liveness: 'alive' | 'absent' = 'alive';
    const node = createLostContactTimeoutDispositionNode({
      getState: () => ({ tasks: [rulerTaskRow()] }),
      failTask: fail.failTask,
      checkpoint: () => undefined,
      readExecutionLiveness: () => liveness,
      refreshActivityAnchor: () => undefined,
      logger: noopLogger,
    });

    expect(node.handle(longSilenceEvent()).action).toBe('skipped');
    liveness = 'absent';
    const later = node.handle(longSilenceEvent({ detected_at: 2_801_000 }));
    expect(later.action).toBe('failed');
    expect(fail.calls).toHaveLength(1);
  });

  it('② 护栏缺席（未注入活性读口）⇒ 行为逐字回到护栏之前（照旧判死）', () => {
    const fail = makeFailRecorder();
    const node = createLostContactTimeoutDispositionNode({
      getState: () => ({ tasks: [rulerTaskRow()] }),
      failTask: fail.failTask,
      checkpoint: () => undefined,
      logger: noopLogger,
    });

    expect(node.handle(longSilenceEvent()).action).toBe('failed');
    expect(fail.calls).toHaveLength(1);
  });
});

// ============================================================================
// ④ 集成：真执行环 + 探测器直投挂处置节点 ⇒ 任务自动落 failed
// ============================================================================
describe('失联处置集成（真执行环 + deliver 包装挂处置节点）', () => {
  afterEach(() => {
    resetBus();
  });

  it('timeout 判定 ⇒ 任务自动落 failed：output 串首「空闲超时：」⇒ 分类码 idle_timeout', async () => {
    const store = createStore();
    // 落盘面隔离（@since task_1798560149141_1）：执行环的熔断持久化等缺省真盘口
    //   （dataDir 缺省 = 机器真实数据目录）钉进本用例临时目录。
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-disposition-exec-'));
    const clock = makeClock(Date.now());
    const clockStart = clock.now();

    // ---- 假 transport：spawn 后吐一条 message 然后挂住（不 done）——任务钉在 running。----
    let releaseTask: () => void = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseTask = resolve;
    });
    const factory: TaskTransportFactory = (): {
      spawn: (prompt: string) => AsyncIterable<TransportEvent>;
    } => ({
      spawn: (prompt: string): AsyncIterable<TransportEvent> => {
        const run = (async function* (): AsyncGenerator<TransportEvent> {
          yield { type: 'message', text: `echo:${prompt}` };
          await gate;
          yield { type: 'done', exitCode: 0, text: `echo:${prompt}`, sessionId: null };
        })();
        return { [Symbol.asyncIterator]: () => run };
      },
    });

    const service = createStratixService({
      store,
      // 落盘面隔离（@since task_1798560149141_1）：执行环缺省真盘口钉进本用例临时目录。
      taskExecution: { createTransport: factory, dataDir: dir },
    });
    const created = service.character.createCharacter({
      name: '伽马',
      agentKind: 'claude-code',
      skinId: 'skin-default',
      persona: '失联后被自动处置的。',
    });
    if (!created.ok) throw new Error(`建档失败：${created.code}`);
    store.setDetectedAgents([
      { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: null, path: null },
    ]);
    const task = service.task.assignTask({ characterId: created.character.id, prompt: '失联后自动处置' });
    if (!task) throw new Error('派发失败');

    await waitFor(
      () => (store.getState().tasks ?? []).find((item) => item.id === task.id)?.status === 'running',
      '任务跑起来'
    );

    // ---- 探测器 + deliver 包装挂处置节点（与 boot 接线同款：failTask 走 core 任务写面）----
    const taskWriter = createTaskManager({ store });
    const sinkEvents: LostContactEvent[] = [];
    const disposition = createLostContactTimeoutDispositionNode({
      getState: () => store.getState(),
      failTask: (taskId, reason) => taskWriter.failTask(taskId, reason),
      logger: noopLogger,
    });
    const probe = createLostContactProbe({
      getState: () => store.getState(),
      deliver: (event: LostContactEvent): void => {
        sinkEvents.push(event);
        if (event.type === 'timeout') disposition.handle(event);
      },
      now: clock.now,
      sweepIntervalMs: 0,
      inactivityTimeoutMs: 60_000,
      deliverMaxAttempts: 1,
    });

    await probe.sweep(); // 基线拍（登记任务现场：startedAt）。
    clock.advance(61_000);
    await probe.sweep(); // timeout 判定 ⇒ 直投 ⇒ 处置节点自动落 failed。

    // 直投语义没变：事件照常进 sink（处置挂在通知面之后，互不替代）。
    expect(sinkEvents).toHaveLength(1);
    expect(sinkEvents[0]!.type).toBe('timeout');
    expect(sinkEvents[0]!.detected_at).toBe(clockStart + 61_000);

    // 处置生效：任务不再无限 running，落 failed 且理由串首带分类码判据前缀。
    const row = (store.getState().tasks ?? []).find((item) => item.id === task.id);
    expect(row?.status).toBe('failed');
    if (!row) throw new Error('任务行不存在');
    expect(row.output.startsWith('空闲超时：')).toBe(true);
    expect(row.output).toContain(`判定时刻=${clockStart + 61_000}`);
    // 分类码反推：既有改道链（idle_timeout ⇒ 改派裁决）可承接这份失败。
    expect(taskFailureCode({ status: 'failed', output: row.output })).toBe('idle_timeout');

    // 收尾放行：执行环自行收尾，不留挂起的假子进程。
    releaseTask();
    await new Promise((resolve) => setTimeout(resolve, 50));
    void service;
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
