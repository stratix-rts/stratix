/**
 * 文件职责：**openclaw 型执行体的「受理段（provision）快速失败」护栏**（网关侧装配层）。
 *
 * ============ 事故与反转：为什么本护栏的关键判据是「三信号」而不是「零事件」 ============
 * 事故（2026-12-27 两起，reports/weak-model/2026-12-27.md 样本 1 / 2）：
 *   - task_1798370188483_4 / task_1798371153497_8：openclaw 通道任务被按
 *     「accepted 后零事件 = provision 挂起」判死（前者空闲看门狗 + probe-dispatch 双重判死，
 *     后者 driver 层撤单重派）。
 *   **反转（本单开工前的只读取证，openclaw 状态库 audit_events）**：两个会话**根本没挂** ——
 *     - `agent:main:explicit:670e32a2-…`（_4 的本轮独占会话）：19:16:34–19:31:59
 *       **190 条事件、94 次工具动作（exec 58 / read 26 / edit 7 / write 3）+ 93 次成功**，
 *       最后一条工具动作在 kill 前 23s；工作区遗留 51KB 未提交 diff；
 *     - `agent:main:explicit:ae380e3d-…`（_8 的本轮独占会话）：19:32:38–19:33:27
 *       **24 条事件、12 次 exec 全部 succeeded**，最后一条在撤单前 1s。
 *     Stratix 侧的传输流之所以「零事件」，是因为 openclaw 网关形态是**缓冲通道**
 *     （stdout 到进程退出才吐，事件不上报）⇒ 「受理后静默」是这条通道的**健康形态**，
 *     不等于 provision 挂起。判死依据「零事件」在证据层面就不成立 ——
 *     这是 12-26 误杀（task_1798268852485_80）的同根因重演。
 *
 * ============ 本模块只做这一件事 ============
 *   受理段（本轮 spawn 拉起后、首个非 accepted 事件前）装一个**短截止窗口**；
 *   到点**不凭零事件动手**，先读**三路产出证据**：
 *     ① 工作区新提交（HEAD 前移）/ ② 工作区未提交改动 / ③ 会话事件流推进；
 *   三路**皆零且皆可读**（readable）才判挂起 ⇒ 中止本轮 ⇒ 合成
 *   `error{code:'idle_timeout'}` 主动 fail-fast（死亡来源链 cat=`provision_timeout`）；
 *   任一信号命中 ⇒ 解除计时，流逐条透传（健康路径零回归）。
 *
 * ============ 为什么不在判据里只看传输流 ============
 *   缓冲通道的健康 run 本来就是 accepted 后静默到退出（5–40 分钟正常，真机基线）。
 *   「零输出事件」只是**判死的必要条件**（挂起必然零事件），不是充分条件 ——
 *   充分条件要靠工作区与会话事件流这两路**通道外的旁证**补齐（mrt 三信号的子集口径）。
 *   探针读不到（readable=false）⇒ 判不了 ⇒ **不杀**（宁可不杀，也不冤杀健康任务 ——
 *   mrt 的原文纪律：把「读不到」说成「零产出」是撒谎）。
 *
 * ============ 与既有两道防线的分工（不重复杀，不互相代管）============
 *   - model-request-timeout（mrt）：**请求级**窗口（180s / 车道画像），管「首个模型请求
 *     之后的每一段静默」，判据 = 同一套三信号。它**不专门管受理段**（本轮首次武装计时
 *     从 spawn 调用起算，语义与 mrt 重叠；网关形态窗口更短，exec 形态用 300s 冷启动窗，解封时刻不同 —— 见下）；
 *   - 本模块（provision-timeout）：**受理段**窗口（普通缺省 120s；OpenClaw exec 缺省 300s），
 *     首个非 accepted 事件或任一拍产出证据命中即永久解封；后续静默交回运行期护栏；
 *   - m19（probe-dispatch + disposition）：**分钟级**空闲兜底（10 分钟零事件判死 + 自动落
 *     failed），只看传输流、不接探针 —— 它是最后兜底，不是判活依据。
 *   判死口径同源（前缀 `空闲超时：` ⇒ 引擎 idle_timeout 分类码 ⇒ 既有改道链承接）。
 *
 * ============ 禁止事项 ============
 *   1. 不扩传输层词表（`TransportErrorCode` 不许加成员 —— 跨层镜像契约）；
 *      失败码走既有 `idle_timeout`（`taskErrorText` 自动产出 `空闲超时：` 前缀首句），
 *      **细分死因走死亡来源链的 cat**（自由字符串载荷，下游 boot-crash 只认
 *      crash_exit / spawn_failed / quota_death ⇒ 新值安全）；
 *   2. 健康路径零回归：事件流逐条原样上送，本模块只在「到点且三信号皆零」时才动手；
 *   3. 不碰看门狗周期与判死契约（idle 窗口 / 豁免预算 / 死因分类点一律不动）；
 *   4. 预热 ping **天然不在武装范围**（ping spawn 不带工作区 ⇒ armed=false ⇒ 零行为变更）。
 *
 * @since task_1798385895055_1（mission · openclaw 执行体 provision 超时快速失败）
 */

