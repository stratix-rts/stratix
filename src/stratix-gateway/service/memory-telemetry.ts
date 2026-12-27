/**
 * 文件职责：**网关进程周期内存遥测**（@since task_1798397072645_9 · SPEC m16）—— 每周期采
 *   **一行**结构化 JSON（进程 RSS / heap / external / arrayBuffers + 可归因子系统计数）直写
 *   stdout；RSS 超阈值 ⇒ **同一行**升格 warn（stderr）；RSS 连涨（连续 3 拍较 3 拍前基线涨幅 >25%）
 *   ⇒ **追加一行**趋势 warn，同一段上涨只报一次（@since task_1798413421417_18）。
 *   只观测、不处置 —— 先遥测，根治另立单。
 *
 * 事故形状（2026-12-27 18:59:36）：systemd-oomd 杀死 stratix-autopilot 服务单元 —— 35 进程、
 *   Mem peak 6.4G、跑了 4h11m。worker 有独立 cgroup（memory.max=3G + oomd-omit），被杀的是
 *   **网关本体**；而服务单元没有任何周期性内存构成遥测，事后只剩 systemd 的一个峰值数：
 *   不知道 RSS 从哪一拍开始涨、涨的时候哪个子系统在涨（会话事件？驱动者注册表？检查点链？）。
 *   本模块补的就是那条时间序列。
 *
 * ── 行格式（单行 JSON、无前缀：`journalctl -o cat` 可直接喂 jq；`kind` 是 grep 锚点）──────
 *   {"kind":"memory-telemetry","level":"info","at":"<ISO-8601>","pid":123,"uptimeMs":4567,
 *    "intervalMs":300000,"rssWarnBytes":4294967296,
 *    "rss":…,"heapUsed":…,"heapTotal":…,"external":…,"arrayBuffers":…,
 *    "counters":{"<name>":<number|null>,…}}
 *   - rss / heapUsed / heapTotal / external / arrayBuffers：`process.memoryUsage()` 原值（字节）；
 *   - rss > rssWarnBytes ⇒ level="warn" 且经 sink.warn 写出（同一行、同一组数，只换级别）；
 *   - counters：组合根登记的可归因子系统计数；某个读口抛错 ⇒ 该键给 null（不猜成 0）。
 *
 * ── 与 log-noise（stdout 降噪门）的分工 ──────────────────────────────────────────
 *   - 降噪门的 info 采样只作用于 express 请求行（index.ts 中间件），窗口合并只认两类窄模式
 *     （容量护栏归档 / 启动对账缺口）；遥测行两处都不经过、也不命中 ⇒ 不采样、不合并。
 *   - why 不复用窗口合并：遥测本身已是周期单行（缺省 5 分钟 ⇒ 288 行/天），合并会把时间序列
 *     压成「窗口内 N 条 + 最后一条」—— RSS 曲线要的恰恰是逐点。
 *
 * ── 起停纪律（与 boot.ts 既有周期节点同一手法）──────────────────────────────────
 *   - start() 幂等；起即采一行**开机基线**（不等第一个周期 —— 基线是「涨了多少」的原点）；
 *   - 定时器 unref（不吊住进程退出）；stop() 幂等、清定时器（不留悬垂句柄）；停后再起 ⇒ 新基线；
 *   - intervalMs <= 0 ⇒ 只采基线、不起定时器（与保留工作区回收 `intervalMs: 0` 同语义）；
 *   - intervalMs 非有限（NaN / Infinity）⇒ 回缺省 300_000；intervalMs > Node 定时器上限（2^31-1
 *     毫秒）⇒ 夹到上限 —— 两者都**绝不原样交给 setInterval**：Node 对超限 / Infinity 的延迟一律
 *     **回落成 1ms**（一拍 1 行的日志热循环），且一个坏参数不该让遥测静默停摆。
 *
 * ── 趋势告警（@since task_1798413421417_18）—— RSS 连涨 ⇒ 追加一行 warn ─────────────────
 *   口径（三个数只有本文件顶部常量一处）：
 *   - 触发：连续 MEMORY_TELEMETRY_TREND_RISING_TICKS（3）拍 RSS **逐拍严格上涨**（持平即断），
 *     且当前拍较 **3 拍前基线**的涨幅 (rss − baseline) / baseline **严格大于**
 *     MEMORY_TELEMETRY_TREND_RISE_RATIO（0.25）—— 恰 25% 不算。基线 <= 0（非物理读数）⇒ 涨幅
 *     不可算 ⇒ 不报。
 *   - 同一段上涨只报一次：触发即上闩，之后继续涨多少拍都不再追加。
 *   - 复位：出现一拍 RSS **低于触发时的最近高点**（= 触发拍的 RSS —— 触发拍是那段连涨的最高拍）
 *     才解闩；解闩后重新满足触发条件可再报。冲高后回调但仍 >= 触发拍 RSS ⇒ 不算回落、不复位。
 *   - 与 RSS > rssWarnBytes 升格彼此独立：趋势行是**追加**的第二行，常规行逐字不变；
 *     at 复用同拍常规行的时间戳（journal 里两行按 at 对得上）。
 *   - 坏读数（NaN / ±Infinity）：那一拍照占窗口一位（保住「3 拍前」就是 3 拍前），连涨计数归零，
 *     下一拍没有可比的上一拍也不算上涨 —— 宁可少报，不错报。内存读口抛错的那一拍同理
 *     （定时器路径把「没读到数」当一次坏读数喂给检测器；闩不动 —— 读失败不会解闩造成重复报）。
 *   - 停后再起 ⇒ 趋势状态随基线一起清零（跨起停的「连涨」不算连续）。
 *   行格式（单行 JSON、同一 kind 锚点；`alert` 键区分形状，与降级行的 `error` 键同一手法）：
 *   {"kind":"memory-telemetry","level":"warn","at":"<ISO-8601>","alert":"rss-rising",
 *    "rssBaselineBytes":…,"rss":…,"risingTicks":3,"riseRatio":…}
 *
 * 禁止事项：
 *   1. 遥测不许成为新的崩溃源 —— 一拍里的任何抛错都接住、降成一行 warn（定时器回调里的未捕获
 *      异常会直接杀死网关进程 —— 那正是本单要观测的事故的翻版）；
 *   2. 持有 WorldState / store 引用 —— 计数一律经 `counters[].read()` 端口取，数什么归组合根；
 *   3. 自己读环境变量 —— 开关 / 周期 / 阈值全部从组合根参数来（生产路径与测试路径一眼分得开）；
 *   4. 输出多行或带换行 —— 单行是 grep / jq 可用的前提（JSON.stringify 天然无换行）。
 */

