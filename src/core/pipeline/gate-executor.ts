/**
 * 文件职责：**门禁执行编排**（SAC C07）—— 输入命令清单与工作目录，逐条、顺序、独立地跑，
 *   输出逐条结果与汇总（passed / score）。core 纯逻辑：本模块不做 IO —— spawn 由注入的
 *   `GateCommandRunner` 端口提供（Node 实现在 app 层 delivery-gate-service，`bash -lc` + 超时 kill）。
 * 输入：门禁清单（GateSpec）、工作目录、命令执行端口、可选环境变量与时钟。
 * 输出：GateRunSummary（逐条 name/command/required/exit/durationMs/logTail + passed + score）。
 * 禁止事项：
 *   1. 在这里 import child_process / fs —— 铁律 LAW-2；执行面只能从端口进来；
 *   2. 提前退出 —— 门禁逐条独立：一条 required 失败了，后面的照跑（证据要齐，裁决看全套）；
 *   3. 把日志整段塞进结果 —— logTail 只留尾部 GATE_LOG_TAIL_CODE_POINTS 码点，按码点切不坏代理对；
 *   4. 把执行端口的抛错吞掉当成功 —— 端口抛错记成该条失败（exit null + 原因进 logTail），不让整轮崩。
 *
 * @since SAC C07（门禁执行器、保护路径、返修轮）。
 */

import {
  DEFAULT_GATE_TIMEOUT_MS,
  DEFAULT_GATE_WEIGHT,
  GATE_LOG_TAIL_CODE_POINTS,
  type GateSpec,
} from './gate-table';

/** 一条门禁命令的执行请求（跑什么、在哪跑、超时多少、带什么环境变量）。 */
export interface GateCommandRequest {
  readonly command: string;
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly env?: Readonly<Record<string, string>>;
}

/** 一条门禁命令的执行结果（端口形状）：退出码（被信号杀死 = null）、是否超时与原始输出。 */
export interface GateCommandResult {
  readonly exit: number | null;
  readonly timedOut: boolean;
  readonly output: string;
}

/** 命令执行端口：Node 实现用 `bash -lc` spawn + 到点 SIGKILL；单测注入假 runner。 */
export type GateCommandRunner = (request: GateCommandRequest) => Promise<GateCommandResult>;

/** 一条门禁的运行记录（证据与 gates.json 的逐条形状，SPEC 点名）。 */
export interface GateRunRecord {
  readonly name: string;
  readonly command: string;
  readonly required: boolean;
  /** 计入得分的权重（配置给的 weight，缺省 DEFAULT_GATE_WEIGHT）。 */
  readonly weight: number;
  /** 退出码；被信号杀死 / 端口抛错 = null。 */
  readonly exit: number | null;
  readonly timedOut: boolean;
  readonly durationMs: number;
  /** 日志尾部（≤ GATE_LOG_TAIL_CODE_POINTS 码点）。 */
  readonly logTail: string;
}

/** 一轮门禁的汇总：逐条记录 + 是否全过（required 都过）+ 权重得分（仅记录）。 */
export interface GateRunSummary {
  readonly gates: readonly GateRunRecord[];
  /** required 全过 = true（非 required 失败不挡放行）。 */
  readonly passed: boolean;
  /** 权重得分：过了的门禁权重和 / 总权重和（0–1；空表按 1）。仅记录，不参与裁决。 */
  readonly score: number;
}

/** 一轮门禁的输入：清单、工作目录、执行端口、注入给命令的环境变量、时钟（算 durationMs，缺省 Date.now）。 */
export interface GateRunInput {
  readonly gates: readonly GateSpec[];
  readonly cwd: string;
  readonly run: GateCommandRunner;
  readonly env?: Readonly<Record<string, string>>;
  readonly now?: () => number;
}

/** 按码点取尾部（不切坏代理对；预算是码点数，不是 UTF-16 单元数）。 */
export function gateLogTail(output: string, budget: number = GATE_LOG_TAIL_CODE_POINTS): string {
  if (budget <= 0) return '';
  if (output.length <= budget) return output;
  // 每个码点至多 2 个 UTF-16 单元 ⇒ 预算内的尾部一定落在最后 budget×2 个单元里。
  const window = output.length > budget * 2 ? output.slice(-(budget * 2)) : output;
  return Array.from(window).slice(-budget).join('');
}

/** 一条门禁过没过：退出码 0 且没超时（null 退出码 = 被信号杀死 / 执行端口抛错 ⇒ 没过）。 */
export function gateRecordPassed(record: GateRunRecord): boolean {
  return record.exit === 0 && !record.timedOut;
}

/** 权重得分（仅记录）：过了的权重和 / 总权重和；空表按 1（没有门禁 = 没有可扣的分）。 */
export function gateScore(gates: readonly GateRunRecord[]): number {
  const total = gates.reduce((sum, gate) => sum + gate.weight, 0);
  if (total <= 0) return 1;
  const earned = gates.reduce(
    (sum, gate) => sum + (gateRecordPassed(gate) ? gate.weight : 0),
    0
  );
  return earned / total;
}

/** 一轮门禁过了没：required 全过（DESIGN §8.2 G1 的裁决口径；非 required 失败只扣分）。 */
export function gateRunPassed(gates: readonly GateRunRecord[]): boolean {
  return gates.every((gate) => !gate.required || gateRecordPassed(gate));
}

/**
 * 逐条顺序跑一轮门禁。每条独立：前一条的成败不影响后一条；执行端口抛错按该条失败记
 * （exit = null、timedOut = false、原因进 logTail），整轮不崩。
 */
export async function runGates(input: GateRunInput): Promise<GateRunSummary> {
  const now = input.now ?? ((): number => Date.now());
  const gates: GateRunRecord[] = [];
  for (const spec of input.gates) {
    const startedAt = now();
    let result: GateCommandResult;
    try {
      result = await input.run({
        command: spec.command,
        cwd: input.cwd,
        timeoutMs: spec.timeoutMs ?? DEFAULT_GATE_TIMEOUT_MS,
        ...(input.env !== undefined ? { env: input.env } : {}),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      gates.push({
        name: spec.name,
        command: spec.command,
        required: spec.required,
        weight: spec.weight ?? DEFAULT_GATE_WEIGHT,
        exit: null,
        timedOut: false,
        durationMs: now() - startedAt,
        logTail: gateLogTail(`门禁执行口抛错：${message}`),
      });
      continue;
    }
    gates.push({
      name: spec.name,
      command: spec.command,
      required: spec.required,
      weight: spec.weight ?? DEFAULT_GATE_WEIGHT,
      exit: result.exit,
      timedOut: result.timedOut,
      durationMs: now() - startedAt,
      logTail: gateLogTail(result.output),
    });
  }
  return { gates, passed: gateRunPassed(gates), score: gateScore(gates) };
}

/**
 * required 失败门禁的一行摘要（SPEC 点名：失败项名 + logTail 首行）——
 * 返修时追加进 spec 附注、超限转副驾时作为「需要你」条目的正文。
 */
export function gateFailureSummary(gates: readonly GateRunRecord[]): string {
  const failed = gates
    .filter((gate) => gate.required && !gateRecordPassed(gate))
    .map((gate) => {
      const firstLine = gate.logTail.split('\n', 1)[0]?.trim() ?? '';
      const detail = firstLine.length > 0 ? `：${firstLine}` : `（exit=${gate.exit}${gate.timedOut ? '，超时被 kill' : ''}）`;
      return `${gate.name}${detail}`;
    });
  return failed.join('；');
}
