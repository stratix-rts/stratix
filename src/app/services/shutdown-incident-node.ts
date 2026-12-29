/**
 * 文件职责：**停机事故件**的落盘 IO 层 —— 心跳文件 / 正常停机记录 / 事故件文件的读写。
 *
 * why 与纯契约面（`shutdown-incident.ts`）分开：判据是纯函数（谁都能引、都能单测），
 *   IO 一律落这一层（Node 内建只出现在这里）。
 *
 * 落点（都在数据目录下 —— 与 SQLite / world-snapshot 同源）：
 *   - `<dataDir>/gateway-heartbeat.json`        心跳（服务存活期周期刷新；覆盖写，恒一份）
 *   - `<dataDir>/gateway-clean-shutdown.json`   正常停机记录（优雅退出一行；覆盖写，恒一份）
 *   - `<dataDir>/shutdown-incidents/<id>.json`  停机事故件（追加；目录条数有上限）
 *
 * 写盘纪律：
 *   - 全部走 **同步 + 原子替换**（先写 `.tmp` 再 `rename`）——
 *     心跳与正常停机记录都要经得起「进程下一秒就没了」（SIGKILL 前后各落一份）；
 *     异步写在优雅退出那一刻会被 `process.exit` 截断 ⇒ 那种写法等于没写。
 *   - 同步写只碰**小文件**（几百字节）⇒ 不阻塞主线程（PERFORMANCE_GUIDELINES）。
 *   - 事故件目录**有上限**（`MAX_SHUTDOWN_INCIDENTS`）⇒ 数据不无限增长。
 *
 * 禁止事项：
 *   1. 在这里判事故（判据在 `shutdown-incident.ts`）；
 *   2. 往事故件里写「信号 = SIGKILL」之类的猜测（抓不到信号 ⇒ 如实写「信号未知」）；
 *   3. 无界读目录（读口有条数上限）。
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'fs';
import path from 'path';

import {
  CLEAN_SHUTDOWN_FILENAME,
  HEARTBEAT_FILENAME,
  MAX_SHUTDOWN_INCIDENT_READ,
  MAX_SHUTDOWN_INCIDENTS,
  SHUTDOWN_INCIDENT_DIRNAME,
  SHUTDOWN_INCIDENT_SUFFIX,
  type CleanShutdownRecord,
  type HeartbeatRecord,
  type ShutdownIncident,
} from './shutdown-incident';

/** 心跳文件路径。 */
export function heartbeatFilePath(dataDir: string): string {
  return path.join(dataDir, HEARTBEAT_FILENAME);
}

/** 正常停机记录路径。 */
export function cleanShutdownFilePath(dataDir: string): string {
  return path.join(dataDir, CLEAN_SHUTDOWN_FILENAME);
}

/** 事故件目录路径。 */
export function incidentDirPath(dataDir: string): string {
  return path.join(dataDir, SHUTDOWN_INCIDENT_DIRNAME);
}

