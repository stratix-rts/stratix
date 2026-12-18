/**
 * 文件职责：gateway stdout 日志降噪策略（task_1797552281228_25 · journal 请求级日志降噪）。
 *
 * 背景（依据 reports/perf/rss-composition-2026-12-18.md §2.5 P2）：gateway stdout 每请求
 *   直写 journald —— 今日 journal 计数 `POST /mcp` 1,025 行、容量护栏 468 行、启动对账缺口
 *   1,609 行。本模块提供三件事：
 *     ① 请求级日志（express 日志中间件，每请求一行，info 级）：按级别过滤 + 采样 ——
 *        warn / error 永不采样丢弃，info 级按 1/N 采样（N 缺省 20，可配置）；
 *     ② 周期性长日志（容量护栏归档、启动对账缺口这类每事件一行的模式）：窗口内合并，
 *        到窗时出一行周期摘要（窗口内计数 + 最后状态）；
 *     ③ 配置读取：环境变量开关与采样率（缺省 = 本单默认行为：降噪开启、info 1/20）。
 *
 * 口径与边界：
 *   - **事件本体不动**：本模块只决定「stdout 上打不打这一行」，不改任何持久层 ——
 *     容量护栏的归档照旧落 `.stratix/history`（sessionEventGuard.enforce 在打日志之前
 *     已经落盘），对账报告照旧返回给调用方（SQLite / world 态数据零改动）。
 *   - **开关关闭 = 现状**：`enabled: false` 时所有 should* / observe* 恒真、不缓冲、
 *     无摘要 —— 行为与引入本模块之前逐字一致。
 *   - **探活判据不丢**：探活走 HTTP /api/health 端点（不解析 journal 行），组合根对
 *     探活路径的请求行豁免采样（见 index.ts 中间件接线）；本模块的 warn / error 恒真。
 *   - 级别由调用方声明（中间件恒 info；logger 接线处按既有 console 方法），本模块不做
 *     内容猜测 —— 猜错的代价是丢关键行，宁可让调用方说清。
 */

/** 日志级别（由调用方声明；warn / error 在任何配置下都逐条放行）。 */
export type LogNoiseLevel = 'info' | 'warn' | 'error';

/** 降噪配置（环境变量读取结果或测试注入）。 */
export interface LogNoiseConfig {
  /** 总开关：false = 行为与现状逐字一致（不采样、不合并、无摘要）。缺省 true。 */
  readonly enabled: boolean;
  /** info 级采样率 N：每 N 条放行 1 条（N <= 1 = 逐条）。缺省 20（1/20）。 */
  readonly infoSampleRate: number;
  /** 周期摘要窗口（毫秒）：窗口内同模式行合并成一行摘要。缺省 60000。 */
  readonly summaryWindowMs: number;
}

/** 缺省配置 = 本单票面默认行为。 */
export const LOG_NOISE_DEFAULTS: LogNoiseConfig = {
  enabled: true,
  infoSampleRate: 20,
  summaryWindowMs: 60_000,
};

/** 合并模式：命中 test 的行进窗口缓冲，等周期摘要。 */
export interface LogNoisePattern {
  readonly name: string;
  readonly test: (line: string) => boolean;
}

/**
 * 缺省合并模式（票面点名的两类周期性长日志）：
 *   - 容量护栏归档行（storage.ts 的「会话事件容量护栏：归档最老事件 …」——
 *     正常归档是周期事件，事件本体已落 history/，stdout 只需周期摘要）；
 *   - 启动对账缺口行（world-restore.ts 的「启动对账缺口：…」—— 每次启动逐缺口一行，
 *     报告本体照常返回调用方）。
 * 刻意**窄匹配**：同源的「守门异常」「对账失败」等错误行不命中 ⇒ 照常逐条放行 ——
 * 关键错误永不进合并缓冲。
 */
export const DEFAULT_LOG_NOISE_PATTERNS: readonly LogNoisePattern[] = [
  {
    name: 'capacity-guard',
    test: (line) => line.includes('容量护栏') && line.includes('归档最老事件'),
  },
  {
    name: 'reconcile-gap',
    test: (line) => line.includes('启动对账缺口'),
  },
];

/** 开关值解析：0 / false / off / no（不分大小写）= 关；其余（含未设）= 开。 */
function parseEnabled(raw: string | undefined): boolean {
  if (raw === undefined) return LOG_NOISE_DEFAULTS.enabled;
  const normalized = raw.trim().toLowerCase();
  return !(normalized === '0' || normalized === 'false' || normalized === 'off' || normalized === 'no');
}

/** 正整数解析：非法 / 越界回缺省（如实回缺省，不抛 —— 日志配置不该挡启动）。 */
function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  const value = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/**
 * 从环境变量读降噪配置（缺省 = 本单默认行为）：
 *   - `STRATIX_LOG_NOISE`：总开关（0 / false / off / no = 关；未设 = 开）；
 *   - `STRATIX_LOG_INFO_SAMPLE_RATE`：info 采样率 N（缺省 20）；
 *   - `STRATIX_LOG_SUMMARY_WINDOW_MS`：摘要窗口毫秒（缺省 60000）。
 */
