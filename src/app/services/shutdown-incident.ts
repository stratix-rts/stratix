/**
 * 文件职责：**停机事故件（shutdown incident）** 的纯契约面 —— 形状、文件名、判据。
 *
 * 背景（`reports/weak-model/task_1798496902600_32.md` §2.2 Q2 / §6 G2，S7 红队实钉 P0）：
 *   服务被 SIGKILL 后**零留痕** —— 180 秒观察窗数据目录零新增文件、`traceCandidates=[]`。
 *   非正常退出没有事故件，在办任务丢了现场只能靠人工对账，运维不可观测。
 *
 * 本模块只回答三个问题（纯函数、零 IO、零依赖）：
 *   ① 上一次运行留下了什么（心跳 / 正常停机记录）—— 形状在这里；
 *   ② 「上次是不是非正常退出」—— 判据 `decideShutdownIncident` 在这里；
 *   ③ 事故件长什么样 —— 形状 `ShutdownIncident` 在这里。
 *
 * 命名纪律（与编组域的「墓碑」区分开）：
 *   编组域的「墓碑 / tombstone」= 已开工编组任务的 `cancelled` 终态留痕（见
 *   docs/UBIQUITOUS-LANGUAGE.md §2「墓碑」条）—— 那是**业务终态**。
 *   本模块的「停机事故件 / shutdown incident」= **进程级非正常退出**的现场留痕 ——
 *   两者不是一件事，词表不共用（「停机事故件」一族：心跳 / 正常停机记录 / 事故件）。
 *
 * why 拆成「纯契约 + node IO」两层（与 `dispatch-contract-question.ts` / `-node.ts` 同款纪律）：
 *   纯层零 import（含 Node 内建）⇒ 判据能被任何一层引；IO 一律落在 `-node.ts`。
 *
 * 禁止事项：
 *   1. 在这里做 IO（读写文件在 `shutdown-incident-node.ts`）；
 *   2. 在这里猜信号（SIGKILL 抓不到信号 ⇒ 事故件如实写「信号未知」，不编造）；
 *   3. 改词表而不改文档（新增术语要回 docs/UBIQUITOUS-LANGUAGE.md 补条 —— 本单合同不含该文件，见战报）。
 */

/** 心跳文件落在数据目录下（本文件名）。 */
export const HEARTBEAT_FILENAME = 'gateway-heartbeat.json';
/** 正常停机记录的文件名（与心跳同目录）。 */
export const CLEAN_SHUTDOWN_FILENAME = 'gateway-clean-shutdown.json';
/** 停机事故件目录名（数据目录下的子目录）。 */
export const SHUTDOWN_INCIDENT_DIRNAME = 'shutdown-incidents';
/** 事故件文件名的扩展名。 */
export const SHUTDOWN_INCIDENT_SUFFIX = '.json';

/** 心跳间隔缺省值（毫秒）—— 30 秒一拍。 */
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000;
/**
 * 心跳过期阈值缺省值（毫秒）—— 90 秒（= 3 个心跳窗口）。
 *
 * why 要有「过期」这一层：心跳新鲜 **且** 上次进程还活着 ⇒ 上次运行只是「本进程之外的另一份
 *   进程在跑」（双开保护），不是事故；心跳过期 **或** 上次进程已经不在了 ⇒ 那次运行确实
 *   非正常结束（被 SIGKILL / 崩溃 / 断电），落事故件。
 */
export const DEFAULT_STALE_AFTER_MS = 90_000;
/** 事故件目录里保留的最大条数（超出按最旧裁剪 ⇒ 目录不无限增长）。 */
export const MAX_SHUTDOWN_INCIDENTS = 50;
/** 单次读事故件的条数上限（读口不无界扫目录）。 */
export const MAX_SHUTDOWN_INCIDENT_READ = 200;

/** 一次运行的身份（心跳与正常停机记录共用同一个 runId ⇒ 可配对）。 */
export interface ShutdownRunId {
  readonly runId: string;
  readonly pid: number;
  readonly startedAt: number;
}

/** 心跳记录（服务存活期周期写）。 */
export interface HeartbeatRecord extends ShutdownRunId {
  readonly kind: 'gateway-heartbeat';
  /** 最近一次刷新时刻（毫秒）。 */
  readonly updatedAt: number;
  /** 本次运行的心跳窗口（毫秒）—— 事故件要如实写「上次按几秒一拍」。 */
  readonly windowMs: number;
}

/** 正常停机记录（优雅退出一行 —— 有它就说明上次不是被杀的）。 */
export interface CleanShutdownRecord extends ShutdownRunId {
  readonly kind: 'gateway-clean-shutdown';
  /** 停机时刻（毫秒）。 */
  readonly stoppedAt: number;
  /** 停机原因（人话；SIGTERM / SIGINT / 调用方给的理由）。 */
  readonly reason: string;
}

/** 事故件里的一条「上次在办任务」摘要（只列判据要用的几个字段，不搬任务全文）。 */
export interface ShutdownIncidentTaskSummary {
  readonly taskId: string;
  readonly status: string;
  readonly characterId: string | null;
  readonly missionId: string | null;
  readonly instanceId: string | null;
  readonly source: string | null;
  readonly driver: string | null;
  readonly createdAt: number | null;
  readonly startedAt: number | null;
}

