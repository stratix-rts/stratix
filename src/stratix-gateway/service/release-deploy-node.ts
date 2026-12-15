/**
 * 文件职责：`stratix_release_deploy` 的落盘侧 Node 实现 —— 项目实例的重启通道 + health 核对，
 *   被 MCP 工具层经 `host.releaseDeploy` 端口调用（@since task_1797327504494_37 · v1.64）。
 * 输入：期望提交（可选）、本仓根绝对路径、调用方自称、pid 登记文件位置。
 * 输出：发版回执（三态 outcome + 核对到的提交 + 死因）；核对失败 = 结构化回执（outcome:'failed'），
 *   **不清洗现场** —— MCP 工具层据此转 internal_error（failed_is_truth），实例停在用户停下的地方。
 * 禁止事项：
 *   1. **重启自己不可能** —— 本实现跑在网关进程里，网关不在 = 发不回执：健康实例**绝不杀**
 *      （先探一次 health，健康就回 verify_only 半动作）；pid 登记文件里一旦出现自己的 pid
 *      （组合根传 `process.pid` 记死），直接拒发重启通道；
 *   2. 只认**显式注册**的重启通道（scripts/dev.mjs 写的 dev-processes.json），没有就
 *      outcome:'failed' + hint「用你的进程管理器重启」—— **绝不自作主张** SIGKILL 别的
 *      进程或猜 pid（SIGTERM 是唯一信号，没退出就如实报，不升级信号）；
 *   3. 幂等守恒（K4）：deploy 是动作端幂等 —— 健康且提交核对通过⇒ 通道不重发；
 *      **不是**「每次都把进程杀了重启」；
 *   4. health 轮询**固定预算**（缺省 10s/500ms），拿到值才比 commit；没拿到 = failed
 *      加死因 —— 不用旧值充数；
 *   5. 不扩范围：不做回滚、不做蓝绿、不做多实例批量 —— 那是编排器（DAG runner）的职责；
 *      **本文件不写审计**（审计账本 release-deploys-audit.jsonl 由 MCP 工具层照 discard
 *      审计同一套纪律记）。
 *
 * @since task_1797327504494_37
 */

import { spawn, type ChildProcess } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';

/** pid 登记文件（scripts/dev.mjs 的 writePidFile）的形状。 */
interface PidFileEntry {
  readonly root?: unknown;
  readonly processes?: ReadonlyArray<{ readonly name?: unknown; readonly pid?: unknown }>;
}

/** health 探测的一行回执；拿不到 = reachable:false（不猜）。 */
export interface HealthProbeResult {
  readonly reachable: boolean;
  /** health 信封的 status 字段；非字符串 = undefined。 */
  readonly status?: string;
  /** health 信封的 version；非字符串 = null。 */
  readonly version: string | null;
  /** health 信封的 commit；非字符串 = null。 */
  readonly commit: string | null;
  /** 不可达时的死因（HTTP 码 / 错误消息）。 */
  readonly detail: string | null;
}

/** 发版回执三态：deployed = 通道发了且 health 核对过；verify_only = 只做核对半动作；failed = 保留现场。 */
export type ReleaseDeployOutcome = 'deployed' | 'verify_only' | 'failed';

/** 发版回执：成功与失败同一形状（失败时 outcome:'failed' + detail）。 */
export interface ReleaseDeployReceipt {
  readonly outcome: ReleaseDeployOutcome;
  /** 重启通道发没发出去（审计留痕用）；verify_only 恒 false。 */
  readonly restarted: boolean;
  /** health 最终核对到的运行中提交；没拿到 = null。 */
  readonly observedCommit: string | null;
  /** 与 expectedCommit 比对的结果；没给期望或没观察到 = null。 */
  readonly commitMatched: boolean | null;
  /** 核对（+ 重启等待）总耗时（ms）。 */
  readonly elapsedMs: number;
  /** verify_only 的说明或失败死因（面向人的一句话）；deployed = null。 */
  readonly detail: string | null;
}