/** 原子写（先写 `.tmp` 再改名 ⇒ 读者永远看不到半截文件）。 */
function writeJsonAtomic(targetPath: string, payload: unknown): void {
  const tmpPath = `${targetPath}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  renameSync(tmpPath, targetPath);
}

/** 确保数据目录在位（幂等；目录不在 ⇒ 建出来 —— 心跳写不因为目录没建就炸）。 */
function ensureDataDir(dataDir: string): void {
  mkdirSync(dataDir, { recursive: true });
}

/** 读 JSON（读不到 / 坏 JSON ⇒ null —— 不抛：观测面不因坏文件炸掉启动）。 */
function readJson(filePath: string): unknown {
  try {
    if (!existsSync(filePath)) return null;
    return JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
  } catch {
    return null;
  }
}

/** 形状收窄（坏形状 ⇒ null）。 */
function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

function asStringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function asNumberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** 读心跳（读不到 / 形状不对 ⇒ null）。 */
export function readHeartbeat(dataDir: string): HeartbeatRecord | null {
  const raw = asRecord(readJson(heartbeatFilePath(dataDir)));
  if (raw === null) return null;
  const runId = asStringOrNull(raw.runId);
  const updatedAt = asNumberOrNull(raw.updatedAt);
  const startedAt = asNumberOrNull(raw.startedAt);
  const pid = asNumberOrNull(raw.pid);
  if (runId === null || updatedAt === null || startedAt === null || pid === null) return null;
  return {
    kind: 'gateway-heartbeat',
    runId,
    pid,
    startedAt,
    updatedAt,
    windowMs: asNumberOrNull(raw.windowMs) ?? 0,
  };
}

/** 读正常停机记录（读不到 / 形状不对 ⇒ null）。 */
export function readCleanShutdown(dataDir: string): CleanShutdownRecord | null {
  const raw = asRecord(readJson(cleanShutdownFilePath(dataDir)));
  if (raw === null) return null;
  const runId = asStringOrNull(raw.runId);
  const stoppedAt = asNumberOrNull(raw.stoppedAt);
  const startedAt = asNumberOrNull(raw.startedAt);
  const pid = asNumberOrNull(raw.pid);
  if (runId === null || stoppedAt === null || startedAt === null || pid === null) return null;
  return {
    kind: 'gateway-clean-shutdown',
    runId,
    pid,
    startedAt,
    stoppedAt,
    reason: asStringOrNull(raw.reason) ?? '',
  };
}

/** 写心跳（覆盖写 —— 心跳恒一份，天然有界）。 */
export function writeHeartbeat(dataDir: string, record: HeartbeatRecord): void {
  ensureDataDir(dataDir);
  writeJsonAtomic(heartbeatFilePath(dataDir), record);
}

/** 写正常停机记录（覆盖写 —— 恒一份，天然有界）。 */
export function writeCleanShutdown(dataDir: string, record: CleanShutdownRecord): void {
  ensureDataDir(dataDir);
  writeJsonAtomic(cleanShutdownFilePath(dataDir), record);
}

/** 事故件文件路径（由事故件 id 推）。 */
export function incidentFilePath(dataDir: string, incidentId: string): string {
  return path.join(incidentDirPath(dataDir), `${incidentId}${SHUTDOWN_INCIDENT_SUFFIX}`);
}

/**
 * 落一份停机事故件（追加写；返回落点路径）。
 *
 * 目录条数有上限：超出 `MAX_SHUTDOWN_INCIDENTS` 时按最旧裁剪（文件名以检出时刻开头 ⇒ 名字序 = 时刻序）。
 */
export function writeShutdownIncident(dataDir: string, incident: ShutdownIncident): string {
  const dir = incidentDirPath(dataDir);
  mkdirSync(dir, { recursive: true });
  const target = incidentFilePath(dataDir, incident.incidentId);
  writeJsonAtomic(target, incident);
  pruneIncidents(dir);
  return target;
}

/** 裁剪事故件目录（保留最新 N 条）。 */
function pruneIncidents(dir: string): void {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  const files = entries
    .filter((name) => name.endsWith(SHUTDOWN_INCIDENT_SUFFIX))
    .sort();
  const excess = files.length - MAX_SHUTDOWN_INCIDENTS;
  if (excess <= 0) return;
  for (const name of files.slice(0, excess)) {
    try {
      rmSync(path.join(dir, name), { force: true });
    } catch {
      // 裁剪失败不抛（观测面不因为一条旧事故件删不掉就挡住启动）。
    }
  }
}

/** 事故件形状收窄（坏形状 ⇒ null）。 */
function asIncident(value: unknown): ShutdownIncident | null {
  const raw = asRecord(value);
  if (raw === null) return null;
  const incidentId = asStringOrNull(raw.incidentId);
  const detectedAt = asNumberOrNull(raw.detectedAt);
  if (incidentId === null || detectedAt === null) return null;
  const tasks = Array.isArray(raw.inFlightTasks) ? raw.inFlightTasks : [];
  return {
    kind: 'shutdown-incident',
    incidentId,
    detectedAt,
    previousRunId: asStringOrNull(raw.previousRunId),
    previousPid: asNumberOrNull(raw.previousPid),
    previousStartedAt: asNumberOrNull(raw.previousStartedAt),
    lastHeartbeatAt: asNumberOrNull(raw.lastHeartbeatAt),
    heartbeatAgeMs: asNumberOrNull(raw.heartbeatAgeMs),
    heartbeatWindowMs: asNumberOrNull(raw.heartbeatWindowMs),
    stale: raw.stale === true,
    signal: 'unknown',
    signalText: '信号未知',
    reason: asStringOrNull(raw.reason) ?? '',
    inFlightTasks: tasks
      .map((item) => asRecord(item))
      .filter((item): item is Record<string, unknown> => item !== null)
      .map((item) => ({
        taskId: asStringOrNull(item.taskId) ?? '',
        status: asStringOrNull(item.status) ?? 'unknown',
        characterId: asStringOrNull(item.characterId),
        missionId: asStringOrNull(item.missionId),
        instanceId: asStringOrNull(item.instanceId),
        source: asStringOrNull(item.source),
        driver: asStringOrNull(item.driver),
        createdAt: asNumberOrNull(item.createdAt),
        startedAt: asNumberOrNull(item.startedAt),
      })),
  };
}

/**
 * 列出停机事故件（**只读**查询入口的底座；按检出时刻倒序）。
 *
 * 读口有上限（`MAX_SHUTDOWN_INCIDENT_READ` 条）⇒ 不无界扫目录。
 */
export function listShutdownIncidents(dataDir: string): ShutdownIncident[] {
  const dir = incidentDirPath(dataDir);
  let entries: string[];
  try {
    if (!existsSync(dir)) return [];
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  const files = entries
    .filter((name) => name.endsWith(SHUTDOWN_INCIDENT_SUFFIX))
    .sort()
    .reverse()
    .slice(0, MAX_SHUTDOWN_INCIDENT_READ);
  const incidents: ShutdownIncident[] = [];
  for (const name of files) {
    const incident = asIncident(readJson(path.join(dir, name)));
    if (incident !== null) incidents.push(incident);
  }
  incidents.sort((left, right) => right.detectedAt - left.detectedAt);
  return incidents;
}

/** 读一份事故件（按 id；读不到 ⇒ null）。 */
export function readShutdownIncident(dataDir: string, incidentId: string): ShutdownIncident | null {
  return asIncident(readJson(incidentFilePath(dataDir, incidentId)));
}
