/**
 * 单测：kimi 配额耗尽的**失败后诊断**（task_253）。
 *
 * 事故链（2026-12-06 21:02，任务 task_1796562178525_4）：
 *   经 Stratix MCP 派给 kimi 角色的任务 2.6 秒失败，结果信封 `failureCode=nonzero_exit`，
 *   output 只有两行：
 *     `CLI 异常退出：error: failed to run prompt: Prompt turn ended with reason: failed`
 *     `See log: /home/hotjp/.kimi-code/logs/kimi-code.log`
 *   真原因（`errorName=quota_exhausted` / `statusCode=429` /「You've reached your weekly
 *   (7-day) usage limit」）**只在 kimi 自己的会话日志里** ——
 *   探针复核（2026-12-07 01:37，kimi 2.8.1，配额耗尽状态下实跑）：CLI 的 stdout / stderr
 *   **一字不差**就是上面那两行，**没有任何 429 / 配额字样**
 *   ⇒ 只靠 `parseLine` / `parseStderrLine` 永远看不到证据 ⇒ 失败只落 `nonzero_exit`
 *     ⇒ **不进熔断**（额度没了还继续撞）。
 *
 * 覆盖六块：
 *   1. **纯翻译** —— 会话日志第三行 ⇒ 恰好一条 `error{rate_limited, quota_exhausted}`；
 *   2. **宁窄勿宽** —— `network_error` / `500` / `502` / `401` / 非失败行 / 空串 / 过期行 ⇒ null；
 *   3. **普通限流** —— `rate_limit_exceeded` + 429 ⇒ `transient`；
 *   4. **读口** —— 按 cwd + 会话 id 选会话；损坏的 `state.json` 被跳过；根目录不存在 ⇒ null；
 *   5. **runtime 采纳** —— 非 0 退出 ⇒ 诊断出的限流取代 `nonzero_exit`；退出码 0 ⇒ 不诊断；
 *      没命中 / 钩子抛错 / 钩子不 resolve ⇒ 一律回落 `nonzero_exit`；
 *   6. **task-service 接线（kimi kind）** —— 配额耗尽 ⇒ 冷却期内同 kind 的下一条任务**零 spawn**。
 *
 * ⚠️ 证据边界：本轮**没有**真实运行 kimi CLI，也**没有**真实耗尽它的额度 ——
 *   样例来自事故日志原文（逐字进夹具），复现走**假进程夹具**（helpers/fake-process）。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { resetBus } from '../../core/bus';
import { createStore, type CoreStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import type { AgentKind, CharacterTask, CharacterView, DetectedAgent } from '../../core/types';
import {
  createKimiAdapter,
  kimiFailureToRateLimitEvent,
  parseKimiFailureLogLine,
  type KimiFailureLogEntry,
} from '../services/cli-transport/adapters/kimi';
import {
  defaultKimiSessionsDir,
  findKimiSessionLog,
} from '../services/cli-transport/kimi-session-log';
import { RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS } from '../services/cli-transport/rate-limit-breaker';
import { createCliTransport } from '../services/cli-transport/runtime';
import type { SpawnOptions, TransportEvent } from '../services/cli-transport/transport';
import {
  createTaskService,
  RATE_LIMIT_HEARTBEAT_PROMPT,
  type TaskPersistRecord,
  type TaskTransportFactory,
} from '../services/task-service';

import { collect, createFakeProcessFactory } from './helpers/fake-process';

// ============================================================================
// 夹具
// ============================================================================

/** 事故当次的会话日志全文（逐字；夹具文件与本目录既有夹具同惯例）。 */
const FIXTURE_PATH = path.join(
  __dirname,
  '../services/cli-transport/adapters/__fixtures__/task-253/kimi-code-quota-429.log'
);
const FIXTURE_TEXT = fs.readFileSync(FIXTURE_PATH, 'utf8');
/** 夹具的三行（空行不算）。 */
const FIXTURE_LINES = FIXTURE_TEXT.split('\n').filter((line) => line.trim().length > 0);

/** 事故那次的会话日志里「请求失败」那一行（第三行）。 */
const FAILURE_LINE = FIXTURE_LINES[2] as string;

