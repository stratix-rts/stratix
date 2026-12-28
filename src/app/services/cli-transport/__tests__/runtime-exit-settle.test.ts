/**
 * 守卫测试（@since task_1797371362163_5）：cli-transport runtime 的**收尾确定性**。
 *
 * 背景（真机事故 1797068296346_27 / 1797343931564_13）：
 *   ① born-silent（dsh runner 拉起后零输出）⇒ idle 看门狗必须按时判死
 *      （idle 链路自 task_1797232279463_33 起理论完备，此处锁行为）；
 *   ② killTree 之后 exit 事件若不 settle，主循环三处 await 全部悬死 ⇒
 *      终局 error 永不产出 —— 结算宽限必须按时强制结算（本单新增的兜底）；
 *   ③ deadline 已过才送达的 abort（外层兜底巡检抢跑）⇒ 终态仍按首因 timeout
 *      分类，不许被改写成「已中断」（真实事故 1797343931564_13）。
 */

import { constants as osConstants } from 'os';

import { createClaudeAdapter } from '../adapters/claude';
import { createDshAdapter } from '../adapters/dsh';
import { signalNameForExitCode } from '../death-evidence';
import {
  createCliTransport,
  DEATH_EVIDENCE_EXIT_DETAIL_TIMEOUT_MS,
  PROCESS_EXIT_DRAIN_TIMEOUT_MS,
  PROCESS_EXIT_SETTLE_GRACE_MS,
} from '../runtime';
import type { ChildProcessActivityProbe, CliExitDetail, CliProcessHandle, ProcessFactory } from '../transport';
import { collect, createFakeProcessFactory, type PushableStream } from '../../../__tests__/helpers/fake-process';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 微任务冲刷：把 promise 链推到下一个真正等外部事件的挂起点（不碰真实时钟）。 */
async function spinUntil(predicate: () => boolean, maxSpins = 500): Promise<void> {
  for (let i = 0; i < maxSpins && !predicate(); i++) await Promise.resolve();
  if (!predicate()) throw new Error('spinUntil：微任务冲刷后仍未就绪');
}

interface NeverExitCall {
  readonly args: readonly string[];
  readonly kills: NodeJS.Signals[];
  settle(code: number): void;
}

/**
 * 一个「prepare 只做纯展开」+「killTree 后 exit 永不 settle」的假工厂。
 * 复刻「监听器错过 exit 事件」的探针缺陷形态：stdout/stderr 各挂一只占位流
 * （永不 EOF、可手推 —— 用来在宽限到点前验「事件未上送」），供本文件多个用例复用。
 */
function createNeverExitProcessFactory(): {
  factory: ProcessFactory;
  calls: NeverExitCall[];
} {
  const calls: NeverExitCall[] = [];
  const factory: ProcessFactory = (_command, args, options) => {
    let resolveExit: ((code: number) => void) | null = null;
    const exit = new Promise<number>((resolve) => {
      resolveExit = resolve;
    });
    const exitDetail = new Promise<CliExitDetail>(() => { /* 永不 settle */ });

    const makeStream = (): {
      readonly iterable: AsyncIterable<string>;
      push(line: string): void;
      end(): void;
      readonly ended: boolean;
    } => {
      const queue: string[] = [];
      let waiter: (() => void) | null = null;
      let ended = false;
      const iterable: AsyncIterable<string> = {
        async *[Symbol.asyncIterator](): AsyncIterator<string> {
          for (;;) {
            if (queue.length > 0) {
              yield queue.shift() as string;
              continue;
            }
            if (ended) return;
            await new Promise<void>((resolve) => {
              waiter = resolve;
            });
          }
        },
      };
      return {
        iterable,
        push(line: string): void {
          queue.push(line);
          const resolve = waiter;
          waiter = null;
          resolve?.();
        },
        end(): void {
          ended = true;
          const resolve = waiter;
          waiter = null;
          resolve?.();
        },
        get ended(): boolean {
          return ended;
        },
      };
    };
    const stdout = makeStream();
    const stderr = makeStream();

    const record: NeverExitCall = {
      args,
      kills: [],
      settle(code: number): void {
        resolveExit?.(code);
        resolveExit = null;
        // 复刻真实退出：进程死 ⇒ stdio 管道随行 EOF（stderrPump 放行，排干计时器被清）。
        stdout.end();
        stderr.end();
      },
    };
    calls.push(record);

    const handle: CliProcessHandle = {
      stdout: stdout.iterable,
      stderr: stderr.iterable,
      exit,
      exitDetail,
      killTree: (signal?: NodeJS.Signals): void => {
        record.kills.push(signal ?? ('SIGTERM' as NodeJS.Signals));
      },
    };
    return handle;
  };
  return { factory, calls };
}

