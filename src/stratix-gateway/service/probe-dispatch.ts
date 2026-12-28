/**
 * 文件职责：**运行中子 agent 失联探测与必达通知**（probe-dispatch，mission_1797644469925_20 ·
 *   子任务 probe-dispatch / task_1797645439789_15）——
 *   周期巡检 `getState()` 里的 running 任务，对三类失联场景产出**结构化失联事件**并**直投派发方**
 *   （进程内同步直调 `deliver` 端口，不走事件总线 / pushNotice 那条「等下一轮」的排队路径）。
 *
 *   三类判据（互不排斥，各自独立成立）：
 *     ① `timeout`      —— 任务自最后活动起已超过非活动阈值（任务自带 `idleTimeoutMs` /
 *                         `timeoutMs` 优先，缺省锚 `DEFAULT_TASK_TIMEOUT_MS` = 600s 的缺省任务超时口径）；
 *     ② `stalled`      —— 连续 `stalledSweeps` 个巡检拍活动时间戳无推进（无进展 = 多拍无推进，
 *                         与 ① 的"单次跨阈值"不同：静默一拍可能只是巡检周期比活动间隔长）；
 *     ③ `session_vanished` —— 任务仍 running，但其 task_run 会话缺失 / interrupted / closed。
 *
 * why 是**观测 + 通知**而不是处置：任务相位（running → failed）由执行环 / 传输层看门狗管
 *   （空闲判死已有 idle_timeout 分类码）—— 本探测器只回答「派发方知道它的子 agent 失联了没有」，
 *   不改任何任务相位。启动边界（重启后 queued / running 行对账）已由
 *   `reconcile-death-channel.ts` + `boot-requeue-on-boot` 覆盖（既有单测钉着），本模块只补**运行态**。
 *
 * 直投失败的兜底：指数退避重试（次数可配）→ 超限落**死信台账**（append-only 滚动保尾 jsonl，
 *   仿 `escalation-chain.ts` 的 appendLedgerLine；**失败不清洗** —— 谁投失败过，台账里永远查得到）。
 *
 * 输入：getState()（WorldState 快照读口；读 tasks + sessions）、活动埋点口（可选；
 *   执行环接线后 timeout / stalled 吃真实活动流）、可配阈值、deliver sink 端口、时钟 / 日志注入口。
 *
 * 禁止事项：
 *   1. 本模块自身不改任务相位 / 不写 WorldState（只读 getState）—— 处置是别的环的事；
 *      （例外，@since task_1798378584096_10）：`timeout` 事件的**直投接收端处置节点**
 *      （`probe-dispatch-disposition.ts`，挂在 boot 的 deliver 包装里）会在收到 timeout
 *      判定后自动落 failed —— 处置动作在接收端发生，探测器本体的判定与事件形状零改动；
 *   2. 不经总线 / pushNotice —— 直投语义就是「派发方在本进程收到同步调用」；
 *   3. 台账与死信不许无界增长 —— 上限常量钉死（内存 512 行 / 死信 500 行滚动保尾）。
 *
 * @since task_1797645439789_15（mission_1797644469925_20 · probe-dispatch）
 */

import * as fs from 'fs';
import * as path from 'path';

/** 失联事件类型词表（事件 `type` 字段的取值域；逐一对应三类判据）。 */
export type LostContactKind = 'timeout' | 'stalled' | 'session_vanished';

/**
 * 结构化失联事件（直投给派发方 / sink 的**完整载荷**）。
 *
 * 字段口径（报告与测试钉的就是这份形状）：
 *   - `task_id`          —— 任务号（CharacterTask.id 原样）；
 *   - `type`             —— 失联类型（LostContactKind 词表）；
 *   - `last_activity_at` —— 最后活动时刻（epoch ms；任务 startedAt / 活动埋点 /
 *                           会话 lastEventAt 三者优先级，见 judge 内注释）；
 *   - `detected_at`      —— 探测到失联的时刻（= 本拍巡检的时钟读数）；
 *   - `detail`           —— 人类可读的一句话判据回放；
 *   - `character_id`     —— 承接角色（任务上必有，原样带过）；
 *   - `session_id` / `session_status` —— 判据③才带的会话现场（其余场景省键）。
 *   - `last_activity_source` —— 判据信号源口径（可选；@since task_1798450459820_7）：
 *                           `last_activity_at` 吃的到底是哪一级信号（活动埋点 /
 *                           会话 lastEventAt / startedAt 基线）。判死留痕要能自证
 *                           「信号源 + 时间线」，事件是留痕的第一跳 ⇒ 判定拍就把
 *                           口径钉进来；缺省省键 = 老事件形状逐字不变。
 */