/** 该行的时间戳（ms）。 */
const FAILURE_AT_MS = Date.parse('2026-12-06T13:03:00.461Z');

/** 真机 stdout（kimi 2.8.1 的 `--output-format stream-json` 只有这一行）。 */
const KIMI_STDOUT_VERSION_LINE = '{"role":"meta","type":"system.version","version":"2.8.1"}';

/** 真机 stderr 的那两行（一字不改）。 */
const KIMI_STDERR_LINES = [
  'error: failed to run prompt: Prompt turn ended with reason: failed',
  'See log: /home/hotjp/.kimi-code/logs/kimi-code.log',
] as const;

/** 假会话用的工作目录（与真机事故同形：`/tmp/kimi-429-sample`）。 */
const SESSION_CWD = '/tmp/kimi-429-sample';

/** 会话 id（真机是 uuid；这里是显式占位，不编一个像真的）。 */
const SESSION_ID = 'session_00000000-0000-4000-8000-000000000001';

// ============================================================================
// 1. 纯翻译：会话日志 → 限流事件
// ============================================================================

/** 解析夹具的失败行（抽不出就是 null —— 用例里直接断言非空）。 */
function failure(): KimiFailureLogEntry {
  const parsed = parseKimiFailureLogLine(FAILURE_LINE);
  expect(parsed).not.toBeNull();
  return parsed as KimiFailureLogEntry;
}

describe('kimi 会话日志的纯翻译（task_253）', () => {
  test('夹具第三行 ⇒ 恰好一条 error{rate_limited, quota_exhausted}', () => {
    const event = kimiFailureToRateLimitEvent(failure(), FAILURE_AT_MS - 1_000);
    expect(event).not.toBeNull();
    expect(event?.type).toBe('error');
    expect(event?.type === 'error' ? event.code : undefined).toBe('rate_limited');
    expect(event?.type === 'error' ? event.rateLimitKind : undefined).toBe('quota_exhausted');
  });

  test('证据（evidence）里含 quota_exhausted 与 429（事后分得出是配额不是普通限流）', () => {
    const event = kimiFailureToRateLimitEvent(failure(), FAILURE_AT_MS - 1_000);
    const evidence = event?.type === 'error' ? event.evidence : undefined;
    expect(evidence).toBeDefined();
    expect(evidence).toContain('quota_exhausted');
    expect(evidence).toContain('429');
  });

  test('不编造恢复时刻：事件上没有 resetAt / retryAfterMs 键（kimi 只说「7 天窗口结束时重置」）', () => {
    const event = kimiFailureToRateLimitEvent(failure(), FAILURE_AT_MS - 1_000);
    expect(event).not.toBeNull();
    expect(Object.prototype.hasOwnProperty.call(event, 'resetAt')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(event, 'retryAfterMs')).toBe(false);
  });

  test('message 含上游原话（不只写一句归一化文案）', () => {
    const event = kimiFailureToRateLimitEvent(failure(), FAILURE_AT_MS - 1_000);
    expect(event?.type === 'error' ? event.message : '').toContain(
      "You've reached your weekly (7-day) usage limit"
    );
  });

  test('解析器抽出的四样东西都对（时间戳 / errorName / statusCode / errorMessage）', () => {
    const parsed = failure();
    expect(parsed.atMs).toBe(FAILURE_AT_MS);
    expect(parsed.errorName).toBe('quota_exhausted');
    expect(parsed.statusCode).toBe(429);
    expect(parsed.errorMessage).toContain('weekly (7-day) usage limit');
  });
});

// ============================================================================
// 2. 宁窄勿宽
// ============================================================================

