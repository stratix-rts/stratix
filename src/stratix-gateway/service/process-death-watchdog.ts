/**
 * 文件职责：**CLI 进程树死亡检测与 `process_died` fail-fast**（@since task_1798271535531_83 · mission_67）——
 *   执行器侧的兜底护栏：spawn 出去的 CLI **进程树**整棵消失、且这一轮**没有在途输出**时，
 *   立刻把这一轮落 failed（新增死因分类 `process_died`），并走**既有**失败收尾
 *   （角色立即空闲 / WIP 名额当场归还 / 排队任务可接力）。
 *
 * ============ 为什么要有这个模块 ============
 * 事故（task_1798257062767_26，2026-12-26）：worker 的执行体没了，任务却一直挂在 running ——
 *   父会话只能靠墙钟超时 + 手工撤单收场；同角色的下一条任务（task_1798263609839_56）
 *   被排队 40+ 分钟无法接力。
 *   根因：现有判死路径**全都靠信号**（输出事件 / 会话事件推进 / 空闲探活）——
 *   进程死了 ⇒ 输出不再来、会话不再推进 ⇒ 三信号同时哑火 ⇒ 只能等墙钟兜底。
 *   本模块补的是**第四条信号**：进程本身还在不在。
 *
 * ============ 本模块只做这一件事 ============
 *   ① **进程树**为单位的存活检测（主 CLI 进程 + 它的子孙**全没了**才算死 ——
 *      「主进程让位给子进程」的合法形态不许误判）；
 *   ② 判死条件 = **树死了 且 没有在途输出**（两条都满足才落 `process_died` ——
 *      「进程退出但还有尾部日志要写」不许误伤）；
 *   ③ 新死因 `process_died` 并进现行死因分类体系（**死亡来源链的 `cat`**），
 *      留痕带进程证据（pid / 消失时间 / 探测方式）—— 格式与现行死因一致；
 *   ④ 落 failed **走既有路径**（transport 的 error 事件 ⇒ task-service 的失败收尾）——
 *      本模块不发明新的任务相位、不另写角色释放逻辑。
 *
 * ============ 为什么不写在 app 层 ============
 * 合同写域只授了 `src/stratix-gateway/service/**`（传输层 runtime.ts 与执行环
 *   task-service.ts 都在写域之外）⇒ 本模块在**网关侧装配层**实现，手法与既有的
 *   gateway/service/model-request-timeout.ts（同一层的主动 fail-fast 包装）同款。
 *
 * ============ 怎么把「这一轮」和「它拉起的那个进程」对上 ============
 * 传输层的事件流里**没有 pid**（TransportEvent 是冻结契约，不许扩字段）⇒
 *   本模块给每一轮 spawn 发一个**一次性 token**（经子进程 env 传给进程工厂），
 *   进程工厂在拉起成功后把 `handle.pid` 绑到那个 token 上 ⇒ 轮与进程**一一对应**，
 *   并发多轮也不会串（token 唯一，不是「最近一个 pid」那种猜法）。
 *
 * ============ 第二件事：判死后停执行体（@since task_1798442887934_48 · R3 返修 · 需求②）============
 *   与上面的「运行中进程树消失 ⇒ fail-fast」是一对：那边是**进程先死、任务后知**，
 *   这边是**任务先判死（失联探测落 idle_timeout）、进程后停**。判死面（boot 的处置节点）
 *   只写 core 终态，执行体进程在执行环手里 ⇒ 得有人去停，并把「停没停掉」如实留痕。
 *   实现 = {@link createVerdictExecutionStopper}（从 boot 的内联闭包收进本文件：
 *   等待预算可注入 ⇒ 「进程残留」分支可测；日志措辞按回执三分支分开，不把「没观测到 pid」
 *   说成「宣判后仍有写入」）。
 *
 * 禁止事项：
 *   1. 不扩传输层词表（`TransportErrorCode` 不许加成员 —— 它跨层镜像到 task-engine 与
 *      chat-service）—— 失败码走既有 `nonzero_exit`，**细分死因走死亡来源链的 cat**
 *      （链是自由字符串载荷）；
 *   2. 不碰看门狗周期与既有判死契约（idle 窗口 / 豁免预算 / 墙钟 / 取消路径一律不动）；
 *   3. 健康路径零回归：事件流逐条原样上送，只有「树死且静默」才动手；
 *   4. 判不了就不判（拿不到 pid / 探针读不到 ⇒ 一律不判死，绝不猜）。
 *
 * @since task_1798271535531_83
 */

import { randomUUID } from 'crypto';
import { constants as osConstants } from 'os';

import { isProcessAlive, readProcStat, readProcTable } from '../../app/services/cli-transport/proc-fs';
import {
  formatDeathSourceChain,
  PROCESS_EXIT_SETTLE_GRACE_MS,
  REMOTE_STOP_TIMEOUT_MS,
  type DeathCategory,
  type DeathSourceChain,
} from '../../app/services/cli-transport/runtime';
import type {
  CliExitDetail,
  ProcessFactory,
  SpawnOptions,
  TransportEvent,
} from '../../app/services/cli-transport/transport';
import type {
  TaskExecutionAbortOutcome,
  TaskExecutionVerdictOutcome,
} from '../../app/services/cli-transport/workspace-activity-contract';
import type { TaskTransportPort } from '../../app/services/task-service';