import { spawnSync } from 'child_process';

import { classifySessionEventLiveness } from '../../app/services/cli-transport/liveness-probe';
import { formatDeathSourceChain, type DeathCategory, type DeathSourceChain } from '../../app/services/cli-transport/runtime';
import { createSessionEventLivenessProbe } from '../../app/services/cli-transport/session-event-liveness';
import type {
  SessionEventLivenessProbe,
  SpawnOptions,
  TaskWorkspaceSegment,
  TransportEvent,
  WorkspaceGitActivityProbe,
} from '../../app/services/cli-transport/transport';
import { createWorkspaceGitActivityProbe, isSameCommit } from '../../app/services/cli-transport/workspace-git-activity';
import type { TaskTransportPort } from '../../app/services/task-service';
import type { AgentKind } from '../../core/types';

// ============================================================================
// 词表与常量
// ============================================================================

/**
 * **受理段快速失败的缺省窗口**（ms）。
 *
 * why 是 120s：受理段的合法耗时 = CLI 冷启动 + 会话挂载（真机基线 30–40s）；
 *   120s 对它有 3–4 倍余量，而真挂起形态是「几十分钟零产出」⇒ 两者分得开。
 *   同时**短于 mrt 的 180s**：provision 段先到期先裁决，与请求级窗口不重叠
 *   （mrt 每拍判活 ⇒ 即便两道都武装着，真挂起也是本模块先动手）。
 */
export const PROVISION_TIMEOUT_DEFAULT_MS = 120_000;

/**
 * OpenClaw 嵌入式 exec 形态的**受理段缺省窗口**（ms）。
 *
 * B06a R4 的两个真实探针在 120s 窗内均遭 provision_timeout；仅把探针窗口改为 300s 后，
 * 探针 A completed、usage 正常，探针 B 取消与清零正常，后续 R5 四项全绿。真实模型冷启动、
 * 冷编译与首次工具调用因此统一使用这条既有探针验证过的有限窗口；任务显式值仍优先。
 * 本常量只由 `options.adapterOptions.exec === true` 的 OpenClaw 装配分支引用，网关形态、
 * 其它执行体与普通任务继续使用 {@link PROVISION_TIMEOUT_DEFAULT_MS}。
 */
export const OPENCLAW_EXEC_PROVISION_TIMEOUT_DEFAULT_MS = 300_000;

/**
 * **死因分类**（死亡来源链的 `cat`）。
 *
 * why 不走 app 层的 `DeathCategory` 联合类型：那个词表住在
 *   src/app/services/cli-transport/runtime.ts，**不在本单写域** ⇒ 越界改它就是写范围违规。
 *   链的 `cat` 是**字符串载荷**（一行 JSON 里的一个键），下游按字符串读：
 *   唯一解析它的地方（packages/task-engine 的 boot-crash）只认 crash_exit / spawn_failed /
 *   quota_death 三个值，其余一律「不是启动崩溃」⇒ 新分类既不会被误认成别的死因，
 *   也不会被误判成启动崩溃（本来就不是）。
 */
export const PROVISION_TIMEOUT_DEATH_CATEGORY = 'provision_timeout';

/**
 * 失败原因的人话前缀（错误文案首句）。
 *
 * why 详写「受理后未产出」而不是只写「空闲超时」：任务面拿到的首句要能**区分**
 *   「provision 段挂死」与「跑到一半空闲超时」—— 两者改道策略同为 reassign，
 *   但复盘时死因位置不同（前者是执行体根本没开始干活，后者是干到一半断了）。
 *   引擎分类码不受影响：前缀表按首句 `空闲超时：` 反推（taskErrorText 的产出口径）。
 */
