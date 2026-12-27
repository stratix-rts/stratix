/**
 * 文件职责：网关周期内存遥测（src/stratix-gateway/service/memory-telemetry.ts）的单测
 *   （task_1798397072645_9 · SPEC m16；⑥ 趋势告警 task_1798413421417_18）。验六件事
 *   （票面验收 ① ② + 起停纪律 + 韧性 + 组合根接线 + 趋势告警）：
 *     ① 周期触发产出一行含 rss 与子系统计数的遥测（单行 JSON 可解析；info 级走 sink.info）；
 *     ② RSS 超阈值时**同一行**升格 warn（走 sink.warn；数值同一组、边界 = 严格大于）；
 *     ③ 起停纪律：起即一行基线、start/stop 幂等、stop 后定时器一个不剩、停后再起换新基线、
 *        `intervalMs: 0` 只采基线；
 *     ④ 韧性：计数读口抛错 ⇒ 该键 null、其余照记；内存读口抛错 ⇒ 降成一行 warn、不抛、下一拍照采；
 *     ⑤ 组合根接线（bootStratixService）：缺省开（基线行经 console.info 可见）、周期由参数块
 *        传入、五个子系统计数键齐全、`enabled: false` 不起、stop 后不再采样。
 *     ⑥ 趋势告警（纯增量）：连续 3 拍 RSS 逐拍严格上涨且较 3 拍前基线涨幅 >25% ⇒ 追加一行 warn
 *        （基线值 / 当前值 / 连涨拍数；恰 25% 不报）；同一段上涨只报一次、须回落到触发时高点以下
 *        才复位；与 RSS>4GiB 升格彼此独立；坏读数不报；停后再起趋势状态清零；常规行逐字不变。
 * 输入：无外部依赖（内存读口 / 时钟 / sink 全注入；jest 假定时器，不 sleep 真等；⑤ 用内存世界态）。
 * 输出：断言失败即红。
 * 禁止事项：
 *   1. 用真实墙钟等周期 —— 一律 jest.useFakeTimers + advanceTimersByTime；
 *   2. 读真 process.memoryUsage() 钉数值 —— RSS 因 jest 自身而异，数值一律注入固定值。
 */

import { createStore } from '../../../core/store';

import { bootStratixService } from '../boot';
import {
  createMemoryTelemetry,
  MEMORY_TELEMETRY_ALERT_RSS_RISING,
  MEMORY_TELEMETRY_INTERVAL_DEFAULT_MS,
  MEMORY_TELEMETRY_LINE_KIND,
  MEMORY_TELEMETRY_MAX_INTERVAL_MS,
  MEMORY_TELEMETRY_RSS_WARN_DEFAULT_BYTES,
  MEMORY_TELEMETRY_TREND_RISE_RATIO,
  MEMORY_TELEMETRY_TREND_RISING_TICKS,
  type MemoryTelemetrySink,
} from '../memory-telemetry';

/** 收集型输出口：info / warn 分桶，断言「哪一行走了哪个级别」。 */
interface CapturedLines {
  readonly info: string[];
  readonly warn: string[];
}

function capturingSink(): { readonly sink: MemoryTelemetrySink; readonly lines: CapturedLines } {
  const lines: CapturedLines = { info: [], warn: [] };
  return {
    lines,
    sink: {
      info: (line: string): void => {
        lines.info.push(line);
      },
      warn: (line: string): void => {
        lines.warn.push(line);
      },
    },
  };
}

/** 固定的一份内存读数（票面五项齐全；数值随意但可断言）。 */
function usageOf(rss: number): NodeJS.MemoryUsage {
  return { rss, heapTotal: 2_000, heapUsed: 500, external: 100, arrayBuffers: 40 };
}

const FIXED_AT = '2026-12-27T10:59:36.000Z';