// ============================================================================
// 词表与常量
// ============================================================================

/**
 * **死因分类**（死亡来源链的 `cat`）—— 合同口径的新增死因 `process_died`。
 *
 * why 不扩 app 层的 `DeathCategory` 联合类型：那个词表住在
 *   src/app/services/cli-transport/runtime.ts，**不在本单写域** ⇒ 越界改它就是写范围违规。
 *   链的 `cat` 是**字符串载荷**（一行 JSON 里的一个键），下游按字符串读：
 *   唯一解析它的地方（packages/task-engine 的 boot-crash）只认 crash_exit / spawn_failed /
 *   quota_death 三个值，其余一律「不是启动崩溃」⇒ 新分类既不会被误认成别的死因，
 *   也不会被误判成启动崩溃（本来就不是：进程起来了才死的）。
 */
export const PROCESS_DIED_DEATH_CATEGORY = 'process_died';

/**
 * **失败原因的人话前缀**（进失败原因正文；任务级失败码仍走既有词表，见文件头禁止事项①）。
 *
 * why 单独给前缀：失败原因正文是运维第一眼看到的东西 —— 「进程树失联」比
 *   「CLI 异常退出」更贴近真相（进程不是自己退的，是**整棵树消失**了）。
 */
export const PROCESS_DIED_FAILURE_PREFIX = '进程树失联';

/**
 * **轮询 token 的 env 名**（内部通道：把「这一轮」与「它拉起的那个进程」对上）。
 *
 * why 走 env 而不是「最近一个 pid」：同一个 transport 实例会被**多个角色并发**使用
 *   （task-service 按 kind 缓存 transport）⇒ 「最近拉起的那个进程」在并发下会串轮
 *   ⇒ 串轮 = 看错进程 = 误杀别人的活儿。token 唯一 ⇒ 一一对应。
 */
export const PROCESS_DEATH_WATCH_TOKEN_ENV = 'STRATIX_PROC_WATCH_TOKEN';

/** 存活探测的轮询间隔（ms）。 */
export const PROCESS_DEATH_POLL_INTERVAL_MS = 1_000;

/**
 * **死亡确认窗**（ms）—— 树死了之后，还要再等这么久才落 `process_died`。
 *
 * 口径 = runtime 的**进程退出结算宽限**（{@link PROCESS_EXIT_SETTLE_GRACE_MS}）
 *   + **远端中止超时**（{@link REMOTE_STOP_TIMEOUT_MS}）——
 *   这两段是「进程已经退出、但传输层还在收尾（排干 stdio / 跑死亡取证 / 收远端执行体）」
 *   的既有上界 ⇒ 正常收尾的**终局事件一定在这之内到**。
 *
 * why 必须等：进程退出 ≠ 这一轮结束 —— 传输层还要排干尾部输出、跑死亡取证探针。
 *   窗口太短 ⇒ 我们会在传输层**正要报出精确死因**（退出码 / 信号）之前把它抢过来
 *   ⇒ 把「CLI 异常退出（exit=137）」误判成「进程树失联」＝ **误伤**。
 *   窗口够长 ⇒ 正常路径零影响（本模块只在传输层**卡住**时才有话说）。
 */
export const PROCESS_DEATH_CONFIRM_MS = PROCESS_EXIT_SETTLE_GRACE_MS + REMOTE_STOP_TIMEOUT_MS;

/** 失败码（走既有传输层词表 —— 见文件头禁止事项①；细分死因在死亡来源链的 cat 上）。 */
export const PROCESS_DIED_ERROR_CODE = 'nonzero_exit' as const;

/** 日志前缀（一行 grep 就能捞出本模块的全部动作）。 */
export const PROCESS_DEATH_LOG_PREFIX = '[process-death-watchdog]';

// ============================================================================
// 进程绑定登记处（轮 ↔ 进程的一一对应）
// ============================================================================

/**
 * 一轮 spawn 与它拉起的那个进程的**绑定事实**。
 *
 * why 记退出码 / 信号：进程「消失」这件事本身只有一句人话（「它没了」），
 *   而「它是被 SIGKILL 打的」与「它自己退的」是两回事 ⇒ 能查到就带上，查不到就 null（**不编造**）。
 */
export interface ProcessTreeBinding {
  /** 主 CLI 进程的 pid（宿主可见 pid）。 */
  readonly pid: number;
  /**
   * 主 CLI 进程的**进程组 id**（拉起那一刻读的 /proc 事实）。
   *
   * why 需要它：主进程退出后，它的子孙会被 init 收养（ppid 变 1）⇒ **血缘链断了**，
   *   只按 ppid 找子孙就找不到「还活着的那部分树」⇒ 会把「主进程让位给子进程」的
   *   合法形态误判成死。进程组是那条**不断**的血缘（子进程默认继承父进程的组）。
   *
   * 口径：**只有 `pgrp === pid`（主进程自己是组长）时这个组检查才成立** ——
   *   否则那个组是**别人**的组（我们自己的组！）⇒ 拿它判活会永远判「活」⇒ 永远不判死。
   */
  readonly pgrp: number | null;
  /** 主 CLI 进程的退出码（知道就是知道；null = 没观察到退出 / 查不到）。 */
  readonly exitCode: number | null;
  /** 杀死它的信号名（如 SIGKILL；null = 不是信号死亡 / 查不到）。 */
  readonly exitSignal: string | null;
  /** 退出时刻（epoch ms；null = 没观察到退出）。 */
  readonly exitedAt: number | null;
}