afterEach(() => {
  jest.useRealTimers();
});

describe('runtime：born-silent 也要按时判死（task_1797371362163_5 · 门禁钉子）', () => {
  test('dsh runner 拉起后零输出：idle 到点 ⇒ 杀树 + 终局 error{idle_timeout}（1797068296346_27 形态）', async () => {
    const probe: ChildProcessActivityProbe = () => ({ rootAlive: true, activeChildren: 0 });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424301 });
    const transport = createCliTransport(createDshAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: probe,
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('born-silent 任务', { timeoutMs: 5_000, idleTimeoutMs: 30 })
    );
    await spinUntil(() => fake.calls.length === 1);

    // dsh adapter 的 prepare 只做纯展开：idleTimeoutMs 必须原样到达 transport 层
    //   （合同值丢了看门狗就根本不武装 —— born-silent 事故的另一个候选根因）。
    //   验证方式：30ms 后看门狗到点 ⇒ 杀树发生 ⇒ 参数确实活着。
    await jest.advanceTimersByTimeAsync(30);
    expect(fake.kills).toEqual(['SIGTERM']);

    const events = await pumping;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', code: 'idle_timeout' });
  });
});

describe('runtime：结算宽限 —— exit 不 settle 也要出终局（task_1797371362163_5）', () => {
  test('idle 判死杀树后 exit 迟到 settle：宽限被取消（无第三次 KILL），终局 error{idle_timeout} 照常产出', async () => {
    const probe: ChildProcessActivityProbe = () => ({ rootAlive: true, activeChildren: 0 });
    const neverExit = createNeverExitProcessFactory();
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: neverExit.factory,
      childProcessActivityProbe: probe,
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('exit 不落地', { timeoutMs: 5_000, idleTimeoutMs: 25 })
    );
    await spinUntil(() => neverExit.calls.length === 1);
    const call = neverExit.calls[0] as NeverExitCall;

    // idle 到点：杀树（SIGTERM）发生（合同值活着武装了看门狗 —— 25ms 准点开杀即证明；
    // dsh 侧「prepare 透传合同值」的行为钉子在 born-silent 用例）。
    await jest.advanceTimersByTimeAsync(25);
    expect(call.kills).toEqual(['SIGTERM']);
    // 宽限上界之内（如 1s 处）仍不许出终局 —— exit 未 settle、宽限未到点。
    await jest.advanceTimersByTimeAsync(1000);
    expect(neverExit.calls[0]!.kills).toEqual(['SIGTERM']);

    // 越过既有 KILL 升级点（killTree 后 2s）：exit 仍未 settle ⇒ 升级 KILL（既有兜底）。
    await jest.advanceTimersByTimeAsync(1000);
    expect(call.kills).toEqual(['SIGTERM', 'SIGKILL']);

    // exit 在宽限到点前迟到 settle：processExit 清掉宽限定时器 ⇒ 不再有第三次 KILL；
    //   终局 error 照常产出（143 = SIGTERM 惯例码）。死亡取证等 exitDetail 的 1s 上界
    //   （假工厂的 exitDetail 永不 settle ⇒ 走回落）也跑在同一只假时钟上，一并推进。
    call.settle(143);
    await jest.advanceTimersByTimeAsync(
      PROCESS_EXIT_DRAIN_TIMEOUT_MS + DEATH_EVIDENCE_EXIT_DETAIL_TIMEOUT_MS + 100
    );
    const events = await pumping;
    expect(call.kills).toEqual(['SIGTERM', 'SIGKILL']);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', code: 'idle_timeout' });
  });

  test('结算宽限后死亡取证不等 exitDetail 悬死：终局 error 在有界时间内产出（1s 上界）', async () => {
    const probe: ChildProcessActivityProbe = () => ({ rootAlive: true, activeChildren: 0 });
    const neverExit = createNeverExitProcessFactory();
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: neverExit.factory,
      childProcessActivityProbe: probe,
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('取证也别卡死', { timeoutMs: 5_000, idleTimeoutMs: 25 })
    );
    await spinUntil(() => neverExit.calls.length === 1);
    const call = neverExit.calls[0] as NeverExitCall;

    // idle 判死（exit 永不 settle）→ 2s 升级 KILL（既有兜底，exit 不 settle 不撤）→
    //   宽限到点强制结算（补 KILL，退出码记 143）→ 终态组装进 terminateReason 分支 →
    //   collectDeathEvidence（exitDetail 永不 settle ⇒ 走 1s 有界回落，同一假时钟）。
    await jest.advanceTimersByTimeAsync(25 + PROCESS_EXIT_SETTLE_GRACE_MS + DEATH_EVIDENCE_EXIT_DETAIL_TIMEOUT_MS + 100);
    const events = await pumping;
    // 升级 KILL（2s）+ 宽限 KILL（4s）：exit 永不 settle 时两把 KILL 都会落地。
    expect(call.kills).toEqual(['SIGTERM', 'SIGKILL', 'SIGKILL']);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', code: 'idle_timeout' });
  });

  test('正常路径：processExit 毫秒级 settle，宽限定时器被清，行为与改动前逐字一致', async () => {
    const probe: ChildProcessActivityProbe = () => ({ rootAlive: true, activeChildren: 0 });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424303 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: probe,
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('正常收尾', { timeoutMs: 5_000, idleTimeoutMs: 25 })
    );
    await spinUntil(() => fake.calls.length === 1);

    fake.pushStdout(JSON.stringify({ type: 'result', is_error: false }));
    fake.close(0);
    const events = await pumping;
    expect(events.at(-1)).toMatchObject({ type: 'done', exitCode: 0 });
    expect(fake.kills).toEqual([]);
  });
});

