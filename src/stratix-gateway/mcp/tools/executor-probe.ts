/**
 * 文件职责：**执行体接入探针（探针 T1–T5）+ 验证套件（V1–V6）** 的 MCP 工具面 ——
 *   `stratix_executor_probe`（对执行体跑五步只读探针，逐步给判据输出）与
 *   `stratix_executor_verify`（跑验证套件 V1–V6，全部只读）。
 *   依据：reports/design/executor-capability-matrix.md §2.4（标准化接入协议草案：
 *   探针步骤 → 能力声明 → adapter 配置 → 验证套件 → 黑盒降级默认）。
 * 输入：工具入参（kind / steps / probe_cli_flags）+ 本机只读执行体存储。
 * 输出：逐步判据结果 + 三格能力判定（canSteer / canReadSession / canProbe）+ 黑盒降级成因。
 *
 * ============ 判据单源（模式与 ask-progress.ts 同款） ============
 *   **判据逻辑是本文件里的纯函数**（judgeT1Storage … judgeT5DeadReadback +
 *   deriveProbeCapabilities）：只吃「证据对象」，不碰文件系统；
 *   本文件的另一半只做**证据搬运**（只读 fs / 只读 sqlite / 只读 CLI --help）。
 *   规则与执行分家 ⇒ 判据能被单测钉住，搬运层换了判据不动。
 *
 * ============ 只读纪律（硬约束） ============
 *   1. 会话存储**只读**：不写、不 append、不删、不 mv；sqlite 一律 `-readonly` +
 *      `immutable=1` 打开（连 WAL 都不碰 ⇒ 绝不产生写锁）；
 *   2. 不 spawn 执行体的**会话**（不跑 kimi/claude 的真会话，只读它们留下的存储）；
 *      唯一允许的 spawn 是 `<cli> --help`（纯读帮助文本，且默认关闭）；
 *   3. 扫描**有界**：目录条数 / 读取字节 / 尾条数都有上限（见本文件顶部的限额常量）——
 *      执行体存储可能很大，无界扫描会拖垮宿主。
 *
 * ============ 黑盒降级默认（§2.4 T5） ============
 *   探针失败 / 证据不足 ⇒ 该能力落**最保守档**（no），响应里明示
 *   `degraded` 与逐条 `degraded_reasons`（哪个能力 / 哪一步 / 为什么）。
 *   **不许把 unknown 冒充 verified**：五步里任何一步的「定不了」（unknown）
 *   都不会被当成「有能力」。
 *
 * 禁止事项：
 *   1. 在这里做写操作 —— 本文件与它挂的整套验证面**只读**；
 *   2. 在这里另立一份能力声明 —— 判定等级的事实源在
 *      src/app/services/cli-transport/adapters/capability-registry.ts
 *      （能力级）与 manifest.ts（证据态），本文件只产出**观测**结果；
 *   3. 把「没找到」写成「没有」 —— 定不了就是 unknown（判据里 fail 与 unknown 严格分开）。
 */

import { execFile } from 'child_process';
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { promisify } from 'util';

import type { ProbeVerdict } from '../../../core/session/executor-capabilities';
import { buildSessionTailText, type SessionTailItem } from '../../../core/session/session-tail';
import { optionalBoolean, optionalString, optionalStringArray } from '../args';
import { McpToolError, toToolResult } from '../envelope';
import type { ToolSpec } from '../types';

// ============================================================================
// 限额常量（perf 硬约束：执行体存储可能很大，扫描必须有界）
// ============================================================================

/** 目录扫描条数上限（单层）。 */
const MAX_SCAN_ENTRIES = 2000;

/** 会话目录扫描上限（跨层累计）。 */
const MAX_SESSION_SCAN = 400;

/** 尾读字节上限（从文件尾往回读；超了只读这一段）。 */
const MAX_TAIL_BYTES = 256 * 1024;

/** 尾部条数上限（§2.2.1 的 N = 20；core 的 buildSessionTailText 也会夹一道）。 */
const MAX_TAIL_EVENTS = 20;

/** 单条事件的原始文本上限（码点）—— 防止一条超长行把内存吃光。 */
const MAX_RAW_ITEM_CODE_POINTS = 2000;

/** 压缩会话文件的大小上限（字节）：超了不���压（省内存），判 unknown。 */
const MAX_ZSTD_BYTES = 32 * 1024 * 1024;

/** 存储新鲜度上限（毫秒）：mtime 距今超过它 ⇒ T1 只算 partial（存储在，但不新鲜）。 */
const DEFAULT_FRESH_WITHIN_MS = 30 * 60 * 1000;

/** 探活信号过期上限（毫秒）：信号比这还老 ⇒ T4 只算 partial。 */
const DEFAULT_STALE_AFTER_MS = 15 * 60 * 1000;

/** CLI --help 探测超时（毫秒）。 */
const CLI_HELP_TIMEOUT_MS = 5000;

/** 内置七家（探针覆盖的执行体）。 */
export const EXECUTOR_PROBE_KINDS: readonly string[] = [
  'claude-code',
  'codex',
  'dsh',
  'kimi',
  'minimax',
  'openclaw',
  'opencode',
];

// ============================================================================
// 词表与形状
// ============================================================================

/** 探针步骤 id（草案 §2.4 的 T1–T5）。 */
export type ProbeStepId = 'T1' | 'T2' | 'T3' | 'T4' | 'T5';

/**
 * 一步的判据结论（四值，语义互斥）：
 *   - pass    ：判据成立（有据）；
 *   - partial ：部分成立 / 受限（有据，但不够强）；
 *   - fail    ：**明确不成立**（有明确负向证据）；
 *   - unknown ：**定不了**（证据不足）。
 *
 * why fail 与 unknown 必须分开：fail 是「实测没有」，unknown 是「没测出来」。
 *   把两者混成一个 ⇒ 「没装」会被说成「不支持」—— manifest 侧的口径铁律
 *   （未观测 ⇒ 保持 unknown；unsupported 只给「明确没有」）在这里同样生效。
 */
export type ProbeStepVerdict = 'pass' | 'partial' | 'fail' | 'unknown';

/** 一步的判据输出。 */
export interface ProbeStepResult {
  readonly step: ProbeStepId;
  readonly name: string;
  readonly verdict: ProbeStepVerdict;
  /** 是否「判据完全成立」（= verdict === 'pass'）。 */
  readonly ok: boolean;
  /** 判据说明（人读：这一步到底查了什么、结论是什么）。 */
  readonly detail: string;
  /** 证据（路径 / 表名 / 条数；只读观测到的）。 */
  readonly evidence: readonly string[];
  /** 成因码（fail / unknown 时给：为什么落这一档）。 */
  readonly cause: string | null;
}

/** T1 证据：存储定位（路径存在 + mtime 新鲜度）。 */
export interface T1Evidence {
  readonly located: boolean;
  readonly path: string | null;
  readonly mtimeMs: number | null;
  readonly nowMs: number;
  readonly freshWithinMs: number;
}

/** T2 证据：读口验证（能读出 ≥1 条可解析事件 + 能取最后 20 条）。 */
export interface T2Evidence {
  readonly determinable: boolean;
  readonly path: string | null;
  readonly totalLines: number;
  readonly parseableLines: number;
  readonly tailCount: number;
  readonly tailText: string;
  readonly truncated: boolean;
}