describe('kimi 限流判定：宁窄勿宽（task_253）', () => {
  const sinceMs = FAILURE_AT_MS - 1_000;

  test('network_error / 502 ⇒ null（不是限流，仍是 nonzero_exit）', () => {
    const line =
      '2026-12-06T13:03:00.461Z WARN  llm request failed  turnStep=0.1 errorName=network_error errorMessage="upstream unreachable" statusCode=502';
    const parsed = parseKimiFailureLogLine(line);
    expect(parsed).not.toBeNull();
    expect(kimiFailureToRateLimitEvent(parsed as KimiFailureLogEntry, sinceMs)).toBeNull();
  });

  test('server_error / 500 ⇒ null', () => {
    const line =
      '2026-12-06T13:03:00.461Z WARN  llm request failed  turnStep=0.1 errorName=server_error errorMessage="boom" statusCode=500';
    const parsed = parseKimiFailureLogLine(line);
    expect(parsed).not.toBeNull();
    expect(kimiFailureToRateLimitEvent(parsed as KimiFailureLogEntry, sinceMs)).toBeNull();
  });

  test('auth_error / 401 ⇒ null（认证问题不是限流）', () => {
    const line =
      '2026-12-06T13:03:00.461Z WARN  llm request failed  turnStep=0.1 errorName=auth_error errorMessage="bad token" statusCode=401';
    const parsed = parseKimiFailureLogLine(line);
    expect(parsed).not.toBeNull();
    expect(kimiFailureToRateLimitEvent(parsed as KimiFailureLogEntry, sinceMs)).toBeNull();
  });

  test('不含 `llm request failed` 的行 ⇒ 解析器直接 null', () => {
    // 同一份日志里的前两行（llm config / llm request）—— 一律不认。
    expect(parseKimiFailureLogLine(FIXTURE_LINES[0] as string)).toBeNull();
    expect(parseKimiFailureLogLine(FIXTURE_LINES[1] as string)).toBeNull();
  });

  test('空串 / 空白 ⇒ null', () => {
    expect(parseKimiFailureLogLine('')).toBeNull();
    expect(parseKimiFailureLogLine('   ')).toBeNull();
  });

  test('时间戳早于 sinceMs - 5000 ⇒ null（续接会话里上一轮的旧失败不许冒领）', () => {
    const event = kimiFailureToRateLimitEvent(failure(), FAILURE_AT_MS + 5_001);
    expect(event).toBeNull();
  });
});

// ============================================================================
// 3. 普通限流（transient）
// ============================================================================

describe('kimi 普通限流：走 transient（task_253）', () => {
  test('rate_limit_exceeded + 429 +「Too many requests」⇒ rate_limited / transient', () => {
    const line =
      '2026-12-06T13:03:00.461Z WARN  llm request failed  turnStep=0.1 errorName=rate_limit_exceeded errorMessage="Too many requests" statusCode=429';
    const parsed = parseKimiFailureLogLine(line);
    expect(parsed).not.toBeNull();
    const event = kimiFailureToRateLimitEvent(parsed as KimiFailureLogEntry, FAILURE_AT_MS - 1_000);
    expect(event).toMatchObject({ type: 'error', code: 'rate_limited', rateLimitKind: 'transient' });
  });
});

// ============================================================================
// 4. 读口：找会话
// ============================================================================

interface SessionFixture {
  readonly id: string;
  readonly cwd: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  /** state.json 的原文（不给则按字段合成；给 'broken' 则写坏 JSON）。 */
  readonly rawState?: string;
  readonly log?: string;
}

/** 在 sessions 根目录下造一个会话（目录形态照真机：`wd_<name>_<hash>/session_<uuid>/`）。 */
function writeSession(sessionsDir: string, session: SessionFixture): string {
  const dir = path.join(sessionsDir, 'wd_tmp_hash', `session_${session.id}`);
  fs.mkdirSync(path.join(dir, 'logs'), { recursive: true });
  const raw =
    session.rawState !== undefined
      ? session.rawState
      : JSON.stringify({
          id: `session_${session.id}`,
          version: 2,
          cwd: session.cwd,
          createdAt: session.createdAt,
          updatedAt: session.updatedAt,
          lastTurnReason: 'failed',
        });
  fs.writeFileSync(path.join(dir, 'state.json'), raw, 'utf8');
  if (session.log !== undefined) {
    fs.writeFileSync(path.join(dir, 'logs', 'kimi-code.log'), session.log, 'utf8');
  }
  return dir;
}

/** 造一个临时会话根目录（测试结束自行清理）。 */
function makeSessionsDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-kimi-sessions-'));
}