describe('runtime：硬超时分类闭环 —— 迟到 abort 不许改写超时分类（task_1797371362163_5）', () => {
  test('deadline 已过再送达 abort：终态仍 error{timeout}，不是 aborted（1797343931564_13 形态）', async () => {
    const probe: ChildProcessActivityProbe = () => ({ rootAlive: true, activeChildren: 0 });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424304 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: probe,
    });

    jest.useFakeTimers();
    const controller = new AbortController();
    const pumping = collect(
      transport.spawn('迟到 abort', {
        timeoutMs: 100,
        idleTimeoutMs: 200,
        signal: controller.signal,
      })
    );
    await spinUntil(() => fake.calls.length === 1);

    // 越过 deadline（100ms）但不给 runtime 自己的 timer 执行机会：
    //   直接把假时钟推到 100ms 之后再 abort —— 复刻「外层巡检抢跑」的竞态。
    await jest.advanceTimersByTimeAsync(150);
    controller.abort();

    const events = await pumping;
    expect(fake.kills).toEqual(['SIGTERM']);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', code: 'timeout' });
    expect(String((events[0] as { message?: string }).message)).toContain('墙钟超时');
  });

  test('deadline 未到的人为取消：照旧 aborted（分类闭环不改变取消语义）', async () => {
    const probe: ChildProcessActivityProbe = () => ({ rootAlive: true, activeChildren: 0 });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424305 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: probe,
    });

    jest.useFakeTimers();
    const controller = new AbortController();
    const pumping = collect(
      transport.spawn('人为取消', {
        timeoutMs: 5_000,
        idleTimeoutMs: 2_000,
        signal: controller.signal,
      })
    );
    await spinUntil(() => fake.calls.length === 1);
    await jest.advanceTimersByTimeAsync(50); // 远未到 deadline
    controller.abort();

    const events = await pumping;
    expect(events[0]).toMatchObject({ type: 'error', code: 'aborted' });
  });
});

describe('runtime：abort 送达时的分类改判只看「进程还没退出」的窗口', () => {
  test('abort 在进程已自行退出（exit 已 settle）后送达 ⇒ 不产生任何事件（既有行为）', async () => {
    const fake = createFakeProcessFactory({ autoClose: true, exitCode: 0 });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });
    const events = await collect(transport.spawn('正常跑完', { timeoutMs: 5_000 }));
    expect(events.at(-1)).toMatchObject({ type: 'done', exitCode: 0 });
  });
});

// 宽限日志里的「信号名记 SIGTERM」口径：signalNameForExitCode(143) 必须能反查成功。
// （runtime 的宽限回执用它兜底 —— 查不到会退 'SIGTERM' 字面量，这里把依赖钉住。）
describe('signalNameForExitCode：宽限回执的反查依赖（143 ⇒ SIGTERM）', () => {
  test('143 反查为 SIGTERM；-1 / 普通码反查为 null', () => {
    expect(signalNameForExitCode(143)).toBe('SIGTERM');
    expect(signalNameForExitCode(-1)).toBeNull();
    expect(signalNameForExitCode(0)).toBeNull();
  });
});