export const PROVISION_TIMEOUT_FAILURE_PREFIX = '执行体受理后未产出（provision 超时）';

/** 日志前缀（一行 grep 就能捞出本模块的全部动作）。 */
export const PROVISION_TIMEOUT_LOG_PREFIX = '[provision-timeout]';

// ============================================================================
// 端口与参数
// ============================================================================

/**
 * **工作区脏状态读口**（与 mrt 同款事实源；读不到 ⇒ null）。
 *
 * what：跑一次 `git status --porcelain`（**只读**，不写工作区、不碰索引）⇒ 有没有未提交改动。
 * why 需要它：openclaw 网关形态是缓冲通道 ⇒ 零输出事件是健康形态；
 *   worker 一动文件（哪怕还没提交）就是「在干活」的通道外旁证
 *   （真机实证：_4 的会话干了 94 次工具动作，工作区遗留 51KB 未提交 diff）。
 * why 探不到就交 null（不猜）：调用方据此判「证据不可读 ⇒ 不判超时」（宁可不杀，也不冤杀）。
 */
export type WorkspaceDirtyProbe = (input: {
  readonly workspacePath: string;
}) => string | null;

/** 包装层的参数（都可注入 ⇒ 单测不必碰真仓 / 真进程）。 */
export interface ProvisionTimeoutWrapOptions {
  /** 日志口（缺省静默）。 */
  readonly logger?: (line: string) => void;
  /** 受理段窗口（ms；缺省 {@link PROVISION_TIMEOUT_DEFAULT_MS}）。 */
  readonly timeoutMs?: number;
  /** 时钟（缺省 Date.now）。 */
  readonly now?: () => number;
  /** 工作区提交活性探针（缺省 = 生产实现，只读 `git rev-parse HEAD`）。 */
  readonly workspaceGitActivityProbe?: WorkspaceGitActivityProbe;
  /** 工作区脏状态读口（缺省 = 生产实现，只读 `git status --porcelain`）。 */
  readonly workspaceDirtyProbe?: WorkspaceDirtyProbe;
  /** 会话事件流探活口（缺省 = 生产实现；只在有独占会话 id 时才有得读）。 */
  readonly sessionEventLivenessProbe?: SessionEventLivenessProbe;
  /** 执行的 agent 种类（缺省 openclaw —— 本模块只服务 openclaw 型执行体）。 */
  readonly agentKind?: AgentKind;
}

// ============================================================================
// 公开出口
// ============================================================================

/**
 * 这个模块的护栏**只管 openclaw 型执行体**。
 *
 * why 是一张显式的白名单而不是「除某几个之外都算」：新加一种 CLI 时，
 *   默认行为必须是「不装护栏」（逐字节不变），要装得有人显式把它列进来。
 *   （本单要修的形态是 openclaw 网关形态特有的「缓冲通道 + 事件不上报」；
 *   流式通道首事件即产出，受理段静默没有歧义，不需要这层护栏。）
 */
export function provisionTimeoutAppliesTo(kind: AgentKind): boolean {
  return kind === 'openclaw';
}

/**
 * 把一条 transport 包成「带受理段快速失败」的 transport。
 *
 * @param transport 被包的 transport（生产 = 组合根已包过 mrt 的产物；测试打桩）。
 * @param options 参数（都可注入 ⇒ 单测不必碰真实进程）。
 */