/** 停机事故件（一次非正常退出 = 一份事故件）。 */
export interface ShutdownIncident {
  readonly kind: 'shutdown-incident';
  /** 事故件 id（同时是文件名主干）。 */
  readonly incidentId: string;
  /** 检出时刻（毫秒）—— 本次启动发现「上次非正常退出」的那一刻。 */
  readonly detectedAt: number;
  /** 上次运行的身份（心跳里带的）。 */
  readonly previousRunId: string | null;
  readonly previousPid: number | null;
  readonly previousStartedAt: number | null;
  /** 上次心跳时刻（毫秒）—— 非正常退出时刻的**估计值**（SIGKILL 抓不到确切时刻）。 */
  readonly lastHeartbeatAt: number | null;
  /** 心跳距检出的时长（毫秒）。 */
  readonly heartbeatAgeMs: number | null;
  /** 上次运行的心跳窗口（毫秒）。 */
  readonly heartbeatWindowMs: number | null;
  /** 上次心跳是否已过期（过期 = 心跳停了 / 上次进程已经不在了）。 */
  readonly stale: boolean;
  /** 信号：**未知**（SIGKILL 不可捕获 ⇒ 抓不到信号，如实写未知，不编造）。 */
  readonly signal: 'unknown';
  /** 信号的人话表述（对外只这一句）。 */
  readonly signalText: '信号未知';
  /** 事故原因（一行人话）。 */
  readonly reason: string;
  /** 上次在办任务清单（开机时从任务账本读；读不到 = 空清单，如实为空）。 */
  readonly inFlightTasks: readonly ShutdownIncidentTaskSummary[];
}

/** 事故判定的裁决（纯函数产物）。 */
export type ShutdownIncidentVerdict =
  /** 没有上次运行的痕迹（首次启动 / 心跳从没写过）⇒ 不是事故。 */
  | { readonly kind: 'no-previous-run' }
  /** 上次运行有配对的正常停机记录 ⇒ 不是事故。 */
  | { readonly kind: 'clean-shutdown'; readonly clean: CleanShutdownRecord }
  /** 上次运行的进程还活着、心跳也新鲜 ⇒ 不是事故（双开保护：另一个实例正在跑）。 */
  | { readonly kind: 'previous-still-alive'; readonly previous: HeartbeatRecord; readonly heartbeatAgeMs: number }
  /** 上次运行非正常结束 ⇒ 落事故件。 */
  | {
      readonly kind: 'abnormal-exit';
      readonly previous: HeartbeatRecord;
      readonly heartbeatAgeMs: number;
      readonly stale: boolean;
    };

/**
 * 判「上次是不是非正常退出」（纯函数 —— 判据本体，不碰 IO）。
 *
 * 判据（与 SPEC 的「心跳 stale 且无正常停机记录」逐字对齐）：
 *   ① 没有上次心跳 ⇒ `no-previous-run`（没跑过 / 心跳从没写过 ⇒ 无从判起）；
 *   ② 有**与心跳配对的**正常停机记录（runId 相同）⇒ `clean-shutdown`（那次是优雅退出的）；
 *   ③ 没有配对的正常停机记录，但上次进程还活着、心跳也新鲜 ⇒ `previous-still-alive`
 *      （那是另一个实例正在跑 —— 双开保护，不是事故）；
 *   ④ 其余 ⇒ 非正常退出，落事故件。
 *
 * why 第④条不只看「心跳过期」：被 SIGKILL 的进程常常**刚拍完心跳就死了** ⇒ 心跳还很新鲜。
 *   若把「新鲜」当成「没事」，那次被杀就永远查不到（正是 S7 实钉的那个洞）。
 *   所以「过期」的判据是「心跳停了 **或** 写心跳的那个进程已经不在了」——
 *   后者由调用方用存活探针给（进程在 ⇒ 第③条，不是事故）。
 *
 * @param heartbeat 上次运行留下的心跳（读不到 = null）。
 * @param cleanShutdown 上次运行留下的正常停机记录（读不到 = null）。
 * @param now 当前时刻（毫秒）。
 * @param staleAfterMs 心跳过期阈值（毫秒）。
 * @param previousProcessAlive 上次进程是否还活着（探针；null = 判不了 ⇒ 只看心跳年龄）。
 */
export function decideShutdownIncident(input: {
  readonly heartbeat: HeartbeatRecord | null;
  readonly cleanShutdown: CleanShutdownRecord | null;
  readonly now: number;
  readonly staleAfterMs: number;
  readonly previousProcessAlive?: boolean | null;
}): ShutdownIncidentVerdict {
  const heartbeat = input.heartbeat;
  if (heartbeat === null) return { kind: 'no-previous-run' };
  const clean = input.cleanShutdown;
  if (clean !== null && clean.runId === heartbeat.runId) {
    return { kind: 'clean-shutdown', clean };
  }
  const heartbeatAgeMs = Math.max(0, input.now - heartbeat.updatedAt);
  const alive = input.previousProcessAlive;
  const expired = heartbeatAgeMs > input.staleAfterMs;
  if (alive === true && !expired) {
    return { kind: 'previous-still-alive', previous: heartbeat, heartbeatAgeMs };
  }
  return {
    kind: 'abnormal-exit',
    previous: heartbeat,
    heartbeatAgeMs,
    stale: alive === false ? true : expired,
  };
}
