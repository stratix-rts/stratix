/**
 * 文件职责：gateway 日志降噪门（src/stratix-gateway/service/log-noise.ts）的守卫单测
 *   （task_1797552281228_25 · journal 请求级日志降噪）。验四件事（票面验收 ①）：
 *     ① info 采样生效（缺省 1/20：每周期只放行第 1 条；自定义率同口径）；
 *     ② warn / error 永不采样丢弃（任意采样率下逐条放行）；
 *     ③ 开关关闭时行为与现状一致（info 逐条、周期行照打、无缓冲无摘要）；
 *     ④ 周期摘要合并计数正确（窗口内计数 + 最后状态；到窗封窗；模式分账；
 *        同源错误行不命中合并 —— 关键错误照常逐条）。
 * 输入：无外部依赖（时钟注入，不碰真 timer；不 spawn、不落盘）。
 * 输出：断言失败即红。
 * 禁止事项：
 *   1. 用真实 Date.now 造时序 —— 窗口翻转必须用注入时钟，测试不许随时间漂移；
 *   2. 拿错误行（守门异常 / 对账失败）当合并样本 —— 它们必须逐条放行，样本用错
 *      等于把验收 ② 测反。
 */

import {
  createLogNoiseGate,
  readLogNoiseConfig,
  DEFAULT_LOG_NOISE_PATTERNS,
  LOG_NOISE_DEFAULTS,
} from '../log-noise';

// 真实 journal 行形态（逐字取自现有日志出口）：
//   storage.ts「会话事件容量护栏：归档最老事件 …」/ world-restore.ts「启动对账缺口：…」。
const REAL_GUARD_LINE =
  '[ServiceStorage] 会话事件容量护栏：归档最老事件 12 条（/data/.stratix/history/session-events.jsonl）';
const REAL_GAP_LINE = '[service] 启动对账缺口：task_x 的工作区没有对应任务行';
const GUARD_ERROR_LINE = '[ServiceStorage] 会话事件容量守门异常（事件已落库）：boom';
const RECONCILE_ERROR_LINE = '[service] 启动对账失败（不影响服务启动）：boom';
const GUARD_NO_ARCHIVE_LINE = '[ServiceStorage] 会话事件容量护门未归档（未超限）';

const ON_CONFIG = { enabled: true, infoSampleRate: 20, summaryWindowMs: 60_000 } as const;
const OFF_CONFIG = { enabled: false, infoSampleRate: 20, summaryWindowMs: 60_000 } as const;