export function wrapProvisionTimeoutTransport<T extends TaskTransportPort>(
  transport: T,
  options: ProvisionTimeoutWrapOptions = {},
): T {
  const log = options.logger ?? ((): void => {});
  const now = options.now ?? Date.now;
  const windowMs = options.timeoutMs ?? PROVISION_TIMEOUT_DEFAULT_MS;
  const gitProbe = options.workspaceGitActivityProbe ?? createWorkspaceGitActivityProbe();
  const dirtyProbe = options.workspaceDirtyProbe ?? defaultWorkspaceDirtyProbe;
  const sessionProbe = options.sessionEventLivenessProbe ?? createSessionEventLivenessProbe();
  const agentKind = options.agentKind ?? 'openclaw';

  const wrappedSpawn = (
    prompt: string,
    spawnOptions?: SpawnOptions,
  ): AsyncIterable<TransportEvent> => ({
    async *[Symbol.asyncIterator](): AsyncIterator<TransportEvent> {
      const options0 = spawnOptions ?? {};
      /** 本轮是否带挂载工作区（没有 ⇒ 没有活性证据 ⇒ 不装护栏）。
       *  预热 ping 的 spawn 不带工作区（lane-warmup.ts 的合同口径）⇒ 天然不在武装范围。 */
      const workspace = options0.workspace ?? null;
      const guarded = workspace !== null;
      // —— per-task 受理段窗口（@since task_1798591680085_7）——
      //   任务合同 provision_timeout_ms 经 executionOptionsFor 展开进本轮 spawn options
      //   （SpawnOptions.provisionTimeoutMs）；显式给了正整数就优先于包装级 options.timeoutMs
      //   （普通缺省 120000ms；exec 由工厂传入 300000ms）—— 包装是**工厂级**的（每 kind 包一次），包装点拿不到任务，
      //   per-task 值只有逐轮的 spawn options 带得进来（mrt 车道画像经 options0 取窗口同款风格）。
      //   why 正整数门槛：0 / 负数 / 非有限没有「窗口」语义（0 会把计时器变成全速空转），
      //   按缺省口径回落 —— 不抛错、不打断派单链（可选整数的既有守门风格）。
      const roundWindowMs =
        typeof options0.provisionTimeoutMs === 'number' &&
        Number.isFinite(options0.provisionTimeoutMs) &&
        options0.provisionTimeoutMs > 0
          ? options0.provisionTimeoutMs
          : windowMs;
      const startedAt = now();

      const controller = new AbortController();
      const upstream = options0.signal ?? null;
      const onUpstreamAbort = (): void => controller.abort();
      if (upstream !== null) {
        if (upstream.aborted) controller.abort();
        else upstream.addEventListener('abort', onUpstreamAbort, { once: true });
      }

      /**
       * **本轮实际用的独占会话 id** —— 口径照抄 mrt（@since task_1798275970352_96 的真机事故）：
       *   `options0.sessionId` 是**调用方给的那份**（普通首发 = null），而真正跑起来的
       *   那条会话是 openclaw adapter 的 `prepare` **自己种的 uuid** ⇒ 生效的那份只有
       *   传输层知道（`SpawnOptions.onLaunchSessionId` 回执）。
       *   拿调用方那份查会话事件流 ⇒ 查不到本轮的活跃事件 ⇒ 健康 worker 被判零产出（真机误杀）。
       */
      let launchSessionId: string | null =
        typeof options0.sessionId === 'string' && options0.sessionId.length > 0
          ? options0.sessionId
          : null;
      /** 回执到过了吗（`null` 既可能是「本轮确定没有独占会话」，也可能是「还没知道」——两者要分得开）。 */
      let launchSessionIdReported = false;
      /** 首个非 accepted 事件或任一拍产出证据命中后，本轮永久解除 provision 计时。 */
      let provisionReleased = false;
      /** 截止时刻到点（= 本轮被本护栏判成「受理段挂起」）。 */
      let timedOut = false;
      /** 证据读不到（探针坏了）—— 记一笔，别把「读不到」说成「零产出」。 */
      let evidenceUnreadable = false;
      /** 本轮流内见过的最大 seq（合成终局事件时续上，避免 run 回执记 seq 断裂）。 */
      let lastSeq: number | null = null;

      /** 截止计时器（armed 后每 windowMs 判一次「有没有产出」）。 */
      let deadlineTimer: ReturnType<typeof setInterval> | undefined;

      /** 首次确认真实产出即永久解封；后续静默交回运行期超时护栏。 */
      const releaseProvision = (): void => {
        provisionReleased = true;
        if (deadlineTimer !== undefined) {
          clearInterval(deadlineTimer);
          deadlineTimer = undefined;
        }
      };

      /**
       * 截止时刻的裁决：**三信号皆零才判挂起**。
       *
       * 解封前每拍都读当前证据；任一拍确认真实产出就永久停表。
       * 证据不可读只顺延当前拍，不等于产出，也不解除后续裁决。
       */
      const onDeadline = (): void => {
        if (provisionReleased) return;
        // 本拍的读数（读不到就是读不到，不留上一拍的旧账）。
        evidenceUnreadable = false;
        const evidence = readProductionEvidence({
          workspace,
          agentKind,
          cwd: options0.cwd ?? null,
          launchSessionId,
          launchSessionIdReported,
          sinceMs: startedAt,
          nowMs: now(),
          freshnessWindowMs: roundWindowMs,
          gitProbe,
          dirtyProbe,
          sessionProbe,
        });
        if (!evidence.readable) {
          evidenceUnreadable = true;
          return;
        }
        if (evidence.produced) {
          releaseProvision();
          return;
        }
        timedOut = true;
        // 判死一次就够了 ⇒ 停表（否则 abort 之后的每一拍都重复记同一条超时日志）。
        if (deadlineTimer !== undefined) {
          clearInterval(deadlineTimer);
          deadlineTimer = undefined;
        }
        log(
          `${PROVISION_TIMEOUT_LOG_PREFIX} timeout kind=${agentKind} window=${roundWindowMs}ms ` +
            `—— 受理后零产出（${evidence.details.join('；')}）⇒ 中止本轮进程树`
        );
        controller.abort();
      };

      deadlineTimer = guarded ? setInterval(onDeadline, roundWindowMs) : undefined;

      try {
        for await (const event of transport.spawn(prompt, {
          ...options0,
          signal: controller.signal,
          // —— 独占会话 id 回执（口径照抄 mrt，见上）——
          onLaunchSessionId: (sessionId: string | null): void => {
            launchSessionIdReported = true;
            launchSessionId = sessionId;
            const upstreamHook = options0.onLaunchSessionId;
            if (upstreamHook !== undefined) {
              try {
                upstreamHook(sessionId);
              } catch {
                /* 调用方的钩子抛错不许带崩本护栏 */
              }
            }
          },
        })) {
          if (event.type !== 'accepted') releaseProvision();
          if (typeof event.seq === 'number') lastSeq = event.seq;
          if (timedOut && (event.type === 'error' || event.type === 'done')) {
            // 到点之后这一轮的终局事件（abort 造成的 error / 退出码 143 的 done）**不上送** ——
            //   它们说的是「被人取消 / 进程自己退了」，而真相是「受理段挂起」⇒
            //   由本模块改写成受理段超时终局（上送一个带死亡来源链的 error）。
            continue;
          }
          yield event;
        }
      } finally {
        if (deadlineTimer !== undefined) clearInterval(deadlineTimer);
        upstream?.removeEventListener('abort', onUpstreamAbort);
      }

      if (!timedOut) {
        // —— 正常收场（成功 / 上游报错 / 被取消）⇒ 事件已逐条上送 ⇒ 收工 ——
        return;
      }

      // —— 到点：这一轮被本护栏判成「受理段挂起」⇒ 主动 fail-fast（不重试：重试的是
      //    同一条 prompt，受理段挂起大概率是端点 / 执行体病了，重派改道比原地重试对）——
      yield buildTimeoutFailure({
        windowMs: roundWindowMs,
        reason: '受理段零产出（输出事件 / 工作区变更 / 会话事件推进 三信号皆无）⇒ 判 provision 挂起',
        at: now(),
        evidenceUnreadable,
        runId: options0.runId,
        seq: lastSeq === null ? null : lastSeq + 1,
      });
    },
  });

  // —— 只换 spawn；其余成员从原对象原样带过去（argv 合同与适配器能力逐字不变）——
  return Object.assign(
    Object.create(Object.getPrototypeOf(transport) as object) as Record<string, unknown>,
    transport as unknown as Record<string, unknown>,
    { spawn: wrappedSpawn },
  ) as unknown as T;
}

