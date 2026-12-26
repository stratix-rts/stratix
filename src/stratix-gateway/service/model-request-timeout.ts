/**
 * 文件职责：**openclaw 型执行体的「模型请求级超时 + 1 次重试 + 主动 fail-fast」**（网关侧装配层）。
 *
 * ============ 为什么要有这个模块 ============
 * 事故（reports/weak-model/2026-12-24.md 样本 1 / 3 / 6）：
 *   - task_1798062788683_1：执行开始后 **36 分钟零输出事件、工作区零变更** ⇒ 看门狗顺延 8 拍才判死 idle_timeout；
 *   - task_1798065228791_4：worker 进程 **31 分钟墙钟、CPU 仅 5 秒**（空转等模型响应）⇒ 人工 cancel 止损；
 *   - task_1798102622778_34：openclaw×glm-5.4 同形态，17 分钟零事件 ⇒ 300s 静默判死。
 *   共同根因：**模型请求挂起时没有任何请求级超时** ——
 *     预热 ping 只证明「端点可达」，一旦执行体进入，第一个模型请求可以无限期挂着；
 *     而 openclaw 是**缓冲通道**（stdout 到进程退出才吐）⇒ 挂起期间 Stratix 侧看到的是「彻底安静」。
 *
 * ============ 本模块只做这一件事 ============
 *   ① 装一个**请求级截止时刻**（缺省 {@link MODEL_REQUEST_TIMEOUT_DEFAULT_MS}；命中车道画像时取车道自己的窗口）；
 *   ② 到点判「零产出」—— **输出事件 / 工作区新提交 / 会话事件推进**三信号皆无才算挂起
 *      （口径与既有空闲看门狗的「零产出」同源，见 task-service 的 advanceIdleZeroProduction）；
 *   ③ 判挂起 ⇒ 中止本轮进程树 ⇒ **重试一次**（新会话重发同一条 prompt）；
 *   ④ 重试仍挂起 ⇒ **主动 fail-fast**：上送 error 事件（code=timeout）+
 *      **死亡来源链**（cat=`model_request_timeout`）⇒ 任务落 failed。
 *
 * ============ 为什么不写在 app 层 ============
 * 合同回执（.stratix-scratch/contract-answer.json）只授了 `src/stratix-gateway/**`：
 *   传输层（app/services/cli-transport/runtime.ts）与执行环（app/services/task-service.ts）
 *   都在写域之外 ⇒ 本单在**组合根这一层**实现，手法与既有的
 *   gateway/service/cc-transport.ts（通道级瞬态重试包装）同款。
 *
 * ============ 禁止事项 ============
 *   1. 不碰看门狗周期与判死契约（idle 窗口 / 豁免预算 / 死因分类点一律不动）；
 *   2. 不扩传输层词表（`TransportErrorCode` 不许加成员 —— 它跨层镜像到 task-engine 与 chat-service）；
 *      失败码走既有 `timeout`，**细分死因走死亡来源链的 cat**（链是自由字符串载荷）；
 *   3. 健康路径零回归：事件流逐条原样上送，本模块只在「到点且零产出」时才动手。
 *
 * @since task_1798146320090_35（mission_1798067206388_9 · openclaw 执行体模型请求级超时 R4）
 */

import { spawnSync } from 'child_process';

import { laneOf, type LaneRule } from '../../app/services/cli-transport/lane-warmup';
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
 * **请求级超时的缺省窗口**（ms）—— 合同口径「建议 ≤180s」。
 *
 * why 是 180s：真机基线里健康端点的**首响**是 11s（车道预热 ping 的实测，见
 *   reports/weak-model/2026-12-24.md「端点首响从上轮 11s 恶化到 40s+」），
 *   端点挂载本身要 30–40s ⇒ 180s 对「挂载 + 首响」有 4–16 倍余量，
 *   而真挂起形态是「几十分钟零产出」⇒ 180s 足够把两者分开。
 */
export const MODEL_REQUEST_TIMEOUT_DEFAULT_MS = 180_000;