describe('kimi 会话日志读口（task_253）', () => {
  const sinceMs = 1_800_000_000_000;

  test('同 cwd 但太旧的会话 + 另一个 cwd 的新会话 + 目标 cwd 的新会话 ⇒ 选中目标那个', () => {
    const sessionsDir = makeSessionsDir();
    try {
      writeSession(sessionsDir, {
        id: 'old',
        cwd: SESSION_CWD,
        createdAt: sinceMs - 60_000,
        updatedAt: sinceMs - 60_000,
        log: 'old log\n',
      });
      writeSession(sessionsDir, {
        id: 'other-cwd',
        cwd: '/tmp/somewhere-else',
        createdAt: sinceMs,
        updatedAt: sinceMs,
        log: 'other log\n',
      });
      writeSession(sessionsDir, {
        id: 'target',
        cwd: SESSION_CWD,
        createdAt: sinceMs - 1_000,
        updatedAt: sinceMs,
        log: 'target log\n',
      });

      const hit = findKimiSessionLog(sessionsDir, { cwd: SESSION_CWD, sinceMs });
      expect(hit).not.toBeNull();
      expect(hit?.sessionId).toBe('session_target');
      expect(hit?.logText).toContain('target log');
    } finally {
      fs.rmSync(sessionsDir, { recursive: true, force: true });
    }
  });

  test('给了 sessionId ⇒ 按 id 选（不看创建时刻）', () => {
    const sessionsDir = makeSessionsDir();
    try {
      writeSession(sessionsDir, {
        id: 'old',
        cwd: SESSION_CWD,
        createdAt: sinceMs - 60_000,
        updatedAt: sinceMs - 60_000,
        log: 'old log\n',
      });
      writeSession(sessionsDir, {
        id: 'target',
        cwd: SESSION_CWD,
        createdAt: sinceMs - 1_000,
        updatedAt: sinceMs,
        log: 'target log\n',
      });

      const hit = findKimiSessionLog(sessionsDir, {
        cwd: SESSION_CWD,
        sinceMs,
        sessionId: 'session_old',
      });
      expect(hit?.sessionId).toBe('session_old');
      expect(hit?.logText).toContain('old log');
    } finally {
      fs.rmSync(sessionsDir, { recursive: true, force: true });
    }
  });

  test('state.json 损坏的会话被跳过（不抛），不影响其它会话被选中', () => {
    const sessionsDir = makeSessionsDir();
    try {
      writeSession(sessionsDir, {
        id: 'broken',
        cwd: SESSION_CWD,
        createdAt: sinceMs,
        updatedAt: sinceMs,
        rawState: '{ this is not json',
        log: 'broken log\n',
      });
      writeSession(sessionsDir, {
        id: 'target',
        cwd: SESSION_CWD,
        createdAt: sinceMs - 1_000,
        updatedAt: sinceMs,
        log: 'target log\n',
      });

      const hit = findKimiSessionLog(sessionsDir, { cwd: SESSION_CWD, sinceMs });
      expect(hit?.sessionId).toBe('session_target');
    } finally {
      fs.rmSync(sessionsDir, { recursive: true, force: true });
    }
  });

  test('根目录不存在 ⇒ null（不抛）', () => {
    const missing = path.join(os.tmpdir(), 'stratix-kimi-sessions-does-not-exist-253');
    expect(findKimiSessionLog(missing, { cwd: SESSION_CWD, sinceMs })).toBeNull();
  });

  test('缺省会话根目录是 ~/.kimi-code/sessions', () => {
    expect(defaultKimiSessionsDir()).toBe(path.join(os.homedir(), '.kimi-code', 'sessions'));
  });
});

// ============================================================================
// 5. runtime：诊断钩子的采纳口径
// ============================================================================

