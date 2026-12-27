/**
 * 文件职责：**执行体接入验证套件 V1–V6** 的 MCP 工具面 ——
 *   `stratix_executor_verify`（跑六项验证，全部只读）。
 *   依据：reports/design/executor-capability-matrix.md §2.4 的 T4 段（验证套件清单 V1–V6）。
 *
 * ============ 六项验证是什么（逐条抄 §2.4） ============
 *   V1 矩阵自检   —— §2.1 六执行体 × 三能力 = 18 格全有判定；
 *   V2 读口验证   —— 各执行体能读出最后 20 条；
 *   V3 探活信号   —— 每执行体至少一个非产出证据的探活信号；
 *   V4 死任务验读 —— 能反查到 failed 会话并读出死因；
 *   V5 steer 注入面 —— 注入队列表存在；
 *   V6 无侵入性   —— 全套验证命令只读，不写执行体存储。
 *
 * ============ 判据单源 ============
 *   V2–V5 的实测结论**不在本文件另算一遍** —— 它们直接复用探针
 *   （executor-probe.ts）的 T2 / T4 / T5 / T3 判据输出；
 *   本文件只做「汇总与判定」（哪些执行体过了、哪些没过、没过的为什么）。
 *   V1 与 V6 是**纯自检**（不碰执行体）：V1 数格子，V6 数写命令。
 *
 * ============ 只读纪律 ============
 *   本文件与它依赖的探针**全程只读**：不写执行体存储、不 spawn 执行体会话。
 *   V6 之所以是「机械检查」而不是「人工承诺」：验证用的命令清单是**数据**
 *   （{@link VERIFY_COMMAND_MANIFEST}），V6 逐条扫它有没有写命令 ——
 *   清单本身就是证据（§2.4 的原话：「本报告的命令清单本身即证据」）。
 */

import { existsSync, readFileSync } from 'fs';
import { join } from 'path';

import {
  EXECUTOR_PROBE_KINDS,
  executorProbeTool,
  runExecutorProbe,
  type ExecutorProbeGatherer,
  type ExecutorProbeReport,
  type ProbeStepVerdict,
} from './executor-probe';
import { EXECUTOR_PROBE_CAPABILITIES, PROBE_VERDICTS } from '../../../app/services/cli-transport/executor-capabilities';
import { optionalBoolean, optionalStringArray } from '../args';
import { McpToolError, toToolResult } from '../envelope';
import type { ToolSpec } from '../types';

/** 验证项 id（§2.4 的 V1–V6）。 */
export type VerificationId = 'V1' | 'V2' | 'V3' | 'V4' | 'V5' | 'V6';

/** 一项验证的判据结论（与探针同一套四值词表：pass / partial / fail / unknown）。 */
export type VerificationVerdict = ProbeStepVerdict;

/** 一项验证的输出。 */
export interface VerificationCheck {
  readonly id: VerificationId;
  readonly name: string;
  readonly verdict: VerificationVerdict;
  readonly ok: boolean;
  readonly detail: string;
  readonly evidence: readonly string[];
}

/**
 * 验证用的**只读命令清单**（V6 的机械证据）。
 *
 * why 是数据不是注释：V6 要「逐条扫有没有写命令」——扫注释等于没扫。
 * 每条都必须是只读命令；出现写命令（INSERT/UPDATE/DELETE/重定向/tee/rm/kill…）即红。
 */