/** 采样周期缺省值（毫秒）：5 分钟一行 ⇒ 288 行/天，足够画出 4 小时级的增长曲线。 */
export const MEMORY_TELEMETRY_INTERVAL_DEFAULT_MS = 300_000;

/** RSS 升格阈值缺省值（字节）：4 GiB（票面口径：网关本体超过它就该被看见）。 */
export const MEMORY_TELEMETRY_RSS_WARN_DEFAULT_BYTES = 4_294_967_296;

/**
 * Node 定时器延迟上限（毫秒）：setInterval 的延迟是 32 位有符号整数，超出（含 Infinity / NaN）
 *   一律被 Node **回落成 1ms**（TimeoutOverflowWarning）⇒ 遥测周期若原样透传，一拍 1 行日志热循环。
 *   故周期一律先夹到本上限再交给 setInterval。
 */
export const MEMORY_TELEMETRY_MAX_INTERVAL_MS = 2_147_483_647;

/** 行的 grep / jq 锚点（`grep -F '"kind":"memory-telemetry"'`）。 */
export const MEMORY_TELEMETRY_LINE_KIND = 'memory-telemetry';

/**
 * 趋势告警 · 连涨拍数阈值：连续这么多个周期 RSS 逐拍严格上涨才算「连涨」。
 *   3 拍 = 基线 + 3 拍上涨 = 缺省周期下 15 分钟一段单调上爬 —— 单拍毛刺到不了，泄漏爬得到。
 */
export const MEMORY_TELEMETRY_TREND_RISING_TICKS = 3;

/**
 * 趋势告警 · 涨幅阈值：当前拍较 **3 拍前基线**的涨幅 (rss − baseline) / baseline **严格大于**本值才报
 *   （票面口径「>25%」：恰 25% 不算涨）。
 */
export const MEMORY_TELEMETRY_TREND_RISE_RATIO = 0.25;