describe('runtime：失败后诊断钩子的采纳口径（task_253）', () => {
  /**
   * 造一份「这一轮」的会话日志：夹具原文**只换掉行首时间戳**（换成现在）。
   *
   * why 要换：真机上会话日志的时间戳就是**这一轮**的时刻 ——
   *   而夹具里那三行是事故当时的（2026-12-06），照抄进「本轮」的日志就会被
   *   时效判据（`atMs < sinceMs - 5000` ⇒ 旧失败不许冒领）当成上一轮的旧失败拒掉。
   *   其余内容（`errorName` / `statusCode` / 上游原话）**一字不改**。
   */
  function currentRoundLog(): string {
    const nowIso = new Date().toISOString();
    return `${FIXTURE_LINES.map((line) => line.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z?/, nowIso)).join('\n')}\n`;
  }

  /** 造一个「本次失败」的会话（cwd 与 spawn 的 cwd 一致、创建时刻就在刚才）。 */
  function makeHitSession(sessionsDir: string): void {
    writeSession(sessionsDir, {
      id: 'hit',
      cwd: SESSION_CWD,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      log: currentRoundLog(),
    });
  }

  test('非 0 退出 + 会话日志里有配额耗尽 ⇒ 恰好一条 rate_limited/quota_exhausted（没有 nonzero_exit / done）', async () => {
    const sessionsDir = makeSessionsDir();
    try {
      makeHitSession(sessionsDir);
      const fake = createFakeProcessFactory({ autoClose: false });
      const transport = createCliTransport(createKimiAdapter({ sessionsDir }), { factory: fake.factory });

      const pumping = collect(transport.spawn('你好', { cwd: SESSION_CWD }));
      await waitFor(() => fake.calls.length === 1);
      fake.pushStdout(KIMI_STDOUT_VERSION_LINE);
      for (const line of KIMI_STDERR_LINES) fake.pushStderr(line);
      fake.close(1);

      const events = await pumping;

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        type: 'error',
        code: 'rate_limited',
        rateLimitKind: 'quota_exhausted',
      });
      expect(events.some((event) => event.type === 'error' && event.code === 'nonzero_exit')).toBe(false);
      expect(events.some((event) => event.type === 'done')).toBe(false);
    } finally {
      fs.rmSync(sessionsDir, { recursive: true, force: true });
    }
  });

  test('退出码 0 ⇒ 不诊断（成功就是成功）：以 done 收尾、没有任何 error', async () => {
    const sessionsDir = makeSessionsDir();
    try {
      makeHitSession(sessionsDir);
      const fake = createFakeProcessFactory({ autoClose: false });
      const transport = createCliTransport(createKimiAdapter({ sessionsDir }), { factory: fake.factory });

      const pumping = collect(transport.spawn('你好', { cwd: SESSION_CWD }));
      await waitFor(() => fake.calls.length === 1);
      fake.pushStdout(KIMI_STDOUT_VERSION_LINE);
      for (const line of KIMI_STDERR_LINES) fake.pushStderr(line);
      fake.close(0);

      const events = await pumping;

      expect(events.some((event) => event.type === 'error')).toBe(false);
      expect(events.some((event) => event.type === 'done')).toBe(true);
    } finally {
      fs.rmSync(sessionsDir, { recursive: true, force: true });
    }
  });

  test('会话目录里没有命中 ⇒ 仍是 nonzero_exit（既有行为不变）', async () => {
    const sessionsDir = makeSessionsDir();
    try {
      const fake = createFakeProcessFactory({ autoClose: false });
      const transport = createCliTransport(createKimiAdapter({ sessionsDir }), { factory: fake.factory });

      const pumping = collect(transport.spawn('你好', { cwd: SESSION_CWD }));
      await waitFor(() => fake.calls.length === 1);
      fake.pushStdout(KIMI_STDOUT_VERSION_LINE);
      for (const line of KIMI_STDERR_LINES) fake.pushStderr(line);
      fake.close(1);

      const events = await pumping;

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ type: 'error', code: 'nonzero_exit' });
    } finally {
      fs.rmSync(sessionsDir, { recursive: true, force: true });
    }
  });

  test('诊断钩子抛错 ⇒ 仍是 nonzero_exit（诊断失败不许把整轮带崩）', async () => {
    const sessionsDir = makeSessionsDir();
    try {
      const base = createKimiAdapter({ sessionsDir });
      const throwing = {
        ...base,
        diagnoseFailure: async (): Promise<TransportEvent | null> => {
          throw new Error('诊断炸了');
        },
      };
      const fake = createFakeProcessFactory({ autoClose: false });
      const transport = createCliTransport(throwing, { factory: fake.factory });

      const pumping = collect(transport.spawn('你好', { cwd: SESSION_CWD }));
      await waitFor(() => fake.calls.length === 1);
      for (const line of KIMI_STDERR_LINES) fake.pushStderr(line);
      fake.close(1);

      const events = await pumping;

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ type: 'error', code: 'nonzero_exit' });
    } finally {
      fs.rmSync(sessionsDir, { recursive: true, force: true });
    }
  });

  test('诊断钩子永不 resolve ⇒ 有界等待到点后仍是 nonzero_exit（测试不挂）', async () => {
    const sessionsDir = makeSessionsDir();
    try {
      const base = createKimiAdapter({ sessionsDir });
      const hanging = {
        ...base,
        diagnoseFailure: (): Promise<TransportEvent | null> => new Promise<TransportEvent | null>(() => { /* 永不落地 */ }),
      };
      const fake = createFakeProcessFactory({ autoClose: false });
      const transport = createCliTransport(hanging, {
        factory: fake.factory,
        failureDiagnosisTimeoutMs: 20,
      });

      const pumping = collect(transport.spawn('你好', { cwd: SESSION_CWD }));
      await waitFor(() => fake.calls.length === 1);
      for (const line of KIMI_STDERR_LINES) fake.pushStderr(line);
      fake.close(1);

      const events = await pumping;

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ type: 'error', code: 'nonzero_exit' });
    } finally {
      fs.rmSync(sessionsDir, { recursive: true, force: true });
    }
  });

  // --------------------------------------------------------------------------
  // R2（父会话复核意见）：诊断日志的**口径** ——
  //   「钩子正常返回 null（= 没找到证据）」**不等于**「超时」。
  //   之前两条路都产 `null` ⇒ 常态路径上每次都谎报一次「失败诊断超时」。
  // --------------------------------------------------------------------------

  test('诊断钩子正常返回 null（没找到证据）⇒ 不打「超时」日志：常态路径不许把「没证据」说成「超时」', async () => {
    const sessionsDir = makeSessionsDir();
    try {
      const base = createKimiAdapter({ sessionsDir });
      const nullReturning = {
        ...base,
        diagnoseFailure: async (): Promise<TransportEvent | null> => null,
      };
      const lines: string[] = [];
      const logger = jest.fn((line: string): void => {
        lines.push(line);
      });
      const fake = createFakeProcessFactory({ autoClose: false });
      const transport = createCliTransport(nullReturning, { factory: fake.factory, logger });

      const pumping = collect(transport.spawn('你好', { cwd: SESSION_CWD }));
      await waitFor(() => fake.calls.length === 1);
      for (const line of KIMI_STDERR_LINES) fake.pushStderr(line);
      fake.close(1);

      const events = await pumping;

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ type: 'error', code: 'nonzero_exit' });
      // 关键断言：一条「超时」都不许有（钩子明明正常返回了）。
      expect(lines.filter((line) => line.includes('超时'))).toEqual([]);
    } finally {
      fs.rmSync(sessionsDir, { recursive: true, force: true });
    }
  });

  test('诊断钩子永不 resolve ⇒ 恰好一行「失败诊断超时」（只有真等到点才准说超时）', async () => {
    const sessionsDir = makeSessionsDir();
    try {
      const base = createKimiAdapter({ sessionsDir });
      const hanging = {
        ...base,
        diagnoseFailure: (): Promise<TransportEvent | null> => new Promise<TransportEvent | null>(() => { /* 永不落地 */ }),
      };
      const lines: string[] = [];
      const logger = jest.fn((line: string): void => {
        lines.push(line);
      });
      const fake = createFakeProcessFactory({ autoClose: false });
      const transport = createCliTransport(hanging, {
        factory: fake.factory,
        logger,
        failureDiagnosisTimeoutMs: 20,
      });

      const pumping = collect(transport.spawn('你好', { cwd: SESSION_CWD }));
      await waitFor(() => fake.calls.length === 1);
      for (const line of KIMI_STDERR_LINES) fake.pushStderr(line);
      fake.close(1);

      const events = await pumping;

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ type: 'error', code: 'nonzero_exit' });
      expect(lines.filter((line) => line.includes('失败诊断超时'))).toHaveLength(1);
    } finally {
      fs.rmSync(sessionsDir, { recursive: true, force: true });
    }
  });

  test('诊断钩子抛错 ⇒ 一行「失败诊断失败」、且没有任何「超时」', async () => {
    const sessionsDir = makeSessionsDir();
    try {
      const base = createKimiAdapter({ sessionsDir });
      const throwing = {
        ...base,
        diagnoseFailure: async (): Promise<TransportEvent | null> => {
          throw new Error('boom');
        },
      };
      const lines: string[] = [];
      const logger = jest.fn((line: string): void => {
        lines.push(line);
      });
      const fake = createFakeProcessFactory({ autoClose: false });
      const transport = createCliTransport(throwing, { factory: fake.factory, logger });

      const pumping = collect(transport.spawn('你好', { cwd: SESSION_CWD }));
      await waitFor(() => fake.calls.length === 1);
      for (const line of KIMI_STDERR_LINES) fake.pushStderr(line);
      fake.close(1);

      const events = await pumping;

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ type: 'error', code: 'nonzero_exit' });
      expect(lines.filter((line) => line.includes('失败诊断失败'))).toHaveLength(1);
      expect(lines.filter((line) => line.includes('超时'))).toEqual([]);
    } finally {
      fs.rmSync(sessionsDir, { recursive: true, force: true });
    }
  });
});