// ============================================================================
// 内部：产出证据
// ============================================================================

/** 一轮裁决的产出证据。 */
interface ProductionEvidence {
  /** 判到了「有产出」（⇒ 不是挂起）。 */
  readonly produced: boolean;
  /** 证据读得到吗（读不到 ⇒ 判不了 ⇒ 不杀）。 */
  readonly readable: boolean;
  /** 人话明细（进日志）。 */
  readonly details: readonly string[];
}

/**
 * 读一轮的**产出证据**（三信号，口径与 mrt 同源 —— 缺会话流一级时降级为两路）：
 *   ① 工作区新提交（HEAD 前移）；
 *   ② 工作区有未提交改动（worker 在改文件）；
 *   ③ 会话事件流推进（只在有独占会话 id 时才有得读）。
 *
 * why 「读不到 ⇒ 不判超时」：本护栏是**新增的杀**—— 探针坏了还照杀，等于把
 *   「读不到」说成「零产出」（撒谎），健康任务会被冤杀（12-27 两起反转实证）⇒
 *   证据不可读时**不杀**。
 */
function readProductionEvidence(input: {
  readonly workspace: TaskWorkspaceSegment | null;
  readonly agentKind: AgentKind;
  readonly cwd: string | null;
  readonly launchSessionId: string | null;
  readonly launchSessionIdReported: boolean;
  readonly sinceMs: number;
  readonly nowMs: number;
  readonly freshnessWindowMs: number;
  readonly gitProbe: WorkspaceGitActivityProbe;
  readonly dirtyProbe: WorkspaceDirtyProbe;
  readonly sessionProbe: SessionEventLivenessProbe;
}): ProductionEvidence {
  const details: string[] = [];
  let produced = false;
  let readable = false;

  const workspace = input.workspace;
  if (workspace !== null) {
    // —— ① 工作区新提交 ——
    try {
      const activity = input.gitProbe({
        workspacePath: workspace.path,
        baseline: workspace.baseCommit,
      });
      if (activity !== null) {
        readable = true;
        if (activity.hasNewCommit && !isSameCommit(activity.head, activity.baseline)) {
          produced = true;
          details.push(`工作区有新提交（head ${activity.head} ≠ 基点 ${activity.baseline}）`);
        }
      }
    } catch {
      /* 探针抛错 ⇒ 当探不到（下面统一按「读不到」处理） */
    }
    // —— ② 工作区有未提交改动（worker 在改文件）——
    try {
      const dirty = input.dirtyProbe({ workspacePath: workspace.path });
      if (dirty !== null) {
        readable = true;
        if (dirty.trim().length > 0) {
          produced = true;
          details.push('工作区有未提交改动（worker 在动文件）');
        }
      }
    } catch {
      /* 同上 */
    }
  }

  // —— ③ 会话事件流推进（只在有独占会话 id 时才有得读）——
  //   why 查的是**生效的**那份会话 id（`launchSessionId`）：调用方给的那份可能是 null，
  //   真正在跑的那条会话是 adapter 的 prepare 种出来的 uuid —— 查错 id ⇒ 这一级查不到
  //   本轮的活跃事件 ⇒ 把健康 worker 判成零产出（真机事故 task_1798268852485_80）。
  if (input.launchSessionId !== null) {
    try {
      const tier = classifySessionEventLiveness(
        input.sessionProbe({
          kind: input.agentKind,
          cwd: input.cwd ?? undefined,
          sessionId: input.launchSessionId,
          launchSessionId: input.launchSessionId,
          sinceMs: input.sinceMs,
          freshnessWindowMs: input.freshnessWindowMs,
          nowMs: input.nowMs,
        }),
        {
          nowMs: input.nowMs,
          sinceMs: input.sinceMs,
          freshnessWindowMs: input.freshnessWindowMs,
        },
      );
      if (tier.verdict === 'alive') {
        readable = true;
        produced = true;
        details.push('会话事件流在推进');
      } else if (tier.verdict === 'unknown') {
        // unknown = 这一级判不了（探不到流 / 没有读口）—— 单独不挡死，
        //   但要参与 readable 的判定（见下）：两级都探不到 ⇒ 整体判不了 ⇒ 不杀。
        details.push('会话事件流探不到');
      }
    } catch {
      /* 同上 */
    }
  }

  if (!produced && readable) {
    // 查了、读到了、没推进 —— 这才是「真静默」的有证据形态。
    // why 区分「查了没推进」与「压根没查」：文案要说准事实（mrt 同款纪律，@since task_1798275970352_96）。
    details.unshift('无输出事件 / 无工作区变更 / 会话事件未推进');
  }
  return { produced, readable, details };
}