export interface ReleaseDeployNodeOptions {
  /**
   * **自己的 pid（组合根传 process.pid）**——重启自己不可能：网关不在 = 发不回执。
   * pid 登记文件里一旦出现它，直接拒发重启通道（outcome:'failed'）。
   */
  readonly ownPid: number;
  /** pid 登记文件路径（scripts/dev.mjs 写的 dev-processes.json）；缺省 = XDG state 目录下。 */
  readonly pidFile?: string | (() => string | undefined);
  /** 重启通道测试注入口；生产缺省 child_process.spawn。 */
  readonly runner?: typeof spawn;
  /** health 轮询测试注入口；缺省全局 fetch（Node 18+）。 */
  readonly fetchFn?: typeof fetch;
  /** 信号发送测试注入口；生产缺省 process.kill。 */
  readonly signalFn?: (pid: number, signal: NodeJS.Signals | number) => void;
  /** 存活探测测试注入口；生产缺省 process.kill(pid, 0) 的 ESRCH 口径。 */
  readonly aliveFn?: (pid: number) => boolean;
  /** 停止等待 / 轮询节拍的测试注入口；生产缺省 setTimeout。 */
  readonly sleep?: (ms: number) => Promise<void>;
  /** health 基底 URL；缺省 http://127.0.0.1:${PORT ?? 7524}。 */
  readonly baseUrl?: string;
  /** health 总预算毫秒；缺省 10000。 */
  readonly healthTimeoutMs?: number;
  /** health 轮询间隔毫秒；缺省 500。 */
  readonly healthPollIntervalMs?: number;
  /** SIGTERM 后等进程退出的预算毫秒；缺省 5000。 */
  readonly stopTimeoutMs?: number;
}

const DEFAULT_BASE_PORT = 7524;
const DEFAULT_HEALTH_TIMEOUT_MS = 10_000;
const DEFAULT_HEALTH_POLL_INTERVAL_MS = 500;
const DEFAULT_STOP_TIMEOUT_MS = 5_000;

function defaultPidFile(): string {
  const stateHome = process.env.XDG_STATE_HOME
    || (process.platform === 'win32'
      ? process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || '', 'AppData', 'Local')
      : path.join(process.env.HOME || '', '.local', 'state'));
  return path.join(stateHome, 'stratix', 'dev-processes.json');
}

function defaultBaseUrl(): string {
  const port = process.env.PORT ? Number.parseInt(process.env.PORT, 10) : DEFAULT_BASE_PORT;
  return `http://127.0.0.1:${Number.isSafeInteger(port) && port > 0 ? port : DEFAULT_BASE_PORT}`;
}

/**
 * 生产实现工厂：返回 `host.releaseDeploy` 端口的落盘侧。
 * **串行化在 MCP 工具层**（进程内 promise 链）—— 这里只管单次通道动作 + 轮询，无锁无共享态。
 */