/**
 * **重试次数上限**（缺省 1 —— 合同口径「+ 1 次重试」）。
 *
 * why 只给一次：重试是补救，不是常规路径；两次都挂说明端点确实有病 ⇒ 该判死。
 */
export const MODEL_REQUEST_TIMEOUT_MAX_RETRIES = 1;

/**
 * **死因分类**（死亡来源链的 `cat`）—— 合同口径的「死因分类 model_request_timeout」。
 *
 * why 不走 app 层的 `DeathCategory` 联合类型：那个词表住在
 *   src/app/services/cli-transport/runtime.ts，**不在本单写域** ⇒ 越界改它就是写范围违规。
 *   链的 `cat` 是**字符串载荷**（一行 JSON 里的一个键），下游按字符串读：
 *   唯一解析它的地方（packages/task-engine 的 boot-crash）只认 crash_exit / spawn_failed /
 *   quota_death 三个值，其余一律「不是启动崩溃」⇒ 新分类既不会被误认成别的死因，
 *   也不会被误判成启动崩溃（本来就不是）。
 */
export const MODEL_REQUEST_TIMEOUT_DEATH_CATEGORY = 'model_request_timeout';

/** 失败原因的人话前缀（错误文案首句）。 */
export const MODEL_REQUEST_TIMEOUT_FAILURE_PREFIX = '模型请求超时';

/** 日志前缀（一行 grep 就能捞出本模块的全部动作）。 */
export const MODEL_REQUEST_TIMEOUT_LOG_PREFIX = '[model-request-timeout]';

// ============================================================================
// 端口与参数
// ============================================================================

/**
 * **工作区脏状态读口**（本模块自有事实源；读不到 ⇒ null）。
 *
 * what：跑一次 `git status --porcelain`（**只读**，不写工作区、不碰索引）⇒ 有没有未提交改动。
 * why 需要它：openclaw 是缓冲通道（stdout 到退出才吐）⇒ 「零输出事件」是**正常形态**不是挂死；
 *   真正的活性证据在**工作区有没有被改动** —— worker 改了文件（哪怕还没提交）就说明它在干活。
 * why 探不到就交 null（不猜）：调用方据此判「证据不可读 ⇒ 不判超时」（宁可不杀，也不冤杀健康任务）。
 */
export type WorkspaceDirtyProbe = (input: {
  readonly workspacePath: string;
}) => string | null;

/** 包装层的参数（都可注入 ⇒ 单测不必碰真仓 / 真进程）。 */
export interface ModelRequestTimeoutWrapOptions {
  /** 日志口（缺省静默）。 */
  readonly logger?: (line: string) => void;
  /** 请求级窗口（ms；缺省 {@link MODEL_REQUEST_TIMEOUT_DEFAULT_MS}）。 */
  readonly timeoutMs?: number;
  /** 重试次数上限（缺省 {@link MODEL_REQUEST_TIMEOUT_MAX_RETRIES}）。 */
  readonly maxRetries?: number;
  /** 时钟（缺省 Date.now）。 */
  readonly now?: () => number;
  /** 工作区提交活性探针（缺省 = 生产实现，只读 `git rev-parse HEAD`）。 */
  readonly workspaceGitActivityProbe?: WorkspaceGitActivityProbe;
  /** 工作区脏状态读口（缺省 = 生产实现，只读 `git status --porcelain`）。 */
  readonly workspaceDirtyProbe?: WorkspaceDirtyProbe;
  /** 会话事件流探活口（缺省 = 生产实现；只在有独占会话 id 时才有得读）。 */
  readonly sessionEventLivenessProbe?: SessionEventLivenessProbe;
  /** 车道表（缺省由装配处传 LANE_TABLE）—— 命中车道的 spawn 取该车道自己的窗口。 */
  readonly laneRules?: readonly LaneRule[];
  /** 车道预热 ping 的提示词集合（缺省由装配处传）—— 认得出「这一轮是预热探针」。 */
  readonly preheatPingPrompts?: readonly string[];
  /** 执行的 agent 种类（缺省 openclaw —— 本模块只服务 openclaw 型执行体）。 */
  readonly agentKind?: AgentKind;
}

// ============================================================================
// 公开出口
// ============================================================================