// ============================================================================
// 6. task-service 接线（kimi kind）
// ============================================================================

/** 两个 kimi 角色（熔断是**按 kind** 共享的 ⇒ 换角色不换通道）。 */
const kimiCharacter: CharacterView = {
  id: 'ch-k1',
  name: '甲',
  persona: '冷静的分析员。',
  level: 1,
  experience: 0,
  agentKind: 'kimi',
  skinId: null,
  externalSessionId: null,
};
const kimiSibling: CharacterView = { ...kimiCharacter, id: 'ch-k2', name: '乙' };

/** kimi 的探测记录（出队守门要认它是「已安装的 agent」）。 */
const detectedKimi: DetectedAgent = {
  kind: 'kimi',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '2.8.1',
  path: '/usr/local/bin/kimi',
};

interface Harness {
  readonly manager: ReturnType<typeof createTaskManager>;
  readonly store: CoreStore;
  /** 真实 transport 的 spawn 次数（熔断快速失败**不**计入 —— 那是关键断言点）。 */
  readonly calls: Array<{ readonly prompt: string; readonly options: SpawnOptions | undefined }>;
  readonly events: TransportEvent[];
  readonly settled: TaskPersistRecord[];
  assign(prompt: string, characterId?: string): CharacterTask;
  statusOf(taskId: string): { status: string; output: string } | null;
}