export const VERIFY_COMMAND_MANIFEST: readonly { readonly purpose: string; readonly command: string }[] = [
  { purpose: 'T1 存储定位', command: 'ls <executor-sessions-root> && stat -c %Y <latest-session-file>' },
  { purpose: 'T2 读口验证', command: 'tail -20 <session-file>' },
  { purpose: 'T2 sqlite 读口', command: 'sqlite3 -readonly "file:<db>?immutable=1" "SELECT … LIMIT 20"' },
  { purpose: 'T3 注入口探测', command: 'sqlite3 -readonly "file:<db>?immutable=1" ".tables"' },
  { purpose: 'T3 注入口探测（kimi 存储面）', command: 'ls <session>/notify/state.json && ls <session>/presence' },
  { purpose: 'T3 通道旗标', command: '<cli> --help | grep -E "steer|inject|ask"' },
  { purpose: 'T4 探活信号', command: 'stat -c %Y <session-file>' },
  { purpose: 'T4 探活信号（kimi headless）', command: 'stat -c %Y <session>/agents/main/wire.jsonl' },
  { purpose: 'T5 死任务反查', command: 'sqlite3 -readonly "file:<db>?immutable=1" "SELECT … WHERE status=failed LIMIT 5"' },
  { purpose: 'T5 死任务反查（kimi）', command: 'grep -l "lastTurnReason" <sessions>/<wd>/<session>/state.json && tail -20 <session>/agents/main/wire.jsonl' },
  { purpose: 'V1 矩阵自检', command: 'grep -oE "\b(yes|partial|no)\b" <matrix-report> | wc -l' },
];

/** 写命令的判据词（V6 逐条扫命令清单时用）。 */
const WRITE_COMMAND_MARKERS: readonly string[] = [
  'insert ',
  'update ',
  'delete ',
  'drop ',
  'alter ',
  'replace ',
  '>>',
  ' tee ',
  ' mv ',
  ' rm ',
  'rmdir',
  'chmod',
  'kill',
  'truncate',
  'create table',
  'attach database',
];

/**
 * V6 判据（纯函数）：命令清单里有没有写命令。
 *
 * why 机械扫而不是人工承诺：§2.4 的 V6 判据原文是「本报告的命令清单本身即证据」——
 *   清单是数据 ⇒ 能被机器扫 ⇒ 「无侵入」是**可复核**的结论。
 */
export function judgeV6NoIntrusion(
  manifest: readonly { readonly purpose: string; readonly command: string }[]
): VerificationCheck {
  const offenders: string[] = [];
  for (const entry of manifest) {
    const lowered = ` ${entry.command.toLowerCase()} `;
    for (const marker of WRITE_COMMAND_MARKERS) {
      if (lowered.includes(marker)) {
        offenders.push(`${entry.purpose}: ${entry.command}`);
        break;
      }
    }
  }
  if (offenders.length > 0) {
    return {
      id: 'V6',
      name: '无侵入性验证',
      verdict: 'fail',
      ok: false,
      detail: `验证命令清单里有写命令：${offenders.join('；')}`,
      evidence: [],
    };
  }
  return {
    id: 'V6',
    name: '无侵入性验证',
    verdict: 'pass',
    ok: true,
    detail: `验证命令清单 ${manifest.length} 条逐条扫过，没有写命令（无 INSERT/UPDATE/DELETE/重定向/tee/rm/kill 等）`,
    evidence: ['src/stratix-gateway/mcp/tools/executor-verify.ts#VERIFY_COMMAND_MANIFEST'],
  };
}

/**
 * V1 判据（纯函数）：§2.1 六执行体 × 三能力 = 18 格全有判定。
 *
 * 口径：数**代码侧**的能力声明表（EXECUTOR_PROBE_CAPABILITIES）——
 *   六家 × 三格 = 18 格，每格必须落在判定词表内；少一家 / 少一格 / 写出第四个词都红。
 */