/** T3 证据：活体注入口探测（存储面注入表 / 目录 + 通道面 CLI 旗标）。 */
export interface T3Evidence {
  readonly determinable: boolean;
  /** 找到的存储面注入口（表名 / 目录名）。 */
  readonly storageSurfaces: readonly string[];
  /** 通道面是否探测过（没探过 ⇒ 判据只能落 unknown）。 */
  readonly channelChecked: boolean;
  /** 通道面有没有 steer/inject/ask 旗标。 */
  readonly channelEntry: boolean;
}

/** T4 证据：探活信号（pid 文件 / mtime 增长 / 租约 / 锁文件）。 */
export interface T4Evidence {
  readonly determinable: boolean;
  readonly signals: readonly string[];
  readonly signalAgeMs: number | null;
  readonly staleAfterMs: number;
}

/** T5 证据：死任务验读（反查死会话并读出最后 20 条）。 */
export interface T5Evidence {
  readonly determinable: boolean;
  readonly deadSessionsFound: number;
  readonly deadTailCount: number;
  readonly causeSummary: string | null;
}

/** 一次探针的五步证据（搬运层产出，判据层消费）。 */
export interface ProbeEvidenceBundle {
  readonly kind: string;
  readonly t1: T1Evidence;
  readonly t2: T2Evidence;
  readonly t3: T3Evidence;
  readonly t4: T4Evidence;
  readonly t5: T5Evidence;
  /** 会话读口定位（读得到才有）。 */
  readonly sessionTail: { readonly path: string; readonly format: string } | null;
}

/** 三格能力判定 + 黑盒降级账。 */
export interface ProbeCapabilityVerdicts {
  readonly canSteer: ProbeVerdict;
  readonly canReadSession: ProbeVerdict;
  readonly canProbe: ProbeVerdict;
  /** 是否发生黑盒降级（证据不足 ⇒ 落最保守档）。 */
  readonly degraded: boolean;
  /** 逐条降级成因（哪个能力 / 哪一步 / 为什么）。 */
  readonly degradedReasons: readonly string[];
}

/** 一个执行体的探针报告。 */
export interface ExecutorProbeReport {
  readonly kind: string;
  readonly checkedAt: string;
  readonly steps: readonly ProbeStepResult[];
  readonly capabilities: ProbeCapabilityVerdicts;
  readonly sessionTail: { readonly path: string; readonly format: string } | null;
}

// ============================================================================
// 判据纯函数（判据单源 —— 不碰文件系统）
// ============================================================================