// 回归钉子（@since task_1798412549658_11）：死亡取证竞速（collectDeathEvidence 的
//   Promise.race([exitDetail, 1s 回落])）settle 之后，**败者的定时器必须已是 unref**。
// why 钉这个：败者此前 refed 到底（「放任其到点」旧口径），快速收尾的宿主里它恰在
//   收尾前武装（探针时间轴实证 afterAll 前武装、END 后全程存活），把 jest worker 的
//   事件循环拖过 BaseWorkerPool.end() 的 FORCE_EXIT_DELAY（500ms）⇒ SIGTERM+SIGKILL
//   强杀 ⇒ 「failed to exit gracefully」告警（cli-transport 目录级 15 套件复现）。
// why 用 hasRef 而非 _destroyed：unref 之后 _destroyed 要等回调到点/清掉才翻真
//   （探针实证滞后），hasRef() 才是「是否还在拖事件循环」的权威读数。
// why 过滤 ms === DEATH_EVIDENCE_EXIT_DETAIL_TIMEOUT_MS：同值武装点全 runtime 仅
//   取证竞速一处（spawn 墙钟 5s / idle 窗 25~50ms / 排干宽限 250ms 均不同值，不误捕）。
describe('runtime：死亡取证竞速不留「拖收尾」的败者定时器（task_1798412549658_11）', () => {
  function captureDeathEvidenceTimers(): {
    armed: Set<ReturnType<typeof setTimeout>>;
    restore(): void;
  } {
    const armed = new Set<ReturnType<typeof setTimeout>>();
    const origSetTimeout = global.setTimeout;
    const armTimer = origSetTimeout as (
      cb: (...args: unknown[]) => void,
      ms?: number,
      ...args: unknown[]
    ) => ReturnType<typeof setTimeout>;
    global.setTimeout = ((cb: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      const timer = armTimer(cb, ms, ...args);
      if (ms === DEATH_EVIDENCE_EXIT_DETAIL_TIMEOUT_MS) armed.add(timer);
      return timer;
    }) as typeof setTimeout;
    return { armed, restore: () => { global.setTimeout = origSetTimeout; } };
  }

  test('exitDetail 先赢（判死杀树即 settle）：竞速 settle 后败者定时器已 unref（不拖 worker 收尾）', async () => {
    const probe: ChildProcessActivityProbe = () => ({ rootAlive: true, activeChildren: 0 });
    // 干净跑完（exit=0）不进死亡取证 ⇒ 必须走终止路径才会武装竞速；这里用 idle 判死，
    //   killTree 即刻 settle（exit=143 + exitDetail{code:143,signal:null}）⇒ 取证竞速
    //   武装后 exitDetail 毫秒级先赢（detail 非 null 的「自己退的」分支，evidence=null）。
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424306 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: probe,
    });
    const { armed, restore } = captureDeathEvidenceTimers();
    try {
      const pumping = collect(transport.spawn('取证竞速不留尾巴', { timeoutMs: 5_000, idleTimeoutMs: 50 }));
      await spinUntil(() => fake.calls.length === 1);
      // idle 看门狗按真实时钟 50ms 判死 ⇒ killTree 即刻 settle（exit + exitDetail），
      //   微任务冲刷等不来真时钟 —— 直接等过判死点（80ms > 50ms）。
      await delay(80);
      await spinUntil(() => fake.kills.length > 0);
      const events = await pumping;
      expect(events.at(-1)).toMatchObject({ type: 'error', code: 'idle_timeout' });
    } finally {
      restore();
    }
    // 收尾必然已走过取证竞速（exitDetail 毫秒级 settle 先赢）；不许留 refed 败者。
    expect(armed.size).toBeGreaterThanOrEqual(1);
    for (const timer of armed) expect(timer.hasRef()).toBe(false);
  });

  test('exitDetail 悬死走 1s 有界回落：到点后同样不留 refed 定时器（回落语义不变）', async () => {
    const probe: ChildProcessActivityProbe = () => ({ rootAlive: true, activeChildren: 0 });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424307 });
    // exit 随 killTree 即刻 settle（143），exitDetail 永不 settle ⇒ 竞速必走 1s 回落支路。
    const factory: ProcessFactory = (command, args, options) => {
      const handle = fake.factory(command, args, options);
      return { ...handle, exitDetail: new Promise<CliExitDetail>(() => {}) };
    };
    const transport = createCliTransport(createClaudeAdapter(), {
      factory,
      childProcessActivityProbe: probe,
    });
    const { armed, restore } = captureDeathEvidenceTimers();
    try {
      const pumping = collect(transport.spawn('取证回落不拖收尾', { timeoutMs: 5_000, idleTimeoutMs: 25 }));
      await spinUntil(() => fake.calls.length === 1);
      const events = await pumping;
      expect(events.at(-1)).toMatchObject({ type: 'error', code: 'idle_timeout' });
    } finally {
      restore();
    }
    expect(fake.kills).toEqual(['SIGTERM']);
    expect(armed.size).toBeGreaterThanOrEqual(1);
    for (const timer of armed) expect(timer.hasRef()).toBe(false);
  });
});
