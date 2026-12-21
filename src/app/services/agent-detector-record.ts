/**
 * 文件职责：**探测记录的落盘与读回**（@since task_1797400632662_18，mission_1797400544189_18 R1）——
 *   把 {@link AgentProbeRecord}（launchPath / 安装来源 / 版本 / 认证观测 / 逐阶段耗时）
 *   写成**一份一个 kind** 的 JSON 档案，供运维与看板读回。
 *
 * ============ 落盘纪律 ============
 *   1. **不落秘密** —— 落盘前整份 JSON 再过一遍脱敏（redactSecretShapedText）：
 *      探测记录本身不含凭据内容（认证面只记文件**名**与变量**名**），
 *      但外部命令的输出片段可能夹带 ⇒ 落盘前统一涂一遍，不靠「源头应该干净」的假设；
 *   2. **有界** —— 单份记录有字节上限；诊断条数有上限（探测侧已封）⇒ 档案不会无限长；
 *   3. **有界（条数）** —— 一 kind 一文件（同名覆盖），天然封顶 13 份（探测名单条数），
 *      不会随探测轮数无限增长；
 *   4. **原子写** —— 先写 `.tmp` 再 rename：断电 / 并发读不会读到半截 JSON。
 *
 * 运行位置：Node 环境（Electron 主进程 / 纯 Node 皆可）。
 *
 * @since task_1797894913622_12：**有了生产调用方** —— service 侧探测接线
 *   （stratix-gateway/service/agent-detection.ts）在拿到探测记录面（onRecord）时落盘，
 *   于是 auth 观测与逐阶段耗时 / 降级路径在生产上**可见**（此前只有测试调用本模块）。
 */

import fs from 'fs';
import path from 'path';

import { redactSecretShapedText, type AgentProbeRecord } from './agent-detector';

/** 探测档案目录名（挂在数据目录下）。 */
export const AGENT_PROBE_RECORD_DIRNAME = 'agent-probes';

/** 单份探测档案的字节上限（perf：进磁盘的数据不许无界）。 */
export const MAX_PROBE_RECORD_BYTES = 64 * 1024;

/** 探测档案文件：`<dataDir>/agent-probes/<kind>.json`。 */
export function probeRecordFile(dataDir: string, kind: string): string {
  return path.join(dataDir, AGENT_PROBE_RECORD_DIRNAME, `${kind}.json`);
}

/** 落盘形状（与 {@link AgentProbeRecord} 一一对应；字段名固定，便于外部工具读）。 */
export interface PersistedProbeRecord {
  readonly kind: string;
  readonly tier: string;
  readonly probedAt: string;
  readonly durationMs: number;
  readonly launchPath: string | null;
  readonly installSource: string | null;
  readonly installSourceNote: string | null;
  readonly version: string | null;
  readonly detectionStatus: string;
  readonly installed: boolean;
  readonly auth: {
    readonly status: string;
    readonly presentFiles: readonly string[];
    readonly presentEnvVars: readonly string[];
    readonly note: string;
  };
  readonly stages: readonly {
    readonly stage: string;
    readonly durationMs: number;
    readonly outcome: string;
    readonly reason: string | null;
    readonly fallback: string | null;
  }[];
  readonly diagnostics: readonly string[];
}

/**
 * 记录 → 落盘形状（纯函数；不含 IO）。
 * why 单独一步：落盘形状是**对外契约**（外部工具 / 看板按字段名读），
 *   与探测内部形状解耦 —— 内部加字段不必改外部契约，反之亦然。
 */
export function toPersistedRecord(record: AgentProbeRecord): PersistedProbeRecord {
  return {
    kind: record.detection.kind,
    tier: record.detection.tier,
    probedAt: record.probedAt,
    durationMs: record.durationMs,
    launchPath: record.launchPath,
    installSource: record.installSource.kind,
    installSourceNote: record.installSource.note,
    version: record.detection.version,
    detectionStatus: record.detection.status,
    installed: record.detection.installed,
    auth: {
      status: record.auth.status,
      presentFiles: record.auth.presentFiles,
      presentEnvVars: record.auth.presentEnvVars,
      note: record.auth.note,
    },
    stages: record.stages.map((stage) => ({
      stage: stage.stage,
      durationMs: stage.durationMs,
      outcome: stage.outcome,
      reason: stage.reason,
      fallback: stage.fallback,
    })),
    diagnostics: record.diagnostics,
  };
}

/**
 * 记录 → JSON 文本（脱敏 + 有界）。
 * 脱敏口径：整份 JSON 过一遍秘密形状涂除 —— 宁可误伤（把一段像 token 的字面量涂掉），
 *   不可漏放（凭据进明文档案）。
 */
export function serializeProbeRecord(record: AgentProbeRecord): string {
  const json = JSON.stringify(toPersistedRecord(record), null, 2);
  const safe = redactSecretShapedText(json);
  return safe.length > MAX_PROBE_RECORD_BYTES
    ? `${safe.slice(0, MAX_PROBE_RECORD_BYTES)}\n…（已按上限截断）`
    : safe;
}

/** 落盘选项。 */
export interface PersistProbeRecordOptions {
  /** 数据根目录（缺省由调用方给；本函数不猜全局路径）。 */
  readonly dataDir: string;
}

/**
 * 落一份探测档案（原子写：先 `.tmp` 再 rename）。
 * 返回落盘路径；失败抛错（调用方决定要不要降级 —— **不许静默丢档**）。
 */
export function persistProbeRecord(
  record: AgentProbeRecord,
  options: PersistProbeRecordOptions
): string {
  const file = probeRecordFile(options.dataDir, record.detection.kind);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, serializeProbeRecord(record), 'utf8');
  fs.renameSync(tmp, file);
  return file;
}

/**
 * 落盘结果（不抛版本 —— 生产接线用）。
 * why 另起一个不抛的入口：探测是后台跑的，落盘失败**不许掀翻整轮探测**，
 *   但也**不许静默丢档** ⇒ 失败带原因回来，由调用方记日志。
 */
export type ProbeRecordPersistResult =
  | { readonly ok: true; readonly file: string }
  | { readonly ok: false; readonly error: string };

/**
 * 落一份探测档案，**不抛错**（失败把原因带回来）。
 * why 与 {@link persistProbeRecord} 并存：抛错版给「必须落成功」的调用方（测试），
 *   不抛版给生产接线（后台探测不该因一次 IO 失败而中断）。
 */
export function tryPersistProbeRecord(
  record: AgentProbeRecord,
  options: PersistProbeRecordOptions
): ProbeRecordPersistResult {
  try {
    return { ok: true, file: persistProbeRecord(record, options) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * 落一批探测档案（同 kind 覆盖；返回落盘路径列表）。
 * why 一份一份落：一份坏了不影响其余（批量写成一个文件则一坏全坏）。
 */
export function persistProbeRecords(
  records: readonly AgentProbeRecord[],
  options: PersistProbeRecordOptions
): string[] {
  return records.map((record) => persistProbeRecord(record, options));
}

/** 读回一份探测档案；文件不存在 / 坏 JSON ⇒ null（不抛 —— 读档案不该掀翻调用方）。 */
export function readProbeRecord(
  dataDir: string,
  kind: string
): PersistedProbeRecord | null {
  const file = probeRecordFile(dataDir, kind);
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    return parsed as PersistedProbeRecord;
  } catch {
    return null;
  }
}