export interface LostContactEvent {
  readonly task_id: string;
  readonly type: LostContactKind;
  readonly last_activity_at: number | null;
  /** 判据信号源（{@link LostActivitySource} 词表；判死留痕可复盘的第一跳）。 */
  readonly last_activity_source?: LostActivitySource;
  readonly detected_at: number;
  readonly detail: string;
  readonly character_id?: string;
  readonly session_id?: string;
  readonly session_status?: string;
}

/** 缺省巡检周期：60_000ms —— 与执行环的输出活动事件节奏（60s 一拍）同一量级。 */
export const PROBE_SWEEP_INTERVAL_DEFAULT_MS = 60_000;
/**
 * 缺省非活动阈值：600_000ms —— 锚 `DEFAULT_TASK_TIMEOUT_MS`（contracts，缺省任务超时口径）。
 * why 不直接引用那个常量：那是任务域的缺省，探测面要的是**自己的**缺省值 ——
 *   且缺省值必须以「有文档注释的配置面常量」落地（验收③：不散落魔法数）。
 */
export const PROBE_INACTIVITY_TIMEOUT_DEFAULT_MS = 600_000;
/** 缺省无进展拍数：3 —— 连续 3 个巡检拍（缺省共 3 分钟）无推进才判 stalled。 */
export const PROBE_STALLED_SWEEPS_DEFAULT = 3;
/** 缺省直投最大尝试次数：3（首次 + 至多 2 次重试）。 */
export const PROBE_DELIVER_MAX_ATTEMPTS_DEFAULT = 3;
/** 缺省退避基数：1_000ms —— 第 n 次重试等 base × 2^(n-1)：1s、2s…（指数退避）。 */
export const PROBE_DELIVER_BACKOFF_BASE_MS_DEFAULT = 1_000;
/** 死信台账缺省文件名（落 `<dataDir>/` 下）。 */
export const PROBE_DEAD_LETTER_FILE_DEFAULT = 'probe-dispatch-dead-letters.jsonl';
/** 死信台账滚动上限（行）；超限重写保尾 —— 与 escalation-chain 同款纪律。 */
export const PROBE_DEAD_LETTER_MAX_LINES_DEFAULT = 500;
/** 进程内活动台账上限（条）；超限丢最老 —— 任务数受契约上限钉死，此值是双保险。 */
export const PROBE_ACTIVITY_LEDGER_MAX_ENTRIES = 512;

/** 探测器观测的任务行（WorldState.tasks 的窄投影；只读它判据要吃的字段）。 */
export interface ProbeTaskView {
  readonly id: string;
  readonly characterId: string;
  readonly status: string;
  readonly startedAt: number | null;
  readonly timeoutMs?: number;
  readonly idleTimeoutMs?: number;
}

/** 探测器观测的会话行（WorldState.sessions 的窄投影）。 */
export interface ProbeSessionView {
  readonly id: string;
  readonly kind: string;
  readonly refId?: string;
  readonly status: string;
  readonly lastEventAt: number;
}