export function readLogNoiseConfig(env: NodeJS.ProcessEnv = process.env): LogNoiseConfig {
  return {
    enabled: parseEnabled(env.STRATIX_LOG_NOISE),
    infoSampleRate: parsePositiveInt(env.STRATIX_LOG_INFO_SAMPLE_RATE, LOG_NOISE_DEFAULTS.infoSampleRate),
    summaryWindowMs: parsePositiveInt(env.STRATIX_LOG_SUMMARY_WINDOW_MS, LOG_NOISE_DEFAULTS.summaryWindowMs),
  };
}

export interface LogNoiseGateOptions {
  /** 配置注入（缺省 = readLogNoiseConfig() 读进程环境）。 */
  readonly config?: LogNoiseConfig;
  /** 合并模式注入（缺省 = DEFAULT_LOG_NOISE_PATTERNS）。 */
  readonly patterns?: readonly LogNoisePattern[];
  /** 时钟注入（缺省 = Date.now；测试用可控时钟，不碰真 timer）。 */
  readonly now?: () => number;
}

/** 一个模式一个窗口缓冲：计数 + 最后状态（最后一行原文，摘要里引用）。 */
interface WindowBuffer {
  count: number;
  lastLine: string;
  windowStart: number;
}

/** 摘要行长度上限：最后状态只引用前 200 字符，摘要行自己不许变成新噪源。 */
const SUMMARY_LAST_LINE_LIMIT = 200;

export interface LogNoiseGate {
  readonly config: LogNoiseConfig;
  /**
   * 按级别问「这一行打不打」：warn / error 恒真（永不采样丢弃）；
   * info 走采样（每 infoSampleRate 条放行第 1 条；rate <= 1 或开关关 = 恒真）。
   */
  shouldLog(level: LogNoiseLevel): boolean;
  /**
   * 周期模式行问「这一行现在打不打」：命中合并模式 ⇒ false（行进窗口缓冲，等摘要）；
   * 未命中或开关关 ⇒ true（照常逐条打，行为与现状一致）。
   */
  observePeriodic(line: string): boolean;
  /**
   * 封窗取摘要：把所有非空窗口封成摘要行（窗口内计数 + 最后状态）并返回，队列清空。
   * 组合根按 summaryWindowMs 周期调用 + 关停时最后调一次。无缓冲时返回空数组。
   */
  drainSummaries(): string[];
  /** 当前缓冲里的行数（诊断 / 测试用）。 */
  pendingCount(): number;
  /** 清缓冲（组合根关停收尾用；timer 由组合根自己清）。 */
  dispose(): void;
}

/**
 * 建降噪门。无 timer、无 sink —— 只判与攒；什么时候打、打去哪，归组合根
 * （index.ts 接线：中间件 / logger 包装 / setInterval 摘要 flush / 关停清理）。
 */
export function createLogNoiseGate(options: LogNoiseGateOptions = {}): LogNoiseGate {
  const config = options.config ?? readLogNoiseConfig();
  const patterns = options.patterns ?? DEFAULT_LOG_NOISE_PATTERNS;
  const now = options.now ?? (() => Date.now());

  let infoCounter = 0;
  const buffers = new Map<string, WindowBuffer>();
  const sealed: string[] = [];

  const formatSummary = (name: string, buffer: WindowBuffer): string => {
    const last =
      buffer.lastLine.length > SUMMARY_LAST_LINE_LIMIT
        ? `${buffer.lastLine.slice(0, SUMMARY_LAST_LINE_LIMIT)}…`
        : buffer.lastLine;
    return `[log-noise] 周期日志合并：${name} 窗口内 ${buffer.count} 条，最后一条：${last}`;
  };

  const sealWindow = (name: string, buffer: WindowBuffer): void => {
    if (buffer.count > 0) sealed.push(formatSummary(name, buffer));
  };

  return {
    config,

    shouldLog(level: LogNoiseLevel): boolean {
      if (!config.enabled) return true;
      if (level !== 'info') return true; // warn / error 永不采样丢弃
      if (config.infoSampleRate <= 1) return true;
      infoCounter += 1;
      // 每周期第 1 条放行（counter % N === 1）⇒ 采样窗口开头不哑火。
      return infoCounter % config.infoSampleRate === 1;
    },

    observePeriodic(line: string): boolean {
      if (!config.enabled) return true;
      const pattern = patterns.find((candidate) => candidate.test(line));
      if (!pattern) return true; // 非合并类目：照常逐条打
      const stamp = now();
      let buffer = buffers.get(pattern.name);
      if (buffer && stamp - buffer.windowStart >= config.summaryWindowMs) {
        // 窗已到而摘要还没被取走（timer 失灵兜底）：先封旧窗再开新窗。
        sealWindow(pattern.name, buffer);
        buffer = undefined;
      }
      if (!buffer) {
        buffer = { count: 0, lastLine: '', windowStart: stamp };
        buffers.set(pattern.name, buffer);
      }
      buffer.count += 1;
      buffer.lastLine = line;
      return false; // 本行已进缓冲，由摘要代言
    },

    drainSummaries(): string[] {
      if (!config.enabled) return [];
      for (const [name, buffer] of buffers) {
        sealWindow(name, buffer);
        buffers.delete(name);
      }
      const out = sealed.splice(0, sealed.length);
      return out;
    },

    pendingCount(): number {
      let total = 0;
      for (const buffer of buffers.values()) total += buffer.count;
      return total;
    },

    dispose(): void {
      buffers.clear();
      sealed.length = 0;
    },
  };
}