type Script = () => AsyncIterable<TransportEvent>;

/** 一次性吐完的脚本。 */
function scripted(...events: TransportEvent[]): Script {
  return async function* script(): AsyncGenerator<TransportEvent> {
    for (const event of events) yield event;
  };
}

/** 最小 harness（照 cli-transport-rate-limit.test.ts 的 makeHarness 搭一份 kimi 版）。 */
function makeHarness(scripts: Script[], now: () => number): Harness {
  resetBus();
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [kimiCharacter, kimiSibling],
    detectedAgents: [detectedKimi],
    units: [],
  }));
  let idSeq = 0;
  const manager = createTaskManager({
    store,
    now: () => 1234,
    createId: (prefix) => `${prefix}_${++idSeq}`,
  });
  const calls: Array<{ prompt: string; options: SpawnOptions | undefined }> = [];
  const events: TransportEvent[] = [];
  let index = 0;
  const factory: TaskTransportFactory = (_kind: AgentKind) => ({
    spawn: (prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> => {
      calls.push({ prompt, options });
      const script = scripts[Math.min(index, scripts.length - 1)];
      index += 1;
      return captureEvents(script(), events);
    },
  });
  const settled: TaskPersistRecord[] = [];
  const service = createTaskService({
    getState: () => store.getState(),
    createTransport: factory,
    taskManager: manager,
    persistTask: () => { /* 落库不观测 */ },
    onTaskSettled: (record) => settled.push(record),
    rateLimitBreaker: { now, baseCooldownMs: 1_000, maxCooldownMs: 8_000 },
  });
  service.start();

  return {
    manager,
    store,
    calls,
    events,
    settled,
    assign: (prompt, characterId = kimiCharacter.id) => {
      const task = manager.assignTask({ characterId, prompt });
      expect(task).not.toBeNull();
      return task as CharacterTask;
    },
    statusOf: (taskId) => {
      const found = store.getState().tasks?.find((task) => task.id === taskId);
      return found ? { status: found.status, output: found.output } : null;
    },
  };
}