/** 探测器的巡检依赖（组合根 / 测试注入；全部窄口）。 */
export interface LostContactProbeDeps {
  /** 世界态快照读口（生产 = store.getState；测试 = 夹具函数）。 */
  readonly getState: () => {
    readonly tasks?: readonly ProbeTaskView[];
    readonly sessions?: readonly ProbeSessionView[];
  };
  /**
   * **活动埋点读口**（可选；boot 接线执行环的输出活动事件后才有值）——
   *   timeout / stalled 判据吃这份真实活动流，而不是「距 startedAt 的墙钟差」
   *   （后者会把一直在正常输出的长任务误报成 timeout）。缺省 = 空表（退化为 startedAt 口径）。
   */
  readonly activityFeed?: { readonly read: () => ReadonlyMap<string, number> };
  /**
   * **直投 sink 端口**：巡检到点**同步直调**（不经总线 / pushNotice / 任何排队路径）。
   * 抛错 = 投递失败（触发重试 / 死信）；返回值被忽略 —— 必达的判定只看「没抛错」。
   */
  readonly deliver: (event: LostContactEvent) => void;
  /** 时钟注入口；缺省 Date.now()。 */
  readonly now?: () => number;
  /** 日志口；缺省丢弃。 */
  readonly logger?: (line: string) => void;
  /** 非活动阈值（ms；缺省 `PROBE_INACTIVITY_TIMEOUT_DEFAULT_MS`；任务自带阈值优先于它）。 */
  readonly inactivityTimeoutMs?: number;
  /** 无进展判定的连续巡检拍数（缺省 `PROBE_STALLED_SWEEPS_DEFAULT`）。 */
  readonly stalledSweeps?: number;
  /** 巡检周期（ms；缺省 `PROBE_SWEEP_INTERVAL_DEFAULT_MS`；`0` / 负数 = 不起周期定时器）。 */
  readonly sweepIntervalMs?: number;
  /** 直投失败的最大尝试次数（缺省 `PROBE_DELIVER_MAX_ATTEMPTS_DEFAULT`）。 */
  readonly deliverMaxAttempts?: number;
  /** 重试退避基数（ms；缺省 `PROBE_DELIVER_BACKOFF_BASE_MS_DEFAULT`）。 */
  readonly deliverBackoffBaseMs?: number;
  /** 死信台账落盘目录（缺省不落盘：失败行只进日志口，如实喊一声）。 */
  readonly deadLetterDir?: string;
  /** 死信台账文件名（缺省 `PROBE_DEAD_LETTER_FILE_DEFAULT`）。 */
  readonly deadLetterFileName?: string;
  /** 死信台账滚动上限行数（缺省 500；测试注入口）。 */
  readonly deadLetterMaxLines?: number;
}

/** 死信台账行（jsonl 每行一条；`dead_lettered_at` = 死信落账时刻，非失联探测时刻）。 */
export interface ProbeDeadLetterLine {
  readonly dead_lettered_at: number;
  readonly attempts: number;
  readonly error: string;
  /** 事件本体原样进 `event` 键 —— 失联事件一个字段都不许丢（失败不清洗）。 */
  readonly event: LostContactEvent;
}

/** 统一错误描述（Error / 字符串 / 其它都收成一行可读文本）。 */
function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 直投重试的退避时长（base × 2^(n-1)；指数上限一次防溢出式等待）。 */
function backoffDelayMs(baseMs: number, attempt: number): number {
  const shift = Math.min(attempt - 1, 20);
  return baseMs * 2 ** shift;
}

/**
 * 死信台账统一追加口（escalation-chain 的 appendLedgerLine 同款纪律）：append-only、滚动保尾 ——
 * 没滚动 = 纯 appendFile 常态路径 O(1)；滚动 = 整档重写保尾（本台账唯一写方是探测器的
 * 串行投递链，整档重写无并发踩尾）。
 */