export function judgeV1MatrixSelfCheck(): VerificationCheck {
  const kinds = Object.keys(EXECUTOR_PROBE_CAPABILITIES);
  const cells: string[] = [];
  const problems: string[] = [];
  for (const kind of kinds) {
    const value = EXECUTOR_PROBE_CAPABILITIES[kind as keyof typeof EXECUTOR_PROBE_CAPABILITIES];
    if (value === undefined) {
      problems.push(`${kind}：没有声明`);
      continue;
    }
    for (const field of ['canSteer', 'canReadSession', 'canProbe'] as const) {
      const verdict = value[field];
      cells.push(`${kind}.${field}=${verdict}`);
      if (!(PROBE_VERDICTS as readonly string[]).includes(verdict)) {
        problems.push(`${kind}.${field}：判定词 ${verdict} 不在词表内`);
      }
    }
  }
  if (kinds.length !== 6) {
    problems.push(`实测矩阵应盖六执行体，实得 ${kinds.length} 家`);
  }
  if (cells.length !== 18) {
    problems.push(`六执行体 × 三能力应是 18 格，实得 ${cells.length} 格`);
  }
  if (problems.length > 0) {
    return {
      id: 'V1',
      name: '矩阵自检',
      verdict: 'fail',
      ok: false,
      detail: problems.join('；'),
      evidence: [],
    };
  }
  return {
    id: 'V1',
    name: '矩阵自检',
    verdict: 'pass',
    ok: true,
    detail: `六执行体 × 三能力 = ${cells.length} 格全有判定，且每格都在词表 ${PROBE_VERDICTS.join('/')} 内`,
    evidence: ['src/app/services/cli-transport/executor-capabilities.ts'],
  };
}

/** 从一批探针报告里取某一步的结论（某执行体没有这一步 ⇒ undefined）。 */
function stepVerdict(report: ExecutorProbeReport, step: string): VerificationVerdict | undefined {
  return report.steps.find((item) => item.step === step)?.verdict;
}

/** V2 判据：各执行体能读出最后 20 条（读口验证 T2）。 */
function judgeV2ReadPort(reports: readonly ExecutorProbeReport[]): VerificationCheck {
  const applicable = reports.filter((report) => stepVerdict(report, 'T1') === 'pass');
  const excluded = reports.filter((report) => stepVerdict(report, 'T1') !== 'pass');
  const failed = applicable.filter((report) => {
    const verdict = stepVerdict(report, 'T2');
    return verdict !== 'pass';
  });
  const evidence = applicable.map((report) => `${report.kind}:T2=${String(stepVerdict(report, 'T2'))}`);
  if (applicable.length === 0) {
    return {
      id: 'V2',
      name: '读口验证',
      verdict: 'unknown',
      ok: false,
      detail: '没有执行体定位到存储（V2 的适用对象为空）—— 读口验证无从谈起',
      evidence,
    };
  }
  if (failed.length > 0) {
    return {
      id: 'V2',
      name: '读口验证',
      verdict: 'fail',
      ok: false,
      detail: `${failed.map((report) => report.kind).join('、')} 的读口没读出最后 20 条`,
      evidence,
    };
  }
  // 排除账要分两种说：T1 fail/unknown 是「无存储」；T1 partial 是「定位到了但不新鲜」——
  //   混说成「无存储」会把 claude-code / opencode 这类「存储在、只是旧」的实测写成「没测到」。
  const notLocated = excluded.filter((report) => {
    const verdict = stepVerdict(report, 'T1');
    return verdict === undefined || verdict === 'fail' || verdict === 'unknown';
  });
  const stale = excluded.filter((report) => stepVerdict(report, 'T1') === 'partial');
  const excludedNote =
    notLocated.length + stale.length > 0
      ? `（未纳入：${notLocated.map((r) => r.kind).join('、') || '—'} 无存储${
          stale.length > 0 ? `；${stale.map((r) => r.kind).join('、')} 存储新鲜度未达标（T1 partial）` : ''
        }）`
      : '';
  return {
    id: 'V2',
    name: '读口验证',
    verdict: 'pass',
    ok: true,
    detail: `${applicable.map((report) => report.kind).join('、')} 都能读出最后 20 条可解析事件${excludedNote}`,
    evidence,
  };
}