// ============================================================================
// 内部：失败终局
// ============================================================================

/**
 * 造 fail-fast 的终局事件（**主动判死**，不是被上游取消）。
 *
 * why 走既有失败码 `idle_timeout`：传输层词表不许扩（跨层镜像契约）⇒ 任务级分类码落既有
 *   「空闲超时」（`taskErrorText` 的前缀表产出 `空闲超时：<message>` 首句，
 *   引擎 taskFailureCode 按首句反推分类码 ⇒ 既有 idle_timeout 改道链自动承接）；
 *   **细分死因 `provision_timeout` 走死亡来源链的 cat**（链是本单唯一能写的死因载体）。
 */
function buildTimeoutFailure(input: {
  readonly windowMs: number;
  readonly reason: string;
  readonly at: number;
  readonly evidenceUnreadable: boolean;
  readonly runId: string | undefined;
  readonly seq: number | null;
}): TransportEvent {
  const message =
    `${PROVISION_TIMEOUT_FAILURE_PREFIX}：${input.windowMs}ms 内三信号皆零` +
    `（输出事件 / 工作区变更 / 会话事件推进），${input.reason}` +
    `（死因分类 ${PROVISION_TIMEOUT_DEATH_CATEGORY}` +
    `${input.evidenceUnreadable ? '；注：产出证据本轮读不到，按零产出裁决' : ''}）`;
  return {
    type: 'error',
    code: 'idle_timeout',
    message,
    deathChain: buildDeathChain(input.at),
    phase: 'launch',
    ...(input.runId !== undefined ? { runId: input.runId } : {}),
    ...(input.seq !== null ? { seq: input.seq } : {}),
  };
}