/** 绑定登记处（token → 那一轮拉起的进程）。 */
export interface ProcessTreeRegistry {
  /** 拉起成功后登记：token → pid / 进程组。 */
  bind(token: string, pid: number, pgrp: number | null): void;
  /** 观察到退出细节时补记（退出码 / 信号 / 时刻）。 */
  recordExit(token: string, detail: CliExitDetail, at: number): void;
  /** 查这一轮的绑定事实（没绑上 ⇒ null = 判不了）。 */
  bindingOf(token: string): ProcessTreeBinding | null;
  /** 这一轮收尾时销号（防登记处无限增长 —— 见性能硬约束）。 */
  release(token: string): void;
}

/**
 * 造一个绑定登记处。
 *
 * why 是 Map 不是数组：token 唯一 ⇒ 天然去重；一轮一登记、一轮一销号 ⇒ 内存有界。
 */
export function createProcessTreeRegistry(): ProcessTreeRegistry {
  const bindings = new Map<string, ProcessTreeBinding>();
  return {
    bind: (token: string, pid: number, pgrp: number | null): void => {
      bindings.set(token, { pid, pgrp, exitCode: null, exitSignal: null, exitedAt: null });
    },
    recordExit: (token: string, detail: CliExitDetail, at: number): void => {
      const current = bindings.get(token);
      if (current === undefined) return;
      bindings.set(token, {
        pid: current.pid,
        pgrp: current.pgrp,
        exitCode: detail.code,
        exitSignal: detail.signal,
        exitedAt: at,
      });
    },
    bindingOf: (token: string): ProcessTreeBinding | null => bindings.get(token) ?? null,
    release: (token: string): void => {
      bindings.delete(token);
    },
  };
}

/**
 * 把进程工厂包一层：拉起成功后把 **pid 绑到本轮的 token 上**。
 *
 * why 包在工厂这一层（而不是让上层去猜）：传输层的事件流里没有 pid，
 *   而工厂是**唯一**知道「这一轮实际拉起了哪个进程」的地方（句柄的 `pid` 字段）。
 *
 * why 认 token 而不是「最近一个」：并发多轮时「最近一个」会串轮（见
 *   {@link PROCESS_DEATH_WATCH_TOKEN_ENV} 的注释）。
 *
 * 口径：**只登记成功拉起且带 pid 的句柄** —— 拉起即失败 / 桩句柄没 pid ⇒ 不登记
 *   ⇒ 那一轮「判不了」⇒ 本模块不动它（绝不猜）。
 */
export function wrapProcessFactoryWithTreeWatch(
  factory: ProcessFactory,
  registry: ProcessTreeRegistry,
  options: { readonly now?: () => number; readonly procRoot?: string } = {}
): ProcessFactory {
  const now = options.now ?? Date.now;
  const procRoot = options.procRoot ?? '/proc';
  return (command, args, spawnOptions) => {
    const handle = factory(command, args, spawnOptions);
    const token = spawnOptions.env?.[PROCESS_DEATH_WATCH_TOKEN_ENV];
    if (typeof token === 'string' && token.length > 0) {
      const pid = handle.pid;
      if (typeof pid === 'number' && pid > 0) {
        // 进程组（拉起这一刻读 —— 主进程一旦退出，血缘就断了，组 id 得先记住）。
        const stat = readProcStat(procRoot, pid);
        registry.bind(token, pid, stat === null ? null : stat.pgrp);
        // 退出细节（退出码 / 信号）是**增强**：拿不到不算失败（不编造）。
        const detail = handle.exitDetail;
        if (detail !== undefined) {
          void detail.then(
            (value) => registry.recordExit(token, value, now()),
            () => undefined
          );
        }
      }
    }
    return handle;
  };
}

// ============================================================================
// 进程树存活探测
// ============================================================================

/** 一次进程树探活的读数。 */
export interface ProcessTreeLiveness {
  /** 树根（主 CLI 进程）的 pid。 */
  readonly rootPid: number;
  /** 整棵树（根 + 已知子孙）此刻还有活的吗？ */
  readonly alive: boolean;
  /** 根自己还活着吗？（false = 根已退出 / 已成僵尸）。 */
  readonly rootAlive: boolean;
  /** 活着的成员数（根 + 已知子孙里还活着的）。 */
  readonly liveMembers: number;
  /** 已知成员总数（根 + 见过的子孙）—— 留证用。 */
  readonly knownMembers: number;
  /** 探测手段（留证：进程表 vs 信号探测）。 */
  readonly probeMethod: 'procfs' | 'signal0';
}