/** 趋势告警行的形状判别键值（`alert` 键；与降级行的 `error` 键同一手法）。 */
export const MEMORY_TELEMETRY_ALERT_RSS_RISING = 'rss-rising';

/**
 * 一行遥测的级别：info = 常态；warn = RSS 超阈值（同一行升格）。
 * 趋势告警行与降级行也走 warn，各自带 `alert` / `error` 键区分形状。
 */
export type MemoryTelemetryLevel = 'info' | 'warn';

/** 可归因子系统计数：组合根登记「数什么、从哪数」。 */
export interface MemoryTelemetryCounter {
  /** 键名（进 counters 对象；camelCase，单行可 grep）。 */
  readonly name: string;
  /** 读口：返回当前计数。抛错 ⇒ 本拍该键记 null（不猜成 0、不挡其它计数）。 */
  readonly read: () => number;
}

/** 一拍采样（即写出那一行的 JSON 形状 —— 键序即行序，测试断言的就是线上的）。 */
export interface MemoryTelemetrySample {
  readonly kind: typeof MEMORY_TELEMETRY_LINE_KIND;
  readonly level: MemoryTelemetryLevel;
  /** 采样时刻（ISO-8601，UTC）；注入时钟坏了 ⇒ null（形状不许漂，值可以缺）。 */
  readonly at: string | null;
  readonly pid: number;
  /** 进程 uptime（毫秒，取整）—— 与 systemd 的「跑了多久」同一把尺。 */
  readonly uptimeMs: number;
  readonly intervalMs: number;
  readonly rssWarnBytes: number;
  readonly rss: number;
  readonly heapUsed: number;
  readonly heapTotal: number;
  readonly external: number;
  readonly arrayBuffers: number;
  /** 子系统计数（读失败的键 = null）。 */
  readonly counters: Readonly<Record<string, number | null>>;
}

/** 输出口（级别由本模块裁决，口只负责分流；缺省 = console.info / console.warn）。 */
export interface MemoryTelemetrySink {
  info(line: string): void;
  warn(line: string): void;
}

export interface MemoryTelemetryOptions {
  /**
   * 采样周期（毫秒）；缺省 300_000；`<= 0` = 只采开机基线、不起定时器；
   * 非有限数 ⇒ 回缺省；超 Node 定时器上限（2^31-1）⇒ 夹到上限
   *   （setInterval 对超限 / Infinity 延迟会回落成 1ms ⇒ 日志热循环）。
   */
  readonly intervalMs?: number;
  /** RSS 升格阈值（字节）；缺省 4 GiB；非有限数 / 负数回缺省（不让一个坏参数静默关掉升格）。 */
  readonly rssWarnBytes?: number;
  /** 可归因子系统计数（缺省空 ⇒ 行里 counters 为 {}）。 */
  readonly counters?: readonly MemoryTelemetryCounter[];
  /** 内存读口（缺省 `process.memoryUsage`；单测注入固定值）。 */
  readonly readMemoryUsage?: () => NodeJS.MemoryUsage;
  /** 时钟（缺省 Date.now；单测注入）。 */
  readonly now?: () => number;
  /** 输出口（缺省 console.info / console.warn 直写）。 */
  readonly sink?: MemoryTelemetrySink;
}

/** 遥测节点（起 / 停 / 手动采一拍）。 */
export interface MemoryTelemetry {
  readonly intervalMs: number;
  readonly rssWarnBytes: number;
  /** 起遥测（幂等；起即采一行开机基线，再按周期起定时器 —— unref，不吊住进程退出）。 */
  start(): void;
  /** 停遥测（幂等；清定时器 —— 不留悬垂句柄）。 */
  stop(): void;
  /** 手动采一拍并写出（返回采样；单测与「立刻看一眼」用）。 */
  sample(): MemoryTelemetrySample;
}

/** 一拍失败的降级行（同样单行 JSON、同一锚点 —— 遥测自身出错也要在 journal 里看得见）。 */
interface MemoryTelemetryFailureLine {
  readonly kind: typeof MEMORY_TELEMETRY_LINE_KIND;
  readonly level: 'warn';
  readonly at: string | null;
  readonly error: string;
}

