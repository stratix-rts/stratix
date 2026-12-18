/**
 * 文件职责：传输层的**真实**子进程工厂 —— 把 ProcessFactory 契约落到本机进程上（child_process）。
 *   传输逻辑（runtime.ts）不认识 child_process：它只认注入的 ProcessFactory，
 *   这样单测能注入假工厂喂样例 JSONL，不必真调外部二进制。
 *   本文件是生产环境的那个「真工厂」，只被 Node 侧（Electron 主进程 / 脚本）引用。
 * 输入：命令 + 参数（+ 可选 cwd / env）。
 * 输出：CliProcessHandle（stdout/stderr 逐行 + 退出码 + killTree）。
 * 禁止事项：
 *   1. 在这里做业务判断（这行是什么意思）—— 那是 adapters/ 的职责；
 *   2. 只 kill 直接子进程 —— 必须杀**整棵树**（见下）；
 *   3. 引入新依赖 —— 杀树用 Node 内置能力实现（POSIX 进程组 / Windows taskkill）。
 *
 * 杀树怎么做的（为什么不引第三方 tree-kill 包）：
 *   POSIX：spawn 时 `detached: true` 让子进程**自成一个进程组组长**，
 *          之后 `process.kill(-pid, signal)` 一发就把**组里所有进程**（含孙进程）一起收掉。
 *          句柄上的 kill() 只杀组长是不够的 —— CLI 自己拉的 bash / 工具进程会变孤儿继续跑。
 *   Windows：进程组那套不管用，改用系统自带的 `taskkill /pid <pid> /T /F`（/T = 连子进程）。
 *   两者都失败时兜底：至少 child.kill() 杀直接子进程（总比不杀强）。
 *
 * @since v3.8（task_023）
 */

import { execFile, spawn, type ChildProcessByStdio } from 'child_process';
import { constants as osConstants } from 'os';
import type { Readable, Writable } from 'stream';

import { resolveTaskExecutionEnv } from '../task-execution-environment';

import { WORKER_CGROUP_PATH_ENV_VAR } from './cgroup-limit';
import { buildPidNamespaceInvocation, readHostPidNamespace } from './pid-namespace-command';
import { reapProcessTree } from './proc-reaper';
import {
  detectSandboxAvailability,
  sandboxDegradationMessage,
} from './sandbox-availability';
import { buildSandboxHint, SANDBOX_HINT_ENV_VAR } from './sandbox-whitelist';
import type { CliExitDetail, CliProcessHandle, ProcessFactory } from './transport';

export interface NodeProcessFactoryOptions {
  /** 工作目录；缺省继承当前进程。 */
  readonly cwd?: string;
  /** 追加的环境变量（不覆盖既有环境）。 */
  readonly env?: Readonly<Record<string, string>>;
  /** 平台覆盖（测试用；缺省取当前进程平台）。 */
  readonly platform?: NodeJS.Platform;
  /** 沙箱降级日志；缺省写 console.warn，让非 Linux 的直跑路径可见。 */
  readonly logger?: (line: string) => void;
  /**
   * 把子进程关进**独立 PID namespace**（bwrap 包裹 + 内层守卫自检）。
   * @since task_244_02。
   * 缺省 false —— 行为与本单之前逐字节一致。
   * Linux 要求 bwrap 可用，读不到宿主 ns / 隔离建立失败仍 fail closed；
   * 非 Linux 沙箱不可用，记录可见降级说明后直接启动原命令。
   */
  readonly pidNamespace?: boolean;
  /**
   * 伪 /proc 根（@since task_1797427668153_26）——
   *   只给**收割器**（reapTree）用；缺省 = 真 /proc（生产口径）。
   * why 需要：单测要在**不真的杀进程**的前提下断言收割口径。
   */
  readonly procRoot?: string;
}

/**
 * 把一个可读流切成「逐行」异步迭代。
 * why 自己切而不用 readline 的一个坑：readline 在流结束时**不保证吐出最后一行**
 *   （没有换行符结尾的最后一行会被丢掉）—— CLI 的最后一行 JSON 往往就是结果事件，丢了就白跑。
 *   故自己维护半行缓冲。
 */