/** 进程树探针（注入口 —— 单测可换假实现）。 */
export type ProcessTreeProbe = (rootPid: number) => ProcessTreeLiveness;

/** 探针的构造参数。 */
export interface ProcessTreeWatchOptions {
  /** 伪 /proc 根（单测用；缺省 = 真 /proc）。 */
  readonly procRoot?: string;
  /**
   * 根的**进程组 id**（拉起那一刻读到的 /proc 事实）。
   *
   * why 必填：主进程退出后子孙被 init 收养 ⇒ 血缘（ppid 链）断了 ⇒ 只按 ppid 找子孙
   *   就找不到「还活着的那部分树」⇒ 会把「主进程让位给子进程」的合法形态误判成死。
   *   进程组是那条**不断**的血缘（子进程默认继承父进程的组）。
   */
  readonly pgrp?: number | null;
}

/**
 * 造一个**进程树**探活器（以某个 pid 为根）。
 *
 * 口径（逐条，why 都在注释里）：
 *   ① **树 = 根 + 它的子孙 + 它那一组还没退的人**；
 *   ② **僵尸不算活**（state === 'Z'）：僵尸只剩一条退出登记，进程本身已经没了
 *      （口径与 app 层 proc-fs 的 isProcessAlive 同源）；
 *   ③ **组检查只在「根自己是组长」时成立**（`pgrp === pid`）——
 *      否则那个组是**别人**的组（很可能是我们自己的组）⇒ 拿它判活会永远判「活」；
 *   ④ **根活着 ⇒ 树活着**（不必扫全表）：健康路径每拍只读一个 stat 文件
 *      （性能硬约束：不做无谓的全表扫描）。
 */
export function createProcessTreeWatch(
  rootPid: number,
  options: ProcessTreeWatchOptions = {}
): { probe: ProcessTreeProbe } {
  const procRoot = options.procRoot ?? '/proc';
  const pgrp = options.pgrp ?? null;
  /** 已知成员（根 + 见过的子孙 / 同组人）—— 防 reparent 后血缘断掉。 */
  const known = new Set<number>([rootPid]);

  const probe: ProcessTreeProbe = (pid: number): ProcessTreeLiveness => {
    const root = pid > 0 ? pid : rootPid;
    const rootStat = readProcStat(procRoot, root);
    const rootAlive = rootStat !== null && rootStat.state !== 'Z';
    if (rootAlive) {
      // 根活着 ⇒ 树活着（不必扫全表 —— 健康路径每拍只读一个 stat 文件）。
      return {
        rootPid: root,
        alive: true,
        rootAlive: true,
        liveMembers: 1,
        knownMembers: known.size,
        probeMethod: 'procfs',
      };
    }
    // 根没了 ⇒ 扫一遍进程表（此刻才付全表扫描的代价）：把「还在的树」点名出来。
    const table = readProcTable(procRoot);
    const children = new Map<number, number[]>();
    for (const entry of table.values()) {
      const list = children.get(entry.ppid);
      if (list === undefined) children.set(entry.ppid, [entry.pid]);
      else list.push(entry.pid);
    }
    // —— 后代（按 ppid 树逐层点名；根还活着时它们还在根名下）——
    const stack: number[] = [root];
    while (stack.length > 0) {
      const current = stack.pop() as number;
      for (const child of children.get(current) ?? []) {
        if (known.has(child)) continue;
        known.add(child);
        stack.push(child);
      }
    }
    // —— 同组但不是后代（主进程退出后被 init 收养、组还在的那种「让位」形态）——
    //   组 id 取「登记处记下的」优先；登记处没记到（拉起那一刻读不到 stat）⇒
    //   退回这一拍的根 stat（僵尸也读得到 stat ⇒ 组 id 仍在）。
    const group = pgrp ?? (rootStat !== null ? rootStat.pgrp : null);
    const groupIsOurs = group !== null && group === root;
    if (groupIsOurs) {
      for (const entry of table.values()) {
        if (entry.pid === root) continue;
        if (entry.pgrp === group) known.add(entry.pid);
      }
    }
    let liveMembers = 0;
    for (const member of known) {
      const stat = table.get(member);
      const alive = stat === undefined ? isProcessAlive(procRoot, member) : stat.state !== 'Z';
      if (alive) liveMembers += 1;
    }
    return {
      rootPid: root,
      alive: liveMembers > 0,
      rootAlive: false,
      liveMembers,
      knownMembers: known.size,
      probeMethod: 'procfs',
    };
  };

  return { probe };
}

// ============================================================================
// 护栏包装层
// ============================================================================

/** 护栏的构造参数（都可注入 ⇒ 单测不必真拉进程）。 */
export interface ProcessDeathWatchdogOptions {
  /** 轮 ↔ 进程的绑定登记处（与工厂包装共用同一个实例）。 */
  readonly registry: ProcessTreeRegistry;
  /** 日志口（缺省静默）。 */
  readonly logger?: (line: string) => void;
  /** 轮询间隔（ms；缺省 {@link PROCESS_DEATH_POLL_INTERVAL_MS}）。 */
  readonly pollIntervalMs?: number;
  /** 死亡确认窗（ms；缺省 {@link PROCESS_DEATH_CONFIRM_MS}）。 */
  readonly confirmMs?: number;
  /** 时钟（缺省 Date.now）。 */
  readonly now?: () => number;
  /** 伪 /proc 根（单测用）。 */
  readonly procRoot?: string;
  /** 探针注入口（缺省 = 生产实现；单测可换假实现）。 */
  readonly probe?: ProcessTreeProbe;
}