/** 趋势告警的判定结果（一拍至多一个；写出时再补 kind / level / at 成一行）。 */
interface RssRisingTrendAlert {
  /** 3 拍前基线（字节）。 */
  readonly rssBaselineBytes: number;
  /** 触发拍 RSS（字节）。 */
  readonly rss: number;
  /** 连涨拍数（截至触发拍，逐拍严格上涨的拍数；>= 阈值 3）。 */
  readonly risingTicks: number;
  /** 涨幅 =（当前 − 基线）/ 基线（有限数：触发要求基线 > 0）。 */
  readonly riseRatio: number;
}

/** 写出的趋势告警行（单行 JSON、同一 kind 锚点 —— 文件头「趋势告警」段的那个形状）。 */
interface MemoryTelemetryTrendAlertLine {
  readonly kind: typeof MEMORY_TELEMETRY_LINE_KIND;
  readonly level: 'warn';
  /** 与同拍常规行同一个时间戳（两行在 journal 里按 at 对得上）。 */
  readonly at: string | null;
  readonly alert: typeof MEMORY_TELEMETRY_ALERT_RSS_RISING;
  readonly rssBaselineBytes: number;
  readonly rss: number;
  readonly risingTicks: number;
  readonly riseRatio: number;
}

/**
 * RSS 连涨趋势检测器 —— 纯状态机：吃一拍 RSS，吐「本拍是否触发」；不写出、不读时钟。
 *   状态三件：
 *   - recent：最近（阈值 + 1）拍的 RSS，首位 = 3 拍前基线、末位 = 当前拍；坏读数照占一位；
 *   - risingTicks：连涨拍数 —— 较上一拍严格上涨 +1，持平 / 回落 / 上一拍是坏读数 ⇒ 归 0；
 *   - 闩（alerted + alertHighRss）：触发即上闩；出现一拍 RSS 低于触发时最近高点才解闩。
 * why 单独成函数而不摊进 collect：判定是纯的（同一段输入永远同一段输出），写出 / 时间戳 /
 *   输出口都留在外面 —— 趋势逻辑出岔也碰不到常规行。
 */
function createRssRisingTrendTracker(): {
  observe(rss: number): RssRisingTrendAlert | null;
  reset(): void;
} {
  const windowTicks = MEMORY_TELEMETRY_TREND_RISING_TICKS + 1;
  let recent: number[] = [];
  let risingTicks = 0;
  let alerted = false;
  let alertHighRss: number | null = null;

  return {
    observe(rss: number): RssRisingTrendAlert | null {
      const previous = recent.length > 0 ? recent[recent.length - 1] : null;
      const readable = Number.isFinite(rss);
      // 与 NaN 比较恒为 false ⇒ 坏读数那拍与它后面一拍都算不上「上涨」。
      risingTicks = readable && previous !== null && rss > previous ? risingTicks + 1 : 0;
      recent.push(rss);
      if (recent.length > windowTicks) recent.shift();
      if (!readable) return null; // 坏读数：连涨归零，本拍无可判。
      if (alerted) {
        // 上闩期间只看一件事：回落到触发时高点以下了没有。回落 ⇒ 解闩（本拍是回落拍，不可能触发）。
        if (alertHighRss !== null && rss < alertHighRss) {
          alerted = false;
          alertHighRss = null;
        }
        return null;
      }
      if (recent.length < windowTicks || risingTicks < MEMORY_TELEMETRY_TREND_RISING_TICKS) return null;
      const rssBaselineBytes = recent[0];
      if (!(rssBaselineBytes > 0)) return null; // 基线 <= 0：涨幅不可算（非物理读数）⇒ 不报。
      const riseRatio = (rss - rssBaselineBytes) / rssBaselineBytes;
      if (!(riseRatio > MEMORY_TELEMETRY_TREND_RISE_RATIO)) return null; // 严格大于：恰 25% 不报。
      alerted = true;
      alertHighRss = rss;
      return { rssBaselineBytes, rss, risingTicks, riseRatio };
    },

    reset(): void {
      recent = [];
      risingTicks = 0;
      alerted = false;
      alertHighRss = null;
    },
  };
}

const DEFAULT_SINK: MemoryTelemetrySink = {
  info: (line: string): void => console.info(line),
  warn: (line: string): void => console.warn(line),
};

/**
 * 建一个内存遥测节点。
 *
 * why 是节点而不是写在 boot 里：周期 / 阈值 / 内存读口 / 时钟 / 输出口都要能单测 ——
 *   生产链路上没法制造「RSS 超过 4 GiB」那一刻，也不能为测试真等 5 分钟。
 */