describe('日志降噪门（log-noise）', () => {
  describe('① info 采样生效', () => {
    it('缺省 1/20：40 条 info 行只放行第 1 与第 21 条', () => {
      const gate = createLogNoiseGate({ config: ON_CONFIG });
      let emitted = 0;
      for (let i = 0; i < 40; i += 1) {
        if (gate.shouldLog('info')) emitted += 1;
      }
      expect(emitted).toBe(2);
    });

    it('自定义采样率 5：10 条 info 行放行 2 条', () => {
      const gate = createLogNoiseGate({
        config: { enabled: true, infoSampleRate: 5, summaryWindowMs: 60_000 },
      });
      let emitted = 0;
      for (let i = 0; i < 10; i += 1) {
        if (gate.shouldLog('info')) emitted += 1;
      }
      expect(emitted).toBe(2);
    });

    it('采样率 1（或更小）= 逐条放行', () => {
      const gate = createLogNoiseGate({
        config: { enabled: true, infoSampleRate: 1, summaryWindowMs: 60_000 },
      });
      for (let i = 0; i < 10; i += 1) {
        expect(gate.shouldLog('info')).toBe(true);
      }
    });
  });

  describe('② warn / error 永不采样丢弃', () => {
    it('采样率 20 下连问 200 次 warn / error 全部放行', () => {
      const gate = createLogNoiseGate({ config: ON_CONFIG });
      for (let i = 0; i < 200; i += 1) {
        expect(gate.shouldLog('warn')).toBe(true);
        expect(gate.shouldLog('error')).toBe(true);
      }
    });

    it('warn / error 不消耗 info 采样计数（混排后 info 节奏不乱）', () => {
      const gate = createLogNoiseGate({ config: ON_CONFIG });
      for (let i = 0; i < 19; i += 1) {
        gate.shouldLog('warn');
        expect(gate.shouldLog('info')).toBe(i === 0); // 第 1 条放行，随后 18 条被采
      }
      expect(gate.shouldLog('info')).toBe(false); // 第 20 条：仍在本周期内
      expect(gate.shouldLog('info')).toBe(true); // 第 21 条 = 新周期第 1 条
    });
  });

  describe('③ 开关关闭时行为与现状一致', () => {
    it('info 逐条放行、周期行照打、无缓冲无摘要', () => {
      const gate = createLogNoiseGate({ config: OFF_CONFIG });
      for (let i = 0; i < 50; i += 1) {
        expect(gate.shouldLog('info')).toBe(true);
      }
      expect(gate.observePeriodic(REAL_GUARD_LINE)).toBe(true);
      expect(gate.observePeriodic(REAL_GAP_LINE)).toBe(true);
      expect(gate.pendingCount()).toBe(0);
      expect(gate.drainSummaries()).toEqual([]);
    });
  });

  describe('④ 周期摘要合并计数正确', () => {
    it('窗口内 5 条容量护栏行合并成一行摘要（计数 + 最后状态），二次取空', () => {
      let clock = 1_000;
      const gate = createLogNoiseGate({ config: ON_CONFIG, now: () => clock });
      for (let i = 0; i < 5; i += 1) {
        clock += 100;
        expect(gate.observePeriodic(`${REAL_GUARD_LINE}#${i}`)).toBe(false);
      }
      expect(gate.pendingCount()).toBe(5);

      const summaries = gate.drainSummaries();
      expect(summaries).toHaveLength(1);
      expect(summaries[0]).toContain('capacity-guard');
      expect(summaries[0]).toContain('5 条');
      expect(summaries[0]).toContain(`${REAL_GUARD_LINE}#4`); // 最后状态 = 窗口内最后一行
      expect(gate.drainSummaries()).toEqual([]);
    });

    it('到窗后先封旧窗再开新窗：两份摘要各自计数正确', () => {
      let clock = 0;
      const gate = createLogNoiseGate({ config: ON_CONFIG, now: () => clock });
      for (let i = 0; i < 3; i += 1) {
        expect(gate.observePeriodic(`${REAL_GAP_LINE}#${i}`)).toBe(false);
      }
      clock += 60_000; // 窗到期（>= summaryWindowMs）
      expect(gate.observePeriodic(`${REAL_GAP_LINE}#3`)).toBe(false); // 触发封旧窗
      expect(gate.observePeriodic(`${REAL_GAP_LINE}#4`)).toBe(false);

      const summaries = gate.drainSummaries();
      expect(summaries).toHaveLength(2);
      expect(summaries[0]).toContain('3 条');
      expect(summaries[0]).toContain('#2');
      expect(summaries[1]).toContain('2 条');
      expect(summaries[1]).toContain('#4');
    });

    it('容量护栏与对账缺口分模式分账', () => {
      const gate = createLogNoiseGate({ config: ON_CONFIG, now: () => 0 });
      expect(gate.observePeriodic(REAL_GUARD_LINE)).toBe(false);
      expect(gate.observePeriodic(REAL_GAP_LINE)).toBe(false);
      expect(gate.observePeriodic(REAL_GAP_LINE)).toBe(false);

      const summaries = gate.drainSummaries();
      expect(summaries).toHaveLength(2);
      const guardSummary = summaries.find((line) => line.includes('capacity-guard'));
      const gapSummary = summaries.find((line) => line.includes('reconcile-gap'));
      expect(guardSummary).toContain('1 条');
      expect(gapSummary).toContain('2 条');
    });

    it('同源错误行不命中合并（守门异常 / 对账失败 / 未归档逐条放行）', () => {
      const gate = createLogNoiseGate({ config: ON_CONFIG, now: () => 0 });
      expect(gate.observePeriodic(GUARD_ERROR_LINE)).toBe(true);
      expect(gate.observePeriodic(RECONCILE_ERROR_LINE)).toBe(true);
      expect(gate.observePeriodic(GUARD_NO_ARCHIVE_LINE)).toBe(true);
      expect(gate.pendingCount()).toBe(0);
      expect(gate.drainSummaries()).toEqual([]);
    });

    it('缓冲为空时 drain 不出摘要', () => {
      const gate = createLogNoiseGate({ config: ON_CONFIG, now: () => 0 });
      expect(gate.drainSummaries()).toEqual([]);
    });
  });

  describe('配置读取（环境变量）', () => {
    it('未设环境变量 = 缺省（降噪开、1/20、60 秒窗）', () => {
      expect(readLogNoiseConfig({})).toEqual(LOG_NOISE_DEFAULTS);
    });

    it('STRATIX_LOG_NOISE = 0 / false / off（不分大小写）= 关；其余 = 开', () => {
      expect(readLogNoiseConfig({ STRATIX_LOG_NOISE: '0' }).enabled).toBe(false);
      expect(readLogNoiseConfig({ STRATIX_LOG_NOISE: 'false' }).enabled).toBe(false);
      expect(readLogNoiseConfig({ STRATIX_LOG_NOISE: 'OFF' }).enabled).toBe(false);
      expect(readLogNoiseConfig({ STRATIX_LOG_NOISE: '1' }).enabled).toBe(true);
      expect(readLogNoiseConfig({ STRATIX_LOG_NOISE: 'yes' }).enabled).toBe(true);
    });

    it('采样率 / 窗口：合法值生效，非法值回缺省（不抛）', () => {
      expect(readLogNoiseConfig({ STRATIX_LOG_INFO_SAMPLE_RATE: '5' }).infoSampleRate).toBe(5);
      expect(readLogNoiseConfig({ STRATIX_LOG_INFO_SAMPLE_RATE: 'abc' }).infoSampleRate).toBe(
        LOG_NOISE_DEFAULTS.infoSampleRate
      );
      expect(readLogNoiseConfig({ STRATIX_LOG_SUMMARY_WINDOW_MS: '5000' }).summaryWindowMs).toBe(5000);
      expect(readLogNoiseConfig({ STRATIX_LOG_SUMMARY_WINDOW_MS: '-5' }).summaryWindowMs).toBe(
        LOG_NOISE_DEFAULTS.summaryWindowMs
      );
    });
  });

  describe('缺省模式命中真实 journal 行形态', () => {
    it('容量护栏归档行 / 对账缺口行命中；同源错误行不命中', () => {
      expect(DEFAULT_LOG_NOISE_PATTERNS.some((pattern) => pattern.test(REAL_GUARD_LINE))).toBe(true);
      expect(DEFAULT_LOG_NOISE_PATTERNS.some((pattern) => pattern.test(REAL_GAP_LINE))).toBe(true);
      expect(DEFAULT_LOG_NOISE_PATTERNS.some((pattern) => pattern.test(GUARD_ERROR_LINE))).toBe(false);
      expect(DEFAULT_LOG_NOISE_PATTERNS.some((pattern) => pattern.test(RECONCILE_ERROR_LINE))).toBe(false);
      expect(DEFAULT_LOG_NOISE_PATTERNS.some((pattern) => pattern.test(GUARD_NO_ARCHIVE_LINE))).toBe(false);
    });
  });
});