/**
 * 把一条 transport 包成「带进程树死亡检测 + `process_died` fail-fast」的 transport。
 *
 * 健康路径**逐字不变**：事件流原样上送；只有「树死且静默超过确认窗」才动手。
 */
export function wrapTransportWithProcessDeathWatchdog<T extends TaskTransportPort>(
  transport: T,
  options: ProcessDeathWatchdogOptions
): T {
  const log = options.logger ?? ((): void => {});
  const now = options.now ?? Date.now;
  const pollIntervalMs = Math.max(50, options.pollIntervalMs ?? PROCESS_DEATH_POLL_INTERVAL_MS);
  const confirmMs = Math.max(0, options.confirmMs ?? PROCESS_DEATH_CONFIRM_MS);

  const wrappedSpawn = (
    prompt: string,
    spawnOptions?: SpawnOptions
  ): AsyncIterable<TransportEvent> => ({
    async *[Symbol.asyncIterator](): AsyncIterator<TransportEvent> {
      const baseOptions = spawnOptions ?? {};
      /** 本轮的唯一 token（轮 ↔ 进程的一一对应凭据）。 */
      const token = randomUUID();
      /** 本轮的中止信号（判死时用它把这一轮收掉）。 */
      const controller = new AbortController();
      const upstream = baseOptions.signal ?? null;
      const onUpstreamAbort = (): void => controller.abort();
      if (upstream !== null) {
        if (upstream.aborted) controller.abort();
        else upstream.addEventListener('abort', onUpstreamAbort, { once: true });
      }

      /** 最近一次收到事件的时刻（「在途输出」的判据）。 */
      let lastEventAt = now();
      /** 树第一次被判死（消失）的时刻；null = 现在还活着。 */
      let deathObservedAt: number | null = null;
      /** 判死成立 ⇒ 终局由本模块改写。 */
      let judged = false;
      /** 传输层自己已经报了终局（那就不该由本模块抢话）。 */
      let terminalSeen = false;
      /** 本轮流内见过的最大 seq（合成终局事件时续上，避免 run 回执记 seq 断裂）。 */
      let lastSeq: number | null = null;
      /** 死前最后一条输出（进死亡来源链的 `lo` 段）。 */
      let lastOutputLine: string | null = null;
      /** 判死时的事实（留证）。 */
      let verdict: ProcessDiedVerdict | null = null;
      /** 探活器（懒建：拿到 pid 才有意义）。 */
      let watch: { probe: ProcessTreeProbe } | null = null;

      const timer = setInterval(() => {
        if (judged || terminalSeen) return;
        const binding = options.registry.bindingOf(token);
        if (binding === null) return; // 没绑上 pid ⇒ 判不了 ⇒ 不动
        if (watch === null) {
          watch = createProcessTreeWatch(binding.pid, {
            ...(options.procRoot !== undefined ? { procRoot: options.procRoot } : {}),
            pgrp: binding.pgrp,
          });
        }
        const liveness = options.probe
          ? options.probe(binding.pid)
          : (watch as { probe: ProcessTreeProbe }).probe(binding.pid);
        if (liveness.alive) {
          deathObservedAt = null; // 树又活了 ⇒ 前面的判死作废
          return;
        }
        const at = now();
        if (deathObservedAt === null) {
          deathObservedAt = at; // 第一次判死 ⇒ 起确认窗
          return;
        }
        // —— 在途输出判据：树死之后**还有事件到达** ⇒ 传输层还在收尾（尾部日志 / 取证）——
        //   此时不判死，把确认窗重新起算（避免「进程退出但还有尾部日志要写」被误伤）。
        if (lastEventAt > deathObservedAt) {
          deathObservedAt = at;
          return;
        }
        if (at - deathObservedAt < confirmMs) return;
        judged = true;
        verdict = {
          pid: binding.pid,
          vanishedAt: deathObservedAt,
          probeMethod: liveness.probeMethod,
          knownMembers: liveness.knownMembers,
          exitCode: binding.exitCode,
          exitSignal: binding.exitSignal,
          exitedAt: binding.exitedAt,
          lastOutputLine,
        };
        log(
          `${PROCESS_DEATH_LOG_PREFIX} 进程树消失（pid=${binding.pid}，消失时间=${new Date(
            deathObservedAt
          ).toISOString()}，探测方式=${liveness.probeMethod}）且确认窗 ${confirmMs}ms 内零输出` +
            ` —— 判死：死因分类 ${PROCESS_DIED_DEATH_CATEGORY}`
        );
        // 中止本轮（传输层走既有终止路径：killTree → 终局事件）。
        controller.abort();
      }, pollIntervalMs);
      // 定时器不吊住进程退出（守护进程语义：没有活儿时该退就退）。
      (timer as unknown as { unref?: () => void }).unref?.();

      try {
        for await (const event of transport.spawn(prompt, {
          ...baseOptions,
          signal: controller.signal,
          // 本轮 token（轮 ↔ 进程的一一对应凭据；子进程拿到它无害 —— 只是个随机串）。
          env: { ...(baseOptions.env ?? {}), [PROCESS_DEATH_WATCH_TOKEN_ENV]: token },
        })) {
          lastEventAt = now();
          if (typeof event.seq === 'number') lastSeq = event.seq;
          if (event.type === 'message' && typeof event.text === 'string') {
            lastOutputLine = event.text;
          }
          if (event.type === 'done' || event.type === 'error') {
            if (judged) continue; // 判死之后传输层报的终局（多半是「被人取消」）—— 交由本模块改写
            terminalSeen = true;
          }
          yield event;
        }
      } finally {
        clearInterval(timer);
        upstream?.removeEventListener('abort', onUpstreamAbort);
        options.registry.release(token);
      }

      if (judged && verdict !== null) {
        yield buildProcessDiedFailure({
          verdict,
          runId: baseOptions.runId,
          seq: lastSeq === null ? null : lastSeq + 1,
        });
      }
    },
  });

  // —— 只换 spawn；其余成员从原对象原样带过去（argv 合同与适配器能力逐字不变）——
  return Object.assign(
    Object.create(Object.getPrototypeOf(transport) as object) as Record<string, unknown>,
    transport as unknown as Record<string, unknown>,
    { spawn: wrappedSpawn }
  ) as unknown as T;
}