/**
 * 造**死亡来源链**（走既有结构与既有格式化器 —— runtime 的 formatDeathSourceChain）。
 *
 * why 链上的 `cat` 是 `provision_timeout`：本单的「死因分类」就是链上的这一格。
 * why 自己造而不复用 runtime 那条链：本护栏是**自己动手杀的**（abort ⇒ killTree），
 *   runtime 那条链记的是「被人取消」（cat=cancelled），与事实不符 ⇒ 另造一条，
 *   字段口径照旧（exit / cat / at / sig / name / paths / timers）。
 */
function buildDeathChain(at: number): string {
  const chain: DeathSourceChain = {
    deathCategory: PROVISION_TIMEOUT_DEATH_CATEGORY as unknown as DeathCategory,
    at,
    lastOutputEvent: null,
    // 本护栏中止 ⇒ runtime 走 killTree（SIGTERM）⇒ 退出码 128+15=143（既有终止路径的既有口径）。
    signal: 'SIGTERM',
    signalNumber: 15,
    exitCode: 143,
    senderPid: null,
    senderName: null,
    senderVia: null,
    // 本护栏不跑 journal/dmesg 取证（那几条探针在 runtime 的终止路径里）⇒ 如实留空，不编造。
    paths: [],
    timers: {
      idleArmed: false,
      idleFired: false,
      idleWindowMs: null,
      silenceMs: null,
      wallClockArmed: false,
      wallClockFired: false,
      callArmed: false,
      callFired: false,
      terminateReason: PROVISION_TIMEOUT_DEATH_CATEGORY,
    },
  };
  return formatDeathSourceChain(chain);
}

// ============================================================================
// 内部：工作区脏状态读口（生产实现）
// ============================================================================

/** 单次 git 调用的有界超时（ms）—— 与 workspace-git-activity 的既有口径同档。 */
const WORKSPACE_STATUS_TIMEOUT_MS = 5_000;

/** git 输出封顶（字节）—— 只读状态，防撑爆内存。 */
const GIT_MAX_BUFFER_BYTES = 1024 * 1024;

/**
 * 生产实现：`git status --porcelain`（**只读**：不 add / 不 commit / 不碰索引）。
 *
 * why 只读状态而不读 diff：`status --porcelain` 一行一条，输出有界，
 *   且**不改工作区**（`git diff` 也会读，但 porcelain 对大 diff 更省）。
 */
export const defaultWorkspaceDirtyProbe: WorkspaceDirtyProbe = ({ workspacePath }) => {
  try {
    const result = spawnSync('git', ['status', '--porcelain'], {
      cwd: workspacePath,
      timeout: WORKSPACE_STATUS_TIMEOUT_MS,
      maxBuffer: GIT_MAX_BUFFER_BYTES,
      windowsHide: true,
      encoding: 'utf8',
    });
    if (result.error && result.status === null) return null;
    if (result.status !== 0) return null;
    return result.stdout ?? '';
  } catch {
    return null;
  }
};