/** V3 判据：每执行体至少一个非产出证据的探活信号（T4）。 */
function judgeV3Liveness(reports: readonly ExecutorProbeReport[]): VerificationCheck {
  const applicable = reports.filter((report) => stepVerdict(report, 'T1') === 'pass');
  const failed = applicable.filter((report) => {
    const verdict = stepVerdict(report, 'T4');
    return verdict !== 'pass' && verdict !== 'partial';
  });
  const evidence = applicable.map((report) => `${report.kind}:T4=${String(stepVerdict(report, 'T4'))}`);
  if (applicable.length === 0) {
    return {
      id: 'V3',
      name: '探活信号验证',
      verdict: 'unknown',
      ok: false,
      detail: '没有执行体定位到存储（V3 的适用对象为空）',
      evidence,
    };
  }
  if (failed.length > 0) {
    return {
      id: 'V3',
      name: '探活信号验证',
      verdict: 'fail',
      ok: false,
      detail: `${failed.map((report) => report.kind).join('、')} 没有非产出证据的探活信号`,
      evidence,
    };
  }
  return {
    id: 'V3',
    name: '探活信号验证',
    verdict: 'pass',
    ok: true,
    detail: `${applicable.map((report) => report.kind).join('、')} 都有非产出证据的探活信号`,
    evidence,
  };
}

/** V4 判据：能反查到 failed 会话并读出死因（T5）。 */
function judgeV4DeadReadback(reports: readonly ExecutorProbeReport[]): VerificationCheck {
  const applicable = reports.filter((report) => stepVerdict(report, 'T1') === 'pass');
  const evidence = applicable.map((report) => `${report.kind}:T5=${String(stepVerdict(report, 'T5'))}`);
  const passed = applicable.filter((report) => stepVerdict(report, 'T5') === 'pass');
  if (passed.length > 0) {
    return {
      id: 'V4',
      name: '死任务验读回归',
      verdict: 'pass',
      ok: true,
      detail: `${passed.map((report) => report.kind).join('、')} 能反查到死会话并读出尾部`,
      evidence,
    };
  }
  const undeterminable = applicable.filter((report) => stepVerdict(report, 'T5') === 'unknown');
  return {
    id: 'V4',
    name: '死任务验读回归',
    verdict: 'unknown',
    ok: false,
    detail:
      undeterminable.length > 0
        ? '本机没有可反查的死会话样本（无主体，不是能力不足）—— 死后读口未验读'
        : '没有执行体通过死任务验读',
    evidence,
  };
}

/** V5 判据：steer 注入面验证（注入口探测 T3）。 */
function judgeV5SteerSurface(reports: readonly ExecutorProbeReport[]): VerificationCheck {
  const applicable = reports.filter((report) => stepVerdict(report, 'T1') === 'pass');
  const withSurface = applicable.filter((report) => {
    const surfaces = report.steps.find((item) => item.step === 'T3')?.evidence ?? [];
    return surfaces.length > 0;
  });
  const evidence = applicable.map((report) => {
    const surfaces = report.steps.find((item) => item.step === 'T3')?.evidence ?? [];
    return `${report.kind}:T3 surfaces=${surfaces.length > 0 ? surfaces.join(',') : '无'}`;
  });
  if (applicable.length === 0) {
    return {
      id: 'V5',
      name: 'steer 注入面验证',
      verdict: 'unknown',
      ok: false,
      detail: '没有执行体定位到存储（V5 的适用对象为空）',
      evidence,
    };
  }
  if (withSurface.length === 0) {
    return {
      id: 'V5',
      name: 'steer 注入面验证',
      verdict: 'fail',
      ok: false,
      detail: `${applicable.map((report) => report.kind).join('、')} 都没找到注入队列表 —— 通道级无旁投入口`,
      evidence,
    };
  }
  return {
    id: 'V5',
    name: 'steer 注入面验证',
    verdict: 'pass',
    ok: true,
    detail: `${withSurface.map((report) => report.kind).join('、')} 找到了注入队列表（存储面）`,
    evidence,
  };
}