/** 采集 transport 实际产出的事件（要断言「快速失败那条 error 带配额语义」必须看事件本身）。 */
async function* captureEvents(
  iterable: AsyncIterable<TransportEvent>,
  sink: TransportEvent[]
): AsyncGenerator<TransportEvent> {
  for await (const event of iterable) {
    sink.push(event);
    yield event;
  }
}

/** 让事件循环跑几拍（执行环只靠微任务 / 宏任务推进）。 */
async function tick(times = 6): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await Promise.resolve();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

describe('task-service：kimi 配额耗尽真的进了熔断器（task_253）', () => {
  test('第一条任务以 quota_exhausted 失败 ⇒ 第二条（另一个 kimi 角色）零 spawn 直接失败', async () => {
    const at = 5_000_000;
    const now = (): number => at;
    const harness = makeHarness(
      [
        scripted({
          type: 'error',
          message: "Kimi 上游限流（quota_exhausted / 429）：You've reached your weekly (7-day) usage limit.",
          code: 'rate_limited',
          rateLimitKind: 'quota_exhausted',
        }),
        scripted({ type: 'done', exitCode: 0, text: 'ok', sessionId: null }),
      ],
      now
    );

    // ① 第一条：真实 transport 撞配额耗尽 → 任务 failed。
    const first = harness.assign('跑一个');
    await tick();
    expect(harness.calls).toHaveLength(1);
    expect(harness.statusOf(first.id)?.status).toBe('failed');

    // ② 冷却期内：另一个 kimi 角色的任务 —— **零 spawn** 快速失败。
    const second = harness.assign('再跑一个', kimiSibling.id);
    await tick();
    expect(
      harness.calls.filter((call) => call.prompt === RATE_LIMIT_HEARTBEAT_PROMPT)
    ).toHaveLength(1); // ← 心跳探针被提前拉起（证据采集）
    expect(
      harness.calls.filter((call) => call.prompt !== RATE_LIMIT_HEARTBEAT_PROMPT)
    ).toHaveLength(1); // ← 没有第二个业务 CLI 进程
    expect(harness.statusOf(second.id)?.status).toBe('failed');
    expect(harness.statusOf(second.id)?.output).toContain('等待心跳确认');

    // ③ 事件层：快速失败那条 error 带 rate_limited 分类。
    const limited = harness.events.filter(
      (event) => event.type === 'error' && event.code === 'rate_limited'
    );
    expect(limited.length).toBeGreaterThan(0);
    expect(limited[limited.length - 1]).toMatchObject({ code: 'rate_limited' });
  });

  test('时钟推过配额冷却 ⇒ half-open 只放一路', async () => {
    let at = 5_000_000;
    const now = (): number => at;
    const harness = makeHarness(
      [
        scripted({
          type: 'error',
          message: 'Kimi 上游限流（quota_exhausted / 429）：weekly usage limit',
          code: 'rate_limited',
          rateLimitKind: 'quota_exhausted',
        }),
        scripted({ type: 'done', exitCode: 0, text: 'ok', sessionId: null }),
      ],
      now
    );

    const first = harness.assign('跑一个');
    await tick();
    expect(harness.statusOf(first.id)?.status).toBe('failed');

    // 推过配额冷却窗口（默认 45min；上游没给恢复时刻 ⇒ 走保守默认窗口）。
    at += RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS + 1_000;

    const probe = harness.assign('试通');
    await tick();
    expect(harness.calls).toHaveLength(2); // 试通真的拉起了 CLI
    expect(harness.statusOf(probe.id)?.status).toBe('completed');
  });
});

// ============================================================================
// 小工具
// ============================================================================

/** 轮询直到条件成立（超时抛错）。 */
async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('等待条件超时');
}