// ============================================================================
// 失败终局（死因 + 进程证据）
// ============================================================================

/** 判死的事实包（留证）。 */
export interface ProcessDiedVerdict {
  /** 主 CLI 进程的 pid。 */
  readonly pid: number;
  /** 树消失的时刻（epoch ms）。 */
  readonly vanishedAt: number;
  /** 探测手段。 */
  readonly probeMethod: 'procfs' | 'signal0';
  /** 已知成员数（根 + 见过的子孙）—— 留证。 */
  readonly knownMembers: number;
  /** 主进程的退出码（null = 没观察到 / 查不到）。 */
  readonly exitCode: number | null;
  /** 主进程的退出信号名（null = 没观察到 / 查不到）。 */
  readonly exitSignal: string | null;
  /** 主进程退出时刻（null = 没观察到）。 */
  readonly exitedAt: number | null;
  /** 死前最后一条输出（null = 一条都没有）。 */
  readonly lastOutputLine: string | null;
}

/**
 * 造 `process_died` 的终局事件（**主动判死**，不是被上游取消）。
 *
 * why 失败码走既有 `nonzero_exit`：传输层词表不许扩（跨层镜像契约）——
 *   任务级失败码仍由 task-engine 的前缀表反推（`CLI 异常退出：` → nonzero_exit），
 *   而**细分死因 `process_died` 走死亡来源链的 cat**（链是本单唯一能写的死因载体）。
 *
 * why 进程证据进 message（人话）而不是链：链有 200 码点预算且只序列化 `paths` 的**短码**
 *   （detail 不进链）⇒ pid / 消失时间 / 探测方式只能落在失败原因正文里（运维第一眼看到的地方）。
 */
export function buildProcessDiedFailure(input: {
  readonly verdict: ProcessDiedVerdict;
  readonly runId?: string | undefined;
  readonly seq: number | null;
}): TransportEvent {
  const { verdict } = input;
  const vanishedIso = new Date(verdict.vanishedAt).toISOString();
  const exitFacts =
    verdict.exitSignal !== null
      ? `信号=${verdict.exitSignal}`
      : verdict.exitCode !== null
        ? `退出码=${verdict.exitCode}`
        : '退出码=未知（进程消失时没观察到退出）';
  const message =
    `${PROCESS_DIED_FAILURE_PREFIX}：CLI 进程树已全部消失` +
    `（pid=${verdict.pid}，消失时间=${vanishedIso}，探测方式=${verdict.probeMethod}；${exitFacts}；` +
    `已知成员=${verdict.knownMembers}）—— 死因分类 ${PROCESS_DIED_DEATH_CATEGORY}`;
  return {
    type: 'error',
    code: PROCESS_DIED_ERROR_CODE,
    message,
    deathChain: buildProcessDiedChain(verdict),
    phase: 'running',
    ...(input.runId !== undefined ? { runId: input.runId } : {}),
    ...(input.seq !== null ? { seq: input.seq } : {}),
  };
}

/**
 * 造**死亡来源链**（走既有结构与既有格式化器 —— runtime 的 formatDeathSourceChain）。
 *
 * why 链上的 `cat` 是 `process_died`：合同要的「死因分类」就是链上的这一格。
 * why 自己造而不复用 runtime 那条链：那条链记的是「谁杀的」（信号 / 发送方 / 计时器账本），
 *   本模块的判死事实是「**整棵树消失了**」—— 字段口径照旧（exit / cat / at / sig / name /
 *   paths / timers），但**不编造**任何没查到的字段（发送方 / 路径证据一律留空）。
 */