/** 一次验证套件的输出。 */
export interface ExecutorVerificationReport {
  readonly checkedAt: string;
  readonly checks: readonly VerificationCheck[];
  readonly passed: number;
  readonly total: number;
  readonly degraded: boolean;
  readonly degradedReasons: readonly string[];
  readonly probes: readonly ExecutorProbeReport[];
}

/**
 * 跑一次验证套件（V1–V6；V2–V5 复用探针的实测结论）。
 *
 * @param options.kinds 要验证的执行体（缺省内置七家）。
 * @param options.probeCliFlags 是否顺带只读探一次 CLI --help。
 */
export async function runExecutorVerificationSuite(options: {
  readonly kinds?: readonly string[];
  readonly probeCliFlags?: boolean;
  /**
   * 证据搬运口（可注入 —— 单测用假证据；实跑脚本用它缓存证据，避免同一执行体扫两遍）。
   *
   * why 要这个口子：V2–V5 的判据全靠探针实测，搬运口是唯一会碰执行体存储的地方。
   *   注入一次 ⇒ 「一次扫描、一份证据」，探针报告与读口留证（尾文本）来自**同一次**观测，
   *   不会两边读到不同时刻的存储（那会让报告自相矛盾）。
   */
  readonly gatherer?: ExecutorProbeGatherer;
  /** 当前时刻（注入 ⇒ 判据纯函数不读时钟；缺省取系统时间）。 */
  readonly nowMs?: number;
}): Promise<ExecutorVerificationReport> {
  const kinds = options.kinds ?? EXECUTOR_PROBE_KINDS;
  const nowMs = options.nowMs ?? Date.now();
  const probes: ExecutorProbeReport[] = [];
  for (const kind of kinds) {
    probes.push(
      await runExecutorProbe(kind, {
        nowMs,
        probeCliFlags: options.probeCliFlags === true,
        ...(options.gatherer !== undefined ? { gatherer: options.gatherer } : {}),
      })
    );
  }
  const checks: VerificationCheck[] = [
    judgeV1MatrixSelfCheck(),
    judgeV2ReadPort(probes),
    judgeV3Liveness(probes),
    judgeV4DeadReadback(probes),
    judgeV5SteerSurface(probes),
    judgeV6NoIntrusion(VERIFY_COMMAND_MANIFEST),
  ];
  const degradedReasons = probes
    .filter((probe) => probe.capabilities.degraded)
    .map((probe) => `${probe.kind}：${probe.capabilities.degradedReasons.join('；')}`);
  return {
    checkedAt: new Date(nowMs).toISOString(),
    checks,
    passed: checks.filter((check) => check.ok).length,
    total: checks.length,
    degraded: degradedReasons.length > 0,
    degradedReasons,
    probes,
  };
}