function lineIterator(stream: NodeJS.ReadableStream): AsyncIterable<string> {
  return {
    async *[Symbol.asyncIterator](): AsyncIterator<string> {
      let buffer = '';
      for await (const chunk of stream) {
        buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf-8');
        let index = buffer.indexOf('\n');
        while (index !== -1) {
          const line = buffer.slice(0, index).replace(/\r$/, '');
          buffer = buffer.slice(index + 1);
          yield line;
          index = buffer.indexOf('\n');
        }
      }
      // 收尾：把没换行结尾的最后一行交出去（readline 会丢它）。
      if (buffer.length > 0) yield buffer.replace(/\r$/, '');
    },
  };
}

/** 造一个基于 child_process 的 ProcessFactory。 */
export function createNodeProcessFactory(options: NodeProcessFactoryOptions = {}): ProcessFactory {
  const platform = options.platform ?? process.platform;
  const env = options.env ? { ...process.env, ...options.env } : process.env;
  const sandboxAvailability = options.pidNamespace
    ? detectSandboxAvailability({ platform })
    : null;
  let degradationLogged = false;

  return (command, args, spawnOptions) => {
    let effectiveCommand = command;
    if (process.env.STRATIX_DEMO === '1') {
      const demoCli = process.env.STRATIX_DEMO_CLI;
      if (!demoCli) throw new Error('演示模式缺少 STRATIX_DEMO_CLI，已拒绝启动外部 CLI');
      if (command !== 'claude') throw new Error(`演示模式只允许内置离线 CLI，已拒绝执行：${command}`);
      effectiveCommand = demoCli;
    }
    let mergedEnv = spawnOptions.env ? { ...env, ...spawnOptions.env } : env;

    // —— PID namespace 包裹（@since task_244_02）——
    // 接缝在「demo effectiveCommand 裁决之后、spawn 之前」：demo 模式替换出来的
    //   离线 CLI 同样要被裹进去（裁决用的仍是原 command，故 demo 白名单不受影响）。
    // why 不在更早的位置包：那样 command 会变成 bwrap，demo 的「只允许 claude」裁决会误伤。
    let spawnCommand = effectiveCommand;
    let spawnArgs: readonly string[] = [...args];
    if (options.pidNamespace && sandboxAvailability?.available === false) {
      if (platform === 'linux') {
        throw new Error(`${sandboxAvailability.reason ?? '沙箱不可用'}，已拒绝启动外部 CLI`);
      }
      if (!degradationLogged) {
        degradationLogged = true;
        (options.logger ?? console.warn)(
          `[cli-transport] ${sandboxDegradationMessage(sandboxAvailability)}`
        );
      }
    }
    if (sandboxAvailability?.available) {
      //   给了沙箱策略 ⇒ 根改成只读（--ro-bind / /）+ 白名单逐个开洞（--bind 源 目标）。
      //   没给 ⇒ 参数与本单之前逐字一致（--bind / /，根可写）。
      //   why 白名单由上层算：路径口径（任务工作区 / git 目录 / 缓存）属于传输层语义，
      //     本文件只负责把它落成 bwrap 参数。
      const sandbox = spawnOptions.sandbox;
      // —— worker cgroup 隔离组的**开洞**（@since task_1797563324201_20）——
      //   这一轮若有受限组（env 里带组目录 ⇒ #211 的包装建过组），守卫脚本要写
      //   `cgroup.procs` 才能进组；只读根（--ro-bind / /）下不显式开洞就写不进去
      //   ⇒ 守卫 fail closed（退出码 44）⇒ 这一轮根本不跑。
      //   开洞只给**这一个**组目录（不给整个 cgroup fs）：沙箱里的 worker 只能动自己那一个组。
      const cgroupDir = mergedEnv[WORKER_CGROUP_PATH_ENV_VAR];
      const writableDirs =
        sandbox === undefined || cgroupDir === undefined || cgroupDir.length === 0
          ? sandbox?.writableDirs
          : sandbox.writableDirs.includes(cgroupDir)
            ? sandbox.writableDirs
            : [...sandbox.writableDirs, cgroupDir];
      const invocation = buildPidNamespaceInvocation(
        effectiveCommand,
        args,
        readHostPidNamespace(),
        sandbox ? { roRoot: true, writableDirs: writableDirs ?? [] } : undefined
      );
      spawnCommand = invocation.command;
      spawnArgs = invocation.args;
      if (sandbox) {
        // 可读的拒写提示：白名单范围 + 「EROFS = 越界写入被拒」。
        //   只在**真的收紧了**的时候写进 env —— 提示必须与实际一致。
        mergedEnv = { ...mergedEnv, [SANDBOX_HINT_ENV_VAR]: buildSandboxHint(writableDirs ?? []) };
      }
    }

    // —— stdin 载荷（@since task_1797539918077_27 · P1-4）——
    //   有载荷 ⇒ 开 stdin 管道（['pipe','pipe','pipe']），把载荷**完整写进去再 end**；
    //   无载荷 ⇒ stdio 逐字保持 ['ignore','pipe','pipe']（既有行为一个字节都不动）。
    //   why 不把载荷塞环境变量 / 不经 shell：载荷要**原样**到达 CLI 的 stdin ——
    //   环境变量会撞长度上限与转义规则，shell 会多一层解释（注入面）。
    const stdinPayload = spawnOptions.stdinPayload;
    const spawnBase = {
      cwd: spawnOptions.cwd ?? options.cwd,
      env: spawnOptions.executionEnvironment
        ? resolveTaskExecutionEnv(mergedEnv, spawnOptions.executionEnvironment)
        : mergedEnv,
      windowsHide: true,
      // POSIX：让子进程自成一个进程组组长 —— killTree 才能一发收掉整棵树。
      // （bwrap 也是这个进程组的组长 ⇒ 一次进程组信号就收掉整个 ns 内进程树。）
      detached: platform !== 'win32',
    };
    const child = (
      stdinPayload !== undefined
        ? spawn(spawnCommand, [...spawnArgs], { ...spawnBase, stdio: ['pipe', 'pipe', 'pipe'] })
        : spawn(spawnCommand, [...spawnArgs], { ...spawnBase, stdio: ['ignore', 'pipe', 'pipe'] })
    ) as ChildProcessByStdio<Writable | null, Readable, Readable>;

    // —— stdin 载荷写入（@since task_1797539918077_27 · P1-4）——
    //   end(payload) = 先把载荷写完、再关管道（CLI 读到 EOF 才算收齐 ——
    //   提前 end 会截断载荷；write 后再 end 也一样，这里用 end(data) 一句写完）。
    //   EPIPE / ECONNRESET（子进程提前退出或提前关掉 stdin）**吞掉**：
    //   载荷没送达是事实，但那是「那轮没跑成」（退出码 / stderr 会说话），
    //   不是「传输层崩了」—— 崩了上层只会看到进程凭空没了，连失败原因都没有。
    if (stdinPayload !== undefined && child.stdin !== null) {
      const stdinStream = child.stdin;
      stdinStream.on('error', () => {
        /* 子进程提前退出 / 关管道：载荷没送达，但不炸传输层（见上）。 */
      });
      try {
        stdinStream.end(stdinPayload);
      } catch {
        /* 同上：写不进去也不许炸传输层。 */
      }
    }

    // 拉不起来（binary 不存在）时 spawn 会异步报 'error'。
    // 把错误文案塞进 stderr 流：runtime 在非 0 退出时用 stderr 尾巴当错误信息，
    // 这样调用方能看到「spawn claude ENOENT」而不是一个干巴巴的退出码。
    const spawnErrorLines: string[] = [];
    child.once('error', (error: Error) => {
      spawnErrorLines.push(`spawn ${spawnCommand} 失败：${error.message}`);
    });

    const exit = new Promise<number>((resolve) => {
      child.once('exit', (code, signal) => {
        if (typeof code === 'number') {
          resolve(code);
          return;
        }
        const signalNumber = signal === null ? undefined : osConstants.signals[signal];
        resolve(typeof signalNumber === 'number' ? 128 + signalNumber : 1);
      });
      // ENOENT 等 spawn error 不保证再发 exit；error 必须独立兜底，否则句柄永不 settle。
      child.once('error', () => resolve(1));
      // 不听 close：后代继承 stdout/stderr 时 close 会等管道，进程其实已经死了。
    });

    // —— 退出细节（@since task_1797237493981_51）——
    //   exit 只交退出码（信号被折成 128+signum）⇒ 信号名在端口边界就丢了 ⇒
    //   死因信封查不出「是被 SIGTERM 杀的，还是自己退的」。这里把 exit 事件的
    //   原始 (code, signal) 带回来（**只增不改**：exit 的语义逐字不变）。
    const exitDetail = new Promise<CliExitDetail>((resolve) => {
      child.once('exit', (code, signal) => {
        resolve({
          code: typeof code === 'number' ? code : null,
          signal: signal ?? null,
        });
      });
      // spawn error（ENOENT 等）：没有信号可言 ⇒ 交 null 信号（**不编造**）。
      child.once('error', () => resolve({ code: null, signal: null }));
    });

    const stderrStream = lineIterator(child.stderr);

    const handle: CliProcessHandle = {
      stdout: lineIterator(child.stdout),
      stderr: {
        async *[Symbol.asyncIterator](): AsyncIterator<string> {
          for (const line of spawnErrorLines) yield line;
          yield* stderrStream;
        },
      },
      exit,
      exitDetail,
      // 主进程 pid（@since task_1797063003098_3）：空闲看门狗的「子进程活跃豁免」要拿它
      //   当进程树快照的根。spawn 尚未成功（pid 还没发下来）时如实 undefined ——
      //   豁免自动退化，行为与本单之前逐字一致。
      ...(typeof child.pid === 'number' && child.pid > 0 ? { pid: child.pid } : {}),
      killTree: (signal: NodeJS.Signals = 'SIGTERM') => killTree(child, signal, platform),
      // —— 进程树收割（@since task_1797427668153_26）——
      //   killTree 只发**组信号**；bwrap + 独立 PID namespace 形态下，命名空间里的
      //   worker 自成一组 ⇒ 组信号打不到它的后代（G2 canary 残留 `sleep 600` 就是这么漏的）。
      //   reapTree 按 /proc 的 ppid 树**逐个点名**收割，并轮询确认零残留。
      //   调用契约：必须在**任何 kill 之前**调用（根一死，子孙被 init 收养，名单就丢了）。
      ...(typeof child.pid === 'number' && child.pid > 0
        ? {
            reapTree: () =>
              reapProcessTree(child.pid as number, {
                platform,
                procRoot: options.procRoot,
              }),
          }
        : {}),
    };

    return handle;
  };
}