describe('网关周期内存遥测（memory-telemetry）', () => {
  let captured: { readonly sink: MemoryTelemetrySink; readonly lines: CapturedLines };

  beforeEach(() => {
    jest.useFakeTimers();
    captured = capturingSink();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('① 周期触发产出一行含 rss 与子系统计数的遥测', () => {
    it('起即一行基线；每满一周期再一行；单行 JSON 可解析且带五项内存读数与计数', () => {
      const telemetry = createMemoryTelemetry({
        intervalMs: 300_000,
        counters: [{ name: 'driverRegistryEntries', read: () => 3 }],
        readMemoryUsage: () => usageOf(1_000),
        now: () => Date.parse(FIXED_AT),
        sink: captured.sink,
      });

      telemetry.start();
      expect(captured.lines.info).toHaveLength(1);
      expect(captured.lines.warn).toEqual([]);

      const baseline = JSON.parse(captured.lines.info[0]);
      expect(baseline).toMatchObject({
        kind: MEMORY_TELEMETRY_LINE_KIND,
        level: 'info',
        at: FIXED_AT,
        intervalMs: 300_000,
        rssWarnBytes: MEMORY_TELEMETRY_RSS_WARN_DEFAULT_BYTES,
        rss: 1_000,
        heapUsed: 500,
        heapTotal: 2_000,
        external: 100,
        arrayBuffers: 40,
        counters: { driverRegistryEntries: 3 },
      });
      // 单行：行里不许有换行（grep / jq 可用的前提）。
      expect(captured.lines.info[0]).not.toMatch(/[\r\n]/);

      // 周期未满不采；满一周期采一行。
      jest.advanceTimersByTime(299_999);
      expect(captured.lines.info).toHaveLength(1);
      jest.advanceTimersByTime(1);
      expect(captured.lines.info).toHaveLength(2);
      expect(JSON.parse(captured.lines.info[1])).toMatchObject({ rss: 1_000, counters: { driverRegistryEntries: 3 } });

      jest.advanceTimersByTime(300_000);
      expect(captured.lines.info).toHaveLength(3);
      expect(captured.lines.warn).toEqual([]);
      telemetry.stop();
    });

    it('采样对象就是写出那一行（JSON 往返逐键相等）—— 断言的就是线上的', () => {
      const telemetry = createMemoryTelemetry({
        counters: [
          { name: 'worldTasks', read: () => 12 },
          { name: 'worldSessions', read: () => 7 },
        ],
        readMemoryUsage: () => usageOf(2_048),
        now: () => Date.parse(FIXED_AT),
        sink: captured.sink,
      });
      const sample = telemetry.sample();
      expect(captured.lines.info).toHaveLength(1);
      expect(JSON.parse(captured.lines.info[0])).toEqual(JSON.parse(JSON.stringify(sample)));
      expect(sample.counters).toEqual({ worldTasks: 12, worldSessions: 7 });
    });

    it('缺省：周期 300_000ms、阈值 4 GiB；未登记计数 ⇒ counters 为空对象', () => {
      const telemetry = createMemoryTelemetry({ readMemoryUsage: () => usageOf(1), sink: captured.sink });
      expect(telemetry.intervalMs).toBe(300_000);
      expect(telemetry.intervalMs).toBe(MEMORY_TELEMETRY_INTERVAL_DEFAULT_MS);
      expect(telemetry.rssWarnBytes).toBe(4_294_967_296);
      expect(telemetry.sample().counters).toEqual({});
    });
  });

  describe('② RSS 超阈值时同一行升格 warn', () => {
    it('缺省阈值：4_294_967_296 不升格（严格大于才升），4_294_967_297 升格 —— 走 sink.warn、不再走 sink.info', () => {
      let rss = 4_294_967_296; // 恰等于阈值：不升格
      const telemetry = createMemoryTelemetry({
        intervalMs: 1_000,
        counters: [{ name: 'driverRegistryEntries', read: () => 3 }],
        readMemoryUsage: () => usageOf(rss),
        sink: captured.sink,
      });
      telemetry.start();
      expect(captured.lines.info).toHaveLength(1);
      expect(JSON.parse(captured.lines.info[0]).level).toBe('info');

      rss = 4_294_967_297; // 超过一个字节：升格
      jest.advanceTimersByTime(1_000);
      expect(captured.lines.info).toHaveLength(1);
      expect(captured.lines.warn).toHaveLength(1);
      expect(JSON.parse(captured.lines.warn[0])).toMatchObject({
        kind: MEMORY_TELEMETRY_LINE_KIND,
        level: 'warn',
        rss: 4_294_967_297,
        rssWarnBytes: 4_294_967_296,
        counters: { driverRegistryEntries: 3 }, // 同一行：计数照带，升格只换级别
      });
      expect(captured.lines.warn[0]).not.toMatch(/[\r\n]/);

      // 回落到阈值内 ⇒ 下一拍回到 info。
      rss = 1_000;
      jest.advanceTimersByTime(1_000);
      expect(captured.lines.warn).toHaveLength(1);
      expect(captured.lines.info).toHaveLength(2);
      expect(JSON.parse(captured.lines.info[1]).level).toBe('info');
      telemetry.stop();
    });

    it('阈值参数化：rssWarnBytes=1_000 时 rss=1_001 升格', () => {
      const telemetry = createMemoryTelemetry({
        intervalMs: 1_000,
        rssWarnBytes: 1_000,
        readMemoryUsage: () => usageOf(1_001),
        sink: captured.sink,
      });
      telemetry.start();
      expect(captured.lines.warn).toHaveLength(1);
      expect(JSON.parse(captured.lines.warn[0])).toMatchObject({ level: 'warn', rssWarnBytes: 1_000, rss: 1_001 });
      expect(captured.lines.info).toEqual([]);
      telemetry.stop();
    });

    it('坏阈值（NaN / 负数 / Infinity）回缺省 4 GiB —— 不让一个坏参数静默关掉升格', () => {
      for (const bad of [Number.NaN, -1, Number.POSITIVE_INFINITY]) {
        const lines = capturingSink();
        const telemetry = createMemoryTelemetry({
          rssWarnBytes: bad,
          readMemoryUsage: () => usageOf(4_294_967_297),
          sink: lines.sink,
        });
        expect(telemetry.rssWarnBytes).toBe(MEMORY_TELEMETRY_RSS_WARN_DEFAULT_BYTES);
        telemetry.start();
        expect(lines.lines.warn).toHaveLength(1);
        telemetry.stop();
      }
    });
  });

  describe('③ 起停纪律（随服务起、随服务退、不留悬垂定时器）', () => {
    it('start 幂等（一行基线 + 一个定时器）；stop 幂等且定时器一个不剩；停后时间再走也不采', () => {
      const before = jest.getTimerCount();
      const telemetry = createMemoryTelemetry({ intervalMs: 1_000, readMemoryUsage: () => usageOf(1), sink: captured.sink });

      telemetry.start();
      telemetry.start(); // 第二次：什么都不做
      expect(captured.lines.info).toHaveLength(1);
      expect(jest.getTimerCount()).toBe(before + 1);

      telemetry.stop();
      telemetry.stop(); // 第二次：什么都不做
      expect(jest.getTimerCount()).toBe(before);

      jest.advanceTimersByTime(60_000);
      expect(captured.lines.info).toHaveLength(1); // 停了就是停了
    });

    it('停后再起 ⇒ 换一行新基线 + 定时器回来', () => {
      const before = jest.getTimerCount();
      const telemetry = createMemoryTelemetry({ intervalMs: 1_000, readMemoryUsage: () => usageOf(1), sink: captured.sink });
      telemetry.start();
      telemetry.stop();
      jest.advanceTimersByTime(5_000);

      telemetry.start();
      expect(captured.lines.info).toHaveLength(2);
      expect(jest.getTimerCount()).toBe(before + 1);
      jest.advanceTimersByTime(1_000);
      expect(captured.lines.info).toHaveLength(3);
      telemetry.stop();
      expect(jest.getTimerCount()).toBe(before);
    });

    it('intervalMs: 0 ⇒ 只采开机基线，不起定时器（与保留工作区回收 intervalMs:0 同语义）', () => {
      const before = jest.getTimerCount();
      const telemetry = createMemoryTelemetry({ intervalMs: 0, readMemoryUsage: () => usageOf(1), sink: captured.sink });
      telemetry.start();
      expect(captured.lines.info).toHaveLength(1);
      expect(jest.getTimerCount()).toBe(before);
      jest.advanceTimersByTime(24 * 60 * 60 * 1_000);
      expect(captured.lines.info).toHaveLength(1);
      telemetry.stop();
      expect(jest.getTimerCount()).toBe(before);
    });
  });

  describe('④ 韧性（遥测不许成为新的崩溃源）', () => {
    it('某个计数读口抛错 ⇒ 该键 null、其余计数与内存读数照记，不抛', () => {
      const telemetry = createMemoryTelemetry({
        counters: [
          { name: 'worldTasks', read: () => 12 },
          {
            name: 'worldSessions',
            read: () => {
              throw new Error('读口坏了');
            },
          },
          { name: 'missionCheckpoints', read: () => 40 },
        ],
        readMemoryUsage: () => usageOf(1_000),
        sink: captured.sink,
      });
      telemetry.start();
      expect(captured.lines.warn).toEqual([]);
      expect(JSON.parse(captured.lines.info[0]).counters).toEqual({
        worldTasks: 12,
        worldSessions: null, // 「不知道」就写不知道 —— 不猜成 0
        missionCheckpoints: 40,
      });
      telemetry.stop();
    });

    it('内存读口抛错 ⇒ 降成一行 warn（带 error）不抛；读口恢复后下一拍照采', () => {
      let broken = true;
      const telemetry = createMemoryTelemetry({
        intervalMs: 1_000,
        counters: [{ name: 'worldTasks', read: () => 1 }],
        readMemoryUsage: () => {
          if (broken) throw new Error('memoryUsage 炸了');
          return usageOf(1_000);
        },
        now: () => Date.parse(FIXED_AT),
        sink: captured.sink,
      });
      expect(() => telemetry.start()).not.toThrow();
      expect(captured.lines.info).toEqual([]);
      expect(captured.lines.warn).toHaveLength(1);
      expect(JSON.parse(captured.lines.warn[0])).toEqual({
        kind: MEMORY_TELEMETRY_LINE_KIND,
        level: 'warn',
        at: FIXED_AT,
        error: 'memoryUsage 炸了',
      });

      broken = false;
      jest.advanceTimersByTime(1_000);
      expect(captured.lines.info).toHaveLength(1);
      expect(JSON.parse(captured.lines.info[0])).toMatchObject({ rss: 1_000, counters: { worldTasks: 1 } });
      telemetry.stop();
    });

    it('坏周期（Infinity / NaN / 超上限）⇒ 不许变成 1ms 日志热循环（Node 对超限延迟回落成 1ms）', () => {
      // why 这条钉死：setInterval(fn, Infinity) 在 Node 里被回落成 **1ms**（TimeoutOverflowWarning）
      //   ⇒ 每毫秒一行 JSON ⇒ 日志热循环 + CPU 打满 —— 观测件自己成了噪声源。
      for (const bad of [Number.POSITIVE_INFINITY, Number.NaN]) {
        const lines = capturingSink();
        const telemetry = createMemoryTelemetry({
          intervalMs: bad,
          readMemoryUsage: () => usageOf(1),
          sink: lines.sink,
        });
        // 坏周期 ⇒ 回缺省 300_000（与坏阈值回缺省同一口径：坏参数不许静默关掉遥测）。
        expect(telemetry.intervalMs).toBe(MEMORY_TELEMETRY_INTERVAL_DEFAULT_MS);
        telemetry.start();
        expect(lines.lines.info).toHaveLength(1); // 只有开机基线
        // 走 1ms ⇒ 该拍早该出很多行；走缺省 300s ⇒ 一行都不多。
        jest.advanceTimersByTime(1_000);
        expect(lines.lines.info).toHaveLength(1);
        telemetry.stop();
      }

      // 有限但超 Node 定时器上限 ⇒ 夹到上限（同样不许回落成 1ms）。
      const lines = capturingSink();
      const telemetry = createMemoryTelemetry({
        intervalMs: MEMORY_TELEMETRY_MAX_INTERVAL_MS + 1_000,
        readMemoryUsage: () => usageOf(1),
        sink: lines.sink,
      });
      expect(telemetry.intervalMs).toBe(MEMORY_TELEMETRY_MAX_INTERVAL_MS);
      telemetry.start();
      jest.advanceTimersByTime(1_000);
      expect(lines.lines.info).toHaveLength(1);
      telemetry.stop();
    });

    it('坏时钟（now 抛错 / 返回非法日期）⇒ 不抛、不杀进程；时间戳记 null 而非让整拍崩掉', () => {
      // why 这条钉死：时间戳也是 now() 算的 —— 时钟坏了若让 toISOString 裸奔，
      //   降级行自己也会抛 ⇒ 定时器回调里出现未捕获异常 ⇒ **直接杀掉网关进程**。
      const throwingClock = createMemoryTelemetry({
        intervalMs: 1_000,
        readMemoryUsage: () => usageOf(1_000),
        now: () => {
          throw new Error('钟坏了');
        },
        sink: captured.sink,
      });
      expect(() => throwingClock.start()).not.toThrow();
      expect(captured.lines.info).toHaveLength(1);
      // 采样照出，只是时间戳缺（形状不漂）。
      expect(JSON.parse(captured.lines.info[0])).toMatchObject({ rss: 1_000, at: null });
      expect(() => jest.advanceTimersByTime(1_000)).not.toThrow();
      throwingClock.stop();

      // 非法日期（NaN）⇒ toISOString 会抛 RangeError（Invalid time value）—— 同样不许外泄。
      const invalidClock = createMemoryTelemetry({
        intervalMs: 1_000,
        readMemoryUsage: () => usageOf(1_000),
        now: () => Number.NaN,
        sink: captured.sink,
      });
      expect(() => invalidClock.start()).not.toThrow();
      expect(JSON.parse(captured.lines.info[1])).toMatchObject({ rss: 1_000, at: null });
      invalidClock.stop();
    });

    it('输出口自己抛了 ⇒ 吞掉不抛（无处可报，也不许把网关拖下水）', () => {
      const exploding: MemoryTelemetrySink = {
        info: () => {
          throw new Error('info 口坏了');
        },
        warn: () => {
          throw new Error('warn 口坏了');
        },
      };
      const telemetry = createMemoryTelemetry({ readMemoryUsage: () => usageOf(1), sink: exploding });
      expect(() => telemetry.start()).not.toThrow();
      const brokenRead = createMemoryTelemetry({
        readMemoryUsage: () => {
          throw new Error('boom');
        },
        sink: exploding,
      });
      expect(() => brokenRead.start()).not.toThrow();
    });
  });

  describe('⑤ 组合根接线（bootStratixService）', () => {
    it('缺省开：不传 memoryTelemetry ⇒ 基线行经缺省 sink（console.info）写出', () => {
      const infoSpy = jest.spyOn(console, 'info').mockImplementation(() => undefined);
      try {
        const booted = bootStratixService({ store: createStore(), detectAgents: false });
        const telemetryLines = infoSpy.mock.calls
          .map((call) => String(call[0]))
          .filter((line) => line.includes(`"kind":"${MEMORY_TELEMETRY_LINE_KIND}"`));
        expect(telemetryLines).toHaveLength(1);
        expect(JSON.parse(telemetryLines[0])).toMatchObject({ level: 'info', intervalMs: 300_000, rssWarnBytes: 4_294_967_296 });
        expect(typeof JSON.parse(telemetryLines[0]).rss).toBe('number');
        booted.stop();
      } finally {
        infoSpy.mockRestore();
      }
    });

    it('周期与输出口从参数块传入：基线 + 每周期一行，含五个子系统计数键且全是数字', () => {
      const booted = bootStratixService({
        store: createStore(),
        detectAgents: false,
        memoryTelemetry: { intervalMs: 1_000, sink: captured.sink },
      });
      try {
        expect(captured.lines.info).toHaveLength(1);
        const baseline = JSON.parse(captured.lines.info[0]);
        expect(baseline).toMatchObject({ kind: MEMORY_TELEMETRY_LINE_KIND, level: 'info', intervalMs: 1_000 });
        expect(Object.keys(baseline.counters).sort()).toEqual([
          'driverRegistryEntries',
          'missionCheckpoints',
          'worldMissions',
          'worldSessions',
          'worldTasks',
        ]);
        for (const value of Object.values(baseline.counters)) {
          expect(typeof value).toBe('number');
        }

        jest.advanceTimersByTime(1_000);
        expect(captured.lines.info).toHaveLength(2);
        expect(JSON.parse(captured.lines.info[1]).counters).toEqual(baseline.counters); // 空世界态：计数不变
      } finally {
        booted.stop();
      }
      // stop 之后：时间再走也不再采样（定时器随服务退）。
      jest.advanceTimersByTime(60_000);
      expect(captured.lines.info).toHaveLength(2);
      expect(captured.lines.warn).toEqual([]);
    });

    it('enabled: false ⇒ 完全不起（无基线、周期到了也不采）', () => {
      const booted = bootStratixService({
        store: createStore(),
        detectAgents: false,
        memoryTelemetry: { enabled: false, intervalMs: 1_000, sink: captured.sink },
      });
      try {
        expect(captured.lines.info).toEqual([]);
        jest.advanceTimersByTime(60_000);
        expect(captured.lines.info).toEqual([]);
        expect(captured.lines.warn).toEqual([]);
      } finally {
        booted.stop();
      }
    });
  });

  describe('⑥ 趋势告警：RSS 连涨 ⇒ 追加一行 warn（纯增量，常规行逐字不变）', () => {
    const M = 1_000_000; // 只图好读：800 * M = 800_000_000 字节。

    /** warn 桶里只取趋势告警行（4GiB 升格行 / 降级行也在同一个桶，靠 alert 键区分）。 */
    const trendWarns = (): Record<string, unknown>[] =>
      captured.lines.warn
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter((parsed) => parsed.alert === MEMORY_TELEMETRY_ALERT_RSS_RISING);

    /** RSS 可逐拍改写的遥测（定时器 1s 一拍；不 start 直接 beat() 也走同一段趋势判定）。 */
    function feeder() {
      let rss = 0;
      const telemetry = createMemoryTelemetry({
        intervalMs: 1_000,
        readMemoryUsage: () => usageOf(rss),
        now: () => Date.parse(FIXED_AT),
        sink: captured.sink,
      });
      return {
        telemetry,
        set(nextRss: number): void {
          rss = nextRss;
        },
        /** 手动采一拍（不经定时器）。 */
        beat(nextRss: number): void {
          rss = nextRss;
          telemetry.sample();
        },
      };
    }

    it('阈值常量就是票面口径：连涨 3 拍、涨幅严格大于 25%', () => {
      expect(MEMORY_TELEMETRY_TREND_RISING_TICKS).toBe(3);
      expect(MEMORY_TELEMETRY_TREND_RISE_RATIO).toBe(0.25);
    });

    it('定时器路径：基线后连涨 3 拍且较 3 拍前基线涨幅 >25% ⇒ 第 3 拍追加一行趋势 warn（基线值 / 当前值 / 连涨拍数），同拍常规行照旧', () => {
      const feed = feeder();
      feed.set(800 * M); // 开机基线
      feed.telemetry.start();
      expect(captured.lines.info).toHaveLength(1);

      jest.advanceTimersByTime(1_000); // 800M 没变：不是上涨
      expect(captured.lines.info).toHaveLength(2);
      feed.set(950 * M);
      jest.advanceTimersByTime(1_000); // 连涨第 1 拍
      feed.set(1_100 * M);
      jest.advanceTimersByTime(1_000); // 连涨第 2 拍：不够 3 拍
      expect(captured.lines.info).toHaveLength(4);
      expect(captured.lines.warn).toEqual([]);

      feed.set(1_300 * M);
      jest.advanceTimersByTime(1_000); // 连涨第 3 拍：(1300 − 800) / 800 = 62.5%
      expect(captured.lines.info).toHaveLength(5);
      expect(captured.lines.warn).toHaveLength(1); // 追加：常规行一行不少，趋势行另起一行
      expect(JSON.parse(captured.lines.warn[0])).toEqual({
        kind: MEMORY_TELEMETRY_LINE_KIND,
        level: 'warn',
        at: FIXED_AT, // 与同拍常规行同一个时间戳
        alert: MEMORY_TELEMETRY_ALERT_RSS_RISING,
        rssBaselineBytes: 800 * M,
        rss: 1_300 * M,
        risingTicks: 3,
        riseRatio: 0.625,
      });
      expect(captured.lines.warn[0]).not.toMatch(/[\r\n]/); // 单行
      // 同拍常规行逐字不变：级别 / 数值照旧，键集与基线行相同（没有混进任何趋势键）。
      const regular = JSON.parse(captured.lines.info[4]);
      expect(regular).toMatchObject({ level: 'info', rss: 1_300 * M, rssWarnBytes: MEMORY_TELEMETRY_RSS_WARN_DEFAULT_BYTES });
      expect(Object.keys(regular)).toEqual(Object.keys(JSON.parse(captured.lines.info[0])));
      feed.telemetry.stop();
    });

    it('阈值口径：涨幅恰 25% 不报（严格大于）；连涨但涨幅不足不报；涨幅追上那一拍才报（基线随窗口滑动、连涨拍数照实）', () => {
      const exact = feeder();
      exact.beat(800 * M);
      exact.beat(900 * M);
      exact.beat(950 * M);
      exact.beat(1_000 * M); // (1000 − 800) / 800 = 恰 25%
      expect(trendWarns()).toEqual([]);
      exact.beat(1_126 * M); // 连涨第 4 拍；基线滑到 900M：(1126 − 900) / 900 ≈ 25.1%
      expect(trendWarns()).toHaveLength(1);
      expect(trendWarns()[0]).toMatchObject({ rssBaselineBytes: 900 * M, rss: 1_126 * M, risingTicks: 4 });
      expect(trendWarns()[0].riseRatio).toBeCloseTo(226 / 900, 12);

      const slow = feeder();
      slow.beat(800 * M);
      slow.beat(850 * M);
      slow.beat(900 * M);
      slow.beat(950 * M); // 连涨 3 拍但只涨 18.75%
      slow.beat(1_000 * M); // 连涨 4 拍，较 850M 也只涨 17.6%
      expect(trendWarns()).toHaveLength(1); // 仍只有上面那一条
    });

    it('连涨须逐拍严格上涨：中间一拍回落或持平 ⇒ 连涨中断，从该拍之后重新数', () => {
      const dip = feeder();
      dip.beat(800 * M);
      dip.beat(1_000 * M);
      dip.beat(900 * M); // 回落：归零
      dip.beat(1_100 * M);
      dip.beat(1_300 * M); // 连涨 2 拍：不报（哪怕较 900M 已涨 44%）
      expect(trendWarns()).toEqual([]);
      dip.beat(1_600 * M); // 连涨 3 拍；基线 = 回落后那拍 900M
      expect(trendWarns()).toHaveLength(1);
      expect(trendWarns()[0]).toMatchObject({ rssBaselineBytes: 900 * M, rss: 1_600 * M, risingTicks: 3 });

      const flat = feeder();
      flat.beat(800 * M);
      flat.beat(1_000 * M);
      flat.beat(1_000 * M); // 持平：不算上涨
      flat.beat(1_300 * M);
      flat.beat(1_600 * M);
      expect(trendWarns()).toHaveLength(1); // 持平之后只连涨 2 拍
    });

    it('同一段上涨只报一次：报过之后继续连涨多少拍都不再追加；常规行每拍照出', () => {
      const feed = feeder();
      feed.beat(800 * M);
      feed.beat(950 * M);
      feed.beat(1_100 * M);
      feed.beat(1_300 * M);
      expect(trendWarns()).toHaveLength(1);
      for (const next of [1_500, 1_700, 1_900, 2_200, 2_600]) feed.beat(next * M);
      expect(trendWarns()).toHaveLength(1);
      expect(captured.lines.info).toHaveLength(9); // 9 拍 = 9 行常规行，一行不少
    });

    it('与 RSS>4GiB 升格彼此独立：趋势可在阈值之下先报；超阈值的升格行不冒充趋势行、同一段也不追加', () => {
      const feed = feeder();
      feed.beat(2_600 * M);
      feed.beat(3_000 * M);
      feed.beat(3_500 * M);
      feed.beat(4_000 * M); // 仍在 4 GiB 内：常规行 info；但连涨 3 拍、较 2600M 涨 54% ⇒ 趋势报
      expect(captured.lines.info).toHaveLength(4);
      expect(captured.lines.warn).toHaveLength(1);
      expect(trendWarns()[0]).toMatchObject({ rss: 4_000 * M, rssBaselineBytes: 2_600 * M, risingTicks: 3 });

      feed.beat(4_300 * M); // 超过 4 GiB：常规行升格 warn（既有口径不变）—— 同一段已报过，不追加趋势行
      expect(captured.lines.info).toHaveLength(4);
      expect(captured.lines.warn).toHaveLength(2);
      expect(JSON.parse(captured.lines.warn[1])).toMatchObject({ level: 'warn', rss: 4_300 * M });
      expect(JSON.parse(captured.lines.warn[1])).not.toHaveProperty('alert');
      expect(trendWarns()).toHaveLength(1);
    });

    it('未回落到触发时高点以下 ⇒ 不复位：先冲高再回调（仍 >= 触发拍 RSS）之后连涨达标，也不报第二次', () => {
      const feed = feeder();
      feed.beat(800 * M);
      feed.beat(1_000 * M);
      feed.beat(1_250 * M);
      feed.beat(1_600 * M); // 触发：触发时最近高点 = 1600M
      expect(trendWarns()).toHaveLength(1);
      feed.beat(2_000 * M);
      feed.beat(1_700 * M); // 回调，但 1700M >= 1600M：不算回落
      for (const next of [1_900, 2_100, 2_300]) feed.beat(next * M); // 连涨 3 拍、较 1700M 涨 35%：本该达标
      expect(trendWarns()).toHaveLength(1); // 同一段上涨：不报
    });

    it('回落到触发时高点以下 ⇒ 复位；复位后再连涨达标 ⇒ 再报一次（基线 = 回落拍）', () => {
      const feed = feeder();
      feed.beat(800 * M);
      feed.beat(1_000 * M);
      feed.beat(1_250 * M);
      feed.beat(1_600 * M);
      feed.beat(1_500 * M); // 1500M < 1600M ⇒ 复位（本拍是回落拍，不触发）
      expect(trendWarns()).toHaveLength(1);
      feed.beat(1_700 * M);
      feed.beat(1_900 * M);
      expect(trendWarns()).toHaveLength(1); // 连涨 2 拍
      feed.beat(2_200 * M); // 连涨 3 拍、较 1500M 涨 46.7%
      expect(trendWarns()).toHaveLength(2);
      expect(trendWarns()[1]).toMatchObject({ rssBaselineBytes: 1_500 * M, rss: 2_200 * M, risingTicks: 3 });
      expect(trendWarns()[1].riseRatio).toBeCloseTo(700 / 1_500, 12);
      feed.beat(2_400 * M);
      feed.beat(2_600 * M);
      expect(trendWarns()).toHaveLength(2); // 新的一段同样只报一次
    });

    it('坏读数不报：NaN 那拍打断连涨（下一拍无可比）；基线拍 RSS 为 0 ⇒ 涨幅不可算 ⇒ 不报，窗口滑过后照常判', () => {
      const feed = feeder();
      feed.beat(800 * M);
      feed.beat(1_000 * M);
      feed.beat(Number.NaN);
      feed.beat(1_300 * M);
      feed.beat(1_600 * M);
      feed.beat(1_900 * M); // NaN 之后只连涨 2 拍
      expect(trendWarns()).toEqual([]);
      expect(() => feed.beat(2_200 * M)).not.toThrow(); // 连涨 3 拍、基线 1300M
      expect(trendWarns()).toHaveLength(1);
      expect(trendWarns()[0]).toMatchObject({ rssBaselineBytes: 1_300 * M, rss: 2_200 * M, risingTicks: 3 });

      const zero = feeder();
      zero.beat(0);
      zero.beat(100 * M);
      zero.beat(200 * M);
      zero.beat(300 * M); // 基线 0：涨幅不可算
      expect(trendWarns()).toHaveLength(1);
      zero.beat(400 * M); // 基线滑到 100M：涨 300% ⇒ 报
      expect(trendWarns()).toHaveLength(2);
      expect(trendWarns()[1]).toMatchObject({ rssBaselineBytes: 100 * M, rss: 400 * M, risingTicks: 4 });
    });

    it('内存读口抛错的那一拍 ⇒ 等同坏读数：连涨归零、降级行照出；读失败不解闩（已报的段不会重复报）', () => {
      let rss = 800 * M;
      let broken = false;
      const telemetry = createMemoryTelemetry({
        intervalMs: 1_000,
        readMemoryUsage: () => {
          if (broken) throw new Error('memoryUsage 炸了');
          return usageOf(rss);
        },
        now: () => Date.parse(FIXED_AT),
        sink: captured.sink,
      });
      telemetry.start(); // 基线 800M
      rss = 1_000 * M;
      jest.advanceTimersByTime(1_000); // 连涨第 1 拍
      broken = true;
      rss = 1_300 * M;
      jest.advanceTimersByTime(1_000); // 这一拍读失败：降级行一行，连涨归零（1300M 根本没被读到）
      expect(captured.lines.warn).toHaveLength(1);
      expect(JSON.parse(captured.lines.warn[0])).toMatchObject({ level: 'warn', error: 'memoryUsage 炸了' });
      broken = false;
      rss = 1_600 * M;
      jest.advanceTimersByTime(1_000); // 读失败后第一拍：没有可比的上一拍
      rss = 1_900 * M;
      jest.advanceTimersByTime(1_000); // 连涨第 1 拍
      rss = 2_200 * M;
      jest.advanceTimersByTime(1_000); // 连涨第 2 拍：不报
      expect(trendWarns()).toEqual([]);
      rss = 2_600 * M;
      jest.advanceTimersByTime(1_000); // 连涨第 3 拍；基线 = 1600M（读失败那拍照占一位，到此刚好滑出窗口）
      expect(trendWarns()).toHaveLength(1);
      expect(trendWarns()[0]).toMatchObject({ rssBaselineBytes: 1_600 * M, rss: 2_600 * M, risingTicks: 3 });

      // 已上闩的段里读失败一次 ⇒ 不解闩：之后再连涨达标也不重复报。
      broken = true;
      jest.advanceTimersByTime(1_000);
      broken = false;
      rss = 2_700 * M;
      jest.advanceTimersByTime(1_000);
      rss = 2_900 * M;
      jest.advanceTimersByTime(1_000);
      rss = 3_200 * M;
      jest.advanceTimersByTime(1_000);
      rss = 3_700 * M;
      jest.advanceTimersByTime(1_000); // 连涨 3 拍、较 2700M 涨 37%：同一段，不报（全程在 4 GiB 内）
      expect(trendWarns()).toHaveLength(1);
      expect(captured.lines.warn).toHaveLength(3); // 2 条降级行（上闩前后各读失败一次）+ 1 条趋势行
      expect(JSON.parse(captured.lines.warn[2])).toMatchObject({ level: 'warn', error: 'memoryUsage 炸了' });
      telemetry.stop();
    });

    it('停后再起 ⇒ 趋势状态清零：停前已连涨 2 拍，重启后要重新连涨 3 拍才报', () => {
      const feed = feeder();
      feed.set(800 * M);
      feed.telemetry.start();
      feed.set(1_000 * M);
      jest.advanceTimersByTime(1_000);
      feed.set(1_250 * M);
      jest.advanceTimersByTime(1_000); // 停前连涨 2 拍
      feed.telemetry.stop();

      feed.telemetry.start(); // 新基线 = 1250M
      expect(captured.lines.info).toHaveLength(4);
      feed.set(1_600 * M);
      jest.advanceTimersByTime(1_000);
      feed.set(1_900 * M);
      jest.advanceTimersByTime(1_000); // 重启后连涨 2 拍：不报（停前的 2 拍不算）
      expect(trendWarns()).toEqual([]);
      feed.set(2_200 * M);
      jest.advanceTimersByTime(1_000); // 连涨 3 拍、较新基线 1250M 涨 76%
      expect(trendWarns()).toHaveLength(1);
      expect(trendWarns()[0]).toMatchObject({ rssBaselineBytes: 1_250 * M, rss: 2_200 * M, risingTicks: 3 });
      feed.telemetry.stop();
    });
  });
});
