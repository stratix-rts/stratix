/**
 * 守卫测试：**openclaw 通道的②级探活读口**（@since task_1797507367720_33）。
 *
 * ============ 这一层钉住什么 ============
 *   车道画像审计（reports/weak-model/task_1797502264775_7.md §2.4 / §3 S2）实锤：
 *   `resolveSessionEventStream` 只处理 claude-code（转写）与 kimi（state.json），
 *   其余通道回落 `null` ⇒ **openclaw 通道的②级恒 unknown**、永远不提供活性证据。
 *   本组用例钉住修好之后的口径：
 *     ① openclaw 的②级**能给出活/死结论**（不再恒 unknown）；
 *     ② 只认**本任务独占**的会话 id（回报的会话 id / 别人的会话都不许冒领）；
 *     ③ 读不到 / 没有可读的活动 ⇒ 交 unknown 或 dead，**不豁免**（fail closed 不弱化）；
 *     ④ 三级分级的**短路**口径不变（①判活 ⇒ 不问②③）。
 *
 * ============ 夹具口径 ============
 *   读口真读的是 openclaw 的**状态库**（sqlite）—— 真库真表真 SQL，
 *   夹具照真机布局造一份（`<stateDir>/state/openclaw.sqlite` + `audit_events` 表），
 *   用 `OPENCLAW_STATE_DIR` 指过去 ⇒ 走的是**生产定位口 + 生产读口**（不注伪实现）。
 *   拿不到 `node:sqlite`（老内核）⇒ 整组跳过（那一档本来就该降级为 unknown）。
 */

import { mkdirSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { createOpenclawAdapter } from '../adapters/openclaw';
import { classifySessionEventLiveness } from '../liveness-probe';
import { createCliTransport } from '../runtime';
import {
  createSessionEventLivenessProbe,
  resolveSessionEventStream,
} from '../session-event-liveness';
import type {
  ChildProcessActivityProbe,
  SessionEventLivenessProbe,
  SessionEventLivenessQuery,
  TransportEvent,
} from '../transport';
import { collect, createFakeProcessFactory } from '../../../__tests__/helpers/fake-process';

// ============================================================================
// 夹具：openclaw 状态库（真布局 / 真表 / 真 SQL）
// ============================================================================

interface SqliteStatementLike {
  run(...params: unknown[]): unknown;
}

interface SqliteDatabaseLike {
  exec(sql: string): unknown;
  prepare(sql: string): SqliteStatementLike;
  close(): void;
}

interface NodeSqliteLike {
  DatabaseSync: new (path: string, options?: { readonly readOnly?: boolean }) => SqliteDatabaseLike;
}

/** 取 node 内建的 sqlite；取不到（老内核没有 node:sqlite）⇒ null。 */
function loadSqlite(): NodeSqliteLike | null {
  const proc = process as unknown as { getBuiltinModule?: (id: string) => unknown };
  if (typeof proc.getBuiltinModule !== 'function') return null;
  const mod = proc.getBuiltinModule.call(process, 'node:sqlite') as NodeSqliteLike | undefined;
  if (mod === undefined || mod === null) return null;
  if (typeof mod.DatabaseSync !== 'function') return null;
  return mod;
}

/** 造一份 openclaw 状态目录（真布局：`<root>/state/openclaw.sqlite`）。 */
function createOpenclawStateDir(): string {
  const root = mkdtempSync(join(tmpdir(), 'openclaw-liveness-'));
  const stateDir = join(root, 'state');
  mkdirSync(stateDir, { recursive: true });
  const sqlite = loadSqlite();
  if (sqlite === null) return root;
  const db = new sqlite.DatabaseSync(join(stateDir, 'openclaw.sqlite'));
  try {
    db.exec(
      'CREATE TABLE audit_events (' +
        'sequence INTEGER PRIMARY KEY AUTOINCREMENT,' +
        'session_key TEXT NOT NULL,' +
        'session_id TEXT,' +
        'agent_id TEXT NOT NULL,' +
        'kind TEXT NOT NULL,' +
        'occurred_at INTEGER NOT NULL,' +
        'run_id TEXT)'
    );
    db.exec('CREATE INDEX idx_audit_events_time ON audit_events(occurred_at DESC, sequence DESC)');
  } finally {
    db.close();
  }
  return root;
}

/** 往状态库里写一行活动事件（真机列形状）。 */
function writeAuditEvent(
  dbPath: string,
  row: {
    readonly sessionKey: string;
    readonly sessionId: string;
    readonly agentId: string;
    readonly kind: string;
    readonly occurredAt: number;
  }
): void {
  const sqlite = loadSqlite();
  if (sqlite === null) throw new Error('node:sqlite 不可用');
  const db = new sqlite.DatabaseSync(dbPath);
  try {
    db.prepare(
      'INSERT INTO audit_events (session_key, session_id, agent_id, kind, occurred_at, run_id) ' +
        'VALUES (?, ?, ?, ?, ?, ?)'
    ).run(row.sessionKey, row.sessionId, row.agentId, row.kind, row.occurredAt, 'run-1');
  } finally {
    db.close();
  }
}

const SQLITE_AVAILABLE = loadSqlite() !== null;
const SESSION_A = '11111111-2222-3333-4444-555555555555';
const SESSION_B = '99999999-8888-7777-6666-555555555555';

/** openclaw 的会话键（真机事实：`agent:<agentId>:explicit:<uuid>`）。 */
function sessionKeyOf(sessionId: string, agentId = 'main'): string {
  return 'agent:' + agentId + ':explicit:' + sessionId;
}

/**
 * 造一条 openclaw 的②级查询。
 *
 * why 用 `as` 而不是直接写字段：本文件同时要能在**读口还没进类型**的时候编译
 *   （红阶段证据要的是断言红，不是类型红）—— 类型断言不吃多余属性。
 */
function openclawQuery(fields: {
  readonly nowMs: number;
  readonly sinceMs: number;
  readonly freshnessWindowMs: number;
  readonly launchSessionId?: string | null;
  readonly sessionId?: string | null;
}): SessionEventLivenessQuery {
  return {
    kind: 'openclaw',
    cwd: '/tmp/openclaw-liveness-workspace',
    sessionId: fields.sessionId ?? null,
    launchSessionId: fields.launchSessionId ?? null,
    sinceMs: fields.sinceMs,
    freshnessWindowMs: fields.freshnessWindowMs,
    nowMs: fields.nowMs,
  } as SessionEventLivenessQuery;
}

// ============================================================================
// ① 读口存在性（不依赖状态库）
// ============================================================================

describe('②级探活：openclaw 通道的读口边界（不依赖状态库）', () => {
  test('定位口：openclaw 有独占会话 id ⇒ 定位到状态库的会话活动流', () => {
    const ref = resolveSessionEventStream(
      openclawQuery({
        nowMs: 1_000,
        sinceMs: 0,
        freshnessWindowMs: 60_000,
        launchSessionId: SESSION_A,
        // CLI **回报**的会话标识可能是会话键（`agent:main:explicit:<uuid>`）——
        //   读口不许拿它定位（那是 agent 的命名空间，不是本任务的独占会话 uuid）。
        sessionId: sessionKeyOf(SESSION_A),
      })
    );
    expect(ref).not.toBeNull();
    expect(ref?.timeSource).toBe('sqlite-audit-event');
    // why 走 cast：新字段（sessionId / launchSessionId）在**修好之前**不在类型里 ——
    //   断言走 cast，本文件在红/绿两个世界都编译得了 ⇒ 复核者把源码退回就能复现红。
    expect((ref as { sessionId?: string | null } | null)?.sessionId).toBe(SESSION_A);
    expect(ref?.source).toContain('openclaw-audit:');
  });

  test('定位口：没有独占会话 id（exec 形态 / agent 主会话形态）⇒ 定位不到（降级，不猜）', () => {
    expect(
      resolveSessionEventStream(
        openclawQuery({ nowMs: 1_000, sinceMs: 0, freshnessWindowMs: 60_000 })
      )
    ).toBeNull();
    expect(
      resolveSessionEventStream(
        openclawQuery({
          nowMs: 1_000,
          sinceMs: 0,
          freshnessWindowMs: 60_000,
          launchSessionId: '   ',
        })
      )
    ).toBeNull();
  });

  test('定位口：别的通道仍无读口（minimax / codex / dsh ⇒ null，行为不变）', () => {
    for (const kind of ['minimax', 'codex', 'dsh', 'opencode']) {
      const ref = resolveSessionEventStream({
        kind,
        cwd: '/tmp/openclaw-liveness-workspace',
        sessionId: null,
        sinceMs: 0,
        freshnessWindowMs: 60_000,
        nowMs: 1_000,
      });
      expect(ref).toBeNull();
    }
  });
});

// ============================================================================
// ② 真状态库：活 / 死 / 串味 / 读不到
// ============================================================================

const describeWithSqlite = SQLITE_AVAILABLE ? describe : describe.skip;

describeWithSqlite('②级探活：openclaw 通道的真状态库读口', () => {
  const NOW = 1_800_000_000_000;
  const SINCE = NOW - 120_000;
  const WINDOW = 60_000;

  let stateRoot: string;
  let dbPath: string;
  let previousStateDir: string | undefined;

  beforeEach(() => {
    stateRoot = createOpenclawStateDir();
    dbPath = join(stateRoot, 'state', 'openclaw.sqlite');
    previousStateDir = process.env.OPENCLAW_STATE_DIR;
    process.env.OPENCLAW_STATE_DIR = stateRoot;
  });

  afterEach(() => {
    if (previousStateDir === undefined) delete process.env.OPENCLAW_STATE_DIR;
    else process.env.OPENCLAW_STATE_DIR = previousStateDir;
    rmSync(stateRoot, { recursive: true, force: true });
  });

  test('会话刚动过（活动事件落在静默窗内）⇒ ②级判**活**', () => {
    writeAuditEvent(dbPath, {
      sessionKey: sessionKeyOf(SESSION_A),
      sessionId: SESSION_A,
      agentId: 'main',
      kind: 'tool_action',
      occurredAt: NOW - 5_000,
    });
    const probe = createSessionEventLivenessProbe();
    const fact = probe(
      openclawQuery({
        nowMs: NOW,
        sinceMs: SINCE,
        freshnessWindowMs: WINDOW,
        launchSessionId: SESSION_A,
      })
    );
    expect(fact).not.toBeNull();
    expect(fact?.lastEventAtMs).toBe(NOW - 5_000);
    expect(
      classifySessionEventLiveness(fact, {
        nowMs: NOW,
        sinceMs: SINCE,
        freshnessWindowMs: WINDOW,
      }).verdict
    ).toBe('alive');
  });

  test('会话本轮一条活动事件都没有 ⇒ ②级判**死**（探活失败 ⇒ 不豁免）', () => {
    const probe = createSessionEventLivenessProbe();
    const fact = probe(
      openclawQuery({
        nowMs: NOW,
        sinceMs: SINCE,
        freshnessWindowMs: WINDOW,
        launchSessionId: SESSION_A,
      })
    );
    expect(fact?.lastEventAtMs).toBeNull();
    expect(
      classifySessionEventLiveness(fact, {
        nowMs: NOW,
        sinceMs: SINCE,
        freshnessWindowMs: WINDOW,
      }).verdict
    ).toBe('dead');
  });

  test('会话的活动事件已出静默窗 ⇒ ②级判**死**', () => {
    writeAuditEvent(dbPath, {
      sessionKey: sessionKeyOf(SESSION_A),
      sessionId: SESSION_A,
      agentId: 'main',
      kind: 'tool_action',
      occurredAt: NOW - 10 * 60_000,
    });
    const probe = createSessionEventLivenessProbe();
    const fact = probe(
      openclawQuery({
        nowMs: NOW,
        sinceMs: SINCE,
        freshnessWindowMs: WINDOW,
        launchSessionId: SESSION_A,
      })
    );
    expect(
      classifySessionEventLiveness(fact, {
        nowMs: NOW,
        sinceMs: SINCE,
        freshnessWindowMs: WINDOW,
      }).verdict
    ).toBe('dead');
  });

  test('别人的会话在动 ⇒ 不许冒领（②级仍判死）', () => {
    writeAuditEvent(dbPath, {
      sessionKey: sessionKeyOf(SESSION_B),
      sessionId: SESSION_B,
      agentId: 'main',
      kind: 'tool_action',
      occurredAt: NOW - 1_000,
    });
    const probe = createSessionEventLivenessProbe();
    const fact = probe(
      openclawQuery({
        nowMs: NOW,
        sinceMs: SINCE,
        freshnessWindowMs: WINDOW,
        launchSessionId: SESSION_A,
      })
    );
    expect(fact?.lastEventAtMs).toBeNull();
    expect(
      classifySessionEventLiveness(fact, {
        nowMs: NOW,
        sinceMs: SINCE,
        freshnessWindowMs: WINDOW,
      }).verdict
    ).toBe('dead');
  });

  test('本轮之前的事件不许冒领（上一轮的旧事件不算本轮的活性证据）', () => {
    writeAuditEvent(dbPath, {
      sessionKey: sessionKeyOf(SESSION_A),
      sessionId: SESSION_A,
      agentId: 'main',
      kind: 'tool_action',
      occurredAt: SINCE - 60_000,
    });
    const probe = createSessionEventLivenessProbe();
    const fact = probe(
      openclawQuery({
        nowMs: NOW,
        sinceMs: SINCE,
        freshnessWindowMs: WINDOW,
        launchSessionId: SESSION_A,
      })
    );
    expect(
      classifySessionEventLiveness(fact, {
        nowMs: NOW,
        sinceMs: SINCE,
        freshnessWindowMs: WINDOW,
      }).verdict
    ).toBe('dead');
  });

  test('状态库读不动（文件不存在 / 不是库）⇒ 降级为「判不了」，不抛、不豁免', () => {
    process.env.OPENCLAW_STATE_DIR = join(stateRoot, 'no-such-state-dir');
    const probe = createSessionEventLivenessProbe();
    const fact = probe(
      openclawQuery({
        nowMs: NOW,
        sinceMs: SINCE,
        freshnessWindowMs: WINDOW,
        launchSessionId: SESSION_A,
      })
    );
    expect(
      classifySessionEventLiveness(fact, {
        nowMs: NOW,
        sinceMs: SINCE,
        freshnessWindowMs: WINDOW,
      }).verdict
    ).toBe('unknown');
  });
});

// ============================================================================
// ③ 接线与短路（runtime 侧）
// ============================================================================

/** 微任务冲刷：把 promise 链推到下一个真正等外部事件的挂起点（不碰真实时钟）。 */
async function spinUntil(predicate: () => boolean, maxSpins = 500): Promise<void> {
  for (let i = 0; i < maxSpins && !predicate(); i++) await Promise.resolve();
  if (!predicate()) throw new Error('spinUntil：微任务冲刷后仍未就绪');
}

afterEach(() => {
  jest.useRealTimers();
});

describe('openclaw 通道：②级读口接线与短路口径', () => {
  test('①级判活 ⇒ 不问②③（短路口径不变）；②级探针一次都不被调用', async () => {
    const activityProbe: ChildProcessActivityProbe = () => ({
      rootAlive: true,
      activeChildren: 1,
      productiveChildren: 1,
    });
    let sessionProbeCalls = 0;
    let cliStatusProbeCalls = 0;
    const sessionEventProbe: SessionEventLivenessProbe = () => {
      sessionProbeCalls += 1;
      return { lastEventAtMs: Date.now(), source: 'test-session-event' };
    };
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424270 });
    const transport = createCliTransport(createOpenclawAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: activityProbe,
      sessionEventLivenessProbe: sessionEventProbe,
      cliStatusLivenessProbe: () => {
        cliStatusProbeCalls += 1;
        return { processAlive: true, cpuAdvanced: true, source: 'test-cli-status' };
      },
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('静默但子进程在干活', { timeoutMs: 5_000, idleTimeoutMs: 30 })
    );
    await spinUntil(() => fake.calls.length === 1);
    await jest.advanceTimersByTimeAsync(30);

    expect(sessionProbeCalls).toBe(0);
    expect(cliStatusProbeCalls).toBe(0);
    expect(fake.kills).toEqual([]);

    fake.pushStdout(JSON.stringify({ result: '好了', sessionId: 'x' }));
    fake.close(0);
    const events: readonly TransportEvent[] = await pumping;
    expect(events.at(-1)).toMatchObject({ type: 'done', exitCode: 0 });
  });

  test('①级判死 ⇒ ②级被问到，且拿到的是**本轮独占的会话 id**（读口据此定位）', async () => {
    const activityProbe: ChildProcessActivityProbe = () => ({
      rootAlive: true,
      activeChildren: 0,
      productiveChildren: 0,
    });
    const seen: SessionEventLivenessQuery[] = [];
    const sessionEventProbe: SessionEventLivenessProbe = (query) => {
      seen.push(query);
      return { lastEventAtMs: Date.now(), source: 'test-session-event' };
    };
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424271 });
    const transport = createCliTransport(createOpenclawAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: activityProbe,
      sessionEventLivenessProbe: sessionEventProbe,
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('静默但会话在动', { timeoutMs: 5_000, idleTimeoutMs: 30 })
    );
    await spinUntil(() => fake.calls.length === 1);
    await jest.advanceTimersByTimeAsync(30);

    expect(seen.length).toBe(1);
    expect(seen[0]?.kind).toBe('openclaw');
    // 独占会话 id：openclaw adapter 在 prepare 里种的 uuid（--session-id 用的那个）。
    const launchSessionId = (seen[0] as { launchSessionId?: string | null } | undefined)
      ?.launchSessionId;
    expect(launchSessionId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
    );
    // ②级判活 ⇒ **不再单独兜底**（@since task_1798880927734_4）：本轮整轮零输出
    //   （openclaw 是缓冲型通道，stdout 到退出才解析）+ ①级进程树判**死**
    //   （名下没有干活的后代）⇒ 执行体已无工作进程 ⇒ 会话事件不得给零产出续命 ⇒ 收尸。
    //   这正是事故 task_1798869883100_9 的形状（18 分钟零输出 / 零工作区改动，
    //   靠「process-tree=dead 仍被 session-event=alive 豁免」一路续命到 owner 撤单）。
    expect(fake.kills).toEqual(['SIGTERM']);
    const events: readonly TransportEvent[] = await pumping;
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'idle_timeout' });

    // 注：openclaw 通道的 outputMode 是 json（整篇文档）—— CLI 回报的会话 id 是**进程退出后**
    //   才解析出来的（runtime 的 stdout 泵在进程退出后才收文档），所以看门狗各拍里
    //   「回报值」与「拉起值」还是同一个 uuid；两者分家的情况由定位口那条用例钉住
    //   （回报值给会话键、读口仍按独占会话 uuid 定位）。
  });
});