/**
 * 终止整个进程树。
 * @param child 直接子进程
 * @param signal 信号（POSIX 用；Windows taskkill 走 /F 强杀）
 * @param platform 平台覆盖（测试用）
 */
export function killTree(
  child: { pid?: number; kill(signal?: NodeJS.Signals | number): boolean },
  signal: NodeJS.Signals = 'SIGTERM',
  platform: NodeJS.Platform = process.platform
): void {
  const pid = child.pid;
  if (typeof pid !== 'number' || pid <= 0) {
    // 没有 pid（进程还没起来就结束了）：没什么可杀的。
    return;
  }

  if (platform === 'win32') {
    // Windows 没有 POSIX 进程组那套；用系统自带的 taskkill /T（连子进程一起）。
    execFile('taskkill', ['/pid', String(pid), '/T', '/F'], () => {
      // taskkill 失败也不抛：兜底杀直接子进程。
      try {
        child.kill(signal);
      } catch {
        // 进程可能已经没了 —— 忽略。
      }
    });
    return;
  }

  // POSIX：杀**进程组**（负 pid）= 子进程 + 它拉出来的所有孙进程。
  try {
    process.kill(-pid, signal);
  } catch {
    // 进程组可能已经退出（ESRCH）—— 退回到只杀直接子进程。
    try {
      child.kill(signal);
    } catch {
      // 已经死了 —— 忽略。
    }
  }
}