/**
 * 这个模块的护栏**只管 openclaw 型执行体**（合同口径「只动 openclaw 型执行体的请求超时与重试」）。
 *
 * why 是一张显式的白名单而不是「除某几个之外都算」：新加一种 CLI 时，
 *   默认行为必须是「不装护栏」（逐字节不变），要装得有人显式把它列进来。
 */
export function modelRequestTimeoutAppliesTo(kind: AgentKind): boolean {
  return kind === 'openclaw';
}

/**
 * 把一条 transport 包成「带模型请求级超时 + 1 次重试 + fail-fast」的 transport。
 *
 * @param transport 被包的 transport（生产 = cli-transport 的 node-process 工厂产物）。
 * @param options 参数（都可注入 ⇒ 单测不必碰真实进程）。
 */
export function wrapModelRequestTimeoutTransport<T extends TaskTransportPort>(
  transport: T,
  options: ModelRequestTimeoutWrapOptions = {},
): T {
  const log = options.logger ?? ((): void => {});
  const now = options.now ?? Date.now;
  const baseTimeoutMs = options.timeoutMs ?? MODEL_REQUEST_TIMEOUT_DEFAULT_MS;
  const maxRetries = Math.max(0, options.maxRetries ?? MODEL_REQUEST_TIMEOUT_MAX_RETRIES);
  const gitProbe = options.workspaceGitActivityProbe ?? createWorkspaceGitActivityProbe();
  const dirtyProbe = options.workspaceDirtyProbe ?? defaultWorkspaceDirtyProbe;
  const sessionProbe = options.sessionEventLivenessProbe ?? createSessionEventLivenessProbe();
  const laneRules = options.laneRules ?? [];
  const pingPrompts = new Set(options.preheatPingPrompts ?? []);
  const agentKind = options.agentKind ?? 'openclaw';

  /**
   * **预热降级信号**（合同验收③的前置事实）：上一次车道预热 ping **没拿到回复**。
   *
   * why 记在这里：预热 ping 与正式执行**走同一条 transport**（app 层的 rawTransportFor
   *   就是本包装的上一层）⇒ 网关侧看得见预热探针的结果 ——
   *   而「预热已超时中止」这个信号在 app 层只用来决定「拒派还是降级放行」，
   *   降级放行那一支**没有**任何地方记下「端点已经病成这样」。
   *
   * 口径：ping 跑完**没有 message 事件** ⇒ 没拿到回复（超时中止 / 报错都算）⇒ 置位。
   *   拿到过回复 ⇒ 清位（端点当时是好的）。
   */
  let preheatDegraded = false;

  const wrappedSpawn = (
    prompt: string,
    spawnOptions?: SpawnOptions,
  ): AsyncIterable<TransportEvent> => ({
    async *[Symbol.asyncIterator](): AsyncIterator<TransportEvent> {
      const options0 = spawnOptions ?? {};
      const isPreheatPing = pingPrompts.has(prompt);
      /** 本轮是否带挂载工作区（没有 ⇒ 没有活性证据 ⇒ 不装护栏，见 {@link resolveWindowMs}）。 */
      const workspace = options0.workspace ?? null;
      const windowMs = resolveModelRequestWindowMs({
        baseTimeoutMs,
        model: options0.model ?? null,
        agentKind,
        laneRules,
      });
      /** 护栏只对**有工作区**的 spawn 武装（判据见下）。 */
      const guarded = workspace !== null;
      let attempt = 0;

      for (;;) {
        const controller = new AbortController();
        const upstream = options0.signal ?? null;
        const onUpstreamAbort = (): void => controller.abort();
        if (upstream !== null) {
          if (upstream.aborted) controller.abort();
          else upstream.addEventListener('abort', onUpstreamAbort, { once: true });
        }
        const startedAt = now();
        /**
         * **本轮实际用的独占会话 id**（@since task_1798275970352_96）——
         *   「会话事件推进」这一级活性证据要按它查（openclaw 的②级读口按会话 uuid 查）。
         *
         * ============ 为什么不能只信 `options0.sessionId`（真机事故实证）============
         *   本护栏站在**传输层之上**：它手里的 `options0.sessionId` 是**调用方给的那份**
         *   （普通首发 = `null`；重试更是被本模块显式置 `null`）。
         *   而真正跑起来的那条会话，是 openclaw adapter 的 `prepare` **自己种的 uuid**
         *   （`--session-id <uuid>`）—— 生效的那份只有传输层（prepare 之后）知道。
         *   ⇒ 修复前本护栏拿到的一直是 `null` ⇒ ④号信号**整级缺席**
         *     （连 unknown 都不是 —— 是「压根没查」）⇒ 一个正在读文件、
         *     会话事件流持续推进的健康 openclaw worker 被判成「零产出」并误杀
         *     （真机事故 task_1798268852485_80：两轮尝试各被 180s 零产出误杀）。
         *   ⇒ 补法 = 传输层把**生效的**那份回执上来（`SpawnOptions.onLaunchSessionId`），
         *     本护栏接住（每次尝试各自接住 —— 重试是新会话，id 也换新的）。
         */
        let launchSessionId: string | null =
          typeof options0.sessionId === 'string' && options0.sessionId.length > 0
            ? options0.sessionId
            : null;
        /** 回执到过了吗（`null` 既可能是「本轮确定没有独占会话」，也可能是「还没知道」——两者要分得开）。 */
        let launchSessionIdReported = false;
        /** 见过输出事件（message / tool_use）—— 产出信号之一。 */
        let sawOutputEvent = false;
        /** 截止时刻到点（= 本轮被护栏判成「模型请求挂起」）。 */
        let timedOut = false;
        /** 证据读不到（探针坏了）—— 记一笔，别把「读不到」说成「零产出」。 */
        let evidenceUnreadable = false;
        /** 本轮流内见过的最大 seq（合成终局事件时续上，避免 run 回执记 seq 断裂）。 */
        let lastSeq: number | null = null;

        /** 截止计时器（armed 后每 windowMs 判一次「有没有产出」）。 */
        let deadlineTimer: ReturnType<typeof setInterval> | undefined;

        /**
         * 截止时刻的裁决：**零产出 ⇒ 挂起**。
         *
         * why 每拍都重判而不是一次判死：产出是**可恢复**的（worker 改一行文件就有信号了），
         *   一次判死会把「慢」误判成「死」；重判的语义 = 「连续 windowMs 没有任何产出」。
         */
        const onDeadline = (): void => {
          if (sawOutputEvent) {
            sawOutputEvent = false;
            return;
          }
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
            freshnessWindowMs: windowMs,
            gitProbe,
            dirtyProbe,
            sessionProbe,
          });
          if (!evidence.readable) {
            evidenceUnreadable = true;
            return;
          }
          if (evidence.produced) return;
          timedOut = true;
          // 判死一次就够了 ⇒ 停表（否则 abort 之后的每一拍都重复记同一条超时日志）。
          if (deadlineTimer !== undefined) {
            clearInterval(deadlineTimer);
            deadlineTimer = undefined;
          }
          log(
            `${MODEL_REQUEST_TIMEOUT_LOG_PREFIX} timeout kind=${agentKind} window=${windowMs}ms ` +
              `attempt=${attempt + 1} —— 零产出（${evidence.details.join('；')}）⇒ 中止本轮进程树`
          );
          controller.abort();
        };

        deadlineTimer = guarded ? setInterval(onDeadline, windowMs) : undefined;

        try {
          for await (const event of transport.spawn(prompt, {
            ...options0,
            signal: controller.signal,
            // 重试**不续**上一轮那可能已经挂死的会话（resume 一个挂死的会话只会再挂一次）。
            ...(attempt > 0 ? { sessionId: null } : {}),
            // —— 独占会话 id 回执（@since task_1798275970352_96）——
            //   传输层在 prepare 之后把**生效的**那份会话 id 报上来 ⇒ ④号信号接的是
            //   「本轮真正在跑的那条会话」，不是调用方给的那份（可能压根是 null）。
            //   调用方自己挂的钩子（若有）也照常叫（不吞掉它的语义）。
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
            if (event.type === 'message' || event.type === 'tool_use') sawOutputEvent = true;
            if (typeof event.seq === 'number') lastSeq = event.seq;
            if (timedOut && (event.type === 'error' || event.type === 'done')) {
              // 到点之后这一轮的终局事件（abort 造成的 error / 退出码 143 的 done）**不上送** ——
              //   它们说的是「被人取消 / 进程自己退了」，而真相是「模型请求挂起」⇒
              //   由本模块改写成超时终局（上送一个带死亡来源链的 error）。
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
          if (isPreheatPing) {
            if (sawOutputEvent) {
              if (preheatDegraded) {
                preheatDegraded = false;
                log(`${MODEL_REQUEST_TIMEOUT_LOG_PREFIX} preheat-ok 预热 ping 拿到回复 ⇒ 降级信号清位`);
              }
            } else {
              preheatDegraded = true;
              log(
                `${MODEL_REQUEST_TIMEOUT_LOG_PREFIX} preheat-degraded 预热 ping 没拿到回复` +
                  `（超时中止 / 报错）⇒ 记下降级信号：端点已病，后续请求超时不重试`
              );
            }
          }
          return;
        }

        // —— 到点：这一轮被护栏判成「模型请求挂起」——
        const canRetry = attempt < maxRetries && !preheatDegraded;
        if (!canRetry) {
          const reason = preheatDegraded
            ? '预热 ping 此前没拿到回复（降级信号：端点已病）⇒ 不再重试，直接 fail-fast'
            : `已重试 ${attempt} 次仍超时 ⇒ 直接 fail-fast`;
          yield buildTimeoutFailure({
            windowMs,
            attempt,
            reason,
            at: now(),
            evidenceUnreadable,
            runId: options0.runId,
            seq: lastSeq === null ? null : lastSeq + 1,
          });
          return;
        }
        attempt += 1;
        log(
          `${MODEL_REQUEST_TIMEOUT_LOG_PREFIX} retry 第 ${attempt} 次重试` +
            `（新会话重发同一条 prompt；上一轮已中止）`
        );
      }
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
// 内部：窗口解析
// ============================================================================

/**
 * 本轮该用多长的**请求级窗口**。
 *
 * 口径两条：
 *   ① **命中车道画像 ⇒ 取车道自己的 idle 窗口**（取宽的那一个）；
 *   ② 否则 ⇒ 缺省 180s。
 *
 * why 车道可以更宽（千问车道 360s）：千问是**缓冲型通道**（stdout 到进程退出才吐）+
 *   本地 35B 单轮真实耗时 10–30 分钟（见 lane-warmup.ts 的车道画像注释）⇒
 *   用 180s 的「零产出」窗会把**合法长回合**误杀（违反健康路径零回归）。
 *   车道自己的 idle 窗口（360s）是仓内对「这条车道允许静默多久」的既有口径 ——
 *   复用它 ⇒ 不另造一套数。
 */
export function resolveModelRequestWindowMs(input: {
  readonly baseTimeoutMs: number;
  readonly model: string | null;
  readonly agentKind: AgentKind;
  readonly laneRules: readonly LaneRule[];
}): number {
  if (input.laneRules.length === 0) return input.baseTimeoutMs;
  const lane = laneOf(
    { agentKind: input.agentKind, model: input.model, characterId: null },
    input.laneRules,
  );
  const laneWindowMs = lane?.idleTimeoutMs;
  if (laneWindowMs === undefined || !Number.isFinite(laneWindowMs) || laneWindowMs <= 0) {
    return input.baseTimeoutMs;
  }
  return Math.max(input.baseTimeoutMs, laneWindowMs);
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
 * 读一轮的**产出证据**（三信号，口径与既有空闲看门狗的「零产出」同源）：
 *   ① 输出事件（message / tool_use）—— 调用方已经看过事件流，这里只收「有没有」；
 *   ② 工作区新提交（HEAD 前移）；
 *   ③ 工作区有未提交改动（worker 在改文件）；
 *   ④ 会话事件流推进（只在有独占会话 id 时才有得读）。
 *
 * why 「读不到 ⇒ 不判超时」：本护栏是**新增的杀**—— 探针坏了还照杀，等于把
 *   「读不到」说成「零产出」（撒谎），健康任务会被冤杀 ⇒ 证据不可读时**不杀**。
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

  // —— ② 工作区新提交 ——
  const workspace = input.workspace;
  if (workspace !== null) {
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
    // —— ③ 工作区有未提交改动（worker 在改文件）——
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

  // —— ④ 会话事件流推进（只在有独占会话 id 时才有得读）——
  //   why 这里查的是**生效的**那份会话 id（`launchSessionId`）：调用方给的那份可能是 null
  //   （普通首发 / 重试），而真正在跑的那条会话是 adapter 的 prepare 种出来的 uuid
  //   —— 查错 id ⇒ 这一级查不到本轮的活跃事件 ⇒ 把健康 worker 判成零产出（真机事故）。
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
      }
    } catch {
      /* 同上 */
    }
  }

  if (!produced) {
    // why 区分「查了没推进」与「压根没查」：事故那次的日志写的是「会话事件未推进」，
    //   实际是**压根没查**（本护栏拿不到独占会话 id）—— 文案与事实不符 ⇒
    //   复盘时被这条文案带偏（误以为是②级读口瞎了）。文案要说准事实（@since task_1798275970352_96）。
    details.push(
      input.launchSessionId !== null
        ? '无输出事件 / 无工作区变更 / 会话事件未推进'
        : input.launchSessionIdReported
          ? '无输出事件 / 无工作区变更 / 本轮没有独占会话（会话事件流这一级无流可查）'
          : '无输出事件 / 无工作区变更 / 会话事件流未接入（尚未拿到本轮的独占会话 id）',
    );
  }
  return { produced, readable, details };
}

// ============================================================================
// 内部：失败终局
// ============================================================================

/**
 * 造 fail-fast 的终局事件（**主动判死**，不是被上游取消）。
 *
 * why 走既有失败码 `timeout`：传输层词表不许扩（跨层镜像契约）⇒ 任务级分类码落既有
 *   「执行超时」（前缀表在 packages/task-engine/src/result.ts，**不在本单写域**）；
 *   **细分死因 `model_request_timeout` 走死亡来源链的 cat**（链是本单唯一能写的死因载体）。
 */
function buildTimeoutFailure(input: {
  readonly windowMs: number;
  readonly attempt: number;
  readonly reason: string;
  readonly at: number;
  readonly evidenceUnreadable: boolean;
  readonly runId: string | undefined;
  readonly seq: number | null;
}): TransportEvent {
  const message =
    `${MODEL_REQUEST_TIMEOUT_FAILURE_PREFIX}：${input.windowMs}ms 内零产出` +
    `（输出事件 / 工作区提交 / 会话事件推进 三信号皆无）` +
    `，${input.reason}（死因分类 ${MODEL_REQUEST_TIMEOUT_DEATH_CATEGORY}` +
    `${input.evidenceUnreadable ? '；注：产出证据本轮读不到，按零产出裁决' : ''}）`;
  return {
    type: 'error',
    code: 'timeout',
    message,
    deathChain: buildDeathChain(input.at),
    phase: 'running',
    ...(input.runId !== undefined ? { runId: input.runId } : {}),
    ...(input.seq !== null ? { seq: input.seq } : {}),
  };
}

/**
 * 造**死亡来源链**（走既有结构与既有格式化器 —— runtime 的 formatDeathSourceChain）。
 *
 * why 链上的 `cat` 是 `model_request_timeout`：合同验收②要的「死因分类」就是链上的这一格。
 * why 自己造而不复用 runtime 那条链：本护栏是**自己动手杀的**（abort ⇒ killTree），
 *   runtime 那条链记的是「被人取消」（cat=cancelled），与事实不符 ⇒ 另造一条，
 *   字段口径照旧（exit / cat / at / sig / name / paths / timers）。
 */
function buildDeathChain(at: number): string {
  const chain: DeathSourceChain = {
    deathCategory: MODEL_REQUEST_TIMEOUT_DEATH_CATEGORY as unknown as DeathCategory,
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
      terminateReason: MODEL_REQUEST_TIMEOUT_DEATH_CATEGORY,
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
