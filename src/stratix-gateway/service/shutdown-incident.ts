/**
 * 文件职责：**停机事故件**的运行时节点 —— 心跳写入、开机对账、停机落正常停机记录。
 *
 * 背景（S7 红队实钉 P0，`reports/weak-model/task_1798496902600_32.md` §2.2 Q2 / §6 G2）：
 *   服务被 SIGKILL 后**零留痕** —— 180 秒观察窗数据目录零新增文件、`traceCandidates=[]`。
 *   本模块补上这条洞：服务存活期写心跳；下次启动发现「心跳停了 + 没有正常停机记录」
 *   ⇒ 落一份**停机事故件**（时间窗 / 上次在办任务清单 / 信号未知）。
 *
 * 三段职责（一个节点里三件事，因为它们共用同一个 runId 配对）：
 *   ① `start()` —— 开机对账（先读上次的心跳与正常停机记录，再写本次的心跳）+ 起心跳拍；
 *   ② 周期拍 —— 刷新心跳文件（覆盖写，恒一份 ⇒ 天然有界）；
 *   ③ `stop()` —— 优雅退出 ⇒ 落**正常停机记录**（与本次心跳同一个 runId ⇒ 下次开机认得出）。
 *
 * 判据本体在纯契约面（`src/app/services/shutdown-incident.ts`）——
 *   本模块只喂事实（心跳 / 停机记录 / 进程存活探针 / 在办任务清单）并执行动作。
 *
 * 命名纪律：叫「停机事故件 / shutdown incident」，**不叫墓碑** ——
 *   编组域的「墓碑」是已开工编组任务的 `cancelled` 终态留痕（docs/UBIQUITOUS-LANGUAGE.md §2），
 *   那是业务终态，与进程级非正常退出不是一件事，词表不共用。
 *
 * 性能（PERFORMANCE_GUIDELINES）：
 *   - 心跳拍只写**一个小文件**（几百字节）⇒ 不阻塞主线程；定时器 unref（不吊住进程退出）；
 *   - 事故件目录条数有上限（落盘层裁剪）⇒ 数据不无限增长；
 *   - 读口有条数上限 ⇒ 不无界扫目录。
 */

import { randomUUID } from 'crypto';

import {
  DEFAULT_HEARTBEAT_INTERVAL_MS,
  DEFAULT_STALE_AFTER_MS,
  decideShutdownIncident,
  type ShutdownIncident,
  type ShutdownIncidentTaskSummary,
} from '../../app/services/shutdown-incident';
import {
  listShutdownIncidents,
  readCleanShutdown,
  readHeartbeat,
  writeCleanShutdown,
  writeHeartbeat,
  writeShutdownIncident,
} from '../../app/services/shutdown-incident-node';

/** 节点装配面（端口 —— 本模块不 import 具体实现）。 */
export interface ShutdownIncidentNodeOptions {
  /** 数据目录（心跳 / 正常停机记录 / 事故件都落这里）。 */
  readonly dataDir: string;
  /** 读「上次在办任务清单」的口（缺省 = 空清单；生产由 app 层账本读口接上）。 */
  readonly readInFlightTasks?: () => readonly ShutdownIncidentTaskSummary[];
  /** 心跳窗口（毫秒；缺省 30 秒）。 */
  readonly heartbeatIntervalMs?: number;
  /** 心跳过期阈值（毫秒；缺省 90 秒 = 3 个窗口）。 */
  readonly staleAfterMs?: number;
  /** 时钟（缺省 `Date.now`；单测可注入）。 */
  readonly now?: () => number;
  /** 进程存活探针（缺省 = `process.kill(pid, 0)`；单测可注入）。 */
  readonly isProcessAlive?: (pid: number) => boolean;
  /** 本次运行的 runId（缺省 = 随机生成；单测可注入以便配对）。 */
  readonly runId?: string;
  /** 日志口（一行一条 ⇒ 开机对账在启动日志里看得见）。 */
  readonly logger?: (line: string) => void;
}

/** 停机事故件节点。 */
export interface ShutdownIncidentNode {
  /** 起（开机对账 + 写心跳 + 起拍）；幂等。 */
  start(): void;
  /** 停（落正常停机记录 + 停拍）；幂等。 */
  stop(): void;
  /** 本次启动检出的事故件（没有 ⇒ null）。 */
  readonly lastIncident: () => ShutdownIncident | null;
  /** 只读查询：列出停机事故件（新 → 旧）。 */
  readonly listIncidents: () => ShutdownIncident[];
}

/**
 * 进程存活探针（默认实现）。
 *
 * `process.kill(pid, 0)`：进程在 ⇒ 不抛（true）；不在 ⇒ 抛 ESRCH（false）；
 *   在但没权限（EPERM）⇒ 算「在」（true，保守：宁可漏报也不误报）。
 */
export function defaultProcessAliveProbe(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'EPERM') return true;
    return false;
  }
}

/**
 * 建一个停机事故件节点（心跳 + 开机对账 + 正常停机记录）。
 *
 * why 是**节点**而不是散在 boot 里：开机那一刻的判据（上次心跳 / 停机记录 / 进程存活）
 *   在生产链路上没法复现 —— 必须能注入时钟、探针与在办任务读口才单测得动。
 */
