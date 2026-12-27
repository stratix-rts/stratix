/**
 * 文件职责：网关周期内存遥测（src/stratix-gateway/service/memory-telemetry.ts）的单测
 *   （task_1798397072645_9 · SPEC m16）。验五件事（票面验收 ① ② + 起停纪律 + 韧性 + 组合根接线）：
 *     ① 周期触发产出一行含 rss 与子系统计数的遥测（单行 JSON 可解析；info 级走 sink.info）；
 *     ② RSS 超阈值时**同一行**升格 warn（走 sink.warn；数值同一组、边界 = 严格大于）；
 *     ③ 起停纪律：起即一行基线、start/stop 幂等、stop 后定时器一个不剩、停后再起换新基线、
 *        `intervalMs: 0` 只采基线；
 *     ④ 韧性：计数读口抛错 ⇒ 该键 null、其余照记；内存读口抛错 ⇒ 降成一行 warn、不抛、下一拍照采；
 *     ⑤ 组合根接线（bootStratixService）：缺省开（基线行经 console.info 可见）、周期由参数块
 *        传入、五个子系统计数键齐全、`enabled: false` 不起、stop 后不再采样。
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
  MEMORY_TELEMETRY_INTERVAL_DEFAULT_MS,
  MEMORY_TELEMETRY_LINE_KIND,
  MEMORY_TELEMETRY_MAX_INTERVAL_MS,
  MEMORY_TELEMETRY_RSS_WARN_DEFAULT_BYTES,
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
});
