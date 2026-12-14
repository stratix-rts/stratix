/**
 * 测试辅助：假的 ProcessFactory —— 让传输层单测**不真调外部二进制**。
 * 做法与 agent-detector 的假 execFn 同源（注入桩），但这里更进一步：
 *   运行时能**逐行推** stdout / stderr，并且能观察 killTree 被调用了几次、用的什么信号。
 * 禁止事项：
 *   1. 在这里塞业务逻辑 —— 这是纯桩；
 *   2. 用它替代真机验证 —— 真机往返另有专门的测试（claude 真跑）。
 */

import { constants as osConstants } from 'os';

import type { CliProcessHandle, ProcessFactory } from '../../services/cli-transport/transport';

/** 可推可结束的异步行流。 */
export interface PushableStream {
  readonly stream: AsyncIterable<string>;
  push(line: string): void;
  end(): void;
  readonly ended: boolean;
}

function createPushableStream(): PushableStream {
  const queue: string[] = [];
  let ended = false;
  let waiter: (() => void) | null = null;

  const wake = (): void => {
    const resolve = waiter;
    waiter = null;
    resolve?.();
  };

  const stream: AsyncIterable<string> = {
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
    stream,
    push(line: string): void {
      queue.push(line);
      wake();
    },
    end(): void {
      ended = true;
      wake();
    },
    get ended(): boolean {
      return ended;
    },
  };
}

export interface FakeProcessCall {
  readonly command: string;
  readonly args: readonly string[];
}

export interface FakeProcessFactoryOptions {
  /** 自动喂的 stdout 行。 */
  readonly stdout?: readonly string[];
  /** 自动喂的 stderr 行。 */
  readonly stderr?: readonly string[];
  /** 自动退出码（缺省 0）。 */
  readonly exitCode?: number;
  /**
   * 是否喂完就自动收尾。
   * 缺省 true；传 false 时由测试自己控制（取消场景：进程一直不结束）。
   */
  readonly autoClose?: boolean;
  /**
   * 桩句柄的**死亡信号**（@since task_1797237493981_51）。
   * 传了 ⇒ 句柄带 `exitDetail`（{ code: null, signal }），退出码按 POSIX 惯例落成
   *   `128 + signum`（143 = SIGTERM）—— 复刻真机「被信号杀死」的形状。
   * 缺省 = 普通退出（exitDetail 的 signal 为 null）。
   */
  readonly exitSignal?: NodeJS.Signals;
  /**
   * 桩句柄上报的主进程 pid（@since task_1797063003098_3）。
   * 缺省不带（undefined）—— 与「拉起即失败」的形状一致；空闲看门狗的
   * 「子进程活跃豁免」用例传一个正整数进来。
   */
  readonly pid?: number;
}

export interface FakeProcessFactory {
  readonly factory: ProcessFactory;
  /** 每次拉起进程的记录（命令 + 参数）。 */
  readonly calls: FakeProcessCall[];
  /**
   * 每次拉起进程时传给工厂的 spawn 选项（cwd / env），与 calls **同序**。
   * why 单独一个数组：task_090 的 env 组装断言要看「子进程实际拿到什么环境变量」
   *   （注入值 = env，真实工厂再与 process.env 合并）；
   *   单独放而不塞进 calls —— calls 的形状被既有断言钉死（命令 + 参数）。
   */
  readonly spawnOptions: Array<{
    readonly cwd?: string;
    readonly env?: Readonly<Record<string, string>>;
  }>;
  /** killTree 被调用的记录（信号）。 */
  readonly kills: Array<NodeJS.Signals | undefined>;
  /** 推一行 stdout。 */
  pushStdout(line: string): void;
  /** 推一行 stderr。 */
  pushStderr(line: string): void;
  /** 只落地退出码，保留 stdout/stderr（模拟后代继承并占住管道）。 */
  exit(exitCode?: number): void;
  /** 结束进程（给退出码，同时关闭两路输出）。 */
  close(exitCode?: number): void;
}

/** 信号名 ⇒ POSIX 惯例的退出码（128 + signum）。 */
function exitCodeForSignal(signal: NodeJS.Signals): number {
  const number = osConstants.signals[signal];
  return typeof number === 'number' ? 128 + number : 143;
}

/** 造一个假 ProcessFactory。 */
export function createFakeProcessFactory(
  options: FakeProcessFactoryOptions = {}
): FakeProcessFactory {
  const calls: FakeProcessCall[] = [];
  const spawnOptions: Array<{ cwd?: string; env?: Readonly<Record<string, string>> }> = [];
  const kills: Array<NodeJS.Signals | undefined> = [];
  const stdout = createPushableStream();
  const stderr = createPushableStream();
  let resolveExit: (code: number) => void = () => { /* 占位 */ };
  let resolveExitDetail: (detail: { code: number | null; signal: NodeJS.Signals | null }) => void =
    () => { /* 占位 */ };
  let settled = false;
  const exit = new Promise<number>((resolve) => {
    resolveExit = resolve;
  });
  // —— 退出细节（@since task_1797237493981_51）—— 进程真的退出时才 settle。
  const exitDetail = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve) => {
      resolveExitDetail = resolve;
    }
  );

  const settle = (code: number): void => {
    if (settled) return;
    settled = true;
    resolveExit(code);
    resolveExitDetail(
      options.exitSignal !== undefined
        ? { code: null, signal: options.exitSignal }
        : { code, signal: null }
    );
  };

  const factory: ProcessFactory = (command, args, spawnOpts) => {
    calls.push({ command, args: [...args] });
    spawnOptions.push({
      cwd: spawnOpts?.cwd,
      env: spawnOpts?.env ? { ...spawnOpts.env } : undefined,
    });

    const handle: CliProcessHandle = {
      stdout: stdout.stream,
      stderr: stderr.stream,
      exit,
      // —— 退出细节（@since task_1797237493981_51）—— 复刻真机「被信号杀死」的形状。
      exitDetail,
      ...(options.pid !== undefined ? { pid: options.pid } : {}),
      killTree: (signal?: NodeJS.Signals): void => {
        kills.push(signal);
        // 真实实现里 killTree 会让进程退出 → stdout 结束、退出码落地。
        stdout.end();
        stderr.end();
        settle(signal === undefined ? 143 : exitCodeForSignal(signal));
      },
    };

    if (options.autoClose !== false) {
      for (const line of options.stdout ?? []) stdout.push(line);
      for (const line of options.stderr ?? []) stderr.push(line);
      stdout.end();
      stderr.end();
      settle(options.exitCode ?? (options.exitSignal !== undefined ? exitCodeForSignal(options.exitSignal) : 0));
    }

    return handle;
  };

  return {
    factory,
    calls,
    spawnOptions,
    kills,
    pushStdout: (line: string): void => stdout.push(line),
    pushStderr: (line: string): void => stderr.push(line),
    exit: (exitCode = 0): void => settle(exitCode),
    close: (exitCode = 0): void => {
      stdout.end();
      stderr.end();
      settle(exitCode);
    },
  };
}

/** 收集一个事件流的所有事件（便于断言序列）。 */
export async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of iterable) out.push(item);
  return out;
}