export function createShutdownIncidentNode(options: ShutdownIncidentNodeOptions): ShutdownIncidentNode {
  const clock = options.now ?? ((): number => Date.now());
  const intervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
  const staleAfterMs = options.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
  const aliveProbe = options.isProcessAlive ?? defaultProcessAliveProbe;
  const runId = options.runId ?? randomUUID();
  const startedAt = clock();
  const pid = process.pid;

  let timer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;
  let detected: ShutdownIncident | null = null;

  const writeCurrentHeartbeat = (): void => {
    writeHeartbeat(options.dataDir, {
      kind: 'gateway-heartbeat',
      runId,
      pid,
      startedAt,
      updatedAt: clock(),
      windowMs: intervalMs,
    });
  };

  /** 开机对账：上一次运行非正常退出 ⇒ 落事故件。 */
  const reconcile = (): ShutdownIncident | null => {
    const heartbeat = readHeartbeat(options.dataDir);
    const cleanShutdown = readCleanShutdown(options.dataDir);
    let alive: boolean | null = null;
    if (heartbeat !== null) {
      try {
        alive = aliveProbe(heartbeat.pid);
      } catch {
        alive = null; // 探针抛错 ⇒ 判不了（不猜成「没了」）。
      }
    }
    const verdict = decideShutdownIncident({
      heartbeat,
      cleanShutdown,
      now: clock(),
      staleAfterMs,
      previousProcessAlive: alive,
    });
    if (verdict.kind !== 'abnormal-exit') {
      if (verdict.kind === 'previous-still-alive') {
        options.logger?.(
          `[shutdown-incident] 上次运行的进程（pid ${verdict.previous.pid}）还活着 ⇒ 不判事故`,
        );
      }
      return null;
    }
    let inFlightTasks: readonly ShutdownIncidentTaskSummary[] = [];
    try {
      inFlightTasks = options.readInFlightTasks?.() ?? [];
    } catch (error) {
      options.logger?.(
        `[shutdown-incident] 在办任务清单读取失败（${error instanceof Error ? error.message : String(error)}）` +
          ' ⇒ 事故件的在办清单为空（如实为空）',
      );
    }
    const detectedAt = clock();
    const incident: ShutdownIncident = {
      kind: 'shutdown-incident',
      incidentId: `${detectedAt}-${verdict.previous.runId}`,
      detectedAt,
      previousRunId: verdict.previous.runId,
      previousPid: verdict.previous.pid,
      previousStartedAt: verdict.previous.startedAt,
      lastHeartbeatAt: verdict.previous.updatedAt,
      heartbeatAgeMs: verdict.heartbeatAgeMs,
      heartbeatWindowMs: verdict.previous.windowMs,
      stale: verdict.stale,
      signal: 'unknown',
      signalText: '信号未知',
      reason:
        '上次运行非正常退出（没有正常停机记录；信号未知 —— SIGKILL 不可捕获，抓不到信号）',
      inFlightTasks,
    };
    try {
      writeShutdownIncident(options.dataDir, incident);
    } catch (error) {
      // 落盘失败不抛（观测面不拖垮启动）：事故件没落成，但服务照常起（下次开机还会再判一次）。
      options.logger?.(
        `[shutdown-incident] 事故件落盘失败（${error instanceof Error ? error.message : String(error)}）`,
      );
      return null;
    }
    options.logger?.(
      `[shutdown-incident] 落停机事故件 ${incident.incidentId}` +
        `（上次心跳距今 ${incident.heartbeatAgeMs ?? 0}ms；在办任务 ${incident.inFlightTasks.length} 条；信号未知）`,
    );
    return incident;
  };

  return {
    start(): void {
      if (timer !== null || stopped) return;
      try {
        detected = reconcile();
      } catch (error) {
        // 对账抛错不拖垮启动（观测面不挡服务）：留一条日志照常起。
        options.logger?.(
          `[shutdown-incident] 开机对账失败（${error instanceof Error ? error.message : String(error)}）`,
        );
      }
      try {
        writeCurrentHeartbeat();
      } catch (error) {
        // 心跳写失败不拖垮启动：留一条日志，下一拍再试。
        options.logger?.(
          `[shutdown-incident] 心跳写入失败：${error instanceof Error ? error.message : String(error)}`,
        );
      }
      timer = setInterval(() => {
        try {
          writeCurrentHeartbeat();
        } catch (error) {
          // 心跳写失败不抛（观测面不拖垮服务）：留一条日志，下一拍再试。
          options.logger?.(
            `[shutdown-incident] 心跳写入失败：${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }, intervalMs);
      // Node 侧有 unref；浏览器侧没有 → 跳过（与既有巡检器同一手法）。
      (timer as unknown as { unref?: () => void }).unref?.();
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
      try {
        writeCleanShutdown(options.dataDir, {
          kind: 'gateway-clean-shutdown',
          runId,
          pid,
          startedAt,
          stoppedAt: clock(),
          reason: '优雅停机（正常停机记录）',
        });
      } catch (error) {
        options.logger?.(
          `[shutdown-incident] 正常停机记录写入失败：${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
    lastIncident: (): ShutdownIncident | null => detected,
    listIncidents: (): ShutdownIncident[] => listShutdownIncidents(options.dataDir),
  };
}