export function createMemoryTelemetry(options: MemoryTelemetryOptions = {}): MemoryTelemetry {
  const requestedIntervalMs = options.intervalMs ?? MEMORY_TELEMETRY_INTERVAL_DEFAULT_MS;
  // 周期解析三档（why 与阈值坏值回缺省同一口径 —— 坏参数不许**静默关掉遥测**）：
  //   ① 非有限数（NaN / ±Infinity）⇒ 回缺省 300_000：
  //      why 不用「回缺省」以外的口径：Infinity 原样进 setInterval，Node 会回落成 **1ms**
  //      ⇒ 每毫秒一行 JSON 日志 ⇒ 日志热循环 + CPU 打满（观测件自己成了噪声源，比没观测更糟）；
  //      而「静默只采基线」同样不可取 —— 配置写错就让遥测悄悄停摆，正是本单事故（没遥测 ⇒ 事后只有
  //      一个峰值数）的翻版。
  //   ② 有限且 > 0 ⇒ 夹到 Node 定时器上限（2^31-1）：同样是超限回落成 1ms 的坑。
  //   ③ 有限且 <= 0 ⇒ **显式**只要基线（不起定时器）：与保留工作区回收 `intervalMs: 0` 同语义，
  //      是有意为之的降级开关，不是坏参数 ⇒ 照旧照办。
  const intervalMs = !Number.isFinite(requestedIntervalMs)
    ? MEMORY_TELEMETRY_INTERVAL_DEFAULT_MS
    : requestedIntervalMs <= 0
      ? requestedIntervalMs
      : Math.min(requestedIntervalMs, MEMORY_TELEMETRY_MAX_INTERVAL_MS);
  const requestedWarnBytes = options.rssWarnBytes ?? MEMORY_TELEMETRY_RSS_WARN_DEFAULT_BYTES;
  const rssWarnBytes =
    Number.isFinite(requestedWarnBytes) && requestedWarnBytes >= 0
      ? requestedWarnBytes
      : MEMORY_TELEMETRY_RSS_WARN_DEFAULT_BYTES;
  const counters = options.counters ?? [];
  const readMemoryUsage = options.readMemoryUsage ?? ((): NodeJS.MemoryUsage => process.memoryUsage());
  const now = options.now ?? ((): number => Date.now());
  const sink = options.sink ?? DEFAULT_SINK;
  const trend = createRssRisingTrendTracker();
  let started = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  /**
   * 取一拍：内存读口 + 各计数读口 → 采样对象（升格裁决在这一拍，不缓存上一拍）。不写出。
   *
   * why 时间戳单独兜住：`new Date(now()).toISOString()` 在 now 返回非法值（NaN / 超范围）时
   *   抛 RangeError（Invalid time value）。旧写法让它裸奔在 collect 里 ⇒ 一拍直接抛出 ⇒
   *   降级行也用同一个坏时钟 ⇒ 降级行自己再抛 ⇒ 定时器回调里出现未捕获异常 ⇒ **杀掉网关进程**。
   *   故这里降级成「时间戳写 null」：宁可这一拍少一个时间字段，也不许把观测件变成崩溃源。
   */
  const collect = (): MemoryTelemetrySample => {
    const usage = readMemoryUsage();
    const at = safeTimestamp();
    const counted: Record<string, number | null> = {};
    for (const counter of counters) {
      try {
        counted[counter.name] = counter.read();
      } catch {
        // 读口抛错 ⇒ 该键 null（本拍「不知道」就写不知道；不猜成 0，也不挡其它计数）。
        counted[counter.name] = null;
      }
    }
    return {
      kind: MEMORY_TELEMETRY_LINE_KIND,
      level: usage.rss > rssWarnBytes ? 'warn' : 'info',
      at,
      pid: process.pid,
      uptimeMs: Math.round(process.uptime() * 1000),
      intervalMs,
      rssWarnBytes,
      rss: usage.rss,
      heapUsed: usage.heapUsed,
      heapTotal: usage.heapTotal,
      external: usage.external,
      arrayBuffers: usage.arrayBuffers,
      counters: counted,
    };
  };

  /**
   * 安全时间戳：注入的时钟坏了（抛错 / 非法值）⇒ 记 null，绝不让采样因「打时间戳」失败。
   *   why 记 null 而不是省略字段：字段在不在由 schema 定，时间值坏掉只该让**值**缺，形状不许漂。
   */
  const safeTimestamp = (): string | null => {
    try {
      const date = new Date(now());
      const iso = date.toISOString();
      return Number.isNaN(date.getTime()) ? null : iso;
    } catch {
      return null;
    }
  };

  /** 写出一拍（按采样自带的级别分流）。 */
  const emit = (snapshot: MemoryTelemetrySample): void => {
    const line = JSON.stringify(snapshot);
    if (snapshot.level === 'warn') sink.warn(line);
    else sink.info(line);
  };

  /**
   * 一拍失败 ⇒ 降成一行 warn；输出口自己坏了 ⇒ 没有第二条路可报，吞掉（不许杀进程）。
   *
   * why 整段裹在 try 里（而不是只裹 sink.warn）：时间戳也是 `now()` 算出来的 —— 时钟一旦坏了
   *   （now 抛错 / 返回非法 Date），`new Date(now()).toISOString()` 自己就会抛 RangeError
   *   「Invalid time value」。旧写法把这一行放在 try 之外 ⇒ 降级路径自己再抛一次
   *   ⇒ 定时器回调里出现未捕获异常 ⇒ **直接杀死网关进程** —— 那正是本单要观测的事故的翻版。
   */
  const emitFailure = (error: unknown): void => {
    try {
      const line: MemoryTelemetryFailureLine = {
        kind: MEMORY_TELEMETRY_LINE_KIND,
        level: 'warn',
        at: safeTimestamp(),
        error: error instanceof Error ? error.message : String(error),
      };
      sink.warn(JSON.stringify(line));
    } catch {
      // 降级行自己也造不出来（时钟坏了 / 日志口抛了）：无处可报。
      // 遥测的职责是观测，不是把网关拖下水。
    }
  };

  /** 采一拍并写出（定时器与开机基线都走它；单测与「立刻看一眼」直接调它）。 */
  const sample = (): MemoryTelemetrySample => {
    const snapshot = collect();
    emit(snapshot); // 常规行先写 —— 趋势告警是**追加**，永远不改这一行。
    const trendAlert = trend.observe(snapshot.rss);
    if (trendAlert !== null) {
      const line: MemoryTelemetryTrendAlertLine = {
        kind: MEMORY_TELEMETRY_LINE_KIND,
        level: 'warn',
        at: snapshot.at, // 复用同拍常规行的时间戳：不再碰一次时钟。
        alert: MEMORY_TELEMETRY_ALERT_RSS_RISING,
        rssBaselineBytes: trendAlert.rssBaselineBytes,
        rss: trendAlert.rss,
        risingTicks: trendAlert.risingTicks,
        riseRatio: trendAlert.riseRatio,
      };
      sink.warn(JSON.stringify(line));
    }
    return snapshot;
  };

  const tick = (): void => {
    try {
      sample();
    } catch (error) {
      // 这一拍没读到数 ⇒ 对趋势检测器等同一次坏读数（连涨归零、照占窗口一位）：
      //   跨读失败的「连涨」不算连续。只喂检测器，不解闩。
      trend.observe(Number.NaN);
      // 双层保险：emitFailure 内部已自带 try（时钟坏了也不许再抛）—— 这里再兜一层，
      //   保证「定时器回调里绝不出现未捕获异常」这条硬约束不依赖下游实现细节。
      try {
        emitFailure(error);
      } catch {
        // 兜底也失败：无处可报，吞掉（绝不许杀掉网关）。
      }
    }
  };

  return {
    intervalMs,
    rssWarnBytes,

    start(): void {
      if (started) return;
      started = true;
      trend.reset(); // 新基线 = 新原点：跨起停的「连涨」不算连续。
      tick(); // 开机基线：不等第一个周期 —— 「涨了多少」要有一个装完之后的原点。
      if (!(intervalMs > 0)) return; // <= 0 / 非有限数：只采基线，不起定时器。
      timer = setInterval(tick, intervalMs);
      // Node 侧有 unref；浏览器侧 / 假定时器没有 → 跳过（与既有巡检器同一手法）。
      (timer as unknown as { unref?: () => void }).unref?.();
    },

    stop(): void {
      started = false;
      if (timer === null) return;
      clearInterval(timer);
      timer = null;
    },

    sample,
  };
}