export function createReleaseDeployNode(options: ReleaseDeployNodeOptions) {
  const healthTimeoutMs = options.healthTimeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS;
  const healthPollIntervalMs = options.healthPollIntervalMs ?? DEFAULT_HEALTH_POLL_INTERVAL_MS;
  const stopTimeoutMs = options.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS;
  const fetchFn = options.fetchFn ?? fetch.bind(globalThis);
  const runner = options.runner ?? spawn;
  const signalFn = options.signalFn ?? ((pid: number, signal: NodeJS.Signals | number) => {
    process.kill(pid, signal);
  });
  const aliveFn = options.aliveFn ?? ((pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  });
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolveDelay) => setTimeout(resolveDelay, ms)));
  const baseUrl = options.baseUrl ?? defaultBaseUrl();

  const pidFileOf = (): string | undefined => {
    const value = options.pidFile;
    if (value === undefined) return defaultPidFile();
    return typeof value === 'function' ? value() : value;
  };

  return {
    /** health 基底 URL（测试 / 运维查看用）。 */
    baseUrl: (): string => baseUrl,

    /**
     * 探一次 health（O(1)，一次 fetch，不轮询）；拿不到 = reachable:false。
     * **幂等守恒（K4）**：deploy 先探一次 —— 健康实例绝不杀（verify_only 半动作）。
     */
    async probeHealthOnce(baseUrlOverride?: string): Promise<HealthProbeResult> {
      const url = `${(baseUrlOverride ?? baseUrl).replace(/\/+$/, '')}/api/health`;
      try {
        const response = await fetchFn(url, {
          signal: AbortSignal.timeout(healthPollIntervalMs * 4),
          headers: { accept: 'application/json' },
        });
        if (!response.ok) {
          return { reachable: false, version: null, commit: null, detail: `health HTTP ${response.status}` };
        }
        const body = (await response.json()) as Record<string, unknown>;
        const commit = typeof body.commit === 'string' && body.commit.length > 0 ? body.commit : null;
        return {
          reachable: true,
          status: typeof body.status === 'string' ? body.status : undefined,
          version: typeof body.version === 'string' ? body.version : null,
          commit,
          detail: null,
        };
      } catch (error) {
        return {
          reachable: false,
          version: null,
          commit: null,
          detail: error instanceof Error ? error.message : String(error),
        };
      }
    },

    /**
     * 核对（可选重启）本实例并回结构化回执（**不抛错**；失败现场保留）：
     *   1. 先探 health —— 健康：verify_only（提交比对照做；绝不杀健康实例）；
     *   2. 不健康：读 pid 登记文件（root 对不上 / 含自己的 pid ⇒ failed 拒发）；
     *   3. 对登记的进程逐个 SIGTERM，等退出（预算内没退完 ⇒ failed，不升级信号）；
     *   4. detached 重启启动器（node scripts/dev.mjs），轮询 health 至预算；
     *   5. 拿到 commit 比对 expectedCommit ⇒ deployed / failed。
     */
    async deploy(input: {
      /** 期望提交；给了就必须核对上才算 deployed。 */
      readonly expectedCommit?: string;
      /** 调用方自称（回执留痕用，审计在工具层）。 */
      readonly actor: string;
      /** 本仓根绝对路径（与 pid 登记文件的 root 字段比对；不匹配 = 别人的进程树，不动）。 */
      readonly projectRoot: string;
    }): Promise<ReleaseDeployReceipt> {
      const started = Date.now();
      const elapsed = (): number => Date.now() - started;
      const matched = (commit: string | null): boolean | null => (input.expectedCommit !== undefined && commit !== null
        ? commit.toLowerCase() === input.expectedCommit.toLowerCase()
        : null);

      // ── 第一步：health 在不在？健康实例绝不杀（幂等守恒）。 ──
      const initial = await this.probeHealthOnce();
      if (initial.reachable) {
        const commitMatched = matched(initial.commit);
        if (commitMatched === false) {
          return {
            outcome: 'failed',
            restarted: false,
            observedCommit: initial.commit,
            commitMatched: false,
            elapsedMs: elapsed(),
            detail: `实例在跑但 commit 不符（在跑 ${initial.commit}，期望 ${input.expectedCommit}）—— 由你的进程管理器重启后重试；现场保留`,
          };
        }
        return {
          outcome: 'verify_only',
          restarted: false,
          observedCommit: initial.commit,
          commitMatched,
          elapsedMs: elapsed(),
          detail: '实例健康，跳过重启通道只做 health 核对（幂等：健康实例绝不杀）；要真的重启，先在你的进程管理器里停掉它再调本工具',
        };
      }

      // ── 第二步：读 pid 登记文件（显式注册的重启通道；没有就如实报，不猜 pid）。 ──
      const pidFile = pidFileOf();
      let entry: PidFileEntry | null = null;
      if (pidFile) {
        try {
          entry = JSON.parse(await fs.readFile(pidFile, 'utf8')) as PidFileEntry;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            return {
              outcome: 'failed',
              restarted: false,
              observedCommit: null,
              commitMatched: null,
              elapsedMs: elapsed(),
              detail: `pid 登记文件读不了（${error instanceof Error ? error.message : String(error)}）—— 现场保留`,
            };
          }
        }
      }
      if (!entry || !Array.isArray(entry.processes) || entry.processes.length === 0) {
        return {
          outcome: 'failed',
          restarted: false,
          observedCommit: null,
          commitMatched: null,
          elapsedMs: elapsed(),
          detail: 'health 不可达且没有 pid 登记文件（dev 启动器没在跑或换了 state 目录）—— 用你的进程管理器重启（如 npm run dev:stop 后 npm run dev）',
        };
      }
      if (typeof entry.root === 'string' && input.projectRoot.length > 0 && entry.root !== input.projectRoot) {
        return {
          outcome: 'failed',
          restarted: false,
          observedCommit: null,
          commitMatched: null,
          elapsedMs: elapsed(),
          detail: `pid 登记文件属于别的仓根（${entry.root}）—— 不动别人的进程树`,
        };
      }
      const processes = entry.processes
        .filter((item): item is { name: string; pid: number } => typeof item.pid === 'number' && Number.isSafeInteger(item.pid));
      // ── 第三步：自己的 pid 永不杀（重启自己不可能：网关不在 = 发不回执）。 ──
      if (processes.some((item) => item.pid === options.ownPid)) {
        return {
          outcome: 'failed',
          restarted: false,
          observedCommit: null,
          commitMatched: null,
          elapsedMs: elapsed(),
          detail: 'pid 登记文件里有本进程自己的 pid —— 重启自己不可能（网关不在 = 发不回执），请由进程管理器或人在外部重启',
        };
      }

      // ── 第四步：SIGTERM 登记的进程，等退出（预算内没退完 ⇒ failed，不升级信号）。 ──
      for (const item of processes) {
        try {
          signalFn(item.pid, 'SIGTERM');
        } catch (error) {
          return {
            outcome: 'failed',
            restarted: true,
            observedCommit: null,
            commitMatched: null,
            elapsedMs: elapsed(),
            detail: `SIGTERM pid ${item.pid} 失败（${error instanceof Error ? error.message : String(error)}）—— 现场保留`,
          };
        }
      }
      const stopDeadline = Date.now() + stopTimeoutMs;
      while (Date.now() < stopDeadline && processes.some((item) => aliveFn(item.pid))) {
        await sleep(Math.min(healthPollIntervalMs, 200));
      }
      const survivors = processes.filter((item) => aliveFn(item.pid));
      if (survivors.length > 0) {
        return {
          outcome: 'failed',
          restarted: true,
          observedCommit: null,
          commitMatched: null,
          elapsedMs: elapsed(),
          detail: `SIGTERM 已发但 ${stopTimeoutMs}ms 内还有进程没退出（${survivors.map((item) => item.pid).join(', ')}）—— 不升级信号，现场保留`,
        };
      }

      // ── 第五步：detached 重启启动器（它自己会拉起子进程并重写 pid 登记文件）。 ──
      const devScript = path.join(input.projectRoot || process.cwd(), 'scripts', 'dev.mjs');
      let child: ChildProcess;
      try {
        child = runner(process.execPath, [devScript], {
          cwd: input.projectRoot || process.cwd(),
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        });
      } catch (error) {
        return {
          outcome: 'failed',
          restarted: true,
          observedCommit: null,
          commitMatched: null,
          elapsedMs: elapsed(),
          detail: `重启通道 spawn 失败（${error instanceof Error ? error.message : String(error)}）—— 现场保留`,
        };
      }
      if (!child.pid) {
        return {
          outcome: 'failed',
          restarted: true,
          observedCommit: null,
          commitMatched: null,
          elapsedMs: elapsed(),
          detail: '重启通道 spawn 失败（没有 pid）—— 现场保留',
        };
      }
      child.unref();

      // ── 第六步：health 固定预算轮询；拿到 commit 才比对 —— 没拿到 = failed，不用旧值充数。 ──
      const deadline = Date.now() + healthTimeoutMs;
      let observed: HealthProbeResult | null = null;
      while (Date.now() < deadline) {
        await sleep(healthPollIntervalMs);
        const probe = await this.probeHealthOnce();
        if (probe.reachable) {
          observed = probe;
          break;
        }
      }
      if (!observed) {
        return {
          outcome: 'failed',
          restarted: true,
          observedCommit: null,
          commitMatched: null,
          elapsedMs: elapsed(),
          detail: `重启通道已发（launcher pid ${child.pid}），但 ${healthTimeoutMs}ms 内 health 不可达 —— 实例停在用户停下的地方，现场保留`,
        };
      }
      const commitMatched = matched(observed.commit);
      if (commitMatched === false) {
        return {
          outcome: 'failed',
          restarted: true,
          observedCommit: observed.commit,
          commitMatched: false,
          elapsedMs: elapsed(),
          detail: `health 核对到的 commit（${observed.commit}）与期望（${input.expectedCommit}）不一致 —— 现场保留`,
        };
      }
      return {
        outcome: 'deployed',
        restarted: true,
        observedCommit: observed.commit,
        commitMatched,
        elapsedMs: elapsed(),
        detail: null,
      };
    },
  };
}

export type ReleaseDeployNode = ReturnType<typeof createReleaseDeployNode>;