function buildProcessDiedChain(verdict: ProcessDiedVerdict): string {
  const signalNumber =
    verdict.exitSignal !== null ? osConstants.signals[verdict.exitSignal as NodeJS.Signals] : undefined;
  const chain: DeathSourceChain = {
    deathCategory: PROCESS_DIED_DEATH_CATEGORY as unknown as DeathCategory,
    at: verdict.vanishedAt,
    lastOutputEvent: verdict.lastOutputLine,
    signal: verdict.exitSignal,
    signalNumber: typeof signalNumber === 'number' ? signalNumber : null,
    exitCode: verdict.exitCode,
    // 「谁杀的」本模块查不到（不是我们动的）⇒ 如实留空，不编造。
    senderPid: null,
    senderName: null,
    senderVia: null,
    paths: [
      {
        path: 'driver',
        hit: true,
        code: 'hit',
        detail:
          `进程树已消失：pid=${verdict.pid}，消失时间=${new Date(verdict.vanishedAt).toISOString()}` +
          `，探测方式=${verdict.probeMethod}，已知成员=${verdict.knownMembers}`,
      },
      { path: 'journal', hit: false, code: 'na', detail: '未查（本判据是进程表探测，不查 journal）' },
      { path: 'dmesg', hit: false, code: 'na', detail: '未查（本判据是进程表探测，不查 dmesg）' },
      { path: 'cgroup', hit: false, code: 'na', detail: '未查（本判据是进程表探测，不查 cgroup）' },
      { path: 'audit', hit: false, code: 'na', detail: '未查（本判据是进程表探测，不查 audit）' },
    ],
    timers: {
      // 本模块不碰任何计时器 ⇒ 如实留「未武装 / 未触发」，不编造。
      idleArmed: false,
      idleFired: false,
      idleWindowMs: null,
      silenceMs: null,
      wallClockArmed: false,
      wallClockFired: false,
      callArmed: false,
      callFired: false,
      terminateReason: PROCESS_DIED_DEATH_CATEGORY,
    },
  };
  return formatDeathSourceChain(chain);
}

// ============================================================================
// 判死后停执行体（失联判死收尾 · 需求②：判死后进程真停 + 留痕）
// ============================================================================

/** 日志前缀（一行 grep 就能捞出判死收尾的全部动作；与 boot 此前的留痕前缀逐字一致）。 */
export const VERDICT_STOP_LOG_PREFIX = '[lost-contact-verdict]';

/** 等进程退出的缺省预算（ms）—— 与 runtime 的「TERM → 2s KILL 兜底 → 收割轮询」上界同量级。 */
export const VERDICT_STOP_WAIT_TIMEOUT_MS_DEFAULT = 10_000;
/** 等进程退出的缺省轮询间隔（ms）。 */
export const VERDICT_STOP_WAIT_POLL_MS_DEFAULT = 200;

/** 等进程退出的注入参数（与执行环 `waitForProcessExitAfterVerdict` 的入参同形）。 */
export interface VerdictStopWaitOptions {
  readonly timeoutMs?: number;
  readonly pollIntervalMs?: number;
}

/**
 * 停执行体只认执行环上的两个窄口（都可选：宿主没接 ⇒ 如实留痕，**不假装停了**）。
 *
 * why 是结构类型而不是直接引 `TaskService`：执行环类型带几十个口，本节点只用两个；
 * 组合根把 `service.taskService` 整个递进来即可（结构兼容），单测拿两函数的替身就够。
 */
export interface VerdictStopExecutionPort {
  /** 受理一次中止（abort ⇒ transport 杀整棵进程树）；没有现场 ⇒ `ok:false`。 */
  readonly terminateExecutionAfterVerdict?: (
    taskId: string,
    reason: string
  ) => Promise<TaskExecutionAbortOutcome>;
  /** 按主进程 pid 轮询 proc 事实，等它退出或到预算（到界仍活着 ⇒ `exited:false`）。 */
  readonly waitForProcessExitAfterVerdict?: (
    taskId: string,
    options?: VerdictStopWaitOptions
  ) => Promise<TaskExecutionVerdictOutcome>;
}

/** 判死收尾节点的构造参数。 */
export interface VerdictExecutionStopperOptions {
  /**
   * 执行环端口的**惰性读口**（boot 里 service 先建、本节点后装 ⇒ 调用时再取；null = 没有执行环）。
   * why 惰性：判死发生在运行期任意一拍，端口此刻在不在以调用时为准，不以装配时为准。
   */
  readonly executionPort: () => VerdictStopExecutionPort | null;
  /** 日志口（留痕面；缺省静默）。 */
  readonly logger?: (line: string) => void;
  /** 等进程退出的预算（ms；缺省 {@link VERDICT_STOP_WAIT_TIMEOUT_MS_DEFAULT}）。 */
  readonly waitTimeoutMs?: number;
  /** 等进程退出的轮询间隔（ms；缺省 {@link VERDICT_STOP_WAIT_POLL_MS_DEFAULT}）。 */
  readonly waitPollIntervalMs?: number;
}