/** 把毫秒差说成人话（粗粒度即可：只用于留证文案）。 */
function formatAge(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)}min`;
  if (ms < 86_400_000) return `${Math.round(ms / 3_600_000)}h`;
  return `${Math.round(ms / 86_400_000)}d`;
}

/** 组装一步的判据结果。 */
function step(
  id: ProbeStepId,
  name: string,
  verdict: ProbeStepVerdict,
  detail: string,
  evidence: readonly string[],
  cause: string | null
): ProbeStepResult {
  return { step: id, name, verdict, ok: verdict === 'pass', detail, evidence, cause };
}

/**
 * T1 判据：**存储定位**（路径存在且 mtime 新鲜）。
 *
 * 口径：定位不到 ⇒ fail（明确没有这个存储）；定位到但 mtime 读不到 ⇒ unknown（定不了）；
 * 定位到但 mtime 老 ⇒ partial（存储在，但「最新会话」不新鲜）。
 */
export function judgeT1Storage(evidence: T1Evidence): ProbeStepResult {
  if (!evidence.located || evidence.path === null) {
    return step(
      'T1',
      '存储定位',
      'fail',
      '存储定位失败：执行体会话存储没定位到（存储根不存在 / 目录形态与已知形态不符）',
      [],
      'storage-not-located'
    );
  }
  if (evidence.mtimeMs === null) {
    return step(
      'T1',
      '存储定位',
      'unknown',
      `定位到 ${evidence.path}，但 mtime 读不到（权限 / 不是普通文件）—— 存储在不在定不了`,
      [evidence.path],
      'mtime-unreadable'
    );
  }
  const age = Math.max(0, evidence.nowMs - evidence.mtimeMs);
  const fresh = age <= evidence.freshWithinMs;
  return step(
    'T1',
    '存储定位',
    fresh ? 'pass' : 'partial',
    `定位到 ${evidence.path}；mtime 距今 ${formatAge(age)}（新鲜度上限 ${formatAge(evidence.freshWithinMs)}）`,
    [evidence.path],
    fresh ? null : 'storage-stale'
  );
}

/**
 * T2 判据：**读口验证**（能读出 ≥1 条可解析事件，能取最后 20 条）。
 *
 * 口径：读口定位不到 ⇒ fail；读到但**一条都解析不出来** ⇒ fail（读口坏了）；
 * 解析出事件但**取不满 20 条**（本该有 20 条却只取到更少）⇒ partial。
 */
export function judgeT2ReadPort(evidence: T2Evidence): ProbeStepResult {
  if (!evidence.determinable) {
    return step(
      'T2',
      '读口验证',
      'unknown',
      '读口定不了：读取通道不可用（解压能力缺失 / sqlite 驱动缺失 / 读出错）',
      [],
      'read-port-undeterminable'
    );
  }
  if (evidence.path === null) {
    return step(
      'T2',
      '读口验证',
      'fail',
      '读口定位失败：会话文件没定位到（T1 未过 / 文件形态与已知形态不符）',
      [],
      'read-port-not-located'
    );
  }
  if (evidence.parseableLines === 0) {
    return step(
      'T2',
      '读口验证',
      'fail',
      `读到 ${evidence.totalLines} 行但**一条都解析不出来**（读口坏了，不是「没有事件」）`,
      [evidence.path],
      'no-parseable-event'
    );
  }
  const expected = Math.min(MAX_TAIL_EVENTS, evidence.parseableLines);
  if (evidence.tailCount < expected) {
    return step(
      'T2',
      '读口验证',
      'partial',
      `解析出 ${evidence.parseableLines} 条可解析事件，但尾部只取到 ${evidence.tailCount} 条（应取 ${expected} 条）`,
      [evidence.path],
      'tail-short'
    );
  }
  return step(
    'T2',
    '读口验证',
    'pass',
    `解析出 ${evidence.parseableLines} 条可解析事件，尾部取到 ${evidence.tailCount} 条${evidence.truncated ? '（按 §2.2.1 截断）' : ''}`,
    [evidence.path],
    null
  );
}

/**
 * T3 判据：**活体注入口探测**（注入队列表 / 目录 / CLI 旗标任一存在）。
 *
 * 口径：存储面与通道面都探过、都没找到 ⇒ fail（明确没有）；
 * 存储面或通道面**没探过** ⇒ unknown（定不了）—— 不许拿「没找到」冒充「没有」；
 * 只有一面有 ⇒ partial（存得下不等于投得进去）。
 */
export function judgeT3Injection(evidence: T3Evidence): ProbeStepResult {
  const surfaces = [...evidence.storageSurfaces];
  if (!evidence.determinable) {
    return step(
      'T3',
      '活体注入口探测',
      'unknown',
      '注入口定不了：存储面读不了（存储根不存在 / 不可读）',
      surfaces,
      'injection-surface-undeterminable'
    );
  }
  if (surfaces.length > 0 && evidence.channelEntry) {
    return step(
      'T3',
      '活体注入口探测',
      'pass',
      `存储面有注入口（${surfaces.join('、')}）且通道面有 steer/inject/ask 旗标`,
      surfaces,
      null
    );
  }
  if (surfaces.length > 0) {
    return step(
      'T3',
      '活体注入口探测',
      'partial',
      `存储面有注入口（${surfaces.join('、')}）但通道面无入口（存得下不等于投得进去）`,
      surfaces,
      'storage-only'
    );
  }
  if (evidence.channelChecked && evidence.channelEntry) {
    return step(
      'T3',
      '活体注入口探测',
      'partial',
      '通道面有 steer/inject/ask 旗标但存储面没有注入口',
      ['cli:--help'],
      'channel-only'
    );
  }
  if (evidence.channelChecked) {
    return step(
      'T3',
      '活体注入口探测',
      'fail',
      '存储面与通道面都探过，都没有注入口（明确没有 —— 不是没探到）',
      ['cli:--help'],
      'no-injection-surface'
    );
  }
  return step(
    'T3',
    '活体注入口探测',
    'unknown',
    '存储面没有注入口，且通道面（CLI --help）本轮未探测 ⇒ 定不了，不冒充「明确没有」',
    surfaces,
    'channel-not-probed'
  );
}

/**
 * T4 判据：**探活信号探测**（pid 文件 / mtime 增长 / 租约 / 锁文件任一存在）。
 *
 * 口径：一个都没有 ⇒ fail（明确没有非产出证据的探活信号）；
 * 有但过期 ⇒ partial（有信号但不新鲜）；定不了 ⇒ unknown。
 */
export function judgeT4Liveness(evidence: T4Evidence): ProbeStepResult {
  if (!evidence.determinable) {
    return step(
      'T4',
      '探活信号探测',
      'unknown',
      '探活信号定不了：存储面读不了',
      [],
      'liveness-signal-undeterminable'
    );
  }
  if (evidence.signals.length === 0) {
    return step(
      'T4',
      '探活信号探测',
      'fail',
      '没有找到任何非产出证据的探活信号（pid 文件 / 租约 / 锁文件 / 增长中的 mtime）',
      [],
      'no-liveness-signal'
    );
  }
  if (evidence.signalAgeMs !== null && evidence.signalAgeMs > evidence.staleAfterMs) {
    return step(
      'T4',
      '探活信号探测',
      'partial',
      `找到探活信号（${evidence.signals.join('、')}），但最新的一条距今 ${formatAge(evidence.signalAgeMs)}（过期上限 ${formatAge(evidence.staleAfterMs)}）`,
      evidence.signals,
      'liveness-signal-stale'
    );
  }
  return step(
    'T4',
    '探活信号探测',
    'pass',
    `找到非产出证据的探活信号（${evidence.signals.join('、')}）`,
    evidence.signals,
    null
  );
}

/**
 * T5 判据：**死任务验读**（能从 session 桶反查到死会话并读出最后 20 条）。
 *
 * 口径：反查不到死会话 ⇒ unknown（**无主体**，不是能力不足 —— 这一条是黑盒降级的唯一例外）；
 * 反查到了但读不出尾 ⇒ fail（死后读口坏了）；读得出 ⇒ pass。
 */
export function judgeT5DeadReadback(evidence: T5Evidence): ProbeStepResult {
  if (!evidence.determinable) {
    return step(
      'T5',
      '死任务验读',
      'unknown',
      '死会话反查定不了：会话桶读不了',
      [],
      'dead-session-undeterminable'
    );
  }
  if (evidence.deadSessionsFound === 0) {
    return step(
      'T5',
      '死任务验读',
      'unknown',
      '没反查到死会话样本（无主体，不是能力不足）—— 死后读口未验读',
      [],
      'no-dead-session-sample'
    );
  }
  if (evidence.deadTailCount === 0) {
    return step(
      'T5',
      '死任务验读',
      'fail',
      `反查到 ${evidence.deadSessionsFound} 个死会话，但一条尾部都读不出来（死后读口坏了）`,
      [],
      'dead-tail-unreadable'
    );
  }
  return step(
    'T5',
    '死任务验读',
    'pass',
    `反查到 ${evidence.deadSessionsFound} 个死会话，读出 ${evidence.deadTailCount} 条尾部${evidence.causeSummary ? `；死因摘要：${evidence.causeSummary}` : ''}`,
    ['dead-session-bucket'],
    null
  );
}

/**
 * 三格能力推导 + **黑盒降级默认**（§2.4 T5）。
 *
 * 口径（逐格，**不是**整体一刀切 —— 一格定不了不许把别的格也拖下水）：
 *   - canSteer       ← T3：pass⇒yes / partial⇒partial / fail|unknown⇒no；
 *   - canReadSession ← T2（+ T5）：T2 pass 且 T5 不 fail⇒yes；T2 pass 而 T5 fail⇒partial（活体可读、死后读不了）；
 *                      T2 partial⇒partial；T2 fail⇒no（明确没有读口）；T2 unknown⇒no（证据不足 ⇒ 降级）；
 *   - canProbe       ← T4：pass⇒yes / partial⇒partial / fail|unknown⇒no；
 *   - **T1 没定位到存储 ⇒ 整体黑盒**：三格全 no（没有任何下游事实可建立）。
 *
 * 降级账（`degraded` / `degradedReasons`）只收**证据不足**（unknown）的成因：
 *   「明确没有」（fail）是实测结论，不是降级 —— 把两者混在一起会让
 *   「claude-code 没有注入口」被说成「claude-code 没测出来」。
 */
export function deriveProbeCapabilities(
  steps: readonly ProbeStepResult[]
): ProbeCapabilityVerdicts {
  const pick = (id: ProbeStepId): ProbeStepResult | undefined =>
    steps.find((item) => item.step === id);
  const t1 = pick('T1');
  const t2 = pick('T2');
  const t3 = pick('T3');
  const t4 = pick('T4');
  const t5 = pick('T5');
  const reasons: string[] = [];

  // ① 全局黑盒：存储都没定位到 ⇒ 什么都不许信。
  if (t1 === undefined || t1.verdict === 'fail' || t1.verdict === 'unknown') {
    reasons.push(
      `T1 存储定位${t1 === undefined ? '缺失' : t1.verdict === 'fail' ? '失败' : '证据不足'} ⇒ 整体按黑盒处理（三格全 no）：${t1?.detail ?? 'T1 未产出'}`
    );
    return { canSteer: 'no', canReadSession: 'no', canProbe: 'no', degraded: true, degradedReasons: reasons };
  }

  // ② canSteer ← T3
  let canSteer: ProbeVerdict = 'no';
  if (t3 !== undefined) {
    if (t3.verdict === 'pass') canSteer = 'yes';
    else if (t3.verdict === 'partial') canSteer = 'partial';
    if (t3.verdict === 'unknown') {
      reasons.push(`canSteer：T3 证据不足（${t3.cause ?? '—'}）⇒ 落最保守档 no —— 不把 unknown 冒充 yes`);
    }
  } else {
    reasons.push('canSteer：T3 未产出 ⇒ 落最保守档 no（黑盒降级默认）');
  }

  // ③ canReadSession ← T2（+ T5）
  let canReadSession: ProbeVerdict = 'no';
  if (t2 !== undefined && t2.verdict === 'pass') {
    if (t5 !== undefined && t5.verdict === 'fail') {
      canReadSession = 'partial';
    } else {
      canReadSession = 'yes';
      if (t5 !== undefined && t5.verdict === 'unknown') {
        reasons.push(
          `canReadSession：T5 无死会话样本（不是能力不足）⇒ 死后读口未验读；活体读口已过，落 yes`
        );
      }
    }
  } else if (t2 !== undefined && t2.verdict === 'partial') {
    canReadSession = 'partial';
  } else if (t2 === undefined || t2.verdict === 'unknown') {
    reasons.push(
      `canReadSession：T2 ${t2 === undefined ? '未产出' : '证据不足'}（${t2?.cause ?? '—'}）⇒ 落最保守档 no —— 不把 unknown 冒充 yes`
    );
  }

  // ④ canProbe ← T4
  let canProbe: ProbeVerdict = 'no';
  if (t4 !== undefined) {
    if (t4.verdict === 'pass') canProbe = 'yes';
    else if (t4.verdict === 'partial') canProbe = 'partial';
    if (t4.verdict === 'unknown') {
      reasons.push(`canProbe：T4 证据不足（${t4.cause ?? '—'}）⇒ 落最保守档 no —— 不把 unknown 冒充 yes`);
    }
  } else {
    reasons.push('canProbe：T4 未产出 ⇒ 落最保守档 no（黑盒降级默认）');
  }

  return { canSteer, canReadSession, canProbe, degraded: reasons.length > 0, degradedReasons: reasons };
}

// ============================================================================
// 只读证据搬运层（只读 fs / 只读 sqlite / 只读 CLI --help）
// ============================================================================

const execFileAsync = promisify(execFile);

/** 文件事实（mtime / 大小）；读不到 ⇒ null。 */
interface FileFact {
  readonly path: string;
  readonly mtimeMs: number;
  readonly size: number;
}

/** 读文件事实；不存在 / 读不动 ⇒ null。 */
function statFact(path: string): FileFact | null {
  try {
    const stat = statSync(path);
    if (!stat.isFile()) return null;
    return { path, mtimeMs: stat.mtimeMs, size: stat.size };
  } catch {
    return null;
  }
}

/** 列目录下的名字（有界）；目录不存在 / 读不动 ⇒ 空数组。 */
function listNames(dir: string, limit: number = MAX_SCAN_ENTRIES): string[] {
  try {
    return readdirSync(dir).slice(0, limit);
  } catch {
    return [];
  }
}

/**
 * 列目录下的子目录名（有界；**按 mtime 新→旧排序后再截断**）。
 *
 * why 排序：截断前必须先排「谁最该被看到」。readdir 序是文件系统返回序（ext4 按哈希放桶），
 *   与新旧无关 —— 项目目录一多（实测 ~/.claude/projects 614 个）readdir 序会把**正在活跃**的
 *   项目排进被截掉的尾段，探针就永远看不到新鲜转写（T1 误报 storage-stale）。
 *   目录 mtime 随其内容增删而更新 ⇒ 活跃项目天然浮到最前，截断只裁真正冷的部分。
 */
function listDirNames(dir: string, limit: number = MAX_SCAN_ENTRIES): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => {
        try {
          return { name: entry.name, mtimeMs: statSync(join(dir, entry.name)).mtimeMs };
        } catch {
          return { name: entry.name, mtimeMs: 0 };
        }
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .map((entry) => entry.name)
      .slice(0, limit);
  } catch {
    return [];
  }
}

/**
 * 从文件尾读若干字节（丢掉第一段不完整的行）；读不动 ⇒ 空数组。
 *
 * why 只读尾部那几字节：执行体的会话文件可能很大（几十 MB 起）——
 *   整file读进内存会拖垮宿主（perf 硬约束）；open + read 只取尾段，内存有界。
 */
function readTailLines(path: string, maxBytes: number = MAX_TAIL_BYTES): string[] {
  let fd: number | null = null;
  try {
    fd = openSync(path, 'r');
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - maxBytes);
    const buffer = Buffer.alloc(size - start);
    if (buffer.length > 0) readSync(fd, buffer, 0, buffer.length, start);
    const text = buffer.toString('utf8');
    const lines = text.split('\n').filter((line) => line.trim().length > 0);
    // 截断时第一段可能是半行 —— 丢掉（宁可少一条，不要半条）。
    if (start > 0 && lines.length > 0) lines.shift();
    return lines;
  } catch {
    return [];
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // 关不上就算了（只读句柄，进程退出即回收）。
      }
    }
  }
}

/** 从一段 JSONL 文本里解析出尾部条目（复用 core 的截断规则）。 */
function parseJsonlTail(
  lines: readonly string[]
): { readonly items: readonly SessionTailItem[]; readonly parseable: number; readonly unparseable: number } {
  const items: SessionTailItem[] = [];
  let unparseable = 0;
  for (const line of lines) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      unparseable += 1;
      continue;
    }
    if (typeof parsed !== 'object' || parsed === null) {
      unparseable += 1;
      continue;
    }
    const record = parsed as Record<string, unknown>;
    const type =
      typeof record['type'] === 'string'
        ? record['type']
        : typeof record['role'] === 'string'
          ? record['role']
          : typeof record['event'] === 'string'
            ? record['event']
            : 'event';
    const raw =
      typeof record['text'] === 'string'
        ? record['text']
        : typeof record['message'] === 'string'
          ? record['message']
          : typeof record['content'] === 'string'
          ? record['content']
          : line.slice(0, MAX_RAW_ITEM_CODE_POINTS);
    items.push({ type, text: raw });
  }
  return { items, parseable: items.length, unparseable };
}

/** 用 core 的既有截断规则压出有界尾（**复用既有 session_tail 读链**，不重造截断口径）。 */
function buildTail(items: readonly SessionTailItem[]): {
  readonly count: number;
  readonly text: string;
  readonly truncated: boolean;
} {
  const tail = buildSessionTailText(items, { limit: MAX_TAIL_EVENTS });
  return { count: tail.count, text: tail.text, truncated: tail.truncated };
}

/** 只读跑一次 `<cli> --help`，找 steer/inject/ask 旗标（不跑会话）。 */
async function probeCliChannel(
  binary: string
): Promise<{ readonly checked: boolean; readonly entry: boolean; readonly detail: string }> {
  try {
    const { stdout } = await execFileAsync(binary, ['--help'], {
      timeout: CLI_HELP_TIMEOUT_MS,
      maxBuffer: 4 * 1024 * 1024,
    });
    const hit = /steer|inject|sidechat|pending_input|inbox/i.test(stdout);
    return { checked: true, entry: hit, detail: `${binary} --help 读到 ${stdout.length} 字节，旗标命中：${hit ? '是' : '否'}` };
  } catch {
    return { checked: false, entry: false, detail: `${binary} --help 探不了（不在 PATH / 超时 / 非零退出）⇒ 通道面定不了` };
  }
}

/** 只读跑一条 sqlite 查询（-readonly + immutable=1；绝不写）。 */
async function sqliteQuery(dbPath: string, sql: string): Promise<{ readonly ok: boolean; readonly rows: readonly string[]; readonly detail: string }> {
  try {
    const { stdout } = await execFileAsync(
      'sqlite3',
      ['-readonly', `file:${dbPath}?immutable=1`, sql],
      { timeout: CLI_HELP_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 }
    );
    const rows = stdout.split('\n').map((row) => row.trim()).filter((row) => row.length > 0);
    return { ok: true, rows, detail: `sqlite3 -readonly immutable=1 读到 ${rows.length} 行` };
  } catch (error) {
    return {
      ok: false,
      rows: [],
      detail: `sqlite3 读不了 ${dbPath}（驱动缺失 / 库不可读 / 查询出错）：${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** T2 证据：给一段 JSONL 文本，产出读口判据证据。 */
function t2FromLines(path: string | null, lines: readonly string[]): T2Evidence {
  const parsed = parseJsonlTail(lines);
  const tail = buildTail(parsed.items);
  return {
    determinable: true,
    path,
    totalLines: lines.length,
    parseableLines: parsed.parseable,
    tailCount: tail.count,
    tailText: tail.text,
    truncated: tail.truncated,
  };
}

/** T2 证据：读口定不了（通道不可用）。 */
function t2Undeterminable(path: string | null): T2Evidence {
  return {
    determinable: false,
    path,
    totalLines: 0,
    parseableLines: 0,
    tailCount: 0,
    tailText: '',
    truncated: false,
  };
}

/** T5 证据：没反查到死会话（无主体）。 */
function t5NoSample(): T5Evidence {
  return { determinable: true, deadSessionsFound: 0, deadTailCount: 0, causeSummary: null };
}

/** T5 证据：定不了。 */
function t5Undeterminable(): T5Evidence {
  return { determinable: false, deadSessionsFound: 0, deadTailCount: 0, causeSummary: null };
}

/** 各执行体的 CLI 名（通道面探测用；只跑 --help）。 */
const CLI_BINARY_BY_KIND: Readonly<Record<string, string>> = {
  'claude-code': 'claude',
  codex: 'codex',
  opencode: 'opencode',
  kimi: 'kimi',
  openclaw: 'openclaw',
};

/** kimi 的会话目录（一层 wd_* / 一层 session_*）。 */
interface KimiSessionFact {
  readonly dir: string;
  readonly wire: string;
  readonly wireMtimeMs: number;
}

function scanKimiSessions(): readonly KimiSessionFact[] {
  const root = join(homedir(), '.kimi-code', 'sessions');
  const out: KimiSessionFact[] = [];
  for (const workspace of listDirNames(root)) {
    if (!workspace.startsWith('wd_')) continue;
    for (const name of listDirNames(join(root, workspace))) {
      if (!name.startsWith('session_')) continue;
      const dir = join(root, workspace, name);
      const wire = join(dir, 'agents', 'main', 'wire.jsonl');
      const fact = statFact(wire);
      if (fact === null) continue;
      out.push({ dir, wire, wireMtimeMs: fact.mtimeMs });
      if (out.length >= MAX_SESSION_SCAN) break;
    }
    if (out.length >= MAX_SESSION_SCAN) break;
  }
  out.sort((a, b) => b.wireMtimeMs - a.wireMtimeMs);
  return out;
}

/** kimi 的证据（存储面 + 尾读 + presence 探活）。 */
async function gatherKimi(nowMs: number, cliProbe: boolean): Promise<ProbeEvidenceBundle> {
  const sessions = scanKimiSessions();
  const latest = sessions[0] ?? null;
  const t1: T1Evidence = {
    located: latest !== null,
    path: latest?.wire ?? null,
    mtimeMs: latest?.wireMtimeMs ?? null,
    nowMs,
    freshWithinMs: DEFAULT_FRESH_WITHIN_MS,
  };
  const lines = latest ? readTailLines(latest.wire) : [];
  const t2 = latest ? t2FromLines(latest.wire, lines) : t2Undeterminable(null);

  // T3：存储面注入口（notify/state.json 是 kimi 的旁支提问位）+ 通道面旗标。
  const surfaces: string[] = [];
  if (latest && existsSync(join(latest.dir, 'notify', 'state.json'))) surfaces.push('notify/state.json');
  if (latest && existsSync(join(latest.dir, 'presence'))) surfaces.push('presence/');
  const channel = cliProbe ? await probeCliChannel(CLI_BINARY_BY_KIND['kimi']) : { checked: false, entry: false, detail: '未探测' };
  const t3: T3Evidence = {
    determinable: true,
    storageSurfaces: surfaces,
    channelChecked: channel.checked,
    channelEntry: channel.entry,
  };

  // T4：非产出证据的探活信号 —— 判据口径是「pid 文件 / mtime 增长 / 租约 / 锁文件任一存在」。
  //   presence/*.json 只有交互式会话写；headless 会话的活信号是 wire.jsonl 的 mtime
  //   （会话活着就持续追加 ⇒ mtime 持续增长，正是判据里的「mtime 增长」信号类）。
  const signals: string[] = [];
  let signalAgeMs: number | null = null;
  if (latest !== null) {
    signals.push('wire:mtime');
    signalAgeMs = nowMs - latest.wireMtimeMs;
  }
  for (const session of sessions.slice(0, 20)) {
    const presenceDir = join(session.dir, 'presence');
    for (const file of listNames(presenceDir, 50)) {
      if (!file.endsWith('.json')) continue;
      const fact = statFact(join(presenceDir, file));
      if (fact === null) continue;
      signals.push(`presence/${file}`);
      const age = nowMs - fact.mtimeMs;
      if (signalAgeMs === null || age < signalAgeMs) signalAgeMs = age;
    }
    if (signals.length >= 10) break;
  }
  const t4: T4Evidence = {
    determinable: true,
    signals,
    signalAgeMs,
    staleAfterMs: DEFAULT_STALE_AFTER_MS,
  };

  // T5：kimi 没有「会话状态表」—— 反查死会话靠会话根 state.json 的 lastTurnReason
  //   （实测键名：真存储 state.json 里是 "lastTurnReason":"failed"，不是 status）。
  let t5 = t5Undeterminable();
  for (const session of sessions.slice(0, 50)) {
    try {
      const state = JSON.parse(readFileSync(join(session.dir, 'state.json'), 'utf8')) as Record<string, unknown>;
      const lastTurnReason = typeof state['lastTurnReason'] === 'string' ? state['lastTurnReason'] : '';
      if (/fail|error|abort/i.test(lastTurnReason)) {
        const deadLines = readTailLines(session.wire);
        const parsed = parseJsonlTail(deadLines);
        const tail = buildTail(parsed.items);
        t5 = {
          determinable: true,
          deadSessionsFound: 1,
          deadTailCount: tail.count,
          causeSummary: lastTurnReason.slice(0, 120),
        };
        break;
      }
    } catch {
      // 读不动就跳过（不抛）。
    }
  }
  if (t5.deadSessionsFound === 0 && t5.determinable === false) t5 = t5NoSample();

  return {
    kind: 'kimi',
    t1,
    t2,
    t3,
    t4,
    t5,
    sessionTail: latest ? { path: '~/.kimi-code/sessions/<wd>/session_<id>/agents/main/wire.jsonl', format: 'jsonl' } : null,
  };
}

/** claude-code 的证据（projects/<slug>/<sessionId>.jsonl）。 */
async function gatherClaude(nowMs: number, cliProbe: boolean): Promise<ProbeEvidenceBundle> {
  const root = join(homedir(), '.claude', 'projects');
  const candidates: FileFact[] = [];
  for (const project of listDirNames(root)) {
    for (const file of listNames(join(root, project), 500)) {
      if (!file.endsWith('.jsonl')) continue;
      const fact = statFact(join(root, project, file));
      if (fact !== null) candidates.push(fact);
    }
    if (candidates.length >= MAX_SESSION_SCAN) break;
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const latest = candidates[0] ?? null;
  const t1: T1Evidence = {
    located: latest !== null,
    path: latest?.path ?? null,
    mtimeMs: latest?.mtimeMs ?? null,
    nowMs,
    freshWithinMs: DEFAULT_FRESH_WITHIN_MS,
  };
  const lines = latest ? readTailLines(latest.path) : [];
  const t2 = latest ? t2FromLines(latest.path, lines) : t2Undeterminable(null);

  // T3：存储面注入口（claude 无 inbox/pending/sidechat 面）+ 通道面旗标。
  const surfaces: string[] = [];
  for (const name of ['inbox', 'pending_inputs', 'sidechats']) {
    if (existsSync(join(homedir(), '.claude', name))) surfaces.push(name);
  }
  const channel = cliProbe ? await probeCliChannel(CLI_BINARY_BY_KIND['claude-code']) : { checked: false, entry: false, detail: '未探测' };
  const t3: T3Evidence = {
    determinable: true,
    storageSurfaces: surfaces,
    channelChecked: channel.checked,
    channelEntry: channel.entry,
  };

  // T4：转写文件 mtime（会话存储面）+ 进程树不探（只读存储口径）。
  const signals: string[] = [];
  let signalAgeMs: number | null = null;
  if (latest !== null) {
    signals.push('transcript:mtime');
    signalAgeMs = nowMs - latest.mtimeMs;
  }
  const t4: T4Evidence = {
    determinable: true,
    signals,
    signalAgeMs,
    staleAfterMs: DEFAULT_STALE_AFTER_MS,
  };

  // T5：反查死会话 —— 转写里出现 api_error / system error 标记的那一条。
  let t5 = t5NoSample();
  for (const candidate of candidates.slice(0, 50)) {
    const tailLines = readTailLines(candidate.path);
    const dead = tailLines.find(
      (line) => line.includes('"api_error"') || line.includes('"is_error":true') || line.includes('"subtype":"error"')
    );
    if (dead === undefined) continue;
    const parsed = parseJsonlTail(tailLines);
    const tail = buildTail(parsed.items);
    t5 = {
      determinable: true,
      deadSessionsFound: 1,
      deadTailCount: tail.count,
      causeSummary: 'transcript 含 api_error / is_error 标记',
    };
    break;
  }

  return {
    kind: 'claude-code',
    t1,
    t2,
    t3,
    t4,
    t5,
    sessionTail: latest ? { path: '~/.claude/projects/<slug>/<sessionId>.jsonl', format: 'jsonl' } : null,
  };
}

/** 通用 JSONL 家族（minimax / dsh）的证据。 */
async function gatherJsonlFamily(
  kind: string,
  candidates: readonly FileFact[],
  nowMs: number,
  sessionTailPath: string,
  format: string,
  cliProbe: boolean,
  binary?: string,
  injectionSurfaces: readonly string[] = []
): Promise<ProbeEvidenceBundle> {
  const latest = candidates[0] ?? null;
  const t1: T1Evidence = {
    located: latest !== null,
    path: latest?.path ?? null,
    mtimeMs: latest?.mtimeMs ?? null,
    nowMs,
    freshWithinMs: DEFAULT_FRESH_WITHIN_MS,
  };
  let lines: readonly string[] = [];
  let t2: T2Evidence;
  if (latest === null) {
    t2 = t2Undeterminable(null);
  } else if (format === 'zstd-jsonl') {
    t2 = t2Undeterminable(latest.path);
  } else {
    lines = readTailLines(latest.path);
    t2 = t2FromLines(latest.path, lines);
  }

  const channel =
    cliProbe && binary !== undefined
      ? await probeCliChannel(binary)
      : { checked: false, entry: false, detail: '未探测' };
  const t3: T3Evidence = {
    determinable: true,
    storageSurfaces: injectionSurfaces,
    channelChecked: channel.checked,
    channelEntry: channel.entry,
  };

  const signals: string[] = [];
  let signalAgeMs: number | null = null;
  if (latest !== null) {
    signals.push(`${format}:mtime`);
    signalAgeMs = nowMs - latest.mtimeMs;
  }
  const t4: T4Evidence = {
    determinable: true,
    signals,
    signalAgeMs,
    staleAfterMs: DEFAULT_STALE_AFTER_MS,
  };

  return {
    kind,
    t1,
    t2,
    t3,
    t4,
    t5: t5NoSample(),
    sessionTail: latest ? { path: sessionTailPath, format } : null,
  };
}

/** minimax 的证据（v2/sessions/YYYY/MM/DD/…/messages.jsonl + runtime-owner-leases）。 */
async function gatherMinimax(nowMs: number, cliProbe: boolean): Promise<ProbeEvidenceBundle> {
  const root = join(homedir(), '.minimax', 'v2', 'sessions');
  const candidates: FileFact[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > 5 || candidates.length >= MAX_SESSION_SCAN) return;
    for (const name of listDirNames(dir)) {
      const child = join(dir, name);
      if (name === 'messages.jsonl') {
        const fact = statFact(child);
        if (fact !== null) candidates.push(fact);
        continue;
      }
      walk(child, depth + 1);
    }
  };
  walk(root, 0);
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const bundle = await gatherJsonlFamily(
    'minimax',
    candidates,
    nowMs,
    '~/.minimax/v2/sessions/YYYY/MM/DD/…-session_*/messages.jsonl',
    'jsonl',
    cliProbe,
    'mcode',
    ['sidechats']
  );

  // T4 追加：runtime-owner-leases/*.owner（租约 —— 非产出证据的探活信号）。
  const leaseDir = join(homedir(), '.minimax', 'v2', 'runtime-owner-leases');
  const signals = [...bundle.t4.signals];
  let signalAgeMs = bundle.t4.signalAgeMs;
  for (const name of listNames(leaseDir, 50)) {
    if (!name.endsWith('.owner')) continue;
    const fact = statFact(join(leaseDir, name));
    if (fact === null) continue;
    signals.push(`lease:${name}`);
    const age = nowMs - fact.mtimeMs;
    if (signalAgeMs === null || age < signalAgeMs) signalAgeMs = age;
  }
  return { ...bundle, t4: { ...bundle.t4, signals, signalAgeMs } };
}

/** dsh 的证据（sessions/<bucket>/session-<uuid>/session.v4.jsonl.zstd）。 */
async function gatherDsh(nowMs: number, cliProbe: boolean): Promise<ProbeEvidenceBundle> {
  const root = join(homedir(), '.dsh', 'sessions');
  const candidates: FileFact[] = [];
  for (const bucket of listDirNames(root)) {
    for (const name of listDirNames(join(root, bucket))) {
      const fact = statFact(join(root, bucket, name, 'session.v4.jsonl.zstd'));
      if (fact !== null) candidates.push(fact);
    }
    if (candidates.length >= MAX_SESSION_SCAN) break;
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const bundle = await gatherJsonlFamily(
    'dsh',
    candidates,
    nowMs,
    '~/.dsh/sessions/<cwd-bucket>/session-<uuid>/session.v4.jsonl.zstd',
    'zstd-jsonl',
    cliProbe
  );

  // T2：zstd 解压（只在 Node 支持 zstd 时做；不支持 ⇒ 保持 unknown，不编）。
  const latest = candidates[0];
  if (latest !== undefined && latest.size <= MAX_ZSTD_BYTES) {
    const decompressed = decompressZstd(latest.path);
    if (decompressed !== null) {
      const lines = decompressed.split('\n').filter((line) => line.trim().length > 0);
      return { ...bundle, t2: t2FromLines(latest.path, lines) };
    }
  }
  return bundle;
}

/** 只读解压 zstd 文件；内核不支持 zstd / 读不动 ⇒ null（⇒ 判据落 unknown）。 */
function decompressZstd(path: string): string | null {
  try {
    const proc = process as unknown as { getBuiltinModule?: (id: string) => unknown };
    if (typeof proc.getBuiltinModule !== 'function') return null;
    const zlib = proc.getBuiltinModule.call(process, 'node:zlib') as
      | { zstdDecompressSync?: (buffer: Buffer) => Buffer }
      | undefined;
    if (zlib === undefined || typeof zlib.zstdDecompressSync !== 'function') return null;
    return zlib.zstdDecompressSync(readFileSync(path)).toString('utf8');
  } catch {
    return null;
  }
}

/** opencode 的证据（opencode.db：session_message 读口 / session_inbox 注入口）。 */
async function gatherOpencode(nowMs: number, cliProbe: boolean): Promise<ProbeEvidenceBundle> {
  const dbPath = join(homedir(), '.local', 'share', 'opencode', 'opencode.db');
  const fact = statFact(dbPath);
  const t1: T1Evidence = {
    located: fact !== null,
    path: fact?.path ?? null,
    mtimeMs: fact?.mtimeMs ?? null,
    nowMs,
    freshWithinMs: DEFAULT_FRESH_WITHIN_MS,
  };
  let t2 = t2Undeterminable(dbPath);
  const surfaces: string[] = [];
  let t4: T4Evidence = { determinable: true, signals: [], signalAgeMs: null, staleAfterMs: DEFAULT_STALE_AFTER_MS };
  let t5: T5Evidence = t5NoSample();

  if (fact !== null) {
    const tables = await sqliteQuery(dbPath, "SELECT name FROM sqlite_master WHERE type='table';");
    if (tables.ok) {
      for (const name of tables.rows) {
        if (/session_inbox|pending_inputs|sidechats/i.test(name)) surfaces.push(name);
      }
      const messages = await sqliteQuery(
        dbPath,
        "SELECT session_id || '|' || seq || '|' || type FROM session_message ORDER BY seq DESC LIMIT 20;"
      );
      if (messages.ok) {
        const items = messages.rows.map((row) => {
          const [sessionId, seq, type] = row.split('|');
          return { type: type ?? 'event', text: `${sessionId ?? ''}#${seq ?? ''}` };
        });
        const tail = buildTail(items);
        return {
          kind: 'opencode',
          t1,
          t2: {
            determinable: true,
            path: `${dbPath}#session_message`,
            totalLines: messages.rows.length,
            parseableLines: items.length,
            tailCount: tail.count,
            tailText: tail.text,
            truncated: tail.truncated,
          },
          t3: {
            determinable: true,
            storageSurfaces: surfaces,
            channelChecked: false,
            channelEntry: false,
          },
          t4: {
            determinable: true,
            signals: ['opencode.db:mtime'],
            signalAgeMs: nowMs - fact.mtimeMs,
            staleAfterMs: DEFAULT_STALE_AFTER_MS,
          },
          t5,
          sessionTail: { path: '~/.local/share/opencode/opencode.db#session_message', format: 'sqlite' },
        };
      }
    }
    t2 = t2Undeterminable(dbPath);
    t4 = {
      determinable: true,
      signals: ['opencode.db:mtime'],
      signalAgeMs: nowMs - fact.mtimeMs,
      staleAfterMs: DEFAULT_STALE_AFTER_MS,
    };
  }

  const channel = cliProbe ? await probeCliChannel(CLI_BINARY_BY_KIND['opencode']) : { checked: false, entry: false, detail: '未探测' };
  return {
    kind: 'opencode',
    t1,
    t2,
    t3: {
      determinable: true,
      storageSurfaces: surfaces,
      channelChecked: channel.checked,
      channelEntry: channel.entry,
    },
    t4,
    t5,
    sessionTail: fact ? { path: '~/.local/share/opencode/opencode.db#session_message', format: 'sqlite' } : null,
  };
}

/** openclaw 的证据（openclaw-agent.sqlite：transcript_events / session_pending_inputs / session_nodes）。 */
async function gatherOpenclaw(nowMs: number, cliProbe: boolean): Promise<ProbeEvidenceBundle> {
  const dbPath = join(homedir(), '.openclaw', 'agents', 'main', 'agent', 'openclaw-agent.sqlite');
  const fact = statFact(dbPath);
  const t1: T1Evidence = {
    located: fact !== null,
    path: fact?.path ?? null,
    mtimeMs: fact?.mtimeMs ?? null,
    nowMs,
    freshWithinMs: DEFAULT_FRESH_WITHIN_MS,
  };
  const surfaces: string[] = [];
  let t2 = t2Undeterminable(dbPath);
  let t5 = t5NoSample();
  let signals: string[] = [];
  let signalAgeMs: number | null = null;

  if (fact !== null) {
    const tables = await sqliteQuery(dbPath, "SELECT name FROM sqlite_master WHERE type='table';");
    if (tables.ok) {
      for (const name of tables.rows) {
        if (/session_pending_inputs|session_inbox|sidechats/i.test(name)) surfaces.push(name);
      }
      const events = await sqliteQuery(
        dbPath,
        'SELECT session_id || \'|\' || seq FROM transcript_events ORDER BY seq DESC LIMIT 20;'
      );
      if (events.ok) {
        const items = events.rows.map((row) => {
          const [sessionId, seq] = row.split('|');
          return { type: 'event', text: `${sessionId ?? ''}#${seq ?? ''}` };
        });
        const tail = buildTail(items);
        t2 = {
          determinable: true,
          path: `${dbPath}#transcript_events`,
          totalLines: events.rows.length,
          parseableLines: items.length,
          tailCount: tail.count,
          tailText: tail.text,
          truncated: tail.truncated,
        };
      }
      const dead = await sqliteQuery(
        dbPath,
        "SELECT current_session_id FROM session_nodes WHERE status='failed' ORDER BY updated_at DESC LIMIT 5;"
      );
      if (dead.ok && dead.rows.length > 0) {
        const eventsOfDead = await sqliteQuery(
          dbPath,
          `SELECT session_id || '|' || seq FROM transcript_events WHERE session_id IN (${dead.rows
            .map((row) => `'${row.replace(/'/g, '')}'`)
            .join(',')}) ORDER BY seq DESC LIMIT 20;`
        );
        t5 = {
          determinable: true,
          deadSessionsFound: dead.rows.length,
          deadTailCount: eventsOfDead.ok ? eventsOfDead.rows.length : 0,
          causeSummary: 'session_nodes.status=failed',
        };
      }
    }
    signals = ['openclaw-agent.sqlite:mtime'];
    signalAgeMs = nowMs - fact.mtimeMs;
  }

  const channel = cliProbe ? await probeCliChannel(CLI_BINARY_BY_KIND['openclaw']) : { checked: false, entry: false, detail: '未探测' };
  return {
    kind: 'openclaw',
    t1,
    t2,
    t3: {
      determinable: true,
      storageSurfaces: surfaces,
      channelChecked: channel.checked,
      channelEntry: channel.entry,
    },
    t4: {
      determinable: true,
      signals,
      signalAgeMs,
      staleAfterMs: DEFAULT_STALE_AFTER_MS,
    },
    t5,
    sessionTail: fact
      ? { path: '~/.openclaw/agents/<agent>/agent/openclaw-agent.sqlite#transcript_events', format: 'sqlite' }
      : null,
  };
}

/** codex 的证据（本机无会话存储 ⇒ T1 fail ⇒ 整体黑盒降级）。 */
async function gatherCodex(nowMs: number): Promise<ProbeEvidenceBundle> {
  const root = join(homedir(), '.codex');
  const fact = existsSync(root) ? statFact(join(root, 'sessions.json')) : null;
  return {
    kind: 'codex',
    t1: {
      located: fact !== null,
      path: fact?.path ?? null,
      mtimeMs: fact?.mtimeMs ?? null,
      nowMs,
      freshWithinMs: DEFAULT_FRESH_WITHIN_MS,
    },
    t2: t2Undeterminable(null),
    t3: { determinable: false, storageSurfaces: [], channelChecked: false, channelEntry: false },
    t4: { determinable: false, signals: [], signalAgeMs: null, staleAfterMs: DEFAULT_STALE_AFTER_MS },
    t5: t5Undeterminable(),
    sessionTail: null,
  };
}

/** 证据搬运口（可注入 —— 单测用假证据，不碰真机）。 */
export type ExecutorProbeGatherer = (
  kind: string,
  options: { readonly nowMs: number; readonly probeCliFlags: boolean }
) => Promise<ProbeEvidenceBundle>;

/** 生产搬运口（只读）。 */
export const gatherExecutorProbeEvidence: ExecutorProbeGatherer = async (kind, options) => {
  switch (kind) {
    case 'kimi':
      return gatherKimi(options.nowMs, options.probeCliFlags);
    case 'claude-code':
      return gatherClaude(options.nowMs, options.probeCliFlags);
    case 'minimax':
      return gatherMinimax(options.nowMs, options.probeCliFlags);
    case 'dsh':
      return gatherDsh(options.nowMs, options.probeCliFlags);
    case 'opencode':
      return gatherOpencode(options.nowMs, options.probeCliFlags);
    case 'openclaw':
      return gatherOpenclaw(options.nowMs, options.probeCliFlags);
    case 'codex':
      return gatherCodex(options.nowMs);
    default:
      throw new Error(`不认识的执行体 kind：${kind}（内置七家词表见 EXECUTOR_PROBE_KINDS）`);
  }
};

/**
 * 跑一次探针（搬运 → 判据 → 推导）。
 *
 * @param kind 执行体 kind。
 * @param options.nowMs 当前时刻（注入 ⇒ 判据纯函数不读时钟）。
 * @param options.probeCliFlags 是否顺带只读探一次 CLI --help。
 * @param options.gatherer 证据搬运口（可注入）。
 */
export async function runExecutorProbe(
  kind: string,
  options: {
    readonly nowMs: number;
    readonly probeCliFlags?: boolean;
    readonly gatherer?: ExecutorProbeGatherer;
  }
): Promise<ExecutorProbeReport> {
  const gatherer = options.gatherer ?? gatherExecutorProbeEvidence;
  const bundle = await gatherer(kind, {
    nowMs: options.nowMs,
    probeCliFlags: options.probeCliFlags === true,
  });
  const steps: ProbeStepResult[] = [
    judgeT1Storage(bundle.t1),
    judgeT2ReadPort(bundle.t2),
    judgeT3Injection(bundle.t3),
    judgeT4Liveness(bundle.t4),
    judgeT5DeadReadback(bundle.t5),
  ];
  return {
    kind: bundle.kind,
    checkedAt: new Date(options.nowMs).toISOString(),
    steps,
    capabilities: deriveProbeCapabilities(steps),
    sessionTail: bundle.sessionTail,
  };
}

// ============================================================================
// MCP 工具面
// ============================================================================

/** 把探针报告投影成线上格式（snake_case）。 */
function reportToWire(report: ExecutorProbeReport): Record<string, unknown> {
  return {
    kind: report.kind,
    checked_at: report.checkedAt,
    steps: report.steps.map((item) => ({
      step: item.step,
      name: item.name,
      verdict: item.verdict,
      ok: item.ok,
      detail: item.detail,
      evidence: [...item.evidence],
      cause: item.cause,
    })),
    capabilities: {
      can_steer: report.capabilities.canSteer,
      can_read_session: report.capabilities.canReadSession,
      can_probe: report.capabilities.canProbe,
    },
    session_tail: report.sessionTail,
    degraded: report.capabilities.degraded,
    degraded_reasons: [...report.capabilities.degradedReasons],
  };
}

export const executorProbeTool: ToolSpec = {
  name: 'stratix_executor_probe',
  domain: 'executor',
  verb: 'probe',
  order: 29.6,
  description: [
    '对执行体跑**接入探针五步**（T1 存储定位 / T2 读口验证 / T3 活体注入口 / T4 探活信号 / T5 死任务验读），逐步给判据输出。',
    '何时用：接一个新执行体前先探一遍（能力声明要有实测出处）；怀疑某执行体的会话读口 / 注入口 / 探活信号变了时重探（探针可重跑 ⇒ 能力声明可刷新）。',
    '何时不用：只想看某条任务干到哪了 —— 用 stratix_task_ask_progress；只想读能力登记表 —— 用 stratix_capability_get。',
    '边界：**全程只读** —— 不写执行体存储、不 spawn 执行体会话（唯一可能的 spawn 是 <cli> --help，且默认关闭）；sqlite 一律 -readonly + immutable=1。',
    '判据：每步给 verdict（pass / partial / fail / unknown）+ 人读说明 + 证据引用；fail 是「明确没有」，unknown 是「定不了」，两者不混。',
    '黑盒降级：探针失败 / 证据不足 ⇒ 该能力落最保守档（no），回执里的 degraded=true 与 degraded_reasons 逐条写清「哪个能力 / 哪一步 / 为什么」；unknown 绝不冒充 yes。',
    '错误：invalid_arguments（kind 不在词表内 / steps 词表外）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      kind: {
        type: 'string',
        minLength: 1,
        description: `执行体 kind（内置七家：${EXECUTOR_PROBE_KINDS.join(' / ')}）；缺省探全部七家。`,
      },
      steps: {
        type: 'array',
        items: { type: 'string', enum: ['T1', 'T2', 'T3', 'T4', 'T5'] },
        maxItems: 5,
        description: '只跑这几步（缺省五步全跑）。',
      },
      probe_cli_flags: {
        type: 'boolean',
        description: '是否顺带只读探一次 CLI 的 --help（找 steer/inject/ask 旗标）。缺省 false（更快）。',
      },
    },
    additionalProperties: false,
  },
  errors: ['invalid_arguments'],
  readOnly: true,
  handler: async (args) => {
    const kind = optionalString(args, 'kind');
    const steps = optionalStringArray(args, 'steps');
    const probeCliFlags = optionalBoolean(args, 'probe_cli_flags', false);
    const kinds = kind === undefined ? [...EXECUTOR_PROBE_KINDS] : [kind];
    for (const one of kinds) {
      if (!EXECUTOR_PROBE_KINDS.includes(one)) {
        throw new McpToolError('invalid_arguments', `不认识的执行体 kind：${one}`, {
          hint: `内置七家词表：${EXECUTOR_PROBE_KINDS.join(' / ')}`,
        });
      }
    }
    if (steps !== undefined) {
      for (const one of steps) {
        if (!['T1', 'T2', 'T3', 'T4', 'T5'].includes(one)) {
          throw new McpToolError('invalid_arguments', `不认识的探针步骤：${one}`, {
            hint: '词表：T1 / T2 / T3 / T4 / T5',
          });
        }
      }
    }
    const nowMs = Date.now();
    const reports: Record<string, unknown>[] = [];
    for (const one of kinds) {
      const report = await runExecutorProbe(one, { nowMs, probeCliFlags });
      const wire = reportToWire(report);
      reports.push(
        steps === undefined
          ? wire
          : {
              ...wire,
              steps: (wire['steps'] as Array<{ step: string }>).filter((item) => steps.includes(item.step)),
            }
      );
    }
    return toToolResult({
      ok: true,
      data: {
        checked_at: new Date(nowMs).toISOString(),
        probed: reports.length,
        results: reports,
      },
    });
  },
};