async function appendDeadLetterLine(
  dataDir: string,
  fileName: string,
  maxLines: number,
  line: ProbeDeadLetterLine
): Promise<void> {
  const target = path.join(dataDir, fileName);
  let existing = '';
  try {
    existing = await fs.promises.readFile(target, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const lines = existing.split('\n').filter((item) => item.trim().length > 0);
  const next = [...lines, JSON.stringify(line)];
  const kept = next.length > maxLines ? next.slice(next.length - maxLines) : next;
  if (kept.length === lines.length + 1) {
    await fs.promises.appendFile(target, `${JSON.stringify(line)}\n`, {
      encoding: 'utf8',
      flag: 'a',
    });
    return;
  }
  await fs.promises.writeFile(target, `${kept.join('\n')}\n`, { encoding: 'utf8' });
}

/**
 * 纯函数：某任务的判据①阈值 —— 任务自带 `idleTimeoutMs` / `timeoutMs` 优先，
 * 否则回落探测面配置值（再缺省才是模块常量）。
 */
export function probeInactivityThresholdFor(
  task: Pick<ProbeTaskView, 'timeoutMs' | 'idleTimeoutMs'>,
  fallbackMs: number
): number {
  return task.idleTimeoutMs ?? task.timeoutMs ?? fallbackMs;
}

/**
 * 纯函数：运行中任务在 WorldState.sessions 里对应的 task_run 会话（找不到 = null）。
 * 泛型透传：调用方拿到的行保留它传入的完整形状（不窄化丢字段）。
 */
export function taskRunSessionOf<T extends Pick<ProbeSessionView, 'kind' | 'refId'>>(
  sessions: readonly T[] | undefined,
  taskId: string
): T | null {
  if (!sessions) return null;
  const found = sessions.find((record) => record.kind === 'task_run' && record.refId === taskId);
  return found ?? null;
}

/**
 * 判据最后活动的**信号源词表**（@since task_1798450459820_7 · 判死留痕钉）——
 * 与 judge 里 `last_activity_at` 的三级优先一一对应（源码既有口径命名）：
 *   - `activity_feed`       —— ①级：进程内活动埋点台账（boot 的 activityFeed mark）；
 *   - `session_last_event_at` —— ②级：task_run 会话的 `lastEventAt`；
 *   - `task_started_at`     —— ③级：任务 `startedAt` 首轮基线。
 * 留痕带口径 ⇒ 「活 worker 被冤死」与「真失联」事后能对出判据吃的是哪条流。
 */
export type LostActivitySource = 'activity_feed' | 'session_last_event_at' | 'task_started_at';

/**
 * 按判据的既有三级优先还原信号源口径（纯函数；与 judge 的取值式逐字同源 ——
 * marked ?? session ?? startedAt，不多一份判据）。
 */
export function resolveLastActivitySource(
  marked: number | undefined,
  sessionId: string | null,
  startedAt: number | null
): LostActivitySource {
  if (marked !== undefined) return 'activity_feed';
  if (sessionId !== null) return 'session_last_event_at';
  return 'task_started_at';
}

/**
 * 失联探测 + 直投 + 死信台账。
 *
 * 返回对象：
 *   - `sweep()` —— 单拍巡检（boot 开机先跑一次同一份，与回收器同取向）；返回本拍新产出的事件数；
 *   - `start()` / `stop()` —— 周期巡检的起停（幂等；定时器 `unref` 不挡进程退出）。
 */
export function createLostContactProbe(deps: LostContactProbeDeps): {
  sweep: () => Promise<number>;
  start: () => void;
  stop: () => void;
} {
  const now = deps.now ?? Date.now;
  const logger = deps.logger ?? ((): void => undefined);
  const configuredInactivityMs = deps.inactivityTimeoutMs ?? PROBE_INACTIVITY_TIMEOUT_DEFAULT_MS;
  const stalledSweeps = deps.stalledSweeps ?? PROBE_STALLED_SWEEPS_DEFAULT;
  const deliverMaxAttempts = Math.max(1, deps.deliverMaxAttempts ?? PROBE_DELIVER_MAX_ATTEMPTS_DEFAULT);
  const backoffBaseMs = deps.deliverBackoffBaseMs ?? PROBE_DELIVER_BACKOFF_BASE_MS_DEFAULT;
  const deadLetterDir = deps.deadLetterDir ?? null;
  const deadLetterFileName = deps.deadLetterFileName ?? PROBE_DEAD_LETTER_FILE_DEFAULT;
  const deadLetterMaxLines = deps.deadLetterMaxLines ?? PROBE_DEAD_LETTER_MAX_LINES_DEFAULT;

  /** stalled 判据的「上一拍看到的最后活动值」：taskId → 上一拍的观测值。 */
  const observedByTask = new Map<string, number | null>();
  /** stalled 判据的连续无推进拍数：taskId → 计数。 */
  const silentSweepsByTask = new Map<string, number>();
  /** 本次进程生命周期内已直投过的 (taskId, type)：一个任务一类失联**只通知一次**（防刷屏）。 */
  const deliveredKeys = new Set<string>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let sweeping = false;

  /**
   * 单任务的单拍判定。返回要直投的事件（null = 本拍没有新失联）。
   *
   * 最后活动时刻优先级：① 活动埋点（执行环接线后的真实活动流）→ ② 会话 `lastEventAt`
   * （task_run 会话在 plan / 输出尾追加时都会动它，是比 startedAt 细的信号）→
   * ③ 任务 `startedAt`（连会话都没有时的首轮基线）→ ④ null（连基线都没有）。
   * 判据③（session_vanished）优先出 —— 它是「当场坐实」的那类，不用等静默计数。
   */
  const judge = (
    task: ProbeTaskView,
    session: { readonly id: string; readonly status: string; readonly lastEventAt: number } | null
  ): LostContactEvent | null => {
    const detectedAt = now();
    const marked = deps.activityFeed?.read().get(task.id);
    const lastActivityAt = marked ?? session?.lastEventAt ?? task.startedAt ?? null;
    const lastActivitySource = resolveLastActivitySource(marked, session?.id ?? null, task.startedAt);
    // ---- 判据③：会话消失（running 但会话 interrupted / closed；缺失走下面兜底）----
    if (session !== null && (session.status === 'interrupted' || session.status === 'closed')) {
      return {
        task_id: task.id,
        type: 'session_vanished',
        last_activity_at: lastActivityAt,
        last_activity_source: lastActivitySource,
        detected_at: detectedAt,
        detail: `任务仍在 running，但 task_run 会话已 ${session.status}（session=${session.id}）`,
        character_id: task.characterId,
        session_id: session.id,
        session_status: session.status,
      };
    }
    if (lastActivityAt === null) return null;
    // ---- 判据①：非活动超时（任务自带阈值优先，见 probeInactivityThresholdFor）----
    const thresholdMs = probeInactivityThresholdFor(task, configuredInactivityMs);
    if (detectedAt - lastActivityAt >= thresholdMs) {
      return {
        task_id: task.id,
        type: 'timeout',
        last_activity_at: lastActivityAt,
        last_activity_source: lastActivitySource,
        detected_at: detectedAt,
        detail: `距最后活动已 ${detectedAt - lastActivityAt}ms（阈值 ${thresholdMs}ms）`,
        character_id: task.characterId,
      };
    }
    // ---- 判据②：无进展（与上一拍观测值逐拍比对：推进 → 计数清零；没推进 → 计数 +1）----
    const priorObserved = observedByTask.get(task.id);
    if (priorObserved !== undefined && priorObserved !== lastActivityAt) {
      silentSweepsByTask.set(task.id, 0);
      return null;
    }
    const silent = (silentSweepsByTask.get(task.id) ?? 0) + 1;
    silentSweepsByTask.set(task.id, silent);
    if (silent < stalledSweeps) return null;
    return {
      task_id: task.id,
      type: 'stalled',
      last_activity_at: lastActivityAt,
      last_activity_source: lastActivitySource,
      detected_at: detectedAt,
      detail: `连续 ${silent} 个巡检拍活动时间戳无推进（阈值 ${stalledSweeps} 拍）`,
      character_id: task.characterId,
    };
  };

  /** 死信落盘（尽力而为：台账写失败只进日志口，不反噬巡检）。 */
  const recordDeadLetter = async (line: ProbeDeadLetterLine): Promise<void> => {
    if (deadLetterDir === null) {
      logger(`[probe-dispatch] 死信（未配台账目录，只记日志）：${JSON.stringify(line)}`);
      return;
    }
    try {
      await appendDeadLetterLine(deadLetterDir, deadLetterFileName, deadLetterMaxLines, line);
    } catch (error) {
      logger(
        `[probe-dispatch] 死信台账写失败（不影响巡检）：${describeError(error)}` +
          ` —— 行内容：${JSON.stringify(line)}`
      );
    }
  };

  /** 直投（指数退避重试）；超限落死信台账。全程不抛（失败面都收敛在死信 / 日志）。 */
  const deliverWithRetry = async (event: LostContactEvent): Promise<void> => {
    for (let attempt = 1; attempt <= deliverMaxAttempts; attempt += 1) {
      try {
        deps.deliver(event);
        if (attempt > 1) {
          logger(`[probe-dispatch] 直投成功（任务=${event.task_id}，第 ${attempt} 次尝试）`);
        }
        return;
      } catch (error) {
        logger(
          `[probe-dispatch] 直投失败（任务=${event.task_id}，type=${event.type}，` +
            `第 ${attempt}/${deliverMaxAttempts} 次）：${describeError(error)}`
        );
        if (attempt < deliverMaxAttempts) {
          await new Promise((resolve) => setTimeout(resolve, backoffDelayMs(backoffBaseMs, attempt)));
        }
      }
    }
    await recordDeadLetter({
      dead_lettered_at: now(),
      attempts: deliverMaxAttempts,
      error: `直投重试 ${deliverMaxAttempts} 次全部失败`,
      event,
    });
    logger(`[probe-dispatch] 死信落账：任务=${event.task_id}，type=${event.type}`);
  };

  /** 单拍巡检：续投 + 判定 + 直投 + 台账维护；返回本拍**新产出**的失联事件数。 */
  const sweep = async (): Promise<number> => {
    if (sweeping) {
      logger('[probe-dispatch] 上一拍巡检还没跑完，本拍跳过（不重叠）');
      return 0;
    }
    sweeping = true;
    try {
      // ---- 判定：只看 running 任务 ----
      const state = deps.getState();
      const runningTasks = (state.tasks ?? []).filter((task) => task.status === 'running');
      const runningIds = new Set(runningTasks.map((task) => task.id));
      const sessionsByTask = new Map<
        string,
        { readonly id: string; readonly status: string; readonly lastEventAt: number }
      >();
      for (const record of state.sessions ?? []) {
        if (record.kind !== 'task_run' || record.refId === undefined) continue;
        if (!runningIds.has(record.refId)) continue;
        sessionsByTask.set(record.refId, {
          id: record.id,
          status: record.status,
          lastEventAt: record.lastEventAt,
        });
      }
      let deliveredCount = 0;
      for (const task of runningTasks) {
        const session = sessionsByTask.get(task.id) ?? null;
        const marked = deps.activityFeed?.read().get(task.id);
        const observed = marked ?? session?.lastEventAt ?? task.startedAt ?? null;
        // 首拍登记观测基线，不判定（含 session_vanished）—— 开机/装载后先看清世界再说话，
        //   避免把「刚起 probe 那一刻的旧现场」当新失联报出去；第二拍起才出事件。
        if (!observedByTask.has(task.id)) {
          observedByTask.set(task.id, observed);
          continue;
        }
        const event = judge(task, session);
        observedByTask.set(task.id, observed);
        if (event === null) continue;
        const key = `${task.id}:${event.type}`;
        if (deliveredKeys.has(key)) continue;
        deliveredKeys.add(key);
        deliveredCount += 1;
        // 直投语义：**同步发起**，不 await —— 失败面（重试 / 死信）在后台链上走，不挡巡检。
        void deliverWithRetry(event).catch((error: unknown) => {
          logger(`[probe-dispatch] 投递链意外失败（不挡巡检）：${describeError(error)}`);
        });
      }

      // ---- 台账维护：离开 running 的任务清行（内存有界）----
      for (const taskId of [...observedByTask.keys()]) {
        if (!runningIds.has(taskId)) {
          observedByTask.delete(taskId);
          silentSweepsByTask.delete(taskId);
        }
      }
      // 上限护栏（任务数受契约上限钉死，这里是双保险）。
      while (observedByTask.size > PROBE_ACTIVITY_LEDGER_MAX_ENTRIES) {
        const oldest = observedByTask.keys().next();
        if (oldest.done) break;
        observedByTask.delete(oldest.value);
        silentSweepsByTask.delete(oldest.value);
      }
      return deliveredCount;
    } finally {
      sweeping = false;
    }
  };

  const start = (): void => {
    const intervalMs = deps.sweepIntervalMs ?? PROBE_SWEEP_INTERVAL_DEFAULT_MS;
    if (timer !== null || intervalMs <= 0) return;
    timer = setInterval(() => {
      void sweep().catch((error: unknown) => {
        logger(`[probe-dispatch] 巡检失败（不影响服务）：${describeError(error)}`);
      });
    }, intervalMs);
    // 定时器不挡进程退出（服务停了它就该跟着走）—— 与调度泵 / 回收器同一纪律。
    (timer as unknown as { unref?: () => void }).unref?.();
  };

  const stop = (): void => {
    if (timer === null) return;
    clearInterval(timer);
    timer = null;
  };

  return { sweep, start, stop };
}

/**
 * **供执行环埋点的活动刷新口**（进程内有界台账 O(1) 写入；单线程事件环里天然串行）。
 *
 * 执行环每次收到子 agent 输出活动时调 `mark(taskId)`（接线在 boot.ts）—— 探测器的
 * timeout / stalled 判据吃的就是这份真实活动流，而不是「距 startedAt 的墙钟差」。
 */
export function createProbeActivityFeed(): {
  mark: (taskId: string, at?: number) => void;
  read: () => ReadonlyMap<string, number>;
} {
  const lastActivityByTask = new Map<string, number>();
  return {
    mark: (taskId, at) => {
      lastActivityByTask.set(taskId, at ?? Date.now());
    },
    read: (): ReadonlyMap<string, number> => lastActivityByTask,
  };
}