export const executorVerifyTool: ToolSpec = {
  name: 'stratix_executor_verify',
  domain: 'executor',
  verb: 'verify',
  order: 29.7,
  description: [
    '跑**执行体接入验证套件 V1–V6**（矩阵自检 / 读口验证 / 探活信号 / 死任务验读 / steer 注入面 / 无侵入性），全部只读。',
    '何时用：接一个新执行体、准备把它标成「已接入」之前（激活门禁：探针 T1–T5 过 → 能力声明 → 验证套件 V1–V6 过 → 激活）；怀疑接入退化时重跑一次看哪一项掉了。',
    '何时不用：只想探某个执行体的五步判据 —— 用 stratix_executor_probe；只想看任务进度 —— 用 stratix_task_ask_progress。',
    '边界：**全程只读** —— 不写执行体存储、不 spawn 执行体会话；sqlite 一律 -readonly + immutable=1。',
    '判据：每项给 verdict（pass / partial / fail / unknown）+ 说明 + 证据；unknown 是「没主体 / 定不了」，fail 是「实测不成立」。',
    '黑盒降级：探针证据不足时该能力落最保守档，报告里 degraded=true 与 degraded_reasons 逐条写清成因。',
    '错误：invalid_arguments（kind 不在词表内）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      kind: {
        type: 'array',
        items: { type: 'string', minLength: 1 },
        maxItems: 7,
        description: `要验证的执行体（内置七家：${EXECUTOR_PROBE_KINDS.join(' / ')}）；缺省验证全部七家。`,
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
    const kinds = optionalStringArray(args, 'kind');
    const probeCliFlags = optionalBoolean(args, 'probe_cli_flags', false);
    for (const one of kinds ?? []) {
      if (!EXECUTOR_PROBE_KINDS.includes(one)) {
        throw new McpToolError('invalid_arguments', `不认识的执行体 kind：${one}`, {
          hint: `内置七家词表：${EXECUTOR_PROBE_KINDS.join(' / ')}`,
        });
      }
    }
    const report = await runExecutorVerificationSuite({
      ...(kinds !== undefined ? { kinds } : {}),
      probeCliFlags,
    });
    return toToolResult({
      ok: true,
      data: {
        checked_at: report.checkedAt,
        passed: report.passed,
        total: report.total,
        degraded: report.degraded,
        degraded_reasons: [...report.degradedReasons],
        checks: report.checks.map((check) => ({
          id: check.id,
          name: check.name,
          verdict: check.verdict,
          ok: check.ok,
          detail: check.detail,
          evidence: [...check.evidence],
        })),
        probes: report.probes.map((probe) => ({
          kind: probe.kind,
          capabilities: {
            can_steer: probe.capabilities.canSteer,
            can_read_session: probe.capabilities.canReadSession,
            can_probe: probe.capabilities.canProbe,
          },
          degraded: probe.capabilities.degraded,
          degraded_reasons: [...probe.capabilities.degradedReasons],
          steps: probe.steps.map((item) => ({
            step: item.step,
            name: item.name,
            verdict: item.verdict,
            detail: item.detail,
            cause: item.cause,
          })),
        })),
      },
    });
  },
};

/**
 * 接入向导的工具清单（**组合根自装** —— mcp/server.ts 的 DEFAULT_MCP_TOOLS
 * 不在本单合同内，故按仓库既有先例（管线三件）在组合根拼装，见
 * src/stratix-gateway/index.ts）。
 */
export const EXECUTOR_ONBOARD_MCP_TOOLS: readonly ToolSpec[] = [executorProbeTool, executorVerifyTool];

/**
 * 探针工具的再导出（组合根只认这一份清单；探针本体在 executor-probe.ts）。
 *
 * why 改成「import 后再 export」而不是 `export … from`：`export … from` 只转发出名、
 *   **不把名字带进本文件作用域** ⇒ 上面 EXECUTOR_ONBOARD_MCP_TOOLS 引用它时是
 *   未定义标识符（TS2304，2026-12-27 typecheck 实测红）。转发语义不变，仍是同一份 ToolSpec。
 */
export { executorProbeTool };

/** 仓内报告目录（V1 的公布出处；文件不在 ⇒ V1 只用代码侧声明，不影响判定）。 */
export function matrixReportPath(repoRoot: string = process.cwd()): string {
  return join(repoRoot, 'reports', 'design', 'executor-capability-matrix.md');
}

/** V1 的补充证据：公布实测表在不在（不在就如实说，不编）。 */
export function matrixReportExists(repoRoot: string = process.cwd()): boolean {
  return existsSync(matrixReportPath(repoRoot));
}

/** 读公布实测表里的判定词计数（供留证；读不到 ⇒ 0）。 */
export function countPublishedVerdicts(repoRoot: string = process.cwd()): number {
  try {
    const raw = readFileSync(matrixReportPath(repoRoot), 'utf8');
    return (raw.match(/\b(yes|partial|no)\b/g) ?? []).length;
  } catch {
    return 0;
  }
}