/** 判死收尾节点：`(taskId, reason)` 进来，中止 + 等退出 + 留痕出去（不抛、不挡调用方）。 */
export type VerdictExecutionStopper = (taskId: string, reason: string) => void;

/** 统一错误描述（Error / 字符串 / 其它都收成一行可读文本）。 */
function describeVerdictStopError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 造判死收尾节点：**判死落 failed 之后**把执行体进程真的停掉，并把「停没停掉」如实留痕。
 *
 * ============ 事故形状 ============
 * task_1798406627999_3：宣判 idle_timeout 后 worker 进程没被停（又跑了 2.5 分钟完成提交）
 *   ⇒ 宣判时快照 ≠ 最终工作区，且「判死」与「进程还在跑」并存。
 *   根因：处置节点只落终态（core 写面），执行体进程在 transport 手里 —— 没人去停。
 *
 * ============ 怎么做（三步，全部异步、不挡直投路径）============
 *   ① `terminateExecutionAfterVerdict`：只动执行现场的 AbortController ⇒ runtime 杀整棵树
 *      （TERM → 有界 KILL 兜底 → 收割器逐个点名），**不落终态、不改分类码**（终态已由判死面落下）；
 *   ② `waitForProcessExitAfterVerdict`：按 proc 事实（kill(pid,0) 轮询）确认退出，有界等待；
 *   ③ 留痕一行（前缀 {@link VERDICT_STOP_LOG_PREFIX}），措辞按回执三分支分开：
 *      - 等到了 ⇒ 「已退出」；
 *      - pid 没观测到 ⇒ 「无从确认」（**不说成「仍在写入」**—— 那是编造）；
 *      - 到界仍活着 ⇒ 「宣判后仍有写入」—— **进程残留场景**，WIP 按最终工作区留、不伪造已停。
 *
 * WIP 快照**不在这里落**：abort 后的终局 error 事件由执行环既有失败链接管 —— 那条链先
 *   `settleTaskWorkspace`（按**最终工作区**落 WIP）再 `manager.failTask`（对已终态任务返回
 *   null，历史不改写）。本节点只负责「让进程停」+「把结果说清楚」。
 *
 * 禁止事项：不抛（判死终态已落地，收尾失败不改裁决）；不假装停了（没有执行环 / 没有现场 /
 *   等不到退出 ⇒ 三种都如实留痕）。
 *
 * @since task_1798442887934_48（从 boot.ts 的内联闭包收进本文件；日志前缀逐字不变）
 */
export function createVerdictExecutionStopper(
  options: VerdictExecutionStopperOptions
): VerdictExecutionStopper {
  const log = options.logger ?? ((): void => undefined);
  const waitTimeoutMs = Math.max(0, options.waitTimeoutMs ?? VERDICT_STOP_WAIT_TIMEOUT_MS_DEFAULT);
  const waitPollIntervalMs = Math.max(
    20,
    options.waitPollIntervalMs ?? VERDICT_STOP_WAIT_POLL_MS_DEFAULT
  );
  const prefix = `${VERDICT_STOP_LOG_PREFIX} 任务`;
  return (taskId: string, reason: string): void => {
    void (async (): Promise<void> => {
      const port = options.executionPort();
      const terminate = port?.terminateExecutionAfterVerdict;
      if (!terminate) {
        // 没有执行环 / 没接这个口 ⇒ 无从停执行体 ⇒ 如实留痕，不假装停了。
        log(`${prefix} ${taskId}：本进程没有执行环端口，无从停执行体——不假装停了`);
        return;
      }
      const aborted = await terminate(taskId, `失联判死收尾：${reason}`);
      if (!aborted.ok) {
        // 没有执行现场（已收尾 / 本进程没接过这单）⇒ 如实留痕，不假装停了。
        log(`${prefix} ${taskId}：${aborted.detail}`);
        return;
      }
      const waitForExit = port.waitForProcessExitAfterVerdict;
      const head = `${prefix} ${taskId}：判死停执行体（pid=${String(aborted.pid)}）`;
      if (!waitForExit) {
        // 宿主没接等待口 ⇒ 中止已受理，退出与否无从确认（不说成「已停」）。
        log(`${head}—— 中止已受理；本进程没有等退出端口，退出与否无从确认（不伪造已停）`);
        return;
      }
      const wait = await waitForExit(taskId, {
        timeoutMs: waitTimeoutMs,
        pollIntervalMs: waitPollIntervalMs,
      });
      if (wait.exited) {
        log(`${head}—— ${wait.detail}`);
        return;
      }
      // 留痕措辞按「为什么没确认」分开：pid 没观测到 ≠ 宣判后仍在写入（后者才是残留证据）。
      const tail =
        wait.pid === null
          ? '；未观测到主进程 pid，退出与否无从确认——按最终工作区留 WIP（失败收尾链照常跑，不伪造已停）'
          : '；宣判后仍有写入，按最终工作区留 WIP（失败收尾链照常跑，不伪造已停）';
      log(`${head}—— ${wait.detail}${tail}`);
    })().catch((error: unknown) => {
      log(
        `${prefix} ${taskId}：判死收尾异常（判死终态已落地，不影响裁决）：${describeVerdictStopError(error)}`
      );
    });
  };
}
